import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Bookings, SLOT } from '../src/booking.ts'
const paid = {
  hash: 'ab'.repeat(32),
  valueMsat: 100000,
  paidMsat: 100000,
  state: 'SETTLED',
  settledAt: 1720000000,
  settleIndex: '1',
}

function start(file = ':memory:') {
  const db = new Bookings(file)
  const { booking } = db.reserve(SLOT, 'A')
  const id = booking!.id
  db.attachInvoice(id, paid.hash)
  return { db, id }
}
test('reservation is durable across independent connections and a restart', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'last-slot-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'app.sqlite')
  const { db, id } = start(path)
  const two = new Bookings(path)
  assert.equal(two.reserve(SLOT, 'B').result, 'TAKEN')
  assert.equal(two.reserve(SLOT, 'A').booking?.id, id)
  assert.equal(two.reconcile(id, paid), 'CONFIRMED')
  assert.equal(db.reconcile(id, paid), 'ALREADY_CONFIRMED')
  db.close()
  two.close()
  const third = new Bookings(path)
  assert.equal(third.reserve(SLOT, 'A').booking?.id, id)
  assert.equal(third.reserve(SLOT, 'B').result, 'TAKEN')
  assert.deepEqual(third.counts(), { invoices: 1, confirmed: 1, receipts: 1 })
  third.close()
})
test('reserving twice cannot create a second invoice or change slots', () => {
  const { db, id } = start()
  assert.equal(db.reserve(SLOT, 'A').result, 'REPLAY')
  assert.throws(() => db.attachInvoice(id, 'ff'.repeat(32)), /awaiting/)
  assert.throws(() => db.reserve('studio-1/15:00', 'A'), /another slot/)
  assert.equal(db.reserve('studio-1/15:00', 'B').result, 'CREATED')
  db.close()
})
test('an open or in-flight invoice keeps the slot on hold', () => {
  const { db, id } = start()
  for (const state of ['OPEN', 'ACCEPTED']) {
    assert.equal(db.reconcile(id, { ...paid, state, paidMsat: 0 }), 'PENDING')
    assert.equal(db.reserve(SLOT, 'B').result, 'TAKEN')
  }
  assert.equal(db.counts().receipts, 0)
  db.close()
})
test('issuer cancellation frees the slot, a late settlement cannot take it back', () => {
  const { db, id } = start()
  assert.equal(db.reconcile(id, { ...paid, state: 'CANCELED', paidMsat: 0 }), 'CANCELED')
  assert.equal(db.reserve(SLOT, 'B').result, 'CREATED')
  assert.throws(() => db.reconcile(id, paid), /late payment/)
  assert.equal(db.counts().confirmed, 0)
  db.close()
})
test('duplicate and out-of-order updates preserve the one receipt', () => {
  const { db, id } = start()
  assert.equal(db.reconcile(id, paid), 'CONFIRMED')
  for (const state of ['OPEN', 'ACCEPTED', 'CANCELED', 'SETTLED'])
    assert.equal(db.reconcile(id, { ...paid, state }), 'ALREADY_CONFIRMED')
  assert.deepEqual(db.counts(), { invoices: 1, confirmed: 1, receipts: 1 })
  db.close()
})
test('wrong identity, wrong amounts and incomplete receipts never confirm', () => {
  const { db, id } = start()
  for (const fields of [
    { hash: 'f'.repeat(64) },
    { valueMsat: 200000 },
    { paidMsat: 99999 },
    { paidMsat: 100001 },
    { settledAt: 0 },
    { settleIndex: '0' },
    { state: 'UNKNOWN' },
  ]) {
    assert.throws(() => db.reconcile(id, { ...paid, ...fields }))
    assert.equal(db.get(id).status, 'OPEN')
    assert.equal(db.counts().receipts, 0)
  }
  db.close()
})
test('a failure during confirmation rolls the receipt back too', () => {
  const { db, id } = start()
  db.db.exec(
    "CREATE TRIGGER fail BEFORE UPDATE ON bookings BEGIN SELECT RAISE(ABORT, 'interrupted'); END;",
  )
  assert.throws(() => db.reconcile(id, paid), /interrupted/)
  assert.equal(db.counts().receipts, 0)
  assert.equal(db.get(id).status, 'OPEN')
  db.db.exec('DROP TRIGGER fail')
  assert.equal(db.reconcile(id, paid), 'CONFIRMED')
  db.close()
})

