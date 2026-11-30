// The execution flow as one explicit state machine (SPEC §3.8):
//
//   idle → estimating → wallet → pending → done
//                                   ↓ ↑ (check again)
//                               unconfirmed
//
// Once the wallet has sent the transaction its hash is never forgotten: if the receipt can't be
// read (or the result can't be stored) the state is `unconfirmed`, and running the flow again
// waits for that same transaction instead of sending another. The state is kept per package,
// outside any component, so leaving the review screen and coming back shows the same step.
import type { Hex } from 'viem'
import { type KeyedStore, keyedStore } from '@/lib/keyed-store'

export type ExecState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'estimating' | 'wallet' }
  | { readonly kind: 'pending'; readonly txHash: Hex }
  | Unconfirmed
  | { readonly kind: 'done'; readonly txHash: Hex; readonly outcome: 'executed' | 'failed' }

/** Sent, but we couldn't learn what happened to it. */
interface Unconfirmed {
  readonly kind: 'unconfirmed'
  readonly txHash: Hex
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
  readonly logs: readonly L[]
}

export interface ExecutionSteps<L> {
  /** Estimate gas and send from the wallet; resolves with the transaction hash. */
  readonly send: (onStep: (step: 'estimating' | 'wallet') => void) => Promise<Hex>
  readonly waitForReceipt: (txHash: Hex) => Promise<Receipt<L>>
  /** ExecutionSuccess or ExecutionFailure for this safeTxHash in the receipt's logs. */
  readonly outcome: (logs: readonly L[]) => 'executed' | 'failed' | undefined
  /** Store the result on the package. */
  readonly record: (result: { status: 'executed' | 'failed'; txHash: Hex }) => Promise<void>
  readonly describeError: (e: unknown) => string
}

/**
 * Run (or resume) one package's execution. `resend` sends a new transaction even though an
 * earlier one is unconfirmed, for when that one was dropped.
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
  const earlier = start.kind === 'unconfirmed' ? start : undefined

  let txHash: Hex
  if (earlier && !options.resend) {
    txHash = earlier.txHash
  } else {
    try {
      txHash = await steps.send((kind) => store.set(key, { kind }))
    } catch (e) {
      // Nothing new was sent: back to where we were
      store.set(key, earlier ?? { kind: 'idle' })
      throw e
    }
  }
  store.set(key, { kind: 'pending', txHash })
  const unconfirmed = (e: unknown) =>
    store.set(key, { kind: 'unconfirmed', txHash, reason: steps.describeError(e) })

  let receipt: Receipt<L>
  try {
    receipt = await steps.waitForReceipt(txHash)
  } catch (e) {
    unconfirmed(e)
    throw e
  }
  if (receipt.status === 'reverted') {
    store.set(key, { kind: 'idle' })
    throw new Error(`The transaction ${txHash} reverted onchain. Nothing was executed.`)
  }
  const outcome = steps.outcome(receipt.logs)
  if (!outcome) {
    store.set(key, { kind: 'idle' })
    throw new Error(`Transaction ${txHash} succeeded, but it didn't execute this Safe transaction.`)
  }
  try {
    await steps.record({ status: outcome, txHash })
  } catch (e) {
    // It executed, but that isn't stored yet: checking again reads the receipt and stores it
    unconfirmed(e)
    throw e
  }
  store.set(key, { kind: 'done', txHash, outcome })
  return { hash: txHash, outcome }
}
