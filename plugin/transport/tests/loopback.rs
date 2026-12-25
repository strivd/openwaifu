use base64::{Engine, engine::general_purpose::STANDARD};
use openwaifu_iroh::{identity, openwaifu_call, openwaifu_call_stream, openwaifu_free};
use serde_json::{Value, json};
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use std::{
    ffi::{CStr, CString, c_char, c_void},
    fs,
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    time::Duration,
};

const HOST: &str = env!("CARGO_BIN_EXE_openwaifu-host");

struct Bridge {
    node: Child,
    dir: PathBuf,
    address: String,
}

impl Drop for Bridge {
    fn drop(&mut self) {
        self.node.stdin.take();
        let _ = self.node.wait();
        let _ = fs::remove_dir_all(&self.dir);
    }
}

impl Bridge {
    fn start(scope: &str) -> Self {
        Self::launch(scope, "")
    }

    fn launch(scope: &str, configured_agent: &str) -> Self {
        Self::with_mode(scope, configured_agent, "full")
    }

    fn with_mode(scope: &str, configured_agent: &str, mode: &str) -> Self {
        // Parallel tests can start on the same clock tick in this process.
        // Reserve separate pairing state before starting either host.
        let dir = std::env::temp_dir().join(format!("ow-test-{:016x}", getrandom::u64().unwrap()));
        fs::create_dir(&dir).unwrap();
        let mut node = Command::new("node")
            .arg("../test/fixture.mjs")
            .arg(HOST)
            .arg(&dir)
            .arg(scope)
            .arg(configured_agent)
            .arg(mode)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut address = String::new();
        BufReader::new(node.stdout.take().unwrap())
            .read_line(&mut address)
            .unwrap();
        assert!(address.contains("@127.0.0.1:"));
        Self {
            node,
            dir,
            address: address.trim().to_owned(),
        }
    }

    fn cli(&self, args: &[&str]) -> Vec<u8> {
        let result = Command::new(HOST)
            .env("OPENWAIFU_STATE_DIR", &self.dir)
            .args(args)
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        result.stdout
    }

    fn issue(&self) -> Value {
        let qr: Value = serde_json::from_slice(&self.cli(&["pair"])).unwrap();
        assert_eq!(qr["v"], 1);
        assert_eq!(qr["push"], 1);
        assert_eq!(qr["device"], 1);
        assert_eq!(qr["host"], &self.address[..64]);
        let token = qr["token"].as_str().unwrap();
        let pending = fs::read_to_string(self.dir.join("pending.json")).unwrap();
        assert!(!pending.contains(token));
        json!({"type":"pair","token":token})
    }

    fn call(&self, name: &str, request: &Value) -> Value {
        call(&self.dir.join(name), &self.address, request)
    }
}

fn call(path: &Path, host: &str, request: &Value) -> Value {
    let path = CString::new(path.to_str().unwrap()).unwrap();
    let host = CString::new(host).unwrap();
    let request = CString::new(request.to_string()).unwrap();
    unsafe {
        let ptr = openwaifu_call(path.as_ptr(), host.as_ptr(), request.as_ptr());
        let result = serde_json::from_slice(CStr::from_ptr(ptr).to_bytes());
        openwaifu_free(ptr);
        result.unwrap()
    }
}

#[derive(Default)]
struct Updates {
    frames: Vec<Value>,
    revoke: Option<PathBuf>,
    callback_thread: Option<std::thread::ThreadId>,
}

extern "C" fn update(context: *mut c_void, json: *const c_char) {
    let (state, bytes) = unsafe {
        (
            &mut *context.cast::<Updates>(),
            CStr::from_ptr(json).to_bytes(),
        )
    };
    state.callback_thread = Some(std::thread::current().id());
    state
        .frames
        .push(serde_json::from_slice(bytes).unwrap_or_default());
    if let Some(grant) = state.revoke.take() {
        let _ = fs::remove_file(grant);
    }
}

