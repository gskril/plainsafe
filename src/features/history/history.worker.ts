// The history worker (SPEC §11): scans one Safe's logs off the main thread, so it keeps going in
// background tabs. If another tab is already scanning this Safe, the library makes this run a
// follower: it relays that scan's progress and takes over if that tab goes away. It scans only
// while the Safe's history is on: Turn off in any tab stops it at the next chunk.
// netguard must be the first import: this worker has its own fetch (SPEC §8.1). Keep it first.
import './worker-netguard'

import { Effect } from 'effect'
import { createPublicClient, http } from 'viem'
import { describeError } from '@/lib/errors'
import { StorageLive } from '@/storage/service'
import type { ToWorker } from './protocol'
import { historyIndexer, scanHistory } from './scanner'
import { getHistorySafe } from './store'
import { netguard, post } from './worker-netguard'

/** Checked at most this often while scanning. */
const CHECK_MS = 1000

async function start({ target }: ToWorker) {
  // The worker can't share the app's ManagedRuntime (SPEC §9.2)
  const isOn = () =>
    Effect.runPromise(
      getHistorySafe(target.chainId, target.safe).pipe(Effect.provide(StorageLive)),
    ).then((h) => h !== undefined)
  if (!(await isOn())) return post({ type: 'done' })
  const stop = new AbortController()
  let checked = 0
  const check = () => {
    if (Date.now() - checked < CHECK_MS) return
    checked = Date.now()
    void isOn().then((on) => on || stop.abort())
  }
  const client = createPublicClient({
    transport: http(target.rpcUrl, {
      fetchFn: netguard.fetchFor('history'),
      retryCount: 0,
      timeout: 30_000,
    }),
  })
  const progress = await scanHistory({
    client,
    target,
    signal: stop.signal,
    onProgress: (p) => {
      // This worker is scanning (not following): as the leader, or after taking over
      if (p.status === 'scanning') check()
      post({ type: 'progress', progress: p })
    },
  })
  // Turned off meanwhile (and not on again): delete what this run saved
  if (!(await isOn())) {
    await historyIndexer(target).reset()
    return post({ type: 'done' })
  }
  post({ type: 'progress', progress })
  post({ type: 'done' })
}

self.onmessage = ({ data: m }: MessageEvent<ToWorker>) => {
  netguard.setPolicy(m.policy)
  start(m).catch((e: unknown) => post({ type: 'error', message: describeError(e) }))
}
