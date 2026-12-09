import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { isAbsolute, join, relative } from 'node:path'

import {
  KEHIKOT_DIR,
  TREE_MODULES,
  flatten,
  kehikotDir,
  moduleDir,
  moduleFolder,
  nodeOf,
  projectFile,
  projectKey,
  readProjectFile,
  resolveSource,
  rooted,
  spaceIdsOf,
  spaceOfHeld,
  spaceOfKehikotPath,
  within,
  type CitationView,
  type Nested,
  type SpaceHold,
  type SpaceLike,
  type SpaceNode,
  type SubtreeNode,
} from 'kehikot-module-protocol'
import { copyIntoTree, ensureModuleDir, movedIntoTree, projectOnTree, readSubtree } from 'kehikot-module-protocol/serve'

import { HISTORY_PER_DECK, MAX_DECK_CHARS, SLUG, type DeckFile, type DeckSummary, type HistoryEntry } from './deck/api.ts'
import { emptySlide, parseDeck, retitle, serialiseDeck, slugFor } from './deck/format.ts'
import { ID } from './manifest.ts'

/**
 * This module's material, kept inside the project it is about: one Markdown
 * file per deck at `<project>/.kehikot/slides/<slug>.md`, and the undo trail
 * of agent writes at `<project>/.kehikot/slides/history.json`.
 *
 * Once the host has moved the project's `.kehikot` to the tree of spaces, each space keeps its own decks in its
 * folder, `<space>/modules/slides/<slug>.md` (Root's in `.kehikot/modules/slides/`), and the undo trail is Root's.
 * A space's list is its own decks followed by each sub-space's, nested like the tree (`listDecks`); Root lists every
 * deck. A slug names one deck in the whole project, so every door finds a deck by walking the tree (`deckSpace`). The
 * flat folder moves in once (`moveIntoTree`), switched by `moved.json`, and is kept for the person to remove. Where
 * the tree is comes from the host (`spaces.tree`), held per project by `holdTree`.
 *
 * There is no default project: with no project every read is empty and every
 * write is refused, because a guessed folder is one where work is written and
 * never seen again. Both sides are realpath'd before the containment check, so
 * a `.kehikot` (or a deck file) that is a symlink out of the project is refused
 * rather than followed.
 */

/** A refusal. `status` is the HTTP status the door answers with; a conflict carries what is there now. */
export type Failure = { ok: false; error: string; status?: number; version?: string | null; text?: string | null }
export type Result<T> = { ok: true; value: T } | Failure

export const HISTORY_FILE = 'history.json'

export const NO_PROJECT =
  'Nothing has said which project this is, so there is nowhere to keep a deck. Open a project in the host, '
  + 'or send project: the absolute directory of the project.'

/** The opaque version of a deck's text: what a client sends back as `base`. */
export function versionOf(text: string): string {
  return createHash('sha1').update(text).digest('hex').slice(0, 16)
}

/** A sentence when `slug` is not a deck name, else null. */
export function badSlug(slug: unknown): string | null {
  if (typeof slug !== 'string' || !SLUG.test(slug)) {
    return `"${String(slug ?? '').slice(0, 80)}" is not a deck name: lowercase letters, digits and dashes, starting with a letter or digit.`
  }
  return null
}

function cleanTitle(title: unknown): Result<string> {
  const clean = typeof title === 'string' ? title.replace(/\s+/g, ' ').trim() : ''
  if (!clean) return { ok: false, error: 'A deck needs a title.' }
  if (clean.length > 200) return { ok: false, error: 'That title is longer than 200 characters.' }
  return { ok: true, value: clean }
}

function tooLong(text: string): Failure | null {
  return text.length > MAX_DECK_CHARS
    ? { ok: false, status: 413, error: `That deck is longer than ${MAX_DECK_CHARS} characters, which is more than this module keeps.` }
    : null
}

/* ------------------------------------------------------------------ *
 * The tree of spaces
 * ------------------------------------------------------------------ */

/** The project's tree of spaces as the host answers `spaces.tree`: its `holds` say which space holds each epic now. */
export interface TreeAt {
  tree: readonly SpaceNode[]
  holds: readonly SpaceHold[]
}

const NO_TREE =
  'This project keeps its decks in its tree of spaces, and no Kehikot host said what that tree is, so nothing was read or written. Open the project in Kehikot.'
const NOT_IN_TREE = 'That space is not in the tree of spaces any more. Nothing was read or written; open it again.'

/* The tree the host last said for each project (by its realpath'd folder). The doors ask before they read or write. */
const trees = new Map<string, TreeAt>()

/** Hold the tree the host said for this project, for every read and write that follows; null forgets it. */
export function holdTree(project: string | null | undefined, at: TreeAt | null): void {
  const root = projectRoot(project)
  if (!root.ok) return
  if (at) trees.set(root.value, at)
  else trees.delete(root.value)
}

