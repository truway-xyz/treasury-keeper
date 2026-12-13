import { describe, expect, it } from "vitest";
import { nativeToScVal, rpc } from "@stellar/stellar-sdk";
import { amount, bytes32, toAction } from "../src/actions.js";
import { openDb } from "../src/db.js";
import { Indexer, cursorLedger } from "../src/indexer.js";
import { contractError, Relayer } from "../src/relayer.js";
import { PermanentError, isTransient, withRetry } from "../src/retry.js";

const noSleep = async () => {};

describe("retry policy", () => {
  it("retries transient failures and then succeeds", async () => {
    let calls = 0;
    const out = await withRetry(async () => {
      if (++calls < 3) throw new Error("fetch failed: ECONNRESET");
      return "ok";
    }, { sleep: noSleep });
    expect(out).toBe("ok");
    expect(calls).toBe(3);
  });

  it("never retries a contract rejection", async () => {
    let calls = 0;
    await expect(withRetry(async () => {
      calls++;
      throw contractError("HostError: Error(Contract, #13)")!;
    }, { sleep: noSleep })).rejects.toThrow("ReceiptAlreadyUsed");
    expect(calls).toBe(1);
  });

  it("classifies errors", () => {
    expect(isTransient(new Error("TRY_AGAIN_LATER"))).toBe(true);
    expect(isTransient(new Error("503 Service Unavailable"))).toBe(true);
    expect(isTransient(new PermanentError("timeout"))).toBe(false);
    expect(isTransient(new Error("Error(Contract, #5)"))).toBe(false);
  });
});

describe("actions", () => {
  it("hashes labels and keeps hex ids", () => {
    const hex = "ab".repeat(32);
    expect(bytes32(hex, "x").toString("hex")).toBe(hex);
    expect(bytes32("SGP Cundinamarca", "x")).toHaveLength(32);
  });
  it("refuses floats for money", () => {
    expect(() => amount(1.5)).toThrow(TypeError);
    expect(amount("50000000000")).toBe(50000000000n);
  });
  it("builds the Upgrade variant", () => {
    expect(toAction({ type: "Upgrade", wasmHash: "cd".repeat(32) }).tag).toBe("Upgrade");
  });
});

describe("indexer storage", () => {
  const fakeEvent = (id: string): rpc.Api.EventResponse =>
    ({
      id,
      type: "contract",
      ledger: 100,
      ledgerClosedAt: "2026-12-13T00:00:00Z",
      transactionIndex: 1,
      operationIndex: 0,
      inSuccessfulContractCall: undefined as unknown as boolean,
      txHash: "aa".repeat(32),
      topic: [nativeToScVal("budget_set", { type: "symbol" })],
      value: nativeToScVal({ budget: 10n }, { type: { budget: ["symbol", "i128"] } }),
    }) as rpc.Api.EventResponse;

  it("replaying a page never duplicates events", () => {
    const db = openDb(":memory:");
    const ix = new Indexer(db, {} as rpc.Server, {} as never, { intervalMs: 1, contracts: [] });
    const page = [fakeEvent("1-0"), fakeEvent("2-0")];
    expect(ix.store("C1", page, "c1", 100)).toHaveLength(2);
    expect(ix.store("C1", page, "c1", 100)).toHaveLength(0);
    expect(db.prepare("SELECT COUNT(*) AS n FROM events").get()).toEqual({ n: 2 });
  });

  it("reads the ledger out of an RPC cursor", () => {
    expect(cursorLedger("0026535738178797567-4294967295")).toBe(6178332);
  });
});

describe("relayer idempotency key", () => {
  it("binds a key to its body and signer", () => {
    const base = { contract: "budget_treasury", method: "approve", args: { id: 1n }, signer: { publicKey: "G1" } };
    expect(Relayer.requestHash(base)).toBe(Relayer.requestHash({ ...base }));
    expect(Relayer.requestHash(base)).not.toBe(Relayer.requestHash({ ...base, args: { id: 2n } }));
    expect(Relayer.requestHash(base)).not.toBe(Relayer.requestHash({ ...base, signer: { publicKey: "G2" } }));
  });
});

describe("v0.5 actions", () => {
  it("builds agent, vault, invest and refund actions", async () => {
    const { toAction } = await import("../src/actions.js");
    const g = "GBQMPOJN3ZNRVUJYYVIMGT437TS5T7LE33XLMAUTTGIBI7XFHPIKCEMX";
    expect(toAction({ type: "SetAgent", agent: g, allowed: ["expense"], dailyCap: 20 }).values[0]).toMatchObject({ policy: { daily_cap: 20 } });
    expect(toAction({ type: "AllowVault", vault: "C1", maxBps: 3000 }).values[0]).toMatchObject({ max_bps: 3000 });
    expect(toAction({ type: "Invest", project: "p", source: "s", vault: "C1", amount: "10" }).tag).toBe("Invest");
    expect(() => toAction({ type: "AllowVault", vault: "C1", maxBps: 20000 })).toThrow(TypeError);
    expect(() => toAction({ type: "SetAgent", agent: g, allowed: "expense", dailyCap: 1 })).toThrow(TypeError);
  });
});
