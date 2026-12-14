import { execFileSync } from 'node:child_process'
import { strict as check } from 'node:assert'
import { join } from 'node:path'
import type { InvoiceView } from './booking.ts'

type Side = 'merchant' | 'guest'

// Only the pair provisioned by this repo. Never surface raw CLI responses on errors.
function rpc(side: Side, ...args: string[]) {
  try {
    return JSON.parse(
      execFileSync(join(import.meta.dirname, '../scripts/regtest.sh'), [side, ...args], {
        timeout: 30000,
        encoding: 'utf8',
        maxBuffer: 4 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
      }),
    )
  } catch {
    throw new Error(side + ' ' + args[0] + ' failed. Check scripts/regtest.sh status.')
  }
}

export function info(side: Side) {
  const node = rpc(side, 'getinfo')
  check.equal(node.chains.length, 1)
  check.equal(node.chains[0].chain, 'bitcoin')
  check.equal(node.chains[0].network, 'regtest', 'Only regtest nodes are allowed')
  check.equal(node.synced_to_chain, true)
  check.ok(Number(node.num_active_channels) >= 1, 'No active regtest channel')
  return { version: String(node.version).split(' ')[0], key: String(node.identity_pubkey) }
}

export function issue(id: string, sats: number) {
  const invoice = rpc('merchant', 'addinvoice', '--amt=' + sats, '--memo=Studio booking ' + id, '--expiry=600')
  check.match(invoice.r_hash, /^[0-9a-f]{64}$/)
  check.ok(/^lnbcrt[0-9]/.test(invoice.payment_request), 'Expected a regtest invoice')
  return { hash: String(invoice.r_hash), request: String(invoice.payment_request) }
}

export function pay(request: string, hash: string, merchant: string, sats: number) {
  check.ok(/^lnbcrt[0-9]/.test(request), 'Expected a regtest invoice')
  const decoded = rpc('guest', 'decodepayreq', request)
  check.equal(decoded.payment_hash, hash)
  check.equal(decoded.destination, merchant)
  check.equal(Number(decoded.num_msat), sats * 1000)
  const payment = rpc('guest', 'payinvoice', '-f', '--json', '--timeout=10s', request)
  check.equal(payment.status, 'SUCCEEDED')
  check.equal(payment.payment_hash, hash)
  check.equal(Number(payment.value_sat), sats)
}

export function invoiceView(hash: string): InvoiceView {
  check.match(hash, /^[0-9a-f]{64}$/)
  const invoice = rpc('merchant', 'lookupinvoice', hash)
  return {
    hash: invoice.r_hash,
    state: invoice.state,
    valueMsat: Number(invoice.value_msat),
    paidMsat: Number(invoice.amt_paid_msat ?? 0),
    settleIndex: String(invoice.settle_index ?? 0),
    settledAt: Number(invoice.settle_date ?? 0),
  }
}

// Save both ledger positions before each run. Fetch at most two new entries
// on each side so an unexpected second invoice or payment fails the demo.
export function observeLedgers() {
  const merchant = rpc('merchant', 'listinvoices', '--max_invoices=1').last_index_offset
  const guest = rpc('guest', 'listpayments', '--include_incomplete', '--max_payments=1').last_index_offset
  return (hash: string, expectedPayments: 0 | 1) => {
    const { invoices } = rpc(
      'merchant', 'listinvoices', '--paginate-forwards', '--index_offset=' + merchant, '--max_invoices=2',
    )
    const { payments } = rpc(
      'guest', 'listpayments', '--paginate_forwards', '--index_offset=' + guest,
      '--include_incomplete', '--max_payments=2',
    )
    check.equal(invoices.length, 1)
    check.equal(invoices[0].r_hash, hash)
    check.equal(payments.length, expectedPayments)
    for (const payment of payments) {
      check.equal(payment.payment_hash, hash)
      check.equal(payment.status, 'SUCCEEDED')
    }
    return { invoices: Number(invoices.length), payments: Number(payments.length) }
  }
}
