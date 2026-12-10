import {
    CONTEXT_LIMIT_MAX_TOKENS,
    CONTEXT_LIMIT_MIN_TOKENS,
    getCodexCollaborationModeLabel,
    getCompactCommandForFlavor,
    getCopilotAgentModeLabel,
    getEffectiveContextMax,
    getPermissionModeLabel,
    getPermissionModeTone,
    isPermissionModeAllowedForFlavor
} from '@hapi/protocol'
import type { PermissionModeTone } from '@hapi/protocol'
import * as Popover from '@radix-ui/react-popover'
import { useEffect, useMemo, useState } from 'react'
import type { AgentState, CodexCollaborationMode, PermissionMode, SessionStatsResponse } from '@/types/api'
import type { ConversationStatus } from '@/realtime/types'
import { getContextBudgetTokens } from '@/chat/modelConfig'
import {
    formatReasoningLabel,
    formatCompactReasoningLabel,
    getReasoningEffortForFlavor,
    shouldShowReasoningStatusLabel
} from '@/lib/codexStatusLabels'
import { isFastServiceTier } from './codexFastMode'
import { useTranslation } from '@/lib/use-translation'
import { useSessionHeaderMetadata } from '@/hooks/useSessionHeaderMetadata'
import {
    getPendingRequestDetail,
    getPendingRequestEntries,
    getPendingRequestStatusText,
    type PendingRequestEntry
} from '@/lib/pendingRequests'

// Vibing messages for thinking state
const VIBING_MESSAGES = [
    "Accomplishing", "Actioning", "Actualizing", "Baking", "Booping", "Brewing",
    "Calculating", "Cerebrating", "Channelling", "Churning", "Clauding", "Coalescing",
    "Cogitating", "Computing", "Combobulating", "Concocting", "Conjuring", "Considering",
    "Contemplating", "Cooking", "Crafting", "Creating", "Crunching", "Deciphering",
    "Deliberating", "Determining", "Discombobulating", "Divining", "Doing", "Effecting",
    "Elucidating", "Enchanting", "Envisioning", "Finagling", "Flibbertigibbeting",
    "Forging", "Forming", "Frolicking", "Generating", "Germinating", "Hatching",
    "Herding", "Honking", "Ideating", "Imagining", "Incubating", "Inferring",
    "Manifesting", "Marinating", "Meandering", "Moseying", "Mulling", "Mustering",
    "Musing", "Noodling", "Percolating", "Perusing", "Philosophising", "Pontificating",
    "Pondering", "Processing", "Puttering", "Puzzling", "Reticulating", "Ruminating",
    "Scheming", "Schlepping", "Shimmying", "Simmering", "Smooshing", "Spelunking",
    "Spinning", "Stewing", "Sussing", "Synthesizing", "Thinking", "Tinkering",
    "Transmuting", "Unfurling", "Unravelling", "Vibing", "Wandering", "Whirring",
    "Wibbling", "Wizarding", "Working", "Wrangling"
]

const PERMISSION_TONE_CLASSES: Record<PermissionModeTone, string> = {
    neutral: 'text-[var(--app-hint)]',
    info: 'text-blue-500',
    warning: 'text-amber-500',
    danger: 'text-red-500'
}

const CONTEXT_WARNING_THRESHOLD_PERCENT = 70
const CONTEXT_DANGER_THRESHOLD_PERCENT = 90

function getConnectionStatus(
    active: boolean,
    thinking: boolean,
    pendingRequests: readonly PendingRequestEntry[],
    voiceStatus: ConversationStatus | undefined,
    backgroundTaskCount: number,
    t: (key: string) => string
): { text: string; color: string; dotColor: string; isPulsing: boolean; hasPendingRequests: boolean } {
    // Voice connecting takes priority
    if (voiceStatus === 'connecting') {
        return {
            text: t('voice.connecting'),
            color: 'text-[#007AFF]',
            dotColor: 'bg-[#007AFF]',
            isPulsing: true,
            hasPendingRequests: false
        }
    }

    if (!active) {
        return {
            text: t('misc.offline'),
            color: 'text-[#999]',
            dotColor: 'bg-[#999]',
            isPulsing: false,
            hasPendingRequests: false
        }
    }

    const pendingText = getPendingRequestStatusText(pendingRequests, t)
    if (pendingText) {
        return {
            text: pendingText,
            color: 'text-[var(--app-badge-warning-text)]',
            dotColor: 'bg-[var(--app-badge-warning-text)]',
            isPulsing: true,
            hasPendingRequests: true
        }
    }

    if (thinking) {
        const vibingMessage = VIBING_MESSAGES[Math.floor(Math.random() * VIBING_MESSAGES.length)].toLowerCase() + '…'
        return {
            text: vibingMessage,
            color: 'text-[#007AFF]',
            dotColor: 'bg-[#007AFF]',
            isPulsing: true,
            hasPendingRequests: false
        }
    }

    if (backgroundTaskCount > 0) {
        return {
            text: `${backgroundTaskCount} background task${backgroundTaskCount > 1 ? 's' : ''} running`,
            color: 'text-[#007AFF]',
            dotColor: 'bg-[#007AFF]',
            isPulsing: true,
            hasPendingRequests: false
        }
    }

    return {
        text: t('misc.online'),
        color: 'text-[#34C759]',
        dotColor: 'bg-[#34C759]',
        isPulsing: false,
        hasPendingRequests: false
    }
}

