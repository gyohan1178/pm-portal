// 설정(⚙) — 내 비밀번호 바꾸기 (v4.313.2 교한 요청)
//   관리자가 「🔑 비밀번호 다시 정하기」로 정해 준 임시 비밀번호를 본인이 바꾸는 곳
//   지금 비밀번호로 한 번 확인한 뒤 바꾼다 (자리를 비운 사이 남이 바꾸지 못하게)
import { useState } from 'react'
import { supabase } from '../lib/supabase'
import { toastError, toastSuccess } from '../lib/toast'
import { logActivity } from '../lib/activityLog'

export default function PasswordBox() {
  const [open, setOpen] = useState(false)
  const [cur, setCur] = useState('')
  const [pw, setPw] = useState('')
  const [pw2, setPw2] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const reset = () => { setCur(''); setPw(''); setPw2(''); setMsg('') }

  async function save() {
    setMsg('')
    if (!cur) { setMsg('지금 비밀번호를 넣어 주세요'); return }
    if (pw.length < 6) { setMsg('새 비밀번호는 6자 이상이어야 합니다'); return }
    if (pw !== pw2) { setMsg('새 비밀번호 두 칸이 서로 다릅니다'); return }
    if (pw === cur) { setMsg('지금 비밀번호와 같습니다'); return }
    setBusy(true)
    try {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user?.email) { setMsg('로그인 정보를 못 읽었습니다 — 다시 로그인한 뒤 해 주세요'); return }
      // 지금 비밀번호 확인 — 같은 계정으로 다시 로그인해 본다 (틀리면 여기서 멈춤)
      const chk = await supabase.auth.signInWithPassword({ email: user.email, password: cur })
      if (chk.error) { setMsg(/invalid/i.test(chk.error.code || chk.error.message || '') ? '지금 비밀번호가 맞지 않습니다' : '확인하지 못했습니다 — ' + chk.error.message); return }
      const { error } = await supabase.auth.updateUser({ password: pw })
      if (error) { setMsg('바꾸지 못했습니다 — ' + error.message); return }
      logActivity('update', 'auth', user.id, '내 비밀번호 바꿈')
      toastSuccess('비밀번호를 바꿨습니다 — 다음 로그인부터 새 비밀번호')
      reset(); setOpen(false)
    } catch (e) {
      toastError('비밀번호 바꾸기 실패 — ' + (e?.message || e))
    } finally { setBusy(false) }
  }

  const inp = 'w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-200'
  return (
    <div className="space-y-2" data-password-box>
      <label className="text-sm font-semibold text-slate-700">🔒 내 비밀번호</label>
      {!open ? (
        <div className="flex items-center gap-2">
          <p className="flex-1 text-xs text-slate-400">관리자에게 받은 임시 비밀번호는 여기서 내 것으로 바꿔 주세요. 카카오를 연결했으면 비밀번호 없이도 로그인됩니다.</p>
          <button type="button" data-password-open onClick={() => { reset(); setOpen(true) }}
            className="shrink-0 px-3 py-1.5 text-xs font-bold rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50">비밀번호 바꾸기</button>
        </div>
      ) : (
        <div className="rounded-lg border border-slate-200 p-3 space-y-2">
          <input type="password" value={cur} onChange={(e) => setCur(e.target.value)} placeholder="지금 비밀번호" autoComplete="current-password" className={inp} data-password-cur />
          <input type="password" value={pw} onChange={(e) => setPw(e.target.value)} placeholder="새 비밀번호 (6자 이상)" autoComplete="new-password" className={inp} data-password-new />
          <input type="password" value={pw2} onChange={(e) => setPw2(e.target.value)} placeholder="새 비밀번호 한 번 더" autoComplete="new-password" className={inp} data-password-new2
            onKeyDown={(e) => { if (e.key === 'Enter' && !busy) save() }} />
          {msg && <p className="text-xs text-rose-600" data-password-msg>{msg}</p>}
          <div className="flex gap-2 justify-end">
            <button type="button" onClick={() => { reset(); setOpen(false) }} className="px-3 py-1.5 text-xs font-semibold text-slate-500 rounded-lg hover:bg-slate-100">취소</button>
            <button type="button" onClick={save} disabled={busy} data-password-save className="px-3 py-1.5 text-xs font-bold text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 disabled:opacity-50">{busy ? '바꾸는 중…' : '바꾸기'}</button>
          </div>
        </div>
      )}
    </div>
  )
}
