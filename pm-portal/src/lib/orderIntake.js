// 수주대장 (v4.87.0) — 전장 고객사 PO 접수 · 품목 맞추기 · 변경 비교 · 저장 · AXCELIS 이관
//
//   표: pm_order(PO 머리) · pm_order_line(줄 = 라인 + 분할) · pm_order_change(변경 이력) · pm_order_alias(품명 기억)
//   기존 고객 PO 표(purchase_orders)는 읽기만 한다 — AXCELIS 진행 중 PO 를 들여올 때.
import { supabase } from './supabase'
import { fetchAll } from './paginate'
import { logActivity } from './activityLog'
import { divisionOf } from './axPoFile'
import { autoDeliverLegacy } from './legacyDeliver'
import { kst, kstYmd, ymdKST } from './utils'

// 여러 건을 20개씩 동시에 저장 — 하나라도 실패하면 멈춘다
async function pool(arr, fn, n = 20) {
  for (let i = 0; i < arr.length; i += n) {
    const res = await Promise.all(arr.slice(i, i + n).map(fn))
    const bad = res.find((r) => r?.error)
    if (bad) throw bad.error
  }
}

// 고객사 이름표는 orderCustomers.js 로 옮김 (v4.253.3 — 첫 화면 가볍게). 기존 import 를 위해 다시 내보낸다.
import { ORDER_CUSTOMERS } from './orderCustomers'
export { ORDER_CUSTOMERS }
export const isManualCust = (code) => !!ORDER_CUSTOMERS[code]?.manual
// 화면에 보일 고객사 이름 — 기타는 업체 이름
export const orderCustName = (o) => (o?.customer_code === 'ETC' ? (String(o.customer_name || '').trim() || '기타') : ORDER_CUSTOMERS[o?.customer_code]?.name || o?.customer_code || '')
// 같은 고객사로 묶는 열쇠 — 기타는 업체마다 따로 (특이사항 · 이카운트 거래처코드)
export const orderCustKey = (o) => (o?.customer_code === 'ETC' ? `ETC:${String(o.customer_name || '').trim()}` : o?.customer_code || '')
export const AX_CUSTOMER_ID = 'd7b268b4-1e8e-45f3-860b-4bd0e08ded77'

// 묶음 표기 — Edwards 품명의 「_PK2」 「PK10」 = 한 개 주문에 2개 · 10개 들어감 (수량 1 이어도 실제 2개). PK1 은 표시 안 함 (v4.90.0)
export function packOf(l) {
  const txt = [l?.raw_desc, l?.desc, l?.spec, l?.items?.name, l?.item?.name].filter(Boolean).join(' ')
  const m = txt.match(/(?:^|[^A-Za-z0-9])PK ?(\d{1,3})(?!\d)/i)
  const n = m ? +m[1] : 0
  return n > 1 ? n : null
}
export const normKey = (s) => String(s ?? '').toUpperCase().replace(/[^0-9A-Z가-힣]/g, '')
export const lineKey = (l) => `${l.line_no}/${l.del_line || '1'}`
const ITEM_COLS = 'id,std_code,name,js_code'
const REPLY_CLEAR = { reply: null, reply_date: null, reply_memo: null, replied_name: null, replied_at: null }
// 고객 변경 표시 (v4.312.1 교한) — 이미 회신한 줄의 납기가 당겨지거나 분할돼도 회신은 두고, 줄 메모 끝에 [⚠고객 변경 …] 을 붙여
//   「⚠ 특이사항」으로 알린다. 마지막 표시 하나만 남긴다 (또 바뀌면 바꿔 쓰고 → 확인한 것도 다시 나온다)
const CHG_RE = /\s*\[⚠고객 변경 ([^\]]*)\]/g
const mdOf = (d) => (d ? String(d).slice(5, 10).replace('-', '/') : '—')
const noteWithChg = (note, text) => `${String(note || '').replace(CHG_RE, '').trim()} [⚠고객 변경 ${text}]`.trim()
export const chgOf = (note) => { const all = [...String(note || '').matchAll(CHG_RE)]; return all.length ? all[all.length - 1][1] : null }
export const replyText = (l) => (l?.reply ? `${l.reply}${l.reply_date ? ` · ${l.reply_date}` : ''}` : null)

// 품명 · 사양 속 코드 모양 글자 (ECK114111028-03 · 790-0010-062)
const codeTokens = (s) => String(s || '').toUpperCase().match(/[A-Z]{2,}\d{5,}(?:-\d{2})?|\d{3}-\d{4}-\d{3}/g) || []
const stripPrefix = (c) => String(c).replace(/^(AX|ED|CS|VM)-/i, '')

// 한 줄의 포털 품번 후보 — 고객사 접두를 붙인다 (+ -Rev: CSK MCK03381 Rev 00 → CS-MCK03381-00)
export function candidatesOf(cust, l) {
  const codes = [...new Set([l.pn, ...codeTokens(`${l.desc || ''} ${l.spec || ''}`)].filter(Boolean).map((c) => stripPrefix(String(c).trim().toUpperCase())))]
  const make = (p) => codes.flatMap((c) => [p + c, ...(l.rev ? [`${p}${c}-${l.rev}`] : [])])
  // CSK 완제품은 이카운트에서 하이픈 없이 「CS + 품번」으로 들어와 있다 (SCS0195S-0L1-ON084 → CSSCS0195S0L1ON084, v4.93.2)
  const squash = cust === 'CSK' ? codes.map((c) => 'CS' + c.replace(/[^0-9A-Z]/g, '')) : []
  // 기타 업체는 AXCELIS · Edwards … 품목을 그대로 사 간다 → 모든 접두가 「자기 것」, ⚠ 다른 고객사 표시 없음 (v4.107.0)
  if (isManualCust(cust)) return { own: ['', ...Object.values(ORDER_CUSTOMERS).filter((v) => !v.manual).map((v) => v.prefix)].flatMap(make), other: [] }
  const own = [...make(ORDER_CUSTOMERS[cust]?.prefix || ''), ...squash]
  const other = Object.entries(ORDER_CUSTOMERS).filter(([k, v]) => k !== cust && !v.manual).flatMap(([, v]) => make(v.prefix))
  return { own, other }
}
export const aliasKeyOf = (l) => normKey(l.desc || l.spec || l.pn)

// 줄들 → 포털 품목 맞추기
//   반환 줄에 item({id,std_code,name,js_code}) · how(찾은 방법) · otherCust(다른 고객사 접두로만 찾음) 를 붙인다.
//   순서: 고객사 접두 품번 → 품명 기억(pm_order_alias) → 다른 고객사 접두(⚠ 표시)
export async function matchLines(cust, lines) {
  const cand = lines.map((l) => candidatesOf(cust, l))
  const all = [...new Set(cand.flatMap((c) => [...c.own, ...c.other]))]
  const byCode = new Map()
  for (let i = 0; i < all.length; i += 150) {
    const { data, error } = await supabase.from('items').select(ITEM_COLS).in('std_code', all.slice(i, i + 150))
    if (error) throw error
    ;(data || []).forEach((x) => byCode.set(x.std_code, x))
  }
  const keys = [...new Set(lines.map(aliasKeyOf).filter(Boolean))]
  const alias = new Map()
  if (keys.length) {
    const { data, error } = await supabase.from('pm_order_alias').select(`alias_key, items(${ITEM_COLS})`).eq('customer_code', cust).in('alias_key', keys)
    if (!error) (data || []).forEach((a) => { if (a.items) alias.set(a.alias_key, a.items) })
  }
  return lines.map((l, i) => {
    const own = cand[i].own.map((c) => byCode.get(c)).find(Boolean)
    if (own) return { ...l, item: own, how: own.std_code.endsWith(`-${l.rev}`) && l.rev ? '품번+Rev' : l.pn && normKey(own.std_code).endsWith(normKey(stripPrefix(l.pn))) ? '품번' : '품명 속 코드' }
    const al = alias.get(aliasKeyOf(l))
    if (al) return { ...l, item: al, how: '기억' }
    const other = cand[i].other.map((c) => byCode.get(c)).find(Boolean)
    if (other) return { ...l, item: other, how: '다른 고객사', otherCust: true }
    return { ...l, item: null, how: null }
  })
}

// ── 기존 PO 와 비교 ──────────────────────────────────────────
const FIELDS = [
  ['qty', 'qty', (v) => (v == null ? '' : String(+v))],
  ['due_date', 'due', (v) => v || ''],
  ['unit_price', 'price', (v) => (v == null ? '' : String(+v))],
  ['rev', 'rev', (v) => v || ''],
  ['item', 'item', (v) => v || ''],
]
// oldLines: DB 줄(item_id · items.std_code 포함) / newLines: 읽은 줄(item 포함)
//   반환 { changes:[{line_key, field, before_val, after_val}], added:[newLine], removed:[oldLine], same }
// 이전 줄 ↔ 새 줄 짝짓기 — 라인/분할 번호가 같으면 그 줄.
//   번호가 안 맞는 줄은 같은 품목(품번)끼리 순서대로 다시 짝짓는다.
//   엑셀 이관 PO 는 줄 번호를 순서대로 매겼으므로 발주서 번호와 다를 수 있다 (v4.88.1).
const idOf = (x) => x.item_id || x.item?.id || null
const pnOf = (x) => normKey(x.raw_pn ?? x.pn) || null
const sameItem = (a, b) => (!!idOf(a) && idOf(a) === idOf(b)) || (!!pnOf(a) && pnOf(a) === pnOf(b))
export function pairLines(oldLines, newLines) {
  const live = oldLines.filter((o) => !o.cancelled)
  const om = new Map(oldLines.map((o) => [lineKey(o), o]))
  const pair = new Map()            // 새 줄 index → 이전 줄
  const used = new Set()
  const known = (x) => !!(idOf(x) || pnOf(x))
  // ① 번호가 같고 품목도 같은(또는 어느 한쪽 품목을 모르는) 줄
  newLines.forEach((n, i) => { const o = om.get(lineKey(n)); if (o && !used.has(o) && (!known(o) || !known(n) || sameItem(o, n))) { pair.set(i, o); used.add(o) } })   // 한 발주서에 같은 번호가 두 번이면 앞 줄만 (v4.90.6)
  // ② 번호가 달라도 같은 품목
  newLines.forEach((n, i) => {
    if (pair.has(i)) return
    const o = live.find((x) => !used.has(x) && sameItem(x, n))
    if (o) { pair.set(i, o); used.add(o) }
  })
  // ③ 남은 것 중 번호가 같은 줄 — 같은 라인에서 품번이 바뀐 경우
  newLines.forEach((n, i) => { if (pair.has(i)) return; const o = om.get(lineKey(n)); if (o && !used.has(o)) { pair.set(i, o); used.add(o) } })
  return { pair, used }
}

// oldLines: DB 줄(item_id · items.std_code 포함) / newLines: 읽은 줄(item 포함)
//   반환 { changes:[{line_key, field, before_val, after_val}], added:[newLine], removed:[oldLine], same, pair }
export function diffOrder(oldLines, newLines) {
  const { pair, used } = pairLines(oldLines, newLines)
  const changes = [], added = [], removed = []
  newLines.forEach((n, i) => {
    const o = pair.get(i)
    if (!o) { added.push(n); return }
    FIELDS.forEach(([field, nk, f]) => {
      const before = field === 'item' ? (o.items?.std_code || o.raw_pn || '') : f(o[field])
      const after = field === 'item' ? (n.item?.std_code || n.pn || '') : f(n[nk])
      if (field === 'item' && (!n.item || !o.item_id)) return     // 품목을 못 찾은 쪽은 비교하지 않는다
      if (field === 'rev' && !before) return                       // 비어 있던 Rev 를 채우는 것은 변경이 아니다 (저장은 함)
      if (field === 'unit_price' && !before) return                // 비어 있던 단가를 채우는 것도 「빈 칸 채우기」 (v4.90.1)
      if (field !== 'item' && after === '') return                 // 새 발주서에서 못 읽은 칸은 「변경 없음」 — 기존 값을 지우지 않는다 (v4.90.6)
      if (before !== after) changes.push({ line_key: lineKey(n), field, before_val: before, after_val: after })
    })
    // 취소됐던 줄이 새 발주서에 다시 있음 → 되살림 (조용히 되살아나지 않게 변경으로 보인다)
    if (o.cancelled) changes.push({ line_key: lineKey(n), field: 'revive', before_val: '취소', after_val: '다시 발주서에 있음' })
  })
  // 새 발주서에서 빠진 줄 — 납품이 끝난 줄은 취소하지 않는다 (마감된 줄을 빼고 오는 변경본 대비, v4.90.6)
  const doneLine = (o) => +o.qty > 0 && (+o.delivered_qty || 0) >= +o.qty
  oldLines.forEach((o) => { if (!used.has(o) && !o.cancelled && !doneLine(o)) removed.push(o) })
  return { changes, added, removed, same: !changes.length && !added.length && !removed.length, pair }
}