export function getContextWarning(contextSize: number, maxContextSize: number): { color: string } {
    const percentageUsed = (contextSize / maxContextSize) * 100

    if (percentageUsed >= CONTEXT_DANGER_THRESHOLD_PERCENT) {
        return { color: 'text-red-500' }
    } else if (percentageUsed >= CONTEXT_WARNING_THRESHOLD_PERCENT) {
        return { color: 'text-amber-500' }
    } else {
        return { color: 'text-[var(--app-hint)]' }
    }
}

function formatTokenCount(value: number): string {
    if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
    if (value >= 1_000) return `${Math.round(value / 1_000)}k`
    return String(value)
}

/** The limit editor works in thousands: 1000 means 1M tokens. */
export function formatContextLimitDraft(limit: number | null | undefined): string {
    if (typeof limit !== 'number' || !Number.isFinite(limit) || limit <= 0) return ''
    return String(Math.round(limit / 1_000))
}

function getContextPercentages(contextSize: number, maxContextSize: number): {
    usedPercentage: number
    remainingPercentage: number
} {
    const usedPercentage = Math.min(100, Math.max(0, Math.round((contextSize / maxContextSize) * 100)))
    return { usedPercentage, remainingPercentage: 100 - usedPercentage }
}

export function formatContextUsageLabel(contextSize: number, maxContextSize: number | null | undefined): string {
    if (!maxContextSize) return `${formatTokenCount(contextSize)} used`
    const { usedPercentage } = getContextPercentages(contextSize, maxContextSize)
    return `${usedPercentage}% · ${formatTokenCount(contextSize)} / ${formatTokenCount(maxContextSize)}`
}

export function formatCompactContextUsageLabel(contextSize: number, maxContextSize: number | null | undefined): string {
    if (!maxContextSize) return `ctx ${formatTokenCount(contextSize)}`
    const { remainingPercentage } = getContextPercentages(contextSize, maxContextSize)
    return `ctx ${formatTokenCount(maxContextSize)} (${remainingPercentage}% left)`
}

export function getContextUsageDetails(
    contextSize: number,
    maxContextSize: number | null | undefined,
    contextCacheRead: number | null | undefined
): {
    cacheRead: string | null
    used: string
    usedPercentage: number | null
    remaining: string | null
    remainingPercentage: number | null
} {
    if (!maxContextSize) {
        return {
            cacheRead: contextCacheRead && contextCacheRead > 0 ? formatTokenCount(contextCacheRead) : null,
            used: formatTokenCount(contextSize),
            usedPercentage: null,
            remaining: null,
            remainingPercentage: null
        }
    }

    const { usedPercentage, remainingPercentage } = getContextPercentages(contextSize, maxContextSize)
    return {
        cacheRead: contextCacheRead && contextCacheRead > 0 ? formatTokenCount(contextCacheRead) : null,
        used: formatTokenCount(contextSize),
        usedPercentage,
        remaining: formatTokenCount(Math.max(0, maxContextSize - contextSize)),
        remainingPercentage
    }
}

export function shouldShowCodexFastBadge(
    agentFlavor: string | null | undefined,
    serviceTier: string | null | undefined
): boolean {
    return agentFlavor === 'codex' && isFastServiceTier(serviceTier)
}

function formatOneDecimal(value: number): string {
    return String(Math.round(value * 10) / 10)
}

/** Whole-session step counts: `3 rounds 31 steps`. */
export function formatSessionStatsCounts(turns: number, steps: number, t: (key: string, params?: Record<string, string | number>) => string): string {
    return steps > 0
        ? t('misc.statsCounts', { turns, steps })
        : t('misc.statsTurns', { turns })
}

/** Format a tok/s reading: ten and up whole, slower averages keep one decimal. */
export function formatTokensPerSecond(value: number | null | undefined): string | null {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null
    const rounded = value >= 10 ? String(Math.round(value)) : formatOneDecimal(value)
    return `${rounded} tok/s`
}

/**
 * Average generation speed for the steps that carry timing. Ten tokens per
 * second and up are shown whole; slower averages keep one decimal.
 */
export function formatSessionStatsSpeed(
    generationMs: number | null | undefined,
    generationOutputTokens: number | null | undefined
): string | null {
    if (typeof generationMs !== 'number' || !Number.isSafeInteger(generationMs) || generationMs <= 0) return null
    if (typeof generationOutputTokens !== 'number' || !Number.isSafeInteger(generationOutputTokens) || generationOutputTokens <= 0) return null
    return formatTokensPerSecond(generationOutputTokens / (generationMs / 1_000))
}

