# PROJECT MAX — implementation plan (inspection output)

Two independently configurable AI agents (Past Max, Future Max) + one human
decision-maker, built as an independent module inside the Aalim Tracker.
**Structure first — personalities are configured later through the app's
Agent Settings. The engine contains NO hardcoded characters.**

## 1. What the inspection found (integration points)

* **Conventions:** vanilla JS, no build step; module engines live in their own
  file as one IIFE global (`econ.js` → `ECO`, ES5 style for old machines);
  UI renderers live in the inline app script in `index.html`; pages are
  `<section id="..." class="page">` with a JS-built internal tab strip
  (`.ecoTabs` / `.ecoPane` pattern) driven by a render function registered in
  the global `renderAll()` array; nav = `HUBS` (sidebar) → `NAVF` (search
  palette) → subtabs; `safeRun` wraps boot calls; `lsGet` for JSON storage.
* **Storage:** tracker state lives in ONE key `aalimTrackerV2`; every backup,
  cloud-file sync and Supabase payload is exactly `data: state` — so a module
  with its own storage key is **automatically excluded** from all existing
  sync/backup paths. That is precisely what MAX requires (privacy rule §6).
* **Nav constraint (binding):** the frozen LIFEQUEST suite pins the static
  `HUBS` list (`home…set`, 8 entries) and requires `HUBS[8]` to be the
  dynamically-pushed `quest` hub with key "9". Therefore MAX **cannot** be a
  new static hub. Safest integration: one page `max` inside the existing
  **Progress hub**, with five internal tabs (Conversations, Agent Settings,
  Memory Manager, Evolution, System) — same shape as the Economy hub.
* **Service worker:** `sw.js` ASSETS lists every app file; `max.js` must be
  added (one line, no CACHE version bump — byte-change of sw.js itself
  triggers the standard update cycle).

## 2. Architecture

```
max.js  (new)          MAX global — pure ES5 engine, zero DOM, zero network
                       except the explicitly-configured provider transport.
  ├─ data model + normalize (junk-proof, id-generating)
  ├─ storage layer     own key "aalimTrackerMaxV1"; corrupt data is
  │                    QUARANTINED (kept under *_corrupt_<ts>), never lost;
  │                    persist() returns false on failure — never silent
  ├─ conversations     create/list/search/rename/archive/delete(+messages)
  ├─ agent router      modes: past | future | both; append-on-success;
  │                    optional second-sees-first (exclusion list when off)
  ├─ context manager   per-agent: system prompt from CONFIG (dynamic),
  │                    approved OWN memories only, authorized tracker info
  │                    via injected MAX.trackerBridge, bounded shared
  │                    history — no duplication, privacy toggles respected
  ├─ memory system     separate stores per agent + proposals with
  │                    approve/edit/reject; nothing saves without the user
  ├─ configuration     CONFIG_GROUPS schema (8 groups, all fields editable);
  │                    versioned saves + reset + validated import/export
  ├─ evolution         append-only event log, config snapshots, milestones,
  │                    memory-growth stats — personality never auto-changes
  └─ provider layer    MAX.providers registry: "none" (default, honest) +
                       "openai" (OpenAI-compatible chat endpoint, user-
                       supplied baseUrl/model/key stored locally only).
                       Scripted responses are NEVER presented as AI.
index.html (modified)  script tag, HUBS/initNav entries, CSS selectors
                       extended (.ecoTabs,.maxTabs …), <section id="max">
                       markup, MAXUI renderer + showPage hook.
sw.js (modified)       + "max.js" in ASSETS.
tests/max.js (new)     unit matrix + jsdom integration + isolation proofs.
```

**Agent slots:** ids `past` / `future` are structural; *name, description and
every personality field are config data*. Defaults are empty/neutral — an
unconfigured agent says so honestly and invites configuration. The only
engine-level constants are the §8 interaction rules (user initiates, user
chooses, agents never initiate/interrupt/talk to each other, no
impersonation, memory needs approval) — rules, not personalities.

