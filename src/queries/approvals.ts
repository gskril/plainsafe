import {
  keepPreviousData,
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { type Address, encodeFunctionData, type Hex } from 'viem'
import { useSendTransaction } from 'wagmi'
import { run } from '@/effect/run'
import { approveHashAbi, readApprovals, readApprovalsMany } from '@/features/execute/approvals'
import { waitForReceipt } from '@/features/execute/program'
import type { SafeSnapshot } from '@/features/safes/load-safe'
import { describeError } from '@/lib/errors'
import { useAccountOn } from '@/wallet/use-account-on'
import { keys } from './keys'

export function useApprovals(chainId: number, safe: SafeSnapshot | undefined, safeTxHash: Hex) {
  return useQuery({
    queryKey: keys.approvals(chainId, safe?.address ?? '0x', safeTxHash, safe?.block ?? 0n),
    queryFn: () =>
      run(
        readApprovals(
          chainId,
          safe?.address as Address,
          safe?.owners ?? [],
          safeTxHash,
          safe?.block ?? 0n,
        ),
      ),
    enabled: !!safe?.owners && safe.authenticity.status === 'verified',
    staleTime: Number.POSITIVE_INFINITY,
  })
}

/**
 * Onchain approvals for the queue's pending rows, in one multicall at the Safe's pinned block, so
 * rows count them like the review screen does (SPEC §3.9, §5.2). Keys are lowercase safeTxHashes.
 */
export function useQueueApprovals(safe: SafeSnapshot | undefined, safeTxHashes: readonly Hex[]) {
  return useQuery({
    queryKey: keys.queueApprovals(
      safe?.chainId ?? 0,
      safe?.address ?? '0x',
      safeTxHashes,
      safe?.block ?? 0n,
    ),
    queryFn: () =>
      run(
        readApprovalsMany(
          safe?.chainId ?? 0,
          safe?.address as Address,
          safe?.owners ?? [],
          safeTxHashes,
          safe?.block ?? 0n,
        ),
      ),
    enabled: !!safe?.owners && safe.authenticity.status === 'verified' && safeTxHashes.length > 0,
    staleTime: Number.POSITIVE_INFINITY,
    // A new block or a new row changes the key: keep the last counts until the new read lands,
    // rather than briefly dropping every onchain approval (lookups are by safeTxHash)
    placeholderData: keepPreviousData,
  })
}

/**
 * An owner records their approval onchain: a transaction from their wallet to the Safe. `busy`
 * counts every approval of this safeTxHash still under way, including one started before the
 * review screen was left and reopened, so it can't be sent twice by accident.
 */
export function useApproveHash(chainId: number, safe: Address, safeTxHash: Hex) {
  const accountOn = useAccountOn()
  const send = useSendTransaction()
  const queryClient = useQueryClient()
  const mutationKey = ['approve-hash', chainId, safe.toLowerCase(), safeTxHash.toLowerCase()]
  const busy = useIsMutating({ mutationKey }) > 0
  const mutation = useMutation({
    mutationKey,
    mutationFn: async () => {
      await accountOn(chainId)
      const hash = await send.mutateAsync({
        to: safe,
        data: encodeFunctionData({
          abi: approveHashAbi,
          functionName: 'approveHash',
          args: [safeTxHash],
        }),
        chainId,
      })
      const receipt = await run(waitForReceipt(chainId, hash)).catch((e: unknown) => {
        throw new Error(
          `The approval was sent as ${hash}, but its receipt couldn't be read (${describeError(e).split('\n')[0]}). Refresh to see whether it's counted before approving again.`,
        )
      })
      if (receipt.status === 'reverted')
        throw new Error(`The approval transaction ${receipt.transactionHash} reverted.`)
      return hash
    },
    // Re-read the Safe at a new block, and the approvals with it. After a failure too: the
    // approval may have been sent and mined even though its receipt couldn't be read
    onSettled: () => queryClient.invalidateQueries({ queryKey: keys.safe(chainId, safe) }),
  })
  return { ...mutation, busy }
}
