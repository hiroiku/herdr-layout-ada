// GitHub: the issues and projects of the repo you're in (the focused pane's folder, else
// the space's; its GitHub remote), read through `gh`. Issues list with sub-issues under
// their parent; an issue's page shows its details, its relations as a small graph (parent,
// sub-issues, blocked by, blocking) and its discussion. Projects list their items by
// Status. Reads only when the panel opens, the repo changes or Refresh is pressed.
//
// The open issues, the closed ones changed last, the list of projects and a project's
// open items come from one read shared with the Issues graph (see hub.js): whichever
// panel reads the repo, both show it. Only what that read doesn't hold is asked for
// here: an issue's page, All issues, older closed ones, a project's closed items, and a
// project whose open items aren't all open issues of this repo.
//
// Another mod can ask for an issue's page by setting the shared "ada.openIssue" to
// { repo, number, at } (the Issues graph does, on a click).
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextView, Avatar, AvatarImage, AvatarFallback } from "gpui-base";
import { spaces, panes, focused, exec, theme, shared, setShared, settings, appHome, layout, window as appWindow } from "herdr";
import * as hub from "./hub.js";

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

// A search, as its input holds it now.
const query = (state) => state.value().trim().toLowerCase();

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

const ISSUE_FIELDS = `number title state stateReason updatedAt url
  issueType{name color} labels(first:6){nodes{name color}} assignees(first:4){nodes{login}}
  comments{totalCount} milestone{title dueOn} parent{number}
  subIssuesSummary{total completed percentCompleted} closedByPullRequestsReferences(first:3){nodes{number state}}
  blockedBy(first:10){nodes{number state}} blocking(first:10){totalCount}`;
const Q_ISSUES = `query($owner:String!,$name:String!,$states:[IssueState!],$after:String){repository(owner:$owner,name:$name){
  issues(first:100,after:$after,states:$states,orderBy:{field:UPDATED_AT,direction:DESC}){totalCount pageInfo{hasNextPage endCursor} nodes{${ISSUE_FIELDS}}}}}`;
const REL = "number title state stateReason";
// A sub-issue in the relations tree: enough to order siblings by their blocks and show progress.
const SUB = `${REL} subIssuesSummary{total completed percentCompleted} blockedBy(first:10){nodes{number state}}`;
const Q_ISSUE = `query($owner:String!,$name:String!,$n:Int!){repository(owner:$owner,name:$name){issue(number:$n){
  number title state stateReason url body createdAt updatedAt author{login} issueType{name color} milestone{title dueOn}
  subIssuesSummary{total completed percentCompleted}
  repository{nameWithOwner}
  assignees(first:10){nodes{login}} labels(first:20){nodes{name color}} reactions{totalCount} comments{totalCount}
  closedByPullRequestsReferences(first:5){nodes{number title state url repository{nameWithOwner}}}
  projectItems(first:5){nodes{project{title url} fieldValueByName(name:"Status"){... on ProjectV2ItemFieldSingleSelectValue{name color}}}}
  parent{${REL}} subIssues(first:50){nodes{${SUB} subIssues(first:30){nodes{${SUB}}}}} blockedBy(first:30){nodes{${REL} repository{nameWithOwner}}} blocking(first:30){nodes{${REL} repository{nameWithOwner}}}
  timelineItems(first:100,itemTypes:[ISSUE_COMMENT,LABELED_EVENT,UNLABELED_EVENT,ASSIGNED_EVENT,UNASSIGNED_EVENT,CLOSED_EVENT,REOPENED_EVENT,
    RENAMED_TITLE_EVENT,CROSS_REFERENCED_EVENT,REFERENCED_EVENT,CONNECTED_EVENT,MARKED_AS_DUPLICATE_EVENT,MILESTONED_EVENT,DEMILESTONED_EVENT,
    ADDED_TO_PROJECT_V2_EVENT,PROJECT_V2_ITEM_STATUS_CHANGED_EVENT,ISSUE_TYPE_ADDED_EVENT,ISSUE_TYPE_CHANGED_EVENT,
    PARENT_ISSUE_ADDED_EVENT,SUB_ISSUE_ADDED_EVENT,BLOCKED_BY_ADDED_EVENT,BLOCKING_ADDED_EVENT]){nodes{__typename
    ... on IssueComment{author{login} createdAt body}
    ... on LabeledEvent{actor{login} createdAt label{name color}}
    ... on UnlabeledEvent{actor{login} createdAt label{name color}}
    ... on AssignedEvent{actor{login} createdAt assignee{... on User{login}}}
    ... on UnassignedEvent{actor{login} createdAt assignee{... on User{login}}}
    ... on ClosedEvent{actor{login} createdAt stateReason}
    ... on ReopenedEvent{actor{login} createdAt}
    ... on RenamedTitleEvent{actor{login} createdAt previousTitle currentTitle}
    ... on CrossReferencedEvent{actor{login} createdAt source{__typename ... on Issue{number title state stateReason repository{nameWithOwner}} ... on PullRequest{number title state repository{nameWithOwner}}}}
    ... on ReferencedEvent{actor{login} createdAt commit{abbreviatedOid messageHeadline}}
    ... on ConnectedEvent{actor{login} createdAt source{... on Issue{number title} ... on PullRequest{number title state}}}
    ... on MarkedAsDuplicateEvent{actor{login} createdAt canonical{... on Issue{number title}}}
    ... on MilestonedEvent{actor{login} createdAt milestoneTitle}
    ... on DemilestonedEvent{actor{login} createdAt milestoneTitle}
    ... on AddedToProjectV2Event{actor{login} createdAt project{title}}
    ... on ProjectV2ItemStatusChangedEvent{actor{login} createdAt previousStatus status project{title}}
    ... on IssueTypeAddedEvent{actor{login} createdAt issueType{name color}}
    ... on IssueTypeChangedEvent{actor{login} createdAt issueType{name color} prevIssueType{name color}}
    ... on ParentIssueAddedEvent{actor{login} createdAt parent{number title}}
    ... on SubIssueAddedEvent{actor{login} createdAt subIssue{number title}}
    ... on BlockedByAddedEvent{actor{login} createdAt blockingIssue{number title}}
    ... on BlockingAddedEvent{actor{login} createdAt blockedIssue{number title}}}}}}}`;
const Q_PROJECTS = `query($owner:String!,$name:String!){
  repository(owner:$owner,name:$name){projectsV2(first:20){nodes{id title number closed}}}
  repositoryOwner(login:$owner){... on User{projectsV2(first:30){nodes{id title number closed}}} ... on Organization{projectsV2(first:30){nodes{id title number closed}}}}}`;
// A milestone's progress, as GitHub's milestone page counts it: every issue in it across
// the repository, closed or open (not only the project's). first:0 asks only for the counts.
// (GitHub's own progressPercentage also counts pull requests, so it doesn't agree with these.)
const MS_PROGRESS = "milestone{closedIssues:issues(first:0,states:CLOSED){totalCount} openIssues:issues(first:0,states:OPEN){totalCount}}";
const Q_PROJECT = `query($id:ID!,$after:String,$q:String){node(id:$id){... on ProjectV2{title url
  field(name:"Status"){... on ProjectV2SingleSelectField{options{id name color}}}
  items(first:100,after:$after,query:$q){pageInfo{hasNextPage endCursor} nodes{id fieldValueByName(name:"Status"){... on ProjectV2ItemFieldSingleSelectValue{name optionId}}
    content{__typename
      ... on Issue{${ISSUE_FIELDS} ${MS_PROGRESS} repository{nameWithOwner}}
      ... on PullRequest{number title state updatedAt repository{nameWithOwner} assignees(first:4){nodes{login}} labels(first:6){nodes{name color}} comments{totalCount} milestone{title dueOn} ${MS_PROGRESS}}
      ... on DraftIssue{title}}}}}}}`;
// What a search can find an issue, pull request or draft by, field by field. Each word of
// the search must match (any order); a word matches a part of any field ("#12", "12",
// "bug", "v0.4"), or one field with "field:word" ("label:bug", "@alice" for an assignee,
// "is:open", "status:todo"). Case doesn't matter.
const SEARCH_FIELDS = {
  number: (x) => (x.number != null ? [`#${x.number}`] : []),
  title: (x) => [x.title],
  label: (x) => (x.labels?.nodes ?? []).map((l) => l.name),
  assignee: (x) => (x.assignees?.nodes ?? []).map((a) => `@${a.login}`),
  type: (x) => [x.issueType?.name],
  milestone: (x) => [x.milestone?.title],
  is: (x) => [x.state, x.stateReason, { Issue: "issue", PullRequest: "pr", DraftIssue: "draft" }[x.__typename]],
  repo: (x) => [x.repository?.nameWithOwner],
  parent: (x) => (x.parent?.number ? [`#${x.parent.number}`] : []),
  pr: (x) => (x.closedByPullRequestsReferences?.nodes ?? []).map((p) => `#${p.number}`),
  blocked: (x) => (x.blockedBy?.nodes ?? []).map((b) => `#${b.number}`),
};
const ALIASES = { assignees: "assignee", labels: "label", state: "is", id: "number", no: "number", by: "blocked" };
// extra: more fields for this view (a project item's status).
function matches(x, query, extra = {}) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const fields = { ...SEARCH_FIELDS, ...extra };
  const values = (k) => fields[k](x).filter((v) => v != null && v !== "").map((v) => String(v).toLowerCase());
  const all = Object.keys(fields).flatMap(values);
  return words.every((w) => {
    const m = /^([a-z]+):(.+)$/.exec(w);
    const key = m && (ALIASES[m[1]] ?? m[1]);
    if (key && fields[key]) return values(key).some((v) => v.includes(m[2]));
    // "12" finds #12 (its number is "#12") as well as a title with 12 in it.
    return all.some((v) => v.includes(w));
  });
}

const PROJECT_PAGES = 10; // up to 1,000 items, 100 a page

const OPEN = "ada.openIssue";
const REMOTE = "ada.folderRemote"; // folder -> the GitHub repo of the remote chosen for it, when it has several
const STALE = 5 * 60 * 1000; // what was read longer ago than this is read again (behind what's shown) when you come back

// Kept for the life of the app rather than of the panel, so moving between tabs, panes,
// Issues and Projects never loses what was read or where you were. What's shown is
// always what was read last; a read in the background replaces it when it lands.
const store = {
  repo: null,        // the repo shown: the last GitHub repo found where you looked
  nav: {},           // repo -> where you are in it (see nav())
  lists: {},         // "owner/name OPEN" -> { issues, total, after, at, loading, error }
  details: {},       // "owner/name#12" -> { data, at, loading, error }
  projectLists: {},  // repo -> { list, at, loading, error }
  projects: {},      // "projectId open|all" -> { data, at, loading, pages, error }
  folded: new Set(), // milestone groups folded shut: "<project id> <milestone>", kept across restarts
  avatars: new Map(), // login -> "wanted" | "ready" | "failed"
  recent: [],         // repos shown lately, latest first
  panes: {},          // pane -> { info: what its folder holds }
  wanted: [],         // logins whose picture is still to read
  rev: -1,            // the shared read (hub.js) as last put into lists, projectLists and projects
  asked: undefined,   // the last "ada.openIssue" answered (its `at`)
};
const AVATARS = "data/github/avatars"; // under the app's folder, where image() looks
const fresh = (c) => Boolean(c) && Date.now() - c.at < STALE;

