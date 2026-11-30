import { createClient } from '@supabase/supabase-js'

const url = import.meta.env.VITE_SUPABASE_URL
const key = import.meta.env.VITE_SUPABASE_ANON_KEY

if (!url || !key) {
  throw new Error('Supabase 환경변수가 설정되지 않았습니다. .env.local을 확인하세요.')
}

// 구글 · 카카오 로그인에서 돌아온 주소의 값 (v4.254.0) — 로그인 라이브러리가 주소를 지우기 전에 먼저 읽어 둔다 (lib/oauth 가 씀)
//   ⚠ /kakao/callback 은 「카톡 아침 알림」 연결이 쓰는 주소 — 그쪽 code 를 로그인이 가로채지 않게 뺀다
const KAKAO_BRIEF = typeof window !== 'undefined' && /\/kakao\/callback\/?$/.test(window.location?.pathname || '')
function readOauthReturn() {
  try {
    if (KAKAO_BRIEF) return {}
    const q = new URLSearchParams(window.location.search), h = new URLSearchParams((window.location.hash || '').replace(/^#/, ''))
    const g = (k) => q.get(k) || h.get(k) || ''
    return { code: q.get('code') || '', error: g('error_code') || g('error'), desc: g('error_description') }
  } catch { return {} }
}
export const OAUTH_RETURN = readOauthReturn()

export const supabase = createClient(url, key, { auth: { flowType: 'pkce', detectSessionInUrl: !KAKAO_BRIEF } })
// ── 대량 행 병렬 로딩 헬퍼 ──
// 순차 페이징(1000건씩 차례로) 대신, 총 개수를 먼저 구하고 페이지를 병렬 요청.
// 한국↔Supabase 왕복 지연을 페이지 수만큼 곱하지 않도록 한꺼번에 가져온다.
export async function fetchAllRows(table, { select = '*', match = {}, eq = {} } = {}) {
  const base = () => {
    let q = supabase.from(table)
    return q
  }
  // 1) 총 개수
  let countQ = base().select('*', { count: 'exact', head: true })
  for (const [k, v] of Object.entries(eq)) countQ = countQ.eq(k, v)
  const { count, error: ce } = await countQ
  if (ce) throw ce   // 실패를 「0건」으로 보이지 않게 (2026-10-08)
  if (!count) return []
  // 2) 페이지 병렬 요청
  const pages = Math.ceil(count / 1000)
  const reqs = []
  for (let i = 0; i < pages; i++) {
    let q = base().select(select)
    for (const [k, v] of Object.entries(eq)) q = q.eq(k, v)
    // 정렬이 없으면 페이지마다 순서가 달라져 같은 행이 두 번 오거나 빠진다
      reqs.push(q.order('id').range(i * 1000, i * 1000 + 999).then(r => { if (r.error) throw r.error; return r.data || [] }))
  }
  return (await Promise.all(reqs)).flat()
}
