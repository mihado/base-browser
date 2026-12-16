#!/usr/bin/env node
// List the tabs no live agent-browser session owns (bin/tabs.mjs decides); close them with --close.
//   tidy.mjs <cdp-port> [--close]
// Never closes a bound tab. One blank tab always stays, for the dashboard's standing session.
import { collect, socketDir } from "./tabs.mjs";

const [port, ...flags] = process.argv.slice(2);
const close = flags.includes("--close");
const { tabs } = await collect(port);

const orphans = tabs.filter((t) => !t.owner);
if (close && !socketDir && orphans.some((t) => t.url !== "about:blank")) {
  console.error("no agent-browser session state found; refusing to close (set AGENT_BROWSER_SOCKET_DIR)");
  process.exit(1);
}
const keep = orphans.findLast((t) => t.url === "about:blank")?.targetId;
const doomed = orphans.filter((t) => t.targetId !== keep);

for (const t of doomed) {
  if (close) await fetch(`http://127.0.0.1:${port}/json/close/${t.targetId}`);
  console.log(`${close ? "closed" : "orphan"}  ${t.targetId.slice(0, 8)}  ${t.url.replace(/[?#].*$/, "") || "about:blank"}`);
}
console.log(
  close
    ? `${doomed.length} orphan tab(s) closed; bound tabs untouched`
    : `${doomed.length} orphan tab(s); close them with: base-browser tidy CLOSE=1`,
);
