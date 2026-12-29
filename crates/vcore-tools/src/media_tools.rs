use crate::catalog::{ToolContext, ToolMetadata, ToolTier};
use anyhow::{anyhow, Result};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use vcore_llm::{ImageGenProgress, ImageGenRequest, ImageReference, LlmClient};

/// Set once a successful draw happened in this process, so the system prompt
/// can mention image generation is live when configured.
pub static IMAGE_GEN_READY: AtomicBool = AtomicBool::new(false);

const QUALITIES: [&str; 3] = ["low", "medium", "high"];
const MAX_REFERENCES: usize = 5;
const MAX_REFERENCE_BYTES: usize = 8 * 1024 * 1024;
const MAX_REFERENCES_TOTAL_BYTES: usize = 20 * 1024 * 1024;

fn size_framing(size_or_ratio: &str) -> String {
    let s = size_or_ratio.trim().to_ascii_lowercase();
    if s.is_empty() || s == "auto" {
        return "natural balanced composition matching the subject".into();
    }
    if s == "1024x1024" || s == "1:1" {
        return "square 1:1 composition with equal margins on all four sides".into();
    }
    if s == "1536x1024" || s == "3:2" {
        return "landscape 3:2 composition".into();
    }
    if s == "1024x1536" || s == "2:3" {
        return "portrait 2:3 composition on a tall canvas".into();
    }
    if s == "16:9" || s == "1920x1080" || s == "1280x720" || s == "1792x1024" {
        return "widescreen 16:9 landscape composition".into();
    }
    if s == "9:16" || s == "1080x1920" || s == "720x1280" || s == "1024x1792" {
        return "vertical 9:16 portrait composition on a tall canvas".into();
    }
    if s == "4:3" || s == "1600x1200" {
        return "classic 4:3 landscape composition".into();
    }
    if s == "3:4" || s == "1200x1600" {
        return "vertical 3:4 portrait composition".into();
    }
    if s == "21:9" || s == "2560x1080" {
        return "ultra-wide cinematic 21:9 panoramic composition".into();
    }
    if let Some((w_str, h_str)) = s.split_once('x').or_else(|| s.split_once(':')) {
        if let (Ok(w), Ok(h)) = (w_str.trim().parse::<u32>(), h_str.trim().parse::<u32>()) {
            if w > 0 && h > 0 {
                let orient = if w > h {
                    "landscape"
                } else if h > w {
                    "portrait"
                } else {
                    "square"
                };
                return format!("{orient} {w}:{h} aspect ratio composition");
            }
        }
    }
    format!("{s} composition")
}

fn reference_mime(path: &str) -> Option<&'static str> {
    let ext = path.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        _ => None,
    }
}

fn safe_name(value: &str) -> String {
    let base = value.rsplit(['/', '\\']).next().unwrap_or("");
    let cleaned: String = base
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') { c } else { '-' })
        .collect();
    let trimmed = cleaned.trim_matches(|c| c == '.' || c == '-');
    if trimmed.is_empty() {
        String::new()
    } else {
        trimmed.chars().take(80).collect()
    }
}

fn stamp() -> String {
    chrono::Utc::now().format("%Y%m%d-%H%M%S").to_string()
}

