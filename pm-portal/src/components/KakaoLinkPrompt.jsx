// 카카오 로그인 연결 안내 창 (v4.255.0) — 포털을 열 때 아직 연결 안 한 사람에게 한 번 (「오늘은 나중에」 누르면 그날은 안 뜸)
//   현장 계정(현장 전용 · 「현장 …」 공용 이름)은 빼고. 확인이 안 되면(인터넷 등) 조용히 안 띄운다 — 업무를 막지 않는다
import { useEffect, useRef, useState } from 'react'
import { fetchProviders, fetchIdentities, startOauthLink, kakaoTarget } from '../lib/oauth'
import { todayISO } from '../lib/utils'
import { supabase } from '../lib/supabase'
import { toastError, toastSuccess } from '../lib/toast'

const skipKey = (id) => `pm_kakao_later_${id}`
const skipped = (id) => { try { return localStorage.getItem(skipKey(id)) === todayISO() } catch { return false } }

export default function KakaoLinkPrompt({ profile }) {
  const [show, setShow] = useState(false)
  const [busy, setBusy] = useState(false)
  const laterRef = useRef(null)
  const id = profile?.id
  const target = kakaoTarget(profile)

  useEffect(() => {
    setShow(false)
    if (!id || !target || skipped(id)) return
    let alive = true
    // v4.288.0 첫 화면 요청과 겹치지 않게 — 이미 연결한 사람은 로그인 정보만 보고 끝(요청 없음) · 아니면 4초 뒤에 확인
    //   예전엔 화면을 열자마자 서버에 두 번(설정 · 내 계정) 물어 첫 화면이 약 0.8초 늦었다
    const t = setTimeout(async () => {
      try {
        const { data } = await supabase.auth.getSession()
        if (!alive || (data?.session?.user?.identities || []).some((x) => x.provider === 'kakao')) return
        const on = await fetchProviders()
        if (!alive || !on.some((p) => p.id === 'kakao')) return
        const ids = await fetchIdentities()
        if (alive && !ids.some((x) => x.provider === 'kakao')) setShow(true)
      } catch { /* 확인 못 하면 안 띄움 */ }
    }, 4000)
    return () => { alive = false; clearTimeout(t) }
  }, [id, target])

  useEffect(() => {   // 카카오 화면에서 뒤로 가기로 돌아오면 버튼 풀기
    const back = (e) => { if (e.persisted) setBusy(false) }
    window.addEventListener('pageshow', back)
    return () => window.removeEventListener('pageshow', back)
  }, [])

  // 뜰 때 「나중에」로 포커스 — 입력 중이던 글자 · 스캐너가 가려진 칸에 들어가지 않게
  const open = show && target
  useEffect(() => { if (open) laterRef.current?.focus() }, [open])

  if (!open) return null
  const later = () => { try { localStorage.setItem(skipKey(id), todayISO()) } catch { /* 이번만 닫힘 */ } setShow(false) }
  const go = async () => {
    setBusy(true)
    setTimeout(() => setBusy(false), 8000)   // 이동이 멈춰도 버튼이 잠긴 채 남지 않게
    try {
      // 다른 창 · 폰에서 이미 연결했으면 그냥 닫는다
      if ((await fetchIdentities()).some((x) => x.provider === 'kakao')) { setShow(false); toastSuccess('이미 카카오가 연결돼 있습니다'); return }
      await startOauthLink('kakao')
    } catch (e) { toastError(e.message); setBusy(false) }
  }

  return (
    <div className="no-print fixed inset-0 z-[70] flex items-center justify-center p-4" data-kakao-prompt>
      <div className="absolute inset-0 bg-black/40" />
      <div role="dialog" aria-modal="true" aria-labelledby="kakao-prompt-t" className="relative bg-white rounded-2xl shadow-xl w-full max-w-sm p-5 space-y-4 max-h-[92vh] overflow-y-auto">
        <h2 id="kakao-prompt-t" className="text-base font-bold text-slate-900">카카오 로그인을 연결해 주세요</h2>
        <p className="text-sm text-slate-600 leading-relaxed break-keep">
          앞으로 JS 포털은 <b>카카오로 로그인</b>합니다. 한 번만 연결하면 되고, <b>지금까지 입력한 자료와 권한은 그대로</b>입니다.
        </p>
        <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2.5 text-xs text-amber-800 leading-relaxed break-keep">
          지금 계정은 <b data-kakao-prompt-name>{profile.name || profile.email}</b> 님입니다.<br />
          <b>본인이 맞을 때만</b>, <b>본인 카카오</b>로 연결하세요. 같이 쓰는 PC 라면 카카오 화면에서 계정을 꼭 확인해 주세요.
        </div>
        <div className="space-y-2">
          <button type="button" data-kakao-prompt-go disabled={busy} onClick={go}
            className="w-full h-11 rounded-lg bg-[#FEE500] text-[#191919] text-sm font-bold hover:brightness-95 disabled:opacity-50">{busy ? '여는 중…' : '카카오 연결하기'}</button>
          <button type="button" data-kakao-prompt-later ref={laterRef} onClick={later}
            className="w-full h-10 rounded-lg border border-slate-200 text-sm font-semibold text-slate-500 hover:bg-slate-50 disabled:opacity-40">오늘은 나중에</button>
        </div>
      </div>
    </div>
  )
}
