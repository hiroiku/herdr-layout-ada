// ADA's spaces list: Herdr's shipped spaces mod (0.1.18) with the agents list folded in.
// Each space's agents (in any of its tabs and panes) hang under it on a rail, their
// sub-agents one level deeper; a click focuses one. Stable colored avatars, worktrees
// under their checkout, grouped by machine when more than one is known. After a space's
// name: asks waiting (Asks), then the repo only where unusual: branch, ahead/behind.
// Click to switch, right-click for its menu, drag to reorder.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle } from "gpui-base";
import { spaces, machines, panes, agents, terminals, focused, setAgentOrder, run, openOverlay, exec, hc, theme, shared, setShared, watchFolder, window, layout, settings } from "herdr";

// A colour with alpha `a` (0 to 1). An #rrggbb gains it; an #rrggbbaa (a theme colour
// that has its own, like a translucent border) scales it; anything else is left as is.
function alpha(c, a) {
  if (typeof c !== "string" || c[0] !== "#") return c;
  let h = c.slice(1);
  if (h.length === 3 || h.length === 4) h = h.split("").map((x) => x + x).join("");
  const hex = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  if (h.length === 6) return `#${h}${hex(a * 255)}`;
  if (h.length === 8) return `#${h.slice(0, 6)}${hex(parseInt(h.slice(6), 16) * a)}`;
  return c;
}