// 빈 칸 채우기 (v4.90.1) — 이미 있는 PO 에 발주서 PDF 를 다시 올리면, 비어 있던 칸만 PDF 값으로 채운다.
//   엑셀 이관 · AX PO 파일로 들어온 PO 는 납품처 · 발주일 · Rev · 품명 · 품목 연결이 비어 있다.
//   값이 이미 있는 칸은 건드리지 않는다 (사람이 고친 값 보호). 바뀐 것(수량 · 납기 등)이 없어도 저장할 수 있다.
//   pair: diffOrder 의 짝 (새 줄 index → 이전 줄)
export function fillPlan(existing, po, newLines, pair) {
  const head = {}, labels = []
  if (po.ship_to && !existing.ship_to) { head.ship_to = po.ship_to; labels.push(`납품처 ${po.ship_to}`) }
  if (po.order_date && !existing.order_date) { head.order_date = po.order_date; labels.push('발주일') }
  if (po.ccn && !existing.ccn) { head.ccn = po.ccn; labels.push(`CCN ${po.ccn}`) }
  if (po.total != null && existing.total == null) { head.total = po.total; labels.push('발주 합계') }
  if (po.headNote && !String(existing.note || '').trim()) { head.note = po.headNote; labels.push('특이사항 메모') }      // v4.109.0
  const lines = [], cnt = { rev: 0, item: 0, price: 0, desc: 0, spec: 0, note: 0, renum: 0, etc: 0 }
  newLines.forEach((n, i) => {
    const o = pair?.get(i)
    if (!o) return
    const p = {}
    if (lineKey(o) !== lineKey(n)) { p.line_no = String(n.line_no); p.del_line = String(n.del_line || '1'); cnt.renum++ }
    if (!o.rev && n.rev) { p.rev = n.rev; cnt.rev++ }
    if (!o.item_id && n.item?.id) { p.item_id = n.item.id; cnt.item++ }
    if (o.unit_price == null && n.price != null) { p.unit_price = n.price; cnt.price++ }
    if (!o.raw_desc && n.desc) { p.raw_desc = n.desc; cnt.desc++ }
    if (!o.spec && n.spec) { p.spec = n.spec; cnt.spec++ }
    if (!o.note && n.note) { p.note = n.note; cnt.note++ }       // 적요 (v4.109.0)
    const before = Object.keys(p).length
    if (!o.raw_pn && n.pn) p.raw_pn = n.pn
    if (!o.unit && n.unit) p.unit = n.unit
    if (Object.keys(p).length > before && !before) cnt.etc++
    if (Object.keys(p).length) lines.push({ id: o.id, key: lineKey(o), patch: p })
  })
  ;[['item', '품목 연결'], ['rev', 'Rev'], ['price', '단가'], ['desc', '품명'], ['spec', '사양'], ['note', '적요'], ['renum', '줄 번호 맞춤']]
    .forEach(([k, l]) => { if (cnt[k]) labels.push(`${l} ${cnt[k]}`) })
  if (!labels.length && cnt.etc) labels.push(`품번 · 단위 ${cnt.etc}`)
  return { head, lines, labels, any: Object.keys(head).length > 0 || lines.length > 0 }
}

export async function loadOrderByNo(cust, poNo, custName) {
  let q = supabase.from('pm_order')
    .select(`*, pm_order_line(*, items(${ITEM_COLS}))`).eq('customer_code', cust).eq('po_no', poNo)
  // 기타는 업체마다 PO번호가 겹칠 수 있다 — 같은 업체 것만 (v4.107.0)
  if (isManualCust(cust)) q = q.eq('customer_name', String(custName || '').trim())
  const { data, error } = await q.maybeSingle()
  if (error && isManualCust(cust) && /customer_name/.test(error.message || '')) throw new Error('「기타」 고객사 칸이 아직 없습니다 — 수주대장_기타고객사_반영_261028.sql 을 먼저 실행하세요')
  if (error) throw error
  return data
}

// 재발행(수정) PO (v4.211.0) — 고객사가 PO 를 고쳐 다시 내면 번호 뒤에 「-1 · -2」가 붙는다 (예: 6001368102-1)
//   이 번호가 수주대장에 없고 앞 번호(6001368102 · …-1)가 있으면 「기존 PO 의 변경본」 후보로 알려 준다.
//   반환 { base_no, order } 또는 null — 가장 최근 번호부터 찾는다 (-2 면 -1 → 원번호 순)
export function reissueCandidates(poNo) {
  const m = String(poNo || '').trim().match(/^(.{5,}?)-(\d{1,2})$/)
  if (!m) return []
  const base = m[1], n = Number(m[2])
  const out = []
  for (let k = n - 1; k >= 1; k--) out.push(`${base}-${k}`)
  out.push(base)
  return out
}
export async function findReissueBase(cust, poNo, custName) {
  for (const no of reissueCandidates(poNo)) {
    const o = await loadOrderByNo(cust, no, custName)
    if (o && !o.cancelled) return { base_no: no, order: o }
  }
  return null
}
// 기존 PO 의 번호를 재발행 번호로 바꾸고 이력을 남긴다 (변경 반영 뒤에 부른다)
//   이관(엑셀 · PO 파일) PO 에 합칠 때 (v4.212.0)
//     · 바뀐 줄(수량 · 납기 · Rev · 품목 · 되살림 · 새 줄)만 다시 확인 — 이관 PO 는 원래 회신이 없으므로
//       바뀐 것이 있으면 이관 표시를 풀어 「미확인」에 잡히게 하고, 안 바뀐 줄은 「이관 — 재발행 변경 없음」 자동 회신
//     · 바뀐 것이 없으면 번호만 바꾸고 이관 그대로 (확인할 것 없음)
//   회신이 있던 줄은 saveOrder 가 이미 처리 — 바뀐 줄만 회신을 비우고(이력에 예전 회신) 안 바뀐 줄은 그대로
const RECHECK_FIELDS = new Set(['qty', 'due_date', 'rev', 'item', 'revive'])
export function reissueRecheckKeys(diff) {
  const keys = new Set()
  ;(diff?.changes || []).forEach((c) => { if (RECHECK_FIELDS.has(c.field)) keys.add(c.line_key) })
  ;(diff?.added || []).forEach((l) => keys.add(lineKey(l)))
  return keys
}
export async function renamePoNo(orderId, before, after, meName, opt = {}) {
  const { wasMigrated = false, diff = null } = opt
  const now = new Date().toISOString()
  const keys = reissueRecheckKeys(diff)
  const reopen = wasMigrated && keys.size > 0
  const patch = { po_no: after, updated_at: now, ...(reopen ? { migrated: false, registered_at: now, registered_name: meName || null } : {}) }
  const { error } = await supabase.from('pm_order').update(patch).eq('id', orderId)
  if (error) {
    if (error.code === '23505' || /duplicate|conflict/i.test(error.message || '')) throw new Error(`${after} 가 이미 수주대장에 있어 번호를 못 바꿨습니다 — 변경 내용은 ${before} 에 반영됐습니다`)
    throw error
  }
  let auto = 0
  if (reopen) {
    const { data: ls } = await supabase.from('pm_order_line').select('id,line_no,del_line,qty,delivered_qty,cancelled,reply').eq('order_id', orderId)
    const ids = (ls || []).filter((l) => !l.cancelled && !l.reply && !(+l.qty > 0 && (+l.delivered_qty || 0) >= +l.qty) && !keys.has(lineKey(l))).map((l) => l.id)
    for (let i = 0; i < ids.length; i += 200) {
      const { error: e2 } = await supabase.from('pm_order_line').update({ reply: '가능', reply_memo: '이관 PO — 재발행 변경 없음 (자동)', replied_name: '자동', replied_at: now, updated_at: now }).in('id', ids.slice(i, i + 200))
      if (e2) throw e2
    }
    auto = ids.length
  }
  const note = !wasMigrated ? '' : reopen ? ` · 바뀐 ${keys.size}줄만 다시 확인${auto ? ` · 안 바뀐 ${auto}줄 자동 회신` : ''}` : ' · 바뀐 줄 없음'
  await supabase.from('pm_order_change').insert({ order_id: orderId, line_key: null, field: 'po_no', before_val: before, after_val: `${after} (재발행${note})`, source: 'pdf', changed_name: meName || null })
  return { recheck: keys.size, auto }
}

// 등록할 때 이미 납품된 줄(「이미 납품」 체크 · AXCELIS 잔량 0)은 납품 · 판매입력 완료로 넣는다 — 할 일에 안 뜬다
const lineRow = (orderId, l) => {
  const q = Number(l.qty) || 0
  const delivered = l.deliveredAll ? q : Math.min(Number(l.delivered) || 0, q)
  return {
    order_id: orderId, line_no: String(l.line_no), del_line: String(l.del_line || '1'),
    item_id: l.item?.id || null, raw_pn: l.pn || null, raw_desc: l.desc || null, spec: l.spec || null, rev: l.rev || null,
    qty: Number(l.qty) || 0, unit: l.unit || null, unit_price: l.price ?? null, due_date: l.due || null,
    division: l.division || null, delivered_qty: delivered,
    delivered_at: delivered > 0 ? (l.delivered_at || null) : null,
    sales_done_at: q > 0 && delivered >= q ? new Date().toISOString() : null,
    note: l.note || null,
    ...(l.plnd ? { plnd_no: String(l.plnd) } : {}),
  }
}

// ── 발주 예정 (v4.90.0) ───────────────────────────────────────
//   CSK 는 실제 PO 전에 「발주 예정」(SAP 계획오더)을 먼저 준다 — Plnd order number · Prod order number 로 구분.
//   수주대장에는 고객사별 「발주 예정」 머리(pm_order.planned) 아래 줄로 둔다.
//   실제 발주서가 오면 발주서 글 속의 Plnd(또는 Prod) 번호로 그 줄을 찾아 새 PO 로 옮긴다 — 회신 · 비고 · 관리번호 유지.
export const mgmtNoOf = (l) => (String(l?.note || '').match(/관리번호 ([^ ·]+)/) || [])[1] || null
export const planLabel = (p) => [mgmtNoOf(p), p.plnd_no && `Plnd ${p.plnd_no}`, p.due_date && `납기 ${String(p.due_date).slice(5).replace('-', '/')}`].filter(Boolean).join(' · ')

export async function fetchPlanned(cust) {
  const { data: heads, error } = await supabase.from('pm_order').select('id,po_no').eq('customer_code', cust).eq('planned', true)
  if (error || !heads?.length) return []        // planned 칸이 아직 없으면(SQL 전) 조용히 건너뜀
  const ls = await fetchAll(() => supabase.from('pm_order_line').select(`*, items(${ITEM_COLS})`).in('order_id', heads.map((h) => h.id)).order('id'))
  return ls.filter((l) => !l.cancelled && (+l.delivered_qty || 0) < (+l.qty || 0))
}

// 발주서 줄 ↔ 발주 예정 줄 — 줄 아래 글에 그 줄의 Plnd · Prod 번호가 있으면 짝.
//   줄이 하나뿐인 발주서는 발주서 어디에 있어도 짝 (번호 위치를 모르는 양식 대비)
//   only: 이 조건에 맞는 줄만 연결 (이미 있는 PO 를 다시 올릴 때 = 새로 생긴 줄만, v4.90.6)
export function linkPlanned(po, lines, planned, only = null) {
  if (!planned?.length) return lines
  const used = new Set()
  const byNo = new Map()
  planned.forEach((p) => [p.plnd_no, p.prod_no].filter(Boolean).forEach((n) => byNo.set(String(n), p)))
  return lines.map((l) => {
    if (l.plan) { used.add(l.plan.id); return l }
    if (only && !only(l)) return l
    const refs = [...(l.refs || []), ...(lines.length === 1 ? po.refs || [] : [])]
    const p = refs.map((n) => byNo.get(String(n))).find((x) => x && !used.has(x.id))
    if (!p) return l
    used.add(p.id)
    return { ...l, plan: p, planHow: '자동', item: l.item || p.items || null, how: l.item ? l.how : (p.items ? '발주 예정' : l.how) }
  })
}

// 발주 예정 줄 → 실제 PO 줄로 옮기기. 납기가 당겨지거나 수량이 늘면 회신을 다시 받는다
async function movePlanned(orderId, poNo, n, meName, source) {
  const p = n.plan
  const now = new Date().toISOString()
  const patch = {
    order_id: orderId, line_no: String(n.line_no), del_line: String(n.del_line || '1'),
    qty: Number(n.qty) || 0, due_date: n.due || p.due_date || null, unit_price: n.price ?? p.unit_price ?? null,
    rev: n.rev || p.rev || null, item_id: n.item?.id || p.item_id || null,
    raw_pn: n.pn || p.raw_pn || null, raw_desc: n.desc || p.raw_desc || null, spec: n.spec || p.spec || null,
    cancelled: false, updated_at: now,
  }
  const reset = p.reply && ((+patch.qty > +p.qty) || (patch.due_date && p.due_date && patch.due_date < p.due_date))
  if (reset) Object.assign(patch, REPLY_CLEAR)
  // 지금도 발주 예정 머리 아래에 있을 때만 옮긴다 — 같은 Plnd 를 가진 다른 발주서가 먼저 가져갔거나
  //   다른 사람이 먼저 옮긴 줄을 또 옮기지 않게 (v4.90.6). 못 옮기면 새 줄로 넣는다.
  const { data: moved, error } = await supabase.from('pm_order_line').update(patch).eq('id', p.id).eq('order_id', p.order_id).select('id')
  if (error) throw error
  if (!moved || !moved.length) {
    const { error: e3 } = await supabase.from('pm_order_line').insert(lineRow(orderId, { ...n, plan: null }))
    if (e3) throw e3
    await supabase.from('pm_order_change').insert({ order_id: orderId, line_key: lineKey(n), field: 'line_add', before_val: null, after_val: `${n.item?.std_code || n.pn || ''} ×${n.qty} (발주 예정 ${planLabel({ ...p, due_date: null })} 은 이미 다른 PO 로 옮겨짐)`, source, changed_name: meName || null })
    return 0
  }
  const from = planLabel({ ...p, due_date: null }) || '발주 예정'
  const logs = [
    { order_id: orderId, line_key: lineKey(n), field: 'plan_link', before_val: from, after_val: `PO ${poNo} 발주 확정`, source, changed_name: meName || null },
    { order_id: p.order_id, line_key: lineKey(p), field: 'plan_link', before_val: from, after_val: `PO ${poNo} / ${lineKey(n)} 로 옮김`, source, changed_name: meName || null },
  ]
  if (+p.qty !== +patch.qty) logs.push({ order_id: orderId, line_key: lineKey(n), field: 'qty', before_val: String(p.qty), after_val: String(patch.qty), source, changed_name: meName || null })
  if ((p.due_date || '') !== (patch.due_date || '')) logs.push({ order_id: orderId, line_key: lineKey(n), field: 'due_date', before_val: p.due_date, after_val: patch.due_date, source, changed_name: meName || null })
  if (reset) logs.push({ order_id: orderId, line_key: lineKey(n), field: 'reply_reset', before_val: replyText(p), after_val: '납기 당겨짐 · 수량 증가로 재회신 필요', source, changed_name: meName || null })
  const { error: e2 } = await supabase.from('pm_order_change').insert(logs)
  if (e2) throw e2
  return 1
}

