use crate::{office_routes::resolve_default_user_id, AppError, AppState};
use axum::{
    extract::{DefaultBodyLimit, Path, State},
    routing::{get, post},
    Json, Router,
};
use serde_json::{json, Value};
use sqlx::Row;
use vcore_core::new_uuid_v7;
use vcore_llm::{ChatMessage, LlmClient, LlmEvent, LlmRequest, ToolDefinition};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/agent-visual/working-areas", get(list).post(create))
        .route(
            "/api/agent-visual/working-areas/:id",
            get(one).put(update).delete(remove),
        )
        .route("/api/agent-visual/design", post(design))
        .route(
            "/api/agent-visual/avatars/generate-palette",
            post(generate_palette),
        )
        .layer(DefaultBodyLimit::max(128 * 1024 * 1024))
}
async fn rows(s: &AppState, id: Option<&str>) -> Result<Vec<Value>, AppError> {
    let owner = resolve_default_user_id(s).await?;
    let mut result = vec![];
    for row in sqlx::query("SELECT a.*,((SELECT count(*) FROM cowork_rooms WHERE working_area_id=a.id)+(SELECT count(*) FROM studio_rooms sr WHERE EXISTS(SELECT 1 FROM json_each(sr.state,'$.areas') WHERE value=a.id))) used,COALESCE(NULLIF(u.display_name,''),u.username) owner_name FROM agent_working_areas a LEFT JOIN users u ON u.id=a.owner_id WHERE a.owner_id=? AND (? IS NULL OR a.id=?) ORDER BY a.is_default DESC,a.name COLLATE NOCASE").bind(&owner).bind(&id).bind(&id).fetch_all(s.db.pool()).await?{
 let id:String=row.get("id");
 let mut seats=vec![];
 for r in sqlx::query("SELECT * FROM agent_working_area_slots WHERE working_area_id=? AND room_id IS NULL ORDER BY slot_index").bind(&id).fetch_all(s.db.pool()).await?{
 seats.push(json!({"id":r.get::<String,_>("id"),"slotIndex":r.get::<i64,_>("slot_index"),"agentId":r.get::<Option<String>,_>("agent_id"),"assistantId":r.get::<Option<String>,_>("assistant_id"),"userId":r.get::<Option<String>,_>("user_id")}));
 }
 result.push(json!({"id":id,"code":row.get::<String,_>("code"),"name":row.get::<String,_>("name"),"capacity":row.get::<i64,_>("capacity"),"type":row.get::<String,_>("type"),"sceneJson":row.get::<String,_>("scene_json"),"isDefault":row.get::<bool,_>("is_default"),"usedByRooms":row.get::<i64,_>("used"),"ownerName":row.get::<Option<String>,_>("owner_name"),"slots":seats,"isOwner":true,"canManage":true}));
 }
    Ok(result)
}
async fn list(State(s): State<AppState>) -> Result<Json<Vec<Value>>, AppError> {
    Ok(Json(rows(&s, None).await?))
}
async fn one(State(s): State<AppState>, Path(id): Path<String>) -> Result<Json<Value>, AppError> {
    rows(&s, Some(&id))
        .await?
        .pop()
        .map(Json)
        .ok_or_else(|| AppError::not_found("Working area not found"))
}
async fn remove(
    State(s): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, AppError> {
    let owner = resolve_default_user_id(&s).await?;
    let n=sqlx::query("DELETE FROM agent_working_areas WHERE id=? AND owner_id=? AND NOT EXISTS(SELECT 1 FROM cowork_rooms WHERE working_area_id=?)").bind(&id).bind(owner).bind(&id).execute(s.db.pool()).await?.rows_affected();
    if n == 0 {
        return Err(AppError::bad_request(
            "Area unavailable or still used by a room.",
        ));
    }
    Ok(Json(json!({"ok":true})))
}
async fn create(State(s): State<AppState>, Json(v): Json<Value>) -> Result<Json<Value>, AppError> {
    save(s, None, v).await
}
async fn update(
    State(s): State<AppState>,
    Path(id): Path<String>,
    Json(v): Json<Value>,
) -> Result<Json<Value>, AppError> {
    save(s, Some(id), v).await
}

async fn save(s: AppState, id: Option<String>, v: Value) -> Result<Json<Value>, AppError> {
    let owner = resolve_default_user_id(&s).await?;
    let scene_str = v["sceneJson"]
        .as_str()
        .ok_or_else(|| AppError::bad_request("Missing scene"))?;
    let scene: Value =
        serde_json::from_str(scene_str).map_err(|_| AppError::bad_request("Invalid scene"))?;
    let code = v["code"].as_str().unwrap_or("").trim().to_uppercase();
    let name = v["name"].as_str().unwrap_or("").trim();
    let kind = v["type"].as_str().unwrap_or("PRIVATE");
    if code.is_empty() || name.is_empty() || !matches!(kind, "GENERAL" | "PRIVATE") {
        return Err(AppError::bad_request("Check the area code, name and type."));
    }
    let mut desks = vec![];
    for floor in
        std::iter::once(&scene).chain(scene["upperFloors"].as_array().into_iter().flatten())
    {
        let slots = floor["agentSlots"]
            .as_array()
            .ok_or_else(|| AppError::bad_request("Missing floor seats"))?;
        desks.extend(slots);
    }
    if desks.len() > 100 {
        return Err(AppError::bad_request(
            "The building supports up to 100 desks.",
        ));
    }
    let primary = v["isDefault"] == true;
    let mut tx = s.db.pool().begin().await?;
    let id = if let Some(id) = id {
        let exists: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM agent_working_areas WHERE id=? AND owner_id=?)",
        )
        .bind(&id)
        .bind(&owner)
        .fetch_one(&mut *tx)
        .await?;
        if !exists {
            return Err(AppError::not_found("Working area not found"));
        }
        id
    } else {
        new_uuid_v7()
    };
    if primary {
        sqlx::query("UPDATE agent_working_areas SET is_default=0 WHERE owner_id=?")
            .bind(&owner)
            .execute(&mut *tx)
            .await?;
    }
    sqlx::query("INSERT INTO agent_working_areas(id,owner_id,code,name,is_default,capacity,scene_json,type,created_at) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET code=excluded.code,name=excluded.name,is_default=excluded.is_default,capacity=excluded.capacity,scene_json=excluded.scene_json,type=excluded.type WHERE owner_id=excluded.owner_id")
 .bind(&id).bind(&owner).bind(&code).bind(name).bind(primary).bind(desks.len() as i64).bind(scene_str).bind(kind).bind(chrono::Utc::now().to_rfc3339()).execute(&mut *tx).await.map_err(|e|if e.as_database_error().is_some_and(|e|e.is_unique_violation()){AppError::bad_request("Area code already used.")}else{e.into()})?;
    sqlx::query("DELETE FROM agent_working_area_slots WHERE working_area_id=? AND room_id IS NULL")
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    for entry in v["slots"].as_array().into_iter().flatten() {
        let Some(index) = entry["slotIndex"].as_u64() else {
            continue;
        };
        let Some(seat) = desks.get(index as usize) else {
            continue;
        };
        sqlx::query("INSERT INTO agent_working_area_slots(id,working_area_id,slot_index,agent_id,assistant_id,user_id,x,y) VALUES(?,?,?,?,?,?,?,?)")
 .bind(new_uuid_v7()).bind(&id).bind(index as i64).bind(entry["agentId"].as_str()).bind(entry["assistantId"].as_str()).bind(entry["userId"].as_str()).bind(seat["deskX"].as_i64().unwrap_or(0)).bind(seat["deskY"].as_i64().unwrap_or(0)).execute(&mut *tx).await?;
    }
    if kind=="GENERAL" {
        sqlx::query("UPDATE studio_rooms SET state=json_remove(state,'$.capacity'),revision=revision+1 WHERE kind='GENERAL' AND COALESCE(json_array_length(state,'$.areas'),0)=0")
            .execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(Json(json!({"id":id,"code":code,"name":name})))
}

