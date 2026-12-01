// 로트 선입선출 — 출고하면 DB 가 빼는 순서 그대로 (pm_lot_consume: 입고일 빠른 것 · 입고일 없는 것 먼저 · 같으면 번호순)
//   ⚠ 여기는 「보여 주기」만 한다. 실제로 빼는 것은 DB 트리거 — 순서를 바꾸면 둘 다 바꿔야 한다
import { supabase } from './supabase'

const r4 = (v) => Math.round(v * 10000) / 10000
const n = (v) => Number(v || 0).toLocaleString('ko-KR', { maximumFractionDigits: 4 })
export const sortLots = (list) => [...(list || [])].sort((a, b) => (a.in_date ? 1 : 0) - (b.in_date ? 1 : 0) || String(a.in_date || '').localeCompare(String(b.in_date || '')) || Number(a.id) - Number(b.id))

// 로트 목록에서 수량만큼 → { use: [{ serial_no, qty, left, expired }], lack }
export function allocLots(lots, qty) {
  let rest = Number(qty) || 0
  const use = []
  for (const l of sortLots(lots)) {
    if (!(rest > 0)) break
    const left = Number(l.qty_left) || 0
    if (left <= 0) continue
    const q = r4(Math.min(left, rest))
    use.push({ serial_no: l.serial_no, qty: q, left, expired: !!l.expired })
    rest = r4(rest - q)
  }
  return { use, lack: Math.max(0, rest) }
}
// 불출표 · 엑셀 글 — 「261110 × 8 / 261102 × 2」
export const lotText = (use, lack = 0) => [...(use || []).map((u) => `${u.serial_no || '(번호 없음)'} × ${n(u.qty)}`), ...(lack > 0 ? [`로트 없음 × ${n(lack)}`] : [])].join(' / ')
// 라벨 글 — 라벨 글꼴에 한글이 없을 수 있어 「26년10월」 → 「26-10」, 남는 한글은 뺀다
//   라벨은 한 줄이라 앞 3개까지만 (나머지는 +N — 불출표에는 모두 나온다)
export const lotLabel = (use) => (use || []).slice(0, 3).map((u) => {
  const s = String(u.serial_no || '').replace(/년\s*/g, '-').replace(/[월주일]/g, '').replace(/[^\x20-\x7E]/g, '').replace(/-+$/, '').trim()
  return `${s || '?'}x${n(u.qty).replace(/,/g, '')}`
}).join(' ') + ((use || []).length > 3 ? ` +${use.length - 3}` : '')

// 라벨을 여러 장으로 나눌 때 — 앞 장부터 로트를 차례로 나눠 준다
export function splitLots(use, sizes) {
  const pool = (use || []).map((u) => ({ ...u }))
  return sizes.map((sz) => {
    let rest = Number(sz) || 0
    const out = []
    while (rest > 1e-9 && pool.length) {
      const q = r4(Math.min(pool[0].qty, rest))
      out.push({ ...pool[0], qty: q })
      pool[0].qty = r4(pool[0].qty - q)
      rest = r4(rest - q)
      if (!(pool[0].qty > 0)) pool.shift()
    }
    return out
  })
}

// 품목들의 로트 — { managed: Set(item_id), lots: { item_id: [남은 로트…] } }
export async function fetchLots(itemIds) {
  const managed = new Set(), lots = {}
  for (let i = 0; i < itemIds.length; i += 150) {
    const { data, error } = await supabase.from('items').select('id').eq('lot_managed', true).in('id', itemIds.slice(i, i + 150))
    if (error) throw error
    ;(data || []).forEach((x) => managed.add(x.id))
  }
  if (!managed.size) return { managed, lots }
  const { data, error } = await supabase.rpc('pm_lot_list', { p_item_id: null, p_only_left: true })
  if (error) throw error
  ;(data || []).forEach((l) => { if (managed.has(l.item_id)) (lots[l.item_id] ||= []).push(l) })
  Object.keys(lots).forEach((k) => { lots[k] = sortLots(lots[k]) })
  return { managed, lots }
}

// 출고 줄들이 실제로 쓴 로트 — { item_id: { use: [{ serial_no, qty }], lack } }
//   lack = 그때 로트가 모자라 못 뺀 수 (지금까지 안 채워진 것)
export async function fetchUsedLots(moveIds) {
  const out = {}
  const ids = [...new Set((moveIds || []).filter(Boolean))]
  for (let i = 0; i < ids.length; i += 100) {
    const part = ids.slice(i, i + 100)
    const { data: us, error } = await supabase.from('pm_lot_use').select('id,lot_id,qty,movement_id').in('movement_id', part).order('id')
    if (error) throw error
    const lotIds = [...new Set((us || []).map((u) => u.lot_id))]
    const lm = new Map()
    if (lotIds.length) {
      const { data: ls, error: e2 } = await supabase.from('pm_lot').select('id,item_id,serial_no').in('id', lotIds)
      if (e2) throw e2
      ;(ls || []).forEach((l) => lm.set(l.id, l))
    }
    for (const u of us || []) {
      const l = lm.get(u.lot_id)
      if (!l) continue
      const o = (out[l.item_id] ||= { use: [], lack: 0 })
      const same = o.use.find((x) => x.serial_no === l.serial_no)
      if (same) same.qty = r4(same.qty + Number(u.qty)); else o.use.push({ serial_no: l.serial_no, qty: Number(u.qty) })
    }
    const { data: ow, error: e3 } = await supabase.from('pm_lot_owed').select('item_id,qty').in('movement_id', part).gt('qty', 0)
    if (e3) throw e3
    for (const w of ow || []) { const o = (out[w.item_id] ||= { use: [], lack: 0 }); o.lack = r4(o.lack + Number(w.qty)) }
  }
  return out
}
