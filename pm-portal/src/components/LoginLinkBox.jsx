// 설정(⚙) — 로그인 연결 (v4.254.0): 지금 계정에 구글 · 카카오를 연결해 다음부터 그걸로 로그인
import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { PROVIDERS, fetchProviders, fetchIdentities, startOauthLink, unlinkProvider } from '../lib/oauth'
import { toastError, toastSuccess } from '../lib/toast'

export default function LoginLinkBox() {
  const qc = useQueryClient()
  const [busy, setBusy] = useState('')
  const [ask, setAsk] = useState('')   // 끊기 확인 중인 것
  const { data: on = [] } = useQuery({ queryKey: ['oauthProviders'], queryFn: fetchProviders, staleTime: 60 * 1000 })
  const { data: ids, error } = useQuery({ queryKey: ['oauthIdentities'], queryFn: fetchIdentities, enabled: on.length > 0, staleTime: 0 })
  useEffect(() => {   // 뒤로 가기로 돌아오면 버튼 풀기
    const back = (e) => { if (e.persisted) setBusy('') }
    window.addEventListener('pageshow', back)
    return () => window.removeEventListener('pageshow', back)
  }, [])
  if (!on.length) return null

  const link = async (p) => {
    setBusy(p.id)
    try { await startOauthLink(p.id) } catch (e) { toastError(e.message); setBusy('') }   // 잘 되면 그 사이트로 넘어간다
  }
  const unlink = async (p, it) => {
    setBusy(p.id)
    try { await unlinkProvider(it); toastSuccess(`${p.label} 연결을 끊었습니다`); setAsk('') } catch (e) { toastError(e.message) }
    finally { setBusy(''); qc.invalidateQueries({ queryKey: ['oauthIdentities'] }) }
  }

  return (
    <div className="space-y-2" data-login-link>
      <label className="text-sm font-semibold text-slate-700">🔑 로그인 연결</label>
      <p className="text-xs text-slate-400">연결해 두면 다음부터 비밀번호 없이 로그인할 수 있습니다. 권한 · 자료는 지금 계정 그대로입니다. 카톡 아침 알림과는 별개입니다.</p>
      {error ? <p className="text-xs text-rose-600">연결 상태를 못 불러왔습니다 — {error.message}</p>
        : !ids ? <div className="h-9 rounded-lg pm-skel" />
        : PROVIDERS.filter((p) => on.some((x) => x.id === p.id)).map((p) => {
          const it = ids.find((x) => x.provider === p.id)
          return (
            <div key={p.id} className="flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2" data-login-link-row={p.id} data-linked={it ? '1' : '0'}>
              <span className="text-sm font-semibold text-slate-700 shrink-0">{p.label}</span>
              <span className="text-xs text-slate-400 truncate flex-1">{it ? (it.identity_data?.email || it.identity_data?.name || '연결됨') : '연결 안 됨'}</span>
              {!it ? (
                <button type="button" disabled={!!busy} onClick={() => link(p)} className={`h-8 px-3 rounded-lg text-xs font-bold border disabled:opacity-40 ${p.cls}`}>{busy === p.id ? '여는 중…' : '연결하기'}</button>
              ) : ask === p.id ? (
                <span className="flex gap-1 shrink-0">
                  <button type="button" disabled={!!busy} onClick={() => unlink(p, it)} className="h-8 px-2.5 rounded-lg text-xs font-bold border border-rose-200 bg-rose-50 text-rose-600 disabled:opacity-40">정말 끊기</button>
                  <button type="button" onClick={() => setAsk('')} className="h-8 px-2.5 rounded-lg text-xs font-semibold border border-slate-200 text-slate-500">취소</button>
                </span>
              ) : (
                <button type="button" disabled={!!busy || ids.length < 2} title={ids.length < 2 ? '로그인 방법이 이것 하나뿐이라 끊을 수 없습니다' : undefined} onClick={() => setAsk(p.id)} className="h-8 px-3 rounded-lg text-xs font-semibold border border-slate-200 text-slate-400 disabled:opacity-40">끊기</button>
              )}
            </div>
          )
        })}
    </div>
  )
}
