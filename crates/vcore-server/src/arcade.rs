//! Host-only disk access. Room members see a projection of the index, never a
//! path, an arbitrary file reader or an emulator payload.
use anyhow::{ensure, Context, Result};
use axum::{body::Body, http::HeaderMap, response::Response};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{Read, Seek, SeekFrom},
    path::{Component, Path, PathBuf},
    sync::Arc,
};
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use vcore_core::{new_uuid_v7, AppMode};
use crate::AppState;

#[derive(Clone, Serialize, Default)]
pub struct ScanProgress {
    pub running: bool,
    pub phase: String,
    #[serde(rename = "currentSystem")]
    pub current_system: String,
    #[serde(rename = "currentKey")]
    pub current_key: String,
    #[serde(rename = "systemsDone")]
    pub systems_done: usize,
    #[serde(rename = "systemsTotal")]
    pub systems_total: usize,
    #[serde(rename = "gamesFound")]
    pub games_found: usize,
    pub percent: u8,
    pub error: Option<String>,
    pub version: String,
}

#[derive(Clone, Default)]
pub(crate) struct Library {
    index: Arc<tokio::sync::Mutex<Option<Arc<Index>>>>,
    progress: Arc<std::sync::Mutex<ScanProgress>>,
}

const MAX_ROM: u64 = 256 * 1024 * 1024;
const MAX_STATE: usize = 32 * 1024 * 1024;
const MAX_THUMB_LEN: usize = 80 * 1024;
const CHUNK: u64 = 1024 * 1024;
const MAX_VIDEO_PROXY: u64 = 32 * 1024 * 1024;

#[derive(Serialize, Deserialize)]
struct System {
    key: String,
    label: String,
    core: String,
    bios: Vec<String>,
    optional: bool,
    extensions: Vec<String>,
    ports: u8,
}
#[derive(Clone, Serialize, Deserialize, PartialEq)]
struct Roots {
    roms: PathBuf,
    bios: PathBuf,
}
#[derive(Clone, Serialize, Deserialize)]
struct Item {
    file: PathBuf,
    image: Option<PathBuf>,
    thumb: Option<PathBuf>,
    marquee: Option<PathBuf>,
    video: Option<PathBuf>,
    manual: Option<PathBuf>,
    system: String,
    title: String,
    size: u64,
}
#[derive(Serialize, Deserialize)]
pub(crate) struct Index {
    roots: Roots,
    scope: String,
    version: String,
    #[serde(default)]
    scanned_at: i64,
    systems: Vec<Value>,
    games: Vec<Value>,
    files: HashMap<String, Item>,
    bios: HashMap<String, Vec<PathBuf>>,
    warnings: Vec<String>,
}
fn cache_path(data_dir: &Path, scope: &str) -> PathBuf {
    data_dir.join(format!("arcade-cache-{scope}.json"))
}
fn load_disk_cache(data_dir: &Path, scope: &str, expected_roots: &Roots) -> Option<Index> {
    let path = cache_path(data_dir, scope);
    let raw = fs::read(path).ok()?;
    let idx: Index = serde_json::from_slice(&raw).ok()?;
    if idx.scope == scope && idx.roots == *expected_roots {
        Some(idx)
    } else {
        None
    }
}
fn save_disk_cache(data_dir: &Path, scope: &str, idx: &Index) {
    let path = cache_path(data_dir, scope);
    let tmp = path.with_extension("json.tmp");
    if let Ok(bytes) = serde_json::to_vec(idx) {
        if fs::write(&tmp, bytes).is_ok() {
            let _ = fs::rename(&tmp, &path);
        }
    }
}
fn text<'a>(a: &'a Value, k: &str) -> &'a str {
    a[k].as_str().unwrap_or("")
}

/// Normalize a relative media path safely (POSIX-style, matching Cowork web `path.posix.normalize`).
/// Converts `\` to `/`, strips `./`, collapses `//`, resolves internal `a/../b`, rejects
/// absolute paths, drive letters, and escaping `..`.
fn normalize_rel(raw: &str) -> Option<PathBuf> {
    let cleaned = raw.trim().replace('\\', "/");
    let cleaned = cleaned.strip_prefix("./").unwrap_or(&cleaned);
    if cleaned.is_empty() || cleaned.starts_with('/') || cleaned.contains(':') {
        return None;
    }
    let mut parts: Vec<&str> = Vec::new();
    for seg in cleaned.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." {
            parts.pop()?;
            continue;
        }
        parts.push(seg);
    }
    if parts.is_empty() {
        return None;
    }
    let mut out = PathBuf::new();
    for p in parts {
        out.push(p);
    }
    Some(out)
}

fn simple(path: &Path) -> bool {
    !path.as_os_str().is_empty()
        && path.components().all(|v| matches!(v, Component::Normal(_)))
        && !path.to_string_lossy().contains(':')
}

fn is_under(base: &Path, target: &Path) -> bool {
    #[cfg(windows)]
    {
        let mut b = base.to_string_lossy().to_lowercase();
        let t = target.to_string_lossy().to_lowercase();
        if !b.ends_with('\\') && !b.ends_with('/') {
            b.push('\\');
        }
        t.starts_with(&b)
    }
    #[cfg(not(windows))]
    {
        target.starts_with(base)
    }
}

fn strip_root(root: &Path, path: &Path) -> Option<PathBuf> {
    if let Ok(rel) = path.strip_prefix(root) {
        return Some(rel.to_path_buf());
    }
    let rc = root.canonicalize().ok()?;
    let pc = path.canonicalize().ok()?;
    if let Ok(rel) = pc.strip_prefix(&rc) {
        return Some(rel.to_path_buf());
    }
    // Windows case-insensitive fallback
    #[cfg(windows)]
    {
        let mut rs = rc.to_string_lossy().replace('/', "\\");
        let ps = pc.to_string_lossy().replace('/', "\\");
        if !rs.ends_with('\\') {
            rs.push('\\');
        }
        if ps.len() > rs.len() && ps[..rs.len()].eq_ignore_ascii_case(&rs) {
            return Some(PathBuf::from(&ps[rs.len()..]));
        }
    }
    None
}

fn inside(root: &Path, relative: &Path) -> Option<PathBuf> {
    if !simple(relative) {
        return None;
    }
    let base = root.canonicalize().ok()?;
    let target = root.join(relative).canonicalize().ok()?;
    (is_under(&base, &target) && target.is_file()).then_some(target)
}

fn linked(entry: &fs::DirEntry) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        entry
            .metadata()
            .map_or(true, |m| m.file_attributes() & 0x400 != 0)
    }
    #[cfg(not(windows))]
    {
        entry.file_type().map_or(true, |t| t.is_symlink())
    }
}

fn walk(dir: &Path, depth: usize, files: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for e in entries.flatten() {
        if files.len() >= 50000 {
            break;
        }
        let name = e.file_name().to_string_lossy().to_lowercase();
        if name.starts_with('.') || linked(&e) {
            continue;
        }
        let Ok(t) = e.file_type() else { continue };
        if t.is_file() {
            files.push(e.path());
        } else if t.is_dir()
            && depth > 0
            && !matches!(
                name.as_str(),
                "images" | "media" | "videos" | "saves" | "manuals" | "covers" | "-extras"
            )
        {
            walk(&e.path(), depth - 1, files);
        }
    }
}

