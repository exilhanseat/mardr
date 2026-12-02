// Herdr agents that have a mate session, with their project, change and stage. Click a row to focus its terminal.
// Also: Dock badge, stage toasts, agent order, upkeep of tabs `mate cap herdr open` started, and a Delivery section.

import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, terminals, spaces, exec, run, notify, setBadge, setAgentOrder, theme, readTextFile, window } from "herdr";
import {
  agentOrder,
  attentionCount,
  buildRows,
  mateRows,
  parseDelivery,
  parseSessions,
  parseStage,
  publishInvocation,
  resolveMate,
  stageTransitions,
  staleChanges,
  tabUpkeep,
  DELIVERY_POLL_MS,
  RESOLVE_SCRIPT,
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
    // Delivery section: null until first read; groups or an error after.
    this.delivery = null;
    this.deliveryError = null;
    this.deliveryPolling = false;
    this.poll(cx);
    cx.timer.every(SESSION_POLL_MS, (cx) => this.poll(cx));
    cx.timer.every(DELIVERY_POLL_MS, (cx) => this.pollDelivery(cx, false));
  }

  // Finds node and mate once through the user's login shell; the app's PATH may lack them.
  async resolveMate() {
    if (this.mateCmd) return this.mateCmd;
    const shell = await exec("/bin/sh", ["-c", 'exec "${SHELL:-/bin/sh}" -lic "$0"', RESOLVE_SCRIPT], { timeout: 15000 });
    const head = async (path) => ((await readTextFile(path).catch(() => null)) ?? "").split("\n")[0];
    const mate = /^MATE_HERDR_MATE=(.+)$/m.exec(shell.stdout)?.[1]?.trim();
    const shebang = mate ? await head(mate) : null;
    this.mateCmd = resolveMate(shell.stdout, () => shebang);
    if (!this.mateCmd) throw new Error("mate not found on your shell's PATH");
    return this.mateCmd;
  }

  async mate(args, options) {
    const { command, prefix } = await this.resolveMate();
    return exec(command, [...prefix, ...args], { timeout: 10000, ...options });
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
          if (this.delivery === null && this.deliveryError === null) this.pollDelivery(cx, true);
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
    const live = new Set(terminals().map((t) => t.labels?.[SESSION_LABEL]).filter(Boolean));
    const active = [...sessions.values()].filter((s) => live.has(s.id));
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
    const agentAddresses = new Set(agents().map((a) => a.address));
    return terminals().find((t) => agentAddresses.has(t.address) && sessions.get(t.labels?.[SESSION_LABEL])?.change === change)?.address ?? null;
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

  // Submitted groups from every project a mate session works in. One run at a time;
  // skipped while the window is in the background unless forced.
  pollDelivery(cx, force) {
    if (this.deliveryPolling || !this.sessions) return;
    if (!force && window()?.active === false) return;
    this.deliveryPolling = true;
    const cwds = [...new Set([...this.sessions.values()].map((s) => s.cwd).filter(Boolean))];
    cx.spawn(async (cx) => {
      try {
        const groups = new Map();
        let error = null;
        let spawnError = null;
        let ran = 0;
        for (const cwd of cwds) {
          let result;
          try {
            result = await this.mate(["artifact", "pending", "--json", "--no-merge-check"], { cwd, timeout: 30000 });
          } catch (e) {
            // A removed worktree fails the spawn (ENOENT, blamed on node); skip that session's cwd.
            spawnError = e;
            continue;
          }
          ran++;
          const parsed = result.code === 0 ? parseDelivery(result.stdout) : null;
          if (!parsed) {
            error = (result.stderr || "").trim().split("\n")[0] || "mate artifact pending failed";
            break;
          }
          for (const group of parsed) groups.set(group.key, group);
        }
        if (!error && ran === 0 && spawnError) throw spawnError;
        this.delivery = error ? [] : [...groups.values()];
        this.deliveryError = error;
      } catch (error) {
        this.delivery = [];
        this.deliveryError = String(error?.message ?? error);
      } finally {
        this.deliveryPolling = false;
        cx.notify();
      }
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

  row(t, r) {
    const detail = r.change ? [r.change, r.stage].filter(Boolean).join(" · ") : "no change yet";
    return h_flex()
      .id(`mate-${r.address}`)
      .mx(6)
      .px(8)
      .py(5)
      .gap(8)
      .rounded(6)
      .items_center()
      .when(r.focused, (el) => el.bg(t.selected))
      .hover((s) => s.bg(t.hover))
      .on_click(() => run("pane.focus", { terminal: r.address }))
      .child(this.status(t, r.status))
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .child(div().truncate().text_size(12.5).text_color(t.foreground).child(r.project || r.address))
          .child(div().truncate().text_size(11).text_color(r.change ? t.muted : t.dim).child(detail)),
      )
      .child(div().flex_none().text_size(10.5).text_color(t.dim).child(r.status));
  }

  deliverySection(t, list) {
    const groups = this.delivery ?? [];
    if (!this.deliveryError && groups.length === 0) return;
    list.child(
      h_flex()
        .px(14)
        .pt(10)
        .pb(4)
        .items_center()
        .child(div().flex_1().text_size(11).text_color(t.dim).child("delivery"))
        .child(
          div()
            .id("mate-delivery-refresh")
            .px(4)
            .rounded(4)
            .text_size(11)
            .text_color(t.dim)
            .hover((s) => s.bg(t.hover))
            .on_click((_, cx) => this.pollDelivery(cx, true))
            .child(this.deliveryPolling ? "…" : "↻"),
        ),
    );
    if (this.deliveryError) {
      list.child(div().mx(6).px(8).py(4).rounded(6).bg(t.blocked + "1a").text_size(11).text_color(t.muted).child(`delivery unavailable: ${this.deliveryError}`));
      return;
    }
    for (const group of groups) {
      list.child(
        h_flex()
          .id(`mate-delivery-${group.key}`)
          .mx(6)
          .px(8)
          .py(5)
          .gap(8)
          .rounded(6)
          .items_center()
          .when(group.publishable, (el) => el.hover((s) => s.bg(t.hover)).on_click((_, cx) => this.copyPublish(cx, group)))
          .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.foreground).child(group.changes.join(", ")))
          .child(div().flex_none().text_size(10.5).text_color(group.publishable ? t.done ?? t.foreground : t.dim).child(group.publishable ? "publishable" : "waiting for merge")),
      );
    }
  }

  render(_cx) {
    const t = theme();
    const rows = mateRows(buildRows(agents(), terminals(), this.sessions, this.stages));
    this.applyAttention(rows);
    const list = v_flex().size_full().py(6).gap(2).bg(t.background);
    list.child(div().px(14).pb(4).text_size(11).text_color(t.dim).child("mate agents"));
    if (this.mateError) {
      list.child(div().mx(6).px(8).py(4).rounded(6).bg(t.blocked + "1a").text_size(11).text_color(t.muted).child(`mate unavailable: ${this.mateError}`));
    }
    if (rows.length === 0 && !this.mateError) list.child(div().px(14).py(6).text_size(12).text_color(t.dim).child("No mate sessions running"));
    for (const r of rows) list.child(this.row(t, r));
    this.deliverySection(t, list);
    return list;
  }
}
