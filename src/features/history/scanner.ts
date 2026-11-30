// The onchain history scan (SPEC §11), on reverse-evm-indexer. The library scans, stores, retries
// and keeps one scan per Safe across tabs; this adds decoding Safe events, stopping at SafeSetup,
// and checking completeness against the onchain nonce.
import {
  classifyLogError,
  createReverseIndexer,
  type Entry,
  errorInfo,
  type memoryStorage,
  type Snapshot,
  shortMessage,
} from 'reverse-evm-indexer'
import { type Address, type Client, parseAbi } from 'viem'
import { readContract } from 'viem/actions'
import { completeness, decodeSafeLog, isExecution } from '@/core/history'
import type { HistoryEvent, SafeEventValue } from '@/schemas/history'

export interface HistoryTarget {
  readonly chainId: number
  readonly safe: Address
  /** The Safe's version: which event layout is tried first. */
  readonly version: string
  /** The singleton's deploy block (0 when unknown): below it there's nothing to find. */
  readonly floor: bigint
}

export interface ScanTarget extends HistoryTarget {
  readonly rpcUrl: string
}

export interface ScanProgress {
  /** `following`: another tab or worker is scanning this Safe; these are its updates. */
  readonly status: 'scanning' | 'following' | 'complete' | 'incomplete' | 'unavailable'
  readonly reason?: string
  readonly scannedDownTo?: bigint
  readonly finalizedHead?: bigint
  readonly floor: bigint
  readonly executions: number
  readonly onchainNonce?: bigint
  /** Newest first, including the unsaved tip window. */
  readonly events: readonly HistoryEvent[]
}

/**
 * Bumped when a log would be stored differently: every Safe's history is scanned again, and
 * the old copy is deleted once the new one completes.
 */
export const HISTORY_FORMAT = 1

/** In tests, scans are kept in memory. */
type ScanStorage = ReturnType<typeof memoryStorage>

/** The library database the scans live in: a rebuildable cache, left out of Back up (SPEC §9.5). */
const DB_NAME = 'plainsafe-history'

export function historyIndexer(target: HistoryTarget, opts: { storage?: ScanStorage } = {}) {
  return createReverseIndexer({
    id: `plainsafe:history:${target.chainId}:${target.safe.toLowerCase()}`,
    version: HISTORY_FORMAT,
    dbName: DB_NAME,
    ...opts,
    // Every log the Safe emits; decodeSafeLog keeps the ones it knows
    address: target.safe,
    floor: target.floor,
    timestamps: true,
    map: (log): SafeEventValue | undefined => {
      const e = decodeSafeLog(log, target.version)
      if (!e) return undefined
      return {
        name: e.name,
        args: e.args,
        ...(log.transactionIndex != null ? { transactionIndex: log.transactionIndex } : {}),
      }
    },
    // The Safe's creation: nothing older belongs to it
    stopWhen: (e) => e.value.name === 'SafeSetup',
  })
}

export const toHistoryEvent = (e: Entry<SafeEventValue>): HistoryEvent => ({
  ...e.value,
  blockNumber: e.blockNumber.toString(),
  logIndex: e.logIndex,
  transactionHash: e.transactionHash,
  ...(e.timestamp !== undefined ? { timestamp: e.timestamp.toString() } : {}),
})

const nonceAbi = parseAbi(['function nonce() view returns (uint256)'])

/**
 * The Safe's onchain nonce at `block`: the scan's latest block, so it counts the same
 * executions the scan found. A few retries for temporary errors. Never rejects.
 */
async function readNonce(
  client: Client,
  safe: Address,
  block: bigint | undefined,
): Promise<{ nonce: bigint } | { error: string }> {
  for (let attempt = 1; ; attempt++) {
    try {
      return {
        nonce: await readContract(client, {
          address: safe,
          abi: nonceAbi,
          functionName: 'nonce',
          ...(block !== undefined ? { blockNumber: block } : {}),
        }),
      }
    } catch (e) {
      if (attempt >= 4 || classifyLogError(errorInfo(e)) !== 'temporary')
        return { error: `Your RPC failed: ${shortMessage(e)}` }
      await new Promise((r) => setTimeout(r, 1000 * 2 ** (attempt - 1)))
    }
  }
}

function toProgress(
  s: Snapshot<SafeEventValue>,
  status: ScanProgress['status'],
  floor: bigint,
  extra: { reason?: string | undefined; onchainNonce?: bigint | undefined } = {},
): ScanProgress {
  const events = s.entries.map(toHistoryEvent)
  return {
    status,
    ...(extra.reason ? { reason: extra.reason } : {}),
    ...(s.scannedDownTo !== undefined ? { scannedDownTo: s.scannedDownTo } : {}),
    ...(s.finalizedHead !== undefined ? { finalizedHead: s.finalizedHead } : {}),
    floor: s.floor ?? floor,
    executions: events.filter((e) => isExecution(e.name)).length,
    ...(extra.onchainNonce !== undefined ? { onchainNonce: extra.onchainNonce } : {}),
    events,
  }
}

/** What's stored, without touching the RPC. */
export async function readHistory(target: HistoryTarget, storage?: ScanStorage) {
  const indexer = historyIndexer(target, storage ? { storage } : {})
  return toProgress(await indexer.read(), 'scanning', target.floor)
}

/**
 * Scans a Safe's history (or follows the scan another tab is running) and says whether it's
 * complete. Resolves with `scanning` if aborted, `unavailable` if the RPC failed.
 */
export async function scanHistory(args: {
  client: Client
  target: HistoryTarget
  storage?: ScanStorage
  onProgress: (p: ScanProgress) => void
  signal?: AbortSignal
  /** Asked before scanning, whenever this run gets the lock: false ends it (`scanning`). */
  shouldRun?: () => Promise<boolean>
}): Promise<ScanProgress> {
  const { client, target, storage, shouldRun } = args
  const result = await historyIndexer(target, {
    ...(storage ? { storage } : {}),
  }).run({
    client,
    ...(args.signal ? { signal: args.signal } : {}),
    ...(shouldRun ? { shouldRun } : {}),
    onProgress: (s) =>
      args.onProgress(
        toProgress(s, s.status === 'following' ? 'following' : 'scanning', target.floor),
      ),
  })
  if (result.status === 'aborted') return toProgress(result, 'scanning', target.floor)
  if (result.status !== 'done')
    return toProgress(result, 'unavailable', target.floor, {
      reason: result.error ?? 'The scan stopped.',
    })
  const read = await readNonce(client, target.safe, result.latestBlock)
  if ('error' in read)
    return toProgress(result, 'unavailable', target.floor, { reason: read.error })
  const events = result.entries
  const status = completeness({
    setupFound: events.some((e) => e.value.name === 'SafeSetup'),
    executions: events.filter((e) => isExecution(e.value.name)).length,
    onchainNonce: read.nonce,
    floorReached: result.complete,
  })
  return toProgress(result, status.kind, target.floor, {
    ...(status.kind !== 'complete' ? { reason: status.reason } : {}),
    onchainNonce: read.nonce,
  })
}
