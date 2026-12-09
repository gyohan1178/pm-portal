import { codeCandidates, stripPrefix } from '../../lib/custPrefix'
import PlanBadge from '../../components/PlanBadge'
import { DocRequestButton } from '../../components/DocRequestModal'
import { useFillHeight } from '../../hooks/useFillHeight'
import { useState, useMemo, useRef, useCallback, useEffect, Fragment, lazy, Suspense } from 'react'
import { useDebounced } from '../../hooks/useDebounced'
import { isMainPn, isMainRow, useMainPns, saveMainPn, isOverridden, DEFAULT_MAIN_PNS } from './mainPns'
import { isTpRow } from '../../lib/thirdParty'
import { toast, toastError, toastSuccess } from '../../lib/toast'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useRowSelect } from '../../hooks/useRowSelect'
import { WorkOrderPrinter } from '../../components/WorkOrderPrint'
import { supabase } from '../../lib/supabase'
import { exportPDBoxCSV, parsePDBoxCSV, SCHED_FIELDS } from '../../lib/pdboxCSV'
import { parseEdMonthly } from '../../lib/edMonthly'
import { DEFAULT_RULES, mergeRules, loadRules, parseEdForecastDetail, planFcApply, applyFcPlan, planSummary, normProj } from '../../lib/edForecast'
import { EdTable, EdSummary, EdFilters, MissingModal, RulesModal, MainAssyModal, SiteWorkModal, ViewsModal, EdPoModal, edPass, edDateOf } from './EdProductionTable'
import { EdPrinter, edPrintRows } from './EdPrint'
import { fetchSiteWork, saveSiteWork, siteKey, canEdProd, canEdSite, edRoleText, dueHistory, dueHistText } from '../../lib/edSiteWork'
import { chipsOf, loadFilterMem, saveFilterMem, loadViews, saveViews, periodText } from '../../lib/edView'
import { loadMainAssy, saveMainAssy, fetchMainAssyLines, mainAssyIndex, mainAssyUse, MAIN_ASSY_SEED } from '../../lib/edMainAssy'
import EdNeedMatch, { fetchEdProjects, useEdNeed } from './EdNeedMatch'
import { fetchEdOrderGroups, orderIndex, orderOf, planEdImport, planEdText, applyEdImport, applyEdDue, fetchEdDelivery, fetchEdPoList, markEdDone, dlvState } from '../../lib/edOrderSync'
import { planEdPartnerText, applyEdPartner, partnerInfo } from '../../lib/edPartner'
import { fetchCskOrderUnits, planCskImport, planCskText, applyCskImport } from '../../lib/cskOrderSync'
import { ruleKindOf, KINDS } from '../../lib/edForecast'
import { bomGroupOf } from '../../lib/edNeed'
import * as XLSX from 'xlsx'
import { parseCskSchedule, planCsk, planText, applyCsk } from '../../lib/cskSchedule'
import { CskTable, cskHay, cskNo } from './CskProductionTable'
import { parseVmHtml, parseVmCsv, planVm, planVmText, applyVm } from '../../lib/vmNotion'
import { SkeletonRows } from '../../components/ux/Skeleton'
import { useConfirm } from '../../components/ux/ConfirmDialog'
import Spin from '../../components/ux/Spin'
import BulkMissingModal from './BulkMissingModal'
import QcCell from '../../components/QcCell'
import { useMe, isPurchasing } from '../../hooks/useProfile'
import { AUTO_CUST, vmBoxesNeeded, qcIndex, qcKey, stagesOf, applyAutoStatus, fetchProdQc } from '../../lib/prodAuto'
import { kst } from '../../lib/utils'
import { groupColorMap, groupByKind, loadKindView, saveKindView, prodGroupKey } from '../../lib/prodGroup'
import KindHeadRow, { KindToggle } from './KindHeadRow'
const HarnAssyTab = lazy(() => import('./HarnAssyTab'))   // 생산관리 AXCELIS › 🧵 HARN ASSY (v4.242.0)

// 여러 줄 요약 글자 → 확인 창 목록 줄 (v4.104.0)
// Edwards 「📦 소요량 매칭」(재고 · 부족) — 생산관리에서는 안 씀 (v4.118.5 · 코드는 남겨 둠, true 로 바꾸면 다시 보임)
const ED_NEED_VIEW = false
const toLines = (t) => String(t || '').split('\n').map((x) => x.trim()).filter(Boolean)
// 「날짜 비우기」 확인 창에 보일 칸 이름 — 일괄 수정 고르기 칸과 같은 이름
const bulkLabel = (f, isED) => ({ arrival_date: isED ? 'Frame 입고 (확정)' : '가공물 입고예정', due_fix: '확정 납기', machine_date: '가공물 발주일', elec_done: '전장 완료요청', req_date: '납품요청일' }[f] || f)

// 자재를 빼주면 '제작대기' 로 둔다. 만들 준비는 끝났고 착수 전인 상태다.
// 외주: 사서 납품하는 건. 만들지 않지만 가공물 입고를 챙겨야 해 상태로 둔다.
const STATUS_OPTS = ['PO접수', '자재발주', '제작대기', '제작중', '품질검수', '납품대기', '외주', '완료']
// VM 은 납품한 뒤 현장 설치 작업이 따로 있다 — 납품대기 다음, 완료 전 (2026-10-07)
const STATUS_VM = ['PO접수', '자재발주', '제작대기', '제작중', '품질검수', '납품대기', '외주', '현장작업', '완료']
// VM 자재 상태 — 노션 PROJECT 에서 옮겨 온 칸 (production.vm jsonb)
const VM_MAT = [['esc', 'ESC'], ['ac', 'AC'], ['ut', 'UT'], ['st', 'ST'], ['pm', 'PM'], ['etc', 'ETC']]
const VM_MAT_OPTS = ['', '완료', '대기', '부족', '홀딩']
const VM_MAT_CLS = { '완료': 'bg-emerald-50 text-emerald-700', '대기': 'bg-amber-50 text-amber-700', '부족': 'bg-red-50 text-red-600', '홀딩': 'bg-slate-200 text-slate-600' }
const STATUS_COLOR = {
  '현장작업': 'bg-orange-50 text-orange-700',
  'PO접수': 'bg-slate-100 text-slate-600', '자재발주': 'bg-cyan-50 text-cyan-600',
  '제작대기': 'bg-teal-50 text-teal-700',
  '제작중': 'bg-blue-50 text-blue-600', '품질검수': 'bg-violet-50 text-violet-600',
  '납품대기': 'bg-amber-50 text-amber-700', '외주': 'bg-slate-200 text-slate-700',
  '완료': 'bg-emerald-50 text-emerald-700',
}
// Edwards 구분 — 장비의 어느 부분인지. 눈에 바로 들어오게 색을 나눈다.
const PART_COLOR = {
  'EUV':  'bg-violet-50 text-violet-700',
  'H2D':  'bg-blue-50 text-blue-700',
  'MFM':  'bg-teal-50 text-teal-700',
  'BDM':  'bg-amber-50 text-amber-700',
  'GEN4': 'bg-rose-50 text-rose-700',
  'ASML': 'bg-cyan-50 text-cyan-700',
  '단품':  'bg-slate-100 text-slate-600',
}
const partColor = (p) => PART_COLOR[String(p || '').trim()] || 'bg-slate-100 text-slate-600'
// v4.300.0 — 위 예전 파트 이름의 색 띠 (메인 ASSY 대응표에 없는 이름일 때만 씀 · 칩 색은 위와 같게)
const PART_BAR = { EUV: '#8b5cf6', H2D: '#3b82f6', MFM: '#14b8a6', BDM: '#f59e0b', GEN4: '#f43f5e', ASML: '#06b6d4', '단품': '#94a3b8' }
const PART_LEGACY = Object.fromEntries(Object.entries(PART_COLOR).map(([k, chip]) => [k, { chip, bar: PART_BAR[k] || '#cbd5e1' }]))

const dayMs = 86400000

