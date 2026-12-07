/**
 * Unit tests for the legacy subpath resolution stub generator
 * (`src/build-scripts/generate-subpath-stubs.ts`).
 *
 * The generator deletes and writes directories at the package root, so every test runs it on a
 * scratch package in its own temporary directory: a `package.json` with `exports`, `files` and
 * the root `types` field, plus the `dist/` files the `exports` targets point to.
 * `src/build-scripts/**` is excluded from coverage, so these tests are the only thing exercising
 * the generator's error branches.
 */
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { generateSubpathStubs } from '../src/build-scripts/generate-subpath-stubs'

/** The `dist/` files a standard `exports` entry for a subpath points to. */
type EntryFiles = {
  /** The ESM declarations. */
  importTypes: string
  /** The ESM JavaScript. */
  importDefault: string
  /** The CommonJS declarations. */
  requireTypes: string
  /** The CommonJS JavaScript. */
  requireDefault: string
}

/**
 * Build the standard `{ import, require } × { types, default }` `exports` entry for a subpath
 * whose build output lives under `dist/{esm,cjs}/<outputPath>`.
 *
 * @param outputPath - The output path without extension (e.g. `editor/index`).
 *
 * @returns The entry's four `dist/` targets.
 */
const getEntryFiles = (outputPath: string): EntryFiles => ({
  importTypes: `./dist/esm/${outputPath}.d.ts`,
  importDefault: `./dist/esm/${outputPath}.js`,
  requireTypes: `./dist/cjs/${outputPath}.d.ts`,
  requireDefault: `./dist/cjs/${outputPath}.js`,
})

/**
 * Turn the targets of an entry into its `exports` value.
 *
 * @param entryFiles - The entry's four `dist/` targets.
 *
 * @returns The `exports` value for the entry.
 */
const toExportsEntry = (entryFiles: EntryFiles): Record<string, unknown> => ({
  import: { types: entryFiles.importTypes, default: entryFiles.importDefault },
  require: { types: entryFiles.requireTypes, default: entryFiles.requireDefault },
})

/**
 * The root `types` field of a scratch package, unless a test gives another one: the declarations
 * of the ESM build, as in the real `package.json`.
 */
const ROOT_TYPES = 'dist/esm/index.d.ts'

/**
 * The stub the generator writes for the top-level `./editor` subpath of the scratch package:
 * its `types` in the build that {@link ROOT_TYPES} names.
 */
const EDITOR_STUB = {
  main: '../dist/cjs/editor/index.js',
  module: '../dist/esm/editor/index.js',
  types: '../dist/esm/editor/index.d.ts',
}

/** The stub the generator writes for the nested `./bundler/webpack` subpath. */
const WEBPACK_STUB = {
  main: '../../dist/cjs/bundler/webpack.js',
  module: '../../dist/esm/bundler/webpack.js',
  types: '../../dist/esm/bundler/webpack.d.ts',
}

/** The root fields of a scratch `package.json` that a test can choose. */
type RootFields = {
  /** The root `types` field; without it, the package has none. */
  types?: unknown
}

/** Every scratch package created by the tests, removed in `afterAll`. */
const temporaryDirectories: string[] = []

/**
 * (Re)write the `package.json` of a scratch package.
 *
 * @param packageJsonPath - The path to the `package.json`.
 * @param exportsMap - The subpath → conditions map to write as `exports`. The standard root
 * entry (`.`) is added to it unless it has one of its own; a root entry that is `undefined`
 * leaves the package without one.
 * @param files - The directories to write as `files` (what would be published).
 * @param rootFields - The root `types` field, as the object that holds it: {@link ROOT_TYPES}
 * unless a test gives another object, and none at all when that object is empty.
 */
const writePackageJson = (
  packageJsonPath: string,
  exportsMap: Record<string, unknown>,
  files: string[],
  rootFields?: RootFields
): void => {
  const rootEntry = toExportsEntry(getEntryFiles('index'))
  const manifest = {
    name: 'scratch',
    ...(rootFields ?? { types: ROOT_TYPES }),
    exports: { '.': rootEntry, ...exportsMap },
    files,
  }
  writeFileSync(packageJsonPath, JSON.stringify(manifest, undefined, 2))
}

