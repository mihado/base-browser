# Snippet for dev repos

Paste the section below into a dev repo's `AGENTS.md` (or `CLAUDE.md`). It assumes base-browser is installed on the VM (`base-browser status` answers). Why each rule exists: [README](../README.md) and [survey/2026-12-16.md](../survey/2026-12-16.md).

---

## Browser

This VM runs one shared headless Chrome (base-browser). Drive it with `agent-browser`, which is already configured to connect to it, one pinned tab per session.

- Do not launch a browser, install Playwright browsers, or use `playwright-cli`; those belong to base-browser. Do not start or stop Chrome yourself. If the browser misbehaves, run `base-browser status` and report what it says.
- Always pass `--session <name>`; without it every agent shares one tab. Use `main` for your own work, `review` for a page shown to the human, and `sub-<task>` for each subagent. The same name gets the same tab next time.
- Never run any command without `--session`, including `tab list`: the default session opens a tab of its own.
- `base-browser tabs` shows which session owns each tab, which tabs no session owns, and which were moved by something other than their session. Close only your own session's tab; orphans are the human's to clear with `base-browser tidy`.
- The dev server is on this machine. Open the web app at the origin it trusts, usually `http://localhost:<web port>`, and always use that same origin: apps that check the request origin reject `127.0.0.1`, and the login cookie belongs to the host it was set on, so a login at `localhost` is invisible at `127.0.0.1`. <!-- Fill in the origin, and name any other local ports an agent could mistake for the app. -->
- Sign-in for the dev app happens once, by the human through the dashboard; the session persists in the browser profile. Never type credentials yourself unless the human gives you a dev account for it; then fill them from shell variables and never echo them.
- Refs change when the page re-renders. Take a fresh `snapshot -i` immediately before filling a form and after any navigation; a fill against an old ref can silently do nothing.
- Start with `agent-browser --session <name> open <url>`: in a new session, any other first command (even `get url` or `tab list`) opens a blank tab of its own. Finish with `agent-browser --session <name> close`, which keeps the tab for the next run. When a session is done for good (a finished subagent, a one-off comparison), remove its tab first: `agent-browser --session <name> tab close`, then `close`. Never run `close --all` or `tab <ref>` on another session's tab: they belong to other agents.
- If a command fails with `tab_gone` (Chrome restarted or someone tidied tabs), stop: run nothing else in that session until `agent-browser --session <name> tab new <url>` has rebound it. Some commands (`console`, `errors`, their `--clear`, `network requests`, `tab list`) still exit 0 with no tab, so chain session commands with `&&`, never `;`, after anything that can hit `tab_gone`, `open` above all. A "New tab … opened in the background" notice in a session names a tab some other session opened; leave it alone.
- To check a UI change: `snapshot -i` before, `diff snapshot` after; report its summary. `diff screenshot --baseline <file>` confirms that something visual changed, but its percentage overstates layout shifts. `diff url <a> <b>` navigates the current tab, so run it only in its own session (`--session diff`), never in `review`.
- Logins persist across Chrome restarts once Chrome has flushed them, about 30 seconds after login.
- E2E tests (Playwright Test) launch their own browser; never point them at the shared Chrome on port 9222.

### Presenting a UI for review

1. `agent-browser --session review open <url>`, then navigate to the exact state to review. If the page must keep running while hidden (HMR, animations, polling), run `agent-browser --session review tab keep live`.
2. Report: both links from `base-browser url` (the dashboard, and the tabs page, which lists `review` first and flags it if it leaves the parked page), the page and state, and what changed (the `diff snapshot` summary when you have one).
3. Stop using the `review` session until the human says to resume: no navigation, reload, or input there. The human takes control in the dashboard by selecting the tab and enabling interactive mode.
