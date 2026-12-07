import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { EOL } from 'node:os'
import path from 'node:path'

import { transformSync } from '@swc/core'
import { minify_sync as minify } from 'terser'

import { generateSubpathStubs } from './generate-subpath-stubs'
import {
  verifyLegacyTypes,
  verifyMixedFormatTypes,
  verifyPropertiesDeclaration,
} from './verify-entry-types'
import { verifyEs5Output } from './verify-es5-output'

/** Matches ESM/CJS build files (`.js` and `.d.ts`). */
const REGEX_ESM_BUILD_FILES = /\.(?:d\.ts|js)$/

/** Matches JavaScript files (`.js`). */
const REGEX_JS_FILES = /\.js$/

/** Matches import/require paths without file extensions that need ESM extensions added. */
const REGEX_EXTENSIONLESS_IMPORTS =
  /(?<importClause>from\s*|import\s*)(?<quote>["'])(?<modulePath>(?!.*\.(?:js|ts))(?:\.|\.?\.\/.*?)\.?)\k<quote>/g

/**
 * +------------------------------------------------------------------+
 * |                    Add file type declarations                    |
 * +------------------------------------------------------------------+
 */

console.log(`${EOL}🏃 Running build step: add file type declarations.${EOL}`)

/**
 * Append a type declaration to another type file.
 *
 * @param targetTypeFilePath - The `.d.ts` file the import statement is appended to.
 * @param typeDeclarationFilePath - The declaration file to import, relative to the target.
 */
const appendFileTypeDeclaration = (
  targetTypeFilePath: string,
  typeDeclarationFilePath: string
): void => {
  console.log(
    `   🔗 Adding file type declaration (${typeDeclarationFilePath}) to ${targetTypeFilePath}`
  )
  writeFileSync(
    targetTypeFilePath,
    `${readFileSync(targetTypeFilePath, 'utf8')}${EOL}// Enables type recognition for direct \`.properties\` file imports.${EOL}import '${typeDeclarationFilePath}'${EOL}`
  )
}

// Copy the .properties file type declaration (not a module, so TSC doesn't emit it).
// It declares `*.properties` modules for the whole program that loads it, so the package has one
// copy of it, here in dist/esm: the CJS build gets a file that refers to this one, not a copy
// of it (see "Generate CJS build from ESM" below).
const declarationSource = './src/properties-file.d.ts'
const declarationTarget = 'dist/esm/properties-file.d.ts'
console.log(`   🧬 Copying ${declarationSource} to ${declarationTarget}`)
writeFileSync(declarationTarget, readFileSync(declarationSource, 'utf8'))

// The declaration files that import it, by path inside a build: the main index types and all
// bundler integration types.
const declarationImporterPaths = [
  'index.d.ts',
  ...readdirSync('dist/esm/bundler')
    .filter((bundlerFile) => bundlerFile.endsWith('d.ts'))
    .map((bundlerFile) => `bundler/${bundlerFile}`),
]

/**
 * Get the path by which a declaration file of a build imports the declaration of `.properties`
 * modules, which is in the ESM build.
 *
 * @param buildDirectoryPath - The directory of the build (`dist/esm` or `dist/cjs`).
 * @param importerPath - The declaration file, by path inside the build.
 *
 * @returns The import path, relative to the declaration file.
 */
const getDeclarationImportPath = (buildDirectoryPath: string, importerPath: string): string => {
  const importPath = path.posix.relative(
    path.posix.dirname(`${buildDirectoryPath}/${importerPath}`),
    declarationTarget
  )
  return importPath.startsWith('.') ? importPath : `./${importPath}`
}

for (const importerPath of declarationImporterPaths) {
  appendFileTypeDeclaration(
    `dist/esm/${importerPath}`,
    getDeclarationImportPath('dist/esm', importerPath)
  )
}

/**
 * +-----------------------------------------------------------------+
 * |                     Add ESM file extensions                     |
 * +-----------------------------------------------------------------+
 */

/**
 * Get all file paths matching a pattern from a directory (recursively).
 *
 * @param directoryPath - The path to the directory to search.
 * @param filePattern - A regex pattern to match file names against.
 *
 * @returns An array of matching relative file paths.
 */
const getFilePaths = (directoryPath: string, filePattern: RegExp): string[] =>
  readdirSync(directoryPath, { withFileTypes: true }).reduce<string[]>((files, entry) => {
    const absoluteEntryPath = path.resolve(directoryPath, entry.name)
    const relativeEntryPath = path.relative(process.cwd(), absoluteEntryPath)
    if (entry.isDirectory()) {
      return [...files, ...getFilePaths(absoluteEntryPath, filePattern)]
    }
    if (entry.isFile() && filePattern.test(absoluteEntryPath)) {
      return [...files, relativeEntryPath]
    }
    return files
  }, [])

/**
 * +-----------------------------------------------------------------+
 * |         Bundle getProperties entry with esbuild                 |
 * +-----------------------------------------------------------------+
 *
 * The main entry (src/index.ts, downleveled to .transformed-src/index.ts by
 * src/build-scripts/downlevel/transform.ts) imports unescapeContent and character
 * constants from shared modules. This step uses esbuild to bundle it
 * from TypeScript source into a single self-contained file with
 * optimal minification. The existing SWC + terser pipeline then
 * processes this output for ES5 downleveling and final minification,
 * benefiting both ESM and CJS builds.
 */

console.log(`${EOL}🏃 Running build step: bundle getProperties entry with esbuild.${EOL}`)

{
  const indexPath = path.resolve('dist/esm/index.js')
  const sourcePath = path.resolve('.transformed-src/index.ts')
  const { execSync } = await import('node:child_process')
  execSync(
    `npx esbuild ${sourcePath} --bundle --format=esm --platform=neutral --target=es2015 --minify --outfile=${indexPath}`,
    { stdio: 'pipe' }
  )
  console.log(`   📦 Bundled dist/esm/index.js (${readFileSync(indexPath, 'utf8').length} bytes)`)
}

/**
 * +-----------------------------------------------------------------+
 * |                     Add ESM file extensions                     |
 * +-----------------------------------------------------------------+
 */

console.log(`${EOL}🏃 Running build step: add ESM file extensions.${EOL}`)

for (const filePath of getFilePaths('dist/esm', REGEX_ESM_BUILD_FILES)) {
  const fileContent = readFileSync(filePath, 'utf8')
  REGEX_EXTENSIONLESS_IMPORTS.lastIndex = 0
  const newFileContent = fileContent.replaceAll(
    REGEX_EXTENSIONLESS_IMPORTS,
    (_match, importClause: string, quote: string, modulePath: string) => {
      const importPath = path.resolve(path.join(path.dirname(filePath), modulePath))

      // If the path exists without any extensions then it should be a directory.
      const isImportPathDirectory = existsSync(importPath)

      if (isImportPathDirectory && !statSync(importPath).isDirectory()) {
        throw new Error(`🚨 Expected ${isImportPathDirectory} to be a directory`)
      }

      // Add the missing extension or `/index` to the path to make it ESM compatible.
      const esmPath = isImportPathDirectory ? `${importPath}/index.js` : `${importPath}.js`

      if (!existsSync(esmPath)) {
        throw new Error(`🚨 File not found: ${esmPath}`)
      }

      if (!statSync(esmPath).isFile()) {
        throw new Error(`🚨 Expected ${isImportPathDirectory} to be a file`)
      }

      const newPath = `${modulePath}${isImportPathDirectory ? '/index' : ''}.js`
      console.log(`   ➕ ${filePath}: replacing "${modulePath}" by "${newPath}"`)
      return `${importClause}${quote}${newPath}${quote}`
    }
  )

  writeFileSync(filePath, newFileContent)
}

/**
 * +------------------------------------------------------------------+
 * |                   Downlevel ES2015 to ES5 (SWC)                  |
 * +------------------------------------------------------------------+
 */

console.log(`${EOL}🏃 Running build step: downlevel ESM ES2015 → ES5 via SWC.${EOL}`)

for (const filePath of getFilePaths('dist/esm', REGEX_JS_FILES)) {
  const result = transformSync(readFileSync(filePath, 'utf8'), {
    jsc: {
      target: 'es5',
      parser: { syntax: 'ecmascript' },
      /**
       * Lower `for...of` to plain index loops instead of the iterator protocol. Without this,
       * SWC emits an unguarded `Symbol.iterator` call that throws on pre-ES2015 runtimes
       * (caught by the Node.js 0.4 functional replay test). Safe because shipped code only
       * iterates arrays — enforced by the local `array-iteration-only` ESLint rule.
       */
      assumptions: { iterableIsArray: true },
    },
    module: { type: 'es6' },
  })
  console.log(`   ⬇️  Downleveling: ${filePath}`)
  writeFileSync(filePath, result.code)
}

/**
 * +------------------------------------------------------------------+
 * |                  Generate CJS build from ESM (SWC)               |
 * +------------------------------------------------------------------+
 */

console.log(`${EOL}🏃 Running build step: generate CJS from ESM via SWC.${EOL}`)

// Copy the entire ESM output (JS + declarations) to dist/cjs.
mkdirSync('dist/cjs', { recursive: true })
cpSync('dist/esm', 'dist/cjs', { recursive: true })

// The declaration of `*.properties` modules is the one file that must not be a copy: it
// declares those modules for the whole program that loads it, so a program that loaded the one
// of each build (an ES module and a CommonJS module that both import the package, for instance)
// would declare `properties` twice and not compile without `skipLibCheck` (`TS2300`). The CJS
// declarations import the one of the ESM build, not the file next to them.
for (const importerPath of declarationImporterPaths) {
  const filePath = `dist/cjs/${importerPath}`
  const esmImport = `import '${getDeclarationImportPath('dist/esm', importerPath)}'`
  const cjsImport = `import '${getDeclarationImportPath('dist/cjs', importerPath)}'`
  const fileContent = readFileSync(filePath, 'utf8')
  if (fileContent.split(esmImport).length !== 2) {
    throw new Error(`🚨 Expected ${filePath} to have \`${esmImport}\` once`)
  }
  console.log(`   🔗 ${filePath}: replacing "${esmImport}" by "${cjsImport}"`)
  writeFileSync(
    filePath,
    fileContent.replace(esmImport, () => cjsImport)
  )
}

// The file next to them, which was a copy up to version 5.0.7, becomes a file that only refers
// to the one of the ESM build: a project can name its path without importing an entry point
// (in the `files` of its `tsconfig.json`, for instance), and still gets the declaration that
// way. It is a `/// <reference path>` directive and not an import because TypeScript before 5.0
// does not resolve an import whose path ends in `.d.ts`. The CJS declarations do not go through
// this file, because a tool that copies the declarations an entry point imports into one file
// (`rollup-plugin-dts`) does not always follow the directive: the type check of the entry
// points fails if they load it. Two uses of paths that `exports` does not name are lost with the
// copy: a project that names this file and sets `noResolve` no longer gets the declaration
// from it, since the compiler does not follow the directive then either, and a copy of
// `dist/cjs` taken without `dist/esm` no longer has the declaration.
//
// The alternative that keeps a copy per build was tried and dropped: TypeScript lets two files
// declare `properties` when both write it as an exported `var` of the same type, but a project
// that declares `*.properties` modules itself, with an exported `const` in a `.ts` file that
// the compiler loads first, and sets `skipLibCheck`, compiles with the `const` of 5.0.7 and not
// with a `var`: the error moves from the package's file, which `skipLibCheck` hides, to the
// project's.
const cjsDeclarationTarget = 'dist/cjs/properties-file.d.ts'
console.log(`   🔗 Writing ${cjsDeclarationTarget}, which refers to ${declarationTarget}`)
writeFileSync(
  cjsDeclarationTarget,
  `// The declaration of \`.properties\` modules is in the ESM build: one copy for both builds.${EOL}/// <reference path="../esm/properties-file.d.ts" />${EOL}`
)

// Convert ESM JavaScript to CommonJS via SWC.
for (const filePath of getFilePaths('dist/cjs', REGEX_JS_FILES)) {
  const result = transformSync(readFileSync(filePath, 'utf8'), {
    jsc: { parser: { syntax: 'ecmascript' } },
    module: { type: 'commonjs' },
  })
  console.log(`   🔄 Converting to CJS: ${filePath}`)
  writeFileSync(filePath, result.code)
}

// Mark the CJS directory so Node.js treats .js files as CommonJS.
writeFileSync('dist/cjs/package.json', '{ "type": "commonjs" }')

/**
 * +------------------------------------------------------------------+
 * |             Verify ES5 output (es-x on the built files)          |
 * +------------------------------------------------------------------+
 *
 * Authoritative artifact-level compatibility gate — see `verify-es5-output.ts` for the full
 * design (aggressive-mode es-x, the derived ban on every post-ES5 built-in global, the
 * SWC-helper allowlist exemption, and the fail-closed handling of files it cannot verify).
 * Extracted into its own module so the gate itself is unit-testable.
 */

console.log(`${EOL}🏃 Running build step: verify ES5 output via es-x.${EOL}`)

await verifyEs5Output('dist/esm', 'module')
await verifyEs5Output('dist/cjs', 'script')

/**
 * +----------------------------------------------------------------+
 * |                          Minify build                          |
 * +----------------------------------------------------------------+
 */

const minifyBuildDirectoryPaths = ['dist/cjs', 'dist/esm']

console.log(`${EOL}🏃 Running build script: minify build.${EOL}`)

for (const buildDirectoryPath of minifyBuildDirectoryPaths) {
  for (const filePath of getFilePaths(buildDirectoryPath, REGEX_JS_FILES)) {
    const result = minify(readFileSync(filePath, 'utf8'))
    if (result.code === undefined) {
      throw new Error('Minification failed')
    }
    console.log(`   📦 Minifying file: ${filePath}`)
    writeFileSync(filePath, result.code)
  }
}

/**
 * +------------------------------------------------------------------+
 * |              Generate legacy subpath resolution stubs            |
 * +------------------------------------------------------------------+
 *
 * One stub `package.json` per `exports` subpath at the package root (e.g.
 * `editor/package.json` → `../dist/cjs/editor/index.js`), so resolvers that predate `exports`
 * (Node.js before 12.7, webpack 4, TypeScript's `node10` resolution) still find every entry point.
 * Derived from the `exports` map on every build — see `generate-subpath-stubs.ts`.
 */

console.log(`${EOL}🏃 Running build step: generate legacy subpath resolution stubs.${EOL}`)

generateSubpathStubs('package.json')

/**
 * +------------------------------------------------------------------+
 * |               Type-check the entry points together               |
 * +------------------------------------------------------------------+
 *
 * Two programs that import every entry point at once, without `skipLibCheck`: one resolved as
 * TypeScript's `node10` resolution does (the root `types` field, and the stubs written above),
 * and one in which an ES module and a CommonJS module both import them through the `exports`
 * map, which loads the declarations of both builds, and must not load the file of the CJS build
 * that only refers to the declaration of `.properties` modules. Then one program per
 * declaration file that has to bring that declaration on its own: in each build, the main
 * index types, the bundler integration types and `properties-file.d.ts`. Then one program that
 * loads all those files together, where a second copy of the declaration would show. Each of
 * these programs imports a `.properties` file — see `verify-entry-types.ts`.
 */

console.log(`${EOL}🏃 Running build step: type-check the entry points together.${EOL}`)

verifyLegacyTypes('package.json')
verifyMixedFormatTypes('package.json', [cjsDeclarationTarget])
const declarationPaths = ['properties-file.d.ts', ...declarationImporterPaths].flatMap(
  (declarationPath) => [`dist/esm/${declarationPath}`, `dist/cjs/${declarationPath}`]
)
for (const declarationPath of declarationPaths) {
  verifyPropertiesDeclaration('package.json', [declarationPath])
}
verifyPropertiesDeclaration('package.json', declarationPaths)

/**
 * +------------------------------------------------------------------+
 * |                       Delete build scripts                       |
 * +------------------------------------------------------------------+
 */

console.log(`${EOL}🏃 Running build script: delete build scripts.${EOL}`)

rmSync('dist/build-scripts', { recursive: true, force: true })

/**
 * +------------------------------------------------------------------+
 * |               Delete the downlevel transform shadow tree          |
 * +------------------------------------------------------------------+
 */

console.log(`${EOL}🏃 Running build script: delete .transformed-src/.${EOL}`)

rmSync('.transformed-src', { recursive: true, force: true })
