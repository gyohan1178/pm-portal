// Edwards 생산관리 — 프로젝트 칩 · 기간 · 「현장용 보기」 · A4 출력 묶음 (v4.296.0 · 황주현 12/3 요청서 4번 · 5번)
//
//   칩 = 파트 구분 여러 개 고르기 (EUV · H2D · MFM · BDM · SIC …) — 아무것도 안 고르면 전체
//   기간 = 이번 주 · 다음 주 (월~일) — 납기가 그 주이거나 현장작업일이 그 주에 걸친 호기
//   현장용 보기 = 칩 · 발주서 조건 묶음에 이름을 붙여 pm_settings 「ed_site_views」에 저장 (모두 같이 씀 · 기본 보기 하나)
//     고치기는 구매자재 · 관리자 (요청서 6번). 내가 마지막에 고른 칩은 이 브라우저에 기억 (기간 · 요약 칸은 기억 안 함)
import { kindOf } from './edForecast'
import { siteKey } from './edSiteWork'

export const VIEWS_KEY = 'ed_site_views'
export const FILTER_MEM = 'pm.edFilter.v1'

// ── 칩 ──
const KNOWN = ['EUV', 'H2D', 'MFM', 'BDM', 'SIC', 'ASML', 'GEN4']
export function partGroupOf(r) {
  const k = kindOf(r)
  if (k === 'EUV') return 'EUV'
  if (k && k.startsWith('H2D')) return 'H2D'
  const p = String(r?.part || '').trim().toUpperCase()
  return KNOWN.includes(p) ? p : '기타'
}
// 지금 줄에 있는 칩 (정해 둔 순서 → 기타)
export function chipsOf(rows) {
  const n = new Map()
  for (const r of rows || []) { const g = partGroupOf(r); n.set(g, (n.get(g) || 0) + 1) }
  return [...KNOWN, '기타'].filter((k) => n.has(k)).map((k) => ({ key: k, n: n.get(k) }))
}

// ── 기간 (월~일 · 이 PC 날짜 기준) ──
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
export function weekRange(which, today = new Date()) {
  const t = new Date(today.getFullYear(), today.getMonth(), today.getDate())
  const mon = new Date(t); mon.setDate(t.getDate() - ((t.getDay() + 6) % 7) + (which === 'next' ? 7 : 0))
  const sun = new Date(mon); sun.setDate(mon.getDate() + 6)
  return { from: iso(mon), to: iso(sun) }
}
export const PERIOD_LABEL = { all: '기간 전체', this: '이번 주', next: '다음 주' }
export function periodText(p, today) {
  if (!p || p === 'all') return ''
  const w = weekRange(p, today)
  return `${PERIOD_LABEL[p]} ${+w.from.slice(5, 7)}/${+w.from.slice(8)}~${+w.to.slice(5, 7)}/${+w.to.slice(8)}`
}
// 납기(date) 가 그 주 · 또는 현장작업일(site)이 그 주에 걸침
export function inPeriod(date, site, p, today) {
  if (!p || p === 'all') return true
  const w = weekRange(p, today)
  const d = date ? String(date).slice(0, 10) : null
  if (d && d >= w.from && d <= w.to) return true
  const a = site?.start_date ? String(site.start_date).slice(0, 10) : null
  const b = site?.end_date ? String(site.end_date).slice(0, 10) : null
  if (!a && !b) return false
  return (a || b) <= w.to && (b || a) >= w.from
}
export const siteOfRow = (siteMap, r) => siteMap?.get(siteKey(r.pn, r.hogi)) || null

// ── 내 조건 기억 (칩 · 발주서만) ──
export function loadFilterMem() {
  try { const v = JSON.parse(localStorage.getItem(FILTER_MEM) || 'null'); return v && Array.isArray(v.kinds) ? { kinds: v.kinds, po: v.po || 'all' } : null } catch { return null }
}
export function saveFilterMem(f) {
  try { localStorage.setItem(FILTER_MEM, JSON.stringify({ kinds: f.kinds || [], po: f.po || 'all' })) } catch { /* */ }
}

// ── 현장용 보기 (pm_settings) ──
export function cleanViews(v) {
  const list = (Array.isArray(v?.list) ? v.list : [])
    .map((x) => ({ name: String(x?.name || '').trim().slice(0, 20), kinds: Array.isArray(x?.kinds) ? x.kinds.map(String) : [], po: ['all', 'no', 'yes'].includes(x?.po) ? x.po : 'all' }))
    .filter((x, i, a) => x.name && a.findIndex((y) => y.name === x.name) === i)
  const def = list.some((x) => x.name === v?.def) ? v.def : null
  return { list, def }
}
export async function loadViews(supabase) {
  const { data, error } = await supabase.from('pm_settings').select('value').eq('key', VIEWS_KEY).maybeSingle()
  if (error) throw error
  return cleanViews(data?.value)
}
export async function saveViews(supabase, views, by) {
  const at = new Date().toISOString()
  const value = { ...cleanViews(views), by: by || null, at }
  const { error } = await supabase.from('pm_settings').upsert({ key: VIEWS_KEY, value, updated_at: at }, { onConflict: 'key' })
  if (error) throw error
  return value
}
export const sameView = (f, v) => !!v && (f.po || 'all') === v.po && [...(f.kinds || [])].sort().join(',') === [...v.kinds].sort().join(',')
export function viewText(v) {
  return `${v.kinds.length ? v.kinds.join(' · ') : '파트 전체'}${v.po === 'no' ? ' · 발주서 미접수' : v.po === 'yes' ? ' · 발주서 접수' : ''}`
}