/** The tree held for this project, once the host has moved it to the tree; null before that. */
export function heldTree(project: string | null | undefined): TreeAt | null {
  const root = projectRoot(project)
  return root.ok && projectOnTree(root.value) ? (trees.get(root.value) ?? null) : null
}

/**
 * Where this project's decks are: `at` null is the flat folder (a project not on the tree, or one the host moved
 * whose tree this module has not been told yet); else the tree, after this module's flat folder has moved into it.
 */
function located(project: string | null | undefined): Result<{ root: string; at: TreeAt | null }> {
  const root = projectRoot(project)
  if (!root.ok) return root
  if (!projectOnTree(root.value)) return { ok: true, value: { root: root.value, at: null } }
  const at = trees.get(root.value) ?? null
  if (!movedIntoTree(root.value, ID)) {
    if (!at) return { ok: true, value: { root: root.value, at: null } }
    const moved = moveIntoTree(root.value, at)
    if (!moved.ok) return moved
  }
  return at ? { ok: true, value: { root: root.value, at } } : { ok: false, error: NO_TREE }
}

/** Every space of the project, Root first, in the tree's order: THE walk, from the protocol's subtree core. */
function everySpace(at: TreeAt): SubtreeNode[] {
  return flatten(rooted(at.tree)).map((one) => one.node)
}

/** One space's slides folder, made when `make` (only this module's folder, in a space the host made). */
function spaceDir(root: string, ids: readonly string[], make: boolean): Result<string> {
  if (make) {
    try {
      ensureModuleDir(root, ID, [...ids])
    } catch (error) {
      return { ok: false, error: `${(error as Error).message} Nothing was changed.` }
    }
  }
  return { ok: true, value: moduleDir(root, ID, [...ids])! }
}

/** The space whose folder keeps the deck `slug`, walking the whole tree in its order; null when none does. */
function deckSpace(root: string, at: TreeAt, slug: string): SubtreeNode | null {
  return everySpace(at).find((node) => existsSync(join(moduleDir(root, ID, node.ids)!, `${slug}.md`))) ?? null
}

/**
 * The space a deck tagged `epic` belongs to: the space that holds that epic now (`spaceOfHeld`), else the one space
 * of that id anywhere in the tree (a sub-space's deck is tagged with its own id), else Root.
 */
function spaceOfTag(at: TreeAt, tag: string | null): string[] {
  if (!tag) return []
  const held = spaceOfHeld(at.holds, tag)
  if (held && nodeOf(at.tree, held)) return held
  const named = everySpace(at).filter((node) => node.id === tag)
  return named.length === 1 ? named[0]!.ids : []
}

/**
 * The flat folder moved into the tree, once: each deck into the space its `epic` tag names (`spaceOfTag`), and
 * everything else (the undo trail and the proposals book) into Root. Through the protocol's one move (staged, read
 * back, switched by `moved.json` last); the flat folder is kept for the person to remove.
 */
export function moveIntoTree(project: string | null | undefined, at: TreeAt): Result<null> {
  const root = projectRoot(project)
  if (!root.ok) return root
  if (movedIntoTree(root.value, ID)) return { ok: true, value: null }
  const flat = moduleDir(root.value, ID)!
  const names = existsSync(flat) ? readdirSync(flat) : []
  const pieces = names.map((name) => {
    const slug = name.endsWith('.md') ? name.slice(0, -3) : ''
    let space: string[] = []
    if (SLUG.test(slug)) {
      try {
        space = spaceOfTag(at, parseDeck(readFileSync(join(flat, name), 'utf8'), slug).epic)
      } catch {
        space = []
      }
    }
    return { from: name, to: { space, path: name } }
  })
  const done = copyIntoTree(root.value, ID, pieces)
  return done.outcome === 'refused' ? { ok: false, error: done.why } : { ok: true, value: null }
}

/**
 * What the deck watcher looks at in this project (`live.ts`): the flat slides folder, or, on the tree, the whole
 * `.kehikot` (recursively), where only a change under a `modules/slides/` is news.
 */
export function watchedOf(project: string | null | undefined): Result<{ root: string; path: string; under: string | null }> {
  const where = located(project)
  if (!where.ok) return where
  const { root, at } = where.value
  if (at) return { ok: true, value: { root, path: kehikotDir(root)!, under: `${TREE_MODULES}/${moduleFolder(ID)}/` } }
  const dir = slidesDir(root, false)
  return dir.ok ? { ok: true, value: { root, path: dir.value.dir, under: null } } : dir
}

/** Every deck file of the project, whichever space keeps it: slug to path. For the watcher's versions. */
export function deckFiles(project: string | null | undefined): Map<string, string> {
  const found = new Map<string, string>()
  const where = located(project)
  if (!where.ok) return found
  const { root, at } = where.value
  const dirs = at ? everySpace(at).map((node) => moduleDir(root, ID, node.ids)!) : [moduleDir(root, ID)!]
  for (const dir of dirs) for (const slug of slugsIn(dir)) if (!found.has(slug)) found.set(slug, join(dir, `${slug}.md`))
  return found
}

