// Usage: each signed-in account's 5-hour and weekly windows and its credits, at the bottom
// of the sidebar, with where each window is headed at the recent pace.
//
// It assumes a plain setup: Claude Code (in ~/.claude, or a config dir set with
// CLAUDE_CONFIG_DIR) and Codex (~/.codex or CODEX_HOME). usage.py reads them: Codex's limits
// from its own session logs; Claude's from the usage endpoint with the profile's own sign-in,
// at most once a minute per account. It runs when the block opens, when an agent's state
// changes (work just done may have moved the numbers), and on the refresh button; never on
// a timer.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, theme, home, appHome, agents, run, shared, settings, readTextFile } from "herdr";

// Display names, from names.json in the app's folder: an account's email or a profile's
// folder shown as something else (for screen sharing, screenshots), e.g.
// { "accounts": { "me@example.com": "Work" }, "profiles": { "work-profile": "Work" } }.
// Read when the mod starts and every 30 s (a local file); missing or invalid: none.
let NAMES = { accounts: {}, profiles: {} };
function readNames(cx) {
  cx.spawn(async (cx) => {
    let next = { accounts: {}, profiles: {} };
    try {
      const d = JSON.parse((await readTextFile(`${appHome()}/names.json`)) || "{}");
      next = { accounts: d.accounts ?? {}, profiles: d.profiles ?? {} };
    } catch {}
    if (JSON.stringify(next) !== JSON.stringify(NAMES)) { NAMES = next; cx.notify(); }
  });
}
const accountName = (v) => (v && NAMES.accounts[v]) || v;
const profileName = (v) => (v && NAMES.profiles[v]) || v;


// The heading (32) and the list's bottom padding (6); and the least it shrinks to: the
// heading and about one account.
const CHROME = 38;
const LEAST = 76;

