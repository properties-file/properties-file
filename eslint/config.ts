import path from 'node:path'

import eslintJs from '@eslint/js'
import { defineConfig } from 'eslint/config'
import { createTypeScriptImportResolver } from 'eslint-import-resolver-typescript'
import { flatConfigs as importXPluginFlatConfigs } from 'eslint-plugin-import-x'
import jestPlugin from 'eslint-plugin-jest'
import jsdocPlugin from 'eslint-plugin-jsdoc'
import { configs as packageJsonConfigs } from 'eslint-plugin-package-json'
import preferArrowFunctionsPlugin from 'eslint-plugin-prefer-arrow-functions'
import prettierRecommendedConfig from 'eslint-plugin-prettier/recommended'
import { configs as regexpConfigs } from 'eslint-plugin-regexp'
import tsdocPlugin from 'eslint-plugin-tsdoc'
import unicornPlugin from 'eslint-plugin-unicorn'
import * as jsoncParser from 'jsonc-eslint-parser'
import { configs as tsEslintConfigs } from 'typescript-eslint'

import { arrayIterationOnlyRule } from './rules/array-iteration-only'

/** Project root directory (one level up from eslint/). */
const ROOT_DIR = path.resolve(import.meta.dirname, '..')

const TYPESCRIPT_FILES = ['**/*.ts', '**/*.mts', '**/*.cts']

/**
 * Unicorn rules that push modern APIs, disabled in shipped code (and re-enabled for non-shipped
 * files, which run on modern Node.js).
 *
 * This list is deliberately minimal. The general policy for modern-API rules is *lazy*: rules
 * whose suggestions the downlevel catalog does not (yet) cover stay ACTIVE. If one ever fires —
 * new code, or a unicorn upgrade adding rules — the build makes it impossible to miss: the
 * `eslint --fix` step may modernize the source, and the build's ES5 output gate then rejects
 * the uncovered API. That failure is the decision point, made when a real use case exists:
 *
 * 1. Cover the API in the downlevel catalog (see src/build-scripts/downlevel/README.md), or
 * 2. add the rule here with the decision documented (reverting any autofix), or
 * 3. keep the ES5-expressible form and suppress the single site with a justification (or turn
 *    the rule off for a file that has many such sites, as for `unicorn/prefer-code-point`).
 *
 * Nothing is parked here preemptively. Every push a rule can make is immediately checked by a
 * precise counterpart: uncovered ES APIs fail the build's ES5 output gate; runtime-specific
 * host APIs (which that gate cannot see — es-x only knows ECMAScript) fail the
 * `no-restricted-globals` runtime-agnostic ban (see {@link RESTRICTED_RUNTIME_GLOBALS}); and
 * non-array iteration (e.g. a `prefer-direct-iteration` suggestion targeting a non-array
 * iterable) fails `local/array-iteration-only`, in the same lint pass.
 *
 * Rules disabled for project-wide *domain* reasons (rather than ES5 compatibility) do not
 * belong here either — this list is re-enabled as errors for non-shipped files, which only
 * makes sense for compatibility-driven exclusions. Domain preferences live with the other
 * unicorn overrides below.
 */
const UNICORN_MODERN_API_RULES: string[] = []

/**
 * Set a list of ESLint rules to a given severity level.
 *
 * @param rules - The rule names to configure.
 * @param level - The severity level to apply ('off' to disable, 'error' to enforce).
 *
 * @returns An object mapping each rule name to the specified severity level.
 */
const setRules = (rules: string[], level: 'off' | 'error'): Record<string, 'off' | 'error'> =>
  Object.fromEntries(rules.map((rule) => [rule, level]))

/**
 * typescript-eslint rules from `stylisticTypeChecked` that suggest ES2015+ runtime APIs
 * (not transpilable by TypeScript or SWC). Mirrors {@link UNICORN_MODERN_API_RULES}:
 * disabled in shipped code to maintain backward compatibility, re-enabled for non-shipped files.
 *
 * Intentionally empty: the downlevel catalog's find-family coverage (`find`/`findIndex`/
 * `findLast`/`findLastIndex`) covers the entire suggestion surface of the one candidate rule
 * (`@typescript-eslint/prefer-find`). An entry belongs here only if it suggests a runtime API
 * the downlevel catalog does not (yet) rewrite.
 */
const TS_ESLINT_MODERN_API_RULES: string[] = []

