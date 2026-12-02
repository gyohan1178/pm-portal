// 설정(⚙) — 휴대폰 알림 (v4.272.0): 이 기기 켜기 · 끄기 · 시험 · 차단 풀기 안내
//   PC 크롬 · 엣지도 켤 수 있다 (켜 두면 PC 오른쪽 아래에 뜬다)
import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { pushEnv, pushPeople, pushReady, pushEnable, pushDisable, pushTest, pushThisOn, PUSH_SQL } from '../lib/push'
import { useMe } from '../hooks/useProfile'
import { pushEligible, DeniedHelp } from './PushPrompt'
import { kstDT } from '../lib/utils'
import { toastError, toastSuccess } from '../lib/toast'

const BTN = 'h-8 px-3 rounded-lg text-xs font-bold border disabled:opacity-40'
export default function PushBox() {
  const me = useMe()
  const qc = useQueryClient()
  const [busy, setBusy] = useState('')
  const [on, setOn] = useState(null)
  const [env, setEnv] = useState(pushEnv)
  const { data: people, isLoading } = useQuery({ queryKey: ['pushPeople', 'box'], queryFn: pushPeople, staleTime: 60 * 1000 })
  const { data: ready } = useQuery({ queryKey: ['pushReady'], queryFn: pushReady, staleTime: 5 * 60 * 1000, enabled: Array.isArray(people) })
  useEffect(() => { pushThisOn().then(setOn, () => setOn(false)) }, [])
  if (!pushEligible(me)) return null
  const mine = (people || []).find((p) => p.id === me?.id)
  const after = () => { setEnv(pushEnv()); pushThisOn().then(setOn, () => setOn(false)); qc.invalidateQueries({ queryKey: ['pushPeople'] }) }
  const enable = () => {
    setBusy('on')
    pushEnable().then((r) => {
      if (r.perm === 'granted') toastSuccess(r.tested ? '켰습니다 — 시험 알림을 보냈습니다' : '켰습니다')
      else if (r.perm === 'default') toastError('허용을 누르지 않았습니다')
    }).catch((e) => toastError('켜지 못했습니다: ' + e.message)).finally(() => { setBusy(''); after() })
  }
  const run = (k, fn, msg) => { setBusy(k); fn().then(() => msg && toastSuccess(msg), (e) => toastError(e.message)).finally(() => { setBusy(''); after() }) }

  return (
    <div className="space-y-2" data-push-box>
      <label className="text-sm font-semibold text-slate-700">🔔 휴대폰 알림</label>
      <p className="text-xs text-slate-400">할 일을 맡겼을 때 · 회의 · 일정 등록/변경/취소 · 시간을 적은 일정과 할 일 「n분 전」을 이 기기 잠금화면(PC 는 오른쪽 아래)에 띄웁니다. 기기마다 한 번 켭니다.</p>
      {isLoading ? <div className="h-9 rounded-lg pm-skel" />
        : people === null ? <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">⚠ {PUSH_SQL} 실행 후 쓸 수 있습니다</p>
        : ready === false ? <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">⚠ 서버 함수 push-send 를 올린 뒤 쓸 수 있습니다</p>
        : (
          <div className="rounded-lg border border-slate-200 px-3 py-2.5 space-y-2" data-push-state={on ? 'on' : env.perm}>
            <div className="flex items-center gap-2 text-xs">
              <span className={`px-2 py-0.5 rounded-full font-bold border ${on ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-slate-50 text-slate-500 border-slate-200'}`}>이 기기 {on ? '켜짐' : '꺼짐'}</span>
              <span className="text-slate-500">{env.platform}</span>
              <span className="ml-auto text-slate-400">{mine?.devices ? `내 기기 ${mine.devices}대${mine.last_ok_at ? ` · 마지막 ${kstDT(mine.last_ok_at)}` : ''}` : '켠 기기 없음'}</span>
            </div>
            {env.inApp ? <p className="text-xs text-slate-600 break-keep">카카오톡 안 브라우저에서는 켤 수 없습니다 — 「다른 브라우저로 열기」로 열어 주세요.</p>
              : env.ios && !env.standalone ? <p className="text-xs text-slate-600 break-keep" data-push-ios>아이폰은 사파리 <b>공유 ⬆ → 홈 화면에 추가</b> 뒤, 홈 화면의 JS 포털 아이콘으로 열어서 켭니다.</p>
              : !env.supported ? <p className="text-xs text-slate-500">이 브라우저는 알림을 지원하지 않습니다 (크롬 · 엣지 · 사파리 홈 화면 앱에서 됩니다)</p>
              : env.perm === 'denied' ? <DeniedHelp ios={env.ios} />
              : (
                <div className="flex flex-wrap gap-1.5">
                  {!on && <button type="button" className={`${BTN} border-indigo-600 bg-indigo-600 text-white`} disabled={!!busy} data-push-on onClick={enable}>{busy === 'on' ? '켜는 중…' : '이 기기에서 알림 켜기'}</button>}
                  {on && <button type="button" className={`${BTN} border-violet-200 bg-violet-50 text-violet-700`} disabled={!!busy} data-push-test
                    onClick={() => run('test', pushTest, '시험 알림을 보냈습니다')}>{busy === 'test' ? '보내는 중…' : '시험 알림 보내기'}</button>}
                  {on && <button type="button" className={`${BTN} border-slate-200 text-slate-500 ml-auto`} disabled={!!busy} data-push-off
                    onClick={() => run('off', pushDisable, '이 기기 알림을 껐습니다')}>이 기기 끄기</button>}
                </div>
              )}
          </div>
        )}
    </div>
  )
}
