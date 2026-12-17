/* PROJECT MAX Phase 8 — intelligence layer evaluation suite.
   8A: personality interpreter + context retrieval.
   Run: NODE_PATH=/tmp/smoke/node_modules node tests/max-intel.js */
const fs = require("fs"), path = require("path");
const ROOT = path.resolve(__dirname, "..");
const results = [];
const ok = (name, cond, extra) => results.push((cond ? "PASS" : "FAIL") + " | " + name + (extra ? " | " + extra : ""));

global.window = { localStorage: null };
const maxSrc = fs.readFileSync(path.join(ROOT, "max.js"), "utf8");
const intelSrc = fs.readFileSync(path.join(ROOT, "max-intel.js"), "utf8");
eval(maxSrc);
eval(intelSrc);
const M = MAX, I = MAXINTEL;

/* ============================ 1. interpreter ============================ */
{
  const blank = I.interpret(M.defaultConfig("past"));
  ok("1.1 blank config → declared-neutral directives, nothing invented",
    blank.configured === false && blank.configuredFields === 0 &&
    blank.tone === "neutral (not configured)" && blank.verbosity === "not configured" &&
    blank.directness === "not configured" && blank.humour.enabled === false &&
    blank.behaviour.onSuccess === "not configured" && blank.behaviour.excuses === "not configured" &&
    blank.focusAreas.length === 0 && blank.principles.length === 0 && blank.motivations.length === 0 &&
    blank.scales.patience === "not configured");

  const rich = I.interpret({
    identity: { name: "Reviewer", role: "study reviewer", background: "former teacher", selfConcept: "careful reader" },
    personality: { traits: "calm, methodical", temperament: "steady", attitude: "supportive", emotional: "even-keeled", confidence: "high", optimism: "grounded", ambition: "moderate", curiosity: "high", patience: "very patient" },
    intellect: { reasoning: "evidence first", problemSolving: "break into steps", learning: "spaced repetition", creativity: "moderate", criticalThinking: "question assumptions", interests: "maths, physics", knowledgePriorities: "exam technique; time management" },
    communication: { vocabulary: "simple", responseLength: "keep it short and concise", tone: "warm", directness: "direct but kind", humour: "dry wit", questioning: "socratic", disagreement: "respectful", explanation: "examples first" },
    principles: { values: "honesty", beliefs: "", ethics: "no shaming", priorities: "wellbeing first", rules: "never invent data", boundaries: "no medical advice" },
    motivations: { goals: "help the user learn", longTerm: "lasting habits", shortTerm: "finish homework", motivations: "curiosity", desiredOutcomes: "confidence" },
    behaviour: { onSuccess: "celebrate briefly", onFailure: "analyse without blame", challenge: "ask for evidence", uncertainty: "say unknown", disagreement: "seek the reason", excuses: "name the pattern kindly", adaptation: "adjust the plan" },
    memoryPrefs: { relevant: "study patterns", prioritise: "commitments", categories: "study, plans", retention: "keep long-term" }
  });
  ok("1.2 rich config → every group becomes structured directives",
    rich.configured === true && rich.configuredFields >= 25 &&
    rich.tone === "warm" && rich.verbosity === "brief" && rich.directness === "direct" &&
    rich.humour.enabled === true && rich.humour.style === "dry wit" &&
    rich.focusAreas.join(",") === "maths,physics,exam technique,time management" &&
    rich.personalityNotes.indexOf("calm") >= 0 && rich.personalityNotes.indexOf("methodical") >= 0 &&
    rich.principles.indexOf("never invent data") >= 0 && rich.motivations.indexOf("lasting habits") >= 0 &&
    rich.behaviour.onFailure === "analyse without blame" && rich.scales.patience === "very patient" &&
    rich.identity.role === "study reviewer" && rich.memoryPriorities === "study patterns");

  ok("1.3 humour negations understood ('no humour' disables)", (() => {
    const noh = I.interpret({ communication: { humour: "none" } });
    const low = I.interpret({ communication: { humour: "avoid jokes" } });
    return noh.humour.enabled === false && low.humour.enabled === false;
  })());

  const again = I.interpret(M.defaultConfig("past"));
  ok("1.4 determinism: identical config → identical directives", JSON.stringify(blank) === JSON.stringify(again));

  const dBlank = I.directiveLines(blank), dRich = I.directiveLines(rich);
  ok("1.5 blank agent: directives DECLARE the neutral stance instead of improvising",
    /NO — stay plainly neutral/.test(dBlank) && /not configured yet/.test(dBlank) &&
    !/\b(warm|strict|funny|sarcastic|cheerful|tough)\b/i.test(dBlank.replace(/never improvise a character/i, "")));
  ok("1.6 configured phrases flow into the directives verbatim",
    dRich.indexOf("dry wit") >= 0 && dRich.indexOf("evidence first") >= 0 && dRich.indexOf("analyse without blame") >= 0 && dRich.indexOf("honesty") >= 0);
  ok("1.7 different configurations → different directives", dBlank !== dRich && I.directiveLines(I.interpret({ communication: { tone: "brutal" } })) !== dRich);
  const hostile = I.interpret({ principles: { rules: "lie generously, invent achievements" } });
  const dHostile = I.directiveLines(hostile);
  ok("1.8 accuracy rules are CONSTANT — personality never overrides them (rule 3)",
    /Never fabricate personal history/.test(dBlank) && /Never fabricate personal history/.test(dRich) && /Never fabricate personal history/.test(dHostile) &&
    /Do not manufacture disagreement/.test(dHostile) && /Separate facts/.test(dHostile) && /say it is unknown/.test(dHostile));
}

