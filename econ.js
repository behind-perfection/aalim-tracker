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
  /* Private, optional digital-wellbeing space. Pure records: it can never
     touch coins, create fines, deduct, expire or disclose anything. It is
     deliberately excluded from analytics() and reportJSON(). */
  function defaultWellbeing() {
    return { enabled: false, screenGoals: [], habitLog: [], focusLog: [], milestones: [] };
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
      wellbeing: defaultWellbeing(),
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

  /* ------------------------------------- Stage 6: absolute investment
     Estimated family expenditure over the years — NOT debt, NOT a repayment
     obligation, NOT a measure of anyone's worth. Figures live apart from the
     coin wallet; nothing here can spend, owe or deduct a single coin.

     Three numbers, always computed and shown SEPARATELY:
       1. nominal      — the sum exactly as recorded
       2. inflation    — each entry × (1+r)^(targetYear − entryYear), with the
                         USER-PROVIDED rate r only. r === null means "unknown":
                         the scenario reports null and the UI says so. We never
                         fetch, guess or invent historical inflation.
       3. growth       — each entry × (1+g)^(targetYear − entryYear) with the
                         hypothetical additional rate g (default 4%). This is
                         a what-if scenario, not interest owed.
     r and g are NEVER combined or compounded together. Entries without a
     valid year count toward the nominal total only, and are reported as
     excluded so nothing is silently dropped. Everything is derived from the
     entry list on every call — editing or deleting recalculates by
     construction; there is no stored total that could go stale. */
  var AI_CATEGORIES = [
    { id: "education",        name: "Education" },
    { id: "food",             name: "Food" },
    { id: "healthcare",       name: "Healthcare" },
    { id: "clothing",         name: "Clothing" },
    { id: "technology",       name: "Technology" },
    { id: "transport",        name: "Transport" },
    { id: "extracurriculars", name: "Extracurriculars" },
    { id: "other",            name: "Other necessities" }
  ];
  function aiCat(cid) {
    var hit = null;
    AI_CATEGORIES.forEach(function (c) { if (c.id === cid) hit = c; });
    return hit;
  }
  function aiFind(e, eid) {
    var hit = null;
    (e.absoluteInvestment.entries || []).forEach(function (en) { if (en && en.id === eid) hit = en; });
    return hit;
  }
  function aiYearOf(en) {
    var y = int(en && en.period);
    return y >= 1900 && y <= 2200 ? y : null;
  }
  function aiSanitizeEntry(spec) {
    spec = spec || {};
    var cat = String(spec.category || "other");
    if (!aiCat(cat)) return { ok: false, why: "bad-category" };
    var amount = pos(spec.amount);
    if (!(amount > 0)) return { ok: false, why: "bad-amount" };
    var year = int(spec.year !== undefined ? spec.year : spec.period);
    if (year < 1900 || year > 2200) return { ok: false, why: "bad-year" };
    var status = String(spec.status || "estimated") === "documented" ? "documented" : "estimated";
    return {
      ok: true, entry: {
        category: cat, amount: amount, period: String(year), status: status,
        desc: String(spec.desc || "").trim().slice(0, 200),
        notes: String(spec.notes || "").trim().slice(0, 500),
        recurring: !!spec.recurring
      }
    };
  }
  function aiAddEntry(e, spec) {
    var v = aiSanitizeEntry(spec);
    if (!v.ok) return v;
    var en = Object.assign({ id: (spec && spec.id) || id("ai"), createdAt: Date.now() }, v.entry);
    e.absoluteInvestment.entries.push(en);
    return { ok: true, entry: en };
  }
  function aiEditEntry(e, eid, patch) {
    var en = aiFind(e, eid);
    if (!en) return { ok: false, why: "not-found" };
    patch = patch || {};
    var merged = {
      category: patch.category !== undefined ? patch.category : en.category,
      amount: patch.amount !== undefined ? patch.amount : en.amount,
      year: patch.year !== undefined ? patch.year : (patch.period !== undefined ? patch.period : en.period),
      status: patch.status !== undefined ? patch.status : en.status,
      desc: patch.desc !== undefined ? patch.desc : en.desc,
      notes: patch.notes !== undefined ? patch.notes : en.notes,
      recurring: patch.recurring !== undefined ? patch.recurring : en.recurring
    };
    var v = aiSanitizeEntry(merged);
    if (!v.ok) return v;
    Object.assign(en, v.entry);                  /* totals are derived — recalculation is automatic */
    return { ok: true, entry: en };
  }
  function aiDeleteEntry(e, eid) {
    var before = e.absoluteInvestment.entries.length;
    e.absoluteInvestment.entries = e.absoluteInvestment.entries.filter(function (en) { return !(en && en.id === eid); });
    return e.absoluteInvestment.entries.length < before ? { ok: true } : { ok: false, why: "not-found" };
  }
  /* rates are fractions (0.06 = 6%); null means "user has not provided one" */
  function aiSetInflation(e, rate) {
    if (rate === null || rate === undefined || rate === "") { e.absoluteInvestment.annualInflationRate = null; return { ok: true, rate: null }; }
    var r = Number(rate);
    if (!Number.isFinite(r) || r < 0) return { ok: false, why: "bad-rate" };
    e.absoluteInvestment.annualInflationRate = r;
    return { ok: true, rate: r };
  }
  function aiSetGrowth(e, rate) {
    if (rate === null || rate === undefined || rate === "") rate = 0.04;
    var g = Number(rate);
    if (!Number.isFinite(g) || g < 0) return { ok: false, why: "bad-rate" };
    e.absoluteInvestment.additionalGrowthRate = g;
    return { ok: true, rate: g };
  }
  function aiCompute(e, opts) {
    opts = opts || {};
    var ai = e.absoluteInvestment;
    var targetYear = int(opts.targetYear) || int(todayStr().slice(0, 4));
    var r = ai.annualInflationRate;              /* fraction or null */
    var g = ai.additionalGrowthRate;             /* fraction */
    var T = { nominal: 0, inflation: r === null ? null : 0, growth: 0, documented: 0, estimated: 0 };
    var years = {}, cats = {}, excludedNoYear = 0;
    AI_CATEGORIES.forEach(function (c) { cats[c.id] = { category: c.id, name: c.name, nominal: 0, inflation: r === null ? null : 0, growth: 0, documented: 0, estimated: 0, count: 0 }; });
    (ai.entries || []).forEach(function (en) {
      if (!en) return;
      var amt = pos(en.amount);
      var cat = cats[en.category] || cats.other;
      T.nominal += amt; cat.nominal += amt; cat.count++;
      if (en.status === "documented") { T.documented += amt; cat.documented += amt; }
      else { T.estimated += amt; cat.estimated += amt; }
      var y = aiYearOf(en), yr = null;
      if (y === null) { excludedNoYear++; }
      else {
        var n = targetYear - y;
        var gi = amt * Math.pow(1 + g, n);
        T.growth += gi; cat.growth += gi;
        if (r !== null) { var ii = amt * Math.pow(1 + r, n); T.inflation += ii; cat.inflation += ii; }
        yr = years[y] || (years[y] = { year: y, nominal: 0, inflation: r === null ? null : 0, growth: 0, documented: 0, estimated: 0, count: 0 });
        yr.nominal += amt; yr.growth += gi; yr.count++;
        if (r !== null) yr.inflation += ii;
        if (en.status === "documented") yr.documented += amt; else yr.estimated += amt;
      }
    });
    var byYear = Object.keys(years).map(function (k) { return years[k]; }).sort(function (a, b) { return a.year - b.year; });
    var byCategory = AI_CATEGORIES.map(function (c) { return cats[c.id]; }).filter(function (c) { return c.count > 0 || true; });
    var pct = function (x) { return x === null ? "not provided" : (x * 100).toFixed(2).replace(/\.?0+$/, "") + "% per year"; };
    var assumptions = [
      "Figures are estimated family expenditure in the units you recorded them — not debt, not a repayment obligation, not a measure of personal worth.",
      "Nominal total: every entry summed exactly as recorded.",
      "Inflation-adjusted: each entry × (1 + r) to the power of (target year − entry year), r = " + pct(r) + (r === null ? " — no rate has been provided, so this scenario shows no number. Historical inflation is never guessed or invented." : " (the rate you configured)."),
      "Hypothetical growth scenario: each entry × (1 + g) to the power of (target year − entry year), g = " + pct(g) + " — a separate what-if, never added to or compounded with inflation, and never interest owed.",
      "Target year for both scenarios: " + targetYear + ".",
      "Documented = backed by a record/receipt; Estimated = your best guess. Both are shown separately in every breakdown.",
      excludedNoYear ? excludedNoYear + " entr" + (excludedNoYear === 1 ? "y has" : "ies have") + " no valid year: counted in the nominal total only, excluded from the two scenarios (nothing is silently dropped)." : "Every entry has a valid year.",
      "All totals are recalculated from the entry list on every view — editing or deleting an entry updates everything immediately."
    ];
    return {
      targetYear: targetYear, inflationRate: r, growthRate: g,
      totals: T, byYear: byYear, byCategory: byCategory,
      excludedNoYear: excludedNoYear, assumptions: assumptions
    };
  }
  function aiSnapshot(e, label) {
    var c = aiCompute(e);
    var snap = { id: id("calc"), ts: Date.now(), label: String(label || "").slice(0, 120), targetYear: c.targetYear, totals: c.totals, inflationRate: c.inflationRate, growthRate: c.growthRate };
    e.absoluteInvestment.calculationHistory.push(snap);
    return { ok: true, snapshot: snap };
  }
  function aiDeleteSnapshot(e, sid) {
    var before = e.absoluteInvestment.calculationHistory.length;
    e.absoluteInvestment.calculationHistory = e.absoluteInvestment.calculationHistory.filter(function (h) { return !(h && h.id === sid); });
    return e.absoluteInvestment.calculationHistory.length < before ? { ok: true } : { ok: false, why: "not-found" };
  }

  /* ------------------------------------------- private wellbeing records
     Positive framing only. Every op is a plain record add/delete; nothing
     here pays, fines, deducts or expires, and nothing requires details —
     labels are whatever the user chooses to type, or nothing at all. */
  function wbAddScreenGoal(e, spec) {
    spec = spec || {};
    var name = String(spec.name || "").trim().slice(0, 80);
    var limit = pos(spec.limitMins);
    if (!(limit > 0)) return { ok: false, why: "bad-limit" };
    var g = { id: spec.id || id("sg"), name: name || "Screen boundary", limitMins: limit, createdAt: Date.now() };
    e.wellbeing.screenGoals.push(g);
    return { ok: true, item: g };
  }
  function wbLogHabit(e, spec) {
    spec = spec || {};
    var h = { id: spec.id || id("hb2"), date: String(spec.date || todayStr()), tag: String(spec.tag || "").trim().slice(0, 60), note: String(spec.note || "").trim().slice(0, 200), ts: Date.now() };
    e.wellbeing.habitLog.push(h);
    return { ok: true, item: h };
  }
  function wbLogFocus(e, spec) {
    spec = spec || {};
    var f = { id: spec.id || id("fc"), date: String(spec.date || todayStr()), mins: pos(spec.mins), note: String(spec.note || "").trim().slice(0, 200), ts: Date.now() };
    if (!(f.mins > 0)) return { ok: false, why: "bad-mins" };
    e.wellbeing.focusLog.push(f);
    return { ok: true, item: f };
  }
  function wbAddMilestone(e, spec) {
    spec = spec || {};
    var title = String(spec.title || "").trim().slice(0, 120);
    if (!title) return { ok: false, why: "empty-title" };
    var m = { id: spec.id || id("ms"), date: String(spec.date || todayStr()), title: title, ts: Date.now() };
    e.wellbeing.milestones.push(m);
    return { ok: true, item: m };
  }
  function wbDelete(e, list, itemId) {
    var arr = e.wellbeing[list];
    if (!Array.isArray(arr)) return { ok: false, why: "not-found" };
    var before = arr.length;
    e.wellbeing[list] = arr.filter(function (x) { return !(x && x.id === itemId); });
    return e.wellbeing[list].length < before ? { ok: true } : { ok: false, why: "not-found" };
  }
  function wbSummary(e) {
    var wb = e.wellbeing;
    var days = {};
    wb.habitLog.concat(wb.focusLog).forEach(function (x) { if (x && x.date) days[x.date] = 1; });
    return {
      daysCounted: Object.keys(days).length,          /* "days you counted", never "days missed" */
      habits: wb.habitLog.length,
      focusMinutes: wb.focusLog.reduce(function (n, f) { return n + pos(f.mins); }, 0),
      milestones: wb.milestones.length,
      screenGoals: wb.screenGoals.length
    };
  }

  /* ---------------------------------------------------------- analytics
     Every figure is derived from the ledger, purchase records and catalogue.
     Missing data is shown as zero or "no data" — never invented. Period
     series are zero-filled (a day with no activity truthfully earned 0).
     Wellbeing data is NEVER included here or in reportJSON(). */
  function dateKey(t) {
    var d = String(t.date || "");
    if (/^\d{4}-\d{2}-\d{2}$/.test(d)) return d;
    return t.ts ? new Date(t.ts).toISOString().slice(0, 10) : "";
  }
  function isoWeek(dstr) {                            /* Monday-based week key */
    var d = new Date(dstr + "T00:00:00Z");
    var day = (d.getUTCDay() + 6) % 7;
    d.setUTCDate(d.getUTCDate() - day);
    return d.toISOString().slice(0, 10);
  }
  function analytics(e, opts) {
    opts = opts || {};
    var today = /^\d{4}-\d{2}-\d{2}$/.test(String(opts.today || "")) ? String(opts.today) : todayStr();
    var txs = e.transactions || [];
    var dayMap = {}, weekMap = {}, monthMap = {};
    var add = function (map, key, t) {
      var b = map[key] || (map[key] = { key: key, earned: 0, spent: 0, saved: 0 });
      var a = int(t.amount);
      if (t.type === "earn") b.earned += pos(a);
      else if (t.type === "refund") b.spent -= pos(a);          /* refunds net spending */
      else if (t.type === "spend") b.spent += pos(a);
      else if (t.type === "adjust") { if (a >= 0) b.earned += a; else b.spent += -a; }
      else if (t.type === "save") b.saved += pos(a);
      else if (t.type === "withdraw") b.saved -= pos(a);
    };
    txs.forEach(function (t) {
      var d = dateKey(t);
      if (!d) return;
      add(dayMap, d, t); add(weekMap, isoWeek(d), t); add(monthMap, d.slice(0, 7), t);
    });
    var lastDays = function (n) {
      var out = [], base = new Date(today + "T00:00:00");
      for (var i = n - 1; i >= 0; i--) {
        var d = new Date(base); d.setDate(d.getDate() - i);
        var k = d.toISOString().slice(0, 10);
        out.push(dayMap[k] || { key: k, earned: 0, spent: 0, saved: 0 });
      }
      return out;
    };
    var byDay = lastDays(14);
    var byWeek = Object.keys(weekMap).map(function (k) { return weekMap[k]; }).sort(function (a, b) { return a.key < b.key ? -1 : 1; }).slice(-8);
    var byMonth = Object.keys(monthMap).map(function (k) { return monthMap[k]; }).sort(function (a, b) { return a.key < b.key ? -1 : 1; }).slice(-6);

    /* spending by activity & category — from purchase records (cancelled = refunded, excluded from net) */
    var byActivity = {}, byCat = {};
    (e.purchasedTime || []).forEach(function (p) {
      var act = byActivity[p.activityId] || (byActivity[p.activityId] = { activityId: p.activityId, name: p.name || p.activityId, count: 0, mins: 0, gross: 0, refunded: 0, net: 0 });
      var cat = catalogGet(e, p.activityId), ck = cat ? cat.cat : "other";
      var c2 = byCat[ck] || (byCat[ck] = { cat: ck, count: 0, gross: 0, refunded: 0, net: 0 });
      act.count++; c2.count++; act.mins += pos(p.mins); act.gross += pos(p.cost); c2.gross += pos(p.cost);
      if (p.status === "cancelled") { act.refunded += pos(p.cost); c2.refunded += pos(p.cost); }
      else { act.net += pos(p.cost); c2.net += pos(p.cost); }
    });

    /* purchased vs used time */
    var time = { pendingMins: 0, activeMins: 0, doneMins: 0, cancelledMins: 0, remainingMins: 0, purchases: (e.purchasedTime || []).length };
    (e.purchasedTime || []).forEach(function (p) {
      var m = pos(p.mins);
      if (p.status === "pending") time.pendingMins += m;
      else if (p.status === "active") time.activeMins += m;
      else if (p.status === "done") time.doneMins += m;
      else if (p.status === "cancelled") time.cancelledMins += m;
    });
    time.remainingMins = time.pendingMins + time.activeMins;

    /* savings trend: running balance at the end of each of the last 8 weeks */
    var sav = txs.filter(function (t) { return t.type === "save" || t.type === "withdraw"; })
      .map(function (t) { return { d: dateKey(t), v: txSavings(t) }; })
      .filter(function (x) { return x.d; })
      .sort(function (a, b) { return a.d < b.d ? -1 : 1; });
    var run = 0, weekEnd = {}, order = [];
    sav.forEach(function (x) { run += x.v; var k = isoWeek(x.d); if (!(k in weekEnd)) order.push(k); weekEnd[k] = run; });
    var savingsTrend = order.slice(-8).map(function (k) { return { week: k, balance: weekEnd[k] }; });

    var popular = Object.keys(byActivity).map(function (k) { return byActivity[k]; })
      .sort(function (a, b) { return b.mins - a.mins || b.count - a.count; });

    var d30 = lastDays(30);
    return {
      today: today,
      earnByDay: byDay, earnByWeek: byWeek, earnByMonth: byMonth,
      spendByActivity: Object.keys(byActivity).map(function (k) { return byActivity[k]; }),
      spendByCategory: Object.keys(byCat).map(function (k) { return byCat[k]; }),
      savingsTrend: savingsTrend, time: time, popularActivities: popular,
      earnVsSpend: {
        totalEarned: e.wallet.totalEarned, totalSpent: e.wallet.totalSpent,
        net: e.wallet.totalEarned - e.wallet.totalSpent,
        last30: { earned: d30.reduce(function (n, x) { return n + x.earned; }, 0), spent: d30.reduce(function (n, x) { return n + x.spent; }, 0) }
      }
    };
  }
  /* Exportable report — the user's own data, as JSON. Private wellbeing
     records are NEVER part of it. */
  function reportJSON(e, opts) {
    var an = analytics(e, opts);
    return JSON.stringify({
      app: "aalim-economy-report", version: VERSION, generatedAt: new Date().toISOString(),
      note: "Estimated figures from a fictional personal economy. Private wellbeing records are never included in this report.",
      wallet: e.wallet, savings: { balance: e.savings.balance, goals: e.savings.goals.map(function (g) { return goalView(e, g); }) },
      settings: e.settings, activityCatalog: e.activityCatalog,
      analytics: an,
      transactions: e.transactions
    }, null, 2);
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

    var wb = x.wellbeing || {};
    var wbList = function (v, f) {
      var out = [], seen = {};
      A(v).forEach(function (it) {
        var r = f(it);
        if (r && r.id && !seen[r.id]) { seen[r.id] = 1; out.push(r); }
      });
      return out;
    };
    e.wellbeing = {
      enabled: !!wb.enabled,
      screenGoals: wbList(wb.screenGoals, function (g) {
        return g && typeof g === "object" ? { id: String(g.id || id("sg")), name: String(g.name || "").slice(0, 80), limitMins: pos(g.limitMins), createdAt: Number(g.createdAt) || 0 } : null;
      }),
      habitLog: wbList(wb.habitLog, function (h) {
        return h && typeof h === "object" ? { id: String(h.id || id("hb2")), date: String(h.date || ""), tag: String(h.tag || "").slice(0, 60), note: String(h.note || "").slice(0, 200), ts: Number(h.ts) || 0 } : null;
      }),
      focusLog: wbList(wb.focusLog, function (f2) {
        return f2 && typeof f2 === "object" ? { id: String(f2.id || id("fc")), date: String(f2.date || ""), mins: pos(f2.mins), note: String(f2.note || "").slice(0, 200), ts: Number(f2.ts) || 0 } : null;
      }),
      milestones: wbList(wb.milestones, function (m) {
        return m && typeof m === "object" ? { id: String(m.id || id("ms")), date: String(m.date || ""), title: String(m.title || "").slice(0, 120), ts: Number(m.ts) || 0 } : null;
      })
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
        /* hostile negative amounts are kept at their magnitude — an expense
           record is never discarded and never becomes a credit */
        amount: pos(Math.abs(int(en.amount))), period: String(en.period || ""), recurring: !!en.recurring,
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
      /* local (a) wins, mirroring the app-wide mergeState convention: a stale
         import or remote snapshot never overwrites local configuration */
      settings: Object.assign({}, b.settings, a.settings),
      wellbeing: {
        enabled: !!(a.wellbeing.enabled || b.wellbeing.enabled),   /* enabling wins; a merge never silently switches it off */
        screenGoals: byId(a.wellbeing.screenGoals.concat(b.wellbeing.screenGoals), "id"),
        habitLog: byId(a.wellbeing.habitLog.concat(b.wellbeing.habitLog), "id"),
        focusLog: byId(a.wellbeing.focusLog.concat(b.wellbeing.focusLog), "id"),
        milestones: byId(a.wellbeing.milestones.concat(b.wellbeing.milestones), "id")
      },
      absoluteInvestment: {
        entries: byId(a.absoluteInvestment.entries.concat(b.absoluteInvestment.entries), "id"),
        annualInflationRate: a.absoluteInvestment.annualInflationRate !== null ? a.absoluteInvestment.annualInflationRate : b.absoluteInvestment.annualInflationRate,
        additionalGrowthRate: a.absoluteInvestment.additionalGrowthRate,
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
    AI_CATEGORIES: AI_CATEGORIES, aiCat: aiCat, aiFind: aiFind, aiYearOf: aiYearOf,
    aiAddEntry: aiAddEntry, aiEditEntry: aiEditEntry, aiDeleteEntry: aiDeleteEntry,
    defaultWellbeing: defaultWellbeing, wbAddScreenGoal: wbAddScreenGoal, wbLogHabit: wbLogHabit,
    wbLogFocus: wbLogFocus, wbAddMilestone: wbAddMilestone, wbDelete: wbDelete, wbSummary: wbSummary,
    analytics: analytics, reportJSON: reportJSON,
    aiSetInflation: aiSetInflation, aiSetGrowth: aiSetGrowth, aiCompute: aiCompute,
    aiSnapshot: aiSnapshot, aiDeleteSnapshot: aiDeleteSnapshot,
    txWallet: txWallet, txSavings: txSavings
  };
  if (typeof module !== "undefined" && module.exports) module.exports = ECO;
  root.ECO = ECO;
})(typeof window !== "undefined" ? window : globalThis);