test(
  'two workers compete for the same slot and exactly one wins',
  { timeout: 10000 },
  async (t) => {
    const { Worker } = await import('node:worker_threads')
    const dir = mkdtempSync(join(tmpdir(), 'last-slot-race-'))
    const file = join(dir, 'race.sqlite')
    new Bookings(file).close()
    const start = new SharedArrayBuffer(4)
    const gate = new Int32Array(start)
    const workers = ['A', 'B'].map(
      (key) =>
        new Worker(new URL('./racer.ts', import.meta.url), { workerData: { file, key, start } }),
    )
    t.after(async () => {
      await Promise.all(workers.map((w) => w.terminate()))
      rmSync(dir, { recursive: true, force: true })
    })
    let waiting = 0
    const results = await Promise.all(
      workers.map(
        (w) =>
          new Promise<string>((resolve, reject) => {
            w.once('error', reject)
            w.on('message', (msg) => {
              if (msg !== 'ready') return resolve(msg)
              if (++waiting === 2) {
                Atomics.store(gate, 0, 1)
                Atomics.notify(gate, 0)
              }
            })
          }),
      ),
    )
    assert.deepEqual(results.sort(), ['CREATED', 'TAKEN'])
  },
)

test('a fresh startup scans the original invoice without a guest retry', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'last-slot-startup-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'app.sqlite')
  const { db, id } = start(path)
  db.close()
  const rival = new Bookings(path)
  assert.equal(rival.reserve(SLOT, 'B').result, 'TAKEN')
  assert.equal(rival.get(id).status, 'OPEN')
  rival.close()
  const startup = new Bookings(path)
  const hashes: string[] = []
  const result = startup.scanOutstanding((hash) => {
    hashes.push(hash)
    return paid
  })
  assert.deepEqual(hashes, [paid.hash])
  assert.deepEqual(result, [{ id, action: 'CONFIRMED' }])
  const receipt = startup.db.prepare('SELECT * FROM receipts').get()
  startup.close()
  const replay = new Bookings(path)
  assert.deepEqual(replay.scanOutstanding(() => paid), [])
  assert.equal(replay.reconcile(id, paid), 'ALREADY_CONFIRMED')
  assert.deepEqual(replay.db.prepare('SELECT * FROM receipts').get(), receipt)
  assert.deepEqual(replay.counts(), { invoices: 1, confirmed: 1, receipts: 1 })
  replay.close()
})

test('an unreachable issuer leaves the hold intact and the next scan can recover', () => {
  const { db, id } = start()
  const result = db.scanOutstanding(() => {
    throw new Error('Merchant unavailable')
  })
  assert.deepEqual(result, [{ id, action: 'UNAVAILABLE' }])
  assert.equal(db.reserve(SLOT, 'B').result, 'TAKEN')
  assert.equal(db.get(id).status, 'OPEN')
  assert.deepEqual(db.counts(), { invoices: 1, confirmed: 0, receipts: 0 })
  assert.deepEqual(db.scanOutstanding(() => paid), [{ id, action: 'CONFIRMED' }])
  db.close()
})

test('startup waits for issuer settlement or cancellation, even after repeated scans', () => {
  const { db, id } = start()
  for (const state of ['OPEN', 'ACCEPTED']) {
    const result = db.scanOutstanding(() => ({ ...paid, state, paidMsat: 0 }))
    assert.deepEqual(result, [{ id, action: 'PENDING' }])
    assert.equal(db.reserve(SLOT, 'B').result, 'TAKEN')
    assert.equal(db.counts().receipts, 0)
  }
  db.scanOutstanding(() => ({ ...paid, state: 'CANCELED', paidMsat: 0 }))
  assert.equal(db.reserve(SLOT, 'B').result, 'CREATED')
  // Canceled invoices and holds without an invoice are outside the scan.
  assert.deepEqual(db.scanOutstanding(() => paid), [])
  db.close()
})

test('a bad invoice is isolated and cannot block or confirm a different reservation', () => {
  const { db, id } = start()
  const other = db.reserve('studio-2/14:00', 'B').booking!.id
  const otherHash = 'cd'.repeat(32)
  db.attachInvoice(other, otherHash)
  const result = db.scanOutstanding(() => ({ ...paid, hash: otherHash }))
  assert.deepEqual(result, [
    { id, action: 'REVIEW' },
    { id: other, action: 'CONFIRMED' },
  ])
  for (const fields of [{ valueMsat: 1 }, { paidMsat: 1 }, { settledAt: 0 }, { settleIndex: '0' }]) {
    const again = db.scanOutstanding(() => ({ ...paid, ...fields }))
    assert.deepEqual(again, [{ id, action: 'REVIEW' }])
  }
  assert.equal(db.get(id).status, 'OPEN')
  assert.deepEqual(db.counts(), { invoices: 2, confirmed: 1, receipts: 1 })
  db.close()
})

test('startup rechecks persisted state when another worker confirms during lookup', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'last-slot-lookup-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'app.sqlite')
  const { db, id } = start(path)
  const other = new Bookings(path)
  const result = db.scanOutstanding(() => {
    assert.equal(other.reconcile(id, paid), 'CONFIRMED')
    return paid
  })
  assert.deepEqual(result, [{ id, action: 'ALREADY_CONFIRMED' }])
  assert.deepEqual(db.counts(), { invoices: 1, confirmed: 1, receipts: 1 })
  other.close()
  db.close()
})
