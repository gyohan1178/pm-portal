import { useUndo } from '../../components/UndoBar'
import Spin from '../../components/ux/Spin'
import PageHead from '../../components/PageHead'
import { downloadSheet } from '../../lib/exportSheet'
import { EmptyState, EmptyRow } from '../../components/ui/EmptyState'
import { moveRows, pickNew, undoMoves, sinceYesterday } from '../../lib/undoMove'
import { refreshProcurement } from '../../lib/refresh'
import { useState, useEffect, useMemo, useCallback } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { toast, toastError, toastSuccess } from '../../lib/toast'
import { useCustomers } from '../../hooks/useCustomers'
import { fetchBomVersions, fetchBomVersionRows } from '../../lib/bomVersion'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useCanEdit, useMe } from '../../hooks/useProfile'
import { useCompact } from '../../hooks/useCompact'
import { useRowSelect } from '../../hooks/useRowSelect'
import { ResizableTable } from '../../components/ResizableTable'
import { supabase } from '../../lib/supabase'
import { invIn, repId } from '../../lib/sameItem'
import { fetchAll } from '../../lib/paginate'
import { buildLabelZpl } from '../../lib/labelZpl'
import { catOf, todayISO } from '../../lib/utils'
import { useDebounced } from '../../hooks/useDebounced'
import { matcher } from '../../lib/searchMatch'
import { withNetRetry, isNetErr } from '../../lib/netStatus'
import { bomSupplyTree } from '../../lib/bomSupply'
import { buildIssueSheet, openPrint as openSheet } from '../../lib/issueSheet'
import { fetchMfrLists, altOf } from '../../lib/altMfr'
import { useRemember } from '../../hooks/useRemember'
import { fetchProjHogis, defaultHogis, writeHogiMissing, restoreHogis } from '../../lib/assyHogi'
import { recordAssyBatch } from '../../lib/issueAssy'
import { swallow } from '../../lib/errorLog'
import { fetchLots, fetchUsedLots, allocLots, splitLots, lotText, lotLabel } from '../../lib/lotFifo'

// 빈 목록은 늘 같은 것 — 새 [] 를 주면 프로젝트를 고르기 전 화면이 끝없이 다시 그려졌다 (v4.260.0)
const NO_HOGI = []
async function fetchProjects(customerId) {
  const { data } = await supabase.from('projects').select('id,code,name,rev').eq('customer_id', customerId).order('code')
  return data || []
}
async function fetchActiveCPOs(customerId, projectId) {
  if (!customerId) return []
  let q = supabase.from('purchase_orders')
    .select('id,po_number,qty_ordered,qty_remaining,items!purchase_orders_item_id_fkey(std_code,name,unit),projects(code,name)')
    .eq('customer_id', customerId).eq('order_type','customer_po').not('status','in','(완료,취소)')
  if (projectId) q = q.eq('project_id', projectId)
  const { data } = await q.order('created_at', { ascending: false })
  return data || []
}
// 구버전 BOM (v4.77.0) — 보관본 줄에 품목 정보를 붙여 지금 BOM 과 같은 모양으로
async function fetchBOMVersionItems(verId) {
  const rows = await fetchBomVersionRows(verId, 'id,std_code,name,unit,type,js_code,manufacturer,manufacturer_code,label_mode,pack_qty')
  return withEffQty(rows)
}
async function fetchBOMItems(customerId, projectId) {
  if (!customerId || !projectId) return []
  // 1,000줄에서 잘리지 않게 끝까지 · 읽기 실패는 0건이 아니라 오류로
  const rows = await fetchAll(() => supabase.from('bom')
    .select('*, items!bom_item_id_fkey(id,std_code,name,unit,type,js_code,manufacturer,manufacturer_code,label_mode,pack_qty)')
    .eq('customer_id', customerId).eq('project_id', projectId).order('id'))
  return withEffQty(rows)
}
// BOM 수량은 「바로 위 상위 1개당」이다 → 완제품 1대당으로 곱해 올린다 (v4.71.0)
//   예전엔 줄 수량을 그냥 더해, 2개 들어가는 하위 조립품 밑의 부품(예: 110158840 의 500001934)이 1개로 잡혔다.
//   BOM 화면 「대당」 · 부족자재 · 소요량과 같은 규칙(lib/bomSupply · DB pm_bom_eff): 상위 수량을 곱하고, 상위가 0(참조용)이면 하위도 0
export function withEffQty(rows) {
  const ordered = [...rows].sort((a, b) =>
    (a.seq == null) - (b.seq == null) || (Number(a.seq) || 0) - (Number(b.seq) || 0) || String(a.id).localeCompare(String(b.id), undefined, { numeric: true }))
  const tree = bomSupplyTree(ordered)
  return rows.map(r => ({ ...r, eff_qty: tree.get(r.id)?.eff ?? (Number(r.qty_per_unit) || 0) }))
}
const effQ = (b) => Number(b.eff_qty ?? b.qty_per_unit) || 0
// 출고 처리 — 고른 고객사·프로젝트도 같이 저장한다 (출고 현황에서 추적)
//   DB 함수가 아직 옛 모양이면(SQL 적용 전) 예전 방식으로 한 번 더 — 출고 자체는 막지 않는다
export async function callOutboundRpc(base, extra) {
  let { data, error } = await supabase.rpc('pm_process_outbound', { ...base, ...extra })
  if (error && error.code === 'PGRST202') {
    ;({ data, error } = await supabase.rpc('pm_process_outbound', base))
  }
  if (error) throw error
  return data
}

const escHtml = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
// 재고 수량 맵 { item_id: qty } — 오류를 삼키지 않는다
async function readStock(ids) {
  if (!ids.length) return {}
  const { data, error } = await invIn('item_id,qty', ids)
  if (error) throw error
  const m = {}
  ;(data || []).forEach(r => { m[r.item_id] = Number(r.qty) || 0 })
  return m
}

