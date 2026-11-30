// A small in-memory store of one state per key, readable from any component. For progress that
// must outlive the screen that started it (a sent transaction, say). Never persisted.
import { useSyncExternalStore } from 'react'

export interface KeyedStore<S> {
  readonly get: (key: string) => S
  readonly set: (key: string, state: S) => void
  readonly subscribe: (listener: () => void) => () => void
}

export function keyedStore<S>(initial: S): KeyedStore<S> {
  const states = new Map<string, S>()
  const listeners = new Set<() => void>()
  return {
    get: (key) => states.get(key) ?? initial,
    set(key, state) {
      states.set(key, state)
      for (const l of listeners) l()
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

export const useKeyed = <S>(store: KeyedStore<S>, key: string): S =>
  useSyncExternalStore(store.subscribe, () => store.get(key))
