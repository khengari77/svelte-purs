import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { probePurs, stagePursToolchain } from "../src/compiler.js";

const PURS_BIN = path.join(
  path.dirname(require.resolve("purescript/package.json")),
  "purs.bin",
);

function tmpWorkspace(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "svelte-purs-toolchain-"));
}

const entryName = () => (process.platform === "win32" ? "purs.exe" : "purs");

describe("purs toolchain staging", () => {
  it("probes the bundled compiler and returns its version", () => {
    const version = probePurs(PURS_BIN);
    expect(version).toMatch(/^\d+\.\d+\.\d+/);
  });

  it("stages a runnable purs and is idempotent across calls", () => {
    const ws = tmpWorkspace();
    const dir1 = stagePursToolchain(ws, PURS_BIN);
    const entry = path.join(dir1, entryName());
    expect(fs.existsSync(entry)).toBe(true);
    const out = execFileSync(entry, ["--version"], { encoding: "utf8" }).trim().split("\n")[0];
    expect(out).toMatch(/^\d+\.\d+\.\d+/);

    const dir2 = stagePursToolchain(ws, PURS_BIN);
    expect(dir2).toBe(dir1);
  });

  it("re-stages a stale entry pointing at a moved binary", () => {
    const ws = tmpWorkspace();
    const dir = stagePursToolchain(ws, PURS_BIN);
    const entry = path.join(dir, entryName());
    // Break the staged entry: point it at a nonexistent target.
    fs.rmSync(entry, { force: true });
    fs.symlinkSync(path.join(ws, "nowhere"), entry);
    if (process.platform !== "win32") {
      expect(() => fs.realpathSync(entry)).toThrow();
    }

    stagePursToolchain(ws, PURS_BIN);
    const out = execFileSync(entry, ["--version"], { encoding: "utf8" }).trim().split("\n")[0];
    expect(out).toMatch(/^\d+\.\d+\.\d+/);
  });

  it("falls back to a plain copy when symlinks are unavailable", () => {
    const ws = tmpWorkspace();
    let method: "symlink" | "copy" = "symlink";
    const spy = vi.spyOn(fs, "symlinkSync").mockImplementation(() => {
      method = "copy";
      throw new Error("EPERM: operation not permitted");
    });
    try {
      const dir = stagePursToolchain(ws, PURS_BIN);
      const entry = path.join(dir, entryName());
      if (process.platform === "win32") {
        // On Windows the staged entry is a copy by design (no symlink was
        // attempted), so the spy was never invoked.
        method = "copy";
      }
      expect(method).toBe("copy");
      expect(fs.lstatSync(entry).isSymbolicLink()).toBe(false);
      const out = execFileSync(entry, ["--version"], { encoding: "utf8" }).trim().split("\n")[0];
      expect(out).toMatch(/^\d+\.\d+\.\d+/);
    } finally {
      spy.mockRestore();
    }
  });
});