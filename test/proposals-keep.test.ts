import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { PROPOSAL_SAYS, proposalRevision, type ShownProposal } from 'kehikot-module-protocol/proposals'

import { answer } from './now.ts'
import { TICKET } from '../doors.ts'
import { createDeck, readDeck, writeDeck } from '../store.ts'

/**
 * Proposed changes to a deck lose no text unseen (protocol 2.115.0), through this module's own doors:
 * the place token off the door's URL reaches the library, and the page's whole answer does.
 */

const home = mkdtempSync(join(tmpdir(), 'kehikko-slides-keeps-'))
afterAll(() => rmSync(home, { recursive: true, force: true }))

const ONE = 'p'.repeat(43)
const TWO = 'q'.repeat(43)
const LINES = '- alpha\n- beta\n- gamma'
const REWORDED = '- alpha\n- BETA\n- gamma'
const AGAIN = '- alpha\n- beta\n- GAMMA'
const BOTH = '- ALPHA\n- beta\n- GAMMA'
const ONLY = '- BETA!'
const LOST = 'alpha'
const CHANGE = '"beta" -> "BETA"'

interface At {
  dir: string
  slug: string
}
let n = 0
function begin(): At {
  const dir = join(home, `p${++n}`)
  mkdirSync(dir, { recursive: true })
  const made = createDeck(dir, 'Talk')
  if (!made.ok) throw new Error(made.error)
  const at = { dir, slug: made.value.slug }
  put(at, `---\ntitle: Talk\n---\n\n# One\n\nA first paragraph that says a thing, at some length.\n\n${LINES}\n\n# Two\n\nThe rest of the deck, many slides long.\n`)
  return at
}
const put = (at: At, to: string) => {
  const wrote = writeDeck(at.dir, at.slug, to)
  if (!wrote.ok) throw new Error(wrote.error)
}
const text = (at: At): string => {
  const read = readDeck(at.dir, at.slug)
  return read.ok ? read.value.text : ''
}
const named = (at: At) => ({ project: at.dir, deck: at.slug })

async function tool(name: string, args: Record<string, unknown>, place: string | null = null): Promise<string> {
  const query = new URLSearchParams(place ? { 'kehikot-place': place } : {})
  const reply = await answer('POST', '/mcp', query, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, null)
  return (reply?.body as { result: { content: { text: string }[] } }).result.content[0]!.text
}
const propose = (at: At, find: string, replace: string, extra: Record<string, unknown> = {}, place: string | null = null) =>
  tool('propose_change', { ...named(at), find, replace, why: 'w', ...extra }, place)
const open = async (at: At): Promise<ShownProposal[]> =>
  ((await answer('GET', '/api/proposals', new URLSearchParams({ project: at.dir, slug: at.slug }), null, TICKET))?.body as { proposals: ShownProposal[] }).proposals
const decide = (at: At, id: string, body: Record<string, unknown>) => answer('POST', '/api/proposal', new URLSearchParams(), { project: at.dir, id, ...body }, TICKET)
const tokenIn = (said: string) => /Token: ([0-9a-f]+)/.exec(said)![1]!

