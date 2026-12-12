#!/usr/bin/env python3
"""Codex hook adapter for the shared learning vault.

Codex hook payloads differ from Claude Code's. Keep separate runtime state and
conversation logs, while reusing the existing record reader and clock logic.
The log uses the transcript when available and falls back to final messages.
"""

import argparse
import fcntl
import hashlib
import importlib.util
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

VAULT = Path(__file__).resolve().parents[2]
CLAUDE_HOOKS = VAULT / ".claude" / "hooks"
sys.path.insert(0, str(CLAUDE_HOOKS))
from session_context import start_context  # noqa: E402

spec = importlib.util.spec_from_file_location("shared_learning_clock", CLAUDE_HOOKS / "obsidian-live.py")
shared = importlib.util.module_from_spec(spec)
spec.loader.exec_module(shared)

# The tutoring reply check Claude Code runs on Stop (.claude/hooks/reply-check.py). Codex runs the same checks on
# the same reply, read from this hook's own state instead of a Claude transcript (12 Dec 2026: Codex tutoring
# replies went unchecked while six fixes landed on the Claude side).
spec = importlib.util.spec_from_file_location("shared_reply_check", CLAUDE_HOOKS / "reply-check.py")
reply_check = importlib.util.module_from_spec(spec)
spec.loader.exec_module(reply_check)

SLUG = re.compile(r"[a-z0-9][a-z0-9-]{0,63}$")
LEARN_END = re.compile(r"^\s*[$/]learn-end(?:\s|$)", re.I)
LEARN_COMMAND = re.compile(r"^\s*[$/]learn-[a-z]+", re.I)
SKILL_SUBJECT = re.compile(r"(?:^|\s)(?:\$|/)?learn-(?:start|resume|practice)\s+([a-z0-9][a-z0-9-]{0,63})(?=\s|$)", re.I)


def stamp():
    return datetime.now(timezone.utc).isoformat()


def runtime(vault):
    path = vault / "learn" / ".codex-runtime"
    path.mkdir(parents=True, exist_ok=True)
    return path


def session_id(payload):
    value = payload.get("session_id", "")
    return value if re.fullmatch(r"[A-Za-z0-9_-]{1,128}", value) else None


def load_state(path, sid):
    try:
        return json.loads(path.read_text())
    except (FileNotFoundError, json.JSONDecodeError):
        return {"session_id": sid, "entries": [], "subject": None}


def subject_from_prompt(vault, prompt):
    explicit = SKILL_SUBJECT.search(prompt)
    if explicit:
        return explicit.group(1).lower()
    # Natural phrasing is useful when resuming an existing subject, but avoid
    # guessing a new folder name from an arbitrary sentence.
    if not re.search(r"\b(?:learn|resume|continue|study)\b", prompt, re.I):
        return None
    subjects = vault / "learn" / "subjects"
    matches = [path.name for path in subjects.iterdir()
               if path.is_dir() and re.search(r"(?<![\w-])" + re.escape(path.name) + r"(?![\w-])", prompt, re.I)] if subjects.is_dir() else []
    return matches[0] if len(matches) == 1 else None


def transcript_messages(path, sid):
    """Read completed learner-facing messages from the current Codex rollout shape."""
    if not path:
        return None
    try:
        rows = [json.loads(line) for line in Path(path).read_text().splitlines()]
        if not rows or rows[0].get("type") != "session_meta" or rows[0]["payload"].get("session_id") != sid:
            return None
        messages = {}
        for row in rows:
            payload = row.get("payload", {})
            if row.get("type") != "event_msg" or payload.get("type") != "item_completed":
                continue
            item = payload.get("item", {})
            if item.get("type") != "AgentMessage":
                continue
            turn = payload.get("turn_id")
            parts = item.get("content", [])
            if not turn or not isinstance(parts, list) or any(part.get("type") != "Text" for part in parts):
                return None
            message = "\n".join(part["text"] for part in parts).strip()
            if message:
                messages.setdefault(turn, []).append({"turn": turn, "role": "assistant", "text": message,
                                                     "time": row["timestamp"]})
        return messages
    except (OSError, ValueError, KeyError, TypeError):
        return None


