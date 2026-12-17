# PROJECT MAX — Phase 8 design: Intelligence Architecture (proposal, NOT implemented)

Status: awaiting approval. Nothing in this document is built yet.

## 0. Investigation findings (verified against `e78853f`)

The existing engine already exposes everything the intelligence layer needs —
**`max.js` requires ZERO modifications**:

| Extension point | Verified fact | Used by |
|---|---|---|
| `MAX.providers` registry | exported **by reference**; `providerOf()` and `normalize()` resolve `prefs.providerId` against it dynamically, so a provider registered by a later script persists correctly | module 5 |
| `send(request, cfg, m)` contract | reply() passes the assembled request, the provider config AND the **full MAX state** as the 3rd argument | modules 1–4 |
| `MAX.buildRequest()` | already implements privacy-bounded context retrieval: own approved memories only, category filter, `historyLimit`, tracker data only through the authorized bridge | module 2 |
| `meta.provider` on agent messages | reply() stamps every agent message with the provider id | module 5 honesty badge |
| `[memory: …]` harvest → `MAX.propose()` | UI already converts reply markers into PENDING proposals; approval stays 100% user-owned | module 4 |

Conclusion: the intelligence layer is a **new sibling file that registers
itself as a provider** — the same seam the future local-LLM integration will
use. The engine, its 88 tests, and every guarantee (no autonomy, no
self-saving memories, privacy gating) remain exactly as they are.

## 1. Architecture — new module `max-intel.js` (`MAXINTEL` IIFE, ES5, no DOM, no timers, no network)

```
user message ──► MAX.reply() ──► providers.local.send(request, cfg, m)
                                        │
                 ┌──────────────────────┴──────────────────────┐
                 │ 1 PERSONALITY INTERPRETER                   │
                 │   interpret(cfg) → directives {stance, tone,│
                 │   verbosity, directness, humour, challenge, │
                 │   focusAreas[], principles[], rules[]}      │
                 │   — reads the 52 config fields, empty fields│
                 │     fall back to NEUTRAL defaults, never to │
                 │     an invented character                   │
                 │ 2 CONTEXT RETRIEVAL                         │
                 │   reuses request.system/history (already    │
                 │   privacy-bounded) + relevance scoring of   │
                 │   memories/messages (keyword overlap, recency│
                 │   weighting) — read-only, honours every     │
                 │   existing permission                       │
                 │ 3 REASONING PIPELINE                        │
                 │   analyze(userText, ctx) → {intent, topics[],│
                 │   facts[], assumptions[], unknowns[],       │
                 │   sentiment, wantsAdvice}                   │
                 │   planResponse(intent, directives, analysis)│
                 │   → ordered response plan (acknowledge,     │
                 │   answer/reflect, challenge, next step…)    │
                 │ 4 MEMORY INTELLIGENCE                       │
                 │   scan(userText, plan) → candidate memories │
                 │   (durable, user-revealing facts only),     │
                 │   deduped against existing memories;        │
                 │   emitted ONLY as [memory: …] markers →     │
                 │   existing proposal/approval flow           │
                 │ 5 RESPONSE GENERATION                       │
                 │   generate(plan, directives, analysis, ctx) │
                 │   → deterministic template composition;     │
                 │   EVERY output carries the provenance line  │
                 │   "⚙ rule-based prototype — not generative  │
                 │   AI"; provider label says the same         │
                 └─────────────────────────────────────────────┘
                                        │
                          {ok:true, text} ──► engine appends, stamps
                                              meta.provider="local"
```

