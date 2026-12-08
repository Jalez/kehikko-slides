import { afterAll, afterEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { TICKET } from '../doors.ts'
import { setTreeAsk } from '../host-ask.ts'
import { deckFiles, holdTree, history, listDecks, readDeck, record, recordedWrite, undo, createDeck, type TreeAt } from '../store.ts'
import { SITE } from '../proposals.ts'
import { answer } from './now.ts'

const home = realpathSync(mkdtempSync(join(tmpdir(), 'kehikko-slides-tree-')))
afterAll(() => rmSync(home, { recursive: true, force: true }))
afterEach(() => setTreeAsk(null))

function project(name: string): string {
  const dir = join(home, name)
  mkdirSync(dir, { recursive: true })
  return dir
}

/** A project the host has moved to the tree: Root's switch and a folder for each space, as the host makes them. */
function onTree(dir: string, spaces: string[][]): string {
  mkdirSync(join(dir, '.kehikot', 'modules', 'host'), { recursive: true })
  writeFileSync(join(dir, '.kehikot', 'modules', 'host', 'space.json'), '{}')
  for (const ids of spaces) mkdirSync(join(dir, '.kehikot', ...ids.flatMap((id) => ['spaces', id])), { recursive: true })
  return dir
}

/* Root, a top-level space, and a space three deep: the same rule at each. */
const SPACES = [['auth'], ['auth', 'login'], ['auth', 'login', 'form'], ['billing']]
const at: TreeAt = {
  tree: [
    { id: 'auth', name: 'Auth', children: [{ id: 'login', name: 'Login', children: [{ id: 'form', name: 'Form', children: [] }] }] },
    { id: 'billing', name: 'Billing', children: [] },
  ],
  holds: [],
}
const folder = (dir: string, ...ids: string[]) => join(dir, '.kehikot', ...ids.flatMap((id) => ['spaces', id]), 'modules', 'slides')
const deck = (title: string, epic?: string) => `---\ntitle: ${title}\n${epic ? `epic: ${epic}\n` : ''}---\n\n# ${title}\n`
const by = { agent: 'tester', summary: 'a write' }

describe('the move into the tree', () => {
  test('once, on the first read: each deck to the space its tag names, the rest to Root, the flat folder kept', () => {
    const dir = project('moving')
    const flat = join(dir, '.kehikot', 'slides')
    mkdirSync(flat, { recursive: true })
    writeFileSync(join(flat, 'top.md'), deck('Top', 'auth'))
    writeFileSync(join(flat, 'deep.md'), deck('Deep', 'form'))
    writeFileSync(join(flat, 'loose.md'), deck('Loose'))
    writeFileSync(join(flat, 'gone.md'), deck('Gone', 'retired'))
    writeFileSync(join(flat, 'history.json'), '{"entries":[]}\n')
    onTree(dir, SPACES)
    /* Before the host has said the tree, the flat folder is still the live one. */
    expect(listDecks(dir).ok).toBe(true)
    expect(existsSync(join(folder(dir), 'moved.json'))).toBe(false)

    holdTree(dir, at)
    const listed = listDecks(dir)
    if (!listed.ok) throw new Error(listed.error)
    expect(listed.value.map((one) => one.slug).sort()).toEqual(['deep', 'gone', 'loose', 'top'])
    /* In the tree's order: Root's own first, the deepest last. */
    expect(listed.value.at(-1)!.slug).toBe('deep')
    expect(existsSync(join(folder(dir, 'auth'), 'top.md'))).toBe(true)
    expect(existsSync(join(folder(dir, 'auth', 'login', 'form'), 'deep.md'))).toBe(true)
    expect(existsSync(join(folder(dir), 'loose.md'))).toBe(true)
    expect(existsSync(join(folder(dir), 'gone.md'))).toBe(true)
    expect(existsSync(join(folder(dir), 'history.json'))).toBe(true)
    expect(existsSync(join(folder(dir), 'moved.json'))).toBe(true)
    /* The old folder is kept as it was. */
    expect(readFileSync(join(flat, 'top.md'), 'utf8')).toBe(deck('Top', 'auth'))
    holdTree(dir, null)
  })

  test('the proposals book moves with the rest, to Root, and the keeper reads it there (protocol 2.144.0)', () => {
    const dir = project('moving-proposals')
    const flat = join(dir, '.kehikot', 'slides')
    mkdirSync(join(flat, 'proposals'), { recursive: true })
    writeFileSync(join(flat, 'top.md'), deck('Top', 'auth'))
    const book = { proposals: [{ id: 'p-1' }] }
    writeFileSync(join(flat, 'proposals', 'all.json'), JSON.stringify(book))
    onTree(dir, SPACES)
    holdTree(dir, at)
    expect(listDecks(dir).ok).toBe(true)
    expect(JSON.parse(readFileSync(join(folder(dir), 'proposals', 'all.json'), 'utf8'))).toEqual(book)
    /* The odd entry is kept, and nothing is read from the flat book any more. */
    expect(SITE.keeper.read(dir).odd).toHaveLength(1)
    rmSync(join(flat, 'proposals', 'all.json'))
    expect(SITE.keeper.read(dir).odd).toHaveLength(1)
    holdTree(dir, null)
  })

  test('once moved, with no tree from the host nothing is read or written', () => {
    const dir = onTree(project('refusing'), SPACES)
    holdTree(dir, at)
    expect(listDecks(dir).ok).toBe(true)
    holdTree(dir, null)
    expect(listDecks(dir).ok).toBe(false)
    expect(createDeck(dir, 'Nope', null, []).ok).toBe(false)
  })
})

describe('on the tree, the same at Root, depth 1 and depth 3', () => {
  const dir = onTree(project('views'), SPACES)
  holdTree(dir, at)
  const made = (title: string, space: string[]) => {
    const one = createDeck(dir, title, null, space)
    if (!one.ok) throw new Error(one.error)
    return one.value.slug
  }
  const root = made('Whole', [])
  const top = made('Auth talk', ['auth'])
  const login = made('Login talk', ['auth', 'login'])
  const form = made('Form talk', ['auth', 'login', 'form'])
  const bill = made('Billing talk', ['billing'])

  for (const [view, want] of [
    [[], [root, top, login, form, bill]],
    [['auth'], [top, login, form]],
    [['auth', 'login', 'form'], [form]],
  ] as [string[], string[]][]) {
    test(`a space lists its own decks, then each sub-space's in tree order: ${view.join('/') || 'Root'}`, () => {
      const listed = listDecks(dir, view)
      if (!listed.ok) throw new Error(listed.error)
      expect(listed.value.map((one) => one.slug)).toEqual(want)
      /* Each deck says the space that keeps it, with names; Root is []. */
      expect(listed.value[0]!.space!.map((step) => step.id)).toEqual(view)
    })

    test(`a deck is kept in its space's folder, read and written there: ${view.join('/') || 'Root'}`, () => {
      const slug = want[0]!
      expect(existsSync(join(folder(dir, ...view), `${slug}.md`))).toBe(true)
      const read = readDeck(dir, slug)
      if (!read.ok) throw new Error(read.error)
      expect(recordedWrite(dir, slug, `${read.value.text}\nmore\n`, by).ok).toBe(true)
      expect(readFileSync(join(folder(dir, ...view), `${slug}.md`), 'utf8')).toEndWith('more\n')
      /* The undo trail is Root's, whichever space keeps the deck. */
      const entries = history(dir, slug)
      expect(entries.ok && entries.value.length).toBe(1)
      expect(existsSync(join(folder(dir), 'history.json'))).toBe(true)
    })
  }

  test('a slug names one deck in the whole project', () => {
    const again = createDeck(dir, 'Form talk', null, ['billing'])
    expect(again.ok && again.value.slug).toBe(`${form}-2`)
    expect([...deckFiles(dir).keys()]).toContain(`${form}-2`)
  })

  test('undoing a removal puts the deck back in the space that kept it', () => {
    const removed = recordedWrite(dir, login, null, by)
    if (!removed.ok) throw new Error(removed.error)
    expect(existsSync(join(folder(dir, 'auth', 'login'), `${login}.md`))).toBe(false)
    expect(undo(dir, login, removed.value.id).ok).toBe(true)
    expect(existsSync(join(folder(dir, 'auth', 'login'), `${login}.md`))).toBe(true)
    expect(existsSync(join(folder(dir), `${login}.md`))).toBe(false)
  })

  test('a deck is not made in a space the tree does not have', () => {
    expect(createDeck(dir, 'Nowhere', null, ['nowhere']).ok).toBe(false)
    expect(record(dir, 'nothing', null, by)).toBeString()
  })
})

describe('the doors on the tree', () => {
  test('the page lists a space with its sub-spaces, and makes a deck where the person is', async () => {
    const dir = onTree(project('doors'), SPACES)
    setTreeAsk(async () => at)
    const made = await answer('POST', '/api/decks', new URLSearchParams(), { project: dir, title: 'Login talk', space: ['auth', 'login'] }, TICKET)
    expect(made?.status).toBe(200)
    expect(existsSync(join(folder(dir, 'auth', 'login'), 'login-talk.md'))).toBe(true)
    const listed = await answer('GET', '/api/decks', new URLSearchParams({ project: dir, space: 'auth' }), null, TICKET)
    expect((listed?.body as { decks: { slug: string; space: { id: string }[] }[] }).decks.map((one) => [one.slug, one.space.map((step) => step.id)])).toEqual([
      ['login-talk', ['auth', 'login']],
    ])
  })

  test('list_decks takes a space and says each space’s decks under its name, nested', async () => {
    const dir = onTree(project('door-list'), SPACES)
    setTreeAsk(async () => at)
    holdTree(dir, at)
    createDeck(dir, 'Whole', null, [])
    createDeck(dir, 'Form talk', null, ['auth', 'login', 'form'])
    const call = async (args: Record<string, unknown>) => {
      const reply = await answer('POST', '/mcp', new URLSearchParams(), { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_decks', arguments: { project: dir, ...args } } }, null)
      return (reply?.body as { result: { content: { text: string }[] } }).result.content[0]!.text
    }
    const all = await call({})
    expect(all).toContain('Root:\n- whole:')
    expect(all).toContain('      Auth › Login › Form:\n      - form-talk:')
    const deep = await call({ space: 'auth/login' })
    expect(deep).not.toContain('whole')
    expect(deep).toContain('  Auth › Login › Form:\n  - form-talk:')
  })
})
