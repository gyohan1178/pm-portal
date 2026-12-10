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
//              여기서는 적어 둔 것만 보여 준다. (견적 불가 부품 목록은 v4.311.5 에서 뺌)
//   v4.311.5 — 견적 건(상위 제목)이 먼저 뜨고, 누르면 그 건의 단가 넣을 부품(하위)이 펼쳐진다 (교한 요청 · 12/10)
//              견적 불가로 표시한 부품 목록은 두지 않는다 — 잘못 눌렀으면 처리 직후 「↩ 되돌리기」
//              영업이 「↻ 재견적 요청」한 부품은 「↻ 재견적」 표시와 이전 견적 불가 사유(이력)가 같이 보인다
//   v4.308.11 — 부품마다 체크 → 「같은 사유로 🚫 견적 불가」 한꺼번에 (교한 요청 · 목록이 많을 때). 처리 뒤 「↩ 되돌리기」
import { useState, useMemo, useEffect } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../../lib/supabase'
import { todayISO, kst } from '../../lib/utils'
import { toastError, toastSuccess } from '../../lib/toast'
import { useMyProfile, canEdit } from '../../hooks/useProfile'
import { isOpenLine, checkRfq, dday, NOQUOTES, setPartNoquote, missCodes, nqParts, nqHist, savePastePrice } from '../master/rfq'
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
  if (!reqs.length) return { reqs: [], parts: [] }
  const { data: ls, error: e2 } = await supabase.from('pm_rfq_line').select('*').in('rfq_id', reqs.map((r) => r.id))
  if (e2) throw e2
  const byRfq = new Map(reqs.map((r) => [r.id, { ...r, lines: [] }]))
  ;(ls || []).forEach((l) => byRfq.get(l.rfq_id)?.lines.push(l))
  const full = [...byRfq.values()]

  // 부품(품번) → 어느 요청 · 어느 품목에서 나왔나
  const map = new Map()
  for (const r of full) {
    for (const l of r.lines.filter(isOpenLine)) {
      for (const code of missCodes(l)) {
        const k = String(code || '').trim()
        if (!k) continue
        if (!map.has(k)) map.set(k, { code: k, item: null, paste: null, from: [], hist: [] })
        const e = map.get(k)
        e.from.push({ rfq: r, line: l })
        // 재견적 (v4.311.5) — 영업이 다시 요청한 부품이면 이전 견적 불가 사유를 같이
        for (const x of nqHist(l)) if (String(x.code) === k && !e.hist.some((y) => y.rfq === r.id && y.at === x.at && y.reopen_at === x.reopen_at)) e.hist.push({ ...x, rfq: r.id })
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
  return { reqs: full, parts }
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
  // 보기 (v4.311.5 · 교한 요청) — 'req' 건별(건을 누르면 그 건 화면으로) · 'part' 품목별(예전처럼 부품 한 목록). 고른 보기는 기억
  const [view, setViewRaw] = useState(() => { try { return localStorage.getItem('priceReqs_view') === 'part' ? 'part' : 'req' } catch { return 'req' } })
  const setView = (v) => { setViewRaw(v); setCur(null); setNq(null); try { localStorage.setItem('priceReqs_view', v) } catch { /* 저장 못 해도 됨 */ } }
  const [cur, setCur] = useState(null)   // 건별 보기에서 들어간 견적 건 id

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
    const got = []
    setNqBusy(true)
    try {
      for (const f of pairs) { await setPartNoquote(f.rfq, f.line.id, p.code, entry); got.push(f) }
      setNq(null)
      toastSuccess(`${keyLabel(p.code)} 견적 불가 (${nq.reason}) — 이 부품만 단가 요청에서 뺐습니다 · 견적 품목 ${pairs.length}개에 표시되어 영업이 확인합니다`)
    } catch (e) {
      toastError(`견적 불가 처리 실패${got.length ? ` (견적 품목 ${got.length}/${pairs.length}개만 됨)` : ''} — ` + (e?.message || e))
    } finally {
      // 견적 불가 목록을 따로 두지 않으므로(v4.311.5) 잘못 눌렀을 때는 「↩ 되돌리기」로 — 일부만 됐어도 된 것만 되돌린다
      //   지금도 이 처리로 붙인 표시일 때만 지운다 (그 사이 다른 사유로 다시 표시한 것은 그대로)
      if (got.length) {
        const ours = (x) => x && !x.hidden && x.reason === entry.reason && (x.memo || null) === entry.memo && (x.by || null) === entry.by
        remember(`${keyLabel(p.code)} 견적 불가 (${entry.reason})`, async () => {
          let kept = 0
          for (const f of got) {
            const { data: cur, error: e1 } = await supabase.from('pm_rfq_line').select('id, nq_parts').eq('id', f.line.id).maybeSingle()
            if (e1) throw e1
            if (!ours(nqParts(cur).find((x) => String(x.code) === String(p.code)))) { kept++; continue }
            await setPartNoquote(f.rfq, f.line.id, p.code, null)
          }
          return kept ? `되돌렸습니다 — 그 사이 바뀐 ${kept}곳은 그대로 뒀습니다` : ''
        }, { after: () => { qc.invalidateQueries({ queryKey: PRICE_REQ_KEY }); qc.invalidateQueries({ queryKey: ['rfqs'] }); qc.invalidateQueries({ queryKey: ['flowCounts'] }) } })
      }
      setNqBusy(false)
      qc.invalidateQueries({ queryKey: PRICE_REQ_KEY }); qc.invalidateQueries({ queryKey: ['rfqs'] }); qc.invalidateQueries({ queryKey: ['flowCounts'] })
    }
  }
  // 같은 사유로 한꺼번에 견적 불가 (v4.308.11) — 부품마다 doNoquote 와 같은 일 · 하나씩 차례로 (같은 견적 줄을 겹쳐 쓰지 않게)
  async function bulkNoquote() {
    const list = left.filter((p) => chk.has(p.code))
    if (!list.length) return
    const ok = await ask({ title: `${list.length}개 부품을 「${bulk.reason}」로 견적 불가 처리할까요?`,
      desc: `고른 부품만 단가 요청에서 빠지고(같은 품목의 다른 부품은 그대로), 영업 견적 접수에 사유가 보입니다.${bulk.memo.trim() ? ` 자세한 내용: ${bulk.memo.trim()}` : ''} 처리 뒤 위에 뜨는 「↩ 되돌리기」로 되돌릴 수 있습니다.`,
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
  // 견적 건별 묶음 (v4.311.5) — 회신 기한 빠른 건부터 · 보이는 부품이 없는 건은 뺀다
  //   한 부품이 여러 건에 들어 있으면 건마다 보인다 (단가는 한 번 넣으면 모두 반영)
  // 머리글 정렬 (v4.311.6 · 교한 요청) — 부품 표는 머리글을 눌러, 건 목록은 위 정렬 줄로. 누를 때마다 ▲ ↔ ▼ · 고른 정렬은 기억
  const [pSort, setPSort] = useState(() => { try { return JSON.parse(localStorage.getItem('priceReqs_psort') || 'null') || { k: '', d: 1 } } catch { return { k: '', d: 1 } } })
  const [gSort, setGSort] = useState(() => { try { return JSON.parse(localStorage.getItem('priceReqs_gsort') || 'null') || { k: 'due', d: 1 } } catch { return { k: 'due', d: 1 } } })
  const flip = (setter, key) => (k) => setter((o) => { const x = { k, d: o.k === k ? -o.d : 1 }; try { localStorage.setItem(key, JSON.stringify(x)) } catch { /* 기억 못 해도 됨 */ } return x })
  const sortP = flip(setPSort, 'priceReqs_psort')
  const sortG = flip(setGSort, 'priceReqs_gsort')
  const cmp = (a, b) => (a == null || a === '' ? (b == null || b === '' ? 0 : 1) : b == null || b === '' ? -1   // 빈 값은 늘 아래
    : typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b), 'ko', { numeric: true }))
  const pVal = (p, k, rid) => k === 'code' ? keyLabel(p.code)
    : k === 'name' ? (p.item?.name || p.paste?.name || '')
    : k === 'mfr' ? (p.item?.manufacturer || p.paste?.maker || '')
    : k === 'rfq' ? (rid == null ? p.due : [...new Set(p.from.filter((f) => f.rfq.id === rid).map((f) => f.line.pn).filter(Boolean))].join(','))
    : k === 'price' ? (p.priced ? Number(p.item.purchase_price) : null)
    : k === 'note' ? (p.note?.note || '') : null
  const sortParts = (ps, rid) => (pSort.k ? [...ps].sort((a, b) => { const x = pVal(a, pSort.k, rid), y = pVal(b, pSort.k, rid); const c = cmp(x, y); return (x == null || x === '' || y == null || y === '') ? c : c * pSort.d }) : ps)
  const gVal = (g, k) => k === 'due' ? g.r.due_date : k === 'cs' ? csName(g.r.customer_code) : k === 'title' ? g.r.title : k === 'req' ? g.r.price_req_at : k === 'left' ? g.leftN : null
  const groups = useMemo(() => {
    const gs = reqs.map((r) => {
      const ps = shown.filter((p) => p.from.some((f) => f.rfq.id === r.id))
      return { r, ps, leftN: ps.filter((p) => !p.priced).length }
    }).filter((g) => g.ps.length)
    return gs.sort((a, b) => { const x = gVal(a, gSort.k), y = gVal(b, gSort.k); const c = cmp(x, y); return (x == null || x === '' || y == null || y === '') ? c : c * gSort.d })
  }, [reqs, shown, gSort]) // eslint-disable-line react-hooks/exhaustive-deps
  const curG = view === 'req' && cur != null ? groups.find((g) => g.r.id === cur) || null : null
  // 들어간 건이 목록에서 빠지면(부품이 다 들어와 「남은 것만」에서 사라짐 · 요청 끝) 건 목록으로 돌아간다
  useEffect(() => { if (cur != null && !isLoading && !groups.some((g) => g.r.id === cur)) setCur(null) }, [cur, groups, isLoading])
  // 다른 건으로 들어가거나 보기를 바꾸면 체크를 푼다 — 안 보이는 건의 체크가 시세 조회 · 견적 불가에 섞이지 않게 (v4.311.8)
  useEffect(() => { setChk((s0) => (s0.size ? new Set() : s0)) }, [cur, view])
  const canChk = (p) => editable && !p.priced
  const chkable = (view === 'part' ? shown : curG ? curG.ps : []).filter(canChk)   // 머리 체크 = 지금 보이는 부품만
  const chkN = left.filter((p) => chk.has(p.code)).length   // 그 사이 단가가 들어와 빠진 부품은 세지 않는다
  const allChk = chkable.length > 0 && chkable.every((p) => chk.has(p.code))
  const toggleChk = (code) => setChk((s) => { const x = new Set(s); x.has(code) ? x.delete(code) : x.add(code); return x })

  // 견적 건 아래 부품 줄 (v4.311.5) — 예전 평평한 목록의 한 줄과 같다 · 견적 불가 입력칸은 그 건 아래에서만 열림
  // 머리글 정렬 단추 — 지금 정렬된 칸은 ▲ ▼ 표시
  const sortH = (k, label) => (
    <button type="button" onClick={() => sortP(k)} data-price-reqs-sort={k} title="눌러서 정렬 (다시 누르면 반대로)"
      className={`font-bold hover:text-violet-700 ${pSort.k === k ? 'text-violet-700' : ''}`}>{label}{pSort.k === k ? (pSort.d > 0 ? ' ▲' : ' ▼') : ''}</button>
  )
  const partRows = (p, r) => {   // r = 그 견적 건 (건별) · null = 품목별 보기
                  const rid = r ? r.id : null
                  // 이 견적 건에서 재견적으로 풀린 이전 견적 불가 (최근 것 먼저)
                  const hist = (p.hist || []).filter((x) => !r || x.rfq === r.id).sort((a, b) => String(b.reopen_at || '').localeCompare(String(a.reopen_at || '')))
                  const rfqs = [...new Map(p.from.map((f) => [f.rfq.id, f.rfq])).values()]
                  const lines = [...new Map(p.from.map((f) => [f.line.id, f])).values()]
                  return [
                    <tr key={rid + ':' + p.code} className={`border-t border-slate-100 ${p.priced ? 'bg-emerald-50/40' : chk.has(p.code) ? 'bg-rose-50/50' : ''}`} data-price-req={p.code}>
                      <td className="pl-3 pr-1 py-2">{canChk(p) && <input type="checkbox" checked={chk.has(p.code)} onChange={() => toggleChk(p.code)} data-price-req-chk={p.code} className="w-4 h-4 accent-rose-600" />}</td>
                      <td className="px-3 py-2">{p.paste ? <>
                          <div className="font-mono font-bold text-slate-700">{keyLabel(p.code)} <span className="ml-1 px-1.5 py-[1px] rounded-full bg-violet-50 text-violet-700 text-[11px] font-bold font-sans" title="영업이 코드 부여 전 부품표로 붙인 부품 — 포털 품목이 없어 여기서 바로 단가를 적습니다 (품목 등록 안 함)">📋 부품표</span></div>
                          <div className="text-[11px] text-slate-500 truncate max-w-[260px]" title={p.paste.name}>{p.paste.name || '—'}{p.paste.qty ? <span className="text-slate-400"> · 대당 {n(p.paste.qty)}</span> : ''}</div></>
                        : <><div className="font-mono font-bold text-[#5b6ee8]">{p.code}</div><div className="text-[11px] text-slate-500 truncate max-w-[260px]" title={p.item?.name}>{p.item?.name || <span className="text-rose-500">포털에 없는 품번</span>}</div></>}
                        {hist.length > 0 && <div className="mt-0.5 text-[11px] leading-4" data-price-req-hist={p.code} title={hist.map((x) => `${x.reason}${x.memo ? ` — ${x.memo}` : ''} · ${[x.by, md(x.at)].filter(Boolean).join(' ')} → 재요청 ${[x.reopen_by, md(x.reopen_at)].filter(Boolean).join(' ')}${x.reopen_memo ? ` (${x.reopen_memo})` : ''}`).join('\n')}>
                          <span className="px-1.5 py-[1px] rounded-full bg-sky-50 text-sky-700 font-bold">↻ 재견적</span>
                          <span className="ml-1 text-slate-400">이전 견적 불가 {hist[0].reason}{hist[0].memo ? ` — ${hist[0].memo}` : ''} ({md(hist[0].at)}){hist[0].reopen_memo ? <span className="text-sky-700"> · 재요청: {hist[0].reopen_memo}</span> : ''}{hist.length > 1 ? ` 외 ${hist.length - 1}` : ''}</span>
                        </div>}</td>
                      <td className="px-3"><div className="text-slate-600">{p.item?.manufacturer || p.paste?.maker || '—'}</div><div className="font-mono text-[11px] text-slate-400">{p.item?.manufacturer_code || p.paste?.mpn || ''}</div></td>
                      {r ? (
                        <td className="px-3 py-2" data-price-req-lines>
                          <div className="font-mono text-[11.5px] text-slate-600">{[...new Set(p.from.filter((f) => f.rfq.id === r.id).map((f) => f.line.pn).filter(Boolean))].join(', ') || '—'}</div>
                          {rfqs.length > 1 && <div className="text-[11px] text-slate-400" title={rfqs.filter((x) => x.id !== r.id).map((x) => `${csName(x.customer_code)} · ${x.title}`).join(' / ')}>다른 견적 {rfqs.length - 1}건에도 들어 있음 — 단가는 한 번만</div>}
                        </td>
                      ) : (
                        <td className="px-3 py-2" data-price-req-rfqs>{rfqs.map((x) => {
                          const d = x.due_date ? dday(x.due_date, today) : null
                          return (
                            <div key={x.id} className="leading-5">
                              <span className="font-bold text-slate-700">{csName(x.customer_code)}</span> · {x.title}
                              {x.due_date && <span className={`ml-1 font-bold ${d < 0 ? 'text-red-600' : d <= 3 ? 'text-amber-600' : 'text-slate-400'}`}>{md(x.due_date)}{d < 0 ? ` · ${-d}일 지남` : ` · D-${d}`}</span>}
                              {x.price_req_by && <span className="ml-1 text-[11px] text-slate-400">요청 {x.price_req_by} {md(x.price_req_at)}</span>}
                            </div>
                          )
                        })}</td>
                      )}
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
                          <button type="button" onClick={() => setNq(nq?.code === p.code && nq?.rfq === rid ? null : { code: p.code, rfq: rid, reason: '수급 불가', memo: '' })} data-price-req-nq={p.code}
                            className={`ml-1.5 px-2 py-1 rounded-lg text-[11.5px] font-bold whitespace-nowrap border ${nq?.code === p.code && nq?.rfq === rid ? 'bg-rose-600 text-white border-rose-600' : 'bg-white border-rose-200 text-rose-600 hover:bg-rose-50'}`}>🚫 견적 불가</button>
                        )}
                      </td>
                    </tr>,
                    nq?.code === p.code && nq?.rfq === rid && (
                      <tr key={rid + ':' + p.code + '-nq'} className="bg-rose-50/60" data-price-req-nq-form={p.code}>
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
                            이 부품이 들어간 견적 품목 {lines.length}개({lines.map((f) => `${f.rfq.title} · ${f.line.pn}`).join(' / ')})에 사유가 붙어 영업이 확인합니다. 잘못 눌렀으면 처리 직후 위에 뜨는 「↩ 되돌리기」.
                          </p>
                        </td>
                      </tr>
                    ),
                  ]
  }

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
            수급할 수 없는 부품은 <b className="text-rose-600">🚫 견적 불가</b> — 그 부품만 목록에서 빠지고(같은 품목의 다른 부품은 그대로), 영업 견적 접수에 사유가 보입니다. 잘못 눌렀으면 바로 위에 뜨는 「↩ 되돌리기」.
            <b className="text-slate-700">📁 건별</b>은 영업이 요청한 견적 건 목록 — 건을 누르면 그 건에서 단가를 넣을 부품 화면으로 들어갑니다. <b className="text-slate-700">📋 품목별</b>은 모든 건의 부품을 한 목록으로 봅니다.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-xs font-bold text-slate-600"><input type="checkbox" checked={onlyLeft} onChange={(e) => setOnlyLeft(e.target.checked)} className="w-4 h-4 accent-violet-600" data-price-reqs-only />남은 것만</label>
            <span className="inline-flex rounded-lg border border-slate-200 overflow-hidden text-xs font-bold" data-price-reqs-view>
              {[['req', '📁 건별'], ['part', '📋 품목별']].map(([k, label]) => (
                <button key={k} type="button" onClick={() => setView(k)} data-price-reqs-view-btn={k}
                  className={`px-3 py-1 ${view === k ? 'bg-violet-600 text-white' : 'bg-white text-slate-600 hover:bg-slate-50'}`}>{label}</button>
              ))}
            </span>
            <div className="ml-auto flex gap-2">
              {/* 🔎 시세 조회 — 체크한 부품만 (v4.311.8 · 교한 요청 · 전체를 한 번에 뽑으면 30건이 넘었다) */}
              {canPrice(profile) && <button type="button" onClick={() => openPrice(left.filter((p) => chk.has(p.code)))} disabled={!chkN} data-price-reqs-look
                title={chkN ? `체크한 ${chkN}개 부품만 시세를 조회합니다` : '시세를 볼 부품을 먼저 체크하세요 (건 제목 체크 = 그 건 부품 모두)'}
                className="px-3 py-1.5 rounded-lg text-xs font-bold bg-white border border-indigo-200 text-indigo-700 hover:bg-indigo-50 disabled:opacity-40">{chkN ? `🔎 체크한 ${n(chkN)}개 시세 조회` : '🔎 시세 조회 (체크한 것만)'}</button>}
              <button type="button" onClick={copyCodes} disabled={!left.length} data-price-reqs-copy
                className="px-3 py-1.5 rounded-lg text-xs font-bold bg-white border border-slate-200 text-slate-600 hover:bg-slate-50 disabled:opacity-40">📋 남은 품번 복사 (협력사 견적 요청용)</button>
              {editable && <button type="button" onClick={recheckAll} disabled={busy} data-price-reqs-recheck
                className="px-3 py-1.5 rounded-lg text-xs font-bold bg-violet-600 text-white hover:bg-violet-700 disabled:opacity-40">{busy ? <span className="inline-flex items-center gap-1.5"><Spin />점검 중…</span> : `🔍 다시 점검 (${n(reqs.length)}건)`}</button>}
            </div>
          </div>
          {chkN > 0 && (   // 일괄 칸은 체크했을 때만 (화면 규칙)
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-rose-200 bg-rose-50/60 px-3 py-2 text-[12px]" data-price-reqs-bulk>
              <b className="text-slate-700">☑ {n(chkN)}개 선택</b>
              {canPrice(profile) && <button type="button" onClick={() => openPrice(left.filter((p) => chk.has(p.code)))} data-price-reqs-bulk-look
                className="px-2.5 py-1 rounded-lg text-[12px] font-bold bg-white border border-indigo-200 text-indigo-700 hover:bg-indigo-50 whitespace-nowrap">🔎 시세 조회</button>}
              <span className="text-slate-300">|</span>
              <b className="text-rose-700">같은 사유로 🚫 견적 불가</b>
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
          {curG && (() => {
            const r = curG.r
            const d = r.due_date ? dday(r.due_date, today) : null
            return (
              <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-amber-50/60 px-3 py-2" data-price-req-cur={r.id}>
                <button type="button" onClick={() => setCur(null)} data-price-req-back autoFocus
                  className="px-2.5 py-1 rounded-lg text-xs font-bold bg-white border border-slate-200 text-slate-600 hover:bg-slate-50">← 건 목록</button>
                <span className="px-1.5 py-[1px] rounded bg-white border border-amber-200 text-[11px] font-bold text-amber-800">{csName(r.customer_code)}</span>
                <b className="text-[14px] text-slate-800">{r.title}</b>
                {r.due_date && <span className={`text-[11.5px] font-bold ${d < 0 ? 'text-red-600' : d <= 3 ? 'text-amber-600' : 'text-slate-400'}`}>회신 {md(r.due_date)}{d < 0 ? ` · ${-d}일 지남` : ` · D-${d}`}</span>}
                {r.price_req_by && <span className="text-[11px] text-slate-400">요청 {r.price_req_by} {md(r.price_req_at)}</span>}
                <span className="ml-auto px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-800">{curG.leftN ? `단가 넣을 부품 ${n(curG.leftN)}개` : '다 넣음'}</span>
              </div>
            )
          })()}
          {view === 'req' && !curG && groups.length > 1 && (
            <div className="flex flex-wrap items-center gap-1 text-[11.5px]" data-price-reqs-gsort>
              <span className="text-slate-400 mr-1">정렬</span>
              {[['due', '회신 기한'], ['cs', '고객사'], ['title', '건명'], ['req', '요청일'], ['left', '남은 부품']].map(([k, label]) => (
                <button key={k} type="button" onClick={() => sortG(k)} data-price-reqs-gsort-btn={k}
                  className={`px-2 py-0.5 rounded-full border font-bold ${gSort.k === k ? 'bg-violet-50 border-violet-300 text-violet-700' : 'bg-white border-slate-200 text-slate-500 hover:bg-slate-50'}`}>{label}{gSort.k === k ? (gSort.d > 0 ? ' ▲' : ' ▼') : ''}</button>
              ))}
            </div>
          )}
          <div className="overflow-x-auto max-h-[520px] overflow-y-auto rounded-lg border border-slate-100" data-price-reqs-table>
            <table className="w-full min-w-[1080px] text-xs">
              {(view === 'part' || curG) && <thead className="bg-slate-50 text-slate-500 sticky top-0"><tr className="text-left">
                <th className="pl-3 pr-1 py-2 w-8">{editable && <input type="checkbox" checked={allChk} disabled={!chkable.length} data-price-reqs-chk-all title="보이는 남은 부품 모두 고르기 · 풀기"
                  onChange={(e) => setChk(e.target.checked ? new Set(chkable.map((p) => p.code)) : new Set())} className="w-4 h-4 accent-rose-600" />}</th>
                <th className="px-3 py-2 font-bold">{sortH("code", "품번")} · {sortH("name", "품명")}</th><th className="px-3 font-bold">{sortH("mfr", "제조사 · 제조사품번")}</th>
                <th className="px-3 font-bold">{sortH("rfq", view === 'part' ? '견적 건 (고객사 · 회신 기한)' : '들어간 견적 품목')}</th><th className="px-3 font-bold text-right">{sortH("price", "현재 매입가")}</th>
                <th className="px-3 font-bold" title="「단가 넣기」에서 적습니다 · 품목에 붙어 견적 작성 줄 비고에 자동 입력">{sortH("note", "📝 견적 특이사항")}</th><th className="px-3 font-bold"></th>
              </tr></thead>}
              <tbody>
                {!groups.length && <tr><td colSpan={7} className="px-3 py-6 text-center text-slate-400">남은 부품이 없습니다 — 「🔍 다시 점검」을 눌러 견적 접수에 반영하세요</td></tr>}
                {view === 'part' && sortParts(shown, null).flatMap((p) => partRows(p, null))}
                {curG && sortParts(curG.ps, curG.r.id).flatMap((p) => partRows(p, curG.r))}
                {view === 'req' && !curG && groups.map(({ r, ps, leftN }) => {
                  const d = r.due_date ? dday(r.due_date, today) : null
                  const gChk = ps.filter(canChk)
                  const gAll = gChk.length > 0 && gChk.every((p) => chk.has(p.code))
                  return [
                    <tr key={'g' + r.id} className="border-t-2 border-amber-100 bg-amber-50/50 hover:bg-amber-50 cursor-pointer" onClick={() => setCur(r.id)} data-price-req-group={r.id} title="눌러서 이 건의 부품 보기">
                      <td className="pl-3 pr-1 py-2" onClick={(e) => e.stopPropagation()}>{editable && gChk.length > 0 && <input type="checkbox" checked={gAll} title="이 견적 건의 남은 부품 모두 고르기 · 풀기" data-price-req-group-chk={r.id}
                        onChange={(e) => setChk((s0) => { const x = new Set(s0); gChk.forEach((p) => (e.target.checked ? x.add(p.code) : x.delete(p.code))); return x })} className="w-4 h-4 accent-rose-600" />}</td>
                      <td colSpan={6} className="px-3 py-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="px-1.5 py-[1px] rounded bg-white border border-amber-200 text-[11px] font-bold text-amber-800">{csName(r.customer_code)}</span>
                          <b className="text-[13px] text-slate-800">{r.title}</b>
                          {r.due_date && <span className={`text-[11.5px] font-bold ${d < 0 ? 'text-red-600' : d <= 3 ? 'text-amber-600' : 'text-slate-400'}`}>회신 {md(r.due_date)}{d < 0 ? ` · ${-d}일 지남` : ` · D-${d}`}</span>}
                          {r.price_req_by && <span className="text-[11px] text-slate-400">요청 {r.price_req_by} {md(r.price_req_at)}</span>}
                          <span className="ml-auto flex items-center gap-1.5">
                            <span className={`px-2 py-0.5 rounded-full text-[11px] font-bold ${leftN ? 'bg-amber-100 text-amber-800' : 'bg-emerald-50 text-emerald-700'}`} data-price-req-group-left>{leftN ? `단가 넣을 부품 ${n(leftN)}개` : '다 넣음'}</span>
                            {ps.length > leftN && <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700">등록됨 {n(ps.length - leftN)}</span>}
                            <span className="text-[12px] font-bold text-violet-700">열기 →</span>
                          </span>
                        </div>
                      </td>
                    </tr>,
                  ]
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  )
}
