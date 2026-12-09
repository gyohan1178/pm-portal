import PageHead from '../../components/PageHead'
import { useState, useMemo } from 'react'
import { useDebounced } from '../../hooks/useDebounced'
import { toast, toastError, toastSuccess } from '../../lib/toast'
import { useParams, useNavigate } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../../lib/supabase'
import ProductionCalendar from './ProductionCalendar'
import ProductionHarness from './ProductionHarness'
import ProductionPDBox from './ProductionPDBox'
import { syncThirdPartyProduction } from '../../lib/thirdParty'
import { fetchPlanByPo, fetchPlanChanges } from '../../lib/planExc'
import { useConfirm } from '../../components/ux/ConfirmDialog'
import Spin from '../../components/ux/Spin'
import { useMyProfile } from '../../hooks/useProfile'
import { sortByCustOrder } from '../../lib/customers'

const CUST_NAME = { AX: 'AXCELIS', ED: 'Edwards', VM: 'VM', CSK: 'CSK' }
const STATUS_COLOR = {
  'PO 접수':'bg-slate-100 text-slate-600','제작 중':'bg-blue-50 text-blue-600',
  '품질 검수':'bg-violet-50 text-violet-600','납품 대기':'bg-amber-50 text-amber-700','완료':'bg-emerald-50 text-emerald-700',
}

async function fetchByCustomer(code) {
  // v4.257.0 — 건수를 먼저 세지 않고 1쪽부터 받는다 (AX 650줄 — 세는 요청만큼 늦었다). 1쪽이 꽉 차면 아래에서 이어 받는다
  const pages = 1
  const parts = await Promise.all(Array.from({ length: pages }, (_, i) => supabase.from('production')
    .select('*').eq('customer_code', code)
    .order('req_date', { ascending: true }).order('id')
    .range(i * 1000, i * 1000 + 999)
    .then(({ data, error }) => { if (error) throw error; return data || [] })))
  // 세는 사이 줄이 늘었으면 끝 페이지가 꽉 차 있다 — 나머지를 이어 받는다
  for (let from = pages * 1000; parts[parts.length - 1].length === 1000; from += 1000) {
    const { data, error } = await supabase.from('production')
      .select('*').eq('customer_code', code)
      .order('req_date', { ascending: true }).order('id')
      .range(from, from + 999)
    if (error) throw error
    parts.push(data || [])
  }
  const seen = new Set()
  const all = parts.flat().filter(r => (seen.has(r.id) ? false : (seen.add(r.id), true)))

  // PO 번호를 붙인다.
  //   ⚠ production ↔ purchase_orders 에 외래키가 없어 조인(select 중첩)이 안 된다.
  //     따로 받아서 이어 준다.
  const poIds = [...new Set(all.map(r => r.po_id).filter(Boolean))]
  const poMap = {}
  const chunks = []
  for (let i = 0; i < poIds.length; i += 200) chunks.push(poIds.slice(i, i + 200))
  // PO 번호 · Plan Exc 는 서로 기다릴 필요가 없다 (v4.257.0)
  const planP = (async () => { const plan = await fetchPlanByPo(supabase, poIds); return [plan, await fetchPlanChanges(supabase, Object.keys(plan))] })()
  planP.catch(() => {})   // 아래에서 기다릴 때 오류를 올린다
  const poParts = await Promise.all(chunks.map(ids => supabase.from('purchase_orders')
    .select('id,po_number').in('id', ids)
    .then(({ data, error }) => { if (error) throw error; return data || [] })))   // 실패를 「PO 없음」으로 보이지 않게 (2026-10-08)
  poParts.flat().forEach(p => { poMap[p.id] = p.po_number })
  // HOT 등 Plan Exc — 붙은 PO 만 이력까지 받는다 (v4.59.0). _ 로 시작해 저장할 때 빠진다 (stripDerived)
  // 수주대장(직접 등록 · PDF)으로 미리 만든 호기 — 아직 PO 엑셀 PO 가 없어 po_id 가 비어 있다 (v4.155.0)
  //   pm_prod_order_link 의 PO 번호를 대신 보여 준다. 표가 없으면(SQL 전) 그냥 넘어간다
  const ordPo = {}
  if (code === 'AX') {
    const noPo = all.filter(r => !r.po_id || !poMap[r.po_id]).map(r => r.id)
    const lc = []
    for (let i = 0; i < noPo.length; i += 150) lc.push(noPo.slice(i, i + 150))
    const lp = await Promise.all(lc.map(ids => supabase.from('pm_prod_order_link')
      .select('production_id,po_no').in('production_id', ids).is('adopted_at', null)
      .then(({ data, error }) => (error ? [] : data || []))))
    lp.flat().forEach(k => { ordPo[k.production_id] = k.po_no })
  }
  // 수주대장 줄에 붙은 호기 (PO 연동 v4 — 고객사 PO 가 없는 줄) → 그 줄의 PO 번호 (v4.157.0)
  const lnPo = {}
  const lnIds = [...new Set(all.filter(r => r.order_line_id && !(r.po_id && poMap[r.po_id])).map(r => r.order_line_id))]
  if (lnIds.length) {
    const lns = []
    for (let i = 0; i < lnIds.length; i += 150) {
      const { data, error } = await supabase.from('pm_order_line').select('id,order_id').in('id', lnIds.slice(i, i + 150))
      if (error) throw error
      lns.push(...(data || []))
    }
    const oIds = [...new Set(lns.map(l => l.order_id).filter(Boolean))]
    const oPo = {}
    for (let i = 0; i < oIds.length; i += 150) {
      const { data, error } = await supabase.from('pm_order').select('id,po_no').in('id', oIds.slice(i, i + 150))
      if (error) throw error
      ;(data || []).forEach(o => { oPo[o.id] = o.po_no })
    }
    lns.forEach(l => { if (oPo[l.order_id]) lnPo[l.id] = oPo[l.order_id] })
  }
  const [plan, planChg] = await planP
  return all.map(r => ({ ...r, po_number: (r.po_id ? (poMap[r.po_id] || null) : null) || lnPo[r.order_line_id] || ordPo[r.id] || null,
    ...((lnPo[r.order_line_id] || ordPo[r.id]) && !(r.po_id && poMap[r.po_id]) ? { _po_src: 'order' } : {}),

    ...(r.po_id && plan[r.po_id] ? { _plan_exc: plan[r.po_id], _po_changes: planChg[r.po_id] || null } : {}) }))
}

