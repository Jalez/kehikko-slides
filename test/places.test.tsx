import { afterEach, describe, expect, test } from 'bun:test'
import { cleanup, render, screen, waitFor } from '@testing-library/react'

import { Screen } from '../src/app.tsx'
import { byPlace, deckAt, homeOf, migrated, olderKey, sectionOf, type Place } from '../src/lib/places.ts'
import { headerOf } from '../src/header.ts'
import type { Host } from '../src/wire/use-kehikot.ts'
import { FakeEditor, fakeDecks, host, openDeck, pause, press } from './fakes.tsx'

afterEach(cleanup)

const LIST = [
  { slug: 'defence', title: 'Defence', epic: 'thesis', slides: 3, updated: 0 },
  { slug: 'other', title: 'Another talk', epic: null, slides: 1, updated: 0 },
]
const deck = (slug: string, epic: string | null) => ({ slug, title: slug, epic, slides: 1, updated: 0 })
/** An instance key nothing is kept under yet: what is found is found under the older spellings. */
const NEW = 'fresh:kehikot.slides'

describe('a place', () => {
  test('an older host and a host that says spaces name the same place', () => {
    const said = (...ids: string[]) => ({ epic: ids[0] ?? null, parts: [], space: { path: ids.map((id) => ({ id })), picked: [] } })
    expect(olderKey(said('a'))).toBe(olderKey({ epic: 'a', parts: [] }))
    expect(olderKey(said('a', 'p'))).toBe(olderKey({ epic: 'a', parts: ['p'] }))
    expect(olderKey({ epic: 'a', parts: ['q', 'p'] })).toBe(olderKey({ epic: 'a', parts: ['p', 'q'] }))
    expect(olderKey({ epic: 'a', parts: ['p', 'q'] })).toBe(olderKey({ epic: 'a', parts: [], space: { path: [{ id: 'a' }], picked: ['q', 'p'] } }))
    expect(olderKey({ epic: null, parts: [] })).toBeNull()
    expect(olderKey(said('a', 'b', 'c'))).not.toBe(olderKey(said('a', 'b')))
  })

  test('a space and its direct sub-spaces share its decks; a grandchild does not', () => {
    const at = (...ids: string[]) => ({ epic: ids[0] ?? null, parts: [], space: { path: ids.map((id) => ({ id })) } })
    const list = [deck('x', 'a'), deck('y', 'b')]
    expect(deckAt(list, at('a'), {}, NEW)).toBe('x')
    expect(deckAt(list, at('a', 'p'), {}, NEW)).toBe('x')
    expect(deckAt(list, at('a', 'p', 'q'), {}, NEW)).toBeNull()
    expect(deckAt(list, at('a', 'p', 'q'), { [olderKey(at('a', 'p', 'q'))!]: 'y' }, NEW)).toBe('y')
    expect(deckAt(list, at('c'), {}, NEW)).toBeNull()
    expect(homeOf(at('a', 'p')).tags).toEqual(['p', 'a'])
  })

  test('a kept deck that is gone is not shown', () => {
    expect(deckAt([deck('x', 'a')], { epic: 'a', parts: [] }, { a: 'gone' }, NEW)).toBe('x')
    expect(deckAt([deck('x', 'b')], { epic: 'a', parts: [] }, { a: 'gone' }, NEW)).toBeNull()
  })
})

