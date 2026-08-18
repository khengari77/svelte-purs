import { createHash } from "node:crypto";
import path from "node:path";

/**
 * Derives a stable, always-valid PureScript module name from a component's
 * file path. Hash-suffixed so two components with the same basename in
 * different directories (e.g. two `Button.svelte`) never collide.
 */
export function moduleNameForFile(filename: string): string {
  const base = path.basename(filename).replace(/\.[^./]+$/, "");
  const sanitized = base.replace(/[^a-zA-Z0-9]/g, "");
  const withLetterStart =
    sanitized.length > 0 && /[a-zA-Z]/.test(sanitized[0]) ? sanitized : `C${sanitized}`;
  const capitalized = withLetterStart[0].toUpperCase() + withLetterStart.slice(1);
  // Hash suffix is appended with a letter prefix: PureScript module names
  // cannot contain underscores, primes, or leading digits, and two components
  // with the same basename must not collide.
  const hash = createHash("sha1").update(filename).digest("hex").slice(0, 8);
  return `SveltePurs.Component.${capitalized}H${hash}`;
}
