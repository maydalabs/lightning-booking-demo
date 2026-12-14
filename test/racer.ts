import { workerData, parentPort } from 'node:worker_threads'
import { Bookings, SLOT } from '../src/booking.ts'

const store = new Bookings(workerData.file)
const barrier = new Int32Array(workerData.start)
parentPort!.postMessage('ready')
Atomics.wait(barrier, 0, 0, 5000)
const result = store.reserve(SLOT, workerData.key)
store.close()
parentPort!.postMessage(result.result)
