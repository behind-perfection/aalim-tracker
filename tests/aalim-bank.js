/* Aalim Bank tests — loan & repayment system.
   Unit (econ.js direct) + integration (the real index.html in jsdom).
   Usage: NODE_PATH=<jsdom dir> node tests/aalim-bank.js

   What this suite guards:
     1  schema, defaults and backward-compatible migration of pre-Bank ledgers
     2  ledger integration: one balance, derived outstanding, no wage inflation
     3  intentional loans: per-loan cap, overall cap, configurable, confirmed
     4  nothing is ever created silently
     5  shortfall loans cover the gap and nothing more
     6  accidental overuse: manual entry, costed at the activity's own price,
        rounded UP to whole coins, fully recorded
     7  THE HARD RULE — a loan can never buy time or raise a daily limit
     8  essentials are never borrowable
     9  repayment: partial, full, no over-payment, no negative balance, no
        duplicate repayment, never taken automatically from earnings
    10  loan creation is idempotent
    11  academic challenges: presets, duplicates, evidence, one reward ever
    12  challenge lifecycle guards — time spent never auto-approves
    13  merge, offline, hostile input, dashboard contract
    14  the real UI inside the existing Bank tab, end to end
*/
const path = require("path");
const fs = require("fs");
const vm = require("vm");
const { JSDOM, VirtualConsole } = require("jsdom");

const ROOT = path.resolve(__dirname, "..");
const ECO = require(path.resolve(ROOT, "econ.js"));

const results = [];
const ok = (name, cond, extra) => results.push((cond ? "PASS" : "FAIL") + " | " + name + (extra ? " | " + extra : ""));

const mk = coins => { const e = ECO.normalize({}); if (coins) ECO.earn(e, coins, { ref: "seed", source: "test" }); return e; };
const ledgerSum = e => e.transactions.reduce((s, t) => s + ECO.txWallet(t), 0);

/* Unit sections are wrapped so that a catastrophic engine break reports a FAIL
   and still prints the summary, instead of crashing the runner into silence. */
