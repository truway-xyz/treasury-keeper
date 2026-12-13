/**
 * Yield keeper: a pure planner for one fund (project + source) of a treasury.
 *
 * Public money has two jobs that pull against each other: it must be there
 * when a budget line is paid, and it should not sit idle for months. The
 * keeper keeps every approved-but-unpaid budget line covered in cash, plus a
 * buffer, and moves only what is left into an allowed SEP-56 vault. Returns
 * go back to the funder, never to the operator.
 *
 * What the agent may do alone and what needs people is decided by the
 * contract, not by this code:
 *  - invest:  a proposal; a human approver must sign it.
 *  - divest:  direct call; money can only come back into the treasury.
 *  - refund:  admin only. The agent records it as a recommendation; an admin
 *             proposes it and a second person approves.
 *
 * All amounts are in stroops (7 decimals), as bigint.
 */

export type FundState = {
  /** Cash of this source held by the treasury. */
  liquid: bigint;
  /** Approved budget not yet paid, over every line funded by this source. */
  committed: bigint;
  /** Position in the vault: principal put in, and what it is worth now. */
  principal: bigint;
  value: bigint;
  /** Returns already realised and still held by the treasury. */
  yieldHeld: bigint;
  /** Most of the fund (liquid + principal) allowed in this vault, in bps. 0 = not allowed. */
  capBps: number;
};

export type YieldPolicy = {
  /** Cash kept above what is committed, in bps of committed. */
  bufferBps: number;
  /** Smallest move worth a transaction. */
  minMove: bigint;
  /** Harvest returns once the gain reaches this amount. */
  harvestMin: bigint;
  /** Where returns go back to (the funder's account). Empty: hold them. */
  refundTo: string | null;
};

export type Step =
  | { kind: "divest"; amount: bigint; why: string }
  | { kind: "invest"; amount: bigint; why: string }
  | { kind: "refund"; amount: bigint; to: string; why: string };

export type YieldPlan = {
  steps: Step[];
  /** Figures behind the decision, kept in the logbook. */
  basis: { needed: string; idle: string; room: string; gain: string };
};

const max = (a: bigint, b: bigint) => (a > b ? a : b);
const min = (a: bigint, b: bigint) => (a < b ? a : b);

export function planYield(s: FundState, p: YieldPolicy): YieldPlan {
  const steps: Step[] = [];
  const needed = s.committed + (s.committed * BigInt(p.bufferBps)) / 10_000n;
  const gain = max(0n, s.value - s.principal);

  // 1. Liquidity first: if committed payments are not covered, bring money back.
  const shortfall = needed - s.liquid;
  if (shortfall > 0n && s.value > 0n) {
    const amount = min(shortfall, s.value);
    steps.push({ kind: "divest", amount, why: "committed budget lines are not covered by cash" });
  } else if (gain >= p.harvestMin && gain > 0n) {
    // 2. Harvest. budget-treasury books returns in proportion to the share of
    // the position taken out, so only a full exit realises the whole gain.
    // The principal comes back as cash and is reinvested on the next run.
    steps.push({ kind: "divest", amount: s.value, why: "harvest: a full exit books the whole gain as returns" });
  }

  // 3. Realised returns belong to the funder. Only an admin may propose the
  // refund, so the agent records it as a recommendation.
  if (p.refundTo && s.yieldHeld >= p.harvestMin) {
    steps.push({ kind: "refund", amount: s.yieldHeld, to: p.refundTo, why: "realised returns go back to the funder" });
  }

  // 4. Invest what is idle, within the vault cap. Never in the same run as a shortfall.
  const idle = s.liquid - needed;
  const held = s.liquid + s.principal;
  const room = s.capBps > 0 ? (held * BigInt(s.capBps)) / 10_000n - s.principal : 0n;
  const exiting = steps.some((x) => x.kind === "divest");
  if (shortfall <= 0n && s.capBps > 0 && !exiting) {
    const amount = min(idle, room);
    if (amount >= p.minMove) steps.push({ kind: "invest", amount, why: "cash above committed lines and buffer" });
  }

  return {
    steps,
    basis: { needed: needed.toString(), idle: max(0n, idle).toString(), room: max(0n, room).toString(), gain: gain.toString() },
  };
}