// 새 PO 등록 · 같은 PO 다시 올림(변경 반영)
//   po: parsePO 결과(+ customer 확정) / lines: matchLines 결과(+ deliveredAll · pickedByHand)
//   existing: loadOrderByNo 결과(없으면 null)
export async function saveOrder({ po, lines, existing, fileName, migrated, meName, source = 'pdf' }) {
  const cust = po.customer
  if (!cust || !po.po_no) throw new Error('고객사 · PO번호가 없습니다')
  // 고른 품목 기억 (품번 없는 줄 · 직접 고른 줄)
  const alias = lines.filter((l) => l.pickedByHand && l.item?.id && aliasKeyOf(l)).map((l) => ({ customer_code: cust, alias_key: aliasKeyOf(l), item_id: l.item.id }))
  if (alias.length) {
    const { error } = await supabase.from('pm_order_alias').upsert(alias, { onConflict: 'customer_code,alias_key' })
    if (error) throw error
  }
  if (!existing) {
    const head = {
      customer_code: cust, po_no: po.po_no, order_date: po.order_date || null, currency: po.currency || 'KRW', ccn: po.ccn || null,
      total: po.total ?? null, source, file_name: fileName || null, migrated: !!migrated, registered_name: meName || null,
      ...(po.ship_to ? { ship_to: po.ship_to } : {}),
      ...(po.project ? { memo: [po.project, po.remark].filter(Boolean).join(' / ') } : {}),   // Edwards 발주서 프로젝트 줄 (v4.102.0)
      ...(String(po.headNote || '').trim() ? { note: String(po.headNote).trim() } : {}),         // 특이사항 메모 — 참고 사항 · 사용처 · 직접 적은 것 (v4.109.0)
      ...(po.extra || {}),          // 직접 등록 — 구분(kind) · 명세서번호 · 받은 경로 등 (v4.94.0)
    }
    let { data: o, error } = await supabase.from('pm_order').insert(head).select('id').single()
    // 납품처 칸을 만드는 SQL 을 아직 안 돌렸으면 납품처 없이 등록
    if (error && /ship_to/.test(error.message || '') && head.ship_to) {
      delete head.ship_to;
      ({ data: o, error } = await supabase.from('pm_order').insert(head).select('id').single())
    }
    if (error && po.extra?.customer_name && /customer_name|customer_code_check/.test(error.message || '')) throw new Error('「기타」 고객사 칸이 아직 없습니다 — 수주대장_기타고객사_반영_261028.sql 을 먼저 실행하세요')
    if (error && head.note && /'note'|"note"| note /.test(error.message || '')) throw new Error(NOTE_SQL_HINT)
    if (error && po.extra && /kind|slip_no|req_channel|req_person|po_due/.test(error.message || '')) throw new Error('구분 · 명세서번호 칸이 아직 없습니다 — 수주대장_직접등록_반영_261023.sql 을 먼저 실행하세요')
    if (error) {
      if (error.code === '23505' || /duplicate|conflict/i.test(error.message || '')) throw new Error(`${po.po_no} 는 이미 수주대장에 있습니다 — 파일을 다시 올려 비교하세요`)
      throw error
    }
    const rows = lines.filter((l) => !l.plan).map((l) => lineRow(o.id, l))
    for (let i = 0; i < rows.length; i += 500) {
      const { error: e2 } = await supabase.from('pm_order_line').insert(rows.slice(i, i + 500))
      if (e2) { await supabase.from('pm_order').delete().eq('id', o.id); throw e2 }   // 반쪽 등록 방지
    }
    let linked = 0
    for (const n of lines.filter((l) => l.plan)) linked += await movePlanned(o.id, po.po_no, n, meName, source)
    logActivity('create', 'pm_order', po.po_no, `${SOURCE_LABEL[source] || source} 등록 · 품목 ${lines.length}${linked ? ` · 발주 예정 ${linked}건 확정` : ''}`, null, orderCustName({ customer_code: cust, customer_name: po.extra?.customer_name }))
    return { id: o.id, created: true, lines: lines.length, linked }
  }
  // 같은 PO — 바뀐 줄만 고치고 이력 남김
  const d = diffOrder(existing.pm_order_line || [], lines)
  const fp = fillPlan(existing, po, lines, d.pair)
  const fillBy = new Map(fp.lines.map((x) => [x.id, x.patch]))
  const now = new Date().toISOString()
  const resetLogs = []
  const upd = []                 // [{ o, n, patch }]
  for (const [i, n] of lines.entries()) {
    const o = d.pair.get(i)
    if (!o) continue
    const patch = { ...(fillBy.get(o.id) || {}) }
    // 번호가 달랐던 줄(엑셀 이관 등)은 발주서 번호로 맞춘다
    if (lineKey(o) !== lineKey(n)) { patch.line_no = String(n.line_no); patch.del_line = String(n.del_line || '1') }
    // 새 발주서에서 못 읽은 칸(비어 있음)은 기존 값을 그대로 둔다 (v4.90.6)
    if (n.qty != null && n.qty !== '' && +o.qty !== +n.qty) {
      patch.qty = Number(n.qty) || 0
      if ((+o.delivered_qty || 0) > patch.qty) patch.delivered_qty = patch.qty   // 납품 수량이 수량을 넘지 않게
    }
    if (n.due && (o.due_date || '') !== n.due) patch.due_date = n.due
    if (n.price != null && n.price !== '' && (o.unit_price == null ? '' : +o.unit_price) !== +n.price) patch.unit_price = n.price
    if (n.rev && (o.rev || '') !== n.rev) patch.rev = n.rev
    if (n.item?.id && n.item.id !== o.item_id) patch.item_id = n.item.id
    if (o.cancelled) patch.cancelled = false
    // 납기 · 수량 · Rev · 품목이 바뀐 줄 · 취소됐다 되살아난 줄은 회신을 다시 받는다 (단가만 바뀐 것은 그대로)
    if (o.reply && ('qty' in patch || 'due_date' in patch || ('item_id' in patch && o.item_id) || ('rev' in patch && o.rev) || o.cancelled)) {
      Object.assign(patch, REPLY_CLEAR)
      resetLogs.push({ line_key: lineKey(n), field: 'reply_reset', before_val: replyText(o), after_val: '변경으로 재회신 필요' })
    }
    if (Object.keys(patch).length) upd.push({ o, n, patch })
  }
  const addNew = d.added.filter((l) => !l.plan)
  const hist = [
    ...d.changes.map((c) => ({ ...c })),
    ...addNew.map((l) => ({ line_key: lineKey(l), field: 'line_add', before_val: null, after_val: `${l.item?.std_code || l.pn || l.desc || ''} ×${l.qty}` })),
    ...d.removed.map((o) => ({ line_key: lineKey(o), field: 'line_del', before_val: `${o.items?.std_code || o.raw_pn || o.raw_desc || ''} ×${o.qty}`, after_val: null })),
    ...resetLogs,
  ].map((h) => ({ ...h, order_id: existing.id, source, changed_name: meName || null }))
  if (fp.any) hist.push({ line_key: null, field: 'fill', before_val: null, after_val: fp.labels.join(' · '), order_id: existing.id, source, changed_name: meName || null })
  // 이력을 먼저 남긴다 — 중간에 끊겨도 「무엇을 바꾸려 했는지」는 남고, 같은 파일을 다시 올리면 남은 것만 다시 반영된다 (v4.90.6)
  if (hist.length) {
    const { error } = await supabase.from('pm_order_change').insert(hist)
    if (error) throw error
  }
  // 줄 번호 바꾸기 — 번호를 맞바꾸거나(1↔2) 빠진 줄 · 취소 줄이 그 번호를 쥐고 있으면 unique(PO·라인·분할)에 걸린다.
  //   ① 번호를 바꿀 줄은 임시 번호로 비켜 두고 ② 짝 없는 줄이 쓸 번호를 쥐고 있으면 옆으로 비킨 뒤 ③ 제 번호로 (v4.90.6)
  const renum = upd.filter((u) => 'line_no' in u.patch)
  const targets = new Set([...renum.map((u) => lineKey(u.n)), ...d.added.map((l) => lineKey(l))])
  const pairedIds = new Set([...d.pair.values()].map((o) => o.id))
  const blockers = (existing.pm_order_line || []).filter((o) => !pairedIds.has(o.id) && targets.has(lineKey(o)))
  await pool(renum, (u) => supabase.from('pm_order_line').update({ line_no: `~${u.o.id}` }).eq('id', u.o.id))
  await pool(blockers, (o) => supabase.from('pm_order_line').update({ line_no: `${o.line_no}~${String(o.id).slice(0, 6)}`, updated_at: now }).eq('id', o.id))
  await pool(upd, (u) => supabase.from('pm_order_line').update({ ...u.patch, updated_at: now }).eq('id', u.o.id))
  if (addNew.length) {
    const { error } = await supabase.from('pm_order_line').insert(addNew.map((l) => lineRow(existing.id, l)))
    if (error) throw error
  }
  let linked = 0
  for (const n of d.added.filter((l) => l.plan)) linked += await movePlanned(existing.id, po.po_no, n, meName, source)
  if (d.removed.length) {   // 지우지 않고 취소 표시 — 이력은 남긴다
    const { error } = await supabase.from('pm_order_line').update({ cancelled: true, updated_at: now }).in('id', d.removed.map((o) => o.id))
    if (error) throw error
  }
  const head = { updated_at: now, file_name: fileName || existing.file_name, total: po.total ?? existing.total, ...fp.head }
  // 납품처가 이미 있으면 그대로 둔다 — 구매자재가 고친 값일 수 있음 (빈 칸만 채움)
  let { error } = await supabase.from('pm_order').update(head).eq('id', existing.id)
  if (error && /ship_to/.test(error.message || '') && head.ship_to) { delete head.ship_to; ({ error } = await supabase.from('pm_order').update(head).eq('id', existing.id)) }
  if (error && head.note && /'note'|"note"| note /.test(error.message || '')) throw new Error(NOTE_SQL_HINT)
  if (error) throw error
  const nChanged = d.changes.length + d.added.length + d.removed.length + linked
  logActivity('update', 'pm_order', po.po_no, [nChanged ? `발주서 변경 ${nChanged}건 반영` : '', resetLogs.length ? `재회신 ${resetLogs.length}` : '', fp.any ? `빈 칸 채움: ${fp.labels.join(' · ')}` : ''].filter(Boolean).join(' · ') || '같은 발주서 다시 올림', null, ORDER_CUSTOMERS[cust]?.name)
  return { id: existing.id, created: false, changed: nChanged, resets: resetLogs.length, linked, fills: fp.labels, diff: d }
}

// ── AXCELIS PO 엑셀 반영 (PO 관리 엑셀 → 수주대장) ─────────────────
//   AXCELIS 는 납기 변경이 잦은데 발주서(PDF)가 새로 오지 않는다 — 바뀐 납기는 PO 엑셀로만 온다.
//   v4.90.5 — 「고객사 PO」 표를 거치지 않고, 수주대장에서 PO 엑셀(Current Data + Received 시트)을 바로 올려 맞춘다.
//     · 수주대장에 있는 AX PO → 같은 라인/분할의 납기 · 수량 · Rev · 단가 차이를 고치고 변경 이력을 남긴다
//                             Received 가 납품 완료면 납품 완료로, 발주 취소면 취소로. 엑셀에만 있는 줄은 추가.
//     · 수주대장에 없는 AX PO → PO 째로 들여온다 (납품 줄은 납품 · 판매입력 완료로) · 하네스 · 구매품 PO 포함
//     · 엑셀 어디에도 없는 수주대장 진행 중 줄은 바꾸지 않고 「확인 필요」로 알려만 준다
//   납기가 당겨지거나 수량이 늘면 구매자재 회신을 다시 받는다. 납기가 밀린 것은 기록만.
const keyOfPo = (r) => `${String(r.order_line || '1')}/${String(r.del_line || '1')}`
const numEq = (a, b) => (a == null || a === '' ? null : +a) === (b == null || b === '' ? null : +b)

// PO 엑셀(parseAxPoWorkbook 결과) → 비교용 줄 모양 + 포털 품목 연결 (v4.90.5)
//   예전엔 「고객사 PO」 표(purchase_orders)를 읽었다 — 이제는 수주대장에서 올린 PO 엑셀을 바로 읽는다
async function axRowsOfFile(fileRows) {
  const codes = [...new Set(fileRows.map((r) => `AX-${r.pn}`))]
  const byCode = new Map()
  for (let i = 0; i < codes.length; i += 150) {
    const { data, error } = await supabase.from('items').select(ITEM_COLS).in('std_code', codes.slice(i, i + 150))
    if (error) throw error
    ;(data || []).forEach((x) => byCode.set(x.std_code, x))
  }
  return fileRows.map((r, i) => {
    const it = byCode.get(`AX-${r.pn}`) || null
    return {
      id: `f${i}`, po_number: r.po_number, order_line: r.order_line || '1', del_line: r.del_line || '1',
      item_id: it?.id || null, items: it ? { std_code: it.std_code, name: it.name } : null, raw_pn: r.pn, raw_desc: r.desc || null,
      item_rev: r.item_rev || null, item_brev: r.item_brev || null, qty_ordered: r.qty, unit_price: r.unit_price, promise_date: r.promise_date, order_date: r.order_date || null,
      division: divisionOf(r.pn), status: r.status, ccn: r.ccn || null,
      issued_at: r.status === '완료' ? r.promise_date : null, fromRcv: r.src === 'rcv',
    }
  })
}

