// The app's one ManagedRuntime (SPEC §9.2). Programs are run through `run` (run.ts).
import { Layer, ManagedRuntime } from 'effect'
import { StorageLive } from '@/storage/service'
import { RpcLive } from './rpc'

export const runtime = ManagedRuntime.make(Layer.mergeAll(StorageLive, RpcLive))
