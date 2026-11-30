// Saving a package after the wallet signs it (SPEC §3.5, §3.9). The owners that prune non-owner
// signatures over the cap are re-read at a fresh pinned block after the wallet prompt, never taken
// from the review's snapshot: owners can change while the prompt is open, and a pruned signature
// is gone for good.
import { Data, Effect, Either, Option } from 'effect'
import type { Address } from 'viem'
import { mergeSignatures, verifyPackage } from '@/core/package'
import { loadSafe } from '@/features/safes/load-safe'
import { describeError } from '@/lib/errors'
import { MAX_SIGNATURES, type PackageSignature, type SafeTxPackage } from '@/schemas/package'
import { type PackageSource, packageKey, StoredPackage } from '@/schemas/stored-package'
import { Storage } from '@/storage/service'
import { savePackage } from './store'

/** The Safe's current owners couldn't be confirmed, so nothing was saved (retryable). */
export class OwnersUnavailable extends Data.TaggedError('OwnersUnavailable')<{
  readonly reason: string
}> {}

/** Signing produced a package that doesn't verify; nothing was saved. */
export class UnsavablePackage extends Data.TaggedError('UnsavablePackage')<{
  readonly message: string
}> {}

const verify = (input: SafeTxPackage) =>
  Effect.flatMap(
    Effect.promise(() => verifyPackage(input)),
    Either.match({
      onLeft: (p) => Effect.fail(new UnsavablePackage({ message: p._tag })),
      onRight: (v) => Effect.succeed(v),
    }),
  )

/** Owners at a fresh pinned block, only from a Safe that still verifies by code hash (§4.2). */
export const freshOwners = (chainId: number, safe: Address) =>
  loadSafe(chainId, safe).pipe(
    Effect.mapError((e) => new OwnersUnavailable({ reason: describeError(e) })),
    Effect.flatMap((s) =>
      s.authenticity.status !== 'verified'
        ? Effect.fail(new OwnersUnavailable({ reason: 'the Safe no longer verifies' }))
        : s.owners
          ? Effect.succeed(s.owners)
          : Effect.fail(new OwnersUnavailable({ reason: "couldn't read the owners" })),
    ),
  )

/**
 * Merge `added` into `pkg` and the stored record of the same safeTxHash. `currentOwners` runs
 * only when that merge would go over the signature cap; if it fails, nothing is written.
 */
export const saveSignedWith = <E, R>(
  pkg: SafeTxPackage,
  added: readonly PackageSignature[],
  source: PackageSource,
  currentOwners: Effect.Effect<readonly Address[], E, R>,
) =>
  Effect.gen(function* () {
    const storage = yield* Storage
    const base = yield* verify(pkg)
    const key = packageKey(pkg.chainId, pkg.safe, base.hashes.safeTx)
    const existing = yield* Effect.either(storage.get('packages', key, StoredPackage))
    const prev = existing._tag === 'Right' ? Option.getOrUndefined(existing.right) : undefined
    const total = mergeSignatures(
      prev?.package.signatures ?? [],
      mergeSignatures(pkg.signatures, added),
    ).length
    const owners = total > MAX_SIGNATURES ? yield* currentOwners : undefined
    const v = yield* verify({ ...pkg, signatures: mergeSignatures(pkg.signatures, added, owners) })
    yield* savePackage(v, source, owners)
    return v
  })

export const saveSigned = (
  pkg: SafeTxPackage,
  added: readonly PackageSignature[],
  source: PackageSource,
) => saveSignedWith(pkg, added, source, freshOwners(pkg.chainId, pkg.safe))
