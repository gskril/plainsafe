// The create-Safe form is locked while a creation runs and while a sent one is unconfirmed:
// editing changes the predicted address and would lose the Check again for what was sent
// (SPEC §3.14). Check again and Send again still run from `unconfirmed`.
import { describe, expect, it, vi } from 'vitest'
import { type CreateState, isCreating, locksForm } from './use-create-safe'

vi.mock('wagmi', () => ({ useSendTransaction: () => ({}) }))
vi.mock('@/effect/run', () => ({ run: vi.fn() }))
vi.mock('@/features/execute/program', () => ({ waitForReceipt: vi.fn() }))
vi.mock('@/wallet/use-account-on', () => ({ useAccountOn: () => vi.fn() }))
vi.mock('./create-program', () => ({}))
vi.mock('./store', () => ({}))

const txHash = `0x${'11'.repeat(32)}` as const
const states: CreateState[] = [
  { step: 'idle' },
  { step: 'checking' },
  { step: 'wallet' },
  { step: 'pending', txHash },
  { step: 'unconfirmed', txHash },
  { step: 'verifying', txHash },
  { step: 'done', txHash },
]

describe('create-Safe states', () => {
  it.each(states)('$step', (s) => {
    const running = ['checking', 'wallet', 'pending', 'verifying'].includes(s.step)
    expect(isCreating(s)).toBe(running)
    expect(locksForm(s)).toBe(running || s.step === 'unconfirmed')
  })
})
