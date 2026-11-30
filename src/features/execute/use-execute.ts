import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { Address, Hex } from 'viem'
import { useSendTransaction } from 'wagmi'
import { execTransactionData, executionOutcome, withGasHeadroom } from '@/core/execution'
import type { SafeTx } from '@/core/safe-tx'
import { run } from '@/effect/run'
import { setExecution } from '@/features/queue/store'
import { describeError } from '@/lib/errors'
import { useKeyed } from '@/lib/keyed-store'
import { keys } from '@/queries/keys'
import { useAccountOn } from '@/wallet/use-account-on'
import { executionKey, executions, runExecution } from './flow'
import { estimateExecution, waitForReceipt } from './program'

/**
 * Execute one stored package. `state` is shared by every screen showing this package and outlives
 * them (flow.ts), so a sent transaction is never offered for sending again by accident.
 */
export function useExecute(chainId: number, safe: Address, safeTxHash: Hex) {
  const accountOn = useAccountOn()
  const send = useSendTransaction()
  const queryClient = useQueryClient()
  const key = executionKey(chainId, safe, safeTxHash)
  const state = useKeyed(executions, key)

  const mutation = useMutation({
    mutationFn: (args: { tx: SafeTx; signatures: Hex; resend?: boolean }) =>
      runExecution(
        executions,
        key,
        {
          send: async (onStep) => {
            const from = await accountOn(chainId, 'Connect a wallet to execute.')
            const data = execTransactionData(args.tx, args.signatures)
            onStep('estimating')
            const gas = await run(estimateExecution(chainId, safe, from, data))
            onStep('wallet')
            return send.mutateAsync({ to: safe, data, gas: withGasHeadroom(gas), chainId })
          },
          waitForReceipt: (hash) => run(waitForReceipt(chainId, hash)),
          outcome: (logs) => executionOutcome(logs, safe, safeTxHash),
          record: ({ status, txHash }) =>
            run(
              setExecution(chainId, safe, safeTxHash, {
                status,
                txHash,
                at: new Date().toISOString(),
              }),
            ),
          describeError: (e) => describeError(e).split('\n')[0] ?? '',
        },
        { resend: args.resend ?? false },
      ),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: keys.packages(chainId, safe) })
      void queryClient.invalidateQueries({ queryKey: keys.safe(chainId, safe) })
    },
  })
  return { ...mutation, state }
}
