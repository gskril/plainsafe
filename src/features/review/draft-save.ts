// What saving the builder's draft hands to useSignAndSave (SPEC §9.4). Pure, so the owner
// context it passes along is testable without rendering the screen.
import type { Address } from 'viem'
import { makePackage } from '@/core/package'
import type { Draft } from '@/features/builder/draft'
import type { SafeSnapshot } from '@/features/safes/load-safe'
import type { SafeTxPackage } from '@/schemas/package'

export interface DraftSaveInput {
  readonly pkg: SafeTxPackage
  readonly withSignature: boolean
  /** The Safe's current owners, so a stored record's non-owner signatures can't block the save. */
  readonly owners: readonly Address[] | undefined
}

/** The package and owner set to save for a draft, or undefined while the Safe isn't verified. */
export function draftSaveInput(
  draft: Draft,
  safe: SafeSnapshot | undefined,
  withSignature: boolean,
): DraftSaveInput | undefined {
  if (safe?.authenticity.status !== 'verified') return undefined
  const pkg = makePackage({
    chainId: draft.chainId,
    safe: draft.safe,
    safeVersion: safe.authenticity.version,
    tx: draft.tx,
  })
  return { pkg, withSignature, owners: safe.owners }
}
