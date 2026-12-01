// 🔎 시세 보기 — 온라인 쇼핑몰의 지금 단가 · 재고 · 납기를 매입가와 나란히 (v4.265.0)
//   조회만: 주문 · 매입가 저장 · 엑셀 없음 (업체 약관상 결과 보관 금지 — 화면을 닫으면 사라진다)
import { useState, useMemo, useRef, useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { supabase } from '../../lib/supabase'
import { toastError } from '../../lib/toast'
import { parseReqPaste, matchReqPaste } from '../../lib/mrPaste'
import { VENDORS, MC, KEYS, SECRETS_URL, isMc, MAX_PARTS, priceStatus, lookupVendor, bestOffer, toKrw, leadTxt, DEF_RATE, DEF_ADD, DEF_ADD_KRW } from '../../lib/priceLookup'
import { fetchCart } from './PoCart'
import { useRemember } from '../../hooks/useRemember'
import { useMyProfile } from '../../hooks/useProfile'
import PageHead from '../../components/PageHead'
import Spin from '../../components/ux/Spin'

const n = (v, d = 0) => Number(v || 0).toLocaleString('ko-KR', { maximumFractionDigits: d })
const krwTxt = (v) => (v == null ? '' : `${n(v, v < 100 ? 2 : 0)}원`)
const SYM = { USD: '$', KRW: '₩', 'KRW?': '₩', EUR: '€', GBP: '£' }
const rawTxt = (p, cur) => `${SYM[cur] || (cur ? cur + ' ' : '')}${n(p, 4)}`
const btn = 'px-3 py-1.5 text-xs font-bold rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 disabled:opacity-40'

const ALL = [...VENDORS, MC]

export default function PriceLookup() {
  const { data: me, isLoading: meLoading } = useMyProfile()
  const can = me?.role === 'admin' || (me?.role === 'editor' && me?.dept === '구매자재')   // 서버 함수와 같은 기준
  const { data: st, error: stErr, isLoading: stLoading } = useQuery({ queryKey: ['priceLookupStatus'], queryFn: priceStatus, staleTime: 300_000, retry: false, enabled: can })
  const [text, setText] = useState('')
  const [open, setOpen] = useState(true)
  const [rows, setRows] = useState([])       // { key, code, name, mfr, mpn, qty, price, note }
  const [res, setRes] = useState({})         // { key: { vendorId: { offers } | { error } | { busy } } }
  const [busy, setBusy] = useState('')       // '' · 'load' · 'look'
  const [at, setAt] = useState(null)
  const [rateIn, setRateIn] = useRemember('price.rate', '', (v) => typeof v === 'string')   // 비우면 기준값 · 적으면 이 브라우저에 남는다
  const [addIn, setAddIn] = useRemember('price.add', '', (v) => typeof v === 'string')
  const [addKIn, setAddKIn] = useRemember('price.addKrw', '', (v) => typeof v === 'string')
  const [sel, setSel] = useState(null)
  const [keys, setKeys] = useState(false)
  const run = useRef(0)
  useEffect(() => () => { run.current = -1 }, [])
  useEffect(() => { if (!sel) return; const f = (e) => { if (e.key === 'Escape') setSel(null) }; window.addEventListener('keydown', f); return () => window.removeEventListener('keydown', f) }, [sel])
  const rate = Number(rateIn) > 0 ? Number(rateIn) : DEF_RATE
  const pctOf = (v, d) => (v !== '' && Number(v) >= 0 ? Number(v) : d)
  const addU = pctOf(addIn, DEF_ADD), addK = pctOf(addKIn, DEF_ADD_KRW)
  const add = useMemo(() => ({ usd: addU, krw: addK }), [addU, addK])
  const live = ALL.filter((v) => st?.[v.id])
  const cols = VENDORS.some((v) => st?.[v.id]) ? VENDORS.filter((v) => st?.[v.id]) : VENDORS   // 키 없는 업체 칸은 안 보인다
  const elec = rows.filter((r) => !isMc(r)), mcs = rows.filter(isMc)

  // 줄 바꾸기 — 앞 조회는 버린다
  function put(list, cut) {
    run.current++; setBusy(''); setRes({}); setAt(null); setSel(null)
    const by = new Map()
    list.forEach((r) => { const k = r.item_id ? `i${r.item_id}` : `t${String(r.mpn).toUpperCase()}`; const f = by.get(k); if (f) f.qty += r.qty; else by.set(k, { ...r, key: k }) })
    const all = [...by.values()]
    const dropped = Math.max(0, all.length - MAX_PARTS) + (cut || 0)
    if (dropped) toastError(`한 번에 ${MAX_PARTS}품목까지 — ${dropped}품목은 빠졌습니다`)
    setRows(all.slice(0, MAX_PARTS)); if (all.length) setOpen(false)
  }
  async function withItems(list) {
    const ids = [...new Set(list.map((r) => r.item_id).filter(Boolean))]
    const m = new Map()
    for (let i = 0; i < ids.length; i += 150) {
      const { data, error } = await supabase.from('items').select('id,std_code,name,unit,manufacturer,manufacturer_code,purchase_price').in('id', ids.slice(i, i + 150))
      if (error) throw error
      ;(data || []).forEach((x) => m.set(x.id, x))
    }
    return list.map((r) => { const it = m.get(r.item_id); return it ? { ...r, code: it.std_code, name: it.name, unit: it.unit || '', mfr: it.manufacturer || '', mpn: (it.manufacturer_code || '').trim(), price: Number(it.purchase_price) > 0 ? Number(it.purchase_price) : null } : r })
  }
  async function load(fn) {
    if (busy) return
    setBusy('load')
    try { await fn() } catch (e) { toastError('불러오기 실패: ' + (e.message || e)) } finally { setBusy((b) => (b === 'load' ? '' : b)) }
  }
  const fromPaste = () => load(async () => {
    const lines = parseReqPaste(text)
    if (!lines.length) { toastError('붙여넣은 내용이 없습니다 — 품번(또는 제조사품번) · 수량'); return }
    // 수량이 없으면 1 로 본다 · 품번을 잘못 읽은 줄은 그대로 세운다
    //   「100 ft」처럼 적었는데 못 읽은 수량까지 1 로 보지 않는다 — 그 줄에 품번만 있을 때만
    const only = new Set(text.split(/\r?\n/).map((x) => x.trim()))
    const bad = lines.filter((l) => l.err && !(l.err === '수량 없음' && only.has(l.raw))).map((l) => (l.err === '수량 없음' ? { ...l, err: '수량을 못 읽음' } : l))
    if (bad.length) { toastError(`${bad[0].line}번째 줄 「${bad[0].raw}」 — ${bad[0].err}${bad.length > 1 ? ` 외 ${bad.length - 1}줄` : ''}`); return }
    const m = await matchReqPaste(lines.map((l) => ({ ...l, qty: l.qty || 1, err: '' })), '', { noMerge: true })
    const ue = m.find((r) => r.err)
    if (ue) { toastError(`「${ue.raw}」 — ${ue.err}`); return }
    const list = m.map((r) => ({ item_id: r.item?.id || null, code: '', name: '', mfr: '', mpn: r.item ? '' : r.raw, qty: r.qty, price: null, note: r.item ? '' : r.cands.length ? `포털 후보 ${r.cands.length}개 — 적은 품번 그대로 조회` : '포털에 없는 품번' }))
    put(await withItems(list))
  })
  const fromCart = () => load(async () => {
    const c = await fetchCart()
    const list = c.filter((r) => r.item_id).map((r) => ({ item_id: r.item_id, code: '', name: '', mfr: '', mpn: '', qty: Number(r.qty) || 1, price: null, note: '' }))
    if (!list.length) { toastError('발주 담기함이 비어 있습니다'); return }
    put(await withItems(list))
  })

  async function look() {
    const parts = rows.filter((r) => r.mpn)
    if (!parts.length) { toastError('제조사품번이 있는 품목이 없습니다'); return }
    const jobs = live.map((v) => ({ v, list: parts.filter((p) => isMc(p) === (v.id === 'mcmaster')) })).filter((j) => j.list.length)
    if (!jobs.length) { toastError(parts.every(isMc) ? 'McMaster 키가 아직 없습니다' : '이 품목을 조회할 업체의 키가 아직 없습니다'); return }
    const id = ++run.current
    const off = () => run.current !== id
    setBusy('look'); setAt(null)
    setRes(Object.fromEntries(parts.map((p) => [p.key, Object.fromEntries(jobs.filter((j) => j.list.includes(p)).map((j) => [j.v.id, { busy: true }]))])))
    await Promise.all(jobs.map(({ v, list }) => lookupVendor(v, list, (key, r) => { if (!off()) setRes((x) => ({ ...x, [key]: { ...x[key], [v.id]: r } })) }, off)))
    if (!off()) { setBusy(''); setAt(new Date()) }
  }
  const stop = () => { run.current++; setBusy(''); setRes((x) => Object.fromEntries(Object.entries(x).map(([k, o]) => [k, Object.fromEntries(Object.entries(o).filter(([, r]) => !r.busy))]))) }

  const calc = useMemo(() => Object.fromEntries(rows.map((r) => {
    const cells = {}
    let low = null
    for (const v of ALL) {
      const x = res[r.key]?.[v.id]
      if (!x?.offers) continue
      const b = bestOffer(x.offers, { qty: r.qty, mfr: r.mfr, mpn: r.mpn, rate, add })
      cells[v.id] = b
      const o = b.best
      // 가장 싼 곳 = 같은 품번 · 제조사이고 재고가 되는 것 가운데 (살 수량 총액으로)
      if (o?.ok) { const t = o.krw * o.at.buy; if (!low || t < low.t) low = { v: v.id, t, krw: o.krw, over: o.over ? o.at.buy : 0 } }
    }
    return [r.key, { cells, low }]
  })), [rows, res, rate, add])

  if (meLoading) return <div className="p-6 text-sm text-slate-400">불러오는 중…</div>
  if (!can) return <div className="p-6 text-sm text-slate-500">시세 보기는 구매자재 · 관리자만 쓸 수 있습니다</div>
  const selRow = rows.find((r) => r.key === sel)

  return (
    <div className="space-y-3" data-price-lookup>
      <PageHead crumb="구매" title="시세 보기" desc="온라인 쇼핑몰의 지금 단가 · 재고 · 납기를 불러와 매입가와 나란히 봅니다. 주문 · 저장은 하지 않습니다.">
        <button type="button" className={btn} onClick={() => setOpen((v) => !v)}>📋 품번 붙여넣기</button>
        <button type="button" className={btn} disabled={!!busy} onClick={fromCart}>🛒 발주 담기함에서</button>
        {busy === 'look'
          ? <button type="button" onClick={stop} className="px-4 py-1.5 text-xs font-bold rounded-lg border border-rose-200 text-rose-600 bg-rose-50 inline-flex items-center gap-1.5"><Spin />멈추기</button>
          : <button type="button" onClick={look} disabled={!!busy || !rows.length || !live.length} data-price-go className="px-4 py-1.5 text-xs font-bold rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-40">시세 조회</button>}
      </PageHead>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs" data-price-status>
        {stLoading ? <span className="text-slate-400">업체 연결 확인 중…</span>
          : stErr ? <span className="text-rose-600 font-semibold">{stErr.noFn ? '서버 함수가 아직 없습니다 — 먼저 올려야 조회됩니다' : stErr.message}</span>
            : ALL.map((v) => <span key={v.id} className={st?.[v.id] ? 'text-slate-700 font-semibold' : 'text-slate-400'}>{st?.[v.id] ? '🟢' : '⚪'} {v.name}{st?.[v.id] ? '' : ' (키 없음)'}</span>)}
        {me?.role === 'admin' && <button type="button" onClick={() => setKeys((v) => !v)} data-price-keys className="text-indigo-600 font-semibold hover:underline">🔑 키 연결</button>}
        <label className="ml-auto inline-flex items-center gap-1 text-slate-500">달러 환율
          <input value={rateIn} onChange={(e) => setRateIn(e.target.value.replace(/[^0-9.]/g, ''))} placeholder={String(DEF_RATE)} data-price-rate className="w-14 px-1.5 py-0.5 text-right border border-slate-200 rounded" /></label>
        <label className="inline-flex items-center gap-1 text-slate-500" title="달러로 오는 업체 단가에 더하는 관세 · 운임">달러 +
          <input value={addIn} onChange={(e) => setAddIn(e.target.value.replace(/[^0-9.]/g, ''))} placeholder={String(DEF_ADD)} data-price-add className="w-9 px-1 py-0.5 text-right border border-slate-200 rounded" />%</label>
        <label className="inline-flex items-center gap-1 text-slate-500" title="원화로 오는 업체 단가에 더하는 관세">원화 +
          <input value={addKIn} onChange={(e) => setAddKIn(e.target.value.replace(/[^0-9.]/g, ''))} placeholder={String(DEF_ADD_KRW)} data-price-addk className="w-9 px-1 py-0.5 text-right border border-slate-200 rounded" />%</label>
        {at && <span className="text-slate-400">조회 {at.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })}</span>}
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

      {open && (
        <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-2">
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={5} data-price-paste placeholder={'품번(또는 제조사품번)  수량\nAX-510000162\t20\n208721-1\t100'} className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg" />
          <div className="flex items-center gap-2"><button type="button" onClick={fromPaste} disabled={!!busy} data-price-load className={btn}>{busy === 'load' ? '찾는 중…' : '목록 만들기'}</button>
            <span className="text-[11px] text-slate-400">엑셀 두 열 그대로 · 수량이 없으면 1 · 한 번에 {MAX_PARTS}품목</span></div>
        </div>
      )}

      {elec.length > 0 && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
          <table className="pm-lines w-full text-xs whitespace-nowrap" style={{ tableLayout: 'fixed', minWidth: 422 + cols.length * 125 }} data-price-table>
            <colgroup><col style={{ width: 190 }} /><col style={{ width: 66 }} /><col style={{ width: 88 }} />{cols.map((v) => <col key={v.id} />)}<col style={{ width: 78 }} /></colgroup>
            <thead><tr className="text-slate-400">
              <th className="px-2 py-2 text-left font-bold">품번 · 제조사품번</th><th className="px-1 py-2 text-right font-bold">수량</th><th className="px-2 py-2 text-right font-bold">지금 매입가</th>
              {cols.map((v) => <th key={v.id} className="px-2 py-2 text-right font-bold">{v.name}</th>)}
              <th className="px-2 py-2 text-center font-bold">매입가 대비</th>
            </tr></thead>
            <tbody>
              {elec.map((r) => {
                const c = calc[r.key] || { cells: {} }
                const notEa = !!r.unit && !/^(ea|each|pcs?|개)$/i.test(r.unit)
                const pct = c.low && r.price ? Math.round((c.low.krw / r.price - 1) * 100) : null
                return (
                  <tr key={r.key} data-price-row={r.code || r.mpn} onClick={() => setSel(r.key)} className={`cursor-pointer hover:bg-slate-50 ${sel === r.key ? 'bg-indigo-50/60' : ''}`}>
                    <td className="px-2 py-1.5 overflow-hidden"><div className="font-mono font-semibold text-slate-700 truncate" title={r.name}>{r.code || r.mpn}</div>
                      <div className="text-[11px] text-slate-400 truncate" title={[r.mfr, r.mpn, r.note].filter(Boolean).join(' · ')}>{r.code ? (r.mpn ? `${r.mpn} · ${r.mfr || '-'}` : <span className="text-amber-600">제조사품번 없음</span>) : r.note}</div></td>
                    <td className="px-1 py-1.5" onClick={(e) => e.stopPropagation()}><input type="number" min="1" value={r.qty} onChange={(e) => { const q = e.target.value; setRows((x) => x.map((y) => (y.key === r.key ? { ...y, qty: q === '' ? '' : Math.max(1, Number(q) || 1) } : y))) }} className="w-full px-1 py-1 text-right border border-slate-200 rounded" /></td>
                    <td className="px-2 py-1.5 text-right font-mono">{r.price ? n(r.price) : <span className="text-amber-600 font-sans font-semibold">없음</span>}</td>
                    {cols.map((v) => <td key={v.id} className={`px-2 py-1.5 text-right overflow-hidden ${c.low?.v === v.id ? 'bg-emerald-50' : ''}`} data-price-cell={v.id}><Cell x={res[r.key]?.[v.id]} b={c.cells[v.id]} low={c.low?.v === v.id} /></td>)}
                    <td className="px-2 py-1.5 text-center font-bold">{!c.low ? <span className="text-slate-300">—</span> : notEa ? <span className="text-amber-600" title={`품목 단위가 ${r.unit} 라 업체 단가와 바로 비교할 수 없음`}>단위 {r.unit}</span> : c.low.over ? <span className="text-amber-600" title="최소 주문 · 배수 때문에 더 사야 해서 단가만 비교하면 틀림">{n(c.low.over)}개부터</span> : pct == null ? <span className="text-violet-600">새 단가</span>
                      : pct <= -5 ? <span className="text-emerald-700">▼ {-pct}%</span> : pct >= 5 ? <span className="text-rose-600">▲ {pct}%</span> : <span className="text-slate-400 font-normal">비슷</span>}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      {mcs.length > 0 && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
          <table className="pm-lines w-full text-xs whitespace-nowrap" style={{ tableLayout: 'fixed', minWidth: 860 }} data-price-mc>
            <colgroup><col style={{ width: 190 }} /><col style={{ width: 66 }} /><col style={{ width: 96 }} /><col style={{ width: 120 }} /><col style={{ width: 130 }} /><col /><col style={{ width: 96 }} /></colgroup>
            <thead><tr className="text-slate-400"><th className="px-2 py-2 text-left font-bold">🔩 McMaster 품번</th><th className="px-1 py-2 text-right font-bold">수량</th><th className="px-2 py-2 text-right font-bold">지금 매입가</th>
              <th className="px-2 py-2 text-right font-bold">McMaster 시세</th><th className="px-2 py-2 text-right font-bold">달러 · 단위</th><th className="px-2 py-2 text-left font-bold">품명</th><th className="px-2 py-2 text-center font-bold">매입가 대비</th></tr></thead>
            <tbody>{mcs.map((r) => {
              const x = res[r.key]?.mcmaster, o = calc[r.key]?.cells.mcmaster?.best
              const pct = o?.krw != null && r.price && !o.unsure && !o.over && (!r.unit || /^(ea|each|pcs?|개)$/i.test(r.unit)) ? Math.round((o.krw / r.price - 1) * 100) : null
              return (
                <tr key={r.key} data-price-row={r.code || r.mpn} onClick={() => setSel(r.key)} className={`cursor-pointer hover:bg-slate-50 ${sel === r.key ? 'bg-indigo-50/60' : ''}`}>
                  <td className="px-2 py-1.5 overflow-hidden"><div className="font-mono font-semibold text-slate-700 truncate">{r.code || r.mpn}</div><div className="text-[11px] text-slate-400 truncate">{r.code ? r.mpn || <span className="text-amber-600">McMaster 품번 없음</span> : r.note}</div></td>
                  <td className="px-1 py-1.5" onClick={(e) => e.stopPropagation()}><input type="number" min="1" value={r.qty} onChange={(e) => { const q = e.target.value; setRows((x) => x.map((y) => (y.key === r.key ? { ...y, qty: q === '' ? '' : Math.max(1, Number(q) || 1) } : y))) }} className="w-full px-1 py-1 text-right border border-slate-200 rounded" /></td>
                  <td className="px-2 py-1.5 text-right font-mono">{r.price ? n(r.price) : <span className="text-amber-600 font-sans font-semibold">없음</span>}</td>
                  <td className="px-2 py-1.5 text-right font-mono font-bold text-slate-700">{!x ? <span className="text-slate-300">—</span> : x.busy ? <span className="text-slate-300 font-sans font-normal">조회 중…</span> : x.error ? <span className="block truncate font-sans font-normal text-rose-500" title={x.error}>{x.error}</span> : !o ? <span className="text-slate-300 font-sans font-normal">없음</span> : o.krw != null ? <>{o.unsure && <span className="font-sans text-rose-600" title={o.unsure}>⚠ </span>}{krwTxt(o.krw)}</> : '단가 없음'}</td>
                  <td className="px-2 py-1.5 text-right text-slate-500 truncate" title={o?.pack}>{o?.at ? `${rawTxt(o.at.p, o.cur)} / ${o.pack || '단위 모름'}` : ''}</td>
                  <td className="px-2 py-1.5 text-slate-500 truncate" title={o?.note || r.name}>{r.name || o?.note || ''}</td>
                  <td className="px-2 py-1.5 text-center font-bold">{!o?.at ? <span className="text-slate-300">—</span> : o.unsure ? <span className="text-amber-600" title="팩 단가일 수 있어 매입가와 바로 비교하지 않음">단위 확인</span> : o.over ? <span className="text-amber-600">{n(o.at.buy)}개부터</span> : pct == null ? (r.price ? <span className="text-amber-600">단위 {r.unit}</span> : <span className="text-violet-600">새 단가</span>)
                    : pct <= -5 ? <span className="text-emerald-700">▼ {-pct}%</span> : pct >= 5 ? <span className="text-rose-600">▲ {pct}%</span> : <span className="text-slate-400 font-normal">비슷</span>}</td>
                </tr>)
            })}</tbody>
          </table>
        </div>
      )}
      <p className="text-[11px] text-slate-400 leading-relaxed">초록 칸 = 같은 품번 · 제조사 재고로 그 수량을 살 수 있는 곳 중 총액이 가장 싼 곳 · ⚠ 제조사 · 품번 표기 · 단가 기준 확인 · ? 제조사 확인 못 함 · 달러 업체 = 단가 × 환율 {n(rate)} + 관세 · 운임 {n(addU, 1)}% · 원화 업체 = 단가 + 관세 {n(addK, 1)}% · 부가세 · 릴 비용은 빠진 값 · 디지키는 최대 하루 전 값일 수 있음 · 엘리먼트14는 한국 매장 값을 원화로 봄.
        McMaster 는 재고 · 납기를 주지 않고, 처음 조회한 품번은 McMaster 계정에 등록됨. 정보 제공: {ALL.map((v) => v.full).join(' · ')} — 업체 약관에 따라 조회 결과를 저장하지 않습니다.</p>

      {selRow && (
        <div className="fixed inset-0 z-40 !mt-0 flex justify-end bg-black/20" onClick={() => setSel(null)}>
          <div className="w-full max-w-xl h-full bg-white shadow-xl overflow-y-auto p-4 space-y-3" onClick={(e) => e.stopPropagation()} data-price-drawer role="dialog">
            <div className="flex items-start gap-2"><div className="min-w-0 flex-1"><div className="font-mono font-extrabold text-slate-800">{selRow.code || selRow.mpn}</div>
              <div className="text-xs text-slate-500">{[selRow.name, selRow.mfr, selRow.mpn, selRow.note].filter(Boolean).join(' · ')}</div></div>
              <button type="button" onClick={() => setSel(null)} className="text-slate-400 hover:text-slate-600 px-2">✕</button></div>
            {ALL.filter((v) => res[selRow.key]?.[v.id]).map((v) => {
              const x = res[selRow.key][v.id], list = calc[selRow.key]?.cells[v.id]?.list || []
              return (
                <div key={v.id} className="rounded-lg border border-slate-200 p-3">
                  <div className="text-sm font-bold text-slate-700 mb-1">{v.full}</div>
                  {x.busy ? <span className="text-xs text-slate-400">조회 중…</span> : x.error ? <span className="text-xs text-rose-600">{x.error}</span> : !list.length ? <span className="text-xs text-slate-400">같은 품번 없음</span> : list.map((o, i) => (
                    <div key={o.sku + i} className={`text-xs py-2 ${i ? 'border-t border-slate-100' : ''}`}>
                      <div className="flex flex-wrap items-baseline gap-x-2"><b className="font-mono">{o.mpn}</b><span className={o.mfrOk === false ? 'text-rose-600 font-bold' : 'text-slate-500'}>{o.mfr}{o.mfrOk === false ? ' — 제조사 다름' : ''}</span>
                        {o.url && <a href={o.url} target="_blank" rel="noreferrer" className="ml-auto text-indigo-600 font-semibold hover:underline">업체 페이지 ↗</a>}</div>
                      <div className="text-slate-500 mt-0.5">{[o.sku, o.pack, o.stock == null ? '재고 모름' : `재고 ${n(o.stock)}`, o.lead && `납기 ${leadTxt(o.lead)}`, o.moq > 1 && `최소 ${n(o.moq)}`, o.mult > 1 && `배수 ${n(o.mult)}`].filter(Boolean).join(' · ')}</div>
                      {(o.warn || o.note) && <div className="text-amber-700 mt-0.5">{[o.mfrOk === false ? '' : o.warn, o.note].filter(Boolean).join(' · ')}</div>}
                      <div className="flex flex-wrap gap-1 mt-1">{o.breaks.map((b) => { const k = toKrw(b.p, o.cur, rate, add); return <span key={b.q} className="px-1.5 py-0.5 rounded bg-slate-100 font-mono text-[11px]">{n(b.q)}+ {rawTxt(b.p, o.cur)}{k != null ? ` → ${krwTxt(k)}` : ''}</span> })}{!o.breaks.length && <span className="text-slate-400">단가 없음</span>}</div>
                    </div>
                  ))}
                </div>
              )
            })}
            {!res[selRow.key] && <p className="text-xs text-slate-400">아직 조회하지 않았습니다</p>}
          </div>
        </div>
      )}
    </div>
  )
}

// 윗줄 단가(원화) · 아랫줄 재고 · 납기
function Cell({ x, b, low }) {
  if (!x) return <span className="text-slate-300">—</span>
  if (x.busy) return <span className="text-slate-300">조회 중…</span>
  if (x.error) return <span className="block truncate text-rose-500" title={x.error}>{x.error}</span>
  const o = b?.best
  if (!o) return <span className="text-slate-300">없음</span>
  return (<>
    <div className={`font-mono font-bold truncate ${low ? 'text-emerald-700' : 'text-slate-700'}`} title={o.at ? `${rawTxt(o.at.p, o.cur)} · ${n(o.at.buy)}개 살 때` : ''}>{o.warn ? <span className="font-sans text-rose-600" title={o.warn}>⚠ </span> : o.mfrOk == null && <span className="font-sans text-slate-400" title={`제조사 확인 못 함: ${o.mfr}`}>? </span>}{!o.at ? '단가 없음' : o.krw != null ? krwTxt(o.krw) : rawTxt(o.at.p, o.cur)}</div>
    <div className="text-[11px] text-slate-400 truncate">{o.stock == null ? '재고 모름' : o.stock === 0 ? <span className="text-rose-500">재고 0</span> : <span className={o.enough ? '' : 'text-amber-600'}>재고 {n(o.stock)}</span>}{o.over ? <span className="text-amber-600"> · {n(o.at.buy)}개부터</span> : !o.enough && o.lead && !/^\d+$/.test(o.lead) ? ` · ${o.lead}` : ''}</div>
  </>)
}
