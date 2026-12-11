use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, PhysicalPosition, PhysicalSize,
    WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};

use crate::model::{now_ms, preferred_group, Note, DEFAULT_HEIGHT, DEFAULT_WIDTH, COLLAPSED_HEIGHT};
use crate::state::{lock_set, lock_store, lock_text, AppState};
use crate::tray;

pub const INDEX_WIDTH: f64 = 32.4;
pub const INDEX_HEIGHT: f64 = 148.0;
const INDEX_EDITOR_WIDTH: f64 = 113.6;
const INDEX_EDITOR_HEIGHT: f64 = 400.0;
const INDEX_SHADOW: f64 = 18.0;
const INDEX_PEEK: f64 = 3.0;

pub fn note_label(id: &str) -> String {
    format!("n-{id}")
}

pub fn index_label(id: &str) -> String {
    format!("g-{id}")
}

pub fn create_note(app: &AppHandle, group_id: Option<String>, open: bool) -> String {
    let (x, y) = fresh_position(app);
    let selected = {
        let state = app.state::<AppState>();
        let selected = lock_text(&state.selected_group).clone();
        selected
    };
    let id = {
        let state = app.state::<AppState>();
        let mut store = lock_store(&state);
        let color = store.settings.default_color.clone();
        let now = now_ms();
        let id = crate::model::new_id();
        let group_id = {
            let ids: Vec<String> = store.groups.iter().map(|group| group.id.clone()).collect();
            preferred_group(group_id.as_deref(), &selected, &ids)
        };
        store.notes.push(Note {
            id: id.clone(),
            title: String::new(),
            body_html: String::new(),
            color,
            x,
            y,
            width: DEFAULT_WIDTH,
            height: DEFAULT_HEIGHT,
            pinned: true,
            collapsed: false,
            locked: false,
            seal: String::new(),
            seal_label: String::new(),
            is_open: open,
            listed: !open,
            archived: false,
            font_scale: 1.0,
            opacity: 1.0,
            created_at_ms: now,
            updated_at_ms: now,
            remind_at_ms: None,
            tags: Vec::new(),
            group_id,
            font_style: crate::model::FontStyle::default(),
        });
        store.mark_notes();
        store.flush();
        id
    };
    if open {
        open_note(app, &id);
    }
    announce(app);
    id
}

pub fn open_note(app: &AppHandle, id: &str) {
    let label = note_label(id);
    if let Some(window) = app.get_webview_window(&label) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        return;
    }
    let app = app.clone();
    let id = id.to_string();
    std::thread::spawn(move || {
        if let Err(err) = build_note(&app, &id) {
            eprintln!("note window: {err}");
        }
    });
}

pub fn show_note(app: &AppHandle, id: &str) {
    {
        let state = app.state::<AppState>();
        let store = lock_store(&state);
        if store.note(id).is_none_or(|note| !note.seal.is_empty()) {
            return;
        }
    }
    {
        let state = app.state::<AppState>();
        let mut store = lock_store(&state);
        let Some(note) = store.note_mut(id) else {
            return;
        };
        note.archived = false;
        note.listed = false;
        note.is_open = true;
        store.mark_notes();
        store.flush();
    }
    open_note(app, id);
    announce(app);
}

pub fn show_open_notes(app: &AppHandle) {
    let ids: Vec<String> = {
        let state = app.state::<AppState>();
        let store = lock_store(&state);
        store
            .notes
            .iter()
            .filter(|note| note.is_open && !note.archived && note.seal.is_empty())
            .map(|note| note.id.clone())
            .collect()
    };
    for id in ids {
        open_note(app, &id);
    }
}

pub fn show_all(app: &AppHandle) {
    let ids: Vec<String> = {
        let state = app.state::<AppState>();
        let mut store = lock_store(&state);
        let mut ids = Vec::new();
        for note in &mut store.notes {
            if note.archived || note.listed || !note.seal.is_empty() {
                continue;
            }
            note.is_open = true;
            ids.push(note.id.clone());
        }
        store.mark_notes();
        store.flush();
        ids
    };
    for id in ids {
        open_note(app, &id);
    }
    announce(app);
}