try {
/* ------------------------------------------- 1. schema & migration */
{
  ok("1.1 the engine version is unchanged (no schema break)", ECO.VERSION === 1);
  const d = ECO.defaults();
  ok("1.2 defaults carry an empty Aalim Bank", !!d.bank && Array.isArray(d.bank.loans) && d.bank.loans.length === 0 && d.bank.challenges.length === 0);
  ok("1.3 the borrowing defaults are 20 coins per intentional loan and 100 outstanding",
    d.bank.settings.maxIntentionalPerLoan === 20 && d.bank.settings.maxOutstanding === 100);
  ok("1.4 zero interest is structural: no rate, fee, due-date or penalty field exists",
    !/(^|[^a-z])(rate|fee|fees|due|interest|penalty|apr|late)([^a-z]|$)/i.test(Object.keys(d.bank.settings).join(" ")),
    Object.keys(d.bank.settings).join(","));
  ok("1.5 borrowing is enabled for all three purposes by default",
    d.bank.settings.allowShortfall === true && d.bank.settings.allowIntentional === true && d.bank.settings.allowOveruse === true);

  const old = {
    version: 1,
    wallet: { balance: 55, totalEarned: 55, totalSpent: 0 },
    transactions: [{ type: "earn", amount: 55, ref: "study:2026-01-01", source: "study" }],
    activityCatalog: ECO.defaults().activityCatalog,
    savings: { balance: 0, goals: [] }, purchasedTime: [], rewardClaims: []
  };
  const n = ECO.normalize(JSON.parse(JSON.stringify(old)));
  ok("1.6 a ledger saved before Aalim Bank loads unchanged and gains an empty bank",
    n.wallet.balance === 55 && n.bank.loans.length === 0 && n.bank.challenges.length === 0 && n.bank.settings.maxOutstanding === 100);
  ok("1.7 the migration touches no existing record",
    n.transactions.length === 1 && n.transactions[0].amount === 55 && n.transactions[0].type === "earn" && n.activityCatalog.length === old.activityCatalog.length);
  ok("1.8 an existing wallet can still earn, spend and save after the migration", (() => {
    ECO.earn(n, 10, { ref: "study:2026-01-02", source: "study" });
    ECO.spend(n, 5, { ref: "buy:t1" });
    ECO.toSavings(n, 10, { ref: "sav:t1" });
    return n.wallet.balance === 50 && n.savings.balance === 10 && n.wallet.totalEarned === 65;
  })());
}

/* ------------------------------------------- 2. ledger integration */
{
  const e = mk(0);
  const r = ECO.takeLoan(e, { type: "intentional", amount: 15, purpose: "extra spending money", confirmed: true });
  ok("2.1 a loan credits the ONE existing wallet balance", r.ok && e.wallet.balance === 15, JSON.stringify(r));
  ok("2.2 the loan is a real ledger row of type 'loan'", e.transactions.some(t => t.type === "loan" && t.amount === 15));
  ok("2.3 ids follow the house convention (txl-<loanId> / bankloan:<loanId>)",
    e.transactions[0].id === "txl-" + r.loan.id && e.transactions[0].ref === "bankloan:" + r.loan.id);
  ok("2.4 the derived balance always equals the ledger sum", e.wallet.balance === ledgerSum(e));
  ok("2.5 borrowing does NOT inflate the wage statistics", e.wallet.totalEarned === 0 && e.wallet.totalSpent === 0);
  ok("2.6 there is no second coin balance anywhere in the bank block",
    Object.keys(e.bank).join(",") === "settings,loans,challenges" && !("balance" in e.bank) &&
    !("balance" in e.bank.settings) && e.bank.loans.every(l => !("balance" in l)));

  const rp = ECO.repayLoan(e, r.loan.id, 5, { confirmed: true });
  ok("2.7 a partial repayment debits the wallet and reports what is left", rp.ok && e.wallet.balance === 10 && rp.outstanding === 10);
  ok("2.8 repaying does NOT count as spending", e.wallet.totalSpent === 0);
  ok("2.9 the repayment is its own ledger row (txrp-<loanId>-<rid>)",
    e.transactions.some(t => t.type === "repay" && t.amount === 5 && /^txrp-/.test(t.id) && /^bankrepay:/.test(t.ref)));
  ok("2.10 outstanding is DERIVED from the ledger, never stored",
    ECO.outstandingFor(e, r.loan.id) === 10 && e.bank.loans[0].repaid === undefined && e.bank.loans[0].outstanding === undefined);
  ok("2.11 the balance still equals the ledger sum after repaying", e.wallet.balance === ledgerSum(e));

  const rt = ECO.normalize(JSON.parse(JSON.stringify(e)));
  ok("2.12 loan and repayment rows survive a full save/reload round-trip",
    rt.transactions.filter(t => t.type === "loan" || t.type === "repay").length === 2);
  ok("2.13 the outstanding balance is identical after the reload", ECO.outstandingFor(rt, r.loan.id) === 10);
  ok("2.14 the reloaded ledger still sums to the reloaded balance", rt.wallet.balance === ledgerSum(rt));
}

/* ------------------------------------------- 3. caps */
{
  const e = mk(0);
  ok("3.1 exactly the 20-coin per-loan cap is allowed", ECO.takeLoan(e, { type: "intentional", amount: 20, confirmed: true }).ok);
  const over = ECO.takeLoan(e, { type: "intentional", amount: 21, confirmed: true });
  ok("3.2 one coin above the per-loan cap is refused", !over.ok && over.why === "over-per-loan-cap");

  const e2 = mk(0);
  for (let i = 0; i < 5; i++) ECO.takeLoan(e2, { type: "intentional", amount: 20, confirmed: true });
  const s2 = ECO.bankStats(e2);
  ok("3.3 five 20-coin loans exactly fill the 100-coin overall cap",
    s2.totalOutstanding === 100 && s2.availableCredit === 0 && s2.activeLoans === 5);
  const blocked = ECO.takeLoan(e2, { type: "intentional", amount: 1, confirmed: true });
  ok("3.4 borrowing past the overall cap is refused", !blocked.ok && blocked.why === "over-total-cap");
  ok("3.5 the refused loan left no trace at all",
    e2.bank.loans.length === 5 && e2.wallet.balance === 100 && e2.transactions.filter(t => t.type === "loan").length === 5);

  ECO.bankAdjustSettings(e2, { maxOutstanding: 150 });
  ok("3.6 the overall cap is configurable and then allows more borrowing",
    ECO.takeLoan(e2, { type: "intentional", amount: 20, confirmed: true }).ok);
  ECO.bankAdjustSettings(e2, { maxIntentionalPerLoan: 5 });
  ok("3.7 the per-loan cap is configurable too",
    ECO.takeLoan(e2, { type: "intentional", amount: 6, confirmed: true }).why === "over-per-loan-cap" &&
    ECO.takeLoan(e2, { type: "intentional", amount: 5, confirmed: true }).ok);
  ECO.bankAdjustSettings(e2, { maxOutstanding: -50, maxIntentionalPerLoan: -3 });
  ok("3.8 hostile negative caps are clamped, never negative",
    ECO.bankSettings(e2).maxOutstanding === 0 && ECO.bankSettings(e2).maxIntentionalPerLoan === 0);
  ok("3.9 borrowing can never exceed available credit", (() => {
    const e3 = mk(0);
    ECO.bankAdjustSettings(e3, { maxOutstanding: 10 });
    return ECO.takeLoan(e3, { type: "intentional", amount: 10, confirmed: true }).ok &&
           ECO.takeLoan(e3, { type: "intentional", amount: 1, confirmed: true }).why === "over-total-cap" &&
           ECO.bankStats(e3).availableCredit === 0;
  })());
}

/* ------------------------------------------- 4. nothing is silent */
{
  const e = mk(0);
  const noConfirm = ECO.takeLoan(e, { type: "intentional", amount: 10 });
  ok("4.1 a loan without confirmation is refused", !noConfirm.ok && noConfirm.why === "not-confirmed");
  ok("4.2 the refusal wrote nothing: no loan, no ledger row, no balance change",
    e.bank.loans.length === 0 && e.transactions.length === 0 && e.wallet.balance === 0);
  ok("4.3 confirmed:false is refused just the same",
    ECO.takeLoan(e, { type: "intentional", amount: 10, confirmed: false }).why === "not-confirmed");
  ok("4.4 an unknown loan type is refused", ECO.takeLoan(e, { type: "magic", amount: 10, confirmed: true }).why === "unknown-loan-type");
  ok("4.5 each loan type can be switched off independently", (() => {
    const x = mk(0);
    ECO.bankAdjustSettings(x, { allowIntentional: false, allowOveruse: false, allowShortfall: false });
    return ECO.takeLoan(x, { type: "intentional", amount: 5, confirmed: true }).why === "loans-disabled" &&
           ECO.takeLoan(x, { type: "overuse", activityId: "gaming", actualMins: 900, confirmed: true }).why === "loans-disabled" &&
           ECO.takeLoan(x, { type: "shortfall", price: 50, confirmed: true }).why === "loans-disabled" &&
           x.bank.loans.length === 0;
  })());
}

/* ------------------------------------------- 5. shortfall loans */
{
  const e = mk(20);
  ok("5.1 the shortfall for a 30-coin item with 20 in the wallet is exactly 10", ECO.shortfallFor(e, 30) === 10);
  const r = ECO.takeLoan(e, { type: "shortfall", price: 30, purpose: "Reading 60 min", confirmed: true });
  ok("5.2 the shortfall loan pays the gap only and completes the affordability",
    r.ok && r.loan.amount === 10 && e.wallet.balance === 30 && ECO.canAfford(e, 30));
  ok("5.3 asking for more than the gap is refused",
    ECO.takeLoan(e, { type: "shortfall", price: 40, amount: 35, confirmed: true }).why === "over-shortfall");
  ok("5.4 no shortfall exists when the wallet already covers the price",
    ECO.takeLoan(mk(50), { type: "shortfall", price: 30, confirmed: true }).why === "no-shortfall");
  ok("5.5 a shortfall loan records its type distinctly from the other two", r.loan.type === "shortfall" && ECO.LOAN_LABEL.shortfall === "Insufficient balance");
  ok("5.6 a shortfall loan can be used for the purchase it was taken for", (() => {
    const b = ECO.buy(e, "reading", 60);
    return b.ok && e.wallet.balance === 30 - 4;
  })());
}

/* ------------------------------------------- 6. accidental overuse */
{
  const e = mk(0);
  const g = e.activityCatalog.find(a => a.id === "gaming");          /* 4🪙/15min, limit 120 */
  const r = ECO.takeLoan(e, { type: "overuse", activityId: "gaming", limitDaily: g.limitDaily, actualMins: 130, confirmed: true });
  ok("6.1 10 excess minutes of gaming cost ceil(4*10/15) = 3 coins",
    r.ok && r.loan.amount === 3 && r.loan.excessMins === 10, JSON.stringify(r));
  ok("6.2 the record keeps activity, original limit, actual usage and excess",
    r.loan.activityId === "gaming" && r.loan.activityName === g.name && r.loan.limitDaily === 120 &&
    r.loan.actualMins === 130 && r.loan.excessMins === 10);
  ok("6.3 the type is distinguishable from an intentional loan",
    r.loan.type === "overuse" && ECO.LOAN_LABEL.overuse === "Accidental overuse");
  ok("6.4 rounding is always UP to whole coins, minimum 1", (() => {
    const rd = e.activityCatalog.find(a => a.id === "reading");        /* 1🪙/15min, limit 240 */
    const a = ECO.takeLoan(e, { type: "overuse", activityId: "reading", actualMins: 245, confirmed: true });
    const b = ECO.takeLoan(e, { type: "overuse", activityId: "chess", actualMins: 181, confirmed: true });
    return a.ok && a.loan.amount === 1 && b.ok && b.loan.amount === 1 && ECO.overuseCost(rd, 1) === 1;
  })());
  ok("6.5 the cost is always the activity's own configured price", (() => {
    const x = mk(0);
    ECO.setCatalogPrice(x, "gaming", 8);
    return ECO.takeLoan(x, { type: "overuse", activityId: "gaming", actualMins: 150, confirmed: true }).loan.amount === 16;
  })());
  ok("6.6 a hand-typed amount that disagrees with the real cost is refused",
    ECO.takeLoan(e, { type: "overuse", activityId: "gaming", actualMins: 140, amount: 99, confirmed: true }).why === "bad-price");
  ok("6.7 usage inside the daily limit is never charged and never borrowed", (() => {
    const x = mk(0);
    return ECO.takeLoan(x, { type: "overuse", activityId: "reading", actualMins: 240, confirmed: true }).why === "no-excess" &&
           x.bank.loans.length === 0 && x.wallet.balance === 0;
  })());
  ok("6.8 bad usage entries are refused", ECO.takeLoan(mk(0), { type: "overuse", activityId: "reading", actualMins: 0, confirmed: true }).why === "bad-usage");
  ok("6.9 an unknown activity is refused", ECO.takeLoan(mk(0), { type: "overuse", activityId: "nope", actualMins: 900, confirmed: true }).why === "unknown-activity");
  ok("6.10 an edited (lower) limit is honoured as the user recorded it", (() => {
    const x = mk(0);
    const rr = ECO.takeLoan(x, { type: "overuse", activityId: "gaming", limitDaily: 60, actualMins: 90, confirmed: true });
    return rr.ok && rr.loan.limitDaily === 60 && rr.loan.excessMins === 30 && rr.loan.amount === 8;
  })());
  ok("6.11 an overuse loan never assumes the overrun was accidental — it is only created on request",
    ECO.takeLoan(mk(0), { type: "overuse", activityId: "gaming", actualMins: 900 }).why === "not-confirmed");
}

/* ---------------------------- 7. THE HARD RULE: a loan can never buy time */
{
  const e = mk(0);
  const before = JSON.stringify({ pt: e.purchasedTime, cat: e.activityCatalog });
  ECO.takeLoan(e, { type: "overuse", activityId: "gaming", actualMins: 900, confirmed: true });
  ECO.takeLoan(e, { type: "intentional", amount: 20, confirmed: true });
  ECO.takeLoan(e, { type: "shortfall", price: 50, confirmed: true });
  ok("7.1 no loan of any type ever writes purchasedTime or the activity catalogue",
    before === JSON.stringify({ pt: e.purchasedTime, cat: e.activityCatalog }));
  ok("7.2 no loan ever changes an activity's daily limit",
    e.activityCatalog.every((a, i) => a.limitDaily === ECO.defaults().activityCatalog[i].limitDaily));

  ECO.earn(e, 5000, { ref: "seed2", source: "test" });
  const b1 = ECO.buy(e, "gaming", 120, { date: "2026-11-17" });
  const b2 = ECO.buy(e, "gaming", 120, { date: "2026-11-17" });
  ok("7.3 even a very rich wallet still cannot exceed the daily limit",
    b1.ok && !b2.ok && b2.why === "daily-limit", JSON.stringify(b2));
  ok("7.4 dayUsage still counts purchased minutes only, and stays at the limit",
    ECO.dayUsage(e, "gaming", "2026-11-17") === 120);
  ok("7.5 canExceedLimit refuses an intentional overrun", ECO.canExceedLimit(e, "gaming", 999).why === "daily-limit");
  ok("7.6 canExceedLimit allows time inside the limit", ECO.canExceedLimit(e, "gaming", 120).ok === true);
  ok("7.7 durations remain restricted to 15/30/60/120", ECO.buy(e, "gaming", 45, { date: "2026-11-17" }).why === "bad-duration");
  ok("7.8 a loan is never offered as a bypass: taking a loan does not unlock the blocked purchase", (() => {
    const x = mk(0);
    ECO.takeLoan(x, { type: "intentional", amount: 20, confirmed: true });
    ECO.earn(x, 5000, { ref: "s", source: "test" });
    ECO.buy(x, "gaming", 120, { date: "2026-11-17" });
    return ECO.buy(x, "gaming", 15, { date: "2026-11-17" }).why === "daily-limit";
  })());
  ok("7.9 the marketplace prices and wage settings are untouched by the bank", (() => {
    const d = ECO.defaults();
    return d.settings.wagePerHour === 20 && d.settings.dailyCap === 100 && d.settings.extraWagePerHour === 10 &&
      d.activityCatalog.map(a => a.price15).join(",") === ECO.defaults().activityCatalog.map(a => a.price15).join(",");
  })());
}

/* ------------------------------------------- 8. essentials */
{
  const e = mk(0);
  ok("8.1 an essential can never even enter the catalogue",
    ECO.addActivity(e, { name: "Sleep", price15: 1, limitDaily: 600 }).why === "essential-never-purchasable" &&
    !e.activityCatalog.some(a => /sleep/i.test(a.name)));
  ["food for lunch", "medicine", "water", "prayer time", "a proper meal", "sleep", "rest break"].forEach(p => {
    ok(`8.2 the essential purpose "${p}" is refused`,
      ECO.takeLoan(e, { type: "intentional", amount: 5, purpose: p, confirmed: true }).why === "essential-never-purchasable");
  });
  ok("8.3 no essential refusal created anything", e.bank.loans.length === 0 && e.wallet.balance === 0 && e.transactions.length === 0);
  ok("8.4 an overuse loan cannot be recorded against an essential", (() => {
    const x = ECO.normalize({});
    x.activityCatalog.push({ id: "nap", name: "Nap", cat: "rest", price15: 1, limitDaily: 60 });
    return ECO.takeLoan(x, { type: "overuse", activityId: "nap", actualMins: 999, confirmed: true }).why === "essential-never-purchasable";
  })());
}

/* ------------------------------------------- 9. repayment */
{
  const e = mk(0);
  const lid = ECO.takeLoan(e, { type: "intentional", amount: 20, confirmed: true }).loan.id;
  ok("9.1 repaying more than is outstanding is refused", ECO.repayLoan(e, lid, 21, { confirmed: true }).why === "over-repayment");
  ECO.spend(e, 20, { ref: "buy:x" });
  ok("9.2 repaying more than the wallet holds is refused and deducts nothing",
    ECO.repayLoan(e, lid, 5, { confirmed: true }).why === "insufficient" && e.wallet.balance === 0);
  ECO.earn(e, 8, { ref: "w", source: "study" });
  ok("9.3 a partial repayment leaves the correct outstanding balance",
    ECO.repayLoan(e, lid, 5, { confirmed: true }).outstanding === 15 && e.wallet.balance === 3);
  ok("9.4 the balance never goes negative and still equals the ledger", e.wallet.balance >= 0 && e.wallet.balance === ledgerSum(e));

  const d1 = ECO.repayLoan(e, lid, 3, { confirmed: true, repaymentId: "r1" });
  const d2 = ECO.repayLoan(e, lid, 3, { confirmed: true, repaymentId: "r1" });
  ok("9.5 a repeated repayment is a duplicate, never a second charge",
    d1.ok && !d2.ok && d2.why === "duplicate-repayment" && d2.duplicate === true &&
    ECO.outstandingFor(e, lid) === 12 && e.wallet.balance === 0);
  ok("9.6 the duplicate wrote no extra ledger row", e.transactions.filter(t => t.type === "repay").length === 2);

  ECO.earn(e, 12, { ref: "w2", source: "study" });
  const full = ECO.repayLoan(e, lid, 0, { full: true, confirmed: true });
  ok("9.7 a full repayment clears the loan exactly", full.ok && full.cleared === true && full.outstanding === 0 && ECO.outstandingFor(e, lid) === 0);
  ok("9.8 a cleared loan can never be repaid again", ECO.repayLoan(e, lid, 1, { confirmed: true }).why === "already-cleared");
  ok("9.9 zero and negative repayments are refused", (() => {
    const x = mk(0); const l = ECO.takeLoan(x, { type: "intentional", amount: 10, confirmed: true }).loan.id;
    return ECO.repayLoan(x, l, 0, { confirmed: true }).why === "bad-amount" &&
           ECO.repayLoan(x, l, -5, { confirmed: true }).why === "bad-amount" &&
           ECO.outstandingFor(x, l) === 10;
  })());
  ok("9.10 a repayment without confirmation is refused", (() => {
    const x = mk(50); const l = ECO.takeLoan(x, { type: "intentional", amount: 10, confirmed: true }).loan.id;
    return ECO.repayLoan(x, l, 5, {}).why === "not-confirmed" && ECO.outstandingFor(x, l) === 10;
  })());
  ok("9.11 an unknown loan is refused", ECO.repayLoan(e, "nope", 1, { confirmed: true }).why === "unknown-loan");
  ok("9.12 repayments are never taken automatically from earnings — a wage pays in full", (() => {
    const x = mk(0);
    ECO.takeLoan(x, { type: "intentional", amount: 20, confirmed: true });
    const before = x.wallet.balance;
    const repayRowsBefore = x.transactions.filter(t => t.type === "repay").length;
    ECO.processRewards(x, { today: "2026-11-18", study: [{ date: "2026-11-18", mins: 60 }], homework: [], progress: {}, hobbyLog: [], extraLog: [] });
    return ECO.outstandingFor(x, x.bank.loans[0].id) === 20 && ECO.bankStats(x).totalRepaid === 0 &&
      x.wallet.balance === before + 20 && x.transactions.filter(t => t.type === "repay").length === repayRowsBefore;
  })());
  ok("9.13 the outstanding balance is reported after every repayment", (() => {
    const x = mk(30);
    const l = ECO.takeLoan(x, { type: "intentional", amount: 20, confirmed: true }).loan.id;
    const seq = [4, 6, 10].map(a => ECO.repayLoan(x, l, a, { confirmed: true }).outstanding);
    return seq.join(",") === "16,10,0";
  })());
  ok("9.14 multiple partial repayments are each their own ledger row", (() => {
    const x = mk(30);
    const l = ECO.takeLoan(x, { type: "intentional", amount: 20, confirmed: true }).loan.id;
    [4, 6, 10].forEach(a => ECO.repayLoan(x, l, a, { confirmed: true }));
    return x.transactions.filter(t => t.type === "repay").length === 3 && ECO.repaidFor(x, l) === 20;
  })());
}

/* ------------------------------------------- 10. idempotency */
{
  const e = mk(0);
  const a = ECO.takeLoan(e, { type: "intentional", amount: 10, confirmed: true, loanId: "loan-fixed" });
  const b = ECO.takeLoan(e, { type: "intentional", amount: 10, confirmed: true, loanId: "loan-fixed" });
  ok("10.1 repeating the same loan request never creates a second loan",
    a.ok && b.ok && b.duplicate === true && e.bank.loans.length === 1);
  ok("10.2 and never a second wallet movement",
    e.wallet.balance === 10 && e.transactions.filter(t => t.type === "loan").length === 1);
  ok("10.3 a merged ledger cannot double-count one loan", (() => {
    const A = mk(0), B = mk(0);
    ECO.takeLoan(A, { type: "intentional", amount: 10, confirmed: true, loanId: "shared" });
    ECO.takeLoan(B, { type: "intentional", amount: 10, confirmed: true, loanId: "shared" });
    const M = ECO.merge(A, B);
    return M.bank.loans.length === 1 && M.transactions.filter(t => t.type === "loan").length === 1 && M.wallet.balance === ledgerSum(M);
  })());
}

/* ------------------------------------------- 11. challenges */
{
  const e = mk(0);
  const presets = ECO.challengePresets();
  ok("11.1 nine example academic challenges are offered", presets.length === 9);
  ok("11.2 every preset has a title, completion criteria and difficulty",
    presets.every(p => p.title && p.criteria && ECO.DIFFICULTIES.indexOf(p.difficulty) >= 0));
  ok("11.3 the nine examples cover the required subjects", (() => {
    const t = presets.map(p => (p.title + " " + p.subject).toLowerCase()).join("|");
    return ["chapter", "chemistry", "physics", "math", "biology", "history", "geography", "assessment", "revis"].every(k => t.indexOf(k) >= 0);
  })(), presets.map(p => p.title).join(" / "));

  const r = ECO.addChallenge(e, { presetIndex: 0, subject: "Physics", chapter: "Motion", reward: 12 });
  ok("11.4 a preset becomes a real challenge with its own reward and status",
    r.ok && r.challenge.reward === 12 && r.challenge.status === "available" && r.challenge.subject === "Physics" && r.challenge.chapter === "Motion");
  ok("11.5 preset index 0 is not mistaken for 'no preset'", r.challenge.title.indexOf("textbook chapter") >= 0, r.challenge.title);
  ok("11.6 adding the same preset twice is refused", ECO.addChallenge(e, { presetIndex: 0 }).why === "duplicate-challenge");
  ok("11.7 adding the same title twice is refused", ECO.addChallenge(e, { title: r.challenge.title }).why === "duplicate-challenge");
  ok("11.8 an unknown preset index is refused", ECO.addChallenge(e, { presetIndex: 99 }).why === "unknown-preset");

  ok("11.9 starting a challenge pays nothing", ECO.startChallenge(e, r.challenge.id).ok && e.wallet.balance === 0);
  ok("11.10 submitting without evidence is refused", ECO.submitChallenge(e, r.challenge.id, "").why === "challenge-needs-evidence");
  ok("11.11 a trivial evidence note is refused", ECO.submitChallenge(e, r.challenge.id, "done").why === "challenge-evidence-too-short");
  const sub = ECO.submitChallenge(e, r.challenge.id, "Completed every numerical in Motion and scored 18/20 on a fresh mastery check.");
  ok("11.12 submitting is NOT approving — the status changes but nothing is paid",
    sub.ok && sub.challenge.status === "submitted" && e.wallet.balance === 0 && !sub.challenge.completedAt);
  const ap = ECO.approveChallenge(e, r.challenge.id);
  ok("11.13 approval pays the configured reward into the wallet", ap.ok && ap.reward === 12 && e.wallet.balance === 12 && ap.after === 12);
  ok("11.14 a second approval is refused and pays nothing again",
    ECO.approveChallenge(e, r.challenge.id).why === "challenge-already-approved" && e.wallet.balance === 12);
  ok("11.15 the reward is recorded as a claim keyed to the achievement, so it can never be paid twice",
    e.rewardClaims.some(c => c.ref === ECO.challengeRef(r.challenge) && c.kind === "challenge") &&
    e.rewardClaims.filter(c => c.kind === "challenge").length === 1);
  ok("11.16 the reward is a normal earning in the ledger", e.transactions.some(t => t.type === "earn" && t.amount === 12 && t.source === "challenge"));

  const rt = ECO.normalize(JSON.parse(JSON.stringify(e)));
  ok("11.17 after a reload the same achievement cannot be re-added", ECO.addChallenge(rt, { title: r.challenge.title }).why === "duplicate-challenge");
  ok("11.18 and an already-paid challenge pays nothing again after a reload", (() => {
    const again = ECO.approveChallenge(rt, r.challenge.id);
    return !again.ok && again.why === "challenge-already-approved" && rt.wallet.balance === 12;
  })());
  ok("11.19 a challenge keeps its completion timestamp", rt.bank.challenges[0].completedAt > 0);
  ok("11.20 masteryMode defaults to self-assessment", r.challenge.masteryMode === "self-assessment");
  ok("11.21 the schema already accepts a future quiz or status mastery mode without a migration", (() => {
    const q = ECO.addChallenge(e, { title: "Quiz-based check", masteryMode: "quiz", criteria: "Pass the quiz" });
    const s = ECO.addChallenge(e, { title: "Tracker-status check", masteryMode: "status", criteria: "Reach Mastered in the tracker" });
    return q.ok && q.challenge.masteryMode === "quiz" && s.ok && s.challenge.masteryMode === "status";
  })());
  ok("11.22 an unknown mastery mode falls back safely", ECO.addChallenge(e, { title: "Odd mode", masteryMode: "telepathy", criteria: "Finish it" }).challenge.masteryMode === "self-assessment");
  ok("11.23 the reward defaults to the configurable setting",
    ECO.addChallenge(e, { title: "Default reward test", criteria: "Finish it" }).challenge.reward === ECO.bankSettings(e).challengeRewardDefault);
  ok("11.24 the default reward is configurable", (() => {
    ECO.bankAdjustSettings(e, { challengeRewardDefault: 25 });
    return ECO.addChallenge(e, { title: "Custom reward default", criteria: "Finish it" }).challenge.reward === 25;
  })());
  ok("11.25 a zero or negative reward is refused", ECO.addChallenge(e, { title: "No reward", reward: 0, criteria: "Finish it" }).why === "bad-reward" && ECO.addChallenge(e, { title: "Neg reward", reward: -5, criteria: "Finish it" }).why === "bad-reward");
  ok("11.26 a titleless challenge is refused", ECO.addChallenge(e, { title: "    " }).why === "challenge-needs-title");
  ok("11.27 a custom challenge with no completion criteria is refused",
    ECO.addChallenge(e, { title: "Vague challenge" }).why === "challenge-needs-criteria" &&
    ECO.addChallenge(e, { title: "Vague challenge", criteria: "   " }).why === "challenge-needs-criteria");
  ok("11.28 an example challenge always carries its preset criteria", (() => {
    const x = mk(0);
    return ECO.challengePresets().every((p, i) => {
      const r = ECO.addChallenge(x, { presetIndex: i });
      return r.ok && r.challenge.criteria.length > 10;
    });
  })());
  ok("11.29 the SAME achievement added on two devices can only ever be paid once", (() => {
    const A = mk(0), B = mk(0);
    const ca = ECO.addChallenge(A, { title: "Chemistry chapter equations", subject: "Chemistry", chapter: "Acids", criteria: "All equations written out" }).challenge;
    const cb = ECO.addChallenge(B, { title: "Chemistry chapter equations", subject: "Chemistry", chapter: "Acids", criteria: "All equations written out" }).challenge;
    if (ca.id === cb.id) return false;                      /* different local ids */
    ECO.startChallenge(A, ca.id); ECO.submitChallenge(A, ca.id, "Wrote out every equation and scored 9/10.");
    const paidA = ECO.approveChallenge(A, ca.id);
    const M = ECO.merge(A, B);
    const merged = M.bank.challenges.filter(c => c.title === "Chemistry chapter equations");
    ECO.startChallenge(M, merged[0].id); ECO.submitChallenge(M, merged[0].id, "Wrote out every equation and scored 9/10.");
    const paidAgain = ECO.approveChallenge(M, merged[0].id);
    return paidA.ok && merged.length === 1 && !paidAgain.ok && paidAgain.why === "challenge-already-approved";
  })());
  ok("11.29b the same challenge title cannot merge in twice with different subject/chapter tags", (() => {
    const A = mk(0), B = mk(0);
    ECO.addChallenge(A, { title: "Algebra mastery", subject: "Maths", chapter: "Polynomials", criteria: "All exercises plus a fresh test" });
    ECO.addChallenge(B, { title: "Algebra mastery", subject: "", chapter: "", criteria: "All exercises plus a fresh test" });
    const M = ECO.merge(A, B);
    return M.bank.challenges.filter(c => c.title === "Algebra mastery").length === 1;
  })());
  ok("11.29c the same achievement approved on TWO devices pays only once after a merge", (() => {
    const A = mk(0), B = mk(0);
    const spec = { title: "Chemistry chapter equations", subject: "Chemistry", chapter: "Acids", criteria: "All equations written out" };
    const ca = ECO.addChallenge(A, spec).challenge, cb = ECO.addChallenge(B, spec).challenge;
    if (ca.id === cb.id) return false;
    [[A, ca], [B, cb]].forEach(pair => {
      ECO.startChallenge(pair[0], pair[1].id);
      ECO.submitChallenge(pair[0], pair[1].id, "Wrote out every equation and scored 9/10 on a fresh check.");
      if (!ECO.approveChallenge(pair[0], pair[1].id).ok) throw new Error("approval failed on a device");
    });
    const M = ECO.merge(A, B);
    const rewards = M.transactions.filter(x => x.source === "challenge");
    return A.wallet.balance === 10 && B.wallet.balance === 10 &&
      rewards.length === 1 && M.wallet.balance === 10 && M.bank.challenges.length === 1;
  })(), "merged balance must be one reward, not two");
  ok("11.30 a paid achievement cannot be re-added later, even arriving from another device", (() => {
    const x = mk(0);
    const c = ECO.addChallenge(x, { title: "One-off achievement", subject: "Maths", criteria: "Do the thing properly" }).challenge;
    ECO.startChallenge(x, c.id); ECO.submitChallenge(x, c.id, "Did the thing properly and checked it.");
    const paid = ECO.approveChallenge(x, c.id);
    /* the same achievement arrives from a second device under a different id */
    const foreign = ECO.normalize({ bank: { challenges: [{ id: "ch-foreign", title: "One-off achievement", subject: "Maths", chapter: "", criteria: "Do the thing properly", status: "submitted", reward: 10 }] } });
    const M = ECO.merge(x, foreign);
    const dup = M.bank.challenges.filter(k => k.title === "One-off achievement");
    const again = ECO.approveChallenge(M, dup.length ? dup[0].id : "ch-foreign");
    return paid.ok && dup.length === 1 && !again.ok &&
      again.why === "challenge-already-approved" && M.wallet.balance === x.wallet.balance;
  })());
  ok("11.31 hours studied never create or complete a challenge", (() => {
    const x = mk(0);
    ECO.addChallenge(x, { presetIndex: 2, subject: "Physics" });
    ECO.processRewards(x, { today: "2026-11-18", study: [{ date: "2026-11-18", mins: 300 }], homework: [], progress: {}, hobbyLog: [], extraLog: [] });
    return x.bank.challenges[0].status === "available" && x.bank.challenges[0].startedAt === 0 && x.wallet.balance === 100;
  })());
}

/* ------------------------------------------- 12. challenge lifecycle */
{
  const e = mk(0);
  const c = ECO.addChallenge(e, { title: "Lifecycle test", criteria: "Finish it and pass a fresh check" }).challenge;
  ok("12.1 a challenge cannot be submitted before it is started",
    ECO.submitChallenge(e, c.id, "some solid evidence note here").why === "challenge-not-started");
  ECO.startChallenge(e, c.id);
  ok("12.2 a challenge cannot be started twice", ECO.startChallenge(e, c.id).why === "challenge-not-available");
  ECO.submitChallenge(e, c.id, "some solid evidence note here");
  ok("12.3 a challenge cannot be submitted twice", ECO.submitChallenge(e, c.id, "more evidence").why === "challenge-already-submitted");
  const rj = ECO.rejectChallenge(e, c.id, "the evidence does not show mastery yet");
  ok("12.4 rejection is allowed and deducts nothing — it is not a punishment",
    rj.ok && rj.challenge.status === "rejected" && e.wallet.balance === 0 && rj.challenge.rejectReason.indexOf("mastery") >= 0);
  ok("12.5 a rejected challenge can be attempted again", ECO.reopenChallenge(e, c.id).ok);
  ECO.submitChallenge(e, c.id, "second attempt with real evidence attached");
  ok("12.6 the reopened challenge can then be approved and paid exactly once",
    ECO.approveChallenge(e, c.id).ok && e.wallet.balance === 10);
  ok("12.7 an approved (paid) challenge can never be deleted — the record is kept",
    ECO.deleteChallenge(e, c.id).why === "challenge-already-approved" && e.bank.challenges.length === 1);
  ok("12.8 an unpaid challenge can be deleted", (() => {
    const c2 = ECO.addChallenge(e, { title: "Deletable", criteria: "Finish it" }).challenge;
    return ECO.deleteChallenge(e, c2.id).ok && e.bank.challenges.length === 1;
  })());
  ok("12.9 an unsubmitted challenge cannot be approved", (() => {
    ECO.addChallenge(e, { title: "Never started", criteria: "Finish it" });
    const id = e.bank.challenges.find(x => x.title === "Never started").id;
    return ECO.approveChallenge(e, id).why === "challenge-not-submitted" && ECO.rejectChallenge(e, id, "x").why === "challenge-not-submitted";
  })());
  ok("12.10 a paid challenge cannot be reopened for another reward",
    ECO.reopenChallenge(e, c.id).why === "challenge-already-approved");
  ok("12.11 every challenge carries the required fields for the dashboard",
    e.bank.challenges.every(x => x.id && x.title && x.difficulty && x.criteria && typeof x.reward === "number" &&
      ECO.CHALLENGE_STATUSES.indexOf(x.status) >= 0 && "completedAt" in x && "masteryMode" in x));
}

/* ------------------------------ 13. merge, offline, hostile input, view */
{
  const A = mk(30), B = mk(0);
  ECO.takeLoan(A, { type: "intentional", amount: 10, confirmed: true });
  ECO.takeLoan(B, { type: "intentional", amount: 7, confirmed: true, loanId: "loan-B" });
  const ca = ECO.addChallenge(A, { title: "Challenge from A", criteria: "Finish it" }).challenge;
  const M = ECO.merge(A, B);
  ok("13.1 loans from both devices survive a merge", M.bank.loans.length === 2);
  ok("13.2 both loan ledger rows survive a merge", M.transactions.filter(t => t.type === "loan").length === 2);
  ok("13.3 the merged balance still equals the merged ledger", M.wallet.balance === ledgerSum(M));
  ok("13.4 challenges merge by id without duplicates", ECO.merge(A, ECO.normalize({ bank: { challenges: [ca] } })).bank.challenges.length === 1);
  const A2 = mk(0);
  ECO.bankAdjustSettings(A2, { maxOutstanding: 250 });
  ok("13.5 bank settings follow the app-wide rule: local wins", ECO.merge(A2, B).bank.settings.maxOutstanding === 250);

  const hostile = ECO.normalize({
    version: 1,
    transactions: [{ type: "nonsense", amount: 5 }, { type: "loan", amount: 5 }, { type: "repay", amount: 2 }],
    bank: {
      loans: [{ id: "x", amount: -500, type: "nonsense" }, { id: "x", amount: 5, type: "intentional" }],
      challenges: [{ id: "c", title: "T", status: "bogus", masteryMode: "bogus", difficulty: "bogus", reward: -9 }],
      settings: { maxOutstanding: -1, allowOveruse: "yes", maxIntentionalPerLoan: "20" }
    }
  });
  ok("13.6 a hostile negative loan amount can never become a credit",
    hostile.bank.loans.length === 1 && hostile.bank.loans[0].amount === 500);
  ok("13.7 an unknown loan type falls back to a known one", hostile.bank.loans[0].type === "intentional");
  ok("13.8 duplicate loan ids are collapsed", hostile.bank.loans.length === 1);
  ok("13.9 unknown challenge status, mode and difficulty fall back safely",
    hostile.bank.challenges[0].status === "available" && hostile.bank.challenges[0].masteryMode === "self-assessment" && hostile.bank.challenges[0].difficulty === "medium");
  ok("13.10 a hostile negative challenge reward is clamped", hostile.bank.challenges[0].reward === 0);
  ok("13.11 hostile negative caps are clamped and string numbers are coerced",
    hostile.bank.settings.maxOutstanding === 0 && hostile.bank.settings.maxIntentionalPerLoan === 20);
  ok("13.12 unknown transaction types are STILL dropped, but loan/repay are kept",
    hostile.transactions.length === 2 && hostile.transactions.every(t => t.type === "loan" || t.type === "repay"));
  ok("13.13 a bank block cannot be smuggled in through a foreign payload", (() => {
    const foreign = ECO.normalize({ bank: { loans: [{ id: "l" }], challenges: [{ id: "c" }] } });
    return foreign.bank.loans.length === 0 && foreign.bank.challenges.length === 0;
  })());

  const e = mk(0);
  const l1 = ECO.takeLoan(e, { type: "intentional", amount: 20, purpose: "books", confirmed: true }).loan;
  const l2 = ECO.takeLoan(e, { type: "overuse", activityId: "gaming", actualMins: 150, confirmed: true }).loan;
  ECO.earn(e, 5, { ref: "w", source: "study" });
  ECO.repayLoan(e, l1.id, 20, { full: true, confirmed: true });
  ECO.addChallenge(e, { presetIndex: 1, subject: "Chemistry" });
  const v = ECO.bankView(e);
  ok("13.14 the dashboard exposes outstanding, credit, borrowed, repaid and active count",
    v.stats.totalOutstanding === 8 && v.stats.availableCredit === 92 && v.stats.totalBorrowed === 28 &&
    v.stats.totalRepaid === 20 && v.stats.activeLoans === 1, JSON.stringify(v.stats));
  ok("13.15 every loan row carries id, date, amount, purpose, type, repaid, remaining and status",
    v.loans.every(l => l.id && l.date && typeof l.amount === "number" && l.type && l.typeLabel &&
      typeof l.repaid === "number" && typeof l.outstanding === "number" && (l.status === "open" || l.status === "cleared")));
  ok("13.16 the three loan types stay distinguishable in the dashboard",
    v.stats.byType.intentional.count === 1 && v.stats.byType.overuse.count === 1 && v.stats.byType.shortfall.count === 0 &&
    v.loans.find(l => l.type === "overuse").typeLabel === "Accidental overuse");
  ok("13.17 the overuse row records limit, actual usage and excess", (() => {
    const o = v.loans.find(l => l.type === "overuse");
    return o.limitDaily === 120 && o.actualMins === 150 && o.excessMins === 30;
  })());
  ok("13.18 repayment history is exposed with the running outstanding balance",
    v.repayments.length === 1 && v.repayments[0].amount === 20 && v.repayments[0].outstandingAfter === 0);
  ok("13.19 available challenges are listed for the dashboard",
    v.available.length === 1 && v.available[0].subject === "Chemistry" && v.available[0].status === "available");
  ok("13.20 a cleared loan reports as cleared", v.loans.find(l => l.id === l1.id).status === "cleared");
  ok("13.21 the engine performs no I/O of its own", (() => {
    const src = fs.readFileSync(path.resolve(ROOT, "econ.js"), "utf8");
    return !/fetch\(|XMLHttpRequest|sendBeacon|importScripts|indexedDB/.test(src);
  })());
}

} catch (unitCrash) {
  ok("unit sections 1-13 completed without crashing", false,
    String(unitCrash && unitCrash.stack || unitCrash).split("\n").slice(0, 4).join(" | "));
}

/* =============================== 14. integration: the real app in jsdom === */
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
      /* stub the dialogues BEFORE anything can call them, and capture their text */
      const alerts = [], confirms = [], prompts = [];
      let confirmAnswer = true, promptAnswer = "not mastered yet";
      win.alert = m => alerts.push(String(m));
      win.confirm = m => { confirms.push(String(m)); return confirmAnswer; };
      win.prompt = (m, d) => { prompts.push(String(m)); return promptAnswer === null ? null : (promptAnswer === undefined ? d : promptAnswer); };
      const click = sel => {
        const el = win.document.querySelector(sel);
        if (!el) throw new Error("no element for " + sel);
        el.dispatchEvent(new win.Event("click", { bubbles: true }));
        return el;
      };
      const setVal = (sel, val, ev) => {
        const el = win.document.querySelector(sel);
        if (!el) throw new Error("no element for " + sel);
        el.value = val;
        el.dispatchEvent(new win.Event(ev || "input", { bubbles: true }));
        return el;
      };
      const txt = sel => { const el = win.document.querySelector(sel); return el ? el.textContent : ""; };

      ok("14.1 the app boots with the Aalim Bank engine attached",
        !!win.__appBooted && typeof win.ECO.takeLoan === "function" && typeof win.ECO.bankView === "function");

      /* ---- reachable through the VISIBLE nav, inside the existing Bank tab */
      win.eval("showPage('economy'); navSync('economy'); switchEcoTab('bank'); renderEconomy();");
      ok("14.2 Aalim Bank is reachable through the visible nav and lives INSIDE the Bank pane", (() => {
        const d = win.document;
        const bankTab = [...d.querySelectorAll("#ecoTabs [role=tab]")].find(b => b.textContent.trim() === "Bank");
        const pane = d.getElementById("ecoPane-bank");
        return !!bankTab && bankTab.getAttribute("aria-selected") === "true" && pane.classList.contains("active") &&
          !!pane.querySelector("#ecoBank") && d.getElementById("ecoBank").textContent.includes("coins outstanding");
      })());
      ok("14.3 no seventh tab was added — the tab list is byte-identical",
        win.eval("[...document.querySelectorAll('#ecoTabs [role=tab]')].map(b=>b.textContent.trim()).join('|')") ===
        "Overview|Earn|Marketplace|Bank|Analytics|Absolute Investment");
      ok("14.4 the Aalim Bank card sits beside Savings in the same pane", (() => {
        const d = win.document;
        return !!d.querySelector("#ecoPane-bank #ecoSavings") && !!d.querySelector("#ecoPane-bank #ecoBank") &&
          d.querySelectorAll("#ecoPane-bank > .card").length === 4;
      })());
      ok("14.5 study wage cap, bonuses, marketplace prices and activity configs are untouched at boot", (() => {
        const live = JSON.parse(win.eval("JSON.stringify({s:state.economy.settings,c:state.economy.activityCatalog})"));
        const def = ECO.defaults();
        /* wageStartDate + bonusBaselineDone are one-time activation flags, not config */
        const keys = ["currency", "wagePerHour", "dailyCap", "extraWagePerHour", "refundPending", "payExtraHourly", "bonuses"];
        return keys.every(k => JSON.stringify(live.s[k]) === JSON.stringify(def.settings[k])) &&
          JSON.stringify(live.c) === JSON.stringify(def.activityCatalog) &&
          live.s.wagePerHour === 20 && live.s.dailyCap === 100;
      })(), win.eval("JSON.stringify(state.economy.settings.wageStartDate)"));
      ok("14.6 the dashboard shows every required figure and section", (() => {
        const t = txt("#ecoBank");
        return ["coins outstanding", "available to borrow", "total borrowed", "total repaid", "active loans",
          "Loan history", "Repayment history", "Academic challenges", "Aalim Bank settings"].every(k => t.includes(k));
      })());
      ok("14.7 the UI states the guarantees honestly (no interest, no fees, no limit changes)", (() => {
        const t = txt("#ecoBank").toLowerCase();
        return t.includes("zero interest") && t.includes("no due dates") && t.includes("never adds minutes");
      })());

      /* ---- intentional loan through the UI ---- */
      win.eval("ECO.earn(state.economy, 5, {ref:'ui-seed',source:'test'}); save(true); renderEconomy(); switchEcoTab('bank');");
      setVal("#bankIntAmt", "15"); setVal("#bankIntPurpose", "project materials");
      confirms.length = 0; alerts.length = 0;
      click("#bankIntBtn");
      ok("14.8 an intentional loan through the UI asks for confirmation first and states the terms",
        confirms.length === 1 && /Borrow 15/.test(confirms[0]) && /Interest: none/.test(confirms[0]) && /Intentional/i.test(confirms[0]), confirms[0]);
      ok("14.9 the loan was created, credited and persisted", (() => {
        const raw = JSON.parse(win.localStorage.getItem("aalimTrackerV2"));
        return win.eval("state.economy.wallet.balance") === 20 &&
          win.eval("state.economy.bank.loans.length") === 1 &&
          win.eval("state.economy.bank.loans[0].type") === "intentional" &&
          raw.economy.bank.loans.length === 1 && raw.economy.transactions.some(t => t.type === "loan");
      })());
      ok("14.10 the new loan appears in the dashboard with its type label", (() => {
        const t = txt("#ecoBank");
        return t.includes("Intentional") && t.includes("project materials") && t.includes("15🪙") && t.includes("Open");
      })());

      /* ---- no silent creation ---- */
      confirmAnswer = false; confirms.length = 0;
      setVal("#bankIntAmt", "10");
      click("#bankIntBtn");
      ok("14.11 declining the confirmation creates nothing at all",
        win.eval("state.economy.bank.loans.length") === 1 && win.eval("state.economy.wallet.balance") === 20);
      confirmAnswer = true;

      /* ---- caps enforced in the UI ---- */
      alerts.length = 0; confirms.length = 0;
      setVal("#bankIntAmt", "21");
      click("#bankIntBtn");
      ok("14.12 the UI refuses more than the 20-coin per-loan cap before asking",
        alerts.some(a => /per-loan limit/i.test(a)) && win.eval("state.economy.bank.loans.length") === 1 && confirms.length === 0);
      ok("14.13 the UI refuses borrowing past the overall outstanding limit", (() => {
        win.eval("ECO.bankAdjustSettings(state.economy, {maxOutstanding: 20}); save(true); renderEconomy();");
        setVal("#bankIntAmt", "20");
        alerts.length = 0;
        click("#bankIntBtn");
        const refused = alerts.some(a => /overall borrowing limit|still available/i.test(a));
        win.eval("ECO.bankAdjustSettings(state.economy, {maxOutstanding: 100}); save(true); renderEconomy();");
        return refused && win.eval("state.economy.bank.loans.length") === 1;
      })());

      /* ---- accidental overuse through the UI ---- */
      win.eval("switchEcoTab('bank'); renderEconomy();");
      setVal("#bankOuAct", "gaming", "change");
      ok("14.14 the daily limit is prefilled from the activity's own configured limit",
        win.document.getElementById("bankOuLimit").value === "120");
      setVal("#bankOuActual", "130");
      ok("14.15 the preview computes excess and cost live, and states the limit is unchanged", (() => {
        const t = txt("#bankOuPreview");
        return t.includes("excess 10 min") && t.includes("3🪙") && t.includes("daily limit stays 120 min");
      })(), txt("#bankOuPreview"));
      setVal("#bankOuActual", "100");
      ok("14.16 usage inside the limit shows no excess and offers no cost",
        /no excess/i.test(txt("#bankOuPreview")) && !/🪙/.test(txt("#bankOuPreview")));
      setVal("#bankOuActual", "130");
      confirms.length = 0;
      click("#bankOuBtn");
      ok("14.17 the overuse confirmation lists all five required items", (() => {
        const c = confirms[0] || "";
        return confirms.length === 1 && /Activity: Gaming/i.test(c) && /Daily limit you set: 120 min/.test(c) &&
          /Actual usage: 130 min/.test(c) && /Excess duration: 10 min/.test(c) && /Loan amount: 3🪙/.test(c) &&
          /does not buy extra time/i.test(c);
      })(), confirms[0]);
      ok("14.18 the overuse loan is recorded with activity, limit, usage, excess and amount", (() => {
        return win.eval(`(function(){ const l = state.economy.bank.loans.filter(x => x.type === 'overuse')[0];
          return [l.activityId, l.limitDaily, l.actualMins, l.excessMins, l.amount].join(':'); })()`) === "gaming:120:130:10:3";
      })());
      ok("14.19 the overuse loan is labelled distinctly from the intentional one",
        txt("#ecoBank").includes("Accidental overuse") && win.eval("state.economy.bank.loans.length") === 2);
      ok("14.20 recording an overuse never changed the limit, the catalogue or purchasedTime", (() => {
        return win.eval("state.economy.activityCatalog.find(a => a.id === 'gaming').limitDaily") === 120 &&
          win.eval("JSON.stringify(state.economy.purchasedTime)") === "[]" &&
          win.eval("JSON.stringify(state.economy.activityCatalog)") === JSON.stringify(ECO.defaults().activityCatalog);
      })());
      ok("14.21 an overuse record with no excess is refused in-app and creates nothing", (() => {
        setVal("#bankOuActual", "60");
        alerts.length = 0; confirms.length = 0;
        click("#bankOuBtn");
        return alerts.some(a => /inside your daily limit/i.test(a)) && confirms.length === 0 &&
          win.eval("state.economy.bank.loans.length") === 2;
      })());

      /* ---- intentional overrun must be blocked, with no loan offered ---- */
      win.eval("ECO.earn(state.economy, 5000, {ref:'rich',source:'test'}); save(true); switchEcoTab('market'); renderEconomy();");
      alerts.length = 0;
      click('#ecoMarket [data-buy="gaming"][data-mins="120"]');
      const firstBuyOk = win.eval("state.economy.purchasedTime.length") === 1;
      alerts.length = 0;
      click('#ecoMarket [data-buy="gaming"][data-mins="120"]');
      ok("14.22 buying beyond the daily limit is still refused in-app even with 5000 coins",
        firstBuyOk && alerts.some(a => /daily limit/i.test(a)) && win.eval("state.economy.purchasedTime.length") === 1);
      ok("14.23 that refusal offers NO loan of any kind — the limit cannot be bypassed",
        win.eval("bankPendingShortfall") === null && txt("#ecoShortfall") === "" &&
        win.eval("state.economy.bank.loans.filter(l => l.type === 'shortfall').length") === 0);

      /* ---- shortfall at checkout ---- */
      /* clear today's purchases and leave EXACTLY 2 coins in the wallet — the
         balance is always derived from the ledger, so it is set by ledger moves */
      win.eval(`(function(){ const e = state.economy; e.purchasedTime.length = 0; ECO.recompute(e);
        const bal = e.wallet.balance;
        if (bal > 2) ECO.spend(e, bal - 2, { ref: "drain-for-shortfall" });
        else if (bal < 2) ECO.earn(e, 2 - bal, { ref: "topup-for-shortfall", source: "test" });
        ECO.recompute(e); save(true); switchEcoTab("market"); renderEconomy(); })()`);
      const balBefore = win.eval("state.economy.wallet.balance");
      alerts.length = 0; confirms.length = 0;
      click('#ecoMarket [data-buy="reading"][data-mins="120"]');
      ok("14.24 an unaffordable purchase is still refused with the original message",
        alerts.some(a => /Not enough coins/i.test(a)) && confirms.length === 0);
      ok("14.25 the Bank then OFFERS exactly the missing coins as a visible choice", (() => {
        const t = txt("#ecoShortfall");
        return t.includes("Short by") && t.includes("🏦") && win.eval("bankPendingShortfall.need") > 0 &&
          win.eval("bankPendingShortfall.need") === 8 - balBefore;
      })(), txt("#ecoShortfall").slice(0, 120) + " bal=" + balBefore);
      ok("14.26 the shortfall offer states that borrowing adds no minutes",
        /does not add minutes to your daily limit/i.test(txt("#ecoShortfall")));
      confirms.length = 0;
      click("#bankSfBorrowBuy");
      ok("14.27 the shortfall confirmation spells out price, wallet, gap and terms", (() => {
        const c = confirms[0] || "";
        return confirms.length === 1 && /Insufficient balance/i.test(c) && /Wallet now: 2🪙/.test(c) && /Interest: none/.test(c);
      })(), confirms[0]);
      ok("14.28 borrow-and-buy created the loan AND completed the purchase", (() => {
        return win.eval("state.economy.bank.loans.filter(l => l.type === 'shortfall').length") === 1 &&
          win.eval("state.economy.purchasedTime.length") === 1 &&
          win.eval("state.economy.purchasedTime[0].activityId") === "reading" &&
          win.eval("state.economy.wallet.balance") === 0;
      })());
      ok("14.29 the shortfall loan is capped at the gap, never more",
        win.eval("state.economy.bank.loans.filter(l => l.type === 'shortfall')[0].amount") === 8 - balBefore);
      ok("14.30 the offer disappears once it has been used", win.eval("bankPendingShortfall") === null && txt("#ecoShortfall") === "");
      ok("14.31 no shortfall offer appears when the purchase would break the daily limit", (() => {
        /* fill gaming to its 120-minute limit, then ask for 15 more with no coins */
        win.eval("ECO.earn(state.economy, 400, {ref:'limit-seed',source:'test'}); ECO.buy(state.economy, 'gaming', 120); save(true); renderEconomy();");
        win.eval("ECO.spend(state.economy, state.economy.wallet.balance, {ref:'drain2'}); save(true); renderEconomy();");
        win.eval("bankNoteShortfall('gaming', 15); renderShortfall();");
        const blocked = win.eval("bankPendingShortfall") === null && txt("#ecoShortfall") === "";
        win.eval("ECO.earn(state.economy, 50, {ref:'undrain2',source:'test'}); save(true); renderEconomy();");
        return blocked;
      })());

      /* ---- repayment through the UI ---- */
      win.eval("ECO.earn(state.economy, 40, {ref:'earn-for-repay',source:'test'}); save(true); switchEcoTab('bank'); renderEconomy();");
      const openId = win.eval("state.economy.bank.loans.filter(l => ECO.outstandingFor(state.economy, l.id) > 0)[0].id");
      const owedBefore = win.eval("ECO.outstandingFor(state.economy, '" + openId + "')");
      setVal(`[data-bank-repay-amt="${openId}"]`, "5");
      confirms.length = 0; alerts.length = 0;
      click(`[data-bank-repay="${openId}"]`);
      ok("14.32 a partial repayment through the UI confirms and reports the new outstanding balance",
        confirms.length === 1 && /Outstanding after this repayment/.test(confirms[0]) &&
        alerts.some(a => /Outstanding on this loan: /.test(a)) &&
        win.eval("ECO.outstandingFor(state.economy, '" + openId + "')") === owedBefore - 5);
      ok("14.33 repaying more than is outstanding is refused in-app", (() => {
        setVal(`[data-bank-repay-amt="${openId}"]`, "99999");
        alerts.length = 0; confirms.length = 0;
        click(`[data-bank-repay="${openId}"]`);
        return alerts.some(a => /still outstanding/i.test(a)) && confirms.length === 0;
      })());
      ok("14.34 repaying more than the wallet holds is refused and deducts nothing", (() => {
        const bal = win.eval("state.economy.wallet.balance");
        win.eval("ECO.bankAdjustSettings(state.economy, {maxOutstanding: 5000}); save(true); renderEconomy();");
        setVal("#bankIntAmt", "20"); click("#bankIntBtn");
        win.eval("ECO.spend(state.economy, state.economy.wallet.balance - 1, {ref:'drain'}); save(true); switchEcoTab('bank'); renderEconomy();");
        const id2 = win.eval("state.economy.bank.loans.filter(l => ECO.outstandingFor(state.economy, l.id) > 0)[0].id");
        const owed2 = win.eval("ECO.outstandingFor(state.economy, '" + id2 + "')");
        setVal(`[data-bank-repay-amt="${id2}"]`, String(owed2));   /* more than the 1 coin left in the wallet */
        alerts.length = 0; confirms.length = 0;
        click(`[data-bank-repay="${id2}"]`);
        const refused = alerts.some(a => /not enough for a/i.test(a)) && confirms.length === 0;
        win.eval("ECO.refund(state.economy, 1, {ref:'drain'}); ECO.earn(state.economy, 200, {ref:'restore',source:'test'}); save(true); renderEconomy();");
        return refused && win.eval("state.economy.wallet.balance") >= 1 && bal >= 0;
      })());
      ok("14.35 'repay in full' clears the loan and it leaves the open list", (() => {
        win.eval("switchEcoTab('bank'); renderEconomy();");
        const id = win.eval("state.economy.bank.loans.filter(l => ECO.outstandingFor(state.economy, l.id) > 0)[0].id");
        confirms.length = 0;
        click(`[data-bank-repay-full="${id}"]`);
        return win.eval("ECO.outstandingFor(state.economy, '" + id + "')") === 0 &&
          win.eval("ECO.bankView(state.economy).open.some(l => l.id === '" + id + "')") === false &&
          /the loan is cleared/i.test(confirms[0] || "");
      })());
      ok("14.36 a cleared loan shows as Cleared in the history with its full repayment", (() => {
        const t = txt("#ecoBank");
        return t.includes("Cleared") && win.eval("ECO.bankView(state.economy).repayments.length") >= 2;
      })());
      ok("14.37 the wallet never went negative at any point and still equals the ledger",
        win.eval("state.economy.wallet.balance") >= 0 &&
        win.eval("state.economy.wallet.balance") === win.eval("state.economy.transactions.reduce((s,t) => s + ECO.txWallet(t), 0)"));

      /* ---- challenges through the UI ---- */
      win.eval("switchEcoTab('bank'); renderEconomy();");
      ok("14.38 all nine example challenges are offered as buttons in the UI",
        win.document.querySelectorAll("#ecoBank [data-bank-preset]").length === 9);
      setVal("#bankChSubject", "Science", "change");
      ok("14.39 choosing a subject fills the chapter list from the real syllabus",
        win.document.querySelectorAll("#bankChChapter option").length > 3 &&
        txt("#bankChChapter").includes("Chemical Reactions"));
      setVal("#bankChChapter", "Chemical Reactions and Equations", "change");
      setVal("#bankChReward", "18");
      confirms.length = 0;
      click('[data-bank-preset="1"]');
      const chId = win.eval("state.economy.bank.challenges[0] ? state.economy.bank.challenges[0].id : ''");
      ok("14.40 an example challenge is added with subject, chapter and configurable reward",
        !!chId && win.eval("state.economy.bank.challenges[0].reward") === 18 &&
        win.eval("state.economy.bank.challenges[0].subject") === "Science" &&
        win.eval("state.economy.bank.challenges[0].chapter") === "Chemical Reactions and Equations" &&
        /pays only when you approve/i.test(confirms[0] || ""));
      ok("14.41 adding the same example again is refused as a duplicate", (() => {
        alerts.length = 0;
        setVal("#bankChSubject", "Science", "change");
        setVal("#bankChChapter", "Chemical Reactions and Equations", "change");
        click('[data-bank-preset="1"]');
        return alerts.some(a => /already exists/i.test(a)) && win.eval("state.economy.bank.challenges.length") === 1;
      })());
      ok("14.42 the challenge shows as Available before anything is done", txt("#ecoBank").includes("Available"));
      click(`[data-bank-ch-start="${chId}"]`);
      ok("14.43 starting a challenge pays nothing", win.eval("state.economy.bank.challenges[0].status") === "in-progress");
      const balBeforeCh = win.eval("state.economy.wallet.balance");
      alerts.length = 0;
      setVal(`[data-bank-ev="${chId}"]`, "");
      click(`[data-bank-ch-submit="${chId}"]`);
      ok("14.44 submitting without an evidence note is refused",
        alerts.some(a => /evidence note/i.test(a)) && win.eval("state.economy.bank.challenges[0].status") === "in-progress" &&
        win.eval("state.economy.wallet.balance") === balBeforeCh);
      setVal(`[data-bank-ev="${chId}"]`, "Wrote out every equation in the chapter and solved all 14 end-of-chapter questions unaided; scored 12/14.");
      confirms.length = 0;
      click(`[data-bank-ch-submit="${chId}"]`);
      ok("14.45 submitting with evidence records it and still pays nothing",
        win.eval("state.economy.bank.challenges[0].status") === "submitted" &&
        /Submitting pays nothing/.test(confirms[0] || "") &&
        win.eval("state.economy.wallet.balance") === balBeforeCh);
      ok("14.46 the evidence note is stored on the challenge and shown in the dashboard",
        win.eval("state.economy.bank.challenges[0].evidence").includes("12/14") && txt("#ecoBank").includes("Evidence:"));
      ok("14.47 the UI never claims the mastery is verified", (() => {
        const t = txt("#ecoBank").toLowerCase();
        return t.includes("self-assessment") && t.includes("cannot verify mastery");
      })());
      confirms.length = 0; alerts.length = 0;
      click(`[data-bank-ch-approve="${chId}"]`);
      ok("14.48 approving releases the reward exactly once and says so",
        win.eval("state.economy.wallet.balance") === balBeforeCh + 18 &&
        win.eval("state.economy.bank.challenges[0].status") === "approved" &&
        alerts.some(a => /\+18🪙 released/.test(a)) && /exactly once/i.test(confirms[0] || ""));
      ok("14.49 the approved challenge keeps its completion timestamp and cannot be deleted",
        win.eval("state.economy.bank.challenges[0].completedAt") > 0 &&
        !win.document.querySelector(`[data-bank-ch-del="${chId}"]`) && txt("#ecoBank").includes("paid once"));
      ok("14.50 the reward is a claim in the ledger, so a re-render or reload cannot pay again", (() => {
        win.eval("renderEconomy(); renderEconomy(); save(true); renderEconomy();");
        return win.eval(`state.economy.rewardClaims.filter(c => c.ref === ECO.challengeRef(state.economy.bank.challenges.filter(x => x.id === '${chId}')[0])).length`) === 1 &&
          win.eval("state.economy.wallet.balance") === balBeforeCh + 18;
      })());

      /* rejection path */
      ok("14.51 a submitted challenge can be rejected without deducting anything, then retried", (() => {
        win.eval("ECO.addChallenge(state.economy, {title: 'Reject path test', reward: 7, criteria: 'Finish it and pass a fresh check'}); save(true); switchEcoTab('bank'); renderEconomy();");
        const id = win.eval("state.economy.bank.challenges.filter(c => c.title === 'Reject path test')[0].id");
        const bal = win.eval("state.economy.wallet.balance");
        click(`[data-bank-ch-start="${id}"]`);
        setVal(`[data-bank-ev="${id}"]`, "Evidence that is honestly not enough yet.");
        click(`[data-bank-ch-submit="${id}"]`);
        prompts.length = 0;
        click(`[data-bank-ch-reject="${id}"]`);
        const rejected = win.eval("state.economy.bank.challenges.filter(c => c.id === '" + id + "')[0].status") === "rejected";
        click(`[data-bank-ch-reopen="${id}"]`);
        return rejected && prompts.length === 1 && win.eval("state.economy.wallet.balance") === bal &&
          win.eval("state.economy.bank.challenges.filter(c => c.id === '" + id + "')[0].status") === "in-progress";
      })());

      /* custom challenge */
      ok("14.52 a custom challenge with its own criteria and reward can be added", (() => {
        setVal("#bankChTitle", "Trigonometry — all NCERT exercises plus a fresh test");
        setVal("#bankChCriteria", "Every exercise solved unaided and 80%+ on a fresh assessment");
        setVal("#bankChDiff", "hard", "change");
        setVal("#bankChReward", "22");
        click("#bankChAddBtn");
        const c = win.eval("state.economy.bank.challenges.filter(x => x.title.indexOf('Trigonometry') === 0)[0]");
        return !!c && c.custom === true && c.reward === 22 && c.difficulty === "hard" && c.criteria.includes("80%");
      })());
      ok("14.53 a custom challenge with no title is refused", (() => {
        setVal("#bankChTitle", "No title test");
        setVal("#bankChCriteria", "");
        alerts.length = 0;
        click("#bankChAddBtn");
        const noCriteria = alerts.some(a => /what counts as completed/i.test(a));
        setVal("#bankChCriteria", "Some real criteria");
        setVal("#bankChTitle", "");
        alerts.length = 0;
        click("#bankChAddBtn");
        return noCriteria && alerts.some(a => /title first/i.test(a)) &&
          win.eval("state.economy.bank.challenges.filter(c => c.title === 'No title test').length") === 0;
      })());

      /* ---- settings through the UI ---- */
      ok("14.54 the borrowing limits are configurable in the UI and persist", (() => {
        setVal('[data-bank-set="maxIntentionalPerLoan"]', "12", "change");
        setVal('[data-bank-set="maxOutstanding"]', "80", "change");
        const raw = JSON.parse(win.localStorage.getItem("aalimTrackerV2"));
        return win.eval("ECO.bankSettings(state.economy).maxIntentionalPerLoan") === 12 &&
          win.eval("ECO.bankSettings(state.economy).maxOutstanding") === 80 &&
          raw.economy.bank.settings.maxIntentionalPerLoan === 12;
      })());
      ok("14.55 switching accidental-overuse borrowing off is honoured by the UI", (() => {
        const flag = win.document.querySelector('[data-bank-flag="allowOveruse"]');
        flag.checked = false;
        flag.dispatchEvent(new win.Event("change", { bubbles: true }));
        const off = txt("#ecoBank").includes("switched off");
        setVal("#bankOuAct", "gaming", "change"); setVal("#bankOuActual", "900");
        alerts.length = 0; confirms.length = 0;
        click("#bankOuBtn");
        const refused = alerts.some(a => /switched off/i.test(a)) && confirms.length === 0;
        const flag2 = win.document.querySelector('[data-bank-flag="allowOveruse"]');
        flag2.checked = true; flag2.dispatchEvent(new win.Event("change", { bubbles: true }));
        return off && refused;
      })());

      /* ---- ledger rendering ---- */
      win.eval("switchEcoTab('earn'); renderEconomy();");
      ok("14.56 the reward ledger still renders exactly five columns per row", (() => {
        const rows = [...win.document.querySelectorAll("#ecoHistory tbody tr")];
        return rows.length > 0 && rows.every(r => r.cells.length === 5);
      })());
      ok("14.57 loan and repayment rows are labelled as Aalim Bank with the right signs", (() => {
        const rows = [...win.document.querySelectorAll("#ecoHistory tbody tr")].map(r => r.textContent);
        const loanRow = rows.find(t => /loan · Aalim Bank/.test(t));
        const repayRow = rows.find(t => /repayment · Aalim Bank/.test(t));
        const chRow = rows.find(t => /challenge reward/.test(t));
        return !!loanRow && /\+\d/.test(loanRow) && !!repayRow && /−\d/.test(repayRow) && !!chRow && /\+\d/.test(chRow);
      })());

      /* ---- existing Economy still works ---- */
      ok("14.58 office/study wages, bonuses and savings still work alongside the bank", (() => {
        const before = win.eval("state.economy.wallet.balance");
        win.eval(`state.study.unshift({ date: today(), mins: 60, subject: "Mathematics", type: "Self", note: "bank-it" }); renderAll();`);
        const afterWage = win.eval("state.economy.wallet.balance");
        win.eval(`state.homework.unshift({ id: "bank-it-hw", subject: "Maths", title: "Bank integration HW", status: "Done", created: today() }); renderAll();`);
        const afterBonus = win.eval("state.economy.wallet.balance");
        win.eval("ECO.toSavings(state.economy, 10, {ref:'bank-sav'}); save(true); renderEconomy();");
        return afterWage === before + 20 && afterBonus === afterWage + 5 &&
          win.eval("state.economy.savings.balance") >= 10;
      })());
      ok("14.59 a marketplace purchase still works normally after all the bank activity", (() => {
        win.eval("switchEcoTab('market'); renderEconomy();");
        const n0 = win.eval("state.economy.purchasedTime.length");
        const bal0 = win.eval("state.economy.wallet.balance");
        click('#ecoMarket [data-buy="chess"][data-mins="30"]');
        return win.eval("state.economy.purchasedTime.length") === n0 + 1 &&
          win.eval("state.economy.wallet.balance") === bal0 - 4;
      })());
      ok("14.60 essentials are still absent from the marketplace and from the overuse activity list", (() => {
        const market = txt("#ecoMarket").toLowerCase().replace("breaks) are free always", "");
        const opts = [...win.document.querySelectorAll("#bankOuAct option")].map(o => o.textContent.toLowerCase()).join("|");
        return !/sleep|meal|prayer|rest|break/.test(market) && !/sleep|meal|prayer|rest|break/.test(opts);
      })());

      /* ---- persistence, backup and reload ---- */
      const snapshot = win.eval("JSON.stringify({economy: state.economy})");
      const payload = JSON.parse(await win.eval("backupPayload()"));
      ok("14.61 the backup payload carries the whole Aalim Bank", (() => {
        const b = payload.data.economy.bank;
        return !!b && b.loans.length === win.eval("state.economy.bank.loans.length") &&
          b.challenges.length === win.eval("state.economy.bank.challenges.length") &&
          b.settings.maxOutstanding === win.eval("ECO.bankSettings(state.economy).maxOutstanding");
      })());
      ok("14.62 merging two banks unions loans and challenges without duplicates", (() => {
        const out = win.eval(`(function(){
          const other = normalize({});
          ECO.takeLoan(other.economy, {type:'intentional', amount: 6, confirmed: true, loanId: state.economy.bank.loans[0].id});
          ECO.takeLoan(other.economy, {type:'intentional', amount: 9, confirmed: true, loanId: 'loan-other'});
          ECO.addChallenge(other.economy, {title: state.economy.bank.challenges[0].title, criteria: 'Same achievement, other device'});
          ECO.addChallenge(other.economy, {title: 'Challenge only on the other device', criteria: 'Only exists over there'});
          const m = mergeState(state, other);
          return m.economy.bank.loans.length + ':' + m.economy.bank.challenges.length + ':' +
            m.economy.transactions.filter(t => t.type === 'loan').length;
        })()`);
        const loans = win.eval("state.economy.bank.loans.length");
        const chs = win.eval("state.economy.bank.challenges.length");
        return out === (loans + 1) + ":" + (chs + 1) + ":" + (loans + 1);
      })(), "expected " + "loans+1:chs+1:loantx+1");
      ok("14.63 the app performs no network I/O anywhere in the bank code", (() => {
        const uiSrc = win.eval("[renderBank,bankWire,renderShortfall,bankNoteShortfall].map(f => f.toString()).join('')");
        const econSrc = fs.readFileSync(path.resolve(ROOT, "econ.js"), "utf8");
        return !/fetch\(|XMLHttpRequest|sendBeacon|importScripts/.test(uiSrc) && !/fetch\(|XMLHttpRequest|sendBeacon/.test(econSrc);
      })());
      ok("14.64 sw.js precaches the files this feature lives in, at the bumped version", (() => {
        const swSrc = fs.readFileSync(path.resolve(ROOT, "sw.js"), "utf8");
        return swSrc.includes('"econ.js"') && swSrc.includes('"index.html"') &&
          /const CACHE\s*=\s*"aalim-tracker-v100"/.test(swSrc);
      })());
      ok("14.64b a stale economy engine degrades quietly instead of throwing", (() => {
        /* the service worker can hand the new UI an older econ.js for one load */
        win.eval("window.__keepBankView = ECO.bankView; delete ECO.bankView;");
        win.eval("renderEconomy(); bankNoteShortfall('reading', 60); renderShortfall();");
        const note = win.document.getElementById("ecoBank").textContent;
        const noCrash = note.includes("waiting for the updated economy engine") &&
          win.eval("bankPendingShortfall") === null && win.document.getElementById("ecoShortfall").textContent === "";
        win.eval("ECO.bankView = window.__keepBankView; delete window.__keepBankView; renderEconomy();");
        const recovered = win.document.getElementById("ecoBank").textContent.includes("coins outstanding");
        return noCrash && recovered && problems.length === 0;
      })(), problems.slice(0, 2).join(" / "));
      ok("14.65 no page errors while booting and rendering every Aalim Bank surface",
        problems.length === 0, problems.slice(0, 3).join(" / "));

      /* ---- reload from the persisted storage ---- */
      const stored = { aalimTrackerV2: win.localStorage.getItem("aalimTrackerV2") };
      const expected = win.eval(`(function(){ const v = ECO.bankView(state.economy);
        return [v.stats.totalOutstanding, v.stats.totalBorrowed, v.stats.totalRepaid, v.loans.length, v.challenges.length,
          state.economy.wallet.balance].join(':'); })()`);
      w.window.close();

      const vc2 = new VirtualConsole();
      const problems2 = [];
      vc2.on("jsdomError", e => { const m = String(e.message || e); if (!m.includes("scrollTo")) problems2.push("jsdomError: " + m); });
      vc2.on("error", (...a) => problems2.push("console.error: " + a.join(" ")));
      const w2 = await JSDOM.fromFile(path.resolve(ROOT, "index.html"), {
        runScripts: "dangerously", resources: "usable", pretendToBeVisual: true,
        beforeParse: seededStorage(stored), virtualConsole: vc2
      });
      try {
        await new Promise(r => setTimeout(r, 900));
        w2.window.alert = () => {}; w2.window.confirm = () => true; w2.window.prompt = (m, d) => d;
        w2.window.eval("showPage('economy'); switchEcoTab('bank'); renderEconomy();");
        const got = w2.window.eval(`(function(){ const v = ECO.bankView(state.economy);
          return [v.stats.totalOutstanding, v.stats.totalBorrowed, v.stats.totalRepaid, v.loans.length, v.challenges.length,
            state.economy.wallet.balance].join(':'); })()`);
        ok("14.66 every loan, challenge and balance survives a real reload byte-for-byte", got === expected, got + " vs " + expected);
        ok("14.67 the reloaded dashboard renders the same sections with zero page errors", (() => {
          const t = w2.window.document.getElementById("ecoBank").textContent;
          return ["coins outstanding", "Loan history", "Repayment history", "Academic challenges"].every(k => t.includes(k)) && problems2.length === 0;
        })(), problems2.slice(0, 2).join(" / "));
        ok("14.68 after a reload an approved challenge still cannot pay twice", (() => {
          const paid = w2.window.eval("state.economy.bank.challenges.filter(c => c.status === 'approved').map(c => c.id)");
          if (!paid.length) return true;
          const before = w2.window.eval("state.economy.wallet.balance");
          const res = w2.window.eval(`ECO.approveChallenge(state.economy, '${paid[0]}')`);
          return res.ok === false && w2.window.eval("state.economy.wallet.balance") === before;
        })());
        ok("14.69 after a reload a cleared loan still cannot be repaid again", (() => {
          const cleared = w2.window.eval("ECO.bankView(state.economy).loans.filter(l => l.status === 'cleared').map(l => l.id)");
          if (!cleared.length) return true;
          const res = w2.window.eval(`ECO.repayLoan(state.economy, '${cleared[0]}', 1, {confirmed: true})`);
          return res.ok === false && res.why === "already-cleared";
        })());
        ok("14.70 the reloaded app still navigates every economy tab", (() => {
          w2.window.eval("['overview','earn','market','bank','analytics','ai'].forEach(t => switchEcoTab(t));");
          return w2.window.eval("[...document.querySelectorAll('#ecoTabs [role=tab]')].map(b=>b.textContent.trim()).join('|')") ===
            "Overview|Earn|Marketplace|Bank|Analytics|Absolute Investment" && problems2.length === 0;
        })(), problems2.slice(0, 2).join(" / "));
      } finally { w2.window.close(); }

      /* ================= 15. PWA delivery: the real sw.js, executed =========
         jsdom has no service worker, so sw.js is run in a sandbox with a stubbed
         Cache Storage and a stubbed network. This simulates a device upgrading
         from v99 to v100 and checks that index.html and econ.js are then handed
         out as a matched pair — online and offline. */
      const ORIGIN = "https://app.test";
      const REAL_INDEX = fs.readFileSync(path.resolve(ROOT, "index.html"), "utf8");
      const REAL_ECON = fs.readFileSync(path.resolve(ROOT, "econ.js"), "utf8");
      const SW_SRC = fs.readFileSync(path.resolve(ROOT, "sw.js"), "utf8");

      const norm = x => {
        const s = typeof x === "string" ? x : (x && x.url) || "";
        if (/^https?:/.test(s)) return s;
        return ORIGIN + "/" + s.replace(/^\.\//, "").replace(/^\//, "");
      };
      const response = (body, url) => ({
        ok: true, status: 200, url: url, body: body,
        clone: () => response(body, url),
        text: () => Promise.resolve(body)
      });
      function runSW(preCaches, online) {
        const store = new Map();
        Object.keys(preCaches || {}).forEach(name => {
          const m = new Map();
          Object.keys(preCaches[name]).forEach(k => m.set(norm(k), preCaches[name][k]));
          store.set(name, m);
        });
        const server = { "index.html": REAL_INDEX, "econ.js": REAL_ECON };
        const posts = [];
        const state = { skipWaiting: false, claim: false, responded: [], installed: false };
        const doFetch = req => {
          if (online === false) return Promise.reject(new Error("offline"));
          const url = norm(req);
          const p = url.slice(ORIGIN.length + 1);
          const body = Object.prototype.hasOwnProperty.call(server, p) ? server[p] : (p === "" ? server["index.html"] : "");
          return Promise.resolve(response(body, url));
        };
        const mkCache = name => ({
          addAll: list => Promise.all(list.map(a => mkCache(name).add(a))),
          add: a => doFetch(a).then(res => { if (!res.ok) throw new Error("bad " + res.url); store.get(name).set(res.url, res.body); }),
          put: (req, res) => { store.get(name).set(norm(req), res.body); return Promise.resolve(); },
          match: req => {
            const url = norm(req), m = store.get(name);
            return Promise.resolve(m && m.has(url) ? response(m.get(url), url) : undefined);
          }
        });
        const cachesStub = {
          open: name => { if (!store.has(name)) store.set(name, new Map()); return Promise.resolve(mkCache(name)); },
          keys: () => Promise.resolve([...store.keys()]),
          delete: name => Promise.resolve(store.delete(name)),
          match: req => {
            const url = norm(req);
            for (const [n, m] of store) if (m.has(url)) return Promise.resolve(response(m.get(url), url));
            return Promise.resolve(undefined);
          }
        };
        const handlers = {};
        const sandbox = {
          self: {
            location: { origin: ORIGIN, href: ORIGIN + "/" },
            skipWaiting: () => { state.skipWaiting = true; return Promise.resolve(); },
            clients: {
              claim: () => { state.claim = true; return Promise.resolve(); },
              matchAll: () => Promise.resolve([{ postMessage: m => posts.push(m) }])
            },
            addEventListener: (type, fn) => { handlers[type] = fn; }
          },
          caches: cachesStub,
          fetch: doFetch,
          Request: function (input, init) { this.url = norm(input); this.method = "GET"; this.mode = (input && input.mode) || "cors"; this.cache = (init && init.cache) || "default"; },
          URL: URL, console: { log: () => {}, error: () => {}, warn: () => {} },
          setTimeout: setTimeout, Promise: Promise
        };
        vm.runInNewContext(SW_SRC, sandbox, { filename: "sw.js" });
        return {
          store, posts, state, handlers,
          install: () => { const ev = { waitUntil: p => { state.installP = p; } }; handlers.install(ev); return ev.waitUntil && state.installP; },
          activate: () => { const ev = { waitUntil: p => { state.activateP = p; } }; handlers.activate(ev); return state.activateP; },
          get: (path2, mode) => {
            let captured = null;
            handlers.fetch({ request: { method: "GET", url: norm(path2), mode: mode || "cors" }, respondWith: p => { captured = p; } });
            return captured ? Promise.resolve(captured).then(r => (r ? r.body : undefined)) : Promise.resolve(undefined);
          }
        };
      }

      const swInstall = runSW({ "aalim-tracker-v99": { "index.html": "OLD-INDEX-v99", "econ.js": "OLD-ECON-v99" }, "aalim-libs": { "pdf.js": "LIB" } }, true);
      await swInstall.install();
      await swInstall.activate();
      ok("15.1 install precaches a v100 cache holding the REAL index.html and econ.js", (() => {
        const c = swInstall.store.get("aalim-tracker-v100");
        return !!c && c.get(ORIGIN + "/index.html") === REAL_INDEX && c.get(ORIGIN + "/econ.js") === REAL_ECON && swInstall.state.skipWaiting === true;
      })());
      ok("15.2 activate deletes the stale v99 cache but keeps the shared libs cache", (() => {
        const keys = [...swInstall.store.keys()].sort();
        return keys.indexOf("aalim-tracker-v99") < 0 && keys.indexOf("aalim-libs") >= 0 && keys.indexOf("aalim-tracker-v100") >= 0;
      })(), [...swInstall.store.keys()].join(","));
      ok("15.3 activate claims clients and tells open tabs which version took over",
        swInstall.state.claim === true && swInstall.posts.length === 1 &&
        swInstall.posts[0].type === "aalim-sw-activated" && swInstall.posts[0].cache === "aalim-tracker-v100");
      const navOnline = await swInstall.get("/index.html", "navigate");
      const econOnline = await swInstall.get("/econ.js");
      ok("15.4 after the update a navigation serves the NEW index.html, never the v99 copy",
        navOnline === REAL_INDEX && navOnline !== "OLD-INDEX-v99");
      ok("15.5 and econ.js is served from the SAME version — a new UI can never load a stale engine",
        econOnline === REAL_ECON && econOnline !== "OLD-ECON-v99");
      ok("15.6 no v99 content is reachable from any cache after activation", (() => {
        let leaked = false;
        swInstall.store.forEach(m => m.forEach(v => { if (/OLD-(INDEX|ECON)-v99/.test(String(v))) leaked = true; }));
        return !leaked;
      })());

      const swOffline = runSW({ "aalim-tracker-v100": { "index.html": REAL_INDEX, "econ.js": REAL_ECON } }, false);
      const navOff = await swOffline.get("/index.html", "navigate");
      const econOff = await swOffline.get("/econ.js");
      ok("15.7 offline-first is preserved: with no network both files still load from cache",
        navOff === REAL_INDEX && econOff === REAL_ECON);
      ok("15.8 offline they are still a matched pair from the same version",
        navOff === REAL_INDEX && econOff === REAL_ECON && !/OLD-/.test(String(navOff) + String(econOff)));

      ok("15.9 APP_VERSION and the cache name agree, so the update notice can fire", (() => {
        const idx = fs.readFileSync(path.resolve(ROOT, "index.html"), "utf8");
        const av = (idx.match(/const APP_VERSION = "(v\d+)"/) || [])[1];
        const cv = (SW_SRC.match(/const CACHE = "aalim-tracker-(v\d+)"/) || [])[1];
        return av === "v100" && cv === "v100" && av === cv;
      })());
      ok("15.10 the loaded page ACTS on a newer service worker, and ignores its own version", (() => {
        const same = win.eval("swActivated({type:'aalim-sw-activated', cache:'aalim-tracker-v100'})");
        const junk = win.eval("swActivated({type:'something-else'})");
        const noCache = win.eval("swActivated({type:'aalim-sw-activated'})");
        const newer = win.eval("swActivated({type:'aalim-sw-activated', cache:'aalim-tracker-v101'})");
        const bar = win.document.getElementById("swUpBar");
        return same === null && junk === null && noCache === null &&
          newer === "banner:v101" && !!bar && bar.textContent.includes("v101") &&
          /Update now/i.test(bar.textContent);
      })(), "a same-version message must not loop, a newer one must offer an update");
      ok("15.10b the page still registers sw.js and keeps the auto-reload path", (() => {
        const idx = fs.readFileSync(path.resolve(ROOT, "index.html"), "utf8");
        return idx.includes('navigator.serviceWorker.register("sw.js")') &&
          /if \(swAutoReload \|\| document\.hidden\) \{ location\.reload\(\); return "reload"; \}/.test(idx);
      })());
      ok("15.11 the bump changed nothing about WHAT is precached (LIFEQUEST offline intact)", (() => {
        const assets = ["index.html", "econ.js", "lq-boot.js", "lifequest.css", "lq-store.js", "lq-adapter.js",
          "lq-mapper.js", "lq-character.js", "lq-world.js", "lq-render.js", "lq-ui.js", "lifequest.js",
          "chemlab.html", "labstore.js", "chemcore.js", "physcore.js", "biocore.js", "manifest.webmanifest"];
        return assets.every(a => SW_SRC.includes('"' + a + '"'));
      })());
      ok("15.12 the fetch handler still falls back to the cache for every other asset", (() => {
        return /caches\.match/.test(SW_SRC) && /cached \|\| fresh/.test(SW_SRC) &&
          /req\.mode === "navigate"/.test(SW_SRC);
      })());
    } catch (e) {
      ok("integration harness", false, String(e && e.stack || e).split("\n").slice(0, 5).join(" | "));
    }
    const fails = results.filter(r => r.startsWith("FAIL"));
    console.log(results.join("\n"));
    console.log(`\n${results.length - fails.length}/${results.length} passed`);
    if (problems.length) console.log("page problems:", problems.slice(0, 5).join(" | "));
    else console.log("page problems: none");
    process.exit(fails.length ? 1 : 0);
  }, 1200);
}).catch(e => { console.log(results.join("\n")); console.log("HARNESS ERROR", e); process.exit(1); });
