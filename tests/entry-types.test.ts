/**
 * Unit tests for the type checks of the entry points of the package, together
 * (`src/build-scripts/verify-entry-types.ts`).
 *
 * Every test runs a check on a scratch package in its own temporary directory, laid out like
 * the real one: two builds (`dist/esm` and `dist/cjs`) with the same declarations, an ambient
 * declaration (as `properties-file.d.ts` is) that the main entry and a bundler entry import, and
 * the stubs the real generator writes for it. The real package has one copy of the ambient
 * declaration, in the ESM build, which the CommonJS build imports as well; a scratch package can
 * also have one copy per build, or none, which is what the checks are there to refuse.
 * `src/build-scripts/**` is excluded from coverage, so these tests are the only thing
 * exercising the checks.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { generateSubpathStubs } from '../src/build-scripts/generate-subpath-stubs'
import {
  verifyLegacyTypes,
  verifyMixedFormatTypes,
  verifyPropertiesDeclaration,
} from '../src/build-scripts/verify-entry-types'

/** An ambient declaration: it declares modules for the whole program that loads it. */
const AMBIENT_DECLARATION = [
  "declare module '*.properties' {",
  '  const properties: Record<string, string>',
  '  export { properties }',
  '}',
  '',
].join('\n')

/** Where the ambient declaration of a scratch package is. */
type AmbientLayout =
  /** One copy, in the ESM build, which the CommonJS build imports too (the real package). */
  | 'shared'
  /** One copy, in the ESM build; the CommonJS entry points go through the file that refers to it. */
  | 'referred'
  /** One copy in each build. */
  | 'per-build'
  /** Nowhere: the file of each build declares nothing and refers to nothing. */
  | 'missing'

/** A build of a scratch package. */
type Build = 'esm' | 'cjs'

/**
 * The file of a build at the path of the ambient declaration, by layout. In the real package,
 * the one of the CommonJS build only refers to the declaration, for a project that names it.
 */
const BUILD_AMBIENT_FILE: Record<AmbientLayout, Record<Build, string>> = {
  shared: { esm: AMBIENT_DECLARATION, cjs: '/// <reference path="../esm/ambient.d.ts" />\n' },
  referred: { esm: AMBIENT_DECLARATION, cjs: '/// <reference path="../esm/ambient.d.ts" />\n' },
  'per-build': { esm: AMBIENT_DECLARATION, cjs: AMBIENT_DECLARATION },
  missing: { esm: 'export {}\n', cjs: 'export {}\n' },
}

/**
 * Get the declaration files of one build, by path inside the build. The main entry uses
 * `Buffer`, as the real one does, and the editor takes a type from a dependency.
 *
 * @param ambientLayout - Where the ambient declaration is: the main entry and the bundler
 * entry import the one of their build, or the one of the ESM build when it is the only one.
 * @param build - Which of the two builds the files are for.
 *
 * @returns The content of each declaration file of the build.
 */
