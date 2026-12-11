# ADA

A dark, quiet workspace for running many coding agents at once. The left sidebar lists
every space with its tabs, panes and agents on one tree, the questions agents are waiting
on, and how much of each Claude Code and Codex account's 5-hour and weekly limits is used
and where it is headed. The work area shows the tab's panes beside an optional side panel
(Files, Git, GitHub issues and projects) and, under them, a timeline of every agent session.

![ADA](preview.png)

## What you see

Left to right: a 268px sidebar on the `chrome` background, then the work area.

**Sidebar, top to bottom**

1. **Brand row** (46px, drags the window): Herdr's shipped `workspace-chrome` header.
2. **Spaces** (fills what is left, at least 90px). Each space is a row with a 14px
   colored avatar and its name in 11.5px medium `muted` text, a red count of asks waiting
   in it, its repo's branch where unusual, and a chevron that folds it. Under it, its tabs:
   a 18px number badge and the tab name in 13px `foreground` (semibold for the tab in
   front). Under each tab, its panes and the agents in them on a thin rail, each with its
   program icon, branch, age and a status glyph; sub-agents one level deeper. Spaces after
   the first have 10px above them. Folded tabs say "N panes", folded spaces "N tabs".
3. **Asks** (as tall as its cards, at most about half the column; just its 32px heading
   when nothing waits). Heading: "Asks", a red count, "N today" at the right. Each waiting
   question is a small card: agent icon, name, space, age; a colored dot for its kind
   (approval, decision, question, stopped) and the question in 11.5px; its options as
   numbered rows (the recommended one ringed in `accent`); icons to type a different
   answer, open the terminal and dismiss.
4. **Usage** (as tall as its rows unless Spaces would have to scroll; then it scrolls in
   at least 76px). Heading: "Usage", when it was last read, a refresh button. One row per
   signed-in account: the Claude mark (`#d97757`) or the Codex icon, the account's email,
   a red or yellow dot when its last read failed or its token expired, a red "back Sat
   14:59" when a limit is used up or "out ~20:34" when the pace runs out before the reset,
   and credits with thousands separators ("7,810 cr"). Under it two 12px meters side by
   side, 5h and 7d: a 4px track, the used share, a faint "ghost" to where the current pace
   reaches by the reset (red past 100%), a 1.5px needle at "now" in the window with a
   `chrome` halo, and the percent right-aligned in 26px.
5. **Footer** (69px): Herdr's shipped `workspace-chrome` footer (Settings, Add machine).

**Work area, top to bottom**

1. **Tab bar** (42px, drags the window): the space's tabs as 29px rounded chips (program
   icon, name, a spinner while working, a dot when blocked or done, a close × on the
   active one), then `+`, then Files, Git and Issues buttons for the side panel.
2. **Body** (8px padding and gaps): the tab's panes, and at the right a 368px side panel
   (hidden until a button opens it) holding one of
   - Files (shipped `files`),
   - Git: a 34px header with Changes / History tabs over shipped `changes` and a commit
     graph (every branch, remote and tag; lanes in their own colors),
   - GitHub: Issues and Projects of the focused pane's repo.
3. **Bottom panel** (320px, hidden until the status bar's agent count is clicked), with
   an Agents / Issues / Project switch at its top left:
   - Agents: the tab's agent sessions (Running, or All including past ones; a search
     field filters) as rows of session and subagents with status, profile, model,
     effort, tokens, branch and what it is doing now, beside a time axis (1h, 5h, 1d,
     7d) where busy stretches are bars.
   - Issues: the focused repo's open issues as a dependency graph. Columns are Done
     (closed within 1d, 3d or 7d, or Off), In progress, Ready, then "Blocked · N steps
     away" by the longest chain of open blockers; arrows run from blocker to blocked
     and light up as a chain under the pointer. Rows are milestones (a child takes its
     parent's), else the topmost parent, else the rest; inside a row each parent with
     children there is a sub-row joined by a thin branch. Cards are 24px: the Status
     icon of the issue's project (shape by position in the Status order, the option's
     color), number, title, then badges (→N it unblocks, sub-issue count, PR, branch,
     the agent on it as a chip that focuses its pane). Rows fold (remembered), long
     Ready lists collapse to "N ready", the row under the pointer is faintly lit, and a
     click opens the issue in the GitHub panel.
   - Project: the same graph for a GitHub project the repo is in (a switch when there
     are several).
