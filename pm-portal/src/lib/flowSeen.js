// 업무 흐름 — 「마지막으로 본 숫자」를 기억해서 새로 늘어난 것 · 처리된 것만 알려준다 (v4.97.0)
//   기록은 이 브라우저(PC · 폰 각각)에만 남는다. 처음 쓰는 브라우저는 지금 숫자를 그대로 기준으로 삼는다(알림 없음).
//   키: b:<배지 이름>(단계 · 보조 업무 배지, 같은 이름은 하나) · st:<단계 이름>(그 단계 합계) · i:<넘어온 일> · o:<넘긴 일>
import { supabase } from './supabase'
import { autoDeliverLegacy } from './legacyDeliver'

// 두 계산 결과를 화면이 쓰는 한 묶음으로
//   수주 확인 숫자를 PO 기준 · 급한 것만으로 (v4.198.1 · 수주확인_PO기준_반영_261116.sql)
//   함수가 없으면(SQL 전) 예전 숫자(품목 줄) 그대로
//   v4.199.0 한 단계(one_step) — 회신이 곧 확인이라 「회신 대기」는 없다 (0)
function mergeCounts(data, oc) {
  if (oc && data) return { ...data, ord_unconfirmed: oc.unconf_po, ord_waiting: oc.one_step ? 0 : oc.waiting_po, ord_later: oc.later_po, ord_by_po: true, ord_one_step: !!oc.one_step,
    // v4.200.3 영업이 챙길 것 — 특이사항 줄 · 사유 없는 납기 지남 줄 (수주_업무흐름숫자_반영_261116.sql 뒤)
    ...(oc.odd_lines != null ? { ord_odd: oc.odd_lines, ord_late_noreason: oc.late_noreason } : {}) }
  return data || null
}

// 예전 방식 — 두 함수를 직접 부른다 (메뉴숫자_1분계산 SQL 전 · 그 표를 못 읽을 때)
async function liveCounts() {
  // 두 숫자를 동시에 받는다 (v4.276.0 — 예전엔 하나 끝나고 다음)
  const [{ data, error }, { data: oc, error: e2 }] = await Promise.all([supabase.rpc('pm_flow_counts'), supabase.rpc('pm_order_confirm_summary')])
  if (error) return null
  return mergeCounts(data, e2 ? null : oc)
}

// v4.283.0 — 메뉴 숫자는 pm_menu_counts 한 줄에 담아 두고 모두가 그 줄을 읽는다 (메뉴숫자_1분계산_반영_261203.sql)
//   v4.285.0 — 오래됐는지는 서버 시각으로(pm_menu_counts_get · 요청 한 번) · 붐벼서 잠깐 실패하면 직전 숫자 그대로
//   예전엔 사람마다 · 화면 열 때마다 두 함수를 직접 불러, 6/15~12/3 서버 시간의 약 27% 가 이 계산이었다.
//   줄이 1분 가까이 지났으면 읽은 사람이 다시 계산을 부른다 — 여럿이 불러도 서버에서 한 명만 계산.
//   보는 사람이 없을 때(밤 · 주말)는 계산하지 않는다 (예약 작업을 두면 하루 1,440번 — 예전 실제 하루 약 100번보다 많다)
//   내가 저장한 직후(invalidateQueries 로 flowCounts 를 부른 때)에는 그 자리에서 다시 계산해 바로 맞춘다.
let flowDirty = false
export const markFlowDirty = () => { flowDirty = true }
const REFRESH_S = 50                // 이보다 오래된 줄이면 다시 계산 (화면이 1분마다 읽으므로 사실상 1분)
const GIVEUP_S = 10 * 60            // 다시 계산이 계속 실패해 줄이 이만큼 오래되면 예전처럼 직접 계산
// 계산해 둔 줄을 읽고 있나 — 아니면(SQL 전) 예전처럼 무거운 두 함수를 직접 부르므로 주기도 예전대로(2분 · 5분) 둔다
let cacheOn = false
let noTableAt = 0   // 표가 없다고 나온 때(SQL 전) — 10분 동안은 다시 묻지 않는다 (SQL 을 돌리면 열어 둔 창도 10분 안에 넘어온다)
let getFnAt = -1    // v4.285.0 pm_menu_counts_get 이 없다고 나온 때 — 10분 동안은 예전 길(표 읽기 + 이 PC 시계)
let lastGood = null // 마지막으로 받은 숫자 — 서버가 붐벼 실패하면 이걸 그대로 (무거운 계산으로 넘어가지 않게)
const CALM_S = 5 * 60
let calmUntil = 0   // 다시 계산이 실패한 뒤 5분은 다시 계산을 부르지 않고 표만 읽는다 (실패한 계산을 사람마다 1분마다 되풀이하지 않게)
// 로그아웃 때 비운다 (Layout handleLogout) — 같은 창에서 다른 계정이 들어와도 앞 사람 숫자가 남지 않게
export const resetFlowCounts = () => { lastGood = null; calmUntil = 0; cacheOn = false }

