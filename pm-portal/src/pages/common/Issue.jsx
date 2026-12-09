import { useState, useMemo, useEffect, useRef } from 'react'
import { toast, toastError, toastSuccess } from '../../lib/toast'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../../lib/supabase'
import { invIn } from '../../lib/sameItem'
import { attachStock } from '../../lib/stockLookup'
import { buildLabelZpl } from '../../lib/labelZpl'
import { deptStyle, deptShort } from '../../lib/bomStyle'
import { buildIssueSheet, openPrint } from '../../lib/issueSheet'
import { todayISO } from '../../lib/utils'
import { useLocation, useNavigate } from 'react-router-dom'
import { markPoIssued, snapIssued, restoreIssued } from '../../lib/poIssue'
import { refreshProcurement } from '../../lib/refresh'
import { useUndo } from '../../components/UndoBar'
import { useCompact } from '../../hooks/useCompact'
import { useFillHeight } from '../../hooks/useFillHeight'
import { moveRows, pickNew, undoMoves, sinceYesterday } from '../../lib/undoMove'
import { addPendingAssys, clearPendingAssys, stampPendingAssys, unstampAssys } from '../../lib/issueAssy'
import { useMyProfile } from '../../hooks/useProfile'
import { must } from '../../lib/db'
import { useConfirm } from '../../components/ux/ConfirmDialog'
import Spin from '../../components/ux/Spin'
import PageHead from '../../components/PageHead'
import { EmptyState } from '../../components/ui/EmptyState'
import { useRemember } from '../../hooks/useRemember'
import { fetchMfrLists, altOf } from '../../lib/altMfr'

