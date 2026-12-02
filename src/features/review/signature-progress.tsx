// Signature progress (SPEC §3.4 item 7): checked against the *current* owners (SPEC §5.3).
import { AddressView } from '@/components/address'
import { classifySigners, type RejectedSignature } from '@/core/package'
import type { ExecutionApproval } from '@/core/signatures'
import type { SafeSnapshot } from '@/features/safes/load-safe'
import { cn } from '@/lib/utils'
import type { PackageSignature } from '@/schemas/package'

// A column narrow enough on a phone to leave the names room; "✓ approved onchain" wraps there
const STATUS = 'w-24 shrink-0 sm:w-36'

const LABEL: Record<ExecutionApproval, string> = {
  signed: '✓ signed',
  approved: '✓ approved onchain',
  executed: '✓ executed',
}

export function SignatureProgress(props: {
  chainId: number
  safe?: SafeSnapshot | undefined
  signatures: readonly PackageSignature[]
  rejected?: readonly RejectedSignature[]
  /** Owners who approved the hash onchain (approveHash, SPEC §5.2). */
  approvedBy?: readonly string[] | undefined
  /** From the recorded execution's calldata, keyed by lowercase address (SPEC §3.4). */
  executedWith?: ReadonlyMap<string, ExecutionApproval> | undefined
}) {
  const { safe, signatures } = props
  const { owners: valid, nonOwners } = classifySigners(signatures, safe?.owners)
  // Each owner once: a signature in the package first, then what the execution carried, then an
  // onchain approval
  const status = new Map<string, ExecutionApproval>()
  for (const s of valid) status.set(s.signer.toLowerCase(), 'signed')
  for (const o of safe?.owners ?? []) {
    const k = o.toLowerCase()
    const part = props.executedWith?.get(k)
    if (part && !status.has(k)) status.set(k, part)
  }
  for (const a of props.approvedBy ?? []) {
    const k = a.toLowerCase()
    if (!status.has(k)) status.set(k, 'approved')
  }
  const counted = (safe?.owners ?? []).filter((o) => status.has(o.toLowerCase())).length
  return (
    <section className="flex flex-col gap-2 rounded-lg border p-4" data-testid="signatures">
      <h2 className="font-medium">
        Signatures{' '}
        {safe?.threshold !== undefined && (
          <span data-testid="signature-count">
            {counted} of {safe.threshold.toString()}
          </span>
        )}
      </h2>
      {!safe?.owners && <p className="text-sm text-muted-foreground">Owners not loaded yet.</p>}
      <ul className="flex flex-col gap-1.5 text-sm">
        {safe?.owners?.map((o) => {
          const s = status.get(o.toLowerCase())
          return (
            <li key={o} className="flex items-baseline gap-2">
              <span
                className={cn(
                  STATUS,
                  s ? 'text-emerald-700 dark:text-emerald-400' : 'text-muted-foreground',
                )}
              >
                {s ? LABEL[s] : 'not signed'}
              </span>
              <AddressView chainId={props.chainId} address={o} wrap />
            </li>
          )
        })}
        {safe?.owners &&
          nonOwners.map((s) => (
            <li
              key={s.signer}
              className="flex items-baseline gap-2 text-amber-700 dark:text-amber-400"
            >
              <span className={STATUS}>ignored</span>
              <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                <AddressView chainId={props.chainId} address={s.signer} wrap />
                <span>signature from non-owner</span>
              </span>
            </li>
          ))}
        {props.rejected?.map((r) => (
          <li key={r.signer} className="text-destructive">
            Rejected signature claimed by {r.signer}: {r.reason}.
          </li>
        ))}
      </ul>
    </section>
  )
}