fn stream(bridge: &Bridge, request: &Value, updates: &mut Updates) -> Value {
    let path = CString::new(bridge.dir.join("phone").to_str().unwrap()).unwrap();
    let host = CString::new(bridge.address.as_str()).unwrap();
    let request = CString::new(request.to_string()).unwrap();
    unsafe {
        let ptr = openwaifu_call_stream(
            path.as_ptr(),
            host.as_ptr(),
            request.as_ptr(),
            Some(update),
            std::ptr::from_mut(updates).cast(),
        );
        let result = serde_json::from_slice(CStr::from_ptr(ptr).to_bytes());
        openwaifu_free(ptr);
        result.unwrap()
    }
}

#[test]
fn streaming_client_follows_host_and_agent_without_reconfiguration() {
    for mode in ["off", "full"] {
        let bridge = Bridge::with_mode("", "", mode);
        for agent in ["main", "alice", "main"] {
            let qr: Value =
                serde_json::from_slice(&bridge.cli(&["pair", "--agent", agent])).unwrap();
            let pair = json!({"type":"pair", "token":qr["token"]});
            assert_eq!(bridge.call("phone", &pair), json!({"ok":true}));
            let mut updates = Updates::default();
            let chat = json!({"type":"chat","text":"Stream test mobile"});
            let reply = stream(&bridge, &chat, &mut updates);
            assert_eq!(reply["text"], "**Echo** Stream test mobile");
            assert_eq!(
                !updates.frames.is_empty(),
                mode == "full" && agent == "main"
            );
        }
    }
}