/**
 * Create a scratch package and write its `package.json`.
 *
 * @param exportsMap - The subpath → conditions map to write as `exports`.
 * @param files - The directories to write as `files` (what would be published).
 * @param outputFiles - The (empty) `dist/` files to create, package-root-relative (e.g.
 * `./dist/x.js`).
 *
 * @returns The path to the scratch package's `package.json`.
 */
const createPackage = (
  exportsMap: Record<string, unknown>,
  files: string[],
  outputFiles: string[]
): string => {
  const packageRootPath = mkdtempSync(path.join(tmpdir(), 'subpath-stubs-'))
  temporaryDirectories.push(packageRootPath)
  for (const outputFile of outputFiles) {
    const outputFilePath = path.join(packageRootPath, outputFile)
    mkdirSync(path.dirname(outputFilePath), { recursive: true })
    writeFileSync(outputFilePath, '')
  }
  const packageJsonPath = path.join(packageRootPath, 'package.json')
  writePackageJson(packageJsonPath, exportsMap, files)
  return packageJsonPath
}

/**
 * Create a scratch package exporting one top-level subpath (`./editor`) and one nested one
 * (`./bundler/webpack`), with every `dist/` file their targets point to.
 *
 * @returns The path to the scratch package's `package.json`.
 */
const createStandardPackage = (): string => {
  const editorFiles = getEntryFiles('editor/index')
  const webpackFiles = getEntryFiles('bundler/webpack')
  return createPackage(
    {
      '.': toExportsEntry(getEntryFiles('index')),
      './editor': toExportsEntry(editorFiles),
      './bundler/webpack': toExportsEntry(webpackFiles),
    },
    ['dist', 'editor', 'bundler'],
    [...Object.values(editorFiles), ...Object.values(webpackFiles)]
  )
}

/**
 * Create a scratch package exporting only `./editor`, with an arbitrary `exports` entry for
 * it. The standard `dist/` files exist, so only the entry's shape can make the generator fail.
 *
 * @param editorEntry - The `exports` value for `./editor`.
 *
 * @returns The path to the scratch package's `package.json`.
 */
const createEditorPackage = (editorEntry: unknown): string =>
  createPackage(
    { './editor': editorEntry },
    ['dist', 'editor'],
    Object.values(getEntryFiles('editor/index'))
  )

/**
 * Read a generated stub.
 *
 * @param packageJsonPath - The scratch package's `package.json`.
 * @param stubDirectory - The stub directory, relative to the package root.
 *
 * @returns The parsed stub `package.json`.
 */
const readStub = (packageJsonPath: string, stubDirectory: string): unknown => {
  const stubFilePath = path.join(path.dirname(packageJsonPath), stubDirectory, 'package.json')
  return JSON.parse(readFileSync(stubFilePath, 'utf8'))
}

/**
 * Generate the standard stubs, plant a foreign entry under `editor/`, and check that
 * regeneration refuses with every existing file still in place — including the `bundler/`
 * tree, which is deletable on its own but must survive the refusal.
 *
 * @param plant - Creates the foreign entry, given the `editor/` stub directory.
 * @param plantedPath - The planted entry's path, relative to `editor/`.
 */
const expectRefusal = (plant: (editorPath: string) => void, plantedPath: string): void => {
  const packageJsonPath = createStandardPackage()
  const packageRootPath = path.dirname(packageJsonPath)
  generateSubpathStubs(packageJsonPath)
  const editorPath = path.join(packageRootPath, 'editor')
  plant(editorPath)

  expect(() => {
    generateSubpathStubs(packageJsonPath)
  }).toThrow(`🚨 ${editorPath} contains files other than generated stubs, refusing to replace it`)
  expect(existsSync(path.join(editorPath, plantedPath))).toBe(true)
  expect(readStub(packageJsonPath, 'editor')).toStrictEqual(EDITOR_STUB)
  expect(readStub(packageJsonPath, 'bundler/webpack')).toStrictEqual(WEBPACK_STUB)
}

