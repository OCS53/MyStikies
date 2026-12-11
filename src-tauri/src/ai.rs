use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::model::ai_model_or_default;
use crate::state::{lock_store, AppState};

const ENGINE: &str = "b12470";
const MAX_CHARS: usize = 2000;
const SUMMARY_CHARS: usize = 4000;

struct ModelSpec {
    id: &'static str,
    name: &'static str,
    memory: &'static str,
    url: &'static str,
}

const MODELS: &[ModelSpec] = &[
    ModelSpec {
        id: "gemma3-1b",
        name: "Gemma 3 1B",
        memory: "약 1.2GB",
        url: "https://huggingface.co/bartowski/google_gemma-3-1b-it-GGUF/resolve/main/google_gemma-3-1b-it-Q4_K_M.gguf",
    },
    ModelSpec {
        id: "gemma3-1b-q8",
        name: "Gemma 3 1B 고품질",
        memory: "약 1.6GB",
        url: "https://huggingface.co/bartowski/google_gemma-3-1b-it-GGUF/resolve/main/google_gemma-3-1b-it-Q8_0.gguf",
    },
    ModelSpec {
        id: "gemma2-2b",
        name: "Gemma 2 2B",
        memory: "약 2GB",
        url: "https://huggingface.co/bartowski/gemma-2-2b-it-GGUF/resolve/main/gemma-2-2b-it-Q4_K_M.gguf",
    },
];

