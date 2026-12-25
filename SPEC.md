# Plain Safe: Product Spec

This is the contract for what Plain Safe does and the rules it must not break. It states behaviour and decisions, not implementation detail: the code is the reference for how. Code comments cite sections as `SPEC §x.y`, so **section numbers are stable**: add to a section, don't renumber.

It began as a much longer build plan, with measurements, test records and the reasoning behind each decision. That version is in the git history (`git log -- SPEC.md`).

## 0. Summary

Plain Safe is a static, local-first web UI for Safe multisigs. It reads what it needs from the chain through **one RPC you choose**, and signers pass signatures to each other as **links, codes or JSON files**. There is no backend and no analytics, and by default **no network request other than the RPC**. The app enforces that in code and shows it in a live network log.

The core loop: add a Safe, build a transaction, review it, sign, share with co-signers, execute.

## 1. Product

### 1.1 Why

Signers have approved transactions other than the ones their UI showed them (WazirX, Radiant, Bybit). Plain Safe must pass the **walkaway test**: if Safe's infrastructure disappeared, a signer could still open a local copy or the IPFS release, rebuild a transaction from onchain state, recompute its hashes, exchange signatures by file or link, and execute with only an RPC.

### 1.2 Principles

1. **The RPC is the only default outbound request.** Anything else is opt-in, labeled with its host, and enforced by `netguard` (§8).
2. **Verify, don't trust.** Safes are checked by code hash, not `VERSION()`. Imported hashes are always recomputed. Every signature is recovered and checked against the current owners.
3. **Hashes are always visible.** The domain hash, message hash and safeTxHash appear on every review screen.
4. **Unverified stays unverified.** Calldata we can't decode is shown as raw bytes with an "unverified" label.
5. **Warnings never come from untrusted text.** Safety banners are computed from the decoded call, never from clear-signing descriptors.
6. **Design for the least technical signer**: someone who gets a link in a chat and needs to know what they are signing.
7. **Nothing leaves the browser without consent**, including link payloads, which live in the URL fragment.

### 1.3 Non-goals

Parity with Safe{Wallet} (Safe Apps, staking, onramps), any backend or telemetry, mobile apps, new smart contracts.

## 2. Scope

**Out of scope:** nested Safes and contract owners (EIP-1271), `eth_sign` signatures, signing Safe messages, WalletConnect and direct hardware-wallet integration (hardware wallets work through an extension wallet), prices from APIs, token logos, NFTs, token transfer history, managing modules and guards beyond a contract call, encrypting share links, a CLI.

## 3. Core flows

### 3.1 First-run setup

- **No request leaves the browser until setup is done.** `netguard`'s allowlist starts empty.
- Setup shows an RPC field per chain, prefilled with public defaults (§8.4) and a note recommending your own RPC. Mainnet and Sepolia are only defaults: chains can be removed and added, and at least one is required.
- **Test** calls `eth_chainId` (the first request, and a deliberate one), checks it matches the chain, and probes simulation support (§7.5). A chain can't be added until its Test matches.
- **Use my wallet's RPC** sends reads through the injected provider, so the page itself makes no requests.
- Optional network access (§8.2) is folded away with everything off. Nothing is saved until Continue.
- Without a Mainnet RPC, fiat values (§10.1) and ENS on every chain but Sepolia (§8.5) are off, and a note says so.
- Adding a Safe on a chain with no RPC asks for the chain ID. Name, currency, explorer and Multicall3 come from viem's chain list when it knows the chain; otherwise the user enters a name and symbol.

### 3.2 Adding a Safe

- Enter a chain and address. One **pinned-block** read (§8.4) fetches the proxy and singleton code, slot 0, owners, threshold, nonce and balance.
- **Authenticity check** (§4.2). Pass: saved under My Safes. Fail: shown read-only with the reason, signing disabled.
- A Safe is identified by **(chainId, address)**. The same address on two chains is two Safes.
- Owners can be labeled on the spot; labels go to the address book. **Rename** on the overview edits the Safe's own label for that chain.

### 3.3 Building a transaction

- Presets, each producing a `SafeTx`: send native currency, send an ERC-20, contract call (ABI found through whatsabi and the ABI sources in §7.1, or raw calldata), owners and threshold, and Swap (§3.13).
- **Nonce** defaults to the next free one, `max(onchainNonce, highest queued nonce + 1)`, and can be edited to replace a queued transaction.
- The refund fields (`safeTxGas`, `baseGas`, `gasPrice`, `gasToken`, `refundReceiver`) are hidden under Advanced and default to 0.
- **The builder never produces a delegatecall** except a batch through MultiSendCallOnly.
- `removeOwner` and `swapOwner` take `prevOwner` from the `getOwners()` order.

