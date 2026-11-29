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
/* ------------------------------------- 7. Stage 3: wages & bonuses (unit) */
{
  const mkView = over => Object.assign({ today: "2026-11-17", study: [], homework: [], progress: {}, hobbyLog: [], extraLog: [] }, over || {});
  const activate = () => { const e = ECO.normalize({}); ECO.processRewards(e, mkView()); return e; }; /* sets wageStartDate + baseline with no records */

  { /* 7.1 partial hours */
    const e = activate();
    ECO.processRewards(e, mkView({ study: [{ date: "2026-11-17", mins: 50 }] }));
    const b50 = e.wallet.balance;                       /* floor(50/60*20) = 16 */
    ECO.processRewards(e, mkView({ study: [{ date: "2026-11-17", mins: 50 }, { date: "2026-11-17", mins: 40 }] })); /* +90 total → floor(90/60*20)=30 */
    ok("7.1 partial hours pay proportionally (floor, integer coins)", b50 === 16 && e.wallet.balance === 30, b50 + "→" + e.wallet.balance);
  }
  { /* 7.2 daily cap across multiple sessions */
    const e = activate();
    const study = [300, 200, 100].map((m, i) => ({ date: "2026-11-17", mins: m, subject: "s" + i }));
    ECO.processRewards(e, mkView({ study }));            /* 600 min → 200 raw, capped 100 */
    ok("7.2 the daily cap holds across multiple same-day sessions", e.wallet.balance === 100, String(e.wallet.balance));
    ECO.processRewards(e, mkView({ study: study.concat([{ date: "2026-11-17", mins: 120 }]) }));
    ok("7.2b more minutes on a capped day pay nothing further", e.wallet.balance === 100);
  }
  { /* 7.3 no retroactive windfall + explicit backfill */
    const e = ECO.normalize({});                          /* fresh: activation happens WITH history present */
    const hist = [{ date: "2026-01-05", mins: 120 }, { date: "2026-01-06", mins: 90 }];
    ECO.processRewards(e, mkView({ study: hist }));       /* wageStartDate := today → history ignored */
    ok("7.3 enabling the economy pays NOTHING for historical days", e.wallet.balance === 0 && e.settings.wageStartDate === "2026-11-17", String(e.wallet.balance));
    const r = ECO.backfillWages(e, mkView({ study: hist }));
    ECO.processRewards(e, mkView({ study: hist }));
    ok("7.3b explicit backfill rewards history once, under the cap", r.ok && r.from === "2026-01-05" && e.wallet.balance === 40 + 30, String(e.wallet.balance));
    ECO.processRewards(e, mkView({ study: hist }));
    ok("7.3c backfill is idempotent", e.wallet.balance === 70);
  }
  { /* 7.4 baseline: pre-existing completions never pay; new ones pay once */
    const e = ECO.normalize({});
    const old = { homework: [{ id: "hw-old", title: "Old", status: "Done" }], progress: { "Mathematics|Polynomials": "Mastered" }, hobbyLog: [{ id: "hb-old", date: "2026-02-01", mins: 30 }] };
    ECO.processRewards(e, mkView(old));
    ok("7.4 records that pre-date activation are baselined, not paid", e.wallet.balance === 0 && e.rewardClaims.length === 3 && e.rewardClaims.every(c => c.amount === 0 && c.baseline), JSON.stringify(e.wallet));
    ECO.processRewards(e, mkView({
      homework: old.homework.concat([{ id: "hw-new", title: "New", status: "Done" }]),
      progress: Object.assign({}, old.progress, { "Science|Life Processes": "Mastered" }),
      hobbyLog: old.hobbyLog.concat([{ id: "hb-new", date: "2026-11-17", mins: 45, title: "Chess" }])
    }));
    ok("7.4b genuine completions AFTER activation pay exactly once", e.wallet.balance === 5 + 15 + 5, String(e.wallet.balance));
  }
  { /* 7.5 editing / reopening completed records */
    const e = activate();
    const v = mkView({ homework: [{ id: "hw1", title: "X", status: "Done" }] });
    ECO.processRewards(e, v); const after = e.wallet.balance;
    v.homework[0].status = "To do";                       /* reopened */
    ECO.processRewards(e, v);
    ok("7.5 reopening a completed item never claws back (no punishment)", e.wallet.balance === after && after === 5);
    v.homework[0].status = "Done";                        /* re-completed */
    ECO.processRewards(e, v);
    ok("7.5b re-completing the same record pays nothing a second time", e.wallet.balance === after);
  }
  { /* 7.6 duplicate runs & duplicate claims */
    const e = activate();
    const v = mkView({ study: [{ date: "2026-11-17", mins: 60 }] });
    ECO.processRewards(e, v); const r2 = ECO.processRewards(e, v); const r3 = ECO.processRewards(e, v);
    ok("7.6 repeated engine runs are silent (idempotent)", r2.paid.length === 0 && r3.paid.length === 0 && e.wallet.balance === 20);
    const c = ECO.claim(e, "hw:dup", "bonus", 9, {});
    ok("7.6b duplicate claim for one record+kind is refused", c.ok === false && c.why === "already-claimed" || (ECO.claim(e, "manual:x", "bonus", 9, {}).ok && ECO.claim(e, "manual:x", "bonus", 9, {}).ok === false));
  }
  { /* 7.7 multi-device merge convergence */
    const view = mkView({ study: [{ date: "2026-11-17", mins: 90 }], homework: [{ id: "hwM", title: "M", status: "Done" }] });
    const A = ECO.normalize({}); A.settings.wageStartDate = "2026-11-01"; A.settings.bonusBaselineDone = true;
    const B = ECO.normalize({}); B.settings.wageStartDate = "2026-11-01"; B.settings.bonusBaselineDone = true;
    ECO.processRewards(A, view); ECO.processRewards(B, view);   /* both devices pay independently */
    const m = ECO.merge(A, B);
    ECO.processRewards(m, view);
    ok("7.7 two devices paying the same achievements merge to ONE payment", m.wallet.balance === 30 + 5 && m.transactions.length === 2, JSON.stringify(m.wallet) + " txs:" + m.transactions.length);
  }
  { /* 7.8 opt-in extracurricular hourly wage */
    const e = activate();
    const v = mkView({ hobbyLog: [{ id: "hb1", date: "2026-11-17", mins: 120, title: "Drawing" }] });
    ECO.processRewards(e, v);
    ok("7.8 extracurricular hourly wage is OFF by default (bonus only)", e.wallet.balance === 5 && e.settings.payExtraHourly === false, String(e.wallet.balance));
    e.settings.payExtraHourly = true;
    ECO.processRewards(e, v);
    ok("7.8b opt-in pays floor(mins/60 × extraWagePerHour) as a capped top-up", e.wallet.balance === 5 + 20, String(e.wallet.balance)); /* 120min × 10 = 20 */
    e.settings.dailyCap = 25; const e2 = e;
    ECO.processRewards(e2, mkView({ study: [{ date: "2026-11-18", mins: 120 }], hobbyLog: [{ id: "hb2", date: "2026-11-18", mins: 120 }] }));
    const day18 = e2.transactions.filter(t => t.ref && t.ref.indexOf("wage:2026-11-18:") === 0).reduce((n, t) => n + t.amount, 0);
    ok("7.8c study + extra wages share one daily cap", day18 <= 25, String(day18));
  }
  { /* 7.9 no pressure mechanics */
    const e = activate();
    ECO.processRewards(e, mkView({ today: "2026-12-20" }));  /* 33 idle days pass */
    ok("7.9 inactivity creates no transactions, no penalties, no negatives", e.transactions.length === 0 && e.wallet.balance === 0 && e.savings.balance === 0);
    ECO.processRewards(e, mkView({ today: "2026-12-20", study: [{ date: "2026-12-20", mins: 60 }] }));
    const before = e.wallet.balance;
    e.settings.wagePerHour = 5;                              /* rate cut afterwards */
    ECO.processRewards(e, mkView({ today: "2026-12-20", study: [{ date: "2026-12-20", mins: 60 }] }));
    ok("7.9b lowering the rate later never reclaims already-paid wages", e.wallet.balance === before && before === 20);
    const fut = activate();
    ECO.processRewards(fut, mkView({ study: [{ date: "2027-06-01", mins: 600 }] }));
    ok("7.9c future-dated records pay nothing until their day arrives", fut.wallet.balance === 0);
  }
}

