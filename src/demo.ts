import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { strict as check } from 'node:assert'
import { PRICE, SLOT } from './booking.ts'
import { info, invoiceView, observeLedgers, pay } from './lnd.ts'
import { render } from './render.ts'

process.chdir(join(import.meta.dirname, '..'))
process.umask(0o077)
const merchant = info('merchant')
check.notEqual(merchant.key, info('guest').key)
mkdirSync('.tmp', { recursive: true })

// The harness is an observer and wallet driver. Only booking-process.ts may write
// reservations. A read-only snapshot cannot trigger the recovery being measured.
function snapshot(file: string) {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    const bookings = db.prepare('SELECT * FROM bookings').all()
    check.equal(bookings.length, 1)
    const receipts = db.prepare('SELECT * FROM receipts').all()
    return { booking: bookings[0], receipts }
  } finally {
    db.close()
  }
}

type Scenario = 'retry' | 'restart'
type Command = 'issue' | 'compete' | 'retry' | 'replay'
function run(scenario: Scenario) {
  const dir = mkdtempSync('.tmp/run-')
  const file = join(dir, 'booking.sqlite')
  const ledger = observeLedgers()
  const processes = new Set<number>()
  let guestRetries = 0

  function app(command?: Command) {
    const args = ['--experimental-strip-types', 'src/booking-process.ts', file]
    if (command) args.push(command)
    const child = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 90000 })
    if (child.error) throw child.error
    check.equal(child.status, 0, 'Booking process failed: ' + child.stderr)
    check.ok(child.pid > 0 && !processes.has(child.pid))
    processes.add(child.pid)
    if (command === 'retry') guestRetries++
    // spawnSync has waited for the process to exit. Only the harness and LND
    // remain between calls. Child output stays private, especially the invoice.
    return JSON.parse(child.stdout)
  }

  try {
    const { id, hash, request, action } = app('issue')
    const issuerExitedBeforePayment = processes.size === 1
    check.equal(action, 'CREATED')
    const frames: object[] = []
    function record(step: string, action: string, paid: boolean, confirmed: boolean) {
      const invoice = invoiceView(hash)
      check.equal(invoice.hash, hash)
      check.equal(invoice.valueMsat, PRICE * 1000)
      check.equal(invoice.state, paid ? 'SETTLED' : 'OPEN')
      check.equal(invoice.paidMsat, paid ? PRICE * 1000 : 0)
      const { invoices, payments } = ledger(hash, paid ? 1 : 0)
      const { booking, receipts } = snapshot(file)
      check.equal(booking.id, id)
      check.equal(booking.invoice, hash)
      check.equal(booking.slot, SLOT)
      check.equal(booking.status, confirmed ? 'CONFIRMED' : 'OPEN')
      check.equal(receipts.length, Number(confirmed))
      if (confirmed) {
        check.equal(receipts[0].booking, booking.id)
        check.equal(receipts[0].invoice, hash)
        check.equal(receipts[0].paid_msat, invoice.paidMsat)
        check.equal(receipts[0].settle_index, invoice.settleIndex)
        check.equal(receipts[0].settled_at, invoice.settledAt)
      }
      frames.push({
        step,
        action,
        invoice: invoice.state,
        paidMsat: invoice.paidMsat,
        booking: booking.status,
        payments,
        invoices,
        confirmed: Number(booking.status === 'CONFIRMED'),
        receipts: receipts.length,
      })
      console.log(scenario, step, invoice.state, booking.status, action)
      return invoice
    }
    record('reserve', action, false, false)
    pay(request, hash, merchant.key, PRICE)
    const paid = record('disconnect', 'UPDATE_MISSED', true, false)

    const rival = app('compete')
    check.equal(rival.action, 'TAKEN')
    record('compete', rival.action, true, false)

    // With a closed tab, the only application input is the persisted file path.
    const recovery = scenario === 'restart' ? app() : app('retry')
    const startupScanned = recovery.scan?.length ?? 0
    check.equal(startupScanned, scenario === 'restart' ? 1 : 0)
    check.equal(guestRetries, scenario === 'restart' ? 0 : 1)
    const result = recovery.scan?.[0] ?? recovery
    check.equal(result.id, id)
    check.equal(result.action, 'CONFIRMED')
    check.deepEqual(record('recover', result.action, true, true), paid)
    const before = snapshot(file)

    const replay = app('replay')
    check.equal(replay.id, id)
    check.equal(replay.action, 'ALREADY_CONFIRMED')
    check.deepEqual(record('replay', replay.action, true, true), paid)
    check.deepEqual(snapshot(file), before)
    check.equal(processes.size, 4)
    return {
      scenario,
      recoveryTrigger: startupScanned ? 'startup_scan' : 'guest_retry',
      guestRetries,
      startupScanned,
      processEvidence: {
        distinctProcesses: processes.size,
        issuerExitedBeforePayment,
        replayInFreshProcess: processes.size === 4,
      },
      network: 'regtest',
      lnd: merchant.version,
      bookingId: id,
      invoiceHash: hash,
      price: PRICE,
      slot: SLOT,
      settleIndex: paid.settleIndex,
      settledAt: paid.settledAt,
      frames,
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const retry = run('retry')
const restart = run('restart')
check.notEqual(retry.bookingId, restart.bookingId)
check.notEqual(retry.invoiceHash, restart.invoiceHash)
check.notEqual(retry.settleIndex, restart.settleIndex)
writeFileSync('examples/run.json', JSON.stringify(retry, null, 2) + '\n')
writeFileSync('examples/restart.json', JSON.stringify(restart, null, 2) + '\n')
render()
