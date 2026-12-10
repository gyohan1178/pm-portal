import { EmptyState } from '../../components/ui/EmptyState'
import PageHead from '../../components/PageHead'
import { useState, useEffect } from 'react'
import { toast, toastError, toastSuccess } from '../../lib/toast'
import { logActivity } from '../../lib/activityLog'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../../lib/supabase'
import { ROLE_LABEL, SECTIONS, allowedSections, DEPTS, DEPT_SCOPE_KEY, getDeptScope, setDeptScope, loadDeptScope, extraPaths, followsDept, sectionOfPath } from '../../hooks/useProfile'
import { MENU_META } from '../../components/layout/Sidebar'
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
  const [deptEdit, setDeptEdit] = useState(false)  // 부서별 기본 권한 창 (v4.310.0)
  const [pwOpen, setPwOpen] = useState(false)       // 🔑 비밀번호 다시 정하기 창 (v4.313.1)
  const [deptScope, setDeptScopeState] = useState(() => getDeptScope())
  useEffect(() => { loadDeptScope().then((v) => setDeptScopeState(v)) }, [])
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
          logProfileChange(p, patch)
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
      logProfileChange(profiles.find((x) => x.id === id), patch)   // 승인 · 권한 · 부서 · 메뉴 바꾼 기록 (v4.312.3)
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

      <div className="flex flex-wrap items-center gap-2">
      <div className="flex gap-1 bg-slate-100 rounded-lg p-1 w-fit">
        {[['pending', `승인 대기 ${pending.length}`], ['active', `활성 ${active.length}`], ['rejected', `거절 ${rejected.length}`]].map(([k, label]) => (
          <button key={k} onClick={() => setTab(k)}
            className={`px-3 py-1.5 text-xs font-semibold rounded-md whitespace-nowrap ${tab === k ? 'bg-white shadow-sm text-slate-900' : 'text-slate-500'}`}>{label}</button>
        ))}
      </div>
        <button data-pw-reset-open onClick={() => setPwOpen(true)}
          className="ml-auto px-3 py-1.5 text-xs font-bold rounded-lg border border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100">🔑 비밀번호 다시 정하기</button>
        <button data-dept-scope-open onClick={() => setDeptEdit(true)}
          className="px-3 py-1.5 text-xs font-bold rounded-lg border border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100">🏢 부서별 기본 권한</button>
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
                            {scopeLabel(p)} ✎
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
      {scopeEdit && <ScopeModal profile={scopeEdit} deptScope={deptScope} onSave={saveScope} onClose={() => setScopeEdit(null)} />}
      {pwOpen && <PasswordResetModal people={active} onClose={() => setPwOpen(false)} />}
      {deptEdit && <DeptScopeModal value={deptScope} onClose={() => setDeptEdit(false)}
        onSaved={(v) => { setDeptScope(v); setDeptScopeState(v); qc.invalidateQueries({ queryKey: ['profiles'] }); qc.invalidateQueries({ queryKey: ['myProfile'] }); qc.invalidateQueries({ queryKey: ['profile'] }); setDeptEdit(false) }} />}
    </div>
  )
}

// 권한 표시 한 줄 — 전체 / 부서 기본 + 추가 / 직접 n개 (v4.310.0)
function scopeLabel(p) {
  const a = allowedSections(p)
  if (a === null) return '전체 메뉴'
  const n = a.filter((k) => k !== 'flow' && k !== '-flow').length
  const x = extraPaths(p).length
  const flowOff = a.includes('-flow') ? ' · 흐름 끔' : ''
  if (followsDept(p)) return `부서 기본${x ? ` + 화면 ${x}` : ''}${flowOff}`
  return `${n}개 메뉴${x ? ` + 화면 ${x}` : ''}${flowOff}`
}

