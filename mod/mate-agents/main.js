// Herdr agents that have a mate session, with their project, change and stage. Click a row to focus its terminal.

import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, terminals, exec, run, theme, readTextFile, window } from "herdr";
import { buildRows, mateRows, parseSessions, parseStage, resolveMate, staleChanges, RESOLVE_SCRIPT, SESSION_POLL_MS } from "./model.js";

export default class MateAgents extends View {
  init(_props, cx) {
    this.sessions = null;
    this.mateError = null;
    this.stages = new Map();
    this.polling = false;
    this.mateCmd = null;
    this.poll(cx);
    cx.timer.every(SESSION_POLL_MS, (cx) => this.poll(cx));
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
        if (sessions) await this.refreshStages(sessions);
      } catch (error) {
        this.sessions = null;
        this.mateError = String(error?.message ?? error);
      } finally {
        this.polling = false;
        cx.notify();
      }
    });
  }

  // Stages of changes that live agents work on, cached per change.
  async refreshStages(sessions) {
    const live = new Set(terminals().map((t) => t.labels?.["mate.session"]).filter(Boolean));
    const active = [...sessions.values()].filter((s) => live.has(s.id));
    for (const { change, cwd } of staleChanges(active, this.stages, Date.now())) {
      let stage = null;
      try {
        const result = await this.mate(["workflow", "next", change, "--json"], { cwd });
        stage = result.code === 0 ? parseStage(result.stdout) : null;
      } catch {
        /* keep null */
      }
      this.stages.set(change, { stage, at: Date.now() });
    }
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

  render(_cx) {
    const t = theme();
    const rows = mateRows(buildRows(agents(), terminals(), this.sessions, this.stages));
    const list = v_flex().size_full().py(6).gap(2).bg(t.background);
    list.child(div().px(14).pb(4).text_size(11).text_color(t.dim).child("mate agents"));
    if (this.mateError) {
      list.child(div().mx(6).px(8).py(4).rounded(6).bg(t.blocked + "1a").text_size(11).text_color(t.muted).child(`mate unavailable: ${this.mateError}`));
    }
    if (rows.length === 0 && !this.mateError) list.child(div().px(14).py(6).text_size(12).text_color(t.dim).child("No mate sessions running"));
    for (const r of rows) list.child(this.row(t, r));
    return list;
  }
}
