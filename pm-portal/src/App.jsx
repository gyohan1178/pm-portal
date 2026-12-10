import { useEffect, useState, useRef, lazy, Suspense } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Routes, Route, Navigate, useParams, useLocation } from 'react-router-dom'
import { supabase } from './lib/supabase'
import { useProfile, hasRole, isFieldOnly, canAccessPath, landingPath, allowedSections } from './hooks/useProfile'
import Layout from './components/layout/Layout'
import Login from './pages/Login'
import { pendingConsentPath } from './lib/oauthConsent'
import { takeOauthResult, clearOauthResult, providerLabel } from './lib/oauth'
import { noteLogin } from './lib/downloadLog'
import { toastError, toastSuccess } from './lib/toast'
import PendingApproval from './pages/PendingApproval'

const ControlTower = lazy(() => import('./pages/control-tower/ControlTower'))
const WhatIfSim = lazy(() => import('./pages/control-tower/WhatIfSim'))
const Insights = lazy(() => import('./pages/control-tower/Insights'))
const Inbound = lazy(() => import('./pages/common/Inbound'))
const CommonSearch = lazy(() => import('./pages/common/CommonSearch'))
const FieldSearch = lazy(() => import('./pages/common/FieldSearch'))
const ShortageForecast = lazy(() => import('./pages/common/ShortageForecast'))
const Outbound = lazy(() => import('./pages/common/Outbound'))
const OutboundHistory = lazy(() => import('./pages/common/OutboundHistory'))
const Issue = lazy(() => import('./pages/common/Issue'))
const MissingParts = lazy(() => import('./pages/common/MissingParts'))
const Inventory = lazy(() => import('./pages/common/Inventory'))
const Quote = lazy(() => import('./pages/common/Quote'))
const PriceLookup = lazy(() => import('./pages/common/PriceLookup'))
const CustomerPO = lazy(() => import('./pages/customer/CustomerPO'))
const OrderIntake = lazy(() => import('./pages/customer/OrderIntake'))
const PurchasePage = lazy(() => import('./pages/customer/PurchasePage'))
const Shortage = lazy(() => import('./pages/customer/Shortage'))
const BOM = lazy(() => import('./pages/customer/BOM'))
const ReqBOM = lazy(() => import('./pages/customer/ReqBOM'))
const Forecast = lazy(() => import('./pages/customer/Forecast'))
const Items = lazy(() => import('./pages/master/Items'))
const CodeMapUpload = lazy(() => import('./pages/master/CodeMapUpload'))
const Vendors = lazy(() => import('./pages/master/Vendors'))
const PriceHistory = lazy(() => import('./pages/master/PriceHistory'))
const CostAnalysis = lazy(() => import('./pages/master/CostAnalysis'))
const FaiNavigator = lazy(() => import('./pages/quality/FaiNavigator'))
const DrawingDist = lazy(() => import('./pages/quality/DrawingDist'))
const WorkFlowPage = lazy(() => import('./pages/WorkFlowPage'))
const FaProgress = lazy(() => import('./pages/quality/FaProgress'))
const CnHistory = lazy(() => import('./pages/quality/CnHistory'))
const Complaints = lazy(() => import('./pages/quality/Complaints'))   // 고객사 불만 접수 (v4.181.0)
const TechDocs = lazy(() => import('./pages/quality/TechDocs'))       // 기술 문서 (v4.216.0)
const WorkStd = lazy(() => import('./pages/WorkStd'))                 // 현장 작업 기준 (v4.217.0)
const RequestLoad = lazy(() => import('./pages/RequestLoad'))
const SalesQuote = lazy(() => import('./pages/master/SalesQuote'))
const QuoteHistory = lazy(() => import('./pages/master/QuoteHistory'))
const ERPExport = lazy(() => import('./pages/ERPExport'))
const Todo = lazy(() => import('./pages/Todo'))
const AiProposals = lazy(() => import('./pages/AiProposals'))
const KakaoCallback = lazy(() => import('./pages/KakaoCallback'))
const OAuthConsent = lazy(() => import('./pages/OAuthConsent'))
const AdminDashboard = lazy(() => import('./pages/admin/AdminDashboard'))
const UserManagement = lazy(() => import('./pages/admin/UserManagement'))
const Backup = lazy(() => import('./pages/admin/Backup'))
const WeeklyReport = lazy(() => import('./pages/WeeklyReport'))
const WeeklyUpload = lazy(() => import('./pages/WeeklyUpload'))
const EcountUpload = lazy(() => import('./pages/EcountUpload'))
const PaymentPlan = lazy(() => import('./pages/PaymentPlan'))
const ActivityLog = lazy(() => import('./pages/admin/ActivityLog'))
const RackLayout = lazy(() => import('./pages/common/RackLayout'))
const LotManage = lazy(() => import('./pages/common/LotManage'))
const UnifiedUpload = lazy(() => import('./pages/UnifiedUpload'))
const ScheduleChanges = lazy(() => import('./pages/customer/ScheduleChanges'))
const MaterialRequest = lazy(() => import('./pages/common/MaterialRequest'))
const DefectStatus = lazy(() => import('./pages/common/DefectStatus'))   // 불량접수현황 (v4.298.0)
const DocRequest = lazy(() => import('./pages/common/DocRequest'))
const CellAudit = lazy(() => import('./pages/common/CellAudit'))
const CycleHolds = lazy(() => import('./pages/common/CycleHolds'))   // ⏸ 보류 리뷰 (v4.311.0)
const PurchaseDashboard = lazy(() => import('./pages/PurchaseDashboard'))
const CostSaving = lazy(() => import('./pages/report/CostSaving'))
const SalesDashboard = lazy(() => import('./pages/SalesDashboard'))
const SalesUpload = lazy(() => import('./pages/customer/SalesUpload'))
const Help = lazy(() => import('./pages/Help'))
const SnapshotRestore = lazy(() => import('./pages/SnapshotRestore'))
const ProcessBoard = lazy(() => import('./pages/production/ProcessBoard'))   // 공정 현황판 (v4.165.0) — 생산 대시보드 · 전광판 · QR 데모 대신
const ProductionCustomer = lazy(() => import('./pages/production/ProductionCustomer'))
const BoardPage = lazy(() => import('./pages/production/ProcessBoard').then((m) => ({ default: m.BoardPage })))   // /board = 공정 현황판 TV 화면
const DrawingSearch = lazy(() => import('./pages/production/DrawingSearch'))
const HarnessRelease = lazy(() => import('./pages/production/HarnessRelease'))
const ProdTargets = lazy(() => import('./pages/production/ProdTargets'))
import MoveNotice from './components/MoveNotice'   // 12/10 서버 이전 사전 공지 — 현장 QR 스캔 화면에도 (v4.308.2)
const ScanPage = lazy(() => import('./pages/production/ScanView').then((m) => ({ default: m.ScanPage })))

