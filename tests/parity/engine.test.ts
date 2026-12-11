// Test del motore TypeScript: stessi esempi di backend/tests/test_engine.py + proprietà su input casuali.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as al from "../../frontend/src/local/engine/allocation";
import * as pe from "../../frontend/src/local/engine/pension";
import * as tx from "../../frontend/src/local/engine/tax";
import { closuresBetween, weekStart } from "../../frontend/src/local/engine/dates";
import { fmtEur, mulBp, splitByBp, divRound } from "../../frontend/src/local/engine/money";
import { ENPAP_ADDED, ENPAP_INCLUDED, commissionOn, computePrice, cumulativeParts, receiptParts, partsTotal } from "../../frontend/src/local/engine/pricing";
import { applyPartial, planTransfers, cellKey, type Cells, type EnvelopeTarget } from "../../frontend/src/local/engine/transfers";
import * as fc from "../../frontend/src/local/engine/forecast";

let seed = 20270101;
const rnd = (min: number, max: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return min + (seed % (max - min + 1)); };
const repeat = (n: number, f: () => void) => { for (let i = 0; i < n; i++) f(); };

test("formato e arrotondamento", () => {
  assert.equal(fmtEur(123456), "1.234,56 €");
  assert.equal(fmtEur(-5), "-0,05 €");
  assert.equal(divRound(5, 2), 3);
  assert.equal(divRound(-5, 2), -3);
  assert.equal(divRound(7, 3), 2);
});

test("distribuzione esempio della specifica", () => assert.deepEqual(splitByBp(31638, [2500, 2000, 5500]), [7910, 6328, 17400]));
test("ripartizione di importi minimi", () => { assert.deepEqual(splitByBp(1, [5000, 5000, 0]), [1, 0, 0]); assert.deepEqual(splitByBp(1, [5000, 5000]), [1, 0]); });

test("ripartizione: la somma torna sempre", () => repeat(500, () => {
  const total = rnd(0, 10_000_000); let a = rnd(0, 10000), b = rnd(0, 10000);
  if (a + b > 10000) { a = Math.floor(a / 2); b = Math.floor(b / 2); }
  const parts = splitByBp(total, [a, b, 10000 - a - b]);
  assert.equal(parts.reduce((x, y) => x + y, 0), total);
  assert.ok(parts.every((p) => p >= 0));
}));

test("ENPAP incluso ed escluso", () => {
  let p = computePrice(6000, ENPAP_INCLUDED, 400);
  assert.deepEqual([p.professional, p.integrativo, p.total], [5769, 231, 6000]);
  p = computePrice(6000, ENPAP_ADDED, 400);
  assert.deepEqual([p.professional, p.integrativo, p.total], [6000, 240, 6240]);
});

test("incassi parziali: le parti sommano al prezzo", () => repeat(300, () => {
  const price = computePrice(rnd(1, 100000), ENPAP_INCLUDED, 400, rnd(0, 100000) % 300);
  const step = Math.max(1, Math.floor(price.total / rnd(1, 5)));
  let collected = 0; const tot = [0, 0, 0];
  while (collected < price.total) {
    const amt = Math.min(step, price.total - collected);
    const parts = receiptParts(price, collected, amt);
    tot[0] += parts.professional; tot[1] += parts.integrativo; tot[2] += parts.bollo;
    assert.equal(partsTotal(parts), amt);
    collected += amt;
  }
  assert.deepEqual(tot, [price.professional, price.integrativo, price.bollo]);
}));

test("basi della commissione", () => {
  const price = computePrice(18000, ENPAP_INCLUDED, 400);
  const parts = cumulativeParts(price, 18000);
  assert.equal(commissionOn(parts, 18000, 3000, "total"), 5400);
  assert.equal(commissionOn(parts, 18000, 3000, "professional"), mulBp(17308, 3000));
  assert.equal(mulBp(17308, 3000), 5192);
});

test("chiusure tra due date", () => {
  const sun = "2027-01-03";
  assert.equal(closuresBetween(sun, "2027-01-04"), 1);
  assert.equal(closuresBetween(sun, "2027-01-10"), 1);
  assert.equal(closuresBetween(sun, "2027-01-11"), 2);
  assert.equal(closuresBetween(sun, sun), 0);
  assert.equal(weekStart("2027-01-03"), "2026-12-28");
});

const ob = (id: string, env: string, due: string, amount: number, paid = 0, start = "2027-01-01", kind = al.KIND_EXPENSE) =>
  al.obligation({ id, envelope: env, name: id, due, amount, paid, fundingStart: start, kind });
