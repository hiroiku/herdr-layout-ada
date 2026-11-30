#!/usr/bin/env python3
"""Reads agent transcripts into one summary per session, for the agent timeline.

    scan.py CACHE SINCE ROOTS_JSON

ROOTS_JSON is a list of {"harness": "claude" | "codex", "dir": ..., "profile": ...}:
a Claude Code projects folder (one per config folder, so per profile) or a Codex
sessions folder. Only transcripts written to since SINCE (epoch seconds) are read,
and each only from where the last run stopped: CACHE keeps, per file, how far it
was read and what it added up to. Prints {"sessions": [...]} as JSON.

A harness is one reader below (claude_line / codex_line) that turns a transcript
line into changes to a session's summary. Adding a harness is adding a reader.
"""
import json, os, sys, time

BUCKET = 600  # seconds per token bucket (10 minutes)
MINUTE = 60


def new_summary(**kw):
    s = {"id": None, "harness": None, "profile": None, "parent": None, "kind": None, "description": None,
         "title": None, "prompt": None, "cwd": None, "branch": None, "model": None, "effort": None,
         "first": None, "last": None, "tokens": {"in": 0, "out": 0, "cache_read": 0, "cache_write": 0},
         "byModel": {}, "buckets": {}, "minutes": [], "now": None, "turn": None, "finished": None}
    s.update(kw)
    return s


def epoch(ts):
    # "2026-11-24T17:22:21.695Z" -> seconds; tolerant of missing fractions.
    try:
        return time.mktime(time.strptime(ts[:19], "%Y-%m-%dT%H:%M:%S")) - time.timezone
    except Exception:
        return None


