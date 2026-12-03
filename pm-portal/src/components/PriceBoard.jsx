// 🔎 시세 표 — 시세 보기 화면 · 발주 · 담기함 · 견적 단가 요청이 같이 쓴다 (v4.267.0)
//   rows: [{ key, code, name, mfr, mpn, qty, price(지금 매입가), unit, note }]
//   조회 결과는 화면에만 — 닫으면 사라진다 (업체 약관상 보관 금지)
//   pick: { label, busy, onPick(list) } 를 주면 줄마다 「전달할 단가」를 골라 넘길 수 있다 (사람이 고른 줄만)
import { useState, useMemo, useRef, useEffect } from 'react'
import { createPortal } from 'react-dom'
import { useQuery } from '@tanstack/react-query'
import { toastError } from '../lib/toast'
import { VENDORS, MC, KEYS, SECRETS_URL, isMc, canPrice, priceStatus, lookupVendor, bestOffer, breakHint, partWarn, toKrw, leadTxt, isEa, DEF_RATE, DEF_ADD, DEF_ADD_KRW } from '../lib/priceLookup'
import { useRemember } from '../hooks/useRemember'
import { useMyProfile } from '../hooks/useProfile'
import Spin from './ux/Spin'

const n = (v, d = 0) => Number(v || 0).toLocaleString('ko-KR', { maximumFractionDigits: d })
export const krwTxt = (v) => (v == null ? '' : `${n(v, v < 100 ? 2 : 0)}원`)
const SYM = { USD: '$', KRW: '₩', 'KRW?': '₩', EUR: '€', GBP: '£' }
export const rawTxt = (p, cur) => `${SYM[cur] || (cur ? cur + ' ' : '')}${n(p, 4)}`
const ALL = [...VENDORS, MC]
const WARN_CLS = { red: 'text-rose-600', amber: 'text-amber-600' }
// 전달해도 되는 제안 — 원화 값이 있고 · 제조사 · 품번 표기가 같고 · 단가 기준이 분명한 것
const usable = (o) => !!o && o.krw != null && o.mfrOk !== false && !o.alike && !o.unsure
const won = (v) => (v >= 100 ? Math.round(v) : Math.round(v * 100) / 100)

