/* Personal Economy tests — unit (econ.js direct) + integration (jsdom boot).
   Usage: NODE_PATH=<jsdom dir> node tests/economy.js
   Stage 2 covers the data model, migration, ledger integrity and merge.
   Later stages append their own sections here. */
const path = require("path");
const fs = require("fs");
const { JSDOM, VirtualConsole } = require("jsdom");

const ROOT = path.resolve(__dirname, "..");
const ECO = require(path.resolve(ROOT, "econ.js"));

const results = [];
const ok = (name, cond, extra) => results.push((cond ? "PASS" : "FAIL") + " | " + name + (extra ? " | " + extra : ""));

/* ------------------------------------------------------- 1. model shape */
{
  const d = ECO.defaults();
  ok("2.1 economy defaults match the agreed shape",
    d.version === 1 && d.wallet.balance === 0 && d.wallet.totalEarned === 0 && d.wallet.totalSpent === 0 &&
    d.savings.balance === 0 && Array.isArray(d.savings.goals) && Array.isArray(d.transactions) &&
    Array.isArray(d.rewardClaims) && Array.isArray(d.activityCatalog) && Array.isArray(d.purchasedTime) &&
    typeof d.settings === "object" && Array.isArray(d.absoluteInvestment.entries) &&
    d.absoluteInvestment.annualInflationRate === null && d.absoluteInvestment.additionalGrowthRate === 0.04);
  ok("2.2 the marketplace holds no essential activity (sleep/meals/prayer/rest stay free)",
    !d.activityCatalog.some(a => /sleep|meal|eat|prayer|rest|break/i.test(a.id + " " + a.name)));
  ok("2.3 default prices keep the agreed ordering (reading low … browsing high)",
    (() => {
      const p = id => d.activityCatalog.find(a => a.id === id).price15;
      return p("reading") <= p("chess") && p("chess") < p("gaming") && p("gaming") < p("browsing");
    })());
}

/* --------------------------------------------- 2. migration & sanitize */
{
  const legacy = { study: [{ d: "2026-01-01", mins: 50 }], tasks: [{ t: "x" }], settings: { theme: "dark" } };
  const n = ECO.normalize(legacy);
  ok("2.4 a legacy state without economy gains defaults and keeps its data",
    n.wallet.balance === 0 && n.transactions.length === 0 && legacy.study.length === 1 && n !== legacy);
  const garbage = ECO.normalize({
      wallet: { balance: -500, totalEarned: "lots" },
      transactions: [{ type: "spend", amount: -40 }, { type: "nonsense", amount: 5 }, { type: "earn", amount: 30 }, { type: "earn", amount: 30, id: "dup" }, { type: "earn", amount: 7, id: "dup" }],
      rewardClaims: [{ ref: "hw:1", kind: "homework" }, { ref: "hw:1", kind: "homework" }, { ref: "hw:1", kind: "chapter" }],
      savings: { goals: [{ id: "g1", name: "Kit", target: 100 }, { id: "g1", name: "Dup", target: 5 }] },
      absoluteInvestment: { annualInflationRate: -3, additionalGrowthRate: undefined }
  });
  /* kept: spend|−40→40, earn30, earn30(id dup); dropped: nonsense type, earn7(dup id) */
  ok("2.5 hostile input is sanitised: no negative magnitudes, no dup ids, no dup claims",
    garbage.transactions.length === 3 && garbage.transactions.every(t => t.type === "adjust" ? true : t.amount >= 0) &&
    garbage.rewardClaims.length === 2 && garbage.savings.goals.length === 1 &&
    garbage.absoluteInvestment.annualInflationRate === 0);
  ok("2.6 derived balances ignore stored totals and follow the ledger",
    garbage.wallet.balance === 30 + 30 - 40 && garbage.wallet.totalEarned === 60 && garbage.wallet.totalSpent === 40,
    JSON.stringify(garbage.wallet));
}

/* ---------------------------------------------------- 3. ledger guards */
{
  const e = ECO.normalize({});
  ECO.earn(e, 50, { ref: "study:2026-01-01", source: "wage" });
  const bad = ECO.spend(e, 80, { ref: "buy:1" });
  ok("3.1 spending more than the balance is refused", !bad.ok && bad.why === "insufficient" && e.wallet.balance === 50);
  const zero = ECO.spend(e, 0, {});
  ok("3.2 zero-amount spends are refused", !zero.ok && e.wallet.balance === 50);
  const good = ECO.spend(e, 20, { ref: "buy:1" });
  ok("3.3 a valid spend deducts exactly its amount", good.ok && e.wallet.balance === 30 && e.wallet.totalSpent === 20);
  const r = ECO.refund(e, 20, { ref: "buy:1", note: "cancelled pending allocation" });
  ok("3.4 a refund returns the coins and nets totalSpent", r.ok && e.wallet.balance === 50 && e.wallet.totalSpent === 0);
  const s1 = ECO.toSavings(e, 30, {});
  const s2 = ECO.toSavings(e, 30, {});
  ok("3.5 savings transfers respect the wallet", s1.ok && !s2.ok && e.wallet.balance === 20 && e.savings.balance === 30);
  const w1 = ECO.fromSavings(e, 10, {});
  const w2 = ECO.fromSavings(e, 100, {});
  ok("3.6 savings withdrawals respect the savings balance", w1.ok && !w2.ok && e.savings.balance === 20 && e.wallet.balance === 30);
  ok("3.7 no path can drive a balance negative", e.wallet.balance >= 0 && e.savings.balance >= 0);
}

