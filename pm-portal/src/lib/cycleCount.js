// 순환 실사 (v4.76.0) — 계산만 하는 순수 함수 (화면 · 시험에서 같이 쓴다)
//
//   · 렉마다 담당자가 있다 (pm_rack_owner). 담당 렉의 칸 전부(빈 칸 포함)를 차례로 돈다.
//   · 칸 순서 = 렉 정렬순 → 칸(1,2,3…) → 층(1,2,3…)  예) J1-01-1, J1-01-2, J1-01-3, J1-02-1 …
//   · 오늘 셀 칸 = 이번 바퀴에서 아직 안 센 칸 먼저(센 횟수 적은 칸) → 「맨 뒤」 렉(불용재고 등)은 그 바퀴 끝에
//                  → 마지막으로 센 날이 오래된 칸 → 같으면 칸 순서 (붙어 있는 칸끼리)
//   · 렉 담당 표의 late=true 렉(예: G2 불용재고)은 칸 순서에서도 맨 뒤 (v4.77.2)
//   · 하루 기본 5칸. 「＋5칸 더」로 늘릴 수 있고, 목록 밖의 칸을 QR 로 세도 오늘 센 칸에 들어간다.
//   · 한 바퀴 = 담당 칸을 모두 한 번씩 센 것. 진행률 = 이번 바퀴에서 센 칸 / 담당 칸.

export const DAILY = 5

// 사람별 설정 (v4.120.0) — pm_settings 'cycle_people'
//   daily  : { 이름: 하루 목표 칸 수 }  — 없으면 DAILY(5)
//   helpers: { 이름: [담당자 이름 …] } — 렉 담당이 아니라 그 사람들 렉을 같이 도는 사람 (새 직원 등)
//            도우미는 「자기가 센 칸」만 오늘 센 칸으로 치고, 오늘 누가 이미 센 칸은 목록에서 뺀다
//   v4.125.0 — 도우미는 맡은 렉을 「거꾸로」 돈다 (렉 담당자는 앞에서, 도우미는 뒤에서 → 같은 칸을 겹쳐 세지 않게)
//              도우미가 붙은 렉 담당자도 「자기가 센 칸」만 오늘 센 칸으로 친다
//              (예전: 도우미가 센 칸이 담당자 오늘 숫자에도 들어가, 도우미가 5칸 세면 담당자도 다 한 걸로 보였다)
export const CYCLE_KEY = 'cycle_people'
export const dailyOf = (cfg, name) => { const n = Number(cfg?.daily?.[name]); return n > 0 ? n : DAILY }
export const helperOf = (cfg, name) => (Array.isArray(cfg?.helpers?.[name]) ? cfg.helpers[name] : null)
// 도우미가 붙은 렉 담당자인지 — 이 사람도 「자기가 센 칸」만 센다 (v4.125.0)
export const hasHelper = (cfg, name) => Object.entries(cfg?.helpers || {}).some(([h, of]) => Array.isArray(of) && (of.includes(name) || !!cfg?.tour?.[h]?.start))   // 전체 순회 도우미는 모든 렉에 붙는다 (v4.314.0)
// 전체 순회 (v4.314.0 · 2026-12-10 교한 요청) — 도우미가 시작 렉을 고르면
//   ① 돕는 사람 렉(예: 김교한)을 시작 렉 쪽부터 앞으로 → ② 끝나면 나머지 렉 전체를 렉 순서대로 (시작 렉부터 한 바퀴)
//   tour: { 이름: { start: 'N1', since: 'YYYY-MM-DD' } } — since(시작한 날)부터 센 기록으로 바퀴를 센다
//   (누가 셌든 since 뒤에 센 칸은 센 칸 — 같은 칸을 겹쳐 세지 않게). 없으면 예전처럼 맡은 렉만 거꾸로.
export const tourOf = (cfg, name) => { const t = cfg?.tour?.[name]; return t && t.start ? { start: String(t.start).toUpperCase(), since: String(t.since || '').slice(0, 10) } : null }

