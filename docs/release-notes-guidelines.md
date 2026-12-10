# Release notes guidelines

For whoever prepares a release, person or AI agent. `npm run release -- brief` prints this
file together with what changed since the last release; read both before writing anything.

## 1. Decide whether to release

A release is for users of the package. Release when the published files changed in a way a
user can observe:

- a bug is fixed, a feature is added, behaviour or an error message changes;
- the types change;
- where or how the package can be used changes (runtimes, bundlers, module resolution);
- a size or speed change is large enough to mention with a number;
- a security problem in the published code is fixed.

Do not release for changes that never reach users: development dependency updates, CI, tests,
lint rules, internal refactoring, documentation that is not shipped. They ride along with the
next release that has something to say.

Check the published files, not the commit messages:

- The brief lists the files of the package that differ from the version on npm, and where to
  look at each difference. **No difference means there is nothing to release.** The release
  itself refuses in that case, but only at the `--confirm` step: a dry run does not check it.
- A toolchain update (compiler, minifier) can change the built files without changing what
  they do. That alone is not a release: mention it only if the behaviour, the types, the
  supported environments or the size changed.
- A commit's type is not evidence either way: a `build:` or `docs:` commit can change the
  source of the package, and a `fix:` commit can change nothing users see.
- If you cannot write one sentence that matters to a user, stop and say so instead of
  releasing.

## 2. Choose the version

- `patch`: bug fixes and anything else that adds nothing to the API and changes no documented
  behaviour. Making something work that the documentation already promised (a runtime, a way
  to import the package, a value that a public type did not accept) is a bug fix. So is a
  change to behaviour that was never documented, such as an ordering: mention it if someone
  could have relied on it.
- `minor`: new features that leave existing code working. A feature is whatever adds to the
  API, such as a new export, a new method or property, a new option, or a value that a
  public type accepts and did not before. A value that the documentation already promised
  is not one (a bug fix, above).
- `major`: anything that can break existing code, including code that stops compiling: a
  change to a public type that breaks the code written for it (below), declarations that
  need a newer
  TypeScript, a runtime that is no longer supported. It needs a `### BREAKING CHANGES` section and, when code has to be
  changed, a migration guide under `docs/migration/`.

"Public" and "the API" are what a user reaches through the entry points that `package.json`
lists in `exports`. Code that none of them exposes has no level of its own: a change to it
counts for what it changes there, and for nothing when it changes nothing there.

**Only supported use counts.** Supported use is the documented way to call the package:
those entry points and the documented API, with its types. Code that names a file of the
package by its path, or that compiled only because it silenced an error (`// @ts-ignore`,
a cast to `any`), is not supported; neither is a value that both the published types and
the new ones exclude (section 3). That a change breaks such use calls for no level, no note
and nothing in the report: do not look for such breaks, and leave out those that you or a
reviewer come across. This is about how the package is called, not about what it then does:
a change to what a supported call does counts as the rest of this section says, documented
or not.
When you think that a way to call the package outside the documentation has to be
supported, or cannot tell whether one is, do not decide alone: report it as a release blocker
(section 4), with the reason, and the maintainer decides.

A change to a public type gets the level of what it does to the code of users, which is not
always plain: one more value in a type is a feature for those who pass that value, and
breaks the code of those who list them all. Start from the points below, and report the
change as section 4 says: the maintainer has the last word on the level it calls for.

- A type that accepts less (a value that is no longer accepted, a new required property on
  what users build), or that returns a new value, even one that the documentation
  promised: a major version.
- A type that no longer returns a value: a major version, because code written for that
  value can stop compiling. `undefined` and `null` are the exception, because the code
  that checks for them still compiles: a result that loses one of them is a patch when the
  published version never returned it, and when it did, the change of behaviour decides.
- A type that accepts more, or an object that the package returns with a new property: a
  feature, or a bug fix when the documentation already promised it.
- A type that goes both ways (a node, which the package returns and users can build): the
  higher of the two.

Code that stops compiling only because a variable took its type from a result
(`let value = get(); value = undefined`) does not count.