/**
 * Globals whose presence marks runtime-specific code. The core library is runtime-agnostic —
 * usable from browsers, Node.js, and every bundler — so shipped code may only use the
 * ECMAScript language itself plus explicitly-passed inputs. Node.js-only, browser-only, and
 * host-environment APIs are all banned (bundler integration plugins are exempted below — they
 * run inside Node.js-based build tools by nature).
 *
 * This is also what makes the lazy modern-API-rule policy (see UNICORN_MODERN_API_RULES) safe
 * for host APIs: the build's ES5 output gate only understands ECMAScript, so a lint autofix
 * pushing a host API (e.g. `queueMicrotask`) would otherwise ship undetected by every static
 * layer. With this ban, any such push fails source linting immediately.
 */
const RESTRICTED_RUNTIME_GLOBALS = [
  // Node.js / host APIs.
  'process',
  'Buffer',
  'setImmediate',
  'queueMicrotask',
  'structuredClone',
  'fetch',
  'URL',
  'URLSearchParams',
  'AbortController',
  'AbortSignal',
  'TextEncoder',
  'TextDecoder',
  'performance',
  'crypto',
  'setTimeout',
  'setInterval',
  'clearTimeout',
  'clearInterval',
  // Browser-only APIs.
  'window',
  'document',
  'navigator',
  'localStorage',
  'sessionStorage',
].map((name) => ({
  name,
  message:
    'Shipped code must stay runtime-agnostic (ECMAScript only) — this API is unavailable on ' +
    'some supported runtimes.',
}))

/**
 * No `Boolean` conversion: a value is compared with the one that is meant (`=== true`,
 * `!== undefined`, `!== ''`). A conversion differs from such a comparison in two ways. It
 * gives a result for values the types exclude, which the code does not handle: the types are
 * the contract of the package. And it takes `''` and `0` for a missing value, when they are
 * a valid key or value and a valid index. Both hold whether `Boolean` is called or passed as
 * a callback (`.filter(Boolean)`, `.some(Boolean)`).
 */
const BOOLEAN_CONVERSION_RESTRICTIONS = [
  {
    selector: "CallExpression[callee.name='Boolean']",
    message:
      'Compare with the value that is meant instead (`=== true`, `!== undefined`, ' +
      "`!== ''`): `Boolean()` takes `''` and `0` for a missing value, and gives a result " +
      'for values the types exclude, which are not handled.',
  },
  {
    selector: "CallExpression > Identifier.arguments[name='Boolean']",
    message:
      'Pass a function that compares with the value that is meant instead ' +
      "(`(value) => value !== undefined`): `Boolean` takes `''` and `0` for a missing value, " +
      'and gives a result for values the types exclude, which are not handled.',
  },
]