/** The deck slugs in one folder. */
function slugsIn(dir: string): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .map((name) => (name.endsWith('.md') ? name.slice(0, -3) : ''))
    .filter((slug) => SLUG.test(slug))
}

/* ------------------------------------------------------------------ *
 * Decks
 * ------------------------------------------------------------------ */

/**
 * Every deck in a project, most recently changed first. On the tree, the decks of the space `view` (Root when null)
 * and every space under it: each space's own, most recently changed first, then each sub-space's the same way,
 * nested like the tree in its order. Each says the space that keeps it.
 */
export function listDecks(project: string | null | undefined, view: SpaceLike | null = null): Result<DeckSummary[]> {
  const where = located(project)
  if (!where.ok) return where
  const { root, at } = where.value
  if (!at) {
    const dir = slidesDir(root, false)
    return dir.ok ? { ok: true, value: summariesIn(root, dir.value.dir, null) } : dir
  }
  const nested = readSubtree(root, ID, at.tree, view, (dir, node) => summariesIn(root, dir, node.path))
  if (!nested) return { ok: false, status: 404, error: NOT_IN_TREE }
  const decks: DeckSummary[] = []
  const gather = (one: Nested<DeckSummary[]>): void => {
    decks.push(...(one.own ?? []))
    for (const child of one.children) gather(child)
  }
  gather(nested)
  return { ok: true, value: decks }
}

/** The decks in one folder, most recently changed first; `space` is the space that keeps them, null off the tree. */
function summariesIn(root: string, dir: string, space: { id: string; name: string }[] | null): DeckSummary[] {
  const decks: DeckSummary[] = []
  for (const slug of slugsIn(dir)) {
    const file = join(dir, `${slug}.md`)
    if (escapes(root, file)) continue
    try {
      const stat = statSync(file)
      if (!stat.isFile()) continue
      const deck = parseDeck(readFileSync(file, 'utf8'), slug)
      decks.push({ slug, title: deck.title, epic: deck.epic, slides: deck.slides.length, updated: stat.mtimeMs, ...(space ? { space: space.map(({ id, name }) => ({ id, name })) } : {}) })
    } catch {
      /* A file that vanished between the listing and the read is not a deck any more. */
    }
  }
  decks.sort((a, b) => b.updated - a.updated || a.slug.localeCompare(b.slug))
  return decks
}

export function readDeck(project: string | null | undefined, slug: string): Result<DeckFile> {
  const file = deckFile(project, slug, false)
  if (!file.ok) return file
  if (!existsSync(file.value)) return missing(slug)
  const text = readFileSync(file.value, 'utf8')
  return { ok: true, value: { slug, text, version: versionOf(text) } }
}

/**
 * Replace a deck's text. With `base`, refused as a conflict (carrying what is
 * there now) unless the deck is still at that version. The deck must exist:
 * `createDeck` makes one.
 */
export function writeDeck(
  project: string | null | undefined,
  slug: string,
  text: string,
  base?: string | null,
): Result<{ version: string }> {
  if (typeof text !== 'string') return { ok: false, error: 'A deck is Markdown text, and that was not text.' }
  const long = tooLong(text)
  if (long) return long
  const file = deckFile(project, slug, true)
  if (!file.ok) return file
  const now = existsSync(file.value) ? readFileSync(file.value, 'utf8') : null
  const version = now === null ? null : versionOf(now)
  if (typeof base === 'string' && base !== version) {
    return {
      ok: false,
      status: 409,
      error:
        version === null
          ? `The deck "${slug}" was deleted while you were editing it. Nothing was written.`
          : `The deck "${slug}" changed since you opened it. Nothing was written; the deck as it is now came back with this answer.`,
      version,
      text: now,
    }
  }
  if (now === null) return missing(slug)
  put(file.value, text)
  return { ok: true, value: { version: versionOf(text) } }
}

/**
 * A new deck with one title slide, under a slug made from the title (-2, -3… when taken anywhere in the project).
 * On the tree it is kept in `space` (Root when null).
 */
export function createDeck(
  project: string | null | undefined,
  title: string,
  epic?: string | null,
  space: SpaceLike | null = null,
): Result<{ slug: string; version: string; text: string }> {
  const clean = cleanTitle(title)
  if (!clean.ok) return clean
  const wantEpic = typeof epic === 'string' && epic.trim() ? epic.trim() : null
  if (wantEpic !== null && !SLUG.test(wantEpic)) {
    return { ok: false, error: `"${wantEpic.slice(0, 80)}" is not an epic slug: lowercase letters, digits and dashes, as list_epics spells it.` }
  }
  const taken = deckFiles(project)
  const stem = slugFor(clean.value)
  let slug = stem
  for (let n = 2; taken.has(slug); n++) slug = `${stem}-${n}`
  const file = deckFile(project, slug, true, space)
  if (!file.ok) return file
  const text = serialiseDeck({
    title: clean.value,
    epic: wantEpic,
    aspect: '16:9',
    slides: [{ ...emptySlide(), layout: 'title', body: `# ${clean.value}` }],
  })
  put(file.value, text)
  return { ok: true, value: { slug, version: versionOf(text), text } }
}

