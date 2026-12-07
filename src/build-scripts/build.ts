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
import { verifyEs5Output } from './verify-es5-output'
import { verifyLegacyTypes } from './verify-legacy-types'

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
// Only needed in dist/esm — CJS gets it automatically when we copy ESM → CJS later.
const declarationSource = './src/properties-file.d.ts'
const declarationTarget = 'dist/esm/properties-file.d.ts'
console.log(`   🧬 Copying ${declarationSource} to ${declarationTarget}`)
writeFileSync(declarationTarget, readFileSync(declarationSource, 'utf8'))

// Reference the declaration in the main index types.
appendFileTypeDeclaration('dist/esm/index.d.ts', './properties-file.d.ts')

// Reference the declaration in all bundler integration types.
for (const bundlerFile of readdirSync('dist/esm/bundler')) {
  if (bundlerFile.endsWith('d.ts')) {
    appendFileTypeDeclaration(`./dist/esm/bundler/${bundlerFile}`, '../properties-file.d.ts')
  }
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
 * |        Type-check the entry points under legacy resolution       |
 * +------------------------------------------------------------------+
 *
 * One program that imports every entry point at once, resolved as TypeScript's `node10`
 * resolution does (the root `types` field, and the stubs written above), without
 * `skipLibCheck`: the declarations of the two builds must not meet in a program resolved that
 * way — see `verify-legacy-types.ts`.
 */

console.log(
  `${EOL}🏃 Running build step: type-check the entry points under legacy resolution.${EOL}`
)

verifyLegacyTypes('package.json')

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
