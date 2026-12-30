/**
 * What reads release notes, and the rules they have to follow.
 *
 * Release notes are read into a model (see ./notes-model.ts): sections, list items, their
 * text and their code blocks. A line that is none of these is refused, with what to write
 * instead; nothing of the notes is copied into the changelog as it is.
 *
 * The rules are those of the repository, not of this tool: they are read from
 * `release.config.json` (see {@link readNotesRules}), which says which sections the notes
 * can have and in which order, what must not appear in them, and gives an example to show
 * when they are not followed.
 *
 * Only the form is checked. What the notes say, and whether it is true, is for whoever writes
 * them (see `docs/release-notes-guidelines.md`).
 */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { isNormalizedError, noThrow } from '../utilities/no-throw'

import { BYTE_ORDER_MARK } from './changelog'
import { findAddresses, findLookalikes, removeInlineCode } from './notes-model'

import type { Item, Notes, Section } from './notes-model'

/** The file the rules are read from, at the root of the repository. */
const CONFIG_FILE_NAME = 'release.config.json'

/** What the `notes` of the file can have. */
const NOTES_KEYS = [
  'sections',
  'breakingSection',
  'featureSection',
  'forbidden',
  'example',
  'majorExample',
  'sectionAliases',
]

/** What a forbidden pattern of the file can have. */
const FORBIDDEN_KEYS = ['pattern', 'reason', 'flags', 'inCode']

/** How much of a line is quoted with its problems, at most. */
const QUOTED_LINE_LENGTH = 120

/**
 * Matches a line Markdown reads as a heading, at the beginning of the line or after up to three
 * spaces, capturing its indentation, its level marker and its title.
 */
