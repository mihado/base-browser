#!/usr/bin/env node
// List what no live agent-browser session is using (bin/tabs.mjs decides); clean it up with --close.
//   tidy.mjs <cdp-port> [--close]
// Tabs: orphans and tabs parked by closed sessions. Never a tab a live session is bound to;
// one blank tab always stays, for the dashboard's standing session.
// Sessions: live daemons whose tab is gone and idle for STALE_HOURS (default 2). Over CDP they
// never idle out; ending one with `agent-browser close` stops its daemon and leaves Chrome alone.
import { spawnSync } from "node:child_process";
import { collect, socketDir } from "./tabs.mjs";

const [port, ...flags] = process.argv.slice(2);
const close = flags.includes("--close");
const staleMs = Number(process.env.STALE_HOURS ?? 2) * 3600_000;
const agentBrowser = process.env.AGENT_BROWSER ?? "agent-browser";
const { tabs, withoutTab } = await collect(port);

const orphans = tabs.filter((t) => !t.owner);
if (close && !socketDir && orphans.some((t) => t.url !== "about:blank")) {
  console.error("no agent-browser session state found; refusing to close (set AGENT_BROWSER_SOCKET_DIR)");
  process.exit(1);
}
const keep = orphans.findLast((t) => t.url === "about:blank" && !t.parkedBy)?.targetId;
const doomed = orphans.filter((t) => t.targetId !== keep);
const stale = withoutTab.filter((b) => b.lastNav && Date.now() - b.lastNav.getTime() >= staleMs);

for (const t of doomed) {
  if (close) await fetch(`http://127.0.0.1:${port}/json/close/${t.targetId}`);
  const label = t.parkedBy ? `parked by closed session ${t.parkedBy}` : "orphan";
  console.log(`${close ? "closed" : "tab"}  ${t.targetId.slice(0, 8)}  ${t.url.replace(/[?#].*$/, "") || "about:blank"}  (${label})`);
}
for (const b of stale) {
  const ok = !close || spawnSync(agentBrowser, ["--session", b.session, "close"], { stdio: "ignore" }).status === 0;
  console.log(`${close ? (ok ? "ended" : "FAILED to end") : "session"}  ${b.session}  (tab gone, idle since ${b.lastNav.toISOString().slice(0, 16).replace("T", " ")} UTC)`);
}
console.log(
  close
    ? `${doomed.length} tab(s) closed, ${stale.length} stale session(s) ended; live sessions' tabs untouched`
    : `${doomed.length} tab(s), ${stale.length} stale session(s); clean up with: base-browser tidy CLOSE=1`,
);
