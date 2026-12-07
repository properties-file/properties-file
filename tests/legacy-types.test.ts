/**
 * Unit tests for the type check of the package under TypeScript's legacy `node10` resolution
 * (`src/build-scripts/verify-legacy-types.ts`).
 *
 * Every test runs the check on a scratch package in its own temporary directory, laid out like
 * the real one: two builds (`dist/esm` and `dist/cjs`) with the same declarations, each with its
 * own copy of an ambient declaration (as `properties-file.d.ts` is) that the main entry and a
 * bundler entry import, and the stubs the real generator writes for it. `src/build-scripts/**`
 * is excluded from coverage, so these tests are the only thing exercising the check.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { generateSubpathStubs } from '../src/build-scripts/generate-subpath-stubs'
import { verifyLegacyTypes } from '../src/build-scripts/verify-legacy-types'

/** The ambient declaration each build has its own copy of. */
const AMBIENT_DECLARATION = [
  "declare module '*.properties' {",
  '  const properties: Record<string, string>',
  '  export { properties }',
  '}',
  '',
].join('\n')

/**
 * The declaration files of one build, by path inside the build. The main entry uses `Buffer`,
 * as the real one does, and the editor takes a type from a dependency.
 */
const BUILD_DECLARATIONS: Record<string, string> = {
  'ambient.d.ts': AMBIENT_DECLARATION,
  'index.d.ts': [
    "import './ambient.d.ts'",
    'export declare const getProperties: (content: string | Buffer) => Record<string, string>',
    '',
  ].join('\n'),
  'editor/index.d.ts': [
    "import type { Encoding } from 'dependency'",
    'export declare const edit: (content: string, encoding: Encoding) => string',
    '',
  ].join('\n'),
  'bundler/webpack.d.ts': [
    "import '../ambient.d.ts'",
    'declare const loader: (content: string) => string',
    'export default loader',
    '',
  ].join('\n'),
}

/** The subpath entry points of the scratch package, and their file inside a build. */
const SUBPATH_ENTRIES: Record<string, string> = {
  './editor': 'editor/index',
  './bundler/webpack': 'bundler/webpack',
}

/** The dependency of a scratch package, whose declarations the editor imports a type from. */
type Dependency = {
  /** Its declarations; by default, the type the editor imports and nothing else. */
  declaration?: string
  /** Its `package.json`; by default, one that names its declarations for a legacy resolver. */
  manifest?: Record<string, unknown>
}

/** Every scratch package created by the tests, removed in `afterAll`. */
const temporaryDirectories: string[] = []

/**
 * Write a file of a scratch package, creating its directory.
 *
 * @param packageRootPath - The root of the scratch package.
 * @param filePath - The file, relative to the package root.
 * @param content - What to write in it.
 */
const writePackageFile = (packageRootPath: string, filePath: string, content: string): void => {
  const absolutePath = path.join(packageRootPath, filePath)
  mkdirSync(path.dirname(absolutePath), { recursive: true })
  writeFileSync(absolutePath, content)
}

/**
 * Build the `exports` entry of an entry point whose files are `dist/{esm,cjs}/<outputPath>`.
 *
 * @param outputPath - The output path without extension (e.g. `editor/index`).
 *
 * @returns The `exports` value for the entry point.
 */
const toExportsEntry = (outputPath: string): Record<string, unknown> => ({
  import: { types: `./dist/esm/${outputPath}.d.ts`, default: `./dist/esm/${outputPath}.js` },
  require: { types: `./dist/cjs/${outputPath}.d.ts`, default: `./dist/cjs/${outputPath}.js` },
})

/**
 * Create a scratch package with both builds, a dependency in its `node_modules`, and the stubs
 * the generator writes for it.
 *
 * @param rootTypes - The root `types` field of its `package.json`.
 * @param dependency - What a test changes in the dependency the editor imports.
 *
 * @returns The path to the scratch package's `package.json`.
 */
const createPackage = (rootTypes: string, dependency: Dependency = {}): string => {
  const dependencyDeclaration = dependency.declaration ?? 'export type Encoding = string\n'
  const dependencyManifest = dependency.manifest ?? {
    name: 'dependency',
    types: 'declarations.d.ts',
  }
  const packageRootPath = mkdtempSync(path.join(tmpdir(), 'legacy-types-'))
  temporaryDirectories.push(packageRootPath)
  for (const build of ['esm', 'cjs']) {
    for (const [filePath, content] of Object.entries(BUILD_DECLARATIONS)) {
      writePackageFile(packageRootPath, `dist/${build}/${filePath}`, content)
      writePackageFile(packageRootPath, `dist/${build}/${filePath.replace(/\.d\.ts$/, '.js')}`, '')
    }
  }
  // Not named `index.d.ts`, which a legacy resolver finds without a manifest.
  writePackageFile(
    packageRootPath,
    'node_modules/dependency/declarations.d.ts',
    dependencyDeclaration
  )
  writePackageFile(
    packageRootPath,
    'node_modules/dependency/package.json',
    JSON.stringify(dependencyManifest)
  )
  const packageJsonPath = path.join(packageRootPath, 'package.json')
  const exportsMap: Record<string, unknown> = { '.': toExportsEntry('index') }
  for (const [subpath, outputPath] of Object.entries(SUBPATH_ENTRIES)) {
    exportsMap[subpath] = toExportsEntry(outputPath)
  }
  const manifest = {
    name: 'scratch',
    types: rootTypes,
    exports: exportsMap,
    files: ['bundler', 'dist', 'editor'],
  }
  writeFileSync(packageJsonPath, JSON.stringify(manifest))
  generateSubpathStubs(packageJsonPath)
  return packageJsonPath
}

