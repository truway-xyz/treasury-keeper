/**
 * MCP server for treasury-keeper: lets any AI agent (Claude, an IDE agent, a
 * newsroom bot) inspect a public treasury and buy a sealed audit report,
 * paying per report over x402. Talks to a running service over HTTP, so it
 * holds no contract keys; the only key it uses is the buyer's, read from the
 * Stellar CLI keychain.
 *
 * Run: pnpm mcp   (stdio). Env: API, BUYER_IDENTITY.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { auditBuyer } from "./buyer.js";

const api = process.env.API ?? "http://127.0.0.1:8787";
const buyer = auditBuyer({ api, identity: process.env.BUYER_IDENTITY ?? "truway-buyer" });
const get = async (path: string) => (await fetch(`${api}${path}`)).json();
const text = (v: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(v, null, 2) }] });
const project = z.string().regex(/^[0-9a-f]{64}$/).describe("Project id, 64 hex characters (from list_projects)");

const server = new McpServer({ name: "treasury-keeper", version: "0.5.0" });

server.registerTool(
  "treasury_health",
  { description: "Indexer state, contracts resolved from Caatinga artifacts, and whether the code on the ledger matches them. Free." },
  async () => text(await get("/health")),
);

server.registerTool(
  "list_projects",
  { description: "Projects with budgets in the treasury, and the price of an audit report. Free." },
  async () => text(await buyer.projects()),
);

server.registerTool(
  "keeper_runs",
  { description: "Decisions of the yield keeper: what it invested, harvested or recommended refunding, from which state, with logbook hashes. Free." },
  async () => text(await get("/keeper/runs")),
);

server.registerTool(
  "quote_audit",
  { description: "Asks for an audit report without paying, and returns the x402 payment requirements (amount, asset, recipient). Free.", inputSchema: { project } },
  async ({ project }) => text(await buyer.quote(project)),
);

server.registerTool(
  "buy_audit_report",
  {
    description:
      "Pays for and returns a sealed audit report of one project: budget lines, receipts on the ledger, every agent decision with its logbook hash re-verified, reserve movements and returns, and code-vs-artifact sync. Costs the listed price in USDC over x402.",
    inputSchema: { project },
  },
  async ({ project }) => text(await buyer.buy(project)),
);

await server.connect(new StdioServerTransport());