4. **Status bar** (28px): Herdr's status line; the agent count lights up while the
   timeline is shown.

## How it behaves

- **Agent status** shows the same way everywhere: working is a spinning ring in
  `working`, blocked a red `!` or dot in `blocked`, done a dot in `done`, idle a faint
  ring. A space or tab with a waiting ask gets a red count.
- **Spaces**: click a space, tab, pane or agent to go there; right-click for its menu.
  Drag a space, tab or pane to move it: the dragged row fades to 50% and a 2px `accent`
  line shows where it lands (a pane dropped on a tab joins it). Chevrons fold a space or a
  tab; the folds are remembered.
- **Tab bar**: click to select, double-click to rename, right-click for the menu, wheel
  or swipe to step through tabs. Dragging a tab fades it and shows a 2px `accent` line
  where it lands (inside the first or last tab at the ends).
- **Asks**: an agent that stops to ask (a permission dialog, a choice, a plain-text
  question) gets a card within a second or two. Clicking an option presses that answer in
  its terminal (or sends the text, for a prose question); "type a different answer"
  opens a field (Enter sends). A card with several questions folds each open to its
  options and sends them together. A card that couldn't be delivered turns red with
  Retry. Clicking the card's top line, or a question with nothing to press, goes to that
  agent's pane. Answered and resolved cards drop off.
- **Usage** reads on opening, a few seconds after any agent changes state, and on the
  refresh button; never on a timer. Each Claude account is asked at most once a minute,
  and after "too many requests" not again for 5 minutes. The forecast uses the slope of
  the last hour of readings (when they cover 15 minutes), else the average over the
  window so far; "~" marks the second.
- **GitHub panel**: Issues (Open / All) with sub-issues under their parent, and Projects
  grouped by milestone (earliest due first; folds remembered), with a status chip row
  that filters. Search takes words that must all match: a number ("#12"), any part of the
  title, a label, "@login", "is:closed", "type:", "milestone:", "status:" and more. Every
  progress bar is one component: up to 20 items a tick each, past 20 twenty ticks of 5%,
  in a fixed width; done ticks purple, in-progress ticks in their status color, the rest
  faint. A project's "Overall" row counts what Open or All shows. Where you were (tab,
  project, scroll) is kept per repo across restarts.
- **Timeline**: Running / All, a search, and a time axis of 1h, 5h, 1d or 7d (remembered).
- **Issue graph**: "In progress" is a Status naming progress, doing or review (or 作業中,
  進行中, 対応中, レビュー), a linked pull request, a worktree or session on a branch
  naming the issue, or an agent there. Backlog issues are left out unless something
  depends on them. An arrow that would cross a card runs along the row's top margin.
- **Display names**: `names.json` in the app's folder (`{"accounts": {email: name},
  "profiles": {folder: name}}`) replaces account emails in Usage and profile names in the
  timeline; read on start and every 30 seconds.
- **Search fields** have a faint placeholder and an × that clears them.
- **Keys**: `cmd-alt-=` evens out the panes of the focused tab (every split's children
  get equal weights).

## Built from

- **Layout** `layouts/ADA.json`, cloned from Herdr's `main` (0.1.18): a row of `sidebar`
  (column: `brand`, `sidebar-lists` = `spaces` (weight 1) / `sidebar-asks` (px, set by the
  mod) / `usage` (px, set by the mod), `sidebar-footer`) and `work` (column: `tabs`,
  `work-split` (padding 8, gap 8) = `work-body` (row: `main`, `panel` with the
  `panel-body` stack of `files`, `git` (stack with a header) and `github`) / `timeline`
  (stack of `timeline-agents`, `flow` and `flow-project`), then `status`).
- **Mods**: `ada-spaces` (from shipped `spaces`), `ada-asks`, `ada-usage`, `ada-tabs`
  (from shipped `tabs`, and the Asks engine), `ada-status` (from `workspace-status`),
  `ada-github`, `ada-timeline`, `ada-issue-flow`, `ada-git-graph`, `ada-git-tabs`. Shipped mods used as they
  are: `workspace-chrome`, `pane`, `files`, `changes`; shipped icons from `icons/`.
- **Sizing between blocks**: `ada-spaces` publishes `shared("ada.spacesNeed")` (its
  unscrolled height) and `shared("ada.spacesBlock")` (its block's height); `ada-asks`
  and `ada-usage` size themselves with `layout.resize {id, px}`.
- **Asks**: the engine runs in `ada-tabs` (always on screen), reads each blocked agent's
  status and screen through `hc get` / `hc read`, classifies plain-text questions with
  the Claude Code or Codex CLI (`claude -p` with a small model) and keeps its state in
  `shared("asks.state")`. `ada-asks` answers with `hc keys` / `hc send`. Optional
  settings in `~/.config/herdr-app/asks.json`; decisions are logged to
  `~/.config/herdr-app/decisions/<space>.md`.
- **Usage**: `ada-usage/usage.py` (Python 3). Codex: the newest `rollout-*.jsonl` session
  logs under `~/.codex/sessions` (or `CODEX_HOME`). Claude Code: the profile's OAuth token
  (macOS Keychain item `Claude Code-credentials`, plus `-<first 8 of sha256(config dir)>`
  for other config dirs; elsewhere `<config dir>/.credentials.json`) used once per read
  against `https://api.anthropic.com/api/oauth/usage` (header
  `anthropic-beta: oauth-2025-04-20`). Config dirs are found from running processes'
  `CLAUDE_CONFIG_DIR` / `CODEX_HOME` (`ps -wwEo command`). History in
  `data/ada-usage/state.json`.
