// v4.300.0 — 생산관리 품목군 색 띠 · 「🎨 품목군으로 묶기」 (12/4 교한 · 모든 고객사 통일 · 목업 B안)
//   Edwards = 파트 · AX · VM · CSK = 품번 / 평소엔 띠만 · 묶기 보기에 머리줄 / 보기는 고객사마다 기억 / 1366 · 375 폭
const { chromium } = require('playwright')
let pass = 0, fail = 0
const ok = (c, m, x) => { if (c) { pass++; console.log('  ✓ ' + m) } else { fail++; console.log('  ✗ ' + m + ' → ' + JSON.stringify(x ?? '').slice(0, 300)) } }
const PORT = process.env.TPORT || 8765
const URL = (cust, q = '') => `http://localhost:${PORT}/app.html?pt=1&prodmix=1&edsync=1&edmain=1&eddlv=1&edpo=1&edsite=1${q}&r=` + encodeURIComponent('/production/' + cust)
;(async () => {
  const b = await chromium.launch(); const errs = []
  const ctx = await b.newContext({ viewport: { width: 1366, height: 768 } })
  const open = async (cust, w = 1366, h = 768) => {
    const p = await ctx.newPage(); await p.setViewportSize({ width: w, height: h })
    p.on('pageerror', e => errs.push(cust + ': ' + e.message.slice(0, 150)))
    await p.goto(URL(cust)); await p.waitForTimeout(2500)
    return p
  }
  const sw = (p) => p.evaluate(() => document.documentElement.scrollWidth)

  // 1) Edwards — 파트별 펼침에서 줄마다 색 띠, 품목군 보기에 머리줄
  let p = await open('ED')
  if (await p.locator('[data-ed-nomain-toggle]').count()) { await p.locator('[data-ed-nomain-toggle]').click(); await p.waitForTimeout(300) }
  await p.locator('[data-ed-grouped="0"]').click(); await p.waitForTimeout(400)
  const bars = await p.locator('[data-kind-bar]').evaluateAll(es => es.map(e => e.getAttribute('data-kind-bar')))
  ok(bars.length > 0, 'ED 파트별 펼침: 줄에 색 띠', bars.length)
  ok(new Set(bars).size > 1, 'ED: 파트마다 띠 색이 다름', [...new Set(bars)])
  ok(await p.locator('[data-kind-head]').count() === 0, 'ED 평소 보기엔 머리줄 없음')
  await p.locator('[data-kind-view="1"]').click(); await p.waitForTimeout(500)
  const heads = await p.locator('[data-kind-head]').evaluateAll(es => es.map(e => e.getAttribute('data-kind-head')))
  ok(heads.length > 1, 'ED 품목군으로 묶기: 파트마다 머리줄', heads)
  ok(new Set(heads).size === heads.length, 'ED: 머리줄이 겹치지 않음', heads)
  ok(await sw(p) <= 1366, 'ED 1366 폭 가로 넘침 없음', await sw(p))
  await p.screenshot({ path: 't156_ed_1366.png' })
  await p.reload(); await p.waitForTimeout(2500)
  ok(await p.locator('[data-kind-head]').count() > 0, 'ED: 다시 들어와도 품목군 보기 기억')
  await p.locator('[data-ed-grouped="1"]').click(); await p.waitForTimeout(400)
  ok(await p.locator('[data-kind-head]').count() === 0 && await p.locator('[data-ed-group]').count() > 0, 'ED: 「호기로 묶기」로 돌아가면 머리줄 없어지고 호기 줄')
  await p.close()

  // 2) AX · VM · CSK — 품번(VM = 프로젝트)으로
  for (const [cust, want] of [['AX', 2], ['VM', 2], ['CSK', 2]]) {
    p = await open(cust)
    ok(await p.locator('[data-kind-toggle]').count() === 1, `${cust}: 보기 고르기(일정순 · 품목군) 보임`)
    ok(await p.locator('[data-kind-bar]').count() > 0, `${cust}: 평소에도 줄 왼쪽 색 띠`, await p.locator('[data-kind-bar]').count())
    ok(await p.locator('[data-kind-head]').count() === 0, `${cust}: 평소엔 머리줄 없음`)
    await p.locator('[data-kind-toggle] [data-kind-view="1"]').click(); await p.waitForTimeout(500)
    const hs = await p.locator('[data-kind-head]').evaluateAll(es => es.map(e => e.getAttribute('data-kind-head')))
    ok(hs.length >= want, `${cust}: 품목군 머리줄 ${want}개 이상`, hs)
    ok(await sw(p) <= 1366, `${cust} 1366 폭 가로 넘침 없음`, await sw(p))
    if (cust === 'VM') ok(hs.includes('Nardo') && hs.includes('NK_IC'), 'VM: 프로젝트(Nardo · NK_IC)로 묶임', hs)
    await p.screenshot({ path: `t156_${cust.toLowerCase()}_1366.png` })
    await p.locator('[data-kind-toggle] [data-kind-view="0"]').click(); await p.waitForTimeout(300)
    ok(await p.locator('[data-kind-head]').count() === 0, `${cust}: 「일정순」으로 돌아가면 머리줄 없음`)
    await p.close()
  }

  // 3) 휴대폰 폭
  for (const cust of ['ED', 'AX']) {
    p = await open(cust, 375, 812)
    ok(await sw(p) <= 375, `${cust} 375 폭 화면 가로 넘침 없음 (표는 상자 안에서 밀림)`, await sw(p))
    await p.close()
  }

  ok(errs.length === 0, '화면 오류 없음', errs)
  console.log(`통과 ${pass} · 실패 ${fail}`)
  await b.close(); process.exit(fail ? 1 : 0)
})()
