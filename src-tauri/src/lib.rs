mod ai;
mod font_panel;
mod model;
mod state;
mod store;
mod tray;
mod windowing;

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use base64::Engine;
use image::codecs::png::PngEncoder;
use image::{ExtendedColorType, ImageEncoder};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

use crate::model::{
    clamp_opacity, clean_font, color_or_default, now_ms, ai_model_or_default, record_quality_or_default, record_volume_or_default, window_label, AssetDto, ClipDto, FontStyle,
    NoteDto, NoteSummary, SettingsDto,
};
use crate::state::{lock_drag, lock_store, lock_text, AppState, RecordingClipboard};
use crate::windowing::note_label;

static QUITTING: AtomicBool = AtomicBool::new(false);

pub fn run() {
    let state = AppState::load();
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            windowing::show_all(&app);
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .manage(state)
        .setup(|app| {
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            tray::install(app)?;
            register_shortcuts(app)?;
            let open_on_login = {
                let state = app.state::<AppState>();
                let store = lock_store(&state);
                store.settings.open_on_login
            };
            let _ = set_login(app.handle(), open_on_login);
            let restore = {
                let state = app.state::<AppState>();
                let store = lock_store(&state);
                store.settings.restore_on_start
            };
            if restore {
                windowing::show_open_notes(app.handle());
            }
            windowing::show_indexes(app.handle());
            start_maintenance(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_note,
            list_notes,
            save_note,
            set_note_tags,
            set_note_color,
            set_note_pinned,
            set_note_collapsed,
            set_note_locked,
            seal_note,
            unseal_note,
            set_note_font_scale,
            set_note_font,
            open_note_font_panel,
            note_font_panel_state,
            set_note_opacity,
            open_note_list,
            dock_note,
            consume_preview_note,
            set_reminder,
            dismiss_note,
            archive_note,
            restore_note,
            destroy_note,
            empty_trash,
            duplicate_note,
            create_note,
            list_groups,
            create_group,
            update_group,
            delete_group,
            assign_note_group,
            show_group,
            select_group,
            selected_group,
            toggle_group_hidden,
            drag_index,
            set_index_editor,
            set_index_options,
            set_index_peek,
            cursor_over_index,
            consume_group_prompt,
            focus_note,
            save_asset,
            note_assets,
            read_clipboard,
            copy_recording,
            paste_recording,
            get_settings,
            pick_data_dir,
            change_data_dir,
            set_open_on_login,
            set_restore_on_start,
            set_default_color,
            set_record_quality,
            set_record_volume,
            set_ai_enabled,
            set_ai_auto_title,
            ai_models,
            download_ai_model,
            polish_selection,
            suggest_title,
            summarize_note,
            open_data_dir,
            open_url,
            pointer_sample,
            window_geom,
            set_window_bounds,
            begin_note_drag,
            end_note_drag,
            finish_note_drag,
            dragged_note,
        ])
        .build(tauri::generate_context!())
        .expect("Stikies를 시작하지 못했습니다")
        .run(|app, event| {
            if let tauri::RunEvent::ExitRequested { api, .. } = event {
                if let Some(state) = app.try_state::<AppState>() {
                    lock_store(&state).flush();
                }
                if !QUITTING.load(Ordering::SeqCst) {
                    api.prevent_exit();
                }
            }
        });
}

pub fn quit(app: &AppHandle) {
    QUITTING.store(true, Ordering::SeqCst);
    if let Some(state) = app.try_state::<AppState>() {
        lock_store(&state).flush();
    }
    app.exit(0);
}

fn register_shortcuts(app: &tauri::App) -> tauri::Result<()> {
    let mods = Modifiers::CONTROL | Modifiers::SHIFT;
    let newer = Shortcut::new(Some(mods), Code::KeyN);
    let finder = Shortcut::new(Some(mods), Code::KeyF);
    let hider = Shortcut::new(Some(mods), Code::KeyH);
    app.handle().plugin(
        tauri_plugin_global_shortcut::Builder::new()
            .with_handler(move |app, shortcut, event| {
                if event.state() != ShortcutState::Pressed {
                    return;
                }
                if shortcut == &newer {
                    windowing::create_note(app, None, true);
                } else if shortcut == &finder {
                    windowing::open_finder(app);
                } else if shortcut == &hider {
                    windowing::toggle_notes(app);
                }
            })
            .build(),
    )?;
    let shortcuts = app.global_shortcut();
    for shortcut in [newer, finder, hider] {
        if let Err(err) = shortcuts.register(shortcut) {
            eprintln!("단축키를 등록하지 못했습니다: {err}");
        }
    }
    Ok(())
}

fn start_maintenance(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(800));
        if QUITTING.load(Ordering::SeqCst) {
            break;
        }
        {
            let state = app.state::<AppState>();
            lock_store(&state).flush();
        }
        fire_due_reminders(&app);
    });
}

