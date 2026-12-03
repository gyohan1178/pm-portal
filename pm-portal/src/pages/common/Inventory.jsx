import { refreshProcurement } from '../../lib/refresh'
import PageHead from '../../components/PageHead'
import { KpiCard, KpiRow } from '../../components/ui/Kpi'
import { EmptyRow, ErrorRow } from '../../components/ui/EmptyState'
import { BTN } from '../../lib/uiText'
import ItemLink from '../../components/ItemLink'
import { useState, useMemo, useCallback, useEffect } from 'react'
import { useVisibleRows, MoreRows } from '../../hooks/useVisibleRows'
import { PROC_CATS, catOf, todayISO, kstYmd } from '../../lib/utils'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useRowSelect } from '../../hooks/useRowSelect'
import { supabase } from '../../lib/supabase'
import QrScanner from '../../components/QrScanner'
import StockPaste from '../../components/StockPaste'
import InventoryInsight from '../../components/InventoryInsight'
import PoCart from './PoCart'
import AuditApplyModal from '../../components/AuditApplyModal'
import AuxLocs from '../../components/AuxLocs'
import { fetchAllAux, locWithAux } from '../../lib/cellAux'
import { fetchAll } from '../../lib/paginate'
import { sameMap, repOf, membersByRep } from '../../lib/sameItem'
import { useNavigate } from 'react-router-dom'
import { ResizableTable } from '../../components/ResizableTable'

const catBadge = c => PROC_CATS.has(c) ? 'bg-violet-50 text-violet-700' : (c==='기타'||c==='-' ? 'bg-slate-100 text-slate-500' : 'bg-blue-50 text-blue-600')
import { toast, toastError, toastSuccess } from '../../lib/toast'
import { logActivity } from '../../lib/activityLog'
import { useCanEdit } from '../../hooks/useProfile'
import { useCompact } from '../../hooks/useCompact'
import { useUndo } from '../../components/UndoBar'
import { SkeletonRows } from '../../components/ux/Skeleton'
import { useConfirm } from '../../components/ux/ConfirmDialog'
import { useUndoSnack } from '../../components/ux/UndoSnack'
import InfoTip from '../../components/ux/InfoTip'
import Spin from '../../components/ux/Spin'
import { Stepper, ProgressBar } from '../../components/ux/Stepper'
import { useRemember } from '../../hooks/useRemember'

const EMPTY_AUX = new Map()

async function fetchInventory() {
  // 전체 페이징 (1000행 제한 회피) — 첫 쪽 뒤 여러 쪽을 동시에 (v4.276.0 · 예전엔 한 쪽씩 차례로 3초대)
  //   순서가 흔들리면 쪽이 겹치거나 빠지므로 item_id(재고 줄마다 하나)로 끝까지 고정한다
  return fetchAll(() => supabase
    .from('inventory')
    .select('*, items(std_code,name,type,js_code,unit,safety_stock,lt_weeks,manufacturer,manufacturer_code,purchase_price,dept,stock_managed,customer_item_codes(customer_code,customers(name,code)))')
    .order('updated_at', { ascending: false }).order('item_id'))
}
// 검색은 화면에서 거른다 — 예전엔 검색할 때마다 재고 전체(수천 행)를 다시 받아 왔다.
//   같은품목 묶음 품번(대표가 아닌 것)은 재고 · 위치가 대표 품번 줄에 모여 있다 (v4.131.0)
//     → 빈 줄(재고 0 · 위치 없음)은 숨기고, 그 품번으로 찾으면 대표 줄이 나온다
function filterInventory(all, search, same) {
  const mem = same || new Map()
  const reps = membersByRep(mem)
  const base = mem.size ? all.filter(r => !(mem.has(r.item_id) && !Number(r.qty) && !r.location)) : all
  if (!search) return base
  const s = search.toLowerCase()
  return base.filter(r=>{
    const csCodes=(r.items?.customer_item_codes||[]).map(c=>c.customer_code?.toLowerCase()).join(' ')
    const memCodes=(reps.get(r.item_id)||[]).map(x=>String(x.code||'').toLowerCase()).join(' ')
    return r.items?.std_code?.toLowerCase().includes(s)||r.items?.name?.toLowerCase().includes(s)
      ||r.items?.manufacturer?.toLowerCase().includes(s)||r.items?.manufacturer_code?.toLowerCase().includes(s)||csCodes.includes(s)
      ||memCodes.includes(s)
  })
}

// v4.260.0 — 머리글을 누르면 정렬 (숫자는 큰 것부터) · 노트북(1366)에 다 들어오게 두 값을 한 칸에 두 줄로
const COLS = [
  {key:'std_code', label:'기준코드', defaultWidth:194, sub:[{key:'name',label:'품명'}]},
  {key:'manufacturer', label:'제조사', defaultWidth:150, sub:[{key:'manufacturer_code',label:'품번'}]},
  {key:'type', label:'구분', defaultWidth:92, sub:[{key:'unit',label:'단위'}]},
  {key:'qty', label:'현재고', defaultWidth:80},
  {key:'location', label:'보관위치', defaultWidth:110},
  {key:'value', label:'재고금액', defaultWidth:132, sub:[{key:'purchase_price',label:'매입가'}]},
  {key:'status', label:'상태', defaultWidth:96, sub:[{key:'safety_stock',label:'안전'}]},
  {key:'stock_managed', label:'재고관리', defaultWidth:80},
  {key:'cs_codes', label:'고객사 코드', defaultWidth:92},
]
const NUM_SORT = new Set(['qty', 'value', 'purchase_price', 'safety_stock'])
// 정렬 값 — 재고금액은 화면에 보이는 값(현재고 × 매입가)
const SORT_GET = {
  std_code: r => r.items?.std_code, name: r => r.items?.name, manufacturer: r => r.items?.manufacturer, manufacturer_code: r => r.items?.manufacturer_code,
  type: r => catOf(r.items), unit: r => r.items?.unit, qty: r => Number(r.qty) || 0, location: r => r.location,
  value: r => (Number(r.qty) || 0) * (Number(r.items?.purchase_price) || 0), purchase_price: r => Number(r.items?.purchase_price) || 0,
  safety_stock: r => Number(r.items?.safety_stock) || 0, status: r => r.qty === 0 ? 0 : r.qty < (r.items?.safety_stock || 0) && r.items?.safety_stock > 0 ? 1 : 2,
  stock_managed: r => (r.items?.stock_managed ?? true) ? 1 : 0, cs_codes: r => (r.items?.customer_item_codes || []).map(c => c.customer_code).join(' '),
}

// 내가 본 수량 그대로일 때만 덮어쓰기 (v4.288.0) — 읽고 → 확인 창 → 덮어쓰는 사이 입고 · 출고 · 다른 사람 수정이 들어오면
//   그 움직임이 조용히 사라지던 것. 조건이 안 맞으면 바뀐 줄이 0 이라 화면이 알려 준다
const sameQty = (q, seen) => (seen === null ? q.is('qty', null) : q.eq('qty', seen))

