import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { Address, Hex } from 'viem'
import type { VerifiedPackage } from '@/core/package'
import { run } from '@/effect/run'
import { saveSigned } from '@/features/queue/save-signed'
import { deletePackage, getPackage, listPackages, savePackage } from '@/features/queue/store'
import type { PackageSignature, SafeTxPackage } from '@/schemas/package'
import type { PackageSource } from '@/schemas/stored-package'
import { keys } from './keys'

export function usePackage(chainId: number, safe: Address, safeTxHash: Hex) {
  return useQuery({
    queryKey: keys.package(chainId, safe, safeTxHash),
    queryFn: () => run(getPackage(chainId, safe, safeTxHash)),
    staleTime: Number.POSITIVE_INFINITY,
  })
}

export function usePackages(chainId: number, safe: Address) {
  return useQuery({
    queryKey: keys.packages(chainId, safe),
    queryFn: () => run(listPackages(chainId, safe)),
    staleTime: Number.POSITIVE_INFINITY,
  })
}

/**
 * `source` is recorded the first time a package is saved (SPEC §3.9). `owners`, the Safe's current
 * owners, let a merge over the signature cap drop non-owner signatures (savePackage).
 */
export function useSavePackage(source: PackageSource) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ v, owners }: { v: VerifiedPackage; owners?: readonly Address[] | undefined }) =>
      run(savePackage(v, source, owners)),
    onSuccess: (_, { v }) =>
      queryClient.invalidateQueries({ queryKey: keys.packages(v.pkg.chainId, v.pkg.safe) }),
  })
}

/**
 * Save a package with the wallet's new signatures (saveSigned). Over the signature cap, the owners
 * that prune non-owner signatures are re-read at a fresh block, not taken from the review.
 */
export function useSaveSigned(source: PackageSource) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ pkg, added }: { pkg: SafeTxPackage; added: readonly PackageSignature[] }) =>
      run(saveSigned(pkg, added, source)),
    onSuccess: (v) =>
      queryClient.invalidateQueries({ queryKey: keys.packages(v.pkg.chainId, v.pkg.safe) }),
  })
}

export function useDeletePackage(chainId: number, safe: Address) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (safeTxHash: Hex) => run(deletePackage(chainId, safe, safeTxHash)),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: keys.packages(chainId, safe) }),
  })
}
