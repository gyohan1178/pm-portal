import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import BrandMark from '../components/BrandMark'
import { DEPTS } from '../hooks/useProfile'
import { fetchProviders, startOauthLogin, takeOauthResult, clearOauthResult, providerLabel } from '../lib/oauth'

export default function Login() {
  const [mode, setMode] = useState('login')   // login | signup
  const [email, setEmail] = useState(() => { try { return localStorage.getItem('pm_saved_email') || '' } catch { return '' } })
  const [password, setPassword] = useState('')
  const [remember, setRemember] = useState(() => { try { return localStorage.getItem('pm_remember') === '1' } catch { return false } })
  const [name, setName] = useState('')
  const [dept, setDept] = useState('')   // 가입할 때 부서 (v4.310.3) — 승인하면 그 부서 기본 권한으로 시작
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(() => {   // 카카오에서 돌아왔는데 로그인이 안 된 경우
    const r = takeOauthResult()
    return !r ? '' : r.error || `${providerLabel(r.provider)} 로그인을 마치지 못했습니다 — 다시 눌러 주세요`
  })
  // 카카오 로그인 (v4.254.0) — Supabase 에서 켠 것만 보인다
  const [providers, setProviders] = useState([])
  useEffect(() => { let alive = true; fetchProviders().then((p) => { if (alive) setProviders(p) }); return () => { alive = false } }, [])
  useEffect(() => {
    clearOauthResult()   // 안내는 한 번만
    const back = (e) => { if (e.persisted) setLoading(false) }   // 카카오 화면에서 뒤로 가기 — 버튼이 「처리 중」으로 잠기지 않게
    window.addEventListener('pageshow', back)
    return () => window.removeEventListener('pageshow', back)
  }, [])
  async function handleOauth(id) {
    setLoading(true); setError('')
    try { await startOauthLogin(id) } catch (e) { setError(e.message); setLoading(false) }
  }
  const [done, setDone] = useState(false)

  async function handleLogin(e) {
    e.preventDefault()
    setLoading(true); setError('')
    const { error } = await supabase.auth.signInWithPassword({ email, password })
    if (error) { setError('이메일 또는 비밀번호가 올바르지 않습니다.') }
    else {
      try {
        if (remember) { localStorage.setItem('pm_saved_email', email); localStorage.setItem('pm_remember', '1') }
        else { localStorage.removeItem('pm_saved_email'); localStorage.removeItem('pm_remember') }
      } catch {}
    }
    setLoading(false)
  }

  async function handleSignup(e) {
    e.preventDefault()
    setLoading(true); setError('')
    if (password.length < 6) { setError('비밀번호는 6자 이상이어야 합니다.'); setLoading(false); return }
    const { error } = await supabase.auth.signUp({
      email, password,
      options: { data: { name, dept, app: 'pm' } }
    })
    if (error) {
      setError(error.message.includes('already') ? '이미 가입된 이메일입니다.' : '가입 신청 중 오류가 발생했습니다.')
    } else {
      setDone(true)
    }
    setLoading(false)
  }

  if (done) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center px-4">
        <div className="w-full max-w-sm bg-white rounded-2xl border border-slate-200 shadow-sm p-8 text-center">
          <div className="text-4xl mb-4">✅</div>
          <h1 className="text-base font-bold text-slate-900 mb-2">가입 신청 완료</h1>
          <p className="text-sm text-slate-500 leading-relaxed">
            관리자 승인 후 이용하실 수 있습니다.<br />
            승인되면 입력하신 이메일로 로그인하세요.
          </p>
          <button onClick={() => { setDone(false); setMode('login'); setPassword('') }}
            className="mt-6 w-full py-2.5 text-sm font-bold rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50">
            로그인 화면으로
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center px-4">
      <div className="w-full max-w-sm">
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-8">
          <div className="flex flex-col items-center mb-8">
            <h1 className="mb-4" aria-label="JS 포털"><BrandMark size="lg" /></h1>
            <p className="text-xs text-slate-500">진선테크 업무 포털</p>
          </div>

          <div className="flex gap-1 bg-slate-100 rounded-lg p-1 mb-6">
            <button onClick={() => { setMode('login'); setError('') }}
              className={`flex-1 py-1.5 text-xs font-bold rounded-md transition-colors ${mode==='login'?'bg-white text-slate-900 shadow-sm':'text-slate-500'}`}>로그인</button>
            <button onClick={() => { setMode('signup'); setError('') }}
              className={`flex-1 py-1.5 text-xs font-bold rounded-md transition-colors ${mode==='signup'?'bg-white text-slate-900 shadow-sm':'text-slate-500'}`}>회원가입 신청</button>
          </div>

          <form onSubmit={mode==='login'?handleLogin:handleSignup} className="space-y-4">
            {mode==='signup' && (
              <div>
                <label className="block text-xs font-bold text-slate-500 mb-1.5">이름</label>
                <input type="text" value={name} onChange={e => setName(e.target.value)}
                  placeholder="이름 입력" required
                  className="w-full px-3 py-2.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"/>
              </div>
            )}
            {mode==='signup' && (
              <div>
                <label className="block text-xs font-bold text-slate-500 mb-1.5">부서</label>
                <select value={dept} onChange={e => setDept(e.target.value)} required
                  className={`w-full px-3 py-2.5 text-sm border border-slate-200 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500 ${dept ? 'text-slate-900' : 'text-slate-400'}`}>
                  <option value="">부서 선택</option>
                  {DEPTS.map(d => <option key={d} value={d} className="text-slate-900">{d}</option>)}
                </select>
                <p className="mt-1 text-[11px] text-slate-400">승인되면 이 부서의 기본 메뉴로 시작합니다.</p>
              </div>
            )}
            <div>
              <label className="block text-xs font-bold text-slate-500 mb-1.5">이메일</label>
              <input type="email" value={email} onChange={e => setEmail(e.target.value)}
                placeholder="이메일 입력" required autoFocus={mode==='login'}
                className="w-full px-3 py-2.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"/>
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-500 mb-1.5">비밀번호</label>
              <input type="password" value={password} onChange={e => setPassword(e.target.value)}
                placeholder={mode==='signup'?'6자 이상':'비밀번호 입력'} required
                className="w-full px-3 py-2.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"/>
            </div>
            {mode==='login' && (
              <label className="flex items-center gap-2 text-xs text-slate-500 font-semibold cursor-pointer select-none">
                <input type="checkbox" checked={remember} onChange={e => setRemember(e.target.checked)}
                  className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500" />
                이메일 기억하기 (다음 로그인 시 자동 입력)
              </label>
            )}

            {error && (
              <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-600 font-semibold">{error}</div>
            )}

            <button type="submit" disabled={loading || !email || !password || (mode==='signup' && (!name || !dept))}
              className="w-full py-2.5 text-sm font-bold rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-40 transition-colors mt-2">
              {loading ? '처리 중…' : (mode==='login' ? '로그인' : '가입 신청')}
            </button>
          </form>

          {mode === 'login' && providers.length > 0 && (
            <div className="mt-5 pt-5 border-t border-slate-100 space-y-2" data-oauth-login>
              {providers.map((p) => (
                <button key={p.id} type="button" data-oauth={p.id} disabled={loading} onClick={() => handleOauth(p.id)}
                  className={`w-full py-2.5 text-sm font-bold rounded-lg border disabled:opacity-40 ${p.cls}`}>{p.label}로 로그인</button>
              ))}
              <p className="text-[11px] text-slate-400 break-keep text-center">처음이면 먼저 비밀번호로 로그인한 뒤 <b>설정(⚙) → 로그인 연결</b>을 해 주세요. 연결하기 전에는 이 버튼으로 로그인할 수 없습니다.</p>
            </div>
          )}
        </div>
        <p className="text-center text-xs text-slate-400 mt-4">
          {mode==='login' ? '계정이 없으신가요? 회원가입 신청 후 관리자 승인을 받으세요.' : '가입 신청 후 관리자 승인이 필요합니다.'}
        </p>
      </div>
    </div>
  )
}