// 가장 최근 리비전변경. PO 연동에서 도면이 바뀌면 쌓인다.
//   ⚠ 지금 화면에서는 안 쓴다 (REV 열에 ←N 을 빼기로 함).
//     changes 에는 계속 쌓이므로, 다시 보여줄 때 이 함수를 쓰면 된다.
// eslint-disable-next-line no-unused-vars
function lastRevChange(changes) {
  if (!Array.isArray(changes)) return null
  for (let i = changes.length - 1; i >= 0; i--) {
    const c = changes[i]
    if (c?.type === '리비전변경') return c
  }
  return null
}
function dday(d) { if (!d) return null; const x = new Date(String(d).slice(0, 10)); if (isNaN(x)) return null; return Math.round((x.setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / dayMs) }
function ddayCls(n) { if (n == null) return 'text-slate-300'; if (n < 0) return 'text-red-600 font-bold'; if (n <= 7) return 'text-orange-600 font-bold'; if (n <= 14) return 'text-yellow-600 font-semibold'; return 'text-emerald-600' }
function md(d) { return d ? kst(d).slice(5, 10) : '' }
// 납품일 — 해가 바뀌어도 구분되게 YY-MM-DD (2026-10-12 김교한 차장 요청)
function ymd(d) { const t = d ? kst(d).slice(0, 10) : ''; return /^\d{4}-\d{2}-\d{2}$/.test(t) ? t.slice(2) : md(d) }
function truthy(v) { return v === true || (typeof v === 'string' && v.trim() && v !== 'false') }

// ── 역산 상수 (영업일) — 필요시 여기만 조정 ──
const AUTO_FIELDS = ['part_issue', 'elec_recv', 'quality_recv']   // 상태 자동을 부르는 체크 (v4.116.0)
const QC_LEAD_BD = 2  // 납품 전 품질 '완료요청' 여유
const QC_DUR_BD  = 2  // 품질 검사 기간 → 전장 완료예정 = 품질요청 - 이 값

// 영업일 빼기 (주말 제외)
function bdMinus(dateStr, n) {
  if (!dateStr) return null
  const d = new Date(String(dateStr).slice(0, 10) + 'T12:00:00')
  if (isNaN(d)) return null
  let left = Math.max(0, Math.round(n))
  while (left > 0) { d.setDate(d.getDate() - 1); const w = d.getDay(); if (w !== 0 && w !== 6) left-- }
  return d.toISOString().slice(0, 10)
}
// 역산: 품질 완료요청일 / 전장 완료예정일 / 전장 시작일(부하용)
function calcQuality(r) { return bdMinus(r.req_date, QC_LEAD_BD) }
function calcElec(r, mdDays) { return r.elec_done || bdMinus(calcQuality(r), QC_DUR_BD) }
function calcElecStart(r, mdDays) { return bdMinus(calcElec(r, mdDays), Math.max(1, Math.ceil(Number(mdDays) || 1))) }
// 주차 키 (해당 주 월요일)
function weekKey(dateStr) {
  if (!dateStr) return null
  const d = new Date(String(dateStr).slice(0, 10) + 'T12:00:00'); if (isNaN(d)) return null
  const w = (d.getDay() + 6) % 7; d.setDate(d.getDate() - w)
  return d.toISOString().slice(0, 10)
}

// 납기변동 태그 — 지난주 대비.
//   ⚠ 예전에는 비고 글자에서 「맨 처음」 납기를 뽑아 지금과 견줬다.
//     그러면 몇 달 전 원납기와 비교돼 -40일 같은 큰 수가 나왔고,
//     이번 주에 무엇이 바뀌었는지는 알 수 없었다.
//
//   changes 배열에 {type:'납기변경', from, to, at} 이 쌓이므로
//   기준일 이후 첫 변경의 from 이 곧 「기준일 시점의 납기」다.
//   기준일 이후 변경이 없으면 태그를 띄우지 않는다.
function weekStart(offsetWeeks = 0) {
  const d = new Date()
  const dow = (d.getDay() + 6) % 7          // 월=0
  d.setDate(d.getDate() - dow + offsetWeeks * 7)
  d.setHours(0, 0, 0, 0)
  return d
}

function delayTag(changes, reqDate, sinceDate) {
  if (!reqDate || !Array.isArray(changes)) return null
  const since = sinceDate || weekStart(0)   // 이번 주 월요일 = 지난주 이후
  const list = changes
    .filter(c => c && c.type === '납기변경' && c.at && new Date(c.at) >= since)
    .sort((a, b) => new Date(a.at) - new Date(b.at))
  if (!list.length) return null

  // 기준일 이후 첫 변경의 from 이 기준일 시점의 값이다.
  //   from 이 없는 옛 기록은 msg('A → B')에서 앞쪽을 꺼낸다.
  const first = list[0]
  const base = first.from || String(first.msg || '').split('→')[0].trim()
  if (!base) return null

  const a = new Date(String(base).slice(0, 10) + 'T12:00:00')
  const b = new Date(String(reqDate).slice(0, 10) + 'T12:00:00')
  if (isNaN(a) || isNaN(b)) return null
  const diff = Math.round((b - a) / dayMs)
  if (diff === 0) return null
  return { diff, base: String(base).slice(0, 10), cnt: list.length }
}

// 비고: 납기변경 이력이 ' / '로 쌓임 → 화면엔 최근 1건만, 전체는 툴팁. 비-납기 메모는 유지.
function noteDisplay(note) {
  const full = (note || '').trim()
  if (!full) return { text: '', count: 0, full: '' }
  const parts = full.split(/\s+\/\s+/).map(s => s.trim()).filter(Boolean)
  const napgi = parts.filter(p => p.includes('납기'))
  const others = parts.filter(p => !p.includes('납기'))
  if (napgi.length <= 1 && others.length === 0) return { text: full, count: 0, full }
  const latest = napgi.length ? napgi[napgi.length - 1] : ''
  const text = [...others, latest].filter(Boolean).join(' / ')
  return { text, count: napgi.length, full }
}

// 조회할 때 이어 붙인 값은 production 의 컬럼이 아니다.
//   그대로 UPDATE / UPSERT 로 보내면 PostgREST 가 400 을 돌려준다.
//   po_number 는 v4.7.0 에서 purchase_orders 를 따로 받아 붙인 값이다.
//   _ 로 시작하는 것(_month 등)도 화면용이라 함께 뺀다.
const DERIVED = ['po_number']
const stripDerived = (o) => {
  const p = { ...o }
  DERIVED.forEach((k) => { delete p[k] })
  Object.keys(p).forEach((k) => { if (k.startsWith('_')) delete p[k] })
  return p
}

const EMPTY = { name: '', pn: '', hogi: '', ccn: '', rev: '', status: 'PO접수', po_received: true, req_date: '', machine_date: '', arrival_date: '', harness_issue: '', harness_done: '', part_issue: '', elec_done: '', note: '', manager: '', part: '', memo: '' }

export default function ProductionPDBox({ rows, csCode, isLoading }) {
  // Edwards 는 한 호기 안에 EUV·H2D 가 섞여 부분마다 따로 관리한다
  const isED = String(csCode || '').toUpperCase() === 'ED'
  // CSK 는 고객사가 주는 생산 일정표 엑셀을 그대로 올려 나열한다 (머리글도 그 파일에 맞춤)
  const isCSK = String(csCode || '').toUpperCase() === 'CSK'
  const isAx = String(csCode || '').toUpperCase() === 'AX'
  // VM 은 기존 표 그대로 쓰되 머리글 이름(구분 · 구성 · 프로젝트) · 자재 상태 6칸 · 상태 「현장작업」만 더한다
  const isVM = String(csCode || '').toUpperCase() === 'VM'
  const statusOpts = isVM ? STATUS_VM : STATUS_OPTS
  const [memoDraft, setMemoDraft] = useState({})
  const edFileRef = useRef(null)
  // 확인 창 (v4.104.0) — 편집 모달(z-50) 위에도 뜬다 (z-80)
  const [ask, confirmEl] = useConfirm()

  // 월간 실적 시트를 읽어 프로젝트+호기+구분 줄로 묶는다.
  //   상태·비고·담당자는 현장이 관리하므로 덮어쓰지 않는다.
  async function onEdFile(e) {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    try {
      const { records, skipped, error } = parseEdMonthly(await f.arrayBuffer())
      if (error) { toastError(error); return }
      if (!records.length) { toastError('가져올 내용이 없습니다'); return }
      const now = records.filter(r => r.status !== '완료').length
      const ok = await ask({ title: `월간 실적 ${records.length}줄을 가져올까요?`,
        desc: '이미 있는 줄은 납기만 갱신하고 상태 · 비고 · 담당자는 그대로 둡니다.',
        items: [`진행 ${now} · 완료 ${records.length - now}`, `호기가 없는 ${skipped}줄(단품·ETC)은 뺍니다`],
        okText: '가져오기' })
      if (!ok) return
      importMut.mutate({ records, edMode: true })
    } catch (err) { toastError('파일을 읽지 못했습니다: ' + err.message) }
  }
  const qc = useQueryClient()
  // 주요 관리 / Sub Assy 구분 — 모델별에서 바꾼다 (v4.73.0)
  const { ver: mainVer, missing: mainMissing } = useMainPns()
  const mainMut = useMutation({
    mutationFn: ({ pn, toMain }) => saveMainPn(pn, toMain),
    onSuccess: (_, { pn, toMain }) => {
      qc.invalidateQueries({ queryKey: ['mainPns'] })
      qc.invalidateQueries({ queryKey: ['qrDemoRows'] })
      toastSuccess(`${pn} → ${toMain ? '⭐ 주요 관리' : 'Sub Assy'}`)
    },
    onError: (e) => toastError('구분 저장 실패: ' + e.message),
  })
  async function toggleMain(m) {
    if (isED && !(isPurchasing(me) || me?.role === 'admin')) { toastError('Edwards 생산관리는 구매자재 · 관리자만 고칠 수 있습니다 (조회 · 출력만)'); return }
    if (mainMissing) { toastError('먼저 SQL(생산관리_주요품번_설정_261019.sql)을 실행해 주세요'); return }
    const toMain = !m.main
    if (!(await ask(toMain
      ? { title: `${m.rawPn} 을 ⭐ 주요 관리로 옮길까요?`, desc: '가공물 · 하네스 · 전장 일정 체크와 하네스 우선순위 · 생산 전광판에 들어갑니다.', items: [`${m.rawPn} · ${m.name || ''} · 호기 ${m.total}대`], okText: '⭐ 주요 관리로' }
      : { title: `${m.rawPn} 을 Sub Assy 로 옮길까요?`, desc: '일정 체크 · 하네스 우선순위 · 생산 전광판에서 빠지고 진행상태만 봅니다.', items: [`${m.rawPn} · ${m.name || ''} · 호기 ${m.total}대`], okText: 'Sub Assy 로' }))) return
    mainMut.mutate({ pn: m.rawPn, toMain })
  }
  // production.vm 칸이 있는가 (SQL pm_vm_production_261007 실행 여부) — 없으면 자재 칸 · VM 진행 묶음을 숨긴다
  const { data: vmReady = false } = useQuery({
    queryKey: ['vmReady'], enabled: isVM, staleTime: 300000,
    queryFn: async () => { const { error } = await supabase.from('production').select('vm').limit(1); return !error },
  })
  const vmCols = isVM && vmReady
  const [search, setSearch] = useState('')
  // 목록이 커지면 한 글자마다 재계산되어 입력이 멈춘다
  const dq = useDebounced(search, 250)
  const [showDone, setShowDone] = useState(false)
  // 자재 상황판의 「불출순 부족」 바로가기(?view=need)로 들어오면 소요량 매칭부터
  const [view, setView] = useState(() => {
    try { return isED && ED_NEED_VIEW && new URLSearchParams(window.location.search).get('view') === 'need' ? 'need' : 'list' } catch { return 'list' }
  }) // list | model | kanban | load | need
  const [mainTab, setMainTab] = useState('main') // main=주요 관리 | sub
  const [edit, setEdit] = useState(null)   // 편집 중인 레코드 or null
  const [sel, setSel] = useState(new Set()) // 일괄수정 선택
  // 행을 눌러 고르고 끌어서 여러 줄을 한 번에.
  //   훅은 {id:true} 객체를 다루므로 Set 과 오가도록 감싼다.
  const rowSel = useRowSelect(useCallback(fn => {
    setSel(prev => {
      const obj = {}
      prev.forEach(k => { obj[k] = true })
      const next = typeof fn === 'function' ? fn(obj) : fn
      const s2 = new Set()
      Object.entries(next).forEach(([k, v]) => { if (v) s2.add(k) })
      return s2
    })
  }, []))
  const [bulkField, setBulkField] = useState('arrival_date')
  const [bulkDate, setBulkDate] = useState('')
  const [bulkDateErr, setBulkDateErr] = useState(false)   // 「일괄 적용」을 날짜 없이 눌렀을 때 그 칸 아래에 (v4.104.0)
  const [bulkStatus, setBulkStatus] = useState('')   // 체크한 호기의 진행 상태를 한 번에 (2026-10-02)
  // 작업지시서 인쇄 — 고른 호기를 QR 작업지시서로 (components/WorkOrderPrint.jsx, QR 공정 데모와 같은 양식)
  const [woRows, setWoRows] = useState(null)
  const printWo = () => {
    const list = (rows || []).filter((r) => sel.has(r.id))
    if (!list.length) { toastError('작업지시서를 뽑을 호기를 고르세요'); return }
    setWoRows(list.map((r) => ({ ...r, _po: r.po_number || '', _elec: calcElec(r) })))
  }

  // 품목별 기초 공수 MD (items.md_days)
  //   예전엔 AX-11… 품목만 읽고 AX- 로만 저장해 Edwards · VM · CSK 는 전부 1 MD 였다 (v4.57.0)
  //   → 이 화면 호기들의 품번마다 [고객사 접두+품번, 품번] 후보로 찾는다
  const mdPns = useMemo(() => [...new Set((rows || []).map(r => String(r.pn || '').trim()).filter(Boolean))].sort(), [rows])
  const { data: mdData } = useQuery({
    queryKey: ['pdboxMd', csCode, mdPns.join('|')],
    enabled: mdPns.length > 0,
    queryFn: async () => {
      const cand = Object.fromEntries(mdPns.map(pn => [pn, codeCandidates(pn, csCode)]))
      const all = [...new Set(Object.values(cand).flat())]
      const found = {}
      for (let i = 0; i < all.length; i += 300) {
        const { data, error } = await supabase.from('items').select('std_code,md_days').in('std_code', all.slice(i, i + 300))
        if (error) throw error
        ;(data || []).forEach(x => { found[x.std_code] = x })
      }
      const md = {}, code = {}
      mdPns.forEach(pn => { const hit = cand[pn].find(c => found[c]); if (hit) { code[pn] = hit; md[pn] = found[hit].md_days } })
      return { md, code }
    },
  })
  const [listRef, listH] = useFillHeight(view === 'list' && !isLoading, 380)   // 리스트가 화면 아래를 채우게 (v4.64.0)
  const mdMap = mdData?.md || {}
  const mdSaveMut = useMutation({
    mutationFn: async ({ pn, val }) => {
      const code = mdData?.code?.[pn]
      if (!code) throw new Error(`${pn} 품목(기준코드)이 없어 MD 를 저장할 수 없습니다 — 기준코드 DB 에 먼저 등록하세요`)
      const { error } = await supabase.from('items').update({ md_days: val === '' ? null : Number(val) }).eq('std_code', code)
      if (error) throw error
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['pdboxMd'] }); toastSuccess('MD 저장됨') },
    onError: (e) => toastError('MD 저장 오류: ' + e.message),
  })

  // ── 검수 · 상태 자동 (v4.116.0) ─────────────────────────────
  //   VM 은 박스마다, CSK 는 호기마다 검수(합격 / 불합격) — pm_prod_qc 에 쌓음 (lib/prodAuto.js)
  //   자재불출 끝 → 제작대기 · 제작완료 → 품질검수 · 품질 완료 → 납품대기 (AXCELIS · VM · CSK, 앞으로만 · 자동으로 바꾼 것만 되돌림)
  const csU = String(csCode || '').toUpperCase()
  const me = useMe()
  const qcIds = useMemo(() => (isVM || isCSK ? (rows || []).map((r) => r.id) : []), [rows, isVM, isCSK])
  const { data: qcData } = useQuery({
    queryKey: ['prodQc', csU, qcIds.length],
    enabled: isVM || isCSK,
    staleTime: 60 * 1000,
    queryFn: () => fetchProdQc(qcIds),
  })
  const qcSetup = !!qcData?.setup
  const { latest: qcLatest, hist: qcHist } = useMemo(() => qcIndex(qcData?.rows), [qcData])
  async function runAuto(row, latest = qcLatest) {
    if (!AUTO_CUST.includes(csU)) return
    try {
      const msg = await applyAutoStatus(row, csU, latest, me?.name)
      if (msg) { toast('🔄 ' + msg); qc.invalidateQueries({ queryKey: ['production', csCode] }) }
    } catch (e) { toastError('상태 자동 변경 실패: ' + e.message) }
  }
  async function saveQc(r, part, result, memo) {
    try {
      const { data, error } = await supabase.from('pm_prod_qc')
        .insert({ production_id: r.id, part, result, memo: memo || null, by_name: me?.name || null }).select().single()
      if (error) throw error
      const latest = new Map(qcLatest); latest.set(qcKey(r.id, part), data)
      qc.setQueryData(['prodQc', csU, qcIds.length], (old) => old ? { ...old, rows: [...(old.rows || []), data] } : old)
      toastSuccess(`${r.hogi || ''}${part !== 'all' ? ' · ' + part.toUpperCase() : ''} 검수 ${result === '취소' ? '지움' : result}`)
      const r0 = (qc.getQueryData(['production', csCode]) || rows || []).find((x) => x.id === r.id) || r
      await runAuto(r0, latest)
      return true
    } catch (e) {
      toastError(/pm_prod_qc/.test(e.message || '') ? '검수 기록 표가 아직 없습니다 — 생산관리_검수_반영_261029.sql 을 먼저 실행하세요' : '검수 저장 실패: ' + e.message)
      return false
    }
  }

  // 완료상태 토글 (모달과 분리 — 완료 보존 버그 방지)
  const toggleMut = useMutation({
    mutationFn: async ({ id, field, value }) => {
      const { error } = await supabase.from('production').update({ [field]: value, updated_at: new Date().toISOString() }).eq('id', id)
      if (error) throw error
      // 자재불출 · 제작완료 · 품질 체크 → 상태 자동 (v4.116.0 · AXCELIS · VM · CSK)
      if (AUTO_FIELDS.includes(field)) {
        const r0 = (qc.getQueryData(['production', csCode]) || rows || []).find((x) => x.id === id)
        if (r0) await runAuto({ ...r0, [field]: value })
      }
    },
    onSuccess: (_, v) => {
      qc.invalidateQueries(['production', csCode])
      if (v?.field === 'part_issue') qc.invalidateQueries({ queryKey: ['lineProdMap'] })   // 수주대장 「📦 불출 ✔」도 바로 (v4.151.0)
    },
    onError: (e) => toastError('변경 오류: ' + e.message),
  })

  // VM 자재 칸 (2026-10-08) — 여섯 칸을 연달아 바꿔도 앞에서 바꾼 칸이 되돌아가지 않게
  //   · 바꾸는 즉시 화면 캐시에 반영하고, 다음 칸은 그 캐시 값 위에 합친다 (같은 순간에 여러 번 바꿔도)
  //   · 저장은 한 줄로 세워 차례대로 (scope) — 늦게 도착한 앞 저장이 뒤 저장을 덮지 않는다
  //   · 다 끝난 뒤에 한 번만 다시 불러온다
  const vmMut = useMutation({
    mutationKey: ['vmMat'],
    scope: { id: 'vmMat' },
    mutationFn: async ({ id, vm }) => {
      const { error } = await supabase.from('production').update({ vm, updated_at: new Date().toISOString() }).eq('id', id)
      if (error) throw error
    },
    onError: (e) => { toastError('자재 상태 저장 오류: ' + e.message); qc.invalidateQueries({ queryKey: ['production', csCode] }) },
    onSettled: () => { if (qc.isMutating({ mutationKey: ['vmMat'] }) <= 1) qc.invalidateQueries({ queryKey: ['production', csCode] }) },
  })
  const setVmMat = (r, k, v) => {
    const key = ['production', csCode]
    qc.cancelQueries({ queryKey: key })   // 다시 불러오던 옛 값이 방금 바꾼 값을 덮지 않게
    const cur = (qc.getQueryData(key) || []).find((x) => x.id === r.id)?.vm ?? r.vm ?? {}
    const vm = { ...cur, [k]: v || null }
    qc.setQueryData(key, (old) => Array.isArray(old) ? old.map((x) => (x.id === r.id ? { ...x, vm } : x)) : old)
    vmMut.mutate({ id: r.id, vm })
    runAuto({ ...r, vm })   // 대상 박스 자재가 모두 「완료」면 → 제작대기 (v4.116.0)
  }

  // ── Edwards: 포캐스트 반영 · 불출 기준 · 미불출 ─────────────────────
  //   작업자가 따로 쓰던 「Forecast 자재 준비 현황」을 옮긴 것 (lib/edForecast.js)
  const edFcRef = useRef(null)
  // v4.296.0 (요청서 5번) — 파트 칩 여러 개 · 기간. 칩 · 발주서는 이 브라우저에 기억 (기간 · 요약 칸은 기억 안 함)
  const edMem = useRef(undefined)
  if (edMem.current === undefined) edMem.current = loadFilterMem()   // 처음 한 번만 읽음
  const edTouched = useRef(false)
  const [edF, setEdFRaw] = useState(() => ({ kinds: edMem.current?.kinds || [], po: edMem.current?.po || 'all', period: 'all', quick: null }))
  const setEdF = useCallback((fn) => { edTouched.current = true; setEdFRaw(fn) }, [])
  useEffect(() => { if (isED && edTouched.current) saveFilterMem(edF) }, [isED, edF.kinds, edF.po])   // eslint-disable-line react-hooks/exhaustive-deps
  const [showRules, setShowRules] = useState(false)
  const [missRow, setMissRow] = useState(null)
  const [bulkMiss, setBulkMiss] = useState(false)   // 미불출 일괄 입력 · 해제 창 (v4.137.0)
  const [fcUnknown, setFcUnknown] = useState([])
  const { data: edRulesData } = useQuery({
    queryKey: ['edFcRules'], queryFn: () => loadRules(supabase), enabled: isED, staleTime: 60000,
  })
  const edRules = useMemo(() => edRulesData || mergeRules(null), [edRulesData])
  // Edwards BOM 프로젝트 — 소요량 매칭 · 불출 기준(BOM 연결)에서 쓴다
  const { data: edProj } = useQuery({ queryKey: ['edNeedProjects'], queryFn: fetchEdProjects, enabled: isED && ED_NEED_VIEW, staleTime: 300000 })
  // 수주대장 발주 묶음 (v4.118.0) — 프로젝트 · 호기 · 파트별 발주서 · 줄 · 금액. SQL 전이면 setup:false
  const { data: edOrd } = useQuery({ queryKey: ['edOrderGroups'], queryFn: () => fetchEdOrderGroups(supabase), enabled: isED, staleTime: 120000 })
  const edOrderIdx = useMemo(() => orderIndex(edOrd?.groups), [edOrd])
  // 수주대장 납품 상태 (v4.295.0 · 요청서 2번) — 줄마다 납품 끝 / 걸린 줄. SQL 전이면 setup:false (표시 없음)
  const { data: edDlv } = useQuery({ queryKey: ['edDelivery'], queryFn: () => fetchEdDelivery(supabase), enabled: isED, staleTime: 120000 })
  // 줄마다 걸린 PO 목록 (v4.297.0 · 후속 요청 2-3) — 「발주 n건」을 누를 때만 받는다. SQL 전이면 setup:false
  const [posFor, setPosFor] = useState(null)         // { title, rows }
  const { data: edPoList, error: edPoListErr } = useQuery({ queryKey: ['edPoList'], queryFn: () => fetchEdPoList(supabase), enabled: isED && !!posFor, staleTime: 120000 })
  // 메인 ASSY 없는 줄 숨김 (v4.297.0 · 12/4 회신) — 진행 중인데 메인 ASSY 발주에 안 걸린 줄(협력사 줄 빼고)은 목록에서 뺀다
  const [showNoMain, setShowNoMain] = useState(false)
  // 메인 ASSY 대응표 (v4.294.0 · 요청서 1번) — pm_settings ed_main_assy + 대응표 품번인 수주대장 줄의 「PROJECT 이름 #호기」
  const [showMain, setShowMain] = useState(false)
  const canMain = isPurchasing(me) || me?.role === 'admin'
  const { data: edMain, error: edMainErr } = useQuery({ queryKey: ['edMainAssy'], queryFn: () => loadMainAssy(supabase), enabled: isED, staleTime: 300000 })
    // 열쇠는 품번만 — 표시 이름만 바꿨을 때 수주대장 줄을 다시 받지 않게
  const { data: edMainLines, error: edMainLinesErr } = useQuery({ queryKey: ['edMainAssyLines', (edMain?.list || []).map(x => x.code).join(',')], queryFn: () => fetchMainAssyLines(supabase, edMain.list),
    enabled: isED && !!edMain?.list?.length, staleTime: 300000 })
  const edMainOf = useMemo(() => (edMain?.list?.length && edMainLines ? mainAssyIndex(edMain.list, edMainLines) : null), [edMain, edMainLines])
  const edMainMut = useMutation({
    mutationFn: (list) => saveMainAssy(supabase, list, me?.name),
    onSuccess: () => {
      // 파트 = 메인 ASSY (v4.297.0) — 묶음 · 납품 · PO 목록도 대응표를 따라가므로 같이 새로 받음
      for (const k of ['edMainAssy', 'edOrderGroups', 'edDelivery', 'edPoList']) qc.invalidateQueries({ queryKey: [k] })
      setShowMain(false); toastSuccess('메인 ASSY 대응표를 저장했습니다')
    },
    onError: (e) => toastError('메인 ASSY 대응표 저장 오류: ' + e.message),
  })
  // ── 현장작업일 · 현장용 보기 · 권한 (v4.296.0 · 요청서 3 · 5 · 6번) ──
  //   권한: 납기 = 아무도 · 영업 = 현장작업일만 · 구매자재 · 관리자 = 납기 외 전부 · 그 밖(제조 · 품질 …) = 조회 · 출력만
  const canProd = !isED || canEdProd(me)
  const canSite = isED && canEdSite(me)
  const edRo = () => { if (isED && !canProd) { toastError('Edwards 생산관리는 구매자재 · 관리자만 고칠 수 있습니다 (조회 · 출력만)'); return true } return false }
  const { data: edSite, error: edSiteErr } = useQuery({ queryKey: ['edSite'], queryFn: () => fetchSiteWork(supabase), enabled: isED, staleTime: 120000 })
  const [siteFor, setSiteFor] = useState(null)       // { pn, hogi }
  const siteMut = useMutation({
    mutationFn: (v) => saveSiteWork(supabase, { pn: siteFor.pn, hogi: siteFor.hogi, ...v }),
    onSuccess: (v) => { qc.invalidateQueries({ queryKey: ['edSite'] }); setSiteFor(null); toastSuccess(v.start || v.end ? '현장작업일을 저장했습니다' : '현장작업일을 비웠습니다') },
    onError: (e) => toastError('현장작업일 저장 오류: ' + e.message),
  })
  const { data: edViews, error: edViewsErr } = useQuery({ queryKey: ['edViews'], queryFn: () => loadViews(supabase), enabled: isED, staleTime: 300000 })
  // 처음 열 때 ⭐ 기본 보기 — 이 브라우저에 고른 칩이 없을 때만 (한 번)
  const edDefDone = useRef(false)
  useEffect(() => {
    if (!isED || edDefDone.current || !edViews) return
    edDefDone.current = true
    const v = edViews.def && edViews.list.find(x => x.name === edViews.def)
    if (v && !edMem.current && !edTouched.current) setEdFRaw(s => ({ ...s, kinds: [...v.kinds], po: v.po }))
  }, [isED, edViews])
  const [viewsEdit, setViewsEdit] = useState(null)   // { add } — add = 지금 조건 (새로 저장) 또는 null (정리)
  const viewsMut = useMutation({
    mutationFn: (v) => saveViews(supabase, v, me?.name),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['edViews'] }); setViewsEdit(null); toastSuccess('현장용 보기를 저장했습니다') },
    onError: (e) => toastError('현장용 보기 저장 오류: ' + e.message),
  })
  const [edPrint, setEdPrint] = useState(null)       // { rows, cond }
  const edImportMut = useMutation({
    // 협력사(남일 · 두웰 …) 발주도 같이 맞춘다 (v4.134.0)
    mutationFn: async ({ plan, pplan }) => {
      const n = plan?.ins?.length ? await applyEdImport(supabase, plan, me?.name) : 0
      const d = plan?.due?.length ? await applyEdDue(supabase, plan, me?.name) : 0   // 납기 맞추기 (v4.143.0)
      const p = pplan ? await applyEdPartner(supabase, pplan, me?.name) : { created: 0, updated: 0 }
      // 다 납품된 줄 완료 (v4.295.0) — 실패해도 앞에서 만든 줄 · 납기는 그대로라 화면은 새로 고친다
      let k = null
      try { k = plan?.done?.length || plan?.reopen?.length ? await markEdDone(supabase, me?.name) : null } catch (e) { toastError('납품 완료 표시 실패 — 다음 자동 불러오기(07:00 · 13:00)에 다시 맞춥니다: ' + e.message) }
      return { n, d, p, k }
    },
    onSuccess: ({ n, d, p, k }) => {
      toastSuccess(`수주대장에서 생산관리 ${n + p.created}줄을 만들었습니다${p.created ? ` (협력사 ${p.created}줄)` : ''}${d ? ` · 납기 ${d}줄 맞춤` : ''}${p.updated ? ` · 협력사 ${p.updated}줄 고침` : ''}${k?.done ? ` · 납품 완료 ${k.done}줄` : ''}${k?.reopened ? ` · 완료 취소 ${k.reopened}줄` : ''}`)
      qc.invalidateQueries({ queryKey: ['production'] })
      qc.invalidateQueries({ queryKey: ['edOrderGroups'] })
      qc.invalidateQueries({ queryKey: ['edDelivery'] }); qc.invalidateQueries({ queryKey: ['edPoList'] })
    },
    onError: (e) => toastError('수주대장 불러오기 오류: ' + e.message),
  })
  async function onEdImport() {
    const res = await fetchEdOrderGroups(supabase)        // 지금 수주대장 기준으로 다시 받는다
    if (!res.setup) { toastError('Edwards생산_수주불러오기_반영_261029.sql 을 먼저 실행해 주세요'); return }
    const plan = planEdImport(res.groups, rows)
    // 수주대장 납품이 다 끝난 진행 중 줄 → 완료 · 자동 완료 뒤 새 발주가 생긴 줄 → 되돌림 (v4.295.0 · 요청서 2번)
    const dl = await fetchEdDelivery(supabase).catch(() => null)
    if (dl?.setup) {
      const autoDone = (r) => { const c = (Array.isArray(r.changes) ? r.changes : []).filter(x => x && (x.type === '완료' || x.type === '완료취소')).pop(); return c?.auto === 'ed_dlv' }
      plan.done = rows.filter(r => r.status !== '완료' && !autoDone(r) && dlvState(dl.map.get(String(r.id))) === 'done')   // 자동 완료 뒤 사람이 되돌린 줄은 그대로 (SQL 과 같은 기준)
      plan.reopen = rows.filter(r => r.status === '완료' && autoDone(r) && ['part', 'none'].includes(dlvState(dl.map.get(String(r.id)))))
    }
    // 협력사(남일 · SNG …) 발주 — v4.308.4 부터 「발주 한 줄 = 한 줄」을 만들지 않는다.
    //   메인 ASSY 가 든 기타 고객사 PO 는 위 묶음(pm_ed_order_groups)에 고객사 이름과 함께 들어온다 (황주현 12/8 요청 1)
    const pplan = { ins: [], upd: [], same: [] }
    const pN = pplan.ins.length + pplan.upd.length
    if (!plan.ins.length && !plan.due.length && !pN && !plan.done?.length && !plan.reopen?.length) {
      toastSuccess(`새로 만들 줄이 없습니다 — 이미 있음 ${plan.exist.length + pplan.same.length}줄${plan.noHogi.lines ? ` · 호기 번호 없는 발주 ${plan.noHogi.lines}줄` : ''}`)
      return
    }
    const ok = await ask({
      title: `수주대장 발주로 생산관리 ${plan.ins.length + pplan.ins.length}줄을 만들까요?${plan.due.length ? ` (납기 ${plan.due.length}줄 맞춤)` : ''}${plan.done?.length ? ` (납품 완료 ${plan.done.length}줄 → 완료)` : ''}${pplan.upd.length ? ` (협력사 ${pplan.upd.length}줄 고침)` : ''}`,
      desc: '발주서 메모의 「PROJECT 이름 #호기」 · 파트별로 만듭니다 (상태 PO접수 · 발주서 접수 ✔ · 납품요청일 = 가장 빠른 발주 납기). 이미 있는 줄은 납품요청일(= 납기)을 수주대장 납기에 맞추고, 수주대장 납품이 다 끝난 줄은 「완료」로 바꿉니다 (그 뒤 새 발주가 생기면 되돌림). 불출 · 비고는 그대로 둡니다. 메모에 파트가 없는 발주는 같은 PO · 같은 품번의 예전 파트로 정했습니다 (만든 뒤 편집에서 바꿀 수 있음).\n협력사(남일 · 두웰 …) 발주는 AXCELIS 3rd party 처럼 발주 한 줄 = 한 줄(호기 칸 「수량EA」)로 만들고, 납기 · 수량이 바뀌면 고치고, 납품이 끝나면 완료로 바꿉니다.',
      items: [...planEdText(plan), ...(plan.done || []).map(r => { const x = dl.map.get(String(r.id)); return `✔ ${r.pn} ${r.hogi || ''} · ${r.part || '미분류'} — 수주대장 납품 ${x.n_done}/${x.n_lines} 끝 → 완료` }),
        ...(plan.reopen || []).map(r => `↩ ${r.pn} ${r.hogi || ''} · ${r.part || '미분류'} — 자동 완료 뒤 납품 안 된 발주가 생김 → 이전 상태로`), ...planEdPartnerText(pplan)],
      okText: '불러오기 실행' })
    if (!ok) return
    edImportMut.mutate({ plan, pplan })
  }
  // 소요량 매칭 — 리스트 하네스 · 전장 칸에도 BOM 별 부족을 띄운다
  const edNeed = useEdNeed(rows, edRules, isED && ED_NEED_VIEW)
  const [needFocus, setNeedFocus] = useState(null)
  const edBomGroups = useMemo(() => {
    const seen = new Map()
    for (const r of rows) {
      if (r.status === '완료') continue
      const kind = ruleKindOf(r); if (!kind) continue
      const group = bomGroupOf(r)
      seen.set(kind + '|' + group, { kind, group })
    }
    const core = (k) => (KINDS.includes(k) ? 0 : 1)
    return [...seen.values()].sort((a, b) => core(a.kind) - core(b.kind) || (a.kind + a.group).localeCompare(b.kind + b.group))
  }, [rows])
  const rulesMut = useMutation({
    mutationFn: async (value) => {
      const { error } = await supabase.from('pm_settings')
        .upsert({ key: 'ed_fc_rules', value, updated_at: new Date().toISOString() })
      if (error) throw error
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['edFcRules'] }); setShowRules(false); toastSuccess('불출 기준을 저장했습니다') },
    onError: (e) => toastError('불출 기준 저장 오류: ' + e.message),
  })
  const fcMut = useMutation({
    mutationFn: (plan) => applyFcPlan(supabase, plan),
    onSuccess: (r) => {
      toastSuccess(`포캐스트 반영 — 갱신 ${r.updated ?? 0}줄 · 새 줄 ${r.inserted ?? 0}줄${r.gone ? ` · 빠짐 표시 ${r.gone}줄` : ''}`)
      qc.invalidateQueries({ queryKey: ['production'] })   // 생산 대시보드(['production'])도 같이
    },
    onError: (e) => toastError('포캐스트 반영 오류: ' + e.message),
  })
  // ── CSK ← 수주대장 (v4.121.0) — 관리번호 있는 수주 줄로 새 줄 · 있는 줄은 발주 번호 · Plnd · Prod 만 맞춤 ──
  const cskImportMut = useMutation({
    mutationFn: (plan) => applyCskImport(supabase, plan, me?.name),
    onSuccess: (r) => {
      toastSuccess(`수주대장 불러오기 — 새 줄 ${r.inserted} · 발주 번호 맞춤 ${r.updated}`)
      qc.invalidateQueries({ queryKey: ['production'] })
    },
    onError: (e) => toastError('수주대장 불러오기 오류: ' + e.message),
  })
  async function onCskImport() {
    const res = await fetchCskOrderUnits(supabase)        // 지금 수주대장 기준으로 받는다
    if (!res.setup) { toastError('CSK생산_수주불러오기_반영_261030.sql 을 먼저 실행해 주세요'); return }
    const plan = planCskImport(res.units, rows)
    if (!plan.ins.length && !plan.upd.length) {
      toastSuccess(`새로 만들 줄이 없습니다 — 수주대장 진행 중 ${plan.same.length}대 모두 있음`)
      return
    }
    const ok = await ask({
      title: `수주대장의 CSK 발주로 생산관리 ${plan.ins.length ? `새 줄 ${plan.ins.length}` : ''}${plan.ins.length && plan.upd.length ? ' · ' : ''}${plan.upd.length ? `발주 번호 맞춤 ${plan.upd.length}` : ''} — 진행할까요?`,
      desc: '수주 줄 비고의 관리번호 하나 = 생산관리 한 줄 (상태 PO접수 · 납품 예정일 = 수주 납기). 이미 있는 줄은 발주 번호 · Plnd · Prod 번호만 수주대장 값으로 맞추고 상태 · 날짜 · 불출 · 메모는 그대로 둡니다. 수주대장에 없는 Option · 자재 반출일 · 비고1 은 새 줄에서 비어 있습니다.',
      items: planCskText(plan),
      okText: '불러오기 실행' })
    if (!ok) return
    cskImportMut.mutate(plan)
  }
  // ── CSK 생산 일정표 올리기 ──
  const cskRef = useRef(null)
  const cskMut = useMutation({
    mutationFn: (plan) => applyCsk(supabase, plan),
    onSuccess: (r) => {
      toastSuccess(`CSK 일정표 반영 — 새 줄 ${r.inserted ?? 0} · 갱신 ${r.updated ?? 0}${r.gone ? ` · 빠짐 표시 ${r.gone}` : ''}`)
      qc.invalidateQueries({ queryKey: ['production'] })   // 생산 대시보드(['production'])도 같이
    },
    onError: (e) => toastError('일정표 반영 오류: ' + e.message),
  })
  async function onCskFile(e) {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    try {
      const wb = XLSX.read(await f.arrayBuffer(), { type: 'array', cellDates: true })
      const p = parseCskSchedule(XLSX, wb)
      if (p.error) { toastError(p.error); return }
      if (!p.rows.length) { toastError(`[${p.sheet}] 시트에 관리번호가 있는 줄이 없습니다`); return }
      const plan = planCsk(p.rows, rows, p.fileDate)
      if (!plan.ins.length && !plan.upd.length && !plan.goneIds.length) {
        toastSuccess(`일정표 ${p.rows.length}줄 — 바뀐 것이 없습니다`); return
      }
      const ok = await ask({
        title: `CSK 생산 일정표${p.fileDate ? ` (${p.fileDate} 기준)` : ''} ${p.rows.length}줄을 생산관리에 반영할까요?`,
        desc: `[${p.sheet}] 시트 · 상태 · 메모 · 담당자 등 포털에서 넣은 값은 그대로 둡니다.`,
        items: [...toLines(planText(plan)),
          ...(p.skipped?.length ? [`건너뛴 줄 ${p.skipped.length}: ${p.skipped.slice(0, 3).join(' / ')}`] : []),
          ...(p.missing?.length ? [`파일에 없는 칸: ${p.missing.join(' · ')}`] : [])],
        okText: '반영' })
      if (!ok) return
      cskMut.mutate(plan)
    } catch (err) { toastError('일정표 파일을 읽지 못했습니다: ' + err.message) }
  }
  // ── VM 노션 PROJECT 올리기 (v4.60.0) — 노션에서 내보낸 HTML · CSV 에서 생산관리에 없는 프로젝트만 새 줄로 ──
  const vmRef = useRef(null)
  const vmNotionMut = useMutation({
    mutationFn: ({ plan, dates }) => applyVm(supabase, plan, { dates, vmReady: !!vmReady }),
    onSuccess: (r) => {
      toastSuccess(`노션 PROJECT 반영 — 새 프로젝트 ${r.inserted}건${r.dated ? ` · 납품일 맞춤 ${r.dated}건` : ''}`)
      qc.invalidateQueries({ queryKey: ['production'] })
    },
    onError: (e) => toastError('노션 PROJECT 반영 오류: ' + e.message),
  })
  async function onVmFile(e) {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    try {
      const text = await f.text()
      const isHtml = /\.html?$/i.test(f.name) || /^\s*<(!doctype|html)/i.test(text)
      const p = isHtml ? parseVmHtml(text) : parseVmCsv(XLSX, text)
      if (p.error) { toastError(p.error); return }
      if (!p.rows.length) { toastError('파일에 프로젝트 줄이 없습니다'); return }
      const plan = planVm(p.rows, rows)
      if (!plan.ins.length && !plan.dateDiff.length) { toastSuccess(`노션 PROJECT ${p.rows.length}건 — 새로 넣을 프로젝트가 없습니다 (모두 등록됨)`); return }
      if (plan.ins.length && !(await ask({ title: `새 프로젝트 ${plan.ins.length}건을 생산관리 VM 에 넣을까요?`,
        desc: `노션 PROJECT ${p.rows.length}건을 읽었습니다. 구분 → 품번 · 구성 → PD명 · 프로젝트 → 호기 · 납품일자 · 상태 · ESC~ETC 자재 칸 · 노션 링크로 들어갑니다.`,
        items: toLines(planVmText(plan)), okText: `${plan.ins.length}건 넣기` }))) return
      let dates = false
      if (plan.dateDiff.length) {
        // 두 갈래 — 「맞추기」 = 납품일도 노션 날짜로 · 「그대로」 = 납품일은 두고 새 프로젝트만 · Esc · 바깥 누름 = 아무것도 안 함
        const d = await ask({ title: `납품일이 노션과 다른 프로젝트 ${plan.dateDiff.length}건 — 노션 날짜로 맞출까요?`,
          desc: '맞추면 생산관리 변경 이력에 남습니다. 「그대로」를 누르면 납품일은 두고' + (plan.ins.length ? ' 새 프로젝트만 넣습니다.' : ' 아무것도 바꾸지 않습니다.'),
          items: plan.dateDiff.slice(0, 15).map(x => `${x.hogi} · 포털 ${x.from || '미정'} → 노션 ${x.to}`), more: Math.max(0, plan.dateDiff.length - 15),
          okText: '노션 날짜로 맞추기', cancelText: '납품일은 그대로' })
        if (d === null) return
        dates = d === true
        if (!plan.ins.length && !dates) return
      }
      vmNotionMut.mutate({ plan, dates })
    } catch (err) { toastError('노션 파일을 읽지 못했습니다: ' + err.message) }
  }
  async function onEdFcFile(e) {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    try {
      if (rows.length && !('fc_tag' in rows[0])) { toastError('SQL pm_ed_forecast_260930 을 먼저 실행하세요'); return }
      const { rows: fcRows, error, updated } = parseEdForecastDetail(await f.arrayBuffer())
      if (error) { toastError(error); return }
      if (!fcRows.length) { toastError('포캐스트에 System Tag 줄이 없습니다'); return }
      const plan = planFcApply(fcRows, rows, edRules)
      setFcUnknown([...new Set(plan.unknown.map(u => u.item).filter(Boolean))])
      if (!plan.upd.length && !plan.ins.length && !plan.goneIds.length) {
        toastSuccess(`포캐스트 ${fcRows.length}대 — 바뀐 것이 없습니다`); return
      }
      const ok = await ask({ title: `포캐스트${updated ? ` (${updated} 기준)` : ''} ${fcRows.length}대를 생산관리에 반영할까요?`,
        desc: '확정 납기 · 발주서 체크 · 불출 · 미불출 · 비고 · 담당자 · 상태는 그대로 둡니다.',
        items: toLines(planSummary(plan)), okText: '반영' })
      if (!ok) return
      fcMut.mutate(plan)
    } catch (err) { toastError('포캐스트 파일을 읽지 못했습니다: ' + err.message) }
  }
  const setField = (id, field, value) => { if (edRo()) return; toggleMut.mutate({ id, field, value }) }

  // 선택 항목 일괄 날짜수정
  const bulkMut = useMutation({
    mutationFn: async ({ ids, field, value }) => {
      const { error } = await supabase.from('production')
        .update({ [field]: value, updated_at: new Date().toISOString() })
        .in('id', ids)
      if (error) throw error
      return ids.length
    },
    onSuccess: (n) => { toastSuccess(`일괄 수정 완료 — ${n}건`); setSel(new Set()); setBulkDate(''); qc.invalidateQueries(['production', csCode]) },
    onError: (e) => toastError('일괄 수정 오류: ' + e.message),
  })

  // 미불출 자재 한 줄 수정
  const setMP = (i, patch) => setEdit(s => ({
    ...s,
    missing_parts: (s.missing_parts || []).map((m, k) => k === i ? { ...m, ...patch } : m),
  }))

  // 품번을 넣으면 품명·제조사를 채워준다.
  // AX- 접두가 없어도 찾도록 양쪽을 확인한다.
  async function lookupPart(i, pn) {
    const v = String(pn || '').trim()
    if (!v) return
    // 고객사 접두로 찾는다 — 예전엔 VM · CSK 도 AX- 로 찾았다 (v4.57.0)
    const codes = codeCandidates(v, csCode)
    const { data } = await supabase.from('items')
      .select('std_code,name,manufacturer,manufacturer_code')
      .in('std_code', codes)
    const it = codes.map(c => (data || []).find(x => x.std_code === c)).find(Boolean)
    if (!it) return
    setMP(i, {
      pn: stripPrefix(it.std_code),
      name: it.name || '',
      maker: it.manufacturer || '',
      makerPn: it.manufacturer_code || '',
    })
  }

  // 편집 창을 연 시점의 줄 — 저장할 때 바뀐 칸만 고르려고 둔다 (2026-10-08)
  //   예전에는 줄 전체를 저장해서, 창을 연 사이 출고가 기록한 미불출 · PO 연동의 납기변경 이력 · 상태가 되돌아갔다.
  const editOrig = useRef(null)
  const openEdit = (r) => { if (edRo()) return; editOrig.current = r ? { ...r } : null; setEdit(r ? { ...r } : null) }
  const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
  // 저장 (신규/편집) — 완료상태는 건드리지 않음
  const saveMut = useMutation({
    mutationFn: async (rec) => {
      const patch = stripDerived(rec)
      delete patch.id
      if (rec.id) {
        const base = stripDerived(editOrig.current?.id === rec.id ? editOrig.current : {})
        const diff = {}
        for (const k of Object.keys(patch)) {
          if (k === 'updated_at' || k === 'created_at') continue
          if (!same(patch[k], base[k])) diff[k] = patch[k]
        }
        // vm 은 칸 하나씩 — 표에서 그사이 바꾼 자재 칸을 지우지 않게 지금 값 위에 바뀐 칸만 얹는다
        if (diff.vm) {
          const now = (rows.find((x) => x.id === rec.id) || {}).vm || {}
          const ov = base.vm || {}, nv = rec.vm || {}
          const m = { ...now }
          for (const k of new Set([...Object.keys(ov), ...Object.keys(nv)])) if (!same(ov[k], nv[k])) m[k] = nv[k] ?? null
          diff.vm = m
        }
        if (!Object.keys(diff).length) return
        diff.updated_at = new Date().toISOString()
        const { error } = await supabase.from('production').update(diff).eq('id', rec.id)
        if (error) throw error
      } else {
        patch.updated_at = new Date().toISOString()
        // 빈 날짜는 null — 빈 글자('')는 PO 연동 정렬에서 맨 앞으로 끼어든다
        for (const k of ['req_date', 'machine_date', 'arrival_date', 'harness_done', 'elec_done']) if (patch[k] === '') patch[k] = null
        patch.id = 'pb' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
        patch.customer_code = csCode
        // Edwards 줄의 업체는 「Edwards」 — 비워 두면 DB 기본값 「AXCELIS」가 들어갔다 (v4.136.0)
        if (isED && !String(patch.company || '').trim()) patch.company = 'Edwards'
        patch.created_at = new Date().toISOString()
        const { error } = await supabase.from('production').insert(patch)
        if (error) throw error
      }
    },
    onSuccess: () => { setEdit(null); qc.invalidateQueries(['production', csCode]) },
    onError: (e) => toastError('저장 오류: ' + e.message),
  })

  const fileRef = useRef(null)
  // CSV 가져오기 — 품번+호기 기준 upsert (명세 6-4)
  const importMut = useMutation({
    mutationFn: async ({ records, edMode = false }) => {
      // 기존 데이터 (품번+호기 키)
      // Edwards 는 한 줄이 프로젝트+호기+구분이라 구분까지 키에 넣는다
      //   Edwards 프로젝트 이름은 '_' · 띄어쓰기 · 대소문자가 섞여 들어온다 — 정리해서 견준다
      const keyOf = (pn, hogi, part) => isED
        ? `${normProj(pn)}|${(hogi || '').trim()}|${(part || '').trim()}`
        : `${(pn || '').trim()}|${(hogi || '').trim()}`
      const existMap = {}
      for (const r of rows) existMap[keyOf(r.pn, r.hogi, r.part)] = r

      // 한 줄씩 왕복하면 164건에 164번 오간다. 모아서 한 번에 보낸다.
      const toUpdate = [], toInsert = []
      const guarded = { done: 0, po: 0 }   // 가져오기가 덮지 않고 둔 것
      for (const rec of records) {
        if (!rec.pn) continue
        const exist = existMap[keyOf(rec.pn, rec.hogi, rec.part)]
        if (exist) {
          // SCHED_FIELDS만 갱신, id/created_at/완료상태/history 보존
          const patch = { id: exist.id, updated_at: new Date().toISOString() }
          // 월간 실적으로 다시 올릴 때 담당자가 손으로 넣은 것을 지우지 않는다.
          //   상태·비고·담당자는 현장에서 관리하는 값이다.
          //   ⚠ 발주서 체크(po_received) · 미불출 자재도 사람이 넣는 값이다.
          //     예전에는 다시 올리면 발주서가 모두 체크되고 미불출이 비워졌다.
          const keep = edMode ? ['status', 'note', 'memo', 'manager', 'po_received', 'missing_parts'] : []
          // AXCELIS: 예전에 내려받은 파일을 다시 올려도 어긋나지 않게
          //   · 이미 완료된 호기는 완료로 둔다 (되돌리면 납품된 호기가 다시 PO 에 붙는다)
          //   · 고객 PO 에 붙은 호기의 납기·CCN·REV 는 PO 가 정한다 (PO 연동이 채운다)
          if (!edMode && isAx) {
            if (exist.status === '완료' && rec.status && rec.status !== '완료') { keep.push('status'); guarded.done++ }
            if (exist.po_id) { keep.push('req_date', 'ccn', 'rev'); guarded.po++ }
          }
          // 구분2·3 은 SCHED_FIELDS 에 없어 따로 넣는다
          if (edMode) {
            if (rec.part2 !== undefined) patch.part2 = rec.part2 || null
            if (rec.part3 !== undefined) patch.part3 = rec.part3 || null
          }
          for (const f of SCHED_FIELDS) {
            if (keep.includes(f)) continue
            if (f === 'missing_parts') { patch.missing_parts = rec.missing_parts || [] }
            else if (rec[f] !== undefined && rec[f] !== '') patch[f] = rec[f]
          }
          toUpdate.push(stripDerived({ ...exist, ...patch }))
        } else {
          toInsert.push({
            id: 'pb' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
            customer_code: csCode, created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
            ...(isED ? { company: 'Edwards' } : {}),   // v4.136.0 — 비우면 DB 기본값 AXCELIS
            name: rec.name, pn: rec.pn, hogi: rec.hogi, ccn: rec.ccn, rev: rec.rev,
            // Edwards 발주서 체크는 사람이 확인하면서 켠다 — 새 줄은 꺼진 채로
            status: rec.status, po_received: isED ? false : rec.po_received,
            req_date: rec.req_date || null, machine_date: rec.machine_date || null, arrival_date: rec.arrival_date || null,
            harness_issue: rec.harness_issue || null, harness_done: rec.harness_done || null,
            part_issue: rec.part_issue || null, elec_done: rec.elec_done || null,
            note: rec.note, manager: rec.manager || null, missing_parts: rec.missing_parts || [],
            part: rec.part || null, part2: rec.part2 || null, part3: rec.part3 || null, memo: rec.memo || null,
          })
        }
      }

      // 500개씩 나눠 보낸다. 한 번에 다 보내면 요청이 너무 커진다.
      const chunk = (arr, n = 500) => {
        const out = []
        for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n))
        return out
      }
      for (const part of chunk(toInsert)) {
        const { error } = await supabase.from('production').insert(part)
        if (error) throw error
      }
      for (const part of chunk(toUpdate)) {
        const { error } = await supabase.from('production').upsert(part, { onConflict: 'id' })
        if (error) throw error
      }

      const created = toInsert.length, updated = toUpdate.length
      return { created, updated, guarded }
    },
    onSuccess: (r) => {
      const g = r.guarded || {}
      const kept = [g.done ? `완료 호기 ${g.done}건은 완료 유지` : '', g.po ? `PO 연결 호기 ${g.po}건은 납기·REV 를 PO 기준으로 유지` : ''].filter(Boolean).join(' · ')
      toastSuccess(`가져오기 완료 — 신규 ${r.created}건 · 일정수정 ${r.updated}건${kept ? ` (${kept})` : ''}`)
      qc.invalidateQueries(['production', csCode])
    },
    onError: (e) => toastError('가져오기 오류: ' + e.message),
  })

  const onFile = (e) => {
    const f = e.target.files?.[0]; if (!f) return
    const reader = new FileReader()
    reader.onload = async () => {
      try {
        const records = parsePDBoxCSV(String(reader.result))
        if (!records.length) { toastError('읽을 데이터가 없습니다'); return }
        if (await ask({ title: `${records.length}개 호기를 가져올까요?`, desc: '같은 품번+호기는 일정만 갱신하고, 완료상태는 보존합니다. 없는 호기는 새로 만듭니다.',
          items: records.slice(0, 5).map(r => `${r.pn || '-'} · ${r.hogi || '-'}${r.req_date ? ` · 납품 ${r.req_date}` : ''}`), more: Math.max(0, records.length - 5), okText: '가져오기' })) importMut.mutate({ records })
      } catch (err) { toastError('CSV 파싱 오류: ' + err.message) }
    }
    reader.readAsText(f, 'utf-8')
    e.target.value = ''
  }

  // 모델별 진행 요약 (품번=모델, 완료 포함 전체 기준)
  const modelSummary = useMemo(() => {
    const g = {}
    rows.forEach(r => {
      // 3rd party 줄(「95EA」 한 줄)은 호기 1대가 아니다 — 주요 품번 집계에 섞지 않고 업체 이름을 붙여 따로 (2026-10-08)
      const tp = isTpRow(r)
      const k = tp ? `${r.pn || '?'} (${r.company})` : (r.pn || '?')
      g[k] ??= { pn: k, rawPn: r.pn || '', tp, name: r.name, main: !tp && isMainRow(r.pn || '?', csCode), total: 0, done: 0, making: 0, waiting: 0, next: null }
      g[k].total++
      if (r.status === '완료') g[k].done++
      // 제작대기는 자재만 나간 상태라 아직 만들기 전이다. 대기로 센다.
      else if (['제작중','품질검수','납품대기','현장작업'].includes(r.status)) g[k].making++
      else g[k].waiting++
      if (r.status !== '완료' && r.req_date) {
        if (!g[k].next || r.req_date < g[k].next) g[k].next = r.req_date
      }
    })
    return Object.values(g).sort((a, b) =>
      (b.main - a.main) || String(a.next || '9999').localeCompare(String(b.next || '9999')))
  }, [rows, mainVer])

  // 메인 ASSY 없는 진행 중 줄 (v4.297.0) — 묶음(진행 중 발주) · 납품(지난 발주)에 다 안 걸린 줄. 둘 다 받았을 때만 가른다 (SQL 전 · 오류면 안 숨김)
  const edNoMain = useMemo(() => {
    const s = new Set()
    if (!isED || !edOrd?.setup || !edDlv?.setup) return s
    for (const x of rows || []) {
      if (x.status === '완료' || (Array.isArray(x.changes) && x.changes.some(c => c && c.pkey))) continue
      if (!orderOf(edOrderIdx, x) && !edDlv.map.has(String(x.id))) s.add(x.id)
    }
    return s
  }, [isED, rows, edOrd, edDlv, edOrderIdx])
  // 호기가 없는 메인 ASSY 수주 (v4.308.4 · 황주현 12/8 요청 2) — 줄을 못 만드니 위에 알림. SIC 는 원래 호기 없이 씀
  const edNoHogi = useMemo(() => (isED && edOrd?.setup
    ? (edOrd.groups || []).filter(g => (!String(g.proj || '').trim() || !g.hogiNums.length) && !['SIC', '단품', '미분류', ''].includes(String(g.part || '').trim().toUpperCase()))
    : []), [isED, edOrd])
  const filtered = useMemo(() => {
    let r = rows.filter(x => showDone || x.status !== '완료')
    // 3rd party(동신 · 동원파츠 …) 줄은 품번과 상관없이 Sub Assy
    //   v4.308.4 — Edwards 는 구분 없이 한 목록. 예전 협력사 「발주 한 줄 = 한 줄」(하위 품번)은 안 보임 (수주대장에서 확인)
    if (isED) r = r.filter(x => !partnerInfo(x))
    else r = r.filter(x => (isMainRow(x.pn, csCode) && !isTpRow(x)) === (mainTab === 'main'))
    // Edwards 는 정한 납기(없으면 납품요청일) 순으로 묶는다
    if (isED) r = r.filter(x => edPass(x, edF, edRules, edSite?.map))
    if (isED && !showNoMain && edNoMain.size) r = r.filter(x => !edNoMain.has(x.id))
    const dOf = (x) => (isED ? edDateOf(x) : x.req_date)
    if (dq.trim()) {
      const s = dq.toLowerCase()
      // 화면에 보이는 열은 모두 검색되어야 한다
      r = r.filter(x => isCSK ? cskHay(x).includes(s) : [x.pn, x.name, x.hogi, x.part, x.part2, x.part3, x.fc_item, x.memo, x.manager]
        .some(v => String(v || '').toLowerCase().includes(s)))
    }
    r.sort((a, b) => {
      const d = (dOf(a) || '9999').localeCompare(dOf(b) || '9999')
      if (d !== 0) return d
      // CSK 는 같은 납품 예정일 안에서 일정표 NO/ 순 (파일과 같은 순서)
      if (isCSK && cskNo(a) !== cskNo(b)) return cskNo(a) - cskNo(b)
      // 납품일 같으면 품번 → 호기번호 → id 순 (안정적)
      const p = (a.pn || '').localeCompare(b.pn || '')
      if (p !== 0) return p
      const ah = parseInt(String(a.hogi || '').replace(/\D/g, '')) || 9999
      const bh = parseInt(String(b.hogi || '').replace(/\D/g, '')) || 9999
      if (ah !== bh) return ah - bh
      return String(a.id).localeCompare(String(b.id))
    })
    // 월별 그룹 삽입
    const out = []; let cur = null
    for (const x of r) {
      const mk = dOf(x) ? dOf(x).slice(0, 7) : '미정'
      if (mk !== cur) { out.push({ _month: mk }); cur = mk }
      out.push(x)
    }
    return out
  }, [rows, showDone, dq, mainTab, isED, isCSK, edF, edRules, mainVer, edSite, showNoMain, edNoMain])
  // v4.300.0 — 품목군 (Edwards = 파트 · 그 밖 = 품번) 색 띠 · 「🎨 품목군으로 묶기」 (12/4 교한 · 모든 고객사 통일)
  const [kindOn, setKindOnRaw] = useState(() => loadKindView(String(csCode || '').toUpperCase()))
  useEffect(() => { setKindOnRaw(loadKindView(String(csCode || '').toUpperCase())) }, [csCode])
  const setKindOn = useCallback((v) => { setKindOnRaw(v); saveKindView(String(csCode || '').toUpperCase(), v) }, [csCode])
  const edOrder = useMemo(() => (edMain?.list || []).map(m => m.part || m.name), [edMain])
  const grpColor = useMemo(() => groupColorMap(rows || [], isED, isED ? edOrder : [], isED ? PART_LEGACY : null), [rows, isED, edOrder])
  const edPartColor = useCallback((p) => grpColor.of(p).chip, [grpColor])
  const edKind = useMemo(() => ({ on: kindOn, set: setKindOn, color: grpColor.of, order: edOrder }), [kindOn, setKindOn, grpColor, edOrder])
  const shown = useMemo(() => (kindOn && !isED ? groupByKind(filtered, { isED: false, dateOf: (x) => x.req_date }) : filtered), [kindOn, isED, filtered])
  // 거르기 · 탭 · 검색을 바꾸면 화면에서 안 보이게 된 줄은 선택에서 뺀다 (v4.253.4)
  //   예전엔 고른 줄이 그대로 남아, 「일괄 적용」이 안 보이는 호기까지 바꿨다.
  useEffect(() => {
    setSel(prev => {
      if (!prev.size) return prev
      const vis = new Set(filtered.filter(r => !r._month).map(r => String(r.id)))
      const next = new Set([...prev].filter(id => vis.has(String(id))))
      return next.size === prev.size ? prev : next
    })
  }, [filtered])

  // 주간 부하 (주요 품번 · 미완료): 전장 MD 합 / 품질 건수
  const weeklyLoad = useMemo(() => {
    const g = {}
    rows.filter(r => isMainRow(r.pn, csCode) && !isTpRow(r) && r.status !== '완료' && r.req_date).forEach(r => {
      const mdv = Number(mdMap[r.pn]) || 1
      const ew = weekKey(calcElec(r)); const qw = weekKey(calcQuality(r))
      if (ew) { g[ew] ??= { wk: ew, elecMd: 0, elecCnt: 0, qcCnt: 0 }; g[ew].elecMd += mdv; g[ew].elecCnt++ }
      if (qw) { g[qw] ??= { wk: qw, elecMd: 0, elecCnt: 0, qcCnt: 0 }; g[qw].qcCnt++ }
    })
    return Object.values(g).sort((a, b) => a.wk.localeCompare(b.wk))
  }, [rows, mdMap, mainVer])

  // ⭐ 주요 관리 | Sub Assy | 🧵 HARN ASSY(AXCELIS 만 · v4.242.0 — 하네스 작업 순서표, 보기 전용)
  //   v4.308.4 — Edwards 는 메인 ASSY 전용 일정표라 구분 없음 (황주현 12/8 요청 1 · 토글 하나로)
  const mainTabs = isED ? null : (
    <div className="flex gap-1 p-0.5 bg-indigo-100/70 rounded-lg" data-main-tabs>
      <button onClick={() => { setMainTab('main') }} className={`px-2.5 py-1 text-xs font-bold rounded-md ${mainTab==='main'?'bg-white text-indigo-700 shadow-sm':'text-indigo-400'}`}>⭐ 주요 관리</button>
      <button onClick={() => { setMainTab('sub'); setView('list') }} className={`px-2.5 py-1 text-xs font-bold rounded-md ${mainTab==='sub'?'bg-white text-slate-700 shadow-sm':'text-slate-500'}`}>{isED ? 'Sub Assy · 협력사' : 'Sub Assy'}</button>
      {isAx && <button data-tab-harn onClick={() => { setMainTab('harn') }} title="하네스 작업 순서표 — HOT → need date 순 (보기 전용)"
        className={`px-2.5 py-1 text-xs font-bold rounded-md ${mainTab==='harn'?'bg-white text-indigo-700 shadow-sm':'text-indigo-400'}`}>🧵 HARN ASSY</button>}
    </div>
  )
  if (isAx && mainTab === 'harn') return (
    <>
      {/* 탭 묶음이 왼쪽으로 튀지 않게 — 다른 탭의 검색칸 · 완료 포함 · 호기 추가 자리를 보이지 않게 그대로 둔다 (v4.245.1) */}
      <div className="flex items-center gap-2 flex-wrap mb-3">
        <div aria-hidden="true" className="invisible hidden sm:flex items-center gap-2">
          <span className="block sm:w-64 px-3 py-2 text-sm border rounded-lg">.</span>
          <span className="flex items-center gap-1.5 text-xs font-semibold"><input type="checkbox" tabIndex={-1} readOnly /> 완료 포함</span>
          <span className="px-3 py-1.5 text-xs font-bold rounded-lg">+ 호기 추가</span>
        </div>
        {mainTabs}
      </div>
      <Suspense fallback={<div className="p-6 text-center text-sm text-slate-400">불러오는 중…</div>}><HarnAssyTab /></Suspense>
    </>
  )

  return (
    <>
      {woRows && <WorkOrderPrinter rows={woRows} onDone={() => setWoRows(null)} />}
      <div className="flex items-center gap-2 flex-wrap mb-3">
        <input value={search} onChange={e => setSearch(e.target.value)} placeholder={isCSK ? "관리번호·규격·구분·Plnd·Prod·발주 번호 검색" : isVM ? "구분·구성·프로젝트 검색" : "품번·PD명·호기 검색"}
          className="w-full sm:w-64 px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500" />
        <label className="flex items-center gap-1.5 text-xs text-slate-500 font-semibold">
          <input type="checkbox" checked={showDone} onChange={e => setShowDone(e.target.checked)} /> 완료 포함
        </label>
        {canProd && <button onClick={() => openEdit(null) || setEdit({ ...EMPTY, ...(isED ? { po_received: false } : {}) })} className="px-3 py-1.5 text-xs font-bold rounded-lg bg-indigo-600 text-white hover:bg-indigo-700">+ 호기 추가</button>}
        {mainTabs}
        {mainTab === 'main' && (
        <div className="flex gap-1 p-0.5 bg-slate-100 rounded-lg">
          <button onClick={() => setView('list')} className={`px-2.5 py-1 text-xs font-semibold rounded-md ${view==='list'?'bg-white text-slate-900 shadow-sm':'text-slate-500'}`}>📃 리스트</button>
          <button onClick={() => setView('model')} className={`px-2.5 py-1 text-xs font-semibold rounded-md ${view==='model'?'bg-white text-slate-900 shadow-sm':'text-slate-500'}`}>📊 모델별</button>
          <button onClick={() => setView('kanban')} className={`px-2.5 py-1 text-xs font-semibold rounded-md ${view==='kanban'?'bg-white text-slate-900 shadow-sm':'text-slate-500'}`}>🗂 칸반</button>
          <button onClick={() => setView('load')} className={`px-2.5 py-1 text-xs font-semibold rounded-md ${view==='load'?'bg-white text-slate-900 shadow-sm':'text-slate-500'}`}>📈 주간부하</button>
          {isED && ED_NEED_VIEW && <button onClick={() => setView('need')} title="불출 예정 순으로 BOM 을 재고 · 발주에서 차례로 빼 보고 모자라는 품목을 보여 줍니다"
            className={`px-2.5 py-1 text-xs font-semibold rounded-md ${view==='need'?'bg-white text-slate-900 shadow-sm':'text-slate-500'}`}>📦 소요량 매칭</button>}
        </div>
        )}
        <button onClick={() => {
          // 계산 필드(전장완료·품질완료 등)를 채워서 내보내기 — DB엔 없고 화면 계산값이라 CSV 빈값 방지
          const exportRows = rows.filter(x => showDone || x.status !== '완료').map(r => {
            const mdv = Number(mdMap[r.pn]) || 1
            return {
              ...r,
              elec_done: r.elec_done || calcElec(r, mdv),        // 전장 완료(예정)
              quality_req: calcQuality(r),                        // 품질 완료요청(계산)
              elec_start: calcElecStart(r, mdv),                  // 전장 시작(계산)
            }
          })
          exportPDBoxCSV(exportRows, csCode)
        }} className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 text-slate-600 bg-white hover:bg-slate-50">📥 CSV</button>
        {isED && (
          <>
            {/* v4.118.1 — Edwards 는 수주대장에서 불러온다. 「📤 PO 업로드(월간 실적)」 · 「📅 포캐스트 반영」 단추는 뺌 (기능 코드는 남겨 둠) */}
            {canProd && <>
            <button onClick={onEdImport} disabled={edImportMut.isPending} data-ed-import
              title="수주대장의 진행 중 Edwards 발주(PROJECT 이름 #호기)로 생산관리 줄을 만듭니다 — 미리 보고 실행, 이미 있는 줄은 그대로"
              className="px-3 py-1.5 text-xs font-bold rounded-lg border border-violet-300 text-violet-700 bg-violet-50 hover:bg-violet-100 disabled:opacity-40">
              {edImportMut.isPending ? <span className="inline-flex items-center gap-1.5"><Spin />만드는 중…</span> : '📥 수주대장에서 불러오기'}
            </button>
            <button onClick={() => setShowRules(true)}
              title="불출 예정일 = 납기 − N일 (EUV 35일 · H2D 20일) · 품질 검수 = 납기 − 4일"
              className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 text-slate-600 bg-white hover:bg-slate-50">⚙ 불출·검수 기준</button>
            </>}
            <button onClick={() => setShowMain(true)} data-ed-main-btn disabled={!edMain}
              title={edMainErr ? `메인 ASSY 대응표를 읽지 못했습니다 — ${edMainErr.message}` : '호기 한 줄을 메인 ASSY 이름으로 보여 주는 대응표 (구매자재가 고침)'}
              className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 text-slate-600 bg-white hover:bg-slate-50 disabled:opacity-50">⚙ 메인 ASSY{edMainErr ? <span className="ml-1 text-red-600 font-bold">· 읽기 실패</span> : edMainLinesErr ? <span className="ml-1 text-red-600 font-bold" title={`수주대장 줄 읽기 실패 — ${edMainLinesErr.message}`}>· 수주 읽기 실패</span> : edMain && !edMain.saved && canMain ? <span className="ml-1 text-amber-600 font-bold">· 설정 전</span> : null}</button>
          </>
        )}
        {isCSK && (
          <>
            {/* v4.121.0 — CSK 는 수주대장에서 불러온다. 「📅 일정표 올리기」 단추는 뺌 (기능 코드는 남겨 둠) */}
            <button onClick={onCskImport} disabled={cskImportMut.isPending} data-csk-import
              title="수주대장의 진행 중 CSK 발주(비고의 관리번호)로 생산관리 줄을 만듭니다 — 미리 보고 실행. 이미 있는 줄은 발주 번호 · Plnd · Prod 만 맞춤"
              className="px-3 py-1.5 text-xs font-bold rounded-lg border border-violet-300 text-violet-700 bg-violet-50 hover:bg-violet-100 disabled:opacity-40">
              {cskImportMut.isPending ? <span className="inline-flex items-center gap-1.5"><Spin />불러오는 중…</span> : '📥 수주대장에서 불러오기'}
            </button>
          </>
        )}
        {/* v4.121.0 — VM 「📥 노션 PROJECT 올리기」 · 모든 고객사 「📤 CSV 가져오기」 단추는 뺌 (기능 코드는 남겨 둠) */}
        {!isED && view === 'list' && <span className="ml-auto"><KindToggle on={kindOn} setOn={setKindOn} size={grpColor.size} /></span>}
        <span className={`text-xs text-slate-400 font-semibold ${!isED && view === 'list' ? '' : 'ml-auto'}`}>{filtered.filter(x => !x._month).length}건</span>
      </div>

      {isED && !isLoading && view === 'list' && (
        <>
          <EdSummary rows={(showNoMain || !edNoMain.size ? rows : rows.filter(x => !edNoMain.has(x.id))).filter(x => !partnerInfo(x))} rules={edRules} quick={edF.quick} setQuick={(q) => setEdF(s => ({ ...s, quick: q }))} />
          {edNoHogi.length > 0 && (
            <div className="mb-2 px-3 py-2 rounded-lg border border-amber-200 bg-amber-50 text-[11px] text-amber-800" data-ed-nohogi
              title={edNoHogi.map(g => `${g.cust || ''} ${g.pos.join(', ')} · ${g.part}${g.proj ? ` · ${g.proj}` : ''} · 납기 ${g.due || '-'}`).join('\n')}>
              ⚠ 호기가 없는 메인 ASSY 수주 <b>{edNoHogi.length}</b>건 — 생산관리에 줄이 생기지 않습니다. 수주대장에서 PO 를 열어 「프로젝트 · 호기」를 넣어 주세요 (영업 · 구매자재):{' '}
              <span className="font-mono">{edNoHogi.slice(0, 6).map(g => `${g.cust ? g.cust + ' ' : ''}${g.pos.join(', ')} (${g.part})`).join(' · ')}{edNoHogi.length > 6 ? ` 외 ${edNoHogi.length - 6}` : ''}</span>
            </div>
          )}
          {edNoMain.size > 0 && (
            <div className="mb-2 flex flex-wrap items-center gap-2 text-[11px] text-slate-500" data-ed-nomain>
              <span>메인 ASSY 발주에 안 걸린 진행 중 줄 <b className="text-slate-700">{edNoMain.size}</b>개 {showNoMain ? '보는 중' : '숨김'} — 메인 ASSY PO 가 들어오면 그 파트 줄이 새로 생깁니다</span>
              <button type="button" onClick={() => setShowNoMain(v => !v)} data-ed-nomain-toggle className="px-2 py-0.5 rounded border border-slate-200 bg-white font-semibold text-slate-600 hover:bg-slate-50">{showNoMain ? '숨기기' : '보기'}</button>
            </div>
          )}
          <EdFilters f={edF} setF={setEdF} chips={chipsOf((rows || []).filter(x => (showDone || x.status !== '완료') && !partnerInfo(x) && (showNoMain || !edNoMain.has(x.id))), (edMain?.list || []).map(m => m.part || m.name))}
            views={edViewsErr ? null : edViews || null} viewsErr={!!edViewsErr} canView={canProd} roleText={edRoleText(me)}
            onSaveView={() => setViewsEdit({ add: { kinds: [...(edF.kinds || [])], po: edF.po || 'all' } })} onManageViews={() => setViewsEdit({ add: null })}
            onPrint={() => {
              const list = filtered.filter(x => !x._month)
              if (!list.length) { toastError('출력할 호기가 없습니다 — 조건을 풀어 보세요'); return }
              const cond = [edF.kinds?.length ? `파트 ${edF.kinds.join(' · ')}` : '', edF.po === 'no' ? '발주서 미접수' : edF.po === 'yes' ? '발주서 접수' : '', periodText(edF.period),
                edF.quick ? '요약 칸 거름' : '', dq.trim() ? `검색 「${dq.trim()}」` : '', showDone ? '완료 포함' : ''].filter(Boolean).join(' · ')
              setEdPrint({ n: Date.now(), rows: edPrintRows(list, { dateOf: edDateOf, mainOf: edMainOf, siteMap: edSite?.map, rules: edRules }), cond })
            }} />
          {edSiteErr && <p className="mb-2 text-[11px] font-bold text-red-600">현장작업일을 읽지 못했습니다 — {edSiteErr.message}</p>}
        </>
      )}
      {confirmEl}
      {isLoading ? <div className="rounded-xl border border-slate-200 bg-white overflow-hidden" data-pd-loading>
          <table className="w-full text-xs"><tbody><SkeletonRows cols={12} rows={10} first={1} two={[1]} /></tbody></table>
        </div>
        : <><p className="sm:hidden text-[11px] text-slate-400 mb-1.5">← 좌우로 밀어서 상태·공정 전체 보기</p>
          {/* 고른 호기 일괄 작업 — 표 위 (표 안에 두면 스크롤할 때 머리글을 가린다, v4.64.0) */}
          {/* v4.151.0 — 일괄 작업 줄은 목록에서 늘 보인다 (안 고르면 흐리게). 예전엔 고를 때 생겨 표가 아래로 밀렸다 */}
          {view === 'list' && canProd && (() => { const has = sel.size > 0; return (
            <div className={`flex items-center gap-2 flex-wrap px-3 py-2 mb-2 rounded-xl border ${has ? 'border-indigo-200 bg-indigo-50/60' : 'border-slate-200 bg-slate-50/60'}`} data-pd-bulkbar>
              <span className="text-xs whitespace-nowrap" style={{ width: 76 }} data-pd-selcount>{has ? <b className="text-indigo-700">✓ {sel.size}건 선택</b> : <span className="text-slate-400">호기를 체크</span>}</span>
              <fieldset disabled={!has} className="contents [&_button:disabled]:opacity-40 [&_button:disabled]:cursor-not-allowed [&_select:disabled]:opacity-40 [&_input:disabled]:opacity-40">
              <select value={bulkField} onChange={e=>setBulkField(e.target.value)}
                className="max-w-[128px] px-2 py-1.5 text-xs border border-slate-200 rounded-lg bg-white focus:outline-none focus:ring-1 focus:ring-indigo-400">
                <option value="arrival_date">{isED ? '⚙ Frame 입고 (확정)' : '⚙ 가공물 입고예정'}</option>
                <option value="machine_date">⚙ 가공물 발주일</option>
                <option value="elec_done">⚡ 전장 완료요청</option>
                {!isED && <option value="req_date">📦 납품요청일</option>}
              </select>
              <span className="inline-flex flex-col">
                <input type="date" value={bulkDate} onChange={e=>{ setBulkDate(e.target.value); if (e.target.value) setBulkDateErr(false) }} data-bulk-date
                  className={`px-2 py-1 text-xs border rounded-lg bg-white focus:outline-none focus:ring-1 focus:ring-indigo-400 ${bulkDateErr ? 'border-rose-400 ring-2 ring-rose-100' : 'border-slate-200'}`} />
                {bulkDateErr && <p className="mt-1 whitespace-nowrap text-[11px] font-bold text-rose-600" data-field-error="bulk-date">날짜를 골라 주세요</p>}
              </span>
              <button onClick={async ()=>{ if(!bulkDate){ setBulkDateErr(true); return } setBulkDateErr(false)
                  // 몇 대를 무엇으로 바꾸는지 한 번 보여 준다 (v4.253.4)
                  const picked = rows.filter(r => sel.has(r.id) || sel.has(String(r.id)))   // 끌어 고른 줄은 id 가 글자로 들어온다
                  if (!(await ask({ title: `${sel.size}대의 ${bulkLabel(bulkField, isED)}을(를) ${bulkDate} 로 바꿀까요?`,
                    items: picked.slice(0, 8).map(r => `${r.hogi || ''} · ${r.pn || ''} · 지금 ${r[bulkField] || '없음'}`), more: Math.max(0, picked.length - 8), okText: '바꾸기' }))) return
                  bulkMut.mutate({ ids:[...sel], field:bulkField, value:bulkDate }) }}
                disabled={bulkMut.isPending} data-bulk-apply
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-40">
                {bulkMut.isPending?<><Spin />적용 중…</>:'일괄 적용'}
              </button>
              {/* 진행 상태 일괄 변경 — 줄마다 상태 칸을 누르는 것과 같은 저장 */}
              <span className="flex items-center gap-1.5 pl-2 border-l border-indigo-200">
                <select value={bulkStatus} onChange={e=>setBulkStatus(e.target.value)} data-bulk-status
                  className="px-2 py-1.5 text-xs border border-slate-200 rounded-lg bg-white focus:outline-none focus:ring-1 focus:ring-indigo-400">
                  <option value="">상태 고르기…</option>
                  {statusOpts.map(o => <option key={o} value={o}>{o}</option>)}
                </select>
                <button disabled={bulkMut.isPending || !bulkStatus}
                  onClick={async ()=>{
                    const list = rows.filter(r => sel.has(r.id))
                    const change = list.filter(r => (r.status || 'PO접수') !== bulkStatus)
                    if (!change.length) { toastError(`고른 ${list.length}건이 이미 「${bulkStatus}」입니다`); return }
                    const from = [...new Set(change.map(r => r.status || 'PO접수'))].join(' · ')
                    if (!(await ask({ title: `선택 ${sel.size}건 중 ${change.length}건의 상태를 「${bulkStatus}」(으)로 바꿀까요?`,
                      desc: `지금 상태: ${from}${bulkStatus === '완료' ? ' — 완료로 바꾸면 「완료 포함」을 켜야 목록에 보입니다.' : ''}`,
                      items: change.slice(0, 5).map(r => `${r.pn || '-'} · ${r.hogi || '-'} · ${r.status || 'PO접수'} → ${bulkStatus}`), more: Math.max(0, change.length - 5),
                      okText: '상태 바꾸기' }))) return
                    bulkMut.mutate({ ids: change.map(r => r.id), field: 'status', value: bulkStatus }, { onSuccess: () => setBulkStatus('') })
                  }}
                  className="px-3 py-1.5 text-xs font-bold rounded-lg bg-violet-600 text-white hover:bg-violet-700 disabled:opacity-40">
                  {bulkMut.isPending ? <span className="inline-flex items-center gap-1.5"><Spin />적용 중…</span> : '상태 일괄 변경'}
                </button>
              </span>
              <button onClick={async ()=>{
                const list = rows.filter(r => sel.has(r.id))
                if (await ask({ title: `선택 ${sel.size}건의 「${bulkLabel(bulkField, isED)}」 날짜를 비울까요?`, desc: '지금 적힌 날짜가 지워집니다. 되돌리려면 날짜를 다시 넣어야 합니다.',
                  items: list.slice(0, 5).map(r => `${r.pn || '-'} · ${r.hogi || '-'} · 지금 ${r[bulkField] ? String(r[bulkField]).slice(0, 10) : '비어 있음'}`), more: Math.max(0, list.length - 5),
                  okText: '날짜 비우기', danger: true })) bulkMut.mutate({ ids:[...sel], field:bulkField, value:null })
              }} data-bulk-clear
                className="px-2.5 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 text-slate-500 bg-white hover:bg-slate-50">날짜 비우기</button>
              {/* 미불출 일괄 — 여러 대가 같은 품목이 모자랄 때 호기마다 열지 않고 한 번에 (v4.137.0) */}
              <button onClick={()=>setBulkMiss(true)} data-bulk-missing-open
                title="고른 호기에 모자란 품목을 한 번에 넣거나 지웁니다"
                className="px-3 py-1.5 text-xs font-bold rounded-lg border border-rose-200 text-rose-600 bg-rose-50 hover:bg-rose-100">⚠ 미불출 일괄</button>
              <button onClick={printWo} disabled={!!woRows} title="고른 호기의 작업지시서를 QR 과 함께 A4 로 인쇄합니다"
                className="px-3 py-1.5 text-xs font-bold rounded-lg border border-violet-300 text-violet-700 bg-white hover:bg-violet-50 disabled:opacity-40">
                {woRows ? <span className="inline-flex items-center gap-1.5"><Spin />QR 만드는 중…</span> : '🖨 작업지시서'}
              </button>
              <button onClick={()=>setSel(new Set())}
                className="ml-auto px-2.5 py-1.5 text-xs font-semibold rounded-lg text-slate-400 hover:text-slate-600">선택 해제</button>
              </fieldset>
            </div>
          ) })()}
          {/* 리스트는 화면에 남은 높이를 다 쓰고 표 안에서 스크롤 — 머리글 고정 (노트북, v4.64.0) */}
          <div ref={listRef} data-pd-list className={`${view === 'list' && listH ? 'overflow-auto' : 'overflow-x-auto'} rounded-xl border border-slate-200 bg-white`}
            style={view === 'list' && listH ? { height: listH + 'px' } : undefined}>
          {isED && ED_NEED_VIEW && view === 'need' ? (
            <EdNeedMatch rows={rows} rules={edRules} onOpenRules={() => setShowRules(true)} focus={needFocus} onClearFocus={() => setNeedFocus(null)} />
          ) : view === 'kanban' ? (
            <KanbanBoard statusOpts={statusOpts} rows={filtered.filter(x => !x._month)} mdMap={mdMap}
              onStatus={(id, status) => setField(id, 'status', status)}
              onOpen={(r) => openEdit(r)} showDone={showDone} />
          ) : view === 'load' ? (
            <div className="p-4">
              <p className="text-xs text-slate-400 mb-3">주요 품번 · 미완료 호기 기준 — <b className="text-violet-600">전장 부하</b>=완료예정 주차에 품목 MD 합산, <b className="text-rose-600">품질</b>=완료요청 주차 건수. 가공물 일정은 고정값이라 미포함.</p>
              {weeklyLoad.length === 0 ? <p className="py-8 text-center text-sm text-slate-400">데이터 없음 (MD 미입력 시 1로 계산)</p> : (
                <table className="w-full text-xs">
                  <thead><tr className="bg-slate-50 text-slate-400 border-b border-slate-200">
                    <th className="px-3 py-2 text-left font-bold">주차 (월요일)</th>
                    <th className="px-3 py-2 text-left font-bold">⚡ 전장 부하 (MD)</th>
                    <th className="px-3 py-2 text-center font-bold">전장 호기</th>
                    <th className="px-3 py-2 text-center font-bold">✅ 품질 건수</th>
                  </tr></thead>
                  <tbody className="divide-y divide-slate-100">
                    {(() => { const mx = Math.max(...weeklyLoad.map(w => w.elecMd), 1); return weeklyLoad.map(w => (
                      <tr key={w.wk} className="hover:bg-slate-50">
                        <td className="px-3 py-2 font-mono font-semibold text-slate-700">{w.wk.slice(5)} 주</td>
                        <td className="px-3 py-2 w-72">
                          <div className="flex items-center gap-1.5">
                            <div className="flex-1 h-3 bg-slate-100 rounded overflow-hidden">
                              <div className={`h-full ${w.elecMd >= mx * 0.85 ? 'bg-red-400' : 'bg-violet-400'}`} style={{ width: `${Math.round(w.elecMd / mx * 100)}%` }} />
                            </div>
                            <span className="text-[11px] font-bold text-slate-600 w-10 text-right">{Math.round(w.elecMd * 10) / 10}</span>
                          </div>
                        </td>
                        <td className="px-3 py-2 text-center text-slate-500">{w.elecCnt}</td>
                        <td className="px-3 py-2 text-center font-bold text-rose-500">{w.qcCnt || '-'}</td>
                      </tr>
                    )) })()}
                  </tbody>
                </table>
              )}
            </div>
          ) : view === 'model' ? (
              <table className="w-full text-xs">
                <thead className="bg-slate-50 text-slate-400 border-b border-slate-200">
                  <tr>
                    <th className="px-3 py-2 text-left font-bold">모델 (품번)</th>
                    {csCode === 'AX' && <th className="px-3 py-2 text-center font-bold" title="누르면 ⭐ 주요 관리 ↔ Sub Assy 를 바꿉니다">구분</th>}
                    <th className="px-3 py-2 text-left font-bold">품명</th>
                    <th className="px-3 py-2 text-center font-bold">진행률</th>
                    <th className="px-3 py-2 text-center font-bold">완료</th>
                    <th className="px-3 py-2 text-center font-bold">제작중</th>
                    <th className="px-3 py-2 text-center font-bold">PO접수</th>
                    <th className="px-3 py-2 text-center font-bold">전체</th>
                    <th className="px-3 py-2 text-center font-bold">다음 납품</th>
                    <th className="px-3 py-2 text-center font-bold">공수 MD</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {modelSummary.map(m => (
                    <tr key={m.pn} className="hover:bg-indigo-50/40 cursor-pointer" onClick={() => { setSearch(m.pn); setView('list') }} title="클릭하면 리스트에서 이 모델만 보기">
                      <td className="px-3 py-2 font-mono font-bold text-slate-700">
                        {m.pn}{!m.main && <span className="ml-1 px-1 rounded bg-slate-100 text-slate-400 text-[11px] font-bold">sub</span>}
                      </td>
                      {csCode === 'AX' && (
                        <td data-no-select className="px-3 py-2 text-center" onClick={e => e.stopPropagation()}>
                          {m.tp ? <span className="text-[11px] text-slate-300" title="3rd party 줄은 항상 Sub Assy">3rd party</span> : (
                            <button data-main-toggle={m.rawPn} onClick={() => toggleMain(m)} disabled={mainMut.isPending}
                              title={(m.main ? '누르면 Sub Assy 로' : '누르면 ⭐ 주요 관리로') + (isOverridden(m.rawPn) ? ' · 화면에서 바꾼 값' : ' · 기본 목록')}
                              className={`px-2 py-0.5 rounded-full text-[11px] font-bold border transition-colors disabled:opacity-40 ${m.main ? 'bg-indigo-50 text-indigo-700 border-indigo-200 hover:bg-indigo-100' : 'bg-slate-50 text-slate-500 border-slate-200 hover:bg-slate-100'}`}>
                              {m.main ? '⭐ 주요' : 'Sub'}{isOverridden(m.rawPn) && (DEFAULT_MAIN_PNS.has(m.rawPn) !== m.main) && <span className="ml-0.5 text-[11px] text-amber-500">●</span>}
                            </button>
                          )}
                        </td>
                      )}
                      <td className="px-3 py-2 text-slate-600 text-left max-w-[220px] overflow-hidden text-ellipsis whitespace-nowrap">{m.name}</td>
                      <td className="px-3 py-2 w-40">
                        <div className="flex items-center gap-1.5">
                          <div className="flex-1 h-2 bg-slate-100 rounded-full overflow-hidden">
                            <div className="h-full bg-emerald-500" style={{ width: `${m.total ? Math.round(m.done / m.total * 100) : 0}%` }} />
                          </div>
                          <span className="text-[11px] font-bold text-slate-500 w-8 text-right">{m.total ? Math.round(m.done / m.total * 100) : 0}%</span>
                        </div>
                      </td>
                      <td className="px-3 py-2 text-center font-bold text-emerald-600">{m.done}</td>
                      <td className="px-3 py-2 text-center font-bold text-blue-600">{m.making}</td>
                      <td className="px-3 py-2 text-center text-slate-500">{m.waiting}</td>
                      <td className="px-3 py-2 text-center font-bold text-slate-700">{m.total}</td>
                      <td className="px-3 py-2 text-center font-semibold text-slate-600">{m.next ? m.next.slice(5) : '—'}</td>
                      <td data-no-select className="px-3 py-2 text-center" onClick={e => e.stopPropagation()}>
                        {m.main ? (
                          <input type="number" step="0.5" min="0" defaultValue={mdMap[m.pn] ?? ''} placeholder="—"
                            onBlur={e => { const v = e.target.value; if (String(mdMap[m.pn] ?? '') !== v) mdSaveMut.mutate({ pn: m.pn, val: v }) }}
                            className="w-16 px-1 py-0.5 text-center text-xs border border-slate-200 rounded focus:outline-none focus:ring-1 focus:ring-violet-400" />
                        ) : <span className="text-slate-200">—</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
          ) : (<>
          {isED ? (
            <EdTable list={filtered} sel={sel} setSel={setSel} rowSel={rowSel} rules={edRules}
              onField={setField} onEdit={(r) => openEdit(r)} onMissing={(r) => setMissRow(r)}
              projects={edProj?.projects || []} need={edNeed.byKey} onNeed={(k) => { setNeedFocus(k); setView('need') }}
              statusOpts={STATUS_OPTS} statusColor={STATUS_COLOR} partColor={edPartColor} kind={edKind}
              orderIdx={edOrderIdx} orderSetup={!!edOrd?.setup} mainOf={edMainOf} dlv={edDlv?.setup ? edDlv.map : null}
              onPos={(rs, title) => setPosFor({ rows: rs, title })}
              site={edSiteErr ? { setup: true, map: new Map() } : edSite || null} canProd={canProd} canSite={canSite} onSite={(pn, hogi) => setSiteFor({ pn, hogi })}
              emptyAction={(edF.kinds?.length || edF.po !== 'all' || edF.period !== 'all' || edF.quick || dq.trim()) ? {
                desc: [edF.kinds?.length ? `파트 ${edF.kinds.join(' · ')}` : '', edF.po !== 'all' ? (edF.po === 'no' ? '발주서 미접수' : '발주서 접수') : '', periodText(edF.period), edF.quick ? '요약 칸 거르기' : '', dq.trim() ? `검색 「${dq.trim()}」` : ''].filter(Boolean).join(' · '),
                node: <button type="button" data-ed-clear onClick={() => { setEdF(s => ({ ...s, kinds: [], po: 'all', period: 'all', quick: null })); setSearch('') }} className="px-3 py-1.5 text-xs font-bold rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50">조건 풀기</button>,
              } : null} />
          ) : isCSK ? (
            <CskTable list={shown} sel={sel} setSel={setSel} rowSel={rowSel} kindColor={grpColor.of}
              onField={setField} onEdit={(r) => openEdit(r)}
              qcLatest={qcLatest} qcHist={qcHist} qcSetup={qcSetup} onQc={saveQc}
              statusOpts={STATUS_OPTS} statusColor={STATUS_COLOR} />
          ) : (
          <table className={`pm-lines w-full text-xs whitespace-nowrap ${isVM ? '[&_td]:!px-1 [&_th]:!px-1' : ''}`}>
            <thead className="sticky top-0 z-10">
              <tr className="border-b border-slate-200 bg-slate-50 text-slate-400 text-center">
                <th rowSpan={2} className="px-1 py-1.5 w-7">
                  <input type="checkbox"
                    checked={(()=>{const ids=filtered.filter(r=>!r._month).map(r=>r.id); return ids.length>0 && ids.every(id=>sel.has(id))})()}
                    onChange={e=>{ const ids=filtered.filter(r=>!r._month).map(r=>r.id); setSel(e.target.checked? new Set(ids): new Set()) }} />
                </th>
                {isED ? (
                  /* Edwards 는 구분이 계층이라 큰 갈래부터 놓는다 */
                  <>
                    <th rowSpan={2} className="px-2 py-1.5 font-bold">구분1</th>
                    <th rowSpan={2} className="px-2 py-1.5 text-left font-bold">구분2</th>
                    <th rowSpan={2} className="px-2 py-1.5 text-left font-bold">구분3</th>
                    <th rowSpan={2} className="px-2 py-1.5 text-left font-bold">프로젝트</th>
                  </>
                ) : (
                  <>
                    {/* v4.260.0 — 노트북(1366)에 다 들어오게: 품번 + PD명, PO + REV, 미불출 + 담당자를 한 칸 두 줄로 */}
                    <th rowSpan={2} className="px-2 py-1.5 text-left font-bold">{isVM ? '구분 · 구성' : '품번 · PD명'}</th>
                  </>
                )}
                <th rowSpan={2} className="px-2 py-1.5 font-bold">{isVM ? '프로젝트' : '호기'}</th>
                <th rowSpan={2} className="px-2 py-1.5 font-bold">PO · REV</th>
                <th rowSpan={2} className="px-2 py-1.5 font-bold">상태</th>
                <th rowSpan={2} className="px-2 py-1.5 font-bold">납품일</th>
                <th colSpan={1} className="px-2 py-1 font-bold text-amber-600 border-l border-slate-200">⚙ 가공물 <span className="text-[11px] text-slate-300 font-normal">(고정)</span></th>
                {isVM
                  ? <th colSpan={1} className="px-2 py-1 font-bold text-violet-600 border-l border-slate-200">🔧 제작</th>   /* VM 은 전장 칸 대신 제작완료 하나 (v4.116.0) */
                  : <th colSpan={3} className="px-2 py-1 font-bold text-violet-600 border-l border-slate-200">⚡ 전장</th>}
                <th colSpan={1} className="px-2 py-1 font-bold text-rose-600 border-l border-slate-200">✅ 품질</th>
                {vmCols && VM_MAT.map(([k, l]) => <th key={k} data-vm-box={k} colSpan={1} className="px-1 py-1 font-bold text-slate-600 border-l border-slate-200">{l}</th>)}
                <th rowSpan={2} className="px-2 py-1.5 text-left font-bold border-l border-slate-200">비고</th>
                <th rowSpan={2} className="px-2 py-1.5 font-bold border-l border-slate-200">미불출<br />담당자</th>
              </tr>
              <tr className="border-b border-slate-200 bg-slate-50 text-[11px] text-slate-400 text-center">
                <th className="px-2 py-1 font-semibold border-l border-slate-200">입고예정<br /><span className="text-slate-300">클릭시완료</span></th>
                {isVM ? (
                  <th className="px-2 py-1 font-semibold border-l border-slate-200">제작완료<br /><span className="text-slate-300">클릭=완료</span></th>
                ) : (<>
                <th className="px-2 py-1 font-semibold border-l border-slate-200">하네스<br />불출</th>
                <th className="px-2 py-1 font-semibold">전장<br />불출</th>
                <th className="px-2 py-1 font-semibold">완료예정<br /><span className="text-slate-300">MD역산·✎수정</span></th>
                </>)}
                <th className="px-2 py-1 font-semibold border-l border-slate-200">완료요청<br /><span className="text-slate-300">{isVM ? '검수 합격=완료' : '역산·클릭완료'}</span></th>
                {vmCols && VM_MAT.map(([k]) => (<Fragment key={k}>
                  <th className="px-1 py-1 font-semibold border-l border-slate-200" title="자재불출 · 박스 검수">자재<br /><span className="text-violet-500">검수</span></th>
                </Fragment>))}
              </tr>
            </thead>
            <tbody>
              {shown.map((r, i) => r._grp ? (
                <KindHeadRow key={'k' + r._grp} g={r} cols={isED ? 16 : vmCols ? 17 : isVM ? 11 : 13} color={grpColor.of(r._grp)} dateLabel="납품일" />
              ) : r._month ? (
                <tr key={'m' + i} className="bg-indigo-50/60">
                  <td colSpan={isED ? 16 : vmCols ? 17 : isVM ? 11 : 13} className="px-3 py-1.5 text-[11px] font-bold text-indigo-600">
                    {r._month === '미정' ? '납품일 미정' : `${r._month.slice(0, 4)}년 ${+r._month.slice(5, 7)}월`}
                  </td>
                </tr>
              ) : (
                <tr key={r.id}
                  onMouseDown={e => rowSel.start(r.id, e, sel.has(r.id))}
                  onMouseEnter={e => rowSel.over(r.id, e)}
                  className={`border-b border-slate-100 hover:bg-slate-50 text-center select-none ${sel.has(r.id)?'bg-indigo-50/50':''} ${!(isMainRow(r.pn, csCode) && !isTpRow(r))?'opacity-90':''}`}>
                  <td className="px-1 py-2" data-kind-bar={grpColor.of(prodGroupKey(r, isED)).bar} style={{ boxShadow: `inset 3px 0 0 ${grpColor.of(prodGroupKey(r, isED)).bar}` }}>
                    <input type="checkbox" checked={sel.has(r.id)} readOnly
                      className="pointer-events-none" />
                  </td>
                  {/* 품번(프로젝트)은 편집 모달 진입점이라 행 선택에서 뺀다 */}
                  {isED ? (
                    <>
                      <td className="px-2 py-2">
                        {r.part
                          ? <span className={`px-1.5 py-0.5 rounded text-[11px] font-bold ${partColor(r.part)}`}>{r.part}</span>
                          : <span className="text-slate-300">-</span>}
                      </td>
                      <td className="px-2 py-2 text-slate-600 text-left max-w-[110px] overflow-hidden text-ellipsis whitespace-nowrap" title={r.part2}>{r.part2 || '-'}</td>
                      <td className="px-2 py-2 text-slate-600 text-left max-w-[110px] overflow-hidden text-ellipsis whitespace-nowrap" title={r.part3}>{r.part3 || '-'}</td>
                      <td data-no-select
                        className="px-2 py-2 text-slate-700 text-left max-w-[180px] overflow-hidden text-ellipsis whitespace-nowrap cursor-pointer hover:text-indigo-600"
                        title={r.pn} onClick={() => openEdit(r)}>
                        {r.pn}
                      </td>
                    </>
                  ) : (
                    <>
                      <td data-no-select className="px-2 py-1.5 font-mono text-slate-700 text-left cursor-pointer hover:text-indigo-600"
                        onClick={() => openEdit(r)}>
                        {r.pn}{isTpRow(r)
                          ? <span data-tp-badge className="ml-1 px-1.5 py-0.5 rounded bg-fuchsia-100 text-fuchsia-700 text-[11px] font-bold align-middle font-sans" title="3rd party 발주 건 — PO 한 줄이 한 줄 (호기 칸 = 수량)">{r.company}</span>
                          : !isMainRow(r.pn, csCode) && <span className="ml-1 px-1 rounded bg-slate-100 text-slate-400 text-[11px] font-bold align-middle">sub</span>}
                        <div className={`font-sans text-[11px] text-slate-500 truncate ${isVM ? 'max-w-[104px]' : 'max-w-[150px]'}`} title={r.name}>{r.name}</div>
                      </td>
                    </>
                  )}
                  <td className="px-1 py-2 font-mono font-bold text-indigo-600">{r.hogi || '-'}</td>
                  {/* 어느 발주 건인지 — Sub Assy 에서 특히 필요하다 */}
                  <td className="px-2 py-2 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                    {r.po_number || <span className="text-slate-300">-</span>}
                    {r._po_src === 'order' && <span data-po-src-order title="수주대장(직접 등록 · PDF)에만 있는 PO — PO 엑셀에 들어오면 그 PO 에 붙습니다" className="ml-1 px-1 py-px rounded bg-sky-50 text-sky-600 text-[9.5px] font-sans font-bold">수주대장</span>}
                    {r._plan_exc && <PlanBadge plan={r._plan_exc} changes={r._po_changes} since={false} className="ml-1" />}
                    <div className="text-slate-400">
                    {(() => {
                      // SREV / BREV.
                      //   BREV = PO 발행 시점 Rev (제작은 최소 BREV 까지) · SREV = 지금 고객사 Rev (바뀔 수 있다)
                      //   둘이 다르면 「도면 Rev 확인」 — 눈에 잘 띄게 빨강 (생산 전광판과 같은 기준)
                      const sv = (r.rev || '').trim()
                      const bv = (r.brev || '').trim()
                      const same = sv && bv && sv.toUpperCase() === bv.toUpperCase()
                      const cls = !sv || !bv ? 'text-slate-400'
                                : same       ? 'text-slate-500'
                                             : 'text-rose-600'
                      return (
                        <span className={`inline-flex items-baseline gap-0.5 font-bold font-mono ${cls}`}
                          title={!sv || !bv ? 'SREV 또는 BREV 가 아직 없습니다'
                                 : same ? 'SREV·BREV 같음'
                                 : `PO 발행 Rev(BREV) ${bv} → 지금 SREV ${sv} — 제작은 최소 BREV, 도면 Rev 확인`}>
                          <span>{sv || '-'}</span>
                          <span className="opacity-40">/</span>
                          <span>{bv || '-'}</span>
                          {!same && sv && bv && <span className="ml-0.5 text-[11px]">⚠</span>}
                        </span>
                      )
                    })()}
                    </div>
                  </td>
                  <td data-no-select className="px-2 py-2"><select value={r.status || 'PO접수'} onChange={e => toggleMut.mutate({ id: r.id, field: 'status', value: e.target.value })} onClick={e => e.stopPropagation()} className={`px-1.5 py-0.5 rounded-full text-[11px] font-bold border-0 cursor-pointer focus:outline-none focus:ring-1 focus:ring-indigo-400 ${STATUS_COLOR[r.status] || 'bg-slate-100 text-slate-500'}`}>{statusOpts.map(o => <option key={o} value={o}>{o}</option>)}</select></td>
                  <td className={`px-2 py-2 font-semibold whitespace-nowrap ${r.status === '완료' || r.status === '현장작업' ? 'text-slate-400' : ddayCls(dday(r.req_date))}`}>
                    <span className="inline-flex items-center gap-1">
                      {ymd(r.req_date) || '미정'}
                      {(() => { const t = r.status === '완료' ? null : delayTag(r.changes, r.req_date); if (!t) return null
                        return <span
                          title={`지난주 대비 ${t.diff>0?'밀림':'당겨짐'} · ${t.base} → ${String(r.req_date).slice(0,10)}${t.cnt>1?` (${t.cnt}회 변경)`:''}`}
                          className={`px-1 rounded text-[11px] font-bold ${t.diff>0?'bg-amber-100 text-amber-700':'bg-red-100 text-red-600'}`}>
                          {t.diff>0?`+${t.diff}일`:`${t.diff}일`}</span> })()}
                    </span>
                  </td>
                  {isMainRow(r.pn, csCode) && !isTpRow(r) ? (<>
                  {/* 가공물 입고예정 — 날짜없으면 입력, 있으면 완료토글 */}
                  <DateCell row={r} dateField="arrival_date" doneField="machine_recv" done={r.machine_recv} doneColor="amber"
                    onDate={(v) => toggleMut.mutate({ id: r.id, field: 'arrival_date', value: v || null })}
                    onToggle={(v) => toggleMut.mutate({ id: r.id, field: 'machine_recv', value: v })} />
                  {isVM ? (
                    /* VM 제작완료 — 누르면 완료 · 상태 자동 「품질검수」 (v4.116.0) */
                    <td data-no-select data-vm-made className="px-2 py-2 border-l border-slate-100 cursor-pointer text-center" onClick={() => toggleMut.mutate({ id: r.id, field: 'elec_recv', value: !r.elec_recv })}>
                      {r.elec_recv ? <span className="text-violet-600 font-semibold">✔ 완료</span> : <span className="text-slate-300 hover:text-violet-500">완료</span>}
                    </td>
                  ) : (<>
                  {/* 전장>하네스 불출 (토글) */}
                  <td data-no-select className="px-2 py-2 border-l border-slate-100 cursor-pointer text-center" onClick={() => toggleMut.mutate({ id: r.id, field: 'harness_recv', value: !truthy(r.harness_recv) })}>
                    {truthy(r.harness_recv) ? <span className="text-teal-600 font-semibold">✔ 불출</span> : <span className="text-slate-300 hover:text-teal-500">불출</span>}
                  </td>
                  {/* 전장>부품 불출 (토글) */}
                  <td data-no-select className="px-2 py-2 cursor-pointer text-center" onClick={() => toggleMut.mutate({ id: r.id, field: 'part_issue', value: !truthy(r.part_issue) })}>
                    {truthy(r.part_issue) ? <span className="text-blue-600 font-semibold">✔ 불출</span> : <span className="text-slate-300 hover:text-blue-500">불출</span>}
                  </td>
                  {/* 전장 완료예정 — MD 역산 자동, ✎로 수동 고정(elec_done), 클릭=완료 */}
                  <AutoDateCell auto={calcElec(r)} manual={r.elec_done} done={r.elec_recv}
                    onDate={(v) => toggleMut.mutate({ id: r.id, field: 'elec_done', value: v || null })}
                    onToggle={(v) => toggleMut.mutate({ id: r.id, field: 'elec_recv', value: v })} />
                  </>)}
                  {/* 품질 완료요청 — 역산, 클릭=완료 (VM 은 박스 검수가 다 합격이어도 완료) */}
                  <td data-no-select className="px-2 py-2 border-l border-slate-100 cursor-pointer text-center" onClick={() => toggleMut.mutate({ id: r.id, field: 'quality_recv', value: !truthy(r.quality_recv) })}>
                    {truthy(r.quality_recv) || (isVM && qcSetup && stagesOf(r, 'VM', qcLatest).allPass)
                      ? <span className="text-rose-600 font-bold">✔ 완료</span>
                      : <span className="text-slate-500 hover:text-rose-500">{md(calcQuality(r)) || '—'}</span>}
                  </td>
                  </>) : (<>
                  {/* sub assy: 진행상태만 관리 — 일정셀은 참고표시 */}
                  <td className="px-2 py-2 border-l border-slate-100 text-center text-slate-300">{md(r.arrival_date) || '—'}</td>
                  {isVM ? <td className="px-2 py-2 border-l border-slate-100 text-center text-slate-300">{r.elec_recv ? '✔' : '—'}</td> : (<>
                  <td className="px-2 py-2 border-l border-slate-100 text-center text-slate-300">{truthy(r.harness_recv) ? '✔' : '—'}</td>
                  {/* 전장 불출 — sub assy · 3rd party 도 체크 (v4.151.0) · 수주대장 「자재불출」과 연결 (연결된 수주 줄이 「📦 불출 ✔」) */}
                  <td data-no-select data-sub-part-issue={r.id} className="px-2 py-2 cursor-pointer text-center" title="전장 자재 불출 — 수주대장 자재불출과 연결됩니다"
                    onClick={() => toggleMut.mutate({ id: r.id, field: 'part_issue', value: !truthy(r.part_issue) })}>
                    {truthy(r.part_issue) ? <span className="text-blue-600 font-semibold">✔ 불출</span> : <span className="text-slate-300 hover:text-blue-500">불출</span>}
                  </td>
                  <td className="px-2 py-2 text-center text-slate-300">{md(r.elec_done) || '—'}</td>
                  </>)}
                  {/* 품질 검수 — sub assy · 3rd party 도 체크 (v4.151.0) */}
                  <td data-no-select data-sub-quality={r.id} className="px-2 py-2 border-l border-slate-100 cursor-pointer text-center" title="품질 검수 완료"
                    onClick={() => toggleMut.mutate({ id: r.id, field: 'quality_recv', value: !truthy(r.quality_recv) })}>
                    {truthy(r.quality_recv) ? <span className="text-rose-600 font-bold">✔ 완료</span> : <span className="text-slate-300 hover:text-rose-500">검수</span>}
                  </td>
                  </>)}
                  {/* VM 자재 상태 — 눌러서 바로 바꾼다 */}
                  {vmCols && (() => { const need = new Set(vmBoxesNeeded(r)); return VM_MAT.map(([k, l]) => { const v = r.vm?.[k] || ''; return (<Fragment key={k}>
                    <td data-no-select data-vm-mat={k} className="px-1 py-2 text-center border-l border-slate-100">
                      <select value={v} onClick={e => e.stopPropagation()}
                        onChange={e => setVmMat(r, k, e.target.value)}
                        className={`px-1 py-0.5 rounded text-[11px] font-bold border-0 cursor-pointer appearance-none text-center focus:outline-none focus:ring-1 focus:ring-indigo-400 ${VM_MAT_CLS[v] || 'bg-transparent text-slate-300'}`}>
                        {VM_MAT_OPTS.map(o => <option key={o} value={o}>{o || '—'}</option>)}
                      </select>
                    {/* 박스 검수 (v4.116.0) — 자재 칸이 비면 검수 대상 아님(—) · 그래도 누를 수 있음 */}
                    <div data-vm-qc={k} className="mt-0.5 rounded bg-violet-50/50">
                      <QcCell testId={`${r.id}|${k}`} title={`${r.hogi || ''} · ${l} 검수`} cur={qcLatest.get(qcKey(r.id, k))} hist={qcHist.get(qcKey(r.id, k))}
                        need={need.has(k)} disabled={!qcSetup} disabledWhy="검수 기록 표가 아직 없습니다 — 생산관리_검수_반영_261029.sql 실행 필요"
                        onSave={(res, memo) => saveQc(r, k, res, memo)} />
                    </div>
                    </td>
                  </Fragment>) }) })()}
                  {/* 비고 — 로컬 작업·외주 입고 시기 등. 눌러서 바로 적는다. */}
                  <td data-no-select className="px-1 py-2 border-l border-slate-100 text-left max-w-[120px]">
                    <input title={memoDraft[r.id] ?? r.memo ?? ''} value={memoDraft[r.id] ?? r.memo ?? ''}
                      onClick={e => e.stopPropagation()}
                      onChange={e => setMemoDraft(m => ({ ...m, [r.id]: e.target.value }))}
                      onBlur={e => {
                        const v = e.target.value
                        if (v !== (r.memo || '')) toggleMut.mutate({ id: r.id, field: 'memo', value: v || null })
                        setMemoDraft(m => { const n = { ...m }; delete n[r.id]; return n })
                      }}
                      placeholder="—"
                      className={`${isVM ? 'w-20' : 'w-full'} px-1 py-0.5 text-[11px] bg-transparent border-0 border-b border-transparent hover:border-slate-200 focus:border-indigo-400 focus:outline-none`} />
                  </td>
                  <td className="px-2 py-2 border-l border-slate-100">
                    {Array.isArray(r.missing_parts) && r.missing_parts.length > 0
                      ? <span className="px-1.5 py-0.5 rounded-full bg-red-50 text-red-600 text-[11px] font-bold">{r.missing_parts.length}건</span>
                      : <span className="text-slate-200">—</span>}
                    <div className="truncate max-w-[70px] mx-auto text-[11px] font-semibold text-slate-600" title={r.manager || ''}>{r.manager || ''}</div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          )}
          </>)}
        </div>
        </>}

      {/* 편집 모달 */}
      {edit && (
        <div className="fixed inset-0 z-50 bg-black/30 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-lg max-h-[90vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
            <div className="px-5 py-3 border-b border-slate-100 flex items-center justify-between sticky top-0 bg-white">
              <h3 className="text-sm font-bold text-slate-800">{edit.id ? '호기 편집' : '호기 추가'}</h3>
              <span className="ml-auto mr-2">{edit.id && edit.pn && !isVM && <DocRequestButton small label="📎 도면 · BOM 요청"
                preset={{ kind: '도면', part_no: String(edit.pn || ''), customer_code: String(csCode || '').toUpperCase(), rev: edit.rev || '', ref: `호기 ${edit.hogi || ''}`.trim(), source: 'prod' }} />}</span>
              <button onClick={() => setEdit(null)} className="text-slate-400 hover:text-slate-600">✕</button>
            </div>
            <div className="p-5 space-y-3 text-sm">
              <div className="grid grid-cols-2 gap-3">
                <Field label={isVM ? '구분' : '품번'}><input value={edit.pn} onChange={e => setEdit(s => ({ ...s, pn: e.target.value }))} className="inp" /></Field>
                <Field label={isVM ? '프로젝트' : '호기'}><input value={edit.hogi} onChange={e => setEdit(s => ({ ...s, hogi: e.target.value }))} placeholder={isVM ? 'EM3A70' : '#14'} className="inp" /></Field>
              </div>
              <Field label={isVM ? '구성' : 'PD명'}><input value={edit.name} onChange={e => setEdit(s => ({ ...s, name: e.target.value }))} className="inp" /></Field>
              <div className="grid grid-cols-3 gap-3">
                <Field label="CCN"><input value={edit.ccn || ''} onChange={e => setEdit(s => ({ ...s, ccn: e.target.value }))} className="inp" /></Field>
                <Field label="REV"><input value={edit.rev || ''} onChange={e => setEdit(s => ({ ...s, rev: e.target.value }))} className="inp" /></Field>
                {isED && (
                  <Field label="구분"><input value={edit.part || ''} onChange={e => setEdit(s => ({ ...s, part: e.target.value }))} placeholder="EUV · H2D · MFM" className="inp" /></Field>
                )}
                <Field label="상태">
                  <select value={edit.status} onChange={e => setEdit(s => ({ ...s, status: e.target.value }))} className="inp">
                    {statusOpts.map(o => <option key={o}>{o}</option>)}
                  </select>
                </Field>
              </div>
              {isED ? (
                // v4.295.0 (요청서 2번) — Edwards 납기는 고치지 않는다: 수주대장 PO 납기(수정 발주서)를 따라감
                <Field label="📅 납기 (수주대장 PO 납기 · 고칠 수 없음)">
                  <p className="inp bg-slate-50 text-slate-600" data-ed-due-ro>{edit.req_date ? String(edit.req_date).slice(0, 10) : '—'}{edit.due_fix ? <span className="ml-2 text-[11px] text-slate-400">예전 확정 납기 {String(edit.due_fix).slice(0, 10)}</span> : null}</p>
                </Field>
              ) : null}
              {isED ? (dueHistory(edit).length > 0 ? (
                // v4.296.0 (요청서 3번) — 수주대장 납기 변경 이력 (이전값 → 새값 · 일시)
                <div className="-mt-1 rounded-lg bg-amber-50/60 px-3 py-2" data-ed-due-hist>
                  <p className="text-[11px] font-bold text-amber-700 mb-0.5">납기 변경 이력 {dueHistory(edit).length}건</p>
                  <pre className="text-[11px] text-slate-600 whitespace-pre-wrap font-sans">{dueHistText([...dueHistory(edit)].reverse())}</pre>
                </div>
              ) : null) : <Field label="납품요청일"><input type="date" value={edit.req_date || ''} onChange={e => setEdit(s => ({ ...s, req_date: e.target.value }))} className="inp" /></Field>}
              <div className="rounded-lg bg-amber-50 p-3 space-y-2">
                <p className="text-xs font-bold text-amber-600">⚙ 가공물</p>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="발주일"><input type="date" value={edit.machine_date || ''} onChange={e => setEdit(s => ({ ...s, machine_date: e.target.value }))} className="inp" /></Field>
                  <Field label="입고예정일"><input type="date" value={edit.arrival_date || ''} onChange={e => setEdit(s => ({ ...s, arrival_date: e.target.value }))} className="inp" /></Field>
                </div>
              </div>
              <div className="rounded-lg bg-teal-50 p-3 space-y-2">
                <p className="text-xs font-bold text-teal-600">🧵 하네스</p>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="불출일"><input type="date" value={typeof edit.harness_issue === 'string' && edit.harness_issue.match(/^\d{4}-/) ? edit.harness_issue : ''} onChange={e => setEdit(s => ({ ...s, harness_issue: e.target.value }))} className="inp" /></Field>
                  <Field label="완료예정일"><input type="date" value={edit.harness_done || ''} onChange={e => setEdit(s => ({ ...s, harness_done: e.target.value }))} className="inp" /></Field>
                </div>
              </div>
              <div className="rounded-lg bg-violet-50 p-3 space-y-2">
                <p className="text-xs font-bold text-violet-600">⚡ 전장</p>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="불출일"><input type="date" value={typeof edit.part_issue === 'string' && edit.part_issue.match(/^\d{4}-/) ? edit.part_issue : ''} onChange={e => setEdit(s => ({ ...s, part_issue: e.target.value }))} className="inp" /></Field>
                  <Field label="완료요청일"><input type="date" value={edit.elec_done || ''} onChange={e => setEdit(s => ({ ...s, elec_done: e.target.value }))} className="inp" /></Field>
                </div>
              </div>
              {vmCols && (() => { const vv = edit.vm || {}; const setV = (k, v) => setEdit(s => ({ ...s, vm: { ...(s.vm || {}), [k]: v } })); return (
                <div data-vm-box className="rounded-lg bg-emerald-50 p-3 space-y-2">
                  <p className="text-xs font-bold text-emerald-700">📦 VM 진행</p>
                  <div className="flex gap-4 text-xs text-slate-600">
                    <label className="flex items-center gap-1.5"><input type="checkbox" checked={!!vv.mach_po} onChange={e => setV('mach_po', e.target.checked)} />가공물 발주</label>
                    <label className="flex items-center gap-1.5"><input type="checkbox" checked={!!vv.elec_po} onChange={e => setV('elec_po', e.target.checked)} />전장파트 발주</label>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <Field label="자재 입고일"><input type="date" value={vv.mat_in || ''} onChange={e => setV('mat_in', e.target.value || null)} className="inp" /></Field>
                    <Field label="하네스 요청일"><input type="date" value={vv.harness_req || ''} onChange={e => setV('harness_req', e.target.value || null)} className="inp" /></Field>
                    <Field label="전장팀 시작일"><input type="date" value={vv.elec_start || ''} onChange={e => setV('elec_start', e.target.value || null)} className="inp" /></Field>
                    <Field label="현장작업 완료일"><input type="date" value={vv.site_done || ''} onChange={e => setV('site_done', e.target.value || null)} className="inp" /></Field>
                  </div>
                </div>) })()}
              <Field label="담당자"><input value={edit.manager || ''} onChange={e => setEdit(s => ({ ...s, manager: e.target.value }))} placeholder="담당자명" className="inp" /></Field>

              {/* 미불출 자재 — 불출했으나 빠진 품목을 직접 적어둔다.
                  여기 적은 것이 생산 전광판에 부족 자재로 표시된다. */}
              <div className="rounded-lg bg-rose-50 p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-bold text-rose-600">
                    ⚠ 미불출 자재
                    {Array.isArray(edit.missing_parts) && edit.missing_parts.length > 0 &&
                      <span className="ml-1.5 font-normal text-rose-400">{edit.missing_parts.length}건</span>}
                  </p>
                  <button onClick={() => setEdit(s => ({
                      ...s,
                      missing_parts: [...(s.missing_parts || []),
                        { pn: '', name: '', maker: '', makerPn: '', qty: '', date: '' }],
                    }))}
                    className="px-2 py-0.5 text-[11px] font-bold rounded border border-rose-300 text-rose-600 bg-white hover:bg-rose-100">
                    ＋ 추가
                  </button>
                </div>

                {(edit.missing_parts || []).map((mp, i) => (
                  <div key={i} className="rounded border border-rose-200 bg-white p-2 space-y-1.5">
                    <div className="flex items-start gap-1.5">
                      <input value={mp.pn || ''}
                        onChange={e => setMP(i, { pn: e.target.value })}
                        onBlur={e => lookupPart(i, e.target.value)}
                        placeholder="품번"
                        className="w-32 px-2 py-1 text-xs font-mono border border-slate-200 rounded" />
                      <input value={mp.name || ''}
                        onChange={e => setMP(i, { name: e.target.value })}
                        placeholder="품명 (자동 조회)"
                        className="flex-1 min-w-0 px-2 py-1 text-xs border border-slate-200 rounded" />
                      <button onClick={() => setEdit(s => ({
                          ...s, missing_parts: (s.missing_parts || []).filter((_, k) => k !== i),
                        }))}
                        className="text-slate-300 hover:text-rose-500 px-1 text-sm">✕</button>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <input value={mp.maker || ''}
                        onChange={e => setMP(i, { maker: e.target.value })}
                        placeholder="제조사"
                        className="w-28 px-2 py-1 text-[11px] border border-slate-200 rounded" />
                      <input value={mp.makerPn || ''}
                        onChange={e => setMP(i, { makerPn: e.target.value })}
                        placeholder="제조사품번"
                        className="flex-1 min-w-0 px-2 py-1 text-[11px] font-mono border border-slate-200 rounded" />
                      <input value={mp.qty || ''} type="number"
                        onChange={e => setMP(i, { qty: e.target.value })}
                        placeholder="수량"
                        className="w-16 px-2 py-1 text-xs text-right font-bold border border-slate-200 rounded" />
                      <input value={mp.date || ''} type="date"
                        onChange={e => setMP(i, { date: e.target.value })}
                        title="입고 예정일"
                        className="w-32 px-1.5 py-1 text-[11px] border border-slate-200 rounded" />
                    </div>
                  </div>
                ))}

                {(!edit.missing_parts || edit.missing_parts.length === 0) && (
                  <p className="text-[11px] text-rose-400">
                    불출 시 빠진 자재를 적어두면 생산 전광판에 표시됩니다.
                  </p>
                )}
              </div>
            </div>
            <div className="px-5 py-3 border-t border-slate-100 flex justify-end gap-2 sticky bottom-0 bg-white">
              <button onClick={() => setEdit(null)} className="px-4 py-2 text-sm rounded-lg border border-slate-200 text-slate-500">취소</button>
              <button onClick={() => saveMut.mutate(edit)} disabled={saveMut.isPending || !edit.pn}
                className="px-4 py-2 text-sm font-bold rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-40">{saveMut.isPending ? <span className="inline-flex items-center gap-1.5"><Spin />저장 중…</span> : '저장'}</button>
            </div>
          </div>
        </div>
      )}
      {bulkMiss && (
        <BulkMissingModal rows={rows.filter(r => sel.has(r.id))} csCode={csCode} by={me?.name}
          onClose={() => setBulkMiss(false)} onDone={() => { setBulkMiss(false); setSel(new Set()) }} />
      )}
      {missRow && (
        <MissingModal row={missRow} saving={toggleMut.isPending} onClose={() => setMissRow(null)}
          onSave={(list) => toggleMut.mutate({ id: missRow.id, field: 'missing_parts', value: list }, { onSuccess: () => setMissRow(null) })} />
      )}
      {edPrint && <EdPrinter key={edPrint.n} rows={edPrint.rows} cond={edPrint.cond} onDone={() => setEdPrint(null)} />}
      {siteFor && (
        <SiteWorkModal pn={siteFor.pn} hogi={siteFor.hogi} w={edSite?.map?.get(siteKey(siteFor.pn, siteFor.hogi))} saving={siteMut.isPending}
          onClose={() => setSiteFor(null)} onSave={(v) => siteMut.mutate(v)} />
      )}
      {viewsEdit && edViews && (
        <ViewsModal views={edViews} add={viewsEdit.add} saving={viewsMut.isPending} onClose={() => setViewsEdit(null)} onSave={(v) => viewsMut.mutate(v)} />
      )}
      {posFor && (
        <EdPoModal title={posFor.title} rows={posFor.rows} poList={edPoList?.setup ? edPoList.map : null} orderIdx={edOrderIdx} mains={edMain?.list || null}
          state={edPoListErr ? 'err' : !edPoList ? 'loading' : edPoList.setup ? 'ok' : 'nosql'} err={edPoListErr?.message} onClose={() => setPosFor(null)} />
      )}
      {showMain && edMain && (
        <MainAssyModal list={edMain?.list || []} saved={!!edMain?.saved} seed={MAIN_ASSY_SEED} use={mainAssyUse(edMainLines)}
          canEdit={canMain} saving={edMainMut.isPending} onClose={() => setShowMain(false)} onSave={(l) => edMainMut.mutate(l)} />
      )}
      {showRules && (
        <RulesModal rules={edRules} defaults={DEFAULT_RULES} saving={rulesMut.isPending}
          projects={edProj?.projects || []} bomGroups={edBomGroups}
          extraKinds={[...new Set(rows.map(ruleKindOf).filter(k => k && !KINDS.includes(k)))]}
          items={[...new Set(rows.map(r => r.fc_item).filter(Boolean))]} unknown={fcUnknown}
          onClose={() => setShowRules(false)} onSave={(v) => rulesMut.mutate(v)} />
      )}
      <style>{`.inp{width:100%;padding:6px 10px;border:1px solid #e2e8f0;border-radius:8px;font-size:13px}.inp:focus{outline:none;border-color:#6366f1}`}</style>
    </>
  )
}

function Field({ label, children }) {
  return <label className="block"><span className="text-[11px] font-semibold text-slate-400 block mb-1">{label}</span>{children}</label>
}

// 하이브리드 날짜 셀: 날짜 없으면 입력기, 날짜 있으면 클릭 시 완료 토글
// dateField: arrival_date 등 (날짜) / doneField: machine_recv 등 (완료 bool)
// 칸반보드 — 상태 열로 드래그해서 상태 변경
function KanbanBoard({ rows, mdMap, onStatus, onOpen, showDone, statusOpts = STATUS_OPTS }) {
  const cols = showDone ? statusOpts : statusOpts.filter(o => o !== '완료')
  const byStatus = {}
  cols.forEach(c => byStatus[c] = [])
  rows.forEach(r => { (byStatus[r.status] || (byStatus[r.status] = [])).push(r) })
  return (
    <div className="flex gap-2 p-3 overflow-x-auto min-h-[420px] items-start">
      {cols.map(col => (
        <div key={col} className="flex-shrink-0 w-52 rounded-xl bg-slate-50 border border-slate-200"
          onDragOver={e => e.preventDefault()}
          onDrop={e => { e.preventDefault(); const id = e.dataTransfer.getData('text/plain'); if (id) onStatus(id, col) }}>
          <div className={`px-3 py-2 text-[11px] font-bold rounded-t-xl flex items-center justify-between ${STATUS_COLOR[col]}`}>
            <span>{col}</span><span className="opacity-60">{(byStatus[col] || []).length}</span>
          </div>
          <div className="p-1.5 space-y-1.5 max-h-[70vh] overflow-y-auto">
            {(byStatus[col] || []).map(r => {
              const t = delayTag(r.changes, r.req_date)
              return (
                <div key={r.id} draggable
                  onDragStart={e => e.dataTransfer.setData('text/plain', r.id)}
                  onClick={() => onOpen(r)}
                  className="bg-white rounded-lg border border-slate-200 px-2.5 py-2 cursor-grab active:cursor-grabbing hover:border-indigo-300 hover:shadow-sm">
                  <div className="flex items-center justify-between gap-1">
                    <span className="font-mono text-[11px] font-bold text-slate-700">{r.pn}</span>
                    <span className="font-mono text-[11px] font-bold text-indigo-600">{r.hogi}</span>
                  </div>
                  <div className="text-[11px] text-slate-400 truncate">{r.name}</div>
                  <div className="mt-1 flex items-center gap-1 flex-wrap">
                    <span className={`text-[11px] font-bold ${r.status === '완료' || r.status === '현장작업' ? 'text-slate-400' : ddayCls(dday(r.req_date))}`}>📦 {ymd(r.req_date) || '미정'}</span>
                    {t && <span title={`지난주 대비 · ${t.base} → ${String(r.req_date).slice(0,10)}`}
                      className={`px-1 rounded text-[11px] font-bold ${t.diff>0?'bg-amber-100 text-amber-700':'bg-red-100 text-red-600'}`}>
                      {t.diff>0?`+${t.diff}`:t.diff}일</span>}
                    {Number(mdMap?.[r.pn]) > 0 && <span className="text-[11px] text-violet-500 font-bold">{mdMap[r.pn]}MD</span>}
                    {Array.isArray(r.missing_parts) && r.missing_parts.length > 0 && <span className="text-[11px] px-1 rounded bg-red-50 text-red-500 font-bold">결품{r.missing_parts.length}</span>}
                  </div>
                </div>
              )
            })}
            {(byStatus[col] || []).length === 0 && <div className="py-6 text-center text-[11px] text-slate-300">여기로 드래그</div>}
          </div>
        </div>
      ))}
    </div>
  )
}

// 역산 자동날짜 셀: 자동값 표시(⚙), ✎로 수동고정, 클릭=완료토글
function AutoDateCell({ auto, manual, done, onDate, onToggle }) {
  const [editing, setEditing] = useState(false)
  const val = manual || auto
  if (done) {
    return <td data-no-select className="px-2 py-2 cursor-pointer text-center" onClick={() => onToggle(false)}>
      <span className="font-bold text-emerald-600">✔ 완료</span>
      {val && <span className="block text-[11px] text-slate-300">{String(val).slice(5, 10)}</span>}
    </td>
  }
  if (editing) {
    return <td className="px-2 py-2">
      <input type="date" autoFocus defaultValue={val ? String(val).slice(0, 10) : ''}
        onBlur={(e) => { onDate(e.target.value); setEditing(false) }}
        onKeyDown={(e) => { if (e.key === 'Enter') { onDate(e.target.value); setEditing(false) } if (e.key === 'Escape') setEditing(false) }}
        className="text-[11px] border border-indigo-300 rounded px-1 py-0.5 w-24" />
    </td>
  }
  return <td data-no-select className="px-2 py-2 cursor-pointer text-center group" onClick={() => onToggle(true)}>
    <span className="inline-flex items-center gap-1">
      <span className={manual ? 'text-slate-600 font-semibold' : 'text-slate-400'}>{val ? String(val).slice(5, 10) : '—'}</span>
      {!manual && val && <span className="text-[8px] text-indigo-300 font-bold" title="MD 역산 자동값">자동</span>}
      <button type="button" title={manual ? '수동값 수정 (비우면 자동 복귀)' : '수동 고정'}
        onClick={(e) => { e.stopPropagation(); setEditing(true) }}
        className="text-[11px] text-slate-300 hover:text-indigo-600 px-0.5">✎</button>
    </span>
    <span className="block text-[8px] text-slate-300 group-hover:text-emerald-400">클릭=완료</span>
  </td>
}

function DateCell({ row, dateField, doneField, done, onDate, onToggle, doneColor = 'emerald' }) {
  const [editing, setEditing] = useState(false)
  const dateVal = row[dateField]
  const colorMap = { emerald: 'text-emerald-600', amber: 'text-amber-600' }

  if (done) {
    return <td data-no-select className="px-2 py-2 border-l border-slate-100 cursor-pointer text-center" onClick={() => onToggle(false)}>
      <span className={`font-bold ${colorMap[doneColor]}`}>✔ 완료</span>
      {dateVal && <span className="block text-[11px] text-slate-300">{String(dateVal).slice(5, 10)}</span>}
    </td>
  }
  if (editing) {
    return <td className="px-2 py-2 border-l border-slate-100">
      <input type="date" autoFocus defaultValue={dateVal ? String(dateVal).slice(0, 10) : ''}
        onBlur={(e) => { onDate(e.target.value); setEditing(false) }}
        onKeyDown={(e) => { if (e.key === 'Enter') { onDate(e.target.value); setEditing(false) } if (e.key === 'Escape') setEditing(false) }}
        className="text-[11px] border border-indigo-300 rounded px-1 py-0.5 w-24" />
    </td>
  }
  // 날짜 있으면: 클릭=완료 토글 · ✎=날짜 수정 (비우고 확정하면 날짜 삭제)
  if (dateVal) {
    return <td data-no-select className="px-2 py-2 border-l border-slate-100 cursor-pointer text-center group" onClick={() => onToggle(true)}>
      <span className="inline-flex items-center gap-1">
        <span className="text-slate-500 group-hover:text-emerald-600">{String(dateVal).slice(5, 10)}</span>
        <button type="button" title="날짜 수정"
          onClick={(e) => { e.stopPropagation(); setEditing(true) }}
          className="text-[11px] text-slate-300 hover:text-indigo-600 px-0.5">✎</button>
      </span>
      <span className="block text-[8px] text-slate-300 group-hover:text-emerald-400">클릭=완료 · ✎=수정</span>
    </td>
  }
  // 날짜 없으면: 클릭 시 입력
  return <td data-no-select className="px-2 py-2 border-l border-slate-100 cursor-pointer text-center text-slate-300 hover:text-indigo-500" onClick={() => setEditing(true)}>
    + 날짜
  </td>
}
