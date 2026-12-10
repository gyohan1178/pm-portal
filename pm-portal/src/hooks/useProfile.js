import { aiTeamOk } from '../lib/aiProposals'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'

// ── 부서별 기본 메뉴 권한 (v4.310.0) ──
//   pm_settings 'dept_menu_scope' = { 부서: [섹션 키 …] } · 회원 관리 「부서별 기본 권한」에서 관리자가 정한다
//   계정 menu_scope 에 '@dept' 가 있으면 「부서 기본 + 이 사람에게 더 준 것」, 없으면 예전 그대로(직접 지정 · 전체)
//   'p:/주소' = 그 화면 하나만 더 열어 줌 (분류 권한 밖이어도)
export const DEPT_SCOPE_KEY = 'dept_menu_scope'
let DEPT_SCOPE = null
export const getDeptScope = () => DEPT_SCOPE
export const setDeptScope = (v) => { DEPT_SCOPE = v && typeof v === 'object' && !Array.isArray(v) ? v : null }
//   strict = 못 받으면 오류로 (첫 로그인 프로필 조회 — 오류면 15초마다 다시 받는다. 조용히 넘기면 부서 기본 계정이 새로고침 전까지 막힌다)
export async function loadDeptScope(strict = false) {
  try {
    const { data, error } = await supabase.from('pm_settings').select('value').eq('key', DEPT_SCOPE_KEY).maybeSingle()
    if (error) throw error
    setDeptScope(data?.value || null)
  } catch (e) { if (strict) throw e /* 아니면 받아 둔 값 그대로 — 넓게 열지 않는다 */ }
  return DEPT_SCOPE
}
// 'p:/주소' · 고객사 화면은 'p:/customer/*/purchase' 처럼 고객사 자리를 * 로 (어느 고객사든 그 화면)
export const extraPaths = (profile) => (Array.isArray(profile?.menu_scope) ? profile.menu_scope : [])
  .filter((k) => typeof k === 'string' && k.startsWith('p:/')).map((k) => k.slice(2).replace(/\/+$/, ''))
