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
      dailyCap: 100,                     /* max wage coins per day (bonuses excluded) */
      extraWagePerHour: 10,              /* opt-in extracurricular hourly wage */
      wageStartDate: null,               /* null = set to "today" on first engine run:
                                            history is NEVER auto-paid (no windfall);
                                            backfillWages() is the explicit opt-in */
      bonusBaselineDone: false,          /* first run snapshots existing completions
                                            as zero-pay claims so old records never pay */
      refundPending: true,               /* cancel before start = full refund */
      payExtraHourly: false,             /* extracurricular hourly wage is opt-in */
      bonuses: {
        homework: 5, chapter: 10, mock: 25, mastered: 15, project: 40, hobby: 5,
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
    /* ledger integrity: an explicit tx id can only ever exist once — a merge
       that reunites a purchase with its refund can never double-count it */
    if (o.id) {
      var dup = null;
      (e.transactions || []).forEach(function (t2) { if (t2.id === o.id) dup = t2; });
      if (dup) return dup;
    }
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
    e.rewardClaims.push({ id: cid, ref: ref, kind: kind, amount: pos(amount), ts: o.ts || Date.now(), date: o.date || todayStr(), baseline: !!o.baseline || undefined });
    if (o.baseline) return { ok: true, tx: null, baseline: true };  /* snapshot: records the ref, pays nothing */
    /* the paying transaction gets a deterministic id derived from the record,
       so two devices that recorded the same claim merge into ONE payment;
       the claim ref travels on the tx so paidForPrefix can audit a day */
    var po = Object.assign({}, o, { id: "txc-" + ref + "|" + kind, ref: o.ref || ref });
    var res = earn(e, amount, po);
    return { ok: true, tx: res.tx };
  }

  /* ------------------------------------------------------- Stage 3: wages
     processRewards(e, view) is the ONLY paying path. It is idempotent, runs
     on every render tick, never mutates tracker records, and refuses to pay
     for history unless the user explicitly backfills.

     view = { today, study:[{date,mins}], homework:[{id,title,status}],
              progress:{key:status}, hobbyLog:[{id,date,mins,title}],
              extraLog:[{date,activity,mins}] }

     Formulas (all integer coins, floor-rounded, never negative):
       study minutes on D  → floor(mins/60 × wagePerHour)
       opt-in extra wage   → floor(extraMins/60 × extraWagePerHour)
       daily wage total    → min(study + extra, dailyCap)   (bonuses uncapped)
       top-ups             → diff vs already-paid, claim ref carries the
                              expected total so merges converge, never double
     Bonuses: homework "Done" → bonuses.homework keyed hw:<id>;
              progress "Mastered" → bonuses.mastered keyed ch:<subject|chapter>;
              hobbyLog session → bonuses.hobby keyed hb:<id>.
     Records that already existed when the economy was first enabled are
     snapshotted as zero-pay baseline claims — no retroactive windfall.   */
  function paidForPrefix(e, prefix) {
    return (e.transactions || []).reduce(function (n, t) {
      if (String(t.ref || "").indexOf(prefix) !== 0) return n;
      return n + txWallet(t);
    }, 0);
  }
  function minsOn(list, date) {
    return (list || []).reduce(function (n, r) {
      return r && r.date === date ? n + Math.max(0, int(r.mins)) : n;
    }, 0);
  }
  function wageDays(view) {
    /* every distinct date across the activity sources, ascending */
    var set = {};
    ["study", "hobbyLog", "extraLog"].forEach(function (k) {
      (view[k] || []).forEach(function (r) { if (r && r.date) set[r.date] = 1; });
    });
    return Object.keys(set).sort();
  }
  function processRewards(e, view) {
    view = view || {};
    var st = e.settings, out = { changed: false, paid: [], baselined: 0 };
    var today = view.today || todayStr();

    /* 1. wage policy: wages start the day the economy is first enabled */
    if (!st.wageStartDate) { st.wageStartDate = today; out.changed = true; }

    /* 2. baseline snapshot of pre-existing completions (zero-pay claims) */
    if (!st.bonusBaselineDone) {
      (view.homework || []).forEach(function (h) {
        if (h && h.id && h.status === "Done") {
          var r = claim(e, "hw:" + h.id, "bonus", 0, { baseline: true, source: "homework", note: "Baseline (existed before Economy was enabled)" });
          if (r.ok) out.baselined++;
        }
      });
      Object.keys(view.progress || {}).forEach(function (k) {
        if (view.progress[k] === "Mastered") {
          var r = claim(e, "ch:" + k, "bonus", 0, { baseline: true, source: "chapter", note: "Baseline (existed before Economy was enabled)" });
          if (r.ok) out.baselined++;
        }
      });
      (view.hobbyLog || []).forEach(function (h) {
        if (h && h.id) {
          var r = claim(e, "hb:" + h.id, "bonus", 0, { baseline: true, source: "hobby", note: "Baseline (existed before Economy was enabled)" });
          if (r.ok) out.baselined++;
        }
      });
      st.bonusBaselineDone = true;
      out.changed = true;
    }

    /* 3. daily wages — proportional, capped, top-up-safe */
    wageDays(view).forEach(function (D) {
      if (D < st.wageStartDate) return;              /* history needs explicit backfill */
      if (D > today) return;                         /* never pay for the future */
      var studyPart = Math.floor(minsOn(view.study, D) / 60 * pos(st.wagePerHour));
      var extraPart = st.payExtraHourly
        ? Math.floor((minsOn(view.hobbyLog, D) + minsOn(view.extraLog, D)) / 60 * pos(st.extraWagePerHour))
        : 0;
      var expected = Math.min(studyPart + extraPart, pos(st.dailyCap));
      var paid = paidForPrefix(e, "wage:" + D + ":");
      var diff = expected - paid;
      if (diff <= 0) return;
      var r = claim(e, "wage:" + D + ":" + expected, "wage", diff, {
        source: "study", date: today,
        note: "Study wage " + D + " · " + minsOn(view.study, D) + " min" +
              (extraPart ? " + extra " + (minsOn(view.hobbyLog, D) + minsOn(view.extraLog, D)) + " min" : "")
      });
      if (r.ok) { out.changed = true; out.paid.push(r.tx); }
    });

    /* 4. completion bonuses — genuine completions, stable ids, once each */
    (view.homework || []).forEach(function (h) {
      if (!h || !h.id || h.status !== "Done") return;
      var r = claim(e, "hw:" + h.id, "bonus", pos(st.bonuses.homework), {
        source: "homework", note: "Homework done: " + (h.title || h.id)
      });
      if (r.ok && r.tx) { out.changed = true; out.paid.push(r.tx); }
    });
    Object.keys(view.progress || {}).forEach(function (k) {
      if (view.progress[k] !== "Mastered") return;
      var r = claim(e, "ch:" + k, "bonus", pos(st.bonuses.mastered), {
        source: "chapter", note: "Chapter mastered: " + k.replace("|", " · ")
      });
      if (r.ok && r.tx) { out.changed = true; out.paid.push(r.tx); }
    });
    (view.hobbyLog || []).forEach(function (h) {
      if (!h || !h.id) return;
      var r = claim(e, "hb:" + h.id, "bonus", pos(st.bonuses.hobby), {
        source: "hobby", note: "Skill session: " + (h.title || h.sec || "extracurricular")
      });
      if (r.ok && r.tx) { out.changed = true; out.paid.push(r.tx); }
    });

    if (out.changed) recompute(e);
    return out;
  }
  /* Explicit migration policy: the user (and only the user) can opt to reward
     historical study days. Everything still flows through the daily cap and
     the idempotent claims — a backfill can never double-pay. */
  function backfillWages(e, view) {
    var days = wageDays(view || {}).filter(function (D) { return minsOn((view || {}).study, D) > 0; });
    if (!days.length) return { ok: false, why: "no-history" };
    e.settings.wageStartDate = days[0];
    return { ok: true, from: days[0] };
  }

  /* --------------------------------------------- Stage 4: time marketplace
     Buying discretionary time is the ONLY spend path. Rules:
       · durations 15/30/60/120 min; cost = price15 × mins/15 (integer coins)
       · essentials are never purchasable — enforced at buy AND catalogue-add
       · wallet balance is validated first; a refused buy leaves NO trace
       · per-activity daily limits in minutes (cancelled buys don't count)
       · lifecycle pending → active → done; only PENDING can be cancelled,
         cancellation before start = full refund (settings.refundPending)
       · spend and refund tx ids are deterministic per purchase, so imports
         and multi-device merges can never pay or refund one purchase twice
     The ledger (spend/refund) stays the single source of truth. */
  var ESSENTIAL_RE = /sleep|nap|meal|eat|food|prayer|pray|rest|break|water|hygiene|medic/i;
  var DURATIONS = [15, 30, 60, 120];
  function isEssential(a) {
    return !a || ESSENTIAL_RE.test(String(a.id || "") + " " + String(a.name || ""));
  }
  function catalogGet(e, activityId) {
    var list = e.activityCatalog || [], hit = null;
    list.forEach(function (a) { if (a.id === activityId) hit = a; });
    return hit;
  }
  function dayUsage(e, activityId, date) {
    return (e.purchasedTime || []).reduce(function (n, p) {
      return p && p.activityId === activityId && p.date === date && p.status !== "cancelled" ? n + pos(p.mins) : n;
    }, 0);
  }
  function priceFor(act, mins) { return pos(act.price15) * (int(mins) / 15); }
  function findPurchase(e, pid) {
    var hit = null;
    (e.purchasedTime || []).forEach(function (p) { if (p && p.id === pid) hit = p; });
    return hit;
  }
  function buy(e, activityId, mins, o) {
    o = o || {};
    var act = catalogGet(e, activityId);
    if (!act) return { ok: false, why: "unknown-activity" };
    if (isEssential(act)) return { ok: false, why: "essential-never-purchasable" };
    mins = int(mins);
    if (DURATIONS.indexOf(mins) < 0) return { ok: false, why: "bad-duration" };
    var date = /^\d{4}-\d{2}-\d{2}$/.test(String(o.date || "")) ? String(o.date) : todayStr();
    var limit = act.limitDaily === null ? null : pos(act.limitDaily);
    if (limit !== null && limit > 0 && dayUsage(e, act.id, date) + mins > limit) return { ok: false, why: "daily-limit" };
    var cost = priceFor(act, mins);
    if (!(cost > 0)) return { ok: false, why: "bad-price" };
    if (!canAfford(e, cost)) return { ok: false, why: "insufficient" };
    var pid = o.id || id("pt");
    var res = spend(e, cost, {
      id: "txb-" + pid, ref: "buy:" + pid, source: "market", date: date,
      note: act.name + " · " + mins + " min"
    });
    if (!res.ok) return res;                              /* balance guard — leaves no trace */
    var p = {
      id: pid, activityId: act.id, name: act.name, mins: mins, cost: cost, date: date,
      txId: res.tx.id, refundTxId: "", status: "pending",
      startedAt: 0, endedAt: 0, createdAt: res.tx.ts || Date.now()
    };
    e.purchasedTime.push(p);
    return { ok: true, purchase: p, tx: res.tx };
  }
  function startPurchase(e, pid, ts) {
    var p = findPurchase(e, pid);
    if (!p) return { ok: false, why: "not-found" };
    if (p.status !== "pending") return { ok: false, why: "not-pending" };
    p.status = "active"; p.startedAt = ts || Date.now();
    return { ok: true, purchase: p };
  }
  function completePurchase(e, pid, ts) {
    var p = findPurchase(e, pid);
    if (!p) return { ok: false, why: "not-found" };
    if (p.status !== "active") return { ok: false, why: "not-active" };
    p.status = "done"; p.endedAt = ts || Date.now();
    return { ok: true, purchase: p };
  }
  function cancelPurchase(e, pid, ts) {
    var p = findPurchase(e, pid);
    if (!p) return { ok: false, why: "not-found" };
    if (p.status === "active") return { ok: false, why: "already-started" };
    if (p.status === "done") return { ok: false, why: "already-done" };
    if (p.status === "cancelled") return { ok: false, why: "already-cancelled" };
    p.status = "cancelled"; p.endedAt = ts || Date.now();
    var tx = null;
    if (e.settings.refundPending && p.refundTxId !== "txr-" + p.id) {
      /* deterministic refund id: merges can never refund one purchase twice */
      var r = refund(e, p.cost, { id: "txr-" + p.id, ref: "cancel:" + p.id, source: "market", date: p.date, note: "Cancelled before start: " + p.name + " · " + p.mins + " min" });
      tx = r.tx;
      if (tx) { p.refundTxId = tx.id; recompute(e); }
    }
    return { ok: true, purchase: p, tx: tx };
  }
  function addActivity(e, spec) {
    spec = spec || {};
    var name = String(spec.name || "").trim();
    if (!name) return { ok: false, why: "empty-name" };
    var cand = { id: String(spec.id || name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || ("act-" + id("a").slice(3))), name: name };
    if (isEssential(cand)) return { ok: false, why: "essential-never-purchasable" };
    if (catalogGet(e, cand.id)) return { ok: false, why: "duplicate-activity" };
    var a = {
      id: cand.id, name: name, cat: String(spec.cat || "custom"),
      price15: pos(spec.price15 === undefined ? 3 : spec.price15),
      limitDaily: spec.limitDaily === null || spec.limitDaily === "" ? null : pos(spec.limitDaily)
    };
    if (!(a.price15 > 0)) return { ok: false, why: "bad-price" };
    e.activityCatalog.push(a);
    return { ok: true, activity: a };
  }
  function setCatalogPrice(e, activityId, price15) {
    var a = catalogGet(e, activityId);
    if (!a) return { ok: false, why: "unknown-activity" };
    a.price15 = pos(price15);                              /* future buys only; past prices stay on their records */
    return { ok: true, activity: a };
  }
  function setCatalogLimit(e, activityId, limitDaily) {
    var a = catalogGet(e, activityId);
    if (!a) return { ok: false, why: "unknown-activity" };
    a.limitDaily = limitDaily === null || limitDaily === "" ? null : pos(limitDaily);
    return { ok: true, activity: a };
  }
  function resetCatalog(e) { e.activityCatalog = defaultCatalog(); return { ok: true }; }

  /* ------------------------------------------------------- Stage 5: savings
     Voluntary only — nothing is ever auto-deducted, mandated or expired.
     savings.balance stays DERIVED from save/withdraw ledger transactions.
     A goal's contribution is ALSO derived: the sum of ledger movements
     tagged ref "goal:<id>". Stored numbers can't drift, merges can't
     double-count (tx ids dedupe), and deleting a goal never destroys
     coins — they simply become unallocated savings. */
  function findGoal(e, gid) {
    var hit = null;
    (e.savings.goals || []).forEach(function (g) { if (g && g.id === gid) hit = g; });
    return hit;
  }
  function goalSaved(e, gid) {
    return (e.transactions || []).reduce(function (n, t) {
      return t && t.ref === "goal:" + gid ? n + txSavings(t) : n;
    }, 0);
  }
  function goalView(e, g) {
    var saved = Math.max(0, goalSaved(e, g.id)), target = pos(g.target);
    return {
      id: g.id, name: g.name, note: g.note || "", target: target, saved: saved,
      pct: target > 0 ? Math.min(100, Math.floor(saved / target * 100)) : 0,
      remaining: Math.max(0, target - saved)
    };
  }
  function addGoal(e, spec) {
    spec = spec || {};
    var name = String(spec.name || "").trim();
    if (!name) return { ok: false, why: "empty-name" };
    var target = pos(spec.target);
    if (!(target > 0)) return { ok: false, why: "bad-target" };
    var g = { id: spec.id || id("goal"), name: name, target: target, createdAt: Date.now(), note: String(spec.note || "") };
    e.savings.goals.push(g);
    return { ok: true, goal: g };
  }
  function editGoal(e, gid, patch) {
    var g = findGoal(e, gid);
    if (!g) return { ok: false, why: "not-found" };
    patch = patch || {};
    if (patch.name !== undefined) {
      var name = String(patch.name).trim();
      if (!name) return { ok: false, why: "empty-name" };
      g.name = name;
    }
    if (patch.target !== undefined) {
      var target = pos(patch.target);
      if (!(target > 0)) return { ok: false, why: "bad-target" };
      g.target = target;                       /* derived contributions recompute against it; no tx needed */
    }
    if (patch.note !== undefined) g.note = String(patch.note);
    return { ok: true, goal: g };
  }
  function deleteGoal(e, gid) {
    var g = findGoal(e, gid);
    if (!g) return { ok: false, why: "not-found" };
    e.savings.goals = e.savings.goals.filter(function (x) { return x.id !== gid; });
    /* coins already saved stay in savings.balance — unallocated, never destroyed */
    return { ok: true, freed: Math.max(0, goalSaved(e, gid)) };
  }
  function contribute(e, gid, amount, o) {
    var g = findGoal(e, gid);
    if (!g) return { ok: false, why: "not-found" };
    o = o || {};
    var res = toSavings(e, amount, Object.assign({}, o, {
      ref: "goal:" + gid, source: "savings",
      note: o.note || ("Saved toward " + g.name)
    }));
    if (!res.ok) return res;                    /* insufficient wallet — no trace */
    return { ok: true, tx: res.tx, goal: goalView(e, g) };
  }
  function withdrawFromGoal(e, gid, amount, o) {
    var g = findGoal(e, gid);
    if (!g) return { ok: false, why: "not-found" };
    if (pos(amount) > Math.max(0, goalSaved(e, gid))) return { ok: false, why: "goal-insufficient" };
    o = o || {};
    var res = fromSavings(e, amount, Object.assign({}, o, {
      ref: "goal:" + gid, source: "savings",
      note: o.note || ("Taken back from " + g.name)
    }));
    if (!res.ok) return res;                    /* insufficient savings — no trace */
    return { ok: true, tx: res.tx, goal: goalView(e, g) };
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
        id: String(p.id), activityId: String(p.activityId || ""), name: String(p.name || p.activityId || ""),
        mins: pos(p.mins), cost: pos(p.cost), date: String(p.date || ""),
        txId: String(p.txId || ""), refundTxId: String(p.refundTxId || ""), status: st,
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
      extraWagePerHour: pos(s.extraWagePerHour === undefined ? d.extraWagePerHour : s.extraWagePerHour),
      wageStartDate: /^\d{4}-\d{2}-\d{2}$/.test(String(s.wageStartDate || "")) ? String(s.wageStartDate) : null,
      bonusBaselineDone: !!s.bonusBaselineDone,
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
    processRewards: processRewards, backfillWages: backfillWages, paidForPrefix: paidForPrefix,
    DURATIONS: DURATIONS, isEssential: isEssential, catalogGet: catalogGet, dayUsage: dayUsage, priceFor: priceFor,
    buy: buy, startPurchase: startPurchase, completePurchase: completePurchase, cancelPurchase: cancelPurchase,
    addActivity: addActivity, setCatalogPrice: setCatalogPrice, setCatalogLimit: setCatalogLimit, resetCatalog: resetCatalog,
    findGoal: findGoal, goalSaved: goalSaved, goalView: goalView,
    addGoal: addGoal, editGoal: editGoal, deleteGoal: deleteGoal,
    contribute: contribute, withdrawFromGoal: withdrawFromGoal,
    txWallet: txWallet, txSavings: txSavings
  };
  if (typeof module !== "undefined" && module.exports) module.exports = ECO;
  root.ECO = ECO;
})(typeof window !== "undefined" ? window : globalThis);