/** Change the deck's front-matter title. The slug, and so the file, stay. */
export function retitleDeck(project: string | null | undefined, slug: string, title: string): Result<{ version: string }> {
  const clean = cleanTitle(title)
  if (!clean.ok) return clean
  const read = readDeck(project, slug)
  if (!read.ok) return read
  return writeDeck(project, slug, retitle(read.value.text, clean.value))
}

/** Remove a deck's file and its undo trail. */
export function deleteDeck(project: string | null | undefined, slug: string): Result<null> {
  const removed = removeDeck(project, slug)
  if (!removed.ok) return removed
  const trail = loadHistory(project)
  if (trail.ok && trail.value.entries.some((one) => one.slug === slug)) {
    saveHistory(trail.value, trail.value.entries.filter((one) => one.slug !== slug))
  }
  return { ok: true, value: null }
}

function removeDeck(project: string | null | undefined, slug: string): Result<null> {
  const file = deckFile(project, slug, false)
  if (!file.ok) return file
  if (!existsSync(file.value)) return missing(slug)
  rmSync(file.value)
  return { ok: true, value: null }
}

/* ------------------------------------------------------------------ *
 * Citations
 * ------------------------------------------------------------------ */

/** The largest file a citation is looked for in. A document's chapter is far smaller. */
const MAX_CITED_BYTES = 5_000_000

/**
 * A project file's text, for finding a quote in, or null when it is not read.
 * The path is a deck's, and a deck can arrive with a cloned project, so it is a
 * stranger's string. Refused, all alike:
 *
 * - an absolute path, `..`, and any dot-file or dot-folder on the way, as
 *   written AND as resolved, except under `documents` — the folder the
 *   project's document provider keeps its documents in, relative to the
 *   project, as its descriptor says — which is what a slide cites;
 * - anything resolving outside the project, through a link at any segment;
 * - what is missing, not a file, or over {@link MAX_CITED_BYTES}.
 */
export function citedText(root: string, path: string, documents: DocumentsWhere = null): string | null {
  if (!path || path.length > 1000 || path.includes('\0') || isAbsolute(path)) return null
  const written = path.replace(/\\/g, '/').replace(/^(\.\/)+/, '')
  if (hidden(written.split('/'), documents)) return null
  try {
    /* Every segment resolved, so a folder that is a link is judged by where it leads. */
    const real = realpathSync(join(root, written))
    if (!within(root, real) || real === root || hidden(relative(root, real).split('/'), documents)) return null
    const stat = statSync(real)
    if (!stat.isFile() || stat.size > MAX_CITED_BYTES) return null
    return readFileSync(real, 'utf8')
  } catch {
    return null
  }
}

/* ------------------------------------------------------------------ *
 * Pictures
 * ------------------------------------------------------------------ */

/** The largest picture a slide is served. A figure is far smaller. */
export const MAX_PICTURE_BYTES = 10_000_000

const starts = (bytes: Uint8Array, at: number, ...want: number[]) => want.every((byte, i) => bytes[at + i] === byte)
const ascii = (text: string) => [...text].map((one) => one.charCodeAt(0))

/**
 * What a slide may show from the project: by extension, the type it is sent
 * as, and what its first bytes must be. Both have to agree, so a file renamed
 * to `.png` is not served as one. `pdf` is here because a document's figures are
 * PDFs; only WebKit (the desktop app) draws one in an `<img>`.
 */
const PICTURES: Record<string, { type: string; looks: (bytes: Uint8Array) => boolean }> = {
  png: { type: 'image/png', looks: (b) => starts(b, 0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a) },
  jpg: { type: 'image/jpeg', looks: (b) => starts(b, 0, 0xff, 0xd8, 0xff) },
  jpeg: { type: 'image/jpeg', looks: (b) => starts(b, 0, 0xff, 0xd8, 0xff) },
  gif: { type: 'image/gif', looks: (b) => starts(b, 0, ...ascii('GIF87a')) || starts(b, 0, ...ascii('GIF89a')) },
  webp: { type: 'image/webp', looks: (b) => starts(b, 0, ...ascii('RIFF')) && starts(b, 8, ...ascii('WEBP')) },
  pdf: { type: 'application/pdf', looks: (b) => starts(b, 0, ...ascii('%PDF-')) },
  /* Markup, so no magic number: it has to open as XML and have an <svg> element near the top. */
  svg: {
    type: 'image/svg+xml',
    looks: (b) => {
      const head = Buffer.from(b.subarray(0, 2048)).toString('utf8').replace(/^﻿/, '').trimStart()
      return head.startsWith('<') && /<svg[\s>]/i.test(head)
    },
  },
}

