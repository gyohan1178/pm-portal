// 카톡 아침 알림 — 서버 함수 (v4.208.0 부서별: 구매자재 · 영업 · 쓸 수 있는 사람 제한)
//   action
//     config  : 화면이 카카오 로그인 창을 열 때 쓰는 REST API 키 (공개되는 값) · 로그인 필요
//     connect : 카카오가 돌려준 code → 토큰으로 바꿔 pm_kakao_link 에 저장 + 확인 메시지 1통 · 로그인 필요
//     test    : 지금 내 카톡으로 한 번 보내기 · 로그인 필요
//     cron    : 평일 08:50 예약(pg_cron)이 부름 — x-cron-key 가 pm_kakao_conf 의 값과 같아야 함 · 공휴일은 건너뜀
//   시크릿 (Supabase → Edge Functions → Secrets): KAKAO_REST_KEY (필수) · KAKAO_CLIENT_SECRET (콘솔에서 켰을 때만)
//   SUPABASE_URL · SUPABASE_SERVICE_ROLE_KEY 는 Supabase 가 자동으로 넣어 준다
//   ⚠ 함수 설정에서 「Verify JWT」(Enforce JWT verification) 를 끈다 — 예약 호출에는 로그인 토큰이 없어서. 대신 아래에서 직접 확인한다
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4'

const URL_ = Deno.env.get('SUPABASE_URL')!
const SRK = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const REST = Deno.env.get('KAKAO_REST_KEY') || ''
const SECRET = Deno.env.get('KAKAO_CLIENT_SECRET') || ''
const PORTAL = 'https://pm-portal-29q.pages.dev'
const db = createClient(URL_, SRK, { auth: { persistSession: false } })

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-key',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })

// 한국 공휴일 (포털 src/lib/bizdays.js 와 같은 목록 — 해마다 같이 갱신)
const HOLIDAYS = new Set([
  '2026-01-01', '2026-02-16', '2026-02-17', '2026-02-18', '2026-03-01', '2026-03-02', '2026-05-01', '2026-05-05', '2026-05-24', '2026-05-25',
  '2026-06-06', '2026-07-17', '2026-08-15', '2026-08-17', '2026-09-24', '2026-09-25', '2026-09-26', '2026-10-03', '2026-10-05', '2026-10-09', '2026-12-25',
  '2027-01-01', '2027-02-06', '2027-02-07', '2027-02-08', '2027-02-09', '2027-03-01', '2027-05-01', '2027-05-03', '2027-05-05', '2027-05-13',
  '2027-06-06', '2027-07-17', '2027-07-19', '2027-08-15', '2027-08-16', '2027-09-14', '2027-09-15', '2027-09-16', '2027-10-03', '2027-10-04',
  '2027-10-09', '2027-10-11', '2027-12-25', '2027-12-27',
])
const kstToday = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10)

// AI 연결(OAuth client_id) 토큰은 받지 않는다 — 조회 전용 커넥터 토큰으로 이 함수를 못 쓰게 (v4.278.0)
const aiTok = (t: string) => { try { const b = t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'); return !!JSON.parse(atob(b + '==='.slice((b.length + 3) % 4))).client_id } catch { return false } }
async function userOf(req: Request) {
  const tok = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '')
  if (!tok || aiTok(tok)) return null
  const { data, error } = await db.auth.getUser(tok)
  return error ? null : data.user
}

async function tokenCall(params: Record<string, string>) {
  const body = new URLSearchParams({ client_id: REST, ...params, ...(SECRET ? { client_secret: SECRET } : {}) })
  const r = await fetch('https://kauth.kakao.com/oauth/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8' }, body })
  const j = await r.json().catch(() => ({}))
  if (!r.ok || !j.access_token) throw new Error(`카카오 토큰 실패: ${j.error_description || j.error || r.status}`)
  return j as { access_token: string, refresh_token?: string, refresh_token_expires_in?: number, scope?: string }
}

const LINK = { web_url: `${PORTAL}/todo`, mobile_web_url: `${PORTAL}/todo` }
async function sendMemo(access: string, text: string) {
  return sendTpl(access, { object_type: 'text', text, link: LINK, button_title: '포털 열기' })
}
async function sendTpl(access: string, tpl: unknown) {
  const r = await fetch('https://kapi.kakao.com/v2/api/talk/memo/default/send', {
    method: 'POST',
    headers: { Authorization: `Bearer ${access}`, 'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8' },
    body: new URLSearchParams({ template_object: JSON.stringify(tpl) }),
  })
  const j = await r.json().catch(() => ({}))
  if (!r.ok || j.result_code !== 0) throw new Error(`카톡 보내기 실패: ${j.msg || j.result_code || r.status}${j.code === -402 ? ' (카카오 동의 항목 「카카오톡 메시지 전송」 동의 필요)' : ''}`)
}

