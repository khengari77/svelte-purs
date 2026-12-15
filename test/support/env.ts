/**
 * Read an integer environment variable; empty or unset → undefined.
 * `min` bounds it from below: run counts pass `{ min: 1 }`, because
 * `FC_NUM_RUNS=0` would make every property pass vacuously. Seeds may be
 * negative (fast-check prints them that way), so they pass no bound.
 */
export function envInt(name: string, { min }: { min?: number } = {}): number | undefined {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || (min !== undefined && n < min)) {
    const bound = min === undefined ? "" : ` >= ${min}`;
    throw new Error(`${name} must be an integer${bound}, got ${JSON.stringify(raw)}`);
  }
  return n;
}
