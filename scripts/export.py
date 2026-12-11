#!/usr/bin/env python3
"""Copy the ADA layout from a working Herdr home into this repository.

    scripts/export.py [HERDR_APP_HOME]     (default: $HERDR_APP_HOME or ~/.config/herdr-app)

The working home is where the layout is used and changed; this repository is what others
install, so it is always rebuilt from there, never edited by hand (RECIPE.md, README.md,
LICENSE and preview.png excepted). On the way, every mod the layout brings gets the "ada-"
prefix (so nothing it adds can take the name of someone's own mod), and the editor-only
files are left out. Herdr's shipped mods the layout uses (workspace-chrome, pane, files,
changes) are not copied: every install has them.
"""
import json
import os
import re
import shutil
import sys

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HOME = sys.argv[1] if len(sys.argv) > 1 else os.environ.get("HERDR_APP_HOME") or os.path.expanduser("~/.config/herdr-app")

# The layout's own mods: their name here, and their name in the working home.
MODS = {
    "ada-spaces": "ada-spaces",
    "ada-asks": "ada-asks",
    "ada-usage": "ada-usage",
    "ada-tabs": "ada-tabs",
    "ada-status": "ada-status",
    "ada-github": "github",
    "ada-timeline": "agent-timeline",
    "ada-git-graph": "git-graph",
    "ada-git-tabs": "git-tabs",
    "ada-issue-flow": "issue-flow",
}
SHIPPED = {"workspace-chrome", "pane", "files", "changes"}
SKIP = {"gpui-kit.d.ts", "jsconfig.json", ".DS_Store"}
# Files a mod carries that nothing uses any more.
UNUSED = {"ada-tabs": {"asks.svg"}, "ada-asks": {"check.svg"}}
RENAMED = {old: new for new, old in MODS.items() if old != new}


def rename(text):
    """Each renamed mod's paths (mods/<name>/) and the places code names a mod: a layout
    node's `mod === "<name>"`, `{ mod: "<name>" }` and `{ name: "<name>" }` (overlays,
    mod.open), and a `"<name>": ` key (the bottom panel's tab labels). A layout node's id
    ("github") and an element's id are not names of mods and are left alone."""
    for old, new in RENAMED.items():
        text = text.replace(f"mods/{old}/", f"mods/{new}/")
        text = re.sub(rf'((?:mod ===? |mod: |name: )"){re.escape(old)}"', rf'\g<1>{new}"', text)
        text = re.sub(rf'([{{,] *)"{re.escape(old)}": "', rf'\g<1>"{new}": "', text)
    return text


def main():
    layout = json.load(open(os.path.join(HOME, "layouts", "ADA.json"), encoding="utf-8"))
    used = set()

    def walk(node):
        content = node.get("content") or {}
        if "mod" in content:
            name = content["mod"]
            content["mod"] = RENAMED.get(name, name)
            used.add(content["mod"])
        for key in ("header",):
            if isinstance(node.get(key), dict):
                walk(node[key])
        for child in node.get("children", []):
            walk(child)

    walk(layout)
    unknown = used - set(MODS) - SHIPPED
    if unknown:
        sys.exit(f"the layout uses mods this script doesn't know: {sorted(unknown)}")

    os.makedirs(os.path.join(HERE, "layouts"), exist_ok=True)
    with open(os.path.join(HERE, "layouts", "ADA.json"), "w", encoding="utf-8") as f:
        json.dump(layout, f, indent=2, ensure_ascii=False)
        f.write("\n")

    shutil.rmtree(os.path.join(HERE, "mods"), ignore_errors=True)
    for new, old in MODS.items():
        src, dst = os.path.join(HOME, "mods", old), os.path.join(HERE, "mods", new)
        os.makedirs(dst)
        for name in sorted(os.listdir(src)):
            if name in SKIP or name in UNUSED.get(new, ()) or os.path.isdir(os.path.join(src, name)):
                continue
            data = open(os.path.join(src, name), "rb").read()
            if name.endswith((".js", ".py", ".json", ".md")):
                data = rename(data.decode("utf-8")).encode("utf-8")
            open(os.path.join(dst, name), "wb").write(data)

    # The layout's keys, its own section only.
    keys = json.load(open(os.path.join(HOME, "keys.json"), encoding="utf-8")).get("layout:ADA", {})
    live = {k: a for k, a in keys.items() if a != "ada-tabs.toggle"}  # the Asks panel's key: the panel is gone
    for k, a in live.items():
        mod, _, cmd = a.partition(".")
        live[k] = f"{RENAMED.get(mod, mod)}.{cmd}"
    with open(os.path.join(HERE, "keys.json"), "w", encoding="utf-8") as f:
        json.dump({"layout:ADA": live}, f, indent=2, ensure_ascii=False)
        f.write("\n")

    # Nothing personal may leave the working home.
    leak = re.compile(r"/Users/|/home/[a-z]|@[A-Za-z0-9.-]+\.(?:me|com|world|jp|net|org)\b")
    for root, _dirs, files in os.walk(os.path.join(HERE, "mods")):
        for name in files:
            path = os.path.join(root, name)
            if name.endswith((".js", ".py", ".json")):
                for i, line in enumerate(open(path, encoding="utf-8"), 1):
                    if leak.search(line) and "noreply" not in line and "example." not in line:
                        print(f"check: {os.path.relpath(path, HERE)}:{i}: {line.strip()[:120]}")
    print(f"exported {len(MODS)} mods, the layout and its keys from {HOME}")


if __name__ == "__main__":
    main()
