// Runs history workers from the main thread (SPEC §11): one per Safe, its network log merged
// into the app's, its progress (and other tabs') shared through a small store.
//
// Per Safe, this tab is in one of three states: `running` (our worker scans), `elsewhere` (another
// tab holds the Safe's lock; we follow its broadcasts and take over if it goes away), or neither.
// Neither, with a checkpoint that isn't finished, is a stopped scan: the view says so.
import type { Address } from 'viem'
import { run } from '@/effect/run'
import { netguard } from '@/netguard'
import { type HistoryCheckpoint, historyKey } from '@/schemas/history'
import type { Settings } from '@/schemas/settings'
import { type Broadcast, CHANNEL, type FromWorker, lockName, type ToWorker } from './protocol'
import type { ScanProgress, ScanTarget } from './scanner'
import { getCheckpoint } from './store'

export interface HistoryState {
  readonly progress?: ScanProgress
  /** A worker in this tab is scanning. */
  readonly running: boolean
  /** Another tab holds the lock and is scanning. */
  readonly elsewhere: boolean
  readonly error?: string
  /** Counts resets and turn-offs made in other tabs: what's stored changed under us. */
  readonly changedElsewhere?: number
}

const workers = new Map<string, Worker>()
/** What this tab last scanned each Safe with, for taking a scan over from another tab. */
const targets = new Map<string, ScanTarget>()
/**
 * Safes whose scan failed in this tab. It isn't taken over from another tab again until the user
 * starts it here: otherwise a scan that keeps failing would be handed back and forth forever.
 */
const failedHere = new Set<string>()
/** Safes another tab is scanning, each with the way to stop waiting for that tab. */
const following = new Map<string, AbortController>()
let states: ReadonlyMap<string, HistoryState> = new Map()
const listeners = new Set<() => void>()

function replace(key: string, state: HistoryState) {
  states = new Map(states).set(key, state)
  for (const l of listeners) l()
}
const set = (key: string, patch: Partial<HistoryState>) =>
  replace(key, { ...(states.get(key) ?? { running: false, elsewhere: false }), ...patch })

export const historyStore = {
  subscribe(listener: () => void) {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
  getSnapshot: () => states,
}

const channel = typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel(CHANNEL)
if (channel)
  channel.onmessage = (ev: MessageEvent<Broadcast>) => {
    const m = ev.data
    if ('stop' in m) {
      unfollow(m.key)
      stop(m.key)
      replace(m.key, {
        running: false,
        elsewhere: false,
        changedElsewhere: (states.get(m.key)?.changedElsewhere ?? 0) + 1,
      })
      return
    }
    if (workers.has(m.key)) return
    const scanning = m.progress.status === 'scanning'
    set(m.key, { progress: m.progress, elsewhere: scanning })
    if (scanning) follow(m.key)
  }

function unfollow(key: string) {
  following.get(key)?.abort()
  following.delete(key)
}

/**
 * Another tab is scanning this Safe. Wait for its lock: we get it when that tab finishes, or
 * closes or crashes mid-scan. If the stored checkpoint is still unfinished then, the scan resumes
 * here (when this tab has started it before, so knows its target). Without this, a scan whose tab
 * closed would look like it's still running in every other tab, and nothing would continue it.
 */
function follow(key: string) {
  if (following.has(key) || !navigator.locks) return
  const waiting = new AbortController()
  following.set(key, waiting)
  const [chainId, safe] = key.split(':') as [string, Address]
  navigator.locks
    .request(lockName(key), { signal: waiting.signal }, async () => undefined)
    // The checkpoint, not the last broadcast: a final one may still be on its way
    .then(() => run(getCheckpoint(Number(chainId), safe)))
    .then((cp) => {
      if (following.get(key) !== waiting) return
      following.delete(key)
      set(key, { elsewhere: false })
      const target = targets.get(key)
      const unfinished = cp?.enabled && (cp.status === undefined || cp.status === 'scanning')
      if (unfinished && target && !failedHere.has(key)) begin(target)
    })
    // Aborted: this tab stopped following
    .catch(() => undefined)
}

/** Where a Safe's history is read from: its chain's RPC URL. The wallet's RPC can't be used. */
export function historyTarget(settings: Settings, cp: HistoryCheckpoint): ScanTarget | undefined {
  const chain = settings.chains.find((c) => c.id === cp.chainId)
  if (chain?.rpc._tag !== 'url') return undefined
  return {
    chainId: cp.chainId,
    safe: cp.safe,
    version: cp.version,
    floor: BigInt(cp.floor ?? '0'),
    rpcUrl: chain.rpc.url,
  }
}

/** Start (or continue) a Safe's scan because the app or the user asked for it. */
export function startHistory(target: ScanTarget) {
  failedHere.delete(historyKey(target.chainId, target.safe))
  begin(target)
}

function begin(target: ScanTarget) {
  const key = historyKey(target.chainId, target.safe)
  if (workers.has(key)) return
  unfollow(key)
  targets.set(key, target)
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
        set(key, { progress: m.progress })
        break
      case 'busy':
        stop(key)
        set(key, { elsewhere: true })
        follow(key)
        break
      case 'done':
        stop(key)
        break
      case 'error':
        failedHere.add(key)
        stop(key)
        set(key, { error: m.message })
        break
    }
  }
  // A worker that fails to load or throws outside its handler never posts 'error': without this
  // the Safe would count as scanning until the page reloads
  const crashed = (what: string) => {
    if (workers.get(key) !== worker) return
    failedHere.add(key)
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
  // Each chunk is committed in one transaction, so stopping anywhere is safe.
  w.terminate()
  workers.delete(key)
  set(key, { running: false })
}

export function stopHistory(chainId: number, safe: string) {
  const key = historyKey(chainId, safe)
  unfollow(key)
  stop(key)
}

/** A new RPC or chain configuration: stop every scan; they restart with the new settings. */
export function stopAllHistory() {
  for (const key of [...following.keys()]) unfollow(key)
  for (const key of [...workers.keys()]) stop(key)
  targets.clear()
}

/** How long a reset waits for another tab's scan to let go of the Safe's lock. */
const STOP_TIMEOUT = 5_000

/**
 * Change a Safe's stored history (reset it, or turn it off) with no scan running in any tab:
 * ours is stopped, the other tabs are told to stop theirs, and `f` runs holding the Safe's lock,
 * which a scanning worker holds until it's gone. Otherwise a scan in another tab would write its
 * old checkpoint back over the change. The other tabs are told again once it's done, so they
 * re-read what's stored now and not what they may have read while it was changing.
 */
export async function withHistoryStopped<A>(
  chainId: number,
  safe: string,
  f: () => Promise<A>,
): Promise<A> {
  const key = historyKey(chainId, safe)
  const tellOthers = () => channel?.postMessage({ key, stop: true } satisfies Broadcast)
  stopHistory(chainId, safe)
  tellOthers()
  if (!navigator.locks) return f().finally(tellOthers)
  let started = false
  try {
    return await navigator.locks.request(
      lockName(key),
      { signal: AbortSignal.timeout(STOP_TIMEOUT) },
      () => {
        started = true
        return f().finally(tellOthers)
      },
    )
  } catch (e) {
    if (started) throw e
    // Going ahead anyway would let that scan write over the change
    throw new Error(
      "Another Plain Safe tab is still scanning this Safe's history and didn't stop. Close or reload that tab, then try again.",
    )
  }
}
