// Agent timeline: every agent session of the last hours, whatever harness ran it and
// whichever profile (config folder) it ran under, as a tree of sessions and their
// subagents with what each is, what it used, and when it was busy.
//
// Two layers. The live layer is Herdr's: which panes run an agent and its status, for
// any harness Herdr knows. The detail layer is read from the harnesses' transcripts by
// scan.py (one reader per harness: Claude Code and Codex now); a harness without a
// reader still shows through the live layer. Transcripts are read when their folders
// change (a folder watch, no timer), and each only from where the last read stopped.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { agents, panes, spaces, focused, exec, run, theme, layout, props, home, appHome, watchFolder, readTextFile } from "herdr";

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


// The panels this one shares its place with (a layout stack), by their mod, as the switch names them.
const SWITCH = { "ada-timeline": "Agents", "ada-issue-flow": "Issues" };
const tabName = (c) => (c.content?.props?.mode === "project" ? "Project" : SWITCH[c.content?.mod] ?? c.id);
function find(node, id) {
  if (!node || typeof node !== "object") return null;
  if (node.id === id) return node;
  for (const c of node.children ?? []) { const hit = find(c, id); if (hit) return hit; }
  return null;
}

const RANGES = [["1h", 3600], ["5h", 5 * 3600], ["1d", 86400], ["7d", 7 * 86400]];
const ROW = 28;
// A subagent that ended longer ago than this folds into one "n ended" line under its
// session: long enough to see what it came back with, short enough that a busy session's
// list stays about what is running.
const KEEP_ENDED = 10 * 60;
const GAP = 14;           // between columns

// About how wide text is drawn: wide (CJK) characters a full em, others a little over half.
function textWidth(v, size, bold = false) {
  let w = 0;
  for (const ch of String(v ?? "")) w += /[\u1100-\uffff]/.test(ch) ? size : ch === " " ? size * 0.3 : /[A-Z0-9%]/.test(ch) ? size * 0.64 : size * 0.56;
  return Math.ceil(w * (bold ? 1.05 : 1));
}

function alpha(c, a) {
  if (typeof c !== "string" || c[0] !== "#") return c;
  let h = c.slice(1);
  if (h.length === 3 || h.length === 4) h = h.split("").map((x) => x + x).join("");
  const hex = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  if (h.length === 6) return `#${h}${hex(a * 255)}`;
  if (h.length === 8) return `#${h.slice(0, 6)}${hex(parseInt(h.slice(6), 16) * a)}`;
  return c;
}

// An input's placeholder, drawn here rather than by the input (whose placeholder takes the
// theme's muted text, too loud for a hint): fainter, and gone once anything is typed.
// It only paints, so clicks still reach the input under it. Once something is typed, an ×
// at the right end empties the field (and keeps the keyboard there).
function hint(state, text, size, t, id) {
  return (el) => el
    .when(!state.value(), (e) => e.child(div().absolute().top(0).bottom(0).left(8).right(8)
      .flex().items_center().text_size(size).text_color(alpha(t.dim, 0.6)).whitespace_nowrap().overflow_hidden().child(text)))
    .when(Boolean(state.value()), (e) => e.child(div().id(`${id}-clear`).flex_none().ml(4).size(16).rounded(4).flex().items_center().justify_center()
      .cursor_pointer().text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { state.set_value(""); state.focus(); cx.notify(); })
      .child(svg("mods/pane/close.svg").size(10))));
}
function ago(sec) {
  const s = Math.max(0, Date.now() / 1000 - sec);
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}
function count(n) {
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return String(n);
}
// Tokens a session spent anew: input, output and cache writes. Cache reads repeat the
// same context every turn and would drown the rest.
const spent = (tk) => (tk ? tk.in + tk.out + tk.cache_write : 0);
// "claude-shunt-acme-opus[1m]", "claude-opus-5-5" -> "opus[1m]", "opus-5-5"; others as they are.
function modelName(m) {
  if (!m) return "";
  const x = /(opus|sonnet|haiku|fable)(-[\d-]*\d)?(\[1m\])?/.exec(m);
  return x ? x[0] : m;
}
// A program's icon, as the sidebar draws it: tinted when it's a mask, in colour when not.
const agentIcon = (p, size, color) => !p?.icon ? null : p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
// A title without the marks agents put before it (a spinner, a status glyph).
const plain = (v) => String(v ?? "").replace(/^[^\p{L}\p{N}]+/u, "").trim();
// The harness a live agent's program is, as the transcripts name it.
function harnessOf(program) {
  const p = String(program?.name ?? program ?? "").toLowerCase();
  if (p.includes("claude")) return "claude";
  if (p.includes("codex")) return "codex";
  return p || null;
}

