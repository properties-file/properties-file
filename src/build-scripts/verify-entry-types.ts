/**
 * Type checks of the entry points of the package, together (invoked from `build.ts`, once the
 * legacy subpath resolution stubs are written — see `generate-subpath-stubs.ts`).
 *
 * `attw` (`npm run check-package`) checks that each entry point resolves in every resolution
 * mode, one entry point and one module format at a time. It does not compile a program that
 * imports several of them, nor one that imports them from two module formats, and that is where
 * the declarations of the two builds (`dist/esm` and `dist/cjs`) can meet. Most of them can be
 * loaded twice. A declaration made for the whole program cannot: the one of `*.properties`
 * modules (`properties-file.d.ts`), which the main entry and the bundler files import, would
 * declare `properties` twice if each build had its own copy
 * (`TS2300: Duplicate identifier 'properties'`). The build writes one copy for that reason, in
 * `dist/esm`, which the file of that name in `dist/cjs` refers to (see `build.ts`).
 *
 * Each check compiles one program without `skipLibCheck` (which would hide an error located in
 * a declaration file, as `// @ts-ignore` cannot), and fails the build on any error located in a
 * file of the package:
 *
 * - {@link verifyLegacyTypes} imports every entry point of the `exports` map at once, as
 *   TypeScript's `node10` resolution finds them. It does not read the `exports` map: it finds
 *   `properties-file` through the root `types` field of `package.json`, and each subpath entry
 *   point through the `types` field of its stub.
 * - {@link verifyMixedFormatTypes} imports every entry point at once from an ES module and from
 *   a CommonJS module of the same `node16` program: through the `import` condition of the
 *   `exports` map for the first, and through its `require` condition for the second. That
 *   program loads the declarations of both builds. It must not load the files that no entry
 *   point is meant to reach.
 * - {@link verifyPropertiesDeclaration} loads declaration files of the build by their path: one
 *   on its own (the declarations of one entry point, or the `properties-file.d.ts` of a build,
 *   which a project can name in the `files` of its `tsconfig.json`), or several together.
 *
 * Every program also imports a `.properties` file and uses the type of its `properties`, so a
 * build whose declarations no longer declare `*.properties` modules fails as well, and not only
 * one that declares them twice.
 *
 * The source files of these programs are never written: the compiler host serves them from
 * memory, as files at the package root, so that their imports are resolved from there.
 */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import {
  createCompilerHost,
  createProgram,
  createSourceFile,
  flattenDiagnosticMessageText,
  getPreEmitDiagnostics,
  ModuleKind,
  ModuleResolutionKind,
} from 'typescript'

import type { CompilerHost, CompilerOptions, Diagnostic, Program } from 'typescript'

/** The directory of the build output, at the package root. */
const DIST_DIRECTORY = 'dist'

/** The name of the only source file of the program resolved the legacy way. */
const LEGACY_ENTRY_FILE_NAME = '__verify-legacy-types__.ts'

/**
 * The names of the source files of the program that mixes module formats: under `node16`
 * resolution, an `.mts` file is an ES module and a `.cts` file a CommonJS module, whatever the
 * `package.json` next to them says.
 */
const MIXED_FORMAT_ENTRY_FILE_NAMES = [
  '__verify-mixed-format-types__.mts',
  '__verify-mixed-format-types__.cts',
]

/** The name of the source file of the program that loads one declaration file of the build. */
const DECLARATION_ENTRY_FILE_NAME = '__verify-properties-declaration__.ts'

/**
 * What every program ends with: the import of a `.properties` file, and a use of the type that
 * the declaration of `*.properties` modules gives its `properties`. No such file has to exist:
 * the compiler takes the module from that declaration, and reports the import (`TS2307`) when
 * the program has not loaded one.
 */
const PROPERTIES_IMPORT_SOURCE = [
  "import { properties } from './file.properties'",
  "export const propertiesValue: string = properties['key']",
  '',
].join('\n')

/** The type packages the declarations of the package need: those of Node.js, for `Buffer`. */
const TYPE_PACKAGES = ['node']

/** What the checks read in a `package.json`. */
type Manifest = {
  /** Its `name` field, whatever it holds. */
  name: unknown
  /** The keys of its `exports` map (`.`, `./editor`, `./bundler/webpack`, …). */
  subpaths: string[]
}

/**
 * Read the name of a package and the keys of its `exports` map.
 *
 * @param packageJsonPath - The path to the package's `package.json`.
 *
 * @returns What the checks read in it.
 *
 * @throws An error if it has no `exports` map.
 */