// Puts what the shared read holds where the views look: the Open and Closed lists, the
// list of projects, and each of the repo's projects whose open items are exactly open
// issues read here (the project's own count says so; one with pull requests, drafts or
// another repo's issues is read on its own, as before).
const complete = (h) => hub.whole(h) && !h.capped && !h.closed.after;
function adopt() {
  if (store.rev === hub.rev()) return;
  store.rev = hub.rev();
  for (const repo of new Set([store.repo, ...store.recent])) {
    const h = hub.peek(repo);
    if (!h) continue;
    const state = { at: h.at, loading: hub.busy(h), error: h.error };
    // GitHub lists issues by their last change; the read has them oldest first.
    const open = [...h.open].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
    store.lists[`${repo} OPEN`] = { issues: open, total: Math.max(h.total, open.length), after: null, ...state };
    // Closed: the read's hundred, then any older ones "Load more" added after them.
    const was = store.lists[`${repo} CLOSED`], seen = new Set(h.closed.issues.map((x) => x.number));
    const older = was?.more ? was.issues.filter((x) => !seen.has(x.number)) : [];
    store.lists[`${repo} CLOSED`] = { issues: [...h.closed.issues, ...older], total: h.closed.total, after: older.length ? was.after : h.closed.after, more: older.length > 0, ...state };
    if (h.projects) store.projectLists[repo] = { list: h.projects, ...state };
    // All: when the read holds every issue (every open one, every closed one), it is the list.
    if (complete(h)) store.lists[`${repo} ALL`] = { issues: [...open, ...h.closed.issues].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)), total: open.length + h.closed.total, after: null, ...state, shared: true };
    if (!hub.whole(h) || h.capped || h.error) continue;
    for (const p of h.projects ?? []) {
      if (!p.linked || p.open == null || !p.options) continue;
      const items = [];
      for (const x of h.open) {
        const it = (x.projectItems?.nodes ?? []).find((n) => n?.project?.id === p.id);
        if (it) items.push({ id: it.id, fieldValueByName: it.fieldValueByName, content: { ...x, __typename: "Issue", repository: { nameWithOwner: repo }, milestone: x.milestone ? { ...x.milestone, ...h.milestones[x.milestone.title] } : null } });
      }
      const k = `${p.id} open`;
      if (items.length === p.open) store.projects[k] = { data: { title: p.title, url: p.url, field: { options: p.options }, items }, at: h.at, shared: true, fromRepo: repo };
      else if (store.projects[k]?.shared) delete store.projects[k]; // no longer the whole of it: read on its own
    }
  }
  // A project's own read (this panel's, or the Issues graph's Project tab), when newer.
  for (const id of hub.projectIds()) {
    const e = hub.peekProject(id), k = `${id} open`, c = store.projects[k];
    if (!e?.data) { if (e?.error && !hub.busy(e)) store.projects[k] = { ...c, at: e.at, error: e.error }; continue; }
    const loading = hub.busy(e);
    if (!e.partial && (!c?.at || c.shared || e.at >= c.at)) store.projects[k] = { data: e.data, at: e.at, error: e.error, loading, shared: true };
    else if (e.partial && !c?.data) store.projects[k] = { data: e.data, at: 0, loading, shared: true };
  }
}

async function gql(query, vars) {
  const args = ["api", "graphql", "-f", `query=${query}`];
  for (const [k, v] of Object.entries(vars)) if (v != null) args.push(typeof v === "number" ? "-F" : "-f", `${k}=${v}`);
  const r = await exec("gh", args);
  let d = null;
  try { d = JSON.parse(r.stdout); } catch {}
  if (r.code !== 0 || !d?.data) throw new Error(d?.errors?.[0]?.message || r.stderr.trim().split("\n").pop() || "gh failed");
  return d.data;
}

// The focused pane's folder, else the space's (as the Changes panel decides).
function location() {
  const space = spaces().find((s) => s.active), f = focused();
  const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on };
}