export default function Inventory() {
  const [search, setSearch] = useState('')
  const [typeFilter, setTypeFilter] = useRemember('inv.type', '전체', (v) => typeof v === 'string')   // 보던 조건 기억 (v4.191.0)
  const [brandFilter, setBrandFilter] = useRemember('inv.brand', '전체', (v) => typeof v === 'string')
  const [appliedSearch, setAppliedSearch] = useState('')
  const [scanOpen, setScanOpen] = useState(false)
  const [pasteOpen, setPasteOpen] = useState(false)
  const [auditOpen, setAuditOpen] = useState(false)   // QR 칸 실사 → 재고 반영
  // 반영 안 된 칸 실사 건수 (숫자만 받는다)
  const { data: pendingAudit = 0 } = useQuery({
    queryKey: ['pendingAuditCount'],
    staleTime: 60 * 1000,
    queryFn: async () => {
      const { count, error } = await supabase.from('pm_stock_audit')
        .select('id', { count: 'exact', head: true }).eq('applied', false)
      if (error) throw error
      return count || 0
    },
  })
  const navTo = useNavigate()
  const [showNeg, setShowNeg] = useState(false)
  const [kpiF, setKpiF] = useState(null)   // 지표 눌러 거르기 — 'zero' | 'low' (v4.167.0)
  const [hideExcluded, setHideExcluded] = useState(true)   // 재고관리 제외 품목 숨김(기본)
  const [checked, setChecked] = useState({})
  const [pick, setPick] = useState({})            // 재고관리 일괄 변경용 선택 { 재고줄 id: true } — 음수 정리의 checked 와 따로 (v4.263.0)
  // 행을 눌러 고르고 끌어서 여러 줄을 한 번에
  const rowSel = useRowSelect(setChecked)
  const [showAudit, setShowAudit] = useState(false)
  const [auditRows, setAuditRows] = useState([])
  const [auditProg, setAuditProg] = useState(null)   // 실사 반영 진행 { done, total } — 화면 표시만 (v4.104.0)
  const qc = useQueryClient()
  const snack = useUndoSnack(8000)
  const [ask, confirmEl] = useConfirm()   // 브라우저 기본 확인 창 대신 포털 확인 창 (v4.104.0)

  // 되돌리기 (v4.58.0) — 직접 고친 재고를 고치기 전 수량으로
  const { remember, bar: undoBar } = useUndo()
  // backs: [{ id, code, from, to }] — 지금 수량이 내가 바꾼 값(to)과 다르면 (그사이 입고 · 출고) 한 번 묻는다
  async function undoQty(backs, label) {
    const ids = backs.map(b => b.id)
    const { data: cur, error: e0 } = await supabase.from('inventory').select('id,qty').in('id', ids)
    if (e0) throw e0
    const now = new Map((cur || []).map(r => [r.id, Number(r.qty) || 0]))
    const raw = new Map((cur || []).map(r => [r.id, r.qty ?? null]))
    const moved = backs.filter(b => now.has(b.id) && now.get(b.id) !== Number(b.to))
    if (moved.length && !(await ask({ title: '그사이 재고가 바뀐 품목이 있습니다 — 그래도 고치기 전 수량으로 덮어쓸까요?',
      desc: '고친 뒤에 입고 · 출고가 있었습니다. 덮어쓰면 그 사이 움직인 수량이 재고에서 사라집니다.',
      items: moved.slice(0, 5).map(b => `${b.code} · 고친 값 ${b.to} → 지금 ${now.get(b.id)} · 되돌리면 ${b.from}`), more: Math.max(0, moved.length - 5),
      okText: '그래도 덮어쓰기', cancelText: '그만두기', danger: true }))) throw new Error('취소했습니다')
    const missed = []
    for (const b of backs) {
      // 확인 창을 보는 사이 또 바뀌었으면 그 줄은 건너뛴다 (v4.288.0)
      const { data: upd, error } = await sameQty(supabase.from('inventory').update({ qty: b.from, updated_at: new Date().toISOString() }).eq('id', b.id), raw.get(b.id) ?? null).select('id')
      if (error) throw error
      if (!upd?.length) missed.push(b)
    }
    const missedTxt = missed.slice(0, 5).map(b => b.code).join(', ') + (missed.length > 5 ? ` 외 ${missed.length - 5}건` : '')
    if (missed.length === backs.length) throw new Error(`그사이 또 바뀌어 되돌리지 않았습니다 — ${missedTxt}`)
    if (missed.length) toastError(`그사이 또 바뀌어 되돌리지 않은 품목: ${missedTxt}`)
    const done = backs.filter(b => !missed.includes(b))   // 실제로 되돌린 줄만 기록 · 알림
    logActivity('update', 'inventory', done.length === 1 ? done[0].code : `${done.length}건`,
      `재고 수정 되돌리기 (${label}) ` + done.slice(0, 12).map(b => `${b.code} ${b.to}→${b.from}`).join(', '))
    return `되돌렸습니다 — ${done.length === 1 ? `${done[0].code} 재고 ${done[0].from}` : `${done.length}건`}`
  }
  const afterUndoQty = () => { setChecked({}); refreshProcurement(qc) }

  const zeroMut = useMutation({
    mutationFn: async (ids) => {
      // 선택된 음수재고 inventory 행을 0으로 — 되돌리기용으로 바꾸기 전 수량을 떠 둔다
      const { data: cur, error: e0 } = await supabase.from('inventory').select('id,qty,item_id').in('id', ids)
      if (e0) throw e0
      const byId = new Map((allRows || []).map(r => [r.id, r]))
      const backs = []
      let skipped = 0
      for (const r of cur || []) {
        // 지금도 음수일 때만 0 으로 — 그사이 입고로 양수가 됐으면 건드리지 않는다 (v4.288.0)
        const { data: upd, error } = await supabase.from('inventory').update({ qty: 0 }).eq('id', r.id).lt('qty', 0).select('id,qty')
        if (error) throw error
        if (!upd?.length) { skipped++; continue }
        backs.push({ id: r.id, code: byId.get(r.id)?.items?.std_code || r.item_id, from: Number(r.qty) || 0, to: 0 })
      }
      if (skipped) toastError(`그사이 음수가 아니게 된 ${skipped}건은 그대로 두었습니다`)
      return backs
    },
    onSuccess: (backs) => {
      setChecked({}); qc.invalidateQueries(['inventory'])
      if (backs?.length) remember(`음수 재고 ${backs.length}건 → 0`, () => undoQty(backs, '음수 → 0'), { after: afterUndoQty })
    },
    onError: (e) => toastError('변경 오류: ' + e.message),
  })

  // 재고현황에서 바로 재고 수정 (2026-10-14) — 칸을 눌러 숫자를 고치고 Enter
  //   실사와 같은 방식: inventory 수량을 덮어쓰고, 누가 얼마를 얼마로 바꿨는지 작업 기록에 남긴다.
  //   ⚠ 화면을 연 사이 입고 · 출고로 DB 수량이 바뀌었으면 덮어쓰기 전에 한 번 묻는다.
  const canEdit = useCanEdit()
  const compact = useCompact()
  const qtyMut = useMutation({
    mutationFn: async ({ row, qty }) => {
      // 음수 재고는 받지 않는다 (v4.57.0) — 출고 기록이 빠졌으면 출고 화면에서 바로잡는다
      if (!(Number(qty) >= 0)) throw new Error('재고는 0 이상으로 적어 주세요')
      const sm = await sameMap()
      if (sm.has(row.item_id)) throw new Error(`같은품목 묶음 품번입니다 — 재고는 대표 품번 ${sm.get(row.item_id).repCode} 에서 고쳐 주세요`)
      const { data: cur, error: e1 } = await supabase.from('inventory').select('qty').eq('id', row.id).maybeSingle()
      if (e1) throw e1
      const dbQty = Number(cur?.qty) || 0
      const seenQty = cur?.qty ?? null   // 덮어쓸 때 이 값 그대로일 때만 (아래 sameQty)
      if (dbQty !== (Number(row.qty) || 0) &&
          !(await ask({ title: `${row.items?.std_code} 재고가 그사이 바뀌었습니다 — 그래도 ${qty} 로 덮어쓸까요?`,
            desc: `화면을 연 뒤 입고 · 출고로 ${row.qty} → ${dbQty} 가 되었습니다. 덮어쓰면 그 움직임이 재고에서 사라집니다.`,
            items: [`${row.items?.std_code} · ${row.items?.name || ''} · 지금 ${dbQty} → ${qty}`],
            okText: `${qty} 로 덮어쓰기`, cancelText: '그만두기', danger: true }))) return null
      const { data: upd, error } = await sameQty(supabase.from('inventory').update({ qty, updated_at: new Date().toISOString() }).eq('id', row.id), seenQty).select('id')
      if (error) throw error
      if (!upd?.length) throw new Error(`${row.items?.std_code} — 방금 입고 · 출고 · 다른 사람이 재고를 바꿨습니다. 바뀐 수량을 보고 다시 고쳐 주세요`)
      logActivity('update', 'inventory', row.items?.std_code || row.item_id, `재고 수정 (재고현황) ${dbQty} → ${qty}`)
      return { id: row.id, code: row.items?.std_code, from: dbQty, to: Number(qty) }
    },
    onSuccess: (r) => {
      if (!r) return
      toastSuccess(`${r.code} 재고 ${r.from} → ${r.to}`)
      remember(`${r.code} 재고 ${r.from} → ${r.to}`, () => undoQty([r], '재고현황'), { after: afterUndoQty })
      // 재고가 바뀌면 부족자재 · 소요량도 다시 계산되게 (예전엔 재고현황만 갱신했다) (v4.57.0)
      refreshProcurement(qc)
    },
    onError: (e) => toastError('재고 수정 실패: ' + e.message),
  })

  // 보관위치 저장 (v4.201.1) — 위치만 고친다(수량은 그대로) · 같은품목 묶음은 대표 품번 줄에서
  const locMut = useMutation({
    mutationFn: async ({ row, loc }) => {
      const sm = await sameMap()
      if (sm.has(row.item_id)) throw new Error(`같은품목 묶음 품번입니다 — 위치는 대표 품번 ${sm.get(row.item_id).repCode} 에서 넣어 주세요`)
      const v = String(loc || '').trim() || null
      const { error } = await supabase.from('inventory').update({ location: v }).eq('id', row.id)
      if (error) throw error
      logActivity('update', 'inventory', row.items?.std_code || row.item_id, `보관위치 (재고현황) ${row.location || '(없음)'} → ${v || '(비움)'}`)
      return { id: row.id, code: row.items?.std_code, from: row.location || '', to: v }
    },
    onSuccess: (r) => {
      qc.setQueryData(['inventory', 'all'], (prev) => (Array.isArray(prev) ? prev.map((x) => (x.id === r.id ? { ...x, location: r.to } : x)) : prev))
      qc.invalidateQueries({ queryKey: ['outLocMeta'], exact: false })   // 출고 화면 위치 정렬도 바로
      toastSuccess(`${r.code} 보관위치 ${r.to || '(비움)'}`)
    },
    onError: (e) => toastError('위치 저장 실패: ' + e.message),
  })

  const stockMgmtMut = useMutation({
    mutationFn: async ({ itemId, value }) => {
      const { error } = await supabase.from('items').update({ stock_managed: value }).eq('id', itemId)
      if (error) throw error
    },
    onSuccess: () => qc.invalidateQueries(['inventory']),
    onError: (e) => toastError('변경 오류: ' + e.message),
  })

  // 재고 실사 — 엑셀 업로드(기준코드/품번 + 실사수량 + 보관위치) → 현재고·위치 덮어쓰기
  function onAuditFile(e) {
    const f = e.target.files?.[0]; if (!f) return
    const reader = new FileReader()
    reader.onload = async (ev) => {
      const XLSX = await import('xlsx')   // 누를 때만 받는다 (v4.288.0)
      const wb = XLSX.read(ev.target.result, { type: 'binary' })
      const json = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]])
      const rows = json.map(j => {
        const code = j['기준코드'] ?? j['품번'] ?? j['std_code'] ?? j['코드']
        const raw = j['실사수량'] ?? j['실사'] ?? j['수량'] ?? j['재고'] ?? j['qty']
        // 실사수량이 비어있으면 건너뜀(덮어쓰지 않음) — 브랜드별 일부 실사 안전
        if (code == null || raw == null || String(raw).trim() === '') return null
        // 보관위치는 실사양식이 앞쪽에 내보내는 칸이다. 현장에서 고쳐 오면 그 값이 맞다.
        //   비었거나 「(미지정)」이면 건드리지 않는다 — 있던 위치를 지우면 안 된다.
        const locRaw = String(j['보관위치'] ?? j['위치'] ?? j['location'] ?? '').trim()
        const location = !locRaw || locRaw === '(미지정)' ? null : locRaw
        // 「1,200」 처럼 쉼표가 든 값이나 글자가 섞인 값을 0 으로 덮던 문제 — 쉼표 · 공백은 걷어 내고,
        //   그래도 숫자가 아니면 건너뛴다(미리보기에 빨갛게 표시).
        const n = Number(String(raw).replace(/[,\s]/g, ''))
        if (!Number.isFinite(n)) return { std_code: String(code).trim(), qty: null, raw: String(raw), bad: true, location }
        return { std_code: String(code).trim(), qty: n, location }
      }).filter(Boolean)
      setAuditRows(rows); setShowAudit(true)
    }
    reader.readAsBinaryString(f)
    e.target.value = ''
  }
  const auditMut = useMutation({
    mutationFn: async (allAudit) => {
      const bad = allAudit.filter(r => r.bad)
      const rows = allAudit.filter(r => !r.bad)
      const codes = [...new Set(rows.map(r => r.std_code))]
      // item id 매핑 (청크 조회)
      const idMap = {}
      for (let i = 0; i < codes.length; i += 300) {
        const { data: its, error } = await supabase.from('items').select('id,std_code').in('std_code', codes.slice(i, i + 300))
        if (error) throw error
        ;(its || []).forEach(it => { idMap[it.std_code] = it.id })
      }
      // item_id별 최종 값 (중복 std_code는 마지막 줄이 이긴다) + 미매칭 수집
      const byId = {}; const skipped = []
      // 같은품목 묶음 품번은 대표 품번 한 줄로 더한다 — 재고가 대표에 있다 (v4.131.0)
      const sm = await sameMap()
      const grpSeen = new Set(), repSet = membersByRep(sm)
      for (const r of rows) {
        const itemId = idMap[r.std_code]
        if (!itemId) { skipped.push(r.std_code); continue }
        const rep = repOf(sm, itemId)
        const inGroup = sm.has(itemId) || repSet.has(itemId)
        if (inGroup && grpSeen.has(rep)) {
          byId[rep] = { ...byId[rep], qty: (Number(byId[rep].qty) || 0) + (Number(r.qty) || 0), location: byId[rep].location ?? r.location ?? null }
        } else {
          byId[rep] = inGroup ? { ...r } : r
          if (inGroup) grpSeen.add(rep)
        }
      }
      const payload = Object.entries(byId).map(([item_id, r]) => ({
        item_id, qty: r.qty, fileLoc: r.location ?? null,
      }))

      // upsert 는 빠뜨린 컬럼을 null 로 덮어써 위치가 지워진다.
      //   기존 위치를 미리 읽어 함께 넣으면, 한 번에 보내면서도 위치가 남는다.
      //   (한 줄씩 update 하면 2,000 건에 2,000 번 오간다)
      const ids = payload.map(p => p.item_id)
      const locMap = new Map()
      const qtyMap = new Map()   // 바뀌기 전 수량 — 작업 기록에 남긴다
      for (let i = 0; i < ids.length; i += 300) {
        // ⚠ 읽기 실패를 넘기면 위치가 전부 비어 덮어써진다. 실패하면 멈춘다.
        const { data, error } = await supabase.from('inventory')
          .select('item_id,location,qty').in('item_id', ids.slice(i, i + 300))
        if (error) throw error
        ;(data || []).forEach(r => { locMap.set(r.item_id, r.location ?? null); qtyMap.set(r.item_id, Number(r.qty) || 0) })
      }
      //   파일에 위치가 적혀 있으면 그 값으로 바꾸고, 비어 있으면 있던 위치를 지킨다.
      let locChanged = 0
      const merged = payload.map(p => {
        const dbLoc = locMap.has(p.item_id) ? locMap.get(p.item_id) : null
        const location = p.fileLoc != null ? p.fileLoc : dbLoc
        if (p.fileLoc != null && p.fileLoc !== dbLoc) locChanged += 1
        return { item_id: p.item_id, qty: p.qty, location }
      })

      let applied = 0
      setAuditProg({ done: 0, total: merged.length })
      for (let i = 0; i < merged.length; i += 500) {
        const chunk = merged.slice(i, i + 500)
        const { error } = await supabase.from('inventory').upsert(chunk, { onConflict: 'item_id' })
        if (error) throw error
        applied += chunk.length
        setAuditProg({ done: applied, total: merged.length })
      }
      // 조정 이력 — 누가 언제 얼마를 얼마로 바꿨는지 작업 기록에 남긴다
      const codeOf = {}; Object.entries(idMap).forEach(([c, id]) => { codeOf[id] = c })
      for (const [id, v] of sm) if (v.repCode) codeOf[v.rep] = v.repCode
      const changed = merged.filter(m => (qtyMap.get(m.item_id) ?? 0) !== m.qty)
      logActivity('update', 'inventory', `실사 ${applied}건`,
        `재고 실사 반영 ${applied}건 · 수량 변동 ${changed.length}건` +
        (changed.length ? ': ' + changed.slice(0, 12).map(m => `${codeOf[m.item_id] || m.item_id} ${qtyMap.get(m.item_id) ?? 0}→${m.qty}`).join(', ') + (changed.length > 12 ? ' 외' : '') : ''))
      return { applied, skipped, locChanged, bad: bad.length, changed: changed.length }
    },
    onSuccess: ({ applied, skipped, locChanged, bad, changed }) => {
      qc.invalidateQueries(['inventory'])
      toastSuccess(`실사 반영 완료: ${applied}건 (수량 변동 ${changed}건)`
        + (locChanged ? ` · 위치 ${locChanged}건 변경` : '')
        + (skipped.length ? ` · 미매칭 ${skipped.length}건 제외` : '')
        + (bad ? ` · 숫자 아님 ${bad}건 제외` : ''))
      setShowAudit(false); setAuditRows([])
    },
    onError: (e) => toastError('실사 반영 실패: ' + e.message),
    onSettled: () => setAuditProg(null),
  })

  const { data: invAll, isLoading, error, refetch } = useQuery({
    queryKey:['inventory','all'], queryFn:()=>fetchInventory(),
  })
  const [cartOpen, setCartOpen] = useState(false)
  const { data: same } = useQuery({ queryKey: ['sameItem'], queryFn: () => sameMap(), staleTime: 5 * 60 * 1000 })
  const sameReps = useMemo(() => membersByRep(same), [same])
  const allRows = useMemo(() => filterInventory(invAll || [], appliedSearch, same), [invAll, appliedSearch, same])
  // 보조 칸(넘쳐 보관) — 보관위치 옆에 · 엑셀에도 (v4.79.0)
  const { data: auxAll = EMPTY_AUX } = useQuery({ queryKey: ['cellAuxAll'], queryFn: fetchAllAux, staleTime: 60 * 1000 })

  const baseRows = useMemo(() => (typeFilter==='전체' ? allRows : allRows.filter(r=>r.items?.type===typeFilter))
    .filter(r => hideExcluded ? (r.items?.stock_managed !== false) : true), [allRows, typeFilter, hideExcluded])
  const brandCounts = {}; baseRows.forEach(r=>{ const b=r.items?.manufacturer; if(b) brandCounts[b]=(brandCounts[b]||0)+1 })
  const brands = Object.keys(brandCounts).sort()
  const condRows = useMemo(() => brandFilter==='전체' ? baseRows : baseRows.filter(r => (r.items?.manufacturer||'') === brandFilter), [baseRows, brandFilter])
  const isZero = r => r.qty===0
  const isLow = r => r.qty<(r.items?.safety_stock||0)&&r.items?.safety_stock>0
  const kpiRows = useMemo(() => kpiF==='zero' ? condRows.filter(isZero) : kpiF==='low' ? condRows.filter(isLow) : condRows, [condRows, kpiF])
  // 머리글 정렬 (v4.260.0) — 한 번: 숫자는 큰 것부터 · 글자는 가나다 / 두 번: 거꾸로 / 세 번: 원래 순서. 빈 값은 늘 맨 뒤
  const [srt, setSrt] = useState({ key: null, dir: 'asc' })
  const onSort = (key) => setSrt(p => { const first = NUM_SORT.has(key) ? 'desc' : 'asc'; return p.key !== key ? { key, dir: first } : p.dir === first ? { key, dir: first === 'asc' ? 'desc' : 'asc' } : { key: null, dir: 'asc' } })
  const rows = useMemo(() => {
    const get = srt.key && SORT_GET[srt.key]
    if (!get) return kpiRows
    const sg = srt.dir === 'asc' ? 1 : -1
    return kpiRows.map(r => [get(r), r]).sort(([a, x], [b, y]) => {
      const ae = a == null || a === '', be = b == null || b === ''
      if (ae || be) return ae && be ? 0 : ae ? 1 : -1
      const c = typeof a === 'number' ? a - b : String(a).localeCompare(String(b), 'ko', { numeric: true })
      return c ? c * sg : String(x.items?.std_code || '').localeCompare(String(y.items?.std_code || ''))
    }).map(p => p[1])
  }, [kpiRows, srt])
  // 수천 줄을 한 번에 그리면 체크 · 입력이 밀린다. 300줄씩 그리고 「더 보기」로 늘린다.
  const vis = useVisibleRows(rows, 300, [appliedSearch, typeFilter, brandFilter, hideExcluded, kpiF, srt])
  const zeroStock=condRows.filter(isZero).length
  const belowSafety=condRows.filter(isLow).length
  const totalValue=condRows.reduce((a,r)=>a+(r.qty*(r.items?.purchase_price||0)),0)
  const negRows=allRows.filter(r=>r.qty<0)
  const checkedIds=Object.keys(checked).filter(k=>checked[k])
  // ── 재고관리 일괄 변경 (v4.263.0) — 지금 목록(조건 · 검색)에 있는 선택만 대상
  const managedOf = (r) => (r.items?.stock_managed ?? true)
  const pickRows = useMemo(() => rows.filter(r => pick[r.id]), [rows, pick])
  const shownAll = vis.shown.length > 0 && vis.shown.every(r => pick[r.id])
  const pickSel = useRowSelect(useCallback((u) => setPick(u), []))
  const cols = canEdit ? [{ key: 'pick', sortable: false, defaultWidth: 34, label: <input type="checkbox" data-inv-pick-all title="보이는 줄 모두 고르기" checked={shownAll}
    onChange={e => { const on = e.target.checked; setPick(p => { const x = { ...p }; vis.shown.forEach(r => { if (on) x[r.id] = true; else delete x[r.id] }); return x }) }} /> }, ...COLS] : COLS
  // 조건 · 검색이 바뀌면 선택을 푼다 — 안 보이는 선택이 나중에 같이 바뀌지 않게 (정렬은 그대로 둔다)
  useEffect(() => { setPick({}) }, [appliedSearch, typeFilter, brandFilter, hideExcluded, kpiF])
  const afterManaged = () => {
    qc.invalidateQueries({ queryKey: ['inventory'] }); qc.invalidateQueries({ queryKey: ['items'] })
    qc.invalidateQueries({ queryKey: ['commonProduct'] }); qc.invalidateQueries({ queryKey: ['bomDetail'] })
    refreshProcurement(qc)      // 부족자재 · 소요예측
  }
  const [bulkProg, setBulkProg] = useState(null)
  // 쓰기 — 쓰기 직전 값을 다시 읽어 이미 같은 것은 빼고(남이 먼저 바꾼 것), 실제로 바뀐 품목만 before 에 남긴다
  //   권한에 막히면 오류 없이 0줄이라 돌아온 줄을 센다
  const bulkManaged = useMutation({
    mutationFn: async ({ list, value }) => {
      const ids = [...new Set(list.map(r => r.item_id))]
      const before = new Map(); let fail = null, same = 0
      try {
        for (let i = 0; i < ids.length; i += 150) {
          const part = ids.slice(i, i + 150)
          setBulkProg(`${i}/${ids.length}`)
          const { data: now, error: e1 } = await supabase.from('items').select('id,stock_managed').in('id', part)
          if (e1) throw e1
          const todo = (now || []).filter(x => (x.stock_managed ?? true) !== value)
          same += (now || []).length - todo.length
          if (!todo.length) continue
          const { data, error } = await supabase.from('items').update({ stock_managed: value }).in('id', todo.map(x => x.id)).select('id')
          if (error) throw error
          const ok = new Set((data || []).map(x => x.id))
          todo.forEach(x => { if (ok.has(x.id)) before.set(x.id, x.stock_managed) })
        }
      } catch (err) { fail = err }
      return { before, fail, same, value, total: ids.length, list }
    },
    onSettled: () => setBulkProg(null),
    onSuccess: ({ before, fail, same, value, total, list }) => {
      afterManaged()
      const word = value ? '관리' : '제외', n = before.size
      const codes = list.filter(r => before.has(r.item_id)).map(r => r.items?.std_code)
      const codeTxt = codes.slice(0, 20).join(', ') + (codes.length > 20 ? ` 외 ${codes.length - 20}` : '')
      if (n || same) setPick(p => { const x = { ...p }; list.forEach(r => { if (before.has(r.item_id) || !fail && n + same === total) delete x[r.id] }); return x })   // 못 바꾼 것은 골라 둔 채로
      if (n) {
        logActivity('update', 'items', codeTxt, `재고관리 ${word}(으)로 ${n}품목`, null, null)
        snack.show(`재고관리 「${word}」 ${n}품목`, async () => {
          // 바꾸기 전 값(관리 · 제외 · 안 정함)대로 — 그사이 남이 다시 바꾼 품목은 건드리지 않는다
          const by = new Map()
          before.forEach((v, id) => { if (!by.has(v)) by.set(v, []); by.get(v).push(id) })
          let back = 0
          try {
            for (const [v, ids] of by) for (let i = 0; i < ids.length; i += 150) {
              const { data, error } = await supabase.from('items').update({ stock_managed: v }).in('id', ids.slice(i, i + 150)).eq('stock_managed', value).select('id')
              if (error) throw error
              back += (data || []).length
            }
          } finally {
            afterManaged()
            if (back) logActivity('update', 'items', codeTxt, `재고관리 「${word}」 되돌림 ${back}품목`, null, null)
          }
          return back < n ? `${back}품목 되돌림 — ${n - back}품목은 그사이 바뀌어 그대로 둠` : undefined
        })
      }
      if (fail) toastError(`${total}품목 중 ${n}품목만 바꿨습니다 — ${fail.message}. 남은 것은 골라 둔 채로 있습니다`)
      else if (n + same < total) toastError(`${total - n - same}품목은 바뀌지 않았습니다 — 수정 권한을 확인하세요`)
      else if (!n) toastSuccess(`이미 모두 「${word}」였습니다`)
    },
    onError: (e) => toastError('변경 오류: ' + e.message),
  })
  async function runManaged(value) {
    const list = [...new Map(pickRows.filter(r => managedOf(r) !== value).map(r => [r.item_id, r])).values()]
    const word = value ? '관리' : '제외'
    if (!list.length) { toastError(`고른 품목이 이미 모두 「${word}」입니다`); return }
    if (await ask({ title: `${list.length}품목을 재고관리 「${word}」(으)로 바꿀까요?`,
      desc: `${value ? '부족자재 계산에 다시 들어갑니다.' : '부족자재 계산에서 빠집니다. 재고 수량은 그대로입니다.'} 소요예측은 「재계산」을 눌러야 반영됩니다.`,
      items: list.slice(0, 6).map(r => `${r.items?.std_code || ''} · ${r.items?.name || ''} · 재고 ${Number(r.qty || 0).toLocaleString('ko-KR')}`), more: Math.max(0, list.length - 6),
      okText: `「${word}」(으)로 바꾸기` })) bulkManaged.mutate({ list, value })
  }
  // 지표 기준 (v4.104.0) — 위 계산식 그대로
  const KPI_TIP = {
    all: '재고 표에 있는 품목 수. 위 검색 · 가공/자재 구분 · 브랜드 · 「관리대상만」 조건을 그대로 따릅니다 (「관리대상만」이면 재고관리 제외 품목은 빠짐).',
    zero: '지금 조건의 품목 중 현재고가 정확히 0 인 품목 수 (음수는 들어가지 않음).',
    neg: '현재고가 0 보다 적은 품목 수. 검색어만 따르고 구분 · 브랜드 · 관리대상 조건과 관계없이 셉니다. 눌러서 0 으로 정리할 수 있습니다.',
    low: '안전재고가 0 보다 크게 잡힌 품목 중 현재고가 안전재고보다 적은 품목 수 (재고 0 인 품목도 포함). 지금 조건 기준.',
    value: '지금 조건의 품목마다 「현재고 × 품목 매입가」를 더한 값 (원). 매입가가 없는 품목은 0 으로, 음수 재고는 빼서 계산합니다. M = 백만 원.',
  }

  async function exportExcel() {
    const XLSX = await import('xlsx')   // 누를 때만 받는다 (v4.288.0)
    const data=rows.map(r=>({'기준코드':r.items?.std_code,'품명':r.items?.name,'제조사':r.items?.manufacturer||'','제조사품번':r.items?.manufacturer_code||'','구분':catOf(r.items),'자재구분':r.items?.type,'단위':r.items?.unit,'현재고':r.qty,'매입가':r.items?.purchase_price||0,'재고금액':r.qty*(r.items?.purchase_price||0),'안전재고':r.items?.safety_stock,'보관위치':locWithAux(r.location||'', auxAll.get(r.item_id), true),'최종업데이트':kstYmd(r.updated_at)}))
    const wb=XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb,XLSX.utils.json_to_sheet(data),'재고현황')
    XLSX.writeFile(wb,`재고현황_${todayISO()}.xlsx`)
  }

  // 브랜드별 실사 양식 — 현재 필터된 품목으로 실사수량 빈칸 엑셀 생성
  async function downloadAuditTemplate() {
    if (!rows.length) { toastError('대상 품목이 없습니다.'); return }
    const XLSX = await import('xlsx')   // 누를 때만 받는다 (v4.288.0)
    // 보관위치를 앞쪽에 둔다 — 실사는 위치를 찾아가서 하는 일이다
    const data=[...rows]
      .sort((a,b)=>String(a.location||'ㅎ').localeCompare(String(b.location||'ㅎ'))
                 || String(a.items?.std_code||'').localeCompare(String(b.items?.std_code||'')))
      .map(r=>({'보관위치':r.location||'(미지정)','기준코드':r.items?.std_code,'품명':r.items?.name,'세부구분':catOf(r.items),'제조사':r.items?.manufacturer||'','제조사품번':r.items?.manufacturer_code||'','단위':r.items?.unit,'현재고(참고)':r.qty,'실사수량':'','비고':''}))
    const ws=XLSX.utils.json_to_sheet(data)
    ws['!cols']=[{wch:12},{wch:18},{wch:34},{wch:10},{wch:16},{wch:20},{wch:6},{wch:12},{wch:10},{wch:20}]
    const wb=XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb,ws,'실사')
    const tag = brandFilter==='전체' ? '전체' : brandFilter
    XLSX.writeFile(wb,`실사양식_${tag}_${todayISO()}.xlsx`)
  }

  if (error) return <div className="text-center py-12 text-red-500 text-sm">오류: {error.message}</div>

  return (
    <div className="space-y-4">
      {confirmEl}
      {pasteOpen && <StockPaste onClose={()=>setPasteOpen(false)} />}
      {auditOpen && <AuditApplyModal onClose={()=>setAuditOpen(false)} />}
      {undoBar}

      {scanOpen && (
        <QrScanner onClose={()=>setScanOpen(false)}
          onScan={(loc)=>{ setScanOpen(false); navTo(`/cell/${loc}`) }} />
      )}
      {/* 화면 머리 — 자주 쓰는 QR 스캔 · 보고용 추출은 오른쪽 끝 (v4.96.0) */}
      <PageHead crumb="자재" title="재고현황"
        desc="품목별 현재고 · 위치 · 안전재고를 봅니다. 숫자가 맞지 않으면 실사(붙여넣기 · QR 칸 실사 · 엑셀 업로드)로 바로잡습니다.">
            <button onClick={exportExcel} className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 text-slate-600 bg-white hover:bg-slate-50">{BTN.excel}</button>
            <button onClick={()=>setScanOpen(true)} title="랙 위치 태그를 스캔해 그 칸의 재고를 확인·실사합니다"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg bg-slate-900 text-white hover:bg-slate-800 whitespace-nowrap">
              📷 QR 스캔
            </button>
      </PageHead>

      {/* 지표 — 공용 지표 카드 (v4.167.0). 노트북 화면이면 index.css 규칙으로 한 줄 칩. 누르면 그 조건으로 거른다 */}
      <KpiRow cols={5} data="inv">
        <KpiCard label="전체 품목" value={condRows.length} note="지금 조건(검색 · 구분 · 브랜드) 기준" tip={KPI_TIP.all}
          onClick={()=>setKpiF(null)} on={!kpiF && !showNeg} loading={isLoading} />
        <KpiCard tone="red" label="재고 없음" value={zeroStock} note="현재고 0 인 품목" tip={KPI_TIP.zero}
          onClick={()=>setKpiF(f=>f==='zero'?null:'zero')} on={kpiF==='zero'} loading={isLoading} />
        <KpiCard tone="red" label="⚠ 음수 재고" value={negRows.length} note="눌러서 0 으로 정리" tip={KPI_TIP.neg}
          onClick={()=>setShowNeg(v=>!v)} on={showNeg} loading={isLoading} data="neg" />
        <KpiCard tone="amber" label="안전재고 미달" value={belowSafety} note="안전재고보다 적음 · 발주 검토" tip={KPI_TIP.low}
          onClick={()=>setKpiF(f=>f==='low'?null:'low')} on={kpiF==='low'} loading={isLoading} />
        <KpiCard tone="pr" label="재고 금액" value={`${(totalValue/1000000).toFixed(1)}M`} note={`${totalValue.toLocaleString()}원`} tip={KPI_TIP.value} loading={isLoading} />
      </KpiRow>

      {/* 재고금액은 어디에 · 안전재고 미달 발주 여부 (v4.133.0) */}
      <InventoryInsight rows={rows} same={same} brandFilter={brandFilter} onBrand={setBrandFilter} onOpenCart={() => setCartOpen(true)} />
      <PoCart open={cartOpen} onClose={() => setCartOpen(false)} />

      {/* 조회 조건 + 실사 — 한 카드 (v4.96.0) */}
      <div className="rounded-xl border border-slate-200 bg-white px-3 py-2.5 flex items-center gap-3 flex-wrap" data-inv-toolbar>
        <input value={search} onChange={e=>setSearch(e.target.value)}
          onKeyDown={e=>{if(e.key==='Enter')setAppliedSearch(search)}}
          placeholder="기준코드 / 품명 / 고객사코드 검색 후 Enter"
          className="w-full sm:w-72 px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"/>
        <button onClick={()=>setAppliedSearch(search)} className="px-3 py-2 text-xs font-semibold rounded-lg border border-slate-200 text-slate-600 bg-white hover:bg-slate-50">검색</button>
        {appliedSearch&&<button onClick={()=>{setSearch('');setAppliedSearch('')}} className="text-xs text-slate-400 hover:text-slate-600">✕ 초기화</button>}
        <div className="flex gap-1 bg-slate-100 rounded-lg p-1">
          {['전체','가공','자재'].map(t=>(
            <button key={t} onClick={()=>setTypeFilter(t)}
              className={`px-3 py-1 text-xs font-semibold rounded-md transition-all ${typeFilter===t?'bg-white text-slate-900 shadow-sm':'text-slate-500 hover:text-slate-700'}`}>{t}</button>
          ))}
        </div>
        <select value={brandFilter} onChange={e=>setBrandFilter(e.target.value)}
          className="px-2 py-2 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 bg-white max-w-[180px]">
          <option value="전체">브랜드(제조사) 전체</option>
          {brands.map(b=><option key={b} value={b}>{b} ({brandCounts[b]})</option>)}
        </select>
        <button onClick={()=>setHideExcluded(v=>!v)}
          className={`px-3 py-1.5 text-xs font-semibold rounded-lg border transition-all ${hideExcluded?'border-slate-200 text-slate-500 bg-white hover:bg-slate-50':'border-amber-300 text-amber-700 bg-amber-50'}`}>
          {hideExcluded?'관리대상만':'제외 포함'}
        </button>
        <div className="flex-1"/>
        <span className="text-[11px] font-semibold text-slate-400">실사</span>
        <button onClick={()=>setPasteOpen(true)} title="엑셀에서 품번·수량을 복사해 붙여넣어 실사 결과를 반영합니다"
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg border border-emerald-300 text-emerald-700 bg-emerald-50 hover:bg-emerald-100 whitespace-nowrap">
          📋 실사 붙여넣기
        </button>
        <button onClick={()=>setAuditOpen(true)} title="QR 로 칸을 찍어 기록한 실사를 재고에 반영합니다 (차이만큼)"
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg border whitespace-nowrap ${pendingAudit>0 ? 'border-amber-300 text-amber-800 bg-amber-50 hover:bg-amber-100' : 'border-slate-200 text-slate-500 bg-white hover:bg-slate-50'}`}>
          📋 칸 실사 반영{pendingAudit>0 ? ` (${pendingAudit})` : ''}
        </button>
        <button onClick={downloadAuditTemplate} className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-emerald-200 text-emerald-700 bg-white hover:bg-emerald-50">📋 실사양식{brandFilter!=='전체' && ` · ${brandFilter}`}</button>
        <label className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-indigo-200 text-indigo-600 bg-white hover:bg-indigo-50 cursor-pointer">📤 실사 업로드<input type="file" accept=".xlsx,.xls,.csv" onChange={onAuditFile} className="hidden"/></label>
      </div>

      {/* 재고 실사 미리보기 */}
      {showAudit && (() => {
        const curMap = {}; allRows.forEach(r => { if (r.items?.std_code) curMap[r.items.std_code] = r.qty })
        return (
          <div className="rounded-xl border border-indigo-200 bg-indigo-50/30 p-4 space-y-3" data-audit-preview>
            <div className="max-w-[560px]"><Stepper steps={['엑셀 고르기', '미리보기 확인', '재고에 반영']} cur={auditMut.isPending ? 2 : 1} /></div>
            {auditMut.isPending && auditProg && auditProg.total > 0 && <div className="max-w-[560px]"><ProgressBar done={auditProg.done} total={auditProg.total} label="재고에 덮어쓰는 중 — 창을 닫지 마세요" /></div>}
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div>
                <p className="text-sm font-bold text-indigo-700">📤 재고 실사 미리보기 — {auditRows.length}건</p>
                <p className="text-[11px] text-slate-400 mt-0.5">현재고를 실사수량으로 덮어씁니다. 엑셀 열: <b>기준코드</b>(또는 품번) + <b>실사수량</b>(또는 수량/재고) + <b>보관위치</b>(선택)</p>
                <p className="text-[11px] text-slate-400">보관위치가 적혀 있으면 그 값으로 바꾸고, 비었거나 「(미지정)」이면 있던 위치를 그대로 둡니다.</p>
              </div>
              <div className="flex gap-2">
                <button onClick={() => { setShowAudit(false); setAuditRows([]) }} className="px-2.5 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 text-slate-500 bg-white hover:bg-slate-50">취소</button>
                <button onClick={async () => {
                    if (!auditRows.length) return
                    const bad = auditRows.filter(r => r.bad).length
                    const diffRows = auditRows.filter(r => !r.bad && curMap[r.std_code] !== undefined && curMap[r.std_code] !== r.qty)
                    if (await ask({ title: `${auditRows.length}건의 현재고를 실사값으로 덮어쓸까요?`,
                      desc: `현재고를 엑셀의 실사수량으로 바꾸고, 보관위치가 적힌 줄은 위치도 바꿉니다. 기준코드 DB 에 없는 품번${bad ? ` · 숫자가 아닌 ${bad}건` : ''}은 건너뜁니다. 수량 변동은 작업 기록에 남고, 되돌리기 단추는 없습니다.`,
                      items: diffRows.slice(0, 5).map(r => `${r.std_code} · ${curMap[r.std_code]} → ${r.qty}`), more: Math.max(0, diffRows.length - 5),
                      okText: '덮어쓰기', danger: true })) auditMut.mutate(auditRows)
                  }}
                  disabled={!auditRows.length || auditMut.isPending}
                  className="px-3 py-1.5 text-xs font-bold rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-40">
                  {auditMut.isPending ? <span className="inline-flex items-center gap-1.5"><Spin />반영 중...</span> : `${auditRows.length}건 덮어쓰기`}
                </button>
              </div>
            </div>
            <div className="rounded-xl border border-indigo-100 bg-white max-h-80 overflow-auto">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-indigo-50 z-10"><tr className="border-b border-indigo-100 text-indigo-400">
                  <th className="px-3 py-2 text-left font-bold">기준코드</th>
                  <th className="px-3 py-2 text-left font-bold">보관위치</th>
                  <th className="px-3 py-2 text-right font-bold">현재고</th>
                  <th className="px-3 py-2 text-right font-bold">실사수량</th>
                  <th className="px-3 py-2 text-right font-bold">차이</th>
                </tr></thead>
                <tbody>
                  {auditRows.map((r, i) => {
                    const cur = curMap[r.std_code]; const known = cur !== undefined; const diff = known && !r.bad ? r.qty - cur : null
                    return (
                      <tr key={i} className="border-t border-slate-50">
                        <td className="px-3 py-1.5 font-mono font-semibold text-slate-700">{r.std_code}{!known && <span className="ml-1 text-[10px] text-amber-500">신규/미매칭</span>}</td>
                        <td className="px-3 py-1.5 font-mono text-slate-500">{r.location || <span className="text-slate-300">유지</span>}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums text-slate-400">{known ? cur : '-'}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums font-semibold">{r.bad ? <span data-audit-bad className="text-red-500" title="숫자가 아니라 건너뜁니다">{r.raw} ✕</span> : r.qty}</td>
                        <td className={`px-3 py-1.5 text-right tabular-nums ${diff > 0 ? 'text-emerald-600' : diff < 0 ? 'text-rose-500' : 'text-slate-300'}`}>{diff === null ? '-' : (diff > 0 ? '+' + diff : diff)}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )
      })()}

      {/* 음수재고 정리 패널 */}
      {showNeg && (
        <div className="rounded-xl border border-rose-200 bg-rose-50/30 p-4 space-y-3">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div>
              <p className="text-sm font-bold text-rose-700">⚠ 음수 재고 정리 — {negRows.length}건</p>
              <p className="text-[11px] text-slate-400 mt-0.5">검토 후 0으로 만들 항목을 선택하세요. 실재고가 있는 항목은 체크 해제하고 두면 됩니다.</p>
            </div>
            <div className="flex gap-2">
              <button onClick={()=>{const all={};negRows.forEach(r=>all[r.id]=true);setChecked(all)}}
                className="px-2.5 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 text-slate-600 bg-white hover:bg-slate-50">전체 선택</button>
              <button onClick={()=>setChecked({})}
                className="px-2.5 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 text-slate-500 bg-white hover:bg-slate-50">해제</button>
              <button onClick={async ()=>{
                  if(!checkedIds.length) return
                  const ids = checkedIds
                  const pick = negRows.filter(r => checked[r.id])
                  if(await ask({ title: `${ids.length}건을 0으로 변경할까요?`, desc: '음수 재고를 0 으로 덮어씁니다. 처리 뒤 화면 위에 뜨는 「↩ 되돌리기」로 고치기 전 수량으로 돌릴 수 있습니다 (다른 작업을 하기 전까지).',
                    items: pick.slice(0, 5).map(r => `${r.items?.std_code || '-'} · ${r.items?.name || ''} · ${r.qty} → 0`), more: Math.max(0, ids.length - 5),
                    okText: '0으로 변경', danger: true })) zeroMut.mutate(ids)
                }}
                disabled={!checkedIds.length||zeroMut.isPending}
                className="px-3 py-1.5 text-xs font-bold rounded-lg bg-rose-600 text-white hover:bg-rose-700 disabled:opacity-40">
                {zeroMut.isPending?<span className="inline-flex items-center gap-1.5"><Spin />변경 중...</span>:`선택 ${checkedIds.length}건 → 0으로`}
              </button>
            </div>
          </div>
          <div className="rounded-xl border border-rose-100 bg-white max-h-80 overflow-auto">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-rose-50 z-10">
                <tr className="border-b border-rose-100 text-rose-400">
                  <th className="px-3 py-2 w-8"></th>
                  <th className="px-3 py-2 text-left font-bold">기준코드</th>
                  <th className="px-3 py-2 text-left font-bold">품명</th>
                  <th className="px-3 py-2 text-left font-bold">위치</th>
                  <th className="px-3 py-2 text-right font-bold">현재고</th>
                </tr>
              </thead>
              <tbody>
                {negRows.map(r=>(
                  <tr key={r.id}
                    onMouseDown={e => rowSel.start(r.id, e, !!checked[r.id])}
                    onMouseEnter={e => rowSel.over(r.id, e)}
                    className={`border-b border-slate-50 select-none cursor-pointer ${checked[r.id]?'bg-rose-50':'hover:bg-slate-50'}`}>
                    <td className="px-3 py-2 text-center">
                      <input type="checkbox" checked={!!checked[r.id]} onChange={e=>setChecked(c=>({...c,[r.id]:e.target.checked}))}/>
                    </td>
                    <td className="px-3 py-2 font-mono text-indigo-600"><ItemLink code={r.items?.std_code} /></td>
                    <td className="px-3 py-2 text-slate-700 max-w-[280px] truncate">{r.items?.name}</td>
                    <td className="px-3 py-2 text-slate-400">{r.location||'-'}</td>
                    <td className="px-3 py-2 text-right font-bold text-rose-600">{r.qty}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {canEdit && !isLoading && (
        <div className={`flex items-center gap-2 flex-wrap rounded-xl border px-3 py-1.5 text-xs ${pickRows.length ? 'border-indigo-200 bg-indigo-50/60' : 'border-slate-200 bg-slate-50/60'}`} data-inv-bulk>
          <span className="whitespace-nowrap min-w-[92px]" data-inv-pick-n>{pickRows.length ? <b className="text-indigo-700">✓ {pickRows.length.toLocaleString('ko-KR')}품목 선택</b> : <span className="text-slate-400">품목을 체크</span>}</span>
          {rows.length > 0 && pickRows.length < rows.length && <button type="button" onClick={() => setPick(Object.fromEntries(rows.map(r => [r.id, true])))} data-inv-pick-cond className="text-indigo-600 font-semibold hover:underline">조건의 전체 {rows.length.toLocaleString('ko-KR')} 고르기</button>}
          <fieldset disabled={!pickRows.length || bulkManaged.isPending} className="contents [&_button:disabled]:opacity-40 [&_button:disabled]:cursor-not-allowed">
            <span className="text-slate-400">재고관리 →</span>
            <button type="button" onClick={() => runManaged(true)} data-inv-to-on className="px-2.5 py-1 font-bold rounded-lg border border-emerald-200 text-emerald-700 bg-white hover:bg-emerald-50">📦 관리로</button>
            <button type="button" onClick={() => runManaged(false)} data-inv-to-off className="px-2.5 py-1 font-bold rounded-lg border border-slate-300 text-slate-600 bg-white hover:bg-slate-100">제외로</button>
            {bulkManaged.isPending && <span className="inline-flex items-center gap-1.5 text-slate-500"><Spin />바꾸는 중… {bulkProg}</span>}
          </fieldset>
          <button type="button" disabled={!pickRows.length || bulkManaged.isPending} onClick={() => setPick({})} className="ml-auto px-2 py-1 font-semibold text-slate-400 hover:text-slate-600 disabled:opacity-40">선택 해제</button>
        </div>
      )}
      {snack.el}
      {isLoading ? (
        <ResizableTable cols={COLS} storageKey="inventory_cols3" fill fillMin={360}>
          {() => <tbody data-inv-loading><SkeletonRows cols={COLS.length} rows={10} two={[1]} /></tbody>}
        </ResizableTable>
      ) : (
        <ResizableTable cols={cols} storageKey="inventory_cols3" sortKey={srt.key} sortDir={srt.dir} onSort={onSort} fill fillMin={360} after={<MoreRows {...vis} />}>
          {() => (
            <tbody>
              {error ? <ErrorRow cols={cols.length} error={error} onRetry={refetch} />
              : rows.length===0 ? <EmptyRow cols={cols.length} icon="📦" title={(kpiF || appliedSearch || brandFilter!=='전체' || typeFilter!=='전체') ? '이 조건의 품목이 없습니다' : '재고 데이터가 없습니다'}
                  desc={kpiF ? '지표 거르기가 걸려 있습니다.' : (appliedSearch || brandFilter!=='전체' || typeFilter!=='전체') ? `${[appliedSearch && '검색어', typeFilter!=='전체' && `구분 ${typeFilter}`, brandFilter!=='전체' && `브랜드 ${brandFilter}`].filter(Boolean).join(' · ')} 조건이 걸려 있습니다.` : undefined}
                  action={(kpiF || appliedSearch || brandFilter!=='전체' || typeFilter!=='전체') ? <button type="button" data-clear-filters onClick={() => { setKpiF(null); setTypeFilter('전체'); setBrandFilter('전체'); setSearch(''); setAppliedSearch('') }} className="mt-1 h-[34px] px-3 rounded-lg border border-[#6c5ce7] bg-white text-xs font-bold text-[#6c5ce7] hover:bg-[#eeebfd]">조건 풀기</button> : undefined} />
              : vis.shown.map(r=>{
                const safety=r.items?.safety_stock||0
                const status=r.qty===0?'zero':r.qty<safety&&safety>0?'low':'ok'
                const itemValue=r.qty*(r.items?.purchase_price||0)
                return (
                  <tr key={r.id} onMouseDown={canEdit ? e => pickSel.start(r.id, e, !!pick[r.id]) : undefined} onMouseEnter={canEdit ? e => pickSel.over(r.id, { target: e.currentTarget, buttons: e.buttons, clientX: e.clientX, clientY: e.clientY }) : undefined}
                    className={`border-b border-slate-100 hover:bg-slate-50 ${canEdit ? 'select-none cursor-pointer' : ''} ${pick[r.id] ? '!bg-indigo-50' : ''} ${status==='zero'?'bg-red-50/20':status==='low'?'bg-amber-50/20':''}`}>
                    {canEdit && <td className="px-2 py-2 text-center"><input type="checkbox" checked={!!pick[r.id]} onChange={e => { const on = e.target.checked; setPick(p => { const x = { ...p }; if (on) x[r.id] = true; else delete x[r.id]; return x }) }} data-inv-pick={r.items?.std_code} /></td>}
                    <td data-no-select className="px-3 py-2 font-mono text-xs text-indigo-600 overflow-hidden select-text cursor-auto"><ItemLink code={r.items?.std_code} />
                      {sameReps.has(r.item_id) && <div className="text-[10px] font-sans font-semibold text-violet-500 truncate" title={`같은품목 묶음 — ${sameReps.get(r.item_id).map(x => x.code).join(', ')} 의 재고가 여기에 합쳐져 있습니다`}>묶음 +{sameReps.get(r.item_id).map(x => x.code).join(', ')}</div>}
                      {same?.has(r.item_id) && <div className="text-[10px] font-sans font-semibold text-violet-500 truncate">묶음 → {same.get(r.item_id).repCode}</div>}
                      <div className="font-sans text-[11.5px] text-slate-600 truncate" title={r.items?.name||''}>{r.items?.name}</div></td>
                    <td className="px-3 py-2 overflow-hidden">
                      <div className="text-slate-600 truncate" title={r.items?.manufacturer||''}>{r.items?.manufacturer||'-'}</div>
                      <div className="font-mono text-[11px] text-slate-400 truncate" title={r.items?.manufacturer_code||''}><span data-no-select className="select-text cursor-text">{r.items?.manufacturer_code||''}</span></div>
                    </td>
                    <td className="px-3 py-2 overflow-hidden"><span className={`inline-flex items-center px-1.5 py-0.5 rounded-full text-xs font-bold ${catBadge(catOf(r.items))}`}>{catOf(r.items)}</span><div className="text-[11px] text-slate-400">{r.items?.unit}</div></td>
                    <QtyCell row={r} canEdit={canEdit} onSave={(qty)=>qtyMut.mutateAsync({ row:r, qty })}
                      cls={status==='zero'?'text-red-600':status==='low'?'text-amber-700':'text-slate-900'} />
                    <LocCell row={r} canEdit={canEdit} aux={auxAll.get(r.item_id)} onSave={(loc)=>locMut.mutateAsync({ row:r, loc })} />
                    <td className="px-3 py-2 text-right overflow-hidden" data-inv-value={itemValue}>
                      <div className="font-semibold text-slate-700">{itemValue>0?itemValue.toLocaleString():'-'}</div>
                      <div className="text-[11px] text-slate-400">{r.items?.purchase_price?`@ ${Number(r.items.purchase_price).toLocaleString()}`:'단가 없음'}</div>
                    </td>
                    <td className="px-3 py-2">
                      {status==='zero'&&<span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-bold bg-red-50 text-red-600">재고없음</span>}
                      {status==='low'&&<span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-bold bg-amber-50 text-amber-700">안전재고↓</span>}
                      {status==='ok'&&<span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-bold bg-emerald-50 text-emerald-700">정상</span>}
                      {safety>0&&<div className="text-[11px] text-slate-400">안전 {safety}</div>}
                    </td>
                    <td className="px-3 py-2">
                      <button onClick={()=>stockMgmtMut.mutate({itemId:r.item_id,value:!(r.items?.stock_managed??true)})}
                        disabled={stockMgmtMut.isPending}
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-bold whitespace-nowrap transition-colors ${(r.items?.stock_managed??true)?'bg-emerald-50 text-emerald-600 hover:bg-emerald-100':'bg-slate-100 text-slate-400 hover:bg-slate-200'}`}
                        title="클릭해서 재고관리 대상 전환">
                        {(r.items?.stock_managed??true)?'📦 관리':'제외'}
                      </button>
                    </td>
                    <td data-no-select className="px-3 py-2 overflow-hidden select-text cursor-auto" title={(r.items?.customer_item_codes||[]).map(c=>`${c.customers?.name||''} ${c.customer_code}`).join('\n')}><div className="flex flex-wrap gap-1">{(r.items?.customer_item_codes||[]).map((c,i)=><span key={i} className="inline-flex items-center gap-1 text-xs px-1.5 py-0.5 rounded bg-slate-100 text-slate-500"><span className="text-slate-300">{c.customers?.name}</span>{c.customer_code}</span>)}</div></td>
                  </tr>
                )
              })}
            </tbody>
          )}
        </ResizableTable>
      )}
    </div>
  )
}

