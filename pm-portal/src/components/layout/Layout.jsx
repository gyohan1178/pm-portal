import { useState, useEffect, Suspense } from 'react'
import { startUsage, trackPage } from '../../lib/usage'
import { startDownloadLog } from '../../lib/downloadLog'
import MenuNotice from '../MenuNotice'   // 서버 이전 뒤 메뉴 바뀐 것 안내 (v4.312.4 · 12/10 14:00 ~ 12/31, 한 번)
import { isFieldOnly } from '../../hooks/useProfile'
import ErrorBoundary, { CrashProbe } from '../ErrorBoundary'
import { startErrorLog } from '../../lib/errorLog'
import MenuTabs from '../MenuTabs'
import { Outlet, useLocation, Link } from 'react-router-dom'
import { holidayCoverageWarning } from '../../lib/bizdays'
import { supabase } from '../../lib/supabase'
import { toastError } from '../../lib/toast'
import Sidebar from './Sidebar'
import SettingsModal from '../SettingsModal'
import KakaoLinkPrompt from '../KakaoLinkPrompt'
import PushPrompt from '../PushPrompt'
import { pushLogout } from '../../lib/push'
import PageHelp from '../PageHelp'
import CommandPalette from '../CommandPalette'
import NetBanner from '../NetBanner'
import MoveNotice from '../MoveNotice'   // 12/10 서버 이전 사전 공지 (v4.308.2 · 12/10 14:00 지나면 저절로 사라짐)
import { cacheClear } from '../../lib/localCache'
import { resetFlowCounts } from '../../lib/flowSeen'
import { getSidebarCollapsed, setSidebarCollapsed } from '../../lib/viewPrefs'

const CUSTOMER_NAMES = { ax:'AXCELIS', ed:'Edwards', vm:'VM', csk:'CSK' }
// 머리글 이름 — 사이드바 그룹 이름(자재 · 구매 · 영업 · 현장 · 품질 · 분석 · 기초자료 · 기타)과 맞춘다 (v4.166.0)
const PAGE_LABELS = {
  '':         ['', '관제탑'],
  // 자재
  search:     ['자재', '통합 검색'],
  inventory:  ['자재', '재고현황'],
  outbound:   ['자재', 'ASSY 출고'],
  issue:      ['자재', '다품목 출고'],
  rack:       ['자재', '창고 배치도'],
  cell:       ['자재', '위치 실사'],
  // 구매
  inbound:    ['구매', '입고'],
  quote:      ['구매', '품목 단가 등록'],
  missing:    ['구매', '결품 현황'],
  'forecast-shortage': ['구매', '소요 예측'],
  // 현장
  production: ['현장', '공정 현황판'],
  // 분석
  weekly:     ['분석', '주간업무보고'],
  'purchase-dashboard': ['분석', '매입 대시보드'],
  'what-if':  ['분석', 'What-if 시뮬레이터'],
  insights:   ['분석', '인사이트 (관리자)'],
  'control-tower': ['', '관제탑'],
  'ai-proposals': ['구매', '🤖 AI 제안함'],
  // 기초자료
  items:      ['기초자료', '기준코드 DB'],
  vendors:    ['기초자료', '협력사'],
  // 기타
  price:      ['기타', '단가변동이력'],
  codemap:    ['기타', '기준코드 매핑'],
  erp:        ['기타', 'ERP 연동'],
  help:       ['', '도움말'],
  // 고객사 work 탭 (section = 고객사명)
  cpo:        [null, '고객사 PO'],
  purchase:   [null, '구매발주'],
  short:      [null, '부족자재'],
  bom:        [null, 'BOM'],
  reqbom:     [null, '소요량 조회'],
  forecast:   [null, '포캐스트'],
}

