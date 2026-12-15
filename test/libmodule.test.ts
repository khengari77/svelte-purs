import { describe, expect, it, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { removeTmpDir } from "./support/tmp.js";
import {
  analyzeScript,
  compileLibModule,
  compilePurescriptModule,
  purescriptLib,
} from "../src/index.js";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "svelte-purs-libmod-"));
const CACHE_DIR = path.join(TMP, "cache");
const LIB_DIR = path.join(TMP, "lib");

const LIB_PRODUCTS = `module Data.Products where

import Prelude

type Product = { sku :: String, price :: Int }

products :: Array Product
products =
  [ { sku: "a", price: 100 }
  , { sku: "b", price: 250 }
  ]

total :: Int -> Int -> Int
total a b = a * b
`;

function writeLib(source: string) {
  fs.mkdirSync(path.join(LIB_DIR, "Data"), { recursive: true });
  fs.writeFileSync(path.join(LIB_DIR, "Data", "Products.purs"), source);
}

async function importBundle(bundlePath: string) {
  const text = fs.readFileSync(bundlePath, "utf8");
  const url = `data:text/javascript;base64,${Buffer.from(text).toString("base64")}`;
  return import(url);
}

describe("compileLibModule: expose library PureScript to plain JS", () => {
  beforeAll(() => {
    writeLib(LIB_PRODUCTS);
  });

  afterAll(() => {
    removeTmpDir(TMP);
  });

  it("bundles a library module and exports its top-level names", async () => {
    const { bundlePath } = await compileLibModule("Data.Products", {
      cacheDir: CACHE_DIR,
      purescriptLibDir: LIB_DIR,
    });
    expect(bundlePath).toMatch(/lib-esm[/\\]Data\.Products-[0-9a-f]+\.js$/);

    const mod = await importBundle(bundlePath);
    expect(mod.products).toHaveLength(2);
    expect(mod.products[0].sku).toBe("a");
    expect(mod.products[0].price).toBe(100);
    // PureScript curries, so flat JS call is total(a)(b).
    expect(mod.total(2)(3)).toBe(6);
  });

  it("caches by library content hash: unchanged lib reuses the bundle", async () => {
    const first = await compileLibModule("Data.Products", {
      cacheDir: CACHE_DIR,
      purescriptLibDir: LIB_DIR,
    });
    const second = await compileLibModule("Data.Products", {
      cacheDir: CACHE_DIR,
      purescriptLibDir: LIB_DIR,
    });
    expect(second.bundlePath).toBe(first.bundlePath);
  });

  it("invalidates the bundle when the library changes", async () => {
    const before = await compileLibModule("Data.Products", {
      cacheDir: CACHE_DIR,
      purescriptLibDir: LIB_DIR,
    });
    const modBefore = await importBundle(before.bundlePath);
    expect(modBefore.products).toHaveLength(2);

    writeLib(LIB_PRODUCTS.replace('{ sku: "c", price: 99 }', "").replace(
      '  , { sku: "b", price: 250 }\n',
      '  , { sku: "b", price: 250 }\n  , { sku: "c", price: 99 }\n',
    ));

    const after = await compileLibModule("Data.Products", {
      cacheDir: CACHE_DIR,
      purescriptLibDir: LIB_DIR,
    });
    expect(after.bundlePath).not.toBe(before.bundlePath);
    const modAfter = await importBundle(after.bundlePath);
    expect(modAfter.products).toHaveLength(3);

    writeLib(LIB_PRODUCTS);
  });

  it("rejects unknown modules with a readable message", async () => {
    await expect(
      compileLibModule("Data.NoSuch", { cacheDir: CACHE_DIR, purescriptLibDir: LIB_DIR }),
    ).rejects.toThrow(/no module "Data\.NoSuch" in the library[\s\S]*Available modules[\s\S]*Data\.Products/);
  });

  it("rejects invalid module names (path traversal)", async () => {
    await expect(
      compileLibModule("../etc/passwd", { cacheDir: CACHE_DIR, purescriptLibDir: LIB_DIR }),
    ).rejects.toThrow(/not a valid PureScript module name/);
  });

  it("rejects a missing libDir", async () => {
    await expect(compileLibModule("Data.Products", { cacheDir: CACHE_DIR })).rejects.toThrow(
      /purescriptLibDir is required/,
    );
  });
});

describe("purescriptLib: the Vite plugin", () => {
  beforeAll(() => {
    writeLib(LIB_PRODUCTS);
  });

  const plugin = purescriptLib({ libDir: LIB_DIR, cacheDir: CACHE_DIR });

  it("resolves svelte-purs: ids to internal virtual ids", () => {
    expect(plugin.resolveId?.("svelte-purs:Data.Products")).toBe("\0svelte-purs:Data.Products");
    expect(plugin.resolveId?.("svelte-vite-plugin-svelte")).toBeNull();
    expect(plugin.resolveId?.("./relative.js")).toBeNull();
  });

  it("loads the virtual module with the compiled bundle", async () => {
    const code = await plugin.load?.("\0svelte-purs:Data.Products");
    expect(code?.code).toContain("Data.Products");
    expect(code?.code).toContain("sku");
    await expect(plugin.load?.("\0unrelated")).resolves.toBeNull();
  });

  it("full-reloads when a lib .purs file changes", () => {
    const sent: Array<{ type: string }> = [];
    const handler = plugin.handleHotUpdate;
    const ctx = {
      file: path.join(LIB_DIR, "Data", "Products.purs"),
      server: { ws: { send: (p: { type: string }) => sent.push(p) } },
    };
    handler?.(ctx as never);
    expect(sent).toEqual([{ type: "full-reload" }]);

    sent.length = 0;
    handler?.({ ...ctx, file: path.join(LIB_DIR, "Data", "NotAPurs.txt") } as never);
    handler?.({ ...ctx, file: "/totally/unrelated/App.svelte" } as never);
    expect(sent).toEqual([]);
  });
});

describe("component and library builds share one workspace", () => {
  it("interleaves a component compile before and after a library build", async () => {
    writeLib(LIB_PRODUCTS);
    const opts = { cacheDir: CACHE_DIR, purescriptLibDir: LIB_DIR };

    const fragment = `
import Data.Products (total)

n :: ReactiveVar Int
n = reactive (pure 4)

m :: ReactiveVar Int
m = reactive (pure 5)

result :: ReactiveVar Int
result = reactive do
  a <- read n
  b <- read m
  pure (total a b)
`;
    const moduleName = "SveltePurs.Component.UsesLibHaa1aaa11";
    const analyzed = await analyzeScript(fragment, moduleName);
    const req = {
      moduleName: analyzed.moduleName,
      moduleSource: analyzed.moduleSource,
      exportNames: [...analyzed.plainNames, ...analyzed.reactiveDecls.map((d) => d.helperName)],
    };

    const comp1 = await compilePurescriptModule(req, opts);
    const lib = await compileLibModule("Data.Products", opts);
    const comp2 = await compilePurescriptModule(req, opts);

    expect(fs.existsSync(comp1.bundlePath)).toBe(true);
    expect(fs.existsSync(lib.bundlePath)).toBe(true);
    expect(fs.existsSync(comp2.bundlePath)).toBe(true);
  });
});