pub fn hide_all(app: &AppHandle) {
    let ids: Vec<String> = app
        .webview_windows()
        .keys()
        .filter_map(|label| label.strip_prefix("n-"))
        .map(|id| id.to_string())
        .collect();
    {
        let state = app.state::<AppState>();
        let mut store = lock_store(&state);
        for note in &mut store.notes {
            note.is_open = false;
        }
        store.mark_notes();
        store.flush();
    }
    for id in ids {
        destroy_note_window(app, &id);
    }
    announce(app);
}

pub fn toggle_notes(app: &AppHandle) {
    let any_open = app
        .webview_windows()
        .keys()
        .any(|label| label.starts_with("n-"));
    if any_open {
        hide_all(app);
    } else {
        show_all(app);
    }
}

pub fn dismiss_note(app: &AppHandle, id: &str) {
    if let Some(window) = app.get_webview_window(&note_label(id)) {
        let state = app.state::<AppState>();
        let mut store = lock_store(&state);
        if let Some(note) = store.note_mut(id) {
            capture_bounds(&window, note);
            note.is_open = false;
            store.mark_notes();
            store.flush();
        }
    } else {
        let state = app.state::<AppState>();
        let mut store = lock_store(&state);
        if let Some(note) = store.note_mut(id) {
            note.is_open = false;
            store.mark_notes();
            store.flush();
        }
    }
    destroy_note_window(app, id);
    announce(app);
}

pub fn close_note_window(app: &AppHandle, id: &str) {
    destroy_note_window(app, id);
}

pub fn close_index(app: &AppHandle, id: &str) {
    if let Some(window) = app.get_webview_window(&index_label(id)) {
        let _ = window.destroy();
    }
}

pub fn reload_open_notes(app: &AppHandle) {
    let ids_on_screen: Vec<String> = app
        .webview_windows()
        .keys()
        .filter_map(|label| label.strip_prefix("n-").map(|id| id.to_string()))
        .collect();
    for id in &ids_on_screen {
        destroy_note_window(app, id);
    }
    show_open_notes(app);
    announce(app);
}

pub fn show_indexes(app: &AppHandle) {
    let ids: Vec<String> = {
        let state = app.state::<AppState>();
        let store = lock_store(&state);
        store.groups.iter().map(|group| group.id.clone()).collect()
    };
    for id in ids {
        open_index(app, &id);
    }
}

pub fn open_index(app: &AppHandle, id: &str) {
    let label = index_label(id);
    if app.get_webview_window(&label).is_some() {
        return;
    }
    let app = app.clone();
    let id = id.to_string();
    std::thread::spawn(move || {
        if let Err(err) = build_index(&app, &id) {
            eprintln!("index window: {err}");
        }
    });
}

pub fn show_group(app: &AppHandle, id: &str) {
    let (show_ids, hide_ids) = {
        let state = app.state::<AppState>();
        let mut store = lock_store(&state);
        if !store.groups.iter().any(|group| group.id == id) {
            return;
        }
        for group in &mut store.groups {
            group.hidden = false;
        }
        store.mark_groups();
        let mut show_ids = Vec::new();
        let mut hide_ids = Vec::new();
        for note in &mut store.notes {
            if note.archived {
                continue;
            }
            if note.group_id == id && !note.listed && note.seal.is_empty() {
                note.is_open = true;
                show_ids.push(note.id.clone());
            } else {
                note.is_open = false;
                hide_ids.push(note.id.clone());
            }
        }
        store.mark_notes();
        store.flush();
        (show_ids, hide_ids)
    };
    for note_id in &hide_ids {
        if let Some(window) = app.get_webview_window(&note_label(note_id)) {
            let state = app.state::<AppState>();
            let mut store = lock_store(&state);
            if let Some(note) = store.note_mut(note_id) {
                capture_bounds(&window, note);
                note.is_open = false;
                store.mark_notes();
            }
        }
    }
    {
        let state = app.state::<AppState>();
        lock_store(&state).flush();
    }
    for note_id in hide_ids {
        destroy_note_window(app, &note_id);
    }
    for note_id in show_ids {
        open_note(app, &note_id);
    }
    {
        let state = app.state::<AppState>();
        *lock_text(&state.selected_group) = id.to_string();
    }
    let _ = app.emit("group-selected", id.to_string());
    let _ = app.emit("group-meta", ());
    announce(app);
}

