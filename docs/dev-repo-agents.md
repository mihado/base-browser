# Snippet for dev repos

Paste the section below into a dev repo's `AGENTS.md` and fill in the placeholders. The rules live in the `base-browser` skill ([mihado/agents](https://github.com/mihado/agents), `.agents/skills/engineering/base-browser`); this snippet carries only what the repo knows.

---

## Browser

This VM runs base-browser: load the `base-browser` skill for any browser work. The web app is at `http://localhost:<web port>`; always use that origin. <!-- Name any other local ports an agent could mistake for the app, e.g. "Port 3001 is Langfuse, not the app." -->
