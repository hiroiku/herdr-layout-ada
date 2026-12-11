// Issue flow: the open issues of the repo you're in as a dependency graph, read left to
// right. A column per step: what was closed lately, what is being worked on, what can be
// started now, then what waits on something else (one column per blocker still open in
// its chain), so a blocker always sits to the left of what it blocks. A row per
// milestone, else per parent issue. An arrow runs from a blocker to what it blocks.
//
// Two layers. GitHub's (issues, their "blocked by", parents, milestones, the project's
// Status, linked pull requests): the same read the GitHub panel shows (see hub.js), made
// when the panel is shown and every few minutes after. This machine's, read locally: the
// repo's worktrees and the agents in its folders, which say what is being worked on
// before GitHub does.
//
// A click on an issue opens its page in the GitHub panel (Cmd-click: in the browser).
//
// The Project tab (props.mode "project") draws a GitHub project the repo is in instead:
// its open issues, from every repo it holds, and those closed lately. An issue is known
// by its repo and number ("owner/name#12"), since two repos can each have a #12.
import { View, div, svg, PathBuilder } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, panes, spaces, focused, exec, run, theme, layout, shared, setShared, settings, props, appHome, readTextFile, checking, openOverlay, closeOverlay, window as appWindow } from "herdr";
import { peek, claim, read, busy, fresh, whole, rev, peekProject, claimProject, readProject, withDone, STALE } from "./hub.js";

const LW = 216;       // the row label
const NH = 24;        // an issue's height
const VG = 3;         // between issues stacked in a cell
const HG = 6;         // between issues side by side in a cell
const SG = 36;        // between columns: where the arrows bend
const LP = 5;         // above and below a row's issues
const HEAD = 24;      // the column headings
const NW_MIN = 232, NW_MAX = 340;
const DONE_W = 0.62;  // a closed issue is drawn narrower: it is there to be noticed, not read
const TOP = 26;        // a row's label line when its issues all sit under its parents
const FOLD = 6;       // a row with more plain "ready" issues than this shows their count instead
const RANGES = [["Off", 0], ["1d", 86400], ["3d", 3 * 86400], ["7d", 7 * 86400]]; // how far back "Done" looks (Off: no Done column)
const SWITCH = { "ada-timeline": "Agents", "ada-issue-flow": "Issues" };
const tabName = (c) => (c.content?.props?.mode === "project" ? "Project" : SWITCH[c.content?.mod] ?? c.id);
const OPEN = "ada.openIssue"; // { repo, number, at }: the issue the GitHub panel is asked to show
const SHUT = "ada.flowShut"; // repo or project id -> the rows folded there (kept by the app across restarts)
const REMOTE = "ada.folderRemote"; // folder -> the remote's repo chosen for it in the GitHub panel

function alpha(c, a) {
  if (typeof c !== "string" || c[0] !== "#") return c;
  let h = c.slice(1);
  if (h.length === 3 || h.length === 4) h = h.split("").map((x) => x + x).join("");
  const hex = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  if (h.length === 6) return `#${h}${hex(a * 255)}`;
  if (h.length === 8) return `#${h.slice(0, 6)}${hex(parseInt(h.slice(6), 16) * a)}`;
  return c;
}

// The focused pane's folder, else the space's (as the Issues panel decides).
function location() {
  const space = spaces().find((s) => s.active), f = focused();
  const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder || null, on };
}
// The repo for a folder: the one it's in; else, when it holds repos, the one picked for
// it in the Issues panel, or its only one.
async function folderRepo(loc) {
  const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: loc.cwd, on: loc.on }).catch(() => null);
  if (top?.code === 0) return top.stdout.trim();
  const ls = await exec("sh", ["-c", 'for d in */; do [ -e "$d.git" ] && printf "%s\\n" "${d%/}"; done; true'], { cwd: loc.cwd, on: loc.on }).catch(() => null);
  const children = (ls?.stdout ?? "").split("\n").filter(Boolean);
  const want = (shared("ada.folderRepo") ?? {})[loc.cwd];
  const pick = children.includes(want) ? want : children.length === 1 ? children[0] : null;
  return pick ? `${loc.cwd}/${pick}` : null;
}

// The nodes from the root down to the first one `hit` accepts, or null.
function route(node, hit) {
  if (!node || typeof node !== "object") return null;
  if (hit(node)) return [node];
  for (const c of node.children ?? []) { const r = route(c, hit); if (r) return [node, ...r]; }
  return null;
}
// Whether that node is on screen: nothing above it hidden, every stack turned to it.
function shownTo(root, hit) {
  const path = route(root, hit);
  return Boolean(path) && path.every((n, i) => !n.hidden && (n.type !== "stack" || !path[i + 1] || (n.active ?? n.children?.[0]?.id) === path[i + 1].id));
}
function find(node, id) {
  if (!node || typeof node !== "object") return null;
  if (node.id === id) return node;
  for (const c of node.children ?? []) { const hit = find(c, id); if (hit) return hit; }
  return null;
}