pub fn toggle_group_hidden(app: &AppHandle, id: &str) {
    let hidden = {
        let state = app.state::<AppState>();
        let mut store = lock_store(&state);
        let Some(group) = store.groups.iter_mut().find(|group| group.id == id) else {
            return;
        };
        group.hidden = !group.hidden;
        let hidden = group.hidden;
        store.mark_groups();
        store.flush();
        hidden
    };
    if hidden {
        hide_all(app);
        let _ = app.emit("group-meta", ());
        return;
    }
    show_group(app, id);
}

pub fn drag_index(app: &AppHandle, id: &str, x: f64, y: f64, commit: bool) {
    let Some(window) = app.get_webview_window(&index_label(id)) else {
        return;
    };
    let scale = window.scale_factor().unwrap_or(1.0).max(0.01);
    let cursor_x = x / scale;
    let cursor_y = y / scale;
    let area = work_area_at(app, cursor_x, cursor_y);
    let (edge, y_ratio) = {
        let state = app.state::<AppState>();
        let store = lock_store(&state);
        let Some(group) = store.groups.iter().find(|group| group.id == id) else {
            return;
        };
        let (mx, my, mw, mh) = area;
        let edge = if cursor_x >= mx + mw * 0.7 {
            "right"
        } else if cursor_x <= mx + mw * 0.3 {
            "left"
        } else {
            group.edge.as_str()
        };
        let height = INDEX_HEIGHT;
        let usable = (mh - height).max(1.0);
        let top = (cursor_y - height / 2.0).clamp(my, my + mh - height);
        let y_ratio = ((top - my) / usable).clamp(0.0, 1.0);
        (edge.to_string(), y_ratio)
    };
        place_index_window(&window, &edge, y_ratio, false, false, area);
    if commit {
        let state = app.state::<AppState>();
        let mut store = lock_store(&state);
        if store.place_group(id, &edge, y_ratio).is_err() {
            return;
        }
    }
}

pub fn set_index_editor(app: &AppHandle, id: &str, open: bool) {
    let Some(window) = app.get_webview_window(&index_label(id)) else {
        return;
    };
    let (edge, y_ratio) = {
        let state = app.state::<AppState>();
        let store = lock_store(&state);
        let Some(group) = store.groups.iter().find(|group| group.id == id) else {
            return;
        };
        (group.edge.clone(), group.y_ratio)
    };
    let area = window_work_area(&window).or_else(|| primary_work_area(app)).unwrap_or((0.0, 0.0, 1440.0, 900.0));
    place_index_window(&window, &edge, y_ratio, open, false, area);
}

pub fn set_index_peek(app: &AppHandle, id: &str, editor: bool, peeked: bool) {
    let Some(window) = app.get_webview_window(&index_label(id)) else {
        return;
    };
    let (edge, y_ratio) = {
        let state = app.state::<AppState>();
        let store = lock_store(&state);
        let Some(group) = store.groups.iter().find(|group| group.id == id) else {
            return;
        };
        (group.edge.clone(), group.y_ratio)
    };
    let area = window_work_area(&window)
        .or_else(|| primary_work_area(app))
        .unwrap_or((0.0, 0.0, 1440.0, 900.0));
    place_index_window(&window, &edge, y_ratio, editor, peeked, area);
}

pub fn apply_index_options(app: &AppHandle) {
    let (always_on_top, all_spaces, windows) = {
        let state = app.state::<AppState>();
        let store = lock_store(&state);
        let windows: Vec<WebviewWindow> = store
            .groups
            .iter()
            .filter_map(|group| app.get_webview_window(&index_label(&group.id)))
            .collect();
        (
            store.settings.index_always_on_top,
            store.settings.index_on_all_spaces,
            windows,
        )
    };
    set_index_levels(app, windows, always_on_top, all_spaces);
}