- **GitHub**: `gh api graphql` (issues, sub-issues, relations, projects v2, milestone
  counts); avatars fetched once with `curl` into `data/`.
- **Timeline**: `ada-timeline/scan.py` reads Claude Code and Codex transcripts.
- **GitHub data** is read once for both panels: `hub.js` (the same file in `ada-github`
  and `ada-issue-flow`) keeps it in shared state and on disk (`data/github-hub/`),
  checks a shown repo or project every minute (the repo by ETag, a project by its
  `updatedAt` and Status options, so a check usually costs nothing) and reads it whole
  every ten minutes. `shared("ada.openIssue")` asks the GitHub panel to show an issue;
  `shared("ada.flowShut")` keeps the folded rows.
- **Commands**: `pane.focus`, `agent.focus`, `space.move`, `tab.move`, `tab.select`,
  `layout.resize`, `layout.select`, `layout.show` / `hide`, `terminal.peek`.

## Watch out

- Needs `python3`, `gh` (signed in) for the GitHub panel, `git`, and Claude Code or Codex
  for Asks' plain-text questions and for Usage. Without them those parts say so and the
  rest works.
- **Usage reads credentials**: the Claude Code OAuth token from the Keychain (macOS asks
  once) and sends it only to Anthropic's usage endpoint. The token is never printed or
  saved. It never refreshes an expired token (that would sign Claude Code out); the row
  keeps its last reading marked expired until Claude Code refreshes it.
- QuickJS's `toLocaleString` doesn't group digits: credits are grouped by hand.
- A 1px line drawn with `border_1` inside a 2px box has no width: the Usage needle is a
  filled 1.5px box on a 4px halo.
- GitHub's milestone `progressPercentage` counts pull requests; the bars count issues.
- A placeholder drawn by `Input` takes the theme's `muted` color; the faint one here is a
  text drawn under the input (it doesn't take clicks).
- Read a search from its `InputState` at render, not from a copy kept on change: a cleared
  field can otherwise keep filtering.
- Herdr reloads a mod whenever its file changes, which clears its memory: anything worth
  keeping (folds, the GitHub panel's place) goes to `localStorage`.
- Asks can only answer what it can read; a several-question wizard dialog says to answer
  it in the terminal.

## Done when

- The sidebar shows Spaces, Asks (heading only when nothing waits) and Usage, and Usage
  shrinks to scroll before Spaces would have to.
- An agent stopping on a permission dialog gets an Asks card; clicking an option answers
  it in the terminal and the card goes.
- Usage shows each signed-in Claude Code and Codex account with 5h and 7d meters, a
  needle at now, and a forecast once there are readings.
- Dragging a tab in the tab bar or a row in Spaces shows the faded row and the landing
  line, and dropping moves it.
- The GitHub panel lists the repo's issues and a project's milestones with tick bars that
  line up; search by "#number", title words and "@login" finds them; × clears it.
- `cmd-alt-=` gives every pane of a split tab the same size.
- `herdr-app check` passes for every mod.