/**
 * Overwrite the `types` field of a generated stub.
 *
 * @param packageJsonPath - The scratch package's `package.json`.
 * @param stubDirectory - The stub directory, relative to the package root.
 * @param types - The new `types` field.
 */
const writeStubTypes = (packageJsonPath: string, stubDirectory: string, types: string): void => {
  writePackageFile(
    path.dirname(packageJsonPath),
    `${stubDirectory}/package.json`,
    JSON.stringify({ types })
  )
}

describe('type check under legacy resolution (verify-legacy-types)', () => {
  // Each check compiles a program with the declarations of Node.js.
  jest.setTimeout(60_000)

  beforeAll(() => {
    // The generator and the check narrate what they do; keep the test output readable.
    jest.spyOn(console, 'log').mockReturnValue()
  })

  afterAll(() => {
    jest.restoreAllMocks()
    for (const directory of temporaryDirectories) {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it.each([
    ['the ESM build', 'dist/esm/index.d.ts'],
    ['the CommonJS build', 'dist/cjs/index.d.ts'],
  ])(
    'accepts the generated stubs when the root "types" field names %s',
    (_description, rootTypes) => {
      expect(() => {
        verifyLegacyTypes(createPackage(rootTypes))
      }).not.toThrow()
    }
  )

  it('rejects a stub whose "types" names the other build than the root "types" field', () => {
    const packageJsonPath = createPackage('dist/esm/index.d.ts')
    writeStubTypes(packageJsonPath, 'bundler/webpack', '../../dist/cjs/bundler/webpack.d.ts')

    expect(() => {
      verifyLegacyTypes(packageJsonPath)
    }).toThrow(
      `🚨 The entry points of ${packageJsonPath} do not type-check together under TypeScript's ` +
        'legacy "node10" resolution:\n' +
        "   dist/cjs/ambient.d.ts(3,12): TS2300: Duplicate identifier 'properties'.\n" +
        "   dist/esm/ambient.d.ts(3,12): TS2300: Duplicate identifier 'properties'."
    )
  })

  it('accepts a stub in the other build for an entry point that does not load the ambient declaration', () => {
    const packageJsonPath = createPackage('dist/esm/index.d.ts')
    writeStubTypes(packageJsonPath, 'editor', '../dist/cjs/editor/index.d.ts')

    expect(() => {
      verifyLegacyTypes(packageJsonPath)
    }).not.toThrow()
  })

  it('rejects an entry point that has no stub', () => {
    const packageJsonPath = createPackage('dist/esm/index.d.ts')
    rmSync(path.join(path.dirname(packageJsonPath), 'bundler'), { recursive: true })

    expect(() => {
      verifyLegacyTypes(packageJsonPath)
    }).toThrow(
      "   __verify-legacy-types__.ts(3,25): TS2307: Cannot find module './bundler/webpack' or " +
        'its corresponding type declarations.'
    )
  })

  it('rejects a stub that gives the JavaScript of an entry point without its declarations', () => {
    const packageJsonPath = createPackage('dist/esm/index.d.ts')
    writePackageFile(
      path.dirname(packageJsonPath),
      'editor/package.json',
      JSON.stringify({ main: '../dist/cjs/editor/main.js' })
    )
    writePackageFile(path.dirname(packageJsonPath), 'dist/cjs/editor/main.js', '')

    expect(() => {
      verifyLegacyTypes(packageJsonPath)
    }).toThrow("TS7016: Could not find a declaration file for module './editor'.")
  })

  it('leaves out an error located in the declarations of a dependency', () => {
    const packageJsonPath = createPackage('dist/esm/index.d.ts', {
      declaration: 'export type Encoding = string\nexport declare const broken: MissingType\n',
    })

    expect(() => {
      verifyLegacyTypes(packageJsonPath)
    }).not.toThrow()
  })

  it('rejects declarations that import a dependency whose own declarations only "exports" names', () => {
    // Found by a resolver that reads `exports`, not by the legacy one this check stands for.
    const packageJsonPath = createPackage('dist/esm/index.d.ts', {
      manifest: { name: 'dependency', exports: { '.': { types: './declarations.d.ts' } } },
    })

    expect(() => {
      verifyLegacyTypes(packageJsonPath)
    }).toThrow(
      "   dist/esm/editor/index.d.ts(1,31): TS2307: Cannot find module 'dependency' or its " +
        'corresponding type declarations.'
    )
  })

  it('rejects an error that has no file: a type package that cannot be found', () => {
    const packageJsonPath = createPackage('dist/esm/index.d.ts')

    expect(() => {
      verifyLegacyTypes(packageJsonPath, ['node', 'not-installed'])
    }).toThrow("   TS2688: Cannot find type definition file for 'not-installed'.")
  })

  it('rejects declarations that need a type package the program does not load', () => {
    const packageJsonPath = createPackage('dist/esm/index.d.ts')

    expect(() => {
      verifyLegacyTypes(packageJsonPath, [])
    }).toThrow("   dist/esm/index.d.ts(2,56): TS2591: Cannot find name 'Buffer'.")
  })

  it('rejects a package.json without an "exports" map', () => {
    const packageRootPath = mkdtempSync(path.join(tmpdir(), 'legacy-types-'))
    temporaryDirectories.push(packageRootPath)
    const packageJsonPath = path.join(packageRootPath, 'package.json')
    writeFileSync(packageJsonPath, JSON.stringify({ name: 'scratch' }))

    expect(() => {
      verifyLegacyTypes(packageJsonPath)
    }).toThrow(`🚨 ${packageJsonPath} has no "exports" map`)
  })
})
