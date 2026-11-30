import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { providerLabel } from '../lib/oauth'

export default function PendingApproval({ profile }) {
  const rejected = profile?.status === 'rejected'
  const none = profile === null   // 로그인은 됐지만 포털 계정이 없음 (연결 안 된 카카오)
  // 카카오로만 만들어진 계정인가 (비밀번호 가입이 아님) — 쓰던 계정이 따로 있는 사람일 수 있어 안내 (v4.254.0)
  const [via, setVia] = useState('')
  useEffect(() => {
    let alive = true
    supabase.auth.getSession().then(({ data }) => {
      const ids = data?.session?.user?.identities || []
      if (alive && ids.length && !ids.some((x) => x.provider === 'email')) setVia(ids[0].provider)
    }).catch(() => {})
    return () => { alive = false }
  }, [])
  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center px-4">
      <div className="w-full max-w-sm bg-white rounded-2xl border border-slate-200 shadow-sm p-8 text-center">
        <div className="text-4xl mb-4">{rejected || none ? '🚫' : '⏳'}</div>
        <h1 className="text-base font-bold text-slate-900 mb-2">
          {rejected ? '가입이 거절되었습니다' : none ? '포털 계정이 없습니다' : '승인 대기 중입니다'}
        </h1>
        <p className="text-sm text-slate-500 leading-relaxed">
          {rejected
            ? '계정 가입이 거절되었습니다. 자세한 사항은 관리자에게 문의하세요.'
            : none ? '이 로그인에는 포털 사용 권한이 없습니다. 관리자에게 문의하세요.'
            : <>관리자 승인 후 이용하실 수 있습니다.<br />승인되면 다시 로그인해 주세요.</>}
        </p>
        {via && (
          <p className="mt-4 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 break-keep text-left" data-oauth-new>
            {providerLabel(via)}로 새로 만들어진 계정입니다. <b>쓰던 포털 계정이 따로 있으면</b> 관리자에게 이 로그인을 지워 달라고 한 뒤, 비밀번호로 로그인해 설정(⚙) → 로그인 연결을 해 주세요.
          </p>
        )}
        {profile?.email && (
          <p className="text-xs text-slate-400 mt-4">{profile.email}</p>
        )}
        <button onClick={() => supabase.auth.signOut({ scope: 'local' })}
          className="mt-6 w-full py-2.5 text-sm font-bold rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50">
          로그아웃
        </button>
      </div>
    </div>
  )
}
