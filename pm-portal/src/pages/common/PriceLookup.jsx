// 🔎 시세 보기 — 온라인 쇼핑몰의 지금 단가 · 재고 · 납기를 매입가와 나란히 (v4.265.0 · 표는 components/PriceBoard)
//   조회만: 주문 · 매입가 저장 · 엑셀 없음 (업체 약관상 결과 보관 금지 — 화면을 닫으면 사라진다)
import { useState } from 'react'
import { supabase } from '../../lib/supabase'
import { toastError } from '../../lib/toast'
import { parseReqPaste, matchReqPaste } from '../../lib/mrPaste'
import { MAX_PARTS, canPrice } from '../../lib/priceLookup'
import { fetchCart } from './PoCart'
import { useMyProfile } from '../../hooks/useProfile'
import PageHead from '../../components/PageHead'
import PriceBoard from '../../components/PriceBoard'

const btn = 'px-3 py-1.5 text-xs font-bold rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 disabled:opacity-40'

export default function PriceLookup() {
  const { data: me, isLoading: meLoading } = useMyProfile()
  const [text, setText] = useState('')
  const [open, setOpen] = useState(true)
  const [rows, setRows] = useState([])       // { key, code, name, mfr, mpn, qty, price, unit, note }
  const [gen, setGen] = useState(0)          // 목록을 새로 만들면 앞 조회는 버린다
  const [busy, setBusy] = useState(false)

  function put(list) {
    const by = new Map()
    list.forEach((r) => { const k = r.item_id ? `i${r.item_id}` : `t${String(r.mpn).toUpperCase()}`; const f = by.get(k); if (f) f.qty += r.qty; else by.set(k, { ...r, key: k }) })
    const all = [...by.values()]
    if (all.length > MAX_PARTS) toastError(`한 번에 ${MAX_PARTS}품목까지 — ${all.length - MAX_PARTS}품목은 빠졌습니다`)
    setRows(all.slice(0, MAX_PARTS)); setGen((g) => g + 1); if (all.length) setOpen(false)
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
    setBusy(true)
    try { await fn() } catch (e) { toastError('불러오기 실패: ' + (e.message || e)) } finally { setBusy(false) }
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

  if (meLoading) return <div className="p-6 text-sm text-slate-400">불러오는 중…</div>
  if (!canPrice(me)) return <div className="p-6 text-sm text-slate-500">시세 보기는 구매자재 · 관리자만 쓸 수 있습니다</div>

  return (
    <div className="space-y-3" data-price-lookup>
      <PageHead crumb="구매" title="시세 보기" desc="온라인 쇼핑몰의 지금 단가 · 재고 · 납기를 불러와 매입가와 나란히 봅니다. 주문 · 저장은 하지 않습니다.">
        <button type="button" className={btn} onClick={() => setOpen((v) => !v)}>📋 품번 붙여넣기</button>
        <button type="button" className={btn} disabled={busy} onClick={fromCart}>🛒 발주 담기함에서</button>
      </PageHead>
      {open && (
        <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-2">
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={5} data-price-paste placeholder={'품번(또는 제조사품번)  수량\nAX-510000162\t20\n208721-1\t100'} className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg" />
          <div className="flex items-center gap-2"><button type="button" onClick={fromPaste} disabled={busy} data-price-load className={btn}>{busy ? '찾는 중…' : '목록 만들기'}</button>
            <span className="text-[11px] text-slate-400">엑셀 두 열 그대로 · 수량이 없으면 1 · 한 번에 {MAX_PARTS}품목</span></div>
        </div>
      )}
      <PriceBoard key={gen} rows={rows} setRows={setRows} />
    </div>
  )
}
