// v4.283.0 — 메뉴 숫자 1분 계산 (pm_menu_counts): 계산해 둔 줄만 읽기 · 오래되면 다시 계산 · SQL 전엔 예전 그대로
const { chromium } = require('playwright')
let pass = 0, fail = 0
const ok = (c, m, x) => { if (c) { pass++; console.log('  ✓ ' + m) } else { fail++; console.log('  ✗ ' + m + ' → ' + JSON.stringify(x ?? '').slice(0, 400)) } }
;(async () => {
  const b = await chromium.launch(); const errs = []
  const run = async (q, w = 1366) => {
    const p = await b.newPage({ viewport: { width: w, height: 768 } }); p.on('pageerror', e => errs.push(e.message.slice(0, 150)))
    await p.clock.setFixedTime(new Date('2026-11-16T01:00:00Z'))
    await p.goto('http://localhost:8765/app.html?flowc=1&oc=1&' + q + 'r=' + encodeURIComponent('/todo')); await p.waitForTimeout(6000)
    const t = await p.locator('a[href^="/orders"]:has-text("수주 미확인")').first().innerText().catch(() => '')
    const rpc = await p.evaluate(() => window.__S.RPC.map(r => r.fn + (r.args ? JSON.stringify(r.args) : '')).filter(f => /flow_counts|confirm_summary|menu_counts/.test(f)))
    await p.close(); return { t: t.replace(/\n/g, ' '), rpc }
  }
  const a = await run('menuc=notbl&')
  ok(/미확인 3 · 대기 1 · 예정 2/.test(a.t) && a.rpc.join() === 'pm_flow_counts,pm_order_confirm_summary', 'SQL 전(표 없음): 예전 두 함수 · 숫자 그대로', a)
  const c = await run('menuc=1&')
  ok(/회신 전/.test(c.t) && /\b2\b/.test(c.t) && c.rpc.length === 0, 'SQL 뒤: 계산해 둔 줄(2)만 읽고 계산 함수는 안 부름', c)
  const d = await run('menuc=old&')
  ok(/\b5\b/.test(d.t) && d.rpc.join() === 'pm_menu_counts_refresh{"p_force":false}', '줄이 오래됨(예약 멈춤): 다시 계산(5) 한 번', d)
  const e = await run('menuc=nofn&')
  ok(/\b2\b/.test(e.t) && !e.rpc.some(f => /pm_flow_counts|confirm_summary/.test(f)), '계산 함수 없음: 있는 줄(2) 그대로 · 무거운 함수 안 부름', e)
  const g = await run('menuc=dead&')
  ok(/미확인 3 · 대기 1 · 예정 2/.test(g.t) && g.rpc.join() === 'pm_menu_counts_refresh{"p_force":false},pm_flow_counts,pm_order_confirm_summary', '줄이 30분 넘게 멈춤 · 다시 계산 실패: 예전처럼 직접 계산', g)
  const m = await run('menuc=1&', 375)
  ok(m.rpc.length === 0, '휴대폰 폭도 계산 함수 안 부름', m)
  ok(errs.length === 0, '화면 오류 없음', errs)
  console.log(`pass=${pass} fail=${fail}`)
  await b.close()
})()