// 숫자 입력: 타이핑 중엔 화면만 바꾸고, 칸을 벗어나거나 Enter 때 한 번만 저장
function DraftNum({ value, onCommit, ...rest }) {
  const [draft, setDraft] = useState(null)
  const commit = () => {
    if (draft === null) return
    const v = draft
    setDraft(null)
    if (String(v) !== String(value)) onCommit(v)
  }
  return (
    <input type="number" min="0" {...rest}
      value={draft ?? (value ?? '')}
      onChange={e => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') setDraft(null) }} />
  )
}

const today = () => todayISO()

// 호기별 키팅은 AXCELIS 만 하지만, 다품목 출고는 고객사마다 쓴다.
//   CSK 는 여러 프로젝트 자재를 한 번에 빼기 때문이다.
async function fetchCustomers() {
  const { data } = await supabase.from('customers')
    .select('id,code,name').order('code')
  return data || []
}
// BOM 상위품목 — 드롭다운용.
//   CSK 52 · VM 34 · ED 11 종이라 목록으로 고르는 게 빠르다.
//   AXCELIS 는 780 종이라 검색으로 찾는다.
async function fetchAssys(csId) {
  if (!csId) return []
  const { data } = await supabase
    .from('projects')
    .select('code,name, bom(count)')
    .eq('customer_id', csId)
    .order('code')
  return (data || [])
    .map(p => ({ code: p.code, name: p.name, cnt: p.bom?.[0]?.count || 0 }))
    .filter(p => p.cnt > 0)
}
async function fetchCart(csId) {
  if (!csId) return []
  const { data, error } = await supabase.from('pm_picking').select('*').eq('customer_id', csId).order('created_at')
  if (error) throw error
  return data || []
}

export default function Issue() {
  const qc = useQueryClient()
  const [csCode, setCsCode] = useRemember('issue.cs', 'ax', (v) => typeof v === 'string' && !!v)      // 고객사
  const [itemSearch, setItemSearch] = useState('')
  const [itemHits, setItemHits] = useState([])
  const [picked, setPicked] = useState([])   // 전개 전 담은 목록
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const [ask, confirmEl] = useConfirm()   // 브라우저 기본 확인 창 대신 포털 확인 창 (v4.104.0)
  const [pickTried, setPickTried] = useState(false)   // 「전개해서 담기」를 누른 뒤부터 수량 빈 칸을 그 자리에 표시
  const [cartView] = useState('item')   // 품목 합계로만 본다
  const [excluded, setExcluded] = useState(new Set()) // 불출표 제외 대상 (std_code)

  const { data: customers = [] } = useQuery({ queryKey: ['customers'], queryFn: fetchCustomers })
  const csId = customers.find(c => c.code === csCode)?.id
  const { data: cart = [] } = useQuery({ queryKey: ['picking', csId], queryFn: () => fetchCart(csId), enabled: !!csId })
  const [cartRef, cartH] = useFillHeight(cart.length > 0, 360)   // 장바구니가 화면 아래를 채우게 (v4.64.0)
  // AXCELIS 는 서버 검색(pm_issue_search)이 ASSY 까지 찾아 준다.
  //   다른 고객사는 BOM 상위품목 목록(수십 종)을 받아 두고 검색어로 걸러 ASSY 로 보여준다 — 예전 드롭다운 대신 (v4.55.0)
  const useDropdown = csCode !== 'ax'
  const { data: assys = [] } = useQuery({
    queryKey: ['pickAssys', csId], queryFn: () => fetchAssys(csId),
    enabled: !!csId && useDropdown,
  })
  const [hitSel, setHitSel] = useState(() => new Set())   // 검색 결과에서 여러 개 골라 한 번에 담기 (std_code)
  const [pasteOpen, setPasteOpen] = useState(false)
  const [pasteText, setPasteText] = useState('')
  // 다른 화면(하네스 출도 · 불출)에서 품번 · 수량을 넘겨받으면 붙여넣기 칸에 채워 연다 — 「담기」는 사람이 누른다
  const loc = useLocation()
  const nav = useNavigate()
  const [pasteFrom, setPasteFrom] = useState('')
  // 넘겨받은 고객사 PO 줄 — 출고가 끝나면 「불출 처리할까요?」를 묻는다 (하네스 출도 · 불출, v4.57.0)
  const [handoff, setHandoff] = useState(null)   // { from, rows: [{id, po_number, …}] }
  useEffect(() => {
    const st = loc.state
    if (!st?.issuePaste) return
    if (st.csCode) setCsCode(st.csCode)
    setPasteText(st.issuePaste); setPasteOpen(true); setPasteFrom(st.from || '다른 화면')
    setHandoff(st.poIssue?.length ? { from: st.from || '다른 화면', rows: st.poIssue } : null)
    nav(loc.pathname, { replace: true, state: null })   // 새로고침 · 뒤로가기 때 또 채우지 않게
  }, [loc.state])
  // 불출표에 '어느 상위품번에 몇 개' 를 적으려면 전개할 때 기록해 둬야 한다.
  const [lastAssys, setLastAssys] = useState([])
  const { data: myProfile } = useMyProfile()
  const [byAssyMap, setByAssyMap] = useState({})

  const addMut = useMutation({
    mutationFn: async (rows) => {
      const payload = rows.map(r => ({ ...r, customer_id: csId }))
      const { error } = await supabase.from('pm_picking').insert(payload); if (error) throw error
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['picking', csId] }),
    onError: e => toastError('담기 오류: ' + e.message),
  })
  const updMut = useMutation({
    mutationFn: async ({ id, patch }) => { const { error } = await supabase.from('pm_picking').update(patch).eq('id', id); if (error) throw error },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['picking', csId] }),
    onError: e => toastError('수량 저장 오류: ' + e.message),
  })
  const delMut = useMutation({
    mutationFn: async (id) => { const { error } = await supabase.from('pm_picking').delete().eq('id', id); if (error) throw error },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['picking', csId] }),
    onError: e => toastError('삭제 오류: ' + e.message),
  })
  // 품목 한 줄 빼기 — 그 품목으로 담긴 줄(여러 호기)만 지운다 (v4.166.0)
  const removeItemMut = useMutation({
    mutationFn: async (ids) => {
      for (let i = 0; i < ids.length; i += 200) {
        const { error } = await supabase.from('pm_picking').delete().in('id', ids.slice(i, i + 200)); if (error) throw error
      }
    },
    onSuccess: (_d, ids) => { qc.invalidateQueries({ queryKey: ['picking', csId] }); toastSuccess(`장바구니에서 ${ids.length}줄을 뺐습니다`) },
    onError: e => toastError('빼기 오류: ' + e.message),
  })
  const clearMut = useMutation({
    // 담기함은 같은 고객사를 보는 사람끼리 공유된다. 고객사 전체를 지우면
    // 그 사이 다른 사람이 담은 줄까지 날아가므로, 지금 화면에 보이는 줄만 지운다.
    mutationFn: async (ids) => {
      for (let i = 0; i < ids.length; i += 200) {
        const { error } = await supabase.from('pm_picking').delete().in('id', ids.slice(i, i + 200)); if (error) throw error
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['picking', csId] })
      // 상위품번·제외 표시도 함께 지운다. 남아 있으면 다음 불출표에 섞인다.
      setLastAssys([]); setByAssyMap({}); setExcluded(new Set())
      clearPendingAssys(csId)   // 출고 현황 「상위품목」 대기 줄도 (v4.183.0)
    },
    onError: e => toastError('초기화 오류: ' + e.message),
  })

  // 품목 검색. ASSY 는 고르면 하위가 전개되므로 미리 표시한다.
  //   같은 제조사품번에 코드가 여러 개 등록돼 있고 그중 하나만 재고를 관리한다.
  //   어느 것을 골라야 하는지 보이도록 재고·위치를 함께 붙인다.
  //   글자마다 조회하면 느린 앞 요청이 나중에 도착해 결과를 덮는다 → 입력이 멈춘 뒤 한 번, 순번으로 옛 응답은 버린다.
  const searchTimer = useRef(null)
  const searchSeq = useRef(0)
  // 고객사 BOM 상위품목(ASSY) 중 검색어에 맞는 것 — AXCELIS 밖 고객사용
  function localAssyHits(t) {
    if (!useDropdown) return []
    const k = t.toLowerCase()
    return assys.filter(a => `${a.code} ${a.name || ''}`.toLowerCase().includes(k)).slice(0, 30)
      .map(a => ({ id: 'assy:' + a.code, std_code: a.code, name: a.name, unit: 'EA', is_assy: true, child_cnt: a.cnt, _local: true }))
  }
  function searchItem(v) {
    setItemSearch(v)
    clearTimeout(searchTimer.current)
    const seq = ++searchSeq.current
    if (v.trim().length < 2 || !csId) { setItemHits([]); setHitSel(new Set()); return }
    searchTimer.current = setTimeout(async () => {
      const local = localAssyHits(v.trim())
      const { data, error } = await supabase.rpc('pm_issue_search',
        { p_customer_id: csId, q: v.trim() })
      if (seq !== searchSeq.current) return
      if (error && !local.length) { toastError('검색 실패: ' + error.message); setItemHits([]); return }
      let hits = error ? [] : (data || [])
      try {
        const withStock = await attachStock(hits)
        // 재고가 있는 것을 위로 — 고를 것이 대개 그것이다
        withStock.sort((a, b) => (b.stock > 0) - (a.stock > 0))
        hits = withStock
      } catch { /* 재고를 못 붙여도 검색은 되게 한다 */ }
      if (seq !== searchSeq.current) return
      // ASSY 를 맨 위에. 같은 코드가 서버 결과에도 있으면 그 줄(재고 붙은 것)에 ASSY 표시만 얹는다
      if (local.length) {
        const byCode = new Map(local.map(a => [a.std_code, a]))
        hits = hits.map(h => byCode.has(h.std_code) ? { ...h, is_assy: true, child_cnt: byCode.get(h.std_code).child_cnt } : h)
        const have = new Set(hits.map(h => h.std_code))
        hits = [...local.filter(a => !have.has(a.std_code)), ...hits].sort((a, b) => (b.is_assy ? 1 : 0) - (a.is_assy ? 1 : 0))
      }
      setItemHits(hits); setHitSel(new Set())
    }, 250)
  }

  // 담을 목록 — 여기서 수량을 정한 뒤 한 번에 전개한다
  function pickItem(it) {
    setPicked(prev => {
      const i = prev.findIndex(x => x.std_code === it.std_code)
      if (i >= 0) {
        const next = [...prev]
        next[i] = { ...next[i], qty: (Number(next[i].qty) || 0) + 1 }
        return next
      }
      return [...prev, {
        std_code: it.std_code, name: it.name, unit: it.unit,
        maker: it.maker, maker_code: it.maker_code,
        is_assy: it.is_assy, child_cnt: it.child_cnt, qty: 1,
      }]
    })
    setItemSearch(''); setItemHits([]); searchSeq.current++; clearTimeout(searchTimer.current)
  }

  // 검색 결과에서 체크한 것 한 번에 담기 (각 1개 — 담은 목록에서 수량을 고친다)
  function pickMany() {
    const list = itemHits.filter(h => hitSel.has(h.std_code))
    if (!list.length) return
    setPicked(prev => {
      const next = [...prev]
      list.forEach(it => {
        const i = next.findIndex(x => x.std_code === it.std_code)
        if (i >= 0) next[i] = { ...next[i], qty: (Number(next[i].qty) || 0) + 1 }
        else next.push({ std_code: it.std_code, name: it.name, unit: it.unit, maker: it.maker, maker_code: it.maker_code, is_assy: it.is_assy, child_cnt: it.child_cnt, qty: 1 })
      })
      return next
    })
    toastSuccess(`${list.length}품목 담김 — 아래 목록에서 수량을 고치세요`)
    setItemSearch(''); setItemHits([]); setHitSel(new Set()); searchSeq.current++; clearTimeout(searchTimer.current)
  }

  // 엑셀 붙여넣기 — 품번과 수량을 탭·쉼표·공백으로 나눈다
  async function addPaste() {
    const lines = pasteText.split(/\r?\n/).map(l => l.trim()).filter(Boolean)
    if (!lines.length) { toastError('붙여넣은 내용이 없습니다'); return }
    const want = lines.map(l => {
      const p = l.split(/[\t,]+|\s{2,}/).map(x => x.trim()).filter(Boolean)
      // 품번·품명·수량 순으로 붙여넣는 일이 많다.
      //   숫자인 칸 가운데 마지막 것을 수량으로 본다.
      const nums = p.slice(1).filter(x => /^[0-9]+(\.[0-9]+)?$/.test(x))
      return { code: p[0], qty: Number(nums[nums.length - 1]) || 1 }
    }).filter(x => x.code)

    setBusy(true)
    try {
      // 있는 품번인지 확인한다. 없는 것은 알려 준다.
      const codes = [...new Set(want.map(w => w.code))]
      // AXCELIS 밖 고객사: BOM 상위품목(ASSY) 코드는 받아 둔 목록에서 바로 찾는다 (대소문자 무시)
      const assyBy = new Map(useDropdown ? assys.map(a => [String(a.code).toUpperCase(), a]) : [])
      const map = {}
      codes.forEach(c => { const a = assyBy.get(String(c).toUpperCase()); if (a) map[c] = { code: c, std_code: a.code, name: a.name, unit: 'EA', is_assy: true, child_cnt: a.cnt } })
      const rest = codes.filter(c => !map[c])
      if (rest.length) {
        const { data: found, error: fe } = await supabase.rpc('pm_issue_check_codes',
          { p_customer_id: csId, p_codes: rest })
        if (fe) throw fe
        ;(found || []).forEach(f => { map[f.code] = f })
      }
      const miss = codes.filter(c => !map[c])

      const ok = []
      want.forEach(w => {
        const f = map[w.code]; if (!f) return
        const i = ok.findIndex(x => x.std_code === f.std_code)
        if (i >= 0) ok[i].qty += w.qty
        else ok.push({
          std_code: f.std_code, name: f.name, unit: f.unit,
          is_assy: f.is_assy, child_cnt: f.child_cnt, qty: w.qty,
        })
      })
      if (!ok.length) { toastError('찾은 품목이 없습니다'); return }

      setPicked(prev => {
        const next = [...prev]
        ok.forEach(o => {
          const i = next.findIndex(x => x.std_code === o.std_code)
          if (i >= 0) next[i] = { ...next[i], qty: (Number(next[i].qty) || 0) + o.qty }
          else next.push(o)
        })
        return next
      })
      toastSuccess(`${ok.length}품목 담김`)
      if (miss.length) {
        toastError(`못 찾은 품번 ${miss.length}개: ${miss.slice(0, 3).join(', ')}${miss.length > 3 ? ' 외' : ''}`)
      }
      setPasteText(''); setPasteOpen(false); setPasteFrom('')
    } catch (e) { toastError('실패: ' + e.message) }
    finally { setBusy(false) }
  }

  // 전개 — ASSY 는 하위로, 단품은 그대로. 같은 품목은 합산된다.
  async function explodeAndAdd() {
    if (!picked.length) { toastError('담은 품목이 없습니다'); return }
    const bad = picked.filter(p => !(Number(p.qty) > 0))
    if (bad.length) { setPickTried(true); return }   // 빈 수량 칸 — 그 칸 아래에 표시 (예전엔 위에 알림)
    setBusy(true)
    try {
      const { data, error } = await supabase.rpc('pm_explode_assy', {
        p_customer_id: csId,
        p_items: picked.map(p => ({ code: p.std_code, qty: Number(p.qty) })),
      })
      if (error) throw error
      if (!data?.length) { toastError('전개 결과가 없습니다'); return }

      // 상위품번별 소요량 — 하나씩 따로 전개해 칸을 채운다
      const assys = picked.filter(p => p.is_assy)
      const map = {}
      for (const a of assys) {
        const { data: one } = await supabase.rpc('pm_explode_assy', {
          p_customer_id: csId,
          p_items: [{ code: a.std_code, qty: Number(a.qty) }],
        })
        ;(one || []).forEach(r => {
          map[r.std_code] ??= {}
          map[r.std_code][a.std_code] = r.qty
        })
      }
      setLastAssys(picked.map(p => ({ ...p, qty: Number(p.qty) })))
      setByAssyMap(map)
      // 출고 현황에서 「어떤 상위품목을 몇 대분」 보이게 — 출고 처리 때 이 출고에 붙는다 (v4.183.0)
      await addPendingAssys(csId, assys.map(a => ({ std_code: a.std_code, name: a.name, qty: Number(a.qty) })), myProfile?.name)
      addMut.mutate(data.map(r => ({
        item_id: r.item_id, std_code: r.std_code, name: r.name,
        unit: r.unit, qty: r.qty, issue_qty: r.qty,
        source: 'direct', issued: true,
      })))
      toastSuccess(`${data.length}품목 담김`)
      setPicked([]); setPickTried(false)
    } catch (e) { toastError('전개 실패: ' + e.message) }
    finally { setBusy(false) }
  }

  // 일괄 출고 처리
  // ④ 결품 자동 연동 — 출고 성공 후 생산관리 missing_parts 동기화
  //    결품 발생 → 해당 호기에 자동 기록 / 결품이던 품목이 전량 불출되면 → 자동 해제
  async function syncMissingToProduction(snapshot) {
    const byBox = {}
    snapshot.filter(l => l.source === 'hogi' && l.pn && l.hogi).forEach(l => {
      const k = `${l.pn}|${l.hogi}`
      byBox[k] ??= { pn: l.pn, hogi: l.hogi, shorts: [], cleared: [] }
      const sq = Math.max(0, (Number(l.qty) || 0) - (Number(l.issue_qty ?? l.qty) || 0))
      if (sq > 0) byBox[k].shorts.push({ std_code: l.std_code, name: l.name, qty: sq })
      else if ((Number(l.issue_qty ?? l.qty) || 0) > 0) byBox[k].cleared.push(l.std_code)
    })
    const boxes = Object.values(byBox)
    if (!boxes.length) return
    const failed = []
    for (const b of boxes) {
      try {
        const { data: prod } = await supabase.from('production')
          .select('id,missing_parts').eq('pn', b.pn).eq('hogi', b.hogi).neq('status', '완료').limit(1)
        const box = prod?.[0]; if (!box) continue
        let mp = Array.isArray(box.missing_parts) ? [...box.missing_parts] : []
        // 전량 불출된 품목은 결품에서 해제
        mp = mp.filter(m => !b.cleared.includes(m.std_code))
        // 이번 결품은 갱신/추가
        b.shorts.forEach(sh => {
          const i = mp.findIndex(m => m.std_code === sh.std_code)
          if (i >= 0) mp[i] = { ...mp[i], ...sh }; else mp.push(sh)
        })
        const { error } = await supabase.from('production').update({ missing_parts: mp, updated_at: new Date().toISOString() }).eq('id', box.id)
        if (error) throw error
      } catch (e) { console.warn('결품 연동 실패', b.pn, b.hogi, e); failed.push(`${b.pn} ${b.hogi}`) }
    }
    if (failed.length) toastError(`호기 결품 반영 실패 ${failed.length}건: ` + failed.join(', '))
  }

  // 되돌리기 (v4.58.0) — 출고 전 상태(담기함 · 호기 결품 · 불출 표시)를 떠 두었다가 그대로 돌려놓는다
  const { remember, bar: undoBar } = useUndo()
  const compact = useCompact()
  async function snapForUndo(snapshot, handoffRows) {
    // 넘겨받은 줄 — 수주대장 줄(line · v4.158.0)이면 줄 id 와 같은 줄의 고객사 PO(cpo_id) 를, 아니면 고객사 PO id
    const hLines = (handoffRows || []).filter(r => r.line)
    const lineIds = [...new Set(hLines.map(r => r.id).filter(Boolean))]
    const poIds = [...new Set([...snapshot.map(l => l.po_id), ...(handoffRows || []).filter(r => !r.line).map(r => r.id), ...hLines.map(r => r.cpo_id)].filter(Boolean))]
    const prodIds = [...new Set(snapshot.map(l => l.production_id).filter(Boolean))]
    const pns = [...new Set(snapshot.filter(l => l.source === 'hogi' && l.pn && l.hogi).map(l => l.pn))]
    const boxKeys = new Set(snapshot.filter(l => l.source === 'hogi' && l.pn && l.hogi).map(l => `${l.pn}|${l.hogi}`))
    const COLS = 'id,pn,hogi,po_id,missing_parts,part_issue,parts_done'
    const prods = new Map()
    const add = rows => (rows || []).forEach(r => prods.set(r.id, r))
    for (let i = 0; i < prodIds.length; i += 200) add(must(await supabase.from('production').select(COLS).in('id', prodIds.slice(i, i + 200)), '호기 읽기'))
    for (let i = 0; i < poIds.length; i += 200) add(must(await supabase.from('production').select(COLS).in('po_id', poIds.slice(i, i + 200)), '호기 읽기'))
    for (let i = 0; i < lineIds.length; i += 200) add(must(await supabase.from('production').select(COLS).in('order_line_id', lineIds.slice(i, i + 200)), '호기 읽기'))
    for (let i = 0; i < pns.length; i += 200) add((must(await supabase.from('production').select(COLS).in('pn', pns.slice(i, i + 200)), '호기 읽기') || []).filter(r => boxKeys.has(`${r.pn}|${r.hogi}`)))
    const issued = await snapIssued(poIds, lineIds)
    const expect = snapshot.map(l => ({ item_id: l.item_id, po_id: l.po_id || null, qty: Number(l.issue_qty ?? l.qty) || 0 })).filter(e => e.qty > 0 && e.item_id)
    const itemIds = [...new Set(expect.map(e => e.item_id))]
    const before = itemIds.length ? await moveRows({ type: '출고', itemIds, since: sinceYesterday() }) : []
    // 값만 떠 둔다 (받아 온 줄 객체를 그대로 쥐고 있지 않게)
    return { picking: snapshot, prods: JSON.parse(JSON.stringify([...prods.values()])), issued, expect, itemIds, before }
  }
  async function runUndoIssue(u) {
    // ① 출고 줄 지우기 → 재고 · 로트 복구 (복구 기록 남김)
    if (u.moveIds.length) await undoMoves(u.moveIds)
    // ② 호기 결품 · 불출 표시 · 부품완료를 출고 전 값으로
    for (const p of u.prods)
      must(await supabase.from('production').update({ missing_parts: p.missing_parts ?? [], part_issue: p.part_issue, parts_done: p.parts_done }).eq('id', p.id), '호기 되돌리기')
    await restoreIssued(u.issued)
    if (u.assyAt) await unstampAssys(csId, u.assyAt)   // 상위품목도 다시 대기로
    // ③ 담기함 — 처리되어 지워진 줄만 다시 넣는다
    const ids = u.picking.map(l => l.id).filter(Boolean)
    const still = new Set()
    for (let i = 0; i < ids.length; i += 200)
      (must(await supabase.from('pm_picking').select('id').in('id', ids.slice(i, i + 200)), '담기함 읽기') || []).forEach(r => still.add(r.id))
    const back = u.picking.filter(l => !still.has(l.id))
    for (let i = 0; i < back.length; i += 200) must(await supabase.from('pm_picking').insert(back.slice(i, i + 200)), '담기함 되돌리기')
    return `되돌렸습니다 — 출고 ${u.moveIds.length}줄 취소 · 담기함 ${back.length}줄 복구`
  }

  const processMut = useMutation({
    mutationFn: async () => {
      if (!cart.length) return null   // 담은 게 없으면 아무것도 안 함 (넘겨받은 줄 불출도 묻지 않는다)
      const snapshot = cart.map(l => ({ ...l })) // 처리 후 비워지므로 스냅샷
      let u = null
      try { u = await snapForUndo(snapshot, handoff?.rows || []) } catch (e) { console.warn('되돌리기 준비 실패 — 출고는 진행', e) }
      // 출고 처리 전체를 Postgres 함수에서 트랜잭션으로 — 전부 성공 아니면 전부 취소(부분 실패 없음)
      const { data, error } = await supabase.rpc('pm_process_issue', { p_customer_id: csId })
      if (error) throw error
      await syncMissingToProduction(snapshot) // 결품 ↔ 생산관리 동기화 (실패해도 출고는 유지)
      const assyAt = await stampPendingAssys(csId)   // 상위품목 대기 줄 → 이 출고에 붙임 (실패해도 출고는 유지)
      if (u) u.assyAt = assyAt
      if (u) {
        try {
          const after = u.itemIds.length ? await moveRows({ type: '출고', itemIds: u.itemIds, since: sinceYesterday() }) : []
          u.moveIds = pickNew(u.before, after, u.expect)
        } catch (e) { console.warn('되돌리기 준비 실패', e); u = null }
      }
      return { warnings: (data && data.warnings) || [], undo: u }
    },
    onSuccess: async (res) => {
      if (res == null) return
      const { warnings, undo: u } = res
      const afterUndo = () => {
        qc.invalidateQueries({ queryKey: ['picking', csId] }); refreshProcurement(qc)
        qc.invalidateQueries({ queryKey: ['production'] }); qc.invalidateQueries({ queryKey: ['prodBoard'] }); qc.invalidateQueries({ queryKey: ['missingParts'] })
        qc.invalidateQueries({ queryKey: ['harnessRelease'] }); qc.invalidateQueries({ queryKey: ['outboundHistory'], exact: false })
        setMsg('')
      }
      if (u && (u.moveIds.length || !u.expect.length))
        remember(`다품목 출고 ${u.picking.length}건`, () => runUndoIssue(u), {
          note: `· 출고 ${u.moveIds.length}줄을 지우고 재고 · 로트를 되돌립니다 (복구 기록 남음)\n· 생산관리 결품 · 불출 표시와 고객사 PO 불출 체크를 출고 전 값으로 돌립니다\n· 담기함에 다시 넣습니다\n※ 그사이 다른 사람이 같은 호기를 고쳤다면 그 내용도 출고 전으로 돌아갑니다`,
          after: afterUndo,
        })
      // 예전엔 배열 형식(['x'])이라 앱의 모든 쿼리를 다시 받았다 → 필요한 것만 (v4.57.0)
      qc.invalidateQueries({ queryKey: ['picking', csId] })
      refreshProcurement(qc)
      qc.invalidateQueries({ queryKey: ['production'] }); qc.invalidateQueries({ queryKey: ['prodBoard'] }); qc.invalidateQueries({ queryKey: ['missingParts'] })
      setMsg(warnings.length ? `출고 완료 (재고부족 경고 ${warnings.length}건):\n` + warnings.join('\n') : '출고 처리 완료')
      setLastAssys([]); setByAssyMap({}); setExcluded(new Set())
      // 넘겨받은 줄 — 출고가 끝났으니 불출 표시를 묻는다
      if (handoff?.rows?.length) {
        const h = handoff; setHandoff(null)
        if (await ask({ title: `출고 완료 — ${h.from}에서 넘겨받은 ${h.rows.some(r => r.line) ? '수주대장' : '고객사 PO'} ${h.rows.length}줄을 「불출」로 표시할까요?`,
          desc: '고객사 PO 자재불출 체크가 되어 쇼티지 계산에서 빠집니다. 「표시 안 함」을 누르면 그대로 두고, 하네스 출도 · 불출 화면에서 나중에 할 수 있습니다.',
          okText: '불출로 표시', cancelText: '표시 안 함' })) {
          try {
            const n = await markPoIssued(h.rows, true, '하네스 출도 → 다품목 출고 후 불출 처리')
            toastSuccess(`${n}줄 불출 처리했습니다`)
            qc.invalidateQueries({ queryKey: ['harnessRelease'] })
          } catch (e) { toastError('불출 표시 실패 (출고는 완료됨): ' + e.message) }
        }
      }
    },
    onError: e => toastError('출고 오류: ' + e.message),
  })

  const shortQ = (c) => Math.max(0, (Number(c.qty) || 0) - (Number(c.issue_qty ?? c.qty) || 0))
  // 제조사·제조사품번 메타 (장바구니 품목들)
  const metaIds = [...new Set(cart.map(c => c.item_id).filter(Boolean))]
  const { data: itemMeta = {} } = useQuery({
    queryKey: ['issueItemMeta', metaIds.join(',')],
    enabled: metaIds.length > 0,
    queryFn: async () => {
      const { data } = await supabase.from('items')
        .select('id,name,manufacturer,manufacturer_code,label_mode,pack_qty,dept,issue_exclude').in('id', metaIds)
      return Object.fromEntries((data || []).map(i => [i.id, i]))
    },
  })

  // 고객사 승인 대체품 (v4.236.0) — 화면 · 불출표 · 라벨 맨 아래 「대체 …」
  const { data: mfrLists = {} } = useQuery({ queryKey: ['issueAlts', metaIds.join(',')], enabled: metaIds.length > 0, staleTime: 10 * 60 * 1000, queryFn: () => fetchMfrLists(metaIds) })

  // 라벨 출력 단위 — 건별 덮어쓰기.
  // 화면에서 바꾸면 즉시 품목 마스터(items)에도 저장되어 다음 불출에서도 유지된다.
  // 위치(location)를 저장해 재사용하는 방식과 동일.
  const [labelOv, setLabelOv] = useState({})   // { std_code: 'sum'|'each' }
  const [labelConfirm, setLabelConfirm] = useState(null)  // 출력 전 확인 모달 데이터
  const [packOv, setPackOv]   = useState({})   // { std_code: 원포장수량 }

  async function saveLabelMode(row, mode, pack) {
    setLabelOv(v => ({ ...v, [row.std_code]: mode }))
    const packNum = (pack === '' || pack == null) ? null : Number(pack)
    if (pack !== undefined) setPackOv(v => ({ ...v, [row.std_code]: packNum }))
    if (!row.item_id) return
    const patch = { label_mode: mode }
    if (pack !== undefined) patch.pack_qty = packNum
    const { error } = await supabase.from('items').update(patch).eq('id', row.item_id)
    if (error) { toastError('라벨 설정 저장 실패: ' + error.message); return }
    const lb = mode === 'sum' ? '합산' : mode === 'each' ? '개별' : '미출력'
    toastSuccess(`라벨 ${lb}${pack !== undefined && packNum ? ` · 원포장 ${packNum}` : ''} 저장`)
    // itemMeta 캐시를 직접 갱신 (refetch 로 입력값이 날아가지 않게)
    qc.setQueriesData({ queryKey: ['issueItemMeta'], exact: false }, (old) => {
      if (!old || typeof old !== 'object') return old
      const cur = old[row.item_id]
      if (!cur) return old
      return { ...old, [row.item_id]: { ...cur, label_mode: mode, ...(pack !== undefined ? { pack_qty: packNum } : {}) } }
    })
  }

  // 불출표 제외 — 품목에 저장한다.
  //   창고에서 안 나가는 품목은 늘 같아, 매번 다시 체크하면 번거롭다.
  async function saveExclude(row, on) {
    // 캐시를 먼저 바꾼다. 나중에 바꾸면 그 사이 useEffect 가
    //   옛 값을 보고 체크를 도로 켠다.
    if (row.item_id) {
      qc.setQueriesData({ queryKey: ['issueItemMeta'], exact: false }, (old) => {
        if (!old || typeof old !== 'object') return old
        const cur = old[row.item_id]
        if (!cur) return old
        return { ...old, [row.item_id]: { ...cur, issue_exclude: on } }
      })
    }
    setExcluded(p => { const n = new Set(p); on ? n.add(row.std_code) : n.delete(row.std_code); return n })
    if (!row.item_id) return
    const { error } = await supabase.from('items')
      .update({ issue_exclude: on }).eq('id', row.item_id)
    if (error) toastError('제외 설정 저장 실패: ' + error.message)
  }

  // 위치(inventory.location) 메타 — 라벨/불출표에 표시
  const { data: locMeta = {} } = useQuery({
    queryKey: ['issueLocMeta', metaIds.join(',')],
    enabled: metaIds.length > 0,
    queryFn: async () => {
      const { data } = await invIn('item_id,location', metaIds)
      const m = {}
      ;(data || []).forEach(r => { if (r.location) m[r.item_id] = r.location })
      return m
    },
  })

  // 랙 규격 — 불출표에 창고 동선 격자를 그리기 위해 필요하다
  const { data: racks = [] } = useQuery({
    queryKey: ['issueRacks'],
    staleTime: 30 * 60 * 1000,
    queryFn: async () => {
      const { data } = await supabase.from('pm_rack')
        .select('code,rows_cnt,levels_cnt,zone').order('sort_no')
      return data || []
    },
  })

  // 제작구분(make_type) 메타 — 라벨은 '전장(normal)'만 출력, 현장재고·하네스·미대상 제외
  const { data: mtMeta = {} } = useQuery({
    queryKey: ['issueMtMeta', metaIds.join(',')],
    enabled: metaIds.length > 0,
    queryFn: async () => {
      const { data } = await supabase.from('pm_bom_notes').select('item_id,make_type').in('item_id', metaIds)
      const m = {}
      // 같은 품목이 여러 프로젝트에 있을 때: 하나라도 field_stock/harness/exclude면 그걸로 취급(라벨 제외)
      ;(data || []).forEach(r => {
        const cur = m[r.item_id]
        const rank = { normal: 0, field_stock: 1, harness: 2, exclude: 3 }
        if (cur === undefined || (rank[r.make_type] ?? 0) > (rank[cur] ?? 0)) m[r.item_id] = r.make_type || 'normal'
      })
      return m
    },
  })

  // 품목별 합계 (여러 호기 합산)
  const itemAgg = useMemo(() => {
    const g = {}
    cart.forEach(ln => {
      const k = ln.std_code || ln.item_id
      g[k] ??= { std_code: ln.std_code, name: ln.name, item_id: ln.item_id, unit: ln.unit, qty: 0, issue: 0, short: 0, srcs: new Set() }
      g[k].qty += Number(ln.qty) || 0
      g[k].issue += Number(ln.issue_qty ?? ln.qty) || 0
      g[k].short += shortQ(ln)
      g[k].srcs.add(ln.source === 'hogi' ? `${ln.pn} ${ln.hogi}` : '직접')
    })
    return Object.values(g)
  }, [cart])

  // 제조사 → 제조사품번 순 정렬 (itemMeta 병합)
  // 품목 합계로 불출 수량을 조정한다.
  //   한 품목이 여러 줄로 담겨 있을 수 있어, 앞줄부터 채우고 남은 만큼 0 으로 둔다.
  function setIssueQty(agg, v) {
    let left = Math.max(0, Number(v) || 0)
    const lines = cart.filter(l => (l.std_code || l.item_id) === agg.std_code)
    lines.forEach(l => {
      const cap = Number(l.qty) || 0
      const give = Math.min(cap, left)
      left -= give
      if ((Number(l.issue_qty ?? l.qty) || 0) !== give) {
        updMut.mutate({ id: l.id, patch: { issue_qty: give } })
      }
    })
  }

  // 품목에 저장된 제외 표시를 불러온다.
  //   같은 값이면 상태를 그대로 둔다. 매번 새 Set 을 만들면
  //   상태가 계속 바뀌어 다시 실행되는 고리에 빠진다.
  useEffect(() => {
    const codes = itemAgg
      .filter(a => itemMeta[a.item_id]?.issue_exclude)
      .map(a => a.std_code)
    if (!codes.length) return
    setExcluded(prev => {
      const add = codes.filter(c => !prev.has(c))
      return add.length ? new Set([...prev, ...add]) : prev
    })
  }, [itemMeta, itemAgg])

  const itemRows = useMemo(() => {
    const withMeta = itemAgg.map(a => ({
      ...a,
      maker: itemMeta[a.item_id]?.manufacturer || '',
      makerPn: itemMeta[a.item_id]?.manufacturer_code || '',
      alt: altOf(itemMeta[a.item_id]?.manufacturer_code || '', mfrLists[a.item_id]),
      dept: itemMeta[a.item_id]?.dept || '',
      // 장바구니 담을 당시 품명이 비어 있던 건은 품목 마스터에서 보충
      name: a.name || itemMeta[a.item_id]?.name || '',
      location: locMeta[a.item_id] || '',
      makeType: mtMeta[a.item_id] || 'normal',
      // 라벨 출력 단위 — 품목 마스터 기본값. 미설정이면 합산
      labelMode: labelOv[a.std_code] ?? itemMeta[a.item_id]?.label_mode ?? 'sum',
      packQty: packOv[a.std_code] ?? itemMeta[a.item_id]?.pack_qty ?? null,
    }))
    return withMeta.sort((a, b) =>
      String(a.maker).localeCompare(String(b.maker), 'ko') ||
      String(a.makerPn).localeCompare(String(b.makerPn), 'ko') ||
      String(a.std_code).localeCompare(String(b.std_code))
    )
  }, [itemAgg, itemMeta, locMeta, mtMeta, labelOv, packOv, mfrLists])

  // 자재 불출표 인쇄 (제외 대상 뺀 것, 제조사→제조사품번 순, 키팅 확인란 포함)
  function printIssueSheet() {
    const rows = itemRows.filter(r => !excluded.has(r.std_code))
    if (!rows.length) { toastError('출력할 품목이 없습니다'); return }
    const csName = customers.find(c => c.code === csCode)?.name || csCode.toUpperCase()

    // 담을 때 고른 상위품번을 가로로 늘어놓아, 어느 것에 몇 개인지 보이게 한다.
    const assyCols = lastAssys.filter(a => a.is_assy).map(a => ({ code: a.std_code, qty: a.qty }))

    openPrint(buildIssueSheet({
      title: '자재 불출표',
      csName,
      meta: assyCols.length ? `다품목 출고 · 상위품번 ${assyCols.length}종` : '다품목 출고',
      rows: rows.map(r => ({
        location: locMeta[r.item_id] || '',
        std_code: r.std_code, maker: r.maker, makerPn: r.makerPn, alts: r.alt?.short || '',
        name: r.name, unit: r.unit, qty: r.qty,
        makeType: r.makeType, note: r.note,
        byAssy: byAssyMap[r.std_code],
      })),
      assyCols,
    }), toastError)
  }

  // 라벨 ZPL 은 lib/labelZpl.js 에서 생성 (DPI 스케일 자동)

  // 출력 단위에 따라 실제 발행할 라벨 목록으로 펼친다.
  //   합산(sum)  → 1장, 합친 수량
  //   개별(each) → ceil(수량 / 원포장수량) 장. 각 장에 그 포장의 수량과 n/N 표기
  // 원포장 수량이 없으면 장수를 알 수 없으므로 1장으로 처리한다(합산과 동일).
  const MAX_PER_ITEM = 50   // 실수로 수백 장이 나가는 것 방지
  function expandLabels(rows) {
    const out = []
    const capped = []
    for (const r of rows) {
      const qty = Number(r.qty) || 0
      const pack = Number(r.packQty) || 0
      if (r.labelMode !== 'each' || pack <= 0 || qty <= pack) {
        out.push({ ...r, labelQty: r.qty, part: '', total: 1 })
        continue
      }
      let n = Math.ceil(qty / pack)
      if (n > MAX_PER_ITEM) { capped.push({ code: r.std_code, want: n }); n = MAX_PER_ITEM }
      for (let i = 0; i < n; i++) {
        const q = i === n - 1 ? qty - pack * (n - 1) : pack
        out.push({ ...r, labelQty: q, part: `${i + 1}/${n}`, total: n })
      }
    }
    return { labels: out, capped }
  }

  function printLabels() {
    // 전장(normal)만 + 위치값이 '라벨'인 것 제외 (라벨/스티커류는 라벨 안 뽑음)
    const isLabelLoc = (r) => String(r.location || '').trim() === '라벨'

    // ★ 라벨 NO 는 불출표(printIssueSheet)의 행번호와 일치해야 현장에서 대조된다.
    //   출력 대상만 다시 1,2,3... 매기면 하네스·미출력이 빠진 만큼 번호가 어긋난다.
    const sheetRows = itemRows.filter(r => !excluded.has(r.std_code))
    const noMap = new Map(sheetRows.map((r, i) => [r.std_code, i + 1]))

    const rows = sheetRows
      .filter(r => r.makeType === 'normal' && !isLabelLoc(r) && r.labelMode !== 'none')
      .map(r => ({ ...r, no: noMap.get(r.std_code), alts: r.alt?.text || '' }))
    const skipped = sheetRows.filter(r => r.makeType !== 'normal' || isLabelLoc(r) || r.labelMode === 'none')
    if (!rows.length) { toastError('출력할 전장 자재가 없습니다 (현장재고·하네스·라벨류·미출력 제외).'); return }

    const { labels, capped } = expandLabels(rows)
    if (capped.length) {
      toastError(`원포장 수량이 작아 라벨이 과다합니다: ${capped.map(c => `${c.code} ${c.want}장`).join(', ')} → ${MAX_PER_ITEM}장으로 제한`)
    }
    // 바로 출력하지 않고 확인 모달을 띄운다 (개별 출력으로 장수가 불어날 수 있어 오출력 방지)
    const eachRows = rows.filter(r => r.labelMode === 'each' && Number(r.packQty) > 0 && Number(r.qty) > Number(r.packQty))
    setLabelConfirm({
      labels,
      itemCount: rows.length,
      labelCount: labels.length,
      eachCount: labels.filter(l => l.part).length,
      eachItems: eachRows.map(r => ({ code: r.std_code, qty: r.qty, pack: r.packQty, n: Math.min(MAX_PER_ITEM, Math.ceil(r.qty / r.packQty)) })),
      skipped: skipped.length,
    })
  }

  // 확인 모달에서 '출력' 누르면 실제 전송
  function sendLabels(labels) {
    setLabelConfirm(null)
    const zpl = buildLabelZpl(labels)
    const BP = window.BrowserPrint
    if (!BP) { toastError('Zebra Browser Print가 설치/실행되어 있지 않습니다. (PC에 설치 후 재시도)'); return }
    BP.getDefaultDevice('printer', (device) => {
      if (!device) { toastError('기본 프린터를 찾을 수 없습니다. Browser Print에서 ZM400을 등록하세요.'); return }
      device.send(zpl, () => {
        const eachN = labels.filter(l => l.part).length
        toastSuccess(`전장 라벨 ${labels.length}장 전송${eachN ? ` · 개별출력 ${eachN}장 포함` : ''}`)
      }, (err) => toastError('라벨 전송 실패: ' + err))
    }, (err) => toastError('프린터 연결 실패: ' + err))
  }

  const issuedCnt = cart.filter(c => (Number(c.issue_qty ?? c.qty) || 0) > 0).length
  const shortCnt = cart.filter(c => shortQ(c) > 0).length

  return (
    <div className={compact ? 'space-y-2.5' : 'space-y-4'}>   {/* 다른 화면처럼 왼쪽 정렬 · 전체 폭 (v4.167.0) */}
      {confirmEl}
      {labelConfirm && (
        <LabelConfirmModal data={labelConfirm} onCancel={() => setLabelConfirm(null)} onPrint={() => sendLabels(labelConfirm.labels)} />
      )}
      <PageHead crumb="자재" title="다품목 출고"
        desc="여러 품목을 장바구니에 담아 한 번에 출고합니다. ASSY 를 담으면 하위 부품이 수량에 맞춰 전개되고, 불출표 · 라벨도 여기서 뽑습니다." />

      {/* 고객사 — 담은 것이 섞이지 않도록 고객사마다 따로 담긴다 */}
      <div className="flex gap-1 bg-slate-100 rounded-lg p-1 w-fit">
        {customers.map(c => (
          <button key={c.code} onClick={() => { setCsCode(c.code); setPicked([]); setLastAssys([]); setByAssyMap({}); setExcluded(new Set()); setItemSearch(''); setItemHits([]); setHitSel(new Set()) }}
            className={`px-3.5 py-1.5 text-xs font-bold rounded-md ${
              csCode === c.code ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'}`}>
            {c.name}
          </button>
        ))}
      </div>

      {/* 담기 영역 */}
      <div className="grid gap-3">
        <div className="border border-slate-200 rounded-xl p-3 space-y-2">
          <p className="text-xs font-bold text-slate-600">
            다품목 출고
            <span className="font-normal text-slate-400 ml-1.5">
              ASSY 를 고르면 하위가 수량에 맞춰 전개됩니다
            </span>
          </p>
          <div className="flex gap-1.5">
            <input value={itemSearch} onChange={e => searchItem(e.target.value)}
              data-issue-search
              placeholder={useDropdown ? `ASSY 번호 · 기준코드 · 품명 · 제조사품번 검색${assys.length ? ` (ASSY ${assys.length}종)` : ''}` : 'ASSY 번호 · 기준코드 · 품명 · 제조사품번 검색'}
              className="flex-1 min-w-0 px-2 py-1.5 text-sm border border-slate-200 rounded-lg" />
            <button onClick={() => setPasteOpen(v => !v)}
              title="엑셀에서 품번과 수량을 복사해 붙여넣기"
              className={`px-2.5 py-1.5 text-xs font-bold rounded-lg border ${
                pasteOpen ? 'border-indigo-300 bg-indigo-50 text-indigo-700' : 'border-slate-200 text-slate-500'}`}>
              📋 여러 품목 붙여넣기
            </button>
          </div>

          {pasteOpen && (
            <div className="rounded-lg border border-indigo-200 bg-indigo-50/40 p-2 space-y-1.5">
              {pasteFrom && <p data-issue-from className="text-[11.5px] font-bold text-violet-700">🧵 {pasteFrom} 에서 넘어온 목록 — 「담기」 → 「전개」 → 출고{handoff ? ` · 출고가 끝나면 고객사 PO ${handoff.rows.length}줄 불출 처리를 묻습니다` : ''}</p>}
              <textarea value={pasteText} onChange={e => setPasteText(e.target.value)}
                rows={5} placeholder={'품번\t수량\nCS-ECK00011-00\t5\nIA1SOI74D311\t2'}
                className="w-full px-2 py-1.5 text-xs font-mono border border-indigo-200 rounded" />
              <div className="flex items-center gap-2">
                <p className="text-[11px] text-slate-500 flex-1">
                  엑셀에서 품번·수량 두 칸을 복사해 붙여넣으세요 · 수량이 없으면 1
                </p>
                <button onClick={() => { setPasteText(''); setPasteOpen(false); setPasteFrom('') }}
                  className="px-2 py-1 text-[11px] text-slate-400">닫기</button>
                <button onClick={addPaste} disabled={busy || !pasteText.trim()}
                  className="px-3 py-1.5 text-xs font-bold rounded-lg bg-indigo-600 text-white disabled:opacity-40">
                  {busy ? <span className="inline-flex items-center gap-1.5"><Spin />확인 중…</span> : '담기'}
                </button>
              </div>
            </div>
          )}
          {itemHits.length > 0 && (
            <div className="flex items-center gap-2 text-[11px] text-slate-400">
              <span>누르면 1개 담기 · 왼쪽 네모로 여러 개 골라 한 번에</span>
              <button data-issue-pickmany onClick={pickMany} disabled={!hitSel.size} className="ml-auto min-w-[108px] px-2.5 py-1 text-xs font-bold rounded-lg bg-indigo-600 text-white disabled:bg-slate-100 disabled:text-slate-300 disabled:cursor-not-allowed">{hitSel.size ? `선택 ${hitSel.size}개 담기` : '선택 담기'}</button>
            </div>
          )}
          {itemHits.length > 0 && (
            <div className="border border-slate-100 rounded-lg divide-y max-h-56 overflow-auto">
              {itemHits.map(it => (
                <div key={it.id} role="button" tabIndex={0} data-issue-hit={it.std_code} onClick={() => pickItem(it)}
                  onKeyDown={e => { if (e.key === 'Enter') pickItem(it) }}
                  className={`w-full text-left px-2 py-1.5 text-xs cursor-pointer hover:bg-indigo-50 ${hitSel.has(it.std_code) ? 'bg-indigo-50' : ''}`}>
                  <div className="flex items-center gap-1.5">
                    <input type="checkbox" data-issue-hitcb checked={hitSel.has(it.std_code)} onClick={e => e.stopPropagation()}
                      onChange={() => setHitSel(s0 => { const x = new Set(s0); x.has(it.std_code) ? x.delete(it.std_code) : x.add(it.std_code); return x })}
                      className="w-3.5 h-3.5 shrink-0" />
                    <span className="font-mono font-semibold text-indigo-600">{it.std_code}</span>
                    {it.is_assy && (
                      <span className="px-1 py-0.5 rounded bg-violet-100 text-violet-700 text-[11px] font-bold">
                        ASSY {it.child_cnt}
                      </span>
                    )}
                    <span className="text-slate-500 truncate flex-1">{it.name}</span>
                    {/* 재고를 관리하는 코드가 어느 것인지 여기서 갈린다 */}
                    {it.stock > 0 ? (
                      <span className="shrink-0 px-1.5 py-0.5 rounded bg-teal-100 text-teal-700 text-[11px] font-bold whitespace-nowrap">
                        재고 {it.stock}{it.unit || ''}
                        {it.location ? ` · ${it.location}` : ''}
                      </span>
                    ) : it.hasStock ? (
                      <span className="shrink-0 px-1.5 py-0.5 rounded bg-amber-100 text-amber-700 text-[11px] font-bold whitespace-nowrap">
                        재고 0{it.location ? ` · ${it.location}` : ''}
                      </span>
                    ) : it._local ? null : (
                      <span className="shrink-0 text-[11px] text-slate-300 whitespace-nowrap">재고 미등록</span>
                    )}
                  </div>
                  {(it.maker || it.maker_code || it.spec) && (
                    <div className="text-[11px] text-slate-400 mt-0.5 truncate">
                      {it.maker}
                      {it.maker && it.maker_code ? ' · ' : ''}
                      <span className="font-mono">{it.maker_code}</span>
                      {it.spec && <span className="ml-1.5">{it.spec}</span>}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* 담은 목록 — 수량을 정한 뒤 한 번에 전개한다 */}
          {picked.length > 0 && (
            <div className="rounded-lg border border-indigo-200 bg-indigo-50/40 divide-y divide-indigo-100">
              {picked.map((p, i) => (
                <div key={p.std_code} className="px-2 py-1.5 flex items-center gap-2 text-xs">
                  <span className="font-mono font-semibold text-indigo-700 flex-shrink-0">{p.std_code}</span>
                  {p.is_assy && (
                    <span className="px-1 py-0.5 rounded bg-violet-100 text-violet-700 text-[11px] font-bold flex-shrink-0">
                      ASSY
                    </span>
                  )}
                  <span className="text-slate-500 flex-1 truncate">{p.name}</span>
                  <input type="number" min="1" value={p.qty}
                    onChange={e => setPicked(prev => prev.map((x, j) =>
                      j === i ? { ...x, qty: e.target.value } : x))}
                    data-pick-qty-bad={pickTried && !(Number(p.qty) > 0) ? '1' : undefined}
                    className={`w-14 px-1.5 py-1 text-right border rounded ${pickTried && !(Number(p.qty) > 0) ? 'border-rose-400 bg-rose-50 ring-2 ring-rose-100' : 'border-indigo-200'}`} />
                  <span className="text-slate-400 w-6">{p.unit}</span>
                  <button onClick={() => setPicked(prev => prev.filter((_, j) => j !== i))}
                    className="text-slate-300 hover:text-rose-500 px-1">✕</button>
                </div>
              ))}
              {pickTried && picked.some(p => !(Number(p.qty) > 0)) && (
                <p className="px-2 py-1 text-[11px] font-bold text-rose-600" data-field-error="pick-qty">
                  수량을 넣어 주세요 — 빨간 칸 {picked.filter(p => !(Number(p.qty) > 0)).length}개 (1 이상)</p>
              )}
              <div className="px-2 py-2 flex items-center gap-2">
                <span className="text-[11px] text-slate-500 flex-1">
                  {picked.length}품목 · ASSY {picked.filter(p => p.is_assy).length}개
                </span>
                <button onClick={() => setPicked([])}
                  className="px-2 py-1 text-[11px] text-slate-400">비우기</button>
                <button onClick={explodeAndAdd} disabled={busy}
                  className="px-3 py-1.5 text-xs font-bold rounded-lg bg-indigo-600 text-white disabled:opacity-40">
                  {busy ? <span className="inline-flex items-center gap-1.5"><Spin />전개 중…</span> : '전개해서 담기'}
                </button>
              </div>
            </div>
          )}
          {!compact && <p className="text-[11px] text-slate-400">고객사 PO에서 체크 → 담기로도 들어옵니다</p>}
        </div>
      </div>

      {/* 방금 한 일 · 출고 결과 — 장바구니 위 (표가 화면 아래로 밀려 안 보이지 않게, v4.64.0) */}
      {undoBar}
      {msg && <pre className="text-xs bg-slate-50 border border-slate-200 rounded-lg p-3 whitespace-pre-wrap text-slate-600 max-h-28 overflow-auto">{msg}</pre>}

      {/* 장바구니 — 담긴 게 있으면 화면에 남은 높이를 다 쓰고 표 안에서 스크롤 (머리글 · 출고 처리 단추가 늘 보이게) */}
      <div ref={cartRef} data-issue-cart className={`border border-slate-200 rounded-xl overflow-hidden ${cart.length ? 'flex flex-col' : ''}`}
        style={cart.length && cartH ? { height: cartH + 'px' } : undefined}>
        <div className="px-3 py-2 bg-slate-50 flex items-center justify-between flex-wrap gap-2 shrink-0">
          <span className="text-xs font-bold text-slate-600">장바구니 {cart.length}건 · 불출 {issuedCnt} / 결품 {shortCnt}</span>
          <div className="flex flex-wrap gap-2 [&>button]:whitespace-nowrap">
            <button onClick={async () => {
                if (!cart.length) return
                const ids = cart.map(c => c.id)
                if (await ask({ title: `장바구니 ${cart.length}건을 전부 비울까요?`,
                  desc: '출고 처리는 안 되고 목록만 지웁니다 (재고 변화 없음). 담기함은 같은 고객사 사용자끼리 공유되니, 지금 화면에 보이는 줄만 지웁니다.',
                  items: cart.slice(0, 5).map(c => `${c.std_code || '-'} · ${c.name || ''} · ${c.qty}${c.unit || ''}`), more: Math.max(0, cart.length - 5),
                  okText: '비우기', danger: true })) clearMut.mutate(ids)
              }}
              disabled={!cart.length || clearMut.isPending} className="px-3 py-1 text-xs font-semibold rounded border border-red-200 text-red-500 hover:bg-red-50 disabled:opacity-40">🗑 초기화</button>
            <button onClick={() => setTimeout(printIssueSheet, 100)} disabled={!cart.length} title="제외 체크한 품목 빼고, 제조사→제조사품번 순으로 불출표 인쇄" className="px-3 py-1 text-xs font-semibold rounded border border-indigo-200 text-indigo-600 hover:bg-indigo-50 disabled:opacity-40">🖨 불출표 출력</button>
            <button onClick={printLabels} disabled={!cart.length} title="위치값 있는 품목을 ZM400 라벨로 출력 (Zebra Browser Print 필요)" className="px-3 py-1 text-xs font-semibold rounded border border-teal-200 text-teal-600 hover:bg-teal-50 disabled:opacity-40">🏷 라벨 출력</button>
            <button onClick={async () => {
                if (!cart.length) return
                if (await ask({ title: `불출분 ${issuedCnt}건을 출고 처리할까요?${shortCnt ? ` (결품 ${shortCnt}건 기록)` : ''}`,
                  desc: '불출 수량만큼 재고에서 빼고 출고 이력을 남깁니다. 모자란 수량은 결품으로 기록되고, 호기에서 담은 줄은 생산관리 호기 결품에도 반영됩니다. 처리 뒤 위에 「↩ 되돌리기」가 뜨면 출고 전으로 되돌릴 수 있습니다.',
                  items: cart.slice(0, 5).map(c => `${c.std_code || '-'} · ${c.name || ''} · 불출 ${Number(c.issue_qty ?? c.qty) || 0}${shortQ(c) > 0 ? ` · 결품 ${shortQ(c)}` : ''}`), more: Math.max(0, cart.length - 5),
                  okText: '출고 처리' })) processMut.mutate()
              }}
              disabled={!cart.length || processMut.isPending} className="inline-flex items-center gap-1.5 px-3 py-1 text-xs font-bold rounded bg-teal-600 text-white disabled:opacity-40">
              {processMut.isPending && <Spin />}✅ 출고 처리
            </button>
          </div>
        </div>
        {cart.length === 0 ? (
          <EmptyState icon="🧺" title="담긴 품목이 없습니다" desc="위에서 품번 · ASSY 를 찾아 담거나, 엑셀에서 품번 · 수량을 복사해 붙여넣으세요." />
        ) : cartView === 'item' ? (
          <div className="flex-1 min-h-0 overflow-auto">
          <table className="w-full text-xs min-w-[900px]">
            <thead className="sticky top-0 z-[5]"><tr className="bg-slate-50 text-slate-400">
              <th className="px-2 py-1.5 text-center w-8">No</th>
              <th className="px-2 py-1.5 text-center w-12">부서</th>
              <th className="px-2 py-1.5 text-left">제조사</th><th className="px-2 py-1.5 text-left">제조사품번</th>
              <th className="px-2 py-1.5 text-left">기준코드</th><th className="px-2 py-1.5 text-left">품명</th>
              <th className="px-2 py-1.5 text-center w-12">단위</th>
              <th className="px-2 py-1.5 text-left">호기</th>
              <th className="px-2 py-1.5 text-right">총소요</th><th className="px-2 py-1.5 text-right">총불출</th><th className="px-2 py-1.5 text-right">총결품</th>
              <th className="px-2 py-1.5 text-center w-36" title="라벨 출력 단위 — 바꾸면 품목에 저장되어 다음에도 유지됩니다">라벨</th>
              <th className="px-2 py-1.5 text-center w-10" title="체크 = 불출표에서 제외">제외</th>
              <th className="px-2 py-1.5 text-center w-10" title="장바구니에서 이 품목 빼기">빼기</th>
            </tr></thead>
            <tbody>
              {(() => {
                // 화면 NO 를 불출표·라벨과 같은 기준으로 매긴다 (제외 항목은 번호 없음)
                let n = 0
                return itemRows.map((a, i) => {
                // 품목에 저장된 값이 기본. 이번 화면에서 바꾼 것이 있으면 그것을 쓴다.
                const ex = excluded.has(a.std_code)
                const sheetNo = ex ? null : ++n
                return (
                <tr key={a.std_code} className={`border-t border-slate-100 ${ex ? 'opacity-40 bg-slate-50' : a.short > 0 ? 'bg-red-50/40' : ''}`}>
                  <td className="px-2 py-1.5 text-center text-slate-400">{sheetNo ?? '—'}</td>
                  <td className="px-2 py-1.5 text-center">
                    {a.dept
                      ? <span className={`px-1.5 py-0.5 rounded text-[11px] font-bold ${deptStyle(a.dept)}`}>{deptShort(a.dept)}</span>
                      : <span className="text-slate-300">—</span>}
                  </td>
                  <td className="px-2 py-1.5 text-slate-500 max-w-[90px] truncate">{a.maker || '—'}</td>
                  <td className="px-2 py-1.5 max-w-[140px]"><div className="font-mono text-violet-600 truncate">{a.makerPn || '—'}</div>
                    {a.alt && <div className="text-[11px] text-emerald-700 truncate" title={a.alt.title} data-alt-mfr>대체 {a.alt.short}</div>}</td>
                  <td className="px-2 py-1.5 font-mono font-semibold text-indigo-600">{a.std_code}</td>
                  <td className="px-2 py-1.5 text-slate-600 max-w-[150px] truncate">
                    {/* 하네스는 창고에서 빼는 게 아니라 만드는 것이라 구분한다 */}
                    {a.makeType === 'harness' && (
                      <span className="px-1 py-0.5 mr-1 rounded bg-amber-100 text-amber-700 text-[11px] font-bold">하네스</span>
                    )}
                    {a.name}
                  </td>
                  <td className="px-2 py-1.5 text-center text-slate-400">{a.unit || '-'}</td>
                  <td className="px-2 py-1.5 text-slate-400 max-w-[120px] truncate" title={[...a.srcs].join(', ')}>{[...a.srcs].join(', ')}</td>
                  <td className="px-2 py-1.5 text-right font-bold text-slate-700">{a.qty}</td>
                  <td className="px-2 py-1.5 text-right">
                    {/* 재고가 모자라면 여기서 실제로 낼 수량을 줄인다.
                        나머지는 결품으로 잡힌다. */}
                    <DraftNum data-issue-total={a.std_code} value={a.issue}
                      onCommit={v => setIssueQty(a, v)}
                      title="실제 불출할 수량. 소요보다 적으면 결품으로 잡힙니다"
                      className={`w-16 px-1 py-0.5 text-right font-bold border rounded ${
                        a.short > 0 ? 'border-red-300 text-red-600' : 'border-slate-200 text-teal-600'}`} />
                  </td>
                  <td className={`px-2 py-1.5 text-right font-bold ${a.short > 0 ? 'text-red-500' : 'text-slate-300'}`}>{a.short || '-'}</td>
                  <td className="px-2 py-1.5 text-center whitespace-nowrap">
                    {a.makeType === 'normal' && String(a.location || '').trim() !== '라벨' ? (
                      <div className="inline-flex items-center gap-1">
                        <div className="inline-flex rounded border border-slate-200 overflow-hidden">
                          {[['sum', '합산'], ['each', '개별']].map(([m2, l2]) => (
                            <button key={m2} onClick={() => saveLabelMode(a, m2)}
                              title={m2 === 'sum' ? '소분봉투 1개에 라벨 1장 (합친 수량)' : '포장 단위마다 라벨 1장'}
                              className={`px-1.5 py-0.5 text-[11px] font-bold ${a.labelMode === m2
                                ? (m2 === 'sum' ? 'bg-teal-600 text-white' : 'bg-amber-500 text-white')
                                : 'text-slate-400 hover:text-slate-600'}`}>{l2}</button>
                          ))}
                        </div>
                        {a.labelMode === 'each' && (
                          <input type="number" value={a.packQty ?? ''} placeholder="원포장"
                            onChange={(e) => setPackOv(v => ({ ...v, [a.std_code]: e.target.value === '' ? null : Number(e.target.value) }))}
                            onBlur={(e) => saveLabelMode(a, 'each', e.target.value)}
                            title="원포장 수량 (100개입이면 100). 비우면 1장만 출력됩니다"
                            className={`w-14 px-1 py-0.5 text-[11px] text-right border rounded ${
                              Number(a.packQty) > 0 ? 'border-slate-200' : 'border-amber-400 bg-amber-50'}`} />
                        )}
                        {a.labelMode === 'each' && Number(a.packQty) > 0 && (
                          <span className="text-[11px] text-amber-600 font-bold">
                            {Math.min(50, Math.ceil((Number(a.qty) || 0) / Number(a.packQty)))}장
                          </span>
                        )}
                      </div>
                    ) : <span className="text-slate-300 text-[11px]">—</span>}
                  </td>
                  <td className="px-2 py-1.5 text-center">
                    <input type="checkbox" checked={ex}
                      onChange={() => saveExclude(a, !ex)}
                      title="불출표에서 제외 — 품목에 저장되어 다음에도 유지됩니다" />
                  </td>
                  <td className="px-2 py-1.5 text-center">
                    <button data-cart-remove={a.std_code} disabled={removeItemMut.isPending}
                      onClick={async () => {
                        const ls = cart.filter(l => (l.std_code || l.item_id) === a.std_code)
                        if (!ls.length) return
                        if (ls.length > 1 && !(await ask({ title: `${a.std_code} 을(를) 장바구니에서 뺄까요?`,
                          desc: `이 품목은 호기 ${ls.length}곳에서 담겼습니다. 모두 뺍니다. 다시 담으려면 위에서 다시 담기를 하세요.`,
                          items: ls.slice(0, 5).map(l => `${l.source === 'hogi' ? `${l.pn} ${l.hogi}` : '직접'} · ${l.qty}${l.unit || ''}`), more: Math.max(0, ls.length - 5),
                          okText: '빼기' }))) return
                        removeItemMut.mutate(ls.map(l => l.id))
                      }}
                      title="장바구니에서 이 품목 빼기" className="text-slate-300 hover:text-red-500 disabled:opacity-40">✕</button>
                  </td>
                </tr>
              )})
              })()}
            </tbody>
          </table>
          </div>
        ) : (
          <div className="flex-1 min-h-0 overflow-auto">
          <table className="w-full text-xs min-w-[900px]">
            <thead className="sticky top-0 z-[5]"><tr className="bg-slate-50 text-slate-400">
              <th className="px-2 py-1.5 text-left">기준코드</th><th className="px-2 py-1.5 text-left">품명</th>
              <th className="px-2 py-1.5 text-left">호기</th><th className="px-2 py-1.5 text-right">소요</th>
              <th className="px-2 py-1.5 text-right">불출</th><th className="px-2 py-1.5 text-right">결품</th><th className="px-2 py-1.5"></th>
            </tr></thead>
            <tbody>
              {cart.map(ln => {
                const sh = shortQ(ln)
                return (
                <tr key={ln.id} className={`border-t border-slate-100 ${sh > 0 ? 'bg-red-50/40' : ''}`}>
                  <td className="px-2 py-1.5 font-mono font-semibold text-indigo-600">{ln.std_code}</td>
                  <td className="px-2 py-1.5 text-slate-600 max-w-[180px]">
                    <div className="truncate">{ln.name}</div>
                    {itemMeta[ln.item_id]?.manufacturer_code && (
                      <div className="truncate text-[11px] text-violet-500 font-mono">{itemMeta[ln.item_id]?.manufacturer} · {itemMeta[ln.item_id]?.manufacturer_code}</div>
                    )}
                  </td>
                  <td className="px-2 py-1.5 text-slate-400">{ln.source === 'hogi' ? `${ln.pn} ${ln.hogi}` : '직접'}</td>
                  <td className="px-2 py-1.5 text-right text-slate-500">{ln.qty}</td>
                  <td className="px-2 py-1.5 text-right">
                    <DraftNum data-issue-line={ln.id} value={ln.issue_qty ?? ln.qty} onCommit={v => updMut.mutate({ id: ln.id, patch: { issue_qty: Math.max(0, Number(v) || 0) } })}
                      className="w-16 px-1 py-0.5 text-right border border-slate-200 rounded" />
                  </td>
                  <td className={`px-2 py-1.5 text-right font-bold ${sh > 0 ? 'text-red-500' : 'text-slate-300'}`}>{sh || '-'}</td>
                  <td className="px-2 py-1.5 text-right">
                    <button onClick={() => delMut.mutate(ln.id)} className="text-slate-300 hover:text-red-500">✕</button>
                  </td>
                </tr>
              )})}
            </tbody>
          </table>
          </div>
        )}
      </div>
    </div>
  )
}


// 라벨 출력 전 확인 모달 — 몇 장 나가는지 보고 나서 출력한다 (오출력 방지)
function LabelConfirmModal({ data, onCancel, onPrint }) {
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-sm p-5" onClick={e => e.stopPropagation()}>
        <h3 className="text-base font-bold text-slate-800 mb-3">🏷 라벨 출력</h3>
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
            <p className="text-xs text-slate-400">제외 {data.skipped}건 (하네스·현장재고·라벨류·미출력)</p>
          )}
        </div>
        <div className="flex gap-2 mt-5">
          <button onClick={onCancel} className="flex-1 py-2.5 text-sm font-semibold rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50">취소</button>
          <button onClick={onPrint} className="flex-1 py-2.5 text-sm font-bold rounded-lg bg-teal-600 text-white hover:bg-teal-700">출력</button>
        </div>
      </div>
    </div>
  )
}