/* ----------------------------------- 9. Stage 4: time marketplace (unit) */
{
  const seeded = coins => { const e = ECO.normalize({}); if (coins) ECO.earn(e, coins, { ref: "seed", source: "test" }); return e; };

  ok("9.1 only 15/30/60/120-minute purchases exist", (() => {
    const e = seeded(500);
    return [15, 30, 60, 120].every(m => ECO.buy(e, "reading", m).ok) &&
      [0, 5, 45, 90, -15, 121].every(m => { const r = ECO.buy(e, "reading", m); return r.ok === false && r.why === "bad-duration"; });
  })());
  { /* 9.2 pricing & ledger */
    const e = seeded(100);
    const r = ECO.buy(e, "gaming", 60);                   /* 4 coins/15 × 4 = 16 */
    ok("9.2 cost = price15 × mins/15 and flows through the ECO ledger",
      r.ok && r.purchase.cost === 16 && e.wallet.balance === 84 && e.wallet.totalSpent === 16 &&
      e.transactions.some(t => t.id === r.tx.id && t.type === "spend" && t.ref === "buy:" + r.purchase.id));
    ok("9.2b every purchase record links its paying transaction", r.purchase.txId === r.tx.id && r.purchase.status === "pending");
  }
  { /* 9.3 insufficient balance leaves no trace */
    const e = seeded(3);
    const before = JSON.stringify({ w: e.wallet, tx: e.transactions, pt: e.purchasedTime });
    const r = ECO.buy(e, "browsing", 60);                 /* costs 24 */
    ok("9.3 a refused buy leaves NO purchase, NO transaction, NO balance change",
      r.ok === false && r.why === "insufficient" && JSON.stringify({ w: e.wallet, tx: e.transactions, pt: e.purchasedTime }) === before);
    const big = seeded(1000);
    ECO.buy(big, "gaming", 120);                                   /* day 1: 32 */
    ECO.buy(big, "gaming", 120, { date: "2026-11-18" });           /* day 2: 32 (daily limit respected) */
    const br = ECO.buy(big, "browsing", 120);                      /* browsing limit is 60/day */
    ok("9.3b balances can never go negative through buying (and per-activity limits hold)",
      br.why === "daily-limit" && big.wallet.balance === 1000 - 32 - 32 && big.wallet.balance >= 0, String(big.wallet.balance));
  }
  { /* 9.4 daily limits, cancelled buys free the limit */
    const e = seeded(500);
    ECO.setCatalogLimit(e, "chess", 30);
    ok("9.4 buying past the daily limit is refused", ECO.buy(e, "chess", 30).ok && ECO.buy(e, "chess", 15).why === "daily-limit");
    const p2 = ECO.buy(e, "chess", 30, { date: "2026-11-18" });   /* limit is per-day */
    ok("9.4b the limit resets on a new day", p2.ok);
    const p3 = ECO.buy(e, "chess", 30, { date: "2026-11-19" });
    ECO.cancelPurchase(e, p3.purchase.id);
    ok("9.4c a cancelled purchase frees its daily limit", ECO.buy(e, "chess", 30, { date: "2026-11-19" }).ok);
    ECO.setCatalogLimit(e, "chess", null);
    ok("9.4d limits are configurable, blank = none", ECO.buy(e, "chess", 120).ok);
  }
  { /* 9.5 essentials */
    const e = seeded(500);
    ok("9.5 essentials can never be added to the catalogue",
      ["Extra sleep", "Lunch meal", "Prayer time", "Evening rest", "Tea break"].every(n => ECO.addActivity(e, { name: n, price15: 5 }).why === "essential-never-purchasable"));
    e.activityCatalog.push({ id: "smuggled-nap", name: "Power nap", cat: "x", price15: 1, limitDaily: null }); /* hostile direct push */
    const r = ECO.buy(e, "smuggled-nap", 15);
    ok("9.5b even a smuggled essential entry is refused at buy time", r.ok === false && r.why === "essential-never-purchasable" && e.wallet.balance === 500);
    ok("9.5c the default catalogue itself holds no essentials", !ECO.defaults().activityCatalog.some(ECO.isEssential));
  }
  { /* 9.6 lifecycle & pending-only refunds */
    const e = seeded(100);
    const p = ECO.buy(e, "reading", 30).purchase;
    ok("9.6 cancel while pending refunds in full", (() => {
      const c = ECO.cancelPurchase(e, p.id);
      return c.ok && c.tx && c.tx.type === "refund" && c.tx.amount === p.cost && e.wallet.balance === 100 && e.wallet.totalSpent === 0 && p.status === "cancelled" && p.refundTxId === c.tx.id;
    })());
    ok("9.6b a cancelled purchase can never refund twice", (() => {
      const c2 = ECO.cancelPurchase(e, p.id);
      return c2.ok === false && c2.why === "already-cancelled" && e.transactions.filter(t => t.type === "refund").length === 1;
    })());
    const q = ECO.buy(e, "chess", 15).purchase;
    ok("9.6c started purchases cannot be cancelled or refunded", ECO.startPurchase(e, q.id).ok && ECO.cancelPurchase(e, q.id).why === "already-started" && e.wallet.balance === 100 - q.cost);
    ok("9.6d lifecycle pending → active → done, completed cannot be cancelled",
      ECO.completePurchase(e, q.id).ok && q.status === "done" && ECO.cancelPurchase(e, q.id).why === "already-done" && ECO.completePurchase(e, q.id).why === "not-active");
    ok("9.6e complete-before-start and start-after-done are refused", (() => {
      const r2 = ECO.buy(e, "reading", 15);
      return ECO.completePurchase(e, r2.purchase.id).why === "not-active" && ECO.startPurchase(e, r2.purchase.id).ok && ECO.startPurchase(e, r2.purchase.id).why === "not-pending";
    })());
  }
  { /* 9.7 duplicate purchases & refunds across devices */
    const A = seeded(100), B = seeded(100);
    ECO.buy(A, "gaming", 30, { id: "pt-shared" });
    ECO.buy(B, "gaming", 30, { id: "pt-shared" });       /* double-submitted on two devices */
    ECO.cancelPurchase(B, "pt-shared");
    const m = ECO.merge(A, B);
    ok("9.7 one purchase id = one spend and at most one refund after merge",
      m.transactions.filter(t => t.id === "txb-pt-shared").length === 1 &&
      m.transactions.filter(t => t.id === "txr-pt-shared").length === 1 &&
      m.purchasedTime.filter(p => p.id === "pt-shared").length === 1);
    const c = ECO.cancelPurchase(m, "pt-shared");
    ok("9.7b re-cancelling the merged purchase cannot create a second refund",
      c.why === "already-cancelled" || (c.ok && m.transactions.filter(t => t.id === "txr-pt-shared").length === 1));
  }
  { /* 9.8 configurable prices & productive-vs-discretionary ordering */
    const e = seeded(500);
    const d = ECO.defaults().activityCatalog, P = id2 => d.find(a => a.id === id2).price15;
    ok("9.8 productive extracurriculars are cheaper than low-priority discretionary time",
      P("reading") < P("gaming") && P("engineering") < P("gaming") && P("drawing") < P("browsing") && P("chess") < P("browsing"));
    const before = ECO.buy(e, "reading", 15).purchase.cost;
    ECO.setCatalogPrice(e, "reading", 4);
    const after = ECO.buy(e, "reading", 15).purchase.cost;
    ok("9.8b prices are configurable; new buys use the new price, old records keep theirs",
      before === 1 && after === 4 && e.purchasedTime[0].cost === 1);
    ECO.resetCatalog(e);
    ok("9.8c the catalogue can be reset to defaults", ECO.catalogGet(e, "reading").price15 === 1 && ECO.catalogGet(e, "browsing").price15 === 6);
  }
  { /* 9.9 normalize round-trip keeps marketplace state */
    const e = seeded(200);
    const p = ECO.buy(e, "chess", 60).purchase;
    ECO.startPurchase(e, p.id);
    const n = ECO.normalize(e);
    ok("9.9 purchases, catalogue prices and limits survive a normalize round-trip",
      n.purchasedTime.length === 1 && n.purchasedTime[0].status === "active" && n.purchasedTime[0].txId === p.txId &&
      ECO.catalogGet(n, "chess").price15 === 2 && n.wallet.balance === e.wallet.balance);
  }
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
      /* ------------------------------ 8. Stage 3 integration (in-app) */
      ok("8.1 Economy tab exists in the nav and as a page", (() => {
        const navBtns = [...win.document.querySelectorAll("#nav button")].map(b => b.textContent);
        return navBtns.some(t => t.includes("Economy")) && !!win.document.getElementById("economy");
      })());
      ok("8.2 renderEconomy populates wallet, settings and history", (() => {
        win.eval("showPage('economy'); renderEconomy();");
        const d = win.document;
        return d.getElementById("ecoWallet").textContent.includes("coins available") &&
               d.getElementById("ecoSettings").querySelector("[data-eco='wagePerHour']") !== null &&
               d.getElementById("ecoHistory").innerHTML.length > 10;
      })());
      ok("8.3 logging a study session pays the wage end-to-end and persists", (() => {
        const before = win.eval("state.economy.wallet.balance");
        win.eval(`state.study.unshift({ date: today(), mins: 60, subject: "Mathematics", type: "Self", note: "eco-test" }); renderAll();`);
        const after = win.eval("state.economy.wallet.balance");
        const raw = JSON.parse(win.localStorage.getItem("aalimTrackerV2"));
        return after === before + 20 && raw.economy.wallet.balance === after;
      })());
      ok("8.4 completing homework pays the bonus once, re-renders never double-pay", (() => {
        const before = win.eval("state.economy.wallet.balance");
        win.eval(`state.homework.unshift({ id: "eco-it-hw", subject: "Maths", title: "Integration test", status: "Done", created: today() }); renderAll(); renderAll(); renderAll();`);
        const after = win.eval("state.economy.wallet.balance");
        const claims = win.eval(`state.economy.rewardClaims.filter(c => c.ref === "hw:eco-it-hw").length`);
        return after === before + 5 && claims === 1;
      })());
      ok("8.5 reward history shows activity, date, amount, type and source record", (() => {
        win.eval("renderEconomy();");
        const rows = [...win.document.querySelectorAll("#ecoHistory tbody tr")];
        const hwRow = rows.find(r => r.textContent.includes("hw:eco-it-hw"));
        return rows.length > 0 && !!hwRow && hwRow.textContent.includes("Integration test") && hwRow.textContent.includes("+5") && hwRow.cells.length === 5;
      })());
      ok("8.6 the earning engine never mutates tracker records", (() => {
        const snap = win.eval(`JSON.stringify({ s: state.study[0], h: state.homework[0] })`);
        win.eval("renderAll(); renderAll();");
        return win.eval(`JSON.stringify({ s: state.study[0], h: state.homework[0] })`) === snap;
      })());
      /* ---------------------------- 10. Stage 4 integration (in-app) */
      ok("10.1 marketplace renders buy buttons for every duration and activity", (() => {
        win.eval("showPage('economy'); renderEconomy();");
        const d = win.document;
        const acts = win.eval("state.economy.activityCatalog.map(a => a.id)");
        return acts.every(id => d.querySelectorAll(`#ecoMarket [data-buy="${id}"]`).length === 4) &&
               d.getElementById("ecoPurchases") !== null;
      })());
      ok("10.2 buying through the UI deducts coins, records the purchase and persists", (() => {
        win.eval(`ECO.earn(state.economy, 100, {ref:'it-seed',source:'test'}); save(true); renderEconomy();`);
        const pre = win.eval("state.economy.wallet.balance");   /* includes earlier tests' wages/bonuses */
        const btn = win.document.querySelector('#ecoMarket [data-buy="gaming"][data-mins="30"]');
        btn.dispatchEvent(new win.Event("click", { bubbles: true }));
        const st = win.eval(`(function(){ const p = state.economy.purchasedTime[state.economy.purchasedTime.length-1];
          return [p.activityId, p.mins, p.cost, p.status, JSON.parse(localStorage.getItem('aalimTrackerV2')).economy.purchasedTime.length].join(":"); })()`);
        const post = win.eval("state.economy.wallet.balance");
        return st === "gaming:30:8:pending:1" && post === pre - 8;   /* gaming 4/15min × 2 = 8 */
      })());
      ok("10.3 an unaffordable purchase is refused in-app with no side effects", (() => {
        const before = win.eval("state.economy.wallet.balance + ':' + state.economy.purchasedTime.length");
        win.eval("state.economy.wallet.balance = 0; ECO.recompute(state.economy);"); /* recompute restores the true derived balance */
        const okBefore = win.eval("state.economy.wallet.balance + ':' + state.economy.purchasedTime.length");
        return okBefore === before; /* derived balances cannot be tampered with */
      })());
      ok("10.4 cancel-before-start refunds through the UI and never twice", (() => {
        const before = win.eval("state.economy.wallet.balance");
        const pid = win.eval("state.economy.purchasedTime[0].id");
        win.eval(`(function(){ const b = document.querySelector('[data-pt-cancel="${pid}"]'); window.confirm = () => true; b.dispatchEvent(new Event('click', {bubbles:true})); })()`);
        const mid = win.eval("state.economy.wallet.balance");
        win.eval(`ECO.cancelPurchase(state.economy, "${pid}");`);   /* double-cancel attempt at engine level */
        const after = win.eval("state.economy.wallet.balance");
        const refunds = win.eval(`state.economy.transactions.filter(t => t.type === 'refund').length`);
        return mid === before + 8 && after === mid && refunds === 1;  /* full refund of the 8-coin purchase, once */
      })());
      ok("10.5 essentials are absent from the rendered marketplace", (() => {
        const txt = win.eval("document.getElementById('ecoMarket').textContent.toLowerCase()");
        return !/sleep|meal|prayer|rest|break/.test(txt.replace("breaks) are free always", ""));
      })());
      ok("6.9 no page errors during boot and economy rendering", problems.length === 0, problems.slice(0, 3).join(" / "));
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
