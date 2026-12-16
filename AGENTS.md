# base-browser — agent notes

This repo installs one long-lived headless Chrome per VM, a dashboard to watch it, and agent-browser wired to it. README.md is the design; references.md holds a verdict per tool (read it before proposing another); survey/ holds the measurements.

- Operate it only through the Makefile (`make install|status|url|tabs|logs|tidy|restart|uninstall`; `base-browser <target>` from any directory). Never start Chrome or the dashboard by hand: systemd owns them, and a second dashboard exits because there is one per user.
- `make status` exits non-zero when anything is down; check it before and after a change.
- Unit templates live in `systemd/` with `@VAR@` placeholders filled by `make units`. Edit the templates, then `make install`; never edit the rendered copies in `~/.config/systemd/user/`.
- CDP stays on 127.0.0.1. The dashboard has no real auth (it hands its token to any client), so the bind address is its only access control; don't widen it without the user's say.
- CLI versions are pinned in `package.json`. Bump one on purpose, re-test the checks in survey/2026-12-16.md, and record the result there.
- Rules for agents driving the browser live in the `base-browser` skill (mihado/agents); update it with any behaviour change here. `docs/dev-repo-agents.md` only routes dev repos to it.
