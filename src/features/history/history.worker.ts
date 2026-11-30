// Scans one Safe off the main thread (SPEC §11), only while its history is on, so Turn off in any
// tab stops it within a chunk. netguard must be the first import: own fetch (SPEC §8.1).
import './worker-netguard'

import { Effect } from 'effect'
import { createPublicClient, http } from 'viem'
import { describeError } from '@/lib/errors'
import { StorageLive } from '@/storage/service'
import type { ToWorker } from './protocol'
import { scanHistory } from './scanner'
import { getHistorySafe } from './store'
import { netguard, post } from './worker-netguard'

async function start({ target }: ToWorker) {
  // No shared ManagedRuntime in a worker (SPEC §9.2)
  const isOn = () =>
    Effect.runPromise(
      getHistorySafe(target.chainId, target.safe).pipe(Effect.provide(StorageLive)),
    ).then((h) => h !== undefined)
  const stop = new AbortController()
  let checked = 0
  const check = () => {
    if (Date.now() - checked < 1000) return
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
    shouldRun: isOn,
    onProgress: (p) => {
      if (p.status === 'scanning') check()
      post({ type: 'progress', progress: p })
    },
  })
  if (!stop.signal.aborted) post({ type: 'progress', progress })
  post({ type: 'done' })
}

self.onmessage = ({ data: m }: MessageEvent<ToWorker>) => {
  netguard.setPolicy(m.policy)
  start(m).catch((e: unknown) => post({ type: 'error', message: describeError(e) }))
}
