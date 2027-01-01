use crate::AppState;
use anyhow::{ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use serde_json::{json, Value};

fn valid_mood(value: &str) -> bool {
    matches!(value, "focus" | "calm" | "upbeat" | "acoustic" | "piano" | "lounge")
}

pub async fn handle(s: &AppState, team: &str, member: &str, a: &Value) -> Result<Value> {
    let db = s.db.pool();
    let music = a["op"] == "music";
    let cmd = a["cmd"].as_str().context("Missing action")?;
    let id = a["id"].as_str().unwrap_or("");
    if music {
        ensure!(
            sqlx::query_scalar::<_, bool>("SELECT audio_enabled FROM cowork_teams WHERE id=?")
                .bind(team)
                .fetch_one(db)
                .await?,
            "Audio disabled"
        );
    }
    let mut control = true;
    let mut manager = member == "owner";
    if music && member != "owner" {
        let state: Option<String> = sqlx::query_scalar("SELECT state FROM studio_rooms WHERE id=?")
            .bind(team)
            .fetch_optional(db)
            .await?;
        if let Some(raw) = state {
            let state: Value = serde_json::from_str(&raw)?;
            manager = state["dj"] == member || state["members"][member] == "CO_HOST" || state["members"][member] == "OWNER";
            control = state["dj"].as_str().unwrap_or("").is_empty()
                || state["dj"] == member
                || state["members"][member] == "CO_HOST"
                || state["members"][member] == "OWNER";
            ensure!(
                control || crate::music_session::public(cmd),
                "Only the DJ can control playback"
            );
        }
    }
    match cmd {
        "upload" | "begin" => {
            let name = a["name"].as_str().context("Missing filename")?;
            ensure!(
                !name.is_empty()
                    && name.len() <= 255
                    && !name.contains(['\\', '/', ':', '[', ']'])
                    && !name.chars().any(char::is_control),
                "Invalid filename"
            );
            let mime = a["mime"].as_str().unwrap_or("");
            ensure!(
                mime.len() <= 128
                    && (!music
                        || matches!(
                            mime,
                            "audio/mpeg"
                                | "audio/wav"
                                | "audio/x-wav"
                                | "audio/mp4"
                                | "audio/ogg"
                                | "audio/flac"
                                | "audio/webm"
                                | "audio/aac"
                        )),
                "Unsupported format"
            );
            let global = music && a["global"] == true;
            ensure!(!global || member == "owner", "Only the host can publish global audio");
            let mut info = json!({});
            let mut cover = None;
            let mut hash = None;
            if music {
                for field in ["title","artist","album","genre"] {
                    if let Some(value)=a["info"][field].as_str() {
                        info[field]=json!(value.chars().take(160).collect::<String>());
                    }
                }
                info["duration"]=json!(a["info"]["duration"].as_f64().unwrap_or(0.0).clamp(0.,86400.));
                cover=a["cover"].as_str().filter(|v|v.len()<=180000 && v.starts_with("data:image/jpeg;base64,"));
                hash=a["hash"].as_str().filter(|v|v.len()==64 && v.bytes().all(|b|b.is_ascii_hexdigit()));
                if let Some(digest)=hash {
                    let exists:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM channel_assets WHERE music=1 AND complete=1 AND global_music=? AND (global_music=1 OR team=?) AND music_hash=?)")
                        .bind(global).bind(team).bind(digest).fetch_one(db).await?;
                    ensure!(!exists,"Duplicate track");
                }
            }
            let key = vcore_core::new_uuid_v7();
            let now = chrono::Utc::now().timestamp();
            sqlx::query("DELETE FROM channel_assets WHERE complete=0 AND touched<?")
                .bind(now - 86400)
                .execute(db)
                .await?;
            // Old desktops still send small files as a single message.
            let payload = if cmd == "upload" {
                B64.decode(a["data"].as_str().context("Missing data")?)?
            } else {
                Vec::new()
            };
            let size=payload.len() as i64;
            let blob=if size>0 {Some(crate::asset_files::put(s,payload).await?)}else{None};
            let mut tx=db.begin().await?;
            sqlx::query("INSERT INTO channel_assets(id,team,sender,filename,mime,music,payload,complete,bytes,touched,global_music,music_info,music_cover,music_hash) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
                .bind(&key).bind(team).bind(member).bind(name).bind(mime).bind(music).bind(Vec::<u8>::new()).bind(cmd=="upload").bind(size).bind(now).bind(global).bind(info.to_string()).bind(cover).bind(hash).execute(&mut *tx).await?;
            if let Some(blob)=blob{crate::asset_files::insert(&mut tx,&key,0,&blob).await?;}
            tx.commit().await?;
            return Ok(json!({"id":key}));
        }
        "append" | "finish" | "abort" => {
            let offset = a["offset"].as_i64().unwrap_or(-1);
            if cmd == "abort" {
                sqlx::query(
                    "DELETE FROM channel_assets WHERE team=? AND id=? AND sender=? AND complete=0",
                )
                .bind(team)
                .bind(id)
                .bind(member)
                .execute(db)
                .await?;
                return Ok(json!({"ok":true}));
            }
            let mut tx = db.begin().await?;
            let part = if cmd == "append" {
                B64.decode(a["data"].as_str().context("Missing data")?)?
            } else {
                vec![]
            };
            ensure!(cmd == "finish" || !part.is_empty(), "Empty part");
            let changed=sqlx::query("UPDATE channel_assets SET bytes=bytes+?,touched=?,complete=? WHERE id=? AND team=? AND sender=? AND music=? AND complete=0 AND bytes=?")
                .bind(part.len() as i64).bind(chrono::Utc::now().timestamp()).bind(cmd=="finish").bind(id).bind(team).bind(member).bind(music).bind(offset).execute(&mut *tx).await?;
            ensure!(
                changed.rows_affected() == 1,
                "Upload expired or offset mismatch"
            );
            if cmd == "append" {
                let hash=crate::asset_files::put(s,part).await?;
                crate::asset_files::insert(&mut tx,id,offset,&hash).await?;
            }
            tx.commit().await?;
            return Ok(json!({"ok":true}));
        }
        // Room chat attachments: the shared files of a room (assets only, never
        // the music tracks) and deleting one (the uploader or the owner).
        "list" if !music => {
            let rows: Vec<(String, String, String, i64, String, i64)> = sqlx::query_as(
                "SELECT id,filename,mime,bytes,sender,touched FROM channel_assets WHERE team=? AND music=0 AND complete=1 ORDER BY touched DESC, id DESC LIMIT 200",
            )
            .bind(team)
            .fetch_all(db)
            .await?;
            return Ok(json!({
                "files": rows
                    .into_iter()
                    .map(|(id, name, mime, bytes, sender, touched)| json!({
                        "id": id, "name": name, "mime": mime, "size": bytes, "sender": sender, "at": touched
                    }))
                    .collect::<Vec<_>>()
            }));
        }
        "delete" if !music => {
            let result = sqlx::query(
                "DELETE FROM channel_assets WHERE team=? AND id=? AND music=0 AND complete=1 AND (sender=? OR ?='owner')",
            )
            .bind(team)
            .bind(id)
            .bind(member)
            .bind(member)
            .execute(db)
            .await?;
            ensure!(
                result.rows_affected() == 1,
                "Only the uploader or owner can remove this file"
            );
            sqlx::query("DELETE FROM channel_asset_parts WHERE asset=?")
                .bind(id)
                .execute(db)
                .await?;
            return Ok(json!({"ok":true}));
        }
        "cover" if music => {
            let image:Option<String>=sqlx::query_scalar("SELECT music_cover FROM channel_assets WHERE (team=? OR global_music=1) AND id=? AND music=1 AND complete=1")
                .bind(team).bind(id).fetch_one(db).await?;
            return Ok(json!({"image":image}));
        }
        "get" | "stat" | "part" => {
            let (name,mime,size,legacy):(String,String,i64,bool)=sqlx::query_as("SELECT filename,mime,bytes,length(payload)>0 FROM channel_assets WHERE (team=? OR global_music=1) AND id=? AND music=? AND complete=1").bind(team).bind(id).bind(music).fetch_one(db).await?;
            if cmd == "stat" {
                return Ok(json!({"name":name,"mime":mime,"size":size}));
            }
            let offset = a["offset"].as_i64().unwrap_or(0);
            ensure!((0..=size).contains(&offset), "Invalid offset");
            let len = if cmd == "get" {
                ensure!(
                    size <= 24 * 1024 * 1024,
                    "Update desktop to stream this file"
                );
                size
            } else {
                crate::transfer::PART as i64
            };
            let bytes: Vec<u8> = if offset == size {
                vec![]
            } else if legacy {
                sqlx::query_scalar(
                    "SELECT substr(payload,?,?) FROM channel_assets WHERE id=? AND (team=? OR global_music=1)",
                )
                .bind(offset + 1)
                .bind(len)
                .bind(id)
                .bind(team)
                .fetch_one(db)
                .await?
            } else {
                let mut buf = Vec::new();
                while (buf.len() as i64) < len && offset + (buf.len() as i64) < size {
                    let pos = offset + buf.len() as i64;
                    let left=(len-buf.len() as i64).min(size-pos);
                    let (start,hash,mut part):(i64,Option<String>,Vec<u8>)=sqlx::query_as("SELECT start,blob_hash,substr(data,?-start+1,?) FROM channel_asset_parts WHERE asset=? AND start<=? ORDER BY start DESC LIMIT 1")
                        .bind(pos).bind(left).bind(id).bind(pos).fetch_one(db).await?;
                    if let Some(hash)=hash{part=crate::asset_files::read(s,&hash,(pos-start) as u64,left as u64).await?;}
                    ensure!(!part.is_empty(), "Missing file data");
                    buf.extend(part);
                }
                buf
            };
            return Ok(json!({"name":name,"mime":mime,"size":size,"data":B64.encode(bytes)}));
        }
        _ => ensure!(music, "Unknown attachment operation"),
    }
    let now = chrono::Utc::now().timestamp_millis();
    if cmd == "mood" {
        let mood = a["mood"].as_str().context("Missing mood")?;
        ensure!(mood.is_empty() || valid_mood(mood), "Invalid mood");
        let result = sqlx::query(
            "UPDATE channel_assets SET music_mood=NULLIF(?, '') WHERE id=? AND music=1 AND complete=1
             AND (team=? OR global_music=1) AND (sender=? OR ?='owner')",
        )
        .bind(mood).bind(id).bind(team).bind(member).bind(member)
        .execute(db).await?;
        ensure!(result.rows_affected() == 1, "Only the uploader or owner can edit this track");
    } else if cmd == "shuffle" {
        let enabled = a["enabled"].as_bool().context("Missing shuffle setting")?;
        sqlx::query("INSERT INTO channel_player(team,shuffle) VALUES(?,?) ON CONFLICT(team) DO UPDATE SET shuffle=excluded.shuffle")
            .bind(team).bind(enabled).execute(db).await?;
    } else if cmd == "remove" {
        let result=sqlx::query("DELETE FROM channel_assets WHERE (team=? OR global_music=1) AND id=? AND music=1 AND (sender=? OR ?='owner')").bind(team).bind(id).bind(member).bind(member).execute(db).await?;
        ensure!(
            result.rows_affected() == 1,
            "Only the uploader or owner can remove this track"
        );
    } else if cmd == "repeat" {
        let mode = a["repeat"].as_str().context("Missing repeat mode")?;
        ensure!(matches!(mode, "one" | "all" | "off"), "Invalid repeat mode");
        sqlx::query("INSERT INTO channel_player(team,repeat_mode) VALUES(?,?) ON CONFLICT(team) DO UPDATE SET repeat_mode=excluded.repeat_mode").bind(team).bind(mode).execute(db).await?;
    } else if cmd == "set" {
        let pos = a["position"].as_f64().context("Missing position")?;
        ensure!((0.0..=86400.0).contains(&pos), "Invalid position");
        let playlist = a["playlist"].as_str().unwrap_or("all");
        if playlist.starts_with("list:") {
            let raw:String=sqlx::query_scalar("SELECT data FROM music_sessions WHERE team=?").bind(team).fetch_one(db).await?;
            let session:Value=serde_json::from_str(&raw)?;
            ensure!(session["lists"][playlist]["tracks"].as_array().is_some_and(|v|v.iter().any(|t|t==id)), "Playlist changed");
        } else {
            ensure!(matches!(playlist, "all" | "uploads") || valid_mood(playlist), "Invalid playlist");
        }
        let result = sqlx::query(
            "INSERT INTO channel_player(team,track,position,playing,anchor,playlist)
             SELECT ?,id,?,?,?,? FROM channel_assets WHERE (team=? OR global_music=1) AND id=? AND music=1 AND complete=1
             ON CONFLICT(team) DO UPDATE SET track=excluded.track,position=excluded.position,
             playing=excluded.playing,anchor=MAX(excluded.anchor,channel_player.anchor+1),playlist=excluded.playlist WHERE channel_player.anchor=?",
        )
        .bind(team).bind(pos).bind(a["playing"] == true).bind(now).bind(playlist)
        .bind(team).bind(id).bind(a["anchor"].as_i64().unwrap_or(-1)).execute(db).await?;
        ensure!(
            result.rows_affected() == 1,
            "Track or playback changed. Refresh and retry."
        );
    } else if cmd == "download_defaults" {
        ensure!(member == "owner", "Only the host can download default audio");
        crate::music_defaults::start(s, team).await;
    } else {
        ensure!(cmd == "state" || crate::music_session::operation(cmd), "Unknown music action");
    }
    // Keep legacy three-field track tuples and derive all metadata from the same snapshot.
    let rows: Vec<(String, String, String, bool, Option<String>, Option<String>, i64, bool)> = sqlx::query_as(
        "SELECT id,filename,sender,global_music,music_mood,music_info,bytes,music_cover IS NOT NULL FROM channel_assets
         WHERE (team=? OR global_music=1) AND music=1 AND complete=1 ORDER BY id",
    )
    .bind(team).fetch_all(db).await?;
    let mut global_ids = Vec::new();
    let mut moods = serde_json::Map::new();
    let mut tracks = Vec::new();
    let mut metadata=serde_json::Map::new();
    for (id, name, sender, global, mood, meta, size, cover) in rows {
        let mut item:Value=serde_json::from_str(meta.as_deref().unwrap_or("{}"))?;
        item["bytes"]=json!(size);
        item["cover"]=json!(cover);
        metadata.insert(id.clone(),item);
        if global {
            global_ids.push(id.clone());
        }
        if let Some(mood) = mood {
            moods.insert(id.clone(), Value::String(mood));
        }
        tracks.push((id, name, sender));
    }
    let social=crate::music_session::update(s,team,member,a,manager,control).await?;
    let (track, pos, playing, anchor, repeat, shuffle, playlist): (Option<String>, f64, bool, i64, String, bool, String) =
        sqlx::query_as(
            "SELECT track,position,playing,anchor,repeat_mode,shuffle,playlist FROM channel_player WHERE team=?",
        )
        .bind(team)
        .fetch_optional(db)
        .await?
        .unwrap_or_else(|| (None, 0.0, false, 0, "off".into(), false, "all".into()));
    let playing = playing && track.is_some();
    let position = pos
        + if playing {
            (now - anchor).max(0) as f64 / 1000.0
        } else {
            0.0
        };
    Ok(
        json!({"social":social,"metadata":metadata,"moods":moods,"shuffle":shuffle,"playlist":playlist,"globalIds":global_ids,"canPublish":member=="owner","control":control,"repeat":repeat,"tracks":tracks,"id":track,"playing":playing,"position":position,"anchor":anchor,"defaults":crate::music_defaults::status(s).await}),
    )
}