const readManifest = (packageJsonPath: string): Manifest => {
  const packageJson: unknown = JSON.parse(readFileSync(packageJsonPath, 'utf8'))
  if (
    typeof packageJson !== 'object' ||
    packageJson === null ||
    !('exports' in packageJson) ||
    typeof packageJson.exports !== 'object' ||
    packageJson.exports === null
  ) {
    throw new Error(`🚨 ${packageJsonPath} has no "exports" map`)
  }
  return {
    name: 'name' in packageJson ? packageJson.name : undefined,
    subpaths: Object.keys(packageJson.exports),
  }
}

/**
 * Get the compiler options every check has: the declaration files checked like any other file
 * (`skipLibCheck`), and an entry point without declarations reported (`strict`, for its
 * `noImplicitAny`). TypeScript 6 has both by default: they are set so that the checks do not
 * depend on the defaults of the compiler.
 *
 * @param typePackages - The type packages to load (the `types` option). The compiler looks for
 * them from the working directory, like every other path of the build.
 *
 * @returns The compiler options, without those that choose how modules are resolved.
 */
const getCommonOptions = (typePackages: string[]): CompilerOptions => ({
  noEmit: true,
  strict: true,
  skipLibCheck: false,
  types: typePackages,
})

/**
 * Write the source of a module that imports every entry point, then a `.properties` file
 * ({@link PROPERTIES_IMPORT_SOURCE}). Each import of an entry point has a name
 * (`import * as entry0 from './editor'`): for an import without one (`import './editor'`), the
 * compiler does not report an entry point that it resolves to JavaScript without declarations.
 *
 * @param specifiers - The import specifier of each entry point.
 *
 * @returns The source of the module.
 */
const getEntrySource = (specifiers: string[]): string =>
  specifiers
    .map((specifier, index) => `import * as entry${index} from ${JSON.stringify(specifier)}\n`)
    .join('') + PROPERTIES_IMPORT_SOURCE

/**
 * Format a diagnostic as TypeScript's own command line does.
 *
 * @param diagnostic - The diagnostic to format.
 * @param packageRootPath - The package root, which file names are shown relative to.
 *
 * @returns The diagnostic on one line: its location when it has one, its code and its message.
 */
const formatDiagnostic = (diagnostic: Diagnostic, packageRootPath: string): string => {
  const message = `TS${diagnostic.code}: ${flattenDiagnosticMessageText(diagnostic.messageText, ' ')}`
  if (diagnostic.file === undefined) {
    return message
  }
  const { line, character } = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start ?? 0)
  const filePath = path.relative(packageRootPath, diagnostic.file.fileName)
  return `${filePath}(${line + 1},${character + 1}): ${message}`
}

/** The files a program starts from. */
type ProgramRoots = {
  /** The source of each file that exists in memory only, by file name at the package root. */
  sources: Record<string, string>
  /** The files of the package to start from as well, relative to the package root. */
  packageFiles?: string[]
}

/**
 * Compile a program whose source files exist in memory only, at the package root, and fail on
 * the errors that are the package's.
 *
 * @param packageJsonPath - The path to the package's `package.json`.
 * @param roots - The files the program starts from.
 * @param options - The compiler options of the program.
 * @param failure - What it means that the program does not compile: the first line of the
 * error, before the list of what the compiler reports.
 *
 * @returns The program, which compiles.
 *
 * @throws An error listing every diagnostic that has no file (a compiler option that is refused,
 * a type package that cannot be found) or is located in a file of the package: a file of the
 * program, or a file of its build output (`dist/`). An error located in the declarations of a
 * dependency is not the package's to fix, and is left out.
 */
