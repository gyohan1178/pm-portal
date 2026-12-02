import { useState, useMemo, Fragment } from 'react'
import { useQuery } from '@tanstack/react-query'
import { supabase } from '../../lib/supabase'
import { toastError } from '../../lib/toast'
import { ResizableTable } from '../../components/ResizableTable'
import { downloadCostExcel, isPriced, sumPriced, COVER_MIN } from '../../lib/costExcel'
import { useCustomers } from '../../hooks/useCustomers'
import { SkelBar, SkeletonRows } from '../../components/ux/Skeleton'
import InfoTip from '../../components/ux/InfoTip'
import Spin from '../../components/ux/Spin'
import { fetchAssyQuotes, latestByCode, quoteFor, marginOf, marginTone, QUOTE_ST } from '../../lib/costMargin'

const won = n => (Math.round(Number(n) || 0)).toLocaleString('ko-KR')
const n0 = n => (Number(n) || 0).toLocaleString('ko-KR')

// 상위품번 한 줄씩. BOM 이 2만 행이라 브라우저로 받아 세면 잘린다 —
// DB 함수가 숫자만 계산해 돌려준다.
async function fetchSummary(csId) {
  if (!csId) return []
  const { data, error } = await supabase.rpc('pm_cost_summary', { p_customer_id: csId })
  if (error) throw error
  return data || []
}
async function fetchDetail(csId, projectId) {
  if (!csId || !projectId) return []
  const { data, error } = await supabase.rpc('pm_cost_detail',
    { p_customer_id: csId, p_project_id: projectId })
  if (error) throw error
  return data || []
}

const SUM_COLS = [
  { key: 'code',   label: '상위품번',   defaultWidth: 150 },
  { key: 'name',   label: '어셈블리명', defaultWidth: 200 },
  { key: 'rows',   label: 'BOM행',     defaultWidth: 66, style: { textAlign: 'right' } },
  { key: 'kinds',  label: '품목종수',   defaultWidth: 76, style: { textAlign: 'right' } },
  { key: 'part',   label: '파트',       defaultWidth: 108, style: { textAlign: 'right' } },
  { key: 'mach',   label: '가공물',     defaultWidth: 108, style: { textAlign: 'right' } },
  { key: 'etc',    label: '기타',       defaultWidth: 100, style: { textAlign: 'right' } },
  { key: 'total',  label: '원자재 합계', defaultWidth: 126, style: { textAlign: 'right' } },
  { key: 'cover',  label: '단가 반영률', defaultWidth: 96, style: { textAlign: 'right' } },
  { key: 'harn',   label: '하네스',     defaultWidth: 72, style: { textAlign: 'right' } },
  // 마진율 (v4.281.0) — 최근 매출견적의 견적가 · 작업비를 그대로 불러와 계산
  { key: 'labor',  label: '작업비',     defaultWidth: 90, style: { textAlign: 'right' } },
  { key: 'cost',   label: '원가 합계',  defaultWidth: 112, style: { textAlign: 'right' } },
  { key: 'quote',  label: '최근 견적',  defaultWidth: 230 },
  { key: 'qkrw',   label: '견적가 (원)', defaultWidth: 112, style: { textAlign: 'right' } },
  { key: 'margin', label: '마진율',     defaultWidth: 80, style: { textAlign: 'right' } },
  { key: 'then',   label: '견적 당시',  defaultWidth: 104, style: { textAlign: 'right' } },
]
const MARGIN_ONLY = ['labor', 'cost', 'quote', 'qkrw', 'margin', 'then']
const MARGIN_VIEW = ['code', 'name', 'total', 'cover', ...MARGIN_ONLY]
const pct = (v) => (v == null ? '—' : `${(v * 100).toFixed(1)}%`)
const ls = (k, d) => { try { return localStorage.getItem(k) ?? d } catch { return d } }
const lsSet = (k, v) => { try { localStorage.setItem(k, String(v)) } catch { /* 없으면 이번만 */ } }

