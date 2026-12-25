use anyhow::{Context, Result, ensure};
use data_encoding::HEXLOWER;
use iroh::{
    EndpointId,
    endpoint::{Connection, SendStream},
};
use openwaifu_iroh::{
    ALPN, REQUEST_LIMIT, RESPONSE_LIMIT, ReplyStream, Request, STREAM_ALPN, endpoint_builder,
    identity, is_hex_id,
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::{
    env, fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    sync::Semaphore,
    time::timeout,
};

const PAIR_LIFETIME: u64 = 300;

fn now() -> Result<u64> {
    Ok(SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs())
}

fn private_file() -> fs::OpenOptions {
    let mut options = fs::OpenOptions::new();
    options.create(true).write(true);
    #[cfg(unix)]
    options.mode(0o600);
    options
}

// Cross-process lock shared by the Gateway, CLI and any concurrent redemptions.
// Never hold it over a network operation or an await.
fn lock(dir: &Path) -> Result<fs::File> {
    let file = private_file()
        .truncate(false)
        .open(dir.join("state.lock"))?;
    file.lock()?;
    Ok(file)
}

fn replace(path: &Path, data: &[u8]) -> Result<()> {
    let temp = path.with_extension("tmp");
    let mut file = private_file().truncate(true).open(&temp)?;
    file.write_all(data)?;
    file.sync_all()?;
    fs::rename(temp, path)?;
    Ok(())
}

fn check_agent(id: &str) -> Result<()> {
    ensure!(
        (1..=64).contains(&id.len())
            && id.as_bytes()[0].is_ascii_alphanumeric()
            && id
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-'),
        "Invalid agent ID"
    );
    Ok(())
}

// Bind the selection to the token so an older host cannot silently redeem a
// targeted code for the default agent. Plain codes keep the original digest.
fn digest(token: &str, agent: Option<&str>) -> String {
    let mut hash = Sha256::new();
    if let Some(id) = agent {
        hash.update(id);
        hash.update(b":");
    }
    hash.update(token.to_ascii_lowercase());
    HEXLOWER.encode(&hash.finalize())
}

fn issue(dir: &Path, host: EndpointId, agent: Option<&str>) -> Result<Value> {
    if let Some(id) = agent {
        check_agent(id)?;
    }
    let _guard = lock(dir)?;
    let mut bytes = [0; 32];
    getrandom::fill(&mut bytes).map_err(|_| anyhow::anyhow!("Cannot generate pairing secret"))?;
    let token = HEXLOWER.encode(&bytes);
    let expires = now()? + PAIR_LIFETIME;
    let mut pending =
        json!({"digest":digest(&token, agent), "expires":expires, "host":host.to_string()});
    if let Some(id) = agent {
        pending["agentId"] = json!(id);
    }
    replace(&dir.join("pending.json"), pending.to_string().as_bytes())?;
    // A v1 profile hint only. Each side independently configures its own relay.
    Ok(
        json!({"v":1, "host":host.to_string(), "token":token, "expires":expires, "push":1, "device":1}),
    )
}

// Keep the route and push credential in one atomically replaced file. Existing
// unpinned grants, including those used by other bridges, retain their format.
#[derive(serde::Serialize, serde::Deserialize)]
struct PinnedGrant {
    #[serde(rename = "agentId")]
    agent_id: String,
    push: String,
}

fn read_grant(path: &Path) -> Result<(Option<String>, String)> {
    let value = fs::read_to_string(path)?;
    let (agent, push) = if value.starts_with('{') {
        let grant: PinnedGrant = serde_json::from_str(&value)?;
        check_agent(&grant.agent_id)?;
        (Some(grant.agent_id), grant.push)
    } else {
        (None, value)
    };
    ensure!(
        push.is_empty()
            || is_hex_id(&push)
            || push
                .split_once(':')
                .is_some_and(|(scope, cap)| is_hex_id(scope) && is_hex_id(cap)),
        "Invalid phone grant"
    );
    Ok((agent, push))
}

fn write_grant(path: &Path, agent: Option<String>, push: String) -> Result<()> {
    match agent {
        Some(agent_id) => replace(path, &serde_json::to_vec(&PinnedGrant { agent_id, push })?),
        None => replace(path, push.as_bytes()),
    }
}

// Optional display hints stay separate from the legacy grant format. The CLI
// only considers a marker alongside a real grant, never as authorization.
fn set_platform(grant: &Path, platform: Option<&str>) {
    for kind in ["ios", "android"] {
        let marker = grant.with_extension(kind);
        if Some(kind) == platform {
            let _ = private_file().create_new(true).open(marker);
        } else {
            let _ = fs::remove_file(marker);
        }
    }
}

fn redeem(
    dir: &Path,
    host: EndpointId,
    phone: EndpointId,
    token: &str,
    platform: Option<&str>,
) -> Result<()> {
    let _guard = lock(dir)?;
    let pending = dir.join("pending.json");
    let state: Value = serde_json::from_slice(&fs::read(&pending)?)?;
    let agent = state
        .get("agentId")
        .map(|id| id.as_str().context("Invalid agent ID"))
        .transpose()?;
    if let Some(id) = agent {
        check_agent(id)?;
    }
    ensure!(
        state["host"] == host.to_string()
            && state["digest"] == digest(token, agent)
            && state["expires"].as_u64().unwrap_or(0) > now()?,
        "Invalid or expired code"
    );
    let grant = dir.join("phones").join(phone.to_string());
    let push = if grant.try_exists()? {
        read_grant(&grant)?.1
    } else {
        String::new()
    };
    // Consume first so even a crash writing the grant cannot authorize a replay.
    fs::remove_file(pending)?;
    write_grant(&grant, agent.map(str::to_owned), push)?;
    set_platform(&grant, platform);
    Ok(())
}

fn set_push(dir: &Path, phone: EndpointId, capability: &str) -> Result<()> {
    let _guard = lock(dir)?;
    let grant = dir.join("phones").join(phone.to_string());
    let (agent, _) = read_grant(&grant).context("Phone is not paired")?;
    let mut value = capability.to_ascii_lowercase();
    // The community bridge always supplies a scope, empty when disabled.
    // A legacy bridge without this variable reads the original raw grant.
    // Clearing a registration is allowed in every mode.
    if !value.is_empty()
        && let Some(scope) = env::var_os("OPENWAIFU_PUSH_SCOPE")
    {
        let scope = scope.to_string_lossy();
        ensure!(is_hex_id(&scope), "Notifications disabled");
        value = format!("{scope}:{value}");
    }
    write_grant(&grant, agent, value)
}

#[cfg(windows)]
async fn connect_pipe(socket: &Path) -> Result<tokio::net::windows::named_pipe::NamedPipeClient> {
    use tokio::net::windows::named_pipe::ClientOptions;
    // Concurrent requests can arrive while libuv prepares the next pipe instance.
    const ERROR_PIPE_BUSY: i32 = 231;
    loop {
        match ClientOptions::new().open(socket) {
            Ok(pipe) => return Ok(pipe),
            Err(e) if e.raw_os_error() == Some(ERROR_PIPE_BUSY) => {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            Err(e) => return Err(e.into()),
        }
    }
}

async fn gateway(
    socket: &Path,
    phone: EndpointId,
    request: Request,
    grant: &Path,
    updates: Option<&mut SendStream>,
) -> Result<Value> {
    let agent = if updates.is_some() {
        read_grant(grant)?.0
    } else {
        None
    };
    #[cfg(unix)]
    let mut stream = tokio::net::UnixStream::connect(socket).await?;
    #[cfg(windows)]
    let mut stream = timeout(Duration::from_secs(5), connect_pipe(socket)).await??;
    let mut envelope = json!({
        "phone":phone.to_string(), "request":request, "key":env::var("OPENWAIFU_BRIDGE_KEY")?
    });
    if updates.is_some() {
        envelope["stream"] = json!(true);
    }
    let mut frame = serde_json::to_vec(&envelope)?;
    drop(envelope);
    drop(request);
    frame.push(b'\n');
    stream.write_all(&frame).await?;
    drop(frame);
    let mut reply = Vec::new();
    if let Some(tx) = updates {
        let mut input = BufReader::new(stream);
        let mut frames = ReplyStream::default();
        let mut connected = true;
        loop {
            let terminal = frames.next(&mut input, &mut reply).await?;
            // Revocation and pairing to a different agent take effect on
            // the next frame. A push credential rotation keeps the route.
            ensure!(read_grant(grant)?.0 == agent, "Phone pairing changed");
            if let Some(value) = terminal {
                return Ok(value);
            }
            // Losing the preview consumer must not close the Gateway RPC.
            if connected {
                connected = tx.write_all(&reply).await.is_ok();
            }
        }
    }
    // Windows pipes don't support half-close. Delimit a single bounded reply.
    BufReader::new(stream.take((RESPONSE_LIMIT + 1) as u64))
        .read_until(b'\n', &mut reply)
        .await?;
    ensure!(reply.pop() == Some(b'\n'), "Incomplete or oversized reply");
    Ok(serde_json::from_slice(&reply)?)
}

async fn dispatch(
    conn: &Connection,
    dir: &Path,
    socket: &Path,
    host: EndpointId,
    phone: EndpointId,
    data: &[u8],
    updates: Option<&mut SendStream>,
) -> Result<Value> {
    let request = Request::parse(data)?;
    ensure!(
        updates.is_none() || matches!(request, Request::Chat { .. } | Request::Photos { .. }),
        "Streaming requires a chat or photos request"
    );
    if let Request::Pair { token, platform } = request {
        redeem(dir, host, phone, &token, platform.as_deref())
            .context("Pairing code invalid, expired or already used")?;
        return Ok(json!({"ok":true}));
    }
    let grant = dir.join("phones").join(phone.to_string());
    ensure!(grant.is_file(), "Phone is not paired");
    if let Request::Push { capability } = request {
        set_push(dir, phone, &capability).context("Cannot save notification setting")?;
        return Ok(json!({"ok":true}));
    }
    // A complete authenticated send commits the turn. Keep draining it
    // under serve's deadline so the Gateway can deliver its final push.
    let turn = matches!(request, Request::Chat { .. } | Request::Photos { .. });
    tokio::select! {
        _ = conn.closed(), if !turn => Ok(Value::Null),
        reply = gateway(socket, phone, request, &grant, updates) =>
            reply.context("OpenClaw Gateway unavailable"),
    }
}

async fn serve(conn: Connection, dir: &Path, socket: &Path, host: EndpointId) -> Result<()> {
    let (mut tx, mut rx) = timeout(Duration::from_secs(5), conn.accept_bi()).await??;
    let phone = conn.remote_id();
    let streaming = conn.alpn() == STREAM_ALPN;
    // An unpaired identity can only present a short pairing request.
    let limit = if dir.join("phones").join(phone.to_string()).is_file() {
        REQUEST_LIMIT
    } else {
        1024
    };
    let reply = match timeout(Duration::from_secs(20), rx.read_to_end(limit)).await {
        Ok(Ok(data)) => dispatch(
            &conn,
            dir,
            socket,
            host,
            phone,
            &data,
            streaming.then_some(&mut tx),
        )
        .await
        .unwrap_or_else(|e| json!({"error":e.to_string()})),
        _ => json!({"error":"Request too large, incomplete or phone not paired"}),
    };
    if conn.close_reason().is_some() {
        return Ok(());
    }
    let mut reply = serde_json::to_vec(&reply)?;
    if reply.len() > RESPONSE_LIMIT {
        reply = br#"{"error":"OpenClaw reply too large"}"#.to_vec();
    }
    if streaming {
        tx.write_all(br#"{"type":"final","reply":"#).await?;
        reply.extend_from_slice(b"}\n");
    }
    tx.write_all(&reply).await?;
    tx.finish()?;
    // Wait for delivery before dropping the last connection handle.
    let _ = timeout(Duration::from_secs(5), tx.stopped()).await;
    Ok(())
}

#[tokio::main(worker_threads = 2)]
async fn main() -> Result<()> {
    let mut args = env::args().skip(1);
    let action = args.next();
    if action.as_deref() == Some("health") {
        ensure!(args.next().is_none(), "Unexpected health argument");
        println!("openwaifu-host/2 {} {}", env::consts::OS, env::consts::ARCH);
        return Ok(());
    }
    let dir = PathBuf::from(env::var("OPENWAIFU_STATE_DIR")?);
    // Creating a named directory starts a new endpoint in the Gateway.
    // A typo during revocation must never create a host or a new identity.
    if action.as_deref() == Some("revoke") {
        let id = args.next().context("Missing phone ID")?;
        ensure!(is_hex_id(&id) && args.next().is_none(), "Invalid phone ID");
        let grant = dir.join("phones").join(id.to_ascii_lowercase());
        ensure!(grant.is_file(), "Phone is not paired");
        let _guard = lock(&dir)?;
        fs::remove_file(&grant)?;
        set_platform(&grant, None);
        return Ok(());
    }
    let agent = match action.as_deref() {
        Some("pair") => match args.next().as_deref() {
            None => None,
            Some("--agent") => Some(args.next().context("Missing agent ID")?),
            _ => anyhow::bail!("Expected pair [--agent ID]"),
        },
        Some("serve") => None,
        _ => anyhow::bail!("Expected pair, revoke, health or serve"),
    };
    ensure!(args.next().is_none(), "Unexpected argument");
    if let Some(id) = &agent {
        check_agent(id)?;
    }
    let mut dirs = fs::DirBuilder::new();
    #[cfg(unix)]
    dirs.mode(0o700);
    dirs.recursive(true).create(dir.join("phones"))?;
    let key = identity(&dir.join("identity"))?;
    let host = key.public();
    if action.as_deref() == Some("pair") {
        println!("{}", issue(&dir, host, agent.as_deref())?);
        return Ok(());
    }
    let socket = PathBuf::from(env::var("OPENWAIFU_SOCKET")?);
    let local = env::var("OPENWAIFU_LOOPBACK").as_deref() == Ok("1");
    let mut protocols = vec![ALPN.to_vec()];
    if env::var("OPENWAIFU_STREAM").as_deref() == Ok("1") {
        protocols.insert(0, STREAM_ALPN.to_vec());
    }
    let endpoint = endpoint_builder(local)?
        .secret_key(key)
        .alpns(protocols)
        .bind()
        .await?;
    // The Gateway holds stdin open. An unexpected Gateway exit must not leave
    // an orphan endpoint connected under the same persistent identity.
    std::thread::spawn(|| {
        let _ = std::io::stdin().read(&mut [0u8]);
        std::process::exit(0);
    });
    if local {
        println!("{host}@{}", endpoint.bound_sockets()[0]);
    } else {
        println!("{host}");
    }
    // Bound simultaneous requests from all peers.
    let limit = Arc::new(Semaphore::new(32));
    while let Some(incoming) = endpoint.accept().await {
        let Ok(permit) = limit.clone().try_acquire_owned() else {
            incoming.refuse();
            continue;
        };
        let dir = dir.clone();
        let socket = socket.clone();
        tokio::spawn(async move {
            let _permit = permit;
            let _ = timeout(Duration::from_secs(150), async {
                let conn = timeout(Duration::from_secs(8), incoming).await??;
                serve(conn, &dir, &socket, host).await
            })
            .await;
        });
    }
    Ok(())
}
