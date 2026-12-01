// 자재 요청 — 엑셀에서 「품번 · 수량」 두 열을 복사해 여러 품목을 한 번에 (v4.262.0)
//   왼쪽 품번(또는 제조사품번) · 오른쪽 수량. 칸이 더 있으면 머리글(품번 · 수량)까지 같이 복사한다.
//   ⚠ 잘못 읽느니 세운다 — 수량 칸 · 품번 칸이 분명하지 않으면 추측하지 않고 err 로 남겨 화면에서 고치게 한다.
//   요청하는 사람도 쓰므로 단가 · 재고 칸은 받지 않는다 (품목 찾기 칸만).
import { supabase } from './supabase'
import { pgQuote } from './pgFilter'

const s = (v) => String(v ?? '').trim()
const hd = (v) => s(v).replace(/[(（[].*?[)）\]]/g, '').replace(/\s+/g, '').toLowerCase()
const CODE1 = /^(품번|품목번호|기준코드|자재번호|자재코드|품목코드|부품번호|부품코드|제조사품번|p\/?n|part|partno\.?|partnumber|part#|mpn)$/   // 먼저 보는 품번 머리글
const CODE2 = /^(코드|item|itemno\.?|itemcode|code)$/                                                                                                  // 「Item」은 줄 번호인 표가 많아 뒤에
const HEAD_QTY = /^(수량|총수량|요청수량|필요수량|불출수량|소요량|총소요량|개수|q'?ty|totalqty|quantity)$/
const isQtyHead = (v) => HEAD_QTY.test(hd(v)) && !/재고|보유|입고|잔량|stock|on\s*hand/i.test(s(v))
const SKIP = /^(합계|소계|총계|계|total|sum|subtotal)$/i
const EA = /^(ea|pcs?|개)$/i

// 수량 글 → { q, unit } ('1,500' · '7 EA' · '2.5' · '3롤') — 못 읽으면 null (음수 · 1,50 · R12 …)
export function qtyOf(v) {
  const m = s(v).match(/^\+?\s*(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?\s*([a-zA-Z가-힣]{1,4})?\.?$/)
  if (!m) return null
  const u = (m[3] || '').toLowerCase()
  if (u && !/^(ea|pcs?|개|m|mm|set|대|롤|봉|팩|세트)$/.test(u)) return null
  const q = Number(m[1].replace(/,/g, '') + (m[2] || ''))
  return Number.isFinite(q) ? { q, unit: u && !EA.test(u) ? u : '' } : null
}

// 엑셀이 준 글 → 줄 · 칸. 칸 안 줄바꿈("…")은 한 칸으로 본다
function splitTsv(text) {
  const t = String(text || '').replace(/﻿/g, '').replace(/\r\n?/g, '\n')
  const rows = [[]]
  let cur = '', start = true
  for (let i = 0; i < t.length; i++) {
    const c = t[i]
    if (c === '"' && start) {   // 「"글 ⏎ 글"」 한 칸 — 안에 탭이 있으면 짝이 안 맞는 따옴표로 보고 그냥 글자로 읽는다
      const m = t.slice(i, i + 2000).match(/^"((?:[^"\t]|"")*)"(?=\t|\n|$)/)
      if (m && m[1].includes('\n')) { cur = m[1].replace(/""/g, '"').replace(/\n/g, ' '); i += m[0].length - 1; start = false; continue }
    }
    if (c === '\t') { rows[rows.length - 1].push(s(cur)); cur = ''; start = true } else if (c === '\n') { rows[rows.length - 1].push(s(cur)); cur = ''; start = true; rows.push([]) } else { cur += c; start = false }
  }
  rows[rows.length - 1].push(s(cur))
  return rows
}

// 붙인 글 → [{ line, raw, qty, unit, err }]
export function parseReqPaste(text) {
  const out = []
  let qtyCol = null, codeCol = null, ambig = false
  splitTsv(text).forEach((cells0, i) => {
    let cells = cells0
    if (!cells.some(Boolean)) return
    if (cells.length === 1) {   // 탭이 없으면 — 두 칸 이상 띄운 것만 나눈다 (한 칸 · 쉼표는 품번 글자일 수 있다)
      const m = cells[0].match(/^(.+?)\s{2,}(\S+(?:\s(?:ea|pcs?|개))?)$/i)
      cells = m ? [s(m[1]), s(m[2])] : [cells[0]]
    }
    const filled = cells.filter(Boolean)
    // 머리글 줄 — 숫자 칸이 하나라도 있으면 자료 줄이다
    if (!cells.some((c) => qtyOf(c)) && cells.some((c) => isQtyHead(c) || CODE1.test(hd(c)) || CODE2.test(hd(c)))) {
      const qs = cells.map((c, k) => (isQtyHead(c) ? k : -1)).filter((k) => k >= 0)
      const c1 = cells.findIndex((x) => CODE1.test(hd(x))), c2 = cells.findIndex((x) => CODE2.test(hd(x)))
      ambig = qs.length > 1
      qtyCol = qs.length === 1 ? qs[0] : null; codeCol = c1 >= 0 ? c1 : c2 >= 0 ? c2 : null
      return
    }
    if (SKIP.test(filled[0])) return
    const push = (raw, q, err, col) => out.push({ col, line: i + 1, raw, qty: q ? q.q : null, unit: q?.unit || '', err: err || (!q ? '수량 없음' : !(q.q > 0) ? '수량 0' : '') })
    const ci = codeCol != null ? codeCol : cells.findIndex(Boolean)
    const raw = s(cells[ci])
    if (!raw) { push(filled[0], null, '품번 칸이 비었음'); return }
    if (/^\d(\.\d+)?E\+\d+$/i.test(raw)) { push(raw, null, '품번이 숫자로 깨짐'); return }
    if (/^\d{1,3}$/.test(raw) && (codeCol != null || cells.filter(Boolean).length > 2)) { push(raw, null, '품번 칸 확인 — 줄 번호로 보임'); return }
    if (ambig) { push(raw, null, '수량 칸 확인 — 수량 머리글이 여럿'); return }
    if (qtyCol != null && qtyCol !== ci) { push(raw, qtyOf(cells[qtyCol])); return }
    // 머리글 없이 붙인 줄
    const rest = cells.map((c, k) => ({ c, k })).filter((x) => x.k > ci && x.c)
    const nums = rest.filter((x) => qtyOf(x.c))
    // 숫자 칸이 여럿이거나, 머리글에 「수량」이 없는데 칸이 여럿이면 고르지 않는다
    if (nums.length > 1 || (codeCol != null && rest.length > 1)) { push(raw, null, '수량 칸 확인 — 머리글까지 복사'); return }
    push(raw, nums.length ? qtyOf(nums[0].c) : null, '', codeCol == null && nums.length ? nums[0].k - ci : undefined)
  })
  // 머리글 없이 붙인 줄은 수량이 늘 같은 칸에 있어야 한다 — 다른 칸에서 읽힌 줄(수량이 빈 줄)은 세운다
  const cols = out.filter((r) => r.col != null && !r.err)
  if (cols.length) {
    const cnt = new Map(); cols.forEach((r) => cnt.set(r.col, (cnt.get(r.col) || 0) + 1))
    if (cnt.size > 1) {
      const top = [...cnt.entries()].sort((a, b) => b[1] - a[1])
      const main = top[0][1] > top[1][1] ? top[0][0] : null
      cols.forEach((r) => { if (r.col !== main) { r.qty = null; r.unit = ''; r.err = '수량 칸 확인 — 다른 줄과 칸이 다름' } })
    }
  }
  return out.map(({ col, ...r }) => r)
}

// ── 품목 찾기 ── 기준코드(접두 생략 가능) · 제조사품번
//   저절로 고르는 것은 띄어쓰기 · 하이픈만 다를 때까지 — 점 · 빗금이 다르면 후보로만 보인다 (R1.25-4 ≠ R125-4)
const PFX = { AX: 'AX-', ED: 'ED-', VM: 'VM-', CSK: 'CS-' }
const COLS = 'id,std_code,name,unit,manufacturer,manufacturer_code'
const norm = (v) => s(v).toUpperCase().replace(/[\s\-_./()]/g, '')
const strict = (v) => s(v).toUpperCase().replace(/[\s-]/g, '')
const hasPfx = (v) => /^(AX|ED|VM|CS)-/i.test(v)

// 붙인 수량에 단위가 있는데 품목 단위와 다르면 세운다
export const unitErr = (l, it) => (l.unit && l.unit !== s(it?.unit).toLowerCase() ? `단위 확인 (${l.qty}${l.unit} · 품목은 ${it?.unit || 'EA'})` : '')

export async function matchReqPaste(lines, custCode, { noMerge = false } = {}) {
  const raws = [...new Set(lines.map((l) => s(l.raw).toUpperCase()).filter(Boolean))]
  const codes = [...new Set(raws.filter((r) => !/["\\,()]/.test(r)).flatMap((r) => (hasPfx(r) ? [r] : [r, ...Object.values(PFX).map((p) => p + r)])))]
  const byCode = new Map(), byMpn = new Map()
  for (let i = 0; i < codes.length; i += 150) {
    const { data, error } = await supabase.from('items').select(COLS).in('std_code', codes.slice(i, i + 150))
    if (error) throw error
    ;(data || []).forEach((x) => byCode.set(x.std_code.toUpperCase(), x))
  }
  // 기호 자리는 아무 글자로 보고 찾은 뒤 기호를 떼고 같은 것만. 토막이 짧은 것(1-2-3)은 글자 그대로만
  const patOf = (r) => { const segs = r.split(/[\s\-./()%_*\\]+/).filter(Boolean); return segs.some((x) => x.length >= 3) ? r.replace(/[\s\-./()%_*\\]+/g, '%') : /[%_*\\]/.test(r) ? null : r }
  const pats = [...new Set(raws.filter((r) => norm(r).length >= 4).map(patOf).filter(Boolean))]
  const find = async (part) => {
    const { data, error } = await supabase.from('items').select(COLS).or(part.map((x) => `manufacturer_code.ilike.${pgQuote(x)}`).join(',')).limit(1000)
    if (error) throw error
    if ((data || []).length >= 1000) { if (part.length === 1) return; const h = Math.ceil(part.length / 2); await find(part.slice(0, h)); await find(part.slice(h)); return }   // 너무 많이 걸리면 나눠서
    ;(data || []).forEach((x) => { const k = norm(x.manufacturer_code); const a = byMpn.get(k) || []; if (!a.some((y) => y.id === x.id)) a.push(x); byMpn.set(k, a) })
  }
  for (let i = 0; i < pats.length; i += 30) await find(pats.slice(i, i + 30))
  const pfx = PFX[String(custCode || '').toUpperCase()] || ''
  const mine = (x) => !pfx || String(x.std_code).startsWith(pfx)
  const rows = lines.map((l) => {
    const r = s(l.raw).toUpperCase()
    const exact = byCode.get(r) || null
    const pre = hasPfx(r) ? [] : Object.values(PFX).map((p) => byCode.get(p + r)).filter(Boolean)
    const mpn = byMpn.get(norm(r)) || []
    const cands = []
    for (const x of [exact, ...pre.sort((a, b) => mine(b) - mine(a)), ...mpn.slice().sort((a, b) => mine(b) - mine(a))]) if (x && !cands.some((y) => y.id === x.id)) cands.push(x)
    // 확실할 때만 저절로 고른다: 기준코드가 글자 그대로 / 고른 고객사 접두를 붙인 것 하나 / 후보가 하나뿐이고 그 고객사 것
    const own = pfx ? pre.filter(mine) : []
    const item = exact || (own.length === 1 && !mpn.some((m) => mine(m) && m.id !== own[0].id) ? own[0] : null) || (cands.length === 1 && mine(cands[0]) && (pre.length === 1 || strict(cands[0].manufacturer_code) === strict(r)) ? cands[0] : null)
    return { ...l, cands, item, auto: !!item, times: 1, err: l.err || (item ? unitErr(l, item) : '') }
  })
  return noMerge ? rows : mergeSame(rows)
}
// 같은 품목이 여러 줄이면 하나로 (못 찾은 것은 글자가 똑같을 때만)
export function mergeSame(rows) {
  const by = new Map(), out = []
  for (const r of rows) {
    const k = r.err ? null : r.item ? `i${r.item.id}` : r.cands.length ? null : `t${s(r.raw).toUpperCase()}|${r.unit || ''}`
    if (k && by.has(k)) { const f = by.get(k); f.qty = Math.round((f.qty + r.qty) * 1000) / 1000; f.times += r.times; continue }
    const c = { ...r }
    if (k) by.set(k, c)
    out.push(c)
  }
  return out
}
