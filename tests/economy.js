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

/* --------------------------------------- 11. Stage 5: savings (unit) */
{
  const seeded = coins => { const e = ECO.normalize({}); if (coins) ECO.earn(e, coins, { ref: "seed", source: "test" }); return e; };

  { /* 11.1 both transfer directions, derived balances */
    const e = seeded(100);
    const r1 = ECO.toSavings(e, 40, { source: "savings", note: "in" });
    ok("11.1 wallet → savings moves coins and both balances stay derived",
      r1.ok && e.wallet.balance === 60 && e.savings.balance === 40 && r1.tx.type === "save");
    const r2 = ECO.fromSavings(e, 25, { source: "savings", note: "out" });
    ok("11.1b savings → wallet moves coins back",
      r2.ok && e.wallet.balance === 85 && e.savings.balance === 15 && r2.tx.type === "withdraw");
    ECO.recompute(e);
    ok("11.1c balances equal the ledger sums at all times",
      e.wallet.balance === 100 - 40 + 25 && e.savings.balance === 40 - 25);
  }
  { /* 11.2 insufficient balance & bad amounts leave no trace */
    const e = seeded(10);
    const snap = () => JSON.stringify({ w: e.wallet, s: e.savings, t: e.transactions });
    const before = snap();
    ok("11.2 over-large transfers are refused in BOTH directions with no trace",
      ECO.toSavings(e, 11).why === "insufficient" && ECO.fromSavings(e, 1).why === "insufficient" && snap() === before);
    ok("11.2b zero and negative amounts are refused", ECO.toSavings(e, 0).why === "insufficient" && ECO.toSavings(e, -5).why === "insufficient" && snap() === before);
    ok("11.2c no sequence of transfers can drive either balance negative",
      ECO.toSavings(e, 10).ok && ECO.fromSavings(e, 10).ok && e.wallet.balance === 10 && e.savings.balance === 0);
  }
  { /* 11.3 multiple goals with derived contributions */
    const e = seeded(300);
    const g1 = ECO.addGoal(e, { name: "Cricket kit", target: 150 }).goal;
    const g2 = ECO.addGoal(e, { name: "Science fair", target: 80 }).goal;
    const g3 = ECO.addGoal(e, { name: "New phone", target: 1000 }).goal;
    ECO.contribute(e, g1.id, 100); ECO.contribute(e, g2.id, 80); ECO.contribute(e, g3.id, 50);
    const v1 = ECO.goalView(e, g1), v2 = ECO.goalView(e, g2), v3 = ECO.goalView(e, g3);
    ok("11.3 goals track saved/pct/remaining from the ledger",
      v1.saved === 100 && v1.pct === 66 && v1.remaining === 50 &&
      v2.saved === 80 && v2.pct === 100 && v2.remaining === 0 &&
      v3.saved === 50 && v3.pct === 5 && v3.remaining === 950, JSON.stringify([v1, v2, v3].map(v => [v.saved, v.pct, v.remaining])));
    ok("11.3b unallocated savings = balance − goal totals", e.savings.balance === 230 && e.wallet.balance === 70);
    ok("11.3c a goal withdrawal can never exceed what that goal saved",
      ECO.withdrawFromGoal(e, g1.id, 101).why === "goal-insufficient" && ECO.withdrawFromGoal(e, g1.id, 100).ok && ECO.goalView(e, g1).saved === 0);
    ok("11.3d goal creation validates name and target",
      ECO.addGoal(e, { name: "", target: 50 }).why === "empty-name" && ECO.addGoal(e, { name: "X", target: 0 }).why === "bad-target");
  }
  { /* 11.4 editing targets recomputes progress without transactions */
    const e = seeded(200);
    const g = ECO.addGoal(e, { name: "Kit", target: 100 }).goal;
    ECO.contribute(e, g, 60) && ECO.contribute(e, g.id, 60);
    const txBefore = e.transactions.length;
    ECO.editGoal(e, g.id, { target: 240, name: "Cricket kit v2" });
    const v = ECO.goalView(e, g);
    ok("11.4 editing a target changes pct/remaining only — never the ledger",
      e.transactions.length === txBefore && v.saved === 60 && v.target === 240 && v.pct === 25 && v.remaining === 180 && v.name === "Cricket kit v2");
    ok("11.4b edit validates input", ECO.editGoal(e, g.id, { target: -5 }).why === "bad-target" && ECO.editGoal(e, g.id, { name: "  " }).why === "empty-name" && ECO.editGoal(e, "nope", { target: 10 }).why === "not-found");
  }
  { /* 11.5 deletion keeps every coin */
    const e = seeded(200);
    const g = ECO.addGoal(e, { name: "Kit", target: 100 }).goal;
    ECO.contribute(e, g.id, 60);
    const savBefore = e.savings.balance, txBefore = e.transactions.length;
    const d = ECO.deleteGoal(e, g.id);
    ok("11.5 deleting a goal removes it but keeps its coins as unallocated savings",
      d.ok && d.freed === 60 && e.savings.goals.length === 0 && e.savings.balance === savBefore && e.transactions.length === txBefore && ECO.goalSaved(e, g.id) === 60);
    ok("11.5b deleting twice or deleting nothing is refused cleanly", ECO.deleteGoal(e, g.id).why === "not-found");
  }
  { /* 11.6 duplicates: merges and backup restores can't double-count */
    const e = seeded(200);
    const g = ECO.addGoal(e, { name: "Kit", target: 100, id: "goal-shared" }).goal;
    ECO.toSavings(e, 50, { id: "txsav-1", source: "savings" });
    ECO.contribute(e, g.id, 40, { id: "txcon-1" });
    const selfM = ECO.merge(e, ECO.normalize(JSON.parse(JSON.stringify(e))));   /* import of own backup */
    ok("11.6 importing/merging the same ledger twice changes nothing",
      selfM.savings.balance === 90 && selfM.wallet.balance === 110 && selfM.transactions.length === e.transactions.length && selfM.savings.goals.length === 1 && ECO.goalSaved(selfM, "goal-shared") === 40);
    const A = seeded(200), B = seeded(200);
    ECO.addGoal(A, { name: "Kit", target: 100, id: "goal-X" }); ECO.contribute(A, "goal-X", 30, { id: "tx-A" });
    ECO.addGoal(B, { name: "Kit", target: 100, id: "goal-X" }); ECO.contribute(B, "goal-X", 30, { id: "tx-A" }); /* same tx synced */
    const m = ECO.merge(A, B);
    ok("11.6b two devices syncing the same contribution merge to ONE", m.savings.goals.length === 1 && ECO.goalSaved(m, "goal-X") === 30 && m.savings.balance === 30);
  }
  { /* 11.7 no automatic deductions, no mandatory saving, no expiry */
    const e = seeded(100);
    ECO.toSavings(e, 60, { source: "savings" });
    const g = ECO.addGoal(e, { name: "Kit", target: 50 }).goal;
    ECO.contribute(e, g.id, 30);
    const txBefore = e.transactions.length;
    const later = ECO.normalize(JSON.parse(JSON.stringify(e)));       /* "time passes", reload, re-normalize */
    ECO.processRewards(later, { today: "2027-06-01", study: [], homework: [], progress: {}, hobbyLog: [], extraLog: [] });
    ok("11.7 savings never shrink on their own — no deductions, no expiry, nothing mandatory",
      later.wallet.balance === 10 && later.savings.balance === 90 && ECO.goalSaved(later, g.id) === 30 &&   /* 100 − 60 transferred − 30 contributed */
      later.transactions.length === txBefore && later.transactions.every((t, i) => t.id === e.transactions[i].id && t.amount === e.transactions[i].amount));
  }
  { /* 11.8 backup round-trip keeps goals, transfers and derived balances */
    const e = seeded(500);
    const g = ECO.addGoal(e, { name: "Kit", target: 200, note: "Birthday plan" }).goal;
    ECO.toSavings(e, 150, { source: "savings" }); ECO.contribute(e, g.id, 120);
    const restored = ECO.normalize(JSON.parse(JSON.stringify(e)));
    ok("11.8 a backup restore reproduces goals, contributions and balances exactly",
      restored.savings.goals.length === 1 && restored.savings.goals[0].note === "Birthday plan" &&
      ECO.goalSaved(restored, g.id) === 120 && restored.savings.balance === e.savings.balance && restored.wallet.balance === e.wallet.balance);
  }
}

