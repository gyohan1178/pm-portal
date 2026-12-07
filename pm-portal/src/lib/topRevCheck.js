import { supabase } from './supabase'
import { fetchAll } from './paginate'

// v4.304.0 — 구매발주 「제품 BOM에서 가공품 불러오기」: 상위 도번의 포털 BOM REV 와
//   수주대장 진행 중 PO 줄의 지금 Rev(SREV, 비면 BREV)를 맞춰 본다 (다르면 불일치 · 둘 다 비면 모름)
//   진행 중 = 수주대장과 같은 기준 (pm_order_line_live_v: 줄 · PO 취소 아님, 수량 0 이거나 납품 < 수량) · 예정 PO 는 뺀다
const nr = (v) => String(v ?? '').trim().toUpperCase()
const liveRule = (l) => !l.cancelled && !((Number(l.qty) || 0) > 0 && (Number(l.delivered_qty) || 0) >= Number(l.qty))

export async function fetchTopRevCheck(project, csCode = '') {
  const code = String(project?.code || '').trim()
  if (!code) return { bomRev: nr(project?.rev), open: [], state: 'nocode' }
  // AXCELIS 만 품번에 AX- 가 붙는다 — 다른 고객사 품목을 잘못 잡지 않게 그 경우만 붙여서도 찾는다
  const codes = [code]
  if (/^ax$/i.test(csCode) && !/^AX-/i.test(code)) codes.push('AX-' + code)
  const { data: its, error: ie } = await supabase.from('items').select('id').in('std_code', codes)
  if (ie) throw ie
  const ids = (its || []).map((i) => i.id)
  let lines = []
  if (ids.length) {
    try {
      lines = await fetchAll(() => supabase.from('pm_order_line_live_v').select('*').in('item_id', ids).order('id'))
    } catch {
      // 보기가 없는 DB — 표에서 받아 같은 기준으로 거른다
      lines = (await fetchAll(() => supabase.from('pm_order_line').select('*').in('item_id', ids).order('id'))).filter(liveRule)
    }
  }
  const heads = {}
  const oids = [...new Set(lines.map((l) => l.order_id))]
  if (oids.length) {
    let res = await supabase.from('pm_order').select('id,po_no,cancelled,planned').in('id', oids)
    if (res.error) res = await supabase.from('pm_order').select('id,po_no,cancelled').in('id', oids)   // planned 칸 SQL 전
    if (res.error) throw res.error
    for (const h of res.data || []) heads[h.id] = h
  }
  const bomRev = nr(project.rev)
  const open = lines
    .filter((l) => heads[l.order_id] && !heads[l.order_id].cancelled && !heads[l.order_id].planned)
    .map((l) => {
      const srev = nr(l.rev), brev = nr(l.brev)
      // v4.306.2 — 지금 Rev(SREV)로 판단. BREV(PO 낼 때 Rev)는 옛 PO 면 낮은 게 정상이라 보여 주기만 · SREV 가 비었을 때만 BREV 로
      const cur = srev || brev
      const bad = !bomRev || !cur || cur !== bomRev   // PO 에 REV 가 비었으면 맞는지 모름 → 확인
      return { po_no: heads[l.order_id].po_no, line: `${l.line_no || ''}${l.del_line ? '-' + l.del_line : ''}`, srev, brev, left: Math.max(0, (Number(l.qty) || 0) - (Number(l.delivered_qty) || 0)), due: l.due_date || '', bad: !!bad }
    })
    .sort((a, b) => String(a.due).localeCompare(String(b.due)))
  const state = !bomRev ? 'nobom' : !open.length ? 'nopo' : open.some((o) => o.bad) ? 'diff' : 'ok'
  return { bomRev, open, state }
}