const DET_COLS = [
  { key: 'grp',    label: '분류',       defaultWidth: 72 },
  { key: 'std',    label: '품번',       defaultWidth: 140 },
  { key: 'name',   label: '품명',       defaultWidth: 230 },
  { key: 'maker',  label: '제조사',     defaultWidth: 120 },
  { key: 'mkpn',   label: '제조사품번', defaultWidth: 150 },
  { key: 'qty',    label: '소요',       defaultWidth: 64, style: { textAlign: 'right' } },
  { key: 'unit',   label: '단위',       defaultWidth: 50 },
  { key: 'price',  label: '매입단가',   defaultWidth: 96, style: { textAlign: 'right' } },
  { key: 'amt',    label: '금액',       defaultWidth: 108, style: { textAlign: 'right' } },
  { key: 'vendor', label: '구매처',     defaultWidth: 110 },
  { key: 'reason', label: '합산 제외 사유', defaultWidth: 240 },
]

const GRP_CLS = {
  '파트':     'bg-sky-100 text-sky-700',
  '가공물':   'bg-amber-100 text-amber-700',
  '어셈블리': 'bg-violet-100 text-violet-700',
  '하네스':   'bg-emerald-100 text-emerald-700',
  '제외':     'bg-slate-100 text-slate-500',
  '미분류':   'bg-rose-100 text-rose-600',
}

const sumOf = (rs) => rs.reduce((a, r) => ({
  rows:  a.rows  + Number(r.bom_rows || 0),
  part:  a.part  + Number(r.part_krw || 0),
  mach:  a.mach  + Number(r.mach_krw || 0),
  etc:   a.etc   + Number(r.etc_krw || 0),
  total: a.total + Number(r.total_krw || 0),
  priced:  a.priced  + Number(r.priced_kinds || 0),
  noPrice: a.noPrice + Number(r.no_price_kinds || 0),
}), { rows: 0, part: 0, mach: 0, etc: 0, total: 0, priced: 0, noPrice: 0 })

