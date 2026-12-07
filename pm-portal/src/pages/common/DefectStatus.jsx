// 자재 › 불량접수현황 (v4.298.0 · 남기문 대리 건의서 2026-12-04 선택 검토)
//   자재요청에서 「불량 교환 · 파손 교환」으로 접수한 건(EX-…)을 번호별로:
//   현장 불출(대체품) · 처리 결과(교환 · 수리 · 폐기) · 처리 수량 · 미결 수량 · 수신 업체 · 사진 · A/S 요청서
//   처리 결과는 기록만 — 재고 입고는 지금처럼 「입고」 화면에서 (여기서 재고를 바꾸지 않음)
import { useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import PageHead from '../../components/PageHead'
import { KpiCard, KpiRow } from '../../components/ui/Kpi'
import { supabase } from '../../lib/supabase'
import { fetchVendors } from '../../lib/vendorsQuery'
import { toastError, toastSuccess } from '../../lib/toast'
import { useCanEdit, useMe } from '../../hooks/useProfile'
import { defectState, photoUrls, openAsRequest, isNoSql, EX_RESULTS } from '../../lib/defect'
import { todayISO } from '../../lib/utils'
import Spin from '../../components/ux/Spin'

const n = (v) => Number(v || 0).toLocaleString('ko-KR')
const ymd = (t) => (t ? new Date(Date.parse(t) + 9 * 3600000).toISOString().slice(0, 10) : '')
const STATE_CLS = { '반려': 'bg-slate-100 text-slate-400', '종결': 'bg-emerald-100 text-emerald-700', '일부 처리': 'bg-sky-100 text-sky-700', '교환품 대기': 'bg-amber-100 text-amber-800', '수리 대기': 'bg-amber-100 text-amber-800', '불출 전': 'bg-slate-100 text-slate-600' }

export default function DefectStatus() {
  const qc = useQueryClient()
  const canEdit = useCanEdit()
  const me = useMe()
  const [view, setView] = useState('open')   // open 미결 · all 전체
  const [q, setQ] = useState('')
  const [edit, setEdit] = useState(null)     // 처리 결과 적는 건
  const [photo, setPhoto] = useState(null)   // { list: [url], i }

  const { data: rows = [], isLoading, error } = useQuery({
    queryKey: ['defectList', 'all'],
    queryFn: async () => { const { data, error } = await supabase.rpc('pm_defect_list', { p_days: 3650 }); if (error) throw error; return data || [] },
    staleTime: 30 * 1000,
  })
  const noSql = error && isNoSql(error)

  const all = useMemo(() => rows.map(r => ({ ...r, st: defectState(r) })), [rows])
  const month = todayISO().slice(0, 7)
  const kpi = useMemo(() => ({
    open: all.filter(r => r.st.open > 0).length,
    openQty: all.reduce((s, r) => s + r.st.open, 0),
    wait: all.filter(r => r.st.open > 0 && r.st.issued > 0).length,
    month: all.filter(r => ymd(r.created_at).slice(0, 7) === month).length,
    done: all.filter(r => r.st.open === 0).length,
  }), [all, month])
  const shown = useMemo(() => {
    const ks = q.trim().toUpperCase().split(/\s+/).filter(Boolean)
    return all.filter(r => (view === 'all' || r.st.open > 0) &&
      ks.every(k => [r.req_no, r.std_code, r.item_name, r.maker, r.maker_code, r.requester, r.vendor_name, r.purpose].some(v => String(v || '').toUpperCase().includes(k))))
  }, [all, view, q])

  async function showPhotos(r, i = 0) {
    try {
      const m = await photoUrls(r.ex_photos)
      const list = (r.ex_photos || []).map(p => m.get(p)).filter(Boolean)
      if (!list.length) { toastError('사진을 불러오지 못했습니다'); return }
      setPhoto({ list, i: Math.min(i, list.length - 1), no: r.req_no })
    } catch (e) { toastError('사진 불러오기 실패: ' + e.message) }
  }
  async function printOne(r) {
    try { await openAsRequest([r], me?.name || '') } catch (e) { toastError('A/S 요청서 실패: ' + e.message) }
  }

  return (
    <div className="space-y-4">
      <PageHead crumb="자재" title="불량접수현황"
        desc="자재요청에서 「불량 교환 · 파손 교환」으로 접수한 건을 번호(EX-…)별로 봅니다 — 현장 불출 · 처리 결과(교환 · 수리 · 폐기) · 미결 수량. 접수는 「자재 요청 › 새 요청」에서." />

      {noSql ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800" data-defect-nosql>
          교환 접수 SQL 이 아직 반영되지 않았습니다 — <b>불량교환접수_반영_261204.sql</b> 을 Supabase SQL Editor 에서 실행하면 이 화면이 열립니다.
        </div>
      ) : error ? (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">불러오기 실패: {error.message}</div>
      ) : (<>
        <KpiRow>
          <KpiCard tone="red" label="미결 건" value={kpi.open} loading={isLoading} note={`미결 수량 ${n(kpi.openQty)}`} onClick={() => setView('open')} on={view === 'open'} data="open" />
          <KpiCard tone="amber" label="대체품 먼저 불출" value={kpi.wait} loading={isLoading} note="현장에 먼저 주고 교환품 · 수리품 기다리는 건" tip="이 건들은 업체 교환품이 들어올 때까지 재고가 모자라거나 마이너스로 보일 수 있습니다" />
          <KpiCard tone="blue" label="이번 달 접수" value={kpi.month} loading={isLoading} />
          <KpiCard tone="green" label="종결" value={kpi.done} loading={isLoading} onClick={() => setView(view === 'all' ? 'open' : 'all')} on={view === 'all'} note="누르면 종결 포함 전체" data="all" />
        </KpiRow>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-lg border border-slate-200 overflow-hidden text-xs font-bold">
            {[['open', '미결만'], ['all', '전체']].map(([k, t]) => (
              <button key={k} onClick={() => setView(k)} data-defect-view={k}
                className={`px-3 py-1.5 ${view === k ? 'bg-indigo-600 text-white' : 'bg-white text-slate-500'}`}>{t}</button>
            ))}
          </div>
          <input value={q} onChange={e => setQ(e.target.value)} placeholder="찾기 — 번호 · 품번 · 품명 · 제조사품번 · 요청자 · 업체"
            className="flex-1 min-w-[200px] max-w-md px-3 py-1.5 text-sm border border-slate-200 rounded-lg" data-defect-q />
          <span className="text-xs text-slate-400">{n(shown.length)}건</span>
        </div>

        {isLoading ? <div className="py-10 text-center text-slate-400"><Spin /></div>
          : !shown.length ? (
            <div className="rounded-xl border border-slate-200 bg-white py-10 text-center text-sm text-slate-400" data-defect-empty>
              {all.length ? (view === 'open' ? '미결인 교환 접수가 없습니다 — 「전체」에서 종결 건을 볼 수 있습니다' : '찾는 조건에 맞는 건이 없습니다') : '아직 교환 접수가 없습니다 — 자재 요청 › 새 요청에서 「불량 교환 · 파손 교환」을 고르면 여기에 쌓입니다'}
            </div>
          ) : (
            <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
              <table className="w-full text-xs" style={{ minWidth: 980 }} data-defect-table>
                <thead className="bg-slate-50 text-slate-500"><tr className="text-left">
                  <th className="px-3 py-2">불량접수번호</th><th className="px-2 py-2">처리 상태</th><th className="px-2 py-2">품목</th>
                  <th className="px-2 py-2 text-right">접수</th><th className="px-2 py-2 text-right">현장 불출</th><th className="px-2 py-2">처리 결과</th>
                  <th className="px-2 py-2 text-right">미결</th><th className="px-2 py-2">수신 업체</th><th className="px-2 py-2">사진</th><th className="px-2 py-2"></th>
                </tr></thead>
                <tbody>
                  {shown.map(r => (
                    <tr key={r.id} className="border-t border-slate-100 align-top" data-defect-row={r.req_no}>
                      <td className="px-3 py-2 whitespace-nowrap">
                        <div className="font-mono font-bold text-slate-700">{r.req_no}</div>
                        <span className={`inline-block mt-0.5 px-1.5 py-0.5 rounded text-[11px] font-bold ${r.ex_type === '파손' ? 'bg-amber-100 text-amber-800' : 'bg-rose-100 text-rose-700'}`}>{r.ex_type === '파손' ? '💥 파손' : '🔁 불량'}</span>
                        <span className="ml-1 text-[11px] text-slate-400">{ymd(r.created_at)} · {r.requester || '-'}</span>
                      </td>
                      <td className="px-2 py-2"><span className={`px-1.5 py-0.5 rounded text-[11px] font-bold whitespace-nowrap ${STATE_CLS[r.st.label] || ''}`} data-defect-state>{r.st.label}</span>
                        <div className="text-[11px] text-slate-400 mt-0.5">요청 {r.status}</div></td>
                      <td className="px-2 py-2 max-w-[260px]">
                        <div className="font-mono text-indigo-600">{r.std_code || '-'}</div>
                        <div className="text-slate-700 truncate" title={r.item_name}>{r.item_name}</div>
                        <div className="text-[11px] text-slate-400 truncate" title={r.purpose}>{r.purpose}</div>
                      </td>
                      <td className="px-2 py-2 text-right whitespace-nowrap font-bold">{n(r.qty)} <span className="font-normal text-slate-400">{r.unit}</span></td>
                      <td className="px-2 py-2 text-right whitespace-nowrap">{n(r.st.issued)}</td>
                      <td className="px-2 py-2 whitespace-nowrap">{r.ex_result ? <><b>{r.ex_result}</b> {n(r.st.done)}{r.ex_done_date ? <span className="text-slate-400"> · {r.ex_done_date.slice(5)}</span> : ''}</> : <span className="text-slate-300">-</span>}
                        {r.ex_memo && <div className="text-[11px] text-slate-400 max-w-[160px] truncate" title={r.ex_memo}>{r.ex_memo}</div>}</td>
                      <td className={`px-2 py-2 text-right whitespace-nowrap font-bold ${r.st.open ? 'text-rose-600' : 'text-slate-300'}`} data-defect-open>{n(r.st.open)}</td>
                      <td className="px-2 py-2 max-w-[140px] truncate" title={r.vendor_name || ''}>{r.vendor_name || <span className="text-slate-300">미정</span>}{!r.vendor_is_set && r.vendor_name && <div className="text-[11px] text-slate-400">기준코드 구매처</div>}</td>
                      <td className="px-2 py-2 whitespace-nowrap">{(r.ex_photos || []).length
                        ? <button onClick={() => showPhotos(r)} className="text-indigo-600 font-bold hover:underline" data-defect-photo>📷 {(r.ex_photos || []).length}장</button>
                        : <span className="text-rose-500">없음</span>}</td>
                      <td className="px-2 py-2 whitespace-nowrap text-right">
                        <button onClick={() => printOne(r)} data-defect-print className="px-2 py-1 rounded-lg border border-rose-200 text-rose-700 bg-rose-50 font-bold hover:bg-rose-100">🖨 A/S 요청서</button>
                        {canEdit && <button onClick={() => setEdit(r)} data-defect-edit className="ml-1 px-2 py-1 rounded-lg border border-slate-200 text-slate-600 bg-white font-bold hover:bg-slate-50">✏ 처리</button>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        <p className="text-[11px] text-slate-400 leading-relaxed">
          미결 = 접수 수량 − 처리 수량. 교환은 교환품이 들어온 수량, 수리는 수리품을 돌려받은 수량, 폐기는 폐기한 수량을 적으면 그만큼 정리됩니다.
          처리 결과는 기록만 합니다 — 교환품 재고 입고는 지금처럼 「입고」 화면에서 해 주세요.
        </p>
      </>)}

      {edit && <EditDialog r={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); qc.invalidateQueries({ queryKey: ['defectList'] }) }} />}
      {photo && (
        <div className="fixed inset-0 z-50 bg-black/80 flex flex-col" data-defect-viewer>
          <div className="flex items-center gap-2 p-3 text-white text-sm">
            <b className="font-mono">{photo.no}</b><span>{photo.i + 1} / {photo.list.length}</span>
            <button onClick={() => setPhoto(null)} className="ml-auto px-3 py-1.5 rounded-lg bg-white/15 font-bold">닫기 ✕</button>
          </div>
          <div className="flex-1 min-h-0 flex items-center justify-center gap-2 px-2 pb-4">
            {photo.list.length > 1 && <button onClick={() => setPhoto(p => ({ ...p, i: (p.i + p.list.length - 1) % p.list.length }))} className="text-white text-2xl px-3 py-6">‹</button>}
            <img src={photo.list[photo.i]} alt="" className="max-h-full max-w-full object-contain" />
            {photo.list.length > 1 && <button onClick={() => setPhoto(p => ({ ...p, i: (p.i + 1) % p.list.length }))} className="text-white text-2xl px-3 py-6">›</button>}
          </div>
        </div>
      )}
    </div>
  )
}

// 처리 결과 · 수신 업체 — 편집 권한만 (서버 pm_defect_save 도 확인). 닫기 버튼으로만 닫힘
function EditDialog({ r, onClose, onSaved }) {
  const { data: vendors = [] } = useQuery({ queryKey: ['vendors'], queryFn: fetchVendors, staleTime: 5 * 60 * 1000 })
  const [vendorId, setVendorId] = useState(r.vendor_is_set ? r.vendor_id : '')
  const [result, setResult] = useState(r.ex_result || '')
  const [qty, setQty] = useState(String(Number(r.ex_done_qty) || 0))
  const [date, setDate] = useState(r.ex_done_date || '')
  const [memo, setMemo] = useState(r.ex_memo || '')
  const [busy, setBusy] = useState(false)
  const max = Number(r.qty) || 0
  const nq = Number(qty)
  const err = !(nq >= 0 && nq <= max) ? `처리 수량은 0 ~ ${max} 사이입니다` : nq > 0 && !result ? '처리 결과(교환 · 수리 · 폐기)를 골라 주세요' : ''
  async function save() {
    if (err) return
    setBusy(true)
    try {
      const { error } = await supabase.rpc('pm_defect_save', { p_id: r.id, p_vendor_id: vendorId || null, p_result: result || null, p_done_qty: nq, p_done_date: date || null, p_memo: memo })
      if (error) throw error
      toastSuccess(`${r.req_no} 저장 — 미결 ${Math.max(max - nq, 0).toLocaleString('ko-KR')}`)
      onSaved()
    } catch (e) { toastError('저장 실패: ' + e.message) }
    finally { setBusy(false) }
  }
  const hint = { '교환': '교환품이 들어온 수량', '수리': '수리품을 돌려받은 수량', '폐기': '폐기한 수량' }
  return (
    <div className="fixed inset-0 z-40 bg-black/40 flex items-center justify-center p-3" data-defect-dialog>
      <div className="bg-white rounded-xl shadow-xl w-full max-w-md max-h-[90vh] overflow-y-auto p-4 space-y-3">
        <div className="flex items-start gap-2">
          <div className="min-w-0"><p className="font-mono font-bold text-slate-800">{r.req_no}</p>
            <p className="text-xs text-slate-500 truncate">{r.std_code} · {r.item_name} · 접수 {n(r.qty)}{r.unit || ''} · 현장 불출 {n(r.issued_qty)}</p></div>
          <button onClick={onClose} className="ml-auto px-2 py-1 text-slate-400 hover:text-slate-600 font-bold">✕</button>
        </div>
        <div>
          <label className="block text-[11px] font-bold text-slate-500 mb-1">A/S 수신 업체</label>
          <select value={vendorId || ''} onChange={e => setVendorId(e.target.value)} className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white" data-defect-vendor>
            <option value="">기준코드 구매처 그대로{!r.vendor_is_set && r.vendor_name ? ` (${r.vendor_name})` : ''}</option>
            {vendors.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
          </select>
        </div>
        <div>
          <label className="block text-[11px] font-bold text-slate-500 mb-1">처리 결과</label>
          <div className="grid grid-cols-4 gap-1">
            {[['', '아직'], ...EX_RESULTS.map(x => [x, x])].map(([k, t]) => (
              <button key={k || 'none'} type="button" onClick={() => setResult(k)} data-defect-result={t}
                className={`py-2 text-xs font-bold rounded-lg border ${result === k ? 'border-indigo-500 bg-indigo-600 text-white' : 'border-slate-200 bg-white text-slate-500'}`}>{t}</button>
            ))}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="block text-[11px] font-bold text-slate-500 mb-1">처리 수량 <span className="font-normal">{result ? `(${hint[result]})` : ''}</span></label>
            <input type="number" inputMode="decimal" min="0" max={max} value={qty} onChange={e => setQty(e.target.value)} data-defect-qty
              className="w-full px-3 py-2 text-sm text-right font-bold border border-slate-200 rounded-lg" />
          </div>
          <div>
            <label className="block text-[11px] font-bold text-slate-500 mb-1">처리일</label>
            <input type="date" value={date} onChange={e => setDate(e.target.value)} className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg" />
          </div>
        </div>
        <div>
          <label className="block text-[11px] font-bold text-slate-500 mb-1">메모 (업체 회신 · 폐기 사유 등)</label>
          <input value={memo} onChange={e => setMemo(e.target.value)} placeholder="예: 업체 회신 12/10 교환품 발송" className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg" />
        </div>
        <p className="text-[11px] text-slate-500">미결 <b className={max - nq > 0 ? 'text-rose-600' : 'text-emerald-600'}>{Number.isFinite(nq) ? Math.max(max - nq, 0).toLocaleString('ko-KR') : '-'}</b> · 기록만 합니다 (재고 입고는 「입고」 화면에서)</p>
        {err && <p className="text-[11px] font-bold text-rose-600" data-defect-err>{err}</p>}
        <div className="flex gap-2 justify-end">
          <button onClick={onClose} className="px-3 py-2 text-sm font-bold rounded-lg border border-slate-200 text-slate-600">닫기</button>
          <button onClick={save} disabled={busy || !!err} data-defect-save className="px-4 py-2 text-sm font-bold rounded-lg bg-indigo-600 text-white disabled:opacity-40">{busy ? '저장 중…' : '저장'}</button>
        </div>
      </div>
    </div>
  )
}
