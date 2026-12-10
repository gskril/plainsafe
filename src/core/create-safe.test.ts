import {
  type Address,
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  getAddress,
  type Hex,
  zeroAddress,
} from 'viem'
import { describe, expect, it } from 'vitest'
import {
  CREATE_VERSIONS,
  createdSafe,
  creationContracts,
  FALLBACK_CREATE_VERSION,
  ownersProblem,
  planCreation,
  predictSafeAddress,
  proxyFactoryAbi,
  safeSetupAbi,
  usesL2,
} from './create-safe'

// Real Safes created on Mainnet by the v1.4.1 and v1.5.0 factories, read from their creation
// transactions
const MAINNET = [
  {
    version: '1.4.1',
    // Safe (L1) singleton: tx 0xcd89959eb3fa41b7df1c0da2a23a2e3d3b30835c668a06f43f12a2cd2b4147a3 (block 26062262)
    proxy: '0x00C543d5A3680431E3dbC2f4d2583e8C46e92368',
    singleton: '0x41675C099F32341bf84BFc5382aF534df5C7461a',
    saltNonce: 0n,
    initializer:
      '0xb63e800d00000000000000000000000000000000000000000000000000000000000001000000000000000000000000000000000000000000000000000000000000000003000000000000000000000000bd89a1ce4dde368ffab0ec35506eece0b1ffdc5400000000000000000000000000000000000000000000000000000000000001a0000000000000000000000000fd0732dc9e303f09fcef3a7388ad10a83459ec99000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000005afe7a11e70000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000004000000000000000000000000eb1d06c2d9439225bf14491c84e4755ab0471fd300000000000000000000000037c89cc168f080b6a388232b67b809b82365a4ba00000000000000000000000069b050b068879302a0f6b90ff8f05d392309d5520000000000000000000000002d8ffcac4d71e672df4a911d03ae1e29b01908ba0000000000000000000000000000000000000000000000000000000000000024fe51f64300000000000000000000000029fcb43b46531bca003ddc8fcb67ffe91900c76200000000000000000000000000000000000000000000000000000000',
  },
  {
    version: '1.4.1',
    // SafeL2 singleton: tx 0xaa29fc910b13f0ea1b21d04234e530d711aabb14aa68befe5cd0034053278074 (block 26062630)
    proxy: '0x3261Aa698f5c3FF0aA6e9Cce7bCBba5F1D9e5f92',
    singleton: '0x29fcB43b46531BcA003ddC8FCB67FFE91900C762',
    saltNonce: 111379289843703428230426042205209598600393602120535466600726451819102316773556n,
    initializer:
      '0xb63e800d0000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000000000200000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000160000000000000000000000000fd0732dc9e303f09fcef3a7388ad10a83459ec990000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000002000000000000000000000000379739a949e5b2afa2c9cb0555092727725f726c0000000000000000000000007fe25c280cf7e910ae808b72082df57fdc319ec90000000000000000000000000000000000000000000000000000000000000000',
  },
  {
    version: '1.5.0',
    // Safe (L1) singleton: tx 0x36b493ec1b701596c2669e4f4bafec24d071da0631c3dfbeaff1d2bf440b9c1d (block 26601115)
    proxy: '0xd7E58Ff13B0ad923622b619F9C986f7d9BAb9Ab1',
    singleton: '0xFf51A5898e281Db6DfC7855790607438dF2ca44b',
    saltNonce: 0n,
    initializer:
      '0xb63e800d00000000000000000000000000000000000000000000000000000000000001000000000000000000000000000000000000000000000000000000000000000001000000000000000000000000900c7589200010d6c6ecaae5b06ebe653bc2d82a00000000000000000000000000000000000000000000000000000000000001400000000000000000000000003efcbb83a4a7afcb4f68d501e2c2203a38be77f4000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000005afe7a11e700000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000010000000000000000000000002bbe83c7f75e211f681d2c03de5728aa5bd7271c0000000000000000000000000000000000000000000000000000000000000024fe51f643000000000000000000000000edd160febbd92e350d4d398fb636302fccd67c7e00000000000000000000000000000000000000000000000000000000',
  },
  {
    version: '1.5.0',
    // SafeL2 singleton: tx 0x874046505dd5ecf85a04d361ad78ce20f7038ab6aa3626e0c228dfb3a0d07b6b (block 26600198)
    proxy: '0x4DdF8c505fDB198273DC8d9886f93782cb2a3F1f',
    singleton: '0xEdd160fEBBD92E350D4D398fb636302fccd67C7e',
    saltNonce: 1795882671929n,
    initializer:
      '0xb63e800d00000000000000000000000000000000000000000000000000000000000001000000000000000000000000000000000000000000000000000000000000000001000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000001400000000000000000000000003efcbb83a4a7afcb4f68d501e2c2203a38be77f4000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000100000000000000000000000051418e3802f6b5a5e940db1b6dea1bf1f50cd3390000000000000000000000000000000000000000000000000000000000000000',
  },
] as const

