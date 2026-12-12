/**
 * The expected result of every compliance case: what Java reads from it.
 *
 * `expected.json` is produced by running `java/Reference.java` on the cases, and is checked in
 * so that the comparison runs without Java. Each result is stored with the content it was read
 * from, which is how a case that changed since is noticed.
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { isNormalizedError, noThrow } from '../../utilities/no-throw'
import { CliError } from '../utilities'

import { COMPLIANCE_CASES } from './cases'

const expectedPath = path.resolve(import.meta.dirname, 'expected.json')
const referenceSourcePath = path.resolve(import.meta.dirname, 'java', 'Reference.java')

/** What Java reads from one case, next to the content it was produced from. */
type ExpectedCase = {
  /** The case content the entries were produced from, to detect a case edited since. */
  content: string
  /** The key-value pairs `java.util.Properties.load` reads from the content. */
  entries: Record<string, string>
}

/**
 * Check that a parsed JSON value is a plain object whose values are all strings.
 *
 * @param value - The value to check.
 *
 * @returns `true` when the value is a record of strings.
 */
const isStringRecord = (value: unknown): value is Record<string, string> =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  Object.values(value).every((entry) => typeof entry === 'string')

/**
 * Check that a parsed JSON value has the shape of an {@link ExpectedCase}.
 *
 * @param value - The value to check.
 *
 * @returns `true` when the value is an expected case.
 */
const isExpectedCase = (value: unknown): value is ExpectedCase =>
  typeof value === 'object' &&
  value !== null &&
  'content' in value &&
  typeof value.content === 'string' &&
  'entries' in value &&
  isStringRecord(value.entries)

/**
 * Produce `expected.json` by running every compliance case through
 * `java.util.Properties.load` (see `java/Reference.java`). Needs Java 11 or later on the path.
 *
 * @throws CliError if Java cannot be run or does not report every case.
 */
export const generateExpected = (): void => {
  const casesDirectory = mkdtempSync(path.join(tmpdir(), 'properties-comparison-'))
  for (const complianceCase of COMPLIANCE_CASES) {
    writeFileSync(
      path.join(casesDirectory, `${complianceCase.id}.properties`),
      complianceCase.content,
      'utf8'
    )
  }

  const output = noThrow(() =>
    execFileSync('java', [referenceSourcePath, casesDirectory], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  )
  rmSync(casesDirectory, { recursive: true, force: true })
  if (isNormalizedError(output)) {
    throw new CliError(
      `Could not run the Java reference (Java 11 or later is needed on the path).\n\n` +
        `Details: ${output.message}`
    )
  }

  const results: unknown = JSON.parse(output)
  const expected: Record<string, ExpectedCase> = {}
  for (const complianceCase of COMPLIANCE_CASES) {
    const entries: unknown =
      typeof results === 'object' && results !== null
        ? Reflect.get(results, complianceCase.id)
        : undefined
    if (!isStringRecord(entries)) {
      throw new CliError(`The Java reference reported nothing for the case "${complianceCase.id}".`)
    }
    expected[complianceCase.id] = { content: complianceCase.content, entries }
  }

  writeFileSync(expectedPath, `${JSON.stringify(expected, null, 2)}\n`, 'utf8')
  console.log(`Wrote what Java reads from ${COMPLIANCE_CASES.length} cases to ${expectedPath}`)
}

/**
 * Read `expected.json` and return what Java reads from each compliance case.
 *
 * @returns The expected key-value pairs of each case, by case identifier.
 *
 * @throws CliError if a case has no expected result, or was edited since it was produced.
 */
export const loadExpected = (): Map<string, Map<string, string>> => {
  const stored: unknown = JSON.parse(readFileSync(expectedPath, 'utf8'))
  const expected = new Map<string, Map<string, string>>()
  for (const complianceCase of COMPLIANCE_CASES) {
    const expectedCase: unknown =
      typeof stored === 'object' && stored !== null
        ? Reflect.get(stored, complianceCase.id)
        : undefined
    if (!isExpectedCase(expectedCase) || expectedCase.content !== complianceCase.content) {
      throw new CliError(
        `expected.json has no result for the case "${complianceCase.id}" as it is written now. ` +
          `Produce it again with Java: npm run comparison -- --java`
      )
    }
    expected.set(complianceCase.id, new Map(Object.entries(expectedCase.entries)))
  }
  return expected
}