fn fire_due_reminders(app: &AppHandle) {
    let now = now_ms();
    let due: Vec<String> = {
        let state = app.state::<AppState>();
        let mut store = lock_store(&state);
        let mut due = Vec::new();
        for note in &mut store.notes {
            if note.archived || !note.seal.is_empty() {
                continue;
            }
            if note.remind_at_ms.is_some_and(|at| at <= now) {
                note.remind_at_ms = None;
                note.listed = false;
                note.is_open = true;
                note.collapsed = false;
                due.push(note.id.clone());
            }
        }
        if !due.is_empty() {
            store.mark_notes();
            store.flush();
        }
        due
    };
    if due.is_empty() {
        return;
    }
    for id in &due {
        let (width, height) = {
            let state = app.state::<AppState>();
            let store = lock_store(&state);
            store
                .note(id)
                .map(|note| (note.width, note.height))
                .unwrap_or((360.0, 460.0))
        };
        windowing::apply_collapsed(app, id, false, width, height);
        windowing::open_note(app, id);
        let _ = app.emit_to(note_label(id), "note-meta", ());
    }
    let _ = app.emit("library-changed", ());
    tray::refresh(app);
}

fn changed(app: &AppHandle) {
    let _ = app.emit("library-changed", ());
    tray::refresh(app);
}

#[tauri::command]
fn get_note(app: AppHandle, id: String) -> Result<NoteDto, String> {
    let state = app.state::<AppState>();
    let store = lock_store(&state);
    store.dto(&id).ok_or_else(|| "노트를 찾을 수 없습니다".into())
}

#[tauri::command]
fn list_notes(app: AppHandle, archived: bool) -> Vec<NoteSummary> {
    let state = app.state::<AppState>();
    let store = lock_store(&state);
    store.summaries(archived)
}

#[tauri::command]
fn save_note(app: AppHandle, id: String, title: String, body_html: String) -> Result<(), String> {
    let label = {
        let state = app.state::<AppState>();
        let mut store = lock_store(&state);
        store.save_body(&id, title, body_html)?;
        store.note(&id).map(window_label).unwrap_or_default()
    };
    windowing::set_note_title(&app, &id, &label);
    changed(&app);
    Ok(())
}

#[tauri::command]
fn set_note_tags(app: AppHandle, id: String, tags: Vec<String>) -> Result<Vec<String>, String> {
    let saved = {
        let state = app.state::<AppState>();
        let mut store = lock_store(&state);
        store.set_tags(&id, &tags)?
    };
    changed(&app);
    Ok(saved)
}

#[tauri::command]
fn set_note_color(app: AppHandle, id: String, color: String) -> Result<(), String> {
    let color = color_or_default(&color);
    {
        let state = app.state::<AppState>();
        let mut store = lock_store(&state);
        let note = store.note_mut(&id).ok_or("노트를 찾을 수 없습니다")?;
        if note.locked {
            return Err("잠긴 메모는 수정할 수 없습니다".into());
        }
        note.color = color;
        note.updated_at_ms = now_ms();
        store.mark_notes();
        store.flush();
    }
    changed(&app);
    Ok(())
}

#[tauri::command]
fn set_note_pinned(app: AppHandle, id: String, pinned: bool) -> Result<(), String> {
    {
        let state = app.state::<AppState>();
        let mut store = lock_store(&state);
        let note = store.note_mut(&id).ok_or("노트를 찾을 수 없습니다")?;
        note.pinned = pinned;
        store.mark_notes();
        store.flush();
    }
    windowing::apply_pinned(&app, &id, pinned);
    changed(&app);
    Ok(())
}

#[tauri::command]
fn set_note_collapsed(app: AppHandle, id: String, collapsed: bool) -> Result<(), String> {
    let (width, height) = {
        let state = app.state::<AppState>();
        let mut store = lock_store(&state);
        let note = store.note_mut(&id).ok_or("노트를 찾을 수 없습니다")?;
        note.collapsed = collapsed;
        let size = (note.width, note.height);
        store.mark_notes();
        store.flush();
        size
    };
    windowing::apply_collapsed(&app, &id, collapsed, width, height);
    Ok(())
}

