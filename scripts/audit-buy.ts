// An outside agent buys an audit report: first without paying (402), then paying over x402.
// Usage: pnpm tsx scripts/audit-buy.ts [project-hex]
import { auditBuyer } from "../src/buyer.js";

const api = process.env.API ?? "http://127.0.0.1:8787";
const buyer = auditBuyer({ api, identity: process.env.BUYER_IDENTITY ?? "truway-buyer" });
const { projects, report } = await buyer.projects();
const project = process.argv[2] ?? projects.at(-1)!;
console.log(`▸ project ${project}\n  price ${report?.price} to ${report?.payTo}`);

const q = await buyer.quote(project);
const req = q.requirements?.accepts?.[0];
console.log(`▸ 1. request without payment → HTTP ${q.status}`);
if (req) console.log(`  asks for ${req.amount} (base units) of ${req.asset} on ${req.network}, pay to ${req.payTo}`);

const r = await buyer.buy(project);
const a = r.report as { findings: { severity: string; code: string; detail: string }[]; lines: unknown[]; expenses: unknown[]; agentRuns: unknown[]; keeperRuns: unknown[]; reserve: { earned: string; refunded: string }; treasury: { inSync: boolean } };
console.log(`▸ 2. paid over x402 → report received`);
console.log(`  settled  : ${r.settlement?.success} tx ${r.settlement?.transaction} (${r.settlement?.network})`);
console.log(`  seal     : ${r.reportHash} ${r.sealVerified ? "verified" : "MISMATCH"}`);
console.log(`  contents : ${a.lines.length} lines, ${a.expenses.length} ledger expenses, ${a.agentRuns.length} receipt reviews, ${a.keeperRuns.length} keeper runs, returns earned ${a.reserve.earned} / refunded ${a.reserve.refunded}, code in sync with artifact: ${a.treasury.inSync}`);
for (const f of a.findings) console.log(`  finding  : [${f.severity}] ${f.code}: ${f.detail}`);
