import { EmptyRow } from '../../components/ui/EmptyState'
// CSK 생산관리 표 — 머리글을 CSK 생산 일정표 엑셀에 맞춘다 (2026-10-07)
//   일정표 값은 production.csk 에 들어 있다 (lib/cskSchedule.js). 상태만 포털에서 바꾼다.
//   일정표 없이 손으로 넣은 예전 CSK 줄도 같은 표에 보인다 (관리번호 = 호기 · 규격 = 품번).
import { useState } from 'react'
import { cskOrdered, optionLines } from '../../lib/cskSchedule'
import QcCell from '../../components/QcCell'
import { qcKey } from '../../lib/prodAuto'
import { kst } from '../../lib/utils'
import { prodGroupKey, isDataRow } from '../../lib/prodGroup'
import KindHeadRow from './KindHeadRow'

const dayMs = 86400000
const dOf = (d) => { if (!d) return null; const x = new Date(String(d).slice(0, 10) + 'T00:00:00'); if (isNaN(x)) return null; return Math.round((x - new Date(new Date().toDateString())) / dayMs) }
const md = (d) => (d ? kst(d).slice(5, 10).replace('-', '/') : '')

// 일정표 칸 중 ITEM NO. · 품번 · 품명 · 입고 요청일 · 납품 완료일 · 회계는 화면에서 뺐다 (2026-10-07 사용자 정리)
//   값은 그대로 저장되어 있어 검색 · 다시 올리기에는 쓰인다. 다시 보이게 하려면 여기 칸만 되살리면 된다.
export const CSK_COLSPAN = 12   // v4.260.0 — 노트북(1366)에 다 들어오게 21칸 → 13칸 (두 값을 한 칸 두 줄로)

// 검색에 쓰는 글자 — 화면에 보이는 열은 모두 찾을 수 있게
export const cskHay = (r) => {
  const c = r.csk || {}
  return [r.hogi, r.pn, r.name, r.part, r.memo, r.manager, c.gubun, c.po_no, c.spec, c.plnd, c.prod, c.pre_assy, c.pn, c.name, c.memo, c.memo1, c.chg, c.no]
    .filter(Boolean).join(' ').toLowerCase()
}
// 같은 납품 예정일 안에서는 일정표 NO/ 순
export const cskNo = (r) => { const n = parseInt(String(r?.csk?.no || '').replace(/\D/g, ''), 10); return Number.isFinite(n) ? n : 9e9 }

function OptionModal({ row, onClose }) {
  const c = row.csk || {}
  const lines = optionLines(c.option)
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-2xl max-h-[85vh] flex flex-col" onClick={e => e.stopPropagation()}>
        <div className="px-5 py-3.5 border-b border-slate-100 flex items-start justify-between gap-3">
          <div>
            <p className="text-sm font-bold text-slate-800">Option — {row.hogi}</p>
            <p className="text-xs text-slate-400 font-mono">{c.spec || row.pn}{c.memo1 ? ` · ${c.memo1}` : ''}</p>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-600 text-lg leading-none">✕</button>
        </div>
        <div className="p-5 overflow-y-auto">
          {lines.length === 0 ? <p className="text-sm text-slate-400">적힌 Option 이 없습니다</p> : (
            <ol className="space-y-1.5 text-xs text-slate-700">
              {lines.map((l, i) => <li key={i} className="px-2.5 py-1.5 rounded-lg bg-slate-50 whitespace-pre-wrap">{l}</li>)}
            </ol>
          )}
        </div>
      </div>
    </div>
  )
}

