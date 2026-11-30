// Runs history workers from the main thread (SPEC §11): one per Safe, its network log merged
// into the app's, its progress shared through a small store. Only one scan per Safe runs across
// tabs (reverse-evm-indexer's Web Lock); a worker in another tab follows it and relays its
// progress, so it's kept running until it's done: it takes over if the scanning tab closes.
import { netguard } from '@/netguard'
import { type HistorySafe, historyKey } from '@/schemas/history'
import type { Settings } from '@/schemas/settings'
import { CHANNEL, type Changed, type FromWorker, type ToWorker } from './protocol'
import type { ScanProgress, ScanTarget } from './scanner'
import { historyTargetOf } from './store'

export interface HistoryState {
  readonly progress?: ScanProgress
  /** A worker in this tab is scanning, or following another tab's scan. */
  readonly running: boolean
  /** Another tab holds the scan; this tab's worker follows it. */
  readonly elsewhere: boolean
  /** Rebuild or Turn off is deleting the stored scan: no scan starts until it's done. */
  readonly resetting?: boolean
  readonly error?: string
  /** Counts resets and turn-offs made in other tabs: what's stored changed under us. */
  readonly changedElsewhere?: number
}

const workers = new Map<string, Worker>()
/** Rebuilds and Turn offs in progress per Safe: they can overlap. */
const resetting = new Map<string, number>()
let states: ReadonlyMap<string, HistoryState> = new Map()
const listeners = new Set<() => void>()

function replace(key: string, state: HistoryState | undefined) {
  const next = new Map(states)
  if (state) next.set(key, state)
  else next.delete(key)
  states = next
  for (const l of listeners) l()
}
const set = (key: string, patch: Partial<HistoryState>) =>
  replace(key, { ...(states.get(key) ?? { running: false, elsewhere: false }), ...patch })

const channel = typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel(CHANNEL)
if (channel)
  channel.onmessage = ({ data: { key } }: MessageEvent<Changed>) =>
    set(key, { changedElsewhere: (states.get(key)?.changedElsewhere ?? 0) + 1 })

export const historyStore = {
  subscribe(listener: () => void) {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
  getSnapshot: () => states,
}

/** Where a Safe's history is read from: its chain's RPC URL. The wallet's RPC can't be used. */
export function historyTarget(settings: Settings, h: HistorySafe): ScanTarget | undefined {
  const chain = settings.chains.find((c) => c.id === h.chainId)
  if (chain?.rpc._tag !== 'url') return undefined
  return { ...historyTargetOf(h), rpcUrl: chain.rpc.url }
}

export function startHistory(target: ScanTarget) {
  const key = historyKey(target.chainId, target.safe)
  if (workers.has(key) || resetting.has(key)) return
  const worker = new Worker(new URL('./history.worker.ts', import.meta.url), { type: 'module' })
  const logIds = new Map<number, number>()
  worker.onmessage = (ev: MessageEvent<FromWorker>) => {
    const m = ev.data
    switch (m.type) {
      case 'net-entry':
        logIds.set(m.id, netguard.log.add(m.entry))
        break
      case 'net-update': {
        const id = logIds.get(m.id)
        if (id !== undefined) netguard.log.update(id, m.patch)
        break
      }
      case 'progress':
        set(key, { progress: m.progress, elsewhere: m.progress.status === 'following' })
        break
      case 'done':
        // The run has ended, as leader or follower: its lock is already released
        stop(key)
        break
      case 'error':
        stop(key)
        set(key, { error: m.message })
        break
    }
  }
  // A worker that fails to load or throws outside its handler never posts 'error': without this
  // the Safe would count as scanning until the page reloads
  const crashed = (what: string) => {
    if (workers.get(key) !== worker) return
    stop(key)
    set(key, { error: `The history scan stopped unexpectedly (${what}).` })
  }
  worker.onerror = (ev) => {
    ev.preventDefault()
    crashed(ev.message || 'the worker failed')
  }
  worker.onmessageerror = () => crashed('an unreadable message')
  workers.set(key, worker)
  // A fresh run: keep the last progress, drop any old error
  const progress = states.get(key)?.progress
  replace(key, { running: true, elsewhere: false, ...(progress ? { progress } : {}) })
  worker.postMessage({ type: 'start', target, policy: netguard.getPolicy() } satisfies ToWorker)
}

function stop(key: string) {
  const w = workers.get(key)
  if (!w) return
  // Each chunk is committed in one transaction, so stopping anywhere is safe. Terminating frees
  // the worker's Web Lock at once; a follower elsewhere then takes over.
  w.terminate()
  workers.delete(key)
  set(key, { running: false, elsewhere: false })
}

/**
 * Stops a Safe's scan in this tab and runs `reset` (Rebuild, Turn off), with no scan starting
 * in this tab meanwhile. Its progress is forgotten.
 */
export async function whileResetting(chainId: number, safe: string, reset: () => Promise<void>) {
  const key = historyKey(chainId, safe)
  // Terminating this tab's worker frees its lock, so the indexer's reset() needn't wait for it
  stop(key)
  resetting.set(key, (resetting.get(key) ?? 0) + 1)
  replace(key, { running: false, elsewhere: false, resetting: true })
  try {
    await reset()
  } finally {
    channel?.postMessage({ key } satisfies Changed)
    const left = (resetting.get(key) ?? 1) - 1
    if (left > 0) resetting.set(key, left)
    else {
      resetting.delete(key)
      replace(key, undefined)
    }
  }
}

/** A new RPC or chain configuration: stop every scan; they restart with the new settings. */
export function stopAllHistory() {
  for (const key of [...workers.keys()]) stop(key)
}
