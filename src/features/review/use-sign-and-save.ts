// Sign (SPEC §3.5) and save to the queue in one mutation, so a failure at any step shows by the
// button. The package is verified like an import before it's stored.
import { useMutation } from '@tanstack/react-query'
import type { Address } from 'viem'
import type { VerifiedPackage } from '@/core/package'
import type { SafeTx } from '@/core/safe-tx'
import { useSaveSigned } from '@/queries/packages'
import type { SafeTxPackage } from '@/schemas/package'
import { useSignSafeTx } from '@/wallet/use-sign'

/**
 * `onSaved` runs once the package is stored, even if the screen has closed meanwhile (the wallet
 * prompt can outlast it): a callback passed to `mutate` would only run while it's still open.
 * Owners for pruning over the signature cap are re-read after the prompt (saveSigned), never
 * taken from the screen's snapshot.
 */
export function useSignAndSave(
  chainId: number,
  safe: Address,
  tx: SafeTx,
  onSaved?: (v: VerifiedPackage) => void,
) {
  const sign = useSignSafeTx()
  const save = useSaveSigned('created')
  return useMutation({
    mutationFn: async ({ pkg, withSignature }: { pkg: SafeTxPackage; withSignature: boolean }) => {
      const added = withSignature ? [await sign.mutateAsync({ chainId, safe, tx })] : []
      return save.mutateAsync({ pkg, added })
    },
    onSuccess: onSaved,
  })
}
