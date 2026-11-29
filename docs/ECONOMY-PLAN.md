# Personal Economy — implementation plan (Phase 1 output)

Scope: add a fictional-currency economy (earn → spend on optional activity time →
voluntary savings) plus an **Absolute Investment** tab that estimates family
expenditure. LIFEQUEST is paused: no `lq-*` file, `lifequest.css` or LIFEQUEST
test may change.

## 1. What the inspection found

| concern | where | consequence for the economy |
|---|---|---|
| central state | `index.html` `state` (loaded via `loadState()` → `normalize()`) | economy lives at `state.economy`; one persistence path |
| persistence | `save()` writes `JSON.stringify(state)` to `aalimTrackerV2` | free once economy is in `normalize()` |
| backup/export | `backupPayload()` serialises the whole `state` | included automatically |
| import | `importData()` → `normalize(inc)` then `mergeState()` or replace | covered by extending both functions |
| cloud sync | `cloudUploadLocal()` uploads the whole state snapshot; `cloudMergeRemote()` uses `mergeState()` | covered by the same merge extension; stable ids + union-by-id prevent duplicate transactions |
| navigation | `initNav()` hard-codes `[id,label]` items; pages are `<section class="page">` | new tabs = two nav items + two sections (added together with their UI, not before) |
| rendering | `renderAll()` list of render fns, each wrapped in `safeRun` | economy renderers join that list when the UI lands |
| offline | `sw.js` `ASSETS[]` | `econ.js` added to the list |
| tests | `tests/smoke.js` boots `index.html` in jsdom with memory localStorage | `tests/economy.js` reuses the same harness |

Safest insertion point: a new standalone module `econ.js` (loaded before the
inline app script) that owns the economy model; `index.html` changes are three
surgical hooks — `normalize()`, `mergeState()`, and later `renderAll()`/nav.

## 2. Money rules (binding)

* Currency: integer **coins**, fictional. No real INR, no payments, no banking.
* Every movement is an immutable transaction `{id, ts, date, type, amount, ref,
  source, note}`; balances are **derived** by `recompute()` so wallet and
  ledger can never disagree. Corrections are new `adjust` transactions, never
  edits of history.
* Types: `earn +`, `spend −`, `refund +`, `save −wallet/+savings`,
  `withdraw +savings/−wallet`, `adjust ±` (audited correction).
* No negatives: every spend/save/withdraw validates first and refuses.
* No debt, no fines, no mandatory savings, no expiry.
* Essentials (sleep, meals, prayer, rest, necessary breaks) are never in the
  marketplace and never need coins.
* Reward claims are `{ref, kind}`-unique: one record, one reward, forever;
  reopening/editing a task never re-pays.

## 3. Stage order (as instructed)

1. **Inspect** — this document. ✔
2. **Data model + migration** — `econ.js`: defaults, `normalize`, `merge`,
   ledger primitives, guards. Tests `tests/economy.js`. ✔ 27/27
   (regression: smoke PASS, lab 55/55, lifequest 168/168 untouched).
3. **Wages & bonuses** — study-time wages (configurable rate + daily cap,
   partial hours proportional), completion bonuses referencing tracker
   records, extracurricular bonuses (opt-in hourly wage), reward history UI.
   ✔ 52/52 (regression: smoke PASS, lab 55/55, lifequest 168/168 untouched).

   **Stage 3 formulas (integer coins, floor-rounded, never negative):**
   * study wage for day D = `floor(totalStudyMins(D)/60 × wagePerHour)`
   * opt-in extra wage    = `floor((hobbyLog+extraLog mins)(D)/60 × extraWagePerHour)`
   * daily wage payout    = `min(study + extra, dailyCap)` — bonuses uncapped
   * top-ups: claim ref `wage:<date>:<expectedTotal>` pays only the diff vs
     ledger-summed payouts for that day, so edits and multi-device merges
     converge without ever double-paying; rate cuts never claw back
   * bonuses: homework `status==="Done"` → `bonuses.homework` keyed `hw:<id>`;
     progress `"Mastered"` → `bonuses.mastered` keyed `ch:<subject|chapter>`;
     hobbyLog session → `bonuses.hobby` keyed `hb:<id>` — each once forever
     (reopen → re-complete pays nothing; no clawback on reopen)
   * **no retroactive windfall:** `wageStartDate` is set to *today* on first
     engine run; pre-existing completions are snapshotted as zero-pay
     `baseline` claims. Historical study days pay only after the explicit
     user action `ECO.backfillWages()` (confirm-dialog button in the tab)
   * **engine reads tracker records but never mutates them** (`ecoTick()`
     passes a read-only view; pinned by test 8.6)
   * **out of scope (documented):** `state.tasks` and `state.extraLog` have
     no stable ids (index-managed), so per-record task bonuses are not paid —
     paying them would require mutating tracker records or unstable refs.
     extraLog minutes still count toward the opt-in hourly wage aggregate.
4. **Marketplace** — catalogue, 15/30/60/120-min purchases, balances,
   start/complete/cancel with pending-only refunds, daily limits.
   ✔ 80/80 (regression: smoke PASS, lab 55/55, lifequest 168/168 untouched).

   **Stage 4 rules:** cost = `price15 × mins/15` (integer coins); spend and
   refund tx ids are deterministic per purchase (`txb-<pid>` / `txr-<pid>`)
   and `addTx` now refuses duplicate explicit ids — one purchase can only
   ever produce one spend and one refund, even across device merges that
   reunite a pending copy with a cancelled copy. Essentials are blocked at
   catalogue-add AND at buy time (`ESSENTIAL_RE` incl. nap); a refused buy
   leaves no trace. Daily limits are per activity per day in minutes;
   cancelled purchases free the limit. Lifecycle pending → active → done;
   only pending cancels (full refund when `settings.refundPending`);
   started/completed/cancelled refusals explain themselves in the UI.
   Prices/limits configurable per activity, custom activities addable,
   catalogue resettable; price changes apply to future buys only —
   purchase records keep the price actually paid.
