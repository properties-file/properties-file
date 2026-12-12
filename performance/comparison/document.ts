/**
 * Writes the measured parts of `docs/COMPARISON.md`.
 *
 * The document keeps its hand-written parts (the feature table, the advice). Each measured part
 * sits between two HTML comments that name it, and is replaced as a whole.
 */
import { readFileSync, writeFileSync } from 'node:fs'

import { CliError } from '../utilities'

/**
 * The opening comment of a generated section.
 *
 * @param name - Which section the comment opens (e.g. `overview`).
 *
 * @returns The comment.
 */
const sectionStart = (name: string): string =>
  `<!-- comparison:${name}:start (written by \`npm run comparison\`: do not edit by hand) -->`

/**
 * The closing comment of a generated section.
 *
 * @param name - Which section the comment closes (e.g. `overview`).
 *
 * @returns The comment.
 */
const sectionEnd = (name: string): string => `<!-- comparison:${name}:end -->`

/**
 * Replace the generated sections of a document.
 *
 * @param documentPath - The path of the Markdown document.
 * @param sections - The new content of each section, by section name.
 *
 * @throws CliError if the document does not have the two comments of a section.
 */
export const writeSections = (documentPath: string, sections: Record<string, string>): void => {
  let content = readFileSync(documentPath, 'utf8')
  for (const [name, sectionContent] of Object.entries(sections)) {
    const start = content.indexOf(sectionStart(name))
    const end = content.indexOf(sectionEnd(name))
    if (start === -1 || end === -1 || end < start) {
      throw new CliError(
        `${documentPath} must contain the lines "${sectionStart(name)}" and "${sectionEnd(name)}".`
      )
    }
    content = `${content.slice(0, start)}${sectionStart(name)}\n\n${sectionContent.trim()}\n\n${content.slice(end)}`
  }
  writeFileSync(documentPath, content, 'utf8')
}

/**
 * Build a Markdown table.
 *
 * @param headers - The header of each column.
 * @param alignments - The alignment of each column.
 * @param rows - The cells of each row.
 *
 * @returns The lines of the table, joined: a header, the alignments, then one line per row.
 */
export const markdownTable = (
  headers: string[],
  alignments: ('left' | 'right')[],
  rows: string[][]
): string =>
  [
    `| ${headers.join(' | ')} |`,
    `| ${alignments.map((alignment) => (alignment === 'right' ? '---:' : ':---')).join(' | ')} |`,
    ...rows.map((row) => `| ${row.join(' | ')} |`),
  ].join('\n')

/**
 * Format a byte count the way the README and `npm run size` do (e.g. "989 B", "5.1 kB").
 *
 * @param bytes - The byte count.
 *
 * @returns The formatted size.
 */
export const formatBytes = (bytes: number): string =>
  bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} kB`

/**
 * Format a date as a month and a year (e.g. "Dec 2026").
 *
 * @param date - The day to format.
 *
 * @returns The formatted month.
 */
export const formatMonth = (date: Date): string =>
  date.toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' })

/**
 * Format a date in full (e.g. "December 12, 2026").
 *
 * @param date - The day to format.
 *
 * @returns The formatted date.
 */
export const formatDay = (date: Date): string =>
  date.toLocaleDateString('en-US', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  })
