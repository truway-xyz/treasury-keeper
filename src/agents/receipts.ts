import { canonical, sha256Hex } from "./logbook.js";
import { verifyNit } from "./nit.js";

/**
 * Receipts agent: the decision engine.
 *
 * Pure and storage-free, so any app can run it: Truway's API calls it with
 * data from its database and the ledger; this service's own HTTP endpoint
 * calls it with data from the request and the ledger.
 *
 *   1. deterministic checks (receipt, budget line, currency, remaining budget
 *      on the ledger, duplicate receipt, invoice amount, NIT check digit, date);
 *   2. a model judgement on what rules cannot see: does this purchase serve
 *      this budget line? (any `Judge`, Gemini by default);
 *   3. a decision: `propose` only when no check fails and the model says
 *      "consistent"; `flag` with reasons otherwise; `hold` when the model is
 *      unavailable, so a person decides.
 *
 * The agent never approves: that is enforced by the contract, not here.
 */

export interface Invoice {
  vendor?: string | null;
  amount?: number | null;
  currency?: string | null;
  invoiceDate?: string | null;
  invoiceNumber?: string | null;
  taxId?: string | null;
}

export interface ReceiptCase {
  expense: {
    id: string;
    reference?: string | null;
    amount: number;
    currency: string;
    concept?: string | null;
    category?: string | null;
    beneficiary?: string | null;
    taxId?: string | null;
    invoiceDate?: string | null;
    receiptHash?: string | null;
  };
  /** The budget line the expense is charged to, or null if none is approved. */
  line: { name: string; chart: string; account: string; accountName?: string | null; currency: string } | null;
  /** Budget left on the line, read from the ledger; null if it could not be read. */
  remaining: number | null;
  /** Reference of another expense that already used the same receipt. */
  duplicateOf?: string | null;
  invoice?: Invoice | null;
  program?: string | null;
}

export interface Check {
  id: string;
  /** null: could not be checked. */
  pass: boolean | null;
  /** A failed hard check stops the agent from proposing, whatever the model says. */
  hard: boolean;
  detail: string;
}

export interface Judgement {
  verdict: "consistent" | "doubtful" | "inconsistent";
  reasons: string[];
  suggestedAccount: string | null;
  risk: number;
}

export type Judge = (input: JudgeInput) => Promise<Judgement | null>;
export type JudgeInput = Omit<ReceiptCase, "remaining" | "duplicateOf"> & { checks: Omit<Check, "hard">[] };
export type Decision = "propose" | "flag" | "hold";

export interface Review {
  decision: Decision;
  summary: string;
  checks: Check[];
  judgement: Judgement | null;
  model: string | null;
  /** The exact object that was hashed: publish it next to the hash. */
  entry: Record<string, unknown>;
  logbookHash: string;
}

const AMOUNT_TOLERANCE = 0.01;
const MAX_INVOICE_AGE_DAYS = 120;

export type Locale = "en" | "es";

/** Check details are shown to approvers, so they come in their language. */
const MSG = {
  en: {
    num: (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 }),
    receipt: (ok: boolean) => (ok ? "Receipt attached" : "No receipt"),
    line: (l: { name: string; chart: string; account: string } | null) => (l ? `Line "${l.name}" (${l.chart} ${l.account})` : "No approved budget line"),
    currency: (e: string, l: string) => `Expense in ${e}, line in ${l}`,
    left: (r: string | null, cur: string, amt: string) => (r === null ? "Could not read the line balance" : `Line balance ${r} ${cur}; expense ${amt}`),
    dup: (d: string | null | undefined) => (d ? `Same receipt already used in ${d}` : "Receipt not used before"),
    invoice: (i: string | null, d: string) => (i === null ? "Invoice total not read" : `Invoice ${i}; declared ${d}`),
    nit: (valid: boolean | null, n: string | null) => (valid === null ? "No NIT check digit to verify" : valid ? `NIT ${n} valid` : `Check digit of ${n} does not match`),
    noDate: "Invoice has no date",
    future: (d: string) => `Future date (${d})`,
    dated: (d: string, days: number) => `Invoice dated ${d} (${days} days)`,
    allPassed: (n: number) => `All ${n} checks passed.`,
    hold: (failed: string) => `No model judgement right now${failed ? `; ${failed}` : ""}. Left to a person.`,
  },
  es: {
    num: (n: number) => n.toLocaleString("es-CO", { maximumFractionDigits: 2 }),
    receipt: (ok: boolean) => (ok ? "Soporte adjunto" : "El gasto no tiene soporte"),
    line: (l: { name: string; chart: string; account: string } | null) => (l ? `Rubro "${l.name}" (${l.chart} ${l.account})` : "No hay un rubro aprobado para este gasto"),
    currency: (e: string, l: string) => `Gasto en ${e}, rubro en ${l}`,
    left: (r: string | null, cur: string, amt: string) => (r === null ? "No se pudo leer el saldo del rubro" : `Saldo del rubro: ${r} ${cur}; gasto: ${amt}`),
    dup: (d: string | null | undefined) => (d ? `El mismo soporte ya se usó en ${d}` : "Soporte no usado antes"),
    invoice: (i: string | null, d: string) => (i === null ? "No se leyó el total de la factura" : `Factura: ${i}; declarado: ${d}`),
    nit: (valid: boolean | null, n: string | null) => (valid === null ? "NIT sin dígito de verificación para comprobar" : valid ? `NIT ${n} válido` : `El dígito de verificación de ${n} no corresponde`),
    noDate: "Factura sin fecha",
    future: (d: string) => `Fecha futura (${d})`,
    dated: (d: string, days: number) => `Factura del ${d} (${days} días)`,
    allPassed: (n: number) => `Las ${n} revisiones pasaron.`,
    hold: (failed: string) => `Sin juicio del modelo por ahora${failed ? `; ${failed}` : ""}. Queda para una persona.`,
  },
} as const;

