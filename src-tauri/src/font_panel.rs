use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::model::{clean_font, now_ms, FontStyle};
use crate::state::{lock_store, AppState};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FontPanelState {
    pub open: bool,
    pub style: FontStyle,
}

impl FontPanelState {
    fn closed(style: FontStyle) -> Self {
        Self { open: false, style }
    }
}

pub fn save_style(app: &AppHandle, id: &str, style: &FontStyle) -> Result<(), String> {
    let state = app.state::<AppState>();
    let mut store = lock_store(&state);
    let note = store.note_mut(id).ok_or("노트를 찾을 수 없습니다")?;
    if note.locked {
        return Err("잠긴 메모는 수정할 수 없습니다".into());
    }
    note.font_style = clean_font(style.clone());
    note.updated_at_ms = now_ms();
    store.mark_notes();
    store.flush();
    Ok(())
}

#[cfg(target_os = "macos")]
mod mac {
    use std::cell::RefCell;

    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject};
    use objc2::{define_class, msg_send, sel, MainThreadMarker, MainThreadOnly, Message};
    use objc2_app_kit::{
        NSColor, NSColorPanel, NSFont, NSFontManager, NSFontPanel, NSFontPanelModeMask,
        NSFontTraitMask, NSResponder, NSWindow,
    };
    use objc2_foundation::{NSDictionary, NSInteger, NSNumber, NSString};
    use tauri::Manager;

    use super::{save_style, FontPanelState};
    use crate::model::{clean_font, FontStyle};

    struct Session {
        app: tauri::AppHandle,
        note_id: String,
        style: FontStyle,
        window: Retained<NSWindow>,
        responder: Retained<StikiesFontResponder>,
        previous: Option<Retained<NSResponder>>,
        previous_target: Option<Retained<AnyObject>>,
        previous_action: objc2::runtime::Sel,
        seen: bool,
    }

    thread_local! {
        static SESSION: RefCell<Option<Session>> = const { RefCell::new(None) };
    }

    define_class!(
        #[unsafe(super(NSResponder))]
        #[thread_kind = MainThreadOnly]
        #[name = "StikiesFontResponder"]
        struct StikiesFontResponder;

        impl StikiesFontResponder {
            #[unsafe(method(acceptsFirstResponder))]
            fn accepts_first_responder(&self) -> bool {
                true
            }

            #[unsafe(method(validModesForFontPanel:))]
            fn valid_modes(&self, _panel: &NSFontPanel) -> NSFontPanelModeMask {
                NSFontPanelModeMask::ModesMaskAllModes
            }

            #[unsafe(method(changeFont:))]
            fn change_font(&self, _sender: Option<&NSFontManager>) {
                capture(true, false);
            }

            #[unsafe(method(changeAttributes:))]
            fn change_attributes(&self, _sender: Option<&NSFontManager>) {
                capture(false, true);
            }

            #[unsafe(method(changeDocumentBackgroundColor:))]
            fn change_document_background(&self, _sender: Option<&AnyObject>) {
                capture_document_color();
            }
        }
    );

    impl StikiesFontResponder {
        fn new(mtm: MainThreadMarker) -> Retained<Self> {
            let this = Self::alloc(mtm);
            unsafe { msg_send![this, init] }
        }
    }

    pub fn open(app: &tauri::AppHandle, id: &str) -> Result<bool, String> {
        let mtm = MainThreadMarker::new().ok_or("글꼴 창은 메인 스레드에서만 열 수 있습니다")?;
        let style = {
            let state = app.state::<crate::state::AppState>();
            let store = crate::state::lock_store(&state);
            let note = store.note(id).ok_or("노트를 찾을 수 없습니다")?;
            let mut style = note.font_style.clone();
            if style.size < 8.0 {
                style.size = (16.0 * note.font_scale).clamp(8.0, 96.0);
            }
            style
        };
        let window = app
            .get_webview_window(&crate::windowing::note_label(id))
            .ok_or("노트 창을 찾지 못했습니다")?;
        let raw = window.ns_window().map_err(|err| err.to_string())?;
        let ns_window = unsafe {
            Retained::retain(raw as *mut NSWindow).ok_or("노트 창을 찾지 못했습니다")?
        };
        finish(mtm);
        let responder = StikiesFontResponder::new(mtm);
        let previous = ns_window.firstResponder();
        if !ns_window.makeFirstResponder(Some(&responder)) {
            return Err("글꼴 창으로 포커스를 옮기지 못했습니다".into());
        }
        ns_window.makeMainWindow();
        let manager = NSFontManager::sharedFontManager(mtm);
        let previous_target = manager.target();
        let previous_action = manager.action();
        unsafe {
            manager.setTarget(Some(responder.as_ref()));
            manager.setAction(sel!(changeFont:));
        }
        let font = font_for(&manager, &style);
        manager.setSelectedFont_isMultiple(&font, false);
        let panel = NSFontPanel::sharedFontPanel(mtm);
        panel.setPanelFont_isMultiple(&font, false);
        panel.setEnabled(true);
        panel.setWorksWhenModal(true);
        let attrs = attribute_dict(&style);
        unsafe { manager.setSelectedAttributes_isMultiple(&attrs, false) };
        activate_app();
        panel.makeKeyAndOrderFront(None);
        panel.orderFrontRegardless();
        SESSION.with(|slot| {
            *slot.borrow_mut() = Some(Session {
                app: app.clone(),
                note_id: id.to_string(),
                style,
                window: ns_window,
                responder,
                previous,
                previous_target,
                previous_action,
                seen: panel.isVisible(),
            });
        });
        Ok(true)
    }

    pub fn state() -> FontPanelState {
        let Some(mtm) = MainThreadMarker::new() else {
            return FontPanelState::closed(FontStyle::default());
        };
        let visible = NSFontPanel::sharedFontPanelExists(mtm)
            && NSFontPanel::sharedFontPanel(mtm).isVisible();
        let outcome = SESSION.with(|slot| {
            let mut slot = slot.borrow_mut();
            let Some(session) = slot.as_mut() else {
                return None;
            };
            if visible {
                session.seen = true;
                return Some((true, session.style.clone()));
            }
            if !session.seen {
                return Some((true, session.style.clone()));
            }
            Some((false, session.style.clone()))
        });
        match outcome {
            Some((true, style)) => FontPanelState { open: true, style },
            Some((false, style)) => {
                finish(mtm);
                FontPanelState::closed(style)
            }
            None => FontPanelState::closed(FontStyle::default()),
        }
    }

    fn finish(mtm: MainThreadMarker) {
        let Some(session) = SESSION.with(|slot| slot.borrow_mut().take()) else {
            return;
        };
        let _ = session.window.makeFirstResponder(session.previous.as_deref());
        let manager = NSFontManager::sharedFontManager(mtm);
        let _responder = session.responder;
        unsafe {
            manager.setTarget(session.previous_target.as_deref());
            manager.setAction(session.previous_action);
        }
    }

    fn capture(read_font: bool, read_attrs: bool) {
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        let manager = NSFontManager::sharedFontManager(mtm);
        let mut next = SESSION.with(|slot| {
            slot.borrow().as_ref().map(|session| session.style.clone())
        });
        let Some(style) = next.as_mut() else {
            return;
        };
        if read_font {
            if let Some(font) = manager.selectedFont() {
                read_font_into(style, &manager, &font);
            }
        }
        if read_attrs {
            let base = attribute_dict(style);
            let converted = unsafe { manager.convertAttributes(&base) };
            read_attributes_into(style, &converted);
        }
        let style = clean_font(style.clone());
        commit(style);
    }

    fn capture_document_color() {
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        if !NSColorPanel::sharedColorPanelExists(mtm) {
            return;
        }
        let color = NSColorPanel::sharedColorPanel(mtm).color();
        let Some(css) = css_from_color(&color) else {
            return;
        };
        let mut style = SESSION.with(|slot| {
            slot.borrow().as_ref().map(|session| session.style.clone())
        });
        let Some(style) = style.as_mut() else {
            return;
        };
        style.background = css;
        commit(clean_font(style.clone()));
    }

    fn commit(style: FontStyle) {
        let Some((app, id)) = SESSION.with(|slot| {
            let mut slot = slot.borrow_mut();
            let Some(session) = slot.as_mut() else {
                return None;
            };
            session.style = style.clone();
            Some((session.app.clone(), session.note_id.clone()))
        }) else {
            return;
        };
        let _ = save_style(&app, &id, &style);
    }

    fn font_for(manager: &NSFontManager, style: &FontStyle) -> Retained<NSFont> {
        let size = if style.size >= 8.0 { style.size } else { 16.0 };
        let weight: NSInteger = if style.bold { 9 } else { 5 };
        if !style.family.is_empty() {
            let family = NSString::from_str(&style.family);
            if let Some(font) =
                manager.fontWithFamily_traits_weight_size(&family, traits_of(style), weight, size)
            {
                return font;
            }
        }
        let mut font = NSFont::systemFontOfSize(size);
        if style.bold {
            font = manager.convertFont_toHaveTrait(&font, NSFontTraitMask::BoldFontMask);
        }
        if style.italic {
            font = manager.convertFont_toHaveTrait(&font, NSFontTraitMask::ItalicFontMask);
        }
        font
    }

    fn traits_of(style: &FontStyle) -> NSFontTraitMask {
        let mut traits = NSFontTraitMask::empty();
        if style.bold {
            traits.insert(NSFontTraitMask::BoldFontMask);
        }
        if style.italic {
            traits.insert(NSFontTraitMask::ItalicFontMask);
        }
        traits
    }

    fn read_font_into(style: &mut FontStyle, manager: &NSFontManager, font: &NSFont) {
        if let Some(family) = font.familyName() {
            style.family = family.to_string();
        }
        let size = font.pointSize();
        if size.is_finite() && size > 0.0 {
            style.size = size;
        }
        let traits = manager.traitsOfFont(font);
        style.bold = traits.contains(NSFontTraitMask::BoldFontMask);
        style.italic = traits.contains(NSFontTraitMask::ItalicFontMask);
    }

    fn attribute_dict(style: &FontStyle) -> Retained<NSDictionary<NSString, AnyObject>> {
        let mut keys = Vec::new();
        let mut values = Vec::new();
        if let Some(color) = color_from_css(&style.color) {
            push_attr(&mut keys, &mut values, "NSColor", color);
        }
        if let Some(color) = color_from_css(&style.background) {
            push_attr(&mut keys, &mut values, "NSBackgroundColor", color.clone());
            push_attr(&mut keys, &mut values, "NSDocumentBackgroundColor", color);
        }
        push_attr(
            &mut keys,
            &mut values,
            "NSStrikethrough",
            NSNumber::numberWithInteger(if style.strike { 1 } else { 0 }),
        );
        push_attr(
            &mut keys,
            &mut values,
            "NSUnderline",
            NSNumber::numberWithInteger(if style.underline { 1 } else { 0 }),
        );
        let key_refs: Vec<&NSString> = keys.iter().map(|key| &**key).collect();
        let value_refs: Vec<&AnyObject> = values.iter().map(|value| &**value).collect();
        NSDictionary::from_slices(&key_refs, &value_refs)
    }

    fn push_attr<T: Message>(
        keys: &mut Vec<Retained<NSString>>,
        values: &mut Vec<Retained<AnyObject>>,
        name: &str,
        value: Retained<T>,
    ) {
        keys.push(NSString::from_str(name));
        values.push(upcast(value));
    }

    fn read_attributes_into(style: &mut FontStyle, dict: &NSDictionary<NSString, AnyObject>) {
        if let Some(css) = color_key(dict, "NSColor") {
            style.color = css;
        }
        if let Some(css) = color_key(dict, "NSDocumentBackgroundColor")
            .or_else(|| color_key(dict, "NSBackgroundColor"))
        {
            style.background = css;
        }
        if let Some(value) = flag_key(dict, "NSStrikethrough") {
            style.strike = value;
        }
        if let Some(value) = flag_key(dict, "NSUnderline") {
            style.underline = value;
        }
    }

    fn color_key(dict: &NSDictionary<NSString, AnyObject>, name: &str) -> Option<String> {
        let key = NSString::from_str(name);
        let obj = dict.objectForKey(&key)?;
        let color = obj.downcast_ref::<NSColor>()?;
        css_from_color(color)
    }

    fn flag_key(dict: &NSDictionary<NSString, AnyObject>, name: &str) -> Option<bool> {
        let key = NSString::from_str(name);
        let obj = dict.objectForKey(&key)?;
        let number = obj.downcast_ref::<NSNumber>()?;
        Some(number.integerValue() & 0xff != 0)
    }

    fn color_from_css(css: &str) -> Option<Retained<NSColor>> {
        let hex = css.trim().trim_start_matches('#');
        let bytes = match hex.len() {
            6 => u32::from_str_radix(hex, 16).ok()?,
            3 => {
                let chars: Vec<char> = hex.chars().collect();
                let text: String = chars.into_iter().flat_map(|ch| [ch, ch]).collect();
                u32::from_str_radix(&text, 16).ok()?
            }
            _ => return None,
        };
        let channel = |shift: u32| ((bytes >> shift) & 0xff) as f64 / 255.0;
        Some(NSColor::colorWithSRGBRed_green_blue_alpha(
            channel(16),
            channel(8),
            channel(0),
            1.0,
        ))
    }

    #[allow(deprecated)]
    fn css_from_color(color: &NSColor) -> Option<String> {
        let space = unsafe { &*objc2_app_kit::NSCalibratedRGBColorSpace };
        let rgb = color.colorUsingColorSpaceName(space)?;
        let mut red = 0.0;
        let mut green = 0.0;
        let mut blue = 0.0;
        let mut alpha = 0.0;
        unsafe {
            rgb.getRed_green_blue_alpha(&mut red, &mut green, &mut blue, &mut alpha);
        }
        let channel = |value: f64| (value.clamp(0.0, 1.0) * 255.0).round() as u8;
        Some(format!(
            "#{:02x}{:02x}{:02x}",
            channel(red),
            channel(green),
            channel(blue)
        ))
    }

    fn upcast<T: Message>(obj: Retained<T>) -> Retained<AnyObject> {
        let ptr = Retained::into_raw(obj);
        unsafe { Retained::from_raw(ptr.cast()).unwrap() }
    }

    fn activate_app() {
        let Some(cls) = AnyClass::get(c"NSApplication") else {
            return;
        };
        unsafe {
            let app: *mut AnyObject = msg_send![cls, sharedApplication];
            if !app.is_null() {
                let _: () = msg_send![app, activateIgnoringOtherApps: true];
            }
        }
    }
}

