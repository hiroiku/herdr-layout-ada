// A repo's GitHub data, read once for every panel that shows it: the GitHub panel's issue
// lists and projects, and the Issues graph. One read gives the open issues (all of them),
// the closed ones changed last, the milestones' progress and the projects, so two panels
// on the same repo cost what one did. A project (which can span repos) is read the same
// way, once for the GitHub panel's project view and the Issues graph's Project tab.
//
// A mod can't import from another mod's folder, so each mod that uses this has its own
// copy of the file (mods/ada-github/hub.js, mods/ada-issue-flow/hub.js). The copies keep what was
// read in one place on globalThis, which every mod shares: keep them identical, and
// change VERSION when the shape of what is kept changes.
//
// What was read is also kept on disk (data/github-hub/), so a restart or a panel opened
// later shows the last read at once, while it is read again behind it (the panels show
// a spinner while a read is under way).
//
// GitHub can only be asked, never heard from, so what is shown is kept current the way
// polling clients do it, cheapest first:
//   - every CHECK, while a panel shows it, a check that costs nothing when nothing changed:
//     for a repo, its most recently updated issue asked with the last ETag (an unchanged
//     answer is a 304, which GitHub doesn't count); for a project, its updatedAt (which
//     moves with any item's status or content);
//   - when it changed, only what changed: the issues updated since the last read, the
//     project items whose updatedAt moved;
//   - every FULL, the whole again: what the checks can't see (an issue's "blocked by" or
//     parent changing doesn't move its updatedAt; an issue deleted or moved away).
// Coming to a repo (focus moved to it) checks it at once, even if it was checked a moment
// ago: the check is free. Anything that costs waits until the panels have stayed: a check
// of a project SETTLE, a whole read LINGER. Passing over a repo or project costs nothing.
import { exec, appHome, readTextFile, writeTextFile } from "herdr";

const VERSION = 1;
const hub = (globalThis[`__adaGitHub${VERSION}`] ??= { repos: {}, rev: 0 });

export const CHECK = 60 * 1000;     // a shown repo or project is checked for changes this often
export const FULL = 10 * 60 * 1000; // and read whole this often
export const STALE = FULL;
const SETTLE = 1500;                // shown this long before a check that costs is made (there being something to show meanwhile)
const LINGER = 5000;                // shown this long before a whole read is made
const DEAD = 2 * 60 * 1000;         // a read silent for this long was lost (its panel closed): it can be taken again
const PAGES = 12;                   // up to 1,200 open issues, 100 a page
const DELTA_PAGES = 3;              // more changed issues than 300 since the last read: read it whole

// Everything either panel shows of an issue in a list.
const ISSUE = `fragment I on Issue{number title url state stateReason updatedAt closedAt
  issueType{name color} labels(first:6){nodes{name color}} assignees(first:4){nodes{login}}
  comments{totalCount} milestone{title dueOn} parent{number title state url}
  subIssuesSummary{total completed percentCompleted}
  closedByPullRequestsReferences(first:3){nodes{number state isDraft}}
  blockedBy(first:10){nodes{number title state repository{nameWithOwner}}} blocking(first:0){totalCount}
  projectItems(first:3){nodes{id project{id} fieldValueByName(name:"Status"){... on ProjectV2ItemFieldSingleSelectValue{name optionId}}}}}`;
