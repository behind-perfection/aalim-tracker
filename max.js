/* PROJECT MAX — core engine.
   Two independently configurable AI agents (slots "past" and "future") and
   one human decision-maker. STRUCTURE ONLY: personalities are configuration
   data edited in the app's Agent Settings — nothing about a character is
   hardcoded here. The only engine-level constants are the interaction rules
   (section 8 of the spec): the user always initiates, the user chooses who
   replies, agents never initiate, never interrupt, never talk to each other
   autonomously, never impersonate one another, and no memory is ever stored
   without explicit user approval.

   Style: ES5 (old-machine friendly), zero DOM access, zero timers, and zero
   network access except inside the explicitly user-configured provider
   transport. All functions are pure over the MAX state object `m` unless
   documented otherwise; persistence is a thin separate layer. */
var MAX = (function () {
  "use strict";

  var VERSION = 1;
  var STORAGE_KEY = "aalimTrackerMaxV1";
  var AGENT_IDS = ["past", "future"];

  /* ------------------------------------------------------------- utilities */
  function now() { return Date.now(); }
  function uid(prefix) {
    return prefix + "-" + now().toString(36) + "-" + Math.floor(Math.random() * 1e9).toString(36);
  }
  function str(v) { return typeof v === "string" ? v : (v === null || v === undefined ? "" : String(v)); }
  function int(v) { var n = parseInt(v, 10); return isFinite(n) ? n : 0; }
  function bool(v, d) { return typeof v === "boolean" ? v : !!d; }
  function arr(v) { return Object.prototype.toString.call(v) === "[object Array]" ? v : []; }
  function obj(v) { return v && typeof v === "object" && Object.prototype.toString.call(v) !== "[object Array]" ? v : {}; }
  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function byId(list, id) {
    for (var i = 0; i < list.length; i++) if (list[i] && list[i].id === id) return list[i];
    return null;
  }

  /* ------------------------------------------------- configuration schema */
  /* Every field is user-editable data. Defaults are empty/neutral: an
     unconfigured agent has NO personality until the user writes one. */
  var CONFIG_GROUPS = [
    { id: "identity", label: "Identity", fields: [
      ["name", "Agent name"], ["description", "Description"], ["identity", "Identity"],
      ["role", "Role"], ["background", "Background"], ["selfConcept", "Self-concept"]] },
    { id: "personality", label: "Personality", fields: [
      ["traits", "Personality traits"], ["temperament", "Temperament"], ["attitude", "Attitude"],
      ["emotional", "Emotional tendencies"], ["confidence", "Confidence"], ["optimism", "Optimism"],
      ["ambition", "Ambition"], ["curiosity", "Curiosity"], ["patience", "Patience"]] },
    { id: "intellect", label: "Intellectual characteristics", fields: [
      ["reasoning", "Reasoning preferences"], ["problemSolving", "Problem-solving approach"],
      ["learning", "Learning orientation"], ["creativity", "Creativity"],
      ["criticalThinking", "Critical thinking"], ["interests", "Areas of interest"],
      ["knowledgePriorities", "Knowledge priorities"]] },
    { id: "communication", label: "Communication", fields: [
      ["vocabulary", "Vocabulary level"], ["responseLength", "Response length"], ["tone", "Tone"],
      ["directness", "Directness"], ["humour", "Humour"], ["questioning", "Questioning style"],
      ["disagreement", "Disagreement style"], ["explanation", "Explanation style"]] },
    { id: "principles", label: "Principles", fields: [
      ["values", "Core values"], ["beliefs", "Beliefs"], ["ethics", "Ethical principles"],
      ["priorities", "Priorities"], ["rules", "Rules"], ["boundaries", "Boundaries"]] },
    { id: "motivations", label: "Motivations", fields: [
      ["goals", "Goals"], ["longTerm", "Long-term objectives"], ["shortTerm", "Short-term objectives"],
      ["motivations", "Motivations"], ["desiredOutcomes", "Desired outcomes"]] },
    { id: "behaviour", label: "Behaviour", fields: [
      ["onSuccess", "Responds to success"], ["onFailure", "Responds to failure"],
      ["challenge", "Challenges the user"], ["uncertainty", "Handles uncertainty"],
      ["disagreement", "Handles disagreement"], ["excuses", "Responds to excuses"],
      ["adaptation", "Adapts to changing circumstances"]] },
    { id: "memoryPrefs", label: "Memory preferences", fields: [
      ["relevant", "Which memories are relevant"], ["prioritise", "Information to prioritise"],
      ["categories", "Memory categories (comma-separated filter)"], ["retention", "Retention preferences"]] }
  ];

  function defaultConfig(slot) {
    var cfg = {};
    for (var g = 0; g < CONFIG_GROUPS.length; g++) {
      var grp = {};
      for (var f = 0; f < CONFIG_GROUPS[g].fields.length; f++) grp[CONFIG_GROUPS[g].fields[f][0]] = "";
      cfg[CONFIG_GROUPS[g].id] = grp;
    }
    cfg.identity.name = slot === "future" ? "Future Max" : "Past Max";
    cfg.identity.description = "Agent slot — this agent's nature is not configured yet. Edit every field in Agent Settings.";
    return cfg;
  }

  function normalizeConfig(x, slot) {
    x = obj(x);
    var cfg = defaultConfig(slot);
    for (var g = 0; g < CONFIG_GROUPS.length; g++) {
      var gid = CONFIG_GROUPS[g].id, src = obj(x[gid]);
      for (var f = 0; f < CONFIG_GROUPS[g].fields.length; f++) {
        var fid = CONFIG_GROUPS[g].fields[f][0];
        if (has(src, fid)) cfg[gid][fid] = str(src[fid]).slice(0, 4000);
      }
    }
    /* the name may be edited, but it is always a non-empty string */
    if (!cfg.identity.name) cfg.identity.name = slot === "future" ? "Future Max" : "Past Max";
    return cfg;
  }

  /* ------------------------------------------------------------ data model */
  function defaultProviders() {
    return {
      none: {},
      openai: { baseUrl: "", model: "", apiKey: "", enabled: false }
    };
  }

  function defaultState() {
    return {
      version: VERSION,
      agents: {
        past: { id: "past", config: defaultConfig("past"), configVersion: 1 },
        future: { id: "future", config: defaultConfig("future"), configVersion: 1 }
      },
      conversations: [],
      memories: [],        /* APPROVED memories only: {id, agent, text, category, createdAt, updatedAt, source} */
      proposals: [],       /* {id, agent, text, category, createdAt, status, resolution} */
      prefs: {
        respondMode: "both",            /* "past" | "future" | "both" — the user's default choice */
        secondSeesFirst: true,          /* in "both" mode, may the second agent see the first reply? */
        historyLimit: 30,               /* shared-history messages sent as context */
        memoryLimit: 20,                /* approved memories sent as context */
        providerId: "none",             /* which AI provider generates replies ("none" = not connected) */
        trackerAccess: { study: false, homework: false, goals: false, economy: false }
      },
      providers: defaultProviders(),
      evolution: []        /* append-only: {id, at, type, agent, summary, snapshot} */
    };
  }

  function normalizeMessage(x) {
    x = obj(x);
    var role = x.role === "agent" ? "agent" : "user";
    var agent = role === "agent" && (x.agent === "past" || x.agent === "future") ? x.agent : null;
    return {
      id: str(x.id) || uid("msg"),
      role: role,
      agent: agent,
      text: str(x.text).slice(0, 20000),
      createdAt: int(x.createdAt) || now(),
      meta: obj(x.meta)
    };
  }

  function normalizeConversation(x) {
    x = obj(x);
    var seen = {}, msgs = [], raw = arr(x.messages);
    for (var i = 0; i < raw.length; i++) {
      var msg = normalizeMessage(raw[i]);
      if (seen[msg.id]) msg.id = uid("msg");   /* duplicate ids get fresh ones — history is never dropped */
      seen[msg.id] = 1;
      msgs.push(msg);
    }
    msgs.sort(function (a, b) { return a.createdAt - b.createdAt; });
    return {
      id: str(x.id) || uid("conv"),
      title: str(x.title).slice(0, 120) || "Conversation",
      createdAt: int(x.createdAt) || now(),
      updatedAt: int(x.updatedAt) || (msgs.length ? msgs[msgs.length - 1].createdAt : now()),
      archived: bool(x.archived, false),
      messages: msgs
    };
  }

  function normalizeMemory(x) {
    x = obj(x);
    var agent = x.agent === "future" ? "future" : "past";
    return {
      id: str(x.id) || uid("mem"),
      agent: agent,
      text: str(x.text).slice(0, 4000),
      category: str(x.category).slice(0, 60),
      createdAt: int(x.createdAt) || now(),
      updatedAt: int(x.updatedAt) || int(x.createdAt) || now(),
      source: x.source === "user" ? "user" : "proposal"
    };
  }

  function normalizeProposal(x) {
    x = obj(x);
    var st = x.status === "approved" || x.status === "rejected" ? x.status : "pending";
    return {
      id: str(x.id) || uid("prop"),
      agent: x.agent === "future" ? "future" : "past",
      text: str(x.text).slice(0, 4000),
      category: str(x.category).slice(0, 60),
      createdAt: int(x.createdAt) || now(),
      status: st,
      resolution: obj(x.resolution)
    };
  }

  function normalizeEvent(x) {
    x = obj(x);
    var type = { config: 1, memory: 1, milestone: 1, conversation: 1, system: 1 }[x.type] ? x.type : "system";
    return {
      id: str(x.id) || uid("evt"),
      at: int(x.at) || now(),
      type: type,
      agent: x.agent === "past" || x.agent === "future" ? x.agent : null,
      summary: str(x.summary).slice(0, 500),
      snapshot: x.snapshot === undefined ? null : x.snapshot
    };
  }

  function normalize(x) {
    var d = defaultState();
    x = obj(x);
    var out = { version: VERSION, agents: {}, conversations: [], memories: [], proposals: [], prefs: d.prefs, providers: d.providers, evolution: [] };

    var ag = obj(x.agents);
    for (var i = 0; i < AGENT_IDS.length; i++) {
      var id = AGENT_IDS[i], a = obj(ag[id]);
      out.agents[id] = {
        id: id,
        config: normalizeConfig(a.config, id),
        configVersion: Math.max(1, int(a.configVersion) || 1)
      };
    }

    var seenC = {}, convs = arr(x.conversations);
    for (var c = 0; c < convs.length; c++) {
      var conv = normalizeConversation(convs[c]);
      if (seenC[conv.id]) conv.id = uid("conv");
      seenC[conv.id] = 1;
      out.conversations.push(conv);
    }

    var seenM = {}, mems = arr(x.memories);
    for (var mm = 0; mm < mems.length; mm++) {
      var mem = normalizeMemory(mems[mm]);
      if (!mem.text) continue;                        /* empty memories are noise, not data */
      if (seenM[mem.id]) mem.id = uid("mem");
      seenM[mem.id] = 1;
      out.memories.push(mem);
    }

    var seenP = {}, props = arr(x.proposals);
    for (var p = 0; p < props.length; p++) {
      var pr = normalizeProposal(props[p]);
      if (!pr.text) continue;
      if (seenP[pr.id]) pr.id = uid("prop");
      seenP[pr.id] = 1;
      out.proposals.push(pr);
    }

    var pf = obj(x.prefs);
    out.prefs = {
      respondMode: pf.respondMode === "past" || pf.respondMode === "future" ? pf.respondMode : "both",
      secondSeesFirst: bool(pf.secondSeesFirst, true),
      historyLimit: Math.min(200, Math.max(1, int(pf.historyLimit) || 30)),
      memoryLimit: Math.min(100, Math.max(1, int(pf.memoryLimit) || 20)),
      providerId: (typeof pf.providerId === "string" && pf.providerId && providers[pf.providerId]) ? pf.providerId : "none",
      trackerAccess: {
        study: bool(obj(pf.trackerAccess).study, false),
        homework: bool(obj(pf.trackerAccess).homework, false),
        goals: bool(obj(pf.trackerAccess).goals, false),
        economy: bool(obj(pf.trackerAccess).economy, false)
      }
    };

    var pv = obj(x.providers), po = obj(pv.openai);
    out.providers = {
      none: {},
      openai: {
        baseUrl: str(po.baseUrl).slice(0, 400),
        model: str(po.model).slice(0, 120),
        apiKey: str(po.apiKey).slice(0, 400),
        enabled: bool(po.enabled, false)
      }
    };

    var seenE = {}, evs = arr(x.evolution);
    for (var e = 0; e < evs.length; e++) {
      var ev = normalizeEvent(evs[e]);
      if (seenE[ev.id]) ev.id = uid("evt");
      seenE[ev.id] = 1;
      out.evolution.push(ev);
    }
    out.evolution.sort(function (a, b) { return a.at - b.at; });
    return out;
  }

  /* ------------------------------------------------------ storage layer */
  /* Own namespace. Corrupt data is QUARANTINED, never overwritten or lost.
     persist() returns false on any failure — the UI must surface it. */
  function storage() { try { return window.localStorage; } catch (e) { return null; } }

  function load() {
    var ls = storage();
    if (!ls) return { state: defaultState(), recovered: false, unavailable: true };
    var raw = null;
    try { raw = ls.getItem(STORAGE_KEY); } catch (e) { return { state: defaultState(), recovered: false, unavailable: true }; }
    if (raw === null || raw === undefined || raw === "") return { state: defaultState(), recovered: false, unavailable: false };
    try {
      return { state: normalize(JSON.parse(raw)), recovered: false, unavailable: false };
    } catch (e) {
      try { ls.setItem(STORAGE_KEY + "_corrupt_" + now(), raw); } catch (e2) { /* best effort — the corrupt copy is preserved if at all possible */ }
      return { state: defaultState(), recovered: true, unavailable: false };
    }
  }

  function persist(m) {
    var ls = storage();
    if (!ls) return false;
    try { ls.setItem(STORAGE_KEY, JSON.stringify(normalize(m))); return true; }
    catch (e) { return false; }
  }

  function storageInfo() {
    var ls = storage();
    var bytes = 0, corrupt = 0;
    if (ls) {
      try { var raw = ls.getItem(STORAGE_KEY); bytes = raw ? raw.length : 0; } catch (e) { }
      try {
        for (var i = 0; i < ls.length; i++) {
          var k = ls.key(i);
          if (k && k.indexOf(STORAGE_KEY + "_corrupt_") === 0) corrupt++;
        }
      } catch (e) { }
    }
    return { key: STORAGE_KEY, bytes: bytes, corruptCopies: corrupt };
  }

  function deleteAll() {
    var ls = storage();
    if (!ls) return false;
    try {
      var doomed = [];
      for (var i = 0; i < ls.length; i++) {
        var k = ls.key(i);
        if (k && (k === STORAGE_KEY || k.indexOf(STORAGE_KEY + "_corrupt_") === 0)) doomed.push(k);
      }
      for (var j = 0; j < doomed.length; j++) ls.removeItem(doomed[j]);
      return true;
    } catch (e) { return false; }
  }

  /* --------------------------------------------------- conversations (2A) */
  function createConversation(m, title) {
    var conv = normalizeConversation({ id: uid("conv"), title: str(title).slice(0, 120) || "New conversation", createdAt: now() });
    m.conversations.push(conv);
    logEvent(m, "conversation", "Conversation created: " + conv.title, null, null);
    return conv;
  }
  function listConversations(m, opts) {
    opts = obj(opts);
    var q = str(opts.q).toLowerCase();
    return m.conversations.filter(function (c) {
      if (!opts.includeArchived && c.archived) return false;
      if (!q) return true;
      if (c.title.toLowerCase().indexOf(q) >= 0) return true;
      for (var i = 0; i < c.messages.length; i++) if (c.messages[i].text.toLowerCase().indexOf(q) >= 0) return true;
      return false;
    }).sort(function (a, b) { return b.updatedAt - a.updatedAt; });
  }
  function getConversation(m, id) { return byId(m.conversations, id); }
  function renameConversation(m, id, title) {
    var c = getConversation(m, id); if (!c) return false;
    var t = str(title).trim().slice(0, 120);
    c.title = t || c.title; return true;
  }
  function setArchived(m, id, archived) {
    var c = getConversation(m, id); if (!c) return false;
    c.archived = !!archived; return true;
  }
  /* Deletion is permanent; the UI layer owns the confirmation dialog. */
  function deleteConversation(m, id) {
    for (var i = 0; i < m.conversations.length; i++) {
      if (m.conversations[i].id === id) {
        var t = m.conversations[i].title;
        m.conversations.splice(i, 1);
        logEvent(m, "conversation", "Conversation deleted: " + t, null, null);
        return true;
      }
    }
    return false;
  }
  function addMessage(m, convId, msg) {
    var c = getConversation(m, convId); if (!c) return null;
    var nm = normalizeMessage(msg);
    c.messages.push(nm);
    c.messages.sort(function (a, b) { return a.createdAt - b.createdAt; });
    c.updatedAt = now();
    return nm;
  }

  /* -------------------------------------------------- context manager (2C) */
  /* Injected by the host app: function(prefs.trackerAccess) -> object|null.
     The engine never touches tracker state directly. */
  var trackerBridge = null;
  function setTrackerBridge(fn) { trackerBridge = typeof fn === "function" ? fn : null; }

  function systemPrompt(m, agentId) {
    var cfg = m.agents[agentId].config;
    var other = agentId === "past" ? "future" : "past";
    var otherName = m.agents[other].config.identity.name || (other === "future" ? "Future Max" : "Past Max");
    var name = cfg.identity.name;
    var parts = [];
    var LINES = {
      identity: [["name", null], ["description", "Description"], ["identity", "Identity"], ["role", "Role"], ["background", "Background"], ["selfConcept", "Self-concept"]],
      personality: [["traits", "Personality traits"], ["temperament", "Temperament"], ["attitude", "Attitude"], ["emotional", "Emotional tendencies"], ["confidence", "Confidence"], ["optimism", "Optimism"], ["ambition", "Ambition"], ["curiosity", "Curiosity"], ["patience", "Patience"]],
      intellect: [["reasoning", "Reasoning preferences"], ["problemSolving", "Problem-solving approach"], ["learning", "Learning orientation"], ["creativity", "Creativity"], ["criticalThinking", "Critical thinking"], ["interests", "Areas of interest"], ["knowledgePriorities", "Knowledge priorities"]],
      communication: [["vocabulary", "Vocabulary level"], ["responseLength", "Response length"], ["tone", "Tone"], ["directness", "Directness"], ["humour", "Humour"], ["questioning", "Questioning style"], ["disagreement", "Disagreement style"], ["explanation", "Explanation style"]],
      principles: [["values", "Core values"], ["beliefs", "Beliefs"], ["ethics", "Ethical principles"], ["priorities", "Priorities"], ["rules", "Rules"], ["boundaries", "Boundaries"]],
      motivations: [["goals", "Goals"], ["longTerm", "Long-term objectives"], ["shortTerm", "Short-term objectives"], ["motivations", "Motivations"], ["desiredOutcomes", "Desired outcomes"]],
      behaviour: [["onSuccess", "When the user succeeds"], ["onFailure", "When the user fails"], ["challenge", "Challenging the user"], ["uncertainty", "Handling uncertainty"], ["disagreement", "Handling disagreement"], ["excuses", "Responding to excuses"], ["adaptation", "Adapting to change"]],
      memoryPrefs: [["relevant", "Relevant memories"], ["prioritise", "Prioritise"], ["retention", "Retention preferences"]]
    };
    var defDesc = defaultConfig(agentId).identity.description;
    for (var gid in LINES) {
      if (!has(LINES, gid)) continue;
      for (var i = 0; i < LINES[gid].length; i++) {
        var fid = LINES[gid][i][0], label = LINES[gid][i][1];
        if (fid === "name" || fid === "description") continue;
        var v = str(cfg[gid] && cfg[gid][fid]);
        if (v) parts.push((label ? label + ": " : "") + v);
      }
    }
    var configured = parts.length > 0;
    var desc = str(cfg.identity.description);
    if (desc && desc !== defDesc) parts.unshift("Description: " + desc);
    var head = "You are \"" + name + "\", one of exactly two agents in Project MAX.";
    if (!configured) {
      parts.push("This agent's personality has NOT been configured yet. Respond plainly and neutrally, and remind the user once that your nature can be defined in Agent Settings. Do not invent a personality.");
    }
    var rules = [
      "Framework rules (fixed, not personality):",
      "- The human user is the central decision-maker and has final authority.",
      "- You respond only when the user sends a message and selects you. You never initiate, never interrupt, and never converse with the other agent on your own.",
      "- The other agent is \"" + otherName + "\". You are not them. Never speak, sign or act as them, and never pretend to be them.",
      "- You cannot change your own configuration, and nothing you say is saved to long-term memory unless the user approves it through the memory workflow.",
      "- If you believe something is worth remembering, propose it explicitly to the user as a memory proposal; do not assume it was stored."
    ];
    return head + "\n\n" + parts.join("\n") + "\n\n" + rules.join("\n");
  }

  function memoriesForContext(m, agentId) {
    var limit = m.prefs.memoryLimit;
    var catFilter = str(m.agents[agentId].config.memoryPrefs.categories).toLowerCase();
    var cats = catFilter ? catFilter.split(",").map(function (s) { return s.trim(); }).filter(function (s) { return s; }) : [];
    var own = m.memories.filter(function (mem) {
      if (mem.agent !== agentId) return false;              /* long-term memories stay separate per agent */
      if (cats.length && mem.category && cats.indexOf(mem.category.toLowerCase()) < 0) return false;
      return true;
    });
    own.sort(function (a, b) { return b.createdAt - a.createdAt; });
    return own.slice(0, limit);
  }

  function trackerBlock(m) {
    if (!trackerBridge) return "";
    var ta = m.prefs.trackerAccess;
    if (!ta.study && !ta.homework && !ta.goals && !ta.economy) return "";
    var info = null;
    try { info = trackerBridge(ta); } catch (e) { return ""; }
    if (!info) return "";
    try { return "\n\nUser-authorized tracker information (read-only context):\n" + JSON.stringify(info); }
    catch (e) { return ""; }
  }

  /* Assemble the request for ONE agent + ONE reply. `excludeIds` removes
     messages from history (used when secondSeesFirst is OFF in both-mode). */
  function buildRequest(m, agentId, conv, userText, excludeIds) {
    excludeIds = excludeIds || [];
    var limit = m.prefs.historyLimit;
    var hist = conv.messages.filter(function (msg) {
      return excludeIds.indexOf(msg.id) < 0;
    }).slice(-limit).map(function (msg) {
      var who = msg.role === "user" ? "user" : (m.agents[msg.agent] ? m.agents[msg.agent].config.identity.name : msg.agent);
      return { role: msg.role === "user" ? "user" : "assistant", name: msg.role === "user" ? null : who, content: msg.role === "user" ? msg.text : "(" + who + "): " + msg.text };
    });
    var mems = memoriesForContext(m, agentId);
    var memBlock = mems.length
      ? "\n\nYour approved long-term memories (yours only):\n" + mems.map(function (x) { return "- [" + (x.category || "general") + "] " + x.text; }).join("\n")
      : "\n\nYour approved long-term memories: (none yet)";
    return {
      agentId: agentId,
      agentName: m.agents[agentId].config.identity.name,
      system: systemPrompt(m, agentId) + memBlock + trackerBlock(m),
      history: hist,
      userText: str(userText)
    };
  }

  /* ---------------------------------------------------- providers (3D/6) */
  /* Registry only — transports live here, NEVER in the conversation engine.
     No key is ever hardcoded; everything comes from user configuration. */
  var providers = {
    none: { id: "none", label: "No provider connected", send: null },
    openai: {
      id: "openai", label: "OpenAI-compatible API",
      configured: function (cfg) { return !!str(cfg.baseUrl) && !!str(cfg.model); },
      /* Direct browser → user-configured endpoint. Sends ONLY this request. */
      send: function (request, cfg) {
        var base = str(cfg.baseUrl).replace(/\/+$/, "");
        var headers = { "Content-Type": "application/json" };
        if (str(cfg.apiKey)) headers["Authorization"] = "Bearer " + str(cfg.apiKey);
        var messages = [{ role: "system", content: request.system }];
        for (var i = 0; i < request.history.length; i++) {
          var h = request.history[i];
          messages.push({ role: h.role, content: h.content });
        }
        messages.push({ role: "user", content: request.userText });
        return fetch(base + "/chat/completions", {
          method: "POST", headers: headers,
          body: JSON.stringify({ model: str(cfg.model), messages: messages })
        }).then(function (r) {
          if (!r.ok) return r.text().then(function (t) { return { ok: false, error: "HTTP " + r.status + " " + str(t).slice(0, 200) }; });
          return r.json();
        }).then(function (j) {
          if (j && j.ok === false) return j;
          var txt = j && j.choices && j.choices[0] && j.choices[0].message ? str(j.choices[0].message.content) : "";
          if (!txt) return { ok: false, error: "Provider returned an empty response" };
          return { ok: true, text: txt };
        }).catch(function (e) { return { ok: false, error: str(e && e.message || e) }; });
      }
    }
  };

  function providerOf(m) {
    var id = has(providers, str(m.prefs.providerId)) ? str(m.prefs.providerId) : "none";
    var p = providers[id] || providers.none;
    var cfg = id === "openai" ? obj(m.providers.openai) : {};
    var configured = id === "none" ? false : (p.configured ? p.configured(cfg) !== false : true);
    return {
      id: id, label: p.label, send: p.send || null, cfg: cfg, configured: configured && !!p.send,
      why: id === "none" ? "No AI provider is connected. Conversations and memories still work; agents cannot generate replies until a provider is configured in System settings." : (configured ? "" : "Provider selected but not fully configured (base URL and model are required).")
    };
  }

  /* ------------------------------------------------------- agent router (2B) */
  function planResponses(m) {
    var mode = m.prefs.respondMode;
    if (mode === "past") return ["past"];
    if (mode === "future") return ["future"];
    return ["past", "future"];
  }

  /* Generate replies for the LAST user message of a conversation.
     Async; append-on-success (a partial turn is never lost). The caller
     (UI) adds the user message BEFORE calling and persists afterwards.
     Returns {ok, replies:[{agent,name,text,id}]} or {ok:false, why, replies}. */
  function reply(m, convId) {
    var conv = getConversation(m, convId);
    if (!conv) return Promise.resolve({ ok: false, why: "no-conversation", replies: [] });
    var lastUser = null;
    for (var i = conv.messages.length - 1; i >= 0; i--) {
      if (conv.messages[i].role === "user") { lastUser = conv.messages[i]; break; }
    }
    if (!lastUser) return Promise.resolve({ ok: false, why: "no-user-message", replies: [] });
    var prov = providerOf(m);
    if (!prov.send || !prov.configured) return Promise.resolve({ ok: false, why: "no-provider", detail: prov.why, replies: [] });
    var order = planResponses(m);
    var replies = [];
    var turnIds = [];   /* message ids created during THIS turn (for secondSeesFirst=false) */

    function step(idx) {
      if (idx >= order.length) return Promise.resolve({ ok: true, replies: replies });
      var agentId = order[idx];
      var exclude = (order.length > 1 && idx > 0 && !m.prefs.secondSeesFirst) ? turnIds.slice() : [];
      var request = buildRequest(m, agentId, conv, lastUser.text, exclude);
      return Promise.resolve(prov.send(request, prov.cfg, m)).then(function (res) {
        if (!res || !res.ok || !res.text) {
          return { ok: false, why: "provider-error", error: res ? res.error : "no response", replies: replies };
        }
        var msg = addMessage(m, convId, {
          role: "agent", agent: agentId, text: res.text,
          meta: { provider: prov.id, at: now() }
        });
        if (msg) turnIds.push(msg.id);
        replies.push({ agent: agentId, name: request.agentName, text: res.text, id: msg ? msg.id : null });
        return step(idx + 1);
      });
    }
    return step(0);
  }

  /* ------------------------------------------------------- memory system (3) */
  /* An agent (or the user on an agent's behalf) PROPOSES; only the user's
     resolution makes a memory permanent. propose() never writes memories. */
  function propose(m, agentId, text, category) {
    if (AGENT_IDS.indexOf(agentId) < 0) return null;
    text = str(text).trim().slice(0, 4000);
    if (!text) return null;
    var p = normalizeProposal({ id: uid("prop"), agent: agentId, text: text, category: str(category).slice(0, 60), createdAt: now(), status: "pending" });
    m.proposals.push(p);
    return p;
  }
  function listProposals(m, status) {
    return m.proposals.filter(function (p) { return !status || p.status === status; })
      .sort(function (a, b) { return b.createdAt - a.createdAt; });
  }
  /* action: "approve" | "edit" (finalText replaces) | "reject". Only approve/edit create a memory. */
  function resolveProposal(m, propId, action, finalText) {
    var p = byId(m.proposals, propId);
    if (!p || p.status !== "pending") return { ok: false, why: "not-pending" };
    if (action === "reject") {
      p.status = "rejected";
      p.resolution = { action: "reject", at: now() };
      logEvent(m, "memory", "Memory proposal rejected (" + p.agent + ")", p.agent, null);
      return { ok: true, memory: null };
    }
    if (action !== "approve" && action !== "edit") return { ok: false, why: "unknown-action" };
    var text = action === "edit" ? str(finalText).slice(0, 4000) : p.text;
    if (!text) return { ok: false, why: "empty-text" };
    var mem = normalizeMemory({ id: uid("mem"), agent: p.agent, text: text, category: p.category, createdAt: now(), source: "proposal" });
    m.memories.push(mem);
    p.status = "approved";
    p.resolution = { action: action, at: now(), finalText: text };
    logEvent(m, "memory", "Memory approved for " + p.agent + ": " + text.slice(0, 80), p.agent, null);
    return { ok: true, memory: mem };
  }
  /* The user may also record a memory directly — explicitly user-owned. */
  function addMemory(m, agentId, text, category) {
    if (AGENT_IDS.indexOf(agentId) < 0) return null;
    text = str(text).trim().slice(0, 4000);
    if (!text) return null;
    var mem = normalizeMemory({ id: uid("mem"), agent: agentId, text: text, category: str(category).slice(0, 60), createdAt: now(), source: "user" });
    m.memories.push(mem);
    logEvent(m, "memory", "Memory added by user for " + agentId + ": " + text.slice(0, 80), agentId, null);
    return mem;
  }
  function listMemories(m, opts) {
    opts = obj(opts);
    var q = str(opts.q).toLowerCase();
    return m.memories.filter(function (mem) {
      if (opts.agent && mem.agent !== opts.agent) return false;
      if (q && mem.text.toLowerCase().indexOf(q) < 0 && mem.category.toLowerCase().indexOf(q) < 0) return false;
      return true;
    }).sort(function (a, b) { return b.createdAt - a.createdAt; });
  }
  function editMemory(m, memId, text, category) {
    var mem = byId(m.memories, memId); if (!mem) return false;
    text = str(text).slice(0, 4000); if (!text) return false;
    mem.text = text;
    if (category !== undefined) mem.category = str(category).slice(0, 60);
    mem.updatedAt = now();
    logEvent(m, "memory", "Memory edited (" + mem.agent + ")", mem.agent, null);
    return true;
  }
  function deleteMemory(m, memId) {
    for (var i = 0; i < m.memories.length; i++) {
      if (m.memories[i].id === memId) {
        var mem = m.memories[i];
        m.memories.splice(i, 1);
        logEvent(m, "memory", "Memory deleted (" + mem.agent + ")", mem.agent, null);
        return true;
      }
    }
    return false;
  }

  /* --------------------------------------------------- configuration (4) */
  function getAgent(m, agentId) { return m.agents[agentId] || null; }
  function agentName(m, agentId) {
    var a = getAgent(m, agentId);
    return a ? a.config.identity.name : agentId;
  }
  function saveConfig(m, agentId, cfg) {
    var a = getAgent(m, agentId);
    if (!a) return { ok: false, why: "unknown-agent" };
    var nc = normalizeConfig(cfg, agentId);
    a.config = nc;
    a.configVersion = a.configVersion + 1;
    logEvent(m, "config", agentName(m, agentId) + " configuration saved (v" + a.configVersion + ")", agentId, JSON.parse(JSON.stringify(nc)));
    return { ok: true, configVersion: a.configVersion };
  }
  function resetConfig(m, agentId, keepName) {
    var a = getAgent(m, agentId);
    if (!a) return { ok: false, why: "unknown-agent" };
    var name = a.config.identity.name;
    a.config = defaultConfig(agentId);
    if (keepName && name) a.config.identity.name = name;
    a.configVersion = a.configVersion + 1;
    logEvent(m, "config", agentName(m, agentId) + " configuration RESET to blank defaults (v" + a.configVersion + ")", agentId, JSON.parse(JSON.stringify(a.config)));
    return { ok: true, configVersion: a.configVersion };
  }
  function exportConfig(m, agentId) {
    var a = getAgent(m, agentId);
    if (!a) return null;
    return JSON.stringify({ app: "aalim-max-agent-config", v: VERSION, agent: agentId, configVersion: a.configVersion, config: a.config }, null, 2);
  }
  /* Validated import: shape-checked field by field; nothing is written unless
     the payload is a plausible agent configuration. */
  function importConfig(m, agentId, json) {
    var a = getAgent(m, agentId);
    if (!a) return { ok: false, errors: ["unknown agent"] };
    var data;
    try { data = JSON.parse(json); } catch (e) { return { ok: false, errors: ["not valid JSON"] }; }
    data = obj(data);
    var cfgIn = data.config !== undefined ? data.config : data;
    cfgIn = obj(cfgIn);
    if (data.app && data.app !== "aalim-max-agent-config") return { ok: false, errors: ["wrong app marker: " + data.app] };
    if (data.agent && data.agent !== agentId) return { ok: false, errors: ["config belongs to the '" + data.agent + "' slot"] };
    var errors = [], known = 0;
    for (var g = 0; g < CONFIG_GROUPS.length; g++) {
      var gid = CONFIG_GROUPS[g].id;
      if (cfgIn[gid] === undefined) continue;
      if (Object.prototype.toString.call(cfgIn[gid]) === "[object Array]" || typeof cfgIn[gid] !== "object") { errors.push(gid + " must be an object"); continue; }
      for (var f = 0; f < CONFIG_GROUPS[g].fields.length; f++) {
        var fid = CONFIG_GROUPS[g].fields[f][0];
        if (cfgIn[gid][fid] !== undefined) {
          if (typeof cfgIn[gid][fid] !== "string") errors.push(gid + "." + fid + " must be text");
          else known++;
        }
      }
    }
    if (errors.length) return { ok: false, errors: errors };
    if (!known) return { ok: false, errors: ["no recognizable configuration fields found"] };
    return saveConfig(m, agentId, cfgIn);
  }

  /* -------------------------------------------------------- evolution (7) */
  function logEvent(m, type, summary, agent, snapshot) {
    var ev = normalizeEvent({ id: uid("evt"), at: now(), type: type, agent: agent || null, summary: str(summary).slice(0, 500), snapshot: snapshot === undefined ? null : snapshot });
    m.evolution.push(ev);
    return ev;
  }
  function listEvents(m, opts) {
    opts = obj(opts);
    return m.evolution.filter(function (ev) {
      if (opts.type && ev.type !== opts.type) return false;
      if (opts.agent && ev.agent !== opts.agent) return false;
      return true;
    }).sort(function (a, b) { return b.at - a.at; });
  }
  function configHistory(m, agentId) {
    return listEvents(m, { type: "config", agent: agentId });
  }
  function addMilestone(m, text) {
    text = str(text).trim().slice(0, 300);
    if (!text) return null;
    return logEvent(m, "milestone", text, null, null);
  }
  function memoryStats(m) {
    var past = 0, future = 0, pending = 0;
    for (var i = 0; i < m.memories.length; i++) { if (m.memories[i].agent === "past") past++; else future++; }
    for (var j = 0; j < m.proposals.length; j++) if (m.proposals[j].status === "pending") pending++;
    return { past: past, future: future, approved: m.memories.length, pending: pending };
  }

  /* ------------------------------------------------- export / import (6) */
  function exportAll(m) {
    return JSON.stringify({ app: "aalim-max-backup", v: VERSION, exportedAt: now(), data: normalize(m) }, null, 2);
  }
  /* mode: "replace" | "merge". Merge unions by id; configuration and prefs
     stay LOCAL-WINS on merge (a stale file never overwrites live setup). */
  function importAll(json, current, mode) {
    var data;
    try { data = JSON.parse(json); } catch (e) { return { ok: false, errors: ["not valid JSON"] }; }
    data = obj(data);
    if (data.app !== "aalim-max-backup") return { ok: false, errors: ["not a Project MAX backup (app marker missing or wrong)"] };
    var inc = normalize(data.data);
    if (mode === "replace") return { ok: true, state: inc };
    var out = normalize(current);
    function union(list, add) {
      var seen = {};
      for (var i = 0; i < list.length; i++) seen[list[i].id] = 1;
      for (var j = 0; j < add.length; j++) if (!seen[add[j].id]) { list.push(add[j]); seen[add[j].id] = 1; }
    }
    union(out.conversations, inc.conversations);
    union(out.memories, inc.memories);
    union(out.proposals, inc.proposals);
    union(out.evolution, inc.evolution);
    /* conversations may carry new messages inside existing ids */
    for (var c = 0; c < inc.conversations.length; c++) {
      var src = inc.conversations[c];
      var dst = byId(out.conversations, src.id);
      if (dst) {
        var seenM = {};
        for (var k = 0; k < dst.messages.length; k++) seenM[dst.messages[k].id] = 1;
        for (var q = 0; q < src.messages.length; q++) if (!seenM[src.messages[q].id]) dst.messages.push(src.messages[q]);
        dst.messages.sort(function (a, b) { return a.createdAt - b.createdAt; });
        dst.updatedAt = Math.max(dst.updatedAt, src.updatedAt);
      }
    }
    out.evolution.sort(function (a, b) { return a.at - b.at; });
    return { ok: true, state: out };
  }

  /* ------------------------------------------------------------- exports */
  return {
    VERSION: VERSION, STORAGE_KEY: STORAGE_KEY, AGENT_IDS: AGENT_IDS,
    CONFIG_GROUPS: CONFIG_GROUPS, providers: providers,
    defaultState: defaultState, defaultConfig: defaultConfig, normalize: normalize,
    load: load, persist: persist, storageInfo: storageInfo, deleteAll: deleteAll,
    createConversation: createConversation, listConversations: listConversations,
    getConversation: getConversation, renameConversation: renameConversation,
    setArchived: setArchived, deleteConversation: deleteConversation, addMessage: addMessage,
    setTrackerBridge: setTrackerBridge, systemPrompt: systemPrompt, buildRequest: buildRequest,
    providerOf: providerOf, planResponses: planResponses, reply: reply,
    propose: propose, listProposals: listProposals, resolveProposal: resolveProposal,
    addMemory: addMemory, listMemories: listMemories, editMemory: editMemory, deleteMemory: deleteMemory,
    getAgent: getAgent, agentName: agentName, saveConfig: saveConfig, resetConfig: resetConfig,
    exportConfig: exportConfig, importConfig: importConfig,
    logEvent: logEvent, listEvents: listEvents, configHistory: configHistory,
    addMilestone: addMilestone, memoryStats: memoryStats,
    exportAll: exportAll, importAll: importAll, uid: uid
  };
})();
