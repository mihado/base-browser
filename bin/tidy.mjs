#!/usr/bin/env node
// Close tabs in the shared Chrome that no running agent-browser session owns.
//   tidy.mjs <cdp-port>            blank tabs only; safe while agents work
//   tidy.mjs <cdp-port> --all      every unowned tab (finished sessions, recovery leftovers)
//   add --dry-run to list without closing
// A tab is owned when a session whose daemon is running is bound to it
// (<socket dir>/<session>.target holds the binding, <session>.pid the daemon).
// One blank tab always stays: the dashboard's standing session opened it with Chrome.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const [port, ...flags] = process.argv.slice(2);
const all = flags.includes("--all");
const dry = flags.includes("--dry-run");
const cdp = `http://127.0.0.1:${port}`;

const runtimeDir = process.env.XDG_RUNTIME_DIR ?? `/run/user/${process.getuid()}`;
const socketDir =
  process.env.AGENT_BROWSER_SOCKET_DIR ??
  [join(runtimeDir, "agent-browser"), join(homedir(), ".agent-browser")].find((d) =>
    existsSync(d) && readdirSync(d).some((f) => f.endsWith(".target")),
  );

const isRunning = (pidFile) => {
  try {
    process.kill(Number(readFileSync(pidFile, "utf8")), 0);
    return true;
  } catch {
    return false;
  }
};

const owner = new Map();
for (const f of socketDir ? readdirSync(socketDir) : []) {
  if (!f.endsWith(".target")) continue;
  const session = f.slice(0, -".target".length);
  if (!isRunning(join(socketDir, `${session}.pid`))) continue;
  try {
    owner.set(JSON.parse(readFileSync(join(socketDir, f), "utf8")).targetId, session);
  } catch {}
}

const pages = (await (await fetch(`${cdp}/json/list`)).json()).filter((t) => t.type === "page");
if (all && !socketDir && pages.some((t) => t.url !== "about:blank")) {
  console.error("no agent-browser bindings found; refusing --all (set AGENT_BROWSER_SOCKET_DIR)");
  process.exit(1);
}

const unowned = pages.filter((t) => !owner.has(t.id));
// /json/list is newest first, so the last unowned blank tab is the oldest.
const keep = unowned.findLast((t) => t.url === "about:blank")?.id;
const doomed = unowned.filter((t) => t.id !== keep && (all || t.url === "about:blank"));

for (const t of doomed) {
  if (!dry) await fetch(`${cdp}/json/close/${t.id}`);
  console.log(`${dry ? "would close" : "closed"}  ${t.url}`);
}
const owned = pages.length - unowned.length;
console.log(
  `${doomed.length} tab(s) ${dry ? "to close" : "closed"}; ${pages.length - doomed.length} kept, ${owned} owned by running sessions`,
);
