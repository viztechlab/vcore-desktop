//! Shared music operations use a SQLite write transaction so simultaneous
//! requests, votes and end-of-track callbacks cannot consume two queue entries.
use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Serialize, Deserialize)]
struct Entry {
    id: String,
    by: String,
    name: String,
    approved: bool,
}
#[derive(Serialize, Deserialize)]
struct List {
    name: String,
    tracks: Vec<String>,
}
#[derive(Serialize, Deserialize)]
struct Focus {
    start: i64,
    work: i64,
    rest: i64,
    main: String,
    pause: String,
    resting: bool,
}
#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Session {
    queue: Vec<Entry>,
    auto: bool,
    votes: BTreeSet<String>,
    anchor: i64,
    listeners: BTreeMap<String,i64>,
    lists: BTreeMap<String,List>,
    focus: Option<Focus>,
}

pub fn public(cmd: &str) -> bool {
    matches!(cmd, "state" | "stat" | "part" | "cover" | "request" | "vote")
}

pub fn operation(cmd: &str) -> bool {
    matches!(cmd, "request" | "approve" | "dismiss" | "reorder" | "autoApprove" | "vote" |
        "dequeue" | "createList" | "deleteList" | "listTracks" | "renameList" | "focus" | "stopFocus")
}

async fn play(db: &mut sqlx::SqliteConnection, team: &str, id: &str, playlist: &str, at: i64) -> Result<()> {
    let changed = sqlx::query("INSERT INTO channel_player(team,track,playing,position,anchor,playlist)
        SELECT ?,id,1,0,?,? FROM channel_assets WHERE id=? AND (team=? OR global_music=1) AND music=1 AND complete=1
        ON CONFLICT(team) DO UPDATE SET track=excluded.track, playing=1, position=0, anchor=excluded.anchor, playlist=excluded.playlist")
        .bind(team).bind(at).bind(playlist).bind(id).bind(team).execute(db).await?;
    ensure!(changed.rows_affected()==1, "Track is no longer available");
    Ok(())
}

pub async fn update(s: &crate::AppState, team: &str, member: &str, a: &Value, manager: bool,
    control: bool) -> Result<Value> {
    let now = chrono::Utc::now().timestamp_millis();
    let cmd = a["cmd"].as_str().unwrap_or("");
    let id = a["id"].as_str().unwrap_or("");
    let key = a["list"].as_str().unwrap_or("");
    let mut tx = s.db.pool().begin_with("BEGIN IMMEDIATE").await?;
    // Never prune a request using a library snapshot taken before another writer committed.
    let tracks: Vec<(String,bool,Option<String>)> = sqlx::query_as(
        "SELECT id,global_music,music_mood FROM channel_assets WHERE (team=? OR global_music=1) AND music=1 AND complete=1 ORDER BY id")
        .bind(team).fetch_all(&mut *tx).await?;
    let valid: BTreeSet<&str> = tracks.iter().map(|t|t.0.as_str()).collect();
    let raw: Option<String> = sqlx::query_scalar("SELECT data FROM music_sessions WHERE team=?")
        .bind(team).fetch_optional(&mut *tx).await?;
    let mut data: Session = serde_json::from_str(raw.as_deref().unwrap_or("{}"))?;
    let (anchor,current,playing,playlist): (i64,Option<String>,bool,String) = sqlx::query_as(
        "SELECT anchor,track,playing,playlist FROM channel_player WHERE team=?")
        .bind(team).fetch_optional(&mut *tx).await?.unwrap_or_default();
    data.queue.retain(|e|valid.contains(e.id.as_str()));
    for list in data.lists.values_mut() {
        list.tracks.retain(|t|valid.contains(t.as_str()));
    }
    data.listeners.retain(|_,seen|now-*seen < 12000);
    if a["listening"] == true {
        data.listeners.insert(member.into(),now);
    } else if a["listening"] == false {
        data.listeners.remove(member);
    }
    data.votes.retain(|m|data.listeners.contains_key(m));
    if data.anchor != anchor {
        data.votes.clear();
        data.anchor=anchor;
    }
    let threshold = data.listeners.len()/2+1;
    let mut advance = false;
    let mut start_phase = false;
    if operation(cmd) && !matches!(cmd,"request"|"vote"|"dequeue") {
        ensure!(manager, "Only the host or DJ can manage music");
    }
    match cmd {
        "request" => {
            ensure!(valid.contains(id), "Choose an available track");
            ensure!(data.queue.len()<100 && !data.queue.iter().any(|q|q.id==id), "Already requested or queue full");
            let name:Option<String> = sqlx::query_scalar("SELECT name FROM channel_members WHERE id=?")
                .bind(member).fetch_optional(&mut *tx).await?;
            data.queue.push(Entry{id:id.into(), by:member.into(),
                name:if member=="owner" {"Host".into()} else {name.unwrap_or_else(||"Guest".into())},
                approved:manager || data.auto});
        }
        "autoApprove" => data.auto=a["enabled"].as_bool().context("Missing setting")?,
        "approve" => data.queue.iter_mut().find(|e|e.id==id).context("Request expired")?.approved=true,
        "dismiss" => data.queue.retain(|e|e.id!=id),
        "reorder" => {
            let pos=data.queue.iter().position(|e|e.id==id && e.approved).context("Not queued")?;
            let to=data.queue.iter().position(|e|e.id==a["to"] && e.approved).context("Queue changed")?;
            let item=data.queue.remove(pos);
            data.queue.insert(to,item);
        }
        "vote" | "dequeue" => {
            ensure!(a["anchor"].as_i64()==Some(anchor), "Playback changed");
            if cmd=="vote" {
                ensure!(playing && current.is_some() && data.listeners.contains_key(member), "Listen first");
                data.votes.insert(member.into());
                advance=data.votes.len()>=threshold;
            } else {
                ensure!(control,"Only the DJ can advance playback");
                advance=true;
            }
        }
        "createList" | "renameList" => {
            let name=a["name"].as_str().unwrap_or("").trim();
            ensure!(!name.is_empty() && name.chars().count()<=60 && !name.chars().any(char::is_control), "Enter a playlist name (up to 60 characters)");
            ensure!(!data.lists.values().any(|l|l.name.eq_ignore_ascii_case(name)),"Playlist already exists");
            if cmd=="createList" {
                ensure!(data.lists.len()<64,"Playlist limit reached");
                data.lists.insert(format!("list:{}", vcore_core::new_uuid_v7()),List{name:name.into(),tracks:vec![]});
            } else {
                data.lists.get_mut(key).context("Unknown playlist")?.name=name.into();
            }
        }
        "deleteList" => {
            data.lists.remove(key);
            sqlx::query("UPDATE channel_player SET playlist='all' WHERE team=? AND playlist=?")
                .bind(team).bind(key).execute(&mut *tx).await?;
        }
        "listTracks" => {
            let list=data.lists.get_mut(key).context("Unknown playlist")?;
            let values=a["ids"].as_array().context("Select tracks")?;
            ensure!(values.len()<=500, "Select up to 500 tracks");
            for item in values {
                let track=item.as_str().filter(|v|valid.contains(v)).context("Unknown track")?;
                list.tracks.retain(|t|t!=track);
                if a["remove"]!=true { list.tracks.push(track.into()); }
            }
            ensure!(list.tracks.len()<=500,"Playlist limit reached");
        }
        "stopFocus" => data.focus=None,
        "focus" => {
            let work=a["work"].as_i64().unwrap_or(25);
            let rest=a["rest"].as_i64().unwrap_or(5);
            ensure!(matches!(work,25|50) && matches!(rest,5|10),"Invalid timer");
            let selected=|field:&str|->Result<String>{
                let k=a[field].as_str().unwrap_or("");
                ensure!(k.is_empty() || data.lists.get(k).is_some_and(|l|!l.tracks.is_empty()),"Choose a populated playlist");
                Ok(k.into())
            };
            data.focus=Some(Focus{start:now,work,rest,main:selected("main")?,pause:selected("pause")?,resting:false});
            start_phase=true;
        }
        _=>{}
    }
    if let Some(f)=&mut data.focus {
        let elapsed=now-f.start;
        if elapsed>=(f.work+f.rest)*60000 {
            data.focus=None;
        } else if start_phase || (!f.resting && elapsed>=f.work*60000) {
            f.resting=elapsed>=f.work*60000;
            let list=if f.resting { &f.pause } else { &f.main };
            if let Some(track)=data.lists.get(list).and_then(|l|l.tracks.first()) {
                play(&mut tx,team,track,list,now.max(anchor+1)).await?;
                advance=false;
            }
        }
    }
    if advance {
        let index=data.queue.iter().position(|q|q.approved && (cmd=="vote" || q.id==id));
        if let Some(index)=index {
            let queued=data.queue.remove(index);
            play(&mut tx,team,&queued.id,"all",now.max(anchor+1)).await?;
        } else if cmd=="vote" {
            let current=current.as_deref().context("No current track")?;
            let global=tracks.iter().find(|t|t.0==current).context("Track removed")?.1;
            let order: Vec<&str> = if let Some(list)=data.lists.get(&playlist) {
                list.tracks.iter().map(String::as_str).collect()
            } else {
                tracks.iter().filter(|(_,g,mood)| *g==global &&
                    (matches!(playlist.as_str(),"all"|"uploads") || mood.as_ref().is_none_or(|v|*v==playlist)))
                    .map(|t|t.0.as_str()).collect()
            };
            let next=order.iter().position(|t|*t==current).map_or(0,|i|i+1);
            if let Some(track)=order.iter().cycle().skip(next).take(order.len()).find(|t|**t!=current) {
                play(&mut tx,team,track,&playlist,now.max(anchor+1)).await?;
            } else {
                sqlx::query("UPDATE channel_player SET playing=0,position=0,anchor=? WHERE team=?")
                    .bind(now.max(anchor+1)).bind(team).execute(&mut *tx).await?;
            }
        } else {
            anyhow::bail!("Queue changed");
        }
        data.votes.clear();
    }
    let saved=serde_json::to_string(&data)?;
    if raw.as_ref()!=Some(&saved) && (raw.is_some() || !data.listeners.is_empty() || operation(cmd)) {
        sqlx::query("INSERT INTO music_sessions(team,data) VALUES(?,?) ON CONFLICT(team) DO UPDATE SET data=excluded.data")
            .bind(team).bind(saved).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(json!({"queue":data.queue,"lists":data.lists,"auto":data.auto,"listeners":data.listeners.keys().collect::<Vec<_>>(),
        "votes":data.votes.len(),"voted":data.votes.contains(member),"threshold":threshold,"manager":manager,
        "focus":data.focus,"now":now}))
}
