import { EmptyRow } from '../../components/ui/EmptyState'
import ItemLink from '../../components/ItemLink'
import { useState, useMemo, useRef, useEffect } from 'react'
import { useDebounced } from '../../hooks/useDebounced'
import { useCustomer } from '../../hooks/useCustomers'
import { PROC_CATS, catOf, todayISO, ymdKST } from '../../lib/utils'
import { useParams, useSearchParams, useNavigate } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../../lib/supabase'
import { attachStock } from '../../lib/stockLookup'
import { downloadProposalExcel } from '../../lib/proposalExcel'
import { useRowSelect } from '../../hooks/useRowSelect'
import { useNarrow } from '../../hooks/useNarrow'
import { matcher } from '../../lib/searchMatch'
import { useMe } from '../../hooks/useProfile'
import { ECOUNT_STAFF, ECOUNT_STAFF_DEFAULT } from '../../lib/ecountStaff'
import { ecountWh, ecountPoProject } from '../../lib/ecountPurchaseInput'
import { logActivity } from '../../lib/activityLog'
import { toastSuccess, toastError } from '../../lib/toast'
import { fetchAll } from '../../lib/paginate'
import { ResizableTable } from '../../components/ResizableTable'
import CustomerTabs from '../../components/CustomerTabs'
import PageHead from '../../components/PageHead'
import PoDueDialog from '../../components/PoDueDialog'
import DueRequestDialog from '../../components/DueRequestDialog'
import VendorScorecard from '../../components/VendorScorecard'
import { printForeignPO } from '../../lib/foreignPO'
import { buildPoSlips, enqueueEcount } from '../../lib/ecountSend'
import { isEcountPoNo, portalPoNo } from '../../lib/poNumber'
import { ecountCodeOf, isOnlineVendor, onlineMemo, memoCust } from '../../lib/ecountOnline'
import EcountJobBar from '../../components/EcountJobBar'
import { createPurchaseOrders, assignPoNumbers, poGroupKey } from '../../lib/createPO'
import { parsePoPaste, matchVendor, vkey } from '../../lib/poPaste'
import { must } from '../../lib/db'
import { ilikeAny } from '../../lib/pgFilter'
import { fetchVendors } from '../../lib/vendorsQuery'
import { fetchProjectProcRows, procReason, fetchBomRevs, ecountSpec, poMpn } from '../../lib/bomProc'
import { fetchTopRevCheck } from '../../lib/topRevCheck'
import { SkeletonRows } from '../../components/ux/Skeleton'
import { useConfirm } from '../../components/ux/ConfirmDialog'
import InfoTip from '../../components/ux/InfoTip'
import Spin from '../../components/ux/Spin'
import { useRemember } from '../../hooks/useRemember'
import { useUndoSnack } from '../../components/ux/UndoSnack'
import Hl from '../../components/ux/Hl'
import { PriceModal } from '../../components/PriceBoard'
import { canPrice, MAX_PARTS } from '../../lib/priceLookup'


function monthAgoStr() {
  const d = new Date(); d.setMonth(d.getMonth()-1); return ymdKST(d)
}

// 받을 날 — 협력사 변경 납기 > 요청 납기 (v4.108.0)
export const dueOf = (p) => String(p?.vendor_date || p?.promise_date || '').slice(0, 10)

async function fetchPurchases(csId) {
  if (!csId) return []
  const today = todayISO()
  const data = await fetchAll(() => supabase
    .from('purchase_orders')
    .select('*, items!purchase_orders_item_id_fkey(std_code,name,type,js_code,lt_weeks,manufacturer,manufacturer_code,unit), vendors(name,ecount_code,payment_terms), projects(code,name)')
    .eq('customer_id', csId).eq('order_type','purchase').not('status','in','(완료,취소)')
    .order('promise_date', { ascending: true }).order('id', { ascending: true }))
  // 받을 날(dueOf) = 협력사 변경 납기가 있으면 그 날, 없으면 요청 납기 (v4.108.0)
  //   지연 = 받을 날이 지남 → 변경 납기를 받으면 그날까지 지연에서 빠진다. 지연은 전부 독촉 대상
  //   (v4.98.0 에선 요청 납기 기준이라 변경 약속을 받아도 지연으로 셌다)
  return (data||[]).map(p=>{ const d = dueOf(p); const isDelayed = !!(d && d < today); return { ...p, isDelayed, isChase: isDelayed } })
}
async function fetchPurchaseHistory(csId, from, to) {
  if (!csId) return []
  // 예전엔 .limit(2000) 이라 실제로는 1000행에서 잘렸다 (Supabase 기본 제한).
  //   기간 안의 입고를 끝까지 받아 오고, 발주의 고객사 · 구분으로 거른다.
  //   (발주 id 전부를 따로 받아 오던 두 번째 조회도 없앴다)
  const data = await fetchAll(() => supabase.from('stock_movements')
    .select('*, items(std_code,name,unit), purchase_orders(po_number,unit_price,vendor_id,project_id,customer_id,order_type,vendors(name),projects(code,name))')
    .eq('movement_type','입고')
    .gte('movement_date', from)
    .lte('movement_date', to)
    .order('movement_date', { ascending: false }).order('id', { ascending: true }))
  return (data||[]).filter(r => r.po_id && r.purchase_orders
      && r.purchase_orders.customer_id === csId && r.purchase_orders.order_type === 'purchase')
    .map(r=>({
      ...r,
      movement_date: r.movement_date,
      supply: r.qty * (r.purchase_orders?.unit_price||0),
    }))
}


// 이카운트 담당자 코드 — 발주서를 내려받은 사람으로 찍힌다 (입고 「구매입력」과 같이 쓰려고 lib/ecountStaff.js 로 옮김)

// 가공물 발주에 REV 가 비었으면 지금 BOM 의 REV 를 찾아 붙인다 (이카운트 규격 「제조사품번_REV」 — 엑셀 · ⚡ 보내기 공통)
async function fillRevOf(list) {
  const need = list.filter(p => !p.item_rev && PROC_CATS.has(catOf(p.items)) && p.customer_id && p.item_id)
  const revOf = {}
  try {
    for (const cid of [...new Set(need.map(p => p.customer_id))]) {
      const m = await fetchBomRevs(cid, need.filter(p => p.customer_id === cid).map(p => p.item_id))
      need.filter(p => p.customer_id === cid).forEach(p => { if (m[p.item_id]) revOf[p.id] = m[p.item_id] })
    }
  } catch (e) { toastError('BOM REV 를 못 찾았습니다 — REV 없이 진행합니다 (' + e.message + ')') }
  return revOf
}

async function exportEcount(items, vendors, staffCode, revOf = {}, custName = '', custCode = '') {
  const XLSX = await import('xlsx')   // 누를 때만 받는다 (v4.288.0)
  const vendorMap = Object.fromEntries(vendors.map(v=>[v.id, v]))
  const today = new Date()
  const yyyymmdd = `${today.getFullYear()}${String(today.getMonth()+1).padStart(2,'0')}${String(today.getDate()).padStart(2,'0')}`
  const headers = ['일자','순번','납기일자','거래처코드','거래처명','참조','담당자','거래유형','입고창고','통화','환율','프로젝트','배송지','메모','품목코드','품목명','규격','수량','단가','외화금액','공급가액','부가세','적요']

  // 거래처코드 + 발주일자 + 납기일자 순 정렬 (같은 묶음끼리 인접)
  //   ⚠ 납기가 빠져 있어, 같은 업체·같은 날 발주면 납기가 달라도
  //     한 건으로 묶였다. 이카운트에서는 납기가 다르면 다른 건이다.
  const sorted = [...items].sort((a, b) => {
    const va = ecountCodeOf(vendorMap[a.vendor_id]) + '|' + onlineMemo(vendorMap[a.vendor_id], custName)
    const vb = ecountCodeOf(vendorMap[b.vendor_id]) + '|' + onlineMemo(vendorMap[b.vendor_id], custName)
    if (va !== vb) return va.localeCompare(vb)
    const oa = String(a.order_date||''), ob = String(b.order_date||'')
    if (oa !== ob) return oa.localeCompare(ob)
    return String(a.promise_date||'').localeCompare(String(b.promise_date||''))
  })

  // 순번: (거래처코드 + 발주일자 + 납기일자) 조합 같으면 동일 순번
  const seqMap = {}; let seq = 0
  const rows = sorted.map((po) => {
    const vendor = po.vendor_id ? vendorMap[po.vendor_id] : null
    const orderYmd = (po.order_date || '').replace(/-/g, '')
    const dueYmd = (po.promise_date || '').replace(/-/g, '')
    const gkey = `${isOnlineVendor(vendor) ? vendor.name : vendor?.ecount_code||''}|${orderYmd}|${dueYmd}`
    if (!(gkey in seqMap)) { seq += 1; seqMap[gkey] = seq }
    const qty = po.qty_ordered||0, price = po.unit_price||0
    const supply = Math.round(qty*price), vat = Math.round(supply*0.1)
    // 규격 = 제조사 제조사품번 (+ 가공물은 도면 REV — 발주 때 BOM 에서 따라온 값, 없으면 지금 BOM 값)
    const spec = ecountSpec(po, po.item_rev || revOf[po.id] || '')
    //          일자          순번          납기일자                        거래처코드              거래처명 담당자   거래유형 입고창고 통화 환율  프로젝트  배송지 메모        품목코드              품목명              규격  수량 단가  외화 공급가  부가세 적요
    return [orderYmd || yyyymmdd, String(seqMap[gkey]), dueYmd, ecountCodeOf(vendor), '', '', staffCode || ECOUNT_STAFF_DEFAULT, '', ecountWh(custCode), '', '', ecountPoProject(custCode), '', [onlineMemo(vendor, custName), po.memo].filter(Boolean).join(' / '), po.items?.std_code||'', po.items?.name||'', spec, qty, price, '', supply, vat, '']
    //                                                                                          거래처명↑ 담당자↑00022      입고창고↑00009        프로젝트↑00012
  })
  const wb = XLSX.utils.book_new()
  const ws = XLSX.utils.aoa_to_sheet([headers, ...rows])
  // 모든 셀을 텍스트 형식으로 (00022, 앞자리 0 보존)
  const range = XLSX.utils.decode_range(ws['!ref'])
  for (let R = range.s.r; R <= range.e.r; R++) {
    for (let C = range.s.c; C <= range.e.c; C++) {
      const addr = XLSX.utils.encode_cell({ r: R, c: C })
      const cell = ws[addr]
      if (cell) { cell.t = 's'; cell.v = cell.v == null ? '' : String(cell.v); cell.z = '@' }
    }
  }
  ws['!cols'] = headers.map(()=>({width:14}))
  XLSX.utils.book_append_sheet(wb, ws, '발주서')
  XLSX.writeFile(wb, `이카운트발주서_${yyyymmdd}.xlsx`)
}

// v4.260.0 — 노트북(1366)에 다 들어오게 두 값을 한 칸에 두 줄로 · 머리글의 「/ 이름」을 누르면 그 값으로 정렬
const PO_COLS = [
  {key:'check',         label:'',         defaultWidth:32, sortable:false},
  {key:'po_number',     label:'발주번호', defaultWidth:110, sub:[{key:'order_date',label:'일자'}]},
  {key:'std_code',      label:'기준코드·품명', defaultWidth:164},
  {key:'mfg',           label:'제조사·품번', defaultWidth:108},
  {key:'qty_ordered',   label:'발주', defaultWidth:132, sub:[{key:'qty_received',label:'입고'},{key:'qty_remaining',label:'남음'}]},
  {key:'supply',        label:'공급가', defaultWidth:104, sub:[{key:'unit_price',label:'단가'}]},
  {key:'promise_date',  label:'받을 날',  defaultWidth:120},
  {key:'vendor',        label:'구매처', defaultWidth:100, sub:[{key:'memo',label:'메모'}]},
  {key:'status',        label:'상태',     defaultWidth:92, sub:[{key:'type',label:'구분'}]},
  {key:'actions',       label:'',         defaultWidth:96, sortable:false},
]

const HIST_COLS = [
  {key:'date',    label:'입고일',   defaultWidth:90},
  {key:'std_code',label:'기준코드', defaultWidth:90},
  {key:'name',    label:'품명',     defaultWidth:160},
  {key:'qty',     label:'수량',     defaultWidth:60},
  {key:'unit',    label:'단위',     defaultWidth:45},
  {key:'unit_price',label:'단가',   defaultWidth:75},
  {key:'supply',  label:'공급가',   defaultWidth:85},
  {key:'po_number',label:'발주번호',defaultWidth:110},
  {key:'parent',  label:'상위품목', defaultWidth:90},
  {key:'vendor',  label:'구매처',   defaultWidth:80},
]

const EMPTY = { po_number:'', type:'자재', qty_ordered:'', order_date:'', promise_date:'', unit_price:'', memo:'' }
const freshForm = () => ({ ...EMPTY, order_date: todayISO() })

// 발주 저장 시 최근 매입단가를 items.purchase_price에 반영
async function updateItemPrices(rows) {
  const seen = {}, failed = []
  for (const r of rows) {
    const price = Number(r.unit_price)
    if (r.item_id && price > 0 && !seen[r.item_id]) {
      seen[r.item_id] = true
      const { error } = await supabase.from('items').update({ purchase_price: price }).eq('id', r.item_id)
      if (error) failed.push(error.message)
    }
  }
  if (failed.length) toastError(`매입단가 반영 실패 ${failed.length}건: ` + failed[0])
}

