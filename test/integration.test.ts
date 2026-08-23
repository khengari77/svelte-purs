import { describe, expect, it } from "vitest";
import { compile, preprocess } from "svelte/compiler";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import fs from "node:fs";
import path from "node:path";
import { purescript, type PreprocessOptions } from "../src/index.js";
import { findScriptBlocks } from "../src/blocks.js";

const CACHE_DIR = path.join(process.cwd(), "node_modules", ".cache", "svelte-purs-integration-test");
const COMP_DIR = path.join(CACHE_DIR, "src");
const COMP_PATH = path.join(COMP_DIR, "Counter.svelte");

// Make the jsdom globals the Svelte client runtime expects available in the
// (non-jsdom) test environment, so esbuild keeps a coherent realm.
function installDom(): JSDOM {
  const dom = new JSDOM("<!DOCTYPE html><html><body></body></html>", {
    url: "http://localhost/",
    pretendToBeVisual: true,
  });
  const g = globalThis as Record<string, unknown>;
  for (const key of [
    "window",
    "document",
    "navigator",
    "location",
    "history",
    "customElements",
    "EventTarget",
    "Event",
    "CustomEvent",
    "MouseEvent",
    "KeyboardEvent",
    "InputEvent",
    "HTMLElement",
    "HTMLButtonElement",
    "HTMLDivElement",
    "HTMLInputElement",
    "Node",
    "Element",
    "Text",
    "Comment",
    "Document",
    "DocumentFragment",
    "ShadowRoot",
    "SVGElement",
    "getComputedStyle",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "crypto",
  ]) {
    const value = dom.window[key as keyof typeof dom.window];
    try {
      (globalThis as Record<string, unknown>)[key] = value;
    } catch {
      // Read-only (e.g. navigator/crypto are getters in modern Node).
      Object.defineProperty(globalThis, key, { value, writable: true, configurable: true });
    }
  }
  return dom;
}

// Bundles the compiled Svelte component (which imports the synthetic
// PureScript bundle plus svelte/internal) into one self-contained ESM module
// and executes it, mounting the component against the jsdom document.
async function runComponent(source: string, filename: string = COMP_PATH, opts: PreprocessOptions = {}) {
  fs.mkdirSync(COMP_DIR, { recursive: true });
  fs.writeFileSync(filename, source);

  const preprocessed = await preprocess(source, purescript({ cacheDir: CACHE_DIR, ...opts }), {
    filename,
  });
  const { js } = compile(preprocessed.code, { filename, generate: "dom" });

  const result = await build({
    stdin: { contents: js.code, resolveDir: COMP_DIR, sourcefile: filename, loader: "js" },
    bundle: true,
    format: "esm",
    platform: "browser",
    write: false,
  });
  const bundleText = result.outputFiles[0].text;
  const url = `data:text/javascript;base64,${Buffer.from(bundleText).toString("base64")}`;
  const mod = await import(url);
  return mod.default as new (opts: {
    target: Element;
    props?: Record<string, unknown>;
  }) => { $destroy: () => void };
}

async function mount(source: string, opts: PreprocessOptions & { filename?: string } = {}) {
  const target = document.createElement("div");
  document.body.appendChild(target);
  const Ctor = await runComponent(source, opts.filename ?? COMP_PATH, opts);
  const component = new Ctor({ target });
  const read = (id: string) => target.querySelector(`#${id}`)!.textContent;
  return { target, component, read };
}

function sleep(ms = 30): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const COUNTER = `
<script lang="purescript">
add :: Int -> Int -> Int
add x y = x + y

count :: ReactiveVar Int
count = reactive (pure 0)

doubled :: ReactiveVar Int
doubled = reactive do
  c <- read count
  pure (c * 2)

offset :: ReactiveVar Int
offset = reactive (pure 10)

total :: ReactiveVar Int
total = reactive do
  d <- read doubled
  o <- read offset
  pure (d + o)
</script>

<p id="sum">{add(2, 3)}</p>
<p id="doubled">{doubled}</p>
<p id="total">{total}</p>
<button id="inc" on:click={() => count = add(count, 1)}>++</button>
`;

