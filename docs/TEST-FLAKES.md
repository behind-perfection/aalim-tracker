# Intermittent test failures — evidence and suspected root causes

Status: **documented, NOT fixed.** Both issues live in files that are frozen by
standing instruction (`lq-*`, `lifequest.*`, `tests/lifequest.js`) or in the
economy harness. No frozen file was modified to produce this document.

Recorded: 2026-12-17 (UTC) during PROJECT MAX Phase 8, stage 8A verification.

---

## 1. LIFEQUEST suite: checks 9.4 – 9.8 fail intermittently

### Symptom

```
FAIL | 9.4 the study room renders desk, chair, bookshelf, window and lamp
FAIL | 9.5 the desk front panel is drawn after the character (seated occlusion)
FAIL | 9.6 switching subject swaps the desk materials | null→chemistry
FAIL | 9.7 switching subject does NOT change the room geometry
FAIL | 9.8 both subjects keep the same seated study pose
163/168 passed
```

The five failures always arrive together, never separately, and the 9.6 detail
string is always `null→chemistry`.

### Observed rate (2026-12-17, unmodified suite, same machine)

| Window (UTC) | Runs | Result |
|---|---|---|
| 10:44, 10:52–10:53 | 2 | 163/168 (fail) |
| 10:55 – 12:43 | 8 | 168/168 (pass) |
| 12:44 (final complete run) | 1 | 163/168 (fail) |
| 12:45 – 12:47 | 3 | pass, pass, **fail** |
| 12:48 – 12:50 | 6 | fail, fail, fail, fail, pass, pass |
| 12:56 (pre-commit) | 1 | 163/168 (fail) |
| 13:05 (8B regression) | 1 | 168/168 (pass) |
| 13:24 (8C regression) | 1 | 168/168 (pass) |
| 13:25 (8C confirmation) | 1 | 163/168 (fail) |
| 13:26 – 13:27 | 3 | fail, fail, pass |

Outcomes cluster: consecutive runs under similar load give the same verdict.
Overall today: **11 failing runs out of 27 (~41%)**. The failure is *not* rare.

The strongest single piece of evidence that this is timing and not code: at
13:24:52 all six suites passed together on the stage-8C tree, and at 13:25:40
the *identical, unmodified* tree produced 163/168 with the same five checks and
the same `null→chemistry` detail.

### Root cause (proven)

`tests/lifequest.js` section 9 forces a scene and then yields to the event loop
before asserting on it:

```js
458:  E(`LQRender.setActivity(LQMapper.map({kind:"study",...subject:"Mathematics"...}))`);
459:  await new Promise(r => setTimeout(r, 80));
460:  ok("9.4 the study room renders desk, chair, bookshelf, window and lamp", ...)
```

`lifequest.js` has **two independent timers that re-resolve the world from
tracker state**, either of which can fire inside that 80 ms window:

1. `lifequest.js:130` — `wrap("save", onTrackerChanged)` →
   `lifequest.js:103` — `refreshT = setTimeout(function () { refresh(true); }, 400)`
   → `refresh(true)` → `lifequest.js:97` — `W.LQUI.refresh()`
2. `lifequest.js:142` — `pollT = setInterval(..., 1000)` →
   `lifequest.js:145` — `if (W.LQUI.current() === "world") W.LQUI.refresh()`
   (gated only by `document.hidden`)

Re-resolving from the test fixture — which has **no live timer signal** — yields
the rest area, not the study room. The suite's own comment at line 456-457 says
so: *"with no live signal the world correctly shows the rest area, so the
study-room assertions need an explicit activity."* The repaint overwrites
`.lq-layer-back` (no `lq-desk`/`lq-chair`/`lq-shelf` → 9.4), `.lq-layer-front`
(no `lq-deskfront` → 9.5) and the desk props (`data-subject` → `null`, which is
exactly the `null→chemistry` detail in 9.6, and breaks 9.7 geometry equality
and 9.8 pose).

A third, weaker path exists but was not needed to reproduce the failure:
`lq-render.js:166-183 tick()` force-re-renders on every real-clock minute change.

### Proof by injection (instrumented copies in `/tmp`, repo untouched)

| Probe | Single injected change | Result |
|---|---|---|
| A | `E("save()")` after line 458, await raised 80 ms → 700 ms | **exactly the 5 failures**, detail `null→chemistry` — deterministic |
| B | no `save()`; await raised 80 ms → 1300 ms (poll path only) | **exactly the 5 failures**, detail `null→chemistry` — deterministic |

Both clobber paths reproduce the production symptom byte-for-byte when the wait
is long enough to let the timer land. In the real suite the wait is 80 ms, so the
outcome depends on the phase of the 400 ms debounce / 1000 ms poll relative to
that window — i.e. on elapsed time since boot and machine load. Hence the
intermittency and the clustering.

### Not caused by PROJECT MAX Phase 8

* `git diff --stat 9121646 HEAD -- lq-* lifequest.* tests/lifequest.js` → **empty**; the freeze is intact.
* `max-intel.js` is not referenced by `index.html` yet (script tag arrives in stage 8D), and `tests/lifequest.js` reads only explicit frozen paths — it contains no `readdir`/glob, so untracked files cannot be picked up.
* The suite failed identically with both 8A files moved out of the repository (tree byte-identical to `e688d94`), and passed with them present.

### Possible minimal fix (NOT applied — requires lifting the freeze)