// fileRows: parseAxPoWorkbook(...).rows
// rcvDone: parseAxPoWorkbook(...).rcvDone — Received 납품 완료 수량 (없으면 3rd party 납품은 맞추지 않음)
// tpRows: parseAxPoWorkbook(...).tp — 「3rd party」 시트 줄 (없으면 3rd party 새 PO 는 들이지 않음, v4.302.0)
export async function axSyncPreview(fileRows, rcvDone = null, tpRows = null) {
  if (!fileRows?.length) throw new Error('PO 엑셀에서 읽은 줄이 없습니다')
  const rows = await axRowsOfFile(fileRows)
  const brevReady = await brevColReady()   // BREV 칸(SQL 전이면 없음) — 없으면 BREV 는 건너뛴다
  const heads = await fetchAll(() => supabase.from('pm_order').select('id,po_no,order_date').eq('customer_code', 'AX').order('id'))
  // 3rd party (동신 · 동원파츠 …) PO 는 수주대장에서 「기타」 업체 — AXCELIS 로 다시 들이지 않는다 (v4.111.0)
  //   ① 기타로 등록된 PO 번호 ② 고객사 PO 의 3rd party 줄 PO 번호 — 이 엑셀에 섞여 있어도 건너뛴다
  const skipNos = new Set()
  let etcHeads = []
  try {
    const etc = await fetchAll(() => supabase.from('pm_order').select('id,po_no,customer_name,cancelled,planned').eq('customer_code', 'ETC').order('id'))
    etcHeads = etc
    etc.forEach((o) => skipNos.add(o.po_no))
    const tp = await fetchAll(() => supabase.from('purchase_orders').select('id,po_number').eq('order_type', 'customer_po').not('third_party', 'is', null).order('id'))
    tp.forEach((r) => r.po_number && skipNos.add(r.po_number))
  } catch { /* 3rd party 칸이 없는 옛 DB — 건너뛸 것 없음 */ }
  const hids = heads.map((h) => h.id)
  const lines = []
  for (let i = 0; i < hids.length; i += 200) {
    const part = await fetchAll(() => supabase.from('pm_order_line').select('*').in('order_id', hids.slice(i, i + 200)).order('id'))
    lines.push(...part)
  }
  const linesBy = new Map()
  lines.forEach((l) => { if (!linesBy.has(l.order_id)) linesBy.set(l.order_id, []); linesBy.get(l.order_id).push(l) })
  const byPo = new Map()
  rows.forEach((r) => { if (!r.po_number) return; if (!byPo.has(r.po_number)) byPo.set(r.po_number, []); byPo.get(r.po_number).push(r) })
  const headByNo = new Map(heads.map((h) => [h.po_no, h]))

  const newPos = [], upd = [], add = [], headFill = []; const hist = []; let resets = 0, kept = 0, skippedTp = 0
  const chgDay = mdOf(kstYmd(new Date()))
  for (const [po_no, ls] of byPo) {
    if (skipNos.has(po_no) && !headByNo.has(po_no)) { skippedTp++; continue }
    const h = headByNo.get(po_no)
    if (!h) {
      if (ls.some((l) => l.status !== '취소')) newPos.push({ po_no, lines: ls, live: ls.some((l) => l.status === '진행중') })
      continue
    }
    // 발주일이 빈 PO (엑셀 이관 · 예전 업로드) — 엑셀 「Date Placed」 로 채운다. 이미 있는 값은 그대로 (v4.215.0)
    const od = ls.map((l) => l.order_date).filter(Boolean).sort()[0]
    if (od && !h.order_date) { headFill.push({ id: h.id, po_no, order_date: od }); hist.push({ po_no, order_id: h.id, line_key: null, field: 'fill', before_val: null, after_val: `발주일 ${od}` }) }
    const mine = new Map((linesBy.get(h.id) || []).map((l) => [`${l.line_no}/${l.del_line}`, l]))
    for (const r of ls) {
      const k = keyOfPo(r)
      const m = mine.get(k)
      if (!m) {
        if (r.status === '취소') continue
        // 분할로 새로 생긴 줄 — 같은 라인의 다른 분할에 우리 회신 「가능」이 있으면 물려받고 특이사항으로 알린다 (v4.312.1 교한)
        //   예전엔 회신 없이 들어와 「미확인」에 떴다 (48376KF 11/2 · 11/3). 회신이 없거나 가능이 아니면 예전처럼 회신을 받는다
        const ln = k.slice(0, k.indexOf('/'))
        const sib = [...mine.values()].find((x) => String(x.line_no) === ln && !x.cancelled && x.reply === '가능')
        const inherit = sib ? {
          reply: sib.reply, reply_date: null, replied_name: sib.replied_name || null, replied_at: sib.replied_at || null,
          reply_memo: `${sib.reply_memo ? sib.reply_memo + ' · ' : ''}분할 — ${sib.line_no}/${sib.del_line} 회신 물려받음`,
          note: noteWithChg(null, `${chgDay} 분할 — ${sib.line_no}/${sib.del_line} 에서 나뉨 ×${r.qty_ordered}`),
        } : null
        const hl = { po_no, order_id: h.id, line_key: k, field: 'line_add', before_val: null, after_val: `${r.items?.std_code || ''} ×${r.qty_ordered}${sib ? ` (분할 — ${sib.line_no}/${sib.del_line} 회신 물려받음)` : ''}` }
        add.push({ order_id: h.id, po_no, r, inherit, sibId: sib?.id || null, hl })
        hist.push(hl)
        if (sib) kept++
        continue
      }
      const patch = {}
      const log = (field, before, after) => hist.push({ po_no, order_id: h.id, line_key: k, field, before_val: before == null ? null : String(before), after_val: after == null ? null : String(after) })
      let reset = false, pulled = false
      // 같은 번호인데 품목이 다름 → 품목 변경으로 기록하고 회신을 다시 받는다 (조용히 덮어쓰지 않게, v4.90.6)
      if (r.item_id && m.item_id && r.item_id !== m.item_id) { patch.item_id = r.item_id; log('item', m.raw_pn || m.item_id, r.items?.std_code || r.raw_pn); reset = true }
      if ((m.due_date || '') !== (r.promise_date || '')) {
        patch.due_date = r.promise_date || null; log('due_date', m.due_date, r.promise_date)
        if (r.promise_date && m.due_date && r.promise_date < m.due_date) pulled = true   // 당겨짐
      }
      if (!numEq(m.qty, r.qty_ordered)) { patch.qty = Number(r.qty_ordered) || 0; log('qty', m.qty, r.qty_ordered); if (+r.qty_ordered > +m.qty) reset = true }
      // 품목이 바뀌거나 수량이 늘면 회신을 다시 받는다. 납기만 당겨진 줄은 이미 회신했으니 회신은 두고 특이사항으로 알린다 (v4.312.1 교한)
      if (reset && m.reply) {
        Object.assign(patch, REPLY_CLEAR); log('reply_reset', replyText(m), '품목 변경 · 수량 증가로 재회신 필요'); resets++
        if (chgOf(m.note)) patch.note = String(m.note).replace(CHG_RE, '').trim() || null   // 회신을 다시 받으니 예전 「회신 유지」 표시는 지운다
      } else if (pulled && m.reply && r.status === '진행중' && !m.cancelled) {
        patch.note = noteWithChg(m.note, `${chgDay} 납기 ${mdOf(m.due_date)}→${mdOf(r.promise_date)}`)
        log('reply_keep', replyText(m), `납기 당겨짐 — 회신 유지 · 특이사항`); kept++
      }
      if ((m.rev || '') !== (r.item_rev || '') && r.item_rev) { patch.rev = r.item_rev; log('rev', m.rev, r.item_rev) }
      if (brevReady && r.item_brev && (m.brev || '') !== r.item_brev) { patch.brev = r.item_brev; log('brev', m.brev, r.item_brev) }
      if (r.unit_price != null && !numEq(m.unit_price, r.unit_price)) { patch.unit_price = r.unit_price; log('unit_price', m.unit_price, r.unit_price) }
      if (r.item_id && m.item_id !== r.item_id && !m.item_id) patch.item_id = r.item_id
      if (r.division && !m.division) patch.division = r.division
      const q = Number(patch.qty ?? m.qty) || 0
      if (r.status === '완료' && (+m.delivered_qty || 0) < q) { patch.delivered_qty = q; patch.delivered_at = kstYmd(r.issued_at) || null; log('delivered', m.delivered_qty, q) }
      // 수량이 줄어 납품 수량이 더 커진 줄 (예: 4개 중 1개가 다른 분할로 빠짐) → 납품 수량을 수량에 맞춘다 (v4.90.6)
      if ((+m.delivered_qty || 0) > q && !('delivered_qty' in patch)) { patch.delivered_qty = q; log('delivered', m.delivered_qty, q) }
      if (r.status === '취소' && !m.cancelled) { patch.cancelled = true; log('line_del', `${r.items?.std_code || ''} ×${m.qty}`, '고객사 취소') }
      if (Object.keys(patch).length) upd.push({ id: m.id, order_id: h.id, po_no, key: k, patch })
    }
  }
  // 물려줄 줄이 이번 반영에서 회신이 지워지거나(품목 변경 · 수량 증가) 취소되면 분할 줄도 물려받지 않는다
  const cleared = new Set(upd.filter((u) => ('reply' in u.patch && u.patch.reply === null) || u.patch.cancelled === true).map((u) => u.id))
  for (const a of add) if (a.inherit && cleared.has(a.sibId)) { a.inherit = null; a.hl.after_val = a.hl.after_val.replace(/ \(분할 — .*\)$/, ''); kept-- }
  newPos.sort((a, b) => a.po_no.localeCompare(b.po_no))
  // 3rd party (동신 · 동원파츠 …) — 납품되면 엑셀에서 「3rd party」 시트 → Received 로 옮겨진다.
  //   수주대장 「기타」 업체 줄도 같이 납품 처리 (v4.257.0 — 예전엔 건너뛰기만 해서 고객사 PO 만 완료되고 수주대장 · 생산관리는 납품 대기로 남았다)
  //   납품만 맞춘다 — 납기 · 수량 · 단가는 건드리지 않는다. PO · 라인 · 분할 · 품번이 다 같을 때만
  const tpPos = new Set(); let tpDelivered = 0
  if (rcvDone?.size) {
    const noCnt = new Map()
    const rcvPos = new Set([...rcvDone.keys()].map((k) => k.slice(0, k.indexOf('|'))))
    etcHeads.forEach((o) => noCnt.set(o.po_no, (noCnt.get(o.po_no) || 0) + 1))
    const targets = etcHeads.filter((o) => !o.cancelled && !o.planned && noCnt.get(o.po_no) === 1 && !headByNo.has(o.po_no) && rcvPos.has(o.po_no))
    const today = kstYmd(new Date())
    const pnOf = (v) => String(v || '').trim().toUpperCase().replace(/^AX-/, '')
    for (let i = 0; i < targets.length; i += 200) {
      const part = targets.slice(i, i + 200)
      const ls = await fetchAll(() => supabase.from('pm_order_line').select('id,order_id,line_no,del_line,raw_pn,qty,delivered_qty,cancelled,items(std_code)').in('order_id', part.map((o) => o.id)).order('id'))
      for (const o of part) {
        for (const m of ls) {
          if (m.order_id !== o.id || m.cancelled) continue
          const key = `${m.line_no}/${m.del_line}`
          let r = null
          for (const pn of new Set([pnOf(m.items?.std_code), pnOf(m.raw_pn)])) r = r || (pn && rcvDone.get(`${o.po_no}|${m.line_no}|${m.del_line}|${pn}`)) || null
          if (!r) continue
          const q = +m.qty || 0, was = +m.delivered_qty || 0, now = Math.min(q, r.qty)
          if (!(now > was)) continue
          const day = kstYmd(r.date) || today
          upd.push({ tp: true, id: m.id, order_id: o.id, po_no: o.po_no, key, patch: { delivered_qty: now, delivered_at: day > today ? today : day } })
          hist.push({ po_no: o.po_no, order_id: o.id, line_key: key, field: 'delivered', before_val: String(was), after_val: String(now) })
          tpPos.add(o.po_no); tpDelivered++
        }
      }
    }
  }
  // 3rd party 시트 → 수주대장 「기타 · 업체」 PO (v4.302.0 — 2026-12-04 교한)
  //   예전엔 사람이 수주 입력으로만 넣어서 새 PO(특히 내년 납기)가 수주대장에 안 생겼다 — 가져올 때 같이 들인다
  //   · 수주대장에 없는 PO : 진행 중 줄이 하나라도 있을 때만 새로 등록 (다 끝난 옛 PO 는 들이지 않는다)
  //   · 이미 「기타」로 있는 PO : 없는 진행 중 줄만 더한다 — 있는 줄의 납기 · 수량 · 단가는 건드리지 않는다
  //   · AXCELIS 로 있는 PO · 같은 번호의 「기타」가 둘 이상인데 업체 이름으로 못 가르는 PO 는 건드리지 않는다
  const tpNew = [], tpAdd = []; let tpAmbig = 0, tpDup = 0
  if (tpRows?.length) {
    const nm = (v) => String(v || '').replace(/\(주\)|주식회사|\s/g, '').toLowerCase()
    const tl = await axRowsOfFile(tpRows.map((r) => ({
      pn: r.pn, po_number: r.po_number, order_line: r.order_line, del_line: r.del_line, desc: r.name, item_rev: r.item_rev,
      qty: r.qty, unit_price: r.unit_price || null, promise_date: r.promise_date, src: 'tp',
      status: r.state === 'done' ? '완료' : r.state === 'cancel' ? '취소' : '진행중',
    })))
    const groups = new Map()
    tl.forEach((l, i) => {
      const name = String(tpRows[i].third_party || '').trim()
      const g = `${nm(name)}|${l.po_number}`
      if (!groups.has(g)) groups.set(g, { name, po_no: l.po_number, lines: [] })
      const ls = groups.get(g).lines
      if (ls.some((x) => keyOfPo(x) === keyOfPo(l))) { tpDup++; return }   // 라인 · 분할이 빈 줄이 같은 PO 에 둘 — 앞 줄만
      ls.push(l)
    })
    const etcLive = etcHeads.filter((o) => !o.cancelled && !o.planned)
    const namesOfNo = new Map()   // 같은 PO 번호가 시트에서 업체 둘 이상으로 나오면 어느 쪽인지 모른다 → 건드리지 않음
    for (const g of groups.values()) namesOfNo.set(g.po_no, (namesOfNo.get(g.po_no) || 0) + 1)
    const hit = []   // [그룹, 기존 「기타」 PO]
    for (const g of groups.values()) {
      // AXCELIS 로 이미 있거나 · 이번 엑셀 Current Data / Received 에서 AXCELIS 쪽이 새로 들일 PO 는 AXCELIS 가 맡는다 (같은 PO 가 두 번 생기지 않게)
      //   v4.303.1 — Current Data 에 섞여 있어도 3rd party 라 AXCELIS 쪽이 건너뛰는 PO(skipNos)는 여기서 받는다 (전엔 양쪽 다 건너뛰어 빠졌다)
      if (headByNo.has(g.po_no) || (byPo.has(g.po_no) && !skipNos.has(g.po_no))) continue
      if (namesOfNo.get(g.po_no) > 1) { tpAmbig++; continue }
      const all = etcHeads.filter((o) => o.po_no === g.po_no)
      const same = etcLive.filter((o) => o.po_no === g.po_no)
      const byName = same.filter((o) => nm(o.customer_name) === nm(g.name))
      if (byName.length === 1) { hit.push([g, byName[0]]); continue }
      if (all.length) { if (byName.length > 1 || same.length) tpAmbig++; continue }   // 다른 업체 이름 · 여럿 · 취소 · 예정으로 있는 PO — 다시 만들지도 붙이지도 않는다
      // 새 PO — 진행 중 줄만 넣는다 (발송 완료 · 납품 완료 줄은 지난 일이라 넣지 않는다 — 앞당긴 납품일 · 판매입력 완료가 잘못 찍히지 않게)
      const open = g.lines.filter((l) => l.status === '진행중')
      if (open.length) tpNew.push({ ...g, lines: open })
    }
    for (let i = 0; i < hit.length; i += 200) {
      const part = hit.slice(i, i + 200)
      const ls = await fetchAll(() => supabase.from('pm_order_line').select('id,order_id,line_no,del_line').in('order_id', part.map(([, h]) => h.id)).order('id'))
      for (const [g, h] of part) {
        const have = new Set(ls.filter((m) => m.order_id === h.id).map((m) => `${m.line_no}/${m.del_line}`))
        for (const r of g.lines) {
          if (r.status !== '진행중' || have.has(keyOfPo(r))) continue
          tpAdd.push({ order_id: h.id, po_no: g.po_no, r })
          hist.push({ po_no: g.po_no, order_id: h.id, line_key: keyOfPo(r), field: 'line_add', before_val: null, after_val: `${r.items?.std_code || r.raw_pn || ''} ×${r.qty_ordered} (3rd party ${g.name})` })
        }
      }
    }
    tpNew.sort((a, b) => a.po_no.localeCompare(b.po_no))
  }
  // PO 엑셀 어디에도(진행 중 · 올해 Received) 없는 수주대장 진행 중 줄 — 바꾸지 않고 알려만 준다
  const fileKeys = new Set(rows.map((r) => `${r.po_number}|${keyOfPo(r)}`))
  const noByHead = new Map(heads.map((h) => [h.id, h.po_no]))
  const missing = lines.filter((l) => !l.cancelled && (+l.delivered_qty || 0) < (+l.qty || 0) && !fileKeys.has(`${noByHead.get(l.order_id)}|${l.line_no}/${l.del_line}`))
    .map((l) => ({ po_no: noByHead.get(l.order_id), key: `${l.line_no}/${l.del_line}`, due: l.due_date }))
  const cnt = (f) => hist.filter((x) => x.field === f).length
  return {
    newPos, upd, add, headFill, hist, missing, brevReady, tpPos: [...tpPos], tpNew, tpAdd,
    summary: {
      newPos: newPos.length, newLines: newPos.reduce((a, p) => a + p.lines.length, 0),
      newLive: newPos.filter((p) => p.live).length, newDone: newPos.filter((p) => !p.live).length,
      fromRcv: newPos.reduce((a, p) => a + p.lines.filter((l) => l.fromRcv).length, 0) + add.filter((x) => x.r.fromRcv).length,
      missing: missing.length,
      changedPos: new Set([...upd, ...add].map((u) => u.order_id)).size, orderDate: headFill.length,
      due: cnt('due_date'), qty: cnt('qty'), rev: cnt('rev'), brev: cnt('brev'), price: cnt('unit_price'),
      delivered: cnt('delivered'), cancelled: cnt('line_del'), added: add.length, resets, kept, skippedTp, tpDelivered,
      tpNew: tpNew.length, tpNewLines: tpNew.reduce((a, p) => a + p.lines.length, 0), tpAdd: tpAdd.length, tpAmbig, tpDup,
    },
  }
}