#[derive(Default, Debug, Clone)]
struct Meta {
    name: String,
    path: String,
    desc: String,
    image: String,
    thumb: String,
    marquee: String,
    video: String,
    manual: String,
    genre: String,
    players: String,
    releasedate: String,
    developer: String,
    publisher: String,
    rating: String,
    region: String,
    cheevos_id: String,
}

fn players_range(raw: &str) -> (Option<u32>, Option<u32>) {
    let mut nums: Vec<u32> = Vec::new();
    let mut cur = String::new();
    for ch in raw.chars() {
        if ch.is_ascii_digit() {
            cur.push(ch);
        } else if !cur.is_empty() {
            if let Ok(n) = cur.parse::<u32>() {
                if n > 0 {
                    nums.push(n);
                }
            }
            cur.clear();
        }
    }
    if !cur.is_empty() {
        if let Ok(n) = cur.parse::<u32>() {
            if n > 0 {
                nums.push(n);
            }
        }
    }
    if nums.is_empty() {
        (None, None)
    } else {
        (nums.iter().copied().min(), nums.iter().copied().max())
    }
}

fn year_from(raw: &str) -> Option<u32> {
    let digits: String = raw.trim().chars().take(4).collect();
    if digits.len() == 4 && digits.bytes().all(|b| b.is_ascii_digit()) {
        let y = digits.parse::<u32>().ok()?;
        (1950..=2100).contains(&y).then_some(y)
    } else {
        None
    }
}

fn rating_from(raw: &str) -> Option<f64> {
    let trimmed = raw.trim().trim_end_matches('%');
    let mut buf = String::new();
    for ch in trimmed.chars() {
        if ch.is_ascii_digit() || ch == '.' {
            buf.push(ch);
        } else if !buf.is_empty() {
            break;
        }
    }
    let val = buf.parse::<f64>().ok()?;
    if !val.is_finite() || val <= 0.0 {
        return None;
    }
    let scaled = if val > 1.0 {
        if val > 10.0 {
            val / 100.0
        } else {
            val / 10.0
        }
    } else {
        val
    };
    Some(scaled.min(1.0))
}

fn clean_title(base: &str) -> String {
    let mut out = String::with_capacity(base.len());
    let mut paren = 0usize;
    let mut bracket = 0usize;
    for ch in base.chars() {
        match ch {
            '(' => paren += 1,
            ')' if paren > 0 => paren -= 1,
            '[' => bracket += 1,
            ']' if bracket > 0 => bracket -= 1,
            _ if paren == 0 && bracket == 0 => out.push(ch),
            _ => {}
        }
    }
    let cleaned: String = out.split_whitespace().collect::<Vec<_>>().join(" ");
    if cleaned.is_empty() {
        base.to_string()
    } else {
        cleaned
    }
}

