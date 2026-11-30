// Messages between the main thread and the history worker (SPEC §11).
import type { Policy } from '@/netguard/guard'
import type { EntryPatch, NewEntry } from '@/netguard/log'
import type { ScanProgress, ScanTarget } from './scanner'

export type ToWorker = {
  readonly type: 'start'
  readonly target: ScanTarget
  readonly policy: Policy
}

export type FromWorker =
  /** The worker's network log, merged into the main thread's (SPEC §8.1). */
  | { readonly type: 'net-entry'; readonly id: number; readonly entry: NewEntry }
  | { readonly type: 'net-update'; readonly id: number; readonly patch: EntryPatch }
  /** Includes `following` while another tab holds this Safe's scan. */
  | { readonly type: 'progress'; readonly progress: ScanProgress }
  | { readonly type: 'done' }
  | { readonly type: 'error'; readonly message: string }

/** Tells other tabs a Safe's stored history was reset or turned off, so they re-read it. */
export interface Changed {
  readonly key: string
}

export const CHANNEL = 'plainsafe:history'
