import { strict as check } from 'node:assert'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { readRun } from '../src/render.ts'

const read = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8')

test('the offline replay embeds both checked recordings and the trace files contain only public fields', () => {
  const restart = readRun('restart')
  const retry = readRun('retry')
  check.notEqual(restart.invoiceHash, retry.invoiceHash)
  check.notEqual(restart.bookingId, retry.bookingId)
  check.notEqual(restart.settleIndex, retry.settleIndex)
  check.deepEqual(JSON.parse(read('examples/restart.json')), restart)
  check.deepEqual(JSON.parse(read('examples/run.json')), retry)
  const expected = read('web/replay.html')
    .replace('INJECT_MIT_NOTICE', () => read('LICENSE').trim())
    .replace('INJECT_RECORDED_TRACE', () => JSON.stringify({ restart, retry }))
  check.equal(read('The-Last-Slot.html'), expected, 'Rebuild the replay with npm run render')
})

test('Pages and offline HTML share the same release, license and source', () => {
  const html = read('docs/index.html')
  check.equal(html, read('The-Last-Slot.html'))
  check.ok(html.includes(read('LICENSE').trim()))
  check.ok(html.includes('href="https://github.com/maydalabs/lightning-booking-demo"'))
  check.ok(html.includes("connect-src 'none'"))
  check.doesNotMatch(html, /INJECT_|<script[^>]*src=|<iframe|<form\b|<img\b/i)
  check.ok(read('README.md').includes('https://maydalabs.github.io/lightning-booking-demo/'))
})
