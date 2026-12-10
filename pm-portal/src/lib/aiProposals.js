// 🤖 AI 제안함 (v4.279.0) — 누가 쓰나 · 팀장인가 · 캐시 키
//   DB 쪽 같은 규칙: AI제안함_반영_261202.sql 의 pm_ai_team_ok · pm_ai_lead_ok
export const AI_TEAM = '구매자재'
export const AI_PROP_KEY = 'aiProposals'
export const AI_CLIENTS = { '3c9c900b-1815-4e47-888a-02614467287a': 'Claude', 'c0cad6aa-4d21-4814-9b45-44117185f5c0': 'ChatGPT' }
const dept = (p) => String(p?.dept || '').trim()
export function aiTeamOk(p) {
  if (!p || p.status !== 'approved') return false
  return p.role === 'admin' || (p.role === 'editor' && dept(p) === AI_TEAM)
}
export function aiLeadOk(p) {
  if (!aiTeamOk(p)) return false
  return p.role === 'admin' || (!!p.is_lead && dept(p) === AI_TEAM)
}
// 이 제안을 승인 · 거절할 수 있나 — 넣은 사람 · 담당자 · 팀장
export const aiCanAct = (me, row) => !!me && !!row && ['대기', '처리중'].includes(row.status)
  && (row.assignee_id === me.id || row.created_by === me.id || aiLeadOk(me))
// 납기 제안 줄 고르기 — 진행 중이 아니면(완료 · 취소 · 잔량 0) 못 고름 · 지금 날짜가 제안 때와 다르면 경고
export function dueLineState(line, cur) {
  if (!cur) return { off: true, why: '발주를 못 찾음' }
  if (['완료', '취소'].includes(cur.status) || !(Number(cur.qty_remaining) > 0)) return { off: true, why: `지금 ${cur.status || '잔량 0'}` }
  if (String(cur.vendor_date || '') === String(line.new_date)) return { off: true, why: '이미 같은 날짜' }
  if (String(cur.vendor_date || '') !== String(line.old_vendor_date || '')) return { off: false, warn: `제안 뒤 날짜가 바뀜 — 지금 ${cur.vendor_date || '없음'}` }
  return { off: false }
}
// 생산관리(가공물 입고 · 메모) 제안 줄 (v4.315.0) — 완료된 줄 · 이미 같은 값이면 못 고름 · 제안 뒤 바뀌었으면 경고
export function prodLineState(line, cur) {
  if (!cur) return { off: true, why: '생산관리 줄을 못 찾음' }
  if (cur.status === '완료') return { off: true, why: '지금 완료' }
  const d = String(cur.arrival_date || '').slice(0, 10), m = String(cur.memo || '').trim()
  const dLeft = !!line.new_date && d !== line.new_date, mLeft = !!line.memo && m !== line.memo
  if (!dLeft && !mLeft) return { off: true, why: '이미 같은 값' }
  const moved = []
  if (line.new_date && d !== String(line.old_date || '')) moved.push(`입고 ${d || '없음'}`)
  if (line.memo && m !== String(line.old_memo || '')) moved.push(`메모 「${m || '—'}」`)
  return moved.length ? { off: false, warn: `제안 뒤 바뀜 — 지금 ${moved.join(' · ')}` } : { off: false }
}
// 고른 줄을 날짜별로 묶는다 — pm_po_set_vendor_date 는 한 날짜에 여러 발주
export function groupByDate(lines) {
  const m = new Map()
  for (const l of lines) { if (!m.has(l.new_date)) m.set(l.new_date, []); m.get(l.new_date).push(l.po_id) }
  return [...m.entries()].map(([date, ids]) => ({ date, ids }))
}