fn set_index_levels(
    app: &AppHandle,
    windows: Vec<WebviewWindow>,
    always_on_top: bool,
    all_spaces: bool,
) {
    if windows.is_empty() {
        return;
    }
    let _ = app.run_on_main_thread(move || {
        for window in windows {
            set_index_level(&window, always_on_top, all_spaces);
        }
    });
}

fn set_index_level(window: &WebviewWindow, always_on_top: bool, all_spaces: bool) {
    #[cfg(target_os = "macos")]
    {
        use objc2::rc::Retained;
        use objc2_app_kit::{
            NSFloatingWindowLevel, NSNormalWindowLevel, NSWindow, NSWindowCollectionBehavior,
        };
        let Ok(raw) = window.ns_window() else {
            return;
        };
        let Some(ns_window) = (unsafe { Retained::retain(raw as *mut NSWindow) }) else {
            return;
        };
        let spaces = NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::FullScreenAuxiliary;
        let mut behavior = ns_window.collectionBehavior();
        if all_spaces {
            behavior |= spaces;
        } else {
            behavior &= !spaces;
        }
        ns_window.setCollectionBehavior(behavior);
        if always_on_top {
            ns_window.setLevel(NSFloatingWindowLevel);
            ns_window.orderFrontRegardless();
        } else {
            ns_window.setLevel(NSNormalWindowLevel);
            ns_window.orderBack(None);
        }
        return;
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = window.set_always_on_top(always_on_top);
        let _ = window.set_visible_on_all_workspaces(all_spaces);
    }
}

pub fn open_finder(app: &AppHandle) {
    open_tool(app, "finder", "노트 목록", 440.0, 580.0);
}

pub fn open_settings(app: &AppHandle) {
    open_tool(app, "settings", "설정", 460.0, 660.0);
}

pub fn apply_pinned(app: &AppHandle, id: &str, pinned: bool) {
    if let Some(window) = app.get_webview_window(&note_label(id)) {
        let _ = window.set_always_on_top(pinned);
    }
}

pub fn apply_collapsed(app: &AppHandle, id: &str, collapsed: bool, width: f64, height: f64) {
    if let Some(window) = app.get_webview_window(&note_label(id)) {
        let _ = window.set_resizable(!collapsed);
        let next = if collapsed { COLLAPSED_HEIGHT } else { height };
        let _ = window.set_size(LogicalSize::new(width, next));
    }
}

pub fn set_note_title(app: &AppHandle, id: &str, title: &str) {
    if let Some(window) = app.get_webview_window(&note_label(id)) {
        let label = if title.trim().is_empty() {
            "Stikies"
        } else {
            title
        };
        let _ = window.set_title(label);
    }
}

fn announce(app: &AppHandle) {
    let _ = app.emit("library-changed", ());
    tray::refresh(app);
}

fn destroy_note_window(app: &AppHandle, id: &str) {
    {
        let state = app.state::<AppState>();
        lock_set(&state.allow_close).insert(id.to_string());
    }
    if let Some(window) = app.get_webview_window(&note_label(id)) {
        let _ = window.destroy();
    }
}

fn open_tool(app: &AppHandle, label: &str, title: &str, width: f64, height: f64) {
    if let Some(window) = app.get_webview_window(label) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        return;
    }
    let app = app.clone();
    let label = label.to_string();
    let title = title.to_string();
    std::thread::spawn(move || {
        let builder = WebviewWindowBuilder::new(
            &app,
            &label,
            WebviewUrl::App("index.html".into()),
        )
        .title(title)
        .inner_size(width, height)
        .min_inner_size(380.0, 460.0)
        .resizable(true)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .skip_taskbar(true)
        .always_on_top(true)
        .center()
        .focused(true);
        #[cfg(debug_assertions)]
        let builder = builder.devtools(true);
        if let Err(err) = builder.build() {
            eprintln!("tool window: {err}");
        }
    });
}

