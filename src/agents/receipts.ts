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

export function runChecks(c: ReceiptCase, now = Date.now()): Check[] {
  const { expense: e, line } = c;
  const checks: Check[] = [
    { id: "receipt_attached", hard: true, pass: !!e.receiptHash, detail: e.receiptHash ? "Receipt attached" : "No receipt" },
    { id: "budget_line", hard: true, pass: !!line, detail: line ? `Line "${line.name}" (${line.chart} ${line.account})` : "No approved budget line" },
  ];
  if (line) {
    checks.push({ id: "currency", hard: true, pass: line.currency === e.currency, detail: `Expense in ${e.currency}, line in ${line.currency}` });
    checks.push({
      id: "budget_left",
      hard: true,
      pass: c.remaining === null ? null : c.remaining >= e.amount,
      detail: c.remaining === null ? "Could not read the line balance from the ledger" : `On-chain balance ${c.remaining} ${line.currency}; expense ${e.amount}`,
    });
  }
  checks.push({
    id: "duplicate_receipt",
    hard: true,
    pass: e.receiptHash ? !c.duplicateOf : null,
    detail: c.duplicateOf ? `Same receipt already used in ${c.duplicateOf}` : "Receipt not used before",
  });
  const invAmount = c.invoice?.amount ?? null;
  checks.push({
    id: "amount_matches_invoice",
    hard: false,
    pass: invAmount === null ? null : Math.abs(invAmount - e.amount) <= Math.max(0.01, e.amount * AMOUNT_TOLERANCE),
    detail: invAmount === null ? "Invoice total not read" : `Invoice ${invAmount}; declared ${e.amount}`,
  });
  const nit = verifyNit(e.taxId ?? c.invoice?.taxId ?? null);
  checks.push({
    id: "nit_check_digit",
    hard: false,
    pass: nit.valid,
    detail: nit.valid === null ? "No NIT check digit to verify" : nit.valid ? `NIT ${nit.normalized} valid` : `Check digit of ${nit.normalized} does not match`,
  });
  const date = e.invoiceDate ?? c.invoice?.invoiceDate ?? null;
  let pass: boolean | null = null;
  let detail = "Invoice has no date";
  if (date) {
    const age = (now - new Date(date).getTime()) / 86_400_000;
    pass = age >= -1 && age <= MAX_INVOICE_AGE_DAYS;
    detail = age < -1 ? `Future date (${String(date).slice(0, 10)})` : `Invoice dated ${String(date).slice(0, 10)} (${Math.round(age)} days)`;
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

function summarize(decision: Decision, checks: Check[], j: Judgement | null): string {
  const failed = checks.filter((c) => c.pass === false).map((c) => c.detail);
  if (decision === "propose") return [`All ${checks.filter((c) => c.pass).length} checks passed.`, j?.reasons[0]].filter(Boolean).join(" ");
  if (decision === "hold") return `No model judgement right now${failed.length ? `; ${failed.join("; ")}` : ""}. Left to a person.`;
  return [...failed, ...(j && j.verdict !== "consistent" ? j.reasons : [])].join(" · ");
}

export async function reviewReceipt(
  c: ReceiptCase,
  opts: { judge?: Judge; model?: string | null; agentKey?: string | null; organization?: string; now?: number } = {},
): Promise<Review> {
  const now = opts.now ?? Date.now();
  const checks = runChecks(c, now);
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
  return { decision, summary: summarize(decision, checks, judgement), checks, judgement, model, entry, logbookHash: sha256Hex(canonical(entry)) };
}
