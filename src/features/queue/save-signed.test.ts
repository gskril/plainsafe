// Saving after the wallet signs (issue #29 and its review): owners that prune non-owner
// signatures over the cap come from a fresh, verified read after the prompt, never the review's
// snapshot; if that read fails, the stored record is left alone.
import { Cause, Effect, Exit, Layer } from 'effect'
import { type Address, type Hex, zeroAddress } from 'viem'
import { generatePrivateKey, type PrivateKeyAccount, privateKeyToAccount } from 'viem/accounts'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makePackage } from '@/core/package'
import { type SafeTx, safeTxTypedData } from '@/core/safe-tx'
import { RpcError } from '@/effect/errors'
import { Rpc, type RpcApi } from '@/effect/rpc'
import type { SafeSnapshot } from '@/features/safes/load-safe'
import { MAX_SIGNATURES, type PackageSignature, type SafeTxPackage } from '@/schemas/package'
import { makeStorage, memoryBackend, Storage } from '@/storage/service'

const mocks = vi.hoisted(() => ({
  load: undefined as unknown as () => Effect.Effect<unknown, unknown>,
  loads: 0,
}))
vi.mock('@/features/safes/load-safe', () => ({
  loadSafe: () =>
    Effect.suspend(() => {
      mocks.loads++
      return mocks.load()
    }),
}))
// Nothing here makes a request; the Rpc module only needs netguard to load
vi.mock('@/netguard', () => ({ netguard: {} }))

const { OwnersUnavailable, saveSigned } = await import('./save-signed')
const { listPackages, savePackage } = await import('./store')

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
const pkgWith = (signatures: PackageSignature[]): SafeTxPackage =>
  makePackage({ chainId: CHAIN, safe: SAFE, safeVersion: '1.4.1', tx, signatures })

const snapshot = (
  owners: readonly Address[],
  authenticity: SafeSnapshot['authenticity'] = {
    status: 'verified',
    version: '1.4.1',
  } as SafeSnapshot['authenticity'],
): SafeSnapshot => ({
  chainId: CHAIN,
  address: SAFE,
  block: 200n,
  authenticity,
  singleton: zeroAddress,
  owners,
  balance: 0n,
})

function setup() {
  const layer = Layer.merge(
    Layer.succeed(Storage, makeStorage(memoryBackend())),
    Layer.succeed(Rpc, {} as RpcApi),
  )
  // Throws the tagged error itself, like the app's run (src/effect/run.ts)
  const run = async <A, E>(eff: Effect.Effect<A, E, Storage | Rpc>) => {
    const exit = await Effect.runPromiseExit(Effect.provide(eff, layer))
    if (Exit.isSuccess(exit)) return exit.value
    throw Cause.squash(exit.cause)
  }
  const stored = async () => {
    const { packages } = await run(listPackages(CHAIN, SAFE))
    return packages[0]?.verified.signatures.map((s) => s.signer).sort()
  }
  return { run, stored }
}

const a = account()
const b = account()
const c = account()

/** A stored, pre-#21 record at the cap: B and C plus 98 non-owners. */
async function seedPoisoned(run: ReturnType<typeof setup>['run']) {
  const strangers = await Promise.all(
    Array.from({ length: MAX_SIGNATURES - 2 }, () => sign(account())),
  )
  const signatures = [await sign(b), await sign(c), ...strangers]
  const { verifyPackage } = await import('@/core/package')
  const v = await verifyPackage(pkgWith(signatures))
  if (v._tag === 'Left') throw new Error(v.left._tag)
  await run(savePackage(v.right, 'tx-service'))
  return v.right
}

beforeEach(() => {
  mocks.loads = 0
})

describe('saving after signing (SPEC §3.9)', () => {
  it("prunes with the owners read after the prompt, keeping a swapped-in owner's signature", async () => {
    const { run, stored } = setup()
    const poisoned = await seedPoisoned(run)
    // The review read owners {A, B}; while the prompt was open B was swapped for C
    mocks.load = () => Effect.succeed(snapshot([a.address, c.address]))
    const v = await run(saveSigned(poisoned.pkg, [await sign(a)], 'created'))
    expect(mocks.loads).toBe(1)
    expect(v.signatures.map((s) => s.signer).sort()).toEqual([a.address, c.address].sort())
    expect(await stored()).toEqual([a.address, c.address].sort())
  }, 30_000)

  it('leaves the stored record untouched and fails when the owner refresh fails', async () => {
    const { run, stored } = setup()
    const poisoned = await seedPoisoned(run)
    const before = await stored()
    mocks.load = () => Effect.fail(new RpcError({ endpoint: 'rpc', message: 'timeout' }))
    const draft = pkgWith([])
    await expect(run(saveSigned(draft, [await sign(a)], 'created'))).rejects.toBeInstanceOf(
      OwnersUnavailable,
    )
    expect(await stored()).toEqual(before)
    expect(before).toHaveLength(MAX_SIGNATURES)
    expect(poisoned.signatures).toHaveLength(MAX_SIGNATURES)
  }, 30_000)

  it("doesn't prune when the Safe no longer verifies", async () => {
    const { run, stored } = setup()
    await seedPoisoned(run)
    const before = await stored()
    mocks.load = () =>
      Effect.succeed(
        snapshot([a.address, c.address], { status: 'unknown-proxy', codeHash: '0x00' as Hex }),
      )
    await expect(run(saveSigned(pkgWith([]), [await sign(a)], 'created'))).rejects.toMatchObject({
      _tag: 'OwnersUnavailable',
    })
    expect(await stored()).toEqual(before)
  }, 30_000)

  it("doesn't read owners when the merge stays under the cap", async () => {
    const { run, stored } = setup()
    const first = await sign(b)
    await run(saveSigned(pkgWith([]), [first], 'created'))
    mocks.load = () => Effect.die('not used')
    await run(saveSigned(pkgWith([]), [await sign(a)], 'created'))
    expect(mocks.loads).toBe(0)
    expect(await stored()).toEqual([a.address, b.address].sort())
  })
})
