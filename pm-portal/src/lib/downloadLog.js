// 파일 내려받기 기록 (v4.312.3 교한 요청 — 사용 이력 넓히기)
//   엑셀 · CSV · JSON · PDF 를 내려받으면 활동 이력에 「내려받기 · 파일 이름」 한 줄을 남긴다.
//   화면마다 고치지 않고 한 곳에서 — 파일 내려받기는 모두 <a download> 를 누르는(또는 코드가 누르는) 방식이라
//   그 순간만 본다. 파일 내용 · 건수는 남기지 않는다. 기록이 실패해도 내려받기는 그대로 된다.
import { logActivity } from './activityLog'

const EXT = /\.(xlsx|xlsm|xls|csv|json|pdf|zip|docx|pptx|html|png|jpe?g)$/i
const recent = new Map()   // 같은 파일을 한꺼번에 두 번 세지 않게 (3초)
let started = false

function note(name) {
  const n = String(name || '').trim()
  if (!n || !EXT.test(n)) return
  const now = Date.now()
  if (now - (recent.get(n) || 0) < 3000) return
  recent.set(n, now)
  if (recent.size > 50) recent.clear()
  logActivity('export', 'download', null, n.slice(0, 200))
}

export function startDownloadLog() {
  if (started || typeof document === 'undefined' || typeof HTMLAnchorElement === 'undefined') return
  started = true
  // 코드가 누르는 내려받기 (엑셀 만들기 → a.click())
  const orig = HTMLAnchorElement.prototype.click
  HTMLAnchorElement.prototype.click = function (...args) {
    try { if (this.hasAttribute('download')) note(this.getAttribute('download') || this.download) } catch { /* 기록 실패는 무시 */ }
    return orig.apply(this, args)
  }
  // 사람이 직접 누르는 내려받기 링크
  document.addEventListener('click', (e) => {
    if (!e.isTrusted) return   // 코드가 누른 것은 위에서 셈
    const el = e.target?.closest?.('a[download]')
    if (el) note(el.getAttribute('download') || el.download)
  }, { capture: true, passive: true })
}

// 로그인 기록 — 실제로 로그인했을 때 한 번 (같은 사람 30분 안 다시는 안 셈: 탭 · 새로 고침 때 겹치지 않게)
export function noteLogin(uid) {
  if (!uid) return
  try {
    const k = 'pm_login_logged_' + uid
    const last = Number(localStorage.getItem(k) || 0)
    if (Date.now() - last < 30 * 60 * 1000) return
    localStorage.setItem(k, String(Date.now()))
  } catch { /* 저장 못 하면 그냥 남긴다 */ }
  logActivity('login', 'auth', null, '로그인')
}
