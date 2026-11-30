// Execution (SPEC §3.8): anyone can execute once there are enough owner signatures.
import { ExternalLink } from 'lucide-react'
import type { Address, Hex } from 'viem'
import { useConnection } from 'wagmi'
import { explorerUrl } from '@/chains'
import { Button } from '@/components/ui/button'
import { planExecution } from '@/core/execution'
import type { SafeTx } from '@/core/safe-tx'
import type { Banner } from '@/core/safety-rules'
import { approvalBlocked, CONFIRM_WORD } from '@/features/review/sign-actions'
import type { SafeSnapshot } from '@/features/safes/load-safe'
import { describeError } from '@/lib/errors'
import { shortAddress } from '@/lib/format'
import { useChain } from '@/queries/settings'
import type { PackageSignature } from '@/schemas/package'
import { isExecuting } from './flow'
import { useExecute } from './use-execute'

const latest = (hashes: readonly Hex[]) => hashes[hashes.length - 1] as Hex

export function ExecutePanel(props: {
  chainId: number
  safe: SafeSnapshot
  tx: SafeTx
  safeTxHash: Hex
  signatures: readonly PackageSignature[]
  /** Owners who approved onchain; they count as signatures (SPEC §5.2). */
  approvedBy?: readonly Address[] | undefined
  /**
   * The review's state and typed confirmation. Executing with a pre-validated signature gives the
   * connected owner's approval, so it waits for the same gate as Sign (SPEC §3.8).
   */
  review: { pending: boolean; banners?: readonly Banner[] | undefined; typed: string }
}) {
  const { safe, tx } = props
  const connection = useConnection()
  const chain = useChain(props.chainId)
  const execute = useExecute(props.chainId, safe.address, props.safeTxHash)
  const { state } = execute
  if (!safe.owners || safe.threshold === undefined || safe.nonce === undefined) return null
  if (safe.authenticity.status !== 'verified') return null

  const plan = planExecution({
    signatures: props.signatures,
    owners: safe.owners,
    threshold: safe.threshold,
    executor: connection.address,
    approvedBy: props.approvedBy,
  })
  // Only a new approval is gated: broadcasting enough existing signatures adds none.
  const blocked =
    plan.kind === 'ready' && plan.prevalidatedFor ? approvalBlocked(props.review) : undefined
  const explorer = (hash: Hex) => {
    const href = chain && explorerUrl(chain, 'tx', hash)
    return (
      href && (
        <a
          href={href}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 underline"
        >
          explorer <ExternalLink className="size-3" />
        </a>
      )
    )
  }

  // A transaction that's been sent comes first: what the Safe's nonce says can't hide it
  if (state.kind === 'done') {
    return (
      <p
        className="text-right text-sm text-emerald-700 dark:text-emerald-400"
        data-testid="execute-status"
      >
        {state.outcome === 'executed' ? 'Executed' : 'Executed, but the inner call failed'} in{' '}
        {state.txHash}
      </p>
    )
  }
  if (state.kind === 'pending') {
    return (
      <div className="flex flex-col items-end gap-2" data-testid="execute-panel">
        <p className="text-right text-sm break-all">
          Waiting for {latest(state.txHashes)}… {explorer(latest(state.txHashes))}
        </p>
        <Button size="lg" data-testid="execute" disabled>
          Executing…
        </Button>
      </div>
    )
  }
  if (state.kind === 'unconfirmed') {
    // A resend that adds this owner's approval is gated like Execute. When that's all that
    // stops it, say so rather than leave the button out silently
    const resendable = plan.kind === 'ready' && tx.nonce === safe.nonce
    const canResend = resendable && !!connection.address && !blocked
    const resendHint = !resendable
      ? undefined
      : !connection.address
        ? 'Connect a wallet to send it again if it was dropped.'
        : blocked === 'unconfirmed'
          ? 'unconfirmed'
          : blocked === 'refused'
            ? "Signing is refused for this transaction, so it can't be sent again with your approval."
            : blocked === 'checking'
              ? 'Checking the transaction before it can be sent again…'
              : undefined
    return (
      <div className="flex flex-col items-end gap-2 text-right" data-testid="execute-panel">
        <p className="max-w-md text-sm text-destructive break-all" data-testid="execute-error">
          Sent as {latest(state.txHashes)}
          {state.txHashes.length > 1 &&
            ` (after ${state.txHashes.length - 1} earlier, still watched)`}
          , but Plain Safe couldn't confirm what happened to it: {state.reason}{' '}
          {explorer(latest(state.txHashes))}
        </p>
        {/* A failed Send again leaves the earlier reason in place: show why this try failed */}
        {execute.error && describeError(execute.error).split('\n')[0] !== state.reason && (
          <p className="max-w-md text-sm text-destructive" data-testid="execute-retry-error">
            {describeError(execute.error).split('\n')[0]}
          </p>
        )}
        <Button
          size="lg"
          data-testid="execute-check"
          disabled={execute.isPending}
          onClick={() => execute.mutate({ tx, signatures: '0x' })}
        >
          Check again
        </Button>
        {canResend && plan.kind === 'ready' && (
          <>
            <Button
              variant="outline"
              size="sm"
              data-testid="execute-resend"
              disabled={execute.isPending}
              onClick={() => execute.mutate({ tx, signatures: plan.signatures, resend: true })}
            >
              Send again
            </Button>
            <p className="max-w-md text-xs text-muted-foreground">
              Only send again if your wallet shows that transaction was dropped. If both are mined,
              one of them fails and its gas is wasted.
            </p>
          </>
        )}
        {resendHint && (
          <p className="max-w-md text-xs text-muted-foreground" data-testid="execute-resend-hint">
            {resendHint === 'unconfirmed' ? (
              <>
                If it was dropped, sending again also gives your approval. Type{' '}
                <span className="font-mono font-semibold">{CONFIRM_WORD}</span> above to confirm
                first.
              </>
            ) : (
              resendHint
            )}
          </p>
        )}
      </div>
    )
  }
  if (tx.nonce > safe.nonce) {
    return (
      <p className="text-right text-sm text-muted-foreground">
        Waiting: nonce {safe.nonce.toString()} must execute first.
      </p>
    )
  }
  if (tx.nonce < safe.nonce) {
    return (
      <p className="text-right text-sm text-muted-foreground">
        Nonce {tx.nonce.toString()} is already used onchain (executed or replaced).
      </p>
    )
  }
  if (plan.kind === 'missing') {
    return (
      <p className="text-right text-sm text-muted-foreground">
        {plan.missing} more owner signature{plan.missing === 1 ? '' : 's'} needed before anyone can
        execute.
      </p>
    )
  }
  return (
    <div className="flex flex-col items-end gap-2" data-testid="execute-panel">
      {plan.prevalidatedFor && (
        <p className="text-sm text-muted-foreground">
          As an owner sending the transaction, {shortAddress(plan.prevalidatedFor)} provides the
          last signature by executing.
        </p>
      )}
      {blocked === 'unconfirmed' && (
        <p
          className="max-w-md text-right text-sm text-muted-foreground"
          data-testid="execute-confirm"
        >
          Executing also gives your approval. Type{' '}
          <span className="font-mono font-semibold">{CONFIRM_WORD}</span> above to confirm first.
        </p>
      )}
      {blocked === 'refused' && (
        <p className="text-sm text-muted-foreground">
          Signing is refused for this transaction, so you can't approve it by executing.
        </p>
      )}
      {!connection.address && (
        <p className="text-sm text-muted-foreground">
          Connect any wallet to pay the gas and execute.
        </p>
      )}
      {execute.error && (
        <p className="max-w-md text-right text-sm text-destructive" data-testid="execute-error">
          {describeError(execute.error).split('\n')[0]}
        </p>
      )}
      <Button
        size="lg"
        data-testid="execute"
        disabled={!connection.address || isExecuting(state) || blocked !== undefined}
        onClick={() => execute.mutate({ tx, signatures: plan.signatures })}
      >
        {blocked === 'checking'
          ? 'Checking…'
          : state.kind === 'estimating'
            ? 'Estimating gas…'
            : state.kind === 'wallet'
              ? 'Confirm in your wallet…'
              : 'Execute'}
      </Button>
    </div>
  )
}