describe("integration: a real <script lang=\"purescript\"> component", () => {
  it("renders compiled PureScript values and reacts to state changes", async () => {
    installDom();
    const { target, component, read } = await mount(COUNTER);

    expect(read("sum")).toBe("5");
    expect(read("doubled")).toBe("0");
    expect(read("total")).toBe("10");

    // Interact: count = add(count, 1); doubled and total should track it.
    target.querySelector<HTMLButtonElement>("#inc")!.click();
    await sleep();

    expect(read("doubled")).toBe("2");
    expect(read("total")).toBe("12");

    target.querySelector<HTMLButtonElement>("#inc")!.click();
    await sleep();

    expect(read("doubled")).toBe("4");
    expect(read("total")).toBe("14");

    component.$destroy();
    target.remove();
  });

  it(
    "surfaces PureScript type errors as readable exceptions",
    async () => {
      const filename = path.join(COMP_DIR, "Broken.svelte");
      const broken: Record<string, unknown> = {
        content: 'bad :: Int\nbad = "not an int"',
        attributes: { lang: "purescript" },
        filename,
      };
await expect(purescript({ cacheDir: CACHE_DIR }).script(broken as never)).rejects.toThrow(
      /TypesDoNotUnify|Could not match|compilation/i,
    );
  },
    120000,
  );

  it(
    "types each read parameter from its source in a mixed-signature chain",
    async () => {
      const MIXED = `
<script lang="purescript">
name :: ReactiveVar String
name = reactive (pure "alice")

count :: ReactiveVar Int
count = reactive (pure 3)

msg :: ReactiveVar String
msg = reactive do
  n <- read name
  c <- read count
  pure (show c <> ":" <> n)
</script>

<p id="msg">{msg}</p>
<button id="inc" on:click={() => count = count + 10}>+</button>
`;
      const filename = path.join(COMP_DIR, "MixedChain.svelte");
      const { target, component, read } = await mount(MIXED, { filename });

      expect(read("msg")).toBe("3:alice");

      target.querySelector<HTMLButtonElement>("#inc")!.click();
      await sleep();
      expect(read("msg")).toBe("13:alice");

      component.$destroy();
      target.remove();
    },
    120000,
  );

  it(
    "translates let steps and case tails in a derived body (issue #1)",
    async () => {
      installDom();
      const CASED = `
<script lang="purescript">
count :: ReactiveVar Int
count = reactive (pure 0)

label :: ReactiveVar String
label = reactive do
  n <- read count
  let doubled = n * 2
  pure case doubled of
    0 -> "none"
    _ -> "some"
</script>

<p id="label">{label}</p>
<button id="inc" on:click={() => count = count + 1}>+</button>
`;
      const filename = path.join(COMP_DIR, "Cased.svelte");
      const { target, component, read } = await mount(CASED, { filename });

      expect(read("label")).toBe("none");

      target.querySelector<HTMLButtonElement>("#inc")!.click();
      await sleep();
      expect(read("label")).toBe("some");

      component.$destroy();
      target.remove();
    },
    120000,
  );
});