The changes decide which level they call for; what was asked for does not, and the level
that is released differs from it only as the two points below say. When you were asked for a
level and the changes call for another, stop before you preview anything: tell the maintainer
which level the changes call for and why, and wait for the one they choose. An explicit
version (`5.1.0`) counts as asking for the level of the first number it changes. If it is
not the next version of that level (`5.0.8`, `5.1.0` or `6.0.0` after `5.0.7`), stop in the
same way, even when the level is right: say which versions it skips, and wait for the
version they choose. The command accepts a version that skips numbers, so one that the
maintainer keeps is reported (section 4).

- A level lower than the changes call for cannot be kept, and neither can a major version
  when nothing breaks. The release command refuses the notes of such a release: a
  `### BREAKING CHANGES` section without a major version, a major version without that
  section, a `### Features` section in a patch. Never get past it by putting a change under
  a heading that is not its own, or by leaving it out: say that the level cannot be kept.
- A minor version for changes that call for a patch can be kept: the command accepts it, and
  you report it (section 4).

The command cannot see a change that the notes put under the wrong heading (a breaking
change or a feature described as a fix): that is yours to catch.

## 3. Write the notes

The notes are written once and used twice: as the version's entry in `CHANGELOG.md` and as the
description of its GitHub release.

- **Write for a user of the package**, who has not read the code or the commits. Say what
  changed for them, then why it matters if that is not obvious. Leave out how it was done.
- **Verify every statement against the code and the tests**, not against a commit message:
  commit messages are raw material and are sometimes wrong. When you can, run the published
  version and the new build side by side (the brief says where both are).
- **One item per change a user can notice.** Several commits for one change are one item; a
  commit that changes nothing for users is no item.
- **Judge each change by what is left of it at the end.** What counts is what differs between
  the last release and the one being prepared: in the files of the package for the notes;
  for the report (section 4), in the package and in the rest of the repository (source, tests,
  comments). Read the commits to find these differences and to say where each one comes
  from. A change that a later commit undid entirely before the release is nothing: no item,
  and nothing to report. If anything is left of it, that is a difference like any other.
- **Be specific.** Name the function or option in backticks, give the input that failed and
  what happens now, and give numbers with their unit for size and speed. `npm run size`
  measures the sizes against the published version. A size is worth an item when it is the
  point of a change or moves by more than a few percent; when sizes moved in both
  directions, give both or neither.
- **A change that only a value outside the TypeScript types can reach gets no item**, when
  both the published types and the new ones exclude that value. The types are the contract
  of the package: what happens for a value they exclude was never promised, and can change in
  any release. That it changed is nothing to report either. What must be reported is code, a
  test, a comment or documentation written for such values, whether or not it changes what
  happens (the first release blocker of section 4).
  A value that only one of the two accepts is not such a value: what changes for it is a
  change like any other, with the level section 2 gives it.
- **Leave out** commit hashes, pull request numbers, internal names, and anything about
  tests, tooling or dependencies that does not change the package.

Format:

- The notes are sections, each a list. A section starts with one of these headings, in this
  order, each at most once and only if it has items: `### BREAKING CHANGES`, `### Features`,
  `### Bug Fixes`, `### Performance`.
- Under a heading, every line is a list item that starts with `- `, or the indented rest of
  one: more text, a code block, or items of its own (indented by two spaces, with `- ` too).
  Nothing else: no other heading, no text outside an item, no table, no rule (`---`).
- The text of an item has inline code (`` `code` ``), bold text (`**bold**`), links
  (`[text](https://example.com)`) and addresses
  (`https://example.com`, `www.example.com`), which become links. **Everything else
  is shown as it is typed**: the release writes the notes into the changelog itself, and
  escapes what Markdown would read as something else. `Promise<string>` or `__proto__`
  outside backticks show as they are, not as a tag or as bold text, and so does a backslash:
  nothing needs escaping. Italics, quotes, images, footnotes and HTML are not available: their
  marks would show. A link needs a full address, starting with `https://` (or `http://`), written as a
  browser shows it (`&`, not `&amp;`): without one it is written as text. Names of functions,
  options, types and files still go in backticks: that is how code reads best.
- Lines are indented with ordinary spaces: text copied from a web page can come with other
  ones, which are refused. A line of text does not start with `- `, `* `, `+ ` or `#`, which Markdown reads as the start of something else: break the line at another word. (One that starts with a number and a dot is written as text, and the preview says so.) A line that continues an item
  is indented like the text of that item; right under an item of its own, it either
  continues that one (indented like it) or comes after a blank line.
