import { EmptyRow } from '../../components/ui/EmptyState'
// 생산관리 · Edwards 화면 (호기별 자재 준비)
//
//   작업자가 따로 쓰던 「Forecast 자재 준비 현황」 HTML 을 옮긴 것.
//   AXCELIS 와 같은 칸 동작(누르면 완료 · ✎ 날짜)을 쓰고 머리글만 Edwards 에 맞춘다.
//
//   v4.118.2 — 프로젝트 #호기 / 파트 | 구분 | 발주서 | 품목 줄 | 금액 | 납기 | 상태 | 가공물 입고 |
//   하네스 · 전장 불출 | 품질 | 미불출 | 비고   (구분1·2·3 · 발주 Remark · 담당자 칸은 뺌)
//
//   ⚠ 정한 납기 · 불출 예정은 lib/edForecast.js 에서 계산한다 (저장값 아님).
//     사람이 넣는 값: 확정 납기(due_fix) · Frame 확정(arrival_date) · 발주서(po_received) · 불출 · 품질 · 미불출 · 비고
import { useState, useMemo } from 'react'
import { supabase } from '../../lib/supabase'
import { KINDS, kindOf, ruleKindOf, dueOf, issueDueOf, issueBaseOf, qcDueOf } from '../../lib/edForecast'
import { bomGroupOf, bomProjectFor } from '../../lib/edNeed'
import Spin from '../../components/ux/Spin'
import { orderOf, edHogiKey, dlvState } from '../../lib/edOrderSync'
import { partnerInfo } from '../../lib/edPartner'
import { siteText, recentDueChange, dueHistory, dueHistText } from '../../lib/edSiteWork'
import { partGroupOf, inPeriod, siteOfRow, PERIOD_LABEL, periodText, viewText, sameView } from '../../lib/edView'
import { kst } from '../../lib/utils'
import { prodGroupKey, groupByKind, isDataRow } from '../../lib/prodGroup'
import KindHeadRow from './KindHeadRow'

const dayMs = 86400000
export function dday(d) {
  if (!d) return null
  const x = new Date(String(d).slice(0, 10) + 'T00:00:00')
  if (isNaN(x)) return null
  const t = new Date(); t.setHours(0, 0, 0, 0)
  return Math.round((x - t) / dayMs)
}
const md = (d) => (d ? kst(d).slice(5, 10) : '')
const truthy = (v) => v === true || (typeof v === 'string' && v.trim() && v !== 'false')
// 협력사(남일 · 두웰 …) 발주 줄 표시 — 파트 대신 업체 (v4.134.0)
const PartnerChip = ({ p }) => <span data-ed-partner={p.company} title={`협력사 발주 — ${p.company} ${p.po} ${p.line}`} className="px-1.5 py-0.5 rounded text-[11px] font-bold bg-fuchsia-100 text-fuchsia-700">{p.company}</span>
const KIND_LABEL = { 'EUV': 'EUV', 'H2D-LH': 'H2D-LH', 'H2D-HPD': 'H2D-HPD' }

// 화면에 쓰는 날짜 — 정한 납기, 없으면 납품요청일
export const edDateOf = (r) => dueOf(r)?.date || (r.req_date ? String(r.req_date).slice(0, 10) : null)

// ── 걸러 보기 ────────────────────────────────────────────────────────
//   f = { kinds: [EUV · H2D · MFM …] (비면 전체), po: all|no|yes, period: all|this|next, quick: null|harn|elec|nopo|fix|fc }
//   v4.296.0 — 단일 탭(전체/EUV/H2D/MFM·BDM) → 여러 개 고르는 칩 · 기간(이번 주 · 다음 주) (요청서 4 · 5번)
export function edPass(r, f, rules, siteMap = null) {
  if (f.kinds?.length && !f.kinds.includes(partGroupOf(r))) return false
  if (f.period && f.period !== 'all' && !inPeriod(edDateOf(r), siteOfRow(siteMap, r), f.period)) return false
  if (f.po === 'no' && r.po_received) return false
  if (f.po === 'yes' && !r.po_received) return false
  if (f.quick === 'harn' || f.quick === 'elec') {
    const done = f.quick === 'harn' ? truthy(r.harness_recv) : truthy(r.part_issue)
    const n = dday(issueDueOf(r, rules, f.quick))
    if (done || n == null || n > 7) return false
  }
  if (f.quick === 'nopo' && r.po_received) return false
  if (f.quick === 'fix' && !r.due_fix) return false
  if (f.quick === 'fc' && !r.fc_new) return false
  return true
}

// ── 요약 띠 ─────────────────────────────────────────────────────────
export function EdSummary({ rows, rules, quick, setQuick }) {
  const live = rows.filter(r => r.status !== '완료')
  const cnt = { EUV: 0, 'H2D-LH': 0, 'H2D-HPD': 0, etc: 0 }
  const late = { harn: [0, 0], elec: [0, 0] }
  let nopo = 0, fix = 0, fcNew = 0
  for (const r of live) {
    const k = kindOf(r)
    cnt[k || 'etc']++
    for (const w of ['harn', 'elec']) {
      const done = w === 'harn' ? truthy(r.harness_recv) : truthy(r.part_issue)
      const n = dday(issueDueOf(r, rules, w))
      if (done || n == null) continue
      if (n < 0) late[w][0]++
      else if (n <= 7) late[w][1]++
    }
    if (!r.po_received) nopo++
    if (r.due_fix) fix++
    if (r.fc_new) fcNew++
  }
  const Box = ({ id, label, children, title }) => (
    <button type="button" title={title} onClick={() => id && setQuick(quick === id ? null : id)}
      className={`flex-1 min-w-[130px] text-left px-4 py-2.5 border-r border-slate-100 last:border-0 ${id ? 'hover:bg-slate-50' : 'cursor-default'} ${quick && quick === id ? 'bg-indigo-50/70' : ''}`}>
      <div className="text-[11px] text-slate-500">{label}{quick && quick === id && <span className="ml-1 text-indigo-500 font-bold">· 보는 중</span>}</div>
      <div className="text-lg font-extrabold text-slate-800 leading-tight">{children}</div>
    </button>
  )
  return (
    <div className="flex flex-wrap bg-white border border-slate-200 rounded-xl mb-2 overflow-hidden">
      <Box label="진행 줄">
        {live.length} <span className="text-xs font-semibold text-slate-400">EUV {cnt.EUV} · LH {cnt['H2D-LH']} · HPD {cnt['H2D-HPD']} · 기타 {cnt.etc}</span>
      </Box>
      <Box id="harn" label="하네스 불출 지남 / 7일 내" title="누르면 이 줄만 봅니다">
        <span className="text-red-600">{late.harn[0]}</span> <span className="text-xs text-slate-300">/</span> <span className="text-orange-500">{late.harn[1]}</span>
      </Box>
      <Box id="elec" label="전장 불출 지남 / 7일 내" title="누르면 이 줄만 봅니다">
        <span className="text-red-600">{late.elec[0]}</span> <span className="text-xs text-slate-300">/</span> <span className="text-orange-500">{late.elec[1]}</span>
      </Box>
      <Box id="nopo" label="발주서 미접수" title="누르면 이 줄만 봅니다">{nopo}</Box>
      {/* v4.295.0 — 납기는 수주대장 PO 납기를 따름. 예전 확정 납기가 남은 줄만 보여 준다 */}
      {fix > 0 && <Box id="fix" label="예전 확정 납기" title="예전에 ✎ 로 넣은 확정 납기가 남은 줄 (수주대장 PO 납기가 있으면 그것을 씀) — 누르면 이 줄만 봅니다">{fix}</Box>}
      {/* v4.118.1 — 포캐스트 반영 단추를 빼면서 「포캐스트 반영」 칸도 뺌 (포캐스트로 만든 줄이 남아 있을 때만 보임) */}
      {fcNew > 0 && (
        <Box id="fc" label="포캐스트로 만든 줄" title="예전에 포캐스트로 새로 만든 줄 — 누르면 이 줄만 봅니다">
          <span className="text-sm">{fcNew}</span>
        </Box>
      )}
    </div>
  )
}

