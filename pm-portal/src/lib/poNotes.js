// 고객사 PO 줄 확인 · 코멘트 (v4.250.0) — pm_po_notes
//   kind 'ack'     : 영업 · 제조가 「확인」을 누른 기록 (dept = '영업' | '제조')
//   kind 'unack'   : 확인 취소 (v4.250.3) — 지우지 않고 취소 기록을 쌓는다 · 부서별로 마지막 기록이 ack 일 때만 확인된 것
//   kind 'ship'    : 영업이 「배송중」 표시 (v4.256.0) · 'unship' : 배송중 취소 — 마지막 기록이 ship 일 때만 배송중
//   kind 'comment' : 제조 · 구매자재 · 영업 코멘트 (dept = 로그인한 사람 부서)
//   지우지 않고 쌓기만 한다 — 이력 창에서 PO 변경(changes)과 시간순으로 합쳐 보여 준다
//   표가 없으면(SQL pm_po_notes_261125 전) 읽기는 빈 값, 쓰기는 안내
import { chunkAll } from './axLines'
import { fetchAll } from './paginate'

// 이 날 이전 변경은 확인된 것으로 본다 — 기능을 켤 때 예전 변경이 전부 노랗게 뜨지 않게
export const ACK_START = '2026-11-25'
// 음영을 켜고 확인을 받는 변경 — 고객사가 바꾸는 것만: need date · 신규 HOT · 수량 (+ 새 PO 줄)
//   promise 는 우리가 정하는 날짜라 확인 대상에서 뺐다 (v4.261.0 교한). 이력 · 엑셀에는 그대로 남는다
export const WATCH = ['need_date', 'plan_exc', 'qty_ordered']
const LOG_ONLY = ['promise_date']
export const FIELD_LABEL = { plan_exc: 'Plan Exc', need_date: 'need date', promise_date: 'promise', qty_ordered: '수량', item_rev: 'SRev', item_brev: 'BRev', unit_price: '단가', status: '상태', division: '구분', item: '품번', new: '새 PO 줄' }

// 표가 없을 때만 — 권한 거절 · 규칙 위반 글에도 표 이름이 들어가서 이름으로 찾으면 안 된다 (v4.256.0)
export const notesMissing = (e) => /PGRST205|42P01/i.test(String(e?.code || '')) || /does not exist|schema cache/i.test(String(e?.message || e || ''))

export async function fetchNotes(supabase, poIds) {
  const list = [...new Set((poIds || []).filter(Boolean).map(String))]
  const out = {}
  if (!list.length) return { ready: true, byPo: out }
  try {
    const parts = await chunkAll(list, 150, async (part) => {
      // 1,000줄에서 최신 기록이 잘리지 않게 끝까지 (v4.256.0 — 배송중 · 확인 판단이 마지막 기록을 본다)
      return fetchAll(() => supabase.from('pm_po_notes').select('id,po_id,kind,dept,body,by_name,created_at').in('po_id', part).order('created_at').order('id'))
    })
    for (const n of parts.flat()) (out[n.po_id] ||= []).push(n)
    return { ready: true, byPo: out }
  } catch (e) {
    if (notesMissing(e)) return { ready: false, byPo: {} }
    throw e
  }
}

// PO 줄 변경 이력 · 접수일
export async function fetchPoChanges(supabase, poIds) {
  const list = [...new Set((poIds || []).filter(Boolean))]
  const out = {}
  const parts = await chunkAll(list, 150, async (part) => {
    const { data, error } = await supabase.from('purchase_orders').select('id,changes,created_at,ccn').in('id', part)
    if (error) throw error
    return data || []
  })
  for (const p of parts.flat()) out[p.id] = { changes: Array.isArray(p.changes) ? p.changes : [], created: p.created_at || null, ccn: p.ccn || null }
  return out
}

// 줄 하나의 확인 상태
//   events  : 이력에 보일 변경 (ACK_START 이후 · promise 포함) — 확인 대상은 WATCH 만
//   ackS/ackM : 영업 · 제조 마지막 확인 시각
//   open    : 두 부서 중 하나라도 마지막 변경 뒤에 확인 안 함
//   cells   : 아직 둘 다 확인 안 한 변경 — 칸별 { at, text }
export function ackState(chg, notes) {
  const evts = [], logs = []
  for (const c of chg?.changes || []) {
    if (!c || !c.at || String(c.at).slice(0, 10) < ACK_START) continue
    if (WATCH.includes(c.field)) { evts.push(c); logs.push(c) } else if (LOG_ONLY.includes(c.field)) logs.push(c)
  }
  if (chg?.created && String(chg.created).slice(0, 10) >= ACK_START) { const n = { field: 'new', at: chg.created, to: '' }; evts.push(n); logs.push(n) }
  const acks = (notes || []).filter(n => n.kind === 'ack' || n.kind === 'unack')
  // 부서별 마지막 기록 — ack 면 그 시각, 취소(unack)면 확인 안 된 것
  const last = (d) => { const l = acks.filter(a => a.dept === d).sort((a, b) => String(a.created_at).localeCompare(String(b.created_at))).pop(); return l && l.kind === 'ack' ? l.created_at : '' }
  const ackS = last('영업'), ackM = last('제조')
  const both = [ackS, ackM].sort()[0] || ''   // 둘 다 확인한 시각 = 더 이른 쪽
  const pend = evts.filter(e => !both || String(e.at) > both)
  const cells = {}
  for (const e of pend) if (!cells[e.field] || String(e.at) > cells[e.field].at) cells[e.field] = { at: String(e.at), e }
  const lastEvt = evts.map(e => String(e.at)).sort().pop() || ''
  return {
    events: logs, ackS, ackM, open: pend.length > 0, cells, lastEvt,
    sOk: !!ackS && (!lastEvt || ackS >= lastEvt), mOk: !!ackM && (!lastEvt || ackM >= lastEvt),
    comments: (notes || []).filter(n => n.kind === 'comment'),
  }
}

