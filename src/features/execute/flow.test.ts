import type { Hex } from 'viem'
import { describe, expect, it, vi } from 'vitest'
import { keyedStore } from '@/lib/keyed-store'
import { type ExecState, type ExecutionSteps, runExecution } from './flow'

const H1 = `0x${'11'.repeat(32)}` as Hex
const H2 = `0x${'22'.repeat(32)}` as Hex
const KEY = 'k'

type Steps = ExecutionSteps<string>

const executed = (transactionHash: Hex) =>
  ({ status: 'success', transactionHash, logs: ['ok'] }) as const
const reverted = (transactionHash: Hex) =>
  ({ status: 'reverted', transactionHash, logs: [] }) as const

function setup() {
  const store = keyedStore<ExecState>({ kind: 'idle' })
  const seen: string[] = []
  store.subscribe(() => seen.push(store.get(KEY).kind))
  const steps = {
    send: vi.fn<Steps['send']>(async (onStep) => {
      onStep('estimating')
      onStep('wallet')
      return H1
    }),
    waitForReceipt: vi.fn<Steps['waitForReceipt']>(async (hash) => executed(hash)),
    outcome: vi.fn<Steps['outcome']>((logs) => (logs[0] === 'ok' ? 'executed' : undefined)),
    record: vi.fn<Steps['record']>(async () => undefined),
    describeError: (e: unknown) => (e as Error).message,
  }
  return { store, seen, steps, go: (resend = false) => runExecution(store, KEY, steps, { resend }) }
}

/** A first run whose receipt couldn't be read, leaving H1 unconfirmed. */
async function unconfirmed() {
  const t = setup()
  t.steps.waitForReceipt.mockRejectedValueOnce(new Error('timeout'))
  await expect(t.go()).rejects.toThrow('timeout')
  return t
}

