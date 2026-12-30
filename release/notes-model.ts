/**
 * What release notes are, and how they are written into a changelog.
 *
 * Release notes are not Markdown that is copied as it is: Markdown has no text it refuses,
 * and what reads it (GitHub, prettier, a parser) does not agree on all of it. They are a
 * small model instead: sections, each with list items, each with text, code blocks and
 * items of its own. The text of an item has inline code, bold text and links, and nothing
 * else: every other character is text, and is written so that Markdown shows it as it is.
 *
 * The notes a release is given are read into that model (see ./notes-rules.ts), and the
 * Markdown of the changelog is written from it here. What is written has only the few
 * things the model has, in one form, with every character that could mean something else
 * escaped: there is nothing left in it for a reader of Markdown to read in its own way.
 */

/** A part of the text of an item. */
type Inline =
  | {
      /** Text, shown as it is. */
      kind: 'text'
      /** What it says. */
      value: string
    }
  | {
      /** Inline code. */
      kind: 'code'
      /** The code, on one line. */
      value: string
      /** How many line breaks it is written with: Markdown shows each as a space. */
      lineBreakCount: number
      /** Where it starts in the text it was read from, at the first of its backticks. */
      start: number
      /** Where it ends in that text, after the last of its backticks. */
      end: number
    }
  | {
      /** Bold text. */
      kind: 'bold'
      /** What is bold. */
      content: Inline[]
    }
  | {
      /** An address written as it is, which is a link to itself. */
      kind: 'url'
      /** The address. */
      value: string
    }
  | {
      /** A link. */
      kind: 'link'
      /** The text of the link. */
      content: Inline[]
      /** Where it leads. */
      url: string
    }

/** A part of a list item. */
type Part =
  | {
      /** A paragraph of text. */
      kind: 'text'
      /** Its lines, without the spaces around them. */
      lines: string[]
    }
  | {
      /** A code block. */
      kind: 'code'
      /** The name of its language, or an empty string. */
      language: string
      /** Its lines, without the indentation of the block. */
      lines: string[]
      /**
       * Which of its empty lines are written with the indentation of the block, by their place
       * in the lines: prettier writes those inside a string or a comment of the code that way.
       */
      paddedLines?: number[]
    }
  | {
      /** The items under the item. */
      kind: 'list'
      /** Those items. */
      items: Item[]
    }

/** A list item. */
export type Item = {
  /** What it has: text first, then text, code blocks and items in any order. */
  parts: Part[]
}

/** A section of release notes. */
export type Section = {
  /** Its title, or an empty string for items that are under no heading. */
  title: string
  /** Its items. */
  items: Item[]
}

/** Release notes. */
export type Notes = {
  /** Their sections, in order. */
  sections: Section[]
}

/** Matches a character that is punctuation for Markdown, in any script. */
const REGEX_PUNCTUATION = /[\p{P}\p{S}]/u

/**
 * Matches a character every reader of Markdown takes for punctuation: the ASCII ones, and the
 * marks of ordinary prose (quotation marks, dashes, the ellipsis, those of CJK text). They do
 * not agree on symbols ("©", "→"), nor on the punctuation Unicode added over the years, which
 * the table of an older reader does not have.
 */
const REGEX_SURE_PUNCTUATION =
  /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~\u{A1}\u{A7}\u{AB}\u{B6}\u{B7}\u{BB}\u{BF}\u{2010}-\u{2027}\u{2030}-\u{2043}\u{3001}-\u{3003}\u{3008}-\u{3011}]/u

/** Matches a character of a word, in any script. */
const REGEX_WORD_CHARACTER = /[\p{L}\p{N}]/u

/** Matches a space of any kind: what any reader of Markdown could take for one. */
const REGEX_SPACE = /\s/u

/** Matches what every reader of Markdown takes for a space. */
const REGEX_MARKDOWN_SPACE = /[\t\n\f\r\p{Zs}]/u

/**
 * Matches where a link leads, at a given place: an address without what would end it or
 * need escaping (spaces, angle and square brackets, backslashes), whose round brackets go
 * by pairs, then the bracket that closes it.
 */
const REGEX_LINK_ADDRESS =
  /\((?<url>https?:\/\/(?:[^\s<>()[\]\\]|\((?:[^\s<>()[\]\\]|\([^\s<>()[\]\\]*\))*\))+)\)/iuy

/**
 * Matches an address written as it is, at a given place, or the start of one. GitHub makes a
 * link of what starts so ("http://", "https://", "ftp://"), and takes it from the text
 * before anything is escaped in it, up to the next space or angle bracket: a backslash written there
 * to escape what follows would be part of the address, and escape nothing. None is ever
 * left as text: it is written as a link, which ends where it says.
 */
const REGEX_ADDRESS = /(?:https?|ftp):\/\/[^\s<>[\]`]*/iuy

/**
 * Matches an address between angle brackets, at a given place: how one is written. It has
 * no backtick, like an address written as it is: code is the same wherever text is read.
 */
const REGEX_BRACKETED_ADDRESS = /<(?<url>(?:https?|ftp):\/\/[^\s<>`]*)>/iuy

