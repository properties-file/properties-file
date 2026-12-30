/**
 * The local half of the release flow, run through `npm run release` (see ./cli.ts): it checks
 * that the checkout is releasable, runs the build, checks that the package differs from the
 * published one, bumps the version, writes the release notes it is given into the changelog,
 * then commits, tags and pushes. Pushing the tag starts the other half,
 * `.github/workflows/release.yml`, which stages the version on npm and creates the GitHub
 * release; a maintainer then approves the staged version.
 *
 * The only commands it runs are `git`, `npm` and the repository's own `prettier`, and it asks
 * no question (git itself may still ask for credentials or a signing passphrase). Without
 * `--confirm` it is a dry run: it goes through the same steps while changing nothing.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { isNormalizedError, noThrow } from '../utilities/no-throw'

import {
  cleanReleaseNotes,
  extractReleaseNotes,
  findVersionHeadings,
  getRepositoryUrl,
  insertChangelogEntry,
  renderChangelogEntry,
  resolveNextVersion,
} from './changelog'
import { isCodeBlockLine, readCodeBlocks, renderNotes, withCodeBlocks } from './notes-model'
import { describeNotesProblems, getReleaseLevel, readNotes, readNotesRules } from './notes-rules'
import { compareWithPublishedPackage, isSamePackage } from './package-diff'
import {
  createWorkspace,
  formatCommand,
  hasLocalTag,
  readGit,
  readPackageManifest,
  runCommand,
} from './workspace'

import type { Notes } from './notes-model'
import type { Environment, Workspace } from './workspace'

/** The only branch releases are made from. */
const RELEASE_BRANCH = 'main'

/** The git remote releases are pushed to. */
const REMOTE = 'origin'

/** The files a release changes, which are committed together. */
const RELEASE_FILES = ['CHANGELOG.md', 'package.json', 'package-lock.json']

/** The command that prints what changed since the last release, and the guidelines. */
const BRIEF_COMMAND = 'brief'

/** The option that makes a release real. */
const CONFIRM_OPTION = '--confirm'

/** The option that asks for what is already the default, a dry run. */
const DRY_RUN_OPTION = '--dry-run'

/** What says what goes in the release notes, and when a release is worth making. */
export const GUIDELINES_PATH = 'docs/release-notes-guidelines.md'

/**
 * Check whether two contents of a file are the same, whatever their line endings and the
 * blank lines they end with.
 *
 * @param first - A content of the file.
 * @param second - Another one.
 *
 * @returns `true` if they have the same lines.
 */
const isSameContent = (first: string, second: string): boolean =>
  first.replaceAll('\r\n', '\n').trimEnd() === second.replaceAll('\r\n', '\n').trimEnd()

/**
 * Check that prettier leaves the changelog as the release writes it.
 *
 * @param changelog - The changelog with the entry of the release, as the release writes it.
 * @param formattedChangelog - The same, formatted with prettier.
 * @param isPreviousFormatted - Tells whether the changelog was formatted before the release.
 *
 * @throws If prettier changes the changelog: because it was not formatted before the release,
 *   or because prettier writes the entry in another way, which is said with the first line
 *   that differs.
 */