function alpha(c, a) {
  if (typeof c !== "string" || c[0] !== "#") return c;
  let h = c.slice(1);
  if (h.length === 3 || h.length === 4) h = h.split("").map((x) => x + x).join("");
  const hex = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  if (h.length === 6) return `#${h}${hex(a * 255)}`;
  if (h.length === 8) return `#${h.slice(0, 6)}${hex(parseInt(h.slice(6), 16) * a)}`;
  return c;
}
const two = (n) => String(n).padStart(2, "0");
// "15:30" today, "Fri 15:00" within the coming week (a weekly window never reaches
// further), "11/29 15:00" otherwise.
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
function clock(t) {
  const d = new Date(t * 1000);
  const hm = `${two(d.getHours())}:${two(d.getMinutes())}`;
  if (d.toDateString() === new Date().toDateString()) return hm;
  const ahead = t - Date.now() / 1000;
  return ahead > 0 && ahead < 6.5 * 86400 ? `${DAYS[d.getDay()]} ${hm}` : `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}
// "2h10m", "3d4h": how long until t.
function left(t) {
  const s = Math.max(0, t - Date.now() / 1000);
  if (s < 3600) return `${Math.ceil(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h${two(Math.floor((s % 3600) / 60))}m`;
  return `${Math.floor(s / 86400)}d${Math.floor((s % 86400) / 3600)}h`;
}
function ago(t) {
  const s = Math.max(0, Date.now() / 1000 - t);
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}
// Credits as usage.py reads them: Claude's extra usage in money (used of a monthly limit),
// Codex's as a balance of credits.
// "7810.5" -> "7,810.50" with 2 places: commas by hand, since the script engine's
// toLocaleString doesn't group.
function grouped(v, places) {
  const [whole, frac] = Math.abs(v).toFixed(places).split(".");
  return `${v < 0 ? "-" : ""}${whole.replace(/\B(?=(\d{3})+$)/g, ",")}${frac ? `.${frac}` : ""}`;
}
function credit(c) {
  if (!c) return null;
  const sign = { USD: "$", JPY: "¥", EUR: "€", GBP: "£" }[c.currency] ?? "";
  const n = (v) => (v == null ? "" : c.currency === "credits" ? grouped(v, 0) : `${sign}${grouped(v, c.digits > 0 ? 2 : 0)}`);
  if (c.currency === "credits") return { text: `${n(c.balance)} cr`, tip: `${n(c.balance)} credits left` };
  if (c.limit != null) return { text: `${n(c.used ?? 0)} / ${n(c.limit)}`, tip: `Extra usage: ${n(c.used ?? 0)} of ${n(c.limit)} this month`, pct: c.pct };
  if (c.used != null) return { text: n(c.used), tip: `Extra usage: ${n(c.used)} this month` };
  if (c.balance != null) return { text: n(c.balance), tip: `Credit balance: ${n(c.balance)}` };
  return null;
}

const SPAN = { "5h": 5 * 3600, "7d": 7 * 86400 };
// An agent's state change asks for a read; changes this close together ask once.
const SETTLE = 5000;

export default class AdaUsage extends View {
  init(_props, cx) {
    readNames(cx);
    cx.timer.every(30000, readNames);
    this.rows = [];
    // Every config dir seen, kept: a profile with no agent open still shows.
    try { this.roots = JSON.parse(localStorage.getItem("roots") ?? "null"); } catch {}
    if (!this.roots?.claude || !this.roots?.codex) this.roots = { claude: [`${home()}/.claude`], codex: [`${home()}/.codex`] };
    this.load(cx, false);
    // In memory only: notice agents changing state (and new profiles starting).
    cx.timer.every(1000, (cx) => {
      const sig = agents().map((a) => `${a.address}:${a.status}`).join(",");
      if (sig === this.sig) return;
      const first = this.sig === undefined;
      this.sig = sig;
      if (first) return;
      this.due = Date.now() + SETTLE;
    });
    cx.timer.every(1000, (cx) => { if (this.due && Date.now() >= this.due) { this.due = null; this.load(cx, false); } });
    // Only "in 2h10m", "3m ago" and the needles move between readings.
    cx.timer.every(30000, (cx) => cx.notify());
  }

  // Config dirs the running agents were started with (CLAUDE_CONFIG_DIR, CODEX_HOME), added
  // to the ones seen before.
  async discover() {
    const r = await exec("ps", ["-wwEo", "command"]).catch(() => null);
    const add = (k, dir) => { dir = dir.replace(/\/+$/, ""); if (!this.roots[k].includes(dir)) this.roots[k].push(dir); };
    for (const m of (r?.stdout ?? "").matchAll(/\bCLAUDE_CONFIG_DIR=(\S+)/g)) add("claude", m[1]);
    for (const m of (r?.stdout ?? "").matchAll(/\bCODEX_HOME=(\S+)/g)) add("codex", m[1]);
    try { localStorage.setItem("roots", JSON.stringify(this.roots)); } catch {}
  }

  // One read at a time; a request during one asks for one more (forced if any was).
  load(cx, force) {
    if (this.loading) { this.again = true; this.againForce ||= force; return; }
    this.loading = true;
    cx.spawn(async (cx) => {
      let f = force;
      do {
        this.again = false;
        await this.discover();
        const r = await exec("python3", [`${appHome()}/mods/ada-usage/usage.py`, `${appHome()}/data/ada-usage/state.json`, JSON.stringify(this.roots), ...(f ? ["--force"] : [])], { timeout: 60000 })
          .catch((e) => ({ code: 1, stdout: "", stderr: String(e) }));
        try {
          const d = JSON.parse(r.stdout);
          this.rows = d.accounts.sort((a, b) => (a.harness === "codex") - (b.harness === "codex") || a.label.localeCompare(b.label));
          this.read = d.t; this.error = null;
        } catch {
          this.error = (r.stderr || "Couldn't read the usage").trim().split("\n").pop();
        }
        cx.notify();
        f = this.againForce; this.againForce = false;
      } while (this.again);
      this.loading = false;
      cx.notify();
    });
  }

  tone(t, p) {
    if (p == null) return t.dim;
    return p >= 90 ? (t.ansi1 ?? t.blocked) : p >= 70 ? (t.ansi3 ?? t.blocked) : (t.ansi2 ?? t.accent);
  }

  // One window as a race between use and time, small: the solid fill is the share used;
  // the faint fill ahead of it is where this pace lands by the reset (red when it runs out
  // first); the needle is how far through the window now is. Fill past the needle means
  // using faster than the window lasts. A window not running shows an empty track.
  meter(t, label, p, f) {
    const red = t.ansi1 ?? t.blocked;
    const known = p != null;
    const c = this.tone(t, p);
    const runsOut = f?.hit != null;
    const ghost = runsOut ? red : this.tone(t, f?.reach);
    const pct = (x) => `${(Math.max(0, Math.min(100, x))).toFixed(2)}%`;
    return h_flex().flex_1().min_w(0).h(12).gap(5).items_center()
      .child(div().flex_none().text_size(9).text_color(t.dim).child(label))
      .child(div().relative().flex_1().min_w(20).h(12)
        .child(div().absolute().left(0).right(0).top(4).h(4).rounded(2).bg(alpha(t.foreground, 0.07)))
        .when(known && (f?.reach != null || runsOut), (el) => el.child(div().absolute().left(0).top(4).h(4).rounded(2)
          .bg(alpha(ghost, f?.sure === false && runsOut ? 0.12 : 0.2)).w(pct(runsOut ? 100 : f.reach))))
        .when(known, (el) => el.child(div().absolute().left(0).top(4).h(4).rounded(2).bg(c).w(pct(Math.max(4, p)))))
        // Now: a full-color needle taller than the track, set off from the fill by a gap in
        // the sidebar's color so it reads on any fill, in light and dark themes alike.
        .when(f?.e != null, (el) => el.child(div().absolute().top(0).w(0).h(12).left(pct(f.e * 100))
          .child(div().absolute().left(-2).top(0).w(4).h(12).rounded(2).bg(t.chrome))
          .child(div().absolute().left(-0.75).top(0.5).w(1.5).h(11).rounded(1).bg(t.foreground)))))
      .child(div().flex_none().w(26).text_right().text_size(10).font_medium()
        .text_color(!known ? t.dim : p >= 70 ? c : t.muted).child(known ? `${Math.round(p)}%` : "–"));
  }

  // The two windows side by side, 5h then 7d, so they line up down the list.
  meters(t, a, b) {
    return h_flex().pl(18).gap(12).child(this.meter(t, "5h", ...a)).child(this.meter(t, "7d", ...b));
  }

  note(t, text, color) {
    return div().flex_none().whitespace_nowrap().text_size(10).text_color(color).child(text);
  }

  // A window as the meter draws it: e how far through it now is (0..1); from the forecast,
  // where it fills up before the reset (hit, 0..1, with the time) or the share it reaches.
  window(p, r, span, fc) {
    if (p == null || r == null) return null;
    const now = Date.now() / 1000, start = r - span;
    const e = Math.max(0, Math.min(1, (now - start) / span));
    if (p >= 100) return { e, full: true };
    if (!fc) return { e };
    return { e, hit: fc.hit ? (fc.hit - start) / span : null, at: fc.hit ?? null, sure: Boolean(fc.sure), reach: fc.hit ? null : fc.reach ?? null };
  }

  row(t, u) {
    const red = t.ansi1 ?? t.blocked;
    const cr = credit(u.credit);
    const fc = u.forecast ?? {};
    const f5 = this.window(u.p5, u.r5, SPAN["5h"], fc["5h"]), f7 = this.window(u.p7, u.r7, SPAN["7d"], fc["7d"]);
    const pace = (k, p, r, f, c) => p == null ? `${k}: no window running`
      : `${k}: ${Math.round(p)}% · resets ${clock(r)} (in ${left(r)})`
        + (f?.at ? ` · at this pace it runs out ${clock(f.at)} (in ${left(f.at)})${f.sure ? "" : ", a rough guess"}`
          : f?.reach != null ? ` · at this pace ~${Math.round(f.reach)}% by the reset` : "")
        + (c?.ratio != null ? ` · ${c.ratio.toFixed(1)}× the pace that lasts` : "");
    const status = { expired: "Sign-in expired: shows the last reading until Claude Code renews it", error: `Couldn't read: ${u.error ?? "unknown error"}` }[u.status];
    const tip = [
      `${accountName(u.label)}${u.profile && u.harness === "claude" ? ` (${profileName(u.profile)})` : ""}${u.plan ? ` · ${u.plan}` : ""}`,
      pace("5h", u.p5, u.r5, f5, fc["5h"]), pace("7d", u.p7, u.r7, f7, fc["7d"]),
      cr ? cr.tip : null,
      u.t ? `Read ${ago(u.t)}` : null,
      status,
    ].filter(Boolean).join("\n");
    const back = [[u.p5, u.r5], [u.p7, u.r7]].filter(([p]) => p >= 100).map(([, r]) => r).sort((a, b) => b - a)[0];
    const out = [f5, f7].filter((f) => f?.at).sort((a, b) => a.at - b.at)[0];
    const icon = u.harness === "codex" ? image("icons/codex.svg").w(12).h(12).flex_none() : svg("icons/claude.svg").size(12).flex_none().text_color("#d97757");
    return v_flex().id(`usage-${u.key}`).flex_none().px(8).py(4).gap(2).rounded(6).hover((s) => s.bg(t.hover)).tooltip(tip)
      .child(h_flex().h(16).gap(6).items_center()
        .child(icon)
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(back ? t.muted : t.foreground).child(accountName(u.label)))
        .when(Boolean(status), (el) => el.child(div().flex_none().size(6).rounded(3).bg(u.status === "error" ? red : t.ansi3 ?? t.dim)))
        .when(Boolean(back), (el) => el.child(this.note(t, `back ${clock(back)}`, red)))
        .when(!back && Boolean(out), (el) => el.child(this.note(t, `out ${out.sure ? "" : "~"}${clock(out.at)}`, out.sure ? red : alpha(red, 0.7))))
        .when(Boolean(cr), (el) => el.child(div().flex_none().text_size(10).text_color(cr.pct >= 90 ? red : t.muted).child(cr.text))))
      .child(this.meters(t, [u.p5, f5], [u.p7, f7]));
  }

  // As tall as its accounts need, unless the Spaces list above would then have to
  // scroll: Spaces comes first, and this list scrolls in what is left (at least LEAST).
  // Spaces shares how tall it would be unscrolled ("ada.spacesNeed") and its block's
  // height ("ada.spacesBlock"); the two blocks share the column, so their sum is what
  // there is.
  fit() {
    const need = shared("ada.spacesNeed"), block = shared("ada.spacesBlock");
    if (this.own == null || this.content == null || need == null || block == null) return;
    const want = CHROME + this.content;
    const room = block + this.own - need;
    const px = Math.round(Math.max(Math.min(LEAST, want), Math.min(want, room)));
    if (Math.abs(px - this.own) <= 1 || px === this.asked) return;
    this.asked = px;
    run("layout.resize", { id: "usage", px });
  }

  render() {
    const t = theme();
    const zoom = Number(settings().zoom) || 1;
    this.fit();
    return v_flex().id("ada-usage").size_full().min_h(0).bg(t.chrome).text_color(t.foreground)
      .on_size_change((size) => { this.own = size.height / zoom; this.asked = null; this.fit(); })
      // The same heading as the Agents list above it.
      .child(h_flex().h(32).pt(8).pb(2).flex_none().px(16).gap(6).items_center().text_size(11).text_color(t.dim)
        .child(div().text_size(11.5).font_medium().child("Usage"))
        .child(div().flex_1())
        .when(Boolean(this.read), (el) => el.child(div().text_size(10).text_color(this.error ? (t.ansi1 ?? t.blocked) : t.dim)
          .tooltip(this.error ?? "When the usage was last read (on opening, when an agent changes state, or on refresh)")
          .child(ago(this.read))))
        // Read now (Claude accounts at most once every few seconds; a rate-limited one waits).
        .child(div().id("usage-refresh").size(20).flex().items_center().justify_center().rounded(5).cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("Read the usage now")
          .on_click((_e, cx) => this.load(cx, true))
          .child(svg("mods/ada-github/refresh.svg").size(11).when(Boolean(this.loading), (el) => el.spin(900)))))
      .child(v_flex().id("usage-rows").flex_1().min_h(0).overflow_y_scroll().px(8).pb(6)
        .child(v_flex().id("usage-content").flex_none()
          .on_size_change((size) => { this.content = size.height / zoom; this.fit(); })
          .children(this.rows.map((u) => this.row(t, u)))
          .when(!this.rows.length, (el) => el.child(div().px(8).py(6).text_size(11).text_color(t.dim)
            .child(this.error ?? (this.loading ? "Reading usage…" : "No signed-in Claude Code or Codex account found"))))));
  }
}
