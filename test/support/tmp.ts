import fs from "node:fs";

/**
 * Remove a test's temp directory, except on CI: there the runner is thrown
 * away anyway, and keeping the directory lets the workflow upload the
 * generated spago workspaces when a test failed (ci.yml, "Upload generated
 * workspaces"). `afterAll` runs after failing tests too, so deleting
 * unconditionally would leave nothing to upload.
 */
export function removeTmpDir(dir: string): void {
  if (process.env.CI) return;
  fs.rmSync(dir, { recursive: true, force: true });
}
