/**
 * Checks on the delay before a new version of a package is taken (see "Dependency Updates" in
 * `docs/CONTRIBUTING.md`).
 *
 * The delay is written in two files that nothing ties together: `.npmrc` for npm and
 * `npm-check-updates`, `.github/dependabot.yml` for Dependabot. These tests keep them at the
 * same number of days, and fail on an exception that was committed: the exception made for an
 * urgent fix is an option of one command, and never stays in a file.
 *
 * The delay does not hold for an action that a workflow names by a tag, which can be moved to
 * other code at any time: the tests of "the actions the workflows use" keep every action named
 * by the hash of a commit.
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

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
const unquote = (text: string): string => text.trim().replace(/^(["'])(.*)\1$/u, '$2')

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
 * Reduce the name of a setting to what `npm-check-updates` knows it by. npm reads
 * `min-release-age` and no other spelling, but `npm-check-updates` reads `.npmrc` by itself
 * and takes `min_release_age`, `MIN-RELEASE-AGE`, `minReleaseAge` and `min.release.age` for
 * the same setting.
 *
 * @param name - The name of a setting, as `settingsOf` returns it.
 *
 * @returns The name in lower case, without what separates its words.
 */
const spellingOf = (name: string): string => name.toLowerCase().replaceAll(/[-_.\s]/gu, '')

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
    .split(/^(?= {2}- )/mu)
    .slice(1)
    .map((entry) => {
      // The first key of an entry follows its dash: it is read like the other keys.
      const lines = entry.replace(/^ {2}- /u, ' '.repeat(4)).split('\n')
      const ecosystems = lines.flatMap(
        (line) => /^ {4}package-ecosystem: (.*)$/u.exec(line)?.[1] ?? []
      )
      // Every `cooldown` of the entry: one that is written twice is not the rule it looks like.
      const cooldown = lines.flatMap((line, index) => {
        if (!/^ {4}cooldown:$/u.test(line)) {
          return []
        }
        // A blank line does not end the `cooldown`: what follows it can still be part of it.
        const after = lines.slice(index + 1)
        const end = after.findIndex((next) => next.trim() !== '' && !/^ {6}/u.test(next))
        return (end === -1 ? after : after.slice(0, end))
          .map((next) => next.trim())
          .filter((next) => next !== '')
      })
      return { ecosystem: ecosystems.join(', ').replaceAll("'", ''), cooldown }
    })

/**
 * Read a script of `package.json`, from the text of the file: a name that is written twice (as
 * a merge that keeps both sides leaves it) has two commands, and npm runs the last one.
 *
 * @param name - What the script is called in `scripts`.
 *
 * @returns Each command the file gives the script (none when there is no such script).
 */
const scriptsOf = (name: string): string[] =>
  Array.from(
    readFileSync('package.json', 'utf8').matchAll(new RegExp(`^ {4}"${name}": (".*"),?$`, 'gm')),
    ([, command]) => String(JSON.parse(command))
  )

describe('the delay before a new version of a package is taken', () => {
  const settings = settingsOf(readFileSync('.npmrc', 'utf8'))
  const dependabot = readFileSync('.github/dependabot.yml', 'utf8')
  const delays = settings.filter(({ name }) => spellingOf(name) === 'minreleaseage')
  const days = Number(delays.at(0)?.value)

  it('is set once for npm, to 7 days or more', () => {
    // A second line would be the one npm reads, and a line in another spelling the one
    // `npm-check-updates` reads.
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
    // A section (`[name]`) is one too: npm no longer reads the settings that follow it.
    const exceptions = settings.filter(
      ({ name }) =>
        spellingOf(name).startsWith('minreleaseageexclude') ||
        spellingOf(name) === 'before' ||
        name.startsWith('[')
    )

    expect(exceptions).toStrictEqual([])
  })

  it('is not set aside for npm-check-updates', () => {
    // `npm-check-updates` reads the delay of `.npmrc` unless it is given one of its own: as an
    // option or a variable of its command, in a configuration file (`.ncurc`, `.ncurc.json`…;
    // there is none today, and one that is added for another setting has to be read here), or
    // in a file named `npmrc`, which it reads like `.npmrc`.
    expect(scriptsOf('ncu')).toStrictEqual(['npm-check-updates --format group,cooldown'])
    expect(scriptsOf('ncu-update').map((command) => command.split(' && ').slice(1))).toStrictEqual([
      ['npm-check-updates -u'],
    ])
    expect(readFileSync('package.json', 'utf8')).not.toContain('--cooldown')
    expect(
      readdirSync('.').filter((name) => name.startsWith('.ncurc') || name === 'npmrc')
    ).toStrictEqual([])
  })
})

