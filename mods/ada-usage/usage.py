#!/usr/bin/env python3
"""Usage readings for the sidebar's Usage block: each signed-in account's 5-hour and weekly
windows, its credits, and where each window is headed at the recent pace.

    usage.py STATE ROOTS [--force]

ROOTS is JSON: {"claude": [config dirs], "codex": [codex homes]}. Prints JSON on stdout.

Sources, all standard installs (nothing this machine-specific):
  - Codex writes its rate limits and credits into its own session logs: read from there,
    no network.
  - Claude Code keeps them only server-side: the profile's own OAuth access token (macOS
    Keychain, else <config dir>/.credentials.json) is used once to read the usage endpoint.
    An expired token is never refreshed here (that would sign Claude Code out); the account
    shows its last reading until Claude Code refreshes it.

The token stays in this process: it is never printed, logged or passed on a command line.
Each account is asked at most once a minute (STATE keeps the last readings and their
history, which the forecast is drawn from).
"""
import base64
import glob
import hashlib
import json
import os
import subprocess
import sys
import time
import urllib.request
from datetime import datetime

NOW = time.time()
HOME = os.path.expanduser("~")
DEFAULT_CLAUDE = os.path.join(HOME, ".claude")
USAGE_URL = "https://api.anthropic.com/api/oauth/usage"
EVERY = 60            # least time between two reads of one account (s)
BACKOFF = 300         # after the endpoint says "too many requests"
KEEP = 8 * 86400      # history kept (a weekly window and a little)
SPAN = {"5h": 5 * 3600, "7d": 7 * 86400}
RECENT = 3600         # the pace is measured over the last hour of readings…
LEAST = 900           # …when they cover at least 15 minutes
SETTLE = 0.05         # else over the whole window so far, once 5% of it has passed


def iso(s):
    if not s:
        return None
    try:
        return datetime.fromisoformat(str(s).replace("Z", "+00:00")).timestamp()
    except ValueError:
        return None


def load(path, default):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


# ── Claude Code ─────────────────────────────────────────────────────────────────

def claude_secret(config):
    """The profile's stored credentials: Claude Code names its Keychain item after the
    config dir (none for the default one); elsewhere it writes .credentials.json."""
    if sys.platform == "darwin":
        service = "Claude Code-credentials"
        if os.path.realpath(config) != os.path.realpath(DEFAULT_CLAUDE):
            service += "-" + hashlib.sha256(config.encode()).hexdigest()[:8]
        r = subprocess.run(["security", "find-generic-password", "-s", service, "-w"], capture_output=True, text=True)
        if r.returncode == 0:
            try:
                return json.loads(r.stdout.strip())
            except ValueError:
                pass
    return load(os.path.join(config, ".credentials.json"), None)


def claude_account(config):
    path = os.path.join(HOME, ".claude.json") if os.path.realpath(config) == os.path.realpath(DEFAULT_CLAUDE) else os.path.join(config, ".claude.json")
    return (load(path, {}) or {}).get("oauthAccount") or {}


def money(m):
    return m["amount_minor"] / 10 ** m.get("exponent", 2) if isinstance(m, dict) and isinstance(m.get("amount_minor"), (int, float)) else None


def claude_credit(body):
    """Extra usage beyond the plan: { used, limit, pct, currency, digits }, or None."""
    s = body.get("spend") or {}
    if s.get("enabled"):
        used, limit = money(s.get("used")), money(s.get("limit"))
        of = s.get("used") or s.get("limit") or s.get("balance") or {}
        return {"used": used, "limit": limit, "balance": money(s.get("balance")),
                "pct": s.get("percent", (used or 0) / limit * 100) if limit else None,
                "currency": of.get("currency"), "digits": of.get("exponent", 2)}
    e = body.get("extra_usage") or {}
    if e.get("is_enabled"):
        digits = e.get("decimal_places", 2)
        amount = lambda v: v / 10 ** digits if isinstance(v, (int, float)) else None
        used, limit = amount(e.get("used_credits")), amount(e.get("monthly_limit"))
        return {"used": used, "limit": limit, "balance": None,
                "pct": e.get("utilization", (used or 0) / limit * 100) if limit else None,
                "currency": e.get("currency") or "USD", "digits": digits}
    return None


