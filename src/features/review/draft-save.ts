// What saving the builder's draft hands to useSignAndSave (SPEC §9.4). Pure, so the owner
// context it passes along is testable without rendering the screen.
import { makePackage } from '@/core/package'
import type { Draft } from '@/features/builder/draft'
import type { SafeSnapshot } from '@/features/safes/load-safe'
import type { SaveInput } from './use-sign-and-save'

/** The package and owner set to save for a draft, or undefined while the Safe isn't verified. */
export function draftSaveInput(
  draft: Draft,
  safe: SafeSnapshot | undefined,
  withSignature: boolean,
): SaveInput | undefined {
  if (safe?.authenticity.status !== 'verified') return undefined
  const pkg = makePackage({
    chainId: draft.chainId,
    safe: draft.safe,
    safeVersion: safe.authenticity.version,
    tx: draft.tx,
  })
  return { pkg, withSignature, owners: safe.owners }
}