export default defineConfig(
  // Files to ignore (replaces `.eslintignore`).
  {
    // ESLint ignores `node_modules` and dot-files by default.
    // @see https://eslint.org/docs/latest/user-guide/configuring/ignoring-code
    ignores: [
      // Distribution (compiled code).
      'dist/',
      // Legacy subpath resolution stubs, generated from the `exports` map by the build (see
      // src/build-scripts/generate-subpath-stubs.ts).
      'bundler/',
      'editor/',
      'escape/',
      'parser/',
      'unescape/',
      // Downlevel transform shadow tree (see src/build-scripts/downlevel/), regenerated per build.
      '.transformed-src/',
      // Jest files.
      'coverage/',
      // Asset (static) files.
      'assets/',
      // Performance generated files (results, caches, snapshots).
      'performance/**/.*/',
      // Type declarations don't need linting.
      '**/*.d.ts',
      // Intentionally ES5 (must execute on Node.js 0.4 via the compat Docker image).
      'tests/functional/run-cjs.js',
      // Generated file (golden.json scenario fixtures produced by generate.ts).
      'tests/functional/golden.json',
      // Minimal CommonJS marker (mirrors dist/cjs/package.json), not a publishable package.
      'tests/functional/package.json',
    ],
  },
  // ESLint core recommended rules. typescript-eslint's presets (below) switch off the core
  // rules TypeScript itself already enforces and enable only a handful of the others.
  // @see https://eslint.org/docs/latest/rules/
  eslintJs.configs.recommended,
  // Regular expression correctness and clarity.
  // @see https://github.com/ota-meshi/eslint-plugin-regexp
  regexpConfigs['flat/recommended'],
  // Prettier recommended configs.
  // @see https://github.com/prettier/eslint-plugin-prettier
  prettierRecommendedConfig,
  // Unicorn recommended configs.
  // @see https://github.com/sindresorhus/eslint-plugin-unicorn
  unicornPlugin.configs.recommended,
  // Local project-specific rules (see eslint/rules/).
  { plugins: { local: { rules: { 'array-iteration-only': arrayIterationOnlyRule } } } },
  // TypeScript configuration, for every TypeScript file in the repository. Typed linting uses
  // the TypeScript project service: each file is checked against the nearest `tsconfig.json`
  // that includes it (root for src/, then one per tests/, performance/, release/, utilities/,
  // eslint/ and src/build-scripts/), exactly as an editor would.
  // @see https://typescript-eslint.io/packages/parser#projectservice
  {
    files: [...TYPESCRIPT_FILES],
    extends: [
      // TypeScript ESLint recommended configs.
      // @see https://typescript-eslint.io/getting-started/
      tsEslintConfigs.strictTypeChecked,
      tsEslintConfigs.stylisticTypeChecked,
      // Make sure that imports are valid.
      // @see https://github.com/un-ts/eslint-plugin-import-x
      importXPluginFlatConfigs.recommended,
      importXPluginFlatConfigs.typescript,
    ],
    plugins: {
      'prefer-arrow-functions': preferArrowFunctionsPlugin,
      tsdoc: tsdocPlugin,
      jsdoc: jsdocPlugin,
    },
    languageOptions: {
      parserOptions: {
        projectService: {
          // The project service only looks for a `tsconfig.json` in a file's own directory and
          // its ancestors. For the root `eslint.config.ts` that is the root one, which only
          // covers src/, so the file is checked with the eslint/ project's compiler options.
          allowDefaultProject: ['eslint.config.ts'],
          defaultProject: 'eslint/tsconfig.json',
        },
        tsconfigRootDir: ROOT_DIR,
      },
    },
    settings: {
      'import-x/resolver-next': [createTypeScriptImportResolver()],
      jsdoc: { mode: 'typescript' },
    },
    rules: {
      /**
       * ES5 runtime compatibility is deliberately NOT linted at source level: the downlevel
       * transform (src/build-scripts/downlevel/) rewrites modern APIs before compilation, and
       * the authoritative, exceptionless check runs against the BUILT output (the es-x
       * "verify ES5 output" step in src/build-scripts/build.ts). An uncovered modern API is
       * therefore caught by the build, not the editor — see the lazy policy documented on
       * {@link UNICORN_MODERN_API_RULES}.
       */
      // The core library is runtime-agnostic: no Node.js-only or browser-only APIs in shipped
      // code (see RESTRICTED_RUNTIME_GLOBALS; bundler plugins and non-shipped files are
      // exempted in their own blocks below).
      'no-restricted-globals': ['error', ...RESTRICTED_RUNTIME_GLOBALS],
      // Error handling uses the shared noThrow()/NormalizedError pattern instead of try/catch:
      // caught values are typed (never an ad-hoc `unknown` narrowing dance) and results stay in
      // the enclosing scope. The helper file itself hosts the only permitted try/catch (see its
      // exemption block below). Shipped code under src/ currently needs no error handling at
      // all — if it ever does, this rule firing there is the decision point (the helper would
      // add bundle bytes, so shipped code must not silently import it).
      //
      // The same rule refuses `Boolean` conversions (see BOOLEAN_CONVERSION_RESTRICTIONS).
      'no-restricted-syntax': [
        'error',
        ...BOOLEAN_CONVERSION_RESTRICTIONS,
        {
          selector: 'TryStatement',
          message:
            'Use noThrow()/isNormalizedError() from utilities/no-throw.ts instead of ' +
            'try/catch for typed, consistent error handling.',
        },
      ],
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['node:*'],
              message:
                'Shipped code must stay runtime-agnostic (ECMAScript only) — Node.js modules ' +
                'are unavailable on other supported runtimes.',
            },
          ],
        },
      ],
      // Prove `for...of`/spread/array destructuring only target arrays, so the ES5 downlevel's
      // `iterableIsArray` assumption is safe (see src/build-scripts/build.ts). Disabled for
      // non-shipped files below, which never pass through the ES5 downlevel.
      'local/array-iteration-only': 'error',
      // Sort import declarations by group (builtin → external → internal → parent → sibling → index).
      // @see https://github.com/un-ts/eslint-plugin-import-x/blob/master/docs/rules/order.md
      'import-x/order': [
        'error',
        {
          groups: [
            'builtin',
            'external',
            'internal',
            'parent',
            'sibling',
            'index',
            'object',
            'type',
          ],
          'newlines-between': 'always',
          alphabetize: { order: 'asc', caseInsensitive: true },
        },
      ],
      // Sort named specifiers within a single import statement (e.g., { b, a } → { a, b }).
      // Declaration sorting is handled by import-x/order above, so it is disabled here.
      // @see https://eslint.org/docs/latest/rules/sort-imports
      'sort-imports': [
        'error',
        {
          ignoreCase: true,
          ignoreDeclarationSort: true,
          ignoreMemberSort: false,
        },
      ],
      // Flag usage of APIs marked with the `@deprecated` JSDoc tag.
      // @see https://typescript-eslint.io/rules/no-deprecated/
      '@typescript-eslint/no-deprecated': 'error',
      // Make sure there is always a space before comments.
      // @see https://eslint.org/docs/latest/rules/spaced-comment
      'spaced-comment': ['error'],
      // Prevent omission of curly brace (e.g. same-line if/return).
      // @see https://eslint.org/docs/latest/rules/curly
      curly: ['error'],
      // Forbid `console.log` in shipped code; allow `warn`/`error` for legitimate diagnostics.
      // Disabled in the "Non-shipped files" block below for build scripts, tests, and performance scripts.
      // @see https://eslint.org/docs/latest/rules/no-console
      'no-console': ['warn', { allow: ['warn', 'error'] }],
      // Validates that TypeScript doc comments conform to the TSDoc specification.
      // @see https://tsdoc.org/pages/packages/eslint-plugin-tsdoc/
      'tsdoc/syntax': 'warn',
      // TSDoc completeness: `tsdoc/syntax` above only validates syntax of comments that exist;
      // the jsdoc rules below make documentation mandatory (presence, one @param per parameter
      // with matching names, @returns on value-returning functions, non-empty descriptions).
      // Type annotations in braces are deliberately NOT required (`require-param-type`/
      // `require-returns-type` stay off): types live in TypeScript, which is TSDoc style.
      // @see https://github.com/gajus/eslint-plugin-jsdoc
      'jsdoc/require-jsdoc': [
        'error',
        {
          require: {
            FunctionDeclaration: true,
            MethodDefinition: true,
            ClassDeclaration: true,
          },
          contexts: [
            'VariableDeclarator > ArrowFunctionExpression',
            'TSInterfaceDeclaration',
            'TSTypeAliasDeclaration',
            'TSEnumDeclaration',
            'PropertyDefinition',
            'TSInterfaceDeclaration TSPropertySignature',
            'TSInterfaceDeclaration TSMethodSignature',
          ],
        },
      ],
      'jsdoc/require-description': 'error',
      'jsdoc/require-param': 'error',
      'jsdoc/require-param-description': 'error',
      'jsdoc/check-param-names': 'error',
      'jsdoc/require-returns': 'error',
      'jsdoc/require-returns-description': 'error',
      // Documentation must say more than the name it documents already does.
      // @see https://github.com/gajus/eslint-plugin-jsdoc/blob/main/docs/rules/informative-docs.md
      'jsdoc/informative-docs': 'error',
      // Enforces explicit return types on functions and class methods to avoid unintentionally breaking contracts.
      // @see https://typescript-eslint.io/rules/explicit-module-boundary-types/
      '@typescript-eslint/explicit-function-return-type': 'error',
      // Enforces consistent type imports.
      // @see https://typescript-eslint.io/rules/consistent-type-imports/
      '@typescript-eslint/consistent-type-imports': ['error', { prefer: 'type-imports' }],
      // Prefer `type` over `interface` for object shapes.
      // @see https://typescript-eslint.io/rules/consistent-type-definitions/
      '@typescript-eslint/consistent-type-definitions': ['error', 'type'],
      // Ban `as X` and `<X>foo` casts entirely.
      // @see https://typescript-eslint.io/rules/consistent-type-assertions/
      '@typescript-eslint/consistent-type-assertions': ['error', { assertionStyle: 'never' }],
      // Only values typed as strings, numbers or booleans in template literals (predictable
      // coercion); catches objects, `null` and `undefined`.
      // @see https://typescript-eslint.io/rules/restrict-template-expressions/
      '@typescript-eslint/restrict-template-expressions': [
        'error',
        {
          allowNumber: true,
          allowBoolean: true,
          // Unless told otherwise, the rule allows what the four options below turn off; `allow`
          // is its list of accepted object types (`Error`, `URL` and `URLSearchParams`).
          allow: [],
          allowAny: false,
          allowNullish: false,
          allowRegExp: false,
        },
      ],
      // No implicit truthiness on strings, numbers or optional booleans. An empty string is a
      // valid `.properties` key and value and `0` is a valid index, so `if (key)` style checks
      // are a correctness hazard in this codebase, not a style preference. Optional booleans
      // must be compared explicitly as well, because their default is not always `false`
      // (`deleteLeadingNodes` defaults to `true`, hence `!== false`).
      // @see https://typescript-eslint.io/rules/strict-boolean-expressions/
      '@typescript-eslint/strict-boolean-expressions': [
        'error',
        { allowString: false, allowNumber: false },
      ],
      // Every `switch` over a union (e.g. node `type`) must handle all of its members.
      // @see https://typescript-eslint.io/rules/switch-exhaustiveness-check/
      '@typescript-eslint/switch-exhaustiveness-check': 'error',
      // `===` and `!==` only: `==` converts its operands before it compares them.
      // @see https://eslint.org/docs/latest/rules/eqeqeq
      eqeqeq: ['error', 'always'],
      // No conversion through an operator (`!!value`, `+value`, `'' + value`): it reads as
      // something else than a conversion. (`Boolean(value)` is refused as well, see
      // BOOLEAN_CONVERSION_RESTRICTIONS: the value is compared with the one that is meant.)
      // @see https://eslint.org/docs/latest/rules/no-implicit-coercion
      'no-implicit-coercion': 'error',
      // `{ name }` and not `{ name: name }`: one way to write a property that has the name of
      // its value. Methods are left to `prefer-arrow-functions` below, which wants an arrow
      // function where this rule would want `{ run() {} }`.
      // @see https://eslint.org/docs/latest/rules/object-shorthand
      'object-shorthand': ['error', 'properties'],
      // A promise ignores what its executor returns, so a value returned there is a mistake
      // (most often an arrow function without braces).
      // @see https://eslint.org/docs/latest/rules/no-promise-executor-return
      'no-promise-executor-return': 'error',
      // No file imports itself through other files: the order in which such files load decides
      // which of them sees an export that is not set yet.
      // @see https://github.com/un-ts/eslint-plugin-import-x/blob/master/docs/rules/no-cycle.md
      'import-x/no-cycle': 'error',
      // A type is exported with `export type`, as it is imported with `import type` (see
      // `consistent-type-imports` above): a file can then be compiled without the others.
      // @see https://typescript-eslint.io/rules/consistent-type-exports/
      '@typescript-eslint/consistent-type-exports': 'error',
      // Parameters with a default value, and optional ones, come last, so that a caller can
      // leave them out.
      // @see https://typescript-eslint.io/rules/default-param-last/
      '@typescript-eslint/default-param-last': 'error',
      // A private member that is only set in the constructor says so with `readonly`.
      // @see https://typescript-eslint.io/rules/prefer-readonly/
      '@typescript-eslint/prefer-readonly': 'error',
      // A function that returns a promise is `async`: it then never throws to its caller, who
      // only has the rejected promise to handle.
      // @see https://typescript-eslint.io/rules/promise-function-async/
      '@typescript-eslint/promise-function-async': 'error',
      // No namespace or enum name in front of a member that is already in scope.
      // @see https://typescript-eslint.io/rules/no-unnecessary-qualifier/
      '@typescript-eslint/no-unnecessary-qualifier': 'error',
      // No `export {}` in a file that is a module already.
      // @see https://typescript-eslint.io/rules/no-useless-empty-export/
      '@typescript-eslint/no-useless-empty-export': 'error',
      // Types, classes, interfaces and enums are named in PascalCase.
      // @see https://typescript-eslint.io/rules/naming-convention/
      '@typescript-eslint/naming-convention': [
        'error',
        { selector: 'typeLike', format: ['PascalCase'] },
      ],
      // One blank line between the description of a documentation comment and its tags.
      // @see https://github.com/gajus/eslint-plugin-jsdoc/blob/main/docs/rules/tag-lines.md
      'jsdoc/tag-lines': ['error', 'any', { startLines: 1 }],
      // No name that hides one of an outer scope: the reader takes one for the other.
      // @see https://typescript-eslint.io/rules/no-shadow/
      '@typescript-eslint/no-shadow': 'error',
      // A function member of a type is written as a property (`run: () => void`): the method
      // form (`run(): void`) is checked less strictly for its parameters.
      // @see https://typescript-eslint.io/rules/method-signature-style/
      '@typescript-eslint/method-signature-style': 'error',
      // A function that throws says so with `@throws`. The rule does not see what an `async`
      // function throws: those are documented by hand.
      // @see https://github.com/gajus/eslint-plugin-jsdoc/blob/main/docs/rules/require-throws.md
      'jsdoc/require-throws': 'error',
      // A parameter keeps the value it was called with: a new value goes in a variable of its
      // own.
      // @see https://eslint.org/docs/latest/rules/no-param-reassign
      'no-param-reassign': 'error',
      // No variable or parameter of one letter, other than `_` for what is not used. Property
      // names are left alone: they can come from a format or a library.
      // @see https://eslint.org/docs/latest/rules/id-length
      'id-length': ['error', { min: 2, properties: 'never', exceptions: ['_'] }],
      // Off on purpose, and written here so that it stays off. A chain of conditional
      // expressions gives a constant its value in one expression, and Prettier indents each
      // level of a chain that does not fit on one line. The rule was tried: four of the seven
      // places it reported became a `let` that an `if` sets again, and a value that cannot
      // change is worth more than no nesting.
      // @see https://eslint.org/docs/latest/rules/no-nested-ternary
      'no-nested-ternary': 'off',
      // No more than five parameters. The rule only counts them, like the four rules below,
      // but the usual way to meet it changes how a call reads: options that are named, in
      // place of values whose meaning is their position. It was tried at 4 and reported four
      // functions. One had three optional parameters, and a call of it ended with
      // `false, undefined, 5`: it now takes named options. The three others have five
      // parameters that every call gives, and rewriting them was not judged worth it: hence 5.
      // @see https://eslint.org/docs/latest/rules/max-params
      'max-params': ['error', { max: 5 }],
      // Off on purpose, and written here so that they stay off. Each of these rules stops a
      // function or a file at a count: of branches, of nested blocks, of lines. A count does
      // not say whether code is hard to follow, and meeting one often means moving code: into
      // functions used once, into another file. They were tried (15, 3, 400 and 80, blank
      // lines and comments not counted). Close to half of what they reported was test code,
      // mostly `describe` blocks, and nothing in the rest was judged worth rewriting. Whether
      // code is hard to follow is for the reviews to judge.
      // @see https://eslint.org/docs/latest/rules/complexity
      // @see https://eslint.org/docs/latest/rules/max-depth
      // @see https://eslint.org/docs/latest/rules/max-lines
      // @see https://eslint.org/docs/latest/rules/max-lines-per-function
      complexity: 'off',
      'max-depth': 'off',
      'max-lines': 'off',
      'max-lines-per-function': 'off',
      // Checks members (classes, interfaces, types) and applies consistent ordering.
      // @see https://typescript-eslint.io/rules/member-ordering/
      '@typescript-eslint/member-ordering': [
        'error',
        { default: { memberTypes: ['field', 'constructor', 'method'] } },
      ],
      'prefer-arrow-functions/prefer-arrow-functions': [
        // There is no recommended configuration to extend so we have to set it here to enforce arrow functions.
        // @see https://github.com/JamieMason/eslint-plugin-prefer-arrow-functions
        'warn',
        {
          classPropertiesAllowed: false,
          disallowPrototype: false,
          returnStyle: 'unchanged',
          singleReturnOnly: false,
        },
      ],
      /**
       * Unicorn-specific configuration.
       *
       * The Unicorn plugin comes with opinionated checks, including some that we prefer disabling.
       */
      'unicorn/no-array-reduce': [
        // 'reduce' is a powerful method for functional programming patterns, use it when appropriate.
        'off',
      ],
      /**
       * Avoids circular conflict between `unicorn/no-nested-ternary` and `prettier`. Nested
       * conditional expressions are allowed in any case: see `no-nested-ternary` above.
       *
       * @see https://github.com/sindresorhus/eslint-plugin-unicorn/issues/2604
       */
      'unicorn/no-nested-ternary': 'off',
      // Prefer `forEach` over `for...of` loops for readability on modern engines.
      'unicorn/no-for-each': 'off',
      // Doesn't add a lot of value and makes numbers look odd.
      'unicorn/numeric-separators-style': 'off',
      // Not really applicable when using TypeScript (mostly triggers false positives).
      'unicorn/prefer-type-error': 'off',
      /**
       * `undefined` and `null` have distinct semantics (i.e. `undefined` means absent, while
       * `null` means explicitly set to empty). We prefer to keep both in our codebase.
       */
      'unicorn/no-null': 'off',
      /**
       * Negated conditions with an explicit else branch are sometimes the clearer reading
       * order (e.g. handling the exceptional case first); left to author judgment.
       */
      'unicorn/no-negated-condition': 'off',
      /**
       * Extracting nested-loop `break`/`continue` into functions adds call overhead and hurts
       * readability in the character-scanning parser hot paths (guarded by the benchmark suite).
       */
      'unicorn/no-break-in-nested-loop': 'off',
      /**
       * Enforce `is`/`has`/`should`-style prefixes on boolean names.
       *
       * The `ignore` list is a deliberate vocabulary decision, not (only) breaking-change
       * avoidance — this codebase intentionally uses two boolean naming conventions:
       *
       * - State-describing booleans (locals, predicates, results) use `is`/`has`/`should`
       *   prefixes, enforced by this rule (e.g. `shouldEscapeUnicode`, `hasDanglingContinuation`).
       * - Boolean option keys in the public API use imperative verb phrases describing the
       *   action to perform (`escapeUnicode`, `removeComments`, `collapseMultiline`,
       *   `deduplicateKeys`), matching the broader ecosystem convention for boolean options
       *   (e.g. TypeScript's `removeComments`, terser's `compress`).
       *
       * The `escapeKey`/`escapeValue` parameters named `escapeUnicode` mirror the option key of
       * the same name, so prefixing them would break vocabulary consistency with the options
       * they feed. The rule only checks variables, parameters and functions (`checkFields` and
       * `checkMethods` default to `never`), so renaming the parameters would not make the option
       * keys lint-enforced anyway.
       */
      'unicorn/consistent-boolean-name': ['error', { ignore: ['^escape(Unicode|Space)$'] }],
      /**
       * This rule conflicts with `prettier/prettier` and there is no way to disable the Prettier rule.
       *
       * @see https://github.com/sindresorhus/eslint-plugin-unicorn/issues/2285
       */
      'unicorn/number-literal-case': 'off',
      /**
       * Documentation comments keep their leading ` * ` on every line: it is the JSDoc/TSDoc
       * convention this codebase (and the `jsdoc`/`tsdoc` plugins, Prettier and editors) is
       * built around, and the comments ship verbatim in the published `.d.ts` files.
       */
      'unicorn/no-asterisk-prefix-in-documentation-comments': 'off',
      // `unshift`/`shift` re-index the whole array on every call (quadratic inside a loop).
      // @see https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/no-array-front-mutation.md
      'unicorn/no-array-front-mutation': 'error',
      // Block comments whose content fits on one line stay on one line.
      // @see https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/single-line-block-comment-style.md
      'unicorn/single-line-block-comment-style': ['error', 'single-line'],
      // Disable modern API rules for backward compatibility (see UNICORN_MODERN_API_RULES).
      ...setRules(UNICORN_MODERN_API_RULES, 'off'),
      // Disable typescript-eslint stylistic rules that suggest ES2015+ runtime APIs
      // (see TS_ESLINT_MODERN_API_RULES). Re-enabled in non-shipped files block below.
      ...setRules(TS_ESLINT_MODERN_API_RULES, 'off'),
    },
  },
  // Non-shipped files (build and release scripts, tests, config) only run on the development Node.js version
  // or newer (see `.nvmrc`) and should use modern APIs.
  {
    files: [
      ...TYPESCRIPT_FILES.map((pattern) => `src/build-scripts/${pattern}`),
      ...TYPESCRIPT_FILES.map((pattern) => `tests/${pattern}`),
      'eslint.config.ts',
      ...TYPESCRIPT_FILES.map((pattern) => `eslint/${pattern}`),
      ...TYPESCRIPT_FILES.map((pattern) => `performance/${pattern}`),
      ...TYPESCRIPT_FILES.map((pattern) => `release/${pattern}`),
      ...TYPESCRIPT_FILES.map((pattern) => `utilities/${pattern}`),
    ],
    rules: {
      // Non-shipped files run on modern Node.js: runtime-specific APIs and Node module imports
      // are fine here.
      'no-restricted-globals': 'off',
      'no-restricted-imports': 'off',
      // Re-enable modern unicorn rules that are disabled for backward compatibility in shipped code.
      ...setRules(UNICORN_MODERN_API_RULES, 'error'),
      // Re-enable typescript-eslint stylistic modern-API rules.
      ...setRules(TS_ESLINT_MODERN_API_RULES, 'error'),
      // Non-shipped files never pass through the ES5 downlevel; iterating any iterable is fine.
      'local/array-iteration-only': 'off',
      // Allow `console.log` for status output, benchmark results, and test diagnostics.
      // @see https://eslint.org/docs/latest/rules/no-console
      'no-console': 'off',
      // Every regular expression literal has the `u` flag: it reads a character outside the Basic
      // Multilingual Plane as one character and not as two halves, and it refuses an escape that
      // means nothing. Not in shipped code: the flag is ES2015, so the build would have to remove
      // it, and nothing proves that a pattern behaves the same without it (the fix of this rule
      // adds the flag only where it sees that behaviour is kept, but it does not look at
      // patterns that can match nothing, such as `/x*/g`).
      // @see https://ota-meshi.github.io/eslint-plugin-regexp/rules/require-unicode-regexp.html
      'regexp/require-unicode-regexp': 'error',
    },
  },
  // The downlevel transform works on ts-morph nodes, whose classes are declared with a base that
  // is an intersection (`class CallExpression extends CallExpressionBase`, where the base is
  // `Constructor<ArgumentedNode> & … & typeof LeftHandSideExpression`). The rule does not look
  // for the expected class inside such a base, so it reports every node passed where a `Node` is
  // expected, although ts-morph did create each of them from a subclass of `Node`. Upstream
  // answered that this is intended, so the rule cannot be used on ts-morph nodes.
  // @see https://github.com/typescript-eslint/typescript-eslint/issues/13214
  {
    files: TYPESCRIPT_FILES.map((pattern) => `src/build-scripts/downlevel/${pattern}`),
    rules: {
      '@typescript-eslint/no-unsafe-class-instance-assignment': 'off',
    },
  },
  // These four files read or write the format one UTF-16 code unit at a time, which is how Java
  // defines it (a `\uXXXX` escape is one code unit), so they keep `charCodeAt`, and
  // `fromCharCode` where an escape is read back. The code-point functions would give the same
  // results here: every comparison is with a character of the Basic Multilingual Plane, and what
  // is escaped is matched one code unit at a time. But `codePointAt` returns
  // `number | undefined`, and both are ES2015 functions that the downlevel catalog does not
  // rewrite: this is the third decision of the policy written on `UNICORN_MODERN_API_RULES`.
  // The rule stays on everywhere else.
  // @see https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/prefer-code-point.md
  {
    files: ['src/index.ts', 'src/escape/index.ts', 'src/parser/parse.ts', 'src/unescape/index.ts'],
    rules: {
      'unicorn/prefer-code-point': 'off',
    },
  },
  // Bundler integration plugins (shipped, but Node.js-context by nature: they run inside
  // Node.js-based build tools and legitimately read files). The runtime-agnostic restriction
  // applies to the core library only.
  {
    files: TYPESCRIPT_FILES.map((pattern) => `src/bundler/${pattern}`),
    rules: {
      'no-restricted-globals': 'off',
      'no-restricted-imports': 'off',
    },
  },
  // The noThrow error-handling module: the one place allowed to contain try/catch (it is the
  // replacement the TryStatement restriction points everyone else to), and its promise
  // handling must chain `.catch()` rather than await (awaiting would change its sync/async
  // dual return contract). The rule that refuses try/catch is set again without that
  // entry, so that what else it refuses is still refused here.
  {
    files: ['utilities/no-throw.ts'],
    rules: {
      'no-restricted-syntax': ['error', ...BOOLEAN_CONVERSION_RESTRICTIONS],
      'unicorn/prefer-await': 'off',
      'unicorn/prefer-top-level-await': 'off',
    },
  },
  // JSON files.
  { files: ['*.json'], ignores: ['**/package.json'], languageOptions: { parser: jsoncParser } },
  // package.json files.
  // @see https://github.com/JoshuaKGoldberg/eslint-plugin-package-json
  {
    ...packageJsonConfigs.recommended,
    rules: {
      ...packageJsonConfigs.recommended.rules,
      // Keep package.json keys in a predictable order.
      // @see https://github.com/JoshuaKGoldberg/eslint-plugin-package-json/blob/main/docs/rules/order-properties.md
      'package-json/order-properties': ['error'],
    },
  },
  // Jest.
  {
    files: ['tests/**/*.test.ts'],
    plugins: jestPlugin.configs['flat/recommended'].plugins,
    languageOptions: jestPlugin.configs['flat/recommended'].languageOptions,
    rules: {
      ...jestPlugin.configs['flat/recommended'].rules,
      // Recognize custom assertion helpers prefixed with `expect` (e.g. expectRoundTrip).
      'jest/expect-expect': ['warn', { assertFunctionNames: ['expect', 'expect*'] }],
      // `toEqual` ignores `undefined` properties and object types; `toStrictEqual` does not.
      // @see https://github.com/jest-community/eslint-plugin-jest/blob/main/docs/rules/prefer-strict-equal.md
      'jest/prefer-strict-equal': 'error',
      // Jest's `it`/`test` callbacks accept `void | Promise<void>`, so the rule's concern about
      // silently leaking a returned value through an arrow shorthand doesn't apply in tests.
      // @see https://typescript-eslint.io/rules/no-confusing-void-expression/
      '@typescript-eslint/no-confusing-void-expression': 'off',
    },
  },
  // Rules applying to all files.
  {
    rules: {
      'unicorn/name-replacements': [
        'error',
        {
          ignore: [
            // Commonly used "environment" abbreviation in Node.js.
            'env',
          ],
        },
      ],
      // Suggests `Map.prototype.getOrInsertComputed` (TC39 proposal, not available in any Node.js release).
      'unicorn/prefer-get-or-insert-computed': 'off',
      // Suggests `Promise.try` (ES2025, Node.js 23+) which is not available in the Node.js version used by this project.
      'unicorn/prefer-promise-try': 'off',
    },
  }
)