def claude(config, state, force):
    secret = claude_secret(config)
    oauth = (secret or {}).get("claudeAiOauth") or {}
    acct = claude_account(config)
    email = acct.get("emailAddress")
    org = oauth.get("organizationUuid") or acct.get("organizationUuid")
    if not oauth.get("accessToken") or not email:
        return None  # not signed in with a subscription
    key = f"claude:{org}/{email}"
    row = {"key": key, "harness": "claude", "label": email, "profile": os.path.basename(config.rstrip("/")),
           "plan": oauth.get("subscriptionType")}
    last = state["last"].get(key)
    # Within a minute of the last read (five after a "too many requests", even when forced),
    # the last reading again.
    wait = BACKOFF if last and last.get("limited") else 0 if force else EVERY
    if last and NOW - last.get("asked", 0) < wait:
        return {**row, **last["reading"], "status": last.get("status", "ok")}
    limited = False
    if (oauth.get("expiresAt") or 0) / 1000 <= NOW:
        status = "expired"
        reading = (last or {}).get("reading", {})
    else:
        try:
            req = urllib.request.Request(USAGE_URL, headers={
                "Authorization": f"Bearer {oauth['accessToken']}",
                "anthropic-beta": "oauth-2025-04-20",
                "User-Agent": "herdr-usage",
            })
            with urllib.request.urlopen(req, timeout=6) as res:
                body = json.loads(res.read().decode())
            win = lambda w: ((w or {}).get("utilization"), iso((w or {}).get("resets_at")))
            (p5, r5), (p7, r7) = win(body.get("five_hour")), win(body.get("seven_day"))
            reading = {"t": NOW, "p5": p5, "r5": r5, "p7": p7, "r7": r7, "credit": claude_credit(body)}
            status = "ok"
        except Exception as e:  # network, HTTP, parse: keep the last reading
            status = "error"
            limited = getattr(e, "code", None) == 429
            why = "the usage endpoint says too many requests; tries again in 5 minutes" if limited else str(e)[:120]
            reading = {**(last or {}).get("reading", {}), "error": why}
    state["last"][key] = {"asked": NOW, "reading": reading, "status": status, "limited": limited}
    return {**row, **reading, "status": status}


# ── Codex ───────────────────────────────────────────────────────────────────────

def codex_label(home):
    """The signed-in email, from the id token's claims (read, not verified: only a label)."""
    tokens = (load(os.path.join(home, "auth.json"), {}) or {}).get("tokens") or {}
    try:
        part = tokens["id_token"].split(".")[1]
        claims = json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4)))
        return claims.get("email") or (claims.get("https://api.openai.com/profile") or {}).get("email"), tokens.get("account_id")
    except (KeyError, IndexError, ValueError):
        return None, tokens.get("account_id")


