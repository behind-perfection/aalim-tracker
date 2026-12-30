# Tests

No-browser boot + regression tests, using [jsdom](https://www.npmjs.com/package/jsdom).
They load the real files from this repository — nothing is mocked except the DOM.

```bash
npm i --no-save jsdom      # once
node tests/smoke.js        # tracker boot, navigation, forms, animations
node tests/lab.js          # 55 checks — Virtual Lab shell + experiment engines
node tests/lifequest.js    # 168 checks — LIFEQUEST integration (v98+)
node tests/economy.js      # 190 checks — Personal Economy engine + in-app integration
node tests/aalim-bank.js   # 238 checks — Aalim Bank loans, repayments, challenges, PWA delivery
```

Each script exits `0` when every check passes and `1` on the first failing run, and
prints `page problems:` for any console error, uncaught exception or jsdom error that
is not a known-benign "not implemented" note (`scrollTo`, `alert`, `confirm`, `print`).

If jsdom lives somewhere unusual, point `NODE_PATH` at it:

```bash
NODE_PATH=/tmp/smoke/node_modules node tests/lifequest.js
```

## Art contract

`node tools/pixel-preview.js <room> <anim> <minute> <theme> [scale]` rasterises
the shipped scene with the real stylesheet as palette and fails loud (via its
report) on any non-grey pixel or any element that is not an axis-aligned rect.
Suite checks `9.14`–`9.16` enforce the same contract headlessly: no curves,
circles, gradients or rounded corners; every scene coordinate on the 4-unit
grid; every stylesheet colour a true grey. See `docs/LIFEQUEST-PIXEL-ART.md`.

## What each suite guards

**`smoke.js`** — the app boots without the on-screen error bar; the vendored Supabase
bundle loads with no network; navigation renders; the hobby-idea edit form and the
hobby-block form never read each other's fields (the duplicate-id bug fixed in v87);
the v88 tab-open animations fire and clean themselves up.

**`lab.js`** — the Virtual Lab hub boots, the experiment registry and views render,
lab-store persistence survives a reload, and the chemistry/physics/biology engines
compute the values their UIs display.

**`economy.js`** — the Personal Economy: the ledger is the only source of truth
(every balance is derived, never stored), rewards are paid once per record,
essentials are never purchasable, daily limits hold, savings goals work, the
Absolute Investment tab is exact, and backup/import/merge/offline all survive.

**`aalim-bank.js`** — the loan & repayment system inside the existing Bank tab:

1. an additive `bank` block that a pre-Bank ledger migrates into untouched;
2. loans and repayments are ordinary ledger rows, so there is still exactly one
   coin balance and outstanding amounts are derived, never stored;
3. the 20-coin per-loan cap, the configurable overall cap, and the rule that
   borrowing can never exceed available credit;
4. **nothing is ever created silently** — no confirmation, no loan;
5. shortfall loans cover exactly the missing coins and nothing more;
6. accidental overuse is entered by hand, costed at that activity's own price
   and rounded **up** to whole coins, with limit / usage / excess all recorded;
7. **the hard rule**: no loan ever writes `purchasedTime`, changes a daily limit
   or unlocks a purchase the marketplace refuses — a rich wallet still cannot
   buy past the limit, and no loan is offered as a bypass;
8. essentials are never borrowable, by activity or by purpose;
9. repayment: partial and full, never more than is owed, never more than the
   wallet holds, never negative, never twice for the same repayment, and never
   taken automatically out of earnings;
10. academic challenges pay for **completed achievement, not hours** — nine
    examples, mandatory completion criteria, a mandatory evidence note, submit
    and approve as separate steps, and one reward per achievement forever
    (keyed to the achievement, so two devices merging cannot both be paid);
11. merge, hostile payloads, offline operation and a stale-engine fallback;
12. the real UI end to end: reachable through the visible nav inside the
    existing Bank tab, no seventh tab, every confirmation spells out its
    figures, and wages, bonuses, savings and the marketplace all still work;
13. **PWA delivery** — `sw.js` is actually executed in a sandbox with a stubbed
    Cache Storage and a stubbed network, simulating a v99 → v100 upgrade: the
    new cache is precached with the real `index.html` and `econ.js`, the stale
    cache is deleted on activate, both files are then served as a matched pair
    online *and* offline, and the loaded page reacts to a newer service worker
    (banner for a different version, silence for its own).

## Version pins

`APP_VERSION` in `index.html` and `CACHE` in `sw.js` must always carry the same
version, and both are pinned by tests — bumping one without the other fails:

* `tests/lifequest.js` 12.1 / 12.2 — the exact `vNNN` string in each file;
* `tests/aalim-bank.js` 14.64 / 15.9 — the cache name and the cross-file match.

So a version bump is always a three-file change: `index.html`, `sw.js` and those
two pinned expectations in `tests/lifequest.js`. Nothing else in LIFEQUEST is
touched by a bump, and `15.11` asserts the precache list itself is unchanged.

**`lifequest.js`** — LIFEQUEST is additive and honest:

0. **lazy loading** — a tracker-only session downloads `lq-boot.js` and nothing else:
   no game module global exists, `lifequest.css` is not linked, yet the hub, its `9`
   shortcut, the search-palette entry and the placeholder page are all already there.
   Opening the page fetches the stylesheet and the 8 modules in dependency order,
   exactly once, and replaces the placeholder with the real UI;
1. the original eight hubs, their `1`–`8` shortcuts and all 26 pre-existing pages are
   untouched, and LifeQuest appears as hub 9 (sidebar, bottom bar, search palette);
2. the tracker's `state` stays **byte-identical** (minus `lq`) while every panel,
   animation preview and the game-only reset button are driven;
3. `state.lq` survives `normalize()`, `KEYS`, `LQMerge`, `mergeState()`,
   `backupPayload()` and a real restore through the app's own `importData()`;
4. the binding academic-desk rule — every academic subject is studied seated at the
   same desk with that subject's own materials, chemistry theory never goes to the
   laboratory, astronomy/geography/maths theory never goes to the observatory;
5. only a real Virtual Lab experiment reaches the laboratory;
6. non-academic routing (garden, sanctuary, city, workshop, bedroom, library, screen);
7. live sync from the real focus and reading timers, with the exact clock;
8. strict timeline honesty — exact times only where they are really known,
   amount-only records are never positioned, untracked time is idle;
9. renderer layers, per-subject prop swap, unchanged desk geometry;
10. unbuilt environments stay honest instead of being faked;
11. accessibility and performance gating (reduced motion, ambient, pause, visibility),
    idempotent milestone awards, no `alert()`, game-only reset;
12. `APP_VERSION` and `sw.js` agree, and every new asset is precached;
13. every existing page still renders afterwards;
14. **Phase 3 evidence depth** — homework, ticked plan items, mistake analyses,
    Feynman explanations, question-bank practice, test marks, completed exams,
    project notes and tests, business log, weekly reviews, prayers, meals and
    claimed rest days all surface as records; the live pomodoro is classified
    through the tracker's own `resolveTarget()`; zero-duration markers never add
    minutes to any total; and the only tracker write reachable from the game is
    the host's own `renderHof()` badge stamp, reproduced by tracker-only navigation.

## Known intermittent failures

Two checks in `economy.js` are timing-sensitive under jsdom and fail on roughly
one run in three; they are **not** regressions and must never be "fixed" by
weakening the assertion:

* `18.2` REPLACE import of a populated backup restores identical economy
* `18.5` malformed and foreign payloads are refused with zero changes

Both wait a fixed 120 ms (`waitIO`, `tests/economy.js:1096`) for jsdom's
asynchronous `FileReader` before asserting, so a slow run races the dialogue.
Re-run the suite: a green `190/190` is the expected result.

`lifequest.js` checks `9.4`–`9.8` were historically flaky for the same class of
reason (a forced study scene repainting while frozen timers fire) and currently
pass; if they ever fail intermittently, re-run before investigating.

Add a check the same way in any suite: `ok("name", condition, optionalDetail)`.
