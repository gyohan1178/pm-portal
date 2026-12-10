import { KpiCard, KpiRow } from '../../components/ui/Kpi'
import { useState, useRef, useCallback, useMemo, useEffect } from 'react'
import PageHead from '../../components/PageHead'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../../lib/supabase'
import { invIn } from '../../lib/sameItem'
import { refreshProcurement } from '../../lib/refresh'
import { attachStock } from '../../lib/stockLookup'
import * as XLSX from 'xlsx'
import { toastError, toastSuccess } from '../../lib/toast'
import { useCanEdit, useCanRequest, useMe } from '../../hooks/useProfile'
import { useTableSort } from '../../hooks/useTableSort'
import { buildView, LIVE_SORTS, doneView, DONE_SORTS, lastHandled, fmtHandled } from '../../lib/requestView'
import { ResizableTable } from '../../components/ResizableTable'
import FillBox from '../../components/FillBox'
import { useResizableColumns } from '../../hooks/useResizableColumns'
import { todayISO, ymdKST, kstDT } from '../../lib/utils'
import PoCart, { addToCart, fetchCart } from './PoCart'
import { ilikeAny } from '../../lib/pgFilter'
import { cutLabel } from '../../lib/requestCut'
import { deptStyle, deptShort } from '../../lib/bomStyle'

// 품목 관리부서 배지 (v4.311.12 · 교한 요청) — 자재요청할 때 「이 품목은 어느 부서 담당」인지 보이게. 보기만 한다
//   품목 기준정보의 관리부서(items.dept) — 구매자재팀 · 하네스. 비어 있으면 안 보인다
function useItemDepts(ids) {
  const key = [...new Set((ids || []).filter(Boolean))].sort()
  const { data } = useQuery({
    queryKey: ['itemDepts', key], enabled: key.length > 0, staleTime: 10 * 60 * 1000,
    queryFn: async () => {
      const m = {}
      for (let i = 0; i < key.length; i += 150) {
        const { data, error } = await supabase.from('items').select('id,dept').in('id', key.slice(i, i + 150))
        if (error) throw error
        ;(data || []).forEach((x) => { if (String(x.dept || '').trim()) m[x.id] = x.dept })
      }
      return m
    },
  })
  return data || {}
}
const DeptBadge = ({ dept, className = 'mr-1' }) => String(dept || '').trim()
  ? <span data-mr-dept={deptShort(dept)} title={`관리부서: ${dept}`} className={`${className} inline-flex items-center px-1.5 py-px rounded text-[10.5px] font-bold font-sans align-middle whitespace-nowrap ${deptStyle(dept)}`}>{deptShort(dept)}</span>
  : null
import { buildLabelZpl } from '../../lib/labelZpl'
import { requestLabelRows, groupPrintRows, sendZplToPrinter } from '../../lib/requestLabel'
import { downloadRequestExcel } from '../../lib/requestExcel'
import { SkelBar } from '../../components/ux/Skeleton'
import { useConfirm } from '../../components/ux/ConfirmDialog'
import { fetchOpenPo, poJudge, shortRows, readyGuess } from '../../lib/requestPo'
import { useUndoSnack } from '../../components/ux/UndoSnack'
import InfoTip from '../../components/ux/InfoTip'
import Spin from '../../components/ux/Spin'
import MrPaste from '../../components/MrPaste'
import { useCoach } from '../../components/ux/CoachMarks'
import { useRemember } from '../../hooks/useRemember'
import { useNarrow } from '../../hooks/useNarrow'
import { fetchMrCheck, judgeMr, mrCheckText, MR_RECENT_DAYS, MR_BOM_X } from '../../lib/mrCheck'
import { fetchMfrLists, altOf } from '../../lib/altMfr'
import { shrinkPhoto, uploadPhotos, openAsRequest, isNoSql, MAX_PHOTOS } from '../../lib/defect'

// 🧾 품목 표 (v4.235.0) — 진행 중 요청 줄을 한 표로. 같은 품번 묶기 · 정렬 · 중복 요청 거르기
//   묶어도 처리(불출 · 라벨 · 반려)는 요청 줄마다 — 묶음을 체크하면 그 안 요청 줄이 전부 체크된다 (요청자가 다르면 라벨도 따로)
//   재고는 처리 권한(canEdit)이 있을 때만 (조회 계정에 재고를 보이지 않는 원칙)
// 열 너비 (v4.280.0) — 머리글 오른쪽 끝을 끌어 조절 · 브라우저에 기억 · 품번은 좁게 시작 (2026-12-02 교한)
const IT_W = { _sel: 30, std_code: 126, item_name: 150, maker: 120, qty: 66, stock: 56, po: 240, pj: 96, req: 136, requester: 64, req_date: 74, status: 66, handler: 64, chk: 80, _act: 56 }   // 합 ≈ 1,110px (노트북 화면) · 발주 칸이 보이는 구매팀은 옆으로 넘김
const IT_COLS = [
  ['std_code', '품번'], ['item_name', '품명'], ['maker', '제조사 · 품번'], ['qty', '요청', 'r'], ['stock', '재고', 'r'],
  ['req', '요청번호'], ['requester', '요청자'], ['req_date', '요청일'], ['status', '상태'], ['handler', '처리자'], ['chk', '확인'],
]
// 발주 · 판단 칸 (v4.274.0) — 처리 권한(구매팀)에게만, po(걸린 발주) · judge(품목별 판단)가 있을 때
const PJ = {
  none: ['발주 없음', 'border-rose-200 bg-rose-50 text-rose-700'],
  stock: ['재고로 충분', 'border-emerald-200 bg-emerald-50 text-emerald-700'],
  ok: ['발주로 충분', 'border-emerald-200 bg-emerald-50 text-emerald-700'],
  late: ['입고 확인 필요', 'border-amber-300 bg-amber-50 text-amber-700'],
  short: ['', 'border-orange-300 bg-orange-50 text-orange-700'],
}
const PJ_ORD = { none: 0, short: 1, late: 2, ok: 3, stock: 4 }
export function PoJudgeTag({ j }) {
  if (!j) return null
  const [t, cls] = PJ[j.kind]
  return <span data-po-judge={j.kind} title={`요청 남은 ${j.need}(진행 중 전체) − 재고 ${j.stock} − 발주 잔량 ${j.rem}${j.cart ? ` − 담기함 ${j.cart}` : ''}${j.short ? ` = ${j.short} 부족` : ''} · 잔량은 다른 요청 · 생산에도 쓰일 수 있어 참고값`}
    className={`px-1.5 py-0.5 rounded border text-[10.5px] font-bold whitespace-nowrap ${cls}`}>{j.short > 0 ? `${j.short.toLocaleString('ko-KR')} 부족` : t}</span>
}
export function ItemTable({ rows, sel, setSel, canEdit, mrChk, stock, onIssue, grouped, dupOnly, po, judge }) {
  const [poOpen, setPoOpen] = useState({})
  const { widths: cw, startResize, resetWidths } = useResizableColumns('mreq_item_cols_v1', IT_W)
  const [sk, setSk] = useState('std_code')
  const [sd, setSd] = useState(1)
  const [open, setOpen] = useState({})
  const left = (r) => Math.max(0, (Number(r.qty) || 0) - (Number(r.issued_qty) || 0))
  const keyOf = (r) => r.item_id || r.std_code || `free:${r.item_name || r.id}`
  const depts = useItemDepts((rows || []).map((r) => r.item_id))
  const groups = useMemo(() => {
    const m = new Map()
    rows.forEach((r) => { const k = keyOf(r); if (!m.has(k)) m.set(k, []); m.get(k).push(r) })
    return [...m.entries()].map(([k, items]) => {
      const reqs = [...new Set(items.map((x) => x.req_no))]
      const dates = items.map((x) => String(x.req_date || '')).filter(Boolean).sort()
      const f = items[0]
      return { key: k, items, f, reqs, qty: items.reduce((a, x) => a + (Number(x.qty) || 0), 0), left: items.reduce((a, x) => a + left(x), 0),
        requesters: [...new Set(items.map((x) => x.requester).filter(Boolean))], handlers: [...new Set(items.map((x) => x.handler).filter(Boolean))],
        statuses: [...new Set(items.map((x) => x.status))], d0: dates[0] || '', d1: dates[dates.length - 1] || '', stock: f.item_id && stock ? (stock[f.item_id] ?? null) : null }
    })
  }, [rows, stock]) // eslint-disable-line react-hooks/exhaustive-deps
  const shownGroups = dupOnly ? groups.filter((g) => g.reqs.length > 1) : groups
  const units = grouped ? shownGroups : shownGroups.flatMap((g) => g.items.map((r) => ({ key: r.id, items: [r], f: r, reqs: [r.req_no], qty: Number(r.qty) || 0, left: left(r),
    requesters: [r.requester].filter(Boolean), handlers: [r.handler].filter(Boolean), statuses: [r.status], d0: String(r.req_date || ''), d1: String(r.req_date || ''), stock: g.stock, dupN: g.reqs.length })))
  const val = (u) => ({ std_code: u.f.std_code || '', item_name: u.f.item_name || '', maker: u.f.maker || '', qty: u.qty, stock: u.stock ?? -1,
    req: grouped ? u.reqs.length : u.f.req_no, requester: u.requesters.join(','), req_date: u.d0, status: u.statuses.join(','), handler: u.handlers.join(','), chk: 0,
    po: (u.f.item_id && po?.[u.f.item_id]?.eta) || '9999', pj: PJ_ORD[judge?.get(u.f.item_id)?.kind] ?? 9 }[sk])
  const sorted = [...units].sort((a, b) => { const x = val(a), y = val(b); return (typeof x === 'number' ? x - y : String(x).localeCompare(String(y), 'ko', { numeric: true })) * sd || String(a.f.std_code || '').localeCompare(String(b.f.std_code || '')) })
  const ids = (u) => u.items.map((r) => r.id)
  const on = (u) => ids(u).every((id) => sel[id])
  const flip = (u) => { const v = !on(u); setSel((s2) => { const x = { ...s2 }; ids(u).forEach((id) => { x[id] = v }); return x }) }
  const allOn = sorted.length > 0 && sorted.every(on)
  const showPo = canEdit && !!po && !!judge
  const cols = IT_COLS.flatMap((c) => c[0] === 'stock' ? (canEdit ? [c, ...(showPo ? [['po', '발주 (잔량 · 입고 예정)'], ['pj', '판단']] : [])] : []) : [c])
  const td0 = todayISO()
  const n0 = (v) => (Number(v) || 0).toLocaleString('ko-KR')
  const md = (d) => String(d || '').slice(5)
  const stCell = (s) => <span className={`px-1.5 py-0.5 rounded border text-[10.5px] font-bold whitespace-nowrap ${(ST[s] || ST['요청']).cls}`}>{s}</span>
  const issueBtn = (r) => canEdit && r.item_id && !['완료', '반려'].includes(r.status) && (
    <button onClick={(e) => { e.stopPropagation(); onIssue(r) }} title="이 요청 줄만 불출 — 수량을 정해 일부만 낼 수 있습니다"
      className="px-1.5 py-0.5 rounded border border-emerald-300 text-emerald-700 bg-emerald-50 hover:bg-emerald-100 text-[10px] font-bold whitespace-nowrap">불출</button>)
  if (!sorted.length) return <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">{dupOnly ? '두 건 넘게 진행 중인 품번이 없습니다' : '보일 줄이 없습니다'}</div>
  return (
    <FillBox className="rounded-xl border border-slate-200 bg-white" min={360} data-mr-item-table>
      <table className="text-xs [&_td]:overflow-hidden [&_td]:text-ellipsis" style={{ tableLayout: 'fixed', width: ['_sel', ...cols.map((c) => c[0]), '_act'].reduce((a, k) => a + (cw[k] || IT_W[k] || 90), 0) + 'px', minWidth: '100%' }}>
        <colgroup>{['_sel', ...cols.map((c) => c[0]), '_act'].map((k) => <col key={k} style={{ width: (cw[k] || IT_W[k] || 90) + 'px' }} />)}</colgroup>
        <thead className="bg-slate-50 text-slate-500 text-[11px] sticky top-0 z-10">
          <tr className="text-left">
            <th className="px-2 py-2"><input type="checkbox" checked={allOn} onChange={() => { const v = !allOn; setSel((s2) => { const x = { ...s2 }; sorted.forEach((u) => ids(u).forEach((id) => { x[id] = v })); return x }) }} className="w-3.5 h-3.5 accent-indigo-600" /></th>
            {cols.map(([k, t, al]) => (
              <th key={k} className={`relative px-2 py-2 font-bold whitespace-nowrap overflow-hidden text-ellipsis ${al ? 'text-right' : ''}`}>
                {k === 'chk' ? t : <button type="button" onClick={() => { if (sk === k) setSd(-sd); else { setSk(k); setSd(k === 'qty' || k === 'req' ? -1 : 1) } }} className="hover:text-slate-800">
                  {grouped && k === 'qty' ? '요청 합' : grouped && k === 'req' ? '요청' : t}{sk === k ? (sd > 0 ? ' ▲' : ' ▼') : ''}</button>}
                <span onMouseDown={(e) => { e.stopPropagation(); startResize(e, k) }} onClick={(e) => e.stopPropagation()} title="끌어서 열 너비 조절" data-mr-col-resize={k}
                  className="absolute right-0 top-0 h-full w-1.5 cursor-col-resize hover:bg-indigo-400 z-10" style={{ userSelect: 'none' }} />
              </th>
            ))}
            <th className="px-1 text-right"><button type="button" onClick={resetWidths} title="열 너비 처음대로" data-mr-col-reset className="text-slate-300 hover:text-slate-600 text-[11px]">↺</button></th>
          </tr>
        </thead>
        <tbody>
          {sorted.map((u) => {
            const f = u.f, multi = grouped && u.items.length > 1, isOpen = !!open[u.key]
            const short = u.stock != null && u.stock < u.left
            const j = f.item_id && mrChk ? judgeMr(mrChk, f.item_id, multi ? u.qty : f.qty, multi ? u.d1 : (f.req_date || f.created_at), multi ? u.reqs : f.req_no) : null
            const dupN = grouped ? u.reqs.length : u.dupN
            return [
              <tr key={u.key} onClick={() => flip(u)} data-mr-it-row={f.std_code || ''}
                className={`border-t border-slate-100 cursor-pointer ${on(u) ? 'bg-indigo-50/70' : dupN > 1 ? 'bg-amber-50/40 hover:bg-amber-50' : 'hover:bg-slate-50'}`}>
                <td className="px-2 py-1.5"><input type="checkbox" checked={on(u)} readOnly className="w-3.5 h-3.5 accent-indigo-600 pointer-events-none" /></td>
                <td className="px-2 py-1.5 font-mono font-bold text-indigo-600 whitespace-nowrap" title={f.std_code || ''}>
                  {multi && <button type="button" onClick={(e) => { e.stopPropagation(); setOpen((o) => ({ ...o, [u.key]: !o[u.key] })) }} className="mr-1 text-slate-400 hover:text-slate-700" data-mr-group-toggle>{isOpen ? '▴' : '▾'}</button>}{f.std_code || '-'}</td>
                <td className="px-2 py-1.5 truncate" title={f.item_name}><DeptBadge dept={depts[f.item_id]} />{f.item_name}{!multi && f.reason && <span className="block text-[10.5px] text-sky-700 truncate">💬 {f.reason}</span>}</td>
                <td className="px-2 py-1.5 text-slate-500 whitespace-nowrap truncate" title={[f.maker, f.maker_code].filter(Boolean).join(' · ')}>{f.maker || ''}{f.maker_code ? <span className="font-mono"> · {f.maker_code}</span> : ''}</td>
                <td className="px-2 py-1.5 text-right font-bold whitespace-nowrap tabular-nums">{n0(u.qty)}<span className="font-normal text-slate-400 ml-0.5">{f.unit}</span>{u.left !== u.qty && <span className="block text-[10px] text-amber-600">남은 {n0(u.left)}</span>}</td>
                {canEdit && <td className={`px-2 py-1.5 text-right tabular-nums whitespace-nowrap ${short ? 'text-rose-600 font-bold' : 'text-slate-500'}`}>{u.stock == null ? '—' : n0(u.stock)}</td>}
                {showPo && (() => {
                  const o = f.item_id && po[f.item_id]
                  return <>
                    <td className="px-2 py-1.5 whitespace-nowrap" data-mr-po={f.std_code || ''}>{!f.item_id ? '' : !o ? <span className="text-slate-300">—</span> : (
                      <button type="button" onClick={(e) => { e.stopPropagation(); setPoOpen((x) => ({ ...x, [u.key]: !x[u.key] })) }} title={`걸려 있는 발주 보기 — ${o.list.length}건 · 잔량 ${n0(o.rem)} · 입고 ${o.eta || '납기 없음'}`}
                        className="text-left hover:underline"><b>{o.list.length}건 · 잔량 {n0(o.rem)}</b> · 입고 {o.eta ? <b className={o.late ? 'text-amber-700' : ''}>{md(o.eta).replace('-', '/')}{o.late ? ` (${Math.round((new Date(td0) - new Date(o.eta)) / 86400000)}일 지남)` : ''}</b> : <span className="text-slate-400">납기 없음</span>} {poOpen[u.key] ? '▴' : '▸'}</button>)}</td>
                    <td className="px-2 py-1.5">{f.item_id && <PoJudgeTag j={judge.get(f.item_id)} />}</td>
                  </>
                })()}
                <td className="px-2 py-1.5 whitespace-nowrap">{grouped ? (u.reqs.length > 1 ? <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 font-bold">⚠ {u.reqs.length}건</span> : <span className="font-mono text-slate-500">{u.reqs[0]}</span>)
                  : <><span className="font-mono text-slate-500">{f.req_no}</span>{dupN > 1 && <span className="ml-1 px-1 rounded bg-amber-100 text-amber-800 text-[10px] font-bold">⚠ {dupN}건 중</span>}</>}</td>
                <td className="px-2 py-1.5 whitespace-nowrap">{u.requesters.length > 1 ? `${u.requesters[0]} 외 ${u.requesters.length - 1}` : (u.requesters[0] || '')}</td>
                <td className="px-2 py-1.5 whitespace-nowrap tabular-nums text-slate-500">{u.d0 === u.d1 ? md(u.d0) : `${md(u.d0)} ~ ${md(u.d1)}`}</td>
                <td className="px-2 py-1.5 whitespace-nowrap">{u.statuses.length === 1 ? stCell(u.statuses[0]) : <span className="text-slate-500">{u.statuses.join(' · ')}</span>}</td>
                <td className="px-2 py-1.5 whitespace-nowrap text-slate-600">{u.handlers.join(', ') || <span className="text-slate-300">미배정</span>}</td>
                <td className="px-2 py-1.5">{j && <MrCheckLine j={j} />}</td>
                <td className="px-2 py-1.5 text-right">{!multi && issueBtn(f)}</td>
              </tr>,
              showPo && poOpen[u.key] && po[f.item_id] && (
                <tr key={`${u.key}-po`} className="bg-indigo-50/40" data-mr-po-list>
                  <td />
                  <td colSpan={cols.length + 1} className="px-2 py-1.5">
                    <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-[11px] text-slate-600">
                      {po[f.item_id].list.map((p) => (
                        <span key={p.id} className="whitespace-nowrap"><span className="font-mono">{p.po_number || '(번호 없음)'}</span> · {p.vendors?.name || '업체 미정'} · 잔량 <b>{n0(p.qty_remaining)}</b> · 납기 {p.promise_date || '-'}{p.vendor_date ? <> · <b className="text-amber-700">변경 납기 {p.vendor_date}</b></> : ''}</span>
                      ))}
                    </div>
                  </td>
                </tr>
              ),
              multi && isOpen && u.items.map((r) => (
                <tr key={r.id} onClick={() => setSel((s2) => ({ ...s2, [r.id]: !s2[r.id] }))} className={`border-t border-slate-100 text-slate-600 cursor-pointer ${sel[r.id] ? 'bg-indigo-50/70' : 'bg-slate-50/60 hover:bg-slate-100'}`} data-mr-it-sub>
                  <td className="px-2 py-1"><input type="checkbox" checked={!!sel[r.id]} readOnly className="w-3.5 h-3.5 accent-indigo-600 pointer-events-none" /></td>
                  <td className="px-2 py-1 pl-5 font-mono text-slate-400 whitespace-nowrap">└ {r.req_no}</td>
                  <td className="px-2 py-1 text-slate-400 truncate">{r.reason ? `💬 ${r.reason}` : ''}{r.purpose ? `${r.reason ? ' · ' : ''}${r.purpose}` : ''}</td>
                  <td />
                  <td className="px-2 py-1 text-right tabular-nums whitespace-nowrap">{n0(r.qty)}{left(r) !== (Number(r.qty) || 0) && <span className="ml-1 text-[10px] text-amber-600">불출 {n0(r.issued_qty)}</span>}</td>
                  {canEdit && <td />}
                  {showPo && <><td /><td /></>}
                  <td />
                  <td className="px-2 py-1 whitespace-nowrap">{r.requester || ''}</td>
                  <td className="px-2 py-1 whitespace-nowrap tabular-nums">{md(r.req_date)}</td>
                  <td className="px-2 py-1">{stCell(r.status)}</td>
                  <td className="px-2 py-1 whitespace-nowrap">{r.handler || '—'}</td>
                  <td />
                  <td className="px-2 py-1 text-right">{issueBtn(r)}</td>
                </tr>
              )),
            ]
          })}
        </tbody>
      </table>
    </FillBox>
  )
}

// 발주로 거르기 칩 (v4.274.0)
const PO_CHIPS = [
  ['none', '🔴 발주 없음', 'border-rose-200 bg-rose-50 text-rose-700'],
  ['has', '🔵 발주 있음', 'border-indigo-200 bg-indigo-50 text-indigo-700'],
  ['short', '⚠ 발주 있는데 모자람', 'border-orange-200 bg-orange-50 text-orange-700'],
  ['late', '⏰ 입고 예정 지남', 'border-amber-200 bg-amber-50 text-amber-700'],
]
const poMatch = (k, j) => !!j && (k === 'none' ? j.kind === 'none' : k === 'has' ? j.n > 0 : k === 'short' ? j.kind === 'short' : k === 'late' ? j.late : false)

// 요청 타당성 한 줄 (v4.234.0) — 직전 요청 · BOM 1세트분 배수. 기준 넘으면 주황
function MrCheckLine({ j }) {
  const parts = mrCheckText(j)
  if (!parts.length) return null
  return (
    <span data-mr-check={j?.warn ? 'warn' : 'ok'} title={`주황 = 직전 요청 뒤 ${MR_RECENT_DAYS}일 안에 또 요청 · 또는 BOM 1세트분(그 품목이 들어가는 어셈블리를 1대씩 만들 때 수량)의 ${MR_BOM_X}배 이상. 공용 소모품은 참고 숫자입니다`}
      className="block text-[10.5px] leading-tight mt-0.5">
      {parts.map((p, i) => <span key={i} className={p.warn ? 'font-bold text-amber-700' : 'text-slate-400'}>{i ? ' · ' : ''}{p.warn ? '⚠ ' : ''}{p.t}</span>)}
    </span>
  )
}

const n = (v) => (Number(v) || 0).toLocaleString('ko-KR')
const today = () => todayISO()
const dday = (d) => d ? Math.ceil((new Date(d) - new Date(new Date().toDateString())) / 86400000) : null

// 요청 카드의 품목 줄 칸 (A안 2026-10-16) — 넓은 화면에서는 칸을 맞춰 표처럼, 좁은 화면(휴대폰)은 예전처럼 흘러가게
//   체크 | 품번 | 품명 · 사유 | 제조사 · 제조사품번 | 수량 | 예정 | 상태 · 불출
const ITEM_GRID = 'md:grid md:grid-cols-[1rem_8rem_minmax(0,1fr)_13rem_4rem_3.5rem_5.5rem] md:gap-x-2'

const ST = {
  '요청':     { cls: 'border-amber-300 bg-amber-50 text-amber-700', dot: 'bg-amber-500' },
  '코드대기': { cls: 'border-orange-400 bg-orange-50 text-orange-700', dot: 'bg-orange-500' },
  '확인':   { cls: 'border-sky-300 bg-sky-50 text-sky-700', dot: 'bg-sky-500' },
  '처리중': { cls: 'border-indigo-300 bg-indigo-50 text-indigo-700', dot: 'bg-indigo-500' },
  '완료':   { cls: 'border-emerald-200 bg-emerald-50 text-emerald-700', dot: 'bg-emerald-500' },
  '반려':   { cls: 'border-slate-200 bg-slate-50 text-slate-500', dot: 'bg-slate-400' },
}

// 이 달 1일 — 이력 탭의 기본 시작일
const monthStart = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`
}
// 'YYYY-MM' 로 자른다 (월별 묶음)
const ym = (d) => String(d || '').slice(0, 7)

// 이력 표
const HIST_COLS = [
  { key: 'req_date',   label: '요청일',   defaultWidth: 92 },
  { key: 'req_no',     label: '요청번호', defaultWidth: 112 },
  { key: 'status',     label: '상태',     defaultWidth: 68 },
  { key: 'check_dept', label: '확인부서', defaultWidth: 88 },
  { key: 'req_kind',   label: '종류',     defaultWidth: 84 },
  { key: 'customer_code', label: '고객사', defaultWidth: 66 },
  { key: 'requester',  label: '요청자',   defaultWidth: 78 },
  { key: 'purpose',    label: '사용목적', defaultWidth: 150 },
  { key: 'unit_no',    label: '호기',     defaultWidth: 62 },
  { key: 'std_code',   label: '기준코드', defaultWidth: 120 },
  { key: 'item_name',  label: '품명',     defaultWidth: 220 },
  { key: 'reason',     label: '필요 사유', defaultWidth: 160 },
  { key: 'maker',      label: '제조사',   defaultWidth: 100 },
  { key: 'qty',        label: '요청',     defaultWidth: 62, align: 'right' },
  { key: 'issued_qty', label: '불출',     defaultWidth: 62, align: 'right' },
  { key: 'unit',       label: '단위',     defaultWidth: 52 },
  { key: 'need_date',  label: '필요일',   defaultWidth: 92 },
  { key: 'ready_date', label: '불출예정',  defaultWidth: 92 },
  { key: 'handler',    label: '처리자',   defaultWidth: 78 },
  { key: 'handle_type', label: '처리유형', defaultWidth: 80 },
  { key: 'handled_at', label: '처리일시', defaultWidth: 118 },
  { key: 'handle_memo', label: '처리 메모 · 반려 사유', defaultWidth: 200 },
]

// 반려 사유 — 반려할 때 적은 메모 (pm_request_update 가 handle_memo · notice_msg 에 남긴다) (v4.90.9)
//   알림 「확인했습니다」를 누르면 알림은 사라지지만 사유는 목록 · 이력에서 계속 볼 수 있어야 한다
const rejectReasonOf = (r) => {
  if (r?.status !== '반려') return ''
  const m = String(r.handle_memo || '').trim()
  if (m) return m
  return String(r.notice_msg || '').replace(/^반려\s*[—-]\s*/, '').trim() || '사유 없음'
}

const emptyRow = () => ({
  key: Math.random().toString(36).slice(2),
  item_id: null, std_code: '', item_name: '', maker: '', maker_code: '',
  qty: '', unit: 'EA', reason: '', cut_mm: '', strip_l_mm: '', strip_r_mm: '',
})

// 절단 요청 내용 한 줄 — 엑셀 내려받기에서도 쓰려고 lib/requestCut.js 로 옮겼다 (v4.74.0)
export { cutLabel }

// 자재 요청.
//
//   제조팀이 "무엇을 만들기 위해 무엇이 얼마나 언제까지 왜 필요한지" 를 등록하면
//   관제탑 알림으로 구매자재팀에 전달된다.
//   재고·발주 정보는 화면에 표시하지 않는다 (팀 내부 정보).
// 버튼 줄 메뉴 (v4.299.0) — 눌러서 열고, 바깥을 누르거나 항목을 누르면 닫힘. 항목은 fieldset 안이라 안 고르면 같이 흐려짐
function BarMenu({ id, open, setOpen, label, title, cls, right, children, ...rest }) {   // right = 오른쪽 맞춤 (폰에서 화면 밖으로 안 나가게)
  const on = open === id
  const ref = useRef(null)
  useEffect(() => {
    if (!on) return
    const off = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(null) }
    const esc = (e) => { if (e.key === 'Escape') setOpen(null) }
    document.addEventListener('mousedown', off); document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('mousedown', off); document.removeEventListener('keydown', esc) }
  }, [on, setOpen])
  return (
    <div ref={ref} className="relative">
      <button type="button" {...rest} aria-expanded={on} title={title} onClick={() => setOpen(on ? null : id)}
        className={`px-2.5 py-1.5 text-xs font-bold rounded-lg border whitespace-nowrap ${cls || ''}`}>{label}</button>
      {on && (
        <div className={`absolute ${right ? 'right-0' : 'left-0'} top-full mt-1 z-30 min-w-[190px] rounded-xl border border-slate-200 bg-white shadow-lg p-1`} onClick={() => setOpen(null)} data-bar-menu={id}>
          {children}
        </div>
      )}
    </div>
  )
}
function MenuBtn({ onClick, disabled, title, cls, children, ...rest }) {
  return (
    <button type="button" {...rest} onClick={onClick} disabled={disabled} title={title}
      className={`w-full text-left px-2.5 py-1.5 text-xs rounded-lg whitespace-nowrap hover:bg-slate-50 disabled:!opacity-35 disabled:hover:bg-transparent ${cls || 'text-slate-700'}`}>{children}</button>
  )
}

// 교환 접수 배지 (v4.298.0) — 번호가 EX- 로 시작하면. 유형 · 사진 수는 pm_defect_list 에서
function ExBadge({ d }) {
  const t = d?.ex_type
  return (
    <span data-ex-badge={t || '교환'} title={d ? `${t} 교환 접수 · 사진 ${(d.ex_photos || []).length}장` : '교환 접수'}
      className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${t === '파손' ? 'bg-amber-100 text-amber-800' : 'bg-rose-100 text-rose-700'}`}>
      {t === '파손' ? '💥 파손 교환' : t === '불량' ? '🔁 불량 교환' : '🔁 교환'}{d && (d.ex_photos || []).length ? ` 📷${(d.ex_photos || []).length}` : ''}
    </span>
  )
}

