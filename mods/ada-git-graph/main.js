// History: the commit graph of the repo you're in (the focused pane's folder, else the
// space's), every branch, remote branch and tag, newest first. Each lane has its own
// colour; branches, remotes and tags are badges on their commits. Click a commit for
// its message and files. It follows the repo's refs through a folder watch (no polling).
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, v_virtual_list } from "gpui-base";
import { spaces, panes, focused, exec, watchFolder, theme, settings, shared, setShared } from "herdr";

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

const ROW = 40;        // a commit row: subject line, then hash · author · age
const CY = 14;         // the dot's centre, level with the subject line
const LANE = 13;       // lane spacing
const PAD = 9;         // first lane's x
const MAX_LANES = 10;  // lanes drawn (more are clipped)
const LIMIT = 400;     // commits read
const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false"];
const SEP = "\x1f", END = "\x1e";

// Where to look: the focused pane's folder, else the space's (as the Changes panel does).
function location() {
  const space = spaces().find((s) => s.active), f = focused();
  const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on };
}

function ago(secs) {
  const s = Math.max(0, Date.now() / 1000 - secs);
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d`;
  const d = new Date(secs * 1000), months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return d.getFullYear() === new Date().getFullYear() ? `${months[d.getMonth()]} ${d.getDate()}` : `${months[d.getMonth()]} ${d.getFullYear()}`;
}

// %D with --decorate=full: "HEAD -> refs/heads/main, tag: refs/tags/v1, refs/remotes/origin/main".
// A local branch and its remote on the same commit become one badge with a cloud.
function parseRefs(text) {
  const out = [];
  let head = null, detached = false;
  for (const raw of text ? text.split(", ") : []) {
    if (raw === "HEAD") { detached = true; continue; }
    const r = raw.startsWith("HEAD -> ") ? (head = raw.slice(8)) : raw;
    if (r.startsWith("tag: refs/tags/")) out.push({ kind: "tag", name: r.slice(15) });
    else if (r.startsWith("refs/heads/")) out.push({ kind: "branch", name: r.slice(11), head: r === head });
    else if (r.startsWith("refs/remotes/")) {
      const name = r.slice(13);
      if (!name.endsWith("/HEAD")) out.push({ kind: "remote", name });
    }
  }
  for (const b of out.filter((x) => x.kind === "branch")) {
    const twin = out.find((x) => x.kind === "remote" && x.name.split("/").slice(1).join("/") === b.name);
    if (twin) { b.synced = true; twin.hidden = true; }
  }
  const order = { branch: 0, remote: 1, tag: 2 };
  return { refs: out.filter((x) => !x.hidden).sort((a, b) => (b.head ?? 0) - (a.head ?? 0) || order[a.kind] - order[b.kind]), detached };
}

// Lanes, top to bottom: each lane waits for a commit (a parent of one above). A commit
// takes the lane that waits for it (the leftmost if several did: the others end in it),
// hands it to its first parent, and opens or joins lanes for its other parents.
function layout(commits) {
  const lanes = [];
  return commits.map((c) => {
    const before = lanes.slice();
    let col = lanes.indexOf(c.hash);
    const from = before.map((h, i) => (h === c.hash ? i : -1)).filter((i) => i >= 0 && i !== col);
    if (col < 0) { col = lanes.indexOf(null); if (col < 0) col = lanes.length; }
    for (const i of from) lanes[i] = null;
    lanes[col] = c.parents[0] ?? null;
    const forks = [];
    for (const p of c.parents.slice(1)) {
      let j = lanes.indexOf(p);
      if (j < 0) { j = lanes.indexOf(null); if (j < 0) j = lanes.length; lanes[j] = p; forks.push({ j, fresh: true }); }
      else forks.push({ j, fresh: false });
    }
    while (lanes.length && lanes[lanes.length - 1] === null) lanes.pop();
    const after = lanes.slice();
    // Lanes waiting above and below this row, not its own nor ending in it: a straight line.
    const through = [];
    for (let i = 0; i < Math.max(before.length, after.length); i++) {
      if (i !== col && !from.includes(i) && before[i] != null && after[i] != null) through.push(i);
    }
    return { col, from, forks, through, top: before[col] === c.hash, bottom: after[col] != null, width: Math.max(before.length, after.length, col + 1) };
  });
}

// The repo for a folder: the one it's in; else, when it holds repos (a folder of
// projects), the one picked for it (shared by every panel, kept), or its only one.
async function folderRepo(loc) {
  const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: loc.cwd, on: loc.on }).catch(() => null);
  if (top?.code === 0) return { dir: top.stdout.trim(), children: [], pick: null };
  const ls = await exec("sh", ["-c", 'for d in */; do [ -e "$d.git" ] && printf "%s\\n" "${d%/}"; done; true'], { cwd: loc.cwd, on: loc.on }).catch(() => null);
  const children = (ls?.stdout ?? "").split("\n").filter(Boolean);
  const want = (shared("ada.folderRepo") ?? {})[loc.cwd];
  const pick = children.includes(want) ? want : children.length === 1 ? children[0] : null;
  return { dir: pick ? `${loc.cwd}/${pick}` : null, children, pick };
}
const pickRepo = (folder, name) => setShared("ada.folderRepo", { ...(shared("ada.folderRepo") ?? {}), [folder]: name });

export default class History extends View {
  init(_props, cx) {
    try { this.all = localStorage.getItem("scope") !== "head"; } catch { this.all = true; }
    this.commits = []; this.rows = []; this.selected = null; this.detail = null;
    this.check(cx);
    cx.timer.every(500, (cx) => this.check(cx)); // a moved focus or cd: in memory only
  }

  // Reload when where we look has changed.
  check(cx) {
    const loc = location(), key = JSON.stringify([loc, this.all, (shared("ada.folderRepo") ?? {})[loc.cwd] ?? null]);
    if (key === this.key) return;
    this.key = key;
    this.load(cx, true);
  }

  load(cx, fresh = false) {
    const key = this.key, { cwd, on } = location();
    if (fresh) { this.watch?.cancel(); this.watch = null; this.root = null; this.selected = null; this.detail = null; }
    if (!cwd) { this.commits = []; this.rows = []; this.error = "No folder"; cx.notify(); return; }
    if (this.loading) { this.again = true; return; }
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        // The folder's repo, or the one picked among the repos it holds.
        const f = await folderRepo({ cwd, on });
        if (key !== this.key) return;
        this.folder = cwd; this.children = f.children; this.child = f.pick;
        if (!f.dir) { this.root = null; this.commits = []; this.rows = []; this.error = f.children.length ? "This folder holds several repos: pick one above" : "Not a git repository"; return; }
        const root = f.dir;
        const common = await exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: root, on });
        const scope = this.all ? ["--branches", "--remotes", "--tags", "HEAD"] : ["HEAD"];
        const [log, branch] = await Promise.all([
          exec("git", [...READ, "log", ...scope, "--topo-order", "-n", String(LIMIT), "--decorate=full", `--format=%H${SEP}%P${SEP}%D${SEP}%s${SEP}%an${SEP}%ct${END}`], { cwd: root, on }),
          exec("git", ["symbolic-ref", "-q", "--short", "HEAD"], { cwd: root, on }),
        ]);
        if (key !== this.key) return;
        if (log.code !== 0) { this.commits = []; this.rows = []; this.error = /does not have any commits/.test(log.stderr) ? "No commits yet" : "Couldn't read the history"; return; }
        if (log.stdout === this.raw && root === this.root) return; // nothing moved
        this.raw = log.stdout; this.root = root; this.error = null;
        this.repo = root.split("/").pop();
        this.branch = branch.code === 0 ? branch.stdout.trim() : "detached";
        this.commits = log.stdout.split(END).map((s) => s.replace(/^\n/, "")).filter(Boolean).map((line) => {
          const [hash, parents, refs, subject, author, at] = line.split(SEP);
          return { hash, parents: parents ? parents.split(" ") : [], ...parseRefs(refs), subject, author, at: Number(at) };
        });
        this.rows = layout(this.commits);
        this.lanes = Math.min(MAX_LANES, Math.max(1, ...this.rows.map((r) => r.width)));
        if (!on && common.code === 0) this.follow(common.stdout.trim(), key, cx);
      } catch {
        this.error = "Couldn't read the history";
      } finally {
        this.loading = false;
        cx.notify();
        if (this.again) { this.again = false; this.load(cx); }
      }
    });
  }

  // The repo's git folder, watched: a moved branch, a new commit or tag, a fetch, a
  // checkout reloads; other writes there (the index, objects) don't.
  follow(dir, key, cx) {
    if (this.watching === dir && this.watch) return;
    this.watching = dir;
    cx.spawn(async (cx) => {
      try {
        while (this.key === key && this.watching === dir) {
          this.watch = watchFolder(dir);
          const paths = await this.watch;
          if (this.key !== key) return;
          if (paths.some((p) => p === dir || /(^|\/)(HEAD|ORIG_HEAD|FETCH_HEAD|packed-refs)$|\/refs\//.test(p))) {
            await cx.sleep(150); // a commit writes several refs: one reload
            this.load(cx);
          }
        }
      } catch {
        if (this.watching === dir) { this.watching = null; this.watch = null; }
      }
    });
  }

  pick(c, cx) {
    if (this.selected === c.hash) { this.selected = null; this.detail = null; cx.notify(); return; }
    this.selected = c.hash; this.detail = { commit: c };
    cx.notify();
    const { on } = location(), root = this.root, hash = c.hash;
    cx.spawn(async (cx) => {
      const [body, files] = await Promise.all([
        exec("git", [...READ, "show", "--no-patch", `--format=%B${SEP}%ae${SEP}%cI`, hash], { cwd: root, on }),
        exec("git", [...READ, "diff-tree", "-r", "--root", "--no-commit-id", "--name-status", "-m", "--first-parent", hash], { cwd: root, on }),
      ]);
      if (this.selected !== hash) return;
      const [message, email, date] = (body.stdout ?? "").split(SEP);
      this.detail = {
        commit: c, message: (message ?? "").trim(), email, date: (date ?? "").trim().replace("T", " ").slice(0, 16),
        files: (files.stdout ?? "").split("\n").filter(Boolean).map((l) => { const [s, ...p] = l.split("\t"); return { status: s[0], path: p.at(-1) }; }),
      };
      cx.notify();
    });
  }

  color(t, i) {
    const palette = [t.accent, t.ansi5, t.ansi2, t.ansi3, t.ansi6, t.ansi1, t.ansi4];
    return palette[i % palette.length];
  }

  // One row's graph: lines passing through, the commit's own lane, lanes ending in it
  // (an elbow from above), lanes it opens or joins for its other parents (an elbow down).
  graph(t, r, c) {
    const x = (i) => PAD + i * LANE;
    const line = (i, top, h) => div().absolute().left(x(i)).top(top).w(1.5).h(h).bg(this.color(t, i));
    const shapes = [];
    for (const i of r.through) if (i < MAX_LANES) shapes.push(line(i, 0, ROW));
    if (r.top) shapes.push(line(r.col, 0, CY));
    if (r.bottom) shapes.push(line(r.col, CY, ROW - CY));
    for (const j of r.from) {
      if (j >= MAX_LANES) continue;
      const lo = Math.min(j, r.col), hi = Math.max(j, r.col);
      shapes.push(div().absolute().left(x(lo)).top(0).w(x(hi) - x(lo) + 1.5).h(CY + 0.75).border_b(1.5).border_color(this.color(t, j))
        .when(j > r.col, (el) => el.border_r(1.5).rounded_br(7)).when(j < r.col, (el) => el.border_l(1.5).rounded_bl(7)));
    }
    for (const f of r.forks) {
      if (f.j >= MAX_LANES) continue;
      const lo = Math.min(f.j, r.col), hi = Math.max(f.j, r.col);
      shapes.push(div().absolute().left(x(lo)).top(CY - 0.75).w(x(hi) - x(lo) + 1.5).h(ROW - CY + 0.75).border_t(1.5).border_color(this.color(t, f.j))
        .when(f.j > r.col, (el) => el.border_r(1.5).rounded_tr(7)).when(f.j < r.col, (el) => el.border_l(1.5).rounded_tl(7)));
    }
    const head = c.refs.some((x) => x.head) || (c.detached && c === this.commits[0]);
    const merge = c.parents.length > 1, color = this.color(t, r.col);
    // The dot: HEAD a ringed dot, a merge hollow, any other commit solid.
    if (r.col < MAX_LANES) shapes.push(head
      ? div().absolute().left(x(r.col) - 5.25).top(CY - 6).size(12).rounded(6).border(2).border_color(color).bg(t.background)
        .child(div().absolute().left(2).top(2).size(4).rounded(2).bg(color))
      : div().absolute().left(x(r.col) - 3.75).top(CY - 4.5).size(9).rounded(5).border(merge ? 1.5 : 2).border_color(merge ? color : t.background).bg(merge ? t.background : color));
    return div().relative().w(PAD + (this.lanes - 1) * LANE + 10).h(ROW).flex_none().overflow_hidden().children(shapes);
  }

  badge(t, ref) {
    const base = h_flex().flex_none().h(17).px(5).gap(3).rounded(4).items_center().text_size(10.5).font_medium();
    if (ref.kind === "tag") return base.border_1().border_color(alpha(t.ansi3, 0x88 / 255)).bg(alpha(t.ansi3, 0x1f / 255)).text_color(t.ansi3)
      .child(svg("mods/ada-git-graph/tag.svg").size(10).flex_none()).child(div().max_w(110).truncate().child(ref.name));
    if (ref.kind === "remote") return base.border_1().border_color(t.border).text_color(t.dim)
      .child(svg("mods/ada-git-graph/cloud.svg").size(10).flex_none()).child(div().max_w(120).truncate().child(ref.name));
    return base.when(ref.head, (el) => el.bg(t.accent).text_color(t.accent_foreground ?? t.background))
      .when(!ref.head, (el) => el.border_1().border_color(alpha(t.accent, 0x88 / 255)).text_color(t.accent))
      .child(svg("mods/workspace-chrome/git-branch.svg").size(10).flex_none())
      .child(div().max_w(120).truncate().child(ref.name))
      .when(Boolean(ref.synced), (el) => el.child(svg("mods/ada-git-graph/cloud.svg").size(9).flex_none()));
  }

  row(t, i) {
    const c = this.commits[i], r = this.rows[i];
    const on = this.selected === c.hash;
    return h_flex().id(`commit-${c.hash}`).h(ROW).flex_none().pr(10).items_start().cursor_pointer()
      .when(on, (el) => el.bg(t.selected)).when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      .child(this.graph(t, r, c))
      .child(v_flex().flex_1().min_w(0).pt(5).gap(2)
        .child(h_flex().h(18).gap(4).items_center().min_w(0)
          .children(c.refs.map((ref) => this.badge(t, ref)))
          .child(div().flex_1().min_w(0).ml(c.refs.length ? 2 : 0).truncate().text_size(12.5).text_color(t.foreground).child(c.subject)))
        .child(h_flex().gap(6).items_center().text_size(10.5).text_color(t.dim)
          .child(div().flex_none().font_family(settings().font_family ?? "JetBrains Mono").child(c.hash.slice(0, 7)))
          .child(div().min_w(0).truncate().child(c.author))
          .child(div().flex_1())
          .child(div().flex_none().child(ago(c.at)))));
  }

  // The detail's height: dragged by the bar above it, kept for next time.
  detailHeight() {
    if (this.detailH == null) { let v = null; try { v = Number(localStorage.getItem("detailHeight")); } catch {} this.detailH = v > 0 ? v : 240; }
    return this.detailH;
  }
  grip(t) {
    return div().id("history-grip").h(7).mt(-3).mb(-4).flex_none().relative().cursor_row_resize()
      .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.resizing = { y: e.position.y, h: this.detailHeight() }; cx.notify(); })
      .child(div().absolute().left(0).right(0).top(3).h(1).when(Boolean(this.resizing), (el) => el.bg(t.accent)).hover((x) => x.bg(t.accent)));
  }

  details(t) {
    const d = this.detail, c = d.commit;
    const [subject, ...rest] = (d.message ?? c.subject).split("\n");
    const body = rest.join("\n").trim();
    const tint = (s) => (s === "A" ? t.ansi2 : s === "D" ? t.ansi1 : s === "R" ? t.ansi5 : t.blocked);
    return v_flex().id("history-detail").flex_none().h(this.detailHeight()).border_t(1).border_color(t.border).overflow_y_scroll().p(12).gap(8)
      .child(div().text_size(13).font_semibold().child(subject))
      .when(Boolean(body), (el) => el.child(v_flex().gap(2).text_size(12).text_color(t.muted).children(body.split("\n").map((l, i) => div().id(`body-${i}`).min_h(14).child(l)))))
      .when(c.refs.length > 0, (el) => el.child(h_flex().gap(4).children(c.refs.map((ref) => this.badge(t, ref)))))
      .child(h_flex().gap(8).items_center().text_size(11).text_color(t.dim)
        .child(div().id("copy-hash").px(5).py(1).rounded(4).bg(t.raised).font_family(settings().font_family ?? "JetBrains Mono").cursor_pointer()
          .hover((s) => s.text_color(t.foreground)).tooltip("Copy the full hash")
          .on_click((_e, cx) => { cx.write_to_clipboard(c.hash); this.copied = c.hash; cx.notify(); })
          .child(this.copied === c.hash ? "Copied" : c.hash.slice(0, 10)))
        .child(div().min_w(0).truncate().child(d.email ? `${c.author} <${d.email}>` : c.author))
        .child(div().flex_1())
        .when(Boolean(d.date), (el) => el.child(div().flex_none().child(d.date))))
      .when(Boolean(d.files), (el) => el.child(v_flex().gap(1)
        .child(div().text_size(11).text_color(t.dim).pb(2).child(`${d.files.length} ${d.files.length === 1 ? "file" : "files"}`))
        .children(d.files.map((f, i) => {
          const parts = f.path.split("/"), name = parts.pop();
          return h_flex().id(`file-${i}`).h(20).gap(8).items_center().text_size(11.5)
            .child(div().w(10).flex_none().text_color(tint(f.status)).child(f.status))
            .child(h_flex().min_w(0).child(div().min_w(0).truncate().text_color(t.dim).child(parts.length ? parts.join("/") + "/" : "")).child(div().flex_none().child(name)));
        }))));
  }

  render(cx) {
    const t = theme();
    const chip = (id, label, on, fn) => div().id(id).h(20).px(7).flex().items_center().rounded(5).text_size(11).cursor_pointer()
      .when(on, (el) => el.bg(t.raised).text_color(t.foreground)).when(!on, (el) => el.text_color(t.dim).hover((s) => s.text_color(t.foreground)))
      .on_click((_e, cx) => { fn(); cx.notify(); }).child(label);
    const setAll = (all) => { if (this.all === all) return; this.all = all; try { localStorage.setItem("scope", all ? "all" : "head"); } catch {} this.check(cx); };
    return v_flex().id("history").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(13)
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().font_semibold().child("History"))
        .when(Boolean(this.root), (el) => el.child(h_flex().min_w(0).gap(4).items_center().text_size(11).text_color(t.dim)
          .child(div().min_w(0).truncate().child(this.repo))
          .child(svg("mods/workspace-chrome/git-branch.svg").size(11).flex_none())
          .child(div().min_w(0).truncate().text_color(t.muted).child(this.branch))))
        .child(div().flex_1())
        .child(h_flex().flex_none().gap(2).p(2).rounded(7).border_1().border_color(t.border)
          .child(chip("scope-all", "All", this.all, () => setAll(true)))
          .child(chip("scope-head", "HEAD", !this.all, () => setAll(false)))))
      .when((this.children ?? []).length > 1, (el) => el.child(h_flex().id("history-repos").flex_none().px(10).py(6).gap(4).flex_wrap().border_b(1).border_color(t.border)
        .children(this.children.map((name, i) => h_flex().id(`repo-${i}`).h(22).px(8).gap(5).items_center().rounded(6).text_size(11).cursor_pointer()
          .when(name === this.child, (x) => x.bg(t.raised).text_color(t.foreground)).when(name !== this.child, (x) => x.text_color(t.dim).hover((h) => h.text_color(t.foreground)))
          .on_click((_e, cx) => { pickRepo(this.folder, name); cx.notify(); })
          .child(svg("mods/workspace-chrome/folder.svg").size(11)).child(name)))))
      .child(div().flex_1().min_h(0).relative()
        .when(this.commits.length > 0, (el) => el
          // A virtual list needs a definite height: the same nesting as the Changes diff.
          .child(div().id("history-frame").size_full().child(div().w_full().h_full()
            .child(v_virtual_list("history-list", this.commits.length, ROW, (i) => this.commits[i].hash, (range) => {
              const out = [];
              for (let i = range.start; i < range.end; i++) out.push(this.row(t, i));
              return out;
            }).size_full()
              // Rows of a virtual list take no handlers of their own: one for the list, by commit.
              .on_item_click((hash, cx) => { const c = this.commits.find((x) => x.hash === hash); if (c) this.pick(c, cx); }))))
          .child(Scrollbar.vertical("history-list").viewport_from_layout().absolute().inset_0()))
        .when(!this.commits.length, (el) => el.child(div().p(14).text_size(12).text_color(t.dim).child(this.error ?? (this.loading ? "Reading the history…" : "No commits")))))
      .when(Boolean(this.detail), (el) => el.child(this.grip(t)).child(this.details(t)))
      // Dragging the grip: up makes the detail taller (80 to 900px).
      .on_window_mouse_move((e, cx) => {
        if (!this.resizing) return;
        if (e.pressed_button !== "left") { this.resizing = null; try { localStorage.setItem("detailHeight", String(this.detailH)); } catch {} cx.notify(); return; }
        this.detailH = Math.round(Math.max(80, Math.min(900, this.resizing.h - (e.position.y - this.resizing.y))));
        cx.notify();
      });
  }
}
