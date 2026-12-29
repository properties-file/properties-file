/**
 * Compares this project with the other `.properties` packages on npm and writes the measured
 * parts of `docs/COMPARISON.md`: `npm run comparison`.
 *
 * For each package it measures what Java compliance cases it passes (`cases.ts`, checked
 * against what Java itself reads), how fast it parses, its size once bundled, and reads its
 * figures from npm. `npm run comparison -- --java` first produces the Java results again
 * (needed after a case is added or edited).
 */
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { gzipSync } from 'node:zlib'

import { isNormalizedError, noThrow } from '../../utilities/no-throw'
import { CliError } from '../utilities'

import { type CaseGroup, COMPLIANCE_CASES, type ComplianceCase } from './cases'
import { formatBytes, formatDay, formatMonth, markdownTable, writeSections } from './document'
import {
  cacheDirectory,
  COMPARED_PACKAGES,
  type ComparedPackage,
  installComparedPackages,
  readInstalledManifest,
  rootDirectory,
} from './packages'
import { generateExpected, loadExpected } from './reference'

const documentPath = path.resolve(rootDirectory, 'docs', 'COMPARISON.md')
const binariesDirectory = path.resolve(rootDirectory, 'node_modules', '.bin')

/** The number of key-value entries of the content the benchmark parses. */
const BENCHMARK_ENTRY_COUNT = 10_000
/** The number of untimed runs before the timed ones. */
const BENCHMARK_WARMUP_RUNS = 20
/** The number of timed runs; the median is reported. */
const BENCHMARK_TIMED_RUNS = 200

// ─── Compliance ────────────────────────────────────────────────────────────

/** The outcome of one compliance case for one package. */
type CaseResult = {
  /** The case. */
  complianceCase: ComplianceCase
  /** What the package did instead of what Java does, or `null` when the case passes. */
  failure: string | null
}

/**
 * Describe a value a package returned, for the list of failures.
 *
 * @param value - What the package returned for a key.
 *
 * @returns The value as JSON (`undefined` has no JSON form and is named).
 */
const describeValue = (value: unknown): string =>
  value === undefined ? 'undefined' : JSON.stringify(value)

/**
 * Describe the key-value pairs a package returned, for the list of failures.
 *
 * @param entries - The key-value pairs.
 *
 * @returns The pairs, written like an object, in the order of their keys so that two results
 * can be compared by eye.
 */
const describeEntries = (entries: Map<string, unknown>): string =>
  entries.size === 0
    ? '{}'
    : `{ ${[...entries]
        .toSorted(([first], [second]) => (first < second ? -1 : 1))
        .map(([key, value]) => `${JSON.stringify(key)}: ${describeValue(value)}`)
        .join(', ')} }`

/**
 * Run one package through every compliance case.
 *
 * @param comparedPackage - The package to run through the cases.
 * @param expected - What Java reads from each case, by case identifier.
 *
 * @returns The outcome of each case.
 *
 * @throws CliError if the package cannot be called the way `packages.ts` describes.
 */