/**
 * Does this path go through a dot-file or dot-folder (`.git`, `.env`, `..`)? The one exception is
 * `documents`: the folder, relative to the project, where the project's document provider keeps its
 * documents and their figures (`documentsFolder` of its `document.proposals` descriptor). It is what a
 * slide cites and shows. None given, no exception.
 */
function hidden(segments: string[], documents: DocumentsWhere): boolean {
  const where = typeof documents === 'string' ? { folder: documents, module: null } : documents
  const open = where ? where.folder.replace(/\\/g, '/').split('/').filter((one) => one && one !== '.') : []
  /* A folder that says `..` anywhere is no exception at all. */
  const usable = open.length > 0 && !open.includes('..') && open.every((name, i) => segments[i] === name)
  /* On the tree the provider's folder is `.kehikot` itself: only its own module folder is the exception, in every space
     at any depth (`spaceOfKehikotPath`), and its flat folder from before the tree — never another module's. */
  const theirs = !where?.module || providersFile(segments, where.module)
  const rest = usable && theirs ? segments.slice(open.length) : segments
  return rest.some((one) => one.startsWith('.'))
}

/** Whether a project-relative path is in the document provider's own module folder: any space's, Root's, or its flat one. */
function providersFile(segments: string[], module: string): boolean {
  if (segments[0] !== KEHIKOT_DIR) return false
  if (segments[1] === module) return true
  return spaceOfKehikotPath(segments.join('/'))?.module === module
}

/**
 * Where the project's document provider keeps its files, as a slide may read and show them: the folder relative to the
 * project (`documentsFolder` of its descriptor), and — when that folder is `.kehikot` itself, the tree's one document —
 * the provider's module folder name, which narrows it to `<space>/modules/<it>/` at any depth. A bare string is a folder.
 */
export type DocumentsWhere = string | { folder: string; module?: string | null } | null

/** What rides with every picture. `style-src` lets an SVG's own `<style>` colour it; nothing in it can load or run. */
export const PICTURE_HEADERS: Record<string, string> = {
  'cache-control': 'private, max-age=60',
  'x-content-type-options': 'nosniff',
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  'cross-origin-resource-policy': 'same-origin',
  /* An `<img>` takes no notice of this; an address opened on its own is saved rather than shown. */
  'content-disposition': 'attachment',
}

/**
 * A picture in the project that a slide names, or null when it is not served.
 * The path is a deck's, and a deck can arrive with a cloned project, so it is a
 * stranger's string. Refused, all alike:
 *
 * - a project that is not one with a slides folder: decks are the only thing
 *   that names a picture, so no other directory is read through this door;
 * - an absolute path, `..`, and any dot-file or dot-folder on the way, as
 *   written AND as resolved, except under `documents` (as {@link citedText}
 *   says), where a document's figures are;
 * - anything resolving outside the project, through a link at any segment;
 * - what is not a picture by its extension, or whose bytes are not that type;
 * - what is missing, not a file, empty, or over {@link MAX_PICTURE_BYTES}.
 */
export function pictureBytes(project: string | null | undefined, path: string, documents: DocumentsWhere = null): { bytes: Uint8Array; type: string } | null {
  const slides = slidesDir(project, false)
  if (!slides.ok || !existsSync(slides.value.dir)) return null
  const root = slides.value.root
  const kind = PICTURES[/\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase() ?? '']
  if (!kind || path.length > 1000 || path.includes('\0') || isAbsolute(path)) return null
  const written = path.replace(/\\/g, '/').replace(/^(\.\/)+/, '')
  if (hidden(written.split('/'), documents)) return null
  try {
    /* Every segment resolved, so a folder that is a link out of the project is refused like a file that is one. */
    const real = realpathSync(join(root, written))
    if (!within(root, real) || real === root || hidden(relative(root, real).split('/'), documents)) return null
    const stat = statSync(real)
    if (!stat.isFile() || stat.size === 0 || stat.size > MAX_PICTURE_BYTES) return null
    const bytes = readFileSync(real)
    return kind.looks(bytes) ? { bytes, type: kind.type } : null
  } catch {
    return null
  }
}

/** The largest passage a selection can be cited from, in bytes. */
export const MAX_CITED_SLICE = 4000

/**
 * The exact words between two byte offsets of a project file: what a reader
 * selected in the document, as the source has it rather than as it was drawn.
 *
 * Only for a project that has a slides folder: a deck is the only thing a
 * passage is cited into, so no other directory is read through this door. The
 * file itself is confined as {@link citedText} says.
 */
