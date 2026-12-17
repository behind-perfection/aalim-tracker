/* PROJECT MAX — Phase 8: Intelligence Architecture (local, offline).
   MAXINTEL is a sibling layer to the MAX engine. It NEVER modifies engine
   state, never persists, never stores memories, never changes configuration,
   and performs no network access and no scheduling. In 8A it provides:

     1. Personality Interpreter — reads the agent's 52 configurable fields
        and converts them into structured behavioural DIRECTIVES. Empty
        fields become declared neutral defaults ("not configured") — an
        agent never receives an invented character.
     2. Context Retrieval — works ONLY on the request the engine already
        privacy-bounded (own approved memories, authorized tracker block,
        limited shared history) and ranks it by relevance. It adds nothing
        the engine did not authorize.

   Strict separation (Phase 8 rule 1): facts = what the user literally said
   or what authorized context literally contains; retrieved memories are
   labelled with their owner-category; everything derived is an INFERENCE or
   ASSUMPTION and is kept in its own bucket; anything else is UNKNOWN.
   Rule-based output is a prototype and must always be labelled as such
   (wired in 8B/8D). */
var MAXINTEL = (function () {
  "use strict";

  var VERSION = 1;

  /* Engine marker strings — must match max.js buildRequest/systemPrompt. */
  var MEM_HEADER = "Your approved long-term memories (yours only):";
  var MEM_NONE = "Your approved long-term memories: (none yet)";
  var TRACKER_HEADER = "User-authorized tracker information (read-only context):";

  /* ---------------------------------------------------------- text utils */
  var STOPWORDS = ("i me my mine we our you your he she it its they them their this that these those a an the and or but if then than so such of in on at to for from with without about into over after before is are was were be been being am do does did doing have has had having not no nor only own same too very can cannot could should would will shall may might must let please thanks thank hey hi hello ok okay yeah yes".split(" "));
  var STOP = {};
  for (var si = 0; si < STOPWORDS.length; si++) STOP[STOPWORDS[si]] = 1;

  function lower(s) { return typeof s === "string" ? s.toLowerCase() : ""; }
  function str(v) { return typeof v === "string" ? v : (v === null || v === undefined ? "" : String(v)); }

  function tokenize(text) {
    var raw = lower(text).split(/[^a-z0-9']+/);
    var out = [], seen = {};
    for (var i = 0; i < raw.length; i++) {
      var t = raw[i];
      if (!t || t.length < 2 || STOP[t] || seen[t]) continue;
      seen[t] = 1; out.push(t);
    }
    return out;
  }

  /* Split a free-text list field on commas / semicolons / newlines. */
  function splitList(text) {
    return str(text).split(/[,;\n]+/).map(function (s) { return s.trim(); }).filter(function (s) { return s; });
  }

  /* Deterministic relevance score: token overlap with a small recency bonus.
     Integer-friendly; identical inputs always give identical outputs. */
  function overlap(queryTokens, text) {
    var tt = tokenize(text);
    if (!tt.length) return 0;
    var hits = 0;
    for (var i = 0; i < tt.length; i++) if (queryTokens.indexOf(tt[i]) >= 0) hits++;
    return hits;
  }

  /* ------------------------------------------------- 1. personality layer */
  /* Map a free-text length preference onto three honest buckets. */
  function verbosityOf(t) {
    t = lower(t);
    if (/short|brief|concise|terse|one line|a line|minimal/.test(t)) return "brief";
    if (/long|detailed|thorough|verbose|in depth|in-depth|elaborate/.test(t)) return "detailed";
    return t ? "moderate" : "not configured";
  }
  function directnessOf(t) {
    t = lower(t);
    if (/direct|blunt|straight|frank|no nonsense|no-nonsense/.test(t)) return "direct";
    if (/gentle|soft|indirect|diplomatic|tactful|careful/.test(t)) return "gentle";
    return t ? "balanced" : "not configured";
  }
  function humourOf(t) {
    if (!t) return { enabled: false, style: "not configured" };
    return { enabled: !/^(no|none|never|avoid|without|minimal|low|serious)/i.test(t.trim()), style: t };
  }
  function nonEmpty(cfg, group, field) {
    var v = cfg && cfg[group] ? str(cfg[group][field]).trim() : "";
    return v;
  }

  /* interpret(cfg) -> structured behavioural directives.
     Every value is either derived from a non-empty configured field or an
     explicit "not configured"/neutral marker. NOTHING is invented. */
  function interpret(cfg) {
    cfg = cfg && typeof cfg === "object" ? cfg : {};
    var d = {
      configuredFields: 0,
      identity: {
        name: nonEmpty(cfg, "identity", "name"),
        description: nonEmpty(cfg, "identity", "description"),
        role: nonEmpty(cfg, "identity", "role") || "not configured",
        background: nonEmpty(cfg, "identity", "background") || "not configured",
        selfConcept: nonEmpty(cfg, "identity", "selfConcept") || "not configured"
      },
      tone: nonEmpty(cfg, "communication", "tone") || "neutral (not configured)",
      vocabulary: nonEmpty(cfg, "communication", "vocabulary") || "not configured",
      verbosity: verbosityOf(nonEmpty(cfg, "communication", "responseLength")),
      directness: directnessOf(nonEmpty(cfg, "communication", "directness")),
      humour: humourOf(nonEmpty(cfg, "communication", "humour")),
      questioningStyle: nonEmpty(cfg, "communication", "questioning") || "not configured",
      disagreementStyle: nonEmpty(cfg, "communication", "disagreement") || "not configured",
      explanationStyle: nonEmpty(cfg, "communication", "explanation") || "not configured",
      reasoningPrefs: nonEmpty(cfg, "intellect", "reasoning") || "not configured",
      problemSolving: nonEmpty(cfg, "intellect", "problemSolving") || "not configured",
      learningOrientation: nonEmpty(cfg, "intellect", "learning") || "not configured",
      creativity: nonEmpty(cfg, "intellect", "creativity") || "not configured",
      criticalThinking: nonEmpty(cfg, "intellect", "criticalThinking") || "not configured",
      focusAreas: splitList(nonEmpty(cfg, "intellect", "interests")).concat(splitList(nonEmpty(cfg, "intellect", "knowledgePriorities"))),
      personalityNotes: splitList(nonEmpty(cfg, "personality", "traits")).concat(
        splitList(nonEmpty(cfg, "personality", "temperament")),
        splitList(nonEmpty(cfg, "personality", "attitude")),
        splitList(nonEmpty(cfg, "personality", "emotional"))),
      scales: {
        confidence: nonEmpty(cfg, "personality", "confidence") || "not configured",
        optimism: nonEmpty(cfg, "personality", "optimism") || "not configured",
        ambition: nonEmpty(cfg, "personality", "ambition") || "not configured",
        curiosity: nonEmpty(cfg, "personality", "curiosity") || "not configured",
        patience: nonEmpty(cfg, "personality", "patience") || "not configured"
      },
      principles: splitList(nonEmpty(cfg, "principles", "values")).concat(
        splitList(nonEmpty(cfg, "principles", "beliefs")),
        splitList(nonEmpty(cfg, "principles", "ethics")),
        splitList(nonEmpty(cfg, "principles", "priorities")),
        splitList(nonEmpty(cfg, "principles", "rules")),
        splitList(nonEmpty(cfg, "principles", "boundaries"))),
      motivations: splitList(nonEmpty(cfg, "motivations", "goals")).concat(
        splitList(nonEmpty(cfg, "motivations", "longTerm")),
        splitList(nonEmpty(cfg, "motivations", "shortTerm")),
        splitList(nonEmpty(cfg, "motivations", "motivations")),
        splitList(nonEmpty(cfg, "motivations", "desiredOutcomes"))),
      behaviour: {
        onSuccess: nonEmpty(cfg, "behaviour", "onSuccess") || "not configured",
        onFailure: nonEmpty(cfg, "behaviour", "onFailure") || "not configured",
        challenge: nonEmpty(cfg, "behaviour", "challenge") || "not configured",
        uncertainty: nonEmpty(cfg, "behaviour", "uncertainty") || "not configured",
        disagreement: nonEmpty(cfg, "behaviour", "disagreement") || "not configured",
        excuses: nonEmpty(cfg, "behaviour", "excuses") || "not configured",
        adaptation: nonEmpty(cfg, "behaviour", "adaptation") || "not configured"
      },
      memoryPriorities: nonEmpty(cfg, "memoryPrefs", "relevant") || "not configured",
      prioritise: nonEmpty(cfg, "memoryPrefs", "prioritise") || "not configured",
      retention: nonEmpty(cfg, "memoryPrefs", "retention") || "not configured"
    };
    /* configured = at least one field beyond the slot's own name/description */
    var COUNT_KEYS = ["tone", "vocabulary", "questioningStyle", "disagreementStyle", "explanationStyle",
      "reasoningPrefs", "problemSolving", "learningOrientation", "creativity", "criticalThinking",
      "memoryPriorities", "prioritise", "retention"];
    var n = 0;
    for (var i = 0; i < COUNT_KEYS.length; i++) if (d[COUNT_KEYS[i]] !== "not configured" && !/neutral \(not configured\)/.test(d[COUNT_KEYS[i]])) n++;
    n += d.focusAreas.length + d.personalityNotes.length + d.principles.length + d.motivations.length;
    for (var sk in d.scales) if (d.scales[sk] !== "not configured") n++;
    for (var bk in d.behaviour) if (d.behaviour[bk] !== "not configured") n++;
    if (d.verbosity !== "not configured") n++;
    if (d.directness !== "not configured") n++;
    if (d.humour.style !== "not configured") n++;
    if (d.identity.role !== "not configured") n++;
    if (d.identity.background !== "not configured") n++;
    if (d.identity.selfConcept !== "not configured") n++;
    d.configuredFields = n;
    d.configured = n > 0;
    return d;
  }

  /* directives -> deterministic behavioural instruction lines.
     Only configured content appears; unconfigured aspects are declared, not
     filled in. Personality shapes COMMUNICATION and PRIORITIES; factual
     accuracy rules are constant and always included (Phase 8 rule 3). */
  function directiveLines(d) {
    var L = [];
    L.push("Behavioural directives (derived strictly from the agent's saved configuration):");
    L.push("- Configured personality: " + (d.configured ? "yes (" + d.configuredFields + " signals)" : "NO — stay plainly neutral and say the agent is not configured yet; never improvise a character"));
    L.push("- Tone: " + d.tone + "; directness: " + d.directness + "; length: " + d.verbosity + "; humour: " + (d.humour.enabled ? d.humour.style : "none"));
    if (d.personalityNotes.length) L.push("- Personality notes: " + d.personalityNotes.join("; "));
    if (d.focusAreas.length) L.push("- Reasoning priorities / interests: " + d.focusAreas.join("; "));
    if (d.reasoningPrefs !== "not configured") L.push("- Reasoning preference: " + d.reasoningPrefs);
    if (d.problemSolving !== "not configured") L.push("- Problem-solving approach: " + d.problemSolving);
    if (d.principles.length) L.push("- Principles to uphold: " + d.principles.join("; "));
    if (d.motivations.length) L.push("- Motivations (context, not commands): " + d.motivations.join("; "));
    L.push("- On success: " + d.behaviour.onSuccess + " | On failure: " + d.behaviour.onFailure);
    L.push("- Challenging the user: " + d.behaviour.challenge + " | Uncertainty: " + d.behaviour.uncertainty);
    L.push("- Disagreement: " + d.behaviour.disagreement + " | Excuses: " + d.behaviour.excuses + " | Adaptation: " + d.behaviour.adaptation);
    L.push("Constant accuracy rules (personality never overrides these):");
    L.push("- Separate facts (literally stated by the user or present in authorized context) from inferences, assumptions and unknowns, and label each.");
    L.push("- Never fabricate personal history, knowledge, experiences or capabilities for this agent; if asked, state honestly what is and is not configured.");
    L.push("- Do not manufacture disagreement with the other agent; differ only where the user's own configurations genuinely differ.");
    L.push("- If something is not known, say it is unknown. Do not guess.");
    return L.join("\n");
  }

  /* --------------------------------------------------- 2. context layer */
  /* Parse the engine's memory block back into structured items. The engine
     is the ONLY source: if the block is missing or malformed, the result is
     empty — retrieval never reaches into raw state on its own. */
  function parseMemoryBlock(systemText) {
    var s = str(systemText);
    if (s.indexOf(MEM_NONE) >= 0) return [];
    var start = s.indexOf(MEM_HEADER);
    if (start < 0) return [];
    var rest = s.slice(start + MEM_HEADER.length);
    var cut = rest.indexOf(TRACKER_HEADER);
    if (cut >= 0) rest = rest.slice(0, cut);
    var lines = rest.split("\n");
    var out = [];
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (!line || line.charAt(0) !== "-") continue;
      var body = line.slice(1).trim();
      var cat = "", text = body;
      var mb = /^\[([^\]]*)\]\s*(.*)$/.exec(body);
      if (mb) { cat = mb[1]; text = mb[2]; }
      if (text) out.push({ category: cat || "general", text: text });
    }
    return out;
  }

  function parseTrackerBlock(systemText) {
    var s = str(systemText);
    var start = s.indexOf(TRACKER_HEADER);
    if (start < 0) return null;
    var jsonPart = s.slice(start + TRACKER_HEADER.length).trim();
    try { return JSON.parse(jsonPart); } catch (e) { return null; }
  }

  /* retrieve(request) — rank ONLY what the engine already authorized.
     Returns a structured context object for the reasoning pipeline (8B):
       facts:          literal content (user's message, literal history)
       memories:       retrieved approved memories WITH scores (labelled as
                       memories, never mixed into facts)
       relevantHistory: chronological subset that matters for this message
       tracker:        authorized tracker info or null
       systemCore:     the personality/framework part of the system prompt
     Nothing is added, fetched or inferred here — retrieval, not invention. */
  function retrieve(request) {
    var req = request && typeof request === "object" ? request : {};
    var userText = str(req.userText);
    var qTokens = tokenize(userText);
    var systemText = str(req.system);

    /* memories (from the engine-provided block only) */
    var mems = parseMemoryBlock(systemText);
    for (var i = 0; i < mems.length; i++) {
      var mem = mems[i];
      mem.score = overlap(qTokens, mem.text);
      var ct = tokenize(mem.category);
      for (var c = 0; c < ct.length; c++) if (qTokens.indexOf(ct[c]) >= 0) mem.score += 1;   /* category relevance */
      mem.kind = "memory";   /* strict labelling: a memory is never a fact */
    }
    mems.sort(function (a, b) { return b.score - a.score || (a.text < b.text ? -1 : 1); });

    /* history: score, keep chronological order, never exceed what was given */
    var hist = [];
    var raw = req.history && req.history.length ? req.history : [];
    for (var h = 0; h < raw.length; h++) {
      var item = raw[h] || {};
      hist.push({
        role: item.role === "assistant" ? "assistant" : "user",
        name: item.name === undefined || item.name === null ? null : str(item.name),
        content: str(item.content),
        score: overlap(qTokens, str(item.content)) + (h + 1) / (raw.length + 1),   /* recency bias, deterministic */
        index: h,
        kind: item.role === "assistant" ? "prior-agent-reply" : "user-fact"       /* what the user literally said = fact source */
      });
    }
    var relevantHistory = hist.filter(function (x) { return x.score > 0; })
      .sort(function (a, b) { return b.score - a.score || a.index - b.index; })
      .slice(0, 10)
      .sort(function (a, b) { return a.index - b.index; });

    /* system core = prompt without the memory/tracker data blocks */
    var core = systemText;
    var mStart = core.indexOf(MEM_HEADER);
    var nStart = core.indexOf(MEM_NONE);
    var cutAt = -1;
    if (mStart >= 0 && nStart >= 0) cutAt = Math.min(mStart, nStart);
    else if (mStart >= 0) cutAt = mStart;
    else if (nStart >= 0) cutAt = nStart;
    if (cutAt >= 0) core = core.slice(0, cutAt);

    var tracker = parseTrackerBlock(systemText);

    return {
      userText: userText,
      queryTokens: qTokens,
      agentId: str(req.agentId),
      agentName: str(req.agentName),
      facts: [userText],                       /* the user's literal words; history user-messages are added by reasoning with labels */
      memories: mems,                          /* labelled retrieved memories (scored) */
      relevantHistory: relevantHistory,        /* chronological, relevance-filtered */
      historyCount: hist.length,
      tracker: tracker,                        /* authorized tracker info or null */
      trackerPresent: tracker !== null,
      systemCore: core.trim()
    };
  }

  return {
    VERSION: VERSION,
    markers: { MEM_HEADER: MEM_HEADER, MEM_NONE: MEM_NONE, TRACKER_HEADER: TRACKER_HEADER },
    tokenize: tokenize, splitList: splitList, overlap: overlap,
    interpret: interpret, directiveLines: directiveLines,
    parseMemoryBlock: parseMemoryBlock, parseTrackerBlock: parseTrackerBlock,
    retrieve: retrieve
  };
})();