describe('legacy subpath resolution stubs (generate-subpath-stubs)', () => {
  beforeAll(() => {
    // The generator narrates every removal and write; keep the test output readable.
    jest.spyOn(console, 'log').mockReturnValue()
  })

  afterAll(() => {
    jest.restoreAllMocks()
    for (const directory of temporaryDirectories) {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('writes a stub per subpath with paths relative to its own directory, skipping the root entry', () => {
    const packageJsonPath = createStandardPackage()
    const packageRootPath = path.dirname(packageJsonPath)
    generateSubpathStubs(packageJsonPath)

    expect(readStub(packageJsonPath, 'editor')).toStrictEqual(EDITOR_STUB)
    expect(readStub(packageJsonPath, 'bundler/webpack')).toStrictEqual(WEBPACK_STUB)
    // Only the subpath stubs: no stub for "." (served by the root package.json) and nothing
    // at the intermediate `bundler/` level.
    expect(existsSync(path.join(packageRootPath, 'bundler', 'package.json'))).toBe(false)
  })

  describe('takes the "types" of every stub from the build the root "types" field names', () => {
    it.each([
      ['the ESM build', 'dist/esm/index.d.ts', 'esm'],
      ['the ESM build, written with a leading "./"', './dist/esm/index.d.ts', 'esm'],
      ['the CommonJS build', 'dist/cjs/index.d.ts', 'cjs'],
    ])('%s', (_description, rootTypes, build) => {
      const packageJsonPath = createStandardPackage()
      writePackageJson(
        packageJsonPath,
        {
          './editor': toExportsEntry(getEntryFiles('editor/index')),
          './bundler/webpack': toExportsEntry(getEntryFiles('bundler/webpack')),
        },
        ['dist', 'editor', 'bundler'],
        { types: rootTypes }
      )
      generateSubpathStubs(packageJsonPath)

      // Only `types` follows the root field: `main` stays the CommonJS build and `module` the
      // ESM one.
      expect(readStub(packageJsonPath, 'editor')).toStrictEqual({
        ...EDITOR_STUB,
        types: `../dist/${build}/editor/index.d.ts`,
      })
      expect(readStub(packageJsonPath, 'bundler/webpack')).toStrictEqual({
        ...WEBPACK_STUB,
        types: `../../dist/${build}/bundler/webpack.d.ts`,
      })
    })
  })

  describe('rejects a root "types" field that names the declarations of neither build, deleting nothing', () => {
    it.each([
      ['missing', {}, 'undefined'],
      ['not a string', { types: 1 }, '1'],
      ['another file', { types: 'dist/index.d.ts' }, '"dist/index.d.ts"'],
      ['the JavaScript of a build', { types: 'dist/esm/index.js' }, '"dist/esm/index.js"'],
    ])('%s', (_description, rootFields, shownRootTypes) => {
      const packageJsonPath = createStandardPackage()
      generateSubpathStubs(packageJsonPath)
      writePackageJson(
        packageJsonPath,
        {
          './editor': toExportsEntry(getEntryFiles('editor/index')),
          './bundler/webpack': toExportsEntry(getEntryFiles('bundler/webpack')),
        },
        ['dist', 'editor', 'bundler'],
        rootFields
      )

      expect(() => {
        generateSubpathStubs(packageJsonPath)
      }).toThrow(
        `🚨 ${packageJsonPath} "types" (${shownRootTypes}) must name the declarations of ` +
          'exports["."].import ("./dist/esm/index.d.ts") or of exports["."].require ' +
          '("./dist/cjs/index.d.ts"): the legacy resolution stubs take their "types" from the ' +
          'same build'
      )
      // The previous stubs are still in place: the check runs before anything is deleted.
      expect(readStub(packageJsonPath, 'editor')).toStrictEqual(EDITOR_STUB)
      expect(readStub(packageJsonPath, 'bundler/webpack')).toStrictEqual(WEBPACK_STUB)
    })
  })

  describe('rejects a root exports entry the build of the "types" cannot be read from, writing nothing', () => {
    const editorEntry = toExportsEntry(getEntryFiles('editor/index'))

    it.each([
      ['missing', undefined],
      ['a string', './dist/cjs/index.js'],
    ])('a root entry that is %s', (_description, rootEntry) => {
      const packageJsonPath = createPackage(
        { '.': rootEntry, './editor': editorEntry },
        ['dist', 'editor'],
        Object.values(getEntryFiles('editor/index'))
      )
      expect(() => {
        generateSubpathStubs(packageJsonPath)
      }).toThrow(
        '🚨 exports["."] must be { "import": { … }, "require": { … } } for the legacy resolution stubs'
      )
      const editorPath = path.join(path.dirname(packageJsonPath), 'editor')
      expect(existsSync(editorPath)).toBe(false)
    })

    it('a root entry without a require condition', () => {
      const rootFiles = getEntryFiles('index')
      const packageJsonPath = createPackage(
        {
          '.': { import: { types: rootFiles.importTypes, default: rootFiles.importDefault } },
          './editor': editorEntry,
        },
        ['dist', 'editor'],
        Object.values(getEntryFiles('editor/index'))
      )
      expect(() => {
        generateSubpathStubs(packageJsonPath)
      }).toThrow('🚨 exports["."].require must be { "types": string, "default": string }')
      const editorPath = path.join(path.dirname(packageJsonPath), 'editor')
      expect(existsSync(editorPath)).toBe(false)
    })
  })

  it('replaces previous stubs on regeneration and clears a stale nested stub', () => {
    const packageJsonPath = createStandardPackage()
    const packageRootPath = path.dirname(packageJsonPath)
    const rollupFiles = getEntryFiles('bundler/rollup')
    for (const outputFile of Object.values(rollupFiles)) {
      writeFileSync(path.join(packageRootPath, outputFile), '')
    }
    const editorFiles = getEntryFiles('editor/index')
    writePackageJson(
      packageJsonPath,
      {
        './editor': toExportsEntry(editorFiles),
        './bundler/webpack': toExportsEntry(getEntryFiles('bundler/webpack')),
        './bundler/rollup': toExportsEntry(rollupFiles),
      },
      ['dist', 'editor', 'bundler']
    )
    generateSubpathStubs(packageJsonPath)
    expect(existsSync(path.join(packageRootPath, 'bundler', 'rollup', 'package.json'))).toBe(true)

    // Drop `./bundler/rollup` and move the editor's CommonJS build: the rollup stub must go
    // (its top-level directory `bundler/` is still exported, so it is cleared and rewritten)
    // and the editor stub must carry the new target.
    const movedEditorFiles = { ...editorFiles, requireDefault: './dist/cjs/editor/main.js' }
    writeFileSync(path.join(packageRootPath, movedEditorFiles.requireDefault), '')
    writePackageJson(
      packageJsonPath,
      {
        './editor': toExportsEntry(movedEditorFiles),
        './bundler/webpack': toExportsEntry(getEntryFiles('bundler/webpack')),
      },
      ['dist', 'editor', 'bundler']
    )
    generateSubpathStubs(packageJsonPath)

    expect(existsSync(path.join(packageRootPath, 'bundler', 'rollup'))).toBe(false)
    expect(readStub(packageJsonPath, 'bundler/webpack')).toStrictEqual(WEBPACK_STUB)
    expect(readStub(packageJsonPath, 'editor')).toStrictEqual({
      ...EDITOR_STUB,
      main: '../dist/cjs/editor/main.js',
    })
  })

  describe('refuses to replace a stub directory it did not generate, deleting nothing', () => {
    it('a file not named package.json', () => {
      expectRefusal((editorPath) => {
        writeFileSync(path.join(editorPath, 'notes.md'), '')
      }, 'notes.md')
    })

    it('a nested package.json that is a real manifest, not a stub', () => {
      expectRefusal((editorPath) => {
        mkdirSync(path.join(editorPath, 'fixtures'))
        writeFileSync(
          path.join(editorPath, 'fixtures', 'package.json'),
          JSON.stringify({ name: 'fixture', main: 'index.js' })
        )
      }, 'fixtures/package.json')
    })

    it('a package.json with the stub keys plus another one', () => {
      expectRefusal((editorPath) => {
        mkdirSync(path.join(editorPath, 'extra'))
        writeFileSync(
          path.join(editorPath, 'extra', 'package.json'),
          JSON.stringify({ ...EDITOR_STUB, name: 'extra' })
        )
      }, 'extra/package.json')
    })

    it('a package.json with the stub keys but a non-string value', () => {
      expectRefusal((editorPath) => {
        mkdirSync(path.join(editorPath, 'typed'))
        writeFileSync(
          path.join(editorPath, 'typed', 'package.json'),
          JSON.stringify({ ...EDITOR_STUB, types: false })
        )
      }, 'typed/package.json')
    })

    it('a package.json that is valid JSON but not an object', () => {
      expectRefusal((editorPath) => {
        mkdirSync(path.join(editorPath, 'array'))
        writeFileSync(path.join(editorPath, 'array', 'package.json'), '[]')
      }, 'array/package.json')
    })

    it('a package.json that is not valid JSON', () => {
      expectRefusal((editorPath) => {
        mkdirSync(path.join(editorPath, 'broken'))
        writeFileSync(path.join(editorPath, 'broken', 'package.json'), '{ "main": ')
      }, 'broken/package.json')
    })

    it('a package.json with exactly the stub keys, but not pointing into the build output', () => {
      expectRefusal((editorPath) => {
        mkdirSync(path.join(editorPath, 'lookalike'))
        writeFileSync(
          path.join(editorPath, 'lookalike', 'package.json'),
          JSON.stringify({ main: 'index.js', module: 'index.mjs', types: 'index.d.ts' })
        )
      }, 'lookalike/package.json')
    })

    it('a symbolic link named package.json, even to a stub-shaped file', () => {
      expectRefusal((editorPath) => {
        mkdirSync(path.join(editorPath, 'linked'))
        symlinkSync(
          path.join(editorPath, 'package.json'),
          path.join(editorPath, 'linked', 'package.json')
        )
      }, 'linked/package.json')
    })
  })

  it('refuses a stub directory that is a symbolic link, even to a directory of stubs', () => {
    const packageJsonPath = createStandardPackage()
    const packageRootPath = path.dirname(packageJsonPath)
    generateSubpathStubs(packageJsonPath)
    // Move the generated `editor/` stubs elsewhere and leave a link to them in their place.
    const editorPath = path.join(packageRootPath, 'editor')
    const linkedPath = path.join(packageRootPath, 'elsewhere')
    renameSync(editorPath, linkedPath)
    symlinkSync(linkedPath, editorPath)

    expect(() => {
      generateSubpathStubs(packageJsonPath)
    }).toThrow(
      `🚨 ${editorPath} is not a directory (a file or a symbolic link), refusing to replace it`
    )
    expect(lstatSync(editorPath).isSymbolicLink()).toBe(true)
    expect(existsSync(path.join(linkedPath, 'package.json'))).toBe(true)
    expect(readStub(packageJsonPath, 'bundler/webpack')).toStrictEqual(WEBPACK_STUB)
  })

  it('refuses a stub directory path that is a file', () => {
    const packageJsonPath = createStandardPackage()
    const packageRootPath = path.dirname(packageJsonPath)
    generateSubpathStubs(packageJsonPath)
    const editorPath = path.join(packageRootPath, 'editor')
    rmSync(editorPath, { recursive: true })
    writeFileSync(editorPath, 'not a directory')

    expect(() => {
      generateSubpathStubs(packageJsonPath)
    }).toThrow(
      `🚨 ${editorPath} is not a directory (a file or a symbolic link), refusing to replace it`
    )
    expect(lstatSync(editorPath).isFile()).toBe(true)
    expect(readStub(packageJsonPath, 'bundler/webpack')).toStrictEqual(WEBPACK_STUB)
  })

  it('rejects a "files" list that does not match the stub directories', () => {
    const packageJsonPath = createStandardPackage()
    writePackageJson(
      packageJsonPath,
      { './editor': toExportsEntry(getEntryFiles('editor/index')) },
      ['dist', 'editor', 'bundler']
    )
    expect(() => {
      generateSubpathStubs(packageJsonPath)
    }).toThrow(
      `🚨 ${packageJsonPath} "files" must list exactly ["dist","editor"] (the build output plus ` +
        `one legacy resolution stub directory per top-level exports subpath), but lists ` +
        `["bundler","dist","editor"]`
    )
  })

  it('rejects an exports key outside the subpath pattern', () => {
    for (const subpath of ['./Editor', './editor/', './editor/*', './a/../b', './v2']) {
      const packageJsonPath = createPackage(
        { [subpath]: toExportsEntry(getEntryFiles('editor/index')) },
        ['dist'],
        []
      )
      expect(() => {
        generateSubpathStubs(packageJsonPath)
      }).toThrow(`🚨 Unsupported exports key for a legacy resolution stub: "${subpath}"`)
    }
  })

  describe('rejects an exports entry of any other shape than { import, require } × { types, default }', () => {
    const editorFiles = getEntryFiles('editor/index')
    const importCondition = { types: editorFiles.importTypes, default: editorFiles.importDefault }
    const requireCondition = {
      types: editorFiles.requireTypes,
      default: editorFiles.requireDefault,
    }

    it.each([
      ['a string', './dist/cjs/editor/index.js'],
      ['an array', [importCondition]],
    ])('an entry that is %s', (_description, entry) => {
      expect(() => {
        generateSubpathStubs(createEditorPackage(entry))
      }).toThrow(
        '🚨 exports["./editor"] must be { "import": { … }, "require": { … } } for the legacy ' +
          'resolution stubs'
      )
    })

    it.each(['node', 'browser', 'default'])(
      'an extra "%s" condition next to import/require',
      (key) => {
        expect(() => {
          generateSubpathStubs(
            createEditorPackage({
              import: importCondition,
              require: requireCondition,
              [key]: editorFiles.requireDefault,
            })
          )
        }).toThrow(
          `🚨 exports["./editor"] has an unexpected key "${key}": a legacy resolution stub can ` +
            'only be derived from "import" and "require"'
        )
      }
    )

    it('an extra key next to types/default', () => {
      expect(() => {
        generateSubpathStubs(
          createEditorPackage({
            import: importCondition,
            require: { ...requireCondition, node: editorFiles.requireDefault },
          })
        )
      }).toThrow(
        '🚨 exports["./editor"].require has an unexpected key "node": a legacy resolution stub ' +
          'can only be derived from "types" and "default"'
      )
    })

    it.each([
      ['missing', { import: importCondition }],
      ['a string', { import: importCondition, require: editorFiles.requireDefault }],
    ])('a require condition that is %s', (_description, entry) => {
      expect(() => {
        generateSubpathStubs(createEditorPackage(entry))
      }).toThrow('🚨 exports["./editor"].require must be { "types": string, "default": string }')
    })

    it.each([
      ['missing types', { default: editorFiles.importDefault }],
      ['a non-string default', { types: editorFiles.importTypes, default: 1 }],
    ])('an import condition with %s', (_description, condition) => {
      expect(() => {
        generateSubpathStubs(createEditorPackage({ import: condition, require: requireCondition }))
      }).toThrow('🚨 exports["./editor"].import must be { "types": string, "default": string }')
    })

    it.each(['../outside.js', './dist/../outside.js', 'dist/cjs/editor/index.js'])(
      'a target outside ./dist/: %s',
      (target) => {
        expect(() => {
          generateSubpathStubs(
            createEditorPackage({
              import: importCondition,
              require: { types: editorFiles.requireTypes, default: target },
            })
          )
        }).toThrow(`🚨 exports["./editor"].require target "${target}" must point inside "./dist/"`)
      }
    )
  })

  describe('rejects a stub pointing to a missing file, before deleting or writing anything', () => {
    /** Each stub field, the `exports` target it is derived from, and its stub-relative path. */
    const missingTargets: [string, keyof EntryFiles, string][] = [
      ['main', 'requireDefault', '../dist/cjs/editor/index.js'],
      ['module', 'importDefault', '../dist/esm/editor/index.js'],
      ['types', 'importTypes', '../dist/esm/editor/index.d.ts'],
    ]

    it.each(missingTargets)('a missing "%s" target', (field, missingFile, relativePath) => {
      const packageJsonPath = createStandardPackage()
      const packageRootPath = path.dirname(packageJsonPath)
      generateSubpathStubs(packageJsonPath)
      rmSync(path.join(packageRootPath, getEntryFiles('editor/index')[missingFile]))

      expect(() => {
        generateSubpathStubs(packageJsonPath)
      }).toThrow(
        `🚨 Legacy resolution stub editor/package.json: "${field}" (${relativePath}) is not a ` +
          `file: ${path.join(packageRootPath, 'editor', relativePath)}`
      )
      // The previous stubs are still in place: the check runs before anything is deleted.
      expect(readStub(packageJsonPath, 'editor')).toStrictEqual(EDITOR_STUB)
    })

    it('a target that is a directory, not a file', () => {
      const editorFiles = getEntryFiles('editor/index')
      const packageJsonPath = createPackage(
        { './editor': toExportsEntry({ ...editorFiles, requireDefault: './dist/cjs/editor' }) },
        ['dist', 'editor'],
        Object.values(editorFiles)
      )
      const packageRootPath = path.dirname(packageJsonPath)
      expect(() => {
        generateSubpathStubs(packageJsonPath)
      }).toThrow(
        '🚨 Legacy resolution stub editor/package.json: "main" (../dist/cjs/editor) is not a ' +
          `file: ${path.join(packageRootPath, 'dist', 'cjs', 'editor')}`
      )
      expect(existsSync(path.join(packageRootPath, 'editor'))).toBe(false)
    })
  })
})
