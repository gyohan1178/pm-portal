// 수주대장 Edwards 발주 등록 · 납품 · 납기 변경 → 생산관리 바로 맞추기 (v4.295.0 · 요청서 2번)
//   아침 7시 자동(pm_prod_autosync)과 같은 일을 그 자리에서 한 번 — 새 호기 · 파트 줄 · 납품요청일 · 다 납품된 줄 완료
//   실패해도 수주대장 저장은 그대로 — 안내만 (다음 날 7시 자동 · 생산관리 「📥 수주대장에서 불러오기」가 다시 맞춤)
import { supabase } from './supabase'
import { toastError, toastSuccess } from './toast'
import { syncEdAfterOrder, edSyncMsg } from './edOrderSync'

export async function runEdAfterOrder(by, qc) {
  try {
    const r = await syncEdAfterOrder(supabase, by)
    const m = edSyncMsg(r)
    if (m) toastSuccess(m)
    if (qc) { qc.invalidateQueries({ queryKey: ['production'] }); qc.invalidateQueries({ queryKey: ['edDelivery'] }) }
    return r
  } catch (e) {
    toastError('Edwards 생산관리 반영 실패 — 수주대장 저장은 됐습니다. 생산관리에서 「📥 수주대장에서 불러오기」를 눌러 주세요: ' + (e?.message || e))
    return null
  }
}