#[derive(serde::Deserialize)]
struct DesignRequest {
    provider: Option<String>,
    system: String,
    messages: Vec<ChatMessage>,
    tools: Vec<ToolDefinition>,
}

async fn design(
    State(s): State<AppState>,
    Json(data): Json<DesignRequest>,
) -> Result<Json<Value>, AppError> {
    let p = crate::ai_backend::resolve_run_backends(&s, data.provider.as_deref())
        .await?
        .primary;
    if data.tools.iter().any(|t| !t.name.starts_with("area_")) {
        return Err(AppError::bad_request("Only design tools are supported."));
    }
    let request = LlmRequest {
        provider_type: p.provider_type,
        api_type: p.api_type,
        base_url: p.base_url,
        use_full_url: p.use_full_url,
        api_key: p.api_key,
        model_id: p.model_id,
        system_prompt: data.system,
        messages: data.messages,
        tools: data.tools,
        thinking_level: p.thinking_level,
        thinking_profile: p.thinking_profile,
        max_tokens: p.max_tokens.or(Some(8192)),
        temperature: p.temperature,
        top_p: p.top_p,
        seed: p.seed,
        timeout_ms: p.timeout_ms,
        custom_headers: p.custom_headers,
        prompt_cache_key: None,
    };
    let (tx, mut rx) = tokio::sync::mpsc::channel(128);
    let client = LlmClient::new();
    let read = async {
        let mut text = String::new();
        let mut calls: Vec<(String, String, String)> = vec![];
        while let Some(ev) = rx.recv().await {
            match ev {
                LlmEvent::TextDelta { delta } => text.push_str(&delta),
                LlmEvent::ToolCallStart { id, name } => calls.push((id, name, String::new())),
                LlmEvent::ToolCallDelta {
                    id,
                    arguments_delta,
                } => {
                    if let Some(c) = calls.iter_mut().find(|c| c.0 == id) {
                        c.2.push_str(&arguments_delta)
                    }
                }
                LlmEvent::Error { message } => return Err(AppError::bad_request(message)),
                _ => (),
            }
        }
        let mut parsed = vec![];
        for (id, name, raw) in calls {
            let args = if raw.trim().is_empty() {
                json!({})
            } else {
                serde_json::from_str::<Value>(&raw).map_err(|_| {
                    AppError::bad_request("Incomplete design instructions. Try a smaller change.")
                })?
            };
            parsed.push(json!({"id":id,"name":name,"arguments":args}));
        }
        Ok(Json(json!({"content":text,"toolCalls":parsed})))
    };
    let (sent, result) = tokio::join!(client.stream(request, tx), read);
    sent.map_err(|e| AppError::bad_request(e.to_string()))?;
    result
}

