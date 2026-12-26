//! An explicit probe performs MCP discovery only. It never invokes a tool.
use anyhow::{Context, Result, bail, ensure};
use reqwest::{Client, Url, header::HeaderValue};
use serde_json::{Value, json};
use std::time::Duration;

pub(super) fn url(raw: &str) -> Result<Url> {
    let u = Url::parse(raw).context("Enter a full server address")?;
    ensure!(
        raw.len() <= 512
            && !raw.chars().any(|c| c.is_whitespace()
                || c.is_control()
                || matches!(c,'\\'|'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}'))
            && !matches!(
                u.host_str(),
                Some("169.254.169.254" | "metadata.google.internal" | "[fd00:ec2::254]")
            )
            && u.host().is_some()
            && u.username().is_empty()
            && u.password().is_none()
            && u.query().is_none()
            && u.fragment().is_none()
            && (u.scheme() == "https"
                || (u.scheme() == "http"
                    && matches!(u.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")))),
        "Use HTTPS or local HTTP without credentials, query parameters or fragments"
    );
    Ok(u)
}
async fn exchange(
    client: &Client,
    u: &Url,
    sid: Option<&HeaderValue>,
    version: Option<&HeaderValue>,
    body: Value,
) -> Result<(Value, Option<HeaderValue>)> {
    let mut req = client
        .post(u.clone())
        .header("Accept", "application/json, text/event-stream")
        .json(&body);
    if let Some(s) = sid {
        req = req.header("Mcp-Session-Id", s);
    }
    if let Some(v) = version {
        req = req.header("MCP-Protocol-Version", v);
    }
    let mut response = req.send().await.map_err(|_| {
        anyhow::anyhow!("Cannot reach the server. Check the address and try again.")
    })?;
    let status = response.status();
    ensure!(
        status.is_success(),
        "Server returned {status}. Check access or configuration."
    );
    let sid = response.headers().get("Mcp-Session-Id").cloned();
    if body.get("id").is_none() {
        return Ok((Value::Null, sid));
    }
    let stream = response
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|s| {
            s.split(';')
                .next()
                .is_some_and(|mime| mime.trim().eq_ignore_ascii_case("text/event-stream"))
        });
    let mut data = Vec::new();
    let mut offset = 0;
    let mut event = Vec::new();
    while let Some(bytes) = response.chunk().await.context("Incomplete tool list")? {
        ensure!(
            data.len() + bytes.len() <= 262144,
            "Tool list exceeds 256 KB"
        );
        data.extend_from_slice(&bytes);
        if stream {
            for i in data.len() - bytes.len()..data.len() {
                if data[i] != b'\n' {
                    continue;
                }
                let line = &data[offset..i];
                offset = i + 1;
                let line = line.strip_suffix(b"\r").unwrap_or(line);
                if let Some(payload) = line.strip_prefix(b"data:") {
                    event.extend_from_slice(payload);
                    event.push(b'\n');
                } else if line.is_empty() {
                    if let Ok(v) = serde_json::from_slice::<Value>(&event)
                        && v["id"] == body["id"]
                    {
                        return Ok((v, sid));
                    }
                    event.clear();
                }
            }
        }
    }
    if stream {
        // Some servers close after the final data line without an empty separator.
        let tail = data[offset..]
            .strip_suffix(b"\r")
            .unwrap_or(&data[offset..]);
        if let Some(payload) = tail.strip_prefix(b"data:") {
            event.extend_from_slice(payload);
        }
        if let Ok(v) = serde_json::from_slice::<Value>(&event)
            && v["id"] == body["id"]
        {
            return Ok((v, sid));
        }
        bail!("Server closed the discovery stream")
    }
    let answer: Value = serde_json::from_slice(&data).context("Expected an MCP response")?;
    ensure!(answer["id"] == body["id"], "Unexpected MCP reply");
    Ok((answer, sid))
}
pub(super) async fn probe(params: &Value) -> Result<Value> {
    static SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
    let _slot = SLOTS
        .try_acquire()
        .context("Another connection check is running")?;
    ensure!(
        params["confirmed"] == true,
        "Confirm the address before testing"
    );
    let u = url(params["url"].as_str().context("Choose a server")?)?;
    static CLIENT: std::sync::OnceLock<Client> = std::sync::OnceLock::new();
    if CLIENT.get().is_none() {
        let _ = CLIENT.set(
            Client::builder()
                .no_proxy()
                .pool_max_idle_per_host(0)
                .redirect(reqwest::redirect::Policy::none())
                .timeout(Duration::from_secs(5))
                .build()?,
        );
    }
    let client = CLIENT.get().context("Cannot initialise connection")?;
    let (hello,sid)=exchange(client,&u,None,None,json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"Lascoria","version":env!("CARGO_PKG_VERSION")}}})).await?;
    let version = hello["result"]["protocolVersion"]
        .as_str()
        .context("Server did not initialise")?
        .parse::<HeaderValue>()?;
    let result=async{
 exchange(client,&u,sid.as_ref(),Some(&version),json!({"jsonrpc":"2.0","method":"notifications/initialized"})).await?;
 let (out,_)=exchange(client,&u,sid.as_ref(),Some(&version),json!({"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}})).await?;
 let tools=out["result"]["tools"].as_array().context("Server did not provide tools. Check permissions.")?;
 let brief:Vec<_>=tools.iter().take(64).map(|t|json!({"name":t["name"].as_str().unwrap_or("").chars().filter(|c|!c.is_control()&&!matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')).take(100).collect::<String>(),"description":t["description"].as_str().unwrap_or("").chars().filter(|c|!c.is_control()&&!matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')).take(280).collect::<String>()})).collect();
 Ok(json!({"tools":brief,"more":tools.len()>64||out["result"]["nextCursor"].is_string()}))
 }.await;
    if let Some(sid) = sid {
        let _ = client
            .delete(u)
            .header("Mcp-Session-Id", sid)
            .header("MCP-Protocol-Version", version)
            .timeout(Duration::from_secs(1))
            .send()
            .await;
    }
    result
}
