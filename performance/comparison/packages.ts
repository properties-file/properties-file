/**
 * The packages under comparison: which version of each is compared, how each one is asked for
 * the key-value pairs of a `.properties` content, and the few facts about it that no script can
 * measure.
 *
 * The other packages are not dependencies of this project. They are installed, at the exact
 * versions listed here, into a git-ignored folder (`.cache/`) the first time the comparison
 * runs, and loaded from there by name.
 */
import { execSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

import { isNormalizedError, noThrow } from '../../utilities/no-throw'
import { CliError } from '../utilities'

/** The root of this project. */
export const rootDirectory = path.resolve(import.meta.dirname, '..', '..')

/** The git-ignored folder the other packages are installed into. */
export const cacheDirectory = path.resolve(import.meta.dirname, '.cache')

const requireFromCache = createRequire(path.resolve(cacheDirectory, 'package.json'))
const requireFromRoot = createRequire(path.resolve(rootDirectory, 'package.json'))

/** A function taken from a package that was loaded without its types. */
type UntypedFunction = (...arguments_: unknown[]) => unknown

/** One way of parsing with a package, timed by the benchmark. */
type BenchmarkVariant = {
  /** The row label in the performance table. */
  label: string
  /**
   * Get ready to parse a content (load the package, write a file when the package only reads
   * files) and return the function to time: one call parses the content into the package's
   * key-value result.
   */
  prepare: (content: string) => () => unknown
}

/** A package under comparison. */
export type ComparedPackage = {
  /** The package name on npm. */
  name: string
  /** The exact version compared, or `null` for this project (its local build is compared). */
  version: string | null
  /** Whether the package comes with TypeScript types (not measured: read from its files). */
  typescript: string
  /** Whether the package runs in a browser (not measured: read from what it imports). */
  browser: string
  /**
   * The ways of parsing to time. The first one is also the one the compliance cases run
   * through.
   */
  variants: [BenchmarkVariant, ...BenchmarkVariant[]]
  /**
   * Turn the result of the first variant into key-value pairs, the way a user of the package
   * would read them.
   */
  toEntries: (result: unknown) => Map<string, unknown>
  /** The code a bundler is given to measure the size of reading a file with the package. */
  readingSizeCode: string
  /** The same for the package's editing API, when it has one that is separate from reading. */
  editingSizeCode?: string
}

/**
 * Get a function of a loaded package by name, bound to the package.
 *
 * @param container - The loaded package (or one of its objects).
 * @param name - Which function of the container to get.
 *
 * @returns A function that calls it on the container.
 *
 * @throws CliError if the container has no function of that name.
 */
const getFunction = (container: unknown, name: string): UntypedFunction => {
  if (container === null || (typeof container !== 'object' && typeof container !== 'function')) {
    throw new CliError(`Expected an object with a "${name}" function.`)
  }
  const member: unknown = Reflect.get(container, name)
  if (typeof member !== 'function') {
    throw new CliError(`Expected "${name}" to be a function.`)
  }
  return (...arguments_: unknown[]): unknown => {
    const result: unknown = Reflect.apply(member, container, arguments_)
    return result
  }
}

/**
 * Load one of the other packages from the cache folder.
 *
 * @param name - The package name.
 *
 * @returns The loaded package.
 */
const loadFromCache = (name: string): unknown => {
  const loaded: unknown = requireFromCache(name)
  return loaded
}

/**
 * Load an entry point of this project's build (`dist/`), which is what its users get.
 *
 * @param entryPoint - The entry point, relative to `dist/cjs/`.
 *
 * @returns The loaded entry point.
 */
const loadFromBuild = (entryPoint: string): unknown => {
  const loaded: unknown = requireFromRoot(path.resolve(rootDirectory, 'dist', 'cjs', entryPoint))
  return loaded
}

/**
 * Read the key-value pairs of a plain object, as `Object.entries` gives them.
 *
 * @param result - The object a package returned.
 *
 * @returns The key-value pairs.
 *
 * @throws CliError if the result is not an object.
 */
const objectEntries = (result: unknown): Map<string, unknown> => {
  if (typeof result !== 'object' || result === null) {
    throw new CliError('Expected the package to return an object.')
  }
  return new Map<string, unknown>(Object.entries(result))
}

/**
 * Tell whether what a package returned can be iterated, as an iterator of key-value pairs is.
 * The pairs themselves are not checked.
 *
 * @param value - What the package returned.
 *
 * @returns `true` when the value is iterable.
 */
const isEntryIterable = (value: unknown): value is Iterable<[string, unknown]> =>
  typeof value === 'object' &&
  value !== null &&
  typeof Reflect.get(value, Symbol.iterator) === 'function'

/** The path to the built ESM entry points of this project, for the size measurements. */
const buildEsmDirectory = path.resolve(rootDirectory, 'dist', 'esm')

/** The packages under comparison, this project first. */
export const COMPARED_PACKAGES: ComparedPackage[] = [
  {
    name: 'properties-file',
    version: null,
    typescript: 'Yes',
    browser: 'Yes (ES5+)',
    variants: [
      {
        label: '`getProperties`',
        prepare: (content) => {
          const getProperties = getFunction(loadFromBuild('index.js'), 'getProperties')
          return () => getProperties(content)
        },
      },
      {
        label: '`Properties` + `toObject`',
        prepare: (content) => {
          const Properties: unknown = Reflect.get(
            new Object(loadFromBuild('parser/index.js')),
            'Properties'
          )
          if (typeof Properties !== 'function') {
            throw new CliError('Expected "Properties" to be a class.')
          }
          return () => {
            const properties: unknown = Reflect.construct(Properties, [content])
            return getFunction(properties, 'toObject')()
          }
        },
      },
    ],
    toEntries: objectEntries,
    readingSizeCode: `import { getProperties } from "${buildEsmDirectory}/index.js"; console.log(getProperties);`,
    editingSizeCode: `import { PropertiesEditor } from "${buildEsmDirectory}/editor/index.js"; console.log(PropertiesEditor);`,
  },
  {
    name: 'properties-reader',
    version: '3.0.1',
    typescript: 'Yes (v3+)',
    browser: 'No',
    variants: [
      {
        label: '`read`',
        prepare: (content) => {
          const propertiesReader = getFunction(
            loadFromCache('properties-reader'),
            'propertiesReader'
          )
          return () => {
            const reader = propertiesReader()
            getFunction(reader, 'read')(content)
            return reader
          }
        },
      },
    ],
    // `entries` is what its documentation gives to get every property, as the strings read
    // (its `get` converts them to numbers and booleans).
    toEntries: (result): Map<string, unknown> => {
      const entries = getFunction(result, 'entries')()
      if (!isEntryIterable(entries)) {
        throw new CliError('Expected "entries" to return an iterator.')
      }
      return new Map<string, unknown>(entries)
    },
    readingSizeCode: `import * as everything from "properties-reader"; console.log(everything);`,
  },
  {
    name: 'java-properties',
    version: '1.0.2',
    typescript: 'Yes',
    browser: 'No',
    variants: [
      {
        // The package only reads files: the content is written once, in the cache folder, and
        // every call reads it.
        label: '`of`, reading a file',
        prepare: (content) => {
          const of = getFunction(loadFromCache('java-properties'), 'of')
          const filePath = path.join(cacheDirectory, 'java-properties-content.properties')
          writeFileSync(filePath, content, 'utf8')
          return () => of(filePath)
        },
      },
    ],
    toEntries: (result): Map<string, unknown> => {
      const keys = getFunction(result, 'getKeys')()
      if (!Array.isArray(keys)) {
        throw new CliError('Expected "getKeys" to return an array.')
      }
      const get = getFunction(result, 'get')
      return new Map<string, unknown>(keys.map((key: unknown) => [String(key), get(key)]))
    },
    readingSizeCode: `import * as everything from "java-properties"; console.log(everything);`,
  },
  {
    name: 'properties',
    version: '1.2.1',
    typescript: 'No',
    // It reads `process.platform` when it loads, and requires `fs` and `path`.
    browser: 'No',
    variants: [
      {
        label: '`parse`',
        prepare: (content) => {
          const parse = getFunction(loadFromCache('properties'), 'parse')
          return () => parse(content)
        },
      },
    ],
    toEntries: objectEntries,
    readingSizeCode: `import * as everything from "properties"; console.log(everything);`,
  },
  {
    name: 'properties-parser',
    version: '0.6.0',
    typescript: 'Via `@types`',
    browser: 'No',
    variants: [
      {
        label: '`parse`',
        prepare: (content) => {
          const parse = getFunction(loadFromCache('properties-parser'), 'parse')
          return () => parse(content)
        },
      },
    ],
    toEntries: objectEntries,
    readingSizeCode: `import * as everything from "properties-parser"; console.log(everything);`,
  },
  {
    name: 'dot-properties',
    version: '1.1.2',
    typescript: 'Yes',
    browser: 'Yes',
    variants: [
      {
        label: '`parse`',
        prepare: (content) => {
          const parse = getFunction(loadFromCache('dot-properties'), 'parse')
          return () => parse(content)
        },
      },
    ],
    toEntries: objectEntries,
    readingSizeCode: `import * as everything from "dot-properties"; console.log(everything);`,
  },
]

/**
 * Read a string field of a `package.json`-like file.
 *
 * @param filePath - Where the JSON file is.
 * @param field - The name of the field.
 *
 * @returns The value of the field, or `undefined` when the file has no such string field.
 */
const readJsonStringField = (filePath: string, field: string): string | undefined => {
  if (!existsSync(filePath)) {
    return undefined
  }
  const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf8'))
  const value: unknown =
    typeof parsed === 'object' && parsed !== null ? Reflect.get(parsed, field) : undefined
  return typeof value === 'string' ? value : undefined
}

/**
 * Read the `package.json` of a compared package as it is installed (this project's own for
 * `properties-file`).
 *
 * @param comparedPackage - The package whose `package.json` is read.
 *
 * @returns The parsed `package.json`.
 *
 * @throws Error if the file cannot be read, or SyntaxError if it is not JSON.
 */
export const readInstalledManifest = (comparedPackage: ComparedPackage): unknown => {
  const manifestPath =
    comparedPackage.version === null
      ? path.resolve(rootDirectory, 'package.json')
      : path.resolve(cacheDirectory, 'node_modules', comparedPackage.name, 'package.json')
  const manifest: unknown = JSON.parse(readFileSync(manifestPath, 'utf8'))
  return manifest
}

/**
 * Install the other packages into the cache folder, at the versions listed in
 * {@link COMPARED_PACKAGES}, unless they are already there. Their install scripts are not run.
 *
 * @throws CliError if npm cannot install them.
 */
export const installComparedPackages = (): void => {
  const others = COMPARED_PACKAGES.filter((comparedPackage) => comparedPackage.version !== null)
  const isInstalled = others.every(
    (comparedPackage) =>
      readJsonStringField(
        path.resolve(cacheDirectory, 'node_modules', comparedPackage.name, 'package.json'),
        'version'
      ) === comparedPackage.version
  )
  if (isInstalled) {
    return
  }

  mkdirSync(cacheDirectory, { recursive: true })
  const dependencies = Object.fromEntries(
    others.map((comparedPackage) => [comparedPackage.name, comparedPackage.version])
  )
  writeFileSync(
    path.resolve(cacheDirectory, 'package.json'),
    `${JSON.stringify({ name: 'properties-file-comparison', private: true, dependencies }, null, 2)}\n`,
    'utf8'
  )

  // npm reads the project configuration next to the nearest `package.json`, which is now the
  // one of the cache folder: give it the project's own, so that the delay before a new version
  // of a package is taken (see "Dependency Updates" in docs/CONTRIBUTING.md) applies here too.
  copyFileSync(path.resolve(rootDirectory, '.npmrc'), path.resolve(cacheDirectory, '.npmrc'))

  console.log(`Installing the packages to compare into ${cacheDirectory}...`)
  const installation = noThrow(() =>
    execSync('npm install --ignore-scripts --no-audit --no-fund --no-package-lock', {
      cwd: cacheDirectory,
      stdio: 'pipe',
    })
  )
  if (isNormalizedError(installation)) {
    throw new CliError(
      `Could not install the packages to compare.\n\nDetails: ${installation.message}`
    )
  }
}
