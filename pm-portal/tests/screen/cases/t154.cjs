// v4.296.0 — Edwards 생산관리 현장 공유 (황주현 12/3 요청서 3~6번)
//   3 현장작업일 저장 · 이력 · 「변경됨」 / 4 A4 출력 / 5 파트 칩 · 기간 · 현장용 보기(기본) / 6 권한(영업 · 제조) / SQL 전에도 화면이 돈다
const { chromium } = require('playwright')
let pass = 0, fail = 0
const ok = (c, m, x) => { if (c) { pass++; console.log('  ✓ ' + m) } else { fail++; console.log('  ✗ ' + m + ' → ' + JSON.stringify(x ?? '').slice(0, 300)) } }
const PORT = process.env.TPORT || 8765
const URL = (q) => `http://localhost:${PORT}/app.html?pt=1&edsync=1&edmain=1&eddlv=1&${q}&r=` + encodeURIComponent('/production/ED')
;(async () => {
  const b = await chromium.launch(); const errs = []
  const open = async (q, w = 1366, h = 768) => {
    const p = await b.newPage({ viewport: { width: w, height: h } }); p.on('pageerror', e => errs.push(e.message.slice(0, 150)))
    await p.goto(URL(q)); await p.waitForTimeout(2500)
    // v4.297.0 — 메인 ASSY 발주에 안 걸린 줄(가짜 데이터의 Nova PPM · BLENDER BOX)은 숨겨지므로 이 시험에선 펼쳐 둔다
    if (await p.locator('[data-ed-nomain-toggle]').count()) { await p.locator('[data-ed-nomain-toggle]').click(); await p.waitForTimeout(300) }
    return p
  }
  const writes = (p, re) => p.evaluate((s) => (window.__S.WRITES || []).filter(w => new RegExp(s).test(JSON.stringify(w))).length, re)

  // 1) 관리자 — 칩 · 기간 · 현장작업일 저장 · 변경됨 · 출력
  let p = await open('edsite=1')
  ok(await p.locator('[data-ed-filters]').count() === 1, '조건 줄이 보임')
  ok(await p.locator('[data-ed-chip]').count() > 1, '파트 칩이 보임', await p.locator('[data-ed-chip]').count())
  ok(await p.locator('[data-ed-changed]').count() > 0, '3일 안에 납기가 바뀐 줄에 「변경됨」')
  ok(/관리자/.test(await p.locator('[data-ed-role]').innerText().catch(() => '')), '권한 문구 = 관리자')
  const sw = await p.evaluate(() => document.documentElement.scrollWidth)
  ok(sw <= 1366, '1366 폭에서 가로로 넘치지 않음', sw)
  // 현장작업일 입력 (거꾸로 넣으면 바로잡힘)
  const cell = p.locator('[data-ed-site]').first()
  await cell.click(); await p.waitForTimeout(400)
  ok(await p.locator('[data-site-modal]').count() === 1, '현장작업 칸 → 입력 창')
  await p.locator('[data-site-start]').fill('2026-12-20'); await p.locator('[data-site-end]').fill('2026-12-18')
  await p.locator('[data-site-save]').click(); await p.waitForTimeout(1200)
  const saved = await p.evaluate(() => (window.__S.DATA.pm_ed_site_work || []).map(x => [x.start_date, x.end_date]))
  ok(saved.some(([a, e]) => a === '2026-12-18' && e === '2026-12-20'), '저장됨 · 거꾸로 넣은 날짜는 바로잡힘', saved)
  // 이번 주 · 칩
  await p.locator('[data-ed-seg="period:this"]').click(); await p.waitForTimeout(400)
  ok(await p.locator('[data-ed-seg="period:this"]').evaluate(e => e.className.includes('bg-white')), '「이번 주」 켜짐')
  await p.locator('[data-ed-seg="period:all"]').click(); await p.waitForTimeout(300)
  const firstChip = await p.locator('[data-ed-chip]').nth(1).getAttribute('data-ed-chip')
  await p.locator('[data-ed-chip]').nth(1).click(); await p.waitForTimeout(400)
  const mem = await p.evaluate(() => localStorage.getItem('pm.edFilter.v2'))
  ok(mem && mem.includes(firstChip), '고른 칩을 기억함', mem)
  // 출력
  await p.evaluate(() => { window.print = () => { window.__printed = (window.__printed || 0) + 1 } })
  await p.locator('[data-ed-print]').click(); await p.waitForTimeout(500)
  ok(await p.locator('[data-edp-sheet]').count() === 1, '🖨 A4 출력 → 출력 내용이 만들어짐')
  ok(await p.evaluate(() => window.__printed) === 1, '인쇄 창 호출')
  await p.screenshot({ path: 't154_1366.png' })
  await p.close()

  // 2) 기본 보기 — 기억한 칩이 없으면 ⭐ 기본(MFM만)이 걸림
  p = await open('edsite=def')
  ok(await p.evaluate(() => (localStorage.getItem('pm.edFilter.v2') || '').includes('MFM')), '처음 들어오면 ⭐ 기본 보기(MFM만)가 걸림')
  await p.close()

  // 3) 영업 — 현장작업일만
  p = await open('edsite=1&asdept=영업')
  ok(/영업/.test(await p.locator('[data-ed-role]').innerText().catch(() => '')), '권한 문구 = 영업')
  ok(await p.locator('button', { hasText: '호기 추가' }).count() === 0, '영업: 「+ 호기 추가」 없음')
  const w0 = await writes(p, '"production"')
  await p.locator('[data-ed-site]').first().click(); await p.waitForTimeout(400)
  ok(await p.locator('[data-site-modal]').count() === 1, '영업: 현장작업 입력 창은 열림')
  await p.close()

  // 4) 제조 — 조회 · 출력만
  p = await open('edsite=1&asdept=제조')
  ok(/조회/.test(await p.locator('[data-ed-role]').innerText().catch(() => '')), '권한 문구 = 조회 · 출력만')
  await p.locator('[data-ed-site]').first().click(); await p.waitForTimeout(400)
  ok(await p.locator('[data-site-modal]').count() === 0, '제조: 현장작업 입력 창 안 열림')
  ok(await p.locator('[data-ed-print]').count() === 1, '제조: 🖨 A4 출력은 있음')
  ok(await writes(p, '"production"|pm_ed_site_work') === 0, '제조: 아무것도 쓰지 않음')
  await p.close()

  // 5) SQL 전 — 화면은 돈다
  p = await open('edsite=nosql')
  ok(await p.locator('[data-ed-filters]').count() === 1, 'SQL 전에도 화면이 뜸')
  ok(/실행 전/.test(await p.locator('[data-ed-site]').first().getAttribute('title').catch(() => '')), 'SQL 전: 현장작업 칸에 「SQL 실행 전」 안내')
  await p.close()

  // 6) 휴대폰 폭
  p = await open('edsite=1', 375, 812)
  const sw2 = await p.evaluate(() => document.documentElement.scrollWidth)
  ok(sw2 <= 375, '375 폭에서 가로로 넘치지 않음', sw2)
  await p.close()

  ok(errs.length === 0, '화면 오류 없음', errs)
  console.log(`통과 ${pass} · 실패 ${fail}`)
  await b.close(); process.exit(fail ? 1 : 0)
})()