function ControlTowerRoute() {
  const { scope } = useParams()
  return <ControlTower scope={scope || 'ax'} />
}

function ProtectedRoute({ session, children }) {
  if (!session) return <Navigate to="/login" replace />
  return children
}

// 접근 제한 계정: 허용 안 된 섹션 진입 시 착지 경로로
function AccessGuard({ profile, children }) {
  const loc = useLocation()
  if (!canAccessPath(profile, loc.pathname)) {
    return <Navigate to={landingPath(profile)} replace />
  }
  return children
}

function AdminRoute({ profile, children }) {
  if (!hasRole(profile, 'admin')) return <Navigate to="/" replace />
  return children
}

export default function App() {
  const [session, setSession] = useState(undefined) // undefined = 로딩중
  const qc = useQueryClient()
  const loc = useLocation()
  const uidRef = useRef(undefined)   // 지금 로그인한 사람 id — 사람이 바뀌면 앞 사람 데이터를 비운다

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => { uidRef.current = session?.user?.id || null; setSession(session) })
    // 토큰은 한 시간마다 자동 갱신되는데, 그때마다 세션 객체가 새로 온다.
    //   그대로 넣으면 App 전체가 다시 그려져 입력하던 화면이 잠깐 빈다.
    //   사용자가 바뀐 경우에만 반영한다.
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, next) => {
      if (event === 'TOKEN_REFRESHED') return
      if (event === 'SIGNED_OUT') clearOauthResult()   // 지난 카카오 안내가 로그인 화면에 다시 뜨지 않게
      // 실제 로그인만 활동 이력에 (v4.312.3) — 비밀번호 로그인(앞서 로그아웃 상태) · 카카오 로그인 복귀(주소에 code/토큰)
      //   새로 고침 · 다시 열기 때도 SIGNED_IN 이 오지만 그때는 uidRef 가 아직 모름(undefined) + 주소에 code 가 없다 → 안 셈
      if (event === 'SIGNED_IN' && next?.user?.id && (uidRef.current === null || (uidRef.current === undefined && /[?#&](code|access_token)=/.test(window.location.href)))) noteLogin(next.user.id)
      // 로그아웃 · 다른 사람으로 로그인 → 앞 사람 데이터(내 프로필 · 권한 · 메뉴 숫자 · 할 일 …)를 비운다 (v4.115.1)
      //   같은 탭에서 다른 계정으로 들어가면 5분 동안 앞 사람 권한 · 이름이 남아 있던 것
      const uid = next?.user?.id || null
      if (uidRef.current !== undefined && uidRef.current !== uid) qc.clear()
      uidRef.current = uid
      setSession(prev => (prev?.user?.id === next?.user?.id ? prev : next))
    })
    return () => subscription.unsubscribe()
  }, [])

  const { data: profile, isLoading: profileLoading, isError: profileFailed, isFetching: profileRetrying, refetch: retryProfile } = useProfile(session)

  // 설정에서 카카오 연결을 하고 돌아옴 (v4.254.0) — 주소에 값이 왔다고 성공으로 보지 않고, 실제로 연결됐는지 확인해 알린다
  const uid = session?.user?.id
  useEffect(() => {
    if (!uid) return
    const r = takeOauthResult()
    if (!r) return
    clearOauthResult()
    if (r.mode !== 'link') return
    if (r.error) { toastError(r.error); return }
    supabase.auth.getUserIdentities().then(({ data, error }) => {
      if (error) toastError('연결됐는지 확인하지 못했습니다 — 설정(⚙)에서 봐 주세요')
      else if ((data?.identities || []).some((x) => x.provider === r.provider)) toastSuccess(`${providerLabel(r.provider)} 로그인을 연결했습니다 — 다음부터 ${providerLabel(r.provider)}로 로그인할 수 있습니다`)
      else toastError(`${providerLabel(r.provider)} 연결이 되지 않았습니다 — 설정(⚙)에서 다시 해 주세요`)
    })
  }, [uid])

  // 세션 확인 중
  if (session === undefined) return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center">
      <div className="text-slate-400 text-sm">로딩 중…</div>
    </div>
  )

  // 로그인했지만 프로필 로딩 중
  if (session && profileLoading) return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center">
      <div className="text-slate-400 text-sm">계정 확인 중…</div>
    </div>
  )

  // 계정 정보를 못 받음(인터넷 · 서버 붐빔) — 권한을 모르는 채로 그리면 엉뚱한 화면으로 보내지므로 여기서 멈추고 다시 받게 한다 (v4.288.0)
  //   예전엔 이때 구매 담당도 「자재 요청」으로 떨어지고 다시 시도하지 않았다
  //   계정 정보 없이 도는 화면(공정 현황판 TV · 스캔 · 카카오 · AI 연결 허용)은 막지 않는다 — 사람 없이 켜 두는 TV 가 멈추지 않게
  const noProfilePath = /^\/(board|scan|kakao\/callback|oauth)(\/|$)/.test(loc.pathname)
  if (session && profileFailed && profile === undefined && !noProfilePath) return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4" data-profile-failed>
      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6 max-w-sm w-full text-center space-y-3">
        <p className="text-sm font-semibold text-slate-800">계정 정보를 받지 못했습니다</p>
        <p className="text-xs text-slate-500 break-keep">인터넷이 잠깐 끊겼거나 서버가 붐빕니다. 잠시 뒤 다시 눌러 주세요.</p>
        <button type="button" onClick={() => retryProfile()} disabled={profileRetrying}
          className="w-full h-10 rounded-lg bg-violet-600 text-white text-sm font-semibold hover:bg-violet-700 disabled:opacity-50">{profileRetrying ? '받는 중…' : '다시 받기'}</button>
        <p className="text-[11px] text-slate-400">15초마다 저절로 다시 받습니다</p>
        <button type="button" onClick={() => supabase.auth.signOut({ scope: 'local' })}
          className="w-full h-9 rounded-lg border border-slate-200 text-xs font-semibold text-slate-500 hover:bg-slate-50">로그아웃</button>
      </div>
    </div>
  )

  // 로그인했지만 승인 안 됨 (pending/rejected) → 대기 화면
  //   카카오로만 생긴, 포털 계정 줄이 없는 로그인(profile === null)도 막는다 (v4.254.1)
  const ids = session?.user?.identities || []
  const oauthOnly = ids.length > 0 && !ids.some((x) => x.provider === 'email')   // 비밀번호 계정 · 연결해 쓰는 계정은 해당 없음
  if (session && ((profile === null && oauthOnly) || (profile && profile.status !== 'approved'))) {
    return <PendingApproval profile={profile} />
  }

  return (
    <Suspense fallback={<div className="min-h-screen bg-slate-50 flex items-center justify-center"><div className="text-slate-400 text-sm">불러오는 중…</div></div>}>
    <Routes>
      <Route path="/login" element={session ? <Navigate to={pendingConsentPath() || '/'} replace /> : <Login />} />
      {/* AI 연결 허용 (v4.278.0) — 로그인 전이면 화면이 로그인으로 보냈다가 다시 데려온다 */}
      <Route path="/oauth/consent" element={<OAuthConsent session={session} profile={profile} />} />
      <Route path="/board" element={<ProtectedRoute session={session}><BoardPage /></ProtectedRoute>} />
      <Route path="/scan" element={<ProtectedRoute session={session}><MoveNotice /><ScanPage /></ProtectedRoute>} />
      <Route path="/kakao/callback" element={<ProtectedRoute session={session}><KakaoCallback /></ProtectedRoute>} />
      <Route element={<ProtectedRoute session={session}><AccessGuard profile={profile}><Layout profile={profile} /></AccessGuard></ProtectedRoute>}>
        {/* 첫 화면 — 업무 흐름 (v4.122.0). 관제탑은 /control-tower (menu_scope 에 'home' 이 있는 계정만) */}
        <Route index element={<Navigate to={pendingConsentPath() || landingPath(profile)} replace />} />
        <Route path="search"    element={<CommonSearch />} />
        <Route path="field-search" element={<FieldSearch />} />
        <Route path="forecast-shortage" element={<ShortageForecast />} />
        <Route path="inbound"   element={<Inbound />} />
        <Route path="outbound"  element={<Outbound />} />
        <Route path="outbound-history" element={<OutboundHistory />} />
        <Route path="issue"     element={<Issue />} />
        <Route path="missing"   element={<MissingParts />} />
        <Route path="inventory" element={<Inventory />} />
        <Route path="quote"     element={<Quote />} />
        <Route path="price-lookup" element={<PriceLookup />} />
        <Route path="cost"      element={<CostAnalysis />} />
        <Route path="quality/fai" element={<FaiNavigator />} />
        <Route path="quality/drawing-dist" element={<DrawingDist />} />
        <Route path="quality/fa-progress" element={<FaProgress />} />
        <Route path="quality/cn" element={<CnHistory />} />
        <Route path="quality/complaints" element={<Complaints />} />
        <Route path="quality/tech-docs" element={<TechDocs />} />
        <Route path="request-load" element={<RequestLoad />} />
        <Route path="sales-quote"   element={<SalesQuote />} />
        <Route path="orders"        element={<OrderIntake />} />
        <Route path="quote-history"  element={<QuoteHistory />} />
        <Route path="control-tower"        element={<ControlTower scope="all" />} />
        <Route path="control-tower/:scope" element={<ControlTowerRoute />} />
        <Route path="what-if"              element={<WhatIfSim />} />
        <Route path="what-if/:scope"       element={<WhatIfSim />} />
        <Route path="insights"             element={<Insights />} />
        <Route path="customer/:customerId">
          <Route path="cpo"      element={<CustomerPO />} />
          <Route path="purchase" element={<PurchasePage />} />
          <Route path="short"    element={<Shortage />} />
          <Route path="bom"      element={<BOM />} />
          <Route path="reqbom"   element={<ReqBOM />} />
          <Route path="forecast" element={<Forecast />} />
          <Route index           element={<Navigate to="cpo" replace />} />
        </Route>
        <Route path="master">
          <Route path="items"   element={<Items />} />
          <Route path="codemap" element={<CodeMapUpload />} />
          <Route path="vendors" element={<Vendors />} />
          <Route path="price"   element={<PriceHistory />} />
        </Route>
        <Route path="erp" element={<ERPExport />} />
        <Route path="admin" element={<AdminRoute profile={profile}><AdminDashboard /></AdminRoute>} />
        <Route path="users" element={<AdminRoute profile={profile}><UserManagement /></AdminRoute>} />
        <Route path="backup" element={<AdminRoute profile={profile}><Backup /></AdminRoute>} />
        <Route path="weekly" element={<WeeklyReport />} />
        <Route path="weekly/upload" element={<WeeklyUpload />} />
        <Route path="ecount" element={<EcountUpload />} />
        <Route path="payment-plan" element={<PaymentPlan />} />
        <Route path="activity" element={<ActivityLog />} />
        <Route path="rack-layout" element={<RackLayout />} />
        {/* 자재 위치 찾기는 통합 검색으로 합쳤다 — 예전 주소·태블릿 즐겨찾기는 그대로 이어 준다 */}
        <Route path="finder" element={<Navigate to="/search" replace />} />
        <Route path="quality/lot" element={<LotManage />} />
        {/* 예전 주소 — 즐겨찾기·북마크가 깨지지 않게 이어 준다 */}
        <Route path="lot" element={<Navigate to="/quality/lot" replace />} />
        <Route path="upload" element={<UnifiedUpload />} />
        <Route path="schedule-changes" element={<ScheduleChanges />} />
        <Route path="material-request" element={<MaterialRequest />} />
        <Route path="defects" element={<DefectStatus />} />
        <Route path="doc-request" element={<DocRequest />} />
        <Route path="rack/:code" element={<RackLayout />} />
        <Route path="cell/:loc" element={<CellAudit />} />
        <Route path="cycle-holds" element={<CycleHolds />} />
        <Route path="purchase-dashboard" element={<PurchaseDashboard />} />
        <Route path="cost-saving"        element={<CostSaving />} />
        <Route path="sales" element={<SalesDashboard />} />
        <Route path="sales/upload" element={<SalesUpload />} />
        <Route path="help" element={<Help />} />
        <Route path="restore" element={<AdminRoute profile={profile}><SnapshotRestore /></AdminRoute>} />   {/* 관리자만 (v4.312.4 교한 요청) */}
        <Route path="todo" element={<Todo />} />
        <Route path="ai-proposals" element={<AiProposals />} />
        <Route path="flow" element={<WorkFlowPage />} />
        <Route path="production" element={<ProcessBoard />} />
        <Route path="production/qr-demo" element={<Navigate to="/production" replace />} />
        <Route path="production/harness-release" element={<HarnessRelease />} />
        <Route path="production/targets" element={<ProdTargets />} />
        <Route path="production/:code" element={<ProductionCustomer />} />
        <Route path="drawings" element={<DrawingSearch />} />
        <Route path="work-std" element={<WorkStd />} />
      </Route>
    </Routes>
    </Suspense>
  )
}
