import ItemLink from '../../components/ItemLink'
import { useState, useMemo, Fragment } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import * as XLSX from 'xlsx'
import { supabase } from '../../lib/supabase'
import { fetchAll } from '../../lib/paginate'
import { useCustomers } from '../../hooks/useCustomers'
import { useVisibleRows, MoreRows } from '../../hooks/useVisibleRows'
import { todayISO, ymdKST } from '../../lib/utils'
import { useFillHeight } from '../../hooks/useFillHeight'
import { useCompact } from '../../hooks/useCompact'
import { SkeletonRows } from '../../components/ux/Skeleton'
import PageHead from '../../components/PageHead'
import { KpiCard, KpiRow } from '../../components/ui/Kpi'
import { EmptyRow, ErrorRow } from '../../components/ui/EmptyState'
import { BTN } from '../../lib/uiText'
import { fetchIssueAssys, assyKey } from '../../lib/issueAssy'
import { useRemember } from '../../hooks/useRemember'
import PeriodChips from '../../components/ux/PeriodChips'
import { useConfirm } from '../../components/ux/ConfirmDialog'
import { useCanEdit } from '../../hooks/useProfile'
import { undoMoves } from '../../lib/undoMove'
import { refreshProcurement } from '../../lib/refresh'
import { toastSuccess, toastError } from '../../lib/toast'

// 출고 현황 — ASSY 출고 · 다품목 출고 · 자재요청 불출 · 실사 조정을 한 곳에서 본다.
//   (예전엔 ASSY 출고 화면의 탭이었다. 다른 경로 출고도 다 나오므로 따로 뺐다)

function monthAgoStr() {
  const d = new Date(); d.setMonth(d.getMonth()-1); return ymdKST(d)
}

// 출고가 어느 경로로 나갔는지 — DB 함수마다 비고 앞머리가 정해져 있다
//   자재요청 불출: 「자재요청 MR-…」 · 다품목 출고: 「출고작업…」 · 실사: 「실사 조정…」 · 나머지 = ASSY 출고
export const OUT_KINDS = ['ASSY 출고', '다품목 출고', '자재요청', '실사 조정']
export function outKindOf(memo) {
  const m = String(memo || '')
  if (m.startsWith('자재요청')) return '자재요청'
  if (m.startsWith('출고작업')) return '다품목 출고'
  if (m.startsWith('실사 조정')) return '실사 조정'
  return 'ASSY 출고'
}
// 기준코드 앞자리 → 고객사 코드 (AX-… → ax, CS-… → csk)
const custCodeOf = (std) => {
  const p = (/^([A-Za-z]+)-/.exec(String(std || '')) || [])[1]
  if (!p) return null
  return p.toUpperCase() === 'CS' ? 'csk' : p.toLowerCase()
}