fn parse_gamelist_xml(xml: &str) -> HashMap<String, Meta> {
    use quick_xml::{events::Event, Reader};
    let mut out: HashMap<String, Meta> = HashMap::new();
    let trimmed = xml.strip_prefix('\u{feff}').unwrap_or(xml);
    let mut reader = Reader::from_str(trimmed);
    let mut game = Meta::default();
    let mut in_game = false;
    let mut key: Vec<u8> = Vec::new();
    loop {
        match reader.read_event() {
            Ok(Event::Start(tag)) => {
                let name = tag.name().as_ref().to_ascii_lowercase().into_bytes();
                if name == b"game" {
                    game = Meta::default();
                    in_game = true;
                    key.clear();
                } else if in_game {
                    key = name;
                }
            }
            Ok(Event::Empty(_)) => {
                // Self-closing tag (e.g. `<playcount />`) - do not alter `key`.
            }
            Ok(Event::End(tag)) => {
                let end = tag.name().as_ref().to_ascii_lowercase();
                if end == "game" {
                    if in_game && !game.path.is_empty() {
                        if let Some(norm) = normalize_rel(&game.path) {
                            let rel = norm.to_string_lossy().replace('\\', "/").to_lowercase();
                            out.insert(rel, std::mem::take(&mut game));
                        }
                    }
                    in_game = false;
                    key.clear();
                } else {
                    key.clear();
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            Ok(event) => {
                if !in_game || key.is_empty() {
                    continue;
                }
                let data = match event {
                    Event::Text(t) => t.as_ref().to_owned(),
                    Event::CData(t) => t.as_ref().to_owned(),
                    Event::GeneralRef(t) => {
                        quick_xml::escape::unescape(&format!("&{};", t.as_ref()))
                            .unwrap_or_default()
                            .into_owned()
                    }
                    _ => continue,
                };
                let (field, cap) = match key.as_slice() {
                    b"path" => (&mut game.path, 512),
                    b"name" => (&mut game.name, 256),
                    b"desc" => (&mut game.desc, 4096),
                    b"image" => (&mut game.image, 512),
                    b"thumbnail" | b"boxart" => (&mut game.thumb, 512),
                    b"marquee" | b"wheel" => (&mut game.marquee, 512),
                    b"video" => (&mut game.video, 512),
                    b"manual" => (&mut game.manual, 512),
                    b"genre" => (&mut game.genre, 120),
                    b"players" => (&mut game.players, 32),
                    b"releasedate" => (&mut game.releasedate, 32),
                    b"developer" => (&mut game.developer, 160),
                    b"publisher" => (&mut game.publisher, 160),
                    b"rating" => (&mut game.rating, 24),
                    b"region" => (&mut game.region, 24),
                    b"cheevosid" => (&mut game.cheevos_id, 24),
                    _ => continue,
                };
                if field.len() < cap {
                    field.extend(data.chars().take(cap - field.len()));
                }
            }
        }
    }
    out
}

fn gamelist(dir: &Path) -> HashMap<String, Meta> {
    let Some(path) = inside(dir, Path::new("gamelist.xml")) else {
        return HashMap::new();
    };
    if fs::metadata(&path).map_or(true, |v| v.len() > 32 * 1024 * 1024) {
        return HashMap::new();
    }
    let Ok(bytes) = fs::read(&path) else {
        return HashMap::new();
    };
    let xml = String::from_utf8_lossy(&bytes);
    parse_gamelist_xml(&xml)
}

fn ext(path: &Path) -> String {
    path.extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_lowercase()
}

fn resolve_media(dir: &Path, candidates: &[String], allowed_exts: &[&str]) -> Option<PathBuf> {
    for raw in candidates {
        let Some(rel) = normalize_rel(raw) else {
            continue;
        };
        if !allowed_exts.contains(&ext(&rel).as_str()) {
            continue;
        }
        let full = dir.join(&rel);
        if full.is_file() {
            return Some(full);
        }
    }
    None
}

fn image_candidates(explicit: &[&str], bases: &[String], prefer_thumb: bool) -> Vec<String> {
    let mut out: Vec<String> = explicit.iter().map(|s| (*s).to_string()).collect();
    let order = if prefer_thumb {
        ["-thumb", "-image", ""]
    } else {
        ["-image", "-thumb", ""]
    };
    for b in bases {
        for suffix in order {
            for e in ["png", "jpg", "jpeg", "webp", "gif"] {
                out.push(format!("images/{b}{suffix}.{e}"));
            }
        }
    }
    out
}

fn scan(
    roots: Roots,
    scope: String,
    create: bool,
    progress: Option<&Arc<std::sync::Mutex<ScanProgress>>>,
) -> Result<Index> {
    let systems: Vec<System> = serde_json::from_str(include_str!("arcade-systems.json"))?;
    let total_systems = systems.len();
    let set_prog = |f: &dyn Fn(&mut ScanProgress)| {
        if let Some(p) = progress {
            if let Ok(mut g) = p.lock() {
                f(&mut g);
            }
        }
    };
    set_prog(&|g| {
        g.running = true;
        g.phase = "bios".into();
        g.current_system = "Scanning BIOS files…".into();
        g.current_key = String::new();
        g.systems_done = 0;
        g.systems_total = total_systems;
        g.games_found = 0;
        g.percent = 3;
        g.error = None;
    });
    if create {
        fs::create_dir_all(&roots.bios).context("Could not create the BIOS folder")?;
        fs::create_dir_all(&roots.roms).context("Could not create the ROMs folder")?;
        for sys in &systems {
            fs::create_dir_all(roots.roms.join(&sys.key))
                .context("Could not create a system folder")?;
        }
    }
    let mut index = Index {
        scope,
        roots: roots.clone(),
        version: new_uuid_v7(),
        scanned_at: chrono::Utc::now().timestamp_millis(),
        systems: vec![],
        games: vec![],
        files: HashMap::new(),
        bios: HashMap::new(),
        warnings: vec![],
    };
    for (name, root) in [("ROMs", &roots.roms), ("BIOS", &roots.bios)] {
        if fs::read_dir(root).is_err() {
            index
                .warnings
                .push(format!("{name} folder is missing or unreadable"));
        }
    }
    let mut firmware = vec![];
    walk(&roots.bios, 3, &mut firmware);
    firmware.sort();
    let mut lookup = HashMap::new();
    for f in firmware {
        if fs::metadata(&f).is_ok_and(|v| (1..=32 * 1024 * 1024).contains(&v.len())) {
            lookup
                .entry(f.file_name().unwrap().to_string_lossy().to_lowercase())
                .or_insert(f);
        }
    }
    let mut dirs = HashMap::new();
    if let Ok(entries) = fs::read_dir(&roots.roms) {
        for e in entries.flatten().filter(|e| !linked(e)) {
            if e.path().is_dir() {
                dirs.insert(e.file_name().to_string_lossy().to_lowercase(), e.path());
            }
        }
    }
    const IMG_EXTS: &[&str] = &["jpg", "jpeg", "webp", "png", "gif"];
    const VID_EXTS: &[&str] = &["mp4", "webm"];
    const MAN_EXTS: &[&str] = &["pdf"];

    for (sys_idx, sys) in systems.into_iter().enumerate() {
        let pct = 5u8.saturating_add(((sys_idx * 90) / total_systems.max(1)) as u8);
        let found_so_far = index.games.len();
        set_prog(&|g| {
            g.phase = "systems".into();
            g.current_system = sys.label.clone();
            g.current_key = sys.key.clone();
            g.systems_done = sys_idx;
            g.games_found = found_so_far;
            g.percent = pct.min(95);
        });
        let found: Vec<_> = sys
            .bios
            .iter()
            .filter_map(|name| lookup.get(&name.to_lowercase()).cloned())
            .collect();
        let need = if sys.key == "nds" {
            sys.bios.len()
        } else {
            sys.bios.len().min(1)
        };
        let missing = found.len() < need && !sys.optional;
        let names: Vec<_> = found
            .iter()
            .map(|p| p.file_name().unwrap().to_string_lossy().to_string())
            .collect();
        index.bios.insert(sys.key.clone(), found);
        let mut count = 0;
        let mut folders = vec![sys.key.as_str()];
        if sys.key == "fbneo" {
            folders.push("arcade");
        }
        if sys.key == "megadrive" {
            folders.push("genesis");
        }
        for dir in folders.into_iter().filter_map(|name| dirs.get(name)) {
            let metadata = gamelist(dir);
            let mut by_base: HashMap<String, &Meta> = HashMap::new();
            let mut by_clean: HashMap<String, &Meta> = HashMap::new();
            for (k, v) in &metadata {
                if let Some(fname) = k.rsplit('/').next() {
                    by_base.entry(fname.to_string()).or_insert(v);
                    let stem = Path::new(fname)
                        .file_stem()
                        .unwrap_or_default()
                        .to_string_lossy();
                    let cleaned = clean_title(&stem).to_lowercase();
                    if !cleaned.is_empty() {
                        by_clean.entry(cleaned).or_insert(v);
                    }
                }
            }
            let mut files = vec![];
            walk(dir, 4, &mut files);
            files.sort();
            for path in files {
                if index.games.len() >= 30000 {
                    break;
                }
                let extension = format!(".{}", ext(&path));
                if !sys.extensions.contains(&extension) {
                    continue;
                }
                let Ok(m) = path.metadata() else { continue };
                if m.len() == 0 {
                    continue;
                }
                let rel = strip_root(dir, &path)
                    .unwrap_or_else(|| path.file_name().map(PathBuf::from).unwrap_or_default())
                    .to_string_lossy()
                    .replace('\\', "/");
                let rel_low = rel.to_lowercase();
                let fname_low = path
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .to_lowercase();
                let base = path
                    .file_stem()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .to_string();
                let clean_base = clean_title(&base);
                let meta = metadata
                    .get(&rel_low)
                    .or_else(|| by_base.get(&fname_low).copied())
                    .or_else(|| by_clean.get(&clean_base.to_lowercase()).copied());

                let title = meta
                    .map(|v| v.name.trim())
                    .filter(|n| !n.is_empty())
                    .map(ToString::to_string)
                    .unwrap_or_else(|| clean_base.clone())
                    .chars()
                    .take(160)
                    .collect::<String>();

                let mut bases = vec![base.clone()];
                if clean_base != base && !clean_base.is_empty() {
                    bases.push(clean_base.clone());
                }

                let image_meta = meta.map(|v| v.image.as_str()).unwrap_or("");
                let thumb_meta = meta.map(|v| v.thumb.as_str()).unwrap_or("");
                let marquee_meta = meta.map(|v| v.marquee.as_str()).unwrap_or("");
                let video_meta = meta.map(|v| v.video.as_str()).unwrap_or("");
                let manual_meta = meta.map(|v| v.manual.as_str()).unwrap_or("");

                let mut image = resolve_media(
                    dir,
                    &image_candidates(&[image_meta, thumb_meta], &bases, false),
                    IMG_EXTS,
                );
                let mut thumb = resolve_media(
                    dir,
                    &image_candidates(&[thumb_meta, image_meta], &bases, true),
                    IMG_EXTS,
                );
                if image.is_none() {
                    image = thumb.clone();
                }
                if thumb.is_none() {
                    thumb = image.clone();
                }

                let mut mq_list = vec![marquee_meta.to_string()];
                for b in &bases {
                    for suffix in ["-marquee", "-wheel"] {
                        for e in ["png", "jpg", "jpeg", "webp"] {
                            mq_list.push(format!("images/{b}{suffix}.{e}"));
                        }
                    }
                }
                let marquee = resolve_media(dir, &mq_list, IMG_EXTS);

                let mut vid_list = vec![video_meta.to_string()];
                for b in &bases {
                    for suffix in ["-video", ""] {
                        for e in ["mp4", "webm"] {
                            vid_list.push(format!("videos/{b}{suffix}.{e}"));
                        }
                    }
                }
                let video = resolve_media(dir, &vid_list, VID_EXTS);

                let mut man_list = vec![manual_meta.to_string()];
                for b in &bases {
                    man_list.push(format!("manuals/{b}-manual.pdf"));
                    man_list.push(format!("manuals/{b}.pdf"));
                }
                let manual = resolve_media(dir, &man_list, MAN_EXTS);

                let (players_min, players_max) = meta
                    .map(|v| players_range(&v.players))
                    .unwrap_or((None, None));
                let year = meta.and_then(|v| year_from(&v.releasedate));
                let rating = meta.and_then(|v| rating_from(&v.rating));
                let cheevos_id = meta
                    .and_then(|v| v.cheevos_id.trim().parse::<i64>().ok())
                    .filter(|n| *n > 0);
                let desc = meta
                    .map(|v| v.desc.trim())
                    .filter(|s| !s.is_empty())
                    .map(|s| s.chars().take(2400).collect::<String>());
                let genre = meta
                    .map(|v| v.genre.trim())
                    .filter(|s| !s.is_empty())
                    .map(|s| s.chars().take(80).collect::<String>());
                let developer = meta
                    .map(|v| v.developer.trim())
                    .filter(|s| !s.is_empty())
                    .map(|s| s.chars().take(120).collect::<String>());
                let publisher = meta
                    .map(|v| v.publisher.trim())
                    .filter(|s| !s.is_empty())
                    .map(|s| s.chars().take(120).collect::<String>());
                let region = meta
                    .map(|v| v.region.trim().to_lowercase())
                    .filter(|s| !s.is_empty())
                    .map(|s| s.chars().take(16).collect::<String>());

                let file = strip_root(&roots.roms, &path)
                    .context("ROM path outside root")?;
                let id = hex::encode(Sha256::digest(
                    file.to_string_lossy().replace('\\', "/").as_bytes(),
                ));
                let unsupported = matches!(extension.as_str(), ".cue" | ".m3u" | ".ccd" | ".toc");
                let rel_rom = |opt: Option<PathBuf>| opt.and_then(|p| strip_root(&roots.roms, &p));
                let rel_img = rel_rom(image);
                let rel_thm = rel_rom(thumb);
                let rel_mq = rel_rom(marquee);
                let rel_vid = rel_rom(video);
                let rel_man = rel_rom(manual);

                index.games.push(json!({
                    "id": id,
                    "system": sys.key,
                    "title": title,
                    "file": rel,
                    "romName": path.file_name().unwrap_or_default().to_string_lossy(),
                    "size": m.len(),
                    "format": extension,
                    "genre": genre,
                    "players": players_max,
                    "playersMin": players_min,
                    "playersRaw": meta.map(|v| v.players.trim()).filter(|s| !s.is_empty()),
                    "year": year,
                    "desc": desc,
                    "developer": developer,
                    "publisher": publisher,
                    "rating": rating,
                    "region": region,
                    "cheevosId": cheevos_id,
                    "art": rel_img.is_some() || rel_thm.is_some(),
                    "hasImage": rel_img.is_some(),
                    "hasThumb": rel_thm.is_some(),
                    "hasMarquee": rel_mq.is_some(),
                    "hasVideo": rel_vid.is_some(),
                    "hasManual": rel_man.is_some(),
                    "reason": if m.len() > MAX_ROM {
                        "Over the 256 MB player limit"
                    } else if unsupported {
                        "Use a single-file disc image"
                    } else {
                        ""
                    }
                }));
                index.files.insert(
                    id,
                    Item {
                        file,
                        image: rel_img,
                        thumb: rel_thm,
                        marquee: rel_mq,
                        video: rel_vid,
                        manual: rel_man,
                        system: sys.key.clone(),
                        title,
                        size: m.len(),
                    },
                );
                count += 1;
            }
        }
        index
            .systems
            .push(json!({"spec": sys, "found": names, "missing": missing, "count": count}));
    }
    if index.games.len() >= 30000 {
        index
            .warnings
            .push("Index limit reached (30,000 games)".into());
    }
    index
        .games
        .sort_by_cached_key(|v| text(v, "title").to_lowercase());
    Ok(index)
}

pub async fn title(s: &AppState, key: &str) -> Result<String> {
    let guard = s.arcade.index.lock().await;
    Ok(guard
        .as_ref()
        .and_then(|v| v.files.get(key))
        .context("Refresh the catalog")?
        .title
        .clone())
}

fn bounds(range: &str, size: u64) -> Option<(u64, u64)> {
    let (a, b) = range.strip_prefix("bytes=")?.split_once('-')?;
    let (start, end) = if a.is_empty() {
        (size.saturating_sub(b.parse().ok()?), size)
    } else {
        (
            a.parse().ok()?,
            if b.is_empty() {
                size
            } else {
                b.parse::<u64>().ok()?.saturating_add(1).min(size)
            },
        )
    };
    (start < end).then_some((start, end))
}

fn media_rel<'a>(item: &'a Item, kind: &str) -> Option<&'a Path> {
    match kind {
        "image" | "cover" => item.image.as_deref().or(item.thumb.as_deref()),
        "thumb" => item.thumb.as_deref().or(item.image.as_deref()),
        "marquee" => item.marquee.as_deref(),
        "video" => item.video.as_deref(),
        "manual" => item.manual.as_deref(),
        _ => None,
    }
}

