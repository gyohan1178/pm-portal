// 카카오 연결 필수 · 부서 · 이름 확인 (v4.307.0 — 서울 이전 12/10)
//   스위치: pm_settings 의 kakao_required = true 일 때만 켜진다 (없거나 못 읽으면 꺼짐 — 예전처럼 「오늘은 나중에」 안내)
//   확인 기록: pm_profile_check (한 사람 한 줄). 표가 없으면(SQL 전) 확인 창을 건너뛴다 — 업무를 막지 않는다
import { supabase } from './supabase'

export async function fetchKakaoRequired() {
  const { data, error } = await supabase.from('pm_settings').select('value').eq('key', 'kakao_required').maybeSingle()
  if (error) throw error   // 못 읽은 「꺼짐」이 캐시에 남지 않게 — 부르는 쪽에서 꺼짐으로 본다
  const v = data?.value
  return v === true || v === 'true' || v?.on === true
}

// 내 확인 기록 — { ready: 표 있음, row: 내 줄 | null }
export async function fetchMyProfileCheck(userId) {
  const { data, error } = await supabase.from('pm_profile_check').select('user_id,ok,want_name,want_dept,checked_at,done_at').eq('user_id', userId).maybeSingle()
  if (error) return { ready: false, row: null }
  return { ready: true, row: data || null }
}

// wantName · wantDept 는 바꾸려는 것만 (null = 그대로). 부서를 「없음」으로 바꾸면 wantDept = ''
export async function saveProfileCheck(userId, { ok, wantName = null, wantDept = null }) {
  const { error } = await supabase.from('pm_profile_check').upsert({
    user_id: userId, ok, want_name: ok ? null : wantName, want_dept: ok ? null : wantDept,
    checked_at: new Date().toISOString(), done_at: null, done_by: null,
  }, { onConflict: 'user_id' })
  if (error) throw error
}

// 관리자 — 정정 요청 · 확인 현황. 표가 없으면 null (회원 관리 화면에서 그 칸을 안 보인다)
export async function fetchProfileChecks() {
  const { data, error } = await supabase.from('pm_profile_check').select('user_id,ok,want_name,want_dept,checked_at,done_at')
  if (error) {
    if (['42P01', 'PGRST205'].includes(error.code)) return null   // 표 없음(SQL 전)만 — 다른 오류는 알린다
    throw error
  }
  return new Map((data || []).map((r) => [r.user_id, r]))
}

export async function markProfileCheckDone(userId, byId) {
  const { error } = await supabase.from('pm_profile_check').update({ done_at: new Date().toISOString(), done_by: byId || null }).eq('user_id', userId)
  if (error) throw error
}
