import { expect } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineSteps } from 'kehikot-module-protocol/testing/gherkin'

import { TICKET } from '../doors.ts'
import { answer } from '../test/now.ts'

const deck = (heading: string) => `---
title: Talk
---

# Opening

Notes:
Welcome everyone.

---

## ${heading}
`

export class World {
  project = mkdtempSync(join(tmpdir(), 'slides-edit-'))
  copy!: { version: string; text: string }
  conflict?: Awaited<ReturnType<typeof answer>>

  async read() {
    const reply = await answer('GET', '/api/deck', new URLSearchParams({ project: this.project, slug: 'talk' }), null, TICKET)
    expect(reply?.status).toBe(200)
    return reply!.body as typeof this.copy
  }

  save(text: string, base: string) {
    return answer('PUT', '/api/deck', new URLSearchParams(), { project: this.project, slug: 'talk', text, base }, TICKET)
  }

  async end() {
    rmSync(this.project, { recursive: true, force: true })
  }
}

export const steps = defineSteps<World>(define => {
  define('I have a two-slide talk open', async w => {
    const created = await answer('POST', '/api/decks', new URLSearchParams(), { project: w.project, title: 'Talk' }, TICKET)
    expect(created?.body).toMatchObject({ ok: true, slug: 'talk' })
    expect((await w.save(deck('Draft'), (await w.read()).version))?.status).toBe(200)
    w.copy = await w.read()
    expect(w.copy.text).toBe(deck('Draft'))
  })
  define('the agent changes the second heading to {string}', async (w, heading) => {
    const reply = await answer('POST', '/mcp', new URLSearchParams(), {
      jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name: 'edit_slide', arguments: {
        project: w.project, deck: 'talk', index: 1, markdown: '## ' + heading, summary: 'New heading', agent: 'Claude',
      } },
    }, null)
    expect(reply?.body).toMatchObject({ result: { content: expect.any(Array) } })
    expect((reply!.body as { result: { isError?: boolean } }).result.isError).not.toBe(true)
  })
  define('I save my open copy with a different heading', async w => {
    w.conflict = await w.save(w.copy.text.replace('Draft', 'Mine'), w.copy.version)
  })
  define('the save reports a conflict with the latest deck', async w => {
    const { text, version } = await w.read()
    expect(version).not.toBe(w.copy.version)
    expect(w.conflict?.status).toBe(409)
    expect(w.conflict?.body).toMatchObject({ ok: false, text, version })
  })
  define('reopening the deck shows {string} after my original slide and notes', async (w, heading) => {
    expect((await w.read()).text).toBe(deck(String(heading)))
  })
})
