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
import { checkCreation, isDeployed, loadCreatedSafe } from './create-program'
import { safeRecord, saveSafe, setLabel } from './store'

/**
 * idle → checking → wallet → pending → verifying → done. Once a transaction is sent, a failure
 * (the receipt can't be read, or the new Safe can't be checked or saved) leaves the state
 * `unconfirmed`, and running again picks up from there instead of starting over. What decides
 * whether the Safe was created is code at the predicted address, not one transaction's receipt:
 * that stays right if the wallet replaced the transaction, or another one was sent after it.
 * Kept per predicted address, outside any component, so closing and reopening the form's review
 * shows the same step.
 */
export type CreateState =
  | { readonly step: 'idle' | 'checking' | 'wallet' }
  | { readonly step: 'pending' | 'unconfirmed' | 'verifying' | 'done'; readonly txHash: Hex }

export const creations = keyedStore<CreateState>({ step: 'idle' })
export const creationKey = (plan: CreationPlan) => `${plan.chainId}:${plan.address.toLowerCase()}`
/** In the middle of a step: nothing else may start, and the form can't change under it. */
export const isCreating = (s: CreateState) =>
  s.step === 'checking' || s.step === 'wallet' || s.step === 'pending' || s.step === 'verifying'
/**
 * The form can't change: a step is running, or a creation was sent and still has to be checked.
 * Editing would change the predicted address and lose the Check again for the one that was sent.
 */
export const locksForm = (s: CreateState) => isCreating(s) || s.step === 'unconfirmed'

/** Create a Safe (SPEC §3.14): check, send from the wallet, then verify it like any added Safe. */
export function useCreateSafe(plan: CreationPlan) {
  const accountOn = useAccountOn()
  const send = useSendTransaction()
  const queryClient = useQueryClient()
  const key = creationKey(plan)
  const state = useKeyed(creations, key)
  const set = (s: CreateState) => creations.set(key, s)

  const mutation = useMutation({
    /** `resend` sends a new transaction although one is unconfirmed, for when that one was dropped. */
    mutationFn: async ({ name, resend }: { name?: string; resend?: boolean }) => {
      const start = creations.get(key)
      if (isCreating(start)) throw new Error('This Safe is already being created.')
      const earlier = 'txHash' in start ? start : undefined
      let hash = earlier?.txHash
      if (!hash || resend) {
        // Busy from here on, before the first await (the wallet may take a while to switch
        // chains): a second run started meanwhile is refused above
        set({ step: 'checking' })
        try {
          const from = await accountOn(plan.chainId, 'Connect a wallet to create the Safe.')
          // Checked again right before sending, from the account that will send. This fails if
          // the address is taken, so nothing is sent again once an earlier transaction created it
          const { gas } = await run(checkCreation(plan, from))
          set({ step: 'wallet' })
          hash = await send.mutateAsync({
            to: plan.to,
            data: plan.data,
            chainId: plan.chainId,
            ...(gas ? { gas: withGasHeadroom(gas) } : {}),
          })
        } catch (e) {
          // Nothing new was sent: back to where we were
          set(earlier ? { step: 'unconfirmed', txHash: earlier.txHash } : { step: 'idle' })
          throw e
        }
      }
      const txHash = hash
      try {
        set({ step: 'pending', txHash })
        // Resuming: the Safe may be there already, whatever became of this hash
        if (!(earlier && (await run(isDeployed(plan))))) {
          const receipt = await run(waitForReceipt(plan.chainId, txHash, 'create'))
          const created = receipt.status === 'success' && createdSafe(receipt.logs, plan.to)
          const here = !!created && isAddressEqual(created, plan.address)
          // An earlier transaction may have created it instead of this one
          if (!here && !(await run(isDeployed(plan)))) {
            // Final: nothing was created here, so a new transaction may be sent
            set({ step: 'idle' })
            throw new Error(
              receipt.status === 'reverted'
                ? `The transaction ${receipt.transactionHash} reverted onchain. No Safe was created.`
                : `Transaction ${receipt.transactionHash} didn't create the Safe at ${plan.address}.`,
            )
          }
        }
        set({ step: 'verifying', txHash })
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
        set({ step: 'done', txHash })
        return safe
      } catch (e) {
        // Still sent: unless the chain settled it above, the next run resumes from here
        if (creations.get(key).step !== 'idle') set({ step: 'unconfirmed', txHash })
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
