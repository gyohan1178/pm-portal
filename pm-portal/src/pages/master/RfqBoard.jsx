import CustOptions from '../../components/CustOptions'
import { KpiCard } from '../../components/ui/Kpi'
import TopScroll from '../../components/ui/TopScroll'
// 📥 견적 접수 현황 — 영업 › 매출견적 첫 탭 (v4.92.0)
//   고객사 견적 요청을 접수해 두고 BOM 확인 → 단가(구매자재) → 견적 작성 → 📤 발송 완료까지 한 줄로 따라간다 (v4.119.0 — 수주 · 실주는 안 물음)
//   BOM 이 없는 품목은 영업이 고객 BOM 을 먼저 올린다 (기초자료 › BOM). 단가 없는 부품은 구매자재에 요청한다.
import { useState, useMemo, useEffect, useRef, useDeferredValue } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useMyProfile, canEdit, isPurchasing } from '../../hooks/useProfile'
import { useCustomers } from '../../hooks/useCustomers'
import { supabase } from '../../lib/supabase'
import { todayISO, kst } from '../../lib/utils'
import { toastError, toastSuccess } from '../../lib/toast'
import { logActivity } from '../../lib/activityLog'
import { SkeletonRows } from '../../components/ux/Skeleton'
import { useConfirm } from '../../components/ux/ConfirmDialog'
import Spin from '../../components/ux/Spin'
import { fetchRefSetup, refCodeOf, saveRefCode } from '../../lib/etcCustomerRef'
import QuotePartsModal from './QuotePartsModal'
import { savePasteParts } from './rfq'
import { issueTempCodes, tempTargets } from '../../lib/tempCode'
import { pasteFromMatched, pasteToText, keyLabel } from '../../lib/quotePartsPaste'
import { RFQ_STAGES, STAGE_TONE, stageLabel, stageOf, fetchRfqs, parsePaste, checkRfq, saveRfq, patchRfq, deleteRfq, dday, HOLDS, isOpenLine, readyLines, setLineHold, submitRfq, NOQUOTES, setLineNoquote, closeNoquote, editRfq, missCount, missCodes, nqBlockers, nqParts, nqHist, nqSummary, reopenTargets, reopenNqParts } from './rfq'

const n = (v) => Number(v || 0).toLocaleString('ko-KR')
const md = (d) => (d ? kst(d).slice(5, 10).replace('-', '/') : '')
const CS_BADGE = { ax: 'bg-violet-50 text-violet-700', ed: 'bg-blue-50 text-blue-700', vm: 'bg-emerald-50 text-emerald-700', csk: 'bg-amber-50 text-amber-700' }
const INP = 'w-full px-2.5 py-2 text-[13px] border border-slate-200 rounded-lg bg-white'

