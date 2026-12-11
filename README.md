# ADA: a Herdr layout for running many agents

One sidebar for every space, tab, pane and agent, the questions agents are waiting on
(answered from there), and your Claude Code and Codex usage with where it's headed; a
side panel for Files, Git and GitHub issues and projects; under the panes, a timeline of
every agent session and a graph of the repo's issues by what blocks what.

![ADA](preview.png)

What it looks like and how it works, in full: [RECIPE.md](RECIPE.md).

## Install

Ask the agent in Herdr:

> Add herdr.dev/layouts/hiroiku/herdr-layout-ada

or copy `layouts/ADA.json` into `~/.config/herdr-app/layouts/`, each folder of `mods/`
into `~/.config/herdr-app/mods/`, merge `keys.json` into yours, and switch to the layout
(`ctrl-shift-l`, or `herdr-app do layout.switch --name ADA`). Your own layout stays as it
was; `ctrl-shift-l` switches back, and deleting the files removes ADA.

Needs Herdr 0.1.18 or later and `python3`. Optional: `gh` (signed in) for the GitHub
panel, Claude Code or Codex for Usage and for Asks' plain-text questions.

## What it reads, runs and sends

- **Asks** reads blocked agents' screens (`hc read`) and answers with `hc keys` / `hc send`.
  It classifies plain-text questions by running the Claude Code (`claude -p`, Haiku) or
  Codex CLI, which uses your plan. Settings: `~/.config/herdr-app/asks.json`.
- **Usage** reads Codex's session logs (no network). For Claude Code it reads the
  account's OAuth token (macOS Keychain, asked once; elsewhere `.credentials.json`) and
  sends it only to `api.anthropic.com/api/oauth/usage`, at most once a minute per account
  and only when you open Herdr, an agent changes state, or you press refresh. The token
  is never printed or saved, and an expired one is never refreshed. It looks at running
  processes (`ps`) to find Claude Code and Codex config folders.
- **GitHub** runs `gh api graphql` for the focused repo and fetches avatars from
  github.com once each.
- **Timeline** reads Claude Code and Codex transcripts on this machine.
- **Issue graph** reads the same GitHub data as the GitHub panel, and this machine's git
  worktrees and agent sessions to tell which issues are being worked on.

## Display names

Usage shows each account's email and the timeline each profile's folder name. To show
other names (for screen sharing or screenshots), write `~/.config/herdr-app/names.json`:

```json
{
  "accounts": { "me@example.com": "Work" },
  "profiles": { "work-profile": "Work" }
}
```

It is read when Herdr starts and every 30 seconds.

## Keys

`cmd-alt-=`: even out the panes of the focused tab.

## Credits

The Asks engine and panel start from
[sachin-philip/herdr-agent-ask](https://github.com/sachin-philip/herdr-agent-ask) (MIT).
`ada-spaces`, `ada-tabs` and `ada-status` start from Herdr's shipped `spaces`, `tabs` and
`workspace-status` mods.

## Updating this repository

The files are exported from a working Herdr home, never edited here:
`scripts/export.py` (it renames the layout's own mods to `ada-*`, drops editor-only files
and checks for personal paths and emails).