const runCompliance = (
  comparedPackage: ComparedPackage,
  expected: Map<string, Map<string, string>>
): CaseResult[] =>
  COMPLIANCE_CASES.map((complianceCase) => {
    const expectedEntries = expected.get(complianceCase.id) ?? new Map<string, string>()
    // Loading the package is outside `noThrow`: if that fails, the harness is at fault and the
    // run stops. Only what the package does with the content counts as its result.
    const parse = comparedPackage.variants[0].prepare(complianceCase.content)
    const actualEntries = noThrow(() => comparedPackage.toEntries(parse()))
    if (isNormalizedError(actualEntries)) {
      // A `CliError` is the harness failing to call the package, not the package failing the case.
      if (actualEntries.originalValue instanceof CliError) {
        throw actualEntries.originalValue
      }
      const [firstLine = ''] = actualEntries.message.split('\n', 1)
      return { complianceCase, failure: `throws \`${firstLine.replaceAll('`', "'")}\`` }
    }
    const isSame =
      actualEntries.size === expectedEntries.size &&
      [...expectedEntries].every(
        ([key, value]) => actualEntries.has(key) && actualEntries.get(key) === value
      )
    return {
      complianceCase,
      failure: isSame
        ? null
        : `returns \`${describeEntries(actualEntries)}\` instead of \`${describeEntries(expectedEntries)}\``,
    }
  })

// ─── Benchmark ─────────────────────────────────────────────────────────────

/**
 * Time one way of parsing with one package, in this process, and print the median duration in
 * milliseconds. Each variant is timed in a process of its own (see {@link measureMedian}), so
 * that what one package teaches the JavaScript engine does not speed up or slow down the next.
 *
 * @param packageName - The npm name of the package to time.
 * @param variantIndex - The index of the variant among the package's variants.
 *
 * @throws Error if there is no such package or variant.
 */
const runBenchmarkWorker = (packageName: string, variantIndex: number): void => {
  const variant = COMPARED_PACKAGES.find(
    (comparedPackage) => comparedPackage.name === packageName
  )?.variants.at(variantIndex)
  if (variant === undefined) {
    throw new Error(`No variant ${variantIndex} for the package "${packageName}".`)
  }

  const lines: string[] = []
  for (let index = 0; index < BENCHMARK_ENTRY_COUNT; index++) {
    lines.push(`key${index}=value${index}`)
  }
  const parse = variant.prepare(lines.join('\n'))

  for (let run = 0; run < BENCHMARK_WARMUP_RUNS; run++) {
    parse()
  }
  const durations: number[] = []
  for (let run = 0; run < BENCHMARK_TIMED_RUNS; run++) {
    const start = performance.now()
    parse()
    durations.push(performance.now() - start)
  }
  const [lower = 0, upper = 0] = durations
    .toSorted((first, second) => first - second)
    .slice(BENCHMARK_TIMED_RUNS / 2 - 1, BENCHMARK_TIMED_RUNS / 2 + 1)
  console.log(JSON.stringify((lower + upper) / 2))
}

/**
 * Time one way of parsing with one package, in a new process.
 *
 * @param packageName - The npm name of the package to time.
 * @param variantIndex - The index of the variant among the package's variants.
 *
 * @returns The median duration of a parse, in milliseconds.
 *
 * @throws Error if the process fails, SyntaxError or TypeError if it does not print a duration.
 */
const measureMedian = (packageName: string, variantIndex: number): number => {
  const output = execFileSync(
    process.execPath,
    [
      ...process.execArgv,
      import.meta.filename,
      '--benchmark-worker',
      packageName,
      String(variantIndex),
    ],
    { cwd: rootDirectory, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }
  )
  const median: unknown = JSON.parse(output.trim().split('\n').at(-1) ?? '')
  if (typeof median !== 'number') {
    throw new TypeError(`The benchmark of "${packageName}" printed no duration.`)
  }
  return median
}

// ─── Size ──────────────────────────────────────────────────────────────────

/**
 * Bundle and minify a piece of code with esbuild, with the options of `npm run size` plus
 * `--platform=node` (some of the packages need Node.js modules), and measure it gzipped. The
 * code is resolved from the cache folder, where the other packages are installed.
 *
 * @param code - The code to bundle: an import of what is measured, and a use of it.
 *
 * @returns The size of the minified bundle once gzipped, in bytes.
 *
 * @throws Error if esbuild fails.
 */
const measureSize = (code: string): number =>
  gzipSync(
    execFileSync(
      path.resolve(binariesDirectory, 'esbuild'),
      ['--bundle', '--format=esm', '--minify', '--tree-shaking=true', '--platform=node'],
      { input: code, cwd: cacheDirectory, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }
    )
  ).length

// ─── npm ───────────────────────────────────────────────────────────────────

/** What npm says about a package. */
type NpmFacts = {
  /** The number of downloads over the last week npm has figures for. */
  weeklyDownloads: number
  /** The last day of that week (`YYYY-MM-DD`). */
  downloadsUntil: string
  /** The latest version published. */
  latestVersion: string
  /** When that version was published. */
  latestPublished: Date
}

/**
 * Read a member of a value that came from JSON.
 *
 * @param value - What `JSON.parse` returned.
 * @param name - Which member of it to read.
 *
 * @returns The member, or `undefined` when the value is not an object.
 */
const getMember = (value: unknown, name: string): unknown =>
  typeof value === 'object' && value !== null ? Reflect.get(value, name) : undefined

/**
 * Ask npm for the download count and the latest version of a package.
 *
 * @param name - The package name.
 *
 * @returns What npm says about the package.
 *
 * @throws CliError if npm does not answer with the expected figures.
 */
const fetchNpmFacts = async (name: string): Promise<NpmFacts> => {
  const response = await fetch(`https://api.npmjs.org/downloads/point/last-week/${name}`)
  const downloads: unknown = await response.json()
  const weeklyDownloads = getMember(downloads, 'downloads')
  const downloadsUntil = getMember(downloads, 'end')

  const view: unknown = JSON.parse(
    execFileSync('npm', ['view', name, 'time', 'dist-tags.latest', '--json'], {
      cwd: rootDirectory,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  )
  const latestVersion = getMember(view, 'dist-tags.latest')
  const latestPublished =
    typeof latestVersion === 'string'
      ? getMember(getMember(view, 'time'), latestVersion)
      : undefined

  if (
    typeof weeklyDownloads !== 'number' ||
    typeof downloadsUntil !== 'string' ||
    typeof latestVersion !== 'string' ||
    typeof latestPublished !== 'string'
  ) {
    throw new CliError(`npm did not give the downloads and the latest version of "${name}".`)
  }
  return {
    weeklyDownloads,
    downloadsUntil,
    latestVersion,
    latestPublished: new Date(latestPublished),
  }
}

// ─── Report ────────────────────────────────────────────────────────────────

/** Everything measured about one package. */
type PackageReport = {
  /** The package. */
  comparedPackage: ComparedPackage
  /** The version compared. */
  version: string
  /** What npm says about the package. */
  npmFacts: NpmFacts
  /** The outcome of each compliance case. */
  results: CaseResult[]
  /** The number of compliance cases that pass. */
  passedCount: number
  /** The median duration of a parse for each variant, in milliseconds. */
  medians: number[]
  /** The gzipped size of reading a file with the package, in bytes. */
  readingSize: number
  /** The gzipped size of the package's separate editing API, in bytes, when it has one. */
  editingSize: number | null
  /** The number of runtime dependencies. */
  dependencyCount: number
  /** The Node.js versions the package declares it supports. */
  nodeVersions: string
}

/**
 * Measure everything about one package.
 *
 * @param comparedPackage - The package to measure.
 * @param expected - What Java reads from each compliance case.
 *
 * @returns The report of the package.
 *
 * @throws CliError if a newer version of the package than the one compared is out, or if the
 * version of this project is not the one on npm.
 */
const buildReport = async (
  comparedPackage: ComparedPackage,
  expected: Map<string, Map<string, string>>
): Promise<PackageReport> => {
  console.log(`Measuring ${comparedPackage.name}...`)
  const npmFacts = await fetchNpmFacts(comparedPackage.name)
  if (comparedPackage.version !== null && comparedPackage.version !== npmFacts.latestVersion) {
    throw new CliError(
      `${comparedPackage.name} ${npmFacts.latestVersion} is out, and ${comparedPackage.version} ` +
        `is the version compared. Change its version in performance/comparison/packages.ts, ` +
        `check that the way it is called there still holds, and run the comparison again. (npm ` +
        `does not install a version published less than 7 days ago: see .npmrc.)`
    )
  }

  const manifest = readInstalledManifest(comparedPackage)
  const installedVersion = getMember(manifest, 'version')
  if (comparedPackage.version === null && installedVersion !== npmFacts.latestVersion) {
    throw new CliError(
      `${comparedPackage.name} is at ${String(installedVersion)} here, and ${npmFacts.latestVersion} is the ` +
        `latest on npm. Run the comparison on a released commit, so that the document describes ` +
        `what is on npm.`
    )
  }
  const dependencies = getMember(manifest, 'dependencies')
  const nodeVersions = getMember(getMember(manifest, 'engines'), 'node')
  const results = runCompliance(comparedPackage, expected)

  return {
    comparedPackage,
    version: typeof installedVersion === 'string' ? installedVersion : '',
    npmFacts,
    results,
    passedCount: results.filter((result) => result.failure === null).length,
    medians: comparedPackage.variants.map((_variant, variantIndex) =>
      measureMedian(comparedPackage.name, variantIndex)
    ),
    readingSize: measureSize(comparedPackage.readingSizeCode),
    editingSize:
      comparedPackage.editingSizeCode === undefined
        ? null
        : measureSize(comparedPackage.editingSizeCode),
    dependencyCount:
      typeof dependencies === 'object' && dependencies !== null
        ? Object.keys(dependencies).length
        : 0,
    nodeVersions:
      typeof nodeVersions === 'string'
        ? nodeVersions.replaceAll(' ', '').replace(/(?:\.0)+$/u, '')
        : 'Not declared',
  }
}

/**
 * Write a cell in bold when it belongs to this project's row.
 *
 * @param report - The report of the row's package.
 * @param cell - The content of the cell.
 *
 * @returns The cell.
 */
const emphasize = (report: PackageReport, cell: string): string =>
  report.comparedPackage.version === null ? `**${cell}**` : cell

/**
 * Describe the share of compliance cases a package passes.
 *
 * @param report - The report of the package.
 *
 * @returns A word and a percentage, e.g. "Mostly (91%)".
 */
const describeCompliance = (report: PackageReport): string => {
  const percentage = Math.round((report.passedCount / report.results.length) * 100)
  if (report.passedCount === report.results.length) {
    return `Full (100%)`
  }
  if (percentage >= 90) {
    return `Mostly (${percentage}%)`
  }
  return percentage >= 60 ? `Partial (${percentage}%)` : `Basic (${percentage}%)`
}

/**
 * Build the overview table.
 *
 * @param reports - The report of each package.
 *
 * @returns The Markdown of the section.
 */
const renderOverview = (reports: PackageReport[]): string => {
  const rows = reports
    .toSorted((first, second) => second.npmFacts.weeklyDownloads - first.npmFacts.weeklyDownloads)
    .map((report) =>
      [
        `[${report.comparedPackage.name}](https://www.npmjs.com/package/${report.comparedPackage.name})`,
        report.npmFacts.weeklyDownloads.toLocaleString('en-US'),
        formatMonth(report.npmFacts.latestPublished),
        describeCompliance(report),
        report.comparedPackage.typescript,
        String(report.dependencyCount),
        formatBytes(report.readingSize),
        report.comparedPackage.browser,
        report.nodeVersions,
      ].map((cell) => emphasize(report, cell))
    )
  const own = reports.find((report) => report.comparedPackage.version === null)
  const [firstReport] = reports
  return [
    markdownTable(
      [
        'Package',
        'Weekly Downloads',
        'Last Updated',
        'Java Compliance',
        'TypeScript',
        'Deps',
        'min+gzip',
        'Browser',
        'Node.js (declared)',
      ],
      ['left', 'right', 'left', 'left', 'left', 'left', 'left', 'left', 'left'],
      rows
    ),
    '',
    `> Weekly downloads are those npm reports for the week ending ${firstReport.npmFacts.downloadsUntil}. Sizes are minified and gzipped: the whole package for the others, and \`getProperties\` alone for \`properties-file\`${
      own === undefined || own.editingSize === null
        ? ''
        : ` (${formatBytes(own.editingSize)} with its editing API, \`PropertiesEditor\`)`
    }. The TypeScript and Browser columns are not measured: they are written by hand in the script.`,
  ].join('\n')
}

/**
 * Build the compliance section: the scores, the cases and what each package fails.
 *
 * @param reports - The report of each package.
 *
 * @returns The Markdown of the section.
 */
const renderCompliance = (reports: PackageReport[]): string => {
  const total = COMPLIANCE_CASES.length
  const groups = [...new Set<CaseGroup>(COMPLIANCE_CASES.map(({ group }) => group))]
  const ranked = reports.toSorted((first, second) => second.passedCount - first.passedCount)

  const scoreRows = ranked.map((report) => {
    const failedGroups = groups
      .map((group) => ({
        group,
        count: report.results.filter(
          (result) => result.complianceCase.group === group && result.failure !== null
        ).length,
      }))
      .filter(({ count }) => count > 0)
      .map(({ group, count }) => `${group} (${count})`)
    return [
      emphasize(report, report.comparedPackage.name),
      report.version,
      emphasize(
        report,
        `${report.passedCount}/${total} (${Math.round((report.passedCount / total) * 100)}%)`
      ),
      failedGroups.length === 0 ? 'Nothing' : failedGroups.join(', '),
    ]
  })

  // One row per case and one column per package, in the order the packages are listed.
  const caseRows = groups.flatMap((group) => [
    [`**${group}**`, ...reports.map(() => '')],
    ...COMPLIANCE_CASES.filter((complianceCase) => complianceCase.group === group).map(
      (complianceCase) => [
        complianceCase.title,
        ...reports.map((report) =>
          report.results.some(
            (result) => result.complianceCase === complianceCase && result.failure === null
          )
            ? 'Yes'
            : 'No'
        ),
      ]
    ),
  ])

  const failureBlocks = ranked.flatMap((report) =>
    report.passedCount === total
      ? []
      : [
          '<details>',
          `<summary><b>${report.comparedPackage.name}</b> (${report.passedCount}/${total})</summary>`,
          '',
          ...report.results
            .filter((result) => result.failure !== null)
            .map((result) => `- ${result.complianceCase.title}: ${result.failure ?? ''}`),
          '',
          '</details>',
          '',
        ]
  )

  return [
    `Each package is run against ${total} cases. A case is a small \`.properties\` content, and the expected result is what Java itself reads from it (\`java.util.Properties.load\`), not what we think it should be. The cases, the Java program and the script are in [\`performance/comparison/\`](../performance/comparison/). One defect of a package can fail several cases, so read a score together with the failures listed below it.`,
    '',
    markdownTable(
      ['Package', 'Version', 'Score', 'Fails in'],
      ['left', 'left', 'right', 'left'],
      scoreRows
    ),
    '',
    '### Case by case',
    '',
    markdownTable(
      ['Case', ...reports.map((report) => report.comparedPackage.name)],
      ['left', ...reports.map((): 'left' => 'left')],
      caseRows
    ),
    '',
    '### Specific failures',
    '',
    'What each package returns where it differs from Java:',
    '',
    ...failureBlocks,
  ].join('\n')
}

/**
 * Build the performance section.
 *
 * @param reports - The report of each package.
 *
 * @returns The Markdown of the section.
 */
const renderPerformance = (reports: PackageReport[]): string => {
  const timings = reports
    .flatMap((report) =>
      report.comparedPackage.variants.map((variant, variantIndex) => ({
        report,
        label: `${emphasize(report, report.comparedPackage.name)} (${variant.label})`,
        median: report.medians[variantIndex] ?? 0,
      }))
    )
    .toSorted((first, second) => first.median - second.median)
  const fastest = timings[0]?.median ?? 0

  return [
    `Parsing ${BENCHMARK_ENTRY_COUNT.toLocaleString('en-US')} key-value entries with the call each package documents for it, timed until the call returns: median of ${BENCHMARK_TIMED_RUNS} runs after ${BENCHMARK_WARMUP_RUNS} warm-up runs, each package in a process of its own, on Node.js ${process.versions.node.split('.', 1)[0] ?? ''}. \`java-properties\` only reads files, so its time includes reading the file (cached by the operating system) on every run, as it would in real use. Most packages return an object. \`properties-reader\` and \`java-properties\` return a reader of their own, and what reading every value from it costs is not counted.`,
    '',
    markdownTable(
      ['Package', 'Median', 'Throughput', 'Relative'],
      ['left', 'right', 'right', 'right'],
      timings.map(({ report, label, median }) => [
        label,
        emphasize(report, `${median.toFixed(1)} ms`),
        emphasize(report, `${Math.round(1000 / median).toLocaleString('en-US')} ops/sec`),
        emphasize(
          report,
          median === fastest ? 'fastest' : `${(median / fastest).toFixed(1)}x slower`
        ),
      ])
    ),
  ].join('\n')
}

/**
 * Run the comparison and write its results to `docs/COMPARISON.md`.
 *
 * @throws CliError if the project is not built, or something needed cannot be reached.
 */
const main = async (): Promise<void> => {
  const arguments_ = process.argv.slice(2)

  const workerFlagIndex = arguments_.indexOf('--benchmark-worker')
  if (workerFlagIndex !== -1) {
    runBenchmarkWorker(
      arguments_[workerFlagIndex + 1] ?? '',
      Number(arguments_[workerFlagIndex + 2])
    )
    return
  }

  if (!existsSync(path.resolve(rootDirectory, 'dist', 'cjs', 'index.js'))) {
    throw new CliError('The project is not built. Run `npm run build-artifacts` first.')
  }
  if (arguments_.includes('--java')) {
    generateExpected()
  }
  const expected = loadExpected()
  installComparedPackages()

  const reports: PackageReport[] = []
  for (const comparedPackage of COMPARED_PACKAGES) {
    reports.push(await buildReport(comparedPackage, expected))
  }

  writeSections(documentPath, {
    updated: `> **Last updated:** ${formatDay(new Date())}, by \`npm run comparison\` (see [how it is produced](../performance/README.md#comparison-with-other-packages)). Versions compared: ${reports
      .map((report) => `\`${report.comparedPackage.name}\` ${report.version}`)
      .join(
        ', '
      )}, each the latest on npm that day. The notes, the feature table and the advice at the end are kept by hand. Feel free to [open an issue](https://github.com/properties-file/properties-file/issues) if you notice something outdated.`,
    overview: renderOverview(reports),
    compliance: renderCompliance(reports),
    performance: renderPerformance(reports),
  })
  execFileSync(path.resolve(binariesDirectory, 'prettier'), ['--write', documentPath], {
    cwd: rootDirectory,
    stdio: 'ignore',
  })

  console.log('')
  for (const report of reports) {
    console.log(
      `${report.comparedPackage.name} ${report.version}: ${report.passedCount}/${report.results.length} cases, ` +
        `${report.medians.map((median) => `${median.toFixed(1)} ms`).join(' / ')}, ` +
        formatBytes(report.readingSize)
    )
  }
  console.log(`\nWrote ${documentPath}`)
}

const outcome = await noThrow(main)
if (isNormalizedError(outcome)) {
  if (outcome.originalValue instanceof CliError) {
    console.error(outcome.message)
    process.exitCode = 1
  } else {
    throw outcome
  }
}
