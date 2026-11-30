// The status bar (workspace-status, cloned), with the agent count as the switch for the
// agent timeline below the panes: it lights up while the timeline is shown.
import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { spaces, agents, theme, run, window, keys, layout, nextCommand, focused, exec, home, notify } from "herdr";

const find = (n, id) => (!n ? null : n.id === id ? n : (n.children ?? []).reduce((r, c) => r ?? find(c, id), null));

export default class AdaStatus extends View {
  // Key commands for this layout ("ada-status.<command>" in keys.json):
  // "equalize" gives every split in the shown tab equal shares.
  init(_props, cx) {
    cx.spawn(async () => {
      for (;;) {
        const c = await nextCommand();
        if (c === "equalize") this.equalize().catch((e) => notify({ title: "Couldn't even out the panes", body: String(e?.message ?? e), level: "error" }));
      }
    });
  }

  // The tab's pane tree is kept by herdr-core (its saved state, one folder per server);
  // each split's children get equal weights, nested splits too, via layout.resize.
  async equalize() {
    const tab = focused()?.tab;
    if (!tab) return;
    const base = `${home()}/.local/state/herdr-core`;
    const dirs = ((await exec("ls", [base])).stdout ?? "").split("\n").filter(Boolean);
    let root = null;
    for (const d of dirs) {
      const r = await exec("cat", [`${base}/${d}/docs.json`]);
      if (r.code !== 0) continue;
      let doc; try { doc = JSON.parse(r.stdout); } catch { continue; }
      for (const s of doc?.["herdr-app"]?.value?.spaces ?? []) root ??= (s.tabs ?? []).find((t) => t.id === tab)?.root ?? null;
      if (root) break;
    }
    if (!root) throw new Error("This tab's panes weren't found in herdr-core's saved state.");
    const walk = (n) => {
      const kids = n.children ?? [];
      if (kids.length > 1) for (const k of kids) run("layout.resize", { id: k.id, weight: 1 / kids.length });
      kids.forEach(walk);
    };
    walk(root);
  }

  // The palette key as actually bound, not a hardcoded one; without a
  // binding the hint stays useful ("commands") instead of lying.
  hint(t) {
    const mac = window()?.platform === "macos";
    const mod = { cmd: mac ? "⌘" : "Ctrl+", ctrl: mac ? "⌃" : "Ctrl+", shift: mac ? "⇧" : "Shift+", alt: mac ? "⌥" : "Alt+", option: mac ? "⌥" : "Alt+" };
    const b = keys().find((k) => k.section === "global" && k.action === "app.palette");
    const parts = b && b.keys.endsWith("--") ? [...b.keys.slice(0, -2).split("-"), "-"] : b?.keys.split("-");
    const key = parts && parts.map((p) => mod[p.toLowerCase()] ?? p.toUpperCase()).join("");
    return key ? `${key}  commands` : "commands";
  }

  render() {
    const t = theme();
    const space = spaces().find(s => s.active);
    const list = agents();
    const needs = list.filter(a => a.status === "blocked").length;
    const node = find(layout(), "timeline"), open = Boolean(node) && !node.hidden;
    const label = (icon, text) => h_flex().gap(6).items_center().child(svg(`mods/workspace-chrome/${icon}.svg`).size(13)).child(text);
    return h_flex().size_full().px(14).gap(16).items_center().bg(t.chrome).border_t(1).border_color(t.border).text_size(11.8).text_color(t.muted)
      .child(label(space?.machine ? "server" : "monitor", space?.machine ?? "This computer"))
      .when(Boolean(space?.branch), el => el.child(label("branch", space.branch)))
      .when(Boolean(node), el => el.child(h_flex().id("agents-toggle").h(20).px(7).ml(-7).gap(6).items_center().rounded(5).cursor_pointer()
        .when(open, el => el.bg(t.selected).text_color(t.foreground))
        .when(!open, el => el.hover(s => s.bg(t.hover).text_color(t.foreground)))
        .tooltip(open ? "Hide the agent timeline" : "Show the agent timeline")
        .on_click(() => run("layout.toggle", { id: "timeline" }))
        .child(svg("mods/ada-timeline/timeline.svg").size(12))
        .child(`${list.length} ${list.length === 1 ? "agent" : "agents"}`)
        .when(needs > 0, el => el.child(div().text_color(t.blocked).child(`· ${needs} ${needs === 1 ? "needs" : "need"} you`)))
        .child(svg(open ? "mods/workspace-chrome/chevron-down.svg" : "mods/ada-status/chevron-up.svg").size(10).text_color(t.dim))))
      .when(!node, el => el.child(h_flex().gap(6).items_center().child(div().size(6).rounded(3).bg(t.dim)).child(`${list.length} ${list.length === 1 ? "agent" : "agents"}`)))
      .child(div().flex_1())
      .child(div().id("palette").text_color(t.dim).on_click(() => run("app.palette")).child(this.hint(t)));
  }
}
