import { execSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { isNormalizedError, noThrow } from '../../utilities/no-throw'
import { CliError } from '../utilities'

const rootDirectory = path.resolve(import.meta.dirname, '..', '..')
const snapshotsDirectory = path.resolve(import.meta.dirname, '.snapshots')

/** Project directories saved alongside each snapshot for quick restore. */
const SNAPSHOT_DIRECTORIES = ['src', 'dist']

/** Individual project files saved alongside each snapshot for reproducibility. */
const SNAPSHOT_FILES = ['package.json', 'package-lock.json', 'tsconfig.json']

/** Metadata stored alongside each snapshot. */
type SnapshotMetadata = {
  /** Name of the snapshot. */
  name: string
  /** ISO date string when the snapshot was taken. */
  date: string
  /** Git commit hash (short) at the time of the snapshot. */
  commit: string
  /** Git branch name at the time of the snapshot. */
  branch: string
  /** User-provided description. */
  description: string
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Get the short git commit hash.
 *
 * @returns The 7-character commit hash.
 */
const getGitCommit = (): string => {
  const commit = noThrow(() =>
    execSync('git rev-parse --short HEAD', { encoding: 'utf8', stdio: 'pipe' }).trim()
  )
  return isNormalizedError(commit) ? 'unknown' : commit
}

/**
 * Get the current git branch name.
 *
 * @returns The branch name.
 */
const getGitBranch = (): string => {
  const branch = noThrow(() =>
    execSync('git branch --show-current', { encoding: 'utf8', stdio: 'pipe' }).trim()
  )
  return isNormalizedError(branch) ? 'unknown' : branch
}

/**
 * Resolve the directory for a named snapshot.
 *
 * @param name - The name the snapshot was saved under (its directory name).
 *
 * @returns The absolute directory path.
 */
const snapshotDirectory = (name: string): string => path.resolve(snapshotsDirectory, name)

/**
 * Type guard for {@link SnapshotMetadata}. Verifies that all required string
 * fields are present on the value.
 *
 * @param value - The value to test.
 *
 * @returns `true` if `value` matches the {@link SnapshotMetadata} shape.
 */
const isSnapshotMetadata = (value: unknown): value is SnapshotMetadata =>
  typeof value === 'object' &&
  value !== null &&
  'name' in value &&
  typeof value.name === 'string' &&
  'date' in value &&
  typeof value.date === 'string' &&
  'commit' in value &&
  typeof value.commit === 'string' &&
  'branch' in value &&
  typeof value.branch === 'string' &&
  'description' in value &&
  typeof value.description === 'string'

/**
 * Parse and validate a snapshot metadata file.
 *
 * @param metadataPath - The path to the metadata JSON file.
 *
 * @returns The parsed metadata.
 *
 * @throws Error if the file's contents do not match the {@link SnapshotMetadata} shape.
 */
const readMetadata = (metadataPath: string): SnapshotMetadata => {
  const parsed: unknown = JSON.parse(readFileSync(metadataPath, 'utf8'))
  if (!isSnapshotMetadata(parsed)) {
    throw new Error(`Invalid snapshot metadata at ${metadataPath}: missing required fields.`)
  }
  return parsed
}

// ─── Commands ────────────────────────────────────────────────────────────────

/**
 * Save current project code as a named snapshot.
 *
 * Copies `src/`, `dist/`, `package.json`, `package-lock.json`, and `tsconfig.json`
 * for quick restore. Requires `dist/` to exist (run `npm run build` first).
 *
 * @param name - The snapshot name.
 * @param description - A description of what this snapshot represents.
 *
 * @throws CliError if a snapshot of that name exists already, or if there is no build to save.
 */
const save = (name: string, description: string): void => {
  const directory = snapshotDirectory(name)

  if (existsSync(directory)) {
    throw new CliError(`Snapshot "${name}" already exists. Use 'delete' first to overwrite.`)
  }

  const distributionDirectory = path.resolve(rootDirectory, 'dist')
  if (!existsSync(distributionDirectory)) {
    throw new CliError('No dist/ directory found. Run `npm run build` before saving a snapshot.')
  }

  mkdirSync(directory, { recursive: true })

  // Copy src/ and dist/ for quick restore.
  for (const directoryName of SNAPSHOT_DIRECTORIES) {
    const source = path.resolve(rootDirectory, directoryName)
    if (existsSync(source)) {
      execSync(`cp -r "${source}" "${path.resolve(directory, directoryName)}"`, { stdio: 'pipe' })
    }
  }

  // Copy individual config files for reproducibility.
  for (const fileName of SNAPSHOT_FILES) {
    const source = path.resolve(rootDirectory, fileName)
    if (existsSync(source)) {
      execSync(`cp "${source}" "${path.resolve(directory, fileName)}"`, { stdio: 'pipe' })
    }
  }

  // Write metadata.
  const metadata: SnapshotMetadata = {
    name,
    date: new Date().toISOString(),
    commit: getGitCommit(),
    branch: getGitBranch(),
    description,
  }
  writeFileSync(path.resolve(directory, 'metadata.json'), JSON.stringify(metadata, null, 2))

  console.log(`\nSnapshot "${name}" saved.`)
  console.log(`  Commit: ${metadata.commit}`)
  console.log(`  Branch: ${metadata.branch}`)
  console.log(`  Path:   ${directory}`)
}

/**
 * List all saved snapshots.
 */
const list = (): void => {
  if (!existsSync(snapshotsDirectory)) {
    console.log('No snapshots found.')
    return
  }

  const names = readdirSync(snapshotsDirectory)
    .filter((name) => existsSync(path.resolve(snapshotsDirectory, name, 'metadata.json')))
    .toSorted((first, second) => first.localeCompare(second, 'en'))

  if (names.length === 0) {
    console.log('No snapshots found.')
    return
  }

  const nameWidth = Math.max(12, ...names.map((name) => name.length))
  console.log(
    `${'Name'.padEnd(nameWidth)}  ${'Date'.padEnd(19)}  ${'Commit'.padEnd(8)}  ${'Branch'.padEnd(20)}  Description`
  )
  console.log('-'.repeat(nameWidth + 65))

  for (const name of names) {
    const metadata = readMetadata(path.resolve(snapshotsDirectory, name, 'metadata.json'))
    const dateObject = new Date(metadata.date)
    const year = dateObject.getFullYear()
    const month = String(dateObject.getMonth() + 1).padStart(2, '0')
    const day = String(dateObject.getDate()).padStart(2, '0')
    const hours = String(dateObject.getHours()).padStart(2, '0')
    const minutes = String(dateObject.getMinutes()).padStart(2, '0')
    const seconds = String(dateObject.getSeconds()).padStart(2, '0')
    const date = `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`
    console.log(
      `${metadata.name.padEnd(nameWidth)}  ${date}  ${metadata.commit.padEnd(8)}  ${metadata.branch.padEnd(20)}  ${metadata.description === '' ? '-' : metadata.description}`
    )
  }
}

/**
 * Delete a saved snapshot.
 *
 * @param name - The snapshot name to delete.
 *
 * @throws CliError if there is no snapshot of that name.
 */
const deleteSnapshot = (name: string): void => {
  const directory = snapshotDirectory(name)

  if (!existsSync(directory)) {
    throw new CliError(`Snapshot "${name}" not found.`)
  }

  rmSync(directory, { recursive: true })
  console.log(`Snapshot "${name}" deleted.`)
}

/**
 * Restore a snapshot's source, compiled code, and config files into the project.
 *
 * Replaces the project's `src/` and `dist/` directories and restores
 * `package.json`, `package-lock.json`, and `tsconfig.json` from the snapshot,
 * allowing instant benchmarking of a previous approach without rebuilding.
 *
 * @param name - The snapshot name to restore.
 *
 * @throws CliError if there is no snapshot of that name, if it has no source code, or if `src/` or
 *   `dist/` have changes that are not committed.
 * @throws Error if the metadata of the snapshot is not what is expected.
 */
const restore = (name: string): void => {
  const directory = snapshotDirectory(name)
  const metadataPath = path.resolve(directory, 'metadata.json')

  if (!existsSync(directory)) {
    throw new CliError(`Snapshot "${name}" not found. Use 'list' to see available snapshots.`)
  }

  // Verify the snapshot has source code.
  const snapshotSourceDirectory = path.resolve(directory, 'src')
  if (!existsSync(snapshotSourceDirectory)) {
    throw new CliError(
      `Snapshot "${name}" does not contain source code (older snapshot). Save a new one first.`
    )
  }

  // Abort if the working tree has uncommitted changes to src/ or dist/. When git itself fails
  // (not a git repo, or git not available), skip the check: only a successful git status can
  // prove the tree is dirty, and the CliError below must fire only on that proof.
  const status = noThrow(() =>
    execSync('git status --porcelain -- src/ dist/', {
      encoding: 'utf8',
      stdio: 'pipe',
    }).trim()
  )
  if (status !== '' && !isNormalizedError(status)) {
    throw new CliError(
      `Working tree has uncommitted changes in src/ or dist/. Commit or stash them before restoring.\n\n${status}`
    )
  }

  const metadata: SnapshotMetadata = existsSync(metadataPath)
    ? readMetadata(metadataPath)
    : { name, date: 'unknown', commit: 'unknown', branch: 'unknown', description: '' }

  // Replace project directories with snapshot copies.
  for (const directoryName of SNAPSHOT_DIRECTORIES) {
    const snapshotCopy = path.resolve(directory, directoryName)
    if (!existsSync(snapshotCopy)) {
      continue
    }

    const projectCopy = path.resolve(rootDirectory, directoryName)
    rmSync(projectCopy, { recursive: true, force: true })
    execSync(`cp -r "${snapshotCopy}" "${projectCopy}"`, { stdio: 'pipe' })
  }

  // Restore individual config files from the snapshot.
  for (const fileName of SNAPSHOT_FILES) {
    const snapshotCopy = path.resolve(directory, fileName)
    const projectCopy = path.resolve(rootDirectory, fileName)
    if (existsSync(snapshotCopy)) {
      execSync(`cp "${snapshotCopy}" "${projectCopy}"`, { stdio: 'pipe' })
    }
  }

  console.log(`Snapshot "${name}" restored.`)
  console.log(`  Original commit: ${metadata.commit} (${metadata.branch})`)
  console.log(`  Saved on: ${metadata.date.slice(0, 19).replace('T', ' ')}`)
  if (metadata.description !== '') {
    console.log(`  Description: ${metadata.description}`)
  }
  console.log(
    `\nBoth src/ and dist/ have been replaced along with config files. Run benchmarks to compare.`
  )
}

// ─── CLI ─────────────────────────────────────────────────────────────────────

const USAGE = `Usage: npx tsx performance/snapshots/manage.ts <command> [options]

Commands:
  save <name> <description>   Save current src/ + dist/ + config as a named snapshot
  list                        List all saved snapshots
  restore <name>              Restore a snapshot's src/, dist/, and config into the project
  delete <name>               Delete a saved snapshot

Examples:
  npx tsx performance/snapshots/manage.ts save before-optimization "Baseline before parser rewrite"
  npx tsx performance/snapshots/manage.ts restore before-optimization
  npx tsx performance/snapshots/manage.ts list
  npx tsx performance/snapshots/manage.ts delete before-optimization

npm script shortcuts:
  npm run snapshot -- save my-snapshot "Description of this version"
  npm run snapshot -- restore my-snapshot
  npm run snapshot -- list`

/**
 * Throw a CLI usage error with a friendly message.
 *
 * @param message - The error message to display.
 *
 * @throws CliError always.
 */
const fail = (message: string): never => {
  throw new CliError(message)
}

/**
 * Require a snapshot name argument, throwing a friendly error if missing.
 *
 * @param name - The snapshot name from CLI arguments.
 * @param command - The command name (for error messages).
 *
 * @returns The validated name.
 */
const requireName = (name: string | undefined, command: string): string => {
  // An empty name must be rejected too: it would resolve to the snapshots directory itself.
  return name === undefined || name === '' ? fail(`Missing snapshot name for '${command}'.`) : name
}

/** Parse the CLI command and dispatch it to the matching snapshot operation. */
const main = (): void => {
  const command = process.argv.at(2)
  const arguments_ = process.argv.slice(3)

  switch (command) {
    case 'save': {
      const saveName = requireName(arguments_[0], 'save')
      const saveDescription = arguments_.slice(1).join(' ')
      if (saveDescription === '') {
        fail(`Missing description for 'save'. Describe what this snapshot represents.`)
      }
      save(saveName, saveDescription)
      break
    }
    case 'list': {
      list()
      break
    }
    case 'restore': {
      restore(requireName(arguments_[0], 'restore'))
      break
    }
    case 'delete': {
      deleteSnapshot(requireName(arguments_[0], 'delete'))
      break
    }
    case undefined: {
      fail('No command provided.')
      break
    }
    default: {
      fail(`Unknown command: ${command}`)
    }
  }
}

const outcome = noThrow(main)
if (isNormalizedError(outcome)) {
  if (outcome.originalValue instanceof CliError) {
    console.error(`\n  ${outcome.message}\n\n${USAGE}\n`)
    process.exitCode = 1
  } else {
    throw outcome
  }
}
