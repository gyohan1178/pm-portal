// v4.288.0 — 계정 정보 실패 화면 · 재고 동시 수정 막기 · 엑셀은 누를 때만 · 카카오 확인 미루기
const { chromium } = require('playwright')
let pass = 0, fail = 0
const ok = (c, m, x) => { if (c) { pass++; console.log('  ✓ ' + m) } else { fail++; console.log('  ✗ ' + m + ' → ' + JSON.stringify(x ?? '').slice(0, 300)) } }
;(async () => {
  const b = await chromium.launch(); const errs = []
  const open = async (q, r = '/inventory') => { const p = await b.newPage({ viewport: { width: 1366, height: 768 } }); p.on('pageerror', e => errs.push(e.message.slice(0, 150))); await p.goto('http://localhost:8765/app.html?r=' + encodeURIComponent(r) + q); return p }

  // 1) 계정 정보 실패 — 엉뚱한 화면으로 가지 않고 「다시 받기」
  let p = await open('&proffail=5'); await p.waitForTimeout(4000)
  ok(!!(await p.$('[data-profile-failed]')) && !(await p.$('tbody tr')), '계정 정보 실패: 다시 받기 화면 (다른 화면으로 안 감)')
  await p.evaluate(() => { window.__S.READFAILALL.pm_profiles = 0 })
  await p.locator('[data-profile-failed] button', { hasText: '다시 받기' }).click(); await p.waitForTimeout(3000)
  ok(!(await p.$('[data-profile-failed]')) && await p.locator('td[data-inv-qty]').count() > 0, '다시 받기 → 원래 화면(재고현황)', p.url())
  await p.close()

  // 2) 재고 — 확인 창을 보는 사이 또 바뀌면 덮어쓰지 않음
  p = await open(''); await p.waitForTimeout(4000)
  await p.evaluate(() => { window.__S.DATA.inventory.find(r => r.id === 'iv1').qty = 130 })   // 화면은 120 · DB 는 130 (그사이 입고)
  await p.locator('td[data-inv-qty]').first().click()
  await p.locator('[data-inv-qty-input]').fill('100'); await p.keyboard.press('Enter'); await p.waitForTimeout(800)
  await p.evaluate(() => { window.__S.DATA.inventory.find(r => r.id === 'iv1').qty = 140 })   // 확인 창을 보는 사이 또 출고 · 입고
  await p.locator('button', { hasText: '100 로 덮어쓰기' }).click(); await p.waitForTimeout(1200)
  const q1 = await p.evaluate(() => window.__S.DATA.inventory.find(r => r.id === 'iv1').qty)
  ok(q1 === 140 && /방금 입고/.test(await p.locator('body').innerText()), '확인 창 사이 바뀜: 덮어쓰지 않고 알림 (140 그대로)', q1)
  // 바뀐 게 없으면 그대로 저장
  await p.reload(); await p.waitForTimeout(4000)
  await p.locator('td[data-inv-qty]').first().click()
  await p.locator('[data-inv-qty-input]').fill('90'); await p.keyboard.press('Enter'); await p.waitForTimeout(1200)
  const q2 = await p.evaluate(() => window.__S.DATA.inventory.find(r => r.id === 'iv1').qty)
  ok(q2 === 90, '바뀐 게 없으면 바로 저장 (90)', q2)

  // 3) 엑셀 — 누를 때 받아서 내려받기
  const [dl] = await Promise.all([p.waitForEvent('download', { timeout: 15000 }).catch(() => null), p.locator('button', { hasText: '엑셀' }).first().click()])
  ok(!!dl && /재고현황_/.test(dl.suggestedFilename()), '재고현황 엑셀: 누르면 받아서 내려받기', dl && dl.suggestedFilename())
  await p.close()

  // 4) 카카오 연결 확인 — 화면을 열자마자 묻지 않는다 (4초 뒤)
  p = await open('', '/flow')
  const early = []; p.on('request', r => { if (/auth\/v1\/(settings|user)/.test(r.url())) early.push(r.url()) })
  await p.waitForTimeout(2500)
  ok(early.length === 0, '카카오 확인: 첫 2.5초 안에는 요청 없음', early)
  await p.close()

  ok(errs.length === 0, '화면 오류 없음', errs)
  console.log(`pass=${pass} fail=${fail}`)
  await b.close()
})()
