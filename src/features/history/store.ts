// Which Safes have onchain history on (SPEC §11). The scan itself is stored by
// reverse-evm-indexer, in its own IndexedDB database.
import { Effect, Option } from 'effect'
import type { Address } from 'viem'
import { deployments } from '@/core/deployments'
import { HistorySafe, historyKey } from '@/schemas/history'
import { Storage } from '@/storage/service'
import type { HistoryTarget } from './scanner'

/** The singleton's deploy block, bundled for Mainnet and Sepolia; 0 elsewhere (SPEC §11). */
export function historyFloor(chainId: number, singleton: Address): bigint {
  const b = deployments.deployBlocks[String(chainId)]?.[singleton.toLowerCase()]
  return b ? BigInt(b) : 0n
}

export const historyTargetOf = (h: HistorySafe): HistoryTarget => ({
  chainId: h.chainId,
  safe: h.safe,
  version: h.version,
  floor: BigInt(h.floor ?? '0'),
})

export const getHistorySafe = (chainId: number, safe: Address) =>
  Effect.flatMap(Storage, (s) =>
    s.get('history_safes', historyKey(chainId, safe), HistorySafe),
  ).pipe(
    Effect.map(Option.getOrUndefined),
    // An unreadable record reads as off: turning history on again rewrites it
    Effect.orElseSucceed(() => undefined),
  )

export const listHistorySafes = Effect.flatMap(Storage, (s) =>
  s.getAll('history_safes', HistorySafe),
).pipe(Effect.map(({ records }) => records.map((r) => r.value)))

export const putHistorySafe = (t: HistoryTarget) =>
  Effect.flatMap(Storage, (s) =>
    s.put('history_safes', historyKey(t.chainId, t.safe), HistorySafe, {
      chainId: t.chainId,
      safe: t.safe,
      version: t.version,
      floor: t.floor.toString(),
    }),
  )

export const removeHistorySafe = (chainId: number, safe: Address) =>
  Effect.flatMap(Storage, (s) => s.remove('history_safes', historyKey(chainId, safe)))
