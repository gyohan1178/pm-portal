// v4.297.0 — Edwards 생산관리 파트 = 메인 ASSY (황주현 12/4 후속 요청 + 교한 회신)
//   메인 ASSY 없는 줄 숨김 · 보기 / 「발주 n건」 → PO 목록 창 (펼침 · 선택 안 바뀜) / SQL 전에도 창이 뜸 / ⚙ 대응표 파트 칸 / 휴대폰 폭
const { chromium } = require('playwright')
let pass = 0, fail = 0
const ok = (c, m, x) => { if (c) { pass++; console.log('  ✓ ' + m) } else { fail++; console.log('  ✗ ' + m + ' → ' + JSON.stringify(x ?? '').slice(0, 300)) } }
const PORT = process.env.TPORT || 8765
const URL = (q) => `http://localhost:${PORT}/app.html?pt=1&edsync=1&edmain=1&eddlv=1&edsite=1&${q}&r=` + encodeURIComponent('/production/ED')
;(async () => {
  const b = await chromium.launch(); const errs = []
  const open = async (q, w = 1366, h = 768) => {
    const p = await b.newPage({ viewport: { width: w, height: h } }); p.on('pageerror', e => errs.push(e.message.slice(0, 150)))
    await p.goto(URL(q)); await p.waitForTimeout(2500); return p
  }
  const groups = (p) => p.locator('[data-ed-group]').count()

  // 1) 메인 ASSY 없는 줄 숨김 · 보기
  let p = await open('edpo=1')
  ok(/2개 숨김/.test(await p.locator('[data-ed-nomain]').innerText().catch(() => '')), '안 걸린 진행 중 줄 2개 숨김 안내')
  const g0 = await groups(p)
  await p.locator('[data-ed-nomain-toggle]').click(); await p.waitForTimeout(300)
  ok(await groups(p) === g0 + 2, '「보기」 누르면 숨긴 호기 2개가 나옴', [g0, await groups(p)])
  await p.locator('[data-ed-nomain-toggle]').click(); await p.waitForTimeout(300)
  ok(await groups(p) === g0, '「숨기기」 누르면 다시 숨김')

  // 2) 「발주 n건」 → PO 목록 창 · 호기 줄은 접힌 그대로
  const parts0 = await p.locator('[data-ed-part]').count()
  await p.locator('[data-ed-group] [data-ed-pos-open]').first().click(); await p.waitForTimeout(800)
  ok(await p.locator('[data-ed-pos-modal]').count() === 1, '발주 n건 → PO 목록 창')
  ok(await p.locator('[data-ed-pos-row]').count() === 3, 'PO 3줄 (파트마다)', await p.locator('[data-ed-pos-row]').count())
  const txt = await p.locator('[data-ed-pos-modal]').innerText()
  ok(/NKB943073/.test(txt) && /3\/3/.test(txt) && /메인 ASSY 품번/.test(txt), 'PO번호 · 품목(납품 끝/전체) · 메인 ASSY · 근거', txt.slice(0, 200))
  ok(await p.locator('[data-ed-part]').count() === parts0, '누를 때 호기 줄이 펼쳐지지 않음')
  await p.locator('[data-ed-pos-modal] button', { hasText: '닫기' }).last().click(); await p.waitForTimeout(300)
  ok(await p.locator('[data-ed-pos-modal]').count() === 0, '닫기로 닫힘')
  // 파트 줄의 「○○○ 외 n」 — 줄 선택이 바뀌지 않음
  await p.locator('[data-ed-openall]').click(); await p.waitForTimeout(300)
  const sel0 = await p.locator('[data-ed-part] input[type=checkbox]:checked').count()
  await p.locator('[data-ed-part] [data-ed-pos-open]').first().click(); await p.waitForTimeout(600)
  ok(await p.locator('[data-ed-pos-modal]').count() === 1, '파트 줄 발주번호 → PO 목록 창')
  ok(await p.locator('[data-ed-part] input[type=checkbox]:checked').count() === sel0, '줄 선택은 그대로')
  await p.close()

  // 3) SQL 전 (pm_ed_po_list 없음) — 창은 뜨고 진행 중 발주번호만
  p = await open('edpo=nosql')
  await p.locator('[data-ed-group] [data-ed-pos-open]').first().click(); await p.waitForTimeout(1200)
  ok(/실행 전/.test(await p.locator('[data-ed-pos-modal]').innerText().catch(() => '')), 'SQL 전 — 안내와 함께 창이 뜸')
  await p.close()

  // 4) ⚙ 대응표 파트 칸 (비우면 이름과 같게)
  p = await open('edpo=1')
  await p.locator('button[title^="호기 한 줄을 메인 ASSY"]').click(); await p.waitForTimeout(400)
  ok(await p.locator('[data-main-assy-modal] th', { hasText: '파트' }).count() === 1, '대응표에 파트 칸')
  const vals = await p.locator('[data-main-part]').evaluateAll(es => es.map(e => [e.value, e.placeholder]))
  ok(vals[0][0] === '' && vals[0][1] === 'NKB943,973', '파트가 비면 이름과 같게 (칸에 이름이 흐리게)', vals)
  await p.close()

  // 5) 휴대폰 폭
  p = await open('edpo=1&asdept=영업', 375, 812)
  ok(await p.evaluate(() => document.documentElement.scrollWidth) <= 375, '375 폭에서 가로로 넘치지 않음')
  await p.close()

  ok(!errs.length, '화면 오류 없음', errs)
  await b.close()
  console.log(`t155 통과 ${pass} · 실패 ${fail}`); process.exit(fail ? 1 : 0)
})()