// ── Avatar palette generation (DPCORE Cowork web `generateAvatarPalette`) ────
//
// The "Describe it, let AI fill the style" panel posts a prompt (and optionally
// one reference image) and gets back a validated AvatarPalette JSON object.

/// Kept byte-compatible with DPCORE web `AVATAR_AI_SYSTEM_PROMPT`.
const AVATAR_AI_SYSTEM_PROMPT: &str = r##"You are a pixel art character designer for a retro RPG game.
You will receive a character description and must return ONLY a valid JSON object with these exact keys:
{
  "gender": "male|female",
  "build": "slim|normal|broad",
  "hairStyle": "short|medium|long|very_long|buzz|ponytail|twin_tails|bald|mohawk|afro|buns|bob|undercut",
  "outfitTop": "shirt|polo|sweater|jacket|suit|utility_vest|hoodie|tank_top|trench_coat|lab_coat|apron",
  "pants": "slim|cargo|suit|shorts|skirt",
  "boots": "sneakers|boots|heavy_boots|heels|dress_shoes|sandals|barefoot",
  "belt": "belt|none",
  "hairAccessory": "none|ribbon|headband",
  "faceAccessory": "none|glasses|sunglasses|eyepatch|monocle|goggles",
  "headwear": "none|cap|beanie|hard_hat|cowboy_hat|party_hat|headphones|bandana",
  "facialHair": "none|mustache|beard|goatee",
  "gloves": "none|gloves",
  "scarf": "none|scarf",
  "badge": "none|badge",
  "hairAccColor": "#hexcolor",
  "faceAccColor": "#hexcolor",
  "eyeColor": "#hexcolor",
  "eyeHighlightColor": "#hexcolor",
  "skin": "#hexcolor",
  "hair": "#hexcolor",
  "outfit": "#hexcolor",
  "outline": "#hexcolor",
  "bg": "transparent",
  "shadow": "#hexcolor",
  "highlight": "#hexcolor",
  "accent": "#hexcolor",
  "pantsColor": "#hexcolor",
  "bootsColor": "#hexcolor",
  "buckleColor": "#hexcolor",
  "headwearColor": "#hexcolor",
  "scarfColor": "#hexcolor",
  "gloveColor": "#hexcolor"
}