const pad2 = (v) => String(v).padStart(2, '0')
export const cellLoc = (rack, row, level) => `${String(rack).toUpperCase()}-${pad2(row)}-${level}`

// 위치 글자 맞추기 — 'j1-2-2' → 'J1-02-2' (형식이 다르면 대문자 · 공백 제거만)
export function normLoc(s) {
  const t = String(s ?? '').trim().toUpperCase()
  const m = t.match(/^([A-Z0-9]+)-(\d+)-(\d+)$/)
  return m ? cellLoc(m[1], Number(m[2]), Number(m[3])) : t
}
export const rackOf = (loc) => normLoc(loc).split('-')[0]

// 렉 묶음 글 — ['J1','J2','K1',…,'M2','E1',…,'G1','W5','W6'] → 'J1~M2 · E1~G1 · W5~W6'
//   렉 정렬순(racks)에서 끊기지 않고 이어지는 것끼리 묶는다.
export function rackRanges(codes, racks) {
  const order = (racks || []).map((r) => r.code)
  const idx = new Map(order.map((c, i) => [c, i]))
  const list = [...new Set(codes)].filter((c) => idx.has(c)).sort((a, b) => idx.get(a) - idx.get(b))
  const out = []
  let s = null, p = null
  for (const c of list) {
    if (s != null && idx.get(c) === idx.get(p) + 1) { p = c; continue }
    if (s != null) out.push(s === p ? s : `${s}~${p}`)
    s = c; p = c
  }
  if (s != null) out.push(s === p ? s : `${s}~${p}`)
  return out.join(' · ')
}

// 담당자별 칸 목록 (칸 순서대로)
//   racks: pm_rack [{code, rows_cnt, levels_cnt, sort_no}] · owners: pm_rack_owner [{rack_code, owner_name}]
export function ownerCells(racks, owners) {
  const who = new Map((owners || []).map((o) => [String(o.rack_code).toUpperCase(), o]))
  const isLate = (r) => !!who.get(String(r.code).toUpperCase())?.late
  const sorted = [...(racks || [])].sort((a, b) => (isLate(a) - isLate(b)) || (Number(a.sort_no) || 0) - (Number(b.sort_no) || 0))
  const out = new Map()   // name → { racks:[code], cells:[loc], late:Set(loc), lateRacks:[code] }
  for (const r of sorted) {
    const name = who.get(String(r.code).toUpperCase())?.owner_name
    if (!name) continue
    if (!out.has(name)) out.set(name, { racks: [], cells: [], late: new Set(), lateRacks: [] })
    const o = out.get(name)
    o.racks.push(r.code)
    if (isLate(r)) o.lateRacks.push(r.code)
    for (let row = 1; row <= (Number(r.rows_cnt) || 0); row++)
      for (let lv = 1; lv <= (Number(r.levels_cnt) || 0); lv++) {
        const loc = cellLoc(r.code, row, lv)
        o.cells.push(loc)
        if (isLate(r)) o.late.add(loc)
      }
  }
  return out
}

// 담당자 표 + 도우미 — 도우미는 맡은 사람들 렉을 합친 칸 목록 (렉 정렬순 그대로)
//   도우미: helper · reverse(거꾸로 돈다) / 도우미가 붙은 담당자: shared (둘 다 자기가 센 칸만 센다)
export function withHelpers(byOwner, cfg, racks = null) {
  const m = new Map(byOwner)
  for (const [name, of] of Object.entries(cfg?.helpers || {})) {
    const src = (Array.isArray(of) ? of : []).map((n) => byOwner.get(n)).filter(Boolean)
    if (!src.length) continue
    for (const n of of) if (byOwner.has(n)) m.set(n, { ...byOwner.get(n), shared: true })
    const o = { racks: [], cells: [], late: new Set(), lateRacks: [], helper: true, reverse: true, of: of.filter((n) => byOwner.has(n)) }
    for (const x of src) { o.racks.push(...x.racks); o.cells.push(...x.cells); o.lateRacks.push(...x.lateRacks); x.late.forEach((l) => o.late.add(l)) }
    // 맨 뒤 렉은 합친 목록에서도 맨 뒤로
    const isLate = (loc) => o.late.has(loc)
    o.cells = [...o.cells.filter((l) => !isLate(l)), ...o.cells.filter(isLate)]
    const t = tourOf(cfg, name)
    if (t) for (const [n, x] of byOwner) m.set(n, { ...(m.get(n) || x), shared: true })   // 전체 순회 — 모든 담당자가 「자기가 센 칸」만 (도우미가 센 칸으로 남의 하루 목표가 채워지지 않게)
    m.set(name, t ? tourHelper(byOwner, o, racks, t) : o)
  }
  return m
}

