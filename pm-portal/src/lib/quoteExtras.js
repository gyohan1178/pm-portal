// 매출견적 — 추가 비용 (v4.308.16 · 2026-12-09 교한 요청)
//   품목 아래에 켜고 끄는 4줄: 인건비(수량 × 단가) · 잡자재비(LOT 금액) · 기업이윤(%) · 관리비(%)
//   기업이윤 · 관리비 % 는 같은 기준 = 품목 합계 + 인건비 + 잡자재비 (켠 것만)
//   금액은 견적 통화 그대로 (원화는 원 단위 · 외화는 소수 2자리 반올림)
//   저장: pm_quotes.extra_costs (jsonb · 매출견적_추가비용_반영_261209.sql) — 칸이 없으면 합계만 저장된다

export const EXTRA_KEYS = ['labor', 'misc', 'profit', 'admin']
export const EXTRA0 = {
  labor: { on: false, qty: 1, price: 0 },
  misc: { on: false, price: 0 },
  profit: { on: false, pct: 5 },
  admin: { on: false, pct: 10 },
}
export const EXTRA_LABEL = {
  labor: { ko: '인건비', en: 'Labor' },
  misc: { ko: '잡자재비', en: 'Misc. Materials' },
  profit: { ko: '기업이윤', en: 'Profit' },
  admin: { ko: '관리비', en: 'Overhead' },
}
export const EXTRA_SQL_HINT = '추가 비용 칸이 아직 없어 합계만 저장했습니다 — 매출견적_추가비용_반영_261209.sql 을 돌리면 항목별로 남습니다'

const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0)
export const roundCur = (v, cur) => (cur === 'KRW' ? Math.round(n(v)) : Math.round(n(v) * 100) / 100)

// 저장된 값 · 보관함 값을 안전하게 펼친다 (없는 칸은 기본값)
export function normExtras(x) {
  const src = x && typeof x === 'object' ? x : {}
  const out = {}
  for (const k of EXTRA_KEYS) {
    const s = src[k] && typeof src[k] === 'object' ? src[k] : {}
    out[k] = { ...EXTRA0[k], ...Object.fromEntries(Object.entries(s).filter(([kk]) => kk in EXTRA0[k])), on: !!s.on }
  }
  return out
}

export const anyExtra = (ex) => EXTRA_KEYS.some((k) => ex?.[k]?.on)

// 계산 — itemsAmount: 품목 합계(견적 통화)
//   반환 { rows:[{key, qty, price, pct, base, amount}], base, sum, direct }  · rows 는 켠 것만
export function calcExtras(ex, itemsAmount, cur) {
  const e = normExtras(ex)
  const labor = e.labor.on ? roundCur(n(e.labor.qty) * n(e.labor.price), cur) : 0
  const misc = e.misc.on ? roundCur(e.misc.price, cur) : 0
  const base = roundCur(n(itemsAmount) + labor + misc, cur)
  const profit = e.profit.on ? roundCur(base * n(e.profit.pct) / 100, cur) : 0
  const admin = e.admin.on ? roundCur(base * n(e.admin.pct) / 100, cur) : 0
  const rows = []
  if (e.labor.on) rows.push({ key: 'labor', qty: n(e.labor.qty), price: n(e.labor.price), amount: labor })
  if (e.misc.on) rows.push({ key: 'misc', price: n(e.misc.price), amount: misc })
  if (e.profit.on) rows.push({ key: 'profit', pct: n(e.profit.pct), base, amount: profit })
  if (e.admin.on) rows.push({ key: 'admin', pct: n(e.admin.pct), base, amount: admin })
  return { rows, base, sum: roundCur(labor + misc + profit + admin, cur), direct: roundCur(labor + misc, cur) }
}

// 저장용 — 켠 것만 · 하나도 없으면 null
export function extrasForSave(ex, itemsAmount, cur) {
  const c = calcExtras(ex, itemsAmount, cur)
  if (!c.rows.length) return null
  return { v: 1, currency: cur, items: roundCur(itemsAmount, cur), base: c.base, sum: c.sum, rows: c.rows }
}

// 저장된 것(extrasForSave 모양) → 화면 상태
export function extrasFromSaved(saved) {
  const out = normExtras(null)
  for (const r of saved?.rows || []) {
    if (!EXTRA_KEYS.includes(r.key)) continue
    if (r.key === 'labor') out.labor = { on: true, qty: n(r.qty), price: n(r.price) }
    if (r.key === 'misc') out.misc = { on: true, price: n(r.price) }
    if (r.key === 'profit' || r.key === 'admin') out[r.key] = { on: true, pct: n(r.pct) }
  }
  return out
}

// 인쇄 · 엑셀에 찍는 수량 칸 글자 — 2 / LOT / 5%
export const extraQtyText = (r) => (r.key === 'labor' ? String(r.qty) : r.key === 'misc' ? 'LOT' : `${r.pct}%`)
// 단가 칸 값 — 인건비 · 잡자재비는 단가, 기업이윤 · 관리비는 기준 금액
export const extraPriceVal = (r) => (r.key === 'profit' || r.key === 'admin' ? r.base : r.price)