// BREV 칸이 있나 (수주대장_SREV_BREV_반영_261026.sql) — 없으면 BREV 는 넣지 않는다 (SQL 전에도 반영이 깨지지 않게)
export async function brevColReady() {
  const { error } = await supabase.from('pm_order_line').select('brev').limit(1)
  return !error
}
const importRow = (orderId, l, brevReady = false) => {
  const done = l.status === '완료'
  return {
    ...(brevReady ? { brev: l.item_brev || null } : {}),
    order_id: orderId, line_no: String(l.order_line || '1'), del_line: String(l.del_line || '1'), item_id: l.item_id || null,
    raw_pn: l.items?.std_code?.replace(/^AX-/, '') || l.raw_pn || null, raw_desc: l.items?.name || l.raw_desc || null, rev: l.item_rev || null,
    qty: Number(l.qty_ordered) || 0, unit_price: l.unit_price ?? null, due_date: l.promise_date || null, division: l.division || null,
    delivered_qty: done ? Number(l.qty_ordered) || 0 : 0, delivered_at: done ? kstYmd(l.issued_at) || null : null,
    sales_done_at: l.fromRcv && done ? new Date().toISOString() : null, cancelled: l.status === '취소',   // Received 에서 온 납품 줄은 지난 일 → 판매입력도 끝난 것으로
  }
}

export async function axSyncRun(pv, meName) {
  const now = new Date().toISOString()
  // 1) 새 PO — 처음 들일 때 이미 완료된 줄은 지난 일이라 판매입력도 끝난 것으로 본다
  let created = 0
  for (const p of pv.newPos) {
    const f = p.lines[0]
    const { data: o, error } = await supabase.from('pm_order').insert({
      customer_code: 'AX', po_no: p.po_no, order_date: p.lines.map((l) => l.order_date).filter(Boolean).sort()[0] || null,
      // 진행 중 줄이 있는 새 PO 는 PDF · 직접 등록처럼 — 「미확인」 · 「이번 달 접수」에 잡혀 회신을 받는다 (v4.228.0)
      //   이미 다 끝난 PO(Received 에서 온 지난 납품 · 취소)만 「이관」
      currency: f.ccn === 'B' ? 'USD' : 'KRW', ccn: f.ccn || null, source: 'po_file', migrated: !p.live, registered_name: meName || null,
    }).select('id').single()
    if (error) { if (/duplicate/i.test(error.message || '')) continue; throw error }
    const rows = [...new Map(p.lines.map((l) => [keyOfPo(l), importRow(o.id, l, pv.brevReady)])).values()]
      .map((r) => (r.delivered_qty > 0 ? { ...r, sales_done_at: now } : r))
    const { error: e2 } = await supabase.from('pm_order_line').insert(rows)
    if (e2) { await supabase.from('pm_order').delete().eq('id', o.id); throw e2 }
    created++
  }
  // 1-2) 3rd party 새 PO → 「기타 · 업체」 (v4.302.0)
  let tpCreated = 0
  for (const p of pv.tpNew || []) {
    const { data: o, error } = await supabase.from('pm_order').insert({
      customer_code: 'ETC', customer_name: p.name, po_no: p.po_no, order_date: null, currency: 'KRW', ccn: null,
      source: 'po_file', migrated: false, registered_name: meName || null,
    }).select('id').single()
    if (error) { if (error.code === '23505' || /duplicate/i.test(error.message || '')) continue; throw error }
    const rows = [...new Map(p.lines.map((l) => [keyOfPo(l), importRow(o.id, l, pv.brevReady)])).values()]
      .map((r) => (r.delivered_qty > 0 ? { ...r, sales_done_at: now } : r))
    const { error: e2 } = await supabase.from('pm_order_line').insert(rows)
    if (e2) { await supabase.from('pm_order').delete().eq('id', o.id); throw e2 }
    tpCreated++
  }
  if (pv.tpAdd?.length) {
    const { error } = await supabase.from('pm_order_line').insert(pv.tpAdd.map((a) => importRow(a.order_id, a.r, pv.brevReady)))
    if (error) throw error
  }
  // 2) 기존 PO 고치기 — 빈 발주일 먼저 (v4.215.0)
  await pool(pv.headFill || [], (f) => supabase.from('pm_order').update({ order_date: f.order_date }).eq('id', f.id).is('order_date', null))
  await pool(pv.upd, (u) => supabase.from('pm_order_line').update({ ...u.patch, updated_at: now }).eq('id', u.id))   // 20줄씩 동시에 (v4.90.6)
  if (pv.add.length) {
    // 회신을 물려받는 줄과 아닌 줄은 따로 넣는다 — 한 번에 넣으면 아닌 줄의 회신 · 메모 칸이 기본값 대신 빈 값으로 들어간다
    for (const grp of [pv.add.filter((a) => !a.inherit), pv.add.filter((a) => a.inherit)]) {
      if (!grp.length) continue
      const { error } = await supabase.from('pm_order_line').insert(grp.map((a) => ({ ...importRow(a.order_id, a.r, pv.brevReady), ...(a.inherit || {}) })))
      if (error) throw error
    }
  }
  const all = pv.hist.map(({ po_no, ...x }) => ({ ...x, source: 'po_file', changed_name: meName || null }))
  for (let i = 0; i < all.length; i += 500) {
    const { error } = await supabase.from('pm_order_change').insert(all.slice(i, i + 500))
    if (error) throw error
  }
  const touched = [...new Set([...pv.upd, ...pv.add, ...(pv.tpAdd || []), ...(pv.headFill || []).map((f) => ({ order_id: f.id }))].map((u) => u.order_id))]
  if (touched.length) await supabase.from('pm_order').update({ updated_at: now }).in('id', touched)
  logActivity('upload', 'pm_order', pv.fileName || null, `AX PO 엑셀 반영 — 새 PO ${created}건 · 바뀐 품목 ${pv.upd.length + pv.add.length}${tpCreated || pv.tpAdd?.length ? ` · 3rd party 새 PO ${tpCreated} · 줄 추가 ${pv.tpAdd?.length || 0}` : ''}${pv.summary.resets ? ` · 재회신 ${pv.summary.resets}` : ''}${pv.summary.kept ? ` · 회신 유지(특이사항) ${pv.summary.kept}` : ''}${pv.headFill?.length ? ` · 발주일 채움 ${pv.headFill.length}` : ''}`, null, 'AXCELIS')
  return { created, changed: pv.upd.length + pv.add.length, logs: all.length, resets: pv.summary.resets, kept: pv.summary.kept || 0, orderDate: pv.headFill?.length || 0, tpCreated, tpAdded: pv.tpAdd?.length || 0 }
}

// PO 엑셀 업로드에서 사람이 「취소」로 고른 줄 → 수주대장 줄도 취소 (v4.260.0)
//   예전엔 고객사 PO 만 취소되고 수주대장 · 생산관리에는 진행 중으로 남았다 (110140450 · 47970HKF)
//   PO · 라인 · 분할 · 품번이 다 같고 납품이 없는 줄만. 취소되면 손 안 댄 생산 호기는 DB 가 같이 뺀다 (취소호기_반영_261201.sql)
export async function cancelAxPicked(list, meName) {
  const want = new Map()   // 줄 → 품번들 (같은 줄에 품번이 둘일 수 있다)
  for (const d of list) { const k = `${d.po_number}|${d.order_line || '1'}/${d.del_line || '1'}`; if (!want.has(k)) want.set(k, new Set()); want.get(k).add(String(d.code || '').toUpperCase()) }
  const nos = [...new Set(list.map((d) => d.po_number).filter(Boolean))]
  const hit = [], kept = []
  for (let i = 0; i < nos.length; i += 100) {
    const { data: os, error } = await supabase.from('pm_order').select('id,po_no').eq('customer_code', 'AX').in('po_no', nos.slice(i, i + 100))
    if (error) throw error
    if (!os?.length) continue
    const noOf = new Map(os.map((o) => [o.id, o.po_no]))
    const ls = await fetchAll(() => supabase.from('pm_order_line').select('id,order_id,line_no,del_line,raw_pn,qty,delivered_qty,cancelled,items(std_code)').in('order_id', os.map((o) => o.id)).order('id'))
    for (const l of ls) {
      const codes = want.get(`${noOf.get(l.order_id)}|${l.line_no}/${l.del_line}`)
      if (!codes || l.cancelled) continue
      const mine = String(l.items?.std_code || (l.raw_pn ? `AX-${l.raw_pn}` : '')).toUpperCase()
      if (!codes.has(mine) || +l.delivered_qty > 0) { kept.push(l); continue }
      hit.push(l)
    }
  }
  if (!hit.length) return { n: 0, kept: kept.length, ids: [], keptIds: kept.map((l) => l.id) }
  const t = new Date().toISOString(), text = '고객사 취소 — PO 엑셀에서 빠진 줄을 취소로 고름'
  for (let i = 0; i < hit.length; i += 150) {
    const { error } = await supabase.from('pm_order_line')
      .update({ cancelled: true, cancel_reason: text, cancelled_name: meName || null, cancelled_at: t, updated_at: t }).in('id', hit.slice(i, i + 150).map((l) => l.id))
    if (error) throw error
  }
  const { error: e2 } = await supabase.from('pm_order_change').insert(hit.map((l) => ({
    order_id: l.order_id, line_key: `${l.line_no}/${l.del_line}`, field: 'line_del', before_val: `${l.items?.std_code || l.raw_pn || ''} ×${+l.qty}`, after_val: `취소 — ${text}`, source: 'po_file', changed_name: meName || null })))
  if (e2) throw e2
  return { n: hit.length, kept: kept.length, ids: hit.map((l) => l.id), keptIds: kept.map((l) => l.id) }
}

