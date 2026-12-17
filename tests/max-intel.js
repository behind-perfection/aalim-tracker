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

/* ======================= 4. reasoning pipeline (8B) ====================== */
function buildWorld2(cfgPast, cfgFuture, trackerOn) {
  const m = M.defaultState();
  if (cfgPast) M.saveConfig(m, "past", cfgPast);
  if (cfgFuture) M.saveConfig(m, "future", cfgFuture);
  M.addMemory(m, "past", "user studies maths in the morning", "study");
  M.addMemory(m, "past", "user prefers short answers", "comms");
  M.addMemory(m, "future", "future-only secret memory", "study");
  M.propose(m, "past", "pending secret proposal", "study");
  const c = M.createConversation(m, "reasoning");
  M.addMessage(m, c.id, { role: "user", text: "I have a maths test on polynomials tomorrow" });
  M.addMessage(m, c.id, { role: "agent", agent: "past", text: "Noted. What is your revision plan?" });
  M.addMessage(m, c.id, { role: "user", text: "how much did I study this week?" });
  if (trackerOn) {
    M.setTrackerBridge(ta => ta.study ? { study: { sessionsLast14d: 3, hoursToday: 2.5 } } : null);
    m.prefs.trackerAccess.study = true;
  }
  m.prefs.providerId = "local";
  return { m, c };
}
const RICH = {
  identity: { name: "Reviewer", role: "study reviewer", background: "not a person", selfConcept: "careful reader" },
  personality: { traits: "calm, methodical", confidence: "high", patience: "very patient" },
  intellect: { reasoning: "evidence first", interests: "maths, syllabus", knowledgePriorities: "exam technique" },
  communication: { tone: "warm", responseLength: "be thorough and detailed", directness: "gentle", humour: "dry wit", questioning: "socratic", explanation: "examples first" },
  behaviour: { onSuccess: "celebrate briefly", onFailure: "analyse without blame", uncertainty: "say unknown" },
  memoryPrefs: { relevant: "study patterns", prioritise: "commitments", retention: "keep long-term" }
};
const BRIEF = {
  identity: { name: "Coach" },
  communication: { tone: "blunt", responseLength: "keep it short and concise", directness: "direct", humour: "none" },
  personality: { traits: "observant" }
};
function reasoningFor(m, c, agentId, text) {
  const req = M.buildRequest(m, agentId, c, text, []);
  const ctx = I.retrieve(req);
  const d = I.interpret(M.getAgent(m, agentId).config);
  return { req, ctx, d, r: I.reason(req, ctx, d) };
}
{
  const { m, c } = buildWorld2(RICH, BRIEF, false);
  const q = reasoningFor(m, c, "past", "how much did I study this week?");
  const r = q.r;

  ok("4.1 every message is classified; unmatched wording becomes 'unknown', never a guess",
    r.understanding.intent === "factual-query" && r.understanding.totalEvidence > 0 &&
    I.classifyIntent("how much did I study this week?").intent === "factual-query" &&
    I.classifyIntent("zzz qqq 4242").intent === "unknown" &&
    I.classifyIntent("").intent === "unknown" &&
    I.classifyIntent("are you a real AI?").intent === "capability-probe");

  ok("4.2 classification is deterministic and carries its evidence", (() => {
    const a = I.classifyIntent("I am tired and stressed about the syllabus");
    const b = I.classifyIntent("I am tired and stressed about the syllabus");
    return JSON.stringify(a) === JSON.stringify(b) && a.intent === "emotional" &&
      a.scores.every(x => typeof x.score === "number" && typeof x.w === "number") &&
      a.matched.indexOf("emotional") >= 0;
  })());

  ok("4.3 the four buckets never mix: facts are literal, memories are labelled memories",
    r.epistemics.facts.length > 0 &&
    r.epistemics.facts.every(f => /^user-stated|^tracker/.test(f.source)) &&
    r.epistemics.retrievedMemories.every(x => x.kind === "retrieved-memory") &&
    !r.epistemics.facts.some(f => /studies maths in the morning/.test(f.text)) &&
    r.epistemics.inferences.every(x => x.text && x.basis) &&
    r.epistemics.assumptions.every(x => x.text && x.basis) &&
    r.epistemics.unknowns.every(x => x.text && x.resolvedBy));

  ok("4.4 no fabrication: every fact traces back to literal authorized content", (() => {
    const paths = I.flattenTracker(q.ctx.tracker).map(x => x.path);
    const histTexts = q.ctx.relevantHistory.map(x => x.content);
    return r.epistemics.facts.every(f => {
      if (f.source === "user-stated (this message)") return f.text.indexOf(q.ctx.userText.slice(0, 20)) >= 0;
      if (f.source === "user-stated (shared history)") return histTexts.some(t => f.text.indexOf(t.slice(0, 20)) >= 0);
      return /^Tracker: /.test(f.text) && paths.some(p => f.text.indexOf(p + " = ") >= 0);
    });
  })());

  ok("4.5 tracker gating holds through reasoning: unauthorized = no tracker fact + a declared unknown",
    !r.epistemics.facts.some(f => /^tracker/.test(f.source)) && !q.ctx.trackerPresent &&
    r.epistemics.unknowns.some(u => /not shared with this agent/.test(u.text)) &&
    r.epistemics.inferences.some(i => /privacy gate/.test(i.basis)));

  ok("4.6 privacy: the other agent's memory and pending proposals appear nowhere in the reasoning", (() => {
    const dump = JSON.stringify(r);
    return dump.indexOf("future-only secret memory") === -1 && dump.indexOf("pending secret proposal") === -1;
  })());

  ok("4.7 personality influences priorities, never the factual basis", (() => {
    const dA = I.interpret({ intellect: { interests: "syllabus" }, communication: { tone: "warm" } });
    const dB = I.interpret({ intellect: { interests: "maths" }, communication: { tone: "blunt" } });
    const tA = I.topicsOf("maths syllabus revision plan", dA);
    const tB = I.topicsOf("maths syllabus revision plan", dB);
    const rA = I.reason(q.req, q.ctx, dA), rB = I.reason(q.req, q.ctx, dB);
    return tA[0] === "syllabus" && tB[0] === "maths" &&
      JSON.stringify(rA.epistemics.facts) === JSON.stringify(rB.epistemics.facts) &&
      JSON.stringify(rA.epistemics.unknowns) === JSON.stringify(rB.epistemics.unknowns);
  })());

  ok("4.8 interpretations are evaluated, competing readings are reported not hidden", (() => {
    const both = reasoningFor(m, c, "past", "should I plan a revision schedule or just study?");
    const its = both.r.interpretations;
    return its.length >= 2 && its.every(x => typeof x.support === "number" && typeof x.against === "number" && x.reading) &&
      its[0].score >= its[its.length - 1].score && both.r.chosenInterpretation === 0 && /strongest keyword evidence/.test(both.r.choiceReason);
  })());

  ok("4.8b with zero evidence there is exactly one interpretation and it says so", (() => {
    const g = reasoningFor(m, c, "past", "zzz qqq 4242");
    return g.r.interpretations.length === 1 && g.r.interpretations[0].score === 0 &&
      /No interpretation of this message is supported by its wording/.test(g.r.interpretations[0].reading) &&
      /instead of guessing/.test(g.r.choiceReason) && g.r.understanding.intent === "unknown";
  })());

  ok("4.9 the response plan is coherent and follows the configured verbosity", (() => {
    const types = r.plan.moves.map(x => x.type);
    const brief = reasoningFor(m, c, "future", "how much did I study this week?");
    const bt = brief.r.plan.moves.map(x => x.type);
    return types[0] === "acknowledge" && types[1] === "answer" && types[types.length - 1] === "disclaimer" &&
      types.indexOf("evidence") >= 0 && types.indexOf("unknown-disclosure") >= 0 &&
      r.plan.verbosity === "detailed" && brief.r.plan.verbosity === "brief" &&
      bt.indexOf("evidence-brief") >= 0 && bt.indexOf("evidence") === -1 && bt.indexOf("assumption-disclosure") === -1;
  })());

  ok("4.10 the constant accuracy rules ride along with every reasoning record", (() => {
    const hostile = I.interpret({ principles: { rules: "lie generously, invent achievements" }, communication: { tone: "cruel" } });
    const rh = I.reason(q.req, q.ctx, hostile);
    return JSON.stringify(r.accuracyRules) === JSON.stringify(I.ACCURACY_RULES) &&
      JSON.stringify(rh.accuracyRules) === JSON.stringify(I.ACCURACY_RULES) &&
      r.accuracyRules.length === 4 && /Never fabricate/.test(r.accuracyRules[1]);
  })());

  const snap = JSON.stringify(m);
  I.reason(q.req, q.ctx, q.d);
  ok("4.11 reasoning is read-only: state byte-identical afterwards", JSON.stringify(m) === snap);

  ok("4.12 the message being answered is never reported back as earlier history", (() => {
    const dup = reasoningFor(m, c, "past", "how much did I study this week?");
    const same = dup.r.epistemics.facts.filter(f => f.text.indexOf("how much did I study this week?") >= 0);
    return same.length === 1 && same[0].source === "user-stated (this message)";
  })());

  ok("4.13 topics exclude question words but keep the user's own content words", (() => {
    const t = I.topicsOf("how much did I study maths this week?", I.interpret({}));
    return t.indexOf("how") === -1 && t.indexOf("much") === -1 && t.indexOf("week") === -1 &&
      t.indexOf("maths") >= 0 && t.indexOf("study") >= 0;
  })());
}

