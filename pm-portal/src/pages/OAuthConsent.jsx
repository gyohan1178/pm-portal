// AI 연결 허용 (v4.278.0) — Claude · ChatGPT 같은 AI 가 「JS 포털」 커넥터를 추가하면 Supabase 가 이 화면으로 보낸다
//   /oauth/consent?authorization_id=… → 로그인돼 있으면 「연결 허용 / 취소」 · 안 돼 있으면 로그인 뒤 다시 여기로
//   허용하면 그 사람 권한 그대로 「조회만」 하는 도구를 쓸 수 있다 (서버 함수 portal-mcp)
//   연결은 설정(⚙) → 「🔌 AI 연결」에서 끊는다
import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import BrandMark from '../components/BrandMark'
import { PENDING_KEY, AI_ROLES, knownAiHost } from '../lib/oauthConsent'


export default function OAuthConsent({ session, profile }) {
  const id = new URLSearchParams(window.location.search).get('authorization_id') || ''
  const [st, setSt] = useState({ busy: true })

  useEffect(() => {
    if (!id) { setSt({ error: '연결 요청 번호가 없습니다 — AI 앱에서 다시 연결해 주세요' }); return }
    if (!session) {   // 로그인 뒤 돌아오게
      try { sessionStorage.setItem(PENDING_KEY, id) } catch { /* 없으면 다시 연결 */ }
      window.location.replace('/login')
      return
    }
    try { sessionStorage.removeItem(PENDING_KEY) } catch { /* noop */ }
    let alive = true
    ;(async () => {
      const { data, error } = await supabase.auth.oauth.getAuthorizationDetails(id)
      if (!alive) return
      if (error) { setSt({ error: '연결 요청을 읽지 못했습니다: ' + error.message }); return }
      if (data && !('authorization_id' in data) && data.redirect_url) { window.location.href = data.redirect_url; return }   // 이미 허용한 곳
      setSt({ d: data })
    })()
    return () => { alive = false }
  }, [id, session])

  const decide = async (yes) => {
    setSt((s) => ({ ...s, busy: true }))
    const { data, error } = yes ? await supabase.auth.oauth.approveAuthorization(id) : await supabase.auth.oauth.denyAuthorization(id)
    if (error) { setSt((s) => ({ ...s, busy: false, error: (yes ? '허용' : '취소') + ' 실패: ' + error.message })); return }
    if (data?.redirect_url) window.location.href = data.redirect_url   // 라이브러리도 옮겨 주지만 확실히
    else setSt({ done: yes ? '연결했습니다 — AI 앱으로 돌아가세요' : '취소했습니다' })
  }

  const blocked = !profile || profile.status !== 'approved' || !AI_ROLES.includes(profile.role || '')
  const d = st.d
  const known = d ? knownAiHost(d.redirect_uri) : true
  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4" data-oauth-consent>
      <div className="w-full max-w-sm bg-white rounded-2xl border border-slate-200 shadow-sm p-6 space-y-4">
        <div className="flex items-center justify-center gap-3">
          <span className="w-11 h-11 rounded-xl bg-[#d97757] text-white font-extrabold flex items-center justify-center">AI</span>
          <span className="text-slate-300">⇄</span>
          <BrandMark />
        </div>
        {st.error ? <p className="text-sm text-rose-600 text-center break-keep">{st.error}</p>
          : st.done ? <p className="text-sm text-emerald-700 text-center font-semibold">{st.done}</p>
          : !d ? <p className="text-sm text-slate-400 text-center">불러오는 중…</p>
          : (<>
            <div className="text-center">
              <h1 className="text-base font-bold text-slate-900 break-keep"><b>{d.client?.name || 'AI 앱'}</b> 이(가) JS 포털에 연결하려고 합니다</h1>
              <p className="text-sm text-slate-500 mt-1">계정: <b className="text-slate-700">{profile?.name || d.user?.email}</b>{profile?.dept ? ` (${profile.dept})` : ''}</p>
            </div>
            <div className="text-sm space-y-1.5">
              <p className="font-bold text-slate-700">할 수 있는 일</p>
              <p className="text-emerald-700">✔ 내 권한으로 포털 자료 <b>보기</b> — 자재요청 · 구매발주 · 재고 · 할 일 · 업무 흐름</p>
              <p className="text-rose-600">✕ 바꾸기 · 지우기 · 메일 · 이카운트 보내기 — <b>못 함</b></p>
            </div>
            {known ? <p className="text-[11px] text-slate-400 break-all">돌아갈 곳: {d.redirect_uri}</p>
              : <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2 break-all" data-oauth-unknown>⚠ 처음 보는 곳으로 돌아갑니다: <b>{d.redirect_uri}</b><br />Claude · ChatGPT 에서 직접 연결한 게 아니면 <b>취소</b>하세요.</p>}
            {blocked ? <p className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">이 계정은 AI 연결을 쓸 수 없습니다 (승인된 편집 계정만)</p>
              : <button type="button" data-oauth-approve disabled={st.busy} onClick={() => decide(true)} className="w-full h-11 rounded-lg bg-indigo-600 text-white text-sm font-bold disabled:opacity-50">연결 허용</button>}
            <button type="button" data-oauth-deny disabled={st.busy} onClick={() => decide(false)} className="w-full h-10 rounded-lg border border-slate-200 text-sm font-semibold text-slate-500 disabled:opacity-50">취소</button>
            <p className="text-[11px] text-slate-400 text-center">설정(⚙) → 「🔌 AI 연결」에서 언제든 끊을 수 있습니다</p>
          </>)}
      </div>
    </div>
  )
}
