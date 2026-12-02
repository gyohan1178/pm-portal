// push-send — 휴대폰 알림 보내기 (v4.272.0 · 2026-12-02)
//   action
//     key  : 알림 공개 키 (폰이 구독할 때 씀) — 처음 부르면 키 한 쌍을 만들어 pm_push_conf 에 둔다 (비밀 키는 밖으로 안 나감)
//     test : 로그인한 사람의 폰들로 「켜졌습니다」 한 건
//     run  : 1분 예약(pm_push_tick)이 부름 — x-cron-key 가 pm_push_conf 의 값과 같아야 함 · 쌓인 알림을 보낸다
//   Web Push 표준(RFC 8291 암호화 · RFC 8292 VAPID)을 브라우저 내장 암호(WebCrypto)로 직접 — 바깥 라이브러리 없음
//   설정: Verify JWT 끄기 (예약 호출에는 로그인 토큰이 없다 · 함수 안에서 직접 확인)

const SITE = 'https://pm-portal-29q.pages.dev'
const env = (k: string) => (globalThis as any).Deno?.env.get(k) || ''
const URL_ = env('SUPABASE_URL'), SRK = env('SUPABASE_SERVICE_ROLE_KEY')

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-key',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })

// ── base64url ─────────────────────────────────────────────
export const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
export const unb64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), (c) => c.charCodeAt(0))
const cat = (...a: Uint8Array[]) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length } return o }
const enc = new TextEncoder()
const sub = crypto.subtle

async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, len: number) {
  const k = await sub.importKey('raw', ikm, 'HKDF', false, ['deriveBits'])
  return new Uint8Array(await sub.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, len * 8))
}

// P-256 공개 키(65바이트) → JWK 칸
const pubJwk = (raw: Uint8Array) => ({ kty: 'EC', crv: 'P-256', x: b64u(raw.slice(1, 33)), y: b64u(raw.slice(33, 65)) })

// ── RFC 8291 — 알림 내용을 받는 폰만 풀 수 있게 잠근다 (aes128gcm · 한 덩어리) ──
//   test 용으로 보내는 쪽 키 · salt 를 넣을 수 있다
export async function encryptPush(plain: Uint8Array, uaPubB64: string, authB64: string, fixed?: { asPriv: string, asPub: string, salt: string }) {
  const uaPub = unb64u(uaPubB64), auth = unb64u(authB64)
  let asPrivKey: CryptoKey, asPub: Uint8Array
  if (fixed) {
    asPub = unb64u(fixed.asPub)
    asPrivKey = await sub.importKey('jwk', { ...pubJwk(asPub), d: fixed.asPriv }, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits'])
  } else {
    const kp = await sub.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair
    asPrivKey = kp.privateKey; asPub = new Uint8Array(await sub.exportKey('raw', kp.publicKey))
  }
  const salt = fixed ? unb64u(fixed.salt) : crypto.getRandomValues(new Uint8Array(16))
  const uaKey = await sub.importKey('raw', uaPub, { name: 'ECDH', namedCurve: 'P-256' }, false, [])
  const ecdh = new Uint8Array(await sub.deriveBits({ name: 'ECDH', public: uaKey }, asPrivKey, 256))
  const ikm = await hkdf(auth, ecdh, cat(enc.encode('WebPush: info\0'), uaPub, asPub), 32)
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16)
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12)
  const key = await sub.importKey('raw', cek, 'AES-GCM', false, ['encrypt'])
  const ct = new Uint8Array(await sub.encrypt({ name: 'AES-GCM', iv: nonce }, key, cat(plain, new Uint8Array([2]))))
  const rs = new Uint8Array([0, 0, 16, 0])          // 4096
  return cat(salt, rs, new Uint8Array([65]), asPub, ct)
}

// ── RFC 8292 VAPID — 「이 알림은 진선 포털이 보냄」 서명 ──
export async function vapidAuth(endpoint: string, privJwk: JsonWebKey, pubB64: string, now = Math.floor(Date.now() / 1000)) {
  const h = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })))
  const c = b64u(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: now + 12 * 3600, sub: SITE })))
  const k = await sub.importKey('jwk', privJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'])
  const sig = new Uint8Array(await sub.sign({ name: 'ECDSA', hash: 'SHA-256' }, k, enc.encode(`${h}.${c}`)))
  return `vapid t=${h}.${c}.${b64u(sig)}, k=${pubB64}`
}

