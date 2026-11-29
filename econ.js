/* ============================================================================
   AALIM TRACKER · econ.js — Personal Economy core (model + ledger integrity).

   Fictional in-app coins only. No real money, no payments, no banking, no
   debt, no fines. Every movement of coins is an immutable transaction; the
   wallet and savings balances are DERIVED from the ledger by recompute(), so
   stored totals can never drift from history. Corrections are new `adjust`
   transactions — history is never rewritten.

   This module is UI-free on purpose: the earning engine, marketplace,
   savings UI and Absolute Investment panel are built on top of it in later
   stages. It loads before the inline app script and exposes window.ECO; in
   Node it also exports for unit tests.

   Rules enforced here (see docs/ECONOMY-PLAN.md):
     · no negative balances — spend/save/withdraw validate first and refuse
     · one reward per (record, kind) forever — claim() is idempotent
     · merges union by stable id, never duplicate a transaction
     · essentials (sleep, meals, prayer, rest, breaks) are never purchasable
   ========================================================================== */
(function (root) {
  "use strict";

  var VERSION = 1;

  /* ------------------------------------------------------------- defaults */
  function defaultSettings() {
    return {
      currency: "coins",                 /* fictional; never INR */
      wagePerHour: 20,                   /* coins per verified study hour */
      dailyCap: 100,                     /* max coins earned per day */
      refundPending: true,               /* cancel before start = full refund */
      payExtraHourly: false,             /* extracurricular hourly wage is opt-in */
      bonuses: {
        homework: 5, chapter: 10, mock: 25, mastered: 15, project: 40,
        reading: 4, engineering: 4, research: 4, drawing: 4, chess: 4
      }
    };
  }
  /* Prices are coins per 15-minute unit — prioritisation prices, not worth.
     Essentials are deliberately absent: they are free, always. */
  function defaultCatalog() {
    return [
      { id: "reading",    name: "Reading",          cat: "mind",     price15: 1, limitDaily: 240 },
      { id: "engineering",name: "Engineering",      cat: "make",     price15: 1, limitDaily: 240 },
      { id: "research",   name: "Research",         cat: "mind",     price15: 1, limitDaily: 240 },
      { id: "drawing",    name: "Drawing",          cat: "make",     price15: 1, limitDaily: 240 },
      { id: "chess",      name: "Chess",            cat: "mind",     price15: 2, limitDaily: 180 },
      { id: "gaming",     name: "Gaming",           cat: "play",     price15: 4, limitDaily: 120 },
      { id: "browsing",   name: "Casual browsing",  cat: "play",     price15: 6, limitDaily: 60 }
    ];
  }
  function defaults() {
    return {
      version: VERSION,
      wallet: { balance: 0, totalEarned: 0, totalSpent: 0 },
      savings: { balance: 0, goals: [] },
      transactions: [],
      rewardClaims: [],
      activityCatalog: defaultCatalog(),
      purchasedTime: [],
      settings: defaultSettings(),
      absoluteInvestment: {
        entries: [],
        annualInflationRate: null,       /* null = user has not provided one */
        additionalGrowthRate: 0.04,
        calculationHistory: []
      }
    };
  }

  /* ---------------------------------------------------------------- utils */
  var seq = 0;
  function id(prefix) {
    seq = (seq + 1) % 1296;
    return prefix + "-" + Date.now().toString(36) + "-" +
      Math.random().toString(36).slice(2, 6) + seq.toString(36);
  }
  var int = function (v) { v = Math.round(Number(v)); return Number.isFinite(v) ? v : 0; };
  var pos = function (v) { return Math.max(0, int(v)); };
  function todayStr() {
    var d = new Date();
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }

  /* -------------------------------------------------------------- ledger */
  var WALLET_SIGN = { earn: 1, spend: -1, refund: 1, save: -1, withdraw: 1, adjust: 0 };
  function txWallet(t) {
    var a = int(t.amount);
    if (t.type === "adjust") return a;               /* signed correction */
    var s = WALLET_SIGN[t.type];
    return s === undefined ? 0 : a * s;
  }
  function txSavings(t) {
    var a = int(t.amount);
    if (t.type === "save") return a;
    if (t.type === "withdraw") return -a;
    return 0;
  }
  /* balances are derived: the ledger is the single source of truth */
  function recompute(e) {
    var bal = 0, sav = 0, earned = 0, spent = 0;
    (e.transactions || []).forEach(function (t) {
      bal += txWallet(t); sav += txSavings(t);
      if (t.type === "earn") earned += pos(t.amount);
      if (t.type === "spend") spent += pos(t.amount);
      if (t.type === "refund") spent -= pos(t.amount);
    });
    e.wallet = e.wallet || {};
    e.wallet.balance = bal;                          /* may never go < 0 */
    e.wallet.totalEarned = earned;
    e.wallet.totalSpent = Math.max(0, spent);
    e.savings = e.savings || {};
    e.savings.balance = sav;
    return e;
  }
  function addTx(e, type, amount, o) {
    o = o || {};
    var t = {
      id: o.id || id("tx"), ts: o.ts || Date.now(), date: o.date || todayStr(),
      type: type, amount: type === "adjust" ? int(amount) : pos(amount),
      ref: o.ref || "", source: o.source || "", note: o.note || ""
    };
    e.transactions.push(t);
    recompute(e);
    return t;
  }
  /* guards — refusal, never debt */
  function canAfford(e, amount) { return e.wallet.balance >= pos(amount) && pos(amount) > 0; }
  function spend(e, amount, o) {
    if (!canAfford(e, amount)) return { ok: false, why: "insufficient" };
    return { ok: true, tx: addTx(e, "spend", amount, o) };
  }
  function refund(e, amount, o) { return { ok: true, tx: addTx(e, "refund", amount, o) }; }
  function earn(e, amount, o) { return { ok: true, tx: addTx(e, "earn", amount, o) }; }
  function adjust(e, signedAmount, o) { return { ok: true, tx: addTx(e, "adjust", signedAmount, o) }; }
  function toSavings(e, amount, o) {
    if (!canAfford(e, amount)) return { ok: false, why: "insufficient" };
    return { ok: true, tx: addTx(e, "save", amount, o) };
  }
  function fromSavings(e, amount, o) {
    if (e.savings.balance < pos(amount) || pos(amount) <= 0) return { ok: false, why: "insufficient" };
    return { ok: true, tx: addTx(e, "withdraw", amount, o) };
  }
  /* one reward per (record ref, kind), forever */
  function claimed(e, ref, kind) {
    return (e.rewardClaims || []).some(function (c) { return c.ref === ref && c.kind === kind; });
  }
  function claim(e, ref, kind, amount, o) {
    if (claimed(e, ref, kind)) return { ok: false, why: "already-claimed" };
    o = o || {};
    var cid = o.id || id("cl");
    e.rewardClaims.push({ id: cid, ref: ref, kind: kind, amount: pos(amount), ts: o.ts || Date.now(), date: o.date || todayStr() });
    /* the paying transaction gets a deterministic id derived from the record,
       so two devices that recorded the same claim merge into ONE payment */
    var po = Object.assign({}, o, { id: "txc-" + ref + "|" + kind });
    return { ok: true, tx: earn(e, amount, po) };
  }

  /* ---------------------------------------------------------- normalize */
  function normTx(t) {
    if (!t || typeof t !== "object") return null;
    var type = String(t.type || "");
    if (!(type in WALLET_SIGN)) return null;
    return {
      id: String(t.id || id("tx")), ts: Number(t.ts) || 0, date: String(t.date || ""),
      type: type,
      /* magnitudes are non-negative: a hostile negative amount is kept at its
         magnitude (never discarded, never allowed as debt); only audited
         corrections carry a sign */
      amount: type === "adjust" ? int(t.amount) : pos(Math.abs(int(t.amount))),
      ref: String(t.ref || ""), source: String(t.source || ""), note: String(t.note || "")
    };
  }
  function normalize(x) {
    var e = defaults();
    if (!x || typeof x !== "object" || Array.isArray(x)) return e;
    var A = function (v) { return Array.isArray(v) ? v : []; };

    var txs = [], seenTx = {};
    A(x.transactions).forEach(function (t) {
      var n = normTx(t);
      if (n && !seenTx[n.id]) { seenTx[n.id] = 1; txs.push(n); }
    });
    e.transactions = txs;

    var claims = [], seenCl = {};
    A(x.rewardClaims).forEach(function (c) {
      if (!c || typeof c !== "object") return;
      var ref = String(c.ref || ""), kind = String(c.kind || "");
      var k = ref + "|" + kind;
      if (!ref || seenCl[k]) return;                  /* dedupe: one reward per record+kind */
      seenCl[k] = 1;
      claims.push({ id: String(c.id || id("cl")), ref: ref, kind: kind, amount: pos(c.amount), ts: Number(c.ts) || 0, date: String(c.date || "") });
    });
    e.rewardClaims = claims;

    var cat = {}, catList = [];
    A(x.activityCatalog).forEach(function (a) {
      if (!a || typeof a !== "object" || !a.id) return;
      if (cat[a.id]) return;
      cat[a.id] = 1;
      catList.push({
        id: String(a.id), name: String(a.name || a.id), cat: String(a.cat || "other"),
        price15: pos(a.price15), limitDaily: a.limitDaily === null ? null : pos(a.limitDaily)
      });
    });
    e.activityCatalog = catList.length ? catList : defaultCatalog();

    var pt = [], seenPt = {};
    A(x.purchasedTime).forEach(function (p) {
      if (!p || typeof p !== "object" || !p.id || seenPt[p.id]) return;
      seenPt[p.id] = 1;
      var st = String(p.status || "pending");
      if (["pending", "active", "done", "cancelled"].indexOf(st) < 0) st = "pending";
      pt.push({
        id: String(p.id), activityId: String(p.activityId || ""), mins: pos(p.mins),
        cost: pos(p.cost), txId: String(p.txId || ""), status: st,
        startedAt: Number(p.startedAt) || 0, endedAt: Number(p.endedAt) || 0, createdAt: Number(p.createdAt) || 0
      });
    });
    e.purchasedTime = pt;

    var goals = [], seenG = {};
    A(x.savings && x.savings.goals).forEach(function (g) {
      if (!g || typeof g !== "object" || !g.id || seenG[g.id]) return;
      seenG[g.id] = 1;
      goals.push({ id: String(g.id), name: String(g.name || "Goal"), target: pos(g.target), createdAt: Number(g.createdAt) || 0, note: String(g.note || "") });
    });
    e.savings.goals = goals;

    var s = x.settings || {};
    var d = defaultSettings();
    e.settings = {
      currency: d.currency,
      wagePerHour: pos(s.wagePerHour === undefined ? d.wagePerHour : s.wagePerHour),
      dailyCap: pos(s.dailyCap === undefined ? d.dailyCap : s.dailyCap),
      refundPending: s.refundPending === undefined ? d.refundPending : !!s.refundPending,
      payExtraHourly: !!s.payExtraHourly,
      bonuses: Object.assign({}, d.bonuses, (s.bonuses && typeof s.bonuses === "object") ? s.bonuses : {})
    };

    var ai = x.absoluteInvestment || {};
    var entries = [], seenE = {};
    A(ai.entries).forEach(function (en) {
      if (!en || typeof en !== "object" || !en.id || seenE[en.id]) return;
      seenE[en.id] = 1;
      var status = String(en.status || "estimated");
      if (status !== "documented") status = "estimated";
      entries.push({
        id: String(en.id), category: String(en.category || "other"), desc: String(en.desc || ""),
        amount: pos(en.amount), period: String(en.period || ""), recurring: !!en.recurring,
        notes: String(en.notes || ""), status: status, createdAt: Number(en.createdAt) || 0
      });
    });
    var hist = [], seenH = {};
    A(ai.calculationHistory).forEach(function (h) {
      if (!h || typeof h !== "object" || !h.id || seenH[h.id]) return;
      seenH[h.id] = 1; hist.push(h);
    });
    e.absoluteInvestment = {
      entries: entries,
      annualInflationRate: ai.annualInflationRate === null || ai.annualInflationRate === undefined ? null : Math.max(0, Number(ai.annualInflationRate) || 0),
      additionalGrowthRate: ai.additionalGrowthRate === undefined ? 0.04 : Math.max(0, Number(ai.additionalGrowthRate) || 0),
      calculationHistory: hist
    };

    e.version = VERSION;
    return recompute(e);
  }

  /* -------------------------------------------------------------- merge */
  function byId(list, key) {
    var out = [], seen = {};
    (list || []).forEach(function (i) {
      if (!i || !i[key] || seen[i[key]]) return;
      seen[i[key]] = 1; out.push(i);
    });
    return out;
  }
  function merge(a, b) {
    a = normalize(a); b = normalize(b);
    var e = normalize({
      transactions: byId(a.transactions.concat(b.transactions), "id"),
      rewardClaims: byId(a.rewardClaims.concat(b.rewardClaims), "id"),
      purchasedTime: byId(a.purchasedTime.concat(b.purchasedTime), "id"),
      activityCatalog: byId(a.activityCatalog.concat(b.activityCatalog), "id"),
      savings: { goals: byId(a.savings.goals.concat(b.savings.goals), "id") },
      settings: Object.assign({}, a.settings, b.settings),
      absoluteInvestment: {
        entries: byId(a.absoluteInvestment.entries.concat(b.absoluteInvestment.entries), "id"),
        annualInflationRate: b.absoluteInvestment.annualInflationRate !== null ? b.absoluteInvestment.annualInflationRate : a.absoluteInvestment.annualInflationRate,
        additionalGrowthRate: b.absoluteInvestment.additionalGrowthRate,
        calculationHistory: byId(a.absoluteInvestment.calculationHistory.concat(b.absoluteInvestment.calculationHistory), "id")
      }
    });
    return recompute(e);
  }

  var ECO = {
    VERSION: VERSION, defaults: defaults, normalize: normalize, merge: merge, recompute: recompute,
    id: id, today: todayStr,
    addTx: addTx, earn: earn, spend: spend, refund: refund, adjust: adjust,
    toSavings: toSavings, fromSavings: fromSavings, canAfford: canAfford,
    claim: claim, claimed: claimed,
    txWallet: txWallet, txSavings: txSavings
  };
  if (typeof module !== "undefined" && module.exports) module.exports = ECO;
  root.ECO = ECO;
})(typeof window !== "undefined" ? window : globalThis);