/**
 * Matches what starts with "www.", at a given place: GitHub makes a link of it in the same
 * way as of an address (see {@link REGEX_ADDRESS}).
 */
const REGEX_WWW_ADDRESS = /www\.[^\s<>[\]`\\]*/iuy

/** Matches a character written as HTML writes it, at the end of a text. */
const REGEX_ENTITY_END = /&(?:#\d+|#x[\da-f]+|[a-z][\da-z]*);$/iu

/** Matches a character that ends a sentence or a clause after an address, not the address. */
const REGEX_ADDRESS_ENDING = /^[!"'*,.:;?_~]$/u

/** Matches the characters that are always escaped in text: what Markdown, or GitHub, reads. */
const REGEX_ESCAPED_CHARACTER = /[\\`*[\]<&|~$]/u

/** Matches the characters that are escaped where they start a line. */
const REGEX_ESCAPED_LINE_START = /[#>+=:-]/u

/** Matches the number of an ordered list item at the start of a line, before its mark. */
const REGEX_ORDERED_MARKER = /^\d+(?=[.)])/u

/**
 * The places where bold text, or the text of a link, is known not to open: those a reading
 * that found nothing to close it went through. From such a place, reading goes on exactly as
 * that reading did (the same text, read in the same way), and ends as it did: it is not done
 * again. Without this, text with many asterisks and brackets that open nothing would be read
 * again from each of them. A place that was only inside something else in that reading (an
 * address, code, a link) is not remembered: from there, the text may be read in another way.
 */
type InlineMemo = {
  /** Where bold text does not open: outside the text of a link, and in it. */
  failedBold: [Set<number>, Set<number>]
  /** Where a link does not open: outside bold text, and in it. */
  failedLink: [Set<number>, Set<number>]
}

/** What the text being read is in, which decides the mark that closes it. */
type InlineEnclosure = {
  /** Whether it is bold text, which two asterisks close. */
  isInBold: boolean
  /** Whether it is the text of a link, which a bracket closes. */
  isInLink: boolean
}

/** What reading text up to a closing mark gives. */
type InlineReading = {
  /** What was read. */
  inlines: Inline[]
  /** Where reading stopped: at the closing mark, or at the end of the text. */
  end: number
  /** The mark reading stopped at, or `undefined` at the end of the text. */
  closedBy: 'bold' | 'link' | undefined
}

/**
 * Check whether a character is one of a word, when there is one.
 *
 * @param character - The character, or `undefined` before the start or after the end.
 *
 * @returns `true` if there is a character and it is a letter or a digit, in any script.
 */
const isWordCharacter = (character: string | undefined): boolean =>
  character !== undefined && REGEX_WORD_CHARACTER.test(character)

/**
 * Read the character at a place, whole: one outside the basic plane of Unicode is written
 * with two units, and is punctuation or a letter as a whole only.
 *
 * @param text - The text to read from.
 * @param index - Where the character starts.
 *
 * @returns The character, or `undefined` after the end of the text.
 */
const readCharacterAt = (text: string, index: number): string | undefined => {
  const codePoint = text.codePointAt(index)
  return codePoint === undefined ? undefined : String.fromCodePoint(codePoint)
}

/**
 * Read the character that ends before a place, whole (see {@link readCharacterAt}).
 *
 * @param text - The text to read from.
 * @param index - Where the character ends.
 *
 * @returns The character, or `undefined` at the start of the text.
 */
const readCharacterBefore = (text: string, index: number): string | undefined => {
  if (index <= 0) {
    return undefined
  }
  // The second unit of a pair: the character starts one unit earlier.
  const pair = index >= 2 ? readCharacterAt(text, index - 2) : undefined
  return pair?.length === 2 ? pair : text.charAt(index - 1)
}

/**
 * Check whether the two asterisks at a place open bold text for every reader of Markdown.
 * They do not all agree on what punctuation is (a sign such as "©" or "→" is one for some),
 * so the asterisks only open bold text where that does not matter: before a character of a
 * word, or after a space, after what all of them take for punctuation, or at the start.
 *
 * @param text - The text the asterisks are in.
 * @param index - Where the asterisks are.
 * @param isBeforeAddress - Whether an address follows them, which is written after an angle bracket.
 *
 * @returns `true` if what follows them is not a space, and is no punctuation unless they
 *   come first, after a space or after punctuation.
 */
const canOpenBold = (text: string, index: number, isBeforeAddress: boolean): boolean => {
  const before = readCharacterBefore(text, index)
  const after = readCharacterAt(text, index + 2)
  return (
    after !== undefined &&
    // Asterisks next to others are read in more than one way: they are text.
    before !== '*' &&
    !REGEX_SPACE.test(after) &&
    ((!REGEX_PUNCTUATION.test(after) && !isBeforeAddress) ||
      before === undefined ||
      REGEX_MARKDOWN_SPACE.test(before) ||
      REGEX_SURE_PUNCTUATION.test(before))
  )
}

