// v4.289.0 — 입고 → 이카운트 구매입력 이어서
//   입고 처리가 끝나면 방금 입고한 줄로 이카운트 구매입력 창이 뜬다. 창에서 「⚡ 바로 입력」을 눌러야만 보낼 일이 쌓인다.
//   체크를 끄면 창이 뜨지 않는다 · 휴대폰 폭에서도 버튼이 보이고 가로로 넘치지 않는다.
const { chromium } = require('playwright')
let pass = 0, fail = 0
const ok = (c, m, x) => { if (c) { pass++; console.log('  ✓ ' + m) } else { fail++; console.log('  ✗ ' + m + ' → ' + JSON.stringify(x ?? '').slice(0, 300)) } }
const PORT = process.env.TPORT || 8765
;(async () => {
  const b = await chromium.launch(); const errs = []
  const open = async (w = 1366, h = 768, keep) => {
    const p = await b.newPage({ viewport: { width: w, height: h } }); p.on('pageerror', e => errs.push(e.message.slice(0, 150)))
    if (keep != null) await p.addInitScript((v) => { try { localStorage.setItem('pm.keep.inbound.ecountAfter', v) } catch {} }, keep)
    await p.goto(`http://localhost:${PORT}/app.html?r=` + encodeURIComponent('/inbound?po=po1')); await p.waitForTimeout(2500)
    // 가짜 입고 함수 — 실제처럼 입고 줄을 하나 만든다
    await p.evaluate(() => {
      const S = window.__S
      S.RPCFN.pm_process_inbound = (a) => {
        for (const l of a.p_lines) {
          const po = S.DATA.purchase_orders.find(x => x.id === l.po_id)
          S.DATA.stock_movements = S.DATA.stock_movements || []
          S.DATA.stock_movements.push({ id: 'new-' + l.po_id + '-' + S.DATA.stock_movements.length, movement_type: '입고', movement_date: a.p_date, qty: l.qty, unit_price: l.unit_price ?? po.unit_price, po_id: l.po_id, item_id: po.item_id, memo: a.p_note, customer_id: null })
        }
        return null
      }
    })
    return p
  }
  const doInbound = async (p) => {
    await p.locator('button', { hasText: /입고 처리$/ }).last().click()
    await p.waitForTimeout(2500)
  }

  // 1) 켜짐(기본) — 입고 뒤 창이 뜨고, 누르기 전엔 쌓이지 않음
  let p = await open()
  ok(await p.locator('[data-inbound-ecount-after] input').isChecked(), '기본: 「입고 뒤 이카운트 구매입력 이어서」 켜짐')
  await doInbound(p)
  const n1 = await p.evaluate(() => (window.__S.DATA.stock_movements || []).filter(r => String(r.id).startsWith('new-')).length)
  ok(n1 === 1, '입고 처리됨 (입고 줄 1)', n1)
  ok(await p.locator('[data-ecp-modal]').count() === 1, '입고 뒤 이카운트 구매입력 창이 바로 뜸')
  const lead = await p.locator('[data-ecp-lead]').innerText().catch(() => '')
  ok(/방금 입고한 1줄/.test(lead), '창 위에 「방금 입고한 1줄」 안내', lead)
  const sum = await p.locator('[data-ecp-sum="줄"]').innerText().catch(() => '')
  ok(sum.trim() === '1', '창에 방금 입고한 줄만 담김', sum)
  const jobs0 = await p.evaluate(() => (window.__S.WRITES || []).filter(w => /pm_ecount_jobs/.test(JSON.stringify(w))).length)
  ok(jobs0 === 0, '누르기 전엔 이카운트로 보낼 일이 쌓이지 않음', jobs0)
  await p.screenshot({ path: 't153_1366.png' })
  // 보내기 → 확인 창 → 쌓임
  await p.locator('[data-ecp-send]').click(); await p.waitForTimeout(500)
  ok(await p.locator('text=바로 보낼까요').count() > 0, '「⚡ 바로 입력」 → 확인 창')
  await p.locator('button', { hasText: '⚡ 보내기' }).last().click(); await p.waitForTimeout(1200)
  const jobs1 = await p.evaluate(() => (window.__S.WRITES || []).filter(w => /pm_ecount_jobs/.test(JSON.stringify(w))))
  ok(jobs1.length === 1 && /"buy"/.test(JSON.stringify(jobs1[0])), '확인 뒤 구매입력(buy) 보낼 일 1건 쌓임', jobs1)
  ok(await p.locator('[data-ecp-modal]').count() === 0, '보낸 뒤 창 닫힘')
  await p.close()

  // 2) 취소 — 아무것도 안 쌓임
  p = await open()
  await doInbound(p)
  await p.locator('[data-ecp-modal] button', { hasText: '취소' }).first().click(); await p.waitForTimeout(400)
  const jobs2 = await p.evaluate(() => (window.__S.WRITES || []).filter(w => /pm_ecount_jobs/.test(JSON.stringify(w))).length)
  ok(await p.locator('[data-ecp-modal]').count() === 0 && jobs2 === 0, '취소 → 창 닫히고 아무것도 안 쌓임', jobs2)
  await p.close()

  // 3) 꺼짐 — 창이 뜨지 않음
  p = await open(1366, 768, 'false')
  ok(!(await p.locator('[data-inbound-ecount-after] input').isChecked()), '꺼 둔 것 기억')
  await doInbound(p)
  ok(await p.locator('[data-ecp-modal]').count() === 0, '꺼져 있으면 입고 뒤 창 안 뜸')
  await p.close()

  // 4) 휴대폰 폭
  p = await open(375, 812)
  const t = await p.evaluate(() => ({ lab: !!document.querySelector('[data-inbound-ecount-after]')?.offsetParent, sw: document.querySelector('main').scrollWidth - document.querySelector('main').clientWidth }))
  ok(t.lab && t.sw <= 1, '휴대폰: 체크 보임 · 가로 넘침 없음', t)
  await doInbound(p)
  ok(await p.locator('[data-ecp-modal]').count() === 1, '휴대폰: 입고 뒤 창 뜸')
  const sendVis = await p.locator('[data-ecp-send]').isVisible()
  ok(sendVis, '휴대폰: 「⚡ 바로 입력」 버튼 보임')
  await p.screenshot({ path: 't153_375.png', fullPage: false })
  await p.close()

  ok(errs.length === 0, '화면 오류 없음', errs)
  console.log(`\n통과 ${pass} · 실패 ${fail}`)
  await b.close()
})()