// 렉 목록을 start 렉부터 돌린다 — start 가 목록에 없으면 렉 정렬순으로 그 뒤 첫 렉부터
function rotateFrom(list, start, pos) {
  if (!list.length) return list
  let i = list.indexOf(start)
  if (i < 0) { const p = pos.get(start) ?? -1; i = list.findIndex((c) => (pos.get(c) ?? 0) > p); if (i < 0) i = 0 }
  return [...list.slice(i), ...list.slice(0, i)]
}

// 전체 순회 도우미 — 칸 순서: 돕는 렉(시작 렉 쪽부터) → 나머지 렉(시작 렉부터) → 맨 뒤 렉
function tourHelper(byOwner, help, racks, t) {
  const cellsOf = new Map(), lateR = new Set()
  for (const x of byOwner.values()) {
    for (const c of x.cells) { const r = rackOf(c); if (!cellsOf.has(r)) cellsOf.set(r, []); cellsOf.get(r).push(c) }
    x.lateRacks.forEach((r) => lateR.add(String(r).toUpperCase()))
  }
  const allR = racks?.length
    ? [...racks].sort((a, b) => (Number(a.sort_no) || 0) - (Number(b.sort_no) || 0)).map((r) => String(r.code).toUpperCase())
    : [...cellsOf.keys()]
  const order = allR.filter((c) => cellsOf.has(c))
  const pos = new Map(allR.map((c, i) => [c, i]))   // 담당 없는 렉을 시작으로 골라도 그 자리 뒤부터
  const helpSet = new Set(help.racks.map((c) => String(c).toUpperCase()))
  const first = rotateFrom(order.filter((c) => helpSet.has(c) && !lateR.has(c)), t.start, pos)
  const rest = rotateFrom(order.filter((c) => !helpSet.has(c) && !lateR.has(c)), t.start, pos)
  const last = rotateFrom(order.filter((c) => lateR.has(c)), t.start, pos)
  const rk = [...first, ...rest, ...last]
  const cells = rk.flatMap((r) => cellsOf.get(r) || [])
  const late = new Set(last.flatMap((r) => cellsOf.get(r) || []))
  const helpCells = new Set(first.flatMap((r) => cellsOf.get(r) || []))
  return { ...help, racks: rk, cells, late, lateRacks: last, reverse: false, tour: { ...t, helpCells, helpRacks: first } }
}

// 전체 순회는 시작한 날(since)부터 센 기록만으로 바퀴를 센다 — 다른 사람은 그대로 cm
export function cmFor(o, cm) {
  if (!o?.tour?.since) return cm
  const s = o.tour.since
  const m = new Map()
  for (const [loc, x] of cm) {
    const ds = [...x.dates].filter((d) => d >= s)
    if (ds.length) m.set(loc, { last: ds.reduce((a, b) => (b > a ? b : a)), dates: new Set(ds), days: ds.length })
  }
  return m
}

// 전체 순회 지금 단계 — 'help'(돕는 렉) · 'all'(전체 렉). 첫 바퀴에서 돕는 렉 칸을 다 셌으면(보류 칸 빼고) 'all'
export function tourPhase(o, cmo, held = null) {
  if (!o?.tour) return null
  for (const c of o.tour.helpCells) if (!held?.has(c) && !(cmo.get(c)?.days > 0)) return 'help'
  return 'all'
}