def save_log(vault, rt, subject):
    folder = vault / "learn" / "subjects" / subject
    if not folder.is_dir():
        return
    states = []
    for path in rt.glob("*.json"):
        if path.name == "clocks.json":
            continue
        try:
            state = json.loads(path.read_text())
        except (OSError, json.JSONDecodeError):
            continue
        captured = transcript_messages(state.get("transcript_path"), state.get("session_id"))
        entries = []
        for item in state.get("entries", []):
            if item.get("subject") != subject:
                continue
            if item["role"] == "user":
                entries.append(item)
                entries.extend({**reply, "subject": subject} for reply in (captured or {}).get(item.get("turn"), []))
            elif not captured or item.get("turn") not in captured:
                entries.append(item)
        if entries:
            states.append({**state, "entries": entries, "transcript_captured": captured is not None})
    states.sort(key=lambda state: (state["entries"][0]["time"], state["session_id"]))
    lines = ["---", "type: learning-chat-log", f"subject: {json.dumps(subject)}",
             "source: codex", f"conversations: {len(states)}",
             f"updated: {json.dumps(datetime.now().strftime('%Y-%m-%d'))}",
             "---", "", "# Codex chat log", "",
             "> [!info] Codex chat log", "> Transcript messages appear when available. Otherwise, each turn shows its final reply only.",
             f"> [[learn/subjects/{subject}/record|Record]] · [[learn/subjects/{subject}/plan|Plan]] · [[learn/subjects/{subject}/progress|Progress]]", ""]
    for state in states:
        lines += [f"## Conversation — {state['entries'][0]['time'][:10]}", "",
                  f"*{state.get('model') or 'Model not reported'}*", "",
                  "Transcript messages" if state["transcript_captured"] else "Completed-turn summary", ""]
        replied_turns = {item.get("turn") for item in state["entries"] if item["role"] == "assistant"}
        for item in state["entries"]:
            message = item["text"].strip()
            if not message:
                continue
            time = shared.local_clock(item["time"])
            if item["role"] == "user":
                lines += [f"> [!quote] You · {time}"] + ["> " + line if line else ">" for line in message.splitlines()] + [""]
                if item.get("turn") not in replied_turns:
                    lines += ["> [!warning] Reply not captured for this prompt", ""]
            else:
                message = shared.save_note.strip(message)   # the save note is for the hook, not the learner
                if message:
                    lines += [message, ""]
    shared.atomic_write(folder / "codex-log.md", "\n".join(lines))


def session_start(vault, subject=None):
    return start_context(vault, subject, host="codex")


# The edit guard. Claude Code asks before any edit to the teaching rules (learn/system/) or the learner's
# preferences (learn/me/) through an `ask` rule in .claude/settings.json. A Codex hook cannot ask, so it denies
# the edit and tells the tutor to ask in chat; Edison's yes as the next message lets that turn's edits through
# (12 Dec 2026: Codex had only AGENTS.md's written rule, so nothing stopped a mid-lesson edit to tutor.md).
GUARDED = ("learn/system", "learn/me")
PATCH_PATHS = re.compile(r"^\*\*\* (?:Add|Update|Delete) File: (.+)$|^\*\*\* Move to: (.+)$", re.M)
SHELL_WRITE = re.compile(r">|\b(?:sed|perl)\s+-i|\btee\b|\b(?:mv|cp|rm|truncate|touch)\s", re.I)
YES = re.compile(r"^\s*(?:y|yes|yeah|yep|ok|okay|sure|approved?|go ahead|do it|yes,? (?:go ahead|do it|edit it))[\s.!]*$", re.I)


def guarded_targets(vault, payload):
    """The guarded files an apply_patch or shell command would change, as vault-relative paths."""
    tool = payload.get("tool_name")
    command = str((payload.get("tool_input") or {}).get("command", ""))
    cwd = Path(payload.get("cwd") or vault)
    if tool == "apply_patch":
        paths = [a or b for a, b in PATCH_PATHS.findall(command)]
    elif tool == "Bash" and SHELL_WRITE.search(command):
        paths = re.findall(r"[\w./~-]*learn/(?:system|me)\b[\w./-]*", command)
    else:
        return []
    found = []
    for raw in paths:
        path = Path(raw.strip()).expanduser()
        try:
            rel = (path if path.is_absolute() else cwd / path).resolve().relative_to(vault.resolve()).as_posix()
        except ValueError:
            continue
        if rel.startswith(GUARDED) and rel not in found:
            found.append(rel)
    return found