/**
 * Check whether the two asterisks at a place close bold text for every reader of Markdown
 * (see {@link canOpenBold}).
 *
 * @param text - The text the asterisks are in.
 * @param index - Where the asterisks are.
 * @param isAfterAddress - Whether they follow an address, which is written before an angle bracket.
 *
 * @returns `true` if what comes before them is not a space, and is no punctuation unless
 *   they come last, before a space or before punctuation.
 */
const canCloseBold = (text: string, index: number, isAfterAddress: boolean): boolean => {
  const before = readCharacterBefore(text, index)
  const after = readCharacterAt(text, index + 2)
  return (
    before !== undefined &&
    after !== '*' &&
    !REGEX_SPACE.test(before) &&
    ((!REGEX_PUNCTUATION.test(before) && !isAfterAddress) ||
      after === undefined ||
      REGEX_MARKDOWN_SPACE.test(after) ||
      REGEX_SURE_PUNCTUATION.test(after))
  )
}

/**
 * Find the backticks that close inline code: as many as open it, no more and no fewer.
 *
 * @param text - The text the code is in.
 * @param start - Where to look from: after the backticks that open the code.
 * @param length - How many backticks open it.
 *
 * @returns Where the closing backticks start, or `-1`.
 */
const findClosingBackticks = (text: string, start: number, length: number): number => {
  let index = text.indexOf('`', start)
  while (index !== -1) {
    let end = index
    while (text.charAt(end) === '`') {
      end++
    }
    if (end - index === length) {
      return index
    }
    index = text.indexOf('`', end)
  }
  return -1
}

/**
 * Put what inline code holds in the form Markdown shows it in: on one line, and without one
 * space on each side when it has one on both, which only separates it from its backticks.
 *
 * @param code - What is between the backticks.
 *
 * @returns What Markdown shows of it.
 */
const cleanInlineCode = (code: string): string => {
  const line = code.replaceAll(/[\t ]*\n[\t ]*/gu, ' ')
  // Only the ordinary space counts: a tab or a space of another kind is part of the code.
  return line.startsWith(' ') && line.endsWith(' ') && /[^ ]/u.test(line) ? line.slice(1, -1) : line
}

/**
 * Take off an address what follows it in a sentence and is not part of it.
 *
 * @param address - An address, with everything up to the next space.
 *
 * @returns The address without the punctuation it ends with, and without a bracket that
 *   closes none of its own.
 */
const trimAddress = (address: string): string => {
  const openingCount = address.split('(').length - 1
  let closingCount = address.split(')').length - 1
  let end = address.length
  while (end > 0) {
    const last = address.charAt(end - 1)
    // The semicolon of a character written as HTML writes it is part of the address: it is
    // refused there, not cut off.
    const isEntityEnd =
      last === ';' && REGEX_ENTITY_END.test(address.slice(Math.max(0, end - 40), end))
    if (last === ')' && closingCount > openingCount) {
      closingCount--
    } else if (isEntityEnd || !REGEX_ADDRESS_ENDING.test(last)) {
      break
    }
    end--
  }
  return address.slice(0, end)
}

/**
 * Read an address written as it is, when there is one at a place.
 *
 * @param text - The text of an item, or of a part of one.
 * @param index - Where to look.
 *
 * @returns The address and how many characters of the text it is written with, or
 *   `undefined`. An address written without brackets ends before the punctuation that
 *   follows it, and before a bracket that closes none of its own.
 */
const readAddress = (text: string, index: number): { url: string; length: number } | undefined => {
  REGEX_BRACKETED_ADDRESS.lastIndex = index
  const bracketed = REGEX_BRACKETED_ADDRESS.exec(text)
  if (bracketed?.groups !== undefined) {
    return { url: bracketed.groups.url, length: bracketed[0].length }
  }
  REGEX_ADDRESS.lastIndex = index
  const found = REGEX_ADDRESS.exec(text)?.[0]
  const url = found === undefined ? undefined : trimAddress(found)
  return url === undefined ? undefined : { url, length: url.length }
}

/**
 * Read what starts with "www." at a place, when something does: GitHub makes a link of it.
 *
 * @param text - The text of an item, or of a part of one.
 * @param index - Where to look.
 *
 * @returns What GitHub would take for an address, without the punctuation that follows it,
 *   or `undefined` when nothing starts with "www." there or when it is the end of a word.
 */
const readWwwAddress = (text: string, index: number): string | undefined => {
  if (isWordCharacter(readCharacterBefore(text, index))) {
    return undefined
  }
  REGEX_WWW_ADDRESS.lastIndex = index
  const found = REGEX_WWW_ADDRESS.exec(text)?.[0]
  const address = found === undefined ? undefined : trimAddress(found)
  // "www." itself is kept whole: its dot is not what follows an address.
  return address === undefined || address.length >= 4 ? address : found?.slice(0, 4)
}

/**
 * Read text from a place up to the mark that closes what it is in, or to its end.
 *
 * @param text - The text of an item, or of a part of one.
 * @param start - Where to read from.
 * @param enclosure - What the text read is in: bold text, the text of a link, both or neither.
 * @param memo - Where tries to open bold text or a link are known to fail.
 *
 * @returns What was read, where reading stopped, and at which mark.
 */
