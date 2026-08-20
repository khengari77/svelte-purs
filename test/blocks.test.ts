import { describe, expect, it } from "vitest";
import { findScriptBlocks } from "../src/blocks.js";

function summarize(source: string) {
  return findScriptBlocks(source).map((b) => ({
    attrs: b.attrs,
    content: b.content,
    isPurescript: b.isPurescript,
    moduleContext: b.moduleContext,
    span: source.slice(b.start, b.end),
  }));
}

describe("findScriptBlocks", () => {
  it("finds instance and module scripts with exact spans", () => {
    const source = [
      "<script context=\"module\">export const x = 1;</script>",
      "<script lang=\"purescript\">y = reactive (pure 1)</script>",
      "<div>{x}</div>",
    ].join("\n");
    const blocks = summarize(source);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toMatchObject({ moduleContext: true, isPurescript: false });
    expect(blocks[1]).toMatchObject({ moduleContext: false, isPurescript: true });
    expect(blocks.map((b) => b.span)).toEqual([
      '<script context="module">export const x = 1;</script>',
      '<script lang="purescript">y = reactive (pure 1)</script>',
    ]);
    expect(blocks[1].content).toBe("y = reactive (pure 1)");
    expect(blocks[1].attrs).toBe(' lang="purescript"');
  });

  it("does NOT report a literal <script> inside a PureScript comment (the HIGH bug)", () => {
    const source = [
      "<script lang=\"purescript\">",
      "-- the engine behind <script lang=\"purescript\"> tags, verbatim",
      "x = reactive (pure 1)",
      "</script>",
      "<script>export let y = 2;</script>",
      "<div>{x}</div>",
    ].join("\n");
    const blocks = findScriptBlocks(source);
    expect(blocks).toHaveLength(2);
    expect(blocks[0].isPurescript).toBe(true);
    expect(blocks[0].content).toContain("-- the engine behind");
    expect(blocks[1].isPurescript).toBe(false);
  });

  it("does NOT report a literal <script> inside a companion JS string", () => {
    const source = [
      "<script lang=\"purescript\">x = reactive (pure 1)</script>",
      "<script>const s = \"<script> not a tag\"; export let y = s;</script>",
      "<div>{x}</div>",
    ].join("\n");
    expect(findScriptBlocks(source)).toHaveLength(2);
  });

  it("still treats a literal </script> inside script content as the close (HTML raw text rule)", () => {
    const source = [
      "<script lang=\"purescript\">",
      "-- \"</script>\" should truncate like a browser would",
      "x = reactive (pure 1)",
      "</script>",
    ].join("\n");
    const blocks = findScriptBlocks(source);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].content).toBe('\n-- "');
  });

  it("is case-insensitive for the tag name", () => {
    const blocks = findScriptBlocks('<SCRIPT lang="purescript">x = 1</SCRIPT><script>y = 2</script>');
    expect(blocks).toHaveLength(2);
    expect(blocks[0].isPurescript).toBe(true);
  });

  it("returns [] for source without scripts", () => {
    expect(findScriptBlocks("<div>plain</div>")).toEqual([]);
  });
});