export function CskTable({ list, sel, setSel, rowSel, onField, onEdit, statusOpts, statusColor, qcLatest = new Map(), qcHist = new Map(), qcSetup = false, onQc, kindColor = null }) {
  const truthy = (v) => v === true || (typeof v === 'string' && v.trim() !== '' && v !== 'false')
  const [opt, setOpt] = useState(null)
  const ids = list.filter(isDataRow).map(r => r.id)
  // v4.300.0 — 품목군(품번) 색 띠 · 「🎨 품목군으로 묶기」 머리줄
  const barOf = (r) => (kindColor ? kindColor(prodGroupKey(r, false)).bar : null)
  const th = 'px-1.5 py-1.5 font-bold'
  return (
    <>
      <table className="pm-lines w-full text-xs whitespace-nowrap" data-csk-table>
        <thead className="sticky top-0 z-10">
          <tr className="border-b border-slate-200 bg-slate-50 text-slate-400 text-center">
            <th className="px-1 py-2 w-7">
              <input type="checkbox" checked={ids.length > 0 && ids.every(id => sel.has(id))}
                onChange={e => setSel(e.target.checked ? new Set(ids) : new Set())} />
            </th>
            <th className={`${th} text-left`}>관리번호<br /><span className="text-[11px] font-semibold text-slate-300">NO/ · 구분</span></th>
            <th className={th} title="포털에서 관리하는 진행 상태 — 일정표에는 없는 칸">상태</th>
            <th className={th} title="누르면 자재불출 ✔ — 상태가 제작 전이면 「제작대기」로 (v4.116.0)">자재<br />불출</th>
            <th className={th} title="누르면 제작완료 ✔ — 상태 「품질검수」로">제작<br />완료</th>
            <th className={`${th} bg-violet-50/60 text-violet-500`} title="품질 검수 — 합격이면 상태 「납품대기」로">품질<br />검수</th>
            <th className={`${th} text-left`}>발주 번호<br /><span className="text-[11px] font-semibold text-slate-300">발주일자</span></th>
            <th className={`${th} text-left`}>규격<br /><span className="text-[11px] font-semibold text-slate-300">PRE ASSY 품번</span></th>
            <th className={`${th} text-left`}>Plnd<br /><span className="text-[11px] font-semibold text-slate-300">Prod order</span></th>
            <th className={th}>Q'TY</th>
            <th className={`${th} text-left`}>납품 예정일<br /><span className="text-[11px] font-semibold text-slate-300">자재 반출일</span></th>
            <th className={`${th} text-left`}>비고<br /><span className="text-[11px] font-semibold text-slate-300">비고1</span></th>
            <th className={`${th} text-left`} title="지난주 일정 → 변경 후 일정 · 변경 현황">Option<br /><span className="text-[11px] font-semibold text-slate-300">변경 현황</span></th>
          </tr>
        </thead>
        <tbody>
          {list.length === 0 ? (
            <EmptyRow cols={CSK_COLSPAN + 1} title="등록된 호기가 없습니다 — 「📅 일정표 올리기」로 CSK 생산 일정표 엑셀을 올려 주세요" />
          ) : list.map((r) => r._grp ? (
            <KindHeadRow key={'k' + r._grp} g={r} cols={CSK_COLSPAN + 1} color={kindColor ? kindColor(r._grp) : { bar: '#e2e8f0', chip: 'bg-slate-100 text-slate-500' }} dateLabel="납품 예정일" />
          ) : r._month ? (
            <tr key={'m' + r._month} className="bg-indigo-50/60 border-b border-indigo-100">
              <td colSpan={CSK_COLSPAN + 1} className="px-3 py-1.5 text-[11px] font-bold text-indigo-600">
                {r._month === '미정' ? '납품 예정일 미정' : `${r._month.slice(0, 4)}년 ${+r._month.slice(5, 7)}월`}
              </td>
            </tr>
          ) : (() => {
            const c = r.csk || {}
            const due = c.due || r.req_date
            const d = r.status === '완료' ? null : dOf(due)
            const lines = optionLines(c.option)
            const ordered = r.csk ? cskOrdered(c) : !!r.po_received
            return (
              <tr key={r.id}
                onMouseDown={e => rowSel.start(r.id, e, sel.has(r.id))}
                onMouseEnter={e => rowSel.over(r.id, e)}
                className={`border-b border-slate-100 hover:bg-slate-50 text-center select-none ${sel.has(r.id) ? 'bg-indigo-50/50' : ''} ${r.status === '완료' ? 'text-slate-400' : ''}`}>
                <td className="px-1 py-2" data-kind-bar={barOf(r) || undefined} style={barOf(r) ? { boxShadow: `inset 3px 0 0 ${barOf(r)}` } : undefined}><input type="checkbox" checked={sel.has(r.id)} readOnly className="pointer-events-none" /></td>
                <td data-no-select className="px-1.5 py-1.5 text-left font-mono font-bold text-indigo-600 cursor-pointer hover:underline" onClick={() => onEdit(r)}>
                  {r.hogi || '—'}
                  <div className="font-normal text-[11px] text-slate-400">{c.no || '—'} · {c.gubun || r.part || '—'}</div>
                  {c.gone && <span data-csk-gone className="ml-1 px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 text-[11px] font-bold font-sans" title={`${c.gone_at || ''} 올린 일정표부터 빠진 줄입니다 — 납품이 끝났으면 상태를 완료로 바꿔 주세요`}>일정표에서 빠짐</span>}
                </td>
                <td data-no-select className="px-1.5 py-1.5">
                  <select value={r.status || 'PO접수'} onChange={e => onField(r.id, 'status', e.target.value)}
                    className={`px-1.5 py-0.5 rounded-full text-[11px] font-bold border-0 cursor-pointer ${statusColor[r.status] || statusColor['PO접수'] || ''}`}>
                    {statusOpts.map(o => <option key={o} value={o}>{o}</option>)}
                  </select>
                </td>
                <td data-no-select data-csk-mat className="px-1.5 py-1.5 cursor-pointer" onClick={() => onField(r.id, 'part_issue', truthy(r.part_issue) ? null : 'true')}>
                  {truthy(r.part_issue) ? <span className="text-blue-600 font-semibold">✔ 불출</span> : <span className="text-slate-300 hover:text-blue-500">불출</span>}
                </td>
                <td data-no-select data-csk-made className="px-1.5 py-1.5 cursor-pointer" onClick={() => onField(r.id, 'elec_recv', !r.elec_recv)}>
                  {r.elec_recv ? <span className="text-violet-600 font-semibold">✔ 완료</span> : <span className="text-slate-300 hover:text-violet-500">완료</span>}
                </td>
                <td data-no-select data-csk-qc className="px-1.5 py-1.5 bg-violet-50/30">
                  <QcCell testId={`${r.id}|all`} title={`${r.hogi || ''} 검수`} cur={qcLatest.get(qcKey(r.id, 'all'))} hist={qcHist.get(qcKey(r.id, 'all'))}
                    disabled={!qcSetup || !onQc} disabledWhy="검수 기록 표가 아직 없습니다 — 생산관리_검수_반영_261029.sql 실행 필요"
                    onSave={(res, memo) => onQc(r, 'all', res, memo)} />
                </td>
                <td className="px-1.5 py-1.5 text-left font-mono">
                  {!r.csk ? '—' : ordered ? <span className="text-slate-700">{c.po_no}</span>
                    : <span className="px-1.5 py-0.5 rounded-full bg-amber-50 text-amber-700 text-[11px] font-bold font-sans">{c.po_no || '발주 예정'}</span>}
                  <div className="text-[11px] text-slate-400">{md(c.order_date) || '—'}</div>
                </td>
                <td className="px-1.5 py-1.5 text-left font-mono text-slate-700" title={[c.spec || r.pn, c.pre_assy && `PRE ASSY ${c.pre_assy}`, c.name || (r.csk ? '' : r.name), c.pn && `품번 ${c.pn}`, c.in_req && `입고 요청일 ${c.in_req}`, c.done && `납품 완료일 ${c.done}`].filter(Boolean).join(' · ') || undefined}><div className="truncate max-w-[170px]">{c.spec || r.pn || '—'}</div><div className="text-[11px] text-slate-400 truncate max-w-[170px]">{c.pre_assy || ''}</div></td>
                <td className="px-1.5 py-1.5 text-left font-mono text-slate-600">{c.plnd || '—'}<div className={`text-[11px] ${/^tba$/i.test(c.prod || '') ? 'text-slate-300' : 'text-slate-400'}`}>{c.prod || '—'}</div></td>
                <td className="px-1.5 py-1.5 font-mono font-bold text-slate-700">{c.qty || '—'}</td>
                <td className="px-1.5 py-1.5 text-left font-mono font-bold text-slate-800">
                  {md(due) || '—'}
                  {d !== null && <span className={`ml-1 px-1 rounded text-[11px] ${d < 0 ? 'bg-red-50 text-red-600' : d <= 7 ? 'bg-orange-50 text-orange-600' : 'text-slate-400'}`}>{d < 0 ? `${-d}일 지남` : d === 0 ? '오늘' : `D-${d}`}</span>}
                  {c.mat_out && <div className="font-normal text-[11px] text-slate-400">반출 {md(c.mat_out)}</div>}
                </td>
                <td className="px-1.5 py-1.5 text-left text-slate-600" title={[c.memo, c.memo1].filter(Boolean).join('\n')}><div className="truncate max-w-[130px]">{c.memo || '—'}</div>{c.memo1 && <div className="text-[11px] text-slate-400 truncate max-w-[130px]">{c.memo1}</div>}</td>
                <td data-no-select className="px-1.5 py-1.5 text-left">
                  {lines.length === 0 ? <span className="text-slate-300">—</span> : (
                    <button data-csk-option onClick={() => setOpt(r)} title={lines.slice(0, 6).join('\n') + (lines.length > 6 ? '\n…' : '')}
                      className="px-1.5 py-0.5 rounded border border-slate-200 bg-white text-[11px] font-bold text-slate-600 hover:border-indigo-300 hover:text-indigo-600">
                      {lines.length}항목 ▸
                    </button>
                  )}
                  <div className="mt-0.5">
                  {c.chg ? (
                    <span className={`px-1.5 py-0.5 rounded-full text-[11px] font-bold ${/신규/.test(c.chg) ? 'bg-sky-50 text-sky-700' : /단축/.test(c.chg) ? 'bg-rose-50 text-rose-700' : 'bg-amber-50 text-amber-700'}`}>{c.chg}</span>
                  ) : null}
                  {(c.prev || c.next) && <span className="ml-1 font-mono text-[11px] text-slate-400">{md(c.prev) || '?'}→{md(c.next) || '?'}</span>}
                  </div>
                </td>
              </tr>
            )
          })())}
        </tbody>
      </table>
      {opt && <OptionModal row={opt} onClose={() => setOpt(null)} />}
    </>
  )
}