static BUSY: AtomicBool = AtomicBool::new(false);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiModelDto {
    pub id: String,
    pub name: String,
    pub family: String,
    pub memory: String,
    pub downloaded: bool,
    pub selected: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DownloadEvent {
    id: String,
    phase: String,
    received: u64,
    total: u64,
    done: bool,
    error: String,
}

pub fn models(data_dir: &Path, selected: &str) -> Vec<AiModelDto> {
    MODELS
        .iter()
        .map(|model| AiModelDto {
            id: model.id.into(),
            name: model.name.into(),
            family: "제미나이".into(),
            memory: model.memory.into(),
            downloaded: model_path(data_dir, model.id).is_file() && is_gguf(&model_path(data_dir, model.id)),
            selected: selected == model.id,
        })
        .collect()
}

pub fn start_download(app: AppHandle, data_dir: PathBuf, id: String) -> Result<(), String> {
    let id = ai_model_or_default(&id);
    let spec = MODELS
        .iter()
        .find(|model| model.id == id)
        .ok_or("모델을 찾을 수 없습니다")?;
    let path = model_path(&data_dir, spec.id);
    if path.is_file() && is_gguf(&path) && engine_binary(&data_dir).is_some() {
        select_model(&app, spec.id)?;
        emit(
            &app,
            DownloadEvent {
                id: spec.id.into(),
                phase: "model".into(),
                received: 1,
                total: 1,
                done: true,
                error: String::new(),
            },
        );
        return Ok(());
    }
    if BUSY.swap(true, Ordering::SeqCst) {
        return Err("모델을 받는 중입니다".into());
    }
    let model_id = spec.id.to_string();
    let url = spec.url.to_string();
    std::thread::spawn(move || {
        let result = download_all(&app, &data_dir, &model_id, &url);
        if let Err(error) = result {
            emit(
                &app,
                DownloadEvent {
                    id: model_id,
                    phase: "model".into(),
                    received: 0,
                    total: 0,
                    done: true,
                    error,
                },
            );
        }
        BUSY.store(false, Ordering::SeqCst);
    });
    Ok(())
}

pub fn polish(data_dir: &Path, model_id: &str, text: &str) -> Result<String, String> {
    let text = text.replace('\u{00a0}', " ").trim().to_string();
    if text.is_empty() {
        return Err("다듬을 글을 선택하세요".into());
    }
    if text.chars().count() > MAX_CHARS {
        return Err("선택한 글이 너무 깁니다".into());
    }
    let model_id = ai_model_or_default(model_id);
    if model_id.is_empty() {
        return Err("설정에서 모델을 받아 주세요".into());
    }
    let model = model_path(data_dir, &model_id);
    if !model.is_file() || !is_gguf(&model) {
        return Err("설정에서 모델을 받아 주세요".into());
    }
    let cli = engine_binary(data_dir).ok_or("모델 실행 파일을 받지 못했습니다")?;
    let prompt = prompt_for(&text);
    if let Ok(raw) = complete(&cli, &model, &prompt, 99, 360, 2048) {
        let cleaned = clean_completion(&raw);
        if !cleaned.is_empty() {
            return Ok(cleaned);
        }
    }
    let second = complete(&cli, &model, &prompt, 0, 360, 2048)?;
    let cleaned = clean_completion(&second);
    if cleaned.is_empty() {
        Err("다듬은 글을 만들지 못했습니다".into())
    } else {
        Ok(cleaned)
    }
}

pub fn suggest_title(data_dir: &Path, model_id: &str, text: &str) -> Result<String, String> {
    let text = text.replace('\u{00a0}', " ").trim().to_string();
    if text.is_empty() {
        return Ok("빈 메모".into());
    }
    let source: String = text.chars().take(MAX_CHARS).collect();
    let model_id = ai_model_or_default(model_id);
    if model_id.is_empty() {
        return Err("설정에서 모델을 받아 주세요".into());
    }
    let model = model_path(data_dir, &model_id);
    if !model.is_file() || !is_gguf(&model) {
        return Err("설정에서 모델을 받아 주세요".into());
    }
    let cli = engine_binary(data_dir).ok_or("모델 실행 파일을 받지 못했습니다")?;
    let prompt = title_prompt(&source);
    if let Ok(raw) = complete(&cli, &model, &prompt, 99, 360, 2048) {
        let title = clip_title(&clean_completion(&raw));
        if !title.is_empty() {
            return Ok(title);
        }
    }
    let second = complete(&cli, &model, &prompt, 0, 360, 2048)?;
    let title = clip_title(&clean_completion(&second));
    if title.is_empty() {
        Err("제목을 만들지 못했습니다".into())
    } else {
        Ok(title)
    }
}

pub fn summarize(data_dir: &Path, model_id: &str, text: &str) -> Result<String, String> {
    let text = text.replace('\u{00a0}', " ").trim().to_string();
    if text.is_empty() {
        return Err("요약할 글이 없습니다".into());
    }
    if text.chars().count() > SUMMARY_CHARS {
        return Err("요약할 글이 너무 깁니다".into());
    }
    let model_id = ai_model_or_default(model_id);
    if model_id.is_empty() {
        return Err("설정에서 모델을 받아 주세요".into());
    }
    let model = model_path(data_dir, &model_id);
    if !model.is_file() || !is_gguf(&model) {
        return Err("설정에서 모델을 받아 주세요".into());
    }
    let cli = engine_binary(data_dir).ok_or("모델 실행 파일을 받지 못했습니다")?;
    let prompt = summary_prompt(&text);
    if let Ok(raw) = complete(&cli, &model, &prompt, 99, 600, 8192) {
        let cleaned = outline_summary(&clean_completion(&raw));
        if !cleaned.is_empty() {
            return Ok(cleaned);
        }
    }
    let second = complete(&cli, &model, &prompt, 0, 600, 8192)?;
    let cleaned = outline_summary(&clean_completion(&second));
    if cleaned.is_empty() {
        Err("요약을 만들지 못했습니다".into())
    } else {
        Ok(cleaned)
    }
}

pub fn summary_title(source: &str) -> String {
    let source: String = source
        .trim()
        .chars()
        .filter(|ch| !ch.is_control())
        .collect();
    let titled = if source.is_empty() {
        "[요약]".to_string()
    } else if source.starts_with("[요약]") {
        source
    } else {
        format!("[요약] {source}")
    };
    titled.chars().take(80).collect()
}

pub fn summary_title_missing(source: &str) -> bool {
    let source: String = source
        .trim()
        .chars()
        .filter(|ch| !ch.is_control())
        .collect();
    source.is_empty() || source == "[요약]"
}

pub fn summary_plain(summary: &str) -> String {
    summary
        .lines()
        .filter_map(|line| {
            let line = line.trim().trim_start_matches('\t').replace("**", "");
            let line = strip_outline_marker(line.trim()).trim();
            if line.is_empty() {
                None
            } else {
                Some(line.to_string())
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}

pub fn titled_summary(data_dir: &Path, model_id: &str, source_title: &str, summary: &str) -> String {
    if !summary_title_missing(source_title) {
        return summary_title(source_title);
    }
    let plain = summary_plain(summary);
    if plain.is_empty() {
        return summary_title("");
    }
    match suggest_title(data_dir, model_id, &plain) {
        Ok(generated) if !generated.trim().is_empty() && generated.trim() != "빈 메모" => {
            summary_title(generated.trim())
        }
        _ => summary_title(""),
    }
}

fn outline_summary(raw: &str) -> String {
    let mut items = Vec::new();
    for line in join_bold_lines(raw) {
        let line = strip_outline_marker(line.trim());
        let line = line.trim_start_matches("함,").trim_start_matches("함.").trim();
        if line.is_empty() {
            continue;
        }
        for piece in split_outline_sentences(line) {
            for piece in peel_numbered_heading(&piece) {
                let item = official_ending(&piece);
                if item.is_empty() || matches!(item.as_str(), "함" | "임" | "음") || is_summary_preamble(&item) {
                    continue;
                }
                items.push(item);
            }
        }
    }
    let mut lines = Vec::new();
    let mut parent_index = 0usize;
    let mut child_index = 0usize;
    let mut under_parent = false;
    for item in items {
        if let Some(title) = whole_bold(&item) {
            let title = heading_title(title);
            if title.is_empty() || is_summary_preamble(&title) {
                continue;
            }
            under_parent = true;
            child_index = 0;
            lines.push(format!("{}. **{title}**", outline_mark(parent_index)));
            parent_index += 1;
        } else if under_parent {
            child_index += 1;
            lines.push(format!("\t{child_index}. {item}"));
        } else {
            lines.push(format!("{}. {item}", outline_mark(parent_index)));
            parent_index += 1;
        }
    }
    lines.join("\n")
}

fn outline_mark(index: usize) -> String {
    const MARKS: [&str; 14] = ["가", "나", "다", "라", "마", "바", "사", "아", "자", "차", "카", "타", "파", "하"];
    MARKS
        .get(index)
        .copied()
        .map(str::to_string)
        .unwrap_or_else(|| (index + 1).to_string())
}

fn join_bold_lines(raw: &str) -> Vec<String> {
    let mut lines = Vec::new();
    let mut pending = String::new();
    for line in raw.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        if !pending.is_empty() {
            pending.push(' ');
        }
        pending.push_str(line);
        if pending.matches("**").count() % 2 == 0 {
            lines.push(std::mem::take(&mut pending));
        }
    }
    if !pending.is_empty() {
        lines.push(pending);
    }
    lines
}

fn peel_numbered_heading(text: &str) -> Vec<String> {
    let text = text.trim();
    let Some(inner) = text.strip_prefix("**") else {
        return vec![text.to_string()];
    };
    let Some(end) = inner.find("**") else {
        return vec![text.to_string()];
    };
    let heading = inner[..end].trim();
    if !heading_has_index(heading) {
        return vec![text.to_string()];
    }
    let mut items = vec![format!("**{heading}**")];
    let rest = inner[end + 2..].trim().trim_start_matches(['.', '。']).trim();
    if !rest.is_empty() {
        items.push(rest.to_string());
    }
    items
}

fn heading_has_index(heading: &str) -> bool {
    let digits = heading.chars().take_while(|ch| ch.is_ascii_digit()).count();
    if digits == 0 {
        return false;
    }
    let rest = &heading[heading.chars().take(digits).map(char::len_utf8).sum::<usize>()..];
    rest.starts_with(". ") || rest.starts_with(") ") || rest.starts_with('.') || rest.starts_with(')')
}

fn heading_title(title: &str) -> String {
    let title = official_ending(title);
    let stripped = strip_outline_marker(title.trim()).trim();
    if stripped.is_empty() {
        title
    } else {
        stripped.to_string()
    }
}

fn whole_bold(text: &str) -> Option<&str> {
    let text = text.trim();
    let inner = text.strip_prefix("**")?.strip_suffix("**")?.trim();
    if inner.is_empty() || inner.contains("**") {
        None
    } else {
        Some(inner)
    }
}

fn strip_outline_marker(text: &str) -> &str {
    let text = text.trim();
    let text = ["- ", "• ", "· ", "○ ", "□ ", "※ ", "* "]
        .iter()
        .find_map(|prefix| text.strip_prefix(prefix))
        .map(str::trim)
        .unwrap_or(text);
    for head in ["가", "나", "다", "라", "마", "바", "사", "아", "자", "차", "카", "타", "파", "하"] {
        for prefix in [format!("{head}. "), format!("{head}."), format!("{head}) ")] {
            if let Some(rest) = text.strip_prefix(&prefix) {
                return rest.trim();
            }
        }
    }
    let digits = text.chars().take_while(|ch| ch.is_ascii_digit()).count();
    if digits > 0 {
        let rest = &text[text.chars().take(digits).map(char::len_utf8).sum::<usize>()..];
        if let Some(rest) = rest.strip_prefix(". ").or_else(|| rest.strip_prefix(") ")).or_else(|| rest.strip_prefix('.')).or_else(|| rest.strip_prefix(')')) {
            return rest.trim();
        }
    }
    text
}

fn split_outline_sentences(text: &str) -> Vec<String> {
    let chars: Vec<char> = text.chars().collect();
    let mut items = Vec::new();
    let mut current = String::new();
    let mut bold = false;
    let mut index = 0;
    while index < chars.len() {
        if chars[index] == '*' && chars.get(index + 1) == Some(&'*') {
            current.push_str("**");
            bold = !bold;
            index += 2;
            continue;
        }
        let ch = chars[index];
        current.push(ch);
        if !bold && matches!(ch, '.' | '。') {
            let next = chars.get(index + 1).copied();
            if next.is_none() || next == Some(' ') {
                let item = current.trim().trim_end_matches(['.', '。']).trim().to_string();
                if !item.is_empty() {
                    items.push(item);
                }
                current.clear();
            }
        }
        index += 1;
    }
    let tail = current.trim().trim_end_matches(['.', '。']).trim().to_string();
    if !tail.is_empty() {
        items.push(tail);
    }
    items
}

fn is_summary_preamble(item: &str) -> bool {
    let compact: String = item.chars().filter(|ch| !ch.is_whitespace()).collect();
    compact.contains("요약한내용")
        || compact.contains("개조식으로요약")
        || compact.contains("요약하면다음과")
        || compact.contains("요약은다음과")
        || compact.contains("요약하면아래")
        || (compact.starts_with("다음은") && compact.contains("요약"))
        || (compact.starts_with("아래는") && compact.contains("요약"))
}

fn official_ending(text: &str) -> String {
    let mut text = text.trim().trim_end_matches(['.', '。']).trim().to_string();
    const RULES: &[(&str, &str)] = &[
        ("해야 합니다", "해야 함"),
        ("해야 한다", "해야 함"),
        ("하여야 한다", "해야 함"),
        ("하지 못했습니다", "하지 못함"),
        ("하지 못했다", "하지 못함"),
        ("하지 못하였다", "하지 못함"),
        ("않았습니다", "않았음"),
        ("않았다", "않았음"),
        ("되었습니다", "되었음"),
        ("되었다", "되었음"),
        ("됩니다", "됨"),
        ("된다", "됨"),
        ("입니다", "임"),
        ("이다", "임"),
        ("없습니다", "없음"),
        ("없다", "없음"),
        ("있습니다", "있음"),
        ("있다", "있음"),
        ("하였습니다", "함"),
        ("하였다", "함"),
        ("했습니다", "함"),
        ("했다", "함"),
        ("합니다", "함"),
        ("한다", "함"),
        ("해요", "함"),
        ("이에요", "임"),
        ("예요", "임"),
    ];
    for (from, to) in RULES {
        if let Some(rest) = text.strip_suffix(from) {
            text = format!("{rest}{to}");
            break;
        }
    }
    text.trim().to_string()
}

pub fn summary_html(text: &str) -> String {
    let mut html = String::new();
    for line in text.lines() {
        if line.trim().is_empty() {
            html.push_str("<div><br></div>");
            continue;
        }
        if let Some(rest) = line.strip_prefix('\t') {
            html.push_str("<div class=\"sum-child\">");
            html.push_str(&render_bold(rest.trim()));
            html.push_str("</div>");
            continue;
        }
        if let Some((mark, title)) = parent_heading(line) {
            html.push_str("<div class=\"sum-parent\">");
            html.push_str(&escape_html(&mark));
            html.push_str(". <b>");
            html.push_str(&escape_html(title));
            html.push_str("</b></div>");
            continue;
        }
        html.push_str("<div>");
        html.push_str(&render_bold(line.trim()));
        html.push_str("</div>");
    }
    if html.is_empty() {
        html.push_str("<div><br></div>");
    }
    html
}

fn parent_heading(line: &str) -> Option<(&str, &str)> {
    let line = line.trim();
    let (mark, rest) = line.split_once(". ")?;
    if mark.chars().count() > 3 {
        return None;
    }
    let title = whole_bold(rest)?;
    Some((mark, title))
}

fn render_bold(text: &str) -> String {
    let mut html = String::new();
    let mut rest = text;
    while let Some(start) = rest.find("**") {
        html.push_str(&escape_html(&rest[..start]));
        let after = &rest[start + 2..];
        if let Some(end) = after.find("**") {
            html.push_str("<b>");
            html.push_str(&escape_html(&after[..end]));
            html.push_str("</b>");
            rest = &after[end + 2..];
        } else {
            html.push_str(&escape_html(&rest[start..]));
            return html;
        }
    }
    html.push_str(&escape_html(rest));
    html
}

fn escape_html(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

fn download_all(app: &AppHandle, data_dir: &Path, id: &str, url: &str) -> Result<(), String> {
    let models_dir = data_dir.join("models");
    fs::create_dir_all(&models_dir).map_err(|_| "모델 폴더를 만들지 못했습니다".to_string())?;
    if engine_binary(data_dir).is_none() {
        download_engine(app, id, &models_dir)?;
    }
    let dest = model_path(data_dir, id);
    if !(dest.is_file() && is_gguf(&dest)) {
        let part = models_dir.join(format!("{id}.gguf.part"));
        download_to(app, id, "model", url, &part)?;
        if !is_gguf(&part) {
            let _ = fs::remove_file(&part);
            return Err("모델을 받지 못했습니다".into());
        }
        fs::rename(&part, &dest).map_err(|_| "모델을 저장하지 못했습니다".to_string())?;
    }
    select_model(app, id)?;
    emit(
        app,
        DownloadEvent {
            id: id.into(),
            phase: "model".into(),
            received: 1,
            total: 1,
            done: true,
            error: String::new(),
        },
    );
    Ok(())
}

fn download_engine(app: &AppHandle, id: &str, models_dir: &Path) -> Result<(), String> {
    let (name, zip) = engine_archive()?;
    let url = format!("https://github.com/ggml-org/llama.cpp/releases/download/{ENGINE}/{name}");
    let part = models_dir.join(format!("engine-{ENGINE}.part"));
    download_to(app, id, "engine", &url, &part)?;
    let dest = models_dir.join("engine").join(ENGINE);
    let _ = fs::remove_dir_all(&dest);
    fs::create_dir_all(&dest).map_err(|_| "실행 폴더를 만들지 못했습니다".to_string())?;
    if zip {
        unpack_zip(&part, &dest)?;
    } else {
        unpack_tar_gz(&part, &dest)?;
    }
    let _ = fs::remove_file(&part);
    let binary = find_cli(&dest).ok_or("실행 파일을 풀지 못했습니다")?;
    make_runnable(&binary)?;
    trust_macos(&dest);
    Ok(())
}

fn download_to(app: &AppHandle, id: &str, phase: &str, url: &str, dest: &Path) -> Result<(), String> {
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|_| "모델 폴더를 만들지 못했습니다".to_string())?;
    }
    let client = reqwest::blocking::Client::builder()
        .connect_timeout(Duration::from_secs(20))
        .redirect(reqwest::redirect::Policy::limited(10))
        .user_agent("stikies")
        .build()
        .map_err(|_| "다운로드를 시작하지 못했습니다".to_string())?;
    let mut response = client
        .get(url)
        .send()
        .map_err(|_| "다운로드에 연결하지 못했습니다".to_string())?;
    if !response.status().is_success() {
        return Err("파일을 받지 못했습니다".into());
    }
    let total = response.content_length().unwrap_or(0);
    let mut file = File::create(dest).map_err(|_| "파일을 저장하지 못했습니다".to_string())?;
    let mut received = 0u64;
    let mut last = Instant::now() - Duration::from_secs(1);
    let mut buf = [0u8; 256 * 1024];
    loop {
        let read = response
            .read(&mut buf)
            .map_err(|_| "받는 중 연결이 끊겼습니다".to_string())?;
        if read == 0 {
            break;
        }
        file.write_all(&buf[..read])
            .map_err(|_| "파일을 저장하지 못했습니다".to_string())?;
        received += read as u64;
        if last.elapsed() >= Duration::from_millis(250) {
            last = Instant::now();
            emit(
                app,
                DownloadEvent {
                    id: id.into(),
                    phase: phase.into(),
                    received,
                    total,
                    done: false,
                    error: String::new(),
                },
            );
        }
    }
    file.flush().map_err(|_| "파일을 저장하지 못했습니다".to_string())?;
    Ok(())
}

fn unpack_tar_gz(archive_path: &Path, dest: &Path) -> Result<(), String> {
    let file = File::open(archive_path).map_err(|_| "실행 파일을 열지 못했습니다".to_string())?;
    let decoder = flate2::read::GzDecoder::new(file);
    let mut archive = tar::Archive::new(decoder);
    for entry in archive
        .entries()
        .map_err(|_| "실행 파일을 풀지 못했습니다".to_string())?
    {
        let mut entry = entry.map_err(|_| "실행 파일을 풀지 못했습니다".to_string())?;
        let path = entry
            .path()
            .map_err(|_| "실행 파일을 풀지 못했습니다".to_string())?;
        if path.components().any(|part| matches!(part, std::path::Component::ParentDir)) {
            continue;
        }
        let out = dest.join(path);
        if entry.header().entry_type().is_dir() {
            fs::create_dir_all(&out).map_err(|_| "실행 폴더를 만들지 못했습니다".to_string())?;
            continue;
        }
        if let Some(parent) = out.parent() {
            fs::create_dir_all(parent).map_err(|_| "실행 폴더를 만들지 못했습니다".to_string())?;
        }
        entry.unpack(&out).map_err(|_| "실행 파일을 풀지 못했습니다".to_string())?;
    }
    Ok(())
}

fn unpack_zip(archive_path: &Path, dest: &Path) -> Result<(), String> {
    let file = File::open(archive_path).map_err(|_| "실행 파일을 열지 못했습니다".to_string())?;
    let mut archive = zip::ZipArchive::new(file).map_err(|_| "실행 파일을 풀지 못했습니다".to_string())?;
    for index in 0..archive.len() {
        let mut entry = archive
            .by_index(index)
            .map_err(|_| "실행 파일을 풀지 못했습니다".to_string())?;
        let name = entry.name().to_string();
        if name.contains("..") {
            continue;
        }
        let out = dest.join(&name);
        if entry.is_dir() {
            fs::create_dir_all(&out).map_err(|_| "실행 폴더를 만들지 못했습니다".to_string())?;
            continue;
        }
        if let Some(parent) = out.parent() {
            fs::create_dir_all(parent).map_err(|_| "실행 폴더를 만들지 못했습니다".to_string())?;
        }
        let mut outfile = File::create(&out).map_err(|_| "실행 파일을 풀지 못했습니다".to_string())?;
        std::io::copy(&mut entry, &mut outfile).map_err(|_| "실행 파일을 풀지 못했습니다".to_string())?;
    }
    Ok(())
}

fn complete(
    cli: &Path,
    model: &Path,
    prompt: &str,
    gpu_layers: u32,
    predict: u32,
    ctx: u32,
) -> Result<String, String> {
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|item| item.as_nanos())
        .unwrap_or(0);
    let out_path = std::env::temp_dir().join(format!("stikies-polish-{stamp}-{gpu_layers}.txt"));
    let _ = fs::remove_file(&out_path);
    let child = Command::new(cli)
        .arg("-m")
        .arg(model)
        .arg("--simple-io")
        .arg("--single-turn")
        .arg("--no-display-prompt")
        .arg("--no-show-timings")
        .arg("--no-warmup")
        .arg("--color")
        .arg("off")
        .arg("--log-disable")
        .arg("-n")
        .arg(predict.to_string())
        .arg("--temp")
        .arg("0.2")
        .arg("-c")
        .arg(ctx.to_string())
        .arg("-ngl")
        .arg(gpu_layers.to_string())
        .arg("-r")
        .arg("<end_of_turn>")
        .arg("-o")
        .arg(&out_path)
        .arg("-p")
        .arg(prompt)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|_| "모델을 실행하지 못했습니다".to_string())?;
    let pid = child.id();
    let done = Arc::new(AtomicBool::new(false));
    let flag = done.clone();
    std::thread::spawn(move || {
        for _ in 0..1800 {
            if flag.load(Ordering::Relaxed) {
                return;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        kill_pid(pid);
    });
    let output = child
        .wait_with_output()
        .map_err(|_| "모델을 실행하지 못했습니다".to_string())?;
    done.store(true, Ordering::Relaxed);
    let saved = fs::read_to_string(&out_path).unwrap_or_default();
    let _ = fs::remove_file(&out_path);
    let reply = assistant_reply(&saved);
    if reply.is_empty() && !output.status.success() {
        return Err("모델을 실행하지 못했습니다".into());
    }
    Ok(reply)
}

fn prompt_for(text: &str) -> String {
    format!(
        "다음 글의 뜻은 바꾸지 말고, 문장만 더 자연스럽고 분명하게 다듬어 주세요. 다듬은 글만 출력하세요.\n\n{text}"
    )
}

fn summary_prompt(text: &str) -> String {
    format!(
        "다음 글을 관공서 문서의 개조식으로 요약하세요.\n\
완전한 문장으로 쓰지 말고, 한 줄에 한 항목만 적으세요.\n\
각 항목은 \"가. \", \"나. \", \"다. \"처럼 한글로 번호를 붙이고, \"함\", \"임\", \"음\" 중 하나로 끝내세요.\n\
\"~습니다\", \"~요\"로 끝내지 마세요.\n\
없는 내용은 더하지 말고, 머리말 없이 항목만 출력하세요.\n\
큰 제목만 **제목**처럼 한 줄로 쓰고, 그 아래 설명은 별표 없이 적으세요.\n\n{text}"
    )
}

fn title_prompt(text: &str) -> String {
    format!(
        "다음 글의 제목을 20자 이내의 아주 짧은 말로 하나만 적으세요. 따옴표와 설명 없이 제목만 출력하세요.\n\n{text}"
    )
}

fn clip_title(raw: &str) -> String {
    let line = raw
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("");
    let mut text = line
        .trim_matches(|ch: char| {
            matches!(ch, '"' | '\'' | '“' | '”' | '「' | '」' | '『' | '』' | '《' | '》')
        })
        .trim();
    for prefix in ["제목:", "제목：", "- ", "• "] {
        if let Some(rest) = text.strip_prefix(prefix) {
            text = rest.trim();
            break;
        }
    }
    text.chars().take(20).collect::<String>().trim().to_string()
}

fn assistant_reply(raw: &str) -> String {
    let mut lines = raw.lines();
    let body = loop {
        match lines.next() {
            Some(line) if line.trim() == "Assistant:" => break lines.collect::<Vec<_>>().join("\n"),
            Some(_) => {}
            None => return String::new(),
        }
    };
    clean_completion(&body)
}

fn clean_completion(raw: &str) -> String {
    let mut text = raw.trim();
    for mark in ["<end_of_turn>", "<eos>", "</s>", "<start_of_turn>", "Exiting..."] {
        if let Some(index) = text.find(mark) {
            text = text[..index].trim();
        }
    }
    text.trim_matches(|ch| ch == '"' || ch == '“' || ch == '”').trim().to_string()
}

fn select_model(app: &AppHandle, id: &str) -> Result<(), String> {
    let state = app.state::<AppState>();
    let mut store = lock_store(&state);
    store.set_ai(true, id);
    Ok(())
}

fn emit(app: &AppHandle, event: DownloadEvent) {
    let _ = app.emit("ai-download", event);
}

fn model_path(data_dir: &Path, id: &str) -> PathBuf {
    data_dir.join("models").join(format!("{id}.gguf"))
}

fn engine_binary(data_dir: &Path) -> Option<PathBuf> {
    find_cli(&data_dir.join("models").join("engine").join(ENGINE))
}

fn find_cli(dir: &Path) -> Option<PathBuf> {
    let name = if cfg!(windows) { "llama-cli.exe" } else { "llama-cli" };
    let mut stack = vec![dir.to_path_buf()];
    while let Some(current) = stack.pop() {
        let Ok(entries) = fs::read_dir(&current) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                stack.push(path);
                continue;
            }
            if path.file_name().and_then(|item| item.to_str()) == Some(name) {
                return Some(path);
            }
        }
    }
    None
}

