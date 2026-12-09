// 📥 견적 접수 (pm_rfq · pm_rfq_line) — 데이터 읽기 · 단계 · 점검 (v4.92.0)
//
//   단계(stage) — 상태(status)가 진행이면 품목 점검 결과로 정한다
//     BOM 필요   : 품목 중 BOM(어셈블리)도 단품 품목도 없는 것이 있음 → 영업이 고객 BOM 을 올린다
//     단가 요청  : BOM 은 다 있는데 단가 없는 부품이 있음 → 구매자재에 요청 (요청 전 = 「단가 없음」)
//     작성 가능  : 다 있음 → 견적 작성
//     점검 전    : 아직 점검을 안 함
//   제출 · 수주 · 실주 · 취소는 사람이 정한다
//
//   보류(v4.92.1) — 구매자재가 품목마다 「수급 어려움」 · 「단가 대기」를 표시하면 그 품목은 단계를 막지 않는다
//     준비된 품목(BOM · 단가 다 있음)만 먼저 견적 작성 · 제출할 수 있다
//     일부만 제출하면 남은 품목(보류 · 미준비)은 새 접수(「… (잔여)」)로 나눠 계속 진행한다
//   품목 상태: 제출됨(quoted_at) · 보류(hold) · 준비됨 · 막힘(BOM 없음 · 단가 없음)
//
//   부품 견적 불가(v4.128.0 · nq_parts) — 구매자재가 단가 요청 부품 하나하나에 「수급 불가 · 단종 …」을 표시한다
//     그 부품만 단가 요청에서 빠지고, 같은 품목의 다른 부품은 계속 단가를 받는다 (확인은 해 둬야 하므로)
//     견적 품목은 그 부품이 없으면 견적을 못 내므로 「부품 견적 불가 — 영업 확인」 단계로 → 영업이 품목 견적 불가로 정리
import { supabase } from '../../lib/supabase'
import { fetchAll } from '../../lib/paginate'
import { codeCandidates } from '../../lib/custPrefix'
import { spliceSubBoms } from '../../lib/bomSubExpand'
import { explodeBOM, computeCost, needsPrice, applySupply, DEFAULT_CFG } from '../../lib/costAnalysis'
import { fetchQuoteBOM, supplyForRows } from './QuoteSheet'
import { fetchRefSetup, refCustomers, findAssyFor, itemCandidatesFor } from '../../lib/etcCustomerRef'
import { prefixOf } from '../../lib/custPrefix'
import { refreshPasteParts, pasteMissing, setPastePrice, keyLabel } from '../../lib/quotePartsPaste'
import { ymdKST } from '../../lib/utils'

export const RFQ_STAGES = [
  ['new', '① 점검 전'], ['bom', '② BOM 필요'], ['noprice', '③ 단가 없음'], ['price', '③ 단가 요청 (구매자재)'],
  ['nqp', '부품 견적 불가 — 영업 확인'], ['ready', '④ 작성 가능'], ['hold', '보류 (수급 어려움)'], ['nq', '견적 불가 — 닫기 대기'], ['sent', '✅ 발송 완료'], ['제출', '✅ 발송 완료'], ['수주', '⑥ 수주'], ['실주', '실주'], ['불가', '견적 불가'], ['취소', '취소'],
]
// 견적 불가 사유 (v4.100.0) — 품목마다. 나머지 품목은 계속 진행, 전부 불가면 접수를 「불가」로 닫는다
export const NOQUOTES = ['단종', '제작 불가', '사양 미확정', '수급 불가', '기타']
export const STAGE_TONE = {
  new: 'bg-slate-100 text-slate-600 border-slate-200', bom: 'bg-red-50 text-red-600 border-red-200',
  noprice: 'bg-amber-50 text-amber-700 border-amber-200', price: 'bg-amber-50 text-amber-700 border-amber-200',
  nqp: 'bg-rose-50 text-rose-600 border-rose-200', ready: 'bg-violet-50 text-violet-700 border-violet-200', hold: 'bg-slate-100 text-slate-500 border-slate-300', 제출: 'bg-slate-100 text-slate-700 border-slate-200',
  수주: 'bg-emerald-50 text-emerald-700 border-emerald-200', 실주: 'bg-white text-slate-400 border-slate-200', 취소: 'bg-white text-slate-400 border-slate-200',
  nq: 'bg-rose-50 text-rose-600 border-rose-200', 불가: 'bg-white text-rose-500 border-rose-200',
  sent: 'bg-emerald-50 text-emerald-700 border-emerald-200',
}
export const stageLabel = (k) => (RFQ_STAGES.find(([x]) => x === k) || [k, k])[1]

