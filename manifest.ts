import { MANIFEST_KIND, MODULE_FOLDERS, PROTOCOL, manifestSchema, moduleFolder, type Manifest } from 'kehikot-module-protocol'
import pkg from './package.json'

export const ID = 'kehikot.slides'
/** The module's version: package.json's, the one place it is written. A release is tagged with it. */
export const VERSION: string = pkg.version

/**
 * Where this module would like to answer. Said once, here, and read by
 * `vite.config.ts` and `register.ts`. Modules on this machine sit ten apart, so
 * a drift up from one never lands on a neighbour's number.
 */
export const PREFERRED_PORT = 7990

/**
 * Parsed rather than shipped as a bare object: the cheapest way to learn this
 * file says something no host will accept is to fail when it is imported.
 */
export const MANIFEST: Manifest = manifestSchema.parse({
  kind: MANIFEST_KIND,
  protocol: PROTOCOL,
  id: ID,
  name: 'Slides',
  /* The icon a host draws beside the name: a key of the protocol's module icons, never a path
     or URL; the same key Kehikot's official list gives it. */
  icon: 'lucide:presentation',
  version: VERSION,
  /* Where a host files this module in its list, most fitting first. */
  tags: ['writing'],
  summary: 'Presentation decks for a paper: Markdown slides that follow the paper as you read and present.',
  /* The format of what this module keeps under `.kehikot/`. Raise it only in the release that first writes data an older release cannot read.
     2: on the tree of spaces, each space's decks in its own folder, the undo trail in Root's (`store.ts`). */
  dataVersion: 2,
  /* What this module's PRESENCE obliges an agent to do. Composed into every
     agent's prompt on the canvas, so write it to somebody who just arrived. */
  guidance:
    'This canvas has Slides on it: presentation decks kept as Markdown files in the project, each in its space’s '
    + 'folder under .kehikot/. Slides linked to a paper section follow the paper as it is read, and turn the '
    + 'paper when shown. `list_decks` and `read_deck` show what exists; read a deck before changing it. To draft a '
    + 'talk, read the document’s sections and source with the document provider’s tools, then `create_deck` and `write_deck` with one or '
    + 'more slides per section and speaker notes after a `Notes:` line, and `link_slide` each slide to its section. '
    + '`edit_slide` changes one slide. `show_slide` turns the page to the slide you are talking about; it writes '
    + 'nothing, counts slides from 0, and does not turn a talk. Another module points by setting the passage on the '
    + 'deck’s file, with `page` counted from 1. Every write is kept in the deck’s history and the person can undo it, so give '
    + 'a one-line `summary` and your name as `agent`. Do not edit the .md files directly while the person is editing.',
  entry: '/app',
  /* What its content belongs to (protocol 2.29.0): one mode per scope, the default first. */
  modes: [
    { id: 'slides', label: 'Slides', scope: 'project', scopeSays: 'the decks in this project, whatever epic is open' },
  ],
  mcp: {
    url: '/mcp',
    transport: 'http',
    about:
      'Read, draft and edit presentation decks (Markdown slides) for a project, link slides to paper sections, and '
      + 'show a slide on the page. Every write is recorded so the person can undo it.',
  },
  extensions: { emits: [], consumes: [] },
  /* A description, not a request: the deck moves to the slides for the section
     the paper is on — what the host draws as "follows a passage". */
  reacts: ['passage', 'parts'],
  declares: {
    protocol: `>=${PROTOCOL} <${PROTOCOL + 1}`,
    /* `agents:message` is `messages.notify` alone, from the server: when the person has answered every
       proposal an agent session made to a deck, that session is told once what they decided, with the
       reasons for what they declined (`digest.ts`, the protocol's follow-up digest). */
    /* `services:read` is `services.find`, from the server: which module keeps the project's document
       (`document.proposals`), so a slide may cite and show the files in that module's folder, and an error
       can name its tools (`host-ask.ts`, `documentsOf`). */
    /* `spaces:read` is `spaces.tree`, from the server: on the tree of spaces, which space keeps which deck (`host-ask.ts`, `holdTreeOf`). */
    uses: ['epics:read', 'passage:set', 'showing:set', 'state:keep', 'address:open', 'agents:message', 'services:read', 'spaces:read'],
    /* True because this module keeps material and takes writes: the host then
       frames it on its real origin, so its scripts and `/api` calls are plain
       same-origin requests and nothing needs a permissive CORS header that
       would let any page read the write ticket. See vite.config.ts. */
    storage: true,
    prompt: false,
  },
  /* The folder under `.kehikot/` this module is the only writer of (protocol 2.85.0), so a module
     that shows the project's files can say whose a file is without naming this one. */
  services: {
    [MODULE_FOLDERS]: {
      name: 'Slides',
      folders: [{ folder: moduleFolder(ID), says: 'The presentation decks, one Markdown file per deck with its speaker notes and citations, and the history of agent writes.', derived: false }],
    },
  },
  health: '/healthz',
})
