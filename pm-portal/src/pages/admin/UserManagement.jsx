import { EmptyState } from '../../components/ui/EmptyState'
import PageHead from '../../components/PageHead'
import { useState, useEffect } from 'react'
import { toast, toastError, toastSuccess } from '../../lib/toast'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../../lib/supabase'
import { ROLE_LABEL, SECTIONS, allowedSections, DEPTS } from '../../hooks/useProfile'
import { ResizableTable } from '../../components/ResizableTable'
import { useTableSort } from '../../hooks/useTableSort'
import { SkeletonRows, SkeletonCards } from '../../components/ux/Skeleton'
import { kstYmd } from '../../lib/utils'
import { fetchKakaoStatus, kakaoTarget } from '../../lib/oauth'
import { fetchProfileChecks, markProfileCheckDone } from '../../lib/kakaoRequired'

const USER_COLS = [
  { key:'name',       label:'이름',   defaultWidth:120 },
  { key:'email',      label:'이메일', defaultWidth:220 },
  { key:'dept',       label:'부서',   defaultWidth:110, style:{textAlign:'center'} },
  { key:'is_lead',    label:'팀장급', defaultWidth:80,  style:{textAlign:'center'} },
  { key:'role',       label:'권한',   defaultWidth:140, style:{textAlign:'center'}, sortable:false },
  { key:'_kakao',     label:'카카오', defaultWidth:110, style:{textAlign:'center'}, sortable:false },
  { key:'created_at', label:'신청일', defaultWidth:110, style:{textAlign:'center'} },
  { key:'_act',       label:'관리',   defaultWidth:130, style:{textAlign:'center'}, sortable:false },
]

// 현장 계정(field_edit · field_view)은 현장 메뉴만 보인다 — useProfile 참고 (v4.166.0)
const ROLES = ['admin', 'editor', 'viewer', 'field_edit', 'field_view']

async function fetchProfiles() {
  const { data, error } = await supabase
    .from('pm_profiles')
    .select('*')
    .order('created_at', { ascending: false })
  if (error) throw error
  return data || []
}

