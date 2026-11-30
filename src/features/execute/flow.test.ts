import type { Hex } from 'viem'
import { describe, expect, it, vi } from 'vitest'
import { keyedStore } from '@/lib/keyed-store'
import { type ExecState, type ExecutionSteps, runExecution } from './flow'

const H1 = `0x${'11'.repeat(32)}` as Hex
const H2 = `0x${'22'.repeat(32)}` as Hex
const KEY = 'k'

type Steps = ExecutionSteps<string>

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
    waitForReceipt: vi.fn<Steps['waitForReceipt']>(async () => ({
      status: 'success',
      logs: ['ok'],
    })),
    outcome: vi.fn<Steps['outcome']>((logs) => (logs[0] === 'ok' ? 'executed' : undefined)),
    record: vi.fn<Steps['record']>(async () => undefined),
    describeError: (e: unknown) => (e as Error).message,
  }
  return { store, seen, steps, go: (resend = false) => runExecution(store, KEY, steps, { resend }) }
}

describe('runExecution (SPEC §3.8)', () => {
  it('walks idle → estimating → wallet → pending → done and records the result', async () => {
    const t = setup()
    await expect(t.go()).resolves.toEqual({ hash: H1, outcome: 'executed' })
    expect(t.seen).toEqual(['estimating', 'wallet', 'pending', 'done'])
    expect(t.steps.record).toHaveBeenCalledWith({ status: 'executed', txHash: H1 })
  })

  it('returns to idle when nothing was sent', async () => {
    const t = setup()
    t.steps.send.mockRejectedValue(new Error('rejected'))
    await expect(t.go()).rejects.toThrow('rejected')
    expect(t.store.get(KEY)).toEqual({ kind: 'idle' })
  })

  it('keeps the hash when the receipt cannot be read, and resumes without sending again', async () => {
    const t = setup()
    t.steps.waitForReceipt.mockRejectedValueOnce(new Error('timeout'))
    await expect(t.go()).rejects.toThrow('timeout')
    expect(t.store.get(KEY)).toEqual({ kind: 'unconfirmed', txHash: H1, reason: 'timeout' })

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
    const t = setup()
    t.steps.waitForReceipt.mockRejectedValueOnce(new Error('timeout'))
    await expect(t.go()).rejects.toThrow()
    t.steps.send.mockResolvedValueOnce(H2)
    await expect(t.go(true)).resolves.toEqual({ hash: H2, outcome: 'executed' })
  })

  it('goes back to the unconfirmed transaction when a resend is not sent', async () => {
    const t = setup()
    t.steps.waitForReceipt.mockRejectedValueOnce(new Error('timeout'))
    await expect(t.go()).rejects.toThrow()
    t.steps.send.mockRejectedValueOnce(new Error('GS026'))
    await expect(t.go(true)).rejects.toThrow('GS026')
    expect(t.store.get(KEY)).toEqual({ kind: 'unconfirmed', txHash: H1, reason: 'timeout' })
  })

  it('allows a new attempt after a revert, or a receipt without this execution', async () => {
    const reverted = setup()
    reverted.steps.waitForReceipt.mockResolvedValue({ status: 'reverted', logs: [] })
    await expect(reverted.go()).rejects.toThrow('reverted')
    expect(reverted.store.get(KEY)).toEqual({ kind: 'idle' })

    const other = setup()
    other.steps.waitForReceipt.mockResolvedValue({ status: 'success', logs: ['other'] })
    await expect(other.go()).rejects.toThrow("didn't execute")
    expect(other.store.get(KEY)).toEqual({ kind: 'idle' })
    expect(other.steps.record).not.toHaveBeenCalled()
  })

  it('refuses to start while a run is in progress', async () => {
    let release: (h: Hex) => void = () => undefined
    const t = setup()
    t.steps.send.mockImplementation(
      () =>
        new Promise<Hex>((r) => {
          release = r
        }),
    )
    const first = t.go()
    t.store.set(KEY, { kind: 'wallet' })
    await expect(t.go()).rejects.toThrow('already being executed')
    release(H1)
    await first
    expect(t.steps.send).toHaveBeenCalledTimes(1)
  })
})
