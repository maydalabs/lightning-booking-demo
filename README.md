# The Last Slot

**The guest paid and closed the tab. Who confirms the booking if they never come back?**

**[Try the interactive replay →](https://maydalabs.github.io/lightning-booking-demo/)** · [View the startup trace](examples/restart.json) · [View the retry trace](examples/run.json)

A booking app loses track of a payment. You decide if the next guest gets the slot. Compare two recorded LND regtest payments, one recovered on startup and one on a guest retry. The outage is simulated. No login, wallet or real funds are needed.

For offline use, download [The-Last-Slot.html](The-Last-Slot.html) and open it in a browser. It includes the two recordings, illustrations and code in one file.

### Try it before reading on

Select **Guest never returns** and press **Watch the payment**. The guest’s wallet has paid 100 test sats. The merchant’s Lightning node (LND) says `SETTLED`. The booking still says `OPEN`.

A second guest asks for 2 pm. Would you let them book it? Pick an answer in the replay, then step through **Recover** and **Replay**. Switch to **Guest retries** at any step to compare two independent runs.

<details>
<summary>Reveal what happens to Guest B</summary>

`OPEN` describes the first guest’s reservation. It means “waiting for evidence of payment.” The slot already has an owner. A unique SQLite index allows only one active reservation per slot, so the competing request returns `TAKEN` before anyone looks up the payment for recovery.

</details>

### Follow the invoice

1. **Reserve first.** Save the slot, request key and price in SQLite. Issue one invoice and persist its payment hash. The issuing process exits before the guest pays.
2. **Ask the merchant.** Start a fresh process. Find the booking using one of the two triggers below. Use its stored hash to query the merchant’s LND node. Compare the hash and invoice value, then require `SETTLED`, exactly 100,000 millisatoshis paid and valid settlement metadata.
3. **Commit once.** Recheck the booking in a write transaction. Insert a receipt and confirm the booking together. Start another process and feed the same settlement back in. It returns `ALREADY_CONFIRMED` and leaves both rows unchanged.

| Recovery path | How the process finds the booking | Original guest retries | Final payments / confirmed bookings / receipts |
| --- | --- | ---: | --- |
| [Guest never returns](examples/restart.json) | Startup gets only the SQLite file path, scans open rows and finds one | 0 | 1 / 1 / 1 |
| [Guest retries](examples/run.json) | A repeated request carries the original request key | 1 | 1 / 1 / 1 |

**Try breaking it.** What if the merchant node is unavailable? The scan leaves the booking open and the slot held. An invoice that is still `OPEN` or `ACCEPTED` also stays pending. Only a matching issuer cancellation frees the slot. [The tests](test/booking.test.ts) exercise those cases with controlled lookup results, plus a race for the slot and a failed receipt transaction.

### Reproduce the runs

Node.js 22.18+ includes the TypeScript and SQLite support used here. No npm install is needed.

```sh
npm test
npm run render
```

The first command runs local tests. The second validates the saved traces and rebuilds both the offline file and the identical GitHub Pages entry point in `docs/index.html` without paying anything.

For fresh settlements, follow the [regtest setup](docs/regtest.md) on macOS or Linux. The first start downloads pinned Bitcoin Core and LND binaries and creates an isolated test channel.

```sh
(
  set -e
  trap 'scripts/regtest.sh stop' EXIT
  scripts/regtest.sh start
  npm run demo
)
```

Each scenario uses its own database, booking and invoice. The [harness](src/demo.ts) waits for each of four [booking processes](src/booking-process.ts) to exit, reads SQLite without writing, and [checks both LND ledgers](src/lnd.ts). Each run produces new hashes and times. Successful runs replace the two sanitized traces and HTML. Keep `.regtest/` private.

### Where the experiment ends

Two real LND nodes settle test payments on regtest. The outage is staged by exiting the booking process. The closed tab means the harness makes no return request from Guest A in the startup run. Guest B uses a separate reservation handler that does no recovery. Replay re-reads the settlement from LND. There is no live event subscription or browser crash test.

[Startup recovery](src/booking.ts) scans once. If a lookup fails, a later scan is needed. A crash before the invoice hash is saved can leave an unresolved hold. A production service would also need a policy for those holds, repeat checks and alerts. This example uses fictional appointments and no real funds.

### Credits and license

Mehmet Emin Mayda, MaydaLabs. Built and tested with Codex. The standalone demo is available under the [MIT License](LICENSE). The setup script downloads Bitcoin Core and LND separately for local testing. Their binaries are not part of this repository.