export function runChecks(c: ReceiptCase, now = Date.now(), locale: Locale = "en"): Check[] {
  const m = MSG[locale];
  const { expense: e, line } = c;
  const checks: Check[] = [
    { id: "receipt_attached", hard: true, pass: !!e.receiptHash, detail: m.receipt(!!e.receiptHash) },
    { id: "budget_line", hard: true, pass: !!line, detail: m.line(line) },
  ];
  if (line) {
    checks.push({ id: "currency", hard: true, pass: line.currency === e.currency, detail: m.currency(e.currency, line.currency) });
    checks.push({
      id: "budget_left",
      hard: true,
      pass: c.remaining === null ? null : c.remaining >= e.amount,
      detail: m.left(c.remaining === null ? null : m.num(c.remaining), line.currency, m.num(e.amount)),
    });
  }
  checks.push({ id: "duplicate_receipt", hard: true, pass: e.receiptHash ? !c.duplicateOf : null, detail: m.dup(c.duplicateOf) });
  const invAmount = c.invoice?.amount ?? null;
  checks.push({
    id: "amount_matches_invoice",
    hard: false,
    pass: invAmount === null ? null : Math.abs(invAmount - e.amount) <= Math.max(0.01, e.amount * AMOUNT_TOLERANCE),
    detail: m.invoice(invAmount === null ? null : m.num(invAmount), m.num(e.amount)),
  });
  const nit = verifyNit(e.taxId ?? c.invoice?.taxId ?? null);
  checks.push({ id: "nit_check_digit", hard: false, pass: nit.valid, detail: m.nit(nit.valid, nit.normalized) });
  const date = e.invoiceDate ?? c.invoice?.invoiceDate ?? null;
  let pass: boolean | null = null;
  let detail: string = m.noDate;
  if (date) {
    const age = (now - new Date(date).getTime()) / 86_400_000;
    pass = age >= -1 && age <= MAX_INVOICE_AGE_DAYS;
    detail = age < -1 ? m.future(String(date).slice(0, 10)) : m.dated(String(date).slice(0, 10), Math.round(age));
  }
  checks.push({ id: "invoice_date", hard: false, pass, detail });
  return checks;
}

export function decide(checks: Check[], j: Judgement | null): Decision {
  if (checks.some((c) => c.hard && c.pass === false)) return "flag";
  if (j === null) return "hold";
  if (checks.some((c) => !c.hard && c.pass === false) || j.verdict !== "consistent") return "flag";
  return "propose";
}

function summarize(decision: Decision, checks: Check[], j: Judgement | null, locale: Locale): string {
  const failed = checks.filter((c) => c.pass === false).map((c) => c.detail);
  if (decision === "propose") return [MSG[locale].allPassed(checks.filter((c) => c.pass).length), j?.reasons[0]].filter(Boolean).join(" ");
  if (decision === "hold") return MSG[locale].hold(failed.join("; "));
  return [...failed, ...(j && j.verdict !== "consistent" ? j.reasons : [])].join(" · ");
}

export async function reviewReceipt(
  c: ReceiptCase,
  opts: { judge?: Judge; model?: string | null; agentKey?: string | null; organization?: string; now?: number; locale?: Locale } = {},
): Promise<Review> {
  const now = opts.now ?? Date.now();
  const locale = opts.locale ?? "en";
  const checks = runChecks(c, now, locale);
  let judgement: Judgement | null = null;
  if (c.line && opts.judge) {
    const { remaining: _r, duplicateOf: _d, ...rest } = c;
    judgement = await opts.judge({ ...rest, checks: checks.map(({ id, pass, detail }) => ({ id, pass, detail })) }).catch(() => null);
  }
  const decision = decide(checks, judgement);
  const model = judgement ? (opts.model ?? null) : null;
  const entry = {
    v: 1,
    agent: "receipts",
    agentKey: opts.agentKey ?? null,
    organization: opts.organization ?? null,
    expense: { id: c.expense.id, reference: c.expense.reference ?? null, receipt: c.expense.receiptHash ?? null },
    model,
    checks,
    judgement,
    decision,
    at: new Date(now).toISOString(),
  };
  return { decision, summary: summarize(decision, checks, judgement, locale), checks, judgement, model, entry, logbookHash: sha256Hex(canonical(entry)) };
}
