# Draft issue for vercel-labs/agent-browser (not filed)

Review before filing. Three related findings; file as one issue or split, your call.

---

**Title:** Pinned CDP session in `tab_gone`: some commands still succeed, and other sessions' tabs are announced as switchable

**Version:** agent-browser 0.45.1 (latest at the time), Linux, Chrome 159, attached with `--cdp` to a Chrome several sessions share, user config `{"cdp": "9222", "pinTab": true}`.

### 1. Some commands succeed with no bound tab

After a pinned session's tab is gone, commands disagree about it:

```bash
agent-browser --session x open http://localhost:8000/
agent-browser --session x tab close
agent-browser --session x open http://localhost:8000/   # exit 1, tab_gone
agent-browser --session x set viewport 1280 800         # exit 1, tab_gone
agent-browser --session x snapshot -i                   # exit 1, tab_gone
agent-browser --session x cookies                       # exit 1, tab_gone
agent-browser --session x console --clear               # exit 0, "Console log cleared"
agent-browser --session x errors --clear                # exit 0, "Page errors cleared"
agent-browser --session x console                       # exit 0
agent-browser --session x errors                        # exit 0
agent-browser --session x network requests              # exit 0, requests of the gone tab
agent-browser --session x tab list                      # exit 0
```

Same result whether the tab went by `tab close`, was closed from outside over CDP, or the daemon restarted while it was gone.

Impact: agents chain commands (`open …; set viewport …; console --clear; snapshot -i`). The successes interleaved with `tab_gone` make a broken session look partly healthy.

Expected: with `--pin-tab`, every command that reads or acts on the bound tab fails with `tab_gone` until `tab new`/`tab <ref>` rebinds, or the docs list which commands are session-level and exempt. (`tab list` and `tab new` being exempt makes sense: they are the recovery path.)

### 2. Other sessions' new tabs are announced in a `tab_gone` session

With session `x` in `tab_gone`, another session opens a tab:

```bash
agent-browser --session y open http://localhost:8000/?y
agent-browser --session x open http://localhost:8000/
# ⚠ New tab t12 opened in the background. Switch to it with `tab t12`.
# ✗ tab_gone: bound tab is gone (…)
```

`t12` is session `y`'s pinned tab. A healthy pinned session in the same situation prints no notice. Following the hint would hit `tab_locked`; an agent reading it may assume its own command opened the tab. With several agents opening tabs, the notice appears on most commands.

Expected: a pinned session announces only tabs it opened (or opened by its own tab), as it does when healthy.

### 3. Reusing a session name after `tab close` + `close` fails

```bash
agent-browser --session r open http://localhost:8000/?1
agent-browser --session r tab close
agent-browser --session r close
agent-browser --session r open http://localhost:8000/?2   # ✗ tab_gone
```

`<socket dir>/r.target` keeps the closed tab's `targetId` (with `"pinned": false`) after `close`, and the next `open` under the name tries it. The docs say an explicit `close` releases the pin; a released session reopening should bind a fresh tab. `close` without `tab close` reuses the tab as expected.
