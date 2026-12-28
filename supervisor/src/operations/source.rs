//! Observation is read-only. Reduce provider data before it leaves the adapter.
use super::*;
use futures_util::StreamExt;
use std::io::{Read, Seek, SeekFrom};
const LIMIT: usize = 512 * 1024;
const METRICS: [&str; 5] = ["latency", "errors", "throughput", "cpu", "memory"];

pub(super) fn validate(c: &Config) -> Result<()> {
    ensure!(METRICS.contains(&c.metric.as_str()), "Choose a measurement");
    ensure!(
        c.name.len() <= 40
            && !c.name.trim().is_empty()
            && c.name
                .chars()
                .all(|x| x.is_alphanumeric() || " ._-".contains(x)),
        "Use a short service name"
    );
    ensure!(
        c.component.is_empty() || relative(&c.component),
        "Use a project-relative source path"
    );
    ensure!(
        c.limit.is_finite()
            && c.limit > 0.
            && c.limit <= 1e12
            && (5..=1000).contains(&c.change)
            && (c.metric != "throughput" || c.change <= 100),
        "Choose a positive threshold and a change between 5 and 1000 percent"
    );
    ensure!((1..=30).contains(&c.days), "Keep between 1 and 30 days");
    ensure!(
        c.series.len() <= 120 && (!c.series.is_empty() || c.kind != "otel") && c.input.len() <= 200,
        "Source address too long"
    );
    match c.kind.as_str() {
        "log" | "otel" | "sentryFile" => ensure!(
            relative(&c.input)
                && [".json", ".ndjson", ".jsonl", ".log"]
                    .iter()
                    .any(|s| c.input.ends_with(s)),
            "Choose a JSON or log file under the project folder"
        ),
        "prometheus" | "sentry" => {
            ensure!(
                c.port >= 1024,
                "Choose the read-only gateway port (1024 or higher)"
            );
            let simple = |v: &str| {
                !v.is_empty()
                    && v.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
            };
            if c.kind == "sentry" {
                ensure!(
                    c.input.split('/').count() == 2 && c.input.split('/').all(simple),
                    "Use organization/project"
                )
            } else {
                ensure!(
                    c.input
                        .bytes()
                        .next()
                        .is_some_and(|v| v.is_ascii_alphabetic() || v == b'_')
                        && c.input
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"_:".contains(&b)),
                    "Enter a single Prometheus metric name"
                )
            }
        }
        _ => bail!("Choose a supported source"),
    }
    ensure!(
        !c.kind.starts_with("sentry") || c.metric == "errors",
        "Sentry reports issue counts"
    );
    Ok(())
}
pub(super) fn relative(p: &str) -> bool {
    !p.is_empty()
        && p.len() <= 240
        && p.split('/').all(|s| {
            !s.is_empty()
                && !s.starts_with('.')
                && !s.ends_with([' ', '.'])
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_-. @()".contains(&b))
        })
}
fn number(v: &Value) -> Option<f64> {
    v.as_f64()
        .or_else(|| v.as_str()?.parse().ok())
        .filter(|v| v.is_finite() && (0.0..=1e12).contains(v))
}
fn point(at: u64, value: f64, v: &Value, c: &Config) -> Point {
    let mut line = None;
    if !c.component.is_empty() {
        for f in std::iter::once(v).chain(
            v["stacktrace"]["frames"]
                .as_array()
                .into_iter()
                .flatten()
                .rev(),
        ) {
            if f["path"] == c.component || f["filename"] == c.component {
                line = f["line"]
                    .as_u64()
                    .or_else(|| f["lineno"].as_u64())
                    .filter(|n| (1..=1_000_000).contains(n));
                if line.is_some() {
                    break;
                }
            }
        }
    }
    let sha = v["revision"]
        .as_str()
        .filter(|s| s.len() == 40 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .map(str::to_owned);
    Point {
        at,
        value,
        line,
        sha,
    }
}
fn parse(c: &Config, bytes: &[u8], now: u64) -> Result<Vec<Point>> {
    let mut out = Vec::new();
    let json = || serde_json::from_slice::<Value>(bytes).context("Expected a JSON export");
    match c.kind.as_str() {
        "prometheus" => {
            let v = json()?;
            let rows = v["data"]["result"]
                .as_array()
                .context("Expected a Prometheus vector")?;
            ensure!(
                v["status"] == "success" && rows.len() == 1,
                "Select a metric returning one series"
            );
            let pair = &rows[0]["value"];
            if let (Some(t), Some(value)) = (number(&pair[0]), number(&pair[1])) {
                out.push(point((t * 1000.) as u64, value, &Value::Null, c))
            }
        }
        "otel" => {
            let v = json()?;
            let mut series = None;
            for r in v["resourceMetrics"].as_array().into_iter().flatten() {
                for scope in r["scopeMetrics"].as_array().into_iter().flatten() {
                    for metric in scope["metrics"].as_array().into_iter().flatten() {
                        if metric["name"] != c.series {
                            continue;
                        }
                        for row in metric["gauge"]["dataPoints"]
                            .as_array()
                            .into_iter()
                            .flatten()
                        {
                            let identity = (&r["resource"], &scope["scope"], &row["attributes"]);
                            ensure!(
                                *series.get_or_insert(identity) == identity,
                                "Export a single gauge series"
                            );
                            let t = row["timeUnixNano"]
                                .as_u64()
                                .or_else(|| row["timeUnixNano"].as_str()?.parse().ok());
                            if let (Some(t), Some(value)) = (
                                t,
                                number(&row["asDouble"]).or_else(|| number(&row["asInt"])),
                            ) {
                                out.push(point(t / 1_000_000, value, &Value::Null, c))
                            }
                        }
                    }
                }
            }
        }
        "sentry" | "sentryFile" => {
            let v = json()?;
            let rows = v.as_array().context("Expected a Sentry issues export")?;
            ensure!(
                rows.len() < 100
                    && rows.iter().all(|r| r["id"].is_string()
                        && matches!(
                            r["status"].as_str(),
                            Some("unresolved" | "resolved" | "ignored" | "archived")
                        )),
                "Expected fewer than 100 scoped issues"
            );
            let active: Vec<_> = rows
                .iter()
                .filter(|r| r["status"] == "unresolved")
                .collect();
            out.push(point(
                now,
                active.len() as f64,
                active.first().copied().unwrap_or(&Value::Null),
                c,
            ));
        }
        _ => {
            for row in bytes.split(|b| *b == b'\n').rev().take(2048) {
                let Ok(v) = serde_json::from_slice::<Value>(row) else {
                    continue;
                };
                if !v["service"].is_null() && v["service"] != c.name {
                    continue;
                }
                if let (Some(at), Some(value)) = (v["at"].as_u64(), number(&v[&c.metric])) {
                    out.push(point(at, value, &v, c))
                }
            }
        }
    }
    out.retain(|p| p.at <= now && p.at >= now.saturating_sub(c.days * DAY));
    out.sort_by_key(|v| v.at);
    out.dedup_by_key(|v| v.at);
    ensure!(
        !out.is_empty(),
        "No recent measurements. Check the format, metric and timestamps."
    );
    Ok(out)
}
pub(super) async fn sample(root: PathBuf, c: Config) -> Result<Vec<Point>> {
    validate(&c)?;
    if matches!(c.kind.as_str(), "prometheus" | "sentry") {
        let path = if c.kind == "prometheus" {
            format!("api/v1/query?query={}", c.input)
        } else {
            format!(
                "api/0/projects/{}/issues/?query=is%3Aunresolved&limit=100",
                c.input
            )
        };
        static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
        if CLIENT.get().is_none() {
            let client = reqwest::Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .timeout(Duration::from_secs(5))
                .build()?;
            let _ = CLIENT.set(client);
        }
        let response = CLIENT
            .get()
            .context("No local connection")?
            .get(format!("http://127.0.0.1:{}/{path}", c.port))
            .send()
            .await
            .context("Cannot reach the local monitoring gateway")?;
        ensure!(response.status() == 200, "Monitoring gateway unavailable");
        for link in response.headers().get_all("link") {
            ensure!(
                !link
                    .to_str()
                    .context("Invalid pagination")?
                    .split(',')
                    .any(|s| s.contains("rel=\"next\"") && !s.contains("results=\"false\"")),
                "Use a narrower issue feed"
            )
        }
        let mut chunks = response.bytes_stream();
        let mut bytes = Vec::new();
        while let Some(chunk) = chunks.next().await {
            let data = chunk?;
            ensure!(
                bytes.len() + data.len() <= LIMIT,
                "Response exceeds 512 KiB"
            );
            bytes.extend_from_slice(&data)
        }
        return parse(&c, &bytes, now());
    }
    tokio::task::spawn_blocking(move || {
        // Windows opened handles report a verbatim path. Compare that path to
        // the native canonical root, never the display form stored by sessions.
        let canonical = std::fs::canonicalize(&root)?;
        ensure!(dunce::simplified(&canonical) == root, "Workspace moved");
        let mut target = canonical.clone();
        target.extend(c.input.split('/'));
        let mut file = workspace::open_contained(&canonical, &target)?;
        let meta = file.metadata()?;
        let len = meta.len();
        let stamp = if c.kind == "sentryFile" {
            meta.modified()?
                .duration_since(std::time::UNIX_EPOCH)?
                .as_millis() as u64
        } else {
            now()
        };
        ensure!(
            stamp <= now() && stamp >= now().saturating_sub(c.days * DAY),
            "Export expired or dated in the future"
        );
        let tail = len > LIMIT as u64;
        if tail {
            ensure!(c.kind == "log", "Export exceeds 512 KiB");
            file.seek(SeekFrom::End(-(LIMIT as i64)))?;
        }
        let mut bytes = Vec::new();
        file.take(len.min(LIMIT as u64)).read_to_end(&mut bytes)?;
        ensure!(
            bytes.len() as u64 == len.min(LIMIT as u64),
            "File changed during read"
        );
        let bytes = if tail {
            &bytes[bytes
                .iter()
                .position(|b| *b == b'\n')
                .context("Log line too long")?
                + 1..]
        } else {
            &bytes
        };
        parse(&c, bytes, stamp)
    })
    .await?
}

#[cfg(test)]
mod tests {
    use super::*;
    fn config(kind: &str) -> Config {
        serde_json::from_value(json!({"name":"Store","metric":"errors","kind":kind,"component":"src/store.ts","input":"errors","port":9090,"days":1,"limit":5,"series":"errors","change":25,"auto":false,"notify":false,"dependsOn":[],"environment":""})).unwrap()
    }
    #[test]
    fn exports_discard_attributes_and_unsupported_values() {
        let otel = config("otel");
        let reading = json!({"resourceMetrics":[{"scopeMetrics":[{"metrics":[{"name":"errors","gauge":{"dataPoints":[{"timeUnixNano":"1000000000000","asInt":"9","attributes":["private"]},{"timeUnixNano":1000001000000_u64,"asDouble":2.5,"attributes":["private"]}]}}]}]}]});
        let data = parse(&otel, &serde_json::to_vec(&reading).unwrap(), 1000001).unwrap();
        assert_eq!(data.len(), 2);
        assert_eq!(data[1].value, 2.5);
        assert!(!serde_json::to_string(&data).unwrap().contains("private"));
        let sentry = config("sentryFile");
        let issues=br#"[{"id":"1","status":"resolved"},{"id":"2","status":"unresolved","stacktrace":{"frames":[{"filename":"src/store.ts","lineno":42}]}}]"#;
        let p = parse(&sentry, issues, 55).unwrap();
        assert_eq!((p[0].value, p[0].line), (1., Some(42)));
        assert!(parse(&sentry, b"[{}]", 55).is_err());
        let log = config("log");
        assert!(
            parse(
                &log,
                br#"{"at":1,"errors":1}
{"at":991234567,"errors":1}
{"at":99000000,"errors":"NaN"}
{"at":99000000,"errors":7,"service":"Other"}
{"at":"#,
                99000000
            )
            .is_err()
        );
        for path in [
            "/root/data",
            "src/../file",
            "C:/data",
            "src/.git/data",
            "foo:stream",
            "x\\y",
            "../x",
        ] {
            assert!(!relative(path))
        }
    }
    #[tokio::test]
    async fn loopback_query_never_redirects_and_requires_one_series() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        for (code, body, ok) in [
            (
                200,
                r#"{"status":"success","data":{"result":[{"value":[1,"3"]}]}}"#,
                true,
            ),
            (
                200,
                r#"{"status":"success","data":{"result":[{},{}]}}"#,
                false,
            ),
            (302, "", false),
            (429, "", false),
            (500, "", false),
        ] {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let mut c = config("prometheus");
            c.port = listener.local_addr().unwrap().port();
            let host = tokio::spawn(async move {
                let (mut conn, _) = listener.accept().await.unwrap();
                let mut buf = [0; 2048];
                let mut n = 0;
                while !buf[..n].windows(4).any(|v| v == b"\r\n\r\n") {
                    let count = conn.read(&mut buf[n..]).await.unwrap();
                    assert!(count > 0);
                    n += count;
                }
                assert!(buf.starts_with(b"GET /api/v1/query?query=errors HTTP/"));
                let body = body.replace("[1,", &format!("[{},", now() / 1000));
                conn.write_all(format!("HTTP/1.1 {code} Test\r\nLocation: /other\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).as_bytes()).await.unwrap();
            });
            assert_eq!(sample(PathBuf::new(), c).await.is_ok(), ok);
            host.await.unwrap();
        }
    }
}