// ── 걸러 보기 단추 ────────────────────────────────────────────────────
//   v4.296.0 (요청서 4 · 5번) — 파트 칩 여러 개 · 발주서 · 기간 · 현장용 보기 · 🖨 A4 출력
//   chips = [{key, n}] · views = {list, def} · canView = 보기 저장 · 고치기(구매자재 · 관리자)
export function EdFilters({ f, setF, chips = [], views = null, viewsErr = false, canView = false, onSaveView, onManageViews, onPrint, roleText = '' }) {
  const Seg = ({ k, opts }) => (
    <span className="inline-flex bg-slate-100 rounded-lg p-0.5">
      {opts.map(([v, l]) => (
        <button key={v} type="button" onClick={() => setF(s => ({ ...s, [k]: v }))} data-ed-seg={`${k}:${v}`}
          className={`px-2.5 py-1 text-[11px] font-semibold rounded-md ${(f[k] || 'all') === v ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'}`}>{l}</button>
      ))}
    </span>
  )
  const kinds = f.kinds || []
  const flip = (k) => setF(s => { const a = s.kinds || []; return { ...s, kinds: a.includes(k) ? a.filter(x => x !== k) : [...a, k] } })
  const list = views?.list || []
  const cur = list.find(v => sameView(f, v))
  return (
    <div className="mb-2 space-y-1.5" data-ed-filters>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[11px] font-bold text-slate-400 mr-0.5">파트</span>
        <button type="button" onClick={() => setF(s => ({ ...s, kinds: [] }))} data-ed-chip="all"
          className={`px-2.5 py-1 text-[11px] font-bold rounded-full border ${!kinds.length ? 'bg-slate-800 border-slate-800 text-white' : 'bg-white border-slate-200 text-slate-500 hover:border-slate-300'}`}>전체</button>
        {chips.map(c => (
          <button key={c.key} type="button" onClick={() => flip(c.key)} data-ed-chip={c.key} aria-pressed={kinds.includes(c.key)}
            className={`px-2.5 py-1 text-[11px] font-bold rounded-full border ${kinds.includes(c.key) ? 'bg-indigo-600 border-indigo-600 text-white' : 'bg-white border-slate-200 text-slate-600 hover:border-indigo-300'}`}>
            {kinds.includes(c.key) ? '✓ ' : ''}{c.key} <span className={kinds.includes(c.key) ? 'text-indigo-100' : 'text-slate-400'}>{c.n}</span></button>
        ))}
        <span className="mx-1 h-4 border-l border-slate-200" />
        <Seg k="po" opts={[['all', '발주 전체'], ['no', '발주서 미접수'], ['yes', '접수']]} />
        <Seg k="period" opts={[['all', PERIOD_LABEL.all], ['this', PERIOD_LABEL.this], ['next', PERIOD_LABEL.next]]} />
        {f.period && f.period !== 'all' && <span className="text-[11px] text-slate-400" title="납기가 그 주이거나 현장작업일이 그 주에 걸친 호기">{periodText(f.period).replace(PERIOD_LABEL[f.period] + ' ', '')} · 납기 · 현장작업</span>}
        {f.quick && (
          <button type="button" onClick={() => setF(s => ({ ...s, quick: null }))}
            className="px-2 py-1 text-[11px] font-bold rounded-lg bg-indigo-50 text-indigo-600 hover:bg-indigo-100">요약 칸 거르기 풀기 ✕</button>
        )}
        {onPrint && <button type="button" onClick={onPrint} data-ed-print title="지금 거른 목록을 호기 한 줄씩 A4 가로로 출력합니다 (제조팀 작업용)"
          className="ml-auto px-3 py-1 text-[11px] font-bold rounded-lg border border-violet-300 text-violet-700 bg-white hover:bg-violet-50">🖨 A4 출력</button>}
      </div>
      <div className="flex flex-wrap items-center gap-1.5" data-ed-views>
        <span className="text-[11px] font-bold text-slate-400 mr-0.5" title="자주 쓰는 파트 · 발주서 조합 — 모두 같이 씁니다. ⭐ = 처음 열 때 보기">🏭 현장용 보기</span>
        {list.map(v => (
          <button key={v.name} type="button" onClick={() => setF(s => ({ ...s, kinds: [...v.kinds], po: v.po }))} data-ed-view={v.name} title={viewText(v)}
            className={`px-2.5 py-1 text-[11px] font-bold rounded-lg border ${cur?.name === v.name ? 'bg-violet-100 border-violet-300 text-violet-800' : 'bg-white border-slate-200 text-slate-600 hover:border-violet-300'}`}>
            {views?.def === v.name ? '⭐ ' : ''}{v.name}</button>
        ))}
        {!list.length && <span className="text-[11px] text-slate-300">{viewsErr ? '보기를 읽지 못했습니다 (새로고침)' : views ? '저장된 보기가 없습니다' : '불러오는 중…'}</span>}
        {canView && views && <>
          <button type="button" onClick={onSaveView} disabled={!!cur} data-ed-view-save title={cur ? `지금 조건은 「${cur.name}」 보기와 같습니다` : '지금 파트 · 발주서 조건을 이름 붙여 저장 (모두 같이 씀)'}
            className="px-2 py-1 text-[11px] font-semibold rounded-lg border border-dashed border-slate-300 text-slate-500 hover:bg-slate-50 disabled:opacity-40">＋ 지금 조건 저장</button>
          {list.length > 0 && <button type="button" onClick={onManageViews} data-ed-view-manage className="px-2 py-1 text-[11px] font-semibold rounded-lg text-slate-400 hover:text-slate-600">⚙ 보기 정리</button>}
        </>}
        {roleText && <span className="ml-auto text-[11px] text-slate-400" data-ed-role>🔒 {roleText}</span>}
      </div>
    </div>
  )
}

// ── 칸들 ────────────────────────────────────────────────────────────
// 📅 납기 — v4.295.0 (요청서 2번 c · 6번) 아무도 고치지 않는다: 수주대장 PO 납기(수정 발주서)를 따라감.
//   PO 가 없는 줄만 예전 확정 납기 · 포캐스트. 납기가 바뀌면 3일 동안 「변경됨」은 3번에서
function DueCell({ r }) {
  const k = kindOf(r)
  const d = dueOf(r)
  // 남은 날만 D-N 으로 띄운다 (지난 날은 표시 안 함 · 2026-09-30 확정).
  //   포캐스트 날짜가 없어 납품요청일을 대신 보여 줄 때도 D-N 을 띄운다.
  const shownDate = d?.date || (r.req_date ? String(r.req_date).slice(0, 10) : null)
  const n = shownDate ? dday(shownDate) : null
  const live = r.status !== '완료'
  const tag = live && n != null && n >= 0
    ? <span className={`ml-1 text-[11px] font-bold ${n <= 7 ? 'text-orange-600' : n <= 14 ? 'text-yellow-600' : 'text-slate-500'}`}>{n === 0 ? 'D-Day' : `D-${n}`}</span>
    : null
  const src = k === 'EUV' ? 'to 정한' : 'H2D 자재'
  const chg = recentDueChange(r)       // v4.296.0 (요청서 3번) — 수주대장 납기가 바뀌어 반영된 지 3일 안
  const hist = dueHistory(r)
  return (
    <td data-no-select className="px-2 py-2 border-l border-slate-100 text-center whitespace-nowrap"
      title={d ? (d.po ? `PO 납기 (수주대장 가장 빠른 발주 납기 · 수정 발주서를 따라감)${d.oldFix ? ` · 예전 확정 납기 ${d.oldFix}` : ''}${d.fc ? ` · 포캐스트 ${d.fc}` : ''}` : d.fixed ? `예전 확정 납기 (수주대장 발주 없음) · 포캐스트 ${d.fc || '없음'}` : `포캐스트 ${src} 기준 (발주서 없음)`)
        : '납품요청일'} data-ed-due={d?.fixed ? 'fix' : d?.po ? 'po' : d ? 'fc' : 'req'}>
      {d
        ? <span className={d.po ? 'font-semibold text-slate-800' : d.fixed ? 'text-slate-700' : 'text-slate-500'}>{md(d.date)}</span>
        : r.req_date ? <span className="text-slate-700">{md(r.req_date)}</span> : <span className="text-slate-300">—</span>}
      {tag}
      {chg ? <ChangedBadge hist={hist} />
        : hist.length > 0 && <span className="ml-1 text-[11px] text-slate-300" title={`납기 변경 이력\n${dueHistText(hist)}`}>이력 {hist.length}</span>}
    </td>
  )
}

// 「변경됨」 — 수주대장 납기가 바뀌어 반영된 지 3일 안 (v4.296.0 · 요청서 3번). 마우스를 올리면 이력 (이전값 → 새값 · 일시)
export function ChangedBadge({ hist, block = false }) {
  return <span data-ed-changed title={`납기 변경 이력 (최근 3일 안에 바뀜)\n${dueHistText(hist)}`}
    className={`${block ? 'block mt-0.5 w-fit mx-auto' : 'ml-1'} px-1 rounded bg-amber-100 text-amber-700 text-[11px] font-bold`}>변경됨</span>
}

// 🏗 현장작업일 칸 — 호기 단위 (파트 줄 · 호기 줄 같은 값). canSite 면 눌러서 고침
function SiteCell({ w, setup, canSite, onSite, cls = '' }) {
  const t = siteText(w)
  const tip = !setup ? 'Edwards현장작업일_반영_261204.sql 실행 전 — 현장작업일은 SQL 뒤에 씁니다'
    : `현장작업일 (고객사 방문 로컬작업 · 호기 단위)${w?.updated_by ? `\n마지막 수정 ${w.updated_by} ${String(w.updated_at || '').slice(0, 10)}` : ''}${canSite ? '\n누르면 입력 · 수정' : '\n입력 · 수정은 영업 · 구매자재'}`
  return (
    <td data-no-select data-ed-site={t || ''} title={tip} onClick={e => { if (setup && canSite) { e.stopPropagation(); onSite() } }}
      className={`px-2 py-2 border-l border-slate-100 text-center whitespace-nowrap ${setup && canSite ? 'cursor-pointer hover:bg-sky-50' : ''} ${cls}`}>
      {!setup ? <span className="text-[11px] text-slate-200">—</span>
        : t ? <span className="font-semibold text-sky-700">{t}</span>
        : <span className={canSite ? 'text-slate-300 hover:text-sky-600' : 'text-slate-200'}>{canSite ? '+ 입력' : '—'}</span>}
    </td>
  )
}

// 수주대장 납품 상태 (v4.295.0 · 요청서 2번 b) — 걸린 수주 줄 중 납품 끝 / 전체
export function DlvBadge({ d, small = false }) {
  const st = dlvState(d)
  if (!st || st === 'none') return null
  const tip = `수주대장 납품 — 끝 ${d.n_done} / 걸린 줄 ${d.n_lines}${d.n_part ? ` · 일부 납품 ${d.n_part}` : ''}${d.last_at ? ` · 마지막 납품 ${d.last_at}` : ''}
발주서 ${(d.pos || []).join(', ')}`
  return st === 'done'
    ? <span data-ed-dlv="done" title={tip} className={`${small ? 'ml-1' : 'block mt-0.5'} text-[11px] font-bold text-emerald-600`}>납품 완료 {d.n_done}/{d.n_lines}</span>
    : <span data-ed-dlv="part" title={tip} className={`${small ? 'ml-1' : 'block mt-0.5'} text-[11px] font-bold text-sky-600`}>부분완료 {d.n_done}/{d.n_lines}</span>
}