**Providers:** no key ever in code. `prefs.providerId="none"` → reply()
returns `{ok:false, why:"no-provider"}` and the UI shows a clear "AI provider
not connected" state with a link to System settings. The openai-compatible
provider sends ONLY the assembled request for the selected reply (bounded
history + own approved memories + authorized tracker info) directly from the
browser to the user's configured endpoint; the key lives in localStorage on
the user's device with an explicit on-screen warning.

**Interaction rules (§8) enforcement:** engine exposes no timer, scheduler or
autonomous path — `reply()` runs only from a user send action; both agents
write under their own ids/names; memories persist only via user resolution of
proposals or explicit user entry; config changes only via user save/reset/
import (each logged to Evolution with a snapshot).

## 3. Phase → deliverable map

| Phase | Deliverable | Files |
|---|---|---|
| 1 Foundation | engine file, data models, storage abstraction, nav + script wiring | max.js, index.html, sw.js |
| 2 Conversations | conversation/message manager, router, shared history, response interface | max.js |
| 3 Memory | separate stores, proposals, approve/edit/reject, search | max.js |
| 4 Configuration | editable schema, dynamic loading, versioning, import/export | max.js |
| 5 UI | Conversations / Agent Settings / Memory Manager / Evolution / System tabs | index.html |
| 6 AI integration | provider abstraction + openai-compatible transport + honest unconfigured state | max.js, index.html |
| 7 Testing | unit + integration + isolation + regression of all existing suites | tests/max.js |

## 4. Guard rails (binding)

* LIFEQUEST frozen at `9121646`: no lq-*/lifequest.* changes; `HUBS[8]`
  stays `quest`; bottom bar untouched.
* Virtual Lab lock (COMING SOON) untouched. Personal Economy untouched
  (`econ.js`, economy tests, its UI) — MAX only ADDS a sibling page.
* No version-stamp bumps (v99 stays). No frameworks, no build step, no new
  dependencies. No fake functionality: everything provider-dependent is
  visibly labelled as requiring configuration.
* MAX data never enters `aalimTrackerV2`, tracker backups, cloud-file sync
  or Supabase; deleting tracker data never touches MAX and vice versa.

## 5. Status (post-build)

All seven phases complete on this branch:

* ✔ **P1 Foundation** — `max.js` engine + own storage key `aalimTrackerMaxV1`,
  script tag after econ.js, nav entry in the Progress hub, sw.js precache.
* ✔ **P2 Conversations** — manager (create/list/search/rename/archive/delete),
  router (past / future / both, second-sees-first switch), shared chronological
  history, async response interface with append-on-success.
* ✔ **P3 Memory** — separate per-agent long-term stores, proposal workflow
  (propose → approve / edit-approve / reject), user-direct memories, search.
* ✔ **P4 Configuration** — 8-group schema (52 editable fields per agent),
  versioned saves with Evolution snapshots, reset, validated import/export.
* ✔ **P5 UI** — five tabs: Conversations, Agent Settings, Memory Manager,
  Evolution, System (provider, privacy toggles, limits, backup, delete).
* ✔ **P6 AI integration** — provider registry; default "none" answers with an
  honest refusal and generates NOTHING; OpenAI-compatible transport (cloud or
  local server) sends only the assembled request; keys stay on-device.
* ✔ **P7 Testing** — `tests/max.js` 88/88; full regression: economy 190/190,
  smoke PASS, lab 55/55, lifequest 168/168 (frozen, untouched).

Hardening pinned by tests: engine has zero timers / zero DOM / exactly one
`fetch(` (the provider transport); whitespace-only titles, memories, proposals
and milestones are refused; config imports accept text values only; an
unconfigured agent honestly declares itself unconfigured and invents nothing;
corrupt storage is quarantined, never silently lost; persist failures are
always surfaced; MAX data never appears in tracker backups or sync.