describe('a space that moves in the tree', () => {
  const at = (epic: string, ...ids: string[]) => ({ epic, parts: [], space: { path: ids.map((id) => ({ id })) } })
  const list = [deck('x', 'a'), deck('y', 'b'), deck('z', 'a')]

  test('keeps its deck under its own id when it moves to another parent or to the top', () => {
    const before = at('a', 'a', 'p', 'q')
    const kept = { [olderKey(before)!]: 'z' }
    expect(olderKey(before)).toBe('q')
    expect(deckAt(list, at('b', 'b', 'q'), kept, NEW)).toBe('z')
    expect(deckAt(list, at('q', 'q'), kept, NEW)).toBe('z')
  })

  test('a moved top-level space keeps its deck', () => {
    const kept = { [olderKey(at('a', 'a'))!]: 'z' }
    expect(deckAt(list, at('b', 'b', 'a'), kept, NEW)).toBe('z')
    expect(homeOf(at('b', 'b', 'a', 'c')).tags).toEqual(['c', 'a'])
  })

  test('a space shares with its parent and children at any depth, not by how deep it sits', () => {
    const l = [deck('top', 'a'), deck('mid', 'p'), deck('deep', 'q'), deck('far', 'r')]
    expect(deckAt(l, at('a', 'a'), {}, NEW)).toBe('top')
    expect(deckAt(l, at('a', 'a', 'p'), {}, NEW)).toBe('mid') // own deck first by title
    expect(deckAt([deck('top', 'a')], at('a', 'a', 'p'), {}, NEW)).toBe('top')
    expect(deckAt([deck('mid', 'p')], at('a', 'a', 'p', 'q', 'r'), {}, NEW)).toBeNull()
    expect(deckAt([deck('deep', 'q')], at('a', 'a', 'p', 'q', 'r'), {}, NEW)).toBe('deep')
    expect(homeOf(at('a', 'a', 'p', 'q', 'r')).tags).toEqual(['r', 'q'])
  })

  test('a moved space shares with its new parent and its children follow', () => {
    const l = [deck('b-deck', 'b'), deck('a-deck', 'a'), deck('p-deck', 'p')]
    expect(deckAt([l[0]!, l[1]!], at('b', 'b', 'a'), {}, NEW)).toBe('a-deck')
    expect(deckAt([l[0]!], at('b', 'b', 'a'), {}, NEW)).toBe('b-deck')
    expect(deckAt([l[1]!], at('b', 'b', 'a', 'p'), {}, NEW)).toBe('a-deck')
    expect(deckAt([l[2]!], at('b', 'b', 'a', 'p', 'c'), {}, NEW)).toBe('p-deck')
  })

  test('a deck kept under an older key is found for the instance key, and the older entries stay', () => {
    const place = at('a', 'a', 'p')
    const old = { 'a.p': 'z', other: 'y' }
    expect(deckAt(list, place, old, NEW)).toBe('z')
    expect(migrated(old, place, NEW)).toEqual({ 'a.p': 'z', other: 'y', [NEW]: 'z' })
    // an old key from before the space moved is found by the space's own id
    expect(migrated({ 'a.p': 'z' }, at('b', 'b', 'p'), NEW)).toEqual({ 'a.p': 'z', [NEW]: 'z' })
    // the instance key's own deck wins over every older one
    expect(deckAt(list, place, { p: 'x', [NEW]: 'z' }, NEW)).toBe('z')
  })
})

describe('switching places', () => {
  /** The screen at a place, and a way for the host to say another. Same component, so what it keeps carries over. */
  function drawAt(first: Partial<Host>, list = LIST) {
    const fake = fakeDecks({}, { list })
    const at = (over: Partial<Host>) => <Screen host={host(over)} decks={fake.decks} editor={FakeEditor} saveDelay={20} />
    const view = render(at(first))
    return { fake, go: (over: Partial<Host>) => view.rerender(at(over)) }
  }
  const space = (...ids: string[]): Partial<Host> => ({ epic: ids[0] ?? null, space: { path: ids.map((id) => ({ id })), picked: [] } })
  const empty = () => screen.getByTestId('empty-place')

  test('a space with no deck shows the empty state and none of the deck before; back again restores it', async () => {
    const run = drawAt(space('thesis'))
    await waitFor(() => expect(openDeck()).toBe('Defence'))
    run.go(space('thesis', 'chapter', 'section'))
    await waitFor(() => expect(empty().textContent).toContain('No deck in this space yet'))
    expect(empty().textContent).toContain('create_deck')
    expect(openDeck()).toBeUndefined()
    expect(document.querySelector('[data-pane]')).toBeNull()
    run.go(space('thesis'))
    await waitFor(() => expect(openDeck()).toBe('Defence'))
    expect(screen.queryByTestId('empty-place')).toBeNull()
  })

  test('a deck opened from the empty state is that space’s, and is back with it', async () => {
    const run = drawAt(space('thesis', 'chapter', 'section'))
    await waitFor(() => expect(empty()).toBeDefined())
    screen.getByRole('button', { name: 'Another talk' }).click()
    await waitFor(() => expect(openDeck()).toBe('Another talk'))
    run.go(space('thesis'))
    await waitFor(() => expect(openDeck()).toBe('Defence'))
    run.go(space('thesis', 'chapter', 'section'))
    await waitFor(() => expect(openDeck()).toBe('Another talk'))
  })

  test('an older host, sending only the epic and its parts, gets the same', async () => {
    const part = (id: string, picked: boolean) => ({ id, heading: id, refs: [], picked })
    const run = drawAt({ epic: 'thesis' })
    await waitFor(() => expect(openDeck()).toBe('Defence'))
    run.go({ epic: 'elsewhere' })
    await waitFor(() => expect(empty().textContent).toContain('No deck in this space yet'))
    expect(openDeck()).toBeUndefined()
    run.go({ epic: 'thesis', parts: [part('intro', true)] as Host['parts'] })
    /* A part narrows the epic's deck; it is not a place with a deck of its own. */
    await waitFor(() => expect(openDeck()).toBe('Defence'))
    run.go({ epic: 'elsewhere' })
    await waitFor(() => expect(empty()).toBeDefined())
    run.go({ epic: 'thesis' })
    await waitFor(() => expect(openDeck()).toBe('Defence'))
  })

  test('a kehikko swap keeps the space’s deck: it is filed under the instance key (protocol 2.133.0), the older entry kept', async () => {
    const fake = fakeDecks({}, { list: LIST })
    const INSTANCE = 'thesis/chapter/section:kehikot.slides'
    /* Kept by an older release under the space's own id. */
    let kept: unknown = { places: { section: 'other' } }
    const places = () => (kept as { places: Record<string, string> }).places
    const at = (kehikko: string) =>
      ({
        ...host({ ...space('thesis', 'chapter', 'section'), instance: { key: INSTANCE } }),
        kehikko: { id: 1, key: kehikko, name: kehikko },
        kept,
        read: () => ({ kept }),
        remember: (next: never) => void (kept = next),
      }) as Host
    const view = render(<Screen host={at('aaaa1111')} decks={fake.decks} editor={FakeEditor} saveDelay={20} />)
    await waitFor(() => expect(openDeck()).toBe('Another talk'))
    await waitFor(() => expect(places()[INSTANCE]).toBe('other'))
    view.rerender(<Screen host={at('bbbb2222')} decks={fake.decks} editor={FakeEditor} saveDelay={20} />)
    await pause(10)
    expect(openDeck()).toBe('Another talk')
    expect(places().section).toBe('other')
  })

  test('the deck this container kept before places existed is the first place’s', async () => {
    const fake = fakeDecks({}, { list: LIST })
    const kept: Host = { ...host(space('thesis')), kept: { deck: 'other' }, read: () => ({ kept: { deck: 'other' } }), remember: () => {} }
    render(<Screen host={kept} decks={fake.decks} editor={FakeEditor} saveDelay={20} />)
    await waitFor(() => expect(openDeck()).toBe('Another talk'))
    await pause(10)
    expect(press('history')).toBeTruthy()
  })
})