describe("purescriptLibDir: shared PureScript across components", () => {
  const LIB_DIR = path.join(CACHE_DIR, "cart-lib");
  const LIB_CART = path.join(LIB_DIR, "Data", "Cart.purs");
  const COMP_PATH_LIB = path.join(COMP_DIR, "CartView.svelte");

  const LIB_CART_SOURCE = `module Data.Cart where

import Prelude

pricesTotal :: Int -> Int -> Int
pricesTotal price qty = price * qty

shipping :: Int -> Int
shipping subtotal
  | subtotal >= 250 = 0
  | otherwise = 15
`;

  const CART_VIEW = `
<script lang="purescript">
import Data.Cart (pricesTotal, shipping)

qty :: ReactiveVar Int
qty = reactive (pure 3)

price :: ReactiveVar Int
price = reactive (pure 100)

subtotal :: ReactiveVar Int
subtotal = reactive do
  q <- read qty
  p <- read price
  pure (pricesTotal p q)

total :: ReactiveVar Int
total = reactive do
  s <- read subtotal
  pure (s + shipping s)
</script>
<p id="subtotal">{subtotal}</p>
<p id="total">{total}</p>
`;

  const preprocessedSource = async (opts: PreprocessOptions) => {
    const preprocessed = await preprocess(
      CART_VIEW,
      purescript({ cacheDir: CACHE_DIR, ...opts }),
      { filename: COMP_PATH_LIB },
    );
    return preprocessed.code;
  };

  it("lets a component import a module from the shared lib", async () => {
    installDom();
    fs.mkdirSync(path.dirname(LIB_CART), { recursive: true });
    fs.writeFileSync(LIB_CART, LIB_CART_SOURCE);

    const { target, component, read } = await mount(CART_VIEW, {
      purescriptLibDir: LIB_DIR,
      filename: COMP_PATH_LIB,
    });

    expect(read("subtotal")).toBe("300");
    expect(read("total")).toBe("300");

    component.$destroy();
    target.remove();
  });

  it("invalidates a component's bundle when the lib changes", async () => {
    const before = await preprocessedSource({ purescriptLibDir: LIB_DIR });

    fs.writeFileSync(LIB_CART, LIB_CART_SOURCE.replace(">= 250", ">= 9999"));

    const after = await preprocessedSource({ purescriptLibDir: LIB_DIR });
    expect(before).not.toEqual(after);

    fs.writeFileSync(LIB_CART, LIB_CART_SOURCE);
  });

  it("lets markup call imported lib functions and qualified namespaces", async () => {
    const LIB_MONEY = path.join(LIB_DIR, "Data", "Money.purs");
    fs.mkdirSync(path.dirname(LIB_MONEY), { recursive: true });
    fs.writeFileSync(
      LIB_MONEY,
      [
        "module Data.Money where",
        "",
        "import Prelude",
        "",
        "double :: Int -> Int",
        "double x = x * 2",
        "",
        "zero :: Int",
        "zero = 0",
        "",
      ].join("\n"),
    );

    const VIEW = `
<script lang="purescript">
import Data.Cart (pricesTotal)
import Data.Money as Money
import Data.Money (zero) as Zeros

qty :: ReactiveVar Int
qty = reactive (pure 3)

price :: ReactiveVar Int
price = reactive (pure 100)
</script>
<p id="line">{pricesTotal(price, qty)}</p>
<p id="double">{Money.double(4)}</p>
<p id="zero">{Zeros.zero}</p>
`;
    const filename = path.join(COMP_DIR, "CartMarkup.svelte");
    const { target, component, read } = await mount(VIEW, { purescriptLibDir: LIB_DIR, filename });

    expect(read("line")).toBe("300");
    expect(read("double")).toBe("8");
    expect(read("zero")).toBe("0");

    component.$destroy();
    target.remove();
  });
});