fn media_mime(path: &Path) -> Option<&'static str> {
    match ext(path).as_str() {
        "mp4" => Some("video/mp4"),
        "webm" => Some("video/webm"),
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        "pdf" => Some("application/pdf"),
        _ => None,
    }
}

/// Stream a game's artwork, preview video, marquee or manual with HTTP Range support.
/// Never serves ROMs or arbitrary paths.
pub async fn stream_media(
    s: &AppState,
    id: &str,
    kind: &str,
    version: Option<&str>,
    headers: &HeaderMap,
) -> Result<Response> {
    let index = {
        let guard = s.arcade.index.lock().await;
        guard.as_ref().cloned().context("Catalog not loaded")?
    };
    if let Some(v) = version {
        if !v.is_empty() && v != index.version {
            anyhow::bail!("Catalog changed. Refresh the library.");
        }
    }
    let item = index.files.get(id).context("Game not found")?;
    let rel = media_rel(item, kind).context("Media unavailable")?;
    let path = inside(&index.roots.roms, rel).context("Media file missing")?;
    let mime = media_mime(&path).context("Unsupported media format")?;
    let mut file = tokio::fs::File::open(&path)
        .await
        .context("Cannot open media file")?;
    let size = file.metadata().await?.len();
    let max_size = if kind == "video" {
        128 * 1024 * 1024
    } else if kind == "manual" {
        64 * 1024 * 1024
    } else {
        8 * 1024 * 1024
    };
    ensure!(size > 0 && size <= max_size, "Invalid media file size");

    let mut response = Response::builder()
        .header("Accept-Ranges", "bytes")
        .header("Cache-Control", "private, max-age=300")
        .header("X-Content-Type-Options", "nosniff");
    let (start, end) = if let Some(range) = headers.get("range") {
        let Some((start, end)) = bounds(range.to_str()?, size) else {
            return Ok(response
                .status(416)
                .header("Content-Range", format!("bytes */{size}"))
                .body(Body::empty())?);
        };
        response = response
            .status(206)
            .header("Content-Range", format!("bytes {start}-{}/{size}", end - 1));
        (start, end)
    } else {
        (0, size)
    };
    file.seek(SeekFrom::Start(start)).await?;
    let remaining = end - start;
    let stream = futures_util::stream::try_unfold((file, remaining), |(mut f, left)| async move {
        if left == 0 {
            return Ok::<_, std::io::Error>(None);
        }
        let want = left.min(64 * 1024) as usize;
        let mut buf = vec![0u8; want];
        let n = f.read(&mut buf).await?;
        if n == 0 {
            return Ok(None);
        }
        buf.truncate(n);
        Ok(Some((buf, (f, left - n as u64))))
    });
    Ok(response
        .header("Content-Type", mime)
        .header("Content-Length", remaining)
        .body(Body::from_stream(stream))?)
}

