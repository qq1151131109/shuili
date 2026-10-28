/**
 * 平台会话桥：让 /twin-app/ 全屏页面也能用平台实时数据。
 *
 * 两种进入方式：
 * - 平台内嵌：父窗口通过 ros:auth 传入 5 分钟 scoped token，本模块不参与。
 * - 直接打开 /twin-app/：用 HttpOnly 刷新 Cookie 换取访问令牌，再换取 scoped token。
 *
 * 约束：访问令牌和孪生令牌只保存在内存，不写入 URL、localStorage 或日志。
 */

const SITE_KEY = 'ros_site_id'
const RENEW_MS = 240_000

export function isTwinAppStandalone() {
    if (typeof window === 'undefined') return false
    // 内嵌在平台 /twin 页时由父窗口通过 ros:auth 授权，不再走独立会话。
    if (window.parent !== window) return false
    return window.location.pathname === '/twin-app' || window.location.pathname.startsWith('/twin-app/')
}

export function platformHomeUrl() {
    return '/'
}

function requestedSiteId() {
    try {
        const fromUrl = Number(new URL(window.location.href).searchParams.get('site_id'))
        if (Number.isFinite(fromUrl) && fromUrl > 0) return fromUrl
        const stored = Number(window.localStorage.getItem(SITE_KEY))
        if (Number.isFinite(stored) && stored > 0) return stored
    } catch {
        /* 隐私模式下 localStorage 不可用时按未选择处理 */
    }
    return 0
}

function rememberSiteId(siteId) {
    try {
        window.localStorage.setItem(SITE_KEY, String(siteId))
    } catch {
        /* 非关键：仅用于下次打开时保持同一水库 */
    }
}

async function readError(response) {
    try {
        const data = await response.json()
        if (data && typeof data.detail === 'string') return data.detail
    } catch {
        /* 非 JSON 响应 */
    }
    return `平台返回 ${response.status}`
}

async function refreshAccessToken() {
    const response = await fetch('/api/auth/refresh', { method: 'POST', credentials: 'same-origin' })
    if (response.status === 401 || response.status === 403) return { ok: false, reason: 'unauthenticated' }
    if (!response.ok) return { ok: false, reason: 'error', message: await readError(response) }
    const data = await response.json()
    if (!data.access_token) return { ok: false, reason: 'error', message: '平台未返回访问令牌' }
    return { ok: true, accessToken: data.access_token }
}

async function loadSites(accessToken) {
    const response = await fetch('/api/sites', {
        headers: { Authorization: `Bearer ${accessToken}` },
        credentials: 'same-origin',
    })
    if (response.status === 401) return { ok: false, reason: 'unauthenticated' }
    if (!response.ok) return { ok: false, reason: 'error', message: await readError(response) }
    const sites = await response.json()
    return { ok: true, sites: Array.isArray(sites) ? sites : [] }
}

async function loadTwinToken(accessToken, siteId) {
    const response = await fetch(`/api/auth/twin-token?site_id=${siteId}`, {
        headers: { Authorization: `Bearer ${accessToken}` },
        credentials: 'same-origin',
    })
    if (response.status === 401) return { ok: false, reason: 'unauthenticated' }
    if (response.status === 403) return { ok: false, reason: 'forbidden', message: await readError(response) }
    if (!response.ok) return { ok: false, reason: 'error', message: await readError(response) }
    const data = await response.json()
    if (!data.token) return { ok: false, reason: 'error', message: '平台未返回三维授权' }
    return { ok: true, token: data.token, expiresIn: Number(data.expires_in) || 300 }
}

/**
 * 直接打开 /twin-app/ 时建立平台会话。
 * @returns {Promise<{ok: true, baseUrl: string, token: string, siteId: number, siteName: string, expiresIn: number, accessToken: string}
 *   | {ok: false, reason: 'unauthenticated'|'no_site'|'error', message?: string}>}
 */
export async function bootstrapStandalonePlatform() {
    const session = await refreshAccessToken()
    if (!session.ok) return session
    const sitesResult = await loadSites(session.accessToken)
    if (!sitesResult.ok) return sitesResult
    const requested = requestedSiteId()
    const site = sitesResult.sites.find((item) => Number(item.id) === requested) || sitesResult.sites[0]
    if (!site) return { ok: false, reason: 'no_site' }
    const twin = await loadTwinToken(session.accessToken, site.id)
    if (!twin.ok) return twin
    rememberSiteId(site.id)
    return {
        ok: true,
        baseUrl: window.location.origin,
        token: twin.token,
        siteId: Number(site.id),
        siteName: site.name || '',
        expiresIn: twin.expiresIn,
        accessToken: session.accessToken,
    }
}

/**
 * 续期 scoped token。访问令牌过期时先用刷新 Cookie 换新，再重试一次。
 */
export async function renewStandalonePlatform(accessToken, siteId) {
    let current = accessToken
    let twin = await loadTwinToken(current, siteId)
    if (twin.reason === 'unauthenticated') {
        const session = await refreshAccessToken()
        if (!session.ok) return session
        current = session.accessToken
        twin = await loadTwinToken(current, siteId)
    }
    if (!twin.ok) return twin
    return {
        ok: true,
        baseUrl: window.location.origin,
        token: twin.token,
        siteId: Number(siteId),
        expiresIn: twin.expiresIn,
        accessToken: current,
    }
}

export { RENEW_MS }