// 출고 현황 — 기간 안의 출고를 끝까지 받는다.
//   · 고객사·프로젝트·처리자는 출고할 때 줄마다 저장된다 (customer_id · project_id · processed_by)
//   · 칸이 빈 예전 기록: 고객사 PO 가 있으면 PO 에서, 그래도 없으면 기준코드 앞자리로 「추정」
//   · 비고는 DB 에 memo 칸으로 저장된다 (note 칸이 아니다)
export async function fetchOutboundHistory({ from, to, customerId }) {
  const rows = await fetchAll(() => supabase.from('stock_movements')
    .select('*, items(std_code,name,unit,manufacturer,manufacturer_code), purchase_orders(po_number,customer_id,project_id,customers(name,code),projects(code,name))')
    .eq('movement_type','출고')
    .gte('movement_date', from)
    .lte('movement_date', to)
    .order('movement_date', { ascending: false }).order('id'))

  // 고객사 PO 없이 저장된 프로젝트는 이름을 따로 찾아 온다
  const projIds = [...new Set(rows.map(r => r.project_id).filter(Boolean))]
  const projOf = {}
  for (let i = 0; i < projIds.length; i += 100) {
    const { data, error } = await supabase.from('projects').select('id,code,name').in('id', projIds.slice(i, i + 100))
    if (error) throw error
    ;(data || []).forEach(p => { projOf[p.id] = p })
  }

  // 처리자 이름 — SQL 적용 전이면 함수가 없으니 이름 없이 보여 준다
  const userIds = [...new Set(rows.map(r => r.processed_by).filter(Boolean))]
  const nameOf = {}
  if (userIds.length) {
    const { data, error } = await supabase.rpc('pm_user_names', { p_ids: userIds })
    if (error && error.code !== 'PGRST202') throw error
    ;(data || []).forEach(u => { nameOf[u.id] = u.name })
  }

  // 예전 출고에 나중에 채운 프로젝트 — BOM 대조로 채운 것은 「추정」 표시
  //   (표가 아직 없으면 = 채우기 SQL 전이면 그냥 넘어간다)
  const filled = {}
  try {
    const fl = await fetchAll(() => supabase.from('pm_outbound_project_fill')
      .select('sm_id,method').gte('movement_date', from).lte('movement_date', to).order('sm_id'))
    fl.forEach(f => { filled[f.sm_id] = f.method })
  } catch (e) {
    if (!['42P01', 'PGRST205', 'PGRST200'].includes(e?.code)) throw e
  }

  // 기준코드로 고객사 추정할 때 쓰는 목록
  const { data: custs, error: cErr } = await supabase.from('customers').select('id,code,name')
  if (cErr) throw cErr
  const custByCode = Object.fromEntries((custs || []).map(c => [String(c.code || '').toLowerCase(), c.id]))

  const out = rows.map(r => {
    const po = r.purchase_orders
    const pj = projOf[r.project_id] || po?.projects || null
    const known = r.customer_id || po?.customer_id || null
    const guess = known ? null : (custByCode[custCodeOf(r.items?.std_code)] || null)
    const memo = r.memo ?? r.note ?? ''
    return {
      ...r,
      _custId: known || guess,
      _custGuess: !!guess,                 // 기준코드로 추정한 고객사
      _projCode: pj?.code || '',
      _projName: pj?.name || '',
      _projGuess: filled[r.id] === 'BOM 대조',   // 부품 구성으로 찾은 프로젝트
      _memo: memo,
      _kind: outKindOf(memo),
      _who: r.processed_by ? (nameOf[r.processed_by] || '(이름 없음)') : '',
    }
  })
  return customerId ? out.filter(r => r._custId === customerId) : out
}

// 다품목 출고는 한 번 처리한 것을 한 줄로 묶는다.
//   한 번의 처리(DB 트랜잭션)로 들어간 줄은 처리 시각(processed_at)이 똑같다 → 그걸로 묶는다.
//   ASSY 출고·자재요청은 그대로 한 줄씩.
//   반환: [{ key, rows: [...] }] — rows 가 1개면 보통 줄, 여러 개면 「대표품목 외 N건」
export function groupHistory(rows) {
  const out = [], at = new Map()
  for (const r of rows) {
    if (r._kind !== '다품목 출고') { out.push({ key: r.id, rows: [r] }); continue }
    const k = `${r.processed_at || r.movement_date}|${r._custId || ''}`
    const g = at.get(k)
    if (g) g.rows.push(r)
    else { const n = { key: 'g:' + k, rows: [r] }; at.set(k, n); out.push(n) }
  }
  return out
}

const KIND_TONE = {
  'ASSY 출고': 'bg-indigo-50 text-indigo-600',
  '다품목 출고': 'bg-sky-50 text-sky-600',
  '자재요청': 'bg-emerald-50 text-emerald-600',
  '실사 조정': 'bg-slate-100 text-slate-500',
}

const timeOf = (ts) => ts ? new Date(ts).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Seoul' }) : ''