fn build_note(app: &AppHandle, id: &str) -> tauri::Result<()> {
    let label = note_label(id);
    {
        let state = app.state::<AppState>();
        let mut opening = lock_set(&state.opening);
        if app.get_webview_window(&label).is_some() || !opening.insert(id.to_string()) {
            return Ok(());
        }
    }
    let _guard = OpeningGuard {
        app: app.clone(),
        id: id.to_string(),
    };
    let note = {
        let state = app.state::<AppState>();
        let store = lock_store(&state);
        store.note(id).cloned()
    };
    let Some(note) = note else {
        return Ok(());
    };
    let (x, y) = resolved_position(app, &note);
    {
        let state = app.state::<AppState>();
        let mut store = lock_store(&state);
        if let Some(saved) = store.note_mut(id) {
            if !saved.x.is_finite() || !saved.y.is_finite() {
                saved.x = x;
                saved.y = y;
                store.mark_notes();
                store.flush();
            }
        }
    }
    let height = if note.collapsed {
        COLLAPSED_HEIGHT
    } else {
        note.height
    };
    let title = if note.title.trim().is_empty() {
        "Stikies".to_string()
    } else {
        note.title.clone()
    };
    let builder = WebviewWindowBuilder::new(app, &label, WebviewUrl::App("index.html".into()))
        .title(title)
        .inner_size(note.width, height)
        .min_inner_size(280.0, COLLAPSED_HEIGHT)
        .position(x, y)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .skip_taskbar(true)
        .always_on_top(note.pinned)
        .resizable(!note.collapsed)
        .focused(true)
        .visible(true)
        .zoom_hotkeys_enabled(false);
    #[cfg(debug_assertions)]
    let builder = builder.devtools(true);
    let window = builder.build()?;
    attach_note_events(window, id.to_string());
    Ok(())
}

fn attach_note_events(window: WebviewWindow, id: String) {
    let app = window.app_handle().clone();
    window.on_window_event(move |event| match event {
        WindowEvent::Moved(pos) => remember_position(&app, &id, *pos),
        WindowEvent::Resized(size) => remember_size(&app, &id, *size),
        WindowEvent::CloseRequested { api, .. } => {
            let state = app.state::<AppState>();
            let allowed = lock_set(&state.allow_close).contains(&id);
            if allowed {
                return;
            }
            api.prevent_close();
            let app = app.clone();
            let id = id.clone();
            std::thread::spawn(move || dismiss_note(&app, &id));
        }
        _ => {}
    });
}

fn remember_position(app: &AppHandle, id: &str, pos: PhysicalPosition<i32>) {
    let scale = scale_of(app, id);
    let x = pos.x as f64 / scale;
    let y = pos.y as f64 / scale;
    let state = app.state::<AppState>();
    let mut store = lock_store(&state);
    let Some(note) = store.note_mut(id) else {
        return;
    };
    if (note.x - x).abs() < 0.5 && (note.y - y).abs() < 0.5 {
        return;
    }
    note.x = x;
    note.y = y;
    store.mark_notes();
}

fn remember_size(app: &AppHandle, id: &str, size: PhysicalSize<u32>) {
    let scale = scale_of(app, id);
    let width = size.width as f64 / scale;
    let height = size.height as f64 / scale;
    let state = app.state::<AppState>();
    let mut store = lock_store(&state);
    let Some(note) = store.note_mut(id) else {
        return;
    };
    if !width.is_finite() || width < 80.0 {
        return;
    }
    let height_changed = !note.collapsed && (note.height - height).abs() >= 0.5 && height > 80.0;
    let width_changed = (note.width - width).abs() >= 0.5;
    if !height_changed && !width_changed {
        return;
    }
    note.width = width;
    if height_changed {
        note.height = height;
    }
    store.mark_notes();
}

fn capture_bounds(window: &WebviewWindow, note: &mut Note) {
    let scale = window.scale_factor().unwrap_or(1.0).max(0.01);
    if let Ok(pos) = window.outer_position() {
        note.x = pos.x as f64 / scale;
        note.y = pos.y as f64 / scale;
    }
    if let Ok(size) = window.inner_size() {
        let width = size.width as f64 / scale;
        let height = size.height as f64 / scale;
        if width > 80.0 {
            note.width = width;
        }
        if !note.collapsed && height > 80.0 {
            note.height = height;
        }
    }
}