// The first request: the first hundred open issues with everything that is read once.
// Open issues are read oldest first, an order that holds still while the pages are read.
// A project's count of open items tells whether the open issues here are all of them.
const Q_HEAD = `query($owner:String!,$name:String!){
  repository(owner:$owner,name:$name){
    issues(first:100,states:OPEN,orderBy:{field:CREATED_AT,direction:ASC}){totalCount pageInfo{hasNextPage endCursor} nodes{...I}}
    closed:issues(first:100,states:CLOSED,orderBy:{field:UPDATED_AT,direction:DESC}){totalCount pageInfo{hasNextPage endCursor} nodes{...I}}
    milestones(first:100,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{title closedIssues:issues(first:0,states:CLOSED){totalCount} openIssues:issues(first:0,states:OPEN){totalCount}}}
    projectsV2(first:20){nodes{id title number closed url open:items(first:0,query:"is:open"){totalCount} field(name:"Status"){... on ProjectV2SingleSelectField{options{id name color}}}}}}
  repositoryOwner(login:$owner){... on User{projectsV2(first:30){nodes{id title number closed}}} ... on Organization{projectsV2(first:30){nodes{id title number closed}}}}}
${ISSUE}`;
const Q_MORE = `query($owner:String!,$name:String!,$after:String!){repository(owner:$owner,name:$name){
  issues(first:100,after:$after,states:OPEN,orderBy:{field:CREATED_AT,direction:ASC}){totalCount pageInfo{hasNextPage endCursor} nodes{...I}}}}
${ISSUE}`;
// The issues (open or closed) updated since a time, oldest change first.
const Q_SINCE = `query($owner:String!,$name:String!,$since:DateTime!,$after:String){repository(owner:$owner,name:$name){
  issues(first:100,after:$after,filterBy:{since:$since},orderBy:{field:UPDATED_AT,direction:ASC}){pageInfo{hasNextPage endCursor} nodes{...I}}}}
${ISSUE}`;

// A project's open items, as the GitHub panel lists them (an issue with what the graph
// needs too), and, when asked, its issues closed in the last DONE_DAYS (only what a closed
// issue shows). A project can hold several repos' issues: each says which it is.
const MS_PROGRESS = "milestone{closedIssues:issues(first:0,states:CLOSED){totalCount} openIssues:issues(first:0,states:OPEN){totalCount}}";
const ITEM = `id updatedAt fieldValueByName(name:"Status"){... on ProjectV2ItemFieldSingleSelectValue{name optionId}}
    content{__typename
      ... on Issue{...I ${MS_PROGRESS} repository{nameWithOwner}}
      ... on PullRequest{number title state updatedAt url repository{nameWithOwner} assignees(first:4){nodes{login}} labels(first:6){nodes{name color}} comments{totalCount} milestone{title dueOn} ${MS_PROGRESS}}
      ... on DraftIssue{title}}`;
const DONE_ITEM = `id updatedAt content{... on Issue{number title url state stateReason closedAt milestone{title dueOn} parent{number title state url} repository{nameWithOwner}}}`;
const Q_PROJECT = `query($id:ID!,$open:Boolean!,$done:Boolean!,$after:String,$doneAfter:String,$since:String){node(id:$id){... on ProjectV2{title url updatedAt
  field(name:"Status"){... on ProjectV2SingleSelectField{options{id name color}}}
  items(first:100,after:$after,query:"is:open") @include(if:$open){pageInfo{hasNextPage endCursor} nodes{${ITEM}}}
  done:items(first:100,after:$doneAfter,query:$since) @include(if:$done){pageInfo{hasNextPage endCursor} nodes{${DONE_ITEM}}}}}}
${ISSUE}`;
// The checks: when the project last changed; then which items, by when each last did.
const Q_PROJECT_AT = `query($id:ID!){node(id:$id){... on ProjectV2{updatedAt field(name:"Status"){... on ProjectV2SingleSelectField{options{id name color}}}}}}`;
const Q_PROJECT_IDS = `query($id:ID!,$open:Boolean!,$done:Boolean!,$after:String,$doneAfter:String,$since:String){node(id:$id){... on ProjectV2{updatedAt
  items(first:100,after:$after,query:"is:open") @include(if:$open){pageInfo{hasNextPage endCursor} nodes{id updatedAt}}
  done:items(first:100,after:$doneAfter,query:$since) @include(if:$done){pageInfo{hasNextPage endCursor} nodes{id updatedAt}}}}}`;
const Q_ITEMS = `query($ids:[ID!]!){nodes(ids:$ids){... on ProjectV2Item{${ITEM} isArchived}}}
${ISSUE}`;
export const DONE_DAYS = 7;
const PROJECT_PAGES = 10;