function FrameCell({ r, onField, ro = false }) {
  const [editing, setEditing] = useState(false)
  const manual = r.arrival_date ? String(r.arrival_date).slice(0, 10) : null
  const auto = r.fc_frame ? String(r.fc_frame).slice(0, 10) : null
  const val = manual || auto
  const done = truthy(r.machine_recv)
  const save = (v) => {
    setEditing(false)
    if (!manual && v && v === auto) return
    if (v !== (manual || '')) onField(r.id, 'arrival_date', v || null)
  }
  if (ro) {   // v4.296.0 (요청서 6번) — 조회만
    return <td data-no-select className="px-2 py-2 border-l border-slate-100 text-center whitespace-nowrap" title={done ? 'Frame 입고 완료' : manual ? '확정 Frame 입고' : val ? '포캐스트 Frame 입고' : ''}>
      {done ? <span className="font-bold text-amber-600">✔ 입고</span> : val ? <span className={manual ? 'font-semibold text-slate-700' : 'text-slate-400'}>{md(val)}</span> : <span className="text-slate-200">—</span>}
    </td>
  }
  if (done) {
    return <td data-no-select className="px-2 py-2 border-l border-slate-100 cursor-pointer text-center" onClick={() => onField(r.id, 'machine_recv', false)} title="누르면 입고 취소">
      <span className="font-bold text-amber-600">✔ 입고</span>
      {val && <span className="block text-[11px] text-slate-300">{md(val)}</span>}
    </td>
  }
  if (editing) {
    return <td className="px-2 py-2 border-l border-slate-100">
      <input type="date" autoFocus defaultValue={val || ''}
        onBlur={e => save(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter') save(e.target.value); if (e.key === 'Escape') setEditing(false) }}
        className="text-[11px] border border-indigo-300 rounded px-1 py-0.5 w-28" />
    </td>
  }
  if (!val) {
    return <td data-no-select className="px-2 py-2 border-l border-slate-100 cursor-pointer text-center text-slate-300 hover:text-indigo-500" onClick={() => setEditing(true)}>+ 날짜</td>
  }
  return (
    <td data-no-select className="px-2 py-2 border-l border-slate-100 cursor-pointer text-center group whitespace-nowrap"
      title={manual ? `확정 Frame 입고 · 포캐스트 ${auto || '없음'} · 누르면 입고` : '포캐스트 Frame 입고 · 누르면 입고 · ✎ 로 확정일 입력'}
      onClick={() => onField(r.id, 'machine_recv', true)}>
      <span className={manual ? 'font-semibold text-slate-700 border-b-2 border-emerald-400' : 'text-slate-400 group-hover:text-amber-600'}>{md(val)}</span>
      <button type="button" onClick={e => { e.stopPropagation(); setEditing(true) }} title="확정일 입력 (비우면 포캐스트)"
        className="ml-0.5 text-[11px] text-slate-300 hover:text-indigo-600 px-0.5">✎</button>
    </td>
  )
}

function IssueCell({ r, rules, which, onField, need, bom, onNeed, ro = false }) {
  const field = which === 'harn' ? 'harness_recv' : 'part_issue'
  const done = truthy(r[field])
  const k = ruleKindOf(r)
  const due = issueDueOf(r, rules, which)
  const n = dday(due)
  const w = k ? rules?.days?.[k]?.[which] : null
  const name = which === 'harn' ? '하네스' : '전장'
  const doneCls = which === 'harn' ? 'text-teal-600' : 'text-blue-600'
  const live = r.status !== '완료'
  const cls = !live ? 'text-slate-400' : n == null ? 'text-slate-300' : n < 0 ? 'text-red-600 font-bold' : n <= 7 ? 'text-orange-600 font-bold' : 'text-slate-500'
  return (
    <td data-no-select className={`px-2 py-2 ${ro ? '' : 'cursor-pointer'} text-center whitespace-nowrap group ${which === 'harn' ? 'border-l border-slate-100' : ''}`}
      title={done ? `${name} 불출 완료 · 누르면 취소`
        : due ? `${name} 불출 예정 ${due} = ${issueBaseOf(r)?.src} ${issueBaseOf(r)?.date} − ${w}일 (불출 기준)\n누르면 불출 완료`
        : (w === null || w === undefined) && k ? `${k} 불출 기준(일수)이 없습니다 — 「⚙ 불출·검수 기준」 에서 정하면 예정일이 나옵니다 · 누르면 ${name} 불출 완료`
        : k ? `납기가 없어 불출 예정을 계산할 수 없습니다 · 누르면 ${name} 불출 완료` : `누르면 ${name} 불출 완료`}
      onClick={() => { if (!ro) onField(r.id, field, !done) }}>
      {done
        ? <span className={`${doneCls} font-semibold`}>✔ 불출</span>
        : due
          ? <span className={cls}>{md(due)}</span>
          : <span className="text-slate-300 group-hover:text-teal-500">불출</span>}
      {/* v4.118.4 — 재고 · 부족(소요량 매칭) 표시는 뺌: 생산관리는 자재 받았나 · 제작 · 검사만 본다 (부족은 「📦 소요량 매칭」 화면에서) */}
    </td>
  )
}

// 품질 — 검수 예정일(정한 납기 − N일, 기본 4일)을 보여 주고 누르면 검수 완료 (v4.118.0)
function QualityCell({ r, rules, onField, ro = false }) {
  const done = truthy(r.quality_recv)
  const due = qcDueOf(r, rules)
  const n = dday(due)
  const live = r.status !== '완료'
  const cls = !live ? 'text-slate-400' : n == null ? 'text-slate-300' : n < 0 ? 'text-red-600 font-bold' : n <= 3 ? 'text-orange-600 font-bold' : 'text-slate-500'
  return (
    <td data-no-select className={`px-2 py-2 border-l border-slate-100 ${ro ? '' : 'cursor-pointer'} text-center whitespace-nowrap group`} data-ed-qc={due || ''}
      title={done ? '품질검수 완료 · 누르면 취소' : due ? `품질검수 예정 ${due} = ${issueBaseOf(r)?.src} ${issueBaseOf(r)?.date} − ${rules?.qcDays ?? 4}일\n누르면 품질검수 완료` : '납기가 없어 검수 예정을 계산할 수 없습니다 · 누르면 품질검수 완료'}
      onClick={() => { if (!ro) onField(r.id, 'quality_recv', !done) }}>
      {done ? <span className="text-rose-600 font-bold">✔ 완료</span>
        : due ? <span className={cls}>{md(due)}</span>
        : <span className="text-slate-300 group-hover:text-rose-500">검수</span>}
    </td>
  )
}

function MemoCell({ r, onField, ro = false }) {
  const [draft, setDraft] = useState(null)
  if (ro) return <td className="px-2 py-2 border-l border-slate-100 text-left max-w-[110px] overflow-hidden text-ellipsis text-[11px] text-slate-600" title={r.memo || ''}>{r.memo || <span className="text-slate-200">—</span>}</td>
  return (
    <td data-no-select className="px-1 py-2 border-l border-slate-100 text-left">
      <input title={draft ?? r.memo ?? ''} value={draft ?? r.memo ?? ''}
        onChange={e => setDraft(e.target.value)}
        onBlur={e => { const v = e.target.value; if (v !== (r.memo || '')) onField(r.id, 'memo', v || null); setDraft(null) }}
        placeholder="—"
        className="w-24 px-1 py-0.5 text-[11px] bg-transparent border-0 border-b border-transparent hover:border-slate-200 focus:border-indigo-400 focus:outline-none" />
    </td>
  )
}

// ── 표 ──────────────────────────────────────────────────────────────
export const ED_COLS = 12   // v4.260.0 — 「구분」을 파트 옆으로 (노트북 1366 에 다 들어오게) · v4.296.0 🏗 현장작업 칸 (요청서 3번)
//   v4.118.0 — 「🗂 호기로 묶기」: 프로젝트 #호기 한 줄 아래에 파트 줄 (접고 펼치기) · 「🧾 발주서」 칸 (수주대장 발주 · 줄 · 금액)
const GROUP_KEY = 'pm.edGrouped.v1'
export function EdTable({ list, sel, setSel, rowSel, onField, onEdit, onMissing, rules, statusOpts, statusColor, partColor, projects = [], need = {}, onNeed, orderIdx = null, orderSetup = false, mainOf = null, dlv = null, site = null, canProd = true, canSite = false, onSite = () => {}, emptyAction = null, onPos = null, kind = null }) {
  const ids = list.filter(isDataRow).map(r => r.id)
  // v4.300.0 — 품목군(파트) 색 띠 · 「🎨 품목군으로 묶기」 (kind = { on, set, color, order })
  const kindOn = !!kind?.on
  const kindList = useMemo(() => (kindOn ? groupByKind(list, { isED: true, dateOf: edDateOf, order: kind?.order || [] }) : null), [kindOn, list, kind?.order])
  const barOf = (r) => (kind?.color ? kind.color(prodGroupKey(r, true)).bar : null)
  const [grouped, setGroupedRaw] = useState(() => { try { return localStorage.getItem(GROUP_KEY) !== '0' } catch { return true } })
  const setGrouped = (v) => { setGroupedRaw(v); try { localStorage.setItem(GROUP_KEY, v ? '1' : '0') } catch { /* */ } }
  // 호기 묶음 — 목록 순서(정한 납기 순) 그대로, 처음 나온 자리에
  const groups = useMemo(() => {
    const m = new Map()
    for (const r of list) {
      if (r._month) continue
      const k = edHogiKey(r.pn, r.hogi)
      if (!m.has(k)) m.set(k, { key: k, pn: r.pn, hogi: r.hogi, rows: [] })
      m.get(k).rows.push(r)
    }
    return [...m.values()].map((g) => {
      const dates = g.rows.filter(r => r.status !== '완료').map(r => edDateOf(r)).filter(Boolean).sort()
      return { ...g, first: dates[0] || null }
    })
  }, [list])
  // 접고 펼치기 — 기본: 가장 빠른 납기가 14일 안이면 펼침. 「모두 펼치기 · 접기」를 누르면 그 기준
  //   v4.294.0 — 메인 ASSY 대응표가 있으면 기본은 모두 접음 (하위 오더 = 하네스 등은 펼칠 때만 · 요청서 1번)
  const [base, setBase] = useState(null)          // null 기본 · 'open' · 'close'
  const [flipped, setFlipped] = useState(() => new Set())
  const defOpen = (g) => (base === 'open' ? true : base === 'close' ? false : mainOf ? false : (() => { const n = dday(g.first); return n != null && n <= 14 })())
  const isOpen = (g) => defOpen(g) !== flipped.has(g.key)
  const flip = (g) => setFlipped((s) => { const n = new Set(s); if (n.has(g.key)) n.delete(g.key); else n.add(g.key); return n })
  const setAll = (o) => { setBase(o ? 'open' : 'close'); setFlipped(new Set()) }
  // 구분2 = 포캐스트 품번 · 구분3 = 이 줄이 쓰는 BOM (하네스 · 전장)
  //   월간 실적(PO 업로드)의 구분2 · 3 은 마우스를 올리면 보인다.
  const bomCode = (r, which) => {
    const k = ruleKindOf(r)
    if (!k) return undefined
    const p = bomProjectFor(rules, projects, k, bomGroupOf(r), which)
    return p ? p.code : null
  }
  const monthRow = (r, i) => (
    <tr key={'m' + i} className="bg-indigo-50/60">
      <td colSpan={ED_COLS} className="px-3 py-1.5 text-[11px] font-bold text-indigo-600">
        {r._month === '미정' ? '납기 미정' : `${r._month.slice(0, 4)}년 ${+r._month.slice(5, 7)}월`}
      </td>
    </tr>
  )
  // 파트 한 줄 (호기로 묶어 볼 때는 호기 줄 아래에 들어감)
  //   v4.118.3 — 파트 | 구분 | 발주서 | 납기 | 상태 | 가공물 입고 | 하네스 · 전장 불출 | 품질 | 미불출 | 비고
  const partRow = (r, inGroup = false) => {
    const o = orderOf(orderIdx, r)
    const pos = o?.pos || []
    const mp = Array.isArray(r.missing_parts) ? r.missing_parts : []
    const first = mp[0]
    const pi = partnerInfo(r)
    return (
      <tr key={r.id}
        onMouseDown={e => rowSel.start(r.id, e, sel.has(r.id))}
        onMouseEnter={e => rowSel.over(r.id, e)}
        data-ed-part={inGroup ? '1' : undefined}
        className={`border-b border-slate-100 hover:bg-slate-50 text-center select-none ${sel.has(r.id) ? 'bg-indigo-50/50' : 'bg-white'} ${r.status === '완료' ? 'text-slate-400' : ''}`}>
        <td className="px-1 py-2" data-kind-bar={barOf(r) || undefined} style={barOf(r) ? { boxShadow: `inset 3px 0 0 ${barOf(r)}` } : undefined}><input type="checkbox" checked={sel.has(r.id)} readOnly className="pointer-events-none" /></td>
        <td data-no-select className={`py-2 text-left ${canProd ? 'cursor-pointer' : ''} whitespace-normal ${inGroup ? 'pl-7 pr-2' : 'px-2'}`} onClick={() => { if (canProd) onEdit(r) }}
          title={`${r.pn} ${r.hogi || ''} · ${r.part || '파트 없음'}${canProd ? ' — 누르면 편집' : ''}`}>
          {pi && !r.part ? <PartnerChip p={pi} /> : r.part ? <span className={`px-1.5 py-0.5 rounded text-[11px] font-bold ${partColor(r.part)}`}>{r.part}</span> : <span className="px-1.5 py-0.5 rounded text-[11px] font-bold bg-slate-100 text-slate-400">미분류</span>}
          {!inGroup && <span className="ml-2 text-slate-700 hover:text-indigo-600">{r.pn} <span className="font-mono font-bold text-indigo-600">{r.hogi || ''}</span></span>}
          {r.fc_new && <span className="ml-1 px-1 rounded bg-sky-50 text-sky-600 text-[11px] font-bold align-middle" title="포캐스트로 만든 줄">FC</span>}
          {r.part2 && r.part2 !== r.part && <span data-ed-part2 className="ml-1.5 text-[11px] text-slate-500" title={`구분 ${r.part2}`}>{r.part2}</span>}
        </td>
        {pi && !o ? (
          <td className="px-2 py-2 text-left whitespace-nowrap" data-ed-order={pi.po} title={`협력사 발주서 ${pi.po} ${pi.line} (수주대장 · 기타 ${pi.company})`}>
            <span className="font-mono text-[11px] text-fuchsia-700">{pi.po}</span><span className="text-[11px] text-slate-400"> {pi.line}</span>
          </td>
        ) : !orderSetup || !o ? (
          <td className="px-2 py-2 text-left text-[11px] text-slate-300" title={orderSetup ? '수주대장에 진행 중인 발주가 없습니다' : 'Edwards생산_수주불러오기_반영_261029.sql 실행 전'}>{orderSetup ? '발주 없음' : '—'}</td>
        ) : (<>
          <td data-no-select className="px-2 py-2 text-left whitespace-nowrap" data-ed-order={pos.join(',')}
            title={`발주서 ${pos.join(', ')}\n납기 ${o.due || '-'}${o.due_last && o.due_last !== o.due ? ` ~ ${o.due_last}` : ''}${onPos ? '\n누르면 PO 목록' : ''}`}>
            <button type="button" disabled={!onPos} data-ed-pos-open onMouseDown={e => e.stopPropagation()}
              onClick={(e) => { e.stopPropagation(); onPos?.([r], `${r.pn} ${r.hogi || ''} · ${r.part || '미분류'}`) }}
              className={`text-left ${onPos ? 'hover:underline cursor-pointer' : ''}`}>
              <span className="font-mono text-[11px] text-indigo-600">{pos[0]}</span>{pos.length > 1 && <span className="text-[11px] text-slate-400"> 외 {pos.length - 1}</span>}
            </button>
          </td>
        </>)}
        <DueCell r={r} />
        <SiteCell w={siteOfRow(site?.map, r)} setup={!!site?.setup} canSite={canSite} onSite={() => onSite(r.pn, r.hogi)} cls={inGroup ? 'text-[11px] opacity-70' : ''} />
        <td data-no-select className="px-2 py-2">
          <select value={r.status || 'PO접수'} disabled={!canProd} onChange={e => onField(r.id, 'status', e.target.value)} onClick={e => e.stopPropagation()}
            className={`px-1.5 py-0.5 rounded-full text-[11px] font-bold border-0 cursor-pointer focus:outline-none focus:ring-1 focus:ring-indigo-400 ${statusColor[r.status] || 'bg-slate-100 text-slate-500'}`}>
            {statusOpts.map(s => <option key={s} value={s}>{s}</option>)}
          </select>
          <DlvBadge d={dlv?.get(String(r.id))} />
        </td>
        <FrameCell r={r} onField={onField} ro={!canProd} />
        <IssueCell r={r} rules={rules} which="harn" onField={onField} need={need[`${r.id}|harn`]} bom={bomCode(r, 'harn')} onNeed={onNeed} ro={!canProd} />
        <IssueCell r={r} rules={rules} which="elec" onField={onField} need={need[`${r.id}|elec`]} bom={bomCode(r, 'elec')} onNeed={onNeed} ro={!canProd} />
        <QualityCell r={r} rules={rules} onField={onField} ro={!canProd} />
        <td data-no-select className={`px-2 py-2 border-l border-slate-100 ${canProd ? 'cursor-pointer' : ''} text-left max-w-[130px] overflow-hidden text-ellipsis`} onClick={() => { if (canProd) onMissing(r) }}
          title={mp.length ? mp.map(m => `${m.pn || ''} ${m.name || ''} ${m.qty ? '× ' + m.qty : ''}`.trim()).join('\n') : canProd ? '누르면 미불출 자재 입력' : ''}>
          {mp.length
            ? <><span className="px-1.5 py-0.5 rounded-full bg-red-50 text-red-600 text-[11px] font-bold">{mp.length}건</span>
                <span className="ml-1 text-[11px] text-slate-600">{first.pn || first.name}{first.qty ? <span className="text-slate-400"> ×{first.qty}</span> : null}{mp.length > 1 && <span className="text-slate-400"> 외 {mp.length - 1}</span>}</span></>
            : <span className={canProd ? 'text-slate-200 hover:text-red-400' : 'text-slate-200'}>{canProd ? '＋' : '—'}</span>}
        </td>
        <MemoCell r={r} onField={onField} ro={!canProd} />
      </tr>
    )
  }
  return (
    <>
    <div className="flex flex-wrap items-center gap-2 px-2 py-1.5 border-b border-slate-100 bg-white" data-ed-groupbar>
      <span className="inline-flex bg-slate-100 rounded-lg p-0.5">
        {[['hogi', '🗂 호기로 묶기'], ['flat', '파트별 펼침'], ...(kind ? [['kind', '🎨 품목군으로 묶기']] : [])].map(([v, l]) => {
          const cur = kindOn ? 'kind' : grouped ? 'hogi' : 'flat'
          return (
            <button key={v} type="button" data-ed-grouped={v === 'hogi' ? '1' : v === 'flat' ? '0' : undefined} data-kind-view={v === 'kind' ? '1' : undefined}
              onClick={() => { if (v === 'kind') { kind.set(true); return } kind?.set(false); setGrouped(v === 'hogi') }}
              className={`px-2.5 py-1 text-[11px] font-semibold rounded-md ${cur === v ? 'bg-slate-800 text-white' : 'text-slate-500'}`}>{l}</button>
          )
        })}
      </span>
      {kindOn && <span className="text-[11px] text-slate-400">같은 파트(메인 ASSY)끼리 — 왼쪽 색 띠 = 파트 · 묶음 안은 납기 순</span>}
      {grouped && !kindOn && <>
        <button type="button" onClick={() => setAll(true)} data-ed-openall className="px-2 py-1 text-[11px] font-semibold rounded-md border border-slate-200 text-slate-600 hover:bg-slate-50">모두 펼치기</button>
        <button type="button" onClick={() => setAll(false)} data-ed-closeall className="px-2 py-1 text-[11px] font-semibold rounded-md border border-slate-200 text-slate-600 hover:bg-slate-50">모두 접기</button>
        <span className="text-[11px] text-slate-400">호기 {groups.length} · 파트 {ids.length} — 보라 줄을 누르면 파트가 접히고 펼쳐집니다 {mainOf ? '(처음엔 모두 접힘 · 이름 = 메인 ASSY)' : '(납기 14일 안 호기는 펼쳐 둠)'} · 파트를 누르면 편집</span>
      </>}
    </div>
    <table className="pm-lines w-full text-xs whitespace-nowrap">
      <thead>
        <tr className="border-b-2 border-slate-200 bg-slate-50 text-slate-500 text-center">
          <th className="px-1 py-2 w-7">
            <input type="checkbox" checked={ids.length > 0 && ids.every(id => sel.has(id))}
              onChange={e => setSel(e.target.checked ? new Set(ids) : new Set())} />
          </th>
          <th className="px-2 py-2 text-left font-bold" title="구분 = H2D HP · H2D LH 등 (발주서 메모 두 번째 칸)">프로젝트 #호기 / 파트 · 구분</th>
          <th className="px-2 py-2 text-left font-bold" title="수주대장의 진행 중 발주 (같은 프로젝트 · 호기 · 파트)">🧾 발주서</th>
          <th className="px-2 py-2 font-bold text-indigo-600 border-l border-slate-200" title="수주대장 PO 납기(가장 빠른 발주 납기 · 수정 발주서를 따라감) → 발주서 없으면 예전 확정 납기 · 포캐스트. 고칠 수 없음 · 「변경됨」 = 3일 안에 바뀜">📅 납기</th>
          <th className="px-2 py-2 font-bold text-sky-700 border-l border-slate-200" title="현장작업일 — 고객사 방문 로컬작업 (호기 단위 · 영업이 입력)">🏗 현장<br />작업</th>
          <th className="px-2 py-2 font-bold">상태</th>
          <th className="px-2 py-2 font-bold text-amber-600 border-l border-slate-200" title="Frame · 누르면 입고 · ✎ 로 확정일">⚙ 가공물<br />입고</th>
          <th className="px-2 py-2 font-bold text-teal-600 border-l border-slate-200" title="납기 − EUV 35일 · H2D 20일 · 누르면 불출 완료">⚡ 하네스<br />불출</th>
          <th className="px-2 py-2 font-bold text-blue-600" title="납기 − EUV 35일 · H2D 20일 · 누르면 불출 완료">⚡ 전장<br />불출</th>
          <th className="px-2 py-2 font-bold text-rose-600 border-l border-slate-200" title={`납기 − ${rules?.qcDays ?? 4}일 · 누르면 검수 완료`}>✅ 품질</th>
          <th className="px-2 py-2 text-left font-bold text-red-600 border-l border-slate-200">⚠ 미불출</th>
          <th className="px-2 py-2 text-left font-bold border-l border-slate-200">비고</th>
        </tr>
      </thead>
      <tbody>
        {kindOn
          ? kindList.map((r) => (r._grp ? <KindHeadRow key={'k' + r._grp} g={r} cols={ED_COLS} color={kind.color(r._grp)} /> : partRow(r)))
          : grouped
          ? groups.flatMap((g) => [<GroupRow key={'g' + g.key} g={g} mains={mainOf ? mainOf(g.pn, g.hogi) : null} dlv={dlv} site={site} canSite={canSite} onSite={onSite} open={isOpen(g)} onToggle={() => flip(g)} sel={sel} setSel={setSel} statusOpts={statusOpts} statusColor={statusColor} partColor={partColor} orderIdx={orderIdx} orderSetup={orderSetup} onPos={onPos} />,
              ...(isOpen(g) ? g.rows.map((r) => partRow(r, true)) : [])])
          : list.map((r, i) => (r._month ? monthRow(r, i) : partRow(r)))}
        {!ids.length && <EmptyRow cols={ED_COLS} title={emptyAction ? '이 조건의 줄이 없습니다' : '보여줄 줄이 없습니다'} desc={emptyAction?.desc} action={emptyAction?.node} />}
      </tbody>
    </table>
    </>
  )
}

// 🗂 호기 줄 — 파트 칩 · 발주 합계 · 가장 빠른 납기 · 가장 늦은 파트 상태 · 진행 칸 수 (목업 모양)
function GroupRow({ g, mains, dlv, site, canSite, onSite, open, onToggle, sel, setSel, statusOpts, statusColor, partColor, orderIdx, orderSetup, onPos = null }) {
  const rows = g.rows
  const ords = [...new Set(rows.map(r => orderOf(orderIdx, r)).filter(Boolean))]
  const pis = rows.map(r => partnerInfo(r)).filter(Boolean)
  const oPos = [...new Set([...ords.flatMap(o => o.pos || []), ...pis.map(p => p.po)])]
  const all = rows.every(r => sel.has(r.id))
  const live = rows.filter(r => r.status !== '완료')
  const order = (s) => { const i = statusOpts.indexOf(s || 'PO접수'); return i < 0 ? 0 : i }
  const low = live.length ? live.reduce((a, r) => (order(r.status) < order(a) ? r.status || 'PO접수' : a), live[0].status || 'PO접수') : '완료'
  const n = g.first ? dday(g.first) : null
  const cnt = (f) => rows.filter(f).length
  const frame = cnt(r => truthy(r.machine_recv)), harn = cnt(r => truthy(r.harness_recv)), elec = cnt(r => truthy(r.part_issue)), qual = cnt(r => truthy(r.quality_recv))
  const miss = rows.reduce((t, r) => t + (Array.isArray(r.missing_parts) ? r.missing_parts.length : 0), 0)
  const frac = (a, cls) => <span className={a === rows.length ? `${cls} font-bold` : a ? 'text-slate-600 font-semibold' : 'text-slate-300'}>{a}/{rows.length}</span>
  const dot = (s) => { const i = order(s); return s === '완료' ? 'bg-emerald-600' : i >= 5 ? 'bg-emerald-500' : i >= 4 ? 'bg-amber-500' : i >= 3 ? 'bg-indigo-400' : i >= 1 ? 'bg-indigo-200' : 'bg-slate-200' }
  return (
    <tr data-ed-group={g.key} onClick={onToggle} className="border-b border-violet-100 bg-violet-50/50 hover:bg-violet-50 cursor-pointer text-center">
      <td className="px-1 py-2.5" onClick={e => e.stopPropagation()}>
        <input type="checkbox" checked={all} onChange={e => setSel(s => { const x = new Set(s); rows.forEach(r => (e.target.checked ? x.add(r.id) : x.delete(r.id))); return x })} />
      </td>
      <td className="px-2 py-2 text-left whitespace-normal max-w-[270px]">
        {mains?.length > 0 && (
          <div className="whitespace-nowrap" data-ed-main={mains.map(m => m.name).join('+')}
            title={`메인 ASSY — ${mains.map(m => `${m.name} (${m.code} · 발주서 ${m.pos.join(', ')})`).join('\n')}${mains[0].guess ? '\n프로젝트 이름 앞부분만 같아 추정' : ''}`}>
            <span className="inline-block w-3 text-[11px] text-violet-500">{open ? '▼' : '▶'}</span>
            <span className="font-extrabold text-slate-900 text-[13px]">{mains.map(m => m.name).join(' + ')}</span>
            {mains[0].guess && <span className="ml-1 text-[11px] font-bold text-amber-600">추정</span>}
          </div>
        )}
        <div className={`whitespace-nowrap ${mains?.length ? 'pl-3' : ''}`}>{!mains?.length && <span className="inline-block w-3 text-[11px] text-violet-500">{open ? '▼' : '▶'}</span>}
        <span className={mains?.length ? 'text-[11px] text-slate-600' : 'font-bold text-slate-800'}>{g.pn}</span>
        <span className="ml-1.5 px-2 py-0.5 rounded-full bg-violet-100 text-violet-700 font-extrabold font-mono text-[11px]">{g.hogi || '-'}</span></div>
        <div className="mt-0.5 pl-3 flex flex-wrap gap-y-0.5">{rows.map((r, i) => { const p = !r.part && partnerInfo(r); return p ? <span key={i} className="mr-1"><PartnerChip p={p} /></span> : <span key={i} className={`mr-1 whitespace-nowrap px-1.5 py-0.5 rounded text-[11px] font-bold ${r.part ? partColor(r.part) : 'bg-slate-100 text-slate-400'}`}>{r.part || '미분류'}</span> })}</div>
      </td>
      <td className="px-2 py-2.5 text-left" title={oPos.length ? `발주서 ${oPos.join(', ')}` : '수주대장에 진행 중인 발주가 없습니다'}>
        {(orderSetup || pis.length) && oPos.length
          ? (onPos
            ? <button type="button" data-ed-pos-open onClick={(e) => { e.stopPropagation(); onPos(rows, `${g.pn} ${g.hogi || '-'}`) }} className="text-[11px] font-bold text-indigo-600 hover:underline">발주 {oPos.length}건 ▾</button>
            : <span className="text-[11px] font-bold text-slate-700">발주 {oPos.length}건</span>)
          : <span className="text-[11px] text-slate-300">{orderSetup ? '발주 없음' : '—'}</span>}
      </td>
      <td className="px-2 py-2.5 border-l border-violet-100 whitespace-nowrap" title="가장 빠른 파트 납기">
        {g.first ? <span className={n != null && n < 0 ? 'text-red-600 font-bold' : n != null && n <= 7 ? 'text-orange-600 font-bold' : 'text-slate-700'}>{md(g.first)}{n != null && n >= 0 && <span className="ml-1 text-[11px] font-bold">{n === 0 ? 'D-Day' : `D-${n}`}</span>}</span> : <span className="text-slate-300">—</span>}
        {(() => { const ch = rows.filter(r => recentDueChange(r)); return ch.length ? <ChangedBadge block hist={ch.flatMap(r => dueHistory(r).map(c => ({ ...c, src: `${r.part || '미분류'} · ${c.src}` })))} /> : null })()}
      </td>
      <SiteCell w={siteOfRow(site?.map, rows[0])} setup={!!site?.setup} canSite={canSite} onSite={() => onSite(g.pn, g.hogi)} cls="border-violet-100 font-bold" />
      <td className="px-2 py-2.5 whitespace-normal" title="가장 늦은 파트 기준 · 칸 하나 = 파트 하나">
        <span className="inline-flex gap-0.5 align-middle mr-1">{rows.map((r, i) => <span key={i} className={`w-2 h-2 rounded-sm ${dot(r.status)}`} title={`${r.part || '-'} ${r.status || 'PO접수'}`} />)}</span>
        <span className={`px-1.5 py-0.5 rounded-full text-[11px] font-bold ${statusColor[low] || 'bg-slate-100 text-slate-500'}`}>{low}</span>
        {(() => { const ds = rows.map(r => dlv?.get(String(r.id))).filter(d => d && d.n_lines); if (!ds.length) return null
          const sum = { n_lines: ds.reduce((a, d) => a + d.n_lines, 0), n_done: ds.reduce((a, d) => a + d.n_done, 0), n_part: ds.reduce((a, d) => a + (d.n_part || 0), 0), pos: [...new Set(ds.flatMap(d => d.pos || []))], last_at: ds.map(d => d.last_at).filter(Boolean).sort().pop() || null }
          return <DlvBadge d={sum} /> })()}
      </td>
      <td className="px-2 py-2.5 border-l border-violet-100 text-[11px]" title="가공물(Frame) 입고">{frac(frame, 'text-amber-600')}</td>
      <td className="px-2 py-2.5 border-l border-violet-100 text-[11px]" title="하네스 불출">{frac(harn, 'text-teal-600')}</td>
      <td className="px-2 py-2.5 text-[11px]" title="전장 불출">{frac(elec, 'text-blue-600')}</td>
      <td className="px-2 py-2.5 border-l border-violet-100 text-[11px]" title="품질">{frac(qual, 'text-rose-600')}</td>
      <td className="px-2 py-2.5 border-l border-violet-100 text-left">
        {miss ? <span className="px-1.5 py-0.5 rounded-full bg-red-50 text-red-600 text-[11px] font-bold">미불출 {miss}건</span> : <span className="text-slate-200">—</span>}
      </td>
      <td className="px-2 py-2.5 border-l border-violet-100" />
    </tr>
  )
}

// ── 미불출 자재 창 ────────────────────────────────────────────────────
//   불출했지만 빠진 자재를 적어 둔다. 품번을 넣으면 품명 · 제조사를 채운다.
export function MissingModal({ row, onClose, onSave, saving }) {
  const [list, setList] = useState(() => (Array.isArray(row.missing_parts) ? row.missing_parts.map(m => ({ ...m })) : []))
  const set = (i, p) => setList(l => l.map((m, k) => (k === i ? { ...m, ...p } : m)))
  async function lookup(i, v) {
    const t = String(v || '').trim()
    if (!t) return
    const up = t.toUpperCase()
    const codes = up.startsWith('ED-') || up.startsWith('AX-') ? [t] : [`ED-${t}`, t, `AX-${t}`]
    const { data } = await supabase.from('items').select('std_code,name,manufacturer,manufacturer_code').in('std_code', codes).limit(3)
    const it = (data || []).sort((a, b) => codes.indexOf(a.std_code) - codes.indexOf(b.std_code))[0]
    if (!it) return
    set(i, { pn: it.std_code.replace(/^(ED|AX)-/, ''), name: it.name || '', maker: it.manufacturer || '', makerPn: it.manufacturer_code || '' })
  }
  return (
    <div className="fixed inset-0 z-50 bg-black/30 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-2xl max-h-[88vh] flex flex-col" onClick={e => e.stopPropagation()}>
        <div className="px-5 py-3 border-b border-slate-100 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-bold text-slate-800">⚠ 미불출 자재</h3>
            <p className="text-[11px] text-slate-400">{row.pn} · {row.hogi} · {row.part}{row.part2 ? ` / ${row.part2}` : ''}</p>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-600">✕</button>
        </div>
        <div className="p-4 overflow-y-auto space-y-1.5">
          {list.length > 0 && (
            <div className="grid grid-cols-[130px_1fr_110px_60px_120px_20px] gap-1.5 text-[11px] font-semibold text-slate-400 px-0.5">
              <span>품번</span><span>품명</span><span>제조사</span><span className="text-right">수량</span><span>입고 예정</span><span />
            </div>
          )}
          {list.map((m, i) => (
            <div key={i} className="grid grid-cols-[130px_1fr_110px_60px_120px_20px] gap-1.5 items-center">
              <input value={m.pn || ''} onChange={e => set(i, { pn: e.target.value })} onBlur={e => lookup(i, e.target.value)} placeholder="품번"
                className="px-2 py-1 text-xs font-mono border border-slate-200 rounded" />
              <input value={m.name || ''} onChange={e => set(i, { name: e.target.value })} placeholder="품명 (자동 조회)"
                className="min-w-0 px-2 py-1 text-xs border border-slate-200 rounded" />
              <input value={m.maker || ''} onChange={e => set(i, { maker: e.target.value })} placeholder="제조사"
                className="min-w-0 px-2 py-1 text-[11px] border border-slate-200 rounded" />
              <input value={m.qty || ''} type="number" onChange={e => set(i, { qty: e.target.value })} placeholder="수량"
                className="px-2 py-1 text-xs text-right font-bold border border-slate-200 rounded" />
              <input value={m.date || ''} type="date" onChange={e => set(i, { date: e.target.value })}
                className="px-1.5 py-1 text-[11px] border border-slate-200 rounded" />
              <button onClick={() => setList(l => l.filter((_, k) => k !== i))} className="text-slate-300 hover:text-rose-500 text-sm">✕</button>
            </div>
          ))}
          {!list.length && <p className="text-xs text-slate-400 py-4 text-center">빠진 자재가 없습니다 — ＋ 로 추가하세요</p>}
          <button onClick={() => setList(l => [...l, { pn: '', name: '', maker: '', makerPn: '', qty: '', date: '' }])}
            className="mt-1 px-2.5 py-1 text-[11px] font-bold rounded border border-rose-300 text-rose-600 bg-white hover:bg-rose-50">＋ 추가</button>
        </div>
        <div className="px-5 py-3 border-t border-slate-100 flex justify-end gap-2">
          <button onClick={onClose} className="px-4 py-2 text-sm rounded-lg border border-slate-200 text-slate-500">취소</button>
          <button disabled={saving} onClick={() => onSave(list.filter(m => String(m.pn || '').trim() || String(m.name || '').trim()))}
            className="px-4 py-2 text-sm font-bold rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-40">{saving ? <span className="inline-flex items-center gap-1.5"><Spin />저장 중…</span> : '저장'}</button>
        </div>
      </div>
    </div>
  )
}

// ── 불출 · 검수 기준 창 (v4.118.5) ─────────────────────────────────────
//   ① 납기보다 며칠 먼저 하네스 · 전장 불출하나 (구분별)  ② 품질 검수 = 납기 − N일
//   예전 「포캐스트 품번 → 구분」 · 「BOM 연결」 칸은 뺌 (포캐스트 · 소요량 표시를 안 쓰므로). 저장된 값은 그대로 둔다
export function RulesModal({ rules, onClose, onSave, saving, defaults, extraKinds = [] }) {
  // EUV · H2D 세 갈래 + 생산관리에 있는 다른 구분(MFM · BDM · SIC …) + 예전에 정해 둔 것
  const kindsAll = [...KINDS, ...[...new Set([...extraKinds, ...Object.keys(rules.days || {})])].filter(k => !KINDS.includes(k)).sort()]
  const [qcDays, setQcDays] = useState(() => rules.qcDays ?? 4)
  const [days, setDays] = useState(() => {
    const w = JSON.parse(JSON.stringify(rules.days || {}))
    for (const k of kindsAll) w[k] = { harn: w[k]?.harn ?? '', elec: w[k]?.elec ?? '' }
    return w
  })
  const setD = (k, w, v) => setDays(s => ({ ...s, [k]: { ...s[k], [w]: v === '' ? '' : Math.max(0, Math.min(180, Number(v))) } }))
  const save = () => {
    const out = {}
    const v = (x) => (x === '' || x === null || x === undefined ? null : Number(x) || 0)
    for (const k of KINDS) out[k] = { harn: Number(days[k]?.harn) || 0, elec: Number(days[k]?.elec) || 0 }
    for (const k of kindsAll.slice(KINDS.length)) {
      const h = v(days[k]?.harn), e = v(days[k]?.elec)
      if (h !== null || e !== null) out[k] = { harn: h, elec: e }
    }
    // 포캐스트 품번 구분(map) · BOM 연결(bom) 은 화면에서 뺐지만 저장된 값은 그대로 넘긴다
    onSave({ days: out, qcDays: qcDays === '' ? 4 : Number(qcDays), map: rules.map, bom: rules.bom })
  }
  return (
    <div className="fixed inset-0 z-50 bg-black/30 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-lg max-h-[90vh] flex flex-col" onClick={e => e.stopPropagation()} data-rules-modal>
        <div className="px-5 py-3 border-b border-slate-100 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-bold text-slate-800">⚙ 불출 · 검수 기준</h3>
            <p className="text-[11px] text-slate-400">납기에서 며칠 앞을 불출 · 검수 예정일로 볼지 정합니다. 표의 불출 · 품질 칸에 그 날짜가 나옵니다.</p>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-600">✕</button>
        </div>
        <div className="p-5 overflow-y-auto space-y-4 text-xs">
          <section>
            <p className="font-bold text-slate-700 mb-1">① 불출 예정일 = 납기 − N일</p>
            <table className="w-full border border-slate-200 rounded-lg overflow-hidden">
              <thead className="bg-slate-50 text-slate-500"><tr>
                <th className="px-3 py-1.5 text-left">구분</th><th className="px-3 py-1.5">하네스 (일 전)</th><th className="px-3 py-1.5">전장 (일 전)</th>
              </tr></thead>
              <tbody>
                {kindsAll.map(k => (
                  <tr key={k} className={`border-t border-slate-100 ${k === kindsAll[KINDS.length] ? 'border-t-2 border-t-slate-200' : ''}`}>
                    <td className="px-3 py-1.5 font-bold text-slate-700">{KIND_LABEL[k] || k}</td>
                    {['harn', 'elec'].map(w => (
                      <td key={w} className="px-3 py-1.5 text-center">
                        <input type="number" min="0" max="180" value={days[k]?.[w] ?? ''} placeholder={KINDS.includes(k) ? '' : '미설정'}
                          onChange={e => setD(k, w, e.target.value)}
                          className={`w-16 px-2 py-1 text-center border rounded focus:outline-none focus:ring-1 focus:ring-indigo-400 ${days[k]?.[w] === '' ? 'border-orange-300' : 'border-slate-200'}`} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-1 text-[11px] text-slate-400">납기 = 수주대장 발주 납기 (발주가 없으면 예전 확정 납기 · 포캐스트). H2D-LH · H2D-HPD 는 H2D 의 하위 구분입니다.
              MFM · BDM · SIC 등은 <b className="text-orange-600">비워 두면</b> 불출 예정일을 계산하지 않습니다.</p>
          </section>
          <section>
            <p className="flex items-center gap-2 font-bold text-slate-700">② 품질 검수 예정일 = 납기 −
              <input type="number" min="0" max="60" value={qcDays} onChange={e => setQcDays(e.target.value === '' ? '' : Math.max(0, Math.min(60, Number(e.target.value))))} data-qc-days
                className="w-14 px-2 py-1 text-center border border-slate-200 rounded focus:outline-none focus:ring-1 focus:ring-indigo-400" /> 일 <span className="font-normal text-slate-400">(모든 구분)</span></p>
          </section>
        </div>
        <div className="px-5 py-3 border-t border-slate-100 flex items-center gap-2">
          <button onClick={() => { setDays(d => ({ ...d, ...JSON.parse(JSON.stringify(defaults.days)) })); setQcDays(defaults.qcDays ?? 4) }} className="px-3 py-2 text-xs rounded-lg text-slate-400 hover:text-slate-600">기본값 (EUV 35 · H2D 20 · 품질 4)</button>
          <button onClick={onClose} className="ml-auto px-4 py-2 text-sm rounded-lg border border-slate-200 text-slate-500">취소</button>
          <button disabled={saving} onClick={save}
            className="px-4 py-2 text-sm font-bold rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-40">{saving ? <span className="inline-flex items-center gap-1.5"><Spin />저장 중…</span> : '저장'}</button>
        </div>
      </div>
    </div>
  )
}

// ── ⚙ 메인 ASSY 대응표 창 (v4.294.0 · 요청서 1번) ─────────────────────────
//   호기에 묶인 발주 중 이 품번이 있으면 그 이름으로 호기 한 줄을 보여 준다. 순서 = 여러 개 걸렸을 때 앞에 오는 것.
//   canEdit=false 면 보기만 (구매자재 · 관리자만 고침 — 요청서 6번)
// ── 🧾 PO 목록 창 (v4.297.0 · 12/4 후속 요청 2-3) ──────────────────────
//   「발주 n건」 · 「○○○ 외 n」을 누르면 — 파트마다 걸린 PO: PO번호 · 품목 수(납품 끝/전체) · 메인 ASSY · 판정 근거 · 납기
//   걸린 PO = 그 PO 에 메인 ASSY 품번이 들어 있는 것만 (메인 ASSY 없는 발주는 생산관리에 안 걸림)
//   rows = 파트 줄들 · poList = pm_ed_po_list (prod_id → 목록) · 없으면(SQL 전) 진행 중 발주번호만
export function EdPoModal({ title, rows = [], poList = null, orderIdx = null, mains = null, state = 'ok', err = '', onClose }) {
  const nameOf = (code) => (mains || []).find((m) => m.code === code)?.name || null
  const parts = rows.map((r) => {
    const list = poList?.get(String(r.id))
    const open = orderOf(orderIdx, r)?.pos || []
    return { r, list: list || null, open }
  })
  const total = new Set(parts.flatMap((p) => (p.list ? p.list.map((x) => x.po) : p.open))).size
  return (
    <div className="fixed inset-0 z-50 bg-black/30 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-3xl max-h-[90vh] flex flex-col" onClick={e => e.stopPropagation()} data-ed-pos-modal>
        <div className="px-5 py-3 border-b border-slate-100 flex items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-800">🧾 걸린 발주 — {title}</h3>
            <p className="text-[11px] text-slate-400">메인 ASSY 품번이 든 수주대장 발주만 생산관리에 걸립니다 (납품 끝난 PO 포함 · 취소 뺌). 단품 ASSY · 하네스 단독 PO 는 자재요청 → 제조지시로 따로 처리합니다.</p>
          </div>
          <button onClick={onClose} aria-label="닫기" className="text-slate-400 hover:text-slate-600">✕</button>
        </div>
        <div className="p-4 overflow-y-auto">
          {state === 'loading' && <p className="mb-2 text-[11px] text-slate-500 inline-flex items-center gap-1.5"><Spin />PO 목록 불러오는 중… (그동안 진행 중 발주번호만)</p>}
          {state === 'err' && <p className="mb-2 text-[11px] font-bold text-red-600">PO 목록을 읽지 못했습니다 — {err} (진행 중 발주번호만 보입니다 · 닫고 다시 눌러 보세요)</p>}
          {state === 'nosql' && <p className="mb-2 text-[11px] font-bold text-amber-600">Edwards메인ASSY기준_반영_261204.sql 실행 전 — 진행 중 발주번호만 보입니다</p>}
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-slate-500"><tr>
              <th className="px-2 py-1.5 text-left">파트</th><th className="px-2 py-1.5 text-left">PO 번호</th>
              <th className="px-2 py-1.5 text-right" title="납품 끝 / 품목 줄 수">품목</th><th className="px-2 py-1.5 text-left">메인 ASSY</th>
              <th className="px-2 py-1.5 text-left">판정 근거</th><th className="px-2 py-1.5 text-left">납기</th>
            </tr></thead>
            <tbody>
              {parts.flatMap(({ r, list, open }) => {
                const items = list || open.map((po) => ({ po }))
                if (!items.length) return [<tr key={r.id} className="border-t border-slate-100"><td className="px-2 py-1.5 font-bold">{r.part || '미분류'}</td><td colSpan={5} className="px-2 py-1.5 text-slate-400">걸린 발주 없음</td></tr>]
                return items.map((x, i) => (
                  <tr key={r.id + x.po} className="border-t border-slate-100" data-ed-pos-row>
                    <td className="px-2 py-1.5 font-bold text-slate-700">{i === 0 ? (r.part || '미분류') : ''}</td>
                    <td className="px-2 py-1.5 font-mono text-indigo-600">{x.po}</td>
                    <td className="px-2 py-1.5 text-right tabular-nums">{x.n != null ? <span className={x.done >= x.n ? 'text-emerald-600 font-bold' : 'text-slate-600'}>{x.done}/{x.n}</span> : '—'}</td>
                    <td className="px-2 py-1.5">{x.code ? <><b>{nameOf(x.code) || x.part}</b> <span className="font-mono text-[11px] text-slate-400">{x.code}</span></> : '—'}</td>
                    <td className="px-2 py-1.5 text-slate-500">{x.code ? `메인 ASSY 품번 ${x.code} 이 든 PO` : '—'}</td>
                    <td className="px-2 py-1.5 whitespace-nowrap text-slate-600">{x.due ? `${String(x.due).slice(5)}${x.dueLast && x.dueLast !== x.due ? ` ~ ${String(x.dueLast).slice(5)}` : ''}` : '—'}</td>
                  </tr>
                ))
              })}
            </tbody>
          </table>
          <p className="mt-2 text-[11px] text-slate-400">PO {total}건 · 품목 = 납품 끝난 줄 / 그 PO 의 품목 줄</p>
        </div>
        <div className="px-5 py-3 border-t border-slate-100 flex justify-end">
          <button onClick={onClose} className="px-4 py-2 text-sm rounded-lg border border-slate-200 text-slate-500">닫기</button>
        </div>
      </div>
    </div>
  )
}

export function MainAssyModal({ list, saved, seed = [], use = {}, canEdit, saving, onClose, onSave }) {
  const [rows, setRows] = useState(() => (saved ? list : seed).map(x => ({ ...x })))
  const set = (i, p) => setRows(l => l.map((x, k) => (k === i ? { ...x, ...p } : x)))
  const move = (i, d) => setRows(l => { const j = i + d; if (j < 0 || j >= l.length) return l; const n = [...l];[n[i], n[j]] = [n[j], n[i]]; return n })
  const codeOf = (c) => String(c || '').trim().toUpperCase().replace(/^ED-/, '')
  const dup = new Set(rows.map(r => codeOf(r.code)).filter((c, i, a) => c && a.indexOf(c) !== i))
  return (
    <div className="fixed inset-0 z-50 bg-black/30 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-2xl max-h-[90vh] flex flex-col" onClick={e => e.stopPropagation()} data-main-assy-modal>
        <div className="px-5 py-3 border-b border-slate-100 flex items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-800">⚙ 메인 ASSY 대응표</h3>
            <p className="text-[11px] text-slate-400">호기에 묶인 수주대장 발주 중 이 품번이 있으면 그 이름으로 호기 한 줄을 보여 줍니다. 여러 개면 위에 있는 것부터 「+」로 잇습니다.{canEdit ? '' : ' (고치기는 구매자재 · 관리자)'}</p>
            {!saved && <p className="mt-1 text-[11px] font-bold text-amber-600">아직 저장된 대응표가 없습니다 — 요청서(12/3)의 값을 채워 두었습니다. 저장해야 표에 나옵니다.</p>}
          </div>
          <button onClick={onClose} aria-label="닫기" className="text-slate-400 hover:text-slate-600">✕</button>
        </div>
        <div className="p-4 overflow-y-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-slate-500"><tr>
              <th className="px-2 py-1.5 text-left w-[26%]">메인 ASSY 품번</th><th className="px-2 py-1.5 text-left w-[24%]">표시 이름</th>
              <th className="px-2 py-1.5 text-left w-[22%]" title="생산관리 줄의 파트 — 비우면 표시 이름과 같게">파트</th>
              <th className="px-2 py-1.5" title="수주대장에서 이 품번이 걸린 호기 수 (취소 줄 뺌)">지금 쓰는 호기</th><th className="px-2 py-1.5 w-20" />
            </tr></thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i} className="border-t border-slate-100">
                  <td className="px-2 py-1"><input value={r.code || ''} disabled={!canEdit} onChange={e => set(i, { code: e.target.value })} placeholder="예: NKB943073"
                    className={`w-full px-2 py-1 font-mono border rounded ${dup.has(codeOf(r.code)) ? 'border-red-400' : 'border-slate-200'}`} /></td>
                  <td className="px-2 py-1"><input value={r.name || ''} disabled={!canEdit} onChange={e => set(i, { name: e.target.value })} placeholder="예: NKB943,973"
                    className="w-full px-2 py-1 border border-slate-200 rounded" /></td>
                  <td className="px-2 py-1"><input value={r.part || ''} disabled={!canEdit} onChange={e => set(i, { part: e.target.value })} placeholder={r.name || '이름과 같게'} data-main-part
                    className="w-full px-2 py-1 border border-slate-200 rounded" /></td>
                  <td className="px-2 py-1 text-center text-slate-600">{saved ? (use[codeOf(r.code)] || 0) : <span className="text-slate-300" title="저장한 뒤에 셉니다">—</span>}</td>
                  <td className="px-2 py-1 text-right whitespace-nowrap">{canEdit && <>
                    <button type="button" onClick={() => move(i, -1)} title="위로" className="px-1 text-slate-400 hover:text-indigo-600">▲</button>
                    <button type="button" onClick={() => move(i, 1)} title="아래로" className="px-1 text-slate-400 hover:text-indigo-600">▼</button>
                    <button type="button" onClick={() => setRows(l => l.filter((_, k) => k !== i))} title="줄 지우기" className="px-1 text-slate-300 hover:text-rose-500">✕</button>
                  </>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {dup.size > 0 && <p className="mt-1 text-[11px] text-red-600">같은 품번이 두 번 있습니다 — 위의 것만 씁니다</p>}
          {canEdit && <button type="button" onClick={() => setRows(l => [...l, { code: '', name: '', part: '' }])}
            className="mt-2 px-2.5 py-1 text-[11px] font-bold rounded border border-dashed border-slate-300 text-slate-500 hover:bg-slate-50">＋ 줄 추가</button>}
          <p className="mt-2 text-[11px] text-slate-400">품번은 「ED-」를 붙여도 · 빼도 됩니다. 호기는 수주대장 줄 메모의 「PROJECT 이름 #호기」로 찾습니다.</p>
          <p className="mt-1 text-[11px] text-slate-400">파트 — 이 메인 ASSY 가 든 발주는 생산관리에서 이 파트 줄로 잡힙니다. 메인 ASSY 가 없는 발주(단품 ASSY · 하네스 단독 PO)는 생산관리에 줄을 만들지 않습니다. 이미 있는 줄의 파트는 따라 바뀌지 않으니, 파트를 바꿀 때는 미리 알려 주세요.</p>
        </div>
        <div className="px-5 py-3 border-t border-slate-100 flex justify-end gap-2">
          <button onClick={onClose} className="px-4 py-2 text-sm rounded-lg border border-slate-200 text-slate-500">{canEdit ? '취소' : '닫기'}</button>
          {canEdit && <button disabled={saving} onClick={() => onSave(rows)} data-main-assy-save
            className="px-4 py-2 text-sm font-bold rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-40">{saving ? <span className="inline-flex items-center gap-1.5"><Spin />저장 중…</span> : '저장'}</button>}
        </div>
      </div>
    </div>
  )
}

// ── 🏗 현장작업일 창 (v4.296.0 · 요청서 3번) ─────────────────────────────
//   호기 단위 시작일 · 종료일. 비워도 됨 · 경고 없음 · 거꾸로 넣으면 저장할 때 바로잡음. 이력은 DB 가 남김
export function SiteWorkModal({ pn, hogi, w, saving, onClose, onSave }) {
  const [a, setA] = useState(() => (w?.start_date ? String(w.start_date).slice(0, 10) : ''))
  const [b, setB] = useState(() => (w?.end_date ? String(w.end_date).slice(0, 10) : ''))
  const hist = Array.isArray(w?.hist) ? [...w.hist].reverse() : []
  const t = (x) => (x?.from_s || x?.from_e ? siteText({ start_date: x.from_s, end_date: x.from_e }) : '없음')
  const u = (x) => (x?.to_s || x?.to_e ? siteText({ start_date: x.to_s, end_date: x.to_e }) : '비움')
  return (
    <div className="fixed inset-0 z-50 bg-black/30 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-md max-h-[90vh] flex flex-col" onClick={e => e.stopPropagation()} data-site-modal>
        <div className="px-5 py-3 border-b border-slate-100 flex items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-800">🏗 현장작업일</h3>
            <p className="text-[11px] text-slate-400">{pn} <b className="font-mono text-indigo-600">{hogi || '-'}</b> — 고객사 방문 로컬작업 (이 호기의 모든 파트에 같이 보입니다)</p>
          </div>
          <button onClick={onClose} aria-label="닫기" className="text-slate-400 hover:text-slate-600">✕</button>
        </div>
        <div className="p-5 space-y-3 overflow-y-auto">
          <div className="rounded-lg bg-[#f9fafc] p-3 grid grid-cols-2 gap-3">
            <label className="block"><span className="text-[11px] font-bold text-slate-600 block mb-1">시작일</span>
              <input type="date" value={a} onChange={e => setA(e.target.value)} data-site-start className="w-full px-2 py-1.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-indigo-400" /></label>
            <label className="block"><span className="text-[11px] font-bold text-slate-600 block mb-1">종료일</span>
              <input type="date" value={b} min={a || undefined} onChange={e => setB(e.target.value)} data-site-end className="w-full px-2 py-1.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-indigo-400" /></label>
            <p className="col-span-2 text-[11px] text-slate-400">비워 두어도 됩니다. 하루짜리는 시작일만 넣거나 같은 날을 두 번 넣으세요. 고객사 협의로 바뀌면 다시 고치면 되고, 바뀐 이력은 아래에 남습니다.</p>
          </div>
          <div>
            <p className="text-[11px] font-bold text-slate-500 mb-1">바뀐 이력 {hist.length ? `${hist.length}건` : ''}</p>
            {hist.length ? (
              <ul className="text-[11px] text-slate-600 space-y-0.5 max-h-40 overflow-y-auto" data-site-hist>
                {hist.map((x, i) => <li key={i}><span className="text-slate-400">{x.at ? new Date(x.at).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '-'}</span> · {t(x)} → <b>{u(x)}</b> <span className="text-slate-400">· {x.by || '-'}</span></li>)}
              </ul>
            ) : <p className="text-[11px] text-slate-300">아직 없습니다</p>}
          </div>
        </div>
        <div className="px-5 py-3 border-t border-slate-100 flex items-center gap-2">
          {(w?.start_date || w?.end_date) && <button type="button" onClick={() => onSave({ start: null, end: null })} disabled={saving} data-site-clear
            className="px-3 py-2 text-xs rounded-lg text-slate-400 hover:text-rose-600 disabled:opacity-40">날짜 비우기</button>}
          <button onClick={onClose} className="ml-auto px-4 py-2 text-sm rounded-lg border border-slate-200 text-slate-500">취소</button>
          <button disabled={saving} onClick={() => onSave({ start: a || null, end: b || null })} data-site-save
            className="px-4 py-2 text-sm font-bold rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-40">{saving ? <span className="inline-flex items-center gap-1.5"><Spin />저장 중…</span> : '저장'}</button>
        </div>
      </div>
    </div>
  )
}

// ── 🏭 현장용 보기 저장 · 정리 창 (v4.296.0 · 요청서 5번) ─────────────────
//   add = 지금 조건(새로 저장할 때) · 보기 = 이름 · 파트 칩 · 발주서. ⭐ 기본 = 처음 열 때 (각자 고른 칩이 있으면 그것)
export function ViewsModal({ views, add = null, saving, onClose, onSave }) {
  const [list, setList] = useState(() => [...(views?.list || []).map(v => ({ ...v })), ...(add ? [{ ...add, name: '' }] : [])])
  const [def, setDef] = useState(() => views?.def || null)
  const set = (i, p) => setList(l => l.map((x, k) => (k === i ? { ...x, ...p } : x)))
  const names = list.map(v => v.name.trim())
  const bad = names.some((n, i) => !n || names.indexOf(n) !== i)
  return (
    <div className="fixed inset-0 z-50 bg-black/30 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-lg max-h-[90vh] flex flex-col" onClick={e => e.stopPropagation()} data-views-modal>
        <div className="px-5 py-3 border-b border-slate-100 flex items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-800">🏭 현장용 보기</h3>
            <p className="text-[11px] text-slate-400">자주 쓰는 파트 · 발주서 조건에 이름을 붙여 둡니다. 모두 같이 쓰고, ⭐ 기본은 처음 열 때 걸립니다 (각자 마지막에 고른 칩이 있으면 그것이 먼저).</p>
          </div>
          <button onClick={onClose} aria-label="닫기" className="text-slate-400 hover:text-slate-600">✕</button>
        </div>
        <div className="p-4 overflow-y-auto space-y-1.5">
          {list.map((v, i) => (
            <div key={i} className="flex items-center gap-2" data-views-row>
              <button type="button" onClick={() => setDef(d => (d === v.name ? null : v.name))} title="⭐ 기본 보기" className={`text-base ${def && def === v.name ? '' : 'grayscale opacity-30 hover:opacity-70'}`}>⭐</button>
              <input value={v.name} autoFocus={add && i === list.length - 1} maxLength={20} onChange={e => { const old = v.name; set(i, { name: e.target.value }); if (def === old) setDef(e.target.value) }} placeholder="이름 (예: 제조 H2D)"
                className={`w-40 px-2 py-1 text-xs border rounded ${!v.name.trim() || names.indexOf(v.name.trim()) !== i ? 'border-red-300' : 'border-slate-200'}`} data-views-name />
              <span className="flex-1 min-w-0 truncate text-[11px] text-slate-500" title={viewText(v)}>{viewText(v)}</span>
              <button type="button" onClick={() => { if (def === v.name) setDef(null); setList(l => l.filter((_, k) => k !== i)) }} title="지우기" className="px-1 text-slate-300 hover:text-rose-500">✕</button>
            </div>
          ))}
          {!list.length && <p className="text-xs text-slate-400 py-3 text-center">저장된 보기가 없습니다</p>}
          {bad && <p className="text-[11px] text-red-600">이름을 넣고, 같은 이름이 두 번 없게 해 주세요</p>}
        </div>
        <div className="px-5 py-3 border-t border-slate-100 flex justify-end gap-2">
          <button onClick={onClose} className="px-4 py-2 text-sm rounded-lg border border-slate-200 text-slate-500">취소</button>
          <button disabled={saving || bad} onClick={() => onSave({ list: list.map(v => ({ ...v, name: v.name.trim() })), def: def ? def.trim() : null })} data-views-save
            className="px-4 py-2 text-sm font-bold rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-40">{saving ? <span className="inline-flex items-center gap-1.5"><Spin />저장 중…</span> : '저장'}</button>
        </div>
      </div>
    </div>
  )
}
