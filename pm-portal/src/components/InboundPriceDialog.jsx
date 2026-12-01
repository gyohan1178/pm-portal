// 💲 입고 단가 수정 (v4.268.0) — 입고 현황에서 고른 줄의 단가만 고친다 (수량 · 재고 · 입고일은 그대로)
//   · 쓰기 직전 값이 화면과 다르면(남이 먼저 고침) 그 줄은 건너뛴다
//   · 최근 매입가(items.purchase_price)는 그 품목의 가장 최근 입고이고, 지금 매입가가 고치기 전 단가와 같을 때만 같이 고친다
//   · 발주 단가는 체크했을 때만
//   · 이미 이카운트에 넣은 줄은 이카운트 전표를 따로 고쳐야 한다 (포털이 고쳐 주지 않음)
import { useState, useEffect, useMemo } from 'react'
import { supabase } from '../lib/supabase'
import { logActivity } from '../lib/activityLog'
import { toastError, toastSuccess } from '../lib/toast'
import Spin from './ux/Spin'

const n = (v) => Number(v || 0).toLocaleString('ko-KR', { maximumFractionDigits: 2 })
const same = (a, b) => (a == null || a === '' ? null : Number(a)) === (b == null || b === '' ? null : Number(b))
// 「12,000」 → 12000 · 비었거나 잘못 적으면 null
export const priceOf = (v) => { const t = String(v ?? '').replace(/[,\s₩원]/g, ''); return /^\d+(\.\d+)?$/.test(t) ? Number(t) : null }

// 품목마다 가장 최근 입고 줄 — 같은 날짜가 둘 이상이면 어느 것이 최근인지 모르므로 모두 최근으로 본다
async function latestDates(itemIds) {
  const m = new Map()
  for (const id of itemIds) {
    const { data, error } = await supabase.from('stock_movements').select('movement_date').eq('item_id', id).eq('movement_type', '입고').not('unit_price', 'is', null).order('movement_date', { ascending: false }).limit(1)
    if (error) throw error
    m.set(id, data?.[0]?.movement_date || null)
  }
  return m
}

// 이카운트로 보내는 중(대기 · 처리 중)인 입고 줄 — 보낸 값은 쌓을 때 정해져 있어, 지금 고치면 이카운트에 옛 단가가 들어간다
async function queuedIds() {
  const { data, error } = await supabase.from('pm_ecount_jobs').select('kind,status,payload').eq('kind', 'buy').in('status', ['wait', 'run'])
  if (error) { if (/pm_ecount_jobs|schema cache|does not exist/i.test(error.message)) return new Set(); throw error }
  return new Set((data || []).flatMap((j) => (j.payload?.slips || []).flatMap((x) => (x.refs || []).map(String))))
}

