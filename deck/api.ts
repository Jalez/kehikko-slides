/**
 * The contract between the slides server (`doors.ts`) and its page
 * (`src/wire/decks.ts`): every path, every request and every answer, said once
 * so the two cannot drift. Types and constants only; nothing here does I/O.
 *
 * Every answer carries `ok`. A refusal is `{ ok: false, error }`, where `error`
 * is a sentence a person can read.
 */

import type { CitationView } from 'kehikot-module-protocol'
import type { ShownProposal } from 'kehikot-module-protocol/proposals'

/** What a deck's file name may be: `<slug>.md` under `.kehikot/slides/`. */
export const SLUG = /^[a-z0-9][a-z0-9-]{0,79}$/

/** The largest deck this module keeps, in characters. */
export const MAX_DECK_CHARS = 500_000

/** How many undo entries each deck keeps. */
export const HISTORY_PER_DECK = 50

export const PATHS = {
  /** GET ?project — the decks in a project. POST {@link CreateDeck} — a new deck. */
  decks: '/api/decks',
  /** GET ?project&slug — one deck. PUT {@link SaveDeck}, PATCH {@link RetitleDeck}, DELETE {@link DeleteDeck}. */
  deck: '/api/deck',
  /** GET ?project&slug — the undo trail, newest first. */
  history: '/api/history',
  /** POST {@link UndoEntry}. */
  undo: '/api/undo',
  /** GET ?project — server-sent events, one {@link DeckChange} per change to any deck file. */
  watch: '/api/watch',
  /** GET ?project&slug — server-sent events of {@link PresentState}. POST {@link PresentMove}. */
  present: '/api/present',
  /**
   * GET ?project&slug — server-sent events of {@link PointerState}. Pointed over MCP (`show_slide`), never by a page.
   * `&presenting=1`: the page is giving a talk, and is counted but sent no pointing.
   * POST {@link PointerSaid}: a page saying what it did with one pointing, so the door can tell its caller.
   */
  pointer: '/api/pointer',
  /**
   * GET ?project&projectId — where a project is now: `{ project, id, movedFrom }`. For a window of its own (the
   * presenter, the print view) opened on a path and an id, which asks it again when the folder may have moved.
   * Refused when the folder is now another project (`projectId` is not its id).
   */
  where: '/api/where',
  /** GET ?project&slug — every slide's sources, looked for in their files: {@link CitationsReply}. */
  citations: '/api/citations',
  /** GET ?project&path&from&to — the exact words of a project file between two byte offsets: {@link SourceReply}. */
  source: '/api/source',
  /**
   * GET ?project&path&ticket — the bytes of a picture a slide names by a project-relative path. Not JSON, and behind
   * the page's ticket, in the address because an `<img>` sends no header.
   */
  asset: '/api/asset',
  /** GET ?project&slug — the proposed changes to a deck, open ones measured against it and the recent settled ones: {@link ProposalsReply}. */
  proposals: '/api/proposals',
  /** POST {@link AnswerProposal} — accept or decline one. */
  proposal: '/api/proposal',
  /**
   * The presenter's side of the audience view. GET ?project&slug&ticket — server-sent events of {@link AudienceLink}: the
   * link to hand out (made, or the one already made for this deck) and how many windows are following it. The stream being
   * open is what says the presenter is there. POST {@link RenewAudience} makes a new link and ends the old one.
   */
  audience: '/api/audience',
} as const

/**
 * The audience view: a page of its own at `/audience/<key>` that shows only the slide the presenter is on. It is
 * not under `/api/`: the key in the address is its only credential, and nothing the page is given can write.
 *   GET  /audience/<key>         the page.
 *   GET  /audience/<key>/events  server-sent events of {@link AudienceEvent}; the whole state first, then every change.
 *   GET  /audience/<key>/alive   200 while the link works, 404 once it does not.
 *   GET  /audience/<key>/asset?path=  a picture the shown slide names.
 * Every other method is refused with 405.
 */
export const AUDIENCE_PREFIX = '/audience/'

/** What the presenter's window is told: the link's path (add the page's own origin) and who follows it. */
export interface AudienceLink {
  path: string
  viewers: number
}

export interface RenewAudience {
  project: string
  slug: string
}

/** The one slide an audience page is sent: what it draws and nothing else. Notes, sources and section links never leave the server. */
export interface AudienceSlide {
  layout: 'title' | 'bullets' | 'two-column' | 'image' | 'quote'
  body: string
}

/**
 * What an audience page is told. `presenter` is whether the presenter's window is open right now: when it is not, the
 * page keeps the last slide and says so. `slide` is null while the deck has nothing to show (or is gone) and while `blank`.
 */
export interface AudienceState {
  presenter: boolean
  blank: boolean
  index: number
  count: number
  aspect: '16:9' | '4:3'
  slide: AudienceSlide | null
}

/** A state, or the end of the link (a new one was made, or the presenter has been away too long). */
export type AudienceEvent = ({ ended?: false } & AudienceState) | { ended: true; why: 'renewed' | 'over' }

