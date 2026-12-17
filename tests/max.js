/* PROJECT MAX test suite — engine units + jsdom integration + isolation.
   Run: NODE_PATH=/tmp/smoke/node_modules node tests/max.js */
const fs = require("fs"), path = require("path");
const { JSDOM, VirtualConsole } = require("jsdom");
const ROOT = path.resolve(__dirname, "..");
const results = [];
const ok = (name, cond, extra) => results.push((cond ? "PASS" : "FAIL") + " | " + name + (extra ? " | " + extra : ""));
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ============================== engine units ============================== */
function mkLS(seed) {
  const store = new Map(Object.entries(seed || {}));
  return {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k),
    clear: () => store.clear(),
    key: i => [...store.keys()][i] ?? null,
    get length() { return store.size; },
    _store: store
  };
}
global.window = { localStorage: mkLS() };
const maxSrc = fs.readFileSync(path.join(ROOT, "max.js"), "utf8");
eval(maxSrc);
const M = MAX;

{ /* 1. defaults & normalize */
  const d = M.defaultState();
  ok("1.1 default state: two agent slots, empty personality, no conversations",
    d.agents.past && d.agents.future && d.agents.past.configVersion === 1 &&
    d.agents.past.config.personality.traits === "" && d.agents.future.config.behaviour.excuses === "" &&
    d.conversations.length === 0 && d.memories.length === 0 && d.prefs.providerId === "none");
  ok("1.2 default names are the editable slot labels, not personalities",
    d.agents.past.config.identity.name === "Past Max" && d.agents.future.config.identity.name === "Future Max" &&
    /not configured yet/i.test(d.agents.past.config.identity.description));
  const j = M.normalize({ conversations: "junk", agents: 42, memories: [{ text: "" }, { text: "keep", agent: "future" }], prefs: { historyLimit: -5, providerId: "skynet" }, proposals: null });
  ok("1.3 normalize survives junk: clamps, drops empties, unknown provider falls back to none",
    Array.isArray(j.conversations) && j.conversations.length === 0 && j.memories.length === 1 && j.memories[0].agent === "future" &&
    j.prefs.historyLimit === 1 && j.prefs.providerId === "none" && Array.isArray(j.proposals));
  const dup = M.normalize({ conversations: [{ id: "c1", messages: [{ id: "m1", text: "a" }, { id: "m1", text: "b" }] }] });
  ok("1.4 duplicate message ids inside a conversation get fresh ids (history never dropped)",
    dup.conversations[0].messages.length === 2 && dup.conversations[0].messages[0].id !== dup.conversations[0].messages[1].id);
  const grpCount = M.CONFIG_GROUPS.length, fieldCount = M.CONFIG_GROUPS.reduce((n, g) => n + g.fields.length, 0);
  ok("1.5 configuration schema covers all 8 required groups", grpCount === 8 &&
    M.CONFIG_GROUPS.map(g => g.id).join(",") === "identity,personality,intellect,communication,principles,motivations,behaviour,memoryPrefs", fieldCount + " fields");
}
{ /* 2. storage layer */
  const ls = mkLS(); global.window.localStorage = ls;
  const l1 = M.load();
  ok("2.1 empty storage loads clean defaults", l1.state.agents.past && !l1.recovered && !l1.unavailable);
  const m = l1.state; M.createConversation(m, "keep me"); M.addMemory(m, "past", "remembered", "cat");
  ok("2.2 persist + load round-trips", M.persist(m) === true && (() => { const r = M.load(); return r.state.conversations.length === 1 && r.state.memories.length === 1 && !r.recovered; })());
  ls.setItem(M.STORAGE_KEY, "{corrupt!!");
  const l2 = M.load();
  ok("2.3 corrupt data: defaults returned, damaged copy QUARANTINED not lost",
    l2.recovered === true && l2.state.conversations.length === 0 &&
    [...ls._store.keys()].some(k => k.indexOf(M.STORAGE_KEY + "_corrupt_") === 0) && ls._store.get([...ls._store.keys()].find(k => k.includes("_corrupt_"))) === "{corrupt!!");
  global.window.localStorage = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); }, length: 0, key: () => null };
  ok("2.4 unavailable storage: load degrades to defaults, persist returns FALSE (never silent)", M.load().unavailable === true && M.persist(m) === false);
  global.window.localStorage = ls;
  const info = M.storageInfo();
  ok("2.5 storageInfo reports key, size and quarantined copies", info.key === M.STORAGE_KEY && info.bytes > 0 && info.corruptCopies === 1);
}
{ /* 3. conversations */
  global.window.localStorage = mkLS();
  const m = M.defaultState();
  const c1 = M.createConversation(m, "First"); const c2 = M.createConversation(m, "Second");
  M.addMessage(m, c1.id, { role: "user", text: "hi" });
  M.addMessage(m, c1.id, { role: "agent", agent: "past", text: "hello" });
  ok("3.1 create + list sorted by recency", M.listConversations(m)[0].id === c1.id && M.listConversations(m).length === 2);
  ok("3.2 messages keep chronology, attribution and role", c1.messages.length === 2 && c1.messages[0].role === "user" && c1.messages[1].agent === "past");
  ok("3.3 rename works and empty titles are refused", M.renameConversation(m, c1.id, "Renamed") && c1.title === "Renamed" && (M.renameConversation(m, c1.id, "   "), c1.title === "Renamed"));
  M.setArchived(m, c2.id, true);
  ok("3.4 archive hides by default, shows with includeArchived", M.listConversations(m).length === 1 && M.listConversations(m, { includeArchived: true }).length === 2);
  ok("3.5 search matches titles and message text", M.listConversations(m, { q: "renam" }).length === 1 && M.listConversations(m, { q: "hello" }).length === 1 && M.listConversations(m, { q: "zzz" }).length === 0);
  ok("3.6 delete removes the conversation and its messages", M.deleteConversation(m, c1.id) === true && m.conversations.length === 1 && M.deleteConversation(m, "nope") === false);
  const bad = M.addMessage(m, "missing", { role: "user", text: "x" });
  ok("3.7 addMessage to a missing conversation returns null (no ghost data)", bad === null);
}
{ /* 4. router + provider honesty */
  const m = M.defaultState();
  m.prefs.respondMode = "past";
  ok("4.1 planResponses follows the user's mode", M.planResponses(m).join() === "past" && (m.prefs.respondMode = "future", M.planResponses(m).join() === "future") && (m.prefs.respondMode = "both", M.planResponses(m).join() === "past,future"));
  const c = M.createConversation(m, "t"); M.addMessage(m, c.id, { role: "user", text: "hello" });
  return M.reply(m, c.id).then(r => {
    ok("4.2 with NO provider: honest refusal, user message kept, NO agent message invented",
      r.ok === false && r.why === "no-provider" && c.messages.length === 1 && /No AI provider/.test(r.detail));
    const reqs = [];
    M.providers.test = { id: "test", label: "Test", configured: () => true, send: req => { reqs.push(req); return Promise.resolve({ ok: true, text: "[" + req.agentName + "] echo " + req.userText }); } };
    m.prefs.providerId = "test";
    return M.reply(m, c.id).then(r2 => {
      ok("4.3 both-mode: two independent, correctly attributed replies",
        r2.ok && r2.replies.length === 2 && c.messages.length === 3 &&
        c.messages[1].agent === "past" && c.messages[2].agent === "future" &&
        /\[Past Max\]/.test(c.messages[1].text) && /\[Future Max\]/.test(c.messages[2].text));
      ok("4.4 secondSeesFirst=true: the second agent's context includes the first reply",
        reqs.length === 2 && reqs[1].history.some(h => h.content.includes("[Past Max] echo")));
      m.prefs.secondSeesFirst = false;
      M.addMessage(m, c.id, { role: "user", text: "again" });
      return M.reply(m, c.id).then(r3 => {
        const last = reqs[reqs.length - 1];
        ok("4.5 secondSeesFirst=false: the second agent does NOT see the fresh first reply",
          r3.ok && !last.history.some(h => h.content.includes("echo again") && h.content.includes("[Past Max]")));
        M.providers.fail = { id: "fail", label: "Fail", configured: () => true, send: () => Promise.resolve({ ok: false, error: "boom" }) };
        m.prefs.providerId = "fail";
        M.addMessage(m, c.id, { role: "user", text: "fail turn" });
        return M.reply(m, c.id).then(r4 => {
          ok("4.6 provider failure: surfaced with the error, user message never lost, nothing faked",
            r4.ok === false && r4.why === "provider-error" && /boom/.test(r4.error) &&
            c.messages[c.messages.length - 1].text === "fail turn" && c.messages[c.messages.length - 1].role === "user");
          units5to12();
        });
      });
    });
  });
}
function units5to12() {
  { /* 5. context assembly & privacy */
    const m = M.defaultState();
    M.saveConfig(m, "past", { personality: { traits: "methodical and warm" }, communication: { tone: "gentle" } });
    const prompt = M.systemPrompt(m, "past");
    ok("5.1 configured fields flow into the system prompt dynamically", /methodical and warm/.test(prompt) && /gentle/.test(prompt));
    const blank = M.systemPrompt(M.defaultState(), "future");
    ok("5.2 unconfigured agent: honest 'not configured' stance, no invented personality",
      /NOT been configured/i.test(blank) && /Do not invent a personality/.test(blank));
    ok("5.3 anti-impersonation + no-autonomy framework rules are always present",
      /Never speak, sign or act as them/.test(prompt) && /Future Max/.test(prompt) && /never initiate/i.test(prompt) && /unless the user approves/.test(prompt));
    M.addMemory(m, "past", "past-secret", "pref");
    M.addMemory(m, "future", "future-secret", "pref");
    const pend = M.propose(m, "past", "pending-secret", "pref");
    const c = M.createConversation(m, "ctx"); M.addMessage(m, c.id, { role: "user", text: "q" });
    const req = M.buildRequest(m, "past", c, "q", []);
    ok("5.4 context carries OWN approved memories only — never the other agent's, never pending proposals",
      /past-secret/.test(req.system) && !/future-secret/.test(req.system) && !/pending-secret/.test(req.system));
    M.saveConfig(m, "past", Object.assign({}, m.agents.past.config, { memoryPrefs: { categories: "work" } }));
    ok("5.5 memory category preference filters what is sent", !/past-secret/.test(M.buildRequest(m, "past", c, "q", []).system));
    for (let i = 0; i < 6; i++) M.addMessage(m, c.id, { role: "user", text: "m" + i });
    m.prefs.historyLimit = 3;
    ok("5.6 history is bounded by the user's limit", M.buildRequest(m, "past", c, "q", []).history.length === 3);
    let bridgeCalls = 0;
    M.setTrackerBridge(ta => { bridgeCalls++; return ta.study ? { study: { n: 1 } } : null; });
    m.prefs.trackerAccess.study = false;
    ok("5.7 tracker bridge silent while all toggles are off", !/tracker information/.test(M.buildRequest(m, "past", c, "q", []).system) && bridgeCalls === 0);
    m.prefs.trackerAccess.study = true;
    ok("5.8 authorized toggle opens exactly that bridge data", /tracker information/.test(M.buildRequest(m, "past", c, "q", []).system) && /"study"/.test(M.buildRequest(m, "past", c, "q", []).system));
    M.setTrackerBridge(() => { throw new Error("hostile bridge"); });
    ok("5.9 a throwing bridge never breaks context assembly", !!M.buildRequest(m, "past", c, "q", []).system);
    M.setTrackerBridge(null);
  }
  { /* 6. memory approval workflow */
    const m = M.defaultState();
    const p = M.propose(m, "past", "worth keeping", "note");
    ok("6.1 proposing never stores a memory", m.memories.length === 0 && p.status === "pending" && M.listProposals(m, "pending").length === 1);
    const r = M.resolveProposal(m, p.id, "approve");
    ok("6.2 approve stores it with owner, timestamp and provenance", r.ok && m.memories.length === 1 && m.memories[0].agent === "past" && m.memories[0].source === "proposal" && m.memories[0].createdAt > 0);
    ok("6.3 resolved proposals cannot be resolved twice", M.resolveProposal(m, p.id, "approve").ok === false);
    const p2 = M.propose(m, "future", "draft", "x");
    const r2 = M.resolveProposal(m, p2.id, "edit", "user-edited text");
    ok("6.4 edit-approve stores the USER's text, not the agent's draft", r2.ok && r2.memory.text === "user-edited text" && r2.memory.agent === "future");
    const p3 = M.propose(m, "past", "nope", "x");
    M.resolveProposal(m, p3.id, "reject");
    ok("6.5 reject stores nothing and closes the proposal", m.memories.length === 2 && M.listProposals(m, "pending").length === 0 && p3.status === "rejected");
    const u = M.addMemory(m, "past", "user wrote this", "manual");
    ok("6.6 user-added memories are marked user-owned", u.source === "user" && m.memories.length === 3);
    M.editMemory(m, u.id, "corrected");
    ok("6.7 edit + delete + search + owner filter all work", u.text === "corrected" && u.updatedAt >= u.createdAt &&
      M.listMemories(m, { q: "user-edited" }).length === 1 && M.listMemories(m, { agent: "past" }).length === 2 &&
      M.deleteMemory(m, u.id) === true && m.memories.length === 2);
    ok("6.8 empty proposals/memories are refused", M.propose(m, "past", "  ", "x") === null && M.addMemory(m, "past", "", "x") === null);
  }
  { /* 7. configuration lifecycle */
    const m = M.defaultState();
    const s1 = M.saveConfig(m, "past", { personality: { traits: "bold" }, identity: { name: "Senator Past" } });
    ok("7.1 save bumps configVersion and applies fields (including a renamed agent)", s1.ok && s1.configVersion === 2 && m.agents.past.config.identity.name === "Senator Past" && /bold/.test(M.systemPrompt(m, "past")));
    ok("7.2 every save is snapshotted in Evolution (config history)", M.configHistory(m, "past").length === 1 && M.configHistory(m, "past")[0].snapshot.personality.traits === "bold");
    const ex = M.exportConfig(m, "past");
    M.resetConfig(m, "past");
    ok("7.3 reset returns blank defaults and is logged", m.agents.past.config.personality.traits === "" && m.agents.past.config.identity.name === "Past Max" && M.configHistory(m, "past").length === 2);
    const imp = M.importConfig(m, "past", ex);
    ok("7.4 exported config re-imports exactly", imp.ok && m.agents.past.config.identity.name === "Senator Past" && imp.configVersion === 4);
    const before = JSON.stringify(m.agents.past.config);
    const bad = [M.importConfig(m, "past", "{oops"), M.importConfig(m, "past", '{"app":"other-app","config":{}}'), M.importConfig(m, "past", '{"agent":"future","config":{"identity":{"name":"x"}}}'), M.importConfig(m, "past", '{"personality":{"traits":42}}'), M.importConfig(m, "past", '{"nothing":{"here":1}}')];
    ok("7.5 hostile/invalid imports refused with reasons, config untouched",
      bad.every(b => b.ok === false) && bad[0].errors[0] === "not valid JSON" && /wrong app marker/.test(bad[1].errors[0]) && /future/.test(bad[2].errors[0]) && /must be text/.test(bad[3].errors[0]) && /no recognizable/.test(bad[4].errors[0]) && JSON.stringify(m.agents.past.config) === before);
  }
  { /* 8. evolution & stats */
    const m = M.defaultState();
    M.addMilestone(m, "First real conversation");
    M.saveConfig(m, "future", { personality: { patience: "high" } });
    M.propose(m, "past", "x", "c");
    const evs = M.listEvents(m);
    ok("8.1 evolution log is append-only, newest first, typed", evs.length >= 2 && evs[0].at >= evs[evs.length - 1].at && M.listEvents(m, { type: "milestone" }).length === 1 && M.listEvents(m, { agent: "future" }).length === 1);
    const st = M.memoryStats(m);
    ok("8.2 memory stats separate owners and count pending", st.past === 0 && st.future === 0 && st.pending === 1 && st.approved === 0);
    ok("8.3 milestone text cannot be empty", M.addMilestone(m, "  ") === null);
  }
  { /* 9. full export / import */
    const m = M.defaultState();
    const c = M.createConversation(m, "Trip"); M.addMessage(m, c.id, { role: "user", text: "a" }); M.addMessage(m, c.id, { role: "agent", agent: "future", text: "b" });
    M.addMemory(m, "past", "mem1", "c"); M.propose(m, "future", "prop1", "c"); M.addMilestone(m, "ms");
    M.saveConfig(m, "past", { personality: { traits: "sharp" } });
    const exp = M.exportAll(m);
    const rep = M.importAll(exp, M.defaultState(), "replace");
    ok("9.1 replace-import restores everything", rep.ok && rep.state.conversations.length === 1 && rep.state.conversations[0].messages.length === 2 && rep.state.memories.length === 1 && rep.state.proposals.length === 1 && rep.state.agents.past.config.personality.traits === "sharp");
    const mg1 = M.importAll(exp, m, "merge"); const mg2 = M.importAll(exp, mg1.state, "merge");
    ok("9.2 repeated merges are idempotent across every record type (no duplicates)",
      mg1.ok && mg2.ok && mg2.state.conversations.length === 1 && mg2.state.conversations[0].messages.length === 2 && mg2.state.memories.length === 1 && mg2.state.proposals.length === 1 && mg2.state.evolution.length === m.evolution.length);
    const live = M.defaultState(); M.saveConfig(live, "past", { personality: { traits: "LOCAL" } }); live.prefs.historyLimit = 77;
    const merged = M.importAll(exp, live, "merge");
    ok("9.3 merge keeps LOCAL configuration and prefs (a stale file never overwrites live setup)",
      merged.state.agents.past.config.personality.traits === "LOCAL" && merged.state.prefs.historyLimit === 77);
    ok("9.4 foreign/invalid backups refused", M.importAll("{}", m, "merge").ok === false && M.importAll('{"app":"aalim-tracker"}', m, "merge").ok === false && M.importAll("nope", m, "merge").errors[0] === "not valid JSON");
  }
  { /* 10. independence & interaction rules (source-level) */
    ok("10.1 engine contains NO timers — agents can never act autonomously", !/setInterval|setTimeout/.test(maxSrc));
    ok("10.2 engine touches the network ONLY inside the provider transport", (maxSrc.match(/fetch\(/g) || []).length === 1 && maxSrc.indexOf("fetch(") > maxSrc.indexOf("var providers"));
    ok("10.3 no hardcoded API keys or endpoints", !/sk-[A-Za-z0-9]/.test(maxSrc) && !/api\.openai\.com/.test(maxSrc));
    const m = M.defaultState(); const c = M.createConversation(m, "x");
    M.reply(m, c.id).then(r => ok("10.4 an empty conversation cannot trigger replies (user always initiates)", r.ok === false && r.why === "no-user-message"));
    ok("10.5 engine has zero DOM access", !/document\./.test(maxSrc));
  }
  { /* 11. storage namespace isolation */
    ok("11.1 MAX uses its OWN storage key, never the tracker's", M.STORAGE_KEY === "aalimTrackerMaxV1" && M.STORAGE_KEY !== "aalimTrackerV2");
  }
  { /* 12. version stamps untouched by MAX work */
    const idx = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
    const sw = fs.readFileSync(path.join(ROOT, "sw.js"), "utf8");
    ok("12.1 APP_VERSION still v99", /APP_VERSION = "v99"/.test(idx));
    ok("12.2 sw CACHE still v99 and max.js precached", /const CACHE = "aalim-tracker-v99"/.test(sw) && sw.includes('"max.js"'));
  }
  integration();
}

/* ============================== integration ============================== */
function memoryStorage(window) {
  const store = new Map();
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: {
      getItem: k => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: k => store.delete(k),
      clear: () => store.clear(),
      key: i => [...store.keys()][i] ?? null,
      get length() { return store.size; },
      _store: store
    }
  });
}
async function integration() {
  const vc = new VirtualConsole();
  const problems = [];
  vc.on("jsdomError", e => { const m = String(e.message || e); if (!m.includes("scrollTo")) problems.push("jsdomError: " + m); });
  vc.on("error", (...a) => problems.push("console.error: " + a.join(" ")));
  const w = await JSDOM.fromFile(path.join(ROOT, "index.html"), {
    runScripts: "dangerously", resources: "usable", pretendToBeVisual: true,
    beforeParse: memoryStorage, virtualConsole: vc
  });
  const win = w.window, d = win.document;
  const alerts = [];
  win.alert = t => alerts.push(String(t));
  win.confirm = () => true;
  win.prompt = (msg, def) => def;
  await sleep(1500);
  try {
    ok("13.1 app boots with MAX engine + state, zero page errors", !!win.__appBooted && win.eval("maxState !== null") === true && problems.length === 0, problems.slice(0, 2).join(" / "));
    ok("13.2 MAX page exists with exactly five tabs", !!d.getElementById("max") &&
      [...d.querySelectorAll("#maxTabs [role=tab]")].map(b => b.textContent).join("|") === "Conversations|Agent Settings|Memory Manager|Evolution|System");
    ok("13.3 registered in the Progress hub; LIFEQUEST hub position untouched",
      win.eval("HUBS.find(h=>h.id==='progress').pages.some(p=>p[0]==='max')") === true && win.eval("HUBS[8].id") === "quest");
    ok("13.4 reachable through search palette and subtabs", (() => {
      win.eval("menuOpen(); document.getElementById('mq').value='project max'; menuRender();");
      const found = /Project MAX/i.test(d.getElementById("mlist").textContent);
      win.eval("menuClose(); showPage('max');");
      const sub = [...d.querySelectorAll("#subtabs button")].map(b => b.textContent.trim()).includes("Project MAX");
      return found && sub;
    })());
    /* --- chat end-to-end with a registered test provider --- */
    win.eval(`MAX.providers.test = { id:"test", label:"Test provider", configured: function(){return true}, send: function(req){ (window.__reqs = window.__reqs || []).push(req); return Promise.resolve({ ok:true, text:"[" + req.agentName + "] echo " + req.userText + (req.system.indexOf("tracker information")>=0 ? " [tracker-context]" : "") + (window.__memFlag ? " [memory: user likes tea]" : "") }); } }; maxState.prefs.providerId = "test";`);
    win.eval("showPage('max'); renderMax(true);");
    d.getElementById("mxConvNew").click();
    ok("14.1 provider status honestly reports the connected provider", /Test provider|Connected/.test(d.getElementById("mxProviderNote").textContent));
    d.getElementById("mxInput").value = "hello agents";
    d.getElementById("mxMode").value = "both";
    win.eval("MAXUI.send()");
    await sleep(120);
    const bubbles = [...d.querySelectorAll("#mxMessages .maxMsg")];
    ok("14.2 both-mode send: one user bubble + two attributed agent bubbles", bubbles.length === 3 &&
      bubbles[0].classList.contains("user") && bubbles[1].classList.contains("past") && bubbles[2].classList.contains("future") &&
      /Past Max/.test(bubbles[1].textContent) && /Future Max/.test(bubbles[2].textContent) && /echo hello agents/.test(bubbles[1].textContent));
    ok("14.3 conversation persisted to the MAX key (and ONLY there)", (() => {
      const raw = win.localStorage.getItem("aalimTrackerMaxV1");
      const trackerRaw = win.localStorage.getItem("aalimTrackerV2") || "";
      return !!raw && raw.includes("hello agents") && !trackerRaw.includes("hello agents");
    })());
    win.eval("maxState.prefs.secondSeesFirst = false; window.__reqs = [];");
    d.getElementById("mxInput").value = "solo check";
    win.eval("MAXUI.send()");
    await sleep(120);
    ok("14.4 secondSeesFirst=false honored through the UI", win.eval("__reqs.length") === 2 &&
      !win.eval("__reqs[1].history.some(h => h.content.indexOf('solo check') >= 0 && h.content.indexOf('Past Max') >= 0)"));
    /* --- memory proposal harvest + approval through UI --- */
    win.eval("window.__memFlag = true;");
    d.getElementById("mxInput").value = "remember this";
    win.eval("MAXUI.send()");
    await sleep(150);
    ok("15.1 a [memory:…] marker in a reply becomes a PENDING proposal, never a stored memory",
      win.eval("MAX.listProposals(maxState,'pending').length") >= 1 && win.eval("maxState.memories.length") === 0 &&
      alerts.some(a => /memory proposal/i.test(a)));
    win.eval("switchMaxTab('memory'); mxMemTab='pending'; renderMax(true);");
    const approveBtn = d.querySelector("#mxMemBody [data-pok]");
    ok("15.2 pending proposal is visible in the Memory Manager", !!approveBtn && /user likes tea/.test(d.getElementById("mxMemBody").textContent));
    d.querySelectorAll("#mxMemBody [data-pok]").forEach(b => b.click());
    ok("15.3 approving through the UI stores memories under the proposing agents", win.eval("maxState.memories.length") === 2 && win.eval("maxState.memories.every(x => x.text === 'user likes tea')") === true && win.eval("MAX.listProposals(maxState,'pending').length") === 0);
    /* --- agent settings through UI --- */
    win.eval("switchMaxTab('agents'); mxAgentSel='past'; renderMax(true);");
    const tone = d.querySelector('#mxAgentForm [data-cfg="communication.tone"]');
    tone.value = "warm but terse";
    d.getElementById("mxCfgSave").click();
    ok("16.1 saving through the form bumps the version and reaches the prompt",
      win.eval("MAX.getAgent(maxState,'past').configVersion") >= 2 && /warm but terse/.test(win.eval("MAX.systemPrompt(maxState,'past')")));
    ok("16.2 config save is snapshotted in Evolution", win.eval("MAX.configHistory(maxState,'past').length") >= 1);
    d.getElementById("mxCfgReset").click();
    ok("16.3 reset restores blank defaults through the UI", win.eval("MAX.getAgent(maxState,'past').config.communication.tone") === "");
    win.eval("switchMaxTab('evolution'); renderMax(true);");
    ok("16.4 Evolution pane shows stats, config history and timeline", /memories/.test(d.getElementById("mxStats").textContent) && d.getElementById("mxCfgHist").textContent.length > 10 && d.getElementById("mxEvents").textContent.length > 10);
    /* --- privacy gating through UI --- */
    win.eval("switchMaxTab('system'); renderMax(true);");
    const studyCb = d.querySelector('#mxPrivacy [data-ta="study"]');
    studyCb.checked = true; studyCb.dispatchEvent(new win.Event("change"));
    win.eval("window.__reqs = []; switchMaxTab('chat'); renderMax(true);");
    d.getElementById("mxInput").value = "context probe";
    win.eval("MAXUI.send()");
    await sleep(120);
    ok("17.1 enabling a tracker toggle exposes ONLY that section to the provider",
      win.eval("__reqs[0].system.indexOf('tracker information') >= 0") === true &&
      win.eval("__reqs[0].system.indexOf('study') >= 0") === true &&
      win.eval("__reqs[0].system.indexOf('economy') >= 0 && maxState.prefs.trackerAccess.economy === false") === false);
    studyCb.checked = false; studyCb.dispatchEvent(new win.Event("change"));
    win.eval("window.__reqs = [];");
    d.getElementById("mxInput").value = "context probe 2";
    win.eval("MAXUI.send()");
    await sleep(120);
    ok("17.2 disabling all toggles removes tracker context entirely", win.eval("__reqs[0].system.indexOf('tracker information')") === -1);
    /* --- isolation from tracker backups & data --- */
    ok("18.1 tracker backup payload contains NO MAX data", await win.eval("backupPayload()").then(bp => {
      const s = JSON.stringify(bp);
      return !s.includes("hello agents") && !s.includes("user likes tea") && !s.includes("aalimTrackerMaxV1");
    }));
    ok("18.2 MAX key separate from tracker key; economy untouched by MAX ops", (() => {
      const keys = []; for (let i = 0; i < win.localStorage.length; i++) keys.push(win.localStorage.key(i));
      return keys.includes("aalimTrackerMaxV1") && win.eval("state.economy !== undefined && state.economy.wallet !== undefined");
    })());
    /* --- import/export + deletion through UI --- */
    const expText = win.eval("MAX.exportAll(maxState)");
    ok("19.1 export is a valid MAX backup", JSON.parse(expText).app === "aalim-max-backup");
    alerts.length = 0;
    ok("19.2 junk import refused with an alert, data unchanged", win.eval("MAXUI.importText('{bad', true)") === false && alerts.some(a => /refused/i.test(a)) && win.eval("maxState.conversations.length") >= 1);
    win.eval("window.__exp = " + JSON.stringify(expText));
    const beforeMerge = win.eval("JSON.stringify(maxState.conversations.map(c=>c.id))");
    win.eval("MAXUI.importText(window.__exp, true)");
    ok("19.3 merge-import of own backup is idempotent (no duplicate conversations)",
      win.eval("JSON.stringify(maxState.conversations.map(c=>c.id))") === beforeMerge);
    d.getElementById("mxDelConfirm").value = "wrong phrase";
    d.getElementById("mxDelBtn").click();
    ok("19.4 delete requires the exact typed phrase", win.eval("maxState.conversations.length") >= 1);
    d.getElementById("mxDelConfirm").value = "DELETE MAX";
    const econBefore = win.eval("JSON.stringify(state.economy.wallet)");
    d.getElementById("mxDelBtn").click();
    ok("19.5 confirmed delete wipes MAX only — tracker economy byte-identical",
      win.eval("maxState.conversations.length") === 0 && win.eval("maxState.memories.length") === 0 && win.eval("JSON.stringify(state.economy.wallet)") === econBefore);
    /* --- storage failure surfacing --- */
    const origSet = win.localStorage.setItem.bind(win.localStorage);
    win.localStorage.setItem = (k, v) => { if (String(k).indexOf("aalimTrackerMaxV1") === 0) throw new Error("quota"); return origSet(k, v); };
    alerts.length = 0;
    win.eval("switchMaxTab('chat'); renderMax(true);");
    d.getElementById("mxConvNew").click();
    ok("20.1 storage failure is surfaced, never silent", alerts.some(a => /could not save/i.test(a)));
    win.localStorage.setItem = origSet;
    d.getElementById("mxConvNew").click();
    ok("20.2 after recovery, saving works again and storage re-syncs with memory", win.eval("maxState.conversations.length") >= 1 && (() => {
      const stored = JSON.parse(win.localStorage.getItem("aalimTrackerMaxV1"));
      return stored.data ? false : stored.conversations.length === win.eval("maxState.conversations.length");
    })());
    /* --- UI source hygiene --- */
    ok("21.1 MAX UI block performs no direct network calls", (() => {
      const idx = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
      const a = idx.indexOf("PROJECT MAX UI"), b = idx.indexOf("/* =======", a + 100);
      const block = idx.slice(a, b > a ? b : a + 40000);
      return !/fetch\(|XMLHttpRequest|WebSocket/.test(block);
    })());
    ok("21.2 no page errors during the whole MAX session", problems.length === 0, problems.slice(0, 3).join(" / "));
  } catch (e) {
    ok("integration harness", false, String(e && e.stack || e).split("\n").slice(0, 4).join(" | "));
  }
  w.window.close();
  const fails = results.filter(r => r.startsWith("FAIL"));
  console.log(results.join("\n"));
  console.log("\n" + (results.length - fails.length) + "/" + results.length + " passed");
  if (problems.length) console.log("page problems:", problems.slice(0, 5).join(" | "));
  else console.log("page problems: none");
  process.exit(0);
}
