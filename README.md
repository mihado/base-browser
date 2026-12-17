# base-browser

One long-lived headless Chrome per dev VM. Agents drive it, you watch and take over from a dashboard, and it keeps running when everyone disconnects: tmux for browsers. Clone it onto a VM and `make install`; agents pick up the rules from the `base-browser` skill in [mihado/agents](https://github.com/mihado/agents).

Status: **in use on one VM.** Verdict per tool: [references.md](references.md), read it before proposing another. Measurements: [survey/2026-12-16.md](survey/2026-12-16.md). The shared-pool design is [deferred](docs/deferred-shared-pool.md).

## Layers

| Layer | Tool | Job |
| --- | --- | --- |
| Browser | Chrome under a systemd user unit | Long-lived, restarts on crash, starts at boot. CDP on `127.0.0.1:9222` only. Profile (logins) at `~/.local/state/base-browser/profile`. |
| Human view | [playwright-cli](https://github.com/microsoft/playwright-cli) `show` | Dashboard with live screencast and takeover, plus one standing attached session so the dashboard can see Chrome. Infrastructure only: agents never use it. |
| Who owns what | `bin/tabs.mjs` (tabs page on 9224, `base-browser tabs`) | Each tab's owning agent-browser session, `review` first, orphans, tabs moved outside their session. |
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

Re-run `make install` after changing `.env`, pulling, or upgrading Node (the units record its path). It puts `agent-browser` and `base-browser` (this Makefile, from any directory) in `~/.local/bin`.

| Command | Does |
| --- | --- |
| `base-browser status` | Units, CDP and dashboard health; non-zero exit if anything is down |
| `base-browser url` | Dashboard URL with its token (the token changes on every restart), and the tabs page URL |
| `base-browser tabs` | The tabs page as text |
| `base-browser tidy` | List orphan and parked tabs and stale sessions (tab gone, idle ≥ `STALE_HOURS`=2); `CLOSE=1` cleans them up. Never touches a live session's tab |
| `base-browser logs` / `restart` / `uninstall` | journald logs; restart all units; remove units and config, keep the profile |

## Watching and taking over

Open `base-browser url` from your Mac or phone. Pick a tab in the left pane and press the lock icon to enable interactive mode: mouse, keyboard, URL bar, back and reload all drive the real tab the agent is using. With `BIND_HOST=127.0.0.1`, tunnel first: `ssh -NT -L 9223:localhost:9223 <vm>`.

The dashboard cannot say which agent session owns a tab; the tabs page (also printed by `base-browser url`) can, and flags `review` if it leaves the page it was parked on. An agent handing a page over parks it in `review` and stops touching it until you say resume. Nothing technical stops an agent typing while you do; the convention is the lock.

## Security

- **CDP never leaves loopback.** It is full control with no auth: cookies, JS on any origin, `file://`. Agents run on the same VM, so nothing else needs it.
- **The dashboard has no real auth.** `/` hands any client the token, and `Host` is not checked: whoever reaches the port drives the browser with your dev logins. The bind address is the only control.
- **Default: bind the VM's VLAN address**, fine on a dev VLAN running only your own work; untrusted work goes to the DMZ, since an agent on another dev VM can reach the port. Residual risk: DNS rebinding from a page in your own browser. Tighter: a firewall rule for your Mac and phone, or `BIND_HOST=127.0.0.1` plus SSH tunnels.
- **The tabs page is read-only**, on the dashboard's bind address, and strips query strings and fragments from URLs.
- **The profile holds dev logins only**: never personal or production accounts. A DMZ VM runs its own kit and profile; trust classes never share a VM, zone or profile.

## Decisions

- **One browser per VM, not a shared service.** The dev server is on the same machine at the origin it already trusts (HMR, cookies, OAuth callbacks just work), and the lease is "port 9222 on this VM". Cost: one dashboard URL per VM. Agents connect over CDP either way, so centralising later is a config change.
- **systemd owns Chrome, not either CLI**: processes an agent starts die with its session, and CLI daemons idle out. systemd restarts on crash, starts at boot (linger), logs to journald, and runs exactly one dashboard.
- **Ownership comes from agent-browser's own session state, not guesses**, on a separate page because the playwright-cli dashboard cannot be extended. How: the header of `bin/tabs.mjs`.
- **Pinned CLI versions** (`package.json`, pnpm): both are 0.x and move fast.

## Known issues

agent-browser 0.45.1 ([evidence](survey/2026-12-16.md), [draft upstream issue](docs/upstream-drafts/agent-browser-tab-gone.md)); the skill's rules work around each:

- **`tab_gone` is inconsistent.** In a session whose tab is gone, `console`, `errors`, `network requests` and `tab list` still exit 0, and the session announces tabs other sessions open as "New tab … opened in the background".
- **Session names hold stale tab ids.** After `tab close` + `close`, the name's next `open` fails with `tab_gone`; recovery is `tab new <url>`.
- **A new session's first command opens a tab** unless it is `open`; abandoned, that tab becomes a blank orphan.
- **Sessions over CDP never idle out.** `tidy` ends those whose tab is gone and that sat idle past `STALE_HOURS`.

base-browser:

- **Tabs pile up** between `tidy` runs. A tab kept by a closed session shows as `parked: <session>`: that name's next `open` reuses it.
- **Logins need ~30 s to reach disk**; a Chrome restart right after a login loses it.
- **One dashboard per user**, listing every playwright-cli session that user runs.
- **Chrome updates need `base-browser restart`** to take effect; agent-browser warns while Chrome is behind stable.
- **Not yet tried:** `show --annotate`, and the agent-browser stream as a phone viewer.