- A code block goes under its item, between two lines of marks (` ``` `), the first one
  with the name of the language or nothing. Each line of the code is indented at least as
  much as the line that opens the block. The code is written as it is, except that prettier
  formats it like the code of the repository when the block names a language it knows (`js`,
  `ts`, `json`…): the preview shows the result. Code that is only indented, without the
  lines of marks, is refused.
- No item left empty, as a placeholder (such as `- …`, `- TODO`, `- TBD`, `- None`,
  `- N/A`) or copied from the example the command shows: a section with nothing to say is
  left out.
- `### BREAKING CHANGES` goes with a major version, and only with one. `### Features` needs
  at least a minor version.
- No commit hash, no pull request or issue number, no link to one, and no pointer to the full
  changelog: the GitHub release links to it by itself. No `@name` either: GitHub would notify
  that user. GitHub also shows `:name:` as an emoji when it knows the name: put such text in
  backticks.
- A sentence or two per item. Bold the few words that name the change when an item is long.
- The release command reads the notes, in a preview too, and checks them against the rules in
  `release.config.json`. When a line is not one the notes can have, or does not follow the
  rules, it names the line, says why, and shows notes in the expected form: correct the notes
  and run it again. The preview shows the entry as it will be written, and lists under it
  what the notes have that reads as Markdown and was written as text (`*italics*`, a
  `<tag>`, a backslash…): **read both**, and correct the notes if that is not what you
  mean. The command cannot check what the notes say, which is up to you.

The older entries of `CHANGELOG.md` were written before these guidelines, and some are empty:
they are not models. For the form only, here is an entry adapted from an earlier release
(5.0.6):

```markdown
### Bug Fixes

- **ES5 runtime compatibility restored for the full API.** The compiled output of every
  previous 5.x release contained unguarded `Symbol.iterator` lookups. On ES5-only engines,
  `PropertiesEditor`, `Properties#toObject` and `Properties#format` crashed with the error
  `Symbol is not defined`. The full API now works on every supported runtime, back to
  Node.js 0.4.0.

### Performance

- Smaller bundles: `Properties` 3.1 kB → 2.9 kB, `PropertiesEditor` 5.1 kB → 4.8 kB (min+gzip).
```

## 4. Report to the maintainer

Preparing a release means reading what changed more closely than anyone has since it was
merged. Some of what you find is not for the users of the package but for its maintainer,
**before** the release. Report it next to the notes, in two parts, each item with its commit
and its file when it has them:

- **Release blockers**: a change that should be looked at again, or undone, instead of
  announced, and anything the maintainer has to decide. The release waits for their answer to
  each one. When you find none, say so ("no release blocker"): it is part of the report.
- **Worth knowing**: what changes nothing in the release as it is prepared, but that the
  maintainer should hear before the release, not after. Keep each one short.

Do not leave an item out because the notes read well without it, and never word a note so
that an item of the report reads as an improvement. Do not present as a release blocker what is
only worth knowing either: a report in which everything looks alarming hides the item that
is. That a change breaks unsupported use (section 2) is neither of them: leave it out. The
items below do not depend on whose code a change breaks, and stand all the same.

Release blockers:

- **Code, tests, comments or documentation about values the new types exclude**: "untyped
  callers", a number where a boolean is declared, `null` where the type has none. The types
  are the contract of the package, so such code is to be removed, not released as a fix.
- **A fix for users that you cannot show**: a commit that is meant to change something for
  the users of the package (section 1 lists what that can be), whatever its type and whichever
  files it changes, and for which you found nothing that changes for a user who stays within
  the new types. A commit that is not meant to change anything for them is not one of these: it
  corrects a comment, the documentation, a test, the tooling or the CI, and changes nothing of
  what the package does. Neither is a fix you could not verify, because it is for a runtime or
  a tool you could not run: that one is the next item when the notes announce it, and the
  last item of what is worth knowing otherwise.
- **A fix the notes announce that you could not verify**, most often because it is for a
  runtime or a tool you could not run. What the CI checks is not one of these (the last item
  of what is worth knowing says what it checks). Say what you could not verify: the
  maintainer then checks it, has the note say less, or releases it as it is.
- **A change users can see that no test covers**: for a value the new types accept, the two
  versions differ, and the tests pass with either.
- **Documented behaviour that changed** in what the commits present as a fix or a
  refactoring: it may be a breaking change.
- **A public type that changed**, other than by an addition that existing code cannot
  notice (a new export, a new method, a new optional property): give the type before and
  after, the level section 2 gives the change, and the code of users that stops compiling
  if you found any. The maintainer has the last word on that level.
- **A file of the package that was added, removed or changed with no commit that says why.**
- **A change to what `package.json` gives those who install the package**, when no commit
  says why, when it adds a dependency or a script that runs on install, or when it breaks
  the projects of users (an entry point that is gone, a runtime that is no longer supported)
  unless both the version and the notes say so. What it gives them is its `dependencies`,
  `peerDependencies` and `optionalDependencies`, `exports` and the other entry points,
  `type`, `sideEffects`, `bin`, `engines`, `files`, and a script that runs on install.
  `devDependencies` and `overrides` are not among them: a package manager reads those from
  the project it runs in, not from a package it installs from the registry.
- **A size that grew by more than a few percent** with no feature or fix to account for it.
- **A commit message the code contradicts**, when the code may be what is wrong, or when you
  cannot tell which of the two is.
- **A way to call the package that you cannot tell is supported**, or that you think has to
  be (section 2).
- **A CI that failed** for the commit the release is made from (the tip of `main`).

Worth knowing:

- **A change to what `package.json` gives those who install the package** that is not a
  release blocker (above).
- **A commit message the code contradicts**, when the message is what is wrong.
- **A version higher than the changes call for**: a minor version that the maintainer kept
  for changes that call for a patch, or a version that skips numbers (section 2).
- **Anything else you could not verify**, said as such: a runtime you could not run, a
  statement you took from a commit message. A fix the notes announce is not one of these (it
  is a release blocker, above), and neither is what the CI checks: say that the CI covers it
  and that it passed for the commit the release is made from (the tip of `main`), or that
  you could not see its result. Wait for a CI that has not finished; one that failed is a
  release blocker (above). The CI (`.github/workflows/test.yml`) runs `npm run build`, tests
  included, on the Node.js versions that file lists. On Node.js 0.4.0, it replays the
  scenarios of `tests/functional/` with the CommonJS build, checks what a key named
  `__proto__` gives there, and loads by name the entry points that run outside a bundler. It
  runs for every pull request and every push to `main`, and again for the commit of the
  release when its tag is pushed, before anything is published. What a change of this
  release depends on and the CI does not check is still something you could not verify: a
  fix for another version of Node.js or for a tool, or code that behaves differently on an
  old runtime and that nothing in `tests/functional/` exercises.

Neither list is complete: report whatever a maintainer would want to be told before their
name goes on a release, as a release blocker when the release should wait for their answer
and as worth knowing otherwise.

## 5. Release

1. Run `npm run release -- brief`, read the changes and these guidelines, and decide whether
   there is something to release (section 1). If there is not, stop and say so.
2. Choose the level (section 2). If you were asked for another one, or for a version that
   skips numbers, tell the maintainer now and wait for what they choose.
3. Write the notes and preview the release with them (the command is below). A preview changes
   nothing; it does not run the build either, so run `npm run build` yourself if you want to
   know now that the release will get past it.
4. **Show a maintainer the version and what makes it that level, the notes and the
   report (release blockers first), and wait for their go-ahead.** An agent never confirms a
   release on its own.
5. Run the same command with `--confirm` after the version. It commits, tags and pushes; the
   release workflow then tests, builds and stages the version on npm.
6. **Tell the maintainer that the version is waiting for them.** It is not public until a
   maintainer of the package approves it on npm with two-factor authentication, after checking
   that its shasum is the one the workflow run gives. `docs/CONTRIBUTING.md` ("Approving a
   version") says how, and what to do when something fails.

The command, with the notes between the two `NOTES` lines (the `- …` below stands for them: the
command refuses it as it is). The second one must start its line,
and no line of the notes can be exactly `NOTES` (use another word if one is):

```bash
npm run release -- patch <<'NOTES'
### Bug Fixes

- …
NOTES
```