def guard_edit(vault, state, payload):
    """Deny an edit to the teaching rules or preferences until Edison says yes in chat."""
    targets = guarded_targets(vault, payload)
    if not targets:
        return ""
    prompts = [item["text"] for item in state["entries"] if item["role"] == "user"]
    if state.get("edit_asked") and prompts and YES.match(prompts[-1]):
        return ""
    state["edit_asked"] = True
    return {"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny",
            "permissionDecisionReason": (
                "Edit guard: " + ", ".join(targets) + " holds Edison's teaching rules or preferences, which change "
                "only with his yes (AGENTS.md: during a lesson, learn/system/ is read-only). Do not work around this. "
                "Stop and ask him in one line which file you want to change and why, then wait. If his next message "
                "is a yes, retry the same edit and it goes through. If $learn-end was writing preferences, a no "
                "counts as a blocked write for step 7.")}}


def check_reply(vault, rt, state, sid, payload):
    """Hold a rule-breaking tutoring reply back once, the way reply-check.py's Stop hook does for Claude Code.

    Runs only while a subject is selected and never on a continuation another Stop hook asked for. The turns come
    from this hook's state: the tutor's replies before the learner's last message, that message, and this reply.
    Codex commands start with $; they are read as the / commands reply-check.py knows.
    """
    if payload.get("stop_hook_active") or not state.get("subject"):
        return ""
    items = []
    for item in state["entries"]:
        if item["role"] == "user":
            text = re.sub(r"^(\s*)\$learn-", r"\1/learn-", item["text"])
            items.append({"who": "learner", "kind": "text", "text": text})
        else:
            text = shared.save_note.strip(item["text"])
            if text.strip():
                items.append({"who": "tutor", "kind": "text", "text": text})
    asked, learner, reply = reply_check.split_last_turn(items)
    command = reply_check.learner_command(learner)
    if command in reply_check.SKIP_COMMANDS or not reply:
        return ""
    findings = reply_check.reply_findings(reply, asked, learner, command)
    if not findings:
        return ""
    digest = hashlib.sha256("\n\n".join(reply).encode("utf-8")).hexdigest()[:16]
    logged = [(kind, text) for kind, text in findings if kind not in reply_check.HOLD]
    if logged:
        reply_check.log_would_hold(vault, sid, digest, logged, reply)
    problems = [text for kind, text in findings if kind in reply_check.HOLD]
    if not problems:
        return ""
    flagged = state.setdefault("reply_check_flagged", [])
    if digest in flagged:
        return ""   # held once already; the same reply is never held twice
    flagged.append(digest)
    del flagged[:-reply_check.FLAGGED_KEEP]
    state["entries"][-1]["held"] = True
    return {"decision": "block", "reason": (
        "Reply check (tutor.md): " + " ".join(problems)
        + " Rewrite the reply with these fixed; the same reply is never held twice."
        + " The learner sees only the rewrite, so it must not mention this check, a hook, or the rewrite.")}