// 표(피드) 모양 — 줄은 DB(pm_morning_brief_data)가 부서별로 만들어 준다 (왼쪽 항목 · 오른쪽 고객사별 숫자)
const md = (d: string) => (d ? `${d.slice(5, 7)}/${d.slice(8, 10)}` : '')
const cut = (t: string, n: number) => (t.length > n ? t.slice(0, n - 1) + '…' : t)
function feedOf(j: Record<string, any>, withImage: boolean) {
  const items = ((j.rows || []) as { k: string, v: string }[]).slice(0, 5).map((r) => ({ item: r.k, item_op: r.v }))
  // 누르면 가는 곳 — 영업은 수주대장, 구매자재는 할 일
  const L = j.dept === '영업' ? { web_url: `${PORTAL}/orders`, mobile_web_url: `${PORTAL}/orders` } : LINK
  const todo = Number(j.todo) || 0
  // 아래 칸 = 오늘 ~ 2영업일 뒤 할 일 · 일정 (카톡이 두 줄까지 보여 줘서 두 줄 · 넘치면 「외 N건」)
  const sc = (j.sched || []) as { d: string, k: string, t: string }[]
  const one = (x: { d: string, k: string, t: string }) => `${x.d < j.today ? '지남' : x.d === j.today ? '오늘' : md(x.d)} ${x.k === 'note' ? '[일정] ' : ''}${cut(x.t, 16)}`
  const lines = sc.slice(0, 2).map(one)
  if (sc.length > 2) lines[1] = `${lines[1]} 외 ${sc.length - 2}건 ↓`
  return {
    object_type: 'feed',
    content: { title: sc.length ? `할 일 · 일정 (~${md(j.end)})` : `~${md(j.end)} 할 일 · 일정 없음`, description: lines.join('\n'), link: L,
      ...(withImage ? { image_url: `${PORTAL}/kakao-brief.png`, image_width: 800, image_height: 400 } : {}) },
    item_content: { profile_text: `${j.date}(${j.dow}) 오늘 챙길 일`, items, sum: '오늘 할 일', sum_op: todo ? `${todo}건${j.todo_over ? ` (지남 ${j.todo_over})` : ''}` : '없음' },
    buttons: [{ title: j.dept === '영업' ? '수주대장 열기' : '포털 열기', link: L }],
  }
}

// 할 일 · 일정이 3건 넘을 때 — 날짜별로 묶은 글 한 통 더 (카톡 글 200자 안 · 넘치면 「외 N건」)
function schedText(j: Record<string, any>) {
  const sc = (j.sched || []) as { d: string, k: string, t: string }[]
  const dows = ['일', '월', '화', '수', '목', '금', '토']
  let out = `🗓 ${j.date}(${j.dow}) ~ ${md(j.end)} 할 일 · 일정`, last = '', shown = 0
  for (const x of sc) {
    const g = x.d < j.today ? '지난 할 일' : `${md(x.d)}(${dows[new Date(x.d + 'T00:00:00Z').getUTCDay()]})${x.d === j.today ? ' 오늘' : ''}`
    const add = (g !== last ? `\n${g}` : '') + `\n· ${x.k === 'note' ? '[일정] ' : ''}${cut(x.t, 30)}`
    if ((out + add).length > 185) break
    out += add; last = g; shown++
  }
  if (shown < sc.length) out += `\n… 외 ${sc.length - shown}건 (포털 할 일)`
  return out
}

// 표로 보내 보고, 카카오가 받지 않으면 그림 넣은 표 → 그래도 안 되면 글로
async function sendBrief(access: string, userId: string, text: string) {
  const { data: j } = await db.rpc('pm_morning_brief_data', { p_user: userId })
  if (j && typeof j === 'object') {
    for (const img of [false, true]) {
      try {
        await sendTpl(access, feedOf(j, img))
        if ((j.sched || []).length > 2) await sendMemo(access, schedText(j))   // 3건 넘으면 날짜별 목록 한 통 더
        return 'feed'
      } catch { /* 다음 방법 */ }
    }
  }
  await sendMemo(access, cut(text, 198))
  return 'text'
}