export default function RfqBoard({ customers = [], onWrite }) {
  const nav = useNavigate()
  const qc = useQueryClient()
  const { data: profile } = useMyProfile()
  const editable = !!profile && canEdit(profile)
  const isBuy = !!profile && isPurchasing(profile)
  const meName = (profile?.name || '').trim() || profile?.email || ''
  const today = todayISO()
  const { data: csRows = [] } = useCustomers()
  const [ask, confirmEl] = useConfirm()
  const [ferr, setFerr] = useState({})   // 접수 창 — 빠진 칸 안내 (v4.104.0)
  const setF = (patch, k) => { setForm((f) => ({ ...f, ...patch })); if (k && ferr[k]) setFerr((e) => ({ ...e, [k]: '' })) }

  const { data: rfqs = [], isLoading, error } = useQuery({ queryKey: ['rfqs'], queryFn: fetchRfqs, staleTime: 30 * 1000 })
  // 기타 고객사의 BOM 기준 고객사 (v4.130.0) — 제스코 · 벨류엔지니어링 → AXCELIS · 남일 → Edwards …
  const { data: refSetup } = useQuery({ queryKey: ['etcRefSetup'], queryFn: fetchRefSetup, staleTime: 5 * 60 * 1000 })
  const refOf = (name) => refCodeOf(name, refSetup)
  // 접수 폼에서 고른 기준 — 고른 적 없으면 이름으로 정해진 값 (form.ref === undefined)
  const formRef = (f) => (f?.ref !== undefined ? f.ref : (refOf(f?.etc_name) || ''))
  async function keepRef(f) {
    if (f?.customer_code !== '__etc' || f.ref === undefined) return
    const name = String(f.etc_name || '').trim()
    if (!name || (refOf(name) || '') === (f.ref || '')) return
    try { await saveRefCode(name, f.ref); qc.invalidateQueries({ queryKey: ['etcRefSetup'] }) } catch (e) { toastError('BOM 기준 고객사 저장 실패 — ' + e.message) }
  }
  const refresh = () => { qc.invalidateQueries({ queryKey: ['rfqs'] }); qc.invalidateQueries({ queryKey: ['flowCounts'] }) }

  const [stage, setStage] = useState('live')     // live 진행 중 · all · 단계 키
  const [cs, setCs] = useState('all')
  const [q, setQ] = useState('')
  const qd = useDeferredValue(q).trim().toUpperCase()
  // 상세로 들어간 접수 (v4.258.0) — 주소(?rfq=)에 두어 브라우저 · 휴대폰의 뒤로 가기로 목록에 돌아온다
  const [sp, setSp] = useSearchParams()
  const openId = sp.get('rfq')
  const [lastId, setLastId] = useState(null)      // 방금 보고 나온 줄 — 목록에서 그 자리로
  const [send, setSend] = useState(null)          // 📤 발송 완료 확인 창 { r, pick, rest, split } (v4.119.0 — 「결과 입력」 대신)
  const [form, setForm] = useState(null)          // 새 접수
  const [busy, setBusy] = useState(null)
  const [pasteFor, setPasteFor] = useState(null)   // 📋 부품표 붙이기 (v4.149.0) — { r, l }

  // 등록 고객사는 이름으로, 「기타 · 직접 입력」(v4.99.0)은 입력한 이름 그대로 (customer_code 에 이름이 들어 있음)
  const isEtc = (code) => csRows.length > 0 && !csRows.some((c) => String(c.code).toLowerCase() === String(code || '').toLowerCase())
  const csName = (code) => customers.find((c) => c.id === code)?.name || (/^[a-z]{2,4}$/.test(String(code || '')) && !isEtc(code) ? String(code).toUpperCase() : String(code || ''))
  //   발송 완료 = 제출 · (예전에 적은) 수주 · 실주 — 「진행 중 / 발송 완료」 만 본다 (v4.119.0)
  const rows = useMemo(() => rfqs.map((r) => ({ ...r, stage: SENT.includes(r.status) ? 'sent' : stageOf(r), d: r.status === '진행' ? dday(r.due_date, today) : null })), [rfqs, today])
  const hit = (r) => !qd || [r.title, r.cust_ref, r.owner_name, r.quote_no, r.po_no, csName(r.customer_code), ...r.lines.flatMap((l) => [l.pn, l.name])]
    .some((v) => String(v || '').toUpperCase().includes(qd))
  const scoped = rows.filter((r) => (cs === 'all' || (cs === '__etc' ? isEtc(r.customer_code) : r.customer_code === cs)) && hit(r))
  const count = (k) => scoped.filter((r) => r.stage === k).length
  const shown = scoped.filter((r) => (stage === 'all' ? true : stage === 'live' ? r.status === '진행' : r.stage === stage))
    .sort((a, b) => (a.status === '진행' ? 0 : 1) - (b.status === '진행' ? 0 : 1) || String(a.due_date || '9999').localeCompare(String(b.due_date || '9999')) || String(b.created_at).localeCompare(String(a.created_at)))
  const openRow = openId ? rows.find((r) => String(r.id) === openId) || null : null
  const loadingOpen = !!openId && isLoading
  const rootRef = useRef(null)
  const pushed = useRef(false)   // 목록에서 들어왔나 — 「← 목록」이 뒤로 가기와 같게 (주소 기록에 목록이 두 번 쌓이지 않게)
  const goList = () => { if (pushed.current) { pushed.current = false; nav(-1) } else closeDetail() }
  const write = (x) => { if (openId) closeDetail(); onWrite?.(x) }   // 작성 탭에서 뒤로 가기가 보이지 않는 상세를 닫는 데 쓰이지 않게
  const openDetail = (id) => { const p = new URLSearchParams(sp); p.set('rfq', String(id)); pushed.current = true; setSp(p) }
  const closeDetail = () => { const p = new URLSearchParams(sp); p.delete('rfq'); setSp(p, { replace: true }) }
  // 들어가면 맨 위로 · 나오면 보던 줄로
  const wasOpen = useRef(null)
  const openKey = openRow ? String(openRow.id) : null
  useEffect(() => {
    const was = wasOpen.current
    wasOpen.current = openKey
    if (was !== openKey) setForm((f) => (f?.id && String(f.id) !== openKey ? null : f))   // 다른 건으로 옮기면 앞 건의 수정 창을 닫는다
    if (!openKey) pushed.current = false
    if (openKey) { setLastId(openKey); rootRef.current?.scrollIntoView?.({ block: 'start' }) }
    else if (was) rootRef.current?.querySelector?.(`[data-rfq-id="${CSS.escape(was)}"]`)?.scrollIntoView?.({ block: 'center' })
  }, [openKey])
  const month = today.slice(0, 7)
  const kpi = {
    due: scoped.filter((r) => r.d !== null && r.d <= 3).length,
    bom: count('bom'),
    price: count('price') + count('noprice'),
    priceLate: scoped.filter((r) => r.stage === 'price' && r.price_req_at && Math.round((Date.now() - new Date(r.price_req_at)) / 86400000) > 2).length,
    ready: scoped.filter((r) => r.status === '진행' && readyLines(r).length > 0).length,
    month: scoped.filter((r) => kst(r.created_at).slice(0, 7) === month).length,
  }

  async function run(id, fn, ok) {
    setBusy(id)
    try { await fn(); if (ok) toastSuccess(ok); refresh() } catch (e) { toastError(e.message || String(e)) } finally { setBusy((b) => (b === id ? null : b)) }
  }
  const check = (r) => run(r.id, () => checkRfq(r), '점검했습니다')
  // 상세에 들어가면 저절로 다시 점검 (v4.311.1 교한 요청) — BOM · 단가를 넣은 뒤 「🔍 다시 점검」을 안 눌러도 숫자가 맞게
  //   진행 중 · 점검을 한 번 한 건만 · 같은 건은 1분 안에 다시 안 함 · 실패해도 화면은 그대로 (버튼으로 다시 할 수 있음)
  const autoChecked = useRef({})
  useEffect(() => {
    if (!openKey || !openRow || !editable || openRow.status !== '진행' || form || pasteFor || busy) return   // 수정 · 붙이기 · 다른 작업 중엔 안 함
    if (!['bom', 'noprice', 'price', 'ready', 'nqp'].includes(openRow.stage)) return
    const last = autoChecked.current[openKey] || 0
    if (Date.now() - last < 60000) return
    autoChecked.current[openKey] = Date.now()
    run(openRow.id, () => checkRfq(openRow))
  }, [openKey, !!openRow, editable])   // eslint-disable-line react-hooks/exhaustive-deps
  // 🏷 임시코드로 단가 요청 (v4.160.0) — 등록 안 된 단품 부품을 TMP- 임시코드로 등록(있는 품목은 그대로 연결) → 구매자재 단가 요청
  async function tempIssue(r) {
    const ts = tempTargets(r)
    const ok = await ask({ title: `「${r.title}」 등록 안 된 부품 ${ts.length}개에 임시코드를 붙여 단가 요청할까요?`,
      desc: '제조사품번으로 포털 품목을 먼저 찾고, 없는 것만 TMP-YYMM-0001 임시코드로 등록합니다 (재고관리 제외). 구매자재 「영업 견적 단가 요청」에 뜨고, 적어 준 단가는 품목에 남아 다음 견적에도 씁니다. 어셈블리(BOM 이 필요한 품목)는 이 방법 말고 BOM 이나 부품표를 붙이세요. 고객사 코드가 나오면 품목 화면 「정식 코드로」로 바꿉니다.',
      items: ts.map((l) => l.pn), okText: '🏷 임시코드 발행 · 단가 요청' })
    if (!ok) return
    setBusy(r.id)
    try {
      const res = await issueTempCodes(r, meName)
      const { data: fresh, error } = await supabase.from('pm_rfq_line').select('*').eq('rfq_id', r.id)
      if (error) throw error
      await checkRfq({ ...r, lines: fresh || [] })
      toastSuccess(`${res.lines}품목 — 있던 품목 연결 ${res.linked} · 임시코드 ${res.created}개 발행${res.codes?.length ? ` (${res.codes[0]}${res.codes.length > 1 ? ` 외 ${res.codes.length - 1}` : ''})` : ''} → 단가 요청`)
      refresh()
    } catch (e) { toastError(e.message || String(e)) } finally { setBusy(null) }
  }
  // 코드 부여 전 품목 — 부품표를 붙여 그 부품으로 점검 · 단가 요청 (v4.149.0)
  const savePaste = (r, l, { labor, matched }) => run(r.id, async () => {
    await savePasteParts(l.id, pasteFromMatched(matched, labor))
    const { data: fresh, error } = await supabase.from('pm_rfq_line').select('*').eq('rfq_id', r.id)
    if (error) throw error
    await checkRfq({ ...r, lines: fresh || [] })
    setPasteFor(null)
    logActivity('update', 'pm_rfq', r.title, `견적 접수 부품표 — ${l.pn} 부품 ${matched.length}`)
  }, `${l.pn} 부품표 ${matched.length}개를 붙이고 점검했습니다`)
  const askPrice = (r) => run(r.id, async () => {
    await patchRfq(r.id, { price_req_at: new Date().toISOString(), price_req_by: meName, price_done_at: null, price_done_by: null })
    logActivity('update', 'pm_rfq', r.title, `견적 단가 요청 — ${csName(r.customer_code)} ${r.title}`)
  }, '구매자재에 단가를 요청했습니다')
  const priceDone = (r) => run(r.id, () => patchRfq(r.id, { price_done_at: new Date().toISOString(), price_done_by: meName }), '단가 요청을 끝냈습니다')

  // ✏ 수정 (v4.100.0) — 접수 머리와 품목을 그대로 폼에 올린다 (견적 낸 품목은 잠금)
  function openEdit(r) {
    const known = !isEtc(r.customer_code)
    setFerr({})
    setForm({ id: r.id, customer_code: known ? r.customer_code : '__etc', etc_name: known ? '' : r.customer_code, title: r.title || '', cust_ref: r.cust_ref || '', due_date: r.due_date || '',
      owner_name: r.owner_name || '', memo: r.memo || '', paste: '',
      lines: r.lines.map((l) => ({ id: l.id, pn: l.pn || '', name: l.name || '', rev: l.rev || '', qty: l.qty ?? 1, locked: !!l.quoted_at })), removed: [] })
    setTimeout(() => document.querySelector('[data-rfq-form]')?.scrollIntoView?.({ behavior: 'smooth', block: 'start' }), 30)
  }
  async function saveEdit() {
    const r = rfqs.find((x) => x.id === form.id)
    if (!r) { toastError('접수를 찾지 못했습니다'); return }
    const etcName = String(form.etc_name || '').trim()
    const reg = form.customer_code === '__etc' && etcName
      ? csRows.find((x) => [x.code, x.name].some((v) => String(v || '').trim().toLowerCase() === etcName.toLowerCase())) : null
    const code = form.customer_code === '__etc' ? (reg ? String(reg.code).toLowerCase() : etcName) : form.customer_code
    const added = parsePaste(form.paste)
    const keep = form.lines.filter((l) => !form.removed.includes(l.id))
    if (!code || !form.title.trim()) { setFerr({ etc: !code ? '고객사 이름을 넣어 주세요' : '', title: !form.title.trim() ? '건명을 넣어 주세요' : '' }); return }
    if (keep.some((l) => !String(l.pn || '').trim())) { toastError('품번이 빈 줄이 있습니다'); return }
    if (!keep.length && !added.length) { toastError('품목이 하나는 있어야 합니다 — 접수 자체를 지우려면 상세 아래 「이 접수 지우기」'); return }
    const c = csRows.find((x) => String(x.code).toLowerCase() === code)
    setBusy('new')
    try {
      await keepRef(form)
      await editRfq(r, { head: { customer_code: code, customer_id: c?.id || null, title: form.title.trim(), cust_ref: form.cust_ref.trim() || null, due_date: form.due_date || null, owner_name: form.owner_name.trim() || null, memo: form.memo.trim() || null },
        lines: keep, removed: form.removed, added })
      logActivity('update', 'pm_rfq', form.title, `견적 접수 수정 — ${form.title}${form.removed.length ? ` · 뺀 품목 ${form.removed.length}` : ''}${added.length ? ` · 더한 품목 ${added.length}` : ''}`)
      setForm(null)
      try {
        const { data: fresh } = await supabase.from('pm_rfq_line').select('*').eq('rfq_id', r.id)
        const { data: head } = await supabase.from('pm_rfq').select('*').eq('id', r.id).maybeSingle()
        await checkRfq({ ...(head || r), lines: fresh || [] })
        toastSuccess('수정하고 다시 점검했습니다')
      } catch (e) { toastError('수정은 됐고 점검이 실패했습니다 — 「🔍 다시 점검」을 눌러 주세요 (' + e.message + ')') }
      refresh()
    } catch (e) { toastError(e.message) } finally { setBusy(null) }
  }

  async function saveNew() {
    if (form.id) return saveEdit()
    const lines = parsePaste(form.paste)
    // 기타 · 직접 입력 — 입력한 이름이 등록 고객사(코드 · 이름)와 같으면 그 고객사로 맞춘다
    const etcName = String(form.etc_name || '').trim()
    const reg = form.customer_code === '__etc' && etcName
      ? csRows.find((x) => [x.code, x.name].some((v) => String(v || '').trim().toLowerCase() === etcName.toLowerCase())) : null
    const code = form.customer_code === '__etc' ? (reg ? String(reg.code).toLowerCase() : etcName) : form.customer_code
    if (!code || !form.title.trim() || !lines.length) {
      setFerr({ etc: !code ? '고객사 이름을 넣어 주세요' : '', title: !form.title.trim() ? '건명을 넣어 주세요 — 견적 이력에서 이 이름으로 찾습니다' : '', paste: !lines.length ? '품목을 한 줄 이상 붙여넣어 주세요 (품번 · 품명 · Rev · 수량)' : '' })
      return
    }
    const c = csRows.find((x) => String(x.code).toLowerCase() === code)
    setBusy('new')
    try {
      await keepRef(form)
      const r = await saveRfq({
        head: { customer_code: code, customer_id: c?.id || null, title: form.title.trim(), cust_ref: form.cust_ref.trim() || null, due_date: form.due_date || null, owner_name: form.owner_name.trim() || meName, memo: form.memo.trim() || null },
        lines, meName,
      })
      logActivity('create', 'pm_rfq', r.title, `견적 접수 — ${csName(r.customer_code)} ${r.title} · 품목 ${lines.length}`)
      setForm(null)
      try {
        const { data: fresh } = await supabase.from('pm_rfq_line').select('*').eq('rfq_id', r.id)
        await checkRfq({ ...r, lines: fresh || [] })
        toastSuccess('접수 · 점검했습니다')
      } catch (e) { toastError('접수는 됐고 점검이 실패했습니다 — 「🔍 점검」을 다시 눌러 주세요 (' + e.message + ')') }
      refresh()
    } catch (e) { toastError(e.message) } finally { setBusy(null) }
  }

  // 📤 발송 완료 (v4.119.0) — 견적번호 · 금액 · 제출일을 다시 적지 않는다. 발송일(오늘) · 누른 사람만 남김
  //   보낼 품목 = 준비된 품목 (없으면 남은 품목 전부) · 나머지가 있으면 「새 접수로 나눠 계속」 (기본 켬)
  function openSend(r) {
    const open = (r.lines || []).filter((l) => !l.quoted_at && !l.noquote)
    const ready = readyLines(r)
    const pick = ready.length ? ready : open
    setSend({ r, pick, rest: open.filter((l) => !pick.includes(l)), split: true })
  }
  async function doSend() {
    const { r, pick, rest, split } = send
    setSend(null)
    await run(r.id, async () => {
      const res = await submitRfq(r, { lineIds: pick.map((l) => l.id), quote_no: r.quote_no || null, submitted_at: today, submit_amount: r.submit_amount ?? null, currency: r.currency || null, split: rest.length ? split : false, meName })
      if (!res.partial) await patchRfq(r.id, { result_memo: `발송: ${meName || ''}`.trim() })
      logActivity('update', 'pm_rfq', r.title, `견적 발송 완료 — ${r.title} · ${pick.length}품목${res.child ? ` · 남은 품목은 「${res.child.title}」로 나눔` : ''}`)
      toastSuccess(res.child ? `${pick.length}품목 발송 완료 · 남은 품목은 「${res.child.title}」로 나눴습니다` : res.partial ? `${pick.length}품목 발송 · 남은 품목은 이 접수에서 계속` : '발송 완료로 저장했습니다')
    })
  }
  // ↩ 발송 취소 — 진행으로 되돌리고, 마지막에 발송한 품목(같은 시각에 표시된 품목)의 발송 표시만 지운다. 나눠진 잔여 접수는 그대로
  async function unsend(r) {
    const ok = await ask({ title: `「${r.title}」 발송 완료를 취소할까요?`, desc: '「진행 중」으로 되돌립니다. 이때 나눠 만든 「(잔여)」 접수는 그대로 남습니다.', okText: '발송 취소' })
    if (!ok) return
    await run(r.id, async () => {
      const last = (r.lines || []).map((l) => l.quoted_at).filter(Boolean).sort().pop()
      const ids = (r.lines || []).filter((l) => l.quoted_at && l.quoted_at === last).map((l) => l.id)
      if (ids.length) { const { error } = await supabase.from('pm_rfq_line').update({ quoted_at: null, quote_no: null }).in('id', ids); if (error) throw error }
      await patchRfq(r.id, { status: '진행', submitted_at: null, result_memo: null, result_at: null })
      logActivity('update', 'pm_rfq', r.title, `견적 발송 취소 — ${r.title}`)
    }, '진행 중으로 되돌렸습니다')
  }
  // ↩ 견적 불가 되돌리기 (v4.127.0) — 구매자재가 부품 견적 불가로 마무리한 건도 다시 진행할 수 있게. 품목의 견적 불가 표시는 그대로(품목에서 해제)
  async function reopenNq(r) {
    const ok = await ask({ title: `「${r.title}」 견적 불가를 되돌릴까요?`, desc: '「진행 중」으로 되돌립니다. 품목마다 붙은 견적 불가 표시는 그대로 남아 있으니, 견적할 품목은 품목 줄에서 「— 견적 가능」으로 풀어 주세요.', okText: '다시 진행' })
    if (!ok) return
    await run(r.id, async () => {
      await patchRfq(r.id, { status: '진행', result_memo: null, result_at: null })
      logActivity('update', 'pm_rfq', r.title, `견적 불가 되돌림 — ${r.title}`)
    }, '진행 중으로 되돌렸습니다')
  }
  // ↻ 재견적 요청 (v4.311.5) — 견적 불가 부품을 다시 단가 요청. 이전 견적 불가 사유는 이력으로 남는다
  async function reopenParts(r) {
    const ts = reopenTargets(r)
    const codes = [...new Set(ts.flatMap((l) => nqBlockers(l)))]
    const m = await ask({ title: `「${r.title}」 견적 불가 부품 ${codes.length}개를 다시 요청할까요?`,
      desc: `구매자재에 이 부품들의 단가를 다시 요청합니다. 이전 견적 불가 사유는 지우지 않고 이력으로 남아 단가 등록 화면에 같이 보입니다.${ts.some((l) => l.noquote) ? ' 견적 불가로 닫아 둔 품목도 다시 열립니다.' : ''}`,
      items: ts.slice(0, 8).map((l) => `${l.pn} — ${nqSummary(l)}`), more: Math.max(0, ts.length - 8), okText: '↻ 재견적 요청',
      input: { label: '재요청 사유 (선택 · 구매자재에 보임)', value: '', placeholder: '예: 고객사가 대체품 허용 · 납기 6개월도 괜찮다고 함' } })
    if (!m) return
    await run(r.id, async () => {
      const n0 = await reopenNqParts(r, String(m.value || '').trim(), meName)
      logActivity('update', 'pm_rfq', r.title, `재견적 요청 — 견적 불가 부품 ${n0}개 · ${r.title}`)
    }, '구매자재에 재견적을 요청했습니다 — 이전 견적 불가 사유는 이력으로 남았습니다')
  }
  const sentBy = (r) => (/^발송:/.test(r.result_memo || '') ? String(r.result_memo).replace(/^발송:\s*/, '') : '')

  if (error && /pm_rfq/.test(error.message || '')) {
    return <div className="rounded-xl border border-amber-200 bg-amber-50 p-5 text-sm text-amber-800">견적 접수 표가 아직 없습니다. Supabase SQL Editor 에서 <b>견적접수_반영_261023.sql</b> 을 먼저 실행해 주세요.<div className="text-xs mt-1 text-amber-600">{error.message}</div></div>
  }

  // 접수 하나의 품목 셈 (목록 · 상세 같이)
  function infoOf(r) {
    const ls = r.lines
    const openLs = ls.filter(isOpenLine)
    return {
      ls, openLs, ready: readyLines(r),
      none: openLs.filter((l) => (l.kind || 'none') === 'none' && l.checked_at),
      miss: openLs.reduce((a, l) => a + missCount(l), 0),
      nqLs: openLs.filter((l) => nqBlockers(l).length),
      held: ls.filter((l) => l.hold && !l.quoted_at), quoted: ls.filter((l) => l.quoted_at),
    }
  }
  // 목록 줄의 단추 — 지금 단계의 일 하나만 (나머지는 상세)
  function mainAct(r, b) {
    const ready = readyLines(r)
    const more = (label, tone) => <Btn wide tone={tone} onClick={() => openDetail(r.id)} data="open">{label}</Btn>
    if (r.status === '진행') {
      if (editable && r.stage === 'new') return <Btn wide tone="primary" onClick={() => check(r)} busy={b} data="check">🔍 점검</Btn>
      if (r.stage === 'bom') {
        const code = isEtc(r.customer_code) ? refOf(r.customer_code) : r.customer_code
        return code ? <Btn wide tone="red" onClick={() => nav(`/customer/${code}/bom`)} data="bom">🧬 BOM 올리기</Btn> : <Btn wide tone="red" onClick={() => nav('/master/items')} data="bom">📦 품목 등록 →</Btn>
      }
      if (editable && r.stage === 'noprice') return <Btn wide tone="amber" onClick={() => askPrice(r)} busy={b} data="ask">💲 단가 요청</Btn>
      if (r.stage === 'price') return isBuy ? <Btn wide tone="amber" onClick={() => nav('/quote')} data="quote">💲 단가 등록 →</Btn> : <span className="block py-1.5 text-center text-[11.5px] font-bold text-amber-700">⏳ 구매자재</span>
      if (r.stage === 'nqp') return more('🚫 품목 정리', 'red')
      if (editable && r.stage === 'nq') return more('🚫 불가로 닫기', 'red')
      if (ready.length > 0) return <Btn wide tone="primary" onClick={() => write({ ...r, lines: ready })} data="write">✏ 견적 작성 →</Btn>
    }
    return more('상세 보기')
  }

  // 공용 지표 카드로 (v4.168.0)
  const Kpi = ({ tone, label, v, sub }) => (
    <KpiCard tone={/red/.test(tone) ? 'red' : /amber/.test(tone) ? 'amber' : /violet/.test(tone) ? 'pr' : ''} label={label} value={Number(v) || 0} note={sub} />
  )
  const pill = (k, label, cnt, tone) => (
    <button key={k} type="button" onClick={() => setStage(stage === k ? 'live' : k)} data-rfq-stage={k}
      className={`px-3 py-1.5 rounded-full text-xs font-bold border ${stage === k ? 'bg-slate-800 text-white border-slate-800' : tone || 'bg-white text-slate-600 border-slate-200'}`}>
      {label} <b className="font-mono">{n(cnt)}</b>
    </button>
  )

  return (
    <div className="space-y-3 scroll-mt-4" data-rfq-board ref={rootRef}>
      {confirmEl}
      {pasteFor && <QuotePartsModal customerId={pasteFor.r.customer_id} lock title={`📋 부품표 — ${pasteFor.l.pn}`} addLabel="부품표 저장 · 점검"
        initial={{ code: pasteFor.l.pn, name: pasteFor.l.name || pasteFor.l.pn, qty: pasteFor.l.qty, labor: pasteFor.l.paste_parts?.labor || '', text: pasteFor.l.paste_parts ? pasteToText(pasteFor.l.paste_parts) : '' }}
        onClose={() => setPasteFor(null)} onAdd={(x) => savePaste(pasteFor.r, pasteFor.l, x)} />}
      {send && (
        <div className="fixed inset-0 z-[80] bg-slate-900/40 flex items-center justify-center p-4" data-rfq-send>
          <div className="w-full max-w-[460px] bg-white rounded-2xl shadow-xl p-5" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
            <h3 className="text-[15px] font-extrabold text-slate-800">「{send.r.title}」 {send.rest.length ? `— ${send.pick.length}품목을 ` : '견적을 '}발송 완료로 할까요?</h3>
            <p className="text-[12.5px] text-slate-500 mt-1">품목 {n(send.pick.length)}개 · 오늘({md(today)}) 발송으로 남깁니다. 「발송 완료」 목록으로 옮겨지고, 잘못 눌렀으면 「↩ 발송 취소」로 되돌릴 수 있습니다.</p>
            {send.rest.length > 0 && <>
              <p className="text-[12px] text-amber-700 mt-2">아직 준비 안 된(단가 · BOM · 보류) 품목 {n(send.rest.length)}개가 남아 있습니다.</p>
              <label className="mt-2 flex items-center gap-1.5 text-[12.5px] font-bold text-slate-700">
                <input type="checkbox" checked={send.split} onChange={(e) => setSend({ ...send, split: e.target.checked })} data-rfq-split className="w-4 h-4 accent-emerald-600" />
                남은 {n(send.rest.length)}품목은 새 접수(「{send.r.title} (잔여)」)로 나눠 계속 진행
              </label>
              {!send.split && <p className="text-[11px] text-slate-400 mt-1 pl-6">끄면 이 접수에 남아 「진행 중」 그대로 (보낸 품목만 발송 표시)</p>}
            </>}
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={() => setSend(null)} className="px-4 py-2 rounded-lg text-sm font-bold border border-slate-200 text-slate-600 bg-white">취소</button>
              <button type="button" onClick={doSend} data-rfq-send-ok className="px-4 py-2 rounded-lg text-sm font-bold bg-emerald-600 text-white hover:bg-emerald-700">📤 {send.rest.length ? `${n(send.pick.length)}품목 ` : ''}발송 완료</button>
            </div>
          </div>
        </div>
      )}
      {!openRow && !loadingOpen && <>
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        <Kpi tone="bg-red-50/70 border-red-100 text-red-600" label="회신 기한 D-3 이내" v={kpi.due} sub="고객사에 견적 낼 날이 3일 안 (지난 것 포함)" />
        <Kpi tone="bg-red-50/70 border-red-100 text-red-600" label="BOM 필요" v={kpi.bom} sub="포털에 BOM · 품목이 없어 견적을 못 시작" />
        <Kpi tone="bg-amber-50/70 border-amber-100 text-amber-700" label="단가 없음 · 요청 중" v={kpi.price} sub={kpi.priceLate ? `구매자재 요청 2일 넘음 ${kpi.priceLate}건` : '구매자재가 매입 단가 확인'} />
        <Kpi tone="bg-violet-50/70 border-violet-100 text-violet-700" label="작성 가능" v={kpi.ready} sub="준비된 품목이 있음 — 일부만이라도 견적 작성" />
        <Kpi tone="bg-white border-slate-200 text-slate-800" label="이번 달 접수" v={kpi.month} sub="고객사 견적 요청 건수" />
      </div>

      <div className="bg-white border border-slate-200 rounded-xl p-3 space-y-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {pill('live', '진행 중', scoped.filter((r) => r.status === '진행').length)}
          <span className="w-px h-5 bg-slate-200 mx-1" />
          {pill('new', '① 점검 전', count('new'))}
          {pill('bom', '② BOM 필요', count('bom'), 'bg-red-50 text-red-600 border-red-200')}
          {pill('noprice', '③ 단가 없음', count('noprice'), 'bg-amber-50 text-amber-700 border-amber-200')}
          {pill('price', '③ 단가 요청 중', count('price'), 'bg-amber-50 text-amber-700 border-amber-200')}
          {pill('nqp', '부품 견적 불가 · 영업 확인', count('nqp'), 'bg-rose-50 text-rose-600 border-rose-200')}
          {pill('ready', '④ 작성 가능', count('ready'), 'bg-violet-50 text-violet-700 border-violet-200')}
          {pill('hold', '보류', count('hold'), 'bg-slate-100 text-slate-600 border-slate-300')}
          {pill('nq', '견적 불가 · 닫기 대기', count('nq'), 'bg-rose-50 text-rose-600 border-rose-200')}
          {pill('sent', '✅ 발송 완료', count('sent'), 'bg-emerald-50 text-emerald-700 border-emerald-200')}
          {pill('불가', '견적 불가', count('불가'))}
          {pill('all', '전체', scoped.length)}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="🔍 건명 · 요청번호 · 품번 · 품명 · 담당 · 견적번호 · PO번호 검색" data-rfq-search
            className="flex-1 min-w-0 basis-full md:basis-auto md:min-w-[260px] px-3 py-2 text-xs border border-slate-200 rounded-lg" />
          <select value={cs} onChange={(e) => setCs(e.target.value)} className="text-xs font-semibold border border-slate-200 rounded-lg px-2.5 py-2 bg-white text-slate-600">
            <option value="all">모든 고객사</option>
            <CustOptions list={customers} />
            {rfqs.some((r) => isEtc(r.customer_code)) && <option value="__etc">기타 (직접 입력)</option>}
          </select>
          {editable && <button type="button" onClick={() => { setFerr({}); setForm({ customer_code: customers[0]?.id || '', etc_name: '', title: '', cust_ref: '', due_date: '', owner_name: meName, memo: '', paste: '' }) }} data-rfq-new
            className="ml-auto px-4 py-2 rounded-lg text-xs font-bold bg-violet-600 text-white hover:bg-violet-700">＋ 견적 접수</button>}
        </div>
      </div>
      </>}
      {loadingOpen && <div className="p-10 text-center text-sm text-slate-400">불러오는 중…</div>}

      {form && (
        <div className="bg-white border border-violet-200 rounded-xl p-4 space-y-3" data-rfq-form>
          <div className="flex items-center"><b className="text-sm">{form.id ? '✏ 접수 수정' : '＋ 견적 접수'}</b><button type="button" onClick={() => { setForm(null); setFerr({}) }} className="ml-auto text-xs font-bold text-slate-500">✕ 닫기</button></div>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3 bg-slate-50/70 rounded-lg p-3">
            <label className="text-xs font-bold text-slate-600 space-y-1">고객사 <span className="text-red-500">*</span>
              <select value={form.customer_code} onChange={(e) => setForm({ ...form, customer_code: e.target.value })} className={INP} data-rfq-cs><CustOptions list={customers} /><option value="__etc">기타 (직접 입력)</option></select>
              {form.customer_code === '__etc' && <input value={form.etc_name} onChange={(e) => setF({ etc_name: e.target.value }, 'etc')} placeholder="고객사 이름 (예: 한화컨버전스)" className={`${INP} ${ferr.etc ? '!border-rose-400 ring-2 ring-rose-100' : ''}`} data-rfq-etc autoFocus />}
              {ferr.etc && <span className="block text-[11px] text-rose-600" data-field-error="etc">{ferr.etc}</span>}
              {form.customer_code === '__etc' && (
                <span className="block space-y-1" data-rfq-ref-wrap>
                  <select value={formRef(form)} onChange={(e) => setForm({ ...form, ref: e.target.value })} className={INP} data-rfq-ref>
                    <option value="">BOM 기준: 자동 (등록된 BOM 전체에서 찾기)</option>
                    {(refSetup?.customers || []).map((c) => <option key={c.id} value={c.code}>BOM 기준: {c.name}</option>)}
                  </select>
                  <span className="block text-[11px] font-normal text-slate-400">등록 안 된 고객사 — 고른 고객사의 등록 BOM · 품목으로 점검합니다 (예: 제스코 · 벨류엔지니어링 → AXCELIS, 남일 → Edwards). 고르면 이 이름으로 기억합니다</span>
                </span>
              )}</label>
            <label className="text-xs font-bold text-slate-600 space-y-1 md:col-span-2">건명 <span className="text-red-500">*</span>
              <input value={form.title} onChange={(e) => setF({ title: e.target.value }, 'title')} placeholder="예: EFEM PD 리뉴얼 견적" className={`${INP} ${ferr.title ? '!border-rose-400 ring-2 ring-rose-100' : ''}`} data-rfq-title />
              {ferr.title && <span className="block text-[11px] text-rose-600" data-field-error="title">{ferr.title}</span>}</label>
            <label className="text-xs font-bold text-slate-600 space-y-1">회신 기한
              <input type="date" value={form.due_date} onChange={(e) => setForm({ ...form, due_date: e.target.value })} className={INP} /></label>
            <label className="text-xs font-bold text-slate-600 space-y-1">고객 요청번호
              <input value={form.cust_ref} onChange={(e) => setForm({ ...form, cust_ref: e.target.value })} placeholder="RFQ 번호 (없으면 비움)" className={INP} /></label>
            <label className="text-xs font-bold text-slate-600 space-y-1">담당 (영업)
              <input value={form.owner_name} onChange={(e) => setForm({ ...form, owner_name: e.target.value })} className={INP} /></label>
            <label className="text-xs font-bold text-slate-600 space-y-1 md:col-span-2">메모
              <input value={form.memo} onChange={(e) => setForm({ ...form, memo: e.target.value })} placeholder="고객사 담당자 · 특이사항" className={INP} /></label>
            {form.id && (
              <div className="md:col-span-4 space-y-1" data-rfq-edit-lines>
                <div className="text-xs font-bold text-slate-600">지금 품목 <span className="font-normal text-slate-400">— 품번을 바꾸면 그 품목은 다시 점검합니다 · 견적 낸 품목은 잠김</span></div>
                <div className="rounded-lg border border-slate-200 bg-white divide-y divide-slate-100">
                  {form.lines.map((l, i) => {
                    const gone = form.removed.includes(l.id)
                    const set = (k, v) => setForm({ ...form, lines: form.lines.map((x) => (x.id === l.id ? { ...x, [k]: v } : x)) })
                    return (
                      <div key={l.id} className={`flex items-center gap-2 px-2 py-1.5 ${gone ? 'opacity-40 line-through' : ''}`} data-rfq-edit-line={l.pn}>
                        <span className="w-6 text-[11px] font-mono text-slate-400">{i + 1}</span>
                        <input value={l.pn} disabled={l.locked || gone} onChange={(e) => set('pn', e.target.value)} placeholder="품번" className="w-40 px-2 py-1 text-[12px] font-mono border border-slate-200 rounded" />
                        <input value={l.name} disabled={l.locked || gone} onChange={(e) => set('name', e.target.value)} placeholder="품명" className="flex-1 min-w-0 px-2 py-1 text-[12px] border border-slate-200 rounded" />
                        <input value={l.rev} disabled={l.locked || gone} onChange={(e) => set('rev', e.target.value)} placeholder="Rev" className="w-14 px-2 py-1 text-[12px] border border-slate-200 rounded" />
                        <input value={l.qty} disabled={l.locked || gone} onChange={(e) => set('qty', e.target.value.replace(/[^0-9.]/g, ''))} className="w-16 px-2 py-1 text-[12px] text-right border border-slate-200 rounded" />
                        {l.locked ? <span className="w-12 text-[11px] text-emerald-700 font-bold">제출됨</span>
                          : <button type="button" onClick={() => setForm({ ...form, removed: gone ? form.removed.filter((x) => x !== l.id) : [...form.removed, l.id] })} data-rfq-edit-del={l.pn}
                              className="w-12 text-[11px] font-bold text-red-500">{gone ? '되살리기' : '✕ 빼기'}</button>}
                      </div>
                    )
                  })}
                </div>
              </div>
            )}
            <label className="text-xs font-bold text-slate-600 space-y-1 md:col-span-4">{form.id ? '품목 더하기' : <>품목 <span className="text-red-500">*</span></>}
              <textarea rows={form.id ? 2 : 4} value={form.paste} onChange={(e) => setF({ paste: e.target.value }, 'paste')} data-rfq-paste
                placeholder={'엑셀에서 품번 · 품명 · Rev · 수량 순서로 복사해 붙여넣으세요 (여러 줄)\n110219638\tASSY PWR DIST EFEM\tA\t2'}
                className={`${INP} font-mono text-[12px] ${ferr.paste ? '!border-rose-400 ring-2 ring-rose-100' : ''}`} />
              {ferr.paste && <span className="block text-[11px] text-rose-600" data-field-error="paste">{ferr.paste}</span>}</label>
            <p className="md:col-span-4 -mt-1 text-[11.5px] text-slate-500">
              {form.id ? '더할' : '읽은'} 품목 <b>{parsePaste(form.paste).length}</b>줄 · 저장하면 품목마다 BOM · 단가를 바로 점검합니다. BOM 이 없으면 「BOM 필요」로, 단가 없는 부품이 있으면 「단가 없음」으로 표시됩니다.
            </p>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => { setForm(null); setFerr({}) }} className="px-4 py-2 rounded-lg text-xs font-bold bg-white border border-slate-200">취소</button>
            <button type="button" disabled={busy === 'new'} onClick={saveNew} data-rfq-save className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-bold bg-violet-600 text-white disabled:opacity-40">{busy === 'new' ? <><Spin />저장 · 점검 중…</> : form.id ? '수정 저장' : '접수 저장'}</button>
          </div>
        </div>
      )}

      {/* 한 줄 = 한 건 (v4.258.0) — 사유 · 보조 버튼 · 품목 표는 줄을 눌러 상세에서. 예전엔 한 건이 여러 줄 · 버튼 5~6개라 훑어보기 어려웠다 */}
      {!openRow && !loadingOpen && (
      <TopScroll className="bg-white border border-slate-200 rounded-xl">
        <table className="w-full min-w-[860px] text-[12.5px] table-fixed" data-rfq-list>
          <colgroup><col style={{ width: 104 }} /><col style={{ width: 112 }} /><col /><col style={{ width: 218 }} /><col style={{ width: 78 }} /><col style={{ width: 84 }} /><col style={{ width: 148 }} /></colgroup>
          <thead className="bg-slate-50 text-slate-500 border-b-2 border-slate-200 text-xs"><tr className="text-left">
            <th className="px-3 py-2.5 font-bold">회신 기한</th><th className="px-2 font-bold">고객사</th><th className="px-2 font-bold">건명 · 품번</th>
            <th className="px-2 font-bold">상태</th><th className="px-2 font-bold">담당</th><th className="px-2 font-bold">접수</th><th className="px-2 font-bold">다음 할 일</th>
          </tr></thead>
          <tbody>
            {isLoading && <SkeletonRows cols={7} rows={8} />}
            {!isLoading && !shown.length && <tr><td colSpan={7} className="p-10 text-center text-slate-400">{rfqs.length ? '조건에 맞는 접수가 없습니다' : '아직 접수한 견적이 없습니다 — 「＋ 견적 접수」로 시작하세요'}</td></tr>}
            {shown.map((r) => {
              const { ls, none, miss, nqLs, held, quoted, ready, openLs } = infoOf(r)
              const b = busy === r.id
              const late = r.d !== null && r.d < 0
              const nqs = ls.filter((l) => l.noquote && !l.quoted_at)
              // 상태 옆 짧은 말 — 가장 급한 것 하나 · 나머지는 「외 n」 (모두 보기는 상세 · 마우스 올리면 글로)
              const live = r.status === '진행'
              const marks = [
                live && none.length && r.stage !== 'new' && `BOM 없음 ${n(none.length)}`, live && miss && `단가 없음 ${n(miss)}`, live && nqLs.length && `부품 견적 불가 ${n(nqLs.length)}`, live && nqs.length && `견적 불가 ${n(nqs.length)}`,
                live && held.length && `보류 ${n(held.length)}`, r.status === '진행' && ready.length > 0 && ready.length < openLs.length && `준비됨 ${n(ready.length)}`, quoted.length && r.status === '진행' && `발송 ${n(quoted.length)}`,
                r.stage === 'sent' && [r.submitted_at ? md(r.submitted_at) : '', sentBy(r)].filter(Boolean).join(' '), r.status === '수주' && r.po_no && `PO ${r.po_no}`,
                ['취소', '불가'].includes(r.status) && r.result_memo,
              ].filter(Boolean)
              return (
                <tr key={r.id} data-rfq={r.title} data-rfq-id={r.id} onClick={() => openDetail(r.id)}
                  className={`border-t border-slate-100 cursor-pointer hover:bg-violet-50/40 ${String(lastId) === String(r.id) ? 'bg-violet-50/60' : r.stage === 'bom' ? 'bg-red-50/30' : ''}`}>
                  <td className="px-3 py-2 whitespace-nowrap overflow-hidden">
                    {r.due_date ? <span className={`font-bold ${r.d === null ? 'text-slate-500' : late ? 'text-red-600' : r.d <= 3 ? 'text-amber-700' : 'text-slate-600'}`}>{md(r.due_date)}{r.d !== null ? <span className="ml-1 text-[11px]">{late ? `${-r.d}일 지남` : r.d === 0 ? '오늘' : `D-${r.d}`}</span> : null}</span> : <span className="text-slate-300">—</span>}
                  </td>
                  <td className="px-2 py-2"><div className="truncate" title={csName(r.customer_code)}><span className={`px-2 py-0.5 rounded-full text-[11px] font-bold ${CS_BADGE[r.customer_code] || 'bg-slate-100 text-slate-600'}`}>{csName(r.customer_code)}</span></div></td>
                  <td className="px-2 py-2">
                    <div className="truncate" title={[r.title, r.cust_ref && `요청 ${r.cust_ref}`, ls.map((l) => l.pn).join(', '), r.memo && `메모: ${r.memo}`].filter(Boolean).join('\n')}>
                      <button type="button" onClick={(e) => { e.stopPropagation(); openDetail(r.id) }} data-rfq-lines={r.title} className="font-bold text-slate-800 hover:text-violet-700">{r.title}</button>
                      <span className="ml-1.5 font-mono text-[11.5px] text-slate-400">{ls[0]?.pn || '—'}{ls.length > 1 ? ` 외 ${ls.length - 1}종` : ls[0] ? ` · ${n(ls[0].qty)}EA` : ''}</span>
                      {r.memo && <span className="ml-1.5">💬</span>}
                    </div>
                  </td>
                  <td className="px-2 py-2"><div className="truncate" title={marks.join('\n')}>
                    <span className={`px-2 py-0.5 rounded-full border text-[11px] font-bold ${STAGE_TONE[r.stage] || ''}`} data-rfq-stage-of={r.stage}>{stageLabel(r.stage)}</span>
                    {marks.length > 0 && <span className="ml-1.5 text-[11px] text-slate-500" data-rfq-mark>{marks[0]}{marks.length > 1 ? ` 외 ${marks.length - 1}` : ''}</span>}
                  </div></td>
                  <td className="px-2 py-2"><div className="truncate text-slate-600" title={r.owner_name || ''}>{r.owner_name || '—'}</div></td>
                  <td className="px-2 py-2 whitespace-nowrap overflow-hidden text-slate-400"><span className="font-mono text-[11.5px]">{md(r.created_at)}</span> <span className="text-[11px]">#{r.seq}</span></td>
                  <td className="px-2 py-1.5" data-rfq-next onClick={(e) => e.stopPropagation()}>{mainAct(r, b)}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </TopScroll>
      )}
      {!openRow && !loadingOpen && <p className="text-[11px] text-slate-400 px-1">한 줄 = 고객사 견적 요청 한 건. 줄을 누르면 품목마다 점검 결과(BOM · 단가 없는 부품) · 보류 · 견적 불가 · 발송 완료 · 수정이 나옵니다. BOM 을 올리거나 단가를 등록한 뒤에는 상세의 「🔍 다시 점검」을 누르세요.</p>}
      {openRow && !form?.id && (() => {
        const r = openRow
        const ls = r.lines
        const openLs = ls.filter(isOpenLine)
        const none = openLs.filter((l) => (l.kind || 'none') === 'none' && l.checked_at)
        const miss = openLs.reduce((a, l) => a + missCount(l), 0)   // 구매자재가 견적 불가로 표시한 부품은 뺌 (v4.128.0)
        const nqLs = openLs.filter((l) => nqBlockers(l).length)    // 부품 견적 불가로 막힌 품목
        const held = ls.filter((l) => l.hold && !l.quoted_at)
        const quoted = ls.filter((l) => l.quoted_at)
        const ready = readyLines(r)
        // 단가 없는 부품을 둔 채로도 견적 작성 (v4.179.0) — 사급 · 고객 지급 · 사양 미확정처럼 단가가 안 나오는 부품이 남아도
        //   BOM 이 확인된 품목은 견적 작성으로 넘어갈 수 있게. 견적서에서 그 부품은 「단가 없음」으로 보이고 금액에 안 들어간다
        const writable = openLs.filter((l) => !!l.checked_at && (l.kind || 'none') !== 'none')
        const nqMiss = openLs.reduce((a, l) => a + nqBlockers(l).length, 0)
        const partial = ready.length > 0 && ready.length < ls.filter((l) => !l.quoted_at && !l.noquote).length
        const parts = ls.reduce((a, l) => a + (+l.part_count || 0), 0)
        const b = busy === r.id
        const late = r.d !== null && r.d < 0
        const toLines = () => document.querySelector('[data-rfq-line-table]')?.scrollIntoView?.({ behavior: 'smooth', block: 'center' })
        return (
          <div className="space-y-3" data-rfq-detail={r.title}>
            <button type="button" onClick={goList} data-rfq-back className="px-3 py-1.5 rounded-lg text-xs font-bold border border-slate-200 bg-white text-slate-600 hover:bg-slate-50">← 목록</button>
            <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
              <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
                <span className={`mt-0.5 px-2 py-0.5 rounded-full text-[11px] font-bold ${CS_BADGE[r.customer_code] || 'bg-slate-100 text-slate-600'}`}>{csName(r.customer_code)}</span>
                <b className="text-[15px] text-slate-800 break-words min-w-0">{r.title}</b>
                <div className="text-xs">
                  <span className={`px-2 py-0.5 rounded-full border text-[11px] font-bold ${STAGE_TONE[r.stage] || ''}`} data-rfq-stage-of={r.stage}>{stageLabel(r.stage)}</span>
                  {r.stage === 'sent' && <div className="text-[11px] text-slate-500 mt-1" data-rfq-sent>{r.submitted_at ? md(r.submitted_at) : ''}{sentBy(r) ? ` · ${sentBy(r)}` : ''}</div>}
                  {r.status === '수주' && r.po_no && <button type="button" onClick={() => nav('/orders')} className="block text-[11px] font-bold text-[#5b6ee8] mt-1">📨 PO {r.po_no} →</button>}
                  {['취소', '불가'].includes(r.status) && r.result_memo && <div className="text-[11px] text-slate-500 mt-1 break-words" title={r.result_memo}>{r.result_memo}</div>}
                </div>
              </div>
              <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-500">
                <span>접수 <b className="font-mono text-slate-700">{md(r.created_at)}</b> #{r.seq}</span>
                {r.due_date && <span>회신 기한 <b className={late ? 'text-red-600' : r.d !== null && r.d <= 3 ? 'text-amber-700' : 'text-slate-700'}>{md(r.due_date)}{r.d !== null ? ` · ${late ? `${-r.d}일 지남` : r.d === 0 ? '오늘' : `D-${r.d}`}` : ''}</b></span>}
                {r.owner_name && <span>담당 <b className="text-slate-700">{r.owner_name}</b></span>}
                {r.cust_ref && <span>고객 요청번호 <b className="text-slate-700">{r.cust_ref}</b></span>}
                <span>품목 <b className="text-slate-700">{n(ls.length)}종</b></span>
              </div>
              {r.memo && <div className="text-xs text-sky-700 whitespace-pre-wrap break-words">💬 {r.memo}</div>}
              <div className="grid grid-cols-1 md:grid-cols-[160px_minmax(0,1fr)] gap-3 text-xs bg-slate-50/70 rounded-lg p-3">
                <div><div className="text-[11px] font-bold text-slate-400 mb-1">BOM</div>
                  {r.stage === 'new' ? <span className="text-slate-400">점검 전</span>
                    : none.length ? <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-red-50 text-red-600" data-rfq-bom>⚠ {none.length}종 없음</span>
                    : <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700">✓ 등록됨</span>}
                </div>
                <div className="min-w-0"><div className="text-[11px] font-bold text-slate-400 mb-1">단가 (구매자재)</div>
                  {r.stage === 'new' || none.length ? <span className="text-slate-400">—</span>
                    : miss ? <><span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-50 text-amber-700" data-rfq-miss>단가 없음 {n(miss)}</span><div className="text-[11px] text-slate-400 mt-0.5">부품 {n(parts)}개 중</div>
                      {r.price_req_at && !r.price_done_at && <div className="text-[11px] text-amber-700 mt-0.5">요청 {md(r.price_req_at)} · {r.price_req_by || ''}</div>}</>
                    : nqLs.length ? null : <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700">✓ {n(parts)}/{n(parts)}</span>}
                  {nqLs.length > 0 && (
                    // 구매자재가 부품 견적 불가로 표시 — 품목마다 부품 · 사유가 펼치지 않아도 보이게 (v4.128.0)
                    <div className="mt-1 space-y-0.5" data-rfq-nqp title={nqLs.map((l) => `${l.pn}: ${nqSummary(l)}`).join('\n')}>
                      <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-rose-50 text-rose-600 border border-rose-200">🚫 부품 견적 불가 · {n(nqLs.length)}품목</span>
                      {nqLs.map((l) => (
                        <div key={l.id} className="text-[11px] text-rose-700 break-words" data-rfq-nqp-line={l.pn}><b className="font-mono">{l.pn}</b> {nqSummary(l)}
                          {(() => { const by = [...new Set(nqParts(l).map((x) => x.by).filter(Boolean))].join(', '); return by ? <span className="text-rose-400"> · {by}</span> : null })()}</div>
                      ))}
                    </div>
                  )}
                  {held.length > 0 && <div className="mt-1"><span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-slate-100 text-slate-600 border border-slate-300" data-rfq-held title={held.map((l) => `${l.pn}: ${l.hold}${l.hold_memo ? ` (${l.hold_memo})` : ''}`).join('\n')}>보류 {n(held.length)}품목</span></div>}
                  {quoted.length > 0 && <div className="mt-1 text-[11px] text-slate-500">발송 {n(quoted.length)}품목</div>}
                  {ls.some((l) => l.noquote && !l.quoted_at) && (() => {
                    // 견적 불가 품목 — 사유 · 내용을 펼치지 않아도 보이게 (v4.127.1 · 구매자재가 부품 견적 불가로 표시한 것 포함)
                    const nqs = ls.filter((l) => l.noquote && !l.quoted_at)
                    return (
                      <div className="mt-1 space-y-0.5" data-rfq-nq title={nqs.map((l) => `${l.pn}: ${l.noquote}${l.noquote_memo ? ` (${l.noquote_memo})` : ''}${l.noquote_by ? ` · ${l.noquote_by}` : ''}`).join('\n')}>
                        <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-rose-50 text-rose-600 border border-rose-200">🚫 견적 불가 {n(nqs.length)}품목</span>
                        {nqs.map((l) => (
                          <div key={l.id} className="text-[11px] text-rose-700 break-words" data-rfq-nq-line={l.pn}>
                            <b className="font-mono">{l.pn}</b> {l.noquote}{l.noquote_memo ? ` — ${l.noquote_memo}` : ''}{l.noquote_by ? <span className="text-rose-400"> · {l.noquote_by}</span> : null}
                          </div>
                        ))}
                      </div>
                    )
                  })()}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 [&>button]:w-auto [&>button]:px-3.5 [&>span]:px-3.5" data-rfq-acts>
                {editable && r.stage === 'new' && <Btn wide tone="primary" onClick={() => check(r)} busy={b} data="check">🔍 점검</Btn>}
                {r.stage === 'bom' && (isEtc(r.customer_code)
                  ? (refOf(r.customer_code)
                    ? <Btn wide tone="red" onClick={() => nav(`/customer/${refOf(r.customer_code)}/bom`)} data="bom">🧬 BOM 올리기 ({String(refOf(r.customer_code)).toUpperCase()})</Btn>
                    : <Btn wide tone="red" onClick={() => nav('/master/items')} data="bom">📦 품목 등록 →</Btn>)
                  : <Btn wide tone="red" onClick={() => nav(`/customer/${r.customer_code}/bom`)} data="bom">🧬 BOM 올리기</Btn>)}
                {editable && r.stage === 'bom' && tempTargets(r).length > 0 && <Btn wide onClick={() => tempIssue(r)} busy={b} data="tmp-issue">🏷 단품 부품 — 임시코드로 단가 요청 ({tempTargets(r).length})</Btn>}
                {editable && r.stage === 'bom' && <Btn wide onClick={toLines} data="paste-open">📋 코드 전이면 — 품목에 부품표 붙이기</Btn>}
                {editable && r.stage === 'noprice' && <Btn wide tone="amber" onClick={() => askPrice(r)} busy={b} data="ask">💲 구매자재에 단가 요청</Btn>}
                {r.stage === 'price' && (isBuy
                  ? <Btn wide tone="amber" onClick={() => nav('/quote')} data="quote">💲 품목 단가 등록 →</Btn>
                  : <span className="col-span-3 py-1.5 rounded-lg bg-amber-50/60 text-center text-[11.5px] font-bold text-amber-700">⏳ 구매자재 처리 중</span>)}
                {r.status === '진행' && ready.length > 0 && <Btn wide tone="primary" onClick={() => write({ ...r, lines: ready })} data="write">{partial ? `✏ 준비된 ${ready.length}품목만 견적 작성 →` : '✏ 견적 작성 →'}</Btn>}
                {r.status === '진행' && writable.length > ready.length && (miss + nqMiss) > 0 && <Btn wide tone={ready.length ? undefined : 'primary'} busy={b} data="write-anyway" onClick={async () => {
                  const ok = await ask({ title: `${r.title} — 단가 없는 부품을 둔 채로 견적 작성할까요?`,
                    desc: `단가 없는 부품 ${n(miss)}개${nqMiss ? ` · 견적 불가 표시 부품 ${n(nqMiss)}개` : ''}가 남아 있습니다. 사급 · 고객 지급처럼 단가가 안 나오는 부품이면 그대로 진행하세요. 견적서에서 이 부품들은 「단가 없음」으로 보이고 재료비에 안 들어갑니다 — 필요하면 견적서에서 단가를 넣거나 제외하세요.`,
                    okText: '✏ 견적 작성으로' })
                  if (ok) write({ ...r, lines: writable })
                }}>{`✏ 단가 없는 부품 ${n(miss + nqMiss)}개 두고 견적 작성 →`}</Btn>}
                {editable && ['bom', 'noprice', 'price', 'ready', 'nqp'].includes(r.stage) && <Btn onClick={() => check(r)} busy={b} data="recheck">🔍 다시 점검</Btn>}
                {r.stage === 'nqp' && <Btn wide tone="red" onClick={toLines} data="nqp-open">🚫 부품 견적 불가 — 품목 정리</Btn>}
                {editable && r.status === '진행' && reopenTargets(r).length > 0 && <Btn wide tone="amber" onClick={() => reopenParts(r)} busy={b} data="nq-retry">↻ 견적 불가 부품 재견적 요청 ({[...new Set(reopenTargets(r).flatMap((l) => nqBlockers(l)))].length})</Btn>}
                {editable && r.stage === 'nq' && <Btn wide tone="red" onClick={async () => {
                  const m = await ask({ title: `${r.title} — 견적 불가로 닫을까요?`, desc: '접수가 「견적 불가」로 끝납니다. 고객사에 알린 내용 · 사유를 남기세요 (비우면 품목 사유를 모아 적음).', okText: '견적 불가로 닫기', danger: true,
                    input: { label: '고객사에 알린 내용 · 사유', value: [...new Set(ls.filter((l) => l.noquote).map((l) => l.noquote))].join(' · '), rows: 2 } })
                  if (m) run(r.id, () => closeNoquote(r, m.value), '견적 불가로 닫았습니다') }} busy={b} data="nq-close">🚫 견적 불가로 닫기</Btn>}
                {editable && isBuy && r.stage === 'price' && <Btn onClick={() => priceDone(r)} busy={b} data="done">단가 요청 끝</Btn>}
                {editable && r.status === '진행' && r.stage !== 'nq' && <Btn tone="green" onClick={() => openSend(r)} busy={b} data="send">📤 발송 완료</Btn>}
                {editable && r.status === '제출' && <Btn onClick={() => unsend(r)} busy={b} data="unsend">↩ 발송 취소</Btn>}
                {editable && r.status === '불가' && <Btn onClick={() => reopenNq(r)} busy={b} data="nq-reopen">↩ 다시 진행</Btn>}
                {editable && r.status === '진행' && <Btn onClick={() => openEdit(r)} busy={b} data="edit">✏ 수정</Btn>}
              </div>
            </div>
            <TopScroll className="bg-white border border-slate-200 rounded-xl">
              <div className="px-4 py-3 min-w-[980px]">
                <table className="w-full text-[11.5px]" data-rfq-line-table>
                  <thead className="text-slate-400"><tr className="text-left"><th className="py-1 pr-3">#</th><th className="pr-3">품번</th><th className="pr-3">품명</th><th className="pr-3">Rev</th><th className="pr-3 text-right">수량</th><th className="pr-3">점검</th><th className="pr-3">단가 · 없는 부품</th><th>보류 (구매자재) · 제출</th><th className="pl-3">견적 불가</th></tr></thead>
                  <tbody>
                    {ls.map((l) => (
                      <tr key={l.id} className="border-t border-slate-100 align-top">
                        <td className="py-1.5 pr-3 font-mono text-slate-400">{l.line_no}</td>
                        <td className="pr-3 font-mono font-bold text-slate-700">{l.pn}{l.std_code && l.std_code !== l.pn && <div className="text-[11px] text-slate-400 font-normal">{l.std_code}</div>}</td>
                        <td className="pr-3 text-slate-600" data-rfq-line-name={l.pn}>{l.name || l.item?.name || '—'}
                          {l.item?.name && l.name && l.item.name.trim().toUpperCase() !== String(l.name).trim().toUpperCase() && <div className="text-[11px] text-slate-400" title="포털 품목 기준정보의 품명 — 붙여넣은 품명과 다르면 매칭이 맞는지 확인하세요">기준정보: {l.item.name}</div>}</td>
                        <td className="pr-3">{l.rev || '—'}</td>
                        <td className="pr-3 text-right font-mono">{n(l.qty)}</td>
                        <td className="pr-3 whitespace-nowrap">{l.noquote ? <span className="text-rose-600 font-bold">견적 불가</span> : !l.checked_at ? <span className="text-slate-400">점검 전</span> : l.kind === 'assy' && !l.project_id && l.paste_parts ? <span className="text-violet-700 font-bold" data-rfq-paste-kind={l.pn}>📋 부품표 · 부품 {n(l.part_count)}</span> : l.kind === 'assy' ? <span className="text-emerald-700 font-bold">BOM 있음 · 부품 {n(l.part_count)}</span> : l.kind === 'item' ? <span className="text-emerald-700 font-bold">단품</span> : <span className="text-red-600 font-bold">⚠ BOM · 품목 없음</span>}
                          {editable && r.status === '진행' && !l.quoted_at && l.checked_at && !l.project_id && (l.kind || 'none') !== 'item' && (
                            <button type="button" onClick={() => setPasteFor({ r, l })} data-rfq-paste={l.pn} disabled={busy === r.id}
                              title="코드 부여 전 · BOM 등록 전 — 고객사 부품표를 붙이면 그 부품으로 단가를 보고 구매자재에 단가 요청할 수 있습니다"
                              className="block mt-0.5 text-[11px] font-bold text-violet-600 hover:text-violet-800 underline disabled:opacity-40">{l.paste_parts ? '📋 부품표 고치기' : '📋 부품표 붙이기'}</button>
                          )}</td>
                        <td className="text-amber-700" data-rfq-line-price={l.pn}>{l.kind === 'item' && !(+l.noprice_count > 0) && l.item?.price > 0 ? (
                          <span className="text-slate-600">매입가 <b className="font-mono">{n(l.item.price)}</b>원
                            {l.item.vendor || l.item.last
                              ? <span className="text-slate-400"> · {[l.item.vendor, l.item.last ? `이력 ${md(l.item.last)}` : ''].filter(Boolean).join(' · ')}</span>
                              : <span className="ml-1 px-1.5 py-[1px] rounded-full bg-amber-50 text-amber-700 text-[11px] font-bold" title="품목 기준정보에 매입가만 있고 구매처 · 단가 이력이 없습니다 (처음 일괄 등록한 값일 수 있음) — 맞는 단가인지 확인하세요" data-rfq-price-nobasis>근거 없음 · 확인</span>}
                          </span>
                        ) : +l.noprice_count > 0 ? (() => {
                          const mc = missCodes(l), bl = nqBlockers(l)
                          return <>
                            {missCount(l) > 0 && <span title={mc.map(keyLabel).join(', ')}><b>{n(missCount(l))}</b> · <span className="font-mono">{mc.slice(0, 6).map(keyLabel).join(', ')}{mc.length > 6 ? ` 외 ${mc.length - 6}` : ''}</span></span>}
                            {bl.length > 0 && <div className="text-rose-600" data-rfq-line-nqp={l.pn}>🚫 {nqParts(l).filter((x) => bl.includes(x.code)).map((x) => `${keyLabel(x.code)} ${x.reason}${x.memo ? ` — ${x.memo}` : ''}`).join(' / ')}</div>}
                            {nqHist(l).length > 0 && <div className="text-[11px] text-slate-400" data-rfq-line-nqhist={l.pn}>↻ 재견적 · 이전 견적 불가: {nqHist(l).map((x) => `${keyLabel(x.code)} ${x.reason}${x.memo ? ` — ${x.memo}` : ''} (${md(x.at)})${x.line_noquote ? ` · 품목 견적 불가 「${x.line_noquote}」 풀림` : ''}${x.reopen_memo ? ` → 재요청: ${x.reopen_memo}` : ''}`).join(' / ')}</div>}
                          </>
                        })() : <span className="text-slate-300">—</span>}</td>
                        <td className="pl-3" data-rfq-hold-cell={l.pn}>
                          {l.quoted_at ? <span className="text-emerald-700 font-bold">✓ 발송 {md(l.quoted_at)}</span>
                            : isBuy && editable && r.status === '진행' ? (
                              <div className="flex items-center gap-1.5">
                                <select value={l.hold || ''} data-rfq-hold={l.pn} disabled={busy === r.id}
                                  onChange={async (e) => {
                                    const v = e.target.value
                                    const m = v ? await ask({ title: `${l.pn} — 「${v}」 보류`, desc: '이 품목은 견적 작성 대상에서 빠집니다 (나머지 품목만 먼저 견적 가능).', okText: '보류로 표시', cancelText: '그만두기', input: { label: '사유 (선택)', value: l.hold_memo || '', placeholder: '예: 제조사 단종 확인 중 · 11/5 회신 예정' } }) : { value: '' }
                                    if (!m) return
                                    run(r.id, () => setLineHold(r, l, v || null, m.value, meName), v ? `${l.pn} 보류 — ${v}` : `${l.pn} 보류 해제`) }}
                                  className="px-1.5 py-1 text-[11px] border border-slate-200 rounded bg-white">
                                  <option value="">— 진행</option>{HOLDS.map((h) => <option key={h} value={h}>{h}</option>)}
                                </select>
                                {l.hold_memo && <span className="text-[11px] text-slate-500 truncate max-w-[160px]" title={l.hold_memo}>{l.hold_memo}</span>}
                              </div>
                            ) : l.hold ? <span className="px-1.5 py-[1px] rounded bg-slate-100 text-slate-600 font-bold" title={[l.hold_memo, l.hold_by].filter(Boolean).join(' · ')}>보류 · {l.hold}{l.hold_memo ? ` — ${l.hold_memo}` : ''}</span> : <span className="text-slate-300">—</span>}
                        </td>
                        <td className="pl-3" data-rfq-nq-cell={l.pn}>
                          {l.quoted_at ? <span className="text-slate-300">—</span>
                            : editable && r.status === '진행' ? (
                              <div className="flex items-center gap-1.5">
                                <select value={l.noquote || ''} data-rfq-nq-sel={l.pn} disabled={busy === r.id}
                                  onChange={async (e) => {
                                    const v = e.target.value
                                    const m = v ? await ask({ title: `${l.pn} — 견적 불가 (${v})`, desc: '이 품목은 견적에서 빠지고 영업이 고객사에 알릴 사유로 보입니다.', okText: '견적 불가로 표시', cancelText: '그만두기', danger: true, input: { label: '자세한 내용 (선택)', value: l.noquote_memo || nqSummary(l) || '' } }) : { value: '' }
                                    if (!m) return
                                    run(r.id, () => setLineNoquote(r, l, v || null, m.value, meName), v ? `${l.pn} 견적 불가 — ${v}` : `${l.pn} 견적 불가 해제`) }}
                                  className={`px-1.5 py-1 text-[11px] border rounded bg-white ${l.noquote ? 'border-rose-300 text-rose-600 font-bold' : 'border-slate-200'}`}>
                                  <option value="">— 견적 가능</option>{NOQUOTES.map((h) => <option key={h} value={h}>{h}</option>)}
                                </select>
                                {l.noquote_memo && <span className="text-[11px] text-slate-500 truncate max-w-[160px]" title={l.noquote_memo}>{l.noquote_memo}</span>}
                              </div>
                            ) : l.noquote ? <span className="px-1.5 py-[1px] rounded bg-rose-50 text-rose-600 font-bold" title={[l.noquote_memo, l.noquote_by].filter(Boolean).join(' · ')}>{l.noquote}{l.noquote_memo ? ` — ${l.noquote_memo}` : ''}</span> : <span className="text-slate-300">—</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </TopScroll>
            <div className="px-1">
              {editable && <button type="button" onClick={async () => {
                const ok = await ask({ title: `${r.title} 접수를 지울까요?`, desc: `품목 ${ls.length}줄도 함께 지워지고 되돌릴 수 없습니다. 견적을 낼 수 없는 건이면 지우지 말고 품목 표의 「견적 불가」로 닫아 기록을 남기세요.`,
                  items: ls.slice(0, 5).map((l) => `${l.pn}${l.name ? ` · ${l.name}` : ''} · ${n(l.qty)}개`), more: Math.max(0, ls.length - 5), okText: '접수 삭제', danger: true })
                if (ok) run(r.id, async () => { await deleteRfq(r.id); closeDetail() }, '지웠습니다') }} className="text-[11px] text-red-500 hover:underline" data-rfq-del>이 접수 지우기</button>}
            </div>
          </div>
        )
      })()}
    </div>
  )
}

const SENT = ['제출', '수주', '실주']

function Btn({ tone, onClick, busy, data, children, wide }) {
  const cls = tone === 'primary' ? 'bg-violet-600 text-white border-violet-600 hover:bg-violet-700'
    : tone === 'red' ? 'bg-white text-red-600 border-red-200 hover:bg-red-50'
    : tone === 'amber' ? 'bg-white text-amber-700 border-amber-200 hover:bg-amber-50'
    : tone === 'green' ? 'bg-emerald-600 text-white border-emerald-600 hover:bg-emerald-700'
    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
  return <button type="button" onClick={onClick} disabled={busy} data-rfq-act={data} className={`${wide ? 'col-span-3' : ''} w-full px-2 py-1.5 rounded-lg text-[11.5px] font-bold border whitespace-nowrap text-center truncate disabled:opacity-40 ${cls}`}>{busy ? '…' : children}</button>
}