export interface Refusal {
  ok: false
  error: string
}

/** One row of the deck list. `updated` is the file's mtime in ms. */
export interface DeckSummary {
  slug: string
  title: string
  epic: string | null
  slides: number
  updated: number
  /**
   * The space whose folder keeps the deck, root first, with names (`[]`: Root), once the project is on the tree of
   * spaces. Absent before that, when a deck belongs where its `epic` tag says.
   */
  space?: { id: string; name: string }[]
}

/** A deck as stored. `version` is opaque: send it back as `base` when saving. */
export interface DeckFile {
  slug: string
  text: string
  version: string
}

export interface DecksReply {
  ok: true
  /** Most recently changed first. */
  decks: DeckSummary[]
}

export interface DeckReply extends DeckFile {
  ok: true
}

/** PUT /api/deck. With `base`, refused (409, {@link Conflict}) unless the deck is still at that version. */
export interface SaveDeck {
  project: string
  slug: string
  text: string
  base?: string
}

export interface Saved {
  ok: true
  version: string
}

/** 409: somebody else wrote first. `text`/`version` are what is there now (null: the deck is gone). */
export interface Conflict extends Refusal {
  version: string | null
  text: string | null
}

/** POST /api/decks. */
export interface CreateDeck {
  project: string
  title: string
  epic?: string | null
}

export interface Created {
  ok: true
  slug: string
  version: string
}

/** PATCH /api/deck: changes the front-matter title; the slug and file stay. */
export interface RetitleDeck {
  project: string
  slug: string
  title: string
}

/** DELETE /api/deck. */
export interface DeleteDeck {
  project: string
  slug: string
}

export interface Done {
  ok: true
}

/** One agent write, as the history list shows it (the previous text is kept on disk, not sent). */
/** A proposed change as the page sees it (protocol 2.71.0, `kehikot-module-protocol/proposals`). */
export type { ShownProposal as ProposalView } from 'kehikot-module-protocol/proposals'

export interface ProposalsReply {
  ok: true
  /** Pending and stale, oldest first. */
  proposals: ShownProposal[]
  /** What became of recent ones, newest first. */
  settled: ShownProposal[]
}

/** The person's answer to one proposal. Accept takes `final` (their own text) or `hunks` (the indexes to take) or neither. */
export interface AnswerProposal {
  project: string
  id: string
  decision: 'accept' | 'decline'
  reason?: string
  final?: string
  hunks?: number[]
  /** The version of the proposal on screen (`proposalRevision`): the answer is refused when it was revised since. */
  seen?: string
}

export interface HistoryEntry {
  id: string
  slug: string
  /** ISO time. */
  at: string
  agent: string
  summary: string
}

export interface HistoryReply {
  ok: true
  /** Newest first. */
  entries: HistoryEntry[]
}

/** POST /api/undo: put the deck back to how it was before entry `id`. */
export interface UndoEntry {
  project: string
  slug: string
  id: string
}

/** `version` is null when the undo removed a deck an agent had created. */
export interface Undone {
  ok: true
  version: string | null
}

/** One event on /api/watch. `version` null: the deck's file is gone. */
export interface DeckChange {
  slug: string
  version: string | null
}

/** Where a talk is. `at` is ms since the epoch of the last move, 0 when nobody has moved yet. */
export interface PresentState {
  slug: string
  index: number
  blank: boolean
  at: number
}

/** POST /api/present. */
export interface PresentMove {
  project: string
  slug: string
  index: number
  blank?: boolean
}

/**
 * The slide a deck was last pointed at from outside its page. `at` is ms since the epoch of that
 * pointing, 0 when nothing has pointed yet; a page goes to each pointing once, told apart by `at`.
 */
export interface PointerState {
  slug: string
  index: number
  at: number
}

/**
 * What a page did with the pointing made at `at`. `shown`: the slide is on its screen. `outside`: on its screen
 * though the parts picked there leave it out, drawn as the slide in hand. `stale`: not turned, the text it holds has
 * no such slide. `presenting`: not turned, it is giving a talk. `hidden`: its window was hidden when it answered.
 */
export interface PointerSaid {
  project: string
  slug: string
  at: number
  did: 'shown' | 'outside' | 'stale' | 'presenting'
  hidden: boolean
}

/** One source of one slide, as the store found it: the protocol's view of a citation. */
export type { CitationView }

export interface CitationsReply {
  ok: true
  /** Indexed like the deck's slides. */
  slides: CitationView[][]
}

export interface SourceReply {
  ok: true
  text: string
}

/*
 * The names the page was written against. The page and the server were built
 * side by side against one contract; these keep both spellings pointing at the
 * one set of shapes above rather than at two that could drift.
 */
export type Version = string
export type WatchEvent = DeckChange
export type ListDecksReply = DecksReply
export type ReadDeckReply = DeckReply
export type WriteDeckReply = Saved
export type ConflictReply = Conflict
export type CreateDeckReply = Created
