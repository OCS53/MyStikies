use std::collections::HashSet;
use std::sync::atomic::AtomicBool;
use std::sync::{Mutex, MutexGuard};

use crate::store::Store;

#[derive(Clone)]
pub struct RecordingClipboard {
    pub mime: String,
    pub data_base64: String,
}

pub struct AppState {
    pub store: Mutex<Store>,
    pub allow_close: Mutex<HashSet<String>>,
    pub opening: Mutex<HashSet<String>>,
    pub dragging: Mutex<Option<String>>,
    pub selected_group: Mutex<String>,
    pub preview_note: Mutex<Option<String>>,
    pub recording_clipboard: Mutex<Option<RecordingClipboard>>,
    pub prompt_group: AtomicBool,
}

impl AppState {
    pub fn load() -> Self {
        Self {
            store: Mutex::new(Store::load()),
            allow_close: Mutex::new(HashSet::new()),
            opening: Mutex::new(HashSet::new()),
            dragging: Mutex::new(None),
            selected_group: Mutex::new(String::new()),
            preview_note: Mutex::new(None),
            recording_clipboard: Mutex::new(None),
            prompt_group: AtomicBool::new(false),
        }
    }
}

pub fn lock_store(state: &AppState) -> MutexGuard<'_, Store> {
    state
        .store
        .lock()
        .unwrap_or_else(|poison| poison.into_inner())
}

pub fn lock_set(set: &Mutex<HashSet<String>>) -> MutexGuard<'_, HashSet<String>> {
    set.lock().unwrap_or_else(|poison| poison.into_inner())
}

pub fn lock_drag(slot: &Mutex<Option<String>>) -> MutexGuard<'_, Option<String>> {
    slot.lock().unwrap_or_else(|poison| poison.into_inner())
}

pub fn lock_text(slot: &Mutex<String>) -> MutexGuard<'_, String> {
    slot.lock().unwrap_or_else(|poison| poison.into_inner())
}
