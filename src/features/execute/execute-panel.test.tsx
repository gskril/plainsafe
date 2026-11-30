// Executing with a pre-validated signature gives an owner's approval, so it waits for the same
// review and typed confirmation as Sign (SPEC §3.8, §7.4). Broadcasting enough signatures doesn't.
import { renderToStaticMarkup } from 'react-dom/server'
import { type Address, getAddress, type Hex, zeroAddress } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Authenticity } from '@/core/authenticity'
import { planExecution } from '@/core/execution'
import { type SafeTx, safeTxHashes } from '@/core/safe-tx'
import type { Banner } from '@/core/safety-rules'
import type { SafeSnapshot } from '@/features/safes/load-safe'
import type { PackageSignature } from '@/schemas/package'
import { ExecutePanel } from './execute-panel'

const wallet = vi.hoisted(() => ({ address: undefined as string | undefined }))
const mutate = vi.hoisted(() => vi.fn())
const exec = vi.hoisted(() => ({
  state: { kind: 'idle' } as Record<string, unknown>,
  error: null as Error | null,
}))

vi.mock('wagmi', () => ({ useConnection: () => ({ address: wallet.address }) }))
vi.mock('@/queries/settings', () => ({ useChain: () => undefined }))
vi.mock('./use-execute', () => ({
  useExecute: () => ({ state: exec.state, isPending: false, error: exec.error, mutate }),
}))

const chainId = 1
const safeAddress = getAddress('0x5afe5afe5afe5afe5afe5afe5afe5afe5afe5afe')
const first = privateKeyToAccount(generatePrivateKey())
const second = privateKeyToAccount(generatePrivateKey())

// operation 1 to an unknown contract: the red delegatecall rule
const tx: SafeTx = {
  to: getAddress('0x00000000000000000000000000000000000c0de0'),
  value: 0n,
  data: '0x',
  operation: 1,
  safeTxGas: 0n,
  baseGas: 0n,
  gasPrice: 0n,
  gasToken: zeroAddress,
  refundReceiver: zeroAddress,
  nonce: 7n,
}
const safeTxHash = safeTxHashes(chainId, safeAddress, tx).safeTx

const delegatecall: Banner = {
  rule: 'delegatecall',
  severity: 'red',
  title: 'DELEGATECALL to an unknown contract can take over this Safe.',
  body: '',
}

function snapshot(owners: readonly Address[], threshold: bigint): SafeSnapshot {
  return {
    chainId,
    address: safeAddress,
    block: 1n,
    authenticity: { status: 'verified' } as Authenticity,
    singleton: zeroAddress,
    owners,
    threshold,
    nonce: tx.nonce,
    balance: 0n,
  }
}

async function signatureFrom(account: typeof first): Promise<PackageSignature> {
  const data: Hex = await account.sign({ hash: safeTxHash })
  return { signer: account.address, kind: 'eip712', data }
}

function render(args: {
  safe: SafeSnapshot
  signatures: readonly PackageSignature[]
  review: { pending: boolean; banners?: readonly Banner[]; typed: string }
}) {
  const html = renderToStaticMarkup(
    <ExecutePanel
      chainId={chainId}
      safe={args.safe}
      tx={tx}
      safeTxHash={safeTxHash}
      signatures={args.signatures}
      review={args.review}
    />,
  )
  const button = /<button[^>]*data-testid="execute"[^>]*>([^<]*)<\/button>/.exec(html)
  if (!button) throw new Error(`no Execute button in ${html}`)
  return {
    html,
    disabled: /\sdisabled=""/.test(button[0]),
    label: button[1],
  }
}

const unconfirmed = { pending: false, banners: [delegatecall], typed: '' }
const confirmed = { pending: false, banners: [delegatecall], typed: 'DELEGATECALL' }
const analysing = { pending: true, banners: undefined, typed: 'DELEGATECALL' }