#[tauri::command]
fn set_note_locked(app: AppHandle, id: String, locked: bool) -> Result<(), String> {
    {
        let state = app.state::<AppState>();
        let mut store = lock_store(&state);
        let note = store.note_mut(&id).ok_or("노트를 찾을 수 없습니다")?;
        note.locked = locked;
        store.mark_notes();
        store.flush();
    }
    changed(&app);
    Ok(())
}

#[tauri::command]
fn set_note_font_scale(app: AppHandle, id: String, font_scale: f64) -> Result<(), String> {
    let state = app.state::<AppState>();
    let mut store = lock_store(&state);
    let note = store.note_mut(&id).ok_or("노트를 찾을 수 없습니다")?;
    if note.locked {
        return Err("잠긴 메모는 수정할 수 없습니다".into());
    }
    note.font_scale = font_scale.clamp(0.85, 1.45);
    store.mark_notes();
    store.flush();
    Ok(())
}

#[tauri::command]
fn set_note_font(app: AppHandle, id: String, style: FontStyle) -> Result<(), String> {
    font_panel::save_style(&app, &id, &clean_font(style))
}

#[tauri::command]
fn open_note_font_panel(app: AppHandle, id: String) -> Result<bool, String> {
    font_panel::open(&app, &id)
}

#[tauri::command]
fn note_font_panel_state() -> font_panel::FontPanelState {
    font_panel::state()
}

#[tauri::command]
fn set_note_opacity(app: AppHandle, id: String, opacity: f64) -> Result<(), String> {
    let state = app.state::<AppState>();
    let mut store = lock_store(&state);
    let note = store.note_mut(&id).ok_or("노트를 찾을 수 없습니다")?;
    note.opacity = clamp_opacity(opacity);
    store.mark_notes();
    store.flush();
    Ok(())
}

#[tauri::command]
fn open_note_list(app: AppHandle) {
    windowing::open_finder(&app);
}

#[tauri::command]
fn dock_note(app: AppHandle, id: String) -> Result<(), String> {
    {
        let state = app.state::<AppState>();
        let store = lock_store(&state);
        if store.note(&id).is_none() {
            return Err("노트를 찾을 수 없습니다".into());
        }
    }
    {
        let state = app.state::<AppState>();
        let mut store = lock_store(&state);
        if let Some(note) = store.note_mut(&id) {
            note.listed = true;
            store.mark_notes();
            store.flush();
        }
    }
    windowing::dismiss_note(&app, &id);
    {
        let state = app.state::<AppState>();
        *lock_drag(&state.preview_note) = Some(id.clone());
    }
    windowing::open_finder(&app);
    let _ = app.emit_to("finder", "preview-note", id);
    Ok(())
}

#[tauri::command]
fn consume_preview_note(app: AppHandle) -> Option<String> {
    let state = app.state::<AppState>();
    let id = lock_drag(&state.preview_note).take();
    id
}

pub fn set_startup(app: &AppHandle, enabled: bool) -> Result<(), String> {
    set_login(app, enabled)?;
    {
        let state = app.state::<AppState>();
        let mut store = lock_store(&state);
        store.settings.open_on_login = enabled;
        store.mark_settings();
        store.flush();
    }
    tray::refresh(app);
    Ok(())
}

#[tauri::command]
fn set_reminder(app: AppHandle, id: String, remind_at_ms: Option<i64>) -> Result<(), String> {
    {
        let state = app.state::<AppState>();
        let mut store = lock_store(&state);
        let note = store.note_mut(&id).ok_or("노트를 찾을 수 없습니다")?;
        if note.locked {
            return Err("잠긴 메모는 수정할 수 없습니다".into());
        }
        note.remind_at_ms = remind_at_ms;
        store.mark_notes();
        store.flush();
    }
    changed(&app);
    Ok(())
}

#[tauri::command]
fn dismiss_note(app: AppHandle, id: String) -> Result<(), String> {
    windowing::dismiss_note(&app, &id);
    Ok(())
}

#[tauri::command]
fn archive_note(app: AppHandle, id: String) -> Result<(), String> {
    {
        let state = app.state::<AppState>();
        let mut store = lock_store(&state);
        store.archive(&id)?;
    }
    windowing::close_note_window(&app, &id);
    changed(&app);
    Ok(())
}

#[tauri::command]
fn restore_note(app: AppHandle, id: String) -> Result<(), String> {
    {
        let state = app.state::<AppState>();
        let mut store = lock_store(&state);
        store.restore(&id)?;
    }
    changed(&app);
    Ok(())
}

