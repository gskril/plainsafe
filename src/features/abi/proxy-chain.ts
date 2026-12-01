// Following proxies to the implementation (SPEC §7.3), hop by hop, with every storage read made
// at the target. Takes a whatsabi provider, so it's tested on bytecode and storage fixtures.
import { type AutoloadResult, whatsabi } from '@shazow/whatsabi'
import { type Address, getAddress, type Hex } from 'viem'
import { selectorsOf } from './selectors'

type Provider = ReturnType<typeof whatsabi.providers.CompatibleProvider>

/** At most this many proxy hops are followed; the contract reached then is the implementation. */
export const MAX_PROXY_HOPS = 5

/**
 * At most this many RPC reads (code, storage, calls) for one inspection. A diamond's facets are
 * listed from storage one word at a time, so a large or malicious one could take tens of
 * thousands. LiFi's Mainnet diamond, the largest seen, took 242 (2026-12-02); other proxies take
 * about 5.
 */
export const MAX_INSPECTION_READS = 300

/** The inspection needed more than its read limit. Not an RPC failure, so it isn't retried. */
export class TooManyReads extends Error {
  constructor(readonly limit: number) {
    super(`inspecting it needs more than ${limit} reads`)
    this.name = 'TooManyReads'
  }
}

/** True for TooManyReads and for whatsabi's own array limit, also when wrapped by whatsabi. */
export function isTooManyReads(e: unknown): boolean {
  for (let c = e, depth = 0; c && depth < 8; c = (c as { cause?: unknown }).cause, depth++) {
    if (c instanceof TooManyReads || c instanceof whatsabi.errors.StorageReadError) return true
  }
  return false
}

export interface ProxyChain {
  /** The target first, then each contract it delegates to; the implementation is last. */
  readonly path: readonly Address[]
  readonly implementation: Address
  /** The implementation's selectors, sorted. */
  readonly selectors: readonly Hex[]
}

/**
 * whatsabi's own `followProxies` reads each hop's slot from that hop's storage. Every hop runs
 * under DELEGATECALL in the target's storage, so a chain like an EIP-1167 clone of an EIP-1967
 * proxy keeps its implementation in the clone's slot, and the logic contract's own slot is empty.
 * So hops are followed one at a time here, with `getStorageAt` pinned to the target.
 *
 * Every read counts against `maxReads`; past it, every further read fails with TooManyReads
 * before it's sent, and so does the whole walk.
 */
export async function followProxyChain(
  provider: Provider,
  rawTarget: Address,
  maxReads = MAX_INSPECTION_READS,
): Promise<ProxyChain> {
  const target = getAddress(rawTarget)
  let reads = 0
  const read = <A>(f: () => Promise<A>): Promise<A> =>
    ++reads > maxReads ? Promise.reject(new TooManyReads(maxReads)) : f()
  const counted = Object.create(provider) as Provider
  counted.getCode = (address, block) => read(() => provider.getCode(address, block))
  counted.getStorageAt = (_address, slot, block) =>
    read(() => provider.getStorageAt(target, slot, block))
  counted.call = (tx, block) => read(() => provider.call(tx, block))

  let hop: AutoloadResult = await whatsabi.autoload(target, {
    provider: counted,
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

  // Only the implementation's selectors: a proxy's own code could list a function it serves
  // only to some callers (an admin), and its selectors would admit a misleading decode.
  const code = hop.hasCode ? ((await counted.getCode(hop.address)) as Hex) : undefined
  const path = hops.map((h) => getAddress(h.address))
  return {
    path,
    implementation: path[path.length - 1] ?? target,
    selectors: selectorsOf(hop, code),
  }
}