function dday(s) {
  if (!s) return null
  const t = new Date(); t.setHours(0, 0, 0, 0)
  const d = new Date(s); if (isNaN(d)) return null
  return Math.round((d - t) / 86400000)
}
function ddayCls(n) {
  if (n == null) return 'text-slate-300'
  if (n <= 0) return 'text-red-600 font-bold'
  if (n <= 7) return 'text-orange-500 font-bold'
  if (n <= 14) return 'text-yellow-600 font-semibold'
  return 'text-slate-500'
}
// 전장 완료요청일 = 납품일 영업일 -4 (elec_done 미입력 시 자동 — AXCELIS pbCalcElec 이식)
function calcElec(r) {
  if (r.elec_done) return r.elec_done
  if (!r.req_date) return ''
  const d = new Date(r.req_date); if (isNaN(d)) return ''
  let left = 4
  while (left > 0) { d.setDate(d.getDate() - 1); const w = d.getDay(); if (w !== 0 && w !== 6) left-- }
  return d.toISOString().split('T')[0]
}
const md = s => (s ? String(s).slice(5, 10) : '—')
const truthy = v => v === true || (v != null && String(v).trim() !== '' && String(v) !== 'false')

// 고객사를 바꾸면 화면을 새로 그린다 (2026-10-08)
//   같은 화면을 다시 쓰면 AX 에서 고른 줄 · 일괄 대상 칸 · 탭이 VM 화면에 남아,
//   보이지 않는 AX 줄에 일괄 적용되거나 VM 줄이 하네스 우선순위 탭으로 보였다.
export default function ProductionCustomer() {
  const { code } = useParams()
  return <ProductionCustomerInner key={(code || 'AX').toUpperCase()} />
}

