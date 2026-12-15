import { describe, expect, it } from "vitest";
import { validateMarkup, type MarkupCallables } from "../../src/markup.js";

const callables: MarkupCallables = new Map([["addTax", { arity: 2 }]]);

function check(markup: string): string[] {
  return validateMarkup(markup, "C.svelte", callables);
}

describe("validateMarkup: regex literals after whitespace (PR #11 review)", () => {
  // A regex holding `{` must be skipped as a regex. Read as division, its `{`
  // unbalances the expression and the rest of the file goes unchecked.
  it.each([
    ["no space", "<p>{s.match(/{/)}</p><p>{addTax(1)}</p>"],
    ["space before the regex", "<p>{s.match( /{/ )}</p><p>{addTax(1)}</p>"],
    ["regex after `= `", "<button on:click={() => ok = /{/.test(s)}>x</button><p>{addTax(1)}</p>"],
    ["`}` inside a regex argument", "<p>{ addTax(1, 2, / }/) }</p>"],
  ])("%s: the wrong-arity call is still reported", (_, markup) => {
    expect(() => check(markup)).toThrow(/addTax expects 2 arguments/);
  });

  it("division after whitespace is still division", () => {
    expect(check("<p>{a / b}</p><p>{addTax(1, 2)}</p>")).toEqual([]);
  });
});

describe("validateMarkup: an expression with no end is reported, not passed", () => {
  it("warns with the position where checking stopped", () => {
    const warnings = check("<p>ok</p>\n<p>{ broken(</p>\n<p>{addTax(1)}</p>");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/^C\.svelte:2:4 - /);
    expect(warnings[0]).toMatch(/not checked/);
  });

  it("still checks the expressions before that point", () => {
    expect(() => check("<p>{addTax(1)}</p>\n<p>{ broken(</p>")).toThrow(/addTax expects 2 arguments/);
  });

  it("a fully balanced file has no warnings", () => {
    expect(check("<p>{addTax(1, 2)}</p>")).toEqual([]);
  });
});
