# Deferred: shared Chromium pool

**Deferred 2026-12-16 — no real use case yet.** Dev work runs one browser per VM instead; see the [README](../README.md) and [survey/2026-12-16.md](../survey/2026-12-16.md). This was the README before that decision, kept as written so the reasoning survives. Revisit when a verification gate needs browsers that no single VM should host, or when per-VM Chrome memory starts to hurt.

Original design: one warm Chromium pool for the dev network. Every project and worktree requests browsers here instead of installing headless Chrome locally — verifier gates get a browser with zero local setup. Decisions below were recorded; the service was never deployed. Tools assessed along the way live in [references.md](../references.md). The measurements behind them: [survey/2026-10-23.md](../survey/2026-10-23.md).

## If it returns: one pool per trust class

From [PR #1](https://github.com/mihado/base-browser/pull/1), closed unmerged with this deferral. Not decided; the shape to start from.

- **Two instances of the same design, never mixed.** *Gate* verifies internal work: allowlisted internal origins through the edge, nothing else; consumers are verifier gates. *Lab* renders the open web and drives staging smoke, agent-harness trials, scraping, R&D and authorized red-team tools; egress is the public web plus the edge with per-purpose scoped tokens, never core-direct.
- **Invariants per instance:** a dedicated always-on VM, thin stateless disk, start-at-boot, outbound-only except the client port. Instances never share a VM, a network zone, or a profile.
- **Profiles:** the gate never uses a persistent profile; credentials reach it only through the client's HTTP layer at request time, never reachable by page JS. The lab may restore `storageState` for a session that must be signed in, kept per purpose and never shared across purposes.
- **camofox-browser is lab-only**, never reachable from the gate.
- **Targets are URLs.** Naming, DNS and proxying belong to whatever runs the target; placement specifics (VLANs, hosts, token names) live in the private inventory, never in this repo.
- Open then: peak concurrency per instance, where the orchestrator lives (one for both or one each), one lab or two, token policy for non-public targets.

## Decisions

- **Engine: Chromium, Playwright-driven.** Firefox deferred — gates verify our own work, where a second engine buys nothing. (If that changes, Playwright's own Firefox build through this same pattern, not a second platform.)
- **Server: a pool of official Playwright Chromium containers** (`mcr.microsoft.com/playwright`, pinned) — **one container per session, recycled after each session.** A small orchestrator of ours handles lease, health, recycle, limits and reaping; no vendor ships that. Session state is saved and restored with `storageState`, a proxy is set per context, and Steel's anti-bot defaults are copied across (a browser UA, `--disable-blink-features=AutomationControlled`, no `--enable-automation`, headful under Xvfb where a site needs it).
- **Escalation for hostile sites: [camofox-browser](https://github.com/jo-inc/camofox-browser)** (MIT; Camoufox/Firefox behind REST) — for a source that only yields to a Firefox-class fingerprint. Run it with `CAMOFOX_ACCESS_KEY` set and its crash telemetry off (`CAMOFOX_CRASH_REPORT_ENABLED=false`). Verdict: [references.md](../references.md).
- **Steel rejected: single-session self-host.** Three parallel sessions kill the process and the API has no auth. Evidence, and the Playwright calls that replace its session API: [survey/2026-10-23.md](../survey/2026-10-23.md).
- **Principle: reliable, boring primitives composed to do the work; a tool earns its place by evidence.**
- **Topology: one dedicated, always-on VM on the private network.** 8 vCPU, 16 GB RAM, thin disk (stateless), static IP, start-at-boot, no ballooning. The gate must never share fate with a workstation or a box that powers down. It shares its host with the execution plane and initiates outbound HTTPS to tested URLs only.
- **Clients: [`playwright-core`](https://github.com/microsoft/playwright) only** — protocol client, never `playwright install`. Endpoint from env, one context per run, `close()` in a `finally`, backoff on 429/503.

## Sizing

**TBD — measure per-container CPU/RAM and recycle time first.** The old "20 concurrent sessions ≈ 6–10 GB" assumed one Steel process, which serves one session and dies at three; ignore it. Size the VM against a measured peak instead. What holds regardless: `CONCURRENT`-style depth plus a deep queue absorbs the thundering herd (N worktrees verifying at once); clients treat 429/503 as retry-with-backoff, never as gate failure; `TIMEOUT` kills leaked sessions, `finally`-close is the plan, timeout the backstop.

## Client contract

```js
import { chromium } from "playwright-core"; // client only, no browser download
const browser = await chromium.connect(process.env.BROWSER_WS_URL);
const context = await browser.newContext(); // fresh profile per run
try {
  const page = await context.newPage();
  // ... verifier assertions ...
} finally {
  await browser.close(); // ends the session; the orchestrator recycles the container
}
```

The orchestrator hands out the `wsEndpoint` of a `launchServer` inside the leased container, so `connect()` is the default path and the client/image version pin is what keeps it valid. A container that also exposes CDP is reachable with `connectOverCDP()` — that is the path `chrome-devtools-mcp --browserUrl` takes for live inspection. Pin the `playwright-core` version with the server image tag; bump as one change.

## Worktree routing (Traefik)

Verifiers reach worktrees through per-host Traefik, never directly. Each dev server stays on `127.0.0.1`; Traefik terminates TLS at the network edge and proxies to loopback. Certs (public wildcard via DNS-01) and wildcard DNS are solved outside this repo — assumed present.

- **One file per worktree** in Traefik's watched directory (`/routes/<slug>.yml`), write-temp-then-rename, deleted on teardown. Never a shared file — no merge conflicts by construction.
- **Names derive from worktree identity**, sanitized to `[a-z0-9-]`. Router, service, and hostname all come from the same slug, so the verifier reconstructs `https://<slug>.dev.<domain>` with zero discovery.
- **The file is the port record** — whatever loopback port the dev server took goes in the service URL; nothing else needs to know it.

```yaml
http:
  routers:
    wt-feature-x:
      rule: "Host(`feature-x.dev.example.com`)"
      service: wt-feature-x
      entryPoints: [websecure]
      tls: {} # wildcard cert is the default
  services:
    wt-feature-x:
      loadBalancer:
        servers: [{ url: "http://127.0.0.1:5173" }]
```

Rules that keep 20 worktrees honest:

1. **Stale files lie.** A worktree that dies without cleanup leaves a route to a dead backend. Teardown hook deletes the file; a reaper (route files vs. live worktrees, on a timer) is the backstop.
2. **502 is infra, 500 is product.** The verifier pre-checks the URL and says "route missing?" on connection failure — a red gate must never mean a stale route.
3. **Allowed-hosts follows the hostname.** Traefik forwards the public name to loopback, so frameworks still need it in `allowedHosts`; binding localhost exempts nothing here.

## Client layers

The pool serves browsers; what drives them stratifies by need, fastest first:

1. **Deterministic Playwright** (`playwright-core`; the example client and the Steel `docker-compose.yml` were removed with this deferral, see git history) — known-assertion gates. Zero model latency, zero token cost. Default choice.
2. **Jev loop** (later, [jev-browser](https://github.com/Ying-Kai-Liao/jev-browser) blueprint) — planner LLM + ~300 ms typed decisions on DOM state for fast agentic flows. A local decision model removes the paid API.
3. **[midscene](https://github.com/web-infra-dev/midscene)** (contender, MIT) — vision-driven actions and assertions on the same page, scoped to where DOM fails. Assessment in [references.md](../references.md).

## Open questions (TBD)

- Peak concurrency CI and agents must sustain — what the pool gets sized and capped against.
- Whether a live viewer is needed. Playwright has none built in, so a session a human can watch means headful under Xvfb, a CDP screencast, or video and trace after the fact.
- Recycle cost per session — cold container start against context reset, measured before the recycle policy is fixed.
- Where the orchestrator lives: on the pool VM, or with the execution plane that already holds the queue.
