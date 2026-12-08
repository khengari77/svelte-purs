/**
 * Read an integer environment variable; empty or unset → undefined.
 * Seeds may be negative (fast-check prints them that way); counts may not.
 */
export function envInt(name: string, { allowNegative = false } = {}): number | undefined {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || (!allowNegative && n < 0)) {
    throw new Error(`${name} must be a${allowNegative ? "n" : " non-negative"} integer, got ${JSON.stringify(raw)}`);
  }
  return n;
}