pub fn definitions() -> Vec<ToolMetadata> {
    vec![
        ToolMetadata {
            name: "office_doc_create".into(),
            category: "office".into(),
            tier: ToolTier::Situated,
            read_only: false,
            description: "Create or convert DOCX/XLSX/PPTX documents using officecli if installed, with Markdown/HTML fallback inside workspace.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "format": { "type": "string", "enum": ["docx", "xlsx", "pptx"] },
                    "outputPath": { "type": "string" },
                    "title": { "type": "string" },
                    "content": { "type": "string" }
                },
                "required": ["format", "outputPath", "title"]
            }),
        },
        ToolMetadata {
            name: "file_convert".into(),
            category: "media".into(),
            tier: ToolTier::Rare,
            read_only: false,
            description: "Detect installed converters (ffmpeg, soffice, magick) and inspect conversion paths for documents, audio, video, and images.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "inputPath": { "type": "string" },
                    "targetFormat": { "type": "string" }
                },
                "required": ["inputPath", "targetFormat"]
            }),
        },
        ToolMetadata {
            name: "motion_render".into(),
            category: "media".into(),
            tier: ToolTier::Rare,
            read_only: false,
            description: "Validate and prepare an HTML/CSS/GSAP motion composition spec for HyperFrames/MP4 export.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "entryHtml": { "type": "string" },
                    "fps": { "type": "integer" },
                    "durationSec": { "type": "number" }
                },
                "required": ["entryHtml"]
            }),
        },
        ToolMetadata {
            name: "generate_image".into(),
            category: "media".into(),
            tier: ToolTier::Rare,
            read_only: false,
            description: "Generate a PICTURE from a detailed text prompt and save it into the workspace (.vcore/generated/ by default). Use when the user asks for an image, illustration, photo, logo, icon, mockup, poster or any visual - not for HTML/SVG (use file tools). Write the prompt like a visual brief: subject, style, composition, colours, lighting, background. Pass attached workspace images in `references` when the drawing must follow them. The result gives the exact saved path and a ready-made markdown image line - put that line in your reply so the picture appears in chat.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "prompt": { "type": "string", "description": "What to draw, as a detailed visual brief. English gives best results." },
                    "references": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Workspace paths of PNG/JPEG/WebP images to use as visual references (max 5). Omit when no reference helps."
                    },
                    "size": { "type": "string", "description": "Desired image size or aspect ratio - any WxH (e.g. '1920x1080', '1024x1024', '1536x1024', '1080x1920') or W:H ratio (e.g. '16:9', '9:16', '4:3', '21:9', '1:1'). Defaults to '1024x1024'." },
                    "aspect_ratio": { "type": "string", "description": "Optional aspect ratio shorthand (e.g. '16:9', '9:16', '4:3', '3:2', '21:9', '1:1')." },
                    "quality": { "type": "string", "enum": ["low", "medium", "high"], "description": "low = fast/cheap, medium (default), high = most detailed." },
                    "name": { "type": "string", "description": "Optional file name without folders, e.g. hero-banner." },
                    "outputPath": { "type": "string", "description": "Optional workspace-relative output path; defaults to .vcore/generated/<name>.<ext>." }
                },
                "required": ["prompt"]
            }),
        },
    ]
}

pub fn handles(name: &str) -> bool {
    matches!(
        name,
        "office_doc_create" | "file_convert" | "motion_render" | "generate_image"
    )
}

fn bin_exists(name: &str) -> bool {
    let Some(path) = std::env::var_os("PATH") else {
        return false;
    };
    std::env::split_paths(&path).any(|dir| {
        dir.join(name).exists() || dir.join(format!("{name}.exe")).exists()
    })
}

pub async fn execute(name: &str, args: Value, ctx: &ToolContext) -> Result<Value> {
    match name {
        "office_doc_create" => Ok(json!({
            "officecliInstalled": bin_exists("officecli"),
            "format": args.get("format").cloned().unwrap_or(json!("docx")),
            "outputPath": args.get("outputPath").cloned().unwrap_or(json!("document.docx")),
            "status": if bin_exists("officecli") { "ready" } else { "fallback-available" }
        })),
        "file_convert" => Ok(json!({
            "tools": {
                "ffmpeg": bin_exists("ffmpeg"),
                "soffice": bin_exists("soffice"),
                "magick": bin_exists("magick")
            },
            "inputPath": args.get("inputPath"),
            "targetFormat": args.get("targetFormat")
        })),
        "motion_render" => Ok(json!({
            "ffmpegInstalled": bin_exists("ffmpeg"),
            "entryHtml": args.get("entryHtml"),
            "fps": args.get("fps").and_then(|v| v.as_i64()).unwrap_or(30),
            "durationSec": args.get("durationSec").and_then(|v| v.as_f64()).unwrap_or(5.0)
        })),
        "generate_image" => execute_generate_image(args, ctx).await,
        _ => Ok(json!({ "error": "unknown media tool" })),
    }
}

