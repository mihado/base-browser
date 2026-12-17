#!/usr/bin/env node
// Who owns each tab in the shared Chrome, from agent-browser's own session state.
//   tabs.mjs <cdp-port> [--json]                          print the table
//   tabs.mjs <cdp-port> --serve <host> <port> <dash-port>  read-only page next to the dashboard
//
// Owner: the live session (daemon pid running) whose daemon reports the tab as its
// active one (/api/tabs on the session's stream port), else its <session>.target binding.
// Last navigation: when and where the owning session last navigated (<session>.target).
// Moved: Chrome's URL differs from that one, so something other than the session moved
// the tab (the human in the dashboard, or the app redirecting).
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";

const runtimeDir = process.env.XDG_RUNTIME_DIR ?? `/run/user/${process.getuid()}`;
export const socketDir =
  process.env.AGENT_BROWSER_SOCKET_DIR ??
  [join(runtimeDir, "agent-browser"), join(homedir(), ".agent-browser")].find(
    (d) => existsSync(d) && readdirSync(d).some((f) => f.endsWith(".target")),
  );

const read = (file) => {
  try {
    return readFileSync(join(socketDir, file), "utf8");
  } catch {
    return null;
  }
};

const isRunning = (session) => {
  try {
    process.kill(Number(read(`${session}.pid`)), 0);
    return true;
  } catch {
    return false;
  }
};

async function sessionTab(session) {
  let binding = null;
  try {
    binding = JSON.parse(read(`${session}.target`));
  } catch {}
  const lastNav = binding ? statSync(join(socketDir, `${session}.target`)).mtime : null;
  let targetId = binding?.targetId ?? null;
  let lastUrl = binding?.url ?? "";
  // The daemon's view updates with the session's own commands but not with navigation from
  // outside it; <session>.target lags it by a few seconds, so it is only the fallback.
  const port = read(`${session}.stream`)?.trim();
  if (port) {
    try {
      const tabs = await (await fetch(`http://127.0.0.1:${port}/api/tabs`, { signal: AbortSignal.timeout(1500) })).json();
      const active = tabs.find((t) => t.active);
      if (active) ({ targetId, url: lastUrl } = active);
    } catch {}
  }
  return { session, targetId, lastUrl, lastNav };
}

export async function collect(cdpPort) {
  const sessions = socketDir
    ? readdirSync(socketDir).filter((f) => f.endsWith(".pid")).map((f) => f.slice(0, -4)).filter(isRunning)
    : [];
  const bound = await Promise.all(sessions.map(sessionTab));
  // A closed session keeps its tab for the name's next `open`: parked, not owned.
  const parkedBy = new Map();
  for (const f of socketDir ? readdirSync(socketDir) : []) {
    const session = f.slice(0, -".target".length);
    if (!f.endsWith(".target") || sessions.includes(session)) continue;
    try {
      parkedBy.set(JSON.parse(read(f)).targetId, session);
    } catch {}
  }
  const pages = (await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()).filter((t) => t.type === "page");
  const tabs = pages.map((t) => {
    const s = bound.find((b) => b.targetId === t.id);
    const moved = Boolean(s?.lastUrl) && s.lastUrl !== t.url;
    return { targetId: t.id, title: t.title, url: t.url, owner: s?.session ?? null, parkedBy: s ? null : (parkedBy.get(t.id) ?? null), lastUrl: s?.lastUrl ?? null, lastNav: s?.lastNav ?? null, moved };
  });
  const rank = (t) => (t.owner === "review" ? 0 : t.owner ? 1 : 2);
  tabs.sort((a, b) => rank(a) - rank(b) || String(a.owner).localeCompare(String(b.owner)));
  // Over CDP a session daemon never idles out, so one whose tab is gone keeps running until `close`.
  const withoutTab = bound.filter((b) => !pages.some((p) => p.id === b.targetId)).map(({ session, lastNav }) => ({ session, lastNav }));
  return { tabs, withoutTab, sessionsFound: Boolean(socketDir) };
}

