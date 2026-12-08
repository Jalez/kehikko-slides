import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { Cover, coverFor, useKept, useServerStanding, type CoverState } from 'kehikot-module-protocol/client/react'
import { instanceKeyOf, placeSpaceIds } from 'kehikot-module-protocol'


import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { NameForm } from '@/components/menu'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Hint } from '@/controls'
import { DeckEditor, type Editor } from '@/editor/deck-editor'
import { footerItems } from '@/footer'
import { headerOf, type Work } from '@/header'
import { HeaderMenu } from '@/header-menu'
import { HistoryDialog } from '@/history'
import { OpenAddressContext, openerOf } from '@/lib/links'
import { byPlace, deckAt, homeOf, isKept, migrated, sectionOf, spaceOf, type Kept, type Place } from '@/lib/places'
import { PictureProject } from '@/slides/markdown'
import { decks as realDecks, type Decks } from '@/wire/decks'
import { useKeeps, useKehikot, type Host, type Press } from '@/wire/use-kehikot'
import { Workspace } from '@/workspace'

import type { DeckSummary, WatchEvent } from '../deck/api.ts'
import { ID } from '../manifest.ts'
import type { SaveState } from './use-deck.ts'

/** What the host's cover says while this page reads a deck (protocol 2.84.0): on the first load and after a switch. */
export const LOADING_DECK = 'Loading the deck…'

export function App() {
  return <Screen host={useKehikot()} />
}

/**
 * The slides screen: the open deck's workspace, and nothing over it.
 *
 * It used to have a strip of its own — the deck switcher, the save word, following, Present,
 * Presenter view, Export PDF, History — and, when narrow, a second row of tabs. All of that is
 * declared to the host (`header.ts`) and drawn in the container's own header as View, Go and Run;
 * a page no host draws that for has the same items behind one small control in its corner
 * (`header-menu.tsx`). What a menu cannot hold is asked in a dialog: a new deck's name, a new name
 * for this one. Whether the deck is saved is a dot in the corner, and a word where there is room —
 * or, with a host that draws the footer, a word in that row beside the slide number (`footer.ts`).
 *
 * Rendered from a plain `Host` and a `Decks` client, so a test draws it with fakes.
 */