fn read_part(index: &Index, id: &str, kind: &str, media_kind: &str, number: usize, offset: u64) -> Result<Value> {
    let item = index
        .files
        .get(id)
        .context("Game missing. Rescan the library.")?;
    if kind == "media" {
        let allowed = match media_kind {
            "image" | "cover" | "thumb" | "marquee" => media_kind,
            _ => anyhow::bail!("Unsupported media kind"),
        };
        let rel = media_rel(item, allowed).context("No artwork")?;
        let path = inside(&index.roots.roms, rel).context("Media unavailable")?;
        let mime = media_mime(&path).context("Unsupported media format")?;
        let mut file = fs::File::open(&path).context("Cannot open media")?;
        let size = file.metadata()?.len();
        ensure!(size > 0 && size <= 6 * 1024 * 1024, "Artwork too large");
        let mut bytes = vec![0; size as usize];
        file.read_exact(&mut bytes)?;
        return Ok(json!({ "image": format!("data:{mime};base64,{}", B64.encode(bytes)) }));
    }
    if kind == "videoPart" {
        let rel = media_rel(item, "video").context("No video preview")?;
        let path = inside(&index.roots.roms, rel).context("Video unavailable")?;
        let mime = media_mime(&path).context("Unsupported video format")?;
        let mut file = fs::File::open(&path).context("Cannot open video")?;
        let size = file.metadata()?.len();
        ensure!(size > 0 && size <= MAX_VIDEO_PROXY && offset < size, "Video exceeds preview limit");
        let len = (size - offset).min(CHUNK);
        let mut bytes = vec![0; len as usize];
        file.seek(SeekFrom::Start(offset))?;
        file.read_exact(&mut bytes)?;
        return Ok(json!({ "size": size, "mime": mime, "data": B64.encode(bytes) }));
    }
    let (root, relative, limit) = match kind {
        "cover" => (
            &index.roots.roms,
            item.image
                .as_ref()
                .or(item.thumb.as_ref())
                .context("No cover")?
                .as_path(),
            6 * 1024 * 1024,
        ),
        "bios" => {
            let path = index
                .bios
                .get(&item.system)
                .and_then(|v| v.get(number))
                .context("BIOS missing")?;
            (&index.roots.bios, path.strip_prefix(&index.roots.bios)?, 32 * 1024 * 1024)
        }
        "rom" => (&index.roots.roms, item.file.as_path(), MAX_ROM),
        _ => anyhow::bail!("Unknown file type"),
    };
    let path = inside(root, relative).context("File unavailable. Rescan the library.")?;
    let mut file = fs::File::open(&path).context("Cannot open file")?;
    let size = file.metadata()?.len();
    ensure!(
        size > 0 && size <= limit && offset < size,
        "Invalid file size or offset"
    );
    if kind == "rom" {
        ensure!(size == item.size, "Game changed. Rescan the library.");
    }
    let len = (size - offset).min(if kind == "cover" { limit } else { CHUNK });
    let mut bytes = vec![0; len as usize];
    file.seek(SeekFrom::Start(offset))?;
    file.read_exact(&mut bytes)?;
    if kind == "cover" {
        let mime = media_mime(&path).context("Unsupported cover")?;
        return Ok(json!({ "image": format!("data:{mime};base64,{}", B64.encode(bytes)) }));
    }
    Ok(json!({
        "size": size,
        "name": relative.file_name().unwrap_or_default().to_string_lossy(),
        "data": B64.encode(bytes)
    }))
}

async fn battery(s: &AppState, room: &str, owner: &str, a: &Value) -> Result<Value> {
    let db = s.db.pool();
    let key = text(a, "game");
    ensure!(
        key.len() == 64 && key.bytes().all(|c| c.is_ascii_hexdigit()),
        "Invalid game ID"
    );
    if a["op"] == "batteryRead" {
        let row: Option<(i64, String, Vec<u8>, i64)> = sqlx::query_as(
            "SELECT revision,filename,payload,updated FROM arcade_user_battery WHERE owner=? AND game=?",
        )
        .bind(owner)
        .bind(key)
        .fetch_optional(db)
        .await?;
        if let Some((revision, name, data, at)) = row {
            return Ok(json!({"revision": revision, "name": name, "data": B64.encode(data), "at": at}));
        }
        let legacy: Option<(i64, String, Vec<u8>, i64)> = sqlx::query_as(
            "SELECT revision,filename,payload,updated FROM arcade_battery WHERE room=? AND game=?",
        )
        .bind(room)
        .bind(key)
        .fetch_optional(db)
        .await?;
        if let Some((revision, name, data, at)) = legacy {
            sqlx::query(
                "INSERT OR IGNORE INTO arcade_user_battery(owner,game,revision,filename,payload,updated) VALUES(?,?,?,?,?,?)",
            )
            .bind(owner)
            .bind(key)
            .bind(revision)
            .bind(&name)
            .bind(&data)
            .bind(at)
            .execute(db)
            .await?;
            return Ok(json!({"revision": revision, "name": name, "data": B64.encode(data), "at": at}));
        }
        return Ok(json!({"revision": 0}));
    }
    let data = B64.decode(text(a, "data"))?;
    ensure!(
        !data.is_empty()
            && data.len() <= 1024 * 1024
            && !data.iter().all(|b| *b == 0)
            && !data.iter().all(|b| *b == 255),
        "Empty or unsupported battery save"
    );
    let name = text(a, "name");
    ensure!(
        !name.is_empty()
            && name.len() <= 255
            && !name.contains(['\\', '/', ':', '\0'])
            && name != "."
            && name != "..",
        "Invalid battery filename"
    );
    let revision = a["revision"].as_i64().context("Missing save version")?;
    let now = chrono::Utc::now().timestamp_millis();
    let mut tx = db.begin_with("BEGIN IMMEDIATE").await?;
    let prev: Option<(i64, Vec<u8>)> = sqlx::query_as(
        "SELECT revision,payload FROM arcade_user_battery WHERE owner=? AND game=?",
    )
    .bind(owner)
    .bind(key)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some((rev, bytes)) = &prev {
        if *bytes == data {
            return Ok(json!({"revision": rev}));
        }
    }
    ensure!(
        prev.map(|v| v.0).unwrap_or(0) == revision,
        "A newer battery save exists. Reopen the game to choose which save to use."
    );
    sqlx::query(
        "INSERT INTO arcade_user_battery(owner,game,revision,filename,payload,updated) VALUES(?,?,?,?,?,?) \
         ON CONFLICT(owner,game) DO UPDATE SET revision=excluded.revision,filename=excluded.filename,payload=excluded.payload,updated=excluded.updated",
    )
    .bind(owner)
    .bind(key)
    .bind(revision + 1)
    .bind(name)
    .bind(data)
    .bind(now)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(json!({"revision": revision + 1, "at": now}))
}

fn sanitize_thumb(raw: Option<&str>) -> Option<String> {
    let s = raw?.trim();
    if s.len() <= MAX_THUMB_LEN && s.starts_with("data:image/jpeg;base64,") {
        Some(s.to_string())
    } else {
        None
    }
}