const rq = (env: string, id: string, prio: number, amount: number, label: string, due: string | null): al.Requirement =>
  ({ envelope: env, obligationId: id, priority: prio, amount, label, due, rank: 5 });

test("allocazione: esempio della specifica", () => {
  const r = al.allocate(70000, [rq("CENTRO", "c", 2, 5400, "centro", null), rq("TASSE", "t", 4, 2500, "tasse", "2027-06-30"),
    rq("ENPAP", "e", 4, 8000, "enpap", "2027-03-01"), rq("ALTRE", "a", 4, 22462, "spese", "2027-02-01")], al.defaultRule());
  assert.equal(r.allocatedProfessional, 38362);
  assert.equal(r.netDistributable, 31638);
  assert.deepEqual([r.casa, r.risparmi, r.libero], [7910, 6328, 17400]);
});

test("settimana insufficiente: nulla da distribuire", () => {
  const r = al.allocate(10000, [rq("SCUOLA", "s", 4, 25000, "scuola", "2027-03-01")], al.defaultRule());
  assert.equal(r.allocatedProfessional, 10000); assert.equal(r.uncovered, 15000); assert.equal(al.distributed(r), 0);
  const z = al.allocate(0, [rq("SCUOLA", "s", 4, 5000, "scuola", "2027-03-01")], al.defaultRule());
  assert.ok(z.allocatedProfessional === 0 && z.uncovered === 5000 && al.distributed(z) === 0);
});

test("recupero senza duplicazioni", () => {
  const o = ob("scuola", "SCUOLA", "2027-03-01", 87500, 0, "2026-12-01");
  const s1 = al.fundObligations("2027-01-03", [o], { SCUOLA: 0 })[0];
  const s2 = al.fundObligations("2027-01-10", [o], { SCUOLA: 10000 })[0];
  assert.equal(s2.residual, 77500);
  assert.equal(s2.weeklyQuota, Math.ceil(77500 / s2.closuresLeft));
  assert.ok(s1.weeklyQuota * s1.closuresLeft >= 87500);
});

test("rata imminente e priorità delle scadute", () => {
  const st = al.fundObligations("2027-02-28", [ob("scuola", "SCUOLA", "2027-03-01", 87500)], { SCUOLA: 54000 })[0];
  assert.equal(st.priority, al.P_IMMINENT); assert.equal(st.weeklyQuota, 33500);
  const sts = Object.fromEntries(al.fundObligations("2027-03-07", [ob("a", "STUDI", "2027-03-01", 10000), ob("b", "STUDI", "2027-04-01", 10000)],
    { STUDI: 5000 }).map((s) => [s.obligation.id, s]));
  assert.ok(sts.a.funded === 5000 && sts.a.priority === al.P_OVERDUE); assert.equal(sts.b.funded, 0);
});

test("debito maturato: il maggiore, non la somma; integrativo in priorità 2", () => {
  const sts = al.fundObligations("2027-01-10", [ob("tax", "TASSE", "2027-06-30", 26000, 0, "2027-01-01", al.KIND_TAX)], { TASSE: 0 });
  const q = sts[0].weeklyQuota;
  assert.equal(al.buildRequirements(sts, { TASSE: q + 500 }, { TASSE: 0 }).reduce((a, r) => a + r.amount, 0), q + 500);
  assert.equal(al.buildRequirements(sts, { TASSE: q - 500 }, { TASSE: 0 }).reduce((a, r) => a + r.amount, 0), q);
  const se = al.fundObligations("2027-01-10", [ob("enpap", "ENPAP", "2027-10-01", 100000, 0, "2027-01-01", al.KIND_PENSION)], { ENPAP: 0 });
  const reqs = al.buildRequirements(se, {}, {}, { ENPAP: 231 });
  assert.equal(reqs.filter((r) => r.priority === 2).reduce((a, r) => a + r.amount, 0), 231);
  assert.equal(reqs.reduce((a, r) => a + r.amount, 0), se[0].weeklyQuota);
});

test("allocazione: invarianti su input casuali", () => repeat(500, () => {
  const available = rnd(0, 500000);
  const reqs = Array.from({ length: rnd(0, 8) }, (_, i) => rq(`E${i}`, String(i), 1 + (i % 5), rnd(0, 100000), "x", "2027-05-01"));
  const r = al.allocate(available, reqs, al.defaultRule());
  assert.equal(r.allocatedProfessional + al.distributed(r), available);
  if (r.uncovered) assert.equal(al.distributed(r), 0);
  assert.equal(r.casa + r.risparmi + r.libero, r.netDistributable);
}));

