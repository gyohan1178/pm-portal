import AuxLocs from '../../components/AuxLocs'
import { fetchAuxByItems } from '../../lib/cellAux'
import { useState, useEffect, useMemo } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { supabase } from '../../lib/supabase'
import { invIn } from '../../lib/sameItem'
import { useCustomers } from '../../hooks/useCustomers'
import { addEffQty } from '../../lib/whereUsedEff'
import { addPoQty, partDemand, PO_SPANS } from '../../lib/whereUsedPo'
import ReqBOM from '../customer/ReqBOM'
import { ilikeAny } from '../../lib/pgFilter'
import { SkeletonRows, SkelBar } from '../../components/ux/Skeleton'
import PageHead from '../../components/PageHead'
import { EmptyState, ErrorState } from '../../components/ui/EmptyState'
import { mfrSearchCond, attachMfrs } from '../../lib/itemMeta'
import MfrAltList from '../../components/MfrAltList'
import Hl from '../../components/ux/Hl'
import { useRemember } from '../../hooks/useRemember'
import { parseTerms, isMany, codeCands, matchTerms, MANY_MAX } from '../../lib/searchMany'
import { useMe, isPurchasing } from '../../hooks/useProfile'

const CUST_PREFIX = { ax: 'AXCELIS', csk: 'CSK', ed: 'Edwards', vm: 'VM' }
const prefixOf = code => (code || '').split('-')[0]?.slice(0, 2)?.toLowerCase()

// ── 제품 검색 (items 전체 페이징) ──
const ITEM_SEL = 'id,std_code,name,type,unit,manufacturer,manufacturer_code,spec,dept,stock_managed, customer_item_codes(customer_code,customers(code,name))'
async function searchItems(q) {
  if (!q.trim()) return []
  if (isMany(q)) return searchManyItems(parseTerms(q))
  // 고객사 승인 제조사품번(대체품 · 사용 금지 포함)으로 쳐도 품목이 나오게 (v4.172.0)
  const alt = await mfrSearchCond(q).catch(() => '')
  const { data, error } = await supabase.from('items')
    // ⚠ 구매처(vendors)는 가져오지 않는다. 화면에서 지워도 조회로 넘어오면
    //   개발자도구에서 보인다. 아예 받지 않는다.
    .select(ITEM_SEL)
    .or([ilikeAny(['std_code', 'name', 'manufacturer', 'manufacturer_code', 'spec'], q), alt].filter(Boolean).join(','))
    .limit(200)
  if (error) throw error
  return withLocations(data || [])
}
// 품번 여러 개 (v4.193.0) — 기준코드(접두 있든 없든) · 제조사품번이 똑같은 품목만
async function searchManyItems(terms) {
  const codes = [...new Set(terms.flatMap(codeCands))], mf = [...new Set(terms.flatMap((t) => [t, t.toUpperCase()]))]
  const got = new Map()
  for (let i = 0; i < codes.length; i += 150) {
    const { data, error } = await supabase.from('items').select(ITEM_SEL).in('std_code', codes.slice(i, i + 150))
    if (error) throw error
    ;(data || []).forEach((d) => got.set(d.id, d))
  }
  for (let i = 0; i < mf.length; i += 150) {
    const { data, error } = await supabase.from('items').select(ITEM_SEL).in('manufacturer_code', mf.slice(i, i + 150))
    if (error) throw error
    ;(data || []).forEach((d) => got.set(d.id, d))
  }
  return withLocations([...got.values()])
}
async function withLocations(data) {
  // 보관위치만 모은다. 수량은 받지 않는다 — 현장에서 물건을 찾는 화면이다.
  const ids = (data || []).map(d => d.id)
  const locMap = {}
  for (let i = 0; i < ids.length; i += 200) {
    const { data: inv } = await invIn('item_id,location', ids.slice(i, i + 200))
    ;(inv || []).forEach(r => {
      if (r.location) {
        if (!locMap[r.item_id]) locMap[r.item_id] = new Set()
        locMap[r.item_id].add(r.location)
      }
    })
  }
  // 보조 칸(넘쳐 보관) — 위치만 (수량은 받지 않는 화면) · v4.79.0
  let aux = new Map()
  try { aux = await fetchAuxByItems(ids) } catch { /* 보조 칸 없이 */ }
  return attachMfrs((data || []).map(d => ({
    ...d,
    location: locMap[d.id] ? [...locMap[d.id]].join(', ') : '',
    aux: aux.get(d.id) || [],
  })))
}

