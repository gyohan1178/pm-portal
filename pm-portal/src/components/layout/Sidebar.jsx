import { useState, useEffect, useRef, createContext, useContext, Children, isValidElement } from 'react'
import LineIcon from './LineIcon'
import { isFieldOnly, canAccessSection, canSeeFlow, isPurchasing, myAuthUser, sectionOfPath, canAccessPath, extraPaths } from '../../hooks/useProfile'
import { NavLink, useLocation } from 'react-router-dom'
import { APP_VERSION, CHANGELOG } from '../../lib/version'
import { loadChangelogOld } from '../../lib/loadChangelogOld'
import { primaryCsCode } from '../../lib/customers'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../../lib/supabase'
import { alertCountFor } from '../../lib/todoView'
import { todayISO } from '../../lib/utils'
import { isHoliday } from '../../lib/bizdays'
import { isWorkday, normLoc, rackOf, dailyOf, helperOf, hasHelper, tourOf } from '../../lib/cycleCount'
import { toast, toastError } from '../../lib/toast'
import { visibleDepts, flowOf } from '../../lib/workflow'
import { flowCountsQuery, flowSnapshot, readSeen, freshTotal, setTitleCount, FLOW_SEEN_EVENT } from '../../lib/flowSeen'
import { docCountsQuery } from '../../lib/docRequest'
import { aiTeamOk, AI_PROP_KEY } from '../../lib/aiProposals'
import { useNarrow } from '../../hooks/useNarrow'
import { useCycleTodo } from '../CycleTodo'
import BrandMark from '../BrandMark'
import SideSearch from '../SideSearch'   // 메뉴 위 찾기 칸 — 그 자리에서 결과 (v4.313.4)

// 업무 흐름 — 내 부서에 마지막으로 본 뒤 새로 늘어난 일 (사이드바 숫자 · 탭 제목 「(3) …」) · v4.97.0
//   업무 흐름 화면과 같은 건수(flowCounts)를 쓰고, 「봤음」 기준은 그 화면이 저장한 것을 읽는다
// 메뉴 숫자는 화면이 먼저 뜬 다음에 (v4.257.0) — 포털을 열자마자 목록 요청과 한꺼번에 몰려 서버가 10~20초씩 줄을 섰다
const MENU_DELAY = 4000
let menuReadyAt = 0
function useMenuReady() {
  const [ok, setOk] = useState(() => !!menuReadyAt)
  useEffect(() => {
    if (ok) return
    const t = setTimeout(() => { menuReadyAt = Date.now(); setOk(true) }, MENU_DELAY)
    return () => clearTimeout(t)
  }, [ok])
  return ok
}

function useFlowFresh(profile, on) {
  const menuReady = useMenuReady()
  const dept = on ? visibleDepts(profile)[0] : null
  const { data: c0 = null } = useQuery({ ...flowCountsQuery, enabled: menuReady && !!profile && !!dept })
  const { data: dc = null } = useQuery({ ...docCountsQuery, enabled: menuReady && !!profile && !!dept })   // 메뉴 숫자도 화면 뜬 뒤 (v4.276.0)
  const c = c0 ? { ...c0, doc: dc } : null
  const [, setTick] = useState(0)
  useEffect(() => {
    const h = () => setTick((t) => t + 1)
    window.addEventListener(FLOW_SEEN_EVENT, h); window.addEventListener('storage', h)
    return () => { window.removeEventListener(FLOW_SEEN_EVENT, h); window.removeEventListener('storage', h) }
  }, [])
  let n = 0
  try {
    if (dept && c) {
      const pcs = (primaryCsCode(profile) || 'ax').toLowerCase()
      n = freshTotal(flowSnapshot(flowOf(dept, { c, ct: null, pcs })), readSeen(profile?.id, dept))
    }
  } catch { n = 0 }
  useEffect(() => { setTitleCount(n) }, [n])
  return n
}