export const HOLDS = ['수급 어려움', '단가 대기']
export const isOpenLine = (l) => !l.quoted_at && !l.hold && !l.noquote      // 아직 견적 안 냈고 보류 · 견적 불가도 아님
// 부품 견적 불가 (v4.128.0) — 줄의 nq_parts [{ code, reason, memo, by, at }] (SQL 전엔 칸이 없어 빈 목록)
//   재견적 (v4.311.5) — 영업이 다시 요청하면 그 표시에 reopen_at · reopen_by · reopen_memo 를 붙여 이력으로 남긴다
//   nqParts = 지금 걸려 있는 견적 불가만 · nqHist = 재견적으로 풀린 이전 견적 불가 (이력)
const nqAll = (l) => (Array.isArray(l?.nq_parts) ? l.nq_parts : [])
export const nqParts = (l) => nqAll(l).filter((x) => !x?.reopen_at)
export const nqHist = (l) => nqAll(l).filter((x) => x?.reopen_at)
const nqSet = (l) => new Set(nqParts(l).map((x) => String(x.code)))
// 아직 단가를 받아야 하는 부품 (견적 불가로 표시한 부품은 뺌)
export const missCodes = (l) => { const s = nqSet(l); return (l?.noprice_codes || []).filter((c) => !s.has(String(c))) }
export const missCount = (l) => (+l?.noprice_count > 0 ? (nqParts(l).length ? missCodes(l).length : +l.noprice_count) : 0)
// 이 품목에서 견적 불가로 표시된 부품 중 아직 단가 없는 것 — 이게 있으면 품목은 견적을 못 낸다
export const nqBlockers = (l) => { const s = nqSet(l); return (l?.noprice_codes || []).filter((c) => s.has(String(c))) }
export const nqSummary = (l) => nqParts(l).filter((x) => nqBlockers(l).includes(x.code)).map((x) => `부품 ${keyLabel(x.code)} ${x.reason}${x.memo ? ` — ${x.memo}` : ''}`).join(' / ')
export const isReadyLine = (l) => isOpenLine(l) && !!l.checked_at && (l.kind || 'none') !== 'none' && !(+l.noprice_count > 0)
export const readyLines = (r) => (r.lines || []).filter(isReadyLine)

export function stageOf(r) {
  if (r.status !== '진행') return r.status
  const ls = r.lines || []
  const open = ls.filter(isOpenLine)
  if (!ls.length || open.some((l) => !l.checked_at)) return 'new'
  if (open.some((l) => (l.kind || 'none') === 'none')) return 'bom'
  if (open.some((l) => missCount(l) > 0)) return r.price_req_at && !r.price_done_at ? 'price' : 'noprice'
  if (open.some((l) => nqBlockers(l).length)) return 'nqp'   // 부품 견적 불가 — 영업이 품목을 견적 불가로 정리 (v4.128.0)
  if (!open.length) {
    if (ls.some((l) => l.hold && !l.quoted_at)) return 'hold'
    // 남은 품목이 모두 견적 불가 — 하나도 안 냈으면 「불가」로 닫을 차례 (v4.100.0)
    if (ls.some((l) => l.noquote && !l.quoted_at) && !ls.some((l) => l.quoted_at)) return 'nq'
    return 'ready'
  }
  return 'ready'
}