export default class AgentTimeline extends View {
  init(_props, cx) {
    const p = props();
    this.slot = { stack: p?.stack ?? null, id: p?.id ?? null }; // the stack this copy is a child of, for the switch
    readNames(cx);
    cx.timer.every(30000, readNames);
    // The time axis's span, remembered like the scope.
    this.range = 86400;
    try { const r = Number(localStorage.getItem("range")); if (RANGES.some(([, sec]) => sec === r)) this.range = r; } catch {}
    this.sessions = [];
    this.open = new Set();     // sessions whose subagents are shown
    this.shut = new Set();     // live sessions folded by hand
    this.unfolded = new Set(); // sessions whose long-ended subagents are shown anyway
    // "running": the agents open in this tab's panes; "all": also past sessions in their folders.
    try { this.scope = localStorage.getItem("scope") === "all" ? "all" : "running"; } catch { this.scope = "running"; }
    this.search = InputState.new();
    this.search.on("change", (_e, cx) => cx.notify()); // the search is read from the input at each render
    this.roots = new Map();    // dir -> { harness, dir, profile }
    this.watching = new Set();
    this.discover(cx);
    // In memory only: notice agents starting or stopping (to find new profiles) and keep
    // "2m ago" and the time axis current.
    cx.timer.every(1000, (cx) => {
      const sig = agents().map((a) => `${a.address}:${a.status}`).join(",");
      if (sig !== this.sig) {
        const started = agents().length !== (this.lastCount ?? -1);
        this.sig = sig; this.lastCount = agents().length;
        if (started) this.discover(cx);
        cx.notify();
      }
    });
    cx.timer.every(30000, (cx) => cx.notify());
  }

  // Where transcripts live: Claude Code's default config folder and every one a running
  // process was started with (CLAUDE_CONFIG_DIR, one per profile), and Codex's.
  discover(cx) {
    cx.spawn(async (cx) => {
      const h = home();
      const add = (harness, dir, profile) => { if (!this.roots.has(dir)) this.roots.set(dir, { harness, dir, profile }); };
      add("claude", `${h}/.claude/projects`, "default");
      add("codex", `${h}/.codex/sessions`, "codex");
      const r = await exec("ps", ["-wwEo", "command"]).catch(() => null);
      for (const m of (r?.stdout ?? "").matchAll(/\bCLAUDE_CONFIG_DIR=(\S+)/g)) {
        const dir = m[1].replace(/\/+$/, "");
        add("claude", `${dir}/projects`, dir === `${h}/.claude` ? "default" : dir.split("/").pop());
      }
      for (const m of (r?.stdout ?? "").matchAll(/\bCODEX_HOME=(\S+)/g)) add("codex", `${m[1].replace(/\/+$/, "")}/sessions`, "codex");
      for (const root of this.roots.values()) this.watch(root.dir, cx);
      this.scan(cx);
    });
  }

  watch(dir, cx) {
    if (this.watching.has(dir)) return;
    this.watching.add(dir);
    cx.spawn(async (cx) => {
      for (;;) {
        const got = await watchFolder(dir);
        if (!got.length) { await cx.sleep(5000); continue; } // released or missing: look again later
        if (got.some((p) => p.endsWith(".jsonl") || p.endsWith(".meta.json") || p === dir)) this.scan(cx);
      }
    });
  }

