// A batch call whose target couldn't be inspected can't be checked, so the batch isn't decoded
// (and the review can't finish) until it is, rather than showing it with its warnings missing.
import type { UseQueryResult } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { getAddress, zeroAddress } from 'viem'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { deployments } from '@/core/deployments'
import { encodeMultiSend } from '@/core/multisend'
import type { SafeTx } from '@/core/safe-tx'
import type { ContractInspection } from '@/features/abi/inspect'
import { type InspectionFailure, useDecodedCall } from './analysis'

const inner = vi.hoisted(() => ({ results: [] as unknown[] }))

vi.mock('@tanstack/react-query', async (original) => ({
  ...(await original<typeof import('@tanstack/react-query')>()),
  useQueries: ({ combine }: { combine: (r: unknown[]) => unknown }) => combine(inner.results),
}))
const multiSend = deployments.multiSendCallOnly.find((m) => m.version === '1.4.1')
if (!multiSend) throw new Error('no MultiSendCallOnly 1.4.1 in the bundled deployments')
vi.mock('@/queries/contracts', () => ({
  inspectQuery: () => ({}),
  useInspect: () => ({
    isError: false,
    data: {
      address: multiSend.address,
      hasCode: true,
      codeHash: multiSend.codeHash,
      implementation: multiSend.address,
      isProxy: false,
      selectors: [],
    } satisfies ContractInspection,
  }),
  useSavedAbi: () => ({}),
  useSourcifyAbi: () => ({ status: 'success' }),
  useSignatureLookup: () => ({}),
}))
vi.mock('@/queries/safes', () => ({ useSafe: () => ({}) }))
vi.mock('@/queries/settings', () => ({
  useLoadedSettings: () => ({ capabilities: { sourcify: false } }),
}))

const safe = getAddress('0x5afe5afe5afe5afe5afe5afe5afe5afe5afe5afe')
const target = getAddress('0x00000000000000000000000000000000000c0de0')
const tx: SafeTx = {
  to: multiSend.address,
  value: 0n,
  data: encodeMultiSend([{ operation: 0, to: target, value: 0n, data: '0xa9059cbb' }]),
  operation: 1,
  safeTxGas: 0n,
  baseGas: 0n,
  gasPrice: 0n,
  gasToken: zeroAddress,
  refundReceiver: zeroAddress,
  nonce: 0n,
}

const query = (r: Partial<UseQueryResult<ContractInspection>>) =>
  ({ isPending: false, isError: false, refetch: vi.fn(), ...r }) as unknown

function decode() {
  let out: ReturnType<typeof useDecodedCall> | undefined
  function Probe() {
    out = useDecodedCall(1, safe, tx)
    return null
  }
  renderToStaticMarkup(<Probe />)
  if (!out) throw new Error('not rendered')
  return out
}

describe('useDecodedCall with a batch', () => {
  beforeEach(() => {
    inner.results = []
  })

  it('decodes the batch once every call target is inspected', () => {
    inner.results = [
      query({
        data: {
          address: target,
          hasCode: true,
          implementation: target,
          isProxy: false,
          selectors: ['0xa9059cbb'],
        },
      }),
    ]
    const r = decode()
    expect(r.decoded?.kind).toBe('batch')
    expect(r.innerFailures).toEqual([])
  })

  it("doesn't decode it while a call target couldn't be inspected, and names that target", () => {
    const error = new Error('RPC request failed')
    const refetch = vi.fn()
    inner.results = [query({ isError: true, error: error as never, refetch: refetch as never })]
    const r = decode()
    expect(r.decoded).toBeUndefined()
    expect(r.innerFailures).toEqual([{ address: target, error }] satisfies InspectionFailure[])

    r.retryInspection()
    expect(refetch).toHaveBeenCalledOnce()
  })
})