const readInlineFrom = (
  text: string,
  start: number,
  enclosure: InlineEnclosure,
  memo: InlineMemo
): InlineReading => {
  const { isInBold, isInLink } = enclosure
  const inlines: Inline[] = []
  let literal = ''
  /** Put the text read so far, if any, with what was read. */
  const flushLiteral = (): void => {
    if (literal === '') {
      return
    }

    inlines.push({ kind: 'text', value: literal })
    literal = ''
  }
  // The asterisks that did not close the bold text being read, and the brackets met in the
  // text of the link being read: where reading from them would go on as this one does.
  const passedAsterisks: number[] = []
  const passedBrackets: number[] = []
  /**
   * End this reading, and remember the places it went through where nothing opens.
   *
   * @param end - Where reading stopped.
   * @param closedBy - The mark it stopped at, or `undefined` at the end of the text.
   *
   * @returns What was read.
   */
  const finish = (end: number, closedBy: InlineReading['closedBy']): InlineReading => {
    flushLiteral()
    if (closedBy !== 'bold') {
      // No asterisks close bold text from here on: none do from those passed either.
      for (const passed of passedAsterisks) {
        memo.failedBold[isInLink ? 1 : 0].add(passed)
      }
    }
    REGEX_LINK_ADDRESS.lastIndex = end + 1
    if (closedBy !== 'link' || !REGEX_LINK_ADDRESS.test(text)) {
      // No bracket closes the text of a link here with an address after it: none does for
      // the brackets passed either.
      for (const passed of passedBrackets) {
        memo.failedLink[isInBold ? 1 : 0].add(passed)
      }
    }
    return { inlines, end, closedBy }
  }
  let index = start
  while (index < text.length) {
    const character = text.charAt(index)
    // After an address or a link, the asterisks follow a bracket in what is written.
    const isAfterAddress = literal === '' && ['url', 'link'].includes(inlines.at(-1)?.kind ?? '')
    if (isInBold && text.startsWith('**', index)) {
      if (canCloseBold(text, index, isAfterAddress)) {
        return finish(index, 'bold')
      }
      passedAsterisks.push(index)
    }
    if (isInLink && character === ']') {
      return finish(index, 'link')
    }
    // The text of a link has no link of its own: an address is text there.
    const address = !isInLink && /[<fh]/iu.test(character) ? readAddress(text, index) : undefined
    const wwwAddress = !isInLink && /w/iu.test(character) ? readWwwAddress(text, index) : undefined
    if (address !== undefined) {
      flushLiteral()
      inlines.push({ kind: 'url', value: address.url })
      index += address.length
    } else if (wwwAddress !== undefined) {
      // A link with the address GitHub would give it.
      flushLiteral()
      inlines.push({
        kind: 'link',
        content: [{ kind: 'text', value: wwwAddress }],
        url: `https://${wwwAddress}`,
      })
      index += wwwAddress.length
    } else if (character === '`') {
      let end = index
      while (text.charAt(end) === '`') {
        end++
      }
      const closingIndex = findClosingBackticks(text, end, end - index)
      if (closingIndex === -1) {
        // Backticks that open nothing are text.
        literal += text.slice(index, end)
        index = end
      } else {
        flushLiteral()
        const code = text.slice(end, closingIndex)
        inlines.push({
          kind: 'code',
          value: cleanInlineCode(code),
          lineBreakCount: code.split('\n').length - 1,
          start: index,
          end: closingIndex + (end - index),
        })
        index = closingIndex + (end - index)
      }
    } else if (
      !isInBold &&
      text.startsWith('**', index) &&
      !memo.failedBold[isInLink ? 1 : 0].has(index) &&
      canOpenBold(
        text,
        index,
        !isInLink &&
          (readAddress(text, index + 2) !== undefined ||
            readWwwAddress(text, index + 2) !== undefined)
      )
    ) {
      const bold = readInlineFrom(text, index + 2, { isInBold: true, isInLink }, memo)
      if (bold.closedBy === 'bold' && bold.inlines.length > 0) {
        flushLiteral()
        inlines.push({ kind: 'bold', content: bold.inlines })
        index = bold.end + 2
      } else {
        literal += '**'
        index += 2
      }
    } else if (
      !isInLink &&
      character === '[' &&
      !literal.endsWith('!') &&
      !memo.failedLink[isInBold ? 1 : 0].has(index)
    ) {
      const link = readInlineFrom(text, index + 1, { isInBold, isInLink: true }, memo)
      REGEX_LINK_ADDRESS.lastIndex = link.end + 1
      const linkAddress =
        link.closedBy === 'link' ? REGEX_LINK_ADDRESS.exec(text)?.groups?.url : undefined
      // A link says something: its text is not made of spaces only.
      const hasText = link.inlines.some(
        (inline) => inline.kind !== 'text' || inline.value.trim() !== ''
      )
      const url = hasText ? linkAddress : undefined
      if (url === undefined) {
        // A bracket that opens no link is text.
        literal += '['
        index++
      } else {
        flushLiteral()
        inlines.push({ kind: 'link', content: link.inlines, url })
        index = REGEX_LINK_ADDRESS.lastIndex
      }
    } else {
      if (isInLink && character === '[') {
        passedBrackets.push(index)
      }
      literal += character
      index++
    }
  }
  return finish(index, undefined)
}