async fn user_states(s: &AppState, owner: &str, a: &Value) -> Result<Value> {
    let db = s.db.pool();
    match text(a, "op") {
        "stateList" => {
            let game = text(a, "game");
            let rows: Vec<(
                String,
                String,
                String,
                String,
                String,
                String,
                String,
                i64,
                i64,
                Option<String>,
            )> = if game.is_empty() {
                sqlx::query_as(
                    "SELECT id,game,core,rom_name,title,slot,label,size,updated,thumb \
                     FROM arcade_user_states WHERE owner=? ORDER BY updated DESC LIMIT 120",
                )
                .bind(owner)
                .fetch_all(db)
                .await?
            } else {
                sqlx::query_as(
                    "SELECT id,game,core,rom_name,title,slot,label,size,updated,thumb \
                     FROM arcade_user_states WHERE owner=? AND game=? ORDER BY updated DESC LIMIT 120",
                )
                .bind(owner)
                .bind(game)
                .fetch_all(db)
                .await?
            };
            Ok(json!({
                "states": rows
                    .into_iter()
                    .map(|(id, game, core, rom_name, title, slot, label, size, updated, thumb)| {
                        json!({
                            "id": id,
                            "game": game,
                            "core": core,
                            "romName": rom_name,
                            "title": title,
                            "slot": slot,
                            "label": label,
                            "size": size,
                            "updated": updated,
                            "thumb": thumb
                        })
                    })
                    .collect::<Vec<_>>()
            }))
        }
        "stateRead" => {
            let id = text(a, "id");
            let row: Option<(String, String, String, String, String, String, Vec<u8>, i64, Option<String>)> =
                sqlx::query_as(
                    "SELECT game,core,rom_name,title,slot,label,payload,updated,thumb \
                     FROM arcade_user_states WHERE id=? AND owner=?",
                )
                .bind(id)
                .bind(owner)
                .fetch_optional(db)
                .await?;
            let (game, core, rom_name, title, slot, label, payload, updated, thumb) =
                row.context("Save state not found")?;
            Ok(json!({
                "id": id,
                "game": game,
                "core": core,
                "romName": rom_name,
                "title": title,
                "slot": slot,
                "label": label,
                "size": payload.len(),
                "updated": updated,
                "thumb": thumb,
                "data": B64.encode(payload)
            }))
        }
        "stateWrite" => {
            let game = text(a, "game");
            ensure!(!game.is_empty() && game.len() <= 200, "Invalid game key");
            let data = B64.decode(text(a, "data"))?;
            ensure!(
                !data.is_empty() && data.len() <= MAX_STATE,
                "Save state is empty or exceeds the 32 MB sync limit"
            );
            let core = text(a, "core").chars().take(64).collect::<String>();
            let rom_name = text(a, "romName").chars().take(200).collect::<String>();
            let title = text(a, "title").chars().take(200).collect::<String>();
            let slot = text(a, "slot").trim().chars().take(32).collect::<String>();
            let label = text(a, "label").trim().chars().take(80).collect::<String>();
            let thumb = sanitize_thumb(a["thumb"].as_str());
            let now = chrono::Utc::now().timestamp_millis();
            let size = data.len() as i64;
            let requested_id = text(a, "id");
            let id = if !requested_id.is_empty() {
                let exists: Option<(String,)> = sqlx::query_as(
                    "SELECT id FROM arcade_user_states WHERE id=? AND owner=?",
                )
                .bind(requested_id)
                .bind(owner)
                .fetch_optional(db)
                .await?;
                ensure!(exists.is_some(), "Save state not found");
                sqlx::query(
                    "UPDATE arcade_user_states SET payload=?,size=?,updated=?,thumb=COALESCE(?,thumb),label=CASE WHEN ?!='' THEN ? ELSE label END WHERE id=? AND owner=?",
                )
                .bind(&data)
                .bind(size)
                .bind(now)
                .bind(&thumb)
                .bind(&label)
                .bind(&label)
                .bind(requested_id)
                .bind(owner)
                .execute(db)
                .await?;
                requested_id.to_string()
            } else if matches!(slot.as_str(), "1" | "2" | "3" | "4" | "5" | "auto") {
                let existing: Option<(String,)> = sqlx::query_as(
                    "SELECT id FROM arcade_user_states WHERE owner=? AND game=? AND slot=?",
                )
                .bind(owner)
                .bind(game)
                .bind(&slot)
                .fetch_optional(db)
                .await?;
                if let Some((eid,)) = existing {
                    sqlx::query(
                        "UPDATE arcade_user_states SET core=?,rom_name=?,title=?,label=?,payload=?,size=?,updated=?,thumb=COALESCE(?,thumb) WHERE id=? AND owner=?",
                    )
                    .bind(&core)
                    .bind(&rom_name)
                    .bind(&title)
                    .bind(&label)
                    .bind(&data)
                    .bind(size)
                    .bind(now)
                    .bind(&thumb)
                    .bind(&eid)
                    .bind(owner)
                    .execute(db)
                    .await?;
                    eid
                } else {
                    let nid = new_uuid_v7();
                    sqlx::query(
                        "INSERT INTO arcade_user_states(id,owner,game,core,rom_name,title,slot,label,payload,size,updated,thumb) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
                    )
                    .bind(&nid)
                    .bind(owner)
                    .bind(game)
                    .bind(&core)
                    .bind(&rom_name)
                    .bind(&title)
                    .bind(&slot)
                    .bind(&label)
                    .bind(&data)
                    .bind(size)
                    .bind(now)
                    .bind(&thumb)
                    .execute(db)
                    .await?;
                    nid
                }
            } else {
                let nid = new_uuid_v7();
                let slot_val = if slot.is_empty() {
                    "snapshot".to_string()
                } else {
                    slot
                };
                sqlx::query(
                    "INSERT INTO arcade_user_states(id,owner,game,core,rom_name,title,slot,label,payload,size,updated,thumb) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
                )
                .bind(&nid)
                .bind(owner)
                .bind(game)
                .bind(&core)
                .bind(&rom_name)
                .bind(&title)
                .bind(&slot_val)
                .bind(&label)
                .bind(&data)
                .bind(size)
                .bind(now)
                .bind(&thumb)
                .execute(db)
                .await?;
                nid
            };
            Ok(json!({ "id": id, "size": size, "updated": now }))
        }
        "stateDelete" => {
            let id = text(a, "id");
            sqlx::query("DELETE FROM arcade_user_states WHERE id=? AND owner=?")
                .bind(id)
                .bind(owner)
                .execute(db)
                .await?;
            Ok(json!({ "ok": true }))
        }
        _ => anyhow::bail!("Unknown save state operation"),
    }
}

async fn user_favorites(s: &AppState, owner: &str, game: &str) -> Result<Vec<String>> {
    let db = s.db.pool();
    if !game.is_empty() {
        let existing: Option<(String,)> = sqlx::query_as(
            "SELECT game FROM arcade_user_favorites WHERE owner=? AND game=?",
        )
        .bind(owner)
        .bind(game)
        .fetch_optional(db)
        .await?;
        if existing.is_some() {
            sqlx::query("DELETE FROM arcade_user_favorites WHERE owner=? AND game=?")
                .bind(owner)
                .bind(game)
                .execute(db)
                .await?;
        } else {
            let now = chrono::Utc::now().timestamp_millis();
            sqlx::query(
                "INSERT OR IGNORE INTO arcade_user_favorites(owner,game,added) VALUES(?,?,?)",
            )
            .bind(owner)
            .bind(game)
            .bind(now)
            .execute(db)
            .await?;
        }
    }
    let rows: Vec<(String,)> = sqlx::query_as(
        "SELECT game FROM arcade_user_favorites WHERE owner=? ORDER BY added DESC",
    )
    .bind(owner)
    .fetch_all(db)
    .await
    .unwrap_or_default();
    Ok(rows.into_iter().map(|(g,)| g).collect())
}