#[tauri::command]
fn destroy_note(app: AppHandle, id: String) -> Result<(), String> {
    {
        let state = app.state::<AppState>();
        let mut store = lock_store(&state);
        store.destroy_note(&id)?;
    }
    windowing::close_note_window(&app, &id);
    changed(&app);
    Ok(())
}

#[tauri::command]
fn empty_trash(app: AppHandle) -> Result<(), String> {
    {
        let state = app.state::<AppState>();
        let mut store = lock_store(&state);
        store.empty_trash()?;
    }
    changed(&app);
    Ok(())
}

#[tauri::command]
fn duplicate_note(app: AppHandle, id: String) -> Result<String, String> {
    let new_id = {
        let state = app.state::<AppState>();
        let mut store = lock_store(&state);
        store.duplicate(&id)?
    };
    windowing::open_note(&app, &new_id);
    changed(&app);
    Ok(new_id)
}

#[tauri::command]
fn create_note(app: AppHandle, group_id: Option<String>, open: Option<bool>) -> String {
    windowing::create_note(&app, group_id, open.unwrap_or(true))
}

#[tauri::command]
fn list_groups(app: AppHandle) -> Vec<crate::model::GroupDto> {
    let state = app.state::<AppState>();
    let store = lock_store(&state);
    store.group_dtos()
}

#[tauri::command]
fn create_group(app: AppHandle, name: String) -> Result<crate::model::GroupDto, String> {
    let created = {
        let state = app.state::<AppState>();
        let mut store = lock_store(&state);
        store.create_group(&name)?
    };
    windowing::open_index(&app, &created.id);
    changed(&app);
    Ok(created)
}

#[tauri::command]
fn update_group(app: AppHandle, id: String, name: String, color: String) -> Result<(), String> {
    {
        let state = app.state::<AppState>();
        let mut store = lock_store(&state);
        store.update_group(&id, &name, &color)?;
    }
    let _ = app.emit_to(windowing::index_label(&id), "group-meta", ());
    changed(&app);
    Ok(())
}

#[tauri::command]
fn delete_group(app: AppHandle, id: String) -> Result<(), String> {
    let (archived_ids, replacement) = {
        let state = app.state::<AppState>();
        let mut store = lock_store(&state);
        store.delete_group(&id)?
    };
    for note_id in archived_ids {
        windowing::close_note_window(&app, &note_id);
    }
    windowing::close_index(&app, &id);
    if let Some(new_id) = &replacement {
        windowing::open_index(&app, new_id);
    }
    let next_selected = {
        let state = app.state::<AppState>();
        let current = lock_text(&state.selected_group).clone();
        if current == id {
            let next = replacement.clone().unwrap_or_else(|| {
                let store = lock_store(&state);
                store.default_group_id()
            });
            *lock_text(&state.selected_group) = next.clone();
            Some(next)
        } else {
            None
        }
    };
    if let Some(next) = next_selected {
        let _ = app.emit("group-selected", next);
    }
    changed(&app);
    Ok(())
}

#[tauri::command]
fn assign_note_group(app: AppHandle, note_id: String, group_id: String) -> Result<(), String> {
    {
        let state = app.state::<AppState>();
        let mut store = lock_store(&state);
        store.assign_note_group(&note_id, &group_id)?;
    }
    changed(&app);
    Ok(())
}

#[tauri::command]
fn show_group(app: AppHandle, id: String) {
    windowing::show_group(&app, &id);
}

#[tauri::command]
fn select_group(app: AppHandle, id: String) {
    let state = app.state::<AppState>();
    let known = {
        let store = lock_store(&state);
        store.groups.iter().any(|group| group.id == id)
    };
    if !known {
        return;
    }
    *lock_text(&state.selected_group) = id.clone();
    let _ = app.emit("group-selected", id);
}

#[tauri::command]
fn selected_group(app: AppHandle) -> String {
    let state = app.state::<AppState>();
    let selected = lock_text(&state.selected_group).clone();
    selected
}

#[tauri::command]
fn toggle_group_hidden(app: AppHandle, id: String) {
    windowing::toggle_group_hidden(&app, &id);
}

#[tauri::command]
fn drag_index(app: AppHandle, id: String, x: f64, y: f64, commit: bool) {
    windowing::drag_index(&app, &id, x, y, commit);
}

#[tauri::command]
fn set_index_editor(app: AppHandle, id: String, open: bool) {
    windowing::set_index_editor(&app, &id, open);
}

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct IndexChrome {
    always_on_top: bool,
    auto_hide: bool,
    all_spaces: bool,
}

