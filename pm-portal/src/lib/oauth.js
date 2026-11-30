// 카카오 로그인 (v4.254.1) — 다른 로그인을 더할 때는 PROVIDERS 에 한 줄
//   기존 계정(비밀번호)에 카카오를 「연결」해 두고, 다음부터 그걸로 로그인한다.
//   버튼은 Supabase 에서 그 로그인을 켰을 때만 보인다 (/auth/v1/settings — 누구나 읽을 수 있는 공개 설정).
import { supabase, OAUTH_RETURN } from './supabase'

export const PROVIDERS = [
  { id: 'kakao', label: '카카오', cls: 'bg-[#FEE500] border-[#FEE500] text-[#191919] hover:brightness-95' },
]
export const providerLabel = (id) => PROVIDERS.find((p) => p.id === id)?.label || id

// 켜져 있는 로그인 — 못 읽으면 빈 목록 (버튼이 안 보일 뿐 비밀번호 로그인은 그대로)
export async function fetchProviders() {
  const url = import.meta.env.VITE_SUPABASE_URL, key = import.meta.env.VITE_SUPABASE_ANON_KEY
  try {
    const r = await fetch(`${url}/auth/v1/settings`, { headers: { apikey: key } })
    if (!r.ok) return []
    const j = await r.json()
    return PROVIDERS.filter((p) => j?.external?.[p.id] === true)
  } catch { return [] }
}

const FLAG = 'pm_oauth'   // 이 탭에서 시작한 것 — { mode: 'login'|'link', provider }
// Supabase 가 카카오에 이메일(account_email)까지 요청하는데 앱에 이메일 권한이 없어 KOE205 로 막힌다
//   → 닉네임 · 프로필 사진만 요청하게 덮어쓴다 (이메일을 안 받으니 이메일로 계정이 합쳐질 일도 없음 · v4.254.2)
//   prompt: 계정 고르기 — 같이 쓰는 PC 에서 앞 사람 카카오로 바로 들어가지 않게 (누가 했나 기록 · v4.255.0)
const SCOPE = { kakao: { scope: 'profile_nickname profile_image', prompt: 'select_account' } }
const redirectTo = () => `${window.location.origin}${import.meta.env.BASE_URL || '/'}`
const mark = (mode, provider) => { try { sessionStorage.setItem(FLAG, JSON.stringify({ mode, provider })) } catch { /* 표시만 못 할 뿐 */ } }
const unmark = () => { try { sessionStorage.removeItem(FLAG) } catch { /* */ } }

// 로그인 화면 — 카카오로 로그인 (누르면 그 사이트로 넘어간다)
export async function startOauthLogin(provider) {
  mark('login', provider)
  const { error } = await supabase.auth.signInWithOAuth({ provider, options: { redirectTo: redirectTo(), queryParams: SCOPE[provider] } })
  if (error) { unmark(); throw new Error(oauthMsg(error, 'login', provider)) }
}

// 설정 — 지금 계정에 연결
export async function startOauthLink(provider) {
  mark('link', provider)
  const { error } = await supabase.auth.linkIdentity({ provider, options: { redirectTo: redirectTo(), queryParams: SCOPE[provider] } })
  if (error) { unmark(); throw new Error(oauthMsg(error, 'link', provider)) }
}

// 카카오 연결 대상인가 — 승인된 사람. 현장 전용 계정 · 「현장 …」 공용 계정은 뺀다 (v4.255.0)
export function kakaoTarget(p) {
  if (!p || p.status !== 'approved') return false
  if (p.role === 'field_edit' || p.role === 'field_view') return false
  return !/^현장(\s|$)/.test(String(p.name || '').trim())
}

// 누가 연결했나 (관리자만) — Map(user_id → { linked_at, last_at }). 함수가 없으면(SQL 전) null
export async function fetchKakaoStatus() {
  const { data, error } = await supabase.rpc('pm_kakao_login_status')
  if (error) {
    if (error.code === 'PGRST202' || error.code === '42883') return null
    throw error
  }
  return new Map((data || []).map((x) => [x.user_id, x]))
}

export async function fetchIdentities() {
  const { data, error } = await supabase.auth.getUserIdentities()
  if (error) throw error
  return data?.identities || []
}

export async function unlinkProvider(identity) {
  const { error } = await supabase.auth.unlinkIdentity(identity)
  if (error) throw new Error(oauthMsg(error, 'unlink', identity.provider))
}

// 오류 → 알아들을 말
export function oauthMsg(e, mode, provider) {
  const code = e?.code || '', msg = `${code} ${e?.message || ''}`, p = providerLabel(provider)
  if (/identity_already_exists|already linked/i.test(msg)) return `이 ${p} 계정은 이미 다른 포털 계정에 연결돼 있습니다 — 관리자에게 알려 주세요`
  // kakao_not_linked — 연결 안 된 카카오로 새 계정이 생기는 것을 서버가 막음 (카카오로그인_가입막기 SQL · Auth Hook)
  if (/kakao_not_linked|signup_disabled|signups? not allowed/i.test(msg)) return `이 ${p} 계정에 연결된 포털 계정이 없습니다 — 비밀번호로 로그인한 뒤 설정(⚙)에서 먼저 연결해 주세요`
  if (/manual_linking_disabled|manual linking/i.test(msg)) return '아직 연결 기능이 켜져 있지 않습니다 — 관리자에게 알려 주세요 (Supabase 설정)'
  if (/single_identity_not_deletable/i.test(msg)) return '로그인 방법이 이것 하나뿐이라 끊을 수 없습니다'
  if (/provider_disabled|provider is not enabled|unsupported provider/i.test(msg)) return `${p} 로그인이 아직 켜져 있지 않습니다`
  if (/access_denied/i.test(msg)) return `${p} 로그인을 취소했습니다`
  return `${p} ${mode === 'link' ? '연결' : mode === 'unlink' ? '연결 끊기' : '로그인'}에 실패했습니다${e?.message ? ` — ${e.message}` : ''}`
}

// 돌아왔을 때 결과 — 보여 준 뒤에는 clearOauthResult 로 비운다. 이 탭에서 시작한 것만 본다 (다른 주소 · 옛 주소를 열어도 엉뚱한 안내가 안 뜨게)
//   반환: null | { mode, provider, error: 글 | null }
let taken
export function clearOauthResult() { taken = null }
export function takeOauthResult() {
  if (taken !== undefined) return taken
  taken = null
  try {
    const f = JSON.parse(sessionStorage.getItem(FLAG) || 'null')
    if (f && (OAUTH_RETURN.error || OAUTH_RETURN.code)) {
      unmark()
      taken = { mode: f.mode, provider: f.provider, error: OAUTH_RETURN.error ? oauthMsg({ code: OAUTH_RETURN.error, message: OAUTH_RETURN.desc }, f.mode, f.provider) : null }
      if (OAUTH_RETURN.error) window.history.replaceState(window.history.state, '', window.location.pathname)
    }
  } catch { taken = null }
  return taken
}