async fn user_saved_indicators(s: &AppState, owner: &str) -> Value {
    let db = s.db.pool();
    let mut keys: HashSet<String> = HashSet::new();
    let mut rom_names: HashSet<String> = HashSet::new();
    let mut titles: HashSet<String> = HashSet::new();

    if let Ok(rows) = sqlx::query_as::<_, (String, String)>(
        "SELECT game, filename FROM arcade_user_battery WHERE owner=?",
    )
    .bind(owner)
    .fetch_all(db)
    .await
    {
        for (g, f) in rows {
            keys.insert(g);
            if let Some(stem) = Path::new(&f).file_stem().and_then(|s| s.to_str()) {
                rom_names.insert(stem.to_lowercase());
            }
        }
    }
    if let Ok(rows) = sqlx::query_as::<_, (String, String, String)>(
        "SELECT game, rom_name, title FROM arcade_user_states WHERE owner=?",
    )
    .bind(owner)
    .fetch_all(db)
    .await
    {
        for (g, r, t) in rows {
            keys.insert(g);
            if !r.is_empty() {
                rom_names.insert(r.to_lowercase());
                if let Some(stem) = Path::new(&r).file_stem().and_then(|s| s.to_str()) {
                    rom_names.insert(stem.to_lowercase());
                }
            }
            if !t.is_empty() {
                titles.insert(t.to_lowercase());
            }
        }
    }
    json!({
        "keys": keys.into_iter().collect::<Vec<_>>(),
        "romNames": rom_names.into_iter().collect::<Vec<_>>(),
        "titles": titles.into_iter().collect::<Vec<_>>()
    })
}

async fn user_recent(s: &AppState, owner: &str, a: &Value) -> Result<Value> {
    let db = s.db.pool();
    match text(a, "op") {
        "recentRecord" => {
            let game = text(a, "game");
            if !game.is_empty() {
                let system = text(a, "system").chars().take(48).collect::<String>();
                let title = text(a, "title").chars().take(160).collect::<String>();
                let now = chrono::Utc::now().timestamp_millis();
                sqlx::query(
                    "INSERT INTO arcade_user_recent(owner,game,system,title,played) VALUES(?,?,?,?,?) \
                     ON CONFLICT(owner,game) DO UPDATE SET system=excluded.system,title=excluded.title,played=excluded.played",
                )
                .bind(owner)
                .bind(game)
                .bind(system)
                .bind(title)
                .bind(now)
                .execute(db)
                .await?;
            }
            Ok(json!({ "ok": true }))
        }
        "recentClear" => {
            sqlx::query("DELETE FROM arcade_user_recent WHERE owner=?")
                .bind(owner)
                .execute(db)
                .await?;
            Ok(json!({ "ok": true }))
        }
        _ => Ok(json!({ "ok": true })),
    }
}

