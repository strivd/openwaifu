use crate::Companion;
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use iroh::{
    Endpoint, EndpointAddr, EndpointId, SecretKey,
    endpoint::{ConnectOptions, ConnectWithOptsError, presets},
};
use serde::{Deserialize, Serialize};
use serde_json::json;
#[cfg(unix)]
use std::os::unix::fs::OpenOptionsExt;
use std::{
    ffi::{CStr, CString, c_char, c_void},
    fs,
    io::{Read, Write},
    net::SocketAddr,
    path::Path,
    sync::OnceLock,
    time::Duration,
};
use tokio::{
    io::{AsyncBufRead, AsyncBufReadExt, AsyncReadExt, BufReader},
    runtime::Runtime,
    sync::Mutex,
    time::timeout,
};

pub const ALPN: &[u8] = b"openwaifu/1";
pub const STREAM_ALPN: &[u8] = b"openwaifu/2";
// 4 MiB of JPEGs expands to just over 5.33 MiB, plus escaped text and JSON.
pub const REQUEST_LIMIT: usize = 6 * 1024 * 1024;
pub const RESPONSE_LIMIT: usize = 4 * 1024 * 1024;
const IMAGE_LIMIT: usize = 2 * 1024 * 1024;
const IMAGES_LIMIT: usize = 4 * 1024 * 1024;
const IMAGE_COUNT_LIMIT: usize = 4;

// Both ends check bounds. Only the final envelope may carry a full-sized
// reply. Limit total previews as well as their individual size and count.
const UPDATE_LIMIT: usize = 64 * 1024;
const FINAL_FRAME_LIMIT: usize = RESPONSE_LIMIT + 32;

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase", deny_unknown_fields)]
enum ReplyFrame {
    Status { text: String },
    Delta { text: String },
    Answer { text: String },
    Final { reply: serde_json::Value },
}

#[derive(Default)]
pub struct ReplyStream {
    count: usize,
    bytes: usize,
}