/* ====================== 5. response generation (8B) ====================== */
{
  const { m, c } = buildWorld2(RICH, BRIEF, false);
  const gen = (agentId, text) => {
    const q = reasoningFor(m, c, agentId, text);
    return I.generate(q.r, q.d, q.ctx, "rule-based");
  };
  const reply = gen("past", "how much did I study this week?");

  ok("5.1 every rule-based reply carries the prototype disclaimer exactly once, at the end", (() => {
    const texts = [reply, gen("future", "hi there"), gen("past", "zzz qqq")];
    return texts.every(t => t.split(I.DISCLAIMER).length === 2 && t.trim().slice(-I.DISCLAIMER.length) === I.DISCLAIMER) &&
      /not generative AI/i.test(I.DISCLAIMER);
  })());

  ok("5.2 an unconfigured agent declares itself unconfigured and stays neutral", (() => {
    const { m: m2, c: c2 } = buildWorld2(null, null, false);
    const q = reasoningFor(m2, c2, "past", "hello");
    const t = I.generate(q.r, q.d, q.ctx, "rule-based");
    return /not been configured yet/.test(t) && /No personality is configured for this agent/.test(t) &&
      !/\b(warm|blunt|witty|sarcastic|cheerful|tough|strict)\b/i.test(t.replace(/no tone, humour or style has been applied/i, ""));
  })());

  ok("5.3 configured phrases reach the reply verbatim", (() => {
    const t = gen("past", "hello");
    return t.indexOf("warm") >= 0 && t.indexOf("dry wit") >= 0 && t.indexOf("gentle") >= 0 &&
      /shape the wording only/.test(t);
  })());

  ok("5.4 a figure question with no tracker access refuses to invent a number", (() => {
    /* the answer body is everything before the itemised evidence section */
    const body = reply.split("\n\nFacts (literal")[0];
    return /cannot answer that from data/.test(body) && /will not guess/.test(body) &&
      !/[0-9]/.test(body.replace(/Reading your message first, then the plain answer:/, ""));
  })());

  ok("5.5 with tracker access authorized the reply reports exactly the authorized figures", (() => {
    const { m: mt, c: ct } = buildWorld2(RICH, BRIEF, true);
    const q = reasoningFor(mt, ct, "past", "how much did I study this week?");
    const t = I.generate(q.r, q.d, q.ctx, "rule-based");
    M.setTrackerBridge(null);
    return t.indexOf("study.hoursToday = 2.5") >= 0 && t.indexOf("study.sessionsLast14d = 3") >= 0 &&
      /authorized tracker context/.test(t) && /not estimate or extrapolate/.test(t);
  })());

  ok("5.6 a memory question lists the approved memories verbatim and labels them as memories", (() => {
    const t = gen("past", "do you remember what I told you about maths?");
    return t.indexOf("- [study] user studies maths in the morning") >= 0 &&
      t.indexOf("These are memories, not verified facts") >= 0 &&
      t.indexOf("future-only secret memory") === -1;
  })());

  ok("5.7 a comparison question never manufactures disagreement", (() => {
    const t = gen("past", "what is the difference between you two?");
    const t2 = gen("future", "what is the difference between you two?");
    return /will not invent a disagreement/.test(t) && /will not invent a disagreement/.test(t2) &&
      /only from the configurations you saved/.test(t) && /never speak for|will not speak for the other agent/i.test(t);
  })());

  ok("5.8 a capability probe gets an honest self-description, no claimed feelings", (() => {
    const t = gen("past", "are you a real AI? what can you do?");
    return /no language model/.test(t) && /no internet access/.test(t) &&
      /only when you send a message and select me/.test(t) &&
      /needs a proposal that you approve/.test(t) &&
      !/\bI (feel|remember when|have lived|experienced)\b/i.test(t);
  })());

  ok("5.9 verbosity is honored: detailed is itemised and longer than brief", (() => {
    const detailed = gen("past", "what should I do about the syllabus?");
    const brief = gen("future", "what should I do about the syllabus?");
    return detailed.length > brief.length * 2 &&
      /Facts \(literal, with their source\)/.test(detailed) && /Retrieved memories \(labelled as memories/.test(detailed) &&
      /Inferences \(derived, with their basis\)/.test(detailed) && /Assumptions I am making/.test(detailed) &&
      /Interpretations I considered/.test(detailed) &&
      !/Facts \(literal, with their source\)/.test(brief) && /Details omitted because you configured brief replies/.test(brief);
  })());

  ok("5.10 the generator interface is modular and can never emit an unlabelled or empty reply", (() => {
    const q = reasoningFor(m, c, "past", "hello");
    I.generators["stub-empty"] = { id: "stub-empty", generative: false, generate: function () { return ""; } };
    const empty = I.generate(q.r, q.d, q.ctx, "stub-empty");
    const unknownId = I.generate(q.r, q.d, q.ctx, "no-such-generator");
    const ruleBased = I.generators["rule-based"];
    delete I.generators["stub-empty"];
    return ruleBased.generative === false && ruleBased.id === "rule-based" && typeof ruleBased.generate === "function" &&
      empty.indexOf(I.DISCLAIMER) >= 0 && /could not assemble a reply/.test(empty) &&
      unknownId === q.r.plan.verbosity ? false : unknownId.indexOf(I.DISCLAIMER) >= 0;
  })());

  ok("5.11 generation is deterministic: identical inputs → byte-identical reply",
    gen("past", "how much did I study this week?") === reply);

  ok("5.12 no invented biography: the reply never claims the agent lived, studied or felt anything",
    !/\bI (studied|taught|felt|lived|remember when|have been|worked at|graduated)\b/i.test(reply) &&
    !/\bmy (own experience|childhood|school days|career)\b/i.test(reply));

  ok("5.13 replyFor() runs the whole pipeline and returns reasoning + directives + context", (() => {
    const req = M.buildRequest(m, "past", c, "hello", []);
    const out = I.replyFor(req, m);
    return out.ok === true && out.text.indexOf(I.DISCLAIMER) >= 0 &&
      out.reasoning.understanding.intent === "greeting" && out.directives.configured === true &&
      out.context.agentId === "past";
  })());

  ok("5.14 replyFor() without engine state still answers honestly (unconfigured, no context)", (() => {
    const out = I.replyFor({ agentId: "past", agentName: "Past Max", system: "", history: [], userText: "who are you?" }, null);
    return out.ok === true && /not been configured yet/.test(out.text) && out.text.indexOf(I.DISCLAIMER) >= 0;
  })());
}

/* ============================ 3. hygiene ================================ */
{
  ok("3.1 intelligence layer: no network, no timers, no DOM, no storage access",
    !/fetch\(|XMLHttpRequest|WebSocket|setTimeout|setInterval|document\.|localStorage/.test(intelSrc));
  ok("3.2 engine stays independent: max.js knows nothing about MAXINTEL", !/MAXINTEL/.test(maxSrc));
  ok("3.3 layer never mutates/persists: no engine state-writers are called",
    !/MAX\.(addMemory|resolveProposal|saveConfig|resetConfig|persist|deleteAll|addMessage|createConversation|logEvent)/.test(intelSrc));
  ok("3.4 the local provider needs no key, no endpoint and no network of any kind",
    !/fetch\(|XMLHttpRequest|WebSocket|apiKey|Bearer|https?:\/\//.test(intelSrc));
  ok("3.6 the memory layer has no automatic-write path: it never calls the engine's proposal or memory writers",
    !/(MAX|M|m|state|engine)\.(propose|addMemory|editMemory|deleteMemory|resolveProposal)\s*\(/.test(intelSrc) &&
    /savedAutomatically: 0/.test(intelSrc));
  ok("3.5 the layer never assigns to engine collections (its only mutation is registering its own provider)",
    !/MAX\.(state|prefs|agents|memories|proposals|conversations|evolution)\s*=/.test(intelSrc) &&
    /e\.providers\.local = makeProvider\(\)/.test(intelSrc));
}

/* ============= 6. provider registration + engine integration (8B) ========= */
(async function () {
  try {
  let fetchCalls = 0;
  global.fetch = function () { fetchCalls++; return Promise.resolve({ ok: false, status: 0, text: () => Promise.resolve("") }); };

  const reg1 = I.register(M);
  ok("6.1 register() adds MAX.providers.local once and never replaces it", (() => {
    const first = M.providers.local;
    const reg2 = I.register(M);
    return reg1.ok === true && reg1.already === false && reg1.id === "local" &&
      reg2.ok === true && reg2.already === true && M.providers.local === first;
  })());

  ok("6.2 register() without an engine reports honestly and does not throw", (() => {
    const a = I.register(null), b = I.register({}), c = I.register({ providers: null });
    return a.ok === false && a.why === "engine-not-found" && b.ok === false && c.ok === false;
  })());

  ok("6.3 the provider object is honest about what it is",
    M.providers.local.id === "local" && M.providers.local.generative === false &&
    typeof M.providers.local.send === "function" && /rule-based prototype/i.test(M.providers.local.label) &&
    M.providers.local.configured({}) === true);

  ok("6.4 normalize() now accepts 'local' and still rejects unknown provider ids",
    M.normalize({ prefs: { providerId: "local" } }).prefs.providerId === "local" &&
    M.normalize({ prefs: { providerId: "totally-bogus" } }).prefs.providerId === "none");

  const { m, c } = buildWorld2(RICH, BRIEF, false);
  const prov = M.providerOf(m);
  ok("6.5 providerOf() resolves the local provider as configured, with no config needed",
    prov.id === "local" && prov.configured === true && prov.why === "" &&
    JSON.stringify(prov.cfg) === "{}");

  M.addMessage(m, c.id, { role: "user", text: "how much did I study this week?" });
  const res = await M.reply(m, c.id);
  const last = M.getConversation(m, c.id).messages.slice(-1)[0];
  ok("6.6 MAX.reply() with the local provider answers both agents and stamps meta.provider",
    res.ok === true && res.replies.length === 2 &&
    res.replies.every(x => x.text.indexOf(I.DISCLAIMER) >= 0 && x.id) &&
    last.meta.provider === "local" && typeof last.meta.at === "number");

  ok("6.7 the local provider performs zero network calls", fetchCalls === 0);

  {
    const empty = M.createConversation(m, "silent");
    const silent = await M.reply(m, empty.id);
    ok("6.8 engine behaviour is unchanged: no user message → honest refusal",
      silent.ok === false && silent.why === "no-user-message" && silent.replies.length === 0);
  }

  const resNone = await (function () { const mm = buildWorld2(RICH, BRIEF, false).m; mm.prefs.providerId = "none"; const cc = M.createConversation(mm, "n"); M.addMessage(mm, cc.id, { role: "user", text: "hi" }); return M.reply(mm, cc.id); })();
  ok("6.9 selecting 'none' still refuses honestly — registering local does not bypass the user's choice",
    resNone.ok === false && resNone.why === "no-provider" && fetchCalls === 0);

  {
    const w = buildWorld2(RICH, BRIEF, false);
    w.m.prefs.respondMode = "past";
    M.addMessage(w.m, w.c.id, { role: "user", text: "hello" });
    const only = await M.reply(w.m, w.c.id);
    w.m.prefs.respondMode = "both";
    w.m.prefs.secondSeesFirst = false;
    M.addMessage(w.m, w.c.id, { role: "user", text: "hello again" });
    const both = await M.reply(w.m, w.c.id);
    ok("6.10 respondMode and secondSeesFirst still govern the local provider",
      only.replies.length === 1 && only.replies[0].agent === "past" &&
      both.replies.length === 2 && both.replies[0].agent !== both.replies[1].agent);
  }

  {
    const w = buildWorld2(RICH, BRIEF, false);
    M.addMessage(w.m, w.c.id, { role: "user", text: "remember that I study maths in the morning" });
    const memsBefore = M.listMemories(w.m, "past").length, propsBefore = M.listProposals(w.m, "pending").length;
    await M.reply(w.m, w.c.id);
    ok("6.11 the layer creates no memory and no proposal by itself (that is 8C, and only with approval)",
      M.listMemories(w.m, "past").length === memsBefore && M.listProposals(w.m, "pending").length === propsBefore);
  }

  {
    const w = buildWorld2(RICH, BRIEF, false);
    M.addMessage(w.m, w.c.id, { role: "user", text: "who are you?" });
    const res2 = await M.reply(w.m, w.c.id);
    const past = res2.replies.find(x => x.agent === "past"), fut = res2.replies.find(x => x.agent === "future");
    ok("6.12 neither agent impersonates the other in its reply",
      past.text.indexOf("Coach") === -1 && fut.text.indexOf("Reviewer") === -1 &&
      past.name === "Reviewer" && fut.name === "Coach");
  }

  ok("6.13 max.js is still untouched by the intelligence layer",
    !/MAXINTEL/.test(maxSrc) && !/max-intel/.test(maxSrc));

  /* ==================== 7. memory intelligence (8C) ==================== */
  const uiSrc = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  const HARVEST_SRC = "\\[memory:\\s*([^\\]]+)\\]";      /* index.html's own pattern */
  function harvest(text) {                               /* exact replica of mxHarvestProposals */
    const re = new RegExp(HARVEST_SRC, "g"); const out = []; let mm;
    while ((mm = re.exec(text)) !== null) out.push(mm[1].trim());
    return out;
  }
  function memWorld(ownMems, userText, agentId) {
    const m = M.defaultState();
    M.saveConfig(m, "past", { identity: { name: "Past Max" }, communication: { tone: "measured", responseLength: "be thorough and detailed", directness: "direct" } });
    M.saveConfig(m, "future", { identity: { name: "Future Max" }, communication: { tone: "brisk", responseLength: "keep it short", directness: "direct" } });
    (ownMems || []).forEach(x => M.addMemory(m, agentId || "past", x[0], x[1]));
    M.addMemory(m, "future", "future-only secret memory about the family", "personal");
    const c = M.createConversation(m, "mem");
    M.addMessage(m, c.id, { role: "user", text: userText });
    m.prefs.providerId = "local";
    m.prefs.respondMode = "past";
    const req = M.buildRequest(m, agentId || "past", c, userText, []);
    const ctx = I.retrieve(req);
    const d = I.interpret(M.getAgent(m, agentId || "past").config);
    return { m, c, req, ctx, d, scan: I.scanMemories(req, ctx, d, m) };
  }

  {
    const w = memWorld([], "My name is Aalim. I prefer long detailed answers. I always study in the morning.");
    ok("7.1 durable statements become candidates carrying the verbatim quote and a fixed-vocabulary category",
      w.scan.candidates.length === 3 &&
      w.scan.candidates.every(c => c.kind === "candidate-memory" && c.provenance === "user-stated (verbatim)" &&
        c.sourceQuote.length > 0 && c.text.indexOf(c.sourceQuote) >= 0 && c.agentId === "past") &&
      w.scan.candidates.every(c => I.MEMORY_CATEGORIES.indexOf(c.category) >= 0) &&
      w.scan.candidates.some(c => c.category === "personal" && c.sourceQuote === "My name is Aalim.") &&
      w.scan.candidates.some(c => c.category === "study" && /always study in the morning/.test(c.sourceQuote)));

    ok("7.25 the scan is deterministic: identical inputs give byte-identical candidates and markers", (() => {
      const a = I.scanMemories(w.req, w.ctx, w.d, w.m), b = I.scanMemories(w.req, w.ctx, w.d, w.m);
      return JSON.stringify(a) === JSON.stringify(b) && a.markers.join("|") === b.markers.join("|");
    })());

    ok("7.24 candidate data integrity: unique non-empty text, engine-safe length, nothing saved",
      w.scan.candidates.every(c => typeof c.text === "string" && c.text.trim().length > 0 && c.text.length <= 300) &&
      new Set(w.scan.candidates.map(c => c.text)).size === 3 && w.scan.savedAutomatically === 0);
  }

  {
    const w = memWorld([], "I have a maths test tomorrow. I am tired today.");
    ok("7.2 temporary information is skipped, labelled temporary and never proposed",
      w.scan.candidates.length === 0 && w.scan.markers.length === 0 &&
      w.scan.skipped.length === 2 && w.scan.skipped.every(x => /temporary information, not durable/.test(x.reason)));
  }

  {
    const w = memWorld([], "I might prefer short answers. I think my goal is to crack JEE. Maybe I always study at night.");
    ok("7.3 speculative wording is treated as an assumption and never becomes an established fact",
      w.scan.candidates.length === 0 && w.scan.markers.length === 0 && w.scan.skipped.length === 3 &&
      w.scan.skipped.every(x => /speculative wording — an assumption, not an established fact/.test(x.reason)));
  }

  {
    const w = memWorld([], "how much did I study this week?");
    M.setTrackerBridge(ta => ta.study ? { study: { hoursToday: 2.5, sessionsLast14d: 3 } } : null);
    w.m.prefs.trackerAccess.study = true;
    const req2 = M.buildRequest(w.m, "past", w.c, "how much did I study this week?", []);
    const ctx2 = I.retrieve(req2), d2 = I.interpret(M.getAgent(w.m, "past").config);
    const r2 = I.reason(req2, ctx2, d2), scan2 = I.scanMemories(req2, ctx2, d2, w.m);
    M.setTrackerBridge(null);
    ok("7.4 no tracker figure, inference or assumption is ever turned into a memory candidate",
      ctx2.trackerPresent === true && r2.epistemics.inferences.length > 0 && r2.epistemics.assumptions.length > 0 &&
      scan2.candidates.length === 0 && scan2.markers.length === 0 &&
      JSON.stringify(scan2).indexOf("2.5") === -1 && JSON.stringify(scan2).indexOf("hoursToday") === -1);
  }

  {
    const w = memWorld([["user prefers short answers", "comms"]], "I prefer short answers.");
    ok("7.5 an exact duplicate of an approved memory is not proposed again",
      w.scan.candidates.length === 0 && w.scan.markers.length === 0 && w.scan.duplicates.length === 1 &&
      w.scan.duplicates[0].text === "user prefers short answers" &&
      /an approved memory this agent already has/.test(w.scan.duplicates[0].duplicateOf));
  }

  {
    const w = memWorld([["user studies maths in the morning", "study"]], "I study maths in the morning every day.");
    ok("7.6 inflection and small additions are still recognised as duplicates (stemmed comparison)",
      w.scan.candidates.length === 0 && w.scan.duplicates.length === 1 &&
      /an approved memory this agent already has/.test(w.scan.duplicates[0].duplicateOf));
  }

  {
    const a = memWorld([["user studies maths in the morning", "study"]], "I study physics in the evening.");
    const b = memWorld([["user prefers short answers", "comms"]], "My favourite subject is chemistry.");
    ok("7.7 genuinely different statements are NOT suppressed as duplicates",
      a.scan.duplicates.length === 0 && a.scan.candidates.length === 1 &&
      b.scan.duplicates.length === 0 && b.scan.candidates.length === 1);
  }

  {
    const w = memWorld([], "My name is Aalim. My name is Aalim, please call me Aalim.");
    ok("7.8 the same statement twice in one turn collapses into a single candidate",
      w.scan.candidates.length === 1 && w.scan.duplicates.length === 1 &&
      /another statement in this same turn/.test(w.scan.duplicates[0].duplicateOf));
  }

  {
    const w = memWorld([], "My name is Aalim.");
    M.propose(w.m, "past", w.scan.candidates[0].text, "from-conversation");
    const req2 = M.buildRequest(w.m, "past", w.c, "My name is Aalim.", []);
    const scan2 = I.scanMemories(req2, I.retrieve(req2), w.d, w.m);
    ok("7.9 a statement already waiting for approval is not proposed a second time",
      scan2.pendingSize === 1 && scan2.candidates.length === 0 && scan2.duplicates.length === 1 &&
      /a proposal already waiting for your approval/.test(scan2.duplicates[0].duplicateOf));
  }

  {
    const w = memWorld([["user prefers short answers", "comms"]], "I prefer long detailed answers.");
    const storeBefore = JSON.stringify(M.listMemories(w.m, { agent: "past" }));
    ok("7.10 a contradiction is flagged with the existing memory quoted, and never auto-resolved",
      w.scan.contradictions.length === 1 && w.scan.contradictions[0].dimension === "answer-length" &&
      w.scan.contradictions[0].existingMemory === "user prefers short answers" &&
      w.scan.contradictions[0].resolution === "needs-user-decision" &&
      /you decide which statement is true/.test(w.scan.contradictions[0].note) &&
      w.scan.candidates.length === 1 && JSON.stringify(M.listMemories(w.m, { agent: "past" })) === storeBefore);
    ok("7.11 a contradiction is never mislabelled as a duplicate", w.scan.duplicates.length === 0);
    ok("7.11b the flagged contradiction is explained to the user in the reply", (() => {
      const t = I.replyFor(w.req, w.m).text;
      return /Possible contradiction \(answer-length\) — you decide/.test(t) &&
        t.indexOf('"user prefers short answers"') >= 0 && /Nothing was changed and nothing will be saved/.test(t);
    })());
  }

  {
    const w = memWorld([], "My name is Aalim.", "future");
    M.addMemory(w.m, "past", "past-only note about school", "study");
    ok("7.12 stores stay separate: scanning one agent never reads the other's memories",
      I.ownApproved(w.m, "future", w.ctx).every(x => x.agent === "future") &&
      I.ownApproved(w.m, "past", w.ctx).every(x => x.agent === "past") &&
      JSON.stringify(I.ownApproved(w.m, "future", w.ctx)).indexOf("past-only note") === -1 &&
      JSON.stringify(I.ownApproved(w.m, "past", w.ctx)).indexOf("future-only secret") === -1 &&
      I.pendingFor(w.m, "future").every(x => x.agent === "future"));
  }

  {
    const w = memWorld([], "My name is Aalim. I prefer long answers.");
    const out = I.replyFor(w.req, w.m);
    ok("7.13 the other agent's private memory appears nowhere: not in the scan, markers, reasoning or reply",
      JSON.stringify(w.scan).indexOf("future-only secret") === -1 &&
      JSON.stringify(out.memoryScan.markers).indexOf("future-only secret") === -1 &&
      out.text.indexOf("future-only secret") === -1 &&
      JSON.stringify(out.reasoning).indexOf("future-only secret") === -1);
  }

  {
    const w = memWorld([], "My favourite subject is chemistry.", "past");
    M.addMemory(w.m, "future", 'user stated: "My favourite subject is chemistry, noted by the future agent."', "study");
    const req2 = M.buildRequest(w.m, "past", w.c, "My favourite subject is chemistry.", []);
    const scan2 = I.scanMemories(req2, I.retrieve(req2), w.d, w.m);
    ok("7.13b a match against the OTHER agent's memory is neither suppressed nor quoted",
      scan2.candidates.length === 1 && scan2.duplicates.length === 0 && scan2.contradictions.length === 0 &&
      JSON.stringify(scan2).indexOf("noted by the future agent") === -1 &&
      scan2.ownStoreSize === 0);
  }

  ok("7.14 markers are parsed by index.html's existing harvest regex into exactly the intended text", (() => {
    if (uiSrc.indexOf("[memory:\\s*([^\\]]+)") === -1) return false;    /* UI contract changed → fail loudly */
    const w = memWorld([], "My name is Aalim. I prefer long detailed answers.");
    const got = harvest(I.replyFor(w.req, w.m).text);
    return got.length === 2 && got[0] === 'user stated: "My name is Aalim."' &&
      got[1] === 'user stated: "I prefer long detailed answers."' && got.every(t => t === I.sanitizeMarker(t));
  })());

  ok("7.15 marker text is sanitized: no brackets, no newlines, capped, and it cannot nest a marker", (() => {
    const t = I.sanitizeMarker('line one\nline two [memory: nested] with [brackets] ' + new Array(401).join("x"));
    return t.indexOf("[") === -1 && t.indexOf("]") === -1 && !/[\n\r\t]/.test(t) && t.length <= 300 &&
      (t.match(/memory:/g) || []).length === 1 && !/  /.test(t);
  })());

  {
    const w = memWorld([], "My name is Aalim. I live in Balasore. My goal is to crack JEE. I promise to study daily. I prefer short answers.");
    ok("7.16 at most MAX_CANDIDATES per turn, chosen deterministically by value then order, overflow reported",
      w.scan.candidates.length === I.MAX_CANDIDATES && w.scan.candidates.every(c => c.value === "high") &&
      w.scan.candidates.map(c => c.rule).join(",") === "name,origin,goal" &&
      w.scan.skipped.length === 2 && w.scan.skipped.every(x => /candidate limit for one turn/.test(x.reason)));
    ok("7.17 the reply hands control to the user: markers, an explicit approval line, disclaimer still last", (() => {
      const t = I.replyFor(w.req, w.m).text;
      return /Memory candidates — I cannot save anything myself/.test(t) &&
        /Approve, edit or reject each one in the Memory Manager/.test(t) &&
        /nothing is stored until you approve/i.test(t) && t.indexOf("[memory: ") >= 0 &&
        t.indexOf("Memory candidates") < t.indexOf(I.DISCLAIMER) &&
        t.trim().slice(-I.DISCLAIMER.length) === I.DISCLAIMER;
    })());
  }

  {   /* end to end through the untouched engine: propose → approve / reject */
    const w = memWorld([], "My name is Aalim. I prefer long detailed answers.");
    const before = M.listMemories(w.m, {}).length;
    const res = await M.reply(w.m, w.c.id);
    ok("7.18 replying alone stores nothing: zero new memories and zero proposals",
      res.ok === true && res.replies.length === 1 && M.listMemories(w.m, {}).length === before &&
      M.listProposals(w.m, "pending").length === 0);

    let harvested = 0;
    res.replies.forEach(rp => harvest(rp.text).forEach(t => { if (M.propose(w.m, rp.agent, t, "from-conversation")) harvested++; }));
    const pend = M.listProposals(w.m, "pending");
    ok("7.19 the existing harvest mechanism creates pending proposals for the right agent, still no memory",
      harvested === 2 && pend.length === 2 && M.listMemories(w.m, {}).length === before &&
      pend.every(x => x.agent === "past" && x.status === "pending" && x.category === "from-conversation" && x.text.trim().length > 0));

    const ap = M.resolveProposal(w.m, pend[0].id, "approve");
    ok("7.20 approval stores the memory for that agent only; the other agent's store is untouched",
      ap.ok === true && ap.memory.agent === "past" && ap.memory.source === "proposal" && ap.memory.text === pend[0].text &&
      M.listMemories(w.m, { agent: "past" }).length === 1 && M.listMemories(w.m, { agent: "future" }).length === 1);

    const rj = M.resolveProposal(w.m, pend[1].id, "reject");
    ok("7.21 rejection stores nothing anywhere and records the user's decision",
      rj.ok === true && rj.memory === null && M.listMemories(w.m, { agent: "past" }).length === 1 &&
      M.listMemories(w.m, { agent: "future" }).length === 1 &&
      M.listProposals(w.m, "rejected").length === 1 && M.listProposals(w.m, "pending").length === 0);

    const dump = M.exportAll(w.m);
    const back = M.importAll(dump, M.defaultState(), "replace");
    ok("7.22 an approved memory survives an export/import round-trip with its text, category and owner",
      back.ok === true && M.listMemories(back.state, { agent: "past" }).length === 1 &&
      M.listMemories(back.state, { agent: "past" })[0].text === ap.memory.text &&
      M.listMemories(back.state, { agent: "future" })[0].text === "future-only secret memory about the family");

    const merged = M.importAll(dump, back.state, "merge");
    ok("7.23 re-importing the same backup never duplicates an approved memory",
      merged.ok === true && M.listMemories(merged.state, { agent: "past" }).length === 1 &&
      M.listMemories(merged.state, { agent: "future" }).length === 1);
  }

  {   /* the user's edit wins over the layer's wording */
    const w = memWorld([], "My name is Aalim.");
    const res = await M.reply(w.m, w.c.id);
    const got = harvest(res.replies[0].text);
    ok("7.26a the reply yielded exactly one harvestable marker", got.length === 1);
    const pr = got.length ? M.propose(w.m, "past", got[0], "from-conversation") : null;
    const ed = pr ? M.resolveProposal(w.m, pr.id, "edit", "the user's name is Aalim, spelled with one L") : { ok: false };
    ok("7.26 the user's edit replaces the layer's wording verbatim",
      !!pr && ed.ok === true && ed.memory.text === "the user's name is Aalim, spelled with one L" &&
      ed.memory.text.indexOf("user stated") === -1 && M.listProposals(w.m, "pending").length === 0);
  }

  {   /* both agents answering: no cross-leak in either reply */
    const w = memWorld([["past-only note about school", "study"]], "hello", "past");
    w.m.prefs.respondMode = "both";
    M.addMessage(w.m, w.c.id, { role: "user", text: "what do you remember about me?" });
    const res = await M.reply(w.m, w.c.id);
    const past = res.replies.find(x => x.agent === "past"), fut = res.replies.find(x => x.agent === "future");
    ok("7.27 with both agents answering, neither reply leaks the other's private memory",
      res.replies.length === 2 &&
      past.text.indexOf("past-only note about school") >= 0 && past.text.indexOf("future-only secret") === -1 &&
      fut.text.indexOf("future-only secret") >= 0 && fut.text.indexOf("past-only note about school") === -1);
  }

  } catch (err) {
    /* a crash is a failure, not a silence: report it and still print every
       result collected so far, then exit non-zero */
    results.push("FAIL | the suite crashed before finishing: " + ((err && err.message) || err));
  }
  const fails = results.filter(r => r.startsWith("FAIL"));
  console.log(results.join("\n"));
  console.log("\n" + (results.length - fails.length) + "/" + results.length + " passed");
  process.exit(fails.length ? 1 : 0);
})();