export default function CostSummary({ csId, csName }) {
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(null)      // { id, code, name }
  const [xlBusy, setXlBusy] = useState(false)
  const [xlAsk, setXlAsk] = useState(null)    // null | 'scope' | 'kind'
  const [xlAll, setXlAll] = useState(false)   // 전 고객사인가
  const { data: customers = [] } = useCustomers()
  // 마진율 기준 (v4.281.0) — 화면에서 바꾸면 기억. 환율은 견적이력 화면과 같은 값을 함께 쓴다
  const [qWon, setQWon] = useState(() => ls('cost_margin_won', '0') === '1')
  const [rateMode, setRateMode] = useState(() => ls('cost_margin_rate', 'quote'))
  const [manualRate, setManualRate] = useState(() => Number(ls('pm_quote_sellrate', '1400')) || 1400)
  const [lowOnly, setLowOnly] = useState(false)
  const [view, setView] = useState(() => ls('cost_view', 'cost'))   // cost = 예전 그대로 · margin = 마진 칸 (노트북 화면에 한눈에)
  const cols = view === 'margin' ? SUM_COLS.filter((c) => MARGIN_VIEW.includes(c.key)) : SUM_COLS.filter((c) => !MARGIN_ONLY.includes(c.key))
  const { data: qLines = [], error: qErr } = useQuery({
    queryKey: ['cost-quotes', csId], queryFn: () => fetchAssyQuotes(csId), enabled: !!csId && view === 'margin', staleTime: 5 * 60 * 1000,
  })
  const qMap = useMemo(() => latestByCode(qLines, qWon), [qLines, qWon])
  const effRate = manualRate >= 500 ? manualRate : 1400
  const mOf = (r) => marginOf(r, quoteFor(qMap, r.project_code), { rate: rateMode, manualRate: effRate })

  const { data: rows = [], isFetching } = useQuery({
    queryKey: ['cost-summary', csId],
    queryFn: () => fetchSummary(csId),
    enabled: !!csId,
    staleTime: 5 * 60 * 1000,
  })

  const { data: detail = [], isFetching: dBusy } = useQuery({
    queryKey: ['cost-detail', csId, open?.id],
    queryFn: () => fetchDetail(csId, open?.id),
    enabled: !!csId && !!open?.id,
    staleTime: 5 * 60 * 1000,
  })

  const baseList = useMemo(() => {
    const k = q.trim().toLowerCase()
    return !k ? rows : rows.filter(r =>
      String(r.project_code || '').toLowerCase().includes(k) ||
      String(r.project_name || '').toLowerCase().includes(k))
  }, [rows, q])
  // 「마진 15% 미만만」은 보이는 줄만 거른다 — 카드 · 합계 · 엑셀은 검색 결과 전체 (단가 확인중은 마진을 믿을 수 없어 뺀다)
  const list = useMemo(() => (lowOnly && view === 'margin')
    ? baseList.filter((r) => { if (!isPriced(r)) return false; const m = marginOf(r, quoteFor(qMap, r.project_code), { rate: rateMode, manualRate: manualRate >= 500 ? manualRate : 1400 }); return m && m.pct < 0.15 })
    : baseList, [baseList, lowOnly, view, qMap, rateMode, manualRate])

  const sum = useMemo(() => sumOf(baseList), [baseList])
  // 엑셀은 반영률 95% 이상만 금액을 낸다. 화면도 같은 숫자를 보여야
  // "왜 다르지" 가 안 생긴다.
  const sumP = useMemo(() => sumPriced(baseList), [baseList])
  const hold = useMemo(() => baseList.filter(r => !isPriced(r)).length, [baseList])

  const cover = (r) => {
    const p = Number(r.priced_kinds || 0), n = Number(r.no_price_kinds || 0)
    return p + n === 0 ? null : p / (p + n)
  }
  const coverAll = sum.priced + sum.noPrice === 0 ? null : sum.priced / (sum.priced + sum.noPrice)

  // 매입단가·구매처는 다른 팀에 나가면 안 된다. 만들 때부터 가른다.
  //   손으로 지우는 방식은 한 번만 깜빡해도 그대로 나간다.
  async function exportXlsx(withPrice) {
    setXlAsk(null)
    setXlBusy(true)
    try {
      const d = new Date()
      const p2 = x => String(x).padStart(2, '0')
      const asOf = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`
      const ymd = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}`

      let books
      if (xlAll) {
        // 고객사마다 따로 부른다. 한 번에 받으면 1,000행에서 잘린다.
        books = []
        for (const c of customers) {
          const rs = await fetchSummary(c.id)
          if (!rs.length) continue
          books.push({ csName: c.name, rows: rs, sum: sumOf(rs), detail: null })
        }
        if (!books.length) { toastError('내보낼 것이 없습니다'); return }
      } else {
        if (!baseList.length) { toastError('내보낼 것이 없습니다'); return }
        books = [{
          csName, rows: baseList, sum,
          detail: open && detail.length
            ? { code: open.code, name: open.name, rows: detail } : null,
        }]
      }

      await downloadCostExcel({
        books, asOf, withPrice,
        fileName: `원가총괄_${xlAll ? '전고객사' : csName}`
                  + `${withPrice ? '' : '_영업팀용'}_${ymd}.xlsx`,
      })
    } catch (e) {
      toastError('내보내기 실패: ' + e.message)
    } finally { setXlBusy(false) }
  }

  if (!csId) return <p className="text-center text-slate-400 text-sm py-12">고객사를 골라 주세요.</p>
  const first = isFetching && !rows.length   // 처음 받는 중 — 카드 숫자 · 표 모양만 먼저 (v4.104.0)
  const pctMin = Math.round(COVER_MIN * 100)

  return (
    <div className="space-y-3">
      {/* 지표 */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Card label="원자재 매입 합계" value={won(sumP.total) + '원'} loading={first}
              sub={`상위품번 ${n0(baseList.length - hold)}개 산출 · BOM ${n0(sum.rows)}행`} accent="slate"
              tip={`지금 목록(검색 반영)의 상위품번 중 단가 반영률 ${pctMin}% 이상인 것만 「원자재 합계」를 더한 값. 「단가 확인중」(반영률 ${pctMin}% 미만)은 빠집니다. 엑셀 총괄과 같은 숫자입니다.`} />
        <Card label="파트" value={won(sumP.part) + '원'} loading={first}
              sub={sumP.total > 0 ? `${Math.round(sumP.part / sumP.total * 100)}%` : '—'} accent="sky"
              tip={`반영률 ${pctMin}% 이상 상위품번의 「파트」 칸 합. % 는 원자재 매입 합계 중 비중. 무엇이 파트인지는 아래 설명을 보세요.`} />
        <Card label="가공물" value={won(sumP.mach) + '원'} loading={first}
              sub={sumP.total > 0 ? `${Math.round(sumP.mach / sumP.total * 100)}%` : '—'} accent="amber"
              tip={`반영률 ${pctMin}% 이상 상위품번의 「가공물」 칸 합. % 는 원자재 매입 합계 중 비중.`} />
        <Card label="단가 반영률" loading={first}
              value={coverAll == null ? '—' : `${(coverAll * 100).toFixed(1)}%`}
              sub={`등록 ${n0(sum.priced)}종 · 미등록 ${n0(sum.noPrice)}종`}
              accent={coverAll != null && coverAll >= 0.9 ? 'emerald' : 'rose'}
              tip={`매입단가가 등록된 품목 종수 ÷ (등록 + 미등록 종수). 지금 목록의 모든 상위품번(단가 확인중 포함)에서 상위품번마다 센 종수를 더해 계산합니다. 상위품번 하나의 반영률이 ${pctMin}% 미만이면 그 상위품번은 금액을 내지 않습니다.`} tipAlign="right" />
      </div>

      {/* 반영률이 낮으면 숫자를 믿을 수 없다는 것을 먼저 알린다 */}
      {hold > 0 && (
        <div className="rounded-xl border-2 border-rose-200 bg-rose-50 px-4 py-3">
          <p className="text-sm font-bold text-rose-800">
            ⚠️ 단가 확인중인 상위품번이 {n0(hold)}개입니다 — 위 합계에 들어가지 않았습니다
          </p>
          <p className="text-xs text-rose-600 mt-0.5">
            매입단가 반영률이 {Math.round(COVER_MIN * 100)}% 미만이면 금액을 내지 않습니다.
            덜 채워진 숫자를 원가로 내보내면 그대로 견적에 쓰이기 때문입니다. 아래 표에서 붉게 표시됩니다.
          </p>
        </div>
      )}

      <div className="flex items-center gap-2 flex-wrap">
        <input value={q} onChange={e => setQ(e.target.value)}
          placeholder="상위품번 · 어셈블리명 검색"
          className="px-3 py-2 text-sm rounded-lg border border-slate-200 w-64" />
        <span className="text-xs text-slate-400">{n0(list.length)}개</span>
        {isFetching && <span className="inline-flex items-center gap-1.5 text-xs text-slate-400"><Spin />불러오는 중…</span>}
        <span className="flex items-center gap-1 text-[11.5px] text-slate-500 flex-wrap" data-cost-margin-opts>
          <span className="inline-flex rounded-lg border border-slate-200 overflow-hidden mr-1" data-cost-view>
            {[['cost', '💵 원가 보기'], ['margin', '📈 마진 보기']].map(([v, t]) => (
              <button key={v} type="button" onClick={() => { setView(v); lsSet('cost_view', v) }}
                className={`px-2.5 py-0.5 font-bold ${view === v ? 'bg-slate-800 text-white' : 'bg-white text-slate-500'}`}>{t}</button>))}
          </span>
          {view === 'margin' && <>
          <span className="font-bold text-slate-400">마진 기준</span>
          {[[false, '최근 견적'], [true, '수주만']].map(([v, t]) => (
            <button key={t} type="button" onClick={() => { setQWon(v); lsSet('cost_margin_won', v ? 1 : 0) }}
              className={`px-2 py-0.5 rounded-lg border ${qWon === v ? 'bg-violet-600 border-violet-600 text-white' : 'bg-white border-slate-200'}`}>{t}</button>))}
          <span className="ml-1 font-bold text-slate-400">USD 환율</span>
          {[['quote', '그 견적 환율'], ['manual', '지금 환율']].map(([v, t]) => (
            <button key={v} type="button" onClick={() => { setRateMode(v); lsSet('cost_margin_rate', v) }}
              className={`px-2 py-0.5 rounded-lg border ${rateMode === v ? 'bg-violet-600 border-violet-600 text-white' : 'bg-white border-slate-200'}`}>{t}</button>))}
          {rateMode === 'manual' && <input type="number" value={manualRate} min={500} max={3000} data-cost-rate
            onChange={(e) => { const v = Number(e.target.value) || 0; setManualRate(v); if (v >= 500) lsSet('pm_quote_sellrate', v) }}
            className="w-20 px-1.5 py-0.5 border border-slate-200 rounded-lg text-right" />}
          <button type="button" onClick={() => setLowOnly(!lowOnly)} data-cost-low
            className={`ml-1 px-2 py-0.5 rounded-lg border ${lowOnly ? 'bg-amber-500 border-amber-500 text-white' : 'bg-white border-amber-200 text-amber-700'}`}>⚠ 마진 15% 미만만</button>
          </>}
          {qErr && <span className="text-rose-500">견적을 불러오지 못했습니다</span>}
        </span>
        <button onClick={() => setXlAsk('scope')} disabled={xlBusy}
          title="표지와 총괄표가 있는 제출용 엑셀"
          className="ml-auto px-3 py-1.5 text-xs font-bold rounded-lg border border-emerald-300 text-emerald-700 bg-emerald-50 hover:bg-emerald-100 disabled:opacity-40 whitespace-nowrap">
          {xlBusy ? <span className="inline-flex items-center gap-1.5"><Spin />만드는 중…</span> : '📥 엑셀'}
        </button>
      </div>

      {/* 두 번 고른다 — 범위, 그다음 단가 포함 여부 */}
      {xlAsk && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl p-5 w-full max-w-sm space-y-3"
            onClick={e => e.stopPropagation()}>

            {xlAsk === 'scope' && (<>
              <div>
                <h3 className="text-base font-bold text-slate-900">📥 어느 범위로</h3>
                <p className="text-xs text-slate-400 mt-0.5">표지와 총괄표가 들어갑니다.</p>
              </div>
              <button onClick={() => { setXlAll(false); setXlAsk('kind') }}
                className="w-full text-left px-4 py-3 rounded-xl border border-slate-200 hover:bg-slate-50">
                <p className="text-sm font-bold text-slate-800">{csName}</p>
                <p className="text-xs text-slate-400 mt-0.5">
                  상위품번 {n0(list.length)}개
                  {open && detail.length > 0 && ` · 열어 둔 ${open.code} 세부도 함께`}
                </p>
              </button>
              <button onClick={() => { setXlAll(true); setXlAsk('kind') }}
                className="w-full text-left px-4 py-3 rounded-xl border border-slate-200 hover:bg-slate-50">
                <p className="text-sm font-bold text-slate-800">전 고객사</p>
                <p className="text-xs text-slate-400 mt-0.5">
                  고객사마다 시트를 나눠 담습니다 · 세부는 빠집니다
                </p>
              </button>
            </>)}

            {xlAsk === 'kind' && (<>
              <div>
                <h3 className="text-base font-bold text-slate-900">📥 어떤 걸로</h3>
                <p className="text-xs text-slate-400 mt-0.5">{xlAll ? '전 고객사' : csName}</p>
              </div>
              <button onClick={() => exportXlsx(true)} disabled={xlBusy}
                className="w-full text-left px-4 py-3 rounded-xl border border-slate-200 hover:bg-slate-50 disabled:opacity-40">
                <p className="text-sm font-bold text-slate-800">전체</p>
                <p className="text-xs text-slate-400 mt-0.5">매입단가·구매처 포함 · 사내 보관용</p>
              </button>
              <button onClick={() => exportXlsx(false)} disabled={xlBusy}
                className="w-full text-left px-4 py-3 rounded-xl border-2 border-emerald-300 bg-emerald-50 hover:bg-emerald-100 disabled:opacity-40">
                <p className="text-sm font-bold text-emerald-800">다른 팀 전달용</p>
                <p className="text-xs text-emerald-600 mt-0.5">매입단가·구매처 빼고 · 파일 이름에 표시됨</p>
              </button>
              <p className="text-[11px] text-slate-400 leading-relaxed">
                매입단가와 구매처는 협상에 쓰이는 값이라, 전달용에는 아예 담기지 않습니다.
              </p>
            </>)}

            <button onClick={() => setXlAsk(null)}
              className="w-full py-2 text-sm font-semibold rounded-lg border border-slate-200 text-slate-500">
              취소
            </button>
          </div>
        </div>
      )}

      {!isFetching && !list.length && (
        <div className="rounded-xl border border-slate-200 bg-white p-10 text-center">
          <p className="text-3xl mb-2">💵</p>
          <p className="text-sm font-bold text-slate-600">BOM 이 등록된 상위품번이 없습니다</p>
        </div>
      )}

      {first && (
        <ResizableTable cols={cols} storageKey="cost_summary_cols">
          {() => <tbody data-cost-loading><SkeletonRows cols={cols.length} rows={8} /></tbody>}
        </ResizableTable>
      )}

      {list.length > 0 && (
        <ResizableTable cols={cols} storageKey="cost_summary_cols">
          {() => (
            <tbody>
              {list.map(r => {
                const cv = cover(r)
                const on = open?.id === r.project_id
                const ok = isPriced(r)
                const qq = quoteFor(qMap, r.project_code), m = mOf(r), qh = qq?.pm_quotes || {}
                const dim = !ok ? ' opacity-50' : ''
                const tip = !ok ? `단가 반영률 ${pctMin}% 미만 — 원가가 덜 잡혀 마진이 실제보다 높게 나올 수 있습니다` : ''
                const td = 'px-3 py-2 whitespace-nowrap overflow-hidden'
                // 칸 이름 → 칸 (보기에 따라 고른 칸만 그린다)
                const cell = {
                  code: <td className={`${td} font-mono font-bold text-indigo-600`}>{on ? '▾ ' : '▸ '}{r.project_code}</td>,
                  name: <td className={`${td} text-slate-600`} title={r.project_name || ''}>{r.project_name || <span className="text-slate-300">(이름 없음)</span>}</td>,
                  rows: <td className={`${td} text-right text-slate-400`}>{n0(r.bom_rows)}</td>,
                  kinds: <td className={`${td} text-right text-slate-500`}>{n0(r.item_kinds)}</td>,
                  part: <td className={`${td} text-right text-sky-700`}>{won(r.part_krw)}</td>,
                  mach: <td className={`${td} text-right text-amber-700`}>{won(r.mach_krw)}</td>,
                  etc: <td className={`${td} text-right text-slate-500`}>{won(r.etc_krw)}</td>,
                  total: <td className={`${td} text-right font-bold ${ok ? 'text-slate-900' : 'text-rose-600'}`}>{ok ? won(r.total_krw) : '단가 확인중'}</td>,
                  cover: <td className={`${td} text-right font-bold ${cv == null ? 'text-slate-300' : cv >= 0.9 ? 'text-emerald-600' : cv >= 0.5 ? 'text-amber-600' : 'text-rose-600'}`}>{cv == null ? '—' : (cv * 100).toFixed(0) + '%'}</td>,
                  harn: <td className={`${td} text-right text-emerald-600`}>{Number(r.harness_kinds) > 0 ? n0(r.harness_kinds) + '종' : ''}</td>,
                  labor: <td className={`${td} text-right text-slate-500`}>{m ? won(m.labor) : '—'}</td>,
                  cost: <td className={`${td} text-right font-bold${dim}`} title={tip}>{m ? won(m.cost) : '—'}</td>,
                  quote: <td className={td} data-cost-quote={r.project_code}
                    title={qq ? `${qh.quote_no} · ${qh.quote_date} · ${QUOTE_ST[qh.status] || qh.status || ''}${m?.currency === 'USD' ? ` · 환율 ${m.fx}` : ''}` : '이 상위품번으로 낸 매출견적이 없습니다'}>
                    {qq ? <>
                      <b>{m?.currency === 'USD' ? `$${Number(qq.unit_price).toLocaleString('en-US', { maximumFractionDigits: 2 })}` : `₩${won(qq.unit_price)}`}</b>
                      <span className="text-[10.5px] text-slate-400"> · {String(qh.quote_date || '').slice(5).replace('-', '/')} · {qh.quote_no}</span>
                      {qh.status && <span className={`ml-1 px-1 rounded text-[10px] font-bold ${qh.status === 'won' ? 'bg-emerald-100 text-emerald-700' : qh.status === 'sent' ? 'bg-sky-100 text-sky-700' : 'bg-slate-100 text-slate-500'}`}>{QUOTE_ST[qh.status] || qh.status}</span>}
                    </> : <span className="text-slate-300">견적 없음</span>}
                  </td>,
                  qkrw: <td className={`${td} text-right`}>{m ? won(m.price) : '—'}</td>,
                  margin: <td className={`${td} text-right${dim}`} title={tip} data-cost-margin={r.project_code}>
                    {!m ? '—' : !ok ? <span className="text-[11px] text-rose-500">확인중</span> : <span className={`px-1.5 rounded font-extrabold ${marginTone(m.pct)}`}>{pct(m.pct)}</span>}</td>,
                  then: <td className={`${td} text-right text-slate-400 text-[11px]`} title="그 견적을 낼 때 저장된 원가(자재비 + 작업비)로 본 마진">
                    {m?.thenPct != null ? <>{pct(m.thenPct)}{m.drop != null && Math.abs(m.drop) >= 0.005 && <span className={m.drop < 0 ? 'text-rose-500 ml-1' : 'text-emerald-600 ml-1'}>{m.drop < 0 ? '▼' : '▲'}{Math.abs(m.drop * 100).toFixed(1)}</span>}</> : '—'}</td>,
                }
                return (
                  <tr key={r.project_id}
                    onClick={() => setOpen(on ? null : {
                      id: r.project_id, code: r.project_code, name: r.project_name })}
                    className={`border-b border-slate-100 cursor-pointer ${
                      on ? 'bg-indigo-50' : ok ? 'hover:bg-slate-50' : 'bg-rose-50/50 hover:bg-rose-50'}`}>
                    {cols.map((c) => <Fragment key={c.key}>{cell[c.key]}</Fragment>)}
                  </tr>
                )
              })}
              {(() => {
                const t = 'px-3 py-2.5'
                const qn = list.filter((r) => quoteFor(qMap, r.project_code)).length
                const low = list.filter((r) => { const m = mOf(r); return isPriced(r) && m && m.pct < 0.15 }).length
                const tot = {
                  code: <td className={`${t} text-slate-800`}>합계</td>,
                  name: <td className={`${t} text-slate-400`}>{hold > 0 ? `${n0(baseList.length)}개 중 ${n0(baseList.length - hold)}개 산출` : `${n0(baseList.length)}개 상위품번`}{list.length !== baseList.length ? ` · 보이는 줄 ${n0(list.length)}` : ''}</td>,
                  rows: <td className={`${t} text-right text-slate-500`}>{n0(sum.rows)}</td>,
                  part: <td className={`${t} text-right text-sky-700`}>{won(sumP.part)}</td>,
                  mach: <td className={`${t} text-right text-amber-700`}>{won(sumP.mach)}</td>,
                  etc: <td className={`${t} text-right text-slate-500`}>{won(sumP.etc)}</td>,
                  total: <td className={`${t} text-right text-slate-900`}>{won(sumP.total)}</td>,
                  cover: <td className={`${t} text-right text-slate-500`}>{coverAll == null ? '—' : (coverAll * 100).toFixed(0) + '%'}</td>,
                  quote: <td className={`${t} text-[11px] font-normal text-slate-400`}>견적 있음 {n0(qn)}개{low ? ` · 15% 미만 ${n0(low)}개` : ''}</td>,
                }
                return <tr className="bg-slate-100 font-bold">{cols.map((c) => <Fragment key={c.key}>{tot[c.key] || <td className={t} />}</Fragment>)}</tr>
              })()}
            </tbody>
          )}
        </ResizableTable>
      )}

      {/* 세부 */}
      {open && (
        <div className="rounded-xl border-2 border-indigo-200 bg-white overflow-hidden">
          <div className="flex items-center gap-2 px-4 py-2.5 bg-indigo-50 border-b border-indigo-200 flex-wrap">
            <span className="font-mono font-bold text-indigo-800">{open.code}</span>
            <span className="text-xs text-slate-500">{open.name || '(이름 없음)'}</span>
            <span className="text-xs text-slate-400">· {n0(detail.length)}행</span>
            {dBusy && <span className="inline-flex items-center gap-1.5 text-xs text-slate-400"><Spin />불러오는 중…</span>}
            <button onClick={() => setOpen(null)}
              className="ml-auto px-2 py-1 text-xs font-bold rounded-lg border border-slate-200 bg-white text-slate-500">
              닫기
            </button>
          </div>
          {dBusy && (
            <div className="p-2">
              <ResizableTable cols={DET_COLS} storageKey="cost_detail_cols">
                {() => <tbody data-cost-detail-loading><SkeletonRows cols={DET_COLS.length} rows={6} /></tbody>}
              </ResizableTable>
            </div>
          )}
          {!dBusy && detail.length > 0 && (
            <div className="p-2">
              <ResizableTable cols={DET_COLS} storageKey="cost_detail_cols">
                {() => (
                  <tbody>
                    {detail.map((d, i) => (
                      <tr key={`${d.std_code}-${i}`}
                        className={`border-b border-slate-100 ${d.counted ? '' : 'bg-slate-50/60'}`}>
                        <td className="px-3 py-2 whitespace-nowrap overflow-hidden">
                          <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${GRP_CLS[d.grp] || 'bg-slate-100 text-slate-500'}`}>
                            {d.grp}
                          </span>
                        </td>
                        <td className={`px-3 py-2 whitespace-nowrap overflow-hidden font-mono ${d.counted ? 'text-slate-700' : 'text-slate-400'}`}>{d.std_code}</td>
                        <td className={`px-3 py-2 whitespace-nowrap overflow-hidden ${d.counted ? 'text-slate-700' : 'text-slate-400'}`} title={d.item_name}>{d.item_name}</td>
                        <td className="px-3 py-2 whitespace-nowrap overflow-hidden text-slate-500">{d.manufacturer || ''}</td>
                        <td className="px-3 py-2 whitespace-nowrap overflow-hidden font-mono text-slate-500">{d.maker_code || ''}</td>
                        <td className="px-3 py-2 whitespace-nowrap overflow-hidden text-right text-slate-600">{n0(d.qty)}</td>
                        <td className="px-3 py-2 whitespace-nowrap overflow-hidden text-slate-400">{d.unit}</td>
                        <td className={`px-3 py-2 whitespace-nowrap overflow-hidden text-right ${d.price == null || Number(d.price) === 0 ? 'text-rose-400' : 'text-slate-600'}`}>
                          {d.price == null || Number(d.price) === 0 ? '미등록' : won(d.price)}
                        </td>
                        <td className={`px-3 py-2 whitespace-nowrap overflow-hidden text-right font-bold ${d.counted ? 'text-slate-900' : 'text-slate-300'}`}>
                          {d.counted ? won(d.amount) : '—'}
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap overflow-hidden text-slate-500">{d.vendor || ''}</td>
                        <td className="px-3 py-2 whitespace-nowrap overflow-hidden text-[11px] text-slate-400" title={d.reason}>{d.reason}</td>
                      </tr>
                    ))}
                  </tbody>
                )}
              </ResizableTable>
            </div>
          )}
        </div>
      )}

      <p className="text-[11px] text-slate-400 leading-relaxed">
        · <b>파트</b> 전장·커넥터·케이블·하드웨어 &nbsp;·&nbsp; <b>가공물</b> 판금·브라켓·외주 가공 &nbsp;·&nbsp; <b>기타</b> 사 오는 어셈블리·미분류<br />
        · <b>하네스</b>는 고객사마다 합계 포함 여부가 다릅니다. 엑셀 표지의 산출 기준을 보세요.<br />
        · 하위 부품이 별도로 산정된 어셈블리는 중복 산정을 피하기 위해 합계에서 뺍니다.<br />
        · <b>단가 반영률 {Math.round(COVER_MIN * 100)}% 미만</b>인 상위품번은 금액을 내지 않고 「단가 확인중」으로 둡니다. 붉게 표시되며 합계에 들어가지 않습니다.<br />
        · <b>마진율</b> = (최근 매출견적가 원화 − 원가 합계) ÷ 견적가 · 원가 합계 = 지금 원자재 합계 + 그 견적의 작업비 · 0% 미만 빨강 · 15% 미만 주황 (견적이력 「품번별」 마진과 같은 식) · 실주 견적은 뺌 · 「견적 당시」는 견적 낼 때 저장된 원가로 본 마진(▼ 는 그 뒤 원가가 올라 깎인 만큼)
      </p>
    </div>
  )
}

function Card({ label, value, sub, accent, tip, tipAlign, loading }) {
  const ac = { emerald: 'text-emerald-600', rose: 'text-rose-600', sky: 'text-sky-600',
               amber: 'text-amber-600', slate: 'text-slate-900' }[accent] || 'text-slate-800'
  return (
    <div className="bg-white rounded-xl border border-slate-200 p-3" data-cost-card={label}>
      <div className="text-[11px] font-semibold text-slate-400 flex items-center gap-1">{label}{tip && <InfoTip text={tip} align={tipAlign} />}</div>
      {loading ? <div className="h-7 flex items-center" data-skeleton><SkelBar w={90} h={16} /></div>
        : <div className={`text-lg font-bold ${ac}`}>{value}</div>}
      {sub && !loading && <div className="text-[11px] text-slate-400 mt-0.5">{sub}</div>}
    </div>
  )
}
