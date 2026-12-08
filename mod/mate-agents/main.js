// Herdr agents that have a mate session and unpublished changes, grouped by project. Click an agent row to focus its
// terminal; ⋯, right-click or a change row opens the change's menu. Also: Dock badge, stage toasts, agent order,
// upkeep of tabs `mate cap herdr open` started, and the Inbox of submitted groups.

import { View, div } from "gpui-kit";
import { Popover, v_flex, h_flex } from "gpui-base";
import { agents, terminals, spaces, exec, run, notify, setBadge, setAgentOrder, theme, readTextFile, window } from "herdr";
import {
  ageText,
  agentOrder,
  attentionCount,
  buildRows,
  clockTime,
  firstAction,
  inboxState,
  lacksHerdrPlugin,
  markerOf,
  markerText,
  mateRows,
  nextStep,
  mergeOverviews,
  parseOverview,
  projectBlocks,
  parseSessions,
  parseStage,
  publishInvocation,
  resolveMate,
  stageTransitions,
  staleChanges,
  statusSince,
  tabUpkeep,
  OVERVIEW_POLL_MS,
  RESOLVE_SCRIPT,
  STATE_TEXT,
  SESSION_LABEL,
  SESSION_POLL_MS,
} from "./model.js";

export default class MateAgents extends View {
  init(_props, cx) {
    this.sessions = null;
    this.mateError = null;
    this.stages = new Map();
    this.polling = false;
    this.mateCmd = null;
    // Last applied effects; Herdr asks to call these only when they change.
    this.lastBadge = undefined;
    this.lastOrder = null;
    this.tabNames = new Map();
    this.settled = new Map();
    this.shellPath = null;
    // Changes and Inbox sections: null until the first overview; merged overviews after.
    this.overview = null;
    this.overviewPolling = false;
    this.opening = new Set();
    // Key of the row whose change menu is open, and its highlighted entry.
    this.menuFor = null;
    this.menuIndex = 0;
    this.menuFocus = cx.focus_handle();
    // When each agent got its status, by address.
    this.since = new Map();
    this.poll(cx);
    cx.timer.every(SESSION_POLL_MS, (cx) => this.poll(cx));
    cx.timer.every(OVERVIEW_POLL_MS, (cx) => this.pollOverview(cx, false));
  }

  // Finds node and mate once through the user's login shell; the app's PATH may lack them.
  async resolveMate() {
    if (this.mateCmd) return this.mateCmd;
    const shell = await exec("/bin/sh", ["-c", 'exec "${SHELL:-/bin/sh}" -lic "$0"', RESOLVE_SCRIPT], { timeout: 15000 });
    const head = async (path) => ((await readTextFile(path).catch(() => null)) ?? "").split("\n")[0];
    const mate = /^MATE_HERDR_MATE=(.+)$/m.exec(shell.stdout)?.[1]?.trim();
    this.shellPath = /^MATE_HERDR_PATH=(.+)$/m.exec(shell.stdout)?.[1]?.trim() || null;
    const shebang = mate ? await head(mate) : null;
    this.mateCmd = resolveMate(shell.stdout, () => shebang);
    if (!this.mateCmd) throw new Error("mate not found on your shell's PATH");
    return this.mateCmd;
  }

  // With the login shell's PATH: mate's plugin commands start `mate` and agents by name.
  async mate(args, options) {
    const { command, prefix } = await this.resolveMate();
    const opts = { timeout: 10000, ...options };
    if (this.shellPath) return exec("/usr/bin/env", [`PATH=${this.shellPath}`, command, ...prefix, ...args], opts);
    return exec(command, [...prefix, ...args], opts);
  }