function ProductionCustomerInner() {
  const { code } = useParams()
  const cs = (code || 'AX').toUpperCase()
  const isAx = cs === 'AX'
  const nav = useNavigate()
  const { data: myProf } = useMyProfile()   // 고객사 탭 = 설정의 고객사 순서 (v4.308.8)
  const [tab, setTab] = useState('list')
  const [search, setSearch] = useState('')
  // 목록이 커지면 한 글자마다 재계산되어 입력이 멈춘다
  const dq = useDebounced(search, 250)
  const [showDone, setShowDone] = useState(false)
  const qc = useQueryClient()
  const [ask, confirmEl] = useConfirm()   // PO 연동 확인 창 (v4.104.0)

  const syncMut = useMutation({
    mutationFn: async () => {
      // 납품 끝난 PO 의 호기를 먼저 완료로 — 연동이 그 호기를 다음 PO 로 밀어 붙이지 않게 (고객사 PO 업로드와 같은 순서)
      let done = 0
      const { data: hd, error: e1 } = await supabase.rpc('pm_sync_done_hogi', { p_po_ids: null })
      if (e1 && e1.code !== 'PGRST202') throw e1
      done = (Array.isArray(hd) ? hd[0] : hd)?.done_cnt || 0
      const { data, error } = await supabase.rpc('sync_production_from_po', { cs_code: cs, p_silent: false })
      if (error) throw error
      // 3rd party PO(동신 · 동원파츠 …)는 PO 한 줄 = Sub Assy 한 줄 — 따로 맞춘다 (AXCELIS 만)
      let tp = null
      if (String(cs).toUpperCase() === 'AX') tp = await syncThirdPartyProduction(supabase, 'AX')
      return { ...(data?.[0] || {}), done, tp }
    },
    onSuccess: (r) => { qc.invalidateQueries(['production', cs]); toastSuccess(`PO 연동 완료 — 매칭 ${r?.matched||0}, 신규 호기 ${r?.created||0}, 갱신 ${r?.updated||0}${r?.done ? `, 납품 완료 ${r.done}` : ''}${r?.tp && (r.tp.created || r.tp.updated || r.tp.unlinked) ? ` · 3rd party 신규 ${r.tp.created}, 갱신 ${r.tp.updated}${r.tp.unlinked ? `, 해제 ${r.tp.unlinked}` : ''}` : ''}`) },
    onError: (e) => toastError('연동 오류: ' + e.message),
  })

  const { data: rows = [], isLoading } = useQuery({
    queryKey: ['production', cs],
    queryFn: () => fetchByCustomer(cs),
  })

  const filtered = useMemo(() => {
    let list = showDone ? rows : rows.filter(r => r.status !== '완료')
    if (dq.trim()) {
      const q = dq.toLowerCase()
      list = list.filter(r =>
        (r.pn || '').toLowerCase().includes(q) ||
        (r.name || '').toLowerCase().includes(q) ||
        (r.hogi || '').toLowerCase().includes(q))
    }
    // 납품일 → 호기 번호순 (AXCELIS 정렬 규칙)
    return [...list].sort((a, b) => {
      const ra = a.req_date || '9999', rb = b.req_date || '9999'
      if (ra !== rb) return ra < rb ? -1 : 1
      const na = parseInt(String(a.hogi || '').replace(/[^0-9]/g, '')) || 999
      const nb = parseInt(String(b.hogi || '').replace(/[^0-9]/g, '')) || 999
      return na - nb
    })
  }, [rows, dq, showDone])

  // 월별 구분 행 (납품일 기준 — AXCELIS 기본현황 방식)
  const grouped = useMemo(() => {
    const out = []
    let cur = null
    for (const r of filtered) {
      const mk = r.req_date ? r.req_date.slice(0, 7) : '미정'
      if (mk !== cur) { cur = mk; out.push({ _month: mk }) }
      out.push(r)
    }
    return out
  }, [filtered])

  const TABS = cs === 'AX'
    ? [['list', '📋 기본현황'], ['cal', '📅 생산일정'], ['hns', '🔧 하네스 우선순위']]
    : [['list', '📋 기본현황'], ['cal', '📅 생산일정']]

  return (
    <div className="space-y-3">
      {confirmEl}
      <PageHead crumb="현장" title={`${CUST_NAME[cs] || cs} 생산관리`}
        desc={<>{isAx
              ? '11번대 PO 연동 — 품번 기준 호기 매칭, 부족분 자동 생성, 납기·REV 동기화'
              : '프로젝트 · 호기 · 구분별 진행 상황'}</>}>
        <div className="flex items-center gap-2">
          {/* PO 연동은 AXCELIS 만. 11번대 품번 기준이라 다른 고객사엔 걸리지 않는다.
              Edwards 는 생산관리 안의 '월간 실적 올리기' 를 쓴다. */}
          {isAx && (
          <button onClick={async () => {
              if (await ask({ title: '11번대 PO를 호기에 연동할까요?',
                desc: '납품이 끝난 PO 의 호기를 먼저 완료로 바꾸고, 품번 기준으로 호기에 맞춰 납품요청일 · REV 를 갱신합니다. 부족한 호기는 새로 생성되고, 3rd party PO(동신 · 동원파츠 등)도 함께 맞춥니다.',
                okText: 'PO 연동' })) syncMut.mutate()
            }} data-sync-po
            disabled={syncMut.isPending}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg border border-indigo-200 text-indigo-600 bg-white hover:bg-indigo-50 disabled:opacity-40">
            {syncMut.isPending ? <><Spin />연동 중…</> : '↻ PO 연동'}
          </button>
          )}
          <div className="flex gap-1 bg-slate-100 rounded-lg p-1">
            {TABS.map(([k, label]) => (
              <button key={k} onClick={() => setTab(k)}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md ${tab === k ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'}`}>{label}</button>
            ))}
          </div>
        </div>
      </PageHead>
      {/* 고객사 — 머리 아래 (v4.168.0 · 다른 화면과 같은 자리) · 자동 불러오기 안내와 한 줄로 (v4.260.0 — 목록이 더 보이게) */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
      <div className="flex items-center gap-1">
        {sortByCustOrder([['AX','AXCELIS','#8b5cf6'],['CSK','CSK','#f59e0b'],['ED','Edwards','#3b82f6'],['VM','VM','#10b981']], myProf, (x) => x[0]).map(([code,name,color])=>(
          <button key={code} onClick={()=>nav(`/production/${code}`)}
            className={`flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold rounded-md transition ${cs===code?'bg-indigo-600 text-white':'bg-slate-100 text-slate-500 hover:text-slate-700'}`}>
            <span className="w-1.5 h-1.5 rounded-full" style={{background:cs===code?'#fff':color}} />{name}
          </button>
        ))}
      </div>
      <AutoSyncNote cs={cs} />
      </div>

      {tab === 'cal' && <ProductionCalendar rows={rows} />}

      {tab === 'hns' && <ProductionHarness rows={rows} csCode={cs} isLoading={isLoading} />}

      {tab === 'list' && <ProductionPDBox rows={rows} csCode={cs} isLoading={isLoading} />}
    </div>
  )
}

// 자동 불러오기 결과 (v4.135.0) — 서버 예약(pm_prod_autosync)이 07:00 · 13:00 에 돈다 (13:00 은 v4.308.15)
//   표가 없으면(SQL 전) 아무것도 안 보인다. VM 은 불러오기가 없어 빠진다.
const AUTO_CS = ['AX', 'ED', 'CSK']
function autoNums(cs, r) {
  const x = r || {}, tp = x.tp || {}
  const n = (v) => Number(v) || 0
  if (cs === 'AX') return { add: n(x.created) + n(tp.created), fix: n(x.matched) + n(x.updated) + n(tp.updated) + n(tp.unlinked), done: n(x.done) }
  if (cs === 'ED') return { add: n(x.created) + n(x.partner_created), fix: n(x.partner_updated) + n(x.due_updated), done: 0 }
  return { add: n(x.created), fix: n(x.updated), done: 0 }
}
function AutoSyncNote({ cs }) {
  const on = AUTO_CS.includes(cs)
  const { data: last } = useQuery({
    queryKey: ['prodAutoSync', cs], enabled: on, staleTime: 5 * 60 * 1000,
    queryFn: async () => {
      const { data, error } = await supabase.from('pm_prod_autosync_log').select('run_at,ok,result,error,trigger')
        .eq('cs', cs).order('run_at', { ascending: false }).limit(1)
      if (error) return null
      return data?.[0] || false
    },
  })
  if (!on || last == null) return null
  if (last === false) return <p data-autosync="none" className="text-[11px] text-slate-400 mt-1">🤖 매일 07:00 · 13:00 수주대장에서 자동으로 불러옵니다 — 아직 돈 기록이 없습니다</p>
  const t = new Date(last.run_at)
  const when = `${t.getMonth() + 1}/${t.getDate()} ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`
  const old = Date.now() - t.getTime() > 36 * 3600 * 1000
  if (!last.ok) return (
    <p data-autosync="fail" className="text-[11px] font-semibold text-rose-600 mt-1" title={last.error || ''}>
      ⚠ 자동 불러오기 실패 ({when}) — {String(last.error || '').slice(0, 80)} · 위 단추로 직접 불러와 주세요
    </p>)
  const { add, fix, done } = autoNums(cs, last.result)
  return (
    <p data-autosync="ok" className={`text-[11px] mt-1 ${old ? 'text-amber-600 font-semibold' : 'text-slate-400'}`}
      title="매일 07:00 · 13:00 서버가 「수주대장에서 불러오기」(AXCELIS 는 「PO 연동」)를 자동으로 돌립니다. 낮에 바뀐 건 단추로 바로 불러올 수 있습니다.">
      🤖 자동 불러오기 {when} — {add || fix || done ? [add && `새 줄 ${add}`, fix && `고침 ${fix}`, done && `완료 ${done}`].filter(Boolean).join(' · ') : '바뀐 것 없음'}
      {old && ' · ⚠ 하루 넘게 안 돌았습니다'}
    </p>)
}
