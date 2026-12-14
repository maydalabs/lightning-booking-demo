# The last slot

A guest pays for the last studio slot over Lightning. Their page times out. Someone else tries to book it. Who gets the slot?

**The first guest keeps it.** The booking service holds the slot before issuing an invoice. When the guest retries, it asks the merchant’s LND node about that exact invoice. It can recover the booking without asking the guest to pay again.

### Try the replay

[Download the demo ZIP](https://github.com/maydalabs/lightning-booking-demo/archive/refs/heads/main.zip), unzip it and open **The-Last-Slot.html**. Click through five steps to compare the merchant’s invoice with the booking database. The replay runs offline and uses a [recorded regtest run](examples/run.json). Clicking the buttons never initiates payments.

| Action | Merchant LND | Booking database | Successful payments | Receipts |
| --- | --- | --- | ---: | ---: |
| Hold the slot and issue an invoice | OPEN | OPEN | 0 | 0 |
| Pay 100 test sats while the app is disconnected | SETTLED | OPEN | 1 | 0 |
| A second guest tries to reserve the slot | SETTLED | OPEN | 1 | 0 |
| The original guest retries | SETTLED | CONFIRMED | 1 | 1 |
| Reopen the database and process the same settlement again | SETTLED | CONFIRMED | 1 | 1 |

The second row is the interesting one. Both systems are telling the truth. The invoice is paid, and the app hasn't recorded that fact yet. Releasing the slot on a browser timeout could give a paid reservation to somebody else.

### Run the experiment

Use Node.js 22.18+ with built-in TypeScript and SQLite support. No npm install step is needed. The unit tests run locally without a node or network connection.

```sh
npm test
npm run render
```

For a new payment, use macOS or Linux with Bash, Python 3, jq, curl and tar. [Setup details and checksums](docs/regtest.md). The first start downloads pinned Bitcoin Core and LND binaries, mines local test funds and opens a private channel. The scripts use dedicated directories, loopback listeners and regtest only.

```sh
scripts/regtest.sh start
npm run demo
scripts/regtest.sh stop
```

Each run generates a new SQLite database, verifies the guest payment against LND and overwrites the example trace and HTML after the checks pass. Stop the nodes even if a check fails. Keep the ignored .regtest directory private.

### Follow the code

- [LND integration](src/demo.ts) creates an invoice, checks its destination and price on the guest node, pays it and looks up settlement by payment hash on the merchant node. The guest node independently counts successful payments for that hash.
- [Reservation logic](src/booking.ts) enforces one active owner per slot with a partial unique index. Reusing a request key returns the original booking. A single transaction writes the receipt and changes the booking status. A duplicate settlement leaves both alone.
- [Tests](test/booking.test.ts) cover two workers racing for a slot, cancellation, mismatched amounts, stale updates, duplicate delivery and a forced failure halfway through confirmation.

### What this establishes

Two real LND nodes exchange regtest sats. The outage is simulated by closing the booking database connection during payment and intentionally skipping reconciliation until retry. The second guest is a second reservation request. Only the first guest needs a wallet.

This is a focused failure-recovery example. It relies on a retry to reconcile and assumes trusted request keys. A production service would need authenticated guests, a durable invoice-creation workflow for crashes before the hash is stored, background reconciliation, and a cancellation policy for abandoned holds. Only an issuer-confirmed cancellation releases a slot in this example. Unexpected amounts require review.