export default function PriceBoard({ rows, setRows, autoRun = false, pick = null }) {
  const { data: me } = useMyProfile()
  const can = canPrice(me)
  const { data: st, error: stErr, isLoading: stLoading } = useQuery({ queryKey: ['priceLookupStatus'], queryFn: priceStatus, staleTime: 300_000, retry: false, enabled: can })
  const [res, setRes] = useState({})         // { key: { vendorId: { offers } | { error } | { busy } } }
  const [busy, setBusy] = useState(false)
  const [at, setAt] = useState(null)
  const [rateIn, setRateIn] = useRemember('price.rate', '', (v) => typeof v === 'string')   // 비우면 기준값 · 적으면 이 브라우저에 남는다
  const [addIn, setAddIn] = useRemember('price.add', '', (v) => typeof v === 'string')
  const [addKIn, setAddKIn] = useRemember('price.addKrw', '', (v) => typeof v === 'string')
  const [sel, setSel] = useState(null)
  const [keys, setKeys] = useState(false)
  const [chosen, setChosen] = useState({})   // { key: vendorId } — 전달할 단가
  const run = useRef(0)
  const started = useRef(false)
  useEffect(() => () => { run.current = -1; started.current = false }, [])
  useEffect(() => {
    if (!sel) return
    const f = (e) => { if (e.key === 'Escape') { e.stopPropagation(); setSel(null) } }
    window.addEventListener('keydown', f, true)
    return () => window.removeEventListener('keydown', f, true)
  }, [sel])
  const rate = Number(rateIn) > 0 ? Number(rateIn) : DEF_RATE
  const pctOf = (v, d) => (v !== '' && Number(v) >= 0 ? Number(v) : d)
  const addU = pctOf(addIn, DEF_ADD), addK = pctOf(addKIn, DEF_ADD_KRW)
  const add = useMemo(() => ({ usd: addU, krw: addK }), [addU, addK])
  const live = ALL.filter((v) => st?.[v.id])
  const cols = VENDORS.some((v) => st?.[v.id]) ? VENDORS.filter((v) => st?.[v.id]) : VENDORS   // 키 없는 업체 칸은 안 보인다
  const elec = rows.filter((r) => !isMc(r)), mcs = rows.filter(isMc)

  async function look() {
    const parts = rows.filter((r) => r.mpn)
    if (!parts.length) { toastError('제조사품번이 있는 품목이 없습니다'); return }
    const jobs = live.map((v) => ({ v, list: parts.filter((p) => isMc(p) === (v.id === 'mcmaster')) })).filter((j) => j.list.length)
    if (!jobs.length) { toastError(parts.every(isMc) ? 'McMaster 키가 아직 없습니다' : '이 품목을 조회할 업체의 키가 아직 없습니다'); return }
    const id = ++run.current
    const off = () => run.current !== id
    setBusy(true); setAt(null); setChosen({})
    setRes(Object.fromEntries(parts.map((p) => [p.key, Object.fromEntries(jobs.filter((j) => j.list.includes(p)).map((j) => [j.v.id, { busy: true }]))])))
    await Promise.all(jobs.map(({ v, list }) => lookupVendor(v, list, (key, r) => { if (!off()) setRes((x) => ({ ...x, [key]: { ...x[key], [v.id]: r } })) }, off)))
    if (!off()) { setBusy(false); setAt(new Date()) }
  }
  const stop = () => { run.current++; setBusy(false); setRes((x) => Object.fromEntries(Object.entries(x).map(([k, o]) => [k, Object.fromEntries(Object.entries(o).map(([v, r]) => [v, r.busy ? { error: '멈춤' } : r]))]))) }
  useEffect(() => { if (autoRun && st && !started.current && rows.length) { started.current = true; look() } }, [autoRun, st, rows.length]) // eslint-disable-line react-hooks/exhaustive-deps

  const calc = useMemo(() => Object.fromEntries(rows.map((r) => {
    const cells = {}
    let low = null
    const got = res[r.key] || {}
    for (const v of ALL) {
      if (!got[v.id]?.offers) continue
      const b = bestOffer(got[v.id].offers, { qty: r.qty, mfr: r.mfr, mpn: r.mpn, rate, add })
      cells[v.id] = b
      const o = b.best
      // 가장 싼 곳 = 같은 품번 · 제조사이고 재고가 되는 것 가운데 (살 수량 총액으로)
      if (o?.ok) { const t = o.krw * o.at.buy; if (!low || t < low.t) low = { v: v.id, t, krw: o.krw, over: o.over ? o.at.buy : 0 } }
    }
    const waiting = Object.values(got).some((x) => x.busy)
    return [r.key, { cells, low, warn: waiting ? null : partWarn(cells, Object.values(got)) }]
  })), [rows, res, rate, add])

  const setQty = (key, q) => setRows((x) => x.map((y) => (y.key === key ? { ...y, qty: q === '' ? '' : Math.max(1, Number(q) || 1) } : y)))
  // 전달할 단가로 고를 수 있는 업체 · 처음 고를 값(가장 싼 곳, 없으면 총액이 싼 곳)
  //   ⚠(제조사 · 품번 표기 · 단가 기준 확인) 붙은 업체도 고를 수 있게 뒤쪽에 「⚠」 달아서 (2026-12-03 교한 — 재고 있는 곳이 빠지던 것)
  //   처음 값: 가장 싼 곳 → 재고 되는 곳(경고 없는 곳 먼저) 중 총액 싼 곳 → 재고 안 되면 경고 없는 곳 → 나머지
  const optsOf = (r) => {
    if (!isEa(r.unit)) return []
    const out = []
    for (const v of ALL) {
      const list = calc[r.key]?.cells[v.id]?.list || []
      const o = list.find(usable)
      if (o) out.push({ v, o, warn: '' })
      else { const w = list.find((x) => x.krw != null && x.at); if (w) out.push({ v, o: w, warn: w.warn || '확인 필요' }) }
    }
    return [...out.filter((x) => !x.warn), ...out.filter((x) => x.warn)]
  }
  const firstOf = (r) => {
    const o = optsOf(r), l = calc[r.key]?.low
    const tot = (x) => x.o.krw * x.o.at.buy
    const cheap = (xs) => [...xs].sort((a, b) => tot(a) - tot(b))[0]?.v.id
    const clean = o.filter((x) => !x.warn), warned = o.filter((x) => x.warn)
    return (l && clean.find((x) => x.v.id === l.v)?.v.id) || cheap(clean.filter((x) => x.o.enough)) || cheap(warned.filter((x) => x.o.enough)) || cheap(clean) || cheap(warned) || ''
  }
  const picked = pick ? rows.map((r) => { const hit = chosen[r.key] && optsOf(r).find((x) => x.v.id === chosen[r.key]); return hit ? { row: r, vendor: hit.v, offer: hit.o, krw: won(hit.o.krw), rate, add, warn: hit.warn || '' } : null }).filter(Boolean) : []
  const PickCell = ({ r }) => {
    const o = optsOf(r), on = !!chosen[r.key] && o.some((x) => x.v.id === chosen[r.key])
    if (!isEa(r.unit)) return <span className="text-[11px] text-amber-600" title={`품목 단위가 ${r.unit} 라 업체 단가(1개)를 그대로 넣을 수 없음`}>단위 {r.unit}</span>
    if (!o.length) return <span className="text-slate-300">—</span>
    return (
      <div className="flex items-center gap-1">
        <input type="checkbox" checked={on} data-price-pick={r.code || r.mpn} onChange={(e) => setChosen((x) => { const y = { ...x }; if (e.target.checked) y[r.key] = firstOf(r); else delete y[r.key]; return y })} />
        <select value={on ? chosen[r.key] : firstOf(r)} onChange={(e) => setChosen((x) => ({ ...x, [r.key]: e.target.value }))} className="min-w-0 flex-1 px-1 py-0.5 text-[11px] border border-slate-200 rounded">
          {o.map((x) => <option key={x.v.id} value={x.v.id} title={x.warn || undefined}>{x.warn ? '⚠ ' : ''}{x.v.name} {krwTxt(won(x.o.krw))}{x.o.stock === 0 ? ' (재고 0)' : x.o.stock != null && !x.o.enough ? ' (재고 부족)' : ''}</option>)}
        </select>
      </div>
    )
  }
  const qtyBox = (r) => <input type="number" min="1" value={r.qty} onChange={(e) => setQty(r.key, e.target.value)} className="w-full px-1 py-1 text-right border border-slate-200 rounded" />
  const nameCell = (r, none) => {
    const w = calc[r.key]?.warn
    return (<>
      <div className="font-mono font-semibold text-slate-700 truncate" title={r.name}>{w?.eol && <span className="font-sans text-rose-600" title={w.eol}>⛔ </span>}{r.code || r.mpn}</div>
      <div className="text-[11px] text-slate-400 truncate" title={[r.mfr, r.mpn, r.note].filter(Boolean).join(' · ')}>{r.code ? (r.mpn ? `${r.mpn} · ${r.mfr || '-'}` : <span className="text-amber-600">{none}</span>) : r.note}</div>
    </>)
  }
  const vsCell = (r, low) => {
    const w = calc[r.key]?.warn
    if (!low) return w?.short ? <span className={WARN_CLS[w.tone]} title={w.title}>{w.short}</span> : <span className="text-slate-300">—</span>
    const pct = r.price ? Math.round((low.krw / r.price - 1) * 100) : null
    return !isEa(r.unit) ? <span className="text-amber-600" title={`품목 단위가 ${r.unit} 라 업체 단가와 바로 비교할 수 없음`}>단위 {r.unit}</span>
      : low.over ? <span className="text-amber-600" title="최소 주문 · 배수 때문에 더 사야 해서 단가만 비교하면 틀림">{n(low.over)}개부터</span>
        : pct == null ? <span className="text-violet-600">새 단가</span>
          : pct <= -5 ? <span className="text-emerald-700">▼ {-pct}%</span> : pct >= 5 ? <span className="text-rose-600">▲ {pct}%</span> : <span className="text-slate-400 font-normal">비슷</span>
  }
  const selRow = rows.find((r) => r.key === sel)

  return (
    <div className="space-y-3" data-price-board>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs" data-price-status>
        {stLoading ? <span className="text-slate-400">업체 연결 확인 중…</span>
          : stErr ? <span className="text-rose-600 font-semibold">{stErr.message}</span>
            : <>{live.map((v) => <span key={v.id} className="text-slate-700 font-semibold">🟢 {v.name}</span>)}{live.length < ALL.length && <span className="text-slate-400" title={ALL.filter((v) => !st?.[v.id]).map((v) => v.name).join(' · ')}>⚪ 키 없음 {ALL.length - live.length}</span>}</>}
        {me?.role === 'admin' && <button type="button" onClick={() => setKeys((v) => !v)} data-price-keys className="text-indigo-600 font-semibold hover:underline">🔑 키 연결</button>}
        <label className="ml-auto inline-flex items-center gap-1 text-slate-500">달러 환율
          <input value={rateIn} onChange={(e) => setRateIn(e.target.value.replace(/[^0-9.]/g, ''))} placeholder={String(DEF_RATE)} data-price-rate className="w-14 px-1.5 py-0.5 text-right border border-slate-200 rounded" /></label>
        <label className="inline-flex items-center gap-1 text-slate-500" title="달러로 오는 업체 단가에 더하는 관세 · 운임">달러 +
          <input value={addIn} onChange={(e) => setAddIn(e.target.value.replace(/[^0-9.]/g, ''))} placeholder={String(DEF_ADD)} data-price-add className="w-9 px-1 py-0.5 text-right border border-slate-200 rounded" />%</label>
        <label className="inline-flex items-center gap-1 text-slate-500" title="원화로 오는 업체 단가에 더하는 관세">원화 +
          <input value={addKIn} onChange={(e) => setAddKIn(e.target.value.replace(/[^0-9.]/g, ''))} placeholder={String(DEF_ADD_KRW)} data-price-addk className="w-9 px-1 py-0.5 text-right border border-slate-200 rounded" />%</label>
        {at && <span className="text-slate-400">조회 {at.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })}</span>}
        {busy
          ? <button type="button" onClick={stop} className="px-3 py-1 text-xs font-bold rounded-lg border border-rose-200 text-rose-600 bg-rose-50 inline-flex items-center gap-1.5"><Spin />멈추기</button>
          : <button type="button" onClick={look} disabled={!rows.length || !live.length || pick?.busy} data-price-go className="px-3.5 py-1 text-xs font-bold rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-40">시세 조회</button>}
      </div>

      {keys && me?.role === 'admin' && (
        <div className="rounded-xl border border-indigo-200 bg-white p-3 space-y-2 text-xs" data-price-keybox>
          <p className="text-slate-500">① 업체에서 키를 받아 ② Supabase 시크릿에 아래 이름 그대로 넣으면 켜집니다. 키 값은 이 화면 · 채팅 · 메일에 적지 마세요. <a href={SECRETS_URL} target="_blank" rel="noreferrer" className="text-indigo-600 font-bold hover:underline">② 시크릿 넣는 곳 ↗</a></p>
          {KEYS.map((k) => { const v = ALL.find((x) => x.id === k.id); return (
            <div key={k.id} className="grid grid-cols-1 sm:grid-cols-[150px_1fr_250px] gap-x-3 gap-y-1 border-t border-slate-100 pt-2">
              <div className="font-bold text-slate-700">{st?.[k.id] ? '🟢' : '⚪'} {v.name}<br /><a href={k.url} target="_blank" rel="noreferrer" className="text-indigo-600 font-semibold hover:underline">① 키 받는 곳 ↗</a></div>
              <div className="text-slate-500 leading-relaxed">{k.how}</div>
              <div className="font-mono text-[11px] text-slate-600 break-all">{k.names.map((x) => <div key={x} className="select-all">{x}</div>)}</div>
            </div>) })}
        </div>
      )}

      {elec.length > 0 && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
          <table className="pm-lines w-full text-xs whitespace-nowrap" style={{ tableLayout: 'fixed', minWidth: 422 + cols.length * 125 + (pick ? 150 : 0) }} data-price-table>
            <colgroup><col style={{ width: 190 }} /><col style={{ width: 66 }} /><col style={{ width: 88 }} />{cols.map((v) => <col key={v.id} />)}<col style={{ width: 78 }} />{pick && <col style={{ width: 150 }} />}</colgroup>
            <thead><tr className="text-slate-400">
              <th className="px-2 py-2 text-left font-bold">품번 · 제조사품번</th><th className="px-1 py-2 text-right font-bold">수량</th><th className="px-2 py-2 text-right font-bold">지금 매입가</th>
              {cols.map((v) => <th key={v.id} className="px-2 py-2 text-right font-bold">{v.name}</th>)}
              <th className="px-2 py-2 text-center font-bold">매입가 대비</th>{pick && <th className="px-2 py-2 text-left font-bold">전달할 단가</th>}
            </tr></thead>
            <tbody>
              {elec.map((r) => {
                const c = calc[r.key] || { cells: {} }
                return (
                  <tr key={r.key} data-price-row={r.code || r.mpn} className={`hover:bg-slate-50 ${sel === r.key ? 'bg-indigo-50/60' : ''}`}>
                    <td className="px-2 py-1.5 overflow-hidden cursor-pointer hover:underline decoration-dotted" onClick={() => setSel(r.key)} title="눌러서 업체별 수량 구간 · 재고 보기" data-price-open>{nameCell(r, '제조사품번 없음')}</td>
                    <td className="px-1 py-1.5" onClick={(e) => e.stopPropagation()}>{qtyBox(r)}</td>
                    <td className="px-2 py-1.5 text-right font-mono">{r.price ? n(r.price) : <span className="text-amber-600 font-sans font-semibold">없음</span>}</td>
                    {cols.map((v) => <td key={v.id} className={`px-2 py-1.5 text-right overflow-hidden ${c.low?.v === v.id ? 'bg-emerald-50' : ''}`} data-price-cell={v.id}><Cell x={res[r.key]?.[v.id]} b={c.cells[v.id]} low={c.low?.v === v.id} qty={r.qty} /></td>)}
                    <td className="px-2 py-1.5 text-center font-bold" data-price-vs>{vsCell(r, c.low)}</td>
                    {pick && <td className="px-2 py-1.5" onClick={(e) => e.stopPropagation()}>{PickCell({ r })}</td>}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      {mcs.length > 0 && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
          <table className="pm-lines w-full text-xs whitespace-nowrap" style={{ tableLayout: 'fixed', minWidth: 860 + (pick ? 150 : 0) }} data-price-mc>
            <colgroup><col style={{ width: 190 }} /><col style={{ width: 66 }} /><col style={{ width: 96 }} /><col style={{ width: 120 }} /><col style={{ width: 130 }} /><col /><col style={{ width: 96 }} />{pick && <col style={{ width: 150 }} />}</colgroup>
            <thead><tr className="text-slate-400"><th className="px-2 py-2 text-left font-bold">🔩 McMaster 품번</th><th className="px-1 py-2 text-right font-bold">수량</th><th className="px-2 py-2 text-right font-bold">지금 매입가</th>
              <th className="px-2 py-2 text-right font-bold">McMaster 시세</th><th className="px-2 py-2 text-right font-bold">달러 · 단위</th><th className="px-2 py-2 text-left font-bold">품명</th><th className="px-2 py-2 text-center font-bold">매입가 대비</th>{pick && <th className="px-2 py-2 text-left font-bold">전달할 단가</th>}</tr></thead>
            <tbody>{mcs.map((r) => {
              const x = res[r.key]?.mcmaster, o = calc[r.key]?.cells.mcmaster?.best
              return (
                <tr key={r.key} data-price-row={r.code || r.mpn} className={`hover:bg-slate-50 ${sel === r.key ? 'bg-indigo-50/60' : ''}`}>
                  <td className="px-2 py-1.5 overflow-hidden cursor-pointer hover:underline decoration-dotted" onClick={() => setSel(r.key)} title="눌러서 업체별 수량 구간 · 재고 보기" data-price-open>{nameCell(r, 'McMaster 품번 없음')}</td>
                  <td className="px-1 py-1.5" onClick={(e) => e.stopPropagation()}>{qtyBox(r)}</td>
                  <td className="px-2 py-1.5 text-right font-mono">{r.price ? n(r.price) : <span className="text-amber-600 font-sans font-semibold">없음</span>}</td>
                  <td className="px-2 py-1.5 text-right font-mono font-bold text-slate-700">{!x ? <span className="text-slate-300">—</span> : x.busy ? <span className="text-slate-300 font-sans font-normal">조회 중…</span> : x.error ? <span className="block truncate font-sans font-normal text-rose-500" title={x.error}>{x.error}</span> : !o ? <span className="text-slate-300 font-sans font-normal">없음</span> : o.krw != null ? <>{o.unsure && <span className="font-sans text-rose-600" title={o.unsure}>⚠ </span>}{krwTxt(o.krw)}</> : '단가 없음'}</td>
                  <td className="px-2 py-1.5 text-right text-slate-500 truncate" title={o?.at ? `${rawTxt(o.at.p, o.cur)} / ${o.pack || '단위 모름'}` : ''}>{o?.at ? `${rawTxt(o.at.p, o.cur)} / ${String(o.pack || '단위 모름').replace(/\s*\(.*\)\s*$/, '')}` : ''}</td>
                  <td className="px-2 py-1.5 text-slate-500 truncate" title={o?.note || r.name}>{r.name || o?.note || ''}</td>
                  <td className="px-2 py-1.5 text-center font-bold">{!o?.at ? <span className="text-slate-300">—</span> : o.unsure ? <span className="text-amber-600" title="팩 단가일 수 있어 매입가와 바로 비교하지 않음">단위 확인</span> : vsCell(r, o.krw == null ? null : { krw: o.krw, over: o.over ? o.at.buy : 0 })}</td>
                  {pick && <td className="px-2 py-1.5" onClick={(e) => e.stopPropagation()}>{PickCell({ r })}</td>}
                </tr>)
            })}</tbody>
          </table>
        </div>
      )}
      <p className="text-[11px] text-slate-400 leading-relaxed">초록 칸 = 같은 품번 · 제조사 재고로 그 수량을 살 수 있는 곳 중 총액이 가장 싼 곳 · 💡 = 조금 더 사면 총액이 더 싸거나 개당 5% 넘게 쌈 · ⛔ = 단종 · 신규 비권장 · ⚠ 제조사 · 품번 표기 · 단가 기준 확인 · ? 제조사 확인 못 함 ·
        달러 업체 = 단가 × 환율 {n(rate)} + 관세 · 운임 {n(addU, 1)}% · 원화 업체 = 단가 + 관세 {n(addK, 1)}% · 부가세 · 릴 비용은 빠진 값 · 디지키는 최대 하루 전 값일 수 있음 · 엘리먼트14는 한국 매장 값을 원화로 봄. McMaster 는 재고 · 납기를 주지 않고, 처음 조회한 품번은 McMaster 계정에 등록됨.
        정보 제공: {ALL.map((v) => v.full).join(' · ')} — 업체 약관에 따라 조회 결과를 저장하지 않습니다.</p>

      {pick && (
        <div className="sticky bottom-0 flex flex-wrap items-center gap-3 rounded-xl border border-violet-200 bg-violet-50 px-3 py-2 text-xs" data-price-pickbar>
          <b className="text-violet-700">전달할 단가 {picked.length}품목</b>
          <span className="text-slate-500">체크한 품목만 · 관세 · 운임을 더한 원화 값으로 넣습니다</span>
          <button type="button" disabled={!picked.length || busy || pick.busy} onClick={() => pick.onPick(picked)} data-price-pick-ok className="ml-auto px-4 py-1.5 text-xs font-bold rounded-lg bg-violet-600 text-white hover:bg-violet-700 disabled:opacity-40 inline-flex items-center gap-1.5">{pick.busy && <Spin />}{pick.label}</button>
        </div>
      )}

      {selRow && createPortal(
        <div className="fixed inset-0 z-[70] flex justify-end bg-black/20" onClick={() => setSel(null)}>
          <div className="w-full max-w-xl h-full bg-white shadow-xl overflow-y-auto p-4 space-y-3" onClick={(e) => e.stopPropagation()} data-price-drawer role="dialog">
            <div className="flex items-start gap-2"><div className="min-w-0 flex-1"><div className="font-mono font-extrabold text-slate-800">{selRow.code || selRow.mpn}</div>
              <div className="text-xs text-slate-500">{[selRow.name, selRow.mfr, selRow.mpn, selRow.note].filter(Boolean).join(' · ')}</div></div>
              <button type="button" onClick={() => setSel(null)} className="text-slate-400 hover:text-slate-600 px-2">✕</button></div>
            {calc[selRow.key]?.warn?.title && <p className="rounded-lg bg-rose-50 border border-rose-200 px-3 py-2 text-xs text-rose-700">{calc[selRow.key].warn.title}</p>}
            {ALL.filter((v) => res[selRow.key]?.[v.id]).map((v) => {
              const x = res[selRow.key][v.id], list = calc[selRow.key]?.cells[v.id]?.list || []
              return (
                <div key={v.id} className="rounded-lg border border-slate-200 p-3">
                  <div className="text-sm font-bold text-slate-700 mb-1">{v.full}</div>
                  {x.busy ? <span className="text-xs text-slate-400">조회 중…</span> : x.error ? <span className="text-xs text-rose-600">{x.error}</span> : !list.length ? <span className="text-xs text-slate-400">같은 품번 없음</span> : list.map((o, i) => {
                    const hint = breakHint(o, selRow.qty)
                    return (
                      <div key={o.sku + i} className={`text-xs py-2 ${i ? 'border-t border-slate-100' : ''}`}>
                        <div className="flex flex-wrap items-baseline gap-x-2"><b className="font-mono">{o.mpn}</b><span className={o.mfrOk === false ? 'text-rose-600 font-bold' : 'text-slate-500'}>{o.mfr}{o.mfrOk === false ? ' — 제조사 다름' : ''}</span>
                          {o.url && <a href={o.url} target="_blank" rel="noreferrer" className="ml-auto text-indigo-600 font-semibold hover:underline">업체 페이지 ↗</a>}</div>
                        <div className="text-slate-500 mt-0.5">{[o.sku, o.pack, o.stock == null ? '재고 모름' : `재고 ${n(o.stock)}`, o.lead && `납기 ${leadTxt(o.lead)}`, o.moq > 1 && `최소 ${n(o.moq)}`, o.mult > 1 && `배수 ${n(o.mult)}`].filter(Boolean).join(' · ')}</div>
                        {(o.warn || o.note) && <div className="text-amber-700 mt-0.5">{[o.mfrOk === false ? '' : o.warn, o.note].filter(Boolean).join(' · ')}</div>}
                        {hint && <div className="text-violet-700 font-semibold mt-0.5">💡 {hint.text}</div>}
                        <div className="flex flex-wrap gap-1 mt-1">{o.breaks.map((b) => { const k = toKrw(b.p, o.cur, rate, add); return <span key={b.q} className="px-1.5 py-0.5 rounded bg-slate-100 font-mono text-[11px]">{n(b.q)}+ {rawTxt(b.p, o.cur)}{k != null ? ` → ${krwTxt(k)}` : ''}</span> })}{!o.breaks.length && <span className="text-slate-400">단가 없음</span>}</div>
                      </div>
                    )
                  })}
                </div>
              )
            })}
            {!res[selRow.key] && <p className="text-xs text-slate-400">아직 조회하지 않았습니다</p>}
          </div>
        </div>, document.body)}
    </div>
  )
}

// 윗줄 단가(원화) · 아랫줄 재고 · 납기
function Cell({ x, b, low, qty }) {
  if (!x) return <span className="text-slate-300">—</span>
  if (x.busy) return <span className="text-slate-300">조회 중…</span>
  if (x.error) return <span className="block truncate text-rose-500" title={x.error}>{x.error}</span>
  const o = b?.best
  if (!o) return <span className="text-slate-300">없음</span>
  const hint = breakHint(o, qty)
  return (<>
    <div className={`font-mono font-bold truncate ${low ? 'text-emerald-700' : 'text-slate-700'}`} title={o.at ? `${rawTxt(o.at.p, o.cur)} · ${n(o.at.buy)}개 살 때` : ''}>{o.warn ? <span className="font-sans text-rose-600" title={o.warn}>⚠ </span> : o.mfrOk == null && <span className="font-sans text-slate-400" title={`제조사 확인 못 함: ${o.mfr}`}>? </span>}{hint && <span className="font-sans" title={hint.text} data-price-hint>💡</span>}{!o.at ? '단가 없음' : o.krw != null ? krwTxt(o.krw) : rawTxt(o.at.p, o.cur)}</div>
    <div className="text-[11px] text-slate-400 truncate">{o.stock == null ? '재고 모름' : o.stock === 0 ? <span className="text-rose-500">재고 0</span> : <span className={o.enough ? '' : 'text-amber-600'}>재고 {n(o.stock)}</span>}{o.over ? <span className="text-amber-600"> · {n(o.at.buy)}개부터</span> : !o.enough && o.lead && !/^\d+$/.test(o.lead) ? ` · ${o.lead}` : ''}</div>
  </>)
}

// 창으로 띄우기 — 발주 · 담기함 · 견적 단가 요청
export function PriceModal({ title = '🔎 시세', desc, rows: rows0, onClose, pick = null }) {
  const [rows, setRows] = useState(rows0)
  return createPortal(
    <div className="fixed inset-0 z-[60] bg-black/40 flex items-start justify-center p-4 overflow-auto" data-price-modal>
      <div className="bg-slate-50 rounded-2xl w-full max-w-[1280px] my-4 p-4 space-y-3 shadow-xl" role="dialog" aria-modal="true">
        <div className="flex items-start gap-3"><div className="min-w-0 flex-1"><h3 className="text-base font-bold text-slate-900">{title} <span className="text-slate-400 font-normal text-sm">{rows.length}품목</span></h3>{desc && <p className="text-xs text-slate-500 mt-0.5">{desc}</p>}</div>
          <button type="button" onClick={onClose} disabled={pick?.busy} className="text-slate-400 hover:text-slate-600 text-xl leading-none px-1 disabled:opacity-40" aria-label="닫기">✕</button></div>
        <PriceBoard rows={rows} setRows={setRows} autoRun pick={pick} />
      </div>
    </div>, document.body)
}
