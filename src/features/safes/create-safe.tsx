// Create a Safe (SPEC §3.14): chain, owners, threshold → review (official contracts checked by
// code hash, the new address known in advance) → the wallet sends one transaction to Safe's
// factory → the new Safe is checked like any added one and saved to My Safes.
import { ExternalLink, Plus, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { type Address, bytesToHex } from 'viem'
import { useConnection } from 'wagmi'
import { useLocation } from 'wouter'
import { explorerUrl } from '@/chains'
import { AddressView } from '@/components/address'
import { AddressField } from '@/components/inputs'
import { Select } from '@/components/select'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  type CreateVersion,
  type CreationPlan,
  ownersProblem,
  planCreation,
} from '@/core/create-safe'
import { describeError } from '@/lib/errors'
import { shortAddress } from '@/lib/format'
import { useKeyed } from '@/lib/keyed-store'
import { useResolvedAddress } from '@/queries/ens'
import { useCreationCheck, useCreationVersion } from '@/queries/safes'
import { useChain, useLoadedSettings } from '@/queries/settings'
import { AddTabs, ChainPicker } from './add-safe'
import {
  type CreateState,
  creationKey,
  creations,
  isCreating,
  locksForm,
  useCreateSafe,
} from './use-create-safe'

interface OwnerInput {
  readonly id: number
  readonly text: string
  readonly address?: Address | undefined
}

/** A fresh random saltNonce per form, so the same owners can create more than one Safe. */
const randomSaltNonce = () => BigInt(bytesToHex(crypto.getRandomValues(new Uint8Array(32))))

const CREATE_BUTTON: Record<CreateState['step'], string> = {
  idle: 'Create Safe',
  checking: 'Checking…',
  wallet: 'Confirm in your wallet…',
  pending: 'Creating…',
  unconfirmed: 'Check again',
  verifying: 'Checking the new Safe…',
  done: 'Open the new Safe',
}

