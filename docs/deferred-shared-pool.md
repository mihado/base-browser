# Deferred: shared Chromium pool

**Deferred 2026-12-16: no real use case yet.** Dev work runs one browser per VM ([README](../README.md)). Revisit when a verification gate needs browsers no single VM should host, or per-VM Chrome memory starts to hurt.

The full pool design (Playwright Chromium containers, one per session, our own orchestrator, Traefik worktree routing, client contract, sizing) is [the README at f212243](https://github.com/mihado/base-browser/blob/f212243/README.md). Tool verdicts from that work stay in [references.md](../references.md); measurements in [survey/2026-10-23.md](../survey/2026-10-23.md).

## If it returns: one pool per trust class

From [PR #1](https://github.com/mihado/base-browser/pull/1), closed unmerged. Not decided; the shape to start from.

- **Gate** verifies internal work: allowlisted internal origins through the edge, nothing else, never a persistent profile (credentials only through the client's HTTP layer at request time).
- **Lab** renders the open web: staging smoke, agent-harness trials, scraping, authorized red-team tools; egress is the public web plus the edge with per-purpose tokens. It may restore `storageState` per purpose, never shared. camofox-browser lives here only.
- Instances never share a VM, a network zone, or a profile.