In `tests/lifequest.js` section 9 only, quiesce the world before forcing the
scene and asserting, e.g. `E("LQRender.setActive(false)")` (stops the loop and
the poll via `sync()`) plus `clearTimeout(refreshT)` exposure, or pass an
explicit `{minute:600}` and assert without the 80 ms await. Any such change
touches a frozen test file and needs explicit approval.

---

## 2. Economy suite: checks 18.2 and 18.5 fail intermittently

### Symptom

```
FAIL | 18.2 REPLACE import of a populated backup restores identical economy
FAIL | 18.5 malformed and foreign payloads are refused with zero changes
188/190 passed
```

Observed five times on 2026-12-17 — 12:43:04, 12:56, 13:05:48, 13:06:44 and
13:25:40 UTC.
Each time the *same two checks* failed together and each time an immediate
re-run passed (13:06:34 pass → 13:06:44 fail → 13:06:54 pass), which is the
signature of a timing race rather than a behavioural change. It occurs both
inside back-to-back suite loops and on standalone runs.

### Suspected root cause

```js
tests/economy.js:1096  const waitIO = () => new Promise(r => setTimeout(r, 120));
tests/economy.js:1097  const importFile = async (json, confirmVal) => { ...; win.importData(...); await waitIO(); return alerts.join(" | "); };
```

`importFile` waits a **fixed 120 ms** for jsdom's asynchronous FileReader to
finish and push its alert. Under CPU contention the callback can land after the
wait, so `alerts` is empty and both assertions — which test the alert text
(`"imported successfully"`, `"Invalid tracker JSON"`) — fail together. Same
family as issue 1: harness timing, not product behaviour. The economy module
itself performed the import correctly in every passing run.

### Possible minimal fix (NOT applied)

Replace the fixed sleep with a wait on the observable effect (poll `alerts.length`
up to a timeout). Touches `tests/economy.js`, which is outside Phase 8 scope.

---

## 3. Test results preserved at the time of recording

Complete run, 2026-12-17 12:44:15 → 12:44:56 UTC, branch
`arena/e263fb30-aalim-tracker` at `e688d94` + untracked `max-intel.js` and
`tests/max-intel.js`:

```
max-intel    25/25 passed   exit=0
max          88/88 passed   exit=0
economy     190/190 passed  exit=0
smoke        PASS           exit=0
lab          55/55 passed   exit=0
lifequest   163/168 passed  exit=1   <-- flake, section 9.4-9.8, see above
```

Pre-commit run for stage 8A, 2026-12-17 12:56:18 → 12:56:58 UTC, identical tree:

```
PASSING
  max-intel    25/25 passed   exit=0
  max          88/88 passed   exit=0
  smoke        PASS           exit=0
  lab          55/55 passed   exit=0

KNOWN INTERMITTENT FAILURES (pre-existing harness timing, see sections 1 and 2)
  economy     188/190 passed  exit=0   FAIL 18.2, FAIL 18.5
  lifequest   163/168 passed  exit=1   FAIL 9.4, 9.5, 9.6, 9.7, 9.8
```

Stage 8B regression, 2026-12-17 13:05:48 → 13:06:27 UTC, same tree plus the 8B
reasoning pipeline / generator / provider registration in `max-intel.js`:

```
PASSING
  tests/max-intel.js   68/68   exit=0    (25 from 8A + 43 added in 8B)
  tests/max.js         88/88   exit=0
  tests/smoke.js       PASS    exit=0
  tests/lab.js         55/55   exit=0
  tests/lifequest.js  168/168  exit=0

KNOWN INTERMITTENT FAILURE
  tests/economy.js    188/190  exit=0   FAIL 18.2, FAIL 18.5  (see section 2)
```

Stage 8C regression, 2026-12-17 13:24:52 → 13:25:34 UTC — **all six suites green
at once**, the first such run of the day:

```
PASSING (every suite)
  tests/max-intel.js   99/99   exit=0    (68 from 8B + 31 added in 8C)
  tests/max.js         88/88   exit=0
  tests/economy.js    190/190  exit=0
  tests/smoke.js       PASS    exit=0
  tests/lab.js         55/55   exit=0
  tests/lifequest.js  168/168  exit=0
```

Stage 8C confirmation run, 13:25:40 → 13:26:27 UTC, byte-identical tree:

```
PASSING
  tests/max-intel.js   99/99   exit=0
  tests/max.js         88/88   exit=0
  tests/smoke.js       PASS    exit=0
  tests/lab.js         55/55   exit=0

KNOWN INTERMITTENT FAILURES (both, same signatures as sections 1 and 2)
  tests/economy.js    188/190  exit=0   FAIL 18.2, FAIL 18.5
  tests/lifequest.js  163/168  exit=1   FAIL 9.4, 9.5, 9.6, 9.7, 9.8
```

Follow-up standalone runs: lifequest 13:26:34 fail, 13:26:52 fail, 13:27:09
pass; economy 13:27:23 pass, 13:27:33 pass.

No test was skipped, suppressed, weakened or edited. Both failing suites were run
as-is; the failures are recorded rather than fixed, because fixing them requires
modifying frozen LIFEQUEST files or the Economy test, which is out of scope for
PROJECT MAX Phase 8 and needs separate approval.

Command: `NODE_PATH=/tmp/smoke/node_modules node tests/<suite>.js`
