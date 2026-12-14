import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { strict as check } from 'node:assert'
import { Bookings, PRICE, SLOT, type InvoiceView } from './booking.ts'
import { render } from './render.ts'

process.chdir(join(import.meta.dirname, '..'))
process.umask(0o077)
type Side = 'merchant' | 'guest'
function cli(side: Side, ...args: string[]) {
  // Restrict the subprocess to the isolated nodes provisioned by this repo.
  try {
    return execFileSync('./scripts/regtest.sh', [side, ...args], {
      timeout: 30000,
      encoding: 'utf8',
      maxBuffer: 4 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch {
    throw new Error(side + ' ' + args[0] + ' failed. Check scripts/regtest.sh status.')
  }
}
const info = (side: Side) => {
  const node = JSON.parse(cli(side, 'getinfo'))
  check.equal(node.chains.length, 1)
  check.equal(node.chains[0].chain, 'bitcoin')
  check.equal(node.chains[0].network, 'regtest', 'Only regtest nodes are allowed')
  check.equal(node.synced_to_chain, true)
  check.ok(Number(node.num_active_channels) >= 1, 'No active regtest channel')
  return { version: String(node.version).split(' ')[0], key: node.identity_pubkey }
}
function invoiceView(hash: string): InvoiceView {
  const invoice = JSON.parse(cli('merchant', 'lookupinvoice', hash))
  check.equal(invoice.r_hash, hash)
  return {
    hash,
    state: invoice.state,
    valueMsat: Number(invoice.value_msat),
    paidMsat: Number(invoice.amt_paid_msat ?? 0),
    settleIndex: String(invoice.settle_index ?? 0),
    settledAt: Number(invoice.settle_date ?? 0),
  }
}
function countPayments(hash: string) {
  const rows = JSON.parse(cli('guest', 'listpayments')).payments
  return rows.filter(
    (p: { payment_hash: string; status: string }) =>
      p.payment_hash === hash && p.status === 'SUCCEEDED',
  ).length
}
const merchant = info('merchant'),
  guest = info('guest')
check.notEqual(merchant.key, guest.key)
mkdirSync('.tmp', { recursive: true })
const run = mkdtempSync('.tmp/run-')
const path = join(run, 'booking.sqlite')
let store = new Bookings(path)
try {
  const start = store.reserve(SLOT, 'guest-a')
  check.equal(start.result, 'CREATED')
  const id = start.booking!.id
  const invoice = JSON.parse(
    cli('merchant', 'addinvoice', '--amt=' + PRICE, '--memo=Studio booking ' + id, '--expiry=600'),
  )
  const hash = invoice.r_hash
  check.match(hash, /^[0-9a-f]{64}$/)
  check.match(invoice.payment_request, /^lnbcrt[0-9]/)
  const decoded = JSON.parse(cli('guest', 'decodepayreq', invoice.payment_request))
  check.equal(decoded.payment_hash, hash)
  check.equal(decoded.destination, merchant.key)
  check.equal(Number(decoded.num_msat), PRICE * 1000)
  store.attachInvoice(id, hash)
  const open = invoiceView(hash)
  check.equal(open.state, 'OPEN')
  check.equal(store.reconcile(id, open), 'PENDING')
  const frames: object[] = []
  function record(step: string, view: InvoiceView, action: string, expectedPayments: number) {
    const payments = countPayments(hash)
    check.equal(payments, expectedPayments)
    frames.push({
      step,
      action,
      invoice: view.state,
      paidMsat: view.paidMsat,
      booking: store.get(id).status,
      payments,
      ...store.counts(),
    })
    console.log(step, view.state, store.get(id).status, action)
  }
  record('reserve', open, 'CREATED', 0)
  // Close the application database connection before the wallet pays.
  // This intentionally simulates missing the payment notification.
  store.close()
  cli('guest', 'payinvoice', '-f', '--json', '--timeout=10s', invoice.payment_request)
  const paid = invoiceView(hash)
  check.equal(paid.state, 'SETTLED')
  check.equal(paid.paidMsat, PRICE * 1000)
  store = new Bookings(path)
  check.equal(store.get(id).status, 'OPEN')
  record('disconnect', paid, 'UPDATE_MISSED', 1)
  const rival = store.reserve(SLOT, 'guest-b')
  check.equal(rival.result, 'TAKEN')
  record('compete', paid, rival.result, 1)
  const retry = store.reserve(SLOT, 'guest-a')
  check.equal(retry.result, 'REPLAY')
  check.equal(retry.booking?.id, id)
  const restored = invoiceView(retry.booking!.invoice!)
  const recovery = store.reconcile(id, restored)
  check.equal(recovery, 'CONFIRMED')
  record('recover', restored, recovery, 1)
  store.close()
  store = new Bookings(path)
  const replay = invoiceView(hash)
  const again = store.reconcile(id, replay)
  check.equal(again, 'ALREADY_CONFIRMED')
  check.equal(store.reserve(SLOT, 'guest-b').result, 'TAKEN')
  check.deepEqual(store.counts(), { invoices: 1, confirmed: 1, receipts: 1 })
  record('replay', replay, again, 1)
  const trace = {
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
  writeFileSync('examples/run.json', JSON.stringify(trace, null, 2) + '\n')
  render()
} finally {
  if (store.db.isOpen) store.close()
  rmSync(run, { recursive: true, force: true })
}