export function CreateSafe() {
  const settings = useLoadedSettings()
  const connection = useConnection()
  const [chainId, setChainId] = useState<number | undefined>(settings.chains[0]?.id)
  const [owners, setOwners] = useState<readonly OwnerInput[]>(() => [
    { id: 0, text: connection.address ?? '' },
  ])
  const [nextId, setNextId] = useState(1)
  const [threshold, setThreshold] = useState(1)
  const [name, setName] = useState('')
  const [saltNonce] = useState(randomSaltNonce)
  const [reviewing, setReviewing] = useState(false)

  const t = Math.min(threshold, owners.length)
  const addresses = owners.map((o) => o.address)
  const complete = addresses.every((a): a is Address => !!a)
  const problem = complete ? ownersProblem(addresses, t) : undefined
  // The newest Safe version deployed on the chain. The predicted address depends on it, so the
  // first answer per chain is pinned for this form: a later refetch (a restore invalidates every
  // query) can't swap the address, and the lock, under a creation already sent.
  const version = useCreationVersion(chainId)
  const [pinned, setPinned] = useState<Readonly<Record<number, CreateVersion>>>({})
  const found = version.data
  useEffect(() => {
    if (chainId !== undefined && found)
      setPinned((p) => (p[chainId] ? p : { ...p, [chainId]: found }))
  }, [chainId, found])
  const chainVersion = chainId === undefined ? undefined : (pinned[chainId] ?? found)
  const plan =
    chainId !== undefined && chainVersion && complete && !problem
      ? planCreation({
          chainId,
          version: chainVersion,
          owners: addresses,
          threshold: t,
          saltNonce,
        })
      : undefined

  // Any edit goes back to the form: the review is always of what's shown
  const edit =
    <A extends unknown[]>(f: (...a: A) => void) =>
    (...a: A) => {
      f(...a)
      setReviewing(false)
    }
  const setOwner = (id: number, patch: Partial<OwnerInput>) =>
    setOwners((list) => list.map((o) => (o.id === id ? { ...o, ...patch } : o)))
  // While a creation is under way, or sent and not yet confirmed, the form is locked: its review
  // must stay the one being sent
  const busy = locksForm(useKeyed(creations, plan ? creationKey(plan) : ''))

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-6 px-4 py-8">
      <h1 className="text-xl font-semibold">Add a Safe</h1>
      <AddTabs current="new" />
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault()
          if (plan) setReviewing(true)
        }}
      >
        <fieldset disabled={busy} className="flex min-w-0 flex-col gap-4">
          <ChainPicker value={chainId} onChange={edit(setChainId)} />
          <div className="flex flex-col gap-3">
            {owners.map((o, i) => (
              <OwnerRow
                key={o.id}
                chainId={chainId ?? 1}
                label={`Owner ${i + 1}`}
                text={o.text}
                onText={edit((text: string) => setOwner(o.id, { text }))}
                onResolved={(address) => setOwner(o.id, { address })}
                onRemove={
                  owners.length > 1
                    ? edit(() => setOwners((l) => l.filter((x) => x.id !== o.id)))
                    : undefined
                }
              />
            ))}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="self-start"
              onClick={edit(() => {
                setOwners((l) => [...l, { id: nextId, text: '' }])
                setNextId((n) => n + 1)
              })}
            >
              <Plus /> Add owner
            </Button>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="threshold">Signatures needed</Label>
            <div className="flex items-center gap-2 text-sm">
              <Select
                id="threshold"
                value={t}
                onChange={(e) => edit(setThreshold)(Number(e.target.value))}
                className="w-20"
              >
                {owners.map((o, i) => (
                  <option key={o.id} value={i + 1}>
                    {i + 1}
                  </option>
                ))}
              </Select>
              <span className="text-muted-foreground">
                of {owners.length} owner{owners.length === 1 ? '' : 's'}
              </span>
            </div>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="safe-name">Name (optional, saved to your address book)</Label>
            <Input
              id="safe-name"
              value={name}
              maxLength={64}
              onChange={(e) => setName(e.target.value)}
              placeholder="Team treasury"
            />
          </div>
          {problem && <p className="text-sm text-destructive">{problem}</p>}
          {!chainVersion && version.isLoading && (
            <p className="text-sm text-muted-foreground">
              Checking Safe's contracts on this chain…
            </p>
          )}
          {!chainVersion && version.error && (
            <div className="flex flex-col items-start gap-2">
              <p className="text-sm text-destructive">{describeError(version.error)}</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={version.isFetching}
                onClick={() => version.refetch()}
              >
                Try again
              </Button>
            </div>
          )}
          {!reviewing && (
            <Button type="submit" className="self-start" disabled={!plan}>
              Review
            </Button>
          )}
        </fieldset>
      </form>
      {reviewing && plan && <Review plan={plan} name={name} />}
    </div>
  )
}

function OwnerRow(props: {
  chainId: number
  label: string
  text: string
  onText: (text: string) => void
  onResolved: (address: Address | undefined) => void
  onRemove?: () => void
}) {
  const resolved = useResolvedAddress(props.chainId, props.text)
  // biome-ignore lint/correctness/useExhaustiveDependencies: report only when the address changes
  useEffect(() => props.onResolved(resolved.address), [resolved.address])
  return (
    <div className="flex items-start gap-2">
      <div className="min-w-0 flex-1">
        <AddressField
          label={props.label}
          chainId={props.chainId}
          value={props.text}
          onChange={props.onText}
        />
      </div>
      {props.onRemove && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="mt-6"
          aria-label={`Remove ${props.label.toLowerCase()}`}
          onClick={props.onRemove}
        >
          <X />
        </Button>
      )}
    </div>
  )
}

