import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'

const root = join(import.meta.dirname, '..')
const steps = ['reserve', 'disconnect', 'compete', 'recover', 'replay']

// Only whitelisted fields from checked traces can enter the standalone HTML.
export function readRun(scenario: 'retry' | 'restart') {
  const file = scenario === 'retry' ? 'run.json' : 'restart.json'
  const r = JSON.parse(readFileSync(join(root, 'examples', file), 'utf8'))
  const auto = scenario === 'restart'
  assert.equal(r.network, 'regtest')
  assert.equal(r.scenario, scenario)
  assert.equal(r.guestRetries, auto ? 0 : 1)
  assert.equal(r.startupScanned, auto ? 1 : 0)
  assert.equal(r.recoveryTrigger, auto ? 'startup_scan' : 'guest_retry')
  assert.match(r.lnd, /^[a-zA-Z0-9.+-]{1,40}$/)
  assert.match(r.invoiceHash, /^[a-f0-9]{64}$/)
  assert.match(r.bookingId, /^[a-f0-9-]{36}$/)
  assert.equal(r.price, 100)
  assert.equal(r.slot, 'studio-1/14:00')
  assert.match(r.settleIndex, /^[1-9][0-9]*$/)
  assert.ok(Number.isSafeInteger(r.settledAt) && r.settledAt > 0)
  assert.equal(r.processEvidence.issuerExitedBeforePayment, true)
  assert.equal(r.processEvidence.replayInFreshProcess, true)
  assert.ok(
    Number.isInteger(r.processEvidence.distinctProcesses) &&
      r.processEvidence.distinctProcesses >= 4,
  )
  assert.equal(r.frames.length, steps.length)
  const frames = steps.map((step, i) => {
    const f = r.frames[i]
    assert.equal(f.step, step)
    assert.equal(f.action, ['CREATED', 'UPDATE_MISSED', 'TAKEN', 'CONFIRMED', 'ALREADY_CONFIRMED'][i])
    assert.equal(f.invoice, i ? 'SETTLED' : 'OPEN')
    assert.equal(f.booking, i < 3 ? 'OPEN' : 'CONFIRMED')
    assert.equal(f.paidMsat, i ? 100000 : 0)
    assert.equal(f.invoices, 1)
    assert.equal(f.payments, i ? 1 : 0)
    assert.equal(f.confirmed, i < 3 ? 0 : 1)
    assert.equal(f.receipts, f.confirmed)
    const { action, invoice, booking, paidMsat, invoices, payments, confirmed, receipts } = f
    return { step, action, invoice, booking, paidMsat, invoices, payments, confirmed, receipts }
  })
  const {
    network,
    lnd,
    bookingId,
    invoiceHash,
    price,
    slot,
    settleIndex,
    settledAt,
    recoveryTrigger,
    guestRetries,
    startupScanned,
  } = r
  const { issuerExitedBeforePayment, replayInFreshProcess, distinctProcesses } = r.processEvidence
  return {
    scenario,
    network,
    lnd,
    bookingId,
    invoiceHash,
    price,
    slot,
    settleIndex,
    settledAt,
    recoveryTrigger,
    guestRetries,
    startupScanned,
    frames,
    processEvidence: { issuerExitedBeforePayment, replayInFreshProcess, distinctProcesses },
  }
}

export function render() {
  const restart = readRun('restart')
  const retry = readRun('retry')
  assert.notEqual(restart.invoiceHash, retry.invoiceHash)
  assert.notEqual(restart.bookingId, retry.bookingId)
  assert.notEqual(restart.settleIndex, retry.settleIndex)
  const template = readFileSync(join(root, 'web/replay.html'), 'utf8')
  assert.equal(template.split('INJECT_RECORDED_TRACE').length, 2)
  const data = JSON.stringify({ restart, retry }).replaceAll('<', '\\u003c')
  const license = readFileSync(join(root, 'LICENSE'), 'utf8').trim()
  assert.ok(license.startsWith('MIT License') && !license.includes('-->'))
  assert.equal(template.split('INJECT_MIT_NOTICE').length, 2)
  const html = template
    .replace('INJECT_MIT_NOTICE', () => license)
    .replace('INJECT_RECORDED_TRACE', () => data)
  for (const dest of ['The-Last-Slot.html', 'docs/index.html']) {
    writeFileSync(join(root, dest), html)
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) render()
