import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { removeTmpDir } from "./support/tmp.js";

const cliPath = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../create-svelte-purs/index.js",
);

describe("create-svelte-purs", () => {
  let tmp: string;
  let project: string;

  beforeAll(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "svelte-purs-scaffold-"));
    project = path.join(tmp, "my-app");
    execFileSync(process.execPath, [cliPath, "my-app", "--source", "github:x/svelte-purs"], {
      cwd: tmp,
    });
  });

  afterAll(() => {
    removeTmpDir(tmp);
  });

  it("scaffolds the expected file tree", () => {
    const files = fs
      .readdirSync(project, { recursive: true })
      .map((f) => f as string)
      .sort();
    expect(files).toEqual([
      ".gitignore",
      "README.md",
      "index.html",
      "package.json",
      "src",
      "src/App.svelte",
      "src/main.js",
      "vite.config.js",
    ]);
  });

  it("substitutes the project name and dependency spec", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(project, "package.json"), "utf8"));
    expect(pkg.name).toBe("my-app");
    expect(pkg.devDependencies["svelte-purs"]).toBe("github:x/svelte-purs");
    expect(pkg.devDependencies.svelte).toMatch(/^\^4/);
  });

  it("wires the preprocessor and disables the dependency scan", () => {
    const viteConfig = fs.readFileSync(path.join(project, "vite.config.js"), "utf8");
    expect(viteConfig).toContain('import { purescript } from "svelte-purs"');
    expect(viteConfig).toContain("preprocess: [purescript()]");
    expect(viteConfig).toContain("entries: []");
  });

  it("templates the example component and the index bootstrap", () => {
    const app = fs.readFileSync(path.join(project, "src/App.svelte"), "utf8");
    expect(app).toContain('lang="purescript"');
    expect(app).toContain("count :: ReactiveVar Int");
    expect(app).toContain("doubled = reactive do");
    expect(fs.readFileSync(path.join(project, "index.html"), "utf8")).toContain(
      '<title>my-app</title>',
    );
  });

  it("refuses to overwrite a non-empty directory without --force", () => {
    const existing = path.join(tmp, "taken");
    fs.mkdirSync(existing, { recursive: true });
    fs.writeFileSync(path.join(existing, "file.txt"), "x");
    expect(() =>
      execFileSync(process.execPath, [cliPath, "taken"], { cwd: tmp, stdio: "pipe" }),
    ).toThrow(/not empty/);
  });

  it("overwrites when --force is passed", () => {
    expect(() =>
      execFileSync(process.execPath, [cliPath, "taken", "--force"], { cwd: tmp, stdio: "pipe" }),
    ).not.toThrow();
    expect(fs.existsSync(path.join(tmp, "taken", "package.json"))).toBe(true);
  });
});