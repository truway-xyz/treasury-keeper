import { createHash } from "node:crypto";

/**
 * Friendly JSON in, contract types out.
 *
 * 32-byte identifiers (project, budget line, funding source, receipt, payment
 * reference) accept either 64 hex characters or a human label, which is hashed
 * with SHA-256. Amounts are integers in the token's base unit (USDC has 7
 * decimals: 1 USDC = "10000000") so no float ever touches money.
 */
export function bytes32(v: unknown, field: string): Buffer {
  if (typeof v !== "string" || v.length === 0) throw new TypeError(`${field} is required`);
  if (/^[0-9a-f]{64}$/i.test(v)) return Buffer.from(v, "hex");
  return createHash("sha256").update(v, "utf8").digest();
}

export function amount(v: unknown, field = "amount"): bigint {
  if (typeof v === "number" && Number.isSafeInteger(v)) return BigInt(v);
  if (typeof v === "string" && /^-?\d+$/.test(v)) return BigInt(v);
  throw new TypeError(`${field} must be an integer in base units (string)`);
}

const str = (v: unknown, field: string): string => {
  if (typeof v !== "string" || !v) throw new TypeError(`${field} is required`);
  return v;
};

type In = Record<string, unknown>;

/** Builds the `Action` enum value that budget-treasury's `propose` expects. */
export function toAction(input: In): { tag: string; values: unknown[] } {
  const type = str(input.type, "action.type");
  switch (type) {
    case "SetBudget":
      return {
        tag: type,
        values: [{
          project: bytes32(input.project, "project"),
          line: bytes32(input.line, "line"),
          source: bytes32(input.source, "source"),
          chart: str(input.chart, "chart"),
          account: str(input.account, "account"),
          currency: str(input.currency, "currency"),
          amount: amount(input.amount),
        }],
      };
    case "RecordExpense":
      return {
        tag: type,
        values: [{
          project: bytes32(input.project, "project"),
          line: bytes32(input.line, "line"),
          source: bytes32(input.source, "source"),
          amount: amount(input.amount),
          chart: str(input.chart, "chart"),
          account: str(input.account, "account"),
          receipt_hash: bytes32(input.receipt, "receipt"),
          payment_ref: bytes32(input.paymentRef, "paymentRef"),
          payee_ref: bytes32(input.payeeRef, "payeeRef"),
        }],
      };
    case "Pay":
      return {
        tag: type,
        values: [{
          project: bytes32(input.project, "project"),
          line: bytes32(input.line, "line"),
          source: bytes32(input.source, "source"),
          to: str(input.to, "to"),
          amount: amount(input.amount),
          chart: str(input.chart, "chart"),
          account: str(input.account, "account"),
          receipt_hash: bytes32(input.receipt, "receipt"),
          reference: bytes32(input.reference, "reference"),
        }],
      };
    case "SetAgent": {
      const allowed = input.allowed;
      if (!Array.isArray(allowed) || allowed.some((a) => typeof a !== "string")) {
        throw new TypeError("allowed must be a list of action names, e.g. [\"expense\"]");
      }
      const dailyCap = Number(input.dailyCap);
      if (!Number.isInteger(dailyCap) || dailyCap < 1) throw new TypeError("dailyCap must be a positive integer");
      return { tag: type, values: [{ agent: str(input.agent, "agent"), policy: { allowed, daily_cap: dailyCap } }] };
    }
    case "AllowVault": {
      const maxBps = Number(input.maxBps);
      if (!Number.isInteger(maxBps) || maxBps < 0 || maxBps > 10_000) throw new TypeError("maxBps must be 0..10000");
      return { tag: type, values: [{ vault: str(input.vault, "vault"), max_bps: maxBps }] };
    }
    case "Invest":
      return {
        tag: type,
        values: [{
          project: bytes32(input.project, "project"),
          source: bytes32(input.source, "source"),
          vault: str(input.vault, "vault"),
          amount: amount(input.amount),
        }],
      };
    case "RefundYield":
      return {
        tag: type,
        values: [{
          project: bytes32(input.project, "project"),
          source: bytes32(input.source, "source"),
          to: str(input.to, "to"),
          amount: amount(input.amount),
          reference: bytes32(input.reference, "reference"),
        }],
      };
    case "Upgrade":
      return { tag: type, values: [bytes32(input.wasmHash, "wasmHash")] };
    default:
      throw new TypeError(`Unknown action type "${type}"`);
  }
}
