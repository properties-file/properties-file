/**
 * Checks on the delay before a new version of a package is taken (see "Dependency Updates" in
 * `docs/CONTRIBUTING.md`).
 *
 * The delay is written in two files that nothing ties together: `.npmrc` for npm and
 * `npm-check-updates`, `.github/dependabot.yml` for Dependabot. These tests keep them at the
 * same number of days, and fail on an exception that was committed: the exception made for an
 * urgent fix is an option of one command, and never stays in a file.
 */
import { readFileSync } from 'node:fs'

/** The fewest days a new version waits. */
const MINIMUM_DAYS = 7

/**
 * Read the names of the settings of an `.npmrc` file.
 *
 * @param content - The content of the file.
 *
 * @returns The name of each setting, in the order of the file (comments and blank lines are
 *   left out).
 */
const settingNamesOf = (content: string): string[] =>
  content
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#') && !line.startsWith(';'))
    .map((line) => line.slice(0, Math.max(0, line.indexOf('='))).trim())

/**
 * Read the `cooldown` of each entry of a `dependabot.yml` file, as prettier formats it.
 *
 * @param content - The content of the file.
 *
 * @returns For each entry of `updates`, its ecosystem and the lines of its `cooldown` (none
 *   when it has no `cooldown`).
 */
const cooldownsOf = (content: string): { ecosystem: string; cooldown: string[] }[] =>
  content
    .split(/^ {2}- package-ecosystem: /m)
    .slice(1)
    .map((entry) => {
      const lines = entry.split('\n')
      const start = lines.findIndex((line) => /^ {4}cooldown:$/.test(line))
      const after = start === -1 ? [] : lines.slice(start + 1)
      const end = after.findIndex((line) => !/^ {6}/.test(line))
      return {
        ecosystem: lines[0].replaceAll("'", '').trim(),
        cooldown: (end === -1 ? after : after.slice(0, end)).map((line) => line.trim()),
      }
    })

describe('the delay before a new version of a package is taken', () => {
  const npmrc = readFileSync('.npmrc', 'utf8')
  const dependabot = readFileSync('.github/dependabot.yml', 'utf8')
  const days = Number(/^min-release-age=(\d+)$/m.exec(npmrc)?.[1])

  it('is set for npm, to 7 days or more', () => {
    expect(days).toBeGreaterThanOrEqual(MINIMUM_DAYS)
  })

  it('is the same for Dependabot, and the only rule it has, for each ecosystem', () => {
    const cooldown = [`default-days: ${String(days)}`]

    // Days by kind of version (`semver-patch-days`…) or a list of packages (`include`,
    // `exclude`) would make Dependabot follow another rule than npm does.
    expect(cooldownsOf(dependabot)).toStrictEqual([
      { ecosystem: 'github-actions', cooldown },
      { ecosystem: 'npm', cooldown },
    ])
  })

  it('has no exception left in .npmrc', () => {
    const exceptions = settingNamesOf(npmrc).filter(
      (name) => name.startsWith('min-release-age-exclude') || name === 'before'
    )

    expect(exceptions).toStrictEqual([])
  })
})