// 즐겨찾기에 표시할 이름·아이콘
// 내 메뉴 이름 (v4.311.7) — 고객사 주소(/customer/ax/purchase 처럼)는 MENU_META 에 없어 주소가 그대로 보였다 → 화면 이름으로
const CS_SUB_META = { cpo: ['📑', '고객사 PO'], short: ['⚠', '부족자재'], purchase: ['🛒', '구매발주'], bom: ['🧬', 'BOM'], reqbom: ['🔢', '소요량 조회'], forecast: ['📈', '포캐스트'] }
function favMeta(to) {
  if (MENU_META[to]) return MENU_META[to]
  const m = /^\/customer\/[^/]+\/([^/?#]+)/.exec(String(to || ''))
  if (m && CS_SUB_META[m[1]]) return CS_SUB_META[m[1]]
  return ['📌', String(to || '').split('/').filter(Boolean).pop() || to]
}
export const MENU_META = {
  '/restore': ['↩','삭제 기록'],
  '/quality/lot': ['🏷','로트 관리'],
  '/quality/tech-docs': ['📚','기술 문서'],
  '/lot': ['🏷','로트 관리'],
  '/finder': ['🔎','통합 검색'],          // 예전 즐겨찾기 — 통합 검색으로 이어진다
  '/outbound-history': ['📋','출고 현황'],
  '/material-request': ['🙋','자재 요청'],
  '/defects': ['🔁','불량접수현황'],
  '/doc-request': ['📎','자료 요청'],
  '/missing': ['🧩','결품 현황'],
  '/schedule-changes': ['📅','납품 일정 변경'],
  '/upload': ['📥','파일 올리기'],
  '/rack-layout': ['🗺','창고 배치도'],
  '/cycle-holds': ['⏸','보류 리뷰'],
  '/control-tower': ['🎯','관제탑'], '/ai-proposals': ['🤖','AI 제안함'], '/flow': ['🧭','업무 흐름'], '/todo': ['📋','할 일'], '/search': ['🔎','통합 검색'], '/inventory': ['📦','재고현황'],
  '/outbound': ['📤','ASSY 출고'], '/issue': ['🧺','다품목 출고'],
  '/inbound': ['📥','입고'], '/quote': ['💲','품목 단가 등록'], '/price-lookup': ['🔎','시세 보기'], '/payment-plan': ['💳','결제 계획'],
  '/sales-quote': ['📤','매출견적'], '/orders': ['📨','수주대장'],
  '/field-search': ['🔎','현장 검색'], '/production': ['🏭','공정 현황판'],
  '/production/AX': ['🔧','생산 관리'], '/production/targets': ['🎯','생산관리 대상'], '/production/harness-release': ['🧵','하네스 출도·불출'], '/drawings': ['📐','도면 조회'], '/work-std': ['📋','작업 기준'],
  '/weekly': ['📄','주간업무보고'], '/purchase-dashboard': ['💰','매입 대시보드'],
  '/sales': ['💼','경영 대시보드'], '/cost': ['💵','원가분석'],
  '/request-load': ['🗂','자재요청 업무량'],
  '/what-if': ['🔬','What-if'], '/insights': ['📊','인사이트'], '/cost-saving': ['💸','원가절감'],
  '/master/items': ['🗂️','기준코드 DB'], '/master/vendors': ['🏢','협력사'],
  '/master/codemap': ['🔢','기준코드 매핑'], '/master/price': ['💲','단가변동이력'],
  '/quality/fa-progress': ['🚦','초도품 진행관리'],
  '/quality/fai': ['🧾','초도품 자재 매칭'],
  '/quality/cn': ['🔁','설계변경(CN) 이력'],
  '/quality/complaints': ['🛎','고객사 불만 접수'],
  '/quality/drawing-dist': ['📐','도면 배포이력'],
  '/erp': ['🔗','ERP 연동'], '/activity': ['🗂','활동 이력'], '/backup': ['🗄','데이터 백업'],
}

// 사이드바 그룹 기본 순서 — 계정에 저장된 순서가 없거나, 새로 생긴 그룹이 있을 때 쓴다
const DEFAULT_GROUPS = ['mat', 'buy', 'sales', 'floor', 'quality', 'report', 'master', 'etc']

const CUSTOMERS = [
  { id:'ax',  name:'AXCELIS', color:'#4F46E5' },
  { id:'ed',  name:'Edwards', color:'#3B82F6' },
  { id:'vm',  name:'VM',      color:'#059669' },
  { id:'csk', name:'CSK',     color:'#D97706' },
]

function usePersistOpen(key, defaultVal) {
  const [open, setOpen] = useState(() => {
    try { const v = localStorage.getItem(key); return v !== null ? JSON.parse(v) : defaultVal }
    catch { return defaultVal }
  })
  function toggle() { setOpen(v => { const n = !v; localStorage.setItem(key, JSON.stringify(n)); return n }) }
  return [open, toggle]
}

// ── 새 메뉴 (v4.309.0 리뉴얼) — 맨 왼쪽 큰 분류 줄 + 고른 분류의 메뉴만 ──
//   PC 만 · 현장 전용 계정은 예전 메뉴 · 「예전 메뉴로」 스위치는 이 브라우저에 기억한다
const RAIL_KEY = 'pm.menu.rail'
const RAIL_PICK_KEY = 'pm.menu.rail.fav'   // ⭐ 내 메뉴를 고르면 화면을 옮겨도 그대로 둔다
const RAIL_GROUPS = {
  home:    { icon: '🏠', label: '홈',   title: '🏠 홈',       desc: '업무 흐름 · 할 일 · 요청' },
  fav:     { icon: '⭐', label: '내 메뉴', title: '⭐ 내 메뉴', desc: '내가 고른 메뉴만 모아 봅니다' },
  mat:     { icon: '📦', label: '자재', title: '📦 자재',     desc: '재고 · 출고 · 창고' },
  buy:     { icon: '🛒', label: '구매', title: '🛒 구매',     desc: '부족 확인 → 발주 → 입고 → 단가' },
  sales:   { icon: '🤝', label: '영업', title: '🤝 영업',     desc: '수주 · 고객사 PO · 견적' },
  floor:   { icon: '🏭', label: '제조', title: '🏭 제조',     desc: '생산 · 도면 · 작업 기준' },
  quality: { icon: '🔬', label: '품질', title: '🔬 품질',     desc: '초도품 · 설계변경 · 로트' },
  report:  { icon: '📊', label: '분석', title: '📊 분석',     desc: '보고 · 대시보드 · 원가' },
  master:  { icon: '⚙️', label: '기초', title: '⚙️ 기초자료', desc: '기준코드 · BOM · 협력사' },
}
// 지금 화면 주소 → 분류 (권한 가드와 같은 기준 · 할 일 · 업무 흐름 등은 홈)
//   권한 가드 분류와 메뉴 자리가 다른 화면은 메뉴가 있는 분류로 (부족자재 · 결품은 구매 메뉴, 파일 올리기는 홈 …)
const ADMIN_PAGES = new Set(['/users', '/activity', '/backup', '/restore', '/admin'])
// 최근 본 화면 (v4.313.0 교한 요청) — 계정 · 브라우저마다 기억, 메뉴 이름을 아는 화면만
const RECENT_KEY = (uid) => `pm_recent_pages_${uid || 'anon'}`
const RECENT_MAX = 6
const RECENT_SHOW = 3
function readRecent(uid) {
  try { const a = JSON.parse(localStorage.getItem(RECENT_KEY(uid)) || '[]'); return Array.isArray(a) ? a.filter((x) => typeof x === 'string') : [] } catch { return [] }
}
function knownMenu(to) {
  if (MENU_META[to]) return true
  const m = /^\/customer\/[^/]+\/([^/?#]+)$/.exec(String(to || ''))
  return !!(m && CS_SUB_META[m[1]])
}
function railGroupOf(pathname, vis = {}) {
  const p = String(pathname || '').replace(/\/+$/, '') || '/'
  if (p === '/missing' || p === '/master/price' || p === '/price-lookup') return 'buy'
  if (p === '/upload') return 'home'
  if (p === '/material-request' || p === '/doc-request') return vis.floor ? 'floor' : 'home'
  if (/^\/customer\/[^/]+\/(bom|reqbom)$/.test(p)) return vis.master ? 'master' : 'sales'
  if (ADMIN_PAGES.has(p)) return null   // 관리자 화면(맨 아래 줄) — 어느 분류에도 안 켬 (v4.313.0)
  const sec = sectionOfPath(p)
  return RAIL_GROUPS[sec] && sec !== 'fav' ? sec : 'home'
}
// 새 메뉴 안에서는 분류 머리(접기)를 그리지 않고 늘 펼친다
const RailModeCtx = createContext(false)
// 휴대폰 메뉴도 선 그림 아이콘 · 진한 글씨 (v4.311.4 교한 요청) — 크기 · 간격은 휴대폰 것 그대로
const LineModeCtx = createContext(false)
// 분류 권한은 없고 그 안 화면 몇 개만 따로 연 사람 (v4.310.0) — 그 분류에서는 연 화면만 보인다
const RestrictCtx = createContext(null)
// 맨 아래 바깥 사이트 바로가기 (v4.312.2) — 홈페이지 · 스마트스토어는 주소를 받으면 여기에 더한다
const EXT_LINKS = [
  { label: '이카운트', icon: '💼', logo: 'https://login.ecount.com/ec5/static/ecountv5/static/contents/images/ci/favicon.ico', href: 'https://login.ecount.com/#menuType=MENUTREE_000004&menuSeq=MENUTREE_000191&groupSeq=MENUTREE_000031&prgId=C000077&depth=3',
    title: '이카운트 ERP — 회사코드는 로그인 화면 「저장 [Code, ID]」를 켜 두면 다음부터 자동' },
  { label: '(주)진선테크 웹메일', short: '웹메일', icon: '📨', logo: 'https://login.mailplug.com/auth/asset/images/favicon.ico', href: 'https://login.mailplug.com/auth/login?host_domain=jinsuntech.co.kr', title: '회사 메일 (메일플러그)' },
]
// 바로가기 로고 — 그 사이트의 아이콘(favicon). 못 불러오면 선 그림으로
function ExtLogo({ src, fallback, size = 16 }) {
  const [bad, setBad] = useState(false)
  if (!src || bad) return fallback
  return <img src={src} alt="" width={size} height={size} style={{ width: size, height: size }} className="flex-shrink-0 rounded-sm" loading="lazy" referrerPolicy="no-referrer" onError={() => setBad(true)} />
}
const extraGroupOf = (p) => (p === '/erp' || p === '/activity' || p === '/backup' ? 'etc' : railGroupOf(p))

// 메뉴 개인화 — 편집 모드일 때 각 항목에 ★·숨김 버튼이 나타난다.
// 숨김은 권한이 아니라 본인 사이드바 정리 기능이다 (주소로 접근하면 열림).
const MenuPrefsCtx = createContext(null)
// 메뉴 정리 ▲▼ (v4.318.0 교한 요청) — 지금 그려지는 목록 안에서 한 칸씩 옮긴다 { move(to, dir), list }
const OrderCtx = createContext(null)
// 저장된 순서로 메뉴 줄을 다시 세운다 — 저장 안 된 메뉴(새로 생긴 것)는 원래 자리 순서대로 뒤에
function sortByOrder(items, order) {
  const o = Array.isArray(order) ? order : []   // 저장 값이 이상하면 기본 순서로
  const at = (to) => { const i = o.indexOf(to); return i < 0 ? 1e4 : i }
  return items.map((el, i) => ({ el, i })).sort((a, b) => (at(a.el.props.to) - at(b.el.props.to)) || (a.i - b.i)).map((x) => x.el)
}

// 메뉴 옆 알림 숫자.
//   자재 요청이 들어와도 화면을 열어 보지 않으면 몰라 놓치는 일이 잦았다.
//   포털을 쓰는 동안 늘 보이게 한다.
// 수주대장 「미확인」 PO 수 (v4.104.0) — 수주대장 화면 미확인 지표와 같은 기준
//   진행 중 줄이 있고 · 이관 · 발주 예정 · 취소 아님 · PO 확인도 줄 회신도 없이 등록 뒤 1영업일(주말 뺌)이 지난 PO
//   bizDays 는 lib/orderIntake 의 bizDaysSince 와 같은 계산 — 메뉴가 수주대장 코드 전체를 미리 받지 않게 여기 따로 둔다
const bizDays = (ts, now = new Date()) => {
  if (!ts) return 0
  const d = new Date(ts)
  if (isNaN(d)) return 0
  // 하루씩 세지 않고 주 단위로 (v4.182.1 — 옛 PO 가 많아 수주대장이 느렸음) · 결과는 같다
  const a = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())
  const b = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())
  const days = Math.round((b - a) / 86400000)
  if (days <= 0) return 0
  let n = Math.floor(days / 7) * 5, w = new Date(a).getUTCDay()
  for (let i = 0; i < days % 7; i++) { w = (w + 1) % 7; if (w !== 0 && w !== 6) n++ }
  return n
}
const pageAll = async (mk) => {     // 1,000줄 넘게 — 1,000줄씩 이어 받기
  const out = []
  for (let f = 0; ; f += 1000) {
    const { data, error } = await mk().range(f, f + 999)
    if (error) throw error
    out.push(...(data || []))
    if (!data || data.length < 1000) return out
  }
}
async function countUnconfirmedOrders() {
  // v4.151.0 — 서버에서 세어 숫자 하나 (SQL 속도개선_집계함수 · 함수가 없으면 아래 예전 방식)
  const { data: cnt, error: rpcErr } = await supabase.rpc('pm_order_unconfirmed_count')
  if (!rpcErr && cnt != null) return Number(cnt) || 0
  const heads = await pageAll(() => supabase.from('pm_order').select('id,registered_at,cancelled,migrated,planned').is('confirmed_at', null).order('id'))
  const ids = heads.filter((o) => !o.cancelled && !o.migrated && !o.planned && bizDays(o.registered_at) >= 1).map((o) => o.id)
  const hit = new Set()
  for (let i = 0; i < ids.length; i += 200) {
    const ls = await pageAll(() => supabase.from('pm_order_line_live_v').select('order_id').is('reply', null).in('order_id', ids.slice(i, i + 200)).order('id'))
    ls.forEach((l) => hit.add(l.order_id))
  }
  return hit.size
}

// 회원 관리 — 승인 대기 숫자 · 새 가입 알림 (v4.115.0, 관리자만)
//   2분마다 승인 대기 신청을 보고, 이 브라우저에서 처음 보는 신청이면 화면 위에 알림을 띄운다
//   (본 신청은 이 브라우저에 기억 — 같은 신청으로 알림이 또 뜨지 않게)
const SIGNUP_SEEN = 'pm.signupSeen.v1'
function usePendingSignups(on) {
  const { data = [] } = useQuery({
    queryKey: ['pendingSignups'],
    enabled: !!on,
    staleTime: 60 * 1000,
    refetchInterval: 2 * 60 * 1000,
    refetchIntervalInBackground: false,
    queryFn: async () => {
      const { data, error } = await supabase.from('pm_profiles').select('id,name,dept,created_at').eq('status', 'pending').order('created_at')
      return error ? [] : (data || [])
    },
  })
  useEffect(() => {
    if (!on || !data.length) return
    let seen
    try { seen = new Set(JSON.parse(localStorage.getItem(SIGNUP_SEEN) || '[]')) } catch { seen = new Set() }
    const fresh = data.filter((p) => !seen.has(p.id))
    if (!fresh.length) return
    const who = fresh.slice(0, 3).map((p) => `${p.name || '이름 없음'}${p.dept ? `(${p.dept})` : ''}`).join(', ')
    toast(`👥 새 가입 신청 ${fresh.length}명 — ${who}${fresh.length > 3 ? ' …' : ''} · 회원 관리에서 승인해 주세요`, 'info')
    try { localStorage.setItem(SIGNUP_SEEN, JSON.stringify([...seen, ...fresh.map((p) => p.id)].slice(-300))) } catch { /* 저장 안 되는 브라우저 */ }
  }, [on, data])
  return data.length
}

function useAlertCounts(buy = false) {
  const qc = useQueryClient()
  const menuReady = useMenuReady()
  const { data } = useQuery({
    // buy = 구매자재 — 수주대장 · 구매발주 숫자는 구매자재 메뉴에만 보이므로 그때만 센다 (v4.104.0)
    queryKey: ['menuAlerts', buy],
    enabled: menuReady,
    staleTime: 5 * 60 * 1000,
    refetchInterval: 10 * 60 * 1000,
    refetchIntervalInBackground: false,
    queryFn: async () => {
      // 아래 숫자들은 서로 기다릴 필요가 없어 한꺼번에 묻는다 (v4.115.1 속도 점검)
      //   예전엔 하나씩 차례로 물어 메뉴 숫자가 뜨기까지 서버 왕복 8~10번(약 2초)을 기다렸다
      const out = {}
      const add = (k, n) => { out[k] = (out[k] || 0) + (Number(n) || 0) }
      const tasks = []
      // 자재 요청 — 처리할 요청 (최근 180일 · 요청 · 코드대기 · 확인). 숫자만 받는다
      //   예전엔 요청 목록 전체(품목 · 재고 · 발주 잔량까지 붙인 것)를 받아 세었다 — 같은 기준
      tasks.push((async () => {
        const since = new Date(Date.now() - 180 * 86400000).toISOString()
        const { count, error } = await supabase.from('pm_material_request').select('id', { count: 'exact', head: true })
          .in('status', ['요청', '코드대기', '확인']).gte('created_at', since)
        if (!error) add('/material-request', count)
      })())
      // 내가 낸 요청이 반려되거나 다른 팀으로 넘어간 것 — 숫자만
      tasks.push((async () => {
        const { data: mine, error } = await supabase.rpc('pm_request_notice_count')
        if (!error) add('/material-request', mine)
      })())
      // v4.257.0 — 업무 흐름 숫자(pm_order_confirm_summary)와 같은 계산이라 그 결과를 같이 쓴다 (예전엔 같은 무거운 계산을 두 번 했다)
      if (buy) tasks.push((async () => {
        const f = await qc.fetchQuery(flowCountsQuery).catch(() => null)   // 2분 안에 받은 것이면 그대로 (v4.276.0)
        out['/orders'] = f?.ord_by_po ? Number(f.ord_unconfirmed) || 0 : await countUnconfirmedOrders()
      })())   // 진행 중 줄 보기(SQL) 전이면 실패 → 숫자 없음
      if (buy) tasks.push((async () => {
        // 구매발주 납기 지연 (v4.104.0) — 받을 날이 지났는데 남은 수량이 있는 진행 중 구매발주 줄 (고객사 전체)
        //   받을 날 = 협력사 변경 납기가 있으면 그 날, 없으면 요청 납기 (v4.108.0)
        //   관제탑 「입고 지연」 · 구매발주 「납기 지연」과 같은 기준. 숫자만 받아 가볍다
        const t = todayISO()
        const { count, error } = await supabase.from('purchase_orders').select('id', { count: 'exact', head: true })
          .eq('order_type', 'purchase').not('status', 'in', '(완료,취소)').gt('qty_remaining', 0)
          .or(`vendor_date.lt.${t},and(vendor_date.is.null,promise_date.lt.${t})`)
        if (!error) out['/purchase'] = count || 0
      })())
      tasks.push((async () => {
        // 할 일 — 내 일 중 기한 지남 · 오늘까지 · 새로 받은 일
        const user = await myAuthUser()   // 이 브라우저의 로그인 정보 — 인증 서버에 안 다녀옴 (v4.115.1)
        if (!user) return
        const t = todayISO()
        const [{ data: p }, { data: todos }, { data: ck }, { data: ppl }] = await Promise.all([
          supabase.from('pm_profiles').select('id,name').eq('id', user.id).maybeSingle(),
          supabase.rpc('pm_todo_items'),
          supabase.from('pm_cell_check').select('location,checked_by').eq('check_date', t),
          supabase.from('pm_settings').select('value').eq('key', 'cycle_people').maybeSingle(),   // 같이 받는다 (v4.276.0)
        ])
        if (p) out['/todo'] = alertCountFor(todos || [], p)
        // 오늘 순환 실사가 안 끝났으면 1 더한다 (v4.78.0) — 담당 렉이 있는 사람만 · 실사하는 날만
        try {
          if (p?.name && isWorkday(t, isHoliday)) {
            // v4.120.0 — 사람별 하루 목표 · 도우미(남의 렉을 같이 도는 사람은 자기가 센 칸만)
            const helpOf = helperOf(ppl?.value, p.name)
            const tour = helpOf && tourOf(ppl?.value, p.name)   // 전체 순회 — 모든 담당 렉에서 내가 센 칸 (v4.314.0)
            const { data: ow, error: oe } = tour
              ? await supabase.from('pm_rack_owner').select('*')
              : helpOf
              ? await supabase.from('pm_rack_owner').select('*').in('owner_name', helpOf)
              : await supabase.from('pm_rack_owner').select('*').eq('owner_name', p.name)
            if (!oe && ow?.length) {
              const racks = new Set(ow.map(o => String(o.rack_code).toUpperCase()))
              const own = helpOf || hasHelper(ppl?.value, p.name)   // 도우미 · 도우미가 붙은 담당자는 자기가 센 칸만 (v4.125.0)
              const n = new Set((ck || []).filter(c => !own || c.checked_by === user.id).map(c => normLoc(c.location)).filter(l => racks.has(rackOf(l)))).size
              if (n < dailyOf(ppl?.value, p.name)) out['/todo'] = (out['/todo'] || 0) + 1
            }
          }
        } catch { /* 순환 실사 설정 전이어도 메뉴는 그려야 한다 */ }
      })())
      await Promise.allSettled(tasks)   // 하나가 실패해도 나머지 숫자는 그린다
      return out
    },
  })
  return data || {}
}

function MenuItem({ to, icon, children, end, onNavigate, badge, also }) {
  const prefs = useContext(MenuPrefsCtx)
  const restrict = useContext(RestrictCtx)
  // also — 같은 묶음의 다른 화면 주소 (v4.187.0 메뉴 묶음) : 그 화면에 있어도 이 줄이 켜진다
  const { pathname } = useLocation()
  const alsoOn = (also || []).some((a) => (a instanceof RegExp ? a.test(pathname) : pathname === a || pathname.startsWith(a + '/')))
  const fav = prefs?.favorites?.includes(to)
  const hidden = prefs?.hidden?.includes(to)
  const rail = useContext(RailModeCtx)   // 새 메뉴 — 글씨 · 줄 간격 크게 (v4.311.1 교한 요청)
  const line = useContext(LineModeCtx) || rail
  const order = useContext(OrderCtx)

  // 편집 중이 아니면 숨긴 항목은 그리지 않는다
  if (hidden && !prefs?.editing) return null
  if (restrict && !restrict(to)) return null

  const link = (
    <NavLink to={to} end={end} onClick={onNavigate}
      className={({ isActive }) =>
        `flex items-center gap-2.5 px-4 ${rail ? 'py-[11px] md:py-[8px] text-[16px] md:text-[14px] font-semibold tracking-[-0.2px]' : 'py-[11px] md:py-[5px] text-[15px] md:text-[13px] font-medium'} relative transition-colors
        ${isActive || alsoOn
          ? 'text-indigo-600 bg-indigo-50 before:absolute before:left-0 before:top-1 before:bottom-1 before:w-0.5 before:bg-indigo-600 before:rounded-r'
          : line ? 'text-slate-700 hover:text-slate-900 hover:bg-slate-100' : 'text-slate-500 hover:text-slate-800 hover:bg-slate-100'}`}>
      {line ? <span className="w-6 flex justify-center flex-shrink-0"><LineIcon e={icon} size={19} /></span>
        : <span className="text-sm w-4 text-center flex-shrink-0">{icon}</span>}
      <span className="flex-1 min-w-0 truncate">{children}</span>
      {badge > 0 && (
        <span key={badge} data-menu-badge={to} className="pm-pop flex-shrink-0 min-w-[18px] px-1 py-0.5 rounded-full bg-rose-500 text-white text-[11px] font-bold text-center leading-tight">
          {badge > 99 ? '99+' : badge}
        </span>
      )}
    </NavLink>
  )

  if (!prefs?.editing) return link

  const ord = order && order.list.length > 1 ? order : null
  const pos = ord ? ord.list.indexOf(to) : -1
  const arw = 'w-6 md:w-4 py-0.5 md:py-0 text-[13px] md:text-[10px] leading-none text-slate-400 hover:text-indigo-600 disabled:opacity-20 disabled:hover:text-slate-300'
  return (
    <div className={`flex items-center group ${hidden ? 'opacity-40' : ''}`}>
      {ord && pos >= 0 && (
        <span data-menu-move={to} className="flex flex-col pl-1 -mr-1">
          <button className={arw} disabled={pos <= 0} onClick={() => ord.move(to, -1)} title="위로">▲</button>
          <button className={arw} disabled={pos >= ord.list.length - 1} onClick={() => ord.move(to, 1)} title="아래로">▼</button>
        </span>
      )}
      <div className="flex-1 min-w-0">{link}</div>
      <button onClick={() => prefs.toggleFav(to)} title={fav ? '즐겨찾기 해제' : '즐겨찾기'}
        className={`px-1 text-xs ${fav ? 'text-amber-500' : 'text-slate-300 hover:text-amber-400'}`}>★</button>
      <button onClick={() => prefs.toggleHide(to)} title={hidden ? '다시 표시' : '숨기기'}
        className={`px-1.5 text-xs ${hidden ? 'text-slate-400' : 'text-slate-300 hover:text-rose-400'}`}>
        {hidden ? '︎👁' : '✕'}
      </button>
    </div>
  )
}

// mover — 「메뉴 정리」 중일 때 그룹 이름 옆에 붙는 ▲▼ (그룹 순서 바꾸기)
// 휴대폰 메뉴 맨 위 — 「오늘 실사 이어서」 한 줄 (v4.194.0)
//   메뉴 구성은 PC 와 같고 이 한 줄만 더 있다 · 오늘 칸이 남은 사람에게만 · 누르면 다음 칸으로
function CycleShortcut({ profile, onNavigate }) {
  const cyc = useCycleTodo({ who: 'me', me: profile, people: [] })
  const it = cyc.items[0]
  if (!it || it.complete || !it.plan?.nextLoc) return null
  return (
    <NavLink to={`/cell/${it.plan.nextLoc}`} onClick={onNavigate} data-menu-cycle
      className="mx-2 mt-2 px-3 min-h-[52px] rounded-xl bg-indigo-600 text-white flex flex-col justify-center">
      <span className="text-sm font-extrabold">🧾 오늘 실사 이어서</span>
      <span className="text-[11px] font-semibold opacity-90">{it.plan.done} / {it.target}칸 · 다음 <span className="font-mono">{it.plan.nextLoc}</span></span>
    </NavLink>
  )
}

function CollapseSection({ label, sKey, defaultOpen = true, children, mover = null }) {
  const [open, toggle] = usePersistOpen(`sidebar_${sKey}`, defaultOpen)
  const prefs = useContext(MenuPrefsCtx)
  const restrict = useContext(RestrictCtx)
  const rail = useContext(RailModeCtx)
  // 계정에 저장된 순서대로 (v4.318.0) — ▲▼ 는 이 계정에 실제로 보이는 메뉴끼리만 옮긴다
  const items = sortByOrder(Children.toArray(children).filter(isValidElement), prefs?.itemOrder?.[sKey])
  const list = items.map((el) => el.props.to).filter((to) => to && (!restrict || restrict(to)) && (prefs?.editing || !prefs?.hidden?.includes(to)))
  const ord = prefs?.editing ? { list, move: (to, dir) => prefs.moveItem(sKey, list, to, dir) } : null
  children = <OrderCtx.Provider value={ord}>{items}</OrderCtx.Provider>
  if (rail) return <div className="py-1">{children}</div>
  return (
    <div>
      <div className="flex items-center">
        <button onClick={toggle}
          className="flex-1 flex items-center justify-between px-4 pt-3 pb-1.5 md:pt-2 md:pb-0.5 text-[12px] md:text-[11px] font-bold text-slate-400 uppercase tracking-wider hover:text-slate-600 transition-colors">
          {label}
          <span className={`text-slate-300 transition-transform duration-200 ${open ? '' : '-rotate-90'}`}>▾</span>
        </button>
        {mover}
      </div>
      {open && <div className="pb-1">{children}</div>}
    </div>
  )
}

function CustomerSection({ customer, onNavigate }) {
  const [open, toggle] = usePersistOpen(`sidebar_cs_${customer.id}`, true)
  const SUB = [
    { path:'cpo',     label:'고객사 PO' },
    { path:'short',   label:'부족자재' },
    { path:'purchase',label:'구매발주' },
    { path:'bom',     label:'BOM' },
    { path:'reqbom',  label:'소요량 조회' },
    { path:'forecast',label:'포캐스트' },
  ]
  return (
    <div>
      <button onClick={toggle}
        className="w-full flex items-center gap-2 px-4 py-2.5 md:py-1 hover:bg-slate-100 transition-colors">
        <span className="w-1.5 h-1.5 rounded-full flex-shrink-0" style={{ background: customer.color }} />
        <span className="text-xs font-bold text-slate-700 flex-1 text-left">{customer.name}</span>
        <span className={`text-slate-300 text-xs transition-transform duration-200 ${open ? '' : '-rotate-90'}`}>▾</span>
      </button>
      {open && SUB.map(s => (
        <NavLink key={s.path} to={`/customer/${customer.id}/${s.path}`} onClick={onNavigate}
          className={({ isActive }) =>
            `flex items-center gap-1.5 pl-9 pr-4 py-[10px] md:py-[3px] text-sm md:text-xs font-medium transition-colors
            before:content-[''] before:w-1 before:h-1 before:rounded-full before:bg-current before:flex-shrink-0
            ${isActive ? 'text-indigo-600 font-semibold' : 'text-slate-400 hover:text-slate-700'}`}>
          {s.label}
        </NavLink>
      ))}
    </div>
  )
}

function ChangelogModal({ onClose }) {
  // 오래된 이력은 누를 때만 받는다 — 첫 화면에 190KB 를 싣지 않으려고 떼어 냈다
  const [old, setOld] = useState(null)        // null = 아직 안 받음
  const [loadingOld, setLoadingOld] = useState(false)
  function loadOld() {
    setLoadingOld(true)
    loadChangelogOld()
      .then(list => setOld(list || []))
      .catch(() => setOld([]))
      .finally(() => setLoadingOld(false))
  }
  const logs = old ? [...CHANGELOG, ...old] : CHANGELOG
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-sm max-h-[80vh] flex flex-col" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
          <div>
            <p className="text-sm font-bold text-slate-900">업데이트 이력</p>
            <p className="text-xs text-slate-400 mt-0.5">JS 포털 {APP_VERSION}</p>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-600 text-lg w-8 h-8 flex items-center justify-center">✕</button>
        </div>
        <div className="overflow-y-auto p-5 space-y-5">
          {logs.map(log => (
            <div key={log.version}>
              <div className="flex items-center gap-2 mb-2">
                <span className="text-xs font-bold bg-indigo-50 text-indigo-600 px-2 py-0.5 rounded-full">{log.version}</span>
                <span className="text-xs text-slate-400">{log.date}</span>
              </div>
              <ul className="space-y-1">
                {log.changes.map((c, i) => (
                  <li key={i} className="flex items-start gap-1.5 text-xs text-slate-600">
                    <span className="text-slate-300 mt-0.5 flex-shrink-0">•</span>{c}
                  </li>
                ))}
              </ul>
            </div>
          ))}
          {old === null && (
            <button onClick={loadOld} disabled={loadingOld}
              className="w-full py-2 text-xs font-bold rounded-lg border border-slate-200 text-slate-500 hover:bg-slate-50 disabled:opacity-50">
              {loadingOld ? '불러오는 중…' : '이전 기록 더 보기'}
            </button>
          )}
          {old && !old.length && <p className="text-center text-xs text-slate-400">이전 기록을 못 불러왔습니다.</p>}
        </div>
      </div>
    </div>
  )
}

export default function Sidebar({ onNavigate, profile, collapsed, onCollapse }) {
  const alerts = useAlertCounts(isPurchasing(profile))
  const flowFresh = useFlowFresh(profile, canSeeFlow(profile))
  // 자료 요청 — 영업은 처리할 요청, 그 밖 부서는 받았는데 아직 확인 안 한 것 (v4.98.0)
  const docReady = useMenuReady()
  const { data: docN } = useQuery({ ...docCountsQuery, enabled: docReady && !!profile })   // 화면 뜬 뒤 (v4.276.0)
  const docBadge = !docN ? 0 : profile?.dept === '영업' ? docN.open : (docN.byDept?.[profile?.dept]?.recv || 0)
  const isAdmin = profile?.role === 'admin'
  const signupN = usePendingSignups(isAdmin)   // 승인 대기 가입 신청 (v4.115.0)
  const fieldOnly = isFieldOnly(profile)
  const narrow = useNarrow()
  const pcs = primaryCsCode(profile)
  const [showChangelog, setShowChangelog] = useState(false)

  // 메뉴 개인화 — 프로필에 저장되어 어느 PC 에서 로그인해도 유지된다
  const [editing, setEditing] = useState(false)
  // 예전 즐겨찾기의 관제탑('/')은 새 주소로 — '/' 는 이제 첫 화면(업무 흐름)으로 간다 (v4.122.0)
  const [favorites, setFavorites] = useState(() => [...new Set((profile?.menu_favorites || []).map(t => (t === '/' ? '/control-tower' : t)))])
  // 🤖 AI 제안함 (v4.279.0) — 구매자재팀만 · 나에게 온 대기 제안 수 (숫자만 · 10분마다 · 안 보면 쉼)
  const aiOk = aiTeamOk(profile)
  const aiReady = useMenuReady()   // 다른 메뉴 숫자처럼 화면이 뜬 뒤에
  const { data: aiN } = useQuery({
    queryKey: [AI_PROP_KEY, 'badge', profile?.id], enabled: aiReady && aiOk && !!profile?.id, staleTime: 2 * 60 * 1000,
    refetchInterval: 10 * 60 * 1000, refetchIntervalInBackground: false, retry: false,
    queryFn: async () => {
      const { count, error } = await supabase.from('pm_ai_proposals').select('id', { count: 'exact', head: true }).eq('status', '대기').eq('assignee_id', profile.id)
      return error ? 0 : (count || 0)   // SQL 전이면 0 (메뉴는 그대로)
    },
  })
  const [hidden, setHidden] = useState(() => profile?.menu_hidden || [])

  async function savePrefs(fav, hid) {
    try {
      const { error } = await supabase.rpc('pm_save_menu_prefs', { p_favorites: fav, p_hidden: hid })
      if (error) toastError('메뉴 설정 저장 실패 — ' + error.message + ' (이 창에서만 바뀝니다)')
    } catch { /* 저장 실패해도 화면은 그대로 */ }
  }
  const toggleFav = (to) => {
    const next = favorites.includes(to) ? favorites.filter(x => x !== to) : [...favorites, to]
    setFavorites(next); savePrefs(next, hidden)
  }
  const toggleHide = (to) => {
    const next = hidden.includes(to) ? hidden.filter(x => x !== to) : [...hidden, to]
    setHidden(next); savePrefs(favorites, next)
  }
  // 그룹 순서 — pm_profiles.menu_group_order 에 계정별로 저장한다.
  //   목록에 없는 그룹(새로 생긴 그룹)은 기본 자리 순서대로 뒤에 붙는다.
  const [groupOrder, setGroupOrder] = useState(() => profile?.menu_group_order || [])
  const orderedGroups = [
    ...groupOrder.filter((k) => DEFAULT_GROUPS.includes(k)),
    ...DEFAULT_GROUPS.filter((k) => !groupOrder.includes(k)),
  ]
  async function saveGroupOrder(next) {
    setGroupOrder(next)
    const { error } = await supabase.rpc('pm_save_menu_group_order', { p_order: next })
    if (error) toastError('그룹 순서 저장 실패 — ' + error.message)
  }
  // 권한이 없어 안 보이는 그룹은 건너뛰고, 보이는 그룹끼리만 자리를 바꾼다.
  // v4.310.0 — 분류 권한이 있거나, 그 분류 안 화면을 따로 연 사람에게 보인다 (그때는 연 화면만)
  const extraGroups = new Set(fieldOnly ? [] : extraPaths(profile).map(extraGroupOf))   // 현장 전용 계정은 따로 연 화면이 막혀 있다
  const sectionOK = (k) => canAccessSection(profile, k === 'etc' ? 'master' : k)
  const groupOn = (k) => sectionOK(k) || extraGroups.has(k)
  const restrictFor = (k) => (sectionOK(k) ? null : (to) => canAccessPath(profile, to))
  const groupVisible = {
    mat: groupOn('mat'), buy: groupOn('buy'), sales: groupOn('sales'), floor: groupOn('floor'),
    quality: groupOn('quality'), report: groupOn('report'), master: groupOn('master'),
    etc: false,   // 🔧 기타 분류 없앰 (v4.312.1) — ERP 연동 뺌 · 활동 이력 · 데이터 백업은 맨 아래 관리자 줄로
  }
  function moveGroup(k, dir) {
    const list = [...orderedGroups]
    const i = list.indexOf(k)
    let j = i + dir
    while (j >= 0 && j < list.length && !groupVisible[list[j]]) j += dir
    if (j < 0 || j >= list.length) return
    ;[list[i], list[j]] = [list[j], list[i]]
    saveGroupOrder(list)
  }
  const mover = (k, inline = false) => {
    if (!editing) return null
    const vis = orderedGroups.filter((g) => groupVisible[g])
    const at = vis.indexOf(k)
    const btn = 'w-5 h-5 text-[11px] rounded text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 disabled:opacity-20 disabled:hover:bg-transparent'
    return (
      <span className={inline ? 'flex' : 'flex pr-2 pt-1.5'}>
        <button className={btn} disabled={at <= 0} onClick={() => moveGroup(k, -1)} title="위로">▲</button>
        <button className={btn} disabled={at < 0 || at >= vis.length - 1} onClick={() => moveGroup(k, 1)} title="아래로">▼</button>
      </span>
    )
  }

  // 분류 안 메뉴 순서 — pm_profiles.menu_order {분류: [주소, ...]} (v4.318.0 · SQL 메뉴순서_반영_261211.sql)
  const [itemOrder, setItemOrder] = useState(() => (profile?.menu_order && typeof profile.menu_order === 'object' && !Array.isArray(profile.menu_order) ? profile.menu_order : {}))
  async function saveItemOrder(next) {
    setItemOrder(next)
    const { error } = await supabase.rpc('pm_save_menu_item_order', { p_order: Object.keys(next).length ? next : null })
    if (error) toastError(/pm_save_menu_item_order|PGRST202|Could not find/i.test(error.message || '') ? '메뉴 순서를 저장하지 못했습니다 — SQL 「메뉴순서_반영_261211.sql」 실행 전이라 이 창에서만 바뀝니다.' : '메뉴 순서 저장 실패 — ' + error.message)
  }
  const swapIn = (list, to, dir) => {
    const a = [...list], i = a.indexOf(to), j = i + dir
    if (i < 0 || j < 0 || j >= a.length) return null
    ;[a[i], a[j]] = [a[j], a[i]]
    return a
  }
  const moveItem = (sKey, list, to, dir) => { const a = swapIn(list, to, dir); if (a) saveItemOrder({ ...itemOrder, [sKey]: a }) }
  // ⭐ 내 메뉴 순서 = 즐겨찾기 목록 순서 그대로 (SQL 필요 없음)
  const moveFav = (to, dir) => { const a = swapIn(favorites, to, dir); if (a) { setFavorites(a); savePrefs(a, hidden) } }

  const resetPrefs = () => {
    setFavorites([]); setHidden([]); savePrefs([], [])
    if (groupOrder.length) saveGroupOrder([])
    if (Object.keys(itemOrder).length) saveItemOrder({})
  }

  const prefs = { favorites, hidden, editing, toggleFav, toggleHide, itemOrder, moveItem }

  // 새 메뉴 (분류 줄) — PC 폭 · 현장 전용 계정 아님 · 이 브라우저에서 끄지 않았을 때
  const { pathname } = useLocation()
  const [railPref, setRailPref] = useState(() => { try { return localStorage.getItem(RAIL_KEY) !== '0' } catch { return true } })
  const railOn = railPref && !narrow && !fieldOnly && !!profile
  const setRail = (on) => { setRailPref(on); try { localStorage.setItem(RAIL_KEY, on ? '1' : '0') } catch {} }
  const [favPinned, setFavPinned] = useState(() => { try { return localStorage.getItem(RAIL_PICK_KEY) === '1' } catch { return false } })
  const [pick, setPick] = useState(null)
  useEffect(() => { setPick(null) }, [pathname])   // 화면을 옮기면 그 화면의 분류로 (⭐ 내 메뉴는 고정)
  // 최근 본 화면 — 옮길 때마다 맨 앞에 (같은 화면은 한 번만)
  const uidR = profile?.id
  const [recent, setRecent] = useState(() => readRecent(uidR))
  useEffect(() => {
    const p = String(pathname || '').replace(/\/+$/, '') || '/'
    if (!uidR) return
    const prev = readRecent(uidR)
    if (!knownMenu(p)) { setRecent(prev); return }
    const next = [p, ...prev.filter((x) => x !== p)].slice(0, RECENT_MAX)
    try { localStorage.setItem(RECENT_KEY(uidR), JSON.stringify(next)) } catch { /* 저장 못 하면 이번 창에서만 */ }
    setRecent(next)
  }, [pathname, uidR])

  // 그룹별 메뉴 — 순서는 orderedGroups 가 정한다
  const GROUP_EL = {
    mat: (mv) => (<>
        {/* 📦 자재 */}
        {groupOn('mat') && (
        <CollapseSection mover={mv} label="📦 자재" sKey="mat">
          <MenuItem to="/search"    icon="🔎" onNavigate={onNavigate}>통합 검색</MenuItem>
          <MenuItem to="/inventory" icon="📦" onNavigate={onNavigate}>재고현황</MenuItem>
          <MenuItem to="/outbound"  icon="📤" onNavigate={onNavigate}>ASSY 출고</MenuItem>
          <MenuItem to="/issue"     icon="🧺" onNavigate={onNavigate}>다품목 출고</MenuItem>
          <MenuItem to="/outbound-history" icon="📋" onNavigate={onNavigate}>출고 현황</MenuItem>
          <MenuItem to="/defects" icon="🔁" onNavigate={onNavigate}>불량접수현황</MenuItem>
          <MenuItem to="/production/harness-release" icon="🧵" onNavigate={onNavigate}>하네스 출도·불출</MenuItem>
          <MenuItem to="/rack-layout" icon="🗺" onNavigate={onNavigate}>창고 배치도</MenuItem>
          <MenuItem to="/cycle-holds" icon="⏸" onNavigate={onNavigate}>보류 리뷰</MenuItem>
        </CollapseSection>
        )}
    </>),
    buy: (mv) => (<>
        {/* 🛒 구매 — 부족 확인부터 발주·입고·단가까지 한 흐름 */}
        {groupOn('buy') && (
        <CollapseSection mover={mv} label="🛒 구매" sKey="buy">
          <MenuItem to={`/customer/${pcs}/purchase`} icon="🛒" onNavigate={onNavigate} badge={isPurchasing(profile) ? alerts['/purchase'] : 0}>구매발주</MenuItem>
          <MenuItem to="/inbound" icon="📥" onNavigate={onNavigate}>입고</MenuItem>
          {/* v4.187.0 메뉴 묶음 — 단가 등록 + 변동 이력 · 부족자재 + 결품 현황 (화면 위 탭으로 오감) · 결제 계획은 안 써서 메뉴에서 뺌 (주소 /payment-plan 은 그대로) */}
          <MenuItem to="/quote"   icon="💲" onNavigate={onNavigate} also={['/master/price', '/price-lookup']}>단가 등록 · 이력</MenuItem>
          {/* v4.249.1 결품 현황(호기별 미불출)을 먼저 연다 — 부족자재는 화면 위 탭으로 */}
          <MenuItem to="/missing" icon="🚨" onNavigate={onNavigate} also={[/^\/customer\/[^/]+\/short(\/|$)/]}>부족자재 · 결품</MenuItem>
        </CollapseSection>
        )}
    </>),
    sales: (mv) => (<>
        {/* 🤝 영업 */}
        {groupOn('sales') && (
        <CollapseSection mover={mv} label="🤝 영업" sKey="sales">
          <MenuItem to="/orders" icon="📨" onNavigate={onNavigate} badge={isPurchasing(profile) ? alerts['/orders'] : 0}>수주대장</MenuItem>
          <MenuItem to={`/customer/${pcs}/cpo`} icon="📑" onNavigate={onNavigate}>고객사 PO</MenuItem>
          <MenuItem to="/sales-quote" icon="📤" onNavigate={onNavigate}>매출견적</MenuItem>
          <MenuItem to={`/customer/${pcs}/forecast`} icon="📈" onNavigate={onNavigate}>포캐스트</MenuItem>
          {!canAccessSection(profile, 'master') && <MenuItem to={`/customer/${pcs}/bom`} icon="🧬" onNavigate={onNavigate}>BOM</MenuItem>}
        </CollapseSection>
        )}
    </>),
    floor: (mv) => (<>
        {/* 자재 요청 — 현장 섹션 권한이 없어도 보이게 (누구나 요청 가능) */}
        {!groupOn('floor') && (
          <div className="py-1 border-b border-slate-200">
            <MenuItem to="/material-request" icon="🙋" onNavigate={onNavigate} badge={alerts['/material-request']}>자재 요청</MenuItem>
            <MenuItem to="/doc-request" icon="📎" onNavigate={onNavigate} badge={docBadge}>자료 요청</MenuItem>
          </div>
        )}

        {/* 🏭 제조 (예전 「현장」 · v4.315.1) */}
        {groupOn('floor') && (
        <CollapseSection mover={mv} label="🏭 제조" sKey="floor">
          <MenuItem to="/field-search" icon="🔎" onNavigate={onNavigate}>현장 검색</MenuItem>
          <MenuItem to="/material-request" icon="🙋" onNavigate={onNavigate} badge={alerts['/material-request']}>자재 요청</MenuItem>
          <MenuItem to="/doc-request" icon="📎" onNavigate={onNavigate} badge={docBadge}>자료 요청</MenuItem>
          <MenuItem to="/drawings" icon="📐" onNavigate={onNavigate}>도면 조회</MenuItem>
          <MenuItem to="/work-std" icon="📋" onNavigate={onNavigate}>작업 기준</MenuItem>
          <MenuItem to="/production" end icon="🏭" onNavigate={onNavigate}>공정 현황판</MenuItem>
          <MenuItem to="/production/AX" icon="🔧" onNavigate={onNavigate}>생산 관리</MenuItem>
          <MenuItem to="/production/targets" icon="🎯" onNavigate={onNavigate}>생산관리 대상</MenuItem>
        </CollapseSection>
        )}
    </>),
    quality: (mv) => (<>
        {/* 🔬 품질 — 초도품 진행관리 · 초도품(FAI) · 설계변경(CN) 이력 · 도면 배포이력 · 로트 관리 */}
        {groupOn('quality') && (
        <CollapseSection mover={mv} label="🔬 품질" sKey="quality">
          <MenuItem to="/quality/fa-progress" icon="🚦" onNavigate={onNavigate} also={['/quality/fai']}>초도품 (진행 · 자재 매칭)</MenuItem>
          <MenuItem to="/quality/cn" icon="🔁" onNavigate={onNavigate}>설계변경(CN) 이력</MenuItem>
          <MenuItem to="/quality/complaints" icon="🛎" onNavigate={onNavigate}>고객사 불만 접수</MenuItem>
          <MenuItem to="/quality/tech-docs" icon="📚" onNavigate={onNavigate}>기술 문서</MenuItem>
          <MenuItem to="/quality/drawing-dist" icon="📐" onNavigate={onNavigate}>도면 배포이력</MenuItem>
          <MenuItem to="/quality/lot" icon="🏷" onNavigate={onNavigate}>로트 관리</MenuItem>
        </CollapseSection>
        )}
    </>),
    report: (mv) => (<>
        {/* 📊 분석 */}
        {groupOn('report') && (
        <CollapseSection mover={mv} label="📊 분석" sKey="report" defaultOpen={false}>
          <MenuItem to="/weekly"             icon="📄" onNavigate={onNavigate}>주간업무보고</MenuItem>
          <MenuItem to="/purchase-dashboard" icon="💰" onNavigate={onNavigate}>매입 대시보드</MenuItem>
          <MenuItem to="/cost-saving"        icon="💸" onNavigate={onNavigate}>원가절감 실적</MenuItem>
          <MenuItem to="/sales"              icon="💼" onNavigate={onNavigate}>경영 대시보드</MenuItem>
          <MenuItem to="/cost"               icon="💵" onNavigate={onNavigate}>원가분석</MenuItem>
          <MenuItem to="/request-load"       icon="🗂" onNavigate={onNavigate}>자재요청 업무량</MenuItem>
          <MenuItem to="/schedule-changes"   icon="📅" onNavigate={onNavigate}>납품 일정 변경</MenuItem>
          <MenuItem to="/what-if"            icon="🔬" onNavigate={onNavigate}>What-if 시뮬레이터</MenuItem>
          <MenuItem to="/insights"           icon="📊" onNavigate={onNavigate}>인사이트 (관리자)</MenuItem>
        </CollapseSection>
        )}
    </>),
    master: (mv) => (<>
        {/* ⚙️ 기초자료 — 자주 보는 마스터만 */}
        {groupOn('master') && (
        <CollapseSection mover={mv} label="⚙️ 기초자료" sKey="master" defaultOpen={false}>
          <MenuItem to="/master/items" icon="🗂️" onNavigate={onNavigate} also={['/master/codemap']}>기준코드 (DB · 매핑)</MenuItem>
          <MenuItem to={`/customer/${pcs}/bom`} icon="🧬" onNavigate={onNavigate}>BOM</MenuItem>
          <MenuItem to="/master/vendors" icon="🏢" onNavigate={onNavigate}>협력사</MenuItem>
        </CollapseSection>
        )}
    </>),
    // 🔧 기타 — 없앰 (v4.312.1 교한 요청). ERP 연동은 메뉴에서 뺌(화면 /erp 는 주소로 그대로 열림),
    //   활동 이력 · 용량 / 데이터 백업은 맨 아래 「회원 관리」 아래 관리자 줄로 옮김
    etc: () => null,
  }

  // 분류 줄 — 볼 수 있는 분류만 (계정 「메뉴 범위」 권한 그대로) · 순서는 메뉴 정리 ▲▼ 순서
  const railKeys = ['home', 'fav', ...orderedGroups.filter((k) => k !== 'etc' && groupVisible[k])]
  if (!railKeys.includes('master') && groupVisible.etc) railKeys.push('master')
  const autoKey0 = railGroupOf(pathname, groupVisible)
  // 관리자 화면에서는 분류를 켜지 않고, 옆 메뉴는 보던 분류 그대로 둔다 (v4.313.0)
  const lastKeyRef = useRef('home')
  const onAdminPage = autoKey0 === null
  const autoKey = onAdminPage ? lastKeyRef.current : autoKey0
  const curKey = pick || (favPinned ? 'fav' : railKeys.includes(autoKey) ? autoKey : 'home')
  if (!onAdminPage || pick) lastKeyRef.current = curKey
  const railLit = (k) => k === curKey && (!onAdminPage || !!pick || (favPinned && k === 'fav'))   // ⭐ 고정이면 관리자 화면에서도 켬
  const curNorm = String(pathname || '').replace(/\/+$/, '') || '/'
  const recentShown = recent.filter((to) => to !== curNorm && !hidden.includes(to) && canAccessPath(profile, to)).slice(0, RECENT_SHOW)
  const choose = (k) => {
    setPick(k)
    const pin = k === 'fav'
    setFavPinned(pin); try { localStorage.setItem(RAIL_PICK_KEY, pin ? '1' : '0') } catch {}
  }
  // 분류 숫자 = 그 분류 안 메뉴에 실제로 보이는 숫자의 합 (메뉴가 안 보이는 계정 · ✕ 로 숨긴 메뉴는 빼고)
  const shown = (to, n) => (hidden.includes(to) ? 0 : (n || 0))
  const todoShown = !fieldOnly && profile?.role !== 'viewer' && canAccessSection(profile, 'todo')
  const reqN = shown('/material-request', alerts['/material-request']) + shown('/doc-request', docBadge)
  const railBadge = {
    home: shown('/flow', canSeeFlow(profile) ? flowFresh : 0) + (todoShown ? shown('/todo', alerts['/todo']) : 0)
      + (aiOk && profile?.role !== 'viewer' ? shown('/ai-proposals', aiN) : 0) + (groupVisible.floor ? 0 : reqN),
    buy: isPurchasing(profile) ? shown(`/customer/${pcs}/purchase`, alerts['/purchase']) : 0,
    sales: isPurchasing(profile) ? shown('/orders', alerts['/orders']) : 0,
    floor: groupVisible.floor ? reqN : 0,
  }
  const homeBlock = (<>
    {/* 업무 흐름 — 현장 전용 계정 말고 모두 (v4.91.0) */}
    {!fieldOnly && canSeeFlow(profile) && !(profile?.role !== 'viewer' && canAccessSection(profile, 'home')) && (
    <div className="py-1">
      <MenuItem to="/flow" icon="🧭" onNavigate={onNavigate} badge={flowFresh}>업무 흐름</MenuItem>
    </div>
    )}
    {/* 홈 — 현장·조회 계정은 숨김 */}
    {!fieldOnly && profile?.role !== 'viewer' && canAccessSection(profile, 'home') && (
    <div className="py-1">
      {canSeeFlow(profile) && <MenuItem to="/flow" icon="🧭" onNavigate={onNavigate} badge={flowFresh}>업무 흐름</MenuItem>}
      {/* 관제탑은 메뉴에서 뺌 (v4.279.0 · 11/16~12/2 열람 11번) — 화면은 그대로 (분석 탭 · 고객사 탭 「🎯 관제탑」 · 주소로 들어감) */}
      {aiOk && <MenuItem to="/ai-proposals" icon="🤖" onNavigate={onNavigate} badge={aiN || undefined}>AI 제안함</MenuItem>}
      {canAccessSection(profile, 'todo') && <MenuItem to="/todo" icon="📋" onNavigate={onNavigate} badge={alerts['/todo']}>할 일</MenuItem>}
      <MenuItem to="/upload" icon="📥" onNavigate={onNavigate}>파일 올리기</MenuItem>
    </div>
    )}
    {/* 할 일 — 관제탑 권한이 없어도 「할 일」 권한이 있으면 보인다 (부서별 할 일 · v4.197.0). 현장 · 조회 계정은 숨김 */}
    {!fieldOnly && profile?.role !== 'viewer' && !canAccessSection(profile, 'home') && canAccessSection(profile, 'todo') && (
    <div className="py-1">
      <MenuItem to="/todo" icon="📋" onNavigate={onNavigate} badge={alerts['/todo']}>할 일</MenuItem>
      {aiOk && <MenuItem to="/ai-proposals" icon="🤖" onNavigate={onNavigate} badge={aiN || undefined}>AI 제안함</MenuItem>}
    </div>
    )}
  </>)
  const favList = (
    <OrderCtx.Provider value={editing ? { list: favorites, move: moveFav } : null}>
      {favorites.map(to => {
        const [ic, label] = favMeta(to)
        return <MenuItem key={to} to={to} icon={ic} onNavigate={onNavigate}>{label}</MenuItem>
      })}
    </OrderCtx.Provider>
  )
  const prefsBar = (<>
    <div className="px-4 py-1.5 flex items-center gap-2">
      <button onClick={() => setEditing(v => !v)}
        className={`text-[11px] font-bold px-2 py-0.5 rounded ${editing
          ? 'bg-indigo-100 text-indigo-700' : 'text-slate-400 hover:text-slate-600'}`}>
        {editing ? '✓ 정리 완료' : '⚙ 메뉴 정리'}
      </button>
      {editing && (favorites.length > 0 || hidden.length > 0 || groupOrder.length > 0 || Object.keys(itemOrder).length > 0) && (
        <button onClick={resetPrefs} className="text-[11px] text-slate-400 hover:text-rose-500">초기화</button>
      )}
    </div>
    {editing && (
      <p className="px-4 pb-2 text-[11px] text-slate-400 leading-relaxed">
        ★ 자주 쓰는 메뉴 · ✕ 안 쓰는 메뉴 숨기기<br/>
        메뉴 왼쪽 ▲▼ 순서 바꾸기{railOn ? <> · 위 「분류 자리」 ▲▼ 는 왼쪽 분류 줄 순서<br/>분류를 골라 가며 ★ 를 누르면 「⭐ 내 메뉴」에 모입니다.<br/></> : <> · 그룹 이름 옆 ▲▼ 그룹 순서<br/></>}
        설정은 계정에 저장됩니다.
      </p>
    )}
  </>)
  // 맨 아래 회원 관리 · 삭제 기록 · 도움말 — 새 메뉴에선 글씨 14px · 선 그림 (v4.311.3 교한 요청)
  const botCls = (on) => `flex items-center gap-2.5 px-3 py-2 rounded-lg text-[14px] font-medium whitespace-nowrap transition-colors ${on ? 'text-indigo-600 bg-indigo-50' : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'}`
  const lineOn = railOn || narrow
  const botIc = (e) => (lineOn ? <LineIcon e={e} size={17} /> : <span>{e}</span>)
  const bottomBlock = (
        <div className="mt-auto border-t border-slate-200 pt-1">
          <div className="px-2 py-1 space-y-0.5">
            {/* 「📋 관리자 할 일」 메뉴 뺌 (v4.311.2 교한 요청) — 화면(/admin)은 주소로는 그대로 열림 */}
            {isAdmin && (
              <NavLink to="/users" onClick={onNavigate}
                className={({isActive})=>lineOn ? botCls(isActive) : `flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-colors ${isActive?'text-indigo-600 bg-indigo-50':'text-slate-400 hover:text-slate-700 hover:bg-slate-100'}`}>
                {botIc('👥')} 회원 관리
                {signupN > 0 && (
                  <span data-menu-badge="/users" title={`승인 대기 가입 신청 ${signupN}명`}
                    className="pm-pop ml-auto min-w-[18px] px-1 py-0.5 rounded-full bg-rose-500 text-white text-[11px] font-bold text-center leading-tight">{signupN > 99 ? '99+' : signupN}</span>
                )}
              </NavLink>
            )}
            {isAdmin && (<>
              <NavLink to="/activity" onClick={onNavigate}
                className={({isActive})=>lineOn ? botCls(isActive) : `flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-colors ${isActive?'text-indigo-600 bg-indigo-50':'text-slate-400 hover:text-slate-700 hover:bg-slate-100'}`}>
                {botIc('🗂')} 활동 이력 · 용량
              </NavLink>
              <NavLink to="/backup" onClick={onNavigate}
                className={({isActive})=>lineOn ? botCls(isActive) : `flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-colors ${isActive?'text-indigo-600 bg-indigo-50':'text-slate-400 hover:text-slate-700 hover:bg-slate-100'}`}>
                {botIc('🗄')} 데이터 백업
              </NavLink>
            </>)}
            {isAdmin && (   /* 삭제 기록 — 관리자만 (v4.312.4 교한 요청) · 화면마다 있는 「되돌리기」는 그대로 */
            <NavLink to="/restore" onClick={onNavigate}
              className={({isActive})=>lineOn ? botCls(isActive) : `flex items-center gap-2 px-3 py-2 rounded-lg text-sm ${isActive?'bg-slate-100 text-slate-900 font-semibold':'text-slate-500 hover:bg-slate-50'}`}>
              {botIc('↩')} 삭제 기록
            </NavLink>
            )}
            {/* 자주 쓰는 바깥 사이트 바로가기 (v4.312.2 교한 요청) — 새 탭. 현장 전용 계정엔 안 보임
                이카운트 회사코드는 주소로 채울 수 없다 → 로그인 화면의 「저장 [Code, ID]」를 한 번 켜 두면 다음부터 채워짐 */}
            {!fieldOnly && !railOn && EXT_LINKS.map((l) => (   /* 새 메뉴에서는 맨 왼쪽 줄 아래로 (v4.312.4) */
              <a key={l.href} href={l.href} target="_blank" rel="noopener noreferrer" title={l.title} data-usage={l.label} onClick={onNavigate}
                className={lineOn ? botCls(false) : 'flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-colors text-slate-400 hover:text-slate-700 hover:bg-slate-100'}>
                <ExtLogo src={l.logo} fallback={botIc(l.icon)} /> {l.label}<span className="ml-auto text-[11px] text-slate-300">↗</span>
              </a>
            ))}
          <NavLink to="/help" onClick={onNavigate}
              className={({isActive})=>lineOn ? botCls(isActive) : `flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-colors ${isActive?'text-indigo-600 bg-indigo-50':'text-slate-400 hover:text-slate-700 hover:bg-slate-100'}`}>
              {botIc('❓')} 도움말
            </NavLink>
          </div>
          {/* 버전 */}
          <div className="px-4 py-2 flex items-center gap-2">
            <button onClick={() => setShowChangelog(true)}
              className={`flex items-center gap-1.5 ${railOn ? 'text-[12px] text-slate-500' : 'text-[11px] text-slate-400'} hover:text-slate-600 transition-colors group`}>
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 flex-shrink-0"></span>
              {APP_VERSION}
              <span className="text-slate-300 group-hover:text-slate-400">· 이력</span>
            </button>
            {/* 새 메뉴 ↔ 예전 메뉴 — 이 브라우저에 기억 (리뉴얼 첫 주에 헷갈리면 바로 되돌리게) */}
            {!narrow && !fieldOnly && profile && (
              <button data-menu-rail-toggle onClick={() => setRail(!railOn)} title={railOn ? '예전처럼 메뉴를 한 줄로 길게 보기' : '왼쪽 분류 줄로 보기'}
                className={`ml-auto ${railOn ? 'text-[12px] text-slate-500' : 'text-[11px] text-slate-400'} font-bold hover:text-indigo-600`}>{railOn ? '예전 메뉴로' : '✨ 새 메뉴'}</button>
            )}
          </div>
        </div>
  )
  const header = (
        <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
          <div className="flex items-center gap-2 min-w-0">
            {!railOn && <BrandMark />}
            {railOn && <span className="flex items-center gap-2 text-[15px] font-extrabold text-slate-800 truncate"><LineIcon e={RAIL_GROUPS[curKey]?.icon} size={19} />{String(RAIL_GROUPS[curKey]?.title || '').replace(/^\S+\s/, '')}</span>}
            {/* 버전 — 배포 반영 확인을 맨 아래까지 안 내려도 되게 로고 옆에 (v4.240.0) */}
            {!railOn && (
            <button data-ver-top onClick={() => setShowChangelog(true)} title="업데이트 이력 보기"
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full border border-slate-200 bg-white text-[11px] font-semibold text-slate-500 hover:text-indigo-600 hover:border-indigo-200 whitespace-nowrap">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 flex-shrink-0"></span>{APP_VERSION}
            </button>
            )}
          </div>
          {/* PC 메뉴 접기 — 접으면 위 ☰ 로 다시 연다 (v4.63.0) */}
          {onCollapse && (
            <button data-menu-collapse onClick={onCollapse} title={collapsed ? '메뉴 고정 (항상 펼침)' : '메뉴 접기 — 표를 넓게 (위 ☰ 로 다시 열기)'}
              className="hidden lg:block p-1 rounded text-slate-400 hover:text-slate-700 hover:bg-slate-200 text-sm leading-none">{collapsed ? '📌' : '«'}</button>
          )}
          {/* 모바일 닫기 버튼 */}
          {onNavigate && (
            <button onClick={onNavigate} className="lg:hidden p-1 min-w-[44px] min-h-[44px] md:min-w-0 md:min-h-0 flex items-center justify-center text-slate-400 hover:text-slate-600">
              <svg className="w-5 h-5 md:w-4 md:h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12"/>
              </svg>
            </button>
          )}
        </div>
  )

  if (railOn) {
    const g = RAIL_GROUPS[curKey]
    return (
      <MenuPrefsCtx.Provider value={prefs}>
        <div data-menu-rail className="h-full flex">
          <nav className="w-[72px] min-w-[72px] h-full bg-white border-r border-slate-200 flex flex-col items-center py-2 gap-1.5 overflow-y-auto">
            <div className="mt-1 mb-2.5 w-[62px] flex justify-center [&_img]:max-w-[58px] [&_img]:!h-auto"><BrandMark /></div>
            {railKeys.map((k) => {
              const r = RAIL_GROUPS[k], on = railLit(k), n = railBadge[k] || 0
              return (
                <button key={k} data-rail={k} onClick={() => choose(k)} title={r.title + ' — ' + r.desc}
                  className={`relative w-[62px] py-2 rounded-xl flex flex-col items-center gap-1 text-[13px] font-bold leading-tight antialiased ${on ? 'bg-indigo-50 text-indigo-700 font-extrabold' : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900'}`}>
                  <LineIcon e={r.icon} size={22} />{r.label}
                  {n > 0 && <span className="absolute top-0 right-1 min-w-[16px] px-1 rounded-full bg-rose-500 text-white text-[10px] font-bold leading-4 text-center">{n > 99 ? '99+' : n}</span>}
                </button>
              )
            })}
            {/* 바깥 사이트 바로가기 — 맨 왼쪽 줄 맨 아래 (v4.312.4 교한 요청) · 새 탭 */}
            {!fieldOnly && (
              <div className="mt-auto pt-2 flex flex-col items-center gap-1 border-t border-slate-100 w-[62px]">
                {EXT_LINKS.map((l) => (
                  <a key={l.href} href={l.href} target="_blank" rel="noopener noreferrer" title={l.title} data-usage={l.label}
                    className="w-[62px] py-1.5 rounded-xl flex flex-col items-center gap-1 text-[11px] font-bold leading-tight text-slate-600 hover:bg-slate-100 hover:text-slate-900">
                    <ExtLogo src={l.logo} size={20} fallback={<LineIcon e={l.icon} size={20} />} />{l.short || l.label}
                  </a>
                ))}
              </div>
            )}
          </nav>
          <aside className="w-56 min-w-[224px] h-full bg-slate-50 border-r border-slate-200 flex flex-col overflow-y-auto">
            {header}
            {/* 🔎 찾기 칸 (v4.313.4 교한 요청) — 치면 바로 아래에 결과: 내 권한 안의 메뉴 + 품목(볼 곳 버튼) + ASSY(BOM) */}
            <div className="px-3 pt-2.5"><SideSearch profile={profile} onNavigate={onNavigate} /></div>
            <p className="px-4 pt-2.5 pb-1 text-[13px] text-slate-500">{g?.desc}</p>
            {/* 메뉴 정리 중 — 이 분류의 왼쪽 줄 자리 ▲▼ (v4.318.0 교한 요청 · 예전 메뉴의 그룹 ▲▼ 와 같은 저장) */}
            {editing && curKey !== 'home' && curKey !== 'fav' && groupVisible[curKey] && (
              <div data-rail-mover className="mx-3 my-1 px-2 py-1 rounded-lg bg-indigo-50 flex items-center gap-1 text-[12px] font-bold text-indigo-700">
                <span className="flex-1">분류 자리 (왼쪽 줄)</span>{mover(curKey, true)}
              </div>
            )}
            <RailModeCtx.Provider value={true}>
              {curKey === 'home' && <>
                {homeBlock}
                {!groupVisible.floor && GROUP_EL.floor(null)}
              </>}
              {curKey === 'fav' && (
                favorites.length > 0 ? <div className="py-1">{favList}</div>
                  : <p className="px-4 py-3 text-xs text-slate-400 leading-relaxed">아직 고른 메뉴가 없습니다.<br/>아래 「⚙ 메뉴 정리」를 누르고 분류를 골라 가며 ★ 를 누르면 여기에 모입니다.</p>
              )}
              {curKey !== 'home' && curKey !== 'fav' && <RestrictCtx.Provider value={restrictFor(curKey)}>{GROUP_EL[curKey]?.(null)}</RestrictCtx.Provider>}
              {curKey === 'master' && <RestrictCtx.Provider value={restrictFor('etc')}>{GROUP_EL.etc(null)}</RestrictCtx.Provider>}
            </RailModeCtx.Provider>
            {/* 🕘 최근 본 화면 3개 (v4.313.0 교한 요청) — 지금 화면 · 숨긴 메뉴 · 권한 없는 화면은 뺌 */}
            {recentShown.length > 0 && (
              <div data-recent className="mx-3 mt-2 pt-2.5 border-t border-slate-200">
                <p className="px-1 mb-1 text-[12px] font-extrabold text-slate-500">🕘 최근 본 화면</p>
                {recentShown.map((to) => {
                  const [ic, label] = favMeta(to)
                  const gk = railGroupOf(to, groupVisible)
                  return (
                    <NavLink key={to} to={to} title={label}
                      className="flex items-center gap-2 px-2 py-1.5 rounded-lg text-[13px] text-slate-700 hover:bg-white hover:text-slate-900">
                      <LineIcon e={ic} size={16} /><span className="truncate">{label}</span>
                      {gk && RAIL_GROUPS[gk] && <span className="ml-auto flex-shrink-0 text-[11px] text-slate-400">{RAIL_GROUPS[gk].label}</span>}
                    </NavLink>
                  )
                })}
              </div>
            )}
            {prefsBar}
            {bottomBlock}
          </aside>
        </div>
        {showChangelog && <ChangelogModal onClose={() => setShowChangelog(false)} />}
      </MenuPrefsCtx.Provider>
    )
  }

  return (
    <MenuPrefsCtx.Provider value={prefs}>
    <LineModeCtx.Provider value={narrow}>
      <aside className="w-56 min-w-[224px] h-full bg-slate-50 border-r border-slate-200 flex flex-col overflow-y-auto">
        {/* 로고 */}
        {header}

        {narrow && !fieldOnly && profile && <CycleShortcut profile={profile} onNavigate={onNavigate} />}

        {homeBlock}

        {/* ★ 즐겨찾기 — 자주 쓰는 메뉴를 위로 */}
        {favorites.length > 0 && (   /* 메뉴 정리 중에도 보여 ▲▼ 로 순서를 바꾼다 (v4.318.0) */
          <div className="py-1 border-b border-slate-200">
            <p className="px-4 py-1 text-[11px] font-bold text-amber-600 uppercase tracking-wide">★ 즐겨찾기</p>
            {favList}
          </div>
        )}

        {/* 메뉴 정리 */}
        {prefsBar}

        {/* 그룹 — 계정마다 순서를 바꿀 수 있다 (메뉴 정리 ▲▼) */}
        {orderedGroups.map((k) => <RestrictCtx.Provider key={k} value={restrictFor(k)}>{GROUP_EL[k]?.(mover(k))}</RestrictCtx.Provider>)}

        {/* 하단 고정 — 관리자/회원/도움말 */}
        {bottomBlock}
      </aside>

      {showChangelog && <ChangelogModal onClose={() => setShowChangelog(false)} />}
    </LineModeCtx.Provider>
    </MenuPrefsCtx.Provider>
  )
}
