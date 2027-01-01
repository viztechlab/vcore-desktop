//! Compact only large, finalized payloads. Keep status and identity queryable.
use base64::{engine::general_purpose::STANDARD, Engine};
use flate2::{read::ZlibDecoder, write::ZlibEncoder, Compression};
use serde_json::{json, Value};
use std::io::{Read, Write};

fn pack(row: &mut Value, keys: &[&str], tag: &str) {
    let mut fields = json!({});
    for key in keys {
        if let Some(value) = row.get(*key) {
            fields[*key] = value.clone();
        }
    }
    let raw = fields.to_string();
    if !(2048..=16 * 1024 * 1024).contains(&raw.len()) {
        return;
    }
    let mut encoder = ZlibEncoder::new(Vec::new(), Compression::fast());
    if encoder.write_all(raw.as_bytes()).is_err() {
        return;
    }
    let Ok(data) = encoder.finish() else { return };
    let encoded = STANDARD.encode(data);
    if encoded.len() + 64 >= raw.len() {
        return;
    }
    let obj = row.as_object_mut().unwrap();
    for key in keys {
        obj.remove(*key);
    }
    obj.insert(tag.to_owned(), Value::String(encoded));
}

fn unpack(row: &mut Value, tag: &str, keys: &[&str]) -> Option<()> {
    let Some(encoded) = row.get(tag)?.as_str() else {
        return None;
    };
    let bytes = STANDARD.decode(encoded).ok()?;
    let mut raw = Vec::new();
    ZlibDecoder::new(bytes.as_slice())
        .take(16 * 1024 * 1024 + 1)
        .read_to_end(&mut raw)
        .ok()?;
    if raw.len() > 16 * 1024 * 1024 {
        return None;
    }
    let fields: Value = serde_json::from_slice(&raw).ok()?;
    row.as_object_mut()?.remove(tag);
    for k in keys {
        if let Some(v) = fields.get(*k) {
            row[*k] = v.clone();
        }
    }
    Some(())
}
const HEAVY: &[&str] = &["result", "modelOutput", "resultPreview"];
pub fn encode_tools(mut rows: Vec<Value>) -> String {
    for row in &mut rows {
        if row.get("args").is_some() && row["args"] == row["arguments"] {
            row.as_object_mut().unwrap().remove("arguments");
        }
        if row.get("result").is_some()
            && row["modelOutput"]
                .as_str()
                .is_some_and(|s| s == row["result"].to_string())
        {
            row.as_object_mut().unwrap().remove("modelOutput");
            row["_sameOutput"] = json!(true);
        }
        pack(row, HEAVY, "_toolZ1");
    }
    Value::Array(rows).to_string()
}
pub fn decode_tools(raw: &str, ui: bool) -> Option<Value> {
    let mut rows: Value = serde_json::from_str(raw).ok()?;
    for row in rows.as_array_mut()? {
        if row.get("_toolZ1").is_some() {
            unpack(row, "_toolZ1", HEAVY)?;
        }
        if let Some(obj) = row.as_object_mut() {
            let same = obj.remove("_sameOutput") == Some(Value::Bool(true));
            if ui {
                obj.remove("modelOutput");
                if !obj.contains_key("arguments") {
                    if let Some(v) = obj.get("args") {
                        obj.insert("arguments".into(), v.clone());
                    }
                }
            } else if same {
                let text = obj.get("result")?.to_string();
                obj.insert("modelOutput".into(), Value::String(text));
            }
        }
    }
    Some(rows)
}
pub fn encode_metadata(mut row: Value) -> String {
    if row["thinking"].as_str().is_some_and(|s| s.len() > 2048) {
        pack(&mut row, &["thinking"], "_thoughtZ1");
    }
    row.to_string()
}
pub fn metadata(raw: String) -> Option<Value> {
    let mut row: Value = serde_json::from_str(&raw).ok()?;
    if row.get("_thoughtZ1").is_some() {
        unpack(&mut row, "_thoughtZ1", &["thinking"])?;
    }
    Some(row)
}

#[test]
fn exact_replay_and_ui_round_trip() {
    let t = "test".repeat(4000);
    let mut row = json!({"args":{"path":"a"},"arguments":{"path":"a"},"result":{"diff":t}});
    for output in [row["result"].to_string(), "different".to_string()] {
        row["modelOutput"] = json!(output);
        let raw = encode_tools(vec![row.clone()]);
        assert!(raw.len() < 1024);
        let replay = decode_tools(&raw, false).unwrap();
        assert_eq!(replay[0]["modelOutput"], output);
        let ui = decode_tools(&raw, true).unwrap();
        assert_eq!(ui[0]["arguments"], row["args"]);
        assert_eq!(ui[0]["result"], row["result"]);
        assert!(ui[0].get("modelOutput").is_none());
    }
    let meta = json!({"thinking":t,"waitState":"pending"});
    assert_eq!(metadata(encode_metadata(meta.clone())).unwrap(), meta);
}

type Replay = (Vec<vcore_llm::ToolCallRef>, Vec<vcore_llm::ChatMessage>);
struct Entry {
    raw: String,
    index: usize,
    weight: usize,
    replay: Replay,
}

// Include the full input and position since legacy call IDs use the history index.
// Only cache model-facing pairs. Never cache background callbacks or quoted text.
pub(crate) fn cached_replay(
    raw: &str,
    index: usize,
    decode: impl FnOnce() -> Option<Replay>,
) -> Option<Replay> {
    use std::{collections::VecDeque, sync::Mutex};
    static CACHE: Mutex<VecDeque<Entry>> = Mutex::new(VecDeque::new());
    const BUDGET: usize = 8 * 1024 * 1024;
    if !(512..=BUDGET / 4).contains(&raw.len()) {
        return decode();
    }
    if let Ok(mut cache) = CACHE.lock() {
        if let Some(pos) = cache
            .iter()
            .position(|item| item.index == index && item.raw == raw)
        {
            let hit = cache.remove(pos)?;
            let result = hit.replay.clone();
            cache.push_back(hit);
            return Some(result);
        }
    }
    let result = decode()?;
    let weight = raw.len() * 3
        + result.1.iter().map(|m| m.content.len()).sum::<usize>()
        + result.0.len() * 512;
    if weight < BUDGET / 2 {
        if let Ok(mut cache) = CACHE.lock() {
            let mut used = cache.iter().map(|entry| entry.weight).sum::<usize>();
            while used + weight > BUDGET || cache.len() >= 256 {
                if let Some(item) = cache.pop_front() {
                    used -= item.weight;
                } else {
                    break;
                }
            }
            cache.push_back(Entry {
                raw: raw.to_owned(),
                index,
                weight,
                replay: result.clone(),
            });
        }
    }
    Some(result)
}