describe("companion <script>: props and store bridges next to PureScript", () => {
  const COMP_PATH_PROPS = path.join(COMP_DIR, "PropView.svelte");

  const WITH_SCRIPT_TEXT_IN_COMMENT = `
<script lang="purescript">
-- The docs mention <script lang="purescript"> literally; this used to be
-- misdetected as an extra script block and merged into the output.
greet :: String -> String
greet name = "hi " <> name
</script>
<script>
  export let name = "world";
  const note = "<script> literal";
  $: greeting = greet(name);
</script>
<p id="greeting">{greeting}</p>
`;

  it("does not let a literal <script> in comments/strings become a bogus block (HIGH bug)", async () => {
    installDom();
    const preprocessed = await preprocess(
      WITH_SCRIPT_TEXT_IN_COMMENT,
      purescript({ cacheDir: CACHE_DIR }),
      { filename: COMP_PATH_PROPS },
    );
    // The only script *element* is the merged instance script; the literals
    // "<script>" inside the PS comment and the companion JS string must not
    // surface as blocks (raw-text parsing is the whole point of the fix).
    expect(findScriptBlocks(preprocessed.code)).toHaveLength(1);
    expect(findScriptBlocks(preprocessed.code)[0].content).toContain("export let name");
    expect(findScriptBlocks(preprocessed.code)[0].content).toContain("greet");

    const target = document.createElement("div");
    document.body.appendChild(target);
    fs.writeFileSync(COMP_PATH_PROPS, WITH_SCRIPT_TEXT_IN_COMMENT);
    const { js } = compile(preprocessed.code, { filename: COMP_PATH_PROPS, generate: "dom" });
    const result = await build({
      stdin: { contents: js.code, resolveDir: COMP_DIR, sourcefile: COMP_PATH_PROPS, loader: "js" },
      bundle: true,
      format: "esm",
      platform: "browser",
      write: false,
    });
    const mod = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}`);
    const Ctor = mod.default;
    const component = new Ctor({ target, props: { name: "Ada" } });
    expect(target.querySelector("#greeting")!.textContent).toBe("hi Ada");
    component.$destroy();
    target.remove();
  });

  const WITH_PROPS = `
<script lang="purescript">
greet :: String -> String
greet name = "hi " <> name

count :: ReactiveVar Int
count = reactive (pure 0)
</script>
<script>
  export let name = "world";
  $: greeting = greet(name);
</script>
<p id="greeting">{greeting}</p>
<p id="count">{count}</p>
<button id="inc" on:click={() => count = count + 1}>+</button>
`;

  it("merges the companion script into a single <script> and supports props", async () => {
    installDom();
    const preprocessed = await preprocess(
      WITH_PROPS,
      purescript({ cacheDir: CACHE_DIR }),
      { filename: COMP_PATH_PROPS },
    );
    expect((preprocessed.code.match(/<script/g) ?? []).length).toBe(1);
    expect(preprocessed.code).toContain("export let name");
    expect(preprocessed.code).toContain('import * as __purs');

    const target = document.createElement("div");
    document.body.appendChild(target);
    fs.writeFileSync(COMP_PATH_PROPS, WITH_PROPS);
    const { js } = compile(preprocessed.code, { filename: COMP_PATH_PROPS, generate: "dom" });
    const result = await build({
      stdin: { contents: js.code, resolveDir: COMP_DIR, sourcefile: COMP_PATH_PROPS, loader: "js" },
      bundle: true,
      format: "esm",
      platform: "browser",
      write: false,
    });
    const mod = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}`);
    const Ctor = mod.default;
    const component = new Ctor({ target, props: { name: "Ada" } });

    expect(target.querySelector("#greeting")!.textContent).toBe("hi Ada");
    expect(target.querySelector("#count")!.textContent).toBe("0");

    target.querySelector<HTMLButtonElement>("#inc")!.click();
    await sleep();
    expect(target.querySelector("#count")!.textContent).toBe("1");

    component.$destroy();
    target.remove();
  });

  it("leaves a <script context=\"module\"> block untouched", async () => {
    const source = `
<script context="module">
  export const version = 3;
</script>
<script lang="purescript">
count :: ReactiveVar Int
count = reactive (pure 0)
</script>
<p id="count">{count}</p>
`;
    const preprocessed = await preprocess(source, purescript({ cacheDir: CACHE_DIR }), {
      filename: path.join(COMP_DIR, "ModuleView.svelte"),
    });
    const instanceScripts = (preprocessed.code.match(/<script/g) ?? []).length;
    expect(instanceScripts).toBe(2);
    expect(preprocessed.code).toContain("export const version = 3");
    expect(preprocessed.code).toContain("let count =");
  });

  it("rejects more than one companion instance script with a readable error", async () => {
    const source = `
<script lang="purescript">
count :: ReactiveVar Int
count = reactive (pure 0)
</script>
<script>export let a = 1;</script>
<script>export let b = 2;</script>
`;
    await expect(
      preprocess(source, purescript({ cacheDir: CACHE_DIR }), {
        filename: path.join(COMP_DIR, "TooMany.svelte"),
      }),
    ).rejects.toThrow(/one instance-level/);
  });
});