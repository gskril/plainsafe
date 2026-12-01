// Onchain history (SPEC §11, §9.5): a rebuildable cache, left out of Back up.
import { Schema } from 'effect'
import { Address, ChainId, type Hex } from './common'

const BlockNumber = Schema.String.pipe(Schema.pattern(/^\d{1,20}$/))
const ArgValue = Schema.Union(
  Schema.String.pipe(Schema.maxLength(300_000)),
  Schema.Number,
  Schema.Boolean,
  Schema.Array(Schema.String.pipe(Schema.maxLength(100))).pipe(Schema.maxItems(1000)),
)

/** What the scan keeps for each log: the decoded Safe event (the indexer's `map`). */
export const SafeEventValue = Schema.Struct({
  name: Schema.String.pipe(Schema.maxLength(64)),
  args: Schema.Record({ key: Schema.String.pipe(Schema.maxLength(64)), value: ArgValue }),
  /** For looking the transaction up by block when the node has no transaction index. */
  transactionIndex: Schema.optional(Schema.Int.pipe(Schema.nonNegative())),
})
export type SafeEventValue = typeof SafeEventValue.Type

/** A Safe event as the feed shows it: the stored value with where it was logged. */
export interface HistoryEvent extends SafeEventValue {
  readonly blockNumber: string
  readonly logIndex: number
  readonly transactionHash: typeof Hex.Type
  /** The block's timestamp in seconds (absent when its header couldn't be read). */
  readonly timestamp?: string
}

/** A Safe with onchain history turned on. Turning history off deletes it. */
export const HistorySafe = Schema.Struct({
  chainId: ChainId,
  safe: Address,
  version: Schema.String.pipe(Schema.maxLength(16)),
  floor: Schema.optional(BlockNumber),
})
export type HistorySafe = typeof HistorySafe.Type

export const historyKey = (chainId: number, safe: string) => `${chainId}:${safe.toLowerCase()}`