// 따로 연 화면과 주소가 정확히 같은가 (앞부분만 같은 하위 화면은 열지 않는다)
export function matchExtra(x, pathname) {
  const p = String(pathname || '').replace(/\/+$/, '')
  if (!x.includes('*')) return p === x
  return new RegExp('^' + x.split('*').map((t) => t.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]+') + '$').test(p)
}
export const followsDept = (profile) => Array.isArray(profile?.menu_scope) && profile.menu_scope.includes('@dept')

// 현재 로그인 사용자의 프로필(role, status) 조회
export function useProfile(session) {
  return useQuery({
    queryKey: ['profile', session?.user?.id],
    enabled: !!session?.user?.id,
    // 못 받았으면(인터넷 · 서버 붐빔) 15초마다 저절로 다시 — 「계정 정보를 받지 못했습니다」 화면이 혼자 풀리게 (v4.288.0)
    refetchInterval: (q) => (q.state.status === 'error' && q.state.data === undefined ? 15 * 1000 : false),
    queryFn: async () => {
      const [{ data, error }] = await Promise.all([
        supabase.from('pm_profiles').select('*').eq('id', session.user.id).maybeSingle(),
        loadDeptScope(true),   // 부서별 기본 권한 — 프로필과 같이 받아야 첫 화면 권한 판단이 맞다
      ])
      if (error) throw error
      return data
    },
  })
}

// 권한 헬퍼 — 관리자 / 편집 / 조회 3단계
export const ROLE_LABEL = {
  admin: '관리자',
  editor: '편집',
  viewer: '조회',
  field_edit: '현장(수정)',
  field_view: '현장(열람)',
}
export const STATUS_LABEL = {
  pending: '승인 대기',
  approved: '활성',
  rejected: '거절됨',
}

// 부서 (v4.88.0) — 메뉴 권한과 별개. 「누가 무엇을 맡나」(수주대장 화면 · 알림 · 할 일 담당)에 쓴다.
export const DEPTS = ['영업', '구매자재', '제조', '생산기술', '품질', '기타']

// 구매자재 담당인가 — 부서가 있으면 부서로, 아직 비어 있으면 예전처럼 「구매」 메뉴 권한 + 편집 권한으로
export function isPurchasing(profile) {
  if (!profile) return false
  if (!canEdit(profile)) return false
  if (profile.dept) return profile.dept === '구매자재'
  return canAccessSection(profile, 'buy')
}

// role 우선순위 (높을수록 권한 큼)
export const ROLE_RANK = { viewer: 0, editor: 1, admin: 2 }
export function hasRole(profile, minRole) {
  if (!profile) return false
  return (ROLE_RANK[profile.role] ?? -1) >= (ROLE_RANK[minRole] ?? 99)
}

// 현장 전용 계정인가 (현장 메뉴만 접근)
export function isFieldOnly(profile) {
  return profile?.role === 'field_edit' || profile?.role === 'field_view'
}

// 지금 로그인한 사람 — 이 브라우저에 있는 로그인 정보에서 바로 꺼낸다 (v4.115.1 속도 점검)
//   auth.getUser() 는 부를 때마다 인증 서버에 한 번 다녀온다 (서버가 뭄바이라 왕복 약 0.2초 · 하루 760번).
//   누구인지(id)만 알면 되는 곳은 이걸 쓴다 — 권한 검사는 어차피 DB(RLS)가 서버에서 한다.
//   로그인 정보가 만료됐으면 supabase 가 알아서 새로 받아 온다.
export async function myAuthUser() {
  const { data: { session } } = await supabase.auth.getSession()
  return session?.user || null
}

// 내 프로필 — useMe · useCanEdit · useCanEditStrict · useCanRequest · useMyProfile 이 같은 것을 한 번만 받는다 (v4.115.1)
//   예전엔 키가 셋(me · myRoleLite · myProfile)이라 화면마다 내 프로필을 세 번 따로 받았다
export const myProfileQuery = {
  queryKey: ['myProfile'],
  staleTime: 5 * 60 * 1000,
  queryFn: async () => {
    const user = await myAuthUser()
    if (!user) return null
    const [{ data }] = await Promise.all([
      supabase.from('pm_profiles').select('*').eq('id', user.id).maybeSingle(),
      DEPT_SCOPE ? null : loadDeptScope(),
    ])
    return data
  },
}

// 페이지 어디서든 내 편집권한 확인 (뷰어 가드용) — 로딩 중엔 true(RLS가 최종 방어)
// 지금 로그인한 사람. 할 일 담당자·댓글 작성자에 쓴다.
// 처음 화면(App)이 이미 받은 내 프로필이 있으면 그것으로 시작한다 — 같은 줄을 두 번 받지 않게 (v4.276.0)
function seedFromApp(qc) {
  const hit = qc.getQueriesData({ queryKey: ['profile'] }).find(([, v]) => v && v.id)
  return hit ? { initialData: hit[1], initialDataUpdatedAt: qc.getQueryState(hit[0])?.dataUpdatedAt } : {}
}
export function useMe() {
  const qc = useQueryClient()
  const { data } = useQuery({ ...myProfileQuery, ...seedFromApp(qc) })   // 내 프로필 한 번만 받아 같이 쓴다 (v4.115.1)
  return data || null
}

export function useCanEdit() {
  const { data } = useQuery({
    ...myProfileQuery, ...seedFromApp(useQueryClient()),   // 내 프로필 한 번만 받아 같이 쓴다 (v4.115.1)
  })
  return data ? canEdit(data) : true
}

// 편집 권한 — 불러오기 전에는 false.
//   useCanEdit 는 화면이 깜빡이지 않도록 기본을 true 로 두는데,
//   재고처럼 가려야 하는 정보에는 그 사이 잠깐 노출되는 것이 문제다.
//   모를 때는 숨기는 쪽을 택한다.
export function useCanEditStrict() {
  const { data, isLoading } = useQuery({
    ...myProfileQuery, ...seedFromApp(useQueryClient()),   // 내 프로필 한 번만 받아 같이 쓴다 (v4.115.1)
  })
  if (isLoading || !data) return false
  return canEdit(data)
}

// 자재 요청 등록 권한.
//   요청은 현장 누구나 낼 수 있어야 한다. 조회 계정도 등록만은 가능하게 한다.
//   (처리 — 불출·발주·반려 — 는 편집 권한자만 할 수 있다)
export function useCanRequest() {
  const { data } = useQuery({
    ...myProfileQuery, ...seedFromApp(useQueryClient()),   // 내 프로필 한 번만 받아 같이 쓴다 (v4.115.1)
  })
  if (!data) return true
  // 거절·대기 계정만 막는다. 그 외에는 역할과 무관하게 요청할 수 있다.
  return data.status !== 'rejected' && data.status !== 'pending'
}

// 편집 권한 여부 (editor·admin, 또는 현장수정)
export function canEdit(profile) {
  if (profile?.role === 'field_edit') return true
  if (profile?.role === 'field_view') return false
  return hasRole(profile, 'editor')
}

// ── 상위메뉴(섹션)별 접근 권한 ──
// menu_scope(jsonb 배열)로 사용자별 허용 섹션 지정. 비어있으면 전체 접근(admin/editor/viewer 기본)
export const SECTIONS = [
  // 관제탑은 전사 현황이 보이므로 지정한 인원만 허용한다
  { key: 'home',   label: '🎯 관제탑' },
  // 업무 흐름 (v4.100.0) — 끄면 메뉴 · 첫 화면에서 빠진다. 예전에 저장된 계정(이 칸 기록 없음)은 켜진 것으로 본다
  { key: 'flow',   label: '🧭 업무 흐름' },
  // 부서 업무·주간회의 안건 — 계정마다 허용해 쓴다
  { key: 'todo',   label: '📋 할 일' },
  { key: 'floor',  label: '🏭 현장' },
  { key: 'mat',    label: '📦 자재' },
  { key: 'buy',    label: '🛒 구매' },
  { key: 'sales',  label: '🤝 영업' },
  { key: 'quality', label: '🔬 품질' },
  { key: 'report', label: '📊 분석' },
  { key: 'master', label: '⚙️ 기초자료' },
]

// 이 프로필이 접근 가능한 섹션 목록 (null = 전체)
export function allowedSections(profile) {
  if (!profile) return []
  if (profile.role === 'field_edit' || profile.role === 'field_view') return ['floor'] // 현장 role = 현장만
  const ms = profile.menu_scope
  if (Array.isArray(ms) && ms.length > 0) {
    const own = ms.filter((k) => k !== '@dept' && !(typeof k === 'string' && k.startsWith('p:')))
    if (!ms.includes('@dept')) return own   // 예전 방식 — 직접 지정한 섹션
    // 부서 기본 + 이 사람에게 더 준 섹션 · 업무 흐름 켬/끔은 사람 설정이 있으면 그것
    const base = Array.isArray(DEPT_SCOPE?.[profile.dept]) ? DEPT_SCOPE[profile.dept] : []
    const ownFlow = own.includes('flow') || own.includes('-flow')
    return [...new Set([...base.filter((k) => !(ownFlow && (k === 'flow' || k === '-flow'))), ...own])]
  }
  return null // 지정 없음 = 전체
}
// 업무 흐름을 볼 수 있나 — menu_scope 에 '-flow' 가 있으면 막음. 'flow' 가 있거나 둘 다 없으면(예전 계정) 허용
export function canSeeFlow(profile) {
  if (!profile || isFieldOnly(profile)) return false
  const a = allowedSections(profile)
  return a === null || !a.includes('-flow')
}
export function canAccessSection(profile, key) {
  const a = allowedSections(profile)
  return a === null || a.includes(key)
}

// 경로 → 섹션 매핑 (라우트 가드용)
export function sectionOfPath(pathname) {
  if (pathname === '/' || pathname === '') return 'home'
  if (pathname === '/todo') return 'todo'
  if (pathname === '/production/harness-release') return 'mat'   // 하네스 출도 · 불출 — 자재 메뉴 (v4.147.0, 예전 영업)
  if (pathname.startsWith('/production') || pathname === '/field-search' || pathname === '/board' || pathname === '/drawings' || pathname === '/work-std' || pathname === '/material-request') return 'floor'
  if (pathname === '/inventory' || pathname === '/outbound' || pathname === '/outbound-history' || pathname === '/defects' || pathname === '/issue' || pathname === '/missing' || pathname === '/search' || pathname === '/rack-layout' || pathname === '/cycle-holds' || pathname === '/finder' || pathname === '/upload' || pathname.startsWith('/cell/') || pathname.startsWith('/rack/')) return 'mat'
  // 구매 — 입고·품목 단가 등록(/quote)
  if (pathname === '/inbound' || pathname === '/quote' || pathname === '/price-lookup' || pathname === '/payment-plan') return 'buy'
  // 영업 — 매출견적(+견적이력 내부 탭)
  if (pathname === '/sales-quote' || pathname === '/quote-history' || pathname === '/orders') return 'sales'
  // 분석 — 원가분석이 여기로 이동
  if (pathname.startsWith('/weekly') || pathname === '/ecount' || pathname === '/purchase-dashboard'
      || pathname === '/sales' || pathname === '/cost'
      || pathname === '/what-if' || pathname === '/insights'
      // ⚠ 원가절감 실적·자재요청 업무량은 분석 메뉴에 있는데 빠져 있어 「관제탑」으로 분류됐다.
      //   분석 권한만 있는 계정은 메뉴에 보이는데 누르면 첫 화면으로 튕겼다.
      || pathname === '/cost-saving' || pathname === '/request-load'
      // 납품 일정 변경 — 현장 메뉴에서 분석으로 옮김 (메뉴와 권한을 같이 옮겨야 튕기지 않는다)
      || pathname === '/schedule-changes') return 'report'
  if (pathname.startsWith('/master') || pathname === '/erp' || pathname === '/activity') return 'master'
  // 품질 — 초도품 자재 매칭 · 도면 배포이력 · 로트 관리
  //   ⚠ 로트 관리는 자재(mat)에서 품질(quality)로 옮겼다. 예전 주소 /lot 도 같이 품질로 본다.
  if (pathname.startsWith('/quality') || pathname === '/lot') return 'quality'
  // 고객사 하위 경로: 마지막 세그먼트로 판정
  if (pathname.startsWith('/customer/')) {
    if (pathname.endsWith('/short')) return 'buy'   // 자재 상황판 — 부족 확인 후 발주로 이어지므로 구매
    if (pathname.endsWith('/purchase')) return 'buy'
    if (pathname.endsWith('/cpo') || pathname.endsWith('/forecast')) return 'sales'
    if (pathname.endsWith('/bom') || pathname.endsWith('/reqbom')) return 'master'
  }
  return 'home' // 그 외(설정 등)는 홈 취급 → 전체 허용
}

// 제한 계정의 기본 착지 경로 (접근 불가 페이지 진입 시 여기로)
const SECTION_LANDING = { todo: '/todo', floor: '/field-search', mat: '/search', buy: '/inbound', sales: '/sales', report: '/weekly', master: '/master/items', quality: '/quality/fai' }
export function landingPath(profile) {
  if (profile?.role === 'field_edit' || profile?.role === 'field_view') return '/production'
  // 첫 화면 = 업무 흐름 (v4.122.0 — 관제탑 계정도. 예전엔 관제탑 계정만 관제탑이 첫 화면)
  //   ⚠ 여기서 '/' 를 돌려주면 안 된다 — '/' 는 이 함수로 다시 보내므로 돌고 돈다
  if (canSeeFlow(profile)) return '/flow'
  const a = allowedSections(profile)
  if (a !== null) {
    // 업무 흐름을 막은 계정 — 관제탑(home) 이 허용되면 관제탑, 아니면 허용된 첫 섹션
    if (a.includes('home') && profile?.role !== 'viewer') return '/control-tower'   // 조회 계정은 관제탑을 못 본다
    // 업무 흐름을 막은 계정 (v4.100.0) — 허용된 첫 섹션으로. 아무것도 없으면 자재 요청(누구나 접근)
    const k = a.find((x) => SECTION_LANDING[x])
    return k ? SECTION_LANDING[k] : ((extraPaths(profile)[0] || '').replace('*', 'ax') || '/material-request')   // 분류 없이 화면만 연 계정은 그 화면으로 (v4.310.0)
  }
  return '/control-tower'   // 여기까지 오는 경우는 없다 (전체 접근 계정은 위에서 업무 흐름으로)
}

// 특정 경로 접근 가능? (섹션 제한 계정 대응)
export function canAccessPath(profile, pathname) {
  // 이 사람에게 따로 더 연 화면 (v4.310.0 · 'p:/주소') — 현장 전용 계정은 해당 없음
  //   분류 권한 대신일 뿐 — 조회 계정 · 팀 제한(관제탑 · 할 일 · AI 제안함 · 복구) 규칙은 그대로 먼저 본다
  const extraOK = !isFieldOnly(profile) && extraPaths(profile).some((x) => matchExtra(x, pathname))
  // 자재 요청은 누구나 접근한다 — 현장에서 요청을 내야 하기 때문이다.
  // 처리(불출·발주)는 화면 안에서 편집 권한으로 다시 가린다.
  if (pathname === '/material-request') return true
  // 자료 요청(도면 · BOM → 영업)도 누구나 — 쓰기는 화면 안에서 편집 권한으로 가린다 (v4.98.0)
  if (pathname === '/doc-request') return true

  // 도움말은 누구나 본다.
  //   'home' 으로 분류되어 관제탑 규칙에 걸리면서
  //   현장·조회 계정이 열지 못하던 문제가 있었다.
  if (pathname === '/help') return true

  // 업무 흐름은 현장 전용 계정 말고 모두 본다 — 부서별로 보이는 흐름은 화면 안에서 가린다 (v4.91.0)
  if (pathname === '/flow') return canSeeFlow(profile)   // 메뉴 권한에서 끌 수 있음 (v4.100.0)

  // 도면 배포이력은 여러 부서가 같이 쓴다 — 영업이 새 Rev 도면을 공유하고, 받은 부서가 수령 확인한다 (v4.93.0)
  //   쓰기(공유 · 배포 · 수령 확인)는 화면 안에서 편집 권한으로 다시 가린다
  if (pathname === '/quality/drawing-dist') return !isFieldOnly(profile)

  // BOM 은 영업도 연다 — 견적 접수에 BOM 이 없으면 영업이 고객 BOM 을 올린다 (v4.92.1)
  //   기초자료(기준코드 DB · 협력사 …) 권한까지 줄 필요 없이 BOM 화면만
  if (/^\/customer\/[^/]+\/bom$/.test(pathname)) return extraOK || (!isFieldOnly(profile) && (canAccessSection(profile, 'master') || canAccessSection(profile, 'sales')))

  // 🤖 AI 제안함 — 구매자재팀(+관리자)만 (v4.279.0 · DB 도 같은 규칙)
  if (pathname === '/ai-proposals') return aiTeamOk(profile)

  // 삭제 기록 복구는 관리자만 (v4.312.4 교한 요청 · 예전엔 편집 권한자)
  if (pathname === '/restore') return profile?.role === 'admin'

  const sec = sectionOfPath(pathname)
  // 할 일 — 현장 · 조회 계정은 못 연다 (메뉴에도 없다 · DB 에서도 막는다 · v4.197.0)
  if (sec === 'todo' && (isFieldOnly(profile) || profile?.role === 'viewer')) return false
  if (sec === 'home') {
    // 관제탑은 지정한 사람만 본다.
    // menu_scope 에 'home' 이 있어야 하며, 없으면 landingPath 로 보낸다.
    if (isFieldOnly(profile) || profile?.role === 'viewer') return false
    return canAccessSection(profile, 'home') || extraOK
  }
  return canAccessSection(profile, sec) || extraOK
}

// 세션 없이 현재 사용자 프로필 조회 (profile prop 못 받는 컴포넌트용)
export function useMyProfile() {
  return useQuery({
    ...myProfileQuery, ...seedFromApp(useQueryClient()),
  })
}