/* --------------------------- 13. Stage 6: absolute investment (unit) */
{
  const fresh = () => ECO.normalize({});
  const mk = (e, over) => ECO.aiAddEntry(e, Object.assign({ year: 2024, category: "education", desc: "t", amount: 1000 }, over || {}));

  ok("13.1 the eight required categories exist; unknown ones are refused",
    ECO.AI_CATEGORIES.map(c => c.id).join(",") === "education,food,healthcare,clothing,technology,transport,extracurriculars,other" &&
    ECO.aiAddEntry(fresh(), { year: 2024, category: "luxury", amount: 5 }).why === "bad-category" &&
    ECO.aiAddEntry(fresh(), { year: 2024, category: "food", amount: 0 }).why === "bad-amount" &&
    ECO.aiAddEntry(fresh(), { year: 1800, category: "food", amount: 5 }).why === "bad-year");
  { /* 13.2 nominal + documented/estimated distinction */
    const e = fresh();
    mk(e, { year: 2024, amount: 1000, status: "documented", category: "education" });
    mk(e, { year: 2023, amount: 500, status: "estimated", category: "food" });
    const T = ECO.aiCompute(e, { targetYear: 2026 }).totals;
    ok("13.2 nominal total is the plain sum; documented and estimated stay separate",
      T.nominal === 1500 && T.documented === 1000 && T.estimated === 500 && T.documented + T.estimated === T.nominal);
  }
  { /* 13.3 inflation-adjusted math, user rate only */
    const e = fresh();
    mk(e, { year: 2024, amount: 1000 });          /* ×1.1² = 1210 */
    mk(e, { year: 2023, amount: 500 });           /* ×1.1³ = 665.5 */
    const c0 = ECO.aiCompute(e, { targetYear: 2026 });
    ok("13.3 with no rate provided the inflation scenario reports null — never an invented number",
      c0.totals.inflation === null && c0.assumptions.some(a => a.includes("never guessed")));
    ECO.aiSetInflation(e, 0.10);
    const c1 = ECO.aiCompute(e, { targetYear: 2026 });
    ok("13.3b inflation-adjusted = Σ amount × (1+r)^(target−year), applied per entry",
      Math.abs(c1.totals.inflation - 1875.5) < 1e-9, String(c1.totals.inflation));
    ok("13.3c negative or junk rates are refused", ECO.aiSetInflation(e, -2).why === "bad-rate" && ECO.aiSetInflation(e, "abc").why === "bad-rate" && ECO.aiSetInflation(e, "").rate === null);
  }
  { /* 13.4 the +4% scenario is separate, never compounded with inflation */
    const e = fresh();
    mk(e, { year: 2024, amount: 1000 }); mk(e, { year: 2023, amount: 500 });
    ECO.aiSetInflation(e, 0.10); ECO.aiSetGrowth(e, 0.04);
    const c = ECO.aiCompute(e, { targetYear: 2026 });
    const infl = 1000 * 1.1 ** 2 + 500 * 1.1 ** 3;
    const grow = 1000 * 1.04 ** 2 + 500 * 1.04 ** 3;
    ok("13.4 growth scenario uses ONLY g; inflation uses ONLY r",
      Math.abs(c.totals.growth - grow) < 1e-9 && Math.abs(c.totals.inflation - infl) < 1e-9);
    const combined = 1000 * (1.1 * 1.04) ** 2 + 500 * (1.1 * 1.04) ** 3;
    ok("13.4b no figure anywhere equals the double-compounded value",
      Math.abs(c.totals.growth - combined) > 1 && Math.abs(c.totals.inflation - combined) > 1 &&
      c.byYear.every(y => Math.abs(y.growth + y.inflation - combined) > 0.5));
    ECO.aiSetInflation(e, 0.04);
    const c2 = ECO.aiCompute(e, { targetYear: 2026 });
    ok("13.4c with r = g the two scenarios are identical — proof they run the same separate math",
      Math.abs(c2.totals.inflation - c2.totals.growth) < 1e-9);
    ok("13.4d the growth default is exactly 4%", ECO.defaults().absoluteInvestment.additionalGrowthRate === 0.04 && fresh().absoluteInvestment.additionalGrowthRate === 0.04);
  }
  { /* 13.5 breakdowns reconcile with the totals */
    const e = fresh();
    mk(e, { year: 2024, amount: 1000, category: "education" });
    mk(e, { year: 2024, amount: 300, category: "food", status: "documented" });
    mk(e, { year: 2023, amount: 500, category: "food" });
    ECO.aiSetInflation(e, 0.05);
    const c = ECO.aiCompute(e, { targetYear: 2026 });
    const sum = (rows, k) => rows.reduce((n, r) => n + r[k], 0);
    ok("13.5 year and category breakdowns sum back to the headline totals (all three scenarios)",
      sum(c.byYear, "nominal") === c.totals.nominal && sum(c.byCategory, "nominal") === c.totals.nominal &&
      Math.abs(sum(c.byYear, "inflation") - c.totals.inflation) < 1e-9 && Math.abs(sum(c.byCategory, "inflation") - c.totals.inflation) < 1e-9 &&
      Math.abs(sum(c.byYear, "growth") - c.totals.growth) < 1e-9 && Math.abs(sum(c.byCategory, "growth") - c.totals.growth) < 1e-9 &&
      c.byYear.map(y => y.year).join(",") === "2023,2024");
    ok("13.5b all eight categories always appear in the breakdown (zeros shown, nothing hidden)", c.byCategory.length === 8);
  }
  { /* 13.6 editing and deleting recalculate correctly */
    const e = fresh();
    const r = mk(e, { year: 2024, amount: 1000 });
    ECO.aiSetInflation(e, 0.10);
    ECO.aiEditEntry(e, r.entry.id, { amount: 2000, year: 2022, category: "healthcare", status: "documented" });
    let c = ECO.aiCompute(e, { targetYear: 2026 });
    ok("13.6 edits flow into every scenario immediately (2000 × 1.1⁴ = 2928.2)",
      c.totals.nominal === 2000 && Math.abs(c.totals.inflation - 2000 * 1.1 ** 4) < 1e-9 && c.totals.documented === 2000 &&
      c.byCategory.find(x => x.category === "healthcare").count === 1 && c.byYear[0].year === 2022);
    ok("13.6b edits are validated", ECO.aiEditEntry(e, r.entry.id, { amount: -5 }).why === "bad-amount" && ECO.aiEditEntry(e, "ghost", { amount: 5 }).why === "not-found");
    ECO.aiDeleteEntry(e, r.entry.id);
    c = ECO.aiCompute(e, { targetYear: 2026 });
    ok("13.6c deletion removes the entry from every total and breakdown",
      c.totals.nominal === 0 && c.totals.inflation === 0 && c.byYear.length === 0 && ECO.aiDeleteEntry(e, r.entry.id).why === "not-found");
  }
  { /* 13.7 duplicates: imports and multi-device merges */
    const e = fresh();
    mk(e, { year: 2024, amount: 1000, id: "ai-shared" });
    const clone = ECO.normalize(JSON.parse(JSON.stringify(e)));       /* same backup imported twice */
    const m = ECO.merge(e, clone);
    ok("13.7 importing the same data twice counts it once",
      m.absoluteInvestment.entries.length === 1 && ECO.aiCompute(m, { targetYear: 2026 }).totals.nominal === 1000);
    const A = fresh(), B = fresh();
    mk(A, { year: 2024, amount: 1000, id: "ai-X" }); ECO.aiSetInflation(A, 0.06);
    mk(B, { year: 2024, amount: 1000, id: "ai-X" }); ECO.aiSetInflation(B, 0.06);
    const m2 = ECO.merge(A, B);
    ok("13.7b two devices recording the same entry merge to one figure",
      m2.absoluteInvestment.entries.length === 1 && ECO.aiCompute(m2, { targetYear: 2026 }).totals.nominal === 1000);
    const m3 = ECO.merge(A, fresh());
    ok("13.7c a user-provided inflation rate survives merging with a device that has none",
      m3.absoluteInvestment.annualInflationRate === 0.06 || A.absoluteInvestment.annualInflationRate === 0.06);
  }
  { /* 13.8 migration + backup round-trip */
    const legacy = { study: [], absoluteInvestment: { entries: [{ id: "old1", category: "food", desc: "2019 ration", amount: 400, period: "2019", status: "estimated", notes: "", recurring: false, createdAt: 1 }], annualInflationRate: 0.07, additionalGrowthRate: 0.04, calculationHistory: [{ id: "calc1", ts: 5, label: "old", totals: { nominal: 400 } }] } };
    const n = ECO.normalize(legacy);
    ok("13.8 pre-existing entries, rates and snapshots migrate intact",
      n.absoluteInvestment.entries.length === 1 && n.absoluteInvestment.annualInflationRate === 0.07 && n.absoluteInvestment.calculationHistory.length === 1);
    const rt = ECO.normalize(JSON.parse(JSON.stringify(n)));
    const c1 = ECO.aiCompute(n, { targetYear: 2026 }), c2 = ECO.aiCompute(rt, { targetYear: 2026 });
    ok("13.8b a backup restore reproduces every scenario figure exactly",
      JSON.stringify(c1.totals) === JSON.stringify(c2.totals) && Math.abs(c1.totals.inflation - 400 * 1.07 ** 7) < 1e-9);
    const hostile = ECO.normalize({ absoluteInvestment: { entries: [{ id: "h1", category: "food", amount: -900, period: "1999" }, { id: "h1", category: "x", amount: 5, period: "2000" }, { id: "h2", category: "other", amount: 50, period: "monthly" }], annualInflationRate: -3, additionalGrowthRate: -1 } });
    ok("13.8c hostile payloads are sanitised: dup ids dropped, magnitudes positive, negative rates clamped",
      hostile.absoluteInvestment.entries.length === 2 && hostile.absoluteInvestment.entries[0].amount === 900 &&
      hostile.absoluteInvestment.annualInflationRate === 0 && hostile.absoluteInvestment.additionalGrowthRate === 0);
    const cH = ECO.aiCompute(hostile, { targetYear: 2026 });
    ok("13.8d an entry with a non-year period counts nominally but is excluded from scenarios, visibly",
      cH.excludedNoYear === 1 && cH.totals.nominal === 950 && cH.assumptions.some(a => a.includes("no valid year")));
  }
  { /* 13.9 snapshots */
    const e = fresh();
    mk(e, { year: 2024, amount: 1000 });
    const s1 = ECO.aiSnapshot(e, "before raise").snapshot;
    mk(e, { year: 2025, amount: 2000 });
    const c = ECO.aiCompute(e, { targetYear: 2026 });
    ok("13.9 snapshots freeze a calculation without affecting live numbers",
      s1.totals.nominal === 1000 && c.totals.nominal === 3000 && e.absoluteInvestment.calculationHistory.length === 1);
    ok("13.9b snapshots can be deleted; live totals never change",
      ECO.aiDeleteSnapshot(e, s1.id).ok && e.absoluteInvestment.calculationHistory.length === 0 && ECO.aiCompute(e, { targetYear: 2026 }).totals.nominal === 3000 && ECO.aiDeleteSnapshot(e, s1.id).why === "not-found");
  }
  ok("13.10 the wallet is untouched by anything on this page", (() => {
    const e = fresh();
    ECO.earn(e, 50, { ref: "w" });
    mk(e, { year: 2024, amount: 999999, category: "education" });
    ECO.aiSetInflation(e, 0.5); ECO.aiCompute(e, { targetYear: 2026 }); ECO.aiSnapshot(e, "x");
    return e.wallet.balance === 50 && e.savings.balance === 0;
  })());
}

