import { ExternalLink } from 'lucide-react'
import type { Hex } from 'viem'
import { explorerUrl } from '@/chains'
import { cn } from '@/lib/utils'
import { useChain } from '@/queries/settings'

/** A transaction on the chain's explorer. The URL comes from the chain config; never fetched. */
export function ExplorerLink(props: {
  chainId: number
  hash: Hex
  label?: string
  className?: string
}) {
  const chain = useChain(props.chainId)
  const href = chain && explorerUrl(chain, 'tx', props.hash)
  if (!href) return null
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className={cn('inline-flex items-center gap-1 underline', props.className)}
    >
      {props.label ?? 'explorer'} <ExternalLink className="size-3" />
    </a>
  )
}