5. **Savings** — transfers both ways, goals with progress, history.
   ✔ 104/104 (regression: smoke PASS, lab 55/55, lifequest 168/168 untouched).

   **Stage 5 rules:** voluntary only — no automatic deductions, no
   mandatory saving, no expiry (pinned by test 11.7). Both balances stay
   DERIVED from `save`/`withdraw` ledger txs; a goal's contribution is
   derived too (sum of txs tagged `goal:<id>`), so imports, reloads and
   multi-device merges can never double-count it (11.6, 11.6b). Deleting
   a goal never destroys coins — they become unallocated savings (11.5).
   Editing a target only recomputes pct/remaining; it never touches the
   ledger (11.4). Goal withdrawal is capped at what that goal saved
   (`goal-insufficient`), on top of the savings-balance guard. UI:
   transfer form, goal rows with progress bars + contribute/take-back/
   edit/delete, add-goal form, savings history table.
6. **Absolute Investment** — nav tab with the exact label, manual +
   year-by-year entries, nominal / inflation / +4% scenarios kept separate,
   category & year breakdowns, SVG chart, assumptions panel.
   ✔ 135/135 (regression: smoke PASS, lab 55/55, lifequest 168/168 untouched).

   **Stage 6 rules:** three figures, always separate — nominal (plain sum);
   inflation-adjusted `Σ amount × (1+r)^(target−year)` with the USER-provided
   `r` only (`r === null` → the scenario reports no number and says why;
   historical inflation is never fetched, guessed or invented); hypothetical
   growth `Σ amount × (1+g)^(target−year)` with `g` (default exactly 4%,
   configurable) — a what-if, not interest owed. `r` and `g` are NEVER
   combined or compounded together (test 13.4b checks no figure equals the
   double-compounded value; 13.4c proves identical math when r = g).
   Categories: education, food, healthcare, clothing, technology, transport,
   extracurriculars, other necessities — all eight always shown in the
   breakdown. Documented vs estimated labelled everywhere. Entries without a
   valid year count nominally and are visibly excluded from scenarios.
   Totals are derived on every render — edit/delete recalculate by
   construction. Sanitize policy aligned with the ledger: hostile negative
   amounts kept at magnitude, never credits. Optional snapshots freeze a
   calculation without affecting live numbers. Framing pinned by test 14.2:
   "estimated family expenditure… not debt, not a repayment obligation, not
   a measure of anyone's worth"; no guilt/punishment language anywhere.
   The wallet cannot be touched from this page (13.10).
7. **Dashboard & analytics** — Economy hub with Overview/Earn/Marketplace/
   Bank/Analytics tabs + a sixth tab reusing the Absolute Investment panel.
   ✔ 162/162 (regression: smoke PASS, lab 55/55, lifequest 168/168 untouched).

   **Stage 7 rules:** six internal tabs (exact labels: Overview, Earn,
   Marketplace, Bank, Analytics, Absolute Investment). The Absolute
   Investment panel is ONE renderer over ONE DOM node (`#aiPanel`),
   reparented by `aiHome()` between the top-level page and the hub's sixth
   tab — never duplicated (test 16.3 asserts a single `#aiTotals` instance
   in both homes). Analytics (`ECO.analytics`) derives everything from the
   ledger, purchase records and catalogue: 14-day zero-filled earnings,
   weekly/monthly buckets, category/activity spending (cancelled =
   refunded, excluded from net), weekly savings trend, purchased-vs-used
   time, popular activities, earnings-vs-spending. Missing data renders as
   zeros or an honest empty state — never invented; date-less txs fall back
   to their timestamp, undatable txs are never placed in a period.
   `ECO.reportJSON` exports wallet/savings/settings/catalogue/analytics/
   ledger and NEVER the private wellbeing records (pinned by 15.7, 16.7).

   **Private digital wellbeing (optional):** `state.economy.wellbeing`
   (enabled flag + screenGoals/habitLog/focusLog/milestones, all unioned by
   id on merge; enabling wins so a merge never silently switches it off).
   Pure records — every op is coin-free and tx-free (15.7b); positive
   framing only ("days counted", never days missed; no scoring, nothing to
   lose by skipping a day); no details required — labels are whatever the
   user types or nothing. Excluded from analytics, reports and the ordinary
   transaction views; lives in the user's own backup like the rest of their
   data. Copy is scanned by test 16.7 for guilt vocabulary
   (fine/penalt/debt/owe/streak/ashamed) and must stay clean.
8. **Backup/sync/offline** — verify export/import/sync carry the economy
   (structurally already true; pinned by tests), sw asset list.
9. **Regression** — full suites + LIFEQUEST-untouched proof.

## 4. Conflicts & resolutions

* *Version stamps:* `tests/lifequest.js` pins `APP_VERSION`/`CACHE`. They stay
  untouched until the final release of this feature; when they are bumped the
  two pin assertions are updated in the same commit and called out in the
  report (test maintenance, not LIFEQUEST functionality).
* *Dashboard vs separate tab:* "Absolute Investment" is a top-level nav tab
  (exact label) AND the sixth dashboard tab; both render the same panel from
  one renderer, so nothing is duplicated or renamed.