/**
 * Read the text of an item: its inline code, its bold text and its links. Everything else is
 * text, whatever Markdown would make of it.
 *
 * @param text - The text, whose lines can be several.
 *
 * @returns What it is made of, in order.
 */
const readInline = (text: string): Inline[] =>
  readInlineFrom(
    text,
    0,
    { isInBold: false, isInLink: false },
    { failedBold: [new Set(), new Set()], failedLink: [new Set(), new Set()] }
  ).inlines

/**
 * Find the addresses the text of an item has: those written as they are, and those links
 * lead to.
 *
 * @param text - The text of an item, or of a part of one.
 *
 * @returns The addresses, in order.
 */
export const findAddresses = (text: string): string[] => {
  /**
   * Collect the addresses of what a text is made of.
   *
   * @param inlines - What the text, or a part of it, is made of.
   *
   * @returns The addresses, in order.
   */
  const collect = (inlines: Inline[]): string[] =>
    inlines.flatMap((inline) => {
      if (inline.kind === 'url') {
        return inline.value
      }
      if (inline.kind === 'link') {
        return [...collect(inline.content), inline.url]
      }
      return inline.kind === 'bold' ? collect(inline.content) : []
    })
  return collect(readInline(text))
}

/**
 * Take the inline code out of a text: what is left is what it says. The code is what the
 * release writes as code: a backtick in the address of a link opens none.
 *
 * @param text - A text of an item, whose lines can be several, or a line of one.
 *
 * @returns The text without its code and the backticks around it. It has the lines of the
 *   text: of code that runs over several lines, the line breaks are left.
 */
export const removeInlineCode = (text: string): string => {
  /**
   * Find where the code is in what a text is made of.
   *
   * @param inlines - What the text, or a part of it, is made of.
   *
   * @returns Where each code starts and ends in the text, in order.
   */
  const collect = (inlines: Inline[]): { start: number; end: number }[] =>
    inlines.flatMap((inline) => {
      if (inline.kind === 'code') {
        return { start: inline.start, end: inline.end }
      }
      return inline.kind === 'bold' || inline.kind === 'link' ? collect(inline.content) : []
    })
  let rest = ''
  let index = 0
  const codes = collect(readInline(text))
  for (const { start, end } of codes) {
    rest += text.slice(index, start) + text.slice(start, end).replaceAll(/[^\n]/gu, '')
    index = end
  }
  return rest + text.slice(index)
}

/**
 * Collect the text that lines have outside their code, in order.
 *
 * @param inlines - What the lines are made of.
 *
 * @returns The text of the lines, of their bold parts and of their links, with a character
 *   no check reads where something else was. It has the line breaks of what was read:
 *   code that runs over several lines leaves that character on each of them.
 */
const collectText = (inlines: Inline[]): string =>
  inlines
    .map((inline) => {
      if (inline.kind === 'text') {
        return inline.value
      }
      if (inline.kind === 'bold' || inline.kind === 'link') {
        return collectText(inline.content)
      }
      const placeholder = String.fromCodePoint(0xff_fc)
      return inline.kind === 'code'
        ? Array.from({ length: inline.lineBreakCount + 1 }, () => placeholder).join('\n')
        : placeholder
    })
    .join('')

