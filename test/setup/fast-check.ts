import fc from "fast-check";
import { envInt } from "../support/env.js";

/**
 * Global fast-check settings. FC_NUM_RUNS scales every property; FC_SEED
 * replays a failure. On failure fast-check prints the seed and shrink path;
 * pin the shrunk counterexample as a unit test.
 */
const numRuns = envInt("FC_NUM_RUNS") ?? 100;
const seed = envInt("FC_SEED", { allowNegative: true });
fc.configureGlobal(seed === undefined ? { numRuns } : { numRuns, seed });