fn scale_of(app: &AppHandle, id: &str) -> f64 {
    app.get_webview_window(&note_label(id))
        .and_then(|window| window.scale_factor().ok())
        .unwrap_or(1.0)
        .max(0.01)
}

fn resolved_position(app: &AppHandle, note: &Note) -> (f64, f64) {
    if note.x.is_finite() && note.y.is_finite() && on_any_monitor(app, note.x, note.y, note.width) {
        return (note.x, note.y);
    }
    fresh_position(app)
}

fn fresh_position(app: &AppHandle) -> (f64, f64) {
    let area = cursor_monitor(app)
        .or_else(|| app.primary_monitor().ok().flatten())
        .map(|monitor| monitor_work_area(&monitor))
        .unwrap_or((0.0, 0.0, 1440.0, 900.0));
    center_in(area, DEFAULT_WIDTH, DEFAULT_HEIGHT)
}

fn cursor_monitor(app: &AppHandle) -> Option<tauri::Monitor> {
    let cursor = app.cursor_position().ok()?;
    app.available_monitors().ok()?.into_iter().find(|monitor| {
        let pos = monitor.position();
        let size = monitor.size();
        let left = pos.x as f64;
        let top = pos.y as f64;
        cursor.x >= left
            && cursor.x < left + size.width as f64
            && cursor.y >= top
            && cursor.y < top + size.height as f64
    })
}

fn monitor_work_area(monitor: &tauri::Monitor) -> (f64, f64, f64, f64) {
    let scale = monitor.scale_factor().max(0.01);
    let area = monitor.work_area();
    (
        area.position.x as f64 / scale,
        area.position.y as f64 / scale,
        area.size.width as f64 / scale,
        area.size.height as f64 / scale,
    )
}

fn center_in(area: (f64, f64, f64, f64), width: f64, height: f64) -> (f64, f64) {
    let (mx, my, mw, mh) = area;
    let x = mx + (mw - width) / 2.0;
    let y = my + (mh - height) / 2.0;
    (
        x.clamp(mx, (mx + mw - width).max(mx)),
        y.clamp(my, (my + mh - height).max(my)),
    )
}

fn on_any_monitor(app: &AppHandle, x: f64, y: f64, width: f64) -> bool {
    let Ok(monitors) = app.available_monitors() else {
        return true;
    };
    if monitors.is_empty() {
        return true;
    }
    monitors.iter().any(|monitor| {
        let scale = monitor.scale_factor().max(0.01);
        let mx = monitor.position().x as f64 / scale;
        let my = monitor.position().y as f64 / scale;
        let mw = monitor.size().width as f64 / scale;
        let mh = monitor.size().height as f64 / scale;
        x < mx + mw - 40.0 && x + width > mx + 20.0 && y < my + mh - 40.0 && y + 36.0 > my
    })
}

fn build_index(app: &AppHandle, id: &str) -> tauri::Result<()> {
    let label = index_label(id);
    {
        let state = app.state::<AppState>();
        let mut opening = lock_set(&state.opening);
        if app.get_webview_window(&label).is_some() || !opening.insert(id.to_string()) {
            return Ok(());
        }
    }
    let _guard = OpeningGuard {
        app: app.clone(),
        id: id.to_string(),
    };
    let (group, always_on_top, auto_hide, all_spaces) = {
        let state = app.state::<AppState>();
        let store = lock_store(&state);
        let group = store.groups.iter().find(|group| group.id == id).cloned();
        (
            group,
            store.settings.index_always_on_top,
            store.settings.index_auto_hide,
            store.settings.index_on_all_spaces,
        )
    };
    let Some(group) = group else {
        return Ok(());
    };
    let (start_width, start_height) = if auto_hide {
        (INDEX_PEEK, INDEX_HEIGHT)
    } else {
        (INDEX_WIDTH + INDEX_SHADOW, INDEX_HEIGHT + INDEX_SHADOW * 2.0)
    };
    let window = WebviewWindowBuilder::new(app, &label, WebviewUrl::App("index.html".into()))
        .title(group.name.clone())
        .inner_size(start_width, start_height)
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .skip_taskbar(true)
        .always_on_top(always_on_top)
        .focused(false)
        .visible(true)
        .accept_first_mouse(true)
        .build()?;
    let area = primary_work_area(app).unwrap_or((0.0, 0.0, 1440.0, 900.0));
    place_index_window(&window, &group.edge, group.y_ratio, false, auto_hide, area);
    let index_id = id.to_string();
    window.on_window_event(move |event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            let _ = index_id;
        }
    });
    set_index_levels(app, vec![window], always_on_top, all_spaces);
    Ok(())
}