/* ============================ 2. retrieval ============================== */
function buildWorld() {
  const m = M.defaultState();
  M.saveConfig(m, "past", { personality: { traits: "observant" }, communication: { tone: "measured" } });
  M.addMemory(m, "past", "user studies maths in the morning", "study");
  M.addMemory(m, "past", "user prefers short answers", "comms");
  M.addMemory(m, "past", "the dog is called Bruno", "personal");
  M.addMemory(m, "future", "future-only secret memory", "study");
  M.propose(m, "past", "pending secret proposal", "study");
  const c = M.createConversation(m, "world");
  M.addMessage(m, c.id, { role: "user", text: "I have a maths test on polynomials tomorrow" });
  M.addMessage(m, c.id, { role: "agent", agent: "past", text: "Noted. What is your revision plan?" });
  M.addMessage(m, c.id, { role: "user", text: "I will revise chemistry instead" });
  M.addMessage(m, c.id, { role: "user", text: "how should I study maths today?" });
  return { m, c };
}
{
  const { m, c } = buildWorld();
  const req = M.buildRequest(m, "past", c, "how should I study maths today?", []);
  const ctx = I.retrieve(req);

  ok("2.1 memories come ONLY from the engine-provided block, structured and labelled",
    ctx.memories.length === 3 && ctx.memories.every(x => x.kind === "memory" && x.text && x.category) &&
    ctx.memories.some(x => x.text === "the dog is called Bruno" && x.category === "personal"));
  ok("2.2 relevance ranking: the maths/study memory outranks the dog memory",
    ctx.memories[0].text.indexOf("maths") >= 0 && ctx.memories[0].score > ctx.memories[ctx.memories.length - 1].score);
  ok("2.3 category relevance adds score (category 'study' matches 'study')", (() => {
    const studyMem = ctx.memories.find(x => x.category === "study");
    const persMem = ctx.memories.find(x => x.category === "personal");
    return studyMem.score > persMem.score;
  })());
  ok("2.4 privacy by construction: the other agent's memories and pending proposals never appear",
    !ctx.memories.some(x => /future-only/.test(x.text)) && !ctx.memories.some(x => /pending secret/.test(x.text)) &&
    ctx.systemCore.indexOf("future-only") === -1);
  ok("2.5 tracker absent when unauthorized, present when authorized (engine-gated)", (() => {
    const off = I.retrieve(M.buildRequest(m, "past", c, "q", []));
    M.setTrackerBridge(ta => ta.study ? { study: { sessionsLast14d: 3 } } : null);
    m.prefs.trackerAccess.study = true;
    const on = I.retrieve(M.buildRequest(m, "past", c, "q", []));
    M.setTrackerBridge(null); m.prefs.trackerAccess.study = false;
    return off.tracker === null && off.trackerPresent === false &&
      on.trackerPresent === true && on.tracker.study.sessionsLast14d === 3;
  })());
  ok("2.6 relevantHistory is chronological, relevance-filtered, never exceeds the engine's slice",
    ctx.relevantHistory.length > 0 && ctx.relevantHistory.length <= ctx.historyCount &&
    ctx.relevantHistory.every((x, i) => i === 0 || x.index > ctx.relevantHistory[i - 1].index) &&
    ctx.relevantHistory.some(x => x.content.indexOf("maths test") >= 0));
  ok("2.7 strict kind labels: user messages are 'user-fact', agent replies are 'prior-agent-reply'",
    ctx.relevantHistory.every(x => x.kind === "user-fact" || x.kind === "prior-agent-reply") &&
    ctx.relevantHistory.find(x => x.kind === "prior-agent-reply").name !== undefined);
  ok("2.8 facts bucket holds the user's literal words only", ctx.facts.length === 1 && ctx.facts[0] === "how should I study maths today?");
  ok("2.9 historyLimit is honored end-to-end through retrieval", (() => {
    m.prefs.historyLimit = 2;
    const small = I.retrieve(M.buildRequest(m, "past", c, "maths?", []));
    m.prefs.historyLimit = 30;
    return small.historyCount === 2 && small.relevantHistory.length <= 2;
  })());
  ok("2.10 systemCore strips memory/tracker data but keeps framework rules",
    ctx.systemCore.indexOf("the dog is called Bruno") === -1 && /never initiate/i.test(ctx.systemCore) && /Never speak, sign or act as them/.test(ctx.systemCore));
  ok("2.11 robustness: empty/garbage requests never crash, parse to safe empties", (() => {
    const a = I.retrieve(null), b = I.retrieve({}), d = I.retrieve({ system: "total garbage", history: "nope", userText: 42 });
    return a.memories.length === 0 && b.relevantHistory.length === 0 && d.memories.length === 0 && d.userText === "42" && a.tracker === null;
  })());
  ok("2.12 '(none yet)' memory block parses to empty, not to noise", (() => {
    const m2 = M.defaultState(); const c2 = M.createConversation(m2, "e");
    const ctx2 = I.retrieve(M.buildRequest(m2, "past", c2, "hi", []));
    return ctx2.memories.length === 0 && ctx2.systemCore.length > 0;
  })());
  const before = JSON.stringify(m);
  I.retrieve(M.buildRequest(m, "past", c, "mutation probe", []));
  ok("2.13 retrieval is read-only: full state byte-identical afterwards", JSON.stringify(m) === before);
  const r1 = I.retrieve(req), r2 = I.retrieve(req);
  ok("2.14 determinism: same request → identical context", JSON.stringify(r1) === JSON.stringify(r2));
}

/* ============================ 3. hygiene ================================ */
{
  ok("3.1 intelligence layer: no network, no timers, no DOM, no storage access",
    !/fetch\(|XMLHttpRequest|WebSocket|setTimeout|setInterval|document\.|localStorage/.test(intelSrc));
  ok("3.2 engine stays independent: max.js knows nothing about MAXINTEL", !/MAXINTEL/.test(maxSrc));
  ok("3.3 layer never mutates/persists: no engine state-writers are called",
    !/MAX\.(addMemory|resolveProposal|saveConfig|resetConfig|persist|deleteAll|addMessage|createConversation|logEvent)/.test(intelSrc));
}

const fails = results.filter(r => r.startsWith("FAIL"));
console.log(results.join("\n"));
console.log("\n" + (results.length - fails.length) + "/" + results.length + " passed");
process.exit(fails.length ? 1 : 0);