def hook(vault, payload):
    event = payload.get("hook_event_name")
    sid = session_id(payload)
    if not sid:
        return ""
    rt = runtime(vault)
    with (rt / (sid + ".lock")).open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        path = rt / (sid + ".json")
        state = load_state(path, sid)
        if payload.get("model"):
            state["model"] = payload["model"]
        if payload.get("transcript_path"):
            state["transcript_path"] = payload["transcript_path"]
        notice, decision = "", ""
        previous_subject = state.get("subject")
        if event == "UserPromptSubmit":
            prompt = payload.get("prompt", "")
            # $learn-end closes the route the way obsidian-live.py does for Claude Code: its own turn stays with the
            # subject, and the next message that is not a $learn-* command leaves it.
            if state.get("ended") and not LEARN_COMMAND.match(prompt):
                state["subject"], state["ended"] = None, False
            if subject := subject_from_prompt(vault, prompt):
                state["subject"], state["ended"] = subject, False
            elif state.get("subject") and LEARN_END.match(prompt):
                state["ended"] = True
            turn = payload.get("turn_id") or "prompt-" + str(len(state["entries"]))
            if prompt and not any(item.get("turn") == turn and item["role"] == "user" for item in state["entries"]):
                state["entries"].append({"turn": turn, "role": "user", "text": prompt,
                                         "time": stamp(), "subject": state.get("subject")})
                if state.get("subject"):
                    notice = shared.update_clock(vault, rt, state, "prompt")
                if state.get("save_problems"):
                    notice = "\n\n".join(p for p in (notice, shared.save_note.notice(state.pop("save_problems"))) if p)
            # Code the learner sent from the Obsidian Code runner pane reaches the tutor with the next prompt.
            if code := shared.take_share(vault / ".claude" / "obsidian-live", state):
                notice = "\n\n".join(p for p in (notice, code) if p)
        elif event == "Stop":
            message = payload.get("last_assistant_message")
            turn = payload.get("turn_id") or "reply-" + str(len(state["entries"]))
            if payload.get("stop_hook_active") and message:
                # The rewrite of a reply the check held back replaces the held draft in the log.
                state["entries"] = [item for item in state["entries"] if not item.get("held")]
            if message and not any(item.get("turn") == turn and item["role"] == "assistant" for item in state["entries"]):
                state["entries"].append({"turn": turn, "role": "assistant", "text": message,
                                         "time": stamp(), "subject": state.get("subject")})
            # The save note (.claude/hooks/save_note.py), shared with Claude Code. The last message is the turn's
            # final reply, where the note goes; anything not written is told to the tutor at its next prompt.
            if message and "<!--" in message:
                try:
                    _, problems = shared.save_note.apply(vault, state.get("subject"), message, rt)
                except Exception as error:
                    problems = [f"the save hook failed ({error})"]
                if problems:
                    state["save_problems"] = (state.get("save_problems", []) + problems)[-10:]
            decision = check_reply(vault, rt, state, sid, payload)
        if event == "PreToolUse":
            # Only the guard runs here: the logs and the clock don't change on a tool call.
            decision = guard_edit(vault, state, payload)
            shared.atomic_write(path, json.dumps(state, ensure_ascii=False))
            return decision
        shared.atomic_write(path, json.dumps(state, ensure_ascii=False))
        shared.atomic_write(rt / "active-session", sid)
        for subject in {previous_subject, state.get("subject")} - {None}:
            save_log(vault, rt, subject)
        if event == "SessionStart":
            return session_start(vault, state.get("subject"))
        if event == "Stop":
            return decision
        return notice


def select(vault, subject):
    if not SLUG.fullmatch(subject):
        raise ValueError("subject must be a lowercase hyphenated slug")
    rt = runtime(vault)
    active = rt / "active-session"
    if not active.is_file():
        return "No active Codex hook session. The learning records still work."
    sid = active.read_text().strip()
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", sid):
        return "No valid active Codex hook session."
    with (rt / (sid + ".lock")).open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        path = rt / (sid + ".json")
        state = load_state(path, sid)
        state["subject"] = subject
        for item in state["entries"]:
            if not item.get("subject"):
                item["subject"] = subject
        shared.atomic_write(path, json.dumps(state, ensure_ascii=False))
        save_log(vault, rt, subject)
    return f"Codex log selected: learn/subjects/{subject}/codex-log.md"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=["hook", "clock", "select"])
    parser.add_argument("--subject")
    parser.add_argument("--vault", type=Path, default=VAULT)
    args = parser.parse_args()
    vault = args.vault.resolve()
    if args.mode == "clock":
        if not args.subject:
            parser.error("clock needs --subject")
        print(shared.clock_report(vault, vault / "learn" / ".codex-runtime", args.subject))
    elif args.mode == "select":
        if not args.subject:
            parser.error("select needs --subject")
        print(select(vault, args.subject))
    else:
        payload = json.load(sys.stdin)
        try:
            result = hook(vault, payload)
            if payload.get("hook_event_name") == "Stop":
                print(json.dumps(result) if isinstance(result, dict) else '{"continue": true}')
            elif isinstance(result, dict):
                print(json.dumps(result))
            elif result:
                print(result)
        except Exception as error:
            print("Codex learning hook failed: " + str(error), file=sys.stderr)
            if payload.get("hook_event_name") == "Stop":
                print('{"continue": true}')


if __name__ == "__main__":
    main()
