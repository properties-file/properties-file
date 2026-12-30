/**
 * Editor tests for PropertiesEditor — insert, update, delete, upsert operations.
 */
import { PropertiesEditor } from '../src/editor'
import { Properties } from '../src/parser'

describe('PropertiesEditor', () => {
  // ─── insert ───────────────────────────────────────────────────────

  it('insert adds property at end', () => {
    const editor = new PropertiesEditor('a = 1')
    editor.insert('b', '2')
    expect(editor.toObject()).toStrictEqual({ a: '1', b: '2' })
    expect(editor.format()).toContain('b')
  })

  it('insert adds before reference key', () => {
    const editor = new PropertiesEditor('a = 1\nc = 3')
    editor.insert('b', '2', { referenceKey: 'c', position: 'before' })
    const result = editor.format()
    expect(result.indexOf('b')).toBeLessThan(result.indexOf('c'))
  })

  it('insert adds after reference key', () => {
    const editor = new PropertiesEditor('a = 1\nc = 3')
    editor.insert('b', '2', { referenceKey: 'a', position: 'after' })
    const result = editor.format()
    expect(result.indexOf('b')).toBeGreaterThan(result.indexOf('a'))
    expect(result.indexOf('b')).toBeLessThan(result.indexOf('c'))
  })

  it('insert with custom separator :', () => {
    const editor = new PropertiesEditor('')
    editor.insert('key', 'value', { separator: ':' })
    expect(editor.format()).toContain(':')
  })

  it('insert with custom separator space', () => {
    const editor = new PropertiesEditor('')
    editor.insert('key', 'value', { separator: ' ' })
    const result = editor.format()
    expect(result).not.toContain('=')
    expect(result).not.toContain(':')
    expect(new Properties(result).toObject()).toStrictEqual({ key: 'value' })
  })

  it('insert with comment', () => {
    const editor = new PropertiesEditor('')
    editor.insert('key', 'value', { comment: 'A comment' })
    const result = editor.format()
    expect(result).toContain('# A comment')
    expect(result).toContain('key')
  })

  it('insert with ! comment delimiter', () => {
    const editor = new PropertiesEditor('')
    editor.insert('key', 'value', { comment: 'A comment', commentDelimiter: '!' })
    expect(editor.format()).toContain('! A comment')
  })

  it('insert with escapeUnicode', () => {
    const editor = new PropertiesEditor('')
    editor.insert('\u{FC}', '\u{FC}', { escapeUnicode: true })
    const result = editor.format()
    expect(result.toLowerCase()).toContain(String.raw`\u00fc`)
  })

  it('insert appends at end when referenceKey not found', () => {
    const editor = new PropertiesEditor('a = 1')
    editor.insert('b', '2', { referenceKey: 'missing' })
    expect(editor.toObject()).toStrictEqual({ a: '1', b: '2' })
  })

  // ─── insertComment ────────────────────────────────────────────────

  it('insertComment adds a comment at end', () => {
    const editor = new PropertiesEditor('key = value')
    editor.insertComment('A comment')
    expect(editor.format()).toContain('# A comment')
  })

  it('insertComment with multi-line string creates multiple CommentNodes', () => {
    const editor = new PropertiesEditor('key = value')
    editor.insertComment('Line 1\nLine 2\nLine 3')
    const comments = editor.getComments()
    expect(comments.length).toBeGreaterThanOrEqual(3)
  })

  it('insertComment with referenceKey before', () => {
    const editor = new PropertiesEditor('a = 1\nb = 2')
    editor.insertComment('Before b', { referenceKey: 'b', position: 'before' })
    const result = editor.format()
    expect(result.indexOf('Before b')).toBeLessThan(result.indexOf('b = 2'))
  })

  it('insertComment with referenceKey after', () => {
    const editor = new PropertiesEditor('a = 1\nb = 2')
    editor.insertComment('After a', { referenceKey: 'a', position: 'after' })
    const result = editor.format()
    expect(result.indexOf('After a')).toBeGreaterThan(result.indexOf('a = 1'))
    expect(result.indexOf('After a')).toBeLessThan(result.indexOf('b = 2'))
  })

  it('insertComment with ! delimiter', () => {
    const editor = new PropertiesEditor('key = value')
    editor.insertComment('A comment', { commentDelimiter: '!' })
    expect(editor.format()).toContain('! A comment')
  })

  it('insertComment with blank lines in multi-line text', () => {
    const editor = new PropertiesEditor('key = value')
    editor.insertComment('Line 1\n\nLine 2')
    const comments = editor.getComments()
    const blanks = editor.getBlankLines()
    expect(comments).toHaveLength(2)
    expect(blanks).toHaveLength(1)
    const result = editor.format()
    expect(result).toContain('# Line 1\n\n# Line 2')
  })

  // ─── insertBlankLine ──────────────────────────────────────────────

  it('insertBlankLine adds a blank line at end', () => {
    const editor = new PropertiesEditor('a = 1')
    editor.insertBlankLine()
    expect(editor.getBlankLines()).toHaveLength(1)
    expect(editor.format()).toBe('a = 1\n')
  })

  it('insertBlankLine before a reference key', () => {
    const editor = new PropertiesEditor('a = 1\nb = 2')
    editor.insertBlankLine({ referenceKey: 'b', position: 'before' })
    expect(editor.format()).toBe('a = 1\n\nb = 2')
  })

  it('insertBlankLine after a reference key', () => {
    const editor = new PropertiesEditor('a = 1\nb = 2')
    editor.insertBlankLine({ referenceKey: 'a', position: 'after' })
    expect(editor.format()).toBe('a = 1\n\nb = 2')
  })

  it('insertBlankLine appends when referenceKey not found', () => {
    const editor = new PropertiesEditor('a = 1')
    editor.insertBlankLine({ referenceKey: 'missing' })
    expect(editor.getBlankLines()).toHaveLength(1)
  })

  it('insertComment appends at end when referenceKey not found', () => {
    const editor = new PropertiesEditor('a = 1')
    editor.insertComment('comment', { referenceKey: 'missing' })
    expect(editor.format()).toContain('# comment')
  })

  // An empty string is a valid `.properties` key (`=value`), so it must work as a reference.

  it('insert honors an empty-string reference key', () => {
    const before = new PropertiesEditor('a=1\n=empty\nb=2')
    before.insert('x', '9', { referenceKey: '', position: 'before' })
    expect(before.format()).toBe('a=1\nx = 9\n=empty\nb=2')

    const after = new PropertiesEditor('a=1\n=empty\nb=2')
    after.insert('x', '9', { referenceKey: '' })
    expect(after.format()).toBe('a=1\n=empty\nx = 9\nb=2')
  })

  it('insertComment honors an empty-string reference key', () => {
    const before = new PropertiesEditor('a=1\n=empty\nb=2')
    before.insertComment('note', { referenceKey: '', position: 'before' })
    expect(before.format()).toBe('a=1\n# note\n=empty\nb=2')

    const after = new PropertiesEditor('a=1\n=empty\nb=2')
    after.insertComment('note', { referenceKey: '' })
    expect(after.format()).toBe('a=1\n=empty\n# note\nb=2')
  })

  it('insertBlankLine honors an empty-string reference key', () => {
    const before = new PropertiesEditor('a=1\n=empty\nb=2')
    before.insertBlankLine({ referenceKey: '', position: 'before' })
    expect(before.format()).toBe('a=1\n\n=empty\nb=2')

    const after = new PropertiesEditor('a=1\n=empty\nb=2')
    after.insertBlankLine({ referenceKey: '' })
    expect(after.format()).toBe('a=1\n=empty\n\nb=2')
  })

  // ─── update ───────────────────────────────────────────────────────

  it('update changes value', () => {
    const editor = new PropertiesEditor('key = old')
    editor.update('key', { newValue: 'new' })
    expect(editor.toObject()).toStrictEqual({ key: 'new' })
  })

  it('update changes key (rename)', () => {
    const editor = new PropertiesEditor('old = value')
    editor.update('old', { newKey: 'new' })
    expect(editor.toObject()).toStrictEqual({ new: 'value' })
  })

  it('update changes separator', () => {
    const editor = new PropertiesEditor('key = value')
    editor.update('key', { separator: ':' })
    expect(editor.format()).toContain(':')
    expect(editor.toObject()).toStrictEqual({ key: 'value' })
  })

  it('update with separator space', () => {
    const editor = new PropertiesEditor('key = value')
    editor.update('key', { separator: ' ' })
    const result = editor.format()
    expect(result).not.toContain('=')
    expect(new Properties(result).toObject()).toStrictEqual({ key: 'value' })
  })

  it('update with newComment replaces leading comment nodes', () => {
    const editor = new PropertiesEditor('# old comment\nkey = value')
    editor.update('key', { newComment: 'new comment' })
    const result = editor.format()
    expect(result).toContain('# new comment')
    expect(result).not.toContain('old comment')
  })

  it('update with newComment when property has leading comments adjacent to another property', () => {
    const editor = new PropertiesEditor('a = 1\n# old\nb = 2')
    editor.update('b', { newComment: 'new' })
    const result = editor.format()
    expect(result).toContain('# new')
    expect(result).not.toContain('# old')
  })

  it('update with empty options preserves property', () => {
    const editor = new PropertiesEditor('key = value')
    editor.update('key', {})
    expect(editor.format()).toBe('key = value')
  })

  it.each(['a=1', 'a : 1', 'a= 1', 'a :1', 'a 1', 'a\t1', 'a'])(
    'update keeps the separator of `%s` as it is written when it changes the key or nothing',
    (content) => {
      const unchanged = new PropertiesEditor(content)
      unchanged.update('a', {})
      expect(unchanged.format()).toBe(content)

      const renamed = new PropertiesEditor(content)
      renamed.update('a', { newKey: 'b' })
      expect(renamed.format()).toBe(content.replace('a', 'b'))
    }
  )

  it.each(['a=1', 'a : 1', 'a= 1', 'a :1', 'a 1', 'a\t1'])(
    'update and upsert keep the separator of `%s` as it is written when the value changes',
    (content) => {
      const updated = new PropertiesEditor(content)
      updated.update('a', { newValue: '2' })
      expect(updated.format()).toBe(content.replace('1', '2'))

      const upserted = new PropertiesEditor(content)
      upserted.upsert('a', '2')
      expect(upserted.format()).toBe(content.replace('1', '2'))
    }
  )

  it('update and upsert give a property written as a key alone a separator with its value', () => {
    const updated = new PropertiesEditor('a=1\nk\nb=2')
    expect(updated.update('k', { newValue: 'v' })).toBe(true)
    expect(updated.format()).toBe('a=1\nk = v\nb=2')
    expect(updated.toObject()).toStrictEqual({ a: '1', k: 'v', b: '2' })

    const upserted = new PropertiesEditor('k')
    upserted.upsert('k', 'v')
    expect(upserted.format()).toBe('k = v')
    expect(upserted.toObject()).toStrictEqual({ k: 'v' })

    // With a new key at the same time.
    const renamed = new PropertiesEditor('k')
    renamed.update('k', { newKey: 'j', newValue: 'v' })
    expect(renamed.format()).toBe('j = v')
  })

  it('update writes the separator it is given for a property written as a key alone', () => {
    const colon = new PropertiesEditor('k')
    colon.update('k', { newValue: 'v', separator: ':' })
    expect(colon.format()).toBe('k : v')

    const space = new PropertiesEditor('k')
    space.update('k', { newValue: 'v', separator: ' ' })
    expect(space.format()).toBe('k v')
  })

  it('update leaves a property written as a key alone without a separator when it has no value', () => {
    const emptied = new PropertiesEditor('k')
    emptied.update('k', { newValue: '' })
    expect(emptied.format()).toBe('k')

    const renamed = new PropertiesEditor('k')
    renamed.update('k', { newKey: 'j' })
    expect(renamed.format()).toBe('j')

    // A key followed by whitespace has a separator, which is kept as it is.
    const spaced = new PropertiesEditor('k ')
    spaced.update('k', { newValue: 'v' })
    expect(spaced.format()).toBe('k v')
  })

  it.each(['  a = 1', '\ta=1', '    a 1'])(
    'update and upsert keep the indentation of `%s`',
    (content) => {
      const unchanged = new PropertiesEditor(content)
      unchanged.update('a', {})
      expect(unchanged.format()).toBe(content)

      const updated = new PropertiesEditor(content)
      updated.update('a', { newValue: '2' })
      expect(updated.format()).toBe(content.replace('1', '2'))

      const renamed = new PropertiesEditor(content)
      renamed.update('a', { newKey: 'b' })
      expect(renamed.format()).toBe(content.replace('a', 'b'))

      const upserted = new PropertiesEditor(content)
      upserted.upsert('a', '2')
      expect(upserted.format()).toBe(content.replace('1', '2'))
    }
  )

  it('update keeps the indentation with a new separator, a key alone and a value on several lines', () => {
    const separated = new PropertiesEditor('  a=1')
    separated.update('a', { separator: ':' })
    expect(separated.format()).toBe('  a : 1')

    const alone = new PropertiesEditor('  k')
    alone.update('k', { newValue: 'v' })
    expect(alone.format()).toBe('  k = v')

    // A value written on several lines is written on one, as an update always did: the node
    // does not keep where the value was continued.
    const continued = new PropertiesEditor('  a = one \\\n      two')
    continued.update('a', { newKey: 'b' })
    expect(continued.format()).toBe('  b = one two')
    expect(continued.toObject()).toStrictEqual({ b: 'one two' })
  })

  it('update leaves the other lines and their indentation as they are', () => {
    const editor = new PropertiesEditor('  # note\n  a = 1\n\tb = 2\nc = 3')
    editor.update('b', { newValue: 'two' })
    expect(editor.format()).toBe('  # note\n  a = 1\n\tb = two\nc = 3')
    // What `format()` rebuilds from the updated property has the same indentation.
    expect(editor.format({ separatorChar: ':' })).toBe('  # note\n  a : 1\n\tb : two\nc : 3')
  })

  it('update with escapeUnicode', () => {
    const editor = new PropertiesEditor('key = \u{FC}')
    editor.update('key', { escapeUnicode: true })
    expect(editor.format().toLowerCase()).toContain(String.raw`\u00fc`)
  })

  it('update escapes Unicode in the key and in the value only when asked to', () => {
    const plain = new PropertiesEditor('a = 1')
    plain.update('a', { newKey: '\u{FC}', newValue: '\u{E9}' })
    expect(plain.format()).toBe('\u{FC} = \u{E9}')

    const escaped = new PropertiesEditor('a = 1')
    escaped.update('a', { newKey: '\u{FC}', newValue: '\u{E9}', escapeUnicode: true })
    expect(escaped.format().toLowerCase()).toBe(String.raw`\u00fc = \u00e9`)

    // Asked for with nothing else to change: the key and the value are escaped as they are.
    const unchanged = new PropertiesEditor('\u{FC} = \u{E9}')
    unchanged.update('\u{FC}', { escapeUnicode: true })
    expect(unchanged.format().toLowerCase()).toBe(String.raw`\u00fc = \u00e9`)
  })

  it('update keeps the escaping of a key and of a value it is not given', () => {
    // `A` and `B` written as Unicode escapes: escaping them again would give plain `A` and `B`.
    const source = String.raw`\u0041 = \u0042`

    const separator = new PropertiesEditor(source)
    separator.update('A', { separator: ':' })
    expect(separator.format()).toBe(String.raw`\u0041 : \u0042`)

    const value = new PropertiesEditor(source)
    value.update('A', { newValue: 'C' })
    expect(value.format()).toBe(String.raw`\u0041 = C`)

    const key = new PropertiesEditor(source)
    key.update('A', { newKey: 'D' })
    expect(key.format()).toBe(String.raw`D = \u0042`)
  })

  it('update returns false for missing key', () => {
    const editor = new PropertiesEditor('a = 1')
    expect(editor.update('missing', { newValue: 'x' })).toBe(false)
  })

  // ─── delete ───────────────────────────────────────────────────────

  it('delete removes property and returns the deleted node', () => {
    const editor = new PropertiesEditor('a = 1\nb = 2\nc = 3')
    const deleted = editor.delete('b')
    expect(deleted).toBeDefined()
    if (deleted === undefined) {
      return
    }
    expect(deleted.key).toBe('b')
    expect(deleted.value).toBe('2')
    expect(editor.toObject()).toStrictEqual({ a: '1', c: '3' })
  })

  it('delete removes property with preceding comments', () => {
    const editor = new PropertiesEditor('a = 1\n# about b\nb = 2\nc = 3')
    editor.delete('b')
    const result = editor.format()
    expect(result).not.toContain('about b')
    expect(result).not.toContain('b = 2')
  })

  it('delete without removing leading nodes', () => {
    const editor = new PropertiesEditor('a = 1\n# about b\nb = 2\nc = 3')
    editor.delete('b', { deleteLeadingNodes: false })
    const result = editor.format()
    expect(result).toContain('about b')
    expect(result).not.toContain('b = 2')
  })

  it('delete returns undefined for missing key', () => {
    const editor = new PropertiesEditor('a = 1')
    expect(editor.delete('missing')).toBeUndefined()
  })

  it('delete with occurrence first removes the first occurrence', () => {
    const editor = new PropertiesEditor('key = first\nkey = second\nkey = third')
    const deleted = editor.delete('key', { occurrence: 'first' })
    expect(deleted).toBeDefined()
    if (deleted === undefined) {
      return
    }
    expect(deleted.value).toBe('first')
    expect(editor.toObject()).toStrictEqual({ key: 'third' })
    expect(editor.getPropertyNodes('key')).toHaveLength(2)
  })

  it('delete with occurrence first removes leading comments', () => {
    const editor = new PropertiesEditor('# about first\nkey = first\n# about second\nkey = second')
    editor.delete('key', { occurrence: 'first' })
    const result = editor.format()
    expect(result).not.toContain('about first')
    expect(result).not.toContain('key = first')
    expect(result).toContain('# about second')
    expect(result).toContain('key = second')
  })

  it('delete with occurrence first and deleteLeadingNodes false keeps comments', () => {
    const editor = new PropertiesEditor('# about first\nkey = first\n# about second\nkey = second')
    editor.delete('key', { occurrence: 'first', deleteLeadingNodes: false })
    const result = editor.format()
    expect(result).toContain('# about first')
    expect(result).not.toContain('key = first')
    expect(result).toContain('key = second')
  })

  it('delete with occurrence first returns undefined for missing key', () => {
    const editor = new PropertiesEditor('a = 1')
    expect(editor.delete('missing', { occurrence: 'first' })).toBeUndefined()
  })

  it('delete duplicates using getKeyCollisions and occurrence first', () => {
    const editor = new PropertiesEditor(
      '# first\nkey = first\n# second\nkey = second\n# third\nkey = third'
    )
    const collisions = editor.getKeyCollisions()
    for (const collision of collisions) {
      for (let index = 0; index < collision.nodes.length - 1; index++) {
        editor.delete(collision.key, { occurrence: 'first' })
      }
    }
    const result = editor.format()
    expect(result).toBe('# third\nkey = third')
    expect(editor.toObject()).toStrictEqual({ key: 'third' })
  })

  // ─── deleteAll ────────────────────────────────────────────────────

  it('deleteAll removes all occurrences and returns deleted nodes', () => {
    const editor = new PropertiesEditor('key = first\nother = x\nkey = second\nkey = third')
    const deleted = editor.deleteAll('key')
    expect(deleted).toHaveLength(3)
    expect(deleted[0].value).toBe('first')
    expect(deleted[1].value).toBe('second')
    expect(deleted[2].value).toBe('third')
    expect(editor.toObject()).toStrictEqual({ other: 'x' })
  })

  it('deleteAll returns empty array for missing key', () => {
    const editor = new PropertiesEditor('a = 1')
    expect(editor.deleteAll('missing')).toStrictEqual([])
  })

  // ─── upsert ───────────────────────────────────────────────────────

  it('upsert inserts if key does not exist', () => {
    const editor = new PropertiesEditor('a = 1')
    editor.upsert('b', '2')
    expect(editor.toObject()).toStrictEqual({ a: '1', b: '2' })
  })

  it('upsert updates if key exists', () => {
    const editor = new PropertiesEditor('a = 1')
    editor.upsert('a', '2')
    expect(editor.toObject()).toStrictEqual({ a: '2' })
  })

  it('upsert updates with all options', () => {
    const editor = new PropertiesEditor('a = 1')
    editor.upsert('a', '\u{FC}', {
      escapeUnicode: true,
      separator: ':',
      comment: 'Updated',
      commentDelimiter: '!',
    })
    const result = editor.format()
    expect(result).toContain('! Updated')
    expect(result).toContain(':')
    expect(result.toLowerCase()).toContain(String.raw`\u00fc`)
  })

  // ─── Integration ──────────────────────────────────────────────────

  it('insert preserves newlines in values through round-trip (issue #82)', () => {
    const editor = new PropertiesEditor('')
    const value = 'new\nline'
    editor.insert('test', value)
    const reparsed = new Properties(editor.format())
    expect(reparsed.toObject().test).toBe(value)
  })

  it('format() after editing produces valid properties content', () => {
    const editor = new PropertiesEditor('a = 1\nb = 2')
    editor.insert('c', '3')
    editor.update('a', { newValue: 'updated' })
    editor.delete('b')
    const result = editor.format()
    const reparsed = new Properties(result)
    expect(reparsed.toObject()).toStrictEqual({ a: 'updated', c: '3' })
  })

  it('editing updates line numbers correctly', () => {
    const editor = new PropertiesEditor('a = 1\nb = 2\nc = 3')
    editor.delete('a')
    const nodes = editor.getProperties()
    expect(nodes[0].key).toBe('b')
    expect(nodes[0].startingLineNumber).toBe(1)
  })
})