// Whether the layout node `hit` accepts is on screen: nothing above it hidden, every
// stack turned to it.
function shownTo(node, hit, path = []) {
  if (!node || typeof node !== "object") return false;
  const at = [...path, node];
  if (hit(node)) return at.every((n, i) => !n.hidden && (n.type !== "stack" || !at[i + 1] || (n.active ?? n.children?.[0]?.id) === at[i + 1].id));
  return (node.children ?? []).some((c) => shownTo(c, hit, at));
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

function ago(iso) {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d ago`;
  return `${Math.floor(s / (86400 * 30))}mo ago`;
}
const when = (iso) => (iso ?? "").replace("T", " ").slice(0, 16);

export default class GitHub extends View {
  init(_props, cx) {
    if (!store.restored) {
      store.restored = true;
      try { localStorage.removeItem("pinned"); store.recent = JSON.parse(localStorage.getItem("recent") || "[]"); } catch {}
      try { store.folded = new Set(JSON.parse(localStorage.getItem("folded") || "[]")); } catch {}
      // Where you were in each repo (view, open page, project, filters, scroll), so a restart
      // of the app or a reload of this mod comes back to it rather than to the issue list.
      try { store.nav = JSON.parse(localStorage.getItem("nav") || "{}") ?? {}; } catch {}
    }
    this.sizes = {};
    // The searches are read from the inputs themselves at each render (see query()), so
    // what is filtered is always what the field shows; a change only asks for a render.
    this.search = InputState.new();
    this.search.on("change", (_e, cx) => cx.notify());
    this.projectSearch = InputState.new();
    this.projectSearch.on("change", (_e, cx) => cx.notify());
    this.check(cx);
    cx.timer.every(500, (cx) => { // a moved focus or cd, pictures newly shown, what another panel read or asked for: local checks only
      this.check(cx); this.fetchAvatars(cx); this.answer(cx); this.keepFresh(cx);
      if (hub.rev() !== this.rev) { this.rev = hub.rev(); cx.notify(); }
    });
  }

  // Where you are in the shown repo: which view, and in each its open page (an issue,
  // or a project and an issue in it), with the filters you chose.
  nav() {
    return (store.nav[store.repo ?? ""] ??= { view: "issues", scope: "OPEN", pages: { issues: null, projects: null }, project: null, projectOpen: true, projectStatus: null });
  }
  get repo() { return store.repo; }
  get cache() { return store.lists; }
  get folded() { return store.folded; }
  get view() { return this.nav().view; }
  set view(v) { this.nav().view = v; }
  get scope() { return this.nav().scope; }
  set scope(v) { this.nav().scope = v; }
  get issue() { return this.nav().pages[this.nav().view]; }
  set issue(v) { this.nav().pages[this.nav().view] = v; }
  get project() { return this.nav().project; }
  set project(v) { this.nav().project = v; }
  get projects() { return store.projectLists[store.repo]; }
  get projectOpen() { return this.nav().projectOpen; }
  set projectOpen(v) { this.nav().projectOpen = v; }
  get projectStatus() { return this.nav().projectStatus; }
  set projectStatus(v) { this.nav().projectStatus = v; }

  // The focused pane's record: what its folder holds, and a repo you chose while in it.
  pane() {
    const f = focused(), id = f?.pane ?? `tab:${f?.tab}`;
    return (store.panes[id] ??= { info: null });
  }
  // What a pane shows: its folder's repo, and nothing else, so what is shown never differs
  // from the git of the folder you're in. Where you are inside a repo (view, page, filters, scroll) belongs to the
  // repo, so panes on the same repo show the same thing and switching between them
  // changes nothing.
  target(ps) {
    return ps.info?.here ?? null;
  }
  apply(info) {
    Object.assign(this, { here: info.here, remotes: info.remotes, children: info.children, child: info.child, folder: info.folder, note: info.note });
  }

  // The focused folder's GitHub remote: the one you picked for the folder, else origin,
  // then upstream, then the first; a folder without one has none (the view then says why,
  // and offers the repos inside it when it holds some).
  check(cx) {
    const loc = location(), pid = focused()?.pane ?? null;
    const key = JSON.stringify([pid, loc, (shared("ada.folderRepo") ?? {})[loc.cwd] ?? null, (shared(REMOTE) ?? {})[loc.cwd] ?? null]);
    if (key === this.where) return;
    const moved = pid !== this.paneId;
    this.paneId = pid; this.where = key;
    const ps = this.pane();
    // Another pane: what it showed last, at once; its folder is read again behind.
    if (moved && ps.info) { this.apply(ps.info); this.show(this.target(ps), cx); }
    cx.spawn(async (cx) => {
      const f = loc.cwd ? await folderRepo(loc) : { dir: null, children: [] };
      const r = f.dir ? await exec("git", ["remote", "-v"], { cwd: f.dir, on: loc.on }).catch(() => null) : null;
      if (key !== this.where) return;
      const remotes = [];
      for (const line of (r?.stdout ?? "").split("\n")) {
        const m = /^(\S+)\s+\S*github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?\s/.exec(line);
        if (m && !remotes.some((x) => x.name === m[1])) remotes.push({ name: m[1], repo: `${m[2]}/${m[3]}` });
      }
      const by = (n) => remotes.find((x) => x.name === n)?.repo, picked = (shared(REMOTE) ?? {})[loc.cwd];
      ps.info = {
        folder: loc.cwd, remotes, children: f.children, child: f.pick,
        here: (picked && remotes.some((x) => x.repo === picked) ? picked : null) ?? by("origin") ?? by("upstream") ?? remotes[0]?.repo ?? null,
        note: remotes.length ? null : r?.code === 0 ? "This folder's repo has no GitHub remote"
          : f.children.length ? "This folder holds several repos: pick one" : "This folder isn't a git repository",
      };
      this.apply(ps.info);
      this.show(this.target(ps), cx);
    });
  }

  // Shows a repo (or none), and keeps it at the top of the recent ones.
  show(repo, cx) {
    if (repo && store.recent[0] !== repo) {
      store.recent = [repo, ...store.recent.filter((x) => x !== repo)].slice(0, 8);
      try { localStorage.setItem("recent", JSON.stringify(store.recent)); } catch {}
    }
    if (repo !== store.repo) { store.repo = repo; if (repo) this.loadIssues(cx); }
    cx.notify();
  }
  // One of the folder's remotes, chosen when it has several: for the folder, in every
  // panel (the Issues graph reads it too).
  choose(repo, cx) {
    this.menu = false;
    if (!this.remotes?.some((x) => x.repo === repo)) return void cx.notify();
    setShared(REMOTE, { ...(shared(REMOTE) ?? {}), [this.folder]: repo });
    const ps = this.pane();
    if (ps.info) ps.info.here = repo;
    this.here = repo;
    this.show(repo, cx);
  }

  // A scroll area that keeps its place, per repo and page: coming back to a pane, a tab
  // or a page finds it where it was. The wheel is handled here, since a GPUI scroll
  // area's own position can be read but not set back.
  scrolled(t, key, content) {
    const sc = (this.nav().scroll ??= {}), z = settings().zoom || 1, sk = `${this.repo} ${key}`;
    const view = this.sizes[`v ${sk}`], full = this.sizes[`c ${sk}`];
    const max = view != null && full != null ? Math.max(0, full - view) : null;
    // Shown within what fits now, but kept: a page still reading is shorter than it will be.
    const y = max != null ? Math.min(sc[key] ?? 0, max) : sc[key] ?? 0;
    const thumb = max ? Math.max(24, (view * view) / full) : 0;
    return div().id(`scroll-${key}`).flex_1().min_h(0).w_full().relative().overflow_hidden()
      .on_size_change((s) => { this.sizes[`v ${sk}`] = s.height / z; })
      .on_scroll_wheel((e, cx) => {
        const lim = this.sizes[`c ${sk}`] != null && this.sizes[`v ${sk}`] != null ? Math.max(0, this.sizes[`c ${sk}`] - this.sizes[`v ${sk}`]) : 0;
        const dy = e.delta_lines ? e.delta_lines.y * 40 : e.delta.y / z;
        const next = Math.max(0, Math.min(lim, Math.min(sc[key] ?? 0, lim) - dy));
        if (next !== sc[key]) { sc[key] = next; cx.notify(); }
      })
      .child(div().absolute().left(0).right(0).top(-y).on_size_change((s) => { this.sizes[`c ${sk}`] = s.height / z; }).child(content))
      .when(Boolean(max), (el) => el.child(div().absolute().right(2).w(4).rounded(2).bg(alpha(t.muted, 0.3)).h(thumb).top(((view - thumb) * y) / max)));
  }

  // The remote switcher, under the header's remote: the folder's GitHub remotes (git's
  // name for each, then the repo it points at); in a folder of repos, those repos first.
  repoMenu(t) {
    const item = (x, id) => h_flex().id(id).h(28).px(8).gap(7).items_center().rounded(6).cursor_pointer().hover((s) => s.bg(t.hover))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => this.choose(x.repo, cx))
      .child(div().w(12).flex_none().child(x.repo === store.repo ? svg("mods/workspace-chrome/check.svg").size(11).text_color(t.accent) : div()))
      .child(div().flex_none().text_size(12).font_medium().child(x.name))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(x.repo));
    const head = (text) => div().px(8).pt(6).pb(2).text_size(10).font_semibold().text_color(t.dim).child(text);
    const mine = this.remotes ?? [];
    const inside = (this.children ?? []).length > 1 ? this.children : [];
    const sub = (name, i) => h_flex().id(`menu-child-${i}`).h(28).px(8).gap(7).items_center().rounded(6).cursor_pointer().hover((s) => s.bg(t.hover))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { this.menu = false; pickRepo(this.folder, name); cx.notify(); })
      .child(div().w(12).flex_none().child(name === this.child ? svg("mods/workspace-chrome/check.svg").size(11).text_color(t.accent) : div()))
      .child(svg("mods/workspace-chrome/folder.svg").size(11).flex_none().text_color(t.dim))
      .child(div().flex_1().min_w(0).truncate().text_size(12).child(name));
    return v_flex().id("gh-repo-menu").absolute().top(40).right(10).w(300).p(4).rounded(9).bg(t.raised ?? t.background).border_1().border_color(t.border).shadow_lg()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .when(inside.length > 0, (el) => el.child(head("Repos in this folder")).children(inside.map(sub)))
      .when(mine.length > 0, (el) => el.child(head(inside.length ? `Remotes of ${this.child}` : "Remotes")).children(mine.map((x, i) => item(x, `menu-remote-${i}`))))
      .when(!mine.length, (el) => el.child(div().p(8).text_size(11.5).text_color(t.dim).child("No GitHub remote")));
  }

  // No repo for this folder: why (and, in a folder of repos, those repos).
  emptyView(t) {
    return v_flex().p(14).gap(10)
      .child(div().text_size(12).text_color(t.dim).child(this.note ?? "Looking for the repo…"))
      .when((this.children ?? []).length > 0, (el) => el.child(v_flex().gap(2)
        .child(div().text_size(10.5).font_semibold().text_color(t.dim).child("Repos in this folder"))
        .children(this.children.map((name, i) => h_flex().id(`empty-child-${i}`).h(28).px(8).gap(7).items_center().rounded(6).cursor_pointer()
          .hover((s) => s.bg(t.hover)).on_click((_e, cx) => { pickRepo(this.folder, name); cx.notify(); })
          .child(svg("mods/workspace-chrome/folder.svg").size(12).flex_none().text_color(t.dim))
          .child(div().min_w(0).truncate().text_size(12).child(name))))));
  }

  // Reads the repo for every panel that shows it (see hub.js), unless it is read already
  // or being read. True while a read is under way: what it brings lands through adopt().
  pull(cx, force = false) {
    const repo = this.repo;
    if (!repo) return false;
    if (hub.claim(repo, force)) cx.spawn(async (cx) => { await hub.read(repo, () => cx.notify()); cx.notify(); });
    return hub.busy(hub.peek(repo));
  }

  // Open and Closed come with the repo's read. All, and closed issues past the first
  // hundred ("Load more"), are asked for here.
  loadIssues(cx, force = false, more = false) {
    const repo = this.repo, scope = this.scope, k = `${repo} ${scope}`;
    if (repo && scope !== "ALL" && !more) return void this.pull(cx, force);
    // All comes from the repo's read too, when that holds every issue.
    if (repo && !more && (this.pull(cx, force) || complete(hub.peek(repo)))) return void adopt();
    const c = store.lists[k];
    if (!repo || c?.loading || (!force && !more && fresh(c))) return;
    const [owner, name] = repo.split("/");
    const old = c ?? { issues: [], total: 0, at: 0 };
    store.lists[k] = { ...old, loading: true, error: null };
    cx.spawn(async (cx) => {
      try {
        const d = await gql(Q_ISSUES, { owner, name, states: scope === "ALL" ? null : scope, after: more ? old.after : null });
        const got = d.repository.issues;
        store.lists[k] = { issues: [...(more ? old.issues : []), ...got.nodes], total: got.totalCount, after: got.pageInfo.hasNextPage ? got.pageInfo.endCursor : null, at: Date.now(), more };
      } catch (e) {
        store.lists[k] = { ...old, at: Date.now(), error: String(e.message ?? e) };
      }
      cx.notify();
    });
  }

  // An issue as the lists already know it (title, state, labels), shown while its page reads.
  brief(repo, number) {
    for (const [k, c] of Object.entries(store.lists)) if (k.startsWith(`${repo} `)) { const x = c.issues.find((i) => i.number === number); if (x) return x; }
    for (const c of Object.values(store.projects)) {
      const it = c.data?.items.find((i) => i.content?.number === number && i.content.repository?.nameWithOwner === repo);
      if (it) return it.content;
    }
    return hub.find(repo, number); // any repo or project read, the Issues graph's included
  }

  loadIssue(repo, number, cx, force = false) {
    const k = `${repo}#${number}`, c = store.details[k];
    if (c?.loading || (!force && fresh(c))) return;
    const [owner, name] = repo.split("/");
    store.details[k] = { ...c, loading: true, error: null };
    cx.spawn(async (cx) => {
      try {
        const d = await gql(Q_ISSUE, { owner, name, n: number });
        store.details[k] = { data: d.repository.issue, at: Date.now() };
      } catch (e) {
        store.details[k] = { ...c, at: Date.now(), error: String(e.message ?? e) };
      }
      cx.notify();
    });
  }

  openIssue(repo, number, cx) {
    const now = this.issue;
    this.issue = { repo, number, back: now && !(now.repo === repo && now.number === number) ? now : now?.back ?? null };
    this.loadIssue(repo, number, cx);
    cx.notify();
  }

  // An issue another mod asked to see (the Issues graph, on a click): its repo is shown
  // and its page opened, once. A request left from before a restart is not answered,
  // and one whose page you have since left is withdrawn (the graph marks it while it stands).
  answer(cx) {
    const ask = shared(OPEN);
    if (!ask?.repo || !ask.number) return;
    if (ask.at !== store.asked) {
      const old = store.asked === undefined && Date.now() - ask.at > 15000;
      store.asked = ask.at;
      if (old) return;
      // Another repo's issue (a project spans repos) opens here too: the repo stays the folder's.
      this.view = "issues";
      this.openIssue(ask.repo, ask.number, cx);
    } else if (!(this.issue?.repo === ask.repo && this.issue.number === ask.number)) setShared(OPEN, null);
  }

  // What is shown, checked again once it is older than hub.CHECK (each load below does
  // nothing while what it has is recent). Only while the panel can be seen.
  keepFresh(cx) {
    if (!this.repo || appWindow()?.visible === false || !shownTo(layout(), (n) => n.content?.mod === "ada-github")) return;
    if (this.issue) this.loadIssue(this.issue.repo, this.issue.number, cx);
    else if (this.view === "issues") this.loadIssues(cx);
    else if (this.project) this.loadProject(cx);
    else this.loadProjects(cx);
  }

  // The projects come with the repo's read; asked for here only when that read couldn't
  // have them.
  loadProjects(cx, force = false) {
    const repo = this.repo, c = store.projectLists[repo];
    if (!repo) return;
    if (this.pull(cx, force) || hub.peek(repo)?.projects) return;
    if (c?.loading || (!force && fresh(c))) return;
    const [owner, name] = repo.split("/");
    store.projectLists[repo] = { list: [], ...c, loading: true, error: null };
    cx.spawn(async (cx) => {
      try {
        const d = await gql(Q_PROJECTS, { owner, name });
        const mine = (d.repository?.projectsV2?.nodes ?? []).filter((p) => !p.closed);
        const theirs = (d.repositoryOwner?.projectsV2?.nodes ?? []).filter((p) => !p.closed && !mine.some((x) => x.id === p.id));
        store.projectLists[repo] = { list: [...mine.map((p) => ({ ...p, linked: true })), ...theirs], at: Date.now() };
      } catch (e) {
        store.projectLists[repo] = { list: [], ...c, at: Date.now(), error: String(e.message ?? e) };
      }
      cx.notify();
    });
  }

  projectKey() { return this.project ? `${this.project.id} ${this.projectOpen ? "open" : "all"}` : null; }

  // The open project's items. Open items are filtered by GitHub (is:open: one page for
  // most projects); All reads every page. A first read shows each page as it lands; a
  // read again keeps what's shown until it's whole.
  //
  // Open items of one of the repo's projects are first looked for in the repo's read
  // (see adopt): when they are all there, nothing is asked for.
  loadProject(cx, force = false) {
    const p = this.project, k = this.projectKey();
    if (!p || store.projects[k]?.loading) return;
    if (force && store.projects[k]) store.projects[k].at = 0;
    const open = this.projectOpen, h = hub.peek(this.repo);
    // Worth looking there unless the read is whole and knows the project isn't the repo's.
    const there = open && (!hub.whole(h) || Boolean(h.projects?.some((x) => x.id === p.id && x.linked)));
    if (there && this.pull(cx, force)) return;
    adopt();
    // Open items read on their own: through the shared read, so the Issues graph has them too.
    // (Asked every tick while shown: the hub decides when to check or read, see take in hub.js.)
    if (open) {
      const c = store.projects[k];
      if (!force && c?.fromRepo && hub.fresh(hub.peek(c.fromRepo))) return; // all there in the repo's read
      if (hub.claimProject(p.id, force)) {
        cx.spawn(async (cx) => { await hub.readProject(p.id, () => { adopt(); cx.notify(); }); store.rev = -1; adopt(); cx.notify(); });
      }
      return;
    }
    const c = store.projects[k];
    if (fresh(c)) return;
    store.projects[k] = { ...c, loading: true, pages: 0, error: null };
    cx.spawn(async (cx) => {
      try {
        let after = null, node = null, all = [];
        for (let i = 0; i < PROJECT_PAGES; i++) {
          const d = await gql(Q_PROJECT, { id: p.id, after, q: open ? "is:open" : null });
          node = d.node; all = all.concat(node.items.nodes);
          const more = node.items.pageInfo.hasNextPage && i + 1 < PROJECT_PAGES;
          if (!more) break;
          if (!c?.data) { store.projects[k] = { data: { ...node, items: all }, at: Date.now(), loading: true, pages: i + 1 }; cx.notify(); }
          after = node.items.pageInfo.endCursor;
        }
        store.projects[k] = { data: { ...node, items: all }, at: Date.now() };
      } catch (e) {
        store.projects[k] = { ...c, at: Date.now(), error: String(e.message ?? e) };
      }
      cx.notify();
    });
  }

  openProject(p, cx) {
    this.project = { id: p.id, title: p.title };
    this.projectStatus = null;
    this.loadProject(cx);
    cx.notify();
  }

  refresh(cx) {
    if (!this.repo) return;
    if (this.issue) this.loadIssue(this.issue.repo, this.issue.number, cx, true);
    else if (this.view === "issues") this.loadIssues(cx, true);
    else if (this.project) this.loadProject(cx, true);
    else this.loadProjects(cx, true);
    cx.notify();
  }

  loading() {
    if (this.issue) return store.details[`${this.issue.repo}#${this.issue.number}`]?.loading;
    const reading = hub.busy(hub.peek(this.repo)); // the repo's read, which most views show
    if (this.view === "issues") return store.lists[`${this.repo} ${this.scope}`]?.loading || reading;
    if (this.project) return store.projects[this.projectKey()]?.loading || (this.projectOpen && reading);
    return this.projects?.loading || reading;
  }

  // --- look ---

  stateOf(t, x) {
    if (x.state === "OPEN") return { icon: "issue", color: t.ansi2, label: "open" };
    if (x.stateReason === "NOT_PLANNED" || x.stateReason === "DUPLICATE") return { icon: "skipped", color: t.dim, label: x.stateReason === "DUPLICATE" ? "duplicate" : "not planned" };
    if (x.state === "MERGED") return { icon: "pr", color: t.ansi5, label: "merged" };
    return { icon: "closed", color: t.ansi5, label: "closed" };
  }
  stateIcon(t, x, size = 14) {
    const s = this.stateOf(t, x);
    return svg(`mods/ada-github/${s.icon}.svg`).size(size).flex_none().text_color(s.color);
  }
  statePill(t, x) {
    const s = this.stateOf(t, x);
    return div().flex_none().h(18).px(6).rounded(9).flex().items_center().text_size(10.5).font_medium().bg(alpha(s.color, 0x26 / 255)).text_color(s.color).child(s.label);
  }
  // A label: its colour as a dot, its name quiet, so any colour reads on any theme.
  label(t, l) {
    return h_flex().flex_none().h(18).px(6).gap(4).rounded(9).items_center().border_1().border_color(t.border).text_size(10.5).text_color(t.muted)
      .child(div().size(7).rounded(4).flex_none().bg(`#${l.color}`)).child(div().max_w(110).truncate().child(l.name));
  }
  // Progress, drawn one way everywhere: done / all, a row of ticks, the percent done.
  // Up to 20 items a tick each; past 20, twenty ticks of 5% (each takes the colour of the
  // part at its middle). The row's width is fixed (ticks widen when there are fewer), so
  // every bar lines up. Left to right: done, under way (`under`: [{ n, c }], by status),
  // not started (faint), and `unknown` (no status known: fainter). Nothing when total is 0.
  progress(t, total, done, { wide = false, under = [], unknown = 0 } = {}) {
    if (!total) return null;
    const pct = Math.round((100 * done) / total);
    const ink = t.ansi5; // one colour for done, finished or not
    const busy = under.reduce((a, x) => a + x.n, 0);
    const parts = [{ n: done, c: ink }, ...under, { n: Math.max(0, total - done - busy - unknown), c: alpha(ink, 0.25) }, { n: unknown, c: alpha(t.dim, 0.18) }];
    const ticks = Math.min(total, 20), W = wide ? 120 : 80, gap = wide ? 2 : 1.5;
    const tw = (W - gap * (ticks - 1)) / ticks;
    const tint = (i) => {
      const at = ((i + 0.5) * total) / ticks;
      let sum = 0;
      for (const x of parts) { sum += x.n; if (at < sum) return x.c; }
      return parts[parts.length - 1].c;
    };
    return h_flex().flex_none().gap(6).items_center().text_size(wide ? 11.5 : 10.5).text_color(t.muted)
      // The count and the percentage in fixed, right-aligned slots ("100%" is the widest).
      .child(div().flex_none().w(wide ? 52 : 44).text_right().whitespace_nowrap().child(`${done} / ${total}`))
      .child(h_flex().flex_none().w(W).gap(gap).items_center().children(Array.from({ length: ticks }, (_, i) =>
        div().flex_none().w(tw).h(wide ? 10 : 8).rounded(1).bg(tint(i)))))
      .child(div().flex_none().w(wide ? 34 : 30).text_right().text_color(t.dim).child(`${pct}%`));
  }

  // A person: their GitHub picture once it's on disk (read once into this mod's data
  // folder, kept there), their initials until then or if it can't be read.
  avatar(t, login, size = 18) {
    login = login ?? "ghost";
    if (!store.avatars.has(login)) { store.avatars.set(login, "wanted"); store.wanted.push(login); }
    const ready = store.avatars.get(login) === "ready";
    const initials = login.replace(/\[bot\]$/, "").slice(0, 2).toUpperCase();
    return div().size(size).flex_none().rounded_full().overflow_hidden().tooltip(login).child(Avatar.new().size_full().rounded_full().overflow_hidden().bg(t.raised)
      .when(ready, (el) => el.image(AvatarImage.new(`${AVATARS}/${encodeURIComponent(login)}.png`).size_full().rounded_full()))
      .fallback(AvatarFallback.new().size_full().flex().items_center().justify_center().rounded_full().border_1().border_color(t.border)
        .text_size(Math.round(size * 0.46)).font_semibold().text_color(t.muted).child(initials)));
  }
  // Pictures asked for since the last look, read one after another (once each).
  fetchAvatars(cx) {
    if (this.fetching || !store.wanted.length) return;
    this.fetching = true;
    cx.spawn(async (cx) => {
      while (store.wanted.length) {
        const login = store.wanted.shift();
        const r = await exec("sh", ["-c", 'f="$3/$1"; [ -s "$f" ] || { mkdir -p "$(dirname "$f")" && curl -sfL --max-time 10 -o "$f.part" "https://github.com/$2.png?size=64" && mv "$f.part" "$f"; }',
          "sh", `${AVATARS}/${encodeURIComponent(login)}.png`, login.replace(/\[bot\]$/, ""), appHome()]).catch(() => null);
        store.avatars.set(login, r?.code === 0 ? "ready" : "failed");
        cx.notify();
      }
      this.fetching = false;
    });
  }

  // A person with their name beside the picture; more people as a count.
  people(t, logins, size = 18) {
    if (!logins.length) return null;
    return h_flex().min_w(0).gap(5).items_center()
      .child(this.avatar(t, logins[0], size))
      .child(div().min_w(0).truncate().text_color(t.muted).child(logins[0]))
      .when(logins.length > 1, (el) => el.child(div().flex_none().text_color(t.dim).child(`+${logins.length - 1}`)));
  }

  chip(t, id, label, on, fn) {
    return div().id(id).h(22).px(8).flex().items_center().rounded(6).text_size(11).cursor_pointer()
      .when(on, (el) => el.bg(t.raised).text_color(t.foreground)).when(!on, (el) => el.text_color(t.dim).hover((s) => s.text_color(t.foreground)))
      .on_click((_e, cx) => { fn(cx); cx.notify(); }).child(label);
  }
  iconButton(t, id, icon, tip, fn, spin = false) {
    return div().id(id).size(26).flex_none().rounded(6).flex().items_center().justify_center().text_color(t.dim).cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(tip).on_click((_e, cx) => fn(cx))
      .child(spin ? svg("mods/workspace-chrome/spinner.svg").size(14).spin(900) : svg(icon).size(14));
  }

  // --- rows ---

  // Tree rails: per level, "│" a line passing by, "├"/"└" this row's branch, "" nothing.
  // A branch reaches up to the bottom of its parent's icon, `mid` being where an icon's
  // centre sits in a row `height` tall.
  rails(t, lines, height, mid) {
    const up = height - mid - 7;
    return lines.map((l) => div().relative().w(16).h(height).flex_none()
      .when(l === "│" || l === "├", (el) => el.child(div().absolute().left(6).top(0).w(1.5).h(height).bg(t.input)))
      .when(l === "├" || l === "└", (el) => el.child(div().absolute().left(6).top(-up).w(8).h(up + mid).border_l(1.5).border_b(1.5).border_color(t.input).rounded_bl(6))));
  }
  // A child's rails from its parent's: lines that ended stop, branches that go on pass by.
  static under(lines, last) {
    return [...lines.map((l) => (l === "└" ? "" : l === "├" ? "│" : l)), last ? "└" : "├"];
  }

  // Issues as a tree: a sub-issue under its parent when both are listed.
  tree(issues) {
    const by = new Map(issues.map((x) => [x.number, x]));
    const kids = new Map();
    for (const x of issues) if (x.parent && by.has(x.parent.number)) { if (!kids.has(x.parent.number)) kids.set(x.parent.number, []); kids.get(x.parent.number).push(x); }
    const out = [];
    const walk = (x, lines) => {
      out.push({ x, lines });
      const ks = kids.get(x.number) ?? [];
      ks.forEach((k, i) => walk(k, GitHub.under(lines, i === ks.length - 1)));
    };
    for (const x of issues) if (!(x.parent && by.has(x.parent.number))) walk(x, []);
    return out;
  }

  // Which columns a list needs: one any of its rows fills is kept, at its width, on every row.
  slots(xs, extra = {}) {
    // A list from several repos (a project spanning them) names the repo on every row;
    // otherwise only a row from another repo does.
    const many = new Set(xs.map((x) => x.repository?.nameWithOwner ?? this.repo)).size > 1;
    return {
      many,
      // The number, as wide as the longest one in the list needs (with the repo's name
      // before it when named): about 6 px a character at this size, and never past 128.
      number: Math.min(128, Math.max(44, ...xs.map((x) => {
        const r = x.repository?.nameWithOwner ?? this.repo, name = many || r !== this.repo ? r.split("/")[1] : "";
        return x.number ? Math.ceil((name.length + 1 + String(x.number).length) * 6.2) + 4 : 0;
      }))),
      type: xs.some((x) => x.issueType),
      pr: xs.some((x) => x.closedByPullRequestsReferences?.nodes.length),
      comments: xs.some((x) => x.comments?.totalCount),
      people: xs.some((x) => x.assignees?.nodes.length),
      time: true,
      ...extra,
    };
  }

  kindIcon(t, x, size, tint, shape) {
    if (shape && x.state === "OPEN" && x.__typename !== "PullRequest" && x.__typename !== "DraftIssue")
      return svg(`mods/ada-github/${shape}.svg`).size(size).flex_none().text_color(tint ?? t.dim);
    if (x.__typename === "PullRequest") return svg("mods/ada-github/pr.svg").size(size).flex_none().text_color(x.state === "MERGED" ? t.ansi5 : x.state === "OPEN" ? t.ansi2 : t.dim);
    if (x.__typename === "DraftIssue") return svg("mods/workspace-chrome/file-text.svg").size(size).flex_none().text_color(t.dim);
    if (tint && x.state === "OPEN") return svg("mods/ada-github/issue.svg").size(size).flex_none().text_color(tint);
    return this.stateIcon(t, x, size);
  }

  // One issue (or pull request, or draft) as a row: the same in the issue list and in a
  // project. Line 1 is what it is (title; blocked; sub-issue progress). Line 2 is in
  // columns, each at a set width on every row so they line up: number, type, status, then
  // labels taking what's left, then pull request, comments, assignees and when.
  item(t, x, o = {}) {
    const s = o.slots ?? this.slots([x]);
    const height = 50, mid = 16;
    const blocked = (x.blockedBy?.nodes ?? []).filter((b) => b.state === "OPEN").length;
    const blocks = x.blocking?.totalCount ?? 0;
    const pr = x.closedByPullRequestsReferences?.nodes ?? [];
    const repo = x.repository?.nameWithOwner ?? this.repo;
    const other = repo !== this.repo || Boolean(s.many); // the repo is named
    const opens = x.number && x.__typename !== "PullRequest" && x.__typename !== "DraftIssue";
    const slot = (w, child) => div().w(w).flex_none().min_w(0).flex().items_center().when(Boolean(child), (el) => el.child(child));
    return h_flex().id(o.id ?? `issue-${repo}-${x.number}`).h(height).flex_none().pl(o.inset ?? 10).pr(10).items_start()
      .when(Boolean(o.divided), (el) => el.border_b(1).border_color(alpha(t.border, 0.5)))
      .when(Boolean(opens), (el) => el.cursor_pointer().hover((st) => st.bg(t.hover)).on_click((_e, cx) => this.openIssue(repo, x.number, cx)))
      .children(this.rails(t, o.lines ?? [], height, mid))
      .child(div().pt(mid - 7).mr(8).flex_none().when(Boolean(o.status), (el) => el.tooltip(o.status.name)).child(this.kindIcon(t, x, 14, o.tint, o.shape)))
      .child(v_flex().flex_1().min_w(0).pt(6).gap(5)
        .child(h_flex().h(20).gap(6).items_center().min_w(0)
          .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.foreground).child(x.title ?? "Untitled"))
          .when(blocked > 0, (el) => el.child(div().flex_none().h(17).px(6).rounded(9).flex().items_center().bg(alpha(t.blocked, 0.15)).text_size(10.5).font_medium().text_color(t.blocked).child(`blocked ${blocked}`)))
          .when(blocks > 0, (el) => el.child(div().flex_none().text_size(10.5).text_color(t.blocked).child(`blocks ${blocks}`)))
          .children([this.progress(t, x.subIssuesSummary?.total, x.subIssuesSummary?.completed)].filter(Boolean)))
        .child(h_flex().h(18).gap(6).items_center().min_w(0).text_size(10.5).text_color(t.dim)
          // The number is never cut: a long repo name before it gives way instead.
          .child(slot(s.number ?? 44, x.number ? h_flex().min_w(0).items_center()
            .when(other, (el) => el.child(div().min_w(0).truncate().child(repo.split("/")[1])))
            .child(div().flex_none().child(`#${x.number}`)) : null))
          .when(s.type, (el) => el.child(slot(62, x.issueType ? this.pill(t, x.issueType.name, this.named(t, x.issueType.color), false) : null)))
          .when(s.status, (el) => el.child(slot(82, o.status ? this.pill(t, o.status.name, this.named(t, o.status.color)) : null)))
          .child(h_flex().flex_1().min_w(0).gap(8).items_center().overflow_hidden()
            .children((x.labels?.nodes ?? []).map((l) => h_flex().flex_none().gap(4).items_center()
              .child(div().size(7).rounded(4).flex_none().bg(`#${l.color}`)).child(div().max_w(96).truncate().text_color(t.muted).child(l.name)))))
          .when(s.pr, (el) => el.child(slot(46, pr.length ? h_flex().gap(3).items_center().text_color(pr[0].state === "MERGED" ? t.ansi5 : pr[0].state === "OPEN" ? t.ansi2 : t.dim)
            .child(svg("mods/ada-github/pr.svg").size(10)).child(`#${pr[0].number}`) : null)))
          .when(s.comments, (el) => el.child(slot(30, x.comments?.totalCount ? h_flex().gap(3).items_center().child(svg("mods/ada-github/comment.svg").size(10)).child(String(x.comments.totalCount)) : null)))
          .when(s.people, (el) => el.child(slot(92, this.people(t, (x.assignees?.nodes ?? []).map((a) => a.login), 16))))
          .when(s.time, (el) => el.child(slot(44, x.updatedAt ? div().w_full().text_right().child(ago(x.updatedAt)) : null)))));
  }

  issuesView(t) {
    const c = this.cache[`${this.repo} ${this.scope}`] ?? { issues: [] };
    const q = query(this.search);
    const shown = q ? c.issues.filter((x) => matches(x, q)) : c.issues;
    const rows = q ? shown.map((x) => ({ x, lines: [] })) : this.tree(shown);
    const slots = this.slots(shown);
    return v_flex().flex_1().min_h(0)
      .child(h_flex().flex_none().px(10).py(8).gap(6).items_center().border_b(1).border_color(t.border)
        .child(div().id("gh-search").relative().flex_1().min_w(0).h(26).px(8).flex().items_center().rounded(6).border_1().border_color(t.border).cursor_text()
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).child(Input.new(this.search).flex_1().min_w(0).h_full().text_size(12)).map(hint(this.search, "Search: #number, title, label, @assignee, is:closed…", 12, t, "gh-search")))
        .child(h_flex().flex_none().gap(2).p(2).rounded(7).border_1().border_color(t.border)
          .child(this.chip(t, "scope-open", "Open", this.scope === "OPEN", (cx) => { this.scope = "OPEN"; this.loadIssues(cx); }))
          .child(this.chip(t, "scope-closed", "Closed", this.scope === "CLOSED", (cx) => { this.scope = "CLOSED"; this.loadIssues(cx); }))
          .child(this.chip(t, "scope-all", "All", this.scope === "ALL", (cx) => { this.scope = "ALL"; this.loadIssues(cx); }))))
      .child(this.scrolled(t, `issues ${this.scope}`, v_flex().id("gh-issues").w_full().py(4)
        .children(rows.map((r) => this.item(t, r.x, { lines: r.lines, slots, divided: true })))
        .when(Boolean(c.after) && !q, (el) => el.child(div().id("gh-more").m(8).h(28).flex().items_center().justify_center().rounded(6).border_1().border_color(t.border)
          .text_size(11.5).text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.loadIssues(cx, false, true))
          .child(c.loading ? "Loading…" : `Load more (${c.issues.length} of ${c.total})`)))
        .when(!rows.length, (el) => el.child(div().p(12).text_size(12).text_color(c.error ? t.blocked : t.dim)
          .child(c.error ?? (c.loading ? "Reading issues…" : q ? "No issue matches" : "No issues"))))));
  }

  // --- the issue page ---

  // GitHub's colour names (issue types, project options) in this theme.
  named(t, c) {
    return { GRAY: t.dim, BLUE: t.ansi4, GREEN: t.ansi2, YELLOW: t.ansi3, ORANGE: t.ansi3, RED: t.ansi1, PINK: t.ansi5, PURPLE: t.ansi5 }[c] ?? t.dim;
  }
  pill(t, text, c, filled = true) {
    return div().flex_none().h(18).px(7).rounded(9).flex().items_center().text_size(10.5).font_medium()
      .when(filled, (el) => el.bg(alpha(c, 0.16))).when(!filled, (el) => el.border_1().border_color(alpha(c, 0.55)))
      .text_color(c).child(text);
  }
  // An issue or pull request named in the page: its state icon, number and title; a click opens it.
  ref(t, x, repo, id) {
    const pr = x.state === "MERGED" || (x.__typename === "PullRequest");
    const same = !x.repository || x.repository.nameWithOwner === repo;
    return h_flex().id(id).min_w(0).gap(4).items_center().cursor_pointer().rounded(4).hover((s) => s.text_color(t.accent))
      .on_click((_e, cx) => { if (same && !pr) this.openIssue(repo, x.number, cx); })
      .child(pr ? svg("mods/ada-github/pr.svg").size(11).flex_none().text_color(x.state === "MERGED" ? t.ansi5 : x.state === "OPEN" ? t.ansi2 : t.dim)
        : x.state ? this.stateIcon(t, x, 11) : svg("mods/ada-github/issue.svg").size(11).flex_none().text_color(t.dim))
      .child(div().min_w(0).truncate().text_color(t.foreground).child(`${x.title ?? ""}`))
      .child(div().flex_none().text_color(t.dim).child(`${same ? "" : x.repository.nameWithOwner.split("/")[1]}#${x.number}`));
  }

  // Its relations as a tree: its parent above it, its sub-issues (and theirs) below it,
  // then what blocks it and what it blocks. Among sibling sub-issues, one that waits on
  // another comes after it, marked "after #n"; siblings that wait on nothing among them
  // can go side by side, so a chain reads top to bottom and parallel work as siblings.
  relations(t, d) {
    const repo = this.issue.repo;
    const subs = d.subIssues.nodes, by = d.blockedBy.nodes, blocking = d.blocking.nodes;
    if (!d.parent && !subs.length && !by.length && !blocking.length) return null;
    const rows = [];
    if (d.parent) rows.push({ x: d.parent, lines: [] });
    const self = { x: d, lines: d.parent ? ["└"] : [], current: true };
    rows.push(self);
    const walk = (list, lines) => {
      const ordered = this.order(list);
      ordered.forEach((n, i) => {
        const l = GitHub.under(lines, i === ordered.length - 1);
        rows.push({ ...n, lines: l });
        walk(n.x.subIssues?.nodes ?? [], l);
      });
    };
    walk(subs, self.lines);
    const section = (title, list) => list.length ? v_flex()
      .child(h_flex().h(22).px(6).gap(6).items_center().text_size(10.5).font_semibold().text_color(t.blocked)
        .child(svg("mods/ada-github/skipped.svg").size(11)).child(title))
      .children(list.map((x, i) => this.relRow(t, { x, lines: [] }, repo, `${title}-${i}`))) : null;
    return v_flex().gap(8)
      .child(v_flex().children(rows.map((r, i) => this.relRow(t, r, repo, `tree-${i}`))))
      .children([section("Blocked by", by), section("Blocking", blocking)].filter(Boolean));
  }

  // Siblings in the order their blocks allow: each after the siblings it waits on (a
  // blocking cycle is cut, not followed), otherwise as GitHub lists them.
  order(list) {
    const nums = new Map(list.map((x) => [x.number, x]));
    const depth = new Map();
    const level = (x, seen) => {
      if (depth.has(x.number)) return depth.get(x.number);
      if (seen.has(x.number)) return 0;
      seen.add(x.number);
      const before = (x.blockedBy?.nodes ?? []).filter((b) => nums.has(b.number));
      const v = before.length ? 1 + Math.max(...before.map((b) => level(nums.get(b.number), seen))) : 0;
      depth.set(x.number, v);
      return v;
    };
    return list.map((x, i) => {
      const waits = (x.blockedBy?.nodes ?? []).filter((b) => b.state === "OPEN");
      return { x, i, level: level(x, new Set()), after: waits.filter((b) => nums.has(b.number)).map((b) => b.number), outside: waits.filter((b) => !nums.has(b.number)).map((b) => b.number) };
    }).sort((a, b) => a.level - b.level || a.i - b.i);
  }

  // One line of the relations tree.
  relRow(t, r, repo, id) {
    const x = r.x, height = 30, mid = 15;
    const mark = (text, strong) => div().flex_none().h(17).px(6).rounded(9).flex().items_center().text_size(10).font_medium().text_color(t.blocked)
      .when(strong, (el) => el.bg(alpha(t.blocked, 0.15))).when(!strong, (el) => el.border_1().border_color(alpha(t.blocked, 0.5))).child(text);
    return h_flex().id(`rel-${id}`).h(height).flex_none().pl(6).pr(8).items_start().rounded(6)
      .when(Boolean(r.current), (el) => el.bg(alpha(t.accent, 0.12)).border_1().border_color(alpha(t.accent, 0.6)))
      .when(!r.current, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.openIssue(x.repository?.nameWithOwner ?? repo, x.number, cx)))
      .children(this.rails(t, r.lines, height, mid))
      .child(div().pt(mid - 6).mr(7).flex_none().child(this.stateIcon(t, x, 12)))
      .child(h_flex().flex_1().min_w(0).h(height).gap(6).items_center()
        .child(div().flex_none().text_size(11).text_color(t.dim).child(`#${x.number}`))
        .child(div().flex_1().min_w(0).truncate().text_size(12).when(Boolean(r.current), (el) => el.font_semibold()).child(x.title))
        .children((r.after ?? []).map((n) => mark(`after #${n}`, false)))
        .children((r.outside ?? []).map((n) => mark(`blocked by #${n}`, true)))
        .children([this.progress(t, x.subIssuesSummary?.total, x.subIssuesSummary?.completed)].filter(Boolean)));
  }

  // A comment, as GitHub draws one: a card with the author, when, and an Author mark.
  commentCard(t, id, login, at, body, author) {
    return v_flex().id(id).relative().rounded(8).border_1().border_color(t.border).bg(t.background).overflow_hidden()
      .child(h_flex().h(34).px(10).gap(7).items_center().bg(t.surface ?? t.chrome).border_b(1).border_color(t.border)
        .child(this.avatar(t, login, 20))
        .child(div().text_size(12).font_semibold().child(login ?? "ghost"))
        .child(div().text_size(11).text_color(t.dim).child(ago(at)))
        .child(div().flex_1())
        .when(author, (el) => el.child(div().h(18).px(7).rounded(9).flex().items_center().border_1().border_color(t.border).text_size(10).text_color(t.muted).child("Author"))))
      .child(div().px(12).py(10).text_size(12.5).child(TextView.markdown(`${id}-md`, body?.trim() ? body : "_No description provided._").selectable(true)));
  }

  // One event on the rail: its mark in a circle on the line, then who did what, and when.
  eventRow(t, id, icon, color, actor, at, pieces, extra = null) {
    return v_flex().id(id)
      .child(h_flex().min_h(32).gap(10).items_center()
        .child(div().ml(4).size(24).flex_none().rounded(12).flex().items_center().justify_center().bg(t.background).border_1().border_color(t.border)
          .child(svg(icon).size(12).text_color(color ?? t.dim)))
        .child(h_flex().flex_1().min_w(0).gap(4).items_center().flex_wrap().text_size(11.5).text_color(t.muted)
          .when(Boolean(actor), (el) => el.child(this.avatar(t, actor, 16)))
          .child(div().flex_none().font_semibold().text_color(t.foreground).child(actor ?? "Someone"))
          .children(pieces)
          .child(div().flex_none().text_color(t.dim).child(ago(at)))))
      .when(Boolean(extra), (el) => el.child(div().pl(38).child(extra)));
  }

  event(t, e, i, d) {
    const repo = this.issue.repo, who = e.actor?.login ?? e.author?.login;
    const text = (s) => div().flex_none().child(s);
    const strong = (s) => div().flex_none().font_semibold().text_color(t.foreground).child(s);
    const row = (icon, color, pieces, extra) => this.eventRow(t, `ev-${i}`, icon, color, who, e.createdAt, pieces, extra);
    switch (e.__typename) {
      case "IssueComment": return this.commentCard(t, `ev-${i}`, e.author?.login, e.createdAt, e.body, e.author?.login === d.author?.login);
      case "LabeledEvent": return e.label ? row("mods/ada-git-graph/tag.svg", null, [text("added"), this.label(t, e.label)]) : null;
      case "UnlabeledEvent": return e.label ? row("mods/ada-git-graph/tag.svg", null, [text("removed"), this.label(t, e.label)]) : null;
      case "AssignedEvent": return row("mods/ada-github/user.svg", null, e.assignee?.login === who ? [text("self-assigned this")] : [text("assigned"), strong(e.assignee?.login ?? "someone")]);
      case "UnassignedEvent": return row("mods/ada-github/user.svg", null, [text("unassigned"), strong(e.assignee?.login ?? "someone")]);
      case "ClosedEvent": {
        const skipped = e.stateReason === "NOT_PLANNED" || e.stateReason === "DUPLICATE";
        return row(skipped ? "mods/ada-github/skipped.svg" : "mods/ada-github/closed.svg", skipped ? t.dim : t.ansi5, [text(skipped ? "closed this as not planned" : "closed this as completed")]);
      }
      case "ReopenedEvent": return row("mods/ada-github/issue.svg", t.ansi2, [text("reopened this")]);
      case "RenamedTitleEvent": return row("mods/ada-github/pen.svg", null, [text("changed the title")],
        v_flex().gap(2).text_size(11.5).child(div().text_color(t.dim).child(`− ${e.previousTitle}`)).child(div().text_color(t.foreground).child(`+ ${e.currentTitle}`)));
      case "CrossReferencedEvent": return e.source?.number ? row("mods/ada-github/link.svg", null, [text("mentioned this in")], this.ref(t, e.source, repo, `ev-${i}-ref`)) : null;
      case "ConnectedEvent": return e.source?.number ? row("mods/ada-github/pr.svg", null, [text("linked")], this.ref(t, { ...e.source, __typename: e.source.state ? "PullRequest" : "Issue" }, repo, `ev-${i}-ref`)) : null;
      case "ReferencedEvent": {
        const commits = e.commits ?? [e];
        return row("mods/ada-github/commit.svg", null, [text(commits.length > 1 ? `added ${commits.length} commits that referenced this` : "added a commit that referenced this")],
          v_flex().gap(3).children(commits.filter((c) => c.commit).map((c, k) => h_flex().id(`ev-${i}-c${k}`).gap(8).items_center().text_size(11.5).min_w(0)
            .child(div().flex_none().px(5).rounded(4).bg(t.raised).text_size(10.5).text_color(t.muted).child(c.commit.abbreviatedOid))
            .child(div().min_w(0).truncate().text_color(t.foreground).child(c.commit.messageHeadline)))));
      }
      case "MarkedAsDuplicateEvent": return row("mods/ada-github/skipped.svg", null, [text("marked this as a duplicate of")], e.canonical ? this.ref(t, e.canonical, repo, `ev-${i}-ref`) : null);
      case "MilestonedEvent": return row("mods/ada-github/milestone.svg", null, [text("added this to the"), strong(e.milestoneTitle), text("milestone")]);
      case "DemilestonedEvent": return row("mods/ada-github/milestone.svg", null, [text("removed this from the"), strong(e.milestoneTitle), text("milestone")]);
      case "AddedToProjectV2Event": return row("mods/ada-github/kanban.svg", null, [text("added this to"), strong(e.project?.title ?? "a project")]);
      case "ProjectV2ItemStatusChangedEvent": return row("mods/ada-github/kanban.svg", null, [
        ...(e.previousStatus ? [text("moved this from"), strong(e.previousStatus), text("to")] : [text("moved this to")]), strong(e.status || "No status"), text("in"), strong(e.project?.title ?? "a project")]);
      case "IssueTypeAddedEvent": return row("mods/ada-github/issue.svg", null, [text("added the"), this.pill(t, e.issueType?.name ?? "?", this.named(t, e.issueType?.color), false), text("issue type")]);
      case "IssueTypeChangedEvent": return row("mods/ada-github/issue.svg", null, [text("changed the issue type from"), this.pill(t, e.prevIssueType?.name ?? "?", this.named(t, e.prevIssueType?.color), false), text("to"), this.pill(t, e.issueType?.name ?? "?", this.named(t, e.issueType?.color), false)]);
      case "ParentIssueAddedEvent": return row("mods/ada-github/tree.svg", null, [text("added this as a sub-issue of")], e.parent ? this.ref(t, e.parent, repo, `ev-${i}-ref`) : null);
      case "SubIssueAddedEvent": return row("mods/ada-github/tree.svg", null, [text("added a sub-issue")], e.subIssue ? this.ref(t, e.subIssue, repo, `ev-${i}-ref`) : null);
      case "BlockedByAddedEvent": return row("mods/ada-github/skipped.svg", t.blocked, [text("marked this as blocked by")], e.blockingIssue ? this.ref(t, e.blockingIssue, repo, `ev-${i}-ref`) : null);
      case "BlockingAddedEvent": return row("mods/ada-github/skipped.svg", t.blocked, [text("marked this as blocking")], e.blockedIssue ? this.ref(t, e.blockedIssue, repo, `ev-${i}-ref`) : null);
      default: return null;
    }
  }

  // Commit references in a row by one person read as one event, as GitHub groups them.
  timeline(items) {
    const out = [];
    for (const e of items) {
      const last = out.at(-1);
      if (e.__typename === "ReferencedEvent" && last?.__typename === "ReferencedEvent" && last.actor?.login === e.actor?.login) last.commits.push(e);
      else out.push(e.__typename === "ReferencedEvent" ? { ...e, commits: [e] } : e);
    }
    return out;
  }

  issueView(t, cx) {
    const it = this.issue, det = store.details[`${it.repo}#${it.number}`] ?? {}, d = det.data;
    this.loadIssue(it.repo, it.number, cx);
    const back = h_flex().id("gh-back").h(26).px(6).gap(4).items_center().rounded(6).text_size(11.5).text_color(t.dim).cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => { this.issue = it.back ?? null; cx.notify(); })
      .child(svg("mods/workspace-chrome/chevron-left.svg").size(12)).child(it.back ? `#${it.back.number}` : this.view === "projects" ? "Project" : "Issues");
    const bar = h_flex().flex_none().px(8).py(6).gap(6).items_center().border_b(1).border_color(t.border).child(back).child(div().flex_1())
      .when(Boolean(d), (el) => el.child(this.iconButton(t, "gh-open", "mods/ada-github/external.svg", "Open on GitHub", () => exec("open", [d.url]).catch(() => null))));
    if (!d) {
      const b = this.brief(it.repo, it.number);
      return v_flex().flex_1().min_h(0).child(bar)
        .child(v_flex().p(12).gap(10)
          .when(Boolean(b), (el) => el.child(v_flex().gap(6)
            .child(h_flex().gap(6).items_center().child(this.statePill(t, b))
              .when(Boolean(b.issueType), (el) => el.child(this.pill(t, b.issueType.name, this.named(t, b.issueType.color), false))))
            .child(div().text_size(15).font_semibold().line_height(1.35).child(`${b.title}  `).child(div().text_color(t.dim).font_normal().child(`#${b.number}`)))
            .when((b.labels?.nodes ?? []).length > 0, (el) => el.child(h_flex().gap(4).flex_wrap().children(b.labels.nodes.map((l) => this.label(t, l)))))))
          .child(h_flex().gap(6).items_center().text_size(12).text_color(det.error ? t.blocked : t.dim)
            .when(!det.error, (el) => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).spin(900)))
            .child(det.error ?? `Reading #${it.number}…`)));
    }

    const project = d.projectItems.nodes.find((p) => p.fieldValueByName);
    const status = project ? this.pill(t, project.fieldValueByName.name, this.named(t, project.fieldValueByName.color)) : this.statePill(t, d);
    // The properties, as GitHub's side column: one row each, only those with a value.
    const prop = (k, v) => h_flex().min_h(26).gap(10).items_start().text_size(11.5)
      .child(div().w(84).pt(4).flex_none().text_color(t.dim).child(k))
      .child(h_flex().flex_1().min_w(0).pt(2).gap(4).items_center().flex_wrap().child(v));
    const relations = this.relations(t, d);
    const items = this.timeline(d.timelineItems.nodes);
    return v_flex().flex_1().min_h(0).child(bar)
      .child(this.scrolled(t, `issue ${it.repo}#${it.number}`, v_flex().id("gh-issue").w_full().px(12).pt(12).pb(20).gap(14)
        // Title: the project status (else the state), the title and its number, its type and repo.
        .child(v_flex().gap(6)
          .child(h_flex().gap(6).items_center().child(status)
            .when(Boolean(d.issueType), (el) => el.child(this.pill(t, d.issueType.name, this.named(t, d.issueType.color), false)))
            .child(div().text_size(11).text_color(t.dim).child(d.repository.nameWithOwner)))
          .child(div().text_size(15).font_semibold().line_height(1.35).child(`${d.title}  `).child(div().text_color(t.dim).font_normal().child(`#${d.number}`))))
        .child(v_flex().px(12).py(8).gap(1).rounded(10).border_1().border_color(t.border).bg(t.surface ?? t.chrome)
          .child(prop("Assignees", d.assignees.nodes.length ? h_flex().gap(6).flex_wrap().children(d.assignees.nodes.map((a) => h_flex().gap(4).items_center().child(this.avatar(t, a.login)).child(a.login))) : div().text_color(t.dim).child("No one")))
          .when(d.labels.nodes.length > 0, (el) => el.child(prop("Labels", h_flex().gap(4).flex_wrap().children(d.labels.nodes.map((l) => this.label(t, l))))))
          .children(d.projectItems.nodes.map((p, k) => prop(k ? "" : "Projects", h_flex().gap(6).items_center()
            .child(svg("mods/ada-github/kanban.svg").size(11).text_color(t.dim)).child(div().child(p.project.title))
            .when(Boolean(p.fieldValueByName), (el) => el.child(this.pill(t, p.fieldValueByName.name, this.named(t, p.fieldValueByName.color)))))))
          .when(Boolean(d.milestone), (el) => el.child(prop("Milestone", h_flex().gap(6).items_center()
            .child(svg("mods/ada-github/milestone.svg").size(11).text_color(t.dim)).child(div().font_medium().child(d.milestone.title))
            .child(div().text_color(t.dim).child(d.milestone.dueOn ? `due ${when(d.milestone.dueOn).slice(0, 10)}` : "no due date")))))
          .when(d.closedByPullRequestsReferences.nodes.length > 0, (el) => el.child(prop("Development", v_flex().gap(3).min_w(0)
            .children(d.closedByPullRequestsReferences.nodes.map((p, k) => this.ref(t, { ...p, __typename: "PullRequest" }, it.repo, `dev-${k}`))))))
          .when(Boolean(d.subIssuesSummary?.total), (el) => el.child(prop("Sub-issues", this.progress(t, d.subIssuesSummary.total, d.subIssuesSummary.completed, { wide: true }))))
          .child(prop("Activity", div().text_color(t.muted).child(`${d.comments.totalCount} comments · ${d.reactions.totalCount} reactions · updated ${ago(d.updatedAt)}`))))
        .when(Boolean(relations), (el) => el.child(v_flex().gap(8)
          .child(div().text_size(11).font_semibold().text_color(t.dim).child("Relationships"))
          .child(relations)))
        // The timeline: the opening post, then every comment and event on one line.
        .child(v_flex().relative().gap(12)
          .child(div().absolute().left(15).top(0).bottom(0).w(2).bg(t.border))
          .child(this.commentCard(t, "opening", d.author?.login, d.createdAt, d.body, true))
          .children(items.map((e, i) => this.event(t, e, i, d)).filter(Boolean)))));
  }

  // --- projects ---

  projectsView(t, cx) {
    if (this.project) return this.projectView(t, cx);
    this.loadProjects(cx);
    const p = this.projects ?? { list: [] }, list = p.list.filter((x) => x.linked); // the projects this repo is in
    return this.scrolled(t, "projects", v_flex().id("gh-projects").w_full().p(6)
      .children(list.map((x, i) => h_flex().id(`project-${x.id}`).h(36).flex_none().px(10).gap(8).items_center().rounded(7).cursor_pointer()
        .hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.openProject(x, cx))
        .child(svg("mods/ada-github/kanban.svg").size(14).flex_none().text_color(t.accent))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).child(x.title))
        .child(div().flex_none().text_size(10.5).text_color(t.dim).child(`#${x.number}`))))
      .when(!list.length, (el) => el.child(div().p(12).text_size(12).text_color(p.error ? t.blocked : t.dim)
        .child(p.error ?? (p.loading || hub.busy(hub.peek(this.repo)) ? "Reading projects…" : "This repo is in no project")))));
  }

  projectView(t, cx) {
    this.loadProject(cx);
    const pr = { ...this.project, ...store.projects[this.projectKey()] }, d = pr.data;
    const color = (c) => this.named(t, c);
    const options = d?.field?.options ?? [];
    const statusOf = (it) => options.find((o) => o.id === it.fieldValueByName?.optionId) ?? null;
    const isOpen = (c) => c.__typename === "DraftIssue" || c.state === "OPEN";
    // The search (see matches), with the item's project status as one more field; the status counts follow it.
    const q = query(this.projectSearch);
    const items = (d?.items ?? []).filter((it) => it.content && (!this.projectOpen || isOpen(it.content))
      && matches(it.content, q, { status: () => [statusOf(it)?.name ?? "no status"] }));
    const counts = new Map(options.map((o) => [o.id, items.filter((it) => statusOf(it)?.id === o.id).length]));
    const shown = this.projectStatus ? items.filter((it) => statusOf(it)?.id === this.projectStatus) : items;
    // Where some items are, for a progress bar: done (closed, or in the last Status option,
    // Done), under way (each option between the first and the last, the latest first), no
    // status; the rest (the first option) not started. Pull requests are left out, as the
    // milestones count.
    const last = options[options.length - 1]?.id;
    const work = (d?.items ?? []).filter((it) => it.content && it.content.__typename !== "PullRequest");
    const isDone = (it) => it.content.state === "CLOSED" || (Boolean(last) && statusOf(it)?.id === last);
    const split = (list) => {
      const left = list.filter((it) => !isDone(it));
      return { done: list.length - left.length, unknown: left.filter((it) => !statusOf(it)).length,
        under: options.slice(1, -1).reverse().map((o) => ({ n: left.filter((it) => statusOf(it)?.id === o.id).length, c: color(o.color) })) };
    };
    const said = (x, total) => [`${x.done} done`, ...options.slice(1, -1).reverse().map((o, i) => `${x.under[i].n} ${o.name}`), x.unknown ? `${x.unknown} no status` : null, `of ${total}`].filter(Boolean).join(", ");
    // The whole of what Open or All reads (the status chips and the search don't change it).
    const whole = split(work);
    const overall = this.progress(t, work.length, whole.done, whole);
    // Grouped by milestone: by due date, then by name (v0.47.0 before v0.48.0); none last.
    const byName = new Map();
    for (const it of shown) {
      const m = it.content.milestone ?? null, key = m?.title ?? "";
      if (!byName.has(key)) byName.set(key, { m, items: [] });
      byName.get(key).items.push(it);
    }
    const groups = [...byName.values()].sort((a, b) => {
      if (!a.m !== !b.m) return a.m ? -1 : 1;
      if (!a.m) return 0;
      const da = a.m.dueOn ? Date.parse(a.m.dueOn) : Infinity, db = b.m.dueOn ? Date.parse(b.m.dueOn) : Infinity;
      return da - db || a.m.title.localeCompare(b.m.title, undefined, { numeric: true });
    });
    const order = new Map(options.map((o, i) => [o.id, i]));
    for (const g of groups) g.items.sort((a, b) => (order.get(statusOf(a)?.id) ?? 99) - (order.get(statusOf(b)?.id) ?? 99) || (a.content.number ?? 0) - (b.content.number ?? 0));

    const statusChip = (id, label, n, c) => h_flex().id(`status-${id ?? "all"}`).h(24).px(8).gap(5).items_center().rounded(6).text_size(11).cursor_pointer()
      .when(this.projectStatus === id, (el) => el.bg(t.raised).text_color(t.foreground)).when(this.projectStatus !== id, (el) => el.text_color(t.muted).hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => { this.projectStatus = id; cx.notify(); })
      .when(Boolean(id), (el) => el.child(svg(`mods/ada-github/${shapeOf(options.find((o) => o.id === id))}.svg`).size(11).text_color(c)))
      .child(label).child(div().text_size(10.5).text_color(t.dim).child(String(n)));
    // The status is the icon, not a label: its shape says where it is in the Status order
    // (the first option not started, the last done, any between under way), its colour
    // is the option's. Shapes stay apart even when a project gives two options one colour.
    const slots = this.slots(shown.map((it) => it.content), { status: false, time: false });
    const shapeOf = (st) => {
      if (!st) return "nostatus";
      const i = options.findIndex((o) => o.id === st.id);
      return i === 0 ? "issue" : i === options.length - 1 ? "closed" : "progress";
    };
    const row = (it) => {
      const st = statusOf(it);
      return this.item(t, it.content, { id: `item-${it.id}`, slots, status: st, tint: st ? color(st.color) : t.dim, shape: shapeOf(st), divided: true, inset: 14 });
    };
    return v_flex().flex_1().min_h(0)
      .child(h_flex().flex_none().px(8).py(6).gap(6).items_center().border_b(1).border_color(t.border)
        .child(h_flex().id("gh-project-back").h(26).px(6).gap(4).items_center().rounded(6).text_size(11.5).text_color(t.dim).cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => { this.project = null; cx.notify(); })
          .child(svg("mods/workspace-chrome/chevron-left.svg").size(12)).child("Projects"))
        .child(div().flex_none().max_w(180).truncate().text_size(12.5).font_semibold().child(pr.title))
        .child(div().id("gh-project-search").relative().flex_1().min_w(60).h(26).px(8).flex().items_center().rounded(6).border_1().border_color(t.border).cursor_text()
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).child(Input.new(this.projectSearch).flex_1().min_w(0).h_full().text_size(12)).map(hint(this.projectSearch, "Search: #number, title, label, @assignee, status:…", 12, t, "gh-project-search")))
        .child(h_flex().flex_none().gap(2).p(2).rounded(7).border_1().border_color(t.border)
          .child(this.chip(t, "proj-open", "Open", this.projectOpen, () => { this.projectOpen = true; this.projectStatus = null; }))
          .child(this.chip(t, "proj-all", "All", !this.projectOpen, () => { this.projectOpen = false; this.projectStatus = null; })))
        .when(Boolean(d?.url), (el) => el.child(this.iconButton(t, "gh-project-open", "mods/ada-github/external.svg", "Open on GitHub", () => exec("open", [d.url]).catch(() => null)))))
      // Status: each option and how many items have it; a click shows only those.
      .when(options.length > 0, (el) => el.child(h_flex().flex_none().px(8).py(6).gap(2).flex_wrap().border_b(1).border_color(t.border)
        .child(statusChip(null, "All", items.length, null))
        .children(options.map((o) => statusChip(o.id, o.name, counts.get(o.id) ?? 0, color(o.color))))))
      // The whole project's progress, its bar ending in line with the milestones' below.
      .when(Boolean(overall), (el) => el.child(h_flex().id("gh-project-progress").flex_none().h(28).px(10).gap(8).items_center().border_b(1).border_color(t.border)
        .tooltip(`${this.projectOpen ? "Open" : "All"} issues and drafts: ${said(whole, work.length)} (pull requests not counted)`)
        .child(div().text_size(11).text_color(t.muted).child("Overall")).child(div().flex_1()).child(overall)))
      .child(this.scrolled(t, `project ${this.projectKey()}`, v_flex().id("gh-project").w_full().pb(8)
        .when(!d, (el) => el.child(div().p(12).text_size(12).text_color(pr.error ? t.blocked : t.dim).child(pr.error ?? "Reading the project…")))
        .when(Boolean(d) && Boolean(pr.loading) && pr.pages > 0, (el) => el.child(h_flex().px(12).py(6).gap(6).items_center().text_size(11).text_color(t.dim)
          .child(svg("mods/workspace-chrome/spinner.svg").size(11).spin(900)).child(`Read ${d.items.length} items so far…`)))
        .when(Boolean(d) && !shown.length, (el) => el.child(div().p(12).text_size(12).text_color(t.dim).child(q ? "No item matches" : "No items")))
        .children(groups.map((g) => {
          const key = g.m?.title ?? "(none)";
          // Folded per project (Open and All alike); a search shows every match.
          const fold = `${this.project.id} ${key}`;
          const open = Boolean(q) || !this.folded.has(fold);
          const due = g.m?.dueOn ? new Date(g.m.dueOn) : null;
          // Each milestone under a sub-header: a quiet band, ruled above and below, with a
          // little room before it so where one ends and the next begins reads at a glance.
          return v_flex().id(`ms-${key}`).flex_none()
            .child(h_flex().id(`ms-head-${key}`).h(34).mt(6).flex_none().px(10).gap(8).items_center().bg(alpha(t.raised ?? t.chrome, 0.45))
              .border_t(1).border_b(1).border_color(t.border).cursor_pointer()
              .on_click((_e, cx) => {
                open ? this.folded.add(fold) : this.folded.delete(fold);
                try { localStorage.setItem("folded", JSON.stringify([...this.folded])); } catch {}
                cx.notify();
              })
              // Only the title gives way when the row is narrow (cut with "…", whole in its
              // tooltip, with the due date); the icons, the count and the progress keep their size.
              .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim))
              .child(svg("mods/ada-github/milestone.svg").size(13).flex_none().text_color(g.m ? t.accent : t.dim))
              .child(div().id(`ms-title-${key}`).min_w(0).truncate().text_size(13).font_semibold().text_color(g.m ? t.foreground : t.muted)
                .tooltip(g.m ? (due ? `${g.m.title} (due ${due.getFullYear()}/${due.getMonth() + 1}/${due.getDate()})` : g.m.title) : "No milestone")
                .child(g.m ? g.m.title : "No milestone"))
              .child(div().flex_none().px(6).h(17).rounded(9).flex().items_center().bg(alpha(t.raised ?? t.chrome, 0.9)).text_size(10.5).text_color(t.muted).child(String(g.items.length)))
              .child(div().flex_1())
              // How far the milestone is: all its issues, as GitHub counts them (the whole
              // repository's, not only the project's); the open ones in the project by their
              // status, the open ones outside it with none known.
              .when(Boolean(g.m?.openIssues), (el) => {
                const closed = g.m.closedIssues.totalCount, opened = g.m.openIssues.totalCount, total = closed + opened;
                const here = work.filter((it) => it.content.state !== "CLOSED" && it.content.milestone?.title === g.m.title), mine = split(here);
                const x = { done: closed + mine.done, under: mine.under, unknown: mine.unknown + Math.max(0, opened - here.length) };
                const bar = this.progress(t, total, x.done, x);
                return bar ? el.child(div().id(`ms-progress-${key}`).flex_none().tooltip(`This milestone's issues: ${said(x, total)} (the whole repository's, as GitHub counts them; no status: not in this project, or none set)`).child(bar)) : el;
              })
              )
            .when(open, (el) => el.children(g.items.map(row)));
        }))));
  }

  render(cx) {
    adopt();
    if (shared(OPEN) && shared(OPEN).at !== store.asked) cx.spawn(async (cx) => this.answer(cx)); // asked just now: not left to the timer
    const t = theme();
    const loading = this.loading();
    const nav = JSON.stringify(store.nav);
    if (nav !== store.savedNav) { store.savedNav = nav; try { localStorage.setItem("nav", nav); } catch {} }
    const tab = (id, label, icon) => h_flex().id(`gh-view-${id}`).h(24).px(8).gap(5).items_center().rounded(6).text_size(12).cursor_pointer()
      .when(this.view === id, (el) => el.bg(t.raised).text_color(t.foreground)).when(this.view !== id, (el) => el.text_color(t.dim).hover((s) => s.text_color(t.foreground)))
      .on_click((_e, cx) => {
        if (this.view === id) { this.issue = null; if (id === "projects") this.project = null; }
        this.view = id;
        if (id === "issues") this.loadIssues(cx);
        cx.notify();
      })
      .child(svg(icon).size(13)).child(label);
    const c = this.cache[`${this.repo} ${this.scope}`];
    return v_flex().id("github").relative().size_full().min_h(0).rounded(10).overflow_hidden()
      .bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(13)
      .child(h_flex().h(42).flex_none().px(10).gap(6).items_center().border_b(1).border_color(t.border)
        .child(h_flex().gap(2).p(2).rounded(8).border_1().border_color(t.border)
          .child(tab("issues", "Issues", "mods/ada-github/issue.svg"))
          .child(tab("projects", "Projects", "mods/ada-github/kanban.svg")))
        .when(this.view === "issues" && Boolean(c?.total), (el) => el.child(div().px(5).py(1).rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.muted).child(String(c.total))))
        .child(div().flex_1())
        // The repo comes from the folder's git remote. It can be switched only between the
        // folder's own: several GitHub remotes, or the repos of a folder of repos.
        .when(Boolean(this.repo), (el) => {
          const remote = (this.remotes ?? []).find((x) => x.repo === this.repo) ?? null;
          const can = (this.remotes?.length ?? 0) > 1 || (this.children?.length ?? 0) > 1;
          return el.child(h_flex().id("gh-repo").min_w(0).h(26).px(6).gap(4).items_center().rounded(6).text_size(11).text_color(this.menu ? t.foreground : t.dim)
            .tooltip(remote ? `git remote ${remote.name}: ${remote.repo}` : this.repo)
            .when(can, (x) => x.cursor_pointer().when(Boolean(this.menu), (y) => y.bg(t.hover)).hover((y) => y.bg(t.hover).text_color(t.foreground))
              .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
              .on_click((_e, cx) => { this.menu = !this.menu; cx.notify(); }))
            .child(svg("mods/workspace-chrome/git-branch.svg").size(11).flex_none())
            .when(Boolean(this.child) && (this.children?.length ?? 0) > 1, (x) => x.child(div().flex_none().text_color(t.muted).child(`${this.child} ·`)))
            .when(Boolean(remote), (x) => x.child(div().flex_none().text_color(t.muted).font_medium().child(remote.name)))
            .child(div().min_w(0).truncate().child(this.repo))
            .when(can, (x) => x.child(svg("mods/workspace-chrome/chevron-down.svg").size(10).flex_none())));
        })
        .when(Boolean(this.repo), (el) => el.child(this.iconButton(t, "gh-refresh", "mods/ada-github/refresh.svg", "Read again", (cx) => this.refresh(cx), Boolean(loading)))))
      .when(!this.repo, (el) => el.child(this.emptyView(t)))
      .when(Boolean(this.repo) && Boolean(this.issue), (el) => el.child(this.issueView(t, cx)))
      .when(Boolean(this.repo) && !this.issue && this.view === "issues", (el) => el.child(this.issuesView(t)))
      .when(Boolean(this.repo) && !this.issue && this.view === "projects", (el) => el.child(this.projectsView(t, cx)))
      // While the switcher is open, a press anywhere else only closes it.
      .when(Boolean(this.menu), (el) => el
        .child(div().id("gh-menu-backdrop").absolute().inset_0().on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.menu = false; cx.notify(); }))
        .child(this.repoMenu(t)));
  }
}