const assertChangelogKept = (
  changelog: string,
  formattedChangelog: string,
  isPreviousFormatted: () => boolean
): void => {
  if (isSameContent(changelog, formattedChangelog)) {
    return
  }
  if (!isPreviousFormatted()) {
    throw new Error(
      '🚨 CHANGELOG.md is not formatted with prettier, so the release cannot tell what ' +
        'prettier would change in its entry. Run `npx prettier --write CHANGELOG.md`, commit ' +
        'the result, then release.'
    )
  }
  const lines = changelog.replaceAll('\r\n', '\n').split('\n')
  const formattedLines = formattedChangelog.replaceAll('\r\n', '\n').split('\n')
  const differingIndex = lines.findIndex((line, lineIndex) => line !== formattedLines.at(lineIndex))
  // Without a line that differs, prettier writes more lines than the release does.
  const index = differingIndex === -1 ? lines.length : differingIndex
  // The entry of the release is the first of the file: its heading is the first one of a
  // version. What is before it is not what the release wrote, and could hold marks that look
  // like the start of a code block.
  const [entryIndex = 0] = findVersionHeadings(lines)
  throw new Error(
    '🚨 prettier would not leave the entry of this release as it is written in CHANGELOG.md ' +
      `(line ${String(index + 1)} of the file).\n` +
      `   The release writes: ${lines.at(index) ?? ''}\n` +
      `   prettier writes:    ${formattedLines.at(index) ?? ''}\n` +
      (isCodeBlockLine(lines.slice(entryIndex), index - entryIndex)
        ? '   That line is in a code block. The release takes the code of a block as prettier ' +
          'formats it, and here prettier would change that code again. Leave out the name of ' +
          'the language after the marks that open the block, so that prettier leaves its code ' +
          'alone, or write that code another way, and report it with the line.'
        : '   The release writes its entry as prettier does, so this is not expected. Write ' +
          'that line of the notes more plainly, and report it with the line.')
  )
}

/**
 * The variables npm sets when it is given `--dry-run` itself, or the likely typo `--dryrun`
 * (not an option of npm, which passes it on the same way). Without a `--` before the script's
 * arguments, that is where these options end up.
 */
const NPM_DRY_RUN_VARIABLES = ['npm_config_dry_run', 'npm_config_dryrun']

/** The variable npm sets when it is given `--confirm` itself, for want of a `--` before it. */
const NPM_CONFIRM_VARIABLE = 'npm_config_confirm'

/** How to call the release script, shown when its arguments are not usable. */
export const USAGE = [
  'Usage:',
  `  npm run release -- ${BRIEF_COMMAND}`,
  '      What changed since the last release, and the release notes guidelines.',
  `  npm run release -- <major | minor | patch | x.y.z> [${CONFIRM_OPTION}] <<'NOTES'`,
  '  (the release notes, in Markdown)',
  '  NOTES',
  `      A dry run of the release, or the release itself with ${CONFIRM_OPTION}.`,
].join('\n')

/** What `npm run release` was asked to do. */
export type ReleaseArguments =
  | {
      /** Print the brief (see ./brief.ts). */
      command: 'brief'
    }
  | {
      /** Release, or go through a release without changing anything. */
      command: 'release'
      /** `major`, `minor`, `patch`, or an explicit version. */
      request: string
      /** Whether to go through the steps without changing anything. */
      isDryRun: boolean
    }

/** The options of {@link release}. */
export type ReleaseOptions = {
  /** `major`, `minor`, `patch`, or an explicit version. */
  request: string
  /** Whether to go through the steps without changing anything. */
  isDryRun: boolean
  /** The release notes, in Markdown, as the command received them on its standard input. */
  notes: string
  /** The root directory of the repository to release. */
  directoryPath: string
  /** The environment variables the commands of the release run with. */
  environment: Environment
  /** The release date, written to the changelog as a UTC `YYYY-MM-DD` date. */
  date: Date
  /** Whether the commands that change something print their output as they run. */
  shouldStreamOutput: boolean
  /** Receives every line the release reports. */
  log: (message: string) => void
  /**
   * What `npm pack` fetches as the version that is already published, to compare the package
   * with it. The current version on the registry (`<name>@<version>`) when left out.
   */
  publishedPackageSpec?: string
}

/**
 * List the variables through which npm says that it was asked for a dry run.
 *
 * @param environment - The environment variables of the process.
 *
 * @returns The names of the {@link NPM_DRY_RUN_VARIABLES} that are set to anything but an
 *   empty string or `false`.
 */
const getNpmDryRunVariables = (environment: Environment): string[] =>
  NPM_DRY_RUN_VARIABLES.filter((name) => ![undefined, '', 'false'].includes(environment[name]))