test("i contanti coprono le commissioni", () => {
  const cells = al.assignCells({ CONTANTI: 5400, ILLIMITY: 20000 }, [["CENTRO", 5400], ["SCUOLA", 10000]], { CENTRO: ["CONTANTI", "SELLA"], SCUOLA: ["SELLA"] });
  assert.deepEqual(cells, [["CONTANTI", "CENTRO", 5400], ["ILLIMITY", "SCUOLA", 10000]]);
});

const TARGETS: Record<string, EnvelopeTarget> = {
  DA_DISTRIBUIRE: { accepted: [], stay: true }, SCUOLA: { accepted: ["SELLA"] }, TASSE: { accepted: ["SELLA"] },
  CENTRO: { accepted: ["SELLA", "CONTANTI"], cashAccount: "CONTANTI" }, CASA: { accepted: ["MPS"] }, RISPARMI: { accepted: ["PROGETTO"] },
  LIBERO: { accepted: ["ILLIMITY", "CONTANTI"] },
};
const ORDER = ["ILLIMITY", "SELLA", "PROGETTO", "MPS", "CONTANTI"];
const cells = (o: Record<string, number>): Cells => new Map(Object.entries(o).map(([k, v]) => [k.replace(":", "|"), v]));

test("piano trasferimenti: esempio della specifica e nessun trasferimento superfluo", () => {
  const plan = planTransfers(cells({ "ILLIMITY:SCUOLA": 38362, "ILLIMITY:CASA": 7910, "ILLIMITY:RISPARMI": 6328, "ILLIMITY:LIBERO": 17400 }), TARGETS, ORDER);
  assert.deepEqual(Object.fromEntries(plan.map((t) => [`${t.fromAccount}>${t.toAccount}`, t.amount])),
    { "ILLIMITY>SELLA": 38362, "ILLIMITY>PROGETTO": 6328, "ILLIMITY>MPS": 7910 });
  assert.deepEqual(planTransfers(cells({ "SELLA:SCUOLA": 38362, "MPS:CASA": 7910, "ILLIMITY:LIBERO": 100 }), TARGETS, ORDER), []);
});

test("prelievo contanti solo per la parte mancante; conferma parziale", () => {
  const t = { ...TARGETS, CENTRO: { accepted: ["SELLA", "CONTANTI"], cashAccount: "CONTANTI", cashNeeded: 5400 } };
  assert.deepEqual(planTransfers(cells({ "CONTANTI:CENTRO": 2000, "SELLA:CENTRO": 3400 }), t, ORDER).map((p) => [p.fromAccount, p.toAccount, p.amount]),
    [["SELLA", "CONTANTI", 3400]]);
  assert.deepEqual(planTransfers(cells({ "CONTANTI:CENTRO": 5400 }), t, ORDER), []);
  const plan = planTransfers(cells({ "ILLIMITY:SCUOLA": 10000, "ILLIMITY:TASSE": 5000 }), TARGETS, ORDER);
  assert.equal(plan[0].amount, 15000);
  assert.deepEqual(applyPartial(plan[0], 12000, ["TASSE", "SCUOLA"]), { TASSE: 5000, SCUOLA: 7000 });
});

test("trasferimenti neutrali e idempotenti su input casuali", () => repeat(300, () => {
  const c: Cells = new Map();
  const envs = Object.keys(TARGETS);
  for (let i = 0; i < rnd(0, 12); i++) c.set(cellKey(ORDER[rnd(0, 4)], envs[rnd(0, envs.length - 1)]), rnd(0, 100000));
  const plan = planTransfers(c, TARGETS, ORDER);
  const n: Cells = new Map(c);
  for (const t of plan) for (const [e, a] of Object.entries(t.breakdown)) {
    n.set(cellKey(t.fromAccount, e), (n.get(cellKey(t.fromAccount, e)) ?? 0) - a);
    n.set(cellKey(t.toAccount, e), (n.get(cellKey(t.toAccount, e)) ?? 0) + a);
  }
  const byEnv = (m: Cells, env: string) => [...m].filter(([k]) => k.endsWith(`|${env}`)).reduce((a, [, v]) => a + v, 0);
  for (const e of envs) assert.equal(byEnv(n, e), byEnv(c, e));
  assert.deepEqual(planTransfers(n, TARGETS, ORDER), []);
}));

