import { describe, expect, it } from "vitest";
import { canonical, sha256Hex } from "../src/agents/logbook.js";
import { nitCheckDigit, verifyNit } from "../src/agents/nit.js";
import { decide, reviewReceipt, type Judgement, type ReceiptCase } from "../src/agents/receipts.js";
import { parseJudgement } from "../src/agents/gemini.js";

const base: ReceiptCase = {
  expense: { id: "tx1", reference: "PAY-1", amount: 30000, currency: "COP", concept: "Bus passes", taxId: "800197268-4", receiptHash: "ab".repeat(32), invoiceDate: "2026-12-01" },
  line: { name: "Transport", chart: "CO_PUC", account: "5155", currency: "COP" },
  remaining: 38000,
  invoice: { amount: 30000 },
};
const ok: Judgement = { verdict: "consistent", reasons: ["Fits transport"], suggestedAccount: null, risk: 0.1 };
const now = Date.parse("2026-12-13T00:00:00Z");

describe("NIT and logbook", () => {
  it("verifies DIAN check digits", () => {
    expect(nitCheckDigit("800197268")).toBe(4);
    expect(verifyNit("800.197.268-4").valid).toBe(true);
    expect(verifyNit("900123456-1").valid).toBe(false);
    expect(verifyNit("900123456").valid).toBeNull();
  });
  it("hashes canonical JSON independent of key order", () => {
    expect(sha256Hex(canonical({ a: 1, b: [2, { d: 1, c: 0 }] }))).toBe(sha256Hex(canonical({ b: [2, { c: 0, d: 1 }], a: 1 })));
  });
});

describe("receipts agent", () => {
  it("proposes only when every check passes and the model agrees", async () => {
    const r = await reviewReceipt(base, { judge: async () => ok, model: "m", now });
    expect(r.decision).toBe("propose");
    expect(r.logbookHash).toBe(sha256Hex(canonical(r.entry)));
  });
  it("flags an expense above the on-chain balance even if the model agrees", async () => {
    const r = await reviewReceipt({ ...base, remaining: 1000 }, { judge: async () => ok, now });
    expect(r.decision).toBe("flag");
    expect(r.checks.find((c) => c.id === "budget_left")?.pass).toBe(false);
  });
  it("flags what the model finds inconsistent", async () => {
    const r = await reviewReceipt(base, { judge: async () => ({ ...ok, verdict: "inconsistent", reasons: ["Liquor is not transport"] }), now });
    expect(r.decision).toBe("flag");
    expect(r.summary).toContain("Liquor");
  });
  it("holds for a person when the model is down", async () => {
    const r = await reviewReceipt(base, { judge: async () => { throw new Error("503"); }, now });
    expect(r.decision).toBe("hold");
  });
  it("flags a reused receipt", () => {
    expect(decide([{ id: "duplicate_receipt", hard: true, pass: false, detail: "" }], ok)).toBe("flag");
  });
  it("rejects malformed model output", () => {
    expect(parseJudgement("{\"verdict\":\"maybe\"}")).toBeNull();
    expect(parseJudgement("not json")).toBeNull();
    expect(parseJudgement("{\"verdict\":\"doubtful\",\"reasons\":[],\"risk\":7}")?.risk).toBe(1);
  });
});

describe("receipts engine in Spanish", () => {
  it("writes check details for Colombian approvers", async () => {
    const r = await reviewReceipt(
      {
        expense: { id: "x", amount: 20000, currency: "COP", receiptHash: "ab", taxId: "900123456-1" },
        line: { name: "Transporte", chart: "CO_PUC", account: "5155", currency: "COP" },
        remaining: 38000,
      },
      { locale: "es", now: Date.parse("2026-12-13") },
    );
    expect(r.checks.find((c) => c.id === "budget_left")?.detail).toBe("Saldo del rubro: 38.000 COP; gasto: 20.000");
    expect(r.checks.find((c) => c.id === "nit_check_digit")?.detail).toMatch(/no corresponde/);
    expect(r.decision).toBe("hold"); // no model judgement: a person decides
    expect(r.summary).toMatch(/Queda para una persona/);
  });
});
