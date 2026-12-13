import { describe, expect, it } from "vitest";
import { planYield, type FundState, type YieldPolicy } from "../src/agents/yield.js";

const U = 10_000_000n; // one unit in stroops
const policy: YieldPolicy = { bufferBps: 1_000, minMove: 10n * U, harvestMin: 5n * U, refundTo: "GFUNDER" };
const base: FundState = { liquid: 1_000n * U, committed: 400n * U, principal: 0n, value: 0n, yieldHeld: 0n, capBps: 8_000 };

describe("yield keeper", () => {
  it("invests only what is above committed lines plus the buffer", () => {
    const { steps, basis } = planYield(base, policy);
    expect(basis.needed).toBe((440n * U).toString());
    expect(steps).toEqual([{ kind: "invest", amount: 560n * U, why: expect.any(String) }]);
  });

  it("respects the vault cap", () => {
    const { steps } = planYield({ ...base, committed: 0n, capBps: 3_000 }, policy);
    expect(steps).toEqual([{ kind: "invest", amount: 300n * U, why: expect.any(String) }]);
  });

  it("does nothing with a vault that is not allowed", () => {
    expect(planYield({ ...base, capBps: 0 }, policy).steps).toEqual([]);
  });

  it("brings money back when committed lines are not covered, and does not invest", () => {
    const s = { ...base, liquid: 100n * U, principal: 500n * U, value: 510n * U };
    const { steps } = planYield(s, policy);
    expect(steps[0]).toEqual({ kind: "divest", amount: 340n * U, why: expect.stringContaining("not covered") });
    expect(steps.some((x) => x.kind === "invest")).toBe(false);
  });

  it("harvests with a full exit, so the whole gain is booked as returns", () => {
    const s = { ...base, liquid: 440n * U, principal: 560n * U, value: 572n * U };
    expect(planYield(s, policy).steps).toEqual([{ kind: "divest", amount: 572n * U, why: expect.stringContaining("harvest") }]);
  });

  it("recommends returning realised returns to the funder, then reinvests", () => {
    const s = { ...base, liquid: 1_000n * U, principal: 0n, value: 0n, yieldHeld: 12n * U };
    expect(planYield(s, policy).steps).toEqual([
      { kind: "refund", amount: 12n * U, to: "GFUNDER", why: expect.any(String) },
      { kind: "invest", amount: 560n * U, why: expect.any(String) },
    ]);
  });

  it("holds returns when no funder account is set", () => {
    const s = { ...base, yieldHeld: 12n * U };
    expect(planYield(s, { ...policy, refundTo: null }).steps.map((x) => x.kind)).toEqual(["invest"]);
  });

  it("ignores moves too small to be worth a transaction", () => {
    expect(planYield({ ...base, liquid: 445n * U }, policy).steps).toEqual([]);
  });
});