/**
 * Parse the arguments of `npm run release`.
 *
 * A release is only real with `--confirm`: anything else is a dry run. This is what keeps a
 * mistyped command from releasing. npm keeps for itself every option written without a `--`
 * before the script's arguments (`npm run release patch --confirm`), so the script never
 * sees it and falls back to the dry run. If npm was itself asked for a dry run (see
 * {@link NPM_DRY_RUN_VARIABLES}), the release is a dry run whatever the script was given.
 *
 * @param commandArguments - The command line arguments, without the executable and script.
 * @param environment - The environment variables of the process.
 *
 * @returns The parsed arguments.
 *
 * @throws If there is an unknown option, both options at once, an option with the brief, or
 *   not exactly one argument that is not an option.
 */
export const parseReleaseArguments = (
  commandArguments: string[],
  environment: Environment
): ReleaseArguments => {
  const options = commandArguments.filter((argument) => argument.startsWith('-'))
  const requests = commandArguments.filter((argument) => !argument.startsWith('-'))
  const unknownOption = options.find(
    (option) => option !== CONFIRM_OPTION && option !== DRY_RUN_OPTION
  )
  if (unknownOption !== undefined) {
    throw new Error(`🚨 unknown option "${unknownOption}"\n${USAGE}`)
  }
  if (options.includes(CONFIRM_OPTION) && options.includes(DRY_RUN_OPTION)) {
    throw new Error(`🚨 ${CONFIRM_OPTION} and ${DRY_RUN_OPTION} cannot be used together\n${USAGE}`)
  }
  if (requests.length !== 1) {
    throw new Error(`🚨 expected "${BRIEF_COMMAND}" or exactly one version argument\n${USAGE}`)
  }
  if (requests[0] === BRIEF_COMMAND) {
    if (options.length > 0) {
      throw new Error(`🚨 "${BRIEF_COMMAND}" takes no option\n${USAGE}`)
    }
    return { command: 'brief' }
  }
  return {
    command: 'release',
    request: requests[0],
    isDryRun: !options.includes(CONFIRM_OPTION) || getNpmDryRunVariables(environment).length > 0,
  }
}

/**
 * Explain a dry run that the person releasing may not have meant: npm kept `--confirm` for
 * itself, or was asked for a dry run while the script was given `--confirm`.
 *
 * @param commandArguments - The command line arguments, without the executable and script.
 * @param environment - The environment variables of the process.
 *
 * @returns What to tell the person releasing, or `undefined` when there is nothing to explain.
 */
export const explainDryRun = (
  commandArguments: string[],
  environment: Environment
): string | undefined => {
  if (commandArguments.includes(CONFIRM_OPTION)) {
    const variables = getNpmDryRunVariables(environment)
    return variables.length > 0
      ? `⚠️  ${CONFIRM_OPTION} was given, but npm was asked for a dry run (${variables.join(', ')}).`
      : undefined
  }
  return environment[NPM_CONFIRM_VARIABLE] === undefined
    ? undefined
    : `⚠️  npm kept ${CONFIRM_OPTION} for itself: write it after the \`--\` that separates the ` +
        `arguments of the script from those of npm.`
}

/**
 * List the changed and the untracked files of the working tree. Untracked files are always
 * listed, whatever the `status.showUntrackedFiles` setting of the person releasing.
 *
 * @param workspace - The repository.
 *
 * @returns The output of `git status --porcelain` (empty when the working tree is clean).
 */
const readWorkingTreeChanges = (workspace: Workspace): string =>
  readGit(workspace, ['status', '--porcelain', '--untracked-files=normal'])

/**
 * List what stands in the way of a release: the checkout must be on the release branch, clean
 * and at the tip of the remote branch, the tag of the current version must be part of its
 * history, and the new tag must not exist anywhere yet. The remote is read with
 * `git ls-remote` at the URL the release is pushed to, so nothing is fetched and the local
 * repository is not changed.
 *
 * @param workspace - The repository.
 * @param tag - The tag of the version to release.
 * @param previousTag - The tag of the current version.
 *
 * @returns One line per problem (empty when the release can go ahead).
 */