// 현재고 칸 — 누르면 숫자 입력, Enter 저장 · Esc 취소 (수정 권한이 있을 때만)
function QtyCell({ row, canEdit, onSave, cls }) {
  const [edit, setEdit] = useState(null)   // null = 보기
  const [busy, setBusy] = useState(false)
  const save = async () => {
    const v = String(edit ?? '').replace(/,/g, '').trim()
    if (v === '' || v === String(row.qty)) { setEdit(null); return }
    const n = Number(v)
    if (!Number.isFinite(n)) { toastError('숫자를 넣어 주세요'); return }
    setBusy(true)
    try { await onSave(n); setEdit(null) } catch { /* 알림은 onError */ } finally { setBusy(false) }
  }
  if (edit === null) {
    return (
      <td data-no-select data-inv-qty={row.items?.std_code}
        onClick={() => canEdit && setEdit(String(row.qty ?? 0))}
        title={canEdit ? '눌러서 재고 수정 (Enter 저장 · Esc 취소)' : ''}
        className={`px-3 py-2 text-right font-bold text-lg ${cls} ${canEdit ? 'cursor-pointer hover:bg-indigo-50 hover:underline decoration-dotted' : ''}`}>{row.qty}</td>
    )
  }
  return (
    <td data-no-select className="px-1 py-1 text-right">
      <input autoFocus value={edit} disabled={busy} data-inv-qty-input
        onChange={(e) => setEdit(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') save(); if (e.key === 'Escape') setEdit(null) }}
        onBlur={() => { if (!busy) setEdit(null) }}
        inputMode="decimal"
        className="w-full px-1.5 py-1 text-right font-bold border-2 border-indigo-400 rounded focus:outline-none" />
    </td>
  )
}

// 보관위치 칸 — 누르면 입력, Enter 저장 · Esc 취소 (v4.201.1). 품목을 검색해서 바로 위치를 넣는다
function LocCell({ row, canEdit, aux, onSave }) {
  const [edit, setEdit] = useState(null)
  const [busy, setBusy] = useState(false)
  const save = async () => {
    const v = String(edit ?? '').trim()
    if (v === String(row.location || '')) { setEdit(null); return }
    setBusy(true)
    try { await onSave(v); setEdit(null) } catch { /* 알림은 onError */ } finally { setBusy(false) }
  }
  if (edit === null) {
    return (
      <td data-no-select data-inv-loc={row.items?.std_code}
        onClick={() => canEdit && setEdit(row.location || '')}
        title={canEdit ? '눌러서 보관위치 입력 (Enter 저장 · Esc 취소) — 예: A-01-02' : ''}
        className={`px-3 py-2 font-mono text-xs ${row.location ? 'text-slate-700 font-semibold' : 'text-slate-300'} ${canEdit ? 'cursor-pointer hover:bg-indigo-50' : ''}`}>
        {row.location || (canEdit ? '+ 위치' : '-')} <AuxLocs aux={aux} />
      </td>
    )
  }
  return (
    <td data-no-select className="px-1 py-1">
      <input autoFocus value={edit} disabled={busy} data-inv-loc-input placeholder="A-01-02"
        onChange={(e) => setEdit(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') save(); if (e.key === 'Escape') setEdit(null) }}
        onBlur={() => { if (!busy) save() }}
        className="w-full min-w-[80px] px-1.5 py-1 font-mono text-xs uppercase border-2 border-indigo-400 rounded focus:outline-none" />
    </td>
  )
}
