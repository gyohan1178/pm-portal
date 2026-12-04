// 생산관리 품목군 구분 (v4.300.0 · 12/4 교한 — 모든 고객사 통일 · 목업 B안)
//
//   품목군 = Edwards 는 파트(메인 ASSY) · 그 밖(AX · VM · CSK)은 품번
//     (VM 은 품번 칸이 프로젝트 — Nardo · NK_IC …)
//   평소(일정순): 순서는 그대로, 줄 왼쪽에 3px 색 띠만 — 상태 · 납품 색과 안 겹치게 바탕은 건드리지 않는다
//   「🎨 품목군으로 묶기」: 같은 품목군끼리 붙이고 머리줄(이름 · n줄 · 가장 빠른 날짜). 묶음 안은 원래(일정) 순서
//
//   색은 품목군 순서(대응표 순서 → 이름순)대로 팔레트를 돌려 쓴다 — 품목군이 팔레트보다 많으면 색이 되풀이되고, 구분은 머리줄 이름으로.

// bar = 띠 색 (hex) · chip = 이름 칩 (Tailwind — 글자 그대로 둬야 빌드에 들어간다)
export const GROUP_PALETTE = [
  { bar: '#3b82f6', chip: 'bg-blue-50 text-blue-700' },
  { bar: '#14b8a6', chip: 'bg-teal-50 text-teal-700' },
  { bar: '#f59e0b', chip: 'bg-amber-50 text-amber-700' },
  { bar: '#f43f5e', chip: 'bg-rose-50 text-rose-700' },
  { bar: '#6366f1', chip: 'bg-indigo-50 text-indigo-700' },
  { bar: '#06b6d4', chip: 'bg-cyan-50 text-cyan-700' },
  { bar: '#84cc16', chip: 'bg-lime-50 text-lime-700' },
  { bar: '#f97316', chip: 'bg-orange-50 text-orange-700' },
  { bar: '#ec4899', chip: 'bg-pink-50 text-pink-700' },
  { bar: '#64748b', chip: 'bg-slate-100 text-slate-700' },
]
export const NO_GROUP = '미분류'
const NONE = { bar: '#e2e8f0', chip: 'bg-slate-100 text-slate-500' }

// 품번은 고객사 접두(AX- · CS- · VM- · ED-)를 떼고 본다 — 같은 품번이 접두 있고 없이 섞여 들어와도 한 묶음
export function prodGroupKey(r, isED) {
  const v = isED ? String(r?.part || '').trim() : String(r?.pn || '').trim().replace(/^(AX|CS|VM|ED)-/i, '')
  return v || NO_GROUP
}

// order = 먼저 놓을 품목군 이름 (Edwards = ⚙ 메인 ASSY 대응표의 파트 순서)
function rankOf(order) {
  const m = new Map()
  ;(order || []).forEach((k, i) => { const s = String(k || '').trim(); if (s && !m.has(s)) m.set(s, i) })
  return m
}

// 이름 → 팔레트 번호 (이름만으로 정함 — 다른 품번이 새로 생겨도 이 품번 색은 그대로)
function hashIdx(s) {
  let h = 0
  for (const ch of String(s)) h = (h * 31 + ch.codePointAt(0)) >>> 0
  return h % GROUP_PALETTE.length
}

// 품목군 → 색. 색은 이름마다 고정:
//   Edwards = ⚙ 메인 ASSY 대응표 순서대로 팔레트 (대응표에 없는 예전 이름 EUV · H2D … 은 legacy 색 · 그 밖은 회색)
//   그 밖 = 품번 이름으로 정한 색 (품번이 팔레트보다 많으면 같은 색이 날 수 있음 — 구분은 머리줄 이름으로)
export function groupColorMap(rows, isED, order = [], legacy = null) {
  const rank = rankOf(order)
  const keys = new Set((rows || []).map(r => prodGroupKey(r, isED)).filter(k => k !== NO_GROUP))
  const of = (k) => {
    const s = String(k || '').trim()
    if (!s || s === NO_GROUP) return NONE
    if (isED) {
      if (rank.has(s)) return GROUP_PALETTE[rank.get(s) % GROUP_PALETTE.length]
      if (legacy && legacy[s]) return { bar: legacy[s].bar, chip: legacy[s].chip }
      return NONE
    }
    return GROUP_PALETTE[hashIdx(s)]
  }
  return { of, size: keys.size }
}

// 품목군으로 묶기 — list 는 화면 목록 (월 머리줄 _month 포함 가능 · 빼고 다시 짠다)
//   묶음 순서: 대응표 순서 → 가장 빠른 날짜 → 이름. 묶음 안은 들어온 순서 그대로
export function groupByKind(list, { isED, dateOf, order = [] }) {
  const rank = rankOf(order)
  const m = new Map()
  for (const r of list || []) {
    if (!r || r._month || r._grp) continue
    const k = prodGroupKey(r, isED)
    if (!m.has(k)) m.set(k, { key: k, rows: [], first: null, name: '' })
    const g = m.get(k)
    g.rows.push(r)
    if (!g.name && r.name && !isED) g.name = String(r.name)
    const d = r.status === '완료' ? null : (dateOf ? dateOf(r) : r.req_date)
    const d10 = d ? String(d).slice(0, 10) : null
    if (d10 && (!g.first || d10 < g.first)) g.first = d10
  }
  const gs = [...m.values()].sort((a, b) =>
    (a.key === NO_GROUP) - (b.key === NO_GROUP)
    || ((rank.has(a.key) ? rank.get(a.key) : 1e9) - (rank.has(b.key) ? rank.get(b.key) : 1e9))
    || (a.first || '9999').localeCompare(b.first || '9999')
    || a.key.localeCompare(b.key))
  const out = []
  for (const g of gs) { out.push({ _grp: g.key, n: g.rows.length, first: g.first, name: g.name }); out.push(...g.rows) }
  return out
}

export const isDataRow = (r) => !!r && !r._month && !r._grp

// 고객사마다 「품목군으로 묶기」를 켰는지 기억 (검색어 · 날짜처럼 지우는 값이 아니라 보기 방식)
const KIND_KEY = 'pm.prodKind.v1'
export function loadKindView(code) {
  try { return !!JSON.parse(localStorage.getItem(KIND_KEY) || '{}')[code] } catch { return false }
}
export function saveKindView(code, on) {
  try { const o = JSON.parse(localStorage.getItem(KIND_KEY) || '{}'); o[code] = !!on; localStorage.setItem(KIND_KEY, JSON.stringify(o)) } catch { /* */ }
}
