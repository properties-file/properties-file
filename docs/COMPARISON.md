# Comparison with Other `.properties` Packages

<!-- comparison:updated:start (written by `npm run comparison`: do not edit by hand) -->

> **Last updated:** December 12, 2026, by `npm run comparison` (see [how it is produced](../performance/README.md#comparison-with-other-packages)). Versions compared: `properties-file` 5.0.8, `properties-reader` 3.0.1, `java-properties` 1.0.2, `properties` 1.2.1, `properties-parser` 0.6.0, `dot-properties` 1.1.2, each the latest on npm that day. The notes, the feature table and the advice at the end are kept by hand. Feel free to [open an issue](https://github.com/properties-file/properties-file/issues) if you notice something outdated.

<!-- comparison:updated:end -->

There are many `.properties` file packages on npm. This document compares the most popular ones to help you choose the right tool for your needs. The compliance cases, the timings and the sizes come from a script in this repository, run against the other packages as npm serves them and against the build of this one.

## Overview

<!-- comparison:overview:start (written by `npm run comparison`: do not edit by hand) -->

| Package                                                              | Weekly Downloads | Last Updated | Java Compliance | TypeScript   | Deps  | min+gzip  | Browser        | Node.js (declared) |
| :------------------------------------------------------------------- | ---------------: | :----------- | :-------------- | :----------- | :---- | :-------- | :------------- | :----------------- |
| [properties-reader](https://www.npmjs.com/package/properties-reader) |       12,411,703 | Jan 2026     | Basic (44%)     | Yes (v3+)    | 2     | 7.5 kB    | No             | >=18               |
| [java-properties](https://www.npmjs.com/package/java-properties)     |        5,274,229 | Jul 2019     | Basic (59%)     | Yes          | 0     | 1.3 kB    | No             | >=0.6              |
| **[properties-file](https://www.npmjs.com/package/properties-file)** |    **1,151,479** | **Dec 2026** | **Full (100%)** | **Yes**      | **0** | **989 B** | **Yes (ES5+)** | **>=0.4**          |
| [properties](https://www.npmjs.com/package/properties)               |          726,097 | Feb 2014     | Partial (84%)   | No           | 0     | 3.8 kB    | No             | >=0.10             |
| [properties-parser](https://www.npmjs.com/package/properties-parser) |          122,657 | May 2023     | Full (100%)     | Via `@types` | 0     | 2.3 kB    | No             | >=0.3.1            |
| [dot-properties](https://www.npmjs.com/package/dot-properties)       |           63,309 | Aug 2026     | Mostly (97%)    | Yes          | 0     | 2.3 kB    | Yes            | Not declared       |

> Weekly downloads are those npm reports for the week ending 2026-12-11. Sizes are minified and gzipped: the whole package for the others, and `getProperties` alone for `properties-file` (5.1 kB with its editing API, `PropertiesEditor`). The TypeScript and Browser columns are not measured: they are written by hand in the script.

<!-- comparison:overview:end -->

> **Note on `properties-reader`:** `properties-reader` works for basic `key=value` files with `#` comments — which covers many simple use cases. However, it is designed as an INI-style config parser and does not implement the Java `.properties` specification. `:` separators, whitespace separators, escape sequences, multiline continuations, and escaped characters in keys will not be handled correctly. The cases read the strings its `entries()` returns. Its `get` converts them instead: `true` becomes a boolean and `007` the number `7`, as with `properties`, and `\n`, `\r` and `\t` are decoded (the other escapes are not).

> **Note on `java-properties`:** it returns every value of a duplicated key as an array, by design. This is why it fails the duplicate keys case. Its `getLast`, which its README does not document, returns the last one.

> **Note on `properties`:** it converts values by design (`true` becomes a boolean, `007` the number `7`, an empty value `null`). Java returns strings, so three of the cases it fails come from this one choice: the empty value, the key with no value, and the typed values.

## Java Spec Compliance

<!-- comparison:compliance:start (written by `npm run comparison`: do not edit by hand) -->

Each package is run against 32 cases. A case is a small `.properties` content, and the expected result is what Java itself reads from it (`java.util.Properties.load`), not what we think it should be. The cases, the Java program and the script are in [`performance/comparison/`](../performance/comparison/). One defect of a package can fail several cases, so read a score together with the failures listed below it.

| Package             | Version |            Score | Fails in                                                                                                                |
| :------------------ | :------ | ---------------: | :---------------------------------------------------------------------------------------------------------------------- |
| **properties-file** | 5.0.8   | **32/32 (100%)** | Nothing                                                                                                                 |
| properties-parser   | 0.6.0   |     32/32 (100%) | Nothing                                                                                                                 |
| dot-properties      | 1.1.2   |      31/32 (97%) | JavaScript pitfalls (1)                                                                                                 |
| properties          | 1.2.1   |      27/32 (84%) | Comments and line endings (1), Keys and values (2), JavaScript pitfalls (2)                                             |
| java-properties     | 1.0.2   |      19/32 (59%) | Separators (2), Escapes (3), Multiline (1), Comments and line endings (3), Keys and values (2), JavaScript pitfalls (2) |
| properties-reader   | 3.0.1   |      14/32 (44%) | Separators (3), Escapes (6), Multiline (5), Comments and line endings (2), Keys and values (2)                          |

### Case by case

| Case                                                                           | properties-file | properties-reader | java-properties | properties | properties-parser | dot-properties |
| :----------------------------------------------------------------------------- | :-------------- | :---------------- | :-------------- | :--------- | :---------------- | :------------- |
| **Separators**                                                                 |                 |                   |                 |            |                   |                |
| `=` separator                                                                  | Yes             | Yes               | Yes             | Yes        | Yes               | Yes            |
| `:` separator                                                                  | Yes             | No                | Yes             | Yes        | Yes               | Yes            |
| Space separator (`key value`)                                                  | Yes             | No                | No              | Yes        | Yes               | Yes            |
| Tab separator                                                                  | Yes             | No                | No              | Yes        | Yes               | Yes            |
| Whitespace around the separator (`key  =  value`)                              | Yes             | Yes               | Yes             | Yes        | Yes               | Yes            |
| Only the first separator splits (`key=a=b:c`)                                  | Yes             | Yes               | Yes             | Yes        | Yes               | Yes            |
| **Escapes**                                                                    |                 |                   |                 |            |                   |                |
| `\n`, `\t`, `\r`, `\f` escapes in a value                                      | Yes             | No                | Yes             | Yes        | Yes               | Yes            |
| `\uXXXX` unicode escape                                                        | Yes             | No                | Yes             | Yes        | Yes               | Yes            |
| Escaped `=`, `:` and space in a key                                            | Yes             | No                | No              | Yes        | Yes               | Yes            |
| Backslash before an ordinary character is dropped (`ran\dom`)                  | Yes             | No                | No              | Yes        | Yes               | Yes            |
| Escaped backslash (`C:\\temp`)                                                 | Yes             | No                | Yes             | Yes        | Yes               | Yes            |
| Escaped `#` and `!` at the start of a key                                      | Yes             | No                | No              | Yes        | Yes               | Yes            |
| **Multiline**                                                                  |                 |                   |                 |            |                   |                |
| Value continued on the next line                                               | Yes             | No                | Yes             | Yes        | Yes               | Yes            |
| Key continued on the next line                                                 | Yes             | No                | Yes             | Yes        | Yes               | Yes            |
| An even number of trailing backslashes does not continue the line              | Yes             | No                | No              | Yes        | Yes               | Yes            |
| Three trailing backslashes: one backslash, then a continuation                 | Yes             | No                | Yes             | Yes        | Yes               | Yes            |
| A continuation line that starts with `#` is part of the value                  | Yes             | No                | Yes             | Yes        | Yes               | Yes            |
| **Comments and line endings**                                                  |                 |                   |                 |            |                   |                |
| `#` and `!` comment lines, indented or not                                     | Yes             | No                | No              | Yes        | Yes               | Yes            |
| `#` and `!` inside a value are kept                                            | Yes             | Yes               | Yes             | Yes        | Yes               | Yes            |
| Blank and whitespace-only lines                                                | Yes             | Yes               | No              | Yes        | Yes               | Yes            |
| CRLF line endings (Windows)                                                    | Yes             | Yes               | Yes             | Yes        | Yes               | Yes            |
| CR line endings (classic Mac OS)                                               | Yes             | No                | No              | No         | Yes               | Yes            |
| **Keys and values**                                                            |                 |                   |                 |            |                   |                |
| Whitespace before a key                                                        | Yes             | Yes               | Yes             | Yes        | Yes               | Yes            |
| Empty value (`key=`)                                                           | Yes             | Yes               | Yes             | No         | Yes               | Yes            |
| Key with no separator and no value                                             | Yes             | Yes               | Yes             | No         | Yes               | Yes            |
| Empty key (`=value`)                                                           | Yes             | No                | Yes             | Yes        | Yes               | Yes            |
| Whitespace at the end of a value is kept                                       | Yes             | No                | No              | Yes        | Yes               | Yes            |
| Duplicate keys: the last one wins                                              | Yes             | Yes               | No              | Yes        | Yes               | Yes            |
| Characters outside ASCII, written as they are                                  | Yes             | Yes               | Yes             | Yes        | Yes               | Yes            |
| **JavaScript pitfalls**                                                        |                 |                   |                 |            |                   |                |
| Key named `__proto__`                                                          | Yes             | Yes               | No              | No         | Yes               | No             |
| Keys named like the members every object inherits (`constructor`, `toString`…) | Yes             | Yes               | No              | Yes        | Yes               | Yes            |
| Values stay strings (`true`, `007`, `null`, `1e3`, `1.50`)                     | Yes             | Yes               | Yes             | No         | Yes               | Yes            |

### Specific failures

What each package returns where it differs from Java:

<details>
<summary><b>dot-properties</b> (31/32)</summary>

- Key named `__proto__`: returns `{ "other": "kept" }` instead of `{ "__proto__": "value", "other": "kept" }`

</details>

<details>
<summary><b>properties</b> (27/32)</summary>

- CR line endings (classic Mac OS): returns `{ "first": "onesecond=two" }` instead of `{ "first": "one", "second": "two" }`
- Empty value (`key=`): returns `{ "key": null }` instead of `{ "key": "" }`
- Key with no separator and no value: returns `{ "key": null }` instead of `{ "key": "" }`
- Key named `__proto__`: returns `{ "other": "kept" }` instead of `{ "__proto__": "value", "other": "kept" }`
- Values stay strings (`true`, `007`, `null`, `1e3`, `1.50`): returns `{ "boolean": true, "decimal": 1.5, "exponent": 1000, "nothing": null, "number": 7 }` instead of `{ "boolean": "true", "decimal": "1.50", "exponent": "1e3", "nothing": "null", "number": "007" }`

</details>

<details>
<summary><b>java-properties</b> (19/32)</summary>

- Space separator (`key value`): returns `{ "key value": "" }` instead of `{ "key": "value" }`
- Tab separator: returns `{ "key\tvalue": "" }` instead of `{ "key": "value" }`
- Escaped `=`, `:` and space in a key: throws `Bad escaped character in JSON at position 5 (line 1 column 6)`
- Backslash before an ordinary character is dropped (`ran\dom`): throws `Bad escaped character in JSON at position 5 (line 1 column 6)`
- Escaped `#` and `!` at the start of a key: returns `{ "\\!second": "two", "\\#first": "one" }` instead of `{ "!second": "two", "#first": "one" }`
- An even number of trailing backslashes does not continue the line: throws `Bad escaped character in JSON at position 7 (line 1 column 8)`
- `#` and `!` comment lines, indented or not: returns `{ "! comment": "", "! indented": "", "# indented": "", "key": "value" }` instead of `{ "key": "value" }`
- Blank and whitespace-only lines: returns `{ "": ["",""], "first": "one", "second": "two" }` instead of `{ "first": "one", "second": "two" }`
- CR line endings (classic Mac OS): throws `Bad control character in string literal in JSON at position 4 (line 1 column 5)`
- Whitespace at the end of a value is kept: returns `{ "key": "value" }` instead of `{ "key": "value   " }`
- Duplicate keys: the last one wins: returns `{ "key": ["first","last"], "other": "between" }` instead of `{ "key": "last", "other": "between" }`
- Key named `__proto__`: returns `{ "other": "kept" }` instead of `{ "__proto__": "value", "other": "kept" }`
- Keys named like the members every object inherits (`constructor`, `toString`…): throws `this.objs.hasOwnProperty is not a function`

</details>

<details>
<summary><b>properties-reader</b> (14/32)</summary>

- `:` separator: returns `{ "key:value": "" }` instead of `{ "key": "value" }`
- Space separator (`key value`): returns `{ "key value": "" }` instead of `{ "key": "value" }`
- Tab separator: returns `{ "key\tvalue": "" }` instead of `{ "key": "value" }`
- `\n`, `\t`, `\r`, `\f` escapes in a value: returns `{ "key": "a\\tb\\nc\\rd\\fe" }` instead of `{ "key": "a\tb\nc\rd\fe" }`
- `\uXXXX` unicode escape: returns `{ "key": "caf\\u00e9" }` instead of `{ "key": "café" }`
- Escaped `=`, `:` and space in a key: returns `{ "a\\": "b\\:c\\ d=value" }` instead of `{ "a=b:c d": "value" }`
- Backslash before an ordinary character is dropped (`ran\dom`): returns `{ "key": "ran\\dom" }` instead of `{ "key": "random" }`
- Escaped backslash (`C:\\temp`): returns `{ "key": "C:\\\\temp" }` instead of `{ "key": "C:\\temp" }`
- Escaped `#` and `!` at the start of a key: returns `{ "\\": "#first=one", "\\!second": "two" }` instead of `{ "!second": "two", "#first": "one" }`
- Value continued on the next line: returns `{ "key": "first\\", "second": "" }` instead of `{ "key": "firstsecond" }`
- Key continued on the next line: returns `{ "ke\\": "", "y": "value" }` instead of `{ "key": "value" }`
- An even number of trailing backslashes does not continue the line: returns `{ "key": "value\\\\", "other": "next" }` instead of `{ "key": "value\\", "other": "next" }`
- Three trailing backslashes: one backslash, then a continuation: returns `{ "b": "", "key": "a\\\\\\" }` instead of `{ "key": "a\\b" }`
- A continuation line that starts with `#` is part of the value: returns `{ "key": "a\\" }` instead of `{ "key": "a#b" }`
- `#` and `!` comment lines, indented or not: returns `{ "! comment": "", "! indented": "", "key": "value" }` instead of `{ "key": "value" }`
- CR line endings (classic Mac OS): returns `{}` instead of `{ "first": "one", "second": "two" }`
- Empty key (`=value`): returns `{}` instead of `{ "": "value" }`
- Whitespace at the end of a value is kept: returns `{ "key": "value" }` instead of `{ "key": "value   " }`

</details>

<!-- comparison:compliance:end -->

## Performance

<!-- comparison:performance:start (written by `npm run comparison`: do not edit by hand) -->

Parsing 10,000 key-value entries with the call each package documents for it, timed until the call returns: median of 200 runs after 20 warm-up runs, each package in a process of its own, on Node.js 22. `java-properties` only reads files, so its time includes reading the file (cached by the operating system) on every run, as it would in real use. Most packages return an object. `properties-reader` and `java-properties` return a reader of their own, and what reading every value from it costs is not counted.

| Package                                         |     Median |      Throughput |        Relative |
| :---------------------------------------------- | ---------: | --------------: | --------------: |
| **properties-file** (`getProperties`)           | **1.6 ms** | **615 ops/sec** |     **fastest** |
| properties-reader (`read`)                      |     1.9 ms |     527 ops/sec |     1.2x slower |
| **properties-file** (`Properties` + `toObject`) | **2.0 ms** | **504 ops/sec** | **1.2x slower** |
| dot-properties (`parse`)                        |     3.4 ms |     296 ops/sec |     2.1x slower |
| properties (`parse`)                            |     3.9 ms |     255 ops/sec |     2.4x slower |
| java-properties (`of`, reading a file)          |     5.0 ms |     200 ops/sec |     3.1x slower |
| properties-parser (`parse`)                     |     6.6 ms |     151 ops/sec |     4.1x slower |

<!-- comparison:performance:end -->

## Feature Comparison

What each package parses correctly is in [Case by case](#case-by-case) above. The [overview](#overview) has the types, the dependencies, the browser support and the last release of each. This table covers the rest, and is kept by hand.

| Feature                                         | properties-file | properties-reader | java-properties | properties | properties-parser | dot-properties |
| ----------------------------------------------- | :-------------: | :---------------: | :-------------: | :--------: | :---------------: | :------------: |
| **Parsing**                                     |                 |                   |                 |            |                   |                |
| Byte order mark (BOM) at the start is removed   |       Yes       |        Yes        |       Yes       |     No     |        Yes        |       No       |
| **Data Model**                                  |                 |                   |                 |            |                   |                |
| Lossless round-trip                             |       Yes       |        No         |       No        |     No     |      Editor       |       No       |
| Comment preservation                            |       Yes       |        No         |       No        |     No     |      Editor       |      Yes       |
| Blank line preservation                         |       Yes       |        No         |       No        |     No     |      Editor       |      Yes       |
| Duplicate key tracking                          |       Yes       |        No         |      Array      |     No     |        No         |    Partial     |
| Separator detail (char + whitespace)            |       Yes       |        No         |       No        |     No     |        No         |      Yes       |
| Leading whitespace preservation                 |       Yes       |        No         |       No        |     No     |      Editor       |       No       |
| **Editing** (and writing the file back)         |                 |                   |                 |            |                   |                |
| Insert property                                 |       Yes       |        Yes        |       No        |   Manual   |        Yes        |     Manual     |
| Update property                                 |       Yes       |        Yes        |       No        |   Manual   |        Yes        |     Manual     |
| Delete property                                 |       Yes       |        No         |       No        |   Manual   |        Yes        |     Manual     |
| Delete all duplicates                           |       Yes       |        No         |       No        |     No     |        No         |     Manual     |
| Insert comment                                  |       Yes       |        No         |       No        |   Manual   |      Partial      |     Manual     |
| Insert blank line                               |       Yes       |        No         |       No        |     No     |        No         |     Manual     |
| **Output**                                      |                 |                   |                 |            |                   |                |
| Format (lossless)                               |       Yes       |        No         |       No        |     No     |      Editor       |       No       |
| Normalize (configurable)                        |       Yes       |        No         |       No        |  Partial   |        No         |      Yes       |
| Escape utilities                                |       Yes       |        No         |       No        |     No     |        No         |       No       |
| **Integration**                                 |                 |                   |                 |            |                   |                |
| ESM + CJS dual build                            |       Yes       |     Yes (v3+)     |       No        |     No     |        No         |       No       |
| Bundler plugins (Webpack, Rollup, esbuild, Bun) |       Yes       |        No         |       No        |     No     |        No         |       No       |
| Tree-shakable                                   |       Yes       |        N/A        |       N/A       |    N/A     |        N/A        |      N/A       |
| Runtime-agnostic core (no Node/browser APIs)    |       Yes       |        No         |       No        |     No     |        No         |      Yes       |
| **Quality**                                     |                 |                   |                 |            |                   |                |
| Test coverage                                   |      100%       |      Unknown      |     Unknown     |  Unknown   |      Unknown      |    Unknown     |
| Published artifacts behaviorally tested         |   Node 0.4–26   |        No         |       No        |     No     |        No         |       No       |

> **Byte order mark:** Java itself keeps it as part of the first key, which is why it is not one
> of the compliance cases. Editors on Windows add one, so removing it is what a reader wants.

> **Editor** (`properties-parser`): its editor (`createEditor`, `editorFromString`) keeps the
> text of the file and writes it back unchanged apart from what was edited. Its `parse` returns
> a plain object, and nothing gives access to the comments or the separators.

> **Normalize** (`properties`): its `stringify` writes an object out with options (separator,
> unicode escapes), but nothing of the file that was read is kept: comments are lost.

> **Manual** (`properties`, `dot-properties`): neither has an editing API, but what they parse can
> be changed and written back with their `stringify`. `properties` parses to an object, so the
> comments and the layout of the file are lost: comments can only be written anew, with its
> `createStringifier`. The `parseLines` of `dot-properties` returns the
> lines of the file as an array, comments and blank lines included. That array holds every pair,
> duplicates included, with nothing to point them out (**Partial**).

> **Writing back** (`properties-reader`): its `save` writes the properties without the comments
> of the file that was read.

> **"Published artifacts behaviorally tested"** means the compiled output that ships to npm — not
> just the source — is executed against a golden behavioral suite on every build, including on a
> real Node.js 0.4 runtime in CI. See
> [`tests/functional/`](../tests/functional/README.md) for how this works.

## When to use what

- **You need a simple key-value object** → `properties-file` (`getProperties`) — the smallest, 100% compliant, and at the top of the benchmark.
- **You need to inspect or transform the file** → `properties-file` (`Properties`) — lossless data model with normalization.
- **You need to edit and write back** → `properties-file` (`PropertiesEditor`) — full editing with format preservation.
- **You need INI-style config parsing** → `properties-reader` — not Java-compliant, but good for INI files with sections.
- **You want dotted keys as nested objects, or an object written out as a `.properties` file** → `dot-properties` — maintained and small; it passes every case of this comparison except a key named `__proto__`.
- **You're already using `java-properties`** → consider switching — it throws on valid input (a backslash before an ordinary character such as `ran\dom`, a value ending with two backslashes) and hasn't been updated since 2019.
- **You're already using `properties`** → consider switching — not updated since 2014, it turns values into numbers, booleans and `null` (`007` becomes `7`) and returns `null` for an empty value.