// The issue numbers a branch names: "issues/3837-manual", "issue#3874", "fix/issue-3705-x";
// not the digits of a version ("release/v1.74") or of a word ("stage8").
function numbers(branch) {
  return [...String(branch ?? "").matchAll(/(?:^|[\/#_-])(\d{1,6})(?=$|[-_\/])/g)].map((m) => Number(m[1]));
}
// A title without the marks agents put before it (a spinner, a status glyph).
const plain = (v) => String(v ?? "").replace(/^[^\p{L}\p{N}]+/u, "").trim();
// A Status option as the GitHub panel draws it: the shape says where it is in the Status
// order (the first not started, the last done, any between under way), the colour is its own.
const statusLook = (options, id) => {
  const i = id ? options.findIndex((o) => o.id === id) : -1;
  if (i < 0) return null;
  return { shape: i === 0 ? "issue" : i === options.length - 1 ? "closed" : "progress", color: options[i].color };
};
const named = (t, c) => ({ GRAY: t.dim, BLUE: t.ansi4, GREEN: t.ansi2, YELLOW: t.ansi3, ORANGE: t.ansi3, RED: t.ansi1, PINK: t.ansi5, PURPLE: t.ansi5 })[c] ?? t.dim;
const statusOf = (x) => { for (const p of x.projectItems?.nodes ?? []) { const n = p?.fieldValueByName?.name; if (n) return n; } return null; };
// An issue's repo: its own when it says (a project's issues, a blocker), else `repo`.
const repoOf = (x, repo) => x?.repository?.nameWithOwner ?? /github\.com\/([^/]+\/[^/]+)\/issues\//.exec(x?.url ?? "")?.[1] ?? repo;
const keyOf = (x, repo) => `${repoOf(x, repo).toLowerCase()}#${x.number}`;
// The open projects a repo is in: what its read found, else asked for on their own.
const Q_LINKED = `query($owner:String!,$name:String!){repository(owner:$owner,name:$name){projectsV2(first:20){nodes{id title number closed open:items(first:0,query:"is:open"){totalCount}}}}}`;
const stageLabel = (id) => ({ done: "Done", prog: "In progress", ready: "Ready" })[id] ?? `Blocked · ${id.slice(1)} ${id === "w1" ? "step" : "steps"} away`;
const stageOrder = (id) => ({ done: 0, prog: 1, ready: 2 })[id] ?? 2 + Number(id.slice(1));
function ago(ms) {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export default class IssueFlow extends View {
  init(_props, cx) {
    const p = props();
    this.slot = { stack: p?.stack ?? null, id: p?.id ?? null }; // the stack this copy is a child of, for the switch
    this.overlay = p?.overlay ?? null;
    this.mode = p?.mode === "project" ? "project" : "repo";
    this.linked = {};           // repo -> { list, at, loading }: the projects it is in, when its read didn't say
    this.repo = null; this.dir = null; this.on = null;
    this.range = 86400;
    try { const v = localStorage.getItem("range"), r = Number(v); if (v != null && RANGES.some(([, sec]) => sec === r)) this.range = r; } catch {}
    this.local = { at: 0, trees: [], sessions: [], sig: "" };
    this.expanded = new Set();  // rows whose plain ready issues are listed
    this.hover = null;          // the issue under the pointer, when it has arrows
    this.size = null;
    if (checking()) return;
    this.tick(cx);
    cx.timer.every(1000, (cx) => this.tick(cx));
  }

  // Nothing is read while this copy isn't on screen (the other child of its stack, a
  // hidden panel, a window nobody sees).
  shown() {
    if (appWindow()?.visible === false) return false;
    const { stack, id } = this.slot;
    if (!stack) return true;
    const node = find(layout(), stack);
    return !node || (!node.hidden && (node.active ?? node.children?.[0]?.id) === id);
  }

  tick(cx) {
    if (!this.shown()) return;
    this.locate(cx);
    if (this.mode === "project") {
      const p = this.project(cx), e = p && peekProject(p.id);
      if (p && !busy(e)) this.load(cx); // asked every tick: the hub decides when to read (see take in hub.js)
    } else {
      const d = peek(this.repo);
      if (this.repo && !busy(d)) this.load(cx);
    }
    if (rev() !== this.rev) { this.rev = rev(); cx.notify(); } // the GitHub panel read it, or a page landed
    const sig = agents().map((a) => `${a.address}:${a.status}:${a.title}`).join(",");
    if (sig !== this.agentSig || Date.now() - this.local.at > 30000) { this.agentSig = sig; this.readLocal(cx); }
  }

  // The focused folder's GitHub repo: the remote chosen for it in the GitHub panel, else
  // origin, then upstream, then the first. A folder without one shows nothing, so what is
  // shown is always the git of the folder you're in.
  locate(cx) {
    const loc = location();
    const want = (shared(REMOTE) ?? {})[loc.cwd] ?? null;
    const key = JSON.stringify([loc, (shared("ada.folderRepo") ?? {})[loc.cwd] ?? null, want]);
    if (key === this.where) return;
    this.where = key;
    cx.spawn(async (cx) => {
      const dir = loc.cwd ? await folderRepo(loc) : null;
      const r = dir ? await exec("git", ["remote", "-v"], { cwd: dir, on: loc.on }).catch(() => null) : null;
      if (key !== this.where) return;
      const remotes = [];
      for (const line of (r?.stdout ?? "").split("\n")) {
        const m = /^(\S+)\s+\S*github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?\s/.exec(line);
        if (m && !remotes.some((x) => x.name === m[1])) remotes.push({ name: m[1], repo: `${m[2]}/${m[3]}` });
      }
      const by = (n) => remotes.find((x) => x.name === n)?.repo;
      const repo = (remotes.some((x) => x.repo === want) ? want : null) ?? by("origin") ?? by("upstream") ?? remotes[0]?.repo ?? null;
      this.note = repo ? null : !loc.cwd || !dir ? "This folder isn't a git repository" : "This folder's repo has no GitHub remote";
      if (repo === this.repo && dir === this.dir) return void cx.notify();
      Object.assign(this, { repo, dir: repo ? dir : null, on: loc.on });
      this.local = { at: 0, trees: [], sessions: [], sig: "" };
      this.hover = null;
      cx.notify();
    });
  }

  // Reads the repo, for this panel and the GitHub panel alike, unless one of them has it
  // already or is reading it now.
  load(cx, force = false) {
    if (this.mode === "project") {
      const p = this.project(cx);
      if (!p || !claimProject(p.id, force, this.range > 0)) return; // the closed ones only while Done is shown
      cx.notify();
      cx.spawn(async (cx) => { await readProject(p.id); cx.notify(); });
      return;
    }
    const repo = this.repo;
    if (!repo || !claim(repo, force)) return;
    cx.notify();
    cx.spawn(async (cx) => { await read(repo); cx.notify(); });
  }

  // The open projects the repo is in, or null while unknown. The repo's read lists them
  // when it has been made (the GitHub panel's, or the Issues tab's); else one small
  // request asks.
  projects(cx) {
    const repo = this.repo;
    if (!repo) return null;
    const d = peek(repo);
    if (d?.projects) return d.projects.filter((p) => p.linked); // the repo's read, even an old one: kept fresh by whoever shows the repo
    const c = this.linked[repo];
    if (!cx || (c && (c.loading || Date.now() - c.at < STALE))) return c?.list ?? null;
    this.linked[repo] = { list: c?.list ?? null, at: 0, loading: true };
    cx.spawn(async (cx) => {
      const [owner, name] = repo.split("/");
      const r = await exec("gh", ["api", "graphql", "-f", `query=${Q_LINKED}`, "-f", `owner=${owner}`, "-f", `name=${name}`]).catch(() => null);
      let list = null;
      try { list = JSON.parse(r.stdout).data.repository.projectsV2.nodes.filter((p) => p && !p.closed).map((p) => ({ id: p.id, title: p.title, number: p.number, open: p.open?.totalCount ?? null, linked: true })); } catch {}
      this.linked[repo] = { list: list ?? [], at: Date.now(), loading: false, error: list ? null : (r?.stderr ?? "").trim().split("\n").pop() || "gh failed" };
      cx.notify();
    });
    return c?.list ?? null;
  }
  // The project shown: the one picked for this repo, else the one with the most open items.
  project(cx) {
    const list = this.projects(cx);
    if (!list?.length) return null;
    let want = null;
    try { want = localStorage.getItem(`project:${this.repo}`); } catch {}
    return list.find((p) => p.id === want) ?? [...list].sort((a, b) => (b.open ?? 0) - (a.open ?? 0))[0];
  }

  // What this machine knows: the repo's worktrees (a branch names its issue) and the
  // agent sessions that ran in them, as the agent timeline last read them.
  readLocal(cx) {
    this.local.at = Date.now();
    const dir = this.dir, on = this.on;
    if (!dir) return;
    cx.spawn(async (cx) => {
      const r = await exec("git", ["worktree", "list", "--porcelain"], { cwd: dir, on }).catch(() => null);
      const trees = [];
      let cur = null;
      for (const line of (r?.stdout ?? "").split("\n")) {
        if (line.startsWith("worktree ")) trees.push((cur = { path: line.slice(9), branch: null }));
        else if (line.startsWith("branch ") && cur) cur.branch = line.slice(7).replace(/^refs\/heads\//, "");
      }
      let sessions = [];
      if (!on) {
        try {
          const c = JSON.parse((await readTextFile(`${appHome()}/data/agent-timeline/cache.json`)) || "{}");
          const since = Date.now() / 1000 - 7 * 86400;
          const inside = (p) => Boolean(p) && trees.some((t) => p === t.path || p.startsWith(`${t.path}/`));
          sessions = Object.values(c.files ?? {}).map((f) => f?.summary)
            .filter((s) => s && !s.parent && (s.last ?? 0) >= since && (inside(s.cwd) || inside(s.cwd0)))
            .map((s) => ({ title: s.title, branch: s.branch, last: s.last }))
            .sort((a, b) => b.last - a.last);
        } catch {}
      }
      if (dir !== this.dir) return;
      const sig = JSON.stringify([trees, sessions.map((s) => [s.title, s.branch])]);
      if (sig !== this.local.sig) { Object.assign(this.local, { trees, sessions, sig }); cx.notify(); }
    });
  }

  // issue key -> who is on it here: a worktree on its branch, a session that ran on
  // its branch in the last day, an agent open in a pane there. Branches name the numbers
  // of the repo they belong to.
  works() {
    const { trees, sessions } = this.local;
    const inside = (p) => Boolean(p) && trees.some((t) => p === t.path || p.startsWith(`${t.path}/`));
    const w = new Map(), here = (this.repo ?? "").toLowerCase();
    const at = (n) => { const k = `${here}#${n}`; if (!w.has(k)) w.set(k, { tree: null, session: null, agent: null }); return w.get(k); };
    for (const t of trees) for (const n of numbers(t.branch)) at(n).tree = t;
    const recent = Date.now() / 1000 - 86400;
    for (const s of sessions) if ((s.last ?? 0) >= recent) for (const n of numbers(s.branch)) { const x = at(n); if (!x.session) x.session = s; }
    const pane = new Map(panes().map((p) => [p.pane, p]));
    const urgency = { blocked: 0, done: 1, working: 2, idle: 3 };
    for (const a of agents()) {
      const p = pane.get(a.pane), title = plain(a.title);
      const ns = new Set(inside(p?.cwd) ? numbers(p.branch) : []);
      const s = title && inside(p?.cwd) ? sessions.find((x) => x.title && (plain(x.title) === title || title.startsWith(plain(x.title)))) : null;
      for (const n of numbers(s?.branch)) ns.add(n);
      for (const n of ns) { const x = at(n); if (!x.agent || (urgency[a.status] ?? 9) < (urgency[x.agent.status] ?? 9)) x.agent = a; }
    }
    return w;
  }

  // Everything the picture needs: which issues are drawn, in which row and column, where
  // each sits and which arrows join them.
  // The issues drawn: { open, closed, status(x) }, or null until they are all read (a
  // graph of some of them would show blockers as missing).
  source() {
    const since = Date.now() - this.range * 1000, recent = (x) => this.range > 0 && x.closedAt && Date.parse(x.closedAt) >= since;
    if (this.mode === "project") {
      const p = this.project(), e = p && peekProject(p.id);
      if (!e?.data || e.partial || (!e.done && this.range > 0)) return null;
      const items = e.data.items.filter((it) => it.content?.__typename === "Issue" && it.content.state === "OPEN");
      const st = new Map(items.map((it) => [keyOf(it.content, this.repo), it.fieldValueByName ?? null]));
      const options = e.data.field?.options ?? [];
      return { open: items.map((it) => it.content), closed: (e.done ?? []).filter(recent), status: (x, k) => st.get(k)?.name ?? null, look: (x, k) => statusLook(options, st.get(k)?.optionId) };
    }
    const d = peek(this.repo);
    if (!whole(d)) return null;
    const optionsOf = new Map((d.projects ?? []).filter((p) => p.options).map((p) => [p.id, p.options]));
    const look = (x) => { for (const it of x.projectItems?.nodes ?? []) { const v = it?.fieldValueByName; if (v?.optionId) return statusLook(optionsOf.get(it.project?.id) ?? [], v.optionId); } return null; };
    return { open: d.open, closed: d.closed.issues.filter(recent), status: (x) => statusOf(x), look };
  }

  build() {
    const src0 = this.repo ? this.source() : null;
    if (!src0) return null;
    const { open, closed } = src0, key = (x) => keyOf(x, this.repo);
    const by = new Map();
    for (const x of [...closed, ...open]) by.set(key(x), x);
    const works = this.works();
    // Several repos on screen: every issue and every row says which repo it is from.
    const repos = new Set([...by.values()].map((x) => repoOf(x, this.repo).toLowerCase()));
    const many = repos.size > 1 || !repos.has(this.repo.toLowerCase());

    // Arrows: blocker -> blocked, for blockers still open or closed within the range.
    const edges = [], ins = new Map(), outs = new Map(), ext = new Map();
    const push = (m, k, v) => { if (!m.has(k)) m.set(k, []); m.get(k).push(v); };
    for (const x of open) for (const b of x.blockedBy?.nodes ?? []) {
      const kx = key(x), kb = keyOf(b, repoOf(x, this.repo)), src = by.get(kb);
      if (src) { edges.push({ from: kb, to: kx, done: src.state !== "OPEN" }); push(ins, kx, kb); push(outs, kb, kx); }
      else if (b.state === "OPEN") push(ext, kx, b);
    }
    // How many blockers deep an issue is: 0 can be started.
    const memo = new Map();
    const rank = (n, seen = new Set()) => {
      if (memo.has(n)) return memo.get(n);
      if (seen.has(n)) return 0;
      seen.add(n);
      let r = ext.has(n) ? 1 : 0;
      for (const b of ins.get(n) ?? []) if (by.get(b)?.state === "OPEN") r = Math.max(r, 1 + rank(b, seen));
      memo.set(n, r);
      return r;
    };
    const info = new Map();
    for (const x of [...closed, ...open]) {
      const k = key(x), isOpen = x.state === "OPEN", status = src0.status(x, k), work = works.get(k) ?? null;
      const prs = x.closedByPullRequestsReferences?.nodes ?? [];
      const prog = isOpen && (/progress|doing|review|作業中|進行中|対応中|レビュー/i.test(status ?? "") || prs.length > 0 || Boolean(work));
      const r = isOpen ? rank(k) : 0;
      const unblocks = (outs.get(k) ?? []).filter((n) => by.get(n)?.state === "OPEN").length;
      const name = repoOf(x, this.repo), short = many ? name.split("/")[1] : "";
      info.set(k, {
        x, k, repo: name, short, tag: `${short}#${x.number}`, status, look: isOpen ? src0.look(x, k) : null, work, prs, prog, unblocks, linked: ins.has(k) || outs.has(k) || ext.has(k),
        stage: !isOpen ? "done" : r > 0 ? `w${r}` : prog ? "prog" : "ready",
      });
    }

    // Rows: a milestone (its own, else the nearest parent's above it), else the topmost
    // parent, else the rest. (A milestone is a repo's, but one name in several repos is one
    // row: the same step.) Inside a row, a parent with children there is a sub-row of its own.
    const pk = (p, child) => keyOf(p, repoOf(child, this.repo));
    const up = (x) => (x.parent ? by.get(pk(x.parent, x)) ?? null : null);
    const msOf = (x) => { for (let c = x, i = 0; c && i < 8; c = up(c), i++) if (c.milestone) return c.milestone; return null; };
    const rootOf = (x) => { let c = x, p = x.parent ?? null; for (let i = 0; p && by.get(pk(p, c))?.parent && i < 8; i++) { c = by.get(pk(p, c)); p = c.parent; } return p ? { p, k: pk(p, c) } : null; };
    const heads = new Set();
    for (const x of by.values()) if (!msOf(x) && x.parent) heads.add(rootOf(x).k);
    const lanes = new Map(), laneOf = new Map();
    const lane = (x) => {
      const ms = msOf(x);
      const root = ms ? null : x.parent ? rootOf(x) : heads.has(key(x)) ? { p: x, k: key(x) } : null;
      const lk = ms ? `m:${ms.title}` : root ? `p:${root.k}` : "rest";
      if (!lanes.has(lk)) {
        const head = root ? by.get(root.k) ?? root.p : null;
        lanes.set(lk, {
          key: lk, items: [], plain: [], backlog: 0, repos: new Set(), subs: new Map(),
          type: ms ? "ms" : root ? "parent" : "rest",
          title: ms ? ms.title : root ? head.title : "No milestone or parent",
          due: ms?.dueOn ?? null, number: root?.p.number ?? null, hk: root?.k ?? null, head,
          tag: root ? `#${root.p.number}` : null, repo: root ? repoOf(head, repoOf(x, this.repo)) : null,
        });
      }
      laneOf.set(key(x), lk);
      return lanes.get(lk);
    };
    for (const x of by.values()) lane(x);
    // The sub-row an issue sits in: its topmost ancestor in the same row (the row's own head aside).
    const groupOf = (x, l) => {
      let g = null;
      for (let c = up(x), i = 0; c && i < 8; c = up(c), i++) { const kc = key(c); if (kc === l.hk || laneOf.get(kc) !== l.key) break; g = kc; }
      return g;
    };
    const groupHeads = new Set();
    for (const x of by.values()) { const g = groupOf(x, lanes.get(laneOf.get(key(x)))); if (g) groupHeads.add(g); }
    const sub = (l, gk) => {
      if (!l.subs.has(gk ?? "")) l.subs.set(gk ?? "", { key: `${l.key}>${gk ?? ""}`, gk, head: gk ? info.get(gk) : null, items: [], plain: [], backlog: 0 });
      return l.subs.get(gk ?? "");
    };
    const n = { done: 0, prog: 0, ready: 0, blocked: 0, backlog: 0 };
    for (const x of by.values()) {
      const l = lanes.get(laneOf.get(key(x))), i = info.get(key(x)), isHead = l.type === "parent" && l.hk === i.k;
      const gh = groupHeads.has(i.k), sb = sub(l, gh ? i.k : groupOf(x, l));
      if (many) l.repos.add(repoOf(x, this.repo).split("/")[1]);
      const backlog = /backlog/i.test(i.status ?? "");
      if (i.stage === "done") n.done++; else if (i.stage === "prog") n.prog++; else if (i.stage !== "ready") n.blocked++;
      if (i.stage !== "ready" || i.linked) { l.items.push(i); sb.items.push(i); }
      else if (isHead || gh) continue;    // a parent with nothing of its own to say is its row's label
      else if (backlog) { l.backlog++; sb.backlog++; n.backlog++; }
      else { l.plain.push(i); sb.plain.push(i); n.ready++; }
      if (i.stage === "ready" && i.linked) n.ready++;
    }
    const natural = (a, b) => String(a).localeCompare(String(b), undefined, { numeric: true });
    const rows = [...lanes.values()].filter((l) => l.items.length || l.plain.length).map((l) => {
      l.active = l.items.some((i) => i.stage === "prog") ? 0 : l.items.some((i) => i.stage !== "done") ? 1 : l.items.length ? 2 : 3;
      return l;
    }).sort((a, b) => a.active - b.active || ["ms", "parent", "rest"].indexOf(a.type) - ["ms", "parent", "rest"].indexOf(b.type)
      || (a.type === "ms" ? natural(a.due ?? "9", b.due ?? "9") || natural(a.title, b.title) : (a.number ?? 0) - (b.number ?? 0)));

    // Cells: a sub-row's issues in each column. Inside one, what an arrow reaches comes
    // first and what an arrow leaves comes last, so arrows cross as little as they can.
    const urgency = { blocked: 0, done: 1, working: 2, idle: 3 };
    const order = (a, b) => (ins.has(a.k) ? 0 : outs.has(a.k) ? 2 : 1) - (ins.has(b.k) ? 0 : outs.has(b.k) ? 2 : 1)
      || (a.stage === "done" ? Date.parse(b.x.closedAt) - Date.parse(a.x.closedAt) : 0)
      || (urgency[a.work?.agent?.status] ?? 9) - (urgency[b.work?.agent?.status] ?? 9)
      || b.unblocks - a.unblocks || a.k.localeCompare(b.k, undefined, { numeric: true });
    const used = new Set(["prog", "ready"]);
    const shut = new Set((shared(SHUT) ?? {})[this.scope()] ?? []);
    for (const l of rows) {
      l.shut = shut.has(l.key); // folded: its label only
      // The row's own issues first, then each parent's, in number order; empty ones dropped.
      l.list = [...l.subs.values()].filter((sb) => sb.items.length || sb.plain.length)
        .sort((a, b) => (a.gk ? 1 : 0) - (b.gk ? 1 : 0) || natural(a.gk ?? "", b.gk ?? ""));
      if (l.shut) { l.list = []; continue; }
      for (const sb of l.list) {
        sb.cells = new Map();
        sb.folded = sb.plain.length > FOLD && !this.expanded.has(sb.key);
        const add = (stage, item) => { used.add(stage); if (!sb.cells.has(stage)) sb.cells.set(stage, []); sb.cells.get(stage).push(item); };
        for (const i of [...sb.items, ...(sb.folded ? [] : sb.plain)].sort(order)) add(i.stage, i);
        if (sb.folded) add("ready", { chip: "more", lane: sb });
        else if (sb.plain.length > FOLD) add("ready", { chip: "less", lane: sb });
        // the chip goes before whatever an arrow leaves
        const ready = sb.cells.get("ready");
        if (ready?.at(-1)?.chip) { const c = ready.pop(), at = ready.findIndex((i) => !ins.has(i.k) && outs.has(i.k)); ready.splice(at < 0 ? ready.length : at, 0, c); }
      }
    }
    const stages = [...used].sort((a, b) => stageOrder(a) - stageOrder(b)).map((id) => ({ id, slots: 1, count: rows.reduce((s, l) => s + l.list.reduce((t, sb) => t + (sb.cells.get(id)?.filter((i) => !i.chip).length ?? 0), 0), 0) }));

    // Sizes. The panel is wide and short, so a crowded cell spreads sideways: columns
    // gain room for more issues side by side until the rows fit the height or the
    // width runs out.
    const zoom = Number(settings()?.zoom) || 1;
    const vw = Math.max(480, (this.size?.width ?? 1400) / zoom - 2), vh = Math.max(60, (this.size?.height ?? 240) / zoom - 2 - 38 - HEAD);
    const k = stages.length, room = vw - LW - 24 - SG * (k - 1) + HG * k;
    for (const s of stages) s.wt = s.id === "done" ? DONE_W : 1;
    const subRows = (sb) => Math.max(1, ...stages.map((s) => Math.ceil((sb.cells.get(s.id)?.length ?? 0) / s.slots)));
    const subH = (sb) => subRows(sb) * (NH + VG) - VG + 2 * LP;
    // A row whose issues all sit under its parents: its label alone, on a short line of its own.
    const topH = (l) => (l.shut || !l.list.length ? NH + 2 * LP : l.list[0].gk ? TOP : 0);
    const height = () => rows.reduce((h, l) => h + topH(l) + l.list.reduce((t, sb) => t + subH(sb), 0) + 1, 0);
    const subs = rows.flatMap((l) => l.list);
    const least = () => stages.reduce((w, s) => w + s.slots * (s.wt * NW_MIN + HG), 0); // the width the columns need at their narrowest
    for (let i = 0; i < 64 && height() > vh; i++) {
      const [worst, deep] = stages.map((s) => [s, Math.max(0, ...subs.map((sb) => Math.ceil((sb.cells.get(s.id)?.length ?? 0) / s.slots)))]).sort((a, b) => b[1] - a[1])[0];
      if (deep <= 1 || least() + worst.wt * NW_MIN + HG > room) break;
      worst.slots++;
    }
    const total = stages.reduce((s, x) => s + x.slots, 0), weight = stages.reduce((s, x) => s + x.slots * x.wt, 0);
    const NW = Math.max(NW_MIN, Math.min(NW_MAX, Math.floor((room - HG * total) / weight)));
    let cursor = LW + 12;
    for (const s of stages) { s.nw = Math.round(NW * s.wt); s.x = cursor; s.w = s.slots * (s.nw + HG) - HG; cursor += s.w + SG; }
    const CW = Math.max(vw, cursor - SG + 12);
    const pos = new Map(), nodes = [];
    let y = 0;
    for (const l of rows) {
      l.y = y;
      l.top = topH(l);
      let sy = y + l.top;
      for (const sb of l.list) {
        sb.y = sy; sb.h = subH(sb);
        for (const s of stages) (sb.cells.get(s.id) ?? []).forEach((i, idx) => {
          const at = { x: s.x + (idx % s.slots) * (s.nw + HG), y: sy + LP + Math.floor(idx / s.slots) * (NH + VG), w: s.nw, row: sy };
          nodes.push({ ...at, i });
          if (!i.chip) pos.set(i.k, at);
        });
        sy += sb.h;
      }
      l.h = sy - y + 1;
      y += l.h;
    }
    const CH = Math.max(y, 1);
    // Who an issue's arrows lead to and from, however far: lit together under the pointer.
    const chain = (start) => {
      const seen = new Set([start]);
      const walk = (m, v) => { for (const w of m.get(v) ?? []) if (!seen.has(w)) { seen.add(w); walk(m, w); } };
      walk(ins, start); walk(outs, start);
      return seen;
    };
    const tagOf = (k) => info.get(k)?.tag ?? `#${k.split("#").pop()}`;
    return { rows, stages, nodes, pos, tagOf, edges: edges.filter((e) => pos.has(e.from) && pos.has(e.to)), ins, outs, ext, NW, CW, CH, n, lit: this.hover != null && pos.has(this.hover) ? chain(this.hover) : null };
  }

  // --- look ---

  arrows(t, g) {
    const px = (v) => `${((100 * v) / g.CW).toFixed(4)}%`, py = (v) => `${((100 * v) / g.CH).toFixed(4)}%`;
    const out = [];
    for (const e of g.edges) {
      const a = g.pos.get(e.from), b = g.pos.get(e.to);
      const x1 = a.x + a.w, y1 = a.y + NH / 2, x2 = b.x - 1, y2 = b.y + NH / 2;
      if (x2 <= x1) continue;
      const on = g.lit ? g.lit.has(e.from) && g.lit.has(e.to) : false;
      const c = on ? t.accent : alpha(e.done ? t.dim : t.muted, g.lit ? 0.18 : e.done ? 0.45 : 0.7);
      // Straight along the blocker's line, then one bend in the gap before what it blocks.
      // An issue in the way on that line (a column skipped): up into the row's top margin
      // first, so the line runs above the issues between and is not read as passing through them.
      const bend = Math.max(x1, x2 - SG);
      const over = g.nodes.some((nd) => nd.x < bend && nd.x + nd.w > x1 + 1 && nd.y < y1 && nd.y + NH > y1);
      const yr = over ? a.row + 2.5 : y1, r = 7;
      let p = PathBuilder.stroke(on ? 1.6 : 1.2).move_to(px(x1), py(y1));
      if (over) p = p.cubic_bezier_to(px(x1 + r), py(yr), px(x1 + r * 0.6), py(y1), px(x1 + r * 0.4), py(yr));
      if (bend > x1 + (over ? r : 0)) p = p.line_to(px(bend), py(yr));
      p = p.cubic_bezier_to(px(x2 - 5), py(y2), px(bend + (x2 - bend) * 0.55), py(yr), px(x2 - (x2 - bend) * 0.55), py(y2));
      if (e.done) p = p.dash_array([3, 3]);
      out.push(window.paint_path(p.build(), c).absolute().top(0).left(0).w(g.CW).h(g.CH));
      const head = PathBuilder.fill().add_polygon([[px(x2), py(y2)], [px(x2 - 6), py(y2 - 3.5)], [px(x2 - 6), py(y2 + 3.5)]], true).build();
      out.push(window.paint_path(head, c).absolute().top(0).left(0).w(g.CW).h(g.CH));
    }
    return out;
  }

  node(t, g, nd) {
    const i = nd.i;
    if (i.chip) {
      const more = i.chip === "more", l = i.lane;
      return h_flex().id(`chip-${l.key}`).absolute().left(nd.x).top(nd.y).w(nd.w).h(NH).px(8).gap(5).items_center().rounded(6)
        .border_1().border_dashed().border_color(alpha(t.border, 0.9)).text_size(11).text_color(t.muted).cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => { more ? this.expanded.add(l.key) : this.expanded.delete(l.key); cx.notify(); })
        .child(svg(`mods/workspace-chrome/chevron-${more ? "right" : "down"}.svg`).size(10).flex_none())
        .child(more ? `${l.plain.length} ready` : "Show less");
    }
    const x = i.x, num = i.k, wait = i.stage[0] === "w", work = i.work, agent = work?.agent ?? null;
    const green = t.working ?? t.ansi2;
    const look = i.stage === "done" ? { tint: null, border: alpha(t.border, 0.55), fg: t.dim, icon: x.stateReason === "NOT_PLANNED" ? "skipped" : "closed", ic: x.stateReason === "NOT_PLANNED" ? t.dim : t.ansi5 }
      : i.stage === "prog" ? { tint: alpha(green, 0.1), border: alpha(green, 0.5), fg: t.foreground, icon: "progress", ic: green }
      : wait ? { tint: null, border: alpha(t.border, 0.8), fg: t.muted, icon: "issue", ic: t.dim }
      : { tint: t.surface, border: i.unblocks ? alpha(t.accent, 0.75) : t.border, fg: t.foreground, icon: "issue", ic: t.ansi2 };
    // An open issue's icon is its Status, as on the Project tab of the GitHub panel; none set: the stage's.
    if (i.look) { look.icon = i.look.shape; look.ic = named(t, i.look.color); }
    const dim = g.lit && !g.lit.has(num), ask = shared(OPEN), picked = ask?.number === x.number && ask.repo?.toLowerCase() === i.repo.toLowerCase() && this.panelUp;
    const lit = g.lit?.has(num);
    const tip = [
      `${i.repo}#${x.number} ${x.title}`,
      [i.status, (x.assignees?.nodes ?? []).map((a) => `@${a.login}`).join(" "), i.prs.length ? `PR ${i.prs.map((p) => `#${p.number}`).join(" ")}` : "",
        x.subIssuesSummary?.total ? `${x.subIssuesSummary.completed}/${x.subIssuesSummary.total} sub-issues` : ""].filter(Boolean).join(" · "),
      (g.ins.get(num) ?? []).length || g.ext.has(num) ? `Blocked by ${[...(g.ins.get(num) ?? []).map(g.tagOf), ...(g.ext.get(num) ?? []).map((b) => `${b.repository?.nameWithOwner ?? ""}#${b.number}`)].join(" ")}` : "",
      (g.outs.get(num) ?? []).length ? `Blocks ${(g.outs.get(num) ?? []).map(g.tagOf).join(" ")}` : "",
      agent ? `Agent: ${agent.pane_name ?? plain(agent.title)} (${agent.status})` : work?.tree ? `Worktree on ${work.tree.branch}` : work?.session ? `Last session on ${work.session.branch}, ${ago(work.session.last * 1000)}` : "",
      i.stage === "done" && x.closedAt ? `Closed ${ago(Date.parse(x.closedAt))}` : "",
    ].filter(Boolean).join("\n");
    const badge = (el) => el.flex_none().text_size(10).text_color(t.dim);
    return div().id(`n-${num}`).absolute().left(nd.x).top(nd.y).w(nd.w).h(NH).rounded(6).bg(t.background).cursor_pointer()
      .when(dim, (el) => el.opacity(0.35))
      .on_hover((over, cx) => {
        if (!i.linked) return;
        const next = over ? num : this.hover === num ? null : this.hover;
        if (next !== this.hover) { this.hover = next; cx.notify(); }
      })
      .on_click((e) => this.reveal(i.repo, x.number, x.url, e))
      .tooltip(tip)
      .child(h_flex().size_full().pl(7).pr(6).gap(5).items_center().rounded(6).border_1().border_color(lit || picked ? t.accent : look.border)
        .when(wait && !picked, (el) => el.border_dashed())
        .when(Boolean(look.tint) && !picked, (el) => el.bg(look.tint))
        .when(Boolean(picked), (el) => el.bg(alpha(t.accent, 0.16)))
        .hover((s) => s.bg(t.hover))
        .child(svg(`mods/ada-github/${look.icon}.svg`).size(11).flex_none().text_color(look.ic))
        .child(h_flex().flex_none().items_center().text_size(10.5).text_color(t.dim)
          // the repo in the number's size (mixed sizes sit at different heights), only fainter
          .when(Boolean(i.short), (el) => el.child(div().opacity(0.6).child(i.short)))
          .child(`#${x.number}`))
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(look.fg).child(x.title))
        .when(i.unblocks > 0 && i.stage !== "done", (el) => el.child(badge(div()).text_color(t.accent).font_medium().child(`→${i.unblocks}`)))
        .when(g.ext.has(num), (el) => el.child(badge(div()).text_color(t.blocked).child("ext")))
        .when(x.subIssuesSummary?.total > 0, (el) => el.child(badge(div()).child(`${x.subIssuesSummary.completed}/${x.subIssuesSummary.total}`)))
        .when(i.prs.length > 0, (el) => el.child(svg("mods/ada-github/pr.svg").size(10).flex_none().text_color(t.muted)))
        .when(!agent && Boolean(work?.tree || work?.session), (el) => el.child(svg("mods/workspace-chrome/git-branch.svg").size(10).flex_none().text_color(t.muted)))
        .when(Boolean(agent), (el) => el.child(h_flex().id(`agent-${num}`).flex_none().max_w(96).h(16).px(5).gap(4).items_center().rounded(8)
          .bg(alpha(t[agent.status] ?? t.dim, 0.16)).text_size(10).text_color(t[agent.status] ?? t.dim).hover((s) => s.bg(alpha(t[agent.status] ?? t.dim, 0.3)))
          .on_click((_e, cx) => { cx.stop_propagation(); run("pane.focus", { pane: agent.pane }); })
          .child(div().size(5).flex_none().rounded(3).bg(t[agent.status] ?? t.dim))
          .child(div().min_w(0).truncate().child(agent.pane_name ?? plain(agent.title))))));
  }

  // Opens an issue's page in the GitHub panel: asks it through shared state, then brings
  // it forward (its panel shown, each stack on the way turned to it). Over the window,
  // this view closes so the page can be seen. Cmd-click, or a layout without the GitHub
  // panel: the browser.
  reveal(repo, number, url, e) {
    const path = route(layout(), (n) => n.content?.mod === "ada-github");
    if (e?.modifiers?.platform || !path) return void exec("open", [url]).catch(() => null);
    setShared(OPEN, { repo, number, at: Date.now() });
    path.forEach((n, i) => {
      if (n.hidden) run("layout.show", { id: n.id });
      if (n.type === "stack" && path[i + 1]) run("layout.select", { stack: n.id, child: path[i + 1].id });
    });
    if (!this.slot.stack) this.close();
  }
  // Over the window: closes. In its place: opens large over the window, as the same tab.
  close() { if (this.overlay) closeOverlay(this.overlay); else run("mod.open", { name: "ada-issue-flow" }); }
  enlarge() {
    if (this.mode === "project") openOverlay({ mod: "ada-issue-flow", props: { mode: "project" }, kind: "dialog", width: 1700, height: 900 });
    else run("mod.open", { name: "ada-issue-flow" });
  }

  // Where folded rows are kept: per repo, or per project on the Project tab.
  scope() { return this.mode === "project" ? this.project()?.id ?? "" : this.repo ?? ""; }
  fold(l) {
    const all = { ...(shared(SHUT) ?? {}) }, scope = this.scope(), keys = new Set(all[scope] ?? []);
    keys.has(l.key) ? keys.delete(l.key) : keys.add(l.key);
    all[scope] = [...keys];
    if (!keys.size) delete all[scope];
    setShared(SHUT, all);
  }

  label(t, l) {
    const sum = l.head?.subIssuesSummary, open = l.items.filter((i) => i.stage !== "done").length + l.plain.length;
    const url = l.type === "parent" ? l.head?.url ?? `https://github.com/${l.repo}/issues/${l.number}` : null;
    return h_flex().id(`lane-${l.key}`).absolute().left(0).top(l.y).w(LW).h(l.top || NH + 2 * LP).pl(4).pr(10).gap(4).items_center().text_size(11)
      .child(div().id(`fold-${l.key}`).size(16).flex_none().flex().items_center().justify_center().rounded(4).cursor_pointer().text_color(t.dim)
        .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(l.shut ? "Unfold" : "Fold")
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); this.fold(l); cx.notify(); })
        .child(svg(`mods/workspace-chrome/chevron-${l.shut ? "right" : "down"}.svg`).size(10)))
      .when(Boolean(url), (el) => el.cursor_pointer().on_click((e) => this.reveal(l.repo, l.number, url, e)))
      .tooltip(l.type === "parent" ? `${l.repo}#${l.number} ${l.title}` : l.type === "ms" ? `Milestone ${l.title}${l.repos.size ? ` in ${[...l.repos].join(", ")}` : ""}${l.due ? `, due ${l.due.slice(0, 10)}` : ""}` : "Issues with no milestone and no parent")
      .child(svg(l.type === "ms" ? "mods/ada-github/milestone.svg" : l.type === "parent" ? "mods/ada-github/tree.svg" : "mods/ada-github/nostatus.svg").size(11).flex_none().text_color(t.dim))
      .child(v_flex().flex_1().min_w(0)
        .child(div().min_w(0).truncate().text_color(l.active < 2 ? t.foreground : t.muted).when(l.active < 2, (el) => el.font_medium()).child(l.type === "parent" ? `${l.tag} ${l.title}` : l.title))
        // Several repos on screen: the repos the row's issues are from, small and faint.
        .when(l.repos.size > 0, (el) => el.child(div().min_w(0).truncate().text_size(9.5).text_color(t.dim).opacity(0.8).child([...l.repos].sort().join(", ")))))
      .child(div().flex_none().text_size(10).text_color(t.dim).child(sum?.total ? `${sum.completed}/${sum.total}` : `${open} open`));
  }

  // A parent's sub-row inside a row: a branch off the row's icon, then the parent itself.
  nest(t, g, l) {
    const out = [], X = 29, mid = (sb) => sb.y + (NH + 2 * LP) / 2;
    let from = l.y + (l.top || NH + 2 * LP) / 2 + 7;
    for (const sb of l.list) {
      if (!sb.gk) continue;
      const i = sb.head, x = i.x, sum = x.subIssuesSummary, done = x.state !== "OPEN";
      out.push(div().absolute().left(X).top(from).w(8).h(mid(sb) - from).border_l_1().border_b_1().border_color(alpha(t.border, 1)).rounded_bl(4));
      if (sb !== l.list[0]) out.push(div().absolute().left(X + 11).top(sb.y).w(g.CW - X - 11).h(1).bg(alpha(t.border, 0.22))); // between sub-rows only
      out.push(h_flex().id(`sub-${sb.key}`).absolute().left(X + 11).top(sb.y).w(LW - X - 11).h(NH + 2 * LP).pr(10).gap(4).items_center().text_size(11).cursor_pointer()
        .on_click((e) => this.reveal(i.repo, x.number, x.url, e))
        .tooltip(`${i.repo}#${x.number} ${x.title}${sum?.total ? `\n${sum.completed}/${sum.total} sub-issues` : ""}`)
        .child(div().flex_none().text_size(10).text_color(t.dim).child(i.tag))
        .child(div().flex_1().min_w(0).truncate().text_color(done ? t.dim : t.muted).hover((s) => s.text_color(t.foreground)).child(x.title))
        .when(sum?.total > 0, (el) => el.child(div().flex_none().text_size(10).text_color(t.dim).child(`${sum.completed}/${sum.total}`))));
      from = mid(sb);
    }
    return out;
  }

  chip(t, id, label, on, fn) {
    return div().id(id).h(20).px(8).flex().items_center().rounded(5).text_size(11).cursor_pointer()
      .when(on, (el) => el.bg(t.raised).text_color(t.foreground)).when(!on, (el) => el.text_color(t.dim).hover((s) => s.text_color(t.foreground)))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { fn(cx); cx.notify(); }).child(label);
  }

  // The stack's children as a switch: this panel and the ones it shares its place with.
  switcher(t) {
    const node = this.slot.stack ? find(layout(), this.slot.stack) : null;
    if (!node?.children?.length) return null;
    const active = node.active ?? node.children[0].id;
    return h_flex().gap(2).p(2).rounded(7).border_1().border_color(t.border).children(node.children.map((c) =>
      this.chip(t, `switch-${c.id}`, tabName(c), c.id === active, () => run("layout.select", { stack: this.slot.stack, child: c.id }))));
  }

  render(cx) {
    const t = theme(), proj = this.mode === "project", p = proj ? this.project(cx) : null;
    const d = proj ? peekProject(p?.id) : peek(this.repo), g = this.build(), reading = busy(d);
    const list = proj ? this.projects(cx) : null;
    this.panelUp = shownTo(layout(), (n) => n.content?.mod === "ada-github"); // its open issue is marked only while it can be seen
    const count = (label, n, c) => h_flex().gap(3).child(label).child(div().text_color(c).font_semibold().child(String(n)));
    const message = !this.repo ? this.note ?? "Looking for the repo…"
      : proj && !list ? "Looking for the repo's projects…" : proj && !list.length ? `${this.repo} is in no open project`
      : d?.error && !g ? d.error : !g ? (proj ? "Reading the project…" : "Reading issues…") : !g.nodes.length ? "No open issues" : null;
    return v_flex().id("issue-flow").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(12)
      .on_size_change((size, cx) => { this.size = size; cx.notify(); })
      .child(h_flex().h(38).flex_none().px(12).gap(10).items_center().border_b(1).border_color(t.border)
        .child(this.switcher(t) ?? div().text_size(12.5).font_semibold().child("Issue flow"))
        .child(div().flex_none().text_size(11.5).text_color(t.muted).child(this.repo ?? ""))
        // The projects the repo is in: the one shown, and the others to switch to.
        .when(proj && list?.length > 0, (el) => el.child(list.length === 1 ? div().flex_none().text_size(11.5).text_color(t.foreground).font_medium().child(list[0].title)
          : h_flex().flex_none().gap(2).p(2).rounded(7).border_1().border_color(t.border).children(list.map((x) =>
            this.chip(t, `proj-${x.id}`, x.title, x.id === p?.id, (cx) => { try { localStorage.setItem(`project:${this.repo}`, x.id); } catch {} this.load(cx); })))))
        .when(Boolean(g), (el) => el.child(h_flex().gap(8).text_size(11).text_color(t.dim)
          .child(count("in progress", g.n.prog, t.working ?? t.ansi2)).child(count("ready", g.n.ready, t.foreground))
          .child(count("blocked", g.n.blocked, t.blocked)).child(count("backlog", g.n.backlog, t.muted))
          .tooltip("Ready: open, nothing open blocks it, nobody is on it, not in Backlog. Backlog issues are left out of the graph unless something depends on them.")))
        .child(div().flex_1())
        .when(Boolean(d?.error) && Boolean(g), (el) => el.child(div().min_w(0).truncate().text_size(11).text_color(t.blocked).child(d.error)))
        .when(reading, (el) => el.child(h_flex().gap(5).items_center().text_size(11).text_color(t.dim)
          .child(svg("mods/workspace-chrome/spinner.svg").size(11).spin(900)).child(proj ? "Reading the project…" : "Reading issues…")))
        .when(Boolean(d?.at) && !reading, (el) => el.child(div().text_size(11).text_color(t.dim).child(`read ${ago(d.at)}`)))
        .child(div().id("flow-refresh").size(22).flex().items_center().justify_center().rounded(5).cursor_pointer().text_color(t.dim)
          .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(proj ? "Read the project again" : "Read the issues again")
          .on_click((_e, cx) => { if (this.repo) { this.local.at = 0; this.load(cx, true); } })
          .child(svg("mods/ada-github/refresh.svg").size(12)))
        .child(div().id("flow-expand").size(22).flex().items_center().justify_center().rounded(5).cursor_pointer().text_color(t.dim)
          .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(this.slot.stack ? "Open the graph large, over the window" : "Close")
          .on_click(() => (this.slot.stack ? this.enlarge() : this.close()))
          .child(svg(this.slot.stack ? "mods/pane/zoom.svg" : "mods/pane/close.svg").size(12)))
        .child(h_flex().gap(4).items_center().text_size(11).text_color(t.dim).child("done in")
          .child(h_flex().gap(2).p(2).rounded(7).border_1().border_color(t.border)
            .children(RANGES.map(([label, sec]) => this.chip(t, `range-${label}`, label, this.range === sec, () => { this.range = sec; try { localStorage.setItem("range", String(sec)); } catch {} }))))))
      .when(Boolean(message), (el) => el.child(div().p(12).text_size(12).text_color(d?.error && !g ? t.blocked : t.dim).child(message)))
      .when(!message, (el) => el.child(div().id("flow-x").flex_1().min_h(0).overflow_x_scroll()
        .child(v_flex().w(g.CW).h_full().min_h(0)
          .child(div().relative().w(g.CW).h(HEAD).flex_none().border_b(1).border_color(alpha(t.border, 0.6))
            .children(g.stages.map((s) => h_flex().absolute().left(s.x).top(0).h(HEAD).gap(5).items_center().text_size(10.5).text_color(t.dim).whitespace_nowrap()
              .child(div().font_medium().text_color(s.id === "ready" ? t.foreground : t.muted).child(stageLabel(s.id))).child(String(s.id === "ready" ? g.n.ready : s.count)))))
          .child(div().id("flow-y").flex_1().min_h(0).overflow_y_scrollbar()
            .child(div().relative().w(g.CW).h(g.CH)
              // The lane under the pointer, faintly lit: which row a node far to the right belongs to.
              .children(g.rows.flatMap((l) => (l.list.length ? l.list : [l]).map((r) => div().id(`band-${r.key}`).absolute().left(0).top(r.y).w(g.CW).h(r.h).hover((s) => s.bg(alpha(t.foreground, 0.035))))))
              .children(g.rows.filter((l) => l.y > 0).map((l) => div().absolute().left(0).top(l.y).w(g.CW).h(1).bg(alpha(t.border, 0.45))))
              .children(g.rows.map((l) => this.label(t, l)))
              .children(g.rows.flatMap((l) => this.nest(t, g, l)))
              .children(this.arrows(t, g))
              .children(g.nodes.map((nd) => this.node(t, g, nd))))))));
  }
}