// The issues are what matters: a part GitHub refused (projects, without the scope for
// them) comes back null beside them and is left out rather than failing the read.
async function gql(query, vars, ok = (d) => d?.data?.repository?.issues) {
  const args = ["api", "graphql", "-f", `query=${query}`];
  for (const [k, v] of Object.entries(vars)) {
    if (v == null) continue;
    if (Array.isArray(v)) for (const x of v) args.push("-f", `${k}[]=${x}`);
    else args.push(typeof v === "boolean" ? "-F" : "-f", `${k}=${v}`);
  }
  const r = await exec("gh", args, { timeout: 60000 });
  let d = null;
  try { d = JSON.parse(r.stdout); } catch {}
  if (!ok(d)) throw new Error(d?.errors?.[0]?.message || (r.stderr ?? "").trim().split("\n").pop() || "gh failed");
  return d.data;
}

// --- disk ---

const disk = (hub.disk ??= {}); // path -> the text last read or written there (a write must name it)
const DIR = () => `${appHome()}/data/github-hub`;
const pathOf = (kind, id) => `${DIR()}/${kind}-${String(id).replace(/[^A-Za-z0-9_.-]+/g, "--")}.json`;
// The last read from disk, put in place unless a read from GitHub got there first.
async function restore(kind, id, e) {
  if (e.restored) return false;
  e.restored = true;
  const path = pathOf(kind, id);
  const text = await readTextFile(path).catch(() => null);
  disk[path] = text;
  let kept = null;
  try { kept = JSON.parse(text); } catch {}
  if (kept?.v !== VERSION || !kept.value || (e.at && !e.partial)) return false;
  Object.assign(e, kept.value, { partial: false });
  hub.rev++;
  return true;
}
// Keeps a read for next time. Past what readTextFile can read back (1 MiB), it isn't kept.
async function save(kind, id, value) {
  const path = pathOf(kind, id), text = JSON.stringify({ v: VERSION, value });
  if (text.length > 1000000) return;
  for (let i = 0; i < 2; i++) {
    try {
      if (!(path in disk) || i) {
        await exec("mkdir", ["-p", DIR()]).catch(() => null);
        disk[path] = await readTextFile(path).catch(() => null);
      }
      await writeTextFile(path, text, disk[path]);
      disk[path] = text;
      return;
    } catch {}
  }
}
const keepRepo = (repo, e) => save("repo", repo, { open: e.open, total: e.total, capped: e.capped, closed: e.closed, milestones: e.milestones, projects: e.projects, at: e.at, fullAt: e.fullAt, etag: e.etag, since: e.since });
const keepProject = (id, e) => save("project", id, { data: e.data, done: e.done, doneAt: e.doneAt, at: e.at, fullAt: e.fullAt, updatedAt: e.updatedAt });

// --- when to ask ---

// Changes whenever anything kept here does: a panel that sees a new number draws again.
export const rev = () => hub.rev;
export const busy = (e) => Boolean(e?.loading) && Date.now() - e.loading < DEAD;
// Checked lately and read whole lately: nothing to ask for.
export const fresh = (e) => Boolean(e?.at) && Date.now() - e.at < CHECK && Date.now() - (e.fullAt ?? e.at) < FULL;
// Read to the end at least once, and so safe to count on as the whole.
export const whole = (e) => Boolean(e?.at) && !e.partial;
// Whether it is time to read it whole.
const due = (e) => e.partial || !e.fullAt || Date.now() - e.fullAt >= FULL;

// Whether an entry is read now, and how (e.kind: "full" or "check"). The panels showing it
// ask every tick, so how long they have gone on asking says whether focus stayed on it.
//   nothing whole to show (or `force`): read whole at once;
//   a whole read due: once they have stayed LINGER;
//   just come to it, and its check is `free`: a check at once;
//   checked longer ago than CHECK, or `missing` a part: a check once they stayed SETTLE.
function take(e, force, { missing = false, free = false } = {}) {
  const now = Date.now();
  if (busy(e)) return false;
  const arrived = now - (e.askedAt ?? 0) > 2500; // a new run of asking
  if (arrived) e.since0 = now;
  e.askedAt = now;
  const stayed = now - e.since0;
  let kind = null;
  if (force) kind = "full";
  else if (now < (e.retryAt ?? 0)) return false;
  else if (!e.at || e.partial) kind = "full";
  else if (due(e) && stayed >= LINGER) kind = "full";
  else if (free && arrived && e.since) kind = "check";
  else if ((now - e.at >= CHECK || missing) && stayed >= SETTLE) kind = "check";
  if (!kind) return false;
  Object.assign(e, { kind, force, loading: now });
  hub.rev++;
  return true;
}
function failed(e, err) {
  e.error = String(err?.message ?? err);
  e.retryAt = Date.now() + CHECK;
}

