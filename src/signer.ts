import { execFileSync } from "node:child_process";
import { Keypair, contract } from "@stellar/stellar-sdk";

const { basicNodeSigner } = contract;

/**
 * Secret keys are never in this repository, in .env or in the database.
 * They stay in the Stellar CLI keychain (`stellar keys generate <name>`), and
 * the service asks for them by identity name at boot, holding them in memory
 * only. In production the same interface is backed by a KMS or an HSM.
 */
export type Signer = {
  identity: string;
  publicKey: string;
  signTransaction: ReturnType<typeof contract.basicNodeSigner>["signTransaction"];
};

export function signerFromKeychain(identity: string, networkPassphrase: string): Signer {
  const secret = execFileSync("stellar", ["keys", "secret", identity], { encoding: "utf8" }).trim();
  const keypair = Keypair.fromSecret(secret);
  return {
    identity,
    publicKey: keypair.publicKey(),
    signTransaction: basicNodeSigner(keypair, networkPassphrase).signTransaction,
  };
}
