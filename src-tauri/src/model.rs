use serde::{Deserialize, Serialize};

pub const COLORS: &[&str] = &[
    "sun", "peach", "rose", "leaf", "sky", "lilac", "sand", "ink",
];

pub const DEFAULT_WIDTH: f64 = 360.0;
pub const DEFAULT_HEIGHT: f64 = 460.0;
pub const COLLAPSED_HEIGHT: f64 = 80.0;

#[derive(Clone, Debug)]
pub struct Settings {
    pub data_dir: String,
    pub open_on_login: bool,
    pub restore_on_start: bool,
    pub default_color: String,
    pub welcome_done: bool,
    pub index_always_on_top: bool,
    pub index_auto_hide: bool,
    pub index_on_all_spaces: bool,
    pub record_quality: String,
    pub record_volume: f64,
    pub ai_enabled: bool,
    pub ai_model: String,
    pub ai_auto_title: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            data_dir: String::new(),
            open_on_login: false,
            restore_on_start: true,
            default_color: "sun".into(),
            welcome_done: false,
            index_always_on_top: true,
            index_auto_hide: false,
            index_on_all_spaces: false,
            record_quality: "low".into(),
            record_volume: 100.0,
            ai_enabled: false,
            ai_model: String::new(),
            ai_auto_title: false,
        }
    }
}

#[derive(Clone, Debug)]
pub struct Note {
    pub id: String,
    pub title: String,
    pub body_html: String,
    pub color: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub pinned: bool,
    pub collapsed: bool,
    pub locked: bool,
    pub seal: String,
    pub seal_label: String,
    pub is_open: bool,
    pub listed: bool,
    pub archived: bool,
    pub font_scale: f64,
    pub opacity: f64,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
    pub remind_at_ms: Option<i64>,
    pub tags: Vec<String>,
    pub group_id: String,
    pub font_style: FontStyle,
}

#[derive(Clone, Debug)]
pub struct Group {
    pub id: String,
    pub name: String,
    pub color: String,
    pub edge: String,
    pub y_ratio: f64,
    pub hidden: bool,
    pub always_on_top: bool,
    pub auto_hide: bool,
    pub created_at_ms: i64,
}