  // One read at a time; a change during a read asks for one more after it.
  scan(cx) {
    if (this.scanning) { this.again = true; return; }
    this.scanning = true;
    cx.spawn(async (cx) => {
      do {
        this.again = false;
        const since = Math.floor(Date.now() / 1000) - this.range;
        const r = await exec("python3", [`${appHome()}/mods/ada-timeline/scan.py`, `${appHome()}/data/agent-timeline/cache.json`, String(since),
          JSON.stringify([...this.roots.values()])], { timeout: 600000 }).catch((e) => ({ code: 1, stderr: String(e) }));
        try {
          const d = JSON.parse(r.stdout);
          this.sessions = d.sessions; this.error = null; this.read = true;
        } catch {
          this.error = (r.stderr || "Couldn't read the transcripts").trim().split("\n").pop();
        }
        cx.notify();
        await cx.sleep(2000); // a busy agent writes many times a second: read at most every 2s
      } while (this.again);
      this.scanning = false;
    });
  }

  // Sessions as rows: each with its live pane when one runs it, its subagents under it.
  // The agents running in the shown tab's panes, in pane order, each with its session
  // (and that session's subagents) when its transcript is found.
  rows() {
    const since = Date.now() / 1000 - this.range;
    const byParent = new Map();
    for (const s of this.sessions) if (s.parent && (s.last ?? 0) >= since) { if (!byParent.has(s.parent)) byParent.set(s.parent, []); byParent.get(s.parent).push(s); }
    const candidates = this.sessions.filter((s) => !s.parent).sort((a, b) => (b.last ?? 0) - (a.last ?? 0));
    // Each agent pane takes the latest unclaimed session of its harness in its folder.
    // Every tab's agents claim (so two tabs in one folder don't take the same session);
    // only this tab's are shown.
    const cwd = new Map(panes().map((p) => [p.pane, p.cwd]));
    const claimed = new Set(), tab = focused()?.tab, tops = [];
    for (const a of agents()) {
      const harness = harnessOf(a.program), dir = cwd.get(a.pane);
      // The session whose title the pane shows (agents set the terminal title to it), else
      // the latest one started in the pane's folder.
      const title = plain(a.title), mine = candidates.filter((x) => !claimed.has(x) && x.harness === harness);
      const found = (title && mine.find((x) => x.title && (plain(x.title) === title || title.startsWith(plain(x.title)))))
        ?? mine.find((x) => (x.cwd0 ?? x.cwd) === dir) ?? mine.find((x) => x.cwd === dir);
      if (found) claimed.add(found);
      if (a.tab !== tab) continue;
      tops.push(found ? Object.assign(found, { agent: a })
        : { id: `live-${a.address}`, harness, title: a.title, cwd: dir, last: null, minutes: [], tokens: null, liveOnly: true, agent: a });
    }
    // Then the sessions that ran in this tab's folders (a pane's folder, or one inside it;
    // the home folder only itself), latest first: what was done here, agent open or not.
    const h = home(), folders = panes().filter((p) => p.tab === tab && p.cwd).map((p) => p.cwd);
    const here = (x) => { const d = x.cwd0 ?? x.cwd; return Boolean(d) && folders.some((f) => d === f || (f !== h && d.startsWith(`${f}/`))); };
    // Only with the "All" filter; "Running" keeps to the agents open in panes.
    if (this.scope === "all") for (const x of candidates) if (!claimed.has(x) && (x.last ?? 0) >= since && here(x)) tops.push(Object.assign(x, { agent: null }));
    const q = this.search.value().trim().toLowerCase();
    const hit = (s) => !q || [s.title, s.prompt, s.description, s.now, s.branch, s.kind, s.profile, profileName(s.profile)].some((v) => v && String(v).toLowerCase().includes(q));
    const out = [];
    const now = Date.now() / 1000;
    for (const s of tops) {
      // "Running" keeps to the subagents still at work; "All" lists every one in the range.
      const kids = (byParent.get(s.id) ?? []).filter((k) => this.scope === "all" || this.status(k, s) !== "ended").sort((a, b) => (a.first ?? 0) - (b.first ?? 0));
      if (!hit(s) && !kids.some(hit)) continue;
      const shown = this.isOpen(s) || (q && kids.some(hit));
      out.push({ s, lines: [], kids: kids.length, open: shown });
      if (!shown) continue;
      // Running and lately ended subagents as rows; the ones ended earlier behind one line.
      const old = q || this.unfolded.has(s.id) ? [] : kids.filter((k) => this.status(k, s) === "ended" && now - (k.last ?? 0) > KEEP_ENDED);
      const list = [...kids.filter((k) => !old.includes(k)).map((k) => ({ s: k, parent: s })), ...(old.length ? [{ s: null, parent: s, summary: old, key: s.id, noun: "subagent" }] : [])];
      list.forEach((r, i) => out.push({ ...r, lines: [i === list.length - 1 ? "└" : "├"] }));
    }
    return out;
  }
  isOpen(s) { return this.open.has(s.id) || (Boolean(s.agent) && !this.shut.has(s.id)); }

