import { scValToNative, xdr } from "@stellar/stellar-sdk";

/** Turns contract values into JSON-safe data: i128 as decimal strings, bytes as hex. */
export function toJson(value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Uint8Array) return Buffer.from(value).toString("hex");
  if (Array.isArray(value)) return value.map(toJson);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, toJson(v)]));
  }
  return value;
}

export function decodeScVal(v: xdr.ScVal): unknown {
  return toJson(scValToNative(v));
}
