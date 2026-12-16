# base-browser

One long-lived headless Chrome per dev VM. Agents drive it, you watch and take over from a dashboard, and it keeps running when everyone disconnects: tmux for browsers. Clone it onto a VM, `make install`, paste [the agent instructions](docs/dev-repo-agents.md) into each dev repo.

Status: **in use on one VM**. Tools assessed along the way live in [references.md](references.md); read it before proposing a different one. Measurements behind these decisions: [survey/2026-12-16.md](survey/2026-12-16.md). The earlier shared-pool design is [deferred](docs/deferred-shared-pool.md).

## Layers

| Layer | Tool | Job |
| --- | --- | --- |
| Browser | Chrome under a systemd user unit | Long-lived, restarts on crash, starts at boot. CDP on `127.0.0.1:9222` only. Profile (logins) at `~/.local/state/base-browser/profile`. |
| Human view | [playwright-cli](https://github.com/microsoft/playwright-cli) `show` | Dashboard with live screencast and takeover, plus one standing attached session so the dashboard can see Chrome. Infrastructure only: agents never use it. |
| Who owns what | `bin/tabs.mjs` (tabs page on 9224, `base-browser tabs`) | Each tab's owning agent-browser session, read from agent-browser's own state; `review` first; orphans; tabs moved by something other than their session. |
| Agent hands | [agent-browser](https://github.com/vercel-labs/agent-browser) | Interactive actions, snapshots, diffs. Configured VM-wide (`~/.agent-browser/config.json`: `cdp`, `pinTab`) so every session gets its own tab in the shared Chrome with no flags. |
| Repeatable checks | Playwright Test | E2E and regression tests, in each dev repo. They launch their own browser, not this one. |

Rule of thumb: if an agent is looking at the page, agent-browser; if code is checking the page, a Playwright test.

## Install on a VM

Needs Linux with systemd ≥ 249 (`Upholds=`), Node, pnpm, curl, and a Chrome or Chromium (`make chrome` downloads Playwright's when there is none).

```bash
git clone git@github.com:mihado/base-browser.git ~/base-browser && cd ~/base-browser
cp .env.example .env    # optional: PUBLIC_HOST=<vm dns name>, BIND_HOST=127.0.0.1, ports
make install            # pinned CLIs, units, agent-browser config, linger; ends with `make status`
```

Re-run `make install` after changing `.env`, pulling this repo, or upgrading Node (the units record Node's path). It links two commands into `~/.local/bin`: `agent-browser`, and `base-browser`, which runs this Makefile from any directory.

| Command | Does |
| --- | --- |
| `base-browser status` | Units, CDP and dashboard health; non-zero exit if anything is down |
| `base-browser url` | Dashboard URL with its token (the token changes on every restart), and the tabs page URL |
| `base-browser tabs` | The tabs page as text |
| `base-browser tidy` | List orphan tabs, tabs parked by closed sessions, and stale sessions (tab gone, idle ≥ `STALE_HOURS`, default 2); `CLOSE=1` closes those tabs and ends those sessions' daemons. Never touches a tab a live session is bound to; one blank tab stays |
| `base-browser logs` / `restart` / `uninstall` | journald logs; restart all units; remove units and config, keep the profile |

## Watching and taking over

Open `base-browser url` from your Mac or phone. Pick a tab in the left pane and press the lock icon to enable interactive mode: mouse, keyboard, URL bar, back and reload all drive the real tab the agent is using. With `BIND_HOST=127.0.0.1`, tunnel first: `ssh -NT -L 9223:localhost:9223 <vm>`.

The dashboard groups every tab under one session and shows only titles and URLs; the tabs page (`base-browser url` prints it) says which agent session owns each tab. `review` is listed first and highlighted; a tab moved by something other than its session (you in the dashboard, or the app redirecting) is flagged in red with the URL its session last saw. An agent presenting a page for review leaves it in its `review` session and stops touching it until you say resume ([the convention](docs/dev-repo-agents.md#presenting-a-ui-for-review)). Nothing technical stops an agent typing while you do; the convention is the lock.

## Security

- **CDP never leaves loopback.** It is full control with no auth: cookies, JS on any origin, `file://`. Agents run on the same VM, so nothing else needs it.
- **The dashboard has no real auth.** `/` redirects any client to the tokenized path, and the `Host` header is not checked. Whoever reaches the port can drive the browser with your dev logins. The bind address is the only control.
- **Default: bind the VM's VLAN address.** Fine on a dev VLAN running only your own work; run untrusted work (agents on unknown repos or the open web) in the DMZ VLAN, because an agent on another dev VM can reach this port too. The residual risk is DNS rebinding from a page open in your own desktop browser. Tighter options, in order: a firewall rule allowing the port from your Mac and phone only, or `BIND_HOST=127.0.0.1` plus SSH tunnels.
- **The tabs page is read-only** and on the same bind address as the dashboard. It shows session names, page titles and URLs with query strings and fragments removed.
- **The profile holds dev logins only.** Whoever reaches the dashboard drives the browser as you, so sign in to the apps you are developing and never to personal or production accounts.
- **Trust classes never share a VM, a network zone, or a profile.** A DMZ VM runs its own kit with its own profile; never copy a dev VM's profile there. (Carried from the trust-class design in [PR #1](https://github.com/mihado/base-browser/pull/1).)

## Decisions

- **One browser per VM, not a shared service.** The dev server is on the same machine, reached at the origin it already trusts, usually `localhost` (HMR, localhost cookies and OAuth callbacks just work), the browser's lifetime matches the VM's, and the lease is "port 9222 on this VM". Cost: one dashboard URL per VM. The connection is a CDP endpoint either way, so moving to a central service later is a config change for agents.
- **systemd owns Chrome, not either CLI.** Processes an agent starts die with its session; CLI daemons have idle timeouts. systemd gives restart on crash, start at boot (linger), journald logs, and exactly one dashboard. The Makefile is the interface on top.
- **Four units.** `chrome` (with `Upholds=attach`, so a crash re-attaches the dashboard session), `attach` (a standing `playwright-cli attach`; attached sessions never idle out), `show` (the dashboard; retries until its bind address exists at boot), `tabs` (the tabs page).
- **Ownership comes from agent-browser, not guesses.** The playwright-cli dashboard cannot be extended, so a separate page shows it. A tab's owner is the live session (daemon pid running) whose daemon reports it as its active tab (`/api/tabs` on the session's stream port), falling back to `<session>.target`. The daemon's URL follows the session's own commands but not navigation from outside it, so Chrome's URL differing from it means something else moved the tab. "Last navigation" is the `.target` file's time; agent-browser keeps no per-command activity record, and collecting one would mean holding every session's stream open.
- **Chrome flags:** `--headless=new`, CDP on loopback, a persistent `--user-data-dir`, `--disable-renderer-backgrounding` (agent-browser's advice for a browser it did not launch: hidden pinned tabs otherwise run timers at about one per second).
- **Pinned CLI versions** in `package.json`, installed with pnpm (`pnpm-lock.yaml`; `allowBuilds` lets agent-browser link its native binary) (`@playwright/cli` 0.1.26, `agent-browser` 0.45.1): both are 0.x and move fast.

## Known issues

- **`tab_gone` after reusing a session name.** After `tab close` + `close`, agent-browser 0.45.1 keeps the dead tab's id and the next `open` under that name fails; Chrome restarts and `tidy` do the same. Recovery is `tab new <url>`. The dev-repo convention avoids the first case by finishing with `close` only, so each session name keeps one tab.
- **In a `tab_gone` session, some commands still succeed.** `console`, `errors`, their `--clear` forms, `network requests` and `tab list` exit 0 with no tab, while `open`, `set`, `snapshot` and `cookies` fail; a `;` chain hides the failure. The same session also reports tabs other sessions open ("New tab tN opened in the background. Switch to it with `tab tN`"), which a healthy pinned session does not. Agents stop on `tab_gone` and chain with `&&` ([snippet](docs/dev-repo-agents.md)); upstream issue drafted in [docs/upstream-drafts/agent-browser-tab-gone.md](docs/upstream-drafts/agent-browser-tab-gone.md).
- **A new session's first command opens a tab.** Any first command other than `open` (`get url`, `tab list`, `set viewport`, `console --clear`) creates a blank tab bound to the session; abandoned or closed, it is what turns up as a blank orphan.
- **Tabs pile up.** `close` keeps a session's tab by design, `tab_gone` recovery binds a fresh tab and leaves the old one, a cancelled subagent never closes, and any command without `--session` gives the default session a tab: 9 tabs for about 4 live sessions after a day in base-stack. The snippet covers what agents can do; `tidy` lists and, with `CLOSE=1`, closes the rest, only ever tabs no live session owns.
- **Sessions over CDP never idle out**, so a session whose tab is gone keeps its daemon until `close`. The tabs page lists them with their idle time; `tidy` ends the ones idle past `STALE_HOURS`. A tab kept by a closed session shows as `parked: <session>`, not orphan: that name's next `open` reuses it.
- **Logins need ~30 s to reach disk.** A Chrome restart right after a login loses it.
- **One dashboard per user**, listing every playwright-cli session the user runs. A second `show` exits saying the dashboard is running.
- **agent-browser warns when Chrome is behind stable.** Update the VM's Chrome (`apt upgrade`), then `base-browser restart`.
- **Not yet tried:** `show --annotate` for design feedback, and the agent-browser stream for a phone-friendly viewer.
