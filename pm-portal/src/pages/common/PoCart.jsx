import { useState, useMemo, useRef } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../../lib/supabase'
import { createPurchaseOrders } from '../../lib/createPO'
import { must } from '../../lib/db'
import { todayISO } from '../../lib/utils'
import { toastError, toastSuccess } from '../../lib/toast'
import { genPoNumber } from '../../lib/poNumber'
import { refreshProcurement } from '../../lib/refresh'
import VendorPicker from '../../components/VendorPicker'
import { SkelBar } from '../../components/ux/Skeleton'
import { useConfirm } from '../../components/ux/ConfirmDialog'
import Spin from '../../components/ux/Spin'
import { useCustomers } from '../../hooks/useCustomers'
import { PriceModal } from '../../components/PriceBoard'
import { canPrice, MAX_PARTS, VENDOR_NAME, VENDORS, MC } from '../../lib/priceLookup'
import { useMyProfile } from '../../hooks/useProfile'
import { fetchMfrLists } from '../../lib/altMfr'
import { splitMfrs, realPn } from '../../lib/itemMeta'

// 이 기능이 비고에 붙이는 「시세 …」 토막 — 다시 넣을 때 이것만 바꾸고 사람이 적은 글은 둔다 (v4.277.0)
const SHOP_NAMES = [...VENDORS, MC].map((v) => v.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
const PRICE_NOTE = new RegExp(String.raw`\s*·?\s*(?:대체 [^·]* · )?시세 (?:${SHOP_NAMES}) \d{2}/\d{2}(?: · 재고 [\d,]+)?(?: · [\d,]+개로 \(최소 · 구매 단위 · 싼 구간\))?`, 'g')
// 담기함 머리 정렬 (v4.277.0) — 누른 순간의 순서를 고정한다 (구매처를 바꿔도 줄이 튀지 않게 · 다시 누르면 다시 정렬)
const SORTS = {
  no: { label: '장', get: (c, g) => g?.no ?? 999 },
  code: { label: '기준코드', get: (c) => c.items?.std_code || '' },
  vendor: { label: '구매처', get: (c) => c.vendors?.name || '힣' },
  qty: { label: '수량', get: (c) => Number(c.qty) || 0 },
  date: { label: '납기', get: (c) => c.promise_date || '9999' },
  price: { label: '단가', get: (c) => Number(c.unit_price ?? c.items?.purchase_price) || 0 },
  memo: { label: '비고', get: (c) => c.memo || '' },
}

// 발주 담기함 (장바구니) — 자재요청에서 담아 둔 것을 모아 한꺼번에 발주로 등록한다.
//
//   담을 때는 품목의 기본 구매처·필요일이 들어오고, 여기서 구매처·납기·단가를 고친다.
//   등록하면 구매처별로 발주번호 한 장(JS-YYMMDD-NN)으로 묶여 구매발주에 들어간다.
//
//   ⚠ 담은 것은 담은 사람에게만 보인다 (pm_po_cart 의 RLS).
//   ⚠ 발주 줄은 한 번에 insert 한다 — 중간에 실패하면 아무것도 안 들어간다.

// ⚠ pm_po_cart 에는 외래키를 두지 않았다. 그래서 items(...) 처럼 붙여 읽을 수 없어
//   (PostgREST 는 외래키를 보고 조인한다) 품목·구매처는 따로 읽어서 붙인다.
export async function fetchCart() {
  // 담은 순서 그대로 — 한 번에 담은 줄은 created_at 이 같아, id 로 한 번 더 정렬해야 고칠 때마다 순서가 안 바뀐다
  const rows = must(await supabase.from('pm_po_cart').select('*').order('created_at').order('id'), '발주 담기함 조회') || []
  if (!rows.length) return rows
  const itemIds = [...new Set(rows.map((r) => r.item_id).filter(Boolean))]
  const vendIds = [...new Set(rows.map((r) => r.vendor_id).filter(Boolean))]
  const items = itemIds.length
    ? must(await supabase.from('items').select('id,std_code,name,unit,type,manufacturer,manufacturer_code,purchase_price').in('id', itemIds), '품목 조회') || []
    : []
  const vends = vendIds.length
    ? must(await supabase.from('vendors').select('id,name').in('id', vendIds), '구매처 조회') || []
    : []
  const iOf = new Map(items.map((i) => [i.id, i])), vOf = new Map(vends.map((v) => [v.id, v]))
  return rows.map((r) => ({ ...r, items: iOf.get(r.item_id) || null, vendors: vOf.get(r.vendor_id) || null }))
}

// 자재요청 줄을 담는다. rows: pm_request_list 의 줄
export async function addToCart(rows) {
  const items = rows.filter((r) => r.item_id)
  if (!items.length) throw new Error('기준코드가 없는 건은 담을 수 없습니다')
  // 품목 기본 구매처와 최근 매입가를 채워 둔다 (나중에 담기함에서 바꿀 수 있다)
  //   최근 매입가 = items.purchase_price — 입고할 때마다 그 입고 단가로 갱신된다
  const ids = [...new Set(items.map((r) => r.item_id))]
  const master = must(await supabase.from('items').select('id,std_code,vendor_id,purchase_price').in('id', ids), '품목 조회') || []
  const vOf = new Map(master.map((m) => [m.id, m.vendor_id]))
  const pOf = new Map(master.map((m) => [m.id, m.purchase_price]))
  // 고객사 — 요청에 있으면 그것, 없으면 고객사 코드로, 그것도 없으면 품목이 속한 BOM 기준
  const codes = [...new Set(items.map((r) => r.customer_code).filter(Boolean))]
  const csOf = new Map()
  if (codes.length) {
    const cs = must(await supabase.from('customers').select('id,code').in('code', codes), '고객사 조회') || []
    cs.forEach((c) => csOf.set(c.code, c.id))
  }
  const bomOf = new Map()
  const needBom = items.filter((r) => !r.customer_id && !csOf.get(r.customer_code)).map((r) => r.item_id)
  if (needBom.length) {
    const bs = must(await supabase.from('bom').select('item_id,customer_id').in('item_id', [...new Set(needBom)]), 'BOM 조회') || []
    bs.forEach((b) => { if (!bomOf.has(b.item_id)) bomOf.set(b.item_id, b.customer_id) })
  }
  // 그래도 없으면 기준코드 접두(AX- · ED- · CS- · VM-)로 (v4.161.0)
  const codeOf = new Map(master.map((m) => [m.id, m.std_code]))
  const PFX = [['AX-', 'ax'], ['ED-', 'ed'], ['CS-', 'csk'], ['VM-', 'vm']]
  const pfxCs = (code) => { const hit = PFX.find(([p]) => String(code || '').toUpperCase().startsWith(p)); return hit ? hit[1] : null }
  const pfxCodes = [...new Set(items.filter((r) => !r.customer_id && !csOf.get(r.customer_code) && !bomOf.get(r.item_id)).map((r) => pfxCs(codeOf.get(r.item_id))).filter(Boolean))]
  const pfxOf = new Map()
  if (pfxCodes.length) {
    const cs = must(await supabase.from('customers').select('id,code').in('code', pfxCodes), '고객사 조회') || []
    cs.forEach((c) => pfxOf.set(c.code, c.id))
  }
  const payload = items.map((r) => ({
    request_id: r.id, item_id: r.item_id,
    customer_id: r.customer_id || csOf.get(r.customer_code) || bomOf.get(r.item_id) || pfxOf.get(pfxCs(codeOf.get(r.item_id))) || null,
    vendor_id: vOf.get(r.item_id) || null,
    // 일부 불출된 요청은 남은 수량만 담는다 (v4.123.0 부분 불출)
    qty: (Number(r.qty) || 0) - (Number(r.issued_qty) || 0) > 0 ? (Number(r.qty) || 0) - (Number(r.issued_qty) || 0) : (Number(r.qty) || 0),
    promise_date: r.need_date || null,
    unit_price: pOf.get(r.item_id) ?? null,
    memo: `자재요청 ${r.req_no || ''}${r.purpose ? ' · ' + r.purpose : ''}`.trim(),
  }))
  must(await supabase.from('pm_po_cart').insert(payload), '발주 담기')
  return { added: payload.length, skipped: rows.length - items.length }
}

// 품목 줄을 바로 담는다 — 소요량 조회에서 고른 품목 (v4.72.0)
//   lines: [{ item_id, customer_id, qty, memo, vendor_id?, promise_date? }]
//   구매처를 안 주면 품목 기본 구매처 · 단가는 최근 매입가로 채운다 (담기함에서 바꿀 수 있다)
export async function addItemsToCart(lines) {
  const items = (lines || []).filter((l) => l.item_id)
  if (!items.length) throw new Error('담을 품목이 없습니다')
  const ids = [...new Set(items.map((l) => l.item_id))]
  const master = []
  for (let i = 0; i < ids.length; i += 300) {
    master.push(...(must(await supabase.from('items').select('id,vendor_id,purchase_price').in('id', ids.slice(i, i + 300)), '품목 조회') || []))
  }
  const mOf = new Map(master.map((m) => [m.id, m]))
  const payload = items.map((l) => ({
    request_id: null, item_id: l.item_id, customer_id: l.customer_id || null,
    vendor_id: l.vendor_id || mOf.get(l.item_id)?.vendor_id || null,
    qty: Number(l.qty) || 0, promise_date: l.promise_date || null,
    unit_price: mOf.get(l.item_id)?.purchase_price ?? null,
    memo: l.memo || null,
  }))
  must(await supabase.from('pm_po_cart').insert(payload), '발주 담기')
  return { added: payload.length }
}

const n = (v) => (Number(v) || 0).toLocaleString('ko-KR')

export default function PoCart({ open, onClose }) {
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [bulkVendor, setBulkVendor] = useState('')
  const [bulkDate, setBulkDate] = useState('')
  const [ask, confirmEl] = useConfirm()   // 브라우저 기본 확인 창 대신 포털 확인 창 (v4.104.0)
  const { data: priceMe } = useMyProfile()
  const [price, setPrice] = useState(null)      // 시세 창 (v4.267.0)
  const [priceBusy, setPriceBusy] = useState(false)
  const [sort, setSort] = useState(null)        // { k, dir, order: [id…] } — 없으면 담은 순서
  const { data: cart = [], isLoading } = useQuery({ queryKey: ['poCart'], queryFn: fetchCart, enabled: !!open })
  const { data: customers = [] } = useCustomers()   // 담기함에서 고객사 고르기 (v4.161.0)
  const [bulkCs, setBulkCs] = useState('')

  // 발주서 묶음 (구매처별) — 등록할 때 · 요약 칩에만 쓴다. 목록은 담은 순서 그대로 한 표 (v4.78.1)
  //   예전엔 구매처별로 표를 나눠, 구매처를 바꿀 때마다 줄이 다른 묶음으로 튀어 위치가 바뀌었다.
  const groups = useMemo(() => {
    const m = new Map()
    for (const c of cart) {
      const k = c.vendor_id || '__none'
      if (!m.has(k)) m.set(k, { key: k, name: c.vendors?.name || '구매처 미지정', none: !c.vendor_id, rows: [] })
      m.get(k).rows.push(c)
    }
    return [...m.values()].map((g, i) => ({ ...g, no: i + 1 }))
  }, [cart])
  const noOf = useMemo(() => new Map(groups.map((g) => [g.key, g])), [groups])
  const sortBy = (k) => {
    if (!k) { setSort(null); return }
    const dir = sort?.k === k ? -sort.dir : 1
    const get = SORTS[k].get
    const order = [...cart].sort((a, b) => {
      const x = get(a, noOf.get(a.vendor_id || '__none')), y = get(b, noOf.get(b.vendor_id || '__none'))
      return (typeof x === 'number' ? x - y : String(x).localeCompare(String(y), 'ko', { numeric: true })) * dir
    }).map((r) => r.id)
    setSort({ k, dir, order })
  }
  const shown = useMemo(() => {
    if (!sort) return cart
    const at = new Map(sort.order.map((id, i) => [id, i]))
    return [...cart].sort((a, b) => (at.get(a.id) ?? 1e9) - (at.get(b.id) ?? 1e9))   // 새로 담은 줄은 맨 뒤
  }, [cart, sort])

  // 시세에서 고른 단가를 담기함에 (v4.277.0) — 구매처 · 단가(원화) · 살 수량(최소 · 구매 단위 · 더 싼 구간) · 비고에 근거
  //   업체 약관 — 고른 한 건만 담기함에 남긴다 (시세 결과 전체는 저장하지 않음)
  async function applyPrices(list) {
    setPriceBusy(true)
    try {
      // 포털 구매처 — 시세 보기와 같은 이름 규칙으로 하나만 맞을 때 (디지키 · 마우저 · ONLINECOMPONENT · ARROW · 엘리먼트 · MCMASTERCARR)
      const vs = must(await supabase.from('vendors').select('id,name'), '구매처 조회') || []
      const vidOf = (id) => { const h = vs.filter((v) => VENDOR_NAME[id]?.test(String(v.name || '').trim())); return h.length === 1 ? h[0].id : null }
      const md = todayISO().slice(5).replace('-', '/')
      const jobs = [], noVendor = []
      let lines = 0, save = 0
      // 같은 품목을 원래 품번 · 대체품 둘 다 골랐으면 살 수량 총액이 싼 쪽 하나만
      const best = new Map()
      for (const p of list) {
        const id = String(p.row.key).replace(/^i/, '').replace(/~alt\d+$/, '')
        const cost = p.krw * Math.max(Number(p.offer?.at?.buy) || 0, Number(p.row.qty) || 0)
        if (!best.has(id) || cost < best.get(id).cost) best.set(id, { p, cost })
      }
      if (best.size < list.length) toastError('같은 품목을 두 곳 이상 골라 총액이 싼 쪽 하나만 넣었습니다')
      for (const { p } of best.values()) {
        const itemId = String(p.row.key).replace(/^i/, '').replace(/~alt\d+$/, '')
        const rows = cart.filter((x) => String(x.item_id) === itemId)
        if (!rows.length) continue
        const vid = vidOf(p.vendor.id)
        if (!vid) noVendor.push(p.vendor.name)
        const total = rows.reduce((a, x) => a + (Number(x.qty) || 0), 0)
        const buy = Math.max(Number(p.offer?.at?.buy) || 0, Number(p.row.qty) || 0, total)
        const extra = buy - total
        const why = `${p.row.alt ? `대체 ${p.row.mpn}${p.row.mfr ? ` (${p.row.mfr})` : ''} · ` : ''}시세 ${p.vendor.name} ${md}${p.offer?.stock != null ? ` · 재고 ${Number(p.offer.stock).toLocaleString('ko-KR')}` : ''}${extra > 0 ? ` · ${buy.toLocaleString('ko-KR')}개로 (최소 · 구매 단위 · 싼 구간)` : ''}${p.warn ? ` · ⚠ ${p.warn}` : ''}`
        // 총액 비교 — 지금(지금 단가 × 담은 수량) ↔ 바꾼 뒤(시세 단가 × 살 수량)
        const old0 = Number(rows[0].unit_price ?? rows[0].items?.purchase_price)
        if (old0 > 0) save += rows.reduce((a, x) => a + (Number(x.unit_price ?? x.items?.purchase_price) || 0) * (Number(x.qty) || 0), 0) - p.krw * buy
        rows.forEach((x, i) => {
          const keep = String(x.memo || '').replace(PRICE_NOTE, '').trim()
          const memo = `${keep}${keep ? ' · ' : ''}${why}`.slice(0, 300)
          jobs.push(supabase.from('pm_po_cart').update({
            unit_price: p.krw, ...(vid ? { vendor_id: vid } : {}), memo,
            ...(i === 0 && extra > 0 ? { qty: (Number(x.qty) || 0) + extra } : {}),
            updated_at: new Date().toISOString(),
          }).eq('id', x.id))
          lines++
        })
      }
      const res = await Promise.all(jobs)
      const bad = res.find((r) => r.error)
      reload()
      if (bad) throw bad.error
      toastSuccess(`${best.size}품목 · ${lines}줄에 시세 단가를 넣었습니다${save > 1 ? ` · 지금 단가보다 약 ${Math.round(save).toLocaleString('ko-KR')}원 덜 듦` : save < -1 ? ` · 지금 단가보다 약 ${Math.round(-save).toLocaleString('ko-KR')}원 더 듦` : ''}`)
      if (noVendor.length) toastError(`포털에 구매처가 없어 단가만 넣음: ${[...new Set(noVendor)].join(', ')}`)
      setPrice(null)
    } catch (e) { toastError('시세 단가를 넣지 못했습니다: ' + e.message) }
    finally { setPriceBusy(false) }
  }

  const reload = () => qc.invalidateQueries({ queryKey: ['poCart'] })

  async function patch(id, patchObj) {
    try {
      must(await supabase.from('pm_po_cart').update({ ...patchObj, updated_at: new Date().toISOString() }).eq('id', id), '담기함 수정')
      reload()
    } catch (e) { toastError(e.message) }
  }
  // 발주는 만들었는데 담기함 비우기가 실패한 줄 — 다시 「발주 등록」을 눌러 같은 발주가 또 생기지 않게 막는다 (v4.253.4)
  const registered = useRef(new Set())
  async function remove(ids, opt = {}) {
    if (!ids.length) return
    if (opt.all && !(await ask({ title: `담기함 ${ids.length}줄을 모두 비울까요?`, desc: '구매처 · 단가 · 납기를 채워 둔 것도 같이 지워집니다.', okText: '전부 비우기', danger: true }))) return
    try {
      must(await supabase.from('pm_po_cart').delete().in('id', ids), '담기함 삭제')
      ids.forEach((id) => registered.current.delete(id))
      reload(); toastSuccess(`${ids.length}줄 뺐습니다`)
    } catch (e) { toastError(e.message) }
  }
  async function applyBulk(field, value) {
    if (!cart.length || !value) return
    try {
      const ids = (field === 'customer_id' ? cart.filter((c) => !c.customer_id) : cart).map((c) => c.id)   // 고객사는 빈 줄만
      if (!ids.length) return
      must(await supabase.from('pm_po_cart').update({ [field]: value, updated_at: new Date().toISOString() })
        .in('id', ids), '일괄 수정')
      reload(); toastSuccess(field === 'vendor_id' ? '구매처를 모두 바꿨습니다' : field === 'customer_id' ? `고객사가 없던 ${ids.length}줄에 고객사를 넣었습니다` : '납기를 모두 바꿨습니다')
    } catch (e) { toastError(e.message) }
  }

  // 발주 등록 — 구매처별로 발주번호 한 장
  async function register() {
    if (!cart.length) return
    const again = cart.filter((c) => registered.current.has(c.id))
    if (again.length) { toastError(`이미 발주로 등록한 줄이 ${again.length}개 남아 있습니다 (담기함 비우기 실패) — 「전부 비우기」로 비운 뒤 다시 담아 주세요`); return }
    const noQty = cart.filter((c) => !(Number(c.qty) > 0))
    if (noQty.length) { toastError(`수량이 없는 줄이 ${noQty.length}개 있습니다`); return }
    const noCs = cart.filter((c) => !c.customer_id)
    if (noCs.length) { toastError(`고객사가 없는 줄이 ${noCs.length}개 있습니다 — 줄마다 빨간 「고객사」 칸에서 고르거나 위 「고객사 없는 줄 일괄」에서 골라 주세요`); return }
    if (!(await ask({ title: `${cart.length}줄을 발주로 등록할까요?`,
      desc: `구매처별로 ${groups.length}장으로 묶여 등록되고(발주번호는 「⚡ 이카운트로 보내기」 때 들어감) 담기함은 비워집니다. 자재요청에서 담은 줄은 그 요청이 「처리중 · 발주」로 바뀝니다.`,
      items: groups.slice(0, 5).map((g) => `${g.no}장 · ${g.name} · ${g.rows.length}줄`), more: Math.max(0, groups.length - 5),
      okText: '발주 등록' }))) return
    setBusy(true)
    try {
      const order_date = todayISO()
      const rows = []
      // 발주번호는 한 번만 따고 묶음마다 하나씩 올린다.
      //   ⚠ 줄은 맨 끝에 한 번에 넣으므로, 묶음마다 다시 따면 DB 에 아직 없어 같은 번호가 나온다.
      const first = await genPoNumber(order_date)
      const m = String(first).match(/^(.*-)(\d+)$/)
      const nextNo = (i) => (m ? m[1] + String(Number(m[2]) + i).padStart(2, '0') : first)
      for (let gi = 0; gi < groups.length; gi++) {
        const g = groups[gi], po_number = nextNo(gi)
        for (const c of g.rows) {
          rows.push({
            customer_id: c.customer_id, item_id: c.item_id, vendor_id: c.vendor_id || null,
            order_type: 'purchase', type: c.items?.type || '자재', status: '진행중',
            po_number, qty_ordered: Number(c.qty), qty_received: 0,
            order_date, promise_date: c.promise_date || null,
            // 단가를 안 넣었으면 최근 매입가 (예전에 담아 둔 줄도)
            unit_price: c.unit_price === null || c.unit_price === ''
              ? (c.items?.purchase_price ?? null) : Number(c.unit_price),
            memo: c.memo || null,
          })
        }
      }
      // 발주 만들기는 공용(lib/createPO)으로 — 발주번호는 위에서 구매처별로 이미 붙였다
      const { made } = await createPurchaseOrders(rows, { log: '발주 담기함에서 등록' })
      // 자재요청 줄을 처리중으로 (담을 때 연결해 둔 요청만)
      const poOf = new Map()
      made.forEach((p) => { if (!poOf.has(p.item_id)) poOf.set(p.item_id, p.id) })
      const reqRows = cart.filter((c) => c.request_id)
      for (const c of reqRows) {
        const { error } = await supabase.from('pm_material_request')
          .update({ status: '처리중', handle_type: '발주', po_id: poOf.get(c.item_id) || null, handled_at: new Date().toISOString() })
          .eq('id', c.request_id)
        if (error) toastError(`자재요청 상태 반영 실패 (${c.request_id}) — ${error.message}`)
      }
      cart.forEach((c) => registered.current.add(c.id))
      // 발주는 이미 들어갔다 — 비우기가 실패해도 발주 등록은 성공으로 알리고, 남은 줄은 다시 등록 못 하게 막는다
      const { error: delErr } = await supabase.from('pm_po_cart').delete().in('id', cart.map((c) => c.id))
      if (delErr) toastError(`발주는 등록됐는데 담기함 비우기 실패 — 같은 발주가 또 생기지 않게 「전부 비우기」로 비워 주세요 (${delErr.message})`)
      else cart.forEach((c) => registered.current.delete(c.id))
      toastSuccess(`발주 ${rows.length}줄 · 발주서 ${groups.length}장 등록`)
      reload()
      refreshProcurement(qc)
      qc.invalidateQueries({ queryKey: ['materialRequests'] })
      onClose?.()
    } catch (e) { toastError('발주 등록 실패: ' + e.message) }
    finally { setBusy(false) }
  }

  if (!open) return null
  return (<>
    {confirmEl}
    {price && <PriceModal title="🔎 담기함 시세" desc="업체마다 살 수량(최소 · 구매 단위)으로 원화 단가를 비교해 가장 싼 곳이 기본으로 골라집니다 · 「지금」은 담기함 단가. 수량을 바꾸면 더 싼 구간도 볼 수 있습니다. 넣을 품목을 체크하고 「담기함에 넣기」 — 구매처 · 단가 · 수량 · 비고가 바뀝니다."
      rows={price} onClose={() => setPrice(null)} pick={{ label: '담기함에 넣기', busy: priceBusy, onPick: applyPrices }} />}
    <div className="fixed inset-0 bg-black/40 flex items-start justify-center z-50 p-4 overflow-auto">
      <div className="bg-white rounded-2xl w-full max-w-6xl my-6" onClick={(e) => e.stopPropagation()}>
        {/* 머리 */}
        <div className="px-5 pt-5 pb-3 border-b border-slate-100">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h3 className="text-base font-bold text-slate-900">🛒 발주 담기함</h3>
              <p className="text-xs text-slate-400 mt-0.5">
                담아 둔 것을 구매처·납기·단가까지 채워서 한꺼번에 발주로 등록합니다. 담은 것은 나에게만 보입니다.
              </p>
            </div>
            <button onClick={onClose} className="text-slate-300 hover:text-slate-500 text-xl leading-none">×</button>
          </div>
          {/* 일괄 */}
          <div className="flex items-end gap-3 flex-wrap mt-3">
            <div className="w-56">
              <label className="block text-[11px] font-bold text-slate-500 mb-1">구매처 일괄 지정</label>
              <VendorPicker value={bulkVendor} onChange={(id) => { setBulkVendor(id); if (id) applyBulk('vendor_id', id) }} />
            </div>
            <div>
              <label className="block text-[11px] font-bold text-slate-500 mb-1">납기 일괄 지정</label>
              <input type="date" value={bulkDate}
                onChange={(e) => { setBulkDate(e.target.value); if (e.target.value) applyBulk('promise_date', e.target.value) }}
                className="px-3 py-2 text-sm border border-slate-200 rounded-lg" />
            </div>
            {cart.some((c) => !c.customer_id) && <div>
              <label className="block text-[11px] font-bold text-rose-600 mb-1">고객사 없는 줄 일괄 ({cart.filter((c) => !c.customer_id).length})</label>
              <select value={bulkCs} onChange={(e) => { setBulkCs(e.target.value); if (e.target.value) applyBulk('customer_id', e.target.value).then(() => setBulkCs('')) }} data-cart-bulk-cs
                className="px-3 py-2 text-sm border border-rose-300 bg-rose-50/40 rounded-lg">
                <option value="">고객사 고르기</option>
                {customers.map((cu) => <option key={cu.id} value={cu.id}>{cu.name}</option>)}
              </select>
            </div>}
            {canPrice(priceMe) && <button type="button" disabled={!cart.some((c) => c.items?.manufacturer_code)} data-cart-price
              onClick={async () => {
                const by = new Map()
                cart.filter((c) => c.items?.manufacturer_code).forEach((c) => { const f = by.get(c.item_id); const cur = Number(c.unit_price ?? c.items.purchase_price); if (f) f.qty += Number(c.qty) || 0; else by.set(c.item_id, { key: `i${c.item_id}`, code: c.items.std_code, name: c.items.name, unit: c.items.unit || '', mfr: c.items.manufacturer || '', mpn: String(c.items.manufacturer_code).trim(), qty: Number(c.qty) || 0, price: cur > 0 ? cur : null, note: c.vendors?.name ? `담기함 ${c.vendors.name}` : '' }) })
                const base = [...by.values()].map((r) => ({ ...r, qty: Math.max(1, r.qty) })).slice(0, MAX_PARTS)
                if (by.size > MAX_PARTS) toastError(`한 번에 ${MAX_PARTS}품목까지 — 앞에서부터 ${MAX_PARTS}품목만 조회합니다`)
                // 고객 승인 대체품도 같이 (v4.277.1) — 원래 품번 바로 아래 줄로 · 사용 금지 · 단종은 빼고 · 남는 칸만큼
                let lists = {}
                try { lists = await fetchMfrLists(base.map((r) => r.key.slice(1))) } catch { lists = {} }
                let room = MAX_PARTS - base.length, cut = 0
                const all = base.flatMap((r) => {
                  const alts = splitMfrs({ manufacturer_code: r.mpn }, lists[r.key.slice(1)] || []).alts.filter((m) => realPn(m.mfr_pn))
                  const take = alts.slice(0, Math.max(0, room)); room -= take.length; cut += alts.length - take.length
                  return [r, ...take.map((m, i) => ({ ...r, key: `${r.key}~alt${i}`, code: `${r.code} 대체`, mfr: m.mfr || '', mpn: String(m.mfr_pn).trim(), note: `고객 승인 대체품${m.status ? ` (${m.status})` : ''}`, alt: true }))]
                })
                if (cut) toastError(`대체품 ${cut}개는 한 번에 볼 수 있는 ${MAX_PARTS}줄을 넘어 빠졌습니다 — 담기함을 나눠 보세요`)
                setPrice(all)
              }}
              className="px-3 py-2 text-xs font-bold rounded-lg border border-indigo-200 text-indigo-700 bg-white hover:bg-indigo-50 disabled:opacity-40">🔎 시세</button>}
            <span className="text-xs text-slate-400 ml-auto">
              {cart.length.toLocaleString('ko-KR')}줄 · 발주서 {groups.length}장으로 묶임 (같은 번호끼리 한 장)
            </span>
          </div>
        </div>

        {/* 발주서 요약 — 구매처별 몇 줄 · 몇 장 */}
        {cart.length > 0 && (
          <div data-cart-sum className="px-5 py-2 bg-slate-50 border-b border-slate-100 flex items-center gap-1.5 flex-wrap">
            <span className="text-[11px] font-bold text-slate-500 mr-1">발주서</span>
            {groups.map((g) => (
              <span key={g.key} className={`inline-flex items-center gap-1 pl-1.5 pr-1 py-0.5 rounded-full border text-[11px] ${g.none ? 'border-amber-200 bg-amber-50 text-amber-800' : 'border-slate-200 bg-white text-slate-600'}`}>
                <span className={`min-w-4 h-4 px-0.5 rounded-full text-[11px] font-bold flex items-center justify-center ${g.none ? 'bg-amber-200 text-amber-800' : 'bg-indigo-100 text-indigo-700'}`}>{g.no}</span>
                <b>{g.name}</b> {g.rows.length}줄
                <button onClick={() => remove(g.rows.map((r) => r.id))} title="이 구매처 줄 빼기"
                  className="ml-0.5 w-4 h-4 rounded-full text-slate-300 hover:text-rose-600 hover:bg-rose-50">×</button>
              </span>
            ))}
          </div>
        )}

        {/* 목록 — 한 표 · 담은 순서 고정 (구매처를 바꿔도 줄이 안 움직임) */}
        <div className="max-h-[60vh] overflow-auto">
          {isLoading ? (
            <div className="p-4 space-y-3" data-cart-loading>
              {[0, 1, 2, 3, 4].map((i) => (
                <div key={i} className="flex items-center gap-4" data-skeleton>
                  <SkelBar w={18} h={14} /><div className="space-y-1.5"><SkelBar w={150} /><SkelBar w={110} h={9} /></div>
                  <SkelBar w={140} h={22} /><SkelBar w={50} h={22} /><SkelBar w={110} h={22} /><SkelBar w={80} h={22} />
                </div>
              ))}
            </div>)
            : !cart.length ? <p className="p-10 text-center text-sm text-slate-400">담아 둔 것이 없습니다. 자재요청 · 소요량 조회에서 「🛒 담기」로 담으세요.</p>
              : (
                <table data-cart-table className="w-full text-xs table-fixed">
                  <colgroup>
                    <col className="w-10" /><col className="w-[230px]" /><col className="w-56" /><col className="w-24" />
                    <col className="w-40" /><col className="w-32" /><col /><col className="w-8" />
                  </colgroup>
                  <thead className="sticky top-0 bg-white z-10">
                    <tr className="text-left text-slate-400 border-b border-slate-100" data-cart-head>
                      {[['no', 'px-2 text-center', '같은 번호끼리 발주서 한 장'], ['code', 'px-3', null, '기준코드 / 품명'], ['vendor', 'px-3'], ['qty', 'px-3 text-right'], ['date', 'px-3'], ['price', 'px-3 text-right'], ['memo', 'px-3']].map(([k, cls, tip, label]) => (
                        <th key={k} className={`${cls} py-1.5 font-semibold`} title={tip || undefined}>
                          <button type="button" data-cart-sort={k} onClick={() => sortBy(k)} title="눌러서 정렬 · 한 번 더 누르면 반대로"
                            className={`hover:text-slate-700 ${sort?.k === k ? 'text-indigo-600' : ''}`}>{label || SORTS[k].label}{sort?.k === k ? (sort.dir > 0 ? ' ▲' : ' ▼') : ''}</button>
                        </th>
                      ))}
                      <th className="text-right pr-1">{sort && <button type="button" onClick={() => sortBy(null)} title="담은 순서로" data-cart-sort-reset className="text-[11px] text-slate-400 hover:text-slate-700">↺</button>}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((c) => {
                      const g = noOf.get(c.vendor_id || '__none')
                      return (
                        <tr key={c.id} data-cart-row={c.id} className="border-t border-slate-100 align-top">
                          <td className="px-2 py-2 text-center">
                            <span title={`${g?.name} — 발주서 ${g?.no}`}
                              className={`inline-flex w-5 h-5 rounded-full text-[11px] font-bold items-center justify-center ${g?.none ? 'bg-amber-100 text-amber-800' : 'bg-indigo-100 text-indigo-700'}`}>{g?.no}</span>
                          </td>
                          <td className="px-3 py-2">
                            <div className="font-mono text-indigo-600 truncate">{c.items?.std_code || '-'}</div>
                            <div className="text-[11px] text-slate-500 truncate" title={c.items?.name}>{c.items?.name}</div>
                            <div className="text-[11px] text-slate-400 truncate">
                              {[c.items?.manufacturer, c.items?.manufacturer_code].filter(Boolean).join(' ')}
                            </div>
                            <select value={c.customer_id || ''} onChange={(e) => patch(c.id, { customer_id: e.target.value || null })} data-cart-cs={c.id}
                              title="이 줄의 고객사 — 발주 등록에 필요 (자재요청에 고객사가 비어 있으면 여기서 고름)"
                              className={`mt-1 max-w-[140px] px-1.5 py-0.5 text-[11px] rounded border ${c.customer_id ? 'border-slate-200 text-slate-500' : 'border-rose-300 bg-rose-50 text-rose-600 font-bold'}`}>
                              <option value="">고객사 고르기</option>
                              {customers.map((cu) => <option key={cu.id} value={cu.id}>{cu.name}</option>)}
                            </select>
                          </td>
                          <td className="px-3 py-2">
                            <VendorPicker value={c.vendor_id || ''} onChange={(id) => patch(c.id, { vendor_id: id || null })} />
                          </td>
                          <td className="px-3 py-2 text-right">
                            <input key={`q${c.id}-${c.qty}`} type="number" defaultValue={c.qty} min="0"
                              onBlur={(e) => Number(e.target.value) !== Number(c.qty) && patch(c.id, { qty: Number(e.target.value) })}
                              className="w-20 px-2 py-1.5 text-sm text-right border border-slate-200 rounded-lg" />
                            <div className="text-[11px] text-slate-400 mt-0.5">{c.items?.unit || 'EA'}</div>
                          </td>
                          <td className="px-3 py-2">
                            <input type="date" defaultValue={c.promise_date || ''}
                              onChange={(e) => patch(c.id, { promise_date: e.target.value || null })}
                              className="w-full px-2 py-1.5 text-sm border border-slate-200 rounded-lg" />
                          </td>
                          <td className="px-3 py-2 text-right">
                            <input key={`p${c.id}-${c.unit_price}`} type="number" defaultValue={c.unit_price ?? c.items?.purchase_price ?? ''} step="0.01"
                              onBlur={(e) => {
                                const v = e.target.value === '' ? null : Number(e.target.value)
                                if (v !== (c.unit_price ?? null)) patch(c.id, { unit_price: v })
                              }}
                              className={`w-24 px-2 py-1.5 text-sm text-right border border-slate-200 rounded-lg ${c.unit_price == null && c.items?.purchase_price != null ? 'text-slate-400' : ''}`} />
                            {c.items?.purchase_price != null && (
                              <div className="text-[11px] text-slate-400 mt-0.5" title="입고할 때마다 갱신되는 최근 매입 단가">
                                최근 매입 {n(c.items.purchase_price)}
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-2">
                            <input key={`m${c.id}-${c.memo}`} defaultValue={c.memo || ''} title={c.memo || ''}
                              onBlur={(e) => e.target.value !== (c.memo || '') && patch(c.id, { memo: e.target.value || null })}
                              className="w-full px-2 py-1.5 text-sm border border-slate-200 rounded-lg" />
                          </td>
                          <td className="px-2 py-2">
                            <button onClick={() => remove([c.id])} className="text-slate-300 hover:text-rose-600">×</button>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              )}
        </div>

        {/* 발 */}
        <div className="px-5 py-3 border-t border-slate-100 flex items-center gap-2 flex-wrap">
          <span className="text-xs text-slate-400">
            등록하면 구매처별로 발주서가 나뉘고(번호는 이카운트로 보낼 때), 담기함은 비워집니다.
          </span>
          <button onClick={() => remove(cart.map((c) => c.id), { all: true })} disabled={!cart.length || busy}
            className="ml-auto px-3 py-1.5 text-xs font-bold rounded-lg border border-slate-200 text-slate-500 disabled:opacity-40">전부 비우기</button>
          <button onClick={onClose}
            className="px-3 py-1.5 text-xs font-bold rounded-lg border border-slate-200 text-slate-600">닫기</button>
          <button onClick={register} disabled={!cart.length || busy}
            className="px-4 py-1.5 text-xs font-bold rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-40">
            {busy ? <span className="inline-flex items-center gap-1.5"><Spin />등록 중…</span> : `발주 등록 (${n(cart.length)}줄 · ${groups.length}장)`}
          </button>
        </div>
      </div>
    </div>
  </>)
}