export default function InboundPriceDialog({ rows: rows0, onClose, onDone }) {
  const [rows, setRows] = useState(rows0)     // 열 때 DB 값으로 다시 읽는다 (화면에 쌓아 둔 옛 값으로 고치지 않게)
  const [vals, setVals] = useState(() => Object.fromEntries(rows.map((r) => [r.id, r.unit_price == null ? '' : String(r.unit_price)])))
  const [all, setAll] = useState('')
  const [memo, setMemo] = useState('')
  const [withPo, setWithPo] = useState(false)
  const [info, setInfo] = useState(null)     // { po: Map(id → { unit_price, fx }) } · 못 읽으면 { err }
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let alive = true
    ;(async () => {
      try {
        const po = new Map(), cur = new Map()
        const ids = rows0.map((r) => r.id), poIds = [...new Set(rows0.map((r) => r.po_id).filter(Boolean))]
        for (let i = 0; i < ids.length; i += 150) { const { data, error } = await supabase.from('stock_movements').select('id,unit_price,movement_date,ecount_purchase_at').in('id', ids.slice(i, i + 150)); if (error) throw error; (data || []).forEach((x) => cur.set(x.id, x)) }
        for (let i = 0; i < poIds.length; i += 150) { const { data, error } = await supabase.from('purchase_orders').select('id,unit_price,fx_currency').in('id', poIds.slice(i, i + 150)); if (error) throw error; (data || []).forEach((x) => po.set(x.id, { unit_price: x.unit_price, fx: !!x.fx_currency && x.fx_currency !== 'KRW' })) }
        if (!alive) return
        const fresh = rows0.filter((r) => cur.has(r.id)).map((r) => ({ ...r, ...cur.get(r.id) }))
        setRows(fresh)
        setVals((x) => Object.fromEntries(fresh.map((r) => { const old = rows0.find((y) => y.id === r.id)?.unit_price; const was = x[r.id]; return [r.id, was === undefined || was === (old == null ? '' : String(old)) ? (r.unit_price == null ? '' : String(r.unit_price)) : was] })))
        setInfo({ po })
      } catch (e) { if (alive) { setInfo({ po: new Map(), err: e.message }); toastError('지금 값을 못 읽었습니다: ' + e.message) } }
    })()
    return () => { alive = false }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const changed = useMemo(() => rows.map((r) => ({ r, v: priceOf(vals[r.id]) })).filter((x) => x.v != null && x.v > 0 && !same(x.v, x.r.unit_price)), [rows, vals])
  const bad = rows.filter((r) => String(vals[r.id] ?? '').trim() !== '' && !(priceOf(vals[r.id]) > 0) && !same(vals[r.id], r.unit_price))
  const marked = changed.filter((x) => x.r.ecount_purchase_at)
  // 발주 단가 — 같은 발주에 다른 단가를 적었거나 외화 발주면 발주는 고치지 않는다
  const poPlan = useMemo(() => {
    const m = new Map(), no = new Map()
    for (const { r, v } of changed) {
      if (!r.po_id) continue
      const p = info?.po.get(r.po_id)
      if (p?.fx) { no.set(r.po_id, '외화 발주'); continue }
      if (m.has(r.po_id) && !same(m.get(r.po_id), v)) no.set(r.po_id, '같은 발주에 단가가 다름')
      m.set(r.po_id, v)
    }
    no.forEach((_, k) => m.delete(k))
    return { m, no }
  }, [changed, info])
  const diff = changed.reduce((a, x) => a + (x.v - (Number(x.r.unit_price) || 0)) * (Number(x.r.qty) || 0), 0)

  async function save() {
    if (!changed.length || bad.length || busy || !info || info.err) return
    setBusy(true)
    const done = [], skip = [], fail = []
    let poN = 0, itN = 0
    const warn = []
    try {
      let queued
      try { queued = await queuedIds() } catch (e) { toastError('이카운트 대기 목록을 못 읽어 멈췄습니다: ' + e.message); return }
      const q0 = changed.filter((x) => queued.has(String(x.r.id)))
      if (q0.length) { toastError(`${q0.length}줄은 지금 이카운트로 보내는 중입니다 — 끝난 뒤 다시 하세요: ${q0.slice(0, 3).map((x) => x.r.items?.std_code).join(', ')}`); return }
      for (const { r, v } of changed) {
        let q = supabase.from('stock_movements').update({ unit_price: v }).eq('id', r.id).eq('movement_type', '입고')
        q = r.unit_price == null ? q.is('unit_price', null) : q.eq('unit_price', r.unit_price)
        const { data, error } = await q.select('id')
        if (error) { fail.push(`${r.items?.std_code || ''} (${error.message})`); continue }
        if (!data?.length) { skip.push(r.items?.std_code || ''); continue }
        done.push({ r, v })
      }
      if (done.length) {
        // 발주 단가 — 체크했을 때만. 화면에서 본 값 그대로일 때만
        if (withPo) {
          const doneIds = new Set(done.map((x) => x.r.po_id))
          for (const [id, v] of poPlan.m) {
            if (!doneIds.has(id)) continue
            const old = info.po.get(id)?.unit_price
            let q = supabase.from('purchase_orders').update({ unit_price: v }).eq('id', id)
            q = old == null ? q.is('unit_price', null) : q.eq('unit_price', old)
            const { data, error } = await q.select('id')
            if (error) warn.push(`발주 단가: ${error.message}`)
            else if (!data?.length) warn.push('발주 단가 일부는 그 사이 바뀌었거나 권한이 없어 그대로 뒀습니다')
            else poN += data.length
          }
        }
        // 최근 매입가 — 그 품목의 가장 최근 입고이고, 매입가가 고치기 전 단가와 같을 때만
        try {
          const last = await latestDates([...new Set(done.map((x) => x.r.item_id).filter(Boolean))])
          const seen = new Set()
          for (const { r, v } of done) {
            if (!r.item_id || seen.has(r.item_id) || r.unit_price == null || last.get(r.item_id) !== r.movement_date) continue
            const { data, error } = await supabase.from('items').update({ purchase_price: v }).eq('id', r.item_id).eq('purchase_price', r.unit_price).select('id')
            if (error) warn.push(`매입가: ${error.message}`); else if (data?.length) { seen.add(r.item_id); itN++ }
          }
        } catch (e) { warn.push(`매입가: ${e.message}`) }
        await logActivity('update', 'stock_movements', done.map((x) => x.r.items?.std_code).join(', '),
          `입고 단가 수정 ${done.length}건${poN ? ` · 발주 단가 ${poN}` : ''}${itN ? ` · 매입가 ${itN}` : ''}${memo.trim() ? ` · ${memo.trim()}` : ''}`,
          done.map((x) => ({ id: x.r.id, code: x.r.items?.std_code, date: x.r.movement_date, old: x.r.unit_price, new: x.v })))
        toastSuccess(`입고 단가 ${done.length}건 수정${poN ? ` · 발주 단가 ${poN}건` : ''}${itN ? ` · 최근 매입가 ${itN}품목` : ''}`)
      }
      if (skip.length) toastError(`${skip.length}건은 그 사이 값이 바뀌었거나 고칠 권한이 없어 건너뜀: ${skip.slice(0, 4).join(', ')}`)
      if (fail.length) toastError(`${fail.length}건 실패: ${fail.slice(0, 3).join(', ')}`)
      if (warn.length) toastError([...new Set(warn)].slice(0, 2).join(' · '))
      onDone?.(done.length + skip.length)
      if (done.length || !fail.length) onClose()
    } finally { setBusy(false) }
  }

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4" data-inb-price>
      <div className="bg-white rounded-2xl w-full max-w-3xl max-h-[90vh] flex flex-col" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <div className="px-5 pt-5 pb-3 shrink-0">
          <h3 className="text-base font-bold text-slate-900">💲 입고 단가 수정</h3>
          <p className="text-xs text-slate-400 mt-0.5">{rows.length}줄 — 단가만 고칩니다. 수량 · 재고 · 입고일은 그대로입니다.</p>
        </div>
        <div className="px-5 flex-1 min-h-0 overflow-auto">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-white"><tr className="text-slate-400 border-b border-slate-200">
              {['입고일', '기준코드 · 품명', '수량', '지금 단가', '바꿀 단가', '바꾼 금액'].map((h, i) => <th key={h} className={`px-2 py-1.5 font-bold whitespace-nowrap ${i >= 2 ? 'text-right' : 'text-left'}`}>{h}</th>)}
            </tr></thead>
            <tbody>{rows.map((r) => {
              const v = priceOf(vals[r.id]), ch = v != null && v > 0 && !same(v, r.unit_price), no = bad.includes(r)
              const pop = r.po_id ? info?.po.get(r.po_id)?.unit_price : null
              return (
                <tr key={r.id} className={`border-b border-slate-100 ${ch ? 'bg-amber-50/60' : ''}`}>
                  <td className="px-2 py-1.5 whitespace-nowrap text-slate-600">{r.movement_date}{r.ecount_purchase_at && <span className="ml-1 px-1.5 py-0.5 rounded bg-violet-50 text-violet-600 text-[10px] font-bold">이카운트 ✓</span>}</td>
                  <td className="px-2 py-1.5 max-w-[230px]"><div className="font-mono text-indigo-600">{r.items?.std_code || '-'}</div><div className="text-[11px] text-slate-500 truncate" title={r.items?.name}>{r.items?.name}</div></td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{n(r.qty)}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums"><div>{r.unit_price == null ? '-' : n(r.unit_price)}</div>{pop != null && !same(pop, r.unit_price) && <div className="text-[10.5px] text-slate-400" title="발주서 단가">발주 {n(pop)}</div>}</td>
                  <td className="px-2 py-1.5 text-right"><input inputMode="decimal" value={vals[r.id] ?? ''} onChange={(e) => setVals((x) => ({ ...x, [r.id]: e.target.value }))} disabled={busy} data-inb-price-input={r.items?.std_code}
                    className={`w-28 px-2 py-1 text-right font-mono border rounded-lg ${no ? 'border-rose-400 bg-rose-50' : ch ? 'border-amber-400 bg-white font-bold' : 'border-slate-200'}`} /></td>
                  <td className="px-2 py-1.5 text-right tabular-nums font-semibold">{v != null && v > 0 ? n(Number(r.qty) * v) : '-'}</td>
                </tr>
              )
            })}</tbody>
          </table>
        </div>
        <div className="px-5 py-3 border-t border-slate-100 shrink-0 space-y-2">
          {rows.length > 1 && <div className="flex items-center gap-2 text-xs"><span className="text-slate-500">모두 같은 단가로</span>
            <input inputMode="decimal" value={all} onChange={(e) => setAll(e.target.value)} disabled={busy} className="w-28 px-2 py-1 text-right font-mono border border-slate-200 rounded-lg" />
            <button type="button" disabled={busy || !(priceOf(all) > 0)} onClick={() => setVals(Object.fromEntries(rows.map((r) => [r.id, all])))} className="px-2.5 py-1 font-bold rounded-lg border border-slate-200 text-slate-600 disabled:opacity-40">채우기</button></div>}
          <label className="flex items-center gap-2 text-xs text-slate-600"><input type="checkbox" checked={withPo} onChange={(e) => setWithPo(e.target.checked)} disabled={busy || !info || !!info.err || !rows.some((r) => r.po_id)} data-inb-price-po />발주 단가도 같이 고치기 <span className="text-slate-400">— 구매현황 금액은 발주 단가로 계산됩니다</span></label>
          {withPo && poPlan.no.size > 0 && <p className="text-[11.5px] text-amber-700">발주 {poPlan.no.size}건은 그대로 둡니다 — {[...new Set(poPlan.no.values())].join(' · ')}</p>}
          <p className="text-[11px] text-slate-400">최근 매입가는 그 품목의 가장 최근 입고이고 매입가가 지금 단가와 같을 때만 같이 바뀝니다.</p>
          {marked.length > 0 && <p className="rounded-lg border border-violet-200 bg-violet-50 px-3 py-1.5 text-[11.5px] text-violet-800" data-inb-price-ec>⚠ {marked.length}줄은 이미 이카운트에 넣은 줄입니다 — 이카운트 구매전표의 단가는 이카운트에서 따로 고치세요.</p>}
          <div className="flex items-center gap-2 flex-wrap">
            <input value={memo} onChange={(e) => setMemo(e.target.value)} disabled={busy} placeholder="사유 (선택) — 예: 단가 잘못 입력" className="flex-1 min-w-[180px] px-3 py-2 text-xs border border-slate-200 rounded-lg" />
            <span className="text-xs text-slate-500 whitespace-nowrap" data-inb-price-sum>{bad.length ? <b className="text-rose-600">단가를 숫자로 적으세요 ({bad.length}줄)</b> : changed.length ? <>바뀜 <b className="text-slate-700">{changed.length}줄</b> · {diff > 0 ? '+' : ''}{n(Math.round(diff))}원</> : '바꾼 줄 없음'}</span>
            <button type="button" onClick={onClose} disabled={busy} className="px-4 py-2 text-xs font-bold rounded-lg border border-slate-200 text-slate-600 disabled:opacity-40">취소</button>
            <button type="button" onClick={save} disabled={busy || !info || !!info.err || !changed.length || bad.length > 0} data-inb-price-save className="px-4 py-2 text-xs font-bold rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-40 inline-flex items-center gap-1.5">{busy && <Spin />}{changed.length || ''}줄 저장</button>
          </div>
        </div>
      </div>
    </div>
  )
}
