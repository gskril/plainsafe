import { whatsabi } from '@shazow/whatsabi'
import { type Address, getAddress, type Hex, keccak256, pad, toFunctionSelector, toHex } from 'viem'
import { describe, expect, it } from 'vitest'
import { deployments } from '@/core/deployments'
import {
  followProxyChain,
  isTooManyReads,
  MAX_INSPECTION_READS,
  MAX_PROXY_HOPS,
  TooManyReads,
} from './proxy-chain'
import {
  ensCloneCode,
  userRegistryImplCode,
  verifiableFactoryProxyCode,
} from './proxy-chain.fixtures'
import { selectorsOf } from './selectors'
import {
  multiSendCallOnly141Code,
  proxyFactory141Code,
  safeProxy130Code,
} from './selectors.fixtures'

const FACTORY: Address = '0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67'
const SAFE: Address = '0xeE9eeaAB0Bb7D9B969D701f6f8212609EDeA252E'
const SINGLETON: Address = '0x9641d764fc13c8B624c04430C7356C1C7C8102e2'
const ENS_CLONE: Address = '0x2A74935E26bF2a46805b2417E27688B77623Dd4b'
const VERIFIABLE_PROXY: Address = '0x8E77da0dAb32EfCc1C75e0Bd0e17680EBe0b1414'
const USER_REGISTRY_IMPL: Address = '0xFAA23592ACA10A6d8875b18eA86954e8EB6d8d72'
const EIP1967_IMPL: Hex = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc'

/** EIP-1167 minimal proxy runtime code delegating to `to`. */
const eip1167 = (to: Address): Hex =>
  `0x363d3d373d3d3d363d73${to.slice(2).toLowerCase()}5af43d82803e903d91602b57fd5bf3`

type Storage = Record<string, Record<string, Hex>>

/** An RPC over fixed code and storage (address → slot → word), the way whatsabi reads a chain. */
const chainOf = (code: Record<string, Hex>, storage: Storage = {}) =>
  whatsabi.providers.CompatibleProvider({
    request: async ({ method, params }: { method: string; params: readonly string[] }) => {
      const address = (params[0] ?? '').toLowerCase()
      if (method === 'eth_getCode') return code[address] ?? '0x'
      if (method === 'eth_getStorageAt') {
        const slot = pad(toHex(BigInt(params[1] ?? '0x0')))
        return storage[address]?.[slot] ?? pad('0x0')
      }
      throw new Error(`unexpected ${method}`)
    },
  })

const lower = <T>(r: Record<string, T>) =>
  Object.fromEntries(Object.entries(r).map(([a, v]) => [a.toLowerCase(), v]))

/** What inspectContract does with whatsabi (SPEC §7.3), minus the RPC plumbing. */
async function inspect(chain: Record<string, Hex>, storage: Storage, to: Address) {
  const r = await followProxyChain(chainOf(lower(chain), lower(storage)), to)
  return { ...r, isProxy: r.implementation !== to }
}

/** Slot 0 holding `implementation`, as a Safe proxy keeps its singleton. */
const slot0 = (implementation: Address) => ({ [pad('0x0')]: pad(implementation) })

const factorySelectors = [
  'createProxyWithNonce(address,bytes,uint256)',
  'getChainId()',
  'proxyCreationCode()',
  'createProxyWithCallback(address,bytes,uint256,address)',
  'createChainSpecificProxyWithNonce(address,bytes,uint256)',
]
  .map((s) => toFunctionSelector(`function ${s}`))
  .sort()

