import type { DeckSummary } from '../../deck/api.ts'

/**
 * The deck each place shows.
 *
 * Since protocol 2.133.0 a place's deck is filed under its instance key (`instanceKeyOf`: the space and
 * this module, whatever kehikko shows it), the one rule every module keys by. The spellings below
 * (`olderKey`, `pathKey`) are what earlier releases filed under: still read, lazily, never written
 * (`migrated`), and nothing kept under them is removed.
 *
 * A place is the space the person stands in (`context.space`, protocol 2.89.0): its path of ids from
 * the top-level space and the children picked out together. A host from before spaces says only an
 * epic and its picked parts, which is the same place by the same mapping the protocol uses: the epic
 * is the top-level space, one picked part is that child, several are the epic with those picked. So
 * both spell the same key for every place an older host can name.
 *
 * A place keeps ITS OWN deck and nothing it did not keep: arriving at a place that has none shows
 * that it has none, never the deck of the place before it.
 */
export interface Place {
  epic: string | null
  /** The ids of the parts picked out. Empty is the whole epic. */
  parts: readonly string[]
  /** `context.space`, from a host that says spaces; it wins over `epic` and `parts`, which such a host fills from it. */
  space?: { path: readonly { id: string }[]; picked?: readonly string[] } | null
}

const sorted = (ids: readonly string[]) => [...new Set(ids)].sort()

/** The place as a path of space ids and the children picked out: the one spelling both kinds of host reduce to. */
export function spaceOf(place: Place): { ids: string[]; picked: string[] } {
  const said = place.space?.path.map((step) => step.id) ?? []
  if (said.length) return { ids: said, picked: sorted(place.space?.picked ?? []) }
  if (!place.epic) return { ids: [], picked: [] }
  const parts = sorted(place.parts)
  return parts.length === 1 ? { ids: [place.epic, parts[0]!], picked: [] } : { ids: [place.epic], picked: parts }
}

const withPicked = (name: string, picked: readonly string[]) => (picked.length ? `${name}|${picked.join(',')}` : name)

/**
 * The key a place's deck was kept under before instance keys: the space's own id, with the children
 * picked out. Still read, never written. Root (`[]`) has only its instance key: null.
 */
export function olderKey(place: Place): string | null {
  const { ids, picked } = spaceOf(place)
  if (!ids.length) return null
  return withPicked(ids[ids.length - 1]!, picked)
}

/** The key a place was kept under before: the whole path of ids. Still read, never written; null for Root. */
export function pathKey(place: Place): string | null {
  const { ids, picked } = spaceOf(place)
  return ids.length ? withPicked(ids.join('.'), picked) : null
}

/** The own id a path-spelled key ends in, and the picked part of it, or null for one not of that spelling. */
function endOf(key: string): string | null {
  const bar = key.indexOf('|')
  const path = bar < 0 ? key : key.slice(0, bar)
  return path.split('.').pop() ?? null
}

/** The keys in `kept` that are this place under the old spelling: its path now, or any path it had before it moved. */
export function oldKeys(kept: Kept, place: Place): string[] {
  const { ids, picked } = spaceOf(place)
  const own = ids[ids.length - 1]
  if (!own) return []
  const key = olderKey(place)
  const tail = picked.length ? `|${picked.join(',')}` : ''
  return Object.keys(kept).filter((one) => one !== key && one.endsWith(tail) && (tail ? true : !one.includes('|')) && endOf(one) === own)
}

/**
 * `kept` with this place's deck under its instance key `key`: the one it has, else — found lazily — the
 * one it had under an older spelling (its own id, then its path, then a path it had before it moved).
 * Nothing is removed: the older entries stay as they were.
 */
export function migrated(kept: Kept, place: Place, key: string): Kept {
  if (kept[key]) return kept
  const older = olderKey(place)
  const exact = pathKey(place)
  const old = (older && kept[older] ? older : null) ?? (exact && kept[exact] ? exact : null) ?? oldKeys(kept, place)[0]
  return old ? { ...kept, [key]: kept[old]! } : kept
}

/**
 * Whose decks a place shows before the project is on the tree of spaces, the same at every depth and decided from the tree, not from how deep a
 * space sits: a space's decks are tagged with its own id (`own`, what a deck made here is tagged with),
 * and the space and its direct sub-spaces share them. So a place shows the decks tagged with its own id
 * and with its parent's. A space that moves shares with whatever its parent is now; its children follow
 * it. A top-level space has no parent and its tag is the epic, so decks tagged before are found.
 */
export function homeOf(place: Place): { epic: string | null; parent: string | null; tags: string[] } {
  const { ids } = spaceOf(place)
  const own = ids[ids.length - 1] ?? null
  const parent = ids.length > 1 ? ids[ids.length - 2]! : null
  return { epic: own, parent, tags: [own, parent].filter((one): one is string => one !== null) }
}

/** What is kept: the slug of the deck each place last had open. */
export type Kept = Record<string, string>

/** Whether a kept value is of that shape; anything else is as if nothing were kept. */
export function isKept(value: unknown): value is Kept {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && Object.values(value).every((one) => typeof one === 'string')
}

const byTitle = (a: DeckSummary, b: DeckSummary) => a.title.localeCompare(b.title)
const spaceKey = (deck: DeckSummary) => (deck.space ?? []).map((step) => step.id).join('/')

/**
 * Whether a deck is one of this place's own. On the tree of spaces, the decks kept in this space's folder, at any
 * depth, Root (`[]`) included; before it, the decks tagged with the place's own id or its parent's (`homeOf`).
 */
export function ownDeck(deck: DeckSummary, place: Place): boolean {
  if (deck.space) return spaceKey(deck) === spaceOf(place).ids.join('/')
  return deck.epic != null && homeOf(place).tags.includes(deck.epic)
}

/**
 * The decks in the order a place offers them: its own first, by title; then the rest. On the tree the rest are each
 * sub-space's, in the tree's order as the server listed them, by title within a space; before it, by title.
 */
export function byPlace(list: readonly DeckSummary[], place: Place): DeckSummary[] {
  const first = new Map<string, number>()
  list.forEach((one, at) => first.has(spaceKey(one)) || first.set(spaceKey(one), at))
  const order = (a: DeckSummary, b: DeckSummary) => first.get(spaceKey(a))! - first.get(spaceKey(b))! || byTitle(a, b)
  return [...list.filter((one) => ownDeck(one, place)).sort(byTitle), ...list.filter((one) => !ownDeck(one, place)).sort(order)]
}

/**
 * The heading a deck is offered under at a place: the path from the place down to the sub-space that keeps it, in
 * names (`Login › Form`); null for the place's own decks and before the tree.
 */
export function sectionOf(deck: DeckSummary, place: Place): string | null {
  if (!deck.space || ownDeck(deck, place)) return null
  const below = deck.space.slice(spaceOf(place).ids.length)
  return below.length ? below.map((step) => step.name || step.id).join(' › ') : null
}

/**
 * The deck to show at a place, or null: the empty place. The one this place kept, while it still
 * exists; else, the first of its own decks; else none.
 */
export function deckAt(list: readonly DeckSummary[], place: Place, kept: Kept, key: string): string | null {
  const own = migrated(kept, place, key)[key]
  if (own && list.some((one) => one.slug === own)) return own
  return [...list].filter((one) => ownDeck(one, place)).sort(byTitle)[0]?.slug ?? null
}
