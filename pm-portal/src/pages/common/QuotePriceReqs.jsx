// 📥 영업 견적 단가 요청 — 품목 단가 등록 화면 위쪽 (v4.99.2)
//   영업이 견적 접수(매출견적 › 견적 접수 현황)에서 「💲 구매자재에 단가 요청」한 건의 「단가 없는 부품」을 모아 보여 준다.
//   부품마다 「단가 넣기」 → 아래 한 품목 입력칸에 채움. 등록한 뒤 「🔍 다시 점검」을 누르면 견적 접수에 반영되고,
//   요청 건의 부품이 모두 준비되면 「단가 요청 끝」이 저절로 찍힌다 (rfq.js syncPriceDone).
//   v4.128.0 — 부품마다 「🚫 견적 불가」(수급 불가 · 단종 …) — 「그 부품만」 단가 요청에서 뺀다 (부품별 · nq_parts)
//              같은 품목의 다른 부품은 계속 단가를 받는다 (견적은 못 내도 확인은 해 둔다)
//              견적 품목은 「부품 견적 불가 — 영업 확인」 단계로 넘어가 영업이 정리한다. 접수는 저절로 닫지 않는다
//              (v4.127.x 는 부품 하나에 품목 전체를 견적 불가로 만들어 다른 부품까지 목록에서 빠졌다)
//   v4.176.0 — 부품마다 「견적 특이사항」(MOQ · 납기 · 단종 예정 …) — 품목에 붙어(pm_item_quote_note) 다음 견적에도 따라가고,
//              영업이 견적 작성에서 품목을 넣으면 그 줄 「비고」에 자동으로 들어간다 (lib/quoteNote)
//   v4.177.0 — 특이사항은 아래 「단가 넣기」 입력칸에서 단가와 같이 적는다 (단가를 넣으면 이 목록에서 줄이 빠져 못 적었다)
//              여기서는 적어 둔 것만 보여 준다. 견적 불가 부품은 「🗑 목록에서 지우기」로 이 목록에서만 안 보이게
//   v4.308.11 — 부품마다 체크 → 「같은 사유로 🚫 견적 불가」 한꺼번에 (교한 요청 · 목록이 많을 때). 처리 뒤 「↩ 되돌리기」
import { useState, useMemo, useEffect } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../../lib/supabase'
import { todayISO, kst } from '../../lib/utils'
import { toastError, toastSuccess } from '../../lib/toast'
import { useMyProfile, canEdit } from '../../hooks/useProfile'
import { isOpenLine, checkRfq, dday, NOQUOTES, setPartNoquote, hidePartNoquote, missCodes, nqParts, savePastePrice } from '../master/rfq'
import { isPasteKey, keyLabel, pasteKey } from '../../lib/quotePartsPaste'
import { SkelBar } from '../../components/ux/Skeleton'
import Spin from '../../components/ux/Spin'
import { fetchQuoteNotes } from '../../lib/quoteNote'
import { useConfirm } from '../../components/ux/ConfirmDialog'
import { PriceModal, krwTxt, rawTxt } from '../../components/PriceBoard'
import { canPrice, MAX_PARTS, VENDOR_NAME } from '../../lib/priceLookup'
import { saveQuotes, autoLtOf } from '../../lib/quoteBulk'
import { useUndo } from '../../components/UndoBar'

const n = (v) => Number(v || 0).toLocaleString('ko-KR')
const md = (d) => (d ? kst(d).slice(5, 10).replace('-', '/') : '')
const CS = { ax: 'AXCELIS', ed: 'Edwards', vm: 'VM', csk: 'CSK' }
const csName = (c) => CS[String(c || '').toLowerCase()] || String(c || '')
const ITEM_COLS = 'id, std_code, name, type, unit, lt_weeks, purchase_price, manufacturer, manufacturer_code'

export const PRICE_REQ_KEY = ['quotePriceReqs']

// 진행 중 · 단가 요청함 · 요청 끝 아님 — 그 건의 보류 · 제출 안 한 품목의 단가 없는 부품
export async function fetchPriceReqs() {
  const { data: rs, error } = await supabase.from('pm_rfq').select('*')
    .eq('status', '진행').not('price_req_at', 'is', null).is('price_done_at', null)
  if (error) throw error
  const reqs = (rs || []).sort((a, b) => String(a.due_date || '9999').localeCompare(String(b.due_date || '9999')))
  if (!reqs.length) return { reqs: [], parts: [], nqs: [] }
  const { data: ls, error: e2 } = await supabase.from('pm_rfq_line').select('*').in('rfq_id', reqs.map((r) => r.id))
  if (e2) throw e2
  const byRfq = new Map(reqs.map((r) => [r.id, { ...r, lines: [] }]))
  ;(ls || []).forEach((l) => byRfq.get(l.rfq_id)?.lines.push(l))
  const full = [...byRfq.values()]

  // 부품(품번) → 어느 요청 · 어느 품목에서 나왔나
  const map = new Map()
  const nqMap = new Map()   // 견적 불가로 표시한 부품 — 아래에 따로 (해제할 수 있게)
  for (const r of full) {
    for (const l of r.lines.filter(isOpenLine)) {
      for (const x of nqParts(l)) {
        const k = String(x.code || '').trim()
        if (!k || !(l.noprice_codes || []).includes(k)) continue   // 그 사이 단가가 들어온 부품은 뺌
        if (x.hidden) continue                                       // 구매자재가 목록에서 지운 것 (v4.177.0)
        if (!nqMap.has(k)) nqMap.set(k, { code: k, reason: x.reason, memo: x.memo, by: x.by, at: x.at, from: [] })
        nqMap.get(k).from.push({ rfq: r, line: l })
      }
      for (const code of missCodes(l)) {
        const k = String(code || '').trim()
        if (!k) continue
        if (!map.has(k)) map.set(k, { code: k, item: null, paste: null, from: [] })
        const e = map.get(k)
        e.from.push({ rfq: r, line: l })
        // 부품표 부품(포털에 없는 품번 · v4.149.0) — 제조사 · 제조사품번 · 품명은 견적 품목의 부품표에서
        if (isPasteKey(k) && !e.paste) e.paste = (l.paste_parts?.parts || []).find((x) => pasteKey(x) === k) || null
      }
    }
  }
  const codes = [...map.keys()].filter((k) => !isPasteKey(k))
  for (let i = 0; i < codes.length; i += 150) {
    const { data: its, error: e3 } = await supabase.from('items').select(`${ITEM_COLS}, vendors(name)`).in('std_code', codes.slice(i, i + 150))
    if (e3) throw e3
    ;(its || []).forEach((it) => { const p = map.get(it.std_code); if (p) p.item = it })
  }
  // 견적 특이사항 (v4.176.0) — 표가 없으면(SQL 전) 비어 있다
  const notes = await fetchQuoteNotes([...map.values()].map((p) => p.item?.id))
  const parts = [...map.values()].map((p) => ({
    ...p,
    note: (p.item?.id && notes.get(p.item.id)) || null,
    priced: Number(p.item?.purchase_price) > 0,
    due: p.from.map((f) => f.rfq.due_date).filter(Boolean).sort()[0] || null,
  })).sort((a, b) => (a.priced - b.priced) || String(a.due || '9999').localeCompare(String(b.due || '9999')) || a.code.localeCompare(b.code))
  return { reqs: full, parts, nqs: [...nqMap.values()].sort((a, b) => a.code.localeCompare(b.code)) }
}

