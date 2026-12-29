//! Opt in on an interactive Windows desktop. The only input targets are the two
//! synthetic panes owned by the child process. No desktop frames are saved.
#![cfg(windows)]
use std::{
    process::{Child, Command},
    thread::sleep,
    time::Duration,
};
use tokio_util::sync::CancellationToken;
use vcore_pilot::{capture::capture_display, display, input, uia, PilotEngine, PilotStatus};

use windows::Win32::Foundation::HWND;

struct Fixture(Child, Option<(i32, i32)>);
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
        if let Some((x, y)) = self.1 {
            let _ = input::move_mouse_phys(x, y);
        }
    }
}

#[tokio::test]
#[ignore = "Uses the interactive Windows desktop"]
async fn two_panes() {
    use std::os::windows::process::CommandExt;
    use windows::Win32::UI::HiDpi::{
        SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
    };
    unsafe {
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }
    let engine = PilotEngine::new(
        vcore_db::DbPool::open_in_memory().await.unwrap(),
        std::env::temp_dir(),
    );
    let previous = display::cursor_position();
    let child = Command::new("powershell.exe")
        .creation_flags(0x08000000)
        .args(["-NoProfile", "-STA", "-Command", include_str!("panes.ps1")])
        .spawn()
        .unwrap();
    let fixture = Fixture(child, previous);
    let pid = fixture.0.id();
    let mut hwnd = 0;
    for attempt in 0..100 {
        if attempt % 12 == 8 {
            use windows::Win32::UI::WindowsAndMessaging::{FindWindowW, GetWindowThreadProcessId};
            unsafe {
                if let Ok(w) = FindWindowW(None, windows::core::w!("PilotFixture 0,0")) {
                    let mut owner = 0;
                    GetWindowThreadProcessId(w, Some(&mut owner));
                    if owner == pid {
                        input::restore_foreground_window(w.0 as isize);
                        let mut r = windows::Win32::Foundation::RECT::default();
                        GetWindowRect(w, &mut r).unwrap();
                        let pt = (r.left + 60, r.top + 100);
                        if input::window_at(pt) == Some((w.0 as isize, pid))
                            && input::get_active_app().is_some_and(|a| a.pid != pid)
                        {
                            input::borrow_mouse_click(
                                pt.0,
                                pt.1,
                                input::MouseClickKind::Left,
                                false,
                                &CancellationToken::new(),
                            )
                            .unwrap();
                        }
                    }
                }
            }
        }
        sleep(Duration::from_millis(100));
        if let Some(app) =
            input::get_active_app().filter(|a| a.pid == pid && a.title.starts_with("PilotFixture"))
        {
            hwnd = app.hwnd;
            break;
        }
    }
    assert_ne!(hwnd, 0, "Test window did not gain focus. No input sent.");
    let counts = || {
        let mut text = [0u16; 128];
        let n = unsafe { GetWindowTextW(HWND(hwnd as *mut _), &mut text) };
        String::from_utf16_lossy(&text[..n as usize])
    };
    let focus = uia::inspect_focus().await.unwrap();
    assert_eq!(focus.pid, pid);
    let mut d = display::list_displays().remove(0);
    d.window = Some((hwnd, pid));
    d.bounds = focus.frame.unwrap();
    let left = d.bounds.physical_point(250., 500.);
    let right = d.bounds.physical_point(750., 500.);
    let safe = || {
        assert_eq!(input::get_active_app().unwrap().pid, pid);
        for pt in [left, right] {
            assert_eq!(input::window_at(pt), Some((hwnd, pid)));
        }
    };
    safe();
    input::move_mouse_phys(left.0, left.1).unwrap();
    sleep(Duration::from_millis(120));
    assert_eq!(display::cursor_position(), Some(left));
    engine.capture_previous_foreground().await;
    let run = |cmd: &str| {
        engine.run_request(
            cmd.into(),
            false,
            async {
                panic!("local command tried to resolve a model");
                #[allow(unreachable_code)]
                Ok::<_, String>(None)
            },
            false,
        )
    };
    let draft = run("learn workflow checkscroll").await.unwrap();
    assert_eq!(draft.learning_workflow.as_deref(), Some("checkscroll"));
    for (cmd, want) in [
        ("scroll down", "600,0"),
        ("sedikit lagi", "800,0"),
        ("scroll up a little", "600,0"),
    ] {
        safe();
        let st = run(cmd).await.unwrap();
        assert_eq!(st.status, PilotStatus::Done, "{}", st.status_text);
        sleep(Duration::from_millis(200));
        println!("{cmd} -> {}", counts());
        assert_eq!(counts(), format!("PilotFixture {want}"));
    }
    safe();
    let token = CancellationToken::new();
    let res = input::scroll_at_phys(right.0, right.1, 600, &token);
    println!(
        "Right target {:?}, returned {:?}, expected {:?}",
        right,
        display::cursor_position(),
        left
    );
    res.unwrap();
    sleep(Duration::from_millis(150));
    assert_eq!(counts(), "PilotFixture 600,600");
    assert_eq!(display::cursor_position(), Some(left));
    safe();
    let c = token.clone();
    std::thread::spawn(move || {
        sleep(Duration::from_millis(30));
        c.cancel();
    });
    assert!(input::scroll_at_phys(right.0, right.1, 600, &token).is_err());
    assert_eq!(counts(), "PilotFixture 600,600");
    safe();
    let frame = capture_display(&d).unwrap();
    assert_eq!(frame.orig_width, d.bounds.width as u32);
    let color = |pt: (i32, i32)| {
        let i = (((pt.1 - d.bounds.y) * d.bounds.width + (pt.0 - d.bounds.x)) * 3) as usize;
        &frame.orig_rgb[i..i + 3]
    };
    assert_eq!(color(left), [30, 70, 110]);
    assert_eq!(color(right), [120, 80, 40]);
    // A Pilot-owned topmost surface covers the right pane. The captured target
    // and pointer still refer to the left pane, as when clicking Send on the bar.
    use windows::Win32::UI::WindowsAndMessaging::*;
    // A fresh Pilot session sees the target on a voice request, without a new
    // shortcut / explicit capture. The second request is sent from the bar.
    let second = vcore_pilot::PilotEngine::new(
        vcore_db::DbPool::open_in_memory().await.unwrap(),
        std::env::temp_dir(),
    );
    let observed = second
        .run_request(
            "What is on screen?".into(),
            true,
            async { Err::<Option<vcore_pilot::PilotLlmBackend>, _>("fixture backend") },
            false,
        )
        .await
        .unwrap();
    assert_eq!(observed.status_text, "fixture backend");
    assert!(!input::owns_window(hwnd, std::process::id()));
    let bar = unsafe {
        let window = CreateWindowExW(
            WS_EX_TOPMOST,
            windows::core::w!("BUTTON"),
            windows::core::w!("Pilot test bar"),
            WS_VISIBLE | WS_POPUP,
            right.0 - 70,
            right.1 - 25,
            140,
            50,
            None,
            None,
            None,
            None,
        )
        .unwrap();
        let _ = SetForegroundWindow(window);
        window
    };
    sleep(Duration::from_millis(120));
    assert_eq!(input::get_active_app().unwrap().hwnd, bar.0 as isize);
    input::move_mouse_phys(right.0, right.1).unwrap();
    assert_eq!(input::window_at(right).unwrap().1, std::process::id());
    // Model lookup fails locally, after the point where the old code always
    // activated the workspace. No desktop screenshot or network request needed.
    let question = engine.run_request(
        "What is on screen?".into(),
        false,
        async { Err::<Option<vcore_pilot::PilotLlmBackend>, _>("fixture backend") },
        false,
    );
    tokio::pin!(question);
    let answer = loop {
        tokio::select! {
            result=&mut question=>break result.unwrap(),
            _=tokio::time::sleep(Duration::from_millis(5))=>unsafe {
                let mut msg=MSG::default();
                while PeekMessageW(&mut msg,None,0,0,PM_REMOVE).as_bool(){let _=DispatchMessageW(&msg);}
            }
        }
    };
    assert_eq!(answer.status_text, "fixture backend");
    assert_eq!(input::get_active_app().unwrap().hwnd, bar.0 as isize);
    println!("Read-only Enter retained Pilot focus.");
    let send = second.run_request(
        "scroll down".into(),
        false,
        async { Err::<Option<vcore_pilot::PilotLlmBackend>, _>("unexpected backend") },
        false,
    );
    tokio::pin!(send);
    let sent = loop {
        tokio::select! {
            result=&mut send => break result.unwrap(),
            _=tokio::time::sleep(Duration::from_millis(5)) => unsafe {
                let mut msg=MSG::default();
                while PeekMessageW(&mut msg,None,0,0,PM_REMOVE).as_bool() {
                    let _ = DispatchMessageW(&msg);
                }
            }
        }
    };
    assert_eq!(sent.status, PilotStatus::Done, "{}", sent.status_text);
    sleep(Duration::from_millis(150));
    assert_eq!(counts(), "PilotFixture 1200,600");
    assert_eq!(display::cursor_position(), Some(right));
    assert_eq!(input::get_active_app().unwrap().pid, pid);
    let covered = capture_display(&d).unwrap();
    let i = (((right.1 - d.bounds.y) * d.bounds.width + right.0 - d.bounds.x) * 3) as usize;
    assert_eq!(&covered.orig_rgb[i..i + 3], [120, 80, 40]);
    unsafe {
        DestroyWindow(bar).unwrap();
    }
    println!("Bar focus handoff, Send routing and occlusion isolation passed.");
    if std::env::var_os("VCORE_TEST_PILOT_VIDEO").is_some() {
        safe();
        // Use only the synthetic left pane, excluding borders and the taskbar.
        let mut region = d.clone();
        region.window = None;
        region.bounds = vcore_pilot::Rect {
            x: left.0 - 80,
            y: left.1 - 60,
            width: 160,
            height: 120,
        };
        for x in [left.0 - 80, left.0 + 79] {
            for y in [left.1 - 60, left.1 + 59] {
                assert_eq!(input::window_at((x, y)), Some((hwnd, pid)));
            }
        }
        let path = vcore_pilot::capture::record_screen_silent(&region, 1, CancellationToken::new())
            .await
            .unwrap();
        let result = Command::new("ffprobe")
            .creation_flags(0x08000000)
            .args([
                "-v",
                "error",
                "-show_entries",
                "stream=codec_type,width,height,duration",
                "-of",
                "json",
            ])
            .arg(&path)
            .output();
        std::fs::remove_file(path).unwrap();
        let info: serde_json::Value = serde_json::from_slice(&result.unwrap().stdout).unwrap();
        println!("Silent recording: {info}");
        let streams = info["streams"].as_array().unwrap();
        assert_eq!(streams.len(), 1);
        assert_eq!(streams[0]["codec_type"], "video");
        assert_eq!(streams[0]["width"], 160);
        assert!((0.8..1.3).contains(
            &streams[0]["duration"]
                .as_str()
                .unwrap()
                .parse::<f64>()
                .unwrap()
        ));
    }
    // Only the first engine records the workflow. Its saved target must still
    // be usable after a separate session moved focus back to this pane.
    safe();
    input::move_mouse_phys(left.0, left.1).unwrap();
    let follow_up = run("scroll up").await.unwrap();
    assert_eq!(follow_up.status, PilotStatus::Done, "{}", follow_up.status_text);
    assert_eq!(counts(), "PilotFixture 600,600");
    assert_eq!(engine.snapshot().await.learning_step_count, 4);
    let pin = run("use this window").await.unwrap();
    assert!(pin.pinned_window_title.is_some());
    for cmd in ["scroll down", "screenshot", "record 1", "press ctrl+t"] {
        safe();
        let blocked = run(cmd).await.unwrap();
        assert_eq!(blocked.learning_step_count, 4);
        assert_eq!(
            blocked.status,
            PilotStatus::Error,
            "{cmd} {}",
            blocked.status_text
        );
    }
    assert_eq!(counts(), "PilotFixture 600,600");
    println!("Targeted scroll, pointer restoration, cancellation, isolated colors and pinned restrictions passed.");

    // Use only the pinned synthetic window and a loopback fixture. No screenshots
    // leave this process pair or get written to disk.
    safe();
    assert!(engine.snapshot().await.pinned_window_title.is_some());
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let server = std::thread::spawn(move || {
        use std::io::{BufRead, BufReader, Read, Write};
        let (mut socket, _) = listener.accept().unwrap();
        socket.set_read_timeout(Some(Duration::from_secs(8))).unwrap();
        let mut reader = BufReader::new(&socket);
        let mut length = 0;
        loop {
            let mut line = String::new();
            assert!(reader.read_line(&mut line).unwrap() > 0);
            if line.trim().is_empty() { break; }
            if let Some(v) = line.to_lowercase().strip_prefix("content-length:") {
                length = v.trim().parse::<usize>().unwrap();
            }
        }
        assert!((1..10_000_000).contains(&length));
        let mut body = vec![0; length];
        reader.read_exact(&mut body).unwrap();
        let payload: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert!(payload["tools"].to_string().contains("delegate"));
        let args = serde_json::json!({"steps":[{"action":"delegate","effect":"run","text":"#Research\nSummarize market data"}]});
        let chunk = serde_json::json!({"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"fixture-call","type":"function","function":{"name":"desktop","arguments":args.to_string()}}]},"finish_reason":null}]});
        let body = format!("data: {chunk}\n\ndata: [DONE]\n\n");
        write!(socket,"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).unwrap();
    });
    let backend = vcore_pilot::PilotLlmBackend {
        id: "fixture".into(), name: "Fixture".into(), provider_type: "openai".into(),
        api_type: vcore_llm::WireApiType::ChatCompletions, base_url: Some(format!("http://{addr}/v1")),
        use_full_url: false, api_key: "dummy".into(), model_id: "fixture".into(), is_vision: true,
        vision_proxy: None, custom_headers: None, thinking_profile: None, default_thinking_level: None,
        custom_stream: None,
    };
    engine.run_request("Summarize market data".into(),true,async {Ok::<_,String>(Some(backend))},false).await.unwrap();
    let proposal = tokio::time::timeout(Duration::from_secs(12), async {
        loop {
            if let Some(p) = engine.take_proposal().await { break p; }
            let snapshot = engine.snapshot().await;
            assert_ne!(snapshot.status, PilotStatus::Error, "{}", snapshot.status_text);
            tokio::time::sleep(Duration::from_millis(60)).await;
        }
    }).await.unwrap();
    server.join().unwrap();
    assert_eq!(proposal["target"],"Research");
    assert_eq!(proposal["kind"],"helper");
    assert_eq!(counts(),"PilotFixture 600,600");
    println!("Voice transcript -> local mock vision tool -> helper proposal passed.");
}
