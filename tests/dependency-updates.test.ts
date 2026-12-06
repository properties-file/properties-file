/**
 * Checks on the delay before a new version of a package is taken (see "Dependency Updates" in
 * `docs/CONTRIBUTING.md`).
 *
 * The delay is written in two files that nothing ties together: `.npmrc` for npm and
 * `npm-check-updates`, `.github/dependabot.yml` for Dependabot. These tests keep them at the
 * same number of days, and fail on an exception that was committed: the exception made for an
 * urgent fix is an option of one command, and never stays in a file.
 */
import { readdirSync, readFileSync } from 'node:fs'

/** The fewest days a new version waits. */
const MINIMUM_DAYS = 7

/**
 * Remove the spaces around a name or a value of an `.npmrc` file, and the quotes npm accepts
 * around it.
 *
 * @param text - The name or the value, as written.
 *
 * @returns What npm reads.
 */
const unquote = (text: string): string => text.trim().replace(/^(["'])(.*)\1$/, '$2')

/**
 * Read the settings of an `.npmrc` file, as npm does: a name can be written in quotes, and a
 * setting that is written twice has the value of its last line.
 *
 * @param content - The content of the file.
 *
 * @returns Each setting, in the order of the file (comments and blank lines are left out).
 */
const settingsOf = (content: string): { name: string; value: string }[] =>
  content
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#') && !line.startsWith(';'))
    .map((line) => {
      const [name, ...value] = line.split('=')
      return { name: unquote(name), value: unquote(value.join('=')) }
    })

/**
 * Read the `cooldown` of each entry of a `dependabot.yml` file, as prettier formats it.
 *
 * @param content - The content of the file.
 *
 * @returns For each entry of `updates`, its ecosystem (empty when it has none) and the lines of
 *   its `cooldown` (none when it has no `cooldown`).
 */
const cooldownsOf = (content: string): { ecosystem: string; cooldown: string[] }[] =>
  content
    .split(/^(?= {2}- )/m)
    .slice(1)
    .map((entry) => {
      // The first key of an entry follows its dash: it is read like the other keys.
      const lines = entry.replace(/^ {2}- /, ' '.repeat(4)).split('\n')
      const ecosystems = lines.flatMap(
        (line) => /^ {4}package-ecosystem: (.*)$/.exec(line)?.[1] ?? []
      )
      const start = lines.findIndex((line) => /^ {4}cooldown:$/.test(line))
      const after = start === -1 ? [] : lines.slice(start + 1)
      const end = after.findIndex((line) => !/^ {6}/.test(line))
      return {
        ecosystem: ecosystems.join(', ').replaceAll("'", ''),
        cooldown: (end === -1 ? after : after.slice(0, end)).map((line) => line.trim()),
      }
    })

describe('the delay before a new version of a package is taken', () => {
  const settings = settingsOf(readFileSync('.npmrc', 'utf8'))
  const dependabot = readFileSync('.github/dependabot.yml', 'utf8')
  const delays = settings.filter(({ name }) => name === 'min-release-age')
  const days = Number(delays.at(0)?.value)

  it('is set once for npm, to 7 days or more', () => {
    // A second line would be the one npm reads.
    expect(delays).toStrictEqual([{ name: 'min-release-age', value: String(days) }])
    expect(days).toBeGreaterThanOrEqual(MINIMUM_DAYS)
  })

  it('is the same for Dependabot, and the only rule it has, in each entry', () => {
    const cooldown = [`default-days: ${String(days)}`]

    // Days by kind of version (`semver-patch-days`…) or a list of packages (`include`,
    // `exclude`) would make Dependabot follow another rule than npm does. An entry without a
    // `cooldown` would wait the 3 days Dependabot waits by itself.
    expect(cooldownsOf(dependabot)).toStrictEqual([
      { ecosystem: 'github-actions', cooldown },
      { ecosystem: 'npm', cooldown },
    ])
  })

  it('has no exception left in .npmrc', () => {
    const exceptions = settings.filter(
      ({ name }) => name.startsWith('min-release-age-exclude') || name === 'before'
    )

    expect(exceptions).toStrictEqual([])
  })

  it('is not set aside for npm-check-updates', () => {
    // `npm-check-updates` reads the delay of `.npmrc` unless it is given one of its own: as an
    // option of a script, or in a configuration file (`.ncurc`, `.ncurc.json`…). There is no
    // such file today; one that is added for another setting has to be read here.
    expect(readFileSync('package.json', 'utf8')).not.toContain('--cooldown')
    expect(readdirSync('.').filter((name) => name.startsWith('.ncurc'))).toStrictEqual([])
  })
})
