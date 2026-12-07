/**
 * Type check of the package as a legacy resolver sees it (invoked from `build.ts`, once the
 * legacy subpath resolution stubs are written — see `generate-subpath-stubs.ts`).
 *
 * TypeScript's `node10` resolution does not read the `exports` map: it finds `properties-file`
 * through the root `types` field of `package.json`, and each subpath entry point
 * (`properties-file/editor`, `properties-file/bundler/webpack`, …) through the `types` field of
 * its stub `package.json`. `attw` (`npm run check-package`) checks that each entry point
 * resolves that way, one at a time. It does not compile a program that imports several of them,
 * and that is where the declarations of the two builds can meet: `dist/esm` and `dist/cjs` each
 * have their own copy of the declaration of `*.properties` modules (`properties-file.d.ts`), and
 * a program that loads both does not compile (`TS2300: Duplicate identifier 'properties'`).
 *
 * This step compiles one program that imports every entry point of the `exports` map at once,
 * with `node10` resolution and without `skipLibCheck` (which would hide an error located in a
 * declaration file, as `// @ts-ignore` cannot), and fails the build on any error located in a
 * file of the package.
 *
 * The program imports each entry point by the path of its directory (`./editor`), not by the
 * name of the package (`properties-file/editor`): the lookup is the same from there on (the
 * `types` field of the `package.json` in that directory), and no copy of the package has to be
 * installed under its name. One difference: a `typesVersions` field in the root `package.json`,
 * which the package does not have, would apply to an import by name and not to these. What
 * `node10` resolution changes in this program is how the declarations of the package find the
 * ones they import from other packages (`rollup`, `esbuild`, `bun`): without their `exports`
 * map either.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'

import {
  createCompilerHost,
  createProgram,
  createSourceFile,
  flattenDiagnosticMessageText,
  getPreEmitDiagnostics,
  ModuleResolutionKind,
} from 'typescript'

import type { CompilerHost, CompilerOptions, Diagnostic } from 'typescript'

/** The directory of the build output, at the package root. */
const DIST_DIRECTORY = 'dist'

/**
 * The name of the program's only source file. It is never written: the compiler host serves it
 * from memory, as a file at the package root, so that its imports are resolved from there.
 */
const ENTRY_FILE_NAME = '__verify-legacy-types__.ts'

/** The type packages the declarations of the package need: those of Node.js, for `Buffer`. */
const TYPE_PACKAGES = ['node']

/**
 * Get the compiler options of the program: the legacy resolution, the declaration files checked
 * like any other file (`skipLibCheck`), and an entry point without declarations reported
 * (`strict`, for its `noImplicitAny`). The last two are the defaults of TypeScript 6: they are
 * set so that the check does not depend on the defaults of the compiler.
 *
 * @param typePackages - The type packages to load (the `types` option). The compiler looks for
 * them from the working directory, like every other path of the build.
 *
 * @returns The compiler options of the program.
 */
const getCompilerOptions = (typePackages: string[]): CompilerOptions => ({
  noEmit: true,
  // TypeScript 6 deprecates `node10` resolution. It still works, with `ignoreDeprecations`, and
  // it is what this step is for: the stubs exist for the projects that still use it.
  // eslint-disable-next-line @typescript-eslint/no-deprecated
  moduleResolution: ModuleResolutionKind.Node10,
  ignoreDeprecations: '6.0',
  strict: true,
  skipLibCheck: false,
  types: typePackages,
})

/**
 * Write the import specifier of an `exports` key, relative to the package root: the directory
 * a legacy resolver ends up in for that entry point, whose `package.json` (the root one, or a
 * stub) names the declarations.
 *
 * @param subpath - The `exports` key (`.`, `./editor`, `./bundler/webpack`, …).
 *
 * @returns The specifier to import from a file at the package root.
 */
const toImportSpecifier = (subpath: string): string => (subpath === '.' ? './' : subpath)

