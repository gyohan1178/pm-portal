import { EmptyRow } from '../../components/ui/EmptyState'
import { KpiCard } from '../../components/ui/Kpi'
// 📨 수주대장 — 전장 고객사 PO 를 접수부터 확인 · 회신 · 납품까지
//
//   v4.87.0  PDF 접수 · 변경 이력 · 회신 · AX PO 파일 반영
//   v4.88.0  품번별(납기순) 기본 화면 · 줄 단위 회신 · 발주 단가 · 예상 매출 · 부서로 화면 구분
//   v4.89.0  화면 정리(두 줄 셀 · 상태 한 칸 · D-day) · AXCELIS CCN · 납품처 · 납기 지남 지표
//   v4.90.0  CSK 발주 예정(Plnd order number) — 실제 발주서가 오면 그 PO 로 옮김 · 열 너비 끌어서 조절
//            협력사 불출일(release_date) — 납기(고객사 납품일)와 따로. Edwards 엑셀 「납품 요청일」
//   v4.104.0 표 모양 먼저(스켈레톤) · 지표 ⓘ 설명 · 회신 · 납품 · 특이사항 확인 6초 되돌리기 · PO 삭제 확인 창 · 회신 칸 안내 · 처음 안내(영업)
//   구매자재 부서: 회신 입력 · 납품 표시 · PO 파일 반영 / 그 밖: 회신 결론만 · 납품 표시 (v4.107.0, 고칠 권한이 있는 사람)
import { useState, useMemo, useEffect, useRef, useDeferredValue, lazy, Suspense } from 'react'
import PageHead from '../../components/PageHead'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useSearchParams, Link, useNavigate } from 'react-router-dom'
import { fetchFaLineMap, designateFa, faKindOfOrder } from '../../lib/orderFa'
import { supabase } from '../../lib/supabase'
import { useMyProfile, canEdit, isPurchasing } from '../../hooks/useProfile'
import { useResizableColumns } from '../../hooks/useResizableColumns'
import { logActivity } from '../../lib/activityLog'
import { toastError, toastSuccess } from '../../lib/toast'
import { todayISO, kst, kstDT } from '../../lib/utils'
import { fetchQuoteMarginCfg, QUOTE_CFG_KEY } from '../../lib/quoteSettings'
import { queryRetry, queryRetryDelay } from '../../lib/netStatus'
import { fetchLineProdMap } from '../../lib/prodTargets'
import {
  setLineRev,
  ORDER_CUSTOMERS, orderCustName, orderCustKey, fetchOrders, fetchOrdersFast, fetchOrderLinesFull, fetchOrderMoney, stageOf, lineState, bizDaysSince, axSyncPreview, axSyncRun,
  replyLines, markDelivered, syncCskProdDone, cskPlndsOf, cskProdMsg, setReleaseDate, setDueDates, DUE_FIELDS, restoreLineFields, REPLY_FIELDS, DLV_FIELDS, ODD_FIELDS, replyTextOf, FIELD_LABEL, SOURCE_LABEL, mgmtNoOf, packOf, oddsOf, ODD_PRICE_PCT, okOddLines, ODD_OK_SQL_HINT, NOTE_SQL_HINT,
} from '../../lib/orderIntake'
import { LATE_REASONS, LATE_NONE, LATE_TONE, LATE_OWNER, fetchLateMap, setLateReason, lateSummary, confirmOrders, unconfirmOrders } from '../../lib/orderLate'
import { parseAxPoWorkbook } from '../../lib/axPoFile'
import { SkelBar, SkeletonRows, SkeletonCards } from '../../components/ux/Skeleton'
import { useConfirm } from '../../components/ux/ConfirmDialog'
import { useUndoSnack } from '../../components/ux/UndoSnack'
import InfoTip from '../../components/ux/InfoTip'
import Spin from '../../components/ux/Spin'
import { useCoach } from '../../components/ux/CoachMarks'
import OrderUpload from './OrderUpload'
const OrderMrModal = lazy(() => import('./OrderMrModal'))
import { mrTagOf, fetchOrderMrMap } from '../../lib/orderMr'
import OrderEntry, { downloadTemplate } from './OrderEntry'
import { runEdAfterOrder } from '../../lib/edAfterOrder'
import { loadMainAssy, hogiMains, hogiHead, hasHogi, withHogi, HOGI_HELP } from '../../lib/edMainAssy'
import { cacheGet, cacheSet, cacheDel } from '../../lib/localCache'
import { KINDS, KIND_SHORT, KIND_TONE, kindOf, isTempPo, CANCEL_REASONS, cancelLines, uncancelLines, promotePo, renamePo, setSlipNo } from '../../lib/orderEntry'
// AX PO 엑셀 — 고객사 PO · 생산관리 · 수주대장을 한 번에 (v4.101.0). 엑셀 읽기가 무거워 누를 때만 받는다
const CustomerPOUpload = lazy(() => import('./CustomerPOUpload'))
const EcountMatch = lazy(() => import('./EcountMatch'))
const OrderCleanup = lazy(() => import('./OrderCleanup'))
// PO 자재 점검 (v4.199.0) — BOM 전개 · 부족 확인 후 바로 회신. 누를 때만 받는다
const PoMatCheck = lazy(() => import('./PoMatCheck'))

const fmt = (v) => (v == null || v === '' ? '—' : Number(v).toLocaleString('ko-KR', { maximumFractionDigits: 2 }))
const won = (v) => `₩${Math.round(v || 0).toLocaleString('ko-KR')}`
const md = (d) => (d ? kst(d).slice(5, 10).replace('-', '/') : '—')
const ts = (t) => kstDT(t)
const isUsd = (o) => o.currency === 'USD' || o.ccn === 'B'
const amountOf = (l) => (+l.qty || 0) * (+l.unit_price || 0)
// 보기 · 함수(SQL)가 아직 없다는 오류인가 — 이때만 예전 방식(전부 받기)으로 (v4.182.2)
const noViewErr = (e) => !!e && (['42P01', '42883', 'PGRST202', 'PGRST205'].includes(e.code) || /does not exist|schema cache|Could not find the (table|function)/i.test(e.message || ''))
const money = (o, v) => (isUsd(o) ? `$${fmt(Math.round(v * 100) / 100)}` : won(v))
const dayDiff = (d) => (d ? Math.round((new Date(d) - new Date(todayISO())) / 86400000) : null)

const REPLY = {
  가능: ['bg-emerald-50 text-emerald-700', '가능'],
  조건부: ['bg-amber-50 text-amber-700', '조건부'],
  불가: ['bg-red-50 text-red-600', '불가'],
}
const KPI_TONE = {
  red: ['bg-red-50/70 border-red-100', 'text-red-600'], amber: ['bg-amber-50/70 border-amber-100', 'text-amber-600'],
  violet: ['bg-violet-50/70 border-violet-100', 'text-violet-600'], green: ['bg-emerald-50/70 border-emerald-100', 'text-emerald-700'],
}

// 확인 기한 (v4.198.0) — 이 날부터 「미확인」(빨강). 그 전은 「확인 예정」(회색, 지표 숫자에서 빠짐)
//   Edwards: 불출 기준(납기 − 35일, EUV 기준 · H2D 는 20일이라 더 늦음) 2주 전 = 납기 − 49일
//   기타(남일 · 두웰 등 Edwards 협력사): 납기 − 28일
//   그 밖(AXCELIS · VM · CSK) · 납기 없는 줄: 예전처럼 등록 1영업일 뒤 바로
//   PO 확인은 PO 단위라 숫자도 PO 로 센다 — Edwards 발주서는 PO 하나에 품목이 20줄 넘게 들어온다
export const CONFIRM_LEAD = { ED: 49, ETC: 28 }
const ymdMinus = (ymd, n) => { const d = new Date(String(ymd).slice(0, 10) + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10) }
export const confirmFrom = (l) => { const n = CONFIRM_LEAD[l.o?.customer_code]; return n && l.due_date ? ymdMinus(l.due_date, n) : null }
// 한 단계 (v4.199.0) — 「확인」 단계 없이 회신이 곧 확인. 미확인 = 회신 없는 줄 · 11월 1일 등록 PO 부터 (그 전 PO 는 「11월 전 회신 없음」으로 따로)
export const CONFIRM_START = '2026-11-01'
const regDay = (o) => (o.registered_at ? kst(o.registered_at).slice(0, 10) : '')
const noReplyBase = (l) => l.st.live && !l.o.migrated && !l.o.planned && !l.reply
const notConfirmed = (l) => noReplyBase(l) && regDay(l.o) >= CONFIRM_START && bizDaysSince(l.o.registered_at) >= 1
const confirmSoon = (l, today = todayISO()) => { const f = confirmFrom(l); return !f || today >= f }

// 줄 상태 — 한 칸으로 (회신 결론은 옆 「구매자재 회신」 칸에)
function statusOf(l) {
  if (l.st.cancelled) return ['취소', 'bg-slate-100 text-slate-400']
  if (l.st.delivered) return ['납품 완료', 'bg-emerald-50 text-emerald-700']
  if (l.st.partDelivered) return ['일부 납품', 'bg-blue-50 text-blue-700']
  if (l.st.planned) return ['발주 예정', 'bg-violet-50 text-violet-700']
  if (l.reply) return ['납품 대기', 'bg-slate-100 text-slate-600']
  if (!l.o.migrated && regDay(l.o) < CONFIRM_START) return ['회신 없음', 'bg-slate-100 text-slate-500']
  if (!l.o.migrated && !confirmSoon(l)) return ['확인 예정', 'bg-slate-100 text-slate-500']
  return ['확인 대기', 'bg-red-50 text-red-600']
}

// 지표 · 보기 조건 — 지표 숫자 · 목록 · 고객사 버튼 숫자가 같은 기준을 쓰도록 한 곳에 (v4.90.4)
const KPI_PICK = {
  unconfirmed: (l, today) => notConfirmed(l) && confirmSoon(l, today),
  unconfLater: (l, today) => notConfirmed(l) && !confirmSoon(l, today),
  waiting: (l) => l.st.live && !l.reply,
  oldNoReply: (l) => noReplyBase(l) && regDay(l.o) < CONFIRM_START,
  risk: (l) => l.st.live && (l.reply === '조건부' || l.reply === '불가'),
  late: (l, today) => l.st.live && !!l.due_date && l.due_date < today,
  noPrice: (l) => !l.st.cancelled && !(+l.unit_price > 0),
  odd: (l) => l.st.live && !!l.odd,
}
const inView = (view, l) => (view === 'live' ? l.st.live : view === 'po' ? l.st.live && !l.st.planned
  : view === 'plan' ? l.st.live && l.st.planned : view === 'temp' ? l.st.live && isTempPo(l.o)
  : view === 'done' ? l.st.delivered && !l.st.cancelled : view === 'cancel' ? l.st.cancelled : true)
// 누가 등록했는지 (v4.103.0) — 엑셀로 옮긴 옛 PO 는 「이관」으로만 보인다
const regBy = (o) => (!o || o.migrated ? '' : String(o.registered_name || '').trim() === '엑셀 이관' ? '' : String(o.registered_name || '').trim())
const regTitle = (o) => `등록 ${regBy(o) || (o?.migrated ? '이관' : '—')} · ${kstDT(o?.registered_at)}`
// AX PO 엑셀로 들어온 새 PO 도 진행 중이면 센다 (v4.228.0) — 지난 일로 들인 것(이관)만 뺀다
const isMonthPo = (o, month) => kst(o.registered_at).slice(0, 7) === month && !o.migrated && !['ax_import', 'excel'].includes(o.source)

// 열 너비 — 머리글 오른쪽 끝을 끌어 조절 (사람마다 이 브라우저에 기억) · 다른 화면 표와 같은 방식
//   v4.259.0 — 한 줄에 최대 2행 · 노트북(1366)에서 가로로 안 밀리게 좁힘 (기억하는 이름도 바꿔 예전 넓은 값이 안 남게)
const LINE_COLS = [['chk', 32], ['due', 128], ['cust', 100], ['po', 150], ['pn', 176], ['qty', 72], ['amt', 98], ['st', 204], ['reply', 124]]
const PO_COLS = [['po', 150], ['cust', 110], ['items', 316], ['due', 118], ['amt', 118], ['reply', 150], ['reg', 90]]
function Th({ k, rz, className = '', children }) {
  return (
    <th className={`relative px-2 py-2.5 font-bold whitespace-nowrap overflow-hidden ${className}`}>
      {children}
      {k && <span onMouseDown={(e) => rz.startResize(e, k)} title="끌어서 너비 조절" data-resize={k}
        className="absolute right-0 top-0 h-full w-2 cursor-col-resize hover:bg-violet-300/70 transition-colors" style={{ userSelect: 'none' }} />}
    </th>
  )
}
function ColGroup({ cols, rz }) { return <colgroup>{cols.map(([k, d]) => <col key={k} style={{ width: (rz.widths[k] || d) + 'px' }} />)}</colgroup> }
// 목록 줄을 눌러 상세 열기 — 버튼 · 입력 · 링크를 눌렀거나 글자를 긁는 중이면 열지 않는다 (v4.259.0)
const rowClickOk = (e) => !e.target.closest('button, a, input, select, label, [data-no-open]') && !String(window.getSelection?.() || '').trim()
const tableStyle = (cols, rz) => ({ tableLayout: 'fixed', width: cols.reduce((a, [k, d]) => a + (rz.widths[k] || d), 0) + 'px', minWidth: '100%' })

// 휴대폰 폭(768px 미만)이면 표 대신 카드로 (v4.90.7)
const NARROW_Q = '(max-width: 767px)'
function useNarrow() {
  const get = () => typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia(NARROW_Q).matches
  const [n, setN] = useState(get)
  useEffect(() => {
    if (!window.matchMedia) return
    const mq = window.matchMedia(NARROW_Q)
    const on = () => setN(mq.matches)
    on(); mq.addEventListener ? mq.addEventListener('change', on) : mq.addListener(on)
    return () => { mq.removeEventListener ? mq.removeEventListener('change', on) : mq.removeListener(on) }
  }, [])
  return n
}

// 공용 지표 카드로 (v4.168.0)
function Kpi({ tone, label, value, sub, on, onClick, tip, loading }) {
  // 고른 지표 카드 안에 ✕ (v4.226.0) — 예전 「지표 거르기 해제」 버튼 대신. 다시 누르면 풀린다
  const lab = on && onClick ? <>{label}<span className="ml-auto pl-1 text-[11px] font-bold text-violet-600" data-kpi-x>✕ 해제</span></> : label
  return <KpiCard tone={tone === 'violet' ? 'pr' : tone} label={lab} value={value} note={sub} on={on} onClick={onClick} tip={tip} loading={loading} />
}

// 미납 사유 칸 (v4.190.0) — 납기 지난 줄의 「상태」 아래 · 편집 권한이면 바로 고름
function LateCell({ row, editable, busy, onPick, flat = false }) {
  const r = row?.reason || ''
  const tip = row ? [r && `미납 사유: ${r}`, row.memo, row.set_name, row.set_at && kst(row.set_at).slice(5, 10)].filter(Boolean).join(' · ') : '왜 못 나갔는지 고르세요'
  if (!editable) return r ? <div className={`inline-block ${flat ? 'shrink-0' : 'mt-1'} px-1.5 ${flat ? 'leading-[14px]' : 'py-[1px]'} rounded border text-[11px] font-bold ${LATE_TONE[r] || LATE_TONE['기타']}`} title={tip} data-late-reason={r}>{r}</div> : null
  return (
    <select value={r} disabled={busy} onChange={(e) => onPick(e.target.value)} title={tip} data-late-reason={r}
      className={`block ${flat ? 'shrink-0 max-w-[150px] h-[18px] truncate px-0.5 py-0' : 'mt-1 max-w-full px-1 py-[1px]'} rounded border text-[11px] font-bold ${r ? LATE_TONE[r] || LATE_TONE['기타'] : 'bg-white text-slate-400 border-dashed border-slate-300'}`}>
      <option value="">미납 사유…</option>
      {LATE_REASONS.map((x) => <option key={x} value={x}>{x}</option>)}
    </select>
  )
}

function DueCell({ l, noRelease = false }) {
  const d = dayDiff(l.due_date)
  const live = l.st.live
  const tag = !live || d == null ? null : d < 0 ? ['bg-red-50 text-red-600', `지연 ${-d}일`] : d <= 7 ? ['bg-amber-50 text-amber-700', d === 0 ? '오늘' : `D-${d}`] : null
  return (
    <div className="whitespace-nowrap">
      <div className={`font-mono tabular-nums ${tag && d < 0 ? 'text-red-600 font-semibold' : 'text-slate-700'}`}>{l.due_date || '—'}</div>
      {tag && <span className={`inline-block mt-0.5 px-1.5 py-[1px] rounded text-[11px] font-bold ${tag[0]}`}>{tag[1]}</span>}
      {/* 실제 납품일 (v4.224.0) — 납기와 따로. 납기보다 먼저 · 늦게 나갔으면 며칠인지 */}
      {l.delivered_at && +l.delivered_qty > 0 && (() => {
        const g = l.due_date ? Math.round((new Date(l.due_date) - new Date(String(l.delivered_at).slice(0, 10))) / 86400000) : null
        return (
          <div className="text-[11px] mt-0.5 font-semibold text-emerald-700" title="실제 납품일 — 납품 표시한 날 (납기와 따로 남음)" data-delivered-date>
            납품 {md(l.delivered_at)}{g > 0 ? <span className="ml-1 px-1 rounded bg-emerald-50"> {g}일 먼저</span> : g < 0 ? <span className="ml-1 px-1 rounded bg-red-50 text-red-600"> {-g}일 늦게</span> : g === 0 ? ' · 납기일' : ''}
          </div>
        )
      })()}
      {l.release_date && !noRelease && (
        <div className={`text-[11px] mt-0.5 ${live && l.release_date < todayISO() ? 'text-red-500 font-semibold' : 'text-slate-400'}`} title="협력사 불출일 — 협력사에 자재를 내줘야 하는 날" data-release-date>
          불출 {md(l.release_date)}{live && l.release_date < todayISO() ? ' 지남' : ''}
        </div>
      )}
    </div>
  )
}

// ── 목록 표 전용 2행 칸 (v4.259.0) — 칸마다 윗줄 · 아랫줄 하나씩만. 잘린 글은 마우스를 올리면 전부, 자세한 것은 PO 상세
const L1 = 'flex items-center gap-1 h-5 whitespace-nowrap overflow-hidden'
const L2 = 'flex items-center gap-1 h-[18px] whitespace-nowrap overflow-hidden text-[11px] text-slate-400'
const CHIP = 'shrink-0 px-1 py-[1px] rounded text-[11px] font-bold whitespace-nowrap'
// 올해 날짜는 월/일만, 다른 해는 연도까지
const ymd = (d) => { const t = String(d || '').slice(0, 10); return !t ? '—' : t.slice(0, 4) === todayISO().slice(0, 4) ? t.slice(5).replace('-', '/') : t.slice(2).replaceAll('-', '/') }
function Due2({ l }) {
  const d = dayDiff(l.due_date)
  const live = l.st.live
  const tag = !live || d == null ? null : d < 0 ? ['bg-red-50 text-red-600', `지연 ${-d}일`] : d <= 7 ? ['bg-amber-50 text-amber-700', d === 0 ? '오늘' : `D-${d}`] : null
  const dlv = l.delivered_at && +l.delivered_qty > 0
  const g = dlv && l.due_date ? Math.round((new Date(l.due_date) - new Date(String(l.delivered_at).slice(0, 10))) / 86400000) : null
  const relLate = live && l.release_date && l.release_date < todayISO()
  const tip = [`납기 ${l.due_date || '—'}`, l.release_date && `협력사 불출일 ${l.release_date}${relLate ? ' (지남)' : ''}`, dlv && `납품 ${String(l.delivered_at).slice(0, 10)}${g > 0 ? ` (${g}일 먼저)` : g < 0 ? ` (${-g}일 늦게)` : ''}`].filter(Boolean).join('\n')
  const rel = l.release_date && <span className={relLate ? 'text-red-500 font-semibold' : ''} data-release-date>불출 {md(l.release_date)}{relLate && !dlv ? ' 지남' : ''}</span>
  return (
    <div title={tip}>
      <div className={L1}>
        <span className={`font-mono tabular-nums ${tag && d < 0 ? 'text-red-600 font-semibold' : 'text-slate-700'}`} data-due={l.due_date || ''}>{ymd(l.due_date)}</span>
        {tag && <span className={`${CHIP} ${tag[0]}`}>{tag[1]}</span>}
      </div>
      <div className={L2}>
        {dlv
          ? <><span className="font-semibold text-emerald-700" data-delivered-date>납품 {md(l.delivered_at)}</span>{live && rel ? rel : g > 0 ? <span className="text-emerald-700">{g}일 먼저</span> : g < 0 ? <span className="font-semibold text-red-600">{-g}일 늦게</span> : null}</>
          : rel}
      </div>
    </div>
  )
}
function Cust2({ o }) {
  const c = ORDER_CUSTOMERS[o.customer_code]
  const ship = o.ship_to || (o.customer_code === 'AX' ? (o.ccn === 'B' ? '미국' : '') : '')
  const ccn = o.customer_code === 'AX' && o.ccn ? `CCN ${o.ccn}` : ''
  const sub = [ccn, ship].filter(Boolean).join(' · ')
  return (
    <div title={[orderCustName(o), sub].filter(Boolean).join(' · ')}>
      <div className={L1}><span className={`max-w-full truncate px-2 py-0.5 rounded-full text-[11px] font-bold ${c.badge}`}>{orderCustName(o)}</span></div>
      <div className={L2}><span className="truncate">{sub}</span></div>
    </div>
  )
}
// 불출 · 자재 요청은 아이콘으로, 생산 호기는 아랫줄에
function StChips({ ps }) {
  const mr = ps?.mr
  return <>
    {ps?.issued && <span className={`${CHIP} bg-emerald-50 text-emerald-700`} data-issued={ps.issued_src || '1'} title={`자재불출 끝 — ${ps.issued_src || ''}`}>📦✔</span>}
    {mr && <span data-mr-tag={mr.done === mr.n ? 'done' : mr.partial ? 'partial' : 'req'}
      className={`${CHIP} ${mr.done === mr.n ? 'bg-emerald-50 text-emerald-700' : mr.partial ? 'bg-amber-50 text-amber-700' : 'bg-violet-50 text-violet-700'}`}
      title={`${mr.done === mr.n ? '자재 요청 불출완료' : mr.partial ? '자재 요청 일부 불출' : '자재 요청됨'} — ${mr.n}건${mr.reqNos.length ? ` (${mr.reqNos.join(', ')})` : ''} · 완료 ${mr.done}${mr.partial ? ` · 일부 불출 ${mr.partial}` : ''}`}>
      🙋{mr.done === mr.n ? '✔' : mr.partial ? '일부' : '요청'}{mr.n > 1 ? mr.n : ''}</span>}
  </>
}
function Hogi2({ ps }) {
  const hs = ps?.hogiList || []
  if (!hs.length) return null
  return <span className={`min-w-0 truncate text-[11px] font-bold ${ps.guess ? 'text-amber-600' : 'text-violet-600'}`} data-prod-link={hs.join(',')} data-prod-guess={ps.guess ? '1' : undefined}
    title={`생산관리 ${ps.n_prod}줄과 연결 — ${hs.join(' ')}${ps.prod_pns ? ` · ${ps.prod_pns}` : ''}${ps.guess ? ' · 「추정」 프로젝트 이름 앞부분만 같음' : ''}${ps.any_open ? '' : ' · 모두 완료'}`}>🏭 {hs[0]}{hs.length > 1 ? ` 외 ${hs.length - 1}` : ''}{ps.guess ? ' (추정)' : ''}</span>
}
function Reply2({ l, memo }) {
  if (!l.reply) return <div className={`${L1} text-[11px] text-slate-300`}>—</div>
  const risk = l.reply !== '가능'
  const who = [l.replied_name, l.replied_at && md(l.replied_at)].filter(Boolean).join(' · ')
  const show = l.reply_memo && (risk || memo)
  return (
    <div title={[l.reply_memo && `${risk ? '사유: ' : ''}${l.reply_memo}`, who && `회신 ${who}`].filter(Boolean).join('\n')}>
      <div className={L1}>
        <span className={`shrink-0 px-2 py-0.5 rounded-full text-[11px] font-bold ${REPLY[l.reply][0]}`}>{REPLY[l.reply][1]}</span>
        {l.reply_date && <span className="text-[11px] text-slate-500">준비 {md(l.reply_date)}</span>}
      </div>
      <div className={L2}>{show ? <span className={`truncate ${risk ? `font-semibold ${l.reply === '불가' ? 'text-red-600' : 'text-amber-700'}` : ''}`} data-reply-reason={risk ? '' : undefined}>{l.reply_memo}</span> : <span className="truncate">{risk ? who : ''}</span>}</div>
    </div>
  )
}