export function formatSessionStatsTokens(totalTokens: number): string | null {
    if (!Number.isSafeInteger(totalTokens) || totalTokens <= 0) return null
    return `${formatTokenCount(totalTokens)} tok`
}

/**
 * Cache reads as a share of billed prompt input. A partial hit never rounds up
 * to a misleading 100%: it keeps hundredths instead.
 */
export function formatSessionStatsCacheHit(
    cacheReadTokens: number | null | undefined,
    inputTokens: number | null | undefined
): string | null {
    if (typeof cacheReadTokens !== 'number' || !Number.isSafeInteger(cacheReadTokens) || cacheReadTokens <= 0) return null
    if (typeof inputTokens !== 'number' || !Number.isSafeInteger(inputTokens) || inputTokens <= 0) return null
    if (cacheReadTokens >= inputTokens) return '100'
    const percent = (cacheReadTokens / inputTokens) * 100
    if (!Number.isFinite(percent) || percent <= 0) return null
    const rounded = Math.round(percent)
    if (rounded < 100) return String(rounded)
    return (Math.floor(percent * 100) / 100).toFixed(2).replace(/\.?0+$/, '')
}

export function formatSessionStatsDuration(
    durationMs: number | null | undefined,
    t: (key: string, params?: Record<string, string | number>) => string
): string | null {
    if (typeof durationMs !== 'number' || !Number.isSafeInteger(durationMs) || durationMs <= 0) return null
    const totalSeconds = durationMs / 1_000
    // Sub-minute readings keep one decimal so short tool calls stay legible.
    const roundedTenths = Math.round(totalSeconds * 10) / 10
    if (roundedTenths <= 0) return null
    if (roundedTenths < 60) {
        return t('misc.statsSeconds', { value: roundedTenths })
    }
    const roundedSeconds = Math.round(totalSeconds)
    const minutes = Math.floor(roundedSeconds / 60)
    const seconds = roundedSeconds % 60
    if (minutes >= 60) {
        return t('misc.statsHoursMinutes', {
            hours: Math.floor(minutes / 60),
            minutes: minutes % 60
        })
    }
    return t('misc.statsMinutesSeconds', { minutes, seconds })
}

