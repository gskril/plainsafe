// The typed DELEGATECALL confirmation belongs to one transaction and one account (SPEC §3.8, §7.4).
// React reuses PackageSections across cached reviews and wallet switches, so the confirmation is
// keyed by identity and cleared when it changes. These tests run the same state transitions the
// hook does, then render Execute, Sign and Approve onchain with the result.
import { renderToStaticMarkup } from 'react-dom/server'
import { type Address, getAddress, type Hex, zeroAddress } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Authenticity } from '@/core/authenticity'
import { type SafeTx, safeTxHashes } from '@/core/safe-tx'
import type { Banner } from '@/core/safety-rules'
import { ExecutePanel } from '@/features/execute/execute-panel'
import type { SafeSnapshot } from '@/features/safes/load-safe'
import type { PackageSignature } from '@/schemas/package'
import {
  type Confirmation,
  confirmationFor,
  confirmationIdentity,
  SignButton,
} from './sign-actions'

const wallet = vi.hoisted(() => ({ address: undefined as string | undefined }))

vi.mock('wagmi', () => ({ useConnection: () => ({ address: wallet.address }) }))
vi.mock('@/queries/settings', () => ({ useChain: () => undefined }))
vi.mock('@/features/execute/use-execute', () => ({
  useExecute: () => ({ state: { kind: 'idle' }, isPending: false, error: null, mutate: vi.fn() }),
}))

const chainId = 1
const safeAddress = getAddress('0x5afe5afe5afe5afe5afe5afe5afe5afe5afe5afe')
const [a, b, c] = [0, 1, 2].map(() => privateKeyToAccount(generatePrivateKey())) as [
  ReturnType<typeof privateKeyToAccount>,
  ReturnType<typeof privateKeyToAccount>,
  ReturnType<typeof privateKeyToAccount>,
]

// Two delegatecalls to unknown contracts at the same, current nonce
const delegatecallTo = (to: Address): SafeTx => ({
  to,
  value: 0n,
  data: '0x',
  operation: 1,
  safeTxGas: 0n,
  baseGas: 0n,
  gasPrice: 0n,
  gasToken: zeroAddress,
  refundReceiver: zeroAddress,
  nonce: 7n,
})
const tx1 = delegatecallTo(getAddress('0x00000000000000000000000000000000000c0de1'))
const tx2 = delegatecallTo(getAddress('0x00000000000000000000000000000000000c0de2'))
const hash = (tx: SafeTx) => safeTxHashes(chainId, safeAddress, tx).safeTx

const banners: Banner[] = [
  { rule: 'delegatecall', severity: 'red', title: 'DELEGATECALL', body: '' },
]

function snapshot(owners: readonly Address[], threshold: bigint): SafeSnapshot {
  return {
    chainId,
    address: safeAddress,
    block: 1n,
    authenticity: { status: 'verified' } as Authenticity,
    singleton: zeroAddress,
    owners,
    threshold,
    nonce: 7n,
    balance: 0n,
  }
}

const identity = (tx: SafeTx, account: string) =>
  confirmationIdentity({ chainId, safe: safeAddress, safeTxHash: hash(tx), account })

/** What the hook does on each render, then on typing. */
const render = (state: Confirmation, id: string) => confirmationFor(state, id)
const type = (id: string, typed: string): Confirmation => ({ identity: id, typed })

function button(html: string, testId: string) {
  const m = new RegExp(`<button[^>]*data-testid="${testId}"[^>]*>`).exec(html)
  if (!m) throw new Error(`no ${testId} in ${html}`)
  return { disabled: /\sdisabled=""/.test(m[0]) }
}

/** Execute, Sign and Approve onchain for `tx`, as the connected account sees them. */
function controls(args: {
  safe: SafeSnapshot
  tx: SafeTx
  signatures: readonly PackageSignature[]
  typed: string
}) {
  const review = { pending: false, banners, typed: args.typed }
  const execute = renderToStaticMarkup(
    <ExecutePanel
      chainId={chainId}
      safe={args.safe}
      tx={args.tx}
      safeTxHash={hash(args.tx)}
      signatures={args.signatures}
      review={review}
    />,
  )
  const sign = renderToStaticMarkup(
    <SignButton
      safe={args.safe}
      banners={banners}
      pending={false}
      simulationFailed={false}
      nonce={args.tx.nonce}
      signers={args.signatures.map((s) => s.signer)}
      onSign={() => {}}
      busy={false}
      error={null}
      onApprove={() => {}}
      typed={args.typed}
      onTypedChange={() => {}}
    />,
  )
  return {
    execute: button(execute, 'execute'),
    sign: button(sign, 'main-action'),
    approve: button(sign, 'approve-onchain'),
  }
}

describe('the typed confirmation', () => {
  beforeEach(() => {
    wallet.address = undefined
  })

  it('survives re-renders for the same transaction and account', () => {
    const id = identity(tx1, a.address)
    const typed = type(id, 'DELEGATECALL')
    expect(render(typed, id)).toBe(typed)
    // Address case doesn't change the identity
    expect(render(typed, identity(tx1, a.address.toLowerCase()))).toBe(typed)
  })

  it('is cleared when navigating straight to another cached review', () => {
    wallet.address = a.address
    const safe = snapshot([a.address], 1n)
    let state = render({ identity: '', typed: '' }, identity(tx1, a.address))
    state = type(state.identity, 'DELEGATECALL')
    expect(controls({ safe, tx: tx1, signatures: [], typed: state.typed })).toEqual({
      execute: { disabled: false },
      sign: { disabled: false },
      approve: { disabled: false },
    })

    // Same PackageSections, new route: the state is still the first transaction's
    state = render(state, identity(tx2, a.address))
    expect(state.typed).toBe('')
    expect(controls({ safe, tx: tx2, signatures: [], typed: state.typed })).toEqual({
      execute: { disabled: true },
      sign: { disabled: true },
      approve: { disabled: true },
    })

    // And going back doesn't bring the old confirmation back
    expect(render(state, identity(tx1, a.address)).typed).toBe('')
  })

  it('is cleared when the connected account changes', async () => {
    const safe = snapshot([a.address, b.address, c.address], 2n)
    const data: Hex = await a.sign({ hash: hash(tx1) })
    const signatures: PackageSignature[] = [{ signer: a.address, kind: 'eip712', data }]

    wallet.address = b.address
    let state = render({ identity: '', typed: '' }, identity(tx1, b.address))
    state = type(state.identity, 'DELEGATECALL')
    expect(controls({ safe, tx: tx1, signatures, typed: state.typed })).toEqual({
      execute: { disabled: false },
      sign: { disabled: false },
      approve: { disabled: false },
    })

    // Switch the wallet to the other unsigned owner
    wallet.address = c.address
    state = render(state, identity(tx1, c.address))
    expect(state.typed).toBe('')
    expect(controls({ safe, tx: tx1, signatures, typed: state.typed })).toEqual({
      execute: { disabled: true },
      sign: { disabled: true },
      approve: { disabled: true },
    })
  })
})
