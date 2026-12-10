import { EmptyRow } from '../../components/ui/EmptyState'
import { useState, useRef, useCallback, useEffect } from 'react'
import PageHead from '../../components/PageHead'
import { toast, toastError, toastSuccess } from '../../lib/toast'
import { useCustomers } from '../../hooks/useCustomers'
import { catOf, todayISO } from '../../lib/utils'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../../lib/supabase'
import { useRowSelect } from '../../hooks/useRowSelect'
import { ResizableTable } from '../../components/ResizableTable'
import VendorPicker from '../../components/VendorPicker'
import * as XLSX from 'xlsx'
import { SkeletonRows } from '../../components/ux/Skeleton'
import { useConfirm } from '../../components/ux/ConfirmDialog'
import { Stepper, ProgressBar } from '../../components/ux/Stepper'
import Spin from '../../components/ux/Spin'
import { isTempCode, promoteTempCode, autoPromoteTempJs } from '../../lib/tempCode'
import { recheckPasteLines } from './rfq'
import { fetchItemMeta, searchItemIdsByMfr, usableMfrs, inApproved, mfrTone, realPn, CPS_INFO } from '../../lib/itemMeta'
import ItemMetaPanel from '../../components/ItemMetaPanel'
import MfrCheckPanel from '../../components/MfrCheckPanel'
import { swallow } from '../../lib/errorLog'

const EMPTY = { std_code:'', js_code:'', name:'', type:'자재', unit:'EA', spec:'', lt_weeks:'', moq:'', safety_stock:'', manufacturer:'', manufacturer_code:'', purchase_price:'', dept:'', vendor_id:'', memo:'', prod_managed:false, stock_managed:true, proc_order:false, unit_weight:'', _uw0:'' }

// JS코드 prefix → 세부 분류명
const CAT_LIST = ['케이블','와이어','커넥터','차단기','전장','판금','어셈블리','하네스','하드웨어','기타']
const CAT_BADGE = { '어셈블리':'bg-emerald-50 text-emerald-700', '하네스':'bg-violet-50 text-violet-700', '판금':'bg-slate-100 text-slate-600' }
const badgeOf = cat => CAT_BADGE[cat] || 'bg-blue-50 text-blue-600'

async function fetchItems(search, type, field = '전체') {
  // 검색어에 * 가 있으면 와일드카드로 (17* → 17로 시작). 없으면 부분일치(%검색%)
  let pattern = ''
  if (search) {
    const s = search.trim()
    pattern = s.includes('*') ? s.replace(/\*/g, '%') : `%${s}%`
  }

  // 구매처(협력사)명으로도 검색 — vendors는 조인이라 먼저 매칭되는 vendor_id를 구함
  let vendorIds = []
  if (search && (field === '전체' || field === '구매처')) {
    const { data: vs } = await supabase.from('vendors').select('id').ilike('name', pattern)
    vendorIds = (vs || []).map(v => v.id)
  }

  // 고객사 승인 제조사품번 · 제조사명으로도 (v4.171.0) — 대표 제조사가 아닌 다른 승인 제조사 품번으로 찾아도 나오게
  let mfrItemIds = []
  if (search && (field === '전체' || field === '규격')) mfrItemIds = await searchItemIdsByMfr(pattern)
  const mfrCond = () => mfrItemIds.length ? [`id.in.(${mfrItemIds.join(',')})`] : []

  // 필드별 검색 조건 구성
  function buildOr() {
    if (field === '코드') return `std_code.ilike.${pattern}`
    if (field === '품명') return `name.ilike.${pattern}`
    if (field === '규격') return [`spec.ilike.${pattern}`, `manufacturer.ilike.${pattern}`, `manufacturer_code.ilike.${pattern}`, ...mfrCond()].join(',')
    if (field === '구매처') return vendorIds.length ? `vendor_id.in.(${vendorIds.join(',')})` : 'id.eq.00000000-0000-0000-0000-000000000000'
    // 전체
    const conds = [
      `name.ilike.${pattern}`,
      `std_code.ilike.${pattern}`,
      `manufacturer.ilike.${pattern}`,
      `manufacturer_code.ilike.${pattern}`,
      `spec.ilike.${pattern}`,
    ]
    if (vendorIds.length) conds.push(`vendor_id.in.(${vendorIds.join(',')})`)
    conds.push(...mfrCond())
    return conds.join(',')
  }

  // ★ 품목이 14,000건을 넘어 전체 로딩은 14회 왕복 + 고객사코드 조인까지 붙어 매우 무겁다.
  //   검색 없이 들어오면 최근 등록 순 상위 300건만 보여주고, 검색하면 그때 범위를 넓힌다.
  //   (전체를 다 봐야 하는 경우는 엑셀 내보내기로 처리)
  const LIMIT_NO_SEARCH = 300
  const LIMIT_SEARCH = 3000

  if (!search && type === '전체') {
    const { data, error } = await supabase.from('items')
      .select('*, vendors(id,name), customer_item_codes(id,customer_code,customer_id)')
      .order('created_at', { ascending: false })
      .limit(LIMIT_NO_SEARCH)
    if (error) throw error
    const rows = data || []
    rows._partial = true          // 화면에 "검색해서 찾으세요" 안내를 띄우는 표시
    return rows
  }

  // 검색·필터가 있으면 결과가 크게 줄어드므로 페이징으로 모은다 (상한 3,000건)
  const all = []
  for (let from = 0; from < LIMIT_SEARCH; from += 1000) {
    let q = supabase.from('items')
      .select('*, vendors(id,name), customer_item_codes(id,customer_code,customer_id)')
      .order('std_code').order('id')
      .range(from, from + 999)
    if (search) q = q.or(buildOr())
    if (type !== '전체') q = q.eq('type', type)
    const { data, error } = await q
    if (error) throw error
    all.push(...(data || []))
    if (!data || data.length < 1000) break
  }
  return all
}
async function fetchVendorList() {
  const { data } = await supabase.from('vendors').select('id,name').order('name')
  return data || []
}

const COLS = [
  { key:'std_code',     label:'기준코드',   defaultWidth:100 },
  { key:'name',         label:'품명',       defaultWidth:180 },
  { key:'type',         label:'구분',       defaultWidth:80  },
  { key:'unit',         label:'단위',       defaultWidth:45  },
  { key:'lt',           label:'LT',         defaultWidth:45  },
  { key:'safety',       label:'안전재고',   defaultWidth:70  },
  { key:'price',        label:'매입가',     defaultWidth:80  },
  { key:'dept',         label:'관리부서',   defaultWidth:80  },
  { key:'stock_mgmt',   label:'재고관리',   defaultWidth:70  },
  { key:'spec',         label:'규격',       defaultWidth:180 },
  { key:'vendor',       label:'구매처',     defaultWidth:90  },
  { key:'cs_codes',     label:'고객사 코드',defaultWidth:180 },
  { key:'actions',      label:'',           defaultWidth:80  },
]