// 위치 A1-05-1 → 랙 이름 A1 (앞뒤 공백이 섞여 있어도 읽는다)
export function rackOf(loc) {
  const m = String(loc || '').trim().match(/^([A-Z]+\d*)\s*-\s*\d+\s*-\s*\d+$/i)
  return m ? m[1].toUpperCase() : null
}
// 구글 검색 — 제조사품번이 있으면 「제조사 품번」, 없으면 품명
export function webSearch(it, kind) {
  const key = (it.manufacturer_code || '').trim()
    ? `${it.manufacturer || ''} ${it.manufacturer_code}`.trim()
    : (it.name || it.std_code)
  const q = encodeURIComponent(key)
  return kind === 'img' ? `https://www.google.com/search?tbm=isch&q=${q}` : `https://www.google.com/search?q=${q}`
}

// ── 역전개 (전 고객사 통합 RPC) ──
async function whereUsedAll(q) {
  if (!q.trim()) return []
  const { data, error } = await supabase.rpc('get_where_used_all', { q })
  if (error) throw error
  // 대당 소요(참조용 0 · 구매/자작 반영)를 붙인다 — 못 구해도 원래 결과는 그대로
  let rows = data || []
  try { rows = await addEffQty(rows) } catch { /* 원래 결과 그대로 */ }
  // 상위품목의 고객사 PO 수량(납기 기준 최근 3 · 6 · 12개월) — 못 구해도 나머지는 그대로
  try { rows = await addPoQty(rows) } catch { /* PO 칸만 비운다 */ }
  return rows
}