  status(s, parent) {
    if (s.agent) return { working: "active", blocked: "input", done: "done", idle: "idle" }[s.agent.status] ?? "idle";
    if (parent) return parent.agent && s.finished === false && s.turn !== "done" ? "active" : "ended";
    return "ended";
  }

  // --- look ---

  rails(t, lines) {
    return lines.map((l) => div().relative().w(16).h(ROW).flex_none()
      .when(l === "├", (el) => el.child(div().absolute().left(6).top(0).w(1.5).h(ROW).bg(t.input)))
      .when(l === "├" || l === "└", (el) => el.child(div().absolute().left(6).top(-6).w(8).h(6 + ROW / 2).border_l(1.5).border_b(1.5).border_color(t.input).rounded_bl(5))));
  }
  pill(t, text, c) {
    return div().flex_none().h(18).px(7).rounded(9).flex().items_center().text_size(10.5).font_medium().bg(alpha(c, 0.16)).text_color(c).child(text);
  }
  tag(t, icon, text) {
    return h_flex().min_w(0).max_w_full().h(18).px(6).gap(4).rounded(5).items_center().border_1().border_color(t.border).text_size(10.5).text_color(t.muted)
      .child(svg(icon).size(10).flex_none()).child(div().min_w(0).truncate().child(text));
  }
  statusColor(t, st) {
    return { active: t.working ?? t.ansi2, input: t.blocked, done: t.done ?? t.ansi4, idle: t.idle ?? t.dim, ended: t.dim }[st];
  }

  // Busy stretches across the range, placed by percent so the column takes whatever
  // width is left: the minutes it worked, merged when the gap between is under 0.3%.
  activity(t, s, st) {
    const now = Date.now() / 1000, from = now - this.range, pct = (x) => ((x - from) / this.range) * 100;
    const bars = [];
    for (const m of s.minutes ?? []) {
      const a = Math.max(0, pct(m * 60)), b = Math.min(100, Math.max(a + 0.25, pct(m * 60 + 60)));
      if (b <= 0 || a >= 100) continue;
      const last = bars.at(-1);
      if (last && a - last[1] <= 0.3) last[1] = b; else bars.push([a, b]);
    }
    const c = st === "ended" ? alpha(this.statusColor(t, "active"), 0.55) : this.statusColor(t, st);
    return div().relative().flex_1().min_w(160).h(ROW)
      .child(div().absolute().left(0).right(0).top(ROW / 2).h(1).bg(alpha(t.border, 0.5)))
      .children(bars.map(([a, b]) => div().absolute().top(ROW / 2 - 4).h(8).rounded(2).bg(c).left(`${a.toFixed(3)}%`).w(`${(b - a).toFixed(3)}%`)))
      .when(st === "active" || st === "input", (el) => el.child(div().absolute().top(ROW / 2 - 5).size(10).rounded(5).border(2).border_color(c).right(0)));
  }