const getBuildDeclarations = (
  ambientLayout: AmbientLayout,
  build: Build
): Record<string, string> => {
  const ambientDirectory = ambientLayout === 'shared' && build === 'cjs' ? '../esm/' : './'
  return {
    'ambient.d.ts': BUILD_AMBIENT_FILE[ambientLayout][build],
    'index.d.ts': [
      `import '${ambientDirectory}ambient.d.ts'`,
      'export declare const getProperties: (content: string | Buffer) => Record<string, string>',
      '',
    ].join('\n'),
    'editor/index.d.ts': [
      "import type { Encoding } from 'dependency'",
      'export declare const edit: (content: string, encoding: Encoding) => string',
      '',
    ].join('\n'),
    'bundler/webpack.d.ts': [
      `import '../${ambientDirectory}ambient.d.ts'`,
      'declare const loader: (content: string) => string',
      'export default loader',
      '',
    ].join('\n'),
  }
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

/** What a test chooses in a scratch package. */
type PackageOptions = {
  /** The root `types` field of its `package.json`; by default, the main entry of the ESM build. */
  rootTypes?: string
  /** Where its ambient declaration is; by default one copy, in the ESM build. */
  ambientLayout?: AmbientLayout
  /** What changes in the dependency the editor imports. */
  dependency?: Dependency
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
 * Create a scratch package named `scratch` with both builds, a dependency in its
 * `node_modules`, and the stubs the generator writes for it. As in the real package, its files
 * are ES modules except those of `dist/cjs`.
 *
 * @param options - What the test chooses in the package.
 *
 * @returns The path to the scratch package's `package.json`.
 */
const createPackage = (options: PackageOptions = {}): string => {
  const { rootTypes = 'dist/esm/index.d.ts', ambientLayout = 'shared', dependency = {} } = options
  const dependencyDeclaration = dependency.declaration ?? 'export type Encoding = string\n'
  const dependencyManifest = dependency.manifest ?? {
    name: 'dependency',
    types: 'declarations.d.ts',
  }
  const packageRootPath = mkdtempSync(path.join(tmpdir(), 'entry-types-'))
  temporaryDirectories.push(packageRootPath)
  for (const build of ['esm', 'cjs'] as const) {
    const buildDeclarations = getBuildDeclarations(ambientLayout, build)
    for (const [filePath, content] of Object.entries(buildDeclarations)) {
      writePackageFile(packageRootPath, `dist/${build}/${filePath}`, content)
      writePackageFile(packageRootPath, `dist/${build}/${filePath.replace(/\.d\.ts$/, '.js')}`, '')
    }
  }
  writePackageFile(packageRootPath, 'dist/cjs/package.json', '{ "type": "commonjs" }')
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
    type: 'module',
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

describe('type checks of the entry points together (verify-entry-types)', () => {
  // Each check compiles a program with the declarations of Node.js.
  jest.setTimeout(60_000)

  beforeAll(() => {
    // The generator and the checks narrate what they do; keep the test output readable.
    jest.spyOn(console, 'log').mockReturnValue()
  })

  afterAll(() => {
    jest.restoreAllMocks()
    for (const directory of temporaryDirectories) {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  describe('under legacy resolution (verifyLegacyTypes)', () => {
    it.each<[string, string, AmbientLayout]>([
      ['the ESM build', 'dist/esm/index.d.ts', 'shared'],
      ['the CommonJS build', 'dist/cjs/index.d.ts', 'shared'],
      ['the ESM build', 'dist/esm/index.d.ts', 'per-build'],
      ['the CommonJS build', 'dist/cjs/index.d.ts', 'per-build'],
    ])(
      'accepts the generated stubs when the root "types" field names %s (%s, %s ambient declaration)',
      (_description, rootTypes, ambientLayout) => {
        expect(() => {
          verifyLegacyTypes(createPackage({ rootTypes, ambientLayout }))
        }).not.toThrow()
      }
    )

    it('rejects a stub in the other build than the root "types" field when each build has its copy of the ambient declaration', () => {
      const packageJsonPath = createPackage({ ambientLayout: 'per-build' })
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

    it('accepts a stub in the other build when the builds share one copy of the ambient declaration', () => {
      const packageJsonPath = createPackage()
      writeStubTypes(packageJsonPath, 'bundler/webpack', '../../dist/cjs/bundler/webpack.d.ts')

      expect(() => {
        verifyLegacyTypes(packageJsonPath)
      }).not.toThrow()
    })

    it('accepts a stub in the other build for an entry point that does not load the ambient declaration', () => {
      const packageJsonPath = createPackage({ ambientLayout: 'per-build' })
      writeStubTypes(packageJsonPath, 'editor', '../dist/cjs/editor/index.d.ts')

      expect(() => {
        verifyLegacyTypes(packageJsonPath)
      }).not.toThrow()
    })

    it('rejects builds whose entry points do not declare "*.properties" modules', () => {
      const packageJsonPath = createPackage({ ambientLayout: 'missing' })

      expect(() => {
        verifyLegacyTypes(packageJsonPath)
      }).toThrow(
        "   __verify-legacy-types__.ts(4,28): TS2307: Cannot find module './file.properties' or " +
          'its corresponding type declarations.'
      )
    })

    it('rejects an entry point that has no stub', () => {
      const packageJsonPath = createPackage()
      rmSync(path.join(path.dirname(packageJsonPath), 'bundler'), { recursive: true })

      expect(() => {
        verifyLegacyTypes(packageJsonPath)
      }).toThrow(
        "   __verify-legacy-types__.ts(3,25): TS2307: Cannot find module './bundler/webpack' or " +
          'its corresponding type declarations.'
      )
    })

    it('rejects a stub that gives the JavaScript of an entry point without its declarations', () => {
      const packageJsonPath = createPackage()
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
      const packageJsonPath = createPackage({
        dependency: {
          declaration: 'export type Encoding = string\nexport declare const broken: MissingType\n',
        },
      })

      expect(() => {
        verifyLegacyTypes(packageJsonPath)
      }).not.toThrow()
    })

    it('rejects declarations that import a dependency whose own declarations only "exports" names', () => {
      // Found by a resolver that reads `exports`, not by the legacy one this check stands for.
      const packageJsonPath = createPackage({
        dependency: {
          manifest: { name: 'dependency', exports: { '.': { types: './declarations.d.ts' } } },
        },
      })

      expect(() => {
        verifyLegacyTypes(packageJsonPath)
      }).toThrow(
        "   dist/esm/editor/index.d.ts(1,31): TS2307: Cannot find module 'dependency' or its " +
          'corresponding type declarations.'
      )
    })

    it('rejects an error that has no file: a type package that cannot be found', () => {
      const packageJsonPath = createPackage()

      expect(() => {
        verifyLegacyTypes(packageJsonPath, ['node', 'not-installed'])
      }).toThrow("   TS2688: Cannot find type definition file for 'not-installed'.")
    })

    it('rejects declarations that need a type package the program does not load', () => {
      const packageJsonPath = createPackage()

      expect(() => {
        verifyLegacyTypes(packageJsonPath, [])
      }).toThrow("   dist/esm/index.d.ts(2,56): TS2591: Cannot find name 'Buffer'.")
    })
  })

  describe('from an ES module and a CommonJS module (verifyMixedFormatTypes)', () => {
    it('accepts builds that share one copy of the ambient declaration', () => {
      expect(() => {
        verifyMixedFormatTypes(createPackage(), [])
      }).not.toThrow()
    })

    it('rejects builds that each have their copy of the ambient declaration', () => {
      const packageJsonPath = createPackage({ ambientLayout: 'per-build' })

      expect(() => {
        verifyMixedFormatTypes(packageJsonPath, [])
      }).toThrow(
        `🚨 The entry points of ${packageJsonPath} do not type-check together in a "node16" ` +
          'program that imports them from an ES module and from a CommonJS module:\n' +
          "   dist/cjs/ambient.d.ts(3,12): TS2300: Duplicate identifier 'properties'.\n" +
          "   dist/esm/ambient.d.ts(3,12): TS2300: Duplicate identifier 'properties'."
      )
    })

    it.each(['mts', 'cts'])(
      'rejects builds whose entry points do not declare "*.properties" modules (.%s file)',
      (extension) => {
        const packageJsonPath = createPackage({ ambientLayout: 'missing' })

        expect(() => {
          verifyMixedFormatTypes(packageJsonPath, [])
        }).toThrow(
          `   __verify-mixed-format-types__.${extension}(4,28): TS2307: Cannot find module ` +
            "'./file.properties' or its corresponding type declarations."
        )
      }
    )

    it('accepts entry points that do not load the file that none is meant to load', () => {
      const packageJsonPath = createPackage()

      expect(() => {
        verifyMixedFormatTypes(packageJsonPath, ['dist/cjs/ambient.d.ts'])
      }).not.toThrow()
    })

    it('rejects entry points that load a file that no entry point is meant to load', () => {
      const packageJsonPath = createPackage({ ambientLayout: 'referred' })

      expect(() => {
        verifyMixedFormatTypes(packageJsonPath, [])
      }).not.toThrow()
      expect(() => {
        verifyMixedFormatTypes(packageJsonPath, ['dist/esm/ambient.d.ts', 'dist/cjs/ambient.d.ts'])
      }).toThrow(
        `🚨 The entry points of ${packageJsonPath} load dist/esm/ambient.d.ts, ` +
          'dist/cjs/ambient.d.ts, which no entry point is meant to load'
      )
      expect(() => {
        verifyMixedFormatTypes(packageJsonPath, ['dist/cjs/ambient.d.ts'])
      }).toThrow(
        `🚨 The entry points of ${packageJsonPath} load dist/cjs/ambient.d.ts, which no entry ` +
          'point is meant to load'
      )
    })

    it('rejects a file that no entry point is meant to load and that does not exist', () => {
      const packageJsonPath = createPackage()

      expect(() => {
        verifyMixedFormatTypes(packageJsonPath, ['dist/cjs/ambient.d.ts', 'dist/cjs/renamed.d.ts'])
      }).toThrow(
        `🚨 dist/cjs/renamed.d.ts, which no entry point of ${packageJsonPath} is meant to load, ` +
          'does not exist'
      )
    })

    it('finds the entry points through the "exports" map, not through the stubs', () => {
      const packageJsonPath = createPackage()
      for (const stubDirectory of ['bundler', 'editor']) {
        rmSync(path.join(path.dirname(packageJsonPath), stubDirectory), { recursive: true })
      }

      expect(() => {
        verifyMixedFormatTypes(packageJsonPath, [])
      }).not.toThrow()
    })

    it('rejects CommonJS declarations that import a dependency that is an ES module only', () => {
      // What `node16` resolution reports and `bundler` resolution, which also gives a CommonJS
      // module the `require` condition, does not.
      const packageJsonPath = createPackage({
        dependency: {
          manifest: {
            name: 'dependency',
            type: 'module',
            exports: { '.': { types: './declarations.d.ts' } },
          },
        },
      })

      expect(() => {
        verifyMixedFormatTypes(packageJsonPath, [])
      }).toThrow(
        '   dist/cjs/editor/index.d.ts(1,31): TS1541: Type-only import of an ECMAScript module ' +
          "from a CommonJS module must have a 'resolution-mode' attribute."
      )
    })

    it.each([
      ['the ES module', 'import', 'esm', 'mts'],
      ['the CommonJS module', 'require', 'cjs', 'cts'],
    ])(
      'rejects an entry point without declarations for %s (the "%s" condition)',
      (_description, _condition, build, extension) => {
        const packageJsonPath = createPackage()
        rmSync(path.join(path.dirname(packageJsonPath), `dist/${build}/editor/index.d.ts`))

        expect(() => {
          verifyMixedFormatTypes(packageJsonPath, [])
        }).toThrow(
          `   __verify-mixed-format-types__.${extension}(2,25): TS7016: Could not find a ` +
            "declaration file for module 'scratch/editor'."
        )
      }
    )

    it('rejects declarations that need a type package the program does not load', () => {
      const packageJsonPath = createPackage()

      expect(() => {
        verifyMixedFormatTypes(packageJsonPath, [], [])
      }).toThrow(
        "   dist/cjs/index.d.ts(2,56): TS2591: Cannot find name 'Buffer'. Do you need to install " +
          'type definitions for node?'
      )
    })

    it.each([
      ['no "name" field', {}],
      ['an empty "name" field', { name: '' }],
      ['a "name" field that is not a string', { name: 1 }],
    ])('rejects a package.json with %s', (_description, nameField) => {
      const packageRootPath = mkdtempSync(path.join(tmpdir(), 'entry-types-'))
      temporaryDirectories.push(packageRootPath)
      const packageJsonPath = path.join(packageRootPath, 'package.json')
      writeFileSync(packageJsonPath, JSON.stringify({ ...nameField, exports: {} }))

      expect(() => {
        verifyMixedFormatTypes(packageJsonPath, [])
      }).toThrow(`🚨 ${packageJsonPath} has no "name" to import its entry points by`)
    })
  })

  describe('of declaration files loaded by their path (verifyPropertiesDeclaration)', () => {
    it.each<[string, AmbientLayout]>([
      ['dist/esm/ambient.d.ts', 'shared'],
      ['dist/cjs/ambient.d.ts', 'shared'],
      ['dist/esm/index.d.ts', 'shared'],
      ['dist/cjs/index.d.ts', 'shared'],
      ['dist/esm/bundler/webpack.d.ts', 'shared'],
      ['dist/cjs/bundler/webpack.d.ts', 'shared'],
      ['dist/esm/ambient.d.ts', 'per-build'],
      ['dist/cjs/ambient.d.ts', 'per-build'],
      ['dist/cjs/index.d.ts', 'per-build'],
    ])(
      'accepts %s, which brings the declaration of "*.properties" modules (%s ambient declaration)',
      (declarationPath, ambientLayout) => {
        const packageJsonPath = createPackage({ ambientLayout })

        expect(() => {
          verifyPropertiesDeclaration(packageJsonPath, [declarationPath])
        }).not.toThrow()
      }
    )

    it.each(['esm', 'cjs'])(
      'rejects the declarations of an entry point that do not load the ambient declaration (%s build)',
      (build) => {
        const packageJsonPath = createPackage()

        expect(() => {
          verifyPropertiesDeclaration(packageJsonPath, [`dist/${build}/editor/index.d.ts`])
        }).toThrow(
          "   __verify-properties-declaration__.ts(1,28): TS2307: Cannot find module './file.properties' " +
            'or its corresponding type declarations.'
        )
      }
    )

    it('rejects declarations that need a type package the program does not load', () => {
      const packageJsonPath = createPackage()

      expect(() => {
        verifyPropertiesDeclaration(packageJsonPath, ['dist/cjs/index.d.ts'], [])
      }).toThrow("   dist/cjs/index.d.ts(2,56): TS2591: Cannot find name 'Buffer'.")
    })

    it('accepts the file of each build together when the ambient declaration exists once', () => {
      const packageJsonPath = createPackage()

      expect(() => {
        verifyPropertiesDeclaration(packageJsonPath, [
          'dist/esm/ambient.d.ts',
          'dist/cjs/ambient.d.ts',
        ])
      }).not.toThrow()
    })

    it('rejects the file of each build together when each is a copy of the ambient declaration', () => {
      const packageJsonPath = createPackage({ ambientLayout: 'per-build' })

      expect(() => {
        verifyPropertiesDeclaration(packageJsonPath, [
          'dist/esm/ambient.d.ts',
          'dist/cjs/ambient.d.ts',
        ])
      }).toThrow(
        `🚨 A program that loads dist/esm/ambient.d.ts, dist/cjs/ambient.d.ts of ${packageJsonPath} ` +
          'and imports a ".properties" file does not type-check:\n' +
          "   dist/cjs/ambient.d.ts(3,12): TS2300: Duplicate identifier 'properties'.\n" +
          "   dist/esm/ambient.d.ts(3,12): TS2300: Duplicate identifier 'properties'."
      )
    })

    it('rejects a file that does not declare "*.properties" modules', () => {
      const packageJsonPath = createPackage({ ambientLayout: 'missing' })

      expect(() => {
        verifyPropertiesDeclaration(packageJsonPath, ['dist/esm/ambient.d.ts'])
      }).toThrow(
        `🚨 A program that loads dist/esm/ambient.d.ts of ${packageJsonPath} and imports a ` +
          '".properties" file does not type-check:\n' +
          "   __verify-properties-declaration__.ts(1,28): TS2307: Cannot find module './file.properties' " +
          'or its corresponding type declarations.'
      )
    })

    it('rejects a file that gives the "properties" of a ".properties" module another type', () => {
      const packageJsonPath = createPackage({ ambientLayout: 'missing' })
      writePackageFile(
        path.dirname(packageJsonPath),
        'dist/esm/ambient.d.ts',
        AMBIENT_DECLARATION.replace('Record<string, string>', 'Record<string, number>')
      )

      expect(() => {
        verifyPropertiesDeclaration(packageJsonPath, ['dist/esm/ambient.d.ts'])
      }).toThrow(
        "   __verify-properties-declaration__.ts(2,14): TS2322: Type 'number' is not assignable to " +
          "type 'string'."
      )
    })

    it('rejects a file that refers to a declaration that does not exist', () => {
      const packageJsonPath = createPackage()
      rmSync(path.join(path.dirname(packageJsonPath), 'dist/esm/ambient.d.ts'))

      expect(() => {
        verifyPropertiesDeclaration(packageJsonPath, ['dist/cjs/ambient.d.ts'])
      }).toThrow(
        / {3}dist\/cjs\/ambient\.d\.ts\(1,22\): TS6053: File '.*ambient\.d\.ts' not found\./
      )
    })

    it('rejects a file that does not exist', () => {
      const packageJsonPath = createPackage()

      expect(() => {
        verifyPropertiesDeclaration(packageJsonPath, ['dist/esm/nothing.d.ts'])
      }).toThrow(/ {3}TS6053: File '.*nothing\.d\.ts' not found\./)
    })
  })

  it.each([
    ['verifyLegacyTypes', verifyLegacyTypes],
    [
      'verifyMixedFormatTypes',
      (packageJsonPath: string): void => {
        verifyMixedFormatTypes(packageJsonPath, [])
      },
    ],
  ])('%s rejects a package.json without an "exports" map', (_name, verify) => {
    const packageRootPath = mkdtempSync(path.join(tmpdir(), 'entry-types-'))
    temporaryDirectories.push(packageRootPath)
    const packageJsonPath = path.join(packageRootPath, 'package.json')
    writeFileSync(packageJsonPath, JSON.stringify({ name: 'scratch' }))

    expect(() => {
      verify(packageJsonPath)
    }).toThrow(`🚨 ${packageJsonPath} has no "exports" map`)
  })
})
