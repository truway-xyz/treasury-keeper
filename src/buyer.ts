import { execFileSync } from "node:child_process";
import { decodePaymentResponseHeader, wrapFetchWithPaymentFromConfig } from "@x402/fetch";
import { createEd25519Signer } from "@x402/stellar";
import { ExactStellarScheme } from "@x402/stellar/exact/client";
import { canonical, sha256Hex } from "./agents/logbook.js";

/**
 * An agent that buys audit reports over x402. Its key comes from the Stellar
 * CLI keychain by identity name and lives in memory only; it pays in USDC
 * and needs no XLM, because the facilitator sponsors the fee.
 */
export function auditBuyer(opts: { api: string; identity: string; network?: `${string}:${string}` }) {
  const network = opts.network ?? "stellar:testnet";
  let paidFetch: typeof fetch | undefined;
  const pay = () => {
    if (!paidFetch) {
      const secret = execFileSync("stellar", ["keys", "secret", opts.identity], { encoding: "utf8" }).trim();
      paidFetch = wrapFetchWithPaymentFromConfig(fetch, {
        schemes: [{ network, client: new ExactStellarScheme(createEd25519Signer(secret, network)) }],
      });
    }
    return paidFetch;
  };

  return {
    async projects(): Promise<{ projects: string[]; report: { price: string; payTo: string } | null }> {
      return (await fetch(`${opts.api}/audit/projects`)).json();
    },

    /** What an unpaid request gets back: the 402 and its payment requirements. */
    async quote(project: string) {
      const r = await fetch(`${opts.api}/audit/report?project=${project}`);
      const header = r.headers.get("payment-required");
      return { status: r.status, requirements: header ? JSON.parse(Buffer.from(header, "base64").toString("utf8")) : await r.json().catch(() => null) };
    },

    /** Pays and returns the report, its seal (re-checked here) and the settlement. */
    async buy(project: string) {
      const r = await pay()(`${opts.api}/audit/report?project=${project}`);
      if (!r.ok) throw new Error(`Audit purchase failed: HTTP ${r.status} ${await r.text()}`);
      const body = (await r.json()) as { report: unknown; reportHash: string };
      const header = r.headers.get("payment-response");
      const settlement = header ? decodePaymentResponseHeader(header) : null;
      return { ...body, sealVerified: sha256Hex(canonical(body.report)) === body.reportHash, settlement };
    },
  };
}
