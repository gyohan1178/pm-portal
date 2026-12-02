// 휴대폰 알림 (v4.272.0) — 할 일 맡김 · 일정 등록/변경/취소 · 「n분 전」을 폰 잠금화면에
//   보내는 일은 DB(트리거 · 1분 예약)와 서버 함수 push-send 가 한다. 여기는 이 기기를 켜고 끄기만.
//   SQL: 휴대폰알림_반영_261202.sql · 서버 함수: supabase/functions/push-send · 서비스 워커: public/push-sw.js
//   SQL · 서버 함수가 없으면 pushReady() 가 false → 화면에 아무것도 안 뜬다
import { supabase } from './supabase'

export const PUSH_SQL = '휴대폰알림_반영_261202.sql'
const SW = '/push-sw.js'
const noFn = (e) => ['42883', 'PGRST202'].includes(e?.code) || /Could not find the function|does not exist/i.test(e?.message || '')

// 이 기기 — 휴대폰인가 · 아이폰인가 · 홈 화면 앱으로 열었나 · 알림을 쓸 수 있나
export function pushEnv() {
  const ua = navigator.userAgent || ''
  const ipadOs = /Macintosh/.test(ua) && navigator.maxTouchPoints > 1
  const ios = /iPhone|iPad|iPod/i.test(ua) || ipadOs
  const android = /Android/i.test(ua)
  const inApp = /KAKAOTALK|NAVER\(inapp|Instagram|FBAN|FBAV|Line\//i.test(ua)
  const standalone = !!(window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true)
  const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && window.isSecureContext
  return {
    ios, android, inApp, standalone, supported,
    mobile: ios || android || /Mobile/i.test(ua),
    perm: 'Notification' in window ? Notification.permission : 'unsupported',
    platform: ios ? 'iPhone' : android ? 'Android' : /Windows/.test(ua) ? 'PC(Windows)' : /Mac/.test(ua) ? 'Mac' : 'PC',
  }
}

async function call(action) {
  const { data, error } = await supabase.functions.invoke('push-send', { body: { action } })
  if (error) {
    let msg = error.message
    try { const j = await error.context?.json?.(); if (j?.error) msg = j.error } catch { /* 그대로 */ }
    if (error.context?.status === 404 || /Failed to send|not found|404/i.test(msg)) msg = '서버 함수 push-send 가 아직 없습니다'
    throw new Error(msg)
  }
  if (data?.error) throw new Error(data.error)
  return data
}

let keyP = null
export function pushKey() {
  keyP ||= call('key').then((d) => { if (!d?.key) throw new Error('알림 키를 받지 못했습니다'); return d.key }).catch((e) => { keyP = null; throw e })
  return keyP
}

// 알림을 켠 사람 목록 — SQL 전이면 null
export async function pushPeople() {
  const { data, error } = await supabase.rpc('pm_push_people')
  if (error) { if (noFn(error)) return null; throw error }
  return data || []
}

// SQL · 서버 함수가 다 준비됐나 (둘 다 있어야 켜기 창을 띄운다)
export async function pushReady() {
  try { if ((await pushPeople()) === null) return false; await pushKey(); return true } catch { return false }
}

const b64uToBytes = (s) => { const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)); return Uint8Array.from(b, (c) => c.charCodeAt(0)) }
const sameKey = (sub, key) => {
  const a = sub?.options?.applicationServerKey
  if (!a) return true
  const x = new Uint8Array(a), y = b64uToBytes(key)
  return x.length === y.length && x.every((v, i) => v === y[i])
}

async function save(sub) {
  const j = sub.toJSON()
  const { error } = await supabase.rpc('pm_push_save', { p_endpoint: j.endpoint, p_p256dh: j.keys?.p256dh, p_auth: j.keys?.auth, p_platform: pushEnv().platform })
  if (error) throw error
}

