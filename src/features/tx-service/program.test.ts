// pullFromService against a mocked Transaction Service (SPEC §3.15).
import { Effect, Either, Layer } from 'effect'
import { type Address, type Hex, zeroAddress } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mergeSignatures, type VerifiedPackage, verifyPackage } from '@/core/package'
import { type SafeTx, safeTxHashes, safeTxTypedData } from '@/core/safe-tx'
import { PULL_LIMIT } from '@/core/tx-service'
import { RpcError } from '@/effect/errors'
import { Rpc } from '@/effect/rpc'
import { listPackages, savePackage } from '@/features/queue/store'
import type { SafeSnapshot } from '@/features/safes/load-safe'
import type { PackageSignature } from '@/schemas/package'
import { makeStorage, memoryBackend, Storage } from '@/storage/service'
import { mergePulls, pullFromService } from './program'

// The service: every request it gets, and the pending records it serves in pages
const service = vi.hoisted(() => ({
  urls: [] as string[],
  records: [] as { safeTxHash: Hex }[],
}))
vi.mock('@/netguard', () => ({
  netguard: {
    fetchFor: () => async (url: string) => {
      service.urls.push(url)
      const offset = Number(new URL(url).searchParams.get('offset'))
      const limit = Number(new URL(url).searchParams.get('limit'))
      return Response.json({
        count: service.records.length,
        next: 'https://evil.example/',
        results: service.records.slice(offset, offset + limit),
      })
    },
  },
}))

const CHAIN = 1
const SAFE: Address = '0x657ff0D4eC65D82b2bC1247b0a558bcd2f80A0f1'
const NONCE = 5n
// Throwaway keys only
const account = () => privateKeyToAccount(generatePrivateKey())
type Account = ReturnType<typeof account>
const ownerA = account()
const ownerB = account()
const OWNERS = [ownerA.address, ownerB.address]

const txAt = (nonce: bigint, value = 1n): SafeTx => ({
  to: '0x255C3912f91eF11bFDadd405F13144a823Da8cc5',
  value,
  data: '0x',
  operation: 0,
  safeTxGas: 0n,
  baseGas: 0n,
  gasPrice: 0n,
  gasToken: zeroAddress,
  refundReceiver: zeroAddress,
  nonce,
})

const sign = async (a: Account, tx: SafeTx): Promise<PackageSignature> => ({
  signer: a.address,
  kind: 'eip712',
  data: await a.signTypedData(safeTxTypedData(CHAIN, SAFE, tx)),
})

/** A pending record as the service sends it, with an EOA signature from each of `signers`. */
async function record(tx: SafeTx, signers: readonly Account[]) {
  const signatures = await Promise.all(signers.map((a) => sign(a, tx)))
  return {
    safe: SAFE,
    to: tx.to,
    value: tx.value.toString(),
    data: null,
    operation: tx.operation,
    gasToken: tx.gasToken,
    safeTxGas: '0',
    baseGas: '0',
    gasPrice: '0',
    refundReceiver: tx.refundReceiver,
    nonce: tx.nonce.toString(),
    safeTxHash: safeTxHashes(CHAIN, SAFE, tx).safeTx,
    isExecuted: false,
    confirmations: signatures.map((s) => ({
      owner: s.signer,
      signature: s.data,
      signatureType: 'EOA',
    })),
  }
}

const snapshot = {
  chainId: CHAIN,
  address: SAFE,
  block: 100n,
  authenticity: { status: 'verified', version: '1.4.1' } as SafeSnapshot['authenticity'],
  singleton: zeroAddress,
  owners: OWNERS,
  threshold: 2n,
  nonce: NONCE,
  balance: 0n,
} satisfies SafeSnapshot

function setup() {
  // Onchain approvals can't be read here; the pull shows those transactions unsaved instead
  const noRpc = Effect.fail(new RpcError({ endpoint: 'test', message: 'no RPC in tests' }))
  const layer = Layer.merge(
    Layer.succeed(Storage, makeStorage(memoryBackend())),
    Layer.succeed(Rpc, { chain: () => noRpc, client: () => noRpc }),
  )
  const run = <A, E>(eff: Effect.Effect<A, E, Storage | Rpc>) =>
    Effect.runPromise(Effect.provide(eff, layer))
  const stored = async () => (await run(listPackages(CHAIN, SAFE))).packages.map((p) => p.verified)
  return { run, stored }
}

beforeEach(() => {
  service.urls = []
  service.records = []
})

describe('pullFromService (SPEC §3.15)', () => {
  // A service response can't fill a package's signature cap (issue #21)
  it('saves 1 owner signature out of 100, and the next owner can still sign', async () => {
    const { run, stored } = setup()
    const tx = txAt(NONCE)
    const junk = Array.from({ length: 99 }, account)
    service.records = [await record(tx, [ownerA, ...junk])]
    const hash = service.records[0]?.safeTxHash

    const result = await run(pullFromService(snapshot))
    expect(result.rejected).toBe(0)
    expect(result.onService).toEqual([hash])
    const [saved] = await stored()
    expect(saved?.hashes.safeTx).toBe(hash)
    expect(saved?.signatures.map((s) => s.signer)).toEqual([ownerA.address])

    // The sign path (useSignAndSave): merge the new signature, verify, save
    const v = saved as VerifiedPackage
    const signatures = mergeSignatures(v.pkg.signatures, [await sign(ownerB, tx)], OWNERS)
    const next = await verifyPackage({ ...v.pkg, signatures })
    if (Either.isLeft(next)) throw new Error(next.left._tag)
    await run(savePackage(next.right, 'created', OWNERS))
    const [after] = await stored()
    expect(after?.signatures.map((s) => s.signer).sort()).toEqual([...OWNERS].sort())
  })

  it('says when a first page of junk hides a signed transaction, and loads it on request', async () => {
    const { run, stored } = setup()
    const delegate = account()
    service.records = [
      ...(await Promise.all(
        Array.from({ length: PULL_LIMIT }, (_, i) =>
          record(txAt(NONCE, BigInt(i + 1)), [delegate]),
        ),
      )),
      await record(txAt(NONCE + 1n, 0n), [ownerA]),
    ]
    const legit = service.records[PULL_LIMIT]?.safeTxHash

    const first = await run(pullFromService(snapshot))
    expect(first).toMatchObject({ checked: PULL_LIMIT, total: PULL_LIMIT + 1, hasMore: true })
    expect(first.onService).not.toContain(legit)

    // "Load more": one request for the next page, built by us, through the same checks
    const more = mergePulls(first, await run(pullFromService(snapshot, first.checked)))
    expect(service.urls).toHaveLength(2)
    expect(service.urls[1]).toContain(`&offset=${PULL_LIMIT}`)
    expect(more).toMatchObject({ checked: PULL_LIMIT + 1, total: PULL_LIMIT + 1, hasMore: false })
    expect(more.onService).toContain(legit)
    expect((await stored()).map((v) => v.hashes.safeTx)).toEqual([legit])
  })
})
