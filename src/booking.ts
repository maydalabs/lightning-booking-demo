import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'

export const PRICE = 100
export const SLOT = 'studio-1/14:00'
export type InvoiceView = {
  hash: string
  state: string
  valueMsat: number
  paidMsat: number
  settleIndex: string
  settledAt: number
}
type Booking = {
  id: string
  slot: string
  request: string
  status: 'HELD' | 'OPEN' | 'CONFIRMED' | 'CANCELED'
  invoice: string | null
  sats: number
}
class NeedsReview extends Error {}

export class Bookings {
  db: DatabaseSync
  constructor(file: string) {
    this.db = new DatabaseSync(file)
    this.db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS bookings(
        id TEXT PRIMARY KEY, slot TEXT NOT NULL, request TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL CHECK(status IN ('HELD','OPEN','CONFIRMED','CANCELED')),
        invoice TEXT UNIQUE, sats INTEGER NOT NULL CHECK(sats > 0)
      ) STRICT;
      CREATE UNIQUE INDEX IF NOT EXISTS one_owner ON bookings(slot) WHERE status <> 'CANCELED';
      CREATE TABLE IF NOT EXISTS receipts(
        booking TEXT PRIMARY KEY REFERENCES bookings(id), invoice TEXT NOT NULL UNIQUE,
        paid_msat INTEGER NOT NULL, settled_at INTEGER NOT NULL, settle_index TEXT NOT NULL
      ) STRICT;
    `)
  }
  close() {
    this.db.close()
  }
  #write<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const out = fn()
      this.db.exec('COMMIT')
      return out
    } catch (err) {
      this.db.exec('ROLLBACK')
      throw err
    }
  }
  get(id: string): Booking {
    const row = this.db.prepare('SELECT * FROM bookings WHERE id=?').get(id)
    if (!row) throw new Error('Unknown booking')
    return row as Booking
  }
  reserve(slot: string, request: string) {
    if (!slot || !request) throw new Error('Missing slot or request')
    return this.#write(() => {
      const old = this.db.prepare('SELECT * FROM bookings WHERE request=?').get(request) as
        | Booking
        | undefined
      if (old) {
        if (old.slot !== slot) throw new Error('Request key used for another slot')
        return { result: 'REPLAY', booking: old } as const
      }
      const id = randomUUID()
      const inserted = this.db
        .prepare(
          `
        INSERT INTO bookings(id,slot,request,status,sats) VALUES(?,?,?,'HELD',?)
        ON CONFLICT(slot) WHERE status <> 'CANCELED' DO NOTHING
      `,
        )
        .run(id, slot, request, PRICE)
      if (!inserted.changes) return { result: 'TAKEN', booking: null } as const
      return { result: 'CREATED', booking: this.get(id) } as const
    })
  }
  attachInvoice(id: string, hash: string) {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('Invalid invoice hash')
    const row = this.db
      .prepare("UPDATE bookings SET status='OPEN',invoice=? WHERE id=? AND status='HELD'")
      .run(hash, id)
    if (row.changes !== 1) throw new Error('Booking is not awaiting an invoice')
  }
  // Read the queue once. Do not hold a SQLite write lock across an LND lookup.
  // The transaction in reconcile rechecks ownership and status for each result.
  scanOutstanding(lookup: (hash: string) => InvoiceView) {
    const rows = this.db
      .prepare("SELECT id, invoice FROM bookings WHERE status='OPEN' ORDER BY rowid")
      .all() as { id: string; invoice: string }[]
    return rows.map(({ id, invoice }) => {
      let view: InvoiceView
      try {
        view = lookup(invoice)
      } catch {
        // An unreachable issuer is never proof that a guest failed to pay.
        return { id, action: 'UNAVAILABLE' } as const
      }
      try {
        return { id, action: this.reconcile(id, view) }
      } catch (error) {
        if (error instanceof NeedsReview) return { id, action: 'REVIEW' } as const
        throw error
      }
    })
  }
  // Caller supplies only a lookup from the merchant node. Never accept a guest's claim of payment.
  reconcile(id: string, view: InvoiceView) {
    return this.#write(() => {
      const b = this.get(id)
      if (!b.invoice || b.invoice !== view.hash || view.valueMsat !== b.sats * 1000)
        throw new NeedsReview('Invoice mismatch')
      if (b.status === 'CONFIRMED') return 'ALREADY_CONFIRMED'
      if (b.status === 'CANCELED') {
        if (view.state === 'SETTLED') throw new NeedsReview('Unexpected late payment needs review')
        return 'CANCELED'
      }
      // Never release a slot on a client clock timeout. Confirm cancellation at the issuer.
      if (view.state === 'CANCELED') {
        this.db.prepare("UPDATE bookings SET status='CANCELED' WHERE id=?").run(id)
        return 'CANCELED'
      }
      if (view.state === 'OPEN' || view.state === 'ACCEPTED') return 'PENDING'
      if (
        view.state !== 'SETTLED' ||
        view.paidMsat !== b.sats * 1000 ||
        !Number.isSafeInteger(view.settledAt) ||
        view.settledAt <= 0 ||
        !/^[1-9][0-9]*$/.test(view.settleIndex)
      )
        throw new NeedsReview('Settlement needs review')
      this.db
        .prepare('INSERT INTO receipts VALUES(?,?,?,?,?)')
        .run(id, view.hash, view.paidMsat, view.settledAt, view.settleIndex)
      this.db.prepare("UPDATE bookings SET status='CONFIRMED' WHERE id=?").run(id)
      return 'CONFIRMED'
    })
  }
  counts() {
    const n = (sql: string) => Number(this.db.prepare(sql).get()!.n)
    return {
      invoices: n('SELECT count(invoice) AS n FROM bookings'),
      confirmed: n("SELECT count(*) AS n FROM bookings WHERE status='CONFIRMED'"),
      receipts: n('SELECT count(*) AS n FROM receipts'),
    }
  }
}