// ── 목록 ────────────────────────────────────────────────────
// 큰 표를 1,000줄씩 「동시에」 받는다 — 예전엔 13,000줄을 14번 차례로 받아 화면 열기 · 작업 뒤마다 오래 걸렸다 (v4.90.6)
async function fetchParallel(table, cols, { order = 'id', first = 3, conc = 6, page = 1000 } = {}) {
  // v4.182.1 — 줄 수를 먼저 세지 않는다: 세는 요청을 한 번 더 기다리느라 수주대장이 늦게 떴다
  //   처음에 3쪽(3,000줄)을 한꺼번에 받고, 마지막 쪽까지 가득 찼으면 6쪽씩 더 받는다
  const all = [], seen = new Set()
  const take = (rows) => rows.forEach((r) => { if (r?.id != null) { if (seen.has(r.id)) return; seen.add(r.id) } all.push(r) })
  for (let p = 0, n = first; ; p += n, n = conc) {
    const res = await Promise.all(Array.from({ length: n }, (_, k) =>
      supabase.from(table).select(cols).order(order).range((p + k) * page, (p + k + 1) * page - 1)))
    const bad = res.find((x) => x.error)
    if (bad) throw bad.error
    res.forEach((x) => take(x.data || []))
    if (res.some((x) => (x.data || []).length < page)) break
  }
  return all
}
// 목록에 쓰는 칸만 (created_at · replied_at · unit 등 화면에 안 쓰는 칸은 뺌)
//   ⚠ v4.101.0 에 더한 칸(특이사항 확인 odd_ok* · BREV)이 빠져 있어, 새로고침하면 확인한 특이사항이 다시 나오고 BREV 가 「—」였다 (v4.103.0 고침)
const LINE_LIST_COLS = 'id,order_id,line_no,del_line,item_id,raw_pn,raw_desc,spec,rev,qty,unit_price,due_date,release_date,division,delivered_qty,delivered_at,sales_done_at,cancelled,reply,reply_date,reply_memo,replied_name,replied_at,note,plnd_no,prod_no,updated_at,cancel_reason,cancelled_name,cancelled_at,odd_ok,odd_ok_name,odd_ok_at,brev'
const LINE_LIST_COLS_OLD = LINE_LIST_COLS.replace(',odd_ok,odd_ok_name,odd_ok_at,brev', '')
// 지난 줄은 특이사항 · PO 단계 계산에 쓰는 칸만 (수주대장_빠르게_반영_261026.sql 의 pm_order_line_hist_v)
const HIST_COLS = 'id,order_id,line_no,del_line,item_id,raw_pn,rev,qty,unit_price,due_date,delivered_qty,cancelled,reply'
const sortLines = (ls) => ls.sort((a, b) => (+a.line_no - +b.line_no) || (+a.del_line - +b.del_line) || String(a.line_no).localeCompare(String(b.line_no)))
// v4.257.0 — 2쪽을 처음부터 같이 받는다 (1쪽이 차야 다음 쪽을 부르던 왕복을 줄임) · 차례는 받은 뒤에 (등록 늦은 순 → id)
const fetchHeads = () => fetchParallel('pm_order', '*', { first: 2 })
  .then((r) => r.sort((a, b) => (a.registered_at < b.registered_at ? 1 : a.registered_at > b.registered_at ? -1 : a.id < b.id ? -1 : 1)))
function assemble(heads, lines, extra = {}) {
  const by = new Map(heads.map((h) => [h.id, { ...h, ...extra, lines: [] }]))
  lines.forEach((l) => by.get(l.order_id)?.lines.push(l))
  by.forEach((o) => sortLines(o.lines))
  return [...by.values()]
}

// 전부 (납품 완료 · 취소 · 전체 보기 · 이번 달 접수 · 단가 없는 품목 · 이카운트 대조 · 코드 정리)
export async function fetchOrders() {
  await autoDeliverLegacy()      // 이관분 납기 지난 줄 — 하루 한 번 (v4.108.0)
  const headsP = fetchHeads()
  let lines
  try { lines = await fetchParallel('pm_order_line', `${LINE_LIST_COLS}, items(${ITEM_COLS})`) } catch (e) {
    if (!/column|does not exist/i.test(e.message || '')) throw e
    lines = await fetchParallel('pm_order_line', `*, items(${ITEM_COLS})`)      // 칸 추가 SQL 전이면 전부
  }
  return assemble(await headsP, lines)
}

// 빠르게 (v4.103.0) — 진행 중 줄은 전체 칸 · 지난 줄은 계산에 필요한 줄 · 칸만 · 품목은 진행 중 줄 것만 따로
//   보기가 없으면(SQL 전) 오류 → 화면이 예전처럼 fetchOrders 로 받는다
export async function fetchOrdersFast() {
  await autoDeliverLegacy()      // 이관분 납기 지난 줄 — 하루 한 번 (v4.108.0)
  // PO 머리 · 진행 중 줄 · 지난 줄을 「동시에」 받는다 (차례로 받으면 왕복이 쌓여 느림). 품목 코드 · 품명은 진행 중 줄 보기에 같이 들어 있다
  const ITEM_IN_VIEW = ',item_std_code,item_name,item_js_code'
  //   v4.257.0 — 처음 2쪽씩 같이 (진행 중 1,700줄 · 지난 줄 1,100줄). 지난 줄 보기는 한 번 부를 때마다 전체를 다시 계산해 부르는 횟수가 곧 시간이다
  const liveP = fetchParallel('pm_order_line_live_v', LINE_LIST_COLS + ITEM_IN_VIEW, { first: 2 }).catch((e) => {
    if (!/odd_ok|brev/.test(e.message || '')) throw e
    return fetchParallel('pm_order_line_live_v', LINE_LIST_COLS_OLD + ITEM_IN_VIEW, { first: 2 })
  })
  const histP = fetchParallel('pm_order_line_hist_v', HIST_COLS, { first: 2 })
  const [heads, live, hist] = await Promise.all([fetchHeads(), liveP, histP])
  live.forEach((l) => {
    l.items = l.item_id && (l.item_std_code != null || l.item_name != null) ? { id: l.item_id, std_code: l.item_std_code, name: l.item_name, js_code: l.item_js_code } : null
    delete l.item_std_code; delete l.item_name; delete l.item_js_code
  })
  hist.forEach((l) => { l.items = null; l._slim = true })
  // 전부 받을 때와 같은 차례(줄 id 순)로 — 같은 줄번호가 겹친 PO 에서도 특이사항 「바로 앞 PO」 고르는 결과가 같게
  const all = [...live, ...hist].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return assemble(heads, all)
}
// PO 하나의 줄 전부 — 빠르게 받은 화면에서 PO 상세를 열 때
export async function fetchOrderLinesFull(orderId) {
  let r = await supabase.from('pm_order_line').select(`${LINE_LIST_COLS}, items(${ITEM_COLS})`).eq('order_id', orderId).order('id')
  if (r.error && /column|does not exist/i.test(r.error.message || '')) r = await supabase.from('pm_order_line').select(`*, items(${ITEM_COLS})`).eq('order_id', orderId).order('id')
  if (r.error) throw r.error
  return sortLines(r.data || [])
}
// 예상 매출 · 단가 없는 품목 — 고객사 · 달러 여부 · 납기 연도별 합계 (pm_order_money · 검색어 q 반영)
export async function fetchOrderMoney(q) {
  const { data, error } = await supabase.rpc('pm_order_money', { p_q: q || null })
  if (error) throw error
  return data || []
}

// 진행 단계 — 1단계는 접수 · 확인 · 회신 · 납품까지
export function stageOf(o) {
  const live = o.lines.filter((l) => !l.cancelled)
  const qty = live.reduce((a, l) => a + (+l.qty || 0), 0)
  const dlv = live.reduce((a, l) => a + Math.min(+l.delivered_qty || 0, +l.qty || 0), 0)
  return {
    received: true, confirmed: !!o.confirmed_at || live.some((l) => l.reply), replied: live.length > 0 && live.every((l) => l.reply || (+l.delivered_qty || 0) >= (+l.qty || 0)),
    delivered: qty > 0 && dlv >= qty, partDelivered: dlv > 0 && dlv < qty,
    cancelled: o.cancelled || (live.length === 0 && o.lines.length > 0),
    qty, dlv,
    dueMin: live.filter((l) => (+l.delivered_qty || 0) < (+l.qty || 0)).map((l) => l.due_date).filter(Boolean).sort()[0] || null,
  }
}

// 영업일 경과 (주말 제외)
export function bizDaysSince(ts, now = new Date()) {
  if (!ts) return 0
  const d = new Date(ts)
  if (isNaN(d)) return 0
  // 하루씩 세지 않고 주 단위로 (v4.182.1 — 옛 PO 가 많아 수주대장이 느렸음) · 결과는 같다
  const a = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())
  const b = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())
  const days = Math.round((b - a) / 86400000)
  if (days <= 0) return 0
  let n = Math.floor(days / 7) * 5, w = new Date(a).getUTCDay()
  for (let i = 0; i < days % 7; i++) { w = (w + 1) % 7; if (w !== 0 && w !== 6) n++ }
  return n
}

export const SOURCE_LABEL = { pdf: 'PDF', manual: '직접', ax_import: 'PO 파일', po_file: 'PO 파일', nas: 'NAS 자동', excel: '엑셀 이관' }
// 특이사항 메모 칸 (pm_order.note) — SQL 전이면 이 안내 (v4.109.0)
export const NOTE_SQL_HINT = '특이사항 메모 칸이 아직 없습니다 — Supabase SQL Editor 에서 수주대장_특이사항메모_반영_261028.sql 을 먼저 실행해 주세요'
export const FIELD_LABEL = { customer: '고객사', note: '특이사항 메모', po_no: 'PO 번호', slip_no: '명세서번호', kind: '구분', sales_done: '판매입력 마감', qty: '수량', due_date: '납기', unit_price: '단가', rev: 'Rev', item: '품목', line_add: '줄 추가', line_del: '줄 삭제', reply_reset: '회신 초기화', delivered: '납품', reply: '회신', ship_to: '납품처', plan_link: '발주 확정', release_date: '협력사 불출일', fill: '빈 칸 채움', revive: '취소 → 되살림', odd_ok: '특이사항 확인', reply_keep: '회신 유지', brev: 'BREV', mat_check: '자재 점검' }

// 특이사항 — 같은 고객사 · 같은 품목의 「바로 앞 PO」와 Rev · 단가가 다른 줄 + 메모에 ⚠ 가 있는 줄 (v4.90.7)
//   lines: 펼친 줄({...줄, o: PO 머리}) · 반환 Map(줄 id → { rev?, price?, note? })
//   바로 앞 = 다른 PO 이면서 날짜(발주일 → 없으면 납기)가 더 이른 마지막 줄. 취소 · 발주 예정은 비교에서 뺀다.
//   단가는 통화(원 · 달러)가 같을 때만, ODD_PRICE_PCT(10%) 넘게 다를 때만 — AXCELIS 원화 단가는 환율 따라 몇 % 씩 늘 바뀌므로
//   (실데이터: AX 진행 중 비교 319줄 중 3% 넘게 139 · 5% 112 · 10% 24 · 20% 7)
export const ODD_PRICE_PCT = 10
const oddDate = (l) => kst(l.o?.order_date || l.due_date || l.o?.registered_at).slice(0, 10)
const oddUsd = (o) => o?.currency === 'USD' || o?.ccn === 'B'
export function oddsOf(lines) {
  const groups = new Map()
  for (const l of lines) {
    if (l.cancelled || l.o?.cancelled || l.o?.planned) continue
    const pn = normKey(l.raw_pn)
    if (!l.item_id && !pn) continue
    const k = `${orderCustKey(l.o)}|${l.item_id || 'pn:' + pn}`
    if (!groups.has(k)) groups.set(k, [])
    groups.get(k).push(l)
  }
  const out = new Map()
  for (const g of groups.values()) {
    if (g.length < 2) continue
    g.sort((a, b) => oddDate(a).localeCompare(oddDate(b)))
    for (let i = 1; i < g.length; i++) {
      const l = g[i], d = oddDate(l)
      // Rev 는 바로 앞 PO 와 · 단가는 같은 통화의 바로 앞 PO 와
      let p = null, pp = null
      for (let j = i - 1; j >= 0 && !(p && pp); j--) {
        const x = g[j]
        if (x.order_id === l.order_id || oddDate(x) >= d) continue
        if (!p) p = x
        if (!pp && oddUsd(x.o) === oddUsd(l.o)) pp = x
      }
      if (!p) continue
      const r = {}
      const ra = String(l.rev || '').trim().toUpperCase(), rb = String(p.rev || '').trim().toUpperCase()
      if (ra && rb && ra !== rb) r.rev = { now: ra, prev: rb, po: p.o?.po_no }
      const a = +l.unit_price, b = +(pp?.unit_price)
      if (pp && a > 0 && b > 0 && (Math.abs(a - b) / b) * 100 > ODD_PRICE_PCT) r.price = { now: a, prev: b, pct: ((a - b) / b) * 100, po: pp.o?.po_no }
      if (r.rev || r.price) out.set(l.id, r)
    }
  }
  for (const l of lines) {
    if (l.cancelled || !/⚠/.test(l.note || '')) continue
    const chg = chgOf(l.note)   // [⚠고객 변경 …] 은 「납기 · 분할」로 따로 (v4.312.1) — 그 밖의 ⚠ 만 「메모」
    const x = { ...(out.get(l.id) || {}) }
    if (chg) x.chg = chg
    if (/⚠/.test(String(l.note).replace(CHG_RE, ''))) x.note = true
    out.set(l.id, x)
  }
  // 확인한 특이사항은 뺀다 (v4.101.0) — 확인할 때의 내용(oddSig)과 지금이 같을 때만. 새 차이가 생기면 다시 나온다
  //   out.done = 확인해서 뺀 줄 (줄 id → { ...특이사항, ok: { name, at } }) — PO 상세에 「확인함」으로만 보인다
  out.done = new Map()
  for (const l of lines) {
    const x = out.get(l.id)
    if (!x || !l.odd_ok || l.odd_ok !== oddSig(x)) continue
    out.delete(l.id)
    out.done.set(l.id, { ...x, ok: { name: l.odd_ok_name || '', at: l.odd_ok_at || null } })
  }
  return out
}