#[derive(Clone, Debug)]
pub struct Asset {
    pub id: String,
    pub note_id: String,
    pub mime: String,
    pub bytes: Vec<u8>,
    pub created_at_ms: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteDto {
    pub id: String,
    pub title: String,
    pub body_html: String,
    pub color: String,
    pub pinned: bool,
    pub collapsed: bool,
    pub locked: bool,
    pub sealed: bool,
    pub is_open: bool,
    pub archived: bool,
    pub font_scale: f64,
    pub opacity: f64,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
    pub remind_at_ms: Option<i64>,
    pub tags: Vec<String>,
    pub group_id: String,
    pub font_style: FontStyle,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct FontStyle {
    pub family: String,
    pub size: f64,
    pub color: String,
    pub background: String,
    pub strike: bool,
    pub underline: bool,
    pub bold: bool,
    pub italic: bool,
}

impl Default for FontStyle {
    fn default() -> Self {
        Self {
            family: String::new(),
            size: 0.0,
            color: String::new(),
            background: String::new(),
            strike: false,
            underline: false,
            bold: false,
            italic: false,
        }
    }
}

impl From<&Note> for NoteDto {
    fn from(note: &Note) -> Self {
        Self {
            id: note.id.clone(),
            title: if note.seal.is_empty() {
                note.title.clone()
            } else {
                cover_title(&note.seal_label)
            },
            body_html: if note.seal.is_empty() {
                note.body_html.clone()
            } else {
                String::new()
            },
            color: note.color.clone(),
            pinned: note.pinned,
            collapsed: note.collapsed,
            locked: note.locked,
            sealed: !note.seal.is_empty(),
            is_open: note.is_open,
            archived: note.archived,
            font_scale: note.font_scale,
            opacity: note.opacity,
            created_at_ms: note.created_at_ms,
            updated_at_ms: note.updated_at_ms,
            remind_at_ms: note.remind_at_ms,
            tags: if note.seal.is_empty() {
                note.tags.clone()
            } else {
                Vec::new()
            },
            group_id: note.group_id.clone(),
            font_style: note.font_style.clone(),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteSummary {
    pub id: String,
    pub title: String,
    pub snippet: String,
    pub color: String,
    pub pinned: bool,
    pub is_open: bool,
    pub archived: bool,
    pub updated_at_ms: i64,
    pub remind_at_ms: Option<i64>,
    pub tags: Vec<String>,
    pub search_text: String,
    pub group_id: String,
    pub sealed: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupDto {
    pub id: String,
    pub name: String,
    pub color: String,
    pub edge: String,
    pub y_ratio: f64,
    pub hidden: bool,
    pub always_on_top: bool,
    pub auto_hide: bool,
    pub all_spaces: bool,
    pub created_at_ms: i64,
}

impl From<&Group> for GroupDto {
    fn from(group: &Group) -> Self {
        Self {
            id: group.id.clone(),
            name: group.name.clone(),
            color: group.color.clone(),
            edge: group.edge.clone(),
            y_ratio: group.y_ratio,
            hidden: group.hidden,
            always_on_top: group.always_on_top,
            auto_hide: group.auto_hide,
            all_spaces: false,
            created_at_ms: group.created_at_ms,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetDto {
    pub id: String,
    pub mime: String,
    pub data_base64: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsDto {
    pub data_dir: String,
    pub open_on_login: bool,
    pub restore_on_start: bool,
    pub default_color: String,
    pub note_count: usize,
    pub notes_bytes: u64,
    pub assets_bytes: u64,
    pub record_quality: String,
    pub record_volume: f64,
    pub ai_enabled: bool,
    pub ai_model: String,
    pub ai_auto_title: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipDto {
    pub kind: String,
    pub mime: String,
    pub data_base64: String,
    pub text: String,
}

pub fn clean_group_name(name: &str) -> String {
    name.trim()
        .chars()
        .filter(|ch| !ch.is_control())
        .take(24)
        .collect()
}

pub fn group_edge(edge: &str) -> String {
    if edge == "right" {
        "right".into()
    } else {
        "left".into()
    }
}

pub fn clean_font(mut style: FontStyle) -> FontStyle {
    style.family = style
        .family
        .trim()
        .chars()
        .filter(|ch| !ch.is_control() && *ch != '"' && *ch != '\\')
        .take(80)
        .collect();
    style.size = if style.size.is_finite() && style.size > 0.0 {
        style.size.clamp(8.0, 96.0)
    } else {
        0.0
    };
    style.color = css_color(&style.color);
    style.background = css_color(&style.background);
    style
}

fn css_color(value: &str) -> String {
    let hex = value.trim().trim_start_matches('#');
    let expanded = match hex.len() {
        3 => Some(hex.chars().flat_map(|ch| [ch, ch]).collect::<String>()),
        6 => Some(hex.to_string()),
        _ => None,
    };
    match expanded {
        Some(text) if text.chars().all(|ch| ch.is_ascii_hexdigit()) => {
            format!("#{}", text.to_ascii_lowercase())
        }
        _ => String::new(),
    }
}

pub fn record_volume_or_default(value: f64) -> f64 {
    if value.is_finite() {
        value.clamp(0.0, 200.0)
    } else {
        100.0
    }
}

pub fn ai_model_or_default(value: &str) -> String {
    match value {
        "gemma3-1b" | "gemma3-1b-q8" | "gemma2-2b" => value.into(),
        _ => String::new(),
    }
}

pub fn record_quality_or_default(value: &str) -> String {
    match value {
        "mid" | "high" => value.to_string(),
        _ => "low".into(),
    }
}

pub fn color_or_default(color: &str) -> String {
    if COLORS.contains(&color) {
        color.to_string()
    } else {
        "sun".into()
    }
}

pub fn snippet_from_html(html: &str) -> String {
    let collapsed = plain_text(html)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    collapsed.chars().take(96).collect()
}

pub fn plain_text(html: &str) -> String {
    let mut out = String::new();
    let mut chars = html.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '<' {
            let mut tag = String::new();
            for next in chars.by_ref() {
                if next == '>' {
                    break;
                }
                if tag.len() < 24 {
                    tag.push(next);
                }
            }
            let name = tag
                .trim()
                .trim_start_matches('/')
                .split_whitespace()
                .next()
                .unwrap_or("")
                .to_ascii_lowercase();
            if matches!(
                name.as_str(),
                "br" | "p" | "div" | "li" | "h1" | "h2" | "h3" | "tr" | "blockquote"
            ) {
                out.push('\n');
            }
            continue;
        }
        if ch == '&' {
            let mut entity = String::new();
            while let Some(next) = chars.peek().copied() {
                if next == ';' || entity.len() >= 12 {
                    break;
                }
                entity.push(next);
                chars.next();
            }
            if chars.peek() == Some(&';') {
                chars.next();
                out.push_str(&decode_entity(&entity));
            } else {
                out.push('&');
                out.push_str(&entity);
            }
            continue;
        }
        out.push(ch);
    }
    out
}

pub fn cover_title(label: &str) -> String {
    let trimmed = label.trim();
    let shown = if trimmed.is_empty() {
        "보호된 메모"
    } else {
        trimmed
    };
    shown.chars().take(80).collect()
}

pub fn search_text(title: &str, tags: &[String], html: &str) -> String {
    let mut out = String::new();
    out.push_str(title.trim());
    out.push('\n');
    for tag in tags {
        out.push_str(tag.trim());
        out.push('\n');
    }
    out.push_str(&plain_text(html));
    out.chars().take(20_000).collect()
}

pub fn first_line(text: &str) -> String {
    text.split('\n')
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("")
        .chars()
        .take(80)
        .collect()
}

pub fn window_label(note: &Note) -> String {
    let title = note.title.trim();
    if !title.is_empty() {
        return title.chars().take(80).collect();
    }
    first_line(&plain_text(&note.body_html))
}

pub fn clean_tags(tags: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    for raw in tags {
        let trimmed = raw.trim().trim_start_matches('#').trim();
        let tag: String = trimmed
            .chars()
            .filter(|ch| !ch.is_control())
            .take(24)
            .collect();
        if tag.is_empty() {
            continue;
        }
        if out
            .iter()
            .any(|existing: &String| existing.to_lowercase() == tag.to_lowercase())
        {
            continue;
        }
        out.push(tag);
        if out.len() == 12 {
            break;
        }
    }
    out
}

fn decode_entity(entity: &str) -> String {
    match entity {
        "amp" => "&".into(),
        "lt" => "<".into(),
        "gt" => ">".into(),
        "quot" => "\"".into(),
        "apos" | "#39" => "'".into(),
        "nbsp" | "#160" => " ".into(),
        _ => {
            let code = if let Some(hex) = entity.strip_prefix("#x").or_else(|| entity.strip_prefix("#X")) {
                u32::from_str_radix(hex, 16).ok()
            } else if let Some(decimal) = entity.strip_prefix('#') {
                decimal.parse::<u32>().ok()
            } else {
                None
            };
            code.and_then(char::from_u32)
                .map(|ch| ch.to_string())
                .unwrap_or_else(|| format!("&{entity};"))
        }
    }
}

pub fn clamp_opacity(value: f64) -> f64 {
    if value.is_finite() {
        value.clamp(0.4, 1.0)
    } else {
        1.0
    }
}

pub fn now_ms() -> i64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

pub fn preferred_group(explicit: Option<&str>, selected: &str, group_ids: &[String]) -> String {
    let contains = |id: &str| group_ids.iter().any(|group| group == id);
    if let Some(id) = explicit.filter(|id| contains(id)) {
        return id.to_string();
    }
    if contains(selected) {
        return selected.to_string();
    }
    group_ids.first().cloned().unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plain_text_keeps_numbers_past_markup() {
        let html = "<p>안내문</p><div>금액 1,234원</div><p>전화 010-1234-5678</p><p>코드 &#50;&#48;&#50;&#54;</p>";
        let text = plain_text(html);
        assert!(text.contains("1,234"));
        assert!(text.contains("010-1234-5678"));
        assert!(text.contains("2026"));
        assert!(!text.contains("div"));
        let hay = search_text("제목", &["영수증".into()], html);
        assert!(hay.contains("제목"));
        assert!(hay.contains("영수증"));
        assert!(hay.contains("5678"));
    }

    #[test]
    fn preferred_group_uses_the_selected_index() {
        let groups = vec!["basic".into(), "work".into()];
        assert_eq!(preferred_group(None, "work", &groups), "work");
        assert_eq!(preferred_group(Some("basic"), "work", &groups), "basic");
        assert_eq!(preferred_group(Some("missing"), "missing", &groups), "basic");
        assert_eq!(preferred_group(None, "", &groups), "basic");
    }

    #[test]
    fn clean_tags_trims_and_dedupes() {
        let tags = clean_tags(&[
            "  #업무 ".into(),
            "업무".into(),
            "".into(),
            "아주아주긴태그이름입니다초과분".into(),
        ]);
        assert_eq!(tags[0], "업무");
        assert_eq!(tags.len(), 2);
        assert!(tags[1].chars().count() <= 24);
    }

    #[test]
    fn clean_font_normalizes_color_and_size() {
        let style = clean_font(FontStyle {
            family: "  \"Georgia\" ".into(),
            size: 4.0,
            color: "#abc".into(),
            background: "nope".into(),
            strike: true,
            ..FontStyle::default()
        });
        assert_eq!(style.family, "Georgia");
        assert!((style.size - 8.0).abs() < 0.01);
        assert_eq!(style.color, "#aabbcc");
        assert!(style.background.is_empty());
        assert!(style.strike);
    }
}
