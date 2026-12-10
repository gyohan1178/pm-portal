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
      await Promise.all([qc.invalidateQueries({ queryKey: ['cycle'] }), qc.invalidateQueries({ queryKey: ['cycleHolds'] })])   // 보류 리뷰 · 주간업무보고도 (v4.311.0)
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

// 보류 기록 전체 (v4.311.0 · 보류 리뷰 · 주간업무보고) — 풀린 것까지 (주간 숫자용). 표가 작다 (수백 줄)
//   먼저 pm_cell_hold_active 를 불러 저절로 풀 것(그 칸을 셈 · 음수 풀림)을 푼 뒤 읽는다.
//   review 칸은 보류리뷰_반영_261209.sql 뒤에 생긴다 → '*' 로 받아 SQL 전에도 오류 없이
export async function fetchHolds() {
  await supabase.rpc('pm_cell_hold_active')   // 실패해도 아래 읽기는 한다 (자동 풀기만 못 함)
  const rows = await fetchAll(() => supabase.from('pm_cell_hold').select('*').order('id'))
  return { rows, reviewSetup: rows.length ? Object.prototype.hasOwnProperty.call(rows[0], 'review') : null }
}
export const HOLDS_KEY = 'cycleHolds'
export function useHolds(enabled = true) {
  return useQuery({ queryKey: [HOLDS_KEY], queryFn: fetchHolds, enabled, staleTime: 60 * 1000 })
}

// 보류 리뷰 결정 · 여러 칸 풀기 (v4.311.0)
export function useHoldReview() {
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const done = async () => {
    await Promise.all([qc.invalidateQueries({ queryKey: [HOLDS_KEY] }), qc.invalidateQueries({ queryKey: ['cycle'] }), qc.invalidateQueries({ queryKey: ['weeklyCycle'] })])
  }
  // rv: 'pass' | 'ask' | null(지움)
  const review = async (locs, rv, note) => {
    setBusy(true)
    try {
      const { data, error } = await supabase.rpc('pm_cell_hold_review', { p_locs: locs, p_review: rv, p_note: note || null })
      if (error) throw error
      toastSuccess(rv ? `${data ?? locs.length}칸 — ${rv === 'pass' ? '넘김' : '확인 필요'}로 남김` : `${data ?? locs.length}칸 — 결정 지움`)
      await done()
      return true
    } catch (e) {
      const missing = e?.code === 'PGRST202' || /pm_cell_hold_review/.test(e?.message || '')
      toastError(missing ? '넘김 · 확인은 DB 설정(보류리뷰_반영_261209.sql)을 먼저 실행해야 합니다' : '결정 저장 실패: ' + (e?.message || e))
      return false
    } finally { setBusy(false) }
  }
  // 여러 칸 풀기 — 예전 pm_cell_hold_release 를 칸마다 (8칸씩 동시에)
  const release = async (locs) => {
    setBusy(true)
    let ok = 0
    const fails = []
    try {
      for (let i = 0; i < locs.length; i += 8) {
        const part = locs.slice(i, i + 8)
        const res = await Promise.all(part.map((l) => supabase.rpc('pm_cell_hold_release', { p_loc: l })))
        res.forEach((r, k) => { if (r.error) fails.push(`${part[k]}: ${r.error.message}`); else ok++ })
      }
      if (fails.length) toastError(`풀기 실패 ${fails.length}칸 — ${fails[0]}`)
      if (ok) toastSuccess(`${ok}칸 보류 풂 — 다시 실사 순서에 들어갑니다`)
      await done()
      return !fails.length
    } finally { setBusy(false) }
  }
  return { busy, review, release }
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

// 전체 순회 시작 렉 (v4.314.0) — pm_settings 'cycle_people'.tour[이름] = { start, since }
//   start 가 null 이면 끄기 (예전처럼 맡은 렉만 거꾸로). 바꿀 때마다 since = 오늘 → 새 바퀴로 센다
export function useCycleTour() {
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const setTour = async (name, start, today, by) => {
    setBusy(true)
    try {
      const { data: cur, error: e0 } = await supabase.from('pm_settings').select('value').eq('key', 'cycle_people').maybeSingle()
      if (e0) throw e0
      const v = cur?.value && typeof cur.value === 'object' ? { ...cur.value } : {}
      const t = { ...(v.tour || {}) }
      if (start) t[name] = { start, since: today }; else delete t[name]
      v.tour = t
      const { error } = await supabase.from('pm_settings').upsert({ key: 'cycle_people', value: v, updated_at: new Date().toISOString(), updated_by: by || null }, { onConflict: 'key' })
      if (error) throw error
      toastSuccess(start ? `${name} — ${start} 렉부터 전체 순회` : `${name} — 전체 순회 끔 (맡은 렉만)`)
      qc.invalidateQueries({ queryKey: ['cycle'] })
      qc.invalidateQueries({ queryKey: ['menuAlerts'] })
    } catch (e) { toastError('순회 설정 저장 실패: ' + (e.message || e)) } finally { setBusy(false) }
  }
  return { setTour, busy }
}