/** What reads as Markdown in the text of release notes, with what is said of it. */
const LOOKALIKES: { pattern: RegExp; describe: (found: string) => string }[] = [
  {
    pattern: /\*\*/u,
    describe: () => 'two asterisks that open or close no bold text ("**"): they will show',
  },
  {
    pattern:
      /(?<![\p{L}\p{N}*\\])\*[^\s*](?:[^*]{0,300}[^\s*])?\*(?![\p{L}\p{N}*])|(?<![\p{L}\p{N}_\\])_[^\s_](?:[^_]{0,300}[^\s_])?_(?![\p{L}\p{N}_])/u,
    describe: (found) => `italics (${found}): the notes have none, and the marks will show`,
  },
  {
    pattern: /(?<![\p{L}\p{N}_\\])__[^\s_]{1,100}\s[^_]{0,300}[^\s_]__(?![\p{L}\p{N}_])/u,
    describe: (found) =>
      `bold text written with underscores (${found}): the marks will show, write it between two asterisks on each side`,
  },
  {
    pattern: /\[[^\]]{1,300}\]\([^\s)]{0,2000}\s+["']/u,
    describe: () =>
      'a link with a title ([text](address "title")): the notes have none, and it will show as text. Leave the title out',
  },
  { pattern: /<!--/u, describe: () => 'an HTML comment ("<!--"): it will show, as text' },
  {
    pattern: /(?<![\p{L}\p{N}])<\/?[a-z][\w-]{0,50}(?:\s[^<>]{0,300})?\/?>/iu,
    describe: (found) => `an HTML tag (${found}): it will show, as text`,
  },
  { pattern: /^>/u, describe: () => 'a quote (">"): the notes have none, and the mark will show' },
  {
    pattern: /^\[[ x]\]\s/iu,
    describe: (found) =>
      `a box to tick (${found.trim()}): the notes have none, and it will show as text`,
  },
  {
    pattern: /&(?:#\d+|#x[\da-f]+|[a-z][\da-z]*);/iu,
    describe: (found) =>
      `a character written as HTML writes it (${found}): it will show as it is typed, write the character itself`,
  },
  {
    pattern: /^\d+[.)](?=\s)/u,
    describe: (found) =>
      `a number and a mark at the start of the line (${found}): the notes have no numbered list, and it is written as text`,
  },
  {
    pattern: /!\[[^\]]{0,300}\]\(/u,
    describe: () =>
      'an image ("![…](…)"): the notes have none, and it will show as text, with its address as a link',
  },
  {
    pattern: /\[\^[^\]\s]{1,100}\]/u,
    describe: (found) => `a footnote (${found}): the notes have none, and it will show as text`,
  },
  {
    pattern: /\[[^\]]{1,300}\]\[[^\]]{0,300}\]|^\[(?!\^)[^\]]{1,300}\]:/u,
    describe: (found) =>
      `a link by reference (${found}): it will show as text. Write a link [text](https://…), and code in backticks`,
  },
  {
    pattern: /(?<!!)\[[^\]]{1,300}\]\((?!https?:\/\/)[^\s)\u{FFFC}]{0,2000}\)/u,
    describe: (found) =>
      `a link without a full address (${found}): it will show as text. Write the address in full, starting with "https://": only that leads to the same place from the changelog and from the release`,
  },
  {
    pattern: /(?<!!)\[[^\]]{1,300}\]\(\u{FFFC}[^\s)]/u,
    describe: () =>
      'a link whose address has a square bracket, a backslash or brackets three deep: it will show as text. Write such a character as an address has it ("%5B" for "[", "%5D" for "]")',
  },
  {
    pattern: /~~\S[^~]{0,300}~~/u,
    describe: (found) => `struck text (${found}): the notes have none, and the marks will show`,
  },
  {
    pattern: /\\[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/u,
    describe: (found) => `a backslash (${found}): it will show, since nothing needs one`,
  },
]

/**
 * Find what a text has that reads as Markdown the notes do not have: it is written as
 * text, which whoever wrote it may not expect. The text is read whole, as the release
 * writes it: bold text, a link or code can start on a line and end on another.
 *
 * @param lines - The lines of a text of an item.
 *
 * @returns What was found, in the order of the lines: each with the place of its line in
 *   the text (0 for the first one) and what will show. Empty for most texts.
 */
export const findLookalikes = (lines: string[]): { offset: number; message: string }[] =>
  collectText(readInline(lines.join('\n')))
    .split('\n')
    .flatMap((text, offset) =>
      LOOKALIKES.flatMap(({ pattern, describe }) => {
        const found = pattern.exec(text)?.[0]
        // Where the text had code or an address, the notice has an ellipsis.
        return found === undefined
          ? []
          : { offset, message: describe(found.replaceAll(String.fromCodePoint(0xff_fc), '…')) }
      })
    )

/**
 * Write a line of text so that Markdown shows it as it is.
 *
 * @param line - A line of text, without what it has of code, bold text and links.
 * @param isAtLineStart - Whether the text starts a line of the item.
 *
 * @returns The line, with a backslash before every character Markdown or GitHub would read
 *   as something else there.
 */
const renderTextLine = (line: string, isAtLineStart: boolean): string => {
  // One space for each run of them, as prettier writes text.
  const characters: string[] = line.replaceAll(/[\t ]+/gu, ' ').match(/./gsu) ?? []
  // The number that would start an ordered list item: the mark after it is what is escaped.
  const markIndex = isAtLineStart ? (REGEX_ORDERED_MARKER.exec(line)?.[0].length ?? -1) : -1
  return characters
    .map((character, index) => {
      // An underscore inside a word is one for Markdown too.
      const isInWord =
        index > 0 &&
        isWordCharacter(characters.at(index - 1)) &&
        isWordCharacter(characters.at(index + 1))
      const isEscaped =
        REGEX_ESCAPED_CHARACTER.test(character) ||
        (character === '_' && !isInWord) ||
        (isAtLineStart && index === 0 && REGEX_ESCAPED_LINE_START.test(character)) ||
        index === markIndex
      // A backslash before an asterisk or an underscore is written as the character it is,
      // by its number: prettier counts backslashes in its own way in front of those two.
      if (character === '\\' && /[*_]/u.test(characters.at(index + 1) ?? '')) {
        return '&#92;'
      }
      return isEscaped ? `\\${character}` : character
    })
    .join('')
}

