// Edwards 생산관리 — 현장작업일 · 납기 「변경됨」 · 권한 (v4.296.0 · 황주현 12/3 요청서 3번 · 6번)
//
//   현장작업일 = 고객사 방문 로컬작업. 호기 단위 시작일 · 종료일 — 표 pm_ed_site_work (열쇠 = edHogiKey)
//     SQL(Edwards현장작업일_반영_261204.sql) 전이면 setup:false → 칸만 「SQL 전」, 화면은 그대로
//     이력(이전값 · 새값 · 일시 · 누가)은 DB 트리거가 남긴다
//   변경됨 = 수주대장 납기가 바뀌어 생산관리에 반영된 줄 (production.changes 「납기변경」 · 3일 동안)
//   권한 (요청서 6번) — 납기: 아무도 못 고침 / 현장(제조팀) · 그 밖: 조회 · 출력만 /
//     영업: 현장작업일만 / 구매자재: 납기 외 전부 / 관리자: 전부(납기 빼고)
import { edHogiKey } from './edOrderSync'
import { canEdit, isPurchasing } from '../hooks/useProfile'

const s = (v) => (v == null ? '' : String(v).trim())
const ymd = (v) => (v ? String(v).slice(0, 10) : null)

// ── 권한 ──
export const isAdmin = (me) => me?.role === 'admin' && me?.status !== 'rejected'
// 생산관리 Edwards 칸(상태 · 불출 · 품질 · 미불출 · 비고 · 일괄 · 불러오기 · 호기 추가)을 고치나
export const canEdProd = (me) => !!me && (isAdmin(me) || isPurchasing(me))
// 현장작업일을 고치나 — DB(pm_ed_site_can_edit)와 같은 기준
export const canEdSite = (me) => !!me && (isAdmin(me) || (canEdit(me) && me.role === 'editor' && ['영업', '구매자재'].includes(String(me.dept || '').trim())))
// 화면에 보일 권한 이름
export function edRoleText(me) {
  if (!me) return ''
  if (isAdmin(me)) return '관리자 — 납기 외 모두 고칠 수 있음'
  if (isPurchasing(me)) return canEdSite(me) ? '구매자재 — 납기 외 모두 고칠 수 있음' : '구매자재 — 납기 · 현장작업일 외 고칠 수 있음 (현장작업일은 편집 계정만)'
  if (canEdSite(me)) return '영업 — 현장작업일만 고칠 수 있음'
  return '조회 · 출력만 (현장작업일은 영업 · 상태 등은 구매자재가 고칩니다)'
}

// ── 현장작업일 ──
export async function fetchSiteWork(supabase) {
  const { data, error } = await supabase.from('pm_ed_site_work').select('hkey,pn,hogi,start_date,end_date,hist,updated_by,updated_at')
  if (error) {
    // 표가 없음(SQL 전) — 42P01 · PGRST205. 그 밖의 오류는 알린다
    if (error.code === '42P01' || error.code === 'PGRST205') return { setup: false, map: new Map() }
    throw error
  }
  return { setup: true, map: new Map((data || []).map((x) => [x.hkey, x])) }
}
export const siteKey = (pn, hogi) => edHogiKey(pn, hogi)
// 저장 — 날짜를 비우면 null (줄은 남겨 이력을 지킨다)
export async function saveSiteWork(supabase, { pn, hogi, start, end }) {
  const hkey = siteKey(pn, hogi)
  if (!hkey || hkey.startsWith('|')) throw new Error('프로젝트 이름이 없어 현장작업일을 저장할 수 없습니다')
  let a = ymd(start) || null, b = ymd(end) || null
  if (a && b && b < a) [a, b] = [b, a]          // 거꾸로 넣으면 바로잡음 (경고는 띄우지 않음 — 요청서 3번)
  const { error } = await supabase.from('pm_ed_site_work')
    .upsert({ hkey, pn: s(pn) || null, hogi: s(hogi) || null, start_date: a, end_date: b }, { onConflict: 'hkey' })
  if (error) {
    if (error.code === '42501' || /row-level security/i.test(error.message || '')) throw new Error('현장작업일은 영업 · 구매자재 · 관리자만 고칠 수 있습니다')
    throw error
  }
  return { start: a, end: b }
}
// 「12/10~12/12」 · 「12/10~」 · 「~12/12」
export function siteText(w) {
  const md = (d) => (d ? `${+d.slice(5, 7)}/${+d.slice(8, 10)}` : '')
  const a = ymd(w?.start_date), b = ymd(w?.end_date)
  if (!a && !b) return ''
  if (a && b) return a === b ? md(a) : `${md(a)}~${md(b)}`
  return a ? `${md(a)}~` : `~${md(b)}`
}

// ── 납기 변경됨 (3일) ──
export const CHANGED_DAYS = 3
// 줄의 납기 변경 이력 (수주대장 · PO 연동) — 오래된 것부터
export function dueHistory(r) {
  return (Array.isArray(r?.changes) ? r.changes : [])
    .filter((c) => c && c.type === '납기변경')
    .map((c) => ({ from: ymd(c.from), to: ymd(c.to), at: c.at || null, src: c.src || '', by: c.by || '', msg: c.msg || '' }))
}
// 최근 3일 안의 마지막 납기 변경 — 없으면 null
export function recentDueChange(r, now = Date.now()) {
  const h = dueHistory(r).filter((c) => c.at && !isNaN(new Date(c.at)))
  const last = h[h.length - 1]
  if (!last) return null
  return now - new Date(last.at).getTime() <= CHANGED_DAYS * 86400000 ? last : null
}
export function dueHistText(list) {
  const t = (at) => (at ? new Date(at).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '-')
  return list.map((c) => `${c.from || '-'} → ${c.to || '-'} · ${t(c.at)}${c.src ? ` · ${c.src}` : ''}${c.by ? ` · ${c.by}` : ''}`).join('\n')
}
