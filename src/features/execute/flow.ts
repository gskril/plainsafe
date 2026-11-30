// The execution flow as one explicit state machine (SPEC §3.8):
//
//   idle → estimating → wallet → pending → done
//                                   ↓ ↑ (check again)
//                               unconfirmed
//
// Once the wallet has sent a transaction its hash is never forgotten: if the receipt can't be
// read (or the result can't be stored) the state is `unconfirmed`, and running the flow again
// waits for the transactions already sent instead of sending another. The state is kept per package,
// outside any component, so leaving the review screen and coming back shows the same step.
import type { Hex } from 'viem'
import { type KeyedStore, keyedStore } from '@/lib/keyed-store'

export type ExecState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'estimating' | 'wallet' }
  | { readonly kind: 'pending'; readonly txHashes: readonly Hex[] }
  | Unconfirmed
  | { readonly kind: 'done'; readonly txHash: Hex; readonly outcome: 'executed' | 'failed' }

/**
 * Sent, but we couldn't learn what happened. Every transaction sent for this package is kept,
 * oldest first: after a "Send again", either one may be the one that executes.
 */
interface Unconfirmed {
  readonly kind: 'unconfirmed'
  readonly txHashes: readonly Hex[]
  readonly reason: string
}

export const executions = keyedStore<ExecState>({ kind: 'idle' })
export const executionKey = (chainId: number, safe: string, safeTxHash: string) =>
  `${chainId}:${safe.toLowerCase()}:${safeTxHash.toLowerCase()}`

/** A step the flow is in the middle of: nothing else may start. */
export const isExecuting = (s: ExecState) =>
  s.kind === 'estimating' || s.kind === 'wallet' || s.kind === 'pending'

interface Receipt<L> {
  readonly status: 'success' | 'reverted'
  /** The mined transaction: a replacement's hash if the wallet sped the original up. */
  readonly transactionHash: Hex
  readonly logs: readonly L[]
}

export interface ExecutionSteps<L> {
  /** Switch chain, estimate gas and send from the wallet; resolves with the transaction hash. */
  readonly send: (onStep: (step: 'estimating' | 'wallet') => void) => Promise<Hex>
  readonly waitForReceipt: (txHash: Hex) => Promise<Receipt<L>>
  /** ExecutionSuccess or ExecutionFailure for this safeTxHash in the receipt's logs. */
  readonly outcome: (logs: readonly L[]) => 'executed' | 'failed' | undefined
  /** Store the result on the package. */
  readonly record: (result: { status: 'executed' | 'failed'; txHash: Hex }) => Promise<void>
  readonly describeError: (e: unknown) => string
}

type Settled =
  | { readonly txHash: Hex; readonly outcome: 'executed' | 'failed' }
  | { readonly txHash: Hex; readonly outcome?: undefined; readonly reverted: boolean }

/**
 * The first of `checks` to find the execution. If every one settles without it: undefined when
 * all were read (a final answer), or the error of one that couldn't be.
 */
function firstExecution(checks: readonly Promise<Settled>[]) {
  return new Promise<Settled | undefined>((resolve, reject) => {
    let left = checks.length
    let failed: { e: unknown } | undefined
    let last: Settled | undefined
    const settle = () => {
      if (--left > 0) return
      if (failed) reject(failed.e)
      else resolve(last)
    }
    for (const c of checks)
      c.then(
        (r) => {
          if (r.outcome) return resolve(r)
          last = r
          settle()
        },
        (e) => {
          failed = { e }
          settle()
        },
      )
  })
}

/**
 * Run (or resume) one package's execution. `resend` sends a new transaction even though an
 * earlier one is unconfirmed, for when that one was dropped; the earlier one is still watched.
 */
export async function runExecution<L>(
  store: KeyedStore<ExecState>,
  key: string,
  steps: ExecutionSteps<L>,
  options: { readonly resend?: boolean } = {},
) {
  const start = store.get(key)
  if (isExecuting(start)) throw new Error('This transaction is already being executed.')
  if (start.kind === 'done') return { hash: start.txHash, outcome: start.outcome }
  // With nothing left to watch there's nothing to resume: start over
  const earlier = start.kind === 'unconfirmed' && start.txHashes.length > 0 ? start : undefined

  let txHashes = earlier?.txHashes ?? []
  if (!earlier || options.resend) {
    // Busy from here on, before the first await (the wallet may take a while to switch chains):
    // a second run started meanwhile is refused above
    store.set(key, { kind: 'estimating' })
    try {
      txHashes = [...txHashes, await steps.send((kind) => store.set(key, { kind }))]
    } catch (e) {
      // Nothing new was sent: back to where we were
      store.set(key, earlier ?? { kind: 'idle' })
      throw e
    }
  }
  store.set(key, { kind: 'pending', txHashes })
  const unconfirmed = (hashes: readonly Hex[], e: unknown) =>
    store.set(key, { kind: 'unconfirmed', txHashes: hashes, reason: steps.describeError(e) })

  // Hashes whose receipt hasn't been read. One that was read without the execution is settled
  // for good and needn't be watched again (asking for it again may not even find its receipt,
  // if the wallet replaced it)
  const unread = new Set(txHashes)
  let found: Settled | undefined
  try {
    found = await firstExecution(
      txHashes.map(async (txHash): Promise<Settled> => {
        const receipt = await steps.waitForReceipt(txHash)
        unread.delete(txHash)
        const outcome = receipt.status === 'success' ? steps.outcome(receipt.logs) : undefined
        return outcome
          ? { txHash: receipt.transactionHash, outcome }
          : { txHash: receipt.transactionHash, reverted: receipt.status === 'reverted' }
      }),
    )
  } catch (e) {
    unconfirmed(
      txHashes.filter((h) => unread.has(h)),
      e,
    )
    throw e
  }
  if (!found?.outcome) {
    // Every transaction sent is mined and none executed it: final, so a new one may be sent
    store.set(key, { kind: 'idle' })
    throw new Error(
      found?.reverted
        ? `The transaction ${found.txHash} reverted onchain. Nothing was executed.`
        : `Transaction ${found?.txHash} succeeded, but it didn't execute this Safe transaction.`,
    )
  }
  const { txHash, outcome } = found
  try {
    await steps.record({ status: outcome, txHash })
  } catch (e) {
    // It executed, but that isn't stored yet: checking again reads this receipt and stores it
    unconfirmed([txHash], e)
    throw e
  }
  store.set(key, { kind: 'done', txHash, outcome })
  return { hash: txHash, outcome }
}
