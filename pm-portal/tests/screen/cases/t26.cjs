// 경영 대시보드 (v4.317.0 목업 v3) — 맨 위 매출 · 자재 매입 · 고객사별 표(납기 지남 칸) · 월별 2 보기 · 함수 없을 때 안내
//   예시(?dash=1): ED 11억 완료 + 5억 예정 = 16억 / AX 0.7억 × 11 = 7.7억 → 매출 23.7억
//                  매입 에드워드 6.6 + 엑셀리스 5.5 + 예정 3 + 하네스 1.1 = 16.2억 → 자재 매입률 68%
const {chromium}=require('playwright');
const base='http://localhost:8765/app.html';
let pass=0, fail=0; const ok=(c,m,x)=>{ if(c){pass++;console.log('  ✓',m)} else {fail++;console.log('  ✗',m, x===undefined?'':'→ '+JSON.stringify(x))} };
const txt=(p)=>p.evaluate(()=>document.querySelector('main').innerText.replace(/\s+/g,' '));
(async()=>{const b=await chromium.launch();
 const p=await b.newPage({viewport:{width:1366,height:768}});const errs=[];p.on('pageerror',e=>errs.push(e.message));
 await p.clock.setFixedTime(new Date('2026-12-11T09:00:00+09:00'));
 await p.goto(`${base}?dash=1&r=${encodeURIComponent('/sales')}`); await p.waitForTimeout(2500);
 await p.evaluate(()=>localStorage.removeItem('salesDash.v3'));
 const hero=()=>p.evaluate(()=>document.querySelector('[data-hero]').innerText.replace(/\s+/g,' '));
 const rows=()=>p.evaluate(()=>[...document.querySelectorAll('main table tr')].map(r=>r.innerText.replace(/\s+/g,' ')));
 let t=await txt(p), h=await hero(), r=await rows();
 ok(/경영 대시보드/.test(t)&&/회사 전체 매출이 아닙니다/.test(t),'제목 · 범위 안내');
 ok(!/🎯 관제탑|What-if/.test(t),'분석 탭 버튼 없음');
 ok(/23\.7억/.test(h)&&/완료 18\.7억/.test(h)&&/남은 예정 5\.0억/.test(h)&&/납기 지났는데 안 나감 1\.0억/.test(h),'맨 위 매출 (완료 + 남은 예정 · 납기 지남)',h);
 ok(/자재 매입 \(예정 포함\) 16\.2억/.test(h)&&/자재 매입률 68%/.test(h)&&/하네스 공통 1\.1억 포함/.test(h),'자재 매입 · 자재 매입률',h);
 ok(r[0]==='고객사 매출 완료 남은 예정 그중 납기 지남 매출 합계 비중 자재 매입 자재 매입률','표 머리 — 납기 지남 칸 따로',r[0]);
 ok(r[1]==='Edwards 11.0 5.0 1.0 16.0 68% 6.6 41%'&&r[2]==='AXCELIS 7.7 — — 7.7 32% 8.5 110%','고객사 줄',r);
 ok(/하네스 공통/.test(r[3])&&r[4]==='합계 18.7 5.0 1.0 23.7 100% 16.2 68%','하네스 공통 · 합계 줄',r);
 ok(/이익이 아닙니다/.test(t)&&/12월은 진행 중/.test(t)&&/단가가 없는 수주 줄 3줄/.test(t),'안내 (이익 아님 · 진행 중 · 단가 없음)');
 await p.getByRole('button',{name:'AXCELIS'}).first().click(); await p.waitForTimeout(300); h=await hero(); t=await txt(p);
 ok(/AXCELIS 매출/.test(h)&&/7\.7억/.test(h)&&/8\.5억/.test(h),'고객사 AXCELIS 만',h);
 ok(/하네스 공통 매입은 빠집니다/.test(t),'한 고객사일 때 하네스 빠짐 안내');
 await p.getByRole('button',{name:'상반기'}).click(); await p.waitForTimeout(300); h=await hero();
 ok(/2026년 1월~6월 · AXCELIS/.test(h)&&/4\.2억/.test(h)&&/3\.0억/.test(h)&&/71%/.test(h),'기간 상반기',h);
 await p.getByRole('button',{name:'매출 고객사별'}).click(); await p.waitForTimeout(300);
 await p.getByRole('button',{name:'전체',exact:true}).click(); await p.getByRole('button',{name:'연간'}).click(); await p.waitForTimeout(300);
 const mrows=await p.evaluate(()=>[...document.querySelectorAll('[data-monthly] tbody tr')].map(r=>r.cells[0].innerText.trim())); ok(mrows.join(',')==='Edwards,AXCELIS','월별 — 매출 고객사별 보기 (월별 표 줄)',mrows);
 await p.getByRole('button',{name:'매출 vs 자재 매입'}).click(); await p.waitForTimeout(300);
 const m2=await p.evaluate(()=>[...document.querySelectorAll('[data-monthly] tbody tr')].map(r=>r.innerText.replace(/\s+/g,' '))); ok(m2.length===3&&/^매출 .* 23\.7$/.test(m2[0])&&/^자재 매입 .* 16\.2$/.test(m2[1])&&/68%$/.test(m2[2]),'월별 표 — 매출 · 자재 매입 · 자재 매입률',m2);
 await p.getByRole('button',{name:'매출 고객사별'}).click(); await p.waitForTimeout(300);
 const sw=await p.evaluate(()=>{const m=document.querySelector('main');return m.scrollWidth-m.clientWidth}); ok(sw<=1,'1366 가로 넘침 없음',sw);
 // 다시 열면 고른 차트 보기 · 고객사 기억, 기간은 연간으로
 await p.reload(); await p.waitForTimeout(2000); h=await hero();
 const on=await p.evaluate(()=>[...document.querySelectorAll('main button')].find(b=>b.innerText.trim()==='매출 고객사별').className.includes('bg-white'));
 ok(on&&/2026년 연간 · 주요 고객사/.test(h),'보기 기억 · 기간은 기억 안 함',h);
 ok(errs.length===0,'오류 없음',errs); await p.close();
 // SQL 안 돌렸을 때 — 함수 없음 안내 · 화면은 살아 있음
 const q=await b.newPage({viewport:{width:1366,height:768}});const e2=[];q.on('pageerror',e=>e2.push(e.message));
 await q.goto(`${base}?r=${encodeURIComponent('/sales')}`); await q.waitForTimeout(2500); t=await txt(q);
 ok(/매출대시보드_수주대장월별_반영_261211\.sql 을 먼저 실행/.test(t),'함수 없을 때 SQL 안내',t.slice(0,300)); ok(e2.length===0,'오류 없음',e2);
 console.log(`\n${pass}/${pass+fail} 통과`); await b.close(); process.exit(fail?1:0)})();