export function StatusBar(props: {
    active: boolean
    thinking: boolean
    agentState: AgentState | null | undefined
    backgroundTaskCount?: number
    contextSize?: number
    contextCacheRead?: number
    contextWindow?: number | null
    /** Per-session context ceiling in tokens; null/undefined = native window. */
    contextLimit?: number | null
    /** Persist a new per-session ceiling; presence also enables the editor. */
    onContextLimitChange?: (contextLimit: number | null) => Promise<void> | void
    /** Send the flavor's compact command; presence enables the button. */
    onCompact?: () => void
    compactDisabled?: boolean
    /**
     * Model to use for the context-window fallback heuristic when
     * contextWindow is absent. Falls back to `model`. Callers pass the
     * usage-bearing message's own model here so local Claude sessions (whose
     * session.model is often null) still resolve a plausible window.
     */
    contextModel?: string | null
    model?: string | null
    modelReasoningEffort?: string | null
    effort?: string | null
    serviceTier?: string | null
    permissionMode?: PermissionMode
    collaborationMode?: CodexCollaborationMode
    copilotAgentMode?: import('@hapi/protocol').CopilotAgentMode
    agentFlavor?: string | null
    voiceStatus?: ConversationStatus
    /** Whole-session activity/token totals; see SessionStatsResponse. */
    sessionStats?: SessionStatsResponse | null
    onPendingRequestClick?: (requestId: string) => void
}) {
    const { t } = useTranslation()
    const { preferences: headerMetadata } = useSessionHeaderMetadata()
    const [pendingMenuOpen, setPendingMenuOpen] = useState(false)
    const pendingRequests = useMemo(
        () => getPendingRequestEntries(props.agentState?.requests),
        [props.agentState?.requests]
    )
    const connectionStatus = useMemo(
        () => getConnectionStatus(props.active, props.thinking, pendingRequests, props.voiceStatus, props.backgroundTaskCount ?? 0, t),
        [props.active, props.thinking, pendingRequests, props.voiceStatus, props.backgroundTaskCount, t]
    )

    const contextHeuristicModel = props.contextModel ?? props.model
    // The configured per-session ceiling wins over the model's native window,
    // but never extends it: a 1M limit on a 200k model still shows 200k.
    const maxContextSize = useMemo(
        () => getEffectiveContextMax(
            props.contextWindow ?? getContextBudgetTokens(contextHeuristicModel, props.agentFlavor),
            props.contextLimit
        ),
        [props.contextWindow, props.contextLimit, contextHeuristicModel, props.agentFlavor]
    )
    const contextWarning = useMemo(
        () => {
            if (props.contextSize === undefined || !maxContextSize) return null
            return getContextWarning(props.contextSize, maxContextSize)
        },
        [props.contextSize, maxContextSize]
    )
    const contextUsageLabel = useMemo(() => {
        if (props.contextSize === undefined) return null
        return formatContextUsageLabel(props.contextSize, maxContextSize)
    }, [props.contextSize, maxContextSize])
    const compactContextUsageLabel = useMemo(() => {
        if (props.contextSize === undefined) return null
        return formatCompactContextUsageLabel(props.contextSize, maxContextSize)
    }, [props.contextSize, maxContextSize])
    const contextUsageDetails = useMemo(() => {
        if (props.contextSize === undefined) return null
        return getContextUsageDetails(props.contextSize, maxContextSize, props.contextCacheRead)
    }, [props.contextSize, props.contextCacheRead, maxContextSize])
    const contextUsedPercentage = contextUsageDetails?.usedPercentage ?? null

    const sessionStatsSpeed = useMemo(
        () => formatSessionStatsSpeed(props.sessionStats?.generationMs, props.sessionStats?.generationOutputTokens),
        [props.sessionStats]
    )
    const sessionStatsCacheHitPercent = useMemo(
        () => {
            const stats = props.sessionStats
            return stats ? formatSessionStatsCacheHit(stats.cacheReadTokens, stats.inputTokens) : null
        },
        [props.sessionStats]
    )
    const sessionStatsCacheHit = useMemo(
        () => sessionStatsCacheHitPercent ? t('misc.statsCacheHit', { percent: sessionStatsCacheHitPercent }) : null,
        [sessionStatsCacheHitPercent, t]
    )
    const sessionStatsActivity = useMemo(() => {
        const stats = props.sessionStats
        if (!stats || (stats.steps <= 0 && stats.turns <= 0)) return null
        const counts = formatSessionStatsCounts(stats.turns, stats.steps, t)
        return sessionStatsSpeed ? `${counts} · ${sessionStatsSpeed}` : counts
    }, [props.sessionStats, sessionStatsSpeed, t])
    const sessionStatsUsage = useMemo(() => {
        const stats = props.sessionStats
        if (!stats) return null
        const total = formatSessionStatsTokens(stats.totalTokens)
        if (!total) return null
        return sessionStatsCacheHit ? `${total} · ${sessionStatsCacheHit}` : total
    }, [props.sessionStats, sessionStatsCacheHit])
    const sessionStatsTimingRows = useMemo(() => {
        const stats = props.sessionStats
        if (!stats) return []
        const rows: Array<{ label: string; value: string }> = []
        const modelTime = formatSessionStatsDuration(stats.generationMs, t)
        if (modelTime) rows.push({ label: t('misc.statsModelTime'), value: modelTime })
        const toolTime = formatSessionStatsDuration(stats.toolMs, t)
        if (toolTime) rows.push({ label: t('misc.statsToolTime'), value: toolTime })
        if (sessionStatsSpeed) rows.push({ label: t('misc.statsAvgTps'), value: sessionStatsSpeed })
        const maxSpeed = formatTokensPerSecond(stats.generationSpeedMax)
        if (maxSpeed) rows.push({ label: t('misc.statsMaxTps'), value: maxSpeed })
        const minSpeed = formatTokensPerSecond(stats.generationSpeedMin)
        if (minSpeed) rows.push({ label: t('misc.statsMinTps'), value: minSpeed })
        return rows
    }, [props.sessionStats, sessionStatsSpeed, t])
    const sessionStatsTokenRows = useMemo(() => {
        const stats = props.sessionStats
        if (!stats) return []
        const rows: Array<{ label: string; value: string }> = []
        if (sessionStatsCacheHitPercent) {
            rows.push({ label: t('misc.statsCacheHitRow'), value: `${sessionStatsCacheHitPercent}%` })
        }
        const uncachedInput = Math.max(0, stats.inputTokens - stats.cacheReadTokens - stats.cacheCreationTokens)
        rows.push({ label: t('misc.statsUncachedInput'), value: `${uncachedInput.toLocaleString()} tok` })
        if (stats.cacheReadTokens > 0) {
            rows.push({ label: t('misc.statsCacheRead'), value: `${stats.cacheReadTokens.toLocaleString()} tok` })
        }
        if (stats.cacheCreationTokens > 0) {
            rows.push({ label: t('misc.statsCacheWrite'), value: `${stats.cacheCreationTokens.toLocaleString()} tok` })
        }
        if (stats.outputTokens > 0) {
            rows.push({ label: t('misc.statsOutput'), value: `${stats.outputTokens.toLocaleString()} tok` })
        }
        return rows
    }, [props.sessionStats, sessionStatsCacheHitPercent, t])

    const compactCommand = getCompactCommandForFlavor(props.agentFlavor)
    const canConfigureContextLimit = Boolean(props.onContextLimitChange) && compactCommand !== null
    const contextLimit = props.contextLimit ?? null
    const [popoverOpen, setPopoverOpen] = useState(false)
    const [limitDraft, setLimitDraft] = useState(() => formatContextLimitDraft(contextLimit))
    const [savingLimit, setSavingLimit] = useState(false)

    useEffect(() => {
        setLimitDraft(formatContextLimitDraft(contextLimit))
    }, [contextLimit])

    const saveContextLimit = async (next: number | null) => {
        if (!props.onContextLimitChange || savingLimit) return
        setSavingLimit(true)
        try {
            await props.onContextLimitChange(next)
            setLimitDraft(formatContextLimitDraft(next))
        } catch {
            // The caller already reports the failure (haptics + console); keep
            // the popover open so the operator can retry the same value.
        } finally {
            setSavingLimit(false)
        }
    }

    const saveContextLimitFromDraft = () => {
        const parsed = Number.parseFloat(limitDraft)
        if (!Number.isFinite(parsed)) return
        const tokens = Math.round(parsed * 1_000)
        void saveContextLimit(Math.min(CONTEXT_LIMIT_MAX_TOKENS, Math.max(CONTEXT_LIMIT_MIN_TOKENS, tokens)))
    }

    const permissionMode = props.permissionMode
    // Copilot always shows permission (including Default) so model=auto sessions
    // still surface the bottom-right mode chip. Other flavors keep Codex-style
    // "hide default" parity.
    const displayPermissionMode = permissionMode
        && isPermissionModeAllowedForFlavor(permissionMode, props.agentFlavor)
        && (permissionMode !== 'default' || props.agentFlavor === 'copilot')
        ? permissionMode
        : null

    const permissionModeLabel = displayPermissionMode ? getPermissionModeLabel(displayPermissionMode) : null
    const permissionModeTone = displayPermissionMode ? getPermissionModeTone(displayPermissionMode) : null
    const permissionModeColor = permissionModeTone ? PERMISSION_TONE_CLASSES[permissionModeTone] : 'text-[var(--app-hint)]'
    const displayCollaborationMode = props.agentFlavor === 'codex' && props.collaborationMode === 'plan'
        ? props.collaborationMode
        : null
    const collaborationModeLabel = displayCollaborationMode
        ? getCodexCollaborationModeLabel(displayCollaborationMode)
        : null
    const displayCopilotAgentMode = props.agentFlavor === 'copilot'
        && props.copilotAgentMode
        && props.copilotAgentMode !== 'interactive'
        ? props.copilotAgentMode
        : null
    const copilotAgentModeLabel = displayCopilotAgentMode
        ? getCopilotAgentModeLabel(displayCopilotAgentMode)
        : null
    const reasoningEffort = getReasoningEffortForFlavor(
        props.agentFlavor,
        props.modelReasoningEffort,
        props.effort
    )
    const displaysReasoning = shouldShowReasoningStatusLabel(props.agentFlavor, reasoningEffort)
    const reasoningLabel = displaysReasoning
        ? formatReasoningLabel(reasoningEffort, headerMetadata.showLabels)
        : null
    const compactReasoningLabel = displaysReasoning
        ? formatCompactReasoningLabel(reasoningEffort)
        : null
    const codexFastMode = shouldShowCodexFastBadge(props.agentFlavor, props.serviceTier)

    return (
        <div className="flex min-w-0 items-baseline justify-between gap-2 px-2 pb-1">
            <div className="flex min-w-0 items-baseline gap-2">
                {connectionStatus.hasPendingRequests && props.onPendingRequestClick ? (
                    pendingRequests.length === 1 ? (
                        <button
                            type="button"
                            className="relative top-px flex shrink-0 cursor-pointer items-center gap-1.5 rounded-sm bg-transparent p-0 text-left outline-none focus-visible:ring-1 focus-visible:ring-[var(--app-link)] sm:top-0.5"
                            aria-label={connectionStatus.text}
                            title={connectionStatus.text}
                            onClick={() => props.onPendingRequestClick?.(pendingRequests[0]!.id)}
                        >
                            <span
                                aria-hidden="true"
                                className={`h-2 w-2 rounded-full ${connectionStatus.dotColor} ${connectionStatus.isPulsing ? 'animate-pulse' : ''}`}
                            />
                            <span className={`whitespace-nowrap text-xs ${connectionStatus.color}`}>
                                {connectionStatus.text}
                            </span>
                        </button>
                    ) : (
                        <Popover.Root open={pendingMenuOpen} onOpenChange={setPendingMenuOpen}>
                            <Popover.Trigger asChild>
                                <button
                                    type="button"
                                    className="relative top-px flex shrink-0 cursor-pointer items-center gap-1.5 rounded-sm bg-transparent p-0 text-left outline-none focus-visible:ring-1 focus-visible:ring-[var(--app-link)] sm:top-0.5"
                                    aria-label={connectionStatus.text}
                                    title={connectionStatus.text}
                                >
                                    <span
                                        aria-hidden="true"
                                        className={`h-2 w-2 rounded-full ${connectionStatus.dotColor} ${connectionStatus.isPulsing ? 'animate-pulse' : ''}`}
                                    />
                                    <span className={`whitespace-nowrap text-xs ${connectionStatus.color}`}>
                                        {connectionStatus.text}
                                    </span>
                                </button>
                            </Popover.Trigger>
                            <Popover.Portal>
                                <Popover.Content
                                    side="top"
                                    align="start"
                                    alignOffset={-8}
                                    sideOffset={6}
                                    collisionPadding={12}
                                    className="z-50 w-[calc(100vw-1.5rem)] rounded-md border border-[var(--app-border)] bg-[var(--app-bg)] p-1 shadow-lg sm:w-fit sm:min-w-[14rem] sm:max-w-[28rem]"
                                >
                                    <div className="flex flex-col">
                                        {pendingRequests.map((request) => {
                                            const detail = getPendingRequestDetail(request)
                                            const label = request.kind === 'input'
                                                ? t('misc.inputRequired')
                                                : t('misc.permissionRequired')
                                            const moreLabel = detail.moreCount > 0
                                                ? t('misc.moreQuestions', { count: detail.moreCount })
                                                : null
                                            const accessibleDetail = moreLabel
                                                ? `${detail.text} ${moreLabel}`
                                                : detail.text
                                            return (
                                                <button
                                                    key={request.id}
                                                    type="button"
                                                    aria-label={`${label} ${accessibleDetail}`}
                                                    title={accessibleDetail}
                                                    className="flex min-h-12 w-full min-w-0 items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-[var(--app-subtle-bg)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--app-link)]"
                                                    onClick={() => {
                                                        setPendingMenuOpen(false)
                                                        props.onPendingRequestClick?.(request.id)
                                                    }}
                                                >
                                                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                                                        <span className="font-medium text-[var(--app-fg)]">
                                                            {label}
                                                        </span>
                                                        <span className="flex min-w-0 items-baseline gap-1.5 text-[11px] text-[var(--app-hint)]">
                                                            <span className={`min-w-0 truncate ${request.kind === 'permission' ? 'font-mono' : ''}`}>
                                                                {detail.text}
                                                            </span>
                                                            {moreLabel ? (
                                                                <span className="shrink-0 whitespace-nowrap">{moreLabel}</span>
                                                            ) : null}
                                                        </span>
                                                    </span>
                                                    <span aria-hidden="true" className="shrink-0 text-base text-[var(--app-hint)]">›</span>
                                                </button>
                                            )
                                        })}
                                    </div>
                                </Popover.Content>
                            </Popover.Portal>
                        </Popover.Root>
                    )
                ) : (
                    <div className="relative top-px sm:top-0.5 flex shrink-0 items-center gap-1.5">
                        <span
                            className={`h-2 w-2 rounded-full ${connectionStatus.dotColor} ${connectionStatus.isPulsing ? 'animate-pulse' : ''}`}
                        />
                        <span className={`whitespace-nowrap text-xs ${connectionStatus.color}`}>
                            {connectionStatus.text}
                        </span>
                    </div>
                )}
                {contextUsageLabel ? (
                    <Popover.Root open={popoverOpen} onOpenChange={setPopoverOpen}>
                        <Popover.Trigger asChild>
                            <button
                                type="button"
                                aria-label={t('misc.contextDetails')}
                                className={`min-w-0 cursor-pointer whitespace-nowrap rounded-sm bg-transparent px-0 py-px text-[10px] leading-4 outline-none focus-visible:ring-1 focus-visible:ring-[var(--app-link)] ${contextWarning?.color ?? 'text-[var(--app-hint)]'}`}
                            >
                                <span className="sm:hidden">{compactContextUsageLabel}</span>
                                {/* The bar is absolutely positioned so the button's
                                    baseline comes from the label instead of the 4px
                                    bar; that keeps this chip shareable with the
                                    stats text on the same baseline. */}
                                <span className={contextUsedPercentage !== null ? 'relative hidden pl-14 sm:block' : 'hidden sm:block'}>
                                    {contextUsedPercentage !== null ? (
                                        <span
                                            aria-hidden="true"
                                            className="absolute left-0 top-1/2 h-1 w-12 -translate-y-1/2 overflow-hidden rounded-full bg-[var(--app-link-muted)]"
                                        >
                                            <span
                                                className="block h-full rounded-full bg-current"
                                                style={{ width: `${contextUsedPercentage}%` }}
                                            />
                                        </span>
                                    ) : null}
                                    <span>{contextUsageLabel}</span>
                                </span>
                            </button>
                        </Popover.Trigger>
                        <Popover.Portal>
                            <Popover.Content
                                side="top"
                                align="start"
                                sideOffset={6}
                                collisionPadding={8}
                                className="z-50 rounded-md border border-[var(--app-border)] bg-[var(--app-bg)] px-3 py-2 shadow-lg"
                            >
                                <div className="flex max-w-[min(22rem,calc(100vw-1rem))] flex-col gap-1 text-xs leading-tight text-[var(--app-fg)]">
                                    {contextUsageDetails?.cacheRead ? (
                                        <span className="break-words">
                                            {t('misc.contextCache', { value: contextUsageDetails.cacheRead })}
                                        </span>
                                    ) : null}
                                    <span className="break-words">
                                        {contextUsageDetails?.usedPercentage === null
                                            ? t('misc.contextUsedTokens', { value: contextUsageDetails.used })
                                            : t('misc.contextUsed', {
                                                value: contextUsageDetails?.used ?? '',
                                                percent: contextUsageDetails?.usedPercentage ?? 0
                                            })}
                                    </span>
                                    {contextUsageDetails?.remaining && contextUsageDetails.remainingPercentage !== null ? (
                                        <span className="break-words">
                                            {t('misc.contextRemaining', {
                                                value: contextUsageDetails.remaining,
                                                percent: contextUsageDetails.remainingPercentage
                                            })}
                                        </span>
                                    ) : null}
                                    {canConfigureContextLimit ? (
                                        <div className="mt-1 flex flex-col gap-1 border-t border-[var(--app-border)] pt-2">
                                            <div className="flex items-center gap-1.5">
                                                <span className="shrink-0 text-[var(--app-hint)]">
                                                    {t('misc.contextLimit')}
                                                </span>
                                                <input
                                                    type="number"
                                                    inputMode="numeric"
                                                    min={CONTEXT_LIMIT_MIN_TOKENS / 1_000}
                                                    max={CONTEXT_LIMIT_MAX_TOKENS / 1_000}
                                                    step={10}
                                                    value={limitDraft}
                                                    placeholder={t('misc.contextLimitAuto')}
                                                    aria-label={t('misc.contextLimit')}
                                                    onChange={(event) => setLimitDraft(event.target.value)}
                                                    onKeyDown={(event) => {
                                                        if (event.key !== 'Enter') return
                                                        event.preventDefault()
                                                        saveContextLimitFromDraft()
                                                    }}
                                                    className="w-16 rounded-sm border border-[var(--app-border)] bg-transparent px-1.5 py-0.5 text-right text-xs text-[var(--app-fg)] outline-none focus-visible:ring-1 focus-visible:ring-[var(--app-link)]"
                                                />
                                                <span className="text-[var(--app-hint)]">k</span>
                                                <button
                                                    type="button"
                                                    onClick={saveContextLimitFromDraft}
                                                    disabled={savingLimit}
                                                    className="rounded-sm px-1.5 py-0.5 text-[var(--app-link)] hover:bg-[var(--app-subtle-bg)] disabled:opacity-50"
                                                >
                                                    {t('misc.contextLimitSave')}
                                                </button>
                                                {contextLimit !== null ? (
                                                    <button
                                                        type="button"
                                                        onClick={() => void saveContextLimit(null)}
                                                        disabled={savingLimit}
                                                        className="rounded-sm px-1.5 py-0.5 text-[var(--app-hint)] hover:bg-[var(--app-subtle-bg)] disabled:opacity-50"
                                                    >
                                                        {t('misc.contextLimitAuto')}
                                                    </button>
                                                ) : null}
                                            </div>
                                            {contextLimit !== null ? (
                                                <span className="text-[10px] text-[var(--app-hint)]">
                                                    {t('misc.contextAutoCompactHint')}
                                                </span>
                                            ) : null}
                                        </div>
                                    ) : null}
                                    {props.onCompact && compactCommand ? (
                                        <button
                                            type="button"
                                            onClick={() => {
                                                setPopoverOpen(false)
                                                props.onCompact?.()
                                            }}
                                            disabled={props.compactDisabled}
                                            className="mt-1 w-full rounded-sm border border-[var(--app-border)] px-2 py-1 text-left text-xs text-[var(--app-link)] hover:bg-[var(--app-subtle-bg)] disabled:opacity-50"
                                        >
                                            {t('misc.compactContext')}
                                        </button>
                                    ) : null}
                                </div>
                            </Popover.Content>
                        </Popover.Portal>
                    </Popover.Root>
                ) : null}
                {sessionStatsActivity || sessionStatsUsage ? (
                    <div
                        data-testid="session-stats"
                        className="hidden min-w-0 items-baseline gap-2 sm:flex"
                    >
                        {/* Compact below md keeps the row from overflowing on phones:
                            DSH's compact mode shows only speed and cache hit. */}
                        {sessionStatsActivity ? (
                            sessionStatsTimingRows.length > 0 ? (
                                <Popover.Root>
                                    <Popover.Trigger asChild>
                                        <button
                                            type="button"
                                            aria-label={t('misc.statsTitle')}
                                            className={`cursor-pointer whitespace-nowrap rounded-sm bg-transparent p-0 text-[10px] leading-4 text-[var(--app-hint)] outline-none focus-visible:ring-1 focus-visible:ring-[var(--app-link)] ${sessionStatsSpeed ? '' : 'hidden md:inline'}`}
                                        >
                                            <span className="hidden md:inline">{sessionStatsActivity}</span>
                                            {sessionStatsSpeed ? <span className="md:hidden">{sessionStatsSpeed}</span> : null}
                                        </button>
                                    </Popover.Trigger>
                                    <Popover.Portal>
                                        <Popover.Content
                                            side="top"
                                            align="start"
                                            sideOffset={6}
                                            collisionPadding={8}
                                            className="z-50 rounded-md border border-[var(--app-border)] bg-[var(--app-bg)] px-3 py-2 shadow-lg"
                                        >
                                            <div className="flex max-w-[min(22rem,calc(100vw-1rem))] flex-col gap-1 text-xs leading-tight text-[var(--app-fg)]">
                                                <span className="font-medium">{t('misc.statsTitle')}</span>
                                                <div className="my-0.5 border-t border-[var(--app-border)]" />
                                                {sessionStatsTimingRows.map((row) => (
                                                    <div key={row.label} className="flex items-baseline justify-between gap-6">
                                                        <span className="whitespace-nowrap text-[var(--app-hint)]">{row.label}</span>
                                                        <span className="whitespace-nowrap tabular-nums">{row.value}</span>
                                                    </div>
                                                ))}
                                            </div>
                                        </Popover.Content>
                                    </Popover.Portal>
                                </Popover.Root>
                            ) : (
                                <span className="hidden whitespace-nowrap text-[10px] leading-4 text-[var(--app-hint)] md:inline">
                                    {sessionStatsActivity}
                                </span>
                            )
                        ) : null}
                        {sessionStatsUsage && props.sessionStats ? (
                            <Popover.Root>
                                <Popover.Trigger asChild>
                                    <button
                                        type="button"
                                        aria-label={t('misc.statsTokensTitle')}
                                        className={`cursor-pointer whitespace-nowrap rounded-sm bg-transparent p-0 text-[10px] leading-4 text-[var(--app-hint)] outline-none focus-visible:ring-1 focus-visible:ring-[var(--app-link)] ${sessionStatsCacheHit ? '' : 'hidden md:inline'}`}
                                    >
                                        <span className="hidden md:inline">{sessionStatsUsage}</span>
                                        {sessionStatsCacheHit ? <span className="md:hidden">{sessionStatsCacheHit}</span> : null}
                                    </button>
                                </Popover.Trigger>
                                <Popover.Portal>
                                    <Popover.Content
                                        side="top"
                                        align="start"
                                        sideOffset={6}
                                        collisionPadding={8}
                                        className="z-50 rounded-md border border-[var(--app-border)] bg-[var(--app-bg)] px-3 py-2 shadow-lg"
                                    >
                                        <div className="flex max-w-[min(22rem,calc(100vw-1rem))] flex-col gap-1 text-xs leading-tight text-[var(--app-fg)]">
                                            <div className="flex items-baseline justify-between gap-6">
                                                <span className="font-medium">{t('misc.statsTokensTitle')}</span>
                                                <span className="font-medium tabular-nums">{props.sessionStats.totalTokens.toLocaleString()} tok</span>
                                            </div>
                                            <div className="my-0.5 border-t border-[var(--app-border)]" />
                                            {sessionStatsTokenRows.map((row) => (
                                                <div key={row.label} className="flex items-baseline justify-between gap-6">
                                                    <span className="whitespace-nowrap text-[var(--app-hint)]">{row.label}</span>
                                                    <span className="whitespace-nowrap tabular-nums">{row.value}</span>
                                                </div>
                                            ))}
                                        </div>
                                    </Popover.Content>
                                </Popover.Portal>
                            </Popover.Root>
                        ) : null}
                    </div>
                ) : null}
            </div>

            <div className="flex min-w-0 shrink-0 items-baseline gap-2">
                {reasoningLabel ? (
                    <span className="whitespace-nowrap text-xs text-[var(--app-hint)]">
                        <span className="sm:hidden">{compactReasoningLabel}</span>
                        <span className="hidden sm:inline">{reasoningLabel}</span>
                    </span>
                ) : null}
                {codexFastMode ? (
                    <span className="whitespace-nowrap text-xs text-[#34C759]">
                        fast
                    </span>
                ) : null}
                {collaborationModeLabel ? (
                    <span className="whitespace-nowrap text-xs text-blue-500">
                        {collaborationModeLabel}
                    </span>
                ) : null}
                {copilotAgentModeLabel ? (
                    <span className="whitespace-nowrap text-xs text-blue-500">
                        {copilotAgentModeLabel}
                    </span>
                ) : null}
                {displayPermissionMode ? (
                    <span className={`whitespace-nowrap text-xs ${permissionModeColor}`}>
                        {permissionModeLabel}
                    </span>
                ) : null}
            </div>
        </div>
    )
}