#[test]
fn background_disconnect_does_not_cancel_submitted_chat() {
    let bridge = Bridge::start("");
    assert_eq!(bridge.call("phone", &bridge.issue()), json!({"ok":true}));
    let key = identity(&bridge.dir.join("phone")).unwrap();
    tokio::runtime::Runtime::new().unwrap().block_on(async {
        let endpoint = openwaifu_iroh::endpoint_builder(true)
            .unwrap()
            .secret_key(key)
            .bind()
            .await
            .unwrap();
        let (id, hint) = bridge.address.split_once('@').unwrap();
        let addr = iroh::EndpointAddr::new(id.parse().unwrap()).with_ip_addr(hint.parse().unwrap());
        let conn = endpoint
            .connect(addr, openwaifu_iroh::STREAM_ALPN)
            .await
            .unwrap();
        let (mut tx, mut rx) = conn.open_bi().await.unwrap();
        tx.write_all(br#"{"type":"chat","text":"Stream test disconnect"}"#)
            .await
            .unwrap();
        tx.finish().unwrap();
        assert_eq!(rx.read(&mut [0; 1]).await.unwrap(), Some(1));
        conn.close(0u32.into(), b"background");
        endpoint.close().await;
    });
    for _ in 0..30 {
        std::thread::sleep(Duration::from_millis(100));
        let history = bridge.call("phone", &json!({"type":"history"}));
        if history["messages"][1]["text"] == "**Echo** Stream test disconnect" {
            return;
        }
    }
    panic!("submitted turn did not complete after disconnect");
}

#[test]
fn stream_one_turn_and_stop_on_revocation() {
    let bridge = Bridge::start("");
    let mut updates = Updates::default();
    let chat = json!({"type":"chat","text":"Stream test 🌎"});
    assert!(stream(&bridge, &chat, &mut updates)["error"].is_string());
    assert!(updates.frames.is_empty());
    assert_eq!(bridge.call("phone", &bridge.issue()), json!({"ok":true}));
    let reply = stream(&bridge, &chat, &mut updates);
    assert_eq!(reply["text"], "**Echo** Stream test 🌎");
    assert_eq!(updates.callback_thread, Some(std::thread::current().id()));
    assert_eq!(
        updates.frames.first(),
        Some(&json!({"type":"delta","text":"Starting the answer."}))
    );
    assert_eq!(
        updates.frames.last(),
        Some(&json!({"type":"answer","text":reply["text"]}))
    );
    assert_eq!(
        bridge.call("phone", &json!({"type":"history"}))["messages"],
        json!([
            {"role":"user","text":chat["text"]}, {"role":"assistant","text":reply["text"]}
        ])
    );
    let photos = json!({"type":"photos","text":"Compare","images":[jpeg(4),jpeg(6)]});
    assert_eq!(
        stream(&bridge, &photos, &mut updates)["text"],
        "**JPEG bytes** 4, 6"
    );

    let phone = identity(&bridge.dir.join("phone"))
        .unwrap()
        .public()
        .to_string();
    let grant = bridge.dir.join("phones").join(phone);
    updates.frames.clear();
    updates.revoke = Some(grant.clone());
    let result = stream(&bridge, &chat, &mut updates);
    assert!(!grant.exists());
    assert!(result["error"].is_string() && result.get("text").is_none());
    assert_eq!(
        updates.frames,
        vec![json!({"type":"delta","text":"Starting the answer."})]
    );
}

fn jpeg(size: usize) -> String {
    let mut bytes = vec![0; size];
    bytes[..3].copy_from_slice(&[0xff, 0xd8, 0xff]);
    bytes[size - 2..].copy_from_slice(&[0xff, 0xd9]);
    format!("data:image/jpeg;base64,{}", STANDARD.encode(bytes))
}

#[test]
fn one_time_pair_and_phone_bound_session() {
    let scope = "ed".repeat(32);
    let bridge = Bridge::start(&scope);
    let history = json!({"type":"history"});
    assert!(bridge.call("a", &history)["error"].is_string());
    let expired = bridge.issue();
    let file = bridge.dir.join("pending.json");
    let mut pending: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
    pending["expires"] = json!(0);
    fs::write(&file, pending.to_string()).unwrap();
    assert!(bridge.call("a", &expired)["error"].is_string());
    let replaced = bridge.issue();
    // The terminal and Mac window use uppercase hex for denser encoding.
    let mut pair = bridge.issue();
    pair["token"] = json!(pair["token"].as_str().unwrap().to_ascii_uppercase());
    let address = bridge.address.to_ascii_uppercase();
    assert!(bridge.call("a", &replaced)["error"].is_string());
    let (a, b) = std::thread::scope(|s| {
        let first = s.spawn(|| call(&bridge.dir.join("a"), &address, &pair));
        let second = call(&bridge.dir.join("b"), &address, &pair);
        (first.join().unwrap(), second)
    });
    assert_ne!(a["ok"] == true, b["ok"] == true);
    let (phone, other) = if a["ok"] == true {
        ("a", "b")
    } else {
        ("b", "a")
    };
    let ok = json!({"ok":true});
    assert!(bridge.call(phone, &pair)["error"].is_string());
    assert!(bridge.call(other, &history)["error"].is_string());
    let profile = json!({"type":"identity"});
    assert!(bridge.call(other, &profile)["error"].is_string());
    assert_eq!(bridge.call(phone, &profile), json!({"label":"Atlas"}));
    let capability = "ad".repeat(32);
    let push = json!({"type":"push","capability":capability.to_ascii_uppercase()});
    assert!(bridge.call(other, &push)["error"].is_string());
    assert_eq!(bridge.call(phone, &push), ok);
    let path = bridge.dir.join(phone);
    let public = identity(&path).unwrap().public().to_string();
    let grant = bridge.dir.join("phones").join(&public);
    #[cfg(unix)]
    for private in [&path, &bridge.dir.join("identity"), &grant] {
        assert_eq!(
            fs::metadata(private).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }
    assert_eq!(
        fs::read_to_string(&grant).unwrap(),
        format!("{scope}:{capability}")
    );
    let rotated = "be".repeat(32);
    let refresh = json!({"type":"push","capability":rotated});
    assert_eq!(bridge.call(phone, &refresh), ok);
    assert_eq!(bridge.call(phone, &refresh), ok);
    assert_eq!(
        fs::read_to_string(&grant).unwrap(),
        format!("{scope}:{rotated}")
    );
    let chat = json!({"type":"chat","text":"こんにちは\n*world* 🌍"});
    let reply = bridge.call(phone, &chat);
    assert_eq!(reply["text"], "**Echo** こんにちは\n*world* 🌍");
    let alert_id = reply["alertId"].as_str().unwrap();
    assert_eq!(
        bridge.call(phone, &history),
        json!({"messages":[
            {"role":"user","text":chat["text"]},{"role":"assistant","text":"**Echo** こんにちは\n*world* 🌍"}
        ]})
    );
    assert_eq!(bridge.call(other, &bridge.issue()), ok);
    assert_eq!(bridge.call(other, &history), json!({"messages":[]}));
    let disable = json!({"type":"push","capability":""});
    assert_eq!(bridge.call(phone, &disable), ok);
    assert!(fs::read(&grant).unwrap().is_empty());
    let image = jpeg(2 * 1024 * 1024);
    assert_eq!(
        bridge.call(phone, &json!({"type":"chat","text":"","image":image}))["text"],
        "**JPEG bytes** 2097152"
    );
    let photo_history = bridge.call(phone, &history);
    assert_eq!(photo_history["messages"][2]["text"], "[Image]");
    let question =
        json!({"type":"chat","text":"Read the sign","image":"data:image/jpeg;base64,/9j/2Q=="});
    assert_eq!(bridge.call(phone, &question)["text"], "**JPEG bytes** 4");
    assert_eq!(
        bridge.call(phone, &history)["messages"][4]["text"],
        "Read the sign"
    );
    // Cross the old native, Iroh and socket ceilings with exactly 4 MiB of JPEGs.
    let images = [jpeg(4), image, jpeg(1_048_572), jpeg(1_048_576)];
    let photos = json!({"type":"photos","text":"Compare","images":images});
    let reply = bridge.call(phone, &photos);
    assert_eq!(reply["text"], "**JPEG bytes** 4, 2097152, 1048572, 1048576");
    let after = bridge.call(phone, &history);
    let messages = after["messages"].as_array().unwrap();
    assert_eq!(messages.len(), 8);
    assert_eq!(messages[6]["text"], "Compare");
    let refs = messages[6]["images"].as_array().unwrap();
    assert_eq!(refs.len(), images.len());
    for (id, original) in refs.iter().zip(&images) {
        let fetch = json!({"type":"image","id":id});
        assert_eq!(bridge.call(phone, &fetch)["image"], *original);
        assert!(bridge.call(other, &fetch)["error"].is_string());
    }
    let picture = bridge.call(phone, &json!({"type":"chat","text":"Show me"}));
    assert_eq!(picture["text"], "");
    let fetch = json!({"type":"image","id":picture["images"][0]});
    assert_eq!(
        bridge.call(phone, &fetch)["image"],
        "data:image/jpeg;base64,/9j/2Q=="
    );
    assert_eq!(
        bridge.call(phone, &history)["messages"][9]["images"],
        picture["images"]
    );
    assert_eq!(
        messages[7],
        json!({"role":"assistant","text":reply["text"]})
    );
    std::thread::sleep(Duration::from_millis(50));
    assert_eq!(
        fs::read_to_string(bridge.dir.join("notifications")).unwrap(),
        format!("{rotated} {alert_id} **Echo** こんにちは\n*world* 🌍\n")
    );
    bridge.cli(&["revoke", &public]);
    assert!(bridge.call(phone, &fetch)["error"].is_string());
    assert!(bridge.call(phone, &push)["error"].is_string());
    assert!(!grant.exists());
    assert!(bridge.call(phone, &history)["error"].is_string());
    assert_eq!(bridge.call(other, &history), json!({"messages":[]}));
}

#[test]
fn same_phone_receives_distinct_alerts_with_and_without_transcript_events() {
    let main = Bridge::launch("", "main");
    let other = Bridge::launch("", "second");
    let phone = main.dir.join("phone");
    for (bridge, text, capability) in [
        (&main, "First", "ab".repeat(32)),
        (&other, "Second", "cd".repeat(32)),
    ] {
        let send = |request: &Value| call(&phone, &bridge.address, request);
        assert_eq!(send(&bridge.issue()), json!({"ok":true}));
        assert_eq!(
            send(&json!({"type":"push","capability":capability})),
            json!({"ok":true})
        );
        let reply = send(&json!({"type":"chat","text":text}));
        let id = reply["alertId"].as_str().unwrap();
        let alerts = bridge.dir.join("notifications");
        for _ in 0..100 {
            if fs::metadata(&alerts).is_ok_and(|file| file.len() > 0) {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        // Parsing a single JSON value also rejects duplicate RPC/transcript sends.
        let sent: Value = serde_json::from_slice(&fs::read(alerts).unwrap()).unwrap();
        assert_eq!(sent["auth"], format!("Bearer {capability}"));
        assert_eq!(sent["text"], format!("**Echo** {text}"));
        assert!(sent["ref"].as_str().unwrap().starts_with(&format!("{id}.")));
    }
}

#[test]
fn explicit_agent_is_bound_at_redemption_and_survives_push_changes() {
    let scope = "ed".repeat(32);
    let bridge = Bridge::start(&scope);
    let ok = json!({"ok":true});
    let info = json!({"type":"identity"});
    let history = json!({"type":"history"});
    let alice = || {
        let qr: Value = serde_json::from_slice(&bridge.cli(&["pair", "--agent", "alice"])).unwrap();
        assert!(qr.get("agentId").is_none());
        json!({"type":"pair","token":qr["token"].as_str().unwrap().to_ascii_uppercase()})
    };
    let pending = bridge.dir.join("pending.json");
    let targeted = alice();
    let mut state: Value = serde_json::from_slice(&fs::read(&pending).unwrap()).unwrap();
    assert_eq!(state["agentId"], "alice");
    state["agentId"] = json!("main");
    fs::write(&pending, state.to_string()).unwrap();
    assert!(bridge.call("a", &targeted)["error"].is_string());

    let targeted = alice();
    let mut forged = targeted.clone();
    forged["agentId"] = json!("main");
    assert!(bridge.call("a", &forged)["error"].is_string());
    assert_eq!(bridge.call("a", &targeted), ok);
    assert!(bridge.call("b", &targeted)["error"].is_string());
    assert_eq!(bridge.call("b", &bridge.issue()), ok);
    assert_eq!(bridge.call("b", &info)["label"], "Atlas");
    let public = identity(&bridge.dir.join("a"))
        .unwrap()
        .public()
        .to_string();
    let grant = bridge.dir.join("phones").join(&public);
    for capability in ["ab".repeat(32), "cd".repeat(32), String::new()] {
        let push = json!({"type":"push","capability":capability});
        assert_eq!(bridge.call("a", &push), ok);
        assert_eq!(bridge.call("a", &info)["label"], "Alice");
        let expected = if capability.is_empty() {
            String::new()
        } else {
            format!("{scope}:{capability}")
        };
        let saved: Value = serde_json::from_slice(&fs::read(&grant).unwrap()).unwrap();
        assert_eq!(saved, json!({"agentId":"alice","push":expected}));
    }
    let chat = json!({"type":"chat","text":"Private"});
    assert_eq!(bridge.call("a", &chat)["text"], "**Echo** Private");
    let original = bridge.call("a", &history);
    assert_eq!(original["messages"].as_array().unwrap().len(), 2);
    assert_eq!(bridge.call("a", &bridge.issue()), ok);
    assert_eq!(bridge.call("a", &info)["label"], "Atlas");
    assert_eq!(bridge.call("a", &history), json!({"messages":[]}));
    assert_eq!(bridge.call("a", &alice()), ok);
    assert_eq!(bridge.call("a", &history), original);
    bridge.cli(&["revoke", &public]);
    assert!(!grant.exists());
    assert!(bridge.call("a", &info)["error"].is_string());
    assert_eq!(bridge.call("b", &info)["label"], "Atlas");
}

#[test]
fn platform_hints_require_redemption_and_never_replace_a_grant() {
    let bridge = Bridge::start("");
    let public = identity(&bridge.dir.join("a"))
        .unwrap()
        .public()
        .to_string();
    let grant = bridge.dir.join("phones").join(&public);
    let ios = grant.with_extension("ios");
    let android = grant.with_extension("android");
    let mut pair = bridge.issue();
    pair["platform"] = json!("../ios");
    assert!(bridge.call("a", &pair)["error"].is_string());
    assert!(!grant.exists() && !ios.exists());
    for kind in [Some("ios"), Some("android"), None, Some("ios")] {
        let mut request = bridge.issue();
        if let Some(platform) = kind {
            request["platform"] = json!(platform);
        }
        assert_eq!(bridge.call("a", &request), json!({"ok":true}));
        assert!(grant.is_file());
        assert_eq!(ios.exists(), kind == Some("ios"));
        assert_eq!(android.exists(), kind == Some("android"));
    }
    bridge.cli(&["revoke", &public]);
    assert!(!grant.exists() && !ios.exists() && !android.exists());
}

#[test]
fn no_push_required_for_pairing_chat_history_or_local_character_changes() {
    let bridge = Bridge::start("");
    let poll = json!({"type":"browser", "client":"cd".repeat(32)});
    assert!(bridge.call("a", &poll)["error"].is_string());
    let ok = json!({"ok":true});
    assert_eq!(bridge.call("a", &bridge.issue()), ok);
    // An unsupported client extension gets an error, never a command or a tight poll loop.
    assert_eq!(
        bridge.call("a", &poll),
        json!({"error":"Unsupported request"})
    );
    let push = json!({"type":"push","capability":"ad".repeat(32)});
    assert!(bridge.call("a", &push)["error"].is_string());
    assert_eq!(
        bridge.call("a", &json!({"type":"push","capability":""})),
        ok
    );
    for companion in ["Ren", "Hiyori", "Sora", "Other"] {
        let chat = json!({"type":"chat","text":"Who are you?","companion":companion});
        assert_eq!(
            bridge.call("a", &chat),
            json!({"text":"**Echo** Who are you?"})
        );
    }
    let chat = json!({"type":"chat","text":"Hello"});
    assert_eq!(bridge.call("a", &chat), json!({"text":"**Echo** Hello"}));
    let history = bridge.call("a", &json!({"type":"history"}));
    assert_eq!(
        history["messages"].as_array().unwrap().last().unwrap()["text"],
        "**Echo** Hello"
    );
    assert!(!bridge.dir.join("notifications").exists());
}

#[test]
fn health_and_failed_revoke_do_not_create_state() {
    let dir = std::env::temp_dir().join(format!("ow-absent-{:016x}", getrandom::u64().unwrap()));
    let health = Command::new(HOST)
        .env_remove("OPENWAIFU_STATE_DIR")
        .arg("health")
        .output()
        .unwrap();
    assert!(health.status.success());
    assert!(health.stdout.starts_with(b"openwaifu-host/2 "));
    let revoke = Command::new(HOST)
        .env("OPENWAIFU_STATE_DIR", &dir)
        .args(["revoke", &"ab".repeat(32)])
        .output()
        .unwrap();
    assert!(!revoke.status.success());
    assert!(!dir.exists());
}

#[test]
fn codex_failure_after_pairing_preserves_history_and_grant() {
    let bridge = Bridge::start("");
    let chat = json!({"type":"chat","text":"hello"});
    let history = json!({"type":"history"});
    assert_eq!(bridge.call("phone", &bridge.issue()), json!({"ok":true}));
    assert_eq!(bridge.call("phone", &chat)["text"], "**Echo** hello");
    let before = bridge.call("phone", &history);
    assert_eq!(before["messages"].as_array().unwrap().len(), 2);
    assert_eq!(bridge.call("phone", &bridge.issue()), json!({"ok":true}));
    let reply = stream(
        &bridge,
        &json!({"type":"chat","text":"Simulate Codex failure"}),
        &mut Updates::default(),
    );
    assert!(reply["error"].is_string());
    assert_eq!(bridge.call("phone", &history), before);
    assert_eq!(bridge.call("phone", &chat)["text"], "**Echo** hello");
}
