import { defineConfig } from "@caatinga/core";

// The contract source lives in truway-xyz/soroban-contracts (vendored as a git
// submodule under vendor/). Contract changes go there, never here.
const CONTRACTS = "./vendor/soroban-contracts";

// Circle USDC on testnet (Stellar Asset Contract of USDC:GBBD47IF...).
const USDC_TESTNET = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";

// The asset the treasury and its reserve hold. Defaults to Circle USDC; the
// demo uses a self-issued test dollar so it can run real budgets (Circle's
// faucet hands out 20 USDC at a time). Set both or neither.
const TOKEN = process.env.TREASURY_TOKEN || USDC_TESTNET;
const TOKEN_SYMBOL = process.env.TREASURY_TOKEN_SYMBOL || "USDC";

// Caatinga only interpolates ${source.address} and ${contracts.X.contractId},
// so the second admin comes from the environment (a public G... address).
const SECOND_ADMIN = process.env.TREASURY_SECOND_ADMIN ?? "";

export default defineConfig({
  project: "treasury-keeper",
  defaultNetwork: "testnet",
  contracts: {
    budget_treasury: {
      path: `${CONTRACTS}/contracts/budget-treasury`,
      wasm: `${CONTRACTS}/target/wasm32v1-none/release/budget_treasury.wasm`,
      // Optional at runtime (zod default), but the exported type requires it.
      dependsOn: [],
      // The constructor needs at least two distinct admins: whoever proposes a
      // change can never be the one who approves it.
      deployArgs: {
        admins: `["\${source.address}","${SECOND_ADMIN}"]`,
        token: TOKEN,
        token_symbol: TOKEN_SYMBOL,
      },
    },
    // Testnet-only SEP-56 vault for the treasury's reserve. On mainnet the
    // treasury points at an audited strategy vault instead.
    reserve_vault: {
      path: `${CONTRACTS}/contracts/reserve-vault`,
      wasm: `${CONTRACTS}/target/wasm32v1-none/release/reserve_vault.wasm`,
      dependsOn: [],
      deployArgs: { asset: TOKEN },
    },
  },
  networks: {
    testnet: {
      rpcUrl: "https://soroban-testnet.stellar.org",
      networkPassphrase: "Test SDF Network ; September 2015",
    },
  },
});