  axis(t) {
    const now = Date.now() / 1000, from = now - this.range;
    const step = this.range <= 3600 ? 900 : this.range <= 5 * 3600 ? 3600 : this.range <= 86400 ? 4 * 3600 : 86400;
    const ticks = [];
    // Labels too near either end (they would spill out of the column) are left out.
    for (let x = Math.ceil(from / step) * step; x <= now; x += step) { const p = ((x - from) / this.range) * 100; if (p >= 5 && p <= 95) ticks.push([x, p]); }
    const label = (x) => {
      const d = new Date(x * 1000);
      return step >= 86400 ? `${d.getMonth() + 1}/${d.getDate()}` : `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    };
    return div().relative().flex_1().min_w(160).h(20)
      .children(ticks.map(([x, p]) => div().absolute().top(4).left(`${p.toFixed(3)}%`).w(0)
        .child(div().absolute().left(-20).w(40).text_center().whitespace_nowrap().text_size(10).text_color(t.dim).child(label(x)))));
  }

  // What a row shows, worked out once for both its cells and the column widths.
  cells(r) {
    const s = r.s, st = this.status(s, r.parent);
    return {
      st, tk: spent(s.tokens),
      name: r.parent ? (s.description || s.prompt || s.id) : (s.title || s.prompt || s.id),
      sub: r.parent ? s.kind : s.liveOnly ? s.harness : null,
      more: r.kids > 0 && !r.open ? `${r.kids} subagents` : null,
      now: s.agent?.status === "blocked" ? "waiting for you" : st === "active" ? (s.now || (s.turn === "reply" ? "replying" : "working")) : st === "ended" ? "" : s.now && s.turn !== "done" ? s.now : "",
      profile: profileName(s.profile) ?? "", model: modelName(s.model), effort: s.effort ?? "",
      updated: s.last ? ago(s.last) : "",
    };
  }

  // Every column as wide as its widest cell (and its heading), within bounds; the
  // activity column takes the rest.
  columns(rows) {
    const cs = rows.map((r) => [r, this.cells(r)]);
    // The estimate runs a little short on some fonts: a few px of slack keeps words whole.
    const widest = (head, f, min = 0, max = 1e9) => Math.round(Math.min(max, Math.max(min, textWidth(head, 10.5), ...cs.map(([r, c]) => f(r, c))) + 6));
    return {
      session: widest("Session / Subagent", (r, c) => 16 * r.lines.length + 16 + 20 + textWidth(c.name, 11.5, !r.parent) + (c.sub ? 8 + textWidth(c.sub, 10.5) : 0) + (c.more ? 8 + textWidth(c.more, 10.5) : 0), 160, 440),
      status: widest("Status", (_r, c) => textWidth(c.st, 10.5) + 18),
      profile: widest("Profile", (_r, c) => textWidth(c.profile, 11.5), 0, 140),
      model: widest("Model", (_r, c) => textWidth(c.model, 11.5), 0, 160),
      effort: widest("Effort", (_r, c) => textWidth(c.effort, 11.5), 0, 80),
      tokens: widest("Tokens", (_r, c) => textWidth(c.tk ? count(c.tk) : "", 11)),
      branch: widest("Branch", (r) => (r.s.branch ? textWidth(r.s.branch, 10.5) + 28 : 0), 0, 220),
      now: widest("Now", (_r, c) => textWidth(c.now, 11.5), 0, 300),
      updated: widest("Updated", (_r, c) => textWidth(c.updated, 11.5)),
    };
  }

  // "4 ended subagents" / "3 ended sessions": the folded ones, a click shows them.
  summaryRow(t, r) {
    const n = r.summary.length;
    return h_flex().id(`ended-${r.key}`).h(ROW - 4).flex_none().pl(8).pr(10).items_center().rounded(6).cursor_pointer().text_size(11).text_color(t.dim)
      .hover((x) => x.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => { this.unfolded.add(r.key); cx.notify(); })
      .children(this.rails(t, r.lines))
      .child(div().w(16).flex_none().flex().justify_center().child(svg("mods/workspace-chrome/chevron-right.svg").size(10)))
      .child(`${n} ended ${r.noun}${n === 1 ? "" : "s"}`);
  }

  row(t, r, w) {
    if (r.summary) return this.summaryRow(t, r);
    const s = r.s, c0 = this.cells(r), st = c0.st, c = this.statusColor(t, st), tk = c0.tk;
    return h_flex().id(`row-${s.id}`).h(ROW).flex_none().pl(8).pr(10).gap(GAP).items_center().rounded(6).text_size(11.5)
      .when(Boolean(s.agent), (el) => el.cursor_pointer())
      .hover((x) => x.bg(t.hover))
      .on_click((_e, cx) => {
        if (s.agent) run("pane.focus", { pane: s.agent.pane });
        else if (r.kids) { this.open.has(s.id) ? this.open.delete(s.id) : this.open.add(s.id); cx.notify(); }
      })
      // Session (and the tree)
      .child(h_flex().w(w.session).flex_none().min_w(0).h_full().items_center()
        .children(this.rails(t, r.lines))
        .child(div().id(`fold-${s.id}`).w(16).h(ROW).flex_none().flex().items_center().justify_center().text_color(t.dim)
          .when(r.kids > 0, (el) => el.cursor_pointer().hover((x) => x.text_color(t.foreground)).on_click((_e, cx) => {
            cx.stop_propagation();
            if (this.isOpen(s)) { this.open.delete(s.id); this.shut.add(s.id); } else { this.open.add(s.id); this.shut.delete(s.id); }
            cx.notify();
          }).child(svg(`mods/workspace-chrome/chevron-${r.open ? "down" : "right"}.svg`).size(11))))
        // The agent's icon (a subagent shows its session's, quieter), as in the sidebar.
        .child(div().mr(7).flex_none().child(agentIcon((r.parent ?? s).agent?.program, r.parent ? 12 : 13, r.parent || st === "ended" ? t.muted : t.foreground)
          ?? div().size(7).mx(3).rounded(4).bg(c)))
        .child(div().min_w(0).truncate().text_color(st === "ended" ? t.muted : t.foreground).when(!r.parent, (el) => el.font_medium()).child(c0.name))
        .when(Boolean(c0.sub), (el) => el.child(div().ml(8).flex_none().truncate().text_size(10.5).text_color(t.dim).child(c0.sub)))
        .when(Boolean(c0.more), (el) => el.child(div().ml(8).flex_none().text_size(10.5).text_color(t.dim).child(c0.more))))
      // Status: every pill the column's width, its word centred.
      .child(div().w(w.status).flex_none().child(div().w_full().h(18).rounded(9).flex().items_center().justify_center()
        .text_size(10.5).font_medium().bg(alpha(c, 0.16)).text_color(c).child(st)))
      .child(div().w(w.profile).flex_none().truncate().text_color(t.muted).child(c0.profile))
      .child(div().w(w.model).flex_none().truncate().text_color(t.muted).child(c0.model))
      .child(div().w(w.effort).flex_none().truncate().text_color(t.muted).child(c0.effort))
      // Numbers right-aligned, so digits line up.
      .child(v_flex().w(w.tokens).flex_none().gap(2).items_end()
        .child(div().text_size(11).text_color(t.foreground).child(tk ? count(tk) : ""))
        .when(tk > 0, (el) => el.child(div().w_full().h(2).rounded(1).bg(t.raised).flex().justify_end()
          .child(div().h_full().rounded(1).bg(alpha(c, 0.8)).w(`${Math.max(4, Math.round(100 * Math.min(1, tk / (this.maxTokens || 1))))}%`)))))
      .child(h_flex().w(w.branch).flex_none().min_w(0).items_center().when(Boolean(s.branch), (el) => el.child(this.tag(t, "mods/workspace-chrome/git-branch.svg", s.branch))))
      .child(div().w(w.now).flex_none().truncate().text_color(s.agent?.status === "blocked" ? t.blocked : st === "active" ? t.working ?? t.ansi2 : t.dim).child(c0.now))
      .child(div().w(w.updated).flex_none().text_right().text_color(t.dim).child(c0.updated))
      .child(this.activity(t, s, st));
  }

  // Tokens per 10 minutes across the range, and how they split by model.
  footer(t, rows) {
    const now = Date.now() / 1000, from = now - this.range;
    const buckets = new Map(), models = new Map();
    for (const s of rows.map((r) => r.s)) {
      for (const [b, n] of Object.entries(s.buckets ?? {})) if (+b >= from - 600) buckets.set(+b, (buckets.get(+b) ?? 0) + n);
      for (const [m, n] of Object.entries(s.byModel ?? {})) models.set(modelName(m), (models.get(modelName(m)) ?? 0) + n);
    }
    // Chart width split into equal columns, each summing the buckets in it.
    const W = 360, cols = 72, per = this.range / cols, sums = new Array(cols).fill(0);
    for (const [b, n] of buckets) { const i = Math.floor((b - from) / per); if (i >= 0 && i < cols) sums[i] += n; }
    const max = Math.max(1, ...sums), total = sums.reduce((a, b) => a + b, 0);
    const palette = [t.ansi4, t.ansi5, t.ansi2, t.ansi3, t.ansi6, t.ansi1];
    const ms = [...models.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5), mt = ms.reduce((a, [, n]) => a + n, 0) || 1;
    const live = rows.filter((r) => !r.parent).length, subs = rows.filter((r) => r.parent).length;
    // One line: tokens with their chart, the split by model as one bar with its top three
    // named beside it, and how many agents are shown.
    const label = (text) => div().flex_none().text_size(10.5).text_color(t.dim).child(text);
    return h_flex().h(40).flex_none().px(12).gap(20).items_center().border_t(1).border_color(t.border).text_size(11)
      .child(h_flex().flex_none().gap(8).items_center()
        .child(label("Tokens")).child(div().flex_none().font_semibold().child(count(total)))
        .child(h_flex().w(W / 2).h(22).gap(1).items_end()
          .children(sums.map((n) => div().flex_1().rounded_t(1).bg(n ? alpha(t.accent, 0.75) : alpha(t.border, 0.4)).h(n ? Math.max(2, Math.round((22 * n) / max)) : 1)))))
      .when(ms.length > 0, (el) => el.child(h_flex().min_w(0).gap(8).items_center()
        .child(h_flex().w(120).h(6).flex_none().rounded(3).overflow_hidden().children(ms.map(([, n], i) => div().h_full().bg(palette[i % palette.length]).w(Math.round((120 * n) / mt)))))
        .children(ms.slice(0, 3).map(([m, n], i) => h_flex().flex_none().gap(4).items_center()
          .child(div().size(6).rounded(3).bg(palette[i % palette.length]))
          .child(div().text_color(t.muted).child(m)).child(div().text_color(t.foreground).child(count(n)))
          .child(div().text_color(t.dim).child(`${Math.round((100 * n) / mt)}%`))))))
      .child(div().flex_1())
      .child(div().flex_none().text_color(t.muted).tooltip(`Profiles read: ${[...this.roots.values()].map((r) => profileName(r.profile)).filter((v, i, a) => a.indexOf(v) === i).join(", ")}`)
        .child(`${live} agents · ${subs} subagents`));
  }

  render(cx) {
    const t = theme();
    const all = this.rows(), rows = all.filter((r) => !r.summary);
    const counted = [...rows, ...all.filter((r) => r.summary).flatMap((r) => r.summary.map((s) => ({ s, parent: r.parent, lines: [] })))];
    this.maxTokens = Math.max(1, ...rows.map((r) => spent(r.s.tokens)));
    const tops = counted.filter((r) => !r.parent);
    const n = { active: 0, input: 0, ended: 0 };
    for (const r of tops) { const st = this.status(r.s); n[st === "input" ? "input" : st === "ended" ? "ended" : "active"]++; }
    const w = this.columns(rows);
    const head = (label, width, right = false) => div().w(width).flex_none().whitespace_nowrap().overflow_hidden().text_size(10.5).text_color(t.dim).when(right, (el) => el.text_right()).child(label);
    return v_flex().id("agent-timeline").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(12)
      .child(h_flex().h(38).flex_none().px(12).gap(10).items_center().border_b(1).border_color(t.border)
        .when(Boolean(this.switcher(t)), (el) => el.child(this.switcher(t)))
        .child(div().text_size(12.5).font_semibold().child("Agents in this tab").tooltip(this.scope === "all"
          ? "Agents in this tab's panes with all their subagents, and the past sessions that ran in their folders"
          : "Agents open in this tab's panes, with the subagents still at work"))
        .child(h_flex().gap(8).text_size(11).text_color(t.dim)
          .child(h_flex().gap(3).child("active").child(div().text_color(t.working ?? t.ansi2).font_semibold().child(String(n.active))))
          .child(h_flex().gap(3).child("input").child(div().text_color(t.blocked).font_semibold().child(String(n.input))))
          .child(h_flex().gap(3).child("ended").child(div().text_color(t.muted).font_semibold().child(String(n.ended)))))
        .child(h_flex().gap(2).p(2).rounded(7).border_1().border_color(t.border)
          .children([["running", "Running"], ["all", "All"]].map(([key, label]) => this.chip(t, `scope-${key}`, label, this.scope === key, () => {
            this.scope = key;
            try { localStorage.setItem("scope", key); } catch {}
          }))))
        .child(div().id("tl-search").relative().w(220).h(24).px(8).flex().items_center().rounded(6).border_1().border_color(t.border).cursor_text()
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).child(Input.new(this.search).flex_1().min_w(0).h_full().text_size(11.5)).map(hint(this.search, "Search sessions", 11.5, t, "tl-search")))
        .child(div().flex_1())
        .when(Boolean(this.scanning) && !this.read, (el) => el.child(h_flex().gap(5).items_center().text_size(11).text_color(t.dim)
          .child(svg("mods/workspace-chrome/spinner.svg").size(11).spin(900)).child("Reading transcripts (the first read takes a while)…")))
        .child(h_flex().gap(2).p(2).rounded(7).border_1().border_color(t.border)
          .children(RANGES.map(([label, sec]) => this.chip(t, `range-${label}`, label, this.range === sec, (cx) => { const wider = sec > this.range; this.range = sec; try { localStorage.setItem("range", String(sec)); } catch {} if (wider) this.scan(cx); })))))
      .child(h_flex().h(24).flex_none().pl(12).pr(14).gap(GAP).items_center().border_b(1).border_color(alpha(t.border, 0.6))
        .child(div().w(w.session).flex_none().pl(16).text_size(10.5).text_color(t.dim).child("Session / Subagent"))
        .child(div().w(w.status).flex_none().text_center().text_size(10.5).text_color(t.dim).child("Status"))
        .child(head("Profile", w.profile)).child(head("Model", w.model)).child(head("Effort", w.effort)).child(head("Tokens", w.tokens, true))
        .child(head("Branch", w.branch)).child(head("Now", w.now)).child(head("Updated", w.updated, true))
        .child(this.axis(t)))
      .child(v_flex().id("tl-rows").flex_1().min_h(0).overflow_y_scroll().px(4).py(2)
        .children(all.map((r) => this.row(t, r, w)))
        .when(!rows.length, (el) => el.child(div().p(12).text_size(12).text_color(this.error ? t.blocked : t.dim)
          .child(this.error ?? (this.read ? "No agent sessions in this range" : "Reading transcripts…")))))
      .child(this.footer(t, counted));
  }

  // The stack's children as a switch: this panel and the ones it shares its place with.
  switcher(t) {
    const node = this.slot.stack ? find(layout(), this.slot.stack) : null;
    if (!node?.children?.length) return null;
    const active = node.active ?? node.children[0].id;
    return h_flex().gap(2).p(2).rounded(7).border_1().border_color(t.border).children(node.children.map((c) =>
      this.chip(t, `switch-${c.id}`, tabName(c), c.id === active, () => run("layout.select", { stack: this.slot.stack, child: c.id }))));
  }

  chip(t, id, label, on, fn) {
    return div().id(id).h(20).px(8).flex().items_center().rounded(5).text_size(11).cursor_pointer()
      .when(on, (el) => el.bg(t.raised).text_color(t.foreground)).when(!on, (el) => el.text_color(t.dim).hover((s) => s.text_color(t.foreground)))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { fn(cx); cx.notify(); }).child(label);
  }
}