export function Screen({
  host,
  decks = realDecks,
  editor = DeckEditor,
  saveDelay = 600,
  publishDelay,
}: {
  host: Host
  decks?: Decks
  /** The Markdown editor; CodeMirror unless a test swaps it. */
  editor?: Editor
  saveDelay?: number
  publishDelay?: number
}) {
  const project = host.projectPath
  const hostOpens = host.openAddress
  const hostAnswers = host.answers
  const openAddress = useMemo(() => openerOf({ answers: hostAnswers, openAddress: hostOpens }), [hostAnswers, hostOpens])
  const [list, setList] = useState<DeckSummary[] | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  /* Kept per container (protocol 2.51.0): the deck this container shows is a way of looking at the
     project's decks, so it is back after a restart. The decks themselves are files on disk. */
  const keeps = useKeeps(host)
  /* Each place keeps its own deck, under its instance key. `deck`, the one deck this container used to keep, is
     what the place the page first arrives on had, until the first write of `places`. */
  const [chosen, setChosen] = useKept<Kept | null>(keeps, 'places', null, (value) => value === null || isKept(value))
  const legacy = isRecord(keeps.kept) && typeof keeps.kept.deck === 'string' ? keeps.kept.deck : null
  const pickedIds = host.parts.filter((part) => part.picked).map((part) => part.id)
  const spaceIds = (host.space?.path ?? []).map((step) => step.id)
  const spacePicked = host.space?.picked ?? []
  const place: Place = useMemo(
    () => ({ epic: host.epic, parts: pickedIds, space: spaceIds.length ? { path: spaceIds.map((id) => ({ id })), picked: spacePicked } : null }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [host.epic, pickedIds.join(','), spaceIds.join('.'), spacePicked.join(',')],
  )
  /* Filed under the instance key (protocol 2.133.0): the space's, whatever kehikko shows it. */
  const key = instanceKeyOf({ instance: host.instance ?? null, space: { path: placeSpaceIds({ epic: place.epic, parts: place.parts, space: spaceIds }).map((id) => ({ id })) } }, ID)
  const [state, setState] = useState<SaveState | null>(null)
  const [watched, setWatched] = useState<WatchEvent | null>(null)
  /* Bumped to remount the workspace with what is on disk (after an undo). */
  const [generation, setGeneration] = useState(0)
  /** The open deck's way to write what is typed; History asks before an undo. */
  const settle = useRef<(() => Promise<boolean>) | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  /* The one name being asked for, if any: a new deck's, or a new one for the open deck. */
  const [naming, setNaming] = useState<'new' | 'rename' | null>(null)
  /* What the open deck's own header items are made of (see Workspace), and what takes a press on one. */
  const [work, setWork] = useState<Work | null>(null)
  const act = useRef<Press | null>(null)

  /* The space the person is in, by ids: on the tree of spaces, its decks and each sub-space's are listed. */
  const viewIds = spaceOf(place).ids
  const view = viewIds.join('/')
  const refresh = useCallback(async () => {
    if (!project) return
    try {
      setList(await decks.list(project, view ? view.split('/') : []))
      setFailed(null)
    } catch (caught) {
      setFailed(said(caught))
      setList((was) => was ?? [])
    }
  }, [decks, project, view])

  const latest = useRef(refresh)
  latest.current = refresh
  useEffect(() => {
    /* The open deck stays: it is kept for this container, and one that is not in this project's list
       is replaced by the first below. */
    setList(null)
    if (!project) return
    return decks.watch(project, (event) => {
      /* A fresh object each time, so the same version announced twice still arrives. */
      setWatched({ ...event })
      void latest.current()
    })
  }, [project, decks])
  /* Read again for another space without letting go of the list on screen: arriving is never a blank. */
  useEffect(() => {
    void refresh()
  }, [refresh])

  const ordered = useMemo(() => byPlace(list ?? [], place), [list, place])

  /* The deck this place shows, worked out from what is on disk and what the place kept, so arriving
     somewhere is the same render as the place changing: nothing of the place before is ever drawn.
     A place with no deck has none open, and says so. */
  const keptHere = useMemo(() => migrated(chosen ?? (legacy ? { [key]: legacy } : {}), place, key), [chosen, legacy, key, place])
  const open: string | null = list && !(failed && !list.length) ? deckAt(list, place, keptHere, key) : null
  const setOpen = useCallback((slug: string) => setChosen((was) => ({ ...(was ?? {}), [key]: slug })), [setChosen, key])
  /* What was worked out is kept, so a deck made first or removed elsewhere does not move the one on screen. */
  useEffect(() => {
    if (open && keptHere[key] !== open) setOpen(open)
  }, [open, keptHere, key, setOpen])

  /* A deck kept under an older spelling of this place is written under its instance key; the older entry stays. */
  useEffect(() => {
    if (chosen && !chosen[key] && keptHere[key]) setChosen(keptHere)
  }, [chosen, keptHere, key, setChosen])

  const create = async (title: string) => {
    if (!project) return false
    try {
      const slug = await decks.create(project, title, homeOf(place).epic, viewIds)
      await refresh()
      setOpen(slug)
      return true
    } catch (caught) {
      setFailed(said(caught))
      return false
    }
  }

  /*
   * Every not-ready moment is the protocol's one cover, in the order that is true: waiting before
   * anything has greeted the page, then unhosted, then no project. The server not answering takes
   * the screen only while there is no list to show — over an open deck it is the alert line above,
   * so nothing being edited is taken away.
   */
  const server = useServerStanding()
  const ready: CoverState | null = coverFor({ where: host.where, projectPath: host.projectPath, server })
  const cover = ready === 'down' && list?.length ? null : (ready ?? (!list ? 'loading' : null))
  /* The host's cover is held until the page is drawn (protocol 2.70.0): once the list is read and the open deck has
     come in, or a cover says why there is nothing to draw. */
  const drawn = cover === 'waiting' || cover === 'loading' ? false : cover !== null ? true : !open || (state !== null && state !== 'loading')
  const hostReady = host.ready
  const hostLoading = host.loading
  /* While a switched-to deck comes in, the host's cover again, in this module's words (protocol 2.84.0). */
  useEffect(() => {
    if (drawn) hostReady?.()
    else hostLoading?.(LOADING_DECK)
  }, [drawn, hostReady, hostLoading])

  const home = homeOf(place)
  const here = ordered.find((one) => one.slug === open) ?? null
  const retitle = async (title: string) => {
    if (!project || !here) return false
    try {
      await decks.retitle(project, here.slug, title)
      await refresh()
      return true
    } catch (caught) {
      setFailed(said(caught))
      return false
    }
  }

  /*
   * The header: declared whole, and again only when it is a different list. While there is no
   * project or no list there is nothing to offer, and the page says so by declaring none.
   */
  /* The host draws the footer: where the page is in the deck, the save word and what went wrong are said there, not drawn here. */
  const footed = host.where === 'hosted' && host.drawsFooter === true
  const items = useMemo(
    () => (project && list && !cover ? headerOf({ decks: ordered.map((one) => ({ slug: one.slug, title: one.title, section: sectionOf(one, place) })), open, work: open ? work : null, surface: host.drawsHeader === true, footed }) : []),
    [project, list, cover, ordered, open, work, host.drawsHeader, footed, place],
  )
  const itemsKey = JSON.stringify(items)
  const { header } = host
  useEffect(() => {
    header(items)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [header, itemsKey])
  /*
   * The footer, declared whole and again only when it is a different list, and only to a host that
   * says it draws one: with any other host nothing is declared and the page draws its own rows.
   * While the cover is up there is nothing to say, and the list is empty.
   */
  const footerSaid = footed
    ? JSON.stringify(
        cover
          ? []
          : footerItems({
              work: open ? work : null,
              deck: here?.title ?? null,
              save: open && state ? state : null,
              trouble: failed,
            }),
      )
    : null
  const { footer } = host
  useEffect(() => {
    if (footerSaid !== null) footer(JSON.parse(footerSaid))
  }, [footerSaid, footer])
  const press: Press = (pressing) => {
    const { item, value } = pressing
    /* What the footer holds — Previous, Next and the slides to go to — is the open deck's to take. */
    if (pressing.place === 'footer') return act.current?.(pressing) ?? 'No deck is open here.'
    if (item === 'deck') {
      const to = typeof value === 'string' && value.startsWith('d') ? ordered[Number(value.slice(1))] : undefined
      if (!to) return 'That deck is no longer one of this project’s.'
      setOpen(to.slug)
    } else if (item === 'history') setHistoryOpen(true)
    else if (item === 'deck-new') setNaming('new')
    else if (item === 'deck-rename') setNaming('rename')
    else if (item === 'deck-remove') {
      if (!project || !here) return 'No deck is open.'
      void decks
        .remove(project, here.slug)
        .then(refresh)
        .catch((caught: unknown) => setFailed(said(caught)))
    } else return act.current?.(pressing) ?? 'That is not something these slides have.'
    return true
  }
  host.presses.current = press
  const { presses } = host
  useEffect(
    () => () => {
      presses.current = null
    },
    [presses],
  )

  /* F2 renames the open deck, as it did on its row in the deck menu — from anywhere in the page now. */
  const canName = !!project && !!here && !work?.presenting
  useEffect(() => {
    if (!canName) return
    const down = (event: KeyboardEvent) => {
      if (event.key !== 'F2' || event.metaKey || event.ctrlKey || event.altKey) return
      event.preventDefault()
      setNaming('rename')
    }
    window.addEventListener('keydown', down)
    return () => window.removeEventListener('keydown', down)
  }, [canName])

  return (
    <div data-kehikot-page className="relative flex h-screen flex-col text-sm">
      {/* No strip. The page's own way to the items, only where no host draws them: nobody frames this page, or
          the host says it draws none, or says nothing and has not pressed one yet. */}
      {host.where !== 'hosted' || !(host.drawsHeader ?? host.pressed) ? <HeaderMenu items={items} onPress={press} /> : null}
      {open && state && !cover && !footed ? <SaveWord state={state} /> : null}
      <Dialog open={naming !== null} onOpenChange={(now) => !now && setNaming(null)}>
        <DialogContent className="max-w-xs gap-2 p-3">
          <DialogHeader>
            <DialogTitle className="text-sm">{naming === 'rename' ? 'Rename this deck' : 'New deck'}</DialogTitle>
            <DialogDescription className="text-xs">
              {naming === 'rename' ? 'Its file keeps its name; only the title changes.' : 'A deck is one Markdown file in this project.'}
            </DialogDescription>
          </DialogHeader>
          {naming ? (
            <NameForm
              heading=""
              initial={naming === 'rename' ? (here?.title ?? '') : ''}
              label="deck name"
              maxLength={80}
              onSave={(name) => (naming === 'rename' ? retitle(name) : create(name))}
              onDone={() => setNaming(null)}
            />
          ) : null}
        </DialogContent>
      </Dialog>
      {project && open ? (
        <HistoryDialog
          open={historyOpen}
          onOpenChange={setHistoryOpen}
          decks={decks}
          project={project}
          slug={open}
          beforeUndo={() => settle.current?.() ?? Promise.resolve(true)}
          onUndone={() => setGeneration((n) => n + 1)}
        />
      ) : null}
      {failed && cover !== 'down' && !footed ? (
        <p role="alert" className="text-destructive border-b px-3 py-1 text-xs">
          {failed}
        </p>
      ) : null}
      <main className="@container flex min-h-0 flex-1 flex-col">
        {cover ? (
          <Cover state={cover} name="Slides" onRetry={() => void refresh()} />
        ) : !project || !list ? null : !open ? (
          <EmptyPlace onCreate={create} others={ordered} onOpen={setOpen} here={home.epic !== null || spaceIds.length > 0} />
        ) : (
          <PictureProject.Provider value={project}>
            <OpenAddressContext.Provider value={openAddress}>
            <Workspace
              key={open}
              reread={generation}
              settle={settle}
              decks={decks}
              host={host}
              keeps={keeps}
              project={project}
              slug={open}
              watched={watched}
              editor={editor}
              theme={host.theme}
              saveDelay={saveDelay}
              publishDelay={publishDelay}
              onWork={setWork}
              act={act}
              onState={setState}
            />
            </OpenAddressContext.Provider>
          </PictureProject.Provider>
        )}
      </main>
    </div>
  )
}

function said(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught)
}

const WORDS: Record<SaveState, string> = {
  loading: 'opening…',
  saved: 'saved',
  unsaved: 'editing',
  saving: 'saving…',
  conflict: 'not saved',
  failed: 'not saved',
}

/**
 * Whether the deck is saved, laid over the bottom right corner where it takes no row: a dot, with the
 * word as its tooltip, and the word itself where the page is wide enough to have room beside the
 * slide's number.
 */
function SaveWord({ state }: { state: SaveState }) {
  const bad = state === 'conflict' || state === 'failed'
  return (
    <span className="@container pointer-events-none absolute right-1.5 bottom-1.5 z-20 flex w-full items-center justify-end">
      <Hint text={WORDS[state]}>
        <span
          role="img"
          aria-label={WORDS[state]}
          className={`pointer-events-auto size-2 shrink-0 rounded-full @min-[520px]:hidden ${bad ? 'bg-destructive' : state === 'saved' ? 'bg-muted-foreground/50' : 'bg-foreground/70'}`}
        />
      </Hint>
      <span
        data-testid="save-state"
        className={`bg-background/80 hidden rounded px-1 text-[11px] @min-[520px]:inline ${bad ? 'text-destructive' : 'text-muted-foreground'}`}
      >
        {WORDS[state]}
      </span>
    </span>
  )
}

/**
 * A place with no deck. It says so in the place's words, shows how to make one, what an agent can do,
 * and offers the project's other decks to open here: the person's way on, rather than a blank.
 */
function EmptyPlace({
  onCreate,
  others,
  onOpen,
  here,
}: {
  onCreate(title: string): Promise<boolean>
  others: DeckSummary[]
  onOpen(slug: string): void
  /** Whether the place is a space, rather than the project as a whole. */
  here: boolean
}) {
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  return (
    <div data-testid="empty-place" className="m-auto flex w-full max-w-xs flex-col gap-3 overflow-auto p-6">
      <form
        className="flex flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          setBusy(true)
          void onCreate(title.trim() || 'Untitled deck').finally(() => setBusy(false))
        }}
      >
        <p className="text-xs font-medium">{here ? 'No deck in this space yet' : 'No deck in this project yet'}</p>
        <p className="text-muted-foreground text-xs">
          A deck is one Markdown file in this project. Name one to start it {here ? 'here' : 'now'}; you can rename it later.
        </p>
        <div className="flex gap-2">
          <Input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="Untitled deck"
            aria-label="deck title"
            maxLength={80}
            className="h-8 text-xs"
          />
          <Button type="submit" size="sm" className="h-8 text-xs" disabled={busy}>
            Create deck
          </Button>
        </div>
      </form>
      <p className="text-muted-foreground text-xs">
        An agent can draft one for you: ask it for a deck, and it writes the Markdown with create_deck and write_deck.
      </p>
      {others.length ? (
        <div className="flex flex-col gap-1">
          <p className="text-muted-foreground text-xs">Or open one of this project’s decks here</p>
          {others.slice(0, 6).map((one) => (
            <Button key={one.slug} type="button" variant="outline" size="sm" className="h-7 justify-start text-xs" onClick={() => onOpen(one.slug)}>
              {one.title}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