def touch(s, t, kind="act"):
    if t is None:
        return
    if s["first"] is None or t < s["first"]:
        s["first"] = t
    if s["last"] is None or t > s["last"]:
        s["last"] = t
    m = int(t // MINUTE)
    if not s["minutes"] or s["minutes"][-1] != m:
        s["minutes"].append(m)


def add_tokens(s, t, model, inp, out, cr, cw):
    tk = s["tokens"]
    tk["in"] += inp; tk["out"] += out; tk["cache_read"] += cr; tk["cache_write"] += cw
    total = inp + out + cw  # new tokens: cache reads repeat the context every turn
    if model:
        s["byModel"][model] = s["byModel"].get(model, 0) + total
    if t is not None:
        b = str(int(t // BUCKET) * BUCKET)
        s["buckets"][b] = s["buckets"].get(b, 0) + total


def short(v, n=80):
    v = " ".join(str(v).split())
    return v if len(v) <= n else v[: n - 1] + "…"


def tool_now(name, inp):
    inp = inp or {}
    for k in ("file_path", "path", "command", "pattern", "description", "url", "query", "prompt"):
        if inp.get(k):
            return f"{name}: {short(inp[k], 70)}"
    return name


# --- Claude Code -----------------------------------------------------------------

def claude_line(s, d, st):
    t = epoch(d.get("timestamp") or "")
    typ = d.get("type")
    if d.get("cwd"):
        s["cwd"] = d["cwd"]
        if not s.get("cwd0"): s["cwd0"] = d["cwd"]  # where it started: the process's folder
    if d.get("gitBranch") and d["gitBranch"] != "HEAD": s["branch"] = d["gitBranch"]
    if typ == "ai-title" or typ == "custom-title":
        s["title"] = d.get("aiTitle") or d.get("customTitle") or s["title"]
    elif typ == "assistant":
        m = d.get("message") or {}
        model = d.get("requestedModel") or m.get("model")
        if model and model != "<synthetic>": s["model"] = model
        if d.get("effort"): s["effort"] = d["effort"]
        touch(s, t)
        # One reply is written as several lines (one per block) carrying the same usage.
        mid = m.get("id")
        u = m.get("usage") or {}
        if mid and mid != st.get("msg") and u:
            st["msg"] = mid
            add_tokens(s, t, s["model"], u.get("input_tokens", 0) or 0, u.get("output_tokens", 0) or 0,
                       u.get("cache_read_input_tokens", 0) or 0, u.get("cache_creation_input_tokens", 0) or 0)
        for block in m.get("content") or []:
            if not isinstance(block, dict): continue
            if block.get("type") == "tool_use":
                s["now"] = tool_now(block.get("name", "tool"), block.get("input"))
                s["turn"] = "tool"
            elif block.get("type") == "text" and block.get("text", "").strip():
                s["turn"] = "reply"
        if m.get("stop_reason") == "end_turn":
            s["turn"] = "done"; s["now"] = None
    elif typ == "user":
        m = d.get("message") or {}
        c = m.get("content")
        touch(s, t)
        human = d.get("origin", {}).get("kind") == "human" if isinstance(d.get("origin"), dict) else isinstance(c, str)
        if isinstance(c, str) and c.strip() and not d.get("isMeta"):
            if human or s["prompt"] is None:
                s["prompt"] = short(c, 120)
            if human:
                s["turn"] = "asked"; s["now"] = None


def claude_files(root):
    """(path, session id, parent id or None, meta path or None) for each transcript."""
    try:
        projects = os.scandir(root)
    except OSError:
        return
    for proj in projects:
        if not proj.is_dir(): continue
        try:
            entries = list(os.scandir(proj.path))
        except OSError:
            continue
        for e in entries:
            if e.name.endswith(".jsonl") and e.is_file():
                yield e.path, e.name[:-6], None, None
            elif e.is_dir():
                sub = os.path.join(e.path, "subagents")
                try:
                    for a in os.scandir(sub):
                        if a.name.endswith(".jsonl"):
                            yield a.path, a.name[:-6], e.name, a.path[:-6] + ".meta.json"
                except OSError:
                    pass


# --- Codex -------------------------------------------------------------------------

def codex_line(s, d, st):
    t = epoch(d.get("timestamp") or "")
    typ, p = d.get("type"), d.get("payload") or {}
    if typ == "session_meta":
        s["id"] = p.get("id") or s["id"]
        s["cwd"] = p.get("cwd") or s["cwd"]
        if not s.get("cwd0"): s["cwd0"] = s["cwd"]
        g = p.get("git") or {}
        if g.get("branch"): s["branch"] = g["branch"]
        src = p.get("source")
        if isinstance(src, dict):
            sub = src.get("subagent")
            if isinstance(sub, dict):
                spawn = sub.get("thread_spawn") or {}
                s["parent"] = spawn.get("parent_thread_id") or s["parent"]
                s["kind"] = spawn.get("agent_role") or s["kind"]
                s["description"] = spawn.get("agent_nickname") or s["description"]
        if p.get("agent_nickname"): s["description"] = p["agent_nickname"]
        if p.get("agent_role"): s["kind"] = p["agent_role"]
    elif typ == "turn_context":
        if p.get("model"): s["model"] = p["model"]
        if p.get("effort"): s["effort"] = p["effort"]
        if p.get("cwd"): s["cwd"] = p["cwd"]
    elif typ == "event_msg":
        et = p.get("type")
        touch(s, t)
        if et == "token_count":
            tot = ((p.get("info") or {}).get("total_token_usage")) or {}
            prev = st.get("total") or {}
            def delta(k):
                return max(0, (tot.get(k) or 0) - (prev.get(k) or 0))
            cached = delta("cached_input_tokens")
            add_tokens(s, t, s["model"], max(0, delta("input_tokens") - cached), delta("output_tokens"), cached, 0)
            if tot: st["total"] = tot
        elif et == "user_message":
            msg = p.get("message") or ""
            if msg.strip():
                s["prompt"] = short(msg, 120)
                if s["title"] is None: s["title"] = short(msg, 60)
            s["turn"] = "asked"; s["now"] = None
        elif et == "task_complete":
            s["turn"] = "done"; s["now"] = None
        elif et in ("exec_command_begin",):
            cmd = p.get("command")
            s["now"] = "Bash: " + short(" ".join(cmd) if isinstance(cmd, list) else cmd or "", 70); s["turn"] = "tool"
    elif typ == "response_item":
        if p.get("type") == "function_call":
            args = p.get("arguments")
            try: args = json.loads(args) if isinstance(args, str) else args
            except Exception: args = {}
            s["now"] = tool_now(p.get("name", "tool"), args if isinstance(args, dict) else {}); s["turn"] = "tool"
        touch(s, t)


def codex_files(root, since):
    # sessions/YYYY/MM/DD/rollout-*.jsonl: only days that can hold recent writes are walked.
    try:
        years = sorted(os.listdir(root))
    except OSError:
        return
    floor = time.strftime("%Y/%m/%d", time.gmtime(since - 86400))
    for y in years:
        for mth in sorted(os.listdir(os.path.join(root, y))) if os.path.isdir(os.path.join(root, y)) else []:
            dm = os.path.join(root, y, mth)
            if not os.path.isdir(dm): continue
            for day in sorted(os.listdir(dm)):
                if f"{y}/{mth}/{day}" < floor: continue
                dd = os.path.join(dm, day)
                if not os.path.isdir(dd): continue
                for name in os.listdir(dd):
                    if name.endswith(".jsonl"):
                        yield os.path.join(dd, name), None, None, None


def codex_titles(root):
    # ~/.codex/session_index.jsonl names threads (what Codex shows as the title).
    out = {}
    try:
        with open(os.path.join(os.path.dirname(root.rstrip("/")), "session_index.jsonl"), encoding="utf-8", errors="replace") as f:
            for line in f:
                try:
                    d = json.loads(line)
                except Exception:
                    continue
                if d.get("id") and d.get("thread_name"): out[d["id"]] = d["thread_name"]
    except OSError:
        pass
    return out


# --- reading ---------------------------------------------------------------------------

# Lines worth parsing: a cheap byte test first, since most of a transcript (request
# copies, tool output, file snapshots) says nothing the timeline shows.
WANT = {
    "claude": (b'"type":"assistant"', b'"type":"user"', b'"type":"ai-title"', b'"type":"custom-title"'),
    "codex": (b'"session_meta"', b'"turn_context"', b'"event_msg"', b'"function_call"'),
}
SKIP = {"claude": (b'{"type":"api-', b'{"type":"file-history', b'{"type":"data-flow', b'{"type":"queue-'), "codex": ()}


def wanted(raw, harness):
    if raw.startswith(SKIP[harness]): return False
    if harness == "claude" and b'"type":"user"' in raw and b'"type":"assistant"' not in raw:
        # A user line is a prompt (short) or a tool's output (often huge, and the reply
        # around it already marks the time): only the short ones are read.
        return len(raw) < 16000
    return any(w in raw for w in WANT[harness])


def read_new(path, entry, reader, harness):
    """Reads what was appended since the last run (or all of it, if the file shrank)."""
    try:
        size = os.path.getsize(path)
    except OSError:
        return entry
    if entry is None or size < entry["offset"]:
        entry = {"offset": 0, "state": {}, "summary": None}
    if size == entry["offset"]:
        return entry
    with open(path, "rb") as f:
        f.seek(entry["offset"])
        data = f.read(size - entry["offset"])
    end = data.rfind(b"\n")
    if end < 0:
        return entry
    s = entry["summary"]
    for raw in data[: end + 1].splitlines():
        if not raw.strip() or not wanted(raw, harness): continue
        try:
            d = json.loads(raw)
        except Exception:
            continue
        reader(s, d, entry["state"])
    entry["offset"] += end + 1
    return entry


def main():
    cache_path, since, roots = sys.argv[1], float(sys.argv[2]), json.loads(sys.argv[3])
    try:
        with open(cache_path) as f:
            cache = json.load(f)
    except Exception:
        cache = {}
    if cache.get("v") != 4: cache = {"v": 4, "files": {}}
    files = cache["files"]
    seen, sessions = set(), []
    for root in roots:
        harness, rdir, profile = root["harness"], os.path.expanduser(root["dir"]), root.get("profile")
        found = claude_files(rdir) if harness == "claude" else codex_files(rdir, since)
        titles = codex_titles(rdir) if harness == "codex" else {}
        reader = claude_line if harness == "claude" else codex_line
        for path, sid, parent, meta in found:
            try:
                mtime = os.path.getmtime(path)
            except OSError:
                continue
            if mtime < since: continue
            seen.add(path)
            entry = files.get(path)
            if entry is None or entry.get("summary") is None:
                entry = {"offset": 0, "state": {}, "summary": new_summary(id=sid, harness=harness, profile=profile, parent=parent)}
            entry = read_new(path, entry, reader, harness)
            if entry["summary"] is None:
                entry["summary"] = new_summary(id=sid, harness=harness, profile=profile, parent=parent)
            s = entry["summary"]
            s["profile"] = profile
            if meta and s.get("finished") is not True:
                try:
                    with open(meta) as f:
                        m = json.load(f)
                    s["kind"] = m.get("agentType") or s["kind"]
                    s["description"] = m.get("description") or s["description"]
                    s["finished"] = bool(m.get("finished"))
                    if not s["model"] and m.get("model"): s["model"] = m["model"]
                except Exception:
                    pass
            if harness == "codex" and s["id"] in titles: s["title"] = titles[s["id"]]
            s["mtime"] = mtime
            files[path] = entry
            sessions.append(s)
    # Forget files that left the window.
    for p in list(files):
        if p not in seen: del files[p]
    # Older minutes than the window carry nothing for the view.
    floor = int(since // MINUTE)
    for s in sessions:
        s["minutes"] = [m for m in s["minutes"] if m >= floor]
    tmp = cache_path + ".tmp"
    os.makedirs(os.path.dirname(cache_path), exist_ok=True)
    with open(tmp, "w") as f:
        json.dump(cache, f)
    os.replace(tmp, cache_path)
    json.dump({"sessions": sessions, "at": time.time()}, sys.stdout)


if __name__ == "__main__":
    main()