#[cfg(target_os = "windows")]
mod win {
    use super::save_style;
    use crate::model::{clean_font, FontStyle};
    use tauri::Manager;

    #[repr(C)]
    struct LogFontW {
        height: i32,
        width: i32,
        escapement: i32,
        orientation: i32,
        weight: i32,
        italic: u8,
        underline: u8,
        strike_out: u8,
        char_set: u8,
        out_precision: u8,
        clip_precision: u8,
        quality: u8,
        pitch_and_family: u8,
        face_name: [u16; 32],
    }

    #[repr(C)]
    struct ChooseFontW {
        struct_size: u32,
        owner: isize,
        dc: isize,
        log_font: *mut LogFontW,
        point_size: i32,
        flags: u32,
        color: u32,
        cust_data: isize,
        hook: isize,
        template_name: *const u16,
        instance: isize,
        style: *mut u16,
        font_type: u16,
        align: u16,
        size_min: i32,
        size_max: i32,
    }

    #[link(name = "comdlg32")]
    extern "system" {
        fn ChooseFontW(choose: *mut ChooseFontW) -> i32;
    }

    #[link(name = "user32")]
    extern "system" {
        fn GetDC(hwnd: isize) -> isize;
        fn ReleaseDC(hwnd: isize, dc: isize) -> i32;
    }

