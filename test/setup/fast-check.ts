import fc from "fast-check";

/**
 * Global fast-check settings. FC_NUM_RUNS scales every property (the nightly
 * job runs 2000); FC_SEED replays a failure. On failure fast-check prints the
 * seed and shrink path; pin the shrunk counterexample as a unit test.
 */
function envInt(name: string): number | undefined {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n)) throw new Error(`${name} must be an integer, got ${JSON.stringify(raw)}`);
  return n;
}

const numRuns = envInt("FC_NUM_RUNS") ?? 100;
const seed = envInt("FC_SEED");
fc.configureGlobal(seed === undefined ? { numRuns } : { numRuns, seed });