export async function newVapid() {
  const kp = await sub.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair
  return { priv: await sub.exportKey('jwk', kp.privateKey), pub: b64u(new Uint8Array(await sub.exportKey('raw', kp.publicKey))) }
}

type Sub = { id: number, user_id: string, endpoint: string, p256dh: string, auth: string }
// 브라우저 알림 서버만 (DB pm_push_save 와 같은 목록)
export const PUSH_HOST = /^https:\/\/(fcm\.googleapis\.com|android\.googleapis\.com|([a-z0-9-]+\.)*push\.apple\.com|updates\.push\.services\.mozilla\.com|([a-z0-9-]+\.)*notify\.windows\.com)\//
type Keys = { priv: JsonWebKey, pub: string }
// 한 폰에 한 건 — 돌려주는 값: 'ok' · 'gone'(폰에서 지워짐 → 기기 목록에서 뺌) · 'bad'(다시 해도 안 됨) · 'retry'
export async function sendOne(s: Sub, msg: Record<string, unknown>, ttl: number, keys: Keys, fetcher = fetch) {
  if (!PUSH_HOST.test(s.endpoint)) return 'gone'
  try {
    const body = await encryptPush(enc.encode(JSON.stringify(msg)), s.p256dh, s.auth)
    const r = await fetcher(s.endpoint, {
      method: 'POST',
      headers: {
        TTL: String(Math.max(60, Math.min(ttl, 86400))), Urgency: 'high',
        'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream',
        Authorization: await vapidAuth(s.endpoint, keys.priv, keys.pub),
      },
      body,
    })
    if (r.status >= 200 && r.status < 300) return 'ok'
    if (r.status === 404 || r.status === 410) return 'gone'
    if (r.status === 429 || r.status >= 500) return 'retry'
    return 'bad:' + r.status
  } catch (e) { return 'retry' }
}

// ── DB (service 키 · REST) ────────────────────────────────
async function rest(path: string, init: RequestInit = {}) {
  const r = await fetch(`${URL_}/rest/v1/${path}`, { ...init, headers: { apikey: SRK, Authorization: `Bearer ${SRK}`, 'Content-Type': 'application/json', ...(init.headers || {}) } })
  const t = await r.text()
  if (!r.ok) throw new Error(`DB ${r.status} ${t.slice(0, 200)}`)
  return t ? JSON.parse(t) : null
}
const conf = async (k: string) => (await rest(`pm_push_conf?k=eq.${k}&select=v`))?.[0]?.v || ''

let keysP: Promise<Keys> | null = null
function vapidKeys(): Promise<Keys> {
  keysP ||= (async () => {
    let pub = await conf('vapid_pub'), priv = await conf('vapid_priv')
    if (!pub || !priv) {
      const k = await newVapid()
      // 동시에 두 번 만들어도 먼저 들어간 것을 쓴다
      await rest('pm_push_conf?on_conflict=k', { method: 'POST', headers: { Prefer: 'resolution=ignore-duplicates' }, body: JSON.stringify([{ k: 'vapid_priv', v: JSON.stringify(k.priv) }, { k: 'vapid_pub', v: k.pub }]) })
      pub = await conf('vapid_pub'); priv = await conf('vapid_priv')
    }
    if (!pub || !priv) throw new Error('알림 키를 만들지 못했습니다')
    return { pub, priv: JSON.parse(priv) }
  })().catch((e) => { keysP = null; throw e })
  return keysP
}

