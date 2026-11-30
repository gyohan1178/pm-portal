// AXCELIS PO 엑셀 Current Data 시트 AG 열 「발송 완료」 → HARN ASSY 🚚 배송중 (v4.257.0)
//   AG 는 머리글이 「열2」처럼 뜻이 없어 칸 위치로 읽는다. 「12/1 발송 예정」 · 「완료예정」은 아니다.
//   하네스(16번대) 줄만 — 배송중을 보여 주는 화면이 HARN ASSY 뿐이라
import { fetchNotes, shipState } from './poNotes'
import { chunkAll } from './axLines'
import { fetchAll } from './paginate'

const s = (v) => (v == null ? '' : String(v).trim())
const n0 = (v) => s(v).replace(/\.0$/, '')
export const shipKey = (po, ol, dl) => `${s(po)}|${n0(ol)}|${n0(dl)}`
export const isShippedText = (v) => /^발송완료$/.test(s(v).replace(/\s/g, ''))

// 시트 → [{ k, po, ol, dl, pn }]
export function parseShipped(XLSX, ws) {
  if (!ws?.['!ref']) return []
  const c0 = XLSX.utils.decode_range(ws['!ref']).s.c
  const aoa = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' })
  const head = (aoa[0] || []).map((h) => s(h).replace(/\s/g, '').toLowerCase())
  const at = (t) => { const i = head.indexOf(t); return i >= 0 ? i : head.findIndex((h) => h.includes(t)) }
  const iPo = at('ordernumber'), iOl = at('orderlines'), iDl = at('delline'), iPn = at('item')
  const iAg = 32 - c0
  if (iPo < 0 || iOl < 0 || iDl < 0 || iPn < 0 || iAg < 0) return null   // 칸을 못 찾음 — 화면에서 알린다
  const out = new Map()
  for (const r of aoa.slice(1)) {
    if (!isShippedText(r[iAg])) continue
    const pn = n0(r[iPn]), po = s(r[iPo])
    if (!po || !pn.startsWith('16')) continue
    const x = { k: shipKey(po, r[iOl], r[iDl]), po, ol: n0(r[iOl]), dl: n0(r[iDl]), pn }
    out.set(x.k, x)
  }
  return [...out.values()]
}

// 발송 줄 → 아직 배송중이 아닌 고객사 PO id. 사람이 「배송중 취소」한 줄은 다시 켜지 않는다 (held)
export async function shipTargets(supabase, shipped, csId) {
  const none = { todo: [], on: 0, held: 0, noPo: 0, ready: true }
  if (!shipped.length) return none
  const poNos = [...new Set(shipped.map((x) => x.po))]
  const rows = (await chunkAll(poNos, 100, (part) => fetchAll(() => supabase.from('purchase_orders').select('id,po_number,order_line,del_line,status,third_party,items!purchase_orders_item_id_fkey(std_code)')
      .eq('customer_id', csId).eq('order_type', 'customer_po').not('status', 'in', '(완료,취소)').in('po_number', part).order('id')))).flat()
  const byKey = new Map()
  for (const r of rows) {
    if (r.status === '완료' || r.status === '취소' || r.third_party) continue
    byKey.set(`${shipKey(r.po_number, r.order_line, r.del_line)}|${s(r.items?.std_code)}`, r.id)
  }
  const ids = [], miss = []
  for (const x of shipped) { const id = byKey.get(`${x.k}|AX-${x.pn}`); if (id) ids.push(id); else miss.push(x) }
  const notes = await fetchNotes(supabase, ids)
  if (!notes.ready) return { ...none, ready: false }
  const out = { ...none, noPo: miss.length }
  for (const id of ids) {
    const ns = notes.byPo[String(id)] || []
    if (shipState(ns)) out.on++
    else if (ns.some((n) => n.kind === 'unship')) out.held++
    else out.todo.push(id)
  }
  return out
}

export async function markShipped(supabase, ids) {
  for (let i = 0; i < ids.length; i += 200) {
    const { error } = await supabase.from('pm_po_notes').insert(ids.slice(i, i + 200).map((id) => ({ po_id: String(id), kind: 'ship', dept: null, body: '엑셀 AG열 「발송 완료」', by_name: '자동(PO 엑셀)' })))
    if (error) throw error
  }
  return ids.length
}