def codex(home):
    """The latest rate limits any Codex session logged: newest logs first, each read from its end."""
    files = sorted(glob.glob(os.path.join(home, "sessions", "*", "*", "*", "rollout-*.jsonl")), key=os.path.getmtime, reverse=True)[:20]
    email, account = codex_label(home)
    for path in files:
        try:
            with open(path, "rb") as f:
                f.seek(0, 2)
                f.seek(max(0, f.tell() - 512 * 1024))
                lines = f.read().decode("utf-8", "replace").splitlines()
        except OSError:
            continue
        for line in reversed(lines):
            if '"rate_limits"' not in line:
                continue
            try:
                ev = json.loads(line)
            except ValueError:
                continue
            rl = (ev.get("payload") or {}).get("rate_limits") or {}
            t = iso(ev.get("timestamp")) or os.path.getmtime(path)
            out = {"t": t, "p5": None, "r5": None, "p7": None, "r7": None}
            for w in (rl.get("primary"), rl.get("secondary")):
                if not w:
                    continue
                k = {300: "5", 10080: "7"}.get(w.get("window_minutes"))
                reset = w.get("resets_at") or (t + w["resets_in_seconds"] if w.get("resets_in_seconds") is not None else None)
                if k and reset:
                    out[f"p{k}"], out[f"r{k}"] = w.get("used_percent"), reset
            if out["p5"] is None and out["p7"] is None:
                continue
            c = rl.get("credits") or {}
            try:
                bal = float(c.get("balance"))
            except (TypeError, ValueError):
                bal = None
            out["credit"] = {"used": None, "limit": None, "balance": bal, "pct": None, "currency": "credits", "digits": 0} \
                if c.get("has_credits") and not c.get("unlimited") and bal is not None else None
            return {"key": f"codex:{account or home}", "harness": "codex", "label": email or "Codex",
                    "plan": rl.get("plan_type"), "status": "ok", **out}
    return None


# ── Forecast ────────────────────────────────────────────────────────────────────

def forecast(history, p, r, span):
    """Where a window is headed at the recent pace: points per second (rate), when it fills
    (hit, only before the reset), the share it reaches by the reset, and how many times the
    pace that just lasts to the reset (ratio). sure: measured over recent readings rather
    than averaged over the whole window."""
    if p is None or r is None:
        return None
    start = r - span
    if p >= 100:
        return {"full": True}
    seen = [(t, q) for t, q, rr in history if q is not None and rr is not None and abs(rr - r) < 600 and t >= start]
    recent = [(t, q) for t, q in seen if t >= NOW - RECENT]
    rate, sure = None, False
    if len(recent) >= 2 and recent[-1][0] - recent[0][0] >= LEAST:
        rate, sure = max(0.0, (recent[-1][1] - recent[0][1]) / (recent[-1][0] - recent[0][0])), True
    elif NOW - start >= SETTLE * span:
        rate = p / (NOW - start)
    if rate is None:
        return {}
    left = max(1.0, r - NOW)
    out = {"rate": rate, "sure": sure, "reach": min(300.0, p + rate * left), "ratio": rate / ((100 - p) / left)}
    if rate > 0 and NOW + (100 - p) / rate < r:
        out["hit"] = NOW + (100 - p) / rate
    return out


def main():
    state_path, roots = sys.argv[1], json.loads(sys.argv[2])
    force = "--force" in sys.argv
    state = load(state_path, {}) or {}
    state.setdefault("last", {})
    state.setdefault("history", {})
    rows, seen = [], set()
    for config in roots.get("claude", []):
        row = claude(config, state, force)
        if row and row["key"] not in seen:
            seen.add(row["key"]); rows.append(row)
    for home in roots.get("codex", []):
        row = codex(home)
        if row and row["key"] not in seen:
            seen.add(row["key"]); rows.append(row)
    for row in rows:
        h = [x for x in state["history"].get(row["key"], []) if NOW - x[0] <= KEEP]
        if row.get("t") and (not h or h[-1][0] < row["t"]):
            h.append([row["t"], row.get("p5"), row.get("r5"), row.get("p7"), row.get("r7")])
        state["history"][row["key"]] = h
        row["forecast"] = {
            "5h": forecast([(x[0], x[1], x[2]) for x in h], row.get("p5"), row.get("r5"), SPAN["5h"]),
            "7d": forecast([(x[0], x[3], x[4]) for x in h], row.get("p7"), row.get("r7"), SPAN["7d"]),
        }
    os.makedirs(os.path.dirname(state_path), exist_ok=True)
    tmp = state_path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(state, f)
    os.replace(tmp, state_path)
    json.dump({"t": NOW, "accounts": rows}, sys.stdout)


if __name__ == "__main__":
    main()
