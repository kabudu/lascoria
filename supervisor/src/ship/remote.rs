//! No automatic dispatch retries. A successful Actions run is not proof of a deployment.
use super::*;
use base64::{Engine, engine::general_purpose::STANDARD};
fn safe(v: &str) -> bool {
    !v.is_empty()
        && v.len() <= 80
        && v.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-.".contains(&b))
        && !v.starts_with(['-', '.'])
}
fn version(v: &str) -> bool {
    let Some(numbers) = v.strip_prefix('v') else {
        return false;
    };
    numbers.split('.').count() == 3
        && numbers
            .split('.')
            .all(|n| n.parse::<u32>().is_ok_and(|v| v.to_string() == n))
}
fn list(v: &Value) -> Result<&Vec<Value>> {
    v.as_array().context("Incomplete GitHub response")
}
fn number(p: &Value, k: &str) -> Result<u64> {
    p[k].as_u64().context("Select a GitHub record")
}
fn scrub(text: &str) -> String {
    text.lines()
        .rev()
        .take(120)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .map(|line| {
            let low = line.to_ascii_lowercase();
            if [
                "token",
                "key",
                "password",
                "secret",
                "authorization",
                "bearer",
                "ghp_",
                "ghs_",
                "github_pat",
                "cookie",
                "https://",
                "http://",
                "credential",
                "private",
                "signature",
                "sk-",
            ]
            .iter()
            .any(|key| low.contains(key))
                || line.split_whitespace().any(|word| word.len() > 48)
            {
                return "[private line hidden]".to_string();
            }
            line.chars().filter(|c| !c.is_control()).take(480).collect()
        })
        .collect::<Vec<_>>()
        .join("\n")
}
fn state(run: &Value, record: &Value, verified: bool) -> &'static str {
    if run["head_sha"] != record["sha"]
        || run["event"] != "workflow_dispatch"
        || run["display_title"] != record["request"]
    {
        return "unknown";
    }
    if run["status"] != "completed" {
        return "pending";
    }
    if run["conclusion"] != "success" {
        return "failed";
    }
    if record["mode"] == "rehearse" {
        return "rehearsed";
    }
    if verified { "verified" } else { "unverified" }
}
// Accept the documented block-style header only. GitHub enforces the registered
// workflow. This check is for correlation, never an assertion of workflow safety.
fn contract_header(text: &str) -> bool {
    let mut stack: Vec<(usize, &str)> = Vec::new();
    let mut names = std::collections::BTreeSet::new();
    let mut title = false;
    for line in text.lines() {
        let content = line.trim();
        if content.is_empty() || content.starts_with('#') {
            continue;
        }
        let indent = line.len() - line.trim_start().len();
        while stack.last().is_some_and(|(level, _)| *level >= indent) {
            stack.pop();
        }
        if indent == 0 && content == "run-name: ${{ inputs.request_id }}" {
            title = true
        }
        let Some((key, value)) = content.split_once(':') else {
            continue;
        };
        if stack.len() == 3
            && stack[0] == (0, "on")
            && stack[1].1 == "workflow_dispatch"
            && stack[2].1 == "inputs"
        {
            names.insert(key);
        }
        if value.trim().is_empty() {
            stack.push((indent, key));
        }
    }
    title
        && ["request_id", "environment", "mode", "revision"]
            .iter()
            .all(|n| names.contains(n))
}
struct Repo<'a> {
    root: &'a Path,
    name: String,
}
impl Repo<'_> {
    async fn api(&self, path: &str, body: Option<Value>) -> Result<Value> {
        let url = format!("repos/{}/{path}", self.name);
        let mut args = vec!["api", "--hostname", "github.com", &url];
        // Reduce each run to the fields used for display and correlation before IPC.
        if path.contains("runs?") {
            args.extend(["--jq","{total_count,workflow_runs:[.workflow_runs[] | {id,name,head_sha,event,display_title,status,conclusion,run_attempt}]}"]);
        }
        let input = body.map(|v| v.to_string());
        if input.is_some() {
            args.extend(["--method", "POST", "--input", "-"]);
        }
        let data = delivery::gh(
            self.root,
            &args,
            input.as_deref().map(str::as_bytes),
            Duration::from_secs(8),
        )
        .await?;
        if data.trim().is_empty() {
            return Ok(Value::Null);
        }
        Ok(serde_json::from_str(&data)?)
    }
    async fn get(&self, path: &str) -> Result<Value> {
        self.api(path, None).await
    }
    async fn checks(&self, sha: &str) -> Result<Value> {
        let result = self
            .get(&format!("actions/runs?head_sha={sha}&per_page=100"))
            .await?;
        let runs = list(&result["workflow_runs"])?;
        ensure!(
            runs.iter().all(|r| r["head_sha"] == sha),
            "GitHub returned checks for another revision"
        );
        let complete = result["total_count"].as_u64() == Some(runs.len() as u64);
        Ok(
            json!({"repository":self.name,"sha":sha,"complete":complete,"runs":runs.iter().map(|r|json!({"id":r["id"],"name":r["name"],"attempt":r["run_attempt"],"status":r["status"],"conclusion":r["conclusion"]})).collect::<Vec<_>>()}),
        )
    }
    async fn contract(&self, w: &str, sha: &str) -> Result<()> {
        let path = format!(".github/workflows/{w}");
        let workflow = self.get(&format!("actions/workflows/{w}")).await?;
        ensure!(
            workflow["state"] == "active" && workflow["path"] == path,
            "Choose an active workflow"
        );
        let file = self.get(&format!("contents/{path}?ref={sha}")).await?;
        let text = String::from_utf8(STANDARD.decode(field(&file, "content")?.replace('\n', ""))?)?;
        ensure!(
            contract_header(&text),
            "The workflow must implement the Living Delivery request and revision contract"
        );
        Ok(())
    }
    async fn tag(&self, tag: &str) -> Result<String> {
        ensure!(version(tag), "Use a release tag such as v1.2.3");
        let branches = self.get(&format!("git/matching-refs/heads/{tag}")).await?;
        ensure!(
            !list(&branches)?
                .iter()
                .any(|r| r["ref"] == format!("refs/heads/{tag}")),
            "A branch has the same name as this tag"
        );
        let mut target = self.get(&format!("git/ref/tags/{tag}")).await?["object"].clone();
        for _ in 0..4 {
            if target["type"] != "tag" {
                break;
            }
            target = self
                .get(&format!("git/tags/{}", field(&target, "sha")?))
                .await?["object"]
                .clone();
        }
        ensure!(target["type"] == "commit", "Expected a release commit");
        Ok(field(&target, "sha")?.into())
    }
    async fn reconcile(&self, r: &Value) -> Result<Value> {
        let mut updated = r.clone();
        updated["unavailable"] = json!(false);
        let sha = field(r, "sha")?;
        let runs = self
            .get(&format!(
                "actions/workflows/{}/runs?event=workflow_dispatch&head_sha={sha}&per_page=100",
                field(r, "workflow")?
            ))
            .await?;
        let mut matches = list(&runs["workflow_runs"])?
            .iter()
            .filter(|v| v["display_title"] == r["request"]);
        let Some(run) = matches.next() else {
            return Ok(updated);
        };
        ensure!(
            matches.next().is_none(),
            "Multiple runs match the same delivery. Inspect GitHub"
        );
        let mut verified = false;
        if state(run, r, false) == "unverified" {
            let deployments = self
                .get(&format!(
                    "deployments?environment={}&sha={sha}&per_page=10",
                    field(r, "environment")?
                ))
                .await?;
            if let Some(d) = list(&deployments)?.iter().find(|d| {
                d["sha"] == sha
                    && d["environment"] == r["environment"]
                    && d["payload"]["request_id"] == r["request"]
                    && d["payload"]["run_id"].as_u64() == run["id"].as_u64()
                    && run["id"].is_u64()
            }) {
                let statuses = self
                    .get(&format!(
                        "deployments/{}/statuses?per_page=1",
                        number(d, "id")?
                    ))
                    .await?;
                verified = statuses[0]["state"] == "success";
            }
        }
        updated["state"] = json!(state(run, r, verified));
        if updated["state"] == "verified" {
            updated["verifiedAt"] = json!(db::now_ms());
        }
        updated["run"] = run["id"].clone();
        Ok(updated)
    }
}
impl Scope<'_> {
    async fn repo(&self) -> Result<Repo<'_>> {
        let url = self.read(&["remote", "get-url", "--all", "origin"]).await?;
        let push = self
            .read(&["remote", "get-url", "--push", "--all", "origin"])
            .await?;
        let u = url.trim();
        ensure!(
            url == push
                && !u.contains(['\n', '\r'])
                && [
                    "https://github.com/",
                    "git@github.com:",
                    "ssh://github.com/",
                    "ssh://github.com:22/"
                ]
                .iter()
                .any(|p| u.starts_with(p)),
            "Choose a GitHub origin with matching fetch and push addresses"
        );
        let name = delivery::github_repository(u).context("Choose a GitHub repository")?;
        Ok(Repo {
            root: self.root,
            name,
        })
    }
    fn ledger(&self, repo: &Repo<'_>) -> String {
        format!("ship:history:{}", repo.name.to_ascii_lowercase())
    }
    pub(super) async fn remote_read(&self, a: &str, p: &Value) -> Result<Value> {
        let repo = self.repo().await?;
        match a {
            "checks" => repo.checks(&self.head).await,
            "jobs" => {
                let id = number(p, "run")?;
                let run = repo.get(&format!("actions/runs/{id}")).await?;
                ensure!(
                    run["head_sha"] == self.head,
                    "Refresh checks for the current commit"
                );
                let data = repo
                    .get(&format!("actions/runs/{id}/jobs?per_page=20"))
                    .await?;
                Ok(
                    json!({"jobs":list(&data["jobs"])?.iter().map(|j|json!({"name":j["name"],"id":j["id"],"conclusion":j["conclusion"],"failed":j["steps"].as_array().into_iter().flatten().filter(|s|s["conclusion"]=="failure").map(|s|s["name"].clone()).collect::<Vec<_>>()})).collect::<Vec<_>>()}),
                )
            }
            "log" => {
                let id = number(p, "job")?;
                let job = repo.get(&format!("actions/jobs/{id}")).await?;
                ensure!(
                    job["head_sha"] == self.head && job["conclusion"] == "failure",
                    "Choose a failing job on this revision"
                );
                let text = delivery::gh(
                    self.root,
                    &[
                        "run",
                        "view",
                        "--repo",
                        &repo.name,
                        "--job",
                        &id.to_string(),
                        "--log-failed",
                    ],
                    None,
                    Duration::from_secs(15),
                )
                .await
                .context("Open GitHub to inspect this large or unavailable log")?;
                Ok(json!({"text":scrub(&text),"sha":self.head}))
            }
            "artifacts" => {
                let tag = field(p, "tag")?;
                let sha = repo.tag(tag).await?;
                let release = repo.get(&format!("releases/tags/{tag}")).await?;
                ensure!(
                    release["draft"] == false && release["tag_name"] == tag,
                    "Choose a published release"
                );
                Ok(
                    json!({"sha":sha,"assets":list(&release["assets"])?.iter().map(|v|json!({"name":v["name"],"digest":v["digest"],"size":v["size"],"state":v["state"]})).collect::<Vec<_>>()}),
                )
            }
            "history" => {
                let key = self.ledger(&repo);
                let before = self.get(&key)?;
                let mut history = before.as_array().cloned().unwrap_or_default();
                for r in history
                    .iter_mut()
                    .filter(|v| {
                        !done(v)
                            && p["environment"]
                                .as_str()
                                .is_none_or(|env| v["environment"] == env)
                    })
                    .take(3)
                {
                    if let Ok(updated) = repo.reconcile(r).await {
                        *r = updated
                    } else {
                        r["unavailable"] = json!(true);
                    }
                }
                let db = self.db.lock().unwrap();
                ensure!(
                    db.get("presentation", &key)?.unwrap_or(Value::Null) == before,
                    "Another delivery arrived. Refresh history"
                );
                db.put("presentation", &key, &json!(history))?;
                Ok(json!({"repository":repo.name,"history":history}))
            }
            _ => bail!("Unknown request"),
        }
    }
    pub(super) async fn remote_plan(&self, a: &str, p: &Value) -> Result<Value> {
        let repo = self.repo().await?;
        let mut out = json!({"repository":repo.name});
        match a {
            "abandon" => {
                let history = self.get(&self.ledger(&repo))?;
                let item = list(&history)?
                    .iter()
                    .find(|r| {
                        r["environment"] == p["environment"]
                            && r["request"] == p["request"]
                            && matches!(r["state"].as_str(), Some("unknown" | "unverified"))
                    })
                    .context("Review the current deployment status")?;
                let observed = repo.reconcile(item).await?;
                ensure!(
                    observed["state"] == item["state"],
                    "Run status changed. Refresh first"
                );
                out["history"] = json!(hash(&history));
            }
            "configure" => {
                let env = field(p, "environment")?;
                let w = field(p, "workflow")?;
                ensure!(
                    safe(env) && safe(w) && (w.ends_with(".yml") || w.ends_with(".yaml")),
                    "Choose a workflow filename and a simple environment name"
                );
                let environment = repo.get(&format!("environments/{env}")).await?;
                ensure!(
                    environment["name"] == env,
                    "Choose a configured GitHub environment"
                );
                repo.contract(w, &self.head).await?;
                out["profiles"] = json!(hash(&self.get(&format!("{}:profiles", self.repo_key))?));
            }
            "rerun" => {
                let id = number(p, "run")?;
                let run = repo.get(&format!("actions/runs/{id}")).await?;
                ensure!(
                    run["head_sha"] == self.head
                        && run["conclusion"] == "failure"
                        && run["event"] != "workflow_dispatch",
                    "Select a failed check on the current revision, outside manual deployment workflows"
                );
                out["attempt"] = run["run_attempt"].clone();
                out["name"] = run["name"].clone();
            }
            "publish" => {
                base_update::clean(self.root).await?;
                let tag = field(p, "tag")?;
                ensure!(
                    version(tag) && field(p, "notes")?.len() <= 16000,
                    "Use vMAJOR.MINOR.PATCH and notes up to 16 KB"
                );
                let branches = repo.get(&format!("git/matching-refs/heads/{tag}")).await?;
                ensure!(
                    !list(&branches)?
                        .iter()
                        .any(|r| r["ref"] == format!("refs/heads/{tag}")),
                    "A branch has this release name"
                );
                let commit = repo.get(&format!("commits/{}", self.head)).await?;
                ensure!(commit["sha"] == self.head, "Push the reviewed commit first");
                let tags = repo.get(&format!("git/matching-refs/tags/{tag}")).await?;
                ensure!(
                    !list(&tags)?
                        .iter()
                        .any(|r| r["ref"] == format!("refs/tags/{tag}")),
                    "Tag exists. Review the existing release before proceeding"
                );
                let checks = repo.checks(&self.head).await?;
                let runs = list(&checks["runs"])?;
                ensure!(
                    checks["complete"] == true
                        && !runs.is_empty()
                        && runs
                            .iter()
                            .all(|v| v["conclusion"] == "success" || v["conclusion"] == "skipped")
                        && runs.iter().any(|v| v["conclusion"] == "success"),
                    "Review all checks on this commit before publishing"
                );
                out["checks"] = json!(hash(&checks));
            }
            "dispatch" => {
                let env = field(p, "environment")?;
                let mode = field(p, "mode")?;
                ensure!(
                    safe(env) && matches!(mode, "deploy" | "rollback" | "rehearse"),
                    "Select an environment and action"
                );
                let profiles = self.get(&format!("{}:profiles", self.repo_key))?;
                let profile = &profiles[env];
                ensure!(
                    profile["repository"] == repo.name,
                    "Review this environment for the current origin"
                );
                let workflow = field(profile, "workflow")?;
                let history = self.get(&self.ledger(&repo))?;
                let records = history
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter(|v| v["environment"] == env)
                    .collect::<Vec<_>>();
                ensure!(
                    records.iter().all(|r| done(r)),
                    "An earlier request is unresolved. Refresh deployment history"
                );
                let tag = field(p, "tag")?;
                let assets = self.remote_read("artifacts", p).await?;
                let sha = field(&assets, "sha")?;
                ensure!(
                    sha.len() == 40 && sha.bytes().all(|v| v.is_ascii_hexdigit()),
                    "Invalid target revision"
                );
                let mut verified = records.iter().filter(|v| v["state"] == "verified");
                let current = verified.next();
                if mode == "deploy" {
                    ensure!(
                        sha == self.head && current.is_none_or(|v| v["sha"] != sha),
                        "Select a new release at the current revision"
                    );
                } else {
                    let previous = verified
                        .find(|v| v["sha"] != current.unwrap()["sha"])
                        .context("No previous verified deployment for this environment")?;
                    ensure!(
                        previous["tag"] == tag && previous["sha"] == sha,
                        "Select the previous verified release"
                    );
                    if mode == "rollback" {
                        ensure!(
                            records.iter().take_while(|r| r["state"] != "verified").any(
                                |r| r["state"] == "rehearsed"
                                    && r["sha"] == sha
                                    && r["workflow"] == workflow
                            ),
                            "Rehearse this rollback first"
                        );
                    }
                }
                repo.contract(workflow, sha).await?;
                out["workflow"] = json!(workflow);
                out["history"] = json!(hash(&history));
                out["sha"] = json!(sha);
                out["assets"] = json!(hash(&assets));
            }
            _ => bail!("Unknown remote action"),
        }
        Ok(out)
    }
    pub(super) async fn remote_apply(&self, a: &str, p: &Value, plan: &Value) -> Result<Value> {
        let repo = self.repo().await?;
        ensure!(repo.name == plan["repository"], "Origin changed");
        match a {
            "abandon" => {
                let key = self.ledger(&repo);
                let db = self.db.lock().unwrap();
                let mut rows = db.get("presentation", &key)?.context("No history")?;
                ensure!(hash(&rows) == plan["history"], "History changed");
                let item = rows
                    .as_array_mut()
                    .context("No history")?
                    .iter_mut()
                    .find(|v| v["request"] == p["request"])
                    .context("No request")?;
                item["state"] = json!("abandoned");
                db.put("presentation", &key, &rows)?;
            }
            "configure" => {
                let key = format!("{}:profiles", self.repo_key);
                let db = self.db.lock().unwrap();
                let mut profiles = db.get("presentation", &key)?.unwrap_or(Value::Null);
                ensure!(hash(&profiles) == plan["profiles"], "Environment changed");
                profiles[field(p, "environment")?] =
                    json!({"repository":repo.name,"workflow":p["workflow"]});
                ensure!(
                    profiles.as_object().unwrap().len() <= 12,
                    "Up to twelve environments per repository"
                );
                db.put("presentation", &key, &profiles)?;
            }
            "rerun" => {
                repo.api(
                    &format!("actions/runs/{}/rerun-failed-jobs", number(p, "run")?),
                    Some(json!({})),
                )
                .await?;
            }
            "publish" => {
                let result=repo.api("releases",Some(json!({"tag_name":p["tag"],"name":p["tag"],"target_commitish":self.head,"body":p["notes"],"draft":false}))).await?;
                ensure!(
                    result["tag_name"] == p["tag"]
                        && repo.tag(field(p, "tag")?).await? == self.head,
                    "Verify the published tag on GitHub"
                );
            }
            "dispatch" => {
                let key = self.ledger(&repo);
                let request = uuid::Uuid::new_v4().to_string();
                {
                    let db = self.db.lock().unwrap();
                    let before = db.get("presentation", &key)?.unwrap_or(Value::Null);
                    ensure!(
                        hash(&before) == plan["history"],
                        "History changed. Review before dispatch"
                    );
                    let mut rows = before.as_array().cloned().unwrap_or_default();
                    rows.insert(0,json!({"environment":p["environment"],"mode":p["mode"],"tag":p["tag"],"request":request,"sha":plan["sha"],"workflow":plan["workflow"],"state":"unknown","time":db::now_ms()}));
                    if rows.len() > 120 {
                        let index = rows
                            .iter()
                            .rposition(|r| done(r) && r["state"] != "verified")
                            .or_else(|| {
                                (1..rows.len()).rev().find(|&i| {
                                    done(&rows[i])
                                        && rows[..i]
                                            .iter()
                                            .filter(|v| {
                                                v["environment"] == rows[i]["environment"]
                                                    && v["state"] == "verified"
                                            })
                                            .count()
                                            >= 2
                                })
                            })
                            .context("Review outstanding deployments before continuing")?;
                        rows.remove(index);
                    }
                    db.put("presentation", &key, &json!(rows))?;
                }
                repo.api(&format!("actions/workflows/{}/dispatches",field(plan,"workflow")?),Some(json!({"ref":p["tag"],"inputs":{"environment":p["environment"],"revision":plan["sha"],"mode":p["mode"],"request_id":request}}))).await.context("Delivery acknowledgement missing. Refresh history before continuing")?;
                return Ok(json!({"request":request}));
            }
            _ => bail!("Unknown remote action"),
        }
        Ok(json!({"head":self.head}))
    }
}
fn done(r: &Value) -> bool {
    matches!(
        r["state"].as_str(),
        Some("verified" | "rehearsed" | "failed" | "abandoned")
    )
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn no_false_success() {
        assert!(!contract_header(
            "run-name: ${{ inputs.request_id }}\njobs:\n  request_id:\n  mode:\n  environment:\n  revision:"
        ));
        let record = json!({"mode":"rollback","sha":"abc","request":"new"});
        let mut run = json!({"head_sha":"abc","event":"workflow_dispatch","display_title":"old","status":"completed","conclusion":"success"});
        assert_eq!(state(&run, &record, true), "unknown");
        run["display_title"] = json!("new");
        assert_eq!(state(&run, &record, false), "unverified");
        assert_eq!(state(&run, &record, true), "verified");
        assert!(!version("v1.02.0"));
        assert!(version("v1.2.0"));
        assert!(!scrub("token=private\nerror src/main.rs:22").contains("private\n"));
    }
}