// 위 표에 없는 화면 — 경로 전체로 찾는다 (v4.67.0: 머리글에 'material-request' 처럼 주소가 그대로 나오던 것)
const PATH_LABELS = {
  'outbound-history': ['자재', '출고 현황'],
  'defects': ['자재', '불량접수현황'],
  'rack-layout':      ['자재', '창고 배치도'],
  'cycle-holds':      ['자재', '보류 리뷰'],
  'production/harness-release': ['자재', '하네스 출도·불출'],
  'payment-plan':     ['구매', '결제 계획'],
  'price-lookup':     ['구매', '시세 보기'],
  ecount:             ['구매', '확정매입 (ecount)'],
  'sales-quote':      ['영업', '매출견적'],
  orders:             ['영업', '수주대장'],
  'quote-history':    ['영업', '견적 이력'],
  'material-request': ['현장', '자재 요청'],
  'doc-request':      ['현장', '자료 요청'],
  'field-search':     ['현장', '현장 검색'],
  drawings:           ['현장', '도면 조회'],
  'work-std':         ['현장', '작업 기준'],
  board:              ['현장', '공정 현황판'],
  'production/qr-demo': ['현장', '공정 현황판'],
  'production/targets': ['현장', '생산관리 대상'],
  'quality/fa-progress': ['품질', '초도품 진행관리'],
  'quality/fai':      ['품질', '초도품 자재 매칭'],
  'quality/cn':       ['품질', '설계변경(CN) 이력'],
  'quality/complaints': ['품질', '고객사 불만 접수'],
  'quality/tech-docs': ['품질', '기술 문서'],
  'quality/drawing-dist': ['품질', '도면 배포이력'],
  'quality/lot':      ['품질', '로트 관리'],
  'cost-saving':      ['분석', '원가절감 실적'],
  sales:              ['분석', '경영 대시보드'],
  'sales/upload':     ['분석', '매출 실적 올리기'],
  cost:               ['분석', '원가분석'],
  'request-load':     ['분석', '자재요청 업무량'],
  'schedule-changes': ['분석', '납품 일정 변경'],
  'weekly/upload':    ['분석', '주간업무보고 올리기'],
  activity:           ['관리자', '활동 이력 · 용량'],
  backup:             ['관리자', '데이터 백업'],
  todo:               ['', '할 일'],
  flow:               ['', '업무 흐름'],
  upload:             ['', '파일 올리기'],
  admin:              ['관리', '관리자 할 일'],
  users:              ['관리', '회원 관리'],
  restore:            ['', '삭제 기록'],
}