describe('no proposal loses text unseen (protocol 2.115.0)', () => {
  test('1. proposing again with a fragment is refused, the rest of the words named, and the first waits as it was', async () => {
    const at = begin()
    await propose(at, LINES, REWORDED, {}, ONE)
    const said = await propose(at, LINES, ONLY, {}, ONE)
    expect(said).toMatch(/^Not revised:/)
    expect(said).toContain(LOST)
    const [one, ...more] = await open(at)
    expect(more).toEqual([])
    expect(one!.replace).toBe(REWORDED)
    expect((await decide(at, one!.id, { decision: 'accept', seen: proposalRevision(one!) }))?.status).toBe(200)
    expect(text(at)).toContain(REWORDED)
    /* And when it is meant, it is said. */
    const other = begin()
    const token = tokenIn(await propose(other, LINES, REWORDED))
    expect(await propose(other, LINES, ONLY, { token, deletes: true })).toMatch(/^Revised /)
  })

  test('2. a rewrite of the whole text with a fragment is refused, and listed as what it changes when it is one', async () => {
    const at = begin()
    const before = text(at)
    expect(await propose(at, before, ONLY, { whole: true })).toMatch(/^Not filed: that rewrite of the whole text drops/)
    expect(await open(at)).toEqual([])
    expect(await propose(at, before, before.replace(LINES, REWORDED), { whole: true })).toMatch(/^Filed as /)
    const list = await tool('list_proposals', named(at))
    expect(list).toContain('in the whole text')
    expect(list).toContain(CHANGE)
    const [one] = await open(at)
    await decide(at, one!.id, { decision: 'accept', seen: proposalRevision(one!) })
    expect(text(at)).toBe(before.replace(LINES, REWORDED))
  })

  test('3. what list_proposals lists, filed again as it is listed, deletes nothing', async () => {
    const at = begin()
    await propose(at, LINES, REWORDED, {}, ONE)
    const listed = (await tool('list_proposals', named(at))).split('\n')[1]!.split('\t')[2]!
    expect(listed).toContain(CHANGE)
    expect(listed).not.toContain('…')
    for (const back of [listed, listed.split(' -> ')[1]!, listed.split(' -> ')[1]!.replaceAll('"', '')]) {
      expect(await propose(at, LINES, back, {}, ONE)).toMatch(/^Not revised:/)
    }
    expect((await open(at)).map((p) => p.replace)).toEqual([REWORDED])
  })

  test('4. read_proposal has both texts exactly, also when one holds a line like its marker', async () => {
    const at = begin()
    const marked = `${LINES}\n--- with ---\n`
    put(at, text(at).replace(LINES, `${LINES}\n--- with ---\n`))
    await propose(at, LINES, REWORDED)
    await propose(at, marked, marked.replace(LINES, REWORDED))
    const [plain, json] = await open(at)
    expect(await tool('read_proposal', { ...named(at), id: plain!.id })).toContain(`--- replaces ---\n${LINES}\n--- with ---\n${REWORDED}\n--- end ---`)
    const said = await tool('read_proposal', { ...named(at), id: json!.id })
    const strings = said.split('\n').filter((one) => one.startsWith('"')).map((one) => JSON.parse(one) as string)
    expect(strings).toEqual([marked, marked.replace(LINES, REWORDED)])
  })

  test('5. another agent’s proposal is never overwritten: nameless, of the same name, or in another place', async () => {
    for (const [extra, first, second] of [[{}, null, null], [{ agent: 'claude' }, null, null], [{ agent: 'claude' }, ONE, TWO]] as const) {
      const at = begin()
      await propose(at, LINES, REWORDED, extra, first)
      const said = await propose(at, LINES, ONLY, extra, second)
      expect(said).toMatch(/^Filed as /)
      expect(said).toContain('is pending over the same words')
      expect((await open(at)).map((p) => p.replace)).toEqual([REWORDED, ONLY])
      expect(tokenIn(said)).toBeString()
    }
    /* The session the host stamped revises its own, whatever it is called now; and nothing the page reads says the stamp. */
    const at = begin()
    await propose(at, LINES, REWORDED, { agent: 'claude' }, ONE)
    expect(await propose(at, LINES, AGAIN, { agent: 'codex' }, ONE)).toMatch(/^Revised /)
    const listed = await open(at)
    expect(listed.map((p) => p.replace)).toEqual([AGAIN])
    expect(JSON.stringify(listed)).not.toContain('filerHash')
    expect(JSON.stringify(listed)).not.toContain(ONE)
  })

  test('6. an answer to a version revised since it was drawn writes nothing: accept, by hunk, edited, decline', async () => {
    for (const answering of [{ decision: 'accept' }, { decision: 'accept', hunks: [0] }, { decision: 'accept', final: 'mine' }, { decision: 'decline', reason: 'r' }] as const) {
      const at = begin()
      await propose(at, LINES, REWORDED, {}, ONE)
      const [drawn] = await open(at)
      const before = text(at)
      await propose(at, LINES, AGAIN, {}, ONE)
      const refused = await decide(at, drawn!.id, { ...answering, seen: proposalRevision(drawn!) })
      expect(refused).toMatchObject({ status: 409, body: { ok: false, error: PROPOSAL_SAYS.revised, stale: true } })
      expect(text(at)).toBe(before)
      const [now] = await open(at)
      expect(now).toMatchObject({ status: 'pending', replace: AGAIN })
      expect((await decide(at, now!.id, { decision: 'accept', seen: proposalRevision(now!) }))?.status).toBe(200)
      expect(text(at)).toContain(AGAIN)
    }
  })

  test('6. a page from before, that does not say what it saw, accepts what was never revised and nothing that was', async () => {
    const at = begin()
    await propose(at, LINES, REWORDED, {}, ONE)
    const [one] = await open(at)
    await propose(at, LINES, AGAIN, {}, ONE)
    expect(await decide(at, one!.id, { decision: 'accept' })).toMatchObject({ status: 409, body: { error: PROPOSAL_SAYS.unseen } })
    expect(text(at)).toContain(LINES)
    const fresh = begin()
    await propose(fresh, LINES, REWORDED)
    expect((await decide(fresh, (await open(fresh))[0]!.id, { decision: 'accept' }))?.status).toBe(200)
  })

  test('the hunks picked and the person’s own wording are what is written', async () => {
    const both = begin()
    await propose(both, LINES, BOTH)
    const [two] = await open(both)
    expect((await decide(both, two!.id, { decision: 'accept', hunks: [1], seen: proposalRevision(two!) }))?.status).toBe(200)
    expect(text(both)).toContain(AGAIN)
    const own = begin()
    await propose(own, LINES, REWORDED)
    const [one] = await open(own)
    expect((await decide(own, one!.id, { decision: 'accept', final: AGAIN, seen: proposalRevision(one!) }))?.status).toBe(200)
    expect(text(own)).toContain(AGAIN)
  })

  test('an answer that is neither is refused', async () => {
    const at = begin()
    await propose(at, LINES, REWORDED)
    expect((await decide(at, (await open(at))[0]!.id, { decision: 'withdraw' }))?.status).toBe(400)
  })
})