// 한 사람이 센 칸 — { 날짜: Set(칸) } (도우미의 오늘 · 이번 주 숫자)
export function mineByDate(checks, userId) {
  const m = new Map()
  if (!userId) return m
  for (const c of checks || []) {
    if (c.checked_by !== userId) continue
    const d = String(c.check_date || '').slice(0, 10)
    if (!m.has(d)) m.set(d, new Set())
    m.get(d).add(normLoc(c.location))
  }
  return m
}

// 센 기록 → 칸별 { last: 마지막 날, days: 센 날 수 }
//   checks: [{location, check_date}] (pm_cell_check — 순환 실사 기록만. 예전 재고 실사는 v4.174.2 부터 안 넣는다)
export function checkMap(checks) {
  const m = new Map()
  for (const c of checks || []) {
    const loc = normLoc(c.location), d = String(c.check_date || c.audit_date || '').slice(0, 10)
    if (!loc || !d) continue
    if (!m.has(loc)) m.set(loc, { last: d, dates: new Set([d]) })
    else { const x = m.get(loc); x.dates.add(d); if (d > x.last) x.last = d }
  }
  for (const x of m.values()) x.days = x.dates.size
  return m
}

// 오늘 목록
//   target: 오늘 목표 칸 수 (5, ＋5칸 더 누르면 10 …)
//   반환: { list:[{loc, done, last, days, order}], done, target, left }
//   late: 「맨 뒤」 칸 Set (불용재고 렉 등) — 같은 바퀴 안에서 맨 끝으로
//   held: 보류 칸 Set (v4.114.0) — 오늘 목록에서 빼고 다음 칸으로 채운다 (오늘 이미 센 칸은 그대로 센 칸)
//   mine: 도우미면 「내가 오늘 센 칸」 Set (v4.120.0) — 그 칸만 센 칸으로 치고, 오늘 누가 센 칸은 목록에서 뺀다
//   rev : 거꾸로 돌기 (v4.125.0 도우미) — 이번 바퀴에서 안 센 칸 중 칸 순서 「뒤」부터. 「맨 뒤」 렉은 그래도 바퀴 끝.
//         마지막으로 센 날은 보지 않는다 — 날짜순으로 고르면 담당자와 같은 칸(가장 오래된 칸)으로 몰린다
export function todayPlan(cells, cm, today, target = DAILY, late = null, held = null, mine = null, rev = false) {
  const info = (loc, i) => {
    const x = cm.get(loc)
    return { loc, i, last: x?.last || null, days: x?.days || 0, done: mine ? mine.has(loc) : x?.last === today, anyToday: x?.last === today, late: !!late?.has(loc) }
  }
  const all = (cells || []).map(info)
  const done = all.filter((c) => c.done)
  const pending = all.filter((c) => !c.done && !(mine && c.anyToday) && !held?.has(c.loc)).sort((a, b) => {
    if (a.days !== b.days) return a.days - b.days            // 이번 바퀴에서 안 센 칸(센 횟수 적은 칸) 먼저
    if (a.late !== b.late) return a.late ? 1 : -1            // 「맨 뒤」 렉은 그 바퀴 끝에
    if (rev) return b.i - a.i                                 // 도우미: 칸 순서 뒤부터
    if (!a.last !== !b.last) return a.last ? 1 : -1          // 안 센 칸 먼저
    if (a.last !== b.last) return a.last < b.last ? -1 : 1   // 오래된 칸 먼저
    return a.i - b.i                                          // 칸 순서
  })
  const need = Math.max(0, target - done.length)
  const next = pending.slice(0, need)
  // 화면 순서: 오늘 센 칸(칸 순서) → 다음 칸(셀 순서)
  const list = [...done.sort((a, b) => (rev ? b.i - a.i : a.i - b.i)), ...next]
  return { list, done: done.length, target, left: next.length, nextLoc: next[0]?.loc || null, pendingAll: pending.length }
}