// --- repos ---

// What is kept for a repo, or null:
//   open       every open issue, oldest first (while `partial`, only the pages read so far)
//   total      how many open issues GitHub counts; `capped` when more than are read
//   closed     { issues, total, after }: the hundred closed issues changed last (and any
//              closed since, first)
//   milestones title -> { closedIssues, openIssues } (each a { totalCount }), as of the last whole read
//   projects   the open projects, the repo's first ({ linked, url, open: its count of open
//              items, options: its Status options }), then its owner's; null when unread
//   at (last checked), fullAt (last read whole), loading (when the read under way last
//   moved, else 0), error
export const peek = (repo) => hub.repos[repo] ?? null;

// Takes the read of a repo. True: the caller now calls read(). False: there is nothing to
// read yet, or somebody is reading it; what they read shows up through rev().
export function claim(repo, force = false) {
  const e = (hub.repos[repo] ??= { open: [], partial: true, total: 0, capped: false, closed: { issues: [], total: 0, after: null }, milestones: {}, projects: null, at: 0, loading: 0, error: null });
  return take(e, force, { free: true });
}

// Reads a claimed repo: whole when due (a first read shows each page as it lands, `step`
// is called; a read again keeps what is there until the new one is whole), else a check.
export async function read(repo, step) {
  const e = hub.repos[repo];
  let kind = e.kind;
  // What was on disk: recent enough to show as it is, or to check rather than read whole.
  if ((await restore("repo", repo, e)) && !e.force) {
    if (fresh(e)) { e.loading = 0; hub.rev++; step?.(); return; }
    if (!due(e)) kind = "check";
  }
  step?.();
  try {
    if (kind === "check" && (await check(repo, e))) e.at = Date.now();
    else await readWhole(repo, e, step);
    e.error = null;
    keepRepo(repo, e);
  } catch (err) {
    failed(e, err);
  }
  e.loading = 0;
  hub.rev++;
}

async function readWhole(repo, e, step) {
  const [owner, name] = repo.split("/");
  const moved = () => { e.loading = Date.now(); hub.rev++; step?.(); };
  // The ETag first: a change made while the pages are read is seen by the next check.
  const probe = await headOf(repo, null).catch(() => null);
  const d = await gql(Q_HEAD, { owner, name }), r = d.repository;
  const mine = (r.projectsV2?.nodes ?? []).filter((p) => p && !p.closed)
    .map((p) => ({ id: p.id, title: p.title, number: p.number, url: p.url, linked: true, open: p.open?.totalCount ?? null, options: p.field?.options ?? null }));
  const theirs = (d.repositoryOwner?.projectsV2?.nodes ?? []).filter((p) => p && !p.closed && !mine.some((x) => x.id === p.id))
    .map((p) => ({ id: p.id, title: p.title, number: p.number }));
  const head = {
    closed: { issues: r.closed?.nodes ?? [], total: r.closed?.totalCount ?? 0, after: r.closed?.pageInfo.hasNextPage ? r.closed.pageInfo.endCursor : null },
    milestones: Object.fromEntries((r.milestones?.nodes ?? []).filter(Boolean).map((m) => [m.title, { closedIssues: m.closedIssues, openIssues: m.openIssues }])),
    projects: r.projectsV2 || d.repositoryOwner ? [...mine, ...theirs] : null,
  };
  const first = e.partial;
  let page = r.issues;
  const open = [...page.nodes];
  if (first) { Object.assign(e, head, { open: [...open], total: page.totalCount }); moved(); }
  for (let i = 1; page.pageInfo.hasNextPage && i < PAGES; i++) {
    page = (await gql(Q_MORE, { owner, name, after: page.pageInfo.endCursor })).repository.issues;
    open.push(...page.nodes);
    if (first) { e.open = [...open]; moved(); } else e.loading = Date.now();
  }
  // An issue opened while the pages were read can come twice: the later one is kept.
  const by = new Map(open.filter(Boolean).map((x) => [x.number, x]));
  const now = Date.now();
  Object.assign(e, head, { open: [...by.values()], partial: false, total: page.totalCount, capped: page.pageInfo.hasNextPage, at: now, fullAt: now });
  e.since = latest([...e.open, ...e.closed.issues]);
  if (probe?.etag) e.etag = probe.etag;
}

