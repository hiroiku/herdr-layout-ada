// ADA's sidebar Asks: every decision an agent in any space is waiting on, as a small card
// answered from here (the Asks panel's delivery, in the sidebar's width). Detection lives in
// mods/ada-tabs (always shown); this mod shows the shared state and delivers answers with hc.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { spaces, focused, run, theme, hc, exec, nextCommand, appHome, settings, shared } from "herdr";
import { readState, update, stillAsking, stillIdle, liveTerminal, wizardOn, declinedOn, logAnswer, age, loadConfig } from "./state.js";

// How long the panel waits for the agent to react to an answer. hc holds a paste or key
// press until nobody has typed in that terminal for ~3 s, and a turn takes a moment to start.
const SETTLE_MS = 8000;

const HEAD = 32; // the heading's height

// A colour with alpha `a` (0 to 1), for an #rrggbb or #rrggbbaa theme colour.
function alpha(c, a) {
  if (typeof c !== "string" || c[0] !== "#") return c;
  let h = c.slice(1);
  if (h.length === 3 || h.length === 4) h = h.split("").map((x) => x + x).join("");
  const hex = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  if (h.length === 6) return `#${h}${hex(a * 255)}`;
  if (h.length === 8) return `#${h.slice(0, 6)}${hex(parseInt(h.slice(6), 16) * a)}`;
  return c;
}

const KIND = { APPROVAL: "blocked", DECISION: "accent", QUESTION: "working", STOPPED: "blocked", UNCLEAR: "dim", NOTICE: "dim" };
const one = (s) => (s ?? "").replace(/\s+/g, " ").trim();
// Questions of a multi-question card; older cards stored them as plain strings.
const questionsOf = (ask) => (ask.questions ?? []).map((q) => typeof q === "string" ? { text: q, options: [], recommended: null } : { text: q.text, options: q.options ?? [], recommended: q.recommended ?? null });