pub async fn handle(s: &AppState, room: &str, owner: &str, local: bool, a: &Value) -> Result<Value> {
    let cfg = s.config.read().await.clone();
    ensure!(cfg.mode != AppMode::Join, "Open the host room to browse games");
    let scope = if cfg.mode == AppMode::Host { "host" } else { "local" };
    let op = text(a, "op");
    if matches!(op, "batteryRead" | "batteryWrite") {
        ensure!(local, "Only the host can access in-game battery saves");
        return battery(s, room, owner, a).await;
    }
    if matches!(op, "stateList" | "stateRead" | "stateWrite" | "stateDelete") {
        ensure!(local, "Only the host can access save states");
        return user_states(s, owner, a).await;
    }
    if matches!(op, "recentRecord" | "recentClear") {
        return user_recent(s, owner, a).await;
    }
    if op == "favoriteToggle" {
        let favs = user_favorites(s, owner, text(a, "game")).await?;
        return Ok(json!({ "favorites": favs }));
    }
    if op == "scanStatus" {
        let prog = s
            .arcade
            .progress
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        return Ok(serde_json::to_value(prog)?);
    }
    ensure!(
        local || matches!(op, "list" | "cover" | "media" | "videoPart"),
        "Only the host can access game files and saves"
    );
    ensure!(
        matches!(
            op,
            "list" | "configure" | "scan" | "scanStart" | "cover" | "media" | "videoPart" | "bios" | "rom"
        ),
        "Unknown library operation"
    );
    let resolve_roots = |data_dir: &Path, scope: &str| {
        let defaults = data_dir.join("RetroBat").join(scope);
        (defaults.join("roms"), defaults.join("bios"))
    };
    if op == "scanStart" {
        let already = s
            .arcade
            .progress
            .lock()
            .map(|g| g.running)
            .unwrap_or(false);
        if !already {
            let (def_roms, def_bios) = resolve_roots(&cfg.data_dir, scope);
            let roots = sqlx::query_as::<_, (String, String)>(
                "SELECT roms,bios FROM arcade_roots WHERE scope=?",
            )
            .bind(scope)
            .fetch_optional(s.db.pool())
            .await?
            .map(|(roms, bios)| Roots {
                roms: roms.into(),
                bios: bios.into(),
            })
            .unwrap_or(Roots {
                roms: def_roms,
                bios: def_bios,
            });
            let data_dir = cfg.data_dir.clone();
            let scope_owned = scope.to_string();
            let index_arc = s.arcade.index.clone();
            let prog_arc = s.arcade.progress.clone();
            {
                if let Ok(mut g) = prog_arc.lock() {
                    g.running = true;
                    g.phase = "bios".into();
                    g.current_system = "Starting scan…".into();
                    g.systems_done = 0;
                    g.games_found = 0;
                    g.percent = 1;
                    g.error = None;
                }
            }
            tokio::spawn(async move {
                let res = {
                    let p_inner = prog_arc.clone();
                    let sc = scope_owned.clone();
                    tokio::task::spawn_blocking(move || {
                        let idx = scan(roots, sc.clone(), false, Some(&p_inner))?;
                        if let Ok(mut g) = p_inner.lock() {
                            g.phase = "saving".into();
                            g.current_system = "Saving library cache…".into();
                            g.percent = 97;
                            g.games_found = idx.games.len();
                        }
                        save_disk_cache(&data_dir, &sc, &idx);
                        Ok::<_, anyhow::Error>(idx)
                    })
                    .await
                };
                match res {
                    Ok(Ok(idx)) => {
                        let ver = idx.version.clone();
                        let count = idx.games.len();
                        let total = idx.systems.len();
                        *index_arc.lock().await = Some(Arc::new(idx));
                        if let Ok(mut g) = prog_arc.lock() {
                            g.running = false;
                            g.phase = "done".into();
                            g.current_system = String::new();
                            g.current_key = String::new();
                            g.systems_done = total;
                            g.systems_total = total;
                            g.games_found = count;
                            g.percent = 100;
                            g.version = ver;
                            g.error = None;
                        }
                    }
                    Ok(Err(e)) => {
                        if let Ok(mut g) = prog_arc.lock() {
                            g.running = false;
                            g.phase = "error".into();
                            g.error = Some(e.to_string());
                        }
                    }
                    Err(e) => {
                        if let Ok(mut g) = prog_arc.lock() {
                            g.running = false;
                            g.phase = "error".into();
                            g.error = Some(e.to_string());
                        }
                    }
                }
            });
        }
        let prog = s
            .arcade
            .progress
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        return Ok(json!({ "started": true, "progress": prog }));
    }

    let mut cache = s.arcade.index.lock().await;
    let mut from_cache = true;
    if op == "scan" || op == "configure" || cache.as_ref().is_none_or(|v| v.scope != scope) {
        let (def_roms, def_bios) = resolve_roots(&cfg.data_dir, scope);
        let mut roots = sqlx::query_as::<_, (String, String)>(
            "SELECT roms,bios FROM arcade_roots WHERE scope=?",
        )
        .bind(scope)
        .fetch_optional(s.db.pool())
        .await?
        .map(|(roms, bios)| Roots {
            roms: roms.into(),
            bios: bios.into(),
        })
        .unwrap_or(Roots {
            roms: def_roms,
            bios: def_bios,
        });
        let create = op == "configure" && a["create"] == true;
        if op == "configure" {
            for (k, path) in [("roms", &mut roots.roms), ("bios", &mut roots.bios)] {
                let value = PathBuf::from(text(a, k).trim());
                ensure!(
                    value.is_absolute()
                        && value.parent().is_some()
                        && !value.components().any(|p| matches!(p, Component::ParentDir)),
                    "Select an absolute folder path, not a drive root"
                );
                ensure!(!value.exists() || value.is_dir(), "Choose a folder, not a file");
                *path = value;
            }
            ensure!(roots.roms != roots.bios, "Choose separate ROM and BIOS folders");
        }
        // Try persistent disk cache first on plain `list` so opening the library is instant!
        let loaded = if op == "list" {
            let dd = cfg.data_dir.clone();
            let sc = scope.to_string();
            let rt = roots.clone();
            tokio::task::spawn_blocking(move || load_disk_cache(&dd, &sc, &rt))
                .await
                .ok()
                .flatten()
        } else {
            None
        };
        if let Some(idx) = loaded {
            *cache = Some(Arc::new(idx));
        } else {
            from_cache = false;
            let selected = roots.clone();
            let dd = cfg.data_dir.clone();
            let sc = scope.to_string();
            let prog_arc = s.arcade.progress.clone();
            let idx = tokio::task::spawn_blocking(move || {
                let idx = scan(selected, sc.clone(), create, Some(&prog_arc))?;
                save_disk_cache(&dd, &sc, &idx);
                if let Ok(mut g) = prog_arc.lock() {
                    g.running = false;
                    g.phase = "done".into();
                    g.percent = 100;
                    g.games_found = idx.games.len();
                    g.systems_done = idx.systems.len();
                    g.systems_total = idx.systems.len();
                    g.version = idx.version.clone();
                }
                Ok::<_, anyhow::Error>(idx)
            })
            .await??;
            if op == "configure" {
                sqlx::query(
                    "INSERT INTO arcade_roots(scope,roms,bios) VALUES(?,?,?) \
                     ON CONFLICT(scope) DO UPDATE SET roms=excluded.roms,bios=excluded.bios",
                )
                .bind(scope)
                .bind(roots.roms.to_string_lossy().as_ref())
                .bind(roots.bios.to_string_lossy().as_ref())
                .execute(s.db.pool())
                .await?;
            }
            *cache = Some(Arc::new(idx));
        }
    }
    let index = cache.as_ref().unwrap().clone();
    drop(cache);
    if matches!(op, "rom" | "bios" | "cover" | "media" | "videoPart") {
        ensure!(a["version"] == index.version, "Catalog changed. Refresh the library.");
        let args = a.clone();
        return tokio::task::spawn_blocking(move || {
            read_part(
                &index,
                text(&args, "id"),
                text(&args, "op"),
                text(&args, "kind"),
                args["number"].as_u64().unwrap_or(0) as usize,
                args["offset"].as_u64().unwrap_or(0),
            )
        })
        .await?;
    }
    if a["since"] == index.version {
        return Ok(json!({ "unchanged": true }));
    }
    let recent_rows: Vec<(String, String, String, i64)> = sqlx::query_as(
        "SELECT game,system,title,played FROM arcade_user_recent WHERE owner=? ORDER BY played DESC LIMIT 40",
    )
    .bind(owner)
    .fetch_all(s.db.pool())
    .await
    .unwrap_or_default();
    let recent: Vec<Value> = recent_rows
        .into_iter()
        .map(|(game, system, title, played)| {
            json!({ "id": game, "system": system, "title": title, "played": played })
        })
        .collect();
    let favorites = user_favorites(s, owner, "").await.unwrap_or_default();
    let saved_games = user_saved_indicators(s, owner).await;
    let mut response = json!({
        "scope": scope,
        "editor": local,
        "version": index.version,
        "scannedAt": index.scanned_at,
        "cached": from_cache,
        "systems": index.systems,
        "games": index.games,
        "recent": recent,
        "favorites": favorites,
        "savedGames": saved_games,
        "owner": owner
    });
    if local {
        response["roots"] = json!(index.roots);
        response["warnings"] = json!(index.warnings);
    }
    Ok(response)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_retrobat_gamelist_xml_fields() {
        let xml = "\u{feff}<?xml version=\"1.0\"?>
<gameList>
  <game id=\"2194\">
    <path>./Adventures of Batman &amp; Robin, The.sfc</path>
    <name>The Adventures of Batman &amp; Robin</name>
    <desc>Konami&#39;s game based on the 90s series.</desc>
    <image>./images/Adventures of Batman &amp; Robin, The-image.png</image>
    <video>./videos/Adventures of Batman &amp; Robin, The-video.mp4</video>
    <marquee>./images/Adventures of Batman &amp; Robin, The-marquee.png</marquee>
    <thumbnail>./images/Adventures of Batman &amp; Robin, The-thumb.png</thumbnail>
    <manual>./manuals/Adventures of Batman &amp; Robin, The-manual.pdf</manual>
    <rating>0.8</rating>
    <releasedate>19941201T000000</releasedate>
    <developer>Konami</developer>
    <publisher>Konami</publisher>
    <genre>Action / Platform</genre>
    <players>1-2</players>
    <playcount />
    <region>us</region>
    <cheevosId>830</cheevosId>
  </game>
</gameList>";
        let map = parse_gamelist_xml(xml);
        let row = map
            .get("adventures of batman & robin, the.sfc")
            .expect("entry parsed");
        assert_eq!(row.name, "The Adventures of Batman & Robin");
        assert!(row.desc.contains("Konami"));
        assert_eq!(row.video, "./videos/Adventures of Batman & Robin, The-video.mp4");
        assert_eq!(row.marquee, "./images/Adventures of Batman & Robin, The-marquee.png");
        assert_eq!(row.manual, "./manuals/Adventures of Batman & Robin, The-manual.pdf");
        assert_eq!(players_range(&row.players), (Some(1), Some(2)));
        assert_eq!(year_from(&row.releasedate), Some(1994));
        assert_eq!(rating_from(&row.rating), Some(0.8));
        assert_eq!(row.region, "us");
        assert_eq!(row.cheevos_id, "830");
    }

    #[test]
    fn normalize_rel_blocks_traversal() {
        assert_eq!(
            normalize_rel("./images//ActRaiser-image.png").unwrap(),
            PathBuf::from("images").join("ActRaiser-image.png")
        );
        assert!(normalize_rel("../secret.png").is_none());
        assert!(normalize_rel("C:/Windows/win.ini").is_none());
        assert!(normalize_rel("/etc/passwd").is_none());
    }
}