const missingFn = (e) => e?.code === 'PGRST202' || e?.code === '42883'
const missingTable = (e) => e?.code === 'PGRST205' || e?.code === '42P01'
const ageOf = (r) => (r?.computed_at ? (Date.now() - new Date(r.computed_at).getTime()) / 1000 : Infinity)
const readTable = () => supabase.from('pm_menu_counts').select('flow,confirm,computed_at').eq('id', 1).maybeSingle()

// 계산해 둔 줄 하나 받기 — { row, age(초), err }
async function readRow(force, calm) {
  if (calm && !force) {   // 방금 다시 계산이 실패함 — 있는 줄만 (나이 상관없이)
    const { data, error } = await readTable()
    if (error) return { err: error }
    return data?.flow ? { row: data, age: ageOf(data), calm: true } : { err: { message: 'no row' } }
  }
  if (force) {   // 내가 저장한 직후 — 그 자리에서 다시 계산
    //   다른 사람이 막 계산 중이면 서버는 기다리지 않고 그 직전 줄을 준다 — 내 저장이 늦게는 1분 뒤(다음 읽기)에 보일 수 있다
    const { data, error } = await supabase.rpc('pm_menu_counts_refresh', { p_force: true })
    if (!error && data?.flow) return { row: data, age: 0 }
    if (error && !missingFn(error)) return { err: error }
  }
  // 새 길 (메뉴숫자_서버시각_반영_261203.sql) — 서버가 자기 시각으로 오래됐는지 보고, 오래됐으면 다시 계산까지 한 번에
  if (getFnAt < 0 || Date.now() - getFnAt > GIVEUP_S * 1000) {
    const { data, error } = await supabase.rpc('pm_menu_counts_get', { p_max_age_s: REFRESH_S })
    if (!error && data?.flow) { getFnAt = -1; const a = Number(data.age_s); return { row: data, age: Number.isFinite(a) ? a : ageOf(data) } }
    if (!missingFn(error)) return { err: error || { message: 'no row' } }
    getFnAt = Date.now()
  }
  // 예전 길 (v4.283.0) — 표를 읽고 이 PC 시계로 오래됐는지 본다
  const { data, error } = await readTable()
  if (error) return { err: error }
  let row = data || null
  if (!row?.flow || !(ageOf(row) < REFRESH_S)) {
    const r2 = await supabase.rpc('pm_menu_counts_refresh', { p_force: false })
    if (!r2.error && r2.data?.flow) row = r2.data
    else if (!row?.flow) return { err: r2.error || { message: 'no row' } }
  }
  return { row, age: ageOf(row) }
}

async function cachedCounts() {
  if (noTableAt && Date.now() - noTableAt < GIVEUP_S * 1000) return liveCounts()
  const force = flowDirty
  flowDirty = false
  const { row, age, err, calm } = await readRow(force, Date.now() < calmUntil)
  if (err) {
    // 표 없음(SQL 전) · 계산 함수 없음 — 예전처럼 직접 계산
    if (missingTable(err)) { noTableAt = Date.now(); lastGood = null; cacheOn = false; return liveCounts() }
    if (missingFn(err)) { cacheOn = false; return liveCounts() }
    // 그 밖(시간 초과 · 연결 · 서버 붐빔 · 계산 함수 안의 오류)은 무거운 계산으로 넘어가지 않는다 — 붐빌 때 일을 두 배로 만들지 않게
    calmUntil = Date.now() + CALM_S * 1000
    if (lastGood) return lastGood
    const { data } = await readTable()          // 새로 연 창 — 있는 줄이면 나이 상관없이
    if (data?.flow) { cacheOn = true; lastGood = mergeCounts(data.flow, data.confirm); return lastGood }
    return null                                  // 숫자 없이 (화면은 숫자 칸만 비움)
  }
  noTableAt = 0
  // 다시 계산 함수가 없어(예전 길) 줄이 너무 오래됨 — 예전처럼 직접 계산. 방금 실패해 쉬는 중이면 있는 줄 그대로
  if (!(age < GIVEUP_S) && !calm) { cacheOn = false; return liveCounts() }
  cacheOn = true
  lastGood = mergeCounts(row.flow, row.confirm)
  return lastGood
}