export default function QuotePriceReqs({ onPick }) {
  const qc = useQueryClient()
  const { data: profile } = useMyProfile()
  const editable = !!profile && canEdit(profile)
  const today = todayISO()
  const { data, isLoading, error } = useQuery({ queryKey: PRICE_REQ_KEY, queryFn: fetchPriceReqs, staleTime: 30 * 1000 })
  const [open, setOpen] = useState(true)
  const [onlyLeft, setOnlyLeft] = useState(true)
  const [busy, setBusy] = useState(false)
  const [nq, setNq] = useState(null)   // 견적 불가 입력 중 — { code, reason, memo }
  const [nqBusy, setNqBusy] = useState(false)
  const [pin, setPin] = useState({})          // 부품표 부품 단가 입력 중 { 키: '1200' } (v4.149.0)
  const [pinBusy, setPinBusy] = useState(null)
  const [ask, confirmEl] = useConfirm()
  const [price, setPrice] = useState(null)      // 시세 창 (v4.267.0)
  const [priceBusy, setPriceBusy] = useState(false)
  const [chk, setChk] = useState(() => new Set())   // 한꺼번에 견적 불가할 부품 (v4.308.11)
  const [bulk, setBulk] = useState({ reason: '수급 불가', memo: '' })
  const { remember, bar: undoBar } = useUndo()

  // 🔎 시세 — 남은 부품 중 제조사품번이 있는 것. 수량은 부품표면 대당 × 견적 수량, 품목이면 견적 수량(대당을 몰라 화면에서 고침)
  const priceRow = (p) => {
    const mpn = String(p.item?.manufacturer_code || p.paste?.mpn || '').trim()
    if (!mpn) return null
    const lines = [...new Map(p.from.map((f) => [f.line.id, f.line])).values()]
    // 부품표는 그 견적 품목 자기 부품표의 대당 수량으로 (같은 부품이 여러 줄이면 더함)
    const per = (l) => (!p.paste ? 1 : (l.paste_parts?.parts || []).filter((x) => pasteKey(x) === p.code).reduce((a, x) => a + (Number(x.qty) || 0), 0) || 1)
    const qty = Math.max(1, ...lines.map((l) => Math.ceil((Number(l.qty) || 1) * per(l))))
    return { key: p.code, part: p, code: p.paste ? keyLabel(p.code) : p.code, name: p.item?.name || p.paste?.name || '', unit: p.item?.unit || p.paste?.unit || '', mfr: p.item?.manufacturer || p.paste?.maker || '', mpn, qty, price: p.priced ? Number(p.item.purchase_price) : null, note: p.paste ? '부품표' : '' }
  }
  function openPrice(list) {
    const rs = list.map(priceRow).filter(Boolean)
    if (!rs.length) { toastError('제조사품번이 있는 부품이 없습니다'); return }
    if (rs.length > MAX_PARTS) toastError(`한 번에 ${MAX_PARTS}품목까지 — 회신 기한이 빠른 ${MAX_PARTS}품목만 조회합니다`)
    setPrice(rs.slice(0, MAX_PARTS))
  }
  // 고른 단가를 영업 견적에 — 품목은 매입가 · 견적 이력, 부품표는 그 견적 안에. 그 뒤 다시 점검해 견적 접수에 반영
  async function sendPrices(list) {
    const raw = (x) => `${x.vendor.name} ${rawTxt(x.offer.at.p, x.offer.cur)}${x.offer.cur === 'USD' ? ` × ${n(x.rate)}` : ''} + ${x.offer.cur === 'USD' ? x.add.usd : x.add.krw}%`
    const ok = await ask({ title: `${list.length}품목 단가를 영업 견적에 넣을까요?`, desc: '품목은 매입가와 견적 이력에, 부품표 부품은 그 견적에만 들어갑니다. 그 사이 매입가가 들어온 품목은 건너뜁니다.',
      items: list.slice(0, 8).map((x) => `${x.row.code} · ${krwTxt(x.krw)} (${raw(x)}${x.offer.over ? ` · ${n(x.offer.at.buy)}개부터` : ''}${x.offer.stock === 0 ? ' · ⚠ 재고 0' : !x.offer.enough ? ' · 재고 부족' : ''}${x.offer.mfrOk == null ? ' · 제조사 확인 못 함' : ''}${x.warn ? ` · ⚠ ${x.warn}` : ''})`), more: Math.max(0, list.length - 8), okText: '단가 넣기' })
    if (!ok) return
    setPriceBusy(true)
    const done = [], skip = [], fail = []
    try {
      const { data: vs, error: ve } = await supabase.from('vendors').select('id,name')
      if (ve) throw ve
      const vid = (id) => { const h = (vs || []).filter((v) => VENDOR_NAME[id]?.test(String(v.name || '').trim())); return h.length === 1 ? h[0].id : null }
      for (const x of list) {
        const p = x.row.part
        try {
          if (p.item) {
            // 단가가 아직 비어 있을 때만 넣는다 (그 사이 남이 넣은 것은 안 덮음) — 넣은 뒤 견적 이력을 남긴다
            const { data: hit, error } = await supabase.from('items').update({ purchase_price: x.krw }).eq('id', p.item.id).or('purchase_price.is.null,purchase_price.lte.0').select('id')
            if (error) throw error
            if (!hit?.length) { skip.push(x.row.code); continue }
            const lead = /^\d+\s*(주|일)$/.test(x.offer.lead) && !x.offer.enough ? x.offer.lead : ''
            const titles = [...new Set(p.from.map((f) => f.rfq.title).filter(Boolean))].join(' / ')
            try {
              await saveQuotes([{ item_id: p.item.id, unit_price: x.krw, lead_time: lead || null, moq: null, updatePrice: false, ltWeeks: autoLtOf(lead) ?? null, ltOnlyEmpty: true }],
                { vendorId: vid(x.vendor.id), quoteDate: todayISO(), validUntil: null, memo: `시세 ${raw(x)} · ${n(x.offer.at.buy)}개 기준${x.warn ? ` · ⚠ ${x.warn}` : ''} · 영업 견적 요청${titles ? ` — ${titles}` : ''}` })
            } catch (e) { toastError(`${x.row.code} — 단가는 넣었는데 견적 이력은 못 남겼습니다 (${e?.message || e})`) }
          } else {
            // 지금 DB 에서 아직 단가가 없고 견적 불가도 아닌 견적 줄에만
            const ids = [...new Set(p.from.map((f) => f.line.id))]
            const { data: ls, error } = await supabase.from('pm_rfq_line').select('*').in('id', ids)
            if (error) throw error
            const open = new Set((ls || []).filter((l) => isOpenLine(l) && missCodes(l).map(String).includes(p.code) && (l.paste_parts?.parts || []).some((y) => pasteKey(y) === p.code && !(Number(y.price) > 0))).map((l) => l.id))
            const from = p.from.filter((f) => open.has(f.line.id))
            if (!from.length) { skip.push(x.row.code); continue }
            await savePastePrice(from, p.code, x.krw, profile?.name || null)
          }
          done.push(x.row.code)
        } catch (e) { fail.push(`${x.row.code} (${e?.message || e})`) }
      }
      if (done.length) await recheckAll()
      else qc.invalidateQueries({ queryKey: PRICE_REQ_KEY })
      qc.invalidateQueries({ queryKey: ['items'] }); qc.invalidateQueries({ queryKey: ['quoteHistory'] })
      if (done.length) toastSuccess(`${done.length}품목 단가를 넣었습니다`)
      if (skip.length) toastError(`${skip.length}품목은 그 사이 단가가 들어왔거나 바꿀 수 없어 건너뜀: ${skip.slice(0, 5).join(', ')}`)
      if (fail.length) toastError(`${fail.length}품목 실패: ${fail.slice(0, 3).join(', ')}`)
      if (!fail.length) setPrice(null)
      else setPrice((r) => r?.filter((y) => fail.some((f) => f.startsWith(y.code + ' ('))) || null)
    } catch (e) { toastError('단가를 넣지 못했습니다: ' + (e?.message || e)) } finally { setPriceBusy(false) }
  }

  // 부품표 부품 — 포털에 품목이 없어 여기서 바로 단가를 적는다 (품목 등록 없이 그 견적 품목 안에만 저장)
  //   저장하면 그 부품이 든 견적 건을 다시 점검 → 부품이 다 차면 「단가 요청 끝」이 저절로
  async function savePin(p) {
    const v = Number(String(pin[p.code] ?? '').replace(/[^0-9.]/g, ''))
    if (!(v > 0)) { toastError('단가를 숫자로 넣어 주세요'); return }
    setPinBusy(p.code)
    try {
      await savePastePrice(p.from, p.code, v, profile?.name || null)
      setPin((x) => { const y = { ...x }; delete y[p.code]; return y })
      toastSuccess(`${keyLabel(p.code)} ₩${n(v)} — 견적 접수에 반영했습니다`)
    } catch (e) { toastError('저장 실패 — ' + (e?.message || e)) } finally {
      setPinBusy(null)
      qc.invalidateQueries({ queryKey: PRICE_REQ_KEY }); qc.invalidateQueries({ queryKey: ['rfqs'] }); qc.invalidateQueries({ queryKey: ['flowCounts'] })
    }
  }

  const reqs = data?.reqs || []
  const nqs = data?.nqs || []
  const parts = data?.parts || []
  const left = parts.filter((p) => !p.priced)
  const shown = onlyLeft ? left : parts
  // 고른 부품 중 그 사이 목록에서 빠진 것(단가 들어옴 · 다른 곳에서 견적 불가)은 선택에서도 뺀다 — 다시 돌아왔을 때 몰래 골라져 있지 않게
  useEffect(() => { setChk((s) => { if (!s.size) return s; const keep = new Set(left.map((p) => p.code)); const x = new Set([...s].filter((c) => keep.has(c))); return x.size === s.size ? s : x }) }, [data]) // eslint-disable-line react-hooks/exhaustive-deps
  const lateReq = reqs.filter((r) => r.due_date && dday(r.due_date, today) < 0).length
  const doneN = parts.length - left.length

  // 남은 품번을 엑셀 · 협력사 견적 요청용으로 복사 (품번 · 품명 · 제조사 · 제조사품번 · 요청 건)
  const tsv = useMemo(() => left.map((p) => [keyLabel(p.code), p.item?.name || p.paste?.name || '', p.item?.manufacturer || p.paste?.maker || '', p.item?.manufacturer_code || p.paste?.mpn || '',
    [...new Set(p.from.map((f) => f.rfq.title))].join(' / ')].join('\t')).join('\n'), [left])
  async function copyCodes() {
    try { await navigator.clipboard.writeText('품번\t품명\t제조사\t제조사품번\t견적 건\n' + tsv); toastSuccess(`${n(left.length)}개 품번을 복사했습니다 — 엑셀에 붙여넣으세요`) } catch { toastError('복사하지 못했습니다') }
  }

  // 단가를 넣은 뒤 — 요청 건마다 다시 점검 → 견적 접수 「단가 없음」 숫자 갱신, 다 준비되면 「단가 요청 끝」 자동
  async function recheckAll() {
    setBusy(true)
    let fail = 0
    // 지금 DB 값으로 점검한다 — 화면에 있던 옛 줄로 점검하면 방금 넣은 부품표 단가를 옛 값으로 되쓴다 (v4.267.0)
    let fresh
    try { fresh = (await fetchPriceReqs()).reqs } catch (e) { setBusy(false); toastError('다시 점검하지 못했습니다 — ' + (e?.message || e)); return }
    for (const r of fresh) {
      try { await checkRfq(r) } catch { fail++ }
    }
    await qc.invalidateQueries({ queryKey: PRICE_REQ_KEY })
    qc.invalidateQueries({ queryKey: ['rfqs'] }); qc.invalidateQueries({ queryKey: ['flowCounts'] })
    setBusy(false)
    if (fail) toastError(`${fail}건은 다시 점검하지 못했습니다 — 견적 접수 화면에서 「🔍 다시 점검」을 눌러 주세요`)
    else toastSuccess('다시 점검했습니다 — 견적 접수에 반영됐습니다')
  }

  // 부품 견적 불가 (v4.128.0) — 이 부품만 단가 요청에서 뺀다. 같은 품목의 다른 부품은 그대로 · 접수는 닫지 않음
  async function doNoquote(p) {
    const entry = { reason: nq.reason, memo: nq.memo.trim() || null, by: profile?.name || null, name: p.item?.name || null }
    const pairs = [...new Map(p.from.map((f) => [f.line.id, f])).values()]
    setNqBusy(true)
    try {
      for (const f of pairs) await setPartNoquote(f.rfq, f.line.id, p.code, entry)
      setNq(null)
      toastSuccess(`${keyLabel(p.code)} 견적 불가 (${nq.reason}) — 이 부품만 단가 요청에서 뺐습니다 · 견적 품목 ${pairs.length}개에 표시되어 영업이 확인합니다`)
    } catch (e) {
      toastError('견적 불가 처리 실패 — ' + (e?.message || e))
    } finally {
      setNqBusy(false)
      qc.invalidateQueries({ queryKey: PRICE_REQ_KEY }); qc.invalidateQueries({ queryKey: ['rfqs'] }); qc.invalidateQueries({ queryKey: ['flowCounts'] })
    }
  }
  // 견적 불가 부품을 이 목록에서 지우기 (v4.177.0) — 견적 불가는 그대로 (단가 요청에 다시 안 들어감 · 영업 사유도 그대로)
  async function hideNoquote(x) {
    const ok = await ask({ title: `${keyLabel(x.code)} — 목록에서 지울까요?`, desc: '이 「견적 불가로 표시한 부품」 목록에서만 안 보이게 합니다. 견적 불가 표시는 그대로라 단가 요청 목록에 다시 들어가지 않고, 영업 견적 접수의 사유도 그대로 남습니다. 다시 단가를 받으려면 지우지 말고 「↩ 해제」를 누르세요.', okText: '🗑 목록에서 지우기' })
    if (!ok) return
    setNqBusy(true)
    try {
      for (const f of x.from) await hidePartNoquote(f.line.id, x.code)
      toastSuccess(`${keyLabel(x.code)} — 견적 불가 목록에서 지웠습니다`)
    } catch (e) {
      toastError('지우기 실패 — ' + (e?.message || e))
    } finally {
      setNqBusy(false)
      qc.invalidateQueries({ queryKey: PRICE_REQ_KEY })
    }
  }
  async function undoNoquote(x) {
    setNqBusy(true)
    try {
      for (const f of x.from) await setPartNoquote(f.rfq, f.line.id, x.code, null)
      toastSuccess(`${keyLabel(x.code)} 견적 불가 해제 — 다시 단가 요청 목록에 들어갑니다`)
    } catch (e) {
      toastError('해제 실패 — ' + (e?.message || e))
    } finally {
      setNqBusy(false)
      qc.invalidateQueries({ queryKey: PRICE_REQ_KEY }); qc.invalidateQueries({ queryKey: ['rfqs'] }); qc.invalidateQueries({ queryKey: ['flowCounts'] })
    }
  }

  // 같은 사유로 한꺼번에 견적 불가 (v4.308.11) — 부품마다 doNoquote 와 같은 일 · 하나씩 차례로 (같은 견적 줄을 겹쳐 쓰지 않게)
  async function bulkNoquote() {
    const list = left.filter((p) => chk.has(p.code))
    if (!list.length) return
    const ok = await ask({ title: `${list.length}개 부품을 「${bulk.reason}」로 견적 불가 처리할까요?`,
      desc: `고른 부품만 단가 요청에서 빠지고(같은 품목의 다른 부품은 그대로), 영업 견적 접수에 사유가 보입니다.${bulk.memo.trim() ? ` 자세한 내용: ${bulk.memo.trim()}` : ''} 처리 뒤 위에 뜨는 「↩ 되돌리기」나 아래 「견적 불가로 표시한 부품」의 「↩ 해제」로 되돌릴 수 있습니다.`,
      items: list.slice(0, 8).map((p) => `${keyLabel(p.code)} · ${p.item?.name || p.paste?.name || ''}`), more: Math.max(0, list.length - 8), okText: `🚫 ${list.length}개 견적 불가`, danger: true })
    if (!ok) return
    const entry = { reason: bulk.reason, memo: bulk.memo.trim() || null, by: profile?.name || null }
    const done = [], fail = [], undoList = []
    setNqBusy(true)
    try {
      for (const p of list) {
        const pairs = [...new Map(p.from.map((f) => [f.line.id, f])).values()]
        const got = []
        try {
          for (const f of pairs) { await setPartNoquote(f.rfq, f.line.id, p.code, { ...entry, name: p.item?.name || null }); got.push(f) }
          done.push(p.code)
        } catch (e) {
          fail.push(p.code)
          toastError(`${keyLabel(p.code)} 견적 불가 실패${got.length ? ` (견적 품목 ${got.length}/${pairs.length}개만 됨)` : ''} — ${e?.message || e}`)
        }
        if (got.length) undoList.push({ code: p.code, pairs: got })   // 일부 줄만 됐어도 되돌리기에 넣는다
      }
      setChk(new Set(fail))   // 실패한 부품만 고른 채로 남긴다 — 다시 누르면 그것만
      if (done.length) toastSuccess(`${done.length}개 부품 견적 불가 (${bulk.reason}) — 단가 요청에서 뺐습니다 · 영업 견적 접수에 사유가 보입니다`)
      if (undoList.length) {
        // 되돌리기 — 지금도 「이 처리로 붙인 표시」일 때만 지운다 (그 사이 다른 사유로 다시 표시했거나 목록에서 지운 것은 그대로)
        const ours = (x) => x && !x.hidden && x.reason === entry.reason && (x.memo || null) === entry.memo && (x.by || null) === entry.by
        remember(`${undoList.length}개 부품 견적 불가 (${bulk.reason})`, async () => {
          let kept = 0
          for (const d of undoList) for (const f of d.pairs) {
            const { data: cur, error: e1 } = await supabase.from('pm_rfq_line').select('id, nq_parts').eq('id', f.line.id).maybeSingle()
            if (e1) throw e1
            if (!ours(nqParts(cur).find((x) => String(x.code) === String(d.code)))) { kept++; continue }
            await setPartNoquote(f.rfq, f.line.id, d.code, null)
          }
          return kept ? `되돌렸습니다 — 그 사이 바뀐 ${kept}곳은 그대로 뒀습니다` : ''
        }, { after: () => { qc.invalidateQueries({ queryKey: PRICE_REQ_KEY }); qc.invalidateQueries({ queryKey: ['rfqs'] }); qc.invalidateQueries({ queryKey: ['flowCounts'] }) } })
      }
    } finally {
      setNqBusy(false)
      qc.invalidateQueries({ queryKey: PRICE_REQ_KEY }); qc.invalidateQueries({ queryKey: ['rfqs'] }); qc.invalidateQueries({ queryKey: ['flowCounts'] })
    }
  }
  const canChk = (p) => editable && !p.priced
  const chkable = shown.filter(canChk)
  const chkN = left.filter((p) => chk.has(p.code)).length   // 그 사이 단가가 들어와 빠진 부품은 세지 않는다
  const allChk = chkable.length > 0 && chkable.every((p) => chk.has(p.code))
  const toggleChk = (code) => setChk((s) => { const x = new Set(s); x.has(code) ? x.delete(code) : x.add(code); return x })

  if (error) return <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-800" data-price-reqs>영업 단가 요청을 불러오지 못했습니다 — {error.message}</div>
  if (isLoading) return (
    <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 flex items-center gap-2" data-price-reqs data-skeleton>
      <SkelBar w={150} h={14} /><SkelBar w={64} h={18} className="rounded-full" /><SkelBar w={84} h={18} className="rounded-full" /><SkelBar w={50} h={11} className="ml-auto" />
    </div>
  )

  return (
    <div className="rounded-xl border border-amber-200 bg-white overflow-hidden" data-price-reqs>
      {confirmEl}
      {undoBar && <div className="px-4 pt-3">{undoBar}</div>}
      {price && <PriceModal key={price.map((r) => r.key).join('|')} title="🔎 견적 단가 — 시세" desc="온라인에서 살 수 있는 부품만 나옵니다. 넣을 품목을 체크하고 「영업 견적에 넣기」 — 수량은 견적 수량이라 대당 수량이 다르면 고치세요." rows={price} onClose={() => setPrice(null)} pick={{ label: '영업 견적에 넣기', busy: priceBusy, onPick: sendPrices }} />}
      <button type="button" onClick={() => setOpen((v) => !v)} className="w-full flex flex-wrap items-center gap-2 px-4 py-3 bg-amber-50/60 text-left" data-price-reqs-toggle>
        <b className="text-sm text-slate-800">📥 영업 견적 단가 요청</b>
        {reqs.length ? <>
          <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-800">요청 {n(reqs.length)}건</span>
          <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-white border border-amber-200 text-amber-800" data-price-reqs-left>남은 부품 {n(left.length)}개</span>
          {doneN > 0 && <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700">등록됨 {n(doneN)}</span>}
          {lateReq > 0 && <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-red-50 text-red-600">회신 기한 지남 {n(lateReq)}건</span>}
          {nqs.length > 0 && <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-rose-50 text-rose-600" data-price-reqs-nqn>견적 불가 {n(nqs.length)}</span>}
        </> : <span className="text-[12px] text-slate-400">지금 요청된 단가가 없습니다</span>}
        <span className="ml-auto text-xs text-slate-400">{open ? '▲ 접기' : '▼ 펼치기'}</span>
      </button>
      {open && reqs.length > 0 && (
        <div className="px-4 py-3 space-y-3">
          <p className="text-[12px] text-slate-500">
            영업이 견적 접수에서 「💲 구매자재에 단가 요청」한 건의 단가 없는 부품입니다. 「단가 넣기」를 누르면 아래 입력칸에 채워집니다.
            다 넣은 뒤 <b>🔍 다시 점검</b>을 누르면 견적 접수에 반영되고, 부품이 모두 준비된 건은 「단가 요청 끝」이 저절로 찍힙니다.
            <b className="text-violet-700">📋 부품표</b> 부품(코드 부여 전 · 포털에 없는 품번)은 이 표에서 바로 단가를 적고 💲 저장 — 품목 등록 없이 그 견적에만 들어갑니다.
            <b className="text-slate-700">📝 견적 특이사항</b>(MOQ · 납기 · 단종 예정 …)은 「단가 넣기」 입력칸에서 단가와 같이 적습니다 — 품목에 붙어, 영업이 견적 작성에서 그 품목을 넣을 때 줄 <b>비고</b>에 자동으로 들어갑니다 (고객사 견적서에 인쇄됨).
            수급할 수 없는 부품은 <b className="text-rose-600">🚫 견적 불가</b> — 그 부품만 목록에서 빠지고(같은 품목의 다른 부품은 그대로), 영업 견적 접수에 사유가 보입니다.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-xs font-bold text-slate-600"><input type="checkbox" checked={onlyLeft} onChange={(e) => setOnlyLeft(e.target.checked)} className="w-4 h-4 accent-violet-600" data-price-reqs-only />남은 것만</label>
            <div className="ml-auto flex gap-2">
              {canPrice(profile) && <button type="button" onClick={() => openPrice(left)} disabled={!left.length} data-price-reqs-look
                className="px-3 py-1.5 rounded-lg text-xs font-bold bg-white border border-indigo-200 text-indigo-700 hover:bg-indigo-50 disabled:opacity-40">🔎 시세 조회</button>}
              <button type="button" onClick={copyCodes} disabled={!left.length} data-price-reqs-copy
                className="px-3 py-1.5 rounded-lg text-xs font-bold bg-white border border-slate-200 text-slate-600 hover:bg-slate-50 disabled:opacity-40">📋 남은 품번 복사 (협력사 견적 요청용)</button>
              {editable && <button type="button" onClick={recheckAll} disabled={busy} data-price-reqs-recheck
                className="px-3 py-1.5 rounded-lg text-xs font-bold bg-violet-600 text-white hover:bg-violet-700 disabled:opacity-40">{busy ? <span className="inline-flex items-center gap-1.5"><Spin />점검 중…</span> : `🔍 다시 점검 (${n(reqs.length)}건)`}</button>}
            </div>
          </div>
          {chkN > 0 && (   // 일괄 칸은 체크했을 때만 (화면 규칙)
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-rose-200 bg-rose-50/60 px-3 py-2 text-[12px]" data-price-reqs-bulk>
              <b className="text-rose-700">☑ {n(chkN)}개 선택 — 같은 사유로 🚫 견적 불가</b>
              <select value={bulk.reason} onChange={(e) => setBulk({ ...bulk, reason: e.target.value })} data-price-reqs-bulk-reason
                className="px-2 py-1 border border-rose-200 rounded-lg bg-white text-[12px]">
                {NOQUOTES.map((h) => <option key={h} value={h}>{h}</option>)}
              </select>
              <input value={bulk.memo} onChange={(e) => setBulk({ ...bulk, memo: e.target.value })} data-price-reqs-bulk-memo
                placeholder="자세한 내용 (고른 부품 모두에 같이 붙음 · 비워도 됨)" className="flex-1 min-w-[240px] px-2 py-1 border border-rose-200 rounded-lg bg-white" />
              <button type="button" disabled={nqBusy} onClick={bulkNoquote} data-price-reqs-bulk-ok
                className="px-3 py-1 rounded-lg bg-rose-600 text-white font-bold hover:bg-rose-700 disabled:opacity-50 whitespace-nowrap">{nqBusy ? <span className="inline-flex items-center gap-1.5"><Spin />처리 중…</span> : `${n(chkN)}개 견적 불가로 확정`}</button>
              <button type="button" onClick={() => setChk(new Set())} className="px-2 py-1 text-slate-500 hover:text-slate-700 whitespace-nowrap">선택 해제</button>
            </div>
          )}
          <div className="overflow-x-auto max-h-[360px] overflow-y-auto rounded-lg border border-slate-100" data-price-reqs-table>
            <table className="w-full min-w-[1080px] text-xs">
              <thead className="bg-slate-50 text-slate-500 sticky top-0"><tr className="text-left">
                <th className="pl-3 pr-1 py-2 w-8">{editable && <input type="checkbox" checked={allChk} disabled={!chkable.length} data-price-reqs-chk-all title="보이는 남은 부품 모두 고르기 · 풀기"
                  onChange={(e) => setChk(e.target.checked ? new Set(chkable.map((p) => p.code)) : new Set())} className="w-4 h-4 accent-rose-600" />}</th>
                <th className="px-3 py-2 font-bold">품번 · 품명</th><th className="px-3 font-bold">제조사 · 제조사품번</th>
                <th className="px-3 font-bold">견적 건 (고객사 · 회신 기한)</th><th className="px-3 font-bold text-right">현재 매입가</th>
                <th className="px-3 font-bold" title="「단가 넣기」에서 적습니다 · 품목에 붙어 견적 작성 줄 비고에 자동 입력">📝 견적 특이사항</th><th className="px-3 font-bold"></th>
              </tr></thead>
              <tbody>
                {!shown.length && <tr><td colSpan={7} className="px-3 py-6 text-center text-slate-400">남은 부품이 없습니다 — 「🔍 다시 점검」을 눌러 견적 접수에 반영하세요</td></tr>}
                {shown.map((p) => {
                  const rfqs = [...new Map(p.from.map((f) => [f.rfq.id, f.rfq])).values()]
                  const lines = [...new Map(p.from.map((f) => [f.line.id, f])).values()]
                  return [
                    <tr key={p.code} className={`border-t border-slate-100 ${p.priced ? 'bg-emerald-50/40' : chk.has(p.code) ? 'bg-rose-50/50' : ''}`} data-price-req={p.code}>
                      <td className="pl-3 pr-1 py-2">{canChk(p) && <input type="checkbox" checked={chk.has(p.code)} onChange={() => toggleChk(p.code)} data-price-req-chk={p.code} className="w-4 h-4 accent-rose-600" />}</td>
                      <td className="px-3 py-2">{p.paste ? <>
                          <div className="font-mono font-bold text-slate-700">{keyLabel(p.code)} <span className="ml-1 px-1.5 py-[1px] rounded-full bg-violet-50 text-violet-700 text-[11px] font-bold font-sans" title="영업이 코드 부여 전 부품표로 붙인 부품 — 포털 품목이 없어 여기서 바로 단가를 적습니다 (품목 등록 안 함)">📋 부품표</span></div>
                          <div className="text-[11px] text-slate-500 truncate max-w-[260px]" title={p.paste.name}>{p.paste.name || '—'}{p.paste.qty ? <span className="text-slate-400"> · 대당 {n(p.paste.qty)}</span> : ''}</div></>
                        : <><div className="font-mono font-bold text-[#5b6ee8]">{p.code}</div><div className="text-[11px] text-slate-500 truncate max-w-[260px]" title={p.item?.name}>{p.item?.name || <span className="text-rose-500">포털에 없는 품번</span>}</div></>}</td>
                      <td className="px-3"><div className="text-slate-600">{p.item?.manufacturer || p.paste?.maker || '—'}</div><div className="font-mono text-[11px] text-slate-400">{p.item?.manufacturer_code || p.paste?.mpn || ''}</div></td>
                      <td className="px-3 py-2">{rfqs.map((r) => {
                        const d = r.due_date ? dday(r.due_date, today) : null
                        return (
                          <div key={r.id} className="leading-5">
                            <span className="font-bold text-slate-700">{csName(r.customer_code)}</span> · {r.title}
                            {r.due_date && <span className={`ml-1 font-bold ${d < 0 ? 'text-red-600' : d <= 3 ? 'text-amber-600' : 'text-slate-400'}`}>{md(r.due_date)}{d < 0 ? ` · ${-d}일 지남` : ` · D-${d}`}</span>}
                            {r.price_req_by && <span className="ml-1 text-[11px] text-slate-400">요청 {r.price_req_by} {md(r.price_req_at)}</span>}
                          </div>
                        )
                      })}</td>
                      <td className="px-3 text-right font-mono">{p.priced ? <span className="text-emerald-700 font-bold">₩{n(p.item.purchase_price)} ✓</span> : <span className="text-slate-300">—</span>}</td>
                      <td className="px-3 py-1.5 max-w-[240px]" data-price-req-memo={p.code}>
                        {p.note ? <span className="text-[11.5px] text-violet-700" title={`${p.note.by_name || ''} ${md(p.note.updated_at)} · 「단가 넣기」에서 고칩니다`}>{p.note.note}</span> : <span className="text-slate-300">—</span>}
                      </td>
                      <td className="px-3 text-right">
                        {canPrice(profile) && !p.priced && (p.item?.manufacturer_code || p.paste?.mpn) && <button type="button" onClick={() => openPrice([p])} title="이 부품만 시세 조회" data-price-req-look={p.code} className="mr-1.5 px-2 py-1 rounded-lg text-[11.5px] font-bold border border-indigo-200 bg-white text-indigo-700 hover:bg-indigo-50">🔎</button>}
                        {p.paste && editable
                          ? <span className="inline-flex items-center gap-1" data-price-req-pin={keyLabel(p.code)}>
                              <input inputMode="numeric" value={pin[p.code] ?? ''} onChange={(e) => setPin((x) => ({ ...x, [p.code]: e.target.value }))}
                                onKeyDown={(e) => { if (e.key === 'Enter') savePin(p) }} placeholder="단가(원)" data-price-req-pin-input
                                className="w-24 px-2 py-1 text-right font-mono text-[11.5px] border border-amber-300 rounded-lg focus:outline-none focus:ring-1 focus:ring-amber-400" />
                              <button type="button" onClick={() => savePin(p)} disabled={pinBusy === p.code || !String(pin[p.code] ?? '').trim()} data-price-req-pin-ok
                                className="px-2.5 py-1 rounded-lg text-[11.5px] font-bold whitespace-nowrap bg-amber-500 text-white hover:bg-amber-600 disabled:opacity-40">{pinBusy === p.code ? <Spin /> : '💲 저장'}</button>
                            </span>
                          : p.item
                          ? <button type="button" onClick={() => onPick?.(p.item, rfqs)} data-price-req-pick={p.code}
                              className={`px-2.5 py-1 rounded-lg text-[11.5px] font-bold whitespace-nowrap ${p.priced ? 'bg-white border border-slate-200 text-slate-500' : 'bg-amber-500 text-white hover:bg-amber-600'}`}>{p.priced ? '다시 넣기' : '💲 단가 넣기'}</button>
                          : <span className="text-[11px] text-slate-400">품목 등록 먼저</span>}
                        {editable && !p.priced && (
                          <button type="button" onClick={() => setNq(nq?.code === p.code ? null : { code: p.code, reason: '수급 불가', memo: '' })} data-price-req-nq={p.code}
                            className={`ml-1.5 px-2 py-1 rounded-lg text-[11.5px] font-bold whitespace-nowrap border ${nq?.code === p.code ? 'bg-rose-600 text-white border-rose-600' : 'bg-white border-rose-200 text-rose-600 hover:bg-rose-50'}`}>🚫 견적 불가</button>
                        )}
                      </td>
                    </tr>,
                    nq?.code === p.code && (
                      <tr key={p.code + '-nq'} className="bg-rose-50/60" data-price-req-nq-form={p.code}>
                        <td colSpan={7} className="px-3 py-2.5">
                          <div className="flex flex-wrap items-center gap-2 text-[12px]">
                            <b className="text-rose-700">🚫 {keyLabel(p.code)} 견적 불가</b>
                            <select value={nq.reason} onChange={(e) => setNq({ ...nq, reason: e.target.value })} data-price-req-nq-reason
                              className="px-2 py-1 border border-rose-200 rounded-lg bg-white text-[12px]">
                              {NOQUOTES.map((h) => <option key={h} value={h}>{h}</option>)}
                            </select>
                            <input value={nq.memo} onChange={(e) => setNq({ ...nq, memo: e.target.value })} data-price-req-nq-memo
                              placeholder="자세한 내용 (예: 단종 · 대체품 없음 / 납기 6개월 이상)" className="flex-1 min-w-[260px] px-2 py-1 border border-rose-200 rounded-lg bg-white" />
                            <button type="button" disabled={nqBusy} onClick={() => doNoquote(p)} data-price-req-nq-ok
                              className="px-3 py-1 rounded-lg bg-rose-600 text-white font-bold hover:bg-rose-700 disabled:opacity-50">{nqBusy ? <span className="inline-flex items-center gap-1.5"><Spin />처리 중…</span> : '견적 불가로 확정'}</button>
                            <button type="button" onClick={() => setNq(null)} className="px-2 py-1 text-slate-500 hover:text-slate-700">취소</button>
                          </div>
                          <p className="mt-1.5 text-[11px] text-rose-700/80">
                            이 부품만 단가 요청에서 빠집니다 — 같은 품목의 다른 부품은 계속 단가를 받습니다.
                            이 부품이 들어간 견적 품목 {lines.length}개({lines.map((f) => `${f.rfq.title} · ${f.line.pn}`).join(' / ')})에 사유가 붙어 영업이 확인합니다. 잘못 눌렀으면 아래 「견적 불가로 표시한 부품」에서 해제.
                          </p>
                        </td>
                      </tr>
                    ),
                  ]
                })}
              </tbody>
            </table>
          </div>
          {nqs.length > 0 && (
            <div className="rounded-lg border border-rose-200 bg-rose-50/40 px-3 py-2" data-price-reqs-nq-list>
              <p className="text-[12px] font-bold text-rose-700 mb-1">🚫 견적 불가로 표시한 부품 {n(nqs.length)} <span className="font-normal text-rose-500">— 영업 견적 접수에 사유가 보입니다 · 수급처를 찾으면 해제하고 단가를 넣으세요</span></p>
              {nqs.map((x) => (
                <div key={x.code} className="flex flex-wrap items-center gap-2 py-1 border-t border-rose-100 first:border-t-0 text-[11.5px]" data-price-req-nq-done={x.code}>
                  <b className="font-mono text-rose-700">{keyLabel(x.code)}</b>
                  <span className="px-1.5 py-[1px] rounded bg-rose-100 text-rose-700 font-bold">{x.reason}</span>
                  {x.memo && <span className="text-slate-600">{x.memo}</span>}
                  <span className="text-slate-400">{[x.by, md(x.at)].filter(Boolean).join(' · ')} · {[...new Set(x.from.map((f) => `${f.rfq.title} · ${f.line.pn}`))].join(' / ')}</span>
                  {editable && <span className="ml-auto flex gap-1">
                    <button type="button" disabled={nqBusy} onClick={() => undoNoquote(x)} data-price-req-nq-undo={x.code}
                      className="px-2 py-0.5 rounded border border-slate-200 bg-white text-slate-500 hover:bg-slate-50 disabled:opacity-40">↩ 해제</button>
                    <button type="button" disabled={nqBusy} onClick={() => hideNoquote(x)} data-price-req-nq-hide={x.code} title="이 목록에서만 안 보이게 — 견적 불가 표시는 그대로"
                      className="px-2 py-0.5 rounded border border-rose-200 bg-white text-rose-600 hover:bg-rose-50 disabled:opacity-40">🗑 목록에서 지우기</button>
                  </span>}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
