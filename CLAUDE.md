# Plain Safe

A static, local-first web UI for Safe multisigs. **`SPEC.md` is the source of truth**: read the relevant section before changing anything. If it is wrong or incomplete, stop and ask. When a change is agreed, update it in the same commit, keep it short, and keep its section numbers stable (code comments cite them).

## Rules that must not be broken

- **Network:** the RPC is the only default outbound request. `netguard` is imported first in `boot.tsx` and first in every worker. Never add a hosted API, analytics or telemetry. Opt-in capabilities are SPEC §8.2 only.
- **Storage:** anything persistent goes through the IndexedDB `Storage` service (SPEC §9.5), decoded with Effect Schema on read. No `localStorage` or `sessionStorage`.
- **Safety:** warnings come from decoded calldata, never from clear-signing descriptor text (SPEC §7.4). Safes are verified by proxy and singleton code hash, never by `VERSION()` (SPEC §4.2). Imported hashes are always recomputed, and the three hashes are visible on every review screen.
- **Layers:** components never call viem or Effect directly. Reads go through query hooks in `src/queries/`; wagmi is for the wallet only; `src/core/` is pure TS. Effect only as SPEC §9.2 allows.
- **Dependencies:** don't add one SPEC §9.1 doesn't list without asking. `bunfig.toml` enforces a two-day release age.
- **Tests:** signing uses throwaway viem accounts and `eth_simulateV1` state overrides. Never real keys.
- **Library APIs:** check the installed version in `node_modules`. Don't guess.

## Working

- Unit tests are `bun run test` (not `bun test`, which is Bun's own runner). The other scripts are in `package.json`.
- Before each commit: `bun run test`, `bun run lint`, `bun run typecheck`, and for UI or network changes, run the app and check the network log shows only the RPC.
- Small, focused commits.
