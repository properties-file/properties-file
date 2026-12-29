# Downlevel transform

A type-aware build step that lets shipped source code use modern JavaScript APIs while the
published artifacts stay ES5-compatible (down to Node.js 0.4). Source stays readable and
idiomatic; compatibility is produced mechanically at build time.

## The idea

Backward compatibility is handled by three cooperating mechanisms, each owning one layer:

1. **Syntax** — TypeScript (and esbuild/SWC) transpile modern syntax (arrow functions, classes,
   template literals, destructuring) to ES5 mechanically; nothing needs to be restricted at
   source level.
2. **Iteration** — SWC's `iterableIsArray` assumption lowers `for...of` and spread to plain
   index-based code with no `Symbol.iterator` dependency (see the SWC step in
   `src/build-scripts/build.ts`). Safe because the local `local/array-iteration-only` ESLint rule
   proves shipped code only iterates arrays: it type-checks every `for...of` target, every
   iterable spread (in calls, array literals, and `new` expressions — object spread is exempt,
   it lowers to property copying), and every array-destructuring `ArrayPattern` — covering
   variable declarations, `for...of` loop bindings, function parameters, and nested patterns —
   against an array/tuple type.
3. **Runtime APIs** — this directory. Methods like `String#includes` cannot be "transpiled":
   the method simply does not exist on an old runtime. Instead, each supported API is
   **rewritten** into an equivalent ES5 expression (e.g. `x.includes(y)` →
   `x.indexOf(y) !== -1`) before compilation, using the TypeScript type checker to know what is
   being rewritten (a `string` receiver, an array, a numeric element type, …). One piece of
   syntax is handled here too, because the compilers used here do not lower it: the `u` flag of
   a RegExp literal (see [RegExp `u` flag](#regexp-u-flag)).

Two verification layers make the guarantee provable rather than aspirational:

- **Artifact gate** — the build runs every es-x `restrict-to-es5` rule against the built output
  itself, in es-x's **aggressive mode** (see `src/build-scripts/verify-es5-output.ts`). This is
  the ONLY place ES5 compatibility is checked — deliberately not at source level, where covered
  APIs would need exception lists and generated code (emitted helpers, toolchain output) is
  invisible anyway. Aggressive mode is what makes the gate real: without type information,
  es-x's prototype-method rules only fire on literal receivers, so a plain
  `variable.includes(...)` — the shape every real escape takes — would otherwise pass
  unreported. On the output the check is exceptionless: every covered API has already been
  rewritten away, so anything modern that remains is a build-pipeline bug. The only exempt
  regions are SWC's own compatibility helpers, matched by parsing each file against a closed
  allowlist of exact helper names — an unknown helper name fails the build rather than being
  silently exempted. Note the gate only understands ECMAScript — runtime-specific host APIs are
  kept out of shipped code by the `no-restricted-globals` runtime-agnostic ban in
  `eslint/config.ts` instead.
- **Behavioral proof** — the functional replay tests (`tests/functional/`) execute the built
  artifacts on Node.js 0.4 in CI.

## How it runs

`transform.ts` (invoked at the start of `npm run build`, before `tsc`) loads the repository's
sources through ts-morph with the root `tsconfig.json`, applies the rewrite catalog to a copy of
every file, and writes the result to a shadow tree at `./.transformed-src/`. The build then
compiles the shadow tree (`tsc -p tsconfig.build.json`, and esbuild bundles the main entry from
it) — the real `src/` is never modified. The shadow tree is deleted at the end of the build.

## Files

| File                 | Role                                                                   |
| -------------------- | ---------------------------------------------------------------------- |
| `transform.ts`       | Orchestrator: shadow-tree copy, rewrite, self-verification.            |
| `catalog.ts`         | The rewrite catalog — one rule per supported API shape.                |
| `helpers.ts`         | Shared predicates (type checks, the simple-expression rule, refusals). |
| `emitted-helpers.ts` | Helper functions emitted into the shadow tree for non-inline rewrites. |

## The safety model

Two principles keep the transform small and provably correct:

- **Evaluation-order preservation.** A rewrite that references each operand exactly once, in the
  original order (e.g. `includes` → `indexOf`), accepts arbitrary expressions — nothing about
  the operands needs to be validated, because nothing is duplicated or reordered.
- **The simple-expression rule.** A rewrite whose inline output would reference an operand twice
  (e.g. `endsWith` → `s.slice(s.length - p.length) === p` uses both operands twice) only inlines
  when the operands are guaranteed effect-free and idempotent: identifiers, `this`, and literals.
  Property chains (`o.x`) are deliberately excluded — any link may be an accessor, and
  duplication would change how many times the getter runs. Everything else falls back to a small
  typed **helper function** emitted into the file (see `emitted-helpers.ts`) — full support,
  single evaluation, no silent behavior change.

Every emitted helper implements the exact ECMAScript semantics of the method it replaces —
including argument clamping and `NaN` handling — and is tested for **runtime equivalence**
against the native method across edge-input matrices (see the "runtime equivalence" tests in
`tests/downlevel-transform.test.ts`). The same equivalence discipline applies to **inline**
rewrite shapes (e.g. the `indexOf(...) !== -1` form): the catalog-rewritten expression text is
compiled and executed directly (never hand-re-implemented in the test), and checked against the
native method across the same kind of edge-input matrix — see "Runtime equivalence for INLINE
rewrite shapes" in the same test file. This is not a redundant duplicate of the helper tests: a
`split`/`join` fast path once looked correct by inspection but diverged from native `replaceAll`
for an empty search value, a case only an equivalence test (not a read of the code) would catch.

The transform refuses (fails the build with a `file:line` diagnostic) only for constructs whose
semantics do not exist in ES5 at all, or that would always throw natively: an `Array#entries()`
iterator that escapes a `for...of`; a `for...of .entries()` binding where the index position
isn't a plain identifier (a rest element or default value there is meaningless — `entries()`
always yields exactly one index and one value per iteration); `replaceAll` with a RegExp search
value that lacks the `g` flag (native `replaceAll` always throws `TypeError` for this, so failing
the build is strictly better than shipping a call that always throws). It also refuses a RegExp
literal whose `u` flag is not proven to change nothing: ES5 has no such flag, and the proof
leaves out patterns that would be fine (see [RegExp `u` flag](#regexp-u-flag)). Refusal messages
state the semantic reason.

## Supported APIs

| API                                           | Rewrite                                                                 |
| --------------------------------------------- | ----------------------------------------------------------------------- |
| `String#includes` / `Array#includes`          | `indexOf(...) !== -1`; literal-array receivers become a `===`           |
|                                               | comparison chain; numeric arrays use a NaN-safe helper.                 |
| `String#startsWith` (with/without pos)        | `lastIndexOf(p, 0) === 0`; position form uses a helper.                 |
| `String#endsWith` (with/without pos)          | Slice comparison; non-simple operands / position use a helper.          |
| `Object.hasOwn`                               | `Object.prototype.hasOwnProperty.call(...)`.                            |
| `Array#toSorted` / `Array#toReversed`         | `slice().sort(...)` / `slice().reverse()`.                              |
| `String#replaceAll` (global RegExp literal)   | `.replace(...)` directly (`replace`/`replaceAll` share the algorithm    |
|                                               | for a global RegExp); a literal missing the `g` flag is a build error.  |
| `String#replaceAll` (non-literal RegExp)      | Helper: checks `.global` at run time, then `.replace(...)`.             |
| `String#replaceAll` (string search, function) | Helper implementing the native per-match replacer contract.             |
| `String#replaceAll` (string search, string)   | `split(a).join(b)` only for a non-empty literal search and a `$`-free   |
|                                               | literal replacement (the only case a plain split/join is exact —        |
|                                               | `replaceAll` still applies GetSubstitution, and an empty search inserts |
|                                               | at every boundary position); helper otherwise.                          |
| `Number.parseInt` / `Number.parseFloat`       | Global `parseInt` / `parseFloat`.                                       |
| `` String.raw`...` ``                         | Constant-folded literal; substitutions become concatenation.            |
| `Array#entries` (in `for...of`)               | Block-wrapped index loop: the receiver is captured once into a fresh    |
|                                               | local, the loop counter is a fresh name the body cannot reach (so       |
|                                               | assigning to the user's bindings never changes iteration, matching      |
|                                               | native `for...of`), and the body is copied verbatim, comments included. |
|                                               | The value position may itself be a nested destructuring pattern.        |
|                                               | Labeled loops are refused (a label cannot target the wrapping block).   |
| `String#at` / `Array#at`                      | Direct indexing for integer literals; helper for anything else.         |
| `Number.isNaN`                                | `(x !== x)` for a simple number-typed operand; helper otherwise.        |
| `Number.isFinite`                             | Global `isFinite(x)` for a number-typed operand; helper otherwise.      |
| `Number.isInteger` / `Number.isSafeInteger`   | Helper (always — no allocation-free inline ES5 form).                   |
| `Number.EPSILON` / `MAX_SAFE_INTEGER` /       | Constant-folded numeric literal (`MIN_SAFE_INTEGER` is parenthesized).  |
| `MIN_SAFE_INTEGER`                            |                                                                         |
| `Array#find` / `findIndex` / `findLast` /     | Helper (always): forward/backward loop, `predicate.call(thisArg, ...)`. |
| `findLastIndex`                               |                                                                         |
| `String#repeat`                               | Helper with exact `RangeError` semantics for negative/infinite counts.  |
| `String#padStart` / `padEnd`                  | Helper with exact fill/truncation semantics.                            |
| `Object.values` / `Object.entries`            | Helper: `Object.keys` loop (same own-enumerable-key order).             |
| `Array#toSpliced`                             | Helper: `slice()` copy, then `.splice(...)` the copy.                   |
| RegExp literal with the `u` flag              | The same literal without the flag, for a pattern proven to behave the   |
|                                               | same without it; a build error otherwise.                               |

## RegExp `u` flag

Source patterns carry the `u` flag (`regexp/require-unicode-regexp`), which is ES2015: SWC would
compile `/x/u` to `RegExp("x", "u")`, a `SyntaxError` on an ES5 engine. The catalog removes
the flag instead, which is only right for a pattern that matches the same without it (only
the RegExp itself still tells: its text, and its `unicode` and `flags` properties). The entry takes a
pattern as such when all of the following holds. This leaves out patterns that would be fine,
and none that would not:

- **No `i` flag**, on the literal or on a group (`(?i:k)`). The two ways of matching do not
  fold case alike: with `u`, `k` also matches U+212A (Kelvin sign) and `s` U+017F. A group that
  changes flags is refused whatever it changes.
- **No escape that exists with the flag only** (`\u{FEFF}`, `\p{L}`), **and no character outside
  the Basic Multilingual Plane**, or half of one: without the flag, such a character is two.
- **Every class or escape that matches a character matches the same ones either way, and never
  half of a character outside the Basic Multilingual Plane.** This leaves out `.`, `\S` or
  `[^a]`: they match such a character whole with the flag, and one half at a time without it.
- **Every match consumes at least one character.** Matching starts again at every code unit
  without the flag, and at every character with it, so a pattern that can match nothing
  (`/x*/g`, `/\B/`) may be found between the two halves of such a character without the flag
  only.

The pattern is read with `@eslint-community/regexpp`, the parser of ESLint. The sets of
characters and the lengths of matches come from `regexp-ast-analysis`, the library the rules of
`eslint-plugin-regexp` are built on. The automatic fix of
`regexp/require-unicode-regexp` is not the proof: it adds the flag to `/x*/g`.

A literal that is not a valid pattern, with the flag or without it, is refused as well.

What to do with a pattern the entry refuses depends on the reason:

- **Write it so that it matches the same either way**, and keep the flag. `\uFEFF` does where
  `\u{FEFF}` does not: `unicorn/prefer-unicode-code-point-escapes` asks for the second, so the
  line is exempted from it, as in `src/index.ts`. The same goes for `[0-9A-Fa-f]`, where
  `regexp/use-ignore-case` asks for the `i` flag.
- **Or write the pattern that is right without the flag**, since that is the one ES5 runs,
  remove the flag, and exempt the line from `regexp/require-unicode-regexp` with the reason, as
  `REGEX_ESCAPE_UNICODE` is in `src/escape/index.ts`: it has to match each half of a character
  on its own. Removing the flag alone is not enough when the pattern needs it: `\p{L}` without
  the flag is the letters `p{L}`.

Only literals are rewritten. A pattern built with `new RegExp(...)` is left as it is: in shipped
code it is written without the flag and exempted too, since the ES5 output gate refuses the flag.

## Adding a catalog entry

The catalog, the ESLint configuration, and the tests must stay consistent. The checklist:

1. **Rule** — add the rewrite to `catalog.ts` (and register it in `CATALOG_RULES`). Decide which
   safety class it is in: operands-used-once (accept anything) or operand-duplicating (inline
   for simple operands, emitted helper otherwise — add the helper to `emitted-helpers.ts`).
2. **Tests** — in `tests/downlevel-transform.test.ts`: positive rewrite cases (exact expected
   output), a helper-fallback case if applicable, and a **runtime-equivalence test for every
   rewrite shape the entry introduces — inline or emitted helper alike** — against the native
   method it replaces, covering the ECMAScript edge cases (negative/oversized positions, empty
   strings, `NaN`, etc.). For an emitted helper, compile `HELPER_SOURCE[name]` and execute it
   (see `compileHelper`); for an inline shape, extract and execute the exact rewritten expression
   text from a `rewrite()`-transformed source file (see `compileRewrittenExpression` /
   `extractRewrittenExpression`) — never hand-re-implement the rewrite's logic in the test, since
   that can reproduce (and hide) the same bug the rewrite itself has. This is not optional for
   "obviously correct" inline shapes: the `replaceAll` split/join fast path looked correct by
   inspection twice (missing first the `$`-substitution case, then the empty-search case) before
   equivalence testing caught both.
3. **ESLint** — usually nothing: ES5 compatibility is checked on the built output (the artifact
   gate), not at source level, and the lazy policy (see the `UNICORN_MODERN_API_RULES` doc in
   `eslint/config.ts`) keeps uncovered-API rules active — covering the API simply makes their
   suggestions buildable. If the rule was previously parked in `UNICORN_MODERN_API_RULES` (a
   documented decision), remove its entry only if the catalog now covers the rule's entire
   suggestion surface.
4. **Source** — modernize call sites the newly-enabled rules flag.
5. **Verification** — `npm run build` must stay green end to end, and for call sites that
   existed before in hand-written ES5 form, the rebuilt `dist/` files should be byte-identical
   to their previous build (the modern source form must round-trip to exactly the code that was
   there before). The Node.js 0.4 compat test (`npm run test-node-compat`) is the behavioral
   backstop.

## Troubleshooting

- **Build fails with a "cannot downlevel this usage" error** — a source file uses a supported
  API in one of the few genuinely unsupported (non-ES5-expressible) forms, or a RegExp literal
  whose `u` flag is not proven to change nothing. The message includes the location, the
  offending code, and the fix.
- **Build fails with "catalog rule … still matched after the rewrite pass"** — an internal bug
  in a catalog rule (its matcher and its rewrite disagree about what it handles); fix the rule,
  not the source.
- **A functional replay test fails but Jest passes** — see `tests/functional/README.md`; if the
  failing module uses a catalog API, suspect the rewrite first and compare the module's built
  output against the equivalent hand-written form.
