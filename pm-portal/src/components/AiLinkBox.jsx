// 설정(⚙) — 🔌 AI 연결 (v4.278.0): Claude · ChatGPT 에 넣을 주소 · 연결된 AI 목록 · 끊기
//   서버 함수 portal-mcp (조회만) · 연결 허용 화면 /oauth/consent
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { supabase } from '../lib/supabase'
import { useMe } from '../hooks/useProfile'
import { kstDT } from '../lib/utils'
import { toastError, toastSuccess } from '../lib/toast'

// 주소는 접속 환경값 그대로 (서울 이전 v4.310.1 — 예전 뭄바이 대체값 뺌, 값이 없으면 lib/supabase 가 먼저 멈춘다)
export const MCP_URL = `${String(import.meta.env.VITE_SUPABASE_URL || '').replace(/\/+$/, '')}/functions/v1/portal-mcp`
// 등록한 AI 앱 (Supabase → Auth → OAuth Apps · 공개 클라이언트 · 자동 등록 꺼 둠) — 비밀값 아님
const APPS = [
  { name: 'Claude', id: '3c9c900b-1815-4e47-888a-02614467287a' },
  { name: 'ChatGPT', id: 'c0cad6aa-4d21-4814-9b45-44117185f5c0' },
]
import { AI_ROLES } from '../lib/oauthConsent'

export default function AiLinkBox() {
  const me = useMe()
  const qc = useQueryClient()
  const [busy, setBusy] = useState('')
  const { data: grants, isLoading, error } = useQuery({
    queryKey: ['aiGrants'], staleTime: 60 * 1000, retry: false,
    queryFn: async () => { const { data, error } = await supabase.auth.oauth.listGrants(); if (error) throw error; return data || [] },
  })
  if (!me || me.status !== 'approved' || !AI_ROLES.includes(me.role || '')) return null
  const copy = async (text = MCP_URL, what = '주소') => { try { await navigator.clipboard.writeText(text); toastSuccess(`${what}를 복사했습니다`) } catch { toastError('복사하지 못했습니다 — 직접 선택해 복사하세요') } }
  const revoke = async (g) => {
    setBusy(g.client.id)
    const { error: e } = await supabase.auth.oauth.revokeGrant({ clientId: g.client.id })
    setBusy('')
    if (e) toastError('끊지 못했습니다: ' + e.message)
    else { toastSuccess(`${g.client.name || 'AI'} 연결을 끊었습니다`); qc.invalidateQueries({ queryKey: ['aiGrants'] }) }
  }
  return (
    <div className="space-y-2" data-ai-link>
      <label className="text-sm font-semibold text-slate-700">🔌 AI 연결 (Claude · ChatGPT)</label>
      <p className="text-xs text-slate-400 break-keep">각자 쓰는 AI 에 「JS 포털」을 연결하면 대화창에서 자재요청 · 구매발주 · 재고 · 할 일을 <b className="font-semibold text-slate-500">조회</b>할 수 있습니다. 내 포털 권한 그대로이고, 바꾸기 · 지우기는 못 합니다.</p>
      <div className="flex gap-1.5">
        <input readOnly value={MCP_URL} onFocus={(e) => e.target.select()} className="flex-1 min-w-0 px-2 py-1.5 text-[11px] font-mono border border-slate-200 rounded-lg bg-slate-50" data-ai-url />
        <button type="button" onClick={() => copy()} className="h-8 px-3 rounded-lg border border-slate-200 text-xs font-bold text-slate-600 hover:bg-slate-50">복사</button>
      </div>
      <div className="flex flex-wrap gap-1.5" data-ai-apps>
        {APPS.map((a) => (
          <button key={a.id} type="button" onClick={() => copy(a.id, `${a.name} 앱 ID`)} title={a.id} className="h-7 px-2.5 rounded-lg border border-slate-200 text-[11px] text-slate-600 hover:bg-slate-50">
            {a.name} 앱 ID 복사
          </button>
        ))}
      </div>
      <ul className="text-[11px] text-slate-500 space-y-0.5 list-disc pl-4 break-keep">
        <li><b>Claude</b>: 설정 → 커넥터 → 사용자 지정 커넥터 추가 → 이름 「JS 포털」 · 위 주소 → 고급 설정 → OAuth Client ID 에 「Claude 앱 ID」(비밀번호 칸은 비움) → 연결 → 포털 「연결 허용」</li>
        <li><b>ChatGPT</b>: 설정 → 앱과 커넥터 → 고급(개발자 모드) 켜기 → 만들기 → 위 주소 · 인증 OAuth · Client ID 에 「ChatGPT 앱 ID」</li>
        <li>등록한 이 두 앱만 연결됩니다 (다른 앱은 연결 자체가 안 됨)</li>
      </ul>
      {isLoading ? <div className="h-8 rounded-lg pm-skel" />
        : error ? <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 break-keep">연결 목록을 읽지 못했습니다 — 연결 기능을 아직 켜지 않았거나 잠시 문제가 있습니다 ({String(error.message || error).slice(0, 80)})</p>
        : !grants.length ? <p className="text-xs text-slate-400">연결한 AI 가 없습니다</p>
        : (
          <div className="rounded-lg border border-slate-200 divide-y divide-slate-100" data-ai-grants>
            {grants.map((g) => (
              <div key={g.client.id} className="flex items-center gap-2 px-3 py-2 text-xs">
                <span className="font-semibold text-slate-700 truncate">{g.client.name || 'AI 앱'}</span>
                <span className="text-slate-400 whitespace-nowrap">{g.granted_at ? kstDT(g.granted_at) : ''}</span>
                <button type="button" disabled={busy === g.client.id} onClick={() => revoke(g)} className="ml-auto h-7 px-2.5 rounded-lg border border-slate-200 text-slate-500 font-bold hover:border-rose-300 hover:text-rose-600 disabled:opacity-40">끊기</button>
              </div>
            ))}
          </div>
        )}
    </div>
  )
}
