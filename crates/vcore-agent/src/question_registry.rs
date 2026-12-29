use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tokio::sync::oneshot;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuestionOption {
    pub label: String,
    #[serde(default)]
    pub description: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub badge: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub swatch: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub swatches: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image_url: Option<String>,
    #[serde(default)]
    pub disabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuestionItem {
    pub question: String,
    #[serde(default = "default_header")]
    pub header: String,
    #[serde(default)]
    pub options: Vec<QuestionOption>,
    /// "radio" (single, default) | "checkbox" (multiple) | "combobox" | "menu"
    #[serde(rename = "type", default = "default_type")]
    pub kind: String,
    #[serde(default)]
    pub multiple: bool,
    #[serde(default = "default_true")]
    pub custom: bool,
}

fn default_header() -> String {
    "Question".to_string()
}
fn default_type() -> String {
    "radio".to_string()
}
fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingQuestionView {
    pub question_id: String,
    pub thread_id: String,
    pub questions: Vec<QuestionItem>,
    pub asked_at: i64,
}

struct PendingEntry {
    view: PendingQuestionView,
    tx: oneshot::Sender<Option<Vec<Vec<String>>>>,
}

/// Thread-safe registry of live agent questions waiting for user input.
/// Mirrors DPCORE `CoworkQuestionService` (no timeout: waits until answered,
/// dismissed, or the run is stopped).
#[derive(Clone, Default)]
pub struct QuestionRegistry {
    inner: Arc<Mutex<HashMap<String, PendingEntry>>>,
}

impl QuestionRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn register(
        &self,
        thread_id: &str,
        questions: Vec<QuestionItem>,
    ) -> (String, oneshot::Receiver<Option<Vec<Vec<String>>>>) {
        let question_id = format!("que_{}", &Uuid::new_v4().simple().to_string()[..20]);
        let (tx, rx) = oneshot::channel();
        let view = PendingQuestionView {
            question_id: question_id.clone(),
            thread_id: thread_id.to_string(),
            questions,
            asked_at: chrono::Utc::now().timestamp_millis(),
        };
        if let Ok(mut map) = self.inner.lock() {
            map.insert(question_id.clone(), PendingEntry { view, tx });
        }
        (question_id, rx)
    }

    pub fn reply(&self, question_id: &str, answers: Vec<Vec<String>>) -> Option<PendingQuestionView> {
        let entry = self.inner.lock().ok()?.remove(question_id)?;
        let view = entry.view;
        let _ = entry.tx.send(Some(answers));
        Some(view)
    }

    pub fn dismiss(&self, question_id: &str) -> Option<PendingQuestionView> {
        let entry = self.inner.lock().ok()?.remove(question_id)?;
        let view = entry.view;
        let _ = entry.tx.send(None);
        Some(view)
    }

    pub fn cancel_thread(&self, thread_id: &str) -> Vec<PendingQuestionView> {
        let mut removed = Vec::new();
        if let Ok(mut map) = self.inner.lock() {
            let keys: Vec<String> = map
                .iter()
                .filter(|(_, e)| e.view.thread_id == thread_id)
                .map(|(k, _)| k.clone())
                .collect();
            for k in keys {
                if let Some(entry) = map.remove(&k) {
                    removed.push(entry.view);
                    let _ = entry.tx.send(None);
                }
            }
        }
        removed
    }

    pub fn list_pending(&self, thread_id: &str) -> Vec<PendingQuestionView> {
        let Ok(map) = self.inner.lock() else {
            return Vec::new();
        };
        let mut out: Vec<PendingQuestionView> = map
            .values()
            .filter(|e| e.view.thread_id == thread_id)
            .map(|e| e.view.clone())
            .collect();
        out.sort_by_key(|v| v.asked_at);
        out
    }
}