// 따로 열어 줄 수 있는 화면 — 메뉴 이름표(MENU_META) 기준 · 고객사별 화면은 고객사 자리를 * 로 (어느 고객사든)
const CS_SCREENS = [
  ['/customer/*/purchase', '🛒', '구매발주 (고객사별)'], ['/customer/*/short', '🚨', '부족자재 (고객사별)'], ['/customer/*/cpo', '📑', '고객사 PO (고객사별)'],
  ['/customer/*/forecast', '📈', '포캐스트 (고객사별)'], ['/customer/*/bom', '🧬', 'BOM (고객사별)'], ['/customer/*/reqbom', '🧮', '소요량 조회 (고객사별)'],
]
// 누구나 열리거나 예전 주소 · 계정 종류 · 팀으로 따로 막는 화면(관제탑 · 할 일 · AI 제안함 · 활동 이력)은 화면 하나씩 열기에서 뺀다
const SKIP = new Set(['/restore', '/finder', '/lot', '/material-request', '/doc-request', '/flow', '/help', '/control-tower', '/todo', '/ai-proposals', '/activity', '/upload'])
const SCREENS = [
  ...Object.entries(MENU_META).filter(([to]) => !SKIP.has(to)).map(([to, [ic, label]]) => [to, ic, label]),
  ...CS_SCREENS,
]
const secLabel = (k) => SECTIONS.find((s) => s.key === k)?.label || k