// The canonical contracts of each version a new Safe can get
const OFFICIAL = {
  '1.4.1': {
    safe: '0x41675C099F32341bf84BFc5382aF534df5C7461a',
    safeL2: '0x29fcB43b46531BcA003ddC8FCB67FFE91900C762',
    factory: '0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67',
    fallbackHandler: '0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99',
  },
  '1.5.0': {
    safe: '0xFf51A5898e281Db6DfC7855790607438dF2ca44b',
    safeL2: '0xEdd160fEBBD92E350D4D398fb636302fccd67C7e',
    factory: '0x14F2982D601c9458F93bd70B218933A6f8165e7b',
    fallbackHandler: '0x3EfCBb83A4A7AfcB4F68D501E2c2203a38be77f4',
  },
} as const

const A = '0x1111111111111111111111111111111111111111' as Address
const B = '0x2222222222222222222222222222222222222222' as Address
const C = '0x3333333333333333333333333333333333333333' as Address

describe('creating a Safe (SPEC §3.14)', () => {
  it('uses Safe on Mainnet and Sepolia, SafeL2 everywhere else', () => {
    expect(usesL2(1)).toBe(false)
    expect(usesL2(11155111)).toBe(false)
    expect(usesL2(8453)).toBe(true)
    expect(usesL2(10)).toBe(true)
    for (const version of CREATE_VERSIONS) {
      const official = OFFICIAL[version]
      const l1 = creationContracts(1, version)
      expect(l1.singleton.contractName).toBe('Safe')
      expect(l1.singleton.address).toBe(official.safe)
      const l2 = creationContracts(8453, version)
      expect(l2.singleton.contractName).toBe('SafeL2')
      expect(l2.singleton.address).toBe(official.safeL2)
      for (const c of [l1, l2]) {
        expect(c.version).toBe(version)
        expect(c.factory.address).toBe(official.factory)
        expect(c.fallbackHandler.address).toBe(official.fallbackHandler)
      }
    }
  })

  it('offers v1.5.0 first, then v1.4.1', () => {
    expect(CREATE_VERSIONS).toEqual(['1.5.0', '1.4.1'])
    expect(FALLBACK_CREATE_VERSION).toBe('1.4.1')
  })

  it('predicts the address of real Mainnet Safes from their creation calls', () => {
    for (const v of MAINNET) {
      const { factory } = creationContracts(1, v.version)
      expect(
        predictSafeAddress({
          factory: factory.address,
          proxyCreationCode: factory.proxyCreationCode,
          singleton: v.singleton,
          initializer: v.initializer,
          saltNonce: v.saltNonce,
        }),
      ).toBe(getAddress(v.proxy))
    }
  })

  it.each(CREATE_VERSIONS)('builds the setup call and the factory call (v%s)', (version) => {
    const plan = planCreation({
      chainId: 11155111,
      version,
      owners: [A, B, C],
      threshold: 2,
      saltNonce: 7n,
    })
    expect(plan.contracts.version).toBe(version)
    const setup = decodeFunctionData({ abi: safeSetupAbi, data: plan.initializer })
    expect(setup.args).toEqual([
      [A, B, C],
      2n,
      zeroAddress,
      '0x',
      OFFICIAL[version].fallbackHandler,
      zeroAddress,
      0n,
      zeroAddress,
    ])
    const call = decodeFunctionData({ abi: proxyFactoryAbi, data: plan.data })
    expect(call.args).toEqual([plan.contracts.singleton.address, plan.initializer, 7n])
    expect(plan.to).toBe(plan.contracts.factory.address)
    // A different salt, chain edition or version is a different Safe
    const other = (chainId: number, saltNonce: bigint, v = version) =>
      planCreation({ chainId, version: v, owners: [A, B, C], threshold: 2, saltNonce }).address
    expect(other(11155111, 8n)).not.toBe(plan.address)
    expect(other(8453, 7n)).not.toBe(plan.address)
    expect(other(11155111, 7n, version === '1.5.0' ? '1.4.1' : '1.5.0')).not.toBe(plan.address)
  })

  it('rejects owners and thresholds the Safe would reject', () => {
    expect(ownersProblem([], 1)).toMatch(/at least one owner/)
    expect(ownersProblem([A, A], 1)).toMatch(/listed twice/)
    expect(ownersProblem([A, A.toLowerCase() as Address], 1)).toMatch(/listed twice/)
    expect(ownersProblem([zeroAddress], 1)).toMatch(/can't be an owner/)
    expect(ownersProblem(['0x0000000000000000000000000000000000000001'], 1)).toMatch(
      /can't be an owner/,
    )
    expect(ownersProblem([A, B], 0)).toMatch(/between 1 and 2/)
    expect(ownersProblem([A, B], 3)).toMatch(/between 1 and 2/)
    expect(ownersProblem([A, B], 2)).toBeUndefined()
    expect(() =>
      planCreation({ chainId: 1, version: '1.5.0', owners: [A], threshold: 2, saltNonce: 1n }),
    ).toThrow()
  })

  it('reads the new Safe from the factory event, and only from the factory', () => {
    const factory = creationContracts(1, '1.5.0').factory.address
    const log = (address: Address) => ({
      address,
      topics: encodeEventTopics({
        abi: proxyFactoryAbi,
        eventName: 'ProxyCreation',
        args: { proxy: B },
      }) as Hex[],
      data: encodeAbiParameters([{ type: 'address' }], [C]),
    })
    expect(createdSafe([log(A), log(factory)], factory)).toBe(B)
    expect(createdSafe([log(A)], factory)).toBeUndefined()
  })
})