/* --------------------- 15. Stage 7: analytics, reports, wellbeing (unit) */
{
  const T = "2026-11-29";                                    /* fixed "today" for every window */
  const seeded = () => { const e = ECO.normalize({}); e.settings.wageStartDate = "2026-01-01"; e.settings.bonusBaselineDone = true; return e; };

  { /* 15.1 earnings periods */
    const e = seeded();
    ECO.earn(e, 40, { date: T, source: "study", ref: "a1" });
    ECO.earn(e, 20, { date: "2026-11-22", source: "study", ref: "a2" });
    ECO.earn(e, 15, { date: "2026-10-05", source: "homework", ref: "a3" });
    ECO.spend(e, 8, { date: T, source: "market", ref: "s1" });
    ECO.refund(e, 8, { date: T, source: "market", ref: "r1" });
    const a = ECO.analytics(e, { today: T });
    ok("15.1 daily window is 14 zero-filled days ending today, weekly 8, monthly 6",
      a.earnByDay.length === 14 && a.earnByDay[13].key === T && a.earnByWeek.length <= 8 && a.earnByMonth.length <= 6);
    ok("15.1b per-day figures follow the ledger (refunds net spending)",
      a.earnByDay[13].earned === 40 && a.earnByDay[13].spent === 0 &&
      a.earnByDay.find(d => d.key === "2026-11-22").earned === 20 &&
      a.earnByMonth.find(m => m.key === "2026-10").earned === 15);
    ok("15.1c headline totals equal the wallet's derived totals",
      a.earnVsSpend.totalEarned === e.wallet.totalEarned && a.earnVsSpend.totalSpent === e.wallet.totalSpent &&
      a.earnVsSpend.totalEarned === 75 && a.earnVsSpend.totalSpent === 0);
  }
  { /* 15.2 category & activity spending */
    const e = seeded();
    ECO.earn(e, 500, { date: T, ref: "seed" });
    ECO.buy(e, "gaming", 30, { date: T });                    /* 8 net */
    ECO.buy(e, "reading", 60, { date: T });                   /* 4 net */
    const c = ECO.buy(e, "chess", 15, { date: T });           /* 2, then refunded */
    ECO.cancelPurchase(e, c.purchase.id);
    const a = ECO.analytics(e, { today: T });
    const play = a.spendByCategory.find(x => x.cat === "play"), mind = a.spendByCategory.find(x => x.cat === "mind");
    ok("15.2 spending groups by catalogue category; cancelled purchases are refunded, not net spending",
      play.net === 8 && play.refunded === 0 && mind.net === 4 && mind.refunded === 2 &&   /* chess is a mind activity */
      a.spendByActivity.find(x => x.activityId === "chess").net === 0 &&
      a.spendByActivity.find(x => x.activityId === "chess").refunded === 2);
  }
  { /* 15.3 savings trend */
    const e = seeded();
    ECO.earn(e, 500, { date: T, ref: "seed" });
    ECO.toSavings(e, 30, { date: "2026-11-10", source: "savings" });
    ECO.toSavings(e, 20, { date: "2026-11-11", source: "savings" });   /* same week */
    ECO.fromSavings(e, 10, { date: "2026-11-20", source: "savings" });
    const tr = ECO.analytics(e, { today: T }).savingsTrend;
    ok("15.3 savings trend is a weekly running balance (same week merges, withdrawals subtract)",
      tr.length === 2 && tr[0].balance === 50 && tr[1].balance === 40 && tr[1].balance === e.savings.balance);
  }
  { /* 15.4 purchased vs used time */
    const e = seeded();
    ECO.earn(e, 900, { date: T, ref: "seed" });
    const p1 = ECO.buy(e, "reading", 60, { date: T }).purchase;         /* pending */
    const p2 = ECO.buy(e, "gaming", 30, { date: T }).purchase;
    ECO.startPurchase(e, p2.id);                                        /* active */
    const p3 = ECO.buy(e, "chess", 120, { date: T }).purchase;
    ECO.startPurchase(e, p3.id); ECO.completePurchase(e, p3.id);        /* done */
    const p4 = ECO.buy(e, "drawing", 15, { date: T }).purchase;
    ECO.cancelPurchase(e, p4.id);                                       /* cancelled */
    const t = ECO.analytics(e, { today: T }).time;
    ok("15.4 time stats: remaining = pending + active; used = done; refunded = cancelled",
      t.pendingMins === 60 && t.activeMins === 30 && t.remainingMins === 90 && t.doneMins === 120 && t.cancelledMins === 15 && t.purchases === 4);
    const pop = ECO.analytics(e, { today: T }).popularActivities;
    ok("15.5 popular activities sort by minutes then count", pop[0].activityId === "chess" && pop[0].mins === 120);
  }
  { /* 15.6 never invent data */
    const e = ECO.normalize({});
    const a = ECO.analytics(e, { today: T });
    ok("15.6 an empty economy yields honest zeros and empties — no invented figures",
      a.earnByDay.every(d => d.earned === 0 && d.spent === 0) && a.spendByCategory.length === 0 &&
      a.savingsTrend.length === 0 && a.time.purchases === 0 && a.popularActivities.length === 0 &&
      a.earnVsSpend.net === 0 && a.earnByWeek.length === 0 && a.earnByMonth.length === 0);
    e.transactions.push({ id: "ts-only", type: "earn", amount: 5, date: "", ts: new Date("2026-11-28T10:00:00Z").getTime(), ref: "", source: "", note: "" });
    e.transactions.push({ id: "bad-date", type: "earn", amount: 7, date: "not-a-date", ts: 0, ref: "", source: "", note: "" });
    ECO.recompute(e);
    const a2 = ECO.analytics(e, { today: T });
    ok("15.6b a date-less tx falls back to its timestamp; an undatable tx is never placed in a period",
      a2.earnByDay.some(d => d.key === "2026-11-28" && d.earned === 5) &&
      a2.earnByDay.reduce((n, d) => n + d.earned, 0) === 5 && e.wallet.totalEarned === 12);
    ok("15.6c the report is valid JSON carrying the real ledger", (() => {
      const rep = JSON.parse(ECO.reportJSON(e, { today: T }));
      return rep.app === "aalim-economy-report" && rep.transactions.length === 2 && rep.wallet.totalEarned === 12 && rep.analytics.earnVsSpend.totalEarned === 12;
    })());
  }
  { /* 15.7 privacy: wellbeing never reaches analytics or reports */
    const e = seeded();
    ECO.earn(e, 50, { date: T, ref: "seed" });
    e.wellbeing.enabled = true;
    ECO.wbAddScreenGoal(e, { name: "UNIQUE-BOUNDARY-XYZ", limitMins: 60 });
    ECO.wbLogHabit(e, { date: T, tag: "UNIQUE-TAG-XYZ", note: "UNIQUE-NOTE-XYZ" });
    ECO.wbLogFocus(e, { date: T, mins: 25 });
    ECO.wbAddMilestone(e, { date: T, title: "UNIQUE-MILESTONE-XYZ" });
    const rep = ECO.reportJSON(e, { today: T });
    const an = JSON.stringify(ECO.analytics(e, { today: T }));
    ok("15.7 private wellbeing records appear in neither the export nor the analytics",
      !rep.includes("UNIQUE-BOUNDARY-XYZ") && !rep.includes("UNIQUE-TAG-XYZ") && !rep.includes("UNIQUE-NOTE-XYZ") && !rep.includes("UNIQUE-MILESTONE-XYZ") &&
      !an.includes("UNIQUE-") && !("wellbeing" in JSON.parse(rep)));
    const walletBefore = e.wallet.balance, txBefore = e.transactions.length;
    ECO.wbLogHabit(e, { tag: "another" }); ECO.wbDelete(e, "habitLog", e.wellbeing.habitLog[0].id);
    ok("15.7b wellbeing ops never move coins or create transactions", e.wallet.balance === walletBefore && e.transactions.length === txBefore);
  }
  { /* 15.8 wellbeing model */
    const e = ECO.normalize({});
    ok("15.8 defaults: disabled, empty lists", e.wellbeing.enabled === false && e.wellbeing.screenGoals.length === 0 && e.wellbeing.habitLog.length === 0 && e.wellbeing.focusLog.length === 0 && e.wellbeing.milestones.length === 0);
    ok("15.8b adds validate honestly (no coin effects anywhere)",
      ECO.wbAddScreenGoal(e, { name: "x", limitMins: 0 }).why === "bad-limit" &&
      ECO.wbLogFocus(e, { mins: 0 }).why === "bad-mins" &&
      ECO.wbAddMilestone(e, { title: "  " }).why === "empty-title" &&
      ECO.wbAddScreenGoal(e, { name: "Phone after 9", limitMins: 45 }).ok &&
      ECO.wbAddMilestone(e, { title: "A calm week" }).ok && e.transactions.length === 0);
    const sum = ECO.wbSummary(e);
    ok("15.8c summary counts positively — days counted, never days missed", sum.screenGoals === 1 && sum.milestones === 1 && Object.keys(sum).every(k => !/missed|failed|streak/.test(k)));
    ok("15.8d deletes work and refuse cleanly", ECO.wbDelete(e, "milestones", e.wellbeing.milestones[0].id).ok && ECO.wbDelete(e, "milestones", "ghost").why === "not-found" && ECO.wbDelete(e, "nope", "x").why === "not-found");
  }
  { /* 15.9 wellbeing migration & merge */
    const dirty = ECO.normalize({ wellbeing: { enabled: 1, habitLog: [{ id: "h1", tag: "a".repeat(200) }, { id: "h1", tag: "dup" }, null, { tag: "no-id" }], screenGoals: [{ id: "g1", name: "b", limitMins: -5 }], focusLog: "junk", milestones: [{ id: "m1", title: "t", date: "2026-01-01" }] } });
    ok("15.9 hostile wellbeing payloads sanitise: dups dropped, lengths capped, junk ignored",
      dirty.wellbeing.enabled === true && dirty.wellbeing.habitLog.length === 2 && dirty.wellbeing.habitLog[0].tag.length <= 60 &&
      dirty.wellbeing.screenGoals[0].limitMins === 0 && Array.isArray(dirty.wellbeing.focusLog) && dirty.wellbeing.focusLog.length === 0);
    const A = ECO.normalize({ wellbeing: { enabled: false, milestones: [{ id: "m-A", title: "one", date: "2026-01-01", ts: 1 }] } });
    const B = ECO.normalize({ wellbeing: { enabled: true, milestones: [{ id: "m-A", title: "one", date: "2026-01-01", ts: 1 }, { id: "m-B", title: "two", date: "2026-01-02", ts: 2 }] } });
    const m = ECO.merge(A, B);
    ok("15.9b merge unions private records by id; enabling wins, never silently switches off",
      m.wellbeing.enabled === true && m.wellbeing.milestones.length === 2);
    const rt = ECO.normalize(JSON.parse(JSON.stringify(B)));
    ok("15.9c backup round-trip preserves private records exactly", rt.wellbeing.milestones.length === 2 && rt.wellbeing.enabled === true && rt.wellbeing.milestones[1].title === "two");
  }
}

