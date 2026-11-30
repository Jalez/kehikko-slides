import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { proposalRevision, type ShownProposal } from 'kehikot-module-protocol/proposals'

import { answer } from './now.ts'
import { TICKET } from '../doors.ts'
import { createDeck, readDeck, writeDeck } from '../store.ts'

/**
 * A proposed change is found again as the words it quoted, never inside longer ones (protocol 2.115.2), through this
 * module's own accept path: "want" is not found in "wanted", and accepting it never writes "wantsed".
 */

const home = mkdtempSync(join(tmpdir(), 'kehikko-slides-words-'))
afterAll(() => rmSync(home, { recursive: true, force: true }))

function begin(line: string): { dir: string; slug: string } {
  const dir = mkdtempSync(join(home, 'p'))
  mkdirSync(dir, { recursive: true })
  const made = createDeck(dir, 'Talk')
  if (!made.ok) throw new Error(made.error)
  const at = { dir, slug: made.value.slug }
  const wrote = writeDeck(dir, at.slug, `---\ntitle: Talk\n---\n\n# One\n\n${line}\n\n# Two\n\nThe rest of the deck, many slides long.\n`)
  if (!wrote.ok) throw new Error(wrote.error)
  return at
}
const text = (at: { dir: string; slug: string }): string => {
  const read = readDeck(at.dir, at.slug)
  return read.ok ? read.value.text : ''
}
async function tool(name: string, args: Record<string, unknown>): Promise<string> {
  const reply = await answer('POST', '/mcp', new URLSearchParams(), { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, null)
  return (reply?.body as { result: { content: { text: string }[] } }).result.content[0]!.text
}
const open = async (at: { dir: string; slug: string }): Promise<ShownProposal[]> =>
  ((await answer('GET', '/api/proposals', new URLSearchParams({ project: at.dir, slug: at.slug }), null, TICKET))?.body as { proposals: ShownProposal[] }).proposals
const decide = (at: { dir: string }, id: string, body: Record<string, unknown>) => answer('POST', '/api/proposal', new URLSearchParams(), { project: at.dir, id, ...body }, TICKET)

describe('a quote is found as the words it was (protocol 2.115.2)', () => {
  test('accepting a proposal quoting "want" never matches inside "wanted"', async () => {
    const at = begin('Two agents want a say in it.')
    expect(await tool('propose_change', { project: at.dir, deck: at.slug, find: 'want', replace: 'wants', why: 'w' })).toMatch(/^Filed as /)
    /* The words change under it: "want" is now only the start of "wanted". */
    const changed = text(at).replace('want', 'wanted')
    const wrote = writeDeck(at.dir, at.slug, changed)
    expect(wrote.ok).toBe(true)
    const [one] = await open(at)
    const reply = await decide(at, one!.id, { decision: 'accept', seen: proposalRevision(one!) })
    expect(text(at)).toBe(changed)
    expect(text(at)).not.toContain('wantsed')
    expect(reply?.status).not.toBe(200)
  })

  test('one damaged entry in the book does not lose the others', async () => {
    const at = begin('Two agents want a say in it.')
    await tool('propose_change', { project: at.dir, deck: at.slug, find: 'want', replace: 'wish', why: 'w' })
    const file = join(at.dir, '.kehikot', 'slides', 'proposals', 'all.json')
    const book = JSON.parse(readFileSync(file, 'utf8')) as { proposals: unknown[] }
    const odd = { id: 'odd', note: 'not a proposal' }
    book.proposals.push(odd)
    writeFileSync(file, JSON.stringify(book))
    await tool('propose_change', { project: at.dir, deck: at.slug, find: 'say', replace: 'voice', why: 'w' })
    const after = JSON.parse(readFileSync(file, 'utf8')) as { proposals: { id: string }[] }
    expect(after.proposals.map((p) => p.id)).toContain('odd')
    expect(after.proposals.length).toBe(3)
    expect((await open(at)).map((p) => p.replace).sort()).toEqual(['voice', 'wish'])
  })
})