// 배송중 (v4.256.0) — 마지막 ship · unship 기록이 ship 이면 { at, by }
export function shipState(notes) {
  const l = (notes || []).filter(n => n.kind === 'ship' || n.kind === 'unship').sort((a, b) => String(a.created_at).localeCompare(String(b.created_at))).pop()
  return l && l.kind === 'ship' ? { at: l.created_at, by: l.by_name || '', memo: l.body || '' } : null
}
// 배송중 표시 뒤에 달라진 것 — 조용히 목록에서 빠져 있지 않게 경고 (수량 · SRev · 신규 HOT · 일부만 납품)
export function shipWarn(ship, chg, p) {
  if (!ship) return ''
  const out = (chg?.changes || []).filter(c => c && c.at && String(c.at) > String(ship.at) && (['qty_ordered', 'item_rev'].includes(c.field) || (c.field === 'plan_exc' && String(c.to || '').toUpperCase() === 'HOT'))).map(changeText)
  if (Number(p?.qty_received) > 0 && Number(p?.qty_remaining) > 0) out.push(`일부 납품 · 잔량 ${Number(p.qty_remaining)}`)
  return [...new Set(out)].join(' · ')
}

const md = (d) => (d ? `${String(d).slice(5, 7)}/${String(d).slice(8, 10)}` : '')
const kst = (t) => (t ? new Date(Date.parse(t) + 9 * 3600000).toISOString() : '')
export const atText = (t) => { const d = kst(t); return d ? `${d.slice(5, 7)}/${d.slice(8, 10)} ${d.slice(11, 16)}` : '' }
// 변경 한 줄 글로
export function changeText(c) {
  if (c.field === 'new') return '새 PO 줄'
  if (c.field === 'plan_exc') return String(c.to || '').toUpperCase() === 'HOT' ? (String(c.from || '').toUpperCase() === 'HOT' ? 'HOT' : '신규 HOT') : `Plan Exc ${c.from || '-'} → ${c.to || '-'}`
  const isDate = /date/.test(c.field)
  const f = (v) => (isDate && /^\d{4}-/.test(String(v || '')) ? md(v) : (v ?? '-'))
  return `${FIELD_LABEL[c.field] || c.field} ${f(c.from)} → ${f(c.to)}`
}
// 칸 안 작은 글씨 — 「11/24 신규 HOT」
export const cellTag = (x) => (x ? `${md(kst(x.at))} ${changeText(x.e)}` : '')

export async function addNote(supabase, { poId, kind, dept, body, me }) {
  const { error } = await supabase.from('pm_po_notes').insert({ po_id: String(poId), kind, dept: dept || null, body: body || null, by_name: me?.name || me?.email || null })
  if (error) throw notesMissing(error) && !/check constraint|23514/i.test(`${error.code || ''} ${error.message || ''}`) ? new Error('확인 · 코멘트 표가 아직 없습니다 — SQL pm_po_notes_261125 를 먼저 실행하세요')
    : /check constraint|23514/i.test(`${error.code || ''} ${error.message || ''}`) ? new Error(/ship/.test(kind) ? '배송중은 SQL 배송중_반영_261130 실행 후 쓸 수 있습니다' : '확인 취소는 SQL pm_po_notes_unack_261125 실행 후 쓸 수 있습니다') : error
}

// promise date 바꾸기 — 사유 필수 · 이력(changes)에 누가 · 언제 · 전→후 · 사유
export async function setPromise(supabase, { poId, to, reason, me }) {
  if (!to) throw new Error('새 promise date 를 넣으세요')
  if (!String(reason || '').trim()) throw new Error('사유를 넣어야 바꿀 수 있습니다')
  const { data: cur, error: e1 } = await supabase.from('purchase_orders').select('id,promise_date,changes').eq('id', poId).single()
  if (e1) throw e1
  const from = cur.promise_date ? String(cur.promise_date).slice(0, 10) : '-'
  if (from === to) throw new Error('지금 promise date 와 같습니다')
  const hist = { field: 'promise_date', from, to, at: new Date().toISOString(), by: me?.name || me?.email || '', reason: String(reason).trim(), src: 'portal' }
  const { error } = await supabase.from('purchase_orders').update({ promise_date: to, changes: [...(Array.isArray(cur.changes) ? cur.changes : []), hist] }).eq('id', poId)
  if (error) throw error
  return hist
}