### 3.4 Review screen

Every transaction is reviewed on the same screen, built or imported. It shows, in order:

1. **Safe identity** with the authenticity badge.
2. **A one-sentence summary**: clear signing first (§7.2), else a sentence from the decoded call. Token amounts and symbols appear only for tokens in your lists.
3. **Decoded details** at their trust level (§7.1), raw fields folded away.
4. **Safety banners** (§7.4) and whatsabi checks (§7.3).
5. **Simulation** (§7.5).
6. **The three hashes** with copy buttons, and a note to compare them with the wallet or device and an independent tool.
7. **Signature progress**: each owner as signed, approved onchain, or not yet; non-owner signatures are shown as ignored. For an executed transaction, the signatures its execution carried are read from the execution transaction and counted too, and the owner who executed without signing shows as "executed".

A transaction that has executed, or whose nonce is used, shows that once, in place of the nonce banner, and isn't simulated.

### 3.5 Signing

- `eth_signTypedData_v4` through the connected wallet, after switching to the Safe's chain.
- The signature is recovered and checked before it is stored.
- A transaction whose nonce is below the Safe's onchain nonce can't be signed or approved onchain.
- Signing saves the package to the queue and opens Share.

### 3.6 Sharing

- **Link:** `<origin><path>#/import/<payload>`, `payload = base64url(deflate-raw(JSON))`. Nothing after `#` is sent to a server.
- **Code:** `plainsafe:1:<payload>`, pasteable into any copy of Plain Safe.
- **File:** the package JSON.
- Long links suggest a file instead, since chat apps truncate them.

### 3.7 Opening a shared link

1. **Offline, before any request:** decode and validate the payload, **recompute all three hashes and reject the package if they differ**, recover the signers, and show the transaction as "not yet checked against the chain".
2. Setup comes next on a first run.
3. **With an RPC:** the authenticity check, owners, threshold and nonce at a pinned block, each signature checked against the current owners, then simulation.
4. The package is saved to that Safe's queue, and the Safe is added to Recent (not My Safes).

Accepted input: a link, a `plainsafe:1:` code, raw JSON, or a `.json` file.

### 3.8 Executing

- Anyone can execute once valid signatures reach the threshold. Signatures are sorted ascending by signer address.
- If the executor is an owner who hasn't signed and exactly one signature is missing, the app adds a **pre-validated signature** for them. Executing then also gives that owner's approval, so **Execute waits for the same gate as Sign**: the review complete, signing not refused, and the typed `DELEGATECALL` confirmation given (§7.4). The confirmation belongs to one chain, Safe, safeTxHash and connected account, and clears when any of them changes. Broadcasting a transaction that already has enough signatures is not gated.
- Gas is estimated on the real `execTransaction`; `GSxxx` reverts are translated to plain language. v1.3.0 and v1.4.1 report an inner failure as `GS013`; v1.5.0 passes the inner revert data through, and both are decoded.
- The explorer link comes from the chain config. **It is only a link; the app never fetches it.**
- After sending, the app waits for the receipt, reads `ExecutionSuccess` or `ExecutionFailure`, and records the package as executed or failed with the transaction hash.
- **A sent transaction is never forgotten while the app is open.** If its receipt can't be read or the result can't be stored, the package is **unconfirmed**: the screen offers **Check again** (which waits for the same transaction) and, with a warning, **Send again** for one the wallet dropped. Every transaction sent stays watched; whichever executes is recorded. A second click can never send a second transaction.

### 3.9 Queue and local history

Each Safe has a queue of locally stored packages:

| State | Condition |
|---|---|
| Needs signatures | at the onchain nonce, valid signatures below threshold |
| Ready to execute | at the onchain nonce, valid signatures at or above threshold |
| Future nonce | above the onchain nonce |
| Conflict | another local package has the same nonce and a different safeTxHash |
| Executed / Failed | its execution was recorded here |
| Nonce used | below the onchain nonce, execution not seen here |

- **Valid signatures** are those from current owners plus owners who approved the hash onchain (§5.2), each owner counted once.
- **Merging:** a package whose safeTxHash matches a stored one merges signatures by signer. What's stored wins otherwise (note, creation time, source). When a merge would exceed the 100-signature cap (§6) and the owners are known, non-owner signatures are dropped, so they can never block an owner's.
- **Local history** is the queue entries in the executed, failed and nonce-used states.
- Rows are tagged with where this browser first got them (created here, imported, Safe{Wallet}). Tags are for orientation; every package is verified the same way.
- Row summaries use the same sources as the review screen (§7.1).