export default function UserManagement() {
  const qc = useQueryClient()
  const [tab, setTab] = useState('pending')
  const [myId, setMyId] = useState(null)
  const [scopeEdit, setScopeEdit] = useState(null) // 메뉴권한 편집 중인 프로필
  useEffect(() => { supabase.auth.getUser().then(({ data }) => setMyId(data?.user?.id)) }, [])
  const { data: profiles = [], isLoading } = useQuery({ queryKey: ['profiles'], queryFn: fetchProfiles })

  // 카카오 로그인 연결 현황 (v4.255.0) — 함수가 없으면(SQL 전) null 이라 진행률 칸이 안 보인다
  const { data: kakao = null } = useQuery({ queryKey: ['kakaoLoginStatus'], queryFn: fetchKakaoStatus, staleTime: 60 * 1000 })
  const [onlyUnlinked, setOnlyUnlinked] = useState(false)
  // 부서 · 이름 확인 (v4.307.0) — 표가 없으면(SQL 전) null 이라 칸이 안 보인다
  const { data: checks = null } = useQuery({ queryKey: ['profileChecks'], queryFn: fetchProfileChecks, staleTime: 60 * 1000 })
  const fixMut = useMutation({
    mutationFn: async ({ p, c, apply }) => {
      if (apply) {
        const patch = {}
        if (c.want_name != null && c.want_name !== p.name) patch.name = c.want_name
        if (c.want_dept != null && (c.want_dept || null) !== (p.dept || null)) patch.dept = c.want_dept || null   // '' = 없음으로
        if (Object.keys(patch).length) {
          const { error } = await supabase.from('pm_profiles').update(patch).eq('id', p.id)
          if (error) throw error
        }
      }
      await markProfileCheckDone(p.id, myId)
      return apply
    },
    onSuccess: (apply) => { toastSuccess(apply ? '반영했습니다' : '요청을 닫았습니다'); qc.invalidateQueries({ queryKey: ['profiles'] }); qc.invalidateQueries({ queryKey: ['profileChecks'] }) },
    onError: (e) => toastError('정정 반영 오류: ' + e.message),
  })

  const mut = useMutation({
    mutationFn: async ({ id, patch }) => {
      const { error } = await supabase.from('pm_profiles').update(patch).eq('id', id)
      if (error) throw error
    },
    onSuccess: () => { qc.invalidateQueries(['profiles']); qc.invalidateQueries({ queryKey: ['pendingSignups'] }) },   // 메뉴 숫자도 바로 (v4.115.0)
    onError: (e) => toastError('변경 오류: ' + e.message),
  })

  const approve = (id) => mut.mutate({ id, patch: { status: 'approved', approved_at: new Date().toISOString(), ...(myId ? { approved_by: myId } : {}) } })   // 누가 승인했는지도 (v4.115.0)
  const reject = (id) => mut.mutate({ id, patch: { status: 'rejected' } })
  const setRole = (id, role) => mut.mutate({ id, patch: { role } })
  // 부서 — 칸이 아직 없으면(SQL 전) 알려 준다
  const setDept = (id, dept) => mut.mutate({ id, patch: { dept: dept || null } }, {
    onSuccess: () => toastSuccess('부서 저장됨'),
    onError: (e) => toastError(/dept/.test(e.message || '') ? '부서 칸이 아직 없습니다 — 수주대장_부서_줄회신_261023.sql 을 먼저 실행하세요' : '변경 오류: ' + e.message),
  })
  const DeptSel = ({ p, cls }) => (
    <select value={p.dept || ''} onChange={e => setDept(p.id, e.target.value)} data-dept={p.email} className={cls}>
      <option value="">부서 없음</option>
      {DEPTS.map(d => <option key={d} value={d}>{d}</option>)}
    </select>
  )
  // 팀장급 — 업무 흐름에서 모든 부서를 본다 (v4.91.0). 칸이 아직 없으면(SQL 전) 알려 준다
  const setLead = (id, v) => mut.mutate({ id, patch: { is_lead: v } }, {
    onSuccess: () => toastSuccess(v ? '팀장급으로 지정' : '팀장급 해제'),
    onError: (e) => toastError(/is_lead/.test(e.message || '') ? '팀장급 칸이 아직 없습니다 — 업무흐름_반영_261023.sql 을 먼저 실행하세요' : '변경 오류: ' + e.message),
  })
  const LeadChk = ({ p }) => (
    <label className="inline-flex items-center gap-1 text-xs text-slate-600 cursor-pointer" title="업무 흐름에서 모든 부서 흐름을 봅니다 (관리자는 체크 없이도 전체)">
      <input type="checkbox" checked={p.role === 'admin' || !!p.is_lead} disabled={p.role === 'admin'} onChange={e => setLead(p.id, e.target.checked)} data-lead={p.email} className="w-4 h-4 accent-violet-600" />
      {p.role === 'admin' ? '관리자' : '팀장급'}
    </label>
  )
  const saveScope = (id, scope) => mut.mutate({ id, patch: { menu_scope: scope && scope.length ? scope : null } }, { onSuccess: () => { qc.invalidateQueries(['profiles']); toastSuccess('메뉴 권한 저장됨'); setScopeEdit(null) } })

  // 최근 7일 안에 가입한 사람 — 「새 가입」 표시 (v4.115.0)
  const isNew = (p) => p.created_at && Date.now() - new Date(p.created_at).getTime() < 7 * 86400000
  const pending = profiles.filter(p => p.status === 'pending')
  const active = profiles.filter(p => p.status === 'approved')
  const rejected = profiles.filter(p => p.status === 'rejected')
  const targets = active.filter(kakaoTarget)
  const linkedN = kakao ? targets.filter(p => kakao.has(p.id)).length : 0
  const unlinked = kakao ? targets.filter(p => !kakao.has(p.id)) : []
  const pct = targets.length ? Math.round((linkedN / targets.length) * 100) : 0
  const checkedN = checks ? targets.filter(p => checks.has(p.id)).length : 0
  const fixes = checks ? active.map(p => ({ p, c: checks.get(p.id) })).filter(({ c }) => c && !c.ok && !c.done_at) : []
  const list = tab === 'pending' ? pending : tab === 'active' ? (kakao && onlyUnlinked ? unlinked : active) : rejected
  const KakaoTag = ({ p }) => {
    if (!kakao || tab !== 'active') return <span className="text-slate-300">-</span>
    const k = kakao.get(p.id)
    if (k) return <span className="px-1.5 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-[11px] font-bold whitespace-nowrap" title={`연결 ${kstYmd(k.linked_at)}${k.last_at ? ` · 마지막 카카오 로그인 ${kstYmd(k.last_at)}` : ''}`}>연결됨</span>
    if (!kakaoTarget(p)) return <span className="text-[11px] text-slate-400">대상 아님</span>
    return <span className="px-1.5 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-amber-700 text-[11px] font-bold whitespace-nowrap">미연결</span>
  }
  const { sorted, sortKey, sortDir, onSort } = useTableSort(list, { defaultKey:'created_at', defaultDir:'desc' })

  return (
    <div className="space-y-4">
      <PageHead crumb="관리" title="회원 관리"
        desc="가입 신청 승인 · 부서 · 권한 설정 (관리자 / 편집 / 조회). 부서는 수주대장 화면 구분 · 알림 · 할 일 담당에 쓰고, 메뉴 권한은 보이는 메뉴만 정합니다. 「팀장급」은 첫 화면 업무 흐름에서 모든 부서를 봅니다 (그 밖은 내 부서 · 제조만)." />

      <div className="flex gap-1 bg-slate-100 rounded-lg p-1 w-fit">
        {[['pending', `승인 대기 ${pending.length}`], ['active', `활성 ${active.length}`], ['rejected', `거절 ${rejected.length}`]].map(([k, label]) => (
          <button key={k} onClick={() => setTab(k)}
            className={`px-3 py-1.5 text-xs font-semibold rounded-md whitespace-nowrap ${tab === k ? 'bg-white shadow-sm text-slate-900' : 'text-slate-500'}`}>{label}</button>
        ))}
      </div>

      {kakao && tab === 'active' && targets.length > 0 && (
        <div className="rounded-xl border border-slate-200 bg-white p-3 sm:p-4 space-y-2" data-kakao-progress>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
            <b className="text-slate-800">카카오 로그인 연결</b>
            <span className="text-slate-500"><b className="text-slate-900" data-kakao-n>{linkedN}</b> / {targets.length}명 · {pct}%</span>
            <label className="sm:ml-auto inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 cursor-pointer">
              <input type="checkbox" data-kakao-unlinked checked={onlyUnlinked} onChange={e => setOnlyUnlinked(e.target.checked)} /> 미연결만 보기 ({unlinked.length})
            </label>
          </div>
          <div className="h-2 rounded-full bg-slate-100 overflow-hidden"><div className="h-full bg-emerald-500" style={{ width: `${pct}%` }} /></div>
          <p className="text-[11px] text-slate-400 break-keep">현장 계정은 빠집니다. 연결 안 한 사람은 포털을 열 때 안내 창이 뜹니다 (미루면 그 기기에서는 그날 안 뜸).</p>
          {checks && <p className="text-[11px] text-slate-500" data-check-progress>부서 · 이름 확인 <b className="text-slate-800">{checkedN}</b> / {targets.length}명 (카카오 연결 필수가 켜진 뒤, 연결하면서 한 번 확인합니다)</p>}
        </div>
      )}

      {tab === 'active' && fixes.length > 0 && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 sm:p-4 space-y-2" data-fix-box>
          <b className="text-sm text-amber-900">이름 · 부서 정정 요청 {fixes.length}건</b>
          <ul className="divide-y divide-amber-100">
            {fixes.map(({ p, c }) => (
              <li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-xs" data-fix-row={p.email}>
                <span className="text-slate-500 min-w-0 truncate">{p.email}</span>
                <span>이름 <b>{p.name || '-'}</b>{c.want_name != null && c.want_name !== p.name && <> → <b className="text-violet-700">{c.want_name}</b></>}</span>
                <span>부서 <b>{p.dept || '-'}</b>{c.want_dept != null && (c.want_dept || null) !== (p.dept || null) && <> → <b className="text-violet-700">{c.want_dept || '없음'}</b></>}</span>
                <span className="text-slate-400">{kstYmd(c.checked_at)}</span>
                <span className="ml-auto flex gap-1">
                  <button type="button" data-fix-apply disabled={fixMut.isPending} onClick={() => fixMut.mutate({ p, c, apply: true })}
                    className="px-2.5 py-1 rounded-md bg-violet-600 text-white font-semibold hover:bg-violet-700 disabled:opacity-50">반영</button>
                  <button type="button" data-fix-skip disabled={fixMut.isPending} onClick={() => fixMut.mutate({ p, c, apply: false })}
                    className="px-2.5 py-1 rounded-md border border-slate-200 bg-white text-slate-500 font-semibold hover:bg-slate-50 disabled:opacity-50">닫기</button>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {isLoading ? (
        <div data-users-loading>
          <div className="sm:hidden space-y-2"><SkeletonCards n={4} /></div>
          <div className="hidden sm:block rounded-xl border border-slate-200 bg-white overflow-hidden"><table className="w-full"><tbody><SkeletonRows cols={USER_COLS.length} rows={6} /></tbody></table></div>
        </div>
      ) :
        list.length === 0 ? <EmptyState title={tab === 'active' && onlyUnlinked && kakao ? '모두 연결했습니다' : '해당 회원이 없습니다'} /> : (
        <>
          {/* 모바일: 카드 */}
          <div className="sm:hidden space-y-2">
            {list.map(p => (
              <div key={p.id} className="rounded-xl border border-slate-200 p-3">
                <div className="flex items-center justify-between mb-2">
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-slate-800 truncate">{p.name || '(이름 없음)'}
                      {isNew(p) && <span className="ml-1.5 px-1.5 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-[11px] font-bold">새 가입</span>}</p>
                    <p className="text-xs text-slate-400 truncate">{p.email}</p>
                    {tab === 'active' && kakao && <p className="mt-1"><KakaoTag p={p} /></p>}
                  </div>
                  {tab === 'pending' ? (
                    <div className="flex gap-1 flex-shrink-0">
                      <button onClick={() => approve(p.id)} className="px-2.5 py-1 text-xs font-bold rounded-lg bg-emerald-600 text-white">승인</button>
                      <button onClick={() => reject(p.id)} className="px-2.5 py-1 text-xs font-bold rounded-lg border border-slate-200 text-slate-500">거절</button>
                    </div>
                  ) : tab === 'rejected' ? (
                    <button onClick={() => approve(p.id)} className="px-2.5 py-1 text-xs font-bold rounded-lg bg-emerald-600 text-white flex-shrink-0">승인</button>
                  ) : null}
                </div>
                {tab === 'active' && (
                  <div className="flex items-center gap-2 mt-2">
                    <DeptSel p={p} cls="px-2 py-1.5 text-xs border border-slate-200 rounded-lg" />
                    <LeadChk p={p} />
                    {p.id === myId ? (
                      <span className="text-xs text-indigo-500 font-bold">{ROLE_LABEL[p.role]} (본인)</span>
                    ) : (
                      <select value={p.role} onChange={e => setRole(p.id, e.target.value)}
                        className="flex-1 px-2 py-1.5 text-xs border border-slate-200 rounded-lg">
                        {ROLES.map(r => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
                      </select>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>

          {/* PC: 테이블 */}
          <div className="hidden sm:block rounded-xl border border-slate-200 overflow-x-auto">
            <ResizableTable cols={USER_COLS} storageKey="users_cols" sortKey={sortKey} sortDir={sortDir} onSort={onSort}>
              {() => (
              <tbody className="divide-y divide-slate-100">
                {sorted.map(p => (
                  <tr key={p.id} className="hover:bg-slate-50">
                    <td className="px-3 py-2 font-semibold text-slate-700 whitespace-nowrap overflow-hidden truncate">{p.name || '-'}
                      {isNew(p) && <span data-user-new className="ml-1.5 px-1.5 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-[11px] font-bold">새 가입</span>}</td>
                    <td className="px-3 py-2 text-slate-500 whitespace-nowrap overflow-hidden truncate">{p.email}</td>
                    <td className="px-3 py-2 text-center">
                      {tab === 'active' ? <DeptSel p={p} cls="px-2 py-1 text-xs border border-slate-200 rounded-lg" /> : <span className="text-slate-400">{p.dept || '-'}</span>}
                    </td>
                    <td className="px-3 py-2 text-center">{tab === 'active' ? <LeadChk p={p} /> : <span className="text-slate-400">{p.is_lead ? '팀장급' : '-'}</span>}</td>
                    <td className="px-3 py-2 text-center">
                      {tab === 'active' ? (
                        p.id === myId
                          ? <span className="text-indigo-500 font-bold">{ROLE_LABEL[p.role]} (본인)</span>
                          : <select value={p.role} onChange={e => setRole(p.id, e.target.value)}
                              className="px-2 py-1 text-xs border border-slate-200 rounded-lg">
                              {ROLES.map(r => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
                            </select>
                      ) : <span className="text-slate-400">{ROLE_LABEL[p.role]}</span>}
                      {tab === 'active' && (
                        <div className="mt-1">
                          <button onClick={() => setScopeEdit(p)} className="text-[11px] text-indigo-500 hover:underline">
                            {allowedSections(p) === null ? '전체 메뉴' : `${allowedSections(p).filter((k) => k !== 'flow' && k !== '-flow').length}개 메뉴${allowedSections(p).includes('-flow') ? ' · 흐름 끔' : ''}`} ✎
                          </button>
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2 text-center" data-kakao-tag={p.email}><KakaoTag p={p} /></td>
                    <td className="px-3 py-2 text-center text-slate-400 whitespace-nowrap">{kstYmd(p.created_at)}</td>
                    <td className="px-3 py-2 text-center whitespace-nowrap">
                      {tab === 'pending' ? (
                        <div className="flex gap-1 justify-center">
                          <button onClick={() => approve(p.id)} className="px-2.5 py-1 text-xs font-bold rounded-lg bg-emerald-600 text-white hover:bg-emerald-700">승인</button>
                          <button onClick={() => reject(p.id)} className="px-2.5 py-1 text-xs font-bold rounded-lg border border-slate-200 text-slate-500 hover:bg-slate-50">거절</button>
                        </div>
                      ) : tab === 'rejected' ? (
                        <button onClick={() => approve(p.id)} className="px-2.5 py-1 text-xs font-bold rounded-lg bg-emerald-600 text-white hover:bg-emerald-700">승인</button>
                      ) : (
                        p.id === myId
                          ? <span className="text-xs text-slate-300">-</span>
                          : <button onClick={() => reject(p.id)} className="px-2.5 py-1 text-xs font-bold rounded-lg border border-red-200 text-red-500 hover:bg-red-50">비활성</button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
              )}
            </ResizableTable>
          </div>
        </>
      )}
      {scopeEdit && <ScopeModal profile={scopeEdit} onSave={saveScope} onClose={() => setScopeEdit(null)} />}
    </div>
  )
}

// 메뉴별 접근 권한 편집 모달
function ScopeModal({ profile, onSave, onClose }) {
  const init = allowedSections(profile)
  const [all, setAll] = useState(init === null)
  const [sel, setSel] = useState(new Set((init || []).filter((k) => k !== 'flow' && k !== '-flow')))
  // 업무 흐름 (v4.100.0) — 기록이 없던 계정은 켜진 것으로 시작. 저장할 때 'flow' 또는 '-flow' 로 남긴다
  const [flowOn, setFlowOn] = useState(!(init || []).includes('-flow'))
  const toggle = (k) => setSel(p => { const n = new Set(p); n.has(k) ? n.delete(k) : n.add(k); return n })
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-sm p-5" onClick={e => e.stopPropagation()}>
        <h3 className="text-base font-bold text-slate-800 mb-1">{profile.name} · 메뉴 권한</h3>
        <p className="text-xs text-slate-400 mb-4">접근 가능한 상위 메뉴를 지정합니다. 지정 안 된 메뉴는 보이지 않고 URL 직접 접근도 차단됩니다.</p>
        <label className="flex items-center gap-2 text-sm font-bold text-slate-700 mb-3 cursor-pointer">
          <input type="checkbox" checked={all} onChange={e => setAll(e.target.checked)} className="rounded" />
          전체 메뉴 접근 (제한 없음)
        </label>
        <div className={`space-y-2 mb-4 ${all ? 'opacity-40 pointer-events-none' : ''}`}>
          {SECTIONS.map(sec => (
            <label key={sec.key} className="flex items-center gap-2 text-sm text-slate-600 cursor-pointer" data-scope={sec.key}>
              <input type="checkbox" checked={sec.key === 'flow' ? flowOn : sel.has(sec.key)} onChange={() => (sec.key === 'flow' ? setFlowOn((v) => !v) : toggle(sec.key))} className="rounded" />
              {sec.label}
              {sec.key === 'flow' && <span className="text-[11px] text-slate-400">— 끄면 메뉴 · 첫 화면에서 빠짐</span>}
            </label>
          ))}
        </div>
        <div className="flex gap-2 justify-end">
          <button onClick={onClose} className="px-3 py-1.5 text-sm font-semibold text-slate-500 rounded-lg hover:bg-slate-100">취소</button>
          <button onClick={() => onSave(profile.id, all ? null : [...sel, flowOn ? 'flow' : '-flow'])} data-scope-save className="px-3 py-1.5 text-sm font-bold text-white bg-indigo-600 rounded-lg hover:bg-indigo-700">저장</button>
        </div>
      </div>
    </div>
  )
}
