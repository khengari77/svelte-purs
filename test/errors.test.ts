import { describe, expect, it } from "vitest";
import { preprocess } from "svelte/compiler";
import fs from "node:fs";
import path from "node:path";
import { purescript } from "../src/index.js";

const CACHE_DIR = path.join(process.cwd(), "node_modules", ".cache", "svelte-purs-errors-test");
const COMP_DIR = path.join(CACHE_DIR, "src");

describe("error positions map back to author source", () => {
  it(
    "points a component type error at the .svelte file line, not the synthesized module",
    async () => {
      const filename = path.join(COMP_DIR, "ErrLine.svelte");
      const source = [
        "<div>header row</div>",
        '<script lang="purescript">',
        "-- comment on fragment line 1",
        "bad :: Int",
        'bad = "oops"',
        "</script>",
        "",
      ].join("\n");

      await expect(
        preprocess(source, purescript({ cacheDir: CACHE_DIR }), { filename }),
      ).rejects.toThrow(/ErrLine\.svelte:5:\d+/);
    },
    120000,
  );

  it("maps errors from a bare script body to its own line numbering", async () => {
    const filename = path.join(COMP_DIR, "Broken.svelte");
    const body = ['bad :: Int', 'bad = "not an int"', ""].join("\n");
    await expect(
      purescript({ cacheDir: CACHE_DIR }).script({
        content: body,
        attributes: { lang: "purescript" },
        filename,
      } as never),
    ).rejects.toThrow(/Broken\.svelte:2:\d+/);
  }, 120000);

  it(
    "maps a shared-lib module error back to the lib file instead of the workspace copy",
    async () => {
      const LIB_DIR = path.join(CACHE_DIR, "bad-lib");
      const libFile = path.join(LIB_DIR, "Data", "Bad.purs");
      fs.mkdirSync(path.dirname(libFile), { recursive: true });
      fs.writeFileSync(
        libFile,
        ["module Data.Bad where", "", "import Prelude", "", "broken :: Int", 'broken = "nope"', ""].join("\n"),
      );

      const filename = path.join(COMP_DIR, "LibErr.svelte");
      const source = [
        '<script lang="purescript">',
        "count :: ReactiveVar Int",
        "count = reactive (pure 0)",
        "</script>",
        '<p id="count">{count}</p>',
        "",
      ].join("\n");

      await expect(
        preprocess(source, purescript({ cacheDir: CACHE_DIR, purescriptLibDir: LIB_DIR }), { filename }),
      ).rejects.toThrow(/Bad\.purs:6:\d+/);
    },
    120000,
  );
});