// The repo's most recently updated issue, asked with the last ETag: { etag } when it
// changed, null when it didn't (a 304, free).
async function headOf(repo, etag) {
  const r = await exec("gh", ["api", "-i", ...(etag ? ["-H", `If-None-Match: ${etag}`] : []), `repos/${repo}/issues?state=all&sort=updated&direction=desc&per_page=1`], { timeout: 30000 });
  const out = r.stdout ?? "", status = Number(/^HTTP\/[\d.]+ (\d+)/.exec(out)?.[1]);
  if (status === 304) return null;
  if (status !== 200) throw new Error((r.stderr ?? "").trim().split("\n").pop() || `GitHub answered ${status || "nothing"}`);
  return { etag: /^etag:\s*(.+?)\s*$/im.exec(out)?.[1] ?? null };
}
const latest = (xs) => xs.reduce((m, x) => (x?.updatedAt && x.updatedAt > m ? x.updatedAt : m), "") || null;

// A check: nothing changed (true), or what changed merged in (true), or too much changed
// to merge (false: read it whole).
async function check(repo, e) {
  if (!e.since) return false;
  const head = await headOf(repo, e.etag);
  if (!head) return true;
  const [owner, name] = repo.split("/");
  // A minute back: an update stamped just before the last read finished is read again, not missed.
  const since = new Date(Date.parse(e.since) - 60000).toISOString();
  const got = [];
  let after = null;
  for (let i = 0; ; i++) {
    if (i === DELTA_PAGES) return false;
    const page = (await gql(Q_SINCE, { owner, name, since, after })).repository.issues;
    got.push(...page.nodes.filter(Boolean));
    if (!page.pageInfo.hasNextPage) break;
    after = page.pageInfo.endCursor;
  }
  mergeIssues(repo, got);
  e.etag = head.etag;
  e.since = latest([...got, { updatedAt: e.since }]);
  return true;
}

// Issues read anywhere (a repo's check, a project's) put in every place that keeps them:
// the repo's lists, and the projects' items.
function mergeIssues(repo, xs) {
  const e = hub.repos[repo];
  if (e && !e.partial) {
    let open = [...e.open], closed = [...e.closed.issues];
    for (const x of xs) {
      const i = open.findIndex((o) => o?.number === x.number), j = closed.findIndex((o) => o?.number === x.number);
      if (x.state === "OPEN") {
        if (i >= 0) open[i] = { ...open[i], ...x }; else { open.push(x); e.total++; }
        if (j >= 0) { closed.splice(j, 1); e.closed.total--; }
      } else {
        if (i >= 0) { open.splice(i, 1); e.total--; }
        if (j >= 0) closed.splice(j, 1); else e.closed.total++;
        closed.unshift(x);
      }
    }
    closed.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    e.open = open;
    e.closed = { ...e.closed, issues: closed };
  }
  for (const p of Object.values(projects)) {
    if (!p.data) continue;
    let hit = false;
    const items = p.data.items.map((it) => {
      const x = it.content?.number != null && it.content.repository?.nameWithOwner === repo ? xs.find((y) => y.number === it.content.number) : null;
      if (!x) return it;
      hit = true;
      return { ...it, content: { ...it.content, ...x, milestone: x.milestone ? { ...it.content.milestone, ...x.milestone } : null } };
    });
    if (hit) p.data = { ...p.data, items };
  }
}

