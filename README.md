# Plain Safe

A static, local-first web UI for [Safe](https://safe.global) multisigs.

- **One RPC you choose.** By default the app makes no other network request.
- **No backend, no analytics.** Signers pass signatures to each other as links, codes or JSON files.
- **Verify, don't trust.** Safes are checked by code hash, hashes are always recomputed, and every signature is recovered.
- **Works without Safe's infrastructure.** An opt-in bridge to the Safe Transaction Service is there for co-signers on Safe{Wallet}.

## What it does

- Add a Safe on any chain, or create a new one
- Build transactions: sends, contract calls, owner changes, batches, Uniswap swaps
- Review with decoded calldata, safety warnings, simulation and all three hashes
- Sign, share with co-signers, and execute
- Queue and onchain history per Safe
- Verify a transaction's hashes with no wallet and no RPC

## Run it locally

```sh
bun install --frozen-lockfile
bun run dev            # development server
bun run build          # static build in dist/
bunx serve dist        # serve the build
```

## Develop

```sh
bun run test               # unit tests
bun run test:integration   # Mainnet checks, needs MAINNET_RPC_URL
bun run lint
bun run typecheck
```

- [`SPEC.md`](SPEC.md): what the app does and the rules it must not break
- [`RELEASE.md`](RELEASE.md): how releases are built and published to IPFS

## The network promise

Plain Safe talks to one RPC you choose. Nothing else, unless you turn it on.

- `netguard` (`src/netguard/`) wraps every way the page can make a request, before any other code loads. Hosts outside the allowlist are blocked.
- The allowlist is your RPCs plus any capability you turn on in Settings → Network access. Each capability names the host it contacts.
- Every attempt, allowed or blocked, shows in the in-app network log.
- The app refuses to run on path-based IPFS gateways (`/ipfs/<cid>`), where other sites share its origin and storage.

To check it yourself, open the network log in the app or your browser's Network tab.

## Credits

- [safe-deployments](https://github.com/safe-global/safe-deployments): singleton code hashes (MIT)
- [ERC-7730 clear-signing registry](https://github.com/ethereum/clear-signing-erc7730-registry): Safe's descriptors, bundled at a pinned commit (CC0)
- [@ethereum-sourcify/clear-signing](https://github.com/sourcifyeth/clear-signing): ERC-7730 formatting (MIT)
- [shadcn/ui](https://ui.shadcn.com): UI components (MIT)

## License

MIT