export function citedSlice(project: string | null | undefined, path: string, from: number, to: number, documents: DocumentsWhere = null): Result<string> {
  const slides = slidesDir(project, false)
  if (!slides.ok) return slides
  if (!existsSync(slides.value.dir)) return { ok: false, status: 404, error: 'This project has no decks, so there is nothing to cite into.' }
  const root = slides.value.root
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to <= from) return { ok: false, error: 'from and to are byte offsets, to after from.' }
  if (to - from > MAX_CITED_SLICE) return { ok: false, error: `That selection is longer than ${MAX_CITED_SLICE} bytes; cite a sentence or two.` }
  const text = citedText(root, path, documents)
  if (text === null) return { ok: false, status: 404, error: `"${path.slice(0, 200)}" is not a readable file inside this project.` }
  const all = Buffer.from(text, 'utf8')
  if (to > all.length) return { ok: false, error: 'That range runs past the end of the file; the document may have changed since it was selected.' }
  return { ok: true, value: all.subarray(from, to).toString('utf8') }
}

/** Every slide's sources, each looked for in its file. Indexed like the slides. */
export function citations(project: string | null | undefined, slug: string, documents: DocumentsWhere = null): Result<CitationView[][]> {
  const root = projectRoot(project)
  if (!root.ok) return root
  const deck = readDeck(root.value, slug)
  if (!deck.ok) return deck
  const files = new Map<string, string | null>()
  const textOf = (path: string) => {
    if (!files.has(path)) files.set(path, citedText(root.value, path, documents))
    return files.get(path) ?? null
  }
  return { ok: true, value: parseDeck(deck.value.text, slug).slides.map((slide) => slide.sources.map((one) => resolveSource(one, textOf(one.path)))) }
}

/* ------------------------------------------------------------------ *
 * The undo trail
 * ------------------------------------------------------------------ */

/**
 * One entry as kept. The deck's text before the write is not in the entry: it is a file of its own under
 * `history/`, named by the hash of the text (`kept`), written once however many entries name it. So a write rewrites
 * a small list of entries instead of a list carrying up to {@link HISTORY_PER_DECK} whole decks, and two entries with
 * the same text before them share one file. No `kept` means the write created the deck.
 */
export interface Kept extends HistoryEntry {
  kept?: string
  /** How the text before was kept until 1.15.1: inline. Still read, and moved out to its file the next time the trail is written. */
  before?: string | null
  /** On the tree: the space that kept the deck, so undoing its removal puts it back there. */
  space?: string[]
}

/** The folder beside the trail holding the texts it can put back. */
export const BEFORES_DIR = 'history'

const HASH = /^[0-9a-f]{32}$/

export interface Recorded {
  agent: string
  summary: string
}

/**
 * Write a deck and remember what it was, so a person can undo it. Every write
 * an agent makes goes through here. `text` null removes the deck; a deck that
 * does not exist yet is created, on the tree in `space` (Root when null).
 *
 * A write that changes nothing (the same text again, or removing a deck that is not there) writes nothing and
 * records nothing: there is nothing to undo. Its `id` is then the deck's latest entry, or '' when it has none.
 */
export function recordedWrite(
  project: string | null | undefined,
  slug: string,
  text: string | null,
  by: Recorded,
  space: SpaceLike | null = null,
): Result<{ version: string | null; id: string }> {
  if (text !== null) {
    const long = tooLong(text)
    if (long) return long
  }
  const kept = deckIdsOf(project, slug) ?? (heldTree(project) ? spaceIdsOf(space) : null)
  const file = deckFile(project, slug, text !== null, kept)
  if (!file.ok) return file
  const previous = existsSync(file.value) ? readFileSync(file.value, 'utf8') : null
  const version = text === null ? null : versionOf(text)
  if (previous === text) return { ok: true, value: { version, id: latestId(project, slug) } }
  if (text === null) {
    if (previous !== null) rmSync(file.value)
  } else {
    put(file.value, text)
  }
  const id = record(project, slug, previous, by, kept)
  return { ok: true, value: { version, id } }
}

/** The id of a deck's newest entry, or ''. */
function latestId(project: string | null | undefined, slug: string): string {
  const trail = loadHistory(project)
  return trail.ok ? (trail.value.entries.findLast((one) => one.slug === slug)?.id ?? '') : ''
}

/**
 * Remember an entry for a write that has happened (`createDeck` made the file;
 * this says an agent did, and that undoing it removes the deck). Keeps the
 * last {@link HISTORY_PER_DECK} entries of each deck.
 */
export function record(
  project: string | null | undefined,
  slug: string,
  before: string | null,
  by: Recorded,
  space: string[] | null = deckIdsOf(project, slug),
): string {
  const id = crypto.randomUUID().slice(0, 8)
  const trail = loadHistory(project, true)
  if (!trail.ok) return id
  const entry: Kept = {
    id,
    slug,
    at: new Date().toISOString(),
    agent: String(by.agent ?? '').trim().slice(0, 80) || 'an agent',
    summary: String(by.summary ?? '').replace(/\s+/g, ' ').trim().slice(0, 300) || 'an edit',
    before,
    ...(space ? { space } : {}),
  }
  const entries = [...trail.value.entries, entry]
  const mine = entries.filter((one) => one.slug === slug)
  const drop = new Set(mine.slice(0, Math.max(0, mine.length - HISTORY_PER_DECK)).map((one) => one.id))
  saveHistory(trail.value, entries.filter((one) => !drop.has(one.id)))
  return id
}