export default function Items() {
  const qc = useQueryClient()
  const [ask, confirmEl] = useConfirm()
  // 견적용 임시코드(TMP-) → 고객사 정식 코드 (v4.160.0) — 단가 · 이력은 이어지고, 이 품목을 쓰는 견적 접수는 다시 점검
  //   v4.219.0 — 두 갈래: ① 고객사 품번이 있으면 그 품번 ② 고객사가 코드를 안 정해 주면 JS 코드 (있으면 그대로 · 없으면 분류 골라 새로 채번)
  //   어느 쪽이든 TMP- 임시코드는 없어진다 (기준코드가 바뀜 · 매입가 · 이력 · 견적 부품표는 그대로)
  const [prom, setProm] = useState(null)        // { item, mode: 'js' | 'cust', code, cat, busy }
  const promote = (item) => setProm({ item, mode: 'js', code: '', cat: '', busy: false })
  async function doPromote() {
    const { item, mode } = prom
    setProm((p) => ({ ...p, busy: true }))
    try {
      let code = ''
      if (mode === 'cust') {
        code = String(prom.code || '').trim().toUpperCase()
        if (!code) throw new Error('고객사 품번을 적어 주세요')
      } else if (item.js_code) code = String(item.js_code).trim().toUpperCase()
      else {
        if (!prom.cat) throw new Error('JS 코드 분류를 골라 주세요')
        const { data, error } = await supabase.rpc('pm_next_js_code', { p_cat: prom.cat })
        if (error) throw new Error('JS 코드 채번 실패 — ' + error.message)
        code = String(data || '').trim().toUpperCase()
        if (!code) throw new Error('JS 코드 채번 결과가 비었습니다')
        const { error: e2 } = await supabase.from('items').update({ js_code: code }).eq('id', item.id)
        if (e2) throw e2
      }
      const r = await promoteTempCode(item, code)
      // 바뀐 부품표 줄만 다시 점검 (v4.220.0 — 예전엔 접수 품목 전부를 다시 봐서 13초쯤)
      await recheckPasteLines(r.lineIds).catch(swallow('정식 코드 전환 뒤 견적 부품표 다시 점검'))
      qc.invalidateQueries(['items'])
      setProm(null)
      toastSuccess(`${item.std_code} → ${r.code}${r.merged ? (r.removed ? ' — 있던 품목으로 옮기고 임시 품목은 지웠습니다' : ' — 있던 품목으로 옮겼습니다 (임시 품목은 「옮김」 표시로 남김)') : ' · 임시코드 없어짐'}${r.rfqIds.length ? ` · 견적 접수 ${r.rfqIds.length}건 다시 점검` : ''}`)
    } catch (e) { toastError('정식 코드 전환 실패: ' + (e.message || e)); setProm((p) => (p ? { ...p, busy: false } : p)) }
  }
  // 고객사 코드 미지정 임시 품목 → JS 코드로 자동 전환 (v4.218.0) — JS 코드가 붙은 TMP 품목만
  async function autoJs(quiet) {
    try {
      const r = await autoPromoteTempJs()
      await recheckPasteLines(r.lineIds).catch(swallow('JS 코드 자동 전환 뒤 견적 부품표 다시 점검'))
      if (r.done.length) { qc.invalidateQueries({ queryKey: ['items'] }); toastSuccess(`임시코드 ${r.done.length}건 → JS 코드로 전환 (${r.done.slice(0, 3).map((x) => `${x.from}→${x.code}`).join(', ')}${r.done.length > 3 ? ' …' : ''})`) }
      if (r.failed.length && !quiet) toastError(`JS 코드 전환 못 함 ${r.failed.length}건 — ${r.failed[0].code}: ${r.failed[0].msg}`)
    } catch (e) { if (!quiet) toastError('JS 코드 자동 전환 실패: ' + (e.message || e)) }
  }
  useEffect(() => { autoJs(true) }, [])   // eslint-disable-line react-hooks/exhaustive-deps -- 화면 열 때 한 번 (예전에 JS 코드가 붙은 임시 품목)
  const [search, setSearch] = useState('')
  const [searchField, setSearchField] = useState('전체')  // 전체/코드/품명/규격/구매처
  const [catFilter, setCatFilter] = useState('전체')
  const [query, setQuery] = useState({ search:'', type:'전체', field:'전체' })
  const [showForm, setShowForm] = useState(false)
  const [form, setForm] = useState(EMPTY)
  const [editId, setEditId] = useState(null)
  const [codeModal, setCodeModal] = useState(null)
  const [codeForm, setCodeForm] = useState({ customer_id:'', customer_code:'', customer_name:'' })
  const [bulkMode, setBulkMode] = useState(false)
  const [showCheck, setShowCheck] = useState(false)   // 🏷 승인 제조사 점검 (v4.174.0)
  const [visibleCount, setVisibleCount] = useState(300)
  const [selected, setSelected] = useState(() => new Set())

  // 훅은 객체({id:true})로 다루므로 Set 과 이어준다
  const setSelObj = useCallback((updater) => {
    setSelected(prev => {
      const obj = {}; prev.forEach(id => { obj[id] = true })
      const next = typeof updater === 'function' ? updater(obj) : updater
      const out = new Set()
      Object.entries(next).forEach(([k, v]) => { if (v) out.add(k) })
      return out
    })
  }, [])
  const { rowProps } = useRowSelect(setSelObj)
  const [bulkForm, setBulkForm] = useState({ lt_weeks:'', safety_stock:'', dept:'', prod_managed:'', stock_managed:'', vendor_id:'' })

  const { data: items=[], isLoading } = useQuery({
    queryKey:['items',query], queryFn:()=>fetchItems(query.search, query.type, query.field)
  })
  const { data: customers=[] } = useCustomers()
  const custName = (id) => customers.find(c=>c.id===id)?.name || ''
  const { data: vendorList=[] } = useQuery({ queryKey:['vendorList'], queryFn:fetchVendorList })

  // 세부 분류(구분) 필터 — js_code 기준 클라이언트 필터
  const shown = catFilter === '전체' ? items : items.filter(i => catOf(i) === catFilter)

  // 보이는 품목의 고객사 승인 제조사 · 최신 REV (v4.171.0) — 표가 없으면 빈 값
  const metaIds = shown.slice(0, visibleCount).map(i => i.id)
  const { data: meta = { mfr: {}, rev: {} } } = useQuery({
    queryKey: ['itemMeta', metaIds.length, metaIds[0], metaIds[metaIds.length - 1]],
    queryFn: () => fetchItemMeta(metaIds),
    enabled: metaIds.length > 0,
    staleTime: 60_000,
  })
  const [editObj, setEditObj] = useState(null)   // 목록 밖에서 연 품목(승인 점검 「수정」)도 상세를 보이게
  const editItem = editId ? (items.find(i => i.id === editId) || (editObj?.id === editId ? editObj : null)) : null

  const saveMut = useMutation({
    mutationFn: async (data) => {
      const payload = {
        std_code: data.std_code,
        js_code: data.js_code || null,
        name: data.name,
        type: data.type,
        unit: data.unit,
        spec: data.spec || null,
        lt_weeks: data.lt_weeks ? Number(data.lt_weeks) : 0,
        moq: Number(data.moq) > 0 ? Number(data.moq) : null,   // v4.213.0 — 매출견적서가 쓰는 MOQ
        safety_stock: data.safety_stock ? Number(data.safety_stock) : 0,
        manufacturer: data.manufacturer || null,
        manufacturer_code: data.manufacturer_code || null,
        purchase_price: data.purchase_price ? Number(data.purchase_price) : null,
        dept: data.dept || null,
        vendor_id: data.vendor_id || null,
        memo: data.memo || null,
        prod_managed: !!data.prod_managed,
        stock_managed: data.stock_managed !== false,
        proc_order: !!data.proc_order,
      }
      // 개당 무게(g) — 바꿨을 때만 보낸다 (DB 설정 전에도 다른 칸 저장은 그대로 되게)
      const uw = String(data.unit_weight ?? '').trim()
      if (uw !== String(data._uw0 ?? '').trim()) {
        if (uw !== '' && !(Number(uw) > 0)) throw new Error('개당 무게는 0보다 큰 숫자(g)로 넣어 주세요')
        payload.unit_weight = uw === '' ? null : Math.round(Number(uw) * 10000) / 10000
      }
      if (editId) {
        const { error } = await supabase.from('items').update(payload).eq('id', editId)
        if (error) throw error
      } else {
        const { error } = await supabase.from('items').insert(payload)
        if (error) throw error
      }
    },
    onSuccess: (_, data) => { qc.invalidateQueries(['items']); setForm(EMPTY); setShowForm(false); setEditId(null); if (isTempCode(data?.std_code) && data?.js_code) autoJs() },
    onError: (e) => toastError('오류: ' + e.message),
  })

  const deleteMut = useMutation({
    // 안전 삭제 (v4.313.5) — 재고 0 · 쓴 기록 없는 품목만. 빈 재고 줄 때문에 막히던 것(inventory_item_id_fkey)을 같이 정리
    //   쓰인 품목이면 지우지 않고 「왜」를 알려 준다 · SQL 전이면 예전 방식 그대로
    mutationFn: async (id) => {
      const { data, error } = await supabase.rpc('pm_item_delete_safe', { p_id: id })
      if (error && /pm_item_delete_safe|PGRST202|42883/.test((error.code || '') + ' ' + (error.message || ''))) {
        const r = await supabase.from('items').delete().eq('id', id); if (r.error) throw r.error
        return { ok: true }
      }
      if (error) throw error
      if (!data?.ok) throw new Error('지울 수 없어요 — ' + (data?.why || []).join(' · ') + ' (쓴 기록이 있는 품목은 남겨 두는 게 맞아요)')
      return data
    },
    onSuccess: () => { qc.invalidateQueries(['items']); toastSuccess('삭제했어요') },
    onError: (e) => toastError(/inventory_item_id_fkey|foreign key/i.test(e.message) ? '지울 수 없어요 — 재고 · 입출고 등 쓴 기록이 남아 있어요' : e.message),
  })

  // 기준코드 채번 — 분류를 고르면 다음 번호를 제안한다.
  // items 와 pm_code_map(ecount 매핑) 양쪽 최대값을 보므로 번호가 겹치지 않는다.
  const { data: nextCodes = [] } = useQuery({
    queryKey: ['nextJsCodes', showForm, !!prom],
    enabled: !!showForm || !!prom,
    staleTime: 0,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('pm_next_js_codes')
      if (error) return []
      return data || []
    },
  })

  async function pickNextCode(cat) {
    if (!cat) return
    // 저장 직전이 아니라도 최신값을 다시 조회해 중복을 줄인다
    const { data, error } = await supabase.rpc('pm_next_js_code', { p_cat: cat })
    if (error) { toastError('채번 실패: ' + error.message); return }
    setForm(v => ({ ...v, js_code: data }))
    toastSuccess(`기준코드 ${data} 부여`)
  }

  const addCodeMut = useMutation({
    mutationFn: async ({ itemId, customer_id, customer_code, customer_name }) => {
      const { error } = await supabase.from('customer_item_codes')
        .upsert({ item_id:itemId, customer_id, customer_code, customer_name }, { onConflict:'customer_id,customer_code' })
      if (error) throw error
    },
    onSuccess: () => { qc.invalidateQueries(['items']); setCodeModal(null); setCodeForm({ customer_id:'', customer_code:'', customer_name:'' }) },
    onError: (e) => toastError('오류: ' + e.message),
  })

  const deleteCodeMut = useMutation({
    mutationFn: async (id) => { const { error } = await supabase.from('customer_item_codes').delete().eq('id', id); if (error) throw error },
    onSuccess: () => qc.invalidateQueries(['items']),
  })

  const bulkMut = useMutation({
    mutationFn: async () => {
      const patch = {}
      if (bulkForm.lt_weeks !== '') patch.lt_weeks = Number(bulkForm.lt_weeks)
      if (bulkForm.safety_stock !== '') patch.safety_stock = Number(bulkForm.safety_stock)
      if (bulkForm.dept.trim() !== '') patch.dept = bulkForm.dept.trim()
      if (bulkForm.prod_managed !== '') patch.prod_managed = bulkForm.prod_managed === 'true'
      if (bulkForm.stock_managed !== '') patch.stock_managed = bulkForm.stock_managed === 'true'
      // 구매처 일괄변경 (v4.167.1) — '__none' 은 구매처 비우기
      if (bulkForm.vendor_id !== '') patch.vendor_id = bulkForm.vendor_id === '__none' ? null : bulkForm.vendor_id
      if (Object.keys(patch).length === 0 || selected.size === 0) return
      const ids = [...selected]
      for (let i = 0; i < ids.length; i += 200) {
        const { error } = await supabase.from('items').update(patch).in('id', ids.slice(i, i + 200))
        if (error) throw error
      }
    },
    onError: (e) => toastError('일괄수정 실패: ' + e.message),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['items'] }); toastSuccess(`${selected.size}건 일괄수정 완료`); setSelected(new Set()); setBulkForm({ lt_weeks:'', safety_stock:'', dept:'', prod_managed:'', stock_managed:'', vendor_id:'' }) },
  })

  function toggleSel(id) {
    setSelected(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n })
  }

  function handleEdit(item) {
    setForm({
      std_code: item.std_code||'', js_code: item.js_code||'', name: item.name||'', type: item.type||'자재',
      proc_order: !!item.proc_order,
      unit: item.unit||'EA', spec: item.spec||'',
      lt_weeks: item.lt_weeks||'', moq: item.moq ?? '', safety_stock: item.safety_stock||'',
      manufacturer: item.manufacturer||'', manufacturer_code: item.manufacturer_code||'',
      purchase_price: item.purchase_price||'', dept: item.dept||'',
      vendor_id: item.vendor_id||'', memo: item.memo||'', prod_managed: !!item.prod_managed, stock_managed: item.stock_managed !== false,
      unit_weight: item.unit_weight ?? '', _uw0: item.unit_weight ?? '',
    })
    setEditId(item.id); setEditObj(item); setShowForm(true)
  }

  const [vendorImport, setVendorImport] = useState(null)
  const [vProg, setVProg] = useState(null)   // 적용 진행 { done, total } — 화면 표시용
  const vendorFileRef = useRef(null)

  async function handleVendorFile(e) {
    const file = e.target.files?.[0]; if (e.target) e.target.value = ''
    if (!file) return
    try {
      const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' })
      const ws = wb.Sheets[wb.SheetNames[0]]
      const rows = XLSX.utils.sheet_to_json(ws, { defval: '' })
      const parsed = rows.map(r => ({
        std_code: String(r['기준코드'] ?? r['코드'] ?? '').trim(),
        vendorName: String(r['구매처'] ?? '').trim(),
      })).filter(r => r.std_code && r.vendorName)
      if (!parsed.length) { toastError('기준코드+구매처가 채워진 행이 없습니다'); return }
      const codes = [...new Set(parsed.map(r => r.std_code))]
      const imap = {}
      for (let i = 0; i < codes.length; i += 300) {
        const { data } = await supabase.from('items').select('id,std_code,vendor_id,vendors(name)').in('std_code', codes.slice(i, i + 300))
        ;(data || []).forEach(x => { imap[x.std_code] = { id: x.id, vendor_id: x.vendor_id, cur: x.vendors?.name || '' } })
      }
      const vmap = {}
      vendorList.forEach(v => { vmap[String(v.name).trim().toLowerCase()] = v.id })
      const toUpdate = [], itemNF = new Set(), vendorNF = new Set(); let nochange = 0
      for (const r of parsed) {
        const it = imap[r.std_code]
        const vid = vmap[r.vendorName.toLowerCase()]
        if (!it) { itemNF.add(r.std_code); continue }
        if (!vid) { vendorNF.add(r.vendorName); continue }
        if (it.vendor_id === vid) { nochange++; continue }
        toUpdate.push({ std_code: r.std_code, vendor_id: vid, vendorName: r.vendorName, cur: it.cur })
      }
      setVendorImport({ toUpdate, itemNF: [...itemNF], vendorNF: [...vendorNF], nochange, total: parsed.length })
    } catch (err) { toastError('파일 읽기 오류: ' + (err?.message || err)) }
  }

  const applyVendorMut = useMutation({
    mutationFn: async () => {
      const byVendor = {}
      for (const u of vendorImport.toUpdate) { (byVendor[u.vendor_id] ||= []).push(u.std_code) }
      let done = 0
      setVProg({ done: 0, total: vendorImport.toUpdate.length })
      try {
        for (const [vid, list] of Object.entries(byVendor)) {
          for (let i = 0; i < list.length; i += 200) {
            const { error } = await supabase.from('items').update({ vendor_id: vid }).in('std_code', list.slice(i, i + 200))
            if (error) throw error
            done += list.slice(i, i + 200).length
            setVProg({ done, total: vendorImport.toUpdate.length })
          }
        }
      } finally { setVProg(null) }
    },
    onSuccess: () => { qc.invalidateQueries(['items']); const n = vendorImport.toUpdate.length; setVendorImport(null); toastSuccess(`구매처 일괄 업데이트 완료 — ${n}건`) },
    onError: (e) => toastError('업데이트 오류: ' + e.message),
  })

  function exportExcel() {
    const data = shown.map(item => ({
      '기준코드':item.js_code || item.std_code || '',
      'STD코드':item.std_code || '',
      '고객사코드':(item.customer_item_codes||[]).map(c=>c.customer_code).filter(Boolean).join(', '),
      '품명':item.name, '구분':catOf(item), '자재구분':item.type, '단위':item.unit,
      'LT(주)':item.lt_weeks, 'MOQ':item.moq ?? '', '안전재고':item.safety_stock, '매입가':item.purchase_price||'',
      '관리부서':item.dept||'', '재고관리':item.stock_managed!==false?'관리':'제외', '규격':item.spec||'', '구매처':item.vendors?.name||'',
      '개당무게(g)':item.unit_weight ?? '',
    }))
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(data), '기준코드DB')
    XLSX.writeFile(wb, `기준코드DB_${todayISO()}.xlsx`)
  }

  const f = k => e => setForm(prev => ({...prev, [k]: e.target.value}))

  return (
    <div className="space-y-4">
      {confirmEl}
      {prom && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" data-tmp-modal>
          <div className="w-full max-w-lg bg-white rounded-2xl shadow-xl p-5 space-y-3" role="dialog" aria-modal="true">
            <h3 className="text-[16px] font-extrabold">{prom.item.std_code} — 정식 코드로 바꿉니다</h3>
            <div className="rounded-lg bg-slate-50 border border-slate-200 px-3 py-2 text-[13px] text-slate-600">{[prom.item.name, prom.item.manufacturer, prom.item.manufacturer_code].filter(Boolean).join(' · ')}</div>
            <label className={`flex gap-2.5 items-start rounded-xl border p-3 cursor-pointer ${prom.mode === 'js' ? 'border-violet-400 bg-violet-50' : 'border-slate-200'}`}>
              <input type="radio" className="mt-1" checked={prom.mode === 'js'} onChange={() => setProm((p) => ({ ...p, mode: 'js' }))} />
              <span className="flex-1 text-[13px]">
                <b>고객사가 코드를 정해 주지 않음 → JS 코드로</b>
                {prom.item.js_code
                  ? <span className="block text-slate-500 mt-0.5">이 품목의 JS 코드 <b className="font-mono text-violet-700">{prom.item.js_code}</b> 가 기준코드가 됩니다.</span>
                  : (<span className="block mt-1.5">
                      <span className="block text-slate-500 mb-1">JS 코드가 없습니다 — 분류를 고르면 다음 번호로 새로 붙입니다.</span>
                      <select value={prom.cat} onChange={(e) => setProm((p) => ({ ...p, mode: 'js', cat: e.target.value }))} data-tmp-cat
                        className="h-9 px-2 text-[13px] border border-slate-200 rounded-lg bg-white w-full">
                        <option value="">분류 고르기</option>
                        {nextCodes.map((c) => <option key={c.code} value={c.code}>{c.code} {c.label} → {c.next_code}</option>)}
                      </select>
                    </span>)}
              </span>
            </label>
            <label className={`flex gap-2.5 items-start rounded-xl border p-3 cursor-pointer ${prom.mode === 'cust' ? 'border-violet-400 bg-violet-50' : 'border-slate-200'}`}>
              <input type="radio" className="mt-1" checked={prom.mode === 'cust'} onChange={() => setProm((p) => ({ ...p, mode: 'cust' }))} />
              <span className="flex-1 text-[13px]">
                <b>고객사 품번이 있음</b>
                <input value={prom.code} onChange={(e) => setProm((p) => ({ ...p, mode: 'cust', code: e.target.value }))} placeholder="예: ED-IE0441400 · AX-110173680" data-tmp-code
                  className="mt-1.5 w-full h-9 px-2.5 text-[13px] font-mono border border-slate-200 rounded-lg" />
                <span className="block text-[12px] text-slate-400 mt-1">이미 있는 코드면 견적 부품표를 그 품목으로 옮기고 임시 품목은 지웁니다.</span>
              </span>
            </label>
            <p className="text-[12px] text-slate-400">어느 쪽이든 TMP- 임시코드는 없어지고, 매입가 · 이력 · 견적 부품표는 그대로 이어집니다.</p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setProm(null)} disabled={prom.busy} className="h-[38px] px-4 rounded-[9px] border border-slate-200 text-[13px] font-bold text-slate-600">취소</button>
              <button type="button" onClick={doPromote} disabled={prom.busy || (prom.mode === 'js' && !prom.item.js_code && !prom.cat) || (prom.mode === 'cust' && !prom.code.trim())} data-tmp-ok
                className="h-[38px] px-4 rounded-[9px] bg-violet-600 text-white text-[13px] font-bold disabled:opacity-40">{prom.busy ? '바꾸는 중…' : '정식 코드로'}</button>
            </div>
          </div>
        </div>
      )}
      <PageHead crumb="기초자료" title="기준코드 DB"
        desc="모든 품목의 기준코드(JS-) · 품명 · 제조사 · 구매처를 관리합니다. 고객사 코드와의 연결은 「기준코드 매핑」에서 합니다."></PageHead>
      <div className="flex items-center gap-3 flex-wrap">
        <select value={searchField} onChange={e=>{ setSearchField(e.target.value); setQuery({search, type:'전체', field:e.target.value}) }}
          className="px-2 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 bg-white">
          {['전체','코드','품명','규격','구매처'].map(f=><option key={f} value={f}>{f}</option>)}
        </select>
        {/* 검색 — 휴대폰은 엔터 키가 「이동 · 완료」라 안 먹을 때가 있어 버튼을 같이 둔다 (v4.74.2)
            form 으로 감싸 키보드의 「검색」 키로도 실행되게 */}
        <form data-items-search className="flex w-full sm:w-auto gap-1.5"
          onSubmit={e=>{ e.preventDefault(); e.target.querySelector('input')?.blur(); setQuery({search, type:'전체', field:searchField}) }}>
          <input type="search" enterKeyHint="search" value={search} onChange={e=>setSearch(e.target.value)}
            placeholder={searchField==='전체' ? "코드·품명·제조사·구매처 검색 (17* = 17로 시작)" : `${searchField}(으)로 검색 (17* = 17로 시작)`}
            className="flex-1 min-w-0 sm:w-64 px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"/>
          <button type="submit" className="px-3 py-2 text-sm font-bold rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 whitespace-nowrap">🔍 검색</button>
        </form>
        <select value={catFilter} onChange={e=>setCatFilter(e.target.value)}
          className="px-2 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 bg-white">
          <option value="전체">구분 전체</option>
          {CAT_LIST.map(c=><option key={c} value={c}>{c}</option>)}
        </select>
        <div className="flex-1"/>
        <span className="text-xs text-slate-400 font-semibold">{shown.length}개{shown.length>visibleCount && ` (${visibleCount}개 표시)`}</span>
        {items._partial && (
          <span className="text-xs text-amber-600 font-semibold" title="품목이 많아 전체를 불러오지 않습니다">
            · 최근 등록 {items.length}건만 표시 — 검색하면 전체에서 찾습니다
          </span>
        )}
        <button onClick={exportExcel}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 text-slate-600 bg-white hover:bg-slate-50">
          📥 엑셀 추출
        </button>
        <button onClick={()=>vendorFileRef.current?.click()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg border border-emerald-300 text-emerald-700 bg-emerald-50 hover:bg-emerald-100">
          📤 구매처 일괄매칭
        </button>
        <input ref={vendorFileRef} type="file" accept=".xlsx,.xls" className="hidden" onChange={handleVendorFile} />
        <button data-mfr-check-open onClick={()=>setShowCheck(v=>!v)}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg border ${showCheck?'bg-violet-600 text-white border-violet-600':'border-violet-200 text-violet-700 bg-violet-50 hover:bg-violet-100'}`}>
          🏷 승인 점검
        </button>
        <button onClick={()=>{ setBulkMode(v=>!v); setSelected(new Set()) }}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg border ${bulkMode?'bg-amber-500 text-white border-amber-500':'border-slate-200 text-slate-600 bg-white hover:bg-slate-50'}`}>
          ✏️ 일괄수정
        </button>
        <button onClick={()=>{ setForm(EMPTY); setEditId(null); setShowForm(!showForm) }}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg bg-indigo-600 text-white hover:bg-indigo-700">
          ➕ 품목 추가
        </button>
      </div>

      {vendorImport && (
        <div className="rounded-xl border border-emerald-300 bg-emerald-50/40 p-4 space-y-3" data-vendor-import>
          <div className="max-w-[520px]"><Stepper steps={['엑셀 고르기', '미리보기 점검', '적용']} cur={applyVendorMut.isPending ? 2 : 1} /></div>
          {vProg && vProg.total > 200 && <div className="max-w-[520px]"><ProgressBar done={vProg.done} total={vProg.total} label="구매처 적용 중" /></div>}
          <div className="flex items-center justify-between flex-wrap gap-2">
            <p className="text-sm font-bold text-emerald-800">📤 구매처 일괄매칭 미리보기 <span className="text-slate-400 font-normal">· 파일 {vendorImport.total}행</span></p>
            <div className="flex gap-2">
              <button onClick={()=>setVendorImport(null)} className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 text-slate-500 bg-white hover:bg-slate-50">취소</button>
              <button onClick={()=>applyVendorMut.mutate()} disabled={applyVendorMut.isPending || !vendorImport.toUpdate.length}
                className="px-3 py-1.5 text-xs font-bold rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-40">
                {applyVendorMut.isPending ? <span className="inline-flex items-center gap-1.5"><Spin />적용 중…</span> : `⚡ ${vendorImport.toUpdate.length}건 적용`}
              </button>
            </div>
          </div>
          <div className="flex flex-wrap gap-2 text-xs">
            <span className="px-2.5 py-1 rounded-lg bg-emerald-100 text-emerald-700 font-bold">변경 {vendorImport.toUpdate.length}건</span>
            <span className="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-500 font-semibold">변동없음 {vendorImport.nochange}건</span>
            {vendorImport.vendorNF.length>0 && <span className="px-2.5 py-1 rounded-lg bg-amber-100 text-amber-700 font-bold">미등록 구매처 {vendorImport.vendorNF.length}개</span>}
            {vendorImport.itemNF.length>0 && <span className="px-2.5 py-1 rounded-lg bg-rose-100 text-rose-600 font-semibold">품목없음 {vendorImport.itemNF.length}개</span>}
          </div>
          {vendorImport.vendorNF.length>0 && (
            <div className="rounded-lg border border-amber-200 bg-white p-3">
              <p className="text-xs font-bold text-amber-700 mb-1">⚠️ 협력사 DB에 없는 구매처 — 매칭에서 제외됨 (협력사에 먼저 등록하거나 이름 확인 필요)</p>
              <p className="text-xs text-slate-600 leading-relaxed">{vendorImport.vendorNF.join(' · ')}</p>
            </div>
          )}
          {vendorImport.itemNF.length>0 && (
            <details className="rounded-lg border border-rose-200 bg-white p-3">
              <summary className="text-xs font-bold text-rose-600 cursor-pointer">품목 DB에 없는 기준코드 {vendorImport.itemNF.length}개</summary>
              <p className="text-xs text-slate-500 mt-1.5 leading-relaxed">{vendorImport.itemNF.join(' · ')}</p>
            </details>
          )}
          {vendorImport.toUpdate.length>0 && (
            <details className="rounded-lg border border-emerald-200 bg-white p-3">
              <summary className="text-xs font-bold text-emerald-700 cursor-pointer">변경 대상 {vendorImport.toUpdate.length}건 미리보기</summary>
              <div className="mt-2 max-h-60 overflow-auto">
                <table className="w-full text-xs">
                  <thead className="text-slate-400 border-b border-slate-100">
                    <tr><th className="text-left py-1 px-1 font-semibold">기준코드</th><th className="text-left py-1 px-1 font-semibold">기존 구매처</th><th className="text-left py-1 px-1 font-semibold">→ 새 구매처</th></tr>
                  </thead>
                  <tbody>
                    {vendorImport.toUpdate.slice(0,200).map((u,i)=>(
                      <tr key={i} className="border-b border-slate-50">
                        <td className="py-1 px-1 font-mono text-indigo-600">{u.std_code}</td>
                        <td className="py-1 px-1 text-slate-400">{u.cur || '—'}</td>
                        <td className="py-1 px-1 font-semibold text-emerald-700">{u.vendorName}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {vendorImport.toUpdate.length>200 && <p className="text-[11px] text-slate-400 mt-1.5">… 외 {vendorImport.toUpdate.length-200}건 (적용 시 전부 반영)</p>}
              </div>
            </details>
          )}
        </div>
      )}

      {showCheck && <MfrCheckPanel onClose={()=>setShowCheck(false)} onEdit={async (id)=>{
        const { data, error } = await supabase.from('items').select('*, vendors(id,name), customer_item_codes(id,customer_code,customer_id)').eq('id', id).maybeSingle()
        if (error || !data) { toastError('품목을 불러오지 못했습니다'); return }
        handleEdit(data); setTimeout(()=>document.querySelector('[data-item-meta]')?.scrollIntoView({ behavior:'smooth', block:'center' }), 400)
      }} />}

      {bulkMode && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 space-y-3">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-xs font-bold text-amber-700">일괄수정</span>
            <span className="text-xs text-slate-500">선택 {selected.size}건</span>
            <button onClick={()=>setSelected(new Set(shown.map(i=>i.id)))}
              className="px-2 py-1 text-xs font-semibold rounded border border-amber-300 text-amber-700 bg-white hover:bg-amber-100">검색결과 전체선택</button>
            <button onClick={()=>setSelected(new Set())}
              className="px-2 py-1 text-xs font-semibold rounded border border-slate-200 text-slate-500 bg-white hover:bg-slate-50">해제</button>
            <span className="text-[11px] text-slate-400">· 값 입력한 항목만 변경 (빈칸은 유지) · 행 체크로 선택</span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-6 gap-3">
            <div data-bulk-vendor>
              <label className="block text-xs font-bold text-slate-500 mb-1">구매처 🏢</label>
              <select value={bulkForm.vendor_id} onChange={e=>setBulkForm(f=>({...f,vendor_id:e.target.value}))}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-amber-500 bg-white">
                <option value="">변경 안 함</option>
                <option value="__none">구매처 비우기</option>
                {vendorList.map(v=><option key={v.id} value={v.id}>{v.name}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-500 mb-1">LT (주)</label>
              <input type="number" value={bulkForm.lt_weeks} onChange={e=>setBulkForm(f=>({...f,lt_weeks:e.target.value}))} placeholder="변경 안 함"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-amber-500"/>
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-500 mb-1">안전재고</label>
              <input type="number" value={bulkForm.safety_stock} onChange={e=>setBulkForm(f=>({...f,safety_stock:e.target.value}))} placeholder="변경 안 함"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-amber-500"/>
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-500 mb-1">관리부서</label>
              <input value={bulkForm.dept} onChange={e=>setBulkForm(f=>({...f,dept:e.target.value}))} placeholder="변경 안 함"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-amber-500"/>
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-500 mb-1">생산관리 대상 🏭</label>
              <select value={bulkForm.prod_managed} onChange={e=>setBulkForm(f=>({...f,prod_managed:e.target.value}))}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-amber-500 bg-white">
                <option value="">변경 안 함</option>
                <option value="true">대상으로 지정</option>
                <option value="false">대상 해제</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-500 mb-1">재고관리 대상 📦</label>
              <select value={bulkForm.stock_managed} onChange={e=>setBulkForm(f=>({...f,stock_managed:e.target.value}))}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-amber-500 bg-white">
                <option value="">변경 안 함</option>
                <option value="true">대상으로 지정</option>
                <option value="false">대상 해제 (부족자재 제외)</option>
              </select>
            </div>
          </div>
          <div className="flex justify-end">
            <button onClick={async ()=>{
                // 구매처를 바꿀 때는 지금 구매처가 무엇인지 보여 주고 한 번 묻는다 (발주 기본 구매처가 바뀜)
                if (bulkForm.vendor_id !== '') {
                  const to = bulkForm.vendor_id === '__none' ? '(비움)' : (vendorList.find(v=>v.id===bulkForm.vendor_id)?.name || '')
                  const sel = items.filter(i=>selected.has(i.id))
                  const cnt = {}; sel.forEach(i=>{ const k=i.vendors?.name||'(없음)'; cnt[k]=(cnt[k]||0)+1 })
                  if (!(await ask({ title: `선택 ${selected.size}건의 구매처를 「${to}」(으)로 바꿀까요?`,
                    desc: '품목의 기본 구매처만 바뀝니다. 이미 만든 발주의 구매처는 그대로이고, 새로 발주할 때 이 구매처가 기본으로 채워집니다.',
                    items: Object.entries(cnt).sort((a,b)=>b[1]-a[1]).slice(0,6).map(([k,n])=>`지금 ${k} · ${n}건`),
                    okText: '바꾸기' }))) return
                }
                bulkMut.mutate()
              }}
              disabled={selected.size===0 || (bulkForm.lt_weeks===''&&bulkForm.safety_stock===''&&bulkForm.dept.trim()===''&&bulkForm.prod_managed===''&&bulkForm.stock_managed===''&&bulkForm.vendor_id==='') || bulkMut.isPending}
              className="px-4 py-2 text-xs font-bold rounded-lg bg-amber-500 text-white hover:bg-amber-600 disabled:opacity-40">
              {bulkMut.isPending ? <span className="inline-flex items-center gap-1.5"><Spin />수정 중…</span> : `선택 ${selected.size}건 일괄수정`}
            </button>
          </div>
        </div>
      )}

      {showForm && (
        <div className="rounded-xl border border-indigo-200 bg-indigo-50/30 p-4 space-y-3">
          <p className="text-xs font-bold text-slate-700">{editId ? '품목 수정' : '신규 품목 등록'}</p>
          <div className="grid grid-cols-4 gap-3">
            <div>
              <label className="block text-xs font-bold text-slate-500 mb-1">고객사 코드 *</label>
              <input value={form.std_code} onChange={f('std_code')} placeholder="AX-160003770"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500"/>
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-500 mb-1">
                기준코드 (JS)
                <span className="ml-1 font-normal text-slate-400">분류 선택 시 자동 부여</span>
              </label>
              <div className="flex gap-1">
                <input value={form.js_code} onChange={f('js_code')} placeholder="JS-CA0527"
                  className="flex-1 px-3 py-2 text-sm border border-slate-200 rounded-lg font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500"/>
                <select onChange={e => { pickNextCode(e.target.value); e.target.value = '' }} defaultValue=""
                  title="분류를 고르면 다음 번호가 자동으로 들어갑니다"
                  className="px-2 py-2 text-xs border border-indigo-200 bg-indigo-50 text-indigo-700 rounded-lg font-bold">
                  <option value="">채번</option>
                  {nextCodes.map(c => (
                    <option key={c.code} value={c.code}>{c.code} {c.label} → {c.next_code}</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="col-span-2">
              <label className="block text-xs font-bold text-slate-500 mb-1">품명 *</label>
              <input value={form.name} onChange={f('name')} placeholder="품명"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"/>
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-500 mb-1">구분</label>
              <select value={form.type} onChange={f('type')}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500">
                <option>자재</option><option>가공</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-500 mb-1">단위</label>
              <input value={form.unit} onChange={f('unit')} placeholder="EA"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"/>
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-500 mb-1">LT (주)</label>
              <input type="number" value={form.lt_weeks} onChange={f('lt_weeks')} placeholder="0"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"/>
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-500 mb-1">MOQ</label>
              <input type="number" value={form.moq} onChange={f('moq')} placeholder="최소 주문 수량" data-item-moq
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"/>
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-500 mb-1">안전재고</label>
              <input type="number" value={form.safety_stock} onChange={f('safety_stock')} placeholder="0"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"/>
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-500 mb-1">매입가</label>
              <input type="number" value={form.purchase_price} onChange={f('purchase_price')} placeholder="단가"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"/>
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-500 mb-1">개당 무게 (g)</label>
              <input type="number" inputMode="decimal" value={form.unit_weight ?? ''} onChange={f('unit_weight')} placeholder="예) 0.35"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"/>
              <p className="text-[11px] text-slate-400 mt-0.5">계수저울 실사용 · 칸 실사 「⚖ 무게로」에서도 잴 수 있음</p>
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-500 mb-1">관리부서</label>
              <input value={form.dept} onChange={f('dept')} placeholder="구매자재팀/하네스팀"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"/>
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-500 mb-1">구매처</label>
              <VendorPicker value={form.vendor_id} onChange={id=>setForm(p=>({...p, vendor_id:id}))} />
            </div>
            {/* 제조사·제조사품번은 라벨·불출표·발주서에 쓰인다.
                규격만 있으면 화면에서 고칠 수 없어 따로 둔다. */}
            <div>
              <label className="block text-xs font-bold text-slate-500 mb-1">제조사</label>
              <input value={form.manufacturer || ''} onChange={f('manufacturer')} placeholder="LAPP"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"/>
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-500 mb-1">제조사품번</label>
              <input value={form.manufacturer_code || ''} onChange={f('manufacturer_code')} placeholder="53119030"
                className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"/>
            </div>
            <div className="col-span-2">
              <label className="block text-xs font-bold text-slate-500 mb-1">규격</label>
              <input value={form.spec} onChange={f('spec')} placeholder="제조사 + 제조사품번"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"/>
            </div>
            <div className="flex items-end pb-2">
              <label className="flex items-center gap-2 text-xs font-bold text-slate-600">
                <input type="checkbox" checked={!!form.prod_managed} onChange={e=>setForm(p=>({...p,prod_managed:e.target.checked}))}/>
                생산관리 대상 🏭 <span className="font-normal text-slate-400">(PO 시 호기 자동등록)</span>
              </label>
            </div>
            <div className="flex items-end pb-2">
              <label className="flex items-center gap-2 text-xs font-bold text-slate-600">
                <input type="checkbox" checked={form.stock_managed !== false} onChange={e=>setForm(p=>({...p,stock_managed:e.target.checked}))}/>
                재고관리 대상 📦 <span className="font-normal text-slate-400">(해제 시 부족자재 제외)</span>
              </label>
            </div>
            <div className="col-span-2 flex items-end pb-2">
              <label className="flex items-center gap-2 text-xs font-bold text-slate-600">
                <input type="checkbox" checked={!!form.proc_order} onChange={e=>setForm(p=>({...p,proc_order:e.target.checked}))}/>
                발주 시 판금 취급 🔧 <span className="font-normal text-slate-400">(분류는 그대로, BOM 발주 "판금만"에 같이 포함)</span>
              </label>
            </div>
          </div>
          {editItem && <ItemMetaPanel item={editItem} />}
          <div className="flex gap-2 justify-end">
            <button onClick={()=>{ setShowForm(false); setForm(EMPTY); setEditId(null) }}
              className="px-4 py-2 text-xs font-semibold rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50">취소</button>
            <button onClick={()=>saveMut.mutate(form)}
              disabled={!form.std_code.trim()||!form.name.trim()||saveMut.isPending}
              className="px-4 py-2 text-xs font-bold rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-40">
              {saveMut.isPending ? <span className="inline-flex items-center gap-1.5"><Spin />저장 중…</span> : editId ? '수정 완료' : '등록'}
            </button>
          </div>
        </div>
      )}

      {/* 고객사 코드 추가 모달 */}
      {codeModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-96 p-5" onClick={e=>e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <div>
                <p className="text-sm font-bold text-slate-900">고객사 코드 추가</p>
                <p className="text-xs text-slate-400 mt-0.5">{codeModal.itemName}</p>
              </div>
              <button onClick={()=>setCodeModal(null)} className="text-slate-400 hover:text-slate-600">✕</button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-slate-500 mb-1">고객사 *</label>
                <select value={codeForm.customer_id} onChange={e=>setCodeForm(f=>({...f,customer_id:e.target.value}))}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500">
                  <option value="">선택</option>
                  {customers.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-500 mb-1">고객사 코드 *</label>
                <input value={codeForm.customer_code} onChange={e=>setCodeForm(f=>({...f,customer_code:e.target.value}))}
                  placeholder="고객사 품번"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"/>
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-500 mb-1">고객사 품명 (선택)</label>
                <input value={codeForm.customer_name} onChange={e=>setCodeForm(f=>({...f,customer_name:e.target.value}))}
                  placeholder="고객사 품명"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"/>
              </div>
            </div>
            <div className="flex gap-2 justify-end mt-4">
              <button onClick={()=>setCodeModal(null)}
                className="px-4 py-2 text-xs font-semibold rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50">취소</button>
              <button onClick={()=>addCodeMut.mutate({itemId:codeModal.itemId,...codeForm})}
                disabled={!codeForm.customer_id||!codeForm.customer_code||addCodeMut.isPending}
                className="px-4 py-2 text-xs font-bold rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-40">
                {addCodeMut.isPending ? <span className="inline-flex items-center gap-1.5"><Spin />추가 중…</span> : '추가'}
              </button>
            </div>
          </div>
        </div>
      )}

      {!isLoading && shown.length > visibleCount && (
        <div className="text-center -mb-2">
          <button onClick={()=>setVisibleCount(v=>v+500)}
            className="px-4 py-1.5 text-xs font-bold rounded-lg border border-slate-200 text-slate-500 bg-white hover:bg-slate-50">
            더 보기 ({visibleCount.toLocaleString()} / {shown.length.toLocaleString()})
          </button>
        </div>
      )}
      {isLoading ? (
        <ResizableTable cols={COLS} storageKey="items_cols" fill fillMin={360}>
          {() => <tbody data-items-loading><SkeletonRows cols={COLS.length} rows={10} two={[1]} /></tbody>}
        </ResizableTable>
      ) : (
        <ResizableTable cols={COLS} storageKey="items_cols" fill fillMin={360}>
          {() => (
            <tbody>
              {shown.length===0
                ? <EmptyRow cols={COLS.length} title="품목을 추가해주세요" />
                : shown.slice(0, visibleCount).map(item=>(
                  <tr key={item.id} onDoubleClick={()=>handleEdit(item)}
                    {...(bulkMode ? rowProps(item.id, selected.has(item.id)) : {})}
                    className={`border-b border-slate-100 hover:bg-slate-50 group cursor-pointer ${bulkMode?'select-none':''} ${selected.has(item.id)?'bg-amber-50':''}`}>
                    {/* 1. 기준코드 */}
                    <td className="px-3 py-2 font-mono text-xs font-semibold text-indigo-600 overflow-hidden truncate">
                      {bulkMode && <input type="checkbox" checked={selected.has(item.id)} onChange={()=>toggleSel(item.id)} onClick={e=>e.stopPropagation()} className="mr-2 align-middle"/>}
                      {item.js_code
                        ? <span className="text-violet-700">{item.js_code}</span>
                        : item.std_code}
                      {isTempCode(item.std_code) && <span title="견적용 임시코드 — 고객사 코드가 나오면 「정식 코드로」" className="ml-1 text-[11px] px-1 rounded bg-amber-100 text-amber-700 font-bold" data-tmp-badge>임시</span>}
                      {item.prod_managed && <span title="생산관리 대상" className="ml-1">🏭</span>}{item.stock_managed === false && <span title="재고관리 제외" className="ml-1 text-[11px] px-1 rounded bg-slate-100 text-slate-400 font-bold">재고X</span>}
                    </td>
                    {/* 2. 품명 */}
                    <td className="px-3 py-2 font-semibold text-slate-800 overflow-hidden truncate">
                      {meta.rev?.[item.id] && <span data-item-rev={meta.rev[item.id].ver} title={`고객사 품목 REV ${meta.rev[item.id].ver}${meta.rev[item.id].n > 1 ? ` · 이력 ${meta.rev[item.id].n}개 (더블클릭해서 보기)` : ''}`}
                        className="mr-1.5 inline-flex px-1.5 py-0.5 rounded bg-violet-50 text-violet-700 text-[11px] font-bold font-mono align-middle">{meta.rev[item.id].ver}</span>}
                      {item.name}</td>
                    {/* 3. 구분 */}
                    <td className="px-3 py-2">
                      <span className={`inline-flex items-center px-1.5 py-0.5 rounded-full text-xs font-bold
                        ${badgeOf(catOf(item))}`}>{catOf(item)}</span>
                    </td>
                    {/* 4. 단위 */}
                    <td className="px-3 py-2 text-slate-500">{item.unit}</td>
                    {/* 5. LT */}
                    <td className="px-3 py-2">
                      <span className="px-1.5 py-0.5 rounded text-xs font-semibold bg-slate-100 text-slate-600">{item.lt_weeks||0}W</span>
                      {Number(item.moq) > 0 && <div className="text-[11px] text-slate-400 mt-0.5 whitespace-nowrap" data-item-moq-cell>MOQ {Number(item.moq).toLocaleString()}</div>}
                    </td>
                    {/* 6. 안전재고 */}
                    <td className="px-3 py-2 text-right text-slate-600">{item.safety_stock||0}</td>
                    {/* 7. 매입가 */}
                    <td className="px-3 py-2 text-right text-slate-600">
                      {item.purchase_price ? Number(item.purchase_price).toLocaleString() : '-'}
                    </td>
                    {/* 8. 관리부서 */}
                    <td className="px-3 py-2">
                      {item.dept
                        ? <span className="px-1.5 py-0.5 rounded text-xs font-semibold bg-slate-100 text-slate-600">{item.dept}</span>
                        : <span className="text-slate-300">-</span>}
                    </td>
                    {/* 재고관리 여부 */}
                    <td className="px-3 py-2 text-center">
                      {item.stock_managed !== false
                        ? <span className="px-1.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-600">📦 관리</span>
                        : <span className="px-1.5 py-0.5 rounded-full text-[11px] font-bold bg-slate-100 text-slate-400">제외</span>}
                    </td>
                    {/* 9. 규격 */}
                    <td className="px-3 py-2 text-slate-500 overflow-hidden truncate">
                      {meta.cps?.[item.id] && <span data-item-cps={meta.cps[item.id]} title={`고객사 CPS: ${CPS_INFO[meta.cps[item.id]]?.desc}`}
                        className={`mr-1 inline-block px-1 rounded border text-[9.5px] font-semibold align-middle ${CPS_INFO[meta.cps[item.id]]?.cls}`}>{meta.cps[item.id]}</span>}
                      {(() => {
                        const L = meta.mfr?.[item.id] || []
                        if (!L.length) return null
                        const use = usableMfrs(L), chk = inApproved(item, L)
                        const tip = '고객사 승인 제조사\n' + L.map(m => `· ${mfrTone(m.status).label}  ${m.mfr}  ${realPn(m.mfr_pn) ? m.mfr_pn : '(품명대로)'}`).join('\n')
                        return <span data-item-mfrs={L.length} title={tip}
                          className={`mr-1.5 inline-flex px-1.5 py-0.5 rounded text-[11px] font-bold align-middle ${chk === 'none' || chk === 'dnu' ? 'bg-amber-50 text-amber-700' : use.length > 1 ? 'bg-violet-50 text-violet-700' : 'bg-slate-100 text-slate-500'}`}>
                          {chk === 'none' ? '⚠ 승인목록 밖' : chk === 'dnu' ? '⚠ 사용 금지' : `승인 ${use.length}`}</span>
                      })()}
                      {item.spec||'-'}</td>
                    {/* 10. 구매처 */}
                    <td className="px-3 py-2 text-slate-500 overflow-hidden truncate">
                      {item.vendors?.name
                        ? <span className="px-1.5 py-0.5 rounded text-xs font-semibold bg-emerald-50 text-emerald-700">{item.vendors.name}</span>
                        : <span className="text-slate-300">-</span>}
                    </td>
                    {/* 11. 고객사 코드 */}
                    <td className="px-3 py-2">
                      <div className="flex flex-wrap gap-1 items-center">
                        {item.js_code && (
                          <span className="inline-flex items-center text-xs px-1.5 py-0.5 rounded bg-violet-50 text-violet-600 font-mono font-semibold">
                            {item.std_code}
                          </span>
                        )}
                        {(item.customer_item_codes||[]).map((c,i)=>(
                          <span key={i} className="inline-flex items-center gap-1 text-xs px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 group/code">
                            <span className="text-slate-300 text-xs">{custName(c.customer_id)}</span>
                            {c.customer_code}
                            <button onClick={()=>deleteCodeMut.mutate(c.id)}
                              className="opacity-0 group-hover/code:opacity-100 text-slate-300 hover:text-red-400 transition-opacity ml-0.5">×</button>
                          </span>
                        ))}
                        <button
                          onClick={()=>{ setCodeModal({itemId:item.id,itemName:item.name}); setCodeForm({customer_id:'',customer_code:'',customer_name:''}) }}
                          className="opacity-0 group-hover:opacity-100 text-xs text-indigo-400 hover:text-indigo-600 transition-opacity px-1">
                          +코드
                        </button>
                      </div>
                    </td>
                    {/* 12. 액션 */}
                    <td className="px-3 py-2">
                      <div className="flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                        {isTempCode(item.std_code) && <button onClick={(e)=>{ e.stopPropagation(); promote(item) }} data-tmp-promote
                          className="px-2 py-1 text-xs font-semibold rounded border border-amber-300 bg-amber-50 text-amber-700 hover:bg-amber-100 whitespace-nowrap">정식 코드로</button>}
                        <button onClick={()=>handleEdit(item)}
                          className="px-2 py-1 text-xs font-semibold rounded border border-slate-200 text-slate-500 hover:border-indigo-300 hover:text-indigo-600">수정</button>
                        <button onClick={async()=>{ if(await ask({ title:'이 품목을 삭제할까요?', desc:'기준코드 DB 에서 품목이 지워지며 되돌릴 수 없습니다.', items:[[item.js_code||item.std_code, item.name, item.manufacturer].filter(Boolean).join(' · ')], okText:'삭제', danger:true })) deleteMut.mutate(item.id) }}
                          className="px-2 py-1 text-xs font-semibold rounded border border-slate-200 text-slate-500 hover:border-red-300 hover:text-red-500">삭제</button>
                      </div>
                    </td>
                  </tr>
                ))
              }
            </tbody>
          )}
        </ResizableTable>
      )}
    </div>
  )
}
