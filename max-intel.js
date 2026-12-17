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

  /* Phase 8 rule 1 and rule 3: these four accuracy rules are CONSTANT. They
     are always emitted with the directives and they can never be overridden
     by any personality configuration, however hostile. */
  var ACCURACY_RULES = [
    "Separate facts (literally stated by the user or present in authorized context) from inferences, assumptions and unknowns, and label each.",
    "Never fabricate personal history, knowledge, experiences or capabilities for this agent; if asked, state honestly what is and is not configured.",
    "Do not manufacture disagreement with the other agent; differ only where the user's own configurations genuinely differ.",
    "If something is not known, say it is unknown. Do not guess."
  ];

  /* Phase 8 rule 5: a rule-based reply is a prototype and always says so. */
  var DISCLAIMER = "\u2699 Prototype reply \u2014 assembled by fixed rules from your own authorized data. This is not generative AI and not a language model.";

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
    for (var ar = 0; ar < ACCURACY_RULES.length; ar++) L.push("- " + ACCURACY_RULES[ar]);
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

  /* ============================================= 3. reasoning pipeline (8B)
     Deterministic and evidence-bound. It classifies the message, decides what
     context is relevant, and sorts everything it has into four buckets that
     never mix: FACTS (literal), RETRIEVED MEMORIES (labelled as memories),
     INFERENCES / ASSUMPTIONS (derived, with their basis) and UNKNOWNS.
     When no evidence matches, the result is "unknown" — never a guess. */

  var INTENT_RULES = [
    { id: "capability-probe", label: "asking what this agent is or can do", w: 4,
      re: /\b(who are you|what are you|are you (a |an )?(ai|bot|human|real|alive)|what can you do|can you (help|remember|see|access|feel)|do you (know|feel|have (a |any )?(memor(y|ies)|feelings)))\b/i },
    { id: "memory-query", label: "asking what is remembered about this", w: 4,
      re: /\b(do you|you) remember\b|\bwhat do you (know|remember) about\b|\bdid i (tell|say|mention)\b|\bmy memories?\b/i },
    { id: "comparison", label: "comparing the two agents", w: 3,
      re: /\b(difference between|compare|who is (better|right|correct)|you (both|two)|both of you|past max|future max|the other (agent|one))\b/i },
    { id: "factual-query", label: "asking for your own recorded figures", w: 3,
      re: /\bhow (much|many|long)\b|\bwhen did i\b|\bwhat (is|are|was|were) my\b|\bmy (total|hours|streak|score|balance|sessions|marks)\b/i },
    { id: "request-plan", label: "asking for a plan or schedule", w: 3,
      re: /\b(plan|schedule|routine|timetable|roadmap|steps|break (it|this|them) down|organise|organize|arrange)\b/i },
    { id: "advice", label: "asking for advice or a judgement", w: 3,
      re: /\b(should i|ought i|what (should|do you suggest|do you recommend|would you do)|advise|suggest|recommend|is it (better|worth|ok|okay)|which (one|is better)|help me (decide|choose|with))\b/i },
    { id: "emotional", label: "sharing how you feel", w: 3,
      re: /\b(tired|exhausted|drained|stressed|stress|anxious|anxiety|nervous|sad|upset|angry|frustrated|frustrating|demotivated|unmotivated|lonely|scared|afraid|worried|worry|overwhelmed|burnt out|burned out|giving up|hopeless|failed|failure|sick)\b/i },
    { id: "progress-report", label: "reporting something you did", w: 3,
      re: /\bi (studied|finished|completed|did|done|read|wrote|solved|attempted|practised|practiced|logged|scored|got|went|woke|slept)\b|\btoday i\b|\bjust (finished|completed|did)\b/i },
    { id: "greeting", label: "greeting you", w: 3,
      re: /\b(hi|hey|hello|salam|assalamu|namaste|good (morning|afternoon|evening))\b/i },
    { id: "thanks", label: "thanking or closing", w: 3,
      re: /\b(thanks|thank you|shukriya|bye|goodbye|see you)\b/i }
  ];

  /* classifyIntent(text) — keyword evidence only. Ties break by declaration
     order, so the result is identical on every run and every engine. */
  function classifyIntent(text) {
    var t = str(text);
    var scores = [], total = 0, matched = [];
    for (var i = 0; i < INTENT_RULES.length; i++) {
      var r = INTENT_RULES[i];
      var hit = r.re.test(t);
      scores.push({ id: r.id, label: r.label, score: hit ? r.w : 0, w: r.w, order: i });
      if (hit) { total += r.w; matched.push(r.id); }
    }
    scores.sort(function (a, b) { return b.score - a.score || a.order - b.order; });
    var top = scores.length && scores[0].score > 0 ? scores[0] : null;
    return {
      intent: top ? top.id : "unknown",
      label: top ? top.label : "not determinable from the wording",
      totalEvidence: total,
      matched: matched,
      scores: scores
    };
  }

  /* topicsOf(text, directives) — content words, ordered. Personality influences
     the ORDER (its configured focus areas come first); it never adds a topic
     that is not literally in the message. */
  /* Question/function words are not topics. Kept SEPARATE from STOPWORDS so
     retrieval scoring (8A) is untouched. */
  var TOPIC_STOP = {};
  (function () {
    var w = "how much many what when where why who whom whose which did does done will would should could can may might must about into onto upon over under again still even ever never always often sometimes today tomorrow yesterday week day month year time times thing things get got make made want need please tell said say saying one two three first second last next best better more most less least really actually just quite pretty rather lot lots bit kind sort way maybe perhaps honestly literally obviously simply going something anything nothing everything".split(" ");
    for (var i = 0; i < w.length; i++) TOPIC_STOP[w[i]] = 1;
  })();

  function topicsOf(text, directives) {
    var raw = lower(str(text)).split(/[^a-z0-9']+/);
    var counts = {}, order = [];
    for (var i = 0; i < raw.length; i++) {
      var w = raw[i];
      if (!w || STOP[w] || TOPIC_STOP[w] || w.length < 3) continue;
      if (!counts[w]) { counts[w] = 0; order.push(w); }
      counts[w]++;
    }
    var focus = [];
    if (directives && directives.focusAreas) for (var f = 0; f < directives.focusAreas.length; f++) focus.push(lower(directives.focusAreas[f]));
    order.sort(function (a, b) {
      var fa = focus.indexOf(a) >= 0 ? 1 : 0, fb = focus.indexOf(b) >= 0 ? 1 : 0;
      return fb - fa || counts[b] - counts[a] || (a < b ? -1 : 1);
    });
    return order.slice(0, 6);
  }

  /* flattenTracker(obj) — the authorized tracker block as literal facts. */
  function flattenTracker(obj, cap) {
    var out = [];
    cap = cap || 12;
    function walk(node, prefix) {
      if (out.length >= cap || node === null || node === undefined) return;
      if (typeof node === "object") {
        var keys = [];
        for (var k in node) if (Object.prototype.hasOwnProperty.call(node, k)) keys.push(k);
        keys.sort();                                    /* deterministic order */
        for (var i = 0; i < keys.length && out.length < cap; i++) {
          var key = keys[i];
          var val = node[key];
          if (val === null || val === undefined) continue;
          if (typeof val === "object") walk(val, prefix ? prefix + "." + key : key);
          else out.push({ path: prefix ? prefix + "." + key : key, value: val });
        }
        return;
      }
      out.push({ path: prefix || "value", value: node });
    }
    walk(obj, "");
    return out;
  }

  function quote(s) { return '"' + str(s).slice(0, 300) + '"'; }
  function plural(n, one, many) { return n + " " + (n === 1 ? one : many); }

  function agentConfigOf(state, request) {
    if (!state || typeof state !== "object" || !state.agents) return {};
    var a = state.agents[str(request && request.agentId)];
    return a && a.config && typeof a.config === "object" ? a.config : {};
  }

  /* reason(request, ctx, directives) -> the full reasoning record. */
  function reason(request, ctx, directives) {
    ctx = ctx || retrieve(request);
    var d = directives || interpret(agentConfigOf(null, request));
    var cls = classifyIntent(ctx.userText);
    var topics = topicsOf(ctx.userText, d);

    /* ---------------------------------------------------------- FACTS */
    var facts = [];
    if (str(ctx.userText).trim()) facts.push({ text: "You wrote: " + quote(ctx.userText), source: "user-stated (this message)" });
    var hf = 0;
    for (var i = 0; i < ctx.relevantHistory.length && hf < 3; i++) {
      if (ctx.relevantHistory[i].kind !== "user-fact") continue;
      /* the engine's history slice includes the message being answered — do
         not report the user's own words back to them twice */
      if (str(ctx.relevantHistory[i].content).trim() === str(ctx.userText).trim()) continue;
      facts.push({ text: "Earlier you wrote: " + quote(ctx.relevantHistory[i].content), source: "user-stated (shared history)" });
      hf++;
    }
    var tf = flattenTracker(ctx.tracker);
    for (var t = 0; t < tf.length; t++) facts.push({ text: "Tracker: " + tf[t].path + " = " + str(tf[t].value), source: "tracker (authorized, read-only)" });

    /* --------------------------------------------- RETRIEVED MEMORIES */
    /* Kept OUT of the facts bucket on purpose: a memory is a memory. */
    var memories = [];
    for (var mm = 0; mm < ctx.memories.length; mm++) {
      memories.push({ text: ctx.memories[mm].text, category: ctx.memories[mm].category, score: ctx.memories[mm].score, kind: "retrieved-memory" });
    }

    /* ------------------------------------------------------ INFERENCES */
    var inferences = [];
    if (ctx.trackerPresent) inferences.push({ text: "The tracker figures above are taken exactly as you recorded them; I cannot verify them independently.", basis: "tracker block" });
    else inferences.push({ text: "Because tracker access is not authorized for this agent, anything I say about your study, homework, goals or money can only be general.", basis: "engine privacy gate" });
    if (memories.length) inferences.push({ text: "Your approved memories mention " + categoriesOf(memories) + ", so I infer those topics matter to you.", basis: "retrieved memories" });
    if (topics.length) inferences.push({ text: "I infer this message is about " + topics.join(", ") + ", because those words appear in it.", basis: "message wording" });
    if (cls.intent === "progress-report") inferences.push({ text: "I infer you are reporting an activity, not asking me to record it. I never write to the tracker.", basis: "message wording" });
    if (cls.intent === "unknown") inferences.push({ text: "I cannot infer a purpose for this message from its wording.", basis: "no keyword evidence" });

    /* ----------------------------------------------------- ASSUMPTIONS */
    var assumptions = [];
    assumptions.push({ text: "I assume you want a reply from " + (str(ctx.agentName) || "this agent") + " specifically, because you selected this agent and sent the message.", basis: "engine routing" });
    if (cls.intent !== "unknown") assumptions.push({ text: "I assume the intent is: " + cls.label + ". That is a keyword classification, not understanding.", basis: "intent rules" });
    if (topics.length) assumptions.push({ text: "I assume the topic is: " + topics.join(", ") + ".", basis: "word overlap" });
    if (tf.length) assumptions.push({ text: "I assume the tracker figures refer to you and to the period the engine reported.", basis: "tracker block" });

    /* -------------------------------------------------------- UNKNOWNS */
    var unknowns = [];
    if (!ctx.trackerPresent) unknowns.push({ text: "Your recorded study, homework, goals and economy figures — not shared with this agent.", resolvedBy: "authorizing tracker access in System settings" });
    if (!memories.length) unknowns.push({ text: "Anything about this topic in long-term memory — no approved memory covers it.", resolvedBy: "approving a memory proposal" });
    if (!d.configured) unknowns.push({ text: "How you want this agent to behave — its personality is not configured yet.", resolvedBy: "filling Agent Settings" });
    if (cls.intent === "unknown") unknowns.push({ text: "What you are actually asking for.", resolvedBy: "rephrasing or naming the topic" });
    unknowns.push({ text: "Anything about your life outside the authorized context. I have no knowledge of it and I will not invent any.", resolvedBy: "you telling me" });

    /* ------------------------------------------------- INTERPRETATIONS */
    var interpretations = [], chosen = 0, choiceReason = "";
    var cands = [];
    for (var q = 0; q < cls.scores.length && cands.length < 3; q++) if (cls.scores[q].score > 0) cands.push(cls.scores[q]);
    if (!cands.length) {
      interpretations.push({ reading: "No interpretation of this message is supported by its wording.", support: 0, against: 0, score: 0 });
      choiceReason = "No keyword evidence matched any interpretation, so the reply states that the intent is unknown instead of guessing.";
    } else {
      var others = 0;
      for (var c = 0; c < cands.length; c++) {
        var rest = 0;
        for (var o = 0; o < cands.length; o++) if (o !== c) rest += cands[o].score;
        interpretations.push({
          reading: "You are " + cands[c].label + ".",
          support: cands[c].score, against: rest, score: cands[c].score,
          evidence: "matched intent rule '" + cands[c].id + "' (weight " + cands[c].w + ")"
        });
        others += cands[c].score;
      }
      interpretations.sort(function (a, b) { return b.score - a.score || (a.reading < b.reading ? -1 : 1); });
      choiceReason = "Chosen on the strongest keyword evidence (" + cands[0].id + ", weight " + cands[0].w + "); competing readings scored " + interpretations[0].against + " combined and are reported, not hidden.";
    }

    /* ---------------------------------------------------------- PLAN */
    var verbose = d.verbosity;
    var moves = [];
    moves.push({ type: "acknowledge" });
    moves.push({ type: "answer", intent: cls.intent });
    moves.push({ type: verbose === "brief" ? "evidence-brief" : "evidence" });
    if (memories.length) moves.push({ type: "memory-disclosure" });
    if (assumptions.length && verbose !== "brief") moves.push({ type: "assumption-disclosure" });
    if (unknowns.length) moves.push({ type: "unknown-disclosure" });
    if (verbose !== "brief" && unknowns.length && cls.intent !== "greeting" && cls.intent !== "thanks") moves.push({ type: "question" });
    moves.push({ type: "close" });
    moves.push({ type: "disclaimer" });

    return {
      VERSION: VERSION,
      userText: ctx.userText,
      agentId: ctx.agentId,
      agentName: ctx.agentName,
      understanding: { intent: cls.intent, intentLabel: cls.label, topics: topics, totalEvidence: cls.totalEvidence, matched: cls.matched },
      context: {
        factsUsed: facts.length, memoriesUsed: memories.length, historyUsed: ctx.relevantHistory.length,
        trackerPresent: ctx.trackerPresent, systemCoreChars: ctx.systemCore.length
      },
      epistemics: { facts: facts, retrievedMemories: memories, inferences: inferences, assumptions: assumptions, unknowns: unknowns },
      interpretations: interpretations, chosenInterpretation: chosen, choiceReason: choiceReason,
      plan: { moves: moves, tone: d.tone, verbosity: verbose, directness: d.directness, humour: d.humour, configured: d.configured },
      accuracyRules: ACCURACY_RULES.slice(),
      directives: d
    };
  }

  function categoriesOf(memories) {
    var seen = [], out = [];
    for (var i = 0; i < memories.length; i++) {
      var c = str(memories[i].category) || "general";
      if (seen.indexOf(c) < 0) { seen.push(c); out.push(c); }
    }
    return out.join(", ");
  }

  /* ============================================ 4. response generation (8B)
     A modular interface. The only generator today is deterministic and
     rule-based; a lightweight on-device LM could be registered later under
     the same contract. Every non-generative reply is forced to carry the
     prototype label, so no generator can silently drop it. */

  function identityLine(d, ctx) {
    var name = str(d.identity.name) || str(ctx && ctx.agentName) || "This agent";
    if (!d.configured) return "I am " + name + ". My personality has not been configured yet, so I am answering in a plain, neutral way rather than improvising a character.";
    var bits = [];
    if (d.identity.role !== "not configured") bits.push("role: " + d.identity.role);
    bits.push("tone: " + d.tone);
    bits.push("length: " + d.verbosity);
    return "I am " + name + " (" + bits.join("; ") + "), answering from the configuration you saved.";
  }

  function answerLines(intent, r, d, ctx) {
    var e = r.epistemics, L = [];
    if (intent === "greeting") {
      L.push("Hello.");
      L.push(identityLine(d, ctx));
      return L;
    }
    if (intent === "thanks") {
      L.push("You are welcome. Nothing was recorded or changed by me in the meantime.");
      return L;
    }
    if (intent === "capability-probe") {
      L.push(identityLine(d, ctx));
      L.push("I have no language model, no internet access and no knowledge of my own. I reply only when you send a message and select me, and I use only the context the engine authorizes for this agent.");
      L.push("I cannot write to the tracker, change my own settings, or save a memory by myself: a memory needs a proposal that you approve.");
      return L;
    }
    if (intent === "memory-query") {
      if (e.retrievedMemories.length) {
        L.push("Here is every approved memory the engine gave me for this turn, verbatim:");
        for (var i = 0; i < e.retrievedMemories.length; i++) L.push("- [" + e.retrievedMemories[i].category + "] " + e.retrievedMemories[i].text);
        L.push("These are memories, not verified facts, and they belong to this agent only.");
      } else {
        L.push("I have no approved memory covering this. Nothing is stored for me beyond what you approved.");
      }
      return L;
    }
    if (intent === "factual-query") {
      var tfacts = [];
      for (var f = 0; f < e.facts.length; f++) if (e.facts[f].source.indexOf("tracker") === 0) tfacts.push(e.facts[f].text);
      if (tfacts.length) {
        L.push("From the authorized tracker context, and nothing beyond it:");
        for (var g = 0; g < tfacts.length; g++) L.push("- " + tfacts[g]);
        L.push("I will not estimate or extrapolate a figure the engine did not share.");
      } else {
        L.push("I cannot answer that from data. Tracker access is not authorized for this agent and no approved memory covers it, so there is no figure for me to report. I will not guess one.");
      }
      return L;
    }
    if (intent === "request-plan" || intent === "advice") {
      L.push("I can only answer generally, because a rule-based prototype has no knowledge of your situation beyond the authorized context.");
      L.push("What I actually have to work from: " + (e.facts.length ? plural(e.facts.length, "literal fact", "literal facts") + (ctx.trackerPresent ? " including the authorized tracker block" : " (no tracker access)") : "only your message") + (e.retrievedMemories.length ? ", plus " + plural(e.retrievedMemories.length, "approved memory", "approved memories") : ", and no approved memory on this topic") + ".");
      L.push("General steps, explicitly not facts about you:");
      L.push("1. Name the single next action in one line.");
      L.push("2. Put it in a slot you have actually used before rather than an ideal one.");
      L.push("3. Make it small enough to finish today, and stop when it is done.");
      L.push("To make this specific rather than general, authorize tracker access for this agent or approve a memory about your schedule.");
      return L;
    }
    if (intent === "emotional") {
      L.push("Taking this from your own words and not from anything I assume: you wrote " + quote(r.userText) + ".");
      if (d.behaviour.uncertainty !== "not configured") L.push("My configured way to respond here is: " + d.behaviour.uncertainty + ".");
      if (d.behaviour.onFailure !== "not configured") L.push("My configured way to handle a setback is: " + d.behaviour.onFailure + ".");
      L.push("I am a rule-based prototype: I do not feel anything, and I am not a substitute for a person you trust.");
      return L;
    }
    if (intent === "progress-report") {
      L.push("Taken from your message: " + quote(r.userText) + ".");
      L.push("I have not logged anything. Writing to the tracker is yours, not mine.");
      if (d.behaviour.onSuccess !== "not configured") L.push("My configured response to a success is: " + d.behaviour.onSuccess + ".");
      return L;
    }
    if (intent === "comparison") {
      L.push("Any difference between the two agents comes only from the configurations you saved. I will not invent a disagreement, and I will not speak for the other agent.");
      L.push("What is configured for me: " + (d.configured ? d.configuredFields + " signal(s) — " + identityLine(d, ctx) : "nothing yet, so I stay neutral"));
      L.push("Compare the two Agent Settings panels to see the real differences; neither agent can edit its own.");
      return L;
    }
    L.push("I could not work out what you are asking from this message, and I am not going to guess a meaning.");
    L.push("Name the topic or rephrase it, and I will answer using only the context authorized for this agent.");
    return L;
  }

  function generateRuleBased(r, d, ctx, scan) {
    var L = [], e = r.epistemics, i;
    var verbose = r.plan.verbosity;

    if (r.plan.directness === "gentle" && r.understanding.intent !== "greeting") L.push("Reading your message first, then the plain answer:");

    var ans = answerLines(r.understanding.intent, r, d, ctx);
    for (i = 0; i < ans.length; i++) if (str(ans[i]).trim()) L.push(ans[i]);

    if (verbose === "brief") {
      L.push("Basis: " + plural(e.facts.length, "literal fact", "literal facts") + ", " + plural(e.retrievedMemories.length, "retrieved memory", "retrieved memories") + ", " + plural(e.unknowns.length, "unknown", "unknowns") + ". Details omitted because you configured brief replies.");
    } else {
      L.push("");
      L.push("Facts (literal, with their source):");
      if (e.facts.length) for (i = 0; i < e.facts.length; i++) L.push("- " + e.facts[i].text + "  [source: " + e.facts[i].source + "]");
      else L.push("- none");
      L.push("");
      L.push("Retrieved memories (labelled as memories, never as facts):");
      if (e.retrievedMemories.length) for (i = 0; i < e.retrievedMemories.length; i++) L.push("- [" + e.retrievedMemories[i].category + "] " + e.retrievedMemories[i].text);
      else L.push("- none available for this agent on this topic");
      L.push("");
      L.push("Inferences (derived, with their basis):");
      for (i = 0; i < e.inferences.length; i++) L.push("- " + e.inferences[i].text + "  [basis: " + e.inferences[i].basis + "]");
      L.push("");
      L.push("Assumptions I am making:");
      for (i = 0; i < e.assumptions.length; i++) L.push("- " + e.assumptions[i].text + "  [basis: " + e.assumptions[i].basis + "]");
    }

    L.push("");
    L.push("Unknown to me:");
    for (i = 0; i < e.unknowns.length; i++) L.push("- " + e.unknowns[i].text + " (would be resolved by: " + e.unknowns[i].resolvedBy + ")");

    if (verbose === "detailed") {
      L.push("");
      L.push("Interpretations I considered:");
      for (i = 0; i < r.interpretations.length; i++) {
        var it = r.interpretations[i];
        L.push("- " + it.reading + " [support " + it.support + ", against " + it.against + "]" + (i === r.chosenInterpretation ? " <-- chosen" : ""));
      }
      L.push("Why: " + r.choiceReason);
    }

    for (i = 0; i < r.plan.moves.length; i++) {
      if (r.plan.moves[i].type === "question") {
        var q;
        if (r.understanding.intent === "unknown") q = "What would you like me to look at? Naming the topic is enough.";
        else if (!ctx.trackerPresent) q = "If you want your own figures rather than a general answer, authorize tracker access for this agent in System settings.";
        else if (!e.retrievedMemories.length) q = "Is there anything about this you want me to keep? It becomes usable only after you approve the proposal.";
        else q = "Which part of this should I stay on?";
        if (d.questioningStyle !== "not configured") q += " (questioning style you configured: " + d.questioningStyle + ")";
        L.push("");
        L.push(q);
        break;
      }
    }

    var memLines = memoryLines(scan, verbose);
    for (i = 0; i < memLines.length; i++) L.push(memLines[i]);

    L.push("");
    if (d.configured) {
      L.push("Configured tone: " + d.tone + "; directness: " + d.directness + "; humour: " + (d.humour.enabled ? d.humour.style : "none") + ". These shape the wording only — the facts above are unchanged by personality.");
      if (d.humour.enabled) L.push("Humour is configured as " + quote(d.humour.style) + ", but a rule-based prototype cannot actually produce wit, so none is claimed here.");
    } else {
      L.push("No personality is configured for this agent, so no tone, humour or style has been applied.");
    }
    L.push("");
    L.push(DISCLAIMER);
    return L.join("\n");
  }

  var generators = {
    "rule-based": {
      id: "rule-based", label: "Deterministic rule-based prototype", generative: false,
      generate: function (r, d, ctx, scan) { return generateRuleBased(r, d, ctx, scan); }
    }
  };

  /* generate(...) — the single entry point. A future on-device LM registers
     here under the same contract; until a generator declares itself
     generative, the prototype label is enforced. */
  function generate(r, d, ctx, generatorId, scan) {
    var g = generators[str(generatorId)] || generators["rule-based"];
    var text = "";
    try { text = str(g.generate(r, d, ctx, scan)); } catch (err) { text = ""; }
    if (!text.trim()) text = "I could not assemble a reply from the authorized context. Nothing is known to me about this beyond your message.";
    if (g.generative !== true && text.indexOf(DISCLAIMER) < 0) text = text + "\n\n" + DISCLAIMER;
    return text;
  }

  /* replyFor(request, state) — the whole pipeline in one call. Read-only. */
  function replyFor(request, state) {
    var ctx = retrieve(request);
    var d = interpret(agentConfigOf(state, request));
    var r = reason(request, ctx, d);
    var scan = scanMemories(request, ctx, d, state);
    var text = generate(r, d, ctx, "rule-based", scan);
    return { ok: true, text: text, reasoning: r, directives: d, context: ctx, memoryScan: scan };
  }

  /* ========================================== 6. memory intelligence (8C)
     Reads ONLY literal user statements — never an inference, never an
     assumption, never a tracker figure, never the other agent's store — and
     turns the durable ones into candidate memories. The layer NEVER writes:
     candidates are emitted as [memory: ...] markers inside the reply text, and
     the existing UI harvest hands them to the engine's proposal API, so a
     memory exists only after the user approves, edits or rejects it. */

  var MEMORY_CATEGORIES = ["personal", "preference", "habit", "study", "goal", "commitment", "constraint", "general"];
  var MAX_CANDIDATES = 3;
  var VALUE_RANK = { high: 0, medium: 1, low: 2 };

  /* Wording that makes a statement temporary — never worth a durable memory. */
  var TEMPORARY_RE = /\b(today|tonight|tomorrow|yesterday|right now|at the moment|currently|for now|temporarily|these days|this (week|month|morning|evening|afternoon|semester|term|year|time)|next (week|month|exam|test|paper|year)|last (week|month|night|year)|in \d+ (days?|weeks?|months?)|on (monday|tuesday|wednesday|thursday|friday|saturday|sunday))\b/i;
  /* Wording that makes a statement an assumption rather than an established
     fact (Phase 8 rule 9). Checked BEFORE anything else. */
  var SPECULATIVE_RE = /\b(might|maybe|perhaps|probably|possibly|i think|i guess|i feel like|not sure|unsure|could be|would be|should be|sort of|kind of|kinda|somewhat|assuming|suppose|hypothetically|if i ever)\b/i;

  var DURABLE_RULES = [
    { id: "name", category: "personal", value: "high", re: /\b(my name is|i am called|call me|my nickname is)\b/i },
    { id: "origin", category: "personal", value: "high", re: /\b(i am from|i come from|i live in|i belong to|my hometown is)\b/i },
    { id: "birthday", category: "personal", value: "high", re: /\bmy birthday\b|\bmy anniversary\b/i },
    { id: "people", category: "personal", value: "high", re: /\bmy (mother|father|mom|dad|mum|brother|sister|friend|dog|cat|son|daughter|wife|husband|teacher|school|college|village|town)\b/i },
    { id: "constraint", category: "constraint", value: "high", re: /\b(i am (allergic|diabetic|asthmatic|vegetarian|vegan)|allergic to|i can(not|'t) (eat|drink|sit|stand|walk|afford|study|work|travel))\b/i },
    { id: "goal", category: "goal", value: "high", re: /\b(my (goal|aim|dream|ambition|target) is|i want to (become|be|get|score|crack|pass|learn|build|finish)|i am aiming (to|for)|my long[- ]term)\b/i },
    { id: "commitment", category: "commitment", value: "high", re: /\b(i (promise|commit|have decided|decided to|will always|am going to keep))\b/i },
    { id: "dislike", category: "preference", value: "medium", re: /\bi (hate|dislike|avoid|can(not|'t) stand|don'?t like|do not like)\b/i },
    { id: "like", category: "preference", value: "medium", re: /\b(i (prefer|like|love|enjoy|fancy)|my (favourite|favorite))\b/i },
    { id: "answer-style", category: "preference", value: "medium", re: /\b(short|brief|concise|detailed|long|simple|step[- ]by[- ]step)\b[^.]{0,30}\b(answers?|explanations?|replies|notes)\b|\b(answers?|explanations?|replies|notes)\b[^.]{0,30}\b(short|brief|concise|detailed|long)\b/i },
    { id: "study-pattern", category: "study", value: "medium", re: /\bi (always |usually |normally |often |never )?(study|studies|studied|revise|practise|practice|read|solve|write|do homework)\b[^.]{0,60}\b(in the (morning|evening|afternoon|night)|every|before|after|daily|weekly|at \d)/i },
    { id: "habit", category: "habit", value: "medium", re: /\bi (always|usually|normally|often|never|rarely|seldom)\b|\bevery (day|morning|evening|night|week|month)\b|\bdaily\b/i }
  ];

  /* Polarity lexicon for contradiction detection. A contradiction is only ever
     FLAGGED for the user to decide — never resolved by the layer. */
  var POLARITY = [
    { dim: "attitude", pos: /\b(prefer|like|love|enjoy|favourite|favorite|want|always|usually)\b/i, neg: /\b(hate|dislike|avoid|never|don'?t like|do not like|can(not|'t) stand)\b/i },
    { dim: "answer-length", pos: /\b(short|brief|concise|terse|one line)\b/i, neg: /\b(long|detailed|verbose|thorough|elaborate|in depth)\b/i },
    { dim: "time-of-day", pos: /\b(morning)\b/i, neg: /\b(evening|night)\b/i },
    { dim: "diet", pos: /\b(vegetarian|vegan)\b/i, neg: /\b(non[- ]?vegetarian|meat|chicken|mutton|fish)\b/i },
    { dim: "frequency", pos: /\b(always|daily|every day|usually)\b/i, neg: /\b(never|rarely|seldom)\b/i }
  ];

  /* Sentence splitter written by hand: no lookbehind, no ES2015+ syntax, so it
     still parses on old browsers. Decimal numbers ("2.5") are not split. */
  function sentences(text) {
    var t = str(text).replace(/[\n\r\t]+/g, " ").replace(/\s*;\s*/g, ". ");
    var out = [], cur = "";
    for (var i = 0; i < t.length; i++) {
      var ch = t.charAt(i);
      cur += ch;
      if (ch === "." || ch === "!" || ch === "?") {
        var prev = i > 0 ? t.charAt(i - 1) : "";
        var next = t.charAt(i + 1);
        var decimal = ch === "." && /[0-9]/.test(prev) && /[0-9]/.test(next);
        if (!decimal && (next === "" || /\s/.test(next))) { out.push(cur); cur = ""; }
      }
    }
    if (cur) out.push(cur);
    var res = [];
    for (var j = 0; j < out.length; j++) {
      var s = out[j].replace(/\s+/g, " ").trim();
      if (s.length > 1) res.push(s);
    }
    return res;
  }

  /* content tokens, reusing the 8A stopword lists (retrieval scoring untouched) */
  /* Minimal suffix stemmer (ES5, no libraries). It only has to make
     prefers/prefer, answers/answer and detailed/detail compare equal so that
     duplicate and contradiction detection is not defeated by inflection. */
  function stem(w) {
    w = lower(str(w));
    if (w.length > 4) {
      if (/ies$/.test(w)) return w.slice(0, -3) + "y";
      if (/(ses|xes|ches|shes)$/.test(w)) return w.slice(0, -2);
      if (/s$/.test(w) && !/(ss|us)$/.test(w)) return w.slice(0, -1);
      if (/ing$/.test(w)) return w.slice(0, -3);
      if (/ed$/.test(w) && w.length > 5) return w.slice(0, -2);
    }
    return w;
  }

  /* Words that carry no meaning for memory comparison. Existing memories in
     this app are conventionally written as "user ...", so "user" and the
     provenance verb would otherwise inflate every similarity ratio. */
  var MEMORY_STOP = {};
  (function () {
    var w = "user stated states says said statement something anything".split(" ");
    for (var i = 0; i < w.length; i++) MEMORY_STOP[w[i]] = 1;
  })();

  function contentTokens(text) {
    var raw = lower(str(text)).split(/[^a-z0-9']+/), out = [], seen = [];
    for (var i = 0; i < raw.length; i++) {
      var w = raw[i];
      if (!w || w.length < 3 || STOP[w] || TOPIC_STOP[w] || MEMORY_STOP[w]) continue;
      w = stem(w);
      if (w.length < 3 || STOP[w] || TOPIC_STOP[w] || MEMORY_STOP[w]) continue;
      if (seen.indexOf(w) < 0) { seen.push(w); out.push(w); }
    }
    return out;
  }

  function sharedTokens(a, b) {
    var ta = contentTokens(a), tb = contentTokens(b), n = 0;
    for (var i = 0; i < ta.length; i++) if (tb.indexOf(ta[i]) >= 0) n++;
    return n;
  }

  /* similarity 0..1 over content tokens; 1 = same words */
  function similarity(a, b) {
    var ta = contentTokens(a), tb = contentTokens(b);
    if (!ta.length || !tb.length) return 0;
    var n = sharedTokens(a, b);
    return n / Math.min(ta.length, tb.length);
  }

  /* A duplicate is the same statement said again. Comparison uses the user's
     literal sentence, never the "user stated:" wrapper, so the wrapper's own
     words cannot inflate the ratio. */
  function isDuplicate(a, b) { return similarity(a, b) >= 0.8; }

  /* A contradiction is the SAME subject with OPPOSED polarity. It is only ever
     flagged: the user decides which statement is true, and the candidate is
     still emitted so they can approve, edit or reject it. */
  function findConflict(quoteText, own) {
    var ct = polarityTags(quoteText);
    if (!ct.length) return null;
    for (var e = 0; e < own.length; e++) {
      if (sharedTokens(quoteText, own[e].text) < 2) continue;
      var et = polarityTags(own[e].text);
      for (var x = 0; x < ct.length; x++) {
        for (var y = 0; y < et.length; y++) {
          if (ct[x].dim === et[y].dim && ct[x].sign !== et[y].sign) {
            return { existingMemory: own[e].text, existingCategory: own[e].category, dimension: ct[x].dim };
          }
        }
      }
    }
    return null;
  }

  function polarityTags(text) {
    var out = [];
    for (var i = 0; i < POLARITY.length; i++) {
      var p = POLARITY[i];
      if (p.pos.test(str(text))) out.push({ dim: p.dim, sign: "positive" });
      if (p.neg.test(str(text))) out.push({ dim: p.dim, sign: "negative" });
    }
    return out;
  }

  /* The memory text is the user's own sentence, verbatim, with its provenance
     stated. Nothing is paraphrased, so nothing can be invented. */
  function memoryText(sentence) {
    return 'user stated: "' + str(sentence).replace(/\s+/g, " ").trim().slice(0, 240) + '"';
  }

  /* Marker text must survive the UI harvest regex /\[memory:\s*([^\]]+)\]/g:
     no square brackets, no newlines, no marker nesting. */
  function sanitizeMarker(text) {
    var t = str(text).replace(/[\[\]]/g, "").replace(/[\n\r\t]+/g, " ").replace(/\s+/g, " ").trim();
    t = t.replace(/\[memory:/gi, "memory:");
    return t.slice(0, 300);
  }

  function markersOf(scan) {
    var out = [];
    if (!scan || !scan.candidates) return out;
    for (var i = 0; i < scan.candidates.length; i++) out.push("[memory: " + sanitizeMarker(scan.candidates[i].text) + "]");
    return out;
  }

  /* The agent's OWN approved store, with a hard per-agent filter. Falls back to
     the engine-bounded context when no state was supplied. Never returns
     another agent's memory — there is no code path that reads one. */
  function ownApproved(state, agentId, ctx) {
    var out = [], i;
    if (state && typeof state === "object" && state.memories && typeof state.memories.length === "number") {
      for (i = 0; i < state.memories.length; i++) {
        var mem = state.memories[i];
        if (!mem || str(mem.agent) !== str(agentId)) continue;
        out.push({ id: str(mem.id), text: str(mem.text), category: str(mem.category) || "general", agent: str(mem.agent) });
      }
      return out;
    }
    if (ctx && ctx.memories) for (i = 0; i < ctx.memories.length; i++) {
      out.push({ id: "", text: str(ctx.memories[i].text), category: str(ctx.memories[i].category) || "general", agent: str(agentId) });
    }
    return out;
  }

  function pendingFor(state, agentId) {
    var out = [];
    if (!state || typeof state !== "object" || !state.proposals) return out;
    for (var i = 0; i < state.proposals.length; i++) {
      var p = state.proposals[i];
      if (!p || str(p.agent) !== str(agentId) || str(p.status) !== "pending") continue;
      out.push({ id: str(p.id), text: str(p.text), category: str(p.category) || "general", agent: str(p.agent) });
    }
    return out;
  }

  /* scanMemories(request, ctx, directives, state) -> the full memory scan. */
  function scanMemories(request, ctx, directives, state) {
    ctx = ctx || retrieve(request);
    var agentId = str(ctx.agentId);
    var own = ownApproved(state, agentId, ctx);
    var pending = pendingFor(state, agentId);

    /* literal sources ONLY: this message, then earlier user messages */
    var sources = [];
    if (str(ctx.userText).trim()) sources.push({ text: str(ctx.userText), origin: "this message" });
    var earlier = [];
    for (var i = 0; i < ctx.relevantHistory.length; i++) if (ctx.relevantHistory[i].kind === "user-fact") earlier.push(str(ctx.relevantHistory[i].content));
    earlier = earlier.slice(-5);
    for (var j = 0; j < earlier.length; j++) {
      if (!earlier[j].trim() || earlier[j].trim() === str(ctx.userText).trim()) continue;
      sources.push({ text: earlier[j], origin: "earlier message" });
    }

    var candidates = [], skipped = [], duplicates = [], contradictions = [];
    var order = 0;
    for (var s = 0; s < sources.length; s++) {
      var sents = sentences(sources[s].text);
      for (var k = 0; k < sents.length; k++) {
        var sent = sents[k];
        var origin = sources[s].origin;
        order++;
        /* rule 9 first: speculative wording is an assumption, never a fact */
        if (SPECULATIVE_RE.test(sent)) {
          skipped.push({ sentence: sent, origin: origin, reason: "speculative wording — an assumption, not an established fact" });
          continue;
        }
        if (TEMPORARY_RE.test(sent)) {
          skipped.push({ sentence: sent, origin: origin, reason: "temporary information, not durable" });
          continue;
        }
        var rule = null;
        for (var rr = 0; rr < DURABLE_RULES.length; rr++) if (DURABLE_RULES[rr].re.test(sent)) { rule = DURABLE_RULES[rr]; break; }
        if (!rule) continue;                       /* nothing durable detected */
        var text = memoryText(sent);
        if (MEMORY_CATEGORIES.indexOf(rule.category) < 0) rule = { id: rule.id, category: "general", value: rule.value, re: rule.re };
        var cand = {
          text: text, category: rule.category, value: rule.value, rule: rule.id,
          sourceQuote: sent, origin: origin, agentId: agentId, order: order,
          kind: "candidate-memory", provenance: "user-stated (verbatim)"
        };
        /* a contradiction is never a duplicate — check it first */
        cand.conflict = findConflict(sent, own);
        if (!cand.conflict) {
          var inBatch = false;
          for (var b = 0; b < candidates.length; b++) if (isDuplicate(candidates[b].sourceQuote, sent)) inBatch = true;
          if (inBatch) { duplicates.push({ text: cand.text, sourceQuote: sent, duplicateOf: "another statement in this same turn" }); continue; }
          var dup = null;
          for (var o = 0; o < own.length; o++) if (isDuplicate(own[o].text, sent)) { dup = { text: own[o].text, category: own[o].category, sourceQuote: sent, duplicateOf: "an approved memory this agent already has" }; break; }
          if (!dup) for (var pp = 0; pp < pending.length; pp++) if (isDuplicate(pending[pp].text, sent)) { dup = { text: pending[pp].text, sourceQuote: sent, duplicateOf: "a proposal already waiting for your approval" }; break; }
          if (dup) { duplicates.push(dup); continue; }
        }
        candidates.push(cand);
      }
    }

    /* report the flagged contradictions of the candidates that survived the cap */
    for (var c = 0; c < candidates.length; c++) {
      if (!candidates[c].conflict) continue;
      contradictions.push({
        candidate: candidates[c].text, existingMemory: candidates[c].conflict.existingMemory,
        existingCategory: candidates[c].conflict.existingCategory, dimension: candidates[c].conflict.dimension,
        resolution: "needs-user-decision",
        note: "Nothing was changed and nothing will be saved; you decide which statement is true."
      });
    }

    /* deterministic cap: value first, then the order the user said it */
    candidates.sort(function (a, b) {
      var va = VALUE_RANK[a.value] === undefined ? 3 : VALUE_RANK[a.value];
      var vb = VALUE_RANK[b.value] === undefined ? 3 : VALUE_RANK[b.value];
      return va - vb || a.order - b.order || (a.text < b.text ? -1 : 1);
    });
    var overflow = candidates.slice(MAX_CANDIDATES);
    candidates = candidates.slice(0, MAX_CANDIDATES);
    for (var z = 0; z < overflow.length; z++) skipped.push({ sentence: overflow[z].sourceQuote, origin: overflow[z].origin, reason: "candidate limit for one turn (" + MAX_CANDIDATES + ") — say it again next turn if it matters" });

    return {
      agentId: agentId,
      candidates: candidates,
      skipped: skipped,
      duplicates: duplicates,
      contradictions: contradictions,
      markers: markersOf({ candidates: candidates }),
      sourcesScanned: sources.length,
      ownStoreSize: own.length,
      pendingSize: pending.length,
      savedAutomatically: 0                     /* always zero: the layer cannot write */
    };
  }

  /* The reply section. Markers are the only machine-readable part; everything
     else is plain explanation for the user, who stays in control. */
  function memoryLines(scan, verbosity) {
    var L = [], i;
    if (!scan) return L;
    if (!scan.candidates.length && !scan.contradictions.length && verbosity === "brief") return L;
    if (scan.candidates.length) {
      L.push("");
      L.push("Memory candidates — I cannot save anything myself. Approve, edit or reject each one in the Memory Manager; nothing is stored until you approve:");
      for (i = 0; i < scan.candidates.length; i++) {
        var c = scan.candidates[i];
        if (verbosity !== "brief") L.push("- suggested category: " + c.category + " | durability: durable | from " + c.origin + ": " + quote(c.sourceQuote));
        L.push("  [memory: " + sanitizeMarker(c.text) + "]");
      }
    }
    for (i = 0; i < scan.contradictions.length; i++) {
      var k = scan.contradictions[i];
      L.push("");
      L.push("Possible contradiction (" + k.dimension + ") — you decide: your approved memory says " + quote(k.existingMemory) + ", while this statement says the opposite. " + k.note);
    }
    if (verbosity !== "brief") {
      for (i = 0; i < scan.duplicates.length; i++) L.push("Not proposed (duplicate of " + scan.duplicates[i].duplicateOf + "): " + quote(scan.duplicates[i].sourceQuote));
      for (i = 0; i < scan.skipped.length && i < 3; i++) L.push("Not proposed (" + scan.skipped[i].reason + "): " + quote(scan.skipped[i].sentence));
    }
    return L;
  }

  /* =============================================== 5. provider wiring (8B)
     The engine exports its provider registry BY REFERENCE and resolves it
     dynamically (max.js providerOf / normalize), so registering here needs
     no change to max.js at all. The local provider needs no configuration,
     no key and no network: it runs entirely on this device. */

  function makeProvider() {
    return {
      id: "local",
      label: "On-device rule-based prototype (no external AI)",
      generative: false,
      configured: function () { return true; },        /* nothing to configure */
      send: function (request, cfg, state) {
        try {
          var out = replyFor(request, state);
          return Promise.resolve({ ok: true, text: out.text });
        } catch (e) {
          return Promise.resolve({ ok: false, error: "rule-based prototype failed: " + str(e && e.message || e) });
        }
      }
    };
  }

  function register(engine) {
    var e = engine || (typeof window !== "undefined" ? window.MAX : null);
    if (!e || typeof e !== "object" || !e.providers || typeof e.providers !== "object") return { ok: false, why: "engine-not-found" };
    if (e.providers.local) return { ok: true, already: true, id: "local" };
    e.providers.local = makeProvider();
    return { ok: true, already: false, id: "local" };
  }

  /* Auto-register when this file is loaded after max.js in a browser. It is
     guarded and never throws: without the engine the layer stays inert. */
  try {
    if (typeof window !== "undefined" && window.MAX && window.MAX.providers) register(window.MAX);
  } catch (e) { }

  return {
    VERSION: VERSION,
    markers: { MEM_HEADER: MEM_HEADER, MEM_NONE: MEM_NONE, TRACKER_HEADER: TRACKER_HEADER },
    ACCURACY_RULES: ACCURACY_RULES, DISCLAIMER: DISCLAIMER, INTENT_RULES: INTENT_RULES,
    tokenize: tokenize, splitList: splitList, overlap: overlap,
    interpret: interpret, directiveLines: directiveLines,
    parseMemoryBlock: parseMemoryBlock, parseTrackerBlock: parseTrackerBlock,
    retrieve: retrieve,
    /* 8B */
    classifyIntent: classifyIntent, topicsOf: topicsOf, flattenTracker: flattenTracker,
    agentConfigOf: agentConfigOf, reason: reason, categoriesOf: categoriesOf,
    generators: generators, generate: generate, replyFor: replyFor,
    PROVIDER_ID: "local", makeProvider: makeProvider, register: register,
    /* 8C */
    MEMORY_CATEGORIES: MEMORY_CATEGORIES, MAX_CANDIDATES: MAX_CANDIDATES,
    sentences: sentences, stem: stem, contentTokens: contentTokens, sharedTokens: sharedTokens,
    similarity: similarity, isDuplicate: isDuplicate, findConflict: findConflict,
    polarityTags: polarityTags, memoryText: memoryText,
    sanitizeMarker: sanitizeMarker, markersOf: markersOf, memoryLines: memoryLines,
    ownApproved: ownApproved, pendingFor: pendingFor, scanMemories: scanMemories
  };
})();