/** A deck's undo trail, newest first, without the previous texts. */
export function history(project: string | null | undefined, slug: string): Result<HistoryEntry[]> {
  const bad = badSlug(slug)
  if (bad) return { ok: false, error: bad }
  const trail = loadHistory(project)
  if (!trail.ok) return trail
  return {
    ok: true,
    value: trail.value.entries
      .filter((one) => one.slug === slug)
      .reverse()
      .map(({ id, slug: s, at, agent, summary }) => ({ id, slug: s, at, agent, summary })),
  }
}

/**
 * Put a deck back to how it was before entry `id`. The undo is itself an
 * entry (by 'person'), so it can be undone in turn. Undoing a creation removes
 * the deck.
 */
export function undo(project: string | null | undefined, slug: string, id: string): Result<{ version: string | null }> {
  const bad = badSlug(slug)
  if (bad) return { ok: false, error: bad }
  const trail = loadHistory(project)
  if (!trail.ok) return trail
  const entry = trail.value.entries.find((one) => one.id === id && one.slug === slug)
  if (!entry) return { ok: false, status: 404, error: `There is no entry "${String(id).slice(0, 40)}" in the history of "${slug}".` }
  const before = beforeOf(trail.value, entry)
  if (!before.ok) return before
  const written = recordedWrite(project, slug, before.value, { agent: 'person', summary: `undo: ${entry.summary}` }, entry.space ?? null)
  return written.ok ? { ok: true, value: { version: written.value.version } } : written
}

/** Where the trail is: its file and the folder of texts beside it. */
interface Trail {
  file: string
  befores: string
}

function loadHistory(project: string | null | undefined, make = false): Result<Trail & { entries: Kept[] }> {
  const dir = slidesDir(project, make)
  if (!dir.ok) return dir
  const file = join(dir.value.dir, HISTORY_FILE)
  const befores = join(dir.value.dir, BEFORES_DIR)
  /* A texts folder that is a link out of the project is refused, like every other path here. */
  const away = existsSync(befores) ? escapes(dir.value.root, befores) : null
  if (away) return { ok: false, error: away }
  if (!existsSync(file)) return { ok: true, value: { file, befores, entries: [] } }
  const escaped = escapes(dir.value.root, file)
  if (escaped) return { ok: false, error: escaped }
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { entries?: unknown }
    const entries = Array.isArray(parsed.entries) ? (parsed.entries as Kept[]) : []
    return { ok: true, value: { file, befores, entries } }
  } catch {
    return { ok: false, error: `${file} is not readable JSON. Nothing was changed; fix or remove the file.` }
  }
}

/** The text an entry can put back, or null when the write it records created the deck. */
function beforeOf(trail: Trail, entry: Kept): Result<string | null> {
  if (typeof entry.kept !== 'string') return { ok: true, value: typeof entry.before === 'string' ? entry.before : null }
  const file = join(trail.befores, `${entry.kept}.md`)
  if (!HASH.test(entry.kept) || !existsSync(file)) {
    return { ok: false, error: `The text before "${entry.summary}" is no longer kept, so it cannot be put back. Nothing was changed.` }
  }
  return { ok: true, value: readFileSync(file, 'utf8') }
}

/**
 * Write the trail: each text before goes to its own file (written once: the same text is the same name), the list
 * names them, and a file no entry names any more is removed. An unchanged list is not written (`put`).
 */
function saveHistory(trail: Trail, entries: Kept[]): void {
  const stored = entries.map(({ before, ...rest }): Kept => {
    if (typeof before !== 'string') return rest
    const kept = createHash('sha256').update(before).digest('hex').slice(0, 32)
    const file = join(trail.befores, `${kept}.md`)
    if (!existsSync(file)) {
      mkdirSync(trail.befores, { recursive: true })
      put(file, before)
    }
    return { ...rest, kept }
  })
  put(trail.file, `${JSON.stringify({ entries: stored }, null, 1)}\n`)
  if (!existsSync(trail.befores)) return
  const named = new Set(stored.map((one) => one.kept))
  for (const name of readdirSync(trail.befores)) {
    const hash = name.endsWith('.md') ? name.slice(0, -3) : ''
    if (HASH.test(hash) && !named.has(hash)) rmSync(join(trail.befores, name), { force: true })
  }
}

/* ------------------------------------------------------------------ *
 * Where things are, checked
 * ------------------------------------------------------------------ */

const missing = (slug: string): Failure => ({ ok: false, status: 404, error: `There is no deck "${slug}" in this project.` })

