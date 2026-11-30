// Saving after the wallet signs (issue #29 and its reviews): owners that prune non-owner
// signatures over the cap come from a fresh read after the prompt, never the review's snapshot;
// if that read fails, the stored record is left alone. The fresh read itself is tested in
// src/features/safes/load-safe.test.ts.
import { Effect, Either, Layer } from 'effect'
import { type Address, zeroAddress } from 'viem'
import { generatePrivateKey, type PrivateKeyAccount, privateKeyToAccount } from 'viem/accounts'
import { describe, expect, it, vi } from 'vitest'
import { makePackage, type VerifiedPackage, verifyPackage } from '@/core/package'
import { type SafeTx, safeTxTypedData } from '@/core/safe-tx'
import { MAX_SIGNATURES, type PackageSignature, type SafeTxPackage } from '@/schemas/package'
import type { Backend } from '@/storage/db'
import { makeStorage, memoryBackend, Storage } from '@/storage/service'
import { OwnersUnavailable, saveSignedWith } from './save-signed'
import { listPackages, savePackage } from './store'

// Nothing here makes a request; the Rpc module (via loadSafe) only needs netguard to load
vi.mock('@/netguard', () => ({ netguard: {} }))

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
  nonce: 9n,
}

// Throwaway keys only
const account = () => privateKeyToAccount(generatePrivateKey())
const sign = async (a: PrivateKeyAccount): Promise<PackageSignature> => ({
  signer: a.address,
  kind: 'eip712',
  data: await a.signTypedData(safeTxTypedData(CHAIN, SAFE, tx)),
})
const strangers = (n: number) => Promise.all(Array.from({ length: n }, () => sign(account())))
const pkgWith = (signatures: PackageSignature[]): SafeTxPackage =>
  makePackage({ chainId: CHAIN, safe: SAFE, safeVersion: '1.4.1', tx, signatures })

/** Owners as the refresh would return them, counting how often it runs. */
function ownersRead(result: () => Effect.Effect<readonly Address[], OwnersUnavailable>) {
  const read: { calls: number; effect: Effect.Effect<readonly Address[], OwnersUnavailable> } = {
    calls: 0,
    effect: Effect.suspend(() => {
      read.calls++
      return result()
    }),
  }
  return read
}

function setup() {
  const memory = memoryBackend()
  // Runs once, right after the next read, to stand in for a save made concurrently
  let afterNextGet: (() => Promise<unknown>) | undefined
  // When set, every read after the next write fails, as a flaky IndexedDB might
  const reads = { failAfterWrite: false, written: false }
  const backend: Backend = {
    ...memory,
    put: async (store, key, value) => {
      await memory.put(store, key, value)
      reads.written = true
    },
    get: async (store, key) => {
      if (reads.failAfterWrite && reads.written) throw new Error('read failed')
      const value = await memory.get(store, key)
      const hook = afterNextGet
      afterNextGet = undefined
      if (hook) await hook()
      return value
    },
  }
  const layer = Layer.mergeAll(Layer.succeed(Storage, makeStorage(backend)))
  const run = <A, E>(eff: Effect.Effect<A, E, Storage>) =>
    Effect.runPromise(Effect.provide(eff, layer))
  /** A program's typed failure as a value, so tests can check its tag. */
  const runEither = <A, E>(eff: Effect.Effect<A, E, Storage>) => run(Effect.either(eff))
  const stored = async () => {
    const { packages } = await run(listPackages(CHAIN, SAFE))
    return packages[0]?.verified.signatures.map((s) => s.signer).sort()
  }
  const seed = async (signatures: PackageSignature[]) => {
    const v = await verifyPackage(pkgWith(signatures))
    if (Either.isLeft(v)) throw new Error(v.left._tag)
    await run(savePackage(v.right, 'tx-service'))
    return v.right
  }
  const onNextGet = (f: () => Promise<unknown>) => {
    afterNextGet = f
  }
  return { run, runEither, stored, seed, onNextGet, reads }
}

const a = account()
const b = account()
const c = account()
const sorted = (...xs: PrivateKeyAccount[]) => xs.map((x) => x.address).sort()