// 특이사항 내용 표시 — 확인할 때 같이 저장한다. 바로 앞 PO 의 Rev · 단가가 다시 바뀌면 달라져서 또 나온다 (v4.101.0)
export const oddSig = (odd) => (!odd ? '' : [
  odd.rev && `R:${odd.rev.prev}>${odd.rev.now}`,
  odd.price && `P:${+odd.price.prev}>${+odd.price.now}`,
  odd.note && 'N',
  odd.chg && `C:${odd.chg}`,
].filter(Boolean).join('|'))
export const ODD_OK_SQL_HINT = '특이사항 확인 칸이 아직 없습니다 — Supabase SQL Editor 에서 수주대장_특이사항확인_반영_261026.sql 을 먼저 실행해 주세요'

// 특이사항 확인 / 확인 취소 — 줄마다 그때의 내용을 남기고 변경 이력에도 적는다 (v4.101.0)
//   lines: 특이사항이 붙은 줄({...줄, odd}) · on=false 면 확인 취소
export async function okOddLines(lines, meName, on = true) {
  const ls = (lines || []).filter((l) => (on ? l.odd : l.odd_ok))
  if (!ls.length) throw new Error(on ? '확인할 특이사항 줄이 없습니다' : '확인을 취소할 줄이 없습니다')
  const now = new Date().toISOString()
  const patches = new Map()
  await pool(ls, (l) => {
    const p = on ? { odd_ok: oddSig(l.odd), odd_ok_name: meName || null, odd_ok_at: now } : { odd_ok: null, odd_ok_name: null, odd_ok_at: null }
    patches.set(l.id, p)
    return supabase.from('pm_order_line').update({ ...p, updated_at: now }).eq('id', l.id)
  })
  const logs = ls.map((l) => ({ order_id: l.order_id, line_key: `${l.line_no}/${l.del_line}`, field: 'odd_ok',
    before_val: on ? null : l.odd_ok, after_val: on ? patches.get(l.id).odd_ok : null, source: 'manual', changed_name: meName || null }))
  for (let i = 0; i < logs.length; i += 500) {
    const { error } = await supabase.from('pm_order_change').insert(logs.slice(i, i + 500))
    if (error) throw error
  }
  // 단가가 달라서 나온 특이사항을 「확인」 = 그 단가가 맞다 → 매출 실적가로 남김 (v4.222.0)
  //   매출견적이 다음에 같은 고객사 · 같은 통화 · 같은 품목을 견적할 때 이 PO 단가를 직전 실적가로 쓴다 (매출견적이력 › 판매 실적가)
  //   실적가 기록이 실패해도 확인은 그대로 (sale.err 로 알려 줌)
  let sale = { n: 0, skip: 0, err: null }
  if (on) sale = await recordOrderSalePrices(ls.filter((l) => l.odd?.price), meName).catch((e) => ({ n: 0, skip: 0, err: e.message || String(e) }))
  return { n: ls.length, patches, sale }
}

// 수주 줄 단가 → 판매 실적가 (pm_sale_price_hist · source 'order')
//   고객사 열쇠 = 고객사 id (매출견적과 같은 열쇠) · 기타 고객사는 ETC:이름 · 품목 열쇠 = 기준코드(대문자)
//   품목 연결이 없는 줄은 열쇠를 못 만들어 건너뜀 · 같은 PO · 같은 품목 · 같은 단가가 이미 있으면 다시 안 넣음
export async function recordOrderSalePrices(lines, meName) {
  const ls = (lines || []).filter((l) => +l.unit_price > 0)
  if (!ls.length) return { n: 0, skip: 0, err: null }
  const itemIds = [...new Set(ls.map((l) => l.item_id).filter(Boolean))]
  const items = new Map()
  for (let i = 0; i < itemIds.length; i += 200) {
    const { data, error } = await supabase.from('items').select('id,std_code,name').in('id', itemIds.slice(i, i + 200))
    if (error) throw error
    ;(data || []).forEach((it) => items.set(it.id, it))
  }
  const codes = [...new Set(ls.map((l) => String(l.o?.customer_code || '').toLowerCase()).filter((c) => c && c !== 'etc'))]
  const custId = new Map()
  if (codes.length) {
    const { data, error } = await supabase.from('customers').select('id,code,name').in('code', codes)
    if (error) throw error
    ;(data || []).forEach((c) => custId.set(String(c.code).toLowerCase(), c))
  }
  const rows = []
  let skip = 0
  for (const l of ls) {
    const o = l.o || {}
    const it = items.get(l.item_id)
    const code = String(it?.std_code || '').trim().toUpperCase()
    const cc = String(o.customer_code || '').toLowerCase()
    const cust = cc === 'etc' ? null : custId.get(cc)
    const custKey = cc === 'etc' ? (String(o.customer_name || '').trim() ? 'ETC:' + String(o.customer_name).trim().toUpperCase() : null) : cust?.id || null
    if (!code || !custKey) { skip++; continue }
    rows.push({
      cust_key: custKey, customer_id: cust?.id || null, customer_name: cust?.name || o.customer_name || null,
      code_key: code, std_code: code, mpn: null, item_name: it?.name || l.raw_desc || null, kind: 'item', parent_code: null,
      currency: oddUsd(o) ? 'USD' : 'KRW', unit_price: +l.unit_price, qty: +l.qty || null, cost_krw: null, detail_sent: true,
      quote_id: null, quote_no: o.po_no ? `PO ${o.po_no}` : null, quote_date: kstYmd(o.order_date || o.registered_at) || ymdKST(),
      source: 'order', created_by: meName || null,
    })
  }
  if (!rows.length) return { n: 0, skip, err: null }
  // 이미 넣은 것(같은 고객사 · 품목 · PO · 단가)은 빼기
  const { data: ex, error: e0 } = await supabase.from('pm_sale_price_hist').select('cust_key,code_key,quote_no,unit_price')
    .eq('source', 'order').in('code_key', [...new Set(rows.map((r) => r.code_key))])
  if (e0) throw e0
  const had = new Set((ex || []).map((r) => `${r.cust_key}|${r.code_key}|${r.quote_no}|${+r.unit_price}`))
  const add = rows.filter((r) => !had.has(`${r.cust_key}|${r.code_key}|${r.quote_no}|${+r.unit_price}`))
  if (add.length) {
    const { error } = await supabase.from('pm_sale_price_hist').insert(add)
    if (error) throw error
    logActivity('create', 'pm_sale_price_hist', add[0].code_key, `수주대장 단가 확인 → 판매 실적가 ${add.length}건 (${add.slice(0, 3).map((r) => `${r.code_key} ${r.unit_price} ${r.currency}`).join(', ')}${add.length > 3 ? ' …' : ''})`)
  }
  return { n: add.length, skip, err: null }
}

// 줄 상태 — 품번별 화면 (v4.88.0)
export function lineState(l, o) {
  const q = +l.qty || 0, d = Math.min(+l.delivered_qty || 0, q)
  const cancelled = !!l.cancelled || !!o?.cancelled
  return { cancelled, delivered: q > 0 && d >= q, partDelivered: d > 0 && d < q, live: !cancelled && !(q > 0 && d >= q), confirmed: !!o?.confirmed_at || !!l.reply, replied: !!l.reply, planned: !!o?.planned }
}

// 회신 — 고른 줄들에 한꺼번에 (줄마다 이력 · PO 는 확인 처리)
export async function replyLines(lines, { reply, date, memo }, meName) {
  if (!lines.length) throw new Error('회신할 줄을 고르세요')
  if (!['가능', '조건부', '불가'].includes(reply)) throw new Error('가능 · 조건부 · 불가 중 하나를 고르세요')
  if (reply !== '가능' && !String(memo || '').trim()) throw new Error('조건부 · 불가는 메모(사유)를 적어 주세요')
  const now = new Date().toISOString()
  const patch = { reply, reply_date: date || null, reply_memo: String(memo || '').trim() || null, replied_name: meName || null, replied_at: now, updated_at: now }
  const ids = lines.map((l) => l.id)
  for (let i = 0; i < ids.length; i += 200) {
    const { error } = await supabase.from('pm_order_line').update(patch).in('id', ids.slice(i, i + 200))
    if (error) throw error
  }
  const after = replyText(patch)
  const logs = lines.map((l) => ({ order_id: l.order_id, line_key: `${l.line_no}/${l.del_line}`, field: 'reply', before_val: replyText(l), after_val: after, source: 'manual', changed_name: meName || null }))
  for (let i = 0; i < logs.length; i += 500) {
    const { error } = await supabase.from('pm_order_change').insert(logs.slice(i, i + 500))
    if (error) throw error
  }
  const orderIds = [...new Set(lines.map((l) => l.order_id))]
  // 이번에 실제로 「확인」된 PO 만 돌려받는다 (되돌리기 때 다른 사람이 확인한 PO 를 건드리지 않게 · v4.104.0)
  const { data: confirmedRows, error } = await supabase.from('pm_order').update({ confirmed_at: now, confirmed_name: meName || null, updated_at: now }).in('id', orderIds).is('confirmed_at', null).select('id')
  if (error) throw error
  logActivity('update', 'pm_order', poNosOf(lines), `회신 「${reply}」 ${ids.length}품목${date ? ` · 준비일 ${date}` : ''}`, null, custNameOf(lines))
  // 화면은 다시 불러오지 않고 이 값으로 바로 고친다 (v4.90.6 속도)
  return { lines: ids.length, orders: orderIds.length, ids, patch, orderIds, head: { confirmed_at: now, confirmed_name: meName || null }, confirmedIds: (confirmedRows || []).map((r) => r.id) }
}

// 되돌리기 (v4.104.0) — 회신 · 납품 표시 · 특이사항 확인을 하기 「전」 값으로 줄을 돌려놓는다
//   prev: 바꾸기 전 줄들(화면에 있던 그대로) · fields: 돌려놓을 칸 · field/textOf: 변경 이력에 남길 이름 · 글
//   같은 값끼리 묶어 한 번에 저장 → 반환 patches 로 화면 데이터만 고친다
export async function restoreLineFields(prev, fields, meName, { field, textOf, label, unconfirm = [] }) {
  // 지난 줄을 칸 일부만 받아 둔 상태(빠르게 열기)면 「전」 값을 모른다 → 비우지 않게 멈춘다
  if ((prev || []).some((l) => l._slim)) throw new Error('이 줄은 전 값을 다 받지 못해 되돌릴 수 없습니다 — PO 상세를 다시 열어 직접 고쳐 주세요')
  const now = new Date().toISOString()
  const groups = new Map()
  for (const l of prev || []) {
    const v = Object.fromEntries(fields.map((f) => [f, l[f] ?? null]))
    const k = JSON.stringify(v)
    if (!groups.has(k)) groups.set(k, { v, ids: [] })
    groups.get(k).ids.push(l.id)
  }
  const patches = new Map()
  for (const { v, ids } of groups.values()) {
    for (let i = 0; i < ids.length; i += 200) {
      const { error } = await supabase.from('pm_order_line').update({ ...v, updated_at: now }).in('id', ids.slice(i, i + 200))
      if (error) throw error
    }
    ids.forEach((id) => patches.set(id, { ...v, updated_at: now }))
  }
  const logs = (prev || []).map((l) => ({ order_id: l.order_id, line_key: `${l.line_no}/${l.del_line}`, field, before_val: '(되돌림)', after_val: textOf ? textOf(l) : null, source: 'manual', changed_name: meName || null }))
  for (let i = 0; i < logs.length; i += 500) {
    const { error } = await supabase.from('pm_order_change').insert(logs.slice(i, i + 500))
    if (error) throw error
  }
  // 회신 되돌림 — 이 회신으로 처음 「확인」된 PO 는 다시 미확인으로 (그 전에 이미 확인된 PO 는 그대로)
  if (unconfirm.length) {
    const { error } = await supabase.from('pm_order').update({ confirmed_at: null, confirmed_name: null, updated_at: now }).in('id', unconfirm)
    if (error) throw error
  }
  if (prev?.length) logActivity('update', 'pm_order', poNosOf(prev), `${label} 되돌림 ${prev.length}품목`, null, custNameOf(prev))
  return { patches, unconfirm }
}
export const REPLY_FIELDS = ['reply', 'reply_date', 'reply_memo', 'replied_name', 'replied_at']
export const DLV_FIELDS = ['delivered_qty', 'delivered_at', 'sales_done_at']
export const ODD_FIELDS = ['odd_ok', 'odd_ok_name', 'odd_ok_at']
export const replyTextOf = (l) => replyText(l)

// 활동 이력용 — 고른 줄들의 PO번호 · 고객사 (v4.90.3)
const poNosOf = (ls) => { const n = [...new Set(ls.map((l) => l.o?.po_no).filter(Boolean))]; return n.length ? `${n.slice(0, 3).join(', ')}${n.length > 3 ? ` 외 ${n.length - 3}` : ''}` : null }
const custNameOf = (ls) => { const c = [...new Set(ls.map((l) => (l.o ? orderCustName(l.o) : null)).filter(Boolean))]; return c.length === 1 ? c[0] : null }