/* ------------------------------------------------- 4. claims & corrections */
{
  const e = ECO.normalize({});
  const c1 = ECO.claim(e, "hw:42", "homework", 5, { source: "bonus" });
  const c2 = ECO.claim(e, "hw:42", "homework", 5, { source: "bonus" });
  const c3 = ECO.claim(e, "hw:42", "chapter", 10, { source: "bonus" });
  ok("4.1 the same record+kind can never be rewarded twice", c1.ok && !c2.ok && c2.why === "already-claimed" && c3.ok);
  ok("4.2 reopening a task changes nothing: claims are keyed by record, not state",
    ECO.claimed(e, "hw:42", "homework") === true && e.rewardClaims.filter(c => c.ref === "hw:42" && c.kind === "homework").length === 1);
  const before = JSON.stringify(e.transactions[0]);
  const adj = ECO.adjust(e, -5, { ref: "hw:42", note: "correction: bonus was overstated" });
  ok("4.3 corrections are new audited transactions; history is untouched",
    adj.ok && e.transactions.length === 3 && JSON.stringify(e.transactions[0]) === before &&
    e.transactions[2].type === "adjust" && e.transactions[2].amount === -5 && e.wallet.balance === 10);
}

/* ------------------------------------------------------------ 5. merge */
{
  const a = ECO.normalize({});
  ECO.earn(a, 40, { id: "tx-a1" });
  ECO.claim(a, "hw:1", "homework", 5, { id: "cl-a1" });
  const b = ECO.normalize({});
  ECO.earn(b, 40, { id: "tx-a1" });                       /* same tx from another device */
  ECO.earn(b, 25, { id: "tx-b1" });
  ECO.claim(b, "hw:1", "homework", 5, { id: "cl-a1" });
  const m = ECO.merge(a, b);
  ok("5.1 merge unions transactions and claims by id — sync cannot double-pay",
    m.transactions.length === 3 && m.rewardClaims.length === 1 && m.wallet.balance === 70 && m.wallet.totalEarned === 70,
    JSON.stringify(m.wallet));
  const self = ECO.merge(a, a);
  ok("5.2 merging a state with itself changes nothing", self.transactions.length === 2 && self.wallet.balance === 45);
}

/* ------------------------------------------------- 6. app integration */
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
      get length() { return store.size; }
    }
  });
}
const vc = new VirtualConsole();
const problems = [];
vc.on("jsdomError", e => { const m = String(e.message || e); if (!m.includes("scrollTo")) problems.push("jsdomError: " + m); });
vc.on("error", (...a) => problems.push("console.error: " + a.join(" ")));

JSDOM.fromFile(path.resolve(ROOT, "index.html"), {
  runScripts: "dangerously", resources: "usable", pretendToBeVisual: true,
  beforeParse: memoryStorage, virtualConsole: vc
}).then(w => {
  const win = w.window;
  setTimeout(async () => {
    try {
      ok("6.1 the app boots with the economy module", !!win.__appBooted && typeof win.ECO === "object");
      ok("6.2 a fresh state carries a defaulted economy", (() => {
        const e = win.eval("state.economy");
        return !!e && e.version === 1 && e.wallet.balance === 0 && Array.isArray(e.transactions);
      })());
      ok("6.3 saving persists the economy inside the existing storage key", (() => {
        win.eval("ECO.earn(state.economy, 12, {ref:'test:1', source:'test'}); save(true);");
        const raw = JSON.parse(win.localStorage.getItem("aalimTrackerV2"));
        return !!raw.economy && raw.economy.wallet.balance === 12 && raw.economy.transactions.length === 1;
      })());
      const bp = JSON.parse(await win.eval("backupPayload()"));
      ok("6.4 backup/export carries the whole economy", !!bp.data.economy && bp.data.economy.wallet.balance === 12);
      ok("6.5 mergeState (import + sync path) unions economy without duplicates", (() => {
        const out = win.eval(`(function(){
          const other = normalize({});
          ECO.earn(other.economy, 12, {id: state.economy.transactions[0].id});
          ECO.earn(other.economy, 8, {id: 'tx-other'});
          const m = mergeState(state, other);
          return m.economy.wallet.balance + ':' + m.economy.transactions.length + ':' + state.study.length;
        })()`);
        return out === "20:2:0";
      })());
      ok("6.6 existing navigation still renders", win.document.getElementById("nav").childElementCount > 10);
      ok("6.7 service worker will cache econ.js", fs.readFileSync(path.join(ROOT, "sw.js"), "utf8").includes('"econ.js"'));
      ok("6.8 index.html loads econ.js before the inline app script", (() => {
        const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
        return html.indexOf('src="econ.js"') > -1 && html.indexOf('src="econ.js"') < html.indexOf("const STORAGE_KEY");
      })());
      ok("6.9 no page errors during boot", problems.length === 0, problems.slice(0, 3).join(" / "));
    } catch (e) {
      ok("integration harness", false, String(e && e.message));
    }
    const fails = results.filter(r => r.startsWith("FAIL"));
    console.log(results.join("\n"));
    console.log(`\n${results.length - fails.length}/${results.length} passed`);
    if (problems.length) console.log("page problems:", problems.slice(0, 5).join(" | "));
    else console.log("page problems: none");
    process.exit(0);
  }, 1200);
}).catch(e => { console.log(results.join("\n")); console.log("HARNESS ERROR", e); process.exit(1); });
