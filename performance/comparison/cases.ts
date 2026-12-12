/**
 * The compliance cases every compared package is run against.
 *
 * Each case is the content of a small `.properties` file. What Java reads from it
 * (`java.util.Properties.load`) is the expected result: it is produced by
 * `java/Reference.java` and stored in `expected.json` (see `reference.ts`), so no expectation
 * is written by hand.
 *
 * Values are words, not numbers or booleans, except in the one case about them: a package that
 * turns `1` into a number then fails that case only, not every case that happens to hold a `1`.
 */

/** A group of related cases, used to summarize where a package fails. */
export type CaseGroup =
  | 'Separators'
  | 'Escapes'
  | 'Multiline'
  | 'Comments and line endings'
  | 'Keys and values'
  | 'JavaScript pitfalls'

/** One compliance case: a `.properties` content and what it is about. */
export type ComplianceCase = {
  /** Stable identifier, used as the key of the case in `expected.json`. */
  id: string
  /** The group the case belongs to. */
  group: CaseGroup
  /** What the case checks, as shown in the comparison document. */
  title: string
  /** The `.properties` content to parse. */
  content: string
}

/** A backslash, to write `\uXXXX` escapes of `.properties` content without TypeScript reading them. */
const BACKSLASH = '\\'

/**
 * The standard methods every JavaScript object inherits from `Object.prototype`. `__proto__`
 * has a case of its own (it is an accessor), and the legacy `__defineGetter__` family is left
 * out.
 */
const INHERITED_NAMES = [
  'constructor',
  'hasOwnProperty',
  'isPrototypeOf',
  'propertyIsEnumerable',
  'toLocaleString',
  'toString',
  'valueOf',
]