export default function OutboundHistory() {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const canEdit = useCanEdit()
  const [ask, confirmEl] = useConfirm()
  const [cancelBusy, setCancelBusy] = useState('')
  // v4.306.0 — ASSY 출고 한 번(같은 처리 시각 · 프로젝트)을 통째로 취소 = 입고현황 「선택 삭제」와 같은 pm_movement_delete_safe
  //   복구 기록을 남기고 재고 · 출고 로트를 되돌린다. 생산관리 호기 미불출 · 파트 불출 체크는 그대로 → 안내
  async function cancelBatch(e, b) {
    if (!canEdit) { toastError('열람 전용 계정입니다 — 수정 권한이 없습니다'); return }
    const ids = (b.ids || []).filter(Boolean)
    if (!ids.length) { toastError('취소할 출고 줄을 찾지 못했습니다'); return }
    const ok = await ask({
      title: `${e.code} 출고 취소`,
      desc: `${b.date} ${timeOf(b.at)} · ${b.who || '—'} · ${b.qty != null ? b.qty + '대 · ' : ''}부품 ${ids.length}줄을 지우고 재고를 되돌립니다. 복구 기록이 남습니다. 생산관리 호기의 미불출 · 파트 불출 체크는 바뀌지 않으니 필요하면 생산관리에서 고쳐 주세요.`,
      items: b.preview || [],
      okText: '출고 취소', danger: true,
    })
    if (!ok) return
    setCancelBusy(b.key)
    try {
      const x = await undoMoves(ids)
      toastSuccess(`출고 ${x.cnt ?? ids.length}줄 취소 · 재고 되돌림${x.snap_id ? ` (복구 기록 #${x.snap_id})` : ''}`)
      qc.invalidateQueries({ queryKey: ['outboundHistory'], exact: false })
      qc.invalidateQueries({ queryKey: ['outboundAssys'], exact: false })
      qc.invalidateQueries({ queryKey: ['inventory'], exact: false })
      qc.invalidateQueries({ queryKey: ['production'] })
      refreshProcurement(qc)
    } catch (err) { toastError('출고 취소 실패: ' + err.message) }
    finally { setCancelBusy('') }
  }
  const compact = useCompact()
  const LBL = compact ? 'hidden' : 'block text-xs font-bold text-slate-500 mb-1'   // 노트북에선 칸 이름 줄을 빼고 한 줄로 (v4.64.0)
  const [tblRef, tblH] = useFillHeight(true, 360)
  const [hFrom, setHFrom] = useState(monthAgoStr())
  const [hTo, setHTo] = useState(todayISO())
  const [hCustomer, setHCustomer] = useState('')
  const [hKind, setHKind] = useState('')            // 경로 — 화면에서만 거른다
  const [hQuery, setHQuery] = useState({ from: monthAgoStr(), to: todayISO(), customerId:'' })
  const { data: customers=[] } = useCustomers()
  const { data: history=[], isLoading: histLoading, error: histErr, refetch: histRefetch } = useQuery({
    queryKey:['outboundHistory', hQuery],
    queryFn:()=>fetchOutboundHistory({ from:hQuery.from, to:hQuery.to, customerId:hQuery.customerId }),
  })

  // 찾기 (v4.226.0) — 품번 · 품명 · 제조사 · 제조사품번 · PO. 띄어 쓰면 모두 들어간 줄만
  const [oq, setOq] = useState('')
  const oWords = oq.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const hit = (hay) => { const h = hay.toLowerCase(); return oWords.every((w) => h.includes(w)) }
  const rowHay = (r) => [r.items?.std_code, r.items?.name, r.items?.manufacturer, r.items?.manufacturer_code, r.purchase_orders?.po_number].filter(Boolean).join(' ')
  // 정렬 (v4.241.1) — new 최근 출고순(기본) · old 빠른 출고순. 출고일 → 처리 시각 → 줄 번호
  const [sortDir, setSortDir] = useRemember('outhist.sort', 'new', (v) => v === 'new' || v === 'old')
  const histRows = useMemo(() => {
    let rows = hKind ? history.filter(r => r._kind === hKind) : history
    if (oWords.length) rows = rows.filter((r) => hit(rowHay(r)))
    const t = (r) => `${r.movement_date || ''}|${r.processed_at ? new Date(r.processed_at).toISOString() : ''}`
    const sgn = sortDir === 'old' ? 1 : -1
    return [...rows].sort((a, b) => sgn * (t(a).localeCompare(t(b)) || (Number(a.id) || 0) - (Number(b.id) || 0)))
  }, [history, hKind, oq, sortDir])
  const histTotal = histRows.reduce((a,r)=>a+(Number(r.qty)||0),0)
  const custName = (id) => customers.find(c => c.id === id)?.name || ''
  const histGroups = useMemo(() => groupHistory(histRows), [histRows])
  const histView = useVisibleRows(histGroups, 300, [hQuery, hKind, oq])
  const [openGroup, setOpenGroup] = useState({})   // 펼친 다품목 묶음
  // 다품목 출고 — 어떤 상위품목을 몇 대분 뺐는지 (v4.183.0 · 기록은 이 버전부터)
  const [mode, setMode] = useRemember('outhist.mode', 'line', (v) => v === 'line' || v === 'assy')         // line 출고 줄 · assy 상위품목 기준
  const [openAssy, setOpenAssy] = useState({})
  const { data: assyMap = new Map() } = useQuery({ queryKey: ['outboundAssys', hQuery], queryFn: () => fetchIssueAssys(hQuery) })
  const assysOf = (r) => (r && r._kind === '다품목 출고' ? assyMap.get(assyKey(r.processed_at, r._custId)) : null) || null
  // 상위품목 기준 — 기간 안에서 상위품목마다 몇 대분 · 몇 번 (고객사 조건 반영)
  //   v4.241.0 — ASSY 출고(프로젝트로 뺀 것)도 같이. 한 번 처리한 줄(처리 시각 · 프로젝트 같음)을 한 번으로 묶는다
  //     대수는 v4.241.0 부터 기록 · 그 전 ASSY 출고는 대수 없이(—) 나오고 「부족 라벨 · 미불출」 화면에서 추정
  const assyRows = useMemo(() => {
    const by = new Map()
    for (const g of groupHistory(history)) {
      const r = g.rows[0], list = assysOf(r)
      if (!list) continue
      for (const a of list) {
        const k = `${r._custId || ''}|${a.code}`
        const e = by.get(k) || { key: k, code: a.code, name: a.name, custId: r._custId, qty: 0, batches: [], kind: '다품목 출고' }
        e.qty += a.qty
        e.batches.push({ key: g.key, date: r.movement_date, at: r.processed_at, qty: a.qty, who: r._who || a.by || '', lines: g.rows.length, others: list.filter((x) => x.code !== a.code).map((x) => `${x.code} ×${x.qty}`) })
        by.set(k, e)
      }
    }
    const asg = new Map()
    for (const r of history) {
      if (r._kind !== 'ASSY 출고' || !r.project_id || !r._projCode) continue
      const k = `${r.processed_at || r.movement_date}|${r._custId || ''}|${r.project_id}`
      const g = asg.get(k) || { key: 'a:' + k, rows: [] }
      g.rows.push(r); asg.set(k, g)
    }
    for (const g of asg.values()) {
      const r = g.rows[0]
      const rec = (assyMap.get(assyKey(r.processed_at, r._custId)) || []).find((a) => a.code === r._projCode)
      const k = `${r._custId || ''}|${r._projCode}|ASSY`
      const e = by.get(k) || { key: k, code: r._projCode, name: r._projName, custId: r._custId, qty: 0, batches: [], kind: 'ASSY 출고', unknown: 0 }
      if (rec) e.qty += rec.qty; else e.unknown += 1
      const items = {}
      g.rows.forEach((x) => { if (x.item_id) items[x.item_id] = (items[x.item_id] || 0) + (Number(x.qty) || 0) })
      e.batches.push({ key: g.key, date: r.movement_date, at: r.processed_at, qty: rec ? rec.qty : null, who: r._who || '', lines: g.rows.length, others: [],
        // 처리 시각 · 고객사가 줄마다 저장된 출고만 취소 가능 — 예전 기록은 날짜로만 묶이거나 고객사가 추정이라 다른 출고까지 지울 수 있다
        ids: r.processed_at && g.rows.every((x) => x.customer_id) ? g.rows.map((x) => x.id) : null, preview: g.rows.slice(0, 8).map((x) => `${x.items?.std_code || ''} ×${Number(x.qty) || 0}`),
        replay: { custId: r._custId, projId: r.project_id, at: r.processed_at, date: r.movement_date, time: timeOf(r.processed_at), who: r._who || '', units: rec ? rec.qty : null, items } })
      by.set(k, e)
    }
    // 정렬 — 최근 출고순: 마지막 출고가 늦은 것부터 · 빠른 출고순: 첫 출고가 이른 것부터 (펼친 날짜도 같은 방향)
    const bt = (x) => `${x.date || ''}|${x.at ? new Date(x.at).toISOString() : ''}`
    const sgn = sortDir === 'old' ? 1 : -1
    for (const e of by.values()) e.batches.sort((a, b) => sgn * bt(a).localeCompare(bt(b)))
    const all = [...by.values()].sort((a, b) => sgn * bt(a.batches[0]).localeCompare(bt(b.batches[0])) || a.code.localeCompare(b.code))
    return oWords.length ? all.filter((e) => hit(`${e.code} ${e.name || ''}`)) : all
  }, [history, assyMap, oq, sortDir])

  function exportHistory() {
    if (mode === 'assy') {
      const data = assyRows.flatMap((e) => e.batches.map((b) => ({ '상위품목': e.code, '품명': e.name || '', '고객사': custName(e.custId), '출고일': b.date, '시각': timeOf(b.at), '대수': b.qty, '같이 뺀 상위품목': b.others.join(', '), '부품 줄': b.lines, '처리자': b.who })))
      const wb = XLSX.utils.book_new()
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(data), '상위품목기준')
      XLSX.writeFile(wb, `출고현황_상위품목_${hQuery.from}_${hQuery.to}.xlsx`)
      return
    }
    const data = histRows.map(r=>({
      '출고일':r.movement_date, '시각':timeOf(r.processed_at), '구분':r._kind,
      '기준코드':r.items?.std_code, '품명':r.items?.name,
      '단위':r.items?.unit, '수량':r.qty,
      '고객사PO':r.purchase_orders?.po_number||'',
      '고객사':(custName(r._custId) || r.purchase_orders?.customers?.name||'') + (r._custGuess ? ' (추정)' : ''),
      '프로젝트':(r._projCode||'') + (r._projGuess ? ' (추정)' : ''), '처리자':r._who||'', '비고':r._memo||'',
      '상위품목(다품목)': (assysOf(r) || []).map((a) => `${a.code} ×${a.qty}`).join(', '),
    }))
    const wb=XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb,XLSX.utils.json_to_sheet(data),'출고현황')
    XLSX.writeFile(wb,`출고현황_${hQuery.from}_${hQuery.to}.xlsx`)
  }

  return (
    <div className="space-y-4">
      {confirmEl}
      <PageHead crumb="자재" title="출고 현황"
        desc="ASSY 출고 · 다품목 출고 · 자재요청 불출 · 실사 조정 이력을 봅니다. 어느 고객사 · 프로젝트로, 누가 뺐는지 확인합니다.">
        <Link to="/outbound" className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 text-slate-600 bg-white hover:bg-slate-50 whitespace-nowrap">📤 ASSY 출고</Link>
        <Link to="/issue" className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 text-slate-600 bg-white hover:bg-slate-50 whitespace-nowrap">🧺 다품목 출고</Link>
        <button onClick={exportHistory} disabled={mode === 'assy' ? !assyRows.length : !histRows.length}
          className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 text-slate-600 bg-white hover:bg-slate-50 disabled:opacity-40">{BTN.excel}</button>
      </PageHead>

      <KpiRow cols={3} data="outhist">
        <KpiCard label="총 출고 건수" value={histRows.length} note="조회 기간 · 조건 기준" loading={histLoading} />
        <KpiCard tone="blue" label="총 출고 수량" value={histTotal} note="빠져나간 수량 합계" loading={histLoading} />
        <KpiCard tone="pr" label="품목 수" value={new Set(histRows.map(r=>r.item_id)).size} note="출고된 품목 종류" loading={histLoading} />
      </KpiRow>
    <div className="space-y-4">
      <div className={`flex ${compact ? 'items-center gap-2 p-2' : 'items-end gap-3 p-4'} rounded-xl border border-slate-200 bg-slate-50 flex-wrap`}>
        <div>
          <label className={LBL}>시작일</label>
          <input type="date" value={hFrom} onChange={e=>setHFrom(e.target.value)}
            className="px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 bg-white"/>
        </div>
        {compact && <span className="text-slate-400">~</span>}
        <div>
          <label className={LBL}>종료일</label>
          <input type="date" value={hTo} onChange={e=>setHTo(e.target.value)}
            className="px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 bg-white"/>
        </div>
        <div>
          <label className={LBL}>고객사</label>
          <select value={hCustomer} onChange={e=>setHCustomer(e.target.value)}
            className="px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 bg-white">
            <option value="">전체</option>
            {customers.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </div>
        <div>
          <label className={LBL}>구분</label>
          <select value={hKind} onChange={e=>setHKind(e.target.value)}
            className="px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 bg-white">
            <option value="">전체</option>
            {OUT_KINDS.map(k=><option key={k} value={k}>{k}</option>)}
          </select>
        </div>
        <div className="relative" data-outhist-search>
          <label className={LBL}>찾기</label>
          <input value={oq} onChange={(e) => setOq(e.target.value)} placeholder="🔍 품번 · 품명 · 제조사 · 제조사품번 · PO"
            className="w-64 px-3 py-2 pr-7 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 bg-white" />
          {oq && <button type="button" onClick={() => setOq('')} title="지우기"
            className="absolute right-2 bottom-2 text-slate-400 hover:text-slate-600 text-sm">✕</button>}
        </div>
        {/* 기간 빠른 선택 (v4.192.0) — 누르면 날짜가 들어가고 바로 조회 */}
        <PeriodChips from={hFrom} to={hTo} onPick={(r) => { setHFrom(r.from); setHTo(r.to); setHQuery({ from: r.from, to: r.to, customerId: hCustomer }) }} />
        <button onClick={()=>setHQuery({from:hFrom,to:hTo,customerId:hCustomer})}
          className="px-4 py-2 text-xs font-bold rounded-lg bg-indigo-600 text-white hover:bg-indigo-700">조회</button>
        <div className="flex rounded-lg border border-slate-200 bg-white p-0.5 text-xs font-bold" data-outhist-mode>
          {[['line', '출고 줄'], ['assy', '🧩 상위품목 기준']].map(([k, t]) => (
            <button key={k} type="button" onClick={() => setMode(k)} data-mode={k}
              className={`px-2.5 py-1.5 rounded-md ${mode === k ? 'bg-violet-100 text-violet-700' : 'text-slate-500 hover:bg-slate-50'}`}>{t}</button>
          ))}
        </div>
        <div className="flex rounded-lg border border-slate-200 bg-white p-0.5 text-xs font-bold self-center" data-sort-dir>
          {[['new', '↓ 최근 출고순'], ['old', '↑ 빠른 출고순']].map(([k, t]) => (
            <button key={k} type="button" onClick={() => setSortDir(k)} data-sort={k}
              className={`px-2.5 py-1.5 rounded-md ${sortDir === k ? 'bg-indigo-100 text-indigo-700' : 'text-slate-500 hover:bg-slate-50'}`}>{t}</button>
          ))}
        </div>
        <div className="ml-auto text-xs text-slate-400 self-center">{mode === 'assy' ? `상위품목 ${assyRows.length}종` : `총 ${histRows.length}건`}</div>
      </div>


      {mode === 'assy' ? (
        <div className="rounded-xl border border-slate-200 overflow-hidden bg-white" data-assy-view>
          <div className="px-4 py-2.5 text-[12px] text-slate-500 bg-slate-50 border-b border-slate-200">
            ASSY 출고 · 다품목 출고(ASSY 로 전개해 뺀 것)를 상위품목마다 모았습니다 · 줄을 누르면 출고한 날마다 나옵니다.
            <span className="text-slate-400"> ASSY 출고 대수는 11월 24일(v4.241.0)부터 기록 — 그 전은 「—」 · 펼친 줄의 「🏷 부족 라벨 · 미불출」로 그때 덜 뺀 것을 다시 뽑거나 생산관리 미불출로 넣을 수 있습니다.</span>
          </div>
          <table className="w-full text-xs">
            <thead><tr className="bg-slate-50 border-b border-slate-200 text-slate-400">
              <th className="px-3 py-2.5 text-left font-bold">상위품목</th><th className="px-3 py-2.5 text-left font-bold">구분</th><th className="px-3 py-2.5 text-left font-bold">품명</th>
              <th className="px-3 py-2.5 text-left font-bold">고객사</th><th className="px-3 py-2.5 text-right font-bold">출고 대수</th>
              <th className="px-3 py-2.5 text-right font-bold">출고 횟수</th><th className="px-3 py-2.5 text-left font-bold">마지막 출고</th>
            </tr></thead>
            <tbody>
              {histLoading ? <SkeletonRows cols={7} rows={6} />
                : !assyRows.length ? <EmptyRow cols={7} icon="🧩" title="상위품목 기록이 없습니다" desc="이 기간에 ASSY 출고 · ASSY 를 전개해 다품목 출고한 기록이 없습니다." />
                : assyRows.map((e) => {
                  const op = !!openAssy[e.key], last = e.batches.reduce((a, b) => (String(b.at || b.date) > String(a.at || a.date) ? b : a), e.batches[0])
                  return (
                    <Fragment key={e.key}>
                      <tr className="border-b border-slate-100 hover:bg-slate-50 cursor-pointer" onClick={() => setOpenAssy((o) => ({ ...o, [e.key]: !o[e.key] }))} data-assy-row={e.code}>
                        <td className="px-3 py-2 font-mono text-indigo-600 whitespace-nowrap"><span className="text-slate-300 mr-1">{op ? '▾' : '▸'}</span>{e.code}</td>
                        <td className="px-3 py-2 whitespace-nowrap"><span className={`px-1.5 py-0.5 rounded text-[11px] font-bold ${KIND_TONE[e.kind] || ''}`}>{e.kind}</span></td>
                        <td className="px-3 py-2 font-semibold text-slate-800">{e.name || '—'}</td>
                        <td className="px-3 py-2 text-slate-500 whitespace-nowrap">{custName(e.custId) || '—'}</td>
                        <td className="px-3 py-2 text-right font-extrabold text-violet-700 tabular-nums" data-assy-qty>{e.qty ? `${e.qty.toLocaleString('ko-KR')}대` : ''}{e.unknown ? <span className="text-slate-400 font-normal" title="대수 기록 전 출고">{e.qty ? ' + ' : ''}—</span> : null}</td>
                        <td className="px-3 py-2 text-right text-slate-600 tabular-nums">{e.batches.length}번</td>
                        <td className="px-3 py-2 text-slate-500 whitespace-nowrap">{last.date} <span className="text-slate-400">{timeOf(last.at)}</span></td>
                      </tr>
                      {op && e.batches.map((b, i) => (
                        <tr key={e.key + i} className="border-b border-slate-100 bg-violet-50/30 text-slate-600">
                          <td className="px-3 py-1.5 text-slate-300 pl-8">└</td>
                          <td className="px-3 py-1.5" colSpan={3}>{b.date} <span className="text-slate-400">{timeOf(b.at)}</span> · {b.who || '—'} · 부품 {b.lines}줄{b.others.length ? <span className="text-slate-400"> · 같이: {b.others.join(', ')}</span> : null}</td>
                          <td className="px-3 py-1.5 text-right font-bold tabular-nums">{b.qty != null ? `${b.qty.toLocaleString('ko-KR')}대` : '—'}</td>
                          <td colSpan={2} className="px-3 py-1.5">{b.replay && (
                            <button data-assy-replay onClick={(ev) => { ev.stopPropagation(); navigate('/outbound', { state: { replay: b.replay } }) }}
                              title="ASSY 출고 화면을 그때 뺀 수량으로 채워 엽니다 — 덜 뺀 품목 부족 라벨 · 생산관리 미불출 넣기 (출고는 안 됨)"
                              className="px-2 py-0.5 rounded bg-rose-50 border border-rose-200 text-rose-600 font-bold hover:bg-rose-100 whitespace-nowrap">🏷 부족 라벨 · 미불출</button>
                          )}{b.ids?.length > 0 && canEdit && (
                            <button data-assy-cancel disabled={!!cancelBusy} onClick={(ev) => { ev.stopPropagation(); cancelBatch(e, b) }}
                              title="이 출고 한 번을 통째로 취소 — 재고 되돌림 · 복구 기록 남음"
                              className="ml-1 px-2 py-0.5 rounded bg-white border border-slate-300 text-slate-600 font-bold hover:bg-slate-100 whitespace-nowrap disabled:opacity-40">{cancelBusy === b.key ? '취소 중…' : '↩ 출고 취소'}</button>
                          )}</td>
                        </tr>
                      ))}
                    </Fragment>
                  )
                })}
            </tbody>
          </table>
        </div>
      ) : histLoading ? (
        <div className="rounded-xl border border-slate-200 overflow-hidden bg-white">
          <table className="w-full text-xs"><tbody><SkeletonRows cols={11} rows={10} /></tbody></table>
        </div>
      ) : (
        <div ref={tblRef} className="rounded-xl border border-slate-200 overflow-hidden flex flex-col" style={tblH ? { height: tblH + 'px' } : undefined}>
          <div className={tblH ? 'flex-1 min-h-0 overflow-auto' : 'overflow-x-auto'}>
            <table className="w-full text-xs">
              <thead className="sticky top-0 z-10"><tr className="bg-slate-50 border-b border-slate-200">
                {['출고일','구분','기준코드','품명','수량','단위','고객사 PO','고객사','프로젝트','처리자','비고'].map(h=>(
                  <th key={h} className="px-3 py-2.5 text-left font-bold text-slate-400 text-xs uppercase tracking-wide whitespace-nowrap">{h}</th>
                ))}
              </tr></thead>
              <tbody>
                {histRows.length===0
                  ? (histErr ? <ErrorRow cols={11} error={histErr} onRetry={histRefetch} />
                    : <EmptyRow cols={11} icon="📋" title="출고 이력이 없습니다" desc="조회 기간 · 고객사 · 구분 조건을 바꿔 다시 조회해 보세요." />)
                  : histView.shown.map(g => {
                    const r = g.rows[0], n = g.rows.length, open = !!openGroup[g.key]
                    const line = (r, sub, head) => (
                      <tr key={r.id} className={`border-b border-slate-100 ${sub ? 'bg-sky-50/40' : 'hover:bg-slate-50'}`}>
                        <td className="px-3 py-2 font-semibold text-slate-700 whitespace-nowrap">{sub ? <span className="text-slate-300 pl-3">└</span> : <>{r.movement_date}<span className="ml-1 font-normal text-slate-400">{timeOf(r.processed_at)}</span></>}</td>
                        <td className="px-3 py-2 whitespace-nowrap">{!sub && <span className={`px-1.5 py-0.5 rounded text-[11px] font-bold ${KIND_TONE[r._kind] || ''}`}>{r._kind}</span>}</td>
                        <td className="px-3 py-2 font-mono text-xs text-indigo-600"><ItemLink code={r.items?.std_code} /></td>
                        <td className="px-3 py-2 font-semibold text-slate-800">
                          {r.items?.name}
                          {head && (
                            <button onClick={() => setOpenGroup(o => ({ ...o, [g.key]: !o[g.key] }))}
                              className="ml-2 px-1.5 py-0.5 rounded bg-sky-100 text-sky-700 text-[11px] font-bold hover:bg-sky-200 whitespace-nowrap">
                              {open ? '접기 ▴' : `외 ${n - 1}건 …`}
                            </button>
                          )}
                        </td>
                        <td className="px-3 py-2 text-right font-bold text-rose-700">{r.qty}</td>
                        <td className="px-3 py-2 text-slate-500">{r.items?.unit}</td>
                        <td className="px-3 py-2 font-mono text-slate-500">{sub ? '' : (r.purchase_orders?.po_number||'-')}</td>
                        <td className="px-3 py-2 text-slate-500 whitespace-nowrap">
                          {sub ? '' : <>
                            {custName(r._custId) || r.purchase_orders?.customers?.name || '-'}
                            {r._custGuess && <span className="ml-1 text-[10px] text-amber-500" title="예전 기록이라 고객사가 저장돼 있지 않아 기준코드 앞자리로 추정했습니다">추정</span>}
                          </>}
                        </td>
                        <td className="px-3 py-2 text-slate-500 whitespace-nowrap" title={r._projName||''}>
                          {sub ? '' : assysOf(r) ? (
                            <span className="text-violet-700 font-semibold" data-row-assys title={assysOf(r).map((a) => `${a.code} ${a.name || ''} ×${a.qty}대`).join('\n')}>
                              🧩 {assysOf(r)[0].code} ×{assysOf(r)[0].qty}대{assysOf(r).length > 1 ? ` 외 ${assysOf(r).length - 1}종` : ''}
                            </span>
                          ) : <>
                            {r._projCode||'-'}
                            {r._projGuess && <span className="ml-1 text-[10px] text-amber-500" title="예전 기록이라 프로젝트가 저장돼 있지 않아, 출고된 부품을 전부 가진 BOM으로 찾았습니다">추정</span>}
                          </>}
                        </td>
                        <td className="px-3 py-2 text-slate-600 whitespace-nowrap">{sub ? '' : (r._who||'-')}</td>
                        <td className="px-3 py-2 text-slate-400">{r._memo||'-'}</td>
                      </tr>
                    )
                    if (n === 1) return line(r, false, false)
                    return (
                      <Fragment key={g.key}>
                        {line(r, false, true)}
                        {open && g.rows.slice(1).map(x => line(x, true, false))}
                      </Fragment>
                    )
                  })
                }
              </tbody>
            </table>
            <MoreRows {...histView} />
          </div>
        </div>
      )}
    </div>
    </div>
  )
}
