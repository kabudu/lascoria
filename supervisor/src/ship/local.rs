use super::*;
use std::collections::BTreeSet;
use studio::files;

fn branch(name: &str) -> Result<()> {
    ensure!(
        name.len() <= 150
            && !name.starts_with('-')
            && !name.to_lowercase().starts_with("lascoria/")
            && !name.contains("..")
            && name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._/-".contains(&b)),
        "Choose a regular branch name outside the reserved lascoria/ namespace"
    );
    Ok(())
}
fn paths(data: &str) -> BTreeSet<&str> {
    data.split_terminator('\0').collect()
}
impl Scope<'_> {
    pub(super) async fn map(&self) -> Result<Value> {
        let (refs, log, trees, stashes, status, conflicts) = tokio::try_join!(
            self.read(&[
                "for-each-ref",
                "--sort=-committerdate",
                "--count=120",
                "--format=%(refname)%00%(if)%(*objectname)%(then)%(*objectname)%(else)%(objectname)%(end)%00%(subject)",
                "refs/heads",
                "refs/remotes",
                "refs/tags"
            ]),
            self.read(&[
                "log",
                "-60",
                "--topo-order",
                "--format=%H%x00%P%x00%at%x00%s",
                "HEAD",
                "--branches"
            ]),
            self.read(&["worktree", "list", "--porcelain", "-z"]),
            self.read(&["stash", "list", "-20", "--format=%gd%x00%H%x00%s"]),
            self.status(),
            self.read(&[
                "diff",
                "--no-ext-diff",
                "--no-textconv",
                "--name-only",
                "--diff-filter=U",
                "-z"
            ])
        )?;
        let checkpoints = self
            .read(&[
                "for-each-ref",
                "--sort=-refname",
                "--count=24",
                "--format=%(refname)%00%(objectname)%00%(subject)",
                "refs/lascoria/checkpoints",
            ])
            .await?;
        let refs = refs + &checkpoints;
        let rows = |s: &str| {
            s.lines()
                .map(|line| json!(line.split('\0').collect::<Vec<_>>()))
                .collect::<Vec<_>>()
        };
        let trees=trees.split("\0\0").filter_map(|t|{
 let mut items=t.split('\0');
 let path=items.next()?.strip_prefix("worktree ")?;
 Some(json!({"name":Path::new(path).file_name()?.to_str(),"here":Path::new(path)==self.root,"branch":items.find_map(|v|v.strip_prefix("branch refs/heads/"))}))
 }).collect::<Vec<_>>();
        Ok(
            json!({"branch":self.branch,"head":self.head,"managed":self.row["managedWorkspace"].is_object(),"refs":rows(&refs),"commits":rows(&log),"trees":trees,"stashes":rows(&stashes),"dirty":!status.is_empty(),"conflicts":paths(&conflicts),"notes":self.get(&self.key)?,"profiles":self.get(&format!("{}:profiles",self.repo_key))?,"operation":self.pending().await?}),
        )
    }
    async fn pending(&self) -> Result<Option<&'static str>> {
        for (flag, action) in [
            ("rebase-merge", "rebase"),
            ("CHERRY_PICK_HEAD", "cherry-pick"),
            ("MERGE_HEAD", "merge"),
        ] {
            if base_update::git_path(self.root, flag).await?.try_exists()? {
                return Ok(Some(action));
            }
        }
        Ok(None)
    }
    pub(super) async fn compare(&self, p: &Value) -> Result<Value> {
        let from = self.resolve(field(p, "from")?).await?;
        let to = self.resolve(field(p, "to")?).await?;
        let names = self
            .read(&[
                "diff",
                "--name-only",
                "--no-renames",
                "-z",
                &from,
                &to,
                "--",
            ])
            .await?;
        let files = paths(&names);
        let selected = p["path"]
            .as_str()
            .filter(|v| files.contains(v))
            .or_else(|| files.first().copied());
        let mut patch = String::new();
        if let Some(path) = selected
            && files::validate(path).is_ok()
        {
            // A large or non-text file must not hide the rest of the comparison.
            // Notes still require a real patch line in note().
            patch = self
                .read(&[
                    "diff",
                    "--no-ext-diff",
                    "--no-textconv",
                    "--no-color",
                    "--no-renames",
                    &from,
                    &to,
                    "--",
                    path,
                ])
                .await
                .unwrap_or_default();
        }
        let mut overlap = None;
        if let Ok(base) = self.read(&["merge-base", &from, &to]).await {
            let left = self
                .read(&[
                    "diff",
                    "--no-ext-diff",
                    "--no-textconv",
                    "--name-only",
                    "-z",
                    base.trim(),
                    &from,
                    "--",
                ])
                .await?;
            let right = self
                .read(&[
                    "diff",
                    "--no-ext-diff",
                    "--no-textconv",
                    "--name-only",
                    "-z",
                    base.trim(),
                    &to,
                    "--",
                ])
                .await?;
            overlap = Some(json!(
                paths(&left)
                    .intersection(&paths(&right))
                    .collect::<Vec<_>>()
            ));
        }
        Ok(
            json!({"from":from,"to":to,"files":files,"path":selected,"patch":patch,"overlap":overlap}),
        )
    }
    pub(super) async fn conflict(&self, p: &Value) -> Result<Value> {
        let path = field(p, "path")?;
        files::validate(path)?;
        let stages = self.read(&["ls-files", "-u", "-z", "--", path]).await?;
        ensure!(!stages.is_empty(), "Refresh the conflict list");
        let mut value = json!({});
        for entry in stages.split_terminator('\0') {
            let mut parts = entry
                .split_once('\t')
                .context("Invalid file stage")?
                .0
                .split(' ');
            ensure!(
                matches!(parts.next(), Some("100644" | "100755")),
                "Use Git to resolve this file type"
            );
            let oid = parts.next().context("Missing object")?;
            let key = match parts.next() {
                Some("1") => "base",
                Some("2") => "ours",
                Some("3") => "theirs",
                _ => bail!("Invalid file stage"),
            };
            value[key] = json!(self.read(&["cat-file", "blob", oid]).await?);
        }
        let file = files::read(self.root, path)?;
        value["text"] = json!(file.text);
        value["revision"] = json!(file.revision);
        Ok(value)
    }
    async fn note(&self, p: &Value) -> Result<Value> {
        let diff = self.compare(p).await?;
        let line = p["line"].as_u64().context("Select a line")? as usize;
        let text = field(p, "text")?;
        ensure!(
            text.len() <= 2000
                && diff["path"] == p["path"]
                && diff["from"] == p["from"]
                && diff["to"] == p["to"]
                && field(&diff, "patch")?.lines().nth(line).is_some(),
            "Review this exact change and write a shorter note"
        );
        let mut notes = self.get(&self.key)?.as_array().cloned().unwrap_or_default();
        ensure!(
            notes.len() < 100,
            "Remove an old comment before adding another"
        );
        notes.push(json!({"from":p["from"],"to":p["to"],"path":p["path"],"line":line,"text":text,"task":p["task"].as_str().unwrap_or("").chars().take(128).collect::<String>()}));
        Ok(json!(notes))
    }
    pub(super) async fn plan(&self, a: &str, p: &Value) -> Result<Value> {
        let managed = self.row["managedWorkspace"].is_object();
        let mut plan = json!({});
        if a == "comment" {
            self.note(p).await?;
            return Ok(json!({"notes":hash(&self.get(&self.key)?)}));
        }
        if a == "removeNote" {
            return Ok(json!({"notes":hash(&self.get(&self.key)?)}));
        }
        if a == "resolve" || a == "continue" {
            base_update::safe_config(self.root).await?;
            let op = self.pending().await?.context("No pending Git operation")?;
            let saved = self.get(&format!("{}:pending", self.key))?;
            ensure!(
                saved["operation"] == op && saved["state"] == self.operation_state(op).await?,
                "This operation changed outside Delivery. Continue it in Git"
            );
            plan["operation"] = json!(op);
            plan["state"] = saved["state"].clone();
            if a == "resolve" {
                let conflict = self.conflict(p).await?;
                ensure!(
                    p["revision"] == conflict["revision"]
                        && p["text"].as_str().is_some_and(|text| !text
                            .lines()
                            .any(|l| l.starts_with("<<<<<<<")
                                || l.starts_with("=======")
                                || l.starts_with(">>>>>>>"))),
                    "Review the latest file and remove conflict markers"
                );
                plan["conflict"] = json!(hash(&conflict));
            } else {
                ensure!(
                    self.read(&["ls-files", "-u"]).await?.is_empty(),
                    "Resolve all conflicts first"
                );
                self.read(&["diff", "--quiet", "--no-ext-diff", "--no-textconv", "--"])
                    .await?;
            }
        } else {
            base_update::guards(self.root).await?;
            ensure!(
                base_update::merge_head(self.root).await?.is_none() && !self.branch.is_empty(),
                "Finish the current operation on a branch first"
            );
            if managed {
                base_update::branch_head(self.root, self.row).await?;
            }
            if !matches!(a, "stash" | "commit") {
                base_update::clean(self.root).await?;
            }
            match a {
                "create" | "rename" | "delete" | "switch" => {
                    ensure!(
                        !managed || a == "create",
                        "Keep this task on its own branch"
                    );
                    let name = field(p, "name")?;
                    branch(name)?;
                    self.read(&["check-ref-format", "--branch", name]).await?;
                    if a != "create" {
                        let sha = self.resolve(&format!("refs/heads/{name}")).await?;
                        ensure!(name != self.branch, "Choose another branch");
                        let full = format!("branch refs/heads/{name}");
                        ensure!(
                            !self
                                .read(&["worktree", "list", "--porcelain", "-z"])
                                .await?
                                .split('\0')
                                .any(|entry| entry == full),
                            "That branch is in another worktree"
                        );
                        if a == "delete" {
                            self.read(&["merge-base", "--is-ancestor", &sha, &self.head])
                                .await
                                .context("Only fully merged branches can be removed")?;
                        }
                        plan["target"] = json!(sha);
                    }
                    if a == "rename" {
                        let new = field(p, "newName")?;
                        branch(new)?;
                        self.read(&["check-ref-format", "--branch", new]).await?;
                    }
                }
                "stash" => {
                    ensure!(!self.status().await?.is_empty(), "No changes to save");
                }
                "commit" => {
                    ensure!(
                        managed && p["trust"] == true && field(p, "message")?.len() <= 4000,
                        "Review repository execution and select a staged task change"
                    );
                    plan["trust"] = git::commit_policy(self.root).await?;
                    plan["staged"] = json!(
                        self.read(&[
                            "diff",
                            "--cached",
                            "--no-ext-diff",
                            "--no-textconv",
                            "--no-color",
                            "--"
                        ])
                        .await?
                    );
                    plan["tree"] = json!(self.read(&["write-tree"]).await?.trim());
                    ensure!(
                        plan["tree"] != self.read(&["rev-parse", "HEAD^{tree}"]).await?.trim(),
                        "Stage changes first"
                    );
                }
                "forget" => {
                    let reference = field(p, "reference")?;
                    let key = reference
                        .strip_prefix("refs/lascoria/checkpoints/")
                        .context("Choose a checkpoint")?;
                    ensure!(
                        key.bytes().all(|v| v.is_ascii_hexdigit() || v == b'-'),
                        "Invalid checkpoint"
                    );
                    plan["target"] = json!(self.resolve(reference).await?);
                }
                "checkpoint" => {}
                "merge" | "rebase" | "cherry-pick" | "restore" | "applyStash" => {
                    let target = self.resolve(field(p, "target")?).await?;
                    if a == "applyStash" {
                        ensure!(
                            self.read(&["stash", "list", "--format=%H", "-20"])
                                .await?
                                .lines()
                                .any(|v| v == target),
                            "Choose a current stash"
                        );
                    }
                    if a == "restore" {
                        let path = field(p, "path")?;
                        files::validate(path)?;
                        self.read(&["ls-files", "--error-unmatch", "--", path])
                            .await?;
                        self.read(&["cat-file", "-e", &format!("{target}:{path}")])
                            .await?;
                    }
                    plan["target"] = json!(target);
                }
                _ => bail!("Unknown Delivery action"),
            }
        }
        ensure!(
            !self
                .read(&["ls-files", "-v", "-z"])
                .await?
                .split_terminator('\0')
                .any(|v| v.starts_with('S')
                    || v.as_bytes().first().is_some_and(u8::is_ascii_lowercase)),
            "Review sparse or hidden index entries in Git first"
        );
        if matches!(a, "stash" | "commit" | "resolve" | "continue") {
            plan["index"] = json!(hash(&json!(
                self.read(&["ls-files", "--stage", "-z"]).await?
            )));
            plan["files"] = json!(workspace::content_fingerprint(self.root).await?);
        }
        Ok(plan)
    }
    async fn operation_state(&self, op: &str) -> Result<Value> {
        let rev = match op {
            "merge" => "MERGE_HEAD",
            "rebase" => "REBASE_HEAD",
            _ => "CHERRY_PICK_HEAD",
        };
        let mut todo = String::new();
        if op == "rebase" {
            let path = base_update::git_path(self.root, "rebase-merge/git-rebase-todo").await?;
            ensure!(
                path.symlink_metadata()?.is_file() && path.metadata()?.len() < 65536,
                "Review this rebase in Git"
            );
            todo = tokio::fs::read_to_string(path).await?;
            ensure!(
                todo.lines().all(|line| line.trim().is_empty()
                    || line.starts_with('#')
                    || line.starts_with("pick ")),
                "Review custom rebase steps in Git"
            );
        }
        Ok(json!([
            hash(&json!(todo)),
            self.resolve(rev).await?,
            self.resolve("HEAD").await?,
            self.read(&["branch", "--show-current"]).await?.trim()
        ]))
    }
    async fn integrate(&self, op: &str, args: &[&str]) -> Result<Value> {
        let result = self.execute(args).await;
        let pending = format!("{}:pending", self.key);
        if self.pending().await? == Some(op) && !self.read(&["ls-files", "-u"]).await?.is_empty() {
            self.put(
                &pending,
                &json!({"operation":op,"state":self.operation_state(op).await?}),
            )?;
            return Ok(json!({"conflicts":true}));
        }
        result?;
        self.put(&pending, &Value::Null)?;
        Ok(json!({"head":self.resolve("HEAD").await?}))
    }
    pub(super) async fn apply(&self, a: &str, p: &Value, plan: &Value) -> Result<Value> {
        let target = plan["target"].as_str().unwrap_or_default();
        let name = p["name"].as_str().unwrap_or_default();
        if a == "comment" {
            self.put(&self.key, &self.note(p).await?)?;
            return Ok(json!({}));
        }
        if a == "removeNote" {
            let mut notes = self.get(&self.key)?;
            notes
                .as_array_mut()
                .context("No saved comments")?
                .retain(|v| v != &p["note"]);
            self.put(&self.key, &notes)?;
            return Ok(json!({}));
        }
        let checkpoint = format!(
            "refs/lascoria/checkpoints/{}-{}",
            db::now_ms(),
            uuid::Uuid::new_v4()
        );
        if matches!(
            a,
            "merge"
                | "rebase"
                | "cherry-pick"
                | "checkpoint"
                | "restore"
                | "commit"
                | "delete"
                | "switch"
                | "applyStash"
        ) {
            let saved = self
                .read(&[
                    "for-each-ref",
                    "--format=%(refname)",
                    "refs/lascoria/checkpoints",
                ])
                .await?;
            ensure!(
                saved.lines().count() < 256,
                "Review saved checkpoints and remove old ones before making more"
            );
            self.execute(&[
                "update-ref",
                &checkpoint,
                if a == "delete" { target } else { &self.head },
                "",
            ])
            .await?;
        }
        match a {
            "forget" => {
                self.execute(&["update-ref", "-d", field(p, "reference")?, target])
                    .await?
            }
            "checkpoint" => return Ok(json!({"checkpoint":checkpoint})),
            "create" => {
                self.execute(&["branch", "--no-track", name, &self.head])
                    .await?
            }
            "rename" => {
                self.execute(&["branch", "-m", name, field(p, "newName")?])
                    .await?
            }
            "delete" => self.execute(&["branch", "-d", name]).await?,
            "switch" => {
                self.execute(&["checkout", "--no-overwrite-ignore", "--no-guess", name])
                    .await?
            }
            "stash" => {
                self.execute(&[
                    "stash",
                    "push",
                    "--include-untracked",
                    "-m",
                    "Saved in Lascoria",
                ])
                .await?
            }
            "applyStash" => self.execute(&["stash", "apply", target]).await?,
            "restore" => {
                self.execute(&[
                    "restore",
                    "--source",
                    target,
                    "--worktree",
                    "--",
                    field(p, "path")?,
                ])
                .await?
            }
            "commit" => {
                git::trusted_commit(self.root, field(p, "message")?, &plan["trust"]).await?;
                let head = self.resolve("HEAD").await?;
                ensure!(head != self.head, "Git did not create a commit");
                return Ok(
                    json!({"head":head,"changed":self.read(&["rev-parse","HEAD^{tree}"]).await?.trim()!=plan["tree"]||self.read(&["log","-1","--format=%B"]).await?.trim()!=field(p,"message")?.trim()}),
                );
            }
            "merge" => {
                return self
                    .integrate(
                        a,
                        &[
                            "merge",
                            "--no-edit",
                            "--no-overwrite-ignore",
                            "--no-autostash",
                            "--no-ff",
                            target,
                        ],
                    )
                    .await;
            }
            "rebase" => {
                return self
                    .integrate(
                        a,
                        &[
                            "rebase",
                            "--merge",
                            "--no-autostash",
                            "--no-update-refs",
                            "--no-fork-point",
                            target,
                        ],
                    )
                    .await;
            }
            "cherry-pick" => return self.integrate(a, &["cherry-pick", target]).await,
            "continue" => {
                return self
                    .integrate(
                        field(plan, "operation")?,
                        &[field(plan, "operation")?, "--continue"],
                    )
                    .await;
            }
            "resolve" => {
                let path = field(p, "path")?;
                let text = p["text"].as_str().context("Resolution required")?;
                files::save(self.root, path, text, &p["revision"], || {
                    workspace::check_trusted_root(self.row)
                })?;
                ensure!(
                    files::read(self.root, path)?.text == text,
                    "File changed before staging"
                );
                self.execute(&["add", "--", path]).await?
            }
            _ => bail!("Unknown operation"),
        };
        Ok(json!({"head":self.resolve("HEAD").await?}))
    }
}