  // One poll at a time: a slow mate must not pile up processes.
  // Skipped while the window is in the background: each poll starts a mate process.
  poll(cx) {
    if (this.polling) return;
    if (this.sessions && window()?.active === false) return;
    this.polling = true;
    cx.spawn(async (cx) => {
      try {
        const result = await this.mate(["session", "list", "--json"]);
        const sessions = result.code === 0 ? parseSessions(result.stdout) : null;
        this.sessions = sessions;
        this.mateError = sessions ? null : (result.stderr || "").trim().split("\n")[0] || "mate session list failed";
        if (sessions) {
          await this.refreshStages(sessions);
          this.upkeepTabs();
          if (this.overview === null) this.pollOverview(cx, true);
        }
      } catch (error) {
        this.sessions = null;
        this.mateError = String(error?.message ?? error);
      } finally {
        this.polling = false;
        cx.notify();
      }
    });
  }

  // Stages of changes that live agents work on, cached per change; a changed stage posts a toast.
  async refreshStages(sessions) {
    // Changes of agent rows, which also take a terminal's `mate.change` label.
    const active = mateRows(buildRows(agents(), terminals(), sessions, this.stages)).filter((r) => r.cwd);
    const fresh = new Map();
    for (const { change, cwd } of staleChanges(active, this.stages, Date.now())) {
      let stage = null;
      try {
        const result = await this.mate(["workflow", "next", change, "--json"], { cwd });
        stage = result.code === 0 ? parseStage(result.stdout) : null;
      } catch {
        /* keep null */
      }
      fresh.set(change, { stage, at: Date.now() });
    }
    for (const { change, from, to } of stageTransitions(this.stages, fresh)) {
      const terminal = this.agentFor(change, sessions);
      notify({ title: `${change}: ${from} → ${to}`, level: "info", ...(terminal ? { action: { name: "pane.focus", args: { terminal } } } : {}) });
    }
    for (const [change, entry] of fresh) this.stages.set(change, entry);
  }

  // A live agent terminal whose mate session works on the change.
  agentFor(change, sessions) {
    return mateRows(buildRows(agents(), terminals(), sessions, this.stages)).find((r) => r.change === change && !r.showMe)?.address ?? null;
  }

  // Badge and navigation order follow live agent status, so they are set from render.
  applyAttention(rows) {
    const count = this.mateError ? 0 : attentionCount(rows);
    const badge = count > 0 ? String(count) : null;
    if (badge !== this.lastBadge) {
      this.lastBadge = badge;
      setBadge(badge);
    }
    const order = agentOrder(rows);
    const joined = order.join(" ");
    if (joined !== this.lastOrder) {
      this.lastOrder = joined;
      setAgentOrder(order);
    }
  }

  // Names and settles tabs holding a terminal `mate cap herdr open` started.
  upkeepTabs() {
    const allAgents = agents();
    const allTerminals = terminals();
    const rows = mateRows(buildRows(allAgents, allTerminals, this.sessions, this.stages));
    const { renames, settles, settled } = tabUpkeep(rows, allAgents, allTerminals, spaces(), this.settled);
    for (const { id, name } of renames) {
      if (this.tabNames.get(id) === name) continue;
      this.tabNames.set(id, name);
      run("tab.rename", { id, name });
    }
    for (const id of settles) run("tab.settle", { id });
    this.settled = settled;
  }

  // Unpublished changes and inbox groups from every project a mate session works in, the inbox
  // fetched first. One run at a time; skipped while the window is in the background unless forced.
  pollOverview(cx, force) {
    if (this.overviewPolling || !this.sessions) return;
    if (!force && window()?.active === false) return;
    this.overviewPolling = true;
    const cwds = [...new Set([...this.sessions.values()].map((s) => s.cwd).filter(Boolean))];
    cx.spawn(async (cx) => {
      try {
        const results = [];
        let unplugged = 0;
        for (const cwd of cwds) {
          let result;
          try {
            result = await this.mate(["cap", "herdr", "overview", "--fetch", "--json"], { cwd, timeout: 60000 });
          } catch {
            // A removed worktree fails the spawn (ENOENT, blamed on node); skip that session's cwd.
            continue;
          }
          const overview = result.code === 0 ? parseOverview(result.stdout) : null;
          if (!overview && lacksHerdrPlugin(result)) unplugged += 1;
          else if (overview) results.push({ cwd, overview });
          else results.push({ cwd, error: overviewError(result) });
        }
        if (results.length === 0 && cwds.length > unplugged) results.push({ cwd: "", error: "no session folder exists" });
        this.overview = mergeOverviews(results);
      } catch (error) {
        this.overview = mergeOverviews([{ cwd: "", error: String(error?.message ?? error) }]);
      } finally {
        this.overviewPolling = false;
        cx.notify();
      }
    });
  }