/** The compliance cases, in the order they are reported. */
export const COMPLIANCE_CASES: ComplianceCase[] = [
  // ─── Separators ────────────────────────────────────────────────────────────
  { id: 'separator-equals', group: 'Separators', title: '`=` separator', content: 'key=value' },
  { id: 'separator-colon', group: 'Separators', title: '`:` separator', content: 'key:value' },
  {
    id: 'separator-space',
    group: 'Separators',
    title: 'Space separator (`key value`)',
    content: 'key value',
  },
  {
    id: 'separator-tab',
    group: 'Separators',
    title: 'Tab separator',
    content: 'key\tvalue',
  },
  {
    id: 'separator-whitespace-around',
    group: 'Separators',
    title: 'Whitespace around the separator (`key  =  value`)',
    content: 'key  =  value\nother \t=\t value',
  },
  {
    id: 'separator-first-wins',
    group: 'Separators',
    title: 'Only the first separator splits (`key=a=b:c`)',
    content: 'key=a=b:c',
  },

  // ─── Escapes ───────────────────────────────────────────────────────────────
  {
    id: 'escape-control-characters',
    group: 'Escapes',
    title: '`\\n`, `\\t`, `\\r`, `\\f` escapes in a value',
    content: `key=a${BACKSLASH}tb${BACKSLASH}nc${BACKSLASH}rd${BACKSLASH}fe`,
  },
  {
    id: 'escape-unicode',
    group: 'Escapes',
    title: '`\\uXXXX` unicode escape',
    content: `key=caf${BACKSLASH}u00e9`,
  },
  {
    id: 'escape-separators-in-key',
    group: 'Escapes',
    title: 'Escaped `=`, `:` and space in a key',
    content: `a${BACKSLASH}=b${BACKSLASH}:c${BACKSLASH} d=value`,
  },
  {
    id: 'escape-unneeded-backslash',
    group: 'Escapes',
    title: 'Backslash before an ordinary character is dropped (`ran\\dom`)',
    content: `key=ran${BACKSLASH}dom`,
  },
  {
    id: 'escape-backslash',
    group: 'Escapes',
    title: 'Escaped backslash (`C:\\\\temp`)',
    content: `key=C:${BACKSLASH}${BACKSLASH}temp`,
  },
  {
    id: 'escape-comment-marker-in-key',
    group: 'Escapes',
    title: 'Escaped `#` and `!` at the start of a key',
    content: `${BACKSLASH}#first=one\n${BACKSLASH}!second=two`,
  },

  // ─── Multiline ─────────────────────────────────────────────────────────────
  {
    id: 'multiline-value',
    group: 'Multiline',
    title: 'Value continued on the next line',
    content: `key=first${BACKSLASH}\n    second`,
  },
  {
    id: 'multiline-key',
    group: 'Multiline',
    title: 'Key continued on the next line',
    content: `ke${BACKSLASH}\n  y=value`,
  },
  {
    id: 'multiline-even-backslashes',
    group: 'Multiline',
    title: 'An even number of trailing backslashes does not continue the line',
    content: `key=value${BACKSLASH}${BACKSLASH}\nother=next`,
  },
  {
    id: 'multiline-odd-backslashes',
    group: 'Multiline',
    title: 'Three trailing backslashes: one backslash, then a continuation',
    content: `key=a${BACKSLASH}${BACKSLASH}${BACKSLASH}\nb`,
  },
  {
    id: 'multiline-comment-marker',
    group: 'Multiline',
    title: 'A continuation line that starts with `#` is part of the value',
    content: `key=a${BACKSLASH}\n#b`,
  },

  // ─── Comments and line endings ─────────────────────────────────────────────
  {
    id: 'comment-lines',
    group: 'Comments and line endings',
    title: '`#` and `!` comment lines, indented or not',
    content: '# comment\n! comment\n   # indented\n\t! indented\nkey=value',
  },
  {
    id: 'comment-marker-in-value',
    group: 'Comments and line endings',
    title: '`#` and `!` inside a value are kept',
    content: 'key=a#b!c',
  },
  {
    id: 'blank-lines',
    group: 'Comments and line endings',
    title: 'Blank and whitespace-only lines',
    content: '\n   \nfirst=one\n\n\t\nsecond=two\n',
  },
  {
    id: 'line-endings-crlf',
    group: 'Comments and line endings',
    title: 'CRLF line endings (Windows)',
    content: 'first=one\r\nsecond=two\r\n',
  },
  {
    id: 'line-endings-cr',
    group: 'Comments and line endings',
    title: 'CR line endings (classic Mac OS)',
    content: 'first=one\rsecond=two\r',
  },

  // ─── Keys and values ───────────────────────────────────────────────────────
  {
    id: 'key-leading-whitespace',
    group: 'Keys and values',
    title: 'Whitespace before a key',
    content: '   key=value',
  },
  {
    id: 'value-empty',
    group: 'Keys and values',
    title: 'Empty value (`key=`)',
    content: 'key=',
  },
  {
    id: 'key-only',
    group: 'Keys and values',
    title: 'Key with no separator and no value',
    content: 'key',
  },
  {
    id: 'key-empty',
    group: 'Keys and values',
    title: 'Empty key (`=value`)',
    content: '=value',
  },
  {
    id: 'value-trailing-whitespace',
    group: 'Keys and values',
    title: 'Whitespace at the end of a value is kept',
    content: 'key=value   ',
  },
  {
    id: 'key-duplicate',
    group: 'Keys and values',
    title: 'Duplicate keys: the last one wins',
    content: 'key=first\nother=between\nkey=last',
  },
  {
    id: 'non-ascii',
    group: 'Keys and values',
    title: 'Characters outside ASCII, written as they are',
    content: 'clé=valeur ü 日本',
  },

  // ─── JavaScript pitfalls ───────────────────────────────────────────────────
  {
    id: 'pitfall-proto-key',
    group: 'JavaScript pitfalls',
    title: 'Key named `__proto__`',
    content: '__proto__=value\nother=kept',
  },
  {
    id: 'pitfall-inherited-names',
    group: 'JavaScript pitfalls',
    title: 'Keys named like the members every object inherits (`constructor`, `toString`…)',
    content: INHERITED_NAMES.map((name) => `${name}=value of ${name}`).join('\n'),
  },
  {
    id: 'pitfall-typed-values',
    group: 'JavaScript pitfalls',
    title: 'Values stay strings (`true`, `007`, `null`, `1e3`, `1.50`)',
    content: 'boolean=true\nnumber=007\nnothing=null\nexponent=1e3\ndecimal=1.50',
  },
]
