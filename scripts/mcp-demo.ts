// Drives the MCP server the way an AI agent would: list tools, look, then buy a report.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const client = new Client({ name: "demo-agent", version: "1.0.0" });
await client.connect(new StdioClientTransport({ command: "pnpm", args: ["-s", "mcp"], env: { ...process.env } as Record<string, string> }));
const tools = await client.listTools();
console.log("▸ tools:", tools.tools.map((t) => t.name).join(", "));
const call = async (name: string, args: Record<string, unknown> = {}) =>
  JSON.parse((await client.callTool({ name, arguments: args })).content[0].text);
const { projects, report } = await call("list_projects");
console.log(`▸ list_projects: ${projects.length} projects, report price ${report.price}`);
const project = projects.at(-1);
const q = await call("quote_audit", { project });
console.log(`▸ quote_audit: HTTP ${q.status}, ${q.requirements.accepts[0].amount} base units to ${q.requirements.accepts[0].payTo}`);
const r = await call("buy_audit_report", { project });
console.log(`▸ buy_audit_report: paid tx ${r.settlement.transaction}, seal ${r.reportHash.slice(0, 16)}… ${r.sealVerified ? "verified" : "MISMATCH"}`);
console.log(`  keeper runs in report: ${r.report.keeperRuns.length}; returns earned ${r.report.reserve.earned}, refunded ${r.report.reserve.refunded}; findings: ${r.report.findings.map((f: { code: string }) => f.code).join(", ") || "none"}`);
await client.close();
