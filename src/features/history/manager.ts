// One history worker per Safe (SPEC §11), its network log merged into the app's. A worker whose
// Safe another tab is scanning follows it, and takes over if that tab closes.
import { netguard } from '@/netguard'
import { type HistorySafe, historyKey } from '@/schemas/history'
import type { Settings } from '@/schemas/settings'
import { CHANNEL, type Changed, type FromWorker, type ToWorker } from './protocol'
import type { ScanProgress, ScanTarget } from './scanner'
import { historyTargetOf } from './store'

export interface HistoryState {
  readonly progress?: ScanProgress
  readonly running: boolean
  readonly elsewhere: boolean
  readonly resetting?: boolean
  readonly error?: string
  /** Resets and turn-offs in other tabs: re-read what's stored. */
  readonly changedElsewhere?: number
}

const workers = new Map<string, Worker>()
/** Overlapping Rebuilds and Turn offs, per Safe. */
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
        stop(key)
        break
      case 'error':
        stop(key)
        set(key, { error: m.message })
        break
    }
  }
  // Otherwise a worker that fails to load would count as scanning until a reload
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
  const progress = states.get(key)?.progress
  replace(key, { running: true, elsewhere: false, ...(progress ? { progress } : {}) })
  worker.postMessage({ type: 'start', target, policy: netguard.getPolicy() } satisfies ToWorker)
}

function stop(key: string) {
  const w = workers.get(key)
  if (!w) return
  // Safe anywhere: each chunk commits atomically, and the Web Lock frees at once
  w.terminate()
  workers.delete(key)
  set(key, { running: false, elsewhere: false })
}

/** Runs Rebuild or Turn off with this tab's scan of the Safe stopped and none starting. */
export async function whileResetting(chainId: number, safe: string, reset: () => Promise<void>) {
  const key = historyKey(chainId, safe)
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
