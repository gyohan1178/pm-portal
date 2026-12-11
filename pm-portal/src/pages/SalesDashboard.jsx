import PageHead from '../components/PageHead'
import { useMemo, useState, useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'
import { SkelBar } from '../components/ux/Skeleton'
import InfoTip from '../components/ux/InfoTip'
import { downloadSheet } from '../lib/exportSheet'
import { toastError } from '../lib/toast'

// 📊 경영 대시보드 (예전 「매출 대시보드」 · v4.316.0 · 2026-12-11 교한)
//   매출 = 수주대장 (pm_order_sales_monthly) — 납품한 수량은 납품일 달 「완료」, 남은 수량은 납기 달 「예정」
//   매입 = 이카운트 구매 확정 (pm_ecount_monthly 공급가) + 발주 미입고 (pm_pending_purchase_monthly 「예정」)
//   대표님 보고용 — 고객사 · 기간 필터, 종합(매출 vs 매입) · 매출 · 매입 세 보기.
//   ⚠ 「매출 − 매입」은 이익이 아니다 (자재비만 뺀 값). 하네스 공통 매입은 고객사로 나누지 않는다.
//   색은 dataviz 검사기 통과한 순서 (2026-12-11) — 보라는 포털 주요 버튼 전용이라 고객사 색으로 안 씀.

const CUST = ['Edwards', 'AXCELIS', 'VM', 'CSK', '기타']
const COMMON = '하네스 공통'
const COLOR = { Edwards: '#257de0', AXCELIS: '#f47230', VM: '#00b894', CSK: '#f2a600', 기타: '#ee7fac', [COMMON]: '#008a17' }
const C_SALES = '#257de0', C_BUY = '#f47230'
const SALES_CS = { AX: 'AXCELIS', ED: 'Edwards', VM: 'VM', CSK: 'CSK', ETC: '기타' }
const BUY_CS = { 에드워드: 'Edwards', 엑셀리스: 'AXCELIS', VM: 'VM', CSK: 'CSK', 하네스: COMMON, 기타: '기타' }
const M = [...Array(12)].map((_, i) => `${i + 1}월`)
const PRE = [['연간', 0, 11], ['상반기', 0, 5], ['하반기', 6, 11], ['1분기', 0, 2], ['2분기', 3, 5], ['3분기', 6, 8], ['4분기', 9, 11]]
const MEM = 'salesDash.v2'   // 고객사 · 보기만 기억 (기간은 기억 안 함)

const eok = (v) => (v / 1e8).toLocaleString('ko-KR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
const pct = (a, b) => (b > 0 ? `${Math.round((a / b) * 100)}%` : '—')
const z12 = () => Array(12).fill(0)
const sum = (a) => a.reduce((x, y) => x + y, 0)

async function fetchDash(year) {
  const [s, b, p] = await Promise.all([
    supabase.rpc('pm_order_sales_monthly', { p_year: year }),
    supabase.rpc('pm_ecount_monthly', { p_year: year }),
    supabase.rpc('pm_pending_purchase_monthly', { p_year: year }),
  ])
  return {
    sales: s.data || [], salesErr: s.error?.message || null,
    buy: b.data || [], buyErr: b.error?.message || null,
    pend: p.data || [], pendErr: p.error?.message || null,
  }
}

function readMem() { try { return JSON.parse(localStorage.getItem(MEM) || '{}') } catch { return {} } }

export default function SalesDashboard() {
  const nowY = new Date().getFullYear()
  const [year, setYear] = useState(nowY)
  const [fx, setFx] = useState(1400)
  const mem = readMem()
  const [tab, setTab] = useState(['all', 'sales', 'buy'].includes(mem.tab) ? mem.tab : 'all')
  const [cs, setCs] = useState(['전체', ...CUST].includes(mem.cs) ? mem.cs : '전체')
  const [m1, setM1] = useState(0)
  const [m2, setM2] = useState(11)
  const [tip, setTip] = useState(null)
  useEffect(() => { try { localStorage.setItem(MEM, JSON.stringify({ tab, cs })) } catch { /* 저장 못 해도 화면은 그대로 */ } }, [tab, cs])

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['salesDash2', year], queryFn: () => fetchDash(year), staleTime: 5 * 60 * 1000,
  })

  const fxUse = fx > 0 ? fx : 1400   // 환율 칸을 비우면 달러 매출이 0 이 되지 않게
  const NOW = year === nowY ? new Date().getMonth() : -1
  const today = new Date()
  const todayMd = `${today.getMonth() + 1}/${today.getDate()}`

  // ── 고객사 × 월 (원) ──
  const base = useMemo(() => {
    const S = Object.fromEntries(CUST.map((k) => [k, { d: z12(), r: z12(), od: z12(), np: z12() }]))
    const P = Object.fromEntries([...CUST, COMMON].map((k) => [k, { p: z12(), pp: z12() }]))
    for (const r of data?.sales || []) {
      const k = SALES_CS[r.customer_code] || '기타', i = Number(r.m) - 1
      if (!(i >= 0 && i < 12)) continue
      const f = r.usd ? fxUse : 1
      S[k].d[i] += (Number(r.done) || 0) * f
      S[k].r[i] += (Number(r.remain) || 0) * f
      S[k].od[i] += (Number(r.overdue) || 0) * f
      S[k].np[i] += Number(r.no_price) || 0
    }
    for (const r of data?.buy || []) {
      if (Number(r.year) !== year) continue
      const k = BUY_CS[r.customer] || '기타', i = Number(r.month) - 1
      if (i >= 0 && i < 12) P[k].p[i] += Number(r.supply_amt) || 0
    }
    for (const r of data?.pend || []) {
      if (Number(r.year) !== year) continue
      const k = BUY_CS[r.customer] || '기타', i = Number(r.month) - 1
      if (i >= 0 && i < 12) P[k].pp[i] += Number(r.pending_amt) || 0
    }
    return { S, P }
  }, [data, fxUse, year])

  const v = useMemo(() => {
    const { S, P } = base
    const rng = []; for (let i = m1; i <= m2; i++) rng.push(i)
    const cl = CUST.filter((k) => cs === '전체' || cs === k)
    const bk = cs === '전체' ? [...CUST, COMMON] : [cs]
    const sD = (k) => sum(rng.map((i) => S[k].d[i])), sR = (k) => sum(rng.map((i) => S[k].r[i]))
    const bP = (k) => sum(rng.map((i) => P[k].p[i])), bPP = (k) => sum(rng.map((i) => P[k].pp[i]))
    const sd = sum(cl.map(sD)), sr = sum(cl.map(sR)), bp = sum(bk.map(bP)), bpp = sum(bk.map(bPP))
    const allS = sum(CUST.map((k) => sD(k) + sR(k)))
    const noPrice = sum(cl.map((k) => sum(rng.map((i) => S[k].np[i]))))
    const overdue = sum(cl.map((k) => sum(rng.map((i) => S[k].od[i]))))
    const shown = cl.filter((k) => sD(k) + sR(k) + bP(k) + bPP(k) > 0)   // 매출 · 매입 둘 다 0 인 고객사는 표 · 막대에서 뺀다
    return { rng, cl, shown, bk, sD, sR, bP, bPP, sd, sr, sT: sd + sr, bp, bpp, bT: bp + bpp, allS, noPrice, overdue }
  }, [base, cs, m1, m2])

  const per = m1 === 0 && m2 === 11 ? `${year}년 연간` : m1 === m2 ? `${year}년 ${M[m1]}` : `${year}년 ${M[m1]}~${M[m2]}`
  const who = cs === '전체' ? '전체 고객사' : cs
  const hasNow = NOW >= m1 && NOW <= m2
  const setRange = (a, b) => { setM1(Math.min(a, b)); setM2(Math.max(a, b)) }
  const reset = () => { setCs('전체'); setRange(0, 11) }
  const empty = !isLoading && v.sT === 0 && v.bT === 0

  // ── 보기별 계열 ──
  const isS = tab === 'sales'
  const keys = tab === 'all' ? [] : isS ? v.cl : v.bk
  const val = (k, i) => (isS ? base.S[k].d[i] + base.S[k].r[i] : base.P[k].p[i] + base.P[k].pp[i])
  const estAt = (k, i) => (isS ? base.S[k].r[i] : base.P[k].pp[i])
  const ksum = (k) => (isS ? v.sD(k) + v.sR(k) : v.bP(k) + v.bPP(k))
  const ord = [...keys].sort((a, b) => ksum(b) - ksum(a))
  const mos = v.rng.map((i) => sum(keys.map((k) => val(k, i))))
  const series = tab === 'all'
    ? [{ key: '매출', color: C_SALES, vals: v.rng.map((i) => ({ v: sum(v.cl.map((k) => base.S[k].d[i])), e: sum(v.cl.map((k) => base.S[k].r[i])) })) },
       { key: '자재 매입', color: C_BUY, vals: v.rng.map((i) => ({ v: sum(v.bk.map((k) => base.P[k].p[i])), e: sum(v.bk.map((k) => base.P[k].pp[i])) })) }]
    : keys.map((k) => ({ key: k, color: COLOR[k], vals: v.rng.map((i) => ({ v: val(k, i) - estAt(k, i), e: estAt(k, i) })) }))

  const notes = [
    <><b>매출</b> = 수주대장. 납품한 수량은 <b>납품일</b> 달에 「완료」, 아직 안 나간 수량은 <b>납기</b> 달에 「예정」으로 잡습니다. 취소 줄 · 발주 예정 PO 는 뺍니다. 달러 PO 는 위 환율({fxUse.toLocaleString()}원)로 바꿉니다.{fx <= 0 && <b className="text-rose-600"> 환율 칸이 비어 1,400원으로 계산했습니다.</b>}</>,
    <><b>매입</b> = 이카운트 구매 확정(공급가). 「예정」은 발주했지만 아직 입고 · 구매입력 전인 금액입니다.</>,
  ]
  if (hasNow) notes.push(<><b>{M[NOW]}은 진행 중</b> — 매출은 남은 예정까지, 매입은 {todayMd} 까지 입력분 + 예정입니다. 달을 마감하면 숫자가 바뀝니다.</>)
  if (tab !== 'sales') notes.push(<><b>매출 − 매입은 이익이 아닙니다.</b> 자재 매입만 뺀 값이고 인건비 · 경비 · 재고 증감은 들어 있지 않습니다.</>)
  if (tab !== 'sales' && cs === '전체') notes.push(<><b>하네스 공통</b> 매입은 여러 고객사에 같이 쓰는 자재라 고객사별로 나누지 않고 따로 보여 줍니다.</>)
  if (tab !== 'sales' && cs !== '전체') notes.push(<>{cs} 만 볼 때 <b>하네스 공통 매입은 빠집니다</b> — 그 고객사 매입률은 실제보다 낮게 보일 수 있습니다.</>)
  if (tab === 'all' && (m2 - m1 < 5 || v.bT > v.sT)) notes.push(<><b>짧은 기간의 매입률은 어긋날 수 있습니다</b> — 매입은 자재를 <b>산 달</b>, 매출은 <b>납품한 달</b>에 잡혀서, 미리 사 둔 달은 100% 를 넘기도 합니다. 흐름은 연간 · 반기로 보세요.</>)
  if (v.overdue > 0 && tab !== 'buy') notes.push(<>예정 중 <b>{eok(v.overdue)}억</b>은 <b>납기가 이미 지났는데 아직 안 나간</b> 수량입니다 — 지난 달 매출로 잡지 않고 이번 달 예정에 넣었습니다.</>)
  if (v.noPrice > 0 && tab !== 'buy') notes.push(<>단가가 없는 수주 줄 <b>{v.noPrice.toLocaleString()}줄</b>은 0원으로 잡혀 있습니다 — 수주대장에 단가를 채우면 정확해집니다.</>)

  async function exportXlsx() {
    try {
      const won = (x) => Math.round(x)
      let rows
      if (tab === 'all') {
        const row = (name, s, d, r, b) => ({ 고객사: name, '매출(원)': won(s), '완료(원)': won(d), '예정(원)': won(r), '자재 매입(원)': won(b), '매출−매입(원)': won(s - b), 매입률: s > 0 ? pct(b, s) : '—' })
        rows = v.shown.map((k) => row(k, v.sD(k) + v.sR(k), v.sD(k), v.sR(k), v.bP(k) + v.bPP(k)))
        if (cs === '전체') rows.push(row(COMMON, 0, 0, 0, v.bP(COMMON) + v.bPP(COMMON)))
        rows.push(row('합계', v.sT, v.sd, v.sr, v.bT))
      } else {
        rows = ord.map((k) => ({ 고객사: k, ...Object.fromEntries(v.rng.map((i) => [`${M[i]}(원)`, won(val(k, i))])), '합계(원)': won(ksum(k)) }))
        rows.push({ 고객사: '합계', ...Object.fromEntries(v.rng.map((i, j) => [`${M[i]}(원)`, won(mos[j])])), '합계(원)': won(sum(mos)) })
      }
      await downloadSheet({
        rows, fileName: `경영대시보드_${tab === 'all' ? '종합' : isS ? '매출' : '매입'}_${per.replace(/\s/g, '')}.xlsx`, sheetName: '경영대시보드',
        title: `경영 대시보드 — ${tab === 'all' ? '종합 (매출 · 매입)' : isS ? '매출' : '자재 매입'}`,
        meta: [['기간', per], ['고객사', who], ['단위', '원 (공급가)'], ['환율', `USD ${fxUse.toLocaleString()}원`], ['기준', '매출=수주대장 · 매입=이카운트 구매 확정 · 매출−매입은 이익 아님']],
      })
    } catch (e) { toastError('엑셀 내려받기 실패: ' + (e?.message || e)) }
  }

  const pill = (on) => `px-3 py-1.5 rounded-full text-xs font-bold border whitespace-nowrap ${on ? 'bg-slate-800 border-slate-800 text-white' : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'}`
  const card = 'bg-white rounded-xl border border-slate-200 p-4'

  return (
    <div className="p-4 max-w-[1240px] mx-auto space-y-4 print-root" onMouseLeave={() => setTip(null)}>
      <style>{`
        @media print {
          @page { size: A4 landscape; margin: 6mm; }
          aside, header, nav { display:none !important; }
          main { padding:0 !important; overflow:visible !important; }
          body { -webkit-print-color-adjust:exact; print-color-adjust:exact; }
          .no-print { display:none !important; }
          .print-root { zoom:0.78; }
          .print-root * { page-break-inside:avoid; }
        }
      `}</style>
      <PageHead crumb="분석" title="💼 경영 대시보드"
        desc={<>고객사별 · 월별 <b className="text-slate-600">매출</b>(수주대장)과 <b className="text-slate-600">자재 매입</b>(이카운트 구매 확정)을 한 화면에서 봅니다. 금액은 공급가(부가세 제외) · 단위 억 원.</>}>
        <label className="no-print flex items-center gap-1 text-xs font-semibold text-slate-600 bg-white border border-slate-200 rounded-lg px-2 py-1.5 focus-within:border-violet-400 focus-within:ring-2 focus-within:ring-violet-100">
          <span title="달러 PO(통화 USD · CCN B)에 곱하는 환율">💱 USD</span>
          <input type="number" value={fx} onChange={(e) => setFx(Number(e.target.value) || 0)} className="w-16 text-right font-mono text-slate-900 outline-none" />
          <span className="text-slate-400">원</span>
        </label>
        <select value={year} onChange={(e) => { setYear(Number(e.target.value)); setRange(0, 11) }}
          className="text-xs font-bold text-slate-900 bg-white border border-slate-200 rounded-lg px-3 py-2">
          {[nowY + 1, nowY, nowY - 1, nowY - 2].map((y) => <option key={y} value={y}>{y}년</option>)}
        </select>
        <button onClick={exportXlsx} className="no-print px-3 py-2 text-xs font-bold rounded-lg border border-slate-200 text-slate-600 bg-white hover:bg-slate-50">📥 엑셀</button>
        <button onClick={() => window.print()} className="no-print px-3 py-2 text-xs font-bold rounded-lg border border-slate-200 text-slate-600 bg-white hover:bg-slate-50">🖨️ 출력</button>
      </PageHead>

      {/* 보기 */}
      <div className="no-print inline-flex gap-1 p-1 bg-slate-100 rounded-lg">
        {[['all', '종합'], ['sales', '매출'], ['buy', '매입']].map(([k, l]) => (
          <button key={k} onClick={() => setTab(k)} className={`px-4 py-1.5 text-[13px] font-bold rounded-md ${tab === k ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}>{l}</button>
        ))}
      </div>

      {/* 필터 — 고객사 / 기간 */}
      <div className={`${card} space-y-2 no-print`}>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="w-12 text-[11.5px] font-bold text-slate-400">고객사</span>
          {['전체', ...CUST].map((k) => (
            <button key={k} onClick={() => setCs(k)} className={`${pill(cs === k)} inline-flex items-center gap-1.5`}>
              {k !== '전체' && <span className="w-2.5 h-2.5 rounded-full" style={{ background: COLOR[k] }} />}{k}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="w-12 text-[11.5px] font-bold text-slate-400">기간</span>
          {PRE.map(([n, a, b]) => <button key={n} onClick={() => setRange(a, b)} className={pill(m1 === a && m2 === b)}>{n}</button>)}
          {NOW >= 0 && <button onClick={() => setRange(NOW, NOW)} className={pill(m1 === NOW && m2 === NOW)}>이번 달</button>}
          <select value={m1} onChange={(e) => setRange(Number(e.target.value), m2)} className="ml-2 text-xs font-bold border border-slate-200 rounded-lg px-2 py-1.5">{M.map((m, i) => <option key={i} value={i}>{m}</option>)}</select>
          <span className="text-slate-400">~</span>
          <select value={m2} onChange={(e) => setRange(m1, Number(e.target.value))} className="text-xs font-bold border border-slate-200 rounded-lg px-2 py-1.5">{M.map((m, i) => <option key={i} value={i}>{m}</option>)}</select>
        </div>
      </div>

      {isLoading ? (
        <div className="space-y-3" data-skeleton>
          <SkelBar w="100%" h={46} />
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">{[0, 1, 2, 3].map((i) => <div key={i} className={card}><SkelBar w={90} h={11} /><SkelBar w={80} h={26} className="mt-2" /></div>)}</div>
          <SkelBar w="100%" h={260} />
        </div>
      ) : error ? (
        <div className={`${card} text-sm text-rose-600`}>불러오지 못했습니다 — {error.message} <button onClick={() => refetch()} className="ml-2 px-2 py-1 text-xs font-bold border border-slate-200 rounded-lg text-slate-600">다시 시도</button></div>
      ) : (
        <>
          {data?.salesErr && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              ⚠ 수주대장 매출을 못 불러왔습니다 — 지금 매출 숫자는 <b>0 으로 틀리게</b> 보입니다.{' '}
              {/pm_order_sales_monthly|PGRST202|42883|Could not find/i.test(data.salesErr) ? <>SQL <b>매출대시보드_수주대장월별_반영_261211.sql</b> 을 먼저 실행해 주세요.</> : <>다시 시도해 주세요.</>}
              <span className="text-rose-500"> ({data.salesErr})</span> <button onClick={() => refetch()} className="ml-1 underline font-bold">다시 시도</button>
            </div>
          )}
          {(data?.buyErr || data?.pendErr) && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              ⚠ 매입 자료를 못 불러왔습니다 — 매입 숫자가 <b>틀리게</b> 보입니다.
              {data.buyErr && <> 이카운트 확정: {data.buyErr}.</>}{data.pendErr && <> 입고 전 발주: {data.pendErr}.</>}
              <button onClick={() => refetch()} className="ml-1 underline font-bold">다시 시도</button>
            </div>
          )}

          {empty ? (
            <div className={`${card} text-center py-10`}>
              <p className="text-sm text-slate-500">이 조건의 매출 · 매입이 없습니다 <span className="text-slate-400">({per} · {who})</span></p>
              <button onClick={reset} className="mt-3 px-3 py-1.5 text-xs font-bold rounded-lg border border-slate-200 text-slate-600">조건 풀기</button>
            </div>
          ) : (
            <>
              {/* 한 줄 요약 */}
              <div className="bg-white rounded-xl border border-slate-200 border-l-4 border-l-violet-500 px-4 py-3 text-[14px] text-slate-800 leading-relaxed">
                {tab === 'all' ? (
                  <>
                    <b>{per} · {who}</b> — 매출 <b className="tabular-nums">{eok(v.sT)}억</b>{v.sr > 0 && <span className="text-slate-500"> (예정 {eok(v.sr)} 포함)</span>}, 자재 매입 <b className="tabular-nums">{eok(v.bT)}억</b>{v.bpp > 0 && <span className="text-slate-500"> (예정 {eok(v.bpp)} 포함)</span>} · 매입률 <b>{pct(v.bT, v.sT)}</b>
                    <div className="text-xs text-slate-400">매입률 = 자재 매입 ÷ 매출. 낮을수록 자재비 부담이 적습니다.</div>
                  </>
                ) : (
                  <>
                    <b>{per} · {who}</b> — {isS ? '매출' : '자재 매입'} <b className="tabular-nums">{eok(isS ? v.sT : v.bT)}억</b>
                    <span className="text-slate-500"> ({isS ? '완료' : '확정'} {eok(isS ? v.sd : v.bp)} · 예정 {eok(isS ? v.sr : v.bpp)})</span>
                    {cs === '전체' && ord.length > 0 && <> · 가장 큰 곳 <b>{ord[0]}</b> {pct(ksum(ord[0]), isS ? v.sT : v.bT)}</>}
                  </>
                )}
              </div>

              {/* 지표 */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                {tab === 'all' ? (
                  <>
                    <Kpi l="💼 매출" val={eok(v.sT)} n={`완료 ${eok(v.sd)} · 예정 ${eok(v.sr)}`} tip="수주대장 — 납품한 수량 × 단가(납품일 달) + 남은 수량 × 단가(납기 달). 달러는 위 환율로 바꿉니다." />
                    <Kpi l="🧾 자재 매입" val={eok(v.bT)} n={`확정 ${eok(v.bp)} · 예정 ${eok(v.bpp)}`} tip="이카운트 구매입력(공급가) + 발주했지만 아직 입고 전인 금액(입고 예정 달)." />
                    <Kpi l="➖ 매출 − 매입" val={eok(v.sT - v.bT)} n="이익 아님 · 자재비만 뺀 값" />
                    <Kpi l="📐 매입률" val={pct(v.bT, v.sT)} unit="" n={<>자재 매입 ÷ 매출{v.bT > v.sT && <span className="ml-1 px-1.5 rounded-full bg-amber-50 text-amber-700 font-bold">⚠ 시차 — 아래 안내</span>}</>} />
                  </>
                ) : (() => {
                  const tot = isS ? v.sT : v.bT, done = isS ? v.sd : v.bp, est = isS ? v.sr : v.bpp
                  const top = mos.length ? mos.indexOf(Math.max(...mos)) : 0
                  return (
                    <>
                      <Kpi l={isS ? '💼 매출' : '🧾 자재 매입'} val={eok(tot)} n={per} />
                      <Kpi l={isS ? '✅ 납품 완료' : '✅ 구매 확정'} val={eok(done)} n={`${pct(done, tot)} · ${isS ? '납품일 기준' : '이카운트'}`} />
                      <Kpi l="⏳ 예정" val={eok(est)} n={isS ? '아직 안 나간 수량 · 납기 기준' : '발주 · 입고 전'} />
                      <Kpi l="📅 월 평균" val={eok(sum(mos) / Math.max(1, mos.length))} n={`가장 큰 달 ${M[v.rng[top]]} ${eok(mos[top] || 0)}억`} />
                    </>
                  )
                })()}
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-[1fr_340px] gap-4">
                <div className={card}>
                  <div className="text-sm font-extrabold text-slate-900">{tab === 'all' ? '월별 매출 · 매입' : isS ? '월별 매출 — 고객사별' : '월별 자재 매입 — 고객사별'}</div>
                  <div className="text-[11.5px] text-slate-400 mb-2">{per} · {who} · {tab === 'all' ? '빗금 = 예정' : `진한 막대 = ${isS ? '완료' : '확정'}, 빗금 = 예정`}</div>
                  <div className="flex flex-wrap gap-3 text-xs text-slate-600 mb-1">
                    {series.map((s) => <span key={s.key} className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-sm" style={{ background: s.color }} />{s.key}</span>)}
                    <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-sm border border-slate-400" style={{ background: 'repeating-linear-gradient(45deg,#94a3b8 0 2px,#fff 2px 4px)' }} />예정</span>
                  </div>
                  <BarChartSvg series={series} months={v.rng} mode={tab === 'all' ? 'group' : 'stack'} now={NOW} onTip={setTip} />
                </div>

                <div className={card}>
                  <div className="text-sm font-extrabold text-slate-900">{tab === 'all' ? '고객사별 매입률' : '고객사별 합계'}</div>
                  <div className="text-[11.5px] text-slate-400 mb-2">{tab === 'all' ? '자재 매입 ÷ 매출 · 하네스 공통 제외' : `${per} · 큰 순`}</div>
                  {tab === 'all' ? v.shown.map((k) => {
                    const s = v.sD(k) + v.sR(k), b = v.bP(k) + v.bPP(k)
                    return (
                      <div key={k} className="grid grid-cols-[84px_1fr_48px] gap-2 items-center my-2.5">
                        <span className="text-[13px] font-bold text-slate-800 inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full" style={{ background: COLOR[k] }} />{k}</span>
                        <span className="h-3.5 bg-slate-100 rounded overflow-hidden"><span className="block h-full rounded" style={{ width: `${Math.min(100, s ? (b / s) * 100 : 0)}%`, background: COLOR[k] }} /></span>
                        <b className="text-right text-slate-800 tabular-nums">{pct(b, s)}</b>
                      </div>
                    )
                  }) : (() => {
                    const mx = Math.max(1, ...keys.map(ksum)), tot = isS ? v.sT : v.bT
                    return ord.map((k) => {
                      const e = sum(v.rng.map((i) => estAt(k, i))), t = ksum(k)
                      return (
                        <div key={k} className="grid grid-cols-[100px_1fr_64px] gap-2 items-center my-2.5">
                          <span className="text-[12.5px] font-bold text-slate-800 leading-tight"><span className="inline-block w-2.5 h-2.5 rounded-full mr-1.5" style={{ background: COLOR[k] }} />{k}<div className="text-[11px] font-semibold text-slate-400 ml-4">{pct(t, tot)}</div></span>
                          <span className="h-3.5 bg-slate-100 rounded overflow-hidden flex">
                            <span style={{ width: `${((t - e) / mx) * 100}%`, background: COLOR[k] }} />
                            <span style={{ width: `${(e / mx) * 100}%`, background: COLOR[k], opacity: 0.32 }} />
                          </span>
                          <b className="text-right text-slate-800 tabular-nums">{eok(t)}억</b>
                        </div>
                      )
                    })
                  })()}
                </div>
              </div>

              {/* 표 */}
              <div className={card}>
                <div className="text-sm font-extrabold text-slate-900">{tab === 'all' ? '고객사별 매출 · 매입' : isS ? '고객사 × 월 매출' : '고객사 × 월 자재 매입'}</div>
                <div className="text-[11.5px] text-slate-400 mb-2">{per} · 억 원{tab !== 'all' && ' · 파란 글자 = 예정이 들어 있는 칸'}</div>
                <div className="overflow-x-auto">
                  {tab === 'all' ? (
                    <table className="w-full text-[12.5px] tabular-nums">
                      <thead><tr className="bg-slate-50 text-slate-600 border-b-2 border-slate-200">
                        {['고객사', '매출', '└ 완료', '└ 예정', '자재 매입', '매출 − 매입', '매입률', '매출 비중'].map((h, i) => <th key={h} className={`px-2 py-2 font-bold whitespace-nowrap ${i ? 'text-right' : 'text-left'}`}>{h}</th>)}
                      </tr></thead>
                      <tbody className="divide-y divide-slate-100">
                        {v.shown.map((k) => {
                          const s = v.sD(k) + v.sR(k), b = v.bP(k) + v.bPP(k)
                          return (
                            <tr key={k} className="text-right text-slate-800">
                              <td className="px-2 py-2.5 text-left whitespace-nowrap"><span className="inline-block w-2.5 h-2.5 rounded-full mr-2" style={{ background: COLOR[k] }} />{k}</td>
                              <td className="px-2 font-bold">{eok(s)}</td><td className="px-2 text-slate-400">{eok(v.sD(k))}</td><td className="px-2 text-slate-400">{v.sR(k) ? eok(v.sR(k)) : '—'}</td>
                              <td className="px-2">{eok(b)}</td><td className="px-2">{eok(s - b)}</td><td className="px-2 font-bold">{pct(b, s)}</td><td className="px-2 text-slate-400">{pct(s, v.allS)}</td>
                            </tr>
                          )
                        })}
                        {cs === '전체' && (() => { const b = v.bP(COMMON) + v.bPP(COMMON); return (
                          <tr className="text-right text-slate-400 bg-slate-50/50">
                            <td className="px-2 py-2.5 text-left whitespace-nowrap"><span className="inline-block w-2.5 h-2.5 rounded-full mr-2" style={{ background: COLOR[COMMON] }} />{COMMON} <span className="ml-1 px-2 rounded-full bg-slate-100 text-[11px] font-bold">고객사 미배분</span></td>
                            <td className="px-2">—</td><td className="px-2">—</td><td className="px-2">—</td><td className="px-2 text-slate-700">{eok(b)}</td><td className="px-2 text-slate-700">−{eok(b)}</td><td className="px-2">—</td><td className="px-2">—</td>
                          </tr>) })()}
                        <tr className="text-right font-extrabold text-slate-900 bg-slate-50">
                          <td className="px-2 py-2.5 text-left">합계</td><td className="px-2">{eok(v.sT)}</td><td className="px-2">{eok(v.sd)}</td><td className="px-2">{v.sr ? eok(v.sr) : '—'}</td>
                          <td className="px-2">{eok(v.bT)}</td><td className="px-2">{eok(v.sT - v.bT)}</td><td className="px-2">{pct(v.bT, v.sT)}</td><td className="px-2">{cs === '전체' ? '100%' : pct(v.sT, v.allS)}</td>
                        </tr>
                      </tbody>
                    </table>
                  ) : (
                    <table className="w-full text-[12.5px] tabular-nums">
                      <thead><tr className="bg-slate-50 text-slate-600 border-b-2 border-slate-200">
                        <th className="px-2 py-2 text-left font-bold">고객사</th>
                        {v.rng.map((i) => <th key={i} className={`px-2 py-2 text-right font-bold whitespace-nowrap ${i === NOW ? 'bg-violet-50 text-violet-700' : ''}`}>{M[i]}</th>)}
                        <th className="px-2 py-2 text-right font-bold">합계</th><th className="px-2 py-2 text-right font-bold">비중</th>
                      </tr></thead>
                      <tbody className="divide-y divide-slate-100">
                        <tr className="text-right font-extrabold text-slate-900 bg-slate-50">
                          <td className="px-2 py-2.5 text-left">합계</td>
                          {v.rng.map((i, j) => <td key={i} className={`px-2 ${i === NOW ? 'bg-violet-50' : ''}`}>{eok(mos[j])}</td>)}
                          <td className="px-2">{eok(sum(mos))}</td><td className="px-2">100%</td>
                        </tr>
                        {ord.map((k) => (
                          <tr key={k} className={`text-right ${k === COMMON ? 'text-slate-500' : 'text-slate-800'}`}>
                            <td className="px-2 py-2.5 text-left whitespace-nowrap"><span className="inline-block w-2.5 h-2.5 rounded-full mr-2" style={{ background: COLOR[k] }} />{k}</td>
                            {v.rng.map((i) => { const x = val(k, i); return <td key={i} className={`px-2 ${estAt(k, i) ? 'text-blue-600' : ''} ${i === NOW ? 'bg-violet-50/60' : ''}`}>{x ? eok(x) : '—'}</td> })}
                            <td className="px-2 font-bold">{eok(ksum(k))}</td><td className="px-2 text-slate-400">{pct(ksum(k), isS ? v.sT : v.bT)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
                <div className="mt-3 rounded-lg border border-slate-100 bg-slate-50/70 px-3 py-2 text-[11.5px] text-slate-500 leading-relaxed space-y-0.5">
                  {notes.map((n, i) => <div key={i}>· {n}</div>)}
                </div>
              </div>
            </>
          )}
        </>
      )}

      {tip && (
        <div className="fixed z-50 pointer-events-none rounded-md bg-slate-800 px-2.5 py-1.5 text-xs text-white leading-relaxed whitespace-nowrap shadow" style={{ left: tip.x + 12, top: tip.y + 12 }}>
          <div className="text-slate-300">{tip.t}</div><div>{tip.l} <b>{tip.v}억</b></div>
        </div>
      )}
    </div>
  )
}

function Kpi({ l, val, n, unit = '억', tip }) {
  return (
    <div className="bg-white rounded-xl border border-slate-200 px-4 py-3.5">
      <div className="text-xs font-bold text-slate-400 flex items-center gap-1">{l}{tip && <InfoTip text={tip} />}</div>
      <div className="text-[26px] font-extrabold text-slate-900 mt-1 tabular-nums leading-tight">{val}{unit && <span className="text-[13px] text-slate-400 font-bold ml-1">{unit}</span>}</div>
      <div className="text-[11.5px] text-slate-400 mt-0.5">{n}</div>
    </div>
  )
}

// 막대 그래프 — 축 하나 · 진한 막대 = 완료/확정, 빗금 = 예정 · 마우스를 올리면 금액
//   mode 'stack' = 고객사 쌓기(위에 합계), 'group' = 매출 · 매입 나란히
function BarChartSvg({ series, months, mode, now, onTip }) {
  const W = 780, H = 290, L = 44, B = 28, T = 18
  const n = Math.max(1, months.length), cw = (W - L - 6) / n
  const tops = months.map((_, j) => (mode === 'stack'
    ? sum(series.map((s) => s.vals[j].v + s.vals[j].e))
    : Math.max(0, ...series.map((s) => s.vals[j].v + s.vals[j].e))))
  const peak = Math.max(1, ...tops) / 1e6   // 백만 원
  const step = peak > 1500 ? 500 : peak > 600 ? 200 : peak > 250 ? 100 : 50
  const mx = Math.ceil(peak / step) * step
  const y = (won) => H - B - ((won / 1e6) / mx) * (H - B - T)
  const pid = (c) => `h${c.slice(1)}`
  const colors = [...new Set(series.map((s) => s.color))]
  const show = (e, t, l, val) => onTip({ x: e.clientX, y: e.clientY, t, l, v: eok(val) })
  const els = []
  for (let g = 0; g <= mx; g += step) {
    els.push(<line key={`g${g}`} x1={L} x2={W} y1={y(g * 1e6)} y2={y(g * 1e6)} stroke={g ? '#eef0f4' : '#d5d9e2'} />)
    els.push(<text key={`t${g}`} x={L - 7} y={y(g * 1e6) + 4} fontSize="10.5" fill="#98a0b0" textAnchor="end">{(g / 100).toLocaleString()}</text>)
  }
  months.forEach((mi, j) => {
    const x0 = L + j * cw
    if (mode === 'stack') {
      const w = Math.min(cw * 0.56, 46), x = x0 + (cw - w) / 2
      let acc = 0
      for (const part of ['v', 'e']) {
        series.forEach((s) => {
          const a = s.vals[j][part]; if (!(a > 0)) return   // 반품으로 음수인 달은 막대에서 뺀다 (합계 · 표에는 그대로)
          const h = y(acc) - y(acc + a)
          els.push(<rect key={`${j}${part}${s.key}`} x={x} y={y(acc + a)} width={w} height={Math.max(0, h - 2)}
            fill={part === 'e' ? `url(#${pid(s.color)})` : s.color} stroke={part === 'e' ? s.color : 'none'}
            onMouseMove={(e) => show(e, `${M[mi]} · ${s.key}`, part === 'e' ? '예정' : '완료', a)} onMouseLeave={() => onTip(null)} />)
          acc += a
        })
      }
      if (acc > 0) els.push(<text key={`s${j}`} x={x + w / 2} y={y(acc) - 5} fontSize="10.5" fill="#4a5162" textAnchor="middle" fontWeight="700">{eok(acc)}</text>)
    } else {
      const gw = Math.min(cw * 0.74, 64), w = (gw - 3) / series.length, xs = x0 + (cw - gw) / 2
      series.forEach((s, k) => {
        const x = xs + k * (w + 3), vv = s.vals[j].v, e = s.vals[j].e
        if (vv > 0) els.push(<rect key={`${j}v${k}`} x={x} y={y(vv)} width={w} height={y(0) - y(vv)} rx="2" fill={s.color}
          onMouseMove={(ev) => show(ev, `${M[mi]} · ${s.key}`, '확정', vv)} onMouseLeave={() => onTip(null)} />)
        if (e > 0) els.push(<rect key={`${j}e${k}`} x={x} y={y(vv + e)} width={w} height={Math.max(0, y(vv) - y(vv + e) - 2)} fill={`url(#${pid(s.color)})`} stroke={s.color}
          onMouseMove={(ev) => show(ev, `${M[mi]} · ${s.key}`, '예정', e)} onMouseLeave={() => onTip(null)} />)
      })
    }
    els.push(<text key={`m${j}`} x={x0 + cw / 2} y={H - 9} fontSize="11.5" fill={mi === now ? '#6c5ce7' : '#4a5162'} fontWeight={mi === now ? 800 : 400} textAnchor="middle">{M[mi]}{mi === now ? '·진행 중' : ''}</text>)
  })
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" className="block" role="img" aria-label="월별 막대 그래프 — 아래 표에 같은 숫자">
      <defs>{colors.map((c) => (
        <pattern key={c} id={pid(c)} width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="5" height="5" fill="#fff" /><rect width="2.2" height="5" fill={c} />
        </pattern>
      ))}</defs>
      <text x={L - 7} y={10} fontSize="10" fill="#98a0b0" textAnchor="end">억</text>
      {els}
    </svg>
  )
}