export async function fetchRfqs() {
  const rows = await fetchAll(() => supabase.from('pm_rfq').select('*').order('created_at', { ascending: false }).order('id'))
  const lines = await fetchAll(() => supabase.from('pm_rfq_line').select('*').order('line_no').order('id'))
  const by = new Map(rows.map((r) => [r.id, { ...r, lines: [] }]))
  // 단품으로 찾은 품목 — 기준정보 품명 · 매입가 · 그 단가의 근거(구매처 · 단가 이력)를 같이 보여 준다 (v4.99.0)
  //   품명을 안 붙여넣으면 무엇과 매칭됐는지 안 보였고, 근거 없는 매입가(처음 일괄 등록값)도 「작성 가능」으로 넘어갔다
  const ids = [...new Set(lines.filter((l) => l.item_id && !l.project_id).map((l) => l.item_id))]
  const info = new Map()
  for (let i = 0; i < ids.length; i += 150) {
    const part = ids.slice(i, i + 150)
    const [{ data: its }, { data: ph }] = await Promise.all([
      supabase.from('items').select('id, name, purchase_price, vendors(name)').in('id', part),
      supabase.from('price_history').select('item_id, recorded_at').in('item_id', part).order('recorded_at', { ascending: false }),
    ])
    ;(its || []).forEach((x) => info.set(x.id, { name: x.name || '', price: x.purchase_price == null ? null : Number(x.purchase_price), vendor: x.vendors?.name || '', last: null }))
    ;(ph || []).forEach((h) => { const x = info.get(h.item_id); if (x && !x.last) x.last = h.recorded_at })
  }
  lines.forEach((l) => by.get(l.rfq_id)?.lines.push(l.item_id && info.has(l.item_id) ? { ...l, item: info.get(l.item_id) } : l))
  return [...by.values()]
}