describe('selectors after following proxies', () => {
  it('uses fixtures with the code hashes in the bundled safe-deployments table', () => {
    const hashes = (list: readonly { codeHash: Hex }[]) => list.map((c) => c.codeHash)
    expect(hashes(deployments.proxyFactories)).toContain(keccak256(proxyFactory141Code))
    expect(hashes(deployments.proxies)).toContain(keccak256(safeProxy130Code))
    expect(hashes(deployments.multiSendCallOnly)).toContain(keccak256(multiSendCallOnly141Code))
  })

  it("reads the Safe ProxyFactory's own jump table when whatsabi mistakes it for a proxy", async () => {
    // whatsabi 0.29 sees the embedded GnosisSafeProxy but can't follow it (slot 0 is empty)
    const r = await inspect({ [FACTORY]: proxyFactory141Code }, {}, FACTORY)
    expect(r.path).toEqual([FACTORY])
    expect(r.implementation).toBe(FACTORY)
    expect(r.isProxy).toBe(false)
    expect(r.selectors).toEqual(factorySelectors)
    expect(r.selectors).toContain('0x1688f0b9') // createProxyWithNonce
  })

  it("follows a Safe proxy to its singleton and keeps whatsabi's selectors", async () => {
    const r = await inspect(
      { [SAFE]: safeProxy130Code, [SINGLETON]: multiSendCallOnly141Code },
      { [SAFE]: slot0(SINGLETON) },
      SAFE,
    )
    expect(r.implementation).toBe(SINGLETON)
    expect(r.isProxy).toBe(true)
    expect(r.selectors).toEqual([toFunctionSelector('function multiSend(bytes)')])
  })

  it("reads the implementation's jump table when whatsabi stops at a factory behind a proxy", async () => {
    const r = await inspect(
      { [SAFE]: safeProxy130Code, [FACTORY]: proxyFactory141Code },
      { [SAFE]: slot0(FACTORY) },
      SAFE,
    )
    expect(r.implementation).toBe(FACTORY)
    expect(r.isProxy).toBe(true)
    expect(r.selectors).toEqual(factorySelectors)
  })

  it('follows an EIP-1167 clone of an EIP-1967 proxy with the slot read at the clone', async () => {
    // Mainnet: an ENSv2 registry clone, the VerifiableFactory proxy logic, then UserRegistryImpl.
    // The logic runs under DELEGATECALL, so the implementation is in the clone's slot, and the
    // slot at the logic contract is empty.
    const chain = {
      [ENS_CLONE]: ensCloneCode,
      [VERIFIABLE_PROXY]: verifiableFactoryProxyCode,
      [USER_REGISTRY_IMPL]: userRegistryImplCode,
    }
    const storage = { [ENS_CLONE]: { [EIP1967_IMPL]: pad(USER_REGISTRY_IMPL) } }
    const setResolver = toFunctionSelector('function setResolver(uint256,address)')
    expect(setResolver).toBe('0xbc7b6d62')

    // whatsabi alone stops at the logic contract, whose bytecode doesn't have the function
    const alone = await whatsabi.autoload(ENS_CLONE, {
      provider: chainOf(lower(chain), lower(storage)),
      abiLoader: false,
      signatureLookup: false,
      followProxies: true,
      onError: () => false,
    })
    expect(alone.address.toLowerCase()).toBe(VERIFIABLE_PROXY.toLowerCase())

    const r = await inspect(chain, storage, ENS_CLONE)
    expect(r.path).toEqual([ENS_CLONE, VERIFIABLE_PROXY, USER_REGISTRY_IMPL])
    expect(r.implementation).toBe(USER_REGISTRY_IMPL)
    expect(r.isProxy).toBe(true)
    expect(r.selectors).toContain(setResolver)
  })

  it(`stops after ${MAX_PROXY_HOPS} proxy hops`, async () => {
    const clones = Array.from({ length: MAX_PROXY_HOPS + 3 }, (_, i) =>
      getAddress(pad(toHex(i + 1), { size: 20 })),
    )
    const chain = Object.fromEntries(clones.map((a, i) => [a, eip1167(clones[i + 1] ?? SINGLETON)]))
    const r = await inspect(
      { ...chain, [SINGLETON]: multiSendCallOnly141Code },
      {},
      clones[0] as Address,
    )
    expect(r.path).toEqual(clones.slice(0, MAX_PROXY_HOPS + 1))
  })

  it('stops at a proxy cycle', async () => {
    const [a, b] = [ENS_CLONE, VERIFIABLE_PROXY]
    const r = await inspect({ [a]: eip1167(b), [b]: eip1167(a) }, {}, a)
    expect(r.path).toEqual([a, b])
  })

  it('stops at the read limit before sending more reads', async () => {
    const chain = lower({
      [ENS_CLONE]: ensCloneCode,
      [VERIFIABLE_PROXY]: verifiableFactoryProxyCode,
      [USER_REGISTRY_IMPL]: userRegistryImplCode,
    })
    const storage = lower({ [ENS_CLONE]: { [EIP1967_IMPL]: pad(USER_REGISTRY_IMPL) } })
    const base = chainOf(chain, storage)
    let sent = 0
    const counting = Object.create(base) as typeof base
    counting.getCode = (a) => {
      sent++
      return base.getCode(a)
    }
    counting.getStorageAt = (a, slot) => {
      sent++
      return base.getStorageAt(a, slot)
    }

    // the full walk takes 5 reads
    await followProxyChain(counting, ENS_CLONE, 5)
    expect(sent).toBe(5)

    sent = 0
    const err = await followProxyChain(counting, ENS_CLONE, 3).catch((e: unknown) => e)
    expect(isTooManyReads(err)).toBe(true)
    expect(sent).toBe(3)
  })

  it("treats whatsabi's array limit as too many reads, also when whatsabi wraps it", () => {
    const limit = new whatsabi.errors.StorageReadError('readArray aborted')
    expect(isTooManyReads(limit)).toBe(true)
    expect(isTooManyReads(new whatsabi.errors.AutoloadError('wrapped', { cause: limit }))).toBe(
      true,
    )
    expect(isTooManyReads(new TooManyReads(MAX_INSPECTION_READS))).toBe(true)
    expect(isTooManyReads(new Error('HTTP 429'))).toBe(false)
  })

  it('finds nothing when there is no code', () => {
    expect(selectorsOf({ abi: [] }, undefined)).toEqual([])
    expect(selectorsOf({ abi: [] }, '0x')).toEqual([])
  })

  it("dedupes and sorts whatsabi's selectors", () => {
    const abi = ['0x8d80ff0a', '0x1688f0b9', '0x8d80ff0a'].map((selector) => ({
      type: 'function' as const,
      selector,
    }))
    expect(selectorsOf({ abi }, proxyFactory141Code)).toEqual(['0x1688f0b9', '0x8d80ff0a'])
  })
})
