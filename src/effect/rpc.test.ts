// pinBlock with a real viem client (SPEC §8.4): an unshared pin must ask for its own block even
// while a shared pin's request is still pending, since viem's getBlockNumber shares a pending
// request (withCache) regardless of cacheTime.
import { Effect } from 'effect'
import { createPublicClient, custom, toHex } from 'viem'
import { describe, expect, it, vi } from 'vitest'
import { pinBlock } from './rpc'

// Nothing here makes a request; the Rpc module only needs netguard to load
vi.mock('@/netguard', () => ({ netguard: {} }))

const CHAIN = 31337

describe('pinBlock (SPEC §8.4)', () => {
  it("gives an unshared pin its own eth_blockNumber while a shared one's is pending", async () => {
    let head = 200n
    let hold = true
    const held: Array<() => void> = []
    const calls: bigint[] = []
    const client = createPublicClient({
      transport: custom({
        request: async ({ method }: { method: string }) => {
          if (method !== 'eth_blockNumber') throw new Error(`unexpected ${method}`)
          const answer = head
          calls.push(answer)
          if (!hold) return toHex(answer)
          // The shared pin's request stays open until released, answering the head it saw
          return new Promise((resolve) => held.push(() => resolve(toHex(answer))))
        },
      }),
    })

    const shared = Effect.runPromise(pinBlock(CHAIN, client, 'rpc'))
    await vi.waitFor(() => expect(held).toHaveLength(1))
    // The owners change in block 201 while that request is still open
    head = 201n
    hold = false
    const unshared = await Effect.runPromise(pinBlock(CHAIN, client, 'rpc', { share: false }))
    expect(unshared).toBe(201n)
    expect(calls).toEqual([200n, 201n])

    for (const release of held) release()
    expect(await shared).toBe(200n)
  })
})
