import { memoryStorage } from 'reverse-evm-indexer'
import {
  type Address,
  createClient,
  custom,
  encodeAbiParameters,
  encodeEventTopics,
  encodeFunctionResult,
  type Hex,
  pad,
  parseAbi,
  toHex,
  zeroAddress,
} from 'viem'
import { describe, expect, it } from 'vitest'
import { safeEventsV141 } from '@/core/history'
import { type HistoryTarget, readHistory, scanHistory } from './scanner'

const SAFE: Address = '0x657ff0D4eC65D82b2bC1247b0a558bcd2f80A0f1'
const hash = (n: number | bigint) => pad(toHex(n), { size: 32 })
const nonceAbi = parseAbi(['function nonce() view returns (uint256)'])

const log = (block: bigint, eventName: 'ExecutionSuccess' | 'SafeSetup') => ({
  block,
  topics: encodeEventTopics({
    abi: safeEventsV141,
    eventName,
    args: eventName === 'SafeSetup' ? { initiator: SAFE } : { txHash: hash(block) },
  } as never) as Hex[],
  data:
    eventName === 'SafeSetup'
      ? encodeAbiParameters(
          [{ type: 'address[]' }, { type: 'uint256' }, { type: 'address' }, { type: 'address' }],
          [[SAFE], 1n, zeroAddress, zeroAddress],
        )
      : encodeAbiParameters([{ type: 'uint256' }], [0n]),
})

// A Safe created at block 1,000; finalized is 9,500, so the execution at 9,550 is in the tip
function fakeChain(opts: { refuse?: boolean } = {}) {
  const state = {
    latest: 9_600n,
    nonce: 4n,
    nonceBlocks: [] as string[],
    logs: [1_000n, 2_000n, 5_000n, 9_000n, 9_550n].map((b, i) =>
      log(b, i === 0 ? 'SafeSetup' : 'ExecutionSuccess'),
    ),
  }
  const request = async ({ method, params = [] }: { method: string; params?: unknown[] }) => {
    switch (method) {
      case 'eth_chainId':
        return '0x1'
      case 'eth_blockNumber':
        return toHex(state.latest)
      case 'eth_getBlockByNumber':
      case 'eth_getBlockByHash': {
        const n = params[0] === 'finalized' ? 9_500n : BigInt(params[0] as string)
        return { number: toHex(n), hash: hash(n), timestamp: toHex(1_700_000_000n + n * 12n) }
      }
      case 'eth_call':
        state.nonceBlocks.push(params[1] as string)
        return encodeFunctionResult({ abi: nonceAbi, functionName: 'nonce', result: state.nonce })
      case 'eth_getLogs': {
        if (opts.refuse) throw { code: -32000, message: '4444 pruned history unavailable' }
        const [f] = params as [{ fromBlock: Hex; toBlock: Hex }]
        return state.logs
          .filter((l) => l.block >= BigInt(f.fromBlock) && l.block <= BigInt(f.toBlock))
          .map((l) => ({
            address: SAFE,
            topics: l.topics,
            data: l.data,
            blockNumber: toHex(l.block),
            blockHash: hash(l.block),
            logIndex: '0x0',
            transactionHash: hash(l.block),
            transactionIndex: '0x2',
            removed: false,
          }))
      }
      default:
        throw { code: -32601, message: `method ${method} not found` }
    }
  }
  return { state, client: createClient({ transport: custom({ request }, { retryCount: 0 }) }) }
}

const target: HistoryTarget = { chainId: 1, safe: SAFE, version: '1.4.1', floor: 500n }
const scan = (
  client: ReturnType<typeof fakeChain>['client'],
  storage = memoryStorage(),
  more: Partial<Parameters<typeof scanHistory>[0]> = {},
) => scanHistory({ client, target, storage, onProgress: () => {}, ...more })
const names = (events: readonly { blockNumber: string; name: string }[]) =>
  events.map((e) => `${e.blockNumber}:${e.name}`)

describe('history scan (SPEC §11)', () => {
  it('scans back to the creation, with the nonce read at the latest block', async () => {
    const storage = memoryStorage()
    const { client, state } = fakeChain()
    const result = await scan(client, storage)
    expect(result).toMatchObject({ status: 'complete', executions: 4, onchainNonce: 4n })
    expect(names(result.events)).toEqual([
      '9550:ExecutionSuccess',
      '9000:ExecutionSuccess',
      '5000:ExecutionSuccess',
      '2000:ExecutionSuccess',
      '1000:SafeSetup',
    ])
    expect(state.nonceBlocks).toEqual([toHex(state.latest)])
    expect((await readHistory(target, storage)).events).toHaveLength(4)
  })

  it('is incomplete when the executions found are fewer than the nonce', async () => {
    const { client, state } = fakeChain()
    state.nonce = 5n
    const r = await scan(client)
    expect(r).toMatchObject({ status: 'incomplete', executions: 4, onchainNonce: 5n })
    expect(r.reason).toBe("Found 4 executions, but the Safe's nonce is 5.")
  })

  it('is incomplete when the floor is reached without the creation', async () => {
    const r = await scan(fakeChain().client, undefined, { target: { ...target, floor: 1_500n } })
    expect(r.status).toBe('incomplete')
    expect(r.reason).toMatch(/reached the Safe version's deploy block/)
  })

  it('is unavailable, with a readable reason, when the RPC refuses historical logs', async () => {
    const r = await scan(fakeChain({ refuse: true }).client)
    expect(r.status).toBe('unavailable')
    expect(r.reason).toMatch(/doesn't serve historical logs/)
  })
})