export default function Outbound() {
  const qc = useQueryClient()
  const compact = useCompact()
  const tab = 'process'   // 출고 현황은 별도 화면(/outbound-history)으로 옮겼다
  // 제작구분: item_id → { make_type:'normal'|'harness'|'exclude', note:'' }
  const [makeTypes, setMakeTypes] = useState({})

  // 라벨 출력 단위 — 건별 덮어쓰기. 바꾸면 품목 마스터(items)에 저장돼 다음에도 유지된다.
  //   sum=합산 / each=개별 / none=미출력
  const [labelOv, setLabelOv] = useState({})   // { item_id: 'sum'|'each'|'none' }
  const [packOv, setPackOv]   = useState({})   // { item_id: 원포장수량 }
  const [labelConfirm, setLabelConfirm] = useState(null)
  // 로컬 오버라이드 → 행 직속 값 → BOM join 값 → 기본(sum) 순
  const labelModeOf = (b) => labelOv[b.item_id] ?? b.label_mode ?? b.items?.label_mode ?? 'sum'
  const packQtyOf   = (b) => packOv[b.item_id] ?? b.pack_qty ?? b.items?.pack_qty ?? null

  async function saveLabelMode(itemId, mode, pack) {
    if (!itemId) return
    // 로컬 오버라이드는 항상 유지한다. (invalidate 후 refetch 가 입력값을 덮어쓰는 문제 방지)
    setLabelOv(v => ({ ...v, [itemId]: mode }))
    const packNum = (pack === '' || pack == null) ? null : Number(pack)
    if (pack !== undefined) setPackOv(v => ({ ...v, [itemId]: packNum }))

    const patch = { label_mode: mode }
    if (pack !== undefined) patch.pack_qty = packNum
    const { error } = await supabase.from('items').update(patch).eq('id', itemId)
    if (error) { toastError('라벨 설정 저장 실패: ' + error.message); return }
    const label = mode === 'sum' ? '합산' : mode === 'each' ? '개별' : '미출력'
    toastSuccess(`라벨 ${label}${pack !== undefined && packNum ? ` · 원포장 ${packNum}` : ''} 저장`)

    // refetch 로 입력값이 날아가지 않도록, 캐시를 직접 갱신한다 (조용히 병합)
    qc.setQueriesData({ queryKey: ['bomForOut'], exact: false }, (old) => {
      if (!Array.isArray(old)) return old
      return old.map(b => b.item_id === itemId
        ? { ...b, items: { ...b.items, label_mode: mode, ...(pack !== undefined ? { pack_qty: packNum } : {}) } }
        : b)   // outOrder 는 bomItems 에서 파생되므로 items 만 갱신하면 함께 반영됨
    })
  }
  // 보기 (v4.153.0) — 1,600줄짜리 BOM 정리용. 기본 = 출고 대상(소요 0 · 제외 빼고)
  //   target 출고 대상 · normal 전장 · field_stock 현장재고 · harness 하네스 · zero 소요 0 · exclude 불출 미대상 · all 전체
  const [view, setView] = useState('target')
  const [bomQ, setBomQ] = useState('')
  const dBomQ = useDebounced(bomQ, 200)
  const [selectedIds, setSelectedIds] = useState(new Set()) // 다중선택
  // 행을 눌러 고르고 끌어서 여러 줄을 한 번에.
  //   훅은 {id:true} 객체를 다루므로 Set 과 오가도록 감싼다.
  const rowSel = useRowSelect(useCallback(fn => {
    setSelectedIds(prev => {
      const obj = {}
      prev.forEach(k => { obj[k] = true })
      const next = typeof fn === 'function' ? fn(obj) : fn
      const s2 = new Set()
      Object.entries(next).forEach(([k, v]) => { if (v) s2.add(k) })
      return s2
    })
  }, []))
  // 위치순이 기본. 창고를 돌며 꺼내는 순서와 같아 동선이 짧아진다.
  const [sortBy, setSortBy] = useRemember('out.sort', 'location', (v) => ['maker', 'location', 'code'].includes(v))      // maker | location | code
  const [harnessUnits, setHarnessUnits] = useState(10)  // 하네스 불출 대수
  // 출고 처리
  const [selCustomer, setSelCustomer] = useRemember('out.cs', '', (v) => typeof v === 'string')   // 보던 고객사 기억 (v4.191.0)
  const [selProject, setSelProject] = useState('')
  const [projSearch, setProjSearch] = useState('')
  const [outUnits, setOutUnits] = useState(1)
  // 지난 출고 불러오기 (v4.241.0) — 출고 현황 「상위품목 기준」에서 넘어옴. 부족 라벨 · 미불출 넣기용, 출고 처리는 막는다
  //   { custId, projId, at, date, who, units, items: { item_id: 뺀 수량 } }
  const loc = useLocation()
  const [replay, setReplay] = useState(() => loc.state?.replay || null)
  const [replayUnitsSet, setReplayUnitsSet] = useState(false)
  useEffect(() => {
    const rp = loc.state?.replay
    if (!rp) return
    setReplay(rp); setReplayUnitsSet(false)
    setSelCustomer(rp.custId || ''); setSelProject(rp.projId || ''); setSelCPO(null)
    if (Number(rp.units) > 0) { setOutUnits(Number(rp.units)); setReplayUnitsSet(true) }
    try { window.history.replaceState({}, '') } catch { /* 새로고침 때 다시 불러오지 않게 */ }
  }, [loc.key])   // eslint-disable-line react-hooks/exhaustive-deps
  const me = useMe()
  const [selCPO, setSelCPO] = useState(null)
  const [outQtys, setOutQtys] = useState({})
  const [note, setNote] = useState('')
  const [result, setResult] = useState(null)
  const [stockWarning, setStockWarning] = useState(null)

  const { data: customers=[] } = useCustomers()
  const { data: projects=[] } = useQuery({
    queryKey:['projects',selCustomer], queryFn:()=>fetchProjects(selCustomer), enabled:!!selCustomer,
  })
  const { data: cpos=[] } = useQuery({
    queryKey:['activeCPOs',selCustomer,selProject], queryFn:()=>fetchActiveCPOs(selCustomer,selProject||null), enabled:!!selCustomer,
  })
  // BOM 버전 — '' = 지금 BOM · 보관된 구버전 id (v4.77.0)
  //   구버전을 고르면 불출표 · 라벨 · 출고(재고 차감) 모두 그 REV BOM 기준
  const [selVer, setSelVer] = useState('')
  useEffect(() => { setSelVer('') }, [selCustomer, selProject])
  const curProj = projects.find(p => p.id === selProject) || null
  // 생산관리 호기 (v4.241.0) — 이 상위품번의 진행 중 호기. 고르면 덜 뺀 수량이 그 호기 미불출로 · 파트 불출 체크
  const { data: hogis = NO_HOGI } = useQuery({
    queryKey: ['outHogis', curProj?.code || ''],
    enabled: !!curProj?.code,
    queryFn: () => fetchProjHogis(curProj.code),
  })
  const [hogiSel, setHogiSel] = useState([])
  const [hogiTouched, setHogiTouched] = useState(false)
  useEffect(() => { setHogiTouched(false) }, [selProject])
  useEffect(() => { if (!hogiTouched) setHogiSel(defaultHogis(hogis, outUnits)) }, [hogis, outUnits, hogiTouched])
  const { data: versions=[] } = useQuery({
    queryKey:['bomVersions',selProject,curProj?.rev], queryFn:()=>fetchBomVersions(selProject, curProj?.rev), enabled:!!selProject,
  })
  const verObj = selVer ? versions.find(v => String(v.id) === String(selVer)) : null
  const revTxt = verObj ? `REV ${verObj.rev} (구버전)` : curProj ? `REV ${String(curProj.rev || 'A').trim().toUpperCase()}` : ''
  const { data: bomItems=[] } = useQuery({
    queryKey:['bomForOut',selCustomer,selProject,selVer||''],
    queryFn:()=> selVer ? fetchBOMVersionItems(selVer) : fetchBOMItems(selCustomer,selProject),
    enabled:!!selCustomer&&!!selProject,
  })

  const iCanEdit = useCanEdit()
  const { remember, bar: undoBar } = useUndo()
  const guardEdit = () => { if (!iCanEdit) { toastError('열람 전용 계정입니다 — 수정 권한이 없습니다'); return false } return true }
  // ── 저장된 제작구분 로드 (프로젝트 선택 시) ──
  useEffect(() => {
    if (!selCustomer || !selProject) { setMakeTypes({}); return }
    ;(async () => {
      const { data } = await supabase.from('pm_bom_notes').select('item_id,make_type,note')
        .eq('customer_id', selCustomer).eq('project_id', selProject)
      const m = {}
      ;(data||[]).forEach(r => { m[r.item_id] = { make_type: r.make_type || 'normal', note: r.note || '' } })
      setMakeTypes(m)
    })()
  }, [selCustomer, selProject])

  const mtOf = (id) => makeTypes[id]?.make_type || 'normal'
  const noteOf = (id) => makeTypes[id]?.note || ''

  // 제작구분/비고 저장 (upsert) — 하나 또는 여러 개
  async function saveMakeType(itemIds, make_type, note) {
    if (!selCustomer || !selProject) return
    if (!guardEdit()) return
    const rows = itemIds.map(id => ({
      customer_id: selCustomer, project_id: selProject, item_id: id,
      make_type, note: note !== undefined ? note : (makeTypes[id]?.note || ''),
    }))
    const { error } = await supabase.from('pm_bom_notes').upsert(rows, { onConflict: 'customer_id,project_id,item_id' })
    if (error) { toastError('저장 오류: ' + error.message); return }
    setMakeTypes(prev => {
      const n = { ...prev }
      itemIds.forEach(id => { n[id] = { make_type, note: note !== undefined ? note : (n[id]?.note || '') } })
      return n
    })
    // 변경된 품목만 수량 조정 (전체 리셋 대신) — 전장이면 BOM기본값, 아니면 0
    setOutQtys(prev => {
      const q = { ...prev }
      itemIds.forEach(id => {
        if (make_type === 'normal') {
          const per = bomItems.filter(b=>b.item_id===id).reduce((a,b)=>a+effQ(b),0)
          q[id] = per * (outUnits||1)
        } else {
          delete q[id]   // 하네스·현장재고·제외는 차감 대상 아님
        }
      })
      return q
    })
  }
  // 위치(inventory.location) 저장 — 품목 기준이라 모든 BOM·현장검색에 자동 반영
  // 위치 저장 (v4.154.0) — 인터넷이 끊기면 3번까지 다시 · 그래도 안 되면 칸에 「저장 안 됨」을 남기고(입력값 그대로)
  //   다시 연결되면 저절로 한 번 더 · 저장되면 화면 위치도 바로 바꾼다 (다시 불러오기를 기다리지 않음)
  const [locPend, setLocPend] = useState({})   // item_id → 저장 못 한 위치
  const [locSaved, setLocSaved] = useState({}) // item_id → 방금 저장한 위치 (다시 불러오기 전 표시)
  async function saveLocation(bomItemId, location) {
    if (!guardEdit()) return
    const loc = (location || '').trim()
    // 같은품목 묶음 품번이면 위치는 대표 품번에 둔다 (재고가 거기 있다 · v4.131.0)
    try {
      const item_id = await repId(bomItemId)
      // upsert 는 빠뜨린 컬럼을 null 로 덮어써 수량이 지워진다.
      //   있으면 위치만 고치고, 없을 때만 새로 만든다.
      const cur = await withNetRetry(() => supabase.from('inventory').select('item_id').eq('item_id', item_id).maybeSingle())
      if (cur.error) throw cur.error
      const { error } = await withNetRetry(() => cur.data
        ? supabase.from('inventory').update({ location: loc || null }).eq('item_id', item_id)
        : supabase.from('inventory').insert({ item_id, location: loc || null, qty: 0 }))
      if (error) throw error
      setLocPend(p => { const n = { ...p }; delete n[bomItemId]; return n })
      setLocSaved(p => ({ ...p, [bomItemId]: loc }))
      qc.invalidateQueries({ queryKey: ['outLocMeta'], exact: false })
      qc.invalidateQueries({ queryKey: ['inventory'], exact: false })
      toastSuccess('위치 저장: ' + (loc || '(비움)'))
    } catch (e) {
      setLocPend(p => ({ ...p, [bomItemId]: loc }))
      toastError(isNetErr(e) ? `위치 저장 안 됨 (인터넷 불안정) — 「${loc || '비움'}」 은 칸에 남겨 두고 연결되면 다시 저장합니다` : '위치 저장 오류: ' + (e?.message || e))
    }
  }
  // 다시 연결되면 저장 못 한 위치를 한 번 더
  useEffect(() => {
    const f = () => { Object.entries(locPend).forEach(([id, loc]) => saveLocation(id, loc)) }
    window.addEventListener('online', f)
    return () => window.removeEventListener('online', f)
  }, [locPend])   // eslint-disable-line react-hooks/exhaustive-deps

  const MT_LABEL = { normal: '전장', field_stock: '전장(현장재고)', harness: '하네스자재', exclude: '불출 미대상' }
  const MT_COLOR = { normal: 'text-slate-600 font-semibold', field_stock: 'text-teal-600 font-semibold', harness: 'text-amber-600 font-bold', exclude: 'text-slate-400 line-through' }

  // ── ZM400 라벨 출력 (63.5×31.75mm, gap 3mm) — 불출 화면과 동일 ──
  // 라벨 ZPL 은 lib/labelZpl.js 에서 생성 (DPI 스케일 자동)

  // 출력 단위에 따라 라벨 목록으로 전개 (합산 1장 / 개별 ceil(수량/원포장) 장)
  const MAX_PER_ITEM = 50   // 실수로 수백 장이 나가는 것 방지
  function expandOutLabels(rows) {
    const out = []; const capped = []
    for (const r of rows) {
      const mode = labelModeOf(r)
      const qty = Number(r.qty) || 0
      const pack = Number(packQtyOf(r)) || 0
      if (mode !== 'each' || pack <= 0 || qty <= pack) {
        out.push({ ...r, labelQty: r.qty, part: '', total: 1, lots: lotLabel(r._lots) })
        continue
      }
      let n = Math.ceil(qty / pack)
      if (n > MAX_PER_ITEM) { capped.push({ code: r.std_code, want: n }); n = MAX_PER_ITEM }
      const qOf = (i) => (i === n - 1 ? qty - pack * (n - 1) : pack)
      const lp = splitLots(r._lots, Array.from({ length: n }, (_, i) => qOf(i)))   // 장마다 그 장에 들어가는 로트
      for (let i = 0; i < n; i++) out.push({ ...r, labelQty: qOf(i), part: `${i + 1}/${n}`, total: n, lots: lotLabel(lp[i]) })
    }
    return { labels: out, capped }
  }

  // ── 부족 라벨 (v4.239.0) — 불출 못 한 전장 품목만, 수량 = 못 뺀 수 ──
  //   v4.240.2 — 재고는 안 본다. 필요(BOM/대 × 출고 대수) − 내가 적은 출고수량 = 부족
  //     예) 필요 6 · 출고수량 2 → 4 EA · NEED 6 / OUT 2. 출고수량을 0 으로 지우면 전량 부족
  //     (재고로 계산하면 전산 재고가 틀린 품목까지 부족으로 잡혀 110211211 에서 40장이 나왔다)
  const r4 = (v) => Math.round(v * 10000) / 10000
  const labelTarget = (r) => mtOf(r.item_id) === 'normal' && String(r.location || '').trim() !== '라벨' && Number(r.bom_qty) > 0
  function shortOf(r) {
    const need = r4((Number(r.bom_qty) || 0) * (Number(outUnits) || 1))
    const out = r4(Math.max(0, Number(outQtys[r.item_id] || 0)))
    return { need, out, short: r4(Math.max(0, need - out)) }
  }
  function shortRows() {
    const noMap = sheetNo
    // 보기 · 검색 조건과 상관없이 BOM 전체에서 (출고는 전체가 나간다)
    return outOrder.filter(labelTarget).map((r) => {
      const { need, out, short } = shortOf(r)
      return short > 0 ? { ...r, qty: short, labelQty: short, part: '', no: noMap.get(r.item_id), alts: altFor(r)?.text || '', short: { need, out }, assy: curProj?.code || '' } : null
    }).filter(Boolean)
  }
  // 생산관리 미불출로 넘길 품목 — 대당 · 이번에 뺀 수 (v4.241.0)
  function hogiParts() {
    return outOrder.filter(labelTarget).map((r) => ({ std_code: r.std_code, item_id: r.item_id, name: r.name, maker: r.maker, makerPn: r.makerPn,
      per: r4(Number(r.bom_qty) || 0), have: r4(Math.max(0, Number(outQtys[r.item_id] || 0))) }))
  }
  const hogiName = (id) => { const h = hogis.find((x) => x.id === id); return h ? (h.hogi || '-') : '' }
  // 지난 출고 → 미불출만 넣기 (재고는 이미 빠졌으니 안 건드린다)
  const replayMissMut = useMutation({
    mutationFn: async () => {
      if (!guardEdit()) throw new Error('__READONLY__')
      return writeHogiMissing(hogiSel, hogiParts(), { by: me?.name, label: `ASSY 출고 ${replay?.date || ''} (지난 출고)`, markIssued: true })
    },
    onSuccess: (h) => {
      toastSuccess(`생산관리 ${h.touched}대 — 미불출 ${h.lines}줄 · 파트 불출 체크`)
      remember(`미불출 ${h.touched}대`, async () => { await restoreHogis(h.before); return `호기 ${h.before.length}대 미불출 · 불출 체크를 되돌렸습니다` },
        { note: '방금 넣은 미불출 · 파트 불출 체크를 넣기 전으로 돌립니다', after: () => { qc.invalidateQueries({ queryKey: ['production'] }); qc.invalidateQueries({ queryKey: ['outHogis'] }) } })
      qc.invalidateQueries({ queryKey: ['production'] }); qc.invalidateQueries({ queryKey: ['outHogis'] })
    },
    onError: (e) => { if (e.message !== '__READONLY__') toastError('미불출 저장 오류: ' + e.message) },
  })

  // 상위품번 라벨 — 맨 앞 1장
  function headLabel(title, items, count) {
    const d = new Date()
    return {
      head: true, title, std_code: `상위 ${curProj?.code || ''}`, location: '',
      code: curProj?.code || '', rev: verObj ? `REV ${verObj.rev}` : (curProj?.rev ? String(curProj.rev).trim().toUpperCase() : ''),
      name: curProj?.name || '', units: outUnits, po: selCPO?.po_number || '',
      date: `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`,
      items, range: count ? `LABELS 2-${count + 1}` : ' ',
    }
  }
  // 출고 처리 뒤 — 출고 직전 출고수량으로 계산해 둔 부족 목록 (출고하면 출고수량 칸이 비워진다)
  const [lastShort, setLastShort] = useState(null)
  const [usedLots, setUsedLots] = useState(null)   // 방금 출고한 줄이 실제로 쓴 로트 { key, m } (v4.269.0) — 다시 뽑는 불출표가 다음 로트를 적지 않게
  function printShortLabels(saved) {
    const rows = saved || shortRows()
    if (!rows.length) { toastError('부족한 품목이 없습니다 — 출고수량이 BOM/대 × 대수보다 적은 전장 품목이 없음'); return }
    const labels = [headLabel('SHORT LIST', `SHORT ${rows.length}`, rows.length), ...rows]
    setLabelConfirm({ title: '🏷 부족 라벨', labels, itemCount: rows.length, labelCount: labels.length, eachCount: 0, eachItems: [], skipped: 0,
      note: '맨 앞 1장은 상위품번 라벨 · 수량 = BOM/대 × 대수 − 출고수량 (재고는 안 봄)' })
  }

  async function printOutLabels() {
    // 전장(normal)만 + 위치'라벨' 제외 + 미출력(none) 제외 + 수량 입력된 것만
    const lotFor = await freshLots()
    // ★ 라벨 NO 는 화면 목록(outItems)의 순번과 일치해야 현장에서 불출표와 대조된다.
    //   출력 대상만 다시 1,2,3... 매기면 하네스·미출력이 섞였을 때 번호가 어긋난다.
    const noMap = sheetNo   // v4.153.0 — 불출표와 같은 번호 (보기 · 검색으로 줄을 숨겨도 번호는 그대로)
    const rows = outItems
      .filter(r => mtOf(r.item_id) === 'normal'
        && String(r.location||'').trim() !== '라벨'
        && labelModeOf(r) !== 'none'
        && Number(outQtys[r.item_id]||0) > 0)
      .map(r => ({
        ...r,
        qty: Number(outQtys[r.item_id]||0),
        no: noMap.get(r.item_id),
        alts: altFor(r)?.text || '',
        _lots: lotFor(r)?.use || [],
      }))
    if (!rows.length) { toastError('라벨 출력 대상이 없습니다 (전장 자재에 출고수량 입력. 현장재고·하네스·라벨류·미출력 제외).'); return }

    const { labels, capped } = expandOutLabels(rows)
    if (capped.length) toastError(`원포장 수량이 작아 라벨 과다: ${capped.map(c=>`${c.code} ${c.want}장`).join(', ')} → ${MAX_PER_ITEM}장 제한`)

    // 바로 출력하지 않고 확인 모달 (개별 출력으로 장수가 불어날 수 있어 오출력 방지)
    const eachRows = rows.filter(r => {
      const pack = Number(packQtyOf(r)) || 0
      return labelModeOf(r) === 'each' && pack > 0 && Number(r.qty) > pack
    })
    const all = [headLabel('ASSY ISSUE', `ITEMS ${rows.length}`, labels.length), ...labels]
    setLabelConfirm({
      labels: all,
      note: '맨 앞 1장은 상위품번 라벨',
      itemCount: rows.length,
      labelCount: all.length,
      eachCount: labels.filter(l => l.part).length,
      eachItems: eachRows.map(r => {
        const pack = Number(packQtyOf(r))
        return { code: r.std_code, qty: r.qty, pack, n: Math.min(MAX_PER_ITEM, Math.ceil(r.qty / pack)) }
      }),
      skipped: 0,
    })
  }

  function sendOutLabels(labels) {
    setLabelConfirm(null)
    const zpl = buildLabelZpl(labels)
    const BP = window.BrowserPrint
    if (!BP) { toastError('Zebra Browser Print가 설치/실행되어 있지 않습니다.'); return }
    BP.getDefaultDevice('printer', (device) => {
      if (!device) { toastError('기본 프린터를 찾을 수 없습니다. Browser Print에서 ZM400을 등록하세요.'); return }
      device.send(zpl, () => toastSuccess(`라벨 ${labels.length}장 전송`), (err) => toastError('라벨 전송 실패: ' + err))
    }, (err) => toastError('프린터 연결 실패: ' + err))
  }

  const outMut = useMutation({
    mutationFn: async ({ mode }) => {
      if (!guardEdit()) throw new Error('__READONLY__')
      if (replay) throw new Error('지난 출고를 불러온 화면입니다 — 「닫고 새로 출고」 후 출고하세요')
      // 품목당 한 줄 — BOM 에 같은 품목이 여러 줄이어도 한 번만 뺀다.
      //   outQtys 는 이미 품목별 합계(BOM 여러 줄 합 × 대수)라, 예전처럼 BOM 줄마다 보내면
      //   같은 합계가 줄 수만큼 빠졌다 (2026-06~09 에 198건 · 9,000여 개 더 빠짐).
      const seen = new Set()
      const lines = []
      for (const b of bomItems) {
        if (!b.item_id || seen.has(b.item_id)) continue
        seen.add(b.item_id)
        const qty = Number(outQtys[b.item_id] || 0)
        if (qty > 0 && mtOf(b.item_id) === 'normal')   // 정상만 재고 차감 (하네스·제외 제외)
          lines.push({ item_id: b.item_id, name: b.items?.name || '', qty })
      }
      // 부족 라벨용 — 출고 직전 출고수량으로 부족 품목을 떠 둔다 (출고 뒤 출고수량 칸이 비워진다)
      const shortSnap = shortRows()
      const hogiPartsSnap = hogiParts()
      // 되돌리기용 — 출고 전 이 품목들의 최근 출고 줄 (v4.58.0)
      const itemIds = lines.map(l => l.item_id)
      const before = lines.length ? await moveRows({ type: '출고', itemIds, since: sinceYesterday() }).catch(swallow('출고 · 되돌리기용 이전 기록 떠 두기')) : null
      const res = await callOutboundRpc(
        { p_lines: lines, p_po_id: selCPO?.id||null, p_note: (verObj ? [`[BOM REV ${verObj.rev} 구버전]`, note].filter(Boolean).join(' ') : note)||null, p_mode: mode },
        { p_customer_id: selCustomer||null, p_project_id: selProject||null })
      if (!res?.aborted && before) {
        try { res._moveIds = pickNew(before, await moveRows({ type: '출고', itemIds, since: sinceYesterday() }), lines.map(l => ({ item_id: l.item_id, qty: l.qty }))) } catch { /* 되돌리기만 못 한다 */ }
      }
      if (res && typeof res === 'object') res._short = shortSnap
      if (res?._moveIds?.length) { try { res._lots = await fetchUsedLots(res._moveIds) } catch { /* 로트 표시만 못 한다 */ } }
      // 생산관리 호기 · 상위품목 기록 (v4.241.0) — 실패해도 출고는 이미 끝났으니 알리기만
      if (res && !res.aborted) {
        const hp = hogiPartsSnap
        if (hogiSel.length) {
          try { res._hogi = await writeHogiMissing(hogiSel, hp, { by: me?.name, label: `ASSY 출고 ${outUnits}대`, markIssued: true }) }
          catch (e) { res._hogiErr = e.message }
        }
        try {
          let at = null
          if (res._moveIds?.length) { const { data } = await supabase.from('stock_movements').select('processed_at').eq('id', res._moveIds[0]).maybeSingle(); at = data?.processed_at || null }
          if (at && curProj?.code) await recordAssyBatch(selCustomer, curProj.code, curProj.name, outUnits, me?.name, at)
        } catch { /* 출고 현황 대수만 못 남긴다 */ }
      }
      return res
    },
    onSuccess: (res) => {
      if (res?.aborted) { setStockWarning({ errors: res.warnings||[] }); return }
      setLastShort(res?._short?.length ? res._short : null)
      setUsedLots(res?._lots ? { key: lotKey, m: res._lots } : null)
      const w = res?.warnings||[]
      setStockWarning(null)
      const hb = res?._hogi?.before || []
      if (res?._moveIds?.length) remember(`ASSY 출고 ${res._moveIds.length}품목`, async () => { const x = await undoMoves(res._moveIds); setUsedLots(null); qc.invalidateQueries({ queryKey: ['outLotMeta'], exact: false }); if (hb.length) await restoreHogis(hb); return `출고 ${x.cnt}줄을 되돌렸습니다${hb.length ? ` · 호기 ${hb.length}대 미불출도` : ''}${x.snap_id ? ` (복구 기록 #${x.snap_id})` : ''}` },
        { note: '방금 나간 출고 줄을 지웁니다 — 재고가 출고 전으로 돌아갑니다 (로트도 되돌림).' + (hb.length ? '\n생산관리 호기 미불출 · 파트 불출 체크도 출고 전으로 돌립니다.' : '') + '\n지운 줄은 복구 기록으로 남습니다.', after: () => { refreshProcurement(qc); qc.invalidateQueries({ queryKey: ['outboundHistory'], exact: false }); qc.invalidateQueries({ queryKey: ['production'] }) } })
      if (res?._hogiErr) toastError('출고는 됐지만 생산관리 미불출 저장 실패: ' + res._hogiErr)
      setResult(`출고 처리 완료 (${res?.processed||0}건)` + (w.length?` · 부족 ${w.length}건 제외`:'') + (res?._hogi ? ` · 생산관리 ${res._hogi.touched}대 불출 체크 · 미불출 ${res._hogi.lines}줄` : ''))
      if (res?._hogi) { qc.invalidateQueries({ queryKey: ['production'] }); qc.invalidateQueries({ queryKey: ['outHogis'] }) }
      setOutQtys({}); setNote('')
      qc.invalidateQueries(['inventory'])
      qc.invalidateQueries(['outboundHistory'])
      qc.invalidateQueries({ queryKey: ['outStockMeta'], exact: false })
      qc.invalidateQueries({ queryKey: ['outLotMeta'], exact: false })
    },
    onError: (e) => { if (e.message !== '__READONLY__') toastError('오류: ' + e.message) },
  })

  function autoFillFromBOM(qty) {
    const perItem = {}
    bomItems.forEach(b=>{ if(b.item_id) perItem[b.item_id] = (perItem[b.item_id]||0) + effQ(b) })
    if (replay) {
      // 지난 출고 — 그때 실제로 뺀 수량 그대로 (안 뺀 품목은 0)
      const qtys = {}
      Object.keys(perItem).forEach((id) => { if (mtOf(id) === 'normal') qtys[id] = Number(replay.items?.[id]) || 0 })
      // 대수가 기록에 없으면 뺀 수량 ÷ 대당 으로 가장 많이 나온 값
      if (!replayUnitsSet) {
        const cnt = {}
        Object.entries(perItem).forEach(([id, per]) => { const q = Number(replay.items?.[id]) || 0; if (per > 0 && q > 0) { const u = Math.round(q / per); if (u > 0) cnt[u] = (cnt[u] || 0) + 1 } })
        const best = Object.entries(cnt).sort((a, b) => b[1] - a[1])[0]
        setReplayUnitsSet(true)
        if (best && Number(best[0]) !== Number(qty)) { setOutUnits(Number(best[0])); setOutQtys(qtys); return }
      }
      setOutQtys(qtys)
      return
    }
    const qtys = {}
    Object.entries(perItem).forEach(([id, per])=>{ if (mtOf(id)==='normal') qtys[id] = per * (qty||1) })
    setOutQtys(qtys)
  }

  // BOM 로드되거나 대수 바뀌면 출고수량 자동계산 (제작구분 변경 시엔 리셋 안 함 — 수동 수정 보존)
  //   라벨 합산/개별 토글은 캐시(bomForOut)를 고쳐 쓰므로 배열이 새로 만들어진다.
  //   배열 자체를 보면 그때마다 손으로 고친 수량이 지워지므로, 품목·소요량이 바뀔 때만 다시 채운다.
  const bomSig = bomItems.map(b => `${b.item_id}:${effQ(b)}`).join('|')
  useEffect(()=>{ if(bomItems.length) autoFillFromBOM(outUnits) }, [bomSig, outUnits, selCustomer, selProject, replay])   // eslint-disable-line react-hooks/exhaustive-deps

  // 프로젝트 검색 필터
  const projFiltered = projects.filter(p=>{
    if(!projSearch) return true
    const s = projSearch.toLowerCase()
    return `${p.code} ${p.name||''}`.toLowerCase().includes(s)
  })

  // 위치(inventory.location)만 별도 조회 — 제조사·카테고리는 bomItems join에 포함됨
  const outItemIds = [...new Set(bomItems.map(b=>b.item_id).filter(Boolean))]
  const { data: locMeta = {} } = useQuery({
    queryKey: ['outLocMeta', outItemIds.join(',')],
    enabled: outItemIds.length>0,
    queryFn: async () => {
      // 오류를 삼키지 않는다 (v4.154.0) — 예전엔 실패하면 위치가 전부 빈칸으로 보였다
      const { data: inv, error } = await invIn('item_id,location', outItemIds)
      if (error) throw error
      const m = {}
      ;(inv||[]).forEach(r => { if (r.location) m[r.item_id] = r.location })
      return m
    },
  })
  // 재고 수량 (v4.239.0) — 부족 표시 · 부족 라벨용. 묶음 품번은 대표 품번 재고
  const { data: stockMeta = {}, isSuccess: stockReady } = useQuery({
    queryKey: ['outStockMeta', outItemIds.join(',')],
    enabled: outItemIds.length > 0,
    staleTime: 30 * 1000,
    queryFn: () => readStock(outItemIds),
  })
  // 실사 때 센 칸 (v4.154.0) — 품목 위치가 비어 있으면 가장 최근 실사 칸을 보여 준다 (누르면 품목 위치로 저장)
  //   실사(칸 순환 실사 · 예전 실사)는 실사 기록(pm_stock_audit)에만 칸이 남고 품목 위치(inventory.location)는 안 바뀐다
  const noLocIds = useMemo(() => outItemIds.filter(id => !locMeta[id]), [outItemIds.join(','), locMeta])   // eslint-disable-line react-hooks/exhaustive-deps
  const { data: auditLoc = {} } = useQuery({
    queryKey: ['outAuditLoc', noLocIds.join(',')],
    enabled: noLocIds.length > 0,
    staleTime: 5 * 60 * 1000,
    queryFn: async () => {
      const m = {}, at = {}
      for (let i = 0; i < noLocIds.length; i += 150) {
        const { data, error } = await supabase.from('pm_stock_audit').select('item_id,location,audit_date').in('item_id', noLocIds.slice(i, i + 150)).not('location', 'is', null)
        if (error) throw error
        ;(data || []).forEach(r => { const l = String(r.location || '').trim(); if (l && (!at[r.item_id] || String(r.audit_date) > at[r.item_id])) { m[r.item_id] = l; at[r.item_id] = String(r.audit_date) } })
      }
      return m
    },
  })

  // 로트 관리 품목의 선입선출 안내.
  //   먼저 써야 할 로트(가장 오래된 것)와 기한 초과 여부를 보여준다.
  //   로트를 등록해도 출고 화면에 안 보이면 선입선출이 되지 않는다.
  //   v4.269.0 — 출고 수량만큼 어느 로트에서 몇 개인지 (여러 로트면 모두) · 불출표 · 라벨 · 엑셀에도
  const { data: lotMeta = { managed: new Set(), lots: {} }, refetch: refetchLots } = useQuery({
    queryKey: ['outLotMeta', outItemIds.join(',')],
    enabled: outItemIds.length > 0,
    staleTime: 30 * 1000,
    queryFn: () => fetchLots(outItemIds),
  })
  // 지난 출고를 불러온 화면 — 그때 실제로 나간 로트
  const isReplayProj = !!replay && selProject === replay.projId
  const { data: replayLots, refetch: refetchReplayLots } = useQuery({
    queryKey: ['outReplayLots', replay?.at || '', replay?.projId || ''],
    enabled: !!replay?.at && !!replay?.projId,
    staleTime: 60 * 1000,
    queryFn: async () => {
      const rows = await fetchAll(() => supabase.from('stock_movements').select('id').eq('movement_type', '출고').eq('processed_at', replay.at).eq('project_id', replay.projId).order('id'))
      return fetchUsedLots(rows.map(x => x.id))
    },
  })
  const lotKey = `${selCustomer}|${selProject}|${outUnits}|${bomSig}`   // 대수 · BOM 을 바꾸면 방금 출고의 로트는 더 안 보인다
  // 이 품목에 적을 로트 — { use, lack, done }. done = 실제로 나간 로트(방금 · 지난 출고), 아니면 출고하면 나갈 로트
  //   재고를 빼는 전장(normal)만. 출고 전인데 로트 관리 품목이 아니면 null
  function lotOf(item, meta = lotMeta, rp = replayLots) {
    const id = item.item_id
    if (!meta.managed.has(id) || mtOf(id) !== 'normal') return null
    if (isReplayProj) return { ...(rp?.[id] || { use: [], lack: 0 }), done: true, wait: !rp }
    const q = Number(outQtys[id]) || 0
    if (!(q > 0) && usedLots?.key === lotKey && usedLots.m[id]) return { ...usedLots.m[id], done: true }
    return { ...allocLots(meta.lots[id], q), done: false, q }
  }
  // 종이 · 라벨 · 엑셀은 뽑기 직전에 로트를 다시 읽는다 (화면을 열어 둔 사이 다른 사람이 출고했을 수 있다)
  //   → 품목 → 로트. 못 읽으면 알리고 로트 없이 뽑는다
  async function freshLots() {
    try {
      const a = await refetchLots()
      if (a.error) throw a.error
      let rp
      if (isReplayProj) { const b = await refetchReplayLots(); if (b.error) throw b.error; rp = b.data }
      return (item) => lotOf(item, a.data || { managed: new Set(), lots: {} }, rp)
    } catch (e) { toastError('로트를 못 읽어 로트번호가 빠집니다 — ' + (e?.message || e)); return () => null }
  }
  const lotStr = (l) => { const t = l ? lotText(l.use, l.lack) : ''; return t && l.done ? `${t} (나간 로트)` : t }


  // ── 정렬은 수량과 분리 (수량 입력해도 순서 안 바뀌게) ──
  // 정렬 순서만 먼저 확정 → 수량은 렌더 시 outQtys에서 직접 읽음
  const [makerFilter, setMakerFilter] = useState('')  // 제조사 필터
  const outOrder = useMemo(() => {
    // 같은 품목이 BOM에 여러 줄 있으면 합침 (수량 합산) → 중복 체크박스/키 문제 해결
    const merged = {}
    bomItems.forEach(b => {
      const id = b.item_id
      if (!id) return
      if (!merged[id]) merged[id] = {
        item_id: id, std_code: b.items?.std_code, name: b.items?.name,
        unit: b.items?.unit, bom_qty: 0,
        cat: catOf(b.items) || '',   // 세부구분 (js_code 기준: 케이블/와이어/커넥터...)
        maker: b.items?.manufacturer || '',
        makerPn: b.items?.manufacturer_code || '',
        // 비고는 불출표에 그대로 적는다
        altNote: noteOf(id) || '',
        location: locSaved[id] ?? locMeta[id] ?? auditLoc[id] ?? '',
        locSrc: locSaved[id] != null || locMeta[id] ? '' : auditLoc[id] ? 'audit' : '',
        // 라벨 출력 단위 — 행에 직접 담아야 새로고침 후에도 값이 살아난다
        label_mode: b.items?.label_mode ?? null,
        pack_qty: b.items?.pack_qty ?? null,
      }
      merged[id].bom_qty += effQ(b)
    })
    const rows = Object.values(merged)
    const rank = { normal: 0, field_stock: 1, harness: 2, exclude: 3 }
    const cmp = {
      maker: (a,b)=> String(a.maker).localeCompare(String(b.maker),'ko') || String(a.makerPn).localeCompare(String(b.makerPn),'ko') || String(a.std_code).localeCompare(String(b.std_code)),
      // 위치 미지정은 맨 뒤로. 한글 '힣' 은 localeCompare 에서 알파벳보다 앞이라
      // 문자로 채우지 않고 그룹을 나눠 판단한다.
      location: (a,b)=> {
        const ax = a.location ? 0 : 1, bx = b.location ? 0 : 1
        if (ax !== bx) return ax - bx
        return String(a.location||'').localeCompare(String(b.location||''),'ko')
            || String(a.std_code).localeCompare(String(b.std_code))
      },
      code: (a,b)=> String(a.std_code).localeCompare(String(b.std_code)),
    }
    return rows.sort((a,b)=>
      (rank[mtOf(a.item_id)] - rank[mtOf(b.item_id)]) ||   // 하네스·제외는 하단
      cmp[sortBy](a,b)
    )
  }, [bomItems, locMeta, auditLoc, locSaved, makeTypes, sortBy])

  // 제조사 목록 (필터 드롭다운용)
  const makerList = useMemo(() => [...new Set(outOrder.map(o=>o.maker).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'ko')), [outOrder])

  // 화면 표시용 = 정렬 순서 + 필터 적용 (수량은 렌더에서 outQtys로)
  //   소요 0 = BOM/대가 0 (문서 · 스펙 · 구매로 정한 상위의 하위 · 수량 0 참조 줄) — 불출할 것이 없어 기본으로 숨긴다
  // 줄 번호 = 박스 불출표 번호 (불출 미대상만 빼고 전체 순서) — 보기 · 검색으로 숨겨도 현장 불출표 · 라벨과 같은 번호
  //   v4.153.0 — 불출표에서 소요 0 줄(문서 · 스펙 · 수량 0 참조)은 뺀다 (출고 수량을 직접 넣은 줄은 남김)
  const onSheet = (o) => mtOf(o.item_id) !== 'exclude' && (Number(o.bom_qty) > 0 || Number(outQtys[o.item_id]) > 0)
  const sheetNo = useMemo(() => new Map(outOrder.filter(onSheet).map((o, i) => [o.item_id, i + 1])), [outOrder, makeTypes, outQtys])   // eslint-disable-line react-hooks/exhaustive-deps
  const viewOf = (o) => (mtOf(o.item_id) === 'exclude' ? 'exclude' : !(Number(o.bom_qty) > 0) ? 'zero' : mtOf(o.item_id))
  const viewCnt = useMemo(() => {
    const c = { target: 0, normal: 0, field_stock: 0, harness: 0, zero: 0, exclude: 0, all: outOrder.length }
    outOrder.forEach(o => { const v = viewOf(o); c[v] = (c[v] || 0) + 1; if (v !== 'zero' && v !== 'exclude') c.target++ })
    return c
  }, [outOrder, makeTypes])   // eslint-disable-line react-hooks/exhaustive-deps
  // 고객사 승인 대체품 (v4.236.0) — 화면 · 불출표 · 라벨 맨 아래 「대체 …」
  const altIds = useMemo(() => [...new Set(outOrder.map(o => o.item_id).filter(Boolean))].sort(), [outOrder])
  const { data: mfrLists = {} } = useQuery({ queryKey: ['outAlts', altIds.join(',')], enabled: altIds.length > 0, staleTime: 10 * 60 * 1000, queryFn: () => fetchMfrLists(altIds) })
  const altFor = (r) => altOf(r.makerPn, mfrLists[r.item_id])

  const outItems = useMemo(() => {
    let rows = outOrder
    if (view === 'target') rows = rows.filter(o => !['zero', 'exclude'].includes(viewOf(o)))
    else if (view !== 'all') rows = rows.filter(o => viewOf(o) === view)
    if (makerFilter === '__none__') rows = rows.filter(o => !o.maker)
    else if (makerFilter) rows = rows.filter(o => o.maker === makerFilter)
    const m = matcher(dBomQ)   // 품번 · 품명 · 제조사 · 제조사품번 · 위치 · 비고 (낱말 여러 개 · 띄어쓰기 · 하이픈 무시)
    if (m) rows = rows.filter(o => m([o.std_code, o.name, o.maker, o.makerPn, o.location, o.cat, noteOf(o.item_id)]))
    return rows
  }, [outOrder, makerFilter, view, dBomQ, makeTypes])   // eslint-disable-line react-hooks/exhaustive-deps
  // 부족 품목 수 (v4.239.0) — 버튼 표시용 · 지금 읽어 둔 재고 기준
  const shortCount = useMemo(() => shortRows().length,
    [outOrder, outQtys, outUnits, makeTypes])   // eslint-disable-line react-hooks/exhaustive-deps
  const noMakerCount = useMemo(() => outOrder.filter(o=>!o.maker).length, [outOrder])

  const round2 = (v) => { const n = Number(v); return isNaN(n) ? "" : Math.round(n * 100) / 100 }
  // 글자수 제한 (넘으면 잘라냄)
  const cut = (str, max) => { const t = String(str||''); return t.length > max ? t.slice(0, max) : t }
  // 불출표 HTML 빌더 (공용)
  // 불출표는 다품목 출고와 같은 서식을 쓴다.
  //   현장에서 두 종이가 달라 보이면 헷갈리기 때문이다.
  function buildSheet(title, rows, qtyFn, extraMeta, lotFor = () => null) {
    return buildIssueSheet({
      title,
      csName: selCustomer ? (customers.find(c => c.id === selCustomer)?.name || '') : '',
      meta: [
        selProject ? (projects.find(p => p.id === selProject)?.code || '') : '',
        revTxt,
        extraMeta,
      ].filter(Boolean).join(' · '),
      rows: rows.map(r => ({
        location: r.location, std_code: r.std_code,
        maker: r.maker, makerPn: r.makerPn, alts: altFor(r)?.short || '', name: r.name,
        unit: r.unit || 'EA', qty: qtyFn(r),
        makeType: mtOf(r.item_id), note: noteOf(r.item_id), lots: lotStr(lotFor(r)),
      })),
      // 쪽마다 맨 아래 상위품번 (v4.240.3) — 불출표가 여러 장이어도 어느 ASSY 것인지 보이게
      footer: curProj?.code ? `상위품번 <span class="fc">${escHtml(curProj.code)}</span>${revTxt ? ` · ${escHtml(revTxt)}` : ''}${curProj.name ? ` · ${escHtml(curProj.name)}` : ''}${extraMeta ? ` · ${escHtml(extraMeta)}` : ''}` : '',
    })
  }
  const openPrint = (html) => openSheet(html, toastError)

  // ASSY 출고 표 — 열 너비를 마우스로 끌어 조절한다.
  //   제조사·제조사품번이 80/100px 로 못 박혀 있어 긴 것은 뒤가 안 보였다.
  //   전체 선택 체크박스는 첫 열 머리글 자리에 그대로 둔다.
  const OUT_COLS = [
    { key: 'sel', defaultWidth: 38, style: { textAlign: 'center' },
      label: (
        <input type="checkbox" title="전체 선택"
          checked={outItems.length > 0 && outItems.every(o => selectedIds.has(o.item_id))}
          onChange={e => { setSelectedIds(e.target.checked ? new Set(outItems.map(o => o.item_id)) : new Set()) }} />
      ) },
    // v4.260.0 — 노트북(1366)에 다 들어오게: 기준코드 + 품명, 제조사 + 품번, BOM/대 + 단위를 한 칸에
    { key: 'no',    label: 'No',        defaultWidth: 38,  style: { textAlign: 'center' } },
    { key: 'loc',   label: '위치',      defaultWidth: 78 },
    { key: 'std',   label: '기준코드 · 품명', defaultWidth: 220 },
    { key: 'mkpn',  label: '제조사 · 품번', defaultWidth: 146 },
    { key: 'bomq',  label: 'BOM/대',    defaultWidth: 70,  style: { textAlign: 'right' } },
    { key: 'outq',  label: '출고수량',  defaultWidth: 94 },
    { key: 'mt',    label: '제작구분',  defaultWidth: 112 },
    { key: 'label', label: '라벨',      defaultWidth: 178 },
    { key: 'note',  label: '비고',      defaultWidth: 82 },
  ]

  // 박스 불출표 — 정상 + 현장재고 + 하네스. 제외는 안 나옴.
  //   ⚠ 출고수량(outQtys)은 전장(normal)에만 채워진다. 재고를 실제로 차감하는
  //     값이라 현장재고·하네스는 비워 두는 것이 맞다.
  //     그런데 불출표에는 0으로 찍혀 현장에서 몇 개인지 알 수가 없었다.
  //     종이에는 BOM 소요(BOM/대 × 대수)를 적어 준다.
  async function printIssueSheet() {
    const rows = outOrder.filter(onSheet)   // 불출 미대상 · 소요 0 빼고 (v4.153.0) — 화면 번호(No)와 같은 순서
    if (!rows.length) { toastError('출력할 품목이 없습니다'); return }
    const lotFor = await freshLots()
    const qtyFn = r => {
      const out = Number(outQtys[r.item_id]) || 0
      if (out > 0) return out
      return (Number(r.bom_qty) || 0) * (outUnits || 1)
    }
    openPrint(buildSheet('자재 불출표', rows, qtyFn, `${outUnits}대`, lotFor))
  }
  // 박스 불출표 엑셀 (v4.167.2) — 지금 화면에 보이는 줄 그대로 (보기 · 제조사 · 검색 필터 반영)
  //   No · 불출수량은 종이 불출표와 같은 값 (불출 미대상 · 소요 0 줄은 No 가 비고 불출수량 0)
  async function exportBoxSheet() {
    const rows = outItems
    if (!rows.length) { toastError('내보낼 줄이 없습니다'); return }
    const lotFor = await freshLots()
    const sheetQty = r => { const out = Number(outQtys[r.item_id]) || 0; return out > 0 ? out : (Number(r.bom_qty) || 0) * (outUnits || 1) }
    const csName = selCustomer ? (customers.find(c => c.id === selCustomer)?.name || '') : ''
    const pjCode = selProject ? (projects.find(p => p.id === selProject)?.code || '') : ''
    const VIEW_LABEL = { target: '출고 대상', normal: '전장', field_stock: '현장재고', harness: '하네스', zero: '소요 0', exclude: '불출 미대상', all: '전체' }
    const filters = [
      `보기: ${VIEW_LABEL[view] || view}`,
      makerFilter === '__none__' ? '제조사: 없음' : makerFilter ? `제조사: ${makerFilter}` : '',
      bomQ.trim() ? `검색: ${bomQ.trim()}` : '',
    ].filter(Boolean).join(' · ')
    try {
      await downloadSheet({
        rows: rows.map(r => ({
          'No': sheetNo.get(r.item_id) || '',
          '위치': r.location || '',
          '카테고리': r.cat || '',
          '제조사': r.maker || '',
          '제조사품번': r.makerPn || '',
          '기준코드': r.std_code || '',
          '품명': r.name || '',
          '단위': r.unit || 'EA',
          'BOM/대': Number(r.bom_qty) || 0,
          '불출수량': onSheet(r) ? sheetQty(r) : 0,
          '출고수량': Number(outQtys[r.item_id]) || 0,
          '제작구분': MT_LABEL[mtOf(r.item_id)] || '',
          '로트': lotStr(lotFor(r)),
          '비고': noteOf(r.item_id) || '',
        })),
        sheetName: '박스불출표',
        title: `박스 불출표 — ${[csName, pjCode].filter(Boolean).join(' ')}`,
        meta: [['대수', `${outUnits}대`], ...(revTxt ? [['BOM', revTxt]] : []), ['조건', filters], ['줄 수', `${rows.length}줄`]],
        fileName: `박스불출표_${pjCode || csName || 'ASSY'}_${todayISO()}.xlsx`,
      })
    } catch (e) { toastError('엑셀 실패: ' + (e.message || e)) }
  }
  // 하네스 불출표 — 하네스만, 대수(harnessUnits) × BOM/대
  function printHarnessSheet() {
    const rows = outOrder.filter(r => mtOf(r.item_id) === 'harness')
    if (!rows.length) { toastError('하네스 제작구분으로 지정된 품목이 없습니다'); return }
    openPrint(buildSheet('하네스 불출표', rows, r => (r.bom_qty || 0) * (harnessUnits || 1), `${harnessUnits}대분 (하네스)`))
  }


  return (
    <div className="space-y-4">
      {labelConfirm && (
        <LabelConfirmModal data={labelConfirm} onCancel={() => setLabelConfirm(null)}
          onPrint={(range) => sendOutLabels(
            range ? labelConfirm.labels.slice(range.a - 1, range.b) : labelConfirm.labels)} />
      )}
      <PageHead crumb="자재" title="ASSY 출고" desc="고객사 · 프로젝트를 고르면 BOM 단위로 필요한 부품을 한 번에 출고합니다. 고객사 PO 를 고르면 대수가 자동으로 채워집니다.">
        <Link to="/outbound-history" className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 text-slate-600 bg-white hover:bg-slate-50 whitespace-nowrap">📋 출고 현황 보기 →</Link>
      </PageHead>

      {tab==='process' && (
        <div className="space-y-4">
          <div className={`rounded-xl border border-slate-200 ${compact ? 'p-2.5 space-y-1' : 'p-4 space-y-3'}`}>
            {!compact && <p className="text-xs font-bold text-slate-700">출고 설정</p>}
            <div className={`grid grid-cols-2 lg:grid-cols-4 ${compact ? 'gap-2' : 'gap-3'}`}>
              <div>
                <label className="block text-xs font-bold text-slate-500 mb-1">고객사</label>
                <select value={selCustomer} onChange={e=>{ setSelCustomer(e.target.value); setSelProject(''); setSelCPO(null); setOutQtys({}); setProjSearch('') }}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500">
                  <option value="">선택</option>
                  {customers.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-500 mb-1">프로젝트 {projects.length>0&&<span className="text-slate-300 font-normal">({projFiltered.length}/{projects.length})</span>}</label>
                <input value={projSearch} onChange={e=>setProjSearch(e.target.value)} disabled={!selCustomer}
                  placeholder="프로젝트 검색"
                  className="w-full mb-1 px-3 py-1.5 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:bg-slate-50"/>
                <select value={selProject} onChange={e=>{ setSelProject(e.target.value); setSelCPO(null) }}
                  disabled={!selCustomer}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:bg-slate-50">
                  <option value="">전체</option>
                  {projFiltered.map(p=><option key={p.id} value={p.id}>{p.code}{p.name?` - ${p.name}`:''}</option>)}
                </select>
                {selProject && versions.length > 0 && (
                  <select data-out-ver value={selVer} onChange={e=>setSelVer(e.target.value)}
                    title="BOM 버전 — 구버전을 고르면 불출표 · 라벨 · 출고가 모두 그 REV 기준"
                    className={`w-full mt-1 px-3 py-1.5 text-xs border rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 ${selVer ? 'border-amber-300 bg-amber-50 text-amber-800 font-bold' : 'border-slate-200 text-slate-600'}`}>
                    <option value="">BOM {revTxt || 'REV'} · 현재</option>
                    {versions.map(v=><option key={v.id} value={String(v.id)}>{v.label}</option>)}
                  </select>
                )}
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-500 mb-1">고객사 PO <span className="text-slate-300 font-normal">(선택 시 대수 자동)</span></label>
                <select value={selCPO?.id||''} onChange={e=>{
                  const cpo=cpos.find(c=>c.id===e.target.value)
                  setSelCPO(cpo||null)
                  if(cpo) setOutUnits(cpo.qty_remaining||1)
                }} disabled={!selCustomer}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:bg-slate-50">
                  <option value="">선택 안 함</option>
                  {cpos.map(c=><option key={c.id} value={c.id}>{c.po_number||c.id.slice(0,8)} — {c.items?.name||''} (잔량:{c.qty_remaining})</option>)}
                </select>
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-500 mb-1">출고 대수</label>
                <input type="number" min="1" value={outUnits}
                  onChange={e=>setOutUnits(Math.max(1, Number(e.target.value)||1))}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 font-bold text-indigo-600"/>
              </div>
            </div>
          </div>

          {replay && (
            <div data-out-replay className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-800 flex items-center gap-2 flex-wrap">
              <span><b>↩ 지난 출고 불러옴</b> — {replay.date} {replay.time || ''} · {curProj?.code || ''} · {outUnits}대{replay.who ? ` · ${replay.who}` : ''} · 출고수량 = 그때 뺀 수량 · 라벨 다시 뽑기 · 미불출 넣기용이라 <b>출고 처리는 막혀 있습니다</b></span>
              <button data-out-replay-miss onClick={() => replayMissMut.mutate()} disabled={!hogiSel.length || replayMissMut.isPending}
                title={hogiSel.length ? '덜 뺀 수량을 고른 호기 미불출로 · 파트 불출 체크 (재고는 안 건드림)' : '아래 「생산관리 호기」를 고르세요'}
                className="ml-auto px-2.5 py-1 rounded-lg bg-white border border-amber-300 font-bold hover:bg-amber-100 disabled:opacity-40">
                {replayMissMut.isPending ? '저장 중…' : `⚠ 생산관리 미불출로 넣기${hogiSel.length ? ` (${hogiSel.length}대)` : ''}`}</button>
              <button onClick={() => { setReplay(null); setReplayUnitsSet(false) }} className="px-2.5 py-1 rounded-lg bg-white border border-slate-200 text-slate-600 font-bold hover:bg-slate-50">✕ 닫고 새로 출고</button>
            </div>
          )}

          {curProj && hogis.length > 0 && (
            <div data-out-hogis className="rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs flex items-center gap-2 flex-wrap">
              <span className="font-bold text-slate-600">🏭 생산관리 호기</span>
              {hogis.map((h) => {
                const on = hogiSel.includes(h.id)
                const issued = h.part_issue === true || /^(true|1|y)$/i.test(String(h.part_issue ?? ''))
                return (
                  <button key={h.id} data-out-hogi={h.hogi} onClick={() => { setHogiTouched(true); setHogiSel((v) => on ? v.filter((x) => x !== h.id) : [...v, h.id]) }}
                    title={`${h.hogi || '-'} · 납기 ${h.req_date || '미정'} · ${h.status || ''}${issued ? ' · 파트 불출 체크됨' : ''}`}
                    className={`px-2 py-1 rounded-full border font-bold ${on ? 'bg-indigo-600 border-indigo-600 text-white' : 'bg-white border-slate-200 text-slate-500 hover:bg-slate-50'}`}>
                    {on ? '✔ ' : ''}{h.hogi || '-'}<span className={`ml-1 font-normal ${on ? 'text-indigo-100' : 'text-slate-400'}`}>{h.req_date ? String(h.req_date).slice(5) : ''}{issued ? ' · 불출됨' : ''}</span></button>
                )
              })}
              <span className={`text-[11px] ${hogiSel.length && hogiSel.length !== Number(outUnits) ? 'text-amber-600 font-bold' : 'text-slate-400'}`}>
                {hogiSel.length
                  ? `${replay ? '「미불출로 넣기」' : '출고하면'} 덜 뺀 수량을 고른 ${hogiSel.length}대 미불출로 (납기 빠른 호기부터 채움) · 파트 불출 체크${hogiSel.length !== Number(outUnits) ? ` — ⚠ 출고 대수 ${outUnits}대와 다름` : ''}`
                  : '고르지 않으면 생산관리는 그대로'}</span>
            </div>
          )}

          {verObj && (
            <div data-out-oldver className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-800 flex items-center gap-2 flex-wrap">
              <span>⚠ <b>구버전 REV {verObj.rev}</b> BOM 으로 보는 중 ({verObj.label}) — 불출표 · 라벨 · 출고(재고 차감)가 모두 이 REV 기준입니다. 출고 메모에 「BOM REV {verObj.rev} 구버전」이 남습니다.</span>
              <button onClick={()=>setSelVer('')} className="ml-auto font-bold underline whitespace-nowrap">현재 BOM 으로</button>
            </div>
          )}

          {stockWarning && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 space-y-3">
              <p className="text-xs font-bold text-amber-700">⚠️ 재고 부족 품목</p>
              <ul className="space-y-1">{stockWarning.errors.map((e,i)=><li key={i} className="text-xs text-amber-600">• {e}</li>)}</ul>
              <div className="flex gap-2">
                <button onClick={()=>setStockWarning(null)} className="px-4 py-2 text-xs font-semibold rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50">취소</button>
                <button onClick={()=>{ setStockWarning(null); outMut.mutate({mode:'skip'}) }} className="px-4 py-2 text-xs font-bold rounded-lg border border-amber-300 text-amber-700 bg-amber-50 hover:bg-amber-100">부족 제외 출고</button>
                <button onClick={()=>{ setStockWarning(null); outMut.mutate({mode:'force'}) }} className="px-4 py-2 text-xs font-bold rounded-lg bg-rose-600 text-white hover:bg-rose-700">강제 출고</button>
              </div>
            </div>
          )}

          {undoBar}
          {result && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-700 font-semibold flex items-center">
              ✅ {result}
              {lastShort && (
                <button data-out-shortlast onClick={()=>printShortLabels(lastShort)} title="출고 직전 재고 기준 부족 품목 — 나중에 입고되면 챙길 라벨"
                  className="ml-3 px-2.5 py-1 rounded bg-rose-50 border border-rose-200 text-rose-600 font-bold hover:bg-rose-100">🏷 부족 라벨 출력 ({lastShort.length})</button>
              )}
              <button onClick={()=>{ setResult(null); setLastShort(null) }} className="ml-auto text-emerald-400">✕</button>
            </div>
          )}

          {selCustomer && (
            <div className="space-y-3">
              {bomItems.length>0&&(
                <div className="flex items-center justify-between">
                  <p className="text-xs font-bold text-slate-600">BOM 연동 — {bomItems.length}개 품목
                    <span className="text-slate-400 font-normal ml-2">({outUnits}대 기준)</span>
                  </p>
                  <div className="flex gap-2 items-center flex-wrap">
                    <select value={sortBy} onChange={e=>setSortBy(e.target.value)}
                      className="text-xs border border-slate-200 rounded px-2 py-1 focus:outline-none focus:ring-1 focus:ring-indigo-500">
                      <option value="maker">제조사순</option>
                      <option value="location">위치순</option>
                      <option value="code">기준코드순</option>
                    </select>
                    {makerList.length > 0 && (
                      <select value={makerFilter} onChange={e=>setMakerFilter(e.target.value)}
                        className="text-xs border border-slate-200 rounded px-2 py-1 focus:outline-none focus:ring-1 focus:ring-indigo-500">
                        <option value="">전체 제조사</option>
                        {makerList.map(m=><option key={m} value={m}>{m}</option>)}
                        {noMakerCount>0 && <option value="__none__">⚠ 제조사 없음 ({noMakerCount})</option>}
                      </select>
                    )}
                    <button onClick={()=>autoFillFromBOM(outUnits)} className="text-xs text-indigo-500 hover:text-indigo-700 font-semibold">🔄 재계산</button>
                    <button onClick={printIssueSheet} title="박스 불출표 (정상+하네스표시, 제외 뺌)" className="text-xs font-bold text-white bg-indigo-600 px-2.5 py-1 rounded hover:bg-indigo-700">🖨 박스 불출표</button>
                    <button onClick={exportBoxSheet} data-out-excel title="지금 화면에 보이는 줄 그대로 (보기 · 제조사 · 검색 조건 반영) — No · 불출수량은 박스 불출표와 같은 값" className="text-xs font-bold text-slate-600 bg-white border border-slate-200 px-2.5 py-1 rounded hover:bg-slate-50">📥 엑셀</button>
                    <button onClick={printOutLabels} title="전장 자재를 ZM400 라벨로 출력 (수량 입력된 것만, 라벨류·현장재고·하네스 제외)" className="text-xs font-bold text-white bg-teal-600 px-2.5 py-1 rounded hover:bg-teal-700">🏷 라벨 출력</button>
                    <button data-out-short onClick={()=>printShortLabels()} disabled={!shortCount}
                      title="출고수량보다 재고가 모자란 전장 품목만 — 수량 = 부족분 · 맨 앞에 상위품번 라벨 1장"
                      className={`text-xs font-bold px-2.5 py-1 rounded border ${shortCount ? 'bg-rose-50 border-rose-200 text-rose-600 hover:bg-rose-100' : 'bg-slate-50 border-slate-200 text-slate-400'}`}>
                      {shortCount ? `🏷 부족 라벨 ${shortCount}` : '부족 없음'}</button>
                    <span className="inline-flex items-center gap-1 text-xs">
                      <input type="number" min={1} value={harnessUnits} onChange={e=>setHarnessUnits(Number(e.target.value)||1)}
                        className="w-12 px-1 py-1 border border-slate-200 rounded text-right" title="하네스 불출 대수" />대
                      <button onClick={printHarnessSheet} title="하네스 제작구분 품목만, 입력 대수분" className="font-bold text-white bg-amber-600 px-2.5 py-1 rounded hover:bg-amber-700">🖨 하네스 불출표</button>
                    </span>
                  </div>
                </div>
              )}
              {/* 보기 · 찾기 (v4.153.0) — 1,600줄짜리 BOM 을 출고 대상만 / 소요 0 만 / 구분별로 */}
              {bomItems.length > 0 && (
                <div className="flex items-center gap-2 flex-wrap" data-out-view>
                  <div className="flex gap-0.5 bg-slate-100 rounded-lg p-0.5">
                    {[['target','출고 대상','소요가 있는 줄 (불출 미대상 · 소요 0 빼고)'],['normal','전장',''],['field_stock','현장재고',''],['harness','하네스',''],
                      ['zero','소요 0','BOM/대가 0 — 문서 · 스펙 · 구매로 정한 상위의 하위 · 수량 0 참조 줄 (불출할 것 없음)'],['exclude','불출 미대상','제작구분을 「불출 미대상」으로 정한 품목'],['all','전체','']].map(([k,l,t])=>(
                      <button key={k} onClick={()=>{ setView(k); setSelectedIds(new Set()) }} title={t} data-out-view-btn={k}
                        className={`px-2.5 py-1 text-[11.5px] font-bold rounded-md whitespace-nowrap ${view===k ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}>
                        {l} <span className={`font-mono ${k==='zero'&&viewCnt.zero ? 'text-amber-600' : 'text-slate-400'}`}>{(viewCnt[k]||0).toLocaleString()}</span></button>
                    ))}
                  </div>
                  <div className="relative">
                    <input value={bomQ} onChange={e=>setBomQ(e.target.value)} data-out-bomq placeholder="품번 · 품명 · 제조사품번 · 위치 찾기"
                      className="w-60 pl-7 pr-6 py-1.5 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-1 focus:ring-indigo-500" />
                    <span className="absolute left-2 top-1/2 -translate-y-1/2 text-[11px] text-slate-400">🔍</span>
                    {bomQ && <button onClick={()=>setBomQ('')} className="absolute right-1.5 top-1/2 -translate-y-1/2 text-xs text-slate-400">✕</button>}
                  </div>
                  <span className="text-[11px] text-slate-400" data-out-shown>{outItems.length.toLocaleString()}줄 보는 중{view==='target' && viewCnt.zero ? ` · 소요 0 ${viewCnt.zero.toLocaleString()}줄 숨김` : ''}</span>
                  <span className="text-[11px] text-slate-400 ml-auto" title="출고 처리는 보기와 상관없이 전체 BOM 기준 · 박스 불출표는 소요 0 · 불출 미대상을 빼고 화면 번호(No) 순서 그대로">보기만 바뀜 — 출고는 전체 · 불출표는 소요 0 빼고</span>
                </div>
              )}
              {/* 제작구분 일괄 — BOM 이 열려 있으면 늘 보인다 (안 고르면 흐리게 · v4.151.0) */}
              {outItems.length > 0 && (
                <div className={`flex items-center gap-2 px-3 py-2 mb-2 rounded-lg border text-xs ${selectedIds.size ? 'bg-indigo-50 border-indigo-200' : 'bg-slate-50/60 border-slate-200'}`} data-out-mtbar>
                  <span className="whitespace-nowrap" style={{ width: 64 }}>{selectedIds.size ? <b className="text-indigo-700">{selectedIds.size}개 선택</b> : <span className="text-slate-400">줄을 체크</span>}</span>
                  <fieldset disabled={!selectedIds.size} className="contents [&_button:disabled]:opacity-40 [&_button:disabled]:cursor-not-allowed [&_input:disabled]:opacity-40">
                  <span className="text-slate-500">→ 제작구분 일괄:</span>
                  <button onClick={()=>{ saveMakeType([...selectedIds],'normal'); setSelectedIds(new Set()) }} className="px-2 py-1 rounded bg-white border border-slate-300 text-slate-700 font-semibold hover:bg-slate-50">전장</button>
                  <button onClick={()=>{ saveMakeType([...selectedIds],'field_stock'); setSelectedIds(new Set()) }} className="px-2 py-1 rounded bg-white border border-teal-200 text-teal-600 font-semibold hover:bg-teal-50">전장(현장재고)</button>
                  <button onClick={()=>{ saveMakeType([...selectedIds],'harness'); setSelectedIds(new Set()) }} className="px-2 py-1 rounded bg-white border border-amber-200 text-amber-600 font-semibold hover:bg-amber-50">하네스자재</button>
                  <button onClick={()=>{ saveMakeType([...selectedIds],'exclude'); setSelectedIds(new Set()) }} className="px-2 py-1 rounded bg-white border border-slate-200 text-slate-500 font-semibold hover:bg-slate-50">불출 미대상</button>
                  <input placeholder="비고 일괄입력 후 Enter" onKeyDown={e=>{ if(e.key==='Enter'){ saveMakeType([...selectedIds], mtOf([...selectedIds][0]), e.target.value); e.target.value=''; } }}
                    className="ml-2 px-2 py-1 border border-slate-200 rounded flex-1 min-w-[120px]" />
                  <button onClick={()=>setSelectedIds(new Set())} className="text-slate-400 hover:text-slate-600">선택해제</button>
                  </fieldset>
                </div>
              )}
              <ResizableTable cols={OUT_COLS} storageKey="outbound_bom_cols2" fill={outItems.length > 0} fillMin={300}
                footer={outItems.length > 0 && (
                  // 비고 · 출고 처리 — 표 바로 아래 한 줄 (노트북에서도 화면 안에, v4.64.0)
                  <div className="flex items-center gap-2">
                    <input value={note} onChange={e=>setNote(e.target.value)} placeholder="출고 비고 (선택)"
                      className="flex-1 px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"/>
                    <button onClick={()=>outMut.mutate({mode:'strict'})}
                      disabled={!!replay||outMut.isPending||Object.values(outQtys).every(q=>!q||Number(q)<=0)}
                      title={replay ? '지난 출고를 불러온 화면 — 출고 처리는 막혀 있습니다' : undefined}
                      className="w-56 py-2 text-xs font-bold rounded-lg bg-rose-600 text-white hover:bg-rose-700 disabled:opacity-40">
                      {outMut.isPending?<span className="inline-flex items-center gap-1.5"><Spin />처리 중...</span>:replay?'📤 출고 처리 (막힘)':'📤 출고 처리'}
                    </button>
                  </div>
                )}>
                {() => (
                  <tbody>
                    {outItems.length===0
                      ? (!selProject
                          ? <EmptyRow cols={OUT_COLS.length} icon="👆" title="프로젝트를 고르세요" desc="프로젝트를 고르면 BOM 이 자동으로 불러와집니다." />
                          : bomItems.length
                            ? <EmptyRow cols={OUT_COLS.length} icon="🔎" title="이 보기 · 검색에 맞는 줄이 없습니다" desc="검색어나 보기 조건을 풀어 보세요." />
                            : <EmptyRow cols={OUT_COLS.length} icon="🧬" title="BOM 데이터가 없습니다" desc="이 프로젝트의 BOM 이 등록돼 있지 않습니다. 기초자료 › BOM 에서 확인하세요." />)
                      : outItems.map((item,idx)=>{
                        const mt = mtOf(item.item_id)
                        const dim = mt !== 'normal'
                        return (
                        <tr key={item.item_id}
                          onMouseDown={e => rowSel.start(item.item_id, e, selectedIds.has(item.item_id))}
                          onMouseEnter={e => rowSel.over(item.item_id, e)}
                          className={`border-b border-slate-100 select-none cursor-pointer ${dim?'bg-slate-50':''} ${selectedIds.has(item.item_id)?'bg-indigo-50/50':''}`}>
                          <td className="px-2 py-2 text-center">
                            <input type="checkbox" checked={selectedIds.has(item.item_id)} readOnly
                              className="pointer-events-none" />
                          </td>
                          <td className="px-2 py-2 text-center text-slate-400" title="박스 불출표 번호">{sheetNo.get(item.item_id) || '—'}</td>
                          <td className="px-2 py-2">
                            {(() => { const pend = locPend[item.item_id]; const isAudit = item.locSrc === 'audit'; return (<>
                            <input defaultValue={pend ?? (item.location||'')} placeholder="위치"
                              key={`loc-${item.item_id}-${item.location||''}-${pend ?? ''}`}
                              title={pend != null ? '저장 안 됨 (인터넷 불안정) — 칸을 눌렀다 나오면 다시 저장 · 연결되면 저절로' : isAudit ? '품목 위치는 비어 있고, 실사 때 이 칸에서 셌습니다 — ✓ 를 누르면 품목 위치로 저장' : ''}
                              onBlur={e=>{ const v = e.target.value.trim(); if (pend != null ? true : (isAudit ? v !== item.location : v !== (item.location||''))) saveLocation(item.item_id, e.target.value) }}
                              className={`w-14 px-1 py-1 text-xs font-mono font-bold border rounded focus:outline-none focus:ring-1 focus:ring-indigo-500 ${pend != null ? 'border-rose-300 bg-rose-50 text-rose-700' : isAudit ? 'border-amber-300 bg-amber-50 text-amber-700' : 'border-slate-200 text-slate-700'}`} data-out-loc={item.item_id}/>
                            {pend != null && <button onClick={e=>{ e.stopPropagation(); saveLocation(item.item_id, pend) }} onMouseDown={e=>e.stopPropagation()} data-out-loc-retry
                              className="block mt-0.5 text-[10px] font-bold text-rose-600 hover:underline">저장 안 됨 ↻</button>}
                            {isAudit && pend == null && <button onClick={e=>{ e.stopPropagation(); saveLocation(item.item_id, item.location) }} onMouseDown={e=>e.stopPropagation()} data-out-loc-adopt
                              title="실사 때 센 칸을 품목 위치로 저장" className="block mt-0.5 text-[10px] font-bold text-amber-700 hover:underline">실사 칸 ✓ 저장</button>}
                            </>) })()}
                          </td>
                          <td className={`px-2 py-1.5 font-semibold overflow-hidden ${dim?'text-slate-400':'text-slate-800'}`} title={`${item.std_code} · ${item.name}${item.cat ? ` · ${item.cat}` : ''}`}>
                            <div className="flex items-center gap-1.5 min-w-0"><span className="font-mono text-xs text-indigo-600 truncate">{item.std_code}</span>{item.cat && <span className="shrink-0 px-1 rounded bg-slate-100 text-[10px] font-semibold text-slate-500">{item.cat}</span>}</div>
                            <div className="truncate">{item.name}</div>
                            {(() => {
                              // 로트 관리 품목 — 이 수량이면 어느 로트에서 몇 개 (선입선출 · DB 가 빼는 순서 그대로)
                              const l = lotOf(item)
                              if (!l || l.wait) return null
                              const lots = lotMeta.lots[item.item_id] || []
                              const show = l.use.length || l.done || l.lack > 0 ? l.use : lots.slice(0, 1).map(x => ({ serial_no: x.serial_no, qty: 0, left: Number(x.qty_left) || 0, expired: x.expired }))
                              const bad = show.some(u => u.expired)
                              return (
                                <div className="flex items-center gap-1 mt-0.5 flex-wrap font-normal" data-out-lot={item.std_code}
                                  title={lots.map(x => `${x.serial_no} · 남은 ${x.qty_left}${x.in_date ? ` · 입고 ${x.in_date}` : ''}${x.expire_date ? ` · ${x.expire_date}까지` : ''}`).join('\n') || '남은 로트 없음'}>
                                  <span className={`px-1 py-0.5 rounded text-[10px] font-bold text-white ${l.done ? 'bg-emerald-600' : bad ? 'bg-rose-600' : 'bg-indigo-600'}`}>{l.done ? '나간 로트' : bad ? '로트 · 기한초과' : '로트'}</span>
                                  {show.map((u, i) => (
                                    <span key={i} className="text-[11px] font-bold text-slate-600 font-mono">{u.serial_no || '(번호 없음)'}{u.qty > 0 ? <span className="text-indigo-600"> ×{u.qty}</span> : null}{!l.done && u.left != null ? <span className="text-[10px] font-normal text-slate-400"> 잔 {u.left}</span> : null}</span>
                                  ))}
                                  {l.done && !l.use.length && !l.lack && <span className="text-[10px] text-slate-400">기록 없음</span>}
                                  {l.lack > 0 && <span className="px-1 rounded bg-rose-50 text-rose-600 text-[10px] font-bold" data-out-lot-lack title="로트 관리에 남은 로트가 모자랍니다 — 품질 › 로트 관리에서 등록하세요">로트 없음 {l.lack}</span>}
                                  {!l.done && !l.lack && !lots.length && <span className="text-[10px] font-bold text-rose-600">남은 로트 없음</span>}
                                  {!l.done && lots.length > show.length && <span className="text-[10px] text-slate-400">외 {lots.length - show.length}로트</span>}
                                </div>
                              )
                            })()}
                          </td>
                          <td className="px-2 py-1.5 overflow-hidden">
                            <div className={`truncate text-[11px] ${dim?'text-slate-400':'text-slate-500'}`} title={item.maker}>{item.maker||'—'}</div>
                            <div className="font-mono text-xs text-violet-600 truncate" title={item.makerPn}>{item.makerPn||'—'}</div>
                            {(() => { const a = altFor(item); return a && <div className="text-[10.5px] text-emerald-700 truncate" title={a.title} data-alt-mfr>대체 {a.short}</div> })()}</td>
                          <td className="px-2 py-2 text-right text-slate-600 whitespace-nowrap">{item.bom_qty} <span className="text-[10.5px] text-slate-400">{item.unit}</span></td>
                          <td className="px-2 py-2">
                            <input type="number" min={0} step="0.01" disabled={mt!=='normal'}
                              value={mt==='normal' ? (outQtys[item.item_id]??'') : ''}
                              onChange={e=>setOutQtys(prev=>({...prev,[item.item_id]:e.target.value}))}
                              className="w-16 px-1.5 py-1 text-xs border border-slate-200 rounded text-right focus:outline-none focus:ring-1 focus:ring-indigo-500 disabled:bg-slate-100"/>
                            {mt==='normal' && (() => {
                              const { out, short: sh } = labelTarget(item) ? shortOf(item) : { out: 0, short: 0 }
                              if (!stockReady && !(sh > 0)) return null
                              return <div data-out-stock title={sh > 0 ? '부족 = BOM/대 × 출고 대수 − 출고수량 (재고는 안 봄)' : '전산 재고 (참고)'}
                                className={`text-[10.5px] mt-0.5 whitespace-nowrap ${sh > 0 ? (out > 0 ? 'text-amber-600 font-bold' : 'text-rose-600 font-bold') : 'text-slate-400'}`}>
                                {stockReady ? `재고 ${(Number(stockMeta[item.item_id]) || 0).toLocaleString('ko-KR')}` : ''}{sh > 0 ? `${stockReady ? '·' : ''}부족 ${Math.round(sh * 100) / 100}` : ''}</div>
                            })()}
                          </td>
                          <td className="px-2 py-2">
                            <select value={mt} onChange={e=>saveMakeType([item.item_id], e.target.value)}
                              className={`w-full text-xs border border-slate-200 rounded px-1 py-1 ${MT_COLOR[mt]}`}>
                              <option value="normal">전장</option>
                              <option value="field_stock">전장(현장재고)</option>
                              <option value="harness">하네스자재</option>
                              <option value="exclude">불출 미대상</option>
                            </select>
                          </td>
                          <td className="px-2 py-2">
                            {mt === 'normal' && String(item.location||'').trim() !== '라벨' ? (() => {
                              const lm = labelModeOf(item)
                              const pq = packQtyOf(item)
                              const q = Number(outQtys[item.item_id]||0)
                              return (
                                <div className="flex flex-wrap items-center gap-1 whitespace-nowrap">
                                  <div className="inline-flex rounded border border-slate-200 overflow-hidden">
                                    {[['sum','합산','bg-teal-600'],['each','개별','bg-amber-500'],['none','미출력','bg-slate-400']].map(([m2,l2,bg])=>(
                                      <button key={m2} onClick={()=>saveLabelMode(item.item_id, m2)}
                                        className={`px-1.5 py-0.5 text-[10px] font-bold ${lm===m2 ? `${bg} text-white` : 'text-slate-400 hover:text-slate-600'}`}>{l2}</button>
                                    ))}
                                  </div>
                                  {lm==='each' && (
                                    <input type="number" value={pq ?? ''} placeholder="원포장"
                                      onChange={e=>setPackOv(v=>({...v,[item.item_id]: e.target.value === '' ? null : Number(e.target.value)}))}
                                      onBlur={e=>saveLabelMode(item.item_id, 'each', e.target.value)}
                                      title="원포장 수량 (100개입이면 100). 입력 후 칸 밖을 클릭하면 저장됩니다"
                                      className={`w-14 px-1 py-0.5 text-[10px] text-right border rounded ${Number(pq)>0?'border-slate-200':'border-amber-400 bg-amber-50'}`}/>
                                  )}
                                  {lm==='each' && Number(pq)>0 && q>0 && (
                                    <span className="text-[10px] text-amber-600 font-bold">{Math.min(50,Math.ceil(q/Number(pq)))}장</span>
                                  )}
                                </div>
                              )
                            })() : <span className="text-slate-300 text-[10px]">—</span>}
                          </td>
                          <td className="px-2 py-2">
                            <input defaultValue={noteOf(item.item_id)} title={noteOf(item.item_id)} placeholder="비고"
                              onBlur={e=>{ if(e.target.value!==noteOf(item.item_id)) saveMakeType([item.item_id], mt, e.target.value) }}
                              className="w-full px-1.5 py-1 text-xs border border-slate-200 rounded focus:outline-none focus:ring-1 focus:ring-indigo-500"/>
                          </td>
                        </tr>
                      )})
                    }
                  </tbody>
                )}
              </ResizableTable>
            </div>
          )}
          {!selCustomer&&(
            <EmptyState icon="📤" title="고객사를 고르세요" desc="위에서 고객사를 고르면 프로젝트 · BOM 을 불러옵니다." className="py-16" />
          )}
        </div>
      )}

    </div>
  )
}


// 라벨 출력 전 확인 모달 — 몇 장 나가는지 보고 나서 출력한다 (오출력 방지)
function LabelConfirmModal({ data, onCancel, onPrint }) {
  // 프린터가 중간에 걸리면 처음부터 다시 뽑아야 했다.
  //   몇 번째부터 몇 번째까지만 골라 뽑을 수 있게 한다.
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const total = data.labelCount
  const a = Math.max(1, Number(from) || 1)
  const b = Math.min(total, Number(to) || total)
  const partial = (from !== '' || to !== '') && (a > 1 || b < total)
  const cnt = Math.max(0, b - a + 1)

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-md p-5 max-h-[88vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
        <h3 className="text-base font-bold text-slate-800 mb-3">{data.title || '🏷 라벨 출력'}</h3>
        {data.note && <p className="text-[11px] text-slate-400 -mt-2 mb-3">{data.note}</p>}
        <div className="space-y-2 text-sm">
          <div className="flex justify-between"><span className="text-slate-500">품목</span><span className="font-bold">{data.itemCount}건</span></div>
          <div className="flex justify-between items-center">
            <span className="text-slate-500">출력 매수</span>
            <span className="text-xl font-bold text-teal-600">{data.labelCount}장</span>
          </div>
          {data.eachCount > 0 && (
            <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-xs">
              <p className="font-bold text-amber-700 mb-1">개별 출력 {data.eachCount}장 포함</p>
              {data.eachItems.map(it => (
                <div key={it.code} className="flex justify-between text-amber-700">
                  <span className="font-mono">{it.code}</span>
                  <span>{it.qty} / {it.pack}개입 → <b>{it.n}장</b></span>
                </div>
              ))}
            </div>
          )}
          {data.skipped > 0 && (
            <p className="text-xs text-slate-400">제외 {data.skipped}건</p>
          )}

          <div className="pt-3 border-t border-slate-100">
            <div className="flex items-center gap-2">
              <span className="text-xs text-slate-500 flex-shrink-0">범위</span>
              <input type="number" min="1" max={total} value={from}
                onChange={e => setFrom(e.target.value)} placeholder="1"
                className="w-16 px-2 py-1.5 text-sm text-center border border-slate-200 rounded-lg" />
              <span className="text-slate-300">~</span>
              <input type="number" min="1" max={total} value={to}
                onChange={e => setTo(e.target.value)} placeholder={String(total)}
                className="w-16 px-2 py-1.5 text-sm text-center border border-slate-200 rounded-lg" />
              {partial && (
                <button onClick={() => { setFrom(''); setTo('') }}
                  className="text-xs text-slate-400 px-1">전체</button>
              )}
            </div>
            <p className={`text-[11px] mt-1.5 ${cnt <= 0 ? 'text-rose-500' : 'text-slate-400'}`}>
              {cnt <= 0
                ? `범위를 벗어났습니다 (1 ~ ${total})`
                : partial
                  ? `${a}번째부터 ${b}번째까지 ${cnt}장을 뽑습니다`
                  : '비워두면 전체를 뽑습니다 · 중간에 걸렸을 때 이어서 뽑을 수 있습니다'}
            </p>

            {/* 몇 번이 무엇인지 알아야 범위를 고를 수 있다 */}
            <div className="mt-2 max-h-40 overflow-y-auto rounded-lg border border-slate-100 divide-y divide-slate-50">
              {data.labels.map((l, i) => {
                const n = i + 1
                const on = n >= a && n <= b
                return (
                  <div key={i}
                    className={`px-2.5 py-1.5 flex items-center gap-2 text-[11px] ${
                      on ? '' : 'opacity-35'}`}>
                    <span className="w-6 text-right font-bold text-slate-400">{n}</span>
                    <span className={`font-mono flex-1 truncate ${l.head ? 'font-bold text-indigo-600' : 'text-slate-700'}`}>{l.std_code}</span>
                    {l.part && <span className="text-amber-600">{l.part}</span>}
                    {l.short && <span className="text-rose-600 font-bold">{l.labelQty}</span>}
                    <span className="text-slate-400">{l.location || '-'}</span>
                  </div>
                )
              })}
            </div>
          </div>
        </div>
        <div className="flex gap-2 mt-5">
          <button onClick={onCancel} className="flex-1 py-2.5 text-sm font-semibold rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50">취소</button>
          <button onClick={() => onPrint(partial ? { a, b } : null)}
            disabled={cnt <= 0}
            className="flex-1 py-2.5 text-sm font-bold rounded-lg bg-teal-600 text-white hover:bg-teal-700 disabled:opacity-40">
            {partial ? `${cnt}장 출력` : '출력'}
          </button>
        </div>
      </div>
    </div>
  )
}