const getPreflightProblems = (workspace: Workspace, tag: string, previousTag: string): string[] => {
  const problems: string[] = []

  const branch = readGit(workspace, ['rev-parse', '--abbrev-ref', 'HEAD'])
  if (branch !== RELEASE_BRANCH) {
    problems.push(`the current branch is "${branch}", releases are made from "${RELEASE_BRANCH}"`)
  }

  if (readWorkingTreeChanges(workspace) !== '') {
    problems.push('the working tree has uncommitted changes')
  }

  // The compare link of the changelog entry starts at that tag, which the release must
  // therefore come after.
  if (
    hasLocalTag(workspace, previousTag) &&
    !runCommand(workspace, 'git', [
      'merge-base',
      '--is-ancestor',
      `refs/tags/${previousTag}`,
      'HEAD',
    ]).isSuccess
  ) {
    problems.push(`the tag of the current version (${previousTag}) is not an ancestor of HEAD`)
  }

  if (hasLocalTag(workspace, tag)) {
    problems.push(`the tag ${tag} already exists locally`)
  }

  // The push URL, which is not the URL `git ls-remote origin` reads when the two differ.
  const pushUrls = runCommand(workspace, 'git', ['remote', 'get-url', '--push', '--all', REMOTE])
  if (pushUrls.isSuccess && pushUrls.output.includes('\n')) {
    // A push goes to each of them, and is only atomic for one at a time.
    return [...problems, `the remote "${REMOTE}" has several push URLs, a release needs one`]
  }
  const branchReference = `refs/heads/${RELEASE_BRANCH}`
  const tagReference = `refs/tags/${tag}`
  const remote = pushUrls.isSuccess
    ? runCommand(workspace, 'git', ['ls-remote', pushUrls.output, branchReference, tagReference])
    : pushUrls
  if (!remote.isSuccess) {
    return [...problems, `the remote "${REMOTE}" could not be read (${remote.failure})`]
  }
  // One `<hash>\t<reference>` line per reference that exists on the remote.
  const remoteHashes = new Map(
    remote.output
      .split('\n')
      .filter((line) => line !== '')
      .map((line): [string, string] => {
        const [hash, reference] = line.split('\t', 2)
        return [reference, hash]
      })
  )
  const head = readGit(workspace, ['rev-parse', 'HEAD'])
  if (remoteHashes.get(branchReference) !== head) {
    problems.push(`HEAD is not the tip of ${REMOTE}/${RELEASE_BRANCH} (pull or push first)`)
  }
  if (remoteHashes.has(tagReference)) {
    problems.push(`the tag ${tag} already exists on "${REMOTE}"`)
  }
  return problems
}

/**
 * Release a new version: check the checkout, build, check that the package changed, bump the
 * version, write the release notes into the changelog, commit, tag and push. In a dry run the
 * same steps are reported and nothing is changed (no file, no git object, no reference,
 * locally or on the remote). What is wrong with the checkout (see
 * {@link getPreflightProblems}) is then reported as a warning, so that the remaining steps can
 * still be previewed; what the steps cannot be worked out without (the release files, the
 * release notes and their form, the tag of the current version, a version without a changelog
 * entry) stops a
 * dry run too.
 *
 * @param options - What to release and how.
 *
 * @returns The released version.
 *
 * @throws If the release cannot be made. Before the release commit exists, the files the
 *   release changed are restored; after it, the error says how to retry or undo.
 */
