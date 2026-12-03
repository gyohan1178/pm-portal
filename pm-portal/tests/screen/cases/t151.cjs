// v4.284.0 — 수주대장 직전 자료로 바로 띄우기: 기억 · 먼저 보여 주기 · 받는 동안 고치기 잠금 · 새 목록 오면 풀림 · 실패 · 로그아웃 때 지움
const { chromium } = require('playwright')
let pass = 0, fail = 0
const ok = (c, m, x) => { if (c) { pass++; console.log('  ✓ ' + m) } else { fail++; console.log('  ✗ ' + m + ' → ' + JSON.stringify(x ?? '').slice(0, 300)) } }
;(async () => {
  const b = await chromium.launch(); const ctx = await b.newContext({ viewport: { width: 1366, height: 768 } }); const errs = []
  const open = async (q) => { const p = await ctx.newPage(); p.on('pageerror', e => errs.push(e.message.slice(0, 150))); await p.goto('http://localhost:8765/app.html?r=' + encodeURIComponent('/orders') + q); return p }
  const keys = (p) => p.evaluate(() => new Promise(res => { const r = indexedDB.open('pm-cache', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => { const q = r.result.transaction('kv').objectStore('kv').getAllKeys(); q.onsuccess = () => { res(q.result); r.result.close() } } }))
  // 1) 처음 — 기억 없음 → 받은 뒤 기억
  let p = await open(''); await p.waitForTimeout(5000)
  ok(!(await p.$('[data-order-cache]')), '처음: 직전 목록 표시 없음')
  ok((await keys(p)).some(k => /^orderIntake\.fast\.v1\./.test(k)), '받은 목록을 이 브라우저에 기억')
  await p.close()
  // 2) 두 번째 — 직전 목록 먼저 · 잠금
  p = await open('&slow=12000'); await p.waitForSelector('[data-order-cache]', { timeout: 30000 })
  ok(await p.locator('tbody tr').count() > 0, '두 번째: 새 목록 전에 직전 목록이 뜸')
  await p.locator('tbody tr input[type=checkbox]').first().click()
  ok(await p.$eval('fieldset', f => f.disabled), '직전 목록인 동안 일괄 작업 잠금')
  await p.locator('tbody button', { hasText: /^PO/ }).first().click(); await p.waitForTimeout(800)
  ok(!(await p.$('[data-ship-input]')) && !(await p.$('[data-po-reply]')) && !!(await p.$('[data-order-cache]')), 'PO 상세는 보기 전용 · 열어도 잠금 유지')
  await p.waitForSelector('[data-order-cache]', { state: 'detached', timeout: 40000 })
  ok(!!(await p.$('[data-po-reply]')), '새 목록이 오면 잠금 풀림 (PO 상세 회신 칸)')
  await p.close()
  // 3) 새 목록 실패 — 직전 목록 유지 · 잠금 · 다시 받기
  p = await open('&livefail=99'); await p.waitForTimeout(15000)
  const t = await p.locator('[data-order-cache]').innerText().catch(() => '')
  ok(/받지 못했어요/.test(t) && await p.locator('tbody tr').count() > 0, '실패: 직전 목록 + 「다시 받기」', t)
  // 4) 로그아웃 — 기억 지움
  await p.locator('button', { hasText: '로그아웃' }).click(); await p.waitForTimeout(3000)
  ok((await keys(p)).length === 0, '로그아웃하면 기억 지움')
  await p.close()
  ok(errs.length === 0, '화면 오류 없음', errs)
  console.log(`pass=${pass} fail=${fail}`)
  await b.close()
})()
