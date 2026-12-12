import { describe, expect, it } from 'vitest'
import { deployments } from './deployments'

describe('bundled safe-deployments table', () => {
  it('contains exactly the proxy hashes measured in SPEC §4.2', () => {
    expect(deployments.proxies.map((p) => [p.codeHash, p.size]).sort()).toEqual(
      [
        ['0xf8fffcb9b9c73fbc4ffb6dc52f0001fa998951e0d4177894b1b899f7732b6eaf', 110],
        ['0xaea7d4252f6245f301e540cfbee27d3a88de543af8e49c5c62405d5499fab7e5', 170],
        ['0xb89c1b3bdf2cf8827818646bce9a8f6e372885f8c55e5c07acbd307cb133b000', 171],
        ['0xd7d408ebcd99b2b70be43e20253d6d92a8ea8fab29bd3be7f55b10032331fb4c', 171],
        ['0x4e381985ca68b3e5d27b4425fa581c19cf33146d3f887a3cfca96f55528ea46f', 123],
      ].sort(),
    )
  })

  it('has Safe and SafeL2 singletons for every supported version, and marks older ones unsupported', () => {
    for (const v of ['1.3.0', '1.4.1', '1.5.0']) {
      const s = deployments.singletons.filter((x) => x.version === v && x.variant === 'canonical')
      expect(s.map((x) => x.l2).sort()).toEqual([false, true])
      expect(s.every((x) => x.supported)).toBe(true)
    }
    expect(
      deployments.singletons
        .filter((x) => !x.supported)
        .map((x) => x.version)
        .sort(),
    ).toEqual(['1.0.0', '1.1.1', '1.2.0'])
  })
})