#[tauri::command]
fn set_index_options(app: AppHandle, always_on_top: bool, auto_hide: bool, all_spaces: bool) {
    let chrome = {
        let state = app.state::<AppState>();
        let mut store = lock_store(&state);
        store.set_index_options(always_on_top, auto_hide, all_spaces);
        IndexChrome {
            always_on_top: store.settings.index_always_on_top,
            auto_hide: store.settings.index_auto_hide,
            all_spaces: store.settings.index_on_all_spaces,
        }
    };
    windowing::apply_index_options(&app);
    let _ = app.emit(
        "index-chrome",
        serde_json::json!({
            "alwaysOnTop": chrome.always_on_top,
            "autoHide": chrome.auto_hide,
            "allSpaces": chrome.all_spaces,
        }),
    );
}

#[tauri::command]
fn set_index_peek(app: AppHandle, id: String, editor: bool, peeked: bool) {
    windowing::set_index_peek(&app, &id, editor, peeked);
}

#[tauri::command]
fn cursor_over_index(app: AppHandle, window: tauri::WebviewWindow) -> bool {
    let Ok(cursor) = app.cursor_position() else {
        return false;
    };
    let Ok(pos) = window.outer_position() else {
        return false;
    };
    let Ok(size) = window.outer_size() else {
        return false;
    };
    let scale = window.scale_factor().unwrap_or(1.0).max(0.01);
    let pad = 8.0 * scale;
    let left = pos.x as f64 - pad;
    let top = pos.y as f64 - pad;
    let right = pos.x as f64 + size.width as f64 + pad;
    let bottom = pos.y as f64 + size.height as f64 + pad;
    cursor.x >= left && cursor.x <= right && cursor.y >= top && cursor.y <= bottom
}

#[tauri::command]
fn consume_group_prompt(app: AppHandle) -> bool {
    app.state::<AppState>()
        .prompt_group
        .swap(false, std::sync::atomic::Ordering::SeqCst)
}

#[tauri::command]
fn focus_note(app: AppHandle, id: String) -> Result<(), String> {
    let sealed = {
        let state = app.state::<AppState>();
        let store = lock_store(&state);
        let note = store.note(&id).ok_or("노트를 찾을 수 없습니다")?;
        !note.seal.is_empty()
    };
    if sealed {
        return Err("노트 목록에서 암호를 입력해 주세요".into());
    }
    windowing::show_note(&app, &id);
    Ok(())
}

#[tauri::command]
fn seal_note(app: AppHandle, id: String, label: String, password: String) -> Result<(), String> {
    let password = password.trim();
    if password.is_empty() {
        return Err("암호를 입력하세요".into());
    }
    let label = crate::model::cover_title(&label);
    {
        let state = app.state::<AppState>();
        let mut store = lock_store(&state);
        let note = store.note_mut(&id).ok_or("노트를 찾을 수 없습니다")?;
        note.seal = crate::store::seal_secret(password);
        note.seal_label = label;
        store.mark_notes();
        store.flush();
    }
    windowing::dismiss_note(&app, &id);
    changed(&app);
    Ok(())
}

#[tauri::command]
fn unseal_note(app: AppHandle, id: String, password: String) -> Result<(), String> {
    {
        let state = app.state::<AppState>();
        let mut store = lock_store(&state);
        let note = store.note_mut(&id).ok_or("노트를 찾을 수 없습니다")?;
        if note.seal.is_empty() {
            return Ok(());
        }
        if !crate::store::seal_matches(&note.seal, password.trim()) {
            return Err("암호가 맞지 않습니다".into());
        }
        note.seal.clear();
        note.seal_label.clear();
        store.mark_notes();
        store.flush();
    }
    windowing::show_note(&app, &id);
    changed(&app);
    Ok(())
}

#[tauri::command]
fn save_asset(
    app: AppHandle,
    note_id: String,
    mime: String,
    data_base64: String,
) -> Result<AssetDto, String> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data_base64.trim())
        .map_err(|_| "파일을 읽지 못했습니다".to_string())?;
    let state = app.state::<AppState>();
    let store = lock_store(&state);
    if store.note(&note_id).is_some_and(|note| note.locked) {
        return Err("잠긴 메모는 수정할 수 없습니다".into());
    }
    let saved = store.add_asset(&note_id, &mime, bytes)?;
    drop(store);
    changed(&app);
    Ok(saved)
}

#[tauri::command]
fn note_assets(app: AppHandle, note_id: String) -> Result<Vec<AssetDto>, String> {
    let state = app.state::<AppState>();
    let store = lock_store(&state);
    store.assets_for_note(&note_id)
}

