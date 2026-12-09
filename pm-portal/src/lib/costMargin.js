// 원가 총괄 · 마진율 (v4.281.0) — 상위품번마다 최근 매출견적(어셈블리 줄)을 붙여 마진을 낸다
//   견적가 · 인건비 · 견적 당시 원가는 매출견적(pm_quote_items · pm_quotes)에 저장된 값 그대로
//   지금 원가 = 원가 총괄의 원자재 합계(현재 단가) + 그 견적의 인건비 · 견적이력 「품번별」 마진과 같은 식
import { supabase } from './supabase'
import { fetchAll } from './paginate'
import { stripPrefix } from './custPrefix'

export const QUOTE_ST = { draft: '작성', sent: '발송', won: '수주', lost: '실주' }
const keyOf = (code) => stripPrefix(String(code || '')).toUpperCase().replace(/\s+/g, '')

// 이 고객사의 매출견적 어셈블리 줄 전부 (작은 표 — 견적 수 × 줄)
export async function fetchAssyQuotes(csId) {
  if (!csId) return []
  return fetchAll(() => supabase
    .from('pm_quote_items')
    .select('id, quote_id, std_code, qty, unit_price, labor_krw, material_krw, cost_krw, pm_quotes!inner(quote_no, quote_date, currency, sell_rate, status, customer_id, quote_kind, created_at)')
    .eq('line_kind', 'assy')
    .eq('pm_quotes.quote_kind', 'sales')
    .eq('pm_quotes.customer_id', csId)
    .order('id', { ascending: true }))
}

// 품번별 가장 최근 견적 — wonOnly 면 수주(won)만. 같은 날이면 늦게 만든 것
export function latestByCode(lines, wonOnly = false) {
  const m = new Map()
  for (const l of lines || []) {
    const q = l.pm_quotes || {}
    if (wonOnly && q.status !== 'won') continue
    if (q.status === 'lost' && !wonOnly) continue          // 실주는 기준에서 뺀다
    if (!(Number(l.unit_price) > 0)) continue
    const k = keyOf(l.std_code)
    if (!k) continue
    const cur = m.get(k)
    const rank = (x) => `${x.pm_quotes?.quote_date || ''}|${x.pm_quotes?.created_at || ''}|${String(x.id).padStart(12, '0')}`
    if (!cur || rank(l) > rank(cur)) m.set(k, l)
  }
  return m
}
export const quoteFor = (map, code) => map.get(keyOf(code)) || null

// 마진 — rate: 'quote' = 그 견적에 쓴 환율(없으면 manualRate) · 'manual' = manualRate
export function marginOf(row, q, { rate = 'quote', manualRate = 1400 } = {}) {
  if (!q) return null
  const qh = q.pm_quotes || {}
  const cur = String(qh.currency || 'KRW').toUpperCase()
  if (cur !== 'KRW' && cur !== 'USD') return null        // 다른 통화는 환율을 몰라 마진을 내지 않는다
  const krw = cur === 'KRW'
  const fx = krw ? 1 : (rate === 'quote' ? (Number(qh.sell_rate) || Number(manualRate)) : Number(manualRate))
  const price = Number(q.unit_price) * fx
  if (!(price > 0)) return null
  const labor = Number(q.labor_krw) || 0
  const material = Number(row?.total_krw) || 0
  const cost = material + labor
  const pct = (price - cost) / price
  const thenCost = Number(q.cost_krw) || null
  const thenPct = thenCost ? (price - thenCost) / price : null
  return { price, fx, labor, cost, pct, thenPct, drop: thenPct == null ? null : pct - thenPct, currency: krw ? 'KRW' : 'USD' }
}
export const marginTone = (p) => (p == null ? '' : p < 0 ? 'bg-rose-100 text-rose-700' : p < 0.15 ? 'bg-amber-100 text-amber-700' : 'bg-emerald-100 text-emerald-700')
