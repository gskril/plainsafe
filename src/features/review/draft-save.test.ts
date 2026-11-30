// Saving a draft over a signature-poisoned record (issue #29): the draft path must carry the
// Safe's owners into the storage merge, which then drops the non-owner signatures.
import { Effect, Either, Layer } from 'effect'
import { type Address, zeroAddress } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { describe, expect, it } from 'vitest'
import { makePackage, mergeSignatures, verifyPackage } from '@/core/package'
import { type SafeTx, safeTxTypedData } from '@/core/safe-tx'
import type { Draft } from '@/features/builder/draft'
import { listPackages, savePackage } from '@/features/queue/store'
import type { SafeSnapshot } from '@/features/safes/load-safe'
import { MAX_SIGNATURES, type PackageSignature } from '@/schemas/package'
import { makeStorage, memoryBackend, Storage } from '@/storage/service'
import { draftSaveInput } from './draft-save'

const CHAIN = 11155111
const SAFE: Address = '0x657ff0D4eC65D82b2bC1247b0a558bcd2f80A0f1'
const tx: SafeTx = {
  to: '0x255C3912f91eF11bFDadd405F13144a823Da8cc5',
  value: 1n,
  data: '0x',
  operation: 0,
  safeTxGas: 0n,
  baseGas: 0n,
  gasPrice: 0n,
  gasToken: zeroAddress,
  refundReceiver: zeroAddress,
  nonce: 3n,
}
const draft: Draft = { chainId: CHAIN, safe: SAFE, tx, description: 'Send 1 wei', preset: 'send' }

// Throwaway keys only
async function sign(): Promise<PackageSignature> {
  const account = privateKeyToAccount(generatePrivateKey())
  return {
    signer: account.address,
    kind: 'eip712',
    data: await account.signTypedData(safeTxTypedData(CHAIN, SAFE, tx)),
  }
}

function snapshot(owners: readonly Address[] | undefined): SafeSnapshot {
  return {
    chainId: CHAIN,
    address: SAFE,
    block: 1n,
    authenticity: {
      status: 'verified',
      version: '1.4.1',
      l2: false,
    } as Extract<SafeSnapshot['authenticity'], { status: 'verified' }>,
    singleton: zeroAddress,
    ...(owners ? { owners } : {}),
    balance: 0n,
  }
}

function setup() {
  const layer = Layer.succeed(Storage, makeStorage(memoryBackend()))
  const run = <A, E>(eff: Effect.Effect<A, E, Storage>) =>
    Effect.runPromise(Effect.provide(eff, layer))
  return { run }
}

describe('saving a draft (issue #29)', () => {
  it("passes the Safe's current owners through", () => {
    const owners: Address[] = [SAFE, zeroAddress]
    const input = draftSaveInput(draft, snapshot(owners), true)
    expect(input?.owners).toEqual(owners)
    expect(input?.withSignature).toBe(true)
    expect(input?.pkg.signatures).toEqual([])
    expect(draftSaveInput(draft, undefined, true)).toBeUndefined()
  })

  it('repairs a poisoned record with the same safeTxHash, keeping only owner signatures', async () => {
    const { run } = setup()
    const ownerA = await sign()
    const strangers = await Promise.all(Array.from({ length: MAX_SIGNATURES - 1 }, sign))
    const poisoned = await verifyPackage(
      makePackage({
        chainId: CHAIN,
        safe: SAFE,
        safeVersion: '1.4.1',
        tx,
        signatures: [ownerA, ...strangers],
      }),
    )
    if (Either.isLeft(poisoned)) throw new Error(poisoned.left._tag)
    await run(savePackage(poisoned.right, 'tx-service'))

    // A different current owner signs the recreated draft, as useSignAndSave does
    const ownerB = await sign()
    const input = draftSaveInput(draft, snapshot([ownerA.signer, ownerB.signer]), true)
    if (!input) throw new Error('draft not saveable')
    const signed = await verifyPackage({
      ...input.pkg,
      signatures: mergeSignatures(input.pkg.signatures, [ownerB], input.owners),
    })
    if (Either.isLeft(signed)) throw new Error(signed.left._tag)
    expect(signed.right.hashes.safeTx).toBe(poisoned.right.hashes.safeTx)

    // Without owners the merged record is over the cap and the write is refused
    await expect(run(savePackage(signed.right, 'created'))).rejects.toThrow()

    expect(await run(savePackage(signed.right, 'created', input.owners))).toEqual({
      added: 1,
      isNew: false,
    })
    const { packages, invalid } = await run(listPackages(CHAIN, SAFE))
    expect(invalid).toEqual([])
    expect(packages[0]?.verified.signatures.map((s) => s.signer).sort()).toEqual(
      [ownerA.signer, ownerB.signer].sort(),
    )
    // 100 signatures to sign and recover: generous under a loaded parallel run
  }, 30_000)
})