export default function MaterialRequest() {
  const qc = useQueryClient()
  const canEdit = useCanEdit()        // 처리(불출·발주·반려)
  const canReq = useCanRequest()      // 요청 등록 — 조회 계정도 가능
  const [tab, setTab] = useState('list')      // list | new
  const [filter, setFilter] = useState(null)  // null=미완료
  const [mine, setMine] = useRemember('mr.mine', false, (v) => typeof v === 'boolean')      // 내가 등록한 것만
  const [csFilter, setCsFilter] = useRemember('mr.cs', null, (v) => v === null || typeof v === 'string')   // 보던 조건 기억 (v4.191.0)
  const [deptFilter, setDeptFilter] = useRemember('mr.dept', null, (v) => v === null || typeof v === 'string')
  // 담당자가 보기 좋게 (2026-10-06) — 처리자 · 요약 지표로 거르고, 급한 순 구간으로 끊는다
  const [who, setWho] = useState(null)        // null 전체 · '__me' · '__none' · '__etc' · 처리자 이름
  // 보는 순서 (v4.224.0) — 급한 순(구간) · 고객사 · 요청자 · 품번 오름 · 내림. 이 PC 에 기억
  const [liveSort, setLiveSortS] = useState(() => { try { return localStorage.getItem('mrLiveSort') || 'urgent' } catch { return 'urgent' } })
  // 위 칩 줄 — 처리자별 / 고객사별 (v4.224.0)
  const [chipBy, setChipBy] = useState('handler')
  const [custSel, setCustSel] = useState(null)
  const [liveQ, setLiveQ] = useState('')         // 진행 중 찾기 (v4.224.1)
  const [poF, setPoF] = useState(null)   // 품목 표 발주 거르기 (v4.274.0)
  const [liveView, setLiveView] = useRemember('mr.view', 'card', (v) => v === 'card' || v === 'table')   // 요청별 카드 · 품목 표 (v4.235.0)
  const [itGroup, setItGroup] = useRemember('mr.itGroup', true, (v) => typeof v === 'boolean')
  const [itDup, setItDup] = useState(false)
  const setLiveSort = (v) => { setLiveSortS(v); try { localStorage.setItem('mrLiveSort', v) } catch { /* 저장 못 해도 화면은 바뀜 */ } }
  const [kpi, setKpi] = useState(null)        // overdue · readyLate · unassigned · urgent
  // 처음엔 모두 펼친 상태 (2026-10-06 사용자 요청) — 구간 머리줄 · 「품목 모두 접기」로 접는다
  const [secOpen, setSecOpen] = useState({ now: true, week: true, later: true, none: true })
  const [allCards, setAllCards] = useState(true)    // 품목 여러 줄인 요청을 모두 펼칠지
  const [cardOpen, setCardOpen] = useState({})      // 요청번호별로 따로 펼친 것
  const me = useMe()
  const [codeForm, setCodeForm] = useState(null)   // 코드 부여 중인 항목
  // 부서 재배정 — 잘못 온 요청을 다른 팀으로 넘긴다
  const [reassign, setReassign] = useState(null)   // { dept, kind, cuts: {id: mm} }
  // 이력 조회
  const [hFrom, setHFrom] = useState(monthStart())
  const [hTo, setHTo] = useState(today())
  const [hDept, setHDept] = useState(null)
  const [hCs, setHCs] = useState(null)
  const [hStatus, setHStatus] = useState(null)
  const [hQ, setHQ] = useState('')

  // 코드 부여 대기 — 같은 품명끼리 묶여 나온다
  const { data: pendingCodes = [] } = useQuery({
    queryKey: ['pendingCodes'],
    queryFn: async () => {
      const { data } = await supabase.rpc('pm_pending_codes')
      return data || []
    },
    enabled: canEdit,
    staleTime: 60 * 1000,
  })
  const [sel, setSel] = useState({})

  // 요청 입력
  const [head, setHead] = useState({
    urgency: '보통', purpose: '', product_code: '', product_name: '',
    unit_no: '', need_date: '',
    requester_name: '', check_dept: '', customer_code: '',
    req_kind: '',        // 하네스팀일 때만 — 제작 | 절단
    ex_type: '',         // 사용목적 구분 — '' 일반 · 불량 · 파손 (v4.298.0 교환 접수)
  })
  const [rows, setRows] = useState([emptyRow()])
  const formDepts = useItemDepts(rows.map((r) => r.item_id))
  // 교환 접수 사진 — 고를 때 바로 줄여 둔다 { blob, url, size, name } (v4.298.0)
  const [exPhotos, setExPhotos] = useState([])
  const [photoBusy, setPhotoBusy] = useState(false)
  const isEx = !!head.ex_type
  async function addPhotos(files) {
    const fs = [...(files || [])].slice(0, MAX_PHOTOS - exPhotos.length)
    if (!fs.length) { if (files?.length) toastError(`사진은 ${MAX_PHOTOS}장까지입니다`); return }
    setPhotoBusy(true)
    try {
      const out = []
      for (const f of fs) out.push(await shrinkPhoto(f))
      setExPhotos(v => [...v, ...out].slice(0, MAX_PHOTOS))
    } catch (e) { toastError(e.message) }
    finally { setPhotoBusy(false) }
  }
  const dropPhoto = (i) => setExPhotos(v => { const x = v[i]; if (x?.url) URL.revokeObjectURL(x.url); return v.filter((_, k) => k !== i) })
  // 교환 접수 목록 — 목록 배지(불량 · 파손 · 사진 수) · A/S 요청서 (SQL 반영 전이면 빈 것)
  const { data: defectRows = [] } = useQuery({
    queryKey: ['defectList'],
    queryFn: async () => { const { data, error } = await supabase.rpc('pm_defect_list', { p_days: 365 }); if (error) { if (isNoSql(error)) return []; throw error } return data || [] },
    staleTime: 60 * 1000,
  })
  const defectOf = useMemo(() => new Map(defectRows.map(r => [r.id, r])), [defectRows])
  const [barMenu, setBarMenu] = useState(null)   // 버튼 줄 메뉴 — 'print' · 'more' (v4.299.0)
  // ASSY 로 요청 — 그 BOM 부품을 제작구분별로 한꺼번에 가져온다
  const [assyOpen, setAssyOpen] = useState(false)
  const [pasteOpen, setPasteOpen] = useState(false)   // 엑셀 붙여넣기 — 하위 품목 한 번에 (v4.262.0)
  const [assyQ, setAssyQ] = useState('')
  const [assyHits, setAssyHits] = useState([])
  const [assy, setAssy] = useState(null)         // { code, name, part_count }
  const [assyQty, setAssyQty] = useState('1')
  const [mkType, setMkType] = useState('normal') // normal 전장 / harness 하네스
  const assyTimer = useRef(null)
  const [busy, setBusy] = useState(false)
  // v4.104.0 — 확인 창 · 되돌리기 · 빠진 칸 안내
  const [ask, confirmEl] = useConfirm()
  const snack = useUndoSnack(6000)
  const [tried, setTried] = useState(false)     // 「요청 등록」을 한 번 누른 뒤부터 빠진 칸을 그 자리에 표시

  const { data: list = [], isLoading } = useQuery({
    queryKey: ['materialRequests', filter, mine, csFilter, deptFilter],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('pm_request_list',
        { p_status: filter, p_days: 90, p_mine: mine, p_customer: csFilter, p_dept: deptFilter })
      if (error) throw error
      return data || []
    },
    staleTime: 20 * 1000,        // 여러 명이 동시에 처리하므로 짧게 둔다
    refetchInterval: 2 * 60 * 1000,   // v4.151.0 1분 → 2분 (서버 요청 절반 · 창으로 돌아오면 바로 새로 읽음)
    refetchIntervalInBackground: false,   // 화면을 안 보고 있으면 쉰다
    refetchOnWindowFocus: true,
  })

  // 요청 타당성 — 목록 품목 · 입력 중 품목 (v4.234.0)
  const listItemIds = useMemo(() => [...new Set(list.filter(r => r.item_id && !['완료', '반려'].includes(r.status)).map(r => r.item_id))].sort(), [list])
  const { data: mrChk } = useQuery({ queryKey: ['mrCheck', listItemIds.join(',')], queryFn: () => fetchMrCheck(listItemIds), enabled: listItemIds.length > 0, staleTime: 5 * 60 * 1000 })
  const formItemIds = rows.map(r => r.item_id).filter(Boolean).sort()
  const { data: mrStock } = useQuery({
    queryKey: ['mrStock', listItemIds.join(',')], enabled: canEdit && liveView === 'table' && listItemIds.length > 0, staleTime: 60 * 1000,
    queryFn: async () => {
      const m = {}
      for (let i = 0; i < listItemIds.length; i += 150) {
        const { data } = await supabase.from('inventory').select('item_id,qty').in('item_id', listItemIds.slice(i, i + 150))
        ;(data || []).forEach(r => { m[r.item_id] = Number(r.qty) || 0 })
      }
      return m
    },
  })
  // 걸려 있는 구매 발주 (v4.274.0) — 처리 권한(구매팀)에게만 · 진행 중 목록에서
  const { data: cartRows = [] } = useQuery({ queryKey: ['poCart'], queryFn: fetchCart, staleTime: 30 * 1000 })
  const { data: mrPo } = useQuery({
    queryKey: ['mrPo', listItemIds.join(',')], enabled: canEdit && filter === null && listItemIds.length > 0, staleTime: 60 * 1000,
    queryFn: () => fetchOpenPo(listItemIds),
  })
  // 필요량은 거르지 않은 진행 중 목록으로 (내 요청만 · 고객사 · 부서로 거르면 다른 요청 몫이 빠져 적게 잡힌다)
  const { data: openAll } = useQuery({
    queryKey: ['mrOpenAll'], enabled: canEdit && filter === null && !!mrPo, staleTime: 60 * 1000,
    queryFn: async () => { const { data, error } = await supabase.rpc('pm_request_list', { p_status: null, p_days: 90 }); if (error) throw error; return data || [] },
  })
  const poJ = useMemo(() => (mrPo && filter === null ? poJudge(openAll || list, mrPo, cartRows) : null), [openAll, list, mrPo, cartRows, filter])
  const { data: mrChkForm } = useQuery({ queryKey: ['mrCheck', 'form', formItemIds.join(',')], queryFn: () => fetchMrCheck(formItemIds), enabled: formItemIds.length > 0, staleTime: 5 * 60 * 1000 })

  // 휴대폰 — 지표 4칸은 한 줄로 접고, 처리 버튼 줄은 요청을 체크했을 때만 (v4.194.0). 없애지 않고 접기만 한다
  const narrow = useNarrow()
  const [kpiOpenM, setKpiOpenM] = useState(false)

  // ── 처리자 배정 (2026-10-06) — 아무도 안 잡은 요청을 누구 몫인지 정해 둔다 ──
  const { data: handlers = [] } = useQuery({
    queryKey: ['requestHandlers'],
    enabled: canEdit,
    staleTime: 10 * 60 * 1000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('pm_request_handlers')
      if (error) return []          // 함수가 아직 없으면(SQL 전) 배정 칸을 안 보여 준다
      return data || []
    },
  })
  // 고르기 목록은 구매자재팀만 (v4.274.0) — 부서를 모르면(함수 없음) 예전처럼 모두. 지금 맡은 사람 이름은 그대로 보인다
  const { data: deptOf = null } = useQuery({
    queryKey: ['handlerDept'], enabled: canEdit, staleTime: 10 * 60 * 1000,
    queryFn: async () => { const { data, error } = await supabase.rpc('pm_todo_people'); return error ? null : new Map((data || []).map(p => [p.id, String(p.dept || '').trim()])) },
  })
  const handlerOpts = useMemo(() => {
    if (!deptOf) return handlers
    const f = handlers.filter(h => deptOf.get(h.id) === '구매자재')
    return f.length ? f : handlers
  }, [handlers, deptOf])
  // force = 이미 처리자가 있는 줄도 바꾼다 (2026-10-06 재배정)
  async function assignHandler(ids, handlerId, force = false) {
    if (!ids.length || !handlerId) return
    try {
      // 바꾸기가 아니면 예전 함수(인자 2개)로도 되게 p_force 를 안 보낸다
      const { data, error } = await supabase.rpc('pm_request_assign',
        force ? { p_ids: ids, p_handler: handlerId, p_force: true } : { p_ids: ids, p_handler: handlerId })
      if (error) throw error
      const r = Array.isArray(data) ? data[0] : data
      const upd = Number(r?.updated ?? 0), skip = Number(r?.skipped ?? 0)
      const nm = handlers.find(h => h.id === handlerId)?.name || ''
      if (!upd) toastError(force ? '바꿀 줄이 없습니다 — 이미 그 사람이거나 끝난 요청입니다' : '배정할 줄이 없습니다 — 이미 처리자가 있거나 끝난 요청입니다')
      else toastSuccess(`${nm} 에게 ${n(upd)}줄 배정${skip && !force ? ` · ${n(skip)}줄은 이미 처리자가 있어 그대로` : ''}`)
      setSel({})
      qc.invalidateQueries({ queryKey: ['materialRequests'] })
    } catch (e) {
      toastError(/pm_request_assign|schema cache|Could not find/i.test(e.message || '')
        ? `SQL ${force ? 'pm_request_reassign_handler_261006' : 'pm_request_assign_261006'} 을 먼저 실행하세요` : '배정 실패: ' + e.message)
    }
  }
  // 고른 줄만 다른 담당자에게 넘기기 (v4.270.0) — 되묻지 않고 바로, 대신 되돌리기
  //   되돌리기는 줄마다 원래 처리자에게. 원래 비어 있던 줄은 비울 길이 없어 그 줄이 섞이면 되돌리기를 안 보인다
  const [handing, setHanding] = useState(false)
  async function handOver(rows, handlerId) {
    const nm = handlers.find(h => h.id === handlerId)?.name || ''
    const go = rows.filter(r => !['완료', '반려'].includes(r.status) && String(r.handler || '').trim() !== nm)
    if (!go.length) { toastError(`고른 줄은 이미 ${nm} 담당입니다`); return }
    if (handing) return
    setHanding(true)
    try {
      const assign = async (ids, to) => {
        const { data, error } = await supabase.rpc('pm_request_assign', { p_ids: ids, p_handler: to, p_force: true })
        if (error) throw error
        return Number((Array.isArray(data) ? data[0] : data)?.updated ?? 0)
      }
      const upd = await assign(go.map(r => r.id), handlerId)
      setSel(s2 => { const x = { ...s2 }; go.forEach(r => delete x[r.id]); return x })   // 다른 카드에서 고른 것은 그대로
      qc.invalidateQueries({ queryKey: ['materialRequests'] })
      if (!upd) { toastError('넘긴 줄이 없습니다 — 이미 그 사람이거나 끝난 요청입니다'); return }
      const back = new Map()
      go.forEach(r => { const id = handlers.find(h => h.name === String(r.handler || '').trim())?.id || ''; if (!back.has(id)) back.set(id, []); back.get(id).push(r.id) })
      const canUndo = upd === go.length && !back.has('')
      const msg = `${nm} 에게 ${n(upd)}줄을 넘겼습니다${upd < go.length ? ` · ${n(go.length - upd)}줄은 그대로` : ''}`
      if (!canUndo) { toastSuccess(msg); return }
      snack.show(msg, async () => {
        try {                                    // 실패하면 던진다 — 알림은 되돌리기 쪽에서
          let done = 0
          for (const [id, ids] of back) done += await assign(ids, id)
          if (done < upd) throw new Error(`${n(upd)}줄 중 ${n(done)}줄만 되돌아갔습니다 — 그 사이 처리된 줄이 있습니다`)
        } finally { qc.invalidateQueries({ queryKey: ['materialRequests'] }) }
      })
    } catch (e) {
      toastError('넘기지 못했습니다: ' + e.message)
      qc.invalidateQueries({ queryKey: ['materialRequests'] })
    } finally { setHanding(false) }
  }
  // 진행 중 목록에서만 구간 · 지표를 쓴다 (완료 · 반려 · 전체는 예전처럼 한 줄 목록)
  const liveTab = filter === null
  // 완료 · 반려 · 전체 탭 — 검색 · 처리유형 · 정렬 (v4.82.0)
  const [dQ, setDQ] = useState('')
  const [dType, setDType] = useState(null)
  const [dSort, setDSort] = useState('handled')
  const reqView = useMemo(
    () => buildView(list, { who: liveTab ? who : null, kpi: liveTab ? kpi : null, me: me?.name || '', sort: liveTab ? liveSort : 'urgent', cust: liveTab ? custSel : null, q: liveTab ? liveQ : '' }),
    [list, who, kpi, me?.name, liveTab, liveSort, custSel, liveQ])
  // 진행 중에는 화면에 보이는 줄만 — 체크한 뒤 남에게 넘어가 안 보이게 된 줄까지 처리하지 않게 (v4.270.0)
  const checked = (liveTab ? reqView.shown.flatMap(g => g.items) : list).filter(r => sel[r.id])
  const hasEx = checked.some(r => String(r.req_no || '').startsWith('EX-'))   // 교환 접수가 끼어 있으면 출력 ▾ 에 A/S 표시
  const doneV = useMemo(() => doneView(reqView.groups, { q: dQ, type: dType, sort: dSort }), [reqView, dQ, dType, dSort])

  // ── 내가 낸 요청 중 아직 안 본 알림 ──
  //   반려하거나 부서를 넘겨도 요청자는 찾아보지 않으면 모른다.
  //   목록 조회(p_status null)는 반려를 빼고 오므로 따로 부른다.
  const { data: notices = [] } = useQuery({
    queryKey: ['requestNotice'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('pm_request_list',
        { p_status: '전체', p_days: 180, p_mine: true, p_customer: null, p_dept: null })
      if (error) throw error
      return (data || []).filter(r => r.notice_at && !r.notice_seen_at)
    },
    staleTime: 60 * 1000,
  })

  async function seenNotice(ids) {
    try {
      const { error } = await supabase.rpc('pm_request_notice_seen',
        { p_ids: ids, p_clear: false })
      if (error) throw error
      qc.invalidateQueries({ queryKey: ['requestNotice'] })
      qc.invalidateQueries({ queryKey: ['menuAlerts'] })
    } catch (e) { toastError('확인 처리 실패: ' + e.message) }
  }

  // ── 이력 ──
  //   목록은 90일·미완료 위주라 지난 것을 찾을 수 없다.
  //   이력은 기간을 직접 잡아 조회한다. 탭을 열 때만 부른다.
  const { data: hist = [], isFetching: hBusy } = useQuery({
    queryKey: ['requestHistory', hFrom, hTo, hDept, hCs],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('pm_request_history', {
        p_from: hFrom || null, p_to: hTo || null,
        p_dept: hDept, p_customer: hCs,
      })
      if (error) throw error
      return data || []
    },
    enabled: tab === 'hist',
    staleTime: 60 * 1000,
  })

  // 상태·검색어는 다시 조회하지 않고 화면에서 거른다
  const histRows = hist.filter(r => {
    if (hStatus && r.status !== hStatus) return false
    const k = hQ.trim().toLowerCase()
    if (!k) return true
    return [r.std_code, r.item_name, r.maker, r.maker_code,
            r.requester, r.purpose, r.req_no, r.product_code]
      .some(v => String(v || '').toLowerCase().includes(k))
  })

  // 머리글을 누르면 그 칸으로 정렬 (한 번 더 누르면 반대로) — 요청번호 순 등 (v4.132.0)
  //   같은 값끼리는 원래 차례(요청일 최근 순)를 지킨다. 엑셀도 화면 차례 그대로
  const { sorted: histSorted, sortKey: hSortKey, sortDir: hSortDir, onSort: hOnSort } = useTableSort(histRows, {
    accessors: { handle_memo: (r) => (r.status === '반려' ? rejectReasonOf(r) : r.handle_memo) },
  })

  // 월별 묶음 — 몇 건이 어떻게 끝났는지
  const histMonths = (() => {
    const m = new Map()
    for (const r of histRows) {
      const k = ym(r.req_date)
      if (!k) continue
      let b = m.get(k)
      if (!b) { b = { ym: k, cnt: 0, done: 0, rej: 0, open: 0 }; m.set(k, b) }
      b.cnt++
      if (r.status === '완료') b.done++
      else if (r.status === '반려') b.rej++
      else b.open++
    }
    return [...m.values()].sort((a, b) => (a.ym < b.ym ? 1 : -1))
  })()

  // ── 품목 검색 ──
  const [searchIdx, setSearchIdx] = useState(null)
  const [q, setQ] = useState('')
  const [hits, setHits] = useState([])
  const timer = useRef(null)
  const searchSeq = useRef(0)

  const doSearch = useCallback((v) => {
    setQ(v)
    clearTimeout(timer.current)
    if (v.trim().length < 2) { setHits([]); return }
    const seq = ++searchSeq.current
    timer.current = setTimeout(async () => {
      const t = v.trim()
      // 품번·품명·제조사품번 어느 쪽으로도 찾을 수 있게 한다
      const { data, error } = await supabase.from('items')
        .select('id,std_code,name,unit,manufacturer,manufacturer_code,dept')
        .or(ilikeAny(['std_code', 'name', 'manufacturer_code', 'manufacturer'], t))
        .limit(15)
      if (seq !== searchSeq.current) return   // 늦게 온 옛 검색 결과가 최신 결과를 덮지 않게
      if (error) { toastError('검색 실패: ' + error.message); setHits([]); return }
      setHits(data || [])
    }, 300)
  }, [])

  function pickItem(it) {
    setRows(v => v.map((r, i) => i === searchIdx ? {
      ...r, item_id: it.id, std_code: it.std_code, item_name: it.name,
      maker: it.manufacturer || '', maker_code: it.manufacturer_code || '',
      unit: it.unit || 'EA',
    } : r))
    setSearchIdx(null); setQ(''); setHits([])
  }

  const searchAssy = useCallback((v) => {
    setAssyQ(v)
    clearTimeout(assyTimer.current)
    if (v.trim().length < 2) { setAssyHits([]); return }
    assyTimer.current = setTimeout(async () => {
      const { data } = await supabase.rpc('pm_assy_search', { p_q: v.trim(), p_limit: 15 })
      setAssyHits(data || [])
    }, 300)
  }, [])

  // ASSY 자재 요청 — 부품을 낱개로 펼치지 않고 한 건으로 등록한다.
  //
  //   "어느 ASSY 의 전장(또는 하네스) 자재가 필요하다" 만 전달하면
  //   담당자가 BOM 을 보고 불출하므로, 요청자가 47줄을 확인할 필요가 없다.
  //   부품 종수와 부족 수만 참고로 보여준다.
  async function loadAssyParts(a, type, qty) {
    setBusy(true)
    try {
      const { data, error } = await supabase.rpc('pm_assy_parts', {
        p_code: a.code, p_make_type: type, p_qty: Number(qty) || 1,
      })
      if (error) throw error
      if (!data?.length) { toastError('해당 구분의 부품이 없습니다'); return }

      const label = type === 'harness' ? '하네스' : '전장'

      setRows(v => [{
        key: Math.random().toString(36).slice(2),
        item_id: null,
        std_code: a.code,
        item_name: `${a.name || a.code} — ${label} 자재 일체`,
        maker: '', maker_code: '',
        qty: String(Number(qty) || 1), unit: '대분', reason: '',
        _assy: true, _parts: data.length,
      }, ...v.filter(r => !r._assy && (r.std_code || r.item_name))])
      // 이미 다른 PD 의 줄이 있으면 대상 제품은 그대로 둔다 (ASSY 줄에 ASSY 번호가 남는다)
      if (!(head.product_code && head.product_code !== a.code && rows.some(r => !r._assy && (r.std_code || r.item_name)))) setHead(h => ({
        ...h,
        product_code: a.code,
        product_name: a.name || '',
        purpose: h.purpose || `${a.code} ${label} 자재 요청`,
      }))
      toastSuccess(`${a.code} ${label} 자재 — 부품 ${data.length}종`)
    } catch (e) {
      toastError('불러오기 실패: ' + e.message)
    } finally { setBusy(false) }
  }

  // 붙여넣은 하위 품목을 요청 줄로 — 빈 줄은 치우고, 이미 있는 품목이면 수량을 더한다 (v4.262.0)
  function applyPaste({ rows: add, parent, parentName, sets, left }) {
    const base = rows.filter(r => r.std_code || r.item_name)      // 이미 적은 줄 · ASSY 줄은 그대로 둔다
    const other = !!(parent && head.product_code && head.product_code !== parent && base.length)   // 다른 PD 것을 더 붙임 → 대상 제품은 그대로, 줄 사유에 적는다
    const out = base.map(r => ({ ...r }))
    let merged = 0
    for (const a0 of add) {
      const a = other ? { ...a0, reason: `상위 ${parent}` } : a0
      // 절단은 길이가 다를 수 있어 합치지 않는다
      const f = a.item_id && !isCut && !other ? out.find(r => r.item_id === a.item_id && !r._assy) : null
      if (f) { f.qty = String(Math.round(((Number(f.qty) || 0) + Number(a.qty)) * 1000) / 1000); merged++ } else out.push(a)
    }
    setRows(out.length ? out : [emptyRow()])
    if (parent && !other) setHead(h => ({ ...h, product_code: parent, product_name: parentName || (h.product_code === parent ? h.product_name : ''), purpose: h.purpose || `${parent} 하위 자재 요청${sets > 1 ? ` (${sets}대)` : ''}` }))
    setPasteOpen(false)
    toastSuccess(`${n(add.length)}품목을 넣었습니다${merged ? ` · ${merged}품목은 있던 줄에 더함` : ''}${left ? ` · ${left}줄은 빠짐` : ''} — 확인하고 「요청 등록」을 누르세요`)
  }

  // 빠진 칸 — 한꺼번에 찾아 그 칸 아래에 적는다 (예전엔 위에 알림 하나씩)
  const isCut = head.check_dept === '하네스팀' && head.req_kind === '절단'
  const formErrs = () => {
    const e = {}
    const valid = rows.filter(r => (r.std_code || r.item_name) && Number(r.qty) > 0)
    if (!head.requester_name.trim()) e.requester = '요청자 이름을 넣어 주세요'
    if (!head.check_dept) e.dept = '어느 부서가 확인할지 골라 주세요'
    else if (head.check_dept === '하네스팀' && !head.req_kind) e.kind = '제작 · 절단 · 자재 중 하나를 골라 주세요'
    if (!head.purpose.trim()) e.purpose = isEx ? '언제 · 어디서 · 어떤 증상인지 적어 주세요 — 업체 A/S 요청서에 그대로 들어갑니다' : '무엇에 쓰는지 적어 주세요 — 처리 순서를 정할 때 봅니다'
    if (isEx && !exPhotos.length) e.photos = '불량·파손 부위 사진을 첨부해 주세요'
    if (!valid.length) e.items = rows.some(r => r.std_code || r.item_name) ? '수량을 넣어 주세요' : '품목을 찾아 고르고 수량을 넣어 주세요 (못 찾으면 품명만 적어도 됩니다)'
    else if (rows.filter(r => r.std_code || r.item_name).length > valid.length) e.items = `수량이 없는 품목이 ${rows.filter(r => r.std_code || r.item_name).length - valid.length}개 있습니다 — 수량을 넣거나 줄을 빼 주세요`
    else if (isCut && valid.some(r => !(Number(r.cut_mm) > 0))) e.cut = '절단은 품목마다 총 절단길이(mm)를 적어 주세요'
    else if (isEx && valid.length > 1) e.items = `교환 접수는 품목 한 줄씩입니다 — 지금 ${valid.length}줄. 나머지는 따로 접수해 주세요`
    return e
  }
  const ferr = tried ? formErrs() : {}
  const errCls = (k) => (ferr[k] ? ' !border-rose-400 ring-2 ring-rose-100' : '')
  const FErr = ({ k }) => (ferr[k] ? <p className="text-[11px] font-bold text-rose-600 mt-1" data-field-error={k}>{ferr[k]}</p> : null)

  async function submit() {
    const valid = rows.filter(r => (r.std_code || r.item_name) && Number(r.qty) > 0)
    const errs = formErrs()
    if (Object.keys(errs).length) {
      setTried(true)
      setTimeout(() => document.querySelector('[data-field-error]')?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 30)
      return
    }
    setBusy(true)
    try {
      const payload = valid.map(r => ({
        urgency: head.urgency, purpose: head.purpose,
        requester_name: head.requester_name, check_dept: head.check_dept,
        customer_code: head.customer_code,
        req_kind: head.check_dept === '하네스팀' ? (head.req_kind || null) : null,
        cut_mm: head.check_dept === '하네스팀' && head.req_kind === '절단'
          ? (Number(r.cut_mm) || null) : null,
        // 좌·우 탈피 길이 (선택) — 절단일 때만
        strip_l_mm: head.check_dept === '하네스팀' && head.req_kind === '절단'
          ? (Number(r.strip_l_mm) || null) : null,
        strip_r_mm: head.check_dept === '하네스팀' && head.req_kind === '절단'
          ? (Number(r.strip_r_mm) || null) : null,
        product_code: head.product_code, product_name: head.product_name,
        unit_no: head.unit_no, need_date: head.need_date || null,
        item_id: r.item_id, std_code: r.std_code, item_name: r.item_name,
        maker: r.maker, maker_code: r.maker_code,
        qty: Number(r.qty), unit: r.unit, reason: r.reason,
      }))
      if (isEx) {
        // 교환 접수 — 사진 먼저 올리고, 번호(EX-…)는 서버가 매긴다. 사진 없거나 2줄 이상이면 서버도 거절
        let paths
        try { paths = await uploadPhotos(exPhotos) } catch (e) { throw new Error(isNoSql(e) ? '교환 접수는 아직 준비 중입니다 (SQL 반영 전) — 일반 자재요청으로 등록하거나 구매자재팀에 알려 주세요' : `사진 올리기 실패 — ${e.message}`) }
        const { data: no, error } = await supabase.rpc('pm_request_create_ex', { p_row: payload[0], p_type: head.ex_type, p_photos: paths })
        if (error) throw (isNoSql(error) ? new Error('교환 접수는 아직 준비 중입니다 (SQL 반영 전)') : error)
        toastSuccess(`${head.ex_type} 교환 접수 ${no} — 구매자재팀에 전달됩니다`)
        qc.invalidateQueries({ queryKey: ['defectList'] })
      } else {
        const { data, error } = await supabase.rpc('pm_request_create', { p_rows: payload })
        if (error) throw error
        toastSuccess(`${n(data)}건 요청 등록 — 구매자재팀에 전달됩니다`)
      }
      setRows([emptyRow()]); setAssy(null)
      exPhotos.forEach(p => p.url && URL.revokeObjectURL(p.url)); setExPhotos([])   // 일반으로 바꿔 등록해도 사진은 비운다
      setHead({ urgency: '보통', purpose: '', product_code: '', product_name: '', unit_no: '', need_date: '', requester_name: '', check_dept: '', customer_code: '', req_kind: '', ex_type: '' })
      setTried(false)
      setTab('list')
      qc.invalidateQueries({ queryKey: ['materialRequests'] })
      qc.invalidateQueries({ queryKey: ['todoList'] }); qc.invalidateQueries({ queryKey: ['ctReqPending'] })
    } catch (e) {
      toastError('등록 실패: ' + e.message)
    } finally { setBusy(false) }
  }

  // 처리 결과를 공통으로 안내한다
  function report(r, okWord, keepSel = false) {
    const done = Number(r?.done ?? 0), failed = Number(r?.failed ?? 0)
    if (failed > 0) toastError(`${n(done)}건 ${okWord} · ${failed}건 실패 — ${r?.note || ''}`)
    else if (okWord) toastSuccess(`${n(done)}건 ${okWord}`)
    // 한 건만 처리했으면 체크해 둔 것을 지우지 않는다 — 이어서 다른 건을 처리한다
    if (!keepSel) setSel({})
    qc.invalidateQueries({ queryKey: ['materialRequests'] })
    qc.invalidateQueries({ queryKey: ['requestNotice'] })
    qc.invalidateQueries({ queryKey: ['menuAlerts'] })
    qc.invalidateQueries({ queryKey: ['todoList'] }); qc.invalidateQueries({ queryKey: ['ctReqPending'] })
  }

  // 불출 — 재고에서 실제로 빼고 출고 이력을 남긴다.
  //   force 는 장부에 없어도 진행한다. 실물은 있는데 입고 처리가
  //   안 됐거나 실사가 안 맞는 경우가 있어 필요하다. 재고는 음수가 된다.
  // 한 건만 불출하는 경우가 잦다.
  //   품목 줄의 [불출] 을 누르면 그 줄만, 위쪽 버튼은 체크한 것을 한꺼번에.
  // 남은 수량 — 일부 불출된 줄은 이미 낸 만큼 뺀다 (v4.123.0)
  const leftOf = (r) => Math.max(0, (Number(r?.qty) || 0) - (Number(r?.issued_qty) || 0))
  const isPartial = (r) => (Number(r?.issued_qty) || 0) > 0 && r?.status !== '완료' && r?.status !== '반려'

  // 한 줄 불출 — 수량을 정해 일부만 낼 수 있다 (v4.123.0)
  //   100개 요청에 50개만 내면 불출 50/100, 요청은 진행 중으로 남고 다음에 남은 수량을 이어서 낸다.
  //   재고가 모자라면 강제로 낼지 한 번 더 묻는다.
  async function issueOne(r) {
    const left = leftOf(r)
    if (!(left > 0)) return
    const m = await ask({
      title: `${r.std_code || r.item_name || '이 품목'} 불출`,
      desc: `요청 ${n(r.qty)}${r.unit || ''}${isPartial(r) ? ` · 이미 불출 ${n(r.issued_qty)}` : ''} · 남은 ${n(left)}${r.unit || ''}\n일부만 내면 나머지는 진행 중으로 남고, 다음에 이어서 불출합니다.`,
      items: [`${r.req_no || ''}${r.requester ? ` · ${r.requester}` : ''}${r.purpose ? ` · ${r.purpose}` : ''}`],
      input: {
        type: 'number', label: '불출 수량', value: String(left),
        help: `1 ~ ${n(left)} — 재고에서 이 수량만큼 빠집니다`,
        validate: (v) => {
          const q = Number(v)
          if (!v || !Number.isFinite(q) || q <= 0) return '불출 수량을 0보다 크게 넣어 주세요'
          if (q > left) return `남은 수량(${n(left)})보다 많이 낼 수 없습니다`
          return ''
        },
      },
      okText: '불출 처리',
    })
    if (!m) return
    const qty = Number(m.value)
    const run = async (force) => {
      const { data, error } = await supabase.rpc('pm_request_issue_part', { p_id: r.id, p_qty: qty, p_force: force })
      if (error) {
        if (error.code === 'PGRST202' || /pm_request_issue_part/.test(error.message || '')) throw new Error('자재요청_부분불출_반영 SQL 을 먼저 실행해 주세요')
        throw error
      }
      return Array.isArray(data) ? data[0] : data
    }
    try {
      let res = await run(false)
      if (Number(res?.failed) > 0 && /재고 부족/.test(res?.note || '')) {
        const go = await ask({ title: '재고가 모자랍니다 — 강제로 불출할까요?', desc: `${res.note}\n실물은 있는데 입고 처리가 안 된 경우에만 진행하세요. 재고가 마이너스가 되고, 나중에 입고나 실사로 바로잡아야 합니다.`, okText: '강제 불출', danger: true })
        if (!go) return
        res = await run(true)
      }
      if (Number(res?.failed) > 0) { toastError(`불출 실패 — ${res?.note || ''}`); return }
      const remain = Number(res?.remain) || 0
      toastSuccess(remain > 0 ? `${n(qty)}${r.unit || ''} 불출 · 남은 ${n(remain)} (진행 중)` : `${n(qty)}${r.unit || ''} 불출 · 완료`)
      report({ done: 1, failed: 0 }, '', true)
      qc.invalidateQueries({ queryKey: ['inventory'] })
    } catch (e) { toastError('불출 실패: ' + e.message) }
  }

  async function doIssue(force = false, only = null) {
    if (only && !force) return issueOne(only)
    const ids = only ? [only.id] : checked.map(r => r.id)
    if (!ids.length) return
    const what = only
      ? `${only.std_code || only.item_name || '이 품목'} 1건`
      : `${ids.length}건`
    // 위쪽 「불출 처리」는 늘 강제 (v4.299.0 교한) — 창 문구는 일반 불출처럼, 모자라면 마이너스가 된다는 것만 알림
    if (!(await ask({ title: `${what}을 불출 처리할까요?`,
      desc: force ? '재고에서 빼고 출고 이력을 남깁니다. 재고가 모자라도 진행하며 그만큼 재고가 마이너스로 보입니다 — 나중에 입고 · 실사로 맞춰집니다.'
        : '재고에서 실제로 빼고 출고 이력을 남깁니다. 재고가 모자란 건은 처리되지 않고 사유가 표시됩니다.',
      items: (only ? [only] : checked).slice(0, 5).map(r => `${r.std_code || r.item_name || '-'} · ${isPartial(r) ? `남은 ${n(leftOf(r))}/${n(r.qty)}` : n(r.qty)}${r.unit || ''}${r.req_no ? ` · ${r.req_no}` : ''}`),
      more: only ? 0 : Math.max(0, checked.length - 5),
      okText: '불출 처리' }))) return
    try {
      const { data, error } = await supabase.rpc('pm_request_issue',
        { p_ids: ids, p_force: force })
      if (error) throw error
      const r = Array.isArray(data) ? data[0] : data
      const forced = Number(r?.forced ?? 0)
      report(r, forced > 0 ? `불출 완료 (재고 모자라 마이너스 ${forced}건)` : '불출 완료', !!only)
      qc.invalidateQueries({ queryKey: ['inventory'] })
    } catch (e) { toastError('불출 실패: ' + e.message) }
  }

  // 발주 담기 — 바로 만들지 않고 담기함에 넣는다.
  //   납기·구매처·단가를 채운 뒤 담기함에서 한꺼번에 등록한다 (PoCart.jsx).
  const [cartOpen, setCartOpen] = useState(false)
  async function doOrder(onlyNeed = false) {
    if (!checked.length) return
    const noCode = checked.filter(r => !r.item_id).length
    let rows = checked
    if (poJ) {   // 걸린 발주 · 재고를 빼고 모자란 만큼만 (v4.274.0)
      const need = shortRows(checked, poJ)
      const has = checked.filter(r => r.item_id && ['ok', 'late', 'short'].includes(poJ.get(r.item_id)?.kind))
      if (onlyNeed) rows = need
      else if (has.length) {
        const r = await ask({
          title: `고른 ${n(checked.length)}줄 중 ${n(has.length)}줄은 이미 발주가 있습니다`,
          desc: '모자란 만큼만 담으면 재고 · 걸린 발주 잔량 · 이미 담기함에 있는 수량을 뺀 수량만 담깁니다. Esc 를 누르면 아무것도 안 담습니다.',
          items: has.slice(0, 6).map(x => { const j = poJ.get(x.item_id); return `${x.std_code || x.item_name} — 잔량 ${n(j.rem)}${j.eta ? ` · 입고 ${j.eta.slice(5).replace('-', '/')}${j.late ? ' (지남)' : ''}` : ''}${j.short ? ` · ${n(j.short)} 부족` : ''}` }),
          more: Math.max(0, has.length - 6),
          okText: `요청 수량 다 담기 (${n(checked.length)}줄)`, cancelText: `모자란 만큼만 (${n(need.length)}줄)`,
        })
        if (r === null) return
        if (!r) rows = need   // v4.311.9 기본(확인) = 다 담기 · 취소 = 모자란 만큼만
      }
      if (!rows.length) { toastError('고른 줄은 재고나 걸린 발주로 충분합니다 — 담을 것이 없습니다'); return }
    }
    try {
      const { added, skipped } = await addToCart(rows)
      qc.invalidateQueries({ queryKey: ['poCart'] })
      setSel({})
      toastSuccess(`${added}건 담았습니다${skipped ? ` · 기준코드 없는 ${skipped}건 제외` : ''} — 🛒 담기함에서 납기·구매처를 채우세요`)
      if (!noCode) setCartOpen(true)
    } catch (e) { toastError('발주 담기 실패: ' + e.message) }
  }

  // 불출 가능일 회신.
  //   현장은 "언제 준비되나" 를 몰라 계속 물어봐야 했다.
  //   품목마다 다르다 — 재고가 있으면 오늘, 발주가 걸리면 몇 주 뒤다.
  const [readyForm, setReadyForm] = useState(null)   // { ids, rows, date, memo }

  function openReady() {
    if (!checked.length) return
    const movable = checked.filter(r => r.status !== '완료' && r.status !== '반려')
    if (!movable.length) { toastError('이미 처리된 건에는 넣을 수 없습니다'); return }
    const g = poJ && !movable[0].ready_date ? readyGuess(movable, poJ) : { date: '', why: '' }   // 재고 · 걸린 발주로 짐작 (v4.274.0)
    setReadyForm({
      ids: movable.map(r => r.id),
      rows: movable,
      date: movable[0].ready_date || g.date,
      hint: g.date ? g.why : '',
      memo: '',
      blocked: checked.length - movable.length,
    })
  }

  async function saveReady(clear = false) {
    const f = readyForm
    if (!f) return
    if (!clear && !f.date) { toastError('불출 가능일을 넣으세요'); return }
    setBusy(true)
    try {
      const { data, error } = await supabase.rpc('pm_request_ready', {
        p_ids: f.ids, p_date: clear ? null : f.date, p_memo: f.memo.trim() || null,
      })
      if (error) throw error
      const r = Array.isArray(data) ? data[0] : data
      const upd = Number(r?.updated ?? 0)
      if (Number(r?.skipped ?? 0) > 0) toastError(`${n(upd)}건 회신 · ${r?.note || ''}`)
      else toastSuccess(clear ? `${n(upd)}건 예정일 지움` : `${n(upd)}건 → ${f.date} 불출 예정`)
      setReadyForm(null)
      setSel({})
      qc.invalidateQueries({ queryKey: ['materialRequests'] })
      qc.invalidateQueries({ queryKey: ['requestHistory'], exact: false })
      qc.invalidateQueries({ queryKey: ['requestNotice'] })
      qc.invalidateQueries({ queryKey: ['menuAlerts'] })
    } catch (e) {
      toastError('회신 실패: ' + e.message)
    } finally { setBusy(false) }
  }

  // 부서 재배정 — 잘못 온 요청을 다른 팀으로 넘긴다.
  //   하네스팀 일인데 구매자재팀으로 오는 일이 잦다.
  //   이미 끝난 건(완료·반려)은 넘기지 않는다 — 이력이 꼬인다.
  function openReassign() {
    if (!checked.length) return
    const blocked = checked.filter(r => r.status === '완료' || r.status === '반려')
    if (blocked.length === checked.length) {
      toastError('이미 처리된 건은 부서를 바꿀 수 없습니다')
      return
    }
    // 넘길 수 있는 것만 남긴다
    const movable = checked.filter(r => r.status !== '완료' && r.status !== '반려')
    const to = movable[0].check_dept === '하네스팀' ? '구매자재팀' : '하네스팀'
    setReassign({
      dept: to, kind: to === '하네스팀' ? '제작' : '',
      cuts: Object.fromEntries(movable.map(r => [r.id, r.cut_mm ?? ''])),
      ids: movable.map(r => r.id),
      rows: movable,
      blocked: blocked.length,
    })
  }

  async function doReassign() {
    const rq = reassign
    if (!rq) return
    if (rq.dept === '하네스팀' && !rq.kind) { toastError('요청 종류를 선택하세요'); return }
    if (rq.dept === '하네스팀' && rq.kind === '절단'
        && rq.rows.some(r => !(Number(rq.cuts[r.id]) > 0))) {
      toastError('절단은 품목마다 길이(mm)를 입력하세요'); return
    }
    setBusy(true)
    try {
      const { data, error } = await supabase.rpc('pm_request_reassign', {
        p_ids: rq.ids,
        p_dept: rq.dept,
        p_kind: rq.dept === '하네스팀' ? rq.kind : null,
        p_cuts: rq.dept === '하네스팀' && rq.kind === '절단'
          ? rq.rows.map(r => ({ id: r.id, mm: Number(rq.cuts[r.id]) || null }))
          : null,
      })
      if (error) throw error
      const r = Array.isArray(data) ? data[0] : data
      const upd = Number(r?.updated ?? 0)
      const skip = Number(r?.skipped ?? 0)
      if (skip > 0) toastError(`${n(upd)}건 이동 · ${r?.note || `${skip}건 건너뜀`}`)
      else toastSuccess(`${n(upd)}건 → ${rq.dept}`)
      setReassign(null)
      setSel({})
      qc.invalidateQueries({ queryKey: ['materialRequests'] })
      qc.invalidateQueries({ queryKey: ['requestHistory'], exact: false })
      qc.invalidateQueries({ queryKey: ['requestNotice'] })
      qc.invalidateQueries({ queryKey: ['menuAlerts'] })
      qc.invalidateQueries({ queryKey: ['todoList'] }); qc.invalidateQueries({ queryKey: ['ctReqPending'] })
    } catch (e) {
      toastError('부서 변경 실패: ' + e.message)
    } finally { setBusy(false) }
  }

  // 이력 엑셀 — 화면에 보이는 그대로 뽑는다.
  //   예전에는 prompt 로 시작일만 묻고 바로 파일이 떨어져서
  //   무엇이 나올지 보고 뽑을 수가 없었다.
  const [xlBusy, setXlBusy] = useState(false)
  async function exportHistory() {
    if (!histRows.length) { toastError('내보낼 이력이 없습니다'); return }
    setXlBusy(true)
    try {
      const data = histSorted

      const rows = data.map(r => ({
        '요청번호': r.req_no || '',
        '요청일': r.req_date || '',
        '상태': r.status || '',
        '긴급도': r.urgency || '',
        '확인부서': r.check_dept || '',
        '종류': r.req_kind || '',
        '총 절단길이(mm)': r.cut_mm ?? '',
        '좌 탈피(mm)': r.strip_l_mm ?? '',
        '우 탈피(mm)': r.strip_r_mm ?? '',
        '고객사': r.customer_code || '',
        '요청자': r.requester || '',
        '사용목적': r.purpose || '',
        '대상제품': r.product_code || '',
        '호기': r.unit_no || '',
        '기준코드': r.std_code || '',
        '품명': r.item_name || '',
        '제조사': r.maker || '',
        '제조사품번': r.maker_code || '',
        '요청수량': Number(r.qty) || 0,
        '단위': r.unit || '',
        '필요일': r.need_date || '',
        '불출예정일': r.ready_date || '',
        '사유': r.reason || '',
        '처리자': r.handler || '',
        '처리유형': r.handle_type || '',
        '처리일시': r.handled_at ? kstDT(r.handled_at) : '',
        '불출수량': r.issued_qty ?? '',
        '처리메모': r.handle_memo || '',
      }))
      const ws = XLSX.utils.json_to_sheet(rows)
      // 위 rows 의 열 순서와 개수가 정확히 같아야 한다 (25개)
      ws['!cols'] = [{ wch: 14 }, { wch: 11 }, { wch: 8 }, { wch: 7 }, { wch: 11 },
                     { wch: 7 }, { wch: 9 },
                     { wch: 9 }, { wch: 10 }, { wch: 30 }, { wch: 16 }, { wch: 10 },
                     { wch: 16 }, { wch: 32 }, { wch: 16 }, { wch: 18 },
                     { wch: 9 }, { wch: 6 }, { wch: 11 }, { wch: 20 },
                     { wch: 10 }, { wch: 9 }, { wch: 17 }, { wch: 9 }, { wch: 20 }, { wch: 11 }]
      const wb = XLSX.utils.book_new()
      XLSX.utils.book_append_sheet(wb, ws, '자재요청이력')
      XLSX.writeFile(wb, `자재요청이력_${todayISO()}.xlsx`)
      toastSuccess(`${n(rows.length)}건 내보냄`)
    } catch (e) {
      toastError('내보내기 실패: ' + e.message)
    } finally { setXlBusy(false) }
  }

  // 요청서 출력.
  //   선택한 요청을 종이로 뽑아 창고를 돌 때 쓴다.
  //   위치순으로 나오고 확인칸이 있어 꺼내면서 표시할 수 있다.
  // 목록 엑셀 — 지금 화면에 걸린 조건 그대로 · 출력용 양식 (v4.74.0)
  //   진행 중이면 구간(지금 볼 것 → …)과 처리자 · 요약 지표 조건까지. 접어 둔 구간도 포함한다.
  const [listXlBusy, setListXlBusy] = useState(false)
  async function exportList() {
    const rowsAll = liveTab ? reqView.shown.flatMap(g => g.items) : list
    if (!rowsAll.length) { toastError('내보낼 요청이 없습니다'); return }
    setListXlBusy(true)
    try {
      // 보관 위치 — 창고에서 들고 다니며 꺼내기 좋게
      const ids = [...new Set(rowsAll.map(r => r.item_id).filter(Boolean))]
      const locOf = new Map()
      for (let i = 0; i < ids.length; i += 300) {
        const { data, error } = await invIn('item_id,location', ids.slice(i, i + 300))
        if (error) break            // 위치를 못 읽어도 엑셀은 나간다 (위치 칸만 빈다)
        ;(data || []).forEach(x => { if (x.location) locOf.set(x.item_id, x.location) })
      }
      const statusL = { null: '진행 중', 완료: '완료', 반려: '반려', 전체: '전체' }[String(filter)] || '진행 중'
      const KPI_L = { overdue: '필요일 지남', readyLate: '불출 예정일 지남', unassigned: '미배정', urgent: '긴급' }
      const whoL = !liveTab || who === null ? '' : who === '__me' ? '내 담당' : who === '__none' ? '미배정' : who === '__etc' ? '그 외 처리자' : `처리자 ${who}`
      const cond = [statusL, deptFilter || '', mine ? '내 요청만' : '', whoL, liveTab && kpi ? KPI_L[kpi] : ''].filter(Boolean).join(' · ')
      const d = new Date(), stamp = `${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`
      await downloadRequestExcel({ view: reqView, live: liveTab, cond, locOf }, `자재요청_${statusL.replace(/\s/g, '')}_${stamp}.xlsx`)
      toastSuccess(`요청 ${n(liveTab ? reqView.shown.length : reqView.groups.length)}건 · 품목 ${n(rowsAll.length)}줄 내려받음`)
    } catch (e) { toastError('엑셀 내려받기 실패: ' + e.message) }
    finally { setListXlBusy(false) }
  }

  async function printRequest() {
    if (!checked.length) { toastError('출력할 요청을 선택하세요'); return }
    try {
      const { data, error } = await supabase.rpc('pm_request_print',
        { p_ids: checked.map(r => r.id) })
      if (error) throw error
      if (!data?.length) { toastError('출력할 내용이 없습니다'); return }

      const today = new Date().toLocaleDateString('ko-KR')
      // 인쇄 함수는 절단 길이를 안 돌려준다 → 목록에서 고른 줄의 값을 붙인다 (요청번호+품번)
      const cutOf = new Map(checked.map(c => [`${c.req_no}|${c.std_code}`, c]))
      const cutTxt = (r) => cutLabel(cutOf.get(`${r.req_no}|${r.std_code}`) || r)
      // 묶음(요청번호)마다 한 장씩 — 합치지 않는다. 번호도 묶음마다 1부터 = 🏷 라벨 번호 (v4.286.0, 2026-12-03 교한)
      const groups = groupPrintRows(data, checked)
      const sheet = (g, gi) => {
        const rows = g.rows, h = rows[0] || {}
        const body = rows.map((r, i) => `<tr>
        <td class="c">${i + 1}</td>
        <td class="c mono b">${r.location || '<span class="no">미지정</span>'}</td>
        <td class="mono">${r.std_code || '-'}</td>
        <td>${r.item_name || ''}${cutTxt(r) ? `<br><b style="color:#b45309">${cutTxt(r)}</b>` : ''}</td>
        <td>${r.maker || '-'}</td>
        <td class="mono">${r.maker_code || '-'}</td>
        <td class="c b">${Number(r.qty).toLocaleString('ko-KR')}</td>
        <td class="c">${r.unit || ''}</td>
        <td class="chk"></td>
      </tr>`).join('')
        const purposes = [...new Set(rows.map(r => r.purpose).filter(Boolean))]
        const needs = [...new Set(rows.map(r => r.need_date).filter(Boolean))].sort()
        return `<section class="sheet">
  <div class="head">
    <h1>자재 요청서${rows.some(r => r.urgency === '긴급') ? ' <span class="urgent">긴급</span>' : ''}${groups.length > 1 ? ` <span class="grp">묶음 ${gi + 1} / ${groups.length}</span>` : ''}</h1>
    <div class="meta">
      요청번호 ${g.req_no}<br>
      출력일 ${today}
    </div>
  </div>
  <div class="info">
    <b>요청자</b> ${h.requester || '-'}
    &nbsp;&nbsp;<b>확인부서</b> ${h.check_dept || '-'}
    ${h.customer_code ? `&nbsp;&nbsp;<b>고객사</b> ${h.customer_code}` : ''}<br>
    <b>필요일</b> ${needs.join(', ') || '-'}
    ${h.product_code ? `&nbsp;&nbsp;<b>대상</b> ${h.product_code} ${h.unit_no || ''}` : ''}<br>
    <b>목적</b> ${purposes.join(' / ') || '-'}
  </div>
  <table>
    <thead><tr>
      <th class="c" style="width:5%">No</th>
      <th class="c" style="width:11%">보관위치</th>
      <th style="width:15%">기준코드</th>
      <th style="width:27%">품명</th>
      <th style="width:13%">제조사</th>
      <th style="width:16%">제조사품번</th>
      <th class="c" style="width:6%">수량</th>
      <th class="c" style="width:5%">단위</th>
      <th class="chk">확인</th>
    </tr></thead>
    <tbody>${body}</tbody>
  </table>
  <div class="sign"><span>요청</span><span>불출</span><span>확인</span></div>
</section>`
      }

      const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>자재 요청서</title>
<style>
  *{font-family:'Malgun Gothic',sans-serif;box-sizing:border-box}
  body{padding:24px;color:#111}
  .sheet + .sheet{break-before:page;page-break-before:always;margin-top:24px}
  .head{display:flex;justify-content:space-between;align-items:flex-end;
        border-bottom:2px solid #333;padding-bottom:8px;margin-bottom:6px}
  h1{font-size:20px;margin:0}
  .grp{font-size:13px;font-weight:normal;color:#333;border:1px solid #333;border-radius:3px;padding:1px 6px;margin-left:6px;vertical-align:middle}
  .meta{font-size:12px;color:#555;text-align:right;line-height:1.6}
  .info{font-size:12px;margin:8px 0;line-height:1.7}
  .info b{display:inline-block;width:60px;color:#555}
  table{width:100%;border-collapse:collapse;font-size:12px;margin-top:10px}
  th,td{border:1px solid #999;padding:5px 6px;text-align:left}
  th{background:#f0f0f0;font-size:11px}
  .c{text-align:center}.b{font-weight:bold}.mono{font-family:consolas,monospace}
  .chk{width:44px;text-align:center}
  .no{color:#b00;font-weight:normal;font-size:10px}
  .urgent{background:#c00;color:#fff;padding:1px 6px;border-radius:3px;font-size:11px}
  .sign{display:flex;gap:40px;margin-top:24px;font-size:12px}
  .sign span{border-top:1px solid #999;padding-top:4px;width:120px;text-align:center}
  @page{size:A4;margin:12mm}
</style></head><body>
${groups.map(sheet).join('\n')}
</body></html>`

      const win = window.open('', '_blank')
      if (!win) { toastError('팝업이 차단되었습니다. 팝업 허용 후 다시 시도하세요.'); return }
      win.document.write(html); win.document.close()
      win.onload = () => { win.focus(); win.print() }
    } catch (e) {
      toastError('출력 실패: ' + e.message)
    }
  }

  // 불량 A/S 요청서 (v4.298.0) — 고른 줄 중 교환 접수(EX-…)만, 한 건에 한 장
  async function printAs() {
    const ex = checked.filter(r => String(r.req_no || '').startsWith('EX-'))
    const have = ex.map(r => defectOf.get(r.id)).filter(Boolean)
    try {
      await openAsRequest(have.length === ex.length ? have : async () => {
        const { data, error } = await supabase.rpc('pm_defect_list', { p_days: 3650 })
        if (error) throw (isNoSql(error) ? new Error('교환 접수 SQL 반영 전입니다') : error)
        const m = new Map((data || []).map(r => [r.id, r]))
        return ex.map(r => m.get(r.id)).filter(Boolean)
      }, me?.name || '')
    } catch (e) { toastError('A/S 요청서 실패: ' + e.message) }
  }

  // 라벨 출력 (v4.81.0) — 고른 요청의 품목을 ZM400 라벨로. NO = 요청서(🖨 출력) 번호
  const [labelBusy, setLabelBusy] = useState(false)
  async function printReqLabels() {
    if (!checked.length) { toastError('라벨을 뽑을 요청을 선택하세요'); return }
    setLabelBusy(true)
    try {
      const { data, error } = await supabase.rpc('pm_request_print', { p_ids: checked.map(r => r.id) })
      if (error) throw error
      const { labels, skipped, groups } = requestLabelRows(data || [], checked)
      const items = labels.filter(l => !l.head)   // 묶음 구분 라벨(head)은 빼고 센다
      // 고객사 승인 대체품 — 라벨 맨 아래 「대체 …」 (v4.236.0)
      const ml = await fetchMfrLists(items.map(l => l.item_id).filter(Boolean))
      items.forEach(l => { const a = altOf(l.makerPn, ml[l.item_id]); if (a) l.alts = a.text })
      if (!items.length) { toastError(`출력할 라벨이 없습니다${skipped.length ? ` (${skipped.map(s => `${s.code || '-'} ${s.why}`).join(', ')})` : ''}`); return }
      const skipTxt = skipped.length ? `\n\n빠지는 줄 ${skipped.length}: ${skipped.slice(0, 5).map(s => `${s.no}. ${s.code || '-'} (${s.why})`).join(', ')}${skipped.length > 5 ? ' …' : ''}` : ''
      const heads = labels.length - items.length
      if (!(await ask({ title: `라벨 ${labels.length}장을 ZM400 으로 출력할까요?`,
        desc: groups > 1 ? `요청 ${groups}건 — 묶음마다 앞에 구분 라벨 1장(MR 1/${groups} …) · 번호는 묶음마다 1부터, 🖨 출력(요청서) 각 장의 번호와 같습니다. (품목 ${items.length}장 + 구분 ${heads}장)` : 'NO 는 🖨 출력(요청서) 번호와 같습니다.',
        items: skipped.slice(0, 5).map(s => `빠짐 — ${s.no}. ${s.code || '-'} (${s.why})`), more: Math.max(0, skipped.length - 5), okText: '라벨 출력' }))) return
      await sendZplToPrinter(buildLabelZpl(labels))
      toastSuccess(`자재요청 라벨 ${labels.length}장 전송${groups > 1 ? ` (요청 ${groups}건 · 묶음별 번호)` : ''}`)
    } catch (e) { toastError('라벨 출력 실패: ' + e.message) }
    finally { setLabelBusy(false) }
  }

  // 코드 부여 — 품목을 만들고 요청에 연결한다
  async function assignCode() {
    const f = codeForm
    if (!f?.std_code?.trim()) { toastError('기준코드를 입력하세요'); return }
    try {
      const { data, error } = await supabase.rpc('pm_assign_code', {
        p_ids: f.ids, p_std_code: f.std_code.trim(),
        p_name: f.item_name, p_maker: f.maker, p_maker_code: f.maker_code,
        p_unit: f.unit || 'EA', p_dept: f.dept || null,
      })
      if (error) throw error
      const r = Array.isArray(data) ? data[0] : data
      toastSuccess(r?.note || '코드 부여 완료')
      setCodeForm(null)
      qc.invalidateQueries({ queryKey: ['pendingCodes'] })
      qc.invalidateQueries({ queryKey: ['materialRequests'] })
      qc.invalidateQueries({ queryKey: ['todoList'] }); qc.invalidateQueries({ queryKey: ['ctReqPending'] })
    } catch (e) { toastError('실패: ' + e.message) }
  }

  // 코드 부여 요청.
  //   품명만 적힌 건은 기준코드가 없어 불출·발주가 되지 않는다.
  //   '등록 없이 완료' 를 허용하면 그쪽이 기본 경로가 되어 이력이 쌓이지 않으므로,
  //   코드를 부여받는 흐름으로만 처리한다.
  async function needCode() {
    if (!checked.length) return
    if (!(await ask({ title: `${checked.length}건에 기준코드 부여를 요청할까요?`, desc: '관제탑에 표시되며, 코드가 부여되면 다시 처리할 수 있습니다.', okText: '코드 부여 요청' }))) return
    try {
      const { data, error } = await supabase.rpc('pm_request_need_code',
        { p_ids: checked.map(r => r.id) })
      if (error) throw error
      const r = Array.isArray(data) ? data[0] : data
      const done = Number(r?.done ?? 0), skip = Number(r?.skipped ?? 0)
      if (skip > 0) toastError(`${n(done)}건 요청 · ${r?.note || ''}`)
      else toastSuccess(`${n(done)}건 코드 부여 요청`)
      setSel({})
      qc.invalidateQueries({ queryKey: ['materialRequests'] })
      qc.invalidateQueries({ queryKey: ['todoList'] }); qc.invalidateQueries({ queryKey: ['ctReqPending'] })
      qc.invalidateQueries({ queryKey: ['pendingCodes'] })
    } catch (e) { toastError('실패: ' + e.message) }
  }

  // 반려 취소 — 잘못 반려한 건을 요청 상태로 되돌린다
  async function undoReject() {
    if (!checked.length) return
    if (!(await ask({ title: `${checked.length}건 반려를 취소할까요?`, desc: '요청 상태로 되돌리고 요청자에게 간 반려 알림도 지웁니다. 이미 불출 · 발주된 건은 되돌아가지 않습니다.', okText: '반려 취소' }))) return
    try {
      const { data, error } = await supabase.rpc('pm_request_undo',
        { p_ids: checked.map(r => r.id) })
      if (error) throw error
      const r = Array.isArray(data) ? data[0] : data
      const done = Number(r?.done ?? 0), skip = Number(r?.skipped ?? 0)
      if (skip > 0) toastError(`${n(done)}건 되돌림 · ${r?.note || ''}`)
      else toastSuccess(`${n(done)}건 요청 상태로 되돌림`)
      // 반려를 취소했으면 요청자에게 남긴 알림도 지운다.
      //   안 지우면 "반려됨" 이 계속 떠 있어 요청자가 헷갈린다.
      const { error: ne } = await supabase.rpc('pm_request_notice_seen',
        { p_ids: checked.map(r => r.id), p_clear: true })
      if (ne) toastError('알림 정리 실패: ' + ne.message)
      setSel({})
      qc.invalidateQueries({ queryKey: ['materialRequests'] })
      qc.invalidateQueries({ queryKey: ['requestNotice'] })
      qc.invalidateQueries({ queryKey: ['menuAlerts'] })
      qc.invalidateQueries({ queryKey: ['todoList'] }); qc.invalidateQueries({ queryKey: ['ctReqPending'] })
    } catch (e) { toastError('되돌리기 실패: ' + e.message) }
  }

  // 품번 바꾸기 — 같은 물건이 다른 코드로 있거나 대체품을 쓸 때.
  //   ⚠ 주 사용 코드를 하나로 못 박지 않는다. 대체품을 쓰는 경우가 있어
  //     그때그때 확인자가 고르는 것이 맞다.
  const [ciRow, setCiRow] = useState(null)      // 바꿀 요청 줄
  const [ciCands, setCiCands] = useState([])    // 같은 제조사품번 후보
  const [ciQ, setCiQ] = useState('')            // 직접 검색어
  const [ciHits, setCiHits] = useState([])
  const [ciMemo, setCiMemo] = useState('')
  const [ciBusy, setCiBusy] = useState(false)

  async function openChangeItem(r) {
    setCiRow(r); setCiCands([]); setCiQ(''); setCiHits([]); setCiMemo('')
    try {
      const { data, error } = await supabase.rpc('pm_request_same_item', { p_id: r.id })
      if (error) throw error
      setCiCands(data || [])
    } catch (e) { toastError('후보 조회 실패: ' + e.message) }
  }

  async function searchItems(q) {
    const k = q.trim()
    if (k.length < 2) { setCiHits([]); return }
    try {
      const { data, error } = await supabase.from('items')
        .select('id,std_code,name,manufacturer,manufacturer_code,unit')
        .or(ilikeAny(['std_code', 'name', 'manufacturer_code'], k))
        .limit(20)
      if (error) throw error
      setCiHits(await attachStock(data || []))
    } catch (e) { toastError('검색 실패: ' + e.message) }
  }

  async function doChangeItem(code) {
    if (!ciRow || !code) return
    setCiBusy(true)
    try {
      const { data, error } = await supabase.rpc('pm_request_change_item',
        { p_id: ciRow.id, p_std_code: code, p_memo: ciMemo.trim() || null })
      if (error) throw error
      const r = Array.isArray(data) ? data[0] : data
      if (r?.ok === false) { toastError(r?.note || '바뀌지 않았습니다'); return }
      toastSuccess(`${r?.old_code || '-'} → ${r?.new_code}`)
      setCiRow(null)
      qc.invalidateQueries({ queryKey: ['materialRequests'] })
    } catch (e) { toastError('품번 변경 실패: ' + e.message) }
    finally { setCiBusy(false) }
  }

  // 완료 되돌리기 — 실수로 불출·발주 처리한 건을 확인 단계로.
  //   ⚠ 불출이었으면 출고를 지우고 재고도 되돌린다.
  //     실물이 나가기 전에만 써야 한다. 이미 나갔으면 재고가 실제보다 많아진다.
  async function undoDone() {
    const done = checked.filter(r => r.status === '완료' || isPartial(r))   // 일부 불출된 진행 중 줄도 (v4.123.0)
    if (!done.length) return
    const issued = done.filter(r => r.handle_type === '불출' || isPartial(r))
    const msg = `${done.length}건을 확인 단계로 되돌립니다.\n\n`
      + (issued.length
          ? `⚠️ 불출된 ${issued.length}건은 출고를 지우고 재고를 되돌립니다.\n`
            + `실물이 이미 나갔다면 재고가 실제보다 많아집니다.\n\n`
          : '')
      + '계속할까요?'
    const m = await ask({ title: `${done.length}건을 확인 단계로 되돌릴까요?`,
      desc: issued.length ? `⚠ 불출된 ${issued.length}건은 출고를 지우고 재고를 되돌립니다. 실물이 이미 나갔다면 재고가 실제보다 많아집니다.` : '발주 담기 · 처리 완료 표시가 풀리고 확인 단계로 돌아갑니다.',
      items: done.slice(0, 5).map(r => `${r.std_code || r.item_name || '-'} · ${isPartial(r) ? `부분 불출 ${n(r.issued_qty)}/${n(r.qty)}` : `${r.handle_type || ''} ${n(r.qty)}`}${r.unit || ''}`), more: Math.max(0, done.length - 5),
      okText: '되돌리기', danger: issued.length > 0, input: { label: '되돌리는 사유 (선택)', value: '실수로 처리' } })
    if (!m) return
    const memo = m.value
    try {
      const { data, error } = await supabase.rpc('pm_request_undo_done',
        { p_ids: done.map(r => r.id), p_memo: memo.trim() || null })
      if (error) throw error
      const r = Array.isArray(data) ? data[0] : data
      toastSuccess(`${n(r?.undone ?? 0)}건 되돌림`
        + (Number(r?.stock_back) > 0 ? ` · 재고 복구 ${n(r.stock_back)}건` : ''))
      if (r?.note) toastError(r.note)
      setSel({})
      qc.invalidateQueries({ queryKey: ['materialRequests'] })
      qc.invalidateQueries({ queryKey: ['todoList'] }); qc.invalidateQueries({ queryKey: ['ctReqPending'] })
      refreshProcurement(qc)
    } catch (e) { toastError('되돌리기 실패: ' + e.message) }
  }

  // 요청자 본인 취소 — 요청(요청번호) 전체. 예전엔 첫 줄 하나만 취소돼 나머지 품목이 남았다 (2026-12-03 고침)
  //   pm_request_cancel 은 줄 하나씩 · 본인 요청 · 「요청 · 확인」만 (서버에서도 막음)
  const cancellable = (r) => r.is_mine && ['요청', '확인'].includes(r.status)
  const afterMine = () => {
    qc.invalidateQueries({ queryKey: ['materialRequests'] })
    qc.invalidateQueries({ queryKey: ['todoList'] }); qc.invalidateQueries({ queryKey: ['ctReqPending'] })
  }
  async function cancelRows(rows) {
    let ok = 0; const fail = []
    for (const r of rows) {
      const { data, error } = await supabase.rpc('pm_request_cancel', { p_id: r.id })
      if (error) fail.push(`${r.std_code || r.item_name || r.id}: ${error.message}`)
      else if (data === 'ok') ok++
      else fail.push(`${r.std_code || r.item_name || r.id}: ${data}`)
    }
    return { ok, fail }
  }
  async function cancelMine(reqNo) {
    const rows = list.filter(r => r.req_no === reqNo && cancellable(r))
    if (!rows.length) { toastError('취소할 수 있는 줄이 없습니다 (이미 처리가 시작됨)'); return }
    if (!(await ask({ title: `이 요청을 취소할까요?${rows.length > 1 ? ` (품목 ${rows.length}줄)` : ''}`, desc: '구매자재팀 목록에서 빠지고 되돌릴 수 없습니다. 다시 필요하면 새로 요청하세요.\n품목 하나만 빼려면 품목 줄의 「✕ 빼기」를 누르세요.', okText: '요청 취소', cancelText: '그대로 두기', danger: true }))) return
    try {
      const { ok, fail } = await cancelRows(rows)
      if (ok) toastSuccess(`요청이 취소되었습니다${rows.length > 1 ? ` (${ok}줄)` : ''}`)
      if (fail.length) toastError(`${fail.length}줄 취소 못 함 — ${fail.slice(0, 2).join(' / ')}`)
    } catch (e) { toastError('취소 실패: ' + e.message) }
    finally { afterMine() }
  }
  // 품목 한 줄 빼기 (2026-12-03 교한 요청) — 내 요청 · 「요청 · 확인」 상태만
  async function removeMineLine(r) {
    if (!(await ask({ title: `${r.std_code || r.item_name || '이 품목'} 을(를) 요청에서 뺄까요?`, desc: '이 품목만 구매자재팀 목록에서 빠집니다 (같은 요청의 다른 품목은 그대로). 되돌릴 수 없으니 다시 필요하면 새로 요청하세요.',
      items: [`${r.req_no} · ${r.item_name || ''} · ${n(r.qty)}${r.unit || ''}`], okText: '품목 빼기', cancelText: '그대로 두기', danger: true }))) return
    try {
      const { ok, fail } = await cancelRows([r])
      if (ok) toastSuccess('품목을 요청에서 뺐습니다')
      if (fail.length) toastError('빼지 못함 — ' + fail[0])
    } catch (e) { toastError('빼기 실패: ' + e.message) }
    finally { afterMine() }
  }
  // 수량 고치기 (2026-12-03 교한 요청) — 내 요청 · 아직 담당자가 확인 전(「요청」)인 줄만 (pm_request_edit)
  async function editMineQty(r) {
    const m = await ask({
      title: `${r.std_code || r.item_name || '이 품목'} 수량 고치기`,
      items: [`${r.req_no} · ${r.item_name || ''}`],
      input: {
        type: 'number', label: `요청 수량${r.unit ? ` (${r.unit})` : ''}`, value: String(r.qty ?? ''),
        help: '담당자가 확인하기 전까지만 고칠 수 있습니다. 필요 없어졌으면 ✕ 로 빼세요',
        validate: (v) => { const q = Number(v); return !v || !Number.isFinite(q) || q <= 0 ? '수량을 0보다 크게 넣어 주세요' : '' },
      },
      okText: '수량 고치기',
    })
    if (!m) return
    const qty = Number(m.value)
    if (qty === Number(r.qty)) return
    try {
      const { data, error } = await supabase.rpc('pm_request_edit', { p_id: r.id, p_qty: qty, p_need_date: null, p_purpose: null, p_reason: null, p_urgency: null })
      if (error) throw error
      if (data === 'ok') toastSuccess(`수량 ${n(r.qty)} → ${n(qty)}${r.unit || ''}`)
      else toastError(data)
    } catch (e) { toastError('수량 고치기 실패: ' + e.message) }
    finally { afterMine() }
  }

  async function changeStatus(status, type) {
    if (!checked.length) return
    let memo = null
    if (status === '반려' || type) {
      const m = await ask(status === '반려'
        ? { title: `${checked.length}건을 반려할까요?`, desc: '요청자에게 「반려 — 사유」 알림이 갑니다. 사유를 보고 다시 요청할 수 있게 구체적으로 적어 주세요.',
            items: checked.slice(0, 5).map(r => `${r.std_code || r.item_name || '-'} · ${n(r.qty)}${r.unit || ''}${r.requester ? ` · ${r.requester}` : ''}`), more: Math.max(0, checked.length - 5),
            okText: '반려', danger: true, input: { label: '반려 사유', required: true, requiredMsg: '반려 사유를 적어 주세요 — 요청자에게 그대로 보입니다', placeholder: '예: 같은 품목 MR-261020-03 으로 이미 불출됨' } }
        : { title: `${type} 처리`, okText: '처리', input: { label: `${type} 처리 메모 (선택)` } })
      if (!m) return
      memo = m.value
    }
    // 되돌리기용 — 반려만 · 「요청」이고 처리자도 없던 줄만 (반려 취소와 같은 길로 정확히 원래대로 돌아가는 경우)
    //   확인은 되돌리기를 두지 않는다 — 6초 안에 그 줄이 불출되면 되돌릴 때 불출 건까지 요청으로 돌아갈 수 있다
    const before = checked.map(r => ({ id: r.id, status: r.status, handler: r.handler }))
    try {
      const { data, error } = await supabase.rpc('pm_request_update', {
        p_ids: checked.map(r => r.id), p_status: status,
        p_type: type || null, p_memo: memo || null, p_force: false,
      })
      if (error) throw error
      const r = Array.isArray(data) ? data[0] : data
      const upd = Number(r?.updated ?? r ?? 0)
      const skip = Number(r?.skipped ?? 0)
      if (skip > 0) {
        // 다른 담당자가 먼저 처리한 건이 있으면 알린다
        toastError(`${n(upd)}건 처리 · ${r?.skipped_note || `${skip}건은 이미 처리되어 건너뜀`}`)
      }
      const ids = before.map(b => b.id)
      const canUndo = status === '반려' && upd > 0 && skip === 0 && before.every(b => b.status === '요청' && !b.handler)
      if (canUndo) {
        snack.show(`${n(upd)}건 → ${status}`, async () => {
          const { error: e1 } = await supabase.rpc('pm_request_undo', { p_ids: ids })
          if (e1) throw e1
          const { error: e2 } = await supabase.rpc('pm_request_notice_seen', { p_ids: ids, p_clear: true })
          if (e2) throw e2
          ;['materialRequests', 'requestNotice', 'menuAlerts', 'todoList', 'ctReqPending'].forEach(k => qc.invalidateQueries({ queryKey: [k] }))
          return `${n(upd)}건 「요청」 상태로 되돌렸습니다`
        })
      } else if (skip === 0) toastSuccess(`${n(upd)}건 → ${status}`)
      setSel({})
      qc.invalidateQueries({ queryKey: ['materialRequests'] })
      qc.invalidateQueries({ queryKey: ['requestNotice'] })
      qc.invalidateQueries({ queryKey: ['menuAlerts'] })
      qc.invalidateQueries({ queryKey: ['todoList'] }); qc.invalidateQueries({ queryKey: ['ctReqPending'] })   // 관제탑 건수도 함께 갱신
    } catch (e) {
      toastError('실패: ' + e.message)
    }
  }

  // 처음 여는 사람 안내 (v4.104.0) — 요청하는 사람 · 처리하는 사람 둘 다
  const coach = useCoach('material-request', [
    ...(canReq ? [{ sel: '[data-mr-tab="new"]', title: '① 자재가 필요하면 새 요청', body: '품번 · 품명 · 제조사품번으로 찾아 고르고 수량 · 사용 목적을 적으면 구매자재팀에 바로 갑니다. 품목을 못 찾아도 품명만 적어 요청할 수 있습니다.' }] : []),
    { sel: '[data-req-kpi]', title: canReq ? '② 급한 것부터' : '① 급한 것부터', body: '필요일 지남 · 불출 예정일 지남 · 미배정 · 긴급을 누르면 그 요청만 봅니다. ⓘ 에 세는 기준이 있습니다.' },
    { sel: '[data-mr-tab="hist"]', title: canReq ? '③ 지난 요청' : '② 지난 요청', body: '끝난 요청 · 불출 이력은 「📊 이력」에서 기간 · 품번으로 찾고 엑셀로 받을 수 있습니다.' },
  ], tab === 'list' && !isLoading)

  return (
    <div className="space-y-4">
      {confirmEl}{snack.el}{coach.el}
      <PageHead crumb="현장" title="자재 요청"
        desc={canEdit
          ? '요청을 확인하고 불출 또는 발주로 처리합니다. 행을 눌러 여러 건을 함께 처리할 수 있습니다.'
          : '필요한 자재를 요청하면 구매자재팀에 전달됩니다. 처리 상황은 이 목록에서 확인할 수 있습니다.'}>
        <div className="flex gap-1 bg-slate-100 rounded-xl p-1">
          {[['list', '📋 요청 목록'],
            ...(canReq ? [['new', '＋ 새 요청']] : []),
            ['hist', '📊 이력'],
            ...(canEdit && pendingCodes.length ? [['code', `🏷 코드 부여 ${pendingCodes.length}`]] : []),
           ].map(([k, l]) => (
            <button key={k} onClick={() => setTab(k)} data-mr-tab={k}
              className={`px-3 py-1.5 text-xs font-bold rounded-lg ${tab === k ? 'bg-white text-indigo-700 shadow-sm' : 'text-slate-500'}`}>
              {l}
            </button>
          ))}
        </div>
      </PageHead>

      {/* ───────── 새 요청 ───────── */}
      {/* ───────── 내 요청 알림 ─────────
          반려하거나 부서를 넘겨도 요청자는 몰랐다.
          누가·언제·왜 까지 보여 주고, 확인하면 사라진다. */}
      {notices.length > 0 && (
        <div className="rounded-xl border-2 border-rose-200 bg-rose-50 p-4 space-y-2.5">
          <div className="flex items-center gap-2 flex-wrap">
            <p className="text-sm font-bold text-rose-800">
              ⊗ 내 요청 중 확인할 것이 {n(notices.length)}건 있습니다
            </p>
            {notices.length > 1 && (
              <button onClick={() => seenNotice(notices.map(r => r.id))}
                className="ml-auto px-2.5 py-1 text-xs font-bold rounded-lg border border-rose-300 text-rose-700 bg-white hover:bg-rose-100">
                모두 확인했습니다
              </button>
            )}
          </div>
          {notices.map(r => (
            <div key={r.id} className="rounded-lg bg-white border border-rose-200 px-3.5 py-2.5 flex items-start gap-3">
              <div className="min-w-0 flex-1">
                <p className="text-xs font-bold text-slate-800">
                  <span className="font-mono text-slate-500">{r.req_no}</span>
                  {' · '}{r.item_name || r.std_code || '(품명 없음)'}
                </p>
                <p className="text-sm font-bold text-rose-700 mt-0.5 break-words">
                  {r.notice_msg || ''}
                  {cutLabel(r) ? ` (${cutLabel(r, { icon: false })})` : ''}
                </p>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  {r.notice_by || '처리자 미상'}
                  {r.notice_at ? ` · ${kstDT(r.notice_at)}` : ''}
                </p>
              </div>
              <button onClick={() => seenNotice([r.id])}
                className="shrink-0 px-2.5 py-1.5 text-xs font-bold rounded-lg border border-rose-300 text-rose-700 bg-white hover:bg-rose-100">
                확인했습니다
              </button>
            </div>
          ))}
          <p className="text-[11px] text-rose-500">확인해도 반려 사유는 지워지지 않습니다 — 요청 목록 「반려」 탭(🙋 내 요청만)과 「📊 이력」에서 다시 볼 수 있습니다.</p>
        </div>
      )}

      {tab === 'new' && (
        <div className="space-y-3">
          {/* 사용법 — 처음 쓰는 사람이 무엇을 적어야 할지 바로 알게 한다 */}
          <div className="rounded-xl border-2 border-indigo-200 bg-indigo-50 p-4">
            <p className="text-sm font-bold text-indigo-800 mb-2">📝 이렇게 적어주세요</p>
            <div className="grid sm:grid-cols-2 gap-3">
              <div className="rounded-lg bg-white p-3">
                <p className="text-[11px] font-bold text-slate-400 mb-1">낱개 부품이 필요할 때</p>
                <p className="text-xs text-slate-600 leading-relaxed">
                  <b className="text-slate-800">목적</b> LEB PD 조립 중 케이블 파손<br />
                  <b className="text-slate-800">품목</b> 🔍 로 찾기 · <b>AX-5101788</b> 2EA<br />
                  <b className="text-slate-800">사유</b> 기존품 단선
                </p>
              </div>
              <div className="rounded-lg bg-white p-3">
                <p className="text-[11px] font-bold text-slate-400 mb-1">ASSY 자재 일체가 필요할 때</p>
                <p className="text-xs text-slate-600 leading-relaxed">
                  <b className="text-indigo-700">🧬 ASSY 로 불러오기</b> 를 누르고<br />
                  ASSY 번호 → <b>전장</b> 또는 <b>하네스</b> 선택<br />
                  부품을 하나씩 고를 필요 없습니다<br />
                  일부만 필요하면 <b className="text-emerald-700">📋 엑셀 붙여넣기</b> — 품번 · 수량 두 열
                </p>
              </div>
            </div>
            <p className="text-[11px] text-indigo-600 mt-2">
              품목을 못 찾아도 괜찮습니다 — 품명만 적어 요청할 수 있습니다.
              등록하면 구매자재팀에 바로 전달됩니다.
            </p>
          </div>

          {/* 사용목적 구분 (v4.298.0 · 남기문 대리 건의) — 불량 · 파손 교환은 사진 필수 · 번호 EX-… · 품목 한 줄 */}
          <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-2" data-mr-extype>
            <p className="text-xs font-bold text-slate-500">사용목적 구분</p>
            <div className="grid grid-cols-3 gap-1.5">
              {[['', '일반 자재요청'], ['불량', '🔁 불량 교환'], ['파손', '💥 파손 교환']].map(([k, t]) => (
                <button key={k || 'gen'} type="button" data-mr-extype-btn={k || '일반'} aria-pressed={head.ex_type === k}
                  onClick={() => setHead(h => ({ ...h, ex_type: k }))}
                  className={`min-h-[40px] px-2 py-2 text-xs sm:text-sm font-bold rounded-lg border ${
                    head.ex_type === k
                      ? (k ? 'border-rose-600 bg-rose-600 text-white' : 'border-indigo-500 bg-indigo-600 text-white')
                      : 'border-slate-200 bg-white text-slate-500 hover:bg-slate-50'}`}>
                  {t}
                </button>
              ))}
            </div>
            {isEx && (
              <p className="text-[11px] text-rose-700 leading-relaxed">
                교환 접수는 <b>{head.ex_type} 부위 사진 1장 이상</b>이 있어야 등록되고, 번호는 <b className="font-mono">EX-날짜-순번</b>으로 따로 매겨집니다.
                품목은 한 줄씩 — 구매자재팀이 이 내용 그대로 업체에 A/S 요청서를 보냅니다.
              </p>
            )}
          </div>

          <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-3">
            <p className="text-xs font-bold text-slate-500">① 누가 · 어느 부서</p>
            <div className="grid sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-[11px] font-bold text-slate-500 mb-1">요청자 *</label>
                <input value={head.requester_name}
                  onChange={e => setHead(h => ({ ...h, requester_name: e.target.value }))}
                  placeholder="이름" data-mr-requester
                  className={'w-full px-3 py-2 text-sm border border-slate-200 rounded-lg' + errCls('requester')} />
                <FErr k="requester" />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-500 mb-1">확인부서 *</label>
                <div className="flex gap-1">
                  {['하네스팀', '구매자재팀'].map(d => (
                    <button key={d} onClick={() => setHead(h => ({ ...h, check_dept: d }))}
                      className={`flex-1 px-2 py-2 text-xs font-bold rounded-lg border whitespace-nowrap ${
                        head.check_dept === d
                          ? 'border-indigo-500 bg-indigo-600 text-white'
                          : 'border-slate-200 bg-white text-slate-500'}`}>
                      {d}
                    </button>
                  ))}
                </div>
                <FErr k="dept" />
              </div>
              {/* 하네스팀은 만들어 달라는 것과 잘라 달라는 것이 다르다 */}
              {head.check_dept === '하네스팀' && (
                <div>
                  <label className="block text-[11px] font-bold text-slate-500 mb-1">요청 종류 *</label>
                  <div className="flex gap-1">
                    {[['제작', '만들어 주세요'], ['절단', '잘라만 주세요'], ['자재', '자재만 주세요']].map(([k, t]) => (
                      <button key={k}
                        onClick={() => {
                          setHead(h => ({ ...h, req_kind: k }))
                          // 절단이 아니면 길이는 뜻이 없다. 남겨 두면 그대로 저장된다.
                          if (k !== '절단') setRows(rs => rs.map(r => ({ ...r, cut_mm: '', strip_l_mm: '', strip_r_mm: '' })))
                        }}
                        title={t}
                        className={`flex-1 px-2 py-2 text-xs font-bold rounded-lg border whitespace-nowrap ${
                          head.req_kind === k
                            ? 'border-indigo-500 bg-indigo-600 text-white'
                            : 'border-slate-200 bg-white text-slate-500'}`}>
                        {k}
                      </button>
                    ))}
                  </div>
                  <FErr k="kind" />
                  <p className="text-[11px] text-slate-400 mt-1">
                    제작 = 만들어 주세요 · 절단 = 잘라만 주세요 · 자재 = 자재만 주세요
                  </p>
                </div>
              )}
              <div>
                <label className="block text-[11px] font-bold text-slate-500 mb-1">고객사</label>
                <select value={head.customer_code}
                  onChange={e => setHead(h => ({ ...h, customer_code: e.target.value }))}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white">
                  <option value="">자동 판별</option>
                  <option value="AX">AXCELIS</option>
                  <option value="ED">Edwards</option>
                  <option value="VM">VM</option>
                  <option value="CSK">CSK</option>
                </select>
              </div>
            </div>
          </div>

          <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-3">
            <p className="text-xs font-bold text-slate-500">② 무엇을 만들기 위해</p>
            <div className="grid sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-bold text-slate-500 mb-1">{isEx ? '접수 내용 — 언제 · 어디서 · 어떤 증상 *' : '사용 목적 · 작업 내용 *'}</label>
                <input value={head.purpose} onChange={e => setHead(h => ({ ...h, purpose: e.target.value }))}
                  placeholder={isEx ? '예: 조립 전 검수에서 캡 측면 균열 발견' : '예: LEB PD 조립 중 케이블 파손 교체'} data-mr-purpose
                  className={'w-full px-3 py-2 text-sm border border-slate-200 rounded-lg' + errCls('purpose')} />
                <FErr k="purpose" />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-500 mb-1">대상 제품 (선택)</label>
                <input value={head.product_code} onChange={e => setHead(h => ({ ...h, product_code: e.target.value }))}
                  placeholder="예: AX-110214084"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg font-mono" />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-500 mb-1">호기 · 프로젝트 (선택)</label>
                <input value={head.unit_no} onChange={e => setHead(h => ({ ...h, unit_no: e.target.value }))}
                  placeholder="예: 45391KF 3호기"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg" />
              </div>
              <div className="flex gap-3">
                <div className="flex-1">
                  <label className="block text-[11px] font-bold text-slate-500 mb-1">필요일</label>
                  <input type="date" value={head.need_date} min={today()}
                    onChange={e => setHead(h => ({ ...h, need_date: e.target.value }))}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg" />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-500 mb-1">긴급도</label>
                  <div className="flex gap-1">
                    {['보통', '긴급'].map(u => (
                      <button key={u} onClick={() => setHead(h => ({ ...h, urgency: u }))}
                        className={`px-3 py-2 text-xs font-bold rounded-lg border ${head.urgency === u
                          ? (u === '긴급' ? 'border-rose-400 bg-rose-500 text-white' : 'border-slate-400 bg-slate-700 text-white')
                          : 'border-slate-200 bg-white text-slate-500'}`}>
                        {u}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>
            {isEx && (
              <div data-mr-photos className={`rounded-lg border-2 border-dashed p-3 ${ferr.photos ? 'border-rose-400 bg-rose-50/40' : 'border-rose-200 bg-rose-50/20'}`}>
                <p className="text-[11px] font-bold text-rose-700 mb-2">{head.ex_type} 부위 사진 * <span className="font-normal text-slate-500">1장 이상 · 최대 {MAX_PHOTOS}장 · 자동으로 줄여서 올립니다</span></p>
                <div className="flex flex-wrap items-center gap-2">
                  {exPhotos.map((p, i) => (
                    <div key={p.url} className="relative w-20 h-20 rounded-lg overflow-hidden border border-slate-200 bg-slate-100" data-mr-photo>
                      <img src={p.url} alt={`사진 ${i + 1}`} className="w-full h-full object-cover" />
                      <button type="button" onClick={() => dropPhoto(i)} aria-label="이 사진 빼기"
                        className="absolute top-0.5 right-0.5 w-6 h-6 rounded-full bg-black/60 text-white text-xs leading-6 text-center">✕</button>
                      <span className="absolute bottom-0 inset-x-0 bg-black/45 text-white text-[9px] text-center">{(p.size / 1024).toFixed(0)}KB</span>
                    </div>
                  ))}
                  {exPhotos.length < MAX_PHOTOS && (
                    <label className={`w-20 h-20 rounded-lg border-2 border-dashed border-slate-300 bg-white grid place-items-center text-center text-[11px] text-slate-500 cursor-pointer hover:border-rose-400 ${photoBusy ? 'opacity-50 pointer-events-none' : ''}`}>
                      <span>{photoBusy ? <Spin /> : <>📷<br />찍기 · 고르기</>}</span>
                      <input type="file" accept="image/*" multiple className="hidden" data-mr-photo-input
                        onChange={e => { addPhotos(e.target.files); e.target.value = '' }} />
                    </label>
                  )}
                </div>
                <FErr k="photos" />
              </div>
            )}
          </div>

          {/* 품목 */}
          <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-2">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div><p className="text-xs font-bold text-slate-500">③ 무엇이 얼마나</p><FErr k="items" /><FErr k="cut" /></div>
              <div className="flex items-center gap-1.5">
                <button onClick={() => setPasteOpen(true)} data-mr-paste-open
                  title="엑셀에서 품번 · 수량 두 열을 복사해 붙이면 여러 품목을 한 번에 넣습니다"
                  className="px-2.5 py-1 text-xs font-bold rounded-lg border border-emerald-300 text-emerald-700 bg-emerald-50 hover:bg-emerald-100">
                  📋 엑셀 붙여넣기
                </button>
                <button onClick={() => setAssyOpen(true)}
                  title="ASSY 번호로 그 BOM 부품을 한꺼번에 가져옵니다"
                  className="px-2.5 py-1 text-xs font-bold rounded-lg border border-indigo-300 text-indigo-700 bg-indigo-50 hover:bg-indigo-100">
                  🧬 ASSY 로 불러오기
                </button>
                <button onClick={() => setRows(v => [...v, emptyRow()])}
                  className="px-2.5 py-1 text-xs font-bold rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50">
                  ＋ 품목 추가
                </button>
              </div>
            </div>

            {assy && (
              <div className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 flex items-center gap-2 flex-wrap">
                <span className="font-mono text-sm font-bold text-indigo-700">{assy.code}</span>
                <span className="text-xs text-slate-600">{assy.name}</span>
                <span className="px-1.5 py-0.5 rounded bg-white text-[11px] font-bold text-indigo-600">
                  {mkType === 'harness' ? '하네스' : '전장'} · {assyQty}대분
                </span>
                <button onClick={() => { setAssy(null); setRows(v => { const x = v.filter(r => !r._assy); return x.length ? x : [emptyRow()] }) }}
                  className="ml-auto text-[11px] text-slate-400 hover:text-slate-600">해제</button>
              </div>
            )}

            {rows.some(r => r._paste) && (
              <div className="rounded-lg border border-slate-200 overflow-x-auto" data-mr-paste-table>
                <table className="w-full text-xs" style={{ minWidth: isCut ? 900 : 640 }}>
                  <thead className="bg-slate-50 text-slate-500"><tr className="text-left">
                    <th className="px-2 py-1.5 w-32">기준코드</th><th className="px-2 py-1.5">품명 · 제조사품번</th>
                    {isCut && <><th className="px-2 py-1.5 w-20 text-right text-amber-700">총 절단 *</th><th className="px-2 py-1.5 w-16 text-right text-amber-700">좌 탈피</th><th className="px-2 py-1.5 w-16 text-right text-amber-700">우 탈피</th></>}
                    <th className="px-2 py-1.5 w-28 text-right">수량</th><th className="px-2 py-1.5 w-48">필요 사유 (선택)</th>
                    <th className="px-1 py-1.5 w-8 text-center"><button type="button" title="붙여넣은 줄 모두 빼기" onClick={() => setRows(v => { const x = v.filter(r => !r._paste); return x.length ? x : [emptyRow()] })} className="text-slate-300 hover:text-rose-500" data-mr-paste-clear>✕</button></th>
                  </tr></thead>
                  <tbody>
                    {rows.map((r, i) => {
                      if (!r._paste) return null
                      const j = r.item_id && mrChkForm ? judgeMr(mrChkForm, r.item_id, r.qty) : null
                      const set = (p) => setRows(v => v.map((x, k) => k === i ? { ...x, ...p } : x))
                      return (
                        <tr key={r.key} className="border-t border-slate-100" data-mr-paste-line={r.std_code || r.item_name}>
                          <td className="px-2 py-1 font-mono font-bold text-indigo-600">{r.std_code || <span className="px-1.5 py-0.5 rounded bg-amber-50 border border-amber-200 text-[11px] font-sans text-amber-700">미등록</span>}</td>
                          <td className="px-2 py-1"><DeptBadge dept={formDepts[r.item_id]} /><span className="text-slate-700">{r.item_name}</span>{r.maker_code && <span className="ml-1.5 text-[11px] text-slate-400">{r.maker} <span className="font-mono">{r.maker_code}</span></span>}
                            {j?.warn && <div className="text-[11px] text-amber-700" data-mr-form-check>⚠ {mrCheckText(j).filter(x => x.warn).map(x => x.t).join(' · ')}</div>}</td>
                          {isCut && [['cut_mm', ferr.cut && !(Number(r.cut_mm) > 0)], ['strip_l_mm'], ['strip_r_mm']].map(([f, bad]) => <td key={f} className="px-1 py-1"><input type="number" min="0" value={r[f] || ''} onChange={e => set({ [f]: e.target.value })} className={`w-full px-1 py-1 text-right border rounded ${bad ? 'border-rose-500 ring-2 ring-rose-100' : 'border-amber-200'}`} /></td>)}
                          <td className="px-2 py-1 whitespace-nowrap text-right"><input type="number" inputMode="decimal" min="0" step="any" value={r.qty} onChange={e => set({ qty: e.target.value })}
                            className={`w-16 px-1.5 py-1 text-right font-bold border rounded ${ferr.items && !(Number(r.qty) > 0) ? 'border-rose-400 ring-2 ring-rose-100' : 'border-slate-200'}`} /> <span className="text-slate-400">{r.unit}</span></td>
                          <td className="px-2 py-1"><input value={r.reason} onChange={e => set({ reason: e.target.value })} className="w-full px-1.5 py-1 border border-slate-200 rounded" /></td>
                          <td className="px-1 text-center"><button type="button" onClick={() => setRows(v => { const x = v.filter((_, k) => k !== i); return x.length ? x : [emptyRow()] })} className="text-slate-300 hover:text-rose-500" aria-label="이 줄 빼기">✕</button></td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {rows.map((r, i) => r._paste ? null : (
              <div key={r.key} className="rounded-lg border border-slate-200 p-3 space-y-2">
                <div className="flex items-start gap-2">
                  <div className="flex-1 min-w-0">
                    {r._assy ? (
                      <>
                        <p className="font-mono text-sm font-bold text-indigo-600">{r.std_code}<DeptBadge dept={formDepts[r.item_id]} className="ml-1.5" /></p>
                        <p className="text-xs font-bold text-slate-700">{r.item_name}</p>
                        <p className="text-[11px] text-slate-400 mt-0.5">
                          부품 {n(r._parts)}종

                        </p>

                      </>
                    ) : !r.std_code && r.item_name ? (
                      // 「그대로 요청하기」로 넣은 미등록 품목 — 예전에는 기준코드가 없다고 다시 「품목 찾기」 버튼이 떠서 안 들어간 것처럼 보였다 (v4.54.1)
                      <div data-req-free>
                        <p className="text-sm font-bold text-slate-800 break-all">{r.item_name}</p>
                        <p className="text-[11px] text-amber-700 mt-0.5">
                          <span className="px-1.5 py-0.5 rounded bg-amber-50 border border-amber-200 font-bold">미등록 품목</span>
                          <span className="ml-1 text-slate-400">구매자재팀이 확인 후 기준코드를 붙입니다</span>
                        </p>
                      </div>
                    ) : r.std_code ? (
                      <>
                        <p className="font-mono text-sm font-bold text-indigo-600">{r.std_code}<DeptBadge dept={formDepts[r.item_id]} className="ml-1.5" /></p>
                        <p className="text-xs text-slate-600">{r.item_name}</p>
                        <p className="text-[11px] text-slate-400">
                          {r.maker}{r.maker && r.maker_code ? ' · ' : ''}
                          <span className="font-mono">{r.maker_code}</span>

                        </p>
                      </>
                    ) : (
                      <button onClick={() => { setSearchIdx(i); setQ(''); setHits([]) }}
                        className="w-full px-3 py-2 text-sm text-left border-2 border-dashed border-slate-300 rounded-lg text-slate-400 hover:border-indigo-400 hover:text-indigo-500">
                        🔍 품목 찾기 — 품번·품명·제조사품번
                      </button>
                    )}
                  </div>
                  {/* 절단은 총 절단길이(필수)와 좌·우 탈피길이(선택)를 함께 적는다 */}
                  {head.check_dept === '하네스팀' && head.req_kind === '절단' && (
                    <div className="flex items-end gap-1">
                      {[['cut_mm', '총 절단길이 *', 'w-24 border-amber-400 bg-amber-50'],
                        ['strip_l_mm', '좌 탈피', 'w-16 border-amber-200 bg-amber-50/40'],
                        ['strip_r_mm', '우 탈피', 'w-16 border-amber-200 bg-amber-50/40']].map(([f, l, c]) => (
                        <label key={f} className="flex flex-col">
                          <span className="text-[10px] font-bold text-amber-700 leading-none mb-0.5">{l}</span>
                          <input type="number" inputMode="decimal" min="0" value={r[f] || ''}
                            onChange={e => setRows(v => v.map((x, k) => k === i ? { ...x, [f]: e.target.value } : x))}
                            placeholder="mm"
                            className={`${c} px-2 py-2 text-sm text-right font-bold border rounded-lg${ferr.cut && f === 'cut_mm' && (r.std_code || r.item_name) && !(Number(r.cut_mm) > 0) ? ' !border-rose-500 ring-2 ring-rose-100' : ''}`} />
                        </label>
                      ))}
                      <span className="text-[11px] text-slate-400 pb-2.5">mm</span>
                    </div>
                  )}
                  <input type="number" inputMode="decimal" value={r.qty}
                    onChange={e => setRows(v => v.map((x, k) => k === i ? { ...x, qty: e.target.value } : x))}
                    placeholder="수량"
                    className={`w-24 px-2 py-2 text-sm text-right font-bold border border-slate-200 rounded-lg${ferr.items && (r.std_code || r.item_name) && !(Number(r.qty) > 0) ? ' !border-rose-400 ring-2 ring-rose-100' : ''} ${head.check_dept === '하네스팀' && head.req_kind === '절단' ? 'mt-[15px]' : ''}`} />
                  <span className={`text-xs text-slate-400 pt-2.5 w-8 ${head.check_dept === '하네스팀' && head.req_kind === '절단' ? 'mt-[15px]' : ''}`}>{r.unit}</span>
                  {rows.length > 1 && (
                    <button onClick={() => { setRows(v => v.filter((_, k) => k !== i)); if (r._assy) setAssy(null) }}
                      className="text-slate-300 hover:text-rose-500 px-1 pt-2">✕</button>
                  )}
                </div>
                <input value={r.reason}
                  onChange={e => setRows(v => v.map((x, k) => k === i ? { ...x, reason: e.target.value } : x))}
                  placeholder="필요 사유 (선택) — 예: 기존품 단선"
                  className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg" />
                {/* 요청 전에 보이는 확인 (v4.234.0) — 최근에 받았거나 BOM 대비 많으면 수량을 한 번 더 보게 */}
                {r.item_id && !r._assy && mrChkForm && (() => {
                  const j = judgeMr(mrChkForm, r.item_id, r.qty)
                  if (!j) return null
                  return (
                    <div data-mr-form-check className={`rounded-lg px-2.5 py-1.5 text-[11px] ${j.warn ? 'bg-amber-50 border border-amber-200 text-amber-800' : 'bg-slate-50 text-slate-500'}`}>
                      {j.recent && <div>⚠ <b>{j.gap}일 전 {Number(j.prev.qty).toLocaleString('ko-KR')}개</b>를 요청했습니다{j.prev.status && j.prev.status !== '완료' ? ` (아직 ${j.prev.status})` : ''} — 남은 게 있으면 수량을 줄여 주세요</div>}
                      {j.big && <div>⚠ BOM 1세트분({Number(j.bomSet).toLocaleString('ko-KR')})의 <b>{Math.round(j.times)}배</b>입니다 — 수량을 다시 확인해 주세요 (필요 사유에 쓰는 곳을 적어 주시면 처리가 빠릅니다)</div>}
                      {!j.warn && <MrCheckLine j={j} />}
                    </div>
                  )
                })()}

                {(r.std_code || r.item_name) && (
                  <button onClick={() => { setRows(v => v.map((x, k) => k === i ? { ...emptyRow(), key: x.key } : x)); if (r._assy) setAssy(null) }}
                    className="text-[11px] text-slate-400 hover:text-slate-600">
                    {r._assy ? 'ASSY 해제' : '품목 다시 고르기'}
                  </button>
                )}
              </div>
            ))}
          </div>

          <button onClick={submit} disabled={busy} data-mr-submit
            className="w-full py-3 text-sm font-bold rounded-xl bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-40">
            {busy ? <span className="inline-flex items-center gap-2"><Spin />등록 중…</span> : isEx ? `${head.ex_type} 교환 접수` : '요청 등록'}
          </button>
          <p className="text-[11px] text-slate-400 text-center">
            등록하면 구매자재팀 관제탑에 알림으로 표시됩니다.
          </p>
        </div>
      )}

      {pasteOpen && <MrPaste parent={head.product_code} custCode={head.customer_code} isCut={isCut} onClose={() => setPasteOpen(false)} onApply={applyPaste} />}

      {/* ───────── ASSY 선택 ───────── */}
      {assyOpen && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-end sm:items-center justify-center">
          <div className="bg-white w-full sm:max-w-lg rounded-t-2xl sm:rounded-2xl p-4 max-h-[85vh] overflow-y-auto"
            onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-1">
              <h3 className="text-base font-bold text-slate-800">ASSY 로 불러오기</h3>
              <button onClick={() => setAssyOpen(false)} className="text-slate-400 text-xl px-2">✕</button>
            </div>
            <p className="text-xs text-slate-400 mb-3">
              ASSY 번호를 고르면 그 BOM 부품을 제작구분별로 한꺼번에 가져옵니다.
            </p>

            {!assy ? (
              <>
                <input value={assyQ} onChange={e => searchAssy(e.target.value)} autoFocus
                  placeholder="ASSY 번호 · 품명 (2자 이상)"
                  className="w-full px-3 py-2.5 text-sm border-2 border-slate-200 rounded-lg focus:outline-none focus:border-indigo-500" />
                <div className="mt-2 space-y-1">
                  {assyHits.map(a => (
                    <button key={a.code} onClick={() => setAssy(a)}
                      className="w-full text-left px-3 py-2 rounded-lg border border-slate-200 hover:border-indigo-300 hover:bg-indigo-50">
                      <p className="font-mono text-sm font-bold text-indigo-600">
                        {a.code}
                        {a.rev && <span className="ml-1.5 text-[11px] text-slate-400">Rev {a.rev}</span>}
                      </p>
                      <p className="text-xs text-slate-600">{a.name}</p>
                      <p className="text-[11px] text-slate-400">부품 {n(a.part_count)}종</p>
                    </button>
                  ))}
                  {assyQ.trim().length >= 2 && !assyHits.length && (
                    <p className="text-xs text-slate-400 text-center py-6">BOM 이 등록된 ASSY 가 없습니다.</p>
                  )}
                </div>
              </>
            ) : (
              <div className="space-y-3">
                <div className="rounded-lg border border-indigo-200 bg-indigo-50 p-3">
                  <p className="font-mono text-sm font-bold text-indigo-700">{assy.code}</p>
                  <p className="text-xs text-slate-600">{assy.name}</p>
                  <p className="text-[11px] text-slate-400">부품 {n(assy.part_count)}종</p>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-500 mb-1">제작 구분</label>
                  <div className="grid grid-cols-2 gap-2">
                    {[['normal', '⚡ 전장'], ['harness', '🔌 하네스']].map(([v, l]) => (
                      <button key={v} onClick={() => setMkType(v)}
                        className={`py-2.5 text-sm font-bold rounded-lg border-2 ${mkType === v
                          ? 'border-indigo-500 bg-indigo-600 text-white'
                          : 'border-slate-200 bg-white text-slate-600'}`}>
                        {l}
                      </button>
                    ))}
                  </div>
                  <p className="text-[11px] text-slate-400 mt-1">
                    출고 화면에서 지정한 제작구분을 따릅니다. 불출 미대상은 제외됩니다.
                  </p>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-500 mb-1">ASSY 수량</label>
                  <input type="number" min="1" value={assyQty}
                    onChange={e => setAssyQty(e.target.value)}
                    className="w-full px-3 py-2.5 text-lg font-bold text-right border-2 border-slate-200 rounded-lg" />
                  <p className="text-[11px] text-slate-400 mt-1">소요량 × 이 수량으로 계산됩니다</p>
                </div>

                <div className="flex gap-2">
                  <button onClick={() => { setAssy(null); setAssyQ(''); setAssyHits([]) }}
                    className="px-4 py-2.5 text-sm font-semibold rounded-lg border border-slate-200 text-slate-600">
                    다시 찾기
                  </button>
                  <button onClick={async () => { await loadAssyParts(assy, mkType, assyQty); setAssyOpen(false) }}
                    disabled={busy}
                    className="flex-1 py-2.5 text-sm font-bold rounded-lg bg-indigo-600 text-white disabled:opacity-40">
                    {busy ? '불러오는 중…' : '부품 불러오기'}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ───────── 품목 검색 ───────── */}
      {searchIdx !== null && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-end sm:items-center justify-center">
          <div className="bg-white w-full sm:max-w-lg rounded-t-2xl sm:rounded-2xl p-4 max-h-[85vh] overflow-y-auto"
            onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-base font-bold text-slate-800">품목 찾기</h3>
              <button onClick={() => setSearchIdx(null)} className="text-slate-400 text-xl px-2">✕</button>
            </div>
            <input value={q} onChange={e => doSearch(e.target.value)} autoFocus
              placeholder="품번 · 품명 · 제조사 · 제조사품번 (2자 이상)"
              className="w-full px-3 py-2.5 text-sm border-2 border-slate-200 rounded-lg focus:outline-none focus:border-indigo-500" />
            <div className="mt-2 space-y-1">
              {hits.map(h => {
                return (
                  <button key={h.id} onClick={() => pickItem(h)}
                    className="w-full text-left px-3 py-2 rounded-lg border border-slate-200 hover:border-indigo-300 hover:bg-indigo-50">
                    <p className="font-mono text-sm font-bold text-indigo-600">{h.std_code}<DeptBadge dept={h.dept} className="ml-1.5" /></p>
                    <p className="text-xs text-slate-600">{h.name}</p>
                    <p className="text-[11px] text-slate-400">
                      {h.manufacturer}{h.manufacturer && h.manufacturer_code ? ' · ' : ''}
                      <span className="font-mono">{h.manufacturer_code}</span>

                    </p>
                  </button>
                )
              })}
              {q.trim().length >= 2 && !hits.length && (
                <div className="py-6 text-center">
                  <p className="text-xs text-slate-400 mb-2">찾는 품목이 없습니다.</p>
                  <button onClick={() => {
                      // 미등록 품목 — 기준코드 없이 품명만 남긴다 (구매자재팀이 「코드 부여」 탭에서 코드를 붙인다)
                      setRows(v => v.map((x, k) => k === searchIdx ? { ...x, item_id: null, std_code: '', item_name: q.trim() } : x))
                      setSearchIdx(null); setQ(''); setHits([])
                    }}
                    className="px-3 py-2 text-xs font-bold rounded-lg border border-amber-300 text-amber-700 bg-amber-50">
                    "{q.trim()}" 그대로 요청하기
                  </button>
                  <p className="text-[11px] text-slate-400 mt-1.5">등록되지 않은 품목도 요청할 수 있습니다</p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ───────── 목록 ───────── */}
      {/* ───────── 코드 부여 ───────── */}
      {tab === 'code' && canEdit && (
        <div className="space-y-3">
          <div className="rounded-xl border-2 border-orange-200 bg-orange-50 p-4">
            <p className="text-sm font-bold text-orange-800 mb-1">🏷 기준코드가 없는 요청</p>
            <p className="text-xs text-orange-700 leading-relaxed">
              품명만 적혀 온 요청입니다. 코드를 부여해야 불출·발주를 진행할 수 있습니다.<br />
              같은 품명끼리 묶여 있어 한 번 부여하면 관련 요청이 모두 연결됩니다.
            </p>
          </div>

          {pendingCodes.map((p2, i) => (
            <div key={i} className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="flex items-start justify-between gap-3 flex-wrap">
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-bold text-slate-800">{p2.item_name}</p>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {p2.maker}
                    {p2.maker && p2.maker_code ? ' · ' : ''}
                    <span className="font-mono">{p2.maker_code}</span>
                  </p>
                  <p className="text-[11px] text-slate-400 mt-1">
                    요청 {n(p2.req_count)}건 · 합계 {n(p2.total_qty)}{p2.unit || ''}
                    {' · '}{p2.req_nos}
                  </p>
                  <p className="text-[11px] text-slate-400">
                    최초 {p2.first_req} · 요청자 {p2.requesters}
                  </p>
                </div>
                <button onClick={() => setCodeForm({
                    ids: p2.ids, item_name: p2.item_name, maker: p2.maker || '',
                    maker_code: p2.maker_code || '', unit: p2.unit || 'EA',
                    std_code: '', dept: '',
                  })}
                  className="px-3 py-2 text-xs font-bold rounded-lg bg-orange-600 text-white hover:bg-orange-700 whitespace-nowrap">
                  코드 부여
                </button>
              </div>
            </div>
          ))}

          {!pendingCodes.length && (
            <div className="rounded-xl border border-slate-200 bg-white p-10 text-center">
              <p className="text-2xl mb-1">✓</p>
              <p className="text-sm text-slate-400">코드 부여를 기다리는 요청이 없습니다.</p>
            </div>
          )}
        </div>
      )}

      {/* 코드 입력 */}
      {codeForm && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl w-full max-w-md p-5 space-y-3"
            onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-800">기준코드 부여</h3>
              <button onClick={() => setCodeForm(null)} className="text-slate-400 text-xl px-2">✕</button>
            </div>
            <p className="text-xs text-slate-500">
              요청 {n(codeForm.ids.length)}건에 연결됩니다. 이미 있는 코드를 넣으면 그 품목에 연결만 합니다.
            </p>

            <div>
              <label className="block text-[11px] font-bold text-slate-500 mb-1">기준코드 *</label>
              <input value={codeForm.std_code} autoFocus
                onChange={e => setCodeForm(f => ({ ...f, std_code: e.target.value.toUpperCase() }))}
                placeholder="예: AX-5101788"
                className="w-full px-3 py-2.5 text-sm font-mono border-2 border-slate-200 rounded-lg focus:outline-none focus:border-orange-500" />
            </div>
            <div>
              <label className="block text-[11px] font-bold text-slate-500 mb-1">품명</label>
              <input value={codeForm.item_name}
                onChange={e => setCodeForm(f => ({ ...f, item_name: e.target.value }))}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg" />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[11px] font-bold text-slate-500 mb-1">제조사</label>
                <input value={codeForm.maker}
                  onChange={e => setCodeForm(f => ({ ...f, maker: e.target.value }))}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg" />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-500 mb-1">제조사품번</label>
                <input value={codeForm.maker_code}
                  onChange={e => setCodeForm(f => ({ ...f, maker_code: e.target.value }))}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg" />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[11px] font-bold text-slate-500 mb-1">단위</label>
                <input value={codeForm.unit}
                  onChange={e => setCodeForm(f => ({ ...f, unit: e.target.value }))}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg" />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-500 mb-1">관리부서</label>
                <select value={codeForm.dept}
                  onChange={e => setCodeForm(f => ({ ...f, dept: e.target.value }))}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white">
                  <option value="">미지정</option>
                  <option value="구매자재팀">구매자재팀</option>
                  <option value="하네스팀">하네스팀</option>
                </select>
              </div>
            </div>

            <div className="flex gap-2 pt-1">
              <button onClick={() => setCodeForm(null)}
                className="px-4 py-2.5 text-sm font-semibold rounded-lg border border-slate-200 text-slate-600">
                취소
              </button>
              <button onClick={assignCode}
                className="flex-1 py-2.5 text-sm font-bold rounded-lg bg-orange-600 text-white hover:bg-orange-700">
                부여하고 연결
              </button>
            </div>
          </div>
        </div>
      )}

      {tab === 'list' && (
        <>
          {/* 요약 지표 — 누르면 그 조건만 본다 (진행 중 목록) */}
          {liveTab && narrow && !kpiOpenM && !kpi && (
            <button type="button" data-req-kpi-fold onClick={() => setKpiOpenM(true)}
              className="w-full min-h-[48px] rounded-xl border border-slate-200 bg-white px-3 py-2 flex items-center gap-x-2 gap-y-0.5 flex-wrap text-left text-xs font-bold">
              {[['overdue', '필요일 지남', 'text-rose-600'], ['readyLate', '불출 예정 지남', 'text-amber-700'], ['unassigned', '미배정', 'text-sky-700'], ['urgent', '긴급', 'text-slate-800']].map(([k, l, c]) => (
                <span key={k} className={`whitespace-nowrap ${reqView.counts[k] > 0 ? c : 'text-slate-400'}`}>{l} {n(reqView.counts[k] || 0)}</span>
              ))}
              <span className="ml-auto font-medium text-slate-500 whitespace-nowrap">지표 4개 펼치기 ▾</span>
            </button>
          )}
          {liveTab && (!narrow || kpiOpenM || !!kpi) && (
            <KpiRow cols={4} data="req" data-req-kpi>
              {[
                ['overdue',    '⏰ 필요일 지남',      '현장이 달라고 한 날이 지난 요청',        'border-rose-200 bg-rose-50 text-rose-700',     'ring-rose-400', '아직 처리 안 끝난 품목이 있는 요청 중, 요청서의 필요일이 오늘보다 앞인 것 (요청서 단위로 셉니다).'],
                ['readyLate',  '📦 불출 예정일 지남', '주겠다고 한 날이 지났는데 아직 안 나감', 'border-amber-200 bg-amber-50 text-amber-800',  'ring-amber-400', '구매자재가 「📅 불출 가능일」로 회신한 날이 지났는데 아직 불출 · 발주가 안 된 품목이 있는 요청.'],
                ['unassigned', '🙅 미배정',           '처리자가 아직 없는 요청',                'border-sky-200 bg-sky-50 text-sky-800',        'ring-sky-400', '진행 중인데 품목 어느 줄에도 처리자가 정해지지 않은 요청. 「👤 처리자 배정」으로 나눠 맡으세요.'],
                ['urgent',     '🚨 긴급',             '요청자가 긴급으로 올린 것',              'border-slate-200 bg-white text-slate-700',     'ring-slate-400', '요청자가 긴급도를 「긴급」으로 고른 진행 중 요청. 필요일과 상관없이 맨 앞 구간에 나옵니다.'],
              ].map(([k, label, note, cls, ring, tip]) => (
                <KpiCard key={k} data={k} tone={/rose/.test(cls) ? 'red' : /amber/.test(cls) ? 'amber' : /sky/.test(cls) ? 'blue' : ''}
                  label={label} value={reqView.counts[k] || 0} unit="건" tip={tip}
                  note={`${note}${kpi === k ? ' · 보는 중' : ''}`} on={kpi === k}
                  onClick={() => { setKpi(v => (v === k ? null : k)); setSel({}) }} />
              ))}
            </KpiRow>
          )}
          {liveTab && narrow && kpiOpenM && !kpi && (
            <button type="button" data-req-kpi-unfold onClick={() => setKpiOpenM(false)} className="w-full h-11 rounded-lg border border-slate-200 bg-white text-xs font-bold text-slate-500">지표 접기 ▴</button>
          )}

          <div className="flex items-center gap-2 flex-wrap">
            <div className="flex gap-1 bg-slate-100 rounded-lg p-1">
              {[[null, '진행 중'], ['완료', '완료'], ['반려', '반려'], ['전체', '전체']].map(([f, l]) => (
                <button key={l} onClick={() => { setFilter(f); setSel({}) }}
                  className={`px-3 py-1.5 text-xs font-bold rounded-md ${filter === f ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'}`}>
                  {l}
                </button>
              ))}
            </div>
            <button onClick={() => { setMine(v => !v); setSel({}) }}
              className={`px-3 py-1.5 text-xs font-bold rounded-lg border ${mine
                ? 'border-indigo-500 bg-indigo-600 text-white'
                : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'}`}>
              🙋 내 요청만
            </button>

            {/* 확인부서 */}
            <div className="flex gap-1 bg-slate-100 rounded-lg p-1">
              {[[null, '전부서'], ['하네스팀', '하네스'], ['구매자재팀', '구매자재']].map(([d, l]) => (
                <button key={l} onClick={() => { setDeptFilter(d); setSel({}) }}
                  className={`px-2.5 py-1.5 text-xs font-bold rounded-md whitespace-nowrap ${
                    deptFilter === d ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'}`}>
                  {l}
                </button>
              ))}
            </div>

            <button data-req-xl onClick={exportList} disabled={listXlBusy || !list.length}
              title="지금 화면 조건 그대로(상태 · 부서 · 내 요청 · 처리자 · 지표) 출력용 엑셀로 내려받습니다 — A4 가로 · 요청별 묶음 · 위치 · 확인칸"
              className="px-3 py-1.5 text-xs font-bold rounded-lg border border-slate-200 text-slate-600 bg-white hover:bg-slate-50 whitespace-nowrap disabled:opacity-40">
              {listXlBusy ? '…' : '📥 엑셀'}
            </button>
            <button onClick={() => setTab('hist')}
              title="지난 요청을 기간·검색으로 찾고 엑셀로 내려받습니다"
              className="px-3 py-1.5 text-xs font-bold rounded-lg border border-emerald-300 text-emerald-700 bg-emerald-50 hover:bg-emerald-100 whitespace-nowrap">
              📊 이력 보기
            </button>
            <button onClick={() => setCartOpen(true)}
              title="담아 둔 발주를 납기·구매처까지 채워 한꺼번에 등록합니다"
              className={`px-3 py-1.5 text-xs font-bold rounded-lg border whitespace-nowrap ${
                cartRows.length ? 'border-indigo-400 text-indigo-700 bg-indigo-50 hover:bg-indigo-100' : 'border-slate-200 text-slate-500 bg-white hover:bg-slate-50'}`}>
              🛒 발주 담기함{cartRows.length ? ` ${cartRows.length}` : ''}
            </button>
            <span className="text-xs text-slate-400" title="요청(요청번호) 건수 · 품목 줄 수">요청 {n(reqView.groups.length)}건 · 품목 {n(list.length)}줄</span>

          </div>

          {/* 고른 요청으로 할 일 — 늘 같은 자리 (v4.151.0). 안 고르면 흐리게 · 상황에 안 맞는 버튼도 흐리게
              예전엔 고를 때 위 줄 오른쪽에 버튼 14개가 생겨 줄이 늘고 표가 밀렸다 */}
          <div className={`flex items-center gap-1.5 flex-wrap rounded-xl border px-3 py-2 ${checked.length ? 'border-indigo-200 bg-indigo-50/60' : 'border-slate-200 bg-slate-50/60'}`} data-req-actbar>
            <span className={`text-xs ${narrow && !checked.length ? '' : 'whitespace-nowrap'}`} style={narrow && !checked.length ? undefined : { width: 92 }} data-req-selcount>{checked.length ? <b className="text-indigo-600">{checked.length}건 선택</b> : <span className="text-slate-400">{narrow ? '요청을 체크하면 처리 버튼이 여기 나옵니다 (출력 · 확인 · 불출 등)' : '요청을 체크'}</span>}</span>
            <fieldset disabled={!checked.length} className={(narrow && !checked.length ? 'hidden' : 'contents') + ' [&_button:disabled]:opacity-40 [&_button:disabled]:cursor-not-allowed [&_select:disabled]:opacity-40'}>
                {/* v4.299.0 버튼 줄 정리 (교한 A안) — 밖에는 출력 ▾ · 확인 · 불출 처리 · 발주 필요분 · 반려 · 더보기 ▾ 만. 자리는 늘 같다
                    출력은 요청자도 쓴다 — 자기 요청을 뽑아 창고에 가져가야 하기 때문 */}
                <BarMenu id="print" open={barMenu} setOpen={setBarMenu} data-req-print
                  label={hasEx ? <>🖨 출력 <span className="ml-0.5 px-1 rounded bg-rose-600 text-white text-[10px]">A/S</span> ▾</> : '🖨 출력 ▾'}
                  title={hasEx ? '교환 접수(EX-…)가 있습니다 — 「A/S 요청서」로 업체용 요청서를 뽑을 수 있습니다' : '자재 요청서 · 라벨'}
                  cls={hasEx ? 'border-rose-300 text-rose-700 bg-rose-50' : 'border-slate-300 text-slate-700 bg-white'}>
                  <MenuBtn onClick={printRequest} title="보관 위치순 · 확인칸">🖨 자재 요청서</MenuBtn>
                  <MenuBtn onClick={printReqLabels} disabled={labelBusy} data-req-label title="ZM400 라벨 — NO 는 요청서 번호와 같고, 기준코드 없는 줄 · 라벨류는 빠집니다 (Zebra Browser Print 필요)">{labelBusy ? '…' : '🏷 라벨'}</MenuBtn>
                  <MenuBtn onClick={printAs} disabled={!hasEx} data-req-as title="고른 교환 접수(EX-…)를 업체용 불량 A/S 요청서로 — 사진 · 품목 · 제조사품번 · 접수 내용"
                    cls={hasEx ? 'text-rose-700 font-bold' : ''}>🖨 A/S 요청서 <span className="text-[10px] text-slate-400 font-normal">{hasEx ? `EX ${n(checked.filter(r => String(r.req_no || '').startsWith('EX-')).length)}건` : '교환 접수(EX-)만'}</span></MenuBtn>
                </BarMenu>
                {hasEx && barMenu !== 'print' && <span className="text-[11px] font-bold text-rose-600 whitespace-nowrap" data-req-as-hint>← 교환 접수는 여기서 A/S 요청서</span>}
                {canEdit && (<>
                {handlers.length > 0 && (
                  <select data-assign-bulk value="" onChange={async e => {
                      const to = e.target.value; if (!to) return
                      const open = checked.filter(r => !['완료', '반려'].includes(r.status))
                      const nm = handlers.find(h => h.id === to)?.name || ''
                      // 고른 줄이 모두 누군가 맡고 있으면 = 넘기기 → 묻지 않고 바로 · 되돌리기 (카드의 「선택 N줄 넘기기」와 같음 · v4.272.1)
                      if (open.length && open.every(r => String(r.handler || '').trim())) { handOver(open, to); return }
                      const has = open.filter(r => r.handler && r.handler !== nm)
                      // 처리자가 이미 있는 줄이 섞여 있으면 바꿀지 묻는다 — 아니오면 빈 줄만
                      const all = has.length ? await ask({ title: `이미 처리자가 있는 ${n(has.length)}줄도 ${nm} (으)로 바꿀까요?`, desc: `지금 처리자: ${[...new Set(has.map(r => r.handler))].join(' · ')} — 창 바깥을 누르거나 Esc 면 아무것도 안 바꿉니다`, okText: `모두 ${nm}`, cancelText: '빈 줄만 배정' }) : false
                      if (all === null) return   // 창을 그냥 닫음 = 그만두기
                      if (all) assignHandler(open.map(r => r.id), to, true)
                      else assignHandler(open.filter(r => !r.handler).map(r => r.id), to)
                    }}
                    title="고른 줄을 그 사람에게 — 모두 누군가 맡고 있던 줄이면 바로 넘기고(되돌리기 있음), 빈 줄이 섞이면 어떻게 할지 물어봅니다"
                    className="px-2 py-1.5 text-xs font-bold rounded-lg border border-sky-300 text-sky-700 bg-sky-50">
                    <option value="">👤 배정 · 넘기기…</option>
                    {handlerOpts.map(h => <option key={h.id} value={h.id}>{h.name}{h.id === me?.id ? ' (나)' : ''}</option>)}
                  </select>
                )}
                <span className="hidden sm:block w-px h-5 bg-indigo-200 mx-0.5" />
                <button onClick={() => changeStatus('확인')} data-mr-confirm
                  className="px-2.5 py-1.5 text-xs font-bold rounded-lg border border-sky-300 text-sky-700 bg-sky-50">확인</button>
                {/* 불출 처리 = 늘 강제 불출 (v4.299.0 교한) — 재고가 모자라도 진행, 그만큼 재고가 마이너스로 보임 */}
                <button onClick={() => doIssue(true)} data-mr-issue
                  title="재고에서 빼고 출고 이력을 남깁니다 — 재고가 모자라도 진행하고 그만큼 재고가 마이너스로 보입니다"
                  className="px-2.5 py-1.5 text-xs font-bold rounded-lg border border-emerald-300 text-emerald-700 bg-emerald-50">불출 처리</button>
                {/* v4.311.9 기본 = 요청 수량 전부 담기 (교한) — 필요분만은 더보기로 */}
                <button onClick={() => doOrder(false)} data-order-all
                  title="요청 수량을 그대로 담기함에 넣습니다 (일부 불출된 줄은 남은 수량). 납기·구매처·단가를 채운 뒤 한꺼번에 등록합니다"
                  className="px-2.5 py-1.5 text-xs font-bold rounded-lg border border-indigo-600 text-white bg-indigo-600">🛒 발주 담기</button>
                <button onClick={() => changeStatus('반려')} data-mr-reject
                  className="px-2.5 py-1.5 text-xs font-bold rounded-lg border border-slate-200 text-slate-500 bg-white">반려</button>
                <BarMenu id="more" right open={barMenu} setOpen={setBarMenu} data-req-more label="⋯ 더보기 ▾" title="불출 가능일 · 부서 변경 · 발주 필요분만 담기 · 코드 부여 요청 · 되돌리기"
                  cls="border-slate-300 text-slate-600 bg-white">
                  <p className="px-2.5 pt-1 pb-0.5 text-[10px] font-bold text-slate-400">처리</p>
                  <MenuBtn onClick={openReady} title="현장이 언제 준비되는지 알 수 있게 날짜를 회신합니다">📅 불출 가능일</MenuBtn>
                  <MenuBtn onClick={openReassign} title="우리 팀 일이 아닌 요청을 다른 팀으로 넘깁니다">🔀 부서 변경</MenuBtn>
                  {poJ && (() => { const k = shortRows(checked, poJ).length; return (
                    <MenuBtn onClick={() => doOrder(true)} disabled={!k} data-order-need title="재고와 이미 걸린 발주 잔량을 빼고 모자란 수량만 담기함에 넣습니다">🛒 발주 필요분만 담기{k ? ` (${n(k)})` : ''}</MenuBtn>) })()}
                  <MenuBtn onClick={needCode} disabled={!checked.some(r => !r.item_id)} title="기준코드가 없어 처리할 수 없는 건입니다. 코드 부여를 요청합니다">🏷 코드 부여 요청</MenuBtn>
                  <p className="px-2.5 pt-1.5 pb-0.5 text-[10px] font-bold text-slate-400 border-t border-slate-100 mt-1">되돌리기</p>
                  <MenuBtn onClick={undoReject} disabled={!checked.some(r => r.status === '반려')} title="반려를 취소하고 요청 상태로 되돌립니다">↩ 반려 취소</MenuBtn>
                  <MenuBtn onClick={undoDone} disabled={!checked.some(r => r.status === '완료' || isPartial(r))} cls="text-rose-700" title="실수로 처리한 건을 확인 단계로 되돌립니다 — 불출된 건은 재고도 되돌립니다">↩ 완료 되돌리기</MenuBtn>
                </BarMenu>
                </>)}
            </fieldset>
          </div>

          {/* 완료 · 반려 · 전체 — 검색 · 처리유형 · 정렬 (v4.82.0) */}
          {!liveTab && list.length > 0 && (
            <div className="flex items-center gap-2 flex-wrap rounded-xl border border-slate-200 bg-white px-3 py-2" data-req-done-tools>
              <div className="relative flex-1 min-w-[220px]">
                <input data-req-done-q value={dQ} onChange={e => { setDQ(e.target.value); setSel({}) }}
                  placeholder="요청번호 · 품번 · 품명 · 제조사품번 · 요청자 · 처리자 검색"
                  className="w-full pl-8 pr-7 py-1.5 text-xs border border-slate-200 rounded-lg focus:outline-none focus:border-indigo-400" />
                <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-slate-400">🔍</span>
                {dQ && <button onClick={() => { setDQ(''); setSel({}) }} className="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-slate-400 hover:text-slate-600">✕</button>}
              </div>
              <div className="flex gap-1">
                {[[null, '전체', doneV.total], ['불출', '불출', doneV.types.불출], ['발주', '발주', doneV.types.발주], ['기타', '기타', doneV.types.기타]].map(([k, l, c]) => (
                  <button key={l} data-done-type={k ?? ''} onClick={() => { setDType(k); setSel({}) }}
                    className={`px-2.5 py-1 text-xs font-bold rounded-full border whitespace-nowrap ${dType === k ? 'border-slate-800 bg-slate-800 text-white' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'}`}>
                    {l} {n(c)}
                  </button>
                ))}
              </div>
              <select data-req-done-sort value={dSort} onChange={e => setDSort(e.target.value)}
                className="px-2 py-1.5 text-xs font-bold border border-slate-200 rounded-lg bg-white text-slate-600">
                {DONE_SORTS.map(o => <option key={o.key} value={o.key}>{o.label}</option>)}
              </select>
              {(dQ || dType) && <span className="text-[11px] text-slate-400">{n(doneV.groups.length)} / {n(doneV.all)}건</span>}
            </div>
          )}

          {/* 처리자별 — 내 담당 · 미배정이 따로 보인다 (진행 중 목록) */}
          {liveTab && list.length > 0 && (
            <div className="flex items-center gap-1.5 flex-wrap rounded-xl border border-slate-200 bg-white px-3 py-2" data-req-who>
              <span className="inline-flex rounded-lg bg-slate-100 p-0.5 mr-1 text-[11px] font-bold" data-req-chip-by>
                {[['handler', '처리자'], ['cust', '고객사']].map(([k, l]) => (
                  <button key={k} type="button" onClick={() => { setChipBy(k); setWho(null); setCustSel(null); setSel({}) }} data-chip-by={k}
                    className={`h-6 px-2.5 rounded-md ${chipBy === k ? 'bg-white text-slate-800 shadow-sm' : 'text-slate-400'}`}>{l}</button>
                ))}
              </span>
              {chipBy === 'cust' && reqView.custChips.map(c => (
                <button key={c.key ?? '_all'} data-cust-chip={c.key ?? ''} onClick={() => { setCustSel(c.key); setSel({}) }}
                  className={`px-3 py-1.5 text-xs font-bold rounded-full border whitespace-nowrap ${
                    custSel === c.key ? 'border-slate-800 bg-slate-800 text-white'
                    : c.none ? 'border-slate-200 bg-slate-50 text-slate-400 hover:bg-slate-100'
                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'}`}>
                  {c.label} {n(c.count)}
                </button>
              ))}
              {chipBy === 'handler' && reqView.chips.map(c => (
                <button key={c.key ?? '_all'} data-who={c.key ?? ''} onClick={() => { setWho(c.key); setSel({}) }}
                  className={`px-3 py-1.5 text-xs font-bold rounded-full border whitespace-nowrap ${
                    who === c.key ? 'border-slate-800 bg-slate-800 text-white'
                    : c.me ? 'border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100'
                    : c.none ? 'border-sky-200 bg-sky-50 text-sky-700 hover:bg-sky-100'
                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'}`}>
                  {c.me ? '🧑‍🔧 ' : ''}{c.label} {n(c.count)}
                </button>
              ))}
              <span className="inline-flex rounded-lg bg-slate-100 p-0.5 ml-1 text-[11px] font-bold" data-req-view>
                {[['card', '🗂 요청별'], ['table', '🧾 품목 표']].map(([k, l]) => (
                  <button key={k} type="button" onClick={() => setLiveView(k)} data-view={k}
                    className={`h-6 px-2.5 rounded-md ${liveView === k ? 'bg-white text-violet-700 shadow-sm' : 'text-slate-400'}`}>{l}</button>
                ))}
              </span>
              {liveView === 'table' && <>
                <label className="flex items-center gap-1 px-2 h-[30px] rounded-lg border border-violet-200 bg-violet-50 text-[11px] font-bold text-violet-700 cursor-pointer whitespace-nowrap" data-req-it-group>
                  <input type="checkbox" checked={itGroup} onChange={e => setItGroup(e.target.checked)} className="w-3.5 h-3.5 accent-violet-600" />같은 품번 묶기</label>
                {(() => {
                  const m = new Map()
                  reqView.shown.flatMap(g => g.items).forEach(r => { const k = r.item_id || r.std_code || r.item_name; if (!m.has(k)) m.set(k, new Set()); m.get(k).add(r.req_no) })
                  const dupN = [...m.values()].filter(v => v.size > 1).length
                  return <button type="button" onClick={() => { setItDup(v => !v); setSel({}) }} data-req-it-dup disabled={!dupN && !itDup}
                    className={`px-2.5 h-[30px] rounded-full border text-[11px] font-bold whitespace-nowrap disabled:opacity-40 ${itDup ? 'border-amber-500 bg-amber-500 text-white' : 'border-amber-200 bg-amber-50 text-amber-700'}`}>⚠ 중복 요청 품번 {n(dupN)}{itDup ? ' ✕' : ''}</button>
                })()}
                {poJ && (() => {   // 발주로 거르기 (v4.274.0) — 품번 수
                  const ids = [...new Set(reqView.shown.flatMap(g => g.items).filter(r => r.item_id && !['완료', '반려'].includes(r.status)).map(r => r.item_id))]
                  return PO_CHIPS.map(([k, l, cls]) => {
                    const c = ids.filter(id => poMatch(k, poJ.get(id))).length
                    return <button key={k} type="button" data-po-chip={k} disabled={!c && poF !== k} onClick={() => { setPoF(v => v === k ? null : k); setSel({}) }}
                      className={`px-2.5 h-[30px] rounded-full border text-[11px] font-bold whitespace-nowrap disabled:opacity-40 ${poF === k ? 'border-slate-800 bg-slate-800 text-white' : cls}`}>{l} {n(c)}{poF === k ? ' ✕' : ''}</button>
                  })
                })()}
              </>}
              <span className="ml-auto relative">
                <input value={liveQ} onChange={e => { setLiveQ(e.target.value); setSel({}) }} type="search" data-req-live-q
                  placeholder="요청번호 · 품번 · 품명 · 제조사 · 요청자 · 처리자 찾기"
                  className="w-[300px] h-[30px] pl-2.5 pr-7 text-xs border border-slate-200 rounded-lg bg-white focus:outline-none focus:border-[#6c5ce7]" />
                {liveQ && <button type="button" onClick={() => setLiveQ('')} aria-label="찾기 지우기" className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 text-xs">✕</button>}
              </span>
              <select value={liveSort} onChange={e => setLiveSort(e.target.value)} data-req-live-sort
                title="목록 순서 — 기본은 급한 순 구간(지금 볼 것 → 이번 주 …). 다른 순서를 고르면 구간 없이 한 목록"
                className="h-[30px] px-2 text-xs font-bold border border-slate-200 rounded-lg bg-white text-slate-600">
                {LIVE_SORTS.map(o => <option key={o.key} value={o.key}>{o.label}</option>)}
              </select>
              {liveView === 'card' && <button onClick={() => { setAllCards(v => !v); setCardOpen({}) }}
                title="품목이 여러 줄인 요청의 품목 줄을 한꺼번에 펼치거나 접습니다"
                className="px-2 py-1.5 text-xs font-bold text-slate-500 hover:text-slate-700 whitespace-nowrap">
                {allCards ? '품목 모두 접기 ▴' : '품목 모두 펼치기 ▾'}
              </button>}
            </div>
          )}

          {isLoading && (
            <div className="space-y-2" data-mr-loading>
              {[0, 1, 2, 3].map(i => (
                <div key={i} className="rounded-xl border border-slate-200 bg-white p-3 space-y-2" data-skeleton>
                  <div className="flex items-center gap-2"><SkelBar w={16} h={16} /><SkelBar w={110} h={14} /><SkelBar w={60} h={14} /><SkelBar w={80} h={11} className="ml-auto" /></div>
                  <SkelBar w={`${60 - i * 8}%`} h={11} /><SkelBar w="35%" h={9} />
                </div>
              ))}
            </div>
          )}
          {!isLoading && !list.length && (
            <div className="rounded-xl border border-slate-200 bg-white p-10 text-center">
              <p className="text-3xl mb-2">🙋</p>
              <p className="text-sm font-bold text-slate-600">{(csFilter || deptFilter || mine) ? '이 조건의 요청이 없습니다' : '요청이 없습니다'}</p>
              {(csFilter || deptFilter || mine) && <div className="mt-1">
                <p className="text-xs text-slate-400 mb-1">{[csFilter && `고객사 ${String(csFilter).toUpperCase()}`, deptFilter && `부서 ${deptFilter}`, mine && '내 요청만'].filter(Boolean).join(' · ')} 조건이 걸려 있습니다</p>
                <button type="button" data-clear-filters onClick={() => { setCsFilter(null); setDeptFilter(null); setMine(false) }} className="mt-1 h-[34px] px-3 rounded-lg border border-[#6c5ce7] bg-white text-xs font-bold text-[#6c5ce7] hover:bg-[#eeebfd]">조건 풀기</button>
              </div>}
              {canReq && (
                <>
                  <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                    필요한 자재가 있으면 요청해 주세요.<br />
                    구매자재팀이 재고를 확인해 불출하거나 발주합니다.
                  </p>
                  <button onClick={() => setTab('new')}
                    className="mt-4 px-5 py-2.5 text-sm font-bold rounded-xl bg-indigo-600 text-white hover:bg-indigo-700">
                    ＋ 자재 요청하기
                  </button>
                </>
              )}
            </div>
          )}

          <div className="space-y-2">
            {/* 품목 칸 이름 — 한 번만 (넓은 화면) */}
            {list.length > 0 && !(liveTab && liveView === 'table') && (
              <div data-req-colhead className={`hidden px-3.5 pt-1 text-[10px] font-bold text-slate-400 ${ITEM_GRID}`}>
                <span /><span>품번</span><span>품명 · 필요 사유</span><span>제조사 · 제조사 품번</span>
                <span className="text-right">수량</span><span className="text-right">예정</span><span />
              </div>
            )}
            {(() => {
              // 같은 요청번호끼리 묶는다 (lib/requestView). 한 번에 여러 품목을 요청하면
              // 낱개로 흩어져 보여 어느 요청인지 알기 어렵기 때문이다.
              const renderGroup = (g) => {
                const h = g.head
                const st = ST[h.status] || ST['요청']
                const d = g.d
                // 품목이 여러 줄이면 접어 둔다 — 한 화면에 요청이 더 많이 보이게
                const multi = g.items.length > 1
                const showItems = !multi || (cardOpen[g.key] ?? allCards)
                const allOn = g.items.every(x => sel[x.id])
                const someOn = g.items.some(x => sel[x.id])
                // 반려 사유 — 카드에 크게 · 품목마다 다르거나 일부만 반려면 품목 줄에도 (v4.90.9)
                const rejItems = g.items.filter(x => x.status === '반려')
                const rejReasons = [...new Set(rejItems.map(rejectReasonOf))]
                const rejPerItem = rejItems.length > 0 && (rejReasons.length > 1 || rejItems.length < g.items.length)
                const rejBy = [...new Set(rejItems.map(x => x.notice_by || x.handler).filter(Boolean))].join(' · ')
                const rejAt = rejItems.map(x => x.notice_at || x.handled_at).filter(Boolean).sort().pop()

                // A안 (2026-10-16) — 카드 높이를 줄이고 품목 칸을 표처럼 맞춘다
                //   머리 1줄: 상태 · 긴급 · 제목 · 제품코드 · 종류 · 필요일   /   2줄: 요청번호 · 고객사 · 부서 | 요청자 → 처리자
                //   체크는 왼쪽, 불출 예정은 오른쪽. 품목은 품번 | 품명·사유 | 제조사·품번 | 수량 | 예정 | 불출 칸을 맞춘다
                const first = g.items[0]
                const openSel = g.items.filter(x => sel[x.id] && !['완료', '반려'].includes(x.status))
                // 사람별 줄 수 — 진행 중인 줄의 처리자가 둘 이상이면 머리와 줄에 이름을 보인다
                const byWho = new Map()
                if (g.live) g.items.forEach(x => { if (!['완료', '반려'].includes(x.status)) { const k = String(x.handler || '').trim(); byWho.set(k, (byWho.get(k) || 0) + 1) } })
                const split = [...byWho.keys()].filter(Boolean).length > 1
                const whoCls = (nm) => !nm ? 'bg-sky-50 text-sky-700' : nm === String(me?.name || '').trim() ? 'bg-indigo-100 text-indigo-700' : 'bg-amber-100 text-amber-800'
                return (
                  <div key={g.key} data-req-card
                    className={`rounded-xl border overflow-hidden transition-all ${
                      someOn ? 'border-indigo-400 bg-indigo-50/40 ring-1 ring-indigo-200'
                             : 'border-slate-200 bg-white hover:shadow-sm'}`}>

                    {/* 요청 머리 — 누르면 이 요청 품목을 모두 고른다 */}
                    <div
                      onClick={() => setSel(s2 => {
                        const next = { ...s2 }
                        g.items.forEach(x => { next[x.id] = !allOn })
                        return next
                      })}
                      className={`${narrow ? 'px-3.5 py-2.5' : 'px-3 py-1.5'} cursor-pointer`}>
                      <div className={`flex ${narrow ? 'items-start' : 'items-center'} gap-3`}>
                        <input type="checkbox" checked={allOn} readOnly
                          className={`w-4 h-4 accent-indigo-600 ${narrow ? 'mt-0.5' : ''} pointer-events-none flex-shrink-0`} />
                        {/* PC 는 한 줄 — 제목 · 필요일은 왼쪽, 요청 정보 · 처리자는 오른쪽 빈 곳 (v4.275.0) */}
                        <div className={`flex-1 min-w-0 ${narrow ? 'space-y-1' : 'flex items-center flex-wrap gap-x-3 gap-y-1'}`} data-req-head>
                          <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                            <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold border ${st.cls}`}>{h.status}</span>
                            {h.urgency === '긴급' && (
                              <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-rose-500 text-white">긴급</span>
                            )}
                            <span className="text-sm font-bold text-slate-800">{h.purpose}</span>
                            {(h.product_code || h.unit_no) && (
                              <span className="text-[11px] text-slate-400">
                                {h.product_code && <span className="font-mono">{h.product_code}</span>}
                                {h.product_code && h.unit_no ? ' · ' : ''}{h.unit_no}
                              </span>
                            )}
                            {/* 만들어 달라는 건지, 잘라만 달라는 건지, 자재만 달라는 건지 */}
                            {h.req_kind && (
                              <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                h.req_kind === '절단' ? 'bg-amber-100 text-amber-700'
                                : h.req_kind === '자재' ? 'bg-teal-100 text-teal-700'
                                : 'bg-indigo-100 text-indigo-700'}`}>
                                {h.req_kind === '절단' ? '✂ 절단' : h.req_kind}{g.items.length === 1 && cutLabel(h) ? ` ${cutLabel(h, { icon: false })}` : ''}
                              </span>
                            )}
                            {d !== null && (
                              <span title={`필요일 ${h.need_date}`} className={`px-1.5 py-0.5 rounded text-[11px] font-bold ${d < 0 ? 'bg-rose-50 text-rose-600' : d <= 3 ? 'bg-amber-50 text-amber-700' : 'text-slate-400'}`}>
                                {narrow ? `필요일 ${h.need_date}` : `필요 ${String(h.need_date).slice(5)}`} · {d < 0 ? `${n(-d)}일 지남` : d === 0 ? '오늘' : `${n(d)}일 남음`}
                              </span>
                            )}
                          </div>

                          <div className={`text-[11px] text-slate-400 flex items-center gap-1.5 flex-wrap ${narrow ? '' : 'ml-auto justify-end'}`}>
                            <span className="font-mono">{h.req_no}</span>
                            {String(h.req_no || '').startsWith('EX-') && <ExBadge d={defectOf.get(h.id)} />}
                            {(g.items.length > 1 || g.total) && (
                              <span data-req-cnt title={g.total ? '나머지 줄은 다른 담당자에게 있습니다 — 「전체」에서 모두 보입니다' : undefined} className="px-1.5 py-0.5 rounded bg-indigo-100 text-[10px] font-bold text-indigo-700">
                                {g.total ? `${n(g.total)}품목 중 ${n(g.items.length)}` : `${n(g.items.length)}품목`}
                              </span>
                            )}
                            {h.is_mine && (
                              <span className="px-1.5 py-0.5 rounded bg-slate-100 text-[10px] font-bold text-slate-500">내 요청</span>
                            )}
                            {h.customer_code && (
                              <span className="px-1.5 py-0.5 rounded bg-slate-100 text-[10px] font-bold text-slate-500">{h.customer_code}</span>
                            )}
                            {h.check_dept && (narrow || !deptFilter) && (
                              <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                h.check_dept.includes('하네스') ? 'bg-violet-100 text-violet-700' : 'bg-teal-100 text-teal-700'}`}>
                                {h.check_dept}
                              </span>
                            )}
                            <span className="text-slate-300">|</span>
                            <span className="font-semibold text-slate-500">요청 {h.requester}</span>
                            <span title={`요청일 ${h.req_date}`}>{narrow ? h.req_date : String(h.req_date || '').slice(5)}</span>
                            {(() => { const liveIt = g.items.filter(x => !['완료', '반려'].includes(x.status)); const hs = [...new Set(liveIt.map(x => x.handler).filter(Boolean))]; const hd = h.handler || g.items.find(x => x.handler)?.handler; return hd && (
                              <>
                                <span className="text-slate-300">→</span>
                                {split ? (
                                  <span className="inline-flex items-center gap-1 flex-wrap" data-req-split>
                                    <span className="font-semibold text-slate-500">처리</span>
                                    {[...byWho].map(([nm, c]) => <span key={nm || '_'} className={`px-1.5 py-0.5 rounded font-bold whitespace-nowrap ${whoCls(nm)}`}>{nm || '미배정'} {n(c)}</span>)}
                                  </span>
                                ) : canEdit && handlers.length > 0 && g.live ? (
                                  <span className="inline-flex items-center gap-1">
                                    <span className="font-semibold text-slate-500">처리</span>
                                    <select data-reassign value={handlerOpts.find(hh => hh.name === hd)?.id || ''} onClick={e => e.stopPropagation()}
                                      onChange={async e => {
                                        const to = e.target.value
                                        const nm = handlers.find(hh => hh.id === to)?.name
                                        if (!to || (hs.length <= 1 && nm === hd)) return
                                        // 품목마다 처리자가 다를 수 있다 — 지금 처리자를 모두 보여 주고 묻는다 (2026-10-08)
                                        if (!(await ask({ title: `${h.req_no} 처리자를 ${nm} (으)로 바꿀까요?`, desc: `지금 ${hs.length ? hs.join(' · ') : hd} → ${nm}. 열린 품목 ${liveIt.length}줄이 모두 ${nm} 담당이 됩니다.`, okText: '바꾸기' }))) return
                                        assignHandler(liveIt.map(x => x.id), to, true)
                                      }}
                                      title="눌러서 처리자를 바꿉니다"
                                      className="px-1 py-0.5 rounded border border-slate-200 bg-white font-semibold text-slate-600 text-[11px] cursor-pointer hover:border-indigo-300">
                                      {!handlerOpts.some(hh => hh.name === hd) && <option value="">{hd}</option>}
                                      {handlerOpts.map(hh => <option key={hh.id} value={hh.id}>{hh.name}{hh.id === me?.id ? ' (나)' : ''}</option>)}
                                    </select>
                                  </span>
                                ) : (
                                  <span className="font-semibold text-slate-500">처리 {hs.length > 1 ? hs.join(' · ') : hd}</span>
                                )}
                                {h.handle_type && (
                                  <span className={`px-1.5 py-0.5 rounded font-bold ${
                                    h.handle_type === '불출' ? 'bg-emerald-100 text-emerald-700'
                                    : h.handle_type === '발주' ? 'bg-indigo-100 text-indigo-700'
                                    : 'bg-slate-100 text-slate-500'}`}>{h.handle_type}</span>
                                )}
                                {!g.live && lastHandled(g) && (
                                  <span data-done-at className="text-slate-400">{fmtHandled(lastHandled(g))} 처리</span>
                                )}
                              </>
                            ) })()}
                            {g.unassigned && (
                              <>
                                <span className="text-slate-300">→</span>
                                {canEdit && handlers.length > 0 ? (
                                  <select data-unassigned data-assign value="" onClick={e => e.stopPropagation()}
                                    onChange={e => assignHandler(g.items.filter(x => !x.handler && !['완료', '반려'].includes(x.status)).map(x => x.id), e.target.value)}
                                    title="이 요청을 맡을 사람을 고릅니다"
                                    className="px-1 py-0.5 rounded border border-sky-300 bg-sky-50 font-bold text-sky-700 text-[11px] cursor-pointer">
                                    <option value="">처리자 미배정 — 배정…</option>
                                    {handlerOpts.map(hh => <option key={hh.id} value={hh.id}>{hh.name}{hh.id === me?.id ? ' (나)' : ''}</option>)}
                                  </select>
                                ) : (
                                  <span data-unassigned className="px-1.5 py-0.5 rounded border border-sky-200 bg-sky-50 font-bold text-sky-700">처리자 미배정</span>
                                )}
                              </>
                            )}
                            {h.handle_memo && h.status !== '반려' && <span className={`text-slate-400 ${narrow ? '' : 'truncate max-w-[240px]'}`} title={h.handle_memo}>· {h.handle_memo}</span>}
                            {multi && (
                              <button data-card-toggle onClick={e => { e.stopPropagation(); setCardOpen(c => ({ ...c, [g.key]: !showItems })) }}
                                className="px-1.5 py-0.5 rounded border border-slate-200 bg-white font-bold text-slate-500 hover:text-indigo-600 hover:border-indigo-300 whitespace-nowrap">
                                품목 {n(g.items.length)}줄 {showItems ? '▴' : '▾'}
                              </button>
                            )}
                          </div>
                          {rejItems.length > 0 && (
                            <div data-reject-reason className="basis-full rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[12px] leading-snug text-rose-700">
                              <b>⊗ 반려 사유</b>{rejItems.length < g.items.length ? ` (${n(rejItems.length)}품목)` : ''}
                              {' — '}<span className="font-semibold break-words">{rejReasons.length === 1 ? rejReasons[0] : '품목마다 다름 · 아래 품목 줄에 표시'}</span>
                              {(rejBy || rejAt) && (
                                <span className="ml-1.5 text-[11px] text-rose-500 whitespace-nowrap">
                                  {rejBy}{rejBy && rejAt ? ' · ' : ''}{rejAt ? kstDT(rejAt) : ''}
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                        <div className="flex flex-col items-end gap-1 flex-shrink-0">
                          {canEdit && handlers.length > 0 && openSel.length > 0 && (
                            <select data-hand-over value="" disabled={handing} onClick={e => e.stopPropagation()}
                              onChange={e => { const to = e.target.value; if (to) handOver(openSel, to) }}
                              title="이 요청에서 체크한 줄만 다른 담당자에게 넘깁니다"
                              className="px-2 py-1 rounded-lg border border-indigo-600 bg-indigo-600 text-white text-[11px] font-bold cursor-pointer disabled:opacity-50">
                              <option value="">선택 {n(openSel.length)}줄 넘기기</option>
                              {handlerOpts.map(hh => <option key={hh.id} value={hh.id} className="bg-white text-slate-700">{hh.name}{hh.id === me?.id ? ' (나)' : ''}</option>)}
                            </select>
                          )}
                          {/* 현장이 "언제 준비되나" 를 한눈에 보게 한다.
                              품목마다 날짜가 다르면 가장 늦은 것이 곧 이 요청이 끝나는 날이다. */}
                          {(() => {
                            const ds = g.items.map(r => r.ready_date).filter(Boolean)
                            if (!ds.length) return null
                            const last = ds.reduce((a, x) => (x > a ? x : a))
                            const mixed = new Set(ds).size > 1 || ds.length < g.items.length
                            if (!narrow) return (
                              <div className="text-right leading-tight whitespace-nowrap" data-ready-inline>
                                <span className="text-[10px] font-bold text-rose-400 mr-1">불출 예정</span>
                                <span className="text-sm font-extrabold text-rose-600">{String(last).slice(5).replace('-', '/')}</span>
                                {mixed && <span className="text-[10px] text-rose-400 ml-1">품목마다 다름</span>}
                                {g.readyLate && <span data-ready-late title={`불출 예정일 ${last} 에서 ${n(g.readyLateDays)}일 지남`} className="ml-1 px-1.5 py-0.5 rounded border border-amber-200 bg-amber-50 text-[10px] font-bold text-amber-800">예정 {n(g.readyLateDays)}일 지남</span>}
                              </div>
                            )
                            return (
                              <div className="text-right leading-tight">
                                <p className="text-[10px] font-bold text-rose-400">불출 예정</p>
                                <p className="text-lg font-extrabold text-rose-600 whitespace-nowrap">
                                  {String(last).slice(5).replace('-', '/')}
                                </p>
                                {mixed && <p className="text-[10px] text-rose-400">품목마다 다름</p>}
                                {g.readyLate && (
                                  <p data-ready-late className="mt-0.5 inline-block px-1.5 py-0.5 rounded border border-amber-200 bg-amber-50 text-[10px] font-bold text-amber-800 whitespace-nowrap">
                                    예정일 {n(g.readyLateDays)}일 지남
                                  </p>
                                )}
                              </div>
                            )
                          })()}
                          {/* 요청 전체 취소 — 요청번호의 내 줄 중 「요청 · 확인」 상태인 것 모두 (처리자로 걸러 안 보이는 줄 포함) */}
                          {list.some(r => r.req_no === h.req_no && cancellable(r)) && (
                            <button data-req-cancel onClick={e => { e.stopPropagation(); cancelMine(h.req_no) }}
                              title="이 요청을 통째로 취소 — 품목 하나만 빼려면 품목 줄의 「✕ 빼기」"
                              className="text-[10px] px-1.5 py-0.5 rounded border border-slate-200 text-slate-400 hover:border-rose-300 hover:text-rose-500 whitespace-nowrap">
                              취소
                            </button>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* 품목 — 칸을 맞춰 한 줄씩 (여러 줄이면 접어 두고 첫 품목만 한 줄로) */}
                    <div className="border-t border-slate-100 bg-slate-50/60 divide-y divide-slate-100">
                      {showItems ? g.items.map(r => (
                        <div key={r.id} data-req-item
                          onClick={() => setSel(s2 => ({ ...s2, [r.id]: !s2[r.id] }))}
                          className={`px-3.5 ${narrow ? 'py-1.5' : 'py-1'} flex flex-wrap items-center gap-x-2 gap-y-0.5 ${ITEM_GRID} text-xs cursor-pointer ${
                            sel[r.id] ? 'bg-indigo-50/80' : 'hover:bg-white'}`}>
                          <input type="checkbox" checked={!!sel[r.id]} readOnly
                            className="w-3.5 h-3.5 accent-indigo-600 pointer-events-none flex-shrink-0" />
                          {canEdit && r.item_id && r.status !== '완료' ? (
                            <button
                              onClick={e => { e.stopPropagation(); openChangeItem(r) }}
                              title="품번 바꾸기 — 같은 물건이 다른 코드로 있거나 대체품을 쓸 때"
                              className="font-mono font-bold text-indigo-600 truncate text-left hover:underline decoration-dotted">
                              {r.std_code || '-'}
                            </button>
                          ) : (
                            <span className="font-mono font-bold text-indigo-600 truncate">
                              {r.std_code || '-'}
                            </span>
                          )}
                          {/* 품목별 필요 사유 — 요청할 때 적은 것 (2026-10-01 목록에 안 보이던 것) */}
                          <span className="flex-1 min-w-[10rem] md:min-w-0">
                            <span className="flex items-center gap-1.5 min-w-0 overflow-hidden">
                              <span className="text-slate-700 truncate">{r.item_name}</span>
                              {split && !['완료', '반려'].includes(r.status) && (
                                <span data-item-who className={`flex-shrink-0 px-1.5 rounded text-[10px] font-bold whitespace-nowrap ${whoCls(String(r.handler || '').trim())}`}>{String(r.handler || '').trim() || '미배정'}</span>
                              )}
                              {cutLabel(r) && (
                                <span className="flex-shrink-0 px-1.5 py-0.5 rounded-md border border-amber-300 bg-amber-50 text-[10px] font-bold text-amber-800 whitespace-nowrap"
                                  title="절단 요청 — 총 절단길이 · 좌/우 탈피길이">
                                  {cutLabel(r)}
                                </span>
                              )}
                              {!narrow && r.reason && (
                                <span data-item-reason className="min-w-0 flex-1 truncate text-[11px] text-sky-700" title={`필요 사유: ${r.reason}`}>💬 {r.reason}</span>
                              )}
                              {!narrow && r.item_id && mrChk && !['완료', '반려'].includes(r.status) && (() => {
                                const j = judgeMr(mrChk, r.item_id, r.qty, r.req_date || r.created_at, r.req_no)
                                const w = j?.warn ? mrCheckText(j).filter(x => x.warn) : []
                                return w.length ? <span data-mr-check="warn" title={mrCheckText(j).map(x => x.t).join(' · ')} className="flex-shrink-0 ml-auto pl-1 text-[10.5px] font-bold text-amber-700 whitespace-nowrap">⚠ {w[0].t.replace(/\s*\(.*?\)\s*/g, ' ').trim()}</span> : null
                              })()}
                            </span>
                            {narrow && r.reason && (
                              <span className="block text-[11px] text-sky-700 truncate" title={`필요 사유: ${r.reason}`}>💬 {r.reason}</span>
                            )}
                            {narrow && r.item_id && mrChk && !['완료', '반려'].includes(r.status) && <MrCheckLine j={judgeMr(mrChk, r.item_id, r.qty, r.req_date || r.created_at, r.req_no)} />}
                            {rejPerItem && r.status === '반려' && (
                              <span data-item-reject className="block text-[11px] font-bold text-rose-600 break-words">⊗ 반려: {rejectReasonOf(r)}</span>
                            )}
                          </span>
                          {narrow ? (
                            <span className="min-w-0 text-[11px] text-slate-500 leading-tight">
                              <span className="block truncate">{r.maker || ''}</span>
                              <span className="block font-mono text-slate-400 truncate">{r.maker_code || ''}</span>
                            </span>
                          ) : (
                            <span className="min-w-0 text-[11px] text-slate-500 truncate" title={[r.maker, r.maker_code].filter(Boolean).join(' · ')}>
                              {r.maker || ''}{r.maker && r.maker_code ? ' · ' : ''}<span className="font-mono text-slate-400">{r.maker_code || ''}</span>
                            </span>
                          )}
                          <span className="font-bold text-slate-700 text-right whitespace-nowrap">
                            {n(r.qty)}<span className="font-normal text-slate-400 ml-0.5">{r.unit}</span>
                            {isPartial(r) && (
                              <span data-mr-partial className="block text-[10px] font-bold text-amber-600" title={`불출 ${n(r.issued_qty)} · 남은 ${n(leftOf(r))}`}>불출 {n(r.issued_qty)}/{n(r.qty)}</span>
                            )}
                          </span>
                          {/* 품목마다 준비되는 날이 다르다 */}
                          <span className="text-right text-[11px] font-bold text-rose-600 whitespace-nowrap">
                            {r.ready_date ? String(r.ready_date).slice(5).replace('-', '/') : ''}
                          </span>
                          {/* ⚠ 재고는 이 화면에 표시하지 않는다.
                              권한 판정이 어긋나 조회 계정에도 보이던 자리다.
                              담당자는 재고 화면·통합검색에서 본다. */}
                          <span className="flex items-center justify-end gap-1">
                            {r.status !== h.status && (
                              <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold border whitespace-nowrap ${(ST[r.status] || ST['요청']).cls}`}>
                                {r.status}
                              </span>
                            )}
                            {/* 한 건만 불출하는 경우가 잦다.
                                줄 클릭은 선택이므로 여기서 멈춰야 한다. */}
                            {canEdit && r.item_id && !['완료', '반려'].includes(r.status) && (
                              <button
                                onClick={e => { e.stopPropagation(); doIssue(false, r) }}
                                title="이 품목만 불출 — 수량을 정해 일부만 낼 수 있습니다"
                                className="px-1.5 py-0.5 rounded border border-emerald-300 text-emerald-700 bg-emerald-50 hover:bg-emerald-100 text-[10px] font-bold whitespace-nowrap">
                                불출
                              </button>
                            )}
                            {/* 내 요청 — 수량 고치기(확인 전) · 품목 빼기 (2026-12-03 교한 요청) */}
                            {r.is_mine && r.status === '요청' && (
                              <button data-mine-edit onClick={e => { e.stopPropagation(); editMineQty(r) }}
                                title="수량 고치기 — 담당자가 확인하기 전까지"
                                className="px-1 py-0.5 rounded border border-slate-200 bg-white text-slate-500 hover:border-indigo-300 hover:text-indigo-600 text-[10px] font-bold whitespace-nowrap">✏ 수량</button>
                            )}
                            {cancellable(r) && (
                              <button data-mine-remove onClick={e => { e.stopPropagation(); removeMineLine(r) }}
                                title="이 품목만 요청에서 빼기"
                                className="px-1 py-0.5 rounded border border-slate-200 bg-white text-slate-400 hover:border-rose-300 hover:text-rose-500 text-[10px] font-bold whitespace-nowrap">✕ 빼기</button>
                            )}
                          </span>
                        </div>
                      )) : (
                        <button data-card-summary onClick={() => setCardOpen(c => ({ ...c, [g.key]: true }))}
                          className="w-full px-3.5 py-1.5 flex items-center gap-2 text-xs text-left hover:bg-white">
                          <span className="px-1.5 py-0.5 rounded border border-slate-200 bg-white font-bold text-slate-500 whitespace-nowrap">품목 {n(g.items.length)}줄 ▾</span>
                          <span className="font-mono font-bold text-indigo-600 whitespace-nowrap">{first?.std_code || '-'}</span>
                          <span className="text-slate-600 truncate">{first?.item_name}</span>
                          <span className="text-slate-400 whitespace-nowrap">외 {n(g.items.length - 1)}품목</span>
                        </button>
                      )}
                    </div>

                    {g.items.some(r => !r.item_id && r.unit === '대분') && (
                      <p className="px-3.5 py-2 text-[11px] text-indigo-500 font-semibold border-t border-slate-100">
                        🧬 ASSY 자재 일체 — BOM 을 보고 불출해 주세요
                      </p>
                    )}
                  </div>
                )
              }

              // 완료 · 반려 · 전체 탭 — 검색 · 처리유형 · 정렬 (기본 최근 처리순)
              if (!liveTab) {
                if (list.length && !doneV.groups.length) return (
                  <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
                    찾는 요청이 없습니다
                    <button onClick={() => { setDQ(''); setDType(null) }} className="ml-2 text-xs font-bold text-indigo-600 hover:underline">조건 풀기</button>
                  </div>
                )
                return doneV.groups.map(renderGroup)
              }

              const TONE = {
                red:   { dot: 'bg-rose-500',  tx: 'text-rose-700',  line: 'bg-rose-100' },
                amber: { dot: 'bg-amber-500', tx: 'text-amber-800', line: 'bg-amber-100' },
                blue:  { dot: 'bg-sky-500',   tx: 'text-slate-800', line: 'bg-slate-100' },
                gray:  { dot: 'bg-slate-300', tx: 'text-slate-800', line: 'bg-slate-100' },
              }
              if (!reqView.shown.length) {
                return list.length ? (
                  <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
                    고른 조건에 맞는 요청이 없습니다{liveQ ? ` — 「${liveQ}」` : ''}
                    <button onClick={() => { setWho(null); setKpi(null); setCustSel(null); setLiveQ('') }} className="ml-2 text-xs font-bold text-indigo-600 hover:underline">조건 풀기</button>
                  </div>
                ) : null
              }
              if (liveView === 'table') return (
                <ItemTable rows={reqView.shown.flatMap(g => g.items).filter(r => !['완료', '반려'].includes(r.status) && (!poF || !poJ || poMatch(poF, poJ.get(r.item_id))))} sel={sel} setSel={setSel} canEdit={canEdit}
                  mrChk={mrChk} stock={mrStock} onIssue={(r) => doIssue(false, r)} grouped={itGroup} dupOnly={itDup} po={mrPo} judge={poJ} />
              )
              const secs = reqView.sections.filter(sec => sec.groups.length > 0)
              // 펼쳐진 구간에 아무것도 없으면(급한 게 없는 날) 맨 위 구간은 펼쳐 둔다 — 빈 화면으로 보이지 않게
              const noneOpen = !secs.some(sec => secOpen[sec.key] === true)
              return secs.map((sec, si) => {
                const t = TONE[sec.tone]
                // 조건을 걸었으면 접힌 구간에 숨지 않게 모두 펼친다
                const open = reqView.filtered || secOpen[sec.key] === true || (noneOpen && si === 0 && secOpen[sec.key] !== 'closed')
                const note = sec.key === 'now'
                  ? `필요일 지남 ${n(sec.groups.filter(g => g.overdue).length)} · 긴급 ${n(sec.groups.filter(g => g.urgent).length)} — 긴급 먼저, 오래 지난 순`
                  : sec.key === 'week' ? '이번 주 일요일까지 필요한 것'
                  : sec.key === 'later' ? '다음 주부터 필요한 것'
                  : sec.key === 'all' ? '급한 순 구간 없이 한 목록 — 오른쪽 위 순서에서 「급한 순」으로 되돌립니다'
                  : '오래된 요청 순'
                return (
                  <div key={sec.key} data-req-sec={sec.key} className="space-y-2">
                    <button onClick={() => setSecOpen(o => ({ ...o, [sec.key]: open ? 'closed' : true }))} disabled={reqView.filtered}
                      className="w-full flex items-center gap-2 pt-2 px-1 text-left">
                      <span className={`w-2.5 h-2.5 rounded-full flex-shrink-0 ${t.dot}`} />
                      <span className={`text-sm font-extrabold whitespace-nowrap ${t.tx}`}>{sec.label}</span>
                      <span className={`text-xs font-bold whitespace-nowrap ${t.tx}`}>{n(sec.groups.length)}건</span>
                      <span className="text-[11px] text-slate-400 truncate">{note}</span>
                      <span className={`flex-1 h-px ${t.line}`} />
                      {!reqView.filtered && <span className="text-[11px] font-bold text-slate-400 whitespace-nowrap">{open ? '접기 ▴' : '펼치기 ▾'}</span>}
                    </button>
                    {open && sec.groups.map(renderGroup)}
                  </div>
                )
              })
            })()}
          </div>
        </>
      )}

      {/* ───────── 이력 ───────── */}
      {tab === 'hist' && (
        <div className="space-y-3">
          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
            <p className="text-xs font-bold text-slate-500">기간 · 조건</p>

            {/* 달을 바로 고를 수 있게 — 대부분 "지난달 얼마나 나갔나" 를 본다 */}
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[11px] font-bold text-slate-400">빠른 선택</span>
              {[['이번 달', 0], ['지난달', 1], ['2달 전', 2]].map(([l, back]) => (
                <button key={l}
                  onClick={() => {
                    const d = new Date()
                    const s = new Date(d.getFullYear(), d.getMonth() - back, 1)
                    const e = new Date(d.getFullYear(), d.getMonth() - back + 1, 0)
                    const p = (x) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`
                    setHFrom(p(s)); setHTo(p(e))
                  }}
                  className="px-2.5 py-1.5 text-xs font-bold rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50">
                  {l}
                </button>
              ))}
              <button
                onClick={() => {
                  const d = new Date()
                  setHFrom(`${d.getFullYear()}-01-01`); setHTo(today())
                }}
                className="px-2.5 py-1.5 text-xs font-bold rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50">
                올해 전체
              </button>
            </div>

            <div className="grid sm:grid-cols-4 gap-3">
              <div>
                <label className="block text-[11px] font-bold text-slate-500 mb-1">시작일</label>
                <input type="date" value={hFrom} onChange={e => setHFrom(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg" />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-500 mb-1">종료일</label>
                <input type="date" value={hTo} onChange={e => setHTo(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg" />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-500 mb-1">확인부서</label>
                <select value={hDept || ''} onChange={e => setHDept(e.target.value || null)}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg">
                  <option value="">전체</option>
                  <option value="구매자재팀">구매자재팀</option>
                  <option value="하네스팀">하네스팀</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-500 mb-1">상태</label>
                <select value={hStatus || ''} onChange={e => setHStatus(e.target.value || null)}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg">
                  <option value="">전체</option>
                  {['요청', '확인', '처리중', '완료', '반려'].map(s =>
                    <option key={s} value={s}>{s}</option>)}
                </select>
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-500 mb-1">검색</label>
              <input value={hQ} onChange={e => setHQ(e.target.value)}
                placeholder="품번 · 품명 · 제조사 · 요청자 · 사용목적 · 요청번호"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg" />
              <p className="text-[11px] text-slate-400 mt-1">
                기간·부서만 조회로 가져오고, 상태와 검색어는 화면에서 걸러 냅니다 — 타이핑할 때마다 조회하지 않습니다.
              </p>
            </div>
          </div>

          {/* 월별 요약 */}
          {!hBusy && histMonths.length > 0 && (
            <div className="flex gap-2 flex-wrap">
              {histMonths.map(m => (
                <div key={m.ym} className="rounded-xl border border-slate-200 bg-white px-4 py-2.5">
                  <p className="text-xs font-bold text-slate-700">{m.ym}</p>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    총 <b className="text-slate-800">{n(m.cnt)}</b>건
                    {' · '}<span className="text-emerald-600">완료 {n(m.done)}</span>
                    {m.open > 0 && <>{' · '}<span className="text-amber-600">진행 {n(m.open)}</span></>}
                    {m.rej > 0 && <>{' · '}<span className="text-slate-400">반려 {n(m.rej)}</span></>}
                  </p>
                </div>
              ))}
            </div>
          )}

          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-xs text-slate-500 font-bold">{n(histRows.length)}건</span>
            {hist.length !== histRows.length && (
              <span className="text-xs text-slate-400">(조회 {n(hist.length)}건 중)</span>
            )}
            <button onClick={exportHistory} disabled={xlBusy || !histRows.length}
              title="지금 화면에 보이는 그대로 내려받습니다"
              className="ml-auto px-3 py-1.5 text-xs font-bold rounded-lg border border-emerald-300 text-emerald-700 bg-emerald-50 hover:bg-emerald-100 disabled:opacity-40 whitespace-nowrap">
              {xlBusy ? '…' : '📥 엑셀'}
            </button>
          </div>

          {hBusy && (
            <div className="rounded-xl border border-slate-200 bg-white overflow-hidden" data-mr-hist-loading>
              {[0, 1, 2, 3, 4, 5].map(i => <div key={i} className="flex items-center gap-4 px-3 py-3 border-t border-slate-100 first:border-0" data-skeleton><SkelBar w={70} h={11} /><SkelBar w={90} h={11} /><SkelBar w="30%" h={11} /><SkelBar w={50} h={11} className="ml-auto" /></div>)}
            </div>
          )}
          {!hBusy && !histRows.length && (
            <div className="rounded-xl border border-slate-200 bg-white p-10 text-center">
              <p className="text-3xl mb-2">📊</p>
              <p className="text-sm font-bold text-slate-600">해당 조건에 요청이 없습니다</p>
              <p className="text-xs text-slate-400 mt-1">기간을 넓혀 보세요.</p>
            </div>
          )}
          {!hBusy && histRows.length > 0 && (
            <ResizableTable cols={HIST_COLS} storageKey="mreq_hist_cols" fill fillMin={360}
              sortKey={hSortKey} sortDir={hSortDir} onSort={hOnSort}>
              {() => (
                <tbody>
                  {histSorted.map((r, i) => (
                    <tr key={`${r.req_no}-${r.std_code}-${i}`}
                      className="border-b border-slate-100 hover:bg-slate-50">
                      <td className="px-3 py-2 whitespace-nowrap overflow-hidden text-slate-500">{r.req_date || ''}</td>
                      <td className="px-3 py-2 whitespace-nowrap overflow-hidden font-mono text-slate-600">{r.req_no || ''}</td>
                      <td className="px-3 py-2 whitespace-nowrap overflow-hidden">
                        <span className={`px-1.5 py-0.5 rounded border text-[11px] font-bold ${ST[r.status]?.cls || 'border-slate-200 text-slate-500'}`}>
                          {r.status || ''}
                        </span>
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap overflow-hidden">
                        {r.check_dept && (
                          <span className={`px-1.5 py-0.5 rounded text-[11px] font-bold ${
                            String(r.check_dept).includes('하네스') ? 'bg-violet-100 text-violet-700' : 'bg-teal-100 text-teal-700'}`}>
                            {r.check_dept}
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap overflow-hidden text-slate-600">
                        {r.req_kind
                          ? (cutLabel(r) ? `절단 ${cutLabel(r, { icon: false })}` : r.req_kind)
                          : ''}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap overflow-hidden uppercase text-slate-500">{r.customer_code || ''}</td>
                      <td className="px-3 py-2 whitespace-nowrap overflow-hidden text-slate-600">{r.requester || ''}</td>
                      <td className="px-3 py-2 whitespace-nowrap overflow-hidden text-slate-600">{r.purpose || ''}</td>
                      <td className="px-3 py-2 whitespace-nowrap overflow-hidden text-slate-500">{r.unit_no || ''}</td>
                      <td className="px-3 py-2 whitespace-nowrap overflow-hidden font-mono text-slate-700">{r.std_code || ''}</td>
                      <td className="px-3 py-2 whitespace-nowrap overflow-hidden text-slate-700">{r.item_name || ''}</td>
                      <td className="px-3 py-2 whitespace-nowrap overflow-hidden text-sky-700" title={r.reason || ''}>{r.reason || ''}</td>
                      <td className="px-3 py-2 whitespace-nowrap overflow-hidden text-slate-500">{r.maker || ''}</td>
                      <td className="px-3 py-2 whitespace-nowrap overflow-hidden text-right font-bold text-slate-800">{n(r.qty)}</td>
                      <td className={`px-3 py-2 whitespace-nowrap overflow-hidden text-right ${isPartial(r) ? 'text-amber-600 font-bold' : 'text-emerald-700'}`}>{r.issued_qty == null ? '' : isPartial(r) ? `${n(r.issued_qty)}/${n(r.qty)}` : n(r.issued_qty)}</td>
                      <td className="px-3 py-2 whitespace-nowrap overflow-hidden text-slate-400">{r.unit || ''}</td>
                      <td className="px-3 py-2 whitespace-nowrap overflow-hidden text-slate-500">{r.need_date || ''}</td>
                      <td className="px-3 py-2 whitespace-nowrap overflow-hidden font-bold text-rose-600">{r.ready_date || ''}</td>
                      <td className="px-3 py-2 whitespace-nowrap overflow-hidden text-slate-600">{r.handler || ''}</td>
                      <td className="px-3 py-2 whitespace-nowrap overflow-hidden text-slate-500">{r.handle_type || ''}</td>
                      <td className="px-3 py-2 whitespace-nowrap overflow-hidden text-slate-400">
                        {r.handled_at ? kstDT(r.handled_at) : ''}
                      </td>
                      <td data-hist-memo className={`px-3 py-2 whitespace-nowrap overflow-hidden ${r.status === '반려' ? 'font-bold text-rose-600' : 'text-slate-500'}`}
                        title={r.status === '반려' ? `반려 사유: ${rejectReasonOf(r)}` : (r.handle_memo || '')}>
                        {r.status === '반려' ? `⊗ ${rejectReasonOf(r)}` : (r.handle_memo || '')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              )}
            </ResizableTable>
          )}
        </div>
      )}

      {/* ───────── 불출 가능일 회신 ───────── */}
      {readyForm && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl p-5 w-full max-w-md space-y-4"
            onClick={e => e.stopPropagation()}>
            <div>
              <h3 className="text-base font-bold text-slate-900">📅 불출 가능일 회신</h3>
              <p className="text-xs text-slate-400 mt-0.5">
                {n(readyForm.ids.length)}건. 요청자 화면에 크게 표시되고 알림도 갑니다.
              </p>
              {readyForm.blocked > 0 && (
                <p className="text-xs text-amber-600 mt-1 font-semibold">
                  ⚠️ 이미 처리된 {n(readyForm.blocked)}건은 빠졌습니다.
                </p>
              )}
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-500 mb-1">언제 준비됩니까 *</label>
              <input type="date" value={readyForm.date}
                onChange={e => setReadyForm(v => ({ ...v, date: e.target.value, hint: '' }))}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg" />
              {readyForm.hint && <p data-ready-hint className="text-[11px] text-indigo-600 mt-1">💡 {readyForm.hint} — 미리 채웠습니다 (확인하고 바꿔도 됩니다)</p>}
              <div className="flex gap-1.5 mt-2 flex-wrap">
                {[['오늘', 0], ['내일', 1], ['3일 뒤', 3], ['1주', 7], ['2주', 14], ['4주', 28]].map(([l, d]) => (
                  <button key={l}
                    onClick={() => {
                      const x = new Date(); x.setDate(x.getDate() + d)
                      setReadyForm(v => ({ ...v, date: ymdKST(x) }))
                    }}
                    className="px-2 py-1 text-[11px] font-bold rounded-lg border border-slate-200 text-slate-500 hover:bg-slate-50">
                    {l}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-500 mb-1">한마디 (선택)</label>
              <input value={readyForm.memo}
                onChange={e => setReadyForm(v => ({ ...v, memo: e.target.value }))}
                placeholder="예: 발주 완료, 입고 즉시 연락드립니다"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg" />
            </div>

            <div className="max-h-40 overflow-y-auto rounded-lg bg-slate-50 p-2.5 space-y-1">
              {readyForm.rows.map(r => (
                <p key={r.id} className="text-[11px] text-slate-500 truncate">
                  <span className="font-mono text-slate-400">{r.std_code || '-'}</span>{' '}
                  {r.item_name || ''}
                  {r.ready_date && <span className="text-rose-500 font-bold"> (지금 {String(r.ready_date).slice(5)})</span>}
                </p>
              ))}
            </div>
            <p className="text-[11px] text-slate-400">
              품목마다 날짜가 다르면 나눠서 고르고 두 번 회신하세요.
            </p>

            <div className="flex gap-2">
              <button onClick={() => setReadyForm(null)}
                className="px-4 py-2.5 text-sm font-semibold rounded-lg border border-slate-200 text-slate-600">
                취소
              </button>
              <button onClick={() => saveReady(true)} disabled={busy}
                className="px-3 py-2.5 text-sm font-semibold rounded-lg border border-slate-200 text-slate-500 disabled:opacity-40">
                지우기
              </button>
              <button onClick={() => saveReady(false)} disabled={busy}
                className="flex-1 py-2.5 text-sm font-bold rounded-lg bg-rose-600 text-white hover:bg-rose-700 disabled:opacity-40">
                {busy ? '처리 중…' : '회신'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ───────── 부서 변경 ───────── */}
      {reassign && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl p-5 w-full max-w-lg max-h-[85vh] overflow-y-auto space-y-4"
            onClick={e => e.stopPropagation()}>
            <div>
              <h3 className="text-base font-bold text-slate-900">🔀 부서 변경</h3>
              <p className="text-xs text-slate-400 mt-0.5">
                {n(reassign.ids.length)}건을 다른 팀으로 넘깁니다.
              </p>
              {reassign.blocked > 0 && (
                <p className="text-xs text-amber-600 mt-1 font-semibold">
                  ⚠️ 이미 처리된 {n(reassign.blocked)}건은 빠졌습니다 — 완료·반려는 넘길 수 없습니다.
                </p>
              )}
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-500 mb-1">어느 팀으로 *</label>
              <div className="flex gap-1">
                {['하네스팀', '구매자재팀'].map(d => (
                  <button key={d}
                    onClick={() => setReassign(v => ({
                      ...v, dept: d, kind: d === '하네스팀' ? (v.kind || '제작') : '',
                    }))}
                    className={`flex-1 px-2 py-2 text-xs font-bold rounded-lg border ${
                      reassign.dept === d
                        ? 'border-indigo-500 bg-indigo-600 text-white'
                        : 'border-slate-200 bg-white text-slate-500'}`}>
                    {d}
                  </button>
                ))}
              </div>
            </div>

            {reassign.dept === '하네스팀' && (
              <div>
                <label className="block text-[11px] font-bold text-slate-500 mb-1">요청 종류 *</label>
                <div className="flex gap-1">
                  {[['제작', '만들어 주세요'], ['절단', '잘라만 주세요'], ['자재', '자재만 주세요']].map(([k, t]) => (
                    <button key={k} title={t}
                      onClick={() => setReassign(v => ({ ...v, kind: k }))}
                      className={`flex-1 px-2 py-2 text-xs font-bold rounded-lg border ${
                        reassign.kind === k
                          ? 'border-indigo-500 bg-indigo-600 text-white'
                          : 'border-slate-200 bg-white text-slate-500'}`}>
                      {k}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {reassign.dept === '구매자재팀' && (
              <p className="text-xs text-slate-500 bg-slate-50 rounded-lg p-3 leading-relaxed">
                구매자재팀으로 넘기면 요청 종류(제작·절단)와 길이는 지워집니다.
              </p>
            )}

            {/* 절단은 품목마다 길이가 다르다 */}
            {reassign.dept === '하네스팀' && reassign.kind === '절단' && (
              <div className="space-y-1.5">
                <p className="text-[11px] font-bold text-slate-500">품목별 길이(mm) *</p>
                {reassign.rows.map(r => (
                  <div key={r.id} className="flex items-center gap-2">
                    <div className="flex-1 min-w-0">
                      <p className="text-xs font-semibold text-slate-700 truncate">{r.item_name || r.std_code || '(품명 없음)'}</p>
                      <p className="text-[11px] text-slate-400 font-mono truncate">{r.std_code || '-'} · {n(r.qty)}{r.unit || ''}</p>
                    </div>
                    <input type="number" min="1" value={reassign.cuts[r.id] ?? ''}
                      onChange={e => setReassign(v => ({ ...v, cuts: { ...v.cuts, [r.id]: e.target.value } }))}
                      placeholder="mm"
                      className="w-24 px-2 py-1.5 text-sm border border-slate-200 rounded-lg text-right" />
                  </div>
                ))}
              </div>
            )}

            <div className="flex gap-2 pt-1">
              <button onClick={() => setReassign(null)}
                className="px-4 py-2.5 text-sm font-semibold rounded-lg border border-slate-200 text-slate-600">
                취소
              </button>
              <button onClick={doReassign} disabled={busy}
                className="flex-1 py-2.5 text-sm font-bold rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-40">
                {busy ? '처리 중…' : `${n(reassign.ids.length)}건 → ${reassign.dept}`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 품번 바꾸기 — 같은 물건이 다른 코드로 있거나 대체품을 쓸 때 */}
      {ciRow && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl p-5 w-full max-w-lg space-y-3 max-h-[86vh] overflow-y-auto"
            onClick={e => e.stopPropagation()}>
            <div>
              <h3 className="text-base font-bold text-slate-900">🔀 품번 바꾸기</h3>
              <p className="text-xs text-slate-400 mt-0.5">
                요청에 올라온 코드 대신 다른 코드로 불출합니다. 바꾼 기록이 남습니다.
              </p>
            </div>

            <div className="rounded-xl bg-slate-50 border border-slate-200 px-3 py-2">
              <p className="font-mono text-sm font-bold text-slate-700">{ciRow.std_code}</p>
              <p className="text-xs text-slate-500">{ciRow.item_name}</p>
              <p className="text-[11px] text-slate-400">
                {ciRow.maker || '-'} / {ciRow.maker_code || '-'} · {n(ciRow.qty)}{ciRow.unit}
              </p>
            </div>

            {ciCands.length > 0 && (
              <div>
                <p className="text-xs font-bold text-slate-500 mb-1">
                  같은 제조사품번 <span className="text-slate-300">({ciCands.length})</span>
                </p>
                <div className="rounded-xl border border-slate-200 divide-y divide-slate-100">
                  {ciCands.map(c => (
                    <button key={c.std_code} onClick={() => doChangeItem(c.std_code)}
                      disabled={ciBusy}
                      className="w-full text-left px-3 py-2 hover:bg-indigo-50 disabled:opacity-40 flex items-center gap-2">
                      <span className="font-mono text-xs font-bold text-indigo-600 flex-shrink-0">{c.std_code}</span>
                      <span className="text-xs text-slate-500 flex-1 min-w-0 truncate">{c.item_name}</span>
                      <span className={`text-xs font-bold flex-shrink-0 ${
                        Number(c.stock_qty) >= Number(ciRow.qty) ? 'text-emerald-600'
                        : Number(c.stock_qty) > 0 ? 'text-amber-600' : 'text-slate-300'}`}>
                        재고 {n(c.stock_qty)}
                      </span>
                      {c.location && <span className="text-[11px] text-slate-400 flex-shrink-0">{c.location}</span>}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div>
              <p className="text-xs font-bold text-slate-500 mb-1">
                직접 찾기 <span className="text-slate-300 font-normal">— 대체품은 제조사품번이 다릅니다</span>
              </p>
              <input value={ciQ}
                onChange={e => { setCiQ(e.target.value); searchItems(e.target.value) }}
                placeholder="품번 · 품명 · 제조사품번 (2자 이상)"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg" />
              {ciHits.length > 0 && (
                <div className="mt-1.5 rounded-xl border border-slate-200 divide-y divide-slate-100 max-h-56 overflow-y-auto">
                  {ciHits.map(c => (
                    <button key={c.id} onClick={() => doChangeItem(c.std_code)}
                      disabled={ciBusy || c.std_code === ciRow.std_code}
                      className="w-full text-left px-3 py-2 hover:bg-indigo-50 disabled:opacity-40 flex items-center gap-2">
                      <span className="font-mono text-xs font-bold text-indigo-600 flex-shrink-0">{c.std_code}</span>
                      <span className="text-xs text-slate-500 flex-1 min-w-0 truncate">{c.name}</span>
                      <span className="text-[11px] text-slate-400 flex-shrink-0 truncate max-w-28">{c.manufacturer_code || ''}</span>
                      <span className={`text-xs font-bold flex-shrink-0 ${
                        Number(c.stock_qty) > 0 ? 'text-emerald-600' : 'text-slate-300'}`}>
                        {c.stock_qty == null ? '-' : n(c.stock_qty)}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-500 mb-1">바꾸는 사유 (선택)</label>
              <input value={ciMemo} onChange={e => setCiMemo(e.target.value)}
                placeholder="예: 대체품 사용 · 주 사용 코드로 변경"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg" />
            </div>

            <button onClick={() => setCiRow(null)}
              className="w-full py-2 text-sm font-semibold rounded-lg border border-slate-200 text-slate-500">
              닫기
            </button>
          </div>
        </div>
      )}

      <PoCart open={cartOpen} onClose={() => setCartOpen(false)} />
    </div>
  )
}