// 협력사 불출일 — 협력사에 자재를 내줘야 하는 날 (Edwards 엑셀 「납품 요청일」). 납기(고객사 납품일)와 따로 관리 (v4.90.0)
export async function setReleaseDate(lines, date, meName) {
  if (!lines.length) throw new Error('줄을 고르세요')
  const now = new Date().toISOString()
  const ids = lines.map((l) => l.id)
  for (let i = 0; i < ids.length; i += 200) {
    const { error } = await supabase.from('pm_order_line').update({ release_date: date || null, updated_at: now }).in('id', ids.slice(i, i + 200))
    if (error) throw error
  }
  const logs = lines.filter((l) => (l.release_date || '') !== (date || ''))
    .map((l) => ({ order_id: l.order_id, line_key: `${l.line_no}/${l.del_line}`, field: 'release_date', before_val: l.release_date || null, after_val: date || null, source: 'manual', changed_name: meName || null }))
  if (logs.length) { const { error } = await supabase.from('pm_order_change').insert(logs); if (error) throw error }
  logActivity('update', 'pm_order', poNosOf(lines), `협력사 불출일 ${date || '지움'} · ${lines.length}품목`, null, custNameOf(lines))
  return { ids, patch: { release_date: date || null, updated_at: now } }
}

// Rev 고치기 (v4.159.0) — 수주대장에 직접 넣은 PO(PDF 에 Rev 칸이 없는 발주서 등) 줄의 Rev 를 손으로
//   AXCELIS 는 SREV(지금 Rev · rev) · BREV(PO 낼 때 Rev · brev) 두 칸, 다른 고객사는 Rev 한 칸
//   변경 이력에 줄마다 남김 · 생산관리 호기 REV 는 다음 「↻ PO 연동」 때 이 값을 따라감
export async function setLineRev(line, { rev, brev }, meName) {
  const now = new Date().toISOString()
  const clean = (v) => (String(v ?? '').trim().toUpperCase() || null)
  const patch = {}
  if (rev !== undefined && clean(rev) !== (line.rev || null)) patch.rev = clean(rev)
  if (brev !== undefined && clean(brev) !== (line.brev || null)) patch.brev = clean(brev)
  if (!Object.keys(patch).length) return { id: line.id, patch: {} }
  const { error } = await supabase.from('pm_order_line').update({ ...patch, updated_at: now }).eq('id', line.id)
  if (error) throw error
  const logs = Object.entries(patch).map(([f, v]) => ({ order_id: line.order_id, line_key: `${line.line_no}/${line.del_line}`, field: f,
    before_val: line[f] || null, after_val: v, source: 'manual', changed_name: meName || null }))
  const { error: e2 } = await supabase.from('pm_order_change').insert(logs)
  if (e2) throw e2
  logActivity('update', 'pm_order', poNosOf([line]), `Rev 수정 ${Object.entries(patch).map(([f, v]) => `${f === 'brev' ? 'BREV' : 'SREV'} ${line[f] || '—'}→${v || '—'}`).join(' · ')}`, null, custNameOf([line]))
  return { id: line.id, patch: { ...patch, updated_at: now } }
}

// 납기 일괄 변경 (v4.141.0) — 고객사가 납기를 옮겨 달라고 할 때 고른 줄을 한 번에 (영업 요청)
//   · 줄마다 변경 이력 「납기 2026-11-20 → 2026-12-05 · 사유」 (사유는 적었을 때만)
//   · 납기가 당겨진 줄에 구매자재 회신이 있으면 회신을 비운다 — 「가능」은 예전 날짜 기준이라 다시 받아야 (발주 예정 → PO 옮길 때와 같은 규칙)
//     미뤄진 줄의 회신은 그대로 둔다
//   · 같은 날짜인 줄은 건너뛴다 · 반환 patches 로 화면만 고친다 (되돌리기는 DUE_FIELDS 로)
export const DUE_FIELDS = ['due_date', ...REPLY_FIELDS]
export async function setDueDates(lines, date, reason, meName) {
  if (!date) throw new Error('새 납기를 고르세요')
  const ls = (lines || []).filter((l) => (l.due_date || '') !== date)
  if (!ls.length) return { n: 0, reset: 0, patches: new Map(), ls }
  const now = new Date().toISOString()
  const why = String(reason || '').trim()
  const patches = new Map(), logs = []
  const pull = (l) => !!l.reply && !!l.due_date && date < l.due_date
  for (const l of ls) {
    const patch = { due_date: date, updated_at: now, ...(pull(l) ? REPLY_CLEAR : {}) }
    patches.set(l.id, patch)
    const key = `${l.line_no}/${l.del_line}`
    logs.push({ order_id: l.order_id, line_key: key, field: 'due_date', before_val: l.due_date || null, after_val: why ? `${date} · ${why}` : date, source: 'manual', changed_name: meName || null })
    if (pull(l)) logs.push({ order_id: l.order_id, line_key: key, field: 'reply_reset', before_val: replyText(l), after_val: '납기 당겨짐으로 재회신 필요', source: 'manual', changed_name: meName || null })
  }
  // 이력 먼저 — 중간에 끊겨도 무엇을 바꾸려 했는지 남게 (saveOrder 와 같은 순서)
  for (let i = 0; i < logs.length; i += 500) {
    const { error } = await supabase.from('pm_order_change').insert(logs.slice(i, i + 500))
    if (error) throw error
  }
  const plain = ls.filter((l) => !pull(l)).map((l) => l.id), reset = ls.filter(pull).map((l) => l.id)
  for (const [ids, patch] of [[plain, { due_date: date, updated_at: now }], [reset, { due_date: date, updated_at: now, ...REPLY_CLEAR }]]) {
    for (let i = 0; i < ids.length; i += 200) {
      const { error } = await supabase.from('pm_order_line').update(patch).in('id', ids.slice(i, i + 200))
      if (error) throw error
    }
  }
  logActivity('update', 'pm_order', poNosOf(ls), `납기 일괄 변경 → ${date}${why ? ` (${why})` : ''} · ${ls.length}품목${reset.length ? ` · 회신 초기화 ${reset.length}` : ''}`, null, custNameOf(ls))
  return { n: ls.length, reset: reset.length, patches, ls }
}

// ── 수주대장 납품 → CSK 생산관리 호기 완료 (v4.110.0) ─────────────────
//   CSK 는 발주 1건 = 1대 — 생산관리 줄(production.csk.plnd)과 수주대장 줄(plnd_no)이 Plnd 번호로 이어져 있다.
//   그 Plnd 의 진행 중 수주 줄이 다 납품되면 생산관리 호기를 「완료」로 (납품일 = 수주대장 납품일).
//   납품을 취소 · 되돌려 다시 덜 납품되면, 이 기능이 완료로 바꾼 호기만 예전 상태로 돌린다
//   (사람이 생산관리에서 직접 완료로 바꾼 호기는 건드리지 않음).
//   VM 은 납품 뒤 「현장작업」이 있고, Edwards 는 부품 PO 여럿이 장비 한 대에 붙어 있어 자동으로 하지 않는다.
//   plnds — 방금 납품 상태가 바뀐 CSK 줄들의 Plnd 번호. 지금 DB 상태를 다시 읽어 판단한다.
export async function syncCskProdDone(plnds, meName) {
  const want = [...new Set((plnds || []).map((p) => String(p || '').trim()).filter(Boolean))]
  const out = { done: [], undone: [] }
  if (!want.length) return out
  const lines = []
  for (let i = 0; i < want.length; i += 150) {
    const { data, error } = await supabase.from('pm_order_line')
      .select('id,order_id,plnd_no,qty,delivered_qty,delivered_at,cancelled').in('plnd_no', want.slice(i, i + 150))
    if (error) throw error
    lines.push(...(data || []))
  }
  const oids = [...new Set(lines.map((l) => l.order_id))]
  const heads = new Map()
  for (let i = 0; i < oids.length; i += 150) {
    const { data, error } = await supabase.from('pm_order').select('id,po_no,customer_code,planned,cancelled').in('id', oids.slice(i, i + 150))
    if (error) throw error
    ;(data || []).forEach((o) => heads.set(o.id, o))
  }
  // Plnd 마다 — 진행 중(발주 예정 · 취소 제외) 줄이 하나라도 있고 그게 다 납품됐는지
  const st = new Map()
  for (const l of lines) {
    const o = heads.get(l.order_id)
    if (!o || o.customer_code !== 'CSK' || o.planned || o.cancelled || l.cancelled || !(+l.qty > 0)) continue
    const k = String(l.plnd_no)
    if (!st.has(k)) st.set(k, { all: true, n: 0, date: null, pos: new Set() })
    const s = st.get(k)
    s.n++; s.pos.add(o.po_no)
    if ((+l.delivered_qty || 0) < +l.qty) s.all = false
    else if (l.delivered_at && (!s.date || l.delivered_at > s.date)) s.date = l.delivered_at
  }
  const prods = []
  for (let i = 0; i < want.length; i += 150) {
    const { data, error } = await supabase.from('production')
      .select('id,hogi,status,shipped_date,changes,csk').eq('customer_code', 'CSK').in('csk->>plnd', want.slice(i, i + 150))
    if (error) throw error
    prods.push(...(data || []))
  }
  const now = new Date().toISOString()
  const today = now.slice(0, 10)
  const patches = []
  for (const r of prods) {
    const s = st.get(String(r.csk?.plnd || ''))
    const ch = Array.isArray(r.changes) ? r.changes : []
    const last = ch[ch.length - 1]
    if (s && s.n && s.all && r.status !== '완료') {
      const po = [...s.pos].join(', ')
      patches.push({ id: r.id, hogi: r.hogi, kind: 'done', v: {
        status: '완료', shipped_date: r.shipped_date || s.date || today, updated_at: now,
        changes: [...ch, { type: '납품완료', msg: `수주대장 납품 반영 (${po}) — 이전 상태 ${r.status || 'PO접수'}`, src: '수주대장', prev: r.status || 'PO접수', prevShip: r.shipped_date || null, by: meName || null, at: now }],
      } })
    } else if (!(s && s.n && s.all) && r.status === '완료' && last?.src === '수주대장' && last?.type === '납품완료') {
      patches.push({ id: r.id, hogi: r.hogi, kind: 'undone', v: {
        status: last.prev || '납품대기', shipped_date: last.prevShip || null, updated_at: now,
        changes: [...ch, { type: '납품취소', msg: `수주대장 납품 취소로 되돌림 — ${last.prev || '납품대기'}`, src: '수주대장', by: meName || null, at: now }],
      } })
    }
  }
  await pool(patches, (p) => supabase.from('production').update(p.v).eq('id', p.id))
  patches.forEach((p) => out[p.kind].push(p.hogi))
  if (patches.length) logActivity('update', 'production', [...out.done, ...out.undone].slice(0, 5).join(', '), `수주대장 납품 → CSK 생산관리 완료 ${out.done.length} · 되돌림 ${out.undone.length}`, null, 'CSK')
  return out
}
// 고른 줄 중 CSK 의 Plnd 번호
export const cskPlndsOf = (ls) => [...new Set((ls || []).filter((l) => (l.o?.customer_code || l.customer_code) === 'CSK' && l.plnd_no).map((l) => String(l.plnd_no)))]
// 결과 한 줄 안내 — 「생산관리 JS2610-46 · 47 완료」
export const cskProdMsg = (r) => [
  r?.done?.length ? `생산관리 ${r.done.slice(0, 3).join(' · ')}${r.done.length > 3 ? ` 외 ${r.done.length - 3}` : ''} 완료` : '',
  r?.undone?.length ? `생산관리 ${r.undone.slice(0, 3).join(' · ')}${r.undone.length > 3 ? ` 외 ${r.undone.length - 3}` : ''} 완료 취소` : '',
].filter(Boolean).join(' · ')

// date (v4.224.0) — 실제 납품일. 비우면 오늘. 납기(due_date)는 그대로 두고 납품일만 따로 남긴다
export async function markDelivered(lines, delivered, meName, date = null) {
  const now = new Date().toISOString()
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(date || '')) ? date : ymdKST()
  const patchOf = (l) => (delivered ? { delivered_qty: l.qty, delivered_at: day, updated_at: now } : { delivered_qty: 0, delivered_at: null, sales_done_at: null, updated_at: now })
  // 예전엔 한 줄씩 차례로 저장해 100줄이면 100번 기다렸다 — 납품 취소는 한 번에, 납품은 20줄씩 동시에 (v4.90.6)
  if (!delivered) {
    const ids = lines.map((l) => l.id)
    for (let i = 0; i < ids.length; i += 200) {
      const { error } = await supabase.from('pm_order_line').update(patchOf({})).in('id', ids.slice(i, i + 200))
      if (error) throw error
    }
  } else {
    for (let i = 0; i < lines.length; i += 20) {
      const res = await Promise.all(lines.slice(i, i + 20).map((l) => supabase.from('pm_order_line').update(patchOf(l)).eq('id', l.id)))
      const bad = res.find((x) => x.error)
      if (bad) throw bad.error
    }
  }
  const logs = lines.map((l) => ({ order_id: l.order_id, line_key: `${l.line_no}/${l.del_line}`, field: 'delivered', before_val: String(+l.delivered_qty || 0), after_val: delivered ? `${+l.qty} (납품일 ${day})` : '0', source: 'manual', changed_name: meName || null }))
  if (logs.length) { const { error } = await supabase.from('pm_order_change').insert(logs); if (error) throw error }
  if (lines.length) logActivity('update', 'pm_order', poNosOf(lines), `${delivered ? '납품 표시' : '납품 취소'} ${lines.length}품목`, null, custNameOf(lines))
  return { patches: new Map(lines.map((l) => [l.id, patchOf(l)])) }
}
