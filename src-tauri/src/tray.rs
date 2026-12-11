use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Manager, Wry};

use crate::state::{lock_store, AppState};
use crate::windowing;

pub fn install(app: &tauri::App) -> tauri::Result<()> {
    let menu = build_menu(app.handle())?;
    let icon = app
        .default_window_icon()
        .cloned()
        .unwrap_or_else(|| tauri::include_image!("icons/32x32.png"));
    TrayIconBuilder::with_id("main")
        .tooltip("Stikies")
        .icon(icon)
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| handle(app, event.id.as_ref()))
        .build(app)?;
    refresh(app.handle());
    Ok(())
}

pub fn refresh(app: &AppHandle) {
    let Some(tray) = app.tray_by_id("main") else {
        return;
    };
    let count = {
        let state = app.state::<AppState>();
        let store = lock_store(&state);
        store.notes.iter().filter(|note| !note.archived).count()
    };
    let _ = tray.set_tooltip(Some(format!(
        "Stikies  ·  노트 {count}개  ·  Ctrl+Shift+N"
    )));
    if let Ok(menu) = build_menu(app) {
        let _ = tray.set_menu(Some(menu));
    }
}

fn handle(app: &AppHandle, id: &str) {
    match id {
        "new" => {
            windowing::create_note(app, None, true);
        }
        "find" => windowing::open_finder(app),
        "toggle" => windowing::toggle_notes(app),
        "settings" => windowing::open_settings(app),
        "quit" => crate::quit(app),
        other => {
            if let Some(note_id) = other.strip_prefix("open:") {
                windowing::show_note(app, note_id);
            }
        }
    }
}

fn build_menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let new_item = MenuItem::with_id(app, "new", "새 노트", true, None::<&str>)?;
    let find_item = MenuItem::with_id(app, "find", "노트 목록", true, None::<&str>)?;
    let toggle_item = MenuItem::with_id(app, "toggle", "모두 보기/숨기기", true, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let quit_sep = PredefinedMenuItem::separator(app)?;
    let recent = MenuItem::with_id(app, "recent", "최근 노트", false, None::<&str>)?;
    let settings_item = MenuItem::with_id(app, "settings", "설정", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "종료", true, None::<&str>)?;

    let notes = {
        let state = app.state::<AppState>();
        let store = lock_store(&state);
        let mut notes: Vec<_> = store
            .notes
            .iter()
            .filter(|note| !note.archived && note.seal.is_empty())
            .cloned()
            .collect();
        notes.sort_by(|a, b| b.updated_at_ms.cmp(&a.updated_at_ms));
        notes.truncate(5);
        notes
    };

    let mut note_items = Vec::new();
    for note in &notes {
        let raw = if note.title.trim().is_empty() {
            "빈 노트".to_string()
        } else {
            note.title.replace(['\n', '\r'], " ")
        };
        let raw: String = raw.chars().take(28).collect();
        note_items.push(MenuItem::with_id(
            app,
            format!("open:{}", note.id),
            raw,
            true,
            None::<&str>,
        )?);
    }

    let mut refs: Vec<&dyn tauri::menu::IsMenuItem<Wry>> =
        vec![&new_item, &find_item, &toggle_item];
    if !note_items.is_empty() {
        refs.push(&sep);
        refs.push(&recent);
        for item in &note_items {
            refs.push(item);
        }
    }
    refs.push(&quit_sep);
    refs.push(&settings_item);
    refs.push(&quit_item);
    Menu::with_items(app, &refs)
}