describe('ExecutePanel gates an approval given by executing', () => {
  beforeEach(() => {
    wallet.address = undefined
    exec.state = { kind: 'idle' }
    exec.error = null
  })

  describe.each([
    {
      name: '1-of-1, unsigned',
      safe: () => snapshot([first.address], 1n),
      signatures: async () => [],
      executor: first,
    },
    {
      name: '2-of-2, the second owner supplies the last approval',
      safe: () => snapshot([first.address, second.address], 2n),
      signatures: async () => [await signatureFrom(first)],
      executor: second,
    },
  ])('$name', ({ safe, signatures, executor }) => {
    beforeEach(() => {
      wallet.address = executor.address
    })

    it('plans a pre-validated signature for the connected owner', async () => {
      const plan = planExecution({
        signatures: await signatures(),
        owners: safe().owners ?? [],
        threshold: safe().threshold ?? 0n,
        executor: executor.address,
      })
      expect(plan).toMatchObject({ kind: 'ready', prevalidatedFor: executor.address })
    })

    it('stays disabled until DELEGATECALL is typed', async () => {
      const before = render({ safe: safe(), signatures: await signatures(), review: unconfirmed })
      expect(before.disabled).toBe(true)
      expect(before.html).toContain('data-testid="execute-confirm"')

      const partial = render({
        safe: safe(),
        signatures: await signatures(),
        review: { ...unconfirmed, typed: 'delegatecall' },
      })
      expect(partial.disabled).toBe(true)

      const after = render({ safe: safe(), signatures: await signatures(), review: confirmed })
      expect(after.disabled).toBe(false)
      expect(after.label).toBe('Execute')
      expect(after.html).not.toContain('data-testid="execute-confirm"')
    })

    it('stays disabled while the analysis is pending', async () => {
      const r = render({ safe: safe(), signatures: await signatures(), review: analysing })
      expect(r.disabled).toBe(true)
      expect(r.label).toBe('Checking…')
    })

    it('stays disabled when signing is refused', async () => {
      const refused: Banner = { rule: 'unsupported-safe', severity: 'red', title: '', body: '' }
      const r = render({
        safe: safe(),
        signatures: await signatures(),
        review: { pending: false, banners: [refused], typed: '' },
      })
      expect(r.disabled).toBe(true)
    })
  })

  describe('at threshold already (no approval added)', () => {
    const safe = () => snapshot([first.address, second.address], 2n)
    const both = async () => [await signatureFrom(first), await signatureFrom(second)]

    it.each([
      ['an owner who has signed', () => first.address],
      ['a non-owner', () => privateKeyToAccount(generatePrivateKey()).address],
    ])('broadcasting as %s ignores the review gate', async (_, who) => {
      wallet.address = who()
      for (const review of [unconfirmed, analysing]) {
        const r = render({ safe: safe(), signatures: await both(), review })
        expect(r.disabled).toBe(false)
        expect(r.label).toBe('Execute')
        expect(r.html).not.toContain('data-testid="execute-confirm"')
        expect(r.html).not.toContain('provides the')
      }
    })
  })
})

describe('ExecutePanel after a send it could not confirm', () => {
  const safe = () => snapshot([first.address], 1n)
  const sent = '0x1111111111111111111111111111111111111111111111111111111111111111'
  const show = (review: typeof unconfirmed, signatures: readonly PackageSignature[] = []) =>
    renderToStaticMarkup(
      <ExecutePanel
        chainId={chainId}
        safe={safe()}
        tx={tx}
        safeTxHash={safeTxHash}
        signatures={signatures}
        review={review}
      />,
    )

  beforeEach(() => {
    wallet.address = first.address
    exec.state = { kind: 'unconfirmed', txHashes: [sent], reason: 'The receipt timed out.' }
    exec.error = null
  })

  it('says why Send again is missing until DELEGATECALL is typed', () => {
    const before = show(unconfirmed)
    expect(before).not.toContain('data-testid="execute-resend"')
    expect(before).toContain('data-testid="execute-resend-hint"')
    expect(before).toContain('DELEGATECALL')

    const after = show(confirmed)
    expect(after).toContain('data-testid="execute-resend"')
    expect(after).not.toContain('data-testid="execute-resend-hint"')
  })

  it('asks for a wallet when none is connected', async () => {
    wallet.address = undefined
    // Signed already, so anyone could send it again once connected
    const html = show(confirmed, [await signatureFrom(first)])
    expect(html).not.toContain('data-testid="execute-resend"')
    expect(html).toContain('Connect a wallet to send it again')
  })

  it("shows why a Send again failed, but doesn't repeat the unconfirmed reason", () => {
    exec.error = new Error('User rejected the request.')
    expect(show(confirmed)).toContain('data-testid="execute-retry-error"')

    exec.error = new Error('The receipt timed out.')
    expect(show(confirmed)).not.toContain('data-testid="execute-retry-error"')
  })
})