// 묶음 주의 — 품명에 PK2 면 수량 1 이 실제 2개
function PackNote({ l }) {
  const n = packOf(l)
  if (!n) return null
  return <div className="mt-0.5 inline-block px-1.5 py-[1px] rounded bg-amber-50 text-amber-700 text-[11px] font-bold whitespace-nowrap" title={`품명의 PK${n} = 한 개에 ${n}개 묶음 — 실제 ${(+l.qty || 0) * n}개 준비`} data-pack>⚠ PK{n} · 실제 {fmt((+l.qty || 0) * n)}개</div>
}

// 특이사항 표시 — 바로 앞 PO 와 Rev · 단가가 다름 · 메모에 ⚠ (v4.90.7)
// onOk — 「✓ 확인」 버튼 (확인하면 특이사항 목록 · 숫자에서 빠진다, v4.101.0) · done — 확인한 특이사항 (PO 상세에서만 회색으로)
function OddBadges({ odd, onOk, done, onUndo }) {
  if (!odd && done) {
    return <span className="inline-flex items-center gap-1 px-1.5 py-[1px] rounded bg-slate-100 text-slate-500 text-[11px] font-bold whitespace-nowrap" data-odd-done
      title={`특이사항(${[done.rev && `Rev ${done.rev.prev}→${done.rev.now}`, done.price && `단가 ${done.price.pct > 0 ? '+' : ''}${done.price.pct.toFixed(0)}%`, done.note && '⚠ 메모', done.chg && `고객 변경 ${done.chg}`].filter(Boolean).join(' · ')}) 확인함`}>
      ✓ 특이사항 확인{done.ok?.name ? ` · ${done.ok.name}` : ''}{done.ok?.at ? ` ${md(done.ok.at)}` : ''}
      {onUndo && <button type="button" onClick={onUndo} className="ml-0.5 text-slate-400 hover:text-red-500" title="확인 취소 — 다시 특이사항에 나옵니다" data-odd-undo>✕</button>}
    </span>
  }
  if (!odd) return null
  const pct = odd.price ? odd.price.pct : 0
  return <>
    {odd.rev && <span className="px-1.5 py-[1px] rounded bg-red-50 text-red-600 text-[11px] font-bold whitespace-nowrap" title={`바로 앞 PO ${odd.rev.po} 는 Rev ${odd.rev.prev} — 도면 · 자재 Rev 확인`} data-odd-rev>Rev {odd.rev.prev}→{odd.rev.now}</span>}
    {odd.price && <span className="px-1.5 py-[1px] rounded bg-amber-50 text-amber-700 text-[11px] font-bold whitespace-nowrap" title={`바로 앞 PO ${odd.price.po} 단가 ${fmt(odd.price.prev)} → 이번 ${fmt(odd.price.now)}`} data-odd-price>단가 {pct > 0 ? '+' : ''}{pct.toFixed(Math.abs(pct) < 10 ? 1 : 0)}%</span>}
    {odd.note && <span className="px-1.5 py-[1px] rounded bg-amber-50 text-amber-700 text-[11px] font-bold whitespace-nowrap" title="메모에 ⚠ — 메모를 확인하세요" data-odd-note>⚠ 메모</span>}
    {odd.chg && <span className="px-1.5 py-[1px] rounded bg-amber-50 text-amber-700 text-[11px] font-bold whitespace-nowrap" title={`고객 PO 변경 — ${odd.chg}. 이미 회신한 줄이라 회신은 그대로 두었습니다. 맞출 수 있는지 보고 「✓ 확인」`} data-odd-chg>⚠ {/분할/.test(odd.chg) ? '분할' : '납기 당겨짐'} {odd.chg.replace(/^\d\d\/\d\d\s*/, '').replace(/^(납기|분할)\s*/, '')}</span>}
    {onOk && <button type="button" onClick={onOk} className="px-1.5 py-[1px] rounded border border-amber-300 bg-white text-amber-700 text-[11px] font-bold whitespace-nowrap hover:bg-amber-50" title="확인했으면 누르세요 — 특이사항 목록 · 숫자에서 빠집니다 (Rev · 단가가 또 바뀌면 다시 나옴)" data-odd-ok>✓ 확인</button>}
  </>
}

// Rev — AXCELIS 는 SREV · BREV 두 칸 (v4.101.0). BREV = PO 낼 때 Rev · SREV = 지금 Rev (작업은 BREV 이상이면 됨)
function RevChip({ l, ax }) {
  if (!ax) return l.rev ? <span className="px-1.5 py-[1px] rounded bg-slate-100 text-slate-500 text-[11px] font-bold">Rev {l.rev}</span> : null
  if (!l.rev && !l.brev) return null
  const diff = !!(l.rev && l.brev && l.rev !== l.brev)
  return (
    <span className={`px-1.5 py-[1px] rounded text-[11px] font-bold whitespace-nowrap ${diff ? 'bg-sky-50 text-slate-600' : 'bg-slate-100 text-slate-500'}`} data-rev-chip
      title={`SREV ${l.rev || '—'} (지금 Rev) · BREV ${l.brev || '—'} (PO 낼 때 Rev)${diff ? ' — 서로 다름: 작업은 BREV 이상이면 됨' : ''}`}>
      S {l.rev || '—'}<span className="text-sky-600"> / B {l.brev || '—'}</span>
    </span>
  )
}

// 생산관리 연결 (v4.102.0) — 이 진행 중 수주 줄과 이어진 생산관리 호기 (AX: 고객사 PO · CSK: Plnd · VM: PROJECT 코드 · ED: 프로젝트 + 호기)
//   v4.117.0 — 자재불출이 끝났으면 「📦 불출 ✔」 (AXCELIS 만 — 하네스 = 고객사 PO 불출 처리 · PD = 생산관리 전장 불출)
const ISS_CUST = ['AX', 'ETC']
function ProdLink({ ps }) {
  if (!ps) return null
  const hs = ps.hogiList || []
  const mr = ps.mr
  if (!hs.length && !ps.issued && !mr) return null
  return (
    <div className="mt-0.5 flex flex-wrap items-center gap-1">
      {hs.length > 0 && (
        <span className={`text-[11px] font-bold whitespace-nowrap ${ps.guess ? 'text-amber-600' : 'text-violet-600'}`} data-prod-link={hs.join(',')} data-prod-guess={ps.guess ? '1' : undefined}
          title={`생산관리 ${ps.n_prod}줄과 연결${ps.prod_pns ? ` — ${ps.prod_pns}` : ''}${ps.guess ? ' · 「추정」 프로젝트 이름 앞부분만 같음' : ''}${ps.any_open ? '' : ' · 모두 완료'}`}>
          🏭 {hs.slice(0, 3).join(' ')}{hs.length > 3 ? ` 외 ${hs.length - 3}` : ''}{ps.guess ? ' (추정)' : ''}
        </span>
      )}
      {ps.issued && (
        <span className="px-1.5 py-[1px] rounded bg-emerald-50 text-emerald-700 text-[11px] font-bold whitespace-nowrap" data-issued={ps.issued_src || '1'}
          title={`자재불출 끝 — ${ps.issued_src || ''}`}>📦 불출 ✔</span>
      )}
      {mr && (
        <span data-mr-tag={mr.done === mr.n ? 'done' : mr.partial ? 'partial' : 'req'}
          className={`px-1.5 py-[1px] rounded text-[11px] font-bold whitespace-nowrap ${mr.done === mr.n ? 'bg-emerald-50 text-emerald-700' : mr.partial ? 'bg-amber-50 text-amber-700' : 'bg-violet-50 text-violet-700'}`}
          title={`이 줄로 자재 요청 ${mr.n}건${mr.reqNos.length ? ` — ${mr.reqNos.join(', ')}` : ''} · 완료 ${mr.done}${mr.partial ? ` · 일부 불출 ${mr.partial}` : ''}`}>
          {mr.done === mr.n ? '🙋 요청 불출완료' : mr.partial ? '🙋 요청 일부 불출' : '🙋 자재요청됨'}{mr.n > 1 ? ` ${mr.n}` : ''}
        </span>
      )}
    </div>
  )
}

// PO 특이사항 메모 한 줄 (v4.109.0) — 목록에서 바로 보이게. 길면 말줄임, 마우스를 올리면 전체
function PoNote({ o }) {
  const t = String(o?.note || '').trim()
  if (!t) return null
  return <div className="mt-0.5 max-w-[260px] truncate text-[11px] font-semibold text-amber-800" title={t} data-po-note-line>📝 {t}</div>
}

// 회신 칸 — 조건부 · 불가는 사유를 누구 화면이든 결론 바로 아래에 크게 (v4.93.2: 구매자재 화면에서 사유가 안 보이던 것)
//   가능 메모는 memo 일 때만 (영업 화면 · PO 상세)
// 구두 발주 · 선진행 표시 (정식 PO · 발주 예정은 표시 안 함 — 발주 예정은 보라 글자로 이미 구분) (v4.94.0)
function KindBadge({ o }) {
  const k = kindOf(o)
  if (k !== 'verbal' && k !== 'advance') return null
  return <span className={`ml-1 px-1.5 py-[1px] rounded text-[11px] font-bold align-middle ${KIND_TONE[k]}`} data-kind-badge={k} title={[KINDS[k], o.req_person, o.po_due && `정식 PO 받을 날 ${o.po_due}`].filter(Boolean).join(' · ')}>{KIND_SHORT[k]}</span>
}

function ReplyCell({ l, memo }) {
  if (!l.reply) return <span className="text-[11px] text-slate-300">—</span>
  const risk = l.reply !== '가능'
  return (
    <div className="min-w-0" title={l.reply_memo || ''}>
      <span className={`inline-block px-2 py-0.5 rounded-full text-[11px] font-bold ${REPLY[l.reply][0]}`}>{REPLY[l.reply][1]}</span>
      {l.reply_date && <span className="ml-1 text-[11px] text-slate-500">준비 {md(l.reply_date)}</span>}
      {risk && l.reply_memo && <div className={`mt-0.5 text-[11.5px] font-semibold leading-snug break-words ${l.reply === '불가' ? 'text-red-600' : 'text-amber-700'}`} data-reply-reason>사유: {l.reply_memo}</div>}
      {!risk && memo && l.reply_memo && <div className="text-[11px] text-slate-400 mt-0.5 truncate">{l.reply_memo}</div>}
      {risk && (l.replied_name || l.replied_at) && <div className="text-[11px] text-slate-400 mt-0.5">{[l.replied_name, l.replied_at && md(l.replied_at)].filter(Boolean).join(' · ')}</div>}
    </div>
  )
}

