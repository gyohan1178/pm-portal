import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toastError, toastSuccess } from '../lib/toast'
import { supabase } from '../lib/supabase'
import { fetchAll } from '../lib/paginate'

// 순환 실사 기초 데이터 — 렉 · 담당 · 센 기록 (v4.76.0)
//   재고현황 「오늘 실사」 카드와 칸 실사 화면(다음 칸)이 같이 쓴다 (같은 캐시).
//   담당 표(pm_rack_owner)가 없으면 = 순환 실사 SQL 을 아직 안 돌린 것 → setup:false
export async function fetchCycleBase() {
  // 다섯 가지를 동시에 받는다 (v4.276.0 · 예전엔 하나씩 차례로 — 휴대폰 첫 화면에서 1초쯤)
  const [{ data: owners, error: e1 }, { data: racks, error: e2 }, checks, { data: holds, error: eh }, { data: ppl }] = await Promise.all([
    supabase.from('pm_rack_owner').select('*'),   // late(맨 뒤) 칸은 SQL 전엔 없을 수 있어 * 로
    supabase.from('pm_rack').select('code,rows_cnt,levels_cnt,zone,sort_no').order('sort_no'),
    fetchAll(() => supabase.from('pm_cell_check')
      .select('id,location,check_date,checked_by,item_cnt,diff_cnt,empty').order('id')).catch((e) => ({ __err: e })),   // checked_by — 도우미가 센 칸 (v4.120.0)
    supabase.rpc('pm_cell_hold_active'),
    supabase.from('pm_settings').select('value').eq('key', 'cycle_people').maybeSingle(),
  ])
  if (e1) return { setup: false, racks: [], owners: [], checks: [] }
  if (e2) throw e2
  if (checks?.__err) throw checks.__err
  // 예전 재고 실사(pm_stock_audit) 날짜는 「센 날」로 치지 않는다 (v4.174.2)
  //   예전엔 합쳐서, 8월 재고 실사 때 본 품목 있는 칸이 1바퀴째에서 빠지고 빈 칸만 띄엄띄엄 나왔다 (E2-12-2 → 13-1 → 14-1 …)
  //   순환 실사는 담당 렉을 앞에서부터 한 칸도 안 빼고 차례로 돈다
  // 보류 칸 (v4.114.0) — 부를 때 저절로 풀 것(그 칸을 셈 · 음수 풀림)을 먼저 푼다. SQL 전이면 보류 없이
  // 사람별 하루 목표 · 도우미 (v4.120.0) — 없으면 모두 5칸 (위에서 같이 받음)
  return {
    setup: true, racks: racks || [], owners: owners || [], people: ppl?.value || {},
    holds: eh ? [] : (holds || []), holdSetup: !eh,
    checks,
  }
}

export function useCycleBase() {
  return useQuery({ queryKey: ['cycle'], queryFn: fetchCycleBase, staleTime: 60 * 1000 })
}

// 칸 보류 · 풀기 (v4.114.0) — 오늘 실사 카드 · 칸 실사 화면이 같이 쓴다
export function useCellHold() {
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const run = async (fn, args, okMsg) => {
    setBusy(true)
    try {
      const { error } = await supabase.rpc(fn, args)
      if (error) throw error
      toastSuccess(okMsg)
      await qc.invalidateQueries({ queryKey: ['cycle'] })
      return true
    } catch (e) {
      const missing = e?.code === 'PGRST202' || /pm_cell_hold/.test(e?.message || '')
      toastError(missing ? '칸 보류는 DB 설정(순환실사_보류_반영_261029.sql)을 먼저 실행해야 합니다' : '보류 처리 실패: ' + (e?.message || e))
      return false
    } finally { setBusy(false) }
  }
  return {
    busy,
    hold: (loc, reason) => run('pm_cell_hold_set', { p_loc: loc, p_reason: reason || null }, `${loc} 보류 — 오늘 목록에서 빼고 다음 칸으로 채웠습니다`),
    release: (loc) => run('pm_cell_hold_release', { p_loc: loc }, `${loc} 보류 풂 — 다시 순서에 들어갑니다`),
  }
}

// 기본 사유 — 그 칸 음수 품목 수
export const holdReasonDefault = (negN) => (negN > 0 ? `음수 재고 ${negN}품목 — 입고 대기` : '')

// 사람별 하루 목표 바꾸기 (v4.120.0) — pm_settings 'cycle_people'.daily[이름]
export function useCycleDaily() {
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const setDaily = async (name, n, by) => {
    setBusy(true)
    try {
      const { data: cur } = await supabase.from('pm_settings').select('value').eq('key', 'cycle_people').maybeSingle()
      const v = cur?.value && typeof cur.value === 'object' ? { ...cur.value } : {}
      v.daily = { ...(v.daily || {}), [name]: n }
      const { error } = await supabase.from('pm_settings').upsert({ key: 'cycle_people', value: v, updated_at: new Date().toISOString(), updated_by: by || null }, { onConflict: 'key' })
      if (error) throw error
      toastSuccess(`${name} 하루 목표 ${n}칸`)
      qc.invalidateQueries({ queryKey: ['cycle'] })
      qc.invalidateQueries({ queryKey: ['menuAlerts'] })
    } catch (e) { toastError('하루 목표 저장 실패: ' + (e.message || e)) } finally { setBusy(false) }
  }
  return { setDaily, busy }
}