#[tauri::command]
fn read_clipboard() -> ClipDto {
    clipboard_payload()
}

#[tauri::command]
fn copy_recording(app: AppHandle, mime: String, data_base64: String) -> Result<(), String> {
    if !mime.starts_with("audio/") || data_base64.trim().is_empty() {
        return Err("녹음을 복사하지 못했습니다".into());
    }
    let state = app.state::<AppState>();
    let mut slot = state
        .recording_clipboard
        .lock()
        .unwrap_or_else(|poison| poison.into_inner());
    *slot = Some(RecordingClipboard { mime, data_base64 });
    Ok(())
}

#[tauri::command]
fn paste_recording(app: AppHandle, note_id: String) -> Result<AssetDto, String> {
    let copied = {
        let state = app.state::<AppState>();
        let slot = state
            .recording_clipboard
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        slot.clone().ok_or_else(|| "복사한 녹음이 없습니다".to_string())?
    };
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(copied.data_base64.trim())
        .map_err(|_| "녹음을 읽지 못했습니다".to_string())?;
    let state = app.state::<AppState>();
    let store = lock_store(&state);
    let saved = store.add_asset(&note_id, &copied.mime, bytes)?;
    drop(store);
    changed(&app);
    Ok(saved)
}

#[tauri::command]
fn get_settings(app: AppHandle) -> SettingsDto {
    let state = app.state::<AppState>();
    let store = lock_store(&state);
    store.settings_dto()
}

#[tauri::command]
fn pick_data_dir(app: AppHandle) -> Result<Option<String>, String> {
    let picked = app
        .dialog()
        .file()
        .set_title("노트 데이터 폴더")
        .blocking_pick_folder();
    match picked {
        None => Ok(None),
        Some(path) => {
            let buf = path.into_path().map_err(|err| err.to_string())?;
            Ok(Some(buf.to_string_lossy().into_owned()))
        }
    }
}

#[tauri::command]
fn change_data_dir(app: AppHandle, path: String, mode: String) -> Result<SettingsDto, String> {
    let target = std::path::PathBuf::from(path.trim());
    if target.as_os_str().is_empty() {
        return Err("폴더를 선택하세요".into());
    }
    {
        let state = app.state::<AppState>();
        let mut store = lock_store(&state);
        match mode.as_str() {
            "move" => store.move_data_dir(target)?,
            "switch" => store.switch_data_dir(target)?,
            _ => return Err("알 수 없는 폴더 변경입니다".into()),
        }
    }
    windowing::reload_open_notes(&app);
    let state = app.state::<AppState>();
    let store = lock_store(&state);
    Ok(store.settings_dto())
}

#[tauri::command]
fn set_open_on_login(app: AppHandle, enabled: bool) -> Result<(), String> {
    set_startup(&app, enabled)
}

#[tauri::command]
fn set_restore_on_start(app: AppHandle, enabled: bool) -> Result<(), String> {
    let state = app.state::<AppState>();
    let mut store = lock_store(&state);
    store.settings.restore_on_start = enabled;
    store.mark_settings();
    store.flush();
    Ok(())
}

#[tauri::command]
fn set_default_color(app: AppHandle, color: String) -> Result<(), String> {
    let state = app.state::<AppState>();
    let mut store = lock_store(&state);
    store.settings.default_color = color_or_default(&color);
    store.mark_settings();
    store.flush();
    Ok(())
}

#[tauri::command]
fn set_record_quality(app: AppHandle, quality: String) -> Result<(), String> {
    let state = app.state::<AppState>();
    let mut store = lock_store(&state);
    store.settings.record_quality = record_quality_or_default(&quality);
    store.mark_settings();
    store.flush();
    Ok(())
}

#[tauri::command]
fn set_record_volume(app: AppHandle, volume: f64) -> Result<(), String> {
    let state = app.state::<AppState>();
    let mut store = lock_store(&state);
    store.settings.record_volume = record_volume_or_default(volume);
    store.mark_settings();
    store.flush();
    Ok(())
}

#[tauri::command]
fn set_ai_enabled(app: AppHandle, enabled: bool) -> Result<(), String> {
    let state = app.state::<AppState>();
    let mut store = lock_store(&state);
    let model = store.settings.ai_model.clone();
    store.set_ai(enabled, &model);
    Ok(())
}

#[tauri::command]
fn ai_models(app: AppHandle) -> Vec<ai::AiModelDto> {
    let state = app.state::<AppState>();
    let store = lock_store(&state);
    ai::models(store.data_dir(), &store.settings.ai_model)
}

