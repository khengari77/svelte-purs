import { describe, expect, it } from "vitest";
import { compile, preprocess } from "svelte/compiler";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import fs from "node:fs";
import path from "node:path";
import { purescript } from "../src/index.js";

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
async function runComponent(source: string, filename: string = COMP_PATH) {
  fs.mkdirSync(COMP_DIR, { recursive: true });
  fs.writeFileSync(filename, source);

  const preprocessed = await preprocess(source, purescript({ cacheDir: CACHE_DIR }), {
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

async function mount(source: string) {
  const target = document.createElement("div");
  document.body.appendChild(target);
  const Ctor = await runComponent(source);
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
});