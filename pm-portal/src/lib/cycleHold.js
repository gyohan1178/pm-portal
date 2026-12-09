// 순환실사 「⏸ 보류 리뷰」 (v4.311.0) — 계산만 하는 순수 함수 (화면 · 주간업무보고 · 시험이 같이 쓴다)
//
//   · 보류 칸(pm_cell_hold)을 사유별로 묶는다 — 확인 요청 · 사유 깨짐 · 사유 없음 · 코드 부여 · 음수 · 그 밖 · 불용
//   · 같은 렉에 같은 날 같은 사유로 4칸 넘게 걸린 것은 한 줄로 묶는다 (G2 47칸 불용재고 등) — 한 번에 결정 · 풀기
//   · 리뷰 결정: review 'pass'(넘김 — 계속 보류) · 'ask'(확인 — 담당자가 봐야 함) · null(아직 안 봄)
//     review 칸은 보류리뷰_반영_261209.sql 뒤에 생긴다. 그 전에는 모두 「안 봄」.
import { normLoc, rackOf } from './cycleCount'
import { kst } from './utils'

// [키, 제목, 제안 결정, 설명, 색]
export const HOLD_CATS = [
  ['chk', '수량 차이 · 확인 요청', 'ask', '장부와 크게 다르거나 음수로 나온 칸 — 담당자가 보고 판단', 'rose'],
  ['bad', '사유가 「?」로 깨짐', 'ask', '한글 사유가 물음표로 남은 칸 — 건 사람에게 다시 받기', 'amber'],
  ['none', '사유 없음', 'ask', '「보류」만 적혀 있어 왜인지 모르는 칸', 'amber'],
  ['code', '코드 부여 필요', 'release', '장부에 없는 품목 — 품목 등록 뒤 풀고 다시 세기', 'sky'],
  ['neg', '음수 재고 (입고 대기)', 'pass', '입고 처리로 음수가 풀리면 보류도 저절로 풀림', 'violet'],
  ['etc', '그 밖의 사정', 'pass', '가공물 · 설변 예정 · 아크릴 · 불량 · 세척 대기 등', 'slate'],
  ['dead', '불용재고 · 스페어 · 출하대기', 'pass', '실사 대상이 아닌 물건 — 렉 위치를 다시 잡을 때 같이 풂', 'slate'],
]
export const CAT_OF = Object.fromEntries(HOLD_CATS.map((c) => [c[0], c]))

const BAD = /^[\s?0-9개,.·s]*$/i   // 「?」「?? 21개」「2? 4?」「s」 — 글자가 다 날아간 사유

export function catOf(h) {
  const r = String(h?.reason || '').trim()
  if (/확인/.test(r) && /코드/.test(r)) return 'code'
  if (/확인|차이|음수재고로|입고처리/.test(r)) return 'chk'
  if (h?.auto_neg) return 'neg'
  if (!r || r === '보류') return 'none'
  if (/불용|^불$|스페어|출하\s*대기/.test(r)) return 'dead'
  if (/코드\s*부여|신규\s*코드/.test(r)) return 'code'
  if (BAD.test(r)) return 'bad'
  return 'etc'
}

// 몇 주째 — 보류일부터 오늘까지 (1주 미만 0)
export const weeksHeld = (heldDate, today) => {
  if (!heldDate || !today) return 0
  return Math.max(0, Math.floor((new Date(today) - new Date(String(heldDate).slice(0, 10))) / 864e5 / 7))
}

// 칸 → 담당자 이름
export function ownerMap(owners) {
  return new Map((owners || []).map((o) => [String(o.rack_code).toUpperCase(), o.owner_name]))
}

// 줄 만들기 — 풀리지 않은 보류만
//   holds: pm_cell_hold 줄 · owners: pm_rack_owner · itemsAt: Map(칸 → [{std_code, qty}]) (없어도 됨)
//   반환: [{ key, cat, owner, locs:[칸], reason, held_date, held_name, review, review_note, reviewed_name, items, bulk }]
export function buildRows(holds, owners, itemsAt = null, minBulk = 4) {
  const own = ownerMap(owners)
  const act = (holds || []).filter((h) => !h.released_at).map((h) => ({ ...h, loc: normLoc(h.location) }))
  // 묶음 — 같은 렉 · 같은 사유 · 같은 날 · 같은 결정
  const g = new Map()
  for (const h of act) {
    const k = [rackOf(h.loc), String(h.reason || '').trim(), String(h.held_date || '').slice(0, 10), h.review || '', h.review_note || ''].join('|')
    if (!g.has(k)) g.set(k, [])
    g.get(k).push(h)
  }
  const rows = []
  for (const list of g.values()) {
    list.sort((a, b) => (a.loc < b.loc ? -1 : 1))
    const bulk = list.length >= minBulk
    const parts = bulk ? [list] : list.map((h) => [h])
    for (const p of parts) {
      const h = p[0]
      rows.push({
        key: `${h.id ?? ''}:${p.map((x) => x.loc).join(',')}`,
        cat: catOf(h),
        owner: own.get(rackOf(h.loc)) || '담당 없음',
        locs: p.map((x) => x.loc),
        reason: h.reason || '',
        held_date: String(h.held_date || '').slice(0, 10),
        held_name: h.held_name || '',
        review: h.review || null,
        review_note: h.review_note || '',
        reviewed_name: h.reviewed_name || '',
        reviewed_at: h.reviewed_at || null,
        items: !bulk && itemsAt ? (itemsAt.get(h.loc) || []) : [],
        bulk,
      })
    }
  }
  const ci = Object.fromEntries(HOLD_CATS.map((c, i) => [c[0], i]))
  rows.sort((a, b) => (ci[a.cat] - ci[b.cat]) || a.owner.localeCompare(b.owner, 'ko') || (a.held_date < b.held_date ? -1 : a.held_date > b.held_date ? 1 : 0) || (a.locs[0] < b.locs[0] ? -1 : 1))
  return rows
}

// 한 주 숫자 — 주간업무보고 · 리뷰 화면 위 카드
//   from · to: 'YYYY-MM-DD' (한국 날짜, to 포함) · today: 'YYYY-MM-DD'
export function holdWeek(holds, from, to, today) {
  const day = (t) => (t ? kst(t).slice(0, 10) : '')
  const all = holds || []
  const listAt = (d) => all.filter((h) => day(h.held_at) && day(h.held_at) <= d && (!h.released_at || day(h.released_at) > d))
  const prevEnd = new Date(new Date(from) - 864e5).toISOString().slice(0, 10)
  const past = to < today   // 지난 주를 볼 때는 그 주 끝(일요일) 기준
  const active = past ? listAt(to) : all.filter((h) => !h.released_at)
  const rel = all.filter((h) => h.released_at && day(h.released_at) >= from && day(h.released_at) <= to)
  const end = past ? to : today
  return {
    now: active.length,
    prev: listAt(prevEnd).length,
    added: all.filter((h) => day(h.held_at) >= from && day(h.held_at) <= to).length,
    released: rel.length,
    relCounted: rel.filter((h) => h.release_note === '칸을 셈').length,
    relNeg: rel.filter((h) => h.release_note === '음수 풀림').length,
    relHand: rel.filter((h) => h.release_note === '직접 풂').length,
    old4w: active.filter((h) => weeksHeld(h.held_date, end) >= 4).length,
    unseen: past ? null : active.filter((h) => !h.review).length,   // 결정은 지금 값만 있다
  }
}
