/* The shared test preload (protocol 2.104.0): the running app's environment never reaches a test. */
import 'kehikot-module-protocol/testing/setup'

import { GlobalRegistrator } from '@happy-dom/global-registrator'

/* A document for the tests that render one; the pure tests do not care. */
GlobalRegistrator.register()

/* The page is a standards-mode document; happy-dom leaves `compatMode` unset,
   which KaTeX reads as quirks mode and warns about on every formula. */
if (document.compatMode !== 'CSS1Compat') Object.defineProperty(document, 'compatMode', { value: 'CSS1Compat' })

/* The host, for the tests that are not about it: it holds every folder it is asked about. A test of what the
   host says sets its own (`test/host.ts`) and puts this back. */
const { holdsEveryFolder, noDocuments } = await import('./host.ts')
holdsEveryFolder()
noDocuments()

/* A blip is not an outage (protocol 2.183.0): the page asks again quietly and says down only after 10 s. These tests
   are about what the page shows once its server IS down, so here it is down at the first failure; the quiet retries
   are the protocol's own to test. */
import { standingRules } from 'kehikot-module-protocol/client'
standingRules({ retries: [], downAfterMs: 0 })
