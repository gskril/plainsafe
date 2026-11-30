// Pins and loadSafe (SPEC §8.4): views share a pin asked for within a second, but a read that
// prunes signatures (saveSigned's owner refresh) asks for a block of its own.
import { Effect, Either, Layer } from 'effect'
import type { PublicClient } from 'viem'
import { describe, expect, it, vi } from 'vitest'
import { Rpc, type RpcApi } from '@/effect/rpc'
import { freshOwners } from '@/features/queue/save-signed'
import type { ChainSettings } from '@/schemas/settings'
import { loadSafe } from './load-safe'

// Nothing here makes a request; the Rpc module only needs netguard to load
vi.mock('@/netguard', () => ({ netguard: {} }))

const CHAIN = 11155111
const SAFE = '0x657ff0D4eC65D82b2bC1247b0a558bcd2f80A0f1'
const OWNER = '0x255C3912f91eF11bFDadd405F13144a823Da8cc5'

/** A client whose head can move, recording each block number asked for and each block read. */
function fakeChain() {
  const state = { head: 200n, blockNumberCalls: 0, readAt: [] as bigint[] }
  const client = {
    getBlockNumber: async () => {
      state.blockNumberCalls++
      return state.head
    },
    // Unshared pins ask with a raw request (src/effect/rpc.test.ts covers viem's dedup)
    request: async ({ method }: { method: string }) => {
      if (method !== 'eth_blockNumber') throw new Error(`unexpected ${method}`)
      state.blockNumberCalls++
      return `0x${state.head.toString(16)}`
    },
    getCode: async () => '0x6080',
    getStorageAt: async () => `0x${'0'.repeat(24)}${'11'.repeat(20)}`,
    getBalance: async () => 0n,
    multicall: async ({ blockNumber }: { blockNumber: bigint }) => {
      state.readAt.push(blockNumber)
      return [
        { status: 'success', result: [OWNER] },
        { status: 'success', result: 1n },
        { status: 'success', result: 0n },
        { status: 'success', result: '1.4.1' },
      ]
    },
  } as unknown as PublicClient
  const settings: ChainSettings = {
    id: CHAIN,
    name: 'Sepolia',
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpc: { _tag: 'url', url: 'https://rpc.invalid' },
  } as ChainSettings
  const rpc: RpcApi = {
    chain: () => Effect.succeed(settings),
    client: () => Effect.succeed(client),
  }
  const run = <A, E>(eff: Effect.Effect<A, E, Rpc>) =>
    Effect.runPromise(Effect.provide(eff, Layer.mergeAll(Layer.succeed(Rpc, rpc))))
  return { state, run }
}

describe('pinned reads (SPEC §8.4)', () => {
  it('shares a recent pin between views, but not with an unshared read', async () => {
    const { state, run } = fakeChain()
    expect((await run(loadSafe(CHAIN, SAFE))).block).toBe(200n)
    state.head = 201n
    // Within a second, a view reuses the pin without asking the RPC
    expect((await run(loadSafe(CHAIN, SAFE))).block).toBe(200n)
    expect(state.blockNumberCalls).toBe(1)
    // A read that a destructive step depends on asks for the current head
    expect((await run(loadSafe(CHAIN, SAFE, { sharedPin: false }))).block).toBe(201n)
    expect(state.blockNumberCalls).toBe(2)
    expect(state.readAt).toEqual([200n, 200n, 201n])
  })

  it("refreshes owners at a block of its own, and won't use a Safe that doesn't verify", async () => {
    const { state, run } = fakeChain()
    await run(loadSafe(CHAIN, SAFE))
    state.head = 202n
    // The fake's code matches no official proxy, so the owners are refused even though they read
    const result = await run(Effect.either(freshOwners(CHAIN, SAFE)))
    expect(state.readAt.at(-1)).toBe(202n)
    expect(Either.isLeft(result) && result.left).toMatchObject({
      _tag: 'OwnersUnavailable',
      reason: 'the Safe no longer verifies',
    })
  })
})