  // Next step: reuses the change's tab or opens one at its next stage. Show me: a report agent.
  openChange(cx, row, showMe) {
    this.menuFor = null;
    if (this.opening.has(row.key)) return;
    this.opening.add(row.key);
    cx.spawn(async (cx) => {
      try {
        const args = ["cap", "herdr", "open", row.name, ...(showMe ? ["--show-me"] : []), "--json"];
        const result = await this.mate(args, { cwd: row.cwd, timeout: 10 * 60 * 1000 });
        if (result.code !== 0) throw new Error(overviewError(result, "mate cap herdr open failed"));
        let opened = null;
        try {
          opened = JSON.parse(result.stdout);
        } catch {
          /* started, but no JSON */
        }
        const terminal = typeof opened?.terminal === "string" ? opened.terminal : null;
        const what = showMe ? "Show me" : opened?.stage ? `Next step: ${opened.stage}` : "Next step";
        notify({
          title: `${row.name}: ${what} ${opened?.action === "reused" ? "sent" : "started"}`,
          body: terminal ? `in ${terminal}; click to focus` : "",
          level: "info",
          ...(terminal ? { action: { name: "pane.focus", args: { terminal } } } : {}),
        });
      } catch (error) {
        notify({ title: `Open ${row.name} failed`, body: String(error?.message ?? error), level: "error" });
      } finally {
        this.opening.delete(row.key);
        cx.notify();
      }
    });
  }

  // The menu's content tracks `menuFocus`; it exists only once the open menu rendered, so focus after that.
  openMenu(key, cx) {
    this.menuFor = key;
    this.menuIndex = 0;
    cx.timer.after(30, () => {
      if (this.menuFor === key) this.menuFocus.focus();
    });
  }

  // `exec` has no stdin, so the text goes to pbcopy through sh as an argument.
  copyPublish(cx, group) {
    const text = publishInvocation(group);
    cx.spawn(async () => {
      try {
        const result = await exec("/bin/sh", ["-c", 'printf %s "$1" | pbcopy', "sh", text]);
        if (result.code !== 0) throw new Error((result.stderr || "").trim() || "pbcopy failed");
        notify({ title: "Copied", body: text, level: "info" });
      } catch (error) {
        notify({ title: "Copy failed", body: String(error?.message ?? error), level: "error" });
      }
    });
  }

