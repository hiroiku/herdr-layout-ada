// The tabs over the Git panel: Changes and History, one stack, one shown.
import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { layout, run, theme } from "herdr";

const TABS = [["changes", "Changes", "mods/changes/changes.svg"], ["history", "History", "mods/workspace-chrome/git-branch.svg"]];
const find = (n, id) => (!n ? null : n.id === id ? n : (n.children ?? []).reduce((r, c) => r ?? find(c, id), null));

export default class GitTabs extends View {
  render() {
    const t = theme(), active = find(layout(), "git")?.active ?? "changes";
    return h_flex().size_full().px(2).pb(6).gap(4).items_center()
      .children(TABS.map(([id, label, icon]) => h_flex().id(`git-${id}`).h(26).px(10).gap(5).items_center().rounded(7).text_size(12).cursor_pointer()
        .when(active === id, (el) => el.bg(t.selected).text_color(t.foreground))
        .when(active !== id, (el) => el.text_color(t.muted).hover((s) => s.bg(t.hover)))
        .on_click(() => run("layout.select", { stack: "git", child: id }))
        .child(svg(icon).size(13)).child(label)));
  }
}
