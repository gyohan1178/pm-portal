// 자재 요청 ↔ 걸려 있는 구매 발주 (v4.274.0) — 처리 권한(구매팀)에게만 보인다
//   발주가 이미 나가 있나 · 언제 들어오나 · 그래도 모자라나 → 모자란 만큼만 발주 담기
//   잔량은 다른 요청 · 생산에도 쓰일 수 있어 「충분」은 참고값
import { supabase } from './supabase'
import { todayISO } from './utils'

const etaOf = (p) => String(p.vendor_date || p.promise_date || '').slice(0, 10)

// 품목별 열린 구매 발주 — { [item_id]: { list, rem, eta, late } }
export async function fetchOpenPo(itemIds) {
  const out = {}
  for (let i = 0; i < itemIds.length; i += 150) {
    for (let from = 0; ; from += 1000) {                          // 1,000줄씩 끝까지
      const { data, error } = await supabase.from('purchase_orders')
        .select('id,item_id,po_number,qty_remaining,promise_date,vendor_date,order_date,vendors(name)')
        .in('item_id', itemIds.slice(i, i + 150))
        .gt('qty_remaining', 0)
        .not('status', 'in', '(완료,취소)')                          // 끝냈거나 취소한 발주는 잔량이 있어도 빼고
        .or('order_type.is.null,order_type.neq.customer_po')        // 고객 PO 는 빼고 (null 인 줄은 남긴다)
        .order('id').range(from, from + 999)
      if (error) throw error
      ;(data || []).forEach((p) => { (out[p.item_id] ||= { list: [], rem: 0, eta: '', late: false }).list.push(p) })
      if ((data || []).length < 1000) break
    }
  }
  const td = todayISO()
  Object.values(out).forEach((o) => {
    o.list.sort((a, b) => (etaOf(a) || '9999').localeCompare(etaOf(b) || '9999'))
    o.rem = o.list.reduce((a, p) => a + (Number(p.qty_remaining) || 0), 0)
    o.eta = etaOf(o.list[0]) || ''
    o.late = !!o.eta && o.eta < td
  })
  return out
}
export { etaOf }

const left = (r) => Math.max(0, (Number(r.qty) || 0) - (Number(r.issued_qty) || 0))

// 품목별 판단 — rows: 진행 중 요청 줄 전부 (거르지 않은 목록 · 같은 품목 요청을 합쳐 본다)
//   cart: 내 발주 담기함 줄 (이미 담은 수량도 뺀다)
//   kind: none(발주 없음 · 모자람) · stock(재고로 충분) · ok(발주로 충분) · late(발주 있음 · 입고 예정 지남) · short(발주 있는데 모자람)
//   cover: 재고 + 발주 잔량을 납기 순으로 더해 필요량을 채우는 발주의 입고 예정 (불출 가능일 짐작에 씀)
export function poJudge(rows, po, cart = []) {
  const inCart = new Map()
  ;(cart || []).forEach((c) => { if (c.item_id) inCart.set(c.item_id, (inCart.get(c.item_id) || 0) + (Number(c.qty) || 0)) })
  const need = new Map(), stock = new Map()
  rows.forEach((r) => {
    if (!r.item_id || ['완료', '반려'].includes(r.status)) return
    need.set(r.item_id, (need.get(r.item_id) || 0) + left(r))
    if (!stock.has(r.item_id)) stock.set(r.item_id, Math.max(0, Number(r.stock_qty) || 0))
  })
  const m = new Map()
  need.forEach((nd, id) => {
    const o = po?.[id], rem = o?.rem || 0, st = stock.get(id) || 0, ct = inCart.get(id) || 0
    const short = Math.max(0, nd - st - rem - ct)
    let cover = '', acc = st
    if (o && st < nd) for (const p of o.list) { acc += Number(p.qty_remaining) || 0; if (acc >= nd) { cover = etaOf(p); break } }
    const kind = !o ? (short > 0 ? 'none' : 'stock') : short > 0 ? 'short' : o.late ? 'late' : st >= nd ? 'stock' : 'ok'
    m.set(id, { kind, need: nd, stock: st, rem, cart: ct, short, eta: o?.eta || '', cover, late: !!o?.late, n: o?.list.length || 0 })
  })
  return m
}

// 모자란 만큼만 담기 — 같은 품목 요청 줄에 앞에서부터 나눠 담는다 (줄마다 남은 수량까지)
//   돌려주는 rows 는 qty 를 「불출 + 담을 수량」으로 바꾼 사본 (addToCart 가 qty − issued_qty 를 담는다)
export function shortRows(checked, judge) {
  const leftOf = new Map()
  const out = []
  checked.forEach((r) => {
    const j = r.item_id && judge.get(r.item_id)
    if (!j || j.short <= 0) return
    if (!leftOf.has(r.item_id)) leftOf.set(r.item_id, j.short)
    const take = Math.min(left(r), leftOf.get(r.item_id))
    if (take <= 0) return
    leftOf.set(r.item_id, leftOf.get(r.item_id) - take)
    out.push({ ...r, qty: (Number(r.issued_qty) || 0) + take })
  })
  return out
}

// 불출 가능일 기본값 — 재고로 되면 오늘, 아니면 걸린 발주의 가장 늦은 입고 예정 다음 날 (지난 납기면 비움)
export function readyGuess(rows, judge) {
  const td = todayISO()
  let best = '', why = ''
  for (const r of rows) {
    const j = r.item_id && judge.get(r.item_id)
    if (!j) return { date: '', why: '' }
    if (j.kind === 'stock') { if (!best) { best = td; why = '재고로 충분' } continue }
    if (j.kind === 'ok' && j.cover) {
      const d = new Date(j.cover + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1)
      const x = d.toISOString().slice(0, 10)
      if (x > best) { best = x; why = `발주 입고 예정 ${j.cover.slice(5).replace('-', '/')} 다음 날` }
      continue
    }
    return { date: '', why: '' }        // 발주 없음 · 모자람 · 납기 지남이 섞이면 짐작하지 않는다
  }
  return { date: best, why }
}
