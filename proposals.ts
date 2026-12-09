import type { ProposalDoorOptions, ProposalSite } from 'kehikot-module-protocol/proposals'
import { fileKeeper } from 'kehikot-module-protocol/proposals/store'

import { digestSettled, digestSite } from './digest.ts'
import { poke, tellDeck } from './live.ts'
import { ID } from './manifest.ts'
import { readDeck, recordedWrite } from './store.ts'

/**
 * Proposed changes to a deck: an agent proposes, the person accepts or declines
 * at the page (protocol 2.71.0, `kehikot-module-protocol/proposals`). The book
 * is `<project>/.kehikot/slides/proposals/all.json`; a deck's text is read with
 * `readDeck`, and an accepted proposal is written with `recordedWrite`, so it is
 * in the deck's history and can be undone like any other agent write.
 *
 * On the tree of spaces the book is Root's (`.kehikot/modules/slides/proposals/all.json`, protocol 2.144.0): it moves
 * with the rest of the flat folder (`moveIntoTree` in `store.ts`), or once by the keeper when an earlier move left it.
 */
export const PROPOSALS: ProposalDoorOptions = {
  what: 'a deck',
  file: { name: 'deck', description: 'The deck’s slug, as list_decks prints it (its file name without .md).' },
  module: ID,
}

export const SITE: ProposalSite = {
  keeper: fileKeeper(ID, { space: [] }),
  text(project, slug) {
    const read = readDeck(project, slug)
    return read.ok ? read.value.text : null
  },
  write(project, slug, text, proposal) {
    const written = recordedWrite(project, slug, text, { agent: 'the person', summary: `accepted a proposal by ${proposal.by.name}: ${proposal.why}` })
    if (!written.ok) return { ok: false, why: written.error }
    poke(project)
    return { ok: true }
  },
  /* A page open on the deck re-reads its proposals when told, and never on a clock. */
  onChanged(project, slug) {
    if (slug) tellDeck(project, slug)
  },
  /* The filer hears once, when the person has answered all its proposals on the deck (`digest.ts`). */
  onSettled: digestSettled,
}

digestSite(SITE)
