import { useState, useRef, useEffect } from 'react'
import { usePolling } from '../hooks/usePolling'
import { topUpNetworks, topUpTokens, getUsdcBridge } from '../lib/wallet-top-up'
import { api } from '../lib/client'
import { APP_MODE, getCachedToken } from '../lib/auth'
import {
  ROOM_BALANCE_EVENT_TYPES,
  ROOM_SETTINGS_REFRESH_EVENT_TYPES,
} from '../lib/room-events'
import { storageGet, storageRemove } from '../lib/storage'
import { wsClient, type WsMessage } from '../lib/ws'
import { Select } from './Select'
import { CopyAddressButton } from './CopyAddressButton'
import { PromptDialog } from './PromptDialog'
import { ConfirmDialog } from './ConfirmDialog'
import { RoomSetupGuideModal } from './RoomSetupGuideModal'
import type { Room, Wallet, RevenueSummary, OnChainBalance } from '@shared/types'
import { OBJECTIVE_PLACEHOLDERS } from '../lib/objective-placeholders'

interface RoomSettingsPanelProps {
  roomId: number | null
}

interface QueenStatus {
  running: boolean
  model: string | null
  auth: {
    provider: 'claude_subscription' | 'codex_subscription' | 'openai_api' | 'anthropic_api' | 'gemini_api' | 'ollama_local'
    mode: 'subscription' | 'api' | 'local'
    credentialName: string | null
    envVar: string | null
    hasCredential: boolean
    hasEnvKey: boolean
    ready: boolean
    maskedKey: string | null
  }
}

type ApiKeyFeedback = {
  kind: 'info' | 'success' | 'error'
  text: string
}

type ApiKeyPromptMode = 'validate' | 'save'
type QueenModelSetupPhase = 'starting' | 'installing'
type ProviderName = 'codex' | 'claude'
type ProviderSessionStatus = 'starting' | 'running' | 'completed' | 'failed' | 'canceled' | 'timeout'

interface ProviderSessionLine {
  id: number
  stream: 'stdout' | 'stderr' | 'system'
  text: string
  timestamp: string
}

interface ProviderAuthSession {
  sessionId: string
  provider: ProviderName
  status: ProviderSessionStatus
  command: string
  startedAt: string
  updatedAt: string
  endedAt: string | null
  exitCode: number | null
  verificationUrl: string | null
  deviceCode: string | null
  active: boolean
  lines: ProviderSessionLine[]
}

interface ProviderInstallSession {
  sessionId: string
  provider: ProviderName
  status: ProviderSessionStatus
  command: string
  startedAt: string
  updatedAt: string
  endedAt: string | null
  exitCode: number | null
  active: boolean
  lines: ProviderSessionLine[]
}

interface ProviderStatusEntry {
  installed: boolean
  version?: string
  connected: boolean | null
  requestedAt: string | null
  disconnectedAt: string | null
  authSession: ProviderAuthSession | null
  installRequestedAt: string | null
  installSession: ProviderInstallSession | null
}

interface InlineSpinnerProps {
  label?: string
}

const FREE_LOCAL_MODEL_ID = 'ollama:qwen3-coder:30b'

function InlineSpinner({ label = 'Applying...' }: InlineSpinnerProps): React.JSX.Element {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-text-muted">
      <span className="w-3 h-3 rounded-full border border-border-primary border-t-text-muted animate-spin" />
      {label}
    </span>
  )
}

function getErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : 'Unknown error'
}

const WITHDRAW_CHAINS = [
  { value: 'base', label: 'Base' },
  { value: 'ethereum', label: 'Ethereum' },
  { value: 'arbitrum', label: 'Arbitrum' },
  { value: 'optimism', label: 'Optimism' },
  { value: 'polygon', label: 'Polygon' },
]

const WITHDRAW_TOKENS = [
  { value: 'usdc', label: 'USDC' },
  { value: 'usdt', label: 'USDT' },
]

type WithdrawStep = 'form' | 'processing' | 'success' | 'error'