async function subscribe() {
  const reg = await navigator.serviceWorker.register(SW)
  await navigator.serviceWorker.ready
  const key = await pushKey()
  let sub = await reg.pushManager.getSubscription()
  if (sub && !sameKey(sub, key)) { await sub.unsubscribe().catch(() => {}); sub = null }
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uToBytes(key) })
  await save(sub)
  return sub
}

// 「알림 켜기」 — 누른 그 순간에 바로 불러야 한다 (폰은 사용자가 누른 직후에만 허용 창을 띄운다)
//   돌려주는 값: { perm: 'granted' | 'denied' | 'default', tested }
// 이 기기에서 「끄기」를 눌렀으면 다음 날 저절로 다시 켜지지 않게 (pushSync 가 본다)
const OFF = 'pm_push_off'
const setOff = (v) => { try { if (v) localStorage.setItem(OFF, '1'); else localStorage.removeItem(OFF) } catch { /* 이번만 */ } }
const isOff = () => { try { return localStorage.getItem(OFF) === '1' } catch { return false } }
const kstDay = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10)

export async function pushEnable() {
  const perm = await Notification.requestPermission()   // 다른 await 보다 먼저
  if (perm !== 'granted') return { perm }
  setOff(false)
  await subscribe()
  let tested = false
  try { await call('test'); tested = true } catch { /* 켜기는 됐다 */ }
  return { perm, tested }
}

export async function pushTest() { return call('test') }

export async function pushDisable() {
  const reg = await navigator.serviceWorker.getRegistration(SW)
  const sub = reg && await reg.pushManager.getSubscription()
  if (!sub) return
  const { error } = await supabase.rpc('pm_push_remove', { p_endpoint: sub.endpoint })
  if (error) throw error
  setOff(true)
  await sub.unsubscribe().catch(() => {})
}

// 로그아웃 — 이 기기를 그 사람 알림 목록에서 뺀다 (같이 쓰는 PC · 폰에 남의 알림이 안 오게).
//   기기 허용은 그대로 두어, 다시 로그인하면 pushSync 가 그 사람으로 다시 붙인다
export async function pushLogout(userId) {
  try {
    if (userId) localStorage.removeItem(`pm_push_sync_${userId}`)
    const reg = 'serviceWorker' in navigator && await navigator.serviceWorker.getRegistration(SW)
    const sub = reg && await reg.pushManager.getSubscription()
    if (sub) await supabase.rpc('pm_push_remove', { p_endpoint: sub.endpoint })
  } catch { /* 로그아웃을 막지 않는다 */ }
}

// 이 기기가 켜져 있나 (허용 + 구독)
export async function pushThisOn() {
  const env = pushEnv()
  if (!env.supported || env.perm !== 'granted') return false
  const reg = await navigator.serviceWorker.getRegistration(SW)
  return !!(reg && await reg.pushManager.getSubscription())
}

// 포털을 열 때 조용히 — 이미 허용한 기기는 구독을 이어 붙인다 (기기 바뀜 · 다른 사람 로그인 · 키 바뀜). 하루 한 번
export async function pushSync(userId) {
  const env = pushEnv()
  if (!userId || !env.supported || env.perm !== 'granted' || isOff()) return
  const k = `pm_push_sync_${userId}`, today = kstDay()
  try { if (localStorage.getItem(k) === today) return } catch { /* 그냥 한다 */ }
  try {
    if (!(await pushReady())) return
    await subscribe()
    try { localStorage.setItem(k, today) } catch { /* 다음에 또 */ }
  } catch { /* 업무를 막지 않는다 */ }
}

// 일정을 받을 사람 — DB pm_push_targets 와 같은 규칙 (전사 공유는 모두 · 부서 일정은 그 부서)
export function noteAudience(people, scope, dept) {
  const d = (x) => String(x || '').trim() || '기타'
  return (people || []).filter((p) => scope === 'all' || d(p.dept) === d(dept))
}