// An issue as any read here has it (the lists' fields: no body, no timeline), or null.
export function find(repo, number) {
  const r = hub.repos[repo];
  const hit = r && (r.open.find((x) => x?.number === number) ?? r.closed.issues.find((x) => x?.number === number));
  if (hit) return hit;
  for (const e of Object.values(projects)) {
    const it = e.data?.items.find((i) => i.content?.number === number && i.content.repository?.nameWithOwner === repo);
    if (it) return it.content;
  }
  return null;
}

// --- projects ---

const projects = (hub.projects ??= {});
// What is kept for a project, or null:
//   data       { title, url, field: { options }, items }: its open items (a project item:
//              { id, updatedAt, fieldValueByName, content }), as the GitHub panel's project view takes them
//   done       its issues closed in the last DONE_DAYS (null until asked for; each with
//              _item, _at: its item's id and updatedAt), read at `doneAt`
//   updatedAt  the project's, when last read
//   at, fullAt, loading, error, partial (while a first read has only some pages)
export const peekProject = (id) => projects[id] ?? null;
export const projectIds = () => Object.keys(projects);
// Whether what was read covers the closed issues too.
export const withDone = (e) => Boolean(e?.doneAt) && Date.now() - e.doneAt < FULL;

// As claim(), for a project. `done`: the closed issues are wanted as well.
export function claimProject(id, force = false, done = false) {
  const e = (projects[id] ??= { data: null, done: null, doneAt: 0, partial: true, at: 0, loading: 0, error: null });
  if (busy(e)) return false;
  e.wantsDone = done;
  return take(e, force, { missing: done && !withDone(e) });
}

export async function readProject(id, step) {
  const e = projects[id], done = e.wantsDone;
  let kind = e.kind;
  if ((await restore("project", id, e)) && !e.force) {
    if (fresh(e) && (!done || withDone(e))) { e.loading = 0; hub.rev++; step?.(); return; }
    if (!due(e)) kind = "check";
  }
  step?.();
  try {
    if (kind === "check" && (!done || e.done) && (await checkProject(id, e, done))) e.at = Date.now();
    else await readProjectWhole(id, e, step, done);
    e.error = null;
    keepProject(id, e);
  } catch (err) {
    failed(e, err);
  }
  e.loading = 0;
  hub.rev++;
}

const sinceDone = () => `is:closed closed:>=${new Date(Date.now() - DONE_DAYS * 86400000).toISOString().slice(0, 10)}`;
const doneOf = (n) => (n?.content?.number ? { ...n.content, _item: n.id, _at: n.updatedAt } : null);

async function readProjectWhole(id, e, step, done) {
  // Open items read lately are not read again when only the closed ones are missing.
  const wantsOpen = e.force || due(e) || !e.data || Date.now() - e.at >= CHECK;
  let after = null, doneAfter = null, open = wantsOpen, more = done, node = open ? null : { title: e.data.title, url: e.data.url, field: e.data.field };
  let updatedAt = e.updatedAt;
  const items = [], closed = [];
  for (let i = 0; i < PROJECT_PAGES && (open || more); i++) {
    const d = await gql(Q_PROJECT, { id, open, done: more, after, doneAfter, since: sinceDone() }, (d) => d?.data?.node);
    node = { title: d.node.title ?? node?.title, url: d.node.url ?? node?.url, field: d.node.field ?? node?.field };
    if (i === 0) updatedAt = d.node.updatedAt;
    if (open) { items.push(...d.node.items.nodes); open = d.node.items.pageInfo.hasNextPage; after = d.node.items.pageInfo.endCursor; }
    if (more) { closed.push(...d.node.done.nodes.map(doneOf).filter(Boolean)); more = d.node.done.pageInfo.hasNextPage; doneAfter = d.node.done.pageInfo.endCursor; }
    if (e.partial && open) { e.data = { ...node, items: [...items] }; e.loading = Date.now(); hub.rev++; step?.(); }
    else e.loading = Date.now();
  }
  const now = Date.now();
  if (wantsOpen) Object.assign(e, { data: { ...node, items }, partial: false, at: now, fullAt: now, updatedAt });
  if (done) Object.assign(e, { done: closed, doneAt: now });
  shareIssues(items.map((it) => it.content));
}