const typeCheckProgram = (
  packageJsonPath: string,
  roots: ProgramRoots,
  options: CompilerOptions,
  failure: string
): Program => {
  const packageRootPath = path.resolve(path.dirname(packageJsonPath))
  const rootNames = (roots.packageFiles ?? []).map((packageFile) =>
    path.join(packageRootPath, packageFile)
  )
  const sourceByPath = new Map<string, string>()
  for (const [fileName, source] of Object.entries(roots.sources)) {
    const sourcePath = path.join(packageRootPath, fileName)
    rootNames.push(sourcePath)
    sourceByPath.set(sourcePath, source)
  }

  /**
   * Get the source of a file the compiler asks for, if it is one of the program's source files,
   * which exist in memory only.
   *
   * @param fileName - The file name, as the compiler gives it.
   *
   * @returns Its source, or `undefined` for a file to look for on disk.
   */
  const getMemorySource = (fileName: string): string | undefined =>
    sourceByPath.get(path.resolve(fileName))

  const defaultHost = createCompilerHost(options)
  const host: CompilerHost = {
    ...defaultHost,
    fileExists: (fileName) =>
      getMemorySource(fileName) !== undefined || defaultHost.fileExists(fileName),
    readFile: (fileName) => getMemorySource(fileName) ?? defaultHost.readFile(fileName),
    getSourceFile: (fileName, languageVersionOrOptions, ...rest) => {
      const source = getMemorySource(fileName)
      return source === undefined
        ? defaultHost.getSourceFile(fileName, languageVersionOrOptions, ...rest)
        : createSourceFile(fileName, source, languageVersionOrOptions)
    },
  }

  const buildOutputPrefix = path.join(packageRootPath, DIST_DIRECTORY) + path.sep

  /**
   * Check whether a file is one of the package: a file of the program, or a file of its build
   * output.
   *
   * @param fileName - The file name, as the compiler gives it.
   *
   * @returns `true` if an error located in that file is an error of the package.
   */
  const isPackageFile = (fileName: string): boolean =>
    getMemorySource(fileName) !== undefined || path.resolve(fileName).startsWith(buildOutputPrefix)

  const program = createProgram({ rootNames, options, host })
  const diagnostics = getPreEmitDiagnostics(program).filter(
    (diagnostic) => diagnostic.file === undefined || isPackageFile(diagnostic.file.fileName)
  )
  if (diagnostics.length > 0) {
    throw new Error(
      `🚨 ${failure}:\n` +
        diagnostics
          .map((diagnostic) => `   ${formatDiagnostic(diagnostic, packageRootPath)}`)
          .join('\n')
    )
  }
  return program
}

/**
 * Type-check a program that imports every entry point of the `exports` map of `package.json`
 * the way TypeScript's legacy `node10` resolution finds them: the root `types` field for the
 * package itself, and the generated stub of each subpath.
 *
 * The program imports each entry point by the path of its directory (`./editor`), not by the
 * name of the package (`properties-file/editor`): the lookup is the same from there on (the
 * `types` field of the `package.json` in that directory, the root one or a stub). One
 * difference: a `typesVersions` field in the root `package.json`, which the package does not
 * have, would apply to an import by name and not to these. What `node10` resolution changes in
 * this program is how the declarations of the package find the ones they import from other
 * packages (`rollup`, `esbuild`, `bun`): without their `exports` map either.
 *
 * @param packageJsonPath - The path to the package's `package.json`, with its build output and
 * its stubs next to it.
 * @param typePackages - The type packages the declarations of the package need. Only the tests
 * give another list than the default one.
 *
 * @throws An error listing what does not compile (see {@link typeCheckProgram}).
 */
export const verifyLegacyTypes = (
  packageJsonPath: string,
  typePackages: string[] = TYPE_PACKAGES
): void => {
  const { subpaths } = readManifest(packageJsonPath)
  typeCheckProgram(
    packageJsonPath,
    {
      sources: {
        [LEGACY_ENTRY_FILE_NAME]: getEntrySource(
          subpaths.map((subpath) => (subpath === '.' ? './' : subpath))
        ),
      },
    },
    {
      ...getCommonOptions(typePackages),
      // TypeScript 6 deprecates `node10` resolution. It still works, with `ignoreDeprecations`,
      // and it is what this check is for: the stubs exist for the projects that still use it.
      // eslint-disable-next-line @typescript-eslint/no-deprecated
      moduleResolution: ModuleResolutionKind.Node10,
      ignoreDeprecations: '6.0',
    },
    `The entry points of ${packageJsonPath} do not type-check together under TypeScript's ` +
      `legacy "node10" resolution`
  )

  console.log(
    `   ✅ ${subpaths.length} entry points type-check together under "node10" resolution.`
  )
}