test("imposta sostitutiva e acconti", () => {
  assert.deepEqual(tx.computeTax(3_000_000, 200_000, 7800, 500), [2_340_000, 2_140_000, 107_000]);
  assert.equal(tx.computeTax(100_000, 500_000, 7800, 500)[2], 0);
  const p = tx.taxParams(2027);
  assert.deepEqual(tx.accontiStorico(5000, p), [0, 0]);
  assert.deepEqual(tx.accontiStorico(20000, p), [0, 20000]);
  assert.deepEqual(tx.accontiStorico(107000, p), [53500, 53500]);
});

test("scadenzario fiscale senza doppi conteggi", () => {
  const years = new Map([[2026, tx.taxYearData(2026, 3_000_000, { deductiblePaid: 200_000, accontiPaid: 80_000 })],
    [2027, tx.taxYearData(2027, 3_000_000, { deductiblePaid: 200_000 })]]);
  const [sched, res] = tx.buildSchedule(years, new Map(), 2027, 2027);
  const by = Object.fromEntries(sched.map((s) => [s.key, s]));
  const june27 = by["tax:2027-06-30"];
  assert.equal(june27.components["saldo:2026"], 27_000);
  assert.equal(june27.components["acconto1:2027"], 53_500);
  assert.equal(by["tax:2027-11-30"].components["acconto2:2027"], 53_500);
  assert.equal(by["tax:2028-06-30"].components["saldo:2027"], 0);
  assert.equal(53_500 + 53_500, res.get(2027)!.effectiveTax);
  const r = tx.taxForYear(tx.taxYearData(2026, 3_000_000, { deductiblePaid: 0, declaredTax: 99_000 }), tx.taxParams(2026));
  assert.ok(r.effectiveTax === 99_000 && r.estimatedTax === 117_000 && r.reliability === tx.CONFIRMED);
});

test("ENPAP: minimi, riduzioni, acconto, saldo, accantonamento", () => {
  let r = pe.computeYear(pe.pensionYearData(2027, 500_000), pe.defaultParams(2027));
  assert.equal(r.soggPct, 46_800); assert.equal(r.soggettivo, 85_600);
  r = pe.computeYear(pe.pensionYearData(2027, 500_000, { reduction: pe.RED_NEW }), pe.defaultParams(2027));
  assert.equal(r.soggettivo, 46_800);
  assert.equal(pe.computeYear(pe.pensionYearData(2027, 100_000, { reduction: pe.RED_NEW }), pe.defaultParams(2027)).soggettivo, 28_600);
  const years = new Map([[2025, pe.pensionYearData(2025, 3_000_000)], [2026, pe.pensionYearData(2026, 3_500_000)]]);
  const [sched, res] = pe.buildPensionSchedule(years, new Map(), 2026, 2026);
  const acc = sched.find((s) => s.kind === "acconto" && s.year === 2026)!;
  assert.equal(acc.due, "2027-03-01");
  const sogg25 = mulBp(mulBp(3_000_000, 7800), 1000);
  assert.equal(res.get(2025)!.soggettivo, sogg25);
  assert.equal(acc.components.soggettivo, mulBp(sogg25, 7000));
  assert.equal(res.get(2026)!.soggettivo, mulBp(mulBp(3_500_000, 7800), 1100));
  const saldo = sched.find((s) => s.kind === "saldo")!;
  assert.equal(saldo.due, "2027-10-01");
  assert.equal(tx.dueAmount(saldo), pe.pTotal(res.get(2026)!) - tx.dueAmount(acc));
  const t = pe.pensionAccruedTarget(new Map([[2027, pe.pensionYearData(2027, 1_000_000, { integrDue: 40_000 })]]), new Map(), new Map());
  assert.equal(t, mulBp(mulBp(1_000_000, 7800), 1200) + 40_000);
});

test("pareggio con mese tipo", () => {
  const [n1, n2, n3] = fc.breakEvenMix([5769, 0], [[4, 5000, 0], [1, 22115, 6960]], 101500, 2000, 0);
  assert.equal(n1, Math.ceil((101500 - 20000 - 15155) / 5769));
  assert.ok(n2 > n1 && n3 === n2);
  assert.deepEqual(fc.breakEvenMix([5769, 0], [[100, 5000, 0]], 101500, 0, 0), [0, 0, 0]);
});
