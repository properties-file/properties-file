import { readFileSync } from 'node:fs'

import { getProperties } from '..'

import { serializeProperties } from './serialize'

import type { Plugin } from 'esbuild'

/**
 * esbuild plugin for `.properties` files.
 *
 * @returns An esbuild plugin that transforms `.properties` imports into JavaScript modules.
 */
const esbuildPlugin = (): Plugin => ({
  name: 'properties-file',
  setup: (build): void => {
    // eslint-disable-next-line regexp/require-unicode-regexp -- esbuild does not run this pattern as JavaScript: it reads it as a Go regular expression, which has no `u` flag
    build.onLoad({ filter: /\.properties$/ }, ({ path: filePath }) => ({
      contents: `export const properties = ${serializeProperties(getProperties(readFileSync(filePath, 'utf8')))};`,
      loader: 'js',
    }))
  },
})

export default esbuildPlugin