/**
 * Write the source of a module that imports every entry point. Each import has a name
 * (`import * as entry0 from './editor'`): for an import without one (`import './editor'`), the
 * compiler does not report an entry point that it resolves to JavaScript without declarations.
 *
 * @param subpaths - The keys of the `exports` map.
 *
 * @returns The source of the module.
 */
const getEntrySource = (subpaths: string[]): string =>
  subpaths
    .map(
      (subpath, index) =>
        `import * as entry${index} from ${JSON.stringify(toImportSpecifier(subpath))}\n`
    )
    .join('')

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

/**
 * Type-check a program that imports every entry point of the `exports` map of `package.json`
 * the way TypeScript's legacy `node10` resolution finds them: the root `types` field for the
 * package itself, and the generated stub of each subpath.
 *
 * @param packageJsonPath - The path to the package's `package.json`, with its build output and
 * its stubs next to it.
 * @param typePackages - The type packages the declarations of the package need. Only the tests
 * give another list than the default one.
 *
 * @throws An error listing every diagnostic that has no file (a compiler option that is refused,
 * a type package that cannot be found) or is located in a file of the package: the program
 * itself, or a file of its build output (`dist/`). An error located in the declarations of a
 * dependency is not the package's to fix, and is left out.
 */
export const verifyLegacyTypes = (
  packageJsonPath: string,
  typePackages: string[] = TYPE_PACKAGES
): void => {
  const packageRootPath = path.resolve(path.dirname(packageJsonPath))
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
  const subpaths = Object.keys(packageJson.exports)

  const entryFilePath = path.join(packageRootPath, ENTRY_FILE_NAME)
  const entrySource = getEntrySource(subpaths)

  /**
   * Check whether a file the compiler asks for is the program's source file, which exists in
   * memory only.
   *
   * @param fileName - The file name, as the compiler gives it.
   *
   * @returns `true` if the file is the one named {@link ENTRY_FILE_NAME} at the package root.
   */
  const isEntryFile = (fileName: string): boolean => path.resolve(fileName) === entryFilePath

  const options = getCompilerOptions(typePackages)
  const defaultHost = createCompilerHost(options)
  const host: CompilerHost = {
    ...defaultHost,
    fileExists: (fileName) => isEntryFile(fileName) || defaultHost.fileExists(fileName),
    readFile: (fileName) => (isEntryFile(fileName) ? entrySource : defaultHost.readFile(fileName)),
    getSourceFile: (fileName, languageVersionOrOptions, ...rest) =>
      isEntryFile(fileName)
        ? createSourceFile(fileName, entrySource, languageVersionOrOptions)
        : defaultHost.getSourceFile(fileName, languageVersionOrOptions, ...rest),
  }

  const buildOutputPrefix = path.join(packageRootPath, DIST_DIRECTORY) + path.sep

  /**
   * Check whether a file is one of the package: the program itself, or a file of its build
   * output.
   *
   * @param fileName - The file name, as the compiler gives it.
   *
   * @returns `true` if an error located in that file is an error of the package.
   */
  const isPackageFile = (fileName: string): boolean =>
    isEntryFile(fileName) || path.resolve(fileName).startsWith(buildOutputPrefix)

  const program = createProgram({ rootNames: [entryFilePath], options, host })
  const diagnostics = getPreEmitDiagnostics(program).filter(
    (diagnostic) => diagnostic.file === undefined || isPackageFile(diagnostic.file.fileName)
  )
  if (diagnostics.length > 0) {
    throw new Error(
      `🚨 The entry points of ${packageJsonPath} do not type-check together under TypeScript's ` +
        `legacy "node10" resolution:\n` +
        diagnostics
          .map((diagnostic) => `   ${formatDiagnostic(diagnostic, packageRootPath)}`)
          .join('\n')
    )
  }

  console.log(
    `   ✅ ${subpaths.length} entry points type-check together under "node10" resolution.`
  )
}