/**
 * Write text so that Markdown shows it as it is.
 *
 * @param text - The text, whose lines can be several.
 * @param isAtLineStart - Whether the text starts a line of the item.
 *
 * @returns The text, each line written by {@link renderTextLine}.
 */
const renderText = (text: string, isAtLineStart: boolean): string =>
  text
    .split('\n')
    .map((line, index) => renderTextLine(line, index > 0 || isAtLineStart))
    .join('\n')

/**
 * Write inline code.
 *
 * @param code - What the code is, as Markdown shows it.
 *
 * @returns The code between backticks: as many as it takes for none of its own to close it,
 *   and a space on each side when it starts or ends with one.
 */
const renderInlineCode = (code: string): string => {
  const runLengths = new Set((code.match(/`+/gu) ?? []).map((run) => run.length))
  let length = 1
  while (runLengths.has(length)) {
    length++
  }
  const marks = '`'.repeat(length)
  // A space on each side, which Markdown takes out: where the code starts or ends with a
  // backtick, and where it has a space of its own on both sides.
  const hasSpaces = code.startsWith(' ') && code.endsWith(' ') && /[^ ]/u.test(code)
  const padding = hasSpaces || code.startsWith('`') || code.endsWith('`') ? ' ' : ''
  return `${marks}${padding}${code}${padding}${marks}`
}

/**
 * Write the text of an item.
 *
 * @param inlines - What the text is made of.
 * @param isAtLineStart - Whether it starts a line of the item.
 *
 * @returns Its Markdown.
 */
const renderInlines = (inlines: Inline[], isAtLineStart: boolean): string => {
  let rendered = ''
  for (const [index, inline] of inlines.entries()) {
    const isLineStart = rendered === '' ? isAtLineStart : rendered.endsWith('\n')
    switch (inline.kind) {
      case 'text': {
        const text = renderText(inline.value, isLineStart)
        // An exclamation mark right before a link would make an image of it.
        rendered +=
          text.endsWith('!') && inlines.at(index + 1)?.kind === 'link'
            ? String.raw`${text.slice(0, -1)}\!`
            : text
        break
      }
      case 'code': {
        rendered += renderInlineCode(inline.value)
        break
      }
      case 'url': {
        rendered += `<${inline.value}>`
        break
      }
      case 'bold': {
        rendered += `**${renderInlines(inline.content, false)}**`
        break
      }
      case 'link': {
        // An address that has brackets is written between angle brackets, as prettier has it.
        const address = /[()]/u.test(inline.url) ? `<${inline.url}>` : inline.url
        rendered += `[${renderInlines(inline.content, false)}](${address})`
        break
      }
    }
  }
  return rendered
}

/** A code block as prettier wrote it. */
type FormattedCodeBlock = {
  /** Its lines, without the indentation of the block. */
  lines: string[]
  /** Which of its empty lines prettier wrote with the indentation of the block. */
  paddedLines: number[]
}

/**
 * Write a code block.
 *
 * @param block - Its language, its lines, and which of its empty lines are indented.
 * @param indentation - The spaces before each of its lines.
 *
 * @returns Its lines between two lines of backticks: more of them than any line of the code
 *   has in a row, so that none can close the block. An empty line has no indentation, unless
 *   prettier writes it with one.
 */
const renderCodeBlock = (block: Extract<Part, { kind: 'code' }>, indentation: string): string[] => {
  const longestRun = Math.max(
    0,
    ...block.lines.flatMap((line) => (line.match(/`+/gu) ?? []).map((run) => run.length))
  )
  const marks = '`'.repeat(Math.max(3, longestRun + 1))
  const paddedLines = new Set(block.paddedLines)
  return [
    `${indentation}${marks}${block.language}`,
    ...block.lines.map((line, index) =>
      line === '' && !paddedLines.has(index) ? '' : `${indentation}${line}`
    ),
    `${indentation}${marks}`,
  ]
}

/**
 * Check whether an item has blank lines between its parts: one that has more than its text
 * and the items under it.
 *
 * @param item - An item of a list.
 *
 * @returns `true` if its parts are written with a blank line between them.
 */
const isLooseItem = (item: Item): boolean =>
  item.parts.slice(1).some((part, index) => index > 0 || part.kind !== 'list')

/**
 * Write the items of a list.
 *
 * @param items - What the list has, in order.
 * @param indentation - The spaces before each of its lines: none for the list of a section.
 *
 * @returns The lines of the list.
 */
const renderItems = (items: Item[], indentation: string): string[] => {
  const lines: string[] = []
  // What an item has is under its text, two spaces further than its mark.
  const contentIndentation = `${indentation}  `
  for (const [index, item] of items.entries()) {
    const isLoose = isLooseItem(item)
    const itemLines: string[] = []
    for (const [partIndex, part] of item.parts.entries()) {
      if (isLoose && partIndex > 0) {
        itemLines.push('')
      }
      if (part.kind === 'text') {
        const inlines = readInline(part.lines.join('\n'))
        itemLines.push(
          ...renderInlines(inlines, true)
            .split('\n')
            .map((line) => (line === '' ? '' : `${contentIndentation}${line}`))
        )
      } else if (part.kind === 'code') {
        itemLines.push(...renderCodeBlock(part, contentIndentation))
      } else {
        itemLines.push(...renderItems(part.items, contentIndentation))
      }
    }
    // The first line of an item is its text, after its mark.
    const [firstLine = '', ...otherLines] = itemLines
    lines.push(`${indentation}- ${firstLine.slice(contentIndentation.length)}`, ...otherLines)
    if (isLoose && index < items.length - 1) {
      lines.push('')
    }
  }
  return lines
}

/**
 * Matches the line that opens a code block in an entry this module wrote. It has nothing after
 * its marks but the name of a language: a line of text that starts with inline code has other
 * backticks.
 */
const REGEX_WRITTEN_CODE_OPENING = /^(?<indentation> *)(?<marks>`{3,})[^`]*$/u

/**
 * Check whether a line of what this module wrote is in a code block.
 *
 * @param lines - Lines this module wrote, from a line that is in no code block.
 * @param index - The place of one of them.
 *
 * @returns `true` if that line is the code of a block, or one of the two lines of marks
 *   around it.
 */
export const isCodeBlockLine = (lines: string[], index: number): boolean => {
  // The line that closes the block a line is in.
  let closing: string | undefined
  for (const [lineIndex, line] of lines.entries()) {
    const wasOpen = closing !== undefined
    if (closing === undefined) {
      const opening = REGEX_WRITTEN_CODE_OPENING.exec(line)?.groups
      closing = opening === undefined ? undefined : `${opening.indentation}${opening.marks}`
    } else if (line === closing) {
      closing = undefined
    }
    if (lineIndex === index) {
      return wasOpen || closing !== undefined
    }
  }
  return false
}

/**
 * Read the code blocks of an entry this module wrote, after prettier formatted it: prettier
 * formats the code of a block whose language it knows, like the code of the repository.
 *
 * @param entry - The notes of an entry, as {@link renderNotes} wrote them and prettier
 *   formatted them.
 *
 * @returns Each code block, in order: its lines without the indentation of the block, and
 *   which of its empty lines have that indentation and nothing else. prettier writes an empty
 *   line inside a string or a comment of the code that way, and other empty lines with
 *   nothing.
 */
export const readCodeBlocks = (entry: string): FormattedCodeBlock[] => {
  const blocks: FormattedCodeBlock[] = []
  // The block a line is in: the line that closes it, and how far the block is indented.
  let open: (FormattedCodeBlock & { closing: string; indentation: number }) | undefined
  for (const line of entry.split('\n')) {
    const opening = REGEX_WRITTEN_CODE_OPENING.exec(line)?.groups
    if (open === undefined) {
      if (opening !== undefined) {
        open = {
          closing: `${opening.indentation}${opening.marks}`,
          indentation: opening.indentation.length,
          lines: [],
          paddedLines: [],
        }
      }
    } else if (line === open.closing) {
      blocks.push({ lines: open.lines, paddedLines: open.paddedLines })
      open = undefined
    } else {
      if (line !== '' && line === ' '.repeat(open.indentation)) {
        open.paddedLines.push(open.lines.length)
      }
      open.lines.push(line.slice(open.indentation))
    }
  }
  return blocks
}

/**
 * Give the code blocks of release notes other lines: those prettier wrote for them.
 *
 * @param notes - What was read from the notes a release was given.
 * @param blocks - Each of their code blocks as prettier wrote it, in order.
 *
 * @returns The notes with the code of these blocks, or `undefined` when the notes do not have
 *   as many code blocks as were given.
 */
export const withCodeBlocks = (notes: Notes, blocks: FormattedCodeBlock[]): Notes | undefined => {
  let count = 0
  /**
   * Give the code blocks of some items their lines.
   *
   * @param items - Items of the notes, at any depth.
   *
   * @returns The items, with the lines of the next code blocks.
   */
  const replaceIn = (items: Item[]): Item[] =>
    items.map((item) => ({
      parts: item.parts.map((part): Part => {
        if (part.kind === 'code') {
          const block = blocks.at(count++)
          return block === undefined ? part : { ...part, ...block }
        }
        return part.kind === 'list' ? { kind: 'list', items: replaceIn(part.items) } : part
      }),
    }))
  const sections = notes.sections.map((section) => ({
    title: section.title,
    items: replaceIn(section.items),
  }))
  return count === blocks.length ? { sections } : undefined
}

/**
 * Write release notes as the Markdown of a changelog entry.
 *
 * @param notes - What was read from the notes a release was given.
 *
 * @returns Their Markdown, without a line break at the end.
 */
export const renderNotes = (notes: Notes): string =>
  notes.sections
    .map((section) =>
      [
        // A title is text like that of an item: an address in it is a link there too.
        ...(section.title === ''
          ? []
          : [
              `### ${renderInlines(readInline(section.title), false).replace(/(?<=^|[\t ])#+$/u, (marks) => marks.replaceAll('#', String.raw`\#`))}`,
              '',
            ]),
        ...renderItems(section.items, ''),
      ].join('\n')
    )
    .join('\n\n')
