import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useSyncExternalStore } from 'react'
import type { Address, Hex } from 'viem'
import { executedSigners } from '@/core/signatures'
import { run } from '@/effect/run'
import {
  historyStore,
  historyTarget,
  startHistory,
  whileResetting,
} from '@/features/history/manager'
import { executingTransaction } from '@/features/history/recover'
import { type HistoryTarget, historyIndexer, readHistory } from '@/features/history/scanner'
import {
  getHistorySafe,
  historyTargetOf,
  listHistorySafes,
  putHistorySafe,
  removeHistorySafe,
} from '@/features/history/store'
import { type HistoryEvent, type HistorySafe, historyKey } from '@/schemas/history'
import type { Settings } from '@/schemas/settings'
import { keys } from './keys'

function useHistoryState(chainId: number, safe: Address) {
  const all = useSyncExternalStore(historyStore.subscribe, historyStore.getSnapshot)
  return all.get(historyKey(chainId, safe))
}

/**
 * The Safe's history record and its stored scan. While a worker runs (or after it finishes),
 * `state.progress` carries the newer view, including the unsaved tip window.
 */
export function useStoredHistory(chainId: number, safe: Address) {
  const queryClient = useQueryClient()
  const state = useHistoryState(chainId, safe)
  const record = useQuery({
    queryKey: keys.history(chainId, safe, 'record'),
    queryFn: () => run(getHistorySafe(chainId, safe)).then((c) => c ?? null),
  })
  const target = record.data ? historyTargetOf(record.data) : undefined
  const stored = useQuery({
    queryKey: keys.history(chainId, safe, 'events'),
    queryFn: () => readHistory(target as HistoryTarget),
    enabled: !!target,
  })
  // Re-read when a scan starts or ends, or its outcome changes
  const status = state?.progress?.status
  const running = state?.running
  const changedElsewhere = state?.changedElsewhere
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-read when the scan's state changes, or another tab resets or turns off this history
  useEffect(() => {
    void invalidateHistory(queryClient, chainId, safe)
  }, [status, running, changedElsewhere, queryClient, chainId, safe])
  return { record, stored, state }
}

const invalidateHistory = (queryClient: QueryClient, chainId: number, safe: Address) =>
  queryClient.invalidateQueries({ queryKey: keys.history(chainId, safe) })

/** Every Safe with history on. */
export const historySafesQuery = {
  queryKey: keys.historySafes(),
  queryFn: () => run(listHistorySafes),
}

/** Re-read when another tab resets or turns off any Safe's history (Settings lists them all). */
export function useHistorySafes() {
  const queryClient = useQueryClient()
  const all = useSyncExternalStore(historyStore.subscribe, historyStore.getSnapshot)
  let changedElsewhere = 0
  for (const s of all.values()) changedElsewhere += s.changedElsewhere ?? 0
  useEffect(() => {
    if (changedElsewhere > 0)
      void queryClient.invalidateQueries({ queryKey: historySafesQuery.queryKey })
  }, [changedElsewhere, queryClient])
  return useQuery(historySafesQuery)
}

/**
 * Turn history on, or Rebuild: delete what's stored, and scan from the Safe's creation. Turning
 * on a Safe another tab has already turned on just joins its scan.
 */
export function useResetHistory(chainId: number, safe: Address) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({
      version,
      floor,
      rebuild,
    }: {
      version: string
      floor: bigint
      rebuild: boolean
    }) => {
      const target: HistoryTarget = { chainId, safe, version, floor }
      // The settings when the reset ends, not when it began: the RPC may change while it waits
      const start = async () => {
        const fresh = await run(getHistorySafe(chainId, safe))
        const settings = queryClient.getQueryData<Settings>(keys.settings())
        const scan = fresh && settings && historyTarget(settings, fresh)
        if (scan) startHistory(scan)
      }
      if (!rebuild && (await run(getHistorySafe(chainId, safe)))) {
        await queryClient.invalidateQueries({ queryKey: keys.allHistory() })
        return start()
      }
      await whileResetting(chainId, safe, async () => {
        // The record first, so the view shows history on while reset() waits for a scan
        // running in another tab
        await run(putHistorySafe(target))
        await queryClient.invalidateQueries({ queryKey: keys.allHistory() })
        await historyIndexer(target).reset()
      })
      await queryClient.invalidateQueries({ queryKey: keys.allHistory() })
      // In the mutation, not its caller: the scan starts even if the view has closed meanwhile
      await start()
    },
  })
}

/** Stop a Safe's scan and delete what it stored (a rebuildable cache, SPEC §11). */
export function useTurnOffHistory() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (h: HistorySafe) =>
      whileResetting(h.chainId, h.safe, async () => {
        // Off at once: no worker starts or keeps scanning without the record (history.worker.ts)
        await run(removeHistorySafe(h.chainId, h.safe))
        await queryClient.invalidateQueries({ queryKey: keys.allHistory() })
        // Waits for a scan in another tab; that worker stops at its next chunk once it sees
        // the record gone. Deletes only if history is still off by then: another tab may have
        // turned it back on and scanned meanwhile.
        await historyIndexer(historyTargetOf(h)).reset({
          when: async () => !(await run(getHistorySafe(h.chainId, h.safe))),
        })
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: keys.allHistory() }),
  })
}

/** The transaction that emitted an execution's event: its calldata, target and sender. */
export function useExecutingTransaction(chainId: number, event: HistoryEvent, enabled: boolean) {
  return useQuery({
    queryKey: keys.historyTx(chainId, event.transactionHash),
    queryFn: () =>
      run(
        executingTransaction(
          chainId,
          event.transactionHash,
          BigInt(event.blockNumber),
          event.transactionIndex,
        ),
      ),
    enabled,
    staleTime: Number.POSITIVE_INFINITY,
  })
}

/** Who signed an execution, recovered from the signatures it carried. */
export function useExecutedSigners(safeTxHash: Hex, signatures: Hex | undefined) {
  return useQuery({
    queryKey: keys.executedSigners(safeTxHash, signatures ?? '0x'),
    queryFn: () => executedSigners(signatures as Hex, safeTxHash),
    enabled: !!signatures,
    staleTime: Number.POSITIVE_INFINITY,
  })
}
