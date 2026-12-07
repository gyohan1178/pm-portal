// 카카오 로그인 연결 안내 창 (v4.255.0) — 포털을 열 때 아직 연결 안 한 사람에게 한 번 (「오늘은 나중에」 누르면 그날은 안 뜸)
//   현장 계정(현장 전용 · 「현장 …」 공용 이름)은 빼고. 확인이 안 되면(인터넷 등) 조용히 안 띄운다 — 업무를 막지 않는다
// v4.307.0 (서울 이전 12/10) — 스위치(pm_settings kakao_required)가 켜지면
//   ① 연결 필수: 「오늘은 나중에」 없이 연결해야 넘어간다 (내 계정이 아니면 로그아웃)
//   ② 연결한 뒤 한 번: 부서 · 이름 확인 — 맞으면 끝, 틀리면 고칠 이름 · 부서를 관리자에게 보낸다
//      (이름 · 부서는 본인이 못 바꾼다 — pm_profiles_guard. 관리자가 회원 관리에서 반영)
//   카카오 로그인이 꺼져 있거나 확인 표(pm_profile_check)가 없으면 막지 않는다
import { useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { fetchProviders, fetchIdentities, startOauthLink, kakaoTarget } from '../lib/oauth'
import { fetchKakaoRequired, fetchMyProfileCheck, saveProfileCheck } from '../lib/kakaoRequired'
import { DEPTS } from '../hooks/useProfile'
import { todayISO } from '../lib/utils'
import { supabase } from '../lib/supabase'
import { toastError, toastSuccess } from '../lib/toast'

const skipKey = (id) => `pm_kakao_later_${id}`
const skipped = (id) => { try { return localStorage.getItem(skipKey(id)) === todayISO() } catch { return false } }
// 부서 · 이름 확인을 끝낸 사람 — 이 PC 에서는 다음부터 서버에 안 묻는다
const checkKey = (id) => `pm_profile_checked_${id}`
const checkedLocal = (id) => { try { return localStorage.getItem(checkKey(id)) === '1' } catch { return false } }
const markCheckedLocal = (id) => { try { localStorage.setItem(checkKey(id), '1') } catch { /* */ } }
// 창 밖으로 Tab 이 나가지 않게 — 뒤 화면 칸에 입력 · 스캐너가 들어가지 않게
const trapTab = (e) => {
  if (e.key !== 'Tab') return
  const box = e.currentTarget
  const f = [...box.querySelectorAll('button:not([disabled]),input,select,[tabindex="-1"]')]
  if (!f.length) return
  const i = f.indexOf(document.activeElement)
  const n = e.shiftKey ? (i <= 0 ? f.length - 1 : i - 1) : (i < 0 || i >= f.length - 1 ? 0 : i + 1)
  e.preventDefault(); f[n].focus()
}

export default function KakaoLinkPrompt({ profile }) {
  const qc = useQueryClient()
  const [step, setStep] = useState(null)   // null | 'link' | 'check'
  const [required, setRequired] = useState(false)
  const [busy, setBusy] = useState(false)
  const laterRef = useRef(null)
  const headRef = useRef(null)
  const id = profile?.id
  const target = kakaoTarget(profile)

  useEffect(() => {
    setStep(null)
    if (!id || !target) return
    let alive = true
    // v4.288.0 첫 화면 요청과 겹치지 않게 — 1초 뒤 로그인 정보부터 본다 (요청 없음)
    //   연결했고 확인도 끝난 사람 → 여기서 끝 (서버에 안 묻는다)
    //   연결한 사람은 4초째에 스위치를 묻는다 (켜졌으면 부서 · 이름 확인)
    //   연결 안 한 사람은 1초째에 스위치를 묻고 — 켜졌으면 바로 막고, 꺼져 있으면 예전처럼 4초째에 안내
    const wait = (ms) => new Promise((r) => setTimeout(r, ms))
    let t
    const run = async () => {
      try {
        const { data } = await supabase.auth.getSession()
        let linked = (data?.session?.user?.identities || []).some((x) => x.provider === 'kakao')
        if (linked && checkedLocal(id)) return
        if (linked) { await wait(3000); if (!alive) return }   // 연결한 사람은 급하지 않다 — 첫 화면이 다 뜬 뒤에
        let req = false
        try { req = await qc.fetchQuery({ queryKey: ['kakaoRequired'], queryFn: fetchKakaoRequired, staleTime: 2 * 60 * 1000 }) } catch { /* 못 읽으면 꺼짐 (캐시 안 함) */ }
        if (!alive) return
        setRequired(req)
        if (!req && (linked || skipped(id))) return
        if (!linked) {
          if (!req) { await wait(3000); if (!alive) return }
          const on = await fetchProviders()
          if (!alive || !on.some((p) => p.id === 'kakao')) return
          linked = (await fetchIdentities()).some((x) => x.provider === 'kakao')
          if (!alive) return
          if (!linked) { setStep('link'); return }
          if (!req) return
        }
        const chk = await fetchMyProfileCheck(id)
        if (!alive) return
        if (chk.ready && chk.row) markCheckedLocal(id)
        else if (chk.ready) setStep('check')
      } catch { /* 확인 못 하면 안 띄움 */ }
    }
    t = setTimeout(run, 1000)
    return () => { alive = false; clearTimeout(t) }
  }, [id, target, qc])

  useEffect(() => {   // 카카오 화면에서 뒤로 가기로 돌아오면 버튼 풀기
    const back = (e) => { if (e.persisted) setBusy(false) }
    window.addEventListener('pageshow', back)
    return () => window.removeEventListener('pageshow', back)
  }, [])

  // 뜰 때 포커스 — 입력 중이던 글자 · 스캐너가 가려진 칸에 들어가지 않게
  //   꺼짐: 「오늘은 나중에」 / 필수: 제목 (Enter · 스캐너가 로그아웃을 누르지 않게)
  const open = !!step && target
  useEffect(() => { if (open && step === 'link') (required ? headRef : laterRef).current?.focus() }, [open, step, required])

  if (!open) return null
  if (step === 'check') return <ProfileCheck profile={profile} onClose={() => setStep(null)}
    onDone={() => { markCheckedLocal(id); setStep(null); qc.invalidateQueries({ queryKey: ['profileChecks'] }) }} />

  const later = () => { try { localStorage.setItem(skipKey(id), todayISO()) } catch { /* 이번만 닫힘 */ } setStep(null) }
  const logout = async () => { try { await supabase.auth.signOut({ scope: 'local' }) } catch { /* */ } window.location.replace(`${import.meta.env.BASE_URL || '/'}login`) }
  const go = async () => {
    setBusy(true)
    setTimeout(() => setBusy(false), 8000)   // 이동이 멈춰도 버튼이 잠긴 채 남지 않게
    try {
      // 다른 창 · 폰에서 이미 연결했으면 그냥 닫는다 (필수면 이어서 부서 · 이름 확인)
      if ((await fetchIdentities()).some((x) => x.provider === 'kakao')) {
        toastSuccess('이미 카카오가 연결돼 있습니다')
        if (required) { const chk = await fetchMyProfileCheck(id); if (chk.ready && chk.row) markCheckedLocal(id); setStep(chk.ready && !chk.row ? 'check' : null) } else setStep(null)
        setBusy(false); return
      }
      await startOauthLink('kakao')
    } catch (e) { toastError(e.message); setBusy(false) }
  }

  return (
    <div className="no-print fixed inset-0 z-[70] flex items-center justify-center p-4" data-kakao-prompt data-kakao-required={required ? '1' : '0'}>
      <div className="absolute inset-0 bg-black/40" />
      <div role="dialog" aria-modal="true" aria-labelledby="kakao-prompt-t" onKeyDown={trapTab} className="relative bg-white rounded-2xl shadow-xl w-full max-w-sm p-5 space-y-4 max-h-[92vh] overflow-y-auto">
        <h2 id="kakao-prompt-t" ref={headRef} tabIndex={-1} className="outline-none text-base font-bold text-slate-900">카카오 로그인을 연결해 주세요</h2>
        <p className="text-sm text-slate-600 leading-relaxed break-keep">
          {required
            ? <>이제 JS 포털은 <b>카카오로 로그인</b>합니다. <b>연결해야 계속 쓸 수 있고</b>, 한 번만 하면 됩니다. 지금까지 입력한 자료와 권한은 그대로입니다.</>
            : <>앞으로 JS 포털은 <b>카카오로 로그인</b>합니다. 한 번만 연결하면 되고, <b>지금까지 입력한 자료와 권한은 그대로</b>입니다.</>}
        </p>
        <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2.5 text-xs text-amber-800 leading-relaxed break-keep">
          지금 계정은 <b data-kakao-prompt-name>{profile.name || profile.email}</b> 님입니다.<br />
          <b>본인이 맞을 때만</b>, <b>본인 카카오</b>로 연결하세요. 같이 쓰는 PC 라면 카카오 화면에서 계정을 꼭 확인해 주세요.
        </div>
        <div className="space-y-2">
          <button type="button" data-kakao-prompt-go disabled={busy} onClick={go}
            className="w-full h-11 rounded-lg bg-[#FEE500] text-[#191919] text-sm font-bold hover:brightness-95 disabled:opacity-50">{busy ? '여는 중…' : '카카오 연결하기'}</button>
          {required ? (
            <button type="button" data-kakao-prompt-logout onClick={logout}
              className="w-full h-10 rounded-lg border border-slate-200 text-sm font-semibold text-slate-500 hover:bg-slate-50">내 계정이 아니면 — 로그아웃</button>
          ) : (
            <button type="button" data-kakao-prompt-later ref={laterRef} onClick={later}
              className="w-full h-10 rounded-lg border border-slate-200 text-sm font-semibold text-slate-500 hover:bg-slate-50 disabled:opacity-40">오늘은 나중에</button>
          )}
        </div>
      </div>
    </div>
  )
}

// 부서 · 이름 확인 — 카카오 연결 뒤 한 번 (필수 스위치가 켜졌을 때만)
function ProfileCheck({ profile, onDone, onClose }) {
  const [wrong, setWrong] = useState(false)
  const [name, setName] = useState(profile.name || '')
  const [dept, setDept] = useState(profile.dept || '')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)   // 저장이 안 되면 「다음에 하기」로 빠져나갈 수 있게
  const headRef = useRef(null)
  useEffect(() => { headRef.current?.focus() }, [])   // 제목에 — Enter · 스캐너가 「맞습니다」를 누르지 않게
  const depts = profile.dept && !DEPTS.includes(profile.dept) ? [profile.dept, ...DEPTS] : DEPTS

  const save = async (ok) => {
    const nameCh = name.trim() !== (profile.name || '')
    const deptCh = (dept || '') !== (profile.dept || '')
    if (!ok && nameCh && !name.trim()) { toastError('이름을 적어 주세요'); return }
    if (!ok && !nameCh && !deptCh) { toastError('바뀐 것이 없습니다 — 맞으면 「맞습니다」를 눌러 주세요'); return }
    setBusy(true)
    try {
      // 바꾸려는 것만 보낸다 (그대로인 칸은 null) · 부서를 없음으로 = ''
      await saveProfileCheck(profile.id, { ok, wantName: nameCh ? name.trim() : null, wantDept: deptCh ? (dept || '') : null })
      toastSuccess(ok ? '확인했습니다' : '관리자에게 보냈습니다 — 반영되면 화면에 바뀐 이름 · 부서가 보입니다')
      onDone()
    } catch (e) { toastError('저장하지 못했습니다 — ' + e.message); setBusy(false); setFailed(true) }
  }

  return (
    <div className="no-print fixed inset-0 z-[70] flex items-center justify-center p-4" data-profile-check>
      <div className="absolute inset-0 bg-black/40" />
      <div role="dialog" aria-modal="true" aria-labelledby="profile-check-t" onKeyDown={trapTab} className="relative bg-white rounded-2xl shadow-xl w-full max-w-sm p-5 space-y-4 max-h-[92vh] overflow-y-auto">
        <h2 id="profile-check-t" ref={headRef} tabIndex={-1} className="outline-none text-base font-bold text-slate-900">이름 · 부서가 맞나요?</h2>
        <p className="text-sm text-slate-600 leading-relaxed break-keep">카카오 연결이 끝났습니다. 마지막으로 포털에 적힌 내 정보를 확인해 주세요. 부서는 업무 흐름 · 알림 · 할 일 담당에 쓰입니다.</p>
        <dl className="rounded-lg border border-slate-200 divide-y divide-slate-100 text-sm">
          <div className="flex px-3 py-2"><dt className="w-14 text-slate-400 shrink-0">이름</dt><dd className="font-bold text-slate-900" data-check-name>{profile.name || '(없음)'}</dd></div>
          <div className="flex px-3 py-2"><dt className="w-14 text-slate-400 shrink-0">부서</dt><dd className="font-bold text-slate-900" data-check-dept>{profile.dept || '(없음)'}</dd></div>
        </dl>
        {!wrong ? (
          <div className="space-y-2">
            <button type="button" data-check-ok disabled={busy} onClick={() => save(true)}
              className="w-full h-11 rounded-lg bg-violet-600 text-white text-sm font-bold hover:bg-violet-700 disabled:opacity-50">맞습니다</button>
            <button type="button" data-check-wrong disabled={busy} onClick={() => setWrong(true)}
              className="w-full h-10 rounded-lg border border-slate-200 text-sm font-semibold text-slate-600 hover:bg-slate-50">틀려요 — 고쳐 주세요</button>
          </div>
        ) : (
          <div className="space-y-3">
            <label className="block text-xs font-semibold text-slate-600">맞는 이름
              <input data-check-want-name value={name} onChange={(e) => setName(e.target.value)} maxLength={30}
                className="mt-1 w-full h-10 px-3 border border-slate-300 rounded-lg text-sm" />
            </label>
            <label className="block text-xs font-semibold text-slate-600">맞는 부서
              <select data-check-want-dept value={dept} onChange={(e) => setDept(e.target.value)}
                className="mt-1 w-full h-10 px-2 border border-slate-300 rounded-lg text-sm bg-white">
                <option value="">(없음)</option>
                {depts.map((d) => <option key={d} value={d}>{d}</option>)}
              </select>
            </label>
            <p className="text-[11px] text-slate-400 break-keep">이름 · 부서는 관리자가 바꿉니다. 보내면 관리자 「회원 관리」에 정정 요청으로 올라갑니다.</p>
            <div className="flex gap-2">
              <button type="button" data-check-back disabled={busy} onClick={() => setWrong(false)}
                className="flex-1 h-10 rounded-lg border border-slate-200 text-sm font-semibold text-slate-500 hover:bg-slate-50">뒤로</button>
              <button type="button" data-check-send disabled={busy} onClick={() => save(false)}
                className="flex-[2] h-10 rounded-lg bg-violet-600 text-white text-sm font-bold hover:bg-violet-700 disabled:opacity-50">관리자에게 보내기</button>
            </div>
          </div>
        )}
        {failed && (
          <button type="button" data-check-later onClick={onClose}
            className="w-full text-xs text-slate-400 underline underline-offset-2 hover:text-slate-600">다음에 하기 — 다음 접속 때 다시 묻습니다</button>
        )}
      </div>
    </div>
  )
}