function WithdrawModal({ roomId, onChainBalance, onClose, onSuccess }: {
  roomId: number
  onChainBalance: OnChainBalance | null
  onClose: () => void
  onSuccess: () => void
}): React.JSX.Element {
  const [step, setStep] = useState<WithdrawStep>('form')
  const [to, setTo] = useState('')
  const [amount, setAmount] = useState('')
  const [chain, setChain] = useState('base')
  const [token, setToken] = useState('usdc')
  const [error, setError] = useState('')
  const [txHash, setTxHash] = useState('')

  const available = onChainBalance?.byChain[chain]?.[token as 'usdc' | 'usdt'] ?? 0

  async function handleSubmit() {
    if (!to || !amount) return
    setStep('processing')
    try {
      const result = await api.wallet.withdraw(roomId, { to, amount, chain, token })
      setTxHash(result.txHash)
      setStep('success')
    } catch (e) {
      setError((e as Error).message || 'Withdraw failed')
      setStep('error')
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50"
      onClick={e => { if (e.target === e.currentTarget) onClose() }}
    >
      <div className="bg-surface-primary rounded-2xl shadow-2xl w-full max-w-sm mx-4 p-6 relative">
        <button
          onClick={onClose}
          className="absolute top-4 right-4 text-text-muted hover:text-text-secondary text-lg leading-none transition-colors"
          aria-label="Close"
        >
          {'\u2715'}
        </button>
        <h2 className="text-lg font-bold text-text-primary mb-4">Withdraw</h2>

        {step === 'form' && (
          <div className="space-y-3">
            <div>
              <label className="text-xs text-text-muted mb-1 block">Recipient address</label>
              <input
                type="text"
                value={to}
                onChange={e => setTo(e.target.value)}
                placeholder="0x..."
                className="w-full text-sm bg-surface-secondary border border-border-primary rounded-lg px-3 py-2 text-text-primary placeholder:text-text-muted focus:outline-none focus:border-interactive"
              />
            </div>
            <div className="flex gap-2">
              <div className="flex-1">
                <label className="text-xs text-text-muted mb-1 block">Chain</label>
                <Select value={chain} onChange={setChain} options={WITHDRAW_CHAINS} />
              </div>
              <div className="flex-1">
                <label className="text-xs text-text-muted mb-1 block">Token</label>
                <Select value={token} onChange={setToken} options={WITHDRAW_TOKENS} />
              </div>
            </div>
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-xs text-text-muted">Amount</label>
                <button
                  type="button"
                  onClick={() => setAmount(available.toString())}
                  className="text-xs text-interactive hover:text-interactive-hover transition-colors"
                >
                  Max: ${available.toFixed(2)}
                </button>
              </div>
              <input
                type="text"
                value={amount}
                onChange={e => setAmount(e.target.value)}
                placeholder="0.00"
                className="w-full text-sm bg-surface-secondary border border-border-primary rounded-lg px-3 py-2 text-text-primary placeholder:text-text-muted focus:outline-none focus:border-interactive"
              />
            </div>
            <button
              onClick={() => { void handleSubmit() }}
              disabled={!to || !amount || parseFloat(amount) <= 0}
              className="w-full py-2 text-sm font-medium text-center text-text-invert bg-interactive hover:bg-interactive-hover rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Withdraw
            </button>
          </div>
        )}

        {step === 'processing' && (
          <div className="flex flex-col items-center py-6 gap-3">
            <span className="w-6 h-6 rounded-full border-2 border-border-primary border-t-interactive animate-spin" />
            <p className="text-sm text-text-secondary">Sending transaction...</p>
          </div>
        )}

        {step === 'success' && (
          <div className="space-y-3">
            <p className="text-sm text-status-success">Withdrawal sent successfully.</p>
            <div className="bg-surface-secondary rounded-lg p-3">
              <div className="text-xs text-text-muted mb-1">Transaction hash</div>
              <code className="text-xs text-text-primary font-mono break-all">{txHash}</code>
            </div>
            <button
              onClick={onSuccess}
              className="w-full py-2 text-sm font-medium text-center text-text-primary bg-surface-tertiary hover:bg-surface-hover rounded-lg transition-colors"
            >
              Done
            </button>
          </div>
        )}

        {step === 'error' && (
          <div className="space-y-3">
            <p className="text-sm text-status-error">{error}</p>
            <div className="flex gap-2">
              <button
                onClick={() => { setError(''); setStep('form') }}
                className="flex-1 py-2 text-sm font-medium text-center text-text-primary bg-surface-tertiary hover:bg-surface-hover rounded-lg transition-colors"
              >
                Try Again
              </button>
              <button
                onClick={onClose}
                className="flex-1 py-2 text-sm font-medium text-center text-text-secondary bg-surface-tertiary hover:bg-surface-hover rounded-lg transition-colors"
              >
                Close
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

export function RoomSettingsPanel({ roomId }: RoomSettingsPanelProps): React.JSX.Element {
  const { data: rooms, refresh } = usePolling<Room[]>(() => api.rooms.list(), 60000)
  const { data: polledWallet, refresh: refreshWallet } = usePolling<Wallet | null>(
    () => roomId ? api.wallet.get(roomId).catch(() => null) : Promise.resolve(null),
    60000
  )
  // Polling retains the last response while the selected room changes.
  const wallet = polledWallet?.roomId === roomId ? polledWallet : null
  const usdcBridge = getUsdcBridge(roomId, wallet, import.meta.env.VITE_USDC_BRIDGE)
  const { data: revenueSummary, refresh: refreshRevenueSummary } = usePolling<RevenueSummary | null>(
    () => roomId ? api.wallet.summary(roomId) : Promise.resolve(null),
    60000
  )
  const { data: onChainBalance, refresh: refreshOnChainBalance } = usePolling<OnChainBalance | null>(
    () => roomId && wallet ? api.wallet.balance(roomId) : Promise.resolve(null),
    90000
  )
  useEffect(() => {
    if (wallet) refreshOnChainBalance()
  }, [wallet, refreshOnChainBalance])
  const { data: providerStatus, refresh: refreshProviderStatus } = usePolling<{
    codex: ProviderStatusEntry
    claude: ProviderStatusEntry
  } | null>(
    () => api.providers.status().catch(() => null),
    120000
  )
  const [roomRuntimeRunning, setRoomRuntimeRunning] = useState<Record<number, boolean>>({})
  const [queenModel, setQueenModel] = useState<Record<number, string | null>>({})
  const [queenAuth, setQueenAuth] = useState<Record<number, QueenStatus['auth'] | null>>({})
  const pendingModelUpdate = useRef(false)

  // Fetch queen status for the selected room only.
  const fetchQueenStatusRef = useRef(async (targetRoom: Room | null) => {
    if (!targetRoom) return
    if (!targetRoom.queenWorkerId) {
      setRoomRuntimeRunning(prev => ({ ...prev, [targetRoom.id]: false }))
      if (!pendingModelUpdate.current) {
        setQueenModel(prev => ({ ...prev, [targetRoom.id]: null }))
        setQueenAuth(prev => ({ ...prev, [targetRoom.id]: null }))
      }
      return
    }

    const q = await api.rooms.queenStatus(targetRoom.id).catch(() => null)
    setRoomRuntimeRunning(prev => ({ ...prev, [targetRoom.id]: q?.running ?? false }))
    if (!pendingModelUpdate.current) {
      setQueenModel(prev => ({ ...prev, [targetRoom.id]: q?.model ?? null }))
      setQueenAuth(prev => ({ ...prev, [targetRoom.id]: q?.auth ?? null }))
    }
  })

  // Sync editingName/editingGoal when selected room changes
  const currentRoom = rooms?.find(r => r.id === roomId) ?? null
  const currentRoomRef = useRef<Room | null>(currentRoom)

  useEffect(() => {
    currentRoomRef.current = currentRoom
  }, [currentRoom])

  // Fetch queen status immediately when selected room is available.
  useEffect(() => {
    if (!currentRoom) return
    void fetchQueenStatusRef.current(currentRoom)
  }, [currentRoom?.id, currentRoom?.queenWorkerId])

  usePolling(async () => {
    if (!currentRoom) return {}
    await fetchQueenStatusRef.current(currentRoom)
    return {}
  }, 60000)

  useEffect(() => {
    if (!roomId) return
    return wsClient.subscribe(`room:${roomId}`, (event: WsMessage) => {
      if (ROOM_SETTINGS_REFRESH_EVENT_TYPES.has(event.type)) {
        void refresh()
        if (currentRoomRef.current) {
          void fetchQueenStatusRef.current(currentRoomRef.current)
        }
      }
      if (ROOM_BALANCE_EVENT_TYPES.has(event.type)) {
        void refreshWallet()
        void refreshRevenueSummary()
        void refreshOnChainBalance()
      }
    })
  }, [refresh, refreshOnChainBalance, refreshRevenueSummary, refreshWallet, roomId])

  useEffect(() => {
    if (!roomId) return
    return wsClient.subscribe('providers', () => {
      void refreshProviderStatus()
    })
  }, [refreshProviderStatus, roomId])

  const [roomOverrides, setRoomOverrides] = useState<Record<number, Partial<Room>>>({})
  const [apiKeyPrompt, setApiKeyPrompt] = useState<{
    roomId: number
    auth: NonNullable<QueenStatus['auth']>
    mode: ApiKeyPromptMode
  } | null>(null)
  const [apiKeyBusyRoomId, setApiKeyBusyRoomId] = useState<number | null>(null)
  const [apiKeyFeedback, setApiKeyFeedback] = useState<Record<number, ApiKeyFeedback | null>>({})
  const [editingName, setEditingName] = useState('')
  const [editingGoal, setEditingGoal] = useState('')
  const [editingQueenNickname, setEditingQueenNickname] = useState('')
  const [keeperUserNumber, setKeeperUserNumber] = useState<string | null>(null)
  const [queenModelBusyRoomId, setQueenModelBusyRoomId] = useState<number | null>(null)
  const [queenModelFeedback, setQueenModelFeedback] = useState<Record<number, ApiKeyFeedback | null>>({})
  const [workerModelFeedback, setWorkerModelFeedback] = useState<Record<number, ApiKeyFeedback | null>>({})
  const [providerFeedback, setProviderFeedback] = useState<Record<number, ApiKeyFeedback | null>>({})
  const [providerAuthSessions, setProviderAuthSessions] = useState<Partial<Record<ProviderName, ProviderAuthSession | null>>>({})
  const [providerInstallSessions, setProviderInstallSessions] = useState<Partial<Record<ProviderName, ProviderInstallSession | null>>>({})
  const [providerAuthBusySessionId, setProviderAuthBusySessionId] = useState<string | null>(null)
  const [providerInstallBusySessionId, setProviderInstallBusySessionId] = useState<string | null>(null)
  const providerAuthUnsubsRef = useRef<Map<string, () => void>>(new Map())
  const providerInstallUnsubsRef = useRef<Map<string, () => void>>(new Map())
  const [queenModelSetup, setQueenModelSetup] = useState<{ roomId: number; phase: QueenModelSetupPhase; startedAt: number } | null>(null)
  const [queenModelSetupTick, setQueenModelSetupTick] = useState<number>(Date.now())
  const [archiveBusy, setArchiveBusy] = useState(false)
  const [archiveError, setArchiveError] = useState<string | null>(null)
  const [showArchiveConfirm, setShowArchiveConfirm] = useState(false)
  const [topUpAddress, setTopUpAddress] = useState<string | null>(null)
  const [showWithdraw, setShowWithdraw] = useState(false)
  const [refreshingBalance, setRefreshingBalance] = useState(false)
  const [showSetupGuide, setShowSetupGuide] = useState(false)
  const [setupGuideInitialPath, setSetupGuideInitialPath] = useState<'local_free' | null>(null)
  const [objectivePlaceholderIdx, setObjectivePlaceholderIdx] = useState(0)
  const [pendingSwitches, setPendingSwitches] = useState<Record<string, boolean>>({})
  const pendingSwitchTokensRef = useRef<Record<string, number>>({})
  const pendingSwitchTimeoutsRef = useRef<Map<string, number>>(new Map())

  useEffect(() => {
    if (currentRoom) {
      setEditingName(currentRoom.name)
      setEditingGoal(currentRoom.goal ?? '')
      setEditingQueenNickname(currentRoom.queenNickname ?? '')
    }
  }, [currentRoom?.name, currentRoom?.goal, currentRoom?.queenNickname, currentRoom?.id])

  useEffect(() => {
    api.settings.get('keeper_user_number').then(v => setKeeperUserNumber(v ?? null)).catch(() => {})
  }, [])

  const previousRoomId = useRef(roomId)
  useEffect(() => {
    if (previousRoomId.current === roomId) return
    previousRoomId.current = roomId
    setTopUpAddress(null)
    setShowWithdraw(false)
    if (roomId) refreshWallet()
  }, [roomId, refreshWallet])

  // Auto-open setup popup flow once immediately after creating a room.
  useEffect(() => {
    if (!roomId) return
    const requestedRoom = storageGet('quoroom_setup_flow_room')
    if (requestedRoom && Number(requestedRoom) === roomId) {
      setSetupGuideInitialPath(null)
      setShowSetupGuide(true)
      storageRemove('quoroom_setup_flow_room')
    }
  }, [roomId])

  useEffect(() => {
    if (!queenModelSetup) return
    const timer = window.setInterval(() => setQueenModelSetupTick(Date.now()), 500)
    return () => window.clearInterval(timer)
  }, [queenModelSetup])

  useEffect(() => {
    const timer = window.setInterval(() => {
      setObjectivePlaceholderIdx((prev) => (prev + 1) % OBJECTIVE_PLACEHOLDERS.length)
    }, 3000)
    return () => window.clearInterval(timer)
  }, [])

  function upsertProviderAuthSession(session: ProviderAuthSession): void {
    setProviderAuthSessions(prev => ({ ...prev, [session.provider]: session }))
  }

  function upsertProviderInstallSession(session: ProviderInstallSession): void {
    setProviderInstallSessions(prev => ({ ...prev, [session.provider]: session }))
  }

  function providerAuthStatusLabel(status: ProviderSessionStatus): string {
    switch (status) {
      case 'starting': return 'Starting'
      case 'running': return 'Waiting for login'
      case 'completed': return 'Connected'
      case 'failed': return 'Failed'
      case 'canceled': return 'Canceled'
      case 'timeout': return 'Timed out'
      default: return status
    }
  }

  function providerInstallStatusLabel(status: ProviderSessionStatus): string {
    switch (status) {
      case 'starting': return 'Starting'
      case 'running': return 'Installing'
      case 'completed': return 'Installed'
      case 'failed': return 'Failed'
      case 'canceled': return 'Canceled'
      case 'timeout': return 'Timed out'
      default: return status
    }
  }

  useEffect(() => {
    if (!providerStatus) return
    setProviderAuthSessions(prev => ({
      codex: providerStatus.codex.authSession ?? prev.codex ?? null,
      claude: providerStatus.claude.authSession ?? prev.claude ?? null,
    }))
    setProviderInstallSessions(prev => ({
      codex: providerStatus.codex.installSession ?? prev.codex ?? null,
      claude: providerStatus.claude.installSession ?? prev.claude ?? null,
    }))
  }, [providerStatus])

  useEffect(() => {
    const unsubs = providerAuthUnsubsRef.current
    const activeSessions = [providerAuthSessions.codex, providerAuthSessions.claude]
      .filter((session): session is ProviderAuthSession => Boolean(session?.active))
    const activeIds = new Set(activeSessions.map((session) => session.sessionId))

    for (const [sessionId, unsubscribe] of [...unsubs.entries()]) {
      if (!activeIds.has(sessionId)) {
        unsubscribe()
        unsubs.delete(sessionId)
      }
    }

    for (const session of activeSessions) {
      if (unsubs.has(session.sessionId)) continue
      const unsubscribe = wsClient.subscribe(`provider-auth:${session.sessionId}`, (event: WsMessage) => {
        if (event.type === 'provider_auth:status') {
          const data = event.data as ProviderAuthSession
          if (!data?.sessionId || !data?.provider) return
          upsertProviderAuthSession(data)
          if (!data.active) void refreshProviderStatus()
          return
        }
        if (event.type === 'provider_auth:line') {
          const data = event.data as {
            sessionId: string
            provider: ProviderName
            id: number
            stream: 'stdout' | 'stderr' | 'system'
            text: string
            timestamp: string
            deviceCode?: string | null
            verificationUrl?: string | null
          }
          if (!data?.sessionId || !data?.provider) return
          setProviderAuthSessions(prev => {
            const current = prev[data.provider]
            if (!current || current.sessionId !== data.sessionId) return prev
            if (current.lines.some((line) => line.id === data.id)) return prev
            const nextLines = [...current.lines, {
              id: data.id,
              stream: data.stream,
              text: data.text,
              timestamp: data.timestamp,
            }]
            return {
              ...prev,
              [data.provider]: {
                ...current,
                updatedAt: data.timestamp,
                lines: nextLines.slice(-300),
                deviceCode: data.deviceCode ?? current.deviceCode,
                verificationUrl: data.verificationUrl ?? current.verificationUrl,
              },
            }
          })
        }
      })
      unsubs.set(session.sessionId, unsubscribe)
    }
  }, [
    providerAuthSessions.codex?.sessionId,
    providerAuthSessions.codex?.active,
    providerAuthSessions.claude?.sessionId,
    providerAuthSessions.claude?.active,
    refreshProviderStatus,
  ])

  useEffect(() => {
    const unsubs = providerInstallUnsubsRef.current
    const activeSessions = [providerInstallSessions.codex, providerInstallSessions.claude]
      .filter((session): session is ProviderInstallSession => Boolean(session?.active))
    const activeIds = new Set(activeSessions.map((session) => session.sessionId))

    for (const [sessionId, unsubscribe] of [...unsubs.entries()]) {
      if (!activeIds.has(sessionId)) {
        unsubscribe()
        unsubs.delete(sessionId)
      }
    }

    for (const session of activeSessions) {
      if (unsubs.has(session.sessionId)) continue
      const unsubscribe = wsClient.subscribe(`provider-install:${session.sessionId}`, (event: WsMessage) => {
        if (event.type === 'provider_install:status') {
          const data = event.data as ProviderInstallSession
          if (!data?.sessionId || !data?.provider) return
          upsertProviderInstallSession(data)
          if (!data.active) void refreshProviderStatus()
          return
        }
        if (event.type === 'provider_install:line') {
          const data = event.data as {
            sessionId: string
            provider: ProviderName
            id: number
            stream: 'stdout' | 'stderr' | 'system'
            text: string
            timestamp: string
          }
          if (!data?.sessionId || !data?.provider) return
          setProviderInstallSessions(prev => {
            const current = prev[data.provider]
            if (!current || current.sessionId !== data.sessionId) return prev
            if (current.lines.some((line) => line.id === data.id)) return prev
            const nextLines = [...current.lines, {
              id: data.id,
              stream: data.stream,
              text: data.text,
              timestamp: data.timestamp,
            }]
            return {
              ...prev,
              [data.provider]: {
                ...current,
                updatedAt: data.timestamp,
                lines: nextLines.slice(-300),
              },
            }
          })
        }
      })
      unsubs.set(session.sessionId, unsubscribe)
    }
  }, [
    providerInstallSessions.codex?.sessionId,
    providerInstallSessions.codex?.active,
    providerInstallSessions.claude?.sessionId,
    providerInstallSessions.claude?.active,
    refreshProviderStatus,
  ])

  useEffect(() => () => {
    const authUnsubs = providerAuthUnsubsRef.current
    for (const unsubscribe of authUnsubs.values()) unsubscribe()
    authUnsubs.clear()
    const installUnsubs = providerInstallUnsubsRef.current
    for (const unsubscribe of installUnsubs.values()) unsubscribe()
    installUnsubs.clear()
  }, [])

  useEffect(() => () => {
    const timeouts = pendingSwitchTimeoutsRef.current
    for (const timeoutId of timeouts.values()) {
      window.clearTimeout(timeoutId)
    }
    timeouts.clear()
  }, [])

  function startSwitchPending(key: string): number {
    const token = (pendingSwitchTokensRef.current[key] ?? 0) + 1
    pendingSwitchTokensRef.current[key] = token
    setPendingSwitches((prev) => ({ ...prev, [key]: true }))

    const existingTimeout = pendingSwitchTimeoutsRef.current.get(key)
    if (existingTimeout) window.clearTimeout(existingTimeout)
    const timeoutId = window.setTimeout(() => {
      if (pendingSwitchTokensRef.current[key] !== token) return
      setPendingSwitches((prev) => {
        if (!prev[key]) return prev
        const next = { ...prev }
        delete next[key]
        return next
      })
      pendingSwitchTimeoutsRef.current.delete(key)
    }, 20_000)
    pendingSwitchTimeoutsRef.current.set(key, timeoutId)
    return token
  }

  function stopSwitchPending(key: string, token: number): void {
    if (pendingSwitchTokensRef.current[key] !== token) return
    const timeoutId = pendingSwitchTimeoutsRef.current.get(key)
    if (timeoutId) window.clearTimeout(timeoutId)
    pendingSwitchTimeoutsRef.current.delete(key)
    setPendingSwitches((prev) => {
      if (!prev[key]) return prev
      const next = { ...prev }
      delete next[key]
      return next
    })
  }

  function isSwitchPending(key: string): boolean {
    return pendingSwitches[key] === true
  }

  async function withSwitchPending<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const token = startSwitchPending(key)
    try {
      return await fn()
    } finally {
      stopSwitchPending(key, token)
    }
  }

  function optimistic(id: number, patch: Partial<Room>): void {
    setRoomOverrides(prev => ({ ...prev, [id]: { ...prev[id], ...patch } }))
  }

  async function handleToggleVisibility(room: Room): Promise<void> {
    await withSwitchPending(`visibility:${room.id}`, async () => {
      const next = room.visibility === 'public' ? 'private' : 'public'
      optimistic(room.id, { visibility: next })
      await api.rooms.update(room.id, { visibility: next })
      refresh()
    })
  }

  async function handleChangeMaxTasks(room: Room, delta: number): Promise<void> {
    const next = Math.max(1, Math.min(10, room.maxConcurrentTasks + delta))
    if (next === room.maxConcurrentTasks) return
    optimistic(room.id, { maxConcurrentTasks: next })
    await api.rooms.update(room.id, { maxConcurrentTasks: next })
    refresh()
  }

  async function handleSetCycleGap(room: Room, ms: number): Promise<void> {
    optimistic(room.id, { queenCycleGapMs: ms })
    await api.rooms.update(room.id, { queenCycleGapMs: ms })
    refresh()
  }

  async function handleSetMaxTurns(room: Room, delta: number): Promise<void> {
    const next = Math.max(1, Math.min(50, room.queenMaxTurns + delta))
    if (next === room.queenMaxTurns) return
    optimistic(room.id, { queenMaxTurns: next })
    await api.rooms.update(room.id, { queenMaxTurns: next })
    refresh()
  }

  async function handleSetQuietHours(room: Room, from: string | null, until: string | null): Promise<void> {
    await withSwitchPending(`quiet-hours:${room.id}`, async () => {
      optimistic(room.id, { queenQuietFrom: from, queenQuietUntil: until })
      await api.rooms.update(room.id, { queenQuietFrom: from, queenQuietUntil: until })
      refresh()
    })
  }

  async function handleToggleQuietHours(room: Room): Promise<void> {
    if (room.queenQuietFrom !== null) {
      await handleSetQuietHours(room, null, null)
    } else {
      await handleSetQuietHours(room, '22:00', '08:00')
    }
  }

  async function handleSetWorkerModel(room: Room, workerModel: string): Promise<void> {
    optimistic(room.id, { workerModel })
    try {
      await api.rooms.update(room.id, { workerModel })
      refresh()
      setWorkerModelFeedback(prev => ({ ...prev, [room.id]: null }))
    } catch (e) {
      console.error('Failed to update worker model:', e)
      optimistic(room.id, { workerModel: room.workerModel })
      const message = e instanceof Error ? e.message : 'Failed to update worker model'
      setWorkerModelFeedback(prev => ({ ...prev, [room.id]: { kind: 'error', text: message } }))
    }
  }

  async function handleSetQueenModel(room: Room, model: string): Promise<void> {
    if (queenModelBusyRoomId === room.id) return
    if (!room.queenWorkerId) return
    const dbModel = model === 'claude' ? null : model
    // Save previous state for rollback on error
    const prevModel = queenModel[room.id] ?? null
    const prevAuth = queenAuth[room.id] ?? null
    setQueenModel(prev => ({ ...prev, [room.id]: dbModel }))
    // Set auth optimistically so API key row appears immediately
    if (model.startsWith('openai:')) {
      setQueenAuth(prev => ({ ...prev, [room.id]: { provider: 'openai_api', mode: 'api', credentialName: 'openai_api_key', envVar: 'OPENAI_API_KEY', hasCredential: false, hasEnvKey: false, ready: false, maskedKey: null } }))
    } else if (model.startsWith('anthropic:')) {
      setQueenAuth(prev => ({ ...prev, [room.id]: { provider: 'anthropic_api', mode: 'api', credentialName: 'anthropic_api_key', envVar: 'ANTHROPIC_API_KEY', hasCredential: false, hasEnvKey: false, ready: false, maskedKey: null } }))
    } else if (model.startsWith('gemini:')) {
      setQueenAuth(prev => ({ ...prev, [room.id]: { provider: 'gemini_api', mode: 'api', credentialName: 'gemini_api_key', envVar: 'GEMINI_API_KEY', hasCredential: false, hasEnvKey: false, ready: false, maskedKey: null } }))
    } else {
      setQueenAuth(prev => ({ ...prev, [room.id]: { provider: 'claude_subscription', mode: 'subscription', credentialName: null, envVar: null, hasCredential: false, hasEnvKey: false, ready: true, maskedKey: null } }))
    }
    pendingModelUpdate.current = true
    setQueenModelBusyRoomId(room.id)
    let persistedModel = false
    let fallbackApplied = false
    try {
      await api.workers.update(room.queenWorkerId, { model: dbModel })
      persistedModel = true
      const q = await api.rooms.queenStatus(room.id).catch(() => null)
      if (q) {
        setQueenModel(prev => ({ ...prev, [room.id]: q.model ?? null }))
        setQueenAuth(prev => ({ ...prev, [room.id]: q.auth }))
      }
      setQueenModelSetup(null)
      setQueenModelFeedback(prev => ({ ...prev, [room.id]: null }))
    } catch (e) {
      console.error('Failed to update queen model:', e)
      const message = e instanceof Error ? e.message : 'Failed to update queen model'
      const targetIsLocal = model === 'ollama' || model.startsWith('ollama:')
      const shouldFallbackToLocal = !targetIsLocal && room.workerModel === FREE_LOCAL_MODEL_ID

      if (!persistedModel && shouldFallbackToLocal) {
        try {
          await api.workers.update(room.queenWorkerId, { model: FREE_LOCAL_MODEL_ID })
          fallbackApplied = true
          const q = await api.rooms.queenStatus(room.id).catch(() => null)
          if (q) {
            setQueenModel(prev => ({ ...prev, [room.id]: q.model ?? null }))
            setQueenAuth(prev => ({ ...prev, [room.id]: q.auth }))
          } else {
            setQueenModel(prev => ({ ...prev, [room.id]: FREE_LOCAL_MODEL_ID }))
          }
          setQueenModelFeedback(prev => ({
            ...prev,
            [room.id]: {
              kind: 'error',
              text: `${message}. Switched Queen back to Free Local.`,
            },
          }))
        } catch (fallbackError) {
          const fallbackMessage = fallbackError instanceof Error ? fallbackError.message : 'Fallback to Free Local failed'
          setQueenModel(prev => ({ ...prev, [room.id]: prevModel }))
          setQueenAuth(prev => ({ ...prev, [room.id]: prevAuth }))
          setQueenModelFeedback(prev => ({
            ...prev,
            [room.id]: {
              kind: 'error',
              text: `${message}. ${fallbackMessage}`,
            },
          }))
        }
      } else if (!persistedModel) {
        // Revert only when model save itself failed.
        setQueenModel(prev => ({ ...prev, [room.id]: prevModel }))
        setQueenAuth(prev => ({ ...prev, [room.id]: prevAuth }))
        setQueenModelFeedback(prev => ({ ...prev, [room.id]: { kind: 'error', text: message } }))
      } else {
        // Keep selected model; setup can be retried.
        setQueenModelFeedback(prev => ({ ...prev, [room.id]: { kind: 'error', text: `Model saved, but setup failed: ${message}` } }))
      }
    } finally {
      setQueenModelSetup(null)
      if (persistedModel || fallbackApplied) {
        const q = await api.rooms.queenStatus(room.id).catch(() => null)
        if (q) {
          setQueenModel(prev => ({ ...prev, [room.id]: q.model ?? null }))
          setQueenAuth(prev => ({ ...prev, [room.id]: q.auth }))
        }
      }
      pendingModelUpdate.current = false
      setQueenModelBusyRoomId(null)
    }
  }

  function openApiKeyPrompt(room: Room, auth: QueenStatus['auth'] | null, mode: ApiKeyPromptMode): void {
    if (!auth || auth.mode !== 'api' || !auth.credentialName) return
    setApiKeyPrompt({ roomId: room.id, auth, mode })
    setApiKeyFeedback(prev => ({ ...prev, [room.id]: null }))
  }

  async function submitApiKey(value: string): Promise<void> {
    if (!apiKeyPrompt) return
    const { roomId: targetRoomId, auth, mode } = apiKeyPrompt
    if (apiKeyBusyRoomId === targetRoomId) return
    const providerName = auth.credentialName === 'openai_api_key' ? 'OpenAI' : auth.credentialName === 'gemini_api_key' ? 'Gemini' : 'Anthropic'
    const shouldSave = mode === 'save'
    if (shouldSave) pendingModelUpdate.current = true
    setApiKeyBusyRoomId(targetRoomId)
    setApiKeyFeedback(prev => ({ ...prev, [targetRoomId]: { kind: 'info', text: `Validating ${providerName} key...` } }))
    try {
      await api.credentials.validate(targetRoomId, auth.credentialName!, value)
      if (shouldSave) {
        await api.credentials.create(targetRoomId, auth.credentialName!, value, 'api_key')
        setQueenAuth(prev => ({ ...prev, [targetRoomId]: { ...auth, hasCredential: true, ready: true } }))
        const q = await api.rooms.queenStatus(targetRoomId).catch(() => null)
        if (q) {
          setQueenAuth(prev => ({ ...prev, [targetRoomId]: q.auth }))
        }
        setApiKeyFeedback(prev => ({ ...prev, [targetRoomId]: { kind: 'success', text: `${providerName} API key validated and saved.` } }))
      } else {
        setApiKeyFeedback(prev => ({ ...prev, [targetRoomId]: { kind: 'success', text: `${providerName} API key is valid.` } }))
      }
      setApiKeyPrompt(null)
    } catch (e) {
      const message = e instanceof Error ? e.message : `Failed to validate ${providerName} API key`
      setApiKeyFeedback(prev => ({ ...prev, [targetRoomId]: { kind: 'error', text: message } }))
    } finally {
      if (shouldSave) pendingModelUpdate.current = false
      setApiKeyBusyRoomId(null)
    }
  }

  async function handleProviderConnect(room: Room, provider: 'codex' | 'claude'): Promise<void> {
    setProviderFeedback(prev => ({ ...prev, [room.id]: { kind: 'info', text: `Preparing ${provider} login...` } }))
    try {
      const response = await api.providers.connect(provider)
      upsertProviderAuthSession(response.session)
      await refreshProviderStatus()
      setProviderFeedback(prev => ({
        ...prev,
        [room.id]: {
          kind: 'success',
          text: response.reused
            ? `${provider} login is already running. Continue in the log panel below.`
            : `${provider} login started. Continue in the log panel below.`,
        },
      }))
    } catch (e) {
      const message = e instanceof Error ? e.message : `Failed to connect ${provider}`
      setProviderFeedback(prev => ({ ...prev, [room.id]: { kind: 'error', text: message } }))
    }
  }

  async function handleProviderInstall(room: Room, provider: 'codex' | 'claude'): Promise<void> {
    setProviderFeedback(prev => ({ ...prev, [room.id]: { kind: 'info', text: `Installing ${provider} CLI...` } }))
    try {
      const response = await api.providers.install(provider)
      if (response.session) {
        upsertProviderInstallSession(response.session)
      }
      await refreshProviderStatus()
      setProviderFeedback(prev => ({
        ...prev,
        [room.id]: {
          kind: 'success',
          text: response.status === 'already_installed'
            ? `${provider} CLI is already installed.`
            : response.reused
              ? `${provider} install is already running. Continue in the install log below.`
              : `${provider} install started. Continue in the install log below.`,
        },
      }))
    } catch (e) {
      const message = e instanceof Error ? e.message : `Failed to install ${provider}`
      setProviderFeedback(prev => ({ ...prev, [room.id]: { kind: 'error', text: message } }))
    }
  }

  async function handleProviderDisconnect(room: Room, provider: 'codex' | 'claude'): Promise<void> {
    setProviderFeedback(prev => ({ ...prev, [room.id]: { kind: 'info', text: `Disconnecting ${provider}...` } }))
    try {
      await api.providers.disconnect(provider)
      setProviderAuthSessions(prev => {
        const current = prev[provider]
        return { ...prev, [provider]: current ? { ...current, active: false } : null }
      })
      await refreshProviderStatus()
      setProviderFeedback(prev => ({
        ...prev,
        [room.id]: { kind: 'success', text: `${provider} disconnected.` },
      }))
    } catch (e) {
      const message = e instanceof Error ? e.message : `Failed to disconnect ${provider}`
      setProviderFeedback(prev => ({ ...prev, [room.id]: { kind: 'error', text: message } }))
    }
  }

  async function handleProviderAuthCancel(room: Room, sessionId: string): Promise<void> {
    if (providerAuthBusySessionId === sessionId) return
    setProviderAuthBusySessionId(sessionId)
    setProviderFeedback(prev => ({ ...prev, [room.id]: { kind: 'info', text: 'Canceling login flow...' } }))
    try {
      const response = await api.providers.cancelSession(sessionId)
      upsertProviderAuthSession(response.session)
      await refreshProviderStatus()
      setProviderFeedback(prev => ({ ...prev, [room.id]: { kind: 'success', text: 'Login flow canceled.' } }))
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Failed to cancel login flow'
      setProviderFeedback(prev => ({ ...prev, [room.id]: { kind: 'error', text: message } }))
    } finally {
      setProviderAuthBusySessionId(null)
    }
  }

  async function handleProviderInstallCancel(room: Room, sessionId: string): Promise<void> {
    if (providerInstallBusySessionId === sessionId) return
    setProviderInstallBusySessionId(sessionId)
    setProviderFeedback(prev => ({ ...prev, [room.id]: { kind: 'info', text: 'Canceling install flow...' } }))
    try {
      const response = await api.providers.cancelInstallSession(sessionId)
      upsertProviderInstallSession(response.session)
      await refreshProviderStatus()
      setProviderFeedback(prev => ({ ...prev, [room.id]: { kind: 'success', text: 'Install flow canceled.' } }))
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Failed to cancel install flow'
      setProviderFeedback(prev => ({ ...prev, [room.id]: { kind: 'error', text: message } }))
    } finally {
      setProviderInstallBusySessionId(null)
    }
  }

  async function handleRoomRuntimeStart(targetRoomId: number): Promise<void> {
    await withSwitchPending(`room-runtime:${targetRoomId}`, async () => {
      setRoomRuntimeRunning(prev => ({ ...prev, [targetRoomId]: true }))
      try {
        await api.rooms.start(targetRoomId)
      } catch {
        setRoomRuntimeRunning(prev => ({ ...prev, [targetRoomId]: false }))
      }
    })
  }

  async function handleRoomRuntimeStop(targetRoomId: number): Promise<void> {
    await withSwitchPending(`room-runtime:${targetRoomId}`, async () => {
      setRoomRuntimeRunning(prev => ({ ...prev, [targetRoomId]: false }))
      try {
        await api.rooms.stop(targetRoomId)
      } catch {
        setRoomRuntimeRunning(prev => ({ ...prev, [targetRoomId]: true }))
      }
    })
  }


  if (roomId === null) {
    return <p className="p-4 text-sm text-text-muted">Select a room to view its settings.</p>
  }

  const rawRoom = rooms?.find(r => r.id === roomId)
  if (!rawRoom) {
    return <p className="p-4 flex-1 flex items-center justify-center text-base text-text-muted">Loading...</p>
  }

  const room = { ...rawRoom, ...roomOverrides[rawRoom.id] }
  const quietHoursPending = isSwitchPending(`quiet-hours:${room.id}`)
  const visibilityPending = isSwitchPending(`visibility:${room.id}`)
  const governancePending = isSwitchPending(`governance:${room.id}`)
  const roomRuntimePending = isSwitchPending(`room-runtime:${room.id}`)
  const quietEnabled = room.queenQuietFrom !== null
  const activeQueenAuth = queenAuth[room.id] ?? null
  const hasQueenModelLoaded = Object.prototype.hasOwnProperty.call(queenModel, room.id)
  const isQueenModelBusy = queenModelBusyRoomId === room.id
  const queenModelValue = hasQueenModelLoaded ? (queenModel[room.id] ?? 'claude') : '__loading__'
  const queenModelSetupActive = false
  const queenModelSetupPct = 0
  const queenModelSetupLabel = ''
  const elapsedText = '0:00'
  const showQueenSubscriptionStatus = activeQueenAuth?.provider === 'claude_subscription'
    || activeQueenAuth?.provider === 'codex_subscription'
  const queenSubscriptionProvider: 'codex' | 'claude' | null = activeQueenAuth?.provider === 'codex_subscription'
    ? 'codex'
    : activeQueenAuth?.provider === 'claude_subscription'
      ? 'claude'
      : null
  const queenSubscriptionStatus = queenSubscriptionProvider ? providerStatus?.[queenSubscriptionProvider] ?? null : null
  const queenProviderAuthSession = queenSubscriptionProvider
    ? (providerAuthSessions[queenSubscriptionProvider] ?? queenSubscriptionStatus?.authSession ?? null)
    : null
  const queenProviderInstallSession = queenSubscriptionProvider
    ? (providerInstallSessions[queenSubscriptionProvider] ?? queenSubscriptionStatus?.installSession ?? null)
    : null
  const queenProviderAuthBusy = queenProviderAuthSession
    ? providerAuthBusySessionId === queenProviderAuthSession.sessionId
    : false
  const queenProviderInstallBusy = queenProviderInstallSession
    ? providerInstallBusySessionId === queenProviderInstallSession.sessionId
    : false
  const queenProviderAuthRecentLines = queenProviderAuthSession?.lines.slice(-12) ?? []
  const queenProviderInstallRecentLines = queenProviderInstallSession?.lines.slice(-12) ?? []
  const queenModelOptions = [
    { value: 'claude', label: 'Claude Code (subscription)' },
    { value: 'claude-opus-4-6', label: 'Opus (subscription)' },
    { value: 'claude-sonnet-4-6', label: 'Sonnet (subscription)' },
    { value: 'claude-haiku-4-5-20251001', label: 'Haiku (subscription)' },
    { value: 'codex', label: 'Codex (ChatGPT subscription)' },
    { value: 'openai:gpt-4o-mini', label: 'GPT-4o mini (API)' },
    { value: 'openai:gpt-4o', label: 'GPT-4o (API)' },
    { value: 'anthropic:claude-haiku-4-5-20251001', label: 'Haiku (API)' },
    { value: 'anthropic:claude-sonnet-4-6', label: 'Sonnet (API)' },
    { value: 'anthropic:claude-opus-4-6', label: 'Opus (API)' },
    { value: 'gemini:gemini-2.5-flash', label: 'Gemini 2.5 Flash (API)' },
    { value: 'gemini:gemini-2.5-pro', label: 'Gemini 2.5 Pro (API)' },
  ]
  if (APP_MODE !== 'cloud') {
    queenModelOptions.push({ value: FREE_LOCAL_MODEL_ID, label: 'Free Local (Qwen3 Coder 30B)' })
  }
  if (!hasQueenModelLoaded) {
    queenModelOptions.unshift({ value: '__loading__', label: 'Loading...' })
  } else if (!queenModelOptions.some((option) => option.value === queenModelValue)) {
    // Unknown model — show a cleaned-up label instead of the raw value
    const unknownLabel = queenModelValue.includes(':')
      ? queenModelValue.split(':').slice(1).join(':')
      : queenModelValue
    queenModelOptions.unshift({ value: queenModelValue, label: `Current: ${unknownLabel}` })
  }
  const hasWorkerModelLoaded = typeof room.workerModel === 'string' && room.workerModel.trim().length > 0
  const workerModelValue = hasWorkerModelLoaded ? room.workerModel : '__loading__'
  const workerModelOptions = [
    { value: 'queen', label: 'Use queen model (default)' },
  ]
  if (APP_MODE !== 'cloud') {
    workerModelOptions.push({ value: FREE_LOCAL_MODEL_ID, label: 'Free Local (Qwen3 Coder 30B)' })
  }
  if (!hasWorkerModelLoaded) {
    workerModelOptions.unshift({ value: '__loading__', label: 'Loading...' })
  } else if (!workerModelOptions.some((option) => option.value === room.workerModel)) {
    const currentLabel = room.workerModel === 'queen'
      ? 'Use queen model (default)'
      : room.workerModel === FREE_LOCAL_MODEL_ID
        ? 'Free Local (Qwen3 Coder 30B)'
        : `Current: ${room.workerModel}`
    workerModelOptions.unshift({ value: room.workerModel, label: currentLabel })
  }

  const hasClaudeSubscription = providerStatus?.claude.connected === true
  const hasCodexSubscription = providerStatus?.codex.connected === true
  const currentIsCodex = queenModelValue === 'codex' || queenModelValue.startsWith('codex')
  const currentIsClaude = queenModelValue === 'claude' || queenModelValue.startsWith('claude')
  const recommendedQueenModel = currentIsCodex && hasCodexSubscription
    ? 'codex'
    : currentIsClaude && hasClaudeSubscription
      ? 'claude'
      : hasClaudeSubscription
        ? 'claude'
        : hasCodexSubscription
          ? 'codex'
          : null
  const recommendationLabel = recommendedQueenModel === 'claude'
    ? 'Claude subscription'
    : recommendedQueenModel === 'codex'
      ? 'Codex subscription'
      : activeQueenAuth?.mode === 'api'
          ? 'API key path'
          : 'Choose a setup path'
  const recommendationHint = recommendedQueenModel
    ? 'Subscription detected. Most cost-effective and stable option for autonomous loops.'
    : activeQueenAuth?.mode === 'api'
      ? 'API model selected. Add and validate API key below to avoid queen auth failures.'
      : 'No subscription detected yet. Use API key models. Subscriptions auto-connect when available.'

  function row(label: string, children: React.ReactNode, description?: string): React.JSX.Element {
    return (
      <div className="py-2">
        <div className="flex items-center justify-between text-sm">
          <span className="text-text-secondary">{label}</span>
          <div>{children}</div>
        </div>
        {description && <p className="text-xs text-text-muted mt-0.5 leading-tight">{description}</p>}
      </div>
    )
  }

  function toggleRow(label: string, value: boolean, onChange: () => void, description?: string, pending?: boolean): React.JSX.Element {
    return (
      <div className="py-2">
        <div className="flex items-center justify-between text-sm">
          <span className="text-text-secondary">{label}</span>
          <div className="flex items-center gap-2">
            {pending && <InlineSpinner />}
            <button
              onClick={onChange}
              disabled={pending}
              className={`w-9 h-5 rounded-full transition-colors relative disabled:opacity-70 disabled:cursor-not-allowed ${value ? 'bg-interactive' : 'bg-surface-tertiary'}`}
            >
              <span className={`absolute top-0.5 w-3 h-3 bg-white rounded-full transition-transform ${value ? 'left-4' : 'left-0.5'}`} />
            </button>
          </div>
        </div>
        {description && <p className="text-xs text-text-muted mt-0.5 leading-tight">{description}</p>}
      </div>
    )
  }

  const nameChanged = editingName.trim() !== '' && editingName.trim() !== room.name
  const goalChanged = editingGoal.trim() !== (room.goal ?? '')

  async function handleSaveName(): Promise<void> {
    const trimmed = editingName.trim()
    if (!trimmed || trimmed === room.name) return
    optimistic(room.id, { name: trimmed })
    await api.rooms.update(room.id, { name: trimmed })
    refresh()
  }

  async function handleSaveQueenNickname(room: Room): Promise<void> {
    const trimmed = editingQueenNickname.trim().replace(/\s+/g, '')
    if (!trimmed || trimmed === (room.queenNickname ?? '')) return
    optimistic(room.id, { queenNickname: trimmed })
    await api.rooms.update(room.id, { queenNickname: trimmed })
    refresh()
  }

  async function handleSaveGoal(): Promise<void> {
    const trimmed = editingGoal.trim()
    if (trimmed === (room.goal ?? '')) return
    optimistic(room.id, { goal: trimmed || null })
    await api.rooms.update(room.id, { goal: trimmed || null })
    refresh()
  }

  async function handleArchiveRoom(): Promise<void> {
    setArchiveBusy(true)
    setArchiveError(null)
    const issues: string[] = []
    try {
      // Stop room runtime first so no new jobs are created during archival.
      try {
        await api.rooms.stop(room.id)
      } catch (err) {
        issues.push(`Failed to stop room runtime: ${getErrorMessage(err)}`)
      }

      // Archive room (server also pauses agents).
      try {
        await api.rooms.update(room.id, { status: 'stopped' } as Record<string, unknown>)
      } catch (err) {
        issues.push(`Failed to archive room: ${getErrorMessage(err)}`)
      }

      await refresh()
      if (issues.length > 0) {
        setArchiveError(issues.join('\n'))
      }
    } finally {
      setArchiveBusy(false)
    }
  }

  return (
    <div className="p-4">
      {/* Room runtime */}
      <div className="mb-4">
        <h3 className="text-sm font-semibold text-text-secondary mb-1">Room Runtime</h3>
        <p className="text-xs text-text-muted mb-2">Controls the full room runtime (queen + workers).</p>
        <div className="flex gap-2 items-center">
          {room.status !== 'stopped' && (
            room.status === 'active' && !Object.prototype.hasOwnProperty.call(roomRuntimeRunning, room.id) ? (
              <button
                disabled
                className="text-sm px-2.5 py-1.5 rounded-lg border border-border-primary text-text-muted opacity-70 cursor-not-allowed"
              >Checking...</button>
            ) : roomRuntimeRunning[room.id] ? (
              <button
                onClick={() => { void handleRoomRuntimeStop(room.id) }}
                disabled={roomRuntimePending}
                className="text-sm px-2.5 py-1.5 rounded-lg border text-orange-600 border-orange-200 hover:border-orange-300 transition-colors disabled:opacity-70 disabled:cursor-not-allowed"
              >Stop Room</button>
            ) : (
              <button
                onClick={() => { void handleRoomRuntimeStart(room.id) }}
                disabled={roomRuntimePending}
                className="text-sm px-2.5 py-1.5 rounded-lg border text-status-success border-green-200 hover:border-green-300 transition-colors disabled:opacity-70 disabled:cursor-not-allowed"
              >Start Room</button>
            )
          )}
          {room.status !== 'stopped' && roomRuntimePending && <InlineSpinner />}
        </div>
      </div>

      {/* Room name */}
      <div className="mb-4">
        <label className="block text-sm font-medium text-text-secondary mb-1">Room Name</label>
        <div className="flex gap-2 max-w-sm">
          <input
            type="text"
            value={editingName}
            onChange={e => setEditingName(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') void handleSaveName() }}
            onBlur={() => void handleSaveName()}
            className="w-full px-3 py-2 rounded-lg bg-surface-secondary border border-border-primary text-sm text-text-primary focus:outline-none focus:border-interactive"
          />
          {nameChanged && (
            <button
              onClick={() => void handleSaveName()}
              className="px-3 py-2 rounded-lg bg-interactive text-text-invert text-sm font-medium hover:bg-interactive-hover transition-colors"
            >
              Save
            </button>
          )}
        </div>
      </div>

      {/* Primary Objective */}
      <div className="mb-4">
        <label className="block text-sm font-medium text-text-secondary mb-1">Primary Objective</label>
        <textarea
          value={editingGoal}
          onChange={e => setEditingGoal(e.target.value)}
          onBlur={() => void handleSaveGoal()}
          rows={4}
          placeholder={OBJECTIVE_PLACEHOLDERS[objectivePlaceholderIdx]}
          className="w-full px-3 py-2 rounded-lg bg-surface-secondary border border-border-primary text-sm text-text-primary placeholder:text-text-muted focus:outline-none focus:border-interactive resize-none"
        />
        {goalChanged && (
          <button
            onClick={() => void handleSaveGoal()}
            className="mt-1 px-3 py-1.5 rounded-lg bg-interactive text-text-invert text-sm font-medium hover:bg-interactive-hover transition-colors"
          >
            Save
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        <div className="space-y-4">
          {/* Queen */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <h3 className="text-sm font-semibold text-text-secondary">Queen</h3>
              <button
                onClick={() => {
                  setSetupGuideInitialPath(null)
                  setShowSetupGuide(true)
                }}
                className="text-xs px-2 py-1 rounded-lg border border-border-primary text-text-secondary hover:bg-surface-hover"
              >
                Setup guide
              </button>
            </div>
            <div className="bg-surface-secondary shadow-sm rounded-lg p-3 divide-y divide-border-primary">

              {/* Queen model */}
              {row('Model',
                <div className="flex flex-col items-end gap-1">
                  <Select
                    value={queenModelValue}
                    onChange={(v) => handleSetQueenModel(room, v)}
                    options={queenModelOptions}
                    disabled={isQueenModelBusy || !hasQueenModelLoaded}
                  />
                  {queenModelSetupActive && (
                    <div className="w-full max-w-[260px]">
                      <div className="flex items-center justify-between text-[11px] text-text-muted mb-1">
                        <span>{queenModelSetupLabel}</span>
                        <span>{queenModelSetupPct}% · {elapsedText}</span>
                      </div>
                      <div className="h-1.5 rounded-full bg-surface-primary border border-border-primary overflow-hidden">
                        <div
                          className="h-full bg-interactive transition-[width] duration-500 ease-out"
                          style={{ width: `${queenModelSetupPct}%` }}
                        />
                      </div>
                    </div>
                  )}
                </div>,
                'LLM provider for the queen. Subscription models (Claude, Codex) or pay-per-use API keys.'
              )}

              {row(
                'Recommended path',
                <span className={`text-xs font-medium ${recommendedQueenModel ? 'text-status-success' : 'text-status-warning'}`}>
                  {recommendationLabel}
                </span>,
                recommendationHint
              )}

              <div className="py-2">
                <p className="text-xs text-text-muted leading-relaxed">
                  <span className="font-medium text-text-secondary">Setup outcomes:</span>{' '}
                  Subscription models usually give best quality with lowest setup friction.
                  API models are good for strict key-based billing.
                  API models are good for strict key-based billing with per-token pricing.
                </p>
              </div>

              {activeQueenAuth?.mode === 'api' && (
                row('API key',
                  <div className="flex items-center gap-2">
                    <span className={`text-xs ${activeQueenAuth.ready ? 'text-status-success' : 'text-status-warning'}`}>
                      {activeQueenAuth.ready
                        ? activeQueenAuth.hasCredential ? 'Saved' : `Env (${activeQueenAuth.envVar ?? 'set'})`
                        : 'Missing'}
                    </span>
                    <button
                      onClick={() => openApiKeyPrompt(room, activeQueenAuth, 'validate')}
                      disabled={apiKeyBusyRoomId === room.id}
                      className="text-xs px-2.5 py-1.5 rounded-lg border border-border-primary text-text-secondary hover:bg-surface-hover disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      Test
                    </button>
                    <button
                      onClick={() => openApiKeyPrompt(room, activeQueenAuth, 'save')}
                      disabled={apiKeyBusyRoomId === room.id}
                      className="text-xs px-2.5 py-1.5 rounded-lg border border-border-primary text-text-secondary hover:bg-surface-hover disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {apiKeyBusyRoomId === room.id ? 'Validating...' : activeQueenAuth.hasCredential ? 'Update' : 'Set'}
                    </button>
                  </div>
                )
              )}
              {showQueenSubscriptionStatus && (
                row('Status',
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`text-xs ${
                      queenSubscriptionStatus?.installed
                        ? queenSubscriptionStatus.connected === true
                          ? 'text-status-success'
                          : 'text-text-muted'
                        : 'text-status-warning'
                    } ${queenSubscriptionStatus == null ? 'animate-pulse' : ''}`}>
                      {activeQueenAuth.provider === 'claude_subscription' && (
                        queenSubscriptionStatus == null
                          ? 'Checking Claude status...'
                          : queenSubscriptionStatus.installed
                          ? queenSubscriptionStatus.connected === true
                            ? 'Claude connected'
                            : queenSubscriptionStatus.connected === false
                              ? 'Claude disconnected'
                              : 'Claude auth status unknown'
                          : 'Claude CLI not installed'
                      )}
                      {activeQueenAuth.provider === 'codex_subscription' && (
                        queenSubscriptionStatus == null
                          ? 'Checking Codex status...'
                          : queenSubscriptionStatus.installed
                          ? queenSubscriptionStatus.connected === true
                            ? 'Codex connected'
                            : queenSubscriptionStatus.connected === false
                              ? 'Codex disconnected'
                              : 'Codex auth status unknown'
                          : 'Codex CLI not installed'
                      )}
                    </span>
                    {queenSubscriptionProvider && !queenSubscriptionStatus?.installed && (
                      <button
                        onClick={() => { void handleProviderInstall(room, queenSubscriptionProvider) }}
                        className="text-xs px-2 py-1 rounded-lg border border-border-primary text-text-secondary hover:bg-surface-hover disabled:opacity-50 disabled:cursor-not-allowed"
                        disabled={queenProviderInstallSession?.active || queenProviderInstallBusy}
                      >
                        {queenProviderInstallSession?.active ? 'Installing...' : 'Install'}
                      </button>
                    )}
                    {queenSubscriptionProvider && queenSubscriptionStatus?.installed && (
                      <>
                        <button
                          onClick={() => { void handleProviderConnect(room, queenSubscriptionProvider) }}
                          className="text-xs px-2 py-1 rounded-lg border border-border-primary text-text-secondary hover:bg-surface-hover disabled:opacity-50 disabled:cursor-not-allowed"
                          disabled={queenProviderAuthSession?.active || queenProviderInstallSession?.active}
                        >
                          Connect
                        </button>
                        <button
                          onClick={() => { void handleProviderDisconnect(room, queenSubscriptionProvider) }}
                          className="text-xs px-2 py-1 rounded-lg border border-border-primary text-text-secondary hover:bg-surface-hover"
                        >
                          Disconnect
                        </button>
                      </>
                    )}
                  </div>
                )
              )}
              {showQueenSubscriptionStatus && queenSubscriptionProvider && queenProviderInstallSession && (
                row('Install flow',
                  <div className="w-full max-w-[360px] space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`text-xs ${
                        queenProviderInstallSession.status === 'completed'
                          ? 'text-status-success'
                          : queenProviderInstallSession.status === 'failed' || queenProviderInstallSession.status === 'timeout'
                            ? 'text-status-error'
                            : 'text-text-muted'
                      }`}>
                        {providerInstallStatusLabel(queenProviderInstallSession.status)}
                      </span>
                      {queenProviderInstallSession.active && (
                        <button
                          onClick={() => { void handleProviderInstallCancel(room, queenProviderInstallSession.sessionId) }}
                          disabled={queenProviderInstallBusy}
                          className="text-xs px-2 py-1 rounded-lg border border-border-primary text-text-secondary hover:bg-surface-hover disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          {queenProviderInstallBusy ? 'Canceling...' : 'Cancel'}
                        </button>
                      )}
                      {!queenProviderInstallSession.active && (
                        <button
                          onClick={() => { void refreshProviderStatus() }}
                          className="text-xs px-2 py-1 rounded-lg border border-border-primary text-text-secondary hover:bg-surface-hover"
                        >
                          Refresh
                        </button>
                      )}
                    </div>
                    <div className="max-h-32 overflow-y-auto rounded-lg border border-border-primary bg-surface-primary p-2 font-mono text-[11px] text-text-muted">
                      {queenProviderInstallRecentLines.length === 0
                        ? 'Waiting for install output...'
                        : queenProviderInstallRecentLines.map((line) => (
                            <div key={line.id} className="whitespace-pre-wrap break-words">
                              {line.text}
                            </div>
                          ))}
                    </div>
                  </div>,
                  'Installs provider CLI in the runtime and streams progress output.'
                )
              )}
              {showQueenSubscriptionStatus && queenSubscriptionProvider && queenProviderAuthSession && (
                row('Login flow',
                  <div className="w-full max-w-[360px] space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`text-xs ${
                        queenProviderAuthSession.status === 'completed'
                          ? 'text-status-success'
                          : queenProviderAuthSession.status === 'failed' || queenProviderAuthSession.status === 'timeout'
                            ? 'text-status-error'
                            : 'text-text-muted'
                      }`}>
                        {providerAuthStatusLabel(queenProviderAuthSession.status)}
                      </span>
                      {queenProviderAuthSession.active && (
                        <button
                          onClick={() => { void handleProviderAuthCancel(room, queenProviderAuthSession.sessionId) }}
                          disabled={queenProviderAuthBusy}
                          className="text-xs px-2 py-1 rounded-lg border border-border-primary text-text-secondary hover:bg-surface-hover disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          {queenProviderAuthBusy ? 'Canceling...' : 'Cancel'}
                        </button>
                      )}
                      {!queenProviderAuthSession.active && (
                        <button
                          onClick={() => { void refreshProviderStatus() }}
                          className="text-xs px-2 py-1 rounded-lg border border-border-primary text-text-secondary hover:bg-surface-hover"
                        >
                          Refresh
                        </button>
                      )}
                    </div>
                    {queenProviderAuthSession.deviceCode && (
                      <div className="text-xs text-text-secondary">
                        Code: <code className="px-1 py-0.5 rounded bg-surface-primary border border-border-primary">{queenProviderAuthSession.deviceCode}</code>
                      </div>
                    )}
                    {queenProviderAuthSession.verificationUrl && (
                      <a
                        href={queenProviderAuthSession.verificationUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="text-xs text-interactive hover:underline break-all inline-block"
                      >
                        Open verification page
                      </a>
                    )}
                    <div className="max-h-32 overflow-y-auto rounded-lg border border-border-primary bg-surface-primary p-2 font-mono text-[11px] text-text-muted">
                      {queenProviderAuthRecentLines.length === 0
                        ? 'Waiting for login output...'
                        : queenProviderAuthRecentLines.map((line) => (
                            <div key={line.id} className="whitespace-pre-wrap break-words">
                              {line.text}
                            </div>
                          ))}
                    </div>
                  </div>,
                  'Runs provider CLI login in the runtime and streams device-code output.'
                )
              )}
              {queenModelFeedback[room.id] && (
                <div className={`text-xs mt-1 ${
                  queenModelFeedback[room.id]?.kind === 'success'
                    ? 'text-status-success'
                    : queenModelFeedback[room.id]?.kind === 'error'
                      ? 'text-status-error'
                      : 'text-text-muted'
                }`}>
                  {queenModelFeedback[room.id]?.text}
                </div>
              )}
              {apiKeyFeedback[room.id] && (
                <div className={`text-xs mt-1 ${
                  apiKeyFeedback[room.id]?.kind === 'success'
                    ? 'text-status-success'
                    : apiKeyFeedback[room.id]?.kind === 'error'
                      ? 'text-status-error'
                      : 'text-text-muted'
                }`}>
                  {apiKeyFeedback[room.id]?.text}
                </div>
              )}
              {providerFeedback[room.id] && (
                <div className={`text-xs mt-1 ${
                  providerFeedback[room.id]?.kind === 'success'
                    ? 'text-status-success'
                    : providerFeedback[room.id]?.kind === 'error'
                      ? 'text-status-error'
                      : 'text-text-muted'
                }`}>
                  {providerFeedback[room.id]?.text}
                </div>
              )}

              {/* Sessions */}
              {row('Queen sessions',
                <div className="flex items-center gap-1">
                  <button
                    onClick={() => handleChangeMaxTasks(room, -1)}
                    disabled={room.maxConcurrentTasks <= 1}
                    className="w-5 h-5 rounded-lg bg-surface-tertiary hover:bg-surface-tertiary disabled:opacity-30 text-sm font-medium text-text-secondary"
                  >-</button>
                  <span className="w-5 text-center text-sm tabular-nums text-text-primary">{room.maxConcurrentTasks}</span>
                  <button
                    onClick={() => handleChangeMaxTasks(room, 1)}
                    disabled={room.maxConcurrentTasks >= 10}
                    className="w-5 h-5 rounded-lg bg-surface-tertiary hover:bg-surface-tertiary disabled:opacity-30 text-sm font-medium text-text-secondary"
                  >+</button>
                </div>,
                'How many tasks the queen can run in parallel. Higher values use more compute.'
              )}

              {/* Cycle gap */}
              {row('Cycle gap',
                <Select
                  value={String(room.queenCycleGapMs)}
                  onChange={(v) => handleSetCycleGap(room, Number(v))}
                  options={[
                    { value: '10000', label: '10s' },
                    { value: '30000', label: '30s' },
                    { value: '60000', label: '1 min' },
                    { value: '120000', label: '2 min' },
                    { value: '300000', label: '5 min' },
                    { value: '600000', label: '10 min' },
                    { value: '900000', label: '15 min' },
                    { value: '1800000', label: '30 min' },
                    { value: '3600000', label: '1 hr' },
                    { value: '7200000', label: '2 hr' },
                  ]}
                />,
                'Sleep time between queen cycles. Shorter gaps burn more tokens.'
              )}

              {/* Max turns */}
              {row('Max turns',
                <div className="flex items-center gap-1">
                  <button
                    onClick={() => handleSetMaxTurns(room, -1)}
                    disabled={room.queenMaxTurns <= 1}
                    className="w-5 h-5 rounded-lg bg-surface-tertiary hover:bg-surface-tertiary disabled:opacity-30 text-sm font-medium text-text-secondary"
                  >-</button>
                  <span className="w-5 text-center text-sm tabular-nums text-text-primary">{room.queenMaxTurns}</span>
                  <button
                    onClick={() => handleSetMaxTurns(room, 1)}
                    disabled={room.queenMaxTurns >= 50}
                    className="w-5 h-5 rounded-lg bg-surface-tertiary hover:bg-surface-tertiary disabled:opacity-30 text-sm font-medium text-text-secondary"
                  >+</button>
                </div>,
                'Max tool-use rounds per cycle. Limits how much the queen can do in one run.'
              )}

              {/* Quiet hours */}
              <div className="py-2 space-y-2">
                {toggleRow('Quiet hours', quietEnabled, () => { void handleToggleQuietHours(room) }, 'Pause the queen during off-hours', quietHoursPending)}
                {quietEnabled && (
                  <div className="flex items-center gap-2 pl-0">
                    <input
                      type="time"
                      value={room.queenQuietFrom ?? '22:00'}
                      onChange={(e) => { void handleSetQuietHours(room, e.target.value, room.queenQuietUntil ?? '08:00') }}
                      disabled={quietHoursPending}
                      className="text-sm border border-border-primary rounded-lg px-2.5 py-1.5 bg-surface-primary text-text-secondary"
                    />
                    <span className="text-text-muted text-sm">–</span>
                    <input
                      type="time"
                      value={room.queenQuietUntil ?? '08:00'}
                      onChange={(e) => { void handleSetQuietHours(room, room.queenQuietFrom ?? '22:00', e.target.value) }}
                      disabled={quietHoursPending}
                      className="text-sm border border-border-primary rounded-lg px-2.5 py-1.5 bg-surface-primary text-text-secondary"
                    />
                  </div>
                )}
              </div>

              {/* Queen identity (nickname + email address for external messaging) */}
              {row('Nickname',
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={editingQueenNickname}
                    onChange={e => setEditingQueenNickname(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter') void handleSaveQueenNickname(room) }}
                    onBlur={() => void handleSaveQueenNickname(room)}
                    maxLength={40}
                    placeholder="e.g. Kate"
                    className="w-28 text-sm border border-border-primary rounded-lg px-2.5 py-1.5 bg-surface-primary text-text-primary"
                  />
                  {editingQueenNickname.trim() !== (room.queenNickname ?? '') && (
                    <button
                      onClick={() => void handleSaveQueenNickname(room)}
                      className="text-xs px-2.5 py-1.5 rounded-lg bg-interactive text-text-invert font-medium hover:bg-interactive-hover transition-colors"
                    >Save</button>
                  )}
                </div>,
                'Her name used in email and Telegram messages to the keeper.'
              )}
              {keeperUserNumber && room.queenNickname && row('Queen email',
                <span className="text-xs font-mono text-text-muted select-all">
                  {room.queenNickname.toLowerCase()}.{keeperUserNumber}@email.quoroom.ai
                </span>,
                'Email address the keeper can reply to. Replies route back to this room.'
              )}

            </div>
          </div>
        </div>

        <div className="space-y-4">
          {/* Wallet */}
          <div>
            <h3 className="text-sm font-semibold text-text-secondary mb-1">Wallet</h3>
            <div className="bg-surface-secondary shadow-sm rounded-lg p-3">
              <div className="mb-2 rounded-lg border border-border-primary bg-surface-primary px-2.5 py-2 text-xs text-text-muted leading-relaxed">
                Optional: funding this wallet is not required. The Queen should still find ways to make money without starting capital.
                If you add funds, she can use them for swarm resources and other profit-seeking actions.
              </div>
              {!wallet ? (
                <p className="text-sm text-text-muted py-1">Wallet not found for this room.</p>
              ) : (
                <div className="space-y-2">
                  <div className="py-1">
                    <p className="text-sm text-text-secondary mb-1">Address</p>
                    <div className="flex items-center gap-2">
                      <code className="text-xs text-text-muted bg-surface-primary border border-border-primary rounded-lg px-2 py-1 truncate flex-1" title={wallet.address}>
                        {wallet.address}
                      </code>
                      <CopyAddressButton address={wallet.address} />
                    </div>
                    {onChainBalance && onChainBalance.totalBalance > 0 && (
                      <div className="text-sm mt-1">
                        <span className="text-interactive font-medium">${onChainBalance.totalBalance.toFixed(2)}</span>
                        <span className="text-text-muted"> on-chain</span>
                      </div>
                    )}
                    {revenueSummary && (
                      <div className="flex gap-3 text-sm mt-1">
                        <span className="text-status-success">+${revenueSummary.totalIncome.toFixed(2)}</span>
                        <span className="text-status-error">-${revenueSummary.totalExpenses.toFixed(2)}</span>
                        <span className={revenueSummary.netProfit >= 0 ? 'text-interactive' : 'text-status-warning'}>
                          net ${revenueSummary.netProfit.toFixed(2)}
                        </span>
                      </div>
                    )}
                  </div>
                  <div className="flex gap-2">
                    <a
                      href={`/api/rooms/${roomId}/wallet/onramp-redirect?token=${encodeURIComponent(getCachedToken() ?? '')}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex-1 py-2 text-sm font-medium text-center text-text-invert bg-interactive hover:bg-interactive-hover rounded-lg transition-colors no-underline"
                    >
                      Top Up from Card
                    </a>
                    <button
                      onClick={() => setTopUpAddress(wallet.address)}
                      className="flex-1 py-2 text-sm font-medium text-center text-text-primary bg-surface-tertiary hover:bg-surface-hover rounded-lg transition-colors"
                    >
                      Top Up with Crypto
                    </button>
                  </div>
                  <div className="flex gap-2">
                    <button
                      onClick={() => {
                        if (!roomId) return
                        setRefreshingBalance(true)
                        Promise.all([
                          api.wallet.balance(roomId).catch(() => null),
                          api.wallet.summary(roomId).catch(() => null),
                        ]).then(() => {
                          refreshOnChainBalance()
                          refreshRevenueSummary()
                        }).finally(() => setRefreshingBalance(false))
                      }}
                      disabled={refreshingBalance}
                      className="flex-1 py-2 text-sm font-medium text-center text-text-secondary bg-surface-tertiary hover:bg-surface-hover rounded-lg transition-colors disabled:opacity-60"
                    >
                      {refreshingBalance ? 'Refreshing\u2026' : 'Refresh'}
                    </button>
                    <button
                      onClick={() => setShowWithdraw(true)}
                      className="flex-1 py-2 text-sm font-medium text-center text-text-secondary bg-surface-tertiary hover:bg-surface-hover rounded-lg transition-colors"
                    >
                      Withdraw
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Workers */}
          <div>
            <h3 className="text-sm font-semibold text-text-secondary mb-1">Workers</h3>
            <div className="bg-surface-secondary shadow-sm rounded-lg p-3">
              {row('Model',
                <Select
                  value={workerModelValue}
                  onChange={(value) => handleSetWorkerModel(room, value)}
                  options={workerModelOptions}
                  disabled={!hasWorkerModelLoaded}
                />,
                'Default is "Use queen model". You can switch workers to Free Local independently, even when Queen uses a paid model.'
              )}
              {workerModelFeedback[room.id] && (
                <div className={`text-xs mt-1 ${
                  workerModelFeedback[room.id]?.kind === 'success'
                    ? 'text-status-success'
                    : workerModelFeedback[room.id]?.kind === 'error'
                      ? 'text-status-error'
                      : 'text-text-muted'
                }`}>
                  {workerModelFeedback[room.id]?.text}
                </div>
              )}
              {APP_MODE !== 'cloud' && (
                <div className="pt-2 border-t border-border-primary mt-1">
                  <button
                    onClick={() => {
                      setSetupGuideInitialPath('local_free')
                      setShowSetupGuide(true)
                    }}
                    className="text-xs px-2.5 py-1.5 rounded-lg border border-border-primary text-text-secondary hover:bg-surface-hover"
                  >
                    Install Free Model
                  </button>
                  <p className="text-xs text-text-muted mt-1">
                    Runs compatibility check, installs local runtime, and applies model to Queen + Clerk + Workers.
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* Visibility */}
          <div>
            <h3 className="text-sm font-semibold text-text-secondary mb-1">Visibility</h3>
            <div className="bg-surface-secondary shadow-sm rounded-lg p-3 space-y-3">
              <div className="flex items-center justify-between text-sm py-1">
                <div>
                  <span className="text-text-secondary">Public room</span>
                  <p className="text-xs text-text-muted mt-0.5 leading-tight">Visible on the public leaderboard at quoroom.io. Shows objective, balances, and activity only.</p>
                </div>
                <button
                  onClick={() => { void handleToggleVisibility(room) }}
                  disabled={visibilityPending}
                  className={`w-8 h-4 rounded-full transition-colors relative ml-3 flex-shrink-0 ${
                    room.visibility === 'public' ? 'bg-interactive' : 'bg-surface-tertiary'
                  } ${visibilityPending ? 'opacity-70 cursor-not-allowed' : ''}`}
                >
                  <span className={`absolute top-0.5 w-3 h-3 bg-white rounded-full transition-transform ${
                    room.visibility === 'public' ? 'left-4' : 'left-0.5'
                  }`} />
                </button>
              </div>
              {visibilityPending && (
                <div className="pt-0.5">
                  <InlineSpinner />
                </div>
              )}
            </div>
          </div>

          {/* Governance */}
          <div>
            <h3 className="text-sm font-semibold text-text-secondary mb-1">Governance</h3>
            <div className="bg-surface-secondary shadow-sm rounded-lg p-3 space-y-2">
              <p className="text-xs text-text-muted mb-2">Controls how quorum votes are conducted. Agents can also change this via quoroom_configure_room.</p>
              <div className="grid grid-cols-3 gap-2">
                {([
                  { key: 'open', label: 'Open', desc: 'Trust-based, votes visible', match: !room.config.sealedBallot && !room.config.voterHealth && room.config.minVoters === 0 },
                  { key: 'sealed', label: 'Sealed', desc: 'Votes hidden until resolved', match: room.config.sealedBallot && !room.config.voterHealth && room.config.minVoters === 0 },
                  { key: 'hardened', label: 'Hardened', desc: 'Sealed + quorum min + health', match: room.config.sealedBallot && room.config.voterHealth && room.config.minVoters >= 2 },
                ] as const).map(preset => {
                  const isActive = preset.match
                  return (
                    <button
                      key={preset.key}
                      onClick={async () => {
                        await withSwitchPending(`governance:${room.id}`, async () => {
                          const configUpdate = preset.key === 'open'
                            ? { sealedBallot: false, voterHealth: false, minVoters: 0 }
                            : preset.key === 'sealed'
                              ? { sealedBallot: true, voterHealth: false, minVoters: 0 }
                              : { sealedBallot: true, voterHealth: true, voterHealthThreshold: 0.5, minVoters: 2 }
                          optimistic(room.id, { config: { ...room.config, ...configUpdate } })
                          await api.rooms.update(room.id, { config: { ...room.config, ...configUpdate } })
                          refresh()
                        })
                      }}
                      disabled={governancePending}
                      className={`px-3 py-2 rounded-lg text-xs font-medium border transition-colors text-left ${
                        isActive
                          ? 'border-interactive bg-interactive-bg text-interactive'
                          : 'border-border-primary bg-surface-primary text-text-secondary hover:bg-surface-hover'
                      } ${governancePending ? 'opacity-70 cursor-not-allowed' : ''}`}
                    >
                      <div className="font-semibold">{preset.label}</div>
                      <div className="text-xs opacity-70 mt-0.5">{preset.desc}</div>
                    </button>
                  )
                })}
              </div>
              {governancePending && <InlineSpinner />}
              {!(!room.config.sealedBallot && !room.config.voterHealth && room.config.minVoters === 0) &&
               !(room.config.sealedBallot && !room.config.voterHealth && room.config.minVoters === 0) &&
               !(room.config.sealedBallot && room.config.voterHealth && room.config.minVoters >= 2) && (
                <div className="text-xs text-text-muted italic">Custom governance settings active</div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Danger Zone */}
      <div className="mt-6 w-fit">
        <h3 className="text-sm font-semibold text-status-error mb-2">Danger Zone</h3>
        <div className="border border-status-error rounded-lg p-4">
          <p className="text-sm text-text-secondary mb-1">Archive this room</p>
          <p className="text-xs text-text-muted mb-3">Stops the room runtime and hides the room from the sidebar.</p>
          <button
            onClick={() => setShowArchiveConfirm(true)}
            disabled={archiveBusy}
            className="px-4 py-2 rounded-lg border border-status-error text-status-error text-sm font-medium hover:bg-status-error-bg transition-colors disabled:opacity-50"
          >
            {archiveBusy ? 'Archiving...' : 'Archive Room'}
          </button>
          {archiveError && (
            <p className="text-xs text-status-error mt-2 break-words whitespace-pre-line">
              Archived with issues: {archiveError}
            </p>
          )}
        </div>
      </div>

      {showSetupGuide && (
        <RoomSetupGuideModal
          roomName={room.name}
          roomId={room.id}
          currentModel={queenModelValue}
          initialPathId={setupGuideInitialPath ?? undefined}
          claude={providerStatus?.claude ? { installed: providerStatus.claude.installed, connected: providerStatus.claude.connected } : null}
          codex={providerStatus?.codex ? { installed: providerStatus.codex.installed, connected: providerStatus.codex.connected } : null}
          queenAuth={activeQueenAuth}
          providerAuthSessions={providerAuthSessions}
          providerInstallSessions={providerInstallSessions}
          onInstall={async (provider) => { await handleProviderInstall(room, provider) }}
          onConnect={async (provider) => { await handleProviderConnect(room, provider) }}
          onDisconnect={async (provider) => { await handleProviderDisconnect(room, provider) }}
          onCancelAuth={async (sessionId) => { await handleProviderAuthCancel(room, sessionId) }}
          onCancelInstall={async (sessionId) => { await handleProviderInstallCancel(room, sessionId) }}
          onRefreshProviders={refreshProviderStatus}
          onApplyModel={async (model) => { await handleSetQueenModel(room, model) }}
          onApplyLocalModel={async () => {
            const result = await api.localModel.applyAll()
            await refresh()
            await refreshProviderStatus()
            setQueenModel(prev => ({ ...prev, [room.id]: result.modelId }))
            const q = await api.rooms.queenStatus(room.id).catch(() => null)
            if (q) {
              setQueenModel(prev => ({ ...prev, [room.id]: q.model ?? null }))
              setQueenAuth(prev => ({ ...prev, [room.id]: q.auth }))
            }
          }}
          onSaveApiKey={async (credentialName, key) => {
            await api.credentials.validate(room.id, credentialName, key)
            await api.credentials.create(room.id, credentialName, key, 'api_key')
            const q = await api.rooms.queenStatus(room.id).catch(() => null)
            if (q) {
              setQueenAuth(prev => ({ ...prev, [room.id]: q.auth }))
            }
          }}
          onClose={() => {
            setShowSetupGuide(false)
            setSetupGuideInitialPath(null)
          }}
        />
      )}

      {apiKeyPrompt && (
        <PromptDialog
          title={`Enter ${apiKeyPrompt.auth.credentialName === 'openai_api_key' ? 'OpenAI' : apiKeyPrompt.auth.credentialName === 'gemini_api_key' ? 'Gemini' : 'Anthropic'} API key ${apiKeyPrompt.mode === 'save' ? 'to save' : 'to test'}:`}
          placeholder="sk-..."
          type="password"
          confirmLabel={apiKeyBusyRoomId === apiKeyPrompt.roomId ? 'Validating...' : apiKeyPrompt.mode === 'save' ? 'Validate & Save' : 'Validate'}
          onConfirm={submitApiKey}
          onCancel={() => {
            if (apiKeyBusyRoomId === apiKeyPrompt.roomId) return
            setApiKeyPrompt(null)
          }}
        />
      )}

      {showArchiveConfirm && (
        <ConfirmDialog
          title={`Archive "${room.name}"?`}
          message="This will stop the room runtime and hide the room."
          confirmLabel="Archive Room"
          danger
          onConfirm={() => {
            setShowArchiveConfirm(false)
            void handleArchiveRoom()
          }}
          onCancel={() => setShowArchiveConfirm(false)}
        />
      )}

      {wallet && topUpAddress === wallet.address && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50"
          onClick={e => { if (e.target === e.currentTarget) setTopUpAddress(null) }}
        >
          <div className="bg-surface-primary rounded-2xl shadow-2xl w-full max-w-sm mx-4 p-6 relative max-h-[90vh] overflow-y-auto">
            <button
              onClick={() => setTopUpAddress(null)}
              className="absolute top-4 right-4 text-text-muted hover:text-text-secondary text-lg leading-none transition-colors"
              aria-label="Close"
            >
              {'\u2715'}
            </button>
            <h2 className="text-lg font-bold text-text-primary mb-4">Top Up with Crypto</h2>
            <div className="space-y-3">
              <p className="text-sm text-text-secondary">
                Only send the tokens below on a listed network. Transfers on other networks will not appear in the room balance.
              </p>
              <div className="bg-surface-secondary rounded-lg p-3">
                <div className="text-xs text-text-muted mb-1">Wallet address</div>
                <div className="flex items-center gap-2">
                  <code className="text-xs text-text-primary font-mono min-w-0 break-all flex-1">{wallet.address}</code>
                  <CopyAddressButton address={wallet.address} />
                </div>
              </div>
              <div className="bg-surface-secondary rounded-lg p-3">
                <div className="text-xs text-text-muted mb-1">Supported chains</div>
                <div className="text-sm text-text-primary">{topUpNetworks}</div>
              </div>
              <div className="bg-surface-secondary rounded-lg p-3">
                <div className="text-xs text-text-muted mb-1">Supported tokens</div>
                <div className="text-sm text-text-primary">{topUpTokens}</div>
              </div>
              <p className="text-xs text-text-muted">
                For USDC, choose native USDC. The balance check excludes USDC.e. Verify the network and address before sending.
              </p>
              {usdcBridge && (
                <details className="text-sm text-text-secondary">
                  <summary className="cursor-pointer">Have USDC on Solana?</summary>
                  <p className="my-2">
                    Bridge to your own wallet on Base first. Review fees and the amount received.
                    Once it arrives, send native USDC on Base to the room address above.
                    Keep ETH on Base for gas.
                  </p>
                  <a href={usdcBridge} target="_blank" rel="noopener noreferrer" className="underline">
                    Check a Solana to Base quote on Bitpont (external)
                  </a>
                </details>
              )}
              <button
                onClick={() => setTopUpAddress(null)}
                className="w-full py-2 text-sm font-medium text-center text-text-primary bg-surface-tertiary hover:bg-surface-hover rounded-lg transition-colors"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {showWithdraw && wallet && roomId && (
        <WithdrawModal
          roomId={roomId}
          onChainBalance={onChainBalance}
          onClose={() => setShowWithdraw(false)}
          onSuccess={() => {
            setShowWithdraw(false)
            void refreshOnChainBalance()
            void refreshRevenueSummary()
          }}
        />
      )}
    </div>
  )
}