const ago = (d) => {
  if (!d) return "";
  const s = Math.round((Date.now() - d.getTime()) / 1000);
  return s < 90 ? `${s}s ago` : s < 5400 ? `${Math.round(s / 60)}m ago` : `${Math.round(s / 3600)}h ago`;
};
// Dev URLs only, but never echo query strings or fragments: they can carry tokens.
const shortUrl = (u) => (u.startsWith("data:") ? "data:…" : u.replace(/[?#].*$/, ""));
const who = (t) => (t.owner === "review" ? "★ review" : t.owner ?? (t.parkedBy ? `parked: ${t.parkedBy}` : "ORPHAN"));
const goneList = (withoutTab) => withoutTab.map((b) => (b.lastNav ? `${b.session} (idle ${ago(b.lastNav).replace(" ago", "")})` : b.session)).join(", ");

function text({ tabs, withoutTab }) {
  const rows = tabs.map((t) => [
    who(t),
    shortUrl(t.url) || "about:blank",
    t.lastNav ? `navigated ${ago(t.lastNav)}` : "",
    t.moved ? `MOVED by something other than its session: human or app redirect (session last saw: ${shortUrl(t.lastUrl)})` : "",
  ]);
  const w = [0, 1, 2].map((i) => Math.max(...rows.map((r) => r[i].length), 0));
  const lines = rows.map((r) => r.map((c, i) => (i < 3 ? c.padEnd(w[i]) : c)).join("  ").trimEnd());
  if (withoutTab.length) lines.push(`live sessions whose tab is gone: ${goneList(withoutTab)}`);
  return lines.join("\n");
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

function html({ tabs, withoutTab }, dashUrl) {
  const row = (t) => {
    const cls = [t.owner === "review" && "review", !t.owner && "orphan", t.moved && "moved"].filter(Boolean).join(" ");
    const note = t.moved ? `moved by something other than its session (the human, or the app redirecting); the session last saw ${esc(shortUrl(t.lastUrl))}` : "";
    return `<tr class="${cls}"><td>${esc(who(t))}</td><td>${esc(t.title)}<br><small>${esc(shortUrl(t.url) || "about:blank")}</small></td><td>${t.lastNav ? `navigated ${ago(t.lastNav)}` : ""}</td><td>${note}</td></tr>`;
  };
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="5"><title>base-browser tabs</title>
<style>body{font:14px system-ui,sans-serif;margin:24px;color:#111}table{border-collapse:collapse;width:100%}td,th{padding:8px 10px;border-bottom:1px solid #ddd;text-align:left;vertical-align:top}small{color:#666}
tr.review{background:#fff6d6;font-weight:600}tr.orphan{color:#888}tr.moved td:last-child{color:#b00020;font-weight:600}</style>
<h1 style="font-size:18px">Tabs in the shared Chrome <small>· refreshes every 5 s · <a href="${esc(dashUrl)}">open dashboard</a></small></h1>
<table><tr><th>Session</th><th>Page</th><th>Last navigation by its session</th><th></th></tr>${tabs.map(row).join("")}</table>
${withoutTab.length ? `<p><small>Live sessions whose tab is gone (<code>base-browser tidy</code> ends idle ones): ${esc(goneList(withoutTab))}</small></p>` : ""}`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [cdpPort, ...args] = process.argv.slice(2);
  if (args[0] === "--serve") {
    const [, host, port, dashPort] = args;
    createServer(async (req, res) => {
      try {
        const body = html(await collect(cdpPort), `http://${req.headers.host?.replace(/:\d+$/, "")}:${dashPort}/`);
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(body);
      } catch (e) {
        res.writeHead(503, { "content-type": "text/plain" }).end(`Chrome not answering on ${cdpPort}: ${e.message}\n`);
      }
    }).listen(Number(port), host, () => console.log(`tabs page on http://${host}:${port}/`));
  } else {
    const data = await collect(cdpPort);
    console.log(args.includes("--json") ? JSON.stringify(data, null, 2) : text(data));
  }
}