// 🔑 비밀번호 다시 정하기 (v4.313.1 교한 요청) — 서버 이전 뒤 로그인이 풀렸는데 비밀번호를 잊은 사람
//   JS 포털 계정(사람 고르기) · 하네스 공정관리 계정(아이디 → 하네스와 같은 방식으로 로그인 이메일) 둘 다
//   관리자만 (DB 함수 pm_admin_set_password 도 관리자 확인) · 비밀번호 값은 어디에도 저장 · 기록하지 않는다
function harnessEmail(id) {   // 하네스 AUTH.makeEmail 과 똑같이 — 글자마다 UTF-16 값을 16진수로 이어 붙임
  const s = String(id || '').trim(); let hex = ''
  for (let i = 0; i < s.length; i++) hex += s.charCodeAt(i).toString(16)
  return 'u' + hex + '@jinsun.local'
}
function PasswordResetModal({ people, onClose }) {
  const [kind, setKind] = useState('portal')   // portal | harness
  const [who, setWho] = useState('')
  const [hid, setHid] = useState('')
  const [pw, setPw] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(null)
  const list = [...people].filter((p) => p.email && p.role !== 'admin').sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'ko'))
  const target = kind === 'portal' ? list.find((p) => p.id === who) : null
  const email = kind === 'portal' ? (target?.email || '') : (hid.trim() ? harnessEmail(hid) : '')
  const label = kind === 'portal' ? (target ? `${target.name || target.email} (JS 포털)` : '') : (hid.trim() ? `${hid.trim()} (하네스 공정관리)` : '')
  const ok = !!email && pw.length >= 6 && !busy
  async function save() {
    if (!ok) return
    if (!window.confirm(`${label} 의 비밀번호를 지금 넣은 것으로 바꿉니다.\n\n본인에게 새 비밀번호를 직접 알려 주세요.`)) return
    setBusy(true)
    const { data, error } = await supabase.rpc('pm_admin_set_password', { p_email: email, p_password: pw })
    setBusy(false)
    if (error) {
      toastError(/function .*pm_admin_set_password|schema cache/i.test(error.message) ? '서버 준비가 아직입니다 — 비밀번호다시정하기 SQL 을 먼저 실행하세요' : '비밀번호 바꾸기 실패 — ' + error.message)
      return
    }
    setDone({ label, name: data?.name, kind })
    setPw('')
    toastSuccess('비밀번호를 바꿨습니다')
  }
  const inp = 'w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-amber-200'
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-md p-5" data-pw-reset-modal>
        <h3 className="text-base font-bold text-slate-800 mb-1">🔑 비밀번호 다시 정하기</h3>
        <p className="text-xs text-slate-400 mb-3 leading-relaxed">비밀번호를 잊은 사람에게 새 비밀번호를 정해 줍니다. 바꾼 뒤 본인에게 직접 알려 주세요.<br />카카오를 연결한 사람은 비밀번호 없이 「카카오로 로그인」만 누르면 됩니다.</p>
        {done ? (
          <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-3 text-sm text-emerald-800 space-y-1" data-pw-reset-done>
            <p className="font-bold">✓ {done.label} — 비밀번호를 바꿨습니다</p>
            <p className="text-[12.5px] text-emerald-700">{done.kind === 'portal'
              ? '본인에게: 이메일 + 새 비밀번호로 로그인 → 안내 창에서 카카오 연결 (다음부터 카카오 버튼만)'
              : '본인에게: 하네스 화면에서 아이디 + 새 비밀번호로 로그인'}</p>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex gap-1 bg-slate-100 rounded-lg p-1 text-xs font-semibold">
              {[['portal', 'JS 포털'], ['harness', '하네스 공정관리']].map(([k, t]) => (
                <button key={k} type="button" data-pw-kind={k} onClick={() => setKind(k)}
                  className={`flex-1 py-1.5 rounded-md ${kind === k ? 'bg-white shadow-sm text-slate-900' : 'text-slate-500'}`}>{t}</button>
              ))}
            </div>
            {kind === 'portal' ? (
              <label className="block"><span className="block text-xs font-bold text-slate-500 mb-1">누구</span>
                <select value={who} onChange={(e) => setWho(e.target.value)} className={inp} data-pw-who>
                  <option value="">사람 고르기</option>
                  {list.map((p) => <option key={p.id} value={p.id}>{p.name || '(이름 없음)'} · {p.dept || '-'} · {p.email}</option>)}
                </select>
              </label>
            ) : (
              <label className="block"><span className="block text-xs font-bold text-slate-500 mb-1">하네스 아이디 <span className="font-normal text-slate-400">(로그인할 때 치는 아이디 그대로 · 예: 검사1)</span></span>
                <input value={hid} onChange={(e) => setHid(e.target.value)} className={inp} placeholder="아이디" data-pw-hid />
              </label>
            )}
            <label className="block"><span className="block text-xs font-bold text-slate-500 mb-1">새 비밀번호 <span className="font-normal text-slate-400">(6자 이상 · 본인에게 알려 줄 것)</span></span>
              <input value={pw} onChange={(e) => setPw(e.target.value)} className={inp} type="text" autoComplete="off" spellCheck={false} data-pw-new />
            </label>
            <p className="text-[11px] text-slate-400">포털 관리자 · 하네스 최고 관리자 계정은 여기서 못 바꿉니다. 바꾼 사실은 활동 이력에 남고, 비밀번호 값은 남지 않습니다.</p>
          </div>
        )}
        <div className="flex gap-2 justify-end mt-4">
          {done && <button type="button" onClick={() => { setDone(null); setWho(''); setHid('') }} className="px-3 py-1.5 text-sm font-semibold text-slate-600 rounded-lg hover:bg-slate-100">한 명 더</button>}
          <button type="button" onClick={onClose} className="px-3 py-1.5 text-sm font-semibold text-slate-500 rounded-lg hover:bg-slate-100">{done ? '닫기' : '취소'}</button>
          {!done && <button type="button" onClick={save} disabled={!ok} data-pw-save className="px-3 py-1.5 text-sm font-bold text-white bg-amber-600 rounded-lg hover:bg-amber-700 disabled:opacity-40">{busy ? '바꾸는 중…' : '비밀번호 바꾸기'}</button>}
        </div>
      </div>
    </div>
  )
}