fn is_gguf(path: &Path) -> bool {
    let Ok(mut file) = File::open(path) else {
        return false;
    };
    let mut magic = [0u8; 4];
    file.read_exact(&mut magic).is_ok() && magic == *b"GGUF"
}

fn make_runnable(path: &Path) -> Result<(), String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mut permissions = fs::metadata(path)
            .map_err(|_| "실행 파일을 준비하지 못했습니다".to_string())?
            .permissions();
        permissions.set_mode(0o755);
        fs::set_permissions(path, permissions).map_err(|_| "실행 파일을 준비하지 못했습니다".to_string())?;
    }
    Ok(())
}

fn trust_macos(dir: &Path) {
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("xattr")
            .args(["-dr", "com.apple.quarantine"])
            .arg(dir)
            .status();
        if let Some(binary) = find_cli(dir) {
            let _ = Command::new("codesign")
                .args(["--force", "--sign", "-"])
                .arg(&binary)
                .status();
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = dir;
    }
}

fn engine_archive() -> Result<(&'static str, bool), String> {
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    return Ok(("llama-b12470-bin-macos-arm64.tar.gz", false));
    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    return Ok(("llama-b12470-bin-macos-x64.tar.gz", false));
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    return Ok(("llama-b12470-bin-win-cpu-x64.zip", true));
    #[cfg(all(target_os = "windows", target_arch = "aarch64"))]
    return Ok(("llama-b12470-bin-win-cpu-arm64.zip", true));
    #[allow(unreachable_code)]
    Err("이 컴퓨터에서는 로컬 모델을 실행하지 못합니다".into())
}