#[tauri::command]
fn download_ai_model(app: AppHandle, id: String) -> Result<(), String> {
    let id = ai_model_or_default(&id);
    if id.is_empty() {
        return Err("모델을 찾을 수 없습니다".into());
    }
    let data_dir = {
        let state = app.state::<AppState>();
        let store = lock_store(&state);
        store.data_dir().to_path_buf()
    };
    ai::start_download(app, data_dir, id)
}

#[tauri::command]
fn polish_selection(app: AppHandle, text: String) -> Result<String, String> {
    let (data_dir, enabled, model) = {
        let state = app.state::<AppState>();
        let store = lock_store(&state);
        (
            store.data_dir().to_path_buf(),
            store.settings.ai_enabled,
            store.settings.ai_model.clone(),
        )
    };
    if !enabled {
        return Err("설정에서 AI 사용을 켜 주세요".into());
    }
    ai::polish(&data_dir, &model, &text)
}

#[tauri::command]
fn suggest_title(app: AppHandle, text: String) -> Result<String, String> {
    let (data_dir, enabled, auto_title, model) = {
        let state = app.state::<AppState>();
        let store = lock_store(&state);
        (
            store.data_dir().to_path_buf(),
            store.settings.ai_enabled,
            store.settings.ai_auto_title,
            store.settings.ai_model.clone(),
        )
    };
    if !enabled || !auto_title {
        return Err("설정에서 자동제목 생성을 켜 주세요".into());
    }
    ai::suggest_title(&data_dir, &model, &text)
}

#[tauri::command]
fn summarize_note(app: AppHandle, id: String, text: String, title: String) -> Result<String, String> {
    let (data_dir, enabled, model) = {
        let state = app.state::<AppState>();
        let store = lock_store(&state);
        (
            store.data_dir().to_path_buf(),
            store.settings.ai_enabled,
            store.settings.ai_model.clone(),
        )
    };
    if !enabled {
        return Err("설정에서 AI 사용을 켜 주세요".into());
    }
    let summary = ai::summarize(&data_dir, &model, &text)?;
    let html = ai::summary_html(&summary);
    let titled = ai::titled_summary(&data_dir, &model, &title, &summary);
    let new_id = {
        let state = app.state::<AppState>();
        let mut store = lock_store(&state);
        store.add_summary(&id, titled, html)?
    };
    windowing::open_note(&app, &new_id);
    changed(&app);
    Ok(new_id)
}

#[tauri::command]
fn set_ai_auto_title(app: AppHandle, enabled: bool) -> Result<(), String> {
    let state = app.state::<AppState>();
    let mut store = lock_store(&state);
    if enabled && !store.settings.ai_enabled {
        return Err("설정에서 AI 사용을 켜 주세요".into());
    }
    store.set_ai_auto_title(enabled);
    Ok(())
}

#[tauri::command]
fn open_data_dir(app: AppHandle) -> Result<(), String> {
    let dir = {
        let state = app.state::<AppState>();
        let store = lock_store(&state);
        store.data_dir().to_path_buf()
    };
    std::fs::create_dir_all(&dir).map_err(|err| err.to_string())?;
    opener::open(&dir).map_err(|err| err.to_string())
}

#[derive(serde::Serialize)]
struct PointerSample {
    x: f64,
    y: f64,
    down: bool,
}

#[derive(serde::Serialize)]
struct WindowGeom {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    scale: f64,
}

#[tauri::command]
fn pointer_sample(app: AppHandle) -> Result<PointerSample, String> {
    let pos = app.cursor_position().map_err(|err| err.to_string())?;
    Ok(PointerSample {
        x: pos.x,
        y: pos.y,
        down: primary_button_down(),
    })
}

#[tauri::command]
fn window_geom(window: WebviewWindow) -> Result<WindowGeom, String> {
    let pos = window.outer_position().map_err(|err| err.to_string())?;
    let size = window.inner_size().map_err(|err| err.to_string())?;
    let scale = window.scale_factor().map_err(|err| err.to_string())?.max(0.01);
    Ok(WindowGeom {
        x: pos.x as f64,
        y: pos.y as f64,
        width: size.width as f64,
        height: size.height as f64,
        scale,
    })
}