// Agents (from the shipped agents mod): what an agent puts before its title goes
// (a status glyph, Codex's "[ ! ] "), a leading bracket, quote or emoji stays.
const clean = (s) => (s ?? "").replace(/^(?:\[ [!.] \] |[✋⏳]️?(?=\s)|(?!(?:\p{Emoji}️|[#*]⃣))[^\p{L}\p{N}\p{Ps}\p{Pi}\p{Emoji_Presentation}])+/u, "").trim();
const RANK = { blocked: 4, done: 3, working: 2, idle: 1 };
// A sub-agent without a pane isn't in agents(): its raw word, error counting as blocked.
const kidStatus = (k, listed) => {
  if (listed.has(k.address)) return listed.get(k.address);
  const s = k.status;
  return s === "error" ? "blocked" : s === "done" ? "idle" : s;
};
function duration(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}
const agentIcon = (p, size, color) => !p?.icon ? null : p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
// The tree under a space: tabs (26 px rows), their panes (24 px), the panes' sub-agents.
// One rail column per level, its line under the mark of the row above: the space's
// avatar (8 px in), a tab's number (16 px wide, after the first column), a pane's icon.
const TAB_ROW = 26;
const PANE_ROW = 24;
const RAIL_COLS = [{ w: 16, x: 0 }, { w: 24, x: 8 }, { w: 16, x: 7 }];
// A pane's name: one it was given, else its agent's or program's telling title, else
// (a shell) its folder, else its program.
function paneLabel(p, a) {
  if (p.name) return p.name;
  if (!p.terminal) return p.title || p.mod || "Pane";
  const x = a ?? { title: p.title, program: p.program, address: p.terminal };
  const live = clean(x.title);
  const path = /^[~/]|^[A-Za-z]:\\/.test((x.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const prog = x.program?.name;
  const telling = live && live !== x.address && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== x.program?.key;
  if (telling) return live;
  if (!a && p.cwd) return p.cwd.replace(/\/+$/, "").split("/").pop() || "/";
  return prog || "Terminal";
}

// ADA: asks waiting in a space, from the Asks engine in ada-tabs (shared "asks.state"),
// as a red count after the space's name and in the narrow rail.
function asksWaiting(spaceId) {
  const st = shared("asks.state");
  if (!st || !Array.isArray(st.asks)) return 0;
  return st.asks.filter((a) => a.state === "pending" && a.space === spaceId && a.kind !== "UNCLEAR").length;
}
const asksPill = (n, t) => div().flex_none().h(16).min_w(16).px(5).rounded(8).flex().items_center().justify_center().text_size(10).font_semibold().bg(t.blocked).text_color(t.background).child(String(n));

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The sidebar's rail goes by its width, not a flag: dragging its edge narrows it too.
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

// Where a space is now: its first terminal's live folder, else where it was made.
// `ps`: panes(), read once by the caller (each read copies every pane).
function place(s, ps) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}
const rowHeight = ({ tree }) => (tree ? 28 : 30);
const RAIL_CELL = 32;
// A space's name and its git tail never shrink below this, so a short one ("api")
// stays readable instead of turning into an ellipsis next to a long branch.
const SIDE_MIN = 48;
const railCell = (el) => h_flex().flex_none().justify_center().child(el);
const where = (s, ps) => JSON.stringify([s.machine ?? null, place(s, ps)]);
const base = (path) => path.replace(/\/+$/, "").split("/").pop();
// A repo's name from its git folder: the folder holding .git, a bare repo's own
// name, or the folder holding a hidden bare repo (<project>/.bare).
const repoName = (common) => {
  if (common.endsWith("/.git")) return base(common.slice(0, -5));
  const own = base(common);
  return own === ".bare" ? base(common.slice(0, -own.length - 1)) : own.replace(/\.git$/, "");
};
// Changes made outside Herdr (an editor's save, a commit in another app): looked
// for this often, in repos the list shows, while the window is in front.
const FALLBACK = 60000;
// Places looked at together (two git runs each). All at once, a few hundred spaces
// run out of the app's open files (256 when started from the Dock on macOS) or
// past a machine core's 16 running execs, and those spaces wait for FALLBACK.
const AT_ONCE = 6;

// Both runs, finished: a place isn't done while one of its runs still holds a slot.
async function both(a, b) {
  const done = await Promise.allSettled([a, b]);
  const failed = done.find((d) => d.status === "rejected");
  if (failed) throw failed.reason;
  return done.map((d) => d.value);
}

// What a stored color name looks like on an avatar (the same in every mod
// that draws space avatars): one strong color per hue, light and dark alike.
const MARK = { ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a" };

// Keep the whole leading emoji in the avatar (same rule in spaces and picker).
// Newer pictographs such as 🖥 may be drawn as emoji without VS16. A trailing
// selector, modifier or joiner can signal that we matched only part of a glyph.
const EMOJI = /^(?:[#*0-9]\uFE0F?\u20E3|\p{Regional_Indicator}{2}|(?:\p{Emoji_Presentation}|(?=[\u{1F000}-\u{1FFFF}])\p{Extended_Pictographic}|\p{Extended_Pictographic}(?=\uFE0F)|\p{Emoji_Modifier_Base}(?=\p{Emoji_Modifier}))\uFE0F?[\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)(?![\p{Grapheme_Extend}\p{Emoji_Modifier}\u200D])/u;
function spaceAvatar(name) {
  return EMOJI.exec(name)?.[0] ?? ([...name][0]?.toUpperCase() ?? "?");
}

// A space speaks up only when something in it needs you.
export function glyph(status) {
  return status === "blocked" || status === "done" ? "●" : "·";
}

export function tone(t, status) {
  return t[status] ?? t.unknown;
}

export default class Spaces extends View {
  init(_props, cx) {
    this.git = {}; // where() -> { name, branch, ahead, behind, repo, linked }, null: not a repo
    this.checked = {}; // where() -> when it was last looked at
    this.unsure = new Set(); // where()s git couldn't answer for (a machine away)
    this.pending = new Set(); // where()s to look at next
    this.busy = {}; // pane -> an agent working or a program in front of its shell
    this.ready = {}; // machine -> its layout was readable at the last look
    this.at = {}; // space -> its where() at the last look
    this.watching = new Map(); // local repos' pending folder watches
    // Spaces made while this runs wait (at most a moment) for their git, so a
    // worktree appears under its repo instead of jumping there.
    this.shown = new Set(spaces().map((s) => s.id));
    this.born = {};
    this.pressed = null;
    this.over = null;
    this.scroll = ScrollHandle.new(); // the list's position: the active space is brought into view through it
    this.activeAt = -1; // the active space's place among the list's children (headers and rows), -1 when not drawn
    this.machines = [];
    try {
      this.reconnecting = JSON.parse(localStorage.getItem("machines.reconnecting") ?? "{}");
      if (!this.reconnecting || typeof this.reconnecting !== "object" || Array.isArray(this.reconnecting)) this.reconnecting = {};
      for (const state of Object.values(this.reconnecting)) state.busy = false;
    } catch { this.reconnecting = {}; }
    try { this.folded = new Set(JSON.parse(localStorage.getItem("machines.folded") ?? "[]")); } catch { this.folded = new Set(); }
    // Folded spaces and tabs ("space:<id>", "tab:<id>"): their tabs or panes are hidden.
    try { this.shut = new Set(JSON.parse(localStorage.getItem("rows.folded") ?? "[]")); } catch { this.shut = new Set(); }
    // Each agent's last state and when it changed (ms), kept across restarts.
    try { this.changed = JSON.parse(localStorage.getItem("agents.changed") ?? "{}"); } catch { this.changed = {}; }
    if (!this.changed || typeof this.changed !== "object" || Array.isArray(this.changed)) this.changed = {};
    this.tree = new Map();
    cx.timer.every(30000, (cx) => cx.notify()); // the "3m" ages move on
    this.refreshMachines(cx);
    cx.timer.every(15000, cx => this.refreshMachines(cx));
    // Refresh only when the refs could have changed (see `due`).
    cx.timer.every(250, (cx) => this.checkNew(cx));
  }

  checkNew(cx) {
    const now = Date.now();
    const sp = spaces();
    for (const s of sp) if (!this.shown.has(s.id)) this.born[s.id] ??= now;
    const due = this.due(now, sp, panes());
    if (due.size) this.refreshGit(due, cx);
    if (sp.some((s) => !this.shown.has(s.id)) || this.orderingDue(now)) cx.notify();
  }

  // Places whose git could have changed: new ones (a new space, a cd), where a
  // command or an agent's turn just ended (a checkout, a commit, edits), those on
  // a machine that is back, and repos in view whose fallback is due.
  due(now, sp, ps) {
    // Moved there: what it knew of that place may be old.
    const at = {};
    for (const s of sp) at[s.id] = where(s, ps);
    const keys = new Set(Object.values(at).filter((k) => JSON.parse(k)[1]));
    // ADA: each agent's own folder too (its branch, or the worktree it works in, shows on
    // its row), looked at by the same rules as the spaces' places.
    for (const k of this.panePlaces(sp, ps).values()) keys.add(k);
    for (const k of Object.keys(this.git)) if (!keys.has(k)) {
      delete this.git[k];
      delete this.checked[k];
      this.unsure.delete(k);
    }
    const repos = new Set(Object.values(this.git).filter(Boolean).map((g) => g.repo));
    for (const [repo, pending] of this.watching) if (!repos.has(JSON.stringify([null, repo]))) {
      this.watching.delete(repo);
      pending.cancel();
    }
    const due = new Set([...keys].filter((k) => !(k in this.git)));
    for (const [id, k] of Object.entries(at)) if (this.at[id] && this.at[id] !== k && keys.has(k)) due.add(k);
    this.at = at;
    const spaceOf = {};
    for (const s of sp) for (const t of s.tabs ?? []) spaceOf[t.id] = s;
    const busy = {};
    for (const p of ps) {
      if (!p.terminal || !spaceOf[p.tab]) continue;
      busy[p.pane] = p.status === "working" || !(p.program?.shell || p.program?.agent);
      if (this.busy[p.pane] && !busy[p.pane]) this.sameRepo(at[spaceOf[p.tab].id], keys).forEach((k) => due.add(k));
    }
    this.busy = busy;
    for (const m of machines()) {
      const ready = m.layout === "ready";
      if (ready && this.ready[m.name] === false) for (const k of keys) if (JSON.parse(k)[0] === m.name) due.add(k);
      this.ready[m.name] = ready;
    }
    if (window().active) {
      for (const k of keys) {
        const asks = this.git[k] || this.unsure.has(k);
        if (asks && !this.folded.has(JSON.parse(k)[0]) && now - (this.checked[k] ?? 0) > FALLBACK) due.add(k);
      }
    }
    return due;
  }

  // pane -> where() of a terminal pane: its machine and the pane's live folder.
  panePlaces(sp, ps) {
    const machineOf = {};
    for (const s of sp) for (const t of s.tabs ?? []) machineOf[t.id] = s.machine ?? null;
    const out = new Map();
    for (const p of ps) if (p.terminal && p.cwd && p.tab in machineOf) out.set(p.pane, JSON.stringify([machineOf[p.tab], p.cwd]));
    return out;
  }

  // `key` and the other places in its repo (a commit there moves their ahead/behind).
  sameRepo(key, keys) {
    const repo = this.git[key]?.repo;
    return [key, ...(repo ? [...keys].filter((k) => this.git[k]?.repo === repo) : [])];
  }

  refreshMachines(cx) {
    cx.spawn(async cx => {
      try { const r = await hc(["machine", "ls", "--json"]); if (r.code === 0) this.machines = (JSON.parse(r.stdout).machines ?? []).filter((m) => !m.temporary); } catch {}
      cx.notify();
    });
  }

  rebuilt(machine) {
    return machine?.state === "unreachable" && /^a different core answers there \("[^"]+"\)$/.test(machine.why ?? "");
  }

  reconnect(machine, cx) {
    const name = machine.name;
    if (this.reconnecting[name]?.busy) return;
    const state = this.reconnecting[name] ??= { machine, removed: false };
    state.busy = true;
    state.error = null;
    localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
    cx.notify();
    cx.spawn(async cx => {
      try {
        const ask = async args => {
          const r = await hc([...args, "--json"]);
          if (r.code !== 0) {
            let error;
            try { error = JSON.parse(r.stdout || r.stderr).error?.message; } catch {}
            throw new Error(error || r.stderr || r.stdout || "Couldn't connect.");
          }
        };
        if (!state.removed) {
          await ask(["machine", "rm", name]);
          state.removed = true;
          localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
        }
        const args = ["machine", "add"];
        if (machine.via) args.push("--via", machine.target);
        else args.push(machine.target);
        args.push("--name", name);
        if (machine.session) args.push("--session", machine.session);
        if (machine.temporary) args.push("--temp");
        await ask(args);
        this.folded.delete(name);
        localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
        delete this.reconnecting[name];
      } catch (e) {
        state.error = String(e.message ?? e);
        state.busy = false;
      }
      localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
      this.refreshMachines(cx);
      cx.notify();
    });
  }

  // One look at a time, each place once however often it was asked for meanwhile.
  refreshGit(keys, cx) {
    for (const k of keys) this.pending.add(k);
    if (this.refreshing) return;
    this.refreshing = true;
    cx.spawn(async (cx) => {
      while (this.pending.size) {
        const keys = [...this.pending];
        this.pending.clear();
        let next = 0;
        await Promise.all(Array.from({ length: Math.min(AT_ONCE, keys.length) }, async () => {
          while (next < keys.length) await this.check(keys[next++], cx);
        }));
      }
      this.refreshing = false;
      cx.notify();
    });
  }

  // One place's git: branch, ahead/behind, its repo.
  async check(key, cx) {
    const [on, cwd] = JSON.parse(key);
    this.checked[key] = Date.now();
    this.unsure.delete(key);
    try {
      // Ref-only reads avoid scanning the worktree or waking its index watch.
      // Two reads: a folder name may itself contain a newline.
      const [r, common] = await both(
        exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel"], { cwd, on }),
        exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, on }),
      );
      if (r.code !== 0 || common.code !== 0) {
        // Only git's own "no" is remembered as no repo; anything else is asked again.
        if (!/not a git repository/i.test(r.code !== 0 ? r.stderr : common.stderr)) {
          this.unsure.add(key);
          this.git[key] ??= null;
        } else this.git[key] = null;
        return;
      }
      // The repo's own .git folder names it; a worktree's top differs from it.
      const top = r.stdout.replace(/\n$/, ""), repo = common.stdout.replace(/\n$/, "");
      const [branch, counts] = await both(
        exec("git", ["symbolic-ref", "-q", "HEAD"], { cwd, on }),
        exec("git", ["rev-list", "--left-right", "--count", "HEAD...@{upstream}"], { cwd, on }),
      );
      const name = repoName(repo);
      const [ahead, behind] = counts.code === 0 ? counts.stdout.trim().split(/\s+/).map(Number) : [0, 0];
      const info = { name, branch: branch.code === 0 ? branch.stdout.trim().replace(/^refs\/heads\//, "") : "(detached)", ahead, behind, repo: JSON.stringify([on, repo]), linked: repo !== `${top}/.git` };
      this.git[key] = info;
      if (!on) this.watch(repo, cx);
    } catch {
      // Couldn't ask (the machine is away): keep what it showed, look again later.
      this.git[key] ??= null;
      this.unsure.add(key);
    }
  }

  watch(repo, cx) {
    if (this.watching.has(repo)) return;
    const pending = watchFolder(repo);
    this.watching.set(repo, pending);
    cx.spawn(async (cx) => {
      let current = pending;
      try {
        for (;;) {
          await current;
          if (this.watching.get(repo) !== current) return;
          const mine = JSON.stringify([null, repo]);
          const keys = Object.keys(this.git).filter((k) => this.git[k]?.repo === mine);
          if (!keys.length) break;
          this.refreshGit(keys, cx);
          current = watchFolder(repo);
          this.watching.set(repo, current);
        }
      } catch {}
      if (this.watching.get(repo) === current) this.watching.delete(repo);
    });
  }

  menu(w) {
    // A popup is as tall as its items; height is only the most.
    openOverlay({ mod: "menu", kind: "popup", width: 200, height: 260, props: { tab: "space", target: { id: w.id } } });
  }

  orderingDue(now) {
    return this.ordering && now - this.ordering.at >= 1000
      && this.ordering.machines.every(name => machines().some(m => m.name === name && m.layout === "ready"));
  }

  // Spaces in order, each worktree space moved under its main checkout's.
  ordered() {
    const sp = spaces(), ps = panes();
    const ready = (w) => this.shown.has(w.id) || where(w, ps) in this.git || Date.now() - (this.born[w.id] ??= Date.now()) > 1500;
    for (const w of sp) if (!this.shown.has(w.id) && ready(w)) this.shown.add(w.id);
    const list = sp.map((w, i) => ({ w, i, g: this.git[where(w, ps)] ?? null }));
    const mains = new Set(list.filter((r) => r.g && !r.g.linked).map((r) => r.g.repo));
    const nested = (r) => r.g?.linked && mains.has(r.g.repo);
    const out = [];
    const placed = new Set(); // repos whose worktrees are listed (under the first of its spaces)
    for (const r of list) {
      if (nested(r)) continue;
      out.push({ ...r, tree: null });
      if (!r.g || r.g.linked || placed.has(r.g.repo)) continue;
      placed.add(r.g.repo);
      const kids = list.filter((k) => nested(k) && k.g.repo === r.g.repo);
      kids.forEach((k, n) => out.push({ ...k, tree: n === kids.length - 1 ? "└─" : "├─" }));
    }
    // Simulate the batch so later indexes include earlier moves. An attempted
    // write can lose a sync conflict: allow the echo to settle before retrying.
    const order = sp.map(w => w.id);
    const target = out.map(r => r.w.id);
    const key = JSON.stringify([order, target, machines()]);
    if (order.every((id, i) => id === target[i])) {
      this.ordering = null;
    } else if (this.ordering?.key !== key || this.orderingDue(Date.now())) {
      const moved = new Set();
      this.ordering = { key, at: Date.now(), machines: [] };
      for (let i = 0; i < out.length; i++) {
        const from = order.indexOf(out[i].w.id);
        if (from === i) continue;
        run("space.move", { id: out[i].w.id, index: i + 1 });
        moved.add(out[i].w.machine ?? null);
        order.splice(i, 0, order.splice(from, 1)[0]);
      }
      this.ordering.machines = [...moved];
    }
    return out.filter(r => this.shown.has(r.w.id));
  }

  // The rows, under a header per machine once one isn't this computer.
  grouped(t, collapsed) {
    const rows = this.ordered();
    const draw = (r) => (collapsed ? this.compact(r, t) : this.row(r, t));
    // Where the active space's row lands among the children this returns: the list scrolls by its direct
    // children, and machine headers, login notes and loading rows count too.
    this.activeAt = -1;
    let before = 0;
    const remote = [...new Set([...rows.map(r => r.w.machine).filter(Boolean), ...this.machines.map(m => m.name), ...Object.keys(this.reconnecting)])].sort();
    const loading = m => {
      const layout = machines().find(k => k.name === m)?.layout;
      return layout === "loading" || (!layout && this.machines.some(k => k.name === m && k.state === "connected"))
        || spaces().some(s => (s.machine ?? null) === m && !this.shown.has(s.id));
    };
    const loadingRow = m => h_flex().id(`machine-loading-${m ?? "local"}`).h(28).flex_none().px(collapsed ? 0 : 8).items_center().when(collapsed, el => el.justify_center()).text_size(12).text_color(t.dim).child(collapsed ? "…" : "Loading…");
    if (!remote.length) {
      if (loading(null) && !rows.length) return [loadingRow(null)];
      this.activeAt = rows.findIndex(r => r.w.active);
      return rows.map(draw);
    }
    const machineNames = [null, ...remote];
    return machineNames.flatMap((m) => {
      const mine = rows.filter((r) => (r.w.machine ?? null) === m);
      const repair = this.reconnecting[m];
      const machine = this.machines.find(k => k.name === m) ?? repair?.machine;
      const connected = !m || machine?.state === "connected";
      const rebuilt = this.rebuilt(machine) || !!repair;
      const login = machine?.state === "needs_login" ? `hc machine login ${m}` : null;
      const folded = this.folded.has(m);
      const icon = svg(`mods/workspace-chrome/${m ? "server" : "monitor"}.svg`).size(13).flex_none();
      const badge = div().absolute().right(-3).bottom(-2).size(6).rounded(3).border_1().border_color(t.chrome).bg(connected ? t.ansi2 : t.dim);
      const head = h_flex().id(`machine-${m ?? "local"}`).h(26).flex_none().px(collapsed ? 0 : 8).gap(7).items_center().text_size(11).text_color(t.dim)
        .when(collapsed, el => el.mt(4).w(RAIL_CELL).justify_center().rounded(6).tooltip(login ? `${m} needs a login: run ${login}. Click for Copy.` : m ? `${m} · ${connected ? "connected" : (machine?.state ?? "asleep").replace(/_/g, " ")}` : "This computer"))
        .cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => {
          if (collapsed && login) { run("app.settings", { section: "machines" }); return; }
          folded ? this.folded.delete(m) : this.folded.add(m);
          localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
          cx.notify();
        })
        .when(machine?.keeps_running_after_logout === false, el => el.child(div().id(`machine-logout-${m}`)
          .flex_none().text_color(t.blocked).tooltip("Agents stop when you disconnect. Click for the fix.")
          .on_click((_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "machine-add", kind: "dialog", width: 560 }); }).child("⚠")))
        .when(!collapsed, el => el.child(icon))
        .when(collapsed, el => el.child(div().relative().flex_none().child(icon).when(Boolean(m), el => el.child(badge))))
        .when(!collapsed, el => el.child(div().flex_1().truncate().child(m ?? "This computer"))
          .when(!connected && !rebuilt && !login, el => el.child(div().flex_none().child((machine?.state ?? "asleep").replace(/_/g, " "))))
          .when(rebuilt, el => el.child(h_flex().flex_none().gap(3).items_center()
            .child(div().max_w(140).truncate().child(repair?.error || "rebuilt ·"))
            .child(div().id(`machine-connect-${m}`).text_color(repair?.error ? t.blocked : t.muted)
              .hover(s => s.text_color(t.foreground))
              .tooltip(repair?.error || "This machine was rebuilt or replaced. Click to connect to the new one.")
              .on_click((_e, cx) => { cx.stop_propagation(); this.reconnect(machine, cx); })
              .child(repair?.busy ? "Connecting…" : "Connect"))))
          .when(connected, el => el.child(div().id(`machine-add-${m ?? "local"}`).flex_none().px(4).rounded(4).hover(s => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => { cx.stop_propagation(); run("space.new", { machine: m ?? "" }); }).child("+")))
          .child(div().size(6).rounded(3).flex_none().bg(connected ? t.ansi2 : t.dim))
          .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11).flex_none()));
      const empty = h_flex().id(`machine-new-${m ?? "local"}`).h(28).flex_none().px(collapsed ? 0 : 8).gap(7).items_center().rounded(7)
        .text_size(12).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => run("space.new", { machine: m ?? "" }))
        .when(collapsed, el => el.w(RAIL_CELL).rounded(6).justify_center().tooltip(`New space on ${m ?? "this computer"}`)
          .child(h_flex().size(18).rounded(5).border_1().border_color(t.dim).items_center().justify_center()
            .child(svg("mods/workspace-chrome/plus.svg").size(10))))
        .when(!collapsed, el => el.child(svg("mods/workspace-chrome/plus.svg").size(12)).child("New space there"));
      if (!collapsed && rebuilt) { before += 1; return [head]; }
      const cell = collapsed ? railCell : (el) => el;
      const guidance = !collapsed && login ? [v_flex().px(8).pb(6).gap(3).flex_none()
        .child(div().text_size(11).text_color(t.blocked).child("needs a login: run"))
        .child(h_flex().gap(5).items_center()
          .child(div().flex_1().min_w(0).truncate().tooltip(login).text_size(11).text_color(t.muted).child(login))
          .child(div().id(`machine-login-copy-${m}`).flex_none().px(5).py(2).rounded(4)
            .text_size(11).text_color(t.foreground).bg(t.raised).cursor_pointer().hover(s => s.bg(t.hover))
            .on_click((_e, cx) => { cx.stop_propagation(); cx.write_to_clipboard(login); this.copiedLogin = login; cx.notify(); })
            .child(this.copiedLogin === login ? "Copied" : "Copy")))] : [];
      const items = [cell(head), ...guidance, ...(folded ? [] : mine.length ? mine.map(draw) : [loading(m) ? loadingRow(m) : cell(empty)])];
      const first = folded ? -1 : mine.findIndex(r => r.w.active);
      if (first >= 0) this.activeAt = before + 1 + guidance.length + first;
      before += items.length;
      return items;
    });
  }

  // Only what's unusual, after the name: "herdr \u00b7 spike \u21912 \u21931". The repo or
  // branch goes when the name already says it (a worktree is named after its branch),
  // and master/main go: nearly every space is on one. When the row is full, it
  // and the name both start from their text's width and give way in proportion.
  gitTail(g, tree, name, t) {
    const raw = g.branch ?? "detached";
    const fullName = name.toLowerCase();
    const emoji = EMOJI.exec(name)?.[0];
    const label = emoji ? name.slice(emoji.length).trim().toLowerCase() : fullName;
    const same = (a) => {
      const text = a.toLowerCase();
      return text === fullName || text === label;
    };
    const branch = same(raw) || raw === "master" || raw === "main" ? "" : raw;
    const repo = tree || same(g.name) ? "" : g.name;
    const where = [repo, branch].filter(Boolean).join(" \u00b7 ");
    return h_flex()
      .flex_auto()
      .min_w(where ? SIDE_MIN : 0)
      .gap(5)
      .justify_end()
      .items_center()
      .text_size(11.5)
      .text_color(t.dim)
      .when(Boolean(where), (el) => el.child(div().min_w(0).truncate().child(where)))
      .when(g.ahead > 0, (el) => el.child(div().flex_none().text_color(t.ansi2).child(`\u2191${g.ahead}`)))
      .when(g.behind > 0, (el) => el.child(div().flex_none().text_color(t.ansi1).child(`\u2193${g.behind}`)));
  }

  // Stamps agents whose state changed. Done and idle count as one: looking at a
  // finished agent turns done into idle, and looking isn't the agent doing anything.
  track(list, now) {
    let dirty = false;
    for (const a of list) {
      const s = a.status === "done" ? "idle" : a.status;
      if (this.changed[a.address]?.s === s) continue;
      this.changed[a.address] = { s, at: now };
      dirty = true;
    }
    if (!dirty) return;
    const listed = new Set(list.map((a) => a.address));
    for (const [k, c] of Object.entries(this.changed)) if (!listed.has(k) && now - c.at > 30 * 86400000) delete this.changed[k];
    localStorage.setItem("agents.changed", JSON.stringify(this.changed));
  }

  // Live sub-agents of `addr`, depth first, each with its rail columns.
  kids(all, addr, lead = []) {
    const kids = all.filter((k) => k.parent === addr && k.state === "live");
    return kids.flatMap((k, i) => {
      const last = i === kids.length - 1;
      return [{ k, lines: [...lead, last ? "└" : "├"] }, ...this.kids(all, k.address, [...lead, last ? "" : "│"])];
    });
  }

  // space id -> its tabs, each with its panes, each with its live sub-agents:
  // [{ tab, index, space, panes: [{ p, a, label, place, kids: [{ k, lines }] }] }].
  // Tabs in their order, panes in their layout order (top and left first), so a move
  // or a swap shows here too. A sub-agent that has a pane of its own is listed under its
  // parent only. Also hands Herdr this order, so agent.next / agent.prev walk it as drawn.
  buildTree(sp) {
    const list = agents(), all = terminals(), ps = panes(), now = Date.now();
    this.listed = new Map(list.map((a) => [a.address, a.status]));
    this.track(list, now);
    const byPane = new Map(list.filter((a) => a.pane).map((a) => [a.pane, a]));
    const nested = new Set(list.flatMap((a) => this.kids(all, a.address).map((s) => s.k.address)));
    const places = this.panePlaces(sp, ps);
    const out = new Map(), order = [];
    for (const s of sp) {
      out.set(s.id, (s.tabs ?? []).map((tab, ti) => ({
        tab, index: ti + 1, space: s,
        panes: ps.filter((p) => p.tab === tab.id).flatMap((p) => {
          const a = byPane.get(p.pane) ?? null;
          if (a && nested.has(a.address)) return [];
          if (a) order.push(a.address);
          return [{ p, a, label: paneLabel(p, a), place: places.get(p.pane), kids: this.kids(all, a?.address ?? p.terminal) }];
        }),
      })));
    }
    setAgentOrder(order);
    // What a drag needs to look up: a tab's and a pane's place in the tree.
    this.tabAt = new Map([...out.values()].flat().map((tb) => [tb.tab.id, tb]));
    this.paneAt = new Map([...out.values()].flat().flatMap((tb) => tb.panes.map((x) => [x.p.pane, { tb, x }])));
    return out;
  }

  // Waiting: a spinner; needs you: a red "!"; done: a dot; idle: a ring. Not an agent: nothing.
  agentStatus(t, status) {
    if (status === "working") return svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900);
    if (status === "blocked") return div().size(14).flex_none().rounded(4).bg(alpha(t.blocked, 0x26 / 255)).text_size(10.5).font_bold().text_color(t.blocked).flex().items_center().justify_center().child("!");
    if (status === "done") return div().size(7).mx(3).flex_none().rounded(4).bg(t.done);
    if (status === "idle") return div().size(7).mx(3).flex_none().rounded(4).border(1.5).border_color(t.idle ?? t.dim);
    return null;
  }

  // The rail in front of a row, one column per level: "│" carries on, "├" branches and
  // carries on, "└" ends. Each level's line sits under the mark of the row it hangs
  // from (the space's avatar, the tab's number, the pane's icon). `lift`: how far the
  // last column's line reaches up into the gap under that mark (first child only).
  rail(t, lines, height, lift) {
    return lines.map((l, i) => {
      const c = RAIL_COLS[Math.min(i, RAIL_COLS.length - 1)];
      const up = i === lines.length - 1 ? lift : 0;
      return div().relative().w(c.w).h_full().flex_none()
        .when(l === "│" || l === "├", (el) => el.child(div().absolute().left(c.x).top(-up).w(1.5).h(height + up).bg(t.input)))
        .when(l === "├" || l === "└", (el) => el.child(div().absolute().left(c.x).top(-up).w(c.w - c.x - 3).h(height / 2 + up).border_l(1.5).border_b(1.5).border_color(t.input).rounded_bl(6)));
    });
  }

  // The + at a row's end, shown while the row is hovered (or is the one in front).
  addButton(t, id, tip, fn) {
    return div().id(`add-${id}`).size(20).ml(4).flex_none().rounded(5).flex().items_center().justify_center()
      .text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(tip)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); fn(); })
      .child(svg("mods/workspace-chrome/plus.svg").size(12));
  }

  // The chevron at a row's end: shown while the row is hovered, and always once folded.
  foldButton(t, key, what) {
    const shut = this.shut.has(key);
    return div().id(`fold-${key}`).size(20).ml(2).flex_none().rounded(5).flex().items_center().justify_center()
      .text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(shut ? `Show ${what}` : `Hide ${what}`)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        cx.stop_propagation();
        shut ? this.shut.delete(key) : this.shut.add(key);
        try { localStorage.setItem("rows.folded", JSON.stringify([...this.shut])); } catch {}
        cx.notify();
      })
      .child(svg(`mods/workspace-chrome/chevron-${shut ? "right" : "down"}.svg`).size(11));
  }

  hovers(el, key) {
    return el.on_hover((on, cx) => {
      if (on) this.hoverRow = key;
      else if (this.hoverRow === key) this.hoverRow = null;
      cx.notify();
    });
  }

  // Where it works, quietly: the branch (with the worktree mark in a linked worktree).
  gitNote(t, g) {
    return h_flex().flex_initial().min_w(0).max_w(96).ml(6).gap(3).items_center().text_size(10.5).text_color(t.dim)
      .child(svg(g.linked ? "mods/workspace-chrome/branch.svg" : "mods/workspace-chrome/git-branch.svg").size(10.5).flex_none())
      .child(div().min_w(0).truncate().child(g.branch));
  }

  // What dropping the dragged tab or pane on the row under the pointer (`this.dropOn`:
  // { kind: "space" | "tab" | "pane", id }) does, or null when it can't:
  // - a pane on a pane of its own tab: it moves there in the split ("order": a line);
  // - a pane on another tab, or on a pane in it: it joins that tab ("into": the tab lights up);
  // - a pane on a space: it becomes a new tab there ("into": the space lights up);
  // - a tab on a tab (or a pane in it) of its own space: it moves there ("order": a line);
  // - a tab on a tab of another space: it goes there, after that tab ("order": a line);
  // - a tab on another space: it goes there, last ("into": the space lights up).
  // Moves between spaces stay on one machine (this computer).
  dropPlan() {
    const drag = this.drag, on = this.dropOn;
    if (!drag || !on) return null;
    const overTab = on.kind === "tab" ? this.tabAt.get(on.id) : on.kind === "pane" ? this.paneAt.get(on.id)?.tb : null;
    const overSpace = on.kind === "space" ? spaces().find((s) => s.id === on.id) : overTab?.space;
    if (!overSpace) return null;
    const sameMachine = (a, b) => (a.machine ?? null) === (b.machine ?? null);
    const order = (ids, from, to, mark) => {
      const at = ids.indexOf(from), there = ids.indexOf(to);
      if (at < 0 || there < 0 || at === there) return null;
      const down = at < there;
      return { kind: "order", mark, down, index: there + 1, between: down ? ids.slice(at + 1, there + 1) : ids.slice(there, at).reverse() };
    };
    if (drag.kind === "pane") {
      const from = this.paneAt.get(drag.id);
      if (!from) return null;
      if (on.kind === "pane" && overTab?.tab.id === from.tb.tab.id) return order(from.tb.panes.map((x) => x.p.pane), drag.id, on.id, { pane: on.id });
      if (!from.x.p.terminal || from.x.p.terminal.includes("/") || !sameMachine(from.tb.space, overSpace) || overSpace.machine) return null;
      if (overTab) return overTab.tab.id === from.tb.tab.id ? null : { kind: "into", mark: { tab: overTab.tab.id }, tab: overTab.tab.id, space: overSpace.id, terminals: [from.x.p.terminal] };
      if (overSpace.id === from.tb.space.id && from.tb.panes.length === 1) return null;
      return { kind: "into", mark: { space: overSpace.id }, tab: null, space: overSpace.id, terminals: [from.x.p.terminal] };
    }
    const from = this.tabAt.get(drag.id);
    if (!from) return null;
    if (overTab && overTab.space.id === from.space.id) return order((from.space.tabs ?? []).map((x) => x.id), drag.id, overTab.tab.id, { tab: overTab.tab.id });
    const terms = from.panes.map((x) => x.p.terminal);
    if (overSpace.id === from.space.id || terms.some((t) => !t || t.includes("/")) || !sameMachine(from.space, overSpace) || overSpace.machine) return null;
    if (overTab) return { kind: "into", mark: { tab: overTab.tab.id, edge: true }, tab: null, space: overSpace.id, index: overTab.index + 1, name: from.tab.named ? from.tab.name : null, terminals: terms };
    return { kind: "into", mark: { space: overSpace.id }, tab: null, space: overSpace.id, name: from.tab.named ? from.tab.name : null, terminals: terms };
  }

  // The release: a press without a move is a click; else the drop's plan.
  drop(cx) {
    const drag = this.drag, on = this.dropOn, plan = this.dropPlan();
    this.drag = null; this.dropOn = null;
    if (!drag) return;
    if (on?.kind === drag.kind && on.id === drag.id) {
      if (drag.kind === "pane") run("pane.focus", { pane: drag.id });
      else { const tb = this.tabAt.get(drag.id); if (tb) { run("space.select", { id: tb.space.id }); run("tab.select", { id: drag.id }); } }
      return;
    }
    if (!plan) return;
    if (plan.kind === "order" && drag.kind === "pane") for (const target of plan.between) run("pane.swap", { pane: drag.id, target });
    else if (plan.kind === "order") run("tab.move", { id: drag.id, index: plan.index });
    else this.moveTerminals(plan, cx);
  }

  // Terminals to another tab or space: each gives up its pane (terminal.park; it keeps
  // running), then takes the labels of where it goes, where Herdr gives it a pane
  // (into a tab: beside its panes; a new id: a new tab). One that can't be labelled gets
  // a tab of its own back (terminal.keep), so none is left without a pane.
  moveTerminals(plan, cx) {
    const tab = plan.tab ?? `tb${Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join("")}`;
    const until = async (cx, ok, ms) => { for (let n = 0; n < ms / 50 && !ok(); n++) await cx.sleep(50); return ok(); };
    cx.spawn(async (cx) => {
      for (const t of plan.terminals) run("terminal.park", { terminal: t });
      await until(cx, () => plan.terminals.every((t) => !terminals().find((k) => k.address === t)?.labels?.["herdr.space"]), 3000);
      for (const t of plan.terminals) {
        const r = await hc(["label", t, `herdr.space=${plan.space}`, `herdr.tab=${tab}`]).catch(() => null);
        if (r?.code !== 0) run("terminal.keep", { terminal: t });
      }
      if (plan.tab || !(plan.name || plan.index)) return;
      if (!(await until(cx, () => spaces().some((s) => (s.tabs ?? []).some((x) => x.id === tab)), 3000))) return;
      if (plan.name) run("tab.rename", { id: tab, name: plan.name });
      if (plan.index) run("tab.move", { id: tab, index: plan.index });
    });
  }

  // What a row shows while something is dragged over it: a line at its block's edge
  // (where it lands among its kind), or lit up (what it goes into).
  dropMark(t, el, what, left) {
    const plan = this.planNow, m = plan?.mark;
    if (!m) return el;
    const hit = (what.pane && m.pane === what.pane) || (what.tab && m.tab === what.tab) || (what.space && m.space === what.space);
    if (!hit) return el;
    if (plan.kind === "into" && !m.edge) return el.child(div().absolute().top(0).bottom(0).left(left).right(0).rounded(7).bg(alpha(t.accent, 0x1f / 255)).border_1().border_color(t.accent));
    const down = plan.kind === "order" ? plan.down : true;
    return el.child(div().absolute().left(left).right(0).h(2).rounded(1).bg(t.accent).when(down, (l) => l.bottom(-1)).when(!down, (l) => l.top(-1)));
  }

  // The pointer over a row while dragging: it's the drop target.
  dropOver(el, kind, id) {
    return el.on_mouse_move((_e, cx) => {
      if (!this.drag || (this.dropOn?.kind === kind && this.dropOn.id === id)) return;
      this.dropOn = { kind, id };
      cx.notify();
    });
  }

  // A tab with its panes under it: one block, so a line goes at its edges.
  tabBlock(t, tb, first, last) {
    const id = tb.tab.id;
    const lead = last ? "" : "│";
    const block = v_flex().id(`tab-block-${id}`).relative().flex_none()
      .when(this.drag?.kind === "tab" && this.drag.id === id && this.dropOn && this.dropOn.id !== id, (el) => el.opacity(0.5))
      .child(this.tabRow(t, tb, [last ? "└" : "├"], first))
      .when(!this.shut.has(`tab:${id}`), (el) => el.children(tb.panes.map((x, i) => this.paneBlock(t, tb, x, i === 0, i === tb.panes.length - 1, lead))));
    // A line for a tab (dragged among tabs) goes at the whole block's edge; "into" lights the tab's row.
    return this.planNow?.kind === "order" || this.planNow?.mark?.edge ? this.dropMark(t, block, { tab: id }, 16) : block;
  }

  tabRow(t, tb, lines, first) {
    const { tab, index, space } = tb;
    const front = tab.active && space.active;
    const key = `tab:${tab.id}`;
    const last = tb.panes.at(-1)?.p.pane;
    const row = this.hovers(h_flex(), key)
      .id(`tab-${tab.id}`)
      .relative()
      .h(TAB_ROW)
      .flex_none()
      .pl(16)
      .pr(6)
      .rounded(7)
      .items_center()
      .text_size(13)
      .cursor_pointer()
      // The tab in front is told by its filled number; its focused pane carries the highlight.
      .hover((s) => s.bg(t.hover))
      .on_mouse_down("left", (e, cx) => {
        cx.stop_propagation();
        if (e.click_count === 2) { run("tab.rename", { id: tab.id }); return; }
        this.drag = { kind: "tab", id: tab.id }; this.dropOn = { kind: "tab", id: tab.id };
      })
      .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: tab.id, space: space.id } } }); })
      .children(this.rail(t, lines, TAB_ROW, first ? 6 : 0))
      // The tab's number (Cmd+number selects it): filled for the tab its space shows.
      .child(div().size(18).flex_none().rounded(5).flex().items_center().justify_center().text_size(10.5).font_semibold()
        .when(tab.active, (el) => el.bg(t.accent).text_color(t.accent_foreground ?? t.background))
        .when(!tab.active, (el) => el.border_1().border_color(t.input).text_color(t.dim))
        .child(String(index)))
      .child(div().flex_1().min_w(0).ml(8).truncate()
        // Tabs are the sidebar's main rows: full color, the one in front in bold.
        .text_color(tab.named ? t.foreground : t.dim)
        .when(tab.named, (el) => (front ? el.font_semibold() : el.font_medium()))
        .child(tab.named ? tab.name : "Tab"))
      .when(tb.panes.length > 1 || this.shut.has(key), (el) => el.child(div().flex_none().ml(6).text_size(10.5).text_color(t.dim).child(`${tb.panes.length} ${tb.panes.length === 1 ? "pane" : "panes"}`)))
      .when(Boolean(last) && (this.hoverRow === key || front), (el) => el.child(this.addButton(t, `pane-${tab.id}`, "Split a new pane", () => run("pane.split", { direction: "right", pane: last }))))
      .when(this.hoverRow === key || this.shut.has(key), (el) => el.child(this.foldButton(t, key, "its panes")));
    const marked = this.planNow?.kind === "into" && !this.planNow.mark.edge ? this.dropMark(t, row, { tab: tab.id }, 30) : row;
    return this.dropOver(marked, "tab", tab.id);
  }

  // A pane with its sub-agents under it: one block, so a line goes at its edges.
  paneBlock(t, tb, x, first, last, tabLead) {
    const id = x.p.pane;
    const front = x.p.focused && tb.tab.active && tb.space.active;
    const kidLead = [tabLead, last ? "" : "│"];
    const block = v_flex().id(`pane-block-${id}`).relative().flex_none()
      .when(this.drag?.kind === "pane" && this.drag.id === id && this.dropOn && this.dropOn.id !== id, (el) => el.opacity(0.5))
      .child(this.paneRow(t, x, [tabLead, last ? "└" : "├"], first, front))
      .children(x.kids.map((k) => this.kidRow(t, k, [...kidLead, ...k.lines], id)));
    return this.dropMark(t, this.dropOver(block, "pane", id), { pane: id }, 32);
  }

  paneRow(t, x, lines, first, front) {
    const { p, a } = x;
    const status = a?.status ?? null;
    const quiet = !front && (!a || status === "idle");
    const when = a && status !== "working" ? this.changed[a.address]?.at : null;
    const g = x.place ? this.git[x.place] : null;
    const pic = agentIcon((a ?? p).program, 13, quiet ? t.muted : t.foreground) ?? svg("mods/workspace-chrome/terminal.svg").size(13).flex_none().text_color(t.dim);
    const mark = this.agentStatus(t, status);
    return h_flex()
      .id(`pane-${p.pane}`)
      .h(PANE_ROW)
      .flex_none()
      .pl(16)
      .pr(8)
      .rounded(6)
      .items_center()
      .text_size(12)
      .cursor_pointer()
      .when(front, (el) => el.bg(t.selected))
      .when(!front, (el) => el.hover((s) => s.bg(t.hover)))
      .tooltip(clean(p.title) || x.label)
      .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.drag = { kind: "pane", id: p.pane }; this.dropOn = { kind: "pane", id: p.pane }; })
      .children(this.rail(t, lines, PANE_ROW, first ? 5 : 0))
      .child(div().mr(7).flex_none().child(pic))
      .child(div().flex_1().min_w(0).truncate().text_color(quiet ? t.muted : t.foreground).child(x.label))
      .when(Boolean(g), (el) => el.child(this.gitNote(t, g)))
      .when(Boolean(when), (el) => el.child(div().flex_none().ml(6).text_size(10.5).text_color(t.dim).child(duration(Date.now() - when))))
      .when(Boolean(mark), (el) => el.child(h_flex().w(16).ml(5).flex_none().justify_center().child(mark)));
  }

  // A sub-agent under its pane: a click opens it (its pane, else a peek).
  kidRow(t, s, lines) {
    const k = s.k;
    const status = kidStatus(k, this.listed);
    const pic = agentIcon(k.program, 12, t.muted);
    return h_flex()
      .id(`kid-${k.address}`)
      .h(PANE_ROW - 2)
      .flex_none()
      .pl(16)
      .pr(8)
      .rounded(6)
      .items_center()
      .text_size(11.5)
      .cursor_pointer()
      .hover((st) => st.bg(t.hover))
      .on_click(() => (this.listed.has(k.address) ? run("pane.focus", { terminal: k.address }) : run("terminal.peek", { terminal: k.address })))
      .children(this.rail(t, lines, PANE_ROW - 2, 0))
      .when(Boolean(pic), (el) => el.child(div().mr(6).flex_none().child(pic)))
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(k.name || k.template || k.program?.name || k.address))
      .when(Boolean(this.agentStatus(t, status)), (el) => el.child(h_flex().w(16).ml(5).flex_none().justify_center().child(this.agentStatus(t, status))));
  }

  // A space with its tabs under it: one block, so a space dragged over it lands above
  // or below the whole block, never between a space and its tabs.
  row(r, t) {
    const { w, i } = r;
    const tabs = this.tree.get(w.id) ?? [];
    const shut = this.shut.has(`space:${w.id}`);
    const fromIndex = this.pressed === null ? -1 : spaces().findIndex(s => s.id === this.pressed);
    const target = this.pressed !== null && this.over === w.id && this.pressed !== w.id;
    return v_flex()
      .id(`space-group-${w.id}`)
      .relative()
      .flex_none()
      .when(i > 0 && !r.tree, (el) => el.mt(10))
      .when(tabs.length > 0 && !shut, (el) => el.pb(6))
      .when(this.pressed === w.id && this.over !== w.id, (el) => el.opacity(0.5))
      .on_mouse_move((_e, cx) => {
        if (this.pressed === null) return;
        const source = spaces().find(s => s.id === this.pressed);
        const over = source && (source.machine ?? null) === (w.machine ?? null) ? w.id : null;
        if (this.over !== over) {
          this.over = over;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        const from = this.pressed;
        const over = this.over;
        if (from === null) return;
        this.pressed = null;
        this.over = null;
        if (over === w.id && from !== w.id) {
          const index = spaces().findIndex(s => s.id === w.id);
          if (index !== -1) run("space.move", { id: from, index: index + 1 });
        } else if (from === w.id) run("space.select", { id: w.id });
        cx.notify();
      })
      .child(this.spaceRow(r, t))
      .when(!shut, (el) => el.children(tabs.map((x, n) => this.tabBlock(t, x, n === 0, n === tabs.length - 1))))
      .when(target, (el) => el.child(div().absolute().left(0).right(0).h(2).rounded(1).bg(t.accent)
        .when(fromIndex < i, line => line.bottom(-1))
        .when(fromIndex > i, line => line.top(-1))));
  }

  // The space's own row: pressing it starts a space drag (see row()); its + opens a tab.
  spaceRow({ w, i, g, tree }, t) {
    const on = w.active;
    const key = `space:${w.id}`;
    const n = (this.tree.get(w.id) ?? []).length;
    const colors = shared("space.colors") ?? {};
    const color = colors[w.id] ?? "ansi6";
    const fill = color.startsWith("#") ? color : (MARK[color] ?? t[color]);
    const row = this.hovers(v_flex(), key)
      .id(`space-${w.id}`)
      .relative()
      .pl(8)
      .pr(6)
      .h(rowHeight({ tree }))
      .flex_none()
      .justify_center()
      .rounded(8)
      // A space is a small heading over its tabs: no fill, its name brighter while active.
      .hover((s) => s.bg(t.hover))
      .on_mouse_down("left", () => {
        this.pressed = w.id;
        this.over = w.id;
      })
      .on_mouse_down("right", () => this.menu(w))
      .child(
        h_flex()
          .gap(9)
          .items_center()
          .when(Boolean(tree), el => el.pl(22).child(svg("mods/workspace-chrome/branch.svg").size(13).flex_none().text_color(t.dim)))
          .when(!tree, el => el.child(h_flex().size(14).flex_none().rounded(4).bg(fill).items_center().justify_center().text_size(8.5).font_bold().text_color("#ffffff").child(spaceAvatar(w.name))))
          .child(div().flex_initial().min_w(SIDE_MIN).truncate().text_size(11.5).font_medium().text_color(on ? t.muted : t.dim).child(w.name))
          .when(asksWaiting(w.id) > 0, el => el.child(asksPill(asksWaiting(w.id), t)))
          .child(g ? this.gitTail(g, tree, w.name, t) : div().flex_1())
          .when(this.shut.has(key), (el) => el.child(div().flex_none().ml(6).text_size(10.5).text_color(t.dim).child(`${n} ${n === 1 ? "tab" : "tabs"}`)))
          .when(this.hoverRow === key || on, (el) => el.child(this.addButton(t, `tab-${w.id}`, "Open a new tab", () => run("tab.new", { space: w.id }))))
          .when(n > 0 && (this.hoverRow === key || this.shut.has(key)), (el) => el.child(this.foldButton(t, key, "its tabs"))),
      );
    return this.dropOver(this.dropMark(t, row, { space: w.id }, 0), "space", w.id);
  }

  compact({ w, i }, t) {
    return railCell(h_flex()
      .id(`space-${w.id}`)
      .relative()
      .w(RAIL_CELL)
      .h(26)
      .rounded(6)
      .justify_center()
      .items_center()
      .when(w.active, (el) => el.bg(t.selected))
      .when(!w.active, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click(() => run("space.select", { id: w.id }))
      .child(div().text_color(w.active ? t.foreground : t.muted).child(String(i + 1)))
      .child(div().absolute().right(5).text_color(tone(t, w.status)).child(glyph(w.status)))
      .when(asksWaiting(w.id) > 0, el => el.child(div().absolute().top(-4).right(-2).child(asksPill(asksWaiting(w.id), t)))));
  }

  render() {
    const t = theme();
    const collapsed = narrow();
    const palette = ["ansi6", "ansi3", "ansi4", "ansi5", "ansi2", "ansi1"];
    const sp = spaces();
    const ids = new Set(sp.map(p => p.id));
    const kept = Object.fromEntries(Object.entries(shared("space.colors") ?? {}).filter(([id]) => ids.has(id)));
    let changed = Object.keys(kept).length !== Object.keys(shared("space.colors") ?? {}).length;
    for (const p of sp) {
      if (kept[p.id] || p.name === "~") continue;
      const uses = c => Object.values(kept).filter(v => v === c).length;
      kept[p.id] = palette.reduce((best, c) => uses(c) < uses(best) ? c : best);
      changed = true;
    }
    if (changed) setShared("space.colors", kept);
    const tree = this.buildTree(sp);
    this.tree = collapsed ? new Map() : tree;
    this.planNow = this.dropPlan();
    const list = this.grouped(t, collapsed);
    // Bring the active space into view when it, or its place in the list, changes; a row already in view stays put.
    const active = sp.find(p => p.active)?.id;
    // Scrolled by hand: the list stays where it was put until another space becomes active
    // (a row moving, or Asks below resizing this list, no longer pulls it back).
    if (active !== this.revealed) this.manual = false;
    if (active !== this.revealed || (this.activeAt !== this.revealedAt && !this.manual)) {
      this.revealed = active;
      this.revealedAt = this.activeAt;
      if (this.activeAt >= 0) this.scroll.scroll_to_item(this.activeAt);
    }
    return v_flex().id("ada-spaces").size_full().min_h(0).bg(t.chrome).text_size(13)
      // Its block's height, for the Usage block below (shared "ada.spacesBlock").
      .on_size_change((size) => { const h = Math.round(size.height / (Number(settings().zoom) || 1)); if (h !== shared("ada.spacesBlock")) setShared("ada.spacesBlock", h); })
      .child(h_flex().h(31).pl(16).pr(10).items_center().justify_between().text_size(11.5).text_color(t.dim)
        .when(collapsed, el => el.pl(0).pr(0).justify_center())
        .when(!collapsed, el => el.child("Spaces"))
        .child(div().id("space-new").size(26).flex_none().flex().items_center().justify_center().rounded(6).hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click(() => run("space.new")).child(svg("mods/workspace-chrome/plus.svg").size(14))))
      .child(v_flex().flex_1().min_h(0).px(collapsed ? 0 : 8).pb(14).overflow_y_scrollbar().mode("always").track_scroll(this.scroll)
        // A block above (another mod's) growing, or the window resizing, shrinks this list and can push the active space out.
        .on_size_change((_size, cx) => { if (this.activeAt >= 0 && !this.manual) { this.scroll.scroll_to_item(this.activeAt); cx.notify(); } })
        .on_scroll_wheel(() => { this.manual = true; })
        .on_mouse_up("left", (_e, cx) => { this.pressed = null; this.drop(cx); cx.notify(); })
        // Released outside the list (or the window): the next move without the button ends the agent drag.
        .on_window_mouse_move((e, cx) => { if ((this.drag || this.pressed !== null) && e.pressed_button !== "left") { this.drag = null; this.dropOn = null; this.pressed = null; this.over = null; cx.notify(); } })
        .children(list.map((el, i) => el.on_size_change((size, cx) => this.measured(i, size.height, list.length)))));
  }

  // How tall the whole list would be unscrolled: its header and padding and every
  // entry's own height. The Usage block below sizes itself from this
  // (shared "ada.spacesNeed"), giving way so this list shows whole when there's room.
  measured(i, height, count) {
    this.heights ??= [];
    this.heights[i] = height / (Number(settings().zoom) || 1);
    this.heights.length = count;
    if (this.heights.filter((h) => h != null).length < count) return;
    const need = Math.ceil(31 + 14 + this.heights.reduce((a, b) => a + b, 0));
    if (need !== shared("ada.spacesNeed")) setShared("ada.spacesNeed", need);
  }
}