// 부서별 기본 권한 — 부서 × 분류 체크표 · pm_settings 에 저장 (v4.310.0)
function DeptScopeModal({ value, onClose, onSaved }) {
  const KEYS = SECTIONS.map((s) => s.key)
  const [m, setM] = useState(() => {
    const o = {}
    for (const d of DEPTS) o[d] = Array.isArray(value?.[d]) ? new Set(value[d].filter((k) => k !== '-flow')) : null
    return o
  })
  const [busy, setBusy] = useState(false)
  const toggle = (d, k) => setM((p) => { const n = { ...p }; const s2 = new Set(n[d] || ['flow']); s2.has(k) ? s2.delete(k) : s2.add(k); n[d] = s2; return n })
  async function save() {
    setBusy(true)
    const v = {}
    for (const d of DEPTS) if (m[d]) v[d] = [...m[d]].concat(m[d].has('flow') ? [] : ['-flow'])
    const { error } = await supabase.from('pm_settings').upsert({ key: DEPT_SCOPE_KEY, value: v, updated_at: new Date().toISOString() }, { onConflict: 'key' })
    setBusy(false)
    if (error) { toastError('부서별 기본 권한 저장 실패 — ' + error.message); return }
    logActivity('update', 'pm_settings', DEPT_SCOPE_KEY, '부서별 기본 권한 바꿈')   // (v4.312.3)
    toastSuccess('부서별 기본 권한 저장됨 — 「부서 기본 따르기」 계정에 바로 적용됩니다')
    onSaved(v)
  }
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-4xl p-5" data-dept-scope-modal>
        <h3 className="text-base font-bold text-slate-800 mb-1">🏢 부서별 기본 권한</h3>
        <p className="text-xs text-slate-400 mb-3">계정 권한을 「부서 기본 따르기」로 두면 그 사람의 부서 줄이 기본 권한이 됩니다. 사람마다 더 줄 것은 계정 권한 창에서 「+ 추가」로 줍니다. 아직 안 정한 부서(— 표시)를 따르는 계정은 따로 더 준 것만 열립니다.</p>
        <div className="overflow-x-auto">
          <table className="w-full text-xs border-collapse">
            <thead><tr className="bg-slate-50">
              <th className="px-2 py-2 text-left border-b-2 border-slate-200 whitespace-nowrap">부서</th>
              {SECTIONS.map((sec) => <th key={sec.key} className="px-1.5 py-2 border-b-2 border-slate-200 whitespace-nowrap font-bold text-slate-600">{sec.label}</th>)}
            </tr></thead>
            <tbody>{DEPTS.map((d) => (
              <tr key={d} className="border-b border-slate-100" data-dept-row={d}>
                <td className="px-2 py-1.5 font-bold text-slate-700 whitespace-nowrap">{d}{!m[d] && <span className="ml-1 text-slate-300 font-normal">—</span>}</td>
                {KEYS.map((k) => (
                  <td key={k} className="text-center py-1.5">
                    <input type="checkbox" className="rounded" data-dept-cell={`${d}:${k}`}
                      checked={!!m[d]?.has(k) || (k === 'flow' && !m[d])} onChange={() => toggle(d, k)} />
                  </td>
                ))}
              </tr>
            ))}</tbody>
          </table>
        </div>
        <div className="flex gap-2 justify-end mt-4">
          <button onClick={onClose} className="px-3 py-1.5 text-sm font-semibold text-slate-500 rounded-lg hover:bg-slate-100">취소</button>
          <button onClick={save} disabled={busy} data-dept-scope-save className="px-3 py-1.5 text-sm font-bold text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 disabled:opacity-50">{busy ? '저장 중…' : '저장'}</button>
        </div>
      </div>
    </div>
  )
}