describe('saving after signing (SPEC §3.9)', () => {
  it("prunes with the owners read after the prompt, keeping a swapped-in owner's signature", async () => {
    const { run, stored, seed } = setup()
    // A pre-#21 record at the cap: B and C plus 98 non-owners
    const poisoned = await seed([await sign(b), await sign(c), ...(await strangers(98))])
    // The review read owners {A, B}; while the prompt was open B was swapped for C
    const owners = ownersRead(() => Effect.succeed([a.address, c.address]))
    const v = await run(saveSignedWith(poisoned.pkg, [await sign(a)], 'created', owners.effect))
    expect(owners.calls).toBe(1)
    // What's returned is what was written, not the package as it was before pruning
    expect(v.signatures.map((s) => s.signer).sort()).toEqual(sorted(a, c))
    expect(await stored()).toEqual(sorted(a, c))
  }, 30_000)

  it('leaves the stored record untouched and fails when the owner refresh fails', async () => {
    const { runEither, stored, seed } = setup()
    await seed([await sign(b), await sign(c), ...(await strangers(98))])
    const before = await stored()
    const owners = ownersRead(() => Effect.fail(new OwnersUnavailable({ reason: 'timeout' })))
    const result = await runEither(
      saveSignedWith(pkgWith([]), [await sign(a)], 'created', owners.effect),
    )
    expect(Either.isLeft(result) && result.left._tag).toBe('OwnersUnavailable')
    expect(before).toHaveLength(MAX_SIGNATURES)
    expect(await stored()).toEqual(before)
  }, 30_000)

  it('fails, saving nothing, when the signer stopped being an owner during the prompt', async () => {
    const { runEither, stored, seed } = setup()
    await seed([await sign(c), ...(await strangers(99))])
    const before = await stored()
    // B signed, but the owners are now {A, C}: the merge would drop B's signature
    const owners = ownersRead(() => Effect.succeed([a.address, c.address]))
    const result = await runEither(
      saveSignedWith(pkgWith([]), [await sign(b)], 'created', owners.effect),
    )
    expect(Either.isLeft(result) && result.left).toMatchObject({
      _tag: 'SignerNotOwner',
      signer: b.address,
    })
    expect(await stored()).toEqual(before)
  }, 30_000)

  it('refreshes the owners and retries once when the record reaches the cap before the write', async () => {
    const { run, stored, seed, onNextGet } = setup()
    const poisoned: VerifiedPackage = await seed([await sign(b), ...(await strangers(98))])
    // Right after the cap check reads 99 signatures, an import takes the record to 100
    const extra = await verifyPackage(pkgWith([...(await strangers(1))]))
    if (Either.isLeft(extra)) throw new Error(extra.left._tag)
    onNextGet(() => run(savePackage(extra.right, 'imported')))
    const owners = ownersRead(() => Effect.succeed([a.address, b.address]))
    const v = await run(saveSignedWith(poisoned.pkg, [await sign(a)], 'created', owners.effect))
    expect(owners.calls).toBe(1)
    expect(v.signatures.map((s) => s.signer).sort()).toEqual(sorted(a, b))
    expect(await stored()).toEqual(sorted(a, b))
  }, 30_000)

  it('reports a written signature as saved, without a read after the write', async () => {
    const { run, stored, seed, reads } = setup()
    const first = await seed([await sign(b)])
    // Reads work until the save writes, then fail
    reads.failAfterWrite = true
    reads.written = false
    const owners = ownersRead(() => Effect.succeed([]))
    const v = await run(saveSignedWith(first.pkg, [await sign(a)], 'created', owners.effect))
    expect(reads.written).toBe(true)
    expect(v.signatures.map((s) => s.signer).sort()).toEqual(sorted(a, b))
    reads.failAfterWrite = false
    expect(await stored()).toEqual(sorted(a, b))
  })

  it("doesn't read owners when the merge stays under the cap", async () => {
    const { run, stored } = setup()
    const owners = ownersRead(() => Effect.succeed([]))
    await run(saveSignedWith(pkgWith([]), [await sign(b)], 'created', owners.effect))
    await run(saveSignedWith(pkgWith([]), [await sign(a)], 'created', owners.effect))
    expect(owners.calls).toBe(0)
    expect(await stored()).toEqual(sorted(a, b))
  })
})
