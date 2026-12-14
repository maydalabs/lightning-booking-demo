import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export function render() {
  const root = join(import.meta.dirname, '..')
  const trace = JSON.parse(readFileSync(join(root, 'examples/run.json'), 'utf8'))
  if (trace.network !== 'regtest' || trace.frames.length !== 5)
    throw new Error('Expected a complete regtest trace')
  const template = readFileSync(join(root, 'web/replay.html'), 'utf8')
  const data = JSON.stringify(trace).replaceAll('<', '\\u003c')
  writeFileSync(
    join(root, 'The-Last-Slot.html'),
    template.replace('INJECT_RECORDED_TRACE', () => data),
  )
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) render()
