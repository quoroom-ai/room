import { CHAIN_CONFIGS, SUPPORTED_CHAINS, SUPPORTED_TOKENS } from '../../shared/constants'
import type { Wallet } from '../../shared/types'

export const topUpNetworks = SUPPORTED_CHAINS.map(chain => CHAIN_CONFIGS[chain].name).join(', ')
export const topUpTokens = SUPPORTED_TOKENS.map(token => token.toUpperCase()).join(', ')

export function getUsdcBridge(
  roomId: number | null,
  wallet: Pick<Wallet, 'roomId' | 'chain' | 'address'> | null,
  provider?: string
): string | null {
  if (provider !== 'bitpont' || !roomId || wallet?.roomId !== roomId) return null
  if (!/^0x[0-9a-f]{40}$/i.test(wallet.address) || /^0x0{40}$/i.test(wallet.address)) return null
  if (!SUPPORTED_CHAINS.some(chain => chain === wallet.chain)) return null

  // The hosted quote has a fixed destination. Hide it if the balance service changes.
  const base = CHAIN_CONFIGS.base
  const usdc = base?.tokens.usdc
  if (!SUPPORTED_CHAINS.includes('base') || !SUPPORTED_TOKENS.includes('usdc') ||
      base?.chainId !== 8453 || usdc?.decimals !== 6 ||
      usdc.address.toLowerCase() !== '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913') return null
  return 'https://www.bitpont.com/bridge/solana/usdc/base/usdc/'
}
