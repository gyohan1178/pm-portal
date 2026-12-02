// AI 연결 허용 화면(/oauth/consent)으로 돌아갈 곳 — 로그인 전에 들어온 연결 요청 번호를 이 탭에 잠깐 둔다 (v4.278.0)
export const PENDING_KEY = 'pm_oauth_pending'
export function pendingConsentPath() {
  try { const id = sessionStorage.getItem(PENDING_KEY); return id ? `/oauth/consent?authorization_id=${encodeURIComponent(id)}` : null } catch { return null }
}

// AI 연결을 쓸 수 있는 역할 — 서버 함수 portal-mcp 의 ALLOW_ROLES 와 같게 (모르는 역할은 막는다)
export const AI_ROLES = ['admin', 'editor']
// 알려진 AI 앱 주소 — 아니면 연결 허용 화면에 빨간 경고
const AI_HOSTS = ['claude.ai', 'claude.com', 'chatgpt.com', 'openai.com', 'cursor.com', 'cursor.sh', 'vscode.dev']
export function knownAiHost(uri) {
  try {
    const u = new URL(uri)
    if (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)) return true   // 내 PC 의 AI 앱 (Claude Code · Cursor 등)
    if (u.protocol !== 'https:' && !/^(cursor|vscode):$/.test(u.protocol)) return false
    if (/^(cursor|vscode):$/.test(u.protocol)) return true
    return AI_HOSTS.some((h) => u.hostname === h || u.hostname.endsWith('.' + h))
  } catch { return false }
}