#[tauri::command]
fn set_window_bounds(
    window: WebviewWindow,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    if !x.is_finite() || !y.is_finite() || !width.is_finite() || !height.is_finite() {
        return Err("창 크기가 올바르지 않습니다".into());
    }
    let scale = window.scale_factor().unwrap_or(1.0).max(0.01);
    let width = width.max(280.0 * scale);
    let height = height.max(160.0 * scale);
    window
        .set_position(PhysicalPosition::new(x.round() as i32, y.round() as i32))
        .map_err(|err| err.to_string())?;
    window
        .set_size(PhysicalSize::new(width.round() as u32, height.round() as u32))
        .map_err(|err| err.to_string())?;
    Ok(())
}

#[tauri::command]
fn begin_note_drag(app: AppHandle, id: String) {
    *lock_drag(&app.state::<AppState>().dragging) = Some(id.clone());
    let _ = app.emit("note-drag", id);
}

#[tauri::command]
fn end_note_drag(app: AppHandle) {
    *lock_drag(&app.state::<AppState>().dragging) = None;
    let _ = app.emit("note-drag", "");
}

#[tauri::command]
fn finish_note_drag(app: AppHandle, x: f64, y: f64) {
    let source = lock_drag(&app.state::<AppState>().dragging).take();
    let _ = app.emit("note-drag", "");
    let Some(source) = source else {
        return;
    };
    let Some(label) = note_under_cursor(&app, x, y, &source) else {
        return;
    };
    let _ = app.emit_to(label, "insert-note-link", source);
}

fn note_under_cursor(app: &AppHandle, x: f64, y: f64, source_id: &str) -> Option<String> {
    if !x.is_finite() || !y.is_finite() {
        return None;
    }
    let mut best: Option<(f64, String)> = None;
    for (label, window) in app.webview_windows() {
        let Some(id) = label.strip_prefix("n-") else {
            continue;
        };
        if id == source_id {
            continue;
        }
        let Ok(pos) = window.outer_position() else {
            continue;
        };
        let Ok(size) = window.outer_size() else {
            continue;
        };
        let left = pos.x as f64;
        let top = pos.y as f64;
        let width = size.width as f64;
        let height = size.height as f64;
        if x < left || y < top || x >= left + width || y >= top + height {
            continue;
        }
        let dx = x - (left + width / 2.0);
        let dy = y - (top + height / 2.0);
        let distance = dx * dx + dy * dy;
        if best.as_ref().map(|(score, _)| distance < *score).unwrap_or(true) {
            best = Some((distance, label));
        }
    }
    best.map(|(_, label)| label)
}

#[tauri::command]
fn dragged_note(app: AppHandle) -> Option<String> {
    lock_drag(&app.state::<AppState>().dragging).clone()
}

#[cfg(target_os = "macos")]
fn primary_button_down() -> bool {
    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventSourceButtonState(state_id: i32, button: i32) -> u8;
    }
    unsafe { CGEventSourceButtonState(1, 0) != 0 }
}

#[cfg(not(target_os = "macos"))]
fn primary_button_down() -> bool {
    true
}

#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    let allowed = url.starts_with("https://") || url.starts_with("http://") || url.starts_with("mailto:");
    if !allowed || url.chars().any(|ch| ch.is_control()) {
        return Err("허용되지 않은 주소입니다".into());
    }
    opener::open(url).map_err(|err| err.to_string())
}

fn set_login(app: &AppHandle, enabled: bool) -> Result<(), String> {
    let auto = app.autolaunch();
    if enabled {
        auto.enable().map_err(|err| err.to_string())
    } else {
        auto.disable().map_err(|err| err.to_string())
    }
}

fn clipboard_payload() -> ClipDto {
    let empty = ClipDto {
        kind: "empty".into(),
        mime: String::new(),
        data_base64: String::new(),
        text: String::new(),
    };
    let mut clipboard = match arboard::Clipboard::new() {
        Ok(clipboard) => clipboard,
        Err(_) => return empty,
    };
    if let Ok(image) = clipboard.get_image() {
        let width = image.width as u32;
        let height = image.height as u32;
        let expected = (width as usize).saturating_mul(height as usize).saturating_mul(4);
        if width > 0 && height > 0 && image.bytes.len() == expected {
            let mut png = Vec::new();
            if PngEncoder::new(&mut png)
                .write_image(&image.bytes, width, height, ExtendedColorType::Rgba8)
                .is_ok()
            {
                return ClipDto {
                    kind: "image".into(),
                    mime: "image/png".into(),
                    data_base64: base64::engine::general_purpose::STANDARD.encode(png),
                    text: String::new(),
                };
            }
        }
    }
    if let Ok(text) = clipboard.get_text() {
        if !text.is_empty() {
            return ClipDto {
                kind: "text".into(),
                mime: String::new(),
                data_base64: String::new(),
                text,
            };
        }
    }
    empty
}
