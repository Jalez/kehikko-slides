import { describe, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runFeatures } from 'kehikot-module-protocol/testing/gherkin'

import { steps, World } from './steps.ts'

const read = (file: string) => readFileSync(join(import.meta.dir, file), 'utf8')
const features = readdirSync(import.meta.dir)
  .filter(name => name.endsWith('.feature'))
  .sort()
  .map(name => ({ file: 'behaviour/' + name, text: read(name) }))
const known = Array.from(read('../docs/use-cases.md').matchAll(/^- \*\*(UC-[A-Z0-9-]+)\*\* /gm), match => match[1]!)

runFeatures({
  features, steps,
  world: async () => new World(),
  runner: { describe, test },
  useCases: { known, uncovered: JSON.parse(read('uncovered.json')) },
  main: true,
})