fn kill_pid(pid: u32) {
    #[cfg(unix)]
    {
        let _ = Command::new("kill").args(["-9", &pid.to_string()]).status();
    }
    #[cfg(windows)]
    {
        let _ = Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/F"])
            .status();
    }
}

#[cfg(test)]
mod tests {
    use super::{
        assistant_reply, clean_completion, clip_title, outline_summary, summary_html, summary_plain, summary_title,
        summary_title_missing, titled_summary,
    };

    #[test]
    fn strips_turn_marker() {
        assert_eq!(clean_completion("  다듬은 글\n<end_of_turn>\n더 있음"), "다듬은 글");
    }

    #[test]
    fn reads_assistant_reply_only() {
        let raw = "User:\n다음 글\n\nAssistant:\n오늘 날씨가 정말 좋네요.\n";
        assert_eq!(assistant_reply(raw), "오늘 날씨가 정말 좋네요.");
        assert_eq!(assistant_reply("Loading model...\navailable commands:\n>\n"), "");
    }

    #[test]
    fn clips_title_to_twenty_chars() {
        assert_eq!(clip_title("\"오늘 날씨\"\n두번째"), "오늘 날씨");
        assert_eq!(clip_title("제목: 장보기 목록"), "장보기 목록");
        assert_eq!(
            clip_title("가나다라마바사아자차카타파하거너더러머버서"),
            "가나다라마바사아자차카타파하거너더러머버"
        );
        assert_eq!(
            super::suggest_title(std::path::Path::new("/tmp"), "", "   ").unwrap(),
            "빈 메모"
        );
    }

