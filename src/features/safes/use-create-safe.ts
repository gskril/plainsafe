import { useMutation, useQueryClient } from '@tanstack/react-query'
import { type Hex, isAddressEqual } from 'viem'
import { useSendTransaction } from 'wagmi'
import { type CreationPlan, createdSafe } from '@/core/create-safe'
import { withGasHeadroom } from '@/core/execution'
import { run } from '@/effect/run'
import { waitForReceipt } from '@/features/execute/program'
import { keyedStore, useKeyed } from '@/lib/keyed-store'
import { keys } from '@/queries/keys'
import { useAccountOn } from '@/wallet/use-account-on'
import { checkCreation, loadCreatedSafe } from './create-program'
import { safeRecord, saveSafe, setLabel } from './store'

/**
 * idle → checking → wallet → pending → verifying → done. Once the transaction is sent its hash is
 * kept: if the receipt can't be read, or the new Safe can't be checked or saved, the state is
 * `unconfirmed` and running again picks up from that transaction instead of sending another
 * (which could only fail: the address would be taken). Kept per predicted address, outside any
 * component, so closing and reopening the form's review shows the same step.
 */
export type CreateState =
  | { readonly step: 'idle' | 'checking' | 'wallet' }
  | { readonly step: 'pending' | 'unconfirmed' | 'verifying' | 'done'; readonly txHash: Hex }

export const creations = keyedStore<CreateState>({ step: 'idle' })
export const creationKey = (plan: CreationPlan) => `${plan.chainId}:${plan.address.toLowerCase()}`
/** In the middle of a step: nothing else may start, and the form can't change under it. */
export const isCreating = (s: CreateState) =>
  s.step === 'checking' || s.step === 'wallet' || s.step === 'pending' || s.step === 'verifying'

/** Create a Safe (SPEC §3.14): check, send from the wallet, then verify it like any added Safe. */
export function useCreateSafe(plan: CreationPlan) {
  const accountOn = useAccountOn()
  const send = useSendTransaction()
  const queryClient = useQueryClient()
  const key = creationKey(plan)
  const state = useKeyed(creations, key)
  const set = (s: CreateState) => creations.set(key, s)

  const mutation = useMutation({
    mutationFn: async ({ name }: { name?: string }) => {
      const start = creations.get(key)
      if (isCreating(start)) throw new Error('This Safe is already being created.')
      let hash: Hex
      if (start.step === 'unconfirmed' || start.step === 'done') {
        hash = start.txHash
      } else {
        try {
          const from = await accountOn(plan.chainId, 'Connect a wallet to create the Safe.')
          // Checked again right before sending, from the account that will send
          set({ step: 'checking' })
          const { gas } = await run(checkCreation(plan, from))
          set({ step: 'wallet' })
          hash = await send.mutateAsync({
            to: plan.to,
            data: plan.data,
            chainId: plan.chainId,
            ...(gas ? { gas: withGasHeadroom(gas) } : {}),
          })
        } catch (e) {
          set({ step: 'idle' })
          throw e
        }
      }
      try {
        set({ step: 'pending', txHash: hash })
        const receipt = await run(waitForReceipt(plan.chainId, hash, 'create'))
        const created = receipt.status === 'success' && createdSafe(receipt.logs, plan.to)
        if (!created || !isAddressEqual(created, plan.address)) {
          // Final: this transaction created nothing here, so a new one may be sent
          set({ step: 'idle' })
          throw new Error(
            receipt.status === 'reverted'
              ? `The transaction ${hash} reverted onchain. No Safe was created.`
              : `Transaction ${hash} didn't create the Safe at ${plan.address}.`,
          )
        }
        set({ step: 'verifying', txHash: hash })
        const safe = await run(loadCreatedSafe(plan.chainId, plan.address))
        queryClient.setQueryData(keys.safe(plan.chainId, plan.address), safe)
        const record = safeRecord(safe)
        if (!record)
          throw new Error(
            `The Safe at ${plan.address} was created, but it didn't pass the authenticity check (${safe.authenticity.status}).`,
          )
        await run(saveSafe('safes', record))
        const label = name?.trim()
        if (label) await run(setLabel({ chainId: plan.chainId, address: plan.address, label }))
        set({ step: 'done', txHash: hash })
        return safe
      } catch (e) {
        // Still sent: unless the receipt settled it above, the next run resumes from this hash
        if (creations.get(key).step !== 'idle') set({ step: 'unconfirmed', txHash: hash })
        throw e
      }
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: keys.mySafes() })
      void queryClient.invalidateQueries({ queryKey: keys.addressBook() })
    },
  })
  return { ...mutation, state }
}
