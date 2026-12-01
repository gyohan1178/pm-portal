// 자재 요청 목록 — 담당자가 보기 좋게 (2026-10-06)
//   요청이 쌓이면 등록 순 한 줄 목록에서는 「내 것 · 급한 것」을 눈으로 찾아야 했다.
//     ① 처리자별 건수 · 「내 담당」 · 미배정
//     ② 급한 순 구간: 지금 볼 것(필요일 지남 · 긴급) → 이번 주 → 다음 주 이후 → 필요일 없음
//     ③ 요약 지표: 필요일 지남 · 불출 예정일 지남 · 미배정 · 긴급
//   화면과 떼어 두어 시험하기 쉽게 한다. 건수는 「요청(요청번호)」 단위다 — 품목 줄 수가 아니다.
const isOpen = (s) => s !== '완료' && s !== '반려'
const p2 = (n) => String(n).padStart(2, '0')
export const ymdLocal = (d = new Date()) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`
const atNoon = (ymd) => { const [y, m, d] = String(ymd).slice(0, 10).split('-').map(Number); return new Date(y, m - 1, d, 12) }
// 오늘부터 며칠 뒤인가 (지났으면 음수). 날짜가 아니면 null
//   ⚠ new Date('2026-10-06') 은 UTC 자정(한국 09시)이라 그대로 빼면 하루 어긋난다 → 둘 다 이 PC 날짜로 센다
export const daysTo = (date, today = ymdLocal()) => {
  if (!/^\d{4}-\d{2}-\d{2}/.test(String(date || ''))) return null
  return Math.round((atNoon(date) - atNoon(today)) / 86400000)
}
// 이번 주 일요일까지 며칠 남았나 (월요일 시작)
export const daysToWeekEnd = (today = ymdLocal()) => { const w = atNoon(today).getDay() || 7; return 7 - w }

// 같은 요청번호끼리 묶는다
export function groupRequests(list) {
  const groups = [], by = new Map()
  ;(list || []).forEach((r) => {
    const key = r.req_no || `_${r.id}`
    let g = by.get(key)
    if (!g) { g = { key, head: r, items: [] }; by.set(key, g); groups.push(g) }
    g.items.push(r)
  })
  return groups
}

export const BUCKETS = [
  { key: 'now',   label: '지금 볼 것',   tone: 'red' },
  { key: 'week',  label: '이번 주',      tone: 'amber' },
  { key: 'later', label: '다음 주 이후', tone: 'blue' },
  { key: 'none',  label: '필요일 없음',  tone: 'gray' },
]

export function decorate(g, today = ymdLocal()) {
  const h = g.head
  const openItems = g.items.filter((r) => isOpen(r.status))
  const live = openItems.length > 0
  const d = daysTo(h.need_date, today)
  const handlers = [...new Set(g.items.map((r) => String(r.handler || '').trim()).filter(Boolean))]
  // 주겠다고 한 날(불출 예정일)이 지났는데 아직 안 나간 품목
  const late = openItems.map((r) => daysTo(r.ready_date, today)).filter((x) => x !== null && x < 0)
  const overdue = live && d !== null && d < 0
  const urgent = live && h.urgency === '긴급'
  const bucket = overdue || urgent ? 'now' : d === null ? 'none' : d <= daysToWeekEnd(today) ? 'week' : 'later'
  return { ...g, d, live, overdue, urgent, handlers, unassigned: live && handlers.length === 0,
    readyLate: late.length > 0, readyLateDays: late.length ? -Math.min(...late) : 0, bucket }
}

// 처리자로 걸렀을 때 — 다른 사람에게 넘긴 줄은 빼고 그 사람 줄만 (2026-12-01)
//   아직 아무도 안 맡은 줄은 누구에게든 보인다 (빼면 아무 데서도 안 보이게 된다)
//   그 사람의 진행 중인 줄이 하나도 없으면 null (다 넘긴 요청은 목록에서 빠진다)
const nameOf = (r) => String(r.handler || '').trim()
export function ownPart(g, isMine, today = ymdLocal()) {
  const items = g.items.filter((r) => !nameOf(r) || isMine(nameOf(r)))
  const own = items.filter((r) => isMine(nameOf(r)))
  if (!own.length || (g.live && !items.some((r) => isOpen(r.status)))) return null
  if (items.length === g.items.length) return g
  return { ...decorate({ key: g.key, head: own.find((r) => isOpen(r.status)) || own[0], items }, today), total: g.items.length, orig: g.head }
}

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
const SORT = {
  // 긴급 먼저 → 오래 지난 순
  now:   (a, b) => (b.urgent - a.urgent) || cmp(a.head.need_date || '9999', b.head.need_date || '9999') || cmp(a.key, b.key),
  week:  (a, b) => cmp(a.head.need_date, b.head.need_date) || cmp(a.key, b.key),
  later: (a, b) => cmp(a.head.need_date, b.head.need_date) || cmp(a.key, b.key),
  // 오래된 요청 순
  none:  (a, b) => cmp(a.head.req_date || '', b.head.req_date || '') || cmp(a.key, b.key),
}

export const KPI_TEST = {
  overdue: (g) => g.overdue, readyLate: (g) => g.readyLate, unassigned: (g) => g.unassigned, urgent: (g) => g.urgent,
}

// who: null(전체) · '__me' · '__none'(미배정) · '__etc'(그 외) · 처리자 이름
// 보는 순서 (v4.224.0) — 기본은 급한 순 구간. 다른 순서를 고르면 구간 없이 한 목록으로
export const LIVE_SORTS = [
  { key: 'urgent', label: '급한 순 (구간)' },
  { key: 'cust', label: '고객사순' },
  { key: 'requester', label: '요청자순' },
  { key: 'pnAsc', label: '품번 오름차순' },
  { key: 'pnDesc', label: '품번 내림차순' },
]
const ko = (a, b) => String(a || '').localeCompare(String(b || ''), 'ko')
const pnOf = (g) => g.items.map((r) => String(r.std_code || '')).filter(Boolean).sort()[0] || ''
const LIVE_CMP = {
  cust: (a, b) => (!a.head.customer_code - !b.head.customer_code) || ko(a.head.customer_code, b.head.customer_code) || SORT.now(a, b),
  requester: (a, b) => (!a.head.requester - !b.head.requester) || ko(a.head.requester, b.head.requester) || SORT.now(a, b),
  pnAsc: (a, b) => (!pnOf(a) - !pnOf(b)) || cmp(pnOf(a), pnOf(b)) || cmp(a.key, b.key),
  pnDesc: (a, b) => (!pnOf(a) - !pnOf(b)) || cmp(pnOf(b), pnOf(a)) || cmp(a.key, b.key),
}

// cust (v4.224.0) — 고객사로 거르기 · null 전체 · '__none' 고객사 없음 · 'AX' 같은 코드(대문자)
// q (v4.224.1) — 진행 중 목록 찾기 · 띄어쓰기로 나눈 낱말이 모두 든 요청 (요청번호 · 품번 · 품명 · 제조사 · 요청자 · 처리자 · 목적 · 제품 · 호기 · 고객사)
export function buildView(list, { who = null, kpi = null, me = '', today = ymdLocal(), top = 4, sort = 'urgent', cust = null, q = '' } = {}) {
  let groups = groupRequests(list).map((g) => decorate(g, today))
  // 품번 순이면 요청 안의 품목 줄도 같은 순서로
  if (sort === 'pnAsc' || sort === 'pnDesc') groups = groups.map((g) => ({ ...g, items: [...g.items].sort((a, b) => (sort === 'pnAsc' ? 1 : -1) * cmp(String(a.std_code || ''), String(b.std_code || ''))) }))
  const counts = { overdue: 0, readyLate: 0, unassigned: 0, urgent: 0 }
  const byHandler = new Map()
  groups.forEach((g) => {
    Object.keys(counts).forEach((k) => { if (KPI_TEST[k](g)) counts[k]++ })
    g.handlers.forEach((hn) => { if (ownPart(g, (x) => x === hn, today)) byHandler.set(hn, (byHandler.get(hn) || 0) + 1) })
  })
  const ranked = [...byHandler.entries()].sort((a, b) => b[1] - a[1] || cmp(a[0], b[0]))
  const named = ranked.slice(0, top), rest = ranked.slice(top)
  const etcNames = new Set(rest.map(([nm]) => nm))
  const myName = String(me || '').trim()
  const chips = [{ key: null, label: '전체', count: groups.length }]
  if (myName) chips.push({ key: '__me', label: '내 담당', count: groups.filter((g) => ownPart(g, (x) => x === myName, today)).length, me: true })
  named.forEach(([nm, c]) => chips.push({ key: nm, label: nm, count: c }))
  if (rest.length) chips.push({ key: '__etc', label: '그 외', count: groups.filter((g) => ownPart(g, (x) => etcNames.has(x), today)).length })
  chips.push({ key: '__none', label: '미배정', count: groups.filter((g) => g.handlers.length === 0).length, none: true })

  const pickWho = (g) => who === null ? g
    : who === '__none' ? (g.handlers.length === 0 ? g : null)
    : ownPart(g, who === '__me' ? (x) => !!myName && x === myName : who === '__etc' ? (x) => etcNames.has(x) : (x) => x === who, today)
  const custOf = (g) => String(g.head.customer_code || '').trim().toUpperCase()
  const byCust = new Map()
  groups.forEach((g) => { const c = custOf(g) || '__none'; byCust.set(c, (byCust.get(c) || 0) + 1) })
  const custChips = [{ key: null, label: '전체', count: groups.length },
    ...[...byCust.entries()].filter(([c]) => c !== '__none').sort((a, b) => b[1] - a[1] || cmp(a[0], b[0])).map(([c, n]) => ({ key: c, label: c, count: n })),
    ...(byCust.get('__none') ? [{ key: '__none', label: '고객사 없음', count: byCust.get('__none'), none: true }] : [])]
  const passCust = (g) => cust === null || (cust === '__none' ? !custOf(g) : custOf(g) === cust)
  const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean)
  const passQ = (g) => !words.length || (() => { const h = g.items.map((r) => HAY_KEYS.map((k) => r[k] ?? '').join(' ')).join(' ').toLowerCase(); return words.every((w) => h.includes(w)) })()
  const shown = groups.map(pickWho).filter((g) => g && passCust(g) && passQ(g) && (!kpi || KPI_TEST[kpi](g)))
  const flat = LIVE_CMP[sort]
  const sections = flat
    ? [{ key: 'all', label: LIVE_SORTS.find((x) => x.key === sort).label, tone: 'gray', groups: [...shown].sort(flat) }]
    : BUCKETS.map((b) => ({ ...b, groups: shown.filter((g) => g.bucket === b.key).sort(SORT[b.key]) }))
  return { groups, shown, counts, chips, custChips, sections, filtered: who !== null || cust !== null || words.length > 0 || !!kpi || !!flat, items: (list || []).length, sort }
}

// ── 완료 · 반려 · 전체 탭 (v4.82.0) — 검색 · 처리유형 · 정렬 ──
//   예전엔 받은 순서 그대로라 방금 불출한 건을 찾기 어려웠다. 기본은 「최근 처리순」.
//   검색: 띄어쓰기로 나눈 낱말이 모두 들어 있는 요청 (요청번호 · 품번 · 품명 · 제조사 · 제조사품번 · 요청자 · 처리자 · 목적 · 제품 · 호기)
//   처리유형: 요청 안에 그 유형 품목이 하나라도 있으면 보인다 (요청은 통째로)
export const DONE_SORTS = [
  { key: 'handled', label: '최근 처리순' },
  { key: 'reqNew', label: '최근 요청순' },
  { key: 'reqOld', label: '오래된 요청순' },
]
const HAY_KEYS = ['req_no', 'std_code', 'item_name', 'maker', 'maker_code', 'requester', 'handler', 'purpose', 'product_code', 'unit_no', 'customer_code', 'check_dept']
const typeOf = (t) => (t === '불출' || t === '발주' ? t : '기타')
// 처리 시각 → '10/19 14:32' (이 PC 시각 — DB 는 UTC 로 준다)
export function fmtHandled(ts) {
  const d = new Date(ts)
  if (!ts || isNaN(d)) return ''
  return `${p2(d.getMonth() + 1)}/${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`
}
export const lastHandled = (g) => g.items.reduce((m, r) => { const t = r.handled_at ? new Date(r.handled_at).getTime() : NaN; return t > (m ? new Date(m).getTime() : -Infinity) ? r.handled_at : m }, '')

export function doneView(groups, { q = '', type = null, sort = 'handled' } = {}) {
  const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean)
  const hay = (g) => g.items.map((r) => HAY_KEYS.map((k) => r[k] ?? '').join(' ')).join(' ').toLowerCase()
  const types = { 불출: 0, 발주: 0, 기타: 0 }
  const searched = (groups || []).filter((g) => { const h = hay(g); return words.every((w) => h.includes(w)) })
  searched.forEach((g) => { new Set(g.items.filter((r) => r.handle_type).map((r) => typeOf(r.handle_type))).forEach((t) => { types[t]++ }) })
  const shown = searched.filter((g) => !type || g.items.some((r) => r.handle_type && typeOf(r.handle_type) === type))
  const byReq = (a, b) => cmp(a.head.req_date || '', b.head.req_date || '') || cmp(a.key, b.key)
  const sorted = [...shown].sort(
    sort === 'reqNew' ? (a, b) => -byReq(a, b)
    : sort === 'reqOld' ? byReq
    : (a, b) => ((lastHandled(b) ? new Date(lastHandled(b)).getTime() : 0) - (lastHandled(a) ? new Date(lastHandled(a)).getTime() : 0)) || -byReq(a, b))   // 처리 안 된 것(반려 전 등)은 맨 뒤
  return { groups: sorted, total: searched.length, all: (groups || []).length, types }
}