const REGEX_HEADING = /^(?<indentation> {0,3})(?<marker>#{1,6})(?:\s+(?<title>\S.*)?)?$/u

/** Matches a line written as a heading without the space Markdown needs after the marker. */
const REGEX_HEADING_WITHOUT_SPACE = /^#{1,6}[A-Z]/iu

/**
 * Matches a line that makes a heading of the line above it, or draws a rule: the marks of a
 * rule can have spaces between them, which makes one of "- ---" too.
 */
const REGEX_UNDERLINE = /^\s*(?:=+\s*|-{2}\s*|(?:-[\t ]*){3,}|(?:\*[\t ]*){3,}|(?:_[\t ]*){3,})$/u

/** Matches the line that opens a code block, capturing its marks and what follows them. */
const REGEX_CODE_OPENING = /^(?<marks>`{3,}|~{3,})(?<language>(?:[^`~][^`]*)?)$/u

/** Matches the name of the language of a code block: one word, or nothing. */
const REGEX_CODE_LANGUAGE = /^[\w#+.-]*$/u

/** Matches the line that closes a code block: marks alone. */
const REGEX_CODE_CLOSING = /^(?:`{3,}|~{3,})$/u

/** Matches a line that would make a table of the lines around it: `| --- | :-: |`. */
const REGEX_TABLE_LINE = /^(?=.*-)(?=.*[|:])[\t |:-]+$/u

/** Matches a title that is a version and nothing else, with or without its date. */
const REGEX_VERSION_ONLY = /^\[?v?\d+\.\d+\.\d[\w.+-]*\]?(?:\s*\([^()]*\))?$/iu

/** Matches a character written as HTML writes it: an entity, by name or by number. */
const REGEX_ENTITY = /&(?:#\d+|#x[\da-f]+|[a-z][\da-z]*);/iu

/** Notes in the expected form, for a repository that has no rules of its own. */
const FREE_FORM_EXAMPLE =
  '### Bug Fixes\n\n- **Short name of the fix.** What was wrong, and what happens now.\n'

/** Matches a character a heading can end with that is not part of its title. */
const REGEX_HEADING_ENDING = /^[\s:.]$/u

/**
 * Take off a text the characters of a kind it ends with, one at a time: a pattern that looks
 * for them from every place of a long run takes the square of its length.
 *
 * @param text - The text to shorten.
 * @param ending - What matches one such character.
 *
 * @returns The text up to its last character of another kind.
 */
const removeEnding = (text: string, ending: RegExp): string => {
  let end = text.length
  while (end > 0 && ending.test(text.charAt(end - 1))) {
    end--
  }
  return text.slice(0, end)
}

/**
 * Take off the title of a heading the marks that close it (`### Title ###`): "#" marks at
 * its end, with a space or a tab before them.
 *
 * @param title - What a heading has after its opening marks.
 *
 * @returns The title without its closing marks, or as it is when it has none.
 */
const removeHeadingClosing = (title: string): string => {
  const withoutSpaces = removeEnding(title, /^[\t ]$/u)
  const withoutMarks = removeEnding(withoutSpaces, /^#$/u)
  const text = removeEnding(withoutMarks, /^[\t ]$/u)
  return withoutMarks === withoutSpaces || text === withoutMarks ? title : text
}

/** Matches the title of a heading that is a version, as the heading of an entry is. */
const REGEX_VERSION_TITLE = /^(?:(?:release|version)\s+)?\[?v?\d+\.\d+\.\d+/u

/** Matches a line that starts a list item with another marker than `- `. */
const REGEX_OTHER_LIST_MARKER = /^(?:[*+]|\d+[.)])\s/u

/** Matches an item that was left as a placeholder instead of being written. */
const REGEX_PLACEHOLDER =
  /^(?:(?:…|\.{3})\.?$|(?:todo|tbd|wip|xxx|none|n\/a|-+)[\s.]*$|(?:todo|tbd):|\[[^\]]*\]$)/iu

/** Matches the marks of emphasis and of inline code, which a placeholder can be wrapped in. */
const REGEX_EMPHASIS = /[*_`]/gu

/** Something the notes must not contain. */
type ForbiddenPattern = {
  /** The regular expression that finds it, as text. */
  pattern: string
  /** The flags of the regular expression, when it needs any. */
  flags?: string
  /** Why it does not belong in release notes, shown when it is found. */
  reason: string
  /** Whether it is also looked for in inline code (`like this`), where most things are allowed. */
  inCode?: boolean
}

/** The rules of the release notes of a repository. */
export type NotesRules = {
  /** The titles of the sections the notes can have, in the order they go in. */
  sections: string[]
  /** The section a major release must have, and only a major release can have. */
  breakingSection?: string
  /** The section a patch release cannot have: what it lists needs a minor version. */
  featureSection?: string
  /** What the notes must not contain, outside code. */
  forbidden: ForbiddenPattern[]
  /** Notes that follow the rules, shown when notes do not. */
  example: string
  /** Notes of a major release that follow the rules, shown when those of one do not. */
  majorExample?: string
  /**
   * Other titles the sections are known by elsewhere, each with the title of its section: a
   * heading with one of them is told which heading to write.
   */
  sectionAliases?: Record<string, string>
}

/** What a release is, by the part of the version it changes. */
export type ReleaseLevel = 'major' | 'minor' | 'patch'

/** What the rules need to know about the release the notes are for. */
export type NotesContext = {
  /** The version being released. */
  version: string
  /** What the release is, or `undefined` to leave out the rules that depend on it. */
  level: ReleaseLevel | undefined
}

/** What reading release notes gives. */
export type NotesReading = {
  /** The notes, as far as they could be read. */
  notes: Notes
  /** What is wrong with them, in the order of their lines. Empty when they can be used. */
  problems: NotesProblem[]
  /**
   * What they have that reads as Markdown and is written as text, in the order of their
   * lines: nothing to correct, but something whoever wrote them may not expect.
   */
  notices: NotesProblem[]
}

/** Something the notes have that cannot be read, or a rule they do not follow. */
export type NotesProblem = {
  /** The number of the line the problem is on (1 for the first), or `undefined` for the notes as a whole. */
  lineNumber: number | undefined
  /** The line the problem is on, or an empty string for the notes as a whole. */
  line: string
  /** What is wrong, and what to write instead. */
  message: string
}

/**
 * Tell what a release is from the version it starts from and the one it makes.
 *
 * @param currentVersion - The version released before, in the `major.minor.patch` form.
 * @param version - The version being released, in the same form.
 *
 * @returns `major` when the first number changes, `minor` when the second one does, and
 *   `patch` otherwise: `5.0.7` to `6.1.0` is a major release. Versions before `1.0.0` are
 *   read in the same way, although a minor one can break existing code there: `0.5.0` to
 *   `0.6.0` is a minor release.
 */
export const getReleaseLevel = (currentVersion: string, version: string): ReleaseLevel => {
  const [currentMajor, currentMinor] = currentVersion.split('.', 2)
  const [major, minor] = version.split('.', 2)
  if (major !== currentMajor) {
    return 'major'
  }
  return minor === currentMinor ? 'patch' : 'minor'
}

/**
 * Build the regular expression that finds something forbidden.
 *
 * @param forbidden - What is forbidden.
 *
 * @returns The expression, without the flags that make one remember where its last match
 *   ended: it is tested against one line after another, each without the code its text
 *   quotes unless the pattern is for code too.
 *
 * @throws If the pattern or its flags are not those of a regular expression.
 */
const compileForbiddenPattern = (forbidden: ForbiddenPattern): RegExp =>
  new RegExp(forbidden.pattern, (forbidden.flags ?? '').replaceAll(/[gy]/gu, ''))

/**
 * Put a text on one line, with single spaces: how two texts are compared whatever their
 * line breaks and their indentation.
 *
 * @param text - What to put on one line.
 *
 * @returns The text without spaces around it, and with one space for each run of them.
 */
const collapseSpaces = (text: string): string => text.trim().replaceAll(/\s+/gu, ' ')

/**
 * Find a control character in a line: one that does not show and is not a tab.
 *
 * @param line - A line of release notes.
 *
 * @returns The first such character, or `undefined`.
 */
const findControlCharacter = (line: string): string | undefined => {
  for (const character of line) {
    const codePoint = character.codePointAt(0) ?? 0
    if (
      codePoint === 127 ||
      codePoint === 0x85 ||
      codePoint === 0x20_28 ||
      codePoint === 0x20_29 ||
      (character !== '\t' && codePoint < 32)
    ) {
      return character
    }
  }
  return undefined
}

/**
 * Write the indentation of a line with spaces, a tab going to the next multiple of four.
 *
 * @param line - A line of release notes, as it is written.
 *
 * @returns The line, with spaces for the tabs it starts with.
 */
const expandIndentation = (line: string): string => {
  const indentation = /^[\t ]*/u.exec(line)?.[0] ?? ''
  let width = 0
  for (const character of indentation) {
    width += character === '\t' ? 4 - (width % 4) : 1
  }
  return `${' '.repeat(width)}${line.slice(indentation.length)}`
}

/**
 * Make the rules of a repository that has none: the sections are those the notes have.
 *
 * @param lines - The lines of the notes.
 *
 * @returns Rules that every heading of the notes follows, and that forbid nothing.
 */
const readFreeFormRules = (lines: string[]): NotesRules => ({
  sections: [
    ...new Set(
      lines.flatMap((line) => {
        const title = /^###\s+(?<title>\S.*)$/u.exec(line)?.groups?.title
        // A title says something: one made of marks only would be none once written.
        // A version alone is no title either: it is the heading of the entry, which is not
        // given.
        return title === undefined ||
          !/[\p{L}\p{N}]/u.test(title) ||
          REGEX_VERSION_ONLY.test(title.trim())
          ? []
          : removeHeadingClosing(title).trim()
      })
    ),
  ],
  forbidden: [],
  example: FREE_FORM_EXAMPLE,
})

/**
 * Read release notes into their model, and find everything that cannot be read or does not
 * follow the rules.
 *
 * @param text - The release notes, with Unix line endings.
 * @param repositoryRules - The rules of the repository, or `undefined` when it has none: the
 *   notes then only have to be in the form the model has.
 * @param context - The release the notes are for.
 *
 * @returns The notes, and the problems in the order of the lines they are on; those about
 *   the notes as a whole come last. Without a problem, the notes can be written.
 */
export const readNotes = (
  text: string,
  repositoryRules: NotesRules | undefined,
  context: NotesContext
): NotesReading => {
  const notes: Notes = { sections: [] }
  const notices: NotesProblem[] = []
  const isFreeForm = repositoryRules === undefined
  const problems: NotesProblem[] = []
  const lines = text.split('\n')
  const rules = repositoryRules ?? readFreeFormRules(lines)
  // The lines as they are indented, whatever they are indented with.
  const structureLines = lines.map((line) => expandIndentation(line))
  const headingList =
    rules.sections.length === 0
      ? '"### Title"'
      : rules.sections.map((section) => `"### ${section}"`).join(', ')
  const forbiddenPatterns = rules.forbidden.map((forbidden) => ({
    expression: compileForbiddenPattern(forbidden),
    reason: forbidden.reason,
    isInCode: forbidden.inCode === true,
  }))
  // The items of the examples: they show the form, and say nothing of a release.
  // Each one whole, on one line: a copy can be wrapped in another way.
  const exampleItems = [rules.example, rules.majorExample ?? ''].flatMap((example) =>
    example
      .split(/\n(?=- )/u)
      .filter((item) => item.startsWith('- '))
      // An item ends before the next line that is not indented.
      .map((item) => collapseSpaces(item.split(/\n(?=\S)/u, 1)[0]))
  )

  // The section the current line is in: whether its heading is one the rules allow, the line
  // of that heading, how many items it has so far, and whether one of its lines has a problem
  // of form.
  let section:
    | {
        isAllowed: boolean
        lineNumber: number
        line: string
        itemCount: number
        hasProblem: boolean
        // What was said of its heading because of the kind of release.
        levelProblems: NotesProblem[]
        // What the section is in the notes that are read.
        node: Section
      }
    | undefined
  // What the lines seen so far say about the notes as a whole.
  const seen = {
    lastSectionIndex: -1,
    // The line of the heading of each section, by the place of the section in the rules.
    sectionLineNumbers: new Map<number, number>(),
    hasBreakingSection: false,
    hasTextBeforeSections: false,
  }
  // The items the current line can belong to: the last item of the section and those it is
  // under, each with the indentation of its "- ".
  const openItems: { item: Item; indentation: number }[] = []
  // Every paragraph of text and every title, with the line it starts on: what they hold is
  // read once they are whole, as the release writes them.
  const textParts: { lines: string[]; lineNumber: number }[] = []
  // The paragraph the current line would continue: no blank line came since its last line.
  let openText: { item: Item; lines: string[] } | undefined
  // The code block the current line is in.
  let openCode:
    | {
        lines: string[]
        indentation: number
        marks: string
        lineNumber: number
        line: string
        // What was said of its lines, which is taken back if the block is never closed.
        problems: NotesProblem[]
        // Whether its first line has a problem of its own, which says what to do with it.
        isMisplaced?: boolean
      }
    | undefined

  /**
   * Start a section of the notes.
   *
   * @param title - Its title, or an empty string for items that are under no heading.
   *
   * @returns The section, which the items that follow go into.
   */
  const startSection = (title: string): Section => {
    const node: Section = { title, items: [] }
    notes.sections.push(node)
    openItems.length = 0
    openText = undefined
    return node
  }
  const allowedHeadings = `The only headings the notes can have are ${headingList}`

  /**
   * Record a problem of form on a line, in the section the line is in.
   *
   * @param lineNumber - Where the line is in the notes (1 for the first line).
   * @param line - What the line says.
   * @param message - What is wrong, and what to write instead.
   */
  const addFormProblem = (lineNumber: number, line: string, message: string): void => {
    problems.push({ lineNumber, line, message })
    if (section !== undefined) {
      section.hasProblem = true
    }
  }

  /**
   * Record the current section as empty if it has no item, when it ends. A section whose
   * heading or lines already have a problem is not given this one: correcting those is what
   * gives it its items.
   */
  const closeSection = (): void => {
    if (!(section?.isAllowed === true && section.itemCount === 0) || section.hasProblem) {
      return
    }

    // A section with nothing in it is to remove; one that does not go with the release
    // either is not told to get an item.
    for (const levelProblem of section.levelProblems) {
      problems.splice(problems.indexOf(levelProblem), 1)
    }
    problems.push({
      lineNumber: section.lineNumber,
      line: section.line,
      message:
        section.levelProblems.length > 0
          ? `This section has no item, and the notes of ${context.version} could not have it: leave the section out.`
          : 'This section has no item. Give it at least one, or leave the section out.',
    })
  }

  /**
   * Record that a section does not go with the kind of release the notes are for.
   *
   * @param lineNumber - Where the heading of the section is in the notes.
   * @param line - The heading, as it is written.
   * @param message - What is wrong, and what the section needs.
   */
  const addLevelProblem = (lineNumber: number, line: string, message: string): void => {
    const problem = { lineNumber, line, message }
    problems.push(problem)
    section?.levelProblems.push(problem)
  }

  /**
   * Check the heading of a section the rules allow: its place, and the release it goes with.
   *
   * @param lineNumber - Where the heading is in the notes (1 for the first line).
   * @param line - The heading, as it is written.
   * @param sectionIndex - The place of the section in the order of the rules.
   */
  const checkSectionHeading = (lineNumber: number, line: string, sectionIndex: number): void => {
    const title = rules.sections[sectionIndex]
    const firstLineNumber = seen.sectionLineNumbers.get(sectionIndex)
    if (firstLineNumber !== undefined) {
      problems.push({
        lineNumber,
        line,
        message: `The notes already have this section, on line ${String(firstLineNumber)}: put all its items under one heading.`,
      })
    } else if (sectionIndex < seen.lastSectionIndex) {
      problems.push({
        lineNumber,
        line,
        message: `The sections go in this order: ${headingList}.`,
      })
    }
    seen.sectionLineNumbers.set(sectionIndex, firstLineNumber ?? lineNumber)
    seen.lastSectionIndex = Math.max(seen.lastSectionIndex, sectionIndex)
    if (title === rules.breakingSection) {
      seen.hasBreakingSection = true
      if (context.level === 'minor' || context.level === 'patch') {
        addLevelProblem(
          lineNumber,
          line,
          `${context.version} is not a new major version, so its notes cannot have this section. A change that breaks existing code needs a major version.`
        )
      }
    }
    if (title === rules.featureSection && context.level === 'patch') {
      addLevelProblem(
        lineNumber,
        line,
        `${context.version} is a patch version, so its notes cannot have this section. Something new for users needs a minor version.`
      )
    }
  }

  /**
   * Say what to do with a heading that is not one of the sections.
   *
   * @param closestSection - The section the heading was most likely meant for, when there is
   *   one.
   * @param lineNumber - Where the heading is in the notes (1 for the first line).
   *
   * @returns What to write instead, or why that section does not go with the release either.
   */
  const describeClosestSection = (
    closestSection: string | undefined,
    lineNumber: number
  ): string => {
    if (closestSection === undefined) {
      return ' Replace this one with the one its items belong under, or remove it if they already are under one.'
    }
    if (closestSection === rules.breakingSection) {
      // The section is there, under a heading to correct: it is not also reported as missing.
      seen.hasBreakingSection = true
      if (context.level === 'minor' || context.level === 'patch') {
        return ` It reads as "### ${closestSection}", which the notes of ${context.version} cannot have: a change that breaks existing code needs a major version.`
      }
    }
    if (closestSection === rules.featureSection && context.level === 'patch') {
      return ` It reads as "### ${closestSection}", which the notes of ${context.version} cannot have: something new for users needs a minor version.`
    }
    // Corrected, the heading is the one of its section: it is said now what would be said of
    // it then, and the headings after it are compared with it.
    const sectionIndex = rules.sections.indexOf(closestSection)
    const firstLineNumber = seen.sectionLineNumbers.get(sectionIndex)
    if (firstLineNumber !== undefined) {
      return ` It reads as "### ${closestSection}", which the notes already have on line ${String(firstLineNumber)}: put its items under that heading and remove this one.`
    }
    const isOutOfOrder = sectionIndex < seen.lastSectionIndex
    seen.sectionLineNumbers.set(sectionIndex, lineNumber)
    seen.lastSectionIndex = Math.max(seen.lastSectionIndex, sectionIndex)
    return isOutOfOrder
      ? ` Write it "### ${closestSection}", and move it with its items: the sections go in this order: ${headingList}.`
      : ` Write it "### ${closestSection}".`
  }

  /**
   * Check a line that is, or was meant as, a heading, and start its section.
   *
   * @param lineNumber - Where the heading is in the notes (1 for the first line).
   * @param line - The heading, as it is written.
   * @param heading - What the line has of a heading: its indentation, its level marker and
   *   its title, or `undefined` when it has no space after its marker.
   */
  const checkHeading = (
    lineNumber: number,
    line: string,
    heading: Record<string, string | undefined> | undefined
  ): void => {
    const title = removeHeadingClosing(heading?.title ?? '').trim()
    const sectionIndex =
      heading?.indentation === '' && heading.marker === '###' ? rules.sections.indexOf(title) : -1
    // The section the heading was most likely meant for, when it only differs from its title
    // by its case, its marker or what it ends with.
    const writtenTitle = removeEnding(
      (heading === undefined ? line.replace(/^#+/u, '') : title).trim(),
      REGEX_HEADING_ENDING
    )
      // Without the sign some tools put before a title.
      .replace(/^[^\p{L}\p{N}[]+/u, '')
      .toLowerCase()
    const closestSection =
      rules.sections.find((name) => name.toLowerCase() === writtenTitle) ??
      Object.entries(rules.sectionAliases ?? {}).find(
        ([alias]) => alias.toLowerCase() === writtenTitle
      )?.[1]
    closeSection()
    // What follows a heading that is not allowed is still checked as the content of a
    // section, so that one heading to correct is not reported again for each line under it.
    section = {
      isAllowed: sectionIndex !== -1,
      lineNumber,
      line,
      itemCount: 0,
      hasProblem: false,
      levelProblems: [],
      node: startSection(sectionIndex === -1 ? title : rules.sections[sectionIndex]),
    }
    if (sectionIndex !== -1) {
      textParts.push({ lines: [title], lineNumber })
      checkSectionHeading(lineNumber, line, sectionIndex)
      return
    }
    // A version as a heading is the heading of the entry, which the release writes.
    const advice = REGEX_VERSION_TITLE.test(writtenTitle)
      ? ' Remove it: the release writes the heading of the entry, with its version, itself.'
      : describeClosestSection(closestSection, lineNumber)
    if (heading === undefined) {
      problems.push({
        lineNumber,
        line,
        message: `A heading needs a space after its "#" marks. ${allowedHeadings}.${advice}`,
      })
    } else if (heading.indentation === '') {
      problems.push({
        lineNumber,
        line,
        message: `${allowedHeadings}, written exactly so.${advice}`,
      })
    } else {
      problems.push({
        lineNumber,
        line,
        message: `This line reads as a heading, and a heading starts at the beginning of its line. ${allowedHeadings}.${advice}`,
      })
    }
  }

  /**
   * Say how many lines of text come before the first heading, after the first of them.
   *
   * @param lineNumber - Where the first of these lines is in the notes (1 for the first line).
   *
   * @returns The rest of the subject of the sentence that says they are not in a section, and
   *   its verb.
   */
  const describeLinesBeforeSections = (lineNumber: number): string => {
    const followingLines = lines.slice(lineNumber)
    const headingIndex = followingLines.findIndex(
      (line) => REGEX_HEADING.test(line) || REGEX_HEADING_WITHOUT_SPACE.test(line)
    )
    const count = followingLines
      .slice(0, headingIndex === -1 ? undefined : headingIndex)
      .filter((line) => !/^[\t ]*$/u.test(line)).length
    if (count === 0) {
      return ' is'
    }
    return `, and the ${count === 1 ? 'line' : `${String(count)} lines`} of text after it, are`
  }

  // The control characters: the first thing said of a line, which is quoted with the name
  // of its character and not with the character.
  const controlProblems: NotesProblem[] = []
  // The lines that are neither blank, nor a heading, nor in a code block, as they are
  // written.
  const contentLines: { lineNumber: number; line: string }[] = []
  // The lines of each text of an item, as they are written: what reads as Markdown in a
  // text is only known when the text ends, since bold text or code can run over two lines.
  const writtenLines = new Map<string[], { lineNumber: number; line: string }[]>()

  /**
   * Remember a line of text, to say what its text has that reads as Markdown and is
   * written as text. Every line of a text is given, in order.
   *
   * @param lineNumber - Where the line is in the notes (1 for the first line).
   * @param line - The line, as it is written.
   * @param textLines - The lines of the text it belongs to, which it is the last of.
   */
  const addNotices = (lineNumber: number, line: string, textLines: string[]): void => {
    const written = writtenLines.get(textLines) ?? []
    written.push({ lineNumber, line })
    writtenLines.set(textLines, written)
  }

  /**
   * Find the open item a line belongs to, by how far it is indented: the deepest one whose
   * text starts at or before the line. The items under that one are closed.
   *
   * @param indentation - How many spaces the line starts with.
   *
   * @returns The item, or `undefined` when the line is indented less than the text of every
   *   open item.
   */
  const findHolder = (indentation: number): Item | undefined => {
    while (openItems.length > 1 && (openItems.at(-1)?.indentation ?? 0) + 2 > indentation) {
      openItems.pop()
    }
    const holder = openItems.at(-1)
    return holder !== undefined && holder.indentation + 2 <= indentation ? holder.item : undefined
  }

  /** The line that starts a list item, and where the item goes. */
  type ItemStart = {
    /** The list the item goes into. */
    siblings: Item[]
    /** How many spaces come before the "- " of the line. */
    indentation: number
    /** Where the line is in the notes (1 for the first line). */
    lineNumber: number
    /** The line, as it is written. */
    line: string
    /** What the line has after its "- ". */
    itemText: string
  }

  /**
   * Start a list item, and check what its first line says.
   *
   * @param start - The line that starts the item, and the list the item goes into.
   */
  const startItem = (start: ItemStart): void => {
    const { siblings, indentation, lineNumber, line, itemText } = start
    const textLines = [itemText]
    textParts.push({ lines: textLines, lineNumber })
    const item: Item = { parts: [{ kind: 'text', lines: textLines }] }
    const codeOpening = REGEX_CODE_OPENING.exec(itemText)?.groups
    siblings.push(item)
    openItems.push({ item, indentation })
    openText = { item, lines: textLines }
    if (section !== undefined) {
      section.itemCount++
    }
    addNotices(lineNumber, line, textLines)
    if (itemText === '') {
      addFormProblem(
        lineNumber,
        line,
        'This item is empty. Write what changed for the user, or remove it (with its ' +
          'heading, if the section has nothing else).'
      )
    } else if (codeOpening !== undefined) {
      addFormProblem(
        lineNumber,
        line,
        'A code block starts on a line of its own, under its item: write what the code shows ' +
          'after "- ", then the block on the next lines, indented by two spaces.'
      )
      // What follows is read as the code of that block, up to the line that closes it.
      openCode = {
        lines: [],
        indentation: indentation + 2,
        marks: codeOpening.marks,
        lineNumber,
        line,
        problems: [],
        isMisplaced: true,
      }
      openText = undefined
    } else if (REGEX_PLACEHOLDER.test(itemText.replaceAll(REGEX_EMPHASIS, '').trim())) {
      addFormProblem(
        lineNumber,
        line,
        'This item is a placeholder. Write what changed for the user, or remove it (with ' +
          'its heading, if the section has nothing else).'
      )
    } else if (
      exampleItems.some(
        (exampleItem) =>
          exampleItem.startsWith(collapseSpaces(line)) ||
          collapseSpaces(line).startsWith(exampleItem)
      )
    ) {
      addFormProblem(
        lineNumber,
        line,
        'This item is the one of the example, which only shows the form. Write what changed ' +
          'for the user, or remove it.'
      )
    }
  }

  /** The line that opens a code block, and where the block goes. */
  type CodeBlockStart = {
    /** The item the block is under, or `undefined` when it is under none. */
    holder: Item | undefined
    /** How many spaces the line starts with. */
    indentation: number
    /** Where the line is in the notes (1 for the first line). */
    lineNumber: number
    /** The line, as it is written. */
    line: string
    /** The marks of the line, and what follows them. */
    opening: Record<string, string>
  }

  /**
   * Open a code block, and check the line that opens it.
   *
   * @param start - The line that opens the block, and the item the block is under.
   */
  const startCodeBlock = (start: CodeBlockStart): void => {
    const { holder, indentation, lineNumber, line, opening } = start
    const codeLines: string[] = []
    const language = opening.language.trim()
    openCode = {
      lines: codeLines,
      indentation,
      marks: opening.marks,
      lineNumber,
      line,
      problems: [],
    }
    openText = undefined
    if (holder === undefined) {
      addFormProblem(
        lineNumber,
        line,
        'A code block belongs to a list item: indent it, with what it contains, under the ' +
          'item it illustrates.'
      )
    } else {
      holder.parts.push({ kind: 'code', language, lines: codeLines })
    }
    if (!REGEX_CODE_LANGUAGE.test(language)) {
      addFormProblem(
        lineNumber,
        line,
        'What follows the marks that open a code block is the name of its language, in one ' +
          'word ("```ts"), or nothing.'
      )
    }
  }

  /**
   * Read a line that starts at the beginning: an item of the section, or what cannot be read.
   *
   * @param lineNumber - Where the line is in the notes (1 for the first line).
   * @param line - What the line says.
   * @param items - The items of the section the line is in.
   */
  const readSectionLine = (lineNumber: number, line: string, items: Item[]): void => {
    // Whether the line comes right under the text of an item: it may be the rest of it.
    const isAfterText = openText !== undefined
    openItems.length = 0
    openText = undefined
    if (REGEX_UNDERLINE.test(line)) {
      addFormProblem(
        lineNumber,
        line,
        'This line is a rule, or would make a heading of the line above it. Neither is used ' +
          `in the notes: remove it. The only headings are ${headingList}.`
      )
    } else if (/^-(?:\s|$)/u.test(line)) {
      startItem({
        siblings: items,
        indentation: 0,
        lineNumber,
        line,
        itemText: line.slice(1).trim(),
      })
    } else if (REGEX_OTHER_LIST_MARKER.test(line)) {
      addFormProblem(
        lineNumber,
        line,
        isAfterText
          ? 'This line starts with the mark of another kind of list ("*", "+", "1."). If it ' +
              'is an item, it starts with "- ". If it is the rest of the sentence above, ' +
              'indent it like that sentence, and break the line at another word: a line of ' +
              'text does not start with the mark of a list.'
          : 'An item starts with "- ": the other list markers ("*", "+", "1.") are not used.'
      )
      // What the item says is checked in the same run as its marker.
      if (
        REGEX_PLACEHOLDER.test(
          line.replace(REGEX_OTHER_LIST_MARKER, '').replaceAll(REGEX_EMPHASIS, '').trim()
        )
      ) {
        addFormProblem(
          lineNumber,
          line,
          'This item is a placeholder. Write what changed for the user, or remove it (with ' +
            'its heading, if the section has nothing else).'
        )
      }
    } else if (/^\[[^\]]+\]:/u.test(line)) {
      addFormProblem(
        lineNumber,
        line,
        'This line gives the address of a link, or the text of a footnote, away from where it ' +
          'is used, and the notes have neither. Write a link where it is used, ' +
          '[text](https://…), and what a footnote says in the item itself.'
      )
    } else if (REGEX_TABLE_LINE.test(line) || /^\|.*\|\s*$/u.test(line)) {
      addFormProblem(
        lineNumber,
        line,
        'This line is a row of a table, and the notes have no table. Write each row of ' +
          'values as an item that says what they are ("- name: 3.1 kB before, 2.9 kB now"), ' +
          'and leave out the row of titles and the line of marks under it.'
      )
    } else {
      addFormProblem(
        lineNumber,
        line,
        items.length === 0
          ? 'Everything in a section is a list item: start the line with "- ".'
          : 'Everything in a section is a list item: start the line with "- ", or indent ' +
              'it to continue the item above.'
      )
    }
  }

  /**
   * Read a line that is indented: what an item has after its first line.
   *
   * @param lineNumber - Where the line is in the notes (1 for the first line).
   * @param line - The line, as it is written.
   * @param indentation - How many spaces it starts with.
   * @param content - What it says, without the spaces around it.
   */
  const readItemLine = (
    lineNumber: number,
    line: string,
    indentation: number,
    content: string
  ): void => {
    const opening = REGEX_CODE_OPENING.exec(content)?.groups
    if (opening !== undefined) {
      startCodeBlock({ holder: findHolder(indentation), indentation, lineNumber, line, opening })
    } else if (/^-(?:\s|$)/u.test(content)) {
      // An item under another one: the items that are indented as much or more are closed.
      while (openItems.length > 1 && (openItems.at(-1)?.indentation ?? 0) >= indentation) {
        openItems.pop()
      }
      const parent = openItems.at(-1)
      if (parent === undefined) {
        return
      }
      if (indentation < parent.indentation + 2) {
        addFormProblem(
          lineNumber,
          line,
          'An item under another one is indented by two spaces more than it, and an item of ' +
            'the section is not indented.'
        )
      }
      const lastPart = parent.item.parts.at(-1)
      // Right under text that does not end a sentence, the line may be the rest of it.
      if (openText?.item === parent.item && !/[!.:;?]$/u.test(openText.lines.at(-1) ?? '')) {
        notices.push({
          lineNumber,
          line,
          message:
            'an item under the one above ("- " at the start of a line that follows text): ' +
            'if it is the rest of a sentence, break the line at another word',
        })
      }
      const siblings: Item[] = lastPart?.kind === 'list' ? lastPart.items : []
      if (lastPart?.kind !== 'list') {
        parent.item.parts.push({ kind: 'list', items: siblings })
      }
      startItem({ siblings, indentation, lineNumber, line, itemText: content.slice(1).trim() })
    } else if (/^[*+]\s/u.test(content)) {
      addFormProblem(
        lineNumber,
        line,
        'This line starts with the mark of another kind of list ("*", "+"). If it is an item, ' +
          'it starts with "- ". If it is the rest of a sentence, break the line at another ' +
          'word: a line of text does not start with the mark of a list.'
      )
    } else if (REGEX_TABLE_LINE.test(content)) {
      addFormProblem(
        lineNumber,
        line,
        'This line would make a table of the lines around it, and the notes have no table. ' +
          'Write each row as an item ("- name: value"), or put the line in backticks if it ' +
          'is something to show.'
      )
    } else {
      const holder = findHolder(indentation)
      if (holder === undefined) {
        addFormProblem(
          lineNumber,
          line,
          'The lines that continue an item are indented by two spaces at least, like its text.'
        )
      } else if (
        openText === undefined &&
        indentation >= (openItems.at(-1)?.indentation ?? 0) + 6
      ) {
        // A paragraph that starts four spaces further than the text of its item: Markdown
        // reads that as code, and the notes have code in blocks only.
        addFormProblem(
          lineNumber,
          line,
          'This line is indented much more than the text of its item. If it is code, put it ' +
            'in a code block: a line of ``` before it and one after it. Indent the code and ' +
            'both of these lines like the text of the item. If it is text, indent it like ' +
            'that text.'
        )
      } else if (openText?.item === holder) {
        openText.lines.push(content)
        addNotices(lineNumber, line, openText.lines)
      } else if (openText !== undefined) {
        // Right under the text of an item that is indented more: Markdown would read the
        // line as the rest of that text, and the indentation says it is not.
        addFormProblem(
          lineNumber,
          line,
          'This line follows the text of an item it is not indented under. Indent it like ' +
            'that text to continue it, or leave a blank line before it to make it a ' +
            'paragraph of the item it is indented under.'
        )
      } else {
        const textLines = [content]
        addNotices(lineNumber, line, textLines)
        textParts.push({ lines: textLines, lineNumber })
        holder.parts.push({ kind: 'text', lines: textLines })
        openText = { item: holder, lines: textLines }
      }
    }
  }

  /**
   * Read a line that is neither blank, a heading, nor in a code block: it is, or continues, a
   * list item of a section.
   *
   * @param lineNumber - Where the line is in the notes (1 for the first line).
   * @param line - The line, as it is written.
   * @param structureLine - The line, indented with spaces only.
   */
  const readContentLine = (lineNumber: number, line: string, structureLine: string): void => {
    const content = structureLine.trim()
    const indentation = structureLine.length - structureLine.trimStart().length
    if (section === undefined && isFreeForm) {
      // Without rules, the notes can be items under no heading.
      section = {
        isAllowed: true,
        lineNumber,
        line,
        itemCount: 0,
        hasProblem: false,
        levelProblems: [],
        node: startSection(''),
      }
    }
    const opening = REGEX_CODE_OPENING.exec(content)?.groups
    if (opening !== undefined && (indentation === 0 || openItems.length === 0)) {
      // A code block that is under no item: it is read, so that its lines are not taken for
      // lines of the notes.
      openItems.length = 0
      startCodeBlock({ holder: undefined, indentation, lineNumber, line, opening })
    } else if (section === undefined) {
      // Said once: every line before the first heading has the same problem.
      if (!seen.hasTextBeforeSections) {
        seen.hasTextBeforeSections = true
        addFormProblem(
          lineNumber,
          line,
          `The notes start with one of the headings ${headingList}. This line${describeLinesBeforeSections(lineNumber)} not in a section: put what is there under one, as list items ("- …").`
        )
      }
    } else if (indentation === 0) {
      readSectionLine(lineNumber, line, section.node.items)
    } else if (openItems.length === 0) {
      if (section.itemCount === 0) {
        addFormProblem(
          lineNumber,
          line,
          'This line is indented, but no item above it is there to continue. An item starts ' +
            'at the beginning of its line, with "- ".'
        )
      }
    } else {
      readItemLine(lineNumber, line, indentation, content)
    }
  }

  /**
   * Read a line of the code block that is open, or close the block.
   *
   * @param code - The block.
   * @param lineNumber - Where the line is in the notes (1 for the first line).
   * @param line - The line, as it is written.
   * @param structureLine - The line, indented with spaces only.
   */
  const readCodeLine = (
    code: NonNullable<typeof openCode>,
    lineNumber: number,
    line: string,
    structureLine: string
  ): void => {
    const content = structureLine.trim()
    if (REGEX_CODE_CLOSING.test(content) && content.startsWith(code.marks)) {
      if (code.lines.every((codeLine) => codeLine === '')) {
        addFormProblem(code.lineNumber, code.line, 'This code block is empty: remove it.')
      }
      openCode = undefined
      return
    }
    const indentation = structureLine.length - structureLine.trimStart().length
    if (content !== '' && indentation < code.indentation) {
      const problem = {
        lineNumber,
        line,
        message:
          'This line is in a code block, but indented less than the line that opens the ' +
          'block. Indent every line of the block at least as much as that line.',
      }
      problems.push(problem)
      code.problems.push(problem)
    }
    code.lines.push(
      content === '' ? '' : structureLine.slice(Math.min(indentation, code.indentation)).trimEnd()
    )
  }

  for (const [index, line] of lines.entries()) {
    const lineNumber = index + 1
    const control = findControlCharacter(line)
    if (control !== undefined) {
      const name = `U+${(control.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}`
      controlProblems.push({
        lineNumber,
        line: line.replaceAll(control, () => `<${name}>`),
        message: `This line has a control character (${name}), which does not show. Delete it.`,
      })
    }
    if (openCode !== undefined) {
      readCodeLine(openCode, lineNumber, line, structureLines[index])
      continue
    }
    // A line that only has spaces is blank, whatever kind of space they are.
    if (/^\s*$/u.test(line)) {
      openText = undefined
      continue
    }
    const oddSpace = /[^\t ]/u.exec(/^\s*/u.exec(line)?.[0] ?? '')?.[0]
    if (oddSpace !== undefined) {
      problems.push({
        lineNumber,
        line,
        message: `This line starts with a space that is not an ordinary one (U+${(oddSpace.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}), which comes with text copied from a page. Delete what the line starts with, and type the spaces again.`,
      })
      continue
    }

    const heading = REGEX_HEADING.exec(line)?.groups
    if (heading !== undefined && heading.indentation !== '' && openItems.length > 0) {
      // Under an item: the item goes on after it, and the line starts no section.
      addFormProblem(
        lineNumber,
        line,
        `This line reads as a heading, inside an item. ${allowedHeadings}, at the beginning of their line. If it is the rest of a sentence, break the line at another word: a line of text does not start with "#". Otherwise remove it.`
      )
      continue
    }
    if (heading !== undefined || REGEX_HEADING_WITHOUT_SPACE.test(line)) {
      checkHeading(lineNumber, line, heading)
      continue
    }

    // What is forbidden is looked for once the notes are read: most of it is forbidden in
    // the text and not in the code the text quotes, and code can run over two lines.
    contentLines.push({ lineNumber, line })
    readContentLine(lineNumber, line, structureLines[index])
  }
  if (openCode !== undefined) {
    // In a block that is never closed, that is the one thing to correct: what follows it was
    // read as its code.
    for (const problem of openCode.problems) {
      problems.splice(problems.indexOf(problem), 1)
    }
  }
  if (openCode !== undefined && openCode.isMisplaced !== true) {
    problems.push({
      lineNumber: openCode.lineNumber,
      line: openCode.line,
      message:
        'This code block is never closed: end it with a line that has nothing but the ' +
        'marks that open it, indented like this one.',
    })
  }
  closeSection()
  // An address with a character written as HTML writes it: prettier and GitHub would each
  // show another. Addresses are those the release would write, which a look at a line
  // cannot tell: code can hide one, or run over two lines.
  const entityLineNumbers = new Set<number>()
  for (const part of textParts) {
    const addresses = findAddresses(part.lines.join('\n'))
    for (const address of addresses) {
      const entity = REGEX_ENTITY.exec(address)?.[0]
      if (entity === undefined) {
        continue
      }
      // The line that has the address: one that starts with "www." is held with "https://".
      const written = [address, address.replace(/^https:\/\//u, '')]
      const offset = part.lines.findIndex((partLine) =>
        written.some((form) => partLine.includes(form))
      )
      const lineNumber = part.lineNumber + Math.max(0, offset)
      if (entityLineNumbers.has(lineNumber)) {
        continue
      }

      entityLineNumbers.add(lineNumber)
      problems.push({
        lineNumber,
        line: lines.at(lineNumber - 1) ?? '',
        message:
          'This line has an address with a character written as HTML writes it ("&amp;" ' +
          'for "&"). Write the address as a browser shows it, with the character itself.',
      })
    }
  }

  if (
    rules.breakingSection !== undefined &&
    context.level === 'major' &&
    !seen.hasBreakingSection
  ) {
    problems.push({
      lineNumber: undefined,
      line: '',
      message: `${context.version} is a new major version: its notes need a "### ${rules.breakingSection}" section saying what breaks. If nothing breaks, it is not a major version: release a minor or a patch one.`,
    })
  }
  // The lines without their code, for those of a text: the text is read whole, as the
  // release writes it. A line that is in no text is read by itself.
  const linesWithoutCode = new Map<number, string>()
  for (const [textLines, written] of writtenLines) {
    const texts = removeInlineCode(textLines.join('\n')).split('\n')
    for (const [offset, { lineNumber, line }] of written.entries()) {
      // A line ends with its text, and with the spaces after it: what is before is its
      // indentation and the mark of its item.
      const textEnd = line.trimEnd().length
      const textStart = textEnd - (textLines[offset] ?? '').length
      linesWithoutCode.set(
        lineNumber,
        `${line.slice(0, textStart)}${texts[offset] ?? ''}${line.slice(textEnd)}`
      )
    }
  }
  const forbiddenProblems: NotesProblem[] = []
  for (const { lineNumber, line } of contentLines) {
    const lineText = linesWithoutCode.get(lineNumber) ?? removeInlineCode(line)
    for (const forbidden of forbiddenPatterns) {
      const found = forbidden.expression.exec(forbidden.isInCode ? line : lineText)?.[0]
      if (found !== undefined) {
        // With what was found: the line can be long, and is not quoted whole.
        forbiddenProblems.push({
          lineNumber,
          line,
          message: found === '' ? forbidden.reason : `${forbidden.reason} Here: "${found}".`,
        })
      }
    }
  }
  for (const [textLines, written] of writtenLines) {
    for (const { offset, message } of findLookalikes(textLines)) {
      // A text has as many lines when it is read whole as it was written with.
      const { lineNumber, line } = written[Math.min(offset, written.length - 1)]
      notices.push({ lineNumber, line, message })
    }
  }
  // In the order of the lines (a section without an item is only known when it ends), with
  // what is about the notes as a whole last. The problems of a same line stay as they were
  // found, after a control character and what the line has that is forbidden: when a line
  // has to go, that is the thing to know about it.
  return {
    notes,
    notices: notices.toSorted(
      (first, second) =>
        (first.lineNumber ?? Number.MAX_SAFE_INTEGER) -
        (second.lineNumber ?? Number.MAX_SAFE_INTEGER)
    ),
    problems: [...controlProblems, ...forbiddenProblems, ...problems].toSorted(
      (first, second) =>
        (first.lineNumber ?? Number.MAX_SAFE_INTEGER) -
        (second.lineNumber ?? Number.MAX_SAFE_INTEGER)
    ),
  }
}

/**
 * Describe the rules release notes do not follow, with an example of notes that do.
 *
 * @param problems - The problems found in the notes (at least one), in the order of their
 *   lines.
 * @param rules - The rules of the repository, or `undefined` when it has none.
 * @param context - The release the notes are for.
 *
 * @returns The message to show to whoever wrote the notes: each line at fault once, with
 *   everything that is wrong with it, then the example.
 */
export const describeNotesProblems = (
  problems: NotesProblem[],
  rules: NotesRules | undefined,
  context: NotesContext
): string => {
  // The problems of a same line, together.
  const places: { lineNumber: number | undefined; line: string; messages: string[] }[] = []
  for (const problem of problems) {
    const lastPlace = places.at(-1)
    if (lastPlace !== undefined && lastPlace.lineNumber === problem.lineNumber) {
      lastPlace.messages.push(problem.message)
    } else {
      places.push({
        lineNumber: problem.lineNumber,
        line: problem.line,
        messages: [problem.message],
      })
    }
  }
  const example =
    (context.level === 'major' ? rules?.majorExample : undefined) ??
    rules?.example ??
    FREE_FORM_EXAMPLE
  return [
    `🚨 the release notes are not in the form a release reads${rules === undefined ? '' : `, or do not follow the rules of ${CONFIG_FILE_NAME}`} ` +
      `(${String(places.length)} ${places.length === 1 ? 'place' : 'places'} to correct):`,
    '',
    ...places.flatMap((place, index) => [
      place.lineNumber === undefined
        ? `   ${String(index + 1)}. the notes as a whole`
        : `   ${String(index + 1)}. line ${String(place.lineNumber)}: ${
            place.line.length > QUOTED_LINE_LENGTH
              ? `${place.line.slice(0, QUOTED_LINE_LENGTH)}…`
              : place.line
          }`,
      ...place.messages.map((message) => `      ${message}`),
    ]),
    '',
    '   Notes in the expected form:',
    '',
    ...example
      .trimEnd()
      .split('\n')
      .map((line) => (line === '' ? '' : `      ${line}`)),
  ].join('\n')
}

/**
 * Make the error of a `release.config.json` that cannot be used.
 *
 * @param message - What is wrong with the file, and what it should have instead.
 *
 * @returns The error to throw.
 */
const createConfigError = (message: string): Error =>
  new Error(`🚨 ${CONFIG_FILE_NAME}: ${message}`)

/**
 * Check that a value read from the configuration is an object with properties.
 *
 * @param value - The value to check.
 *
 * @returns `true` if the value is an object that is neither `null` nor an array.
 */
const isConfigObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * Read the titles of the sections the configuration gives.
 *
 * @param sections - The `sections` of the `notes` of the configuration.
 *
 * @returns The titles, all different.
 *
 * @throws If the value is not a list with at least one title, or if one of its entries is
 *   not a title, or is there twice. The error names the entry.
 */
const readSections = (sections: unknown): string[] => {
  if (!isConfigList(sections) || sections.length === 0) {
    throw createConfigError(
      '"notes.sections" must be the list of the titles of the sections, with at least one'
    )
  }
  const titles: string[] = []
  for (const [index, title] of sections.entries()) {
    const place = `entry ${String(index + 1)} of "notes.sections"`
    if (typeof title !== 'string') {
      throw createConfigError(`${place} must be text: the title of a section`)
    }
    if (title === '') {
      throw createConfigError(`${place} is empty`)
    }
    if (title.trim() !== title) {
      throw createConfigError(`${place} (${JSON.stringify(title)}) has spaces around it`)
    }
    if (title.startsWith('#') || title.endsWith('#')) {
      throw createConfigError(
        `${place} (${JSON.stringify(title)}) has the "#" marks of a heading: give the title only`
      )
    }
    if (titles.includes(title)) {
      throw createConfigError(`${JSON.stringify(title)} is in "notes.sections" twice`)
    }
    titles.push(title)
  }
  return titles
}

/**
 * Check that a value read from the configuration describes something forbidden.
 *
 * @param value - The value to check.
 *
 * @returns `true` if the value has a `pattern` and a `reason`, both text that is not empty,
 *   and at most `flags` (a string) and `inCode` (a boolean).
 */
const isForbiddenPattern = (value: unknown): value is ForbiddenPattern =>
  isConfigObject(value) &&
  typeof value.pattern === 'string' &&
  value.pattern !== '' &&
  typeof value.reason === 'string' &&
  value.reason.trim() !== '' &&
  (value.flags === undefined || typeof value.flags === 'string') &&
  (value.inCode === undefined || typeof value.inCode === 'boolean')

/**
 * Check that a value read from the configuration is a list.
 *
 * @param value - The value to check.
 *
 * @returns `true` if the value is an array, of anything.
 */
const isConfigList = (value: unknown): value is unknown[] => Array.isArray(value)

/**
 * Read what the configuration forbids in the notes.
 *
 * @param forbidden - The `forbidden` of the `notes` of the configuration.
 *
 * @returns The patterns, each of which is a regular expression.
 *
 * @throws If the value is not a list, or if one of its patterns has a key that is not known,
 *   is not in the expected form or is not a regular expression. The error names the pattern.
 */
const readForbiddenPatterns = (forbidden: unknown): ForbiddenPattern[] => {
  if (!isConfigList(forbidden)) {
    throw createConfigError(
      '"notes.forbidden" must be a list of { "pattern", "reason", "flags"?, "inCode"? }'
    )
  }
  const forbiddenPatterns: ForbiddenPattern[] = []
  for (const [index, forbiddenPattern] of forbidden.entries()) {
    const place = `pattern ${String(index + 1)} of "notes.forbidden"`
    const unknownKey = isConfigObject(forbiddenPattern)
      ? Object.keys(forbiddenPattern).find((key) => !FORBIDDEN_KEYS.includes(key))
      : undefined
    if (unknownKey !== undefined) {
      throw createConfigError(
        `${place} has a key that is not known, "${unknownKey}": the keys are ` +
          FORBIDDEN_KEYS.map((key) => `"${key}"`).join(', ')
      )
    }
    if (!isForbiddenPattern(forbiddenPattern)) {
      throw createConfigError(
        `${place} must be { "pattern", "reason", "flags"?, "inCode"? }, where the pattern and ` +
          'the reason are text that is not empty, the flags are text and inCode is true or false'
      )
    }
    const expression = noThrow(() => compileForbiddenPattern(forbiddenPattern))
    if (isNormalizedError(expression)) {
      throw createConfigError(
        `${place} is not a regular expression: ${JSON.stringify(forbiddenPattern.pattern)}` +
          `${forbiddenPattern.flags === undefined ? '' : ` with the flags ${JSON.stringify(forbiddenPattern.flags)}`} ` +
          `(${expression.message})`
      )
    }
    forbiddenPatterns.push(forbiddenPattern)
  }
  return forbiddenPatterns
}

/**
 * Read a property of the configuration that can name one of the sections.
 *
 * @param notes - The `notes` of the configuration.
 * @param name - Which of the properties to read.
 * @param sections - The titles of the sections.
 *
 * @returns The title the property gives, or `undefined` when the configuration does not have
 *   the property.
 *
 * @throws If what the property gives is not the title of a section.
 */
const readSectionProperty = (
  notes: Record<string, unknown>,
  name: 'breakingSection' | 'featureSection',
  sections: string[]
): string | undefined => {
  const value = notes[name]
  if (value === undefined) {
    return undefined
  }
  if (typeof value !== 'string') {
    throw createConfigError(`"notes.${name}" must be text: the title of one of the sections`)
  }
  if (!sections.includes(value)) {
    throw createConfigError(
      `"notes.${name}" is ${JSON.stringify(value)}, which is not one of the titles of ` +
        `"notes.sections" (${sections.map((section) => `"${section}"`).join(', ')})`
    )
  }
  return value
}

/**
 * Read the other titles the configuration gives to its sections.
 *
 * @param aliases - The `sectionAliases` of the `notes` of the configuration.
 * @param sections - The titles of the sections.
 *
 * @returns The titles, each with the one of its section, or `undefined` when the
 *   configuration gives none.
 *
 * @throws If the value is not an object, or if one of its titles is not given a section.
 */
const readSectionAliases = (
  aliases: unknown,
  sections: string[]
): Record<string, string> | undefined => {
  if (aliases === undefined) {
    return undefined
  }
  if (!isConfigObject(aliases)) {
    throw createConfigError(
      '"notes.sectionAliases" must be an object: other titles the sections are known by, ' +
        'each with the title of its section'
    )
  }
  const sectionAliases: Record<string, string> = {}
  for (const [alias, section] of Object.entries(aliases)) {
    if (typeof section !== 'string' || !sections.includes(section)) {
      throw createConfigError(
        `"notes.sectionAliases" gives ${JSON.stringify(alias)} the section ${JSON.stringify(section)}, ` +
          `which is not one of the titles of "notes.sections" (${sections.map((title) => `"${title}"`).join(', ')})`
      )
    }
    sectionAliases[alias] = section
  }
  return sectionAliases
}

/**
 * Read a property of the configuration that gives an example of notes.
 *
 * @param notes - The `notes` of the configuration.
 * @param name - Which of the properties to read.
 *
 * @returns The example, or `undefined` when the configuration does not have the property.
 *
 * @throws If what the property gives is not text, or is empty.
 */
const readExampleProperty = (
  notes: Record<string, unknown>,
  name: 'example' | 'majorExample'
): string | undefined => {
  const value = notes[name]
  if (value === undefined) {
    return undefined
  }
  if (typeof value !== 'string' || value.trim() === '') {
    throw createConfigError(
      `"notes.${name}" must be release notes that follow the rules, as text: they are shown ` +
        'when notes do not follow them'
    )
  }
  return value.replaceAll(/\r\n?/gu, '\n')
}

/**
 * Check that an example of the configuration follows the rules it is given with: it is what
 * is shown to someone whose notes are refused.
 *
 * @param name - Which example of the configuration this is.
 * @param example - The example, or `undefined` when the configuration does not have it.
 * @param rules - The rules of the configuration.
 * @param level - The release the example is shown for.
 *
 * @throws If the example does not follow the rules.
 */
const assertExampleFollowsRules = (
  name: 'example' | 'majorExample',
  example: string | undefined,
  rules: NotesRules,
  level: ReleaseLevel
): void => {
  if (example === undefined) {
    return
  }
  const problem = readNotes(
    example.trimEnd(),
    // Without the examples: their items are refused in notes, and are what is checked here.
    { ...rules, example: '', majorExample: undefined },
    { version: 'It', level }
  ).problems.at(0)
  if (problem !== undefined) {
    throw createConfigError(
      `"notes.${name}" does not follow the rules of the same file as the notes of a ${level} release, which it is shown for` +
        `${problem.lineNumber === undefined ? '' : ` (line ${String(problem.lineNumber)}: ${problem.line})`}: ` +
        problem.message
    )
  }
}

/**
 * Read the rules of the release notes of a repository from its `release.config.json`.
 *
 * @param directoryPath - The root directory of the repository.
 *
 * @returns The rules, or `undefined` when the repository has no `release.config.json` or when
 *   that file has no `notes`: they are then not checked.
 *
 * @throws If the file is not a JSON object, if it or its `notes` have something that is not
 *   expected or not in the expected form, if something they forbid is not a regular
 *   expression, or if an example they give does not follow them. The error names what is
 *   wrong.
 */
export const readNotesRules = (directoryPath: string): NotesRules | undefined => {
  const configPath = path.join(directoryPath, CONFIG_FILE_NAME)
  if (!existsSync(configPath)) {
    return undefined
  }
  const content = readFileSync(configPath, 'utf8')
  const config = noThrow((): unknown =>
    JSON.parse(content.startsWith(BYTE_ORDER_MARK) ? content.slice(1) : content)
  )
  if (content.trim() === '') {
    throw createConfigError(
      'the file is empty: give it the rules of the notes, under "notes", or delete it to have none'
    )
  }
  if (isNormalizedError(config)) {
    throw createConfigError(`the file is not valid JSON (${config.message})`)
  }
  if (!isConfigObject(config)) {
    throw createConfigError('the file must be a JSON object, with the rules under "notes"')
  }
  // A key that is not known is refused, here and in the notes: a misspelled one would
  // otherwise turn a rule off without a word.
  const unknownKey = Object.keys(config).find((key) => key !== 'notes')
  if (unknownKey !== undefined) {
    throw createConfigError(`"${unknownKey}" is not a key of the file: the only one is "notes"`)
  }
  const { notes } = config
  if (notes === undefined) {
    return undefined
  }
  if (!isConfigObject(notes)) {
    throw createConfigError('"notes" must be an object')
  }
  const unknownNotesKey = Object.keys(notes).find((key) => !NOTES_KEYS.includes(key))
  if (unknownNotesKey !== undefined) {
    throw createConfigError(
      `"notes.${unknownNotesKey}" is not a key of the notes: these are ` +
        NOTES_KEYS.map((key) => `"${key}"`).join(', ')
    )
  }
  const sections = readSections(notes.sections)
  const example = readExampleProperty(notes, 'example')
  if (example === undefined) {
    throw createConfigError(
      '"notes.example" is missing: release notes that follow the rules, shown when notes do not'
    )
  }
  const majorExample = readExampleProperty(notes, 'majorExample')
  const breakingSection = readSectionProperty(notes, 'breakingSection', sections)
  if (majorExample === undefined && breakingSection !== undefined) {
    throw createConfigError(
      '"notes.majorExample" is missing: with a "breakingSection", the notes of a major release ' +
        'need an example of their own, which has that section'
    )
  }
  const rules = {
    sections,
    breakingSection,
    featureSection: readSectionProperty(notes, 'featureSection', sections),
    forbidden: readForbiddenPatterns(notes.forbidden === undefined ? [] : notes.forbidden),
    example,
    majorExample,
    sectionAliases: readSectionAliases(notes.sectionAliases, sections),
  }
  // The example is shown for the releases that are not major ones, so it is checked as the
  // notes of a patch release, which every one of them accepts.
  assertExampleFollowsRules('example', example, rules, 'patch')
  assertExampleFollowsRules('majorExample', majorExample, rules, 'major')
  return rules
}
