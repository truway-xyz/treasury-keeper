/**
 * Colombian NIT check digit (DIAN, "dígito de verificación"): weights from the
 * right, modulo 11. Returns null when the input has no check digit to verify.
 */
const WEIGHTS = [3, 7, 13, 17, 19, 23, 29, 37, 41, 43, 47, 53, 59, 67, 71];

export function nitCheckDigit(base: string): number {
  const digits = base.replace(/\D/g, '');
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    sum += Number(digits[digits.length - 1 - i]) * WEIGHTS[i];
  }
  const r = sum % 11;
  return r > 1 ? 11 - r : r;
}

export function verifyNit(raw: string | null | undefined): { valid: boolean | null; normalized: string | null } {
  if (!raw) return { valid: null, normalized: null };
  const m = /^\s*([\d.\s]{6,15})\s*-\s*(\d)\s*$/.exec(raw);
  if (!m) return { valid: null, normalized: raw.replace(/\D/g, '') || null };
  const base = m[1].replace(/\D/g, '');
  return { valid: nitCheckDigit(base) === Number(m[2]), normalized: `${base}-${m[2]}` };
}
