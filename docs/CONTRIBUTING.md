# Contributing to properties-file

This guide covers the principles and constraints behind this project. It is intended for both
human contributors and AI coding assistants. Most conventions are enforced by ESLint, Prettier,
and Jest — this document focuses on what **cannot** be caught by tooling.

## Core Principles

### Java specification compliance

The library must exactly reproduce the behavior of Java's `java.util.Properties` class. All
parsing edge cases — Unicode escapes, multiline values, comment handling, key-value separators,
and whitespace rules — must match the Java reference implementation. Deviations from Java
behavior are bugs, not features.

When in doubt, verify against the Java [test sandbox](https://codehs.com/sandbox/id/java-main-FObePj).

### ES5 runtime compatibility

Shipped artifacts must run on ES5 runtimes (down to Node.js 0.4), but shipped source may use
modern syntax and APIs. Syntax is transpiled by the compilers. Runtime APIs cannot be: the
downlevel transform (`src/build-scripts/downlevel/`) rewrites each supported API (e.g.
`String.prototype.includes`, `Object.entries`) into an exact ES5 equivalent before compilation.
The build then runs every `eslint-plugin-es-x` `restrict-to-es5` rule against the built output
(`src/build-scripts/verify-es5-output.ts`): an API the transform does not cover fails the build
there, and has to be added to the transform's catalog or written in ES5 (see its `README.md`).
The functional replay tests on Node.js 0.4 (`tests/node-compat/`) are the behavioral backstop.

Non-shipped code (tests, build scripts, performance tooling) only runs on the development
Node.js version and is exempt, with one exception: `tests/functional/run-cjs.js` also runs on
Node.js 0.4 and must stay strict ES5 (see `tests/functional/README.md`).

### Zero runtime dependencies

The library must have zero runtime dependencies. This keeps the package tiny, eliminates supply
chain risk, and ensures predictable behavior. Dev dependencies for tooling are acceptable but
must be justified.

### 100% test coverage

Every code path in shipped source must be exercised by tests. Test output must be validated
against the Java reference implementation to ensure specification compliance. Coverage regression
is a release blocker — `npm test` enforces this via Jest's coverage thresholds.

### Performance accountability

Changes must not introduce measurable performance regressions. The benchmark suite
(`performance/`) provides baseline measurements. Run `npm run benchmark` to compare
against the latest published version. Performance-sensitive changes must include benchmark
comparison results in the PR.

## Code Style

Most style rules are enforced by ESLint and Prettier. The following are conventions that tooling
does not fully enforce:

- **TSDoc** — every exported function, type, and class must have full TSDoc with `@param`,
  `@returns`, and `@throws` tags.
- **Descriptive names** — no single-letter or abbreviated variable names in shipped code
  (e.g., `character` not `c`, `position` not `pos`, `filePath` not `fp`).
- **No unsafe casts** — avoid `as` type assertions. Use type guards and `in` operator narrowing.
- **Functional style** — prefer arrow functions and functional patterns over imperative loops
  where readability permits.

## Architecture

### Dual output (ESM + CJS)

The library ships both ESM (`dist/esm/`) and CJS (`dist/cjs/`) from a single `tsc` pass
(`tsconfig.build.json`, over the downlevel transform's output) into `dist/esm/`. The custom
build script (`src/build-scripts/build.ts`) then adds the `.properties` type declarations,
bundles the main entry with esbuild, adds ESM file extensions, downlevels to ES5 with SWC, derives
`dist/cjs/` from `dist/esm/` with SWC, runs the ES5 output gate, and minifies.

Subpath entry points are declared in the `exports` map of `package.json`. For resolvers that
predate `exports` (Node.js before 12.7, webpack 4, TypeScript's legacy `node10` resolution),
the build also generates one stub `package.json` per subpath at the package root (e.g.
`editor/package.json`, whose `main` points to `../dist/cjs/editor/index.js`), derived from the
`exports` map (`src/build-scripts/generate-subpath-stubs.ts`). The stubs are git-ignored and
shipped through `files`, which the build checks contains exactly `dist` plus each stub directory.
A stub's `types` points into the build that the root `types` field names (`dist/esm`), not into
the one its `main` loads, so that a project resolved the legacy way gets the main entry and the
subpath entry points from the declarations of the same build. The build fails if the root
`types` field names the declarations of neither condition of the root `exports` entry.
The generator only accepts subpath keys whose segments are lowercase ASCII letters (`./editor`,
`./bundler/webpack`; no hyphens, dots, digits, `*` patterns or trailing slash), and entries of
exactly the
shape `{ "import": { "types", "default" }, "require": { "types", "default" } }` with every target
inside `./dist/`; any other key or condition fails the build. A new subpath needs:

- its `exports` entry;
- its top-level directory added to `files` and to the ignore lists (`.gitignore`,
  `.prettierignore`, `eslint/config.ts`), unless that directory is already there (e.g. a new
  `./bundler/…` subpath);
- for a new top-level subpath that runs outside bundlers, a `COPY` line for its stub directory
  in `tests/node-compat/Dockerfile.node-0.4` and a `loadEntryPoint` call in
  `tests/functional/run-cjs.js`, whose entry points are hard-coded, so the Node.js 0.4 check
  loads it.

Each build has its own declaration files, with one exception: the declaration of `*.properties`
modules (`properties-file.d.ts`), which the main entry and the bundler files import, exists
once, in `dist/esm`. It declares those modules for the whole program that loads it, so two
copies in one program do not compile unless the project sets `skipLibCheck`
(`Duplicate identifier 'properties'`), and some programs load the declarations of both builds:
a `node16` project in which an ES module and a CommonJS module both import the package, for
instance. The CommonJS declarations import the one of `dist/esm`.
`dist/cjs/properties-file.d.ts`, which was a copy up to version 5.0.7, only refers to it with a
`/// <reference path>` directive, so that a project that names that path still gets the
declaration. Two uses of paths that `exports` does not name were lost with the copy: a project
that names that path and sets `noResolve`, which keeps the compiler from following the
directive, and a copy of `dist/cjs` taken without `dist/esm`. No entry point goes through that
file (the build fails if one does): a tool that copies the declarations an entry point imports
into one file (`rollup-plugin-dts`) does not always follow the directive. Once the stubs are
written, the build type-checks programs that import a `.properties` file, without
`skipLibCheck` (`src/build-scripts/verify-entry-types.ts`): one that imports every entry point
under `node10` resolution, one in which an ES module and a CommonJS module both import every
entry point under `node16` resolution, which loads the declarations of both builds, one per
declaration file that has to bring that declaration on its own (in each build, the main entry,
the bundler files and `properties-file.d.ts`), and one that loads all those files together.

### Parser design

There are two parsing paths:

- **`getProperties()`** — a fast, functional single-pass parser (`src/index.ts`) that returns a
  plain key-value object. This is the most common use case and is optimized for throughput. It
  only imports the shared character constants (`src/characters.ts`) and `unescapeContent`
  (`src/unescape/`), and is bundled into a single self-contained file.
- **`Properties` class** — a lossless object-oriented parser (`src/parser/`) that preserves
  every element (properties, comments, blank lines) as typed nodes. Supports normalization
  via `format()` options. Extended by `PropertiesEditor` (`src/editor/`) for editing operations.

These two paths must remain independent — `src/index.ts` must not import from `src/parser/` or
vice versa.

### Bundler integrations

Thin wrappers under `src/bundler/` for Webpack/Rspack, Rollup/Vite/Rolldown, esbuild, and Bun.
These are shipped and built like the rest of the library, but since they run inside Node.js-based
build tools they are exempt from the runtime-agnostic ban on Node.js APIs (`eslint/config.ts`).

## Development Commands

```bash
npm ci                    # Install the dependencies, as the lockfile has them
npm test                  # Run tests with coverage (must be 100%)
npm run build             # Full build: lint, unused-code check, compile, package check, test, measure size
npm run knip              # Report unused files, exports and dependencies
npm run check-package     # Validate the built package's exports map and type resolution
npm run benchmark         # Compare benchmarks against latest published version
npm run size              # Compare bundle sizes against latest published version
npm run release -- brief  # What changed since the last release (see Releasing)
npm run ncu               # What can be updated in the dependencies (see Dependency Updates)
```

Every other command needs the dependencies installed, the release commands included.

`check-package` runs `publint` and `attw` against the packed tarball, in every resolution mode
`attw` knows, including TypeScript's legacy `node10`. That mode cannot read the `exports` map:
it resolves the subpath entry points (`properties-file/editor`, …) through the generated stub
`package.json` files described under [Dual output](#dual-output-esm--cjs), so a missing stub, or
a stub whose `types` cannot be resolved, fails the check (a `types` pointing to another existing
declaration file does not, and `attw` checks one entry point at a time: the build's own type
checks, described under Dual output, are what compiles them together). Neither tool follows a
stub's `main` or `module`; the generator itself fails the build if any stub's `main`, `module`
or `types` does not point to an existing file, and the Node.js 0.4 check (`tests/node-compat/`)
loads the non-bundler entry points through their stubs' `main`.

## Releasing

A release is made for the users of the package, with notes written for them.
[`release-notes-guidelines.md`](./release-notes-guidelines.md) says when a release is worth
making and what its notes say. The whole process can be run by an AI agent; two steps stay with
a maintainer: agreeing to the version and the notes, and approving the version on npm. (The
maintainer is also asked first when the version they asked for is not the one the changes
call for, or skips numbers.) Whoever prepares the release shows the maintainer the version
and what makes it that level, and the notes together with the **red flags** the guidelines
list: what they found that should be looked at again before it is released, or "no red
flag". A maintainer who is shown notes without them asks for them before agreeing.

```bash
# 1. What changed since the last release, and the guidelines.
npm run release -- brief

# 2. A dry run with the release notes: reports every step, changes nothing.
npm run release -- patch <<'NOTES'
### Bug Fixes

- …
NOTES

# 3. The release: the same command with --confirm, once a maintainer agrees to the version
#    and the notes.
npm run release -- patch --confirm <<'NOTES'
…
NOTES
```

The `- …` and `…` above stand for the notes: the command refuses them as they are.
`patch` can be `minor`, `major`, or an explicit version such as `5.1.0`. The pushed tag then
starts the release workflow, which stages the version on npm, and **the version becomes public
when a maintainer approves it there** (see [Approving a version](#approving-a-version)).

Three things about the command are there to prevent mistakes:

- **Only `--confirm` makes a release real**, so a mistyped command is a dry run. In particular,
  npm keeps for itself any option written without the `--` separator
  (`npm run release patch --confirm`): the script never sees it, and reports a dry run.
- **The notes are read from the standard input**, as a heredoc whose delimiter is quoted
  (`<<'NOTES'`). The shell then leaves the text alone, where backticks or a `$` inside a quoted
  argument would be run as commands, and no file is left behind to be committed by mistake.
  A line of the notes that is exactly `NOTES` would end them early: use another word then.
- **The notes are read, not copied.** Markdown has no text it refuses, and what reads it
  (GitHub, prettier, a parser) does not agree on all of it: notes copied as they are could
  change the rest of the changelog. The release reads them into a small model instead
  (`release/notes-model.ts`), and writes the entry from that model:
  - the notes are sections (`### Title`), each a list of items (`- `). An item has text, code
    blocks between two lines of marks, and items of its own, indented under it;
  - the text of an item has inline code, `**bold**` text, `[links](https://example.com)` and
    addresses (`https://…`, `www.…`), and nothing else. An address is always written as a
    link: GitHub makes one of it from the text as it is typed, before any escape is read,
    so a backslash after it would escape nothing. Every other character is text, and is shown
    as it is typed: `Promise<string>`, `__proto__`, `a | b` or `[1]` outside backticks are
    written with the backslashes that make Markdown show them (`Promise\<string>`). A
    backslash is text too: nothing of the notes needs escaping. A link has a full address (`https://…` or `http://…`), which leads to the same place from the changelog and from the release;
  - code is written as it is, between marks that nothing in it can close;
  - a line that is none of these (text outside an item, another list marker, a table, a rule,
    a code block under no item) stops the command, in a dry run too, with the line and what
    to write instead. So does a line the model cannot place for sure: one indented with
    spaces that are not ordinary ones (they come with text copied from a page), one right
    under the text of an item it is not indented under, and an address with a character
    written as HTML writes it (`&amp;`), which prettier and GitHub would each show in
    another way.

  The dry run shows the entry as it will be written, in one form whatever the notes look
  like (blank lines, indentation, the marks of code blocks). Under it, it lists what the
  notes have that reads as Markdown and is written as text: italics, a quote, an HTML tag or
  comment, an image, a footnote, a link by reference, with a title or without a full
  address, struck text, bold text written with underscores, asterisks that close no bold
  text, a box to tick, a character written as HTML writes it (`&mdash;`), a backslash before
  punctuation; and an indented line that starts with `- ` right under text that does not end
  a sentence, which is read as an item under that one and may be the rest of the sentence.
  Nothing there
  stops the release: it is for whoever wrote the notes to check that it is what they
  mean. What the model cannot decide is what
  GitHub does after it has rendered the page: it shows `:name:` as an emoji when it knows the
  name, and makes links of `@names` and of numbers such as `#12` (which the rules below
  refuse) and of e-mail addresses. On the page of a release, it also shortens the address of
  one of its own issues, pull requests or commits to a reference (`owner/repo#12`), which
  the rules below refuse as well. Apart from that the text stays as it was typed; what
  should not become a link or an emoji goes in backticks.

  prettier formats `CHANGELOG.md` before it is committed, like every other file, and what
  is committed is what prettier wrote. In a code block whose language it knows (`js`, `ts`,
  `json`…), it formats the code like the code of the repository: the release takes the code
  as prettier writes it, and the dry run shows it so. For everything else the release writes
  the entry as prettier does, and checks, in a dry run too, that prettier has nothing left
  to change: if it had, what is committed would not be what was written, and the command
  stops with the first line that differs. This needs a `CHANGELOG.md` that prettier leaves
  as it is (the command says what to run when it is not).

- **The rules of the repository are checked**, in a dry run too: those of
  [`release.config.json`](../release.config.json).
  - the only headings are those of its `sections`, at level 3, in that order, each at most
    once and with at least one item. A heading that is close to one of them, or has one of
    the names in `sectionAliases` (`Fixed`, `Added`…), is told which one to write;
  - an item is not empty, a placeholder (such as `…`, `TODO`, `TBD`, `None`, `N/A`) or an
    item of the examples of the file;
  - the `breakingSection` goes with a major version, and only with one, and the
    `featureSection` does not go with a patch version. What a version is comes from the
    number it changes, before `1.0.0` too (`0.5.0` to `0.6.0` is a minor version);
  - nothing matches a `forbidden` pattern. The file is the reference for what they are; at
    the time of writing: a commit hash, a pull request or issue number, a link to one, a
    pointer to the full changelog, a mention of a GitHub user. Code blocks are never checked
    for these patterns, and inline code only for those that say `"inCode": true` (the commit
    hash). The patterns are guesses, made to catch the common slips and not every one: when
    one refuses ordinary text, reword the item, or put what it refused in backticks if it is
    code.

  Notes that do not follow the rules stop the command with each line at fault, what is wrong
  with it, and notes in the expected form (the `example` of the file, or its `majorExample`
  for a major version, which a file with a `breakingSection` has to give). The rules belong
  to the repository, not to the script: change that file to change them, and keep the
  guidelines in line with it. The file itself is checked when it is read: a key that is not
  known, a pattern that is not a regular expression or an example that does not follow the
  rules stops the command, and a test checks that the guidelines name the same headings in
  the same order. Only the form can be checked; what the notes say is for whoever writes
  them. A repository without that file has no rules of its own: its notes only have to be in
  the form the model has.

### The brief

`npm run release -- brief` prints, for whoever writes the notes:

1. the commits made since the tag of the current version (merge commits left out): those that
   change the source of the package (`src/`, without `src/build-scripts/`), then the others;
2. the files of the package that differ from the version on npm, after building the package
   (`npm run build-artifacts`), and where both packages are kept so that a difference can be
   looked at. What says nothing to those who install the package is not compared: line
   endings, and in `package.json` the version, the development dependencies, the `overrides`
   and the scripts that do not run at install;
3. the release notes guidelines.

It changes no tracked file. It builds the package from the working tree, and says so when
the working tree has uncommitted changes.

### The release

`npm run release -- <version>`, with the notes on its standard input:

1. Stops unless the checkout is on `main`, clean, and at the tip of `origin/main`; unless the
   current version's tag is in the history of `HEAD`; and unless the new version's tag exists
   neither locally nor on `origin` (which must have a single push URL). A dry run reports
   these as warnings and goes on, as long as the current version's tag exists locally.
2. Runs `npm run build`, and stops if the build fails or changes a file.
3. Stops if the files of the package are the same as in the version on npm (compared as in
   the brief): there is then nothing to release. If that version cannot be fetched, it says so
   and goes on. If npm does not end within 10 minutes when it packs either package, it is
   stopped and so is the command (the brief does the same).
4. Bumps the version in `package.json` and `package-lock.json`.
5. Adds the version's entry to `CHANGELOG.md`: a heading with the compare link and the date
   (UTC), then the notes as they are written from what was read of them (see above). Prettier
   then formats the file, and has to leave it as it is.
6. Commits the three files as `🔖 release v<version>`, creates the annotated `v<version>` tag,
   and pushes the branch and the tag together, and nothing else.

A dry run reports these steps without running the build or comparing the package (steps 2 and
3): it says so when it ends, with what to do next.

If a step fails before the commit, the three files are restored. If the tag or the push fails,
the error says how to retry or undo. When it succeeds, the command ends by saying what happens
next and who has to do it.

### The workflow

`.github/workflows/release.yml` has three jobs, all on the tagged commit:

- **Test** runs the whole test workflow (its Node.js versions, plus Node.js 0.4.0).
- **Build** checks that the tag is `v` + the `package.json` version and that its commit is part
  of `main`, runs `npm run build`, and packs the package (`npm pack`). It stops if the build
  changed a file, which the script already ruled out on the releasing machine. Only a rewritten
  `README.md` is tolerated (its size badge is measured again), and packed as it was tagged.
  This job cannot publish anything.
- **Publish** runs once both pass: it stages the packed archive on npm, then creates the
  GitHub release, with the version's `CHANGELOG.md` entry as its notes, followed by a "Full
  changelog" link made from the heading of the entry. It is the only job
  allowed to do so, and nothing from the repository or its dependencies runs in it.

### Approving a version

A staged version is on npm but not public: nobody can install it. The summary of the workflow
run says that it is waiting, gives its stage id and the shasum of the archive the run built. A
maintainer of the package:

1. **Checks that what is staged is what the run built**: the shasum npm shows for the staged
   version, on npmjs.com (the **Staged Packages** tab) or with `npm stage view <stage-id>`,
   must be the one in the summary of the Release run of the tag `v<version>`, whose Publish
   job succeeded. npm also says who staged the version, which should be the trusted
   publisher and not a person. Staging takes no two-factor authentication, so this check is
   what ties the approval to the release that was reviewed.
2. **Approves it** with two-factor authentication, on npmjs.com or with
   `npm stage approve <stage-id>`.

`npm stage list properties-file` lists what is staged. `npm view properties-file@<version>
version` prints the version once it is public. The GitHub release is created when the version
is staged, so it can be there a little before the version is public.

An agent that ran the release tells the maintainer when the version is waiting for them, and
checks afterwards that it is public.

A staged version that should not be published is rejected in the same two places
(`npm stage reject <stage-id>`). It is then neither staged nor public, and three things are
left to clean up:

1. delete the workflow run that staged it (its jobs could otherwise be re-run, and would stage
   it again);
2. delete the GitHub release the run created (`gh release delete v<version>`);
3. fix what was wrong on `main`, then move the version's tag to the fixed commit, as described
   below. The new run stages the version again and creates its GitHub release again.

### When a run fails

What to do depends on its cause and on whether the version reached npm
(`npm stage list properties-file` says whether it is staged, `npm view
properties-file@<version> version` whether it is public). In the Publish job, the version is
staged first, then the GitHub release is created.

- **The cause is outside the repository** (the trusted publisher is not set up, npm or GitHub
  is unavailable): fix it and re-run the failed jobs from the Actions tab, which GitHub allows
  for 30 days.
- **The cause is inside the repository** (a failing test, a mistake in the workflow), or
  outside of it but there to stay (a new Node.js version the build does not pass on): a re-run
  cannot fix it, because it runs the tagged commit again, workflow file included. If the
  version is neither staged nor public, publish it from a fixed commit, as described below.

A version can only be staged once. If the run staged the version and then failed (the GitHub
release could not be created), a re-run fails at the staging step. Leave the tag where it is,
and create the GitHub release by hand, from a checkout of the tag:

```bash
npm ci
npx tsx release/notes.ts <version> > /tmp/notes.md && gh release create v<version> --verify-tag --title "Release <version>" --notes-file /tmp/notes.md
```

If the staging step fails because the version is already staged, although no run of yours
staged it, something else did: do not approve what is staged before knowing what it is (see
[Approving a version](#approving-a-version)). If the step failed after npm staged the
version, so that its summary is missing, the shasum to expect is in the log of the step, on
the line `npm notice shasum:`.

To publish a version that failed from a fixed commit:

1. Delete the failed run, in the Actions tab. Its jobs could otherwise be re-run later and
   stage what that run had built.
2. Fix the problem on `main`. If the fix belongs in the release notes, add it to the version's
   `CHANGELOG.md` entry in the same way: the entry was written before the fix. Push.
3. Move the version's tag to the fixed commit, which starts a new run:

   ```bash
   git switch main && git pull --ff-only
   git tag --force --annotate v<version> --message "Release <version>"
   git push --force origin refs/tags/v<version>
   ```

Other clones keep the old tag until they run `git fetch --tags --force`.

Once a version is public it cannot be published again: a fix is then the next version. To edit
the notes of a release afterwards, edit its `CHANGELOG.md` entry and its GitHub release; the
workflow only writes them once.

Pre-release versions (`5.1.0-beta.1`) are not supported: the script and the workflow both
refuse anything but a plain `major.minor.patch` version.

### One-time setup

npm accepts a version from the workflow through
[trusted publishing](https://docs.npmjs.com/trusted-publishers): GitHub vouches for the
repository, the workflow file and the environment of the job it comes from, so no npm token is
stored anywhere. With [staged publishing](https://docs.npmjs.com/staged-publishing), what the
workflow sends is not public until a maintainer approves it with two-factor authentication.
Set up, in this order:

1. **The `npm` environment**, in the repository's **Settings** → **Environments**: create it,
   set its deployment branches and tags to "Selected branches and tags", and add a single
   rule, of ref type **Tag**, with the pattern `v*`. No branch rule: a workflow on a branch
   that matches one could stage a version from the environment. GitHub creates a missing
   environment without any rule the first time a workflow names it, hence doing this first.
2. **A tag ruleset**, in **Settings** → **Rules** → **Rulesets**: target the tags `v*`,
   enable "Restrict creations", "Restrict updates" and "Restrict deletions", put the
   repository admin role in the bypass list (and the organization admin role, if releases are
   pushed by an owner of the organization), and set the enforcement status to **Active**: a
   new ruleset is disabled until then. The rules that are already enabled in a new ruleset
   can stay. Only those who bypass the ruleset can then push, move or delete a release tag,
   which `npm run release` and moving a tag (see above) both need.
3. **The trusted publisher**, on npmjs.com, in the package's **Settings** → **Trusted
   Publisher** → **GitHub Actions**:
   - Organization or user: `properties-file`
   - Repository: `properties-file`
   - Workflow filename: `release.yml` (the file name only; it is case-sensitive)
   - Environment name: `npm`
   - Allowed actions: leave "Allow `npm publish`" unticked. Staging is always allowed, and it
     is all the workflow does.

   npm does not check the entry when it is saved: a mistake only shows as a failed staging
   step (often a `404` on the package; the log of the Publish job says why). A new entry also
   stops working if it is not used successfully within 2 days (a new one then has to be
   created), so create it when a release is about to be made.

4. **Publishing access**, on npmjs.com, in the package's **Settings**: require two-factor
   authentication and disallow tokens. npm then refuses a publish made with an npm token;
   trusted publishing and approving a staged version keep working.

With all four in place, nothing becomes public without a maintainer's two-factor approval,
and the workflow can only be made to stage a version by pushing a `v*` tag, or by re-running
a release run that was not deleted. That is not the
only way to stage one, though: staging takes no two-factor authentication, so an npm session
or token of a maintainer can do it too. This is why the shasum is checked before approving
(see [Approving a version](#approving-a-version)). Whatever is on `main` goes into the next
release, so write access to `main` is trusted as well: protect the branch if more people get
that access. Each release also shows as a deployment to `npm` on the repository's page.

## Dependency Updates

Every dependency of this project is a development dependency: none of them reaches those who
install the package, and an update alone does not call for a release (see
[`release-notes-guidelines.md`](./release-notes-guidelines.md)). They do run on the machines of
the maintainers and in the workflows, the release workflow included, so a new version of one of
them is not taken the day it is published.

### The delay

A version is taken once it has been public for **7 days**. A malicious version of a package is
usually reported and removed from npm within hours, sometimes days: the delay lets that happen
before the version is installed here. It is set in two files, which a test keeps at the same
number of days (`tests/dependency-updates.test.ts`):

- [`.npmrc`](../.npmrc), with `min-release-age=7`. Whenever npm chooses a version, it then leaves
  out those published in the last 7 days: for the dependencies of `package.json`, for the
  packages they depend on, and for what `npx` downloads. `npm-check-updates` reads the same
  line, so `npm run ncu` offers the newest version that is old enough, and lists the ones it
  holds back.
- [`.github/dependabot.yml`](../.github/dependabot.yml), with `cooldown`, for the pull requests
  Dependabot opens (npm packages and GitHub Actions).

What the delay does not cover:

- **What `package-lock.json` already has.** `npm ci` installs the versions of the lockfile
  whatever their age, so a version that was merged stays until another one replaces it. The
  delay keeps new versions out for a while, and does nothing else.
- **npm before 11.10.0**, which ignores the setting. npm 10, which the Node.js version of
  `.nvmrc` comes with, does so without a word, as do npm 11.0 and 11.1; npm 11.2 to 11.9 only
  warn about a setting they do not know. `npm run ncu-update` therefore stops when the npm
  that runs it is older than 11.17.0, the first version that also has the exception described
  under [An urgent security fix](#an-urgent-security-fix). Nothing checks the other commands
  (`npm install`, `npm audit fix`, `npm update <package>`): look at `npm --version` before any
  command that changes `package-lock.json`. Current Node.js 24 releases come with such an npm.
  For another Node.js, `npm install --global npm@<version>` installs one: name a version that
  is at least 7 days old (`npm view npm time`), since the npm that runs this command is the one
  that ignores the delay.
- **This project's own package.** `npm run benchmark`, `npm run size` and the release compare
  the code with the version of `properties-file` that is on npm, and fetch it with
  `--min-release-age=0`: the delay would otherwise refuse it for 7 days after each release.
- **A malicious version that nobody reports within 7 days**, and a package that is harmful
  from its first version.
- **GitHub Actions between two pull requests of Dependabot.** The workflows name each action
  by a tag (`actions/checkout@v7`), which its owner can move to other code at any time.
- **Fixes.** The version that fixes a vulnerability waits like any other, hence the exception
  below.

### Updating

```bash
npm --version                               # 11.17.0 or later
npm run ncu                                 # What can be updated, and what the delay holds back
npm run ncu-update -- --reject typescript   # Write the new versions to package.json
npm install                                 # Update package-lock.json and node_modules
npm audit fix                               # Take the fixes (exit code 1 while an advisory is left)
npm run build                               # The gate
```

Five things to know:

- **`typescript` stays at version 6**, which `npm run ncu` keeps offering to replace, hence
  `--reject typescript`. TypeScript 7 has no stable JavaScript API (`npm view typescript@7 main`
  prints nothing, and its `exports` has no API outside `unstable/`), and `ts-jest` and
  `typescript-eslint` both need one: the hold ends when
  `npm view ts-jest peerDependencies.typescript` and
  `npm view typescript-eslint peerDependencies.typescript` print ranges that include the new
  version. The build's type checks of the entry points
  (`src/build-scripts/verify-entry-types.ts`) use that API as well, one of them with a
  resolution mode (`node10`) that TypeScript 6 deprecates and TypeScript 7 no longer has: they
  have to work with the new version too, or be replaced, before the hold ends.
- **`package-lock.json` is updated from the one that is committed.** It is never deleted and
  written again, and `npm update` is never run without the name of a package: both make npm
  write a new one, as `"lockfileVersion": 3` and with another `type-fest` (0.21.3) at the root
  of `node_modules`, which the declarations of `eslint-import-context` then pick up, and the
  typecheck of `eslint/` fails. A lockfile that changed version is the sign that this
  happened: restore it from git and run `npm install` again. An older npm (10.9.8 and 11.9.0
  do) also removes from the lockfile the `libc` field that a current one writes for the
  packages built for one C library.
- **The packages that come with the dependencies stay at the version of the lockfile** until
  an update of a dependency or `npm audit fix` moves them, since `npm update` is not run for
  all of them at once. `npm update <package>` updates one of them: every copy of it the
  lockfile has, each within what its dependent accepts, but for the kind of copy the next
  point is about.
- **`npm audit fix` and `npm update <package>` can leave a copy of a package under another
  package** (`node_modules/<a>/node_modules/<b>` in the lockfile), vulnerable or only older,
  although a version that `<a>` accepts is at the root. Removing that entry from the
  `packages` of `package-lock.json`, then running `npm install`, makes npm choose again for
  `<a>`, which then uses the copy at the root.
- **`npm audit fix --force` is never run**, although `npm audit` suggests it: it replaces a
  dependency of `package.json` with another major version, which today means an older Jest.

Once such copies are dealt with, what `npm audit` still reports is one of two things. A fix
that is younger than 7 days, which `npm audit fix` leaves out, and not always with a warning:
the next update takes it once it is old enough, and
[An urgent security fix](#an-urgent-security-fix) is for the one that cannot wait. Or a fix
outside the range a dependent accepts: it waits for that dependent, or gets an entry under
[Dependency Overrides](#dependency-overrides) when it cannot wait.

### An urgent security fix

When the version that fixes a vulnerability was published less than 7 days ago, npm does not
see it: `npm audit fix` leaves the vulnerable version where it is, and
`npm install <package>@<version>` stops with `ETARGET` (`No matching version found for … with a
date before …`).

**Decide first whether it can wait**, which costs 7 days at most. Everything here is a
development tool. An advisory about what a tool does with input it does not trust (a pattern
or a file that makes it slow, a path it should have refused) rarely applies to a tool that only
reads this repository. A fix that cannot wait is one for a version that is itself harmful
(malware in a version the lockfile has), or for a flaw that the build or the workflows of this
repository do expose.

**To take it now**, make the exception for that package alone, as an option of that one
command:

```bash
npm --version   # 11.17.0 or later

# The version to take. For a dependency of package.json, it is the fixed version. For a
# package that came with one (it is not in package.json), npm takes the newest version its
# dependents accept, which can be newer than the fixed one: `npm view <package> time` lists
# the versions and their dates.
#
# What that version changes, before it is installed (this only downloads the two versions):
npm diff --diff=<package>@<installed version> --diff=<package>@<new version> --min-release-age=0

# A dependency of package.json:
npm install <package>@<new version> --min-release-age-exclude=<package>

# A package that came with one:
npm update <package> --min-release-age-exclude=<package>
```

The delay is what gives others the time to look at a version before it runs here, so look at
this one yourself, and check that it has the fix the advisory describes. A package that came
with a dependency can have several copies in the lockfile (`npm explain <package>` lists
them), on different major versions: the exception is for all of them, and `npm update` moves
each one within what its dependent accepts, so there is one version to read for each.
`--min-release-age=0` would lift the delay for every package: keep it for `npm diff`, which
installs nothing.

The packages the new version depends on still wait their 7 days, which matters for packages
that are published together. When the new version needs one of them, npm stops with `ETARGET`
and names it. When it is optional, npm says nothing: `@swc/core` comes with a
`@swc/core-<platform>` package of the same version for each platform, and with
`--min-release-age-exclude=@swc/core` alone, npm writes the new `@swc/core` to the lockfile and
removes every one of those packages from it. Name them in the exception too, with one option
for each or with a pattern: `--min-release-age-exclude='@swc/core*'`, and for `rollup`,
`--min-release-age-exclude=rollup --min-release-age-exclude='@rollup/*'`. A pattern lets in
every package it matches: each one that the lockfile then has at a version younger than 7
days is to be read like the first, or, when it only holds a binary, checked to be the version
of the package it comes with.

Do not add `--package-lock-only` to these commands: npm 11.21.3 then records the new version
as installed without installing it, and the `npm install` that follows changes nothing.

**Then check that the exception is gone**, and that the fix is in:

- `git diff package-lock.json` moves the packages of the exception to the versions you read,
  and removes no package. Another package that it moves went to a version that is at least 7
  days old (`npm view <package> time`): npm chose again for it, within the delay.
  `git status --short` shows `package-lock.json` (and `package.json` when the package is
  listed in it) and nothing else.
- `npm config get min-release-age` prints `7` and `npm config get min-release-age-exclude`
  prints an empty line.
- The exception is never written in a file: not in `.npmrc` (the test fails on it), not with
  `npm config set`, which writes it in the `.npmrc` of your home directory, for every project
  and for good, and not as an `exclude` in the `cooldown` of `dependabot.yml` (the test fails
  on it too).
- `npm audit` no longer reports the advisory, and `npm run build` passes. When it still
  reports it, a copy of the package was left where it is: under another package that would
  accept the version at the root, which [Updating](#updating) says what to do with, or under
  one that accepts no fixed version, which waits for it.

`npm ci`, `npm install`, `npm audit fix` and `npm update <another package>` leave the fixed
version alone while it is younger than 7 days. `npm update` without the name of a package
would put back the older version of a package that came with a dependency, one more reason
never to run it. For a dependency of `package.json`, `npm update`, with or without its name,
stops with `ETARGET` until then.

If Dependabot security updates are enabled for the repository, Dependabot opens the pull
request for such a fix by itself: its security updates do not wait for the `cooldown`, and
neither does any other package such an update brings, since Dependabot then runs npm with
`--min-release-age=0`. Read the `package-lock.json` of such a pull request as above before
merging it.

## Dependency Overrides

`package.json` cannot hold comments, so each entry of its `overrides` is explained here. An
override is a workaround with an end date: when adding one, add its entry below, and remove both
together.

### `eslint-plugin-tsdoc` → `@typescript-eslint/utils`

- **What it does**: makes `eslint-plugin-tsdoc` use the `@typescript-eslint/utils` installed for
  `typescript-eslint` (`$typescript-eslint` means "the version of our `typescript-eslint`
  dependency", so the override follows that dependency's upgrades by itself). It applies to
  every version of the plugin and overrules whatever range the plugin asks for, so run the check
  under "When to remove it" each time the plugin is upgraded.
- **What happens without it**: `eslint-plugin-tsdoc` 0.5.4 depends on
  `@typescript-eslint/utils` `~8.56.0`, a range the version installed here is outside of, so npm
  installs a second set of `@typescript-eslint` packages (8.56.x) under the plugin. Those require
  `typescript` `>=4.8.4 <6.0.0` as a peer (`@typescript-eslint` accepts TypeScript 6 since
  8.58.0) and this project uses TypeScript 6, so npm also installs a second TypeScript (5.9.x)
  under the plugin, only to satisfy that range. Before the override, the lockfile was written
  with `--legacy-peer-deps`, which leaves that second TypeScript out: a plain `npm ci` then
  failed with `Missing: typescript@5.9.3 from lock file`, and the workflows had to pass the flag.
- **Upstream**: [microsoft/tsdoc#470](https://github.com/microsoft/tsdoc/issues/470) (the request
  for TypeScript 6 support), with two open pull requests that raise the dependency:
  [microsoft/tsdoc#472](https://github.com/microsoft/tsdoc/pull/472) (to `~8.58.0`) and
  [microsoft/tsdoc#474](https://github.com/microsoft/tsdoc/pull/474) (to `~8.61.1`).
- **When to remove it**: once a published `eslint-plugin-tsdoc` depends on a
  `@typescript-eslint/utils` whose `typescript` peer range includes the TypeScript version used
  here. Two commands answer that without installing anything:

  ```bash
  npm view eslint-plugin-tsdoc dependencies.@typescript-eslint/utils  # the range, e.g. ~8.56.0
  npm view "@typescript-eslint/utils@~8.56.0" peerDependencies.typescript  # with that range
  ```

  If the `typescript` range printed for the newest matching version includes this project's
  TypeScript, the override can go: upgrade the plugin, remove the override and this entry, run
  `npm install`, and check that `npm ls typescript` shows no TypeScript other than this
  project's under `eslint-plugin-tsdoc` (if it does, undo as described below). A second set of
  `@typescript-eslint` packages under the plugin is expected from then on, whenever the plugin's
  range does not include the version of our `typescript-eslint`.

  Do not find out by removing the override in the working copy instead. `npm ci` succeeding
  proves nothing: it accepts any lockfile that plain npm wrote, second TypeScript included. And
  putting the override back followed by `npm install` does not undo the removal, because npm
  does not apply an override to packages that are already in the lockfile. To undo it, restore
  both files from git (`git checkout HEAD -- package.json package-lock.json`), then run `npm ci`
  so that `node_modules` matches the lockfile again.

## Pull Request Checklist

- [ ] `npm run build` passes (includes linting, unused-code and package checks, tests, 100% coverage, and size measurement)
- [ ] Performance-sensitive changes include `npm run benchmark` results
- [ ] Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/)
      (the release brief lists them for whoever writes the release notes)