  status(t, status) {
    const color = t[status] ?? t.dim;
    if (status === "blocked") {
      return div().flex_none().px(6).h(18).rounded(5).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).flex().items_center().child("Needs you");
    }
    if (status === "idle") return div().size(7).mx(3).flex_none().rounded(4).border(1.5).border_color(t.idle ?? t.dim);
    return div().size(7).mx(3).flex_none().rounded(4).bg(color);
  }

  // Row frame shared by agent and change rows: focused rows are filled, a row with its menu open is outlined.
  frame(t, id, { focused, menuOpen }) {
    return h_flex()
      .id(id)
      .mx(6)
      .px(8)
      .py(5)
      .gap(8)
      .rounded(6)
      .items_center()
      .border(1)
      .border_color(menuOpen ? t.muted : t.background)
      .when(focused, (el) => el.bg(t.selected))
      .hover((s) => s.bg(t.hover));
  }

  // The overview's entry for a change, preferring the one from the row's folder.
  overviewChange(name, cwd) {
    const changes = this.overview?.changes ?? [];
    return changes.find((c) => c.name === name && c.cwd === cwd) ?? changes.find((c) => c.name === name) ?? null;
  }

  // Agent row: click focuses its terminal; with a change, ⋯ or right-click opens the change's menu.
  row(t, r) {
    const key = `agent-${r.address}`;
    const entry = r.change ? this.overviewChange(r.change, r.cwd) : null;
    const stage = entry?.stage ?? r.stage;
    const since = this.since.get(r.address)?.since;
    const age = since ? ageText(Date.now() - since) : null;
    const detail = [r.showMe ? "show me" : r.change ? stage || "stage unknown" : null, age].filter(Boolean).join(" · ");
    const title = r.change
      ? div().truncate().text_size(12.5).text_color(t.foreground).child(r.change)
      : div()
          .id(`mate-nochange-${r.address}`)
          .truncate()
          .text_size(12.5)
          .text_color(t.dim)
          .tooltip("mate links a change once a mate command naming it runs in this session")
          .child("no change yet");
    const right = this.opening.has(key) ? "starting…" : r.status === "blocked" ? null : r.status;
    const el = this.frame(t, `mate-${r.address}`, { focused: r.focused, menuOpen: this.menuFor === key })
      .on_click(() => run("pane.focus", { terminal: r.address }))
      .child(this.status(t, r.status))
      .child(v_flex().flex_1().min_w(0).child(title).child(div().truncate().text_size(11).text_color(t.muted).child(detail || " ")))
      .when(Boolean(right), (el) => el.child(div().flex_none().text_size(10.5).text_color(t.dim).child(right)));
    // Reports (show me) have no menu: the change's actions belong to its agent.
    if (!r.change || !r.cwd || r.showMe) return el;
    el.on_mouse_down("right", (_, cx) => {
      this.openMenu(key, cx);
      cx.notify();
    });
    const button = div()
      .id(`mate-menu-button-${r.address}`)
      .flex_none()
      .px(4)
      .rounded(4)
      .text_size(13)
      .text_color(t.muted)
      .hover((s) => s.bg(t.hover))
      .tooltip("Actions for this change")
      .accessibility_label(`Actions for ${r.change}`)
      .on_click((_, cx) => cx.stop_propagation())
      .child("⋯");
    const target = { key, name: r.change, cwd: r.cwd };
    return el.child(this.changeMenu(t, target, button, nextStep(entry?.actions ?? [], stage), r.address));
  }

  // Change row (no agent works on it): click or right-click opens its menu; nothing runs by itself.
  changeRow(t, c) {
    const step = nextStep(c.actions, c.stage);
    const chip = div()
      .flex_none()
      .px(5)
      .h(16)
      .rounded(4)
      .border(1)
      .border_color(t.border ?? t.dim)
      .text_size(10)
      .text_color(t.muted)
      .flex()
      .items_center()
      .child(this.opening.has(c.key) ? "starting…" : c.stage ?? "?");
    const trigger = this.frame(t, `mate-change-${c.key}`, { focused: false, menuOpen: this.menuFor === c.key })
      .on_mouse_down("right", (_, cx) => {
        this.openMenu(c.key, cx);
        cx.notify();
      })
      .child(div().size(8).mx(3).flex_none().rounded(2).border(1.5).border_color(t.muted))
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .child(div().truncate().text_size(12.5).text_color(t.foreground).child(c.name))
          .child(div().truncate().text_size(11).text_color(t.muted).child(step.invocation ? `next: ${step.invocation}` : firstAction(c.actions) || "no next action")),
      )
      .child(chip);
    return this.changeMenu(t, c, trigger, step, null);
  }

  // Change menu: focus the agent (agent rows), the next step, show me. Opening it runs nothing.
  // Keys: up/down move, Enter runs, Escape closes (the Popover handles Escape).
  changeMenu(t, target, trigger, step, terminal) {
    const entries = [];
    if (terminal) entries.push({ id: "focus", label: "Focus terminal", tooltip: `Go to ${terminal}`, run: () => run("pane.focus", { terminal }) });
    entries.push({
      id: "next",
      label: step.label ? `Start next step: ${step.label}` : "Start next step",
      tooltip: step.invocation ? `Runs ${step.invocation} ${target.name}` : `Runs mate cap herdr open ${target.name}`,
      run: (cx) => this.openChange(cx, target, false),
    });
    entries.push({ id: "show-me", label: "Show me", tooltip: `Report on this change (/mate-show-me ${target.name})`, run: (cx) => this.openChange(cx, target, true) });
    const open = this.menuFor === target.key;
    const pick = (entry, cx) => {
      this.menuFor = null;
      entry.run(cx);
      cx.notify();
    };
    const menu = v_flex()
      .p(4)
      .gap(2)
      .min_w(200)
      .rounded(6)
      .border(1)
      .border_color(t.border ?? t.dim)
      .bg(t.background)
      .role("menu")
      .accessibility_label(`Actions for ${target.name}`)
      .track_focus(this.menuFocus)
      .on_key_down((event, cx) => {
        if (event.key === "down" || event.key === "up") {
          const step = event.key === "down" ? 1 : -1;
          this.menuIndex = (this.menuIndex + step + entries.length) % entries.length;
          cx.notify();
        } else if (event.key === "enter") {
          pick(entries[Math.min(this.menuIndex, entries.length - 1)], cx);
        } else if (event.key === "escape") {
          this.menuFor = null;
          cx.notify();
        }
      });
    entries.forEach((entry, index) => {
      menu.child(
        div()
          .id(`mate-menu-${entry.id}-${target.key}`)
          .px(10)
          .py(5)
          .rounded(4)
          .text_size(12)
          .text_color(t.foreground)
          .role("menu_item")
          .accessibility_label(entry.label)
          .tooltip(entry.tooltip)
          .when(open && this.menuIndex === index, (el) => el.bg(t.hover))
          .hover((s) => s.bg(t.hover))
          .on_click((_, cx) => pick(entry, cx))
          .child(entry.label),
      );
    });
    return Popover.new(`mate-menu-${target.key}`)
      .open(open)
      .on_open_change((isOpen, cx) => {
        if (isOpen) this.openMenu(target.key, cx);
        else if (this.menuFor === target.key) this.menuFor = null;
        cx.notify();
      })
      .trigger(trigger)
      .content(menu);
  }

  header(t, list, title, extra) {
    const head = h_flex().px(14).pt(10).pb(4).gap(6).items_center().child(div().text_size(11).text_color(t.dim).child(title));
    if (extra) head.child(div().text_size(11).text_color(t.blocked).child(extra));
    list.child(head);
  }

  notice(t, list, text) {
    list.child(div().mx(6).px(8).py(4).rounded(6).bg(t.blocked + "1a").text_size(11).text_color(t.muted).child(text));
  }

  hint(t, list, text) {
    list.child(div().px(14).py(6).text_size(12).text_color(t.dim).child(text));
  }

  // One block per project: its agents (blocked first), then its changes no agent works on.
  projectSections(t, list, rows) {
    const overview = this.overview && !this.overview.error ? this.overview : null;
    for (const block of projectBlocks(rows, overview)) {
      this.header(t, list, block.project, block.attention > 0 ? `· ${block.attention} need${block.attention === 1 ? "s" : ""} you` : null);
      for (const r of block.agents) list.child(this.row(t, r));
      for (const c of block.changes) list.child(this.changeRow(t, c));
    }
    if (this.sessions && this.overview === null) this.hint(t, list, "loading changes…");
    // One notice for the whole overview; the Inbox stays hidden then.
    if (this.overview?.error) this.notice(t, list, `changes and inbox unavailable: ${this.overview.error}`);
  }

  inboxSection(t, list) {
    const overview = this.overview;
    if (!overview || overview.error || overview.groups.length === 0) return;
    this.header(t, list, "inbox", null);
    for (const s of overview.stale) {
      const at = clockTime(s.fetchedAt);
      const where = overview.multi ? `${s.project}: ` : "";
      list.child(div().px(14).pb(2).text_size(10.5).text_color(t.dim).child(`${where}fetch failed; ${at ? `last fetched ${at}` : "never fetched"}`));
    }
    for (const group of overview.groups) {
      const state = inboxState(group);
      const publishable = state === "publishable";
      const rows = v_flex().flex_1().min_w(0);
      if (overview.multi) rows.child(div().text_size(10.5).text_color(t.dim).child(group.project));
      for (const c of group.changes) {
        const marker = markerOf(c);
        const mark = markerText(c);
        rows.child(
          h_flex()
            .gap(6)
            .min_w(0)
            .child(div().truncate().text_size(12.5).text_color(t.foreground).child(c.name))
            .child(div().flex_none().text_size(11).text_color(t.muted).child(c.origin === "yours" ? "you" : c.author ?? "?")),
        );
        if (c.blocked) rows.child(div().truncate().text_size(10.5).text_color(t.blocked).child(`blocked: ${c.blocked}`));
        if (mark) rows.child(div().truncate().text_size(10.5).text_color(marker === "conflict" ? t.blocked : t.dim).child(mark));
      }
      if (state === "held") rows.child(div().truncate().text_size(10.5).text_color(t.dim).child(`held by ${group.heldBy.join(", ")}`));
      const status = publishable
        ? div()
            .id(`mate-copy-${group.key}`)
            .flex_none()
            .px(6)
            .h(18)
            .rounded(5)
            .border(1)
            .border_color(t.done ?? t.foreground)
            .text_size(10.5)
            .text_color(t.done ?? t.foreground)
            .flex()
            .items_center()
            .tooltip(publishInvocation(group))
            .accessibility_label(`Copy ${publishInvocation(group)}`)
            .child("Copy publish cmd")
        : div().flex_none().text_size(10.5).text_color(state === "blocked" ? t.blocked : t.dim).child(STATE_TEXT[state]);
      list.child(
        h_flex()
          .id(`mate-inbox-${group.key}`)
          .mx(6)
          .px(8)
          .py(5)
          .gap(8)
          .rounded(6)
          .items_center()
          .when(publishable, (el) => el.hover((s) => s.bg(t.hover)).on_click((_, cx) => this.copyPublish(cx, group)))
          .child(rows)
          .child(status),
      );
    }
  }

  render(_cx) {
    const t = theme();
    const rows = mateRows(buildRows(agents(), terminals(), this.sessions, this.stages));
    this.since = statusSince(this.since, rows, Date.now());
    this.applyAttention(rows);
    const panel = v_flex().size_full().pt(6).bg(t.background);
    // Title bar stays put; everything below scrolls.
    const list = v_flex().id("mate-list").flex_1().min_h(0).pb(6).gap(2).overflow_y_scrollbar();
    panel.child(
      h_flex()
        .flex_none()
        .px(14)
        .pb(4)
        .items_center()
        .child(div().flex_1().text_size(11).text_color(t.dim).child("mate agents"))
        .child(
          div()
            .id("mate-refresh")
            .px(4)
            .rounded(4)
            .text_size(11)
            .text_color(t.dim)
            .tooltip("Refresh changes and inbox (fetches the inbox)")
            .accessibility_label("Refresh changes and inbox")
            .hover((s) => s.bg(t.hover))
            .on_click((_, cx) => this.pollOverview(cx, true))
            .child(this.overviewPolling ? "…" : "↻"),
        ),
    );
    if (this.mateError) this.notice(t, list, `mate unavailable: ${this.mateError}`);
    else if (this.sessions === null) this.hint(t, list, "Connecting to mate…");
    else if (rows.length === 0) this.hint(t, list, "No mate sessions running");
    this.projectSections(t, list, rows);
    this.inboxSection(t, list);
    return panel.child(list);
  }
}

// First line of a failed mate run: its JSON `error`, else stderr.
function overviewError(result, fallback = "mate cap herdr overview failed") {
  try {
    const error = JSON.parse(result.stdout)?.error;
    if (typeof error === "string" && error) return error;
  } catch {
    /* not JSON */
  }
  return (result.stderr || "").trim().split("\n").at(-1) || fallback;
}