/// Normalize either Cowork's `{ questions: [...] }` or legacy `{ prompt, options }`
/// into a clean `Vec<QuestionItem>`.
pub fn normalize_questions(args: &Value) -> Vec<QuestionItem> {
    if let Some(arr) = args.get("questions").and_then(|v| v.as_array()) {
        let mut items = Vec::new();
        for raw in arr {
            let question = raw
                .get("question")
                .or_else(|| raw.get("prompt"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            if question.is_empty() {
                continue;
            }
            let header = raw
                .get("header")
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "Question".to_string());
            let multiple = raw.get("multiple").and_then(|v| v.as_bool()).unwrap_or(false)
                || raw.get("type").and_then(|v| v.as_str()) == Some("checkbox");
            let kind = raw
                .get("type")
                .and_then(|v| v.as_str())
                .map(ToString::to_string)
                .unwrap_or_else(|| if multiple { "checkbox".into() } else { "radio".into() });
            let custom = raw.get("custom").and_then(|v| v.as_bool()).unwrap_or(true);
            let options = raw
                .get("options")
                .and_then(|v| v.as_array())
                .map(|opts| {
                    opts.iter()
                        .filter_map(|o| {
                            if let Some(s) = o.as_str() {
                                let label = s.trim();
                                if label.is_empty() {
                                    return None;
                                }
                                Some(QuestionOption {
                                    label: label.to_string(),
                                    description: String::new(),
                                    badge: None,
                                    swatch: None,
                                    swatches: None,
                                    image_url: None,
                                    disabled: false,
                                })
                            } else {
                                let label = o.get("label").and_then(|v| v.as_str())?.trim();
                                if label.is_empty() {
                                    return None;
                                }
                                Some(QuestionOption {
                                    label: label.to_string(),
                                    description: o
                                        .get("description")
                                        .and_then(|v| v.as_str())
                                        .unwrap_or("")
                                        .to_string(),
                                    badge: o.get("badge").and_then(|v| v.as_str()).map(ToString::to_string),
                                    swatch: o.get("swatch").and_then(|v| v.as_str()).map(ToString::to_string),
                                    swatches: o.get("swatches").and_then(|v| v.as_array()).map(|a| {
                                        a.iter().filter_map(|x| x.as_str().map(ToString::to_string)).collect()
                                    }),
                                    image_url: o.get("imageUrl").and_then(|v| v.as_str()).map(ToString::to_string),
                                    disabled: o.get("disabled").and_then(|v| v.as_bool()).unwrap_or(false),
                                })
                            }
                        })
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            items.push(QuestionItem {
                question,
                header,
                options,
                kind,
                multiple,
                custom,
            });
        }
        if !items.is_empty() {
            return items;
        }
    }

    // Legacy fallback: { prompt, options: string[] }
    let prompt = args
        .get("prompt")
        .or_else(|| args.get("question"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    if prompt.is_empty() {
        return Vec::new();
    }
    let options = args
        .get("options")
        .and_then(|v| v.as_array())
        .map(|opts| {
            opts.iter()
                .filter_map(|o| {
                    if let Some(s) = o.as_str() {
                        let label = s.trim();
                        if label.is_empty() {
                            None
                        } else {
                            Some(QuestionOption {
                                label: label.to_string(),
                                description: String::new(),
                                badge: None,
                                swatch: None,
                                swatches: None,
                                image_url: None,
                                disabled: false,
                            })
                        }
                    } else {
                        let label = o.get("label").and_then(|v| v.as_str())?.trim();
                        if label.is_empty() {
                            None
                        } else {
                            Some(QuestionOption {
                                label: label.to_string(),
                                description: o
                                    .get("description")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("")
                                    .to_string(),
                                badge: o.get("badge").and_then(|v| v.as_str()).map(ToString::to_string),
                                swatch: o.get("swatch").and_then(|v| v.as_str()).map(ToString::to_string),
                                swatches: None,
                                image_url: None,
                                disabled: false,
                            })
                        }
                    }
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let multiple = args.get("multiple").and_then(|v| v.as_bool()).unwrap_or(false);
    let custom = args.get("custom").and_then(|v| v.as_bool()).unwrap_or(true);
    vec![QuestionItem {
        question: prompt,
        header: "Question".to_string(),
        options,
        kind: if multiple { "checkbox".into() } else { "radio".into() },
        multiple,
        custom,
    }]
}