export default function PurchasePage() {
  const { customerId: csCode } = useParams()
  const qc = useQueryClient()
  const navigate = useNavigate()
  // 부족자재·소요예측에서 발주를 만들고 넘어오면 ?made=id,id… — 방금 만든 것만 골라 보여 준다
  const [sp, setSp] = useSearchParams()
  const [madeIds] = useState(() => new Set((sp.get('made') || '').split(',').filter(Boolean)))
  const [onlyMade, setOnlyMade] = useState(() => madeIds.size > 0)
  const [tab, setTab] = useState('po') // po | history
  const [typeTab, setTypeTab] = useRemember('po.type', '전체', (v) => typeof v === 'string')   // 보던 조건 기억 (v4.191.0)
  const [search, setSearch] = useState(() => sp.get('q') || '')  // 거래처·제조사·품번 검색 · ?q= 로 넘어오면 그 품번으로 (통합 검색 「발주」 · v4.193.0)
  // 이미 이 화면에 있을 때 메뉴 위 찾기 칸에서 「🛒 발주」로 와도 그 품번으로 (v4.313.4)
  const urlQ = sp.get('q') || ''
  useEffect(() => { if (urlQ) setSearch(urlQ) }, [urlQ])
  // 발주가 수천 건이라 한 글자마다 필터·정렬을 다시 돌리면 입력이 멈춘다.
  // 입력은 즉시 반영하되(타이핑 끊김 없음) 실제 필터는 멈춘 뒤에 한 번만.
  const dq = useDebounced(search, 250)
  const [filterOrderDate, setFilterOrderDate] = useState('')  // 발주일자 필터 (이카운트 발주서용)
  // 납기 필터 — 임박 건을 골라 일괄 이월할 때 쓴다
  const [dueFilter, setDueFilter] = useState('')       // '' | over | d7 | d14 | month | next | range
  // 목록이 수백 건이면 폼에 글자 하나 칠 때마다 전부 다시 그려져 입력이 밀린다.
  // 기본 200건만 그리고 '더 보기'로 늘린다.
  const [visibleCount, setVisibleCount] = useState(200)
  const [dueFrom, setDueFrom] = useState('')
  const [dueTo, setDueTo] = useState('')
  const [showForm, setShowForm] = useState(false)
  const [form, setForm] = useState(freshForm)
  const [editId, setEditId] = useState(null)
  const [itemSearch, setItemSearch] = useState('')
  const [itemResults, setItemResults] = useState([])
  const [itemHi, setItemHi] = useState(-1)   // 품목 담기 칸 — 방향키로 고른 줄
  const [selItem, setSelItem] = useState(null)
  // ERP 발주서 담당자 — 내려받은 사람으로 찍는다
  const me = useMe()
  const ecountStaff = ECOUNT_STAFF[String(me?.email || '').toLowerCase()] || ECOUNT_STAFF_DEFAULT
  const [selVendor, setSelVendor] = useState('')
  // 해외 업체는 달러로 계약한다. 환율과 배수를 곱해 원화 기준단가를 만든다.
  const [fxRate, setFxRate] = useState('')
  const [fxPrice, setFxPrice] = useState('')
  const [vendorSearch, setVendorSearch] = useState('')
  const [vendorOpen, setVendorOpen] = useState(false)
  const [checked, setChecked] = useState({})
  const narrow = useNarrow()                    // 휴대폰 — 고객사별 발주 · 입고 확인만 (v4.152.1)
  const [mStat, setMStat] = useState('open')    // 휴대폰 — open 미입고 · done 입고 완료 · all 전체 (v4.152.1)
  useEffect(() => { if (narrow && tab !== 'po') setTab('po') }, [narrow])   // eslint-disable-line react-hooks/exhaustive-deps
  // 일괄 삭제 확인 — '삭제' 를 직접 쳐야 진행된다
  const [delAsk, setDelAsk] = useState(false)
  const [dueReq, setDueReq] = useState(null)   // 협력사 납기 회신 요청 창 (v4.184.0)
  const [delWord, setDelWord] = useState('')
  // 여러 칸 차례 정렬 (v4.114.1) — 먼저 누른 칸이 먼저. 예) 구매처 → 요청납기 = 구매처끼리 묶고 그 안에서 납기 순
  const [sorts, setSorts] = useRemember('po.sorts', [], (v) => Array.isArray(v) && v.every((x) => x && typeof x.key === 'string'))   // [{key, dir}]
  const [bulkOrderDate, setBulkOrderDate] = useState('')
  const [bulkPromiseDate, setBulkPromiseDate] = useState('')
  const [dueDlg, setDueDlg] = useState(null)        // 납기 바꾸기 창 — 대상 발주들 (v4.98.0)
  const [showScore, setShowScore] = useState(false) // 협력사 성적표
  const [lines, setLines] = useState([])  // 다품목 담기
  const [priceRows, setPriceRows] = useState(null)   // 시세 창 (v4.267.0)
  const [showBulk, setShowBulk] = useState(false)
  const [ask, confirmEl] = useConfirm()   // 확인 · 알림 창 (v4.104.0)
  const [bulkText, setBulkText] = useState('')
  const [showBom, setShowBom] = useState(false)
  const [bomProject, setBomProject] = useState(null)
  const [bomProjSearch, setBomProjSearch] = useState('')
  const [procOnly, setProcOnly] = useState(true)
  const [bomQtys, setBomQtys] = useState({})
  const [bomUnits, setBomUnits] = useState(1)  // 상위품번 제작 대수
  const [bomChecked, setBomChecked] = useState({})
  // 현황
  const [hFrom, setHFrom] = useState(monthAgoStr())
  const [hTo, setHTo] = useState(todayISO())
  const [hQuery, setHQuery] = useState({ from:monthAgoStr(), to:todayISO() })
  const [hItem, setHItem] = useState('')
  const [proposalMeta, setProposalMeta] = useState({})  // po.id -> {pay, note}
  const [overview, setOverview] = useState('')
  const [propSort, setPropSort] = useState({ key:null, dir:'asc' })

  const { data: cs } = useCustomer(csCode)
  const { data: vendors=[] } = useQuery({ queryKey:['vendors'], queryFn:fetchVendors })
  const vendorMap = Object.fromEntries(vendors.map(v => [v.id, v]))
  const curVendor = vendorMap[selVendor]
  const isForeign = !!curVendor?.is_foreign
  const markup = Number(curVendor?.markup) || 1.2
  const { data: purchases=[], isLoading, error } = useQuery({
    queryKey:['purchase',cs?.id], queryFn:()=>fetchPurchases(cs?.id), enabled:!!cs?.id,
  })
  // 📱 휴대폰 「입고 완료」 — 다 들어온 발주 (최근 120일 발주분 · v4.152.1). 진행 중 목록엔 완료가 빠져 있어서 따로 받는다
  const { data: donePOs=[], isLoading: doneLoading } = useQuery({
    queryKey:['purchaseDone',cs?.id], enabled:!!cs?.id && narrow && mStat!=='open', staleTime: 60*1000,
    queryFn: async () => {
      const from = ymdKST(new Date(Date.now() - 120*86400000))
      return (await fetchAll(() => supabase.from('purchase_orders')
        .select('*, items!purchase_orders_item_id_fkey(std_code,name,type,manufacturer,manufacturer_code,unit), vendors(name)')
        .eq('customer_id', cs.id).eq('order_type','purchase').eq('status','완료').gte('order_date', from)
        .order('order_date', { ascending: false }).order('id'))) || []
    },
  })
  const { data: history=[], isLoading:histLoading } = useQuery({
    queryKey:['purchaseHist',cs?.id,hQuery],
    queryFn:()=>fetchPurchaseHistory(cs?.id, hQuery.from, hQuery.to),
    enabled:!!cs?.id && tab==='history',
  })
  const { rowProps } = useRowSelect(setChecked)
  useEffect(() => {
    if (!madeIds.size) return
    setChecked(Object.fromEntries([...madeIds].map(id => [id, true])))
    setSp({}, { replace: true })   // 새로고침해도 다시 걸리지 않게 주소에서 뺀다
  }, [])   // eslint-disable-line react-hooks/exhaustive-deps

  const propItemIds = useMemo(()=>[...new Set(purchases.filter(p=>checked[p.id]).map(p=>p.item_id).filter(Boolean))], [purchases, checked])
  const { data: projHist={} } = useQuery({
    queryKey:['projHist', propItemIds.slice().sort().join(',')],
    queryFn: async () => {
      const { data } = await supabase.from('purchase_orders')
        .select('item_id, order_date, projects(code,name)')
        .in('item_id', propItemIds).not('project_id','is',null).order('order_date',{ascending:false}).order('id', { ascending: true })
      const map={}
      ;(data||[]).forEach(r=>{ if(!r.projects?.code) return; (map[r.item_id]=map[r.item_id]||[]).push(r.projects.code) })
      Object.keys(map).forEach(k=>{ map[k]=[...new Set(map[k])] })
      return map
    },
    enabled: tab==='proposal' && propItemIds.length>0,
  })
  const { data: projects=[] } = useQuery({
    queryKey:['pp-projects', cs?.id],
    queryFn: async () => { const { data } = await supabase.from('projects').select('id,code,name,rev').eq('customer_id', cs?.id).order('code'); return data||[] },
    enabled: !!cs?.id,
  })
  // 제품 1대당 실제 소요 — 상위 수량을 곱해 내려간다 (부족자재와 같은 규칙, 수량 0 상위 밑은 0)
  const { data: bomData, isLoading:bomLoading, error: bomErr } = useQuery({
    queryKey:['pp-bom', cs?.id, bomProject?.id],
    queryFn: () => fetchProjectProcRows(cs?.id, bomProject?.id),
    enabled: !!cs?.id && !!bomProject?.id,
  })
  const bomRows = bomData?.rows || []
  // 상위 도번 REV — 포털 BOM REV vs 수주대장 진행 중 PO 의 지금 Rev (SREV, 비면 BREV) (v4.304.0)
  const { data: topRev, isLoading: topRevLoading, error: topRevErr } = useQuery({
    queryKey:['pp-toprev', bomProject?.id, cs?.code],
    // 고른 뒤 다른 곳에서 REV 가 바뀌었을 수 있어 지금 목록의 줄로 본다
    queryFn: () => fetchTopRevCheck(projects.find(x=>x.id===bomProject.id) || bomProject, cs?.code || ''),
    enabled: !!bomProject?.id,
  })

  // 시세 창 열기 — 품목 정보(제조사품번 · 매입가 · 단위)는 그때 다시 읽는다 (v4.267.0)
  async function openPrice(list) {
    const ids = [...new Set(list.map(l => l.id).filter(Boolean))]
    try {
      const m = new Map()
      for (let i = 0; i < ids.length; i += 150) {
        const { data, error } = await supabase.from('items').select('id,std_code,name,unit,manufacturer,manufacturer_code,purchase_price').in('id', ids.slice(i, i + 150))
        if (error) throw error
        ;(data || []).forEach(x => m.set(x.id, x))
      }
      const by = new Map()
      list.forEach(l => {
        const it = m.get(l.id)
        const mpn = String(it?.manufacturer_code || l.mpn || '').trim()
        if (!mpn) return
        const k = l.id ? `i${l.id}` : `t${mpn.toUpperCase()}`
        const q = Number(l.qty) || 0
        if (by.has(k)) { by.get(k).qty += q; return }
        by.set(k, { key: k, code: it?.std_code || l.code || '', name: it?.name || l.name || '', unit: it?.unit || '', mfr: it?.manufacturer || l.mfr || '', mpn, qty: q, price: Number(it?.purchase_price) > 0 ? Number(it.purchase_price) : null, note: '' })
      })
      const all = [...by.values()].map(r => ({ ...r, qty: Math.max(1, r.qty) }))
      if (!all.length) { toastError('제조사품번이 있는 품목이 없습니다'); return }
      if (all.length > MAX_PARTS) toastError(`한 번에 ${MAX_PARTS}품목까지 — 앞에서부터 ${MAX_PARTS}품목만 조회합니다`)
      setPriceRows(all.slice(0, MAX_PARTS))
    } catch (e) { toastError('품목을 읽지 못했습니다: ' + e.message) }
  }

  const saveMut = useMutation({
    mutationFn: async (data) => {
      // 발주번호를 비워두면 자동 부여한다.
      //   같은 업체·같은 발주일 건이 이미 있으면 그 번호를 재사용해 한 발주서로 묶는다.
      //   (ecount 에 등록할 때 이 번호를 그대로 쓰면 양쪽이 맞춰진다)
      let poNum = data.po_number?.trim() || null
      // v4.253.0 — 발주번호는 이카운트 번호. 비워 두면 「⚡ 이카운트로 보내기」 때 이카운트 번호가 들어간다 (자동 번호 · 같은 발주서 번호 재사용 안 함)
      const payload = { vendor_id:selVendor||null, po_number:poNum, type:data.type, qty_ordered:Number(data.qty_ordered), order_date:data.order_date||null, promise_date:data.promise_date||null, unit_price:data.unit_price?Number(data.unit_price):null, memo:data.memo||null,
        unit_price_fx: isForeign && fxPrice ? Number(fxPrice) : null,
        fx_rate: isForeign && fxRate ? Number(fxRate) : null,
        fx_currency: isForeign ? (curVendor?.currency || 'USD') : null }
      if (editId) {
        // 이미 받은 양보다 적게 고치면 남은 수량이 음수가 되고 상태가 꼬인다.
        const cur = must(await supabase.from('purchase_orders').select('qty_received').eq('id', editId).maybeSingle(), '입고량 확인')
        const rec = Number(cur?.qty_received) || 0
        if (payload.qty_ordered < rec) throw new Error(`이미 ${rec.toLocaleString()}개 입고됐습니다. 발주수량을 그보다 적게 할 수 없습니다.`)
        // 요청 납기를 바꾸면 사유 · 이력을 남긴다 (v4.98.0) — 협력사가 바꾼 날짜는 「변경 납기」로
        const dueChanged = (data.promise_orig||'') !== (data.promise_date||'')
        if (dueChanged && !String(data.need_reason||'').trim()) throw new Error('요청 납기를 바꾸면 사유를 넣으세요. 협력사가 바꾼 날짜라면 목록의 「＋ 변경 납기」로 남기세요.')
        const upd = { ...payload }
        if (dueChanged) delete upd.promise_date
        const{error}=await supabase.from('purchase_orders').update(upd).eq('id',editId); if(error) throw error
        if (dueChanged) {
          const r = await supabase.rpc('pm_po_set_need_date', { p_ids:[editId], p_date:data.promise_date||null, p_reason:String(data.need_reason).trim() })
          if (r.error) {
            // SQL 전이면 예전처럼 바로 고친다 (이력 없음)
            if (r.error.code==='PGRST202'||r.error.code==='42883') { const r2 = await supabase.from('purchase_orders').update({ promise_date:data.promise_date||null }).eq('id',editId); if (r2.error) throw r2.error }
            else throw r.error
          }
        }
      }
      else await createPurchaseOrders([{ ...payload, customer_id: cs?.id, item_id: selItem?.id }], { log: '구매발주 등록', customerName: cs?.name })
    },
    onSuccess:()=>{ qc.invalidateQueries(['purchase']); setForm(freshForm()); setSelItem(null); setSelVendor(''); setVendorSearch(''); setShowForm(false); setEditId(null) },
    onError:(e)=>toastError('저장 실패: '+e.message),
  })
  const buildInsert = (ln) => ({
    customer_id: cs?.id, item_id: ln.item_id, vendor_id: ln.vendor_id||null,
    po_number: ln.po_number?.trim()||null, type: ln.type, qty_ordered: Number(ln.qty_ordered),
    order_date: ln.order_date||null, promise_date: ln.promise_date||null,
    unit_price: ln.unit_price?Number(ln.unit_price):null, memo: ln.memo||null,
    unit_price_fx: ln.unit_price_fx ?? null,
    fx_rate: ln.fx_rate ?? null,
    fx_currency: ln.fx_currency ?? null,
    // 가공물 도면 REV — 「제품 BOM 에서 불러오기」로 담은 줄만 있다 (이카운트 규격에 「REV C」)
    ...(ln.item_rev ? { item_rev: ln.item_rev } : {}),
  })   // order_type·status·qty_received 는 createPurchaseOrders 가 채운다
  const saveMultiMut = useMutation({
    mutationFn: async (rows) => createPurchaseOrders((await assignPoNumbers(rows)).map(buildInsert), { log: '구매발주 다품목 등록', customerName: cs?.name }),
    onSuccess:(res)=>{ if (res?.skipped) toastError(`수량이 0 인 ${res.skipped}줄은 빼고 등록했습니다`); qc.invalidateQueries(['purchase']); setLines([]); setForm(EMPTY); setSelItem(null); setSelVendor(''); setVendorSearch(''); setItemSearch(''); setShowForm(false) },
    onError:(e)=>toastError('저장 실패: '+e.message),
  })
  // 선택한 건 일괄 삭제.
  //   ⚠ 되돌릴 수 없어 확인창에 '삭제' 를 직접 치게 한다.
  //     체크가 여러 건 걸린 채로 잘못 누르면 한꺼번에 날아가기 때문이다.
  const [delProg, setDelProg] = useState(null)
  const bulkDelMut = useMutation({
    mutationFn: async (ids) => {
      const onProg = (done, total) => setDelProg(`${done}/${total}`)
      // 이미 입고가 잡힌 건은 지우지 않는다. 재고·매입이 어긋난다.
      const rows = purchases.filter(p => ids.includes(p.id))
      const received = rows.filter(p => Number(p.qty_received) > 0)
      if (received.length) {
        throw new Error(`입고가 잡힌 건이 ${received.length}건 있습니다 — ` +
          received.slice(0, 3).map(p => p.po_number || p.items?.std_code).join(', ') +
          (received.length > 3 ? ' 외' : '') + '. 먼저 입고를 취소하세요.')
      }
      // ⚠ 한 번에 다 보내면 URL 이 너무 길어 서버가 400 으로 거부한다.
      //   1,229건이면 45,000자가 넘는다. 100건씩 나눠 보낸다.
      for (let i = 0; i < ids.length; i += 100) {
        const chunk = ids.slice(i, i + 100)
        const { error } = await supabase.from('purchase_orders').delete().in('id', chunk)
        if (error) throw new Error(`${i + 1}번째부터 실패: ${error.message}`)
        onProg?.(Math.min(i + chunk.length, ids.length), ids.length)
      }
      logActivity('delete', 'purchase_orders', `${ids.length}건`,
        rows.slice(0, 5).map(p => `${p.items?.std_code || ''} ${p.vendors?.name || ''}`).join(' / ')
        + (rows.length > 5 ? ` 외 ${rows.length - 5}건` : ''), null, cs?.name)
      return ids.length
    },
    onSuccess: (n) => {
      setDelAsk(false); setDelWord(''); setChecked({}); setDelProg(null)
      qc.invalidateQueries(['purchase'])
      toastSuccess(`${n}건 삭제`)
    },
    onError: (e) => { setDelProg(null); toastError('삭제 실패: ' + e.message) },
  })

  const deleteMut = useMutation({
    mutationFn:async(id)=>{
      const po = purchases.find(p=>p.id===id)
      // 입고가 잡힌 발주를 지우면 재고 · 매입 이력이 주인 없이 남는다. (일괄 삭제와 같은 규칙)
      //   화면 값이 옛것일 수 있어 DB 에서 다시 읽는다.
      const cur = must(await supabase.from('purchase_orders').select('qty_received').eq('id', id).maybeSingle(), '입고량 확인')
      if (Number(cur?.qty_received) > 0) throw new Error(`이미 ${Number(cur.qty_received).toLocaleString()}개 입고된 발주입니다. 먼저 입고를 취소하세요.`)
      const{error}=await supabase.from('purchase_orders').delete().eq('id',id); if(error) throw error
      logActivity('delete','purchase_orders', po?.po_number || id,
        `${po?.items?.std_code||''} ${po?.vendors?.name||''} ${(po?.qty_ordered||0).toLocaleString()}개`, null, cs?.name)
    },
    onSuccess:()=>qc.invalidateQueries(['purchase']),
    onError:(e)=>toastError('삭제 실패: ' + e.message),
  })
  // 일괄 바꾸기 되돌리기 (v4.191.0) — 발주번호 부여 · 발주일자 변경은 고른 줄 전부를 덮어써서, 잘못 누르면 원래 값을 알 수 없었다
  //   누른 순간의 값을 기억해 두었다가 6초 안에 「되돌리기」를 누르면 줄마다 원래 값으로
  const snack = useUndoSnack(6000)
  const undoField = async (field, prev, label) => {
    const by = new Map()
    prev.forEach(([id, v]) => { const k = v == null ? '\u0000' : String(v); if (!by.has(k)) by.set(k, { v: v ?? null, ids: [] }); by.get(k).ids.push(id) })
    for (const g of by.values()) {
      for (let i = 0; i < g.ids.length; i += 100) {
        const { error } = await supabase.from('purchase_orders').update({ [field]: g.v }).in('id', g.ids.slice(i, i + 100))
        if (error) throw error
      }
    }
    logActivity('update', 'purchase_orders', null, `${label} 되돌림 ${prev.length}건`, null, cs?.name)
    qc.invalidateQueries(['purchase'])
  }
  const prevOf = (ids, field) => { const m = new Map(purchases.map((p) => [p.id, p[field] ?? null])); return ids.map((id) => [id, m.get(id) ?? null]) }
  // 🔖 이카운트에서 직접 발행한 번호 넣기 (v4.271.0) — 빈 줄에만. 보내기는 「⚡ 이카운트로 보내기」가 기본이다
  const [poNoBusy, setPoNoBusy] = useState(false)
  async function putPoNo(rows) {
    if (poNoBusy) return
    const blank = rows.filter(r => !String(r.po_number || '').trim()), has = rows.length - blank.length
    if (!blank.length) { toastError(`고른 ${rows.length}줄에 이미 발주번호가 있습니다`); return }
    const vs = [...new Set(blank.map(r => r.vendor_id || ''))]
    if (vs.length > 1) { toastError('업체가 다른 줄이 섞여 있습니다 — 이카운트 발주서 한 장은 한 업체입니다'); return }
    const vName = (r) => r.vendors?.name || vendorMap[r.vendor_id]?.name || '업체 없음'
    const r = await ask({
      title: `${vName(blank[0])} ${blank.length}줄에 이카운트 번호를 넣을까요?`,
      desc: '이카운트에서 직접 발행한 발주서 번호를 적습니다. 넣은 줄은 「⚡ 이카운트로 보내기」에서 빠집니다.' + (has ? ` (이미 번호가 있는 ${has}줄은 그대로)` : ''),
      items: blank.slice(0, 6).map(x => `${x.items?.std_code || ''} × ${Number(x.qty_ordered || 0).toLocaleString()} · 발주 ${x.order_date || '-'}`), more: Math.max(0, blank.length - 6),
      okText: '🔖 번호 넣기',
      input: { rows: 1, label: '이카운트 발주번호', required: true, placeholder: '예) 2026/12/01 -23', validate: (v) => (isEcountPoNo(v) && portalPoNo(v) ? '' : '「2026/12/01 -23」 모양으로 적어 주세요') },
    })
    if (!r?.value) return
    const no = portalPoNo(r.value)
    if (!isEcountPoNo(r.value) || !no) { toastError('번호 모양이 다릅니다 — 「2026/12/01 -23」 처럼 적어 주세요'); return }
    setPoNoBusy(true)
    const ids = blank.map(x => x.id)
    try {
      // 보내는 중인 줄이면 이카운트가 준 번호와 겹친다 · 다른 업체가 쓰는 번호도 막는다
      const { data: jobs, error: e1 } = await supabase.from('pm_ecount_jobs').select('payload->slips').eq('kind', 'po').in('status', ['wait', 'run'])
      if (e1) throw e1
      const busyIds = new Set((jobs || []).flatMap(j => (j.slips || []).flatMap(x => x.refs || [])))
      if (ids.some(id => busyIds.has(id))) { toastError('지금 이카운트로 보내는 중인 줄이 있습니다 — 끝난 뒤 다시 하세요'); return }
      const { data: same, error: e2 } = await supabase.from('purchase_orders').select('id,vendor_id,vendors(name)').in('po_number', [no, no.replace(' ', ''), no.replace(' -', '- '), no.replace(/[/ ]/g, '')]).limit(200)
      if (e2) throw e2
      const oth = (same || []).find(x => (x.vendor_id || '') !== vs[0])
      if (oth) { toastError(`${no} 는 이미 ${oth.vendors?.name || '다른 업체'} 발주에 있습니다`); return }
      if (same?.length && !(await ask({ title: `${no} 는 이미 ${same.length}줄에 있습니다`, desc: '같은 발주서에 줄을 더하는 것이면 넣으세요.', okText: '그대로 넣기' }))) return
      const done = []
      for (let i = 0; i < ids.length; i += 100) {
        const { data, error } = await supabase.from('purchase_orders').update({ po_number: no }).in('id', ids.slice(i, i + 100)).or('po_number.is.null,po_number.eq.""').select('id')
        if (error) { if (done.length) toastError(`${done.length}줄만 들어갔습니다`); throw error }
        done.push(...(data || []).map(x => x.id))
      }
      if (!done.length) { toastError('넣은 줄이 없습니다 — 그 사이 번호가 들어갔거나 권한이 없습니다'); return }
      logActivity('update', 'purchase_orders', no, `이카운트 번호 직접 넣기 ${done.length}건`, null, cs?.name)
      setChecked({})
      snack.show(`${no} — ${done.length}줄에 넣음${done.length < ids.length ? ` · ${ids.length - done.length}줄은 그대로` : ''}`, async () => {
        let n = 0
        for (let i = 0; i < done.length; i += 100) {
          const { data, error } = await supabase.from('purchase_orders').update({ po_number: null }).in('id', done.slice(i, i + 100)).eq('po_number', no).select('id')
          if (error) throw error
          n += (data || []).length
        }
        logActivity('update', 'purchase_orders', no, `이카운트 번호 직접 넣기 되돌림 ${n}건`, null, cs?.name)
        qc.invalidateQueries(['purchase'])
        if (n < done.length) throw new Error(`${done.length}줄 중 ${n}줄만 되돌아갔습니다`)
      })
    } catch (e) { toastError('번호를 넣지 못했습니다: ' + e.message) }
    finally { setPoNoBusy(false); qc.invalidateQueries(['purchase']) }
  }
  const bulkDateMut = useMutation({
    mutationFn:async({ids,field,value})=>{
      const prev = prevOf(ids, field)
      for (let i = 0; i < ids.length; i += 100) {
        const{error}=await supabase.from('purchase_orders').update({[field]:value||null}).in('id',ids.slice(i, i + 100)); if(error) throw error
      }
      logActivity('update','purchase_orders', null,
        `${field==='promise_date'?'납기':'발주일'} 일괄 변경 ${ids.length}건 → ${value||'(비움)'}`, null, cs?.name)
      return { prev, field, value }
    },
    onSuccess:(r)=>{ qc.invalidateQueries(['purchase']); setBulkOrderDate(''); setBulkPromiseDate(''); setChecked({})
      const label = r.field==='promise_date'?'납기':'발주일자'
      snack.show(`${label} ${r.prev.length}건 → ${r.value||'(비움)'}`, () => undoField(r.field, r.prev, `${label} 변경`)) },
    onError:(e)=>toastError('저장 실패: '+e.message),
  })

  function addLine() {
    if (!selItem || !form.qty_ordered) { toastError('품목을 고르고 수량을 넣어 주세요'); return }
    setLines(prev => {
      const idx = prev.findIndex(l => l.item_id === selItem.id)
      if (idx >= 0) {
        const next = [...prev]
        next[idx] = { ...next[idx],
          qty_ordered: Number(next[idx].qty_ordered||0) + Number(form.qty_ordered||0),
          unit_price: form.unit_price || next[idx].unit_price,
          memo: form.memo || next[idx].memo }
        return next
      }
      return [...prev, {
        item_id: selItem.id, name: selItem.name, std_code: selItem.std_code,
        maker: selItem.manufacturer || '', makerPn: selItem.manufacturer_code || '',
        // 해외 발주는 달러 단가와 환율을 함께 남긴다. 원화만으로는 역산이 안 된다.
        unit_price_fx: isForeign && fxPrice ? Number(fxPrice) : null,
        fx_rate: isForeign && fxRate ? Number(fxRate) : null,
        fx_currency: isForeign ? (curVendor?.currency || 'USD') : null,
        vendor_id: selVendor||null, vendorName: vendors.find(v=>v.id===selVendor)?.name||'',
        type: selItem.type||form.type, qty_ordered: form.qty_ordered, unit_price: form.unit_price,
        order_date: form.order_date, promise_date: form.promise_date, po_number: form.po_number, memo: form.memo,
      }]
    })
    setSelItem(null); setItemSearch(''); setItemResults([])
    setFxPrice('')
    setForm(prev => ({ ...prev, qty_ordered:'', unit_price:'', memo:'' }))
  }
  // 붙여넣은 품목코드 → 품목. 기준코드 → 「고객사접두-코드」 → 고객사 품번 순으로 찾는다.
  async function findItemsByCode(codes) {
    const SEL = 'id,std_code,name,type,purchase_price,vendor_id,manufacturer,manufacturer_code,vendors(name)'
    const byCode = {}
    const chunks = (arr) => { const o = []; for (let i = 0; i < arr.length; i += 200) o.push(arr.slice(i, i + 200)); return o }
    for (const part of chunks(codes)) {
      const a = must(await supabase.from('items').select(SEL).in('std_code', part), '품목 찾기') || []
      a.forEach(it => { byCode[it.std_code] = it })
    }
    const csc = String(cs?.code || '').toUpperCase()
    const pre = csc === 'CSK' ? 'CS' : csc
    let left = codes.filter(c => !byCode[c])
    if (pre && left.length) {
      for (const part of chunks(left)) {
        const b = must(await supabase.from('items').select(SEL).in('std_code', part.map(c => `${pre}-${c}`)), '품목 찾기') || []
        b.forEach(it => { byCode[it.std_code.slice(pre.length + 1)] = it })
      }
    }
    left = codes.filter(c => !byCode[c])
    if (left.length && cs?.id) {
      const map = {}
      for (const part of chunks(left)) {
        const c3 = must(await supabase.from('customer_item_codes').select('customer_code,item_id')
          .eq('customer_id', cs.id).in('customer_code', part), '고객사 품번 찾기') || []
        c3.forEach(r => { (map[r.customer_code] = map[r.customer_code] || new Set()).add(r.item_id) })
      }
      const one = Object.entries(map).filter(([, ids]) => ids.size === 1)   // 여러 품목에 걸리는 코드는 쓰지 않는다
      const ids = one.map(([, s]) => [...s][0])
      for (const part of chunks(ids)) {
        const its = must(await supabase.from('items').select(SEL).in('id', part), '품목 찾기') || []
        one.forEach(([code, set]) => { const it = its.find(x => set.has(x.id)); if (it) byCode[code] = it })
      }
    }
    return byCode
  }
  async function addBulkPaste() {
    const { mode, rows: parsed, bad } = parsePoPaste(bulkText)
    if (!parsed.length) { if (bad.length) await ask({ title: '읽을 수 있는 줄이 없습니다', desc: '엑셀에서 품목코드 · 수량 칸을 같이 복사했는지 확인해 주세요.', items: bad.slice(0, 8), more: Math.max(0, bad.length - 8), okText: '확인', cancelText: null }); else toastError('붙여넣은 내용이 없습니다'); return }
    let byCode
    try { byCode = await findItemsByCode([...new Set(parsed.map(r => r.code))]) }
    catch (e) { toastError(e.message); return }
    const notFound = [], noVendor = [], failed = []

    if (mode === 'simple') {
      // 간단형 — 예전 그대로: 같은 품목은 수량을 합친다
      setLines(prev => {
        const next = [...prev]
        for (const r of parsed) {
          const it = byCode[r.code]
          if (!it) { notFound.push(r.code); continue }
          const qty = r.qty>0 ? r.qty : 1
          const price = r.price!=null ? r.price : (it.purchase_price ?? '')
          const idx = next.findIndex(l=>l.item_id===it.id)
          if (idx>=0) {
            next[idx] = { ...next[idx], qty_ordered: Number(next[idx].qty_ordered||0)+qty,
              unit_price: r.price!=null ? r.price : next[idx].unit_price }
          } else {
            next.push({ item_id:it.id, name:it.name, std_code:it.std_code,
              maker: it.manufacturer || '', makerPn: it.manufacturer_code || '',
              vendor_id: selVendor||it.vendor_id||null,
              vendorName: selVendor ? (vendors.find(v=>v.id===selVendor)?.name||'') : (it.vendors?.name||''),
              type: it.type||'자재', qty_ordered:qty, unit_price:price,
              order_date:form.order_date, promise_date:form.promise_date, po_number:form.po_number, memo:form.memo })
          }
        }
        return next
      })
    } else {
      // 발주서형 — 줄마다 따로 담는다 (입고요청일·메모가 다르면 다른 발주)
      const add = []
      for (const r of parsed) {
        const it = byCode[r.code]
        if (!it) { notFound.push(r.code); failed.push(r); continue }
        let v = null
        if (r.vendorName) {
          v = matchVendor(r.vendorName, vendors)
          if (!v) noVendor.push(r.vendorName)
        }
        const vendor_id = v?.id || (!r.vendorName ? (selVendor || it.vendor_id || null) : null)
        add.push({ item_id: it.id, name: it.name, std_code: it.std_code,
          maker: it.manufacturer || '', makerPn: it.manufacturer_code || '',
          vendor_id, vendorName: v?.name || (vendor_id ? (vendors.find(x=>x.id===vendor_id)?.name||'') : ''),
          type: it.type || '자재', qty_ordered: r.qty,
          unit_price: r.price != null ? r.price : (it.purchase_price ?? ''),
          order_date: r.orderDate || form.order_date, promise_date: r.promiseDate || form.promise_date || '',
          po_number: form.po_number, memo: r.memo || form.memo,
          vendorRaw: r.vendorName || '',   // 시트에 적힌 업체 이름 — 한 줄을 고치면 같은 이름 줄도 따라간다
          _autoPo: true })                 // 저장할 때 업체·발주일·입고요청일로 발주번호를 묶어 매긴다
      }
      setLines(prev => [...prev, ...add])
    }

    // 못 찾은 줄만 붙여넣기 칸에 남긴다 — 고쳐서 다시 담으면 된다
    if (mode === 'ecount' && failed.length) {
      const src = bulkText.split(/\r?\n/).filter(l => l.trim())
      const head = /품목코드|기준코드|입고요청|공급업체|발주일자/.test(src[0] || '') ? [src[0]] : []
      setBulkText([...head, ...failed.map(r => src[r.line - 1])].join('\n'))
    } else { setBulkText(''); setShowBulk(false) }

    const msg = []
    if (notFound.length) msg.push(`못 찾은 품목코드 ${notFound.length}건: ${[...new Set(notFound)].join(', ')}`)
    if (noVendor.length) msg.push(`못 찾은 공급업체 ${[...new Set(noVendor)].join(', ')} — 그 줄은 「업체없음」으로 담았습니다. 목록에서 골라 주세요`)
    if (bad.length) msg.push(...bad)
    // 결과는 창으로 — 못 찾은 코드가 길어 알림 한 줄로는 다 안 보인다 (v4.104.0)
    if (msg.length) await ask({ title: '붙여넣기 — 확인할 것', desc: '나머지 줄은 목록에 담았습니다.', items: msg, okText: '확인', cancelText: null })
  }
  function submitForm() {
    if (editId) { saveMut.mutate(form); return }
    const cur = (selItem && form.qty_ordered) ? [{
      item_id:selItem.id, vendor_id:selVendor||null, type:selItem.type||form.type, qty_ordered:form.qty_ordered,
      unit_price:form.unit_price, order_date:form.order_date, promise_date:form.promise_date,
      po_number:form.po_number, memo:form.memo,
    }] : []
    const all = [...lines, ...cur]
    if (!all.length) { toastError('담은 품목이 없습니다 — 품목을 고르고 수량을 넣어 주세요'); return }
    saveMultiMut.mutate(all)
  }
  const bomShown = useMemo(() => {
    // 판금만 = 분류 판금 · 「발주 시 판금」 표시 · 판금 업체(동신 · 정금 · 뉴엔) 품목
    const filtered = (bomRows||[]).filter(b => procOnly ? !!procReason(b.items) : true)
    const map = {}
    for (const b of filtered) {
      const id = b.item_id; if (!id) continue
      if (!map[id]) map[id] = { item_id:id, items:b.items, qty_per_unit:0, rev:b.rev||'' }
      map[id].qty_per_unit += Number(b.qty_per_unit)||0
    }
    return Object.values(map)
  }, [bomRows, procOnly])
  async function addBomToLines() {
    const picked = bomShown.filter(b => bomChecked[b.item_id])
    if (!picked.length) { toastError('담을 가공품을 체크하세요'); return }
    // 상위 도번 REV 가 수주 PO 와 안 맞거나 · 확인을 못 했으면 한 번 묻는다 (v4.304.0)
    if (!topRev || topRev.state !== 'ok') {
      const why = topRevErr ? `REV 확인 실패: ${topRevErr.message}`
        : !topRev ? 'REV 를 아직 확인하는 중입니다'
        : topRev.state === 'nocode' ? '제품 코드가 비어 있어 REV 를 맞춰 볼 수 없습니다'
        : topRev.state === 'nobom' ? `${bomProject?.code} 포털 BOM 에 REV 가 없습니다`
        : topRev.state === 'nopo' ? `${bomProject?.code} 진행 중인 수주(PO)가 수주대장에 없습니다 — BOM REV ${topRev.bomRev}`
        : `${bomProject?.code} BOM REV ${topRev.bomRev} 와 PO 지금 Rev 가 다르거나 비어 있습니다`
      const bad = (topRev?.open || []).filter(o => o.bad)
      const ok = await ask({
        title: '상위 도번 REV 확인',
        desc: why + ' — 그래도 담을까요?',
        items: bad.slice(0, 8).map(o => `${o.po_no} ${o.line} · 지금 Rev ${o.srev||o.brev||'-'} (PO 낼 때 ${o.brev||'-'}) · 잔량 ${o.left}${o.due?` · 납기 ${o.due}`:''}`),
        more: Math.max(0, bad.length - 8),
        okText: '그래도 담기',
      })
      if (!ok) return
    }
    const topVendorName = vendors.find(v=>v.id===selVendor)?.name || ''
    setLines(prev => {
      const next = [...prev]
      for (const b of picked) {
        const qty = bomQtys[b.item_id] ?? Math.round((b.qty_per_unit||0)*bomUnits) ?? 1
        const vId = selVendor || b.items?.vendor_id || null
        const vName = selVendor ? topVendorName : (b.items?.vendors?.name||'')
        const idx = next.findIndex(l => l.item_id===b.item_id)
        if (idx>=0) {
          next[idx] = { ...next[idx], qty_ordered: Number(next[idx].qty_ordered||0)+Number(qty||0) }
        } else {
          next.push({
            item_id:b.item_id, name:b.items?.name, std_code:b.items?.std_code,
            maker: b.items?.manufacturer || '', makerPn: b.items?.manufacturer_code || '',
            vendor_id:vId, vendorName:vName, type:'가공', item_rev: b.rev || null,
            qty_ordered:qty, unit_price: b.items?.purchase_price ?? '',
            order_date:form.order_date, promise_date:form.promise_date, po_number:form.po_number,
            memo: bomProject?.code?`[${bomProject.code}]`:'',
          })
        }
      }
      return next
    })
    setBomChecked({}); setShowBom(false)
  }
  function updateLine(i, field, value) {
    setLines(prev => {
      const raw = prev[i]?.vendorRaw
      // 붙여넣기로 담은 줄의 업체를 바꾸면, 시트에 같은 업체로 적힌 줄도 같이 바꾼다
      //   (「세봉」「(주)세봉」처럼 쓰는 방식이 달라도 같은 업체면 같이)
      if (field === 'vendor_id' && raw) {
        const k = vkey(raw)
        const n = prev.filter(l => l.vendorRaw && vkey(l.vendorRaw) === k).length
        if (n > 1) toastSuccess(`시트에 「${raw}」로 적힌 ${n}줄을 같이 바꿨습니다`)
        return prev.map(l => (l.vendorRaw && vkey(l.vendorRaw) === k) ? { ...l, vendor_id: value } : l)
      }
      return prev.map((l,j)=> j===i ? {...l, [field]: value} : l)
    })
  }
  async function exportStatusExcel() {
    try {
      const XLSX = await import('xlsx')   // 누를 때만 받는다 (v4.288.0)
      const rows = sorted
      if (!rows.length) { toastError('내보낼 현황이 없습니다'); return }
      const header = ['발주일자','코드','품명','제조사','제조사품번','발주수량','미입고수량','단가','공급가','납기약속일','상태','업체확인일자']
      const aoa = [header]
      for (const p of rows) {
        aoa.push([
          p.order_date||'', p.items?.std_code||'', p.items?.name||'', p.items?.manufacturer||'', poMpn(p),
          Number(p.qty_ordered)||0, Number(p.qty_remaining)||0, Number(p.unit_price)||0, (Number(p.qty_ordered)||0)*(Number(p.unit_price)||0),
          dueOf(p), p.isDelayed?'지연':'진행중', ''
        ])
      }
      const ws = XLSX.utils.aoa_to_sheet(aoa)
      ws['!cols'] = [{wch:11},{wch:14},{wch:28},{wch:14},{wch:16},{wch:10},{wch:11},{wch:11},{wch:13},{wch:11},{wch:9},{wch:14}]
      ws['!autofilter'] = { ref: `A1:L${aoa.length}` }
      const R = XLSX.utils.decode_range(ws['!ref'])
      const numCols = new Set([5,6,7,8])
      for (let r=1; r<=R.e.r; r++) {
        for (const c of numCols) {
          const cell = ws[XLSX.utils.encode_cell({r,c})]
          if (cell && typeof cell.v === 'number') cell.z = '#,##0'
        }
      }
      const wb = XLSX.utils.book_new()
      XLSX.utils.book_append_sheet(wb, ws, '발주현황')
      const tag = (search||'').trim() ? `_${search.trim().replace(/[\\/:*?"<>|]/g,'')}` : ''
      XLSX.writeFile(wb, `발주현황${tag}_${todayISO()}.xlsx`)
    } catch (e) {
      toastError('엑셀 생성 오류: ' + (e?.message || e))
    }
  }
  function handleEdit(p) {
    setForm({po_number:p.po_number||'',type:p.type,qty_ordered:p.qty_ordered,order_date:p.order_date||'',promise_date:p.promise_date||'',unit_price:p.unit_price||'',memo:p.memo||'',promise_orig:p.promise_date||'',need_reason:''})
    setSelVendor(p.vendor_id||''); setVendorSearch(vendors.find(v=>v.id===p.vendor_id)?.name||''); setSelItem(p.items?{id:p.item_id,name:p.items.name,std_code:p.items.std_code}:null)
    setItemSearch(p.items?.name||''); setEditId(p.id); setShowForm(true)
    // 해외 업체 발주는 외화 단가 · 환율을 같이 불러온다. 안 그러면 저장할 때 비어서 지워진다.
    setFxPrice(p.unit_price_fx != null ? String(p.unit_price_fx) : '')
    if (p.fx_rate != null) setFxRate(String(p.fx_rate))
    setTimeout(()=>document.getElementById('po-form')?.scrollIntoView({behavior:'smooth',block:'center'}), 60)
  }
  // 품목 검색 — 한 글자마다 DB 를 때리면 타이핑이 밀린다.
  // 입력은 즉시 반영하고, 조회는 입력이 멈춘 뒤 한 번만.
  // 이전 요청이 늦게 도착해 결과를 덮어쓰지 않도록 순번으로 막는다.
  const itemSearchTimer = useRef(null)
  const itemSearchSeq = useRef(0)
  async function searchItems(val) {
    setItemSearch(val)
    clearTimeout(itemSearchTimer.current)
    if (val.trim().length < 1) { setItemResults([]); return }
    const seq = ++itemSearchSeq.current
    itemSearchTimer.current = setTimeout(async () => {
      const v = val.trim()
      const { data } = await supabase.from('items')
        .select('id,std_code,name,type,lt_weeks,vendor_id,manufacturer,manufacturer_code,purchase_price,unit,vendors(name)')
        .or(ilikeAny(['name', 'std_code', 'manufacturer', 'manufacturer_code', 'spec'], v))
        .limit(20)
      if (seq !== itemSearchSeq.current) return   // 더 최근 입력이 있으면 버린다
      // 같은 제조사품번에 코드가 여럿이고 그중 하나만 재고를 관리한다.
      //   어느 것에 발주해야 하는지 보이도록 재고·위치를 붙인다.
      try {
        const withStock = await attachStock(data || [])
        if (seq !== itemSearchSeq.current) return
        setItemResults(withStock)
      } catch {
        setItemResults(data || [])     // 재고를 못 붙여도 검색은 되게 한다
      }
    }, 250)
  }

  // 구매처 드롭다운 — 매 렌더마다 전체를 거르지 않도록
  const vendorFiltered = useMemo(() => {
    const v = vendorSearch.trim().toLowerCase()
    return v ? vendors.filter(x => x.name.toLowerCase().includes(v)) : vendors
  }, [vendors, vendorSearch])

  // 조회 조건이 바뀌면 표시 건수를 처음으로 되돌린다
  useEffect(() => { setVisibleCount(200) },
    [typeTab, dq, filterOrderDate, dueFilter, dueFrom, dueTo])

  const q = dq.trim().toLowerCase()
  // 검색 — 낱말 여러 개(모두 맞는 줄) · 띄어쓰기 · 하이픈 무시 (v4.152.0 · 「5100490」 · 「로이코 db25」)
  const qm = useMemo(() => matcher(q), [q])
  const poHay = (p) => { const it = p.items || {}; return [p.po_number, it.std_code, it.name, it.manufacturer, it.manufacturer_code, p.vendors?.name, p.projects?.code, p.memo] }
  // 납기 버튼 옆 건수 — 지남 · 7일 (다른 조건은 적용, 납기 조건만 빼고 센다 · v4.96.0)
  const dueCount = useMemo(() => {
    const t0 = new Date(); t0.setHours(0,0,0,0)
    let over = 0, d7 = 0, chase = 0, vchg = 0
    for (const p of purchases) {
      if (typeTab !== '전체' && p.type !== typeTab) continue
      if (filterOrderDate && (p.order_date||'').slice(0,10) !== filterOrderDate) continue
      const due = dueOf(p); if (!due) continue
      if (qm && !qm(poHay(p))) continue
      const days = Math.round((new Date(due) - t0) / 86400000)
      if (days < 0) over++; else if (days <= 7) d7++
      if (p.vendor_date && days >= 0) vchg++          // 변경 약속 — 협력사가 새 날짜를 줬고 아직 안 옴
    }
    return { over, d7, chase, vchg }
  }, [purchases, typeTab, filterOrderDate, qm])
  const filtered = useMemo(() => purchases.filter(p => {
    if (onlyMade) return madeIds.has(p.id)   // 방금 만든 것만 — 다른 조건은 보지 않는다
    if (typeTab !== '전체' && p.type !== typeTab) return false
    if (filterOrderDate && (p.order_date||'').slice(0,10) !== filterOrderDate) return false

    // 납기 필터 — 미입고 건만 대상 (이미 들어온 건 이월할 필요 없음)
    if (dueFilter) {
      const due = dueOf(p)
      if (!due) return false
      const today = new Date(); today.setHours(0,0,0,0)
      const d = new Date(due)
      const days = Math.round((d - today) / 86400000)
      if (dueFilter === 'over'  && !(days < 0)) return false
      if (dueFilter === 'chase' && !(days < 0)) return false              // (예전 단추 — 지금은 지남과 같다)
      if (dueFilter === 'vchg'  && !(days >= 0 && p.vendor_date)) return false
      if (dueFilter === 'd7'    && !(days >= 0 && days <= 7)) return false
      if (dueFilter === 'd14'   && !(days >= 0 && days <= 14)) return false
      if (dueFilter === 'month') {
        const ym = `${today.getFullYear()}-${String(today.getMonth()+1).padStart(2,'0')}`
        if (!due.startsWith(ym)) return false
      }
      if (dueFilter === 'next') {
        const n = new Date(today.getFullYear(), today.getMonth()+1, 1)
        const ym = `${n.getFullYear()}-${String(n.getMonth()+1).padStart(2,'0')}`
        if (!due.startsWith(ym)) return false
      }
      if (dueFilter === 'range') {
        if (dueFrom && due < dueFrom) return false
        if (dueTo   && due > dueTo)   return false
      }
    }
    if (!qm) return true
    return qm(poHay(p))
  }), [purchases, typeTab, filterOrderDate, qm, dueFilter, dueFrom, dueTo, onlyMade, madeIds])
  const today = todayISO()
  const sortVal = (p,k)=>({
    po_number:p.po_number||'', order_date:p.order_date||'', std_code:p.items?.std_code||'',
    mfg:p.items?.manufacturer||'', type:catOf(p.items), parent:p.projects?.code||'',
    lt:p.items?.lt_weeks||0, qty_ordered:p.qty_ordered||0, qty_received:p.qty_received||0,
    qty_remaining:p.qty_remaining||0, unit_price:p.unit_price||0,
    supply:(p.qty_ordered||0)*(p.unit_price||0), promise_date:dueOf(p),
    vendor:p.vendors?.name||'', memo:p.memo||'', status:p.isDelayed?1:0,
  }[k] ?? '')
  const NUM_SORT = ['lt','qty_ordered','qty_received','qty_remaining','unit_price','supply','status']
  const sorted = useMemo(() => sorts.length
    ? [...filtered].sort((a,b)=>{
        for (const s of sorts) {
          const va=sortVal(a,s.key), vb=sortVal(b,s.key)
          const c = NUM_SORT.includes(s.key) ? (Number(va)||0)-(Number(vb)||0) : String(va).localeCompare(String(vb),'ko')
          if (c) return s.dir==='asc'?c:-c
        }
        return (dueOf(a)||'9999').localeCompare(dueOf(b)||'9999')   // 다 같으면 받을 날 순
      })
    // 기본 차례도 받을 날 순 (서버는 요청 납기 순으로 준다 · v4.108.0). 날짜 없는 건 맨 뒤
    : [...filtered].sort((a,b)=>(dueOf(a)||'9999').localeCompare(dueOf(b)||'9999')), [filtered, sorts])   // eslint-disable-line react-hooks/exhaustive-deps
  // 머리글 누르기: 처음 → 그 칸을 다음 차례로 더함(▲) · 한 번 더 → ▼ · 또 한 번 → 그 칸만 뺌. 최대 3칸
  const onSort = k => setSorts(prev => {
    const i = prev.findIndex(s => s.key === k)
    if (i < 0) return [...prev.slice(0, 2), { key:k, dir:'asc' }]
    if (prev[i].dir === 'asc') return prev.map((s, j) => j === i ? { ...s, dir:'desc' } : s)
    return prev.filter((_, j) => j !== i)
  })
  const sortLabel = k => PO_COLS.flatMap(c => [c, ...(c.sub || [])]).find(c => c.key === k)?.label || k
  const checkedPOs = filtered.filter(p=>checked[p.id])
  // 📱 휴대폰 목록 (v4.152.1) — 조건 칩 없이 검색만. 미입고 = 진행 중 발주 (받을 날 빠른 순) · 입고 완료 = 최근 다 들어온 것 (발주일 최근 순)
  const mOpen = useMemo(() => (narrow ? purchases.filter(p => !qm || qm(poHay(p))) : []), [narrow, purchases, qm])
  const mDone = useMemo(() => (narrow ? donePOs.filter(p => !qm || qm(poHay(p))) : []), [narrow, donePOs, qm])
  const mRows = useMemo(() => (mStat === 'open' ? mOpen : mStat === 'done' ? mDone : [...mOpen, ...mDone]), [mStat, mOpen, mDone])
  // 언제 들어왔나 — 화면에 보이는 발주의 마지막 입고일
  const mIds = useMemo(() => mRows.slice(0, visibleCount).filter(p => Number(p.qty_received) > 0).map(p => p.id), [mRows, visibleCount])
  const { data: mInDate = {} } = useQuery({
    queryKey: ['purchaseLastIn', mIds.join(',')], enabled: narrow && mIds.length > 0, staleTime: 60 * 1000,
    queryFn: async () => {
      const out = {}
      for (let i = 0; i < mIds.length; i += 150) {
        const { data, error } = await supabase.from('stock_movements').select('po_id,movement_date').eq('movement_type', '입고').in('po_id', mIds.slice(i, i + 150))
        if (error) throw error
        ;(data || []).forEach(r => { if (!out[r.po_id] || String(r.movement_date) > String(out[r.po_id])) out[r.po_id] = r.movement_date })
      }
      return out
    },
  })
  // 발주 → 입고: 입고 화면을 고른 발주가 체크된 채로 연다 (잔량 있는 것만)
  function goInbound(list) {
    const ids = list.filter(p => Number(p.qty_remaining) > 0).map(p => p.id).slice(0, 200)
    if (!ids.length) { toastError('입고할 잔량이 있는 발주가 없습니다'); return }
    navigate(`/inbound?po=${ids.join(',')}`)
  }
  const histTotalSupply = history.reduce((a,r)=>a+(r.supply||0),0)
  const f = k => e => setForm(prev=>({...prev,[k]:e.target.value}))

  // ── 품의서 ──
  const PAYS = ['정기 결제','선급 결제','카드 결제','해외 송금']
  // 결제방식 우선순위: 품의서에서 직접 고른 값 > 협력사에 등록된 결제조건 > 카드 결제
  const payOf = (id) => {
    if (proposalMeta[id]?.pay) return proposalMeta[id].pay
    const po = purchases.find(p => p.id === id)
    const t = po?.vendors?.payment_terms
    return PAYS.includes(t) ? t : '카드 결제'
  }
  // 비고 — 품의서에서 고쳐 쓴 값 > 발주 메모 (가공물 발주의 [프로젝트] · 소요량 조회 몫 등이 그대로 따라온다 · v4.74.1)
  //   품의서에서 지우면(빈 칸) 빈 칸으로 둔다
  const noteOf = id => {
    const m = proposalMeta[id]
    if (m && m.note !== undefined) return m.note
    return purchases.find(p => p.id === id)?.memo || ''
  }
  const setMeta = (id,k,v) => setProposalMeta(prev=>({...prev,[id]:{...prev[id],[k]:v}}))
  // 매입이 잡히는 달은 결제방식마다 다르다.
  //   정기 결제만 물건이 들어와야(입고요청일) 매입이 된다.
  //   카드·선급·해외 송금은 물건보다 돈이 먼저 나가므로 발주일이다.
  const BY_ORDER_DATE = ['카드 결제', '선급 결제', '해외 송금']
  const propMonthOf = (p) => {
    const d = BY_ORDER_DATE.includes(payOf(p.id))
      ? (p.order_date || p.promise_date)
      : (p.promise_date || p.order_date)
    return (d || '').slice(0, 7)
  }
  const propMonths = [...new Set(checkedPOs.map(propMonthOf).filter(Boolean))].sort()
  const propSum = {}; PAYS.forEach(pay=>propSum[pay]={})
  checkedPOs.forEach(p=>{
    const m=propMonthOf(p); if(!m) return
    const amt=Math.round((p.qty_ordered||0)*(p.unit_price||0))
    propSum[payOf(p.id)][m]=(propSum[payOf(p.id)][m]||0)+amt
  })
  const propMonthTotal = m => PAYS.reduce((a,pay)=>a+(propSum[pay][m]||0),0)
  const propGrand = checkedPOs.reduce((a,p)=>a+Math.round((p.qty_ordered||0)*(p.unit_price||0)),0)
  const PROP_SORT = {
    '발주일자':p=>p.order_date||'', '입고요청일':p=>p.promise_date||'', '공급업체':p=>p.vendors?.name||'',
    '품목코드':p=>p.items?.std_code||'', '제조사':p=>p.items?.manufacturer||'', '제조사품번':p=>poMpn(p),
    '수량':p=>p.qty_ordered||0, '발주금액':p=>p.unit_price||0, '단위':p=>p.items?.unit||'',
    '합계금액':p=>(p.qty_ordered||0)*(p.unit_price||0), '결제방식':p=>payOf(p.id),
    '프로젝트 이력':p=>(projHist[p.item_id]||[]).join(','), '비고':p=>noteOf(p.id),
  }
  const PROP_NUM = new Set(['수량','발주금액','합계금액'])
  const propSorted = (propSort.key && PROP_SORT[propSort.key])
    ? [...checkedPOs].sort((a,b)=>{ const va=PROP_SORT[propSort.key](a), vb=PROP_SORT[propSort.key](b); const c=PROP_NUM.has(propSort.key)?(Number(va)||0)-(Number(vb)||0):String(va).localeCompare(String(vb),'ko'); return propSort.dir==='asc'?c:-c })
    : checkedPOs
  const onPropSort = k => setPropSort(prev=>prev.key===k?{key:k,dir:prev.dir==='asc'?'desc':'asc'}:{key:k,dir:'asc'})
  async function exportProposal() {
    try {
      await downloadProposalExcel({
        overview,
        months: propMonths,
        pays: PAYS,
        sum: propSum,
        monthTotal: propMonthTotal,
        grand: propGrand,
        rows: propSorted.map(p => ({
          order_date: p.order_date || '', promise_date: p.promise_date || '',
          vendor: p.vendors?.name || '', std_code: p.items?.std_code || '',
          maker: p.items?.manufacturer || '', maker_code: poMpn(p),
          qty: p.qty_ordered || 0, price: p.unit_price || 0,
          unit: p.items?.unit || '',
          amount: Math.round((p.qty_ordered || 0) * (p.unit_price || 0)),
          pay: payOf(p.id), proj: (projHist[p.item_id] || []).join(', '), note: noteOf(p.id),
        })),
      })
    } catch (e) { toastError('엑셀 만들기 실패: ' + e.message) }
  }
  function printProposal() {
    const esc = v => String(v??'').replace(/[<>&]/g, c=>({'<':'&lt;','>':'&gt;','&':'&amp;'}[c]))
    const monthCols = propMonths.map(m=>`<th>${m.slice(5)}월</th>`).join('')
    const sumRows = PAYS.map(pay=>`<tr><td class="lbl">${pay}</td>${propMonths.map(m=>`<td class="num">${propSum[pay][m]?propSum[pay][m].toLocaleString():'-'}</td>`).join('')}</tr>`).join('')
    const totalRow = `<tr class="tot"><td class="lbl">합계</td>${propMonths.map(m=>`<td class="num">${propMonthTotal(m).toLocaleString()}</td>`).join('')}</tr>`
    const detailRows = propSorted.map(p=>{
      const amt=Math.round((p.qty_ordered||0)*(p.unit_price||0))
      return `<tr><td>${esc(p.order_date)}</td><td>${esc(p.promise_date)}</td><td>${esc(p.vendors?.name)}</td>`
        +`<td>${esc(p.items?.std_code)}</td><td>${esc(p.items?.manufacturer)}</td><td>${esc(poMpn(p))}</td>`
        +`<td class="num">${(p.qty_ordered||0).toLocaleString()}</td><td class="num">${p.unit_price?Number(p.unit_price).toLocaleString():''}</td>`
        +`<td>${esc(p.items?.unit)}</td><td class="num">${amt.toLocaleString()}</td>`
        +`<td>${esc(payOf(p.id))}</td><td>${esc((projHist[p.item_id]||[]).join(', '))}</td><td>${esc(noteOf(p.id))}</td></tr>`
    }).join('')
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>구매 품의서</title><style>
      *{box-sizing:border-box}body{font-family:'Malgun Gothic','맑은 고딕',sans-serif;color:#000;padding:18px;font-size:12px}
      h2{font-size:13px;font-weight:700;margin:14px 0 5px}
      .ov{border:1px solid #999;min-height:60px;padding:8px;white-space:pre-wrap;line-height:1.5;font-size:12px}
      table{border-collapse:collapse}
      th,td{border:1px solid #999;padding:3px 8px;font-size:12px}
      th{background:#d9d9d9;font-weight:700;text-align:center}
      .num{text-align:right}.lbl{font-weight:600}
      .mtbl{width:auto}.mtbl td,.mtbl th{min-width:90px}.mtbl td:first-child,.mtbl th:first-child{min-width:110px;text-align:left}
      .dtbl{width:100%}.dtbl th,.dtbl td{padding:2px 6px;white-space:nowrap}
      .tot td{font-weight:700;background:#f2f2f2}
      @page{size:A4 landscape;margin:10mm}
    </style></head><body>
      <h2>1. 개요</h2><div class="ov">${esc(overview)||''}</div>
      <h2>2. 월별 매입 합계</h2>
      <table class="mtbl"><thead><tr><th>결제구분</th>${monthCols}</tr></thead><tbody>${sumRows}${totalRow}</tbody></table>
      <h2>3. 세부 품목</h2>
      <table class="dtbl"><thead><tr><th>발주일자</th><th>입고요청일</th><th>공급업체</th><th>품목코드</th><th>제조사</th><th>제조사품번</th><th>수량</th><th>발주금액</th><th>단위</th><th>합계금액</th><th>결제방식</th><th>프로젝트이력</th><th>비고</th></tr></thead><tbody>${detailRows}<tr class="tot"><td colspan="9" class="num">합계</td><td class="num">${propGrand.toLocaleString()}</td><td colspan="3"></td></tr></tbody></table>
    </body></html>`
    const w = window.open('', '_blank')
    if (!w) { toastError('팝업이 차단되었습니다 — 주소창 오른쪽에서 팝업을 허용한 뒤 다시 눌러 주세요'); return }
    w.document.write(html); w.document.close(); w.focus()
    setTimeout(()=>{ w.print() }, 350)
  }

  const histShown = (history||[]).filter(r=>!hItem || `${r.items?.std_code||''} ${r.items?.name||''}`.toLowerCase().includes(hItem.toLowerCase()))

  async function exportHistory() {
    const XLSX = await import('xlsx')   // 누를 때만 받는다 (v4.288.0)
    const data = history.map(r=>({
      '입고일':r.movement_date,'기준코드':r.items?.std_code,'품명':r.items?.name,
      '수량':r.qty,'단위':r.items?.unit,'단가':r.purchase_orders?.unit_price||0,
      '공급가':r.supply||0,'발주번호':r.purchase_orders?.po_number||'',
      '상위품목':r.purchase_orders?.projects?.code||'','구매처':r.purchase_orders?.vendors?.name||'',
    }))
    const wb=XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb,XLSX.utils.json_to_sheet(data),'구매현황')
    XLSX.writeFile(wb,`구매현황_${hQuery.from}_${hQuery.to}.xlsx`)
  }

  if (error) return <div className="text-center py-12 text-red-500 text-sm">오류: {error.message}</div>

  return (
    <div className="space-y-4">
      {confirmEl}{snack.el}
      <PageHead crumb={`${cs?.name || ''} · 구매`} title="구매발주"
        desc={narrow ? '고객사별로 발주했는지 · 입고됐는지 확인합니다' : "발주 등록부터 입고까지 진행 상태를 봅니다. 납기 지남 · 7일 안 임박 건을 먼저 확인하고, 체크해서 납기 이월 · ⚡ 이카운트로 보내기(발주번호 자동)를 한 번에 처리합니다."}>
        {tab==='po' && !narrow && <>
          <button data-po-excel onClick={exportStatusExcel} title="현재 목록(검색/필터 적용)을 엑셀로 — 구매처 피드백 요청용"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg border border-emerald-300 text-emerald-700 bg-emerald-50 hover:bg-emerald-100">
            📥 현황 엑셀
          </button>
          <button onClick={()=>setShowScore(v=>!v)} data-po-score-btn
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg border ${showScore?'border-violet-400 bg-violet-50 text-violet-700':'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'}`}>
            📊 협력사 성적표
          </button>
          <button onClick={()=>{setForm({...EMPTY,order_date:todayISO()});setEditId(null);setSelItem(null);setSelVendor('');setVendorSearch('');setItemSearch('');setLines([]);setShowBom(false);setBomProject(null);setShowForm(!showForm)}}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-lg bg-indigo-600 text-white hover:bg-indigo-700" data-po-add>
            ➕ 구매발주 추가
          </button>
        </>}
      </PageHead>
      <div className="flex items-center gap-3 flex-wrap justify-between">
        <CustomerTabs flush />
        <div className={`flex gap-1 bg-slate-100 rounded-xl p-1 ${narrow ? 'hidden' : ''}`}>
          {[['po','📋 구매발주'],['history','📊 구매현황'],['proposal','📝 품의서']].map(([k,l])=>(
            <button key={k} onClick={()=>setTab(k)}
              className={`px-4 py-1.5 text-xs font-semibold rounded-lg transition ${tab===k?'bg-white text-slate-900 shadow-sm':'text-slate-500 hover:text-slate-700'}`}>{l}</button>
          ))}
        </div>
      </div>

      {/* 부족자재·소요예측에서 막 만든 발주만 보는 중 */}
      {tab==='po' && onlyMade && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2">
          <span className="text-xs font-bold text-emerald-700">🆕 방금 만든 발주 {filtered.length}건만 보는 중</span>
          <span className="text-[11px] text-emerald-600">골라져 있으니 아래 일괄 작업으로 발주번호·납기를 채우세요</span>
          <button onClick={()=>setOnlyMade(false)}
            className="ml-auto px-3 py-1 text-xs font-bold rounded-lg border border-emerald-300 text-emerald-700 bg-white hover:bg-emerald-100">전체 보기</button>
        </div>
      )}

      {/* 일괄 삭제 확인 — '삭제' 를 직접 쳐야 진행된다.
          체크가 여러 건 걸린 채로 잘못 누르면 한꺼번에 날아가기 때문이다. */}
      {delAsk && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl p-5 w-full max-w-md space-y-3"
            onClick={e=>e.stopPropagation()}>
            <div>
              <h3 className="text-base font-bold text-red-700">🗑 발주 {checkedPOs.length}건 삭제</h3>
              <p className="text-xs text-slate-400 mt-0.5">되돌릴 수 없습니다.</p>
            </div>

            <div className="max-h-48 overflow-y-auto rounded-xl border border-slate-200 divide-y divide-slate-100">
              {checkedPOs.slice(0,50).map(p=>(
                <div key={p.id} className="px-3 py-1.5 text-xs flex items-center gap-2">
                  <span className="font-mono text-indigo-600 flex-shrink-0">{p.items?.std_code||'-'}</span>
                  <span className="text-slate-500 truncate flex-1">{p.items?.name||''}</span>
                  <span className="text-slate-400 flex-shrink-0">{p.vendors?.name||''}</span>
                  <span className="font-bold text-slate-600 flex-shrink-0">{(p.qty_ordered||0).toLocaleString()}</span>
                  {Number(p.qty_received)>0 && (
                    <span className="px-1 rounded bg-amber-100 text-amber-700 text-[10px] font-bold flex-shrink-0">
                      입고 {Number(p.qty_received).toLocaleString()}
                    </span>
                  )}
                </div>
              ))}
              {checkedPOs.length>50 && (
                <div className="px-3 py-1.5 text-xs text-slate-400">외 {checkedPOs.length-50}건</div>
              )}
            </div>

            {checkedPOs.some(p=>Number(p.qty_received)>0) && (
              <p className="text-xs font-bold text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                ⚠️ 입고가 잡힌 건이 있습니다. 그대로 지우면 재고·매입이 어긋나므로 처리되지 않습니다.
              </p>
            )}

            <div>
              <label className="block text-xs font-bold text-slate-500 mb-1">
                확인을 위해 <b className="text-red-600">삭제</b> 라고 입력하세요
              </label>
              <input value={delWord} onChange={e=>setDelWord(e.target.value)}
                onKeyDown={e=>{ if(e.key==='Enter'&&delWord.trim()==='삭제') bulkDelMut.mutate(checkedPOs.map(p=>p.id)) }}
                placeholder="삭제"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-400"/>
            </div>

            <div className="flex gap-2">
              <button onClick={()=>setDelAsk(false)}
                className="px-4 py-2.5 text-sm font-semibold rounded-lg border border-slate-200 text-slate-600">
                취소
              </button>
              <button
                onClick={()=>bulkDelMut.mutate(checkedPOs.map(p=>p.id))}
                disabled={delWord.trim()!=='삭제'||bulkDelMut.isPending}
                className="flex-1 py-2.5 text-sm font-bold rounded-lg bg-red-600 text-white hover:bg-red-700 disabled:opacity-40 disabled:cursor-not-allowed">
                {bulkDelMut.isPending ? `삭제 중… ${delProg || ''}` : `${checkedPOs.length}건 삭제`}
              </button>
            </div>
          </div>
        </div>
      )}

      {tab==='po' && (
        <>
          {showForm&&(
            <div id="po-form" className="rounded-xl border border-indigo-200 bg-indigo-50/30 p-4 space-y-3">
              <p className="text-xs font-bold text-slate-700">{editId?'✏️ 구매발주 수정':'구매발주 등록'} <span className="text-slate-400 font-normal">· 발주번호는 ⚡ 보내기로 자동 · 이카운트에서 직접 발행했으면 🔖 번호 넣기</span></p>
              {/* 공통값 — 담는 모든 품목에 적용 */}
              <div className="rounded-lg border border-indigo-200 bg-white p-3">
                <p className="text-[11px] font-bold text-indigo-500 mb-2">📌 공통 · 담는 모든 품목에 함께 적용</p>
                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs font-bold text-slate-500 mb-1">발주일자</label>
                    <input type="date" value={form.order_date} onChange={f('order_date')} className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"/>
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-500 mb-1">구매처</label>
                    <div className="relative">
                      <input value={vendorSearch}
                        onChange={e=>{ setVendorSearch(e.target.value); setVendorOpen(true); setSelVendor('') }}
                        onFocus={()=>setVendorOpen(true)} onBlur={()=>setTimeout(()=>setVendorOpen(false),150)}
                        placeholder="구매처 검색·선택"
                        className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"/>
                      {vendorOpen && (()=>{ const fv = vendorFiltered; return (
                        <div className="absolute z-20 mt-1 w-full max-h-48 overflow-auto bg-white border border-slate-200 rounded-lg shadow-lg">
                          {fv.slice(0,50).map(v=>(
                            <button key={v.id} type="button"
                              onMouseDown={()=>{ setSelVendor(v.id); setVendorSearch(v.name); setVendorOpen(false) }}
                              className={`block w-full text-left px-3 py-1.5 text-sm hover:bg-indigo-50 ${selVendor===v.id?'bg-indigo-50 font-semibold text-indigo-700':'text-slate-700'}`}>
                              {v.name}
                            </button>
                          ))}
                          {fv.length===0 && <div className="px-3 py-2 text-xs text-slate-400">검색 결과 없음</div>}
                        </div>
                      )})()}
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-500 mb-1">요청 납기 <span className="font-normal text-slate-400">(우리가 필요한 날)</span></label>
                    <input type="date" value={form.promise_date} onChange={f('promise_date')} data-po-promise className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"/>
                    {editId && (form.promise_orig||'') !== (form.promise_date||'') && (
                      <input value={form.need_reason||''} onChange={f('need_reason')} placeholder="요청 납기 바꾼 사유 (필수) — 예: 고객사 일정 연기" data-po-need-reason
                        className="mt-1 w-full px-3 py-1.5 text-xs border border-amber-300 bg-amber-50 rounded-lg"/>
                    )}
                  </div>
                </div>
                <p className="text-[11px] text-slate-400 mt-1.5">발주번호는 비워 두세요 — 등록 후 체크 → 「⚡ 이카운트로 보내기」를 누르면 이카운트 번호가 들어갑니다</p>
              </div>

              {/* 품목 담기(신규) / 품목 정보(수정) */}
              <div className="rounded-lg border border-slate-200 bg-white p-3">
                <p className="text-[11px] font-bold text-slate-500 mb-2">🧩 품목 {editId?'정보':'담기 · 여러 개 담을 수 있어요'}</p>
                <div className="grid grid-cols-12 gap-2 items-start">
                  <div className="col-span-5 relative">
                    <label className="block text-xs font-bold text-slate-500 mb-1">품목 {!editId&&'*'}</label>
                    <input value={itemSearch} onChange={e=>{ setItemHi(-1); searchItems(e.target.value) }} placeholder="품명·기준코드·제조사품번 (↑↓ 로 고르고 Enter)" disabled={!!editId} data-item-search
                      onKeyDown={(e) => {
                        // 방향키로 고르기 (v4.193.0) — 마우스로만 고를 수 있던 것
                        if (!itemResults.length) return
                        if (e.key === 'ArrowDown') { e.preventDefault(); setItemHi((h) => Math.min(h + 1, itemResults.length - 1)) }
                        else if (e.key === 'ArrowUp') { e.preventDefault(); setItemHi((h) => Math.max(h - 1, 0)) }
                        else if (e.key === 'Enter' && itemHi >= 0) { e.preventDefault(); e.currentTarget.parentElement.querySelector(`[data-item-hit="${itemHi}"]`)?.click() }
                        else if (e.key === 'Escape') { setItemResults([]); setItemHi(-1) }
                      }}
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:bg-slate-50"/>
                    {itemResults.length>0&&(
                      <div className="absolute top-full left-0 right-0 z-10 mt-1 bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden">
                        {itemResults.map((item, ii)=>(
                          <button key={item.id} type="button" data-item-hit={ii} onMouseEnter={() => setItemHi(ii)} onClick={()=>{setItemHi(-1);setSelItem(item);setItemSearch(item.name);setItemResults([]);if(item.vendor_id&&!selVendor){setSelVendor(item.vendor_id);setVendorSearch(item.vendors?.name||'')};setForm(prev=>({...prev,unit_price:(item.purchase_price??prev.unit_price)||'',type:item.type||prev.type}))}}
                            className={`w-full text-left px-3 py-2 border-b border-slate-100 last:border-0 text-xs ${ii === itemHi ? 'bg-indigo-50' : 'hover:bg-indigo-50'}`}>
                            <div className="font-semibold text-slate-800 flex items-center gap-1.5">
                              <span className="truncate flex-1"><Hl text={item.name} q={itemSearch} /></span>
                              {item.stock > 0 ? (
                                <span className="shrink-0 px-1.5 py-0.5 rounded bg-teal-100 text-teal-700 text-[10px] font-bold whitespace-nowrap">
                                  재고 {item.stock}{item.unit || ''}
                                  {item.location ? ` · ${item.location}` : ''}
                                </span>
                              ) : item.hasStock ? (
                                <span className="shrink-0 px-1.5 py-0.5 rounded bg-amber-100 text-amber-700 text-[10px] font-bold whitespace-nowrap">
                                  재고 0{item.location ? ` · ${item.location}` : ''}
                                </span>
                              ) : (
                                <span className="shrink-0 text-[10px] text-slate-300 font-normal whitespace-nowrap">재고 미등록</span>
                              )}
                            </div>
                            <div className="text-slate-400 font-mono text-xs flex gap-2">
                              <span><Hl text={item.std_code} q={itemSearch} /></span>
                              {item.manufacturer_code&&<span className="text-violet-500">· {item.manufacturer_code}</span>}
                              {item.purchase_price?<span className="text-indigo-500">· ₩{Math.round(item.purchase_price).toLocaleString()}</span>:null}
                            </div>
                          </button>
                        ))}
                      </div>
                    )}
                    {selItem&&<p className="text-xs text-emerald-600 mt-1">✓ {selItem.name} <span className="ml-1 px-1.5 py-0.5 rounded-full bg-violet-50 text-violet-600 font-bold">{catOf(selItem)||selItem.type}</span></p>}
                  </div>
                  <div className="col-span-2">
                    <label className="block text-xs font-bold text-slate-500 mb-1">수량 *</label>
                    <input type="number" value={form.qty_ordered} onChange={f('qty_ordered')} onKeyDown={e=>{if(e.key==='Enter'&&!editId&&selItem&&form.qty_ordered){e.preventDefault();addLine()}}} placeholder="수량" className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"/>
                  </div>
                  <div className="col-span-2">
                    <label className="block text-xs font-bold text-slate-500 mb-1">단가 <span className="text-indigo-400 font-normal">자동</span></label>
                    <input type="number" value={form.unit_price} onChange={f('unit_price')} onKeyDown={e=>{if(e.key==='Enter'&&!editId&&selItem&&form.qty_ordered){e.preventDefault();addLine()}}} placeholder="단가" className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"/>
                  </div>
                  {/* 해외 업체는 달러로 계약한다. 넣으면 원화 기준단가가 자동으로 채워진다. */}
                  {isForeign && (
                    <div className="col-span-4 grid grid-cols-2 gap-2 rounded-lg bg-sky-50 border border-sky-200 p-2">
                      <div>
                        <label className="block text-xs font-bold text-sky-700 mb-1">
                          {curVendor?.currency || 'USD'} 단가 *
                        </label>
                        <input type="number" step="0.0001" value={fxPrice}
                          onChange={e => {
                            const v = e.target.value
                            setFxPrice(v)
                            const r = Number(fxRate)
                            if (v && r > 0) {
                              setForm(prev => ({ ...prev,
                                unit_price: Math.round(Number(v) * r * markup) }))
                            }
                          }}
                          placeholder="0.31"
                          className="w-full px-3 py-2 text-sm border border-sky-200 rounded-lg" />
                      </div>
                      <div>
                        <label className="block text-xs font-bold text-sky-700 mb-1">환율</label>
                        <input type="number" value={fxRate}
                          onChange={e => {
                            const r = e.target.value
                            setFxRate(r)
                            if (fxPrice && Number(r) > 0) {
                              setForm(prev => ({ ...prev,
                                unit_price: Math.round(Number(fxPrice) * Number(r) * markup) }))
                            }
                          }}
                          placeholder="1350"
                          className="w-full px-3 py-2 text-sm border border-sky-200 rounded-lg" />
                      </div>
                      <p className="col-span-2 text-[11px] text-sky-600">
                        {fxPrice && fxRate
                          ? `${fxPrice} × ${fxRate} × ${markup} = ${Math.round(Number(fxPrice)*Number(fxRate)*markup).toLocaleString('ko-KR')}원`
                          : `달러 단가 × 환율 × ${markup}(관세·운임) = 원화 기준단가`}
                      </p>
                    </div>
                  )}
                  <div className={editId?'col-span-1':'col-span-2'}>
                    <label className="block text-xs font-bold text-slate-500 mb-1">메모</label>
                    <input value={form.memo} onChange={f('memo')} placeholder="메모" className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"/>
                  </div>
                  {editId ? (
                    <div className="col-span-2">
                      <label className="block text-xs font-bold text-slate-500 mb-1">구분</label>
                      <select value={form.type} onChange={f('type')} className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"><option>자재</option><option>가공</option></select>
                    </div>
                  ) : (
                    <div className="col-span-1 flex items-end h-full">
                      <button onClick={addLine} disabled={!selItem||!form.qty_ordered} title="목록에 담기 (Enter)"
                        className="w-full px-2 py-2 text-xs font-bold rounded-lg border border-indigo-300 text-indigo-700 bg-indigo-50 hover:bg-indigo-100 disabled:opacity-40">➕ 담기</button>
                    </div>
                  )}
                </div>
                {!editId && <p className="text-[11px] text-slate-400 mt-1.5">💡 품목 선택 시 최근 단가 자동입력 · 수량 입력 후 Enter로 바로 담기 · 같은 품목은 수량 합산 · 구분은 품목에서 자동</p>}
                {!editId && (
                  <div className="mt-2 pt-2 border-t border-slate-100">
                    <button onClick={()=>setShowBulk(v=>!v)} className="text-xs font-bold text-indigo-600 hover:underline">📋 엑셀 붙여넣기로 여러 품목 담기 {showBulk?'▲':'▼'}</button>
                    {showBulk && (
                      <div className="mt-2 space-y-2">
                        <p className="text-[11px] text-slate-400">엑셀에서 <b>기준코드 · 수량 · 단가(선택)</b> 열을 복사해 붙여넣기 (탭/쉼표 구분, 한 줄에 한 품목). 단가 비우면 등록단가 자동.</p>
                        <p className="text-[11px] text-slate-500">또는 이카운트 발주서 모양 그대로 — <b>발주일자 · 입고요청일자 · 공급업체 · 품목코드 · 수량 · 발주금액(단가) · 메모</b> (머리줄 같이 붙여도 됨). 입고요청일·메모가 다르면 줄마다 따로 발주됩니다.</p>
                        <p className="text-[11px] text-indigo-500 font-semibold">위 구매처를 비워두면 품목별 기본 구매처로 자동 배정되어, 업체별로 나뉘어 발주됩니다.</p>
                        <textarea value={bulkText} onChange={e=>setBulkText(e.target.value)} rows={5}
                          placeholder={"AX-510000540\t100\nAX-500001501\t50\t1200\n\n또는\n2026-09-28\t2026-11-03\t세봉\t641-0011-001\t3\t80,000\tEX3053"}
                          className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"/>
                        <div className="flex justify-end">
                          <button onClick={addBulkPaste} disabled={!bulkText.trim()} className="px-3 py-1.5 text-xs font-bold rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-40">일괄 담기 →</button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {!editId && (
                <div className="border-t border-indigo-100 pt-3">
                  <button onClick={()=>setShowBom(v=>!v)} className="px-3 py-1.5 text-xs font-bold rounded-lg border border-violet-300 text-violet-700 bg-violet-50 hover:bg-violet-100">
                    📦 제품 BOM에서 가공품 불러오기 {showBom?'▲':'▼'}
                  </button>
                  {showBom && (
                    <div className="mt-2 rounded-lg border border-violet-200 bg-white p-3 space-y-2">
                      <div className="flex items-center gap-2 flex-wrap">
                        <input value={bomProjSearch} onChange={e=>setBomProjSearch(e.target.value)} placeholder="제품 검색"
                          className="px-2 py-1.5 text-xs border border-slate-200 rounded w-44 focus:outline-none focus:ring-2 focus:ring-violet-400"/>
                        <select value={bomProject?.id||''} onChange={e=>{ const pr=projects.find(x=>x.id===e.target.value); setBomProject(pr||null); setBomChecked({}); setBomQtys({}) }}
                          className="px-2 py-1.5 text-xs border border-slate-200 rounded focus:outline-none focus:ring-2 focus:ring-violet-400">
                          <option value="">제품 선택</option>
                          {projects.filter(pr=>!bomProjSearch||`${pr.code} ${pr.name||''}`.toLowerCase().includes(bomProjSearch.toLowerCase())).map(pr=>(
                            <option key={pr.id} value={pr.id}>{pr.code}{pr.name?` - ${pr.name}`:''}</option>
                          ))}
                        </select>
                        <label className="inline-flex items-center gap-1 text-xs text-slate-600">
                          <input type="checkbox" checked={procOnly} onChange={e=>setProcOnly(e.target.checked)}/> 판금만
                        </label>
                        <label className="inline-flex items-center gap-1 text-xs font-bold text-slate-600">
                          대수
                          <input type="number" min="1" value={bomUnits} onChange={e=>{ setBomUnits(Math.max(1,Number(e.target.value)||1)); setBomQtys({}) }}
                            className="w-16 px-2 py-1.5 text-xs border border-slate-200 rounded text-indigo-600 font-bold focus:outline-none focus:ring-2 focus:ring-violet-400"/>
                        </label>
                      </div>
                      {bomProject && (
                        <div data-top-rev={topRev?.state||''} className={`text-xs rounded px-2 py-1.5 border ${topRev?.state==='ok'?'bg-emerald-50 border-emerald-200 text-emerald-700':(topRevLoading?'bg-slate-50 border-slate-200 text-slate-500':'bg-amber-50 border-amber-300 text-amber-800')}`}>
                          {topRevLoading ? <span className="inline-flex items-center gap-1.5"><Spin />상위 도번 REV 확인 중…</span>
                           : topRevErr ? <>⚠ REV 확인 실패: {topRevErr.message}</>
                           : !topRev ? null
                           : <>
                              <b>{topRev.state==='ok'?'🟢 REV 일치':'⚠ REV 확인 필요'}</b>
                              <span className="ml-1">· {bomProject.code} BOM REV <b>{topRev.bomRev||'없음'}</b></span>
                              {topRev.state==='nopo' && <span className="ml-1">· 수주대장에 진행 중 PO 없음</span>}
                              {topRev.open.length>0 && (
                                <span className="ml-1">· 진행 중 PO {topRev.open.length}줄 {(() => { const bad = topRev.open.filter(o=>o.bad); return !bad.length
                                  ? <span>모두 지금 Rev <b>{topRev.bomRev}</b></span>
                                  : <>{bad.slice(0,4).map(o=>(
                                      <span key={`${o.po_no}|${o.line}`} className="ml-1 whitespace-nowrap text-rose-600 font-bold" title={`지금 Rev(SREV) ${o.srev||'-'} · PO 낼 때 Rev(BREV) ${o.brev||'-'}`}>{o.po_no} {o.line} Rev {o.srev||o.brev||'없음'}</span>
                                    ))}{bad.length>4 && <span className="ml-1">외 {bad.length-4}줄</span>}</> })()}</span>
                              )}
                            </>}
                        </div>
                      )}
                      {!bomProject ? <p className="text-xs text-slate-400">제품을 고르면 하위 가공품이 나와요.</p>
                       : bomLoading ? <p className="text-xs text-slate-400 inline-flex items-center gap-1.5"><Spin />BOM 불러오는 중…</p>
                       : bomErr ? <p className="text-xs text-red-500">BOM 을 못 불러왔습니다: {bomErr.message}</p>
                       : bomShown.length===0 ? <p className="text-xs text-slate-400">해당 제품에 {procOnly?'판금 품목이':'품목이'} 없어요.</p>
                       : (<>
                          <div className="flex items-center gap-2">
                            <button onClick={()=>setBomChecked(Object.fromEntries(bomShown.map(b=>[b.item_id,true])))} className="text-xs text-indigo-500 hover:underline">전체선택</button>
                            <button onClick={()=>setBomChecked({})} className="text-xs text-slate-400 hover:underline">해제</button>
                            <span className="text-xs text-slate-400">· {bomShown.length}개 · 대당 소요는 상위 수량을 곱한 값 (상위 수량 0 이면 제외)</span>
                            {bomData && !bomData.exploded && <span data-bom-raw className="text-xs font-semibold text-amber-600">⚠ BOM 전개 함수가 없어 줄 수량을 그대로 더했습니다</span>}
                          </div>
                          <div className="max-h-56 overflow-auto border border-slate-100 rounded">
                            <table className="w-full text-xs">
                              <thead className="bg-slate-50"><tr>
                                <th className="px-2 py-1 w-6"></th><th className="px-2 py-1 text-left">품번</th><th className="px-2 py-1 text-left">품명</th>
                                <th className="px-2 py-1 text-left">REV</th><th className="px-2 py-1 text-left">분류</th><th className="px-2 py-1 text-left">구매처</th><th className="px-2 py-1 text-right">대당 소요</th><th className="px-2 py-1 text-right">발주수량</th>
                              </tr></thead>
                              <tbody>
                                {bomShown.map(b=>(
                                  <tr key={b.item_id} className="border-t border-slate-50">
                                    <td className="px-2 py-1"><input type="checkbox" checked={!!bomChecked[b.item_id]} onChange={e=>setBomChecked(c=>({...c,[b.item_id]:e.target.checked}))}/></td>
                                    <td className="px-2 py-1 font-mono text-indigo-600">{b.items?.std_code}</td>
                                    <td className="px-2 py-1 truncate max-w-[160px]">{b.items?.name}</td>
                                    <td data-bom-rev className="px-2 py-1 font-mono font-bold text-violet-700">{b.rev || <span className="text-slate-300 font-normal">-</span>}</td>
                                    <td className="px-2 py-1"><span className="px-1.5 py-0.5 rounded-full bg-violet-50 text-violet-700 text-[10px] font-bold">{catOf(b.items)}</span>{procReason(b.items)==='flag' && <span className="ml-1 px-1.5 py-0.5 rounded-full bg-amber-50 text-amber-700 text-[10px] font-bold">🔧발주판금</span>}{procReason(b.items)==='vendor' && <span data-proc-vendor className="ml-1 px-1.5 py-0.5 rounded-full bg-sky-50 text-sky-700 text-[10px] font-bold" title="판금 업체(동신 · 정금 · 뉴엔) 품목이라 판금으로 봅니다">🏭 판금업체</span>}</td>
                                    {/* 판금만에도 서울아크릴 커버처럼 다른 업체 품목이 섞인다 — 구매처를 보고 고른다 */}
                                    <td data-bom-vendor className={`px-2 py-1 truncate max-w-[110px] ${b.items?.vendors?.name ? 'text-slate-600' : 'text-amber-600'}`}>{b.items?.vendors?.name || '미지정'}</td>
                                    <td className="px-2 py-1 text-right text-slate-500">{b.qty_per_unit}</td>
                                    <td className="px-2 py-1 text-right"><input type="number" min="0" value={bomQtys[b.item_id] ?? Math.round((b.qty_per_unit||0)*bomUnits)} onChange={e=>setBomQtys(q=>({...q,[b.item_id]:Number(e.target.value)}))} className="w-16 px-1 py-0.5 text-right border border-slate-200 rounded"/></td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                          <button onClick={addBomToLines} className="px-3 py-1.5 text-xs font-bold rounded-lg bg-violet-600 text-white hover:bg-violet-700">선택 담기 →</button>
                        </>)}
                    </div>
                  )}
                </div>
              )}
              {!editId && lines.length>0 && (
                <div className="rounded-lg border border-indigo-200 bg-white p-2 space-y-1">
                  <div className="flex items-center gap-2"><p className="text-xs font-bold text-indigo-600">담은 품목 {lines.length}건</p>
                    {canPrice(me) && <button type="button" onClick={() => openPrice(lines.map(l => ({ id: l.item_id, code: l.std_code, name: l.name, mfr: l.maker, mpn: l.makerPn, qty: l.qty_ordered })))} data-po-price
                      className="ml-auto px-2 py-0.5 text-[11px] font-bold rounded border border-indigo-200 text-indigo-700 bg-white hover:bg-indigo-50">🔎 시세</button>}</div>
                  {/* 붙여넣은 줄은 업체·발주일·입고요청일이 같으면 한 발주서 — 저장 전에 몇 장으로 나뉘는지 보여 준다 */}
                  {(() => {
                    const auto = lines.filter(l => l._autoPo && !String(l.po_number || '').trim())
                    if (!auto.length) return null
                    const g = new Map()
                    auto.forEach(l => { if (!l.vendor_id) return; const k = poGroupKey(l); g.set(k, [...(g.get(k) || []), l]) })
                    const noV = auto.filter(l => !l.vendor_id).length
                    return (
                      <div className="flex flex-wrap items-center gap-1 pb-1 border-b border-slate-100 text-[10px]">
                        <span className="font-bold text-slate-500">저장하면 발주서 {g.size}장:</span>
                        {[...g.values()].map(ls => (
                          <span key={poGroupKey(ls[0])} className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 font-bold">
                            {vendors.find(v => v.id === ls[0].vendor_id)?.name || '-'} · 입고 {String(ls[0].promise_date || '미정').slice(5) || '미정'} ({ls.length}줄)
                          </span>
                        ))}
                        {noV > 0 && <span className="px-1.5 py-0.5 rounded bg-rose-50 text-rose-600 font-bold">업체없음 {noV}줄 — 업체를 고르세요</span>}
                      </div>
                    )
                  })()}
                  {/* 업체별 요약 — 저장하면 업체 수만큼 발주가 나뉜다 */}
                  {(() => {
                    const by = {}
                    lines.forEach(ln => {
                      const k = vendors.find(v => v.id === ln.vendor_id)?.name || '(업체없음)'
                      by[k] = (by[k] || 0) + 1
                    })
                    const keys = Object.keys(by)
                    if (keys.length < 2) return null
                    return (
                      <div className="flex flex-wrap gap-1 pb-1 border-b border-slate-100">
                        {keys.sort().map(k => (
                          <span key={k}
                            className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                              k === '(업체없음)' ? 'bg-rose-50 text-rose-600' : 'bg-indigo-50 text-indigo-700'}`}>
                            {k} {by[k]}
                          </span>
                        ))}
                      </div>
                    )
                  })()}
                  {lines.map((ln,i)=>(
                    <div key={i} className="flex items-center gap-2 text-xs border-b border-slate-50 last:border-0 py-1">
                      <span className="font-mono text-indigo-600 w-24 shrink-0 truncate">{ln.std_code||'-'}{ln.item_rev && <span data-line-rev className="block text-[10px] font-bold text-violet-600">REV {ln.item_rev}</span>}</span>
                      <span className="flex-1 min-w-0">
                        <span className="text-slate-700 block truncate">{ln.name}</span>
                        {(ln.maker || ln.makerPn) && (
                          <span className="block text-[10px] text-slate-400 truncate">
                            {ln.maker}
                            {ln.maker && ln.makerPn ? ' · ' : ''}
                            <span className="font-mono">{ln.makerPn}</span>
                          </span>
                        )}
                      </span>
                      {/* 구매처는 담은 뒤에도 바꿀 수 있다.
                          비딩이 그 사이에 바뀌는 일이 잦기 때문이다. */}
                      <select value={ln.vendor_id || ''}
                        onChange={e => updateLine(i, 'vendor_id', e.target.value || null)}
                        className={`shrink-0 max-w-[110px] px-1 py-0.5 rounded text-[10px] font-bold border-0 cursor-pointer ${
                          ln.vendor_id ? 'bg-slate-100 text-slate-600' : 'bg-rose-50 text-rose-500'}`}>
                        <option value="">업체없음</option>
                        {vendors.map(v => (
                          <option key={v.id} value={v.id}>{v.name}</option>
                        ))}
                      </select>
                      <label className="flex items-center gap-1 text-slate-400">수량
                        <input type="number" min="0" value={ln.qty_ordered} onChange={e=>updateLine(i,'qty_ordered',Number(e.target.value))}
                          className="w-16 px-1 py-0.5 text-right border border-slate-200 rounded text-slate-700"/>
                      </label>
                      <label className="flex items-center gap-1 text-slate-400">단가
                        <input type="number" min="0" value={ln.unit_price} onChange={e=>updateLine(i,'unit_price',e.target.value)} placeholder="-"
                          className="w-20 px-1 py-0.5 text-right border border-slate-200 rounded text-slate-700"/>
                      </label>
                      <span className="w-24 text-right font-semibold text-slate-700 shrink-0">₩{Math.round((Number(ln.qty_ordered)||0)*(Number(ln.unit_price)||0)).toLocaleString()}</span>
                      <input type="date" value={ln.promise_date||''} onChange={e=>updateLine(i,'promise_date',e.target.value)} title="입고요청일(납기)"
                        className="w-[118px] px-1 py-0.5 border border-slate-200 rounded text-slate-600 shrink-0"/>
                      <input value={ln.memo||''} onChange={e=>updateLine(i,'memo',e.target.value)} placeholder="메모"
                        className="w-24 px-1 py-0.5 border border-slate-200 rounded text-slate-600 shrink-0"/>
                      <button onClick={()=>setLines(prev=>prev.filter((_,j)=>j!==i))} className="text-red-400 hover:text-red-600 font-bold">✕</button>
                    </div>
                  ))}
                  <div className="flex justify-end items-baseline gap-2 pt-1 mt-1 border-t border-indigo-100">
                    <span className="text-xs font-bold text-slate-500">발주 총액</span>
                    <span className="text-sm font-bold text-indigo-600">₩{Math.round(lines.reduce((a,l)=>a+(Number(l.qty_ordered)||0)*(Number(l.unit_price)||0),0)).toLocaleString()}</span>
                  </div>
                </div>
              )}
              <div className="flex gap-2 justify-end">
                <button onClick={()=>{setShowForm(false);setEditId(null);setLines([]);setShowBom(false)}} className="px-4 py-2 text-xs font-semibold rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50">취소</button>
                <button onClick={submitForm} disabled={saveMut.isPending||saveMultiMut.isPending||(editId?!form.qty_ordered:(lines.length===0&&(!selItem||!form.qty_ordered)))}
                  className="px-4 py-2 text-xs font-bold rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-40">
                  {saveMut.isPending||saveMultiMut.isPending?'저장 중…':editId?'수정 완료':(()=>{const n=lines.length+((selItem&&form.qty_ordered)?1:0);return n>1?`발주 등록 (${n}건)`:'발주 등록'})()}
                </button>
              </div>
            </div>
          )}


          {showScore && <VendorScorecard onClose={()=>setShowScore(false)} />}
          {/* 휴대폰은 지표 카드를 빼고 검색칸을 바로 위로 — 지연 · 7일 숫자는 아래 칩에 (v4.152.0) */}
          <div className={`kpi-grid grid grid-cols-2 lg:grid-cols-4 gap-3 ${narrow ? 'hidden' : ''}`} data-po-kpi>
            <div className="rounded-xl border border-slate-200 bg-white px-4 py-3"><p className="text-[13px] text-slate-500 flex items-center gap-1">발주 건수<InfoTip text="이 고객사의 진행 중 구매발주 줄 수 (완료 · 취소 빼고). 위 조건 · 검색을 바꾸면 같이 바뀝니다." /></p><p className="text-[26px] leading-tight font-extrabold font-mono text-slate-900">{filtered.length.toLocaleString()}</p><p className="text-[11.5px] text-slate-400">지금 목록 기준 (조건 · 검색 적용)</p></div>
            <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3"><p className="text-[13px] text-red-500 flex items-center gap-1">납기 지연<InfoTip text="받을 날이 오늘보다 앞인데 아직 다 안 들어온 진행 중 발주. 받을 날 = 협력사 변경 납기가 있으면 그 날, 없으면 요청 납기. 변경 납기를 받으면 그날까지 지연에서 빠지고, 그날도 지나면 다시 지연입니다." /></p><p className="text-[26px] leading-tight font-extrabold font-mono text-red-600">{filtered.filter(p=>p.isDelayed).length.toLocaleString()}</p><p className="text-[11.5px] text-red-400">받을 날 지남 · 그중 변경 납기도 지남 {filtered.filter(p=>p.isDelayed&&p.vendor_date).length.toLocaleString()}</p></div>
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3"><p className="text-[13px] text-amber-600 flex items-center gap-1">D-7 임박<InfoTip text="오늘부터 7일 안에 받을 날(변경 납기가 있으면 그 날, 없으면 요청 납기)이 오는 진행 중 발주." align="right" /></p><p className="text-[26px] leading-tight font-extrabold font-mono text-amber-700">{filtered.filter(p=>{const due=dueOf(p);if(!due)return false;const d=Math.round((new Date(due)-new Date(today))/86400000);return d>=0&&d<=7}).length.toLocaleString()}</p><p className="text-[11.5px] text-amber-600/80">7일 안에 받을 날이 오는 건</p></div>
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3"><p className="text-[13px] text-emerald-600 flex items-center gap-1">입고 예정<InfoTip text="지금 목록 발주들의 남은 수량(발주 수량 − 입고 수량)을 모두 더한 개수. 품목 단위가 섞여 있어 대략적인 물량 감으로 보세요." align="right" /></p><p className="text-[26px] leading-tight font-extrabold font-mono text-emerald-700">{filtered.reduce((a,p)=>a+(p.qty_remaining||0),0).toLocaleString()}</p><p className="text-[11.5px] text-emerald-600/80">미입고 수량 합계</p></div>
          </div>

          {/* 조회 조건 + 선택한 건 일괄 작업 — 표 바로 위 한 카드 (선택 줄은 늘 같은 자리라 표가 밀리지 않는다) */}
          {narrow ? (
            /* 📱 휴대폰 (v4.152.1) — 고객사별 발주했는지 · 입고됐는지만. 검색칸 맨 위 · 화면을 내려도 붙어 있음 */
            <div className="sticky top-0 z-20 -mx-1 px-1 pt-1 pb-2 bg-[#f7f8fb]" data-po-mfilter>
              <div className="rounded-xl border border-slate-200 bg-white p-2.5 space-y-2 shadow-sm">
                <div className="relative">
                  <input type="search" enterKeyHint="search" value={search} onChange={e=>setSearch(e.target.value)} data-po-msearch
                    placeholder="품번 · 품명 · 제조사품번 · 구매처 · 발주번호"
                    className="w-full h-11 pl-10 pr-10 text-base border-2 border-indigo-200 rounded-xl bg-white focus:outline-none focus:border-indigo-500" />
                  <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400">🔍</span>
                  {search && <button onClick={()=>setSearch('')} aria-label="지우기" className="absolute right-1.5 top-1/2 -translate-y-1/2 w-8 h-8 rounded-full text-slate-400 active:bg-slate-100">✕</button>}
                </div>
                <div className="grid grid-cols-3 gap-1 bg-slate-100 rounded-xl p-1" data-po-mstat>
                  {[['open','미입고',mOpen.length],['done','입고 완료',mStat==='open'?null:mDone.length],['all','전체',null]].map(([k,l,c])=>(
                    <button key={k} onClick={()=>setMStat(k)} data-po-mstat-btn={k}
                      className={`h-9 rounded-lg text-[13px] font-bold ${mStat===k?'bg-white text-slate-900 shadow-sm':'text-slate-500'}`}>{l}{c!=null && <span className="ml-1 font-mono text-[12px] text-slate-400">{c.toLocaleString()}</span>}</button>
                  ))}
                </div>
                {mStat!=='open' && <p className="text-[11px] text-slate-400">입고 완료 = 최근 120일 안에 낸 발주 중 다 들어온 것</p>}
              </div>
            </div>
          ) : (
          <div className="rounded-xl border border-slate-200 bg-white" data-po-toolbar>
            <div className="flex items-center gap-3 flex-wrap px-3 py-2.5">
          <div className="flex gap-1 bg-slate-100 rounded-lg p-1">
            {['전체','가공','자재'].map(t=>(
              <button key={t} onClick={()=>setTypeTab(t)}
                className={`px-3 py-1 text-xs font-semibold rounded-md transition ${typeTab===t?'bg-white text-slate-900 shadow-sm':'text-slate-500 hover:text-slate-700'}`}>{t}</button>
            ))}
          </div>
          {/* 납기 필터 — 임박 건을 골라 일괄 이월할 때 */}
          <div className="inline-flex items-center gap-1">
            <span className="text-[11px] font-semibold text-slate-500">납기</span>
            <div className="flex gap-0.5 bg-slate-100 rounded-lg p-0.5">
              {[['','전체'],['over','지남'],['vchg','변경 약속'],['d7','7일'],['d14','14일'],['month','이달'],['next','다음달'],['range','기간']].map(([k,l])=>(
                <button key={k} onClick={()=>setDueFilter(k)}
                  className={`px-2 py-1 text-[11px] font-semibold rounded-md ${dueFilter===k
                    ? (k==='over' ? 'bg-rose-500 text-white' : 'bg-white text-slate-900 shadow-sm')
                    : 'text-slate-500 hover:text-slate-700'}`} data-due-filter={k}>{l}{['over','d7','vchg'].includes(k) && dueCount[k]>0 && <b className={`ml-1 font-mono ${dueFilter===k&&k==='over'?'text-white':k==='over'?'text-rose-600':'text-amber-700'}`}>{dueCount[k].toLocaleString()}</b>}</button>
              ))}
            </div>
            {dueFilter==='range' && (
              <>
                <input type="date" value={dueFrom} onChange={e=>setDueFrom(e.target.value)}
                  className="px-2 py-1.5 text-xs border border-slate-200 rounded-lg"/>
                <span className="text-slate-400 text-xs">~</span>
                <input type="date" value={dueTo} onChange={e=>setDueTo(e.target.value)}
                  className="px-2 py-1.5 text-xs border border-slate-200 rounded-lg"/>
              </>
            )}
          </div>

          <div className="inline-flex items-center gap-1">
            <span className="text-[11px] font-semibold text-slate-500">발주일</span>
            <input type="date" value={filterOrderDate} onChange={e=>setFilterOrderDate(e.target.value)}
              title="발주일자로 필터 (이카운트 발주서 뽑을 때)"
              className="px-2 py-1.5 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"/>
            {filterOrderDate&&<button onClick={()=>setFilterOrderDate('')} className="text-slate-400 hover:text-slate-600 text-xs px-1">✕</button>}
          </div>

              <div className="flex-1"/>
          <div className="relative">
            <input value={search} onChange={e=>setSearch(e.target.value)} placeholder="거래처 · 제조사 · 품번 · 품명 · 발주번호 · 프로젝트"
              className="w-72 pl-8 pr-7 py-1.5 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"/>
            <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 text-xs">🔍</span>
            {search&&<button onClick={()=>setSearch('')} className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 text-xs">✕</button>}
          </div>
            </div>
            <div className="px-3 pt-2"><EcountJobBar /></div>
            {/* 고른 발주로 할 일 — 늘 같은 자리 · 같은 폭 (v4.151.0). 안 고르면 흐리게 · 개수는 왼쪽에만
                예전엔 고르면 버튼 8개가 새로 생겨 줄이 늘고 표가 내려갔다 · 「(3)」 개수가 글자에 붙어 폭이 바뀌었다 */}
            {(() => {
              const has = checkedPOs.length > 0
              const inN = checkedPOs.filter(p=>Number(p.qty_remaining)>0).length
              const fv = [...new Set(checkedPOs.map(p => p.vendor_id))].map(id => vendorMap[id]).filter(v => v?.is_foreign)
              const fRows = fv.length === 1 ? checkedPOs.filter(p => p.vendor_id === fv[0].id) : []
              const off = 'border-slate-200 bg-white text-slate-300 cursor-not-allowed'
              const B = (on, cls) => `inline-flex items-center justify-center gap-1 py-1.5 text-xs font-bold rounded-lg border whitespace-nowrap ${on ? cls : off}`
              return (
            <div className={`flex flex-wrap items-center gap-1.5 px-3 py-2 border-t border-slate-100 rounded-b-xl ${has ? 'bg-indigo-50/60' : 'bg-slate-50/60'}`} data-po-selbar>
          <button onClick={()=>{
            const allOn = sorted.length>0 && sorted.every(p=>checked[p.id])
            if (allOn) setChecked({})
            else setChecked(Object.fromEntries(sorted.map(p=>[p.id,true])))
          }} style={{ width: 88 }} className="inline-flex items-center justify-center py-1.5 text-xs font-bold rounded-lg border border-slate-300 text-slate-600 bg-white hover:bg-slate-50" data-po-allbtn>
            {sorted.length>0 && sorted.every(p=>checked[p.id]) ? '☐ 전체해제' : '☑ 전체선택'}
          </button>
          <span className="text-xs whitespace-nowrap" style={{ width: 96 }} data-po-selcount>
            {has ? <><b className="text-indigo-700">{checkedPOs.length}건</b> <button onClick={()=>setChecked({})} className="ml-1 text-[11px] text-slate-500 hover:text-slate-700 underline">선택 해제</button></> : <span className="text-slate-400">발주를 체크</span>}
          </span>

          {/* 물건이 왔으면 여기서 바로 입고 화면으로 — 고른 발주가 체크된 채 열린다 */}
          <button onClick={()=>goInbound(checkedPOs)} disabled={!inN} style={{ width: 84 }} data-po-inbound
            title={has && !inN ? '고른 발주에 남은 수량이 없습니다' : '고른 발주를 체크한 채 입고 화면으로'}
            className={B(inN, 'border-emerald-600 bg-emerald-600 text-white hover:bg-emerald-700')}>📥 입고 처리</button>

          <div className="w-px h-5 bg-indigo-200"/>

          {/* 납기 — 「협력사가 바꿈(변경 납기)」과 「우리 필요일 변경」을 나눠 사유 · 이력과 함께 남긴다 (v4.98.0) · 이월할 때 가장 많이 쓰므로 앞에 */}
          <button onClick={()=>setDueDlg(checkedPOs)} disabled={!has} data-po-due-btn style={{ width: 112 }}
            className={B(has, 'border-amber-300 text-amber-700 bg-amber-50 hover:bg-amber-100')}>📅 납기 이월 · 변경</button>

          <div className="inline-flex items-center gap-1">
            <input type="date" value={bulkOrderDate} onChange={e=>setBulkOrderDate(e.target.value)} disabled={!has}
              className="w-[118px] px-1.5 py-1.5 text-xs border border-slate-200 rounded-lg bg-white disabled:text-slate-300"/>
            <button onClick={()=>bulkDateMut.mutate({ids:checkedPOs.map(p=>p.id),field:'order_date',value:bulkOrderDate})}
              disabled={!has||!bulkOrderDate||bulkDateMut.isPending} style={{ width: 84 }}
              className={B(has && bulkOrderDate && !bulkDateMut.isPending, 'border-slate-300 text-slate-700 bg-white hover:bg-slate-100')}>📅 발주일자</button>
          </div>

          <div className="w-px h-5 bg-indigo-200"/>

          {/* 발주번호는 「⚡ 이카운트로 보내기」로 이카운트가 준다 — 이카운트에서 직접 발행한 것만 🔖 로 (v4.271.0) */}
          <button disabled={!has} style={{ width: 112 }} data-po-ecount onClick={async ()=>{
            // REV 없이 만든 가공물 발주(이번 기능 전 · 수기 등록)는 지금 BOM 의 REV 를 찾아 붙인다
            try { await exportEcount(checkedPOs, vendors, ecountStaff, await fillRevOf(checkedPOs), memoCust(cs), cs?.code || '') } catch (e) { toastError('발주서 엑셀을 만들지 못했습니다 — ' + (e?.message || e)) }
          }}
            className={B(has, 'border-emerald-300 text-emerald-700 bg-white hover:bg-emerald-100')}>📑 이카운트 발주서</button>
          {/* ⚡ 이카운트로 바로 보내기 (v4.253.0) — 엑셀 대신 API. 받은 이카운트 번호가 발주번호에 들어간다 */}
          <button disabled={!has} style={{ width: 128 }} data-po-ecount-send onClick={async () => {
            // 번호는 지금 값으로 다시 본다 — 다른 사람이 🔖 로 번호를 넣은 줄을 또 보내 발주서가 둘이 되지 않게 (v4.271.0)
            const nowNo = new Map()
            for (let i = 0; i < checkedPOs.length; i += 100) {
              const { data, error } = await supabase.from('purchase_orders').select('id,po_number').in('id', checkedPOs.slice(i, i + 100).map(p => p.id))
              if (error) { toastError('발주번호를 다시 못 읽어 멈췄습니다: ' + error.message); return }
              ;(data || []).forEach(x => nowNo.set(x.id, x.po_number))
            }
            const rowsNow = checkedPOs.filter(p => nowNo.has(p.id)).map(p => ({ ...p, po_number: nowNo.get(p.id) }))
            const b = buildPoSlips(rowsNow, vendors, ecountStaff, await fillRevOf(rowsNow), memoCust(cs), cs?.code || '')
            if (!b.slips.length) { toastError(b.skipped.length ? `보낼 줄이 없습니다 — ${b.skipped[0].why}` : '보낼 줄이 없습니다'); return }
            const ok = await ask({
              title: `이카운트 발주서 ${b.slips.length}장을 보낼까요?`,
              desc: '사무실 중계가 이카운트로 보내고, 받은 이카운트 번호가 이 발주들의 발주번호에 들어갑니다. 업체에 메일을 보내려면 이카운트에서 「발송」을 눌러 주세요.',
              items: [...b.slips.map(x => x.label), ...b.issues.map(t => '⚠ ' + t), ...b.skipped.slice(0, 5).map(x => '건너뜀 — ' + x.why)],
              okText: '⚡ 보내기',
            })
            if (!ok) return
            try {
              await enqueueEcount('po', b.slips, me?.name)
              toastSuccess(`이카운트로 보낼 일 ${b.slips.length}장을 쌓았습니다 — 몇 초 뒤 발주번호가 채워집니다`)
              qc.invalidateQueries({ queryKey: ['ecountJobs'] })
              setChecked({})
            } catch (e) { toastError(e.message) }
          }}
            className={B(has, 'border-violet-300 text-violet-700 bg-white hover:bg-violet-100')}>⚡ 이카운트로 보내기</button>
          <button disabled={!has || poNoBusy} style={{ width: 88 }} data-po-no onClick={() => putPoNo(checkedPOs)}
            title="이카운트에서 직접 발행한 발주서 번호를 빈 줄에 넣습니다 (보내지는 않음)"
            className={B(has && !poNoBusy, 'border-indigo-300 text-indigo-700 bg-white hover:bg-indigo-100')}>🔖 번호 넣기</button>
          {/* 해외 업체 건 — 해외 업체가 한 곳만 섞여 있을 때 영문 발주서 (아니면 흐리게) */}
          <button disabled={!fRows.length} style={{ width: 92 }} data-po-foreign
            onClick={() => {
              const r = printForeignPO(fRows, fv[0])
              if (!r.ok) { toastError(r.msg); return }
              toastSuccess(`${r.cnt}건 · ${r.cur} ${r.total.toLocaleString()}`)
              if (r.odd?.length) {
                toastError(`발주 단위(75M 배수)가 아닌 건: ${r.odd.slice(0,3).join(', ')}${r.odd.length>3?` 외 ${r.odd.length-3}건`:''}`)
              }
            }}
            title={fRows.length ? `해외 업체(${fv[0].name}) ${fRows.length}건 영문 발주서 — 인쇄하거나 PDF 로 저장` : '해외 업체 발주를 한 곳만 고르면 영문 발주서를 뽑습니다'}
            className={B(fRows.length, 'border-sky-300 text-sky-700 bg-white hover:bg-sky-100')}>🌏 해외 발주서</button>
          {/* 협력사 납기 회신 요청 — 업체별 메일용 표 · 엑셀 (발주번호 없이) */}
          <button disabled={!has} style={{ width: 112 }} data-po-duereq onClick={() => setDueReq(sorted.filter(p=>checked[p.id]))}
            title="체크한 건을 업체별로 모아 납기 회신을 요청하는 메일 표 · 엑셀을 만듭니다"
            className={B(has, 'border-violet-300 text-violet-700 bg-white hover:bg-violet-100')}>📨 납기 회신 요청</button>

          <div className="w-px h-5 bg-indigo-200"/>

          <button onClick={()=>{ setDelWord(''); setDelAsk(true) }} disabled={!has} style={{ width: 60 }} data-po-bulkdel
            title="선택한 발주를 지웁니다 — 되돌릴 수 없습니다"
            className={B(has, 'border-red-300 text-red-600 bg-white hover:bg-red-50')}>🗑 삭제</button>
            </div>
              )
            })()}
          </div>
          )}

          {isLoading ? <div className="bg-white border border-slate-200 rounded-xl overflow-hidden" data-po-loading><table className="w-full"><tbody><SkeletonRows cols={9} rows={8} two={[1, 2]} /></tbody></table></div> : (
            <>
            {sorts.length > 0 && (
              <div data-po-sorts className="flex flex-wrap items-center gap-1.5 mb-1.5 text-xs">
                <span className="text-slate-400">정렬</span>
                {sorts.map((s, i) => (
                  <span key={s.key} className="px-2 py-0.5 rounded-full bg-indigo-50 border border-indigo-200 text-indigo-700 font-bold">
                    {'①②③'[i]} {sortLabel(s.key)} {s.dir === 'asc' ? '▲' : '▼'}</span>
                ))}
                <span className="text-slate-400">— 머리글을 또 누르면 ▼ · 한 번 더 누르면 그 칸만 빠짐</span>
                <button data-po-sort-clear onClick={() => setSorts([])} className="ml-1 px-2 py-0.5 rounded-lg border border-slate-200 bg-white text-slate-500 font-bold hover:text-rose-600">정렬 초기화</button>
              </div>
            )}
            {narrow ? (
              /* 📱 휴대폰 카드 (v4.152.1) — 보기만: 발주했나 · 얼마나 들어왔나 · 언제 들어왔나 */
              <div className="space-y-2" data-po-mlist>
                {mStat!=='open' && doneLoading && <div className="py-6 text-center text-sm text-slate-400">입고 완료 발주를 불러오는 중…</div>}
                {!mRows.length && !(mStat!=='open' && doneLoading) && <div className="py-10 text-center text-sm text-slate-400">{q ? `「${search.trim()}」 — 맞는 발주가 없습니다` : mStat==='done' ? '최근 다 들어온 발주가 없습니다' : '진행 중인 발주가 없습니다'}</div>}
                {mRows.slice(0, visibleCount).map(p=>{
                  const done=p.status==='완료' || (Number(p.qty_remaining)||0)<=0
                  const part=!done && Number(p.qty_received)>0
                  const due=dueOf(p)
                  const diff=due?Math.round((new Date(due)-new Date(today))/86400000):null
                  const lastIn=mInDate[p.id]
                  return (
                    <div key={p.id} data-po-card={p.id} className={`rounded-xl border bg-white px-3 py-2.5 ${done?'border-emerald-200':!done&&diff!=null&&diff<0?'border-rose-200':'border-slate-200'}`}>
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono text-[13px] font-bold text-indigo-600 truncate">{p.items?.std_code||'-'}</span>
                        {p.item_rev && <span className="text-[10px] font-bold text-violet-600 shrink-0">REV {p.item_rev}</span>}
                        <span data-po-card-stat className={`ml-auto shrink-0 px-2 py-0.5 rounded-full text-[11px] font-bold ${done?'bg-emerald-50 text-emerald-700':part?'bg-sky-50 text-sky-700':'bg-slate-100 text-slate-600'}`}>
                          {done?'✔ 입고 완료':part?`부분 입고 ${p.qty_received}/${p.qty_ordered}`:'미입고'}</span>
                      </div>
                      <div className="text-[13px] text-slate-700 truncate">{p.items?.name||''}</div>
                      {(p.items?.manufacturer||poMpn(p)) && <div className="text-[12px] text-slate-500 truncate">{p.items?.manufacturer||'—'} · <span className="font-mono">{poMpn(p)}</span></div>}
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] text-slate-500">
                        <span className="font-semibold text-slate-600">{p.vendors?.name||'구매처 미정'}</span>
                        <span className="font-mono">{p.po_number||'번호 없음'}</span>
                      </div>
                      <div className="mt-1.5 grid grid-cols-3 gap-1 text-[12px]">
                        <span className="text-slate-500">발주 <b className="font-mono text-slate-700">{String(p.order_date||'').slice(5)||'-'}</b> · <b className="font-mono text-slate-700">{p.qty_ordered}</b></span>
                        <span className="text-slate-500 text-center">입고 <b className="font-mono text-emerald-600">{lastIn?String(lastIn).slice(5):'-'}</b>{Number(p.qty_received)>0 && <> · <b className="font-mono text-emerald-600">{p.qty_received}</b></>}</span>
                        <span className={`text-right ${done?'text-slate-400':diff!=null&&diff<0?'text-rose-600 font-bold':'text-slate-500'}`}>{done?'':<>받을 날 <b className="font-mono">{due?String(due).slice(5):'-'}</b>{diff!=null&&diff<0?' 지남':''}</>}</span>
                      </div>
                      {p.memo && <div className="mt-1 text-[11.5px] text-amber-700 bg-amber-50 rounded px-1.5 py-0.5 truncate">{p.memo}</div>}
                    </div>
                  )
                })}
                {mRows.length > visibleCount && (
                  <button onClick={()=>setVisibleCount(v=>v+100)} className="w-full h-11 rounded-xl border border-slate-200 bg-white text-sm font-bold text-slate-600">
                    더 보기 ({visibleCount.toLocaleString()} / {mRows.length.toLocaleString()})</button>
                )}
              </div>
            ) : (
            <ResizableTable cols={PO_COLS} storageKey="purchase_cols2" sorts={sorts} onSort={onSort} fill fillMin={360}
              after={sorted.length > visibleCount && (
            <div className="flex items-center justify-center gap-3 py-3">
              <span className="text-xs text-slate-400">
                {visibleCount.toLocaleString()} / {sorted.length.toLocaleString()}건 표시
              </span>
              <button onClick={()=>setVisibleCount(v=>v+200)}
                className="px-4 py-1.5 text-xs font-bold rounded-lg border border-slate-300 text-slate-600 bg-white hover:bg-slate-50">
                더 보기 (+200)
              </button>
              <button onClick={()=>setVisibleCount(sorted.length)}
                className="px-3 py-1.5 text-xs font-semibold rounded-lg text-slate-400 hover:text-slate-600">
                전체 보기
              </button>
            </div>
          )}>
              {()=>(
                <tbody>
                  {filtered.length===0
                    ? (purchases.length > 0
                        ? <EmptyRow cols={PO_COLS.length} icon="🔎" title="이 조건의 발주가 없습니다" desc={`전체 ${purchases.length.toLocaleString()}건이 조건에 가려져 있습니다${typeTab !== '전체' ? ` · 구분 ${typeTab}` : ''}${search.trim() ? ' · 검색어' : ''}${dueFilter ? ' · 납기' : ''}${filterOrderDate ? ' · 발주일' : ''}`}
                            action={<button type="button" data-clear-filters onClick={() => { setTypeTab('전체'); setSearch(''); setDueFilter(''); setFilterOrderDate(''); setOnlyMade(false) }} className="mt-1 h-[34px] px-3 rounded-lg border border-[#6c5ce7] bg-white text-xs font-bold text-[#6c5ce7] hover:bg-[#eeebfd]">조건 풀기</button>} />
                        : <EmptyRow cols={PO_COLS.length} title="구매 발주가 없습니다" />)
                    : sorted.slice(0, visibleCount).map(p=>{
                      const due=dueOf(p)
                      const diff=due?Math.round((new Date(due)-new Date(today))/86400000):null
                      const supply=Math.round((p.qty_ordered||0)*(p.unit_price||0))
                      return (
                        <tr key={p.id} {...rowProps(p.id, !!checked[p.id])}
                          className={`border-b border-slate-100 group cursor-pointer select-none ${
                            checked[p.id] ? 'bg-indigo-50' : p.isDelayed ? 'bg-red-50/30 hover:bg-red-50/50' : 'hover:bg-slate-50'}`}>
                          <td className="px-3 py-2"><input type="checkbox" checked={!!checked[p.id]} onChange={e=>setChecked(prev=>({...prev,[p.id]:e.target.checked}))} className="w-3.5 h-3.5 accent-indigo-600"/></td>
                          <td className="px-2 py-2 overflow-hidden"><div className="font-mono text-slate-600 truncate" title={p.po_number||''}>{p.po_number||'-'}</div><div className="font-mono text-[11px] text-slate-400">{p.order_date||'-'}</div></td>
                          <td className="px-3 py-2 overflow-hidden">
                            <div className="font-mono text-xs text-indigo-600 truncate">{p.items?.std_code||'-'}{p.item_rev && <span className="ml-1 text-[10px] font-bold text-violet-600" title="발주할 때 BOM 에서 따라온 도면 REV">REV {p.item_rev}</span>}</div>
                            <div className="text-[11px] text-slate-500 truncate">{p.items?.name||''}</div>
                          </td>
                          <td className="px-3 py-2 overflow-hidden">
                            <div className="text-xs text-slate-700 truncate">{p.items?.manufacturer||'-'}</div>
                            <div className="font-mono text-[11px] text-slate-400 truncate">{poMpn(p)}</div>
                          </td>
                          <td className="px-2 py-2 text-right tabular-nums overflow-hidden whitespace-nowrap" data-po-qty title={`발주 ${p.qty_ordered} · 입고 ${p.qty_received} · 미입고 ${p.qty_remaining}`}>
                            <div className="text-slate-700">발주 <b>{p.qty_ordered}</b></div>
                            <div className="text-[11px] text-slate-400 truncate">입고 <span className="text-emerald-600">{p.qty_received}</span> · 남음 <b className="text-slate-900">{p.qty_remaining}</b></div>
                          </td>
                          <td className="px-2 py-2 text-right tabular-nums overflow-hidden"><div className="text-slate-600 truncate">{supply?supply.toLocaleString():'-'}</div><div className="text-[11px] text-slate-400 truncate">{p.unit_price?`@ ${Number(p.unit_price).toLocaleString()}`:'-'}</div></td>
                          <td className="px-2 py-2 whitespace-nowrap overflow-hidden" title={[`받을 날 ${due||'-'}`, diff!==null&&diff<0&&`${-diff}일 지남`, p.vendor_date&&`요청 납기 ${p.promise_date||'-'} → 협력사 변경 ${p.vendor_date}`].filter(Boolean).join('\n')}><span data-due-main className={`font-mono ${diff!==null&&diff<0?'text-red-600 font-bold':diff!==null&&diff<=7?'text-amber-700 font-semibold':'text-slate-600'}`}>{due?String(due).slice(2):'-'}</span>{diff!==null && (diff<0 ? <span data-due-badge className="ml-1 px-1.5 py-[1px] rounded-full bg-red-50 text-red-600 text-[10.5px] font-bold">{-diff}일 지남</span> : diff<=7 ? <span data-due-badge className="ml-1 px-1.5 py-[1px] rounded-full bg-amber-50 text-amber-700 text-[10.5px] font-bold">D-{diff}</span> : null)}
                            {/* 위 날짜 = 받을 날. 협력사 변경 납기가 있으면 아래에 원래 요청 납기 (v4.108.0) — 누르면 바꾸기 · 이력 */}
                            <button type="button" onClick={e=>{e.stopPropagation();setDueDlg([p])}} data-vendor-date={p.vendor_date||''}
                              className={`block text-[10.5px] text-left ${p.vendor_date?'font-semibold text-slate-400 hover:text-indigo-600':'font-bold text-slate-300 opacity-0 group-hover:opacity-100'}`}>
                              {p.vendor_date?<>요청 {String(p.promise_date||'-').slice(5)} → <span className="text-amber-700">변경</span></>:'＋ 변경 납기'}</button></td>
                          <td className="px-2 py-2 overflow-hidden"><div className="text-slate-600 truncate" title={p.vendors?.name||''}>{p.vendors?.name||'-'}</div>{p.memo && <div className="text-[11px] text-amber-700 truncate" title={p.memo}>{p.memo}</div>}</td>
                          <td className="px-2 py-2 overflow-hidden" title={p.isDelayed?(p.vendor_date?'지연 · 변경 납기도 지남':'지연 · 독촉'):p.vendor_date?'진행중 · 변경 납기':'진행중'}>
                            <span data-po-status className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold whitespace-nowrap ${p.isDelayed?'bg-red-50 text-red-600':p.vendor_date?'bg-amber-50 text-amber-700':'bg-emerald-50 text-emerald-700'}`}>{p.isDelayed?(p.vendor_date?'지연 · 변경':'지연'):p.vendor_date?'변경 납기':'진행중'}</span>
                            <div className={`text-[11px] font-semibold truncate ${PROC_CATS.has(catOf(p.items))?'text-violet-600':'text-slate-400'}`}>{catOf(p.items)}</div>
                          </td>
                          <td className="px-1 py-2">
                            <div className="flex gap-1 justify-end">
                              {Number(p.qty_remaining)>0 && (
                                <button onClick={()=>goInbound([p])} title="입고 화면에서 이 발주가 체크된 채 열립니다"
                                  className="px-1.5 py-1 text-xs font-semibold rounded border border-emerald-200 text-emerald-600 hover:bg-emerald-50 whitespace-nowrap">입고</button>
                              )}
                              <button onClick={()=>handleEdit(p)} className="whitespace-nowrap px-1.5 py-1 text-xs font-semibold rounded border border-slate-200 text-slate-500 hover:border-indigo-300 hover:text-indigo-600">수정</button>
                              <button data-po-del onClick={async()=>{
                                const ok = await ask({ title: `${p.items?.std_code || p.po_number || '이 발주'} 발주를 지울까요?`,
                                  desc: '발주 줄이 지워지고 되돌릴 수 없습니다. 이미 입고가 잡힌 발주는 지워지지 않습니다.',
                                  items: [`${p.po_number || '발주번호 없음'} · ${p.vendors?.name || '구매처 미정'}`, `${p.items?.name || ''} · ${Number(p.qty_ordered || 0).toLocaleString()}개 · 납기 ${p.promise_date || '—'}`],
                                  okText: '발주 삭제', danger: true })
                                if (ok) deleteMut.mutate(p.id) }} title="발주 삭제" aria-label="발주 삭제" className="px-1.5 py-1 text-xs font-semibold rounded border border-slate-200 text-slate-400 hover:border-red-300 hover:text-red-500">✕</button>
                            </div>
                          </td>
                        </tr>
                      )
                    })
                  }
                </tbody>
              )}
            </ResizableTable>
            )}
            </>
          )}
        </>
      )}

      {tab==='history' && (
        <div className="space-y-4">
          <div className="flex items-end gap-3 p-4 rounded-xl border border-slate-200 bg-slate-50 flex-wrap">
            <div><label className="block text-xs font-bold text-slate-500 mb-1">시작일</label>
              <input type="date" value={hFrom} onChange={e=>setHFrom(e.target.value)}
                className="px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 bg-white"/></div>
            <div><label className="block text-xs font-bold text-slate-500 mb-1">종료일</label>
              <input type="date" value={hTo} onChange={e=>setHTo(e.target.value)}
                className="px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 bg-white"/></div>
            <button onClick={()=>setHQuery({from:hFrom,to:hTo})}
              className="px-4 py-2 text-xs font-bold rounded-lg bg-indigo-600 text-white hover:bg-indigo-700">조회</button>
            <div><label className="block text-xs font-bold text-slate-500 mb-1">품번 검색</label>
              <input value={hItem} onChange={e=>setHItem(e.target.value)} placeholder="기준코드·품명"
                className="px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 bg-white"/></div>
            {history.length>0&&<button onClick={exportHistory}
              className="px-3 py-2 text-xs font-semibold rounded-lg border border-slate-200 text-slate-600 bg-white hover:bg-slate-50">📥 엑셀</button>}
            <div className="ml-auto text-xs text-slate-400 self-center">총 {histShown.length}건</div>
          </div>

          <div className="kpi-grid grid grid-cols-3 gap-3">
            <div className="rounded-xl border border-slate-200 p-3"><p className="text-xs font-bold text-slate-400 uppercase tracking-wide mb-1">입고 건수</p><p className="text-xl font-bold text-slate-900">{histShown.length}</p></div>
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3"><p className="text-xs font-bold text-emerald-500 uppercase tracking-wide mb-1">총 입고 수량</p><p className="text-xl font-bold text-emerald-700">{histShown.reduce((a,r)=>a+r.qty,0).toLocaleString()}</p></div>
            <div className="rounded-xl border border-indigo-200 bg-indigo-50 p-3"><p className="text-xs font-bold text-indigo-400 uppercase tracking-wide mb-1">총 공급가</p><p className="text-xl font-bold text-indigo-700">{Math.round(histShown.reduce((a,r)=>a+(r.supply||0),0)/10000).toLocaleString()}만원</p></div>
          </div>

          {histLoading ? <div className="bg-white border border-slate-200 rounded-xl overflow-hidden" data-po-hist-loading><table className="w-full"><tbody><SkeletonRows cols={8} rows={6} two={[1]} /></tbody></table></div> : (
            <ResizableTable cols={HIST_COLS} storageKey="purchase_hist_cols" fill fillMin={360}>
              {()=>(
                <tbody>
                  {histShown.length===0
                    ? <EmptyRow cols={HIST_COLS.length} title="입고 이력이 없습니다" />
                    : histShown.map(r=>(
                      <tr key={r.id} className="border-b border-slate-100 hover:bg-slate-50">
                        <td className="px-3 py-2 font-semibold text-slate-700">{r.movement_date}</td>
                        <td className="px-3 py-2 font-mono text-xs text-indigo-600"><ItemLink code={r.items?.std_code} /></td>
                        <td className="px-3 py-2 font-semibold text-slate-800">{r.items?.name}</td>
                        <td className="px-3 py-2 text-right font-bold text-emerald-700">{r.qty}</td>
                        <td className="px-3 py-2 text-slate-500">{r.items?.unit}</td>
                        <td className="px-3 py-2 text-right text-slate-500">{r.purchase_orders?.unit_price?Number(r.purchase_orders.unit_price).toLocaleString():'-'}</td>
                        <td className="px-3 py-2 text-right font-semibold text-slate-700">{r.supply?Math.round(r.supply).toLocaleString():'-'}</td>
                        <td className="px-3 py-2 font-mono text-slate-500">{r.purchase_orders?.po_number||'-'}</td>
                        <td className="px-3 py-2 font-mono text-xs text-slate-400">{r.purchase_orders?.projects?.code||'-'}</td>
                        <td className="px-3 py-2 text-slate-500">{r.purchase_orders?.vendors?.name||'-'}</td>
                      </tr>
                    ))
                  }
                </tbody>
              )}
            </ResizableTable>
          )}
        </div>
      )}

      {tab==='proposal' && (
        <div className="space-y-4">
          {checkedPOs.length===0 ? (
            <div className="text-center py-12 text-slate-400 text-sm">
              📋 <span className="font-semibold">구매발주</span> 탭에서 품의할 발주를 체크한 뒤 품의서 탭으로 오세요.
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between flex-wrap gap-2">
                <p className="text-sm font-bold text-slate-700">구매 품의서 <span className="text-slate-400 font-normal">· 선택 {checkedPOs.length}건</span></p>
                <div className="flex gap-2">
                  <button onClick={printProposal} className="px-3 py-1.5 text-xs font-bold rounded-lg bg-indigo-600 text-white hover:bg-indigo-700">🖨 인쇄 / PDF</button>
                  <button onClick={exportProposal} className="px-3 py-1.5 text-xs font-bold rounded-lg border border-emerald-300 text-emerald-700 bg-emerald-50 hover:bg-emerald-100">📥 엑셀</button>
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 p-4">
                <p className="text-xs font-bold text-slate-600 mb-2">1. 개요</p>
                <textarea value={overview} onChange={e=>setOverview(e.target.value)} rows={3}
                  placeholder="예) 1번 품목은 멀티탭 ASSY 사양변경으로 인한 신규 추가품목이며, 사양변경전 불용재고는 없습니다."
                  className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"/>
              </div>

              <div className="rounded-xl border border-slate-200 p-4 overflow-x-auto">
                <p className="text-xs font-bold text-slate-600 mb-2">2. 월별 매입 합계 <span className="text-slate-400 font-normal">(원)</span></p>
                <table className="text-xs w-auto">
                  <thead><tr className="bg-slate-50">
                    <th className="px-2 py-1 text-left font-bold text-slate-500">결제구분</th>
                    {propMonths.map(m=><th key={m} className="px-2 py-1 text-right font-bold text-slate-500">{m.slice(5)}월</th>)}
                  </tr></thead>
                  <tbody>
                    {PAYS.map(pay=>(
                      <tr key={pay} className="border-t border-slate-100">
                        <td className="px-2 py-1 font-semibold text-slate-700">{pay}</td>
                        {propMonths.map(m=><td key={m} className="px-2 py-1 text-right text-slate-600">{propSum[pay][m]?propSum[pay][m].toLocaleString():'-'}</td>)}
                      </tr>
                    ))}
                    <tr className="border-t-2 border-slate-200 bg-slate-50">
                      <td className="px-2 py-1 font-bold text-slate-800">합계</td>
                      {propMonths.map(m=><td key={m} className="px-2 py-1 text-right font-bold text-slate-900">{propMonthTotal(m).toLocaleString()}</td>)}
                    </tr>
                  </tbody>
                </table>
              </div>

              <div className="rounded-xl border border-slate-200 overflow-x-auto">
                <div className="px-4 py-2 bg-slate-50 border-b border-slate-200"><p className="text-xs font-bold text-slate-600">3. 세부 품목 <span className="text-slate-400 font-normal">· 결제방식·비고는 직접 선택/입력</span></p></div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead><tr className="bg-slate-50 border-b border-slate-200">
                      {['발주일자','입고요청일','공급업체','품목코드','제조사','제조사품번','수량','발주금액','단위','합계금액','결제방식','프로젝트 이력','비고'].map(h=>(
                        <th key={h} onClick={()=>onPropSort(h)}
                          className="px-2 py-2 text-left font-bold text-slate-400 whitespace-nowrap cursor-pointer select-none hover:text-slate-600">
                          {h}{propSort.key===h?(propSort.dir==='asc'?' ▲':' ▼'):''}
                        </th>
                      ))}
                    </tr></thead>
                    <tbody>
                      {propSorted.map(p=>{
                        const amt=Math.round((p.qty_ordered||0)*(p.unit_price||0))
                        return (
                          <tr key={p.id} className="border-b border-slate-100 hover:bg-slate-50">
                            <td className="px-2 py-1.5 whitespace-nowrap">{p.order_date||'-'}</td>
                            <td className="px-2 py-1.5 whitespace-nowrap">{p.promise_date||'-'}</td>
                            <td className="px-2 py-1.5 whitespace-nowrap">{p.vendors?.name||'-'}</td>
                            <td className="px-2 py-1.5 font-mono text-indigo-600 whitespace-nowrap">{p.items?.std_code||'-'}</td>
                            <td className="px-2 py-1.5 whitespace-nowrap">{p.items?.manufacturer||'-'}</td>
                            <td className="px-2 py-1.5 font-mono text-slate-500 whitespace-nowrap">{poMpn(p)||'-'}</td>
                            <td className="px-2 py-1.5 text-right">{Number(p.qty_ordered||0).toLocaleString()}</td>
                            <td className="px-2 py-1.5 text-right">{p.unit_price?Number(p.unit_price).toLocaleString():'-'}</td>
                            <td className="px-2 py-1.5">{p.items?.unit||'-'}</td>
                            <td className="px-2 py-1.5 text-right font-semibold text-slate-800">{amt.toLocaleString()}</td>
                            <td className="px-2 py-1.5">
                              <select value={payOf(p.id)} onChange={e=>setMeta(p.id,'pay',e.target.value)} className="px-1 py-0.5 text-xs border border-slate-200 rounded">
                                {PAYS.map(pay=><option key={pay}>{pay}</option>)}
                              </select>
                            </td>
                            <td className="px-2 py-1.5 text-violet-600 whitespace-nowrap max-w-[140px] truncate" title={(projHist[p.item_id]||[]).join(', ')}>{(projHist[p.item_id]||[]).join(', ')||'-'}</td>
                            <td className="px-2 py-1.5">
                              <input data-prop-note value={noteOf(p.id)} title={noteOf(p.id)} onChange={e=>setMeta(p.id,'note',e.target.value)} placeholder="비고" className="w-40 px-1 py-0.5 text-xs border border-slate-200 rounded"/>
                            </td>
                          </tr>
                        )
                      })}
                      <tr className="bg-slate-50 font-bold">
                        <td colSpan={9} className="px-2 py-1.5 text-right text-slate-600">합계금액</td>
                        <td className="px-2 py-1.5 text-right text-slate-900">{propGrand.toLocaleString()}</td>
                        <td colSpan={3}></td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </div>
      )}
      {priceRows && <PriceModal title="🔎 발주 시세" desc="지금 단가 · 재고 · 납기를 봅니다. 발주 값은 바꾸지 않습니다." rows={priceRows} onClose={() => setPriceRows(null)} />}
      {dueReq && dueReq.length > 0 && <DueRequestDialog pos={dueReq} vendors={vendors} custName={cs?.name || ''} onClose={() => setDueReq(null)} />}
      {dueDlg && dueDlg.length > 0 && <PoDueDialog pos={dueDlg} onClose={()=>setDueDlg(null)} onDone={()=>setChecked({})} />}
    </div>
  )
}