Rules:
- gender: male or female - infer from description or default to male
- build: body shape - slim=thin, normal=average, broad=muscular/stocky
- hairStyle: short=close-cropped, medium=average, long=long hair, very_long=floor-length hair past the shoulders, buzz=buzz cut, ponytail=tied back ponytail, twin_tails=two side tails, bald=no hair, mohawk=center strip, afro=big round, buns=two top buns, bob=chin-length, undercut=shaved sides
- outfitTop: shirt=plain shirt, jacket=structured jacket, suit=formal business suit (dress shirt + tie + lapels; use for office/executive/business characters), utility_vest=tactical vest, hoodie=casual hoodie, tank_top=sleeveless top, trench_coat=long double-breasted coat
- pants: slim=slim trousers, cargo=cargo with pockets, suit=formal pressed dress trousers (pair with outfitTop "suit"), shorts=knee-length, skirt=A-line skirt (use for female characters when appropriate)
- boots: sneakers=casual, boots=ankle boots, heavy_boots=combat boots, heels=heeled shoes/boots
- belt: belt=waist belt with buckle, none=no belt (outfit continues)
- hairAccessory: none=no accessory, ribbon=bow/ribbon in hair, headband=headband across forehead
- faceAccessory: none=no accessory, glasses=wireframe glasses, sunglasses=dark tinted sunglasses, eyepatch=patch over one eye, monocle=single lens with chain, goggles=chunky goggles pushed up on the forehead
- headwear: none=no hat, cap=baseball cap, beanie=knit beanie, hard_hat=construction helmet, cowboy_hat=wide-brim cowboy hat, party_hat=pointed party hat, headphones=over-ear headphones, bandana=tied cloth band
- facialHair: none, mustache, beard=full beard, goatee=chin+lip hair
- gloves: none or gloves (recolor both hands)
- scarf: none or scarf (wrapped at the neck)
- badge: none or badge (small lanyard/badge on the chest)
- hairAccColor: color for hair accessories (ribbon bow, headband) - use bright/fun colors
- faceAccColor: color for glasses/sunglasses frames - use dark neutrals (#2c2c2c) for glasses, very dark (#1a1a1a) for sunglasses
- skin: human skin tone matching the description
- hair: hair color matching the description
- eyeColor: iris color matching the description; use a natural brown when unspecified
- eyeHighlightColor: small eye catchlight color, normally white or a very pale tint
- outfit: main shirt/jacket color
- outline: always a very dark color (#1a1a2e or similar)
- bg: always the string "transparent"
- shadow: darker shade of skin for shading
- highlight: lighter shade of skin for highlights
- accent: contrasting color for details (pocket flaps, vest pouches, cuffs)
- pantsColor: pants/trousers/skirt color
- bootsColor: boot/shoe color (often dark leather or matching outfit)
- buckleColor: belt buckle color (gold/silver/metal look works well) - separate from accent so the belt can stand out on its own
- Use saturated retro game colors, NOT pastel or washed out
- Output ONLY the JSON object, no explanation, no markdown, no extra text."##;

const AVATAR_REFERENCE_NOTE: &str = "\n\n- A REFERENCE IMAGE is attached: treat it as the primary visual source. Match its skin tone, eye colors, hair style/color, clothing type/colors, headwear, and accessories as closely as the palette allows; the text description above refines or overrides details. If the image shows no person (object, logo, scene), translate its dominant colors and mood into outfit/accent/pants/boots colors instead of inventing unrelated ones.";

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct GeneratePaletteReq {
    backend_id: Option<String>,
    prompt: Option<String>,
    reference_image: Option<String>,
}

fn hex6(value: &str) -> bool {
    value.len() == 7
        && value.starts_with('#')
        && value[1..].chars().all(|c| c.is_ascii_hexdigit())
}

/// Normalize the model's JSON into a complete, valid palette (same validation
/// + defaults as the web service, so both apps accept exactly the same output).
fn normalize_ai_palette(raw: &str) -> Option<Value> {
    let start = raw.find('{')?;
    let end = raw.rfind('}')?;
    if end <= start {
        return None;
    }
    let mut map: serde_json::Map<String, Value> =
        serde_json::from_str(&raw[start..=end]).ok()?;
    // Every key the renderer reads as a string must be a string; anything else
    // would poison the palette for every frame.
    for (_, v) in map.iter_mut() {
        if !v.is_string() {
            *v = Value::String(String::new());
        }
    }
    let get = |m: &serde_json::Map<String, Value>, k: &str| -> String {
        m.get(k).and_then(|v| v.as_str()).unwrap_or("").to_string()
    };
    let set = |m: &mut serde_json::Map<String, Value>, k: &str, v: &str| {
        m.insert(k.to_string(), Value::String(v.to_string()));
    };
    for k in [
        "skin",
        "hair",
        "outfit",
        "outline",
        "shadow",
        "highlight",
        "accent",
        "pantsColor",
        "bootsColor",
    ] {
        if get(&map, k).is_empty() {
            set(&mut map, k, "#888888");
        }
    }
    set(&mut map, "bg", "transparent");
    for k in ["eyeColor", "eyeHighlightColor"] {
        if !hex6(&get(&map, k)) {
            map.remove(k);
        }
    }
    if get(&map, "eyeColor").is_empty() {
        set(&mut map, "eyeColor", "#30201b");
    }
    if get(&map, "eyeHighlightColor").is_empty() {
        set(&mut map, "eyeHighlightColor", "#faf9fc");
    }
    let enums: [(&str, &[&str], &str); 14] = [
        ("gender", &["male", "female"], "male"),
        ("build", &["slim", "normal", "broad"], "normal"),
        (
            "hairStyle",
            &[
                "short", "medium", "long", "very_long", "buzz", "ponytail", "twin_tails", "bald",
                "mohawk", "afro", "buns", "bob", "undercut",
            ],
            "medium",
        ),
        (
            "outfitTop",
            &[
                "shirt", "polo", "sweater", "jacket", "suit", "utility_vest", "hoodie", "tank_top",
                "trench_coat", "lab_coat", "apron",
            ],
            "jacket",
        ),
        ("pants", &["slim", "cargo", "suit", "shorts", "skirt"], "slim"),
        (
            "boots",
            &["sneakers", "boots", "heavy_boots", "heels", "dress_shoes", "sandals", "barefoot"],
            "boots",
        ),
        ("belt", &["none", "belt"], "belt"),
        ("hairAccessory", &["none", "ribbon", "headband"], "none"),
        (
            "faceAccessory",
            &["none", "glasses", "sunglasses", "eyepatch", "monocle", "goggles"],
            "none",
        ),
        (
            "headwear",
            &[
                "none", "cap", "beanie", "hard_hat", "cowboy_hat", "party_hat", "headphones",
                "bandana",
            ],
            "none",
        ),
        ("facialHair", &["none", "mustache", "beard", "goatee"], "none"),
        ("gloves", &["none", "gloves"], "none"),
        ("scarf", &["none", "scarf"], "none"),
        ("badge", &["none", "badge"], "none"),
    ];
    for (key, allowed, default) in enums {
        if !allowed.contains(&get(&map, key).as_str()) {
            set(&mut map, key, default);
        }
    }
    if get(&map, "hairAccColor").is_empty() {
        set(&mut map, "hairAccColor", "#ff6b9d");
    }
    if get(&map, "faceAccColor").is_empty() {
        set(&mut map, "faceAccColor", "#2c2c2c");
    }
    for k in [
        "shirtColor",
        "tieColor",
        "buckleColor",
        "headwearColor",
        "scarfColor",
        "gloveColor",
    ] {
        if !get(&map, k).is_empty() && !hex6(&get(&map, k)) {
            map.remove(k);
        }
    }
    Some(Value::Object(map))
}

async fn generate_palette(
    State(s): State<AppState>,
    Json(data): Json<GeneratePaletteReq>,
) -> Result<Json<Value>, AppError> {
    let backend_id = data
        .backend_id
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .ok_or_else(|| AppError::bad_request("AI backend is required."))?;
    let prompt = data.prompt.as_deref().map(str::trim).unwrap_or("");
    if prompt.is_empty() {
        return Err(AppError::bad_request("Prompt is required."));
    }
    if prompt.chars().count() > 2000 {
        return Err(AppError::bad_request(
            "Prompt is too long (max 2000 characters).",
        ));
    }
    let exists: Option<String> = sqlx::query_scalar("SELECT name FROM ai_backend_configs WHERE id = ?")
        .bind(backend_id)
        .fetch_optional(s.db.pool())
        .await?;
    if exists.is_none() {
        return Err(AppError::bad_request(format!(
            "AI backend {backend_id} not found"
        )));
    }
    let resolved = crate::ai_backend::resolve_run_backends(&s, Some(backend_id)).await?;
    let primary = resolved.primary;
    let media = resolved.media;

    // Optional reference image (one data URL). Fail fast when the backend can
    // neither see natively nor through a vision proxy - silently dropping the
    // image would make the AI "ignore" the reference.
    let mut ref_url: Option<String> = None;
    if let Some(raw) = data
        .reference_image
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
    {
        let invalid = || AppError::bad_request("Reference image must be a valid image data URL.");
        let rest = raw.strip_prefix("data:image/").ok_or_else(invalid)?;
        let (mime_tail, b64) = rest.split_once(";base64,").ok_or_else(invalid)?;
        if mime_tail.is_empty()
            || !mime_tail
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '+' | '-'))
        {
            return Err(invalid());
        }
        use base64::Engine as _;
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(b64)
            .map_err(|_| invalid())?;
        if bytes.len() > 8 * 1024 * 1024 {
            return Err(AppError::bad_request(
                "Reference image is too large (max 8 MB).",
            ));
        }
        if !media.caps.vision {
            return Err(AppError::bad_request(format!(
                "Backend \"{}\" does not support vision. Pick a vision-capable backend or configure a vision proxy for it to use a reference image.",
                primary.name
            )));
        }
        ref_url = Some(raw.to_string());
    }

    let mut instruction = AVATAR_AI_SYSTEM_PROMPT.to_string();
    if ref_url.is_some() {
        instruction.push_str(AVATAR_REFERENCE_NOTE);
    }
    let mut content = format!("Character description: {prompt}");
    if let Some(url) = &ref_url {
        content.push_str(&format!("\n\n![reference]({url})"));
    }
    let mut messages = vec![ChatMessage::user(content)];
    let client = LlmClient::new();
    if ref_url.is_some() && media.vision_proxy.is_some() {
        let mut cache = vcore_agent::media_proxy::MediaCache::default();
        let root = s.config.read().await.data_dir.clone();
        messages = vcore_agent::media_proxy::prepare_messages(
            &messages,
            &media,
            &root,
            &mut cache,
            &client,
            "avatar-palette",
        )
        .await;
    }
    let request = LlmRequest {
        provider_type: primary.provider_type,
        api_type: primary.api_type,
        base_url: primary.base_url,
        use_full_url: primary.use_full_url,
        api_key: primary.api_key,
        model_id: primary.model_id,
        system_prompt: instruction,
        messages,
        tools: vec![],
        thinking_level: primary.thinking_level,
        thinking_profile: primary.thinking_profile,
        max_tokens: primary.max_tokens.or(Some(2048)),
        temperature: primary.temperature,
        top_p: primary.top_p,
        seed: primary.seed,
        timeout_ms: primary.timeout_ms,
        custom_headers: primary.custom_headers,
        prompt_cache_key: None,
    };
    let raw = client
        .complete_text(request)
        .await
        .map_err(|e| AppError::bad_request(format!("AI call failed: {e}")))?;
    // Never echo raw model output back - only a parsed, validated palette.
    normalize_ai_palette(&raw)
        .map(Json)
        .ok_or_else(|| AppError::bad_request("AI did not return a valid JSON palette."))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ai_palette_is_validated_and_filled_with_defaults() {
        let raw = "Here you go:\n{\"skin\":\"#f5c5a3\",\"outfitTop\":\"suit\",\"eyeColor\":\"nope\",\"pants\":\"skirt\",\"gender\":\"female\",\"hairStyle\":42,\"buckleColor\":\"#abc\",\"tieColor\":\"#123456\"}";
        let p = normalize_ai_palette(raw).expect("palette");
        assert_eq!(p["skin"], "#f5c5a3");
        assert_eq!(p["outfit"], "#888888");
        assert_eq!(p["pants"], "skirt");
        assert_eq!(p["gender"], "female");
        assert_eq!(p["hairStyle"], "medium");
        assert_eq!(p["eyeColor"], "#30201b");
        assert_eq!(p["eyeHighlightColor"], "#faf9fc");
        assert_eq!(p["bg"], "transparent");
        assert_eq!(p["tieColor"], "#123456");
        assert!(p.get("buckleColor").is_none());
        assert!(normalize_ai_palette("not json at all").is_none());
        assert!(normalize_ai_palette("{\"skin\": 1}").is_some());
    }

    #[tokio::test]
    async fn saves_stacked_areas_and_replaces_assignments_atomically() {
        let tmp = tempfile::tempdir().unwrap();
        let mut cfg = vcore_core::AppConfig::from_env();
        cfg.data_dir = tmp.path().to_owned();
        let s = AppState::new(vcore_db::DbPool::open_in_memory().await.unwrap(), cfg);
        let mut input = json!({"code":"studio","type":"PRIVATE","name":"Studio","capacity":42,"sceneJson":json!({"agentSlots":[{"deskX":4,"deskY":5}],"upperFloors":[{"agentSlots":[{"deskX":2,"deskY":3}]}]}).to_string(),"slots":[{"slotIndex":1,"assistantId":"a"}]});
        let saved = save(s.clone(), None, input.clone()).await.unwrap().0;
        let id = saved["id"].as_str().unwrap();
        let row = rows(&s, Some(id)).await.unwrap().remove(0);
        assert_eq!(row["capacity"], 2);
        assert_eq!(row["code"], "STUDIO");
        assert_eq!(row["slots"][0]["assistantId"], "a");
        assert!(save(s.clone(), None, input.clone()).await.is_err());
        input["name"] = json!("Changed");
        input["slots"] = json!([{"slotIndex":1,"userId":"not-a-local-user"}]);
        assert!(save(s.clone(), Some(id.into()), input.clone())
            .await
            .is_err());
        assert_eq!(rows(&s, Some(id)).await.unwrap()[0]["name"], "Studio");
        input["slots"] = json!([]);
        let _ = save(s.clone(), Some(id.into()), input).await.unwrap();
        assert_eq!(rows(&s, Some(id)).await.unwrap()[0]["slots"], json!([]));
        let _ = remove(State(s.clone()), Path(id.into())).await.unwrap();
        assert!(rows(&s, None).await.unwrap().is_empty());
    }
}