// 단계별 건수 — 업무 흐름 화면 · 사이드바가 같은 키로 한 번만 받는다. 함수가 아직 없으면(SQL 전) null
export const flowCountsQuery = {
  queryKey: ['flowCounts'],
  queryFn: async () => {
    await autoDeliverLegacy()   // 이관분 납기 지난 줄 — 하루 한 번 납품 처리한 뒤에 센다 (v4.108.0)
    return cachedCounts()
  },
  // 계산해 둔 줄은 한 줄 읽기라 가볍다 — 서버가 1분마다 새로 계산하므로 화면도 1분마다 (v4.283.0)
  //   SQL 전(직접 계산)이면 예전 그대로 2분 · 5분
  staleTime: () => (cacheOn ? 30 * 1000 : 2 * 60 * 1000),
  refetchInterval: () => (cacheOn ? 60 * 1000 : 5 * 60 * 1000),
}

const KEY = (uid, dept) => `pm.flowSeen.${uid || 'me'}.${dept}`
export const FLOW_SEEN_EVENT = 'pm-flow-seen'

export function readSeen(uid, dept) {
  try { const v = JSON.parse(localStorage.getItem(KEY(uid, dept)) || 'null'); return v && typeof v === 'object' ? v : null } catch { return null }
}
export function writeSeen(uid, dept, map) {
  try { localStorage.setItem(KEY(uid, dept), JSON.stringify(map || {})) } catch { /* 저장 안 되는 브라우저 */ }
  try { window.dispatchEvent(new Event(FLOW_SEEN_EVENT)) } catch { /* noop */ }
}

const num = (v) => (v === null || v === undefined || v === '' || Number.isNaN(Number(v)) ? null : Number(v))

// 흐름(flowOf 결과) → 숫자 사진. 다른 부서가 처리하는 단계(other)는 내 일이 아니므로 뺀다
export function flowSnapshot(f) {
  const m = {}
  if (!f) return m
  for (const s of f.steps || []) {
    if (s.other) continue
    let tot = 0, any = false
    for (const b of s.badges || []) { const n = num(b.n); if (n === null) continue; m['b:' + b.t] = n; tot += n; any = true }
    if (any) m['st:' + s.name] = tot
  }
  for (const s of f.subs || []) for (const b of s.badges || []) { const n = num(b.n); if (n !== null) m['b:' + b.t] = n }
  for (const h of f.inbox || []) { const n = num(h.n); if (n !== null) m['i:' + h.text] = n }
  for (const h of f.outbox || []) { const n = num(h.n); if (n !== null) m['o:' + h.text] = n }
  return m
}

// 기준보다 늘어난 만큼 (기준에 없던 키는 새 기능이므로 0 — 처음 보는 배지로 알림이 쏟아지지 않게)
export function grew(snap, base, key) {
  if (!snap || !base) return 0
  const now = snap[key], was = base[key]
  if (now === undefined || was === undefined) return 0
  return Math.max(0, now - was)
}
export function shrank(snap, base, key) {
  if (!snap || !base) return 0
  const now = snap[key], was = base[key]
  if (now === undefined || was === undefined) return 0
  return Math.max(0, was - now)
}

// 사이드바 · 탭 제목에 띄울 「새로 늘어난 내 일」 합계 — 단계 · 보조 업무 배지만 (넘어온 일은 같은 숫자가 겹치므로 뺀다)
export function freshTotal(snap, base) {
  if (!snap || !base) return 0
  let t = 0
  for (const k of Object.keys(snap)) if (k.startsWith('b:')) t += grew(snap, base, k)
  return t
}

// 탭 제목 앞에 「(3) 」 — 인쇄할 때 제목을 잠깐 바꾸는 화면이 있어 앞부분만 고친다
export function setTitleCount(n) {
  try {
    const bare = String(document.title || '').replace(/^\(\d+\+?\)\s*/, '')
    document.title = n > 0 ? `(${n > 99 ? '99+' : n}) ${bare}` : bare
  } catch { /* noop */ }
}
