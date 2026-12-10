import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider, MutationCache, QueryCache } from '@tanstack/react-query'
import App from './App'
import Toaster from './components/Toaster'
import { toast } from './lib/toast'
import './index.css'
import { initScale } from './lib/viewPrefs'
import { isNetErr, reportNetFail, reportNetOk, queryRetry, queryRetryDelay } from './lib/netStatus'
import ErrorBoundary from './components/ErrorBoundary'
import { markFlowDirty } from './lib/flowSeen'

// 화면 크기 (노트북이면 조금 작게) — 첫 화면부터 맞춘다 (v4.63.0)
initScale()

// 배포 직후 옛 캐시가 새 조각을 못 찾을 때(404) 자동 새로고침 — 사용자는 에러 대신 최신 화면을 봄
//   새로고침한 뒤에는 「방금 누른 것을 다시」 안내를 띄운다 — 버튼(예: 📥 엑셀)이 그냥 새로고침처럼 보이던 것 (v4.311.11)
const NEW_VER_KEY = 'pm_new_version_reload'
window.addEventListener('vite:preloadError', () => {
  try { sessionStorage.setItem(NEW_VER_KEY, '1') } catch { /* 저장소 못 쓰면 안내 없이 */ }
  window.location.reload()
})

const queryClient = new QueryClient({
  // 전역 오류 표면화 — 어떤 화면이든 작업/불러오기 실패가 조용히 묻히지 않게
  mutationCache: new MutationCache({
    // 화면에서 직접 오류를 알리는 작업(onError 있음)은 여기서 또 띄우지 않는다 — 같은 오류가 두 번 뜨던 문제
    onError: (err, _v, _c, mutation) => {
      // 인터넷 끊김 (v4.154.0) — 위 「⚠ 인터넷 불안정」 줄을 켜고, 저장이 안 됐다고 알아듣게
      if (isNetErr(err)) reportNetFail()
      if (mutation?.options?.onError) return
      toast(isNetErr(err) ? '인터넷이 불안정해 저장하지 못했습니다 — 연결을 확인하고 다시 눌러 주세요' : (err?.message || '작업 중 오류가 발생했습니다'), 'error')
    },
    onSuccess: () => reportNetOk(),
  }),
  queryCache: new QueryCache({
    // 인터넷 끊김은 알림 대신 위 줄로 (다시 시도까지 다 실패한 뒤에만 옴) — 화면마다 빨간 알림이 쏟아지지 않게
    onError: (err) => { if (isNetErr(err)) { reportNetFail(); return } toast(err?.message || '데이터 불러오기 오류', 'error') },
    onSuccess: () => reportNetOk(),
  }),
  defaultOptions: {
    queries: {
      staleTime: 1000 * 60 * 5, // 5분
      retry: queryRetry,            // 인터넷 끊김이면 3번까지 (1 · 2 · 4초 뒤) · 서버 오류는 예전처럼 1번 (v4.154.0)
      retryDelay: queryRetryDelay,
      refetchOnWindowFocus: false, // 창/탭 전환마다 재조회 방지 — 전환 즉각화 (mutation·수동갱신으로 신선도 유지)
    },
  },
})

// 저장 뒤 갱신 — invalidateQueries(['키']) 처럼 배열로 부르면 React Query v5 는
//   키를 보지 않고 「열려 있는 쿼리 전부」를 다시 받는다. 화면 사이 갱신 누락을 메워 주고 있어 그대로 두되,
//   업무 자료와 무관한 사이드바 알림 · 로그인 정보는 저장할 때마다 다시 받지 않는다.
//   (알림은 10분마다 · 요청 화면에서 따로 갱신된다)
//   v4.276.0 — 메뉴 숫자(업무 흐름 · 자료 요청 · 가입 신청 · 실사 · 입고 숫자)도 빼고(5분마다 따로 받는다),
//   한 저장에서 연달아 여러 번 부르면 한 번으로 묶는다 (받는 중이면 저장 뒤 값을 받도록 다시 시작 — 기본 동작)
//   (예전엔 저장 한 번에 열린 화면 조회 전부를 3~5번씩 다시 시작했다)
const SKIP_ON_SAVE = new Set(['menuAlerts', 'profile', 'me', 'myRoleLite', 'myProfile', 'customers', 'dbUsage', 'tableSizes',
  'flowCounts', 'docRequests', 'pendingSignups', 'cycle', 'handlerDept', 'requestHandlers', 'pushPeople', 'todoRepeatPlan'])
const origInvalidate = queryClient.invalidateQueries.bind(queryClient)
let broadPending = null
const broadAsked = new Set()   // 이번 묶음에서 이름을 대고 부른 키 — 빼는 목록에 있어도 그 키는 다시 받는다
queryClient.invalidateQueries = (filters, options) => {
  // 메뉴 숫자를 콕 집어 다시 받으라고 한 것 = 방금 저장으로 숫자가 바뀌었다 → 서버에서 바로 다시 계산 (v4.283.0)
  //   (1분마다 받는 것은 서버가 1분마다 계산해 둔 줄을 읽기만 한다)
  const k0 = Array.isArray(filters) ? filters[0] : filters?.queryKey?.[0]
  if (k0 === 'flowCounts') markFlowDirty()
  if (Array.isArray(filters)) {
    if (filters[0] != null) broadAsked.add(filters[0])
    broadPending ||= new Promise((resolve) => setTimeout(() => {
      const asked = new Set(broadAsked)
      broadAsked.clear(); broadPending = null
      resolve(origInvalidate({ predicate: q => !SKIP_ON_SAVE.has(q.queryKey?.[0]) || asked.has(q.queryKey?.[0]) }, options))
    }, 0))
    return broadPending
  }
  return origInvalidate(filters, options)
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter basename={import.meta.env.BASE_URL}>
        <ErrorBoundary full>
          <App />
        </ErrorBoundary>
      </BrowserRouter>
      <Toaster />
    </QueryClientProvider>
  </React.StrictMode>
)

// 새 버전 때문에 새로고침됐으면 알려 준다 (알림 상자가 붙은 뒤에)
try {
  if (sessionStorage.getItem(NEW_VER_KEY)) {
    sessionStorage.removeItem(NEW_VER_KEY)
    setTimeout(() => toast('포털이 새 버전으로 바뀌어 새로고침했습니다 — 방금 누른 것을 한 번 더 눌러 주세요', 'info'), 600)
  }
} catch { /* 저장소 못 쓰는 브라우저 */ }