describe('`npm run ncu-update`', () => {
  // What the script runs before `npm-check-updates`: a check of the npm that runs it, which
  // npm names in `npm_execpath`. (`npm_config_user_agent` is not read: an npm that another npm
  // started keeps the one it was given.)
  const [check] = (scriptsOf('ncu-update').at(0) ?? '').split(' && ', 1)
  let temporaryPath = ''

  beforeAll(() => {
    temporaryPath = mkdtempSync(path.join(tmpdir(), 'dependency-updates-'))
  })

  afterAll(() => {
    rmSync(temporaryPath, { recursive: true, force: true })
  })

  /**
   * Run the check, with nothing of the environment of the tests but `PATH`.
   *
   * @param npmExecPath - The `npm_execpath` a package manager would set (none when left out).
   *
   * @returns The exit code of the check, and what it wrote.
   */
  const runCheck = (npmExecPath?: string): { status: number | null; output: string } => {
    const environment: NodeJS.ProcessEnv = { PATH: process.env.PATH }
    if (npmExecPath !== undefined) {
      environment.npm_execpath = npmExecPath
    }
    const { status, stderr } = spawnSync(check, { shell: true, encoding: 'utf8', env: environment })
    return { status, output: stderr }
  }

  /**
   * Run the check as a package manager would.
   *
   * @param name - The name of the package manager.
   * @param version - Its version.
   *
   * @returns The exit code of the check, and what it wrote.
   */
  const runCheckAs = (name: string, version: string): { status: number | null; output: string } => {
    const packagePath = path.join(temporaryPath, `${name}-${version}`)
    mkdirSync(path.join(packagePath, 'bin'), { recursive: true })
    writeFileSync(path.join(packagePath, 'package.json'), JSON.stringify({ name, version }))
    return runCheck(path.join(packagePath, 'bin', 'npm-cli.js'))
  }

  it.each(['11.17.0', '11.21.3', '11.100.0', '12.2.3'])('goes on with npm %s', (version) => {
    const { status, output } = runCheckAs('npm', version)

    expect(output).not.toContain('is required')
    expect(status).toBe(0)
  })

  it.each(['10.9.8', '11.9.0', '11.16.9'])(
    'stops with npm %s, which ignores the delay or cannot make an exception for one package',
    (version) => {
      const { status, output } = runCheckAs('npm', version)

      expect(status).toBe(1)
      expect(output).toContain(`npm 11.17.0 or later is required`)
      expect(output).toContain(`this is npm ${version}`)
    }
  )

  it('stops with what is not npm', () => {
    const { status, output } = runCheckAs('pnpm', '99.0.0')

    expect(status).toBe(1)
    expect(output).toContain('this is not npm')
  })

  it('stops when no package manager runs it', () => {
    const { status, output } = runCheck()

    expect(status).toBe(1)
    expect(output).toContain('this is not npm')
  })
})

describe('the actions the workflows use', () => {
  const workflowsPath = path.join('.github', 'workflows')
  // What follows each `uses:`, comment included. A workflow of this repository (`./…`) is left
  // out: it is the code of the commit that runs.
  const actions = readdirSync(workflowsPath)
    .flatMap((name) =>
      Array.from(
        readFileSync(path.join(workflowsPath, name), 'utf8').matchAll(/^ *(?:- )?uses: (.*)$/gmu),
        ([, action]) => action
      )
    )
    .filter((action) => !action.startsWith('./'))

  it('are each named by the hash of a commit, with the version in a comment', () => {
    // A tag (`actions/checkout@v7`) can be moved to other code by the owner of the action. The
    // comment tells a reader which version the hash is, and Dependabot updates it with the hash.
    const named = /^[\w.-]+\/[\w./-]+@[\da-f]{40} # v\d+(?:\.\d+)*$/u

    expect(actions).not.toHaveLength(0)
    expect(actions.filter((action) => !named.test(action))).toStrictEqual([])
  })
})