async fn execute_generate_image(args: Value, ctx: &ToolContext) -> Result<Value> {
    let cfg = ctx.image_gen.clone().ok_or_else(|| {
        anyhow!(
            "Image generation is not enabled for this chat. In Settings -> AI Backends: tick 'Image Gen Tool' on the chat model, then choose an active OpenAI Codex backend (with 'Image Gen Tool' ticked) as the Image Generation Proxy."
        )
    })?;
    let prompt = args
        .get("prompt")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("generate_image requires a non-empty \"prompt\""))?;
    let aspect_raw = args.get("aspect_ratio").and_then(|v| v.as_str()).unwrap_or("").trim().to_ascii_lowercase();
    let size_raw = args.get("size").and_then(|v| v.as_str()).unwrap_or("").trim().to_ascii_lowercase();
    let requested_frame = if !aspect_raw.is_empty() {
        aspect_raw.as_str()
    } else if !size_raw.is_empty() {
        size_raw.as_str()
    } else {
        "1024x1024"
    };
    let size = if !size_raw.is_empty() && size_raw.contains('x') {
        size_raw.as_str()
    } else if requested_frame == "16:9" || requested_frame == "21:9" || requested_frame == "4:3" || requested_frame == "3:2" {
        "1536x1024"
    } else if requested_frame == "9:16" || requested_frame == "3:4" || requested_frame == "2:3" {
        "1024x1536"
    } else {
        "1024x1024"
    };
    let quality_raw = args.get("quality").and_then(|v| v.as_str()).unwrap_or("").trim().to_ascii_lowercase();
    let quality = if QUALITIES.contains(&quality_raw.as_str()) { quality_raw.as_str() } else { "medium" };

    let mut references: Vec<ImageReference> = Vec::new();
    let mut ref_paths: Vec<String> = Vec::new();
    let raw_refs: Vec<String> = match args.get("references") {
        Some(Value::Array(arr)) => arr
            .iter()
            .filter_map(|v| v.as_str().map(|s| s.trim().to_string()))
            .filter(|s| !s.is_empty())
            .collect(),
        Some(Value::String(one)) if !one.trim().is_empty() => vec![one.trim().to_string()],
        _ => Vec::new(),
    };
    let unique: Vec<String> = {
        let mut seen = std::collections::HashSet::new();
        raw_refs.into_iter().filter(|p| seen.insert(p.clone())).collect()
    };
    if unique.len() > MAX_REFERENCES {
        return Err(anyhow!(
            "generate_image takes at most {MAX_REFERENCES} reference images (got {}). Keep the ones that matter.",
            unique.len()
        ));
    }
    let mut total_bytes = 0usize;
    for raw in unique {
        let normalized = raw.replace('\\', "/");
        if normalized.starts_with('/')
            || normalized.matches(':').next().is_some()
            || normalized.split('/').any(|seg| seg == "..")
        {
            return Err(anyhow!(
                "Reference \"{raw}\" must be a workspace-relative path (no absolute paths, no \"..\")."
            ));
        }
        let Some(mime) = reference_mime(&normalized) else {
            return Err(anyhow!(
                "Reference \"{raw}\" is not a supported image: use PNG, JPEG or WebP."
            ));
        };
        let target = vcore_core::path_guard::resolve_tool_path(&ctx.workspace_root, &normalized)
            .map_err(|e| anyhow!("Reference \"{raw}\" was not found in the workspace: {e}"))?;
        let bytes = tokio::fs::read(&target)
            .await
            .map_err(|e| anyhow!("Reference \"{raw}\" could not be read: {e}"))?;
        if bytes.len() > MAX_REFERENCE_BYTES {
            return Err(anyhow!(
                "Reference \"{raw}\" is {:.1} MB - the limit is {:.0} MB per image.",
                bytes.len() as f64 / (1024.0 * 1024.0),
                MAX_REFERENCE_BYTES as f64 / (1024.0 * 1024.0)
            ));
        }
        total_bytes += bytes.len();
        if total_bytes > MAX_REFERENCES_TOTAL_BYTES {
            return Err(anyhow!(
                "The reference images add up to more than {:.0} MB. Send fewer or smaller images.",
                MAX_REFERENCES_TOTAL_BYTES as f64 / (1024.0 * 1024.0)
            ));
        }
        ref_paths.push(normalized);
        references.push(ImageReference { bytes, mime: mime.to_string() });
    }

    // Live card args (Cowork-web parity): every report re-sends prompt/size/
    // quality (+ name/references) together with a `progress` object, because
    // the UI replaces the tool row's args with the latest frame. Repeating the
    // caption keeps the card from blanking out after the first frame.
    let started_wall_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let mut progress_args = serde_json::Map::new();
    progress_args.insert("prompt".into(), json!(prompt));
    progress_args.insert("size".into(), json!(size));
    progress_args.insert("quality".into(), json!(quality));
    // Wall-clock start so a remounted card (thread switch, reload) resumes the
    // real elapsed time instead of restarting its percentage from zero.
    progress_args.insert("startedAt".into(), json!(started_wall_ms));
    if let Some(n) = args
        .get("name")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        progress_args.insert("name".into(), json!(n));
    }
    if !ref_paths.is_empty() {
        progress_args.insert("references".into(), json!(ref_paths));
    }
    let report = |progress: ImageGenProgress| {
        let Some(cb) = &ctx.on_progress else { return };
        let mut frame = progress_args.clone();
        frame.insert("progress".into(), progress.to_json());
        cb(Value::Object(frame));
    };
    // First frame goes out BEFORE the request: the backend answers nothing
    // for a few seconds, so the card would otherwise sit at 0%.
    report(ImageGenProgress {
        stage: "in_progress",
        percent: 5,
        preview: None,
        index: None,
    });

    let framed_prompt = format!(
        "{prompt}\n\nFraming: {}. The whole canvas must have exactly that aspect ratio - do not letterbox and do not add borders.",
        size_framing(requested_frame)
    );
    let started = std::time::Instant::now();
    let client = LlmClient::new();
    let image = client
        .generate_image(
            &cfg,
            &ImageGenRequest {
                prompt: framed_prompt,
                size: Some(size.to_string()),
                quality: Some(quality.to_string()),
                references,
            },
            Some(&|p: ImageGenProgress| report(p)),
        )
        .await?;
    let format = {
        let cleaned: String = image
            .format
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .collect::<String>()
            .to_ascii_lowercase();
        if cleaned.is_empty() { "png".into() } else { cleaned }
    };
    let requested_output = args
        .get("outputPath")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let rel_path = if let Some(out) = requested_output {
        let normalized = out.replace('\\', "/");
        if normalized.starts_with('/')
            || normalized.split('/').any(|seg| seg == ".." || seg == "")
            || normalized.matches(':').next().is_some()
        {
            return Err(anyhow!("outputPath must be a workspace-relative file path."));
        }
        if normalized.rsplit('/').next().unwrap_or("").contains('.') {
            normalized
        } else {
            format!("{normalized}.{format}")
        }
    } else {
        let requested_name = args.get("name").and_then(|v| v.as_str()).unwrap_or("").trim();
        let base = if requested_name.is_empty() {
            format!("image-{}", stamp())
        } else {
            let cleaned = safe_name(requested_name);
            if cleaned.is_empty() {
                format!("image-{}", stamp())
            } else {
                // Don't double the extension when the model already sent one.
                let suffix = format!(".{format}");
                if cleaned.to_ascii_lowercase().ends_with(&suffix) {
                    cleaned[..cleaned.len() - suffix.len()].to_string()
                } else {
                    cleaned
                }
            }
        };
        format!(".vcore/generated/{base}.{format}")
    };
    let target = vcore_core::path_guard::resolve_tool_path(&ctx.workspace_root, &rel_path)
        .map_err(|e| anyhow!("Invalid output path: {e}"))?;
    if let Some(parent) = target.parent() {
        tokio::fs::create_dir_all(parent).await?;
    }
    tokio::fs::write(&target, &image.bytes).await?;
    IMAGE_GEN_READY.store(true, Ordering::Relaxed);
    let elapsed = started.elapsed().as_secs_f64();
    let file_name = rel_path.rsplit('/').next().unwrap_or(&rel_path).to_string();
    let stem = file_name.rsplit_once('.').map(|(s, _)| s).unwrap_or(&file_name);
    let markdown = format!("![{stem}]({rel_path})");
    let drawn_size = image.size.clone().unwrap_or_else(|| size.to_string());
    Ok(json!({
        "ok": true,
        "path": rel_path,
        "markdown": markdown,
        "format": format,
        "size": drawn_size,
        "bytes": image.bytes.len(),
        "backend": cfg.name,
        "elapsedSec": (elapsed * 10.0).round() / 10.0,
        "referencesSent": ref_paths,
        "revisedPrompt": image.revised_prompt,
        "instruction": "Put the `markdown` line in your reply so the picture appears in chat, then describe what you drew in one or two sentences."
    }))
}