function iconOf(p, size, color) {
  if (!p?.icon) return div().size(size).rounded(4).bg(color).opacity(0.3);
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

export default class Asks extends View {
  init(_props, cx) {
    this.all = true; // every space's asks
    this.scroll = ScrollHandle.new(); // the list's position, kept here so a re-render or a resize does not lose it
    this.other = null; this.otherText = "";
    // Multi-question cards: which question is unfolded, and the answers drafted so far
    // ({ [ask.id]: { [index]: text } }). Sent together with "Send answers".
    this.openQ = null; this.otherQ = null; this.drafts = {}; this.openCtx = new Set();
    this.input = InputState.new({ placeholder: "Answer, Enter to send" });
    this.input.on("change", (_e, cx) => { this.otherText = this.input.value(); cx.notify(); });
    this.input.on("submit", (_e, cx) => {
      const text = this.otherText.trim();
      if (this.otherQ) { if (text) this.draft(this.otherQ.id, this.otherQ.i, text); this.otherQ = null; this.input.set_value(""); this.otherText = ""; cx.notify(); return; }
      const ask = readState().asks.find((a) => a.id === this.other); if (ask && text) this.sendText(ask, text, cx);
    });
    this.config = null;
    const config = (cx) => cx.spawn(async (cx) => { this.config = await loadConfig(); cx.notify(); });
    config(cx);
    cx.timer.every(30000, (cx) => { config(cx); cx.notify(); });
    // Key commands ("asks.accept" in keys.json): accept answers the newest waiting ask in the
    // shown space with the option its agent recommends (or the first, for an approval).
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "accept") {
          const spaceId = spaces().find((s) => s.active)?.id ?? focused()?.space;
          const ask = readState().asks.find((a) => a.state === "pending" && (this.all || a.space === spaceId) && a.options.length && a.kind !== "UNCLEAR");
          if (ask) this.answer(ask, ask.options[ask.recommended ?? 0], cx);
        }
        cx.notify();
      }
    });
  }

  set(id, patch) { update((s) => { const a = s.asks.find((x) => x.id === id); if (a) Object.assign(a, patch); }); }

  // With `debug: true` in asks.json, delivery steps go to ~/.config/herdr-app/asks.log too.
  debug(line) {
    if (!this.config?.debug) return;
    exec("sh", ["-c", 'printf "%s %s\n" "$(date +%H:%M:%S)" "$1" >> "$2"', "asks", String(line).slice(0, 600), `${appHome()}/asks.log`]).catch(() => {});
  }

  draft(id, i, text) { (this.drafts[id] ??= {})[i] = text; this.openQ = null; }

  // One message with every drafted answer, numbered like the agent's questions.
  sendDrafts(ask, cx) {
    const d = this.drafts[ask.id] ?? {};
    const qs = questionsOf(ask);
    const lines = qs.map((q, i) => d[i] ? `${i + 1}. ${q.text} → ${d[i]}` : null).filter(Boolean);
    if (!lines.length) return;
    delete this.drafts[ask.id];
    this.sendText(ask, lines.join("\n"), cx);
  }

  stale(ask) { this.set(ask.id, { state: "stale", note: "Resolved in terminal", ended_at: Date.now() }); }

  // The dialog on screen is a several-question wizard: turn the card into the notice and
  // press nothing. True when it was.
  async wizard(ask) {
    const r = await hc(["read", ask.address, "--json"]);
    const tabs = r.code === 0 ? wizardOn(JSON.parse(r.stdout).text ?? "") : null;
    if (!tabs) return false;
    this.set(ask.id, { state: "pending", wizard: true, options: [], recommended: null, chosen: null, answer: null, error: null,
      question: `${tabs.length} questions in one dialog: ${tabs.join(" · ")}. Answer them in the terminal.` });
    return true;
  }

  async probe(address) {
    const r = await hc(["get", address, "--json"]);
    if (r.code !== 0) return null;
    const g = JSON.parse(r.stdout);
    const st = typeof g.status === "string" ? g.status : g.status?.state ?? null;
    return { state: g.state === "live" ? st : "gone", msg: typeof g.status === "object" ? g.status?.msg ?? "" : "", turn: g.turn ?? 0 };
  }

  // Probe every 400 ms until `done(g)` or the time is up; returns the last probe.
  async settle(address, sleep, done, ms = SETTLE_MS) {
    const until = Date.now() + ms;
    let g = null;
    for (;;) {
      g = await this.probe(address);
      if (!g || g.state === "gone" || done(g)) return g;
      if (Date.now() >= until) return g;
      await sleep(400);
    }
  }

  // Press the option's number; Enter only if the dialog is still there (Claude Code selects on the number alone).
  answer(ask, option, cx) {
    // A prose question: the option is sent as a message, not pressed as a key.
    // `send` is the message behind a button whose label is not the message (Continue → "continue").
    if (ask.delivery === "send") return this.sendText(ask, option.send ?? option.label.replace(/\s*\(recommended\)\s*$/i, ""), cx);
    if (!stillAsking(ask)) return this.stale(ask);
    const sentTurn = liveTerminal(ask.address)?.turn ?? ask.turn ?? 0;
    this.set(ask.id, { state: "sending", answer: option.label, chosen: option, error: null, sent_turn: sentTurn, sent_at: Date.now() });
    const same = (g) => g.state === "blocked" && g.msg === ask.msg && g.turn <= sentTurn;
    this.deliver(ask, cx, async (sleep) => {
      // The screen first, every time (also on Retry and asks.accept): a wizard's tab bar means
      // the report's one question is not the whole dialog, and a key would answer the wrong one.
      if (await this.wizard(ask)) return { wizard: true };
      let r = await hc(["keys", ask.address, String(option.n)]);
      if (r.code !== 0) throw new Error(one(r.stderr) || "Could not press the key");
      let g = await this.settle(ask.address, sleep, (g) => !same(g), 1500);
      if (g && same(g)) {
        if (await this.wizard(ask)) return { wizard: true };
        r = await hc(["keys", ask.address, "enter"]);
        if (r.code !== 0) throw new Error(one(r.stderr) || "Could not press Enter");
        g = await this.settle(ask.address, sleep, (g) => !same(g));
      }
      return g;
    });
  }

  // Free text into a dialog (Claude Code's question dialog takes typed text as its own answer) or to an idle agent.
  sendText(ask, text, cx) {
    const live = stillAsking(ask);
    if (!live && !stillIdle(ask)) return this.set(ask.id, { state: "stale", note: ask.stopped ? "Continued in terminal" : ask.delivery === "send" ? "Answered in terminal" : "Resolved in terminal", ended_at: Date.now() });
    const sentTurn = liveTerminal(ask.address)?.turn ?? ask.turn ?? 0;
    this.set(ask.id, { state: "sending", answer: text, chosen: { text }, error: null, sent_turn: sentTurn, sent_at: Date.now() });
    this.other = null; this.input.set_value(""); this.otherText = "";
    // Taken: the turn moved on, or (idle agent) it is no longer idle, or (dialog) the dialog is gone.
    // (A stopped agent that still reports its error on the same turn has not taken it either.)
    const taken = (g) => g.turn > sentTurn || (live ? !(g.state === "blocked" && g.msg === ask.msg) : !(g.state === "idle" || g.state === "done" || (ask.stopped && g.state === "error")));
    this.deliver(ask, cx, async (sleep) => {
      // `hc send --json` reports whether the message started a turn. Codex now and then drops
      // a paste (seen on fresh agents, not reproducible on demand): when nothing started and the
      // text is not sitting in the input box, send it once more; if it is sitting there unsent,
      // press Enter. Never more than one extra attempt.
      const send = (force) => hc(["send", "--json", ...(force ? ["--force"] : []), ask.address, text]);
      let r = await send(live);
      this.debug(`${ask.id} send${live ? " --force" : ""} turn ${sentTurn}: code ${r.code} out ${one(r.stdout).slice(0, 200)} err ${one(r.stderr).slice(0, 200)}`);
      if (r.code !== 0) throw new Error(one(r.stderr) || "Could not send the answer");
      let started = null;
      try { started = JSON.parse(r.stdout).started ?? null; } catch {}
      let g = await this.settle(ask.address, sleep, taken, started === false ? 1500 : SETTLE_MS);
      if (g && !taken(g) && started === false) {
        // "In the box" means on a prompt line (`› Spaces`, `❯ Spaces`), not anywhere on screen:
        // a short answer such as `Spaces` is usually also in the agent's question.
        const head = text.split("\n")[0].slice(0, 40).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const rd = await hc(["read", ask.address, "--json"]);
        const onScreen = rd.code === 0 && Boolean(head) && new RegExp(`^[›❯>]\\s*${head}`, "m").test(JSON.parse(rd.stdout).text ?? "");
        this.debug(`${ask.id} not started; text on screen: ${onScreen}`);
        if (onScreen) await hc(["keys", ask.address, "enter"]);
        else { r = await send(true); this.debug(`${ask.id} resent: ${one(r.stdout).slice(0, 200)}`); }
        g = await this.settle(ask.address, sleep, taken);
      }
      this.debug(`${ask.id} settled: ${JSON.stringify(g)} taken=${g ? taken(g) : null}`);
      if (g && !taken(g)) return { state: "blocked", msg: ask.msg };
      return g;
    });
  }

  deliver(ask, cx, act) {
    cx.spawn(async (cx) => {
      const sleep = (ms) => new Promise((res) => cx.timer.after(ms, () => res()));
      try {
        const g = await act(sleep);
        if (g?.wizard) return;
        if (g && g.state === "blocked" && g.msg === ask.msg) throw new Error("Not delivered: the agent did not react. Retry sends it again, or answer in the terminal.");
        // A dialog that closed because the person said no in the terminal is not an answer.
        const rd = await hc(["read", ask.address, "--json"]);
        if (rd.code === 0 && declinedOn(JSON.parse(rd.stdout).text ?? "")) { this.set(ask.id, { state: "stale", note: "Declined in terminal", ended_at: Date.now(), answer: null }); return; }
        const now = Date.now();
        this.set(ask.id, { state: "delivered", answered_at: now, error: null });
        await logAnswer(readState().asks.find((a) => a.id === ask.id) ?? ask, this.config, now);
      } catch (e) {
        this.set(ask.id, { state: "failed", error: String(e?.message ?? e) });
      } finally { cx.notify(); }
    });
  }

  retry(ask, cx) {
    // The earlier answer may have landed after the panel gave up: never send it twice.
    const t = liveTerminal(ask.address);
    if (t && ask.sent_turn != null && (t.turn ?? 0) > ask.sent_turn) { const now = Date.now(); this.set(ask.id, { state: "delivered", answered_at: now, error: null, note: "Picked up late" }); logAnswer(ask, this.config, now, "picked up late"); return; }
    if (ask.chosen?.text) return this.sendText(ask, ask.chosen.text, cx);
    if (ask.chosen) return this.answer(ask, ask.chosen, cx);
    this.set(ask.id, { state: "pending", error: null });
  }

  open(ask) {
    // A closed agent has no pane to focus: say so on the card instead of a failed-command toast.
    if (!liveTerminal(ask.address)) return this.set(ask.id, { state: "stale", note: "Agent closed", ended_at: Date.now() });
    if (ask.pane) run("pane.focus", { pane: ask.pane });
    else run("agent.focus", { terminal: ask.address });
  }

  // One waiting ask, small enough for the sidebar: who and where, the question (its context
  // in the tooltip), the options to press, and icon actions.
  card(ask, t, now) {
    const sending = ask.state === "sending", failed = ask.state === "failed";
    const questions = questionsOf(ask), drafts = this.drafts[ask.id] ?? {}, drafted = Object.keys(drafts).length;
    const color = t[KIND[ask.kind] ?? "dim"];
    const icon = (id, path, tip, fn, on = false) => div().id(id).size(20).flex_none().flex().items_center().justify_center().rounded(5).cursor_pointer()
      .text_color(on ? t.foreground : t.dim).when(on, (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(tip).on_click((_e, cx) => { fn(cx); cx.notify(); }).child(svg(path).size(11));
    const button = (id, label, fn) => h_flex().id(id).h(20).px(7).gap(4).flex_none().items_center().rounded(5).cursor_pointer()
      .border_1().border_color(t.input).bg(t.raised).text_size(10.5).text_color(t.foreground).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { fn(cx); cx.notify(); }).child(svg("mods/ada-asks/send.svg").size(10)).child(label);
    const number = (n, on) => div().w(14).h(14).mt(1).flex_none().rounded(3).flex().items_center().justify_center().text_size(9.5).font_semibold()
      .bg(on ? t.accent : t.raised).text_color(on ? t.background : t.muted).child(String(n));
    const option = (o, i) => h_flex().id(`opt-${ask.id}-${o.n}`).w_full().px(6).py(3).gap(6).items_start().rounded(5).border_1()
      .border_color(ask.recommended === i ? alpha(t.accent, 0.7) : t.border).bg(t.background)
      .when(Boolean(o.detail), (el) => el.tooltip(o.detail))
      .when(!sending, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover).border_color(t.input)).on_click((_e, cx) => this.answer(ask, o, cx)))
      .child(number(o.n, false))
      .child(div().flex_1().min_w(0).text_size(11).child(o.label));
    const field = Input.new(this.input).w_full().h(26).px(8).rounded(5).border_1().border_color(t.accent).bg(t.background).text_size(11.5).text_color(t.foreground);
    return v_flex().id(`ask-${ask.id}`).w_full().px(8).py(7).gap(5).rounded(8).bg(t.background).border_1().border_color(failed ? t.blocked : t.border)
      // Who and where: a click goes to that agent's session (space, tab and pane).
      .child(h_flex().id(`go-${ask.id}`).w_full().mx(-4).px(4).py(1).rounded(5).gap(6).items_center().text_size(11)
        .when(!ask.notice, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).tooltip("Go to this session").on_click(() => this.open(ask)))
        .child(iconOf(ask.program, 12, t.muted))
        .child(div().min_w(0).truncate().font_medium().child(ask.agent))
        .when(Boolean(ask.space_name), (el) => el.child(div().flex_1().min_w(0).truncate().text_size(10.5).text_color(t.dim).child(ask.space_name)))
        .when(!ask.space_name, (el) => el.child(div().flex_1()))
        .when(sending, (el) => el.child(svg("mods/workspace-chrome/spinner.svg").size(11).flex_none().text_color(t.working).spin(900)))
        .child(div().flex_none().text_size(10).text_color(t.dim).child(age(now - ask.detected_at))))
      // The kind as a dot; what led up to the question in its tooltip.
      .child(h_flex().id(`q-${ask.id}`).w_full().gap(6).items_start()
        .when(Boolean(ask.context), (el) => el.tooltip(one(ask.context)))
        // Nothing to press here (a dialog answered in the terminal): the question goes there too.
        .when(!ask.notice && !(ask.options.length && ask.kind !== "UNCLEAR") && questions.length <= 1, (el) => el.cursor_pointer().on_click(() => this.open(ask)))
        .child(div().size(6).mt(5).flex_none().rounded(3).bg(color))
        .child(div().flex_1().min_w(0).text_size(11.5).text_color(t.foreground).child(ask.question || (ask.enriched ? "Needs you in the terminal" : "Reading the dialog…"))))
      .when(ask.options.length > 0 && ask.kind !== "UNCLEAR", (el) => el.child(v_flex().w_full().gap(3).children(ask.options.map(option))))
      // Several questions in one ask: each folds open to its options; the answers go together.
      .when(questions.length > 1, (el) => el.child(v_flex().w_full().gap(3).children(questions.map((q, i) => {
        const key = `${ask.id}:${i}`, open = this.openQ === key, chosen = drafts[i];
        const pick = (text) => (_e, cx) => { this.draft(ask.id, i, text); this.otherQ = null; cx.notify(); };
        return v_flex().id(`qs-${ask.id}-${i}`).w_full().gap(3)
          .child(h_flex().id(`qh-${ask.id}-${i}`).w_full().gap(6).items_start().cursor_pointer()
            .on_click((_e, cx) => { this.openQ = open ? null : key; if (this.otherQ && this.otherQ.i !== i) this.otherQ = null; cx.notify(); })
            .child(number(i + 1, Boolean(chosen)))
            .child(v_flex().flex_1().min_w(0)
              .child(div().text_size(11).text_color(chosen || open ? t.foreground : t.muted).child(q.text))
              .when(Boolean(chosen), (el) => el.child(div().text_size(10.5).text_color(t.accent).child(`→ ${chosen}`)))))
          .when(open && !sending, (el) => el.child(v_flex().w_full().pl(20).gap(3)
            .children(q.options.map((o, j) => h_flex().id(`qo-${ask.id}-${i}-${j}`).w_full().px(6).py(3).rounded(5).border_1()
              .border_color(q.recommended === j ? alpha(t.accent, 0.7) : t.border).bg(t.background).cursor_pointer().hover((s) => s.bg(t.hover))
              .on_click(pick(o.label)).child(div().flex_1().min_w(0).text_size(11).child(o.label))))
            .child(this.otherQ?.id === ask.id && this.otherQ.i === i ? field
              : div().id(`qt-${ask.id}-${i}`).px(6).py(2).text_size(10.5).text_color(t.dim).cursor_pointer().hover((s) => s.text_color(t.foreground))
                  .on_click((_e, cx) => { this.otherQ = { id: ask.id, i }; this.other = null; this.input.set_value(""); this.otherText = ""; this.input.focus(); cx.notify(); })
                  .child(q.options.length ? "Other answer…" : "Type an answer…"))));
      }))))
      .when(ask.kind === "UNCLEAR" && ask.enriched, (el) => el.child(div().text_size(10.5).text_color(t.dim).child("Couldn't read this dialog: answer it in the terminal.")))
      .when(this.other === ask.id, (el) => el.child(field))
      .when(failed, (el) => el.child(div().text_size(10.5).text_color(t.blocked).child(ask.error ?? "Failed")))
      .child(h_flex().w_full().gap(2).items_center()
        .when(failed, (el) => el.child(button(`retry-${ask.id}`, "Retry", (cx) => this.retry(ask, cx))))
        .when(!sending && drafted > 0, (el) => el.child(button(`send-${ask.id}`, `Send ${drafted}/${questions.length}`, (cx) => this.sendDrafts(ask, cx))))
        .when(!sending && !ask.wizard && ask.kind !== "UNCLEAR" && ask.kind !== "APPROVAL", (el) => el.child(icon(`other-${ask.id}`, "mods/ada-asks/send.svg",
          this.other === ask.id ? "Cancel the typed answer" : ask.options.length ? "Type a different answer" : "Type an answer", () => {
            this.other = this.other === ask.id ? null : ask.id;
            if (this.other) this.input.focus();
          }, this.other === ask.id)))
        .when(!ask.notice, (el) => el.child(icon(`open-${ask.id}`, "mods/ada-asks/terminal.svg", "Open the terminal", () => this.open(ask))))
        .child(div().flex_1())
        .when(!sending, (el) => el.child(icon(`dismiss-${ask.id}`, "mods/ada-asks/x.svg", "Dismiss", () => this.set(ask.id, { state: "dismissed", ended_at: Date.now() })))));
  }

  // As tall as the waiting asks need (the heading alone when there are none), at most about
  // half the column; Usage below then fits in what is left.
  fit() {
    const block = shared("ada.spacesBlock");
    if (this.own == null || this.content == null) return;
    // A resize asked for and not yet landed: the heights read now are half old, half new (Spaces
    // already moved, this block not yet), and acting on them bounces the block (610, 566, 610).
    if (this.asked != null && Date.now() - this.askedAt < 600) return;
    const want = HEAD + (this.content > 0 ? this.content + 6 : 0);
    const most = block == null ? want : Math.max(HEAD + 120, Math.round((block + this.own) / 2));
    const px = Math.round(Math.min(want, most));
    if (Math.abs(px - this.own) <= 1 || px === this.asked) return;
    this.asked = px; this.askedAt = Date.now();
    run("layout.resize", { id: "sidebar-asks", px });
  }

  render(cx) {
    const t = theme(), now = Date.now();
    const zoom = Number(settings().zoom) || 1;
    // Every space's asks (the sidebar is for all of them), the newest first.
    const asks = readState().asks;
    const pending = asks.filter((a) => a.state === "pending" || a.state === "sending" || a.state === "failed");
    const today = asks.filter((a) => a.state === "delivered" && now - a.answered_at < 86400000).length;
    this.fit();
    return v_flex().id("ada-asks").size_full().min_h(0).bg(t.chrome).text_color(t.foreground)
      .on_size_change((size) => { this.own = size.height / zoom; this.asked = null; this.fit(); })
      // The same heading as Usage below it.
      .child(h_flex().h(HEAD).pt(8).pb(2).flex_none().px(16).gap(6).items_center().text_size(11).text_color(t.dim)
        .child(div().text_size(11.5).font_medium().child(this.config?.label ?? "Asks"))
        .when(pending.length > 0, (el) => el.child(div().h(16).min_w(16).px(5).rounded(8).flex().items_center().justify_center()
          .text_size(10).font_semibold().bg(t.blocked).text_color(t.background).child(String(pending.length))))
        .child(div().flex_1())
        .child(div().id("asks-today").text_size(10).tooltip("Asks answered from here in the last 24 hours")
          .child(pending.length ? `${today} today` : today ? `none waiting · ${today} today` : "none waiting")))
      .child(v_flex().id("asks-rows").flex_1().min_h(0).overflow_y_scroll().track_scroll(this.scroll).px(8)
        .child(v_flex().id("asks-content").flex_none().gap(6).when(pending.length > 0, (el) => el.pb(6))
          .on_size_change((size) => { this.content = pending.length ? size.height / zoom : 0; this.fit(); })
          .children(pending.map((a) => this.card(a, t, now)))));
  }
}
