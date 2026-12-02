// 휴대폰 알림 켜기 창 (v4.272.0) — 폰으로 포털을 열면 아래에서 올라온다
//   폰 규칙상 허용 창은 「알림 켜기」를 누른 순간에만 뜰 수 있다 → 이 창 → 한 번 누름 → 폰 허용 창
//   아이폰 사파리 · 카카오톡 안 브라우저는 알림이 안 돼서 여는 방법을 안내한다
//   「나중에」 = 3일 뒤 다시 · SQL · 서버 함수 전이거나 확인이 안 되면 조용히 안 띄운다 (업무를 막지 않는다)
import { useEffect, useRef, useState } from 'react'
import { pushEnv, pushReady, pushEnable, pushSync } from '../lib/push'
import { toastError, toastSuccess } from '../lib/toast'

const LATER_DAYS = 3
const laterKey = (id) => `pm_push_later_${id}`
const isLater = (id) => { try { return Date.now() - Number(localStorage.getItem(laterKey(id)) || 0) < LATER_DAYS * 86400e3 } catch { return false } }
export const pushEligible = (p) => !!p?.id && p.status === 'approved' && !['viewer', 'field_view', 'field_edit'].includes(p.role || '')

export function DeniedHelp({ ios }) {
  return (
    <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2.5 text-xs text-amber-800 leading-relaxed break-keep" data-push-denied>
      이 폰에서 알림이 <b>차단</b>돼 있어 포털이 다시 물어볼 수 없습니다. 직접 풀어 주세요.<br />
      {ios
        ? <>아이폰: <b>설정 → 알림 → JS 포털 → 알림 허용</b></>
        : <>안드로이드: 주소창 왼쪽 <b>⚙(또는 자물쇠) → 권한 → 알림 → 허용</b> 뒤 새로고침</>}
    </div>
  )
}

export default function PushPrompt({ profile }) {
  const [mode, setMode] = useState('')        // ask · ios · inapp · denied
  const [busy, setBusy] = useState(false)
  const laterRef = useRef(null)
  const id = profile?.id
  const ok = pushEligible(profile)

  useEffect(() => {
    setMode('')
    if (!ok) return
    pushSync(id)
    const env = pushEnv()
    if (!env.mobile || isLater(id)) return
    const m = env.inApp ? 'inapp' : env.ios && !env.standalone ? 'ios' : env.supported && env.perm === 'default' ? 'ask' : ''
    if (!m) return
    let alive = true, timer = null
    ;(async () => {
      if (!(await pushReady()) || !alive) return
      // 카카오 연결 창이 떠 있으면 닫힌 뒤에 (두 창이 겹치지 않게) — 5분까지 기다림
      const t0 = Date.now()
      const tryShow = () => {
        if (!alive) return
        if (!document.querySelector('[data-kakao-prompt]')) { setMode(m); return }
        if (Date.now() - t0 < 5 * 60e3) timer = setTimeout(tryShow, 2000)
      }
      timer = setTimeout(tryShow, 1200)
    })()
    return () => { alive = false; clearTimeout(timer) }
  }, [id, ok])

  useEffect(() => { if (mode) laterRef.current?.focus() }, [mode])
  if (!mode) return null

  const later = () => { try { localStorage.setItem(laterKey(id), String(Date.now())) } catch { /* 이번만 닫힘 */ } setMode('') }
  const enable = () => {
    setBusy(true)
    pushEnable().then((r) => {
      if (r.perm === 'granted') { toastSuccess(r.tested ? '알림을 켰습니다 — 시험 알림을 보냈습니다' : '알림을 켰습니다'); setMode('') }
      else if (r.perm === 'denied') setMode('denied')
      else later()
    }).catch((e) => toastError('알림을 켜지 못했습니다: ' + e.message)).finally(() => setBusy(false))
  }
  const env = pushEnv()

  return (
    <div className="no-print fixed inset-0 z-[65] flex items-end justify-center" data-push-prompt={mode}>
      <div className="absolute inset-0 bg-black/40" onClick={later} />
      <div role="dialog" aria-modal="true" aria-labelledby="push-prompt-t"
        className="relative bg-white rounded-t-2xl shadow-xl w-full max-w-md p-5 pb-6 space-y-3 max-h-[88vh] overflow-y-auto">
        {mode === 'ask' && (<>
          <h2 id="push-prompt-t" className="text-base font-bold text-slate-900">🔔 이 폰으로 알림을 받을까요?</h2>
          <p className="text-sm text-slate-600 break-keep">회의 · 할 일을 카톡처럼 잠금화면에 띄워 드립니다.</p>
          <ul className="list-disc pl-5 text-sm text-slate-700 space-y-0.5">
            <li>나에게 할 일을 맡겼을 때</li>
            <li>회의 · 일정 등록 · 변경 · 취소</li>
            <li>시간을 적은 일정 · 할 일 「10분 전」</li>
          </ul>
          <button type="button" data-push-go disabled={busy} onClick={enable}
            className="w-full h-11 rounded-lg bg-indigo-600 text-white text-sm font-bold disabled:opacity-50">{busy ? '켜는 중…' : '알림 켜기'}</button>
        </>)}
        {mode === 'denied' && (<>
          <h2 id="push-prompt-t" className="text-base font-bold text-slate-900">🔕 알림이 차단됐습니다</h2>
          <DeniedHelp ios={env.ios} />
        </>)}
        {mode === 'ios' && (<>
          <h2 id="push-prompt-t" className="text-base font-bold text-slate-900">🔔 아이폰은 홈 화면에 추가해야 알림이 와요</h2>
          <ol className="space-y-2 text-sm text-slate-700" data-push-ios>
            {[<>아래 가운데 <b>공유 ⬆</b> 버튼</>, <>「<b>홈 화면에 추가</b>」</>, <>홈 화면의 <b>JS 포털</b> 아이콘으로 열면 알림 켜기가 뜹니다</>].map((t, i) => (
              <li key={i} className="flex gap-2 items-start"><span className="flex-none w-5 h-5 rounded-full bg-indigo-50 text-indigo-700 text-xs font-bold text-center leading-5">{i + 1}</span><span>{t}</span></li>
            ))}
          </ol>
          <p className="text-[11px] text-slate-400">iOS 16.4 이상 · 사파리 화면 안에서는 아이폰이 알림을 막습니다</p>
        </>)}
        {mode === 'inapp' && (<>
          <h2 id="push-prompt-t" className="text-base font-bold text-slate-900">🔔 카카오톡 안에서는 알림을 켤 수 없어요</h2>
          <p className="text-sm text-slate-600 break-keep">
            오른쪽 아래(또는 위) <b>⋮ · 공유</b> → 「<b>다른 브라우저로 열기</b>」로 {env.ios ? '사파리' : '크롬'}에서 열어 주세요.
            {env.ios && ' 그다음 홈 화면에 추가합니다.'}
          </p>
        </>)}
        <button type="button" data-push-later ref={laterRef} onClick={later}
          className="w-full h-10 rounded-lg text-sm font-semibold text-slate-500 hover:bg-slate-50">
          {mode === 'denied' ? '닫기' : `나중에 (${LATER_DAYS}일 뒤 다시 물어봄)`}
        </button>
      </div>
    </div>
  )
}