/**
 * Type-check a program in which an ES module and a CommonJS module both import every entry
 * point of the `exports` map of `package.json`, under TypeScript's `node16` resolution: the
 * first gets the declarations its `import` condition names and the second the ones its
 * `require` condition names, so the declarations of both builds are loaded in one program.
 *
 * Both modules import the entry points by the name of the package (`properties-file/editor`):
 * `node16` resolution, like Node.js, finds a package that imports itself by its name through
 * its own `exports` map, so no copy of the package has to be installed under that name.
 *
 * @param packageJsonPath - The path to the package's `package.json`, with its build output next
 * to it.
 * @param unreachedPaths - The declaration files of the build that no entry point is meant to
 * load, relative to the package root: those that are only there for a project that names
 * their path (`dist/cjs/properties-file.d.ts`).
 * @param typePackages - The type packages the declarations of the package need. Only the tests
 * give another list than the default one.
 *
 * @throws An error if `package.json` has no name to import, if one of `unreachedPaths` names no
 * file (the program could never load it, so the check would never fail), an error listing what
 * does not compile (see {@link typeCheckProgram}), or an error listing the files the program
 * loads among those that no entry point is meant to load.
 */
export const verifyMixedFormatTypes = (
  packageJsonPath: string,
  unreachedPaths: string[],
  typePackages: string[] = TYPE_PACKAGES
): void => {
  const { name, subpaths } = readManifest(packageJsonPath)
  if (typeof name !== 'string' || name === '') {
    throw new Error(`🚨 ${packageJsonPath} has no "name" to import its entry points by`)
  }
  const packageRootPath = path.resolve(path.dirname(packageJsonPath))
  const missingPaths = unreachedPaths.filter(
    (unreachedPath) => !existsSync(path.join(packageRootPath, unreachedPath))
  )
  if (missingPaths.length > 0) {
    throw new Error(
      `🚨 ${missingPaths.join(', ')}, which no entry point of ${packageJsonPath} is meant to ` +
        `load, does not exist`
    )
  }
  const entrySource = getEntrySource(subpaths.map((subpath) => path.posix.join(name, subpath)))
  const sources: Record<string, string> = {}
  for (const fileName of MIXED_FORMAT_ENTRY_FILE_NAMES) {
    sources[fileName] = entrySource
  }
  const program = typeCheckProgram(
    packageJsonPath,
    { sources },
    { ...getCommonOptions(typePackages), module: ModuleKind.Node16 },
    `The entry points of ${packageJsonPath} do not type-check together in a "node16" program ` +
      `that imports them from an ES module and from a CommonJS module`
  )
  const reachedPaths = unreachedPaths.filter(
    (unreachedPath) =>
      program.getSourceFile(path.join(packageRootPath, unreachedPath)) !== undefined
  )
  if (reachedPaths.length > 0) {
    throw new Error(
      `🚨 The entry points of ${packageJsonPath} load ${reachedPaths.join(', ')}, which no entry ` +
        `point is meant to load`
    )
  }

  console.log(
    `   ✅ ${subpaths.length} entry points type-check together when an ES module and a ` +
      `CommonJS module import them ("node16" resolution).`
  )
}

/**
 * Type-check a program that loads declaration files of the build by their path and imports a
 * `.properties` file. With one file, it shows that the file brings the declaration of
 * `*.properties` modules on its own: the declarations of an entry point without those of the
 * other entry points, or the `properties-file.d.ts` of a build, which a project can name in the
 * `files` of its `tsconfig.json` to have the declaration without importing the package. With
 * several files, it shows that they do not bring that declaration twice.
 *
 * @param packageJsonPath - The path to the package's `package.json`, with its build output next
 * to it.
 * @param declarationPaths - The declaration files to load, relative to the package root
 * (`dist/cjs/index.d.ts`).
 * @param typePackages - The type packages the declarations of the package need. Only the tests
 * give another list than the default one.
 *
 * @throws An error listing what does not compile (see {@link typeCheckProgram}): a file does
 * not exist or has an error, or the files do not bring the declaration of `*.properties`
 * modules exactly once.
 */
export const verifyPropertiesDeclaration = (
  packageJsonPath: string,
  declarationPaths: string[],
  typePackages: string[] = TYPE_PACKAGES
): void => {
  typeCheckProgram(
    packageJsonPath,
    {
      sources: { [DECLARATION_ENTRY_FILE_NAME]: PROPERTIES_IMPORT_SOURCE },
      packageFiles: declarationPaths,
    },
    { ...getCommonOptions(typePackages), module: ModuleKind.Node16 },
    `A program that loads ${declarationPaths.join(', ')} of ${packageJsonPath} and imports a ` +
      `".properties" file does not type-check`
  )

  const loadedFiles =
    declarationPaths.length === 1
      ? declarationPaths.join('')
      : `${declarationPaths.length} declaration files together`
  console.log(`   ✅ ".properties" modules are declared for a program that loads ${loadedFiles}.`)
}