/**
 * Written to a temporary file and renamed, so a crash never leaves half a file. A file that already holds exactly
 * this text is not written at all: no change, no write (a work machine's antivirus scans every file that changes).
 */
function put(file: string, text: string): void {
  if (existsSync(file) && readFileSync(file, 'utf8') === text) return
  const temporary = `${file}.${process.pid}.tmp`
  writeFileSync(temporary, text)
  renameSync(temporary, file)
}

/** On the tree, the ids of the space whose folder keeps the deck; null off the tree or when no space keeps it. */
function deckIdsOf(project: string | null | undefined, slug: string): string[] | null {
  const where = located(project)
  if (!where.ok || !where.value.at || badSlug(slug)) return null
  return deckSpace(where.value.root, where.value.at, slug)?.ids ?? null
}

/**
 * A deck's file, checked; `make` creates its folder first. On the tree, the file in whichever space keeps the deck,
 * or, for a deck not kept anywhere yet, in `space` (Root when null).
 */
function deckFile(project: string | null | undefined, slug: string, make: boolean, space: SpaceLike | null = null): Result<string> {
  const bad = badSlug(slug)
  if (bad) return { ok: false, error: bad }
  const where = located(project)
  if (!where.ok) return where
  const { root, at } = where.value
  let dir: string
  if (at) {
    const held = deckSpace(root, at, slug)
    const ids = held ? held.ids : spaceIdsOf(space)
    if (!held && !nodeOf(at.tree, ids)) return { ok: false, error: NOT_IN_TREE }
    const made = spaceDir(root, ids, make && !held)
    if (!made.ok) return made
    dir = made.value
  } else {
    const flat = slidesDir(root, make)
    if (!flat.ok) return flat
    dir = flat.value.dir
  }
  const file = join(dir, `${slug}.md`)
  if (existsSync(file)) {
    const escaped = escapes(root, file)
    if (escaped) return { ok: false, error: escaped }
  }
  return { ok: true, value: file }
}

/**
 * The project's slides folder, checked to resolve inside the project. `make` creates it first. On the tree, Root's:
 * where the undo trail is kept.
 */
export function slidesDir(project: string | null | undefined, make: boolean): Result<{ root: string; dir: string }> {
  const where = located(project)
  if (!where.ok) return where
  const { root, at } = where.value
  if (at) {
    const dir = spaceDir(root, [], make)
    if (!dir.ok) return dir
    const escaped = escapesAny(root, [kehikotDir(root)!, dir.value])
    return escaped ? { ok: false, error: escaped } : { ok: true, value: { root, dir: dir.value } }
  }

  const dir = moduleDir(root, ID)!
  const levels = [kehikotDir(root)!, dir]
  /* Checked before making anything, so a folder that escapes is never written
     into, and again after, for what mkdir just made. */
  const escaped = escapesAny(root, levels)
  if (escaped) return { ok: false, error: escaped }
  if (make) {
    mkdirSync(dir, { recursive: true })
    const after = escapesAny(root, levels)
    if (after) return { ok: false, error: after }
  }
  return { ok: true, value: { root, dir } }
}

/**
 * What state that outlives a request is keyed by for this project: its id (`.kehikot/project.json`, which
 * the host writes) when it has one, else its path (`projectKey`). A map from path to state goes stale
 * the moment the folder is renamed; the id does not.
 */
export function keyOf(root: string): string {
  let id: string | null = null
  try {
    const file = projectFile(root)
    id = file === null ? null : (readProjectFile(JSON.parse(readFileSync(file, 'utf8')))?.id ?? null)
  } catch {
    id = null
  }
  return projectKey({ projectId: id, projectPath: root })?.key ?? root
}

/** The project folder, realpath'd, or a sentence saying why there is none. */
export function projectRoot(project: string | null | undefined): Result<string> {
  const raw = typeof project === 'string' ? project.trim() : ''
  if (!raw) return { ok: false, error: NO_PROJECT }
  if (!isAbsolute(raw)) return { ok: false, error: `"${raw.slice(0, 200)}" is not an absolute path.` }
  try {
    const real = realpathSync(raw)
    if (!statSync(real).isDirectory()) return { ok: false, error: `"${raw.slice(0, 200)}" is not a folder.` }
    return { ok: true, value: real }
  } catch {
    return { ok: false, error: `There is no folder at "${raw.slice(0, 200)}" on this machine.` }
  }
}

function escapesAny(root: string, paths: string[]): string | null {
  for (const path of paths) {
    if (!existsSync(path)) continue
    const escaped = escapes(root, path)
    if (escaped) return escaped
  }
  return null
}

function escapes(root: string, child: string): string | null {
  let real: string
  try {
    real = realpathSync(child)
  } catch {
    return `${child} could not be resolved, so nothing is read or written through it.`
  }
  return within(root, real) ? null : `${child} resolves to ${real}, outside the project. Refused rather than followed.`
}
