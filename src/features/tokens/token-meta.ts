// Token symbol and decimals over RPC (SPEC §3.3: decimals from the list or from RPC).
import { Effect } from 'effect'
import { type Address, erc20Abi, getAddress } from 'viem'
import { RpcError } from '@/effect/errors'
import { clientFor, rpcCall } from '@/effect/rpc'

interface TokenMeta {
  readonly address: Address
  readonly symbol: string
  readonly name?: string
  readonly decimals: number
}

export const tokenMeta = (chainId: number, token: Address) =>
  Effect.gen(function* () {
    const address = getAddress(token)
    const { client, endpoint, deployless } = yield* clientFor(chainId, 'token-meta')
    const [symbol, name, decimals] = yield* rpcCall(endpoint, () =>
      client.multicall({
        contracts: [
          { address, abi: erc20Abi, functionName: 'symbol' },
          { address, abi: erc20Abi, functionName: 'name' },
          { address, abi: erc20Abi, functionName: 'decimals' },
        ],
        allowFailure: true,
        deployless,
      }),
    )
    if (decimals.status !== 'success') {
      return yield* new RpcError({
        endpoint,
        message: `${address} doesn't look like an ERC-20 token (no decimals()).`,
      })
    }
    return {
      address,
      decimals: decimals.result,
      symbol: symbol.status === 'success' ? symbol.result.slice(0, 32) : '???',
      ...(name.status === 'success' ? { name: name.result.slice(0, 64) } : {}),
    } satisfies TokenMeta
  })