function Review({ plan, name }: { plan: CreationPlan; name: string }) {
  const connection = useConnection()
  const check = useCreationCheck(plan, connection.address)
  const create = useCreateSafe(plan)
  const { state } = create
  // Once a transaction is sent, the pre-send check no longer applies (the address is taken)
  const sent = 'txHash' in state
  const [, navigate] = useLocation()
  const chain = useChain(plan.chainId)
  const chainName = chain?.name ?? `chain ${plan.chainId}`
  const { version, l2, singleton, factory, fallbackHandler } = plan.contracts
  const txLink = 'txHash' in state && chain ? explorerUrl(chain, 'tx', state.txHash) : undefined

  return (
    <Card data-testid="create-review">
      <CardHeader>
        <CardTitle>Review</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-5 text-sm">
        <div className="flex flex-col gap-1">
          <span className="text-muted-foreground">Your new Safe on {chainName}</span>
          <span className="font-mono break-all" data-testid="predicted-address">
            {plan.address}
          </span>
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-muted-foreground">
            {plan.threshold} of {plan.owners.length} must sign
          </span>
          <ul className="flex flex-col gap-1">
            {plan.owners.map((o) => (
              <li key={o}>
                <AddressView chainId={plan.chainId} address={o} />
              </li>
            ))}
          </ul>
        </div>
        <div className="flex flex-col gap-1">
          <span>
            {singleton.contractName} v{version}{' '}
            <span className="text-muted-foreground">
              {l2
                ? '(the edition for L2s: it emits an event for each transaction)'
                : '(the edition for Mainnet and Sepolia)'}
            </span>
          </span>
          <span className="text-xs text-muted-foreground">
            Factory {shortAddress(factory.address)} · fallback handler{' '}
            {shortAddress(fallbackHandler.address)} · no modules, no guard
          </span>
        </div>

        <div data-testid="create-check" data-status={check.status} hidden={sent}>
          {check.isPending && (
            <p className="text-muted-foreground">Checking Safe's contracts on {chainName}…</p>
          )}
          {check.error && <p className="text-destructive">{describeError(check.error)}</p>}
          {check.data && (
            <p className="text-emerald-700 dark:text-emerald-400">
              The factory, singleton and fallback handler match Safe's official code, and the
              factory creates exactly this address.
            </p>
          )}
        </div>

        {!connection.address && !sent && (
          <p className="text-muted-foreground">Connect a wallet to pay the gas and create it.</p>
        )}
        {create.error && (
          <p className="text-destructive" data-testid="create-error">
            {describeError(create.error).split('\n')[0]}
          </p>
        )}
        {(state.step === 'pending' || state.step === 'unconfirmed') && (
          <p className="break-all">
            {state.step === 'pending' ? 'Waiting for' : 'Sent as'} {state.txHash}
            {state.step === 'pending'
              ? '…'
              : '. Check again to finish adding the Safe; the form stays locked until then.'}{' '}
            {txLink && (
              <a
                href={txLink}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 underline"
              >
                explorer <ExternalLink className="size-3" />
              </a>
            )}
          </p>
        )}
        <Button
          className="self-start"
          data-testid="create-safe"
          disabled={isCreating(state) || (!sent && (!connection.address || !check.data))}
          onClick={() =>
            create.mutate(
              { name },
              { onSuccess: () => navigate(`/safe/${plan.chainId}/${plan.address}`) },
            )
          }
        >
          {CREATE_BUTTON[state.step]}
        </Button>
        {state.step === 'unconfirmed' && connection.address && (
          <div className="flex flex-col items-start gap-1">
            <Button
              variant="outline"
              size="sm"
              data-testid="create-resend"
              onClick={() =>
                create.mutate(
                  { name, resend: true },
                  { onSuccess: () => navigate(`/safe/${plan.chainId}/${plan.address}`) },
                )
              }
            >
              Send again
            </Button>
            <p className="text-xs text-muted-foreground">
              Only if your wallet shows that transaction was dropped. If both are mined, the second
              one fails and its gas is wasted.
            </p>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
