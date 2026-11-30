// The onchain history scan (SPEC §11) on reverse-evm-indexer, which scans, stores and keeps one
// scan per Safe across tabs. This decodes Safe events and checks completeness against the nonce.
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
  readonly version: string
  readonly floor: bigint
}

export interface ScanTarget extends HistoryTarget {
  readonly rpcUrl: string
}

export interface ScanProgress {
  readonly status: 'scanning' | 'following' | 'complete' | 'incomplete' | 'unavailable'
  readonly reason?: string
  readonly scannedDownTo?: bigint
  readonly finalizedHead?: bigint
  readonly floor: bigint
  readonly executions: number
  readonly onchainNonce?: bigint
  readonly events: readonly HistoryEvent[]
}

type ScanStorage = ReturnType<typeof memoryStorage>

/** Bump when a log would be stored differently: every Safe's history is scanned again. */
const HISTORY_FORMAT = 1

export const historyIndexer = (target: HistoryTarget, storage?: ScanStorage) =>
  createReverseIndexer({
    id: `plainsafe:history:${target.chainId}:${target.safe.toLowerCase()}`,
    version: HISTORY_FORMAT,
    // A rebuildable cache, left out of Back up (SPEC §9.5)
    dbName: 'plainsafe-history',
    ...(storage ? { storage } : {}),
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
    stopWhen: (e) => e.value.name === 'SafeSetup',
  })

const toHistoryEvent = (e: Entry<SafeEventValue>): HistoryEvent => ({
  ...e.value,
  blockNumber: e.blockNumber.toString(),
  logIndex: e.logIndex,
  transactionHash: e.transactionHash,
  ...(e.timestamp !== undefined ? { timestamp: e.timestamp.toString() } : {}),
})

const nonceAbi = parseAbi(['function nonce() view returns (uint256)'])

/** At the scan's latest block, so both count the same executions. Never rejects. */
async function readNonce(client: Client, safe: Address, blockNumber: bigint | undefined) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await readContract(client, {
        address: safe,
        abi: nonceAbi,
        functionName: 'nonce',
        ...(blockNumber !== undefined ? { blockNumber } : {}),
      })
    } catch (e) {
      if (attempt >= 4 || classifyLogError(errorInfo(e)) !== 'temporary')
        return new Error(`Your RPC failed: ${shortMessage(e)}`)
      await new Promise((r) => setTimeout(r, 1000 * 2 ** (attempt - 1)))
    }
  }
}

function toProgress(
  s: Snapshot<SafeEventValue>,
  status: ScanProgress['status'],
  extra: { reason?: string; onchainNonce?: bigint } = {},
): ScanProgress {
  const events = s.entries.map(toHistoryEvent)
  return {
    status,
    ...extra,
    ...(s.scannedDownTo !== undefined ? { scannedDownTo: s.scannedDownTo } : {}),
    ...(s.finalizedHead !== undefined ? { finalizedHead: s.finalizedHead } : {}),
    floor: s.floor,
    executions: events.filter((e) => isExecution(e.name)).length,
    events,
  }
}

export const readHistory = async (target: HistoryTarget, storage?: ScanStorage) =>
  toProgress(await historyIndexer(target, storage).read(), 'scanning')

/** Resolves with `scanning` if aborted, `unavailable` if the RPC failed. */
export async function scanHistory(args: {
  client: Client
  target: HistoryTarget
  storage?: ScanStorage
  onProgress: (p: ScanProgress) => void
  signal?: AbortSignal
  shouldRun?: () => Promise<boolean>
}): Promise<ScanProgress> {
  const { client, target, signal, shouldRun } = args
  const result = await historyIndexer(target, args.storage).run({
    client,
    ...(signal ? { signal } : {}),
    ...(shouldRun ? { shouldRun } : {}),
    onProgress: (s) =>
      args.onProgress(toProgress(s, s.status === 'following' ? 'following' : 'scanning')),
  })
  if (result.status === 'aborted') return toProgress(result, 'scanning')
  if (result.status !== 'done')
    return toProgress(result, 'unavailable', { reason: result.error ?? 'The scan stopped.' })
  const nonce = await readNonce(client, target.safe, result.latestBlock)
  if (nonce instanceof Error) return toProgress(result, 'unavailable', { reason: nonce.message })
  const status = completeness({
    setupFound: result.entries.some((e) => e.value.name === 'SafeSetup'),
    executions: result.entries.filter((e) => isExecution(e.value.name)).length,
    onchainNonce: nonce,
    floorReached: result.complete,
  })
  return toProgress(result, status.kind, {
    ...(status.kind !== 'complete' ? { reason: status.reason } : {}),
    onchainNonce: nonce,
  })
}
