// Following proxies to the implementation (SPEC §7.3), hop by hop, with every storage read made
// at the target. Takes a whatsabi provider, so it's tested on bytecode and storage fixtures.
import { type AutoloadResult, whatsabi } from '@shazow/whatsabi'
import { type Address, getAddress, type Hex } from 'viem'
import { selectorsOf } from './selectors'

type Provider = ReturnType<typeof whatsabi.providers.CompatibleProvider>

/** At most this many proxy hops are followed; the contract reached then is the implementation. */
export const MAX_PROXY_HOPS = 5

export interface ProxyChain {
  /** The target first, then each contract it delegates to; the implementation is last. */
  readonly path: readonly Address[]
  readonly implementation: Address
  /** Selectors found anywhere along `path`, sorted. */
  readonly selectors: readonly Hex[]
}

/**
 * whatsabi's own `followProxies` reads each hop's slot from that hop's storage. Every hop runs
 * under DELEGATECALL in the target's storage, so a chain like an EIP-1167 clone of an EIP-1967
 * proxy keeps its implementation in the clone's slot, and the logic contract's own slot is empty.
 * So hops are followed one at a time here, with `getStorageAt` pinned to the target.
 *
 * Every contract on the path can answer the call (a proxy's own functions run before it
 * delegates), so the selectors are those of the whole path.
 */
export async function followProxyChain(
  provider: Provider,
  rawTarget: Address,
): Promise<ProxyChain> {
  const target = getAddress(rawTarget)
  const atTarget = Object.create(provider) as Provider
  atTarget.getStorageAt = (_address, slot, block) => provider.getStorageAt(target, slot, block)

  let hop: AutoloadResult = await whatsabi.autoload(target, {
    provider: atTarget,
    abiLoader: false,
    signatureLookup: false,
    // one hop per call: `followProxies()` below resolves the next with the same config
    followProxies: false,
    onError: () => false,
  })
  const hops = [hop]
  while (hop.followProxies && hops.length <= MAX_PROXY_HOPS) {
    const next: AutoloadResult = await hop.followProxies()
    // whatsabi hands back the same hop when it can't resolve it or finds a cycle
    if (next.address.toLowerCase() === hop.address.toLowerCase()) break
    hops.push(next)
    hop = next
  }

  const selectors = new Set<Hex>()
  for (const h of hops) {
    const code = h.hasCode ? ((await provider.getCode(h.address)) as Hex) : undefined
    for (const s of selectorsOf(h, code)) selectors.add(s)
  }
  const path = hops.map((h) => getAddress(h.address))
  return {
    path,
    implementation: path[path.length - 1] ?? target,
    selectors: [...selectors].sort(),
  }
}
