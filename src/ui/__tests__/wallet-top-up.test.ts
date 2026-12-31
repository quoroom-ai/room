import { describe, expect, it } from 'vitest'
import { CHAIN_CONFIGS } from '../../shared/constants'
import { getUsdcBridge, topUpNetworks, topUpTokens } from '../lib/wallet-top-up'

const wallet = { roomId: 7, chain: 'base', address: '0x' + 'ab'.repeat(20) }

describe('room wallet top-up', () => {
  it('lists only networks and tokens checked by the balance service', () => {
    expect(topUpNetworks).toBe('Base, Ethereum, Arbitrum, Optimism, Polygon')
    expect(topUpTokens).toBe('USDC, USDT')
  })

  it('requires an explicit build setting and never uses an arbitrary URL', () => {
    expect(getUsdcBridge(7, wallet)).toBeNull()
    expect(getUsdcBridge(7, wallet, 'https://example.com')).toBeNull()
    expect(getUsdcBridge(7, wallet, 'bitpont')).toBe('https://www.bitpont.com/bridge/solana/usdc/base/usdc/')
  })

  it('does not offer a quote for a missing or stale wallet', () => {
    expect(getUsdcBridge(null, wallet, 'bitpont')).toBeNull()
    expect(getUsdcBridge(7, null, 'bitpont')).toBeNull()
    expect(getUsdcBridge(8, wallet, 'bitpont')).toBeNull()
  })

  it('excludes testnets and invalid addresses', () => {
    expect(getUsdcBridge(7, { ...wallet, chain: 'base-sepolia' }, 'bitpont')).toBeNull()
    for (const address of ['', '0x123', '0x' + '0'.repeat(40)]) {
      expect(getUsdcBridge(7, { ...wallet, address }, 'bitpont')).toBeNull()
    }
  })

  it('hides the fixed route if the tracked Base asset changes', () => {
    const token = CHAIN_CONFIGS.base.tokens.usdc
    CHAIN_CONFIGS.base.tokens.usdc = { ...token, address: wallet.address }
    try {
      expect(getUsdcBridge(7, wallet, 'bitpont')).toBeNull()
    } finally {
      CHAIN_CONFIGS.base.tokens.usdc = token
    }
  })
})
