import axios, { type AxiosInstance } from 'axios'
import { readFile, stat } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import {
    FEISHU_SEND_FILE_MAX_BYTES,
    type FeishuSendFile,
    type FeishuSendReceipt,
    type FeishuSendRequest,
    type FeishuSendResponse,
    type FeishuSendStatusResponse
} from '@hapi/protocol/apiTypes'
import {
    authHeaders,
    authHeadersForMultipart,
    exchangeJwt,
    resolveAccessToken,
    resolveApiUrl
} from '@/modules/pingPeer/pingPeer'

export class FeishuSendClientError extends Error {
    constructor(
        message: string,
        public readonly status?: number,
        public readonly code?: string
    ) {
        super(message)
        this.name = 'FeishuSendClientError'
    }
}

export type FeishuSendClientOptions = {
    apiUrl?: string
    accessToken?: string
    http?: AxiosInstance
}

/** Approval polling runs for minutes; avoid exchanging a JWT on every tick. */
const JWT_CACHE_MS = 5 * 60 * 1000
const jwtCache = new Map<string, { jwt: string; expiresAt: number }>()

async function getJwt(
    cacheKey: string,
    apiUrl: string,
    accessToken: string,
    http: AxiosInstance
): Promise<string> {
    const cached = jwtCache.get(cacheKey)
    if (cached && cached.expiresAt > Date.now()) {
        return cached.jwt
    }
    const jwt = await exchangeJwt(apiUrl, accessToken, http)
    jwtCache.set(cacheKey, { jwt, expiresAt: Date.now() + JWT_CACHE_MS })
    return jwt
}

async function request(
    options: FeishuSendClientOptions,
    method: 'get' | 'post',
    path: string,
    body?: unknown,
    timeout = 30_000
): Promise<{ status: number; data: unknown }> {
    const apiUrl = resolveApiUrl(options.apiUrl)
    const accessToken = resolveAccessToken(options.accessToken)
    const http = options.http ?? axios
    const cacheKey = `${apiUrl}\u0000${accessToken}`
    // A FormData body must not carry the JSON content type: axios would
    // serialize it to JSON and the hub's form parser would reject it.
    const isMultipart = typeof FormData !== 'undefined' && body instanceof FormData
    const send = async (jwt: string) => await http.request({
        method,
        url: `${apiUrl}${path}`,
        ...(body === undefined ? {} : { data: body }),
        headers: isMultipart ? authHeadersForMultipart(jwt) : authHeaders(jwt),
        timeout,
        maxBodyLength: Infinity,
        maxContentLength: Infinity,
        validateStatus: () => true
    })
    try {
        let response = await send(await getJwt(cacheKey, apiUrl, accessToken, http))
        if (response.status === 401) {
            // The token was rotated or revoked; one fresh exchange is enough.
            jwtCache.delete(cacheKey)
            response = await send(await getJwt(cacheKey, apiUrl, accessToken, http))
        }
        return { status: response.status, data: response.data }
    } catch (error) {
        throw new FeishuSendClientError(
            `飞书发送请求失败（${error instanceof Error ? error.message : String(error)}）`
        )
    }
}

function errorFromResponse(status: number, data: unknown): FeishuSendClientError {
    const record = data && typeof data === 'object' ? data as Record<string, unknown> : {}
    const message = typeof record.error === 'string' && record.error.trim()
        ? record.error
        : `飞书发送请求失败（HTTP ${status}）`
    const code = typeof record.code === 'string' ? record.code : undefined
    return new FeishuSendClientError(message, status, code)
}

const FILE_NAME_CONTROL_RE = /[\u0000-\u001f\u007f]/g

function sanitizeFileName(name: string): string {
    return name
        .replace(/[\\/]/g, '_')
        .replace(FILE_NAME_CONTROL_RE, '')
        .trim()
        .slice(0, 255)
}