export const release = (options: ReleaseOptions): string => {
  const { directoryPath, isDryRun, log } = options
  const workspace = createWorkspace(directoryPath, options.environment)

  /**
   * Run one of the commands that change something, or only report it in a dry run.
   *
   * @param command - The executable.
   * @param commandArguments - Its arguments.
   *
   * @throws If the command fails.
   */
  const execute = (command: string, commandArguments: string[]): void => {
    log(
      `   ${isDryRun ? '⏭️  would run' : '🏃 running'}: ${formatCommand(command, commandArguments)}`
    )
    if (isDryRun) {
      return
    }
    const result = runCommand(workspace, command, commandArguments, {
      shouldStreamOutput: options.shouldStreamOutput,
    })
    if (!result.isSuccess) {
      throw new Error(`🚨 ${result.failure}`)
    }
  }

  if (options.notes.trim() === '') {
    throw new Error(`🚨 no release notes were given on the standard input\n${USAGE}`)
  }

  // The three files are committed together, and restored together if a step fails.
  const trackedFiles = new Set(readGit(workspace, ['ls-files', '--', ...RELEASE_FILES]).split('\n'))
  const untrackedFiles = RELEASE_FILES.filter((file) => !trackedFiles.has(file))
  if (untrackedFiles.length > 0) {
    throw new Error(`🚨 not tracked by git in this directory: ${untrackedFiles.join(', ')}`)
  }

  const manifest = readPackageManifest(directoryPath)
  const currentVersion = manifest.version
  const repositoryUrl = getRepositoryUrl(manifest.packageRepositoryUrl)
  const version = resolveNextVersion(currentVersion, options.request)
  const tag = `v${version}`
  const previousTag = `v${currentVersion}`

  // The notes are read into their model, by the rules of the repository when it has some:
  // what cannot be read, or does not follow the rules, stops the release before anything else.
  const cleanNotes = cleanReleaseNotes(options.notes)
  if (cleanNotes === '') {
    throw new Error('🚨 the release notes are empty')
  }
  const notesRules = readNotesRules(directoryPath)
  const notesContext = { version, level: getReleaseLevel(currentVersion, version) }
  const notesReading = readNotes(cleanNotes, notesRules, notesContext)
  if (notesReading.problems.length > 0) {
    throw new Error(
      describeNotesProblems(notesReading.problems, notesRules, notesContext) +
        (notesRules === undefined
          ? ''
          : `\n\n   What the notes should say is in ${GUIDELINES_PATH}.`)
    )
  }
  log(
    `📦 Releasing ${currentVersion} → ${version}${isDryRun ? ' (dry run: nothing is changed)' : ''}`
  )

  const problems = getPreflightProblems(workspace, tag, previousTag)
  if (problems.length > 0) {
    const list = problems.map((problem) => `   - ${problem}`).join('\n')
    if (!isDryRun) {
      throw new Error(`🚨 cannot release:\n${list}`)
    }
    log(`⚠️  A real release would stop here:\n${list}`)
  }

  // The release is what changed since that tag, which the compare link of the entry shows.
  if (!hasLocalTag(workspace, previousTag)) {
    throw new Error(
      `🚨 the tag of the current version (${previousTag}) does not exist locally (try \`git fetch --tags\`)`
    )
  }

  /**
   * Write the entry of the release from its notes.
   *
   * @param notes - The notes, as they were read.
   *
   * @returns The entry: it has the sections, the items and the code blocks of the notes, and
   *   every other character as text. Nothing of it is copied from what was given.
   */
  const renderEntry = (notes: Notes): string =>
    renderChangelogEntry({
      version,
      previousVersion: currentVersion,
      date: options.date.toISOString().slice(0, 10),
      repositoryUrl,
      notes: renderNotes(notes),
    })
  const changelogPath = path.join(directoryPath, 'CHANGELOG.md')
  const previousChangelog = readFileSync(changelogPath, 'utf8')
  let entry = renderEntry(notesReading.notes)
  // Computed before anything is changed: this fails if the version already has an entry.
  let changelog = insertChangelogEntry(previousChangelog, version, entry)
  /**
   * Format a changelog as prettier would, without writing it.
   *
   * @param content - What `CHANGELOG.md` would hold.
   *
   * @returns The content, formatted.
   *
   * @throws If prettier cannot be run.
   */
  const formatChangelog = (content: string): string => {
    const formatted = runCommand(
      workspace,
      'npx',
      ['--no-install', 'prettier', '--stdin-filepath', 'CHANGELOG.md'],
      { input: content }
    )
    if (!formatted.isSuccess) {
      throw new Error(
        `🚨 ${formatted.failure}\n   The release formats CHANGELOG.md with the prettier of the ` +
          `repository. ${
            formatted.failure.includes('missing packages')
              ? 'Install its dependencies (`npm ci`), then run this again.'
              : 'It could not: see what it says above, which is most often about its configuration.'
          }`
      )
    }
    return formatted.output
  }
  // In a dry run too: prettier formats the file before it is committed. It formats the code
  // of the blocks whose language it knows, like the code of the repository: that code is
  // taken as prettier writes it, and the entry is written again with it.
  let formattedChangelog = formatChangelog(changelog)
  if (!isSameContent(changelog, formattedChangelog)) {
    const formattedEntry = noThrow(() => extractReleaseNotes(formattedChangelog, version))
    const formattedNotes = isNormalizedError(formattedEntry)
      ? undefined
      : withCodeBlocks(notesReading.notes, readCodeBlocks(formattedEntry))
    if (formattedNotes !== undefined) {
      entry = renderEntry(formattedNotes)
      changelog = insertChangelogEntry(previousChangelog, version, entry)
      formattedChangelog = formatChangelog(changelog)
    }
  }
  // Prettier then has to leave the file as the release writes it. That is all there is to
  // check: nothing in the entry is read by prettier, or by GitHub, in another way than it
  // was written.
  assertChangelogKept(changelog, formattedChangelog, () =>
    isSameContent(previousChangelog, formatChangelog(previousChangelog))
  )

  // The full gate (lint, compile, tests, package checks), before anything is committed.
  execute('npm', ['run', 'build'])
  const publishedPackageSpec = options.publishedPackageSpec ?? `${manifest.name}@${currentVersion}`
  if (isDryRun) {
    log(`   ⏭️  would compare the package with ${publishedPackageSpec}, and stop if it is the same`)
  } else {
    // The build formats files and rewrites the README size badge. Such changes belong in a
    // commit of their own, not in the release commit: they are left in the working tree.
    const changes = readWorkingTreeChanges(workspace)
    if (changes !== '') {
      throw new Error(`🚨 \`npm run build\` changed files, commit them first:\n${changes}`)
    }
    // A release is for users: one that publishes the same files again has nothing for them.
    log(`   📦 comparing the package with ${publishedPackageSpec}`)
    const comparison = compareWithPublishedPackage(workspace, publishedPackageSpec)
    if (comparison.difference === undefined) {
      log(
        `⚠️  The package could not be compared with ${publishedPackageSpec}, which could not ` +
          `be fetched (${comparison.failure})`
      )
    } else if (isSamePackage(comparison.difference)) {
      throw new Error(
        `🚨 nothing to release: the files of the package are the same as in ${publishedPackageSpec}`
      )
    }
  }

  const committed = noThrow(() => {
    execute('npm', ['version', version, '--no-git-tag-version'])
    log(`   ${isDryRun ? '⏭️  would add' : '📝 adding'} to CHANGELOG.md:\n\n${entry}`)
    if (notesReading.notices.length > 0) {
      // Nothing to correct: what the notes have that is not written as whoever wrote them may
      // expect, said where the entry is shown.
      log(
        '   ℹ️  Check that this is what you mean (the text of the notes has inline code, ' +
          'bold text and links, and nothing else of Markdown):\n' +
          notesReading.notices
            .map((notice) => `      - line ${String(notice.lineNumber ?? 0)}: ${notice.message}`)
            .join('\n') +
          '\n      Leave it if that is what you mean. Otherwise write it in another way, or ' +
          'put it in backticks if it is code.\n'
      )
    }
    if (!isDryRun) {
      writeFileSync(changelogPath, changelog)
    }
    execute('npx', ['--no-install', 'prettier', '--write', 'CHANGELOG.md'])
    if (!isDryRun) {
      // The file as it will be committed: prettier formatted it as a whole.
      assertChangelogKept(changelog, readFileSync(changelogPath, 'utf8'), () => true)
    }
    execute('git', ['add', ...RELEASE_FILES])
    // The pre-commit hook is the build, which just ran: only the version and the changelog
    // entry changed since.
    execute('git', ['commit', '--no-verify', '--message', `🔖 release ${tag}`])
  })
  if (isNormalizedError(committed)) {
    // The tree was clean before these steps, so restoring the release files loses nothing.
    const restored = runCommand(workspace, 'git', ['checkout', 'HEAD', '--', ...RELEASE_FILES])
    throw new Error(
      `${committed.message}\n   ${
        restored.isSuccess
          ? `↩️  ${RELEASE_FILES.join(', ')} were restored, nothing was committed.`
          : `⚠️  ${RELEASE_FILES.join(', ')} could not be restored (${restored.failure}).`
      }`
    )
  }

  // Atomic: the branch and the tag are both accepted, or neither is. Nothing else is pushed,
  // even for someone whose `push.followTags` setting sends every reachable tag along, and
  // each reference is pushed to its own name, whatever `remote.origin.push` maps it to.
  const pushArguments = [
    'push',
    '--atomic',
    '--no-follow-tags',
    REMOTE,
    `refs/heads/${RELEASE_BRANCH}:refs/heads/${RELEASE_BRANCH}`,
    `refs/tags/${tag}:refs/tags/${tag}`,
  ]
  const pushed = noThrow(() => {
    execute('git', ['tag', '--annotate', tag, '--message', `Release ${version}`])
    execute('git', pushArguments)
  })
  if (isNormalizedError(pushed)) {
    throw new Error(
      [
        pushed.message,
        `   The release commit exists locally. Check what reached "${REMOTE}" with:`,
        `     git ls-remote "$(git remote get-url --push ${REMOTE})" refs/heads/${RELEASE_BRANCH} refs/tags/${tag}`,
        `   To retry (create the tag first if \`git tag --list ${tag}\` prints nothing):`,
        `     git tag --annotate ${tag} --message "Release ${version}"`,
        `     git ${pushArguments.join(' ')}`,
        '   To undo, if nothing was pushed:',
        `     git tag --delete ${tag}`,
        '     git reset --hard HEAD~1',
        `   If the push was rejected because ${REMOTE}/${RELEASE_BRANCH} has new commits: undo, pull, and release again.`,
      ].join('\n')
    )
  }

  log(
    isDryRun
      ? [
          `✅ Dry run of ${tag} complete, nothing was changed.`,
          '   Not checked by a dry run: that `npm run build` passes without changing a file, and ' +
            'that the package differs from the published one. The release checks both before ' +
            'it changes anything.',
          `   Next: check the notes above against ${GUIDELINES_PATH} ` +
            `(\`npm run release -- ${BRIEF_COMMAND}\` prints it with what changed), then show a ` +
            'maintainer the version and what makes it that level, the notes and the report ' +
            'the guidelines ask for (release blockers first), and wait for their go-ahead.',
          `   To release: the same command with ${CONFIRM_OPTION} after the version. The ` +
            'maintainer will then have to approve the version on npm.',
        ].join('\n')
      : [
          `✅ ${tag} is pushed. It is not on npm yet. What happens next:`,
          `   1. The release workflow tests the version, builds it and stages it on npm: ` +
            `${repositoryUrl}/actions/workflows/release.yml`,
          '   2. A maintainer approves the staged version with two-factor authentication: on ' +
            'npmjs.com (Staged Packages, in the menu of their profile), or with ' +
            '`npm stage approve <stage-id>`. The summary of the workflow run gives the id, ' +
            'and the shasum to check first. Tell them when the version is waiting.',
          `   3. ${manifest.name}@${version} is then public: ` +
            `\`npm view ${manifest.name}@${version} version\` prints the version once it is.`,
        ].join('\n')
  )
  return version
}
