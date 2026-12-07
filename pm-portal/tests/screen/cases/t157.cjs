// v4.307.0 — 카카오 연결 필수(스위치) · 연결 뒤 부서 · 이름 확인 · 관리자 정정 반영
const { chromium } = require('playwright')
let pass = 0, fail = 0
const ok = (c, m, x) => { if (c) { pass++; console.log('  ✓ ' + m) } else { fail++; console.log('  ✗ ' + m + ' → ' + JSON.stringify(x ?? '').slice(0, 300)) } }
;(async () => {
  const b = await chromium.launch(); const errs = []
  const open = async (q, r = '/flow', w = 1366) => {
    const p = await b.newPage({ viewport: { width: w, height: w < 500 ? 812 : 768 } })
    p.on('pageerror', e => errs.push(e.message.slice(0, 150)))
    await p.route('http://x/auth/v1/settings', r2 => r2.fulfill({ contentType: 'application/json', body: JSON.stringify({ external: { kakao: true } }) }))
    await p.goto('http://localhost:8765/app.html?r=' + encodeURIComponent(r) + q); return p
  }
  const S = (p, f) => p.evaluate(f)

  // 1) 스위치 꺼짐 — 예전 그대로 (4초 뒤 · 「오늘은 나중에」 있음)
  let p = await open('&kakaoid=0'); await p.waitForTimeout(2000)
  ok(!(await p.$('[data-kakao-prompt]')), '스위치 꺼짐: 2초 안에는 안 뜸')
  await p.waitForTimeout(3500)
  ok(await p.$('[data-kakao-prompt][data-kakao-required="0"]') && await p.$('[data-kakao-prompt-later]'), '스위치 꺼짐: 4초 뒤 안내 · 「오늘은 나중에」 있음')
  await p.close()

  // 2) 스위치 켜짐 · 미연결 — 「나중에」 없음 · 로그아웃만 · 연결 누르면 카카오로
  p = await open('&kakaoid=0&kakaoreq=1'); await p.waitForTimeout(2500)
  ok(await p.$('[data-kakao-prompt][data-kakao-required="1"]') && !(await p.$('[data-kakao-prompt-later]')) && await p.$('[data-kakao-prompt-logout]'), '필수: 「나중에」 없이 연결 · 로그아웃만')
  await p.keyboard.press('Escape'); await p.waitForTimeout(300)
  ok(!!(await p.$('[data-kakao-prompt]')), '필수: Esc 로 안 닫힘')
  ok(await S(p, () => document.activeElement?.id) === 'kakao-prompt-t', '필수: 포커스가 제목에 (로그아웃 아님)', await S(p, () => document.activeElement?.outerHTML?.slice(0, 80)))
  for (let i = 0; i < 6; i++) await p.keyboard.press('Tab')
  ok(await S(p, () => !!document.activeElement?.closest('[data-kakao-prompt]')), '필수: Tab 을 눌러도 창 밖으로 안 나감')
  await p.focus('#kakao-prompt-t')
  await p.keyboard.press('Enter'); await p.waitForTimeout(300)
  ok(!!(await p.$('[data-kakao-prompt]')) && await S(p, () => !window.__S.SIGNED_OUT), '필수: Enter 눌러도 로그아웃 안 됨')
  await p.click('[data-kakao-prompt-go]'); await p.waitForTimeout(800)
  ok(await S(p, () => window.__S.LINKCALL) === 1, '연결하기 → 카카오 연결 시작', await S(p, () => window.__S.LINKCALL))
  await p.close()

  // 3) 연결됨 — 4초째 부서 · 이름 확인 → 맞습니다 → 기록
  p = await open('&kakaoid=1&kakaoreq=1'); await p.waitForTimeout(2500)
  ok(!(await p.$('[data-profile-check]')), '연결됨: 2.5초엔 아직 안 뜸 (첫 화면 뒤에)')
  await p.waitForTimeout(2000)
  ok(!(await p.$('[data-kakao-prompt]')) && await p.$('[data-profile-check]'), '연결됨: 연결 안내 대신 부서 · 이름 확인')
  ok((await p.textContent('[data-check-name]')) === '김교한' && (await p.textContent('[data-check-dept]')) === '구매자재', '확인 창: 지금 이름 · 부서', [await p.textContent('[data-check-name]'), await p.textContent('[data-check-dept]')])
  ok(await S(p, () => document.activeElement?.id) === 'profile-check-t', '확인 창: 포커스가 제목에 (맞습니다 아님)')
  await p.click('[data-check-ok]'); await p.waitForTimeout(800)
  const r1 = await S(p, () => window.__S.DATA.pm_profile_check)
  ok(!(await p.$('[data-profile-check]')) && r1.length === 1 && r1[0].ok === true && r1[0].user_id === 'u1', '맞습니다 → 기록 1줄 (ok)', r1)
  ok(await S(p, () => localStorage.getItem('pm_profile_checked_u1')) === '1', '확인 끝 → 이 PC 에 표시 (다음부터 안 물음)')
  await p.close()

  // 3-2) 저장 실패 → 「다음에 하기」로 빠져나감
  p = await open('&kakaoid=1&kakaoreq=1'); await p.waitForTimeout(4500)
  ok(!(await p.$('[data-check-later]')), '실패 전엔 「다음에 하기」 없음')
  await S(p, () => { window.__S.FAIL['pm_profile_check:insert'] = 'network' })
  await p.click('[data-check-ok]'); await p.waitForTimeout(800)
  ok(!!(await p.$('[data-profile-check]')) && !!(await p.$('[data-check-later]')), '저장 실패 → 창 그대로 · 「다음에 하기」 보임')
  await p.click('[data-check-later]'); await p.waitForTimeout(300)
  ok(!(await p.$('[data-profile-check]')) && await S(p, () => localStorage.getItem('pm_profile_checked_u1')) !== '1', '다음에 하기 → 닫힘 · 다음 접속 때 다시 물음')
  await p.close()

  // 4) 틀려요 → 고칠 이름 · 부서 → 관리자에게 (휴대폰 폭)
  p = await open('&kakaoid=1&kakaoreq=1', '/flow', 375); await p.waitForTimeout(4500)
  await p.click('[data-check-wrong]')
  await p.click('[data-check-send]'); await p.waitForTimeout(500)
  ok(!!(await p.$('[data-profile-check]')) && (await S(p, () => window.__S.DATA.pm_profile_check)).length === 0, '바뀐 것 없이 보내기 → 막음')
  await p.fill('[data-check-want-name]', '김교환'); await p.selectOption('[data-check-want-dept]', '영업')
  const sw = await S(p, () => document.documentElement.scrollWidth)
  ok(sw <= 375, '휴대폰 폭: 가로 넘침 없음', sw)
  await p.click('[data-check-send]'); await p.waitForTimeout(800)
  const r2 = await S(p, () => window.__S.DATA.pm_profile_check)
  ok(!(await p.$('[data-profile-check]')) && r2[0]?.ok === false && r2[0]?.want_name === '김교환' && r2[0]?.want_dept === '영업', '틀려요 → 정정 요청 저장', r2)
  await p.close()

  // 4-2) 부서만 바꿈 → 이름은 null (그대로) 로 저장
  p = await open('&kakaoid=1&kakaoreq=1'); await p.waitForTimeout(4500)
  await p.click('[data-check-wrong]'); await p.selectOption('[data-check-want-dept]', '품질')
  await p.click('[data-check-send]'); await p.waitForTimeout(800)
  const r3 = await S(p, () => window.__S.DATA.pm_profile_check)
  ok(r3[0]?.want_name === null && r3[0]?.want_dept === '품질', '부서만 → 이름 칸 비움 · 부서만 요청', r3)
  await p.close()

  // 4-3) 목록에 없는 부서 — 지금 부서가 고를 칸에 그대로 보임
  p = await open('&kakaoid=1&kakaoreq=1&me=' + encodeURIComponent(JSON.stringify({ dept: '지원본부' }))); await p.waitForTimeout(4500)
  await p.click('[data-check-wrong]').catch(() => {})
  ok(await p.$eval('[data-check-want-dept]', (e) => e.value).catch(() => '') === '지원본부', '목록에 없는 부서도 그대로 선택돼 있음')
  await p.close()

  // 4-4) 확인 끝낸 PC — 서버에 안 묻는다
  p = await open('&kakaoid=1&kakaoreq=1'); await S(p, () => localStorage.setItem('pm_profile_checked_u1', '1')); await p.reload(); await p.waitForTimeout(5000)
  ok(!(await p.$('[data-profile-check]')), '확인 끝낸 PC: 다시 안 물음')
  await S(p, () => localStorage.removeItem('pm_profile_checked_u1'))
  await p.close()

  // 5) 확인 표 없음(SQL 전) — 막지 않는다
  p = await open('&kakaoid=1&kakaoreq=1&nochk=1'); await p.waitForTimeout(5000)
  ok(!(await p.$('[data-profile-check]')) && !(await p.$('[data-kakao-prompt]')), 'SQL 전: 확인 창 안 뜸')
  await p.close()

  // 6) 현장 계정 — 스위치가 켜져도 안 막음
  p = await open('&kakaoid=0&kakaoreq=1&me=' + encodeURIComponent(JSON.stringify({ role: 'field_edit' }))); await p.waitForTimeout(2500)
  ok(!(await p.$('[data-kakao-prompt]')), '현장 계정: 안 막음')
  await p.close()

  // 7-0) 관리자 — 부서를 「없음」으로만 요청 → 이름은 안 바뀜
  p = await open('&chkseed=2', '/users'); await p.waitForTimeout(2500)
  await p.click('button:has-text("활성")').catch(() => {}); await p.waitForTimeout(500)
  await p.click('[data-fix-apply]').catch(() => {}); await p.waitForTimeout(1000)
  const me0 = await S(p, () => window.__S.DATA.pm_profiles.find(x => x.id === 'u1'))
  ok(me0.name === '김교한' && me0.dept == null, '부서만(없음) 반영 → 이름 그대로 · 부서 비움', [me0.name, me0.dept])
  await p.close()

  // 7) 관리자 — 정정 요청 반영
  p = await open('&chkseed=1', '/users'); await p.waitForTimeout(2500)
  await p.click('button:has-text("활성")').catch(() => {}); await p.waitForTimeout(500)
  ok(!!(await p.$('[data-fix-box]')) && /김교한2/.test(await p.textContent('[data-fix-box]').catch(() => '')), '회원 관리: 정정 요청 1건 보임')
  await p.click('[data-fix-apply]').catch(() => {}); await p.waitForTimeout(1000)
  const me = await S(p, () => window.__S.DATA.pm_profiles.find(x => x.id === 'u1'))
  const c = await S(p, () => window.__S.DATA.pm_profile_check[0])
  ok(me.name === '김교한2' && me.dept === '영업' && !!c.done_at && !(await p.$('[data-fix-box]')), '반영 → 이름 · 부서 바뀜 · 요청 닫힘', [me.name, me.dept, c.done_at])
  await p.close()

  ok(errs.length === 0, '화면 오류 없음', errs)
  console.log(`pass=${pass} fail=${fail}`)
  await b.close()
})()