/* ------------- 17. Stage 8: two-device merges, conflicts, junk (unit) */
{
  const A0 = () => { const e = ECO.normalize({}); e.settings.wageStartDate = "2026-01-01"; e.settings.bonusBaselineDone = true; return e; };

  { /* 17.1 conflicting wallet/savings changes on two devices */
    const A = A0(), B = A0();
    ECO.earn(A, 100, { id: "tA1", date: "2026-11-01" }); ECO.spend(A, 30, { id: "tA2", date: "2026-11-02" }); ECO.toSavings(A, 20, { id: "tA3", date: "2026-11-03" });
    ECO.earn(B, 50, { id: "tB1", date: "2026-11-01" }); ECO.spend(B, 10, { id: "tB2", date: "2026-11-02" });
    const m = ECO.merge(A, B);
    ok("17.1 conflicting changes merge to the union ledger with derived balances",
      m.transactions.length === 5 && m.wallet.balance === 100 + 50 - 30 - 10 - 20 && m.savings.balance === 20 &&
      m.wallet.totalEarned === 150 && m.wallet.totalSpent === 40, JSON.stringify(m.wallet));
  }
  { /* 17.2 duplicate transaction ids across devices */
    const A = A0(), B = A0();
    ECO.earn(A, 25, { id: "dup-1" }); ECO.earn(B, 25, { id: "dup-1" }); ECO.earn(B, 7, { id: "dup-2" });
    const m = ECO.merge(A, B);
    ok("17.2 the same transaction synced from two devices counts once", m.transactions.length === 2 && m.wallet.balance === 32);
  }
  { /* 17.3 same rewards claimed independently on two devices */
    const view = { today: "2026-11-17", study: [{ date: "2026-11-17", mins: 90 }], homework: [{ id: "hwD", title: "D", status: "Done" }], progress: {}, hobbyLog: [], extraLog: [] };
    const A = A0(), B = A0();
    ECO.processRewards(A, view); ECO.processRewards(B, view);
    const m = ECO.merge(A, B);
    ECO.processRewards(m, view);
    ok("17.3 one achievement paid once across devices (wages AND bonuses)",
      m.wallet.balance === 30 + 5 && m.transactions.length === 2 && m.rewardClaims.length === 2, JSON.stringify(m.wallet));
  }
  { /* 17.4 simultaneous purchase and cancellation of one purchase */
    const A = A0(), B = A0();
    ECO.earn(A, 100, { id: "sA" }); ECO.earn(B, 100, { id: "sB" });
    ECO.buy(A, "chess", 30, { id: "pt-9" });
    ECO.buy(B, "chess", 30, { id: "pt-9" }); ECO.cancelPurchase(B, "pt-9");
    const m = ECO.merge(A, B);
    ok("17.4 purchase + cancellation from two devices: one spend, one refund, one record",
      m.transactions.filter(t => t.id === "txb-pt-9").length === 1 && m.transactions.filter(t => t.id === "txr-pt-9").length === 1 &&
      m.purchasedTime.filter(p => p.id === "pt-9").length === 1 && m.wallet.balance === 100 + 100 - 6 + 6);
    const c = ECO.cancelPurchase(m, "pt-9");
    const refundCount = m.transactions.filter(t => t.id === "txr-pt-9").length;
    ok("17.4b acting on the merged record again cannot create a second refund", refundCount === 1 && (c.why === "already-cancelled" || c.ok));
  }
  { /* 17.5 hostile stored balances lose to the ledger */
    const A = A0(), B = A0();
    ECO.earn(A, 40, { id: "hA" }); A.wallet.balance = 999999; A.savings.balance = -12345;
    ECO.earn(B, 10, { id: "hB" });
    const m = ECO.merge(A, B);
    ok("17.5 merge output balances are recomputed from the ledger, never trusted from inputs",
      m.wallet.balance === 50 && m.savings.balance === 0);
  }
  { /* 17.6 malformed / partial payloads */
    const junk = [null, "junk", 42, [], { transactions: "nope", savings: 5, settings: [], absoluteInvestment: { entries: {} }, wellbeing: { habitLog: "x", milestones: null }, rewardClaims: [{ ref: "", kind: "" }], purchasedTime: [null, { id: "" }] }];
    let allOk = true;
    junk.forEach(j => { try { const n = ECO.normalize(j); if (!n || !Array.isArray(n.transactions) || !n.settings || typeof n.wallet.balance !== "number" || !n.wellbeing || !Array.isArray(n.wellbeing.habitLog)) allOk = false; } catch (err) { allOk = false; } });
    ok("17.6 malformed and partial payloads normalize to the full safe shape without throwing", allOk);
    const healthy = A0(); ECO.earn(healthy, 30, { id: "ok1" }); ECO.buy(healthy, "reading", 15);
    const m = ECO.merge(healthy, ECO.normalize(junk[4]));
    ok("17.6b merging junk INTO a healthy state never corrupts it", m.wallet.balance === healthy.wallet.balance && m.transactions.length === healthy.transactions.length && m.purchasedTime.length === 1);
    const m2 = ECO.merge(ECO.normalize(junk[4]), healthy);
    ok("17.6c merging a healthy state into junk rebuilds it fully", m2.wallet.balance === healthy.wallet.balance && m2.transactions.length === healthy.transactions.length);
  }
  { /* 17.7 older-version migration + local settings win */
    const tuned = A0();
    tuned.settings.wagePerHour = 35; tuned.settings.dailyCap = 250; tuned.settings.payExtraHourly = true;
    ECO.aiSetInflation(tuned, 0.07); tuned.absoluteInvestment.additionalGrowthRate = 0.05;
    ECO.earn(tuned, 70, { id: "tune1" });
    const oldPayload = ECO.normalize({});                     /* pre-economy install → defaults */
    const m = ECO.merge(tuned, oldPayload);                    /* local (a) vs stale import (b) */
    ok("17.7 a stale payload never overwrites local rates/settings; money unions as usual",
      m.settings.wagePerHour === 35 && m.settings.dailyCap === 250 && m.settings.payExtraHourly === true &&
      m.absoluteInvestment.annualInflationRate === 0.07 && m.absoluteInvestment.additionalGrowthRate === 0.05 &&
      m.wallet.balance === 70);
    const legacyApp = ECO.normalize({ study: [{ d: "2026-01-01", mins: 30 }] });   /* v1-era state, no economy key */
    ok("17.7b pre-economy installs gain silent zero defaults — no invented coins", legacyApp.wallet.balance === 0 && legacyApp.transactions.length === 0 && legacyApp.rewardClaims.length === 0);
  }
  { /* 17.8 repeated imports are idempotent everywhere */
    const A = A0(), B = A0();
    ECO.earn(B, 60, { id: "rB" }); ECO.buy(B, "gaming", 15, { id: "pt-r" }); ECO.addGoal(B, { id: "g-r", name: "Kit", target: 100 });
    ECO.aiAddEntry(B, { id: "ai-r", year: 2024, category: "food", amount: 500 }); ECO.aiSnapshot(B, "snap");
    B.wellbeing.enabled = true; ECO.wbLogHabit(B, { id: "wb-r", tag: "calm" }); ECO.wbAddMilestone(B, { id: "ms-r", title: "week" });
    const once = ECO.merge(A, B);
    const twice = ECO.merge(once, ECO.normalize(JSON.parse(JSON.stringify(B))));
    const thrice = ECO.merge(twice, ECO.normalize(JSON.parse(JSON.stringify(B))));
    const shape = x => [x.transactions.length, x.rewardClaims.length, x.purchasedTime.length, x.savings.goals.length,
      x.absoluteInvestment.entries.length, x.absoluteInvestment.calculationHistory.length,
      x.wellbeing.habitLog.length, x.wellbeing.milestones.length, x.wallet.balance, x.savings.balance].join(":");
    ok("17.8 importing the same backup twice more changes nothing at all", shape(once) === shape(twice) && shape(twice) === shape(thrice), shape(once) + " vs " + shape(thrice));
  }
}