    #[test]
    fn marks_summary_title_and_escapes_body() {
        assert_eq!(summary_title("장보기"), "[요약] 장보기");
        assert_eq!(summary_title(""), "[요약]");
        assert_eq!(summary_title("  [요약] 장보기"), "[요약] 장보기");
        assert!(summary_title_missing(""));
        assert!(summary_title_missing("[요약]"));
        assert!(!summary_title_missing("장보기"));
        assert_eq!(
            summary_plain("가. **법적 고려 사항**\n\t1. 자본시장법 위반 가능성"),
            "법적 고려 사항\n자본시장법 위반 가능성"
        );
        assert_eq!(
            titled_summary(std::path::Path::new("/tmp"), "", "장보기", "가. 내용"),
            "[요약] 장보기"
        );
        assert_eq!(
            titled_summary(std::path::Path::new("/tmp"), "", "", "가. **법적 고려 사항**"),
            "[요약]"
        );
        assert_eq!(
            summary_html("우유 & 빵\n\n<a>"),
            "<div>우유 &amp; 빵</div><div><br></div><div>&lt;a&gt;</div>"
        );
        assert!(super::summarize(std::path::Path::new("/tmp"), "", "  ").is_err());
        assert_eq!(
            outline_summary(
                "가. 내일 우유와 빵을 구매해야 한다.\n나. 오후 세 시에 회의가 진행된다.\n다. 자료 준비가 아직 완료되지 않았다.\n함, 김 과장과 박 대리 참석한다."
            ),
            "가. 내일 우유와 빵을 구매해야 함\n나. 오후 세 시에 회의가 진행됨\n다. 자료 준비가 아직 완료되지 않았음\n라. 김 과장과 박 대리 참석함"
        );
        assert_eq!(
            outline_summary(
                "가. 다음은 제시된 글을 관공서 문서의 개조식으로 요약한 내용입니다.\n나. 우유와 빵을 구매해야 한다."
            ),
            "가. 우유와 빵을 구매해야 함"
        );
        assert_eq!(
            outline_summary(
                "**법적 고려 사항**\n자본시장법 위반 가능성\n**비즈니스 모델**\n**얼리버드:** 금전적 배당 대신 보상"
            ),
            "가. **법적 고려 사항**\n\t1. 자본시장법 위반 가능성\n나. **비즈니스 모델**\n\t1. **얼리버드:** 금전적 배당 대신 보상"
        );
        assert_eq!(
            outline_summary(
                "**일자리 센터**\n**1. 화면 구성 및 관리**\n관리자가 권한을 관리할 수 있도록 함\n**3.\n교수님 DB 관리**\n추적조사 - 학생들의 기업평판 조사"
            ),
            "가. **일자리 센터**\n나. **화면 구성 및 관리**\n\t1. 관리자가 권한을 관리할 수 있도록 함\n다. **교수님 DB 관리**\n\t1. 추적조사 - 학생들의 기업평판 조사"
        );
        assert_eq!(
            summary_html("가. **법적 고려 사항**\n\t1. 우유 & 빵"),
            "<div class=\"sum-parent\">가. <b>법적 고려 사항</b></div><div class=\"sum-child\">1. 우유 &amp; 빵</div>"
        );
    }
}