export default function Layout({ profile }) {
  const location = useLocation()
  // 사용 기록 — 화면 열기 · 버튼 누르기 횟수만 (v4.188.0 · lib/usage)
  useEffect(() => { startUsage(); startErrorLog(); startDownloadLog() }, [])   // 사용 기록 + 어디서도 잡지 않은 오류 기록 (v4.196.0)
  useEffect(() => { trackPage(location.pathname) }, [location.pathname])
  const [sidebarOpen, setSidebarOpen] = useState(false)
  // PC 에서 메뉴 접기 (노트북에서 표를 넓게) — 접으면 모바일처럼 ☰ 로 열고 닫는다 (v4.63.0)
  const [collapsed, setCollapsed] = useState(getSidebarCollapsed)
  const toggleCollapsed = (v) => { setCollapsed(v); setSidebarCollapsed(v); setSidebarOpen(false) }
  const [settingsOpen, setSettingsOpen] = useState(false)
  const segments = location.pathname.split('/').filter(Boolean)
  let section = '', title = '전체 현황'

  const fullPath = segments.join('/')
  if (PATH_LABELS[fullPath]) {
    [section, title] = PATH_LABELS[fullPath]
  } else if (segments[0] === 'customer' && segments[1]) {
    section = CUSTOMER_NAMES[segments[1]] || segments[1]
    title = PAGE_LABELS[segments[2] || '']?.[1] || segments[2] || ''
  } else if (segments[0] === 'production' && segments[1]) {
    // /production/AX 등 고객사별 생산관리 — 공정 현황판(/production)과 다른 화면
    section = '현장'; title = '생산 관리'
  } else if (segments[0] === 'master' && segments[1]) {
    const info = PAGE_LABELS[segments[1]]
    section = info?.[0] || ''; title = info?.[1] || segments[1]
  } else if (segments[0]) {
    const info = PAGE_LABELS[segments[0]]
    section = info?.[0] || ''; title = info?.[1] || segments[0]
  }

  // 휴대폰 — 머리 줄을 보라로 칠하고 브라우저 위 상태줄 색도 같이 맞춘다 (v4.95.0 · A안)
  useEffect(() => {
    if (typeof window === 'undefined' || window.innerWidth >= 640) return
    let m = document.querySelector('meta[name="theme-color"]')
    if (!m) { m = document.createElement('meta'); m.setAttribute('name', 'theme-color'); document.head.appendChild(m) }
    m.setAttribute('content', '#5f52e9')
  }, [])

  // 이 기기만 로그아웃 — 기본값(모든 기기)이면 폰 · 다른 PC · 이카운트 중계 로그인까지 끊긴다 (v4.255.1)
  async function handleLogout() {
    await Promise.race([pushLogout(profile?.id), new Promise(r => setTimeout(r, 1500))])   // 이 기기를 내 휴대폰 알림 목록에서 뺀다 (v4.272.0)
    // 이 브라우저에 기억한 목록(수주대장 등)을 먼저 지운다 — 로그아웃이 실패해도 남지 않게 (v4.284.0)
    await Promise.race([cacheClear(), new Promise(r => setTimeout(r, 1000))])
    resetFlowCounts()   // 메뉴 숫자 직전 값도 비운다 (v4.285.0)
    const { error } = await supabase.auth.signOut({ scope: 'local' })
    if (error) toastError('로그아웃하지 못했습니다 — 인터넷을 확인하고 다시 눌러 주세요')
  }

  // 인쇄할 때는 사이드바·상단바가 종이에 나오지 않게 한다.
  // 화면마다 따로 처리하면 빠뜨리기 쉬워 여기서 한 번에 막는다.

  return (
    <div data-app-shell className="flex h-screen overflow-hidden bg-white">
      {/* 모바일 오버레이 */}
      {sidebarOpen && (
        <div className={`fixed inset-0 z-40 bg-black/50 ${collapsed ? '' : 'lg:hidden'}`}
          onClick={() => setSidebarOpen(false)} />
      )}

      {/* 사이드바 - 모바일 · 메뉴 접기: fixed overlay, 데스크탑: static */}
      <div data-sidebar-wrap className={`no-print 
        fixed inset-y-0 left-0 z-50 transform transition-transform duration-300 ease-in-out
        ${collapsed ? '' : 'lg:relative lg:transform-none lg:z-auto'}
        ${sidebarOpen ? 'translate-x-0' : collapsed ? '-translate-x-full' : '-translate-x-full lg:translate-x-0'}
      `}>
        <Sidebar onNavigate={() => setSidebarOpen(false)} profile={profile}
          collapsed={collapsed} onCollapse={() => toggleCollapsed(!collapsed)} />
      </div>

      <div data-app-shell className="flex-1 flex flex-col overflow-hidden min-w-0">
        {/* 헤더 */}
        <header data-app-header className="border-b border-transparent sm:border-slate-200 px-4 flex items-center gap-3 flex-shrink-0 bg-[#5f52e9] sm:bg-white" style={{height:'52px'}}>
          {/* 햄버거 버튼 - 모바일만 */}
          <button data-menu-open onClick={() => setSidebarOpen(true)} title="메뉴 열기"
            className={`${collapsed ? '' : 'lg:hidden'} p-1.5 rounded-lg text-white/90 sm:text-slate-500 hover:bg-white/10 sm:hover:bg-slate-100 flex-shrink-0`}>
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16"/>
            </svg>
          </button>
          <div className="min-w-0">
            {section && <p className="text-[11px] sm:text-xs text-white/70 sm:text-slate-400 font-medium truncate">{section}</p>}
            <h1 className="text-[15px] sm:text-sm font-bold text-white sm:text-slate-900 leading-tight tracking-tight truncate">{title}</h1>
          </div>
          <div className="flex-1" />
          <button onClick={() => window.dispatchEvent(new Event('open-command-palette'))}
            className="hidden sm:flex items-center gap-1.5 text-xs text-slate-400 hover:text-slate-600 px-2.5 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 transition-colors flex-shrink-0 mr-1" title="빠른 실행 (Ctrl+D 또는 Ctrl+K)">
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"/></svg>
            <span className="font-mono">Ctrl D</span>
          </button>
          <PageHelp pathname={location.pathname} />
          <button onClick={() => setSettingsOpen(true)}
            className="text-white/80 sm:text-slate-400 hover:text-slate-600 p-1.5 rounded hover:bg-slate-100 transition-colors flex-shrink-0" title="설정">
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z"/><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"/></svg>
          </button>
          {profile?.role === 'viewer' && (
            <span className="text-[11px] font-bold text-amber-700 bg-amber-50 border border-amber-200 px-2 py-1 rounded flex-shrink-0" title="열람 전용 계정 — 데이터 수정 불가">🔒 열람 전용</span>
          )}
          <button onClick={handleLogout}
            className="text-xs text-white/75 sm:text-slate-400 hover:text-slate-600 px-2 py-1 rounded hover:bg-slate-100 transition-colors flex-shrink-0">
            로그아웃
          </button>
        </header>
        {/* 백업 안내는 관리자 PC 에서만 띄운다.
            백업 이력을 localStorage 에 남기므로 폰에서는 PC 에서 받은 기록을
            알 수 없어 늘 경고가 뜬다. 백업은 PC 에서 하는 작업이기도 하다. */}
        {profile?.role === 'admin' && typeof window !== 'undefined' && window.innerWidth >= 1024 && (() => {
          let backupMsg = null
          try {
            const last = localStorage.getItem('pm_last_backup')
            const days = last ? Math.floor((Date.now() - new Date(last)) / 86400000) : null
            // 서버 · NAS 가 매일 자동 백업하므로 직접 받기는 월 1회만 알림 (v4.312.1 — 예전 주 1회)
            if (days === null) backupMsg = '아직 직접 받은 데이터 백업이 없습니다'
            else if (days >= 30) backupMsg = `마지막으로 직접 받은 백업이 ${days}일 전입니다`
          } catch {}
          const holiMsg = holidayCoverageWarning()
          if (!backupMsg && !holiMsg) return null
          return (
            <div className="no-print px-4 pt-3 space-y-1.5">
              {backupMsg && (
                <Link to="/backup" className="block rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] font-semibold text-amber-700 hover:bg-amber-100">
                  🗄 {backupMsg} — 클릭해서 백업 받기 (자동 백업은 매일 · 직접 받기는 월 1회 권장)
                </Link>
              )}
              {holiMsg && (
                <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] font-semibold text-rose-600">📅 {holiMsg}</div>
              )}
            </div>
          )
        })()}
        <MoveNotice />
        {profile && !isFieldOnly(profile) && <MenuNotice />}
        <NetBanner />
        <main className="pm-main flex-1 overflow-y-auto p-4 lg:p-5">
          <Suspense fallback={<div className="flex items-center justify-center py-20 text-sm text-slate-400">불러오는 중…</div>}>
            <MenuTabs />
            {/* 화면 하나가 죽어도 메뉴는 살아 있게 — 다른 메뉴로 가면 다시 정상 (v4.196.0) */}
            <ErrorBoundary key={location.pathname} page={location.pathname}>
              <CrashProbe />
              <Outlet />
            </ErrorBoundary>
          </Suspense>
        </main>
        {settingsOpen && <SettingsModal profile={profile} onClose={() => setSettingsOpen(false)} />}
      </div>
      <CommandPalette />
      <KakaoLinkPrompt profile={profile} />
      <PushPrompt profile={profile} />
    </div>
  )
}