impl ReplyStream {
    /// Read one LF-terminated frame. Forward only the validated updates.
    /// The caller delivers the terminal result through the usual reply path.
    pub async fn next(
        &mut self,
        input: &mut (impl AsyncBufRead + Unpin),
        line: &mut Vec<u8>,
    ) -> Result<Option<serde_json::Value>> {
        line.clear();
        input
            .take((FINAL_FRAME_LIMIT + 1) as u64)
            .read_until(b'\n', line)
            .await?;
        ensure!(
            line.last() == Some(&b'\n'),
            "Incomplete or oversized stream frame"
        );
        match serde_json::from_slice(line).context("Invalid stream frame")? {
            ReplyFrame::Final { reply } => {
                ensure!(
                    reply.is_object() && serde_json::to_vec(&reply)?.len() <= RESPONSE_LIMIT,
                    "Invalid final reply"
                );
                Ok(Some(reply))
            }
            ReplyFrame::Status { text }
            | ReplyFrame::Delta { text }
            | ReplyFrame::Answer { text } => {
                self.count += 1;
                self.bytes += line.len() - 1;
                ensure!(
                    line.len() <= UPDATE_LIMIT + 1
                        && self.count <= 1024
                        && self.bytes <= RESPONSE_LIMIT,
                    "Too many or oversized updates"
                );
                ensure!(!text.contains('\0'), "Invalid text update");
                Ok(None)
            }
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct BrowserReply {
    id: String,
    data: serde_json::Value,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "type", rename_all = "lowercase", deny_unknown_fields)]
pub enum Request {
    Pair {
        token: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        platform: Option<String>,
    },
    Chat {
        text: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        companion: Option<Companion>,
        #[serde(skip_serializing_if = "Option::is_none")]
        image: Option<String>,
    },
    Photos {
        text: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        companion: Option<Companion>,
        images: Vec<String>,
    },
    History {},
    Image {
        id: String,
    },
    Identity {},
    Browser {
        client: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reply: Option<BrowserReply>,
        #[serde(default)]
        disconnect: bool,
    },
    Push {
        capability: String,
    },
}

pub fn is_hex_id(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

fn validate_prompt(text: &str, images: &[String]) -> Result<()> {
    ensure!(
        text.chars().count() <= 16_000,
        "Text exceeds 16000 characters"
    );
    ensure!(
        !text.trim().is_empty() || !images.is_empty(),
        "Empty prompt"
    );
    let mut total = 0;
    for image in images {
        let encoded = image
            .strip_prefix("data:image/jpeg;base64,")
            .context("Expected a JPEG data URL")?;
        let bytes = STANDARD.decode(encoded).context("Invalid JPEG base64")?;
        ensure!(bytes.len() <= IMAGE_LIMIT, "Image exceeds 2 MiB");
        ensure!(
            bytes.starts_with(&[0xff, 0xd8, 0xff]) && bytes.ends_with(&[0xff, 0xd9]),
            "Invalid JPEG"
        );
        total += bytes.len();
        ensure!(total <= IMAGES_LIMIT, "Images exceed 4 MiB");
    }
    Ok(())
}

impl Request {
    pub fn parse(input: &[u8]) -> Result<Self> {
        ensure!(input.len() <= REQUEST_LIMIT, "Request too large");
        let request: Self = serde_json::from_slice(input).context("Invalid OpenWaifu request")?;
        match &request {
            Self::Pair { token, platform } => {
                ensure!(is_hex_id(token), "Invalid pairing token");
                ensure!(
                    matches!(platform.as_deref(), None | Some("ios" | "android")),
                    "Invalid phone platform"
                );
            }
            Self::Chat { text, image, .. } => validate_prompt(text, image.as_slice())?,
            Self::Photos { text, images, .. } => {
                ensure!(
                    (2..=IMAGE_COUNT_LIMIT).contains(&images.len()),
                    "Expected 2 to 4 photos"
                );
                validate_prompt(text, images)?;
            }
            Self::Push { capability } => ensure!(
                capability.is_empty() || is_hex_id(capability),
                "Invalid push capability"
            ),
            Self::Image { id } => ensure!(is_hex_id(id), "Invalid image ID"),
            Self::History {} | Self::Identity {} => {}
            Self::Browser {
                client,
                reply,
                disconnect,
            } => {
                ensure!(
                    is_hex_id(client) && input.len() <= 128 * 1024,
                    "Invalid browser request"
                );
                if let Some(reply) = reply {
                    ensure!(
                        !disconnect && reply.id.len() == 36 && reply.data.is_object(),
                        "Invalid browser result"
                    );
                }
            }
        }
        Ok(request)
    }
}

// The first push registration and history refresh can race the first chat.
pub fn identity(path: &Path) -> Result<SecretKey> {
    let mut options = fs::OpenOptions::new();
    #[cfg(unix)]
    options.mode(0o600);
    let mut file = options
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(path)?;
    file.lock()?;
    match file.metadata()?.len() {
        0 => {
            let key = SecretKey::generate();
            file.write_all(&key.to_bytes())?;
            file.sync_all()?;
            Ok(key)
        }
        32 => {
            let mut bytes = [0u8; 32];
            file.read_exact(&mut bytes)?;
            Ok(SecretKey::from_bytes(&bytes))
        }
        _ => anyhow::bail!("Invalid local identity file"),
    }
}

// A numeric loopback hint is useful for fully offline integration tests. Neither
// endpoint registers with a relay, publishes an address, or uses DNS in this mode.
pub fn endpoint_builder(local: bool) -> Result<iroh::endpoint::Builder> {
    if local {
        Ok(Endpoint::builder(presets::Minimal)
            .relay_mode(iroh::RelayMode::Disabled)
            .clear_ip_transports()
            .bind_addr("127.0.0.1:0")?)
    } else {
        Ok(Endpoint::builder(presets::N0))
    }
}

// Share one endpoint across simultaneous mobile calls so they don't compete
// for the same identity's relay connection.
async fn client(key: SecretKey, local: bool) -> Result<Endpoint> {
    static CLIENT: Mutex<Option<(bool, Endpoint)>> = Mutex::const_new(None);
    let mut cached = CLIENT.lock().await;
    if let Some((mode, endpoint)) = cached.as_ref()
        && *mode == local
        && endpoint.id() == key.public()
    {
        return Ok(endpoint.clone());
    }
    let endpoint = endpoint_builder(local)?.secret_key(key).bind().await?;
    *cached = Some((local, endpoint.clone()));
    Ok(endpoint)
}

// A freshly created agent may not have published its address when the QR is
// scanned. Retry only discovery, before a stream or token can reach the host.
async fn discover<T, F, Fut>(pairing: bool, mut connect: F) -> Result<T, ConnectWithOptsError>
where
    F: FnMut() -> Fut,
    Fut: Future<Output = Result<T, ConnectWithOptsError>>,
{
    if pairing {
        for delay in [1, 2, 4] {
            match connect().await {
                Err(ConnectWithOptsError::NoAddress { .. }) => {
                    tokio::time::sleep(Duration::from_secs(delay)).await;
                }
                other => return other,
            }
        }
    }
    connect().await
}

async fn send(
    key: SecretKey,
    address: &str,
    pairing: bool,
    request: &[u8],
    update: Option<&dyn Fn(&CStr)>,
) -> Result<String> {
    let (id, hint) = match address.split_once('@') {
        Some((id, hint)) => (
            id,
            Some(hint.parse::<SocketAddr>().context("Invalid host address")?),
        ),
        None => (address, None),
    };
    ensure!(is_hex_id(id), "Invalid host ID");
    let mut remote = EndpointAddr::new(id.to_ascii_lowercase().parse::<EndpointId>()?);
    if let Some(addr) = hint {
        remote = remote.with_ip_addr(addr);
    }
    let endpoint = client(key, hint.is_some_and(|addr| addr.ip().is_loopback())).await?;
    // Negotiate before uploading. A legacy peer gets its original request
    // exactly once, with no probe, reconnect, or resend on failure.
    let (alpn, options) = if update.is_some() {
        (
            STREAM_ALPN,
            ConnectOptions::new().with_additional_alpns(vec![ALPN.to_vec()]),
        )
    } else {
        (ALPN, ConnectOptions::new())
    };
    let conn = timeout(Duration::from_secs(20), async {
        let connecting = discover(pairing && hint.is_none(), || {
            endpoint.connect_with_opts(remote.clone(), alpn, options.clone())
        })
        .await?;
        Ok::<_, anyhow::Error>(connecting.await?)
    })
    .await
    .context("Timed out connecting to OpenWaifu")??;
    let (mut tx, mut rx) = conn.open_bi().await?;
    // A legacy host can reply with its size error and stop reading before
    // the upload finishes. Keep that rejection, but never accept a partial send.
    let (sent, response) = tokio::join!(
        async {
            tx.write_all(request).await?;
            tx.finish()?;
            Ok::<_, anyhow::Error>(())
        },
        async {
            if conn.alpn() == STREAM_ALPN {
                let notify = update.context("Unexpected stream")?;
                let mut input = BufReader::new(rx);
                let mut frames = ReplyStream::default();
                let mut line = Vec::new();
                loop {
                    if let Some(reply) = frames.next(&mut input, &mut line).await? {
                        ensure!(
                            input.fill_buf().await?.is_empty(),
                            "Unexpected data after final reply"
                        );
                        break Ok::<_, anyhow::Error>(serde_json::to_vec(&reply)?);
                    }
                    // Convert the LF to a NUL in place. The callback may
                    // borrow the line only until it returns.
                    *line.last_mut().unwrap() = 0;
                    notify(CStr::from_bytes_with_nul(&line)?);
                }
            } else {
                Ok(rx.read_to_end(RESPONSE_LIMIT).await?)
            }
        }
    );
    let response = response?;
    let value: serde_json::Value =
        serde_json::from_slice(&response).context("Invalid host reply")?;
    ensure!(value.is_object(), "Invalid host reply");
    if !value["error"].is_string() {
        sent?;
    }
    Ok(String::from_utf8(response)?)
}

/// Make one synchronous OpenWaifu request. Run off the UI thread.
///
/// # Safety
/// Each non-null pointer must reference a valid NUL-terminated UTF-8 string
/// until this call returns. Release the returned JSON with openwaifu_free.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn openwaifu_call(
    path: *const c_char,
    host: *const c_char,
    request: *const c_char,
) -> *mut c_char {
    unsafe { openwaifu_call_stream(path, host, request, None, std::ptr::null_mut()) }
}

/// Same lifetime and ownership as openwaifu_call. The callback runs on
/// the calling thread and may only borrow the update string.
///
/// # Safety
/// The input strings and optional callback context must remain valid until
/// this call returns. The callback must not unwind or reenter the runtime.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn openwaifu_call_stream(
    path: *const c_char,
    host: *const c_char,
    request: *const c_char,
    callback: Option<extern "C" fn(*mut c_void, *const c_char)>,
    context: *mut c_void,
) -> *mut c_char {
    static RUNTIME: OnceLock<std::io::Result<Runtime>> = OnceLock::new();
    let result = std::panic::catch_unwind(|| -> Result<String> {
        ensure!(
            !path.is_null() && !host.is_null() && !request.is_null(),
            "Missing argument"
        );
        let path = Path::new(unsafe { CStr::from_ptr(path) }.to_str()?);
        let host = unsafe { CStr::from_ptr(host) }.to_str()?;
        let request = unsafe { CStr::from_ptr(request) }.to_bytes();
        let parsed = Request::parse(request)?;
        let notify = |line: &CStr| {
            if let Some(callback) = callback {
                callback(context, line.as_ptr());
            }
        };
        let update = (callback.is_some()
            && matches!(parsed, Request::Chat { .. } | Request::Photos { .. }))
        .then_some(&notify as &dyn Fn(&CStr));
        let seconds = match parsed {
            Request::Browser { .. } => 40,
            Request::Identity {} => 12,
            Request::Image { .. } => 45,
            _ => 155,
        };
        let pairing = matches!(parsed, Request::Pair { .. });
        drop(parsed);
        let key = identity(path).context("Cannot open phone identity")?;
        let runtime = RUNTIME
            .get_or_init(|| {
                tokio::runtime::Builder::new_multi_thread()
                    .worker_threads(2)
                    .enable_all()
                    .build()
            })
            .as_ref()
            .map_err(|_| anyhow::anyhow!("Cannot start Iroh runtime"))?;
        runtime.block_on(async {
            timeout(
                Duration::from_secs(seconds),
                send(key, host, pairing, request, update),
            )
            .await
            .context("OpenWaifu request timed out")?
        })
    })
    .unwrap_or_else(|_| Err(anyhow::anyhow!("Iroh runtime failed")));
    let reply = result.unwrap_or_else(|e| json!({"error":e.to_string()}).to_string());
    CString::new(reply)
        .expect("JSON cannot contain a raw NUL")
        .into_raw()
}

/// # Safety
/// Pass null or an unfreed pointer returned by openwaifu_call exactly once.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn openwaifu_free(ptr: *mut c_char) {
    if !ptr.is_null() {
        drop(unsafe { CString::from_raw(ptr) });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn jpeg(size: usize) -> String {
        let mut bytes = vec![0; size];
        bytes[..3].copy_from_slice(&[0xff, 0xd8, 0xff]);
        bytes[size - 2..].copy_from_slice(&[0xff, 0xd9]);
        format!("data:image/jpeg;base64,{}", STANDARD.encode(bytes))
    }

    #[tokio::test]
    async fn stream_requires_bounded_complete_typed_frames() {
        let mut frames = ReplyStream::default();
        let mut line = vec![];
        let mut stream = &b"{\"type\":\"status\",\"text\":\"Reading\"}\n{\"type\":\"final\",\"reply\":{\"text\":\"OK\"}}\n"[..];
        assert!(frames.next(&mut stream, &mut line).await.unwrap().is_none());
        assert_eq!(
            frames.next(&mut stream, &mut line).await.unwrap(),
            Some(json!({"text":"OK"}))
        );
        for invalid in [
            r#"{"type":"status","text":"incomplete"}"#.to_string(),
            format!("{}\n", json!({"type":"status","text":false})),
            format!("{}\n", json!({"type":"thinking","text":"hidden"})),
            format!(
                "{}\n",
                json!({"type":"delta","text":"preview","raw":"hidden"})
            ),
            format!(
                "{}\n",
                json!({"type":"answer","text":"x".repeat(UPDATE_LIMIT)})
            ),
            format!("{}\n", json!({"type":"final","reply":"wrong"})),
            format!(
                "{}\n",
                json!({"type":"final","reply":{"text":"x".repeat(RESPONSE_LIMIT)}})
            ),
        ] {
            assert!(
                frames
                    .next(&mut invalid.as_bytes(), &mut line)
                    .await
                    .is_err()
            );
        }
        frames.bytes = RESPONSE_LIMIT;
        let update = b"{\"type\":\"delta\",\"text\":\"\"}\n";
        assert!(frames.next(&mut &update[..], &mut line).await.is_err());
        frames.bytes = 0;
        frames.count = 1024;
        assert!(frames.next(&mut &update[..], &mut line).await.is_err());
    }

    #[tokio::test]
    async fn only_pairing_retries_missing_addresses() -> Result<()> {
        // No relay or DNS. The first lookup has no address, then the agent
        // becomes discoverable. A self-connection must always fail immediately.
        let endpoint = endpoint_builder(true)?.bind().await?;
        let host = endpoint_builder(true)?
            .alpns(vec![ALPN.to_vec()])
            .bind()
            .await?;
        let remote = host.id();
        let mut attempts = 0;
        let result = discover(false, || {
            attempts += 1;
            endpoint.connect_with_opts(remote, ALPN, ConnectOptions::new())
        })
        .await;
        assert!(matches!(
            result,
            Err(ConnectWithOptsError::NoAddress { .. })
        ));
        assert_eq!(attempts, 1);

        attempts = 0;
        let result = discover(true, || {
            attempts += 1;
            let mut addr = EndpointAddr::new(remote);
            if attempts > 1 {
                addr = addr.with_ip_addr(host.bound_sockets()[0]);
            }
            endpoint.connect_with_opts(addr, ALPN, ConnectOptions::new())
        })
        .await?;
        let accept = async { host.accept().await.unwrap().await };
        tokio::try_join!(result, accept)?;
        assert_eq!(attempts, 2);

        attempts = 0;
        let result = discover(true, || {
            attempts += 1;
            endpoint.connect_with_opts(endpoint.id(), ALPN, ConnectOptions::new())
        })
        .await;
        assert!(matches!(
            result,
            Err(ConnectWithOptsError::SelfConnect { .. })
        ));
        assert_eq!(attempts, 1);
        Ok(())
    }

    #[tokio::test]
    async fn new_client_negotiates_one_request_with_old_host() -> Result<()> {
        let host = endpoint_builder(true)?
            .alpns(vec![ALPN.to_vec()])
            .bind()
            .await?;
        let address = format!("{}@{}", host.id(), host.bound_sockets()[0]);
        let request = br#"{"type":"chat","text":"Hello"}"#;
        let reply = r#"{"text":"First","images":[]}"#;
        let respond = async {
            let conn = host.accept().await.unwrap().await?;
            assert_eq!(conn.alpn(), ALPN);
            let (mut tx, mut rx) = conn.accept_bi().await?;
            assert_eq!(rx.read_to_end(REQUEST_LIMIT).await?, request);
            tx.write_all(reply.as_bytes()).await?;
            tx.finish()?;
            let _ = tx.stopped().await;
            Ok::<_, anyhow::Error>(())
        };
        let (received, _) = tokio::try_join!(
            send(
                SecretKey::generate(),
                &address,
                false,
                request,
                Some(&|_| panic!("unexpected update"))
            ),
            respond
        )?;
        assert_eq!(received, reply);
        Ok(())
    }

    #[test]
    fn validate_schema_and_limits() {
        let valid = |value: serde_json::Value| Request::parse(value.to_string().as_bytes()).is_ok();
        assert!(valid(json!({"type":"chat","text":"🌎".repeat(16000)})));
        assert!(valid(json!({"type":"chat","text":"Hi","companion":"Ren"})));
        assert!(!valid(json!({"type":"chat","text":"Hi","companion":{}})));
        for key in ["agentId", "model", "provider", "extraSystemPrompt"] {
            assert!(!valid(json!({"type":"chat","text":"Hi",key:"override"})));
        }
        assert!(!valid(json!({"type":"chat","text":"🌎".repeat(16001)})));
        assert!(!valid(json!({"type":"chat","text":"  "})));
        assert!(!valid(json!({"type":"history","phone":"a".repeat(64)})));
        assert!(valid(json!({"type":"image","id":"a".repeat(64)})));
        assert!(!valid(json!({"type":"image","id":"../photo.jpg"})));
        assert!(!valid(
            json!({"type":"image","id":"a".repeat(64),"url":"file:///image"})
        ));
        assert!(valid(json!({"type":"identity"})));
        assert!(!valid(json!({"type":"identity","agentId":"other"})));
        assert!(!valid(
            json!({"type":"chat","text":"x","sessionKey":"agent:main:main"})
        ));
        assert!(valid(json!({"type":"push","capability":""})));
        assert!(!valid(json!({"type":"push","capability":"a".repeat(63)})));
        assert!(!valid(json!({"type":"pair","token":"q".repeat(64)})));
        for image in [
            "https://example.invalid/image.jpg",
            "data:image/png;base64,AAAA",
            "data:image/jpeg;base64,+not+base64",
            "data:image/jpeg;base64,AAAA",
        ] {
            assert!(!valid(json!({"type":"chat","text":"x","image":image})));
        }
        let image = jpeg(IMAGE_LIMIT + 1);
        let request = json!({"type":"chat","text":"x","image":image}).to_string();
        assert_eq!(
            Request::parse(request.as_bytes())
                .err()
                .unwrap()
                .to_string(),
            "Image exceeds 2 MiB"
        );
    }

    #[test]
    fn photos_require_two_to_four_jpegs_and_never_mix_with_chat() {
        let valid = |value: serde_json::Value| Request::parse(value.to_string().as_bytes()).is_ok();
        let image = jpeg(4);
        let images = [jpeg(5), image.clone()];
        assert!(valid(json!({"type":"photos","text":"", "images":images})));
        assert!(valid(
            json!({"type":"photos","text":"Hi","images":images,"companion":"Ren"})
        ));
        for count in [0, 1, 5] {
            assert!(!valid(
                json!({"type":"photos","text":"Hi","images":vec![&image; count]})
            ));
        }
        for invalid in [
            "",
            "data:image/png;base64,/9j/2Q==",
            "data:image/jpeg;base64,/9j/2R==",
            "data:image/jpeg;base64,/9j/AA==",
        ] {
            assert!(!valid(
                json!({"type":"photos","text":"Hi","images":[image,invalid]})
            ));
        }
        assert!(!valid(json!({"type":"chat","text":"Hi","images":images})));
        assert!(!valid(
            json!({"type":"photos","text":"Hi","image":image,"images":images})
        ));
        assert!(!valid(
            json!({"type":"photos","text":"Hi","model":"override","images":images})
        ));
        assert!(!valid(
            json!({"type":"photos","text":"a".repeat(16001),"images":images})
        ));
    }

    #[test]
    fn photos_use_decoded_size_limits_and_a_bounded_wire_frame() {
        let request = |images: &[String]| {
            json!({
                "type":"photos", "text":"\u{1}".repeat(16000), "images":images,
            })
            .to_string()
        };
        let mut images = [jpeg(IMAGE_LIMIT), jpeg(IMAGE_LIMIT - 9), jpeg(5), jpeg(4)];
        let full = request(&images);
        assert!(full.len() > 4 * 1024 * 1024 && full.len() < REQUEST_LIMIT);
        assert!(Request::parse(full.as_bytes()).is_ok());
        images[3] = jpeg(5);
        assert_eq!(
            Request::parse(request(&images).as_bytes())
                .err()
                .unwrap()
                .to_string(),
            "Images exceed 4 MiB"
        );
        let oversized = request(&[jpeg(4), jpeg(IMAGE_LIMIT + 1)]);
        assert_eq!(
            Request::parse(oversized.as_bytes())
                .err()
                .unwrap()
                .to_string(),
            "Image exceeds 2 MiB"
        );
        assert_eq!(
            Request::parse(&vec![b' '; REQUEST_LIMIT + 1])
                .err()
                .unwrap()
                .to_string(),
            "Request too large"
        );
    }

    #[tokio::test]
    async fn legacy_host_can_reject_before_the_upload_finishes() -> Result<()> {
        let host = endpoint_builder(true)?
            .alpns(vec![ALPN.to_vec()])
            .bind()
            .await?;
        let address = format!("{}@{}", host.id(), host.bound_sockets()[0]);
        let reject = async {
            let conn = host.accept().await.unwrap().await?;
            let (mut tx, mut rx) = conn.accept_bi().await?;
            assert!(rx.read_to_end(3 * 1024 * 1024).await.is_err());
            tx.write_all(br#"{"error":"Request too large, incomplete or phone not paired"}"#)
                .await?;
            tx.finish()?;
            let _ = tx.stopped().await;
            Ok::<_, anyhow::Error>(())
        };
        let image = jpeg(IMAGE_LIMIT);
        let frame = json!({"type":"photos","text":"Hi","images":[image,image]}).to_string();
        let (reply, _) = tokio::try_join!(
            send(
                SecretKey::generate(),
                &address,
                false,
                frame.as_bytes(),
                Some(&|_| panic!("legacy host sent an update"))
            ),
            reject
        )?;
        assert_eq!(
            reply,
            r#"{"error":"Request too large, incomplete or phone not paired"}"#
        );
        Ok(())
    }

    #[test]
    fn null_input_returns_owned_error_json() {
        unsafe {
            let ptr = openwaifu_call(std::ptr::null(), std::ptr::null(), std::ptr::null());
            let value: serde_json::Value =
                serde_json::from_slice(CStr::from_ptr(ptr).to_bytes()).unwrap();
            openwaifu_free(ptr);
            openwaifu_free(std::ptr::null_mut());
            assert!(value["error"].is_string());
        }
    }
}