// 계정 메뉴 권한 — 전체 / 부서 기본 따르기 + 추가 / 직접 지정 + 화면 하나씩 더 열기 (v4.310.0)
function ScopeModal({ profile, deptScope, onSave, onClose }) {
  const ms = Array.isArray(profile.menu_scope) ? profile.menu_scope : []
  const [mode, setMode] = useState(!ms.length ? 'all' : followsDept(profile) ? 'dept' : 'direct')
  const own = ms.filter((k) => k !== '@dept' && k !== 'flow' && k !== '-flow' && !String(k).startsWith('p:'))
  const [sel, setSel] = useState(new Set(own))
  // 업무 흐름 (v4.100.0) — 기록이 없던 계정은 켜진 것으로 시작. 저장할 때 'flow' 또는 '-flow' 로 남긴다
  const deptBase = Array.isArray(deptScope?.[profile.dept]) ? deptScope[profile.dept] : null
  const [flowOn, setFlowOn] = useState(() => ms.includes('-flow') ? false : ms.includes('flow') ? true : !(mode === 'dept' && deptBase?.includes('-flow')))
  const [extras, setExtras] = useState(extraPaths(profile))
  const [pick, setPick] = useState('')
  const toggle = (k) => setSel(p => { const n = new Set(p); n.has(k) ? n.delete(k) : n.add(k); return n })
  const baseHas = (k) => mode === 'dept' && !!deptBase?.includes(k)
  const covered = (to) => { const sec = sectionOfPath(to); return mode === 'all' || sel.has(sec) || baseHas(sec) }
  const choices = SCREENS.filter(([to]) => !extras.includes(to) && !covered(to))
  function addExtra() { if (pick && !extras.includes(pick)) setExtras([...extras, pick]); setPick('') }
  function save() {
    if (mode === 'all') return onSave(profile.id, null)
    const flowK = flowOn ? 'flow' : '-flow'
    const secs = [...sel].filter((k) => !baseHas(k))
    const px = extras.map((x) => 'p:' + x)
    // 부서 기본 따르기 — 업무 흐름이 부서 기본과 같으면 남기지 않는다 (나중에 부서 기본을 바꾸면 따라가게)
    const deptFlowOn = !deptBase?.includes('-flow')
    onSave(profile.id, mode === 'dept' ? ['@dept', ...secs, ...(flowOn === deptFlowOn ? [] : [flowK]), ...px] : [...secs, flowK, ...px])
  }
  const meta = (to) => SCREENS.find(([t]) => t === to) || [to, '📌', to]
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-md p-5 max-h-[90vh] overflow-y-auto" onClick={e => e.stopPropagation()} data-scope-modal>
        <h3 className="text-base font-bold text-slate-800 mb-1">{profile.name} · 메뉴 권한</h3>
        <p className="text-xs text-slate-400 mb-3">지정 안 된 메뉴는 보이지 않고 주소로 직접 들어와도 막힙니다. 부서: <b className="text-slate-600">{profile.dept || '없음'}</b></p>
        <div className="flex gap-1 bg-slate-100 rounded-lg p-1 mb-3 text-xs font-semibold">
          {[['all', '전체 메뉴'], ['dept', '부서 기본 따르기'], ['direct', '직접 지정']].map(([k, l]) => (
            <button key={k} data-scope-mode={k} onClick={() => setMode(k)}
              className={`flex-1 px-2 py-1.5 rounded-md ${mode === k ? 'bg-white shadow-sm text-indigo-700' : 'text-slate-500'}`}>{l}</button>
          ))}
        </div>
        {mode === 'dept' && !deptBase && (
          <p className="mb-3 text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5">⚠ 「{profile.dept || '부서 없음'}」 부서는 기본 권한을 아직 안 정했습니다 — 지금은 아래에서 더 준 것만 열립니다. 「🏢 부서별 기본 권한」에서 먼저 정해 주세요.</p>
        )}
        {mode !== 'all' && (<>
          <p className="text-[11px] font-bold text-slate-500 mb-1.5">{mode === 'dept' ? '분류 — 회색 체크는 부서 기본, 나머지는 이 사람에게만 더 줌' : '분류'}</p>
          <div className="space-y-1.5 mb-3">
            {SECTIONS.map(sec => {
              const base = sec.key !== 'flow' && baseHas(sec.key)
              return (
                <label key={sec.key} className={`flex items-center gap-2 text-sm cursor-pointer ${base ? 'text-slate-400' : 'text-slate-600'}`} data-scope={sec.key}>
                  <input type="checkbox" disabled={base} checked={sec.key === 'flow' ? flowOn : base || sel.has(sec.key)} onChange={() => (sec.key === 'flow' ? setFlowOn((v) => !v) : toggle(sec.key))} className="rounded" />
                  {sec.label}
                  {base && <span className="text-[11px] text-slate-400">부서 기본</span>}
                  {mode === 'dept' && !base && sec.key !== 'flow' && sel.has(sec.key) && <span className="text-[11px] font-bold text-indigo-600">+ 추가</span>}
                  {sec.key === 'flow' && <span className="text-[11px] text-slate-400">— 끄면 메뉴 · 첫 화면에서 빠짐</span>}
                </label>
              )
            })}
          </div>
          <p className="text-[11px] font-bold text-slate-500 mb-1.5">+ 화면 하나씩 더 열기 <span className="font-normal text-slate-400">— 위 분류 권한이 없어도 이 화면만 열림</span></p>
          <div className="flex flex-wrap gap-1.5 mb-2" data-scope-extras>
            {extras.length === 0 && <span className="text-[11px] text-slate-300">없음</span>}
            {extras.map((to) => { const [, ic, label] = meta(to); return (
              <span key={to} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-50 border border-indigo-200 text-[11.5px] text-indigo-700" title={`${to} · ${secLabel(sectionOfPath(to))}`}>
                {ic} {label}<button onClick={() => setExtras(extras.filter((x) => x !== to))} className="ml-0.5 text-indigo-400 hover:text-rose-500" title="빼기">✕</button>
              </span>) })}
          </div>
          <div className="flex gap-1.5 mb-4">
            <select value={pick} onChange={(e) => setPick(e.target.value)} data-scope-pick className="flex-1 min-w-0 px-2 py-1.5 text-xs border border-slate-200 rounded-lg">
              <option value="">화면 고르기 ({choices.length})</option>
              {SECTIONS.filter((sec) => choices.some(([to]) => sectionOfPath(to) === sec.key)).map((sec) => (
                <optgroup key={sec.key} label={sec.label}>
                  {choices.filter(([to]) => sectionOfPath(to) === sec.key).map(([to, ic, label]) => <option key={to} value={to}>{ic} {label}</option>)}
                </optgroup>
              ))}
            </select>
            <button onClick={addExtra} disabled={!pick} data-scope-add className="px-3 py-1.5 text-xs font-bold rounded-lg bg-indigo-50 text-indigo-700 border border-indigo-200 disabled:opacity-40">+ 추가</button>
          </div>
        </>)}
        <div className="flex gap-2 justify-end">
          <button onClick={onClose} className="px-3 py-1.5 text-sm font-semibold text-slate-500 rounded-lg hover:bg-slate-100">취소</button>
          <button onClick={save} data-scope-save className="px-3 py-1.5 text-sm font-bold text-white bg-indigo-600 rounded-lg hover:bg-indigo-700">저장</button>
        </div>
      </div>
    </div>
  )
}

// 계정 바꾼 기록 — 누구의 무엇을 바꿨는지 한 줄 (v4.312.3 교한 요청 — 사용 이력 넓히기)
function logProfileChange(p, patch) {
  const parts = []
  if (patch.status) parts.push(patch.status === 'approved' ? '가입 승인' : patch.status === 'rejected' ? '가입 거절' : `상태 ${patch.status}`)
  if ('role' in patch) parts.push(`권한 ${ROLE_LABEL[patch.role] || patch.role}`)
  if ('dept' in patch) parts.push(`부서 ${patch.dept || '없음'}`)
  if ('name' in patch) parts.push(`이름 ${patch.name}`)
  if ('is_lead' in patch) parts.push(patch.is_lead ? '팀장 지정' : '팀장 해제')
  if ('menu_scope' in patch) parts.push(Array.isArray(patch.menu_scope) && patch.menu_scope.length ? `메뉴 권한 ${patch.menu_scope.length}개` : '메뉴 권한 전체')
  if (!parts.length) return
  logActivity(patch.status === 'approved' ? 'create' : 'update', 'pm_profiles', p?.email || p?.id || null, `${p?.name || '(이름 없음)'} — ${parts.join(' · ')}`)
}