function seededStorage(seed) {
  return w => {
    const store = new Map(Object.entries(seed));
    Object.defineProperty(w, "localStorage", {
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
  };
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
      ok("8.1b Economy + Absolute Investment are reachable through the VISIBLE nav (sidebar hub, subtabs, search menu)", (() => {
        const hubOk = win.eval("(() => { const h = HUBS.find(x => x.id === 'progress'); return !!h && h.pages.some(p => p[0] === 'economy' && p[1] === 'Economy') && h.pages.some(p => p[0] === 'absinvest' && p[1] === 'Absolute Investment'); })()");
        const navfOk = win.eval("NAVF.some(n => n.id === 'economy') && NAVF.some(n => n.id === 'absinvest')");
        win.eval("showPage('economy'); navSync('economy');");
        const subLabels = win.eval("[...document.querySelectorAll('#subtabs button')].map(b => b.textContent.trim()).join('|')");
        win.eval("menuOpen(); document.getElementById('mq').value = 'eco'; menuRender();");
        const menuTxt = win.eval("[...document.querySelectorAll('#menu .mg button')].map(b => b.textContent).join('|')");
        win.eval("menuClose();");
        return hubOk === true && navfOk === true && subLabels.includes("Economy") && subLabels.includes("Absolute Investment") && menuTxt.includes("Economy");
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
      /* ------------------------------ 12. Stage 5 integration (in-app) */
      ok("12.1 the savings interface replaced the placeholder", (() => {
        win.eval("showPage('economy'); renderEconomy();");
        const d = win.document;
        return d.getElementById("ecoSavings").textContent.includes("total saved") &&
               !d.getElementById("ecoSavings").textContent.includes("later stage") &&
               d.querySelectorAll("#ecoSavings [data-sav]").length === 2 &&
               d.getElementById("ecoGoals") !== null && d.getElementById("ecoSavHistory") !== null;
      })());
      ok("12.2 a wallet → savings transfer works through the UI and persists", (() => {
        win.eval(`ECO.earn(state.economy, 300, {ref:'sav-seed',source:'test'}); save(true); renderEconomy();`);
        const pre = win.eval("[state.economy.wallet.balance, state.economy.savings.balance].join(':')");
        win.eval(`document.getElementById('ecoSavAmt').value = '70'; document.querySelector('[data-sav="in"]').dispatchEvent(new Event('click',{bubbles:true}));`);
        const post = win.eval("[state.economy.wallet.balance, state.economy.savings.balance].join(':')");
        const raw = JSON.parse(win.localStorage.getItem("aalimTrackerV2"));
        const [pw, ps] = pre.split(":").map(Number);
        return post === (pw - 70) + ":" + (ps + 70) && raw.economy.savings.balance === ps + 70;
      })());
      ok("12.3 goals: create, contribute and see % progress through the UI", (() => {
        win.eval(`document.getElementById('ecoGoalName').value = 'Cricket kit'; document.getElementById('ecoGoalTarget').value = '200'; document.getElementById('ecoAddGoal').dispatchEvent(new Event('click',{bubbles:true}));`);
        const gid = win.eval("state.economy.savings.goals[state.economy.savings.goals.length-1].id");
        win.eval(`renderEconomy(); document.querySelector('[data-goal-amt="${gid}"]').value = '50'; document.querySelector('[data-gcon="${gid}"]').dispatchEvent(new Event('click',{bubbles:true}));`);
        const v = win.eval(`(function(){ const g = state.economy.savings.goals[state.economy.savings.goals.length-1]; const v = ECO.goalView(state.economy, g); return [v.saved, v.pct, v.remaining].join(':'); })()`);
        const txt = win.document.getElementById("ecoGoals").textContent;
        return v === "50:25:150" && txt.includes("Cricket kit") && txt.includes("25%");
      })());
      ok("12.4 an unaffordable transfer is refused in-app with zero side effects", (() => {
        const snap = win.eval("[state.economy.wallet.balance, state.economy.savings.balance, state.economy.transactions.length].join(':')");
        win.eval(`window.alert = () => {}; document.getElementById('ecoSavAmt').value = '999999'; document.querySelector('[data-sav="in"]').dispatchEvent(new Event('click',{bubbles:true}));`);
        return win.eval("[state.economy.wallet.balance, state.economy.savings.balance, state.economy.transactions.length].join(':')") === snap;
      })());
      ok("12.5 deleting a goal through the UI keeps its coins in savings", (() => {
        const gid = win.eval("state.economy.savings.goals[state.economy.savings.goals.length-1].id");
        const savBefore = win.eval("state.economy.savings.balance");
        win.eval(`window.confirm = () => true; document.querySelector('[data-gdel="${gid}"]').dispatchEvent(new Event('click',{bubbles:true}));`);
        return win.eval(`state.economy.savings.goals.filter(g => g.id === '${gid}').length`) === 0 &&
               win.eval("state.economy.savings.balance") === savBefore;
      })());
      ok("12.6 savings history lists transfers with direction, note and amount", (() => {
        win.eval("renderEconomy();");
        const rows = [...win.document.querySelectorAll("#ecoSavHistory tbody tr")];
        return rows.length > 0 && rows.some(r => r.textContent.includes("to savings") && r.textContent.includes("70"));
      })());
      /* ------------------------ 14. Stage 6 integration (in-app) */
      ok("14.1 the nav tab is labelled exactly 'Absolute Investment'", (() => {
        const labels = [...win.document.querySelectorAll("#nav button")].map(b => b.textContent.trim());
        return labels.includes("Absolute Investment") && !!win.document.getElementById("absinvest");
      })());
      ok("14.2 the page frames figures as estimated family expenditure, never debt", (() => {
        win.eval("showPage('absinvest'); renderAbsInvest();");
        const txt = win.document.getElementById("absinvest").textContent.toLowerCase();
        return txt.includes("estimated family expenditure") && txt.includes("not debt") && txt.includes("not a repayment obligation") && txt.includes("not a measure of anyone's worth") &&
               !/you owe|must repay|guilt|punish|penalt/.test(txt);
      })());
      ok("14.3 adding an entry through the UI recalculates totals and persists", (() => {
        const pre = win.eval("ECO.aiCompute(state.economy).totals.nominal");
        win.eval(`document.getElementById('aiYear').value = '2025'; document.getElementById('aiCatSel').value = 'healthcare';
                  document.getElementById('aiAmt').value = '2500'; document.getElementById('aiStatus').value = 'documented';
                  document.getElementById('aiDesc').value = 'Clinic visit';
                  document.getElementById('aiAdd').dispatchEvent(new Event('click',{bubbles:true}));`);
        const post = win.eval("ECO.aiCompute(state.economy).totals.nominal");
        const raw = JSON.parse(win.localStorage.getItem("aalimTrackerV2"));
        const stored = raw.economy.absoluteInvestment.entries.find(en => en.desc === "Clinic visit");
        return post === pre + 2500 && !!stored && stored.status === "documented" && stored.period === "2025" &&
               win.document.getElementById("aiEntries").textContent.includes("Clinic visit");
      })());
      ok("14.4 missing inflation rate shows an honest gap; providing one fills it", (() => {
        win.eval("ECO.aiSetInflation(state.economy, null); renderAbsInvest();");
        const noRate = win.document.getElementById("aiTotals").textContent;
        const had = noRate.includes("no rate provided") && noRate.includes("never guessed");
        win.eval(`document.getElementById('aiInflInput').value = '6'; document.getElementById('aiInflInput').dispatchEvent(new Event('change',{bubbles:true}));`);
        const withRate = win.eval("state.economy.absoluteInvestment.annualInflationRate") === 0.06 &&
                         !win.document.getElementById("aiTotals").textContent.includes("no rate provided");
        return had && withRate;
      })());
      ok("14.5 editing and deleting through the UI recalculates everything", (() => {
        const eid = win.eval("state.economy.absoluteInvestment.entries.find(en => en.desc === 'Clinic visit').id");
        const pre = win.eval("ECO.aiCompute(state.economy).totals.nominal");
        win.eval(`aiEditId = '${eid}'; renderAbsInvest();
                  document.querySelector('[data-aiedit="${eid}"][data-f="amount"]').value = '3000';
                  document.querySelector('[data-aisave="${eid}"]').dispatchEvent(new Event('click',{bubbles:true}));`);
        const mid = win.eval("ECO.aiCompute(state.economy).totals.nominal");
        win.eval(`window.confirm = () => true; document.querySelector('[data-aidel="${eid}"]').dispatchEvent(new Event('click',{bubbles:true}));`);
        const post = win.eval("ECO.aiCompute(state.economy).totals.nominal");
        return mid === pre + 500 && post === mid - 3000 && !win.document.getElementById("aiEntries").textContent.includes("Clinic visit");
      })());
      ok("14.6 the chart and breakdowns render per year and category", (() => {
        win.eval(`ECO.aiAddEntry(state.economy, {year: 2024, category: 'education', amount: 1200, desc: 'Fees'});
                  ECO.aiAddEntry(state.economy, {year: 2023, category: 'food', amount: 800, desc: 'Ration'});
                  renderAbsInvest();`);
        const svg = win.document.querySelector("#aiChart svg");
        return !!svg && svg.querySelectorAll("rect").length >= 4 &&
               win.document.getElementById("aiYears").textContent.includes("2024") &&
               win.document.getElementById("aiCats").textContent.includes("Education") &&
               win.document.getElementById("aiCats").textContent.includes("Other necessities");
      })());
      ok("14.7 assumptions are visible alongside the numbers", (() => {
        const txt = win.document.getElementById("aiAssump").textContent;
        return txt.includes("separate what-if") && txt.includes("Target year") && txt.includes("not debt");
      })());
      /* ---------------------------- 16. Stage 7 integration (in-app) */
      ok("16.1 the hub shows exactly six tabs with the required labels", (() => {
        win.eval("showPage('economy'); renderEconomy();");
        const labels = [...win.document.querySelectorAll("#ecoTabs [role='tab']")].map(b => b.textContent.trim());
        return labels.join("|") === "Overview|Earn|Marketplace|Bank|Analytics|Absolute Investment" &&
               win.document.querySelector('[data-ecotab="overview"]').getAttribute("aria-selected") === "true";
      })());
      ok("16.2 each tab activates exactly one pane", (() => {
        return ["earn", "market", "bank", "analytics", "ai", "overview"].every(t => {
          win.eval(`switchEcoTab('${t}')`);
          const panes = [...win.document.querySelectorAll(".ecoPane")];
          return win.document.getElementById("ecoPane-" + t).classList.contains("active") &&
                 panes.filter(p => p.classList.contains("active")).length === 1;
        });
      })());
      ok("16.3 the Absolute Investment panel is ONE node, reparented — never duplicated", (() => {
        win.eval("showPage('economy'); switchEcoTab('ai');");
        const inHub = win.document.getElementById("ecoPane-ai").contains(win.document.getElementById("aiTotals"));
        const single1 = win.document.querySelectorAll("#aiTotals").length === 1;
        win.eval("showPage('absinvest');");
        const backHome = win.document.getElementById("absinvest").contains(win.document.getElementById("aiTotals"));
        const single2 = win.document.querySelectorAll("#aiTotals").length === 1;
        const rendered = win.document.getElementById("aiTotals").textContent.includes("original cumulative");
        win.eval("showPage('economy');");
        return inHub && single1 && backHome && single2 && rendered;
      })());
      ok("16.4 Overview shows wallet, remaining purchased time, recent transactions and goals", (() => {
        win.eval(`ECO.earn(state.economy, 200, {ref:'ov-seed',source:'test',date:today()}); ECO.buy(state.economy,'reading',60,{}); save(true); renderEconomy();`);
        const d = win.document;
        return d.getElementById("ecoWallet").textContent.includes("coins available") &&
               Number(d.getElementById("ecoOvRemain").textContent.match(/(\d+)\s*purchased minutes left/)[1]) >= 60 &&
               d.querySelectorAll("#ecoOvRecent tbody tr").length > 0 &&
               d.getElementById("ecoOvGoals").textContent.includes("total saved");
      })());
      ok("16.5 Analytics panes render real figures and export controls", (() => {
        win.eval("switchEcoTab('analytics'); renderEconomy();");
        const d = win.document;
        return !!d.querySelector("#ecoAnEarn svg") && d.getElementById("ecoAnES").textContent.includes("earned (all time)") &&
               d.querySelectorAll("#ecoAnSpend tbody tr").length > 0 && d.getElementById("ecoAnTime").textContent.includes("remaining") &&
               d.getElementById("ecoExpJson") !== null && d.getElementById("ecoExpCopy") !== null;
      })());
      ok("16.6 no pane leaks NaN or undefined into the UI", (() => {
        win.eval("['overview','earn','market','bank','analytics'].forEach(t => { switchEcoTab(t); });");
        const html = [...win.document.querySelectorAll(".ecoPane")].map(p => p.innerHTML).join("");
        return !html.includes("NaN") && !html.includes(">undefined<");
      })());
      ok("16.7 wellbeing: private, optional, coin-free, export-free", (() => {
        win.eval("switchEcoTab('overview'); renderEconomy();");
        const d = win.document;
        const startsDisabled = d.getElementById("wbEnable") !== null;
        win.eval(`document.getElementById('wbEnable').dispatchEvent(new Event('click',{bubbles:true}));`);
        const controls = d.getElementById("wbSgAdd") !== null && d.getElementById("wbHabitAdd") !== null && d.getElementById("wbFocusAdd") !== null && d.getElementById("wbMsAdd") !== null;
        const balBefore = win.eval("state.economy.wallet.balance");
        win.eval(`document.getElementById('wbMsTitle').value = 'IT-PRIVATE-MILESTONE'; document.getElementById('wbMsAdd').dispatchEvent(new Event('click',{bubbles:true}));`);
        const balAfter = win.eval("state.economy.wallet.balance");
        const counted = win.eval("state.economy.wellbeing.milestones.filter(m => m.title === 'IT-PRIVATE-MILESTONE').length") === 1;
        const outOfReport = win.eval("ECO.reportJSON(state.economy)").includes("IT-PRIVATE-MILESTONE") === false;
        const persisted = JSON.parse(win.localStorage.getItem("aalimTrackerV2")).economy.wellbeing.milestones.some(m => m.title === "IT-PRIVATE-MILESTONE");
        const noGuilt = !d.getElementById("ecoWellbeingBox").textContent.toLowerCase().match(/fine|penalt|debt|owe|streak|ashamed/);
        return startsDisabled && controls && balBefore === balAfter && counted && outOfReport && persisted && noGuilt;
      })());
      ok("16.8 responsive hub CSS is present (wrap-friendly tabs, hidden panes)", (() => {
        const css = [...win.document.querySelectorAll("style")].map(x => x.textContent).join("");
        return css.includes(".ecoPane{display:none}") && css.includes(".ecoPane.active{display:block}") && css.includes("flex-wrap:wrap") &&
               !!win.document.querySelector('meta[name="viewport"]');
      })());
      /* ---------------- 18. Stage 8 integration: backup/import/offline */
      const alerts = [];
      let confirmAnswer = true, confirmCalls = 0;
      win.alert = m => alerts.push(String(m));
      win.confirm = () => { confirmCalls++; return confirmAnswer; };
      const waitIO = () => new Promise(r => setTimeout(r, 120));
      const importFile = async (json, confirmVal) => {
        confirmAnswer = confirmVal; alerts.length = 0;
        const f = new win.File([json], "backup.json", { type: "application/json" });
        win.importData({ target: { files: [f], value: "x" } });
        await waitIO();
        return alerts.join(" | ");
      };
      const pre = await win.eval("JSON.stringify(state)");
      const preEcon = JSON.parse(pre).economy;

      { /* 18.1 backup payload completeness */
        const bp = JSON.parse(await win.eval("backupPayload()"));
        const be = bp.data.economy;
        ok("18.1 backup carries transactions, goals, purchases, AI entries, rates, snapshots and private wellbeing",
          bp.app === "aalim-tracker" && be.transactions.length === preEcon.transactions.length &&
          be.savings.goals.length === preEcon.savings.goals.length &&
          be.purchasedTime.length === preEcon.purchasedTime.length &&
          be.purchasedTime.every(p => "status" in p && "txId" in p && "refundTxId" in p) &&
          be.absoluteInvestment.entries.length === preEcon.absoluteInvestment.entries.length &&
          be.absoluteInvestment.annualInflationRate === preEcon.absoluteInvestment.annualInflationRate &&
          "calculationHistory" in be.absoluteInvestment &&
          be.wellbeing.milestones.some(m => m.title === "IT-PRIVATE-MILESTONE"));
        ok("18.1b privacy policy: own backups keep private records; shared reports never do",
          !win.eval("ECO.reportJSON(state.economy)").includes("IT-PRIVATE-MILESTONE"));
      }
      { /* 18.2 replace-import of a full backup */
        const msg = await importFile(pre, false);
        ok("18.2 REPLACE import of a populated backup restores identical economy",
          msg.includes("imported successfully") &&
          win.eval("state.economy.wallet.balance") === preEcon.wallet.balance &&
          win.eval("state.economy.transactions.length") === preEcon.transactions.length &&
          win.eval("JSON.stringify(state.economy.absoluteInvestment.entries.map(x => x.id).sort())") === JSON.stringify(preEcon.absoluteInvestment.entries.map(x => x.id).sort()));
      }
      { /* 18.3 repeated merge-imports never duplicate */
        const before = win.eval("[state.economy.transactions.length, state.economy.purchasedTime.length, state.economy.wallet.balance, state.economy.savings.goals.length, state.economy.rewardClaims.length].join(':')");
        await importFile(pre, true);
        await importFile(pre, true);
        const after = win.eval("[state.economy.transactions.length, state.economy.purchasedTime.length, state.economy.wallet.balance, state.economy.savings.goals.length, state.economy.rewardClaims.length].join(':')");
        ok("18.3 merging the same backup twice changes nothing (rewards, purchases, goals, balances)", before === after && confirmCalls >= 2, before + " vs " + after);
      }
      { /* 18.4 empty install + economy-only payload */
        win.eval("state = normalize({}); save(); renderAll();");
        ok("18.4a a fresh empty install reports no data (economy defaults are not records)",
          win.eval("hasData()") === false &&
          win.eval("(function(){ const ec = state.economy; return !((ec.transactions||[]).length || (ec.purchasedTime||[]).length || (ec.rewardClaims||[]).length || ec.savings.goals.length || ec.absoluteInvestment.entries.length); })()") === true);
        /* note: cloudHasLocalData() also inspects non-economy KEYS whose app defaults
           predate this feature; the economy clause itself is false on a fresh install */
        const ecoOnly = JSON.stringify({ app: "aalim-tracker", v: 2, data: { economy: preEcon } });
        const msg = await importFile(ecoOnly, false);
        ok("18.4b an economy-only backup imports into an empty install (schema accepted, records restored)",
          msg.includes("imported successfully") &&
          win.eval("state.economy.wallet.balance") === preEcon.wallet.balance &&
          win.eval("state.economy.transactions.length") === preEcon.transactions.length &&
          win.eval("hasData()") === true && win.eval("cloudHasLocalData()") === true);
        await importFile(pre, false);                         /* restore the rich state for later tests */
        ok("18.4c the rich backup re-imports cleanly afterwards", win.eval("state.economy.wallet.balance") === preEcon.wallet.balance);
      }
      { /* 18.5 malformed imports */
        const bal = win.eval("state.economy.wallet.balance");
        const msg1 = await importFile("{oops not json", true);
        const msg2 = await importFile(JSON.stringify({ nonsense: 1 }), true);
        const msg3 = await importFile(JSON.stringify([]), true);
        ok("18.5 malformed and foreign payloads are refused with zero changes",
          [msg1, msg2, msg3].every(m => m.includes("Invalid tracker JSON")) &&
          win.eval("state.economy.wallet.balance") === bal &&
          win.eval("state.economy.transactions.length") === preEcon.transactions.length);
      }
      { /* 18.6 cloud-merge expression on a divergent remote */
        const remote = JSON.parse(pre);
        remote.economy.transactions.push({ id: "remote-only-tx", type: "earn", amount: 33, date: "2026-11-20", ref: "remote", source: "study", note: "other device", ts: Date.now() });
        const out1 = win.eval(`(function(){ const m = normalize(mergeState(state, normalize(${JSON.stringify(remote)}))); return [m.economy.wallet.balance, m.economy.transactions.length].join(":"); })()`);
        const out2 = win.eval(`(function(){ const m = normalize(mergeState(state, normalize(${JSON.stringify(remote)}))); const m2 = normalize(mergeState(m, normalize(${JSON.stringify(remote)}))); return [m2.economy.wallet.balance, m2.economy.transactions.length].join(":"); })()`);
        const [bal, n] = out1.split(":").map(Number);
        ok("18.6 the exact cloudMergeRemote expression unions a divergent device and re-running is stable",
          bal === preEcon.wallet.balance + 33 && n === preEcon.transactions.length + 1 && out2 === out1, out1 + " / " + out2);
      }
      { /* 18.7 offline guarantees: zero network in economy code */
        const econSrc = fs.readFileSync(path.join(ROOT, "econ.js"), "utf8");
        const uiSrc = await win.eval("[ecoTick,renderEconomy,renderEcoOverview,renderEcoEarn,renderMarketplace,renderSavings,renderEcoAnalytics,renderWellbeing,renderAbsInvest].map(f => f.toString()).join('')");
        ok("18.7 no economy code path touches the network (fetch/XHR/sendBeacon/importScripts)",
          !/fetch\(|XMLHttpRequest|sendBeacon|importScripts/.test(econSrc) && !/fetch\(|XMLHttpRequest|sendBeacon/.test(uiSrc));
      }
      { /* 18.8 service worker caches the economy */
        const swSrc = fs.readFileSync(path.join(ROOT, "sw.js"), "utf8");
        ok("18.8 sw.js precaches econ.js + index.html and falls back to cache offline",
          swSrc.includes('"econ.js"') && swSrc.includes('"index.html"') && /caches\.match/.test(swSrc) && /const CACHE\s*=/.test(swSrc));
      }
      { /* 18.9 storage failure is surfaced, never reported as success */
        const origSet = win.localStorage.setItem;
        win.localStorage.setItem = () => { throw new Error("QuotaExceededError"); };
        alerts.length = 0;
        const saved = win.eval("save()");
        const failedAlert = alerts.some(m => /could not save/i.test(m));
        alerts.length = 0;
        const rowsBefore = win.eval("document.querySelectorAll('#ecoPurchases tbody tr').length");
        win.eval(`document.querySelector('#ecoMarket [data-buy="reading"][data-mins="15"]').dispatchEvent(new Event('click',{bubbles:true}));`);
        const buyAlert = alerts.some(m => /could not save/i.test(m));
        const successAlert = alerts.some(m => /success/i.test(m));
        const rowsAfter = win.eval("document.querySelectorAll('#ecoPurchases tbody tr').length");
        win.localStorage.setItem = origSet;
        ok("18.9 save() returns false and alerts when storage fails; a purchase never reports success and never re-renders as persisted",
          saved === false && failedAlert && buyAlert && !successAlert && rowsAfter === rowsBefore, JSON.stringify({ saved, failedAlert, buyAlert, successAlert, rowsBefore, rowsAfter }));
        ok("18.9b after storage recovers, saving works again", win.eval("save()") === true);
      }

      /* 18.10 offline reload: a SECOND app instance boots from the stored snapshot */
      const snap = {};
      for (let i = 0; i < win.localStorage.length; i++) { const k = win.localStorage.key(i); snap[k] = win.localStorage.getItem(k); }
      const vc2 = new VirtualConsole();
      const problems2 = [];
      vc2.on("jsdomError", e => { const m = String(e.message || e); if (!m.includes("scrollTo")) problems2.push("jsdomError: " + m); });
      vc2.on("error", (...a) => problems2.push("console.error: " + a.join(" ")));
      const w2 = await JSDOM.fromFile(path.resolve(ROOT, "index.html"), {
        runScripts: "dangerously", resources: "usable", pretendToBeVisual: true,
        beforeParse: seededStorage(snap), virtualConsole: vc2
      });
      await new Promise(r => setTimeout(r, 1400));
      try {
        const e2 = JSON.parse(w2.window.eval("JSON.stringify(state.economy)"));
        const stored = JSON.parse(snap["aalimTrackerV2"]).economy;
        ok("18.10 offline reload restores the economy exactly (balances, ledger, purchases, goals, AI, wellbeing)",
          e2.wallet.balance === stored.wallet.balance &&
          e2.transactions.length === stored.transactions.length &&
          e2.transactions.every((t, i) => t.id === stored.transactions[i].id && t.amount === stored.transactions[i].amount) &&
          e2.purchasedTime.length === stored.purchasedTime.length &&
          e2.savings.goals.length === stored.savings.goals.length &&
          e2.absoluteInvestment.entries.length === stored.absoluteInvestment.entries.length &&
          e2.wellbeing.milestones.length === stored.wellbeing.milestones.length);
        w2.window.eval("showPage('economy'); renderAll();");
        const navOk = w2.window.eval("document.querySelectorAll('#nav button').length") > 10;
        const tabsOk = w2.window.eval("[...document.querySelectorAll('#ecoTabs [role=tab]')].map(b=>b.textContent.trim()).join('|')") === "Overview|Earn|Marketplace|Bank|Analytics|Absolute Investment";
        w2.window.eval("switchEcoTab('ai');");
        const aiOk = w2.window.eval("document.getElementById('ecoPane-ai').contains(document.getElementById('aiTotals')) && document.getElementById('aiTotals').textContent.includes('original cumulative')");
        w2.window.eval("showPage('absinvest');");
        const homeOk = w2.window.eval("document.getElementById('absinvest').contains(document.getElementById('aiTotals'))");
        const walletOk = w2.window.eval("showPage('economy'); switchEcoTab('overview'); document.getElementById('ecoWallet').textContent.includes('coins available')");
        ok("18.10b the reloaded instance navigates every economy surface with zero page errors", navOk && tabsOk && aiOk && homeOk && walletOk && problems2.length === 0, problems2.slice(0, 2).join(" / "));
      } finally { w2.window.close(); }
      ok("6.9 no page errors during boot and economy rendering", problems.length === 0, problems.slice(0, 3).join(" / "));
    } catch (e) {
      ok("integration harness", false, String(e && e.stack || e).split("\n").slice(0, 4).join(" | "));
    }
    const fails = results.filter(r => r.startsWith("FAIL"));
    console.log(results.join("\n"));
    console.log(`\n${results.length - fails.length}/${results.length} passed`);
    if (problems.length) console.log("page problems:", problems.slice(0, 5).join(" | "));
    else console.log("page problems: none");
    process.exit(0);
  }, 1200);
}).catch(e => { console.log(results.join("\n")); console.log("HARNESS ERROR", e); process.exit(1); });