export default function CommonSearch() {
  const navigate = useNavigate()
  const [tab, setTab] = useState('product')
  const [pq, setPq] = useState(''); const [pSubmitted, setPSubmitted] = useState('')
  const [rq, setRq] = useState(''); const [rSubmitted, setRSubmitted] = useState('')
  const [recent, setRecent] = useRemember('search.recent', [], (v) => Array.isArray(v) && v.every((x) => typeof x === 'string'))
  // 다른 화면에서 품번을 누르면 /search?q=품번 으로 온다 → 그 품번으로 바로 검색 (v4.57.0)
  //   ?tab=used 면 역전개(사용처)로
  const [sp] = useSearchParams()
  const urlQ = sp.get('q') || '', urlTab = sp.get('tab') || ''
  useEffect(() => {
    if (!urlQ) return
    if (urlTab === 'used') { setTab('where'); setRq(urlQ); setRSubmitted(urlQ) }
    else { setTab('product'); setPq(urlQ); setPSubmitted(urlQ) }
  }, [urlQ, urlTab])
  // 소요량 조회는 BOM 이 고객사별로 있어 어느 고객사인지 정해야 한다
  const { data: customers = [] } = useCustomers()
  const [reqCs, setReqCs] = useState('')

  const { data: itemsRaw = [], isLoading: pLoading, error: pErr } = useQuery({
    queryKey: ['commonProduct', pSubmitted], queryFn: () => searchItems(pSubmitted), enabled: !!pSubmitted.trim(),
  })
  // 여러 품번 붙여넣기 (v4.193.0) — 붙여넣은 차례대로 · 못 찾은 품번은 따로 알려 준다
  const many = isMany(pSubmitted)
  const manyInfo = useMemo(() => {
    if (!many) return null
    const terms = parseTerms(pSubmitted), r = matchTerms(terms, itemsRaw)
    const seen = new Set(), ordered = []
    terms.forEach((t) => (r.found.get(t) || []).forEach((it) => { if (!seen.has(it.id)) { seen.add(it.id); ordered.push(it) } }))
    return { terms, ordered, missing: r.missing, hit: terms.length - r.missing.length }
  }, [many, pSubmitted, itemsRaw])
  const items = manyInfo ? manyInfo.ordered : itemsRaw
  const me = useMe(), buyer = isPurchasing(me)     // 발주 · 입고 이력 바로가기는 구매자재만 (현장 계정에는 안 보임)
  const csOf = (code) => ({ AX: 'ax', ED: 'ed', CS: 'csk', VM: 'vm', HC: 'hc' }[String(code || '').slice(0, 2).toUpperCase()] || 'ax')
  // 최근 검색어 (v4.192.0) — 결과가 나온 검색만 · 이 브라우저에 6개까지 · 누르면 바로 다시 검색
  useEffect(() => {
    const t = String(pSubmitted || '').trim()
    if (t.length < 2 || pLoading || !items.length || isMany(t)) return
    setRecent((old) => (old[0] === t ? old : [t, ...old.filter((x) => x.toUpperCase() !== t.toUpperCase())].slice(0, 6)))
  }, [pSubmitted, pLoading, items.length]) // eslint-disable-line react-hooks/exhaustive-deps
  const { data: used = [], isLoading: rLoading, error: rErr } = useQuery({
    queryKey: ['commonWhereUsed', rSubmitted], queryFn: () => whereUsedAll(rSubmitted), enabled: !!rSubmitted.trim(),
  })

  // 역전개 결과를 기준코드별로 묶기
  const grouped = (() => {
    const m = {}
    used.forEach(r => {
      const k = r.child_code
      if (!m[k]) m[k] = { child_code: r.child_code, child_name: r.child_name, mfg: r.manufacturer, mfgpn: r.manufacturer_code, parents: [] }
      m[k].parents.push(r)
    })
    return Object.values(m)
  })()

  // 고객사는 조회 결과에 들어 있다.
  //   품번 접두로 추측하면 AXCELIS 만 맞는다. 다른 고객사는
  //   상위품목 코드에 접두가 없기 때문이다 (SAR0195D-0L2 · NKB930085).
  function goBOM(parentCode, csCode) {
    const cs = (csCode || prefixOf(parentCode) || '').toLowerCase()
    navigate(`/customer/${cs}/bom?assembly=${encodeURIComponent(parentCode)}`)
  }

  return (
    <div className="space-y-4">
      <PageHead crumb="자재" title="통합 검색"
        desc="전 고객사 품목 · BOM 을 한 번에 찾습니다. 기준코드로 고객사코드 · 위치 · 사용처(역전개) · 소요량을 함께 확인합니다." />

      <div className="flex gap-1 bg-slate-100 rounded-lg p-1 w-fit">
        {[['product', '🔎 제품 검색'], ['where', '🔍 역전개 (사용처)'], ['reqbom', '📊 소요량 조회']].map(([k, l]) => (
          <button key={k} onClick={() => setTab(k)}
            className={`px-4 py-1.5 text-xs font-semibold rounded-lg ${tab === k ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}>{l}</button>
        ))}
      </div>

      {/* 제품 검색 */}
      {tab === 'product' && (
        <>
          <div className="flex gap-2">
            <input autoFocus={typeof window !== 'undefined' && window.innerWidth >= 768 /* 휴대폰에서는 자판이 바로 올라오지 않게 */} data-search-main value={pq} onChange={e => setPq(e.target.value)} onKeyDown={e => e.key === 'Enter' && setPSubmitted(pq)}
              onPaste={(e) => {
                // 엑셀에서 품번 여러 줄을 붙이면 줄마다 찾는다 (v4.193.0)
                const terms = parseTerms(e.clipboardData?.getData('text') || '')
                if (terms.length >= 2) { e.preventDefault(); setPq(''); setPSubmitted(terms.join('\n')) }
              }}
              placeholder="기준코드·품명·제조사·제조사품번(승인 대체품 포함)·규격 검색 — 엑셀 품번 여러 줄을 붙여넣어도 됩니다"
              className="flex-1 px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500" />
            <button onClick={() => setPSubmitted(pq)} disabled={!pq.trim()}
              className="px-5 py-2 text-xs font-bold rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-40">검색</button>
          </div>
          {recent.length > 0 && (
            <div className="flex items-center gap-1.5 flex-wrap" data-recent>
              <span className="text-[11px] text-slate-400">최근 검색</span>
              {recent.map((t) => (
                <button key={t} type="button" data-recent-q={t} onClick={() => { setPq(t); setPSubmitted(t) }}
                  className={`px-2 py-0.5 rounded-full border text-[11px] font-mono ${t === pSubmitted ? 'border-[#6c5ce7] bg-[#eeebfd] text-[#6c5ce7]' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'}`}>{t}</button>
              ))}
              <button type="button" onClick={() => setRecent([])} data-recent-clear className="text-[11px] text-slate-400 hover:text-slate-600">지우기</button>
            </div>
          )}

          {manyInfo && !pLoading && !pErr && (
            <div className="rounded-xl border border-[#d5e2fb] bg-[#eef4ff] px-3 py-2 text-xs text-slate-600 flex items-start gap-2 flex-wrap" data-many>
              <b className="text-slate-800 whitespace-nowrap">붙여넣은 품번 {manyInfo.terms.length}개</b>
              <span className="text-emerald-700 font-bold whitespace-nowrap">찾음 {manyInfo.hit}</span>
              {manyInfo.missing.length > 0 && <span className="text-red-600 font-bold" data-many-missing>못 찾음 {manyInfo.missing.length} <span className="font-mono font-medium">{manyInfo.missing.slice(0, 12).join(' · ')}{manyInfo.missing.length > 12 ? ` 외 ${manyInfo.missing.length - 12}` : ''}</span></span>}
              <span className="text-slate-400">기준코드 · 제조사품번이 똑같은 것만 찾습니다{manyInfo.terms.length >= MANY_MAX ? ` · 한 번에 ${MANY_MAX}개까지` : ''}</span>
              <button type="button" onClick={() => setPSubmitted('')} data-many-clear className="ml-auto text-slate-400 hover:text-slate-600 whitespace-nowrap">지우기 ✕</button>
            </div>
          )}

          {pSubmitted && (pLoading
            ? <div className="rounded-xl border border-slate-200 overflow-hidden" data-search-loading="product">
                <table className="w-full text-xs"><tbody><SkeletonRows cols={6} rows={6} two={[0, 3]} /></tbody></table>
              </div>
            : pErr
              ? <ErrorState error={pErr} title="검색하지 못했습니다" />
            : items.length === 0
              ? <EmptyState icon="🔎" title={many ? '붙여넣은 품번과 똑같은 품목이 없습니다' : `「${pSubmitted}」 결과가 없습니다`} desc="기준코드 · 품명 · 제조사품번 일부만 넣어 보세요. 띄어쓰기나 하이픈(-)을 빼면 찾아지는 경우가 많습니다." />
              : <div className="rounded-xl border border-slate-200 overflow-x-auto">
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs whitespace-nowrap">
                      <thead><tr className="bg-slate-50 border-b border-slate-200 text-slate-400">
                        {/* 재고·구매처는 넣지 않는다 — 현장에서 물건을 찾는 화면이고,
                            수량과 협력사는 팀 내부 정보다. 필요하면 통합검색을 쓴다. */}
                        {['기준코드·품명', '고객사코드', '구분', '제조사·품번', '위치', '찾기'].map(h =>
                          <th key={h} className="px-3 py-2 text-left font-bold">{h}</th>)}
                      </tr></thead>
                      <tbody>
                        {items.map(it => (
                          <tr key={it.id} className="border-b border-slate-100 hover:bg-slate-50">
                            <td className="px-3 py-2">
                              <div className="font-mono text-indigo-600"><Hl text={it.std_code} q={pSubmitted} /></div>
                              <div className="text-[11px] text-slate-500 max-w-[220px] truncate"><Hl text={it.name} q={pSubmitted} /></div>
                            </td>
                            <td className="px-3 py-2">
                              {it.customer_item_codes?.length
                                ? <div className="flex flex-col gap-0.5">
                                    {it.customer_item_codes.map((c, i) =>
                                      <span key={i} className="font-mono text-[11px] text-slate-500">
                                        <span className="text-slate-400">{c.customers?.code?.toUpperCase()}:</span> <Hl text={c.customer_code} q={pSubmitted} />
                                      </span>)}
                                  </div>
                                : <span className="text-slate-300 text-[11px]">—</span>}
                            </td>
                            <td className="px-3 py-2"><span className={`px-1.5 py-0.5 rounded-full text-[11px] font-bold ${it.type === '가공' ? 'bg-indigo-50 text-indigo-600' : 'bg-blue-50 text-blue-600'}`}>{it.type}</span></td>
                            <td className="px-3 py-2">
                              <div className="text-slate-700"><Hl text={it.manufacturer || '-'} q={pSubmitted} /></div>
                              <div className="font-mono text-[11px] text-slate-400"><Hl text={it.manufacturer_code || ''} q={pSubmitted} /></div>
                              <MfrAltList item={it} list={it.mfrs} q={pSubmitted} className="max-w-[420px]" />
                            </td>
                            <td className="px-3 py-2 text-slate-500">
                              {/* 위치를 누르면 창고 배치도의 그 랙 시트로 (자재 위치 찾기에서 옮김 — 예전 링크는 ?code= 라 랙이 안 열렸다) */}
                              {it.location
                                ? <div className="flex flex-wrap gap-1">
                                    {it.location.split(',').map(x => x.trim()).filter(Boolean).map(loc => {
                                      const rack = rackOf(loc)
                                      return rack
                                        ? <button key={loc} onClick={() => navigate(`/rack/${rack}`)} title="창고 배치도에서 보기"
                                            className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 hover:bg-emerald-100">{loc} ↗</button>
                                        : <span key={loc} className="font-mono text-[11px]">{loc}</span>
                                    })}
                                    <AuxLocs aux={it.aux} withQty={false} />
                                  </div>
                                : '-'}
                            </td>
                            <td className="px-3 py-2">
                              <div className="flex gap-1" data-row-actions>
                                {/* 찾고 나서 바로 다음 일로 (v4.193.0) — 사용처는 누구나 · 발주 · 입고 이력은 구매자재만 */}
                                <button type="button" data-act="where" title="이 부품이 들어가는 어셈블리 보기 (역전개)" onClick={() => { setTab('where'); setRq(it.std_code); setRSubmitted(it.std_code) }}
                                  className="px-1.5 py-0.5 rounded border border-slate-200 text-[11px] text-slate-600 hover:bg-slate-50">사용처</button>
                                {buyer && <button type="button" data-act="po" title="이 품목의 구매발주 보기" onClick={() => navigate(`/customer/${csOf(it.std_code)}/purchase?q=${encodeURIComponent(it.std_code)}`)}
                                  className="px-1.5 py-0.5 rounded border border-[#d5e2fb] bg-[#eef4ff] text-[11px] text-[#1d5fd1] hover:bg-[#e1ecff]">발주</button>}
                                {buyer && <button type="button" data-act="inb" title="이 품목의 입고 이력 보기 (입고 현황)" onClick={() => navigate(`/inbound?hist=${encodeURIComponent(it.std_code)}`)}
                                  className="px-1.5 py-0.5 rounded border border-[#d5e2fb] bg-[#eef4ff] text-[11px] text-[#1d5fd1] hover:bg-[#e1ecff]">입고 이력</button>}
                                {[['img', '사진'], ['web', '사양']].map(([k, l]) => (
                                  <a key={k} href={webSearch(it, k)} target="_blank" rel="noopener noreferrer"
                                    className="px-1.5 py-0.5 rounded border border-slate-200 text-[11px] text-slate-500 hover:bg-slate-50">{l} ↗</a>
                                ))}
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>)}
        </>
      )}

      {/* 역전개 */}
      {tab === 'where' && (
        <>
          <div className="rounded-xl border border-slate-200 p-4 space-y-2">
            <p className="text-xs font-bold text-slate-700">부품 → 사용처 (전 고객사 BOM)</p>
            <p className="text-[11px] text-slate-400">기준코드·제조사품번·품명 입력 → 그 부품이 들어가는 어셈블리를 고객사별로 표시</p>
            <div className="flex gap-2">
              <input value={rq} onChange={e => setRq(e.target.value)} onKeyDown={e => e.key === 'Enter' && setRSubmitted(rq)}
                placeholder="기준코드 / 제조사품번 / 품명"
                className="flex-1 px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500" />
              <button onClick={() => setRSubmitted(rq)} disabled={!rq.trim()}
                className="px-5 py-2 text-xs font-bold rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-40">검색</button>
            </div>
          </div>

          {rSubmitted && (rLoading
            ? <div className="rounded-xl border border-slate-200 overflow-hidden" data-search-loading="where">
                <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center gap-2" data-skeleton><SkelBar w={120} h={14} /><SkelBar w={160} /></div>
                <table className="w-full text-xs"><tbody><SkeletonRows cols={6} rows={4} /></tbody></table>
              </div>
            : rErr
              ? <ErrorState error={rErr} />
            : grouped.length === 0
              ? <EmptyState icon="🔍" title="사용처가 없습니다" desc="이 품번을 쓰는 상위 BOM 이 등록돼 있지 않습니다. 고객사 BOM 이 최신인지 확인해 보세요." />
              : <div className="space-y-3">
                  {grouped.map((g, gi) => (
                    <div key={gi} className="rounded-xl border border-slate-200 overflow-x-auto">
                      <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center gap-2 flex-wrap">
                        <span className="font-mono font-bold text-indigo-600 text-sm">{g.child_code}</span>
                        <span className="text-xs text-slate-500">{g.child_name}</span>
                        {g.mfgpn && <span className="font-mono text-[11px] text-slate-400">· {g.mfg} {g.mfgpn}</span>}
                        <span className="ml-auto text-xs text-slate-400">{g.parents.length}개 어셈블리</span>
                      </div>
                      <div className="overflow-x-auto">
                        <table className="w-full text-xs whitespace-nowrap">
                          <thead><tr className="border-b border-slate-100 text-slate-400">
                            {[['고객사'], ['상위 어셈블리 (클릭→BOM)'], ['어셈블리명'],
                              ['BOM 수량', 'BOM 줄에 적힌 수량 그대로 (여러 자리에 있으면 합)'],
                              ['대당 소요', '상위 1대에 실제로 드는 수량 — 부족자재 · 소요량 조회와 같은 계산 (위 조립품 수량 0 = 참조용 · 구매/자작 반영)'],
                              ['단계', '직접 = 그 BOM 에 바로 들어 있음 · N단계 = 하위 조립품 BOM 을 거쳐 들어감 (BOM 화면의 L 레벨과 다름)'],
                              ...PO_SPANS.map(([, , l]) => [`PO ${l}`, `상위품목의 고객사 PO 수량 — 납기(약속일)가 오늘부터 거꾸로 ${l} 안인 것 · 납품 완료 포함 · 취소 제외 · 3rd party(동신 · 동원파츠) 포함`, true]),
                              ...PO_SPANS.map(([, , l]) => [`소요 ${l}`, `이 부품 소요 = 대당 소요 × 상위품목 PO ${l} 수량`, true])].map(([h, t, r]) =>
                              <th key={h} title={t} className={`px-3 py-2 font-bold ${r ? 'text-right' : 'text-left'}`}>{h}</th>)}
                          </tr></thead>
                          <tbody>
                            {g.parents.map((p, pi) => (
                              <tr key={pi} className="border-b border-slate-50 hover:bg-slate-50">
                                <td className="px-3 py-2">
                                  <span className="px-1.5 py-0.5 rounded-full bg-indigo-50 text-indigo-600 text-[11px] font-bold">
                                    {p.customer_code?.toUpperCase() || '?'}
                                  </span>
                                </td>
                                <td className="px-3 py-2">
                                  <button onClick={() => goBOM(p.parent_code, p.customer_code)} className="font-mono text-xs font-bold text-indigo-600 hover:underline">{p.parent_code} ↗</button>
                                </td>
                                <td className="px-3 py-2 text-slate-600 max-w-[240px] truncate">{p.parent_name}</td>
                                <td className="px-3 py-2 text-right text-slate-500">{Number(p.qty)}</td>
                                <td className={`px-3 py-2 text-right font-semibold ${p.eff === undefined ? 'text-slate-300' : p.eff === 0 ? 'text-violet-600' : 'text-slate-800'}`}
                                  title={p.eff === 0 && Number(p.qty) > 0 ? '위 조립품이 수량 0(참조용)이거나 구매 표시라 소요에 안 들어갑니다' : undefined}>
                                  {p.eff === undefined ? '—' : Number(p.eff)}{p.eff === 0 && Number(p.qty) > 0 && <span className="ml-1 text-[11px]">제외</span>}
                                </td>
                                <td className="px-3 py-2 text-slate-400">{p.level == null ? '-' : p.level === 1 ? '직접' : `${p.level}단계`}</td>
                                {PO_SPANS.map(([k]) => (
                                  <td key={k} data-po={k} className={`px-3 py-2 text-right font-mono ${!p.po ? 'text-slate-300' : p.po[k] ? 'text-slate-700' : 'text-slate-300'}`}
                                    title={p.po ? undefined : '이 상위품목 품번으로 온 고객사 PO 가 없습니다 (PO 가 품번으로 오지 않는 고객사 · 하위 조립품)'}>
                                    {p.po ? p.po[k].toLocaleString() : '—'}
                                  </td>
                                ))}
                                {PO_SPANS.map(([k]) => (
                                  <td key={'n' + k} data-po-need={k} className={`px-3 py-2 text-right font-mono font-bold ${partDemand(p, k) ? 'text-indigo-700' : 'text-slate-300'}`}>
                                    {p.po ? partDemand(p, k).toLocaleString() : '—'}
                                  </td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                          {g.parents.some(p => p.po) && (
                            <tfoot>
                              <tr data-po-total className="border-t-2 border-slate-200 bg-slate-50 font-bold text-slate-700">
                                <td colSpan={9} className="px-3 py-2 text-right text-[11px] text-slate-500">이 부품 소요 합계 (대당 소요 × 상위품목 PO 수량)</td>
                                {PO_SPANS.map(([k]) => (
                                  <td key={k} data-po-sum={k} className="px-3 py-2 text-right font-mono text-indigo-700">{g.parents.reduce((a, p) => a + (partDemand(p, k) || 0), 0).toLocaleString()}</td>
                                ))}
                              </tr>
                            </tfoot>
                          )}
                        </table>
                      </div>
                    </div>
                  ))}
                </div>)}
        </>
      )}

      {/* 소요량 조회 — 고객사별 화면과 같은 것을 그대로 쓴다 */}
      {tab === 'reqbom' && (
        <div className="space-y-3">
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
            <label className="block text-[11px] font-bold text-slate-500 mb-1.5">고객사</label>
            <div className="flex gap-1.5 flex-wrap">
              {customers.map(c => (
                <button key={c.code} onClick={() => setReqCs(c.code)}
                  className={`px-3 py-1.5 text-xs font-bold rounded-lg border ${
                    reqCs === c.code
                      ? 'border-indigo-500 bg-indigo-600 text-white'
                      : 'border-slate-200 bg-white text-slate-500 hover:bg-slate-100'}`}>
                  {c.name}
                </button>
              ))}
            </div>
            <p className="text-[11px] text-slate-400 mt-2">
              BOM 은 고객사마다 따로 있어 먼저 골라야 합니다. 품번 앞자리로 알 수 있습니다 —
              <span className="font-mono"> AX-</span> AXCELIS ·
              <span className="font-mono"> ED-</span> Edwards ·
              <span className="font-mono"> CS-</span> CSK ·
              <span className="font-mono"> VM-</span> VM
            </p>
          </div>

          {reqCs
            ? <ReqBOM csCodeProp={reqCs} embedded />
            : (
              <div className="rounded-xl border border-slate-200 bg-white p-10 text-center">
                <p className="text-3xl mb-2">📊</p>
                <p className="text-sm font-bold text-slate-600">고객사를 먼저 골라 주세요</p>
                <p className="text-xs text-slate-400 mt-1">
                  고른 뒤 품번·수량을 붙여넣으면 소요량이 나옵니다.
                </p>
              </div>
            )}
        </div>
      )}
    </div>
  )
}