fn window_work_area(window: &WebviewWindow) -> Option<(f64, f64, f64, f64)> {
    let monitor = window.current_monitor().ok().flatten()?;
    let scale = monitor.scale_factor().max(0.01);
    let pos = monitor.position();
    let size = monitor.size();
    Some((
        pos.x as f64 / scale,
        pos.y as f64 / scale,
        size.width as f64 / scale,
        size.height as f64 / scale,
    ))
}

fn place_index_window(
    window: &WebviewWindow,
    edge: &str,
    y_ratio: f64,
    editor: bool,
    peeked: bool,
    area: (f64, f64, f64, f64),
) {
    let (mx, my, mw, mh) = area;
    if peeked {
        let width = INDEX_PEEK;
        let height = INDEX_HEIGHT;
        let usable = (mh - height).max(1.0);
        let y = (my + y_ratio.clamp(0.0, 1.0) * usable).clamp(my, (my + mh - height).max(my));
        let x = if edge == "right" { mx + mw - width } else { mx };
        let _ = window.set_size(LogicalSize::new(width, height));
        let _ = window.set_position(LogicalPosition::new(x, y));
        return;
    }
    let content_width = if editor {
        INDEX_WIDTH + INDEX_EDITOR_WIDTH
    } else {
        INDEX_WIDTH
    };
    let content_height = if editor {
        INDEX_EDITOR_HEIGHT.max(INDEX_HEIGHT)
    } else {
        INDEX_HEIGHT
    };
    let width = content_width + INDEX_SHADOW;
    let height = content_height + INDEX_SHADOW * 2.0;
    let (mx, my, mw, mh) = area;
    let usable = (mh - INDEX_HEIGHT).max(1.0);
    let visual_top = my + y_ratio.clamp(0.0, 1.0) * usable;
    let y = (visual_top - INDEX_SHADOW).clamp(my, (my + mh - height).max(my));
    let x = if edge == "right" {
        mx + mw - width
    } else {
        mx
    };
    let _ = window.set_size(LogicalSize::new(width, height));
    let _ = window.set_position(LogicalPosition::new(x, y));
}

fn work_area_at(app: &AppHandle, x: f64, y: f64) -> (f64, f64, f64, f64) {
    if let Ok(monitors) = app.available_monitors() {
        for monitor in monitors {
            let scale = monitor.scale_factor().max(0.01);
            let mx = monitor.position().x as f64 / scale;
            let my = monitor.position().y as f64 / scale;
            let mw = monitor.size().width as f64 / scale;
            let mh = monitor.size().height as f64 / scale;
            if x >= mx && x <= mx + mw && y >= my && y <= my + mh {
                return (mx, my, mw, mh);
            }
        }
    }
    primary_work_area(app).unwrap_or((0.0, 0.0, 1440.0, 900.0))
}

fn primary_work_area(app: &AppHandle) -> Option<(f64, f64, f64, f64)> {
    let monitor = app.primary_monitor().ok().flatten()?;
    let scale = monitor.scale_factor().max(0.01);
    let pos = monitor.position();
    let size = monitor.size();
    Some((
        pos.x as f64 / scale,
        pos.y as f64 / scale,
        size.width as f64 / scale,
        size.height as f64 / scale,
    ))
}

struct OpeningGuard {
    app: AppHandle,
    id: String,
}

impl Drop for OpeningGuard {
    fn drop(&mut self) {
        let state = self.app.state::<AppState>();
        lock_set(&state.opening).remove(&self.id);
    }
}