export async function readFeishuFile(filePath: string): Promise<{
    fileName: string
    data: Uint8Array
    size: number
}> {
    const absolute = resolve(process.cwd(), filePath)
    let info
    try {
        info = await stat(absolute)
    } catch {
        throw new FeishuSendClientError(`找不到文件：${filePath}`)
    }
    if (!info.isFile()) {
        throw new FeishuSendClientError(`不是文件：${filePath}`)
    }
    if (info.size <= 0) {
        throw new FeishuSendClientError(`文件为空：${filePath}`)
    }
    if (info.size > FEISHU_SEND_FILE_MAX_BYTES) {
        throw new FeishuSendClientError(
            `文件超过 ${FEISHU_SEND_FILE_MAX_BYTES} 字节上限：${filePath}`
        )
    }
    const data = new Uint8Array(await readFile(absolute))
    const fileName = sanitizeFileName(basename(absolute))
    if (!fileName) {
        throw new FeishuSendClientError(`文件名无效：${filePath}`)
    }
    return { fileName, data, size: data.byteLength }
}

export async function uploadFeishuFile(input: {
    sessionId: string
    fileName: string
    data: Uint8Array
} & FeishuSendClientOptions): Promise<FeishuSendFile> {
    const form = new FormData()
    form.append(
        'file',
        new Blob([input.data], { type: 'application/octet-stream' }),
        input.fileName
    )
    const { status, data } = await request(
        input,
        'post',
        `/api/sessions/${encodeURIComponent(input.sessionId)}/feishu/files`,
        form,
        120_000
    )
    if (status < 200 || status >= 300) {
        throw errorFromResponse(status, data)
    }
    const record = data as Partial<FeishuSendFile> | null
    if (!record?.fileKey || !record.fileName || typeof record.size !== 'number') {
        throw new FeishuSendClientError('飞书文件上传接口返回了无法识别的结果')
    }
    return {
        fileKey: record.fileKey,
        fileName: record.fileName,
        size: record.size
    }
}

export async function createFeishuSend(input: {
    sessionId: string
    request: FeishuSendRequest
} & FeishuSendClientOptions): Promise<FeishuSendResponse> {
    const { status, data } = await request(
        input,
        'post',
        `/api/sessions/${encodeURIComponent(input.sessionId)}/feishu/sends`,
        input.request
    )
    if (status < 200 || status >= 300) {
        throw errorFromResponse(status, data)
    }
    const record = data as Partial<FeishuSendResponse> | null
    if (record?.status === 'sent' && record.requestId && record.receipt) {
        return record as FeishuSendResponse
    }
    if (record?.status === 'pending_approval' && record.requestId && record.approval) {
        return record as FeishuSendResponse
    }
    throw new FeishuSendClientError('飞书发送接口返回了无法识别的结果')
}

export async function getFeishuSendStatus(input: {
    sessionId: string
    requestId: string
} & FeishuSendClientOptions): Promise<FeishuSendStatusResponse> {
    const { status, data } = await request(
        input,
        'get',
        `/api/sessions/${encodeURIComponent(input.sessionId)}/feishu/sends/${encodeURIComponent(input.requestId)}`,
        undefined,
        15_000
    )
    if (status < 200 || status >= 300) {
        throw errorFromResponse(status, data)
    }
    const record = data as Partial<FeishuSendStatusResponse> | null
    if (!record?.status || !record.requestId) {
        throw new FeishuSendClientError('飞书发送状态接口返回了无法识别的结果')
    }
    return record as FeishuSendStatusResponse
}

function formatTime(ms: number): string {
    const date = new Date(ms)
    if (Number.isNaN(date.getTime())) return String(ms)
    return date.toLocaleString('zh-CN', { hour12: false })
}

export function formatFeishuReceipt(receipt: FeishuSendReceipt): string {
    return `飞书消息已发送给 ${receipt.targetLabel}（message_id=${receipt.messageId}，${formatTime(receipt.sentAt)}）。`
}

export function formatFeishuFileReceipt(
    receipt: FeishuSendReceipt,
    fileName: string,
    isImage = false
): string {
    return `飞书${isImage ? '图片' : '文件'} ${fileName} 已发送给 ${receipt.targetLabel}（message_id=${receipt.messageId}，${formatTime(receipt.sentAt)}）。`
}

export function formatFeishuSendOutcome(result: FeishuSendStatusResponse): string {
    switch (result.status) {
        case 'sent':
            return result.receipt
                ? formatFeishuReceipt(result.receipt)
                : '飞书消息已发送。'
        case 'denied':
            return '用户拒绝了本次飞书发送。'
        case 'expired':
            return '飞书发送审批已过期，未发送。'
        case 'failed':
            return `飞书消息发送失败：${result.error ?? '未知错误'}`
        default:
            return '飞书发送审批仍在等待中。'
    }
}
