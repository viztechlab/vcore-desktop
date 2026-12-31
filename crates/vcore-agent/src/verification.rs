use serde_json::{json, Value};
use vcore_llm::ToolCallRef;

/// State for one run. An edit enables at most one automatic check. A denied
/// request or an indeterminate result disarms automation for the whole run.
#[derive(Default)]
pub(crate) struct Verification {
    pub modified: bool,
    pub verified: bool,
    pub attempts: u64,
    limit: u64,
    dirty: bool,
    blocked: bool,
    failed: bool,
}

impl Verification {
    pub fn new(settings: &Value, interactive_local: bool) -> Self {
        let limit = settings["verificationAttempts"]
            .as_u64()
            .unwrap_or(0)
            .min(5);
        Self {
            limit: if interactive_local { limit } else { 0 },
            ..Self::default()
        }
    }

    pub fn prompt(&self, command: &str) -> String {
        if self.limit == 0 {
            return format!("\nAfter file changes, verify with run_command in the workspace root using exactly {command:?}. Follow normal permissions. Report any blockers.");
        }
        if self.blocked {
            return "\nVerification is blocked or still running. Do not restart the command. Report the unresolved result.".into();
        }
        if self.verified {
            return "\nVerification passed for the current changes. Report the result accurately."
                .into();
        }
        if self.attempts >= self.limit {
            return "\nVerification attempt limit reached. Report outstanding failures and remaining work. Do not rerun the check.".into();
        }
        if self.dirty {
            return "\nA verification check is pending. Finish the requested edits and return a progress update without claiming success. The harness will check the changes.".into();
        }
        if self.failed {
            return "\nThe verification command failed. Inspect the output, fix the underlying issue within scope if possible, and report blockers. A new edit enables a recheck. Do not repeat the unchanged command.".into();
        }
        format!("\nThe harness will run {command:?} after direct file edits when you finish the editing steps. Do not run it separately or claim success before seeing the result.")
    }

    pub fn pending(&self) -> bool {
        self.limit > self.attempts && self.dirty && !self.blocked
    }

    pub fn automatic(&self) -> bool {
        self.limit > 0
    }

    pub fn suppress_retry(&self, command: &str, tc: &ToolCallRef) -> bool {
        self.automatic()
            && Self::matches(command, tc)
            && (self.blocked || self.attempts >= self.limit || (self.attempts > 0 && !self.dirty))
    }

    pub fn metadata(&self) -> Value {
        json!({"attempts":self.attempts, "limit":self.limit, "blocked":self.blocked,
               "failed":self.failed, "pending":self.pending()})
    }

    pub fn matches(command: &str, tc: &ToolCallRef) -> bool {
        !command.is_empty()
            && tc.name == "run_command"
            && tc.arguments["command"].as_str() == Some(command)
            && matches!(tc.arguments["cwd"].as_str(), None | Some("." | ""))
            && tc.arguments["sessionId"].as_str().is_none_or(str::is_empty)
    }

    pub fn observe(&mut self, command: &str, tc: &ToolCallRef, ok: bool, output: &Value) {
        if Self::matches(command, tc) {
            self.attempts += 1;
            self.dirty = false;
            let exit = output["exitCode"].as_i64();
            self.verified = ok && exit == Some(0) && output["running"] != true;
            self.blocked |= exit.is_none() || output["running"] == true;
            self.failed = !self.verified && !self.blocked;
            return;
        }
        if !ok || !output["error"].is_null() {
            return;
        }
        let changed = match tc.name.as_str() {
            "write_file" | "edit" | "move_file" | "delete_file" => true,
            "apply_patch" => output["applied"] != false,
            "task" => output["modified"] == true,
            _ => false,
        };
        if changed {
            self.modified = true;
            self.dirty = true;
            self.verified = false;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn call(name: &str) -> ToolCallRef {
        ToolCallRef {
            id: "test".into(),
            name: name.into(),
            arguments: json!({"command":"check"}),
        }
    }
    #[test]
    fn rechecks_require_new_changes_and_remaining_attempts() {
        let settings = json!({"verificationAttempts":2});
        let mut v = Verification::new(&settings, true);
        let edit = call("edit");
        let check = call("run_command");
        v.observe("check", &call("task"), true, &json!({"modified":false}));
        assert!(!v.pending());
        v.observe("check", &edit, true, &json!({}));
        assert!(v.pending());
        v.observe("check", &check, false, &json!({"exitCode":1}));
        assert!(!v.pending() && v.prompt("check").contains("fix"));
        assert!(v.suppress_retry("check", &check));
        v.observe("check", &edit, true, &json!({}));
        assert!(v.pending());
        v.observe("check", &check, true, &json!({"exitCode":0}));
        assert!(v.verified);
        v.observe("check", &edit, true, &json!({}));
        assert!(!v.pending() && !v.verified);
        assert!(v.suppress_retry("check", &check));
        assert!(!Verification::new(&settings, false).automatic());
    }

    #[test]
    fn permission_denial_and_detachment_disarm_checks() {
        for result in [json!({"error":"denied"}), json!({"running":true})] {
            let mut v = Verification::new(&json!({"verificationAttempts":3}), true);
            v.observe("check", &call("run_command"), false, &result);
            v.observe("check", &call("write_file"), true, &json!({}));
            assert!(!v.pending());
        }
    }
}
