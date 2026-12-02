import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import type { Address, Hex } from 'viem'
import { txFromCalldata } from '@/core/history'
import type { SafeTx } from '@/core/safe-tx'
import { executedSigners, executionApprovals } from '@/core/signatures'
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

/** `state.progress`, once a worker has run, is newer than `stored`. */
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

export const historySafesQuery = {
  queryKey: keys.historySafes(),
  queryFn: () => run(listHistorySafes),
}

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

/** Turn on (joins another tab's scan if it's already on), or Rebuild. */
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
      // Settings as of the end: the RPC may change while reset() waits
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
        // Record first, so the view shows on while reset() waits for another tab
        await run(putHistorySafe(target))
        await queryClient.invalidateQueries({ queryKey: keys.allHistory() })
        await historyIndexer(target).reset()
      })
      await queryClient.invalidateQueries({ queryKey: keys.allHistory() })
      await start()
    },
  })
}

export function useTurnOffHistory() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (h: HistorySafe) =>
      whileResetting(h.chainId, h.safe, async () => {
        // Without the record no worker starts, and running ones stop
        await run(removeHistorySafe(h.chainId, h.safe))
        await queryClient.invalidateQueries({ queryKey: keys.allHistory() })
        // Only if still off once the lock frees: another tab may have turned it back on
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
        executingTransaction(chainId, event.transactionHash, {
          blockNumber: BigInt(event.blockNumber),
          transactionIndex: event.transactionIndex,
        }),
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

/**
 * Who approved a stored package's recorded execution (SPEC §3.4), read from the transaction that
 * ran it: the sender's own pre-validated signature never reaches the package or `approvedHashes`.
 * The calldata counts only when it is execTransaction on this Safe and hashes to `safeTxHash`;
 * otherwise (a relayer, a module, a batch) this stays undefined.
 */
export function useExecutionApprovals(
  chainId: number,
  safe: Address,
  tx: SafeTx,
  safeTxHash: Hex,
  txHash: Hex | undefined,
) {
  const sent = useQuery({
    queryKey: keys.historyTx(chainId, txHash ?? '0x'),
    queryFn: () => run(executingTransaction(chainId, txHash as Hex, undefined, 'execute')),
    enabled: !!txHash,
    staleTime: Number.POSITIVE_INFINITY,
  })
  const decoded = useMemo(
    () =>
      sent.data
        ? txFromCalldata({
            input: sent.data.input,
            to: sent.data.to,
            chainId,
            safe,
            safeTxHash,
            nonceGuess: tx.nonce,
          })
        : undefined,
    [sent.data, chainId, safe, safeTxHash, tx.nonce],
  )
  const signers = useExecutedSigners(safeTxHash, decoded?.signatures)
  const from = sent.data?.from
  return useMemo(
    () => (signers.data ? executionApprovals(signers.data, from) : undefined),
    [signers.data, from],
  )
}