describe('a place on the tree of spaces', () => {
  /* Decks as the server lists a space on the tree: each with the space that keeps it, in the tree's order. */
  const kept = (slug: string, ...steps: [string, string][]) => ({ slug, title: slug, epic: null, slides: 1, updated: 0, space: steps.map(([id, name]) => ({ id, name })) })
  const AUTH: [string, string] = ['auth', 'Auth']
  const LOGIN: [string, string] = ['login', 'Login']
  const FORM: [string, string] = ['form', 'Form']
  const list = [kept('root-talk'), kept('auth-talk', AUTH), kept('login-talk', AUTH, LOGIN), kept('form-talk', AUTH, LOGIN, FORM)]
  const place = (...ids: string[]): Place => ({ epic: ids[0] ?? null, parts: [], space: ids.length ? { path: ids.map((id) => ({ id })) } : null })

  for (const [ids, own, sections] of [
    [[], 'root-talk', [null, 'Auth', 'Auth › Login', 'Auth › Login › Form']],
    [['auth'], 'auth-talk', [null, 'Login', 'Login › Form']],
    [['auth', 'login', 'form'], 'form-talk', [null]],
  ] as [string[], string, (string | null)[]][]) {
    test(`a space shows its own deck, and offers each sub-space's under its heading: ${ids.join('/') || 'Root'}`, () => {
      const here = list.filter((one) => one.space.slice(0, ids.length).map((step) => step.id).join('/') === ids.join('/'))
      expect(deckAt(here, place(...ids), {}, NEW)).toBe(own)
      const ordered = byPlace(here, place(...ids))
      expect(ordered[0]!.slug).toBe(own)
      expect(ordered.map((one) => sectionOf(one, place(...ids)))).toEqual(sections)
      const decks = headerOf({ decks: ordered.map((one) => ({ slug: one.slug, title: one.title, section: sectionOf(one, place(...ids)) })), open: own, work: null })
      const options = (decks.find((item) => item.id === 'deck') as { options: { group?: string }[] }).options
      expect(options.map((one) => one.group ?? null)).toEqual(sections)
    })
  }

  test('a space with no deck of its own shows none, and still offers its sub-spaces’', () => {
    expect(deckAt([kept('login-talk', AUTH, LOGIN)], place('auth'), {}, NEW)).toBeNull()
  })
})