// 한 바퀴 진행 — round: 지금 몇 바퀴째(1부터) · counted: 이번 바퀴에서 센 칸 · pct
//   held: 보류 칸은 바퀴 계산에서 뺀다 — 보류 칸 때문에 바퀴가 안 넘어가지 않게 (v4.114.0)
export function roundStats(cells0, cm, held = null) {
  const cells = held?.size ? (cells0 || []).filter((loc) => !held.has(loc)) : cells0
  const total = (cells || []).length
  if (!total) return { round: 1, counted: 0, total: 0, pct: 0 }
  let min = Infinity
  for (const loc of cells) min = Math.min(min, cm.get(loc)?.days || 0)
  const counted = cells.filter((loc) => (cm.get(loc)?.days || 0) > min).length
  return { round: min + 1, counted, total, pct: Math.floor((counted / total) * 100) }
}

// 보류 칸 Set — fetchCycleBase 의 holds 에서
export const heldSet = (base) => new Set((base?.holds || []).map((h) => normLoc(h.location)))

// 칸별 품목 수 — 재고(위치 있는 것, 수량 0 포함)에서
export function itemsByLoc(inv) {
  const m = new Map()
  for (const r of inv || []) {
    if (!r.location) continue
    const k = normLoc(r.location)
    m.set(k, (m.get(k) || 0) + 1)
  }
  return m
}

// 담당자의 일거리 — 칸 수 · 품목 수 (칸에 품목이 몰려 있으면 칸 수보다 일이 많다)
export function workload(cells, byLoc) {
  let items = 0, filled = 0
  for (const loc of cells || []) { const k = byLoc.get(loc) || 0; items += k; if (k) filled++ }
  return { cells: (cells || []).length, filled, items }
}

// 이 칸의 담당자
export function ownerOfLoc(loc, owners) {
  const r = rackOf(loc)
  return (owners || []).find((o) => String(o.rack_code).toUpperCase() === r)?.owner_name || null
}

// 「＋5칸 더」 — 오늘 날짜에만 유효 (이 기기에 기억)
const XKEY = 'pm.cycleExtra.v1'
export function loadExtra(today) {
  try { const x = JSON.parse(localStorage.getItem(XKEY) || 'null'); return x && x.d === today ? Number(x.n) || 0 : 0 } catch { return 0 }
}
export function saveExtra(today, n) {
  try { localStorage.setItem(XKEY, JSON.stringify({ d: today, n })) } catch { /* 기억 못 해도 그만 */ }
}

// ── 할 일 탭 (v4.78.0) ──
//   못 한 날은 넘기지 않는다 — 매일 5칸. 못 한 날은 이번 주 줄에 0 으로만 남는다.
const WD = ['일', '월', '화', '수', '목', '금', '토']
const addDays = (ymd, n) => { const d = new Date(`${ymd}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
const dow = (ymd) => new Date(`${ymd}T12:00:00Z`).getUTCDay()

// 실사하는 날 = 평일 · 공휴일 아님
export const isWorkday = (ymd, isHoliday = () => false) => { const w = dow(ymd); return w !== 0 && w !== 6 && !isHoliday(ymd) }

// 이번 주 월~금 — [{ d, label, n, today, future, off }]
//   n = 그날 센 담당 칸 수 (누가 셌든 그 사람 렉 칸)
//   mine: 도우미면 mineByDate 결과 — 내가 센 칸만 센다 (v4.120.0)
export function weekStrip(cells, cm, today, isHoliday = () => false, mine = null) {
  const w = dow(today)
  const mon = addDays(today, w === 0 ? -6 : 1 - w)
  const out = []
  for (let k = 0; k < 5; k++) {
    const d = addDays(mon, k)
    let n = 0
    if (mine) { const set = new Set(cells || []); for (const loc of mine.get(d) || []) if (set.has(loc)) n++ }
    else for (const loc of cells || []) if (cm.get(loc)?.dates?.has(d)) n++
    out.push({ d, label: WD[dow(d)], n, today: d === today, future: d > today, off: isHoliday(d) })
  }
  return out
}
