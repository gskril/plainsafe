// The history worker (SPEC §11): scans one Safe's logs off the main thread, so it keeps going in
// background tabs. If another tab is already scanning this Safe, the library makes this run a
// follower: it relays that scan's progress and takes over if that tab goes away.
// netguard must be the first import: this worker has its own fetch (SPEC §8.1). Keep it first.
import './worker-netguard'

import { createPublicClient, http } from 'viem'
import { describeError } from '@/lib/errors'
import type { ToWorker } from './protocol'
import { scanHistory } from './scanner'
import { netguard, post } from './worker-netguard'

async function start({ target }: ToWorker) {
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
    onProgress: (p) => post({ type: 'progress', progress: p }),
  })
  post({ type: 'progress', progress })
  post({ type: 'done' })
}

self.onmessage = ({ data: m }: MessageEvent<ToWorker>) => {
  netguard.setPolicy(m.policy)
  start(m).catch((e: unknown) => post({ type: 'error', message: describeError(e) }))
}