// AI 연결(OAuth client_id) 토큰은 받지 않는다 — 조회 전용 커넥터 토큰으로 이 함수를 못 쓰게 (v4.278.0)
const aiTok = (t: string) => { try { const b = t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'); return !!JSON.parse(atob(b + '==='.slice((b.length + 3) % 4))).client_id } catch { return false } }
async function userOf(req: Request) {
  const tok = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '')
  if (!tok || aiTok(tok)) return null
  const r = await fetch(`${URL_}/auth/v1/user`, { headers: { apikey: SRK, Authorization: `Bearer ${tok}` } })
  if (!r.ok) return null
  const u = await r.json()
  return u?.id ? u : null
}

// 여러 폰에 보내고 결과를 기기 목록에 남긴다
async function deliver(subs: Sub[], msg: Record<string, unknown>, ttl: number, keys: Keys) {
  const res: string[] = []
  for (let i = 0; i < subs.length; i += 10) {
    const part = subs.slice(i, i + 10)
    const rr = await Promise.all(part.map((s) => sendOne(s, msg, ttl, keys)))
    rr.forEach((x, j) => res[i + j] = x)
  }
  const ids = (f: (x: string) => boolean) => subs.filter((_, i) => f(res[i])).map((s) => s.id)
  const okIds = ids((x) => x === 'ok'), gone = ids((x) => x === 'gone'), failed = ids((x) => x !== 'ok' && x !== 'gone')
  const quiet = (p: Promise<unknown>) => p.catch(() => null)
  if (okIds.length) await quiet(rest(`pm_push_subs?id=in.(${okIds})`, { method: 'PATCH', body: JSON.stringify({ last_ok_at: new Date().toISOString(), fail_cnt: 0 }) }))
  if (gone.length) await quiet(rest(`pm_push_subs?id=in.(${gone})`, { method: 'DELETE' }))
  for (const id of failed) await quiet(rest(`rpc/pm_push_fail`, { method: 'POST', body: JSON.stringify({ p_id: id }) }))
  return res
}

async function run() {
  const keys = await vapidKeys()
  let sent = 0, retry = 0, done = 0
  const t0 = Date.now()
  for (let round = 0; round < 5 && Date.now() - t0 < 60e3; round++) {   // 1분 넘으면 나머지는 다음 예약에
    const rows = await rest('rpc/pm_push_claim', { method: 'POST', body: JSON.stringify({ p_limit: 100 }) }) as any[]
    if (!rows?.length) break
    const users = [...new Set(rows.map((r) => r.user_id))]
    const subs = await rest(`pm_push_subs?user_id=in.(${users})&select=id,user_id,endpoint,p256dh,auth`) as Sub[]
    for (const q of rows) {
      const mine = subs.filter((s) => s.user_id === q.user_id)
      const msg = { title: q.title, body: q.body || '', url: q.url || '/', tag: q.tag || undefined }
      const res = mine.length ? await deliver(mine, msg, q.ttl, keys) : []
      const ok = res.filter((x) => x === 'ok').length
      const again = !ok && res.some((x) => x === 'retry')
      if (again) { retry++; await rest(`pm_push_queue?id=eq.${q.id}`, { method: 'PATCH', body: JSON.stringify({ result: res.join(',') }) }); continue }
      sent += ok; done++
      await rest(`pm_push_queue?id=eq.${q.id}`, { method: 'PATCH', body: JSON.stringify({ sent_at: new Date().toISOString(), result: `${ok}/${mine.length} ${res.join(',')}`.slice(0, 200) }) })
    }
  }
  return { done, sent, retry }
}

if ((globalThis as any).Deno?.serve) (globalThis as any).Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  let body: Record<string, string> = {}
  try { body = await req.json() } catch { /* 빈 몸 */ }
  const action = body.action || ''
  try {
    if (action === 'key') return json({ key: (await vapidKeys()).pub })
    if (action === 'run') {
      const ck = await conf('cron_key')
      if (!ck || (req.headers.get('x-cron-key') || '') !== ck) return json({ error: 'forbidden' }, 403)
      return json(await run())
    }
    const user = await userOf(req)
    if (!user) return json({ error: '로그인이 필요합니다' }, 401)
    if (action === 'test') {
      const subs = await rest(`pm_push_subs?user_id=eq.${user.id}&select=id,user_id,endpoint,p256dh,auth`) as Sub[]
      if (!subs.length) return json({ error: '이 계정에 알림을 켠 기기가 없습니다' }, 400)
      const res = await deliver(subs, { title: '🔔 알림이 켜졌습니다', body: '회의 · 할 일 알림이 이 기기로 옵니다', url: '/todo', tag: 'push-test' }, 600, await vapidKeys())
      return json({ sent: res.filter((x) => x === 'ok').length, total: subs.length, res })
    }
    return json({ error: 'unknown action' }, 400)
  } catch (e) {
    return json({ error: String((e as Error)?.message || e) }, 500)
  }
})
