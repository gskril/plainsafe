// creationVersion (SPEC §3.14): a new Safe gets the newest version whose official contracts are
// all on the chain, by code hash.
import { Effect, Layer } from 'effect'
import type { Address, Hex, PublicClient } from 'viem'
import { describe, expect, it, vi } from 'vitest'
import { CREATE_VERSIONS, type CreateVersion, creationContracts } from '@/core/create-safe'
import { Rpc } from '@/effect/rpc'
import type { ChainSettings } from '@/schemas/settings'
import { creationVersion } from './create-program'

// Loading a Safe pulls in code that installs the network guard; nothing here fetches
vi.mock('@/netguard', () => ({ netguard: {} }))

// Stand-in bytecode for each official contract: keccak256 of it is that contract's code hash, so
// the test needn't carry real bytecode. Anything else is hashed as usual.
const fake = vi.hoisted(() => new Map<string, string>())
vi.mock('viem', async (importOriginal) => {
  const viem = await importOriginal<typeof import('viem')>()
  return {
    ...viem,
    keccak256: ((value: Hex) => fake.get(value) ?? viem.keccak256(value)) as typeof viem.keccak256,
  }
})

const CHAIN = 8453
const official = (version: CreateVersion) => {
  const { factory, singleton, fallbackHandler } = creationContracts(CHAIN, version)
  return [factory, singleton, fallbackHandler]
}
let n = 0
const code = new Map<string, Hex>()
for (const v of CREATE_VERSIONS)
  for (const c of official(v)) {
    const bytecode = `0x${(++n).toString(16).padStart(2, '0')}` as Hex
    fake.set(bytecode, c.codeHash.toLowerCase())
    code.set(c.address.toLowerCase(), bytecode)
  }

/** A chain where only `deployed` (contract addresses) have their official code. */
const versionOn = (deployed: readonly Address[], tampered: readonly Address[] = []) => {
  const getCode = async ({ address }: { address: Address }) => {
    const a = address.toLowerCase()
    if (tampered.some((t) => t.toLowerCase() === a)) return '0xfe' as Hex
    return deployed.some((d) => d.toLowerCase() === a) ? code.get(a) : undefined
  }
  const settings = {
    id: CHAIN,
    name: 'Base',
    rpc: { _tag: 'url', url: 'https://rpc.test' },
  } as unknown as ChainSettings
  return Effect.runPromise(
    creationVersion(CHAIN).pipe(
      Effect.provide(
        Layer.succeed(Rpc, {
          chain: () => Effect.succeed(settings),
          client: () => Effect.succeed({ getCode } as unknown as PublicClient),
        }),
      ),
    ),
  )
}

const addresses = (v: CreateVersion) => official(v).map((c) => c.address)

describe('which version a new Safe gets (SPEC §3.14)', () => {
  it('is v1.5.0 where its official contracts are deployed', async () => {
    expect(await versionOn([...addresses('1.5.0'), ...addresses('1.4.1')])).toBe('1.5.0')
    expect(await versionOn(addresses('1.5.0'))).toBe('1.5.0')
  })

  it('falls back to v1.4.1 where any v1.5.0 contract is missing or not official', async () => {
    const [factory, ...rest] = addresses('1.5.0')
    expect(await versionOn([...rest, ...addresses('1.4.1')])).toBe('1.4.1')
    expect(
      await versionOn([...addresses('1.5.0'), ...addresses('1.4.1')], [factory as Address]),
    ).toBe('1.4.1')
  })

  it('is v1.4.1 when neither is deployed, so the review can say what is missing', async () => {
    expect(await versionOn([])).toBe('1.4.1')
  })
})
