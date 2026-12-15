import fc from "fast-check";


export const ARITH_OPS = fc.constantFrom("+", "-", "*");
export const smallInt = fc.integer({ min: -20, max: 20 });

export const leadBlank = fc.constantFrom("", "", "\n");
export const sep = fc.constantFrom("\n", "\n\n", "\n\n\n");

export const MODULE_NAME = "SveltePurs.Property.M1";

/**
 * Renders a small, well-formed reactive module fragment whose semantics are
 * fully determined by the generated choices: two derived reactive vars
 * (`out1` with one read, `out2` with two), three initializers and a plain
 * curried function. Every bound variable name and operator/constant is
 * parameterized so a property can compute the expected result in JS.
 */
export const moduleArb = fc.record({
  a: smallInt,
  b: smallInt,
  c: smallInt,
  init: fc.integer({ min: 0, max: 50 }),
  op1: ARITH_OPS,
  op2: ARITH_OPS,
  d: smallInt,
  e: smallInt,
});

/** Render a PS integer literal; negatives must be parenthesized (`-1` alone
 * parses as subtraction and fails to type-check). */
export const lit = (n: number): string => (n < 0 ? `(${n})` : String(n));

export function renderModule(m: {
  a: number;
  b: number;
  c: number;
  init: number;
  op1: string;
  op2: string;
  d: number;
  e: number;
}, separator: string = "\n"): string {
  return [
    "add :: Int -> Int -> Int",
    "add x y = x + y",
    "",
    "count :: ReactiveVar Int",
    `count = reactive (pure ${lit(m.init)})`,
    "",
    "r1 :: ReactiveVar Int",
    `r1 = reactive (pure ${lit(m.a)})`,
    "",
    "r2 :: ReactiveVar Int",
    `r2 = reactive (pure ${lit(m.b)})`,
    "",
    "out1 :: ReactiveVar Int",
    "out1 = reactive do",
    "  m <- read r1",
    `  pure (m ${m.op1} ${lit(m.c)})`,
    "",
    "out2 :: ReactiveVar Int",
    "out2 = reactive do",
    "  m <- read r1",
    "  n <- read r2",
    `  pure ((m ${m.op2} ${lit(m.d)}) * (n * ${lit(m.e)}))`,
    "",
  ].join(separator);
}

export function expectedOut1(m: { a: number; c: number; op1: string }): number {
  switch (m.op1) {
    case "+":
      return m.a + m.c;
    case "-":
      return m.a - m.c;
    default:
      return m.a * m.c;
  }
}

export function expectedOut2(m: { a: number; b: number; d: number; e: number; op2: string }): number {
  const left = m.op2 === "+" ? m.a + m.d : m.op2 === "-" ? m.a - m.d : m.a * m.d;
  return left * (m.b * m.e);
}