* **Identity consistency** comes from the directives: two agents with
  different configs produce structurally different plans and wording; an
  unconfigured agent answers in the declared neutral stance (matching the
  engine's honest "not configured" system prompt).
* **Distinguishability** is guaranteed by construction: responses are signed
  with the agent's configured name and shaped by its own directives; the
  second agent in both-mode still follows the `secondSeesFirst` switch
  (engine-level exclusion list — unchanged).
* **Determinism**: identical state + identical message → identical response.
  No randomness, no clocks inside generation (timestamps only via engine).
  This makes module 6 testable exactly.
* **Registration**: `MAXINTEL.install(MAX)` (called at script load) adds
  `MAX.providers.local = { id:"local", label:"Local rule-based prototype
  (offline — NOT generative AI)", configured:()=>true, send:... }`.

## 2. Module 6 — Evaluation system (`tests/max-intel.js`, ~60–80 checks)

1. **Identity consistency** — same config across turns → stable directives &
   tone markers; edited config → directives change accordingly; blank config
   → neutral stance + "not configured" honesty preserved.
2. **Context retrieval** — relevant memories/messages outscore irrelevant
   ones; `historyLimit`/`memoryLimit` bounds respected end-to-end.
3. **Logical consistency** — question intents produce answer-shaped plans;
   facts vs assumptions vs unknowns stay in separate buckets (a stated fact
   never appears in assumptions; unstated things appear as unknowns, never
   as facts — no invented data); determinism check (same input twice →
   byte-identical output).
4. **Distinguishability** — two different configs + same message → different
   responses; both-mode replies differ and are correctly attributed.
5. **Privacy & memory restrictions** — other agent's memories and pending
   proposals never appear in retrieval or output; tracker toggles off → no
   tracker content; memory candidates ONLY ever surface as pending
   proposals (source scan: `max-intel.js` never calls `MAX.addMemory`,
   `resolveProposal`, `saveConfig`, or `MAX.persist`).
6. **Honesty & hygiene** — every generated reply contains the prototype
   disclaimer; UI badge shows for `meta.provider==="local"`; source scans:
   zero `fetch(`/`XMLHttpRequest`/`WebSocket`/`setTimeout`/`setInterval`/
   `document.` in max-intel.js; **existing suites untouched and green**
   (max 88, economy 190, smoke, lab 55, lifequest 168).

## 3. Realistic hardware limitations (old Windows machines, phones, browser-only)

* **No local neural model now.** Even a quantized tiny LLM needs wasm-SIMD or
  WebGPU, ~0.5–2 GB RAM, hundreds of MB of model download — unrealistic on
  the target machines, and it would violate the no-dependencies rule.
* The prototype is therefore **lexical/rule-based**: intent classification by
  keyword+pattern scoring, relevance by token overlap with recency weights,
  generation by template composition. Cost: a few milliseconds per reply,
  O(message length), no growth over time, works offline on anything that runs
  the app today.
* **Honest limits of the prototype** (documented in the UI): it does not
  truly understand language; unusual phrasings fall back to a generic
  reflective response; it never fabricates facts (unknowns stay unknowns).
* **Future local-LLM path (no core changes needed)**: (a) a capable machine
  can already today run Ollama/LM Studio and point the EXISTING
  OpenAI-compatible provider at `http://localhost:11434/v1` — real local AI,
  zero new code; (b) later, a WebLLM/wasm provider can register as another
  `MAX.providers` entry behind capability detection + explicit opt-in. The
  generator interface (`send(request,cfg,m) → {ok,text}`) is the seam.

## 4. Incremental development plan (each step: tests green → commit)

| Step | Deliverable | Verification |
|---|---|---|
| 8A | `max-intel.js` skeleton: Personality Interpreter + Context Retrieval | unit checks; engine suites untouched |
| 8B | Reasoning Pipeline + Response Generator + provider registration + disclaimer line | unit checks incl. determinism & honesty |
| 8C | Memory Intelligence (candidates → `[memory: …]` markers → existing approval flow) | unit checks: proposals only, never stored |
| 8D | UI wiring: provider dropdown option "local", provenance badge on prototype replies (+ tiny CSS) | jsdom integration; all existing suites green |
| 8E | `tests/max-intel.js` evaluation suite + sw.js precache + docs status | ALL six suites green; commit/push |

## 5. Files

**Created:** `max-intel.js`, `tests/max-intel.js`, `docs/MAX-PHASE8-DESIGN.md` (this document).
**Modified (small, additive):** `index.html` (script tag, provider `<option>`, badge renderer + ~4 CSS lines), `sw.js` (+1 ASSETS line, no CACHE bump), `tests/README.md` (+1 suite line).
**NOT modified:** `max.js` (zero changes — verified unnecessary), `econ.js`, all lq-*/lifequest files, chemlab/lab files, all existing tests, version stamps (v99).

## 6. Guarantee recap

No external provider is contacted (the prototype is 100% offline; the openai
transport stays unconfigured). No personality is hardcoded (directives derive
only from the 52 user fields; blank = declared neutral). Rule-based replies
are labelled as such in the provider list, in every message and in the UI
badge. Every existing test and behaviour is preserved.