describe('runExecution (SPEC §3.8)', () => {
  it('walks idle → estimating → wallet → pending → done and records the result', async () => {
    const t = setup()
    await expect(t.go()).resolves.toEqual({ hash: H1, outcome: 'executed' })
    expect(t.seen).toEqual(['estimating', 'estimating', 'wallet', 'pending', 'done'])
    expect(t.steps.record).toHaveBeenCalledWith({ status: 'executed', txHash: H1 })
  })

  it('returns to idle when nothing was sent', async () => {
    const t = setup()
    t.steps.send.mockRejectedValue(new Error('rejected'))
    await expect(t.go()).rejects.toThrow('rejected')
    expect(t.store.get(KEY)).toEqual({ kind: 'idle' })
  })

  it('keeps the hash when the receipt cannot be read, and resumes without sending again', async () => {
    const t = await unconfirmed()
    expect(t.store.get(KEY)).toEqual({ kind: 'unconfirmed', txHashes: [H1], reason: 'timeout' })

    await expect(t.go()).resolves.toEqual({ hash: H1, outcome: 'executed' })
    expect(t.steps.send).toHaveBeenCalledTimes(1)
    expect(t.steps.waitForReceipt).toHaveBeenLastCalledWith(H1)
  })

  it('stays unconfirmed when the result cannot be stored, then stores it on the next run', async () => {
    const t = setup()
    t.steps.record.mockRejectedValueOnce(new Error('storage'))
    await expect(t.go()).rejects.toThrow('storage')
    expect(t.store.get(KEY).kind).toBe('unconfirmed')
    await t.go()
    expect(t.steps.send).toHaveBeenCalledTimes(1)
    expect(t.store.get(KEY)).toEqual({ kind: 'done', txHash: H1, outcome: 'executed' })
  })

  it('sends a new transaction only when asked to resend', async () => {
    const t = await unconfirmed()
    t.steps.send.mockResolvedValueOnce(H2)
    await t.go(true)
    expect(t.steps.send).toHaveBeenCalledTimes(2)
    expect(t.steps.waitForReceipt).toHaveBeenCalledWith(H2)
  })

  it('goes back to the unconfirmed transaction when a resend is not sent', async () => {
    const t = await unconfirmed()
    t.steps.send.mockRejectedValueOnce(new Error('GS026'))
    await expect(t.go(true)).rejects.toThrow('GS026')
    expect(t.store.get(KEY)).toEqual({ kind: 'unconfirmed', txHashes: [H1], reason: 'timeout' })
  })

  it('allows a new attempt after a revert, or a receipt without this execution', async () => {
    const failed = setup()
    failed.steps.waitForReceipt.mockResolvedValue(reverted(H1))
    await expect(failed.go()).rejects.toThrow('reverted')
    expect(failed.store.get(KEY)).toEqual({ kind: 'idle' })

    const other = setup()
    other.steps.waitForReceipt.mockResolvedValue({ ...executed(H1), logs: ['other'] })
    await expect(other.go()).rejects.toThrow("didn't execute")
    expect(other.store.get(KEY)).toEqual({ kind: 'idle' })
    expect(other.steps.record).not.toHaveBeenCalled()
  })

  it('is busy before the wallet step resolves, so a second run cannot also send', async () => {
    let release: (h: Hex) => void = () => undefined
    const t = setup()
    t.steps.send.mockImplementation(
      () =>
        new Promise<Hex>((r) => {
          release = r
        }),
    )
    const first = t.go()
    // No step has been reported yet: the wallet is still switching chains
    expect(t.store.get(KEY).kind).toBe('estimating')
    await expect(t.go()).rejects.toThrow('already being executed')
    release(H1)
    await first
    expect(t.steps.send).toHaveBeenCalledTimes(1)
  })

  it('keeps watching the first transaction after a resend', async () => {
    const t = await unconfirmed()
    t.steps.send.mockResolvedValueOnce(H2)
    // The first one executes after all; the second reverts
    t.steps.waitForReceipt.mockImplementation(async (hash) =>
      hash === H1 ? executed(hash) : reverted(hash),
    )
    await expect(t.go(true)).resolves.toEqual({ hash: H1, outcome: 'executed' })
    expect(t.steps.record).toHaveBeenCalledWith({ status: 'executed', txHash: H1 })
  })

  it('keeps only the hashes whose receipt could not be read', async () => {
    const t = await unconfirmed()
    t.steps.send.mockResolvedValueOnce(H2)
    t.steps.waitForReceipt.mockImplementation(async (hash) => {
      if (hash === H1) throw new Error('timeout')
      return reverted(hash)
    })
    await expect(t.go(true)).rejects.toThrow('timeout')
    // H2 is settled (reverted); only H1 still needs its receipt
    expect(t.store.get(KEY)).toEqual({ kind: 'unconfirmed', txHashes: [H1], reason: 'timeout' })
  })

  it('records the hash that was mined when the wallet replaced the transaction', async () => {
    const t = setup()
    t.steps.waitForReceipt.mockResolvedValue(executed(H2))
    t.steps.record.mockRejectedValueOnce(new Error('storage'))
    await expect(t.go()).rejects.toThrow('storage')
    expect(t.store.get(KEY)).toEqual({ kind: 'unconfirmed', txHashes: [H2], reason: 'storage' })
    await expect(t.go()).resolves.toEqual({ hash: H2, outcome: 'executed' })
    expect(t.steps.waitForReceipt).toHaveBeenLastCalledWith(H2)
  })

  it('settles once every attempt is mined, even if a replaced hash can no longer be read', async () => {
    const t = await unconfirmed()
    t.steps.send.mockResolvedValueOnce(H2)
    // H1 was replaced and its replacement reverted; H2's receipt can't be read yet
    t.steps.waitForReceipt.mockImplementation(async (hash) => {
      if (hash === H2) throw new Error('timeout')
      return reverted(`0x${'33'.repeat(32)}`)
    })
    await expect(t.go(true)).rejects.toThrow('timeout')
    expect(t.store.get(KEY)).toEqual({ kind: 'unconfirmed', txHashes: [H2], reason: 'timeout' })
    // Later H2 is readable, and the replaced H1 no longer is: it isn't asked for again
    t.steps.waitForReceipt.mockImplementation(async (hash) => {
      if (hash === H1) throw new Error('timeout')
      return executed(hash)
    })
    await expect(t.go()).resolves.toEqual({ hash: H2, outcome: 'executed' })
  })
})
