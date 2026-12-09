import { DOCUMENT_PROPOSALS, KEHIKOT_DIR, SERVICE_SPACE, documentsFolder, spaceOfKehikotPath } from 'kehikot-module-protocol'
import { askHost, findService, projectOnTree, resolveDoorProject, type DoorProject } from 'kehikot-module-protocol/serve'

import { ID } from './manifest.ts'
import { holdTree, type TreeAt } from './store.ts'

/**
 * Which project is this folder? Asked of the host, in this server, wherever a folder a caller named
 * is about to be read or written under (protocol 2.3.0, `resolveDoorProject`). A page's word, or an
 * agent's, is not the host's.
 *
 * What is worked on is the path the answer gives back, never the folder that was asked about: a caller
 * that learnt a path before the folder was renamed is followed to where the project is now, once, and
 * only after the host has said the new path is the same project. A host that says no, and no host
 * answering at all, are refusals: nothing is read and nothing is written. A run that is going when its
 * project is renamed asks here too, to find where its record goes (`runs/spawn.ts`).
 */
export type Resolve = (folder: string) => Promise<DoorProject>

export const resolveProject: Resolve = (folder) => resolveDoorProject(folder)

let resolver: Resolve = resolveProject

/** For the tests: the host's answer, stubbed. `null` puts the real one back. */
export function setHostResolve(resolve: Resolve | null): void {
  resolver = resolve ?? resolveProject
}

export const resolveFolder: Resolve = (folder) => resolver(folder)

/**
 * The document this project's slides are about, when a module here provides one (`document.proposals`,
 * protocol 2.83.0): its name, its tools and the folder its documents are kept under. Asked of the host,
 * never spelled here — this module does not know which module keeps the document, nor where. Null when
 * nothing provides it or the host does not answer: then a slide reads and cites only the project's own
 * files, and nothing under a dot-folder.
 *
 * Kept a little while per project, since every picture a slide shows asks.
 */
export type Documents = { name: string; folder: string; module?: string | null; sections: string; source: string }
export type FindDocuments = (project: string) => Promise<Documents | null>

/** The provider's module folder name, from its descriptor's main file, when its documents are kept in the tree (`root` has `{space}`); else null. */
export function documentsModule(descriptor: { root: string; main: string }): string | null {
  if (!descriptor.root.includes(SERVICE_SPACE)) return null
  return spaceOfKehikotPath(`${KEHIKOT_DIR}/${descriptor.main}`)?.module ?? null
}

const findDocuments: FindDocuments = async (project) => {
  const found = await findService(DOCUMENT_PROPOSALS, { module: ID, project })
  if (!found.ok) return null
  const { name, descriptor } = found.provider
  return { name, folder: documentsFolder(descriptor), module: documentsModule(descriptor), sections: descriptor.tools.sections, source: descriptor.tools.source }
}

const DOCUMENTS_KEPT_MS = 30_000
const kept = new Map<string, { at: number; documents: Promise<Documents | null> }>()
let finder: FindDocuments = findDocuments

/** The document provider for a project (see {@link Documents}). Never throws. */
export function documentsOf(project: string): Promise<Documents | null> {
  const now = Date.now()
  const hit = kept.get(project)
  if (hit && now - hit.at < DOCUMENTS_KEPT_MS) return hit.documents
  const documents = finder(project).catch(() => null)
  kept.set(project, { at: now, documents })
  return documents
}

/** For the tests: who provides the document, stubbed. `null` puts the real question back. */
export function setDocuments(find: FindDocuments | null): void {
  finder = find ?? findDocuments
  kept.clear()
}

/**
 * The project's tree of spaces, asked of the host (`spaces.tree`) once the host has moved the project to the tree
 * (`projectOnTree`), and held for the store (`holdTree`): which space keeps which deck. Asked by every door that works
 * on a project (`projectAt` in `doors.ts`). A host that does not answer leaves what it said last; before the project is
 * on the tree nothing is asked. Never throws.
 */
export type AskTree = (project: string) => Promise<TreeAt | null>

const askTree: AskTree = async (project) => {
  const asked = await askHost('spaces.tree', {}, { module: ID, project })
  return asked.ok ? { tree: asked.data.tree, holds: asked.data.holds ?? [] } : null
}

let treeAsker: AskTree = askTree

export async function holdTreeOf(project: string): Promise<void> {
  if (!projectOnTree(project)) return
  const at = await treeAsker(project).catch(() => null)
  if (at) holdTree(project, at)
}

/** For the tests: what the host says the tree is, stubbed. `null` puts the real question back. */
export function setTreeAsk(ask: AskTree | null): void {
  treeAsker = ask ?? askTree
}
