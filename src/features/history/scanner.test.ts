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
/** A block's timestamp on the fake chain. */
const timeOf = (block: bigint) => 1_700_000_000n + block * 12n
const hash = (n: number | bigint) => pad(toHex(n), { size: 32 })

interface FakeLog {
  block: bigint
  logIndex: number
  topics: Hex[]
  data: Hex
}

const execution = (block: bigint, n: number): FakeLog => ({
  block,
  logIndex: 0,
  topics: encodeEventTopics({
    abi: safeEventsV141,
    eventName: 'ExecutionSuccess',
    args: { txHash: hash(n) },
  }) as Hex[],
  data: encodeAbiParameters([{ type: 'uint256' }], [0n]),
})
const setupLog = (block: bigint): FakeLog => ({
  block,
  logIndex: 1,
  topics: encodeEventTopics({
    abi: safeEventsV141,
    eventName: 'SafeSetup',
    args: { initiator: SAFE },
  }) as Hex[],
  data: encodeAbiParameters(
    [{ type: 'address[]' }, { type: 'uint256' }, { type: 'address' }, { type: 'address' }],
    [[SAFE], 1n, zeroAddress, zeroAddress],
  ),
})

const nonceAbi = parseAbi(['function nonce() view returns (uint256)'])

/**
 * A chain with a Safe created at block 1000, behind a viem client whose RPC refuses getLogs
 * ranges over 3,000 blocks.
 */
function fakeChain(opts: { refuse?: boolean } = {}) {
  const state = {
    latest: 9_600n,
    finalized: 9_500n,
    nonce: 4n,
    logs: [
      setupLog(1_000n),
      execution(2_000n, 1),
      execution(5_000n, 2),
      execution(9_000n, 3),
      execution(9_550n, 4),
    ],
    ranges: [] as [bigint, bigint][],
    /** The block each nonce read was made at. */
    nonceBlocks: [] as string[],
  }
  const block = (n: bigint) => ({
    number: toHex(n),
    hash: hash(n),
    parentHash: hash(n - 1n),
    timestamp: toHex(timeOf(n)),
    nonce: '0x0000000000000000',
    sha3Uncles: hash(0),
    logsBloom: pad('0x0', { size: 256 }),
    transactionsRoot: hash(0),
    stateRoot: hash(0),
    receiptsRoot: hash(0),
    miner: zeroAddress,
    difficulty: '0x0',
    totalDifficulty: '0x0',
    extraData: '0x',
    size: '0x0',
    gasLimit: '0x0',
    gasUsed: '0x0',
    transactions: [],
    uncles: [],
  })
  const request = async ({ method, params = [] }: { method: string; params?: unknown[] }) => {
    switch (method) {
      case 'eth_blockNumber':
        return toHex(state.latest)
      case 'eth_getBlockByNumber': {
        const tag = params[0] as string
        if (tag === 'finalized') return block(state.finalized)
        if (tag === 'latest') return block(state.latest)
        return block(BigInt(tag))
      }
      case 'eth_call':
        state.nonceBlocks.push(params[1] as string)
        return encodeFunctionResult({ abi: nonceAbi, functionName: 'nonce', result: state.nonce })
      case 'eth_getLogs': {
        const [f] = params as [{ fromBlock: Hex; toBlock: Hex }]
        const from = BigInt(f.fromBlock)
        const to = BigInt(f.toBlock)
        state.ranges.push([from, to])
        if (opts.refuse) throw { code: -32000, message: '4444 pruned history unavailable' }
        if (to - from + 1n > 3_000n)
          throw { code: -32602, message: 'query exceeds max block range 3000' }
        return state.logs
          .filter((l) => l.block >= from && l.block <= to)
          .map((l) => ({
            address: SAFE,
            topics: l.topics,
            data: l.data,
            blockNumber: toHex(l.block),
            blockHash: hash(l.block),
            logIndex: toHex(l.logIndex),
            transactionHash: hash(l.block * 1000n + BigInt(l.logIndex)),
            transactionIndex: '0x2',
            removed: false,
          }))
      }
      default:
        throw { code: -32601, message: `method ${method} not found` }
    }
  }
  const client = createClient({ transport: custom({ request }, { retryCount: 0 }) })
  return { state, client }
}

const setup = () => ({ storage: memoryStorage() })

const target: HistoryTarget = { chainId: 1, safe: SAFE, version: '1.4.1', floor: 500n }
const ignore = () => {}
// No cross-test locking: each test has its own storage
const scan = (
  client: ReturnType<typeof fakeChain>['client'],
  storage: ReturnType<typeof memoryStorage>,
  more: Partial<Parameters<typeof scanHistory>[0]> = {},
) => scanHistory({ client, target, storage, onProgress: ignore, locks: null, ...more })
const names = (events: readonly { blockNumber: string; name: string }[]) =>
  events.map((e) => `${e.blockNumber}:${e.name}`)

describe('history scan (SPEC §11)', () => {
  it('scans back to the creation and stops there, with the tip window unsaved', async () => {
    const { storage } = setup()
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
    // The tip window (above the finalized block) isn't stored
    const saved = await readHistory(target, storage)
    expect(names(saved.events)).not.toContain('9550:ExecutionSuccess')
    expect(saved.events).toHaveLength(4)
    // Every accepted range was at most 3,000 blocks, and the scan stopped at the creation:
    // nothing wholly below block 1,000 was read
    expect(state.ranges.every(([f, t]) => t >= f)).toBe(true)
    expect(state.ranges.some(([, t]) => t < 1_000n)).toBe(false)
  })

  it('is incomplete when the executions found are fewer than the nonce', async () => {
    const { storage } = setup()
    const { client, state } = fakeChain()
    state.nonce = 5n
    const r = await scan(client, storage)
    expect(r).toMatchObject({ status: 'incomplete', executions: 4, onchainNonce: 5n })
    expect(r.reason).toBe("Found 4 executions, but the Safe's nonce is 5.")
  })

  it("reads the nonce at the scan's latest block, so both count the same executions", async () => {
    const { storage } = setup()
    const { client, state } = fakeChain()
    await scan(client, storage)
    expect(state.nonceBlocks).toEqual([toHex(state.latest)])
  })

  it('is incomplete when the floor is reached without the creation', async () => {
    const { storage } = setup()
    const { client } = fakeChain()
    const r = await scan(client, storage, { target: { ...target, floor: 1_500n } })
    expect(r.status).toBe('incomplete')
    expect(r.reason).toMatch(/reached the Safe version's deploy block/)
  })

  it('is unavailable, with a readable reason, when the RPC refuses historical logs', async () => {
    const { storage } = setup()
    const { client } = fakeChain({ refuse: true })
    const r = await scan(client, storage)
    expect(r.status).toBe('unavailable')
    expect(r.reason).toMatch(/doesn't serve historical logs/)
  })
})
