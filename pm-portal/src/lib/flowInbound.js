// 업무 흐름 첫 화면 — 구매자재 「발주 필요 · 입고 지연 · 곧 입고 · 독촉 필요」 숫자만 (v4.276.0)
//   예전: 관제탑 전체 자료(부족 · 생산 · 고객 PO · 구매발주, 고객사별 20여 번)를 받아 이 네 숫자만 썼다 (첫 화면 5초대)
//   지금: 구매발주 칸 몇 개 + 서버가 묶은 부족 요약 한 번만 받아 관제탑과 같은 계산(computeControlTower)으로 센다 — 숫자는 같다
//   (관제탑의 고객사별 합계 = 줄마다 거르는 계산이라 한꺼번에 세도 같다)
import { supabase } from './supabase'
import { fetchAll } from './paginate'
import { must } from './db'
import { ymdKST } from './utils'
import { computeControlTower } from './controlTower'
import { fetchShortageFolded } from './controlTowerData'

export const inboundKpiQuery = {
  queryKey: ['flowInbound'],
  staleTime: 5 * 60 * 1000,
  queryFn: async () => {
    const cs = must(await supabase.from('customers').select('id'), '고객사 조회') || []
    if (!cs.length) return { inboundLate: 0, inboundSoon: 0, chaseNeeded: 0, orderNeeded: 0 }
    const ids = cs.map((c) => c.id)
    // 관제탑 fetchBuyPOsFor 와 같은 조건 (고객사 있는 구매발주 · 완료/취소 제외 · 앞으로 2주까지) · 부족 요약은 서버가 묶은 것 한 번
    const [buyPos, shortage] = await Promise.all([fetchAll(() => supabase.from('purchase_orders')
      .select('id,customer_id,status,promise_date,vendor_date,qty_remaining,qty_ordered,qty_received')
      .in('customer_id', ids)
      .eq('order_type', 'purchase')
      .lte('promise_date', ymdKST(new Date(Date.now() + 14 * 86400000)))
      .not('status', 'in', '(완료,취소)')
      .order('id')), fetchShortageFolded(ids)])
    const k = computeControlTower({ buyPos }).kpi
    // 발주 필요는 관제탑 「전체」처럼 고객사마다 계산해 더한다 (같은 품목이 두 고객사에 있으면 각각 센다)
    //   서버 묶음 함수가 없으면(SQL 전) null → 숫자 없음
    let orderNeeded = null
    if (shortage) {
      orderNeeded = 0
      for (const id of ids) orderNeeded += computeControlTower({ shortage: shortage.filter((r) => r.customer_id === id) }).kpi.orderNeeded
    }
    return { inboundLate: k.inboundLate, inboundSoon: k.inboundSoon, chaseNeeded: k.chaseNeeded, orderNeeded }
  },
}