// 품목 붙여넣기 — 「품번 · 품명 · Rev · 수량」 (탭 · 쉼표 · 2칸 이상 띄어쓰기). 머리줄(품번 · P/N)은 건너뜀
export function parsePaste(text) {
  return String(text || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
    .map((s) => s.split(/\t|,|\s{2,}/).map((x) => x.trim()))
    .filter((c) => c[0] && !/^(품번|p\/?n|part|item)/i.test(c[0]))
    .map((c, i) => {
      const last = c[c.length - 1]
      const qty = c.length > 1 && /^\d+(\.\d+)?$/.test(last) ? Number(last) : 1
      const body = c.length > 1 && /^\d+(\.\d+)?$/.test(last) ? c.slice(0, -1) : c
      return { line_no: i + 1, pn: body[0], name: body[1] || '', rev: body[2] || '', qty }
    })
}

// 한 품목 점검 — 견적 작성(QuoteSheet)이 품번을 넣을 때와 같은 규칙
//   어셈블리(projects + BOM) → 부품 단가 없는 수 / 단품(items) → 매입가 없으면 1 / 둘 다 없으면 BOM 필요
//   refs(v4.130.0) — 기타 고객사면 BOM 기준 고객사 목록 [{id, code}] (제스코 → AXCELIS 등). 그 고객사의 등록 BOM 으로 점검
export async function checkLine(customerId, csCode, pn, refs = null) {
  let cands = codeCandidates(pn, csCode)
  const pick = (list, key) => cands.map((c) => (list || []).find((x) => x[key] === c)).find(Boolean) || null
  let proj = null
  if (customerId) {
    const { data: projs, error: pErr } = await supabase.from('projects').select('id, code, name').eq('customer_id', customerId).in('code', cands)
    if (pErr) throw new Error('어셈블리 조회 — ' + pErr.message)
    proj = pick(projs, 'code')
  } else if (refs?.length) {
    const hit = await findAssyFor(pn, refs)
    if (hit) { proj = hit.proj; customerId = hit.cs.id }
    cands = itemCandidatesFor(pn, refs)   // 단품도 기준 고객사 접두로 (110123660 → AX-110123660)
  }
  if (proj) {
    const rows = (await spliceSubBoms(customerId, await fetchQuoteBOM(customerId, proj.id), fetchQuoteBOM, proj.id)).rows || []
    if (rows.length) {
      const mapped = rows.map((b, i) => ({
        uid: i, level: b.level, qty_per_unit: b.qty_per_unit, item_id: b.item_id || null, std_code: b.items?.std_code || '', name: b.items?.name || '', unit: b.items?.unit || '',
        manufacturer: b.items?.manufacturer || '', manufacturer_code: b.items?.manufacturer_code || '', purchase_price: b.items?.purchase_price ?? null,
        category: b.items?.category || '', js_code: b.items?.js_code || '',
        lt_weeks: b.items?.lt_weeks ?? null, moq: b.items?.moq ?? null, vendor: b.items?.vendors?.name || '', registered: !!b.items,
      }))
      // 🛒 구매로 지정된 조립품은 상위 단가 하나만 — 하위는 단가 요청에서 빠진다 (v4.126.0 · 견적 작성과 같은 규칙)
      const ex = explodeBOM(mapped)
      const c = computeCost(applySupply(ex, await supplyForRows(ex.filter((r) => r.isParentNode))), DEFAULT_CFG, {}, 0)
      const miss = c.items.filter(needsPrice)   // 소요량 0 · 스펙 · 문서는 단가 제외 (v4.99.0)
      return { kind: 'assy', std_code: proj.code, project_id: proj.id, item_id: null, part_count: c.items.length, noprice_count: miss.length, noprice_codes: [...new Set(miss.map((r) => r.std_code).filter(Boolean))].slice(0, 200), found_name: proj.name || '' }
    }
  }
  const { data: its, error: iErr } = await supabase.from('items').select('id, std_code, name, purchase_price').in('std_code', cands)
  if (iErr) throw new Error('품목 조회 — ' + iErr.message)
  const it = pick(its, 'std_code')
  if (it && !proj) {
    const has = Number(it.purchase_price) > 0
    return { kind: 'item', std_code: it.std_code, project_id: null, item_id: it.id, part_count: 1, noprice_count: has ? 0 : 1, noprice_codes: has ? [] : [it.std_code], found_name: it.name || '' }
  }
  // 어셈블리 코드는 있는데 BOM 이 비어 있거나, 어디에도 없음 → BOM 필요
  return { kind: 'none', std_code: proj?.code || null, project_id: proj?.id || null, item_id: it?.id || null, part_count: 0, noprice_count: 0, noprice_codes: [] }
}

// 접수 건의 품목을 모두 점검해 저장
export async function checkRfq(r) {
  const now = new Date().toISOString()
  let customerId = r.customer_id
  if (!customerId) {
    const { data, error } = await supabase.from('customers').select('id').eq('code', String(r.customer_code).toLowerCase()).maybeSingle()
    if (error) throw error
    // 등록 안 된 고객사(「기타 · 직접 입력」 · v4.99.0) — v4.130.0 부터 BOM 기준 고객사의 BOM 으로 찾는다
    customerId = data?.id || null
  }
  // 기타 고객사 — BOM 기준 고객사(정해진 곳 · 없으면 등록 고객사 전부)의 BOM 으로 (v4.130.0)
  const refs = customerId ? null : refCustomers(r.customer_code, await fetchRefSetup())
  for (const l of r.lines || []) {
    if (l.quoted_at) continue                                   // 이미 견적 낸 품목은 다시 안 봄
    let { found_name: fname, ...res } = await checkLine(customerId, r.customer_code, l.pn, refs)
    // 코드 부여 전 · BOM 없는 품목에 부품표를 붙였으면 그 부품표로 (v4.149.0) — 나중에 BOM 을 올리면 BOM 이 먼저
    if (res.kind === 'none' && l.paste_parts?.parts?.length) res = await checkPasteLine(l, prefixOf(r.customer_code))
    // 품명을 안 붙여넣었으면 찾은 품목 · 어셈블리 이름을 채운다 — 무엇과 매칭됐는지 보이게 (v4.99.0)
    const patch = { ...res, checked_at: now, ...(!String(l.name || '').trim() && fname ? { name: fname } : {}) }
    const { error } = await supabase.from('pm_rfq_line').update(patch).eq('id', l.id)
    if (error) throw error
  }
  await syncPriceDone(r)
}

// 부품표가 바뀐 품목만 다시 점검 (v4.220.0) — 임시코드 → 정식 코드 전환 뒤
//   예전엔 그 접수 품목 전부(11개면 11번 · BOM 찾기까지)를 다시 봐서 한 건에 13초쯤 걸렸다.
//   전환으로 바뀐 것은 그 품목의 부품표(기준코드 · 단가 키)뿐이라 그 줄만 다시 읽고, 접수 끝 여부만 맞춘다.
export async function recheckPasteLines(lineIds) {
  const ids = [...new Set(lineIds || [])]
  if (!ids.length) return
  const { data: ls, error } = await supabase.from('pm_rfq_line').select('*').in('id', ids)
  if (error) throw error
  const rfqIds = [...new Set((ls || []).map((l) => l.rfq_id))]
  const { data: hs, error: e1 } = await supabase.from('pm_rfq').select('*').in('id', rfqIds)
  if (e1) throw e1
  const byId = new Map((hs || []).map((h) => [h.id, h]))
  const now = new Date().toISOString()
  await Promise.all((ls || []).filter((l) => !l.quoted_at && l.paste_parts?.parts?.length).map(async (l) => {
    const res = await checkPasteLine(l, prefixOf(byId.get(l.rfq_id)?.customer_code))
    const { error: e2 } = await supabase.from('pm_rfq_line').update({ ...res, checked_at: now }).eq('id', l.id)
    if (e2) throw e2
  }))
  await Promise.all((hs || []).map((h) => syncPriceDone(h)))
}

// 부품표 품목 점검 (v4.149.0) — 포털 품목 단가를 지금 값으로 다시 읽고, 단가 없는 부품을 센다
//   단가 없는 부품 키: 포털 품목이면 기준코드(구매자재가 품목 매입가로 넣음) · 아니면 「MPN:제조사품번」(요청 목록에서 바로 적음)
export async function checkPasteLine(l, prefix = '') {
  const pp = await refreshPasteParts(l.paste_parts, prefix)
  const miss = pasteMissing(pp)
  return { kind: 'assy', std_code: l.pn, project_id: null, item_id: null, part_count: pp.parts.length, noprice_count: miss.length, noprice_codes: miss.slice(0, 200), paste_parts: pp }
}
export const PASTE_SQL_HINT = '부품표 칸이 아직 없습니다 — Supabase 에서 「견적접수_부품표_반영_261104.sql」을 먼저 실행해 주세요'
const pasteErr = (e) => (/paste_parts|schema cache|does not exist/i.test(e?.message || '') ? new Error(PASTE_SQL_HINT) : e)
// 품목에 부품표 붙이기 · 고치기 (견적 접수 「📋 부품표」)
export async function savePasteParts(lineId, pp) {
  const { error } = await supabase.from('pm_rfq_line').update({ paste_parts: pp }).eq('id', lineId)
  if (error) throw pasteErr(error)
}
// 구매자재가 부품표 부품 단가를 적음 — 그 키가 든 품목 전부 → 그 접수 건들 다시 점검 (요청 끝 자동)
export async function savePastePrice(from, key, price, by) {
  const lines = [...new Map(from.map((f) => [f.line.id, f])).values()]
  for (const f of lines) {
    const { data, error } = await supabase.from('pm_rfq_line').select('paste_parts').eq('id', f.line.id).maybeSingle()   // 그 사이 바뀐 것 위에
    if (error) throw pasteErr(error)
    await savePasteParts(f.line.id, setPastePrice(data?.paste_parts || f.line.paste_parts, key, price, by))
  }
  const rfqs = [...new Map(lines.map((f) => [f.rfq.id, f.rfq])).values()]
  for (const r of rfqs) {
    const { data: ls, error } = await supabase.from('pm_rfq_line').select('*').eq('rfq_id', r.id)
    if (error) throw error
    await checkRfq({ ...r, lines: ls || [] })
  }
}

// 단가 요청 끝 — 보류 · 제출된 품목을 빼고 남은 품목이 모두 준비되면 (구매자재가 따로 안 눌러도)
export async function syncPriceDone(r, meName) {
  const { data: ls, error } = await supabase.from('pm_rfq_line').select('*').eq('rfq_id', r.id)   // * — 견적 불가 칸(noquote)은 SQL 전엔 없음
  if (error) throw error
  const open = (ls || []).filter(isOpenLine)
  // 견적 불가로 표시한 부품이 남은 품목은 영업이 품목을 정리할 때까지 끝으로 안 친다 (v4.128.0)
  //   — 구매자재 화면에 남아 있어야 「견적 불가로 표시한 부품」을 해제할 수 있다
  const done = (ls || []).length && open.every((l) => (l.kind || 'none') !== 'none' && missCount(l) === 0 && !nqBlockers(l).length)
  if (done && r.price_req_at && !r.price_done_at) {
    const t = new Date().toISOString()
    const { error: e2 } = await supabase.from('pm_rfq').update({ price_done_at: t, price_done_by: meName || null, updated_at: t }).eq('id', r.id)
    if (e2) throw e2
  }
}

// 구매자재 — 품목 보류 표시 (수급 어려움 · 단가 대기 · 해제)
export async function setLineHold(r, line, hold, memo, meName) {
  const t = new Date().toISOString()
  const patch = hold ? { hold, hold_memo: memo || null, hold_by: meName || null, hold_at: t } : { hold: null, hold_memo: null, hold_by: null, hold_at: null }
  const { error } = await supabase.from('pm_rfq_line').update(patch).eq('id', line.id)
  if (error) throw error
  if (hold) await syncPriceDone(r, meName)
}

// 견적 불가 표시 · 해제 (v4.100.0) — 사유 필수. 칸이 없으면(SQL 전) 알려 준다
export const NOQUOTE_SQL_HINT = '견적 불가 칸이 아직 없습니다 — Supabase 에서 「견적불가_반영_261026.sql」을 먼저 실행해 주세요'
export async function setLineNoquote(r, line, reason, memo, meName) {
  const t = new Date().toISOString()
  const patch = reason ? { noquote: reason, noquote_memo: memo || null, noquote_by: meName || null, noquote_at: t } : { noquote: null, noquote_memo: null, noquote_by: null, noquote_at: null }
  const { error } = await supabase.from('pm_rfq_line').update(patch).eq('id', line.id)
  if (error) throw new Error(/noquote/.test(error.message || '') ? NOQUOTE_SQL_HINT : error.message)
  if (reason) await syncPriceDone(r, meName)
}
// 부품 견적 불가 표시 · 해제 (v4.128.0) — 구매자재. 품목(줄)마다 nq_parts 에 부품 하나를 넣고 뺀다
//   줄을 다시 읽어서 고친다 (같은 품목에 다른 사람이 동시에 표시해도 안 지워지게)
export const NQ_PART_SQL_HINT = '부품별 견적 불가 칸이 아직 없습니다 — Supabase 에서 「견적불가_부품별_반영_261102.sql」을 먼저 실행해 주세요'
export async function setPartNoquote(r, lineId, code, entry) {
  const { data: cur, error: e1 } = await supabase.from('pm_rfq_line').select('*').eq('id', lineId).maybeSingle()
  if (e1) throw e1
  if (!cur) return
  if (!('nq_parts' in cur)) throw new Error(NQ_PART_SQL_HINT)
  const rest = nqAll(cur).filter((x) => String(x.code) !== String(code) || x.reopen_at)   // 재견적 이력은 그대로 둔다
  const next = entry ? [...rest, { code: String(code), ...entry, at: new Date().toISOString() }] : rest
  const { error } = await supabase.from('pm_rfq_line').update({ nq_parts: next }).eq('id', lineId)
  if (error) throw new Error(/nq_parts/.test(error.message || '') ? NQ_PART_SQL_HINT : error.message)
  if (entry) await syncPriceDone(r)
}

// 견적 불가 부품 목록에서 지우기 (v4.177.0) — 구매자재 목록에서만 안 보이게 (hidden: true)
//   견적 불가 표시는 그대로 → 단가 요청에 다시 들어가지 않고, 영업 견적 접수에는 사유가 계속 보인다
export async function hidePartNoquote(lineId, code) {
  const { data: cur, error: e1 } = await supabase.from('pm_rfq_line').select('*').eq('id', lineId).maybeSingle()
  if (e1) throw e1
  if (!cur) return
  if (!('nq_parts' in cur)) throw new Error(NQ_PART_SQL_HINT)
  const next = nqAll(cur).map((x) => (String(x.code) === String(code) && !x.reopen_at ? { ...x, hidden: true } : x))
  const { error } = await supabase.from('pm_rfq_line').update({ nq_parts: next }).eq('id', lineId)
  if (error) throw new Error(error.message)
}

// 모든 품목이 견적 불가 — 접수를 「불가」로 닫는다 (사유는 품목 사유를 모아서)
export async function closeNoquote(r, memo) {
  const reasons = [...new Set((r.lines || []).filter((l) => l.noquote).map((l) => l.noquote))].join(' · ')
  const { error } = await supabase.from('pm_rfq').update({ status: '불가', result_at: ymdKST(), result_memo: memo || reasons || null, updated_at: new Date().toISOString() }).eq('id', r.id)
  if (error) throw new Error(/check constraint|pm_rfq_status_chk/.test(error.message || '') ? NOQUOTE_SQL_HINT : error.message)
}

// 접수 수정 (v4.100.0) — 머리(건명 · 고객사 · 기한 …)와 품목(고치기 · 빼기 · 더하기). 바뀐 품목은 다시 점검한다
//   이미 견적 낸 품목(quoted_at)은 고치거나 뺄 수 없다
export async function editRfq(r, { head, lines, removed, added }) {
  const t = new Date().toISOString()
  const { error } = await supabase.from('pm_rfq').update({ ...head, updated_at: t }).eq('id', r.id)
  if (error) throw error
  const csChanged = head.customer_code != null && head.customer_code !== r.customer_code
  for (const l of lines || []) {
    const o = (r.lines || []).find((x) => x.id === l.id)
    if (!o || o.quoted_at) continue
    const pnChanged = String(o.pn || '').trim() !== String(l.pn || '').trim()
    const p = { pn: String(l.pn || '').trim(), name: l.name || null, rev: l.rev || null, qty: Number(l.qty) || 1 }
    if (pnChanged || csChanged) Object.assign(p, { checked_at: null, kind: null, std_code: null, project_id: null, item_id: null, part_count: 0, noprice_count: 0, noprice_codes: [] })
    if (pnChanged || csChanged || o.name !== p.name || o.rev !== p.rev || Number(o.qty) !== p.qty) {
      const { error: e1 } = await supabase.from('pm_rfq_line').update(p).eq('id', l.id)
      if (e1) throw e1
    }
  }
  const del = (removed || []).filter((id) => !(r.lines || []).find((x) => x.id === id)?.quoted_at)
  if (del.length) {
    const { error: e2 } = await supabase.from('pm_rfq_line').delete().in('id', del)
    if (e2) throw e2
  }
  if ((added || []).length) {
    const start = Math.max(0, ...(r.lines || []).map((x) => Number(x.line_no) || 0))
    const { error: e3 } = await supabase.from('pm_rfq_line').insert(added.map((l, i) => ({ rfq_id: r.id, line_no: start + i + 1, pn: l.pn, name: l.name || null, rev: l.rev || null, qty: Number(l.qty) || 1 })))
    if (e3) throw e3
  }
}

// 제출 — 고른 품목만 제출로 표시. 남은 품목(보류 · 미준비)은 split 이면 새 접수로 옮긴다
export async function submitRfq(r, { lineIds, quote_no, submitted_at, submit_amount, currency, split, meName }) {
  const t = new Date().toISOString()
  const pick = new Set(lineIds)
  const rest = (r.lines || []).filter((l) => !l.quoted_at && !l.noquote && !pick.has(l.id))   // 견적 불가 품목은 잔여로 안 옮김
  if (pick.size) {
    const { error } = await supabase.from('pm_rfq_line').update({ quoted_at: t, quote_no: quote_no || null }).in('id', [...pick])
    if (error) throw error
  }
  let child = null
  if (split && rest.length) {
    const { data, error } = await supabase.from('pm_rfq').insert({
      status: '진행', parent_id: r.id, customer_code: r.customer_code, customer_id: r.customer_id, title: `${r.title} (잔여)`, cust_ref: r.cust_ref, due_date: r.due_date,
      owner_name: r.owner_name, memo: [r.memo, `${r.title} 에서 나눔 — 보류 · 미준비 ${rest.length}품목`].filter(Boolean).join(' · '),
      price_req_at: r.price_req_at, price_req_by: r.price_req_by, created_name: meName || null, updated_at: t,
    }).select('*').single()
    if (error) throw error
    child = Array.isArray(data) ? data[0] : data
    const { error: e2 } = await supabase.from('pm_rfq_line').update({ rfq_id: child.id }).in('id', rest.map((l) => l.id))
    if (e2) throw e2
  }
  const allDone = !rest.length || (split && child)
  const patch = { quote_no: quote_no || null, submitted_at: submitted_at || null, submit_amount: submit_amount === '' || submit_amount == null ? null : Number(submit_amount), currency: currency || null, updated_at: t }
  if (allDone) patch.status = '제출'
  const { error: e3 } = await supabase.from('pm_rfq').update(patch).eq('id', r.id)
  if (e3) throw e3
  return { child, partial: !allDone }
}

export async function saveRfq({ head, lines, meName }) {
  const now = new Date().toISOString()
  const { data, error } = await supabase.from('pm_rfq').insert({ status: '진행', ...head, created_name: meName || null, updated_at: now }).select('*').single()
  if (error) throw error
  if (lines.length) {
    const { error: e2 } = await supabase.from('pm_rfq_line').insert(lines.map((l, i) => ({ rfq_id: data.id, line_no: i + 1, pn: l.pn, name: l.name || null, rev: l.rev || null, qty: Number(l.qty) || 1,
      ...(l.paste_parts ? { paste_parts: l.paste_parts } : {}) })))   // 부품표 (v4.149.0 · 있을 때만 — SQL 전에도 보통 접수는 그대로)
    if (e2) {
      if (lines.some((l) => l.paste_parts)) await supabase.from('pm_rfq').delete().eq('id', data.id)   // 머리만 남지 않게
      throw lines.some((l) => l.paste_parts) ? pasteErr(e2) : e2
    }
  }
  return data
}

// ↻ 재견적 요청 (v4.311.5 · 교한 요청) — 견적 불가였던 부품을 영업이 다시 요청
//   그 부품의 견적 불가 표시는 지우지 않고 이력(reopen_at …)으로 남기고, 부품 견적 불가 때문에 품목을 견적 불가로 닫아 둔 줄은 다시 연다
//   그다음 구매자재에 단가를 다시 요청한다 (단가 등록 화면에 「↻ 재견적 · 이전: 사유」로 보임)
export const reopenTargets = (r) => (r.lines || []).filter((l) => !l.quoted_at && !l.hold && nqBlockers(l).length)   // 보류 품목은 보류부터 풀어야 구매자재에 보임
export async function reopenNqParts(r, memo, meName) {
  const t = new Date().toISOString()
  let parts = 0
  for (const l0 of reopenTargets(r)) {
    const { data: cur, error: e1 } = await supabase.from('pm_rfq_line').select('*').eq('id', l0.id).maybeSingle()
    if (e1) throw e1
    if (!cur || cur.quoted_at || cur.hold) continue
    const bl = new Set(nqBlockers(cur).map(String))
    if (!bl.size) continue
    const next = nqAll(cur).map((x) => (!x.reopen_at && bl.has(String(x.code))
      ? { ...x, reopen_at: t, reopen_by: meName || null, reopen_memo: memo || null, ...(cur.noquote ? { line_noquote: cur.noquote } : {}) } : x))
    parts += bl.size
    // 품목을 견적 불가로 닫아 둔 줄은 다시 연다 (그 사유는 부품 이력의 line_noquote 에 남김)
    const patch = cur.noquote ? { nq_parts: next, noquote: null, noquote_memo: null, noquote_by: null, noquote_at: null } : { nq_parts: next }
    const { error } = await supabase.from('pm_rfq_line').update(patch).eq('id', cur.id)
    if (error) throw new Error(error.message)
  }
  await patchRfq(r.id, { price_req_at: t, price_req_by: meName || null, price_done_at: null, price_done_by: null })
  return parts
}

export async function patchRfq(id, patch) {
  const { error } = await supabase.from('pm_rfq').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', id)
  if (error) throw error
}

export async function deleteRfq(id) {
  const { error } = await supabase.from('pm_rfq').delete().eq('id', id)
  if (error) throw error
}

export const dday = (d, today) => {
  if (!d) return null
  return Math.round((new Date(d) - new Date(today)) / 86400000)
}