// PO 상세 맨 위 — 조건부 · 불가 줄과 사유를 모아서 (v4.93.2)
function RiskBanner({ ls }) {
  const risk = ls.filter((l) => !l.st.cancelled && l.reply && l.reply !== '가능')
  if (!risk.length) return null
  return (
    <div className="rounded-xl border border-red-200 bg-red-50/60 px-4 py-3" data-risk-banner>
      <div className="text-xs font-extrabold text-red-700">조건부 · 불가 {risk.length}품목 — 고객사 납기 협의 필요</div>
      <div className="mt-1.5 space-y-1">
        {risk.map((l) => (
          <div key={l.id} className="flex flex-wrap items-baseline gap-x-2 text-[12px]" data-risk-line={`${l.line_no}/${l.del_line}`}>
            <span className={`px-1.5 py-[1px] rounded-full text-[11px] font-bold ${REPLY[l.reply][0]}`}>{l.reply}</span>
            <span className="font-mono font-bold text-slate-700">{l.items?.std_code || l.raw_pn || '품번 없음'}</span>
            <span className="text-slate-400">Line {l.line_no}{l.del_line !== '1' ? `/${l.del_line}` : ''}</span>
            <span className={`font-semibold ${l.reply === '불가' ? 'text-red-600' : 'text-amber-700'}`}>{l.reply_memo || '사유 없음'}</span>
            {l.reply_date && <span className="text-slate-500">준비 {md(l.reply_date)}</span>}
            <span className="text-[11px] text-slate-400">{[l.replied_name, l.replied_at && md(l.replied_at)].filter(Boolean).join(' · ')}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

// 회신 입력 — 여러 줄 한꺼번에
// 일괄 처리 칸의 한 줄 (v4.226.0) — 왼쪽에 묶음 이름(회신 · 일정 · 처리), 오른쪽에 버튼
function BulkRow({ t, children }) {
  return (
    <div className="flex items-start gap-3" data-bulk-row={t}>
      <span className="w-9 shrink-0 pt-1.5 text-[11px] font-bold text-slate-400">{t}</span>
      <div className="flex-1 flex flex-wrap items-center gap-x-3 gap-y-2 min-w-0">{children}</div>
    </div>
  )
}

function ReplyForm({ count, onSave, busy, unit = '건' }) {
  const [reply, setReply] = useState('')
  const [date, setDate] = useState('')
  const [memo, setMemo] = useState('')
  // 저장 누를 때 빠진 칸을 그 자리에 빨갛게 (v4.104.0) — 예전엔 위에 알림만 잠깐 떴다
  const [err, setErr] = useState(null)       // { reply } | { memo }
  const save = () => {
    if (!reply) { setErr({ reply: '가능 · 조건부 · 불가 중 하나를 고르세요' }); return }
    if (reply !== '가능' && !memo.trim()) { setErr({ memo: `「${reply}」은 영업이 고객사와 협의해야 해서 사유가 꼭 필요합니다` }); return }
    setErr(null); onSave({ reply, date, memo })
  }
  return (
    <div className="flex flex-wrap items-start gap-2" data-reply-form>
      <div className="flex flex-col gap-1">
      <div className={`flex rounded-lg border overflow-hidden ${err?.reply ? 'border-red-400 ring-2 ring-red-100' : 'border-slate-200'}`}>
        {['가능', '조건부', '불가'].map((r) => (
          <button key={r} type="button" onClick={() => { setReply(r); setErr(null) }} data-reply={r}
            className={`px-3 py-1.5 text-xs font-bold border-r last:border-r-0 border-slate-200 ${reply === r ? REPLY[r][0] : 'bg-white text-slate-500 hover:bg-slate-50'}`}>{r}</button>
        ))}
      </div>
      {err?.reply && <span className="text-[11px] font-semibold text-red-600" data-field-error="reply">{err.reply}</span>}
      </div>
      <label className="flex items-center gap-1.5 text-[11px] font-bold text-slate-500 py-1">자재 준비일
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} data-reply-date className="px-2 py-1 text-xs border border-slate-200 rounded-lg" />
      </label>
      <div className="flex-1 min-w-[220px] flex flex-col gap-1">
        <input value={memo} onChange={(e) => { setMemo(e.target.value); if (err?.memo) setErr(null) }} placeholder="영업에 보일 메모 (조건부 · 불가는 사유 필수)" data-reply-memo
          className={`w-full px-2.5 py-1.5 text-xs border rounded-lg ${err?.memo ? 'border-red-400 ring-2 ring-red-100' : 'border-slate-200'}`} />
        {err?.memo && <span className="text-[11px] font-semibold text-red-600" data-field-error="memo">{err.memo}</span>}
      </div>
      <button type="button" disabled={busy || !count} onClick={save} data-reply-save
        className="inline-flex items-center justify-center gap-1.5 min-w-[112px] px-3.5 py-1.5 rounded-lg text-xs font-bold bg-violet-600 text-white disabled:opacity-40 whitespace-nowrap">{busy && <Spin />}{busy ? '저장 중…' : `회신 저장${count ? ` (${count}${unit})` : ''}`}</button>
    </div>
  )
}

// 직전 자료 기억 (v4.284.0) — 받는 목록 모양을 바꾸면 v 숫자를 올린다 (옛 기록을 안 쓰게)
const ORDER_CACHE_KEY = (uid) => `orderIntake.fast.v1.${uid}`
const ORDER_CACHE_MAX_MS = 3 * 24 * 60 * 60 * 1000   // 3일 넘은 기록은 쓰지 않는다
// 지금 화면의 빠른 목록이 어디서 왔나 — 'cache' 이 브라우저 기억 · 'fresh' 서버에서 새로 받음 (화면을 나갔다 와도 이어지게 모듈에 둔다)
let ordersFrom = null
const fetchOrdersFastMarked = async () => { const r = await fetchOrdersFast(); ordersFrom = 'fresh'; return r }
const cacheAgo = (at) => {
  if (!at) return '지난번'
  const m = Math.round((Date.now() - at) / 60000)
  return m < 1 ? '방금 전' : m < 60 ? `${m}분 전` : m < 1440 ? `${Math.round(m / 60)}시간 전` : `${Math.round(m / 1440)}일 전`
}

export default function OrderIntake() {
  const qc = useQueryClient()
  const { data: profile, isLoading: pLoading } = useMyProfile()
  // 메인 ASSY 대응표 — PO 상세 「프로젝트 #호기」 필수 여부 (v4.308.4) · 생산관리와 같은 캐시
  const { data: mainAssy } = useQuery({ queryKey: ['edMainAssy'], queryFn: () => loadMainAssy(supabase), staleTime: 300000 })
  // 관리자는 「영업 화면으로 보기」로 영업 · 타부서가 보는 화면을 그대로 미리 볼 수 있다 (v4.93.2)
  const isAdmin = profile?.role === 'admin'
  const [asSales, setAsSales] = useState(false)
  const isBuy = !pLoading && isPurchasing(profile) && !asSales
  const canEditMe = !!profile && canEdit(profile)   // 편집 권한 — 직전 자료를 보여 주는 동안엔 아래 editable 이 false
  const meName = (profile?.name || '').trim() || profile?.email || ''

  const { data: qcfg } = useQuery({ queryKey: QUOTE_CFG_KEY, queryFn: fetchQuoteMarginCfg, staleTime: 10 * 60 * 1000 })
  const [fxIn, setFxIn] = useState('')
  const fx = Number(fxIn) > 0 ? Number(fxIn) : (qcfg?.sellRate || 1400)

  // ?kpi=unconfirmed (할 일 「수주 미확인」에서 들어옴) → 미확인 PO 를 PO별로 바로 (v4.200.1)
  const [sp, setSp] = useSearchParams()
  const navTo = useNavigate()
  const kpiFromUrl = sp.get('kpi') === 'unconfirmed'
  const [mode, setMode] = useState(kpiFromUrl ? 'po' : 'line')       // line 품번별 · po PO별
  const [cust, setCust] = useState('all')
  const [q, setQ] = useState('')
  const [view, setView] = useState('live')       // live 진행 중 · done 납품 완료 · all
  const [kpi, setKpi] = useState(kpiFromUrl ? 'unconfirmed' : null)
  const [sort, setSort] = useState('due')
  const [iss, setIss] = useState('all')          // 자재불출 거르기 — all · yes 불출 끝 · no 불출 전 (v4.117.0)
  const issOk = cust === 'all' || ISS_CUST.includes(cust)   // 자재불출을 쓰는 고객사 — 아니면 칸을 흐리게 두고 거르지 않음 (v4.226.0)
  const [checked, setChecked] = useState(() => new Set())
  const [mrOpen, setMrOpen] = useState(false)      // 수주 줄 → 자재 요청 창 (v4.103.0)
  const [poOpen, setPoOpen] = useState(null)
  const [upload, setUpload] = useState(false)
  const [entry, setEntry] = useState(null)       // 'one' 직접 등록 · 'excel' 엑셀로 여러 건 (v4.94.0)
  const [entryInit, setEntryInit] = useState(null)   // 고른 품목 복사해서 새 등록 (v4.223.0)
  const tab = ['ecount', 'cleanup'].includes(sp.get('tab')) ? sp.get('tab') : 'list'
  const goTab = (t) => { const n = new URLSearchParams(sp); if (t === 'list') n.delete('tab'); else n.set('tab', t); setSp(n, { replace: true }) }

  // ── 데이터 (v4.103.0 빠르게) ──
  //   평소: 진행 중 줄(전체 칸) + 특이사항 · PO 단계에 필요한 지난 줄만 + 예상 매출 · 단가 없는 품목은 DB 합계
  //   지난 이력이 다 필요한 화면(납품 완료 · 취소 · 전체 보기, 이번 달 접수, 단가 없는 품목 목록, 이카운트 대조 · 코드 정리 탭)만 전부 받는다
  //   SQL(보기) 전이거나 오류면 예전처럼 전부
  const needFull = tab !== 'list' || ['done', 'cancel', 'all'].includes(view) || kpi === 'noPrice' || kpi === 'month'
  const qd = useDeferredValue(q)            // 글자 칠 때마다 1만 줄을 다시 거르지 않게 — 입력은 바로, 목록은 한 박자 뒤 (v4.90.6)
  const k = qd.trim().toUpperCase()
  // v4.182.2 — 빠른 길이 한 번 실패했다고 바로 「전부 받기」(1.4만 줄)로 넘어가지 않는다
  //   서버가 붐벼 한 번 시간 초과가 나면 가장 무거운 길로 빠져 20초 넘게 걸리고 「인터넷 불안정」 이 떴다
  //   → 보기(SQL)가 아예 없을 때만 전부 받기 · 그 밖의 실패는 같은 빠른 요청을 다시 시도 · 그래도 안 되면 「다시 불러오기」
  const fastQ = useQuery({ queryKey: ['orderIntake', 'fast'], queryFn: fetchOrdersFastMarked, retry: (c, e) => !noViewErr(e) && queryRetry(c, e), retryDelay: queryRetryDelay })
  // v4.284.0 직전 자료로 바로 띄우기 — 열 때마다 2~3MB(1~3초)를 받느라 표가 늦게 떴다
  //   이 브라우저에 지난번 목록을 기억해 두고(IndexedDB · 내 계정만 · 로그아웃 때 지움), 열면 그걸 먼저 보여 주고 뒤에서 새로 받는다.
  //   직전 자료인지는 ordersFrom(모듈 표시)으로 — 'cache' 로 띄웠다가 새로 받으면 'fresh'. 보여 주는 동안은 고치기 잠금(옛 줄 위에 저장하지 않게)
  //   (갱신 시각으로 판단하면 PO 상세 열기 · 화면 고치기만으로 잠금이 풀려 쓰지 않는다)
  const uid = profile?.id
  const [cacheAt, setCacheAt] = useState(null)
  useEffect(() => {
    if (!uid) return
    let alive = true
    cacheGet(ORDER_CACHE_KEY(uid)).then((c) => {
      if (!alive || !c || !Array.isArray(c.data)) return
      if (!(Date.now() - c.at < ORDER_CACHE_MAX_MS)) { cacheDel(ORDER_CACHE_KEY(uid)); return }   // 오래된 기록은 지운다
      if (c.data.length && !Array.isArray(c.data[0]?.lines)) return          // 모양이 다른 옛 기록은 쓰지 않는다
      if (qc.getQueryData(['orderIntake', 'fast']) !== undefined) return     // 새 자료가 먼저 왔으면 그대로
      ordersFrom = 'cache'
      qc.setQueryData(['orderIntake', 'fast'], c.data, { updatedAt: 1 })
      setCacheAt(c.at)
    })
    return () => { alive = false }
  }, [uid]) // eslint-disable-line react-hooks/exhaustive-deps
  const fromCache = !!fastQ.data && ordersFrom === 'cache'
  // 새로 받은 목록(작업 뒤 고친 것 포함)을 기억 — 연달아 바뀌면 마지막 것만 · 직전 자료를 보여 주는 동안은 기억하지 않는다
  useEffect(() => {
    if (!uid || !fastQ.data || ordersFrom !== 'fresh') return
    const t = setTimeout(() => { if (ordersFrom === 'fresh') cacheSet(ORDER_CACHE_KEY(uid), fastQ.data) }, 2000)
    return () => clearTimeout(t)
  }, [uid, fastQ.dataUpdatedAt]) // eslint-disable-line react-hooks/exhaustive-deps
  // 예상 매출 · 단가 없는 품목 수 — 빠르게 받은 때는 DB 합계 (검색어도 같이). placeholderData 로 검색 바꾸는 동안 숫자가 비지 않게
  //   예상 매출 합계가 실패해도 목록은 그대로 — 합계 칸만 「—」
  // v4.185.0 — 예상 매출은 「보기」를 켰을 때만 받는다 (기본 접힘 · 이 브라우저에 기억) — 화면 열 때 서버 요청을 줄여 목록이 먼저 뜨게
  const [showMoney, setShowMoney] = useState(() => { try { return localStorage.getItem('pm.oi.money') === '1' } catch { return false } })
  const toggleMoney = (v) => { setShowMoney(v); try { localStorage.setItem('pm.oi.money', v ? '1' : '0') } catch { /* 저장 안 되는 브라우저 */ } }
  const moneyQ = useQuery({ queryKey: ['orderMoney', k], queryFn: () => fetchOrderMoney(k), retry: (c, e) => !noViewErr(e) && queryRetry(c, e), retryDelay: queryRetryDelay, enabled: showMoney && !needFull && !fastQ.error, placeholderData: (prev) => prev })
  const fastBroken = noViewErr(fastQ.error) || noViewErr(moneyQ.error)
  const fastFailed = !!fastQ.error && !fastBroken
  const wantFull = needFull || fastBroken
  const fullQ = useQuery({ queryKey: ['orderIntake', 'full'], queryFn: fetchOrders, enabled: wantFull })
  const usingFull = wantFull && !!fullQ.data
  const locked = fromCache && !usingFull          // 직전 자료를 보여 주는 중 — 고치기 잠금 (전부 받기로 새 목록이 떠 있으면 잠그지 않음)
  const editable = canEditMe && !locked
  const orders = (usingFull ? fullQ.data : fastQ.data) || []
  const isLoading = wantFull ? !fullQ.data && !fullQ.error : fastQ.isLoading
  const error = wantFull ? fullQ.error : null
  const refresh = () => { qc.invalidateQueries({ queryKey: ['orderIntake'] }); qc.invalidateQueries({ queryKey: ['orderMoney'] }) }
  // 생산관리 연결 — 수주 줄 id → 호기 · 자재불출 여부 (SQL 전이면 빈 목록)
  // 호기 연결 · 자재요청 연결 · 불출 자동 회신은 목록이 뜬 다음에 (v4.185.0 — 열 때 한꺼번에 몰려 목록 요청이 줄을 섰다)
  //   직전 자료를 보여 주는 동안엔 기다린다 — 새 목록 요청과 겹치면 서로 줄을 서서 더 늦어진다 (v4.284.0)
  const listReady = !!(fastQ.data || fullQ.data) && !locked
  // 초도품 FA · PPAP 지정된 줄 (v4.203.0) — 줄 id → { id, kind }
  const { data: faMap } = useQuery({ queryKey: ['orderFaMap'], queryFn: fetchFaLineMap, staleTime: 60 * 1000, enabled: listReady })
  const { data: prodMap } = useQuery({ queryKey: ['lineProdMap'], queryFn: fetchLineProdMap, staleTime: 5 * 60 * 1000, enabled: listReady })
  // 수주 줄에서 만든 자재 요청 (v4.170.0) — 「🙋 자재요청됨 / 요청 불출완료」 표시용
  // 미납 사유 (v4.190.0) — 납기 지난 줄에 왜 못 나갔는지 · 표가 없으면 null (사유 칸을 숨긴다)
  const { data: lateMap } = useQuery({ queryKey: ['orderLate'], queryFn: fetchLateMap, staleTime: 60 * 1000, enabled: listReady })
  const [lateF, setLateF] = useState(null)      // 「납기 지남」을 사유로 한 번 더 거르기
  const { data: mrByTag } = useQuery({ queryKey: ['orderMrMap'], queryFn: fetchOrderMrMap, staleTime: 60 * 1000, enabled: listReady })
  // 자재불출 끝난 줄 → 회신이 비어 있으면 「가능」 자동 (v4.117.0) — 화면 열 때 한 번, 편집 권한 있는 사람만
  //   함수가 없으면(SQL 전) 조용히 넘어감
  const issReplyRan = useRef(false)
  useEffect(() => {
    if (!editable || !listReady || issReplyRan.current) return
    issReplyRan.current = true
    supabase.rpc('pm_order_issue_reply').then(({ data, error }) => {
      const n = Number(data) || 0
      if (error || n <= 0) return
      toastSuccess(`자재불출 끝난 ${n.toLocaleString('ko-KR')}줄 — 회신 「가능」 자동`)
      refresh()
      qc.invalidateQueries({ queryKey: ['lineProdMap'] })
      qc.invalidateQueries({ queryKey: ['menuAlerts'] })
    })
  }, [editable, listReady]) // eslint-disable-line react-hooks/exhaustive-deps
  // 작은 작업(회신 · 납품 · 불출일 · 납품처 · 확인 · 삭제) 뒤에는 1만 줄을 다시 받지 않고 화면 데이터만 고친다 (v4.90.6 속도)
  //   PDF 등록 · AX 엑셀 반영처럼 줄이 생기는 작업만 전체를 다시 받는다
  //   빠르게 · 전부 두 캐시를 같이 고친다. 예상 매출 합계는 DB 에서 다시 받는다 (가볍다)
  const patchLocal = (fnOrder) => {
    qc.setQueriesData({ queryKey: ['orderIntake'] }, (prev) => (Array.isArray(prev) ? fnOrder(prev) : prev))
    qc.invalidateQueries({ queryKey: ['orderMoney'] })
  }
  const patchLines = (patchOf) => patchLocal((os) => os.map((o) => {
    let hit = false
    const lines = o.lines.map((l) => { const p = patchOf(l); if (!p) return l; hit = true; return { ...l, ...p } })
    return hit ? { ...o, lines } : o
  }))
  const patchHead = (ids, p) => { const set = new Set(ids); patchLocal((os) => os.map((o) => (set.has(o.id) ? { ...o, ...p(o) } : o))) }
  const lineRz = useResizableColumns('orderIntake_line_cols3', Object.fromEntries(LINE_COLS))
  const poRz = useResizableColumns('orderIntake_po_cols2', Object.fromEntries(PO_COLS))
  // 체크 칸 — 구매자재는 회신 · 납품 등 한꺼번에, 영업 · 타부서는 「📦 자재 요청」 (v4.103.0)
  const lineCols = LINE_COLS
  const rowTimer = useRef(null)
  useEffect(() => () => clearTimeout(rowTimer.current), [])
  // 두 번 눌러 품번을 고르는 중이면 열지 않는다 — 바로 열면 둘째 번 누름이 상세 창의 단추에 닿는다
  const openRow = (e, id) => {
    clearTimeout(rowTimer.current)
    if (e.detail > 1 || !rowClickOk(e)) return
    rowTimer.current = setTimeout(() => { if (!String(window.getSelection?.() || '').trim()) setPoOpen(id) }, 260)
  }
  const narrow = useNarrow()

  // 줄 펼치기 — 고객사 · 구분 상관없이 전체 (v4.90.4 「AX 전장만」 없앰)
  const { allLines, oddMap } = useMemo(() => {
    const ls = orders.flatMap((o) => o.lines.map((l) => ({ ...l, o, st: lineState(l, o) })))
    const odd = oddsOf(ls)                   // 특이사항 — 바로 앞 PO 와 Rev · 단가 다름 · ⚠ 메모 (v4.90.7)
    // 빠르게 받은 때는 지난 줄의 이력이 다 있지 않다 → 지난 줄 특이사항은 표시하지 않는다 (진행 중 줄은 예전과 똑같음)
    if (!usingFull) ls.forEach((l) => { if (!l.st.live) { odd.delete(l.id); odd.done?.delete(l.id) } })
    ls.forEach((l) => { const x = odd.get(l.id); if (x) l.odd = x })
    return { allLines: ls, oddMap: odd }
  }, [orders, usingFull])
  const byOrder = useMemo(() => new Map(orders.map((o) => [o.id, o])), [orders])
  // PO 상세 — 빠르게 받은 때는 그 PO 의 줄을 전부 받아 화면 데이터에 넣는다 (납품 끝난 · 취소된 줄까지)
  const openFull = poOpen ? (usingFull || !!byOrder.get(poOpen)?._full) : true
  useEffect(() => {
    if (!poOpen || openFull || !byOrder.get(poOpen)) return undefined
    let alive = true
    fetchOrderLinesFull(poOpen).then((ls) => {
      if (!alive) return
      qc.setQueryData(['orderIntake', 'fast'], (prev) => (Array.isArray(prev) ? prev.map((x) => (x.id === poOpen ? { ...x, lines: ls, _full: true } : x)) : prev))
    }).catch((e) => toastError('PO 줄 불러오기 실패: ' + (e.message || e)))
    return () => { alive = false }
  }, [poOpen, openFull]) // eslint-disable-line react-hooks/exhaustive-deps
  // 코드 없는 고객사 품번 수 (진행 중 줄) — 「코드 · BOM 정리」 탭 숫자
  // 생산관리 연결 + 자재 요청 표시를 한 지도로 — 줄 표시(ProdLink)가 같이 그린다 (v4.170.0)
  const linkMap = useMemo(() => {
    if (!mrByTag?.size) return prodMap
    const m = new Map(prodMap || [])
    for (const l of allLines) {
      const mr = mrByTag.get(mrTagOf(l))
      if (mr) m.set(l.id, { ...(m.get(l.id) || {}), mr })
    }
    return m
  }, [prodMap, mrByTag, allLines])
  const unregCount = useMemo(() => new Set(allLines.filter((l) => l.st.live && !l.item_id && String(l.raw_pn || '').trim()).map((l) => `${l.o.customer_code}|${String(l.raw_pn).trim().toUpperCase()}`)).size, [allLines])
  const hit = (l) => !k || [l.o.po_no, l.o.customer_name, l.o.file_name, l.o.ship_to, l.o.note, l.items?.std_code, l.items?.name, l.raw_pn, l.raw_desc, l.note, l.plnd_no, l.prod_no].some((v) => String(v || '').toUpperCase().includes(k))
  const scoped = useMemo(() => allLines.filter((l) => (cust === 'all' || l.o.customer_code === cust) && hit(l)), [allLines, cust, k]) // eslint-disable-line react-hooks/exhaustive-deps

  const today = todayISO()
  const month = today.slice(0, 7)
  const kpis = useMemo(() => {
    const pos = (ls) => new Set(ls.map((l) => l.order_id)).size
    const unconfirmed = scoped.filter((l) => KPI_PICK.unconfirmed(l, today))
    const unconfLater = scoped.filter((l) => KPI_PICK.unconfLater(l, today))
    const waiting = scoped.filter((l) => KPI_PICK.waiting(l))
    const oldNoReply = scoped.filter((l) => KPI_PICK.oldNoReply(l))
    const risk = scoped.filter((l) => KPI_PICK.risk(l))
    const late = scoped.filter((l) => KPI_PICK.late(l, today))
    const monthPos = orders.filter((o) => isMonthPo(o, month) && (cust === 'all' || o.customer_code === cust))
    // 예상 매출 — 취소 빼고 납품 완료 포함. 달러(CCN B)는 환율을 곱한다
    // 올해 납기(납품일) 줄만 — 엑셀 매출 결산과 같은 기준. 내년 이후 · 납기 없음은 따로 (v4.90.2)
    const yr = today.slice(0, 4)
    const m = { krw: 0, usd: 0, doneKrw: 0, doneUsd: 0, later: 0, noDue: 0, byCust: {} }
    let noPriceN = null
    if (!showMoney) {
      m.na = 'off'                    // 예상 매출 접힘 — 계산 안 함 (v4.185.0)
    } else if (!usingFull && !(moneyQ.data && !moneyQ.error)) {
      // 빠르게 받은 때 DB 합계가 아직 없거나 실패 — 받아 둔 일부 줄로 대충 더하면 작게 나오므로 숫자를 비워 둔다 (v4.182.2)
      m.na = moneyQ.error ? 'err' : 'wait'
    } else if (!usingFull) {
      // 빠르게 — DB 합계로 (줄마다 더하던 것과 같은 식 · 고객사 선택 · 검색어 같이)
      noPriceN = 0
      moneyQ.data.filter((r) => cust === 'all' || r.customer_code === cust).forEach((r) => {
        const y = r.y == null ? '' : String(r.y), k2 = r.usd ? fx : 1, a = +r.amt || 0, d = +r.done || 0
        noPriceN += +r.no_price || 0
        if (y !== yr) { if (!y) m.noDue += a * k2; else if (y > yr) m.later += a * k2; return }
        if (r.usd) { m.usd += a; m.doneUsd += d } else { m.krw += a; m.doneKrw += d }
        const c = (m.byCust[r.customer_code] ||= { total: 0, done: 0 })
        c.total += a * k2; c.done += d * k2
      })
      m.fromDb = true
    } else scoped.filter((l) => !l.st.cancelled).forEach((l) => {
      const y = String(l.due_date || '').slice(0, 4)
      if (y !== yr) { const a = amountOf(l) * (isUsd(l.o) ? fx : 1); if (!y) m.noDue += a; else if (y > yr) m.later += a; return }
      const a = amountOf(l), d = Math.min(+l.delivered_qty || 0, +l.qty || 0) * (+l.unit_price || 0)
      if (isUsd(l.o)) { m.usd += a; m.doneUsd += d } else { m.krw += a; m.doneKrw += d }
      const c = (m.byCust[l.o.customer_code] ||= { total: 0, done: 0 }), k = isUsd(l.o) ? fx : 1
      c.total += a * k; c.done += d * k
    })
    m.total = m.krw + m.usd * fx
    m.done = m.doneKrw + m.doneUsd * fx
    // 단가 없는 품목 — 연도 상관없이 (금액 합계에서 빠지는 줄). 눌러서 목록으로 본다 (v4.90.4)
    const noPrice = scoped.filter((l) => KPI_PICK.noPrice(l))
    const odd = scoped.filter((l) => KPI_PICK.odd(l))
    m.yr = yr
    return { unconfirmed, unconfLater, waiting, oldNoReply, risk, late, monthPos, money: m, pos, noPrice, noPriceN: noPriceN ?? noPrice.length, odd }
  }, [scoped, orders, month, today, cust, fx, usingFull, moneyQ.data, moneyQ.error, showMoney])

  const lines = useMemo(() => {
    if (isLoading) return []                 // 지난 이력까지 받는 동안 — 반쯤 받은 목록을 잠깐 보여주지 않게 (v4.103.0)
    let r = kpi && kpi !== 'month' ? kpis[kpi] : scoped
    if (!kpi) r = r.filter((l) => inView(view, l))
    if (kpi === 'late' && lateF && lateMap) r = r.filter((l) => (lateMap.get(l.id)?.reason || LATE_NONE) === lateF)
    if (kpi === 'month') { const ids = new Set(kpis.monthPos.map((o) => o.id)); r = scoped.filter((l) => ids.has(l.order_id)) }
    // 자재불출 거르기 — 지금은 AXCELIS(기타 업체 포함)만 연결 (VM · CSK · Edwards 는 불출 기준을 정한 뒤)
    if (iss !== 'all' && issOk) r = r.filter((l) => ISS_CUST.includes(l.o.customer_code) && !!prodMap?.get(l.id)?.issued === (iss === 'yes'))
    const due = (l) => l.due_date || '9999'
    const cmp = {
      due: (a, b) => due(a).localeCompare(due(b)) || a.o.po_no.localeCompare(b.o.po_no),
      reg: (a, b) => String(b.o.registered_at).localeCompare(String(a.o.registered_at)) || (+a.line_no - +b.line_no),
      cust: (a, b) => a.o.customer_code.localeCompare(b.o.customer_code) || due(a).localeCompare(due(b)),
    }[sort]
    return [...r].sort(cmp)
  }, [scoped, kpis, kpi, view, sort, isLoading, iss, issOk, prodMap, lateF, lateMap])

  // PO별 묶기 — PO 마다 전체 줄을 다시 거르면 PO 수 × 줄 수로 느려진다 → 한 번에 묶는다 (v4.90.6)
  const poRows = useMemo(() => {
    if (mode !== 'po') return []
    const by = new Map()
    lines.forEach((l) => { if (!by.has(l.order_id)) by.set(l.order_id, []); by.get(l.order_id).push(l) })
    return [...by].map(([id, ls]) => ({ o: byOrder.get(id), ls })).filter((x) => x.o)
      .map(({ o, ls }) => ({ o, ls, s: stageOf(o), amount: ls.filter((l) => !l.st.cancelled).reduce((a, l) => a + amountOf(l), 0) }))
  }, [lines, byOrder, mode])

  // 고객사 버튼 숫자 = 진행 중 PO 수
  // 고객사 버튼 숫자 = 지금 보는 목록과 같은 기준 (v4.90.4)
  //   품번별 → 품목 줄 수 · PO별 → PO 수 · 보기(진행 중/납품 완료/…) · 검색 · 지표 거르기를 그대로 따른다
  const counts = useMemo(() => {
    let base = allLines.filter(hit)
    if (kpi === 'month') base = base.filter((l) => isMonthPo(l.o, month))
    else if (kpi) base = base.filter((l) => KPI_PICK[kpi](l, today))
    else base = base.filter((l) => inView(view, l))
    const c = { all: new Set() }
    base.forEach((l) => { const id = mode === 'line' ? l.id : l.order_id; c.all.add(id); (c[l.o.customer_code] ||= new Set()).add(id) })
    return Object.fromEntries(Object.entries(c).map(([k2, v]) => [k2, v.size]))
  }, [allLines, k, mode, view, kpi, month, today]) // eslint-disable-line react-hooks/exhaustive-deps

  // ── 구매자재 동작 ──
  // ── 되돌리기 (v4.104.0) ── 회신 · 납품 표시 · 특이사항 확인은 묻지 않고 바로 하고, 6초 동안 「되돌리기」
  //   되돌릴 때는 바꾸기 「전」 줄 값(누른 순간 화면에 있던 그대로)을 다시 저장 → 변경 이력에도 「(되돌림)」으로 남는다
  const snack = useUndoSnack(6000)
  const [ask, confirmEl] = useConfirm()
  // 처음 쓰는 영업 · 타부서 안내 — 이 브라우저에서 처음 열 때 한 번 (v4.104.0)
  const coach = useCoach('orders-sales', [
    { sel: '[data-check-all], [data-check-all-m]', title: '① 체크해서 자재 요청', body: '단품으로 바로 납품하는 품목은 줄 앞 칸을 체크하고 위에 뜨는 「📦 자재 요청」을 누르세요. 구매자재가 렉에 챙겨 둡니다.' },
    { sel: '[data-odd-btn]', title: '② 특이사항 확인', body: '바로 앞 PO 와 Rev · 단가가 다르거나 메모에 ⚠ 가 있는 줄만 모아 봅니다. 고객사에 다시 확인할 것이 있는지 먼저 보세요.' },
    { sel: '[data-open-upload]', title: '③ 새 PO 는 PDF 로', body: '고객사 발주서 PDF 를 올리면 품번 · 수량 · 납기가 자동으로 들어갑니다. 같은 PO 를 다시 올리면 바뀐 것만 반영됩니다.' },
  ], !isBuy && !pLoading && !isLoading && tab === 'list')
  // 칸 일부만 받은 지난 줄(PO 상세를 아직 다 못 받은 때)이 섞이면 「전」 값을 몰라 되돌리기를 내놓지 않는다
  const undoable = (ls) => ls.length > 0 && ls.every((l) => !l._slim)
  const undoMut = async (prev, fields, opt, unconfirm = []) => {
    const r = await restoreLineFields(prev, fields, meName, { ...opt, unconfirm })
    patchLines((l) => r.patches.get(l.id) || null)
    if (unconfirm.length) patchHead(unconfirm, () => ({ confirmed_at: null, confirmed_name: null }))
    if (fields === REPLY_FIELDS) qc.invalidateQueries({ queryKey: ['menuAlerts'] })   // 메뉴 「미확인」 숫자
    // 납품 되돌림 — CSK 생산관리 호기도 맞춘다 (v4.110.0)
    if (fields === DLV_FIELDS) await syncProd(prev)
  }
  // 수주대장 납품 → CSK 생산관리 호기 완료 · 되돌림 (v4.110.0). 실패해도 납품 저장은 그대로 — 안내만
  const syncProd = async (ls) => {
    // Edwards — 납품 표시 · 취소 · 되돌림 뒤 생산관리 완료 · 완료 취소를 바로 (v4.295.0)
    if ((ls || []).some((l) => (l.o?.customer_code || l.customer_code) === 'ED')) runEdAfterOrder(meName, qc)
    const plnds = cskPlndsOf(ls)
    if (!plnds.length) return null
    try {
      const r = await syncCskProdDone(plnds, meName)
      if (r.done.length || r.undone.length) { qc.invalidateQueries({ queryKey: ['production', 'CSK'] }); toastSuccess(cskProdMsg(r)) }
      return r
    } catch (e) {
      toastError('생산관리 호기 반영 실패 — 생산관리에서 상태를 직접 바꿔 주세요: ' + (e?.message || e))
      return null
    }
  }
  // 초도품 대상 지정 (v4.203.0) — 영업이 고른 줄 → 초도품 진행관리 (Edwards = PPAP) · 품질은 진행관리 「새 접수」로 앎
  const faMut = useMutation({
    mutationFn: (ls) => designateFa(ls, meName),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['orderFaMap'] }); qc.invalidateQueries({ queryKey: ['faList'] })
      setChecked(new Set())
      toastSuccess(`초도품 진행관리에 ${r.added}건 등록${r.linked ? ` · 기존 건 연결 ${r.linked}` : ''}${r.skip.length ? ` · 건너뜀 ${r.skip.length} (${r.skip.slice(0, 2).join(', ')})` : ''} — 품질 「새 접수」에 보입니다`)
    },
    onError: (e) => toastError(e.message),
  })
  const replyMut = useMutation({
    // 이 회신으로 처음 「확인」되는 PO — 되돌리면 다시 미확인으로
    mutationFn: ({ ls, form }) => replyLines(ls, form, meName),
    onSuccess: (r, v) => {
      const ids = new Set(r.ids)
      patchLines((l) => (ids.has(l.id) ? r.patch : null))
      patchHead(r.orderIds, (o) => (o.confirmed_at ? {} : r.head))
      setChecked(new Set()); qc.invalidateQueries({ queryKey: ['menuAlerts'] })
      const msg = `${r.lines}품목 「${v.form.reply}」 회신 저장 → 영업 화면에 표시`
      if (undoable(v.ls)) snack.show(msg, () => undoMut(v.ls, REPLY_FIELDS, { field: 'reply', textOf: replyTextOf, label: '회신' }, r.confirmedIds || []))
      else toastSuccess(msg)
    },
    onError: (e) => toastError(e.message),
  })
  // 특이사항 확인 / 확인 취소 (v4.101.0) — 화면 데이터만 고친다 (oddsOf 가 다시 돌며 목록 · 숫자에서 빠짐)
  const oddMut = useMutation({
    mutationFn: ({ ls, on = true }) => okOddLines(ls, meName, on),
    onSuccess: (r, v) => {
      patchLines((l) => r.patches.get(l.id) || null)
      if (v.on !== false) setChecked((s) => { const n = new Set(s); r.patches.forEach((_, id) => n.delete(id)); return n })
      const prev = v.ls.filter((l) => r.patches.has(l.id))
      const sl = r.sale && v.on !== false ? (r.sale.err ? ` · 판매 실적가 기록 실패 (${r.sale.err})` : r.sale.n ? ` · 단가 ${r.sale.n}건을 판매 실적가로 저장` : '') + (r.sale.skip ? ` · 품목 연결 없는 ${r.sale.skip}줄은 실적가 못 남김` : '') : ''
      const msg = (v.on === false ? `특이사항 확인 취소 ${r.n}줄 — 다시 목록에 나옵니다` : `특이사항 ${r.n}줄 확인 — 목록에서 빠졌습니다`) + sl
      if (undoable(prev)) snack.show(msg, () => undoMut(prev, ODD_FIELDS, { field: 'odd_ok', textOf: (l) => l.odd_ok || null, label: '특이사항 확인' }))
      else toastSuccess(msg)
    },
    onError: (e) => toastError(/odd_ok/.test(e.message || '') ? ODD_OK_SQL_HINT : '저장 실패: ' + e.message),
  })
  const dlvMut = useMutation({
    mutationFn: ({ ls, on, date }) => markDelivered(ls, on, meName, date),
    onSuccess: (r, v) => {
      patchLines((l) => r.patches.get(l.id) || null); setChecked(new Set())
      syncProd(v.ls)   // CSK — 생산관리 호기 완료 · 취소 (결과는 따로 안내)
      const msg = `${v.on ? '납품 표시' : '납품 취소'} ${v.ls.length}품목`
      if (v.ls.length && undoable(v.ls)) snack.show(msg, () => undoMut(v.ls, DLV_FIELDS, { field: 'delivered', textOf: (l) => String(+l.delivered_qty || 0), label: v.on ? '납품 표시' : '납품 취소' }))
      else if (v.ls.length) toastSuccess(msg)
    },
    onError: (e) => toastError('저장 실패: ' + e.message),
  })
  const revMut = useMutation({
    mutationFn: ({ l, v }) => setLineRev(l, v, meName),
    onSuccess: (r) => { if (Object.keys(r.patch).length) { patchLines((l) => (l.id === r.id ? r.patch : null)); toastSuccess('Rev 저장 — 생산관리 호기는 다음 「↻ PO 연동」 때 따라감') } },
    onError: (e) => toastError(/brev/.test(e.message || '') ? 'BREV 칸이 아직 없습니다 — 수주대장_SREV_BREV_반영_261026.sql 을 먼저 실행하세요' : 'Rev 저장 실패: ' + e.message),
  })
  // 미납 사유 넣기 · 바꾸기 · 지우기 (v4.190.0) — 화면은 받아 둔 사유 표만 고친다
  const lateMut = useMutation({
    mutationFn: ({ ls, reason, memo }) => setLateReason(ls, reason, memo, meName, lateMap),
    onSuccess: (r, v) => {
      qc.setQueryData(['orderLate'], (old) => { const m = new Map(old || []); r.ids.forEach((id) => (r.row ? m.set(id, { line_id: id, ...r.row }) : m.delete(id))); return m })
      if (v.ls.length > 1 || !r.row) toastSuccess(r.row ? `미납 사유 「${r.row.reason}」 ${r.ids.length}품목` : `미납 사유 지움 ${r.ids.length}품목`)
    },
    onError: (e) => toastError(e.message),
  })
  // PO 확인 처리 (v4.190.0) — 회신은 나중에 하더라도 접수 확인만 먼저 · 고른 줄의 PO 를 한꺼번에 · 6초 되돌리기
  const confirmMut = useMutation({
    mutationFn: ({ ls }) => confirmOrders(ls.filter((l) => !l.o.confirmed_at).map((l) => l.order_id), meName),
    onSuccess: (r) => {
      patchHead(r.ids, () => r.head)
      setChecked(new Set()); qc.invalidateQueries({ queryKey: ['menuAlerts'] })
      const msg = r.ids.length ? `PO ${r.ids.length}건 확인 처리 — 「미확인」에서 빠졌습니다 (회신은 따로)` : '이미 모두 확인된 PO 입니다'
      if (r.ids.length) snack.show(msg, async () => { await unconfirmOrders(r.ids); patchHead(r.ids, () => ({ confirmed_at: null, confirmed_name: null })); qc.invalidateQueries({ queryKey: ['menuAlerts'] }) })
      else toastSuccess(msg)
    },
    onError: (e) => toastError('확인 처리 실패: ' + e.message),
  })
  const relMut = useMutation({
    mutationFn: ({ ls, date }) => setReleaseDate(ls, date, meName),
    onSuccess: (r) => { const ids = new Set(r.ids); patchLines((l) => (ids.has(l.id) ? r.patch : null)); toastSuccess('협력사 불출일 저장') },
    onError: (e) => toastError(/release_date/.test(e.message || '') ? '불출일 칸이 아직 없습니다 — 수주대장_에드워드납기_반영_261023.sql 을 먼저 실행하세요' : '저장 실패: ' + e.message),
  })
  const [relDate, setRelDate] = useState('')
  // 납기 일괄 변경 (v4.141.0, 영업 요청) — 고객사가 납기를 옮겨 달라고 하면 체크한 줄을 한 번에 · 6초 되돌리기
  const [dueDate, setDueDate] = useState('')
  const [dlvDate, setDlvDate] = useState('')       // 납품일 (v4.224.0) — 비우면 오늘
  const dueMut = useMutation({
    mutationFn: ({ ls, date, reason }) => setDueDates(ls, date, reason, meName),
    onSuccess: (r) => {
      patchLines((l) => r.patches.get(l.id) || null); setChecked(new Set()); setDueDate('')
      if ((r.ls || []).some((l) => l.o?.customer_code === 'ED')) runEdAfterOrder(meName, qc)   // Edwards 납기 → 생산관리 납품요청일 (v4.295.0)
      if (r.reset) qc.invalidateQueries({ queryKey: ['menuAlerts'] })
      const msg = `납기 변경 ${r.n}품목${r.reset ? ` · 회신 초기화 ${r.reset}` : ''}`
      if (undoable(r.ls)) snack.show(msg, () => undoMut(r.ls, DUE_FIELDS, { field: 'due_date', textOf: (l) => l.due_date || null, label: '납기 변경' }))
      else toastSuccess(msg)
    },
    onError: (e) => toastError('납기 변경 실패: ' + e.message),
  })
  async function bulkDue() {
    if (!dueDate) return
    const ls = checkedLines.filter((l) => (l.due_date || '') !== dueDate)
    if (!ls.length) { toastError(`고른 품목이 이미 납기 ${dueDate} 입니다`); return }
    const pulled = ls.filter((l) => l.reply && l.due_date && dueDate < l.due_date)
    const same = checkedLines.length - ls.length
    const r = await ask({
      title: `${ls.length}품목 납기를 ${dueDate} 로 바꿀까요?`,
      desc: [pulled.length ? `납기가 당겨지는 ${pulled.length}품목은 구매자재 회신이 지워져 다시 회신을 받습니다.` : '',
        same ? `이미 ${dueDate} 인 ${same}품목은 건너뜁니다.` : '', '변경 이력에 남고, 저장 뒤 6초 동안 되돌릴 수 있습니다.'].filter(Boolean).join(' '),
      items: ls.slice(0, 6).map((l) => `${l.items?.std_code || l.raw_pn || '—'} · ${l.o?.po_no || ''} · ${l.due_date || '납기 없음'} → ${dueDate}${pulled.includes(l) ? ' (회신 다시)' : ''}`),
      more: Math.max(0, ls.length - 6),
      input: { label: '사유 (선택)', placeholder: '예: 고객사 요청 · 장비 일정 변경' },
      okText: '납기 변경',
    })
    if (!r) return
    dueMut.mutate({ ls, date: dueDate, reason: typeof r === 'object' ? r.value : '' })
  }
  // 두 일괄 줄(영업 · 구매자재)에 같이 쓰는 「📅 납기 변경」 칸
  const dlvDateCtl = (
    <label className="flex items-center gap-1 text-[11px] font-bold text-slate-500 whitespace-nowrap" title="실제로 납품한 날 — 비우면 오늘. 납기는 그대로 두고 납품일이 따로 남습니다" data-bulk-dlv-date-ctl>납품일
      <input type="date" value={dlvDate} max={todayISO()} onChange={(e) => setDlvDate(e.target.value)} data-bulk-dlv-date className="px-2 py-1 text-xs border border-slate-200 rounded-lg" />
    </label>
  )
  const dueCtl = (
    <label className="flex items-center gap-1.5 text-[11px] font-bold text-slate-500 whitespace-nowrap" title="고객사가 납기를 옮겨 달라고 할 때 — 체크한 품목의 납기를 한 번에 바꿉니다" data-bulk-due-ctl>📅 납기
      <input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} data-bulk-due-date className="px-2 py-1 text-xs border border-slate-200 rounded-lg" />
      <button type="button" disabled={!dueDate || dueMut.isPending} onClick={bulkDue} data-bulk-due className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-bold bg-white border border-slate-300 disabled:opacity-40">{dueMut.isPending && <Spin />}변경</button>
    </label>
  )

  const headMut = useMutation({
    mutationFn: async ({ id, patch, log }) => {
      const { error } = await supabase.from('pm_order').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', id)
      if (error) throw error
      if (log) { const { error: e2 } = await supabase.from('pm_order_change').insert({ order_id: id, source: 'manual', changed_name: meName, ...log }); if (e2) throw e2 }
      return { id, patch }
    },
    onSuccess: (r) => { patchHead([r.id], () => ({ ...r.patch, updated_at: new Date().toISOString() })); if ('confirmed_at' in r.patch) qc.invalidateQueries({ queryKey: ['menuAlerts'] }); toastSuccess('저장했습니다') },
    onError: (e) => toastError(/ship_to/.test(e.message || '') ? '납품처 칸이 아직 없습니다 — 수주대장_납품처_261023.sql 을 먼저 실행하세요' : /'note'/.test(e.message || '') ? NOTE_SQL_HINT : '저장 실패: ' + e.message),
  })
  const delMut = useMutation({
    mutationFn: async (id) => {
      // 생산관리 호기가 잡혀 있는 PO 는 지우지 않는다 — 지우면 줄과 함께 호기 연결(pm_prod_order_link)이 사라진다 (v4.156.0)
      const lineIds = (byOrder.get(id)?.lines || []).map((l) => l.id)
      for (let i = 0; i < lineIds.length; i += 150) {
        const { data: lk, error: le } = await supabase.from('pm_prod_order_link').select('production_id').in('order_line_id', lineIds.slice(i, i + 150)).limit(1)
        if (le && !/does not exist|schema cache|42P01/i.test(le.message || '')) throw le
        if (lk?.length) throw new Error('생산관리 호기가 연결된 PO 라 지울 수 없습니다 — 필요 없는 줄은 「취소」로 처리하세요 (호기 연결은 취소 때 풀립니다)')
      }
      const { error } = await supabase.from('pm_order').delete().eq('id', id); if (error) throw error
    },
    onSuccess: (_, id) => { const o = byOrder.get(id); if (o) logActivity('delete', 'pm_order', o.po_no, `수주대장에서 PO 삭제 · 품목 ${o.lines.length}`, null, orderCustName(o)); setPoOpen(null); patchLocal((os) => os.filter((x) => x.id !== id)); toastSuccess('삭제했습니다') },
    onError: (e) => toastError('삭제 실패: ' + e.message),
  })

  // 줄 취소 · 되돌리기 · 정식 PO 번호 · 명세서번호 — 편집 권한이면 누구나 (v4.94.0)
  const cancelMut = useMutation({
    mutationFn: ({ ls, reason, memo }) => cancelLines(ls, reason, memo, meName),
    onSuccess: (r) => { const ids = new Set(r.ids); patchLines((l) => (ids.has(l.id) ? r.patch : null)); qc.invalidateQueries({ queryKey: ['production'], exact: false }); qc.invalidateQueries({ queryKey: ['lineProdMap'] }); toastSuccess(`${r.ids.length}품목 취소 — 변경 이력에 남았습니다`) },
    onError: (e) => toastError(e.message),
  })
  const uncancelMut = useMutation({
    mutationFn: (ls) => uncancelLines(ls, meName),
    onSuccess: (r) => { const ids = new Set(r.ids); patchLines((l) => (ids.has(l.id) ? r.patch : null)); qc.invalidateQueries({ queryKey: ['production'], exact: false }); qc.invalidateQueries({ queryKey: ['lineProdMap'] }); toastSuccess('취소를 되돌렸습니다') },
    onError: (e) => toastError(e.message),
  })
  const promoteMut = useMutation({
    mutationFn: ({ o, no }) => promotePo(o, no, meName),
    onSuccess: (r) => { patchHead([r.id], () => r.patch); toastSuccess(`정식 PO ${r.patch.po_no} 로 바꿨습니다`) },
    onError: (e) => toastError(e.message),
  })
  const renameMut = useMutation({
    mutationFn: ({ o, no }) => renamePo(o, no, meName),
    onSuccess: (r) => { patchHead([r.id], () => r.patch); toastSuccess(`PO 번호를 ${r.patch.po_no} 로 고쳤습니다`) },
    onError: (e) => toastError(e.message),
  })
  const slipMut = useMutation({
    mutationFn: ({ o, slip }) => setSlipNo(o, slip, meName),
    onSuccess: (r) => { patchHead([r.id], () => r.patch); toastSuccess('명세서번호 저장') },
    onError: (e) => toastError(e.message),
  })

  const [axPrev, setAxPrev] = useState(null)
  const [axBusy, setAxBusy] = useState(false)
  const axFileRef = useRef(null)
  // 한 번 올리면 둘 다 (v4.101.0) — AXCELIS 고객사 id 를 찾아 「고객사 PO」 업로드 창을 이 파일로 연다
  //   (고객사 id 를 못 찾으면 예전처럼 수주대장만 반영)
  const [cpoFile, setCpoFile] = useState(null)
  const { data: axCsId } = useQuery({
    queryKey: ['axCustomerId'],
    queryFn: async () => { const { data } = await supabase.from('customers').select('id,code').ilike('code', 'ax').limit(1); return data?.[0]?.id || null },
    staleTime: 60 * 60 * 1000,
  })
  const pickAxFile = (file) => { if (!file) return; if (axCsId) setCpoFile(file); else axPreview(file) }
  // AXCELIS PO 엑셀(「고객사 PO」에 올리는 그 파일)을 골라 바로 읽는다 — Current Data + Received (v4.90.5)
  async function axPreview(file) {
    if (!file) return
    setAxBusy(true)
    try {
      const XLSX = await import('xlsx')
      const buf = await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => no(r.error); r.readAsArrayBuffer(file) })
      const wb = XLSX.read(buf, { type: 'array', cellDates: true })
      const parsed = parseAxPoWorkbook(XLSX, wb)
      const pv = await axSyncPreview(parsed.rows, parsed.rcvDone, parsed.tp)
      setAxPrev({ ...pv, fileName: file.name, stats: parsed.stats })
    } catch (e) { toastError('PO 엑셀 읽기 실패: ' + e.message) }
    setAxBusy(false)
  }
  async function axRun() {
    setAxBusy(true)
    try { const r = await axSyncRun(axPrev, meName); toastSuccess(`PO 엑셀 반영 — 새 PO ${r.created}건 · 바뀐 품목 ${r.changed}${r.tpCreated || r.tpAdded ? ` · 3rd party 새 PO ${r.tpCreated} · 줄 추가 ${r.tpAdded}` : ''}${r.resets ? ` · 재회신 ${r.resets}` : ''}${r.kept ? ` · 회신 유지(특이사항) ${r.kept}` : ''}${r.orderDate ? ` · 발주일 채움 ${r.orderDate}` : ''}`); setAxPrev(null); refresh() } catch (e) { toastError('반영 실패: ' + e.message) }
    setAxBusy(false)
  }

  // 목록이 길면 화면이 무거움 — 100건씩 펼치고 「더 보기」 (v4.90.3)
  const PAGE = 100
  const [limit, setLimit] = useState(PAGE)
  useEffect(() => { setLimit(PAGE) }, [mode, cust, q, view, kpi, sort, iss])
  const shownLines = useMemo(() => lines.slice(0, limit), [lines, limit])
  const shownPos = useMemo(() => poRows.slice(0, limit), [poRows, limit])
  const totalN = mode === 'line' ? lines.length : poRows.length
  const liveVisible = shownLines.filter((l) => !l.st.cancelled)
  const checkedLines = liveVisible.filter((l) => checked.has(l.id))
  // 고른 품목 복사 → 직접 등록 (v4.223.0) — 같은 품목이 반복되는 업체(에스엔지 등). 품번 · 품명 · 수량 · 단가를 가져오고 PO번호 · 발주일 · 납기는 새로
  function copyToEntry() {
    const keys = new Set(checkedLines.map((l) => orderCustKey(l.o)))
    if (keys.size > 1) { toastError('같은 고객사(업체) 품목만 골라 주세요 — 지금 ' + [...new Set(checkedLines.map((l) => orderCustName(l.o)))].join(' · ')); return }
    const ls = checkedLines.slice().sort((a, b) => String(a.o.po_no).localeCompare(String(b.o.po_no)) || String(a.line_no).localeCompare(String(b.line_no)) || String(a.del_line).localeCompare(String(b.del_line)))
    const o = ls[0].o
    setEntryInit({
      cust: o.customer_code, customer_name: o.customer_name || '', ship_to: o.ship_to || '', note: o.note || '', currency: o.currency || null, ccn: o.ccn || null,
      from: [...new Set(ls.map((l) => l.o.po_no))],
      lines: ls.map((l) => ({ pn: l.raw_pn || l.items?.std_code || '', desc: l.raw_desc || '', spec: l.spec || null, rev: l.rev || null, qty: Number(l.qty) || 0, price: l.unit_price ?? null, due: '' })),
    })
    setEntry('one')
  }
  const copyBtn = editable && <button type="button" onClick={copyToEntry} data-bulk-copy title="고른 품목으로 새 PO 를 등록 — 품번 · 품명 · 수량 · 단가를 그대로 가져오고, PO번호 · 발주일 · 납기만 새로 넣습니다 (같은 품목이 반복되는 발주)"
    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-white border border-violet-300 text-violet-700">📋 복사해서 새 등록</button>
  // 두 일괄 줄에 같이 쓰는 「미납 사유」 칸 (v4.190.0) — 고른 줄 중 납기 지난 것에만 들어간다
  const lateChecked = lateMap ? checkedLines.filter((l) => KPI_PICK.late(l, today)) : []
  const lateCtl = lateMap && editable && (
    <label className="flex items-center gap-1.5 text-[11px] font-bold text-slate-500 whitespace-nowrap" title="고른 품목 중 납기 지난 줄에 왜 못 나갔는지를 한 번에 넣습니다 (자리 고정 — 납기 지난 줄이 없으면 흐리게)">미납 사유
      <select value="" disabled={lateMut.isPending || !lateChecked.length} onChange={(e) => { const v = e.target.value; if (v) lateMut.mutate({ ls: lateChecked, reason: v === '-' ? '' : v }, { onSuccess: () => setChecked(new Set()) }) }} data-bulk-late className="px-2 py-1 text-xs border border-slate-200 rounded-lg bg-white">
        <option value="">{lateChecked.length ? `${lateChecked.length}줄에 넣기…` : '납기 지난 줄 없음'}</option>
        {LATE_REASONS.map((r) => <option key={r} value={r}>{r}</option>)}
        <option value="-">사유 지우기</option>
      </select>
    </label>
  )
  const toggle = (id) => setChecked((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n })
  // PO 한 번에 고르기 (v4.198.0) — 이 PO 의 보이는 줄을 전부 고르거나 전부 풂 (회신 · 확인 처리를 PO 단위로)
  const pickPo = (orderId) => setChecked((s) => {
    const ids = liveVisible.filter((l) => l.order_id === orderId).map((l) => l.id)
    const n = new Set(s), all = ids.every((id) => n.has(id))
    ids.forEach((id) => (all ? n.delete(id) : n.add(id)))
    return n
  })
  const poLineN = new Map(); liveVisible.forEach((l) => poLineN.set(l.order_id, (poLineN.get(l.order_id) || 0) + 1))
  const allOn = liveVisible.length > 0 && liveVisible.every((l) => checked.has(l.id))

  if (error && /pm_order/.test(error.message || '')) {
    return (
      <div className="rounded-xl border border-amber-200 bg-amber-50 p-5 text-sm text-amber-800">
        수주대장 표가 아직 없습니다. Supabase SQL Editor 에서 <b>수주대장_261023.sql</b> 을 먼저 실행해 주세요.
        <div className="text-xs mt-1 text-amber-600">{error.message}</div>
      </div>
    )
  }
  const m = kpis.money
  const pos = kpis.pos
  const lateNoReason = lateMap ? kpis.late.filter((l) => !lateMap.get(l.id)?.reason).length : 0   // 납기 지남 중 사유 없는 줄 (v4.200.0)
  const kpiBtn = (key) => ({ on: kpi === key, onClick: () => { setLateF(null); setKpi(kpi === key ? null : key) } })
  const sel = 'text-xs font-semibold border border-slate-200 rounded-lg px-2.5 py-2 bg-white text-slate-600'

  return (
    <div className="space-y-4 min-w-0" data-order-intake data-view={isBuy ? 'buy' : 'sales'}>
      {fastFailed && !usingFull && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 flex flex-wrap items-center gap-3" data-fast-failed>
          <span>수주대장 목록을 불러오지 못했습니다 — 서버가 붐비거나 연결이 잠깐 끊겼을 수 있습니다.</span>
          <button type="button" onClick={() => fastQ.refetch()} className="px-3 py-1.5 rounded-lg bg-white border border-red-200 font-bold hover:bg-red-100">다시 불러오기</button>
        </div>
      )}
      {locked && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-800 flex flex-wrap items-center gap-2" data-order-cache>
          <span className="font-bold">⏳ {cacheAgo(cacheAt)} 목록을 먼저 보여 주는 중</span>
          <span>{fastQ.isFetching ? '— 새 목록을 받고 있어요. 받으면 회신 · 납품 표시를 할 수 있어요' : '— 새 목록을 받지 못했어요'}</span>
          {!fastQ.isFetching && <button type="button" onClick={() => fastQ.refetch()} className="px-2.5 py-1 rounded-lg bg-white border border-amber-300 font-bold hover:bg-amber-100">다시 받기</button>}
        </div>
      )}
      <PageHead crumb="영업" title="수주대장"
        desc={<>전장 고객사 PO 를 발주서 PDF 로 접수하고, 구매자재가 품번마다 확인 · 회신합니다. 같은 PO 를 다시 올리면 바뀐 것만 반영되고 변경 이력이 남습니다.
          {isBuy ? ' 품번을 체크해 한꺼번에 회신하세요.' : ' 구매자재 회신은 결론 · 준비일 · 메모만 보입니다.'}</>}>
        {/* 계정 정보를 받는 동안엔 비워 둔다 — 구매자재인데 잠깐 「영업 · 타부서 화면」으로 보이던 것 (v4.104.0) */}
        {pLoading ? <SkelBar w={110} h={24} className="rounded-full" />
          : <span className={`shrink-0 whitespace-nowrap px-3 py-1 rounded-full text-xs font-bold ${isBuy ? 'bg-violet-100 text-violet-700' : 'bg-blue-100 text-blue-700'}`} data-view-badge>{isBuy ? '구매자재 화면' : '영업 · 타부서 화면'}</span>}
        {isAdmin && isPurchasing(profile) && (
          <button type="button" onClick={() => { setAsSales((v) => !v); setChecked(new Set()) }} data-as-sales
            title="영업 · 타부서 계정이 보는 화면을 미리 봅니다 (관리자만)"
            className={`shrink-0 whitespace-nowrap px-3 py-1 rounded-full text-xs font-bold border ${asSales ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-slate-600 border-slate-200 hover:border-slate-300'}`}>
            {asSales ? '구매자재 화면으로 돌아가기' : '영업 화면으로 보기'}
          </button>
        )}
        {!isBuy && !pLoading && tab === 'list' && (
          <button type="button" onClick={coach.start} data-coach-again
            className="shrink-0 whitespace-nowrap px-3 py-1 rounded-full text-xs font-bold border bg-white text-slate-500 border-slate-200 hover:border-slate-300">💡 안내 다시 보기</button>
        )}
      </PageHead>
      {snack.el}{confirmEl}{coach.el}

      <nav className="flex gap-1 border-b border-slate-200 overflow-x-auto" aria-label="수주대장 탭" data-oi-tabs>
        {[['list', '수주 목록'], ['ecount', '이카운트 대조'], ['cleanup', '코드 · BOM 정리']].map(([k, l]) => (
          <button key={k} type="button" onClick={() => goTab(k)} data-oi-tab={k}
            className={`px-4 py-2.5 text-[13.5px] whitespace-nowrap -mb-px border-b-2 ${tab === k ? 'font-extrabold text-violet-700 border-violet-600' : 'font-bold text-slate-500 border-transparent hover:text-slate-700'}`}>
            {l}{k === 'cleanup' && unregCount > 0 && <span className="ml-1.5 px-1.5 py-[1px] rounded-full bg-red-50 text-red-600 text-[11px] font-bold" data-unreg-count>미등록 {unregCount.toLocaleString('ko-KR')}</span>}
          </button>
        ))}
      </nav>
      {tab !== 'list' && (
        <Suspense fallback={<div className="bg-white border border-slate-200 rounded-xl overflow-hidden"><table className="w-full"><tbody><SkeletonRows cols={6} rows={5} /></tbody></table></div>}>
          {!usingFull ? <div className="bg-white border border-slate-200 rounded-xl overflow-hidden" data-full-loading>
              <div className="px-4 py-2.5 text-[11.5px] text-slate-500 border-b border-slate-100 flex items-center gap-2"><Spin />지난 이력까지 불러오는 중… (처음 한 번만)</div>
              <table className="w-full"><tbody><SkeletonRows cols={6} rows={6} two={[2]} /></tbody></table>
            </div>
            : tab === 'ecount' ? <EcountMatch orders={orders} editable={editable} meName={meName} onChanged={refresh} />
            : <OrderCleanup orders={orders} editable={editable} meName={meName} onChanged={refresh} />}
        </Suspense>
      )}
      {tab === 'list' && <>
      {/* 지표 카드 — 보는 사람 할 일 순서로 (v4.200.0). 영업: 특이사항 · 납기 지남 · 조건부 · 불가 먼저 / 구매자재: 미확인 먼저 */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3" data-kpi-order={isBuy ? 'buy' : 'sales'}>
        {isBuy ? <>
        <Kpi tone="red" label="미확인" value={pos(kpis.unconfirmed)} sub={`PO 건수 · 품목 ${kpis.unconfirmed.length}줄 · 확인 예정 PO ${pos(kpis.unconfLater)}건 따로`} on={kpi === 'unconfirmed'} onClick={() => { setLateF(null); if (kpi === 'unconfirmed') setKpi(null); else { setKpi('unconfirmed'); setMode('po') } }} loading={isLoading}
          tip="지금 회신해야 할 PO 수(품목 줄이 아니라 PO). 누르면 PO별로 보입니다 — PO 번호를 눌러 「🔍 자재 점검」 뒤 회신. 확인은 회신 한 번으로 끝납니다 — 회신(가능 · 조건부 · 불가)이 없는 줄이 남은 PO 를 셉니다 (등록 1영업일 뒤 · 11월 1일 등록분부터). Edwards 는 납기 7주(불출 기준 2주 전), 기타(남일 · 두웰 등)는 납기 4주 안으로 들어온 것만 — 그 전은 「확인 예정」. 고객사가 바꿔 다시 들어와 회신이 지워진 줄도 여기로 옵니다." />
        <Kpi tone="red" label="조건부 · 불가" value={kpis.risk.length} sub={`PO ${pos(kpis.risk)}건 · 고객사 납기 협의`} {...kpiBtn('risk')} loading={isLoading}
          tip="구매자재가 「조건부」 또는 「불가」로 회신한 진행 중 줄. 영업이 메모(사유)를 보고 고객사와 납기를 협의할 대상입니다." />
        <Kpi tone="red" label="납기 지남" value={kpis.late.length} sub={`PO ${pos(kpis.late)}건 · 납기 지났는데 미납${lateNoReason ? ` · 사유 없음 ${lateNoReason}줄` : ''}`} {...kpiBtn('late')} loading={isLoading}
          tip="고객사 납기일이 오늘보다 앞인데 아직 「납품 표시」가 안 된 줄. 실제로 나갔다면 납품 표시를 해 주세요." />
        <Kpi tone="amber" label="⚠ 특이사항" value={kpis.odd.length} sub={`영업 확인 · Rev ${kpis.odd.filter((l) => l.odd.rev).length} · 단가 ${kpis.odd.filter((l) => l.odd.price).length}${kpis.odd.some((l) => l.odd.note) ? ` · 메모 ${kpis.odd.filter((l) => l.odd.note).length}` : ''}${kpis.odd.some((l) => l.odd.chg) ? ` · 납기 · 분할 ${kpis.odd.filter((l) => l.odd.chg).length}` : ''}`}
          on={kpi === 'odd'} onClick={() => { setLateF(null); setKpi(kpi === 'odd' ? null : 'odd'); setMode('line') }} loading={isLoading}
          tip={`영업이 고객사에 다시 확인할 줄 — 같은 품목의 바로 앞 PO 와 Rev 가 다르거나 · 단가가 ${ODD_PRICE_PCT}% 넘게 다르거나 · 메모에 ⚠ 가 있거나 · 이미 회신했는데 고객사가 납기를 당기거나 분할한 진행 중 줄. 확인했으면 줄의 「✓ 확인」을 누르면 빠집니다.`} />
        </> : <>
        <Kpi tone="amber" label="⚠ 특이사항" value={kpis.odd.length} sub={`영업 확인 · Rev ${kpis.odd.filter((l) => l.odd.rev).length} · 단가 ${kpis.odd.filter((l) => l.odd.price).length}${kpis.odd.some((l) => l.odd.note) ? ` · 메모 ${kpis.odd.filter((l) => l.odd.note).length}` : ''}${kpis.odd.some((l) => l.odd.chg) ? ` · 납기 · 분할 ${kpis.odd.filter((l) => l.odd.chg).length}` : ''}`}
          on={kpi === 'odd'} onClick={() => { setLateF(null); setKpi(kpi === 'odd' ? null : 'odd'); setMode('line') }} loading={isLoading}
          tip={`영업이 고객사에 다시 확인할 줄 — 같은 품목의 바로 앞 PO 와 Rev 가 다르거나 · 단가가 ${ODD_PRICE_PCT}% 넘게 다르거나 · 메모에 ⚠ 가 있거나 · 이미 회신했는데 고객사가 납기를 당기거나 분할한 진행 중 줄. 확인했으면 줄의 「✓ 확인」을 누르면 빠집니다.`} />
        <Kpi tone="red" label="납기 지남" value={kpis.late.length} sub={`PO ${pos(kpis.late)}건 · 납기 지났는데 미납${lateNoReason ? ` · 사유 없음 ${lateNoReason}줄` : ''}`} {...kpiBtn('late')} loading={isLoading}
          tip="고객사 납기일이 오늘보다 앞인데 아직 「납품 표시」가 안 된 줄. 실제로 나갔다면 납품 표시를 해 주세요." />
        <Kpi tone="red" label="조건부 · 불가" value={kpis.risk.length} sub={`PO ${pos(kpis.risk)}건 · 고객사 납기 협의`} {...kpiBtn('risk')} loading={isLoading}
          tip="구매자재가 「조건부」 또는 「불가」로 회신한 진행 중 줄. 영업이 메모(사유)를 보고 고객사와 납기를 협의할 대상입니다." />
        <Kpi tone="red" label="미확인" value={pos(kpis.unconfirmed)} sub={`PO 건수 · 품목 ${kpis.unconfirmed.length}줄 · 확인 예정 PO ${pos(kpis.unconfLater)}건 따로`} on={kpi === 'unconfirmed'} onClick={() => { setLateF(null); if (kpi === 'unconfirmed') setKpi(null); else { setKpi('unconfirmed'); setMode('po') } }} loading={isLoading}
          tip="지금 회신해야 할 PO 수(품목 줄이 아니라 PO). 누르면 PO별로 보입니다 — PO 번호를 눌러 「🔍 자재 점검」 뒤 회신. 확인은 회신 한 번으로 끝납니다 — 회신(가능 · 조건부 · 불가)이 없는 줄이 남은 PO 를 셉니다 (등록 1영업일 뒤 · 11월 1일 등록분부터). Edwards 는 납기 7주(불출 기준 2주 전), 기타(남일 · 두웰 등)는 납기 4주 안으로 들어온 것만 — 그 전은 「확인 예정」. 고객사가 바꿔 다시 들어와 회신이 지워진 줄도 여기로 옵니다." />
        </>}
        <Kpi tone="violet" label="이번 달 접수" value={kpis.monthPos.length} sub="PDF · 직접 등록 · AX PO 파일 (이관 제외)" {...kpiBtn('month')} loading={isLoading}
          tip="이번 달에 PDF 올리기 · 직접 등록 · AX PO 엑셀 반영으로 새로 들어온 PO 수(품목 줄이 아니라 PO). 엑셀 여러 건 · 이미 끝난 PO 를 들인 이관분은 세지 않습니다." />
      </div>

      {(kpis.unconfLater.length > 0 || kpis.oldNoReply.length > 0) && (
        <div className="flex items-center gap-x-4 gap-y-1.5 flex-wrap text-xs text-slate-500">
          {kpis.unconfLater.length > 0 && <span className="flex items-center gap-2 flex-wrap" data-unconf-later>
            <span>🕓 확인 예정 PO <b className="text-slate-700">{pos(kpis.unconfLater)}건</b> (품목 {kpis.unconfLater.length}줄) — Edwards 납기 7주 · 기타 4주 전부터 미확인으로 올라옵니다</span>
            <button type="button" onClick={() => { setLateF(null); if (kpi === 'unconfLater') setKpi(null); else { setKpi('unconfLater'); setMode('po') } }} data-unconf-later-btn
              className={`px-2 py-0.5 rounded-md border font-bold ${kpi === 'unconfLater' ? 'border-slate-700 bg-slate-700 text-white' : 'border-slate-300 bg-white text-slate-600'}`}>{kpi === 'unconfLater' ? '보는 중 ✕' : '보기'}</button>
          </span>}
          {kpis.oldNoReply.length > 0 && <span className="flex items-center gap-2 flex-wrap" data-old-noreply>
            <span>📁 11월 전 PO 회신 없음 <b className="text-slate-700">{pos(kpis.oldNoReply)}건</b> (품목 {kpis.oldNoReply.length}줄) — 미확인 숫자에서 뺌</span>
            <button type="button" onClick={() => { setLateF(null); if (kpi === 'oldNoReply') setKpi(null); else { setKpi('oldNoReply'); setMode('po') } }} data-old-noreply-btn
              className={`px-2 py-0.5 rounded-md border font-bold ${kpi === 'oldNoReply' ? 'border-slate-700 bg-slate-700 text-white' : 'border-slate-300 bg-white text-slate-600'}`}>{kpi === 'oldNoReply' ? '보는 중 ✕' : '보기'}</button>
          </span>}
        </div>
      )}

      {/* 미납 사유별 (v4.190.0) — 납기 지난 줄을 왜 못 나갔는지로 나눠 본다 · 누르면 그 사유만 */}
      {lateMap && kpis.late.length > 0 && (
        <div className={`rounded-xl border px-4 py-2.5 flex flex-wrap items-center gap-2 ${lateNoReason ? 'border-red-200 bg-red-50/60' : 'border-slate-200 bg-white'}`} data-late-sum>
          <b className={`text-xs whitespace-nowrap ${lateNoReason ? 'text-red-700' : 'text-slate-700'}`}>⏰ 납기 지남 {kpis.late.length}줄 — 사유별{lateNoReason ? ` · 사유 없음 ${lateNoReason}줄은 영업이 사유를 넣어 주세요` : ''}</b>
          {lateSummary(kpis.late, lateMap).map((x) => {
            const on = kpi === 'late' && lateF === x.reason
            return (
              <button key={x.reason} type="button" data-late-chip={x.reason} title={`${x.reason} — PO ${x.pos}건${LATE_OWNER[x.reason] ? ` · 풀 곳: ${LATE_OWNER[x.reason]}` : ''}`}
                onClick={() => { if (on) { setLateF(null) } else { setKpi('late'); setLateF(x.reason); setMode('line') } }}
                className={`px-2.5 py-1 rounded-full text-[11px] font-bold border ${x.reason === LATE_NONE ? 'bg-white text-slate-500 border-slate-300 border-dashed' : LATE_TONE[x.reason]} ${on ? 'ring-2 ring-violet-400' : ''}`}>
                {x.reason} {x.n}{LATE_OWNER[x.reason] ? <span className="font-medium opacity-70"> · {LATE_OWNER[x.reason]}</span> : null}
              </button>
            )
          })}
          <span className="text-[11px] text-slate-400">사유는 품번별 보기의 「상태」 칸에서 고르거나, 체크해서 한 번에 넣습니다</span>
        </div>
      )}

      {/* 올해 예상 매출 — 카드 줄과 따로 길게 (v4.90.3) · 고객사별 합계 / 납품 완료 / 납품 예정 (v4.90.4) · v4.185.0 기본 접힘 */}
      {!showMoney ? (
        <button type="button" onClick={() => toggleMoney(true)} data-money-show
          className={`w-full rounded-xl border px-4 md:px-5 py-2.5 flex items-center gap-2 text-left text-[12.5px] text-slate-600 hover:brightness-[0.98] ${KPI_TONE.green[0]}`}>
          <span className="font-bold text-emerald-700">💰 {today.slice(0, 4)}년 예상 매출 보기 ▸</span>
          <span className="text-[11.5px] text-slate-400">눌렀을 때만 계산합니다 (화면을 빨리 띄우려고 접어 둠 · 단가 없는 품목도 여기서)</span>
        </button>
      ) : (
      <div className={`rounded-xl border px-4 md:px-5 py-3 flex flex-wrap items-start gap-x-8 gap-y-3 min-w-0 ${KPI_TONE.green[0]}`} data-kpi="예상 매출">
        <div className="min-w-0 md:min-w-[210px]">
          <div className="text-[12px] text-slate-500 flex items-center gap-1">{m.yr}년 예상 매출 <span className="text-[11px] text-slate-400">· 올해 납기 · 발주 단가</span>
            <InfoTip text={`납기가 올해인 줄의 「수량 × PO 단가」 합계 (취소 줄 제외). 달러 PO 는 환율 ${fx.toLocaleString('ko-KR')}원으로 바꿔 더합니다. 단가가 없는 품목은 빠지니 아래 「단가 없는 품목」을 채우면 정확해집니다.`} /></div>
          <div className="text-[22px] md:text-[26px] font-extrabold leading-tight tabular-nums text-emerald-700" data-money-total>{m.na ? (m.na === 'err' ? '—' : '…') : won(m.total)}</div>
          {m.na === 'err'
            ? <div className="text-[11.5px] text-slate-500 mt-0.5" data-money-na>합계를 불러오지 못했습니다 (목록은 그대로) · <button type="button" className="underline font-semibold text-emerald-700" onClick={() => moneyQ.refetch()}>다시</button></div>
            : !m.na && <div className="text-[11.5px] text-slate-600 tabular-nums mt-0.5">납품 완료 <b>{won(m.done)}</b> · 납품 예정 <b>{won(m.total - m.done)}</b></div>}
        </div>
        {/* 휴대폰: 고객사마다 두 줄 (합계 / 완료 · 예정) — 큰 금액 4칸이 화면 밖으로 밀리던 것 (v4.90.7) */}
        <div className="md:hidden w-full divide-y divide-emerald-100 text-[12px] tabular-nums" data-money-cust-m>
          {Object.entries(ORDER_CUSTOMERS).filter(([k2]) => m.byCust[k2]).map(([k2, v]) => (
            <div key={k2} className="py-1.5" data-money-row-m={k2}>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-600 whitespace-nowrap"><span className="inline-block w-1.5 h-1.5 rounded-full mr-1.5 align-middle" style={{ background: v.color }} />{v.name}</span>
                <b className="text-slate-800">{won(m.byCust[k2].total)}</b>
              </div>
              <div className="flex justify-end flex-wrap gap-x-3 text-[11px] text-slate-500">
                <span>완료 {won(m.byCust[k2].done)}</span><span className="text-emerald-700 font-semibold">예정 {won(m.byCust[k2].total - m.byCust[k2].done)}</span>
              </div>
            </div>
          ))}
        </div>
        <table className="hidden md:table text-[12px] tabular-nums" data-money-cust>
          <thead><tr className="text-[11px] text-slate-400">
            <th className="text-left font-semibold pr-5 pb-1">고객사</th><th className="text-right font-semibold px-3 pb-1">합계</th>
            <th className="text-right font-semibold px-3 pb-1">납품 완료</th><th className="text-right font-semibold pl-3 pb-1">납품 예정</th>
          </tr></thead>
          <tbody>
            {Object.entries(ORDER_CUSTOMERS).filter(([k2]) => m.byCust[k2]).map(([k2, v]) => (
              <tr key={k2} data-money-row={k2}>
                <td className="pr-5 py-0.5 whitespace-nowrap"><span className="inline-block w-1.5 h-1.5 rounded-full mr-1.5 align-middle" style={{ background: v.color }} /><span className="text-slate-600">{v.name}</span></td>
                <td className="text-right px-3 font-bold text-slate-800">{won(m.byCust[k2].total)}</td>
                <td className="text-right px-3 text-slate-600">{won(m.byCust[k2].done)}</td>
                <td className="text-right pl-3 text-emerald-700 font-semibold">{won(m.byCust[k2].total - m.byCust[k2].done)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="w-full md:w-auto md:ml-auto text-[11px] text-slate-400 tabular-nums space-y-1 text-right">
          {m.usd > 0 && (
            <div className="flex items-center justify-end gap-1">달러 ${fmt(Math.round(m.usd))} × 환율
              <input value={fxIn} onChange={(e) => setFxIn(e.target.value.replace(/[^0-9.]/g, ''))} placeholder={String(qcfg?.sellRate || 1400)} title="달러(CCN B) PO 환율 — 비우면 매출견적 기준 판매환율" data-fx className="w-14 px-1 py-0.5 text-[11px] border border-emerald-200 rounded bg-white" /></div>
          )}
          {m.later > 0 && <div data-money-later>내년 이후 납기 {won(m.later)} 별도</div>}
          {kpis.noPriceN > 0 && (
            <button type="button" onClick={() => { setKpi(kpi === 'noPrice' ? null : 'noPrice'); setMode('line') }} data-noprice
              className={`px-2 py-1 rounded-lg font-bold border ${kpi === 'noPrice' ? 'bg-amber-100 border-amber-300 text-amber-800' : 'bg-white border-amber-200 text-amber-700 hover:bg-amber-50'}`}>
              단가 없는 품목 {kpis.noPriceN.toLocaleString('ko-KR')} (합계 제외) {kpi === 'noPrice' ? '✕' : '보기 →'}
            </button>
          )}
          <button type="button" onClick={() => toggleMoney(false)} data-money-hide className="block ml-auto text-[11px] text-slate-400 underline hover:text-slate-600">접기 ▴</button>
        </div>
      </div>
      )}

      <div className="bg-white border border-slate-200 rounded-xl p-3 space-y-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex gap-0.5 bg-slate-100 rounded-lg p-0.5">
            {[['line', '품번별'], ['po', 'PO별']].map(([k2, l]) => (
              <button key={k2} type="button" onClick={() => setMode(k2)} data-mode={k2} className={`px-3 py-1.5 text-xs font-bold rounded-md ${mode === k2 ? 'bg-white shadow-sm text-violet-700' : 'text-slate-500'}`}>{l}</button>
            ))}
          </div>
          <span className="w-px h-5 bg-slate-200 mx-1" />
          {[['all', '전체'], ...Object.entries(ORDER_CUSTOMERS).filter(([k2, v]) => !v.manual || counts[k2] || cust === k2).map(([k2, v]) => [k2, v.name])].map(([k2, l]) => (
            <button key={k2} type="button" onClick={() => setCust(k2)} data-cust={k2}
              className={`px-3 py-1.5 rounded-full text-xs font-bold border ${cust === k2 ? 'bg-slate-800 text-white border-slate-800' : 'bg-white text-slate-600 border-slate-200 hover:border-slate-300'}`}>
              {k2 !== 'all' && <span className="inline-block w-1.5 h-1.5 rounded-full mr-1.5 align-middle" style={{ background: ORDER_CUSTOMERS[k2].color }} />}{l}<span className={`ml-1 ${cust === k2 ? 'text-slate-300' : 'text-slate-400'}`}>{(counts[k2] || 0).toLocaleString('ko-KR')}</span>
            </button>
          ))}
          <span className="text-[11px] text-slate-400" data-count-unit>숫자 = {mode === 'line' ? '품목 줄 수' : 'PO 수'}</span>
          <div className="ml-auto flex flex-wrap gap-2">
            {editable && <>
              <button type="button" onClick={() => axFileRef.current?.click()} disabled={axBusy} data-ax-import title="AXCELIS PO 관리 엑셀을 고르세요 (Current Data · Received · 3rd party 시트) — 수주대장 · 고객사 PO · 생산관리 호기가 한 번에 맞춰집니다"
                className="px-3 py-2 rounded-lg text-xs font-bold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50">{axBusy ? '읽는 중…' : '🔁 AX PO 엑셀 반영'}</button>
              <input ref={axFileRef} type="file" accept=".xlsx,.xlsm,.xls" className="hidden" data-ax-file onChange={(e) => { pickAxFile(e.target.files?.[0]); e.target.value = '' }} />
            </>}
            {editable && <>
              <button type="button" onClick={downloadTemplate} data-entry-template title="구두 발주 · 선진행 · 발주 예정 · PDF 없는 PO 를 엑셀로 여러 건 올리는 양식" className="px-3 py-2 rounded-lg text-xs font-bold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50">엑셀 양식 받기</button>
              <button type="button" onClick={() => setEntry('excel')} data-open-entry-excel className="px-3 py-2 rounded-lg text-xs font-bold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50">엑셀로 여러 건</button>
              <button type="button" onClick={() => setEntry('one')} data-open-entry className="px-3 py-2 rounded-lg text-xs font-bold bg-violet-50 border border-violet-200 text-violet-700 hover:bg-violet-100">직접 등록</button>
              <button type="button" onClick={() => setUpload(true)} data-open-upload className="px-4 py-2 rounded-lg text-xs font-bold bg-violet-600 text-white hover:bg-violet-700">📄 PDF 올리기</button>
            </>}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="🔍 PO번호 · 품번 · 품명 · 납품처 · 기타 업체 이름 · 관리번호 · Plnd 번호 검색" data-search
            className="flex-1 min-w-[240px] max-w-[520px] px-3 py-2 text-xs border border-slate-200 rounded-lg" />
          <select value={view} onChange={(e) => { setView(e.target.value); setKpi(null) }} className={`${sel} w-[170px]`} data-viewsel>
            <option value="live">진행 중 (전체)</option><option value="po">진행 중 · 발주 확정만</option><option value="temp">구두 발주 · 선진행만</option><option value="plan">발주 예정만</option><option value="done">납품 완료</option><option value="cancel">취소된 줄</option><option value="all">전체</option>
          </select>
          <select value={sort} onChange={(e) => setSort(e.target.value)} className={`${sel} w-[120px]`} data-sort>
            <option value="due">납기 빠른 순</option><option value="reg">최근 접수 순</option><option value="cust">고객사 순</option>
          </select>
          <select value={iss} onChange={(e) => setIss(e.target.value)} disabled={!issOk} className={`${sel} w-[150px] disabled:opacity-40 disabled:cursor-not-allowed ${iss !== 'all' && issOk ? 'border-emerald-300 bg-emerald-50 text-emerald-800 font-bold' : ''}`} data-iss-sel
            title="AXCELIS 자재불출 — 하네스는 「하네스 출도 · 불출」의 불출 처리, PD 는 연결된 생산관리 호기의 전장 불출 (VM · CSK · Edwards 는 아직 연결 안 함)">
            <option value="all">자재불출 (전체)</option><option value="yes">📦 불출 끝 (AXCELIS)</option><option value="no">불출 전 (AXCELIS)</option>
          </select>
          <button type="button" onClick={() => { setKpi(kpi === 'odd' ? null : 'odd'); setMode('line') }} data-odd-btn
            title={`진행 중 줄 가운데 — 같은 품목의 바로 앞 PO 와 Rev 가 다르거나 · 단가가 ${ODD_PRICE_PCT}% 넘게 다르거나 · 메모에 ⚠ 가 있거나 · 이미 회신했는데 고객사가 납기를 당기거나 분할한 줄. 「✓ 확인」한 줄은 빠집니다 (확인 ${(oddMap.done?.size || 0).toLocaleString('ko-KR')}줄)`}
            className={`px-3 py-2 rounded-lg text-xs font-bold border whitespace-nowrap ${kpi === 'odd' ? 'bg-amber-100 border-amber-300 text-amber-800' : 'bg-white border-amber-200 text-amber-700 hover:bg-amber-50'}`}>
            ⚠ 특이사항 {kpis.odd.length.toLocaleString('ko-KR')}
            <span className="font-semibold text-amber-600/80 ml-1">Rev {kpis.odd.filter((l) => l.odd.rev).length} · 단가 {kpis.odd.filter((l) => l.odd.price).length}{kpis.odd.some((l) => l.odd.note) ? ` · 메모 ${kpis.odd.filter((l) => l.odd.note).length}` : ''}{kpis.odd.some((l) => l.odd.chg) ? ` · 납기 · 분할 ${kpis.odd.filter((l) => l.odd.chg).length}` : ''}</span>
            {kpi === 'odd' && ' ✕'}
          </button>
        </div>
      </div>

      {cpoFile && axCsId && (
        <Suspense fallback={null}>
          <CustomerPOUpload csId={axCsId} csCode="ax" initialFile={cpoFile} onClose={() => setCpoFile(null)} onApplied={() => refresh()} />
        </Suspense>
      )}

      {axPrev && (() => {
        const s = axPrev.summary
        const nothing = !s.newPos && !s.changedPos && !s.orderDate && !s.tpNew && !s.tpAdd
        return (
          <div className="rounded-xl border border-violet-200 bg-violet-50/50 p-4 text-sm" data-ax-preview>
            <b>AXCELIS PO 엑셀 → 수주대장 반영</b> <span className="text-xs font-mono text-slate-500">{axPrev.fileName}</span>
            <div className="text-xs text-slate-500 mt-0.5" data-ax-stats>
              읽은 줄: Current Data(진행 중) <b>{axPrev.stats.cur.toLocaleString('ko-KR')}</b>
              {axPrev.stats.rcvSheet ? <> · Received 올해 납기 <b>{axPrev.stats.rcv.toLocaleString('ko-KR')}</b> (납품 {axPrev.stats.rcvDone} · 취소 {axPrev.stats.rcvCancel} · 그 밖 {axPrev.stats.rcvOther}) · 작년 이전 {axPrev.stats.rcvOld.toLocaleString('ko-KR')}줄은 안 씀</> : ' · Received 시트 없음'}
            </div>
            {nothing ? <div className="mt-2 text-xs text-slate-600">바뀐 것이 없습니다.</div> : (
              <div className="mt-2 text-xs text-slate-700 space-y-1">
                {s.newPos > 0 && <div>· 새로 들일 PO <b>{s.newPos}</b>건 · {s.newLines}품목 (진행 중 {s.newLive}건은 「미확인」 · 「이번 달 접수」로 · 납품 끝난 PO {s.newDone}건은 납품 · 판매입력 완료로)</div>}
                {s.changedPos > 0 && <div>· 바뀐 PO <b>{s.changedPos}</b>건 — 납기 {s.due} · 수량 {s.qty} · SREV {s.rev}{s.brev ? ` · BREV ${s.brev}` : ''} · 단가 {s.price} · 납품 완료 {s.delivered} · 취소 {s.cancelled} · 품목 추가 {s.added}</div>}
                {s.fromRcv > 0 && <div>· 그중 Received 시트에서 온 줄 {s.fromRcv} — Current Data 에 없는 지난 납품 · 취소분</div>}
                {s.orderDate > 0 && <div data-ax-orderdate>· 발주일이 빈 PO <b>{s.orderDate}</b>건 — 엑셀 「Date Placed」 로 채움</div>}
                {(s.tpNew > 0 || s.tpAdd > 0) && (
                  <div className="text-fuchsia-700" data-tp-new>· 3rd party 시트 → 「기타」 업체 — 새 PO <b>{s.tpNew}</b>건 · {s.tpNewLines}품목{s.tpAdd ? ` · 있는 PO 에 줄 추가 ${s.tpAdd}` : ''}
                    <div className="font-mono text-[11px] text-slate-600">{axPrev.tpNew.slice(0, 12).map((p) => `${p.name} ${p.po_no} (${p.lines.length}줄 · 납기 ${p.lines.map((l) => l.promise_date).filter(Boolean).sort()[0] || '—'}~)`).join(' · ')}{axPrev.tpNew.length > 12 ? ' …' : ''}</div>
                  </div>
                )}
                {s.resets > 0 && <div className="text-red-600">· 품목이 바뀌거나 수량이 늘어 <b>재회신 필요</b> {s.resets}건</div>}
                {s.kept > 0 && <div className="text-amber-700">· 이미 회신한 줄의 납기 당겨짐 · 분할 — 회신은 그대로 두고 <b>⚠ 특이사항</b>으로 {s.kept}건</div>}
                {axPrev.hist.length > 0 && (
                  <div className="mt-2 max-h-40 overflow-y-auto bg-white rounded-lg border border-violet-100 p-2 font-mono text-[11px]">
                    {axPrev.hist.slice(0, 60).map((c, i) => (
                      <div key={i}>{c.po_no} {c.line_key} {FIELD_LABEL[c.field] || c.field}: {c.before_val != null && <span className="line-through text-slate-400">{c.before_val}</span>}{c.before_val != null && ' → '}<b>{c.after_val ?? '—'}</b></div>
                    ))}
                    {axPrev.hist.length > 60 && <div className="text-slate-400">… {axPrev.hist.length - 60}건 더</div>}
                  </div>
                )}
              </div>
            )}
            {s.skippedTp > 0 && <div className="mt-2 text-xs text-slate-500" data-skip-tp>· 3rd party PO {s.skippedTp}건 — 수주대장 「기타」 업체로 따로 관리해 건너뜀</div>}
            {s.tpAmbig > 0 && <div className="mt-1 text-xs text-amber-700" data-tp-ambig>· 3rd party PO {s.tpAmbig}건 — 같은 PO 번호가 다른 업체 이름으로도 있어 건드리지 않음 (수주대장에서 직접 확인)</div>}
            {s.tpDup > 0 && <div className="mt-1 text-xs text-amber-700" data-tp-dup>· 3rd party 줄 {s.tpDup}개 — 같은 PO 안에서 라인 · 분할 번호가 겹쳐(빈 칸) 앞 줄만 씀</div>}
            {s.missing > 0 && (
              <details className="mt-2 text-xs text-amber-700" data-ax-missing>
                <summary className="cursor-pointer">⚠ 엑셀 어디에도 없는 수주대장 진행 중 줄 {s.missing} — 바꾸지 않음 (줄 번호가 바뀌었거나 Received 반영 전일 수 있음)</summary>
                <div className="mt-1 font-mono text-[11px] text-slate-600 max-h-32 overflow-y-auto">{axPrev.missing.slice(0, 80).map((x, i) => <div key={i}>{x.po_no} {x.key} · 납기 {x.due || '—'}</div>)}</div>
              </details>
            )}
            <div className="mt-3 flex gap-2">
              <button type="button" onClick={() => setAxPrev(null)} className="px-3 py-1.5 rounded-lg text-xs font-bold bg-white border border-slate-200">닫기</button>
              {!nothing && <button type="button" disabled={axBusy} onClick={axRun} data-ax-run className="px-3 py-1.5 rounded-lg text-xs font-bold bg-violet-600 text-white disabled:opacity-40">반영하기</button>}
            </div>
          </div>
        )
      })()}

      {narrow ? (
        <div className="space-y-2" data-mobile-list>
          {isLoading && <SkeletonCards n={5} />}
          {mode === 'line' && <>
            {!isLoading && !lines.length && <div className="p-8 text-center text-xs text-slate-400 bg-white border border-slate-200 rounded-xl">{orders.length ? '조건에 맞는 품목이 없습니다' : '아직 등록된 PO 가 없습니다'}</div>}
            {liveVisible.length > 0 && (
              <label className="flex items-center gap-2 px-1 text-[11px] font-bold text-slate-500"><input type="checkbox" checked={allOn} onChange={() => setChecked(allOn ? new Set() : new Set(liveVisible.map((l) => l.id)))} data-check-all-m />보이는 품목 전체 선택</label>
            )}
            {shownLines.map((l) => <LineCard key={l.id} l={l} isBuy={isBuy} checked={checked.has(l.id)} onToggle={() => toggle(l.id)} onOpen={() => setPoOpen(l.order_id)} onOddOk={editable ? () => oddMut.mutate({ ls: [l] }) : null} prodMap={linkMap} />)}
          </>}
          {mode === 'po' && <>
            {!isLoading && !poRows.length && <div className="p-8 text-center text-xs text-slate-400 bg-white border border-slate-200 rounded-xl">조건에 맞는 PO 가 없습니다</div>}
            {shownPos.map((r) => <PoCard key={r.o.id} {...r} onOpen={() => setPoOpen(r.o.id)} />)}
          </>}
        </div>
      ) : (
      <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
        {mode === 'line' ? (
          <table className="text-xs" style={tableStyle(lineCols, lineRz)} data-line-table>
            <ColGroup cols={lineCols} rz={lineRz} />
            <thead className="bg-slate-50 text-slate-500 border-b-2 border-slate-200"><tr className="text-left">
              <th className="pl-3 py-2.5"><input type="checkbox" checked={allOn} onChange={() => setChecked(allOn ? new Set() : new Set(liveVisible.map((l) => l.id)))} data-check-all /></th>
              <Th k="due" rz={lineRz}><span title="납기 = 고객사 납품일 · 그 아래 「불출」 = 협력사 불출일">납기</span></Th><Th k="cust" rz={lineRz}>고객사 · 납품처</Th><Th k="po" rz={lineRz}>PO번호</Th>
              <Th k="pn" rz={lineRz}>품번 · 품명</Th><Th k="qty" rz={lineRz} className="text-right">수량</Th><Th k="amt" rz={lineRz} className="text-right">금액</Th>
              <Th k="st" rz={lineRz}>상태</Th><Th k="reply" rz={lineRz}>구매자재 회신</Th>
            </tr></thead>
            <tbody>
              {isLoading && <SkeletonRows cols={9} rows={8} first={1} two={[2, 4]} />}
              {!isLoading && !lines.length && <tr><td colSpan={9} className="p-10 text-center text-slate-400">{orders.length ? '조건에 맞는 품목이 없습니다' : '아직 등록된 PO 가 없습니다 — 「📄 PDF 올리기」로 시작하세요'}</td></tr>}
              {shownLines.map((l) => {
                const late = notConfirmed(l) && confirmSoon(l, today)
                const [stLabel, stCls] = statusOf(l)
                // 줄 왼쪽 띠 (v4.200.0) — 납기 지남 빨강 · 특이사항 주황 (영업이 챙길 줄이 목록에서 바로 보이게)
                const flag = KPI_PICK.late(l, today) ? 'late' : KPI_PICK.odd(l) ? 'odd' : ''
                return (
                  <tr key={l.id} data-row-flag={flag || undefined} onClick={(e) => openRow(e, l.order_id)} className={`border-t border-slate-100 align-top cursor-pointer hover:bg-slate-50/70 ${l.st.cancelled ? 'opacity-40' : ''} ${checked.has(l.id) ? 'bg-violet-50/60' : flag === 'late' ? 'bg-red-50/40' : flag === 'odd' ? 'bg-amber-50/40' : ''} ${flag === 'late' ? 'shadow-[inset_3px_0_0_0_#ef4444]' : flag === 'odd' ? 'shadow-[inset_3px_0_0_0_#f59e0b]' : ''}`} data-row={`${l.o.po_no}|${l.line_no}/${l.del_line}`}>
                    <td className="pl-3 py-2" data-no-open onClick={(e) => { if (e.target === e.currentTarget && !l.st.cancelled) toggle(l.id) }}>{!l.st.cancelled && <input type="checkbox" className="mt-1" checked={checked.has(l.id)} onChange={() => toggle(l.id)} data-check={`${l.o.po_no}|${l.line_no}/${l.del_line}`} />}</td>
                    <td className="px-2 py-2 overflow-hidden"><Due2 l={l} /></td>
                    <td className="px-2 py-2 overflow-hidden"><Cust2 o={l.o} /></td>
                    <td className="px-2 py-2 overflow-hidden">
                      <div className={L1}>
                        <button type="button" onClick={() => setPoOpen(l.order_id)} title={l.o.po_no} className={`min-w-0 truncate font-mono font-bold hover:underline ${l.o.planned ? 'text-violet-600' : 'text-[#5b6ee8]'}`} data-po-link={l.o.po_no}>{l.o.po_no}</button><span className="shrink-0"><KindBadge o={l.o} /></span>
                        {!l.st.cancelled && (poLineN.get(l.order_id) || 0) > 1 && (
                          <button type="button" onClick={() => pickPo(l.order_id)} data-pick-po={l.o.po_no} title={`이 PO 의 보이는 품목 ${poLineN.get(l.order_id)}줄을 한 번에 고르기 (다시 누르면 풂)`}
                            className="shrink-0 px-1 rounded border border-slate-300 bg-white text-[11px] font-bold text-slate-500 hover:border-violet-400 hover:text-violet-600">{poLineN.get(l.order_id)}줄</button>
                        )}
                      </div>
                      {(() => {
                        // 아랫줄 하나: 줄 번호 + (메모가 있으면 메모, 없으면 접수 정보) — 나머지는 마우스를 올리면
                        const note = String(l.o.note || '').trim()
                        const head = l.o.planned ? [l.plnd_no ? `Plnd ${l.plnd_no}` : '번호 없음', mgmtNoOf(l)].filter(Boolean).join(' · ') : `Line ${l.line_no}${l.del_line !== '1' ? `/${l.del_line}` : ''}`
                        const info = l.o.planned ? '' : [`접수 ${md(l.o.registered_at)}`, l.o.migrated && '이관', l.plnd_no && `Plnd ${l.plnd_no}`].filter(Boolean).join(' · ')
                        const tip = [head, info, l.o.planned && `Prod ${l.prod_no || '—'}`, regTitle(l.o), note && `📝 ${note}`].filter(Boolean).join('\n')
                        return (
                          <div className={L2} title={tip}>
                            {note && <span className="shrink-0">📝</span>}<span className="truncate">{head}{note
                              ? <span className="font-semibold text-amber-800" data-po-note-line> · {note}</span>
                              : <>{info && ` · ${info}`}{regBy(l.o) && <> · <span className="text-slate-500" data-reg-by>{regBy(l.o)}</span></>}</>}</span>
                          </div>
                        )
                      })()}
                    </td>
                    <td className="px-2 py-2 overflow-hidden">
                      <div className={L1}>
                        <span className={`min-w-0 truncate font-mono ${l.items ? 'font-bold text-slate-800' : 'text-slate-500'}`} title={l.items?.std_code || l.raw_pn || ''}>{l.items ? l.items.std_code : l.raw_pn || '품번 없음'}</span>
                        {!l.items && <span className={`${CHIP} bg-amber-50 text-amber-700`}>미등록</span>}
                        <span className="shrink-0 flex items-center"><RevChip l={l} ax={l.o.customer_code === 'AX'} /></span>
                        {faMap?.get(l.id) && <Link to={`/quality/fa-progress?fa=${faMap.get(l.id).id}${faMap.get(l.id).kind === 'PPAP' ? '&k=PPAP' : ''}`} data-fa-badge={faMap.get(l.id).kind}
                          title="초도품 진행관리에서 보기" className={`${CHIP} bg-violet-600 text-white hover:bg-violet-700`}>{faMap.get(l.id).kind}</Link>}
                      </div>
                      <div className={L2} title={[l.items?.name || l.raw_desc, l.note].filter(Boolean).join('\n')}>
                        {l.odd && <span className="shrink-0 flex items-center gap-1 [&>button]:order-first"><OddBadges odd={l.odd} onOk={editable && !l.st.cancelled ? () => oddMut.mutate({ ls: [l] }) : null} /></span>}
                        <span className="min-w-0 truncate text-slate-500">{l.items?.name || l.raw_desc || '—'}{l.note && <span className="text-slate-400"> · {l.note}</span>}</span>
                      </div>
                    </td>
                    <td className="px-2 py-2 text-right font-mono tabular-nums overflow-hidden" title={[`수량 ${fmt(l.qty)}`, packOf(l) > 0 && `실제 ${fmt((+l.qty || 0) * packOf(l))}`, +l.delivered_qty > 0 && `납품 ${fmt(l.delivered_qty)}`].filter(Boolean).join(' · ')}>
                      <div className={`${L1} justify-end text-slate-800`}>{packOf(l) > 0 && <span className={`${CHIP} bg-amber-50 text-amber-700 font-sans`} title={`품명의 PK${packOf(l)} = 한 개에 ${packOf(l)}개 묶음 — 실제 ${(+l.qty || 0) * packOf(l)}개 준비`} data-pack>PK{packOf(l)}</span>}{fmt(l.qty)}</div>
                      <div className={`${L2} justify-end`}>{+l.delivered_qty > 0 ? <span className="text-emerald-600">납품 {fmt(l.delivered_qty)}</span> : packOf(l) > 0 ? <span className="text-amber-700">실제 {fmt((+l.qty || 0) * packOf(l))}</span> : null}</div>
                    </td>
                    <td className="px-2 py-2 text-right font-mono tabular-nums overflow-hidden" title={+l.unit_price ? `${money(l.o, amountOf(l))} (@ ${isUsd(l.o) ? '$' : ''}${fmt(l.unit_price)})` : ''}>
                      <div className="h-5 leading-5 truncate text-slate-800">{+l.unit_price ? money(l.o, amountOf(l)) : '—'}</div>
                      <div className="h-[18px] leading-[18px] truncate text-[11px] text-slate-400">{+l.unit_price > 0 && <>@ {isUsd(l.o) ? '$' : ''}{fmt(l.unit_price)}</>}</div>
                    </td>
                    <td className="px-2 py-2 overflow-hidden">
                      <div className={L1}>
                        <span className={`shrink-0 px-2 py-0.5 rounded-full text-[11px] font-bold ${stCls}`} data-status title={l.cancel_reason || ''}>{stLabel}</span>
                        <StChips ps={linkMap?.get(l.id)} />
                      </div>
                      <div className={L2}>
                        {l.st.cancelled
                          ? <span className="truncate text-slate-500" title={l.cancel_reason || ''} data-cancel-reason>{l.cancel_reason || ''}</span>
                          : <>
                            {late && <span className="shrink-0 text-[11px] text-red-500" title={`접수하고 ${bizDaysSince(l.o.registered_at)}영업일 동안 회신이 없음`}>{bizDaysSince(l.o.registered_at)}일 미확인</span>}
                            {lateMap && KPI_PICK.late(l, today) && <LateCell flat row={lateMap.get(l.id)} editable={editable} busy={lateMut.isPending} onPick={(reason) => lateMut.mutate({ ls: [l], reason, memo: lateMap.get(l.id)?.memo })} />}
                            <Hogi2 ps={linkMap?.get(l.id)} />
                          </>}
                      </div>
                    </td>
                    <td className="px-2 py-2 overflow-hidden"><Reply2 l={l} memo={!isBuy} /></td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        ) : (
          <table className="text-xs" style={tableStyle(PO_COLS, poRz)} data-po-table>
            <ColGroup cols={PO_COLS} rz={poRz} />
            <thead className="bg-slate-50 text-slate-500 border-b-2 border-slate-200"><tr className="text-left">
              <Th k="po" rz={poRz} className="pl-3">PO번호</Th><Th k="cust" rz={poRz}>고객사 · 납품처</Th><Th k="items" rz={poRz}>품목</Th>
              <Th k="due" rz={poRz}>가장 빠른 납기</Th><Th k="amt" rz={poRz} className="text-right">금액</Th><Th k="reply" rz={poRz}>회신</Th><Th k="reg" rz={poRz}>등록</Th>
            </tr></thead>
            <tbody>
              {isLoading && <SkeletonRows cols={7} rows={8} two={[1, 2]} />}
              {!isLoading && !poRows.length && <EmptyRow cols={7} title="조건에 맞는 PO 가 없습니다" />}
              {shownPos.map(({ o, ls, amount }) => {
                const rp = ls.filter((l) => !l.st.cancelled)
                const replied = rp.filter((l) => l.reply).length
                const liveL = rp.filter((l) => l.st.live)
                const first = { ...liveL.slice().sort((a, b) => String(a.due_date || '9').localeCompare(String(b.due_date || '9')))[0], st: { live: true } }
                return (
                  <tr key={o.id} onClick={(e) => openRow(e, o.id)} className="border-t border-slate-100 align-top cursor-pointer hover:bg-slate-50/70" data-order={o.po_no}>
                    <td className="px-2 pl-3 py-2 overflow-hidden"><div className={`${L1} font-mono font-bold ${o.planned ? 'text-violet-600' : 'text-[#5b6ee8]'}`} title={o.po_no}><span className="min-w-0 truncate">{o.po_no}</span><span className="shrink-0"><KindBadge o={o} /></span></div><div className={L2}><span className="truncate" title={o.note || ''}>{o.planned ? '실제 발주 오면 PO 로 옮겨짐' : `접수 ${md(o.registered_at)}${o.migrated ? ' · 이관' : ''}`}</span></div></td>
                    <td className="px-2 py-2 overflow-hidden"><Cust2 o={o} /></td>
                    <td className="px-2 py-2 overflow-hidden"><div className={`${L1} font-bold text-slate-700`}>{rp.length}품목</div><div className={L2}><span className="truncate" title={rp.map((l) => `${l.items?.std_code || l.raw_pn || l.raw_desc} ×${fmt(l.qty)}`).join('\n')}>{rp.slice(0, 3).map((l) => `${l.items?.std_code || l.raw_pn || l.raw_desc} ×${fmt(l.qty)}`).join(' · ')}</span></div></td>
                    <td className="px-2 py-2 overflow-hidden">{liveL.length ? <Due2 l={first} /> : <span className="text-slate-400">납품 완료</span>}</td>
                    <td className="px-2 py-2 text-right font-mono tabular-nums whitespace-nowrap overflow-hidden"><div className="h-5 leading-5 truncate" title={amount ? money(o, amount) : ''}>{amount ? money(o, amount) : '—'}</div></td>
                    <td className="px-2 py-2 overflow-hidden"><div className={L1}>{replied ? <span className="text-slate-600">{replied}/{rp.length}</span> : <span className="text-slate-400">회신 전</span>}{rp.some((l) => l.reply && l.reply !== '가능') && <span className={`${CHIP} bg-amber-50 text-amber-700`}>조건부 · 불가</span>}</div></td>
                    <td className="px-2 py-2 text-slate-500 overflow-hidden"><div className={L1}><span className="truncate" title={o.registered_name || SOURCE_LABEL[o.source] || ''}>{o.registered_name || SOURCE_LABEL[o.source] || '—'}</span></div></td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>
      )}

      {/* 일괄 처리 칸 (v4.226.0) — 체크하면 화면 아래에 붙어 뜬다. 목록 위에 있을 땐 펼쳐지며 목록이 밀렸다.
          줄마다 하는 일을 묶음(회신 · 일정 · 처리)으로 고정하고, 지금 안 맞는 버튼은 숨기지 않고 흐리게 둔다 — 자리가 안 바뀐다 */}
      {checkedLines.length > 0 && (() => {
        const dlvCand = checkedLines.filter((l) => !l.st.delivered && !l.st.cancelled)
        const faCand = checkedLines.filter((l) => !l.st.cancelled && !faMap?.get(l.id))
        const faKinds = new Set(faCand.map((l) => faKindOfOrder(l.o)))
        const faLabel = faKinds.size > 1 ? 'FA · PPAP 대상' : faKinds.has('PPAP') ? 'PPAP 대상' : 'FA 대상'
        return (
          <div className="sticky bottom-0 z-20 rounded-xl border border-violet-300 bg-white px-4 py-2.5 space-y-2 shadow-[0_-6px_18px_rgba(20,30,50,.12)]" data-bulk data-bulk-open="1">
            <div className="flex items-center gap-3">
              <b className="text-xs text-violet-700 whitespace-nowrap" data-bulk-count>☑ 품목 {checkedLines.length}개 선택 · PO {new Set(checkedLines.map((l) => l.order_id)).size}건</b>
              <span className="text-[11px] text-slate-400 truncate">{isBuy ? '회신 · 일정 · 처리를 한 번에 — 지금 안 맞는 버튼은 흐리게 보입니다' : `단품으로 바로 납품하는 품목은 체크해서 자재 요청 — 구매자재가 렉에 챙겨 둡니다${editable ? ' · 나간 품목은 「납품 표시」' : ''}`}</span>
              <button type="button" onClick={() => setChecked(new Set())} data-bulk-clear className="ml-auto shrink-0 px-2.5 py-1 rounded-lg text-xs font-bold text-slate-500 border border-slate-200 hover:bg-slate-50">선택 해제 ✕</button>
            </div>
            <fieldset disabled={locked} data-bulk-locked={locked ? '1' : undefined} className="contents [&_button:disabled]:opacity-40 [&_button:disabled]:cursor-not-allowed [&_select:disabled]:opacity-40 [&_input:disabled]:opacity-40">
            {isBuy && (
              <BulkRow t="회신">
                <ReplyForm count={checkedLines.length} busy={replyMut.isPending} onSave={(form) => replyMut.mutate({ ls: checkedLines, form })} />
                {editable && <button type="button" disabled={replyMut.isPending || !checkedLines.some((l) => !l.st.cancelled && !l.reply)} title="문제 없는 PO 를 한 번에 — 고른 품목 중 회신이 없는 줄을 「가능」으로 회신 (확인은 회신 한 번으로 끝남 · 미확인 숫자에서 빠짐)" onClick={() => replyMut.mutate({ ls: checkedLines.filter((l) => !l.st.cancelled && !l.reply), form: { reply: '가능', date: '', memo: '' } })} data-bulk-confirm className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-white border border-emerald-300 text-emerald-700">✓ 가능 회신</button>}
              </BulkRow>
            )}
            {(isBuy || editable) && (
              <BulkRow t="일정">
                {isBuy && <label className="flex items-center gap-1.5 text-[11px] font-bold text-slate-500 whitespace-nowrap" title="협력사에 자재를 내줘야 하는 날 — 납기(고객사 납품일)와 따로 관리">협력사 불출일
                  <input type="date" value={relDate} onChange={(e) => setRelDate(e.target.value)} data-bulk-release-date className="px-2 py-1 text-xs border border-slate-200 rounded-lg" />
                  <button type="button" disabled={!relDate || relMut.isPending} onClick={() => relMut.mutate({ ls: checkedLines, date: relDate }, { onSuccess: () => { setRelDate(''); setChecked(new Set()) } })} data-bulk-release className="px-2.5 py-1 rounded-lg text-xs font-bold bg-white border border-slate-300">저장</button>
                </label>}
                {editable && dueCtl}
                {lateCtl}
              </BulkRow>
            )}
            <BulkRow t="처리">
              {(isBuy || editable) && <>
                {dlvDateCtl}
                <button type="button" disabled={dlvMut.isPending || !dlvCand.length} onClick={() => dlvMut.mutate({ ls: dlvCand, on: true, date: dlvDate }, { onSuccess: () => setDlvDate('') })} data-bulk-dlv className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-white border border-slate-300">{dlvMut.isPending && <Spin />}✓ 납품 표시</button>
              </>}
              {(isBuy || editable) && <button type="button" disabled={oddMut.isPending || !checkedLines.some((l) => l.odd)} title="고른 품목 중 특이사항(REV · 단가 다름 등) 있는 것을 확인 처리" onClick={() => oddMut.mutate({ ls: checkedLines.filter((l) => l.odd) })} data-bulk-odd-ok className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-amber-50 border border-amber-300 text-amber-800">{oddMut.isPending && <Spin />}✓ 특이사항 확인</button>}
              {editable && <button type="button" disabled={faMut.isPending || !faCand.length} onClick={() => faMut.mutate(faCand)} data-bulk-fa
                title="고른 줄을 초도품 진행관리에 등록 — AXCELIS 등은 FA, Edwards 는 PPAP. 품질은 진행관리 「새 접수」로 바로 압니다 (이미 지정된 줄은 건너뜀)"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-white border border-violet-300 text-violet-700">{faMut.isPending && <Spin />}🧪 {faLabel} 지정</button>}
              <button type="button" onClick={() => setMrOpen(true)} data-bulk-mr className={`px-3 py-1.5 rounded-lg text-xs font-bold ${isBuy ? 'bg-white border border-slate-300' : 'bg-[#6c5ce7] text-white'}`}>📦 자재 요청</button>
              {copyBtn}
              {(() => {   // 🧵 도면 출력으로 (v4.231.0) — 고른 줄(AXCELIS 또는 Edwards 한 고객사)을 들고 하네스 출도 · 불출로
                const live = checkedLines.filter((l) => l.st.live)
                const cs = [...new Set(live.map((l) => l.o.customer_code))]
                const ok = live.length > 0 && cs.length === 1 && (cs[0] === 'AX' || cs[0] === 'ED')
                return <button type="button" disabled={!ok} data-bulk-to-print
                  onClick={() => navTo('/production/harness-release', { state: { hrCust: cs[0], hrLines: live.map((l) => l.id) } })}
                  title={ok ? '고른 줄을 「하네스 출도 · 불출」 화면에서 골라 둔 채로 엽니다 — 거기서 🖨 출력' : 'AXCELIS 또는 Edwards 한 고객사의 진행 중 줄만 고르세요'}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-white border border-slate-300 text-slate-700">🧵 도면 출력으로</button>
              })()}
            </BulkRow>
            </fieldset>
          </div>
        )
      })()}

      {totalN > limit && (
        <div className="-mt-2 flex flex-wrap items-center justify-center gap-2 py-2" data-more>
          <span className="text-xs text-slate-500 tabular-nums">{limit.toLocaleString('ko-KR')} / {totalN.toLocaleString('ko-KR')}{mode === 'line' ? '품목' : '건'} 표시</span>
          <button type="button" onClick={() => setLimit((n) => n + PAGE)} data-more-btn className="px-4 py-1.5 rounded-lg text-xs font-bold bg-white border border-slate-300 text-slate-700 hover:bg-slate-50">더 보기 (+{Math.min(PAGE, totalN - limit)})</button>
          <button type="button" onClick={() => setLimit(totalN)} data-more-all className="px-3 py-1.5 rounded-lg text-xs font-bold text-slate-500 hover:text-slate-800">전체 보기</button>
        </div>
      )}
      <div className="-mt-2 hidden md:flex items-center gap-2 px-1 text-[11px] text-slate-400">
        <span>💡 열 머리글 오른쪽 끝을 끌면 너비를 바꿀 수 있습니다 (이 브라우저에 기억)</span>
        <button type="button" onClick={() => (mode === 'line' ? lineRz : poRz).resetWidths()} data-reset-cols className="ml-auto hover:text-slate-600 underline-offset-2 hover:underline">열 너비 초기화</button>
      </div>

      {mrOpen && checkedLines.length > 0 && (
        <Suspense fallback={null}>
          <OrderMrModal lines={checkedLines} meName={meName} onClose={() => setMrOpen(false)} onDone={() => { setMrOpen(false); setChecked(new Set()); qc.invalidateQueries({ queryKey: ['orderMrMap'] }) }} />
        </Suspense>
      )}
      {poOpen && byOrder.get(poOpen) && (
        <PoDrawer key={poOpen} o={byOrder.get(poOpen)} isBuy={isBuy && !locked} editable={editable} fx={fx} oddMap={oddMap} prodMap={linkMap} histLoading={!openFull} onClose={() => setPoOpen(null)}
          onOddOk={(ls, on) => oddMut.mutate({ ls, on })}
          onCancel={(ls, reason, memo, done) => cancelMut.mutate({ ls, reason, memo }, { onSuccess: done })} cancelBusy={cancelMut.isPending}
          onUncancel={(ls) => uncancelMut.mutate(ls)}
          onPromote={(o, no) => promoteMut.mutate({ o, no })} promoteBusy={promoteMut.isPending}
          onRename={(o, no, done) => renameMut.mutate({ o, no }, { onSuccess: done })} renameBusy={renameMut.isPending}
          onSlip={(o, slip) => slipMut.mutate({ o, slip })}
          onNote={(o, v) => headMut.mutate({ id: o.id, patch: { note: v.trim() || null }, log: { field: 'note', before_val: o.note || null, after_val: v.trim() || null } })}
          onReply={(ls, form) => replyMut.mutate({ ls, form })} replyBusy={replyMut.isPending}
          onReplyAsync={(ls, form) => replyMut.mutateAsync({ ls, form })} meName={meName} faMap={faMap}
          onDlv={(ls, on) => dlvMut.mutate({ ls, on })} dlvBusy={dlvMut.isPending}
          onRelease={(ls, date) => relMut.mutate({ ls, date })}
          onRev={(l, v) => revMut.mutate({ l: { ...l, o: l.o || byOrder.get(poOpen) }, v })} revBusy={revMut.isPending}
          onConfirm={(o) => headMut.mutate({ id: o.id, patch: { confirmed_at: new Date().toISOString(), confirmed_name: meName } })}
          onShipTo={(o, v) => headMut.mutate({ id: o.id, patch: { ship_to: v || null }, log: { field: 'ship_to', before_val: o.ship_to || null, after_val: v || null } })}
          canHogi={editable && ['ED', 'ETC'].includes(String(byOrder.get(poOpen)?.customer_code || '').toUpperCase()) && (isPurchasing(profile) || profile?.dept === '영업' || profile?.role === 'admin')}
          hogiNeed={(() => { const po = byOrder.get(poOpen); return po ? hogiMains(po.customer_code, (po.lines || []).filter((l) => !l.cancelled).map((l) => l.items?.std_code || l.raw_pn), mainAssy?.list) : [] })()}
          onHogi={(o, memo) => headMut.mutate({ id: o.id, patch: { memo }, log: { field: 'memo', before_val: o.memo || null, after_val: memo } }, {
            onSuccess: () => { const need = hogiMains(o.customer_code, (o.lines || []).filter((l) => !l.cancelled).map((l) => l.items?.std_code || l.raw_pn), mainAssy?.list); if (need.length) runEdAfterOrder(meName, qc) },
          })}
          onDelete={async (o) => {
            // 지우면 되돌릴 수 없다 → 무엇이 지워지는지 보여 주고 묻는다 (v4.104.0)
            const ls = o.lines || []
            const ok = await ask({
              title: `${o.po_no} 를 수주대장에서 지울까요?`,
              desc: `품목 ${ls.length}줄과 회신 · 변경 이력이 함께 지워지고 되돌릴 수 없습니다. 고객사가 취소한 PO 라면 지우지 말고 품목을 「취소」로 남겨 두세요.`,
              items: ls.slice(0, 5).map((l) => `${l.items?.std_code || l.raw_pn || '—'} · ${fmt(l.qty)}개${l.due_date ? ` · 납기 ${l.due_date}` : ''}${l.reply ? ` · 회신 ${l.reply}` : ''}`),
              more: ls.length > 5 ? ls.length - 5 : 0,
              okText: 'PO 삭제', danger: true,
            })
            if (ok) delMut.mutate(o.id)
          }} />
      )}
      {upload && <OrderUpload meName={meName} onClose={() => setUpload(false)} onSaved={refresh} />}
      {entry && <OrderEntry mode={entry} init={entry === 'one' ? entryInit : null} meName={meName} onClose={() => { setEntry(null); setEntryInit(null) }} onSaved={(r) => { if (entryInit) setChecked(new Set()); refresh(r) }} />}
      </>}
    </div>
  )
}

// 휴대폰 카드 — 품번별 한 줄 (v4.90.7)
function LineCard({ l, isBuy, checked, onToggle, onOpen, onOddOk, prodMap }) {
  const [stLabel, stCls] = statusOf(l)
  const late = notConfirmed(l) && confirmSoon(l)
  const c = ORDER_CUSTOMERS[l.o.customer_code]
  return (
    <div className={`bg-white border rounded-xl p-3 ${checked ? 'border-violet-300 bg-violet-50/40' : 'border-slate-200'} ${l.st.cancelled ? 'opacity-50' : ''}`} data-mcard={`${l.o.po_no}|${l.line_no}/${l.del_line}`}>
      <div className="flex items-start gap-2">
        {<div className="pt-0.5 w-5 shrink-0">{!l.st.cancelled && <input type="checkbox" className="w-4 h-4" checked={checked} onChange={onToggle} data-check={`${l.o.po_no}|${l.line_no}/${l.del_line}`} />}</div>}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className={`px-2 py-0.5 rounded-full text-[11px] font-bold ${c.badge}`}>{orderCustName(l.o)}</span>
            <button type="button" onClick={onOpen} className={`font-mono font-bold text-[13px] ${l.o.planned ? 'text-violet-600' : 'text-[#5b6ee8]'}`} data-po-link={l.o.po_no}>{l.o.po_no}</button>
            <span className="text-[11px] text-slate-400">{l.o.planned ? (l.plnd_no ? `Plnd ${l.plnd_no}` : '') : `Line ${l.line_no}${l.del_line !== '1' ? `/${l.del_line}` : ''}`}</span>
            {regBy(l.o) && <span className="text-[11px] text-slate-500" title={regTitle(l.o)} data-reg-by>· {regBy(l.o)}</span>}
          </div>
          <div className="mt-1 flex items-center gap-1.5 flex-wrap">
            {l.items ? <span className="font-mono font-bold text-[12px] text-slate-800 break-all">{l.items.std_code}</span> : <span className="font-mono text-[12px] text-slate-500 break-all">{l.raw_pn || '품번 없음'}</span>}
            {!l.items && <span className="px-1.5 py-[1px] rounded bg-amber-50 text-amber-700 text-[11px] font-bold">미등록</span>}
            <RevChip l={l} ax={l.o.customer_code === 'AX'} />
            <OddBadges odd={l.odd} onOk={onOddOk && l.odd && !l.st.cancelled ? onOddOk : null} />
          </div>
          <div className="text-[11.5px] text-slate-500 truncate">{l.items?.name || l.raw_desc || '—'}</div>
          {(l.o.ship_to || mgmtNoOf(l)) && <div className="text-[11px] text-slate-400 truncate">{[l.o.ship_to, mgmtNoOf(l)].filter(Boolean).join(' · ')}</div>}
          <PoNote o={l.o} />
        </div>
        <div className="shrink-0 text-right">
          <span className={`inline-block px-2 py-0.5 rounded-full text-[11px] font-bold whitespace-nowrap ${stCls}`} data-status>{stLabel}</span>
          <ProdLink ps={prodMap?.get(l.id)} />
          {late && <div className="text-[11px] text-red-500 mt-0.5 whitespace-nowrap">{bizDaysSince(l.o.registered_at)}영업일 미확인</div>}
        </div>
      </div>
      <div className={`mt-2 pt-2 border-t border-slate-100 grid grid-cols-[auto_minmax(0,1fr)_auto] gap-3 text-xs pl-7`}>
        <div className="min-w-0"><div className="text-[11px] text-slate-400">납기</div><DueCell l={l} /></div>
        <div className="text-right font-mono tabular-nums min-w-0"><div className="text-[11px] text-slate-400 font-sans">수량</div><div className="text-slate-800">{fmt(l.qty)}</div><PackNote l={l} />{+l.delivered_qty > 0 && <div className="text-[11px] text-emerald-600">납품 {fmt(l.delivered_qty)}</div>}</div>
        <div className="text-right font-mono tabular-nums min-w-0"><div className="text-[11px] text-slate-400 font-sans">금액</div><div className="text-slate-800 whitespace-nowrap">{+l.unit_price ? money(l.o, amountOf(l)) : '—'}</div>{+l.unit_price > 0 && <div className="text-[11px] text-slate-400">@ {isUsd(l.o) ? '$' : ''}{fmt(l.unit_price)}</div>}</div>
      </div>
      {l.reply && <div className="mt-2 pl-7"><ReplyCell l={l} memo /></div>}
    </div>
  )
}

// 휴대폰 카드 — PO별 (v4.90.7)
function PoCard({ o, ls, amount, onOpen }) {
  const c = ORDER_CUSTOMERS[o.customer_code]
  const rp = ls.filter((l) => !l.st.cancelled)
  const replied = rp.filter((l) => l.reply).length
  const liveL = rp.filter((l) => l.st.live)
  const first = { ...liveL.slice().sort((a, b) => String(a.due_date || '9').localeCompare(String(b.due_date || '9')))[0], st: { live: true } }
  return (
    <button type="button" onClick={onOpen} className="w-full text-left bg-white border border-slate-200 rounded-xl p-3" data-order={o.po_no}>
      <div className="flex items-center gap-1.5 flex-wrap">
        <span className={`px-2 py-0.5 rounded-full text-[11px] font-bold ${c.badge}`}>{orderCustName(o)}</span>
        <span className={`font-mono font-bold text-[13px] ${o.planned ? 'text-violet-600' : 'text-[#5b6ee8]'}`}>{o.po_no}</span>
        {o.ship_to && <span className="text-[11px] text-slate-400">{o.ship_to}</span>}
        <span className="ml-auto text-[11px] text-slate-500">{replied ? `회신 ${replied}/${rp.length}` : '회신 전'}</span>
      </div>
      <PoNote o={o} />
      <div className="mt-1 text-[11px] text-slate-500 truncate"><b className="text-slate-700">{rp.length}품목</b> · {rp.slice(0, 3).map((l) => `${l.items?.std_code || l.raw_pn || l.raw_desc} ×${fmt(l.qty)}`).join(' · ')}</div>
      <div className="mt-2 pt-2 border-t border-slate-100 grid grid-cols-2 gap-2 text-xs">
        <div><div className="text-[11px] text-slate-400">가장 빠른 납기</div>{liveL.length ? <DueCell l={first} /> : <span className="text-slate-400">납품 완료</span>}</div>
        <div className="text-right font-mono tabular-nums"><div className="text-[11px] text-slate-400 font-sans">금액</div>{amount ? money(o, amount) : '—'}</div>
      </div>
    </button>
  )
}

// PO 한 건 — 원본 · 등록 · 품목 · 변경 이력 · PO 전체 회신
// Rev 고치기 칸 (v4.159.0) — 「✎ Rev」 를 누르면 그 자리에서 입력 · Enter 또는 저장
function RevEdit({ l, ax, busy, onSave }) {
  const [open, setOpen] = useState(false)
  const [rev, setRev] = useState(l.rev || '')
  const [brev, setBrev] = useState(l.brev || '')
  const start = () => { setRev(l.rev || ''); setBrev(l.brev || ''); setOpen(true) }
  const save = () => { onSave(ax ? { rev, brev } : { rev }); setOpen(false) }
  const inp = 'w-12 h-6 px-1 text-[11px] font-mono uppercase border border-slate-300 rounded focus:border-violet-400 outline-none'
  if (!open) return <button type="button" onClick={start} data-rev-edit={`${l.line_no}/${l.del_line}`} title="Rev 고치기" className="px-1 text-[11px] text-slate-400 hover:text-violet-600 font-bold">✎ Rev</button>
  return (
    <span className="inline-flex items-center gap-1" data-rev-form={`${l.line_no}/${l.del_line}`} onKeyDown={(e) => { if (e.key === 'Enter') save(); if (e.key === 'Escape') setOpen(false) }}>
      <label className="text-[11px] text-slate-500">{ax ? 'SREV' : 'Rev'}<input autoFocus value={rev} onChange={(e) => setRev(e.target.value)} className={`${inp} ml-0.5`} data-rev-input /></label>
      {ax && <label className="text-[11px] text-slate-500">BREV<input value={brev} onChange={(e) => setBrev(e.target.value)} className={`${inp} ml-0.5`} data-brev-input /></label>}
      <button type="button" disabled={busy} onClick={save} data-rev-save className="px-1.5 h-6 rounded bg-violet-600 text-white text-[11px] font-bold disabled:opacity-50">저장</button>
      <button type="button" onClick={() => setOpen(false)} className="px-1 h-6 text-[11px] text-slate-400">취소</button>
    </span>
  )
}

function PoDrawer({ o, isBuy, editable, fx, oddMap, onOddOk, prodMap, histLoading, onClose, onReply, onReplyAsync, meName, faMap, replyBusy, onDlv, dlvBusy, onRelease, onRev, revBusy, onConfirm, onShipTo, onDelete,
  onCancel, cancelBusy, onUncancel, onPromote, promoteBusy, onRename, renameBusy, onSlip, onNote, canHogi = false, onHogi = null, hogiNeed = [] }) {
  const { data: changes = [] } = useQuery({
    queryKey: ['orderChanges', o.id, o.updated_at, o.lines.map((l) => l.updated_at || '').join()],
    queryFn: async () => {
      const { data, error } = await supabase.from('pm_order_change').select('*').eq('order_id', o.id).order('changed_at', { ascending: false }).limit(300)
      if (error) throw error
      return data || []
    },
  })
  const [ship, setShip] = useState(o.ship_to || '')
  const [slip, setSlip] = useState(o.slip_no || '')
  const [note, setNote] = useState(o.note || '')          // 특이사항 메모 (v4.109.0)
  const [hogi, setHogi] = useState(hogiHead(o.memo))      // 프로젝트 #호기 (v4.308.4 · 황주현 12/8 요청 2)
  const [newNo, setNewNo] = useState('')
  const [renOpen, setRenOpen] = useState(false)   // PO 번호 고치기 (v4.225.0)
  const [renNo, setRenNo] = useState('')
  const [pick, setPick] = useState(() => new Set())      // 취소할 줄
  const [why, setWhy] = useState('')
  const [whyMemo, setWhyMemo] = useState('')
  const [matOpen, setMatOpen] = useState(false)          // 🔍 자재 점검 (v4.199.0)
  const c = ORDER_CUSTOMERS[o.customer_code]
  const k = kindOf(o)
  const ls = o.lines.map((l) => ({ ...l, o, st: lineState(l, o) }))
  const cancellable = (l) => !l.st.cancelled && !(+l.delivered_qty > 0)
  const picked = ls.filter((l) => pick.has(l.id) && cancellable(l))
  const togglePick = (id) => setPick((x) => { const n = new Set(x); n.has(id) ? n.delete(id) : n.add(id); return n })
  const waitDays = isTempPo(o) && o.registered_at ? Math.max(0, Math.round((Date.now() - new Date(o.registered_at)) / 86400000)) : 0
  const live = ls.filter((l) => l.st.live)
  const amount = ls.filter((l) => !l.st.cancelled).reduce((a, l) => a + amountOf(l), 0)
  const usd = isUsd(o)
  const Info = ({ k: label, children }) => <div><div className="text-[11px] text-slate-400">{label}</div><div className="text-xs text-slate-700 font-semibold">{children}</div></div>
  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-black/20" data-po-drawer={o.po_no}>
      <div className="w-full max-w-[920px] h-full bg-[#f7f8fb] shadow-2xl overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <div className="sticky top-0 bg-white border-b border-slate-200 px-6 py-4 z-10">
          <div className="flex items-center gap-2">
            <span className={`px-2 py-0.5 rounded-full text-xs font-bold ${c.badge}`}>{orderCustName(o)}</span>
            <b className="font-mono text-lg text-slate-800">{o.po_no}</b>
            {o.migrated && <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 text-[11px] font-bold">이관</span>}
            {k !== 'po' && <span className={`px-1.5 py-0.5 rounded text-[11px] font-bold ${KIND_TONE[k]}`} data-drawer-kind={k}>{KINDS[k]}</span>}
            {editable && !o.planned && !isTempPo(o) && <button type="button" onClick={() => { setRenOpen((v) => !v); setRenNo('') }} data-po-rename-open title="임시로 적은 번호(예: 발주서 별도 발행 예정)를 새로 받은 PO 번호로 — 줄 · 회신 · 호기 연결은 그대로" className="ml-auto h-7 px-2.5 rounded-lg border border-slate-200 bg-white text-[11.5px] font-bold text-slate-600 hover:bg-slate-50">✎ PO 번호 고치기</button>}
            {editable && <button type="button" onClick={() => onDelete(o)} data-po-del-top title="잘못 넣은 PO 를 통째로 지웁니다 — 생산관리 호기가 연결돼 있으면 지울 수 없습니다" className={`${editable && !o.planned && !isTempPo(o) ? '' : 'ml-auto '}h-7 px-2.5 rounded-lg border border-red-200 bg-white text-[11.5px] font-bold text-red-600 hover:bg-red-50`}>🗑 PO 지우기</button>}
            <button type="button" onClick={onClose} className={`${editable ? '' : 'ml-auto '}text-sm font-bold text-slate-400 hover:text-slate-700`}>✕ 닫기</button>
          </div>
          {renOpen && (
            <div className="mt-3 rounded-lg border border-violet-200 bg-[#eeebfd]/60 px-3 py-2.5" data-po-rename>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[11px] font-bold text-violet-800">새 PO 번호</span>
                <input value={renNo} onChange={(e) => setRenNo(e.target.value)} placeholder="예: 6001412345" autoFocus data-po-rename-input className="w-52 h-8 px-2 text-xs font-mono border border-slate-200 rounded-lg bg-white" />
                <button type="button" disabled={!renNo.trim() || renameBusy} onClick={() => onRename(o, renNo, () => setRenOpen(false))} data-po-rename-save className="h-8 px-3 rounded-lg text-xs font-bold bg-[#6c5ce7] text-white disabled:opacity-40">번호 바꾸기</button>
                <button type="button" onClick={() => setRenOpen(false)} className="h-8 px-2 text-xs text-slate-500">취소</button>
              </div>
              <p className="mt-1.5 text-[11px] text-slate-500">품목 · 회신 · 명세서번호 · 호기 연결 · 이력은 그대로 이어지고, 번호를 바꾼 기록이 변경 이력에 남습니다. 새 번호 발주서가 이미 따로 등록돼 있으면 바꿀 수 없으니 이 PO 를 「🗑 PO 지우기」로 지우거나 품목을 「취소」하세요.</p>
            </div>
          )}
          <div className="mt-3 grid grid-cols-3 md:grid-cols-6 gap-3">
            <Info k="발주일">{o.order_date || '—'}</Info>
            <Info k={o.customer_code === 'AX' ? '통화 · CCN' : '통화'}>{o.currency}{o.ccn ? ` · CCN ${o.ccn}` : ''}</Info>
            <Info k="납품처">{isBuy ? (
              <span className="flex gap-1"><input value={ship} onChange={(e) => setShip(e.target.value)} placeholder="예: 아산 공장" data-ship-input className="w-28 px-1.5 py-0.5 text-xs border border-slate-200 rounded" />
                {ship !== (o.ship_to || '') && <button type="button" onClick={() => onShipTo(o, ship.trim())} data-ship-save className="text-[11px] text-violet-600 font-bold">저장</button>}</span>
            ) : (o.ship_to || '—')}</Info>
            <Info k="금액">{usd ? `$${fmt(Math.round(amount * 100) / 100)} ≈ ${won(amount * fx)}` : won(amount)}</Info>
            <Info k="등록">{o.registered_name || SOURCE_LABEL[o.source] || '—'} · {md(o.registered_at)}</Info>
            <Info k="확인">{o.confirmed_at ? [o.confirmed_name, md(o.confirmed_at)].filter(Boolean).join(' · ') : <span className="text-red-500">확인 전</span>}</Info>
          </div>
          {!o.planned && (
            <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs">
              <span className="flex items-center gap-1.5"><span className="text-[11px] text-slate-400">이카운트 명세서번호</span>
                {editable ? <>
                  <input value={slip} onChange={(e) => setSlip(e.target.value)} placeholder="예: 2026/10/23-4" data-slip-input className="w-36 px-1.5 py-0.5 text-xs font-mono border border-slate-200 rounded" />
                  {slip.trim() !== (o.slip_no || '') && <button type="button" onClick={() => onSlip(o, slip)} data-slip-save className="text-[11px] text-violet-600 font-bold">저장</button>}
                </> : <b className="font-mono text-slate-700">{o.slip_no || '—'}</b>}
              </span>
              {(o.req_channel || o.req_person) && <span className="text-slate-600"><span className="text-[11px] text-slate-400 mr-1">받은 경로</span>{[o.req_channel, o.req_person].filter(Boolean).join(' · ')}</span>}
              {o.po_due && <span className={o.po_due < todayISO() && isTempPo(o) ? 'text-red-600 font-bold' : 'text-slate-600'}><span className="text-[11px] text-slate-400 mr-1">정식 PO 받을 날</span>{o.po_due}</span>}
            </div>
          )}
          {/* 프로젝트 #호기 (v4.308.4 · 황주현 12/8 요청 2) — Edwards · 기타 PO. 메인 ASSY 가 들었으면 필수 · 생산관리 줄이 이걸로 생김. 고치기 = 영업 · 구매자재 */}
          {!o.planned && ['ED', 'ETC'].includes(String(o.customer_code || '').toUpperCase()) && (canHogi || hogiNeed.length > 0) && (
            <div className={`mt-3 rounded-lg border px-3 py-2 ${hogiNeed.length && !hasHogi(o.memo) ? 'border-rose-300 bg-rose-50/60' : 'border-violet-200 bg-violet-50/40'}`} data-po-hogi-edit>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[11px] font-bold text-violet-800">🏷 프로젝트 #호기{hogiNeed.length > 0 && <span className="text-red-500"> *</span>}</span>
                {canHogi
                  ? <input value={hogi} onChange={(e) => setHogi(e.target.value)} placeholder="예: AZ #5" data-po-hogi-input className="w-56 px-1.5 py-0.5 text-xs border border-slate-200 rounded bg-white" />
                  : <b className="text-xs text-slate-700">{hogiHead(o.memo) || '—'}</b>}
                {canHogi && hogi.trim() !== hogiHead(o.memo) && (
                  <button type="button" data-po-hogi-save onClick={() => {
                    if (hogiNeed.length && !hasHogi(hogi)) { toastError('메인 ASSY 가 든 PO 는 「#호기」까지 넣어야 합니다 — 예: AZ #5'); return }
                    onHogi?.(o, withHogi(o.memo, hogi))
                  }} className="text-[11px] font-bold text-violet-600">저장</button>
                )}
                {hogiNeed.length > 0 && !hasHogi(o.memo) && <span className="text-[11px] font-bold text-rose-600" data-po-hogi-missing>호기 없음 — 생산관리에 줄이 안 생깁니다</span>}
              </div>
              <p className="mt-1 text-[11px] text-slate-500">{hogiNeed.length ? `메인 ASSY(${hogiNeed.map((m) => m.name).join(' · ')}) — 필수. ` : ''}{HOGI_HELP}{canHogi ? '' : ' · 고치기는 영업 · 구매자재'}</p>
            </div>
          )}
          {/* 특이사항 메모 — 발주서 적요 · 참고 사항 · 사용처처럼 PO 에 따라붙는 말 (v4.109.0). 영업 · 구매자재 누구나 고칠 수 있다 */}
          <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50/60 px-3 py-2" data-po-note>
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-bold text-amber-800">📝 특이사항 메모</span>
              {o.memo && !canHogi && !hogiNeed.length && <span className="text-[11px] text-slate-400 truncate" title="프로젝트 · 모델 (발주서 · 매출관리에서 들어온 값)">프로젝트 {o.memo}</span>}
              {editable && note.trim() !== (o.note || '').trim() && <button type="button" onClick={() => onNote(o, note)} data-po-note-save className="ml-auto text-[11px] font-bold text-violet-600">저장</button>}
            </div>
            {editable
              ? <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} data-po-note-input
                  placeholder="예: 사급 자재 2~3일 후 전달 예정 · 포장 별도 요청 · 납품 전 연락 — 영업 · 구매자재 모두에게 보입니다"
                  className="mt-1 w-full px-2 py-1 text-xs bg-white border border-amber-200 rounded resize-y" />
              : <div className="mt-0.5 text-xs text-slate-700 whitespace-pre-wrap">{o.note || <span className="text-slate-400">없음</span>}</div>}
          </div>
          {o.file_name && <div className="mt-2 text-[11px] text-slate-400">📄 {o.file_name}</div>}
        </div>
        <div className="p-3 md:p-6 space-y-4">
          <RiskBanner ls={ls} />
          {isTempPo(o) && editable && (
            <div className="rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3" data-promote>
              <div className="text-xs font-extrabold text-amber-800">{KINDS[k]} · 정식 PO 대기 {waitDays}일째</div>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <input value={newNo} onChange={(e) => setNewNo(e.target.value)} placeholder="정식 PO 번호" data-promote-input className="w-48 h-8 px-2 text-xs font-mono border border-slate-200 rounded-lg bg-white" />
                <button type="button" disabled={!newNo.trim() || promoteBusy} onClick={() => onPromote(o, newNo)} data-promote-save className="h-8 px-3 rounded-lg text-xs font-bold bg-violet-600 text-white disabled:opacity-40">정식 PO 번호로 바꾸기</button>
                <span className="text-[11px] text-slate-500">회신 · 명세서번호 · 이력은 그대로 이어집니다. 정식 발주서 PDF 가 이미 따로 등록됐으면 이 줄들은 「새 PO 로 재발행」으로 취소하세요.</span>
              </div>
            </div>
          )}
          {isBuy && (
            <div className="rounded-xl border border-violet-200 bg-white p-4 space-y-2.5" data-po-reply>
              <div className="flex items-center gap-2">
                <b className="text-xs text-slate-700">이 PO 진행 중 {live.length}품목 전체에 회신</b>
                {onReplyAsync && live.length > 0 && !o.planned && <button type="button" onClick={() => setMatOpen(true)} data-mat-check title="BOM 을 풀어 이 PO 가 쓸 자재가 모자란지 보고, 문제 없음 · 있음으로 바로 회신" className="ml-auto px-3 py-1 rounded-lg text-xs font-bold bg-violet-600 text-white">🔍 자재 점검</button>}
                {live.some((l) => !l.reply) && <button type="button" disabled={replyBusy} onClick={() => onReply(live.filter((l) => !l.reply), { reply: '가능', date: '', memo: '' })} data-confirm title="회신 없는 줄을 모두 「가능」으로 — 확인은 회신 한 번으로 끝남" className={`${onReplyAsync && live.length > 0 && !o.planned ? '' : 'ml-auto '}px-3 py-1 rounded-lg text-xs font-bold bg-white border border-emerald-300 text-emerald-700 disabled:opacity-40`}>✓ 회신 없는 줄 전부 가능</button>}
              </div>
              <ReplyForm count={live.length} unit="품목" busy={replyBusy} onSave={(form) => onReply(live, form)} />
              <p className="text-[11px] text-slate-400">품번마다 다르게 답하려면 목록(품번별)에서 체크해 회신하세요. 「🔍 자재 점검」은 BOM 을 풀어 부족 · 입고 늦음을 보고 바로 회신합니다.</p>
            </div>
          )}
          {histLoading && <div className="text-[11px] text-slate-400 px-1" data-dline-loading>납품 끝난 · 취소된 줄까지 불러오는 중…</div>}
          <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto" data-dline-wrap>
            <table className="w-full min-w-[760px] text-xs">
              <thead className="bg-slate-50 text-slate-500 border-b-2 border-slate-200"><tr className="text-left whitespace-nowrap">
                {editable && <th className="pl-3 py-2 w-6" title="취소할 줄 고르기" />}
                <th className="px-3 py-2 font-bold">{o.planned ? 'Plnd 번호' : 'Line'}</th><th className="px-3 font-bold">품번 · 품명</th>
                <th className="px-3 font-bold text-right">수량</th><th className="px-3 font-bold text-right">단가</th><th className="px-3 font-bold">납기</th>
                <th className="px-3 font-bold" title="협력사에 자재를 내줘야 하는 날">협력사 불출</th>
                {o.customer_code === 'AX' && <th className="px-3 font-bold">구분</th>}
                <th className="px-3 font-bold">회신</th>
                {(isBuy || editable) && <th className="px-3 font-bold text-center">납품</th>}
              </tr></thead>
              <tbody>
                {ls.map((l) => (
                  <tr key={l.id} className={`border-t border-slate-100 align-top ${l.st.cancelled ? 'bg-slate-50/80' : ''}`} data-dline={`${l.line_no}/${l.del_line}`}>
                    {editable && <td className="pl-3 py-2">{cancellable(l) && <input type="checkbox" checked={pick.has(l.id)} onChange={() => togglePick(l.id)} data-pick={`${l.line_no}/${l.del_line}`} />}</td>}
                    <td className="px-3 py-2 font-mono text-slate-500">{o.planned ? (l.plnd_no ? <span title={`Prod ${l.prod_no || '—'}`}>{l.plnd_no}</span> : '—') : <>{l.line_no}{l.del_line !== '1' ? `/${l.del_line}` : ''}</>}{!o.planned && l.plnd_no && <div className="text-[11px] text-slate-400">Plnd {l.plnd_no}</div>}</td>
                    <td className="px-3 py-2">
                      <div className="flex items-center gap-1.5">{l.items ? <span className="font-mono font-bold text-slate-800">{l.items.std_code}</span> : <><span className="font-mono text-slate-500">{l.raw_pn || '품번 없음'}</span><span className="px-1.5 py-[1px] rounded bg-amber-50 text-amber-700 font-bold text-[11px]">미등록</span></>}<RevChip l={l} ax={o.customer_code === 'AX'} />{editable && onRev && !l.st.cancelled && <RevEdit l={l} ax={o.customer_code === 'AX'} busy={revBusy} onSave={(v) => onRev(l, v)} />}<OddBadges odd={oddMap?.get(l.id)} done={oddMap?.done?.get(l.id)} onOk={editable && oddMap?.get(l.id) && !l.cancelled ? () => onOddOk([{ ...l, odd: oddMap.get(l.id) }], true) : null} onUndo={editable ? () => onOddOk([l], false) : null} />{faMap?.get(l.id) && <Link to={`/quality/fa-progress?fa=${faMap.get(l.id).id}${faMap.get(l.id).kind === 'PPAP' ? '&k=PPAP' : ''}`} title="초도품 진행관리에서 보기" className="px-1.5 py-[1px] rounded bg-violet-600 text-white text-[11px] font-bold">{faMap.get(l.id).kind}</Link>}</div>
                      <ProdLink ps={prodMap?.get(l.id)} />
                      <div className="text-[11px] text-slate-500">{l.items?.name || l.raw_desc}</div>
                      {l.note && <div className="text-[11px] text-slate-400">{l.note}</div>}
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">{fmt(l.qty)}<PackNote l={l} />{+l.delivered_qty > 0 && <div className="text-[11px] text-emerald-600">납품 {fmt(l.delivered_qty)}</div>}</td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">{l.unit_price != null ? `${usd ? '$' : ''}${fmt(l.unit_price)}` : '—'}</td>
                    <td className="px-3 py-2"><DueCell l={l} noRelease /></td>
                    <td className="px-3 py-2">{isBuy && !l.st.cancelled
                      ? <input type="date" defaultValue={l.release_date || ''} key={l.release_date || ''} data-release={`${l.line_no}/${l.del_line}`}
                          onBlur={(e) => { if ((e.target.value || '') !== (l.release_date || '')) onRelease([l], e.target.value) }}
                          className={`px-1.5 py-0.5 text-[11px] border rounded ${l.st.live && l.release_date && l.release_date < todayISO() ? 'border-red-300 text-red-600' : 'border-slate-200'}`} />
                      : <span className="text-slate-600">{l.release_date || '—'}</span>}</td>
                    {o.customer_code === 'AX' && <td className="px-3 py-2 text-slate-500">{l.division}</td>}
                    <td className="px-3 py-2">{l.st.cancelled
                      ? <div className="text-[11px] min-w-[140px]" data-dline-cancel>
                          <span className="px-1.5 py-[1px] rounded-full bg-slate-200 text-slate-600 font-bold text-[11px]">취소</span>
                          {l.cancel_reason && <div className="text-slate-600 mt-0.5">{l.cancel_reason}</div>}
                          {(l.cancelled_name || l.cancelled_at) && <div className="text-[11px] text-slate-400">{[l.cancelled_name, l.cancelled_at && md(l.cancelled_at)].filter(Boolean).join(' · ')}</div>}
                          {editable && <button type="button" onClick={() => onUncancel([l])} data-uncancel={`${l.line_no}/${l.del_line}`} className="mt-0.5 text-[11px] text-violet-600 font-bold hover:underline">취소 되돌리기</button>}
                        </div>
                      : <ReplyCell l={l} memo />}</td>
                    {(isBuy || editable) && <td className="px-3 py-2 text-center">{!l.st.cancelled && <input type="checkbox" checked={l.st.delivered} disabled={dlvBusy} onChange={(e) => onDlv([l], e.target.checked)} data-dlv={`${l.line_no}/${l.del_line}`} />}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {editable && picked.length > 0 && (
            <div className="bg-white border border-red-200 rounded-xl px-4 py-3 space-y-2" data-cancel-panel>
              <div className="text-xs font-extrabold text-slate-800">고른 {picked.length}품목 취소 <span className="font-normal text-slate-500">— 지우지 않고 「취소」 표시 · 변경 이력에 남음 · 「취소 되돌리기」 가능</span></div>
              <div className="flex flex-wrap gap-1.5">
                {CANCEL_REASONS.map((r) => <button key={r} type="button" onClick={() => setWhy(r)} data-cancel-why={r} className={`px-3 py-1 rounded-full text-[12px] font-bold border ${why === r ? 'bg-slate-800 text-white border-slate-800' : 'bg-white text-slate-600 border-slate-200'}`}>{r}</button>)}
              </div>
              <div className="flex gap-2">
                <input value={whyMemo} onChange={(e) => setWhyMemo(e.target.value)} placeholder="사유 (필수) — 예: 회신 불가 납기지연, 고객사 협의 후 취소" data-cancel-memo className="flex-1 min-w-0 h-8 px-2.5 text-xs border border-slate-200 rounded-lg" />
                <button type="button" disabled={!why || !whyMemo.trim() || cancelBusy} data-cancel-run
                  onClick={() => onCancel(picked, why, whyMemo, () => { setPick(new Set()); setWhy(''); setWhyMemo('') })}
                  className="h-8 px-3.5 rounded-lg text-xs font-bold bg-red-500 text-white disabled:opacity-40 whitespace-nowrap">{picked.length}품목 취소</button>
              </div>
              <p className="text-[11px] text-slate-400">납품이 있는 줄은 고를 수 없습니다.</p>
            </div>
          )}
          <div className="bg-white border border-slate-200 rounded-xl px-4 py-3" data-changes>
            <div className="text-xs font-bold text-slate-700 mb-1.5">변경 이력 <span className="text-slate-400 font-normal">{changes.length}</span></div>
            {!changes.length && <div className="text-[11px] text-slate-400">아직 없습니다</div>}
            <div className="max-h-64 overflow-y-auto space-y-0.5">
              {changes.map((ch) => (
                <div key={ch.id} className="text-[11px] text-slate-600 font-mono">
                  <span className="text-slate-400">{ts(ch.changed_at)} {ch.changed_name || ''}{ch.source && ch.source !== 'manual' ? ` (${SOURCE_LABEL[ch.source] || ch.source})` : ''}</span> {ch.line_key ? `${ch.line_key} ` : ''}{FIELD_LABEL[ch.field] || ch.field}: {ch.before_val != null && <span className="line-through text-slate-400">{ch.before_val}</span>}{ch.before_val != null && ' → '}<b className="text-slate-800">{ch.after_val ?? '—'}</b>
                </div>
              ))}
            </div>
          </div>
          {matOpen && <Suspense fallback={null}><PoMatCheck o={o} live={live} meName={meName} onReplyAsync={onReplyAsync} onClose={() => setMatOpen(false)} /></Suspense>}
        </div>
      </div>
    </div>
  )
}