// A check: the project's updatedAt; when it moved, which items did, and only those read.
// False: too many to merge (read it whole).
async function checkProject(id, e, done) {
  const head = (await gql(Q_PROJECT_AT, { id }, (d) => d?.data?.node)).node, at = head.updatedAt;
  // The Status options are read on every check too: renaming one moves no item, and
  // may not move the project's updatedAt either.
  if (head.field && JSON.stringify(head.field) !== JSON.stringify(e.data?.field)) e.data = { ...e.data, field: head.field };
  if (at && at === e.updatedAt) { if (done) e.doneAt = Date.now(); return true; }
  // Which items there are and when each changed: a light read, a page per hundred.
  const d = { updatedAt: at, items: { nodes: [] }, done: { nodes: [] } };
  let after = null, doneAfter = null, open = true, more = done;
  for (let i = 0; open || more; i++) {
    if (i === PROJECT_PAGES) return false;
    const r = (await gql(Q_PROJECT_IDS, { id, open, done: more, after, doneAfter, since: sinceDone() }, (d) => d?.data?.node)).node;
    d.updatedAt = r.updatedAt;
    if (open) { d.items.nodes.push(...r.items.nodes); open = r.items.pageInfo.hasNextPage; after = r.items.pageInfo.endCursor; }
    if (more) { d.done.nodes.push(...r.done.nodes); more = r.done.pageInfo.hasNextPage; doneAfter = r.done.pageInfo.endCursor; }
  }
  const had = new Map(e.data.items.map((it) => [it.id, it.updatedAt]));
  const hadDone = new Map((e.done ?? []).map((x) => [x._item, x._at]));
  const want = [
    ...d.items.nodes.filter((n) => had.get(n.id) !== n.updatedAt).map((n) => n.id),
    ...(done ? d.done.nodes.filter((n) => hadDone.get(n.id) !== n.updatedAt).map((n) => n.id) : []),
  ];
  if (want.length > 300) return false; // as much as reading it whole
  const got = new Map();
  for (let i = 0; i < want.length; i += 100) {
    const r = await gql(Q_ITEMS, { ids: [...new Set(want.slice(i, i + 100))] }, (d) => Array.isArray(d?.data?.nodes));
    for (const n of r.nodes) if (n?.id && !n.isArchived) got.set(n.id, n);
  }
  // The open items in GitHub's order, each the one just read or the one kept.
  const kept = new Map(e.data.items.map((it) => [it.id, it]));
  const items = d.items.nodes.map((n) => got.get(n.id) ?? kept.get(n.id)).filter(Boolean);
  e.data = { ...e.data, items };
  if (done) {
    const keptDone = new Map((e.done ?? []).map((x) => [x._item, x]));
    e.done = d.done.nodes.map((n) => (got.has(n.id) ? doneOf(got.get(n.id)) : keptDone.get(n.id))).filter(Boolean);
    e.doneAt = Date.now();
  }
  e.updatedAt = d.updatedAt;
  shareIssues([...got.values()].map((n) => n.content));
  return true;
}

// A project's issues, newer than what a repo kept of them, put in the repo too.
function shareIssues(xs) {
  const by = new Map();
  for (const x of xs) {
    const repo = x?.repository?.nameWithOwner, e = repo && hub.repos[repo];
    if (!e || e.partial || x.number == null || !x.updatedAt) continue;
    const old = e.open.find((o) => o?.number === x.number) ?? e.closed.issues.find((o) => o?.number === x.number);
    if (old && old.updatedAt >= x.updatedAt && JSON.stringify(old.projectItems) === JSON.stringify(x.projectItems)) continue;
    if (!by.has(repo)) by.set(repo, []);
    by.get(repo).push(x);
  }
  for (const [repo, list] of by) mergeIssues(repo, list);
}