// 한 사람에게 보내기 — 갱신 토큰으로 접근 토큰을 받고(새 갱신 토큰이 오면 저장) 글을 만들어 보낸다
async function sendTo(userId: string, refresh: string) {
  const now = new Date().toISOString()
  try {
    const t = await tokenCall({ grant_type: 'refresh_token', refresh_token: refresh })
    const { data: text, error } = await db.rpc('pm_morning_brief', { p_user: userId })
    if (error) throw new Error('글 만들기 실패: ' + error.message)
    if (text == null) return { ok: false, skipped: true, error: '카톡 알림은 구매자재 · 영업 부서만 받을 수 있습니다' }
    await sendBrief(t.access_token, userId, String(text || '오늘 챙길 일을 만들지 못했습니다'))
    const patch: Record<string, unknown> = { last_sent_at: now, last_error: null, last_text: text, updated_at: now }
    if (t.refresh_token) { patch.refresh_token = t.refresh_token; if (t.refresh_token_expires_in) patch.refresh_expires_at = new Date(Date.now() + t.refresh_token_expires_in * 1000).toISOString() }
    await db.from('pm_kakao_link').update(patch).eq('user_id', userId)
    return { ok: true, text }
  } catch (e) {
    const msg = String((e as Error).message || e)
    await db.from('pm_kakao_link').update({ last_error: msg, updated_at: now }).eq('user_id', userId)
    return { ok: false, error: msg }
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  let body: Record<string, string> = {}
  try { body = await req.json() } catch { /* 빈 몸 */ }
  const action = body.action || ''
  if (!REST && action !== 'cron') return json({ error: '서버 함수 시크릿 KAKAO_REST_KEY 가 없습니다' }, 500)

  if (action === 'cron') {
    const key = req.headers.get('x-cron-key') || ''
    const { data: conf } = await db.from('pm_kakao_conf').select('v').eq('k', 'cron_key').maybeSingle()
    if (!conf?.v || key !== conf.v) return json({ error: 'forbidden' }, 403)
    const td = kstToday(), w = new Date(td + 'T00:00:00Z').getUTCDay()
    if (w === 0 || w === 6 || HOLIDAYS.has(td)) return json({ skipped: td })
    const { data: links } = await db.from('pm_kakao_link').select('user_id,refresh_token').eq('enabled', true)
    const out = []
    for (const l of links || []) out.push({ user: l.user_id, ...(await sendTo(l.user_id, l.refresh_token)) })
    return json({ sent: out.filter((x) => x.ok).length, skipped: out.filter((x) => x.skipped).length, failed: out.filter((x) => !x.ok && !x.skipped).length })
  }

  const user = await userOf(req)
  if (!user) return json({ error: '로그인이 필요합니다' }, 401)

  if (action === 'config') return json({ rest_key: REST })

  if (action === 'connect') {
    if (!body.code || !body.redirect_uri) return json({ error: 'code · redirect_uri 가 없습니다' }, 400)
    try {
      const t = await tokenCall({ grant_type: 'authorization_code', redirect_uri: body.redirect_uri, code: body.code })
      if (!t.refresh_token) throw new Error('갱신 토큰이 오지 않았습니다')
      const { data: allowed } = await db.rpc('pm_kakao_allowed', { p_user: user.id })
      if (!allowed) throw new Error('카톡 알림은 구매자재 · 영업 부서만 연결할 수 있습니다')
      if (t.scope && !/talk_message/.test(t.scope)) throw new Error('「카카오톡 메시지 전송」에 동의하지 않았습니다 — 다시 연결하면서 동의해 주세요')
      let nickname: string | null = null
      try {
        const me = await fetch('https://kapi.kakao.com/v2/user/me', { headers: { Authorization: `Bearer ${t.access_token}` } }).then((r) => r.json())
        nickname = me?.properties?.nickname || me?.kakao_account?.profile?.nickname || null
      } catch { /* 이름은 없어도 됨 */ }
      const exp = t.refresh_token_expires_in ? new Date(Date.now() + t.refresh_token_expires_in * 1000).toISOString() : null
      const { error } = await db.from('pm_kakao_link').upsert({ user_id: user.id, nickname, refresh_token: t.refresh_token, refresh_expires_at: exp, enabled: true, last_error: null, updated_at: new Date().toISOString() })
      if (error) throw new Error('저장 실패: ' + error.message)
      await sendMemo(t.access_token, '✅ JS 포털 카톡 알림이 연결됐습니다.\n평일 아침 8시 50분에 「오늘 챙길 일」을 보내 드립니다.')
      return json({ ok: true, nickname })
    } catch (e) { return json({ error: String((e as Error).message || e) }, 400) }
  }

  if (action === 'test') {
    const { data: l } = await db.from('pm_kakao_link').select('refresh_token').eq('user_id', user.id).maybeSingle()
    if (!l) return json({ error: '카카오 연결이 없습니다 — 먼저 연결해 주세요' }, 400)
    const r = await sendTo(user.id, l.refresh_token)
    return json(r, r.ok ? 200 : 400)
  }
  return json({ error: 'unknown action' }, 400)
})
