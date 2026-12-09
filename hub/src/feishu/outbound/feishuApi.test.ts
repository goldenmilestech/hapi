import { describe, expect, it } from 'bun:test'
import { FeishuBotApi, FeishuApiError } from './feishuApi'

type Call = { url: string; init?: RequestInit }

function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' }
    })
}

function fakeFetch(handler: (url: string, init?: RequestInit) => Response): {
    fetchImpl: (url: string, init?: RequestInit) => Promise<Response>
    calls: Call[]
} {
    const calls: Call[] = []
    return {
        calls,
        fetchImpl: async (url, init) => {
            calls.push({ url, init })
            return handler(url, init)
        }
    }
}

describe('FeishuBotApi', () => {
    it('caches the tenant token and sends text with a JSON-encoded content body', async () => {
        const { fetchImpl, calls } = fakeFetch((url) => {
            if (url.includes('tenant_access_token')) {
                return jsonResponse({ code: 0, tenant_access_token: 'tenant-token', expire: 7200 })
            }
            return jsonResponse({ code: 0, data: { message_id: 'om_1', chat_id: 'oc_group' } })
        })
        const api = new FeishuBotApi({ appId: 'app', appSecret: 'secret' }, fetchImpl)

        const first = await api.sendText({
            receiveIdType: 'open_id',
            receiveId: 'ou_guest',
            text: 'hello'
        })
        expect(first).toEqual({ messageId: 'om_1', chatId: 'oc_group' })

        await api.sendText({
            receiveIdType: 'email',
            receiveId: 'a@b.com',
            text: 'second'
        })

        const tokenCalls = calls.filter((call) => call.url.includes('tenant_access_token'))
        expect(tokenCalls).toHaveLength(1)
        const sends = calls.filter((call) => call.url.includes('/im/v1/messages'))
        expect(sends).toHaveLength(2)
        expect(sends[0]!.url).toContain('receive_id_type=open_id')
        const body = JSON.parse(String(sends[0]!.init?.body)) as Record<string, unknown>
        expect(body.receive_id).toBe('ou_guest')
        expect(body.msg_type).toBe('text')
        expect(JSON.parse(String(body.content))).toEqual({ text: 'hello' })
        expect(typeof body.uuid).toBe('string')
        expect(sends[1]!.url).toContain('receive_id_type=email')
    })

    it('falls back to the bot chat list when the v2 search endpoint is unavailable', async () => {
        const { fetchImpl, calls } = fakeFetch((url) => {
            if (url.includes('tenant_access_token')) {
                return jsonResponse({ code: 0, tenant_access_token: 't', expire: 7200 })
            }
            if (url.includes('/im/v2/chats/search')) {
                return jsonResponse({ code: 404, msg: 'not found' }, 404)
            }
            if (url.includes('/im/v1/chats?')) {
                return jsonResponse({
                    code: 0,
                    data: {
                        items: [
                            { chat_id: 'oc_project', name: 'Project group', chat_mode: 'group', chat_status: 'normal' },
                            { chat_id: 'oc_other', name: 'Other group', chat_mode: 'group', chat_status: 'normal' }
                        ],
                        has_more: false
                    }
                })
            }
            return jsonResponse({ code: 404, msg: 'unexpected' }, 404)
        })
        const api = new FeishuBotApi({ appId: 'app', appSecret: 'secret' }, fetchImpl)

        const chats = await api.searchChats('project')
        expect(chats).toEqual([{
            chatId: 'oc_project',
            name: 'Project group',
            chatMode: 'group',
            chatStatus: 'normal',
            ownerId: null
        }])
        expect(calls.some((call) => call.url.includes('/im/v1/chats?'))).toBe(true)
    })

    it('uploads a file and sends a file message', async () => {
        const { fetchImpl, calls } = fakeFetch((url) => {
            if (url.includes('tenant_access_token')) {
                return jsonResponse({ code: 0, tenant_access_token: 't', expire: 7200 })
            }
            if (url.includes('/im/v1/files')) {
                return jsonResponse({ code: 0, data: { file_key: 'file_1' } })
            }
            return jsonResponse({ code: 0, data: { message_id: 'om_file', chat_id: null } })
        })
        const api = new FeishuBotApi({ appId: 'app', appSecret: 'secret' }, fetchImpl)

        const uploaded = await api.uploadFile({
            fileName: 'report.zip',
            data: new Uint8Array([1, 2, 3])
        })
        expect(uploaded).toEqual({ fileKey: 'file_1' })

        const sent = await api.sendFile({
            receiveIdType: 'open_id',
            receiveId: 'ou_x',
            fileKey: 'file_1'
        })
        expect(sent).toEqual({ messageId: 'om_file', chatId: null })

        const uploadCall = calls.find((call) => call.url.includes('/im/v1/files'))
        expect(uploadCall?.init?.body).toBeInstanceOf(FormData)
        const sendCall = calls.find((call) => call.url.includes('/im/v1/messages'))
        const body = JSON.parse(String(sendCall?.init?.body)) as Record<string, unknown>
        expect(body.msg_type).toBe('file')
        expect(JSON.parse(String(body.content))).toEqual({ file_key: 'file_1' })
    })

    it('uploads an image and sends an image message', async () => {
        const { fetchImpl, calls } = fakeFetch((url) => {
            if (url.includes('tenant_access_token')) {
                return jsonResponse({ code: 0, tenant_access_token: 't', expire: 7200 })
            }
            if (url.includes('/im/v1/images')) {
                return jsonResponse({ code: 0, data: { image_key: 'img_1' } })
            }
            return jsonResponse({ code: 0, data: { message_id: 'om_img', chat_id: null } })
        })
        const api = new FeishuBotApi({ appId: 'app', appSecret: 'secret' }, fetchImpl)

        const uploaded = await api.uploadImage({
            fileName: 'chart.png',
            data: new Uint8Array([1, 2, 3])
        })
        expect(uploaded).toEqual({ imageKey: 'img_1' })

        const sent = await api.sendImage({
            receiveIdType: 'open_id',
            receiveId: 'ou_x',
            imageKey: 'img_1'
        })
        expect(sent).toEqual({ messageId: 'om_img', chatId: null })

        const uploadCall = calls.find((call) => call.url.includes('/im/v1/images'))
        const form = uploadCall?.init?.body
        expect(form).toBeInstanceOf(FormData)
        expect((form as FormData).get('image_type')).toBe('message')
        const sendCall = calls.find((call) => call.url.includes('/im/v1/messages'))
        const body = JSON.parse(String(sendCall?.init?.body)) as Record<string, unknown>
        expect(body.msg_type).toBe('image')
        expect(JSON.parse(String(body.content))).toEqual({ image_key: 'img_1' })
    })

    it('refuses an image over the 10 MB upload limit', async () => {
        const { fetchImpl, calls } = fakeFetch((url) => {
            if (url.includes('tenant_access_token')) {
                return jsonResponse({ code: 0, tenant_access_token: 't', expire: 7200 })
            }
            return jsonResponse({ code: 0, data: { image_key: 'img_1' } })
        })
        const api = new FeishuBotApi({ appId: 'app', appSecret: 'secret' }, fetchImpl)

        await expect(api.uploadImage({
            fileName: 'big.png',
            data: new Uint8Array(10 * 1024 * 1024 + 1)
        })).rejects.toBeInstanceOf(FeishuApiError)
        expect(calls.some((call) => call.url.includes('/im/v1/images'))).toBe(false)
    })

    it('surfaces Feishu error codes', async () => {
        const { fetchImpl } = fakeFetch((url) => {
            if (url.includes('tenant_access_token')) {
                return jsonResponse({ code: 0, tenant_access_token: 't', expire: 7200 })
            }
            return jsonResponse({ code: 99991672, msg: 'no permission' }, 403)
        })
        const api = new FeishuBotApi({ appId: 'app', appSecret: 'secret' }, fetchImpl)

        await expect(api.getChat('oc_x')).rejects.toMatchObject({
            name: 'FeishuApiError',
            feishuCode: 99991672
        } satisfies Partial<FeishuApiError>)
    })
})
