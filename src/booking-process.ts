import { strict as check } from 'node:assert'
import { Bookings, SLOT } from './booking.ts'
import { invoiceView, issue } from './lnd.ts'

// The standalone startup entry point takes only a database path. The other
// commands model individual request handlers and one duplicate event delivery.
const [file, command] = process.argv.slice(2)
const store = new Bookings(file)
function handle() {
  switch (command) {
    case undefined:
      return { scan: store.scanOutstanding(invoiceView) }
    case 'issue': {
      const first = store.reserve(SLOT, 'guest-a')
      check.equal(first.result, 'CREATED')
      const { id, sats } = first.booking
      const { hash, request } = issue(id, sats)
      store.attachInvoice(id, hash)
      check.equal(store.reconcile(id, invoiceView(hash)), 'PENDING')
      // Pass the BOLT11 request privately to the harness playing the wallet.
      return { id, hash, request, action: first.result }
    }
    case 'compete':
      // This handler never looks up an invoice or starts reconciliation.
      return { action: store.reserve(SLOT, 'guest-b').result }
    case 'retry': {
      const retry = store.reserve(SLOT, 'guest-a')
      check.equal(retry.result, 'REPLAY')
      const { id, invoice } = retry.booking
      check.ok(invoice)
      return { id, action: store.reconcile(id, invoiceView(invoice)) }
    }
    case 'replay': {
      // Re-read the same issuer settlement without a second guest request.
      const rows = store.db.prepare('SELECT booking, invoice FROM receipts').all()
      check.equal(rows.length, 1)
      const id = String(rows[0].booking)
      return { id, action: store.reconcile(id, invoiceView(String(rows[0].invoice))) }
    }
    default:
      throw new Error('Unknown booking command')
  }
}

try {
  process.stdout.write(JSON.stringify(handle()))
} finally {
  store.close()
}