    #[link(name = "gdi32")]
    extern "system" {
        fn GetDeviceCaps(dc: isize, index: i32) -> i32;
    }

    pub fn open(app: &tauri::AppHandle, id: &str) -> Result<bool, String> {
        let current = {
            let state = app.state::<crate::state::AppState>();
            let store = crate::state::lock_store(&state);
            let note = store.note(id).ok_or("노트를 찾을 수 없습니다")?;
            let mut style = note.font_style.clone();
            if style.size < 8.0 {
                style.size = (16.0 * note.font_scale).clamp(8.0, 96.0);
            }
            style
        };
        let window = app
            .get_webview_window(&crate::windowing::note_label(id))
            .ok_or("노트 창을 찾지 못했습니다")?;
        let owner = window
            .hwnd()
            .map(|handle| {
                let ptr: *mut std::ffi::c_void = unsafe { std::mem::transmute_copy(&handle) };
                ptr as isize
            })
            .unwrap_or(0);
        let Some(next) = choose_font(owner, &current) else {
            return Ok(false);
        };
        save_style(app, id, &next)?;
        Ok(false)
    }

    fn choose_font(owner: isize, current: &FontStyle) -> Option<FontStyle> {
        let mut font = LogFontW {
            height: point_height(owner, current.size.round() as i32),
            width: 0,
            escapement: 0,
            orientation: 0,
            weight: if current.bold { 700 } else { 400 },
            italic: u8::from(current.italic),
            underline: u8::from(current.underline),
            strike_out: u8::from(current.strike),
            char_set: 1,
            out_precision: 0,
            clip_precision: 0,
            quality: 0,
            pitch_and_family: 0,
            face_name: [0; 32],
        };
        encode_face(&mut font.face_name, &current.family);
        let mut choose = ChooseFontW {
            struct_size: std::mem::size_of::<ChooseFontW>() as u32,
            owner,
            dc: 0,
            log_font: &mut font,
            point_size: (current.size.round() as i32) * 10,
            flags: 0x0000_0001 | 0x0000_0040 | 0x0000_0100 | 0x0001_0000 | 0x0000_2000,
            color: color_ref(&current.color),
            cust_data: 0,
            hook: 0,
            template_name: std::ptr::null(),
            instance: 0,
            style: std::ptr::null_mut(),
            font_type: 0,
            align: 0,
            size_min: 8,
            size_max: 96,
        };
        if unsafe { ChooseFontW(&mut choose) } == 0 {
            return None;
        }
        let size = if choose.point_size > 0 {
            (choose.point_size as f64) / 10.0
        } else {
            current.size
        };
        Some(clean_font(FontStyle {
            family: decode_face(&font.face_name),
            size,
            color: color_css(choose.color),
            background: current.background.clone(),
            strike: font.strike_out != 0,
            underline: font.underline != 0,
            bold: font.weight >= 700,
            italic: font.italic != 0,
        }))
    }