### 3.10 Verify page

Takes a link, code, JSON, file or the individual fields, and shows the three hashes and the offline decoding. **No wallet and no RPC needed.** "Check against chain" optionally runs the authenticity check and owner validation.

### 3.11 Balances and token lists

See §10.

### 3.12 Settings

RPCs per chain, network access (§8.2), the network log, token lists and My tokens, the address book, clear signing (imported descriptors, trusted auditors, registry commit), the ABI library (§7.3), currency, Back up and Restore, onchain history (§11), and About. The theme follows the system; fonts are the system stack.

### 3.13 Swap

- **Uniswap only**, entirely through `eth_call`: no Uniswap API or SDK. The numbers on the swap screen are the numbers that execute.
- **Routes:** direct and two-hop (through the chain's WETH and USDC) on v3 and on hookless v4 pools with standard fee tiers. The best output wins and the route is shown.
- **Manipulation check:** the quote is compared with the 30-minute TWAP of each hop's v3 pool. More than 2% worse shows an orange warning; with no pool or too little history, the screen says there is no TWAP check.
- **The transaction:** approve Permit2 if the allowance is too low (resetting a nonzero one first), let the Universal Router spend exactly the amount until the deadline, then `execute` with the **Safe as recipient** and `amountOutMinimum = quote × (1 − slippage)`. This is a MultiSendCallOnly batch; selling ETH is a single call. Defaults: 1% slippage, 24-hour deadline.
- **Contracts** come from a bundled per-chain table and are checked with `eth_getCode`; the swap is hidden where they're missing.
- **The multisig delay:** the review screen re-quotes exactly the signed route while it is open and shows the current quote against the signed minimum. A passed deadline is red. Once the swap has executed or its nonce is used, only what was signed is shown.
- **Rendering:** router calls are decoded command by command by our own decoder (§7.1 level 3) wherever calldata appears. Commands it doesn't read are listed as not decoded, and the swap rules in §7.4 apply.

### 3.14 Creating a Safe

- **Contracts:** the canonical deployment of the newest version on the chain (v1.5.0 where its factory, singleton and fallback handler all have the official code hash, otherwise v1.4.1). `Safe` on Mainnet and Sepolia, `SafeL2` elsewhere. No modules, no guard, no payment; a random `saltNonce` per form.
- **Before the wallet sees anything:** owners and threshold are validated; the **new address is computed in advance** and shown; the factory, singleton and fallback handler must have the official code hash; nothing may exist at the predicted address; and an `eth_call` of the factory must return it. These checks run again just before sending.
- **After sending:** the receipt's `ProxyCreation` event must name the predicted address. The new Safe is loaded and checked like any added Safe, and only a verified one is saved.
- If a step after sending fails, the creation is **unconfirmed**, with Check again and Send again as in §3.8. Whether the Safe exists is decided by code at the predicted address. The form and the chosen version stay locked while a creation is under way or unconfirmed.

### 3.15 Working alongside Safe{Wallet}

An opt-in bridge to the Safe Transaction Service (§8.2), **off by default**, contacting only `api.safe.global`. Nothing else depends on it.

**The service is a transport, never a source of truth.** What it returns is handled like a shared package (§3.7):

- Only the SafeTx fields and EOA confirmations are read. The package is rebuilt and its **safeTxHash recomputed**; a record with a different claimed hash, or naming another Safe, is rejected.
- Every signature is recovered. **Non-owner signatures are dropped** before anything is saved, since anyone can post a confirmation.
- Onchain approvals are read from the chain, never taken from the service.

**Uses:**

1. **Pull:** the queue lists the service's pending transactions alongside local packages. One with a valid owner signature or onchain approval is saved; one without is shown but not saved until opened, so the service can't fill storage. Each request reads one page; when the service has more, the status says so and offers **Load more**. URLs are built locally; the service's `next` URL is never followed. One unreadable record never hides the rest.
2. **Post:** a stored package with an owner signature can be proposed to the service, and missing owner signatures added. Non-owner signatures are never posted.
3. **Links:** `#/import` accepts a Safe{Wallet} transaction link, fetched only with consent and then verified like any import.

With the capability off, **Check once**, **Load more**, **Post** and **Fetch once** each allow the host for that one action. Service URLs end in `/`, because `netguard` refuses redirects.

## 4. Safe support and authenticity

### 4.1 Versions

- **Supported:** v1.3.0, v1.4.1 and v1.5.0, including the L2 editions.
- **Earlier versions** are read-only: their EIP-712 domain differs.
- **An unknown singleton** is read-only, and signing is refused until an app update adds its hash.
- `ExecutionSuccess`/`ExecutionFailure` carry `txHash` in `data` on v1.3.0 and in `topics[1]` from v1.4.1.

### 4.2 Authenticity check

Works on any chain, by code hash, with no per-chain address tables:

1. `keccak256(code(safe))` must be a known **proxy runtime** hash. Proxies of old factories are included, since upgraded Safes keep their original proxy code.
2. The singleton is read from storage slot 0.
3. `keccak256(code(singleton))` must be a known Safe or SafeL2 singleton hash. **That match determines the version.** `VERSION()` is shown for information and flagged if it disagrees.
4. MultiSend, MultiSendCallOnly and SimulateTxAccessor are checked the same way before being trusted.

`scripts/gen-safe-deployments.ts` writes the bundled table (`src/generated/safe-deployments.json`) from `safe-deployments`, deriving the proxy hashes from each factory's creation code.

### 4.3 Storage layout

Slots 0–5 are singleton, modules, owners, ownerCount, threshold and nonce; slot 8 is `approvedHashes`. The layout is the same in all supported versions. Simulation overrides slots 4 and 5 (§7.5).

### 4.4 Verification

`test/integration/safe-mainnet.test.ts` checks these assumptions against real Mainnet Safes of each supported version: the authenticity check, the storage slots, our hashes against `domainSeparator()` and `getTransactionHash()`, and signature encoding and ordering through `eth_simulateV1`. `simulation-mainnet.test.ts`, beside it, checks both simulation levels. Both need `MAINNET_RPC_URL`.

## 5. Hashing and signatures

### 5.1 EIP-712

- **Domain:** `EIP712Domain(uint256 chainId,address verifyingContract)`, the contract being the Safe proxy.
- **Type:** `SafeTx(address to,uint256 value,bytes data,uint8 operation,uint256 safeTxGas,uint256 baseGas,uint256 gasPrice,address gasToken,address refundReceiver,uint256 nonce)`
- **safeTxHash** = `keccak256(0x1901 ‖ domainHash ‖ messageHash)`.
- Pure functions in `src/core/`, tested against published `safe-tx-hashes-util` vectors.

### 5.2 Signature encoding

| Kind | Encoding |
|---|---|
| EOA, EIP-712 | `r ‖ s ‖ v`, v ∈ {27, 28} |
| Pre-validated (the sender is an owner) | `r = owner ‖ s = 0 ‖ v = 1` |
| Approved onchain (`approveHash`) | as pre-validated; valid if `approvedHashes(owner, hash) != 0` |

Signatures are concatenated in ascending order of owner address. Contract signatures and `eth_sign` are out of scope (§2).

### 5.3 Validating signatures

1. Recover the signer against the **recomputed** safeTxHash; reject a signature whose claimed signer doesn't match.
2. A signer who isn't a current owner is kept but shown as ignored, except where §3.9 and §3.15 drop them.
3. Duplicates are dropped.
4. Validity is re-evaluated live, so counts follow owner changes.

## 6. Package format (v1)

```jsonc
{
  "type": "plainsafe/safe-tx",
  "version": 1,
  "chainId": 1,
  "safe": "0x…",
  "safeVersion": "1.4.1",        // claimed; checked against the code hash onchain
  "tx": { "to": "0x…", "value": "0", "data": "0x…", "operation": 0, "safeTxGas": "0", "baseGas": "0",
          "gasPrice": "0", "gasToken": "0x…", "refundReceiver": "0x…", "nonce": "42" },
  "hashes": { "domain": "0x…", "message": "0x…", "safeTx": "0x…" },   // always recomputed
  "signatures": [{ "signer": "0x…", "kind": "eip712", "data": "0x…" }],
  "note": "Pay March invoice",   // optional; always shown as "Proposer's note (unverified)"
  "createdAt": "2026-09-26T03:00:00Z"
}
```

- Every uint256 is a decimal string. At most 100 signatures.
- **Packages never carry address labels or ENS names**, so a package can't label an attacker's address "Treasury".
- No encryption: the transaction becomes public anyway, and tampering is caught by recomputing hashes and recovering signatures.
- The schema is `src/schemas/package.ts`.

## 7. Rendering transactions and review rules

### 7.1 Trust levels

The renderer shows the first source that resolves, with its badge, everywhere calldata appears:

| Level | Source | Badge |
|---|---|---|
| 1 | ERC-7730 descriptor with a valid attestation from a trusted auditor (**not built**, §7.2) | Clear signing ✓ reviewed |
| 2 | ERC-7730 descriptor without one, or imported by the user | Clear signing, not reviewed |
| 3 | A known ABI (bundled, your ABI library, Sourcify when enabled) or our Universal Router decoder | Decoded |
| 4 | A signature-database match only | Guessed (possible selector collision) |
| 5 | Nothing | **Unverified: raw calldata** |

- Bundled ABIs are matched by selector. Where the target's bytecode is known, a function is used only if its selector is in it (§7.3).
- MultiSend batches and `multicall(bytes[])` are decoded **one level deep**, each inner call with the same sources and checks.

### 7.2 Clear signing (ERC-7730)

- Rendering uses `@ethereum-sourcify/clear-signing` with **our own resolver**. The library's default GitHub resolver is never used.
- Descriptors come from the ERC-7730 registry **pinned to one commit**: Safe's own are bundled; the rest are listed in a bundled SHA-256 manifest and fetched only when the capability is on (§8.2). **A downloaded file is dropped unless its hash matches the manifest.**
- User-imported descriptors are stored locally and labeled user-supplied.
- A call from a Safe to itself resolves to the Safe descriptor for its code-hash-verified version.
- **Attestations are not checked**, so every descriptor renders at level 2 and nothing can show "reviewed" that isn't.
- Owner-change calls always use our own decoding, whatever a descriptor says.
- If the library fails, rendering falls back to level 3 and the flow keeps working.

### 7.3 whatsabi

- **Checks from the RPC alone,** shown on review: the target has no code but calldata is present; the function isn't in the target's bytecode; the target is a proxy, with its implementation.
- **If a target can't be inspected, the review doesn't finish** and signing waits. This holds for every call in a batch: a batch isn't decoded until all its targets are read.
- Proxies are followed to the implementation, with every storage slot read **at the target** (hops run under delegatecall), at most 5 hops, stopping at a cycle. The selector check uses the implementation's selectors only.
- **At most 300 RPC reads per inspection.** Past that the target isn't inspected, and retrying isn't offered.
- Sourcify and signature lookups run only when their capability is on.
- **The ABI library is tied to code, not addresses:** a pasted ABI is saved under `chainId:implementationCodeHash` and used only while the target's current implementation hash matches. Sourcify ABIs are never saved.

### 7.4 Safety rules

Computed from the decoded transaction, **never from descriptor text**:

| Rule | Severity | Behavior |
|---|---|---|
| Delegatecall to anything but a code-hash-verified MultiSend whose calldata decodes as a batch, every call checked by these rules. A MultiSend nested in a batch stays opaque and is flagged | Red | A typed `DELEGATECALL` confirmation is required before signing |
| Unknown or unsupported singleton | Red | Signing refused |
| Swap output goes to an address other than this Safe, or is left in the router | Red | |
| Changes owners, threshold, modules, guard or fallback handler | Orange | Before → after view of owners and threshold |
| Calldata that can't be decoded | Yellow | The button reads "Sign unverified transaction" |
| Non-zero `gasPrice`, a `gasToken` or a `refundReceiver` | Yellow | |
| Target has no code but calldata is present; selector not in bytecode | Yellow | |
| Router commands the decoder doesn't read, or a non-standard v4 pool | Yellow | |
| Nonce differs from the onchain nonce | Info | |

### 7.5 Simulation

Over the RPC only, with no third-party simulators:

| Level | Method | Result |
|---|---|---|
| 1 | `eth_simulateV1` of the real `execTransaction`, with the threshold overridden to 1 and the nonce to the transaction's, sent from an owner with a pre-validated signature | Success or the revert reason, gas, events and the Safe's balance changes. Works before anyone signs |
| 2 | Safe's `simulateAndRevert` with the code-hash-verified SimulateTxAccessor, by `eth_call` | Success or revert, and gas |
| 3 | None | A warning |

- A transaction that has executed, or whose nonce is used, is not simulated: replaying it against today's state would show a false failure.
- Support is probed once per RPC and remembered **for the session only**. "Method not found" means unsupported; rate limits and odd responses are temporary and fall back a level for that request.
- **Red only when a simulation ran and predicts failure.** A simulation that can't run is a yellow warning, never an error.

## 8. Network policy

### 8.1 `netguard`

- `src/netguard/` is our own dependency-free code. It is **imported first in `boot.tsx`**, which `main.tsx` loads after the path-gateway check (§12), and **first in every worker**.
- It wraps `fetch`, `WebSocket`, `XMLHttpRequest` and `sendBeacon`, and refuses redirects.
- **The allowlist** is computed from settings: each chain's RPC origin, hosts of enabled capabilities, and the app's own origin.
- **Every attempt is logged** with host, path, JSON-RPC methods, the part of the app that made it, and the outcome (allowed, blocked, failed). The log is in memory only. It feeds the network log drawer, grouped by host with the reason each is allowed or blocked, and a header indicator that turns red when anything was blocked.
- Production builds also carry a CSP meta tag as defence in depth.

### 8.2 Opt-in capabilities

All off by default. Each has a toggle in Settings showing the exact host, and a feature that needs a disabled one asks in place ("fetch once, or always allow?").

| Capability | Contacts | Used for |
|---|---|---|
| Token lists by URL or ENS | the list's host, or `<name>.limo` | importing a list (paste and upload need nothing) |
| Clear-signing descriptors | `raw.githubusercontent.com` | hash-verified descriptors beyond Safe's (§7.2) |
| Sourcify | `sourcify.dev` | ABIs (level 3) |
| Signature database | `api.4byte.sourcify.dev` | guessed function names (level 4) |
| Safe Transaction Service | `api.safe.global` | working with Safe{Wallet} co-signers (§3.15) |
| ENS off-chain lookups (CCIP-read) | whichever gateway a name's resolver names | off-chain names |

CCIP-read gateways can't be known ahead of time, so when it is on `netguard` allows any `https:` host **for `ccip-read`-tagged requests only**; when off, no request is attempted. There are no token logos: a logo URL would reveal the user's IP to its host.

### 8.3 Wallet connection

- wagmi with the injected connector and EIP-6963 discovery, and nothing else.
- wagmi is used **only for the wallet**: connect, account and chain, switch or add a chain, sign, send. Every read goes through our own query hooks.
- wagmi's storage is off (§9.5), so the connection isn't remembered across reloads.

### 8.4 RPCs

- **Defaults:** Reth's public node for Mainnet, `evm.stupidtech.net` for every other chain. They exist so the first run works; the app recommends your own RPC everywhere.
- **Consistent reads:** every safety-relevant read for a view is made at **one pinned block**, by multicall where possible, and simulation uses the same block. Pins are kept recent, so no feature needs archive state.
- Chains viem doesn't know use deployless multicall, so no Multicall3 address is assumed.
- Transactions are sent by the wallet, never through the app's RPC.
- **Errors** show the endpoint and the error, with a retry. **Never silently fall back to a different RPC.**

### 8.5 ENS names

- Mainnet and other chains resolve against Mainnet ENS through the Mainnet RPC; Sepolia Safes use Sepolia ENS. Without that RPC, ENS is off.
- **Inputs:** names are normalized (ENSIP-15) and resolved for **the Safe's chain**; a name with no address for that chain is an error, never a fallback to the Mainnet address. The transaction stores the address, never the name.
- **Display:** only names whose forward lookup points back to the address. **A name is always shown next to the shortened address, never alone.**
- CCIP-read is off by default (§8.2).

## 9. Architecture

### 9.1 Stack

TypeScript, Bun, Biome, Vite + React (a static SPA), wouter with hash routing, TanStack Query, viem for all reads, wagmi for the wallet only, Effect and Effect Schema (§9.2), Tailwind v4 with shadcn/ui (Radix, lucide icons), whatsabi, `@ethereum-sourcify/clear-signing`, `idb`, `reverse-evm-indexer` (§11), Vitest. Adding a dependency beyond these is agreed first (§16).

### 9.2 Layers

```
main.tsx → path-gateway check → boot.tsx → netguard, then the app
components (React)             ← no Effect, no direct viem calls
  └─ query hooks (src/queries) ← the only way the app reads data
       └─ run(program)         ← the one ManagedRuntime
            └─ Effect programs over services (Rpc, Storage)
wallet actions (wagmi hooks)   ← connect, switch chain, sign, send
src/core (pure TS)             ← hashing, signatures, package codec, safety rules, decoding
```

- **Effect Schema** decodes all untrusted input and all saved state.
- **Effect programs** cover the steps whose failures the UI must tell apart, as tagged errors. `src/core`, components, `netguard` and wallet actions are not Effect.
- **Guardrail, the only Effect APIs used.** Anything else is agreed first.
  - Programs: `Effect.gen`, `succeed`, `fail`, `sync`, `suspend`, `promise`, `tryPromise`, `map`, `flatMap`, `as`, `all`, `forEach`, `either`, `mapError`, `tapError`, `catchTag`, `catchIf`, `orElseSucceed`, and `Effect.retry` with `Schedule` (`exponential`, `spaced`, `union`)
  - Errors: `Data.TaggedError`
  - Services and running: `Context.Tag`, `Layer.succeed`/`mergeAll`, the one `ManagedRuntime` (the history worker uses `Effect.runPromise` with `Effect.provide`), `Exit` and `Cause.squash`
  - Data: `Schema` (with `ParseResult.TreeFormatter`), `Either`, `Option`

### 9.3 Query keys

All keys come from `src/queries/keys.ts`. Chain-state keys put the chain ID second, and changing a chain's RPC or a capability invalidates every key for that chain.

### 9.4 Layout and routes

`src/core` (pure), `src/netguard`, `src/storage`, `src/effect`, `src/schemas`, `src/queries`, `src/wallet`, `src/features/<feature>`, `src/components`, `src/generated` (bundled data written by `scripts/`).

Every route lives after the `#`, so it is never sent to a server. Before setup is done, every route except `#/setup`, `#/import…` and `#/verify` redirects to setup and returns afterwards.

| Route | Screen |
|---|---|
| `#/setup` | First-run setup (§3.1) |
| `#/` | My Safes and Recent |
| `#/add`, `#/add/new` | Add a Safe (§3.2), create a Safe (§3.14) |
| `#/safe/:chainId/:address` | Safe overview |
| `…/queue`, `…/history` | Queue and history (§3.9, §11) |
| `…/new`, `…/new/:preset`, `…/swap` | Builder (§3.3, §3.13) |
| `…/review` | Review of the builder's unsaved draft, held in memory |
| `…/tx/:safeTxHash` | Review of a stored package (§3.4–§3.8) |
| `#/import`, `#/import/:payload` | Opening a shared package (§3.7, §3.15) |
| `#/verify` | Verify page (§3.10) |
| `#/settings`, `#/settings/:section` | Settings (§3.12) |

### 9.5 Storage

**Anything that must survive a reload goes in IndexedDB through the `Storage` service. `localStorage` and `sessionStorage` are not used at all.** Biome enforces this, and allows `indexedDB` only inside `src/storage/`.

| Kind of data | Where | Backed up |
|---|---|---|
| **Chain state** (re-readable from the chain) | query cache in memory, never persisted | — |
| **User data** (settings, Safes, packages, token lists, address book, imported descriptors, saved ABIs) | IndexedDB | Yes |
| **Rebuildable caches** (onchain history, verified descriptor downloads) | IndexedDB | No |
| **Session-only** (network log, form input, what each RPC supports) | memory | No |

- One database, `plainsafe`, one object store per domain, with an explicit migration per version. Never edit a shipped migration.
- **Every record is decoded with Effect Schema on read.** Invalid records are set aside and reported, never used.
- **The one exception:** reverse-evm-indexer keeps the history scan in its own database, `plainsafe-history`, which only the library touches.
- **Back up** exports the user-data stores as one JSON file. **Restore** validates it, shows counts, replaces settings and merges packages by safeTxHash.

## 10. Tokens and balances

- Token lists follow the Uniswap Token Lists format. Import by paste or file always works; by URL or ENS name needs the capability. **Malformed tokens are skipped one at a time**, with a count.
- Lists are global and can be turned on or off. **My tokens** adds a token by address and can be exported as a list. A small built-in list keeps the first run from being empty.
- Balances are one multicall at the pinned block. Zero balances are hidden by default.
- **A token is identified by its address, never its symbol.** Duplicate symbols get a badge and the shortened address, and reviews say which list a symbol came from, or "not in your lists".

### 10.1 Prices and fiat values

- **Onchain only, no price API:** 1inch's Spot Price Aggregator contract, called in the balances multicall. ETH to USD or EUR comes from the same contract on Mainnet, so fiat needs the Mainnet RPC.
- Where the aggregator isn't deployed, prices are hidden, not zeroed.
- **Prices are for display only.** Spot prices can be moved within a block, so they are labeled as approximate and never feed a safety decision. Swaps use Uniswap quotes (§3.13) and the two are never mixed.

## 11. Onchain history

Off until turned on per Safe. It uses the chain's own RPC and needs logs back to the Safe's creation, not archive state.

- **The scan** runs on `reverse-evm-indexer`, backwards from the finalized block until the Safe's `SafeSetup`, so recent activity loads first and no start block is guessed. Blocks above the finalized one are re-read on every run and never stored, so reorgs need no bookkeeping.
- **An empty result doesn't mean no events:** pruned nodes return `[]` without an error. So a history is **complete** only if `SafeSetup` was found **and** the number of executions equals the Safe's onchain nonce. Otherwise it is shown as incomplete, with the reason, never as if it were complete. An RPC that refuses historical logs is reported as unavailable.
- **It runs in a dedicated Web Worker**, which installs `netguard` first and forwards its log entries, so the network rule and the single network log hold. It commits each chunk with its checkpoint, resumes after a reload, and only one tab scans a given Safe at a time. There is no background polling once the backfill is done.
- **Recovering an execution's details,** in order: the L2 `SafeMultiSigTransaction` event; the L1 transaction's `execTransaction` calldata, accepted only if the recomputed safeTxHash matches the event's; a local package with that hash; otherwise "executed via another contract".
- **The view** is a daily feed. Events an execution logged are folded into its row, and owners and threshold over time are rebuilt from the events. Each row opens to its calls, net owner changes, signers and hashes, rendered like any other transaction (§7).
- Stored as a rebuildable cache (§9.5), left out of Back up. **Rebuild** rescans; **Turn off** deletes it.

## 12. Distribution and release

- **Subdomain gateways only.** A path gateway (`/ipfs/<cid>`) shares one origin across every site on it, so another site could read and change the app's stored data. When the path starts with `/ipfs/` or `/ipns/`, the app **refuses to run**, before `netguard` or any storage access, and links to the subdomain form. The check is in `main.tsx`.
- Each gateway origin has its own storage. Back up and Restore moves data between origins and releases.
- The build is reproducible: `base: './'`, a frozen lockfile, no timestamps.
- `scripts/compute-cid.ts` computes the release CID locally in one directory traversal with settings matching omnipin's. **CI fails if omnipin's CID differs.** The process is in `RELEASE.md`.

## 13. Testing

- **Unit tests** (Vitest) cover the pure code in `src/core` and the schemas against published vectors and real chain data, plus `netguard`, storage and the feature programs.
- **Integration tests** (`test/integration/`) check our assumptions against Mainnet (§4.4) and need `MAINNET_RPC_URL`.
- Automated signing uses throwaway keys and `eth_simulateV1` state overrides. **Never real keys.**

## 14. Security notes

What each rule defends against:

- **A UI showing one transaction while another is signed** (Bybit, Radiant, WazirX): the three hashes always visible, the independent Verify page, safety rules computed from decoded calldata, the red delegatecall rule with typed confirmation, and "unverified" for anything undecodable.
- **A swapped-out frontend:** IPFS and local distribution.
- **A poisoned package:** hashes recomputed, signatures recovered, no labels or names carried.
- **Registry poisoning:** descriptors pinned to a commit and checked by hash.
- **A same-origin gateway tampering with storage:** refusing path gateways, and Schema-decoded storage.
- **A contract pretending to be a Safe:** proxy and singleton code hashes.
- **A compromised dependency:** the release-age rule (§16), the frozen lockfile, and `netguard` blocking anything that calls home.
- **Inconsistent RPC reads:** the pinned block.

## 15. References

- Safe contracts and deployments: [safe-smart-account](https://github.com/safe-global/safe-smart-account), [safe-deployments](https://github.com/safe-global/safe-deployments), [safe-tx-hashes-util](https://github.com/pcaversaccio/safe-tx-hashes-util)
- Clear signing: [ERC-7730](https://eips.ethereum.org/EIPS/eip-7730), its [registry](https://github.com/ethereum/clear-signing-erc7730-registry), the [library](https://github.com/sourcifyeth/clear-signing)
- [whatsabi](https://github.com/shazow/whatsabi), [reverse-evm-indexer](https://github.com/gskril/reverse-evm-indexer), [omnipin](https://github.com/omnipin/omnipin), [Uniswap Token Lists](https://github.com/Uniswap/token-lists)
- The RFP that prompted this: [Production-Ready Local-First Safe UI](https://initiatives.thedao.fund/initiative/production-ready-local-first-safe-ui)

## 16. Dependencies

- `bunfig.toml` sets `minimumReleaseAge = 172800`: only package versions published at least two days ago are installed. Exceptions go in `minimumReleaseAgeExcludes` with a comment saying why.
- `bun.lock` is committed and CI installs with `--frozen-lockfile`.
- A dependency installed from a commit (`reverse-evm-indexer`) has no publish time, so it is pinned to a reviewed commit; bumping it means reviewing the new one.
- Don't add a dependency §9.1 doesn't list without agreeing it first.
