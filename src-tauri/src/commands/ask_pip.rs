//! Pip's online answers. The guide on this PC needs none of this. Nothing is sent until the user
//! turns online answers on, and what may be sent is decided here, not by the page: the question,
//! the last messages of this chat and, if allowed, which settings are on.

use crate::commands::settings::{SettingsDto, notify};
use crate::core::settings::{Settings, SettingsStore};
use crate::error::{DomainError, IpcErrorDto};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Manager, Runtime, State};

/// The service in `services/ask-pip`.
#[cfg(target_os = "windows")]
const HOST: &str = "ask-pip.ask-pip.workers.dev";
#[cfg(target_os = "windows")]
const MAX_ANSWER_BYTES: u64 = 16 * 1024;
const MAX_QUESTION: usize = 500;
const MAX_MESSAGE: usize = 1500;
const MAX_HISTORY: usize = 6;
/// Pages an answer may offer to open.
const VIEWS: [&str; 9] = crate::core::launcher::NAVIGABLE_VIEWS;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Speaker {
    User,
    Assistant,
}

/// The language on the screen, so the service uses the names shown there.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ScreenLanguage {
    En,
    Fr,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatMessage {
    pub role: Speaker,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PipAnswerDto {
    pub answer: String,
    pub view: Option<String>,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AskPipSwitch {
    Page,
    Online,
    Settings,
}

fn cut(text: &str, max: usize) -> String {
    // The service counts like JavaScript does, in UTF-16 units.
    let mut length = 0;
    text.chars()
        .take_while(|c| {
            length += c.len_utf16();
            length <= max
        })
        .collect()
}

/// The whole message to the service. Only switches are named, never apps, files or texts.
fn request_body(
    question: &str,
    history: &[ChatMessage],
    language: ScreenLanguage,
    settings: &Settings,
) -> Result<String, DomainError> {
    let question = question.trim();
    if question.is_empty() || question.encode_utf16().count() > MAX_QUESTION {
        return Err(DomainError::InvalidInput(
            "Ask a question of up to 500 characters.".to_string(),
        ));
    }
    let history: Vec<Value> = history
        .iter()
        .skip(history.len().saturating_sub(MAX_HISTORY))
        .map(|m| (m.role, cut(m.text.trim(), MAX_MESSAGE)))
        .filter(|(_, text)| !text.is_empty())
        .map(|(role, text)| json!({ "role": role, "text": text }))
        .collect();
    let switches = if settings.ask_pip_settings {
        json!({
            "autoClose": settings.auto_close,
            "storageAlerts": settings.storage_alerts,
            "batteryAlerts": settings.battery_alerts,
            "checkDownloads": settings.check_downloads,
            "clipboardHistory": settings.clipboard_history,
            "screenTime": settings.screen_time,
            "batteryUse": settings.battery_use,
            "historyEnabled": settings.history_enabled,
            "storeApps": settings.store_apps,
            "fileSearch": settings.file_search,
            "checkUpdates": settings.check_updates,
        })
    } else {
        json!({})
    };
    Ok(json!({
        "question": question,
        "history": history,
        "language": language,
        "settings": switches,
    })
    .to_string())
}

/// The answer, or why there is none. What the service sends is not trusted.
fn read_reply(status: u32, body: &[u8]) -> Result<PipAnswerDto, DomainError> {
    let reply: Value = serde_json::from_slice(body).unwrap_or_default();
    let text = |key: &str| reply.get(key).and_then(Value::as_str);
    if status == 200
        && let Some(answer) = text("answer").map(str::trim).filter(|a| !a.is_empty())
    {
        return Ok(PipAnswerDto {
            answer: cut(answer, 2000),
            view: text("view")
                .filter(|view| VIEWS.contains(view))
                .map(str::to_string),
        });
    }
    Err(DomainError::Unavailable(
        match text("error") {
            Some("daily-limit") => "Pip has answered all the online questions for today.",
            Some("slow-down") => "That was a lot of questions. Try again in a minute.",
            _ => "Pip couldn't answer online right now.",
        }
        .to_string(),
    ))
}

#[tauri::command(async)]
pub fn ask_pip(
    settings: State<'_, SettingsStore>,
    question: String,
    history: Vec<ChatMessage>,
    language: ScreenLanguage,
) -> Result<PipAnswerDto, IpcErrorDto> {
    let settings = settings.get()?;
    if !settings.ask_pip || !settings.ask_pip_online {
        return Err(DomainError::PermissionDenied("Online answers are off.".to_string()).into());
    }
    let body = request_body(&question, &history, language, &settings)?;
    #[cfg(target_os = "windows")]
    {
        let (status, reply) =
            crate::platform::post_json(HOST, "/ask", &body, MAX_ANSWER_BYTES)
                .map_err(|_| DomainError::Unavailable("Pip couldn't go online.".to_string()))?;
        Ok(read_reply(status, &reply)?)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = body;
        Ok(read_reply(503, b"")?)
    }
}

#[tauri::command]
pub fn set_ask_pip<R: Runtime>(
    app: AppHandle<R>,
    part: AskPipSwitch,
    enabled: bool,
) -> Result<SettingsDto, IpcErrorDto> {
    app.state::<SettingsStore>()
        .update(|s| match part {
            AskPipSwitch::Page => s.ask_pip = enabled,
            AskPipSwitch::Online => s.ask_pip_online = enabled,
            AskPipSwitch::Settings => s.ask_pip_settings = enabled,
        })
        .map_err(IpcErrorDto::from)?;
    notify(&app)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sent(question: &str, history: &[ChatMessage], settings: &Settings) -> Value {
        let body = request_body(question, history, ScreenLanguage::Fr, settings).unwrap();
        serde_json::from_str(&body).unwrap()
    }

    #[test]
    fn online_answers_are_off_at_first() {
        assert!(!Settings::default().ask_pip_online);
    }

    #[test]
    fn only_switches_are_sent_and_only_when_allowed() {
        let mut settings = Settings {
            kept_open: vec!["app_secret".to_string()],
            ..Settings::default()
        };
        let body = sent(" Hello? ", &[], &settings);
        assert_eq!(body["question"], "Hello?");
        assert_eq!(body["language"], "fr");
        assert!(
            body["settings"]
                .as_object()
                .unwrap()
                .values()
                .all(Value::is_boolean)
        );
        assert!(!body.to_string().contains("app_secret"));
        settings.ask_pip_settings = false;
        assert_eq!(sent("Hello?", &[], &settings)["settings"], json!({}));
    }

    #[test]
    fn long_chats_are_cut_to_what_the_service_takes() {
        let message = ChatMessage {
            role: Speaker::User,
            text: "é".repeat(3000),
        };
        let body = sent("Hello?", &vec![message; 20], &Settings::default());
        let history = body["history"].as_array().unwrap();
        assert_eq!(history.len(), MAX_HISTORY);
        assert_eq!(
            history[0]["text"].as_str().unwrap().chars().count(),
            MAX_MESSAGE
        );
        let refused = |question: &str| {
            request_body(question, &[], ScreenLanguage::En, &Settings::default()).is_err()
        };
        assert!(refused("") && refused(&"a".repeat(501)));
    }

    #[test]
    fn replies_are_checked() {
        let reply = |status, body: &str| read_reply(status, body.as_bytes());
        assert_eq!(
            reply(200, r#"{"answer":" Hi ","view":"files"}"#).unwrap(),
            PipAnswerDto {
                answer: "Hi".to_string(),
                view: Some("files".to_string())
            }
        );
        let odd = reply(200, r#"{"answer":"Hi","view":"evil"}"#).unwrap();
        assert_eq!(odd.view, None);
        assert!(reply(200, "<html>").is_err());
        assert!(reply(500, r#"{"answer":"Hi"}"#).is_err());
        let limit = reply(429, r#"{"error":"daily-limit"}"#).unwrap_err();
        assert!(limit.to_string().contains("today"));
    }
}