    fn point_height(owner: isize, points: i32) -> i32 {
        let points = points.clamp(8, 96);
        let dc = unsafe { GetDC(owner) };
        let dpi = if dc == 0 {
            96
        } else {
            let value = unsafe { GetDeviceCaps(dc, 90) };
            unsafe { ReleaseDC(owner, dc) };
            if value > 0 { value } else { 96 }
        };
        -((points * dpi) / 72).max(1)
    }

    fn encode_face(dest: &mut [u16; 32], family: &str) {
        for (slot, unit) in dest.iter_mut().zip(family.encode_utf16()) {
            *slot = unit;
        }
    }

    fn decode_face(units: &[u16; 32]) -> String {
        let end = units.iter().position(|unit| *unit == 0).unwrap_or(units.len());
        String::from_utf16_lossy(&units[..end]).trim().to_string()
    }

    fn color_ref(css: &str) -> u32 {
        let hex = css.trim().trim_start_matches('#');
        let value = u32::from_str_radix(hex, 16).unwrap_or(0);
        let red = value >> 16 & 0xff;
        let green = value >> 8 & 0xff;
        let blue = value & 0xff;
        red | (green << 8) | (blue << 16)
    }

    fn color_css(color: u32) -> String {
        format!(
            "#{:02x}{:02x}{:02x}",
            color & 0xff,
            (color >> 8) & 0xff,
            (color >> 16) & 0xff
        )
    }
}

#[cfg(target_os = "macos")]
pub fn open(app: &AppHandle, id: &str) -> Result<bool, String> {
    mac::open(app, id)
}

#[cfg(target_os = "windows")]
pub fn open(app: &AppHandle, id: &str) -> Result<bool, String> {
    win::open(app, id)
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub fn open(_app: &AppHandle, _id: &str) -> Result<bool, String> {
    Err("이 운영체제에서는 시스템 글꼴 창을 열 수 없습니다".into())
}

#[cfg(target_os = "macos")]
pub fn state() -> FontPanelState {
    mac::state()
}

#[cfg(not(target_os = "macos"))]
pub fn state() -> FontPanelState {
    FontPanelState::closed(FontStyle::default())
}
