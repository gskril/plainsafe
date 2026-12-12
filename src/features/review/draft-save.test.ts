// Saving a draft over a signature-poisoned record (issue #29): the draft path must carry the
// Safe's owners into the storage merge, which then drops the non-owner signatures.
import { type Address, zeroAddress } from 'viem'
import { describe, expect, it } from 'vitest'
import { completeTx, sendNative } from '@/core/builders'
import type { Draft } from '@/features/builder/draft'
import type { SafeSnapshot } from '@/features/safes/load-safe'
import { draftSaveInput } from './draft-save'

const SAFE: Address = '0x657ff0D4eC65D82b2bC1247b0a558bcd2f80A0f1'
const draft: Draft = {
  chainId: 11155111,
  safe: SAFE,
  tx: completeTx(sendNative('0x255C3912f91eF11bFDadd405F13144a823Da8cc5', 1n), 3n),
  description: 'Send 1 wei',
  preset: 'send',
}

describe('saving a draft (issue #29)', () => {
  it("passes the Safe's current owners through", () => {
    const owners: Address[] = [SAFE, zeroAddress]
    const snapshot: SafeSnapshot = {
      chainId: draft.chainId,
      address: SAFE,
      block: 1n,
      authenticity: { status: 'verified', version: '1.4.1', l2: false } as Extract<
        SafeSnapshot['authenticity'],
        { status: 'verified' }
      >,
      singleton: zeroAddress,
      owners,
      balance: 0n,
    }
    const input = draftSaveInput(draft, snapshot, true)
    expect(input?.owners).toEqual(owners)
    expect(input?.withSignature).toBe(true)
    expect(input?.pkg.signatures).toEqual([])
    expect(draftSaveInput(draft, undefined, true)).toBeUndefined()
  })
})
