// 경영 대시보드 (v4.316.0 · 예전 매출 대시보드) — 수주대장 매출 · 이카운트 매입 · 고객사 / 기간 필터 · 함수 없을 때 안내
//   예시(?dash=1): ED 11억 완료 + 5억 예정 = 16억 / AX 0.7억 × 11 = 7.7억 → 매출 23.7억
//                  매입 에드워드 6.6 + 엑셀리스 5.5 + 예정 3 + 하네스 1.1 = 16.2억 → 매입률 68%
const {chromium}=require('playwright');
const base='http://localhost:8765/app.html';
let pass=0, fail=0; const ok=(c,m,x)=>{ if(c){pass++;console.log('  ✓',m)} else {fail++;console.log('  ✗',m, x===undefined?'':'→ '+JSON.stringify(x))} };
const txt=(p)=>p.evaluate(()=>document.querySelector('main').innerText.replace(/\s+/g,' '));
(async()=>{const b=await chromium.launch();
 const p=await b.newPage({viewport:{width:1366,height:768}});const errs=[];p.on('pageerror',e=>errs.push(e.message));
 await p.clock.setFixedTime(new Date('2026-12-11T09:00:00+09:00'));
 await p.goto(`${base}?dash=1&r=${encodeURIComponent('/sales')}`); await p.waitForTimeout(2500);
 await p.evaluate(()=>localStorage.removeItem('salesDash.v2'));
 let t=await txt(p);
 ok(/경영 대시보드/.test(t),'제목');
 ok(!/🎯 관제탑|What-if/.test(t),'분석 탭 버튼 없음');
 ok(/매출 23\.7억 \(예정 5\.0 포함\), 자재 매입 16\.2억 \(예정 3\.0 포함\) · 매입률 68%/.test(t),'종합 한 줄 요약',t.slice(0,400));
 ok(/하네스 공통/.test(t)&&/이익이 아닙니다/.test(t),'하네스 공통 따로 · 이익 아님 안내');
 ok(/12월은 진행 중/.test(t),'이번 달 진행 중 안내');
 ok(/단가가 없는 수주 줄 3줄/.test(t),'단가 없는 줄 수');
 ok(/예정 중 1\.0억은 납기가 이미 지났는데/.test(t),'납기 지난 미납 안내 (이번 달로 옮김)');
 await p.getByRole('button',{name:'AXCELIS'}).first().click(); await p.waitForTimeout(300); t=await txt(p);
 ok(/AXCELIS — 매출 7\.7억, 자재 매입 8\.5억/.test(t),'고객사 AXCELIS 만',t.slice(0,400));
 ok(/하네스 공통 매입은 빠집니다/.test(t),'한 고객사일 때 하네스 빠짐 안내');
 await p.getByRole('button',{name:'상반기'}).click(); await p.waitForTimeout(300); t=await txt(p);
 ok(/2026년 1월~6월 · AXCELIS — 매출 4\.2억, 자재 매입 3\.0억 · 매입률 71%/.test(t),'기간 상반기',t.slice(0,400));
 await p.getByRole('button',{name:'매출',exact:true}).click(); await p.waitForTimeout(300); t=await txt(p);
 ok(/고객사 × 월 매출/.test(t),'매출 보기 — 고객사 × 월 표');
 await p.getByRole('button',{name:'전체',exact:true}).click(); await p.getByRole('button',{name:'연간'}).click(); await p.waitForTimeout(300); t=await txt(p);
 ok(/매출 23\.7억 \(완료 18\.7 · 예정 5\.0\) · 가장 큰 곳 Edwards 68%/.test(t),'매출 보기 — 전체 연간',t.slice(0,400));
 await p.getByRole('button',{name:'매입',exact:true}).click(); await p.waitForTimeout(300); t=await txt(p);
 ok(/자재 매입 16\.2억 \(확정 13\.2 · 예정 3\.0\)/.test(t),'매입 보기',t.slice(0,400));
 const sw=await p.evaluate(()=>{const m=document.querySelector('main');return m.scrollWidth-m.clientWidth}); ok(sw<=1,'1366 가로 넘침 없음',sw);
 // 다시 열면 고른 보기(매입) · 고객사 기억, 기간은 연간으로
 await p.reload(); await p.waitForTimeout(2000); t=await txt(p); ok(/2026년 연간 · 전체 고객사 — 자재 매입/.test(t),'보기 기억 · 기간은 기억 안 함',t.slice(0,300));
 ok(errs.length===0,'오류 없음',errs); await p.close();
 // SQL 안 돌렸을 때 — 함수 없음 안내 · 화면은 살아 있음
 const q=await b.newPage({viewport:{width:1366,height:768}});const e2=[];q.on('pageerror',e=>e2.push(e.message));
 await q.goto(`${base}?r=${encodeURIComponent('/sales')}`); await q.waitForTimeout(2500); t=await txt(q);
 ok(/매출대시보드_수주대장월별_반영_261211\.sql 을 먼저 실행/.test(t),'함수 없을 때 SQL 안내',t.slice(0,300)); ok(e2.length===0,'오류 없음',e2);
 console.log(`\n${pass}/${pass+fail} 통과`); await b.close(); process.exit(fail?1:0)})();
