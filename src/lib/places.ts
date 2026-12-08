import type { DeckSummary } from '../../deck/api.ts'

/**
 * The deck each place shows.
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
 * The key a place's deck is kept under: the space's own id, which never changes and is unique in a
 * project, so the deck stays with the space when it moves in the tree. The project's own place, with no
 * space, is `project`.
 */
export function placeKey(place: Place): string {
  const { ids, picked } = spaceOf(place)
  if (!ids.length) return 'project'
  return withPicked(ids[ids.length - 1]!, picked)
}

/** The key a place was kept under before: the whole path of ids. Still read, never written. */
export function pathKey(place: Place): string {
  const { ids, picked } = spaceOf(place)
  return ids.length ? withPicked(ids.join('.'), picked) : 'project'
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
  const key = placeKey(place)
  const tail = picked.length ? `|${picked.join(',')}` : ''
  return Object.keys(kept).filter((one) => one !== key && one.endsWith(tail) && (tail ? true : !one.includes('|')) && endOf(one) === own)
}

/**
 * `kept` with this place's deck under its own key: the one it has, else the one an old path key had
 * (this path first). Nothing is removed; see `withoutOld`.
 */
export function migrated(kept: Kept, place: Place): Kept {
  const key = placeKey(place)
  if (kept[key]) return kept
  const exact = pathKey(place)
  const old = (kept[exact] ? exact : null) ?? oldKeys(kept, place)[0]
  return old ? { ...kept, [key]: kept[old]! } : kept
}

/** `kept` without the old keys of this place, once its own key holds a deck. Otherwise unchanged. */
export function withoutOld(kept: Kept, place: Place): Kept {
  const key = placeKey(place)
  if (!kept[key]) return kept
  const gone = new Set([...oldKeys(kept, place), ...(pathKey(place) !== key && kept[pathKey(place)] ? [pathKey(place)] : [])])
  if (!gone.size) return kept
  return Object.fromEntries(Object.entries(kept).filter(([one]) => !gone.has(one)))
}

/**
 * The epic a place's decks are tagged with (a deck's `epic` is the top-level space, from `context.epic`, not read off the path), and whether the
 * place shares that epic's decks. A top-level space and its direct children, the parts, do: a part is
 * a way of narrowing the epic's deck to its slides, not a place with a deck of its own. A space nested
 * deeper has only what was opened or made there.
 */
export function homeOf(place: Place): { epic: string | null; shares: boolean } {
  const { ids } = spaceOf(place)
  return { epic: place.epic ?? ids[0] ?? null, shares: ids.length <= 2 }
}

/** What is kept: the slug of the deck each place last had open. */
export type Kept = Record<string, string>

/** Whether a kept value is of that shape; anything else is as if nothing were kept. */
export function isKept(value: unknown): value is Kept {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && Object.values(value).every((one) => typeof one === 'string')
}

const byTitle = (a: DeckSummary, b: DeckSummary) => a.title.localeCompare(b.title)

/**
 * The deck to show at a place, or null: the empty place. The one this place kept, while it still
 * exists; else, where the place shares its epic's decks, the first of them; else none.
 */
export function deckAt(list: readonly DeckSummary[], place: Place, kept: Kept): string | null {
  const own = migrated(kept, place)[placeKey(place)]
  if (own && list.some((one) => one.slug === own)) return own
  const home = homeOf(place)
  if (!home.shares) return null
  return [...list].filter((one) => (one.epic ?? null) === home.epic).sort(byTitle)[0]?.slug ?? null
}
