// ⏸ 보류 리뷰 (v4.311.0 · 2026-12-09 교한 요청) — 순환실사에서 못 세고 넘긴 칸을 주 1회 같이 정리한다
//   · 사유별로 묶어 보여 주고, 줄마다 넘김(계속 보류) · 확인(담당자가 봐야 함) · 풀기(다시 실사 순서로)
//   · 같은 렉 · 같은 날 · 같은 사유로 4칸 넘게 걸린 것은 한 줄로 (G2 47칸 등) — 한 번에 결정 · 풀기
//   · 넘김 · 확인은 보류리뷰_반영_261209.sql 뒤에 저장된다. 그 전에도 화면 · 풀기는 된다.
//   계산은 lib/cycleHold.js
import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { useCycleBase, useHolds, useHoldReview } from '../../hooks/useCycleCount'
import { HOLD_CATS, buildRows, holdWeek, weeksHeld } from '../../lib/cycleHold'
import { normLoc } from '../../lib/cycleCount'
import { todayISO, kst } from '../../lib/utils'
import { useConfirm } from '../../components/ux/ConfirmDialog'

const md = (d) => (d ? String(d).slice(5, 10).replace('-', '/') : '')
const CAT_CLS = {
  rose: 'bg-rose-50 text-rose-800 border-rose-200', amber: 'bg-amber-50 text-amber-800 border-amber-200',
  sky: 'bg-sky-50 text-sky-800 border-sky-200', violet: 'bg-violet-50 text-violet-800 border-violet-200',
  slate: 'bg-slate-50 text-slate-700 border-slate-200',
}
const DEC = { pass: '넘김', ask: '확인', release: '풀기' }

// 이번 주 월~일 (이 PC 날짜 기준 — 주간업무보고와 같은 셈)
function thisWeek() {
  const now = new Date()
  const day = now.getDay() || 7
  const mon = new Date(now); mon.setDate(now.getDate() - day + 1); mon.setHours(12, 0, 0, 0)
  const sun = new Date(mon); sun.setDate(mon.getDate() + 6)
  const f = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  return { from: f(mon), to: f(sun) }
}

export default function CycleHolds() {
  const nav = useNavigate()
  const today = todayISO()
  const { data: base } = useCycleBase()
  const hq = useHolds()
  const api = useHoldReview()
  const [ask, confirmEl] = useConfirm()
  const [own, setOwn] = useState('전체')
  const [view, setView] = useState('all')   // all · unseen · old
  const [open, setOpen] = useState({})       // 묶음 칸 펼침

  const rowsAll = hq.data?.rows || []
  const reviewSetup = hq.data?.reviewSetup !== false
  const active = useMemo(() => rowsAll.filter((h) => !h.released_at), [rowsAll])

  // 보류 칸의 장부 품목 (묶음이 아닌 칸만 보여 줌 — 칸이 많아도 한 번에)
  const locs = useMemo(() => [...new Set(active.map((h) => normLoc(h.location)))], [active])
  const inv = useQuery({
    queryKey: ['cycleHoldsInv', locs.join(',')], enabled: locs.length > 0, staleTime: 60 * 1000,
    queryFn: async () => {
      const out = []
      for (let i = 0; i < locs.length; i += 150) {
        const { data, error } = await supabase.from('inventory').select('item_id,location,qty').in('location', locs.slice(i, i + 150))
        if (error) throw error
        out.push(...(data || []))
      }
      const ids = [...new Set(out.map((r) => r.item_id))]
      const code = new Map()
      for (let i = 0; i < ids.length; i += 200) {
        const { data, error } = await supabase.from('items').select('id,std_code').in('id', ids.slice(i, i + 200))
        if (error) throw error
        ;(data || []).forEach((x) => code.set(x.id, x.std_code))
      }
      const m = new Map()
      for (const r of out) {
        const k = normLoc(r.location)
        if (!m.has(k)) m.set(k, [])
        m.get(k).push({ std_code: code.get(r.item_id) || '?', qty: Number(r.qty) || 0 })
      }
      return m
    },
  })

  const rows = useMemo(() => buildRows(rowsAll, base?.owners, inv.data || null), [rowsAll, base, inv.data])
  const wk = useMemo(() => thisWeek(), [])
  const st = useMemo(() => holdWeek(rowsAll, wk.from, wk.to, today), [rowsAll, wk, today])
  const owners = useMemo(() => [...new Set(rows.map((r) => r.owner))].sort((a, b) => a.localeCompare(b, 'ko')), [rows])
  const shown = rows.filter((r) => (own === '전체' || r.owner === own)
    && (view === 'all' || (view === 'unseen' ? !r.review : weeksHeld(r.held_date, today) >= 4)))
  const cellsOf = (list) => list.reduce((s, r) => s + r.locs.length, 0)

  async function doRelease(r) {
    if (r.locs.length > 1) {
      const ok = await ask({ title: `${r.locs.length}칸 보류를 풉니다`, desc: '풀면 다시 실사 순서에 들어갑니다 (오늘 목록에 나올 수 있음).', items: r.locs.slice(0, 12), more: Math.max(0, r.locs.length - 12), okText: `${r.locs.length}칸 풀기` })
      if (!ok) return
    }
    await api.release(r.locs)
  }
  async function doReview(r, v) {
    if (!reviewSetup) { await api.review(r.locs, v); return }   // SQL 전 — 안내 문구가 뜬다
    if (r.review === v) { await api.review(r.locs, null); return }   // 같은 것 다시 누르면 지움
    let note = null
    if (v === 'ask') {
      const res = await ask({ title: `${r.bulk ? `${r.locs.length}칸` : r.locs[0]} — 확인 필요`, desc: '누가 무엇을 확인할지 적어 두면 다음 주에 이어 보기 쉽습니다 (비워도 됨).', okText: '남기기', input: { label: '메모', placeholder: '예: 황주현 — 장부 수량 다시 확인' } })
      if (!res) return
      note = res.value || null
    }
    await api.review(r.locs, v, note)
  }

  const card = (label, val, sub, cls, data) => (
    <div data-hold-kpi={data} className={`rounded-xl border px-3.5 py-2.5 ${cls}`}>
      <p className="text-[11px] font-bold opacity-80">{label}</p>
      <p className="text-xl font-extrabold tabular-nums">{val}</p>
      <p className="text-[11px] opacity-80">{sub}</p>
    </div>
  )
  const chip = (on, label, onClick, data) => (
    <button type="button" data-hold-filter={data} onClick={onClick}
      className={`px-3 py-1.5 rounded-full text-xs font-bold border ${on ? 'bg-violet-600 text-white border-violet-600' : 'bg-white text-slate-600 border-slate-200 hover:border-violet-300'}`}>{label}</button>
  )
  const diff = st.now - st.prev

  return (
    <div className="p-4 md:p-6 max-w-6xl space-y-3" data-cycle-holds>
      {confirmEl}
      <div>
        <h1 className="text-lg font-extrabold text-slate-900">⏸ 보류 리뷰</h1>
        <p className="text-[12.5px] text-slate-500 break-keep">순환실사에서 못 세고 넘긴 칸을 사유별로 모았습니다. 주 1회 같이 보고 줄여 나갑니다 —
          <b className="text-slate-700"> 넘김</b>은 계속 보류, <b className="text-slate-700">확인</b>은 담당자가 볼 것, <b className="text-slate-700">풀기</b>는 다시 실사 순서에 넣습니다. 그 칸을 세거나 음수가 풀리면 저절로 풀립니다.</p>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
        {card('지금 보류', `${st.now}칸`, `지난주 끝 ${st.prev}칸 → ${diff > 0 ? '+' : ''}${diff}`, 'bg-amber-50 border-amber-200 text-amber-900', 'now')}
        {card('이번 주 풀림', `${st.released}칸`, `세서 ${st.relCounted} · 음수 ${st.relNeg} · 직접 ${st.relHand} · 새로 ${st.added}`, 'bg-emerald-50 border-emerald-200 text-emerald-900', 'released')}
        {card('4주 넘음', `${st.old4w}칸`, '오래 묵은 것부터', 'bg-rose-50 border-rose-200 text-rose-900', 'old')}
        {card('아직 안 본 것', reviewSetup ? `${st.unseen}칸` : '—', reviewSetup ? '넘김 · 확인 안 정함' : 'SQL 실행 뒤 셈', 'bg-violet-50 border-violet-200 text-violet-900', 'unseen')}
      </div>

      {!reviewSetup && (
        <p data-hold-nosql className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">넘김 · 확인을 남기려면 DB 설정(보류리뷰_반영_261209.sql)을 먼저 실행해야 합니다. 「풀기」는 지금도 됩니다.</p>
      )}

      <div className="flex flex-wrap items-center gap-1.5">
        {chip(own === '전체', '담당 전체', () => setOwn('전체'), 'own:전체')}
        {owners.map((o) => chip(own === o, `${o} 렉`, () => setOwn(o), `own:${o}`))}
        <span className="w-2" />
        {chip(view === 'all', '전부', () => setView('all'), 'view:all')}
        {reviewSetup && chip(view === 'unseen', '안 본 것만', () => setView('unseen'), 'view:unseen')}
        {chip(view === 'old', '4주 넘은 것', () => setView('old'), 'view:old')}
        <span className="ml-auto text-xs text-slate-500">{cellsOf(shown)}칸 · {shown.length}줄</span>
      </div>

      {hq.isLoading ? <div className="h-24 rounded-xl pm-skel" />
        : hq.error ? <p className="text-sm text-rose-600">불러오지 못했습니다: {hq.error.message}</p>
        : !shown.length ? <p data-hold-empty className="text-sm text-slate-400 bg-white border border-slate-200 rounded-xl px-4 py-8 text-center">{active.length ? '이 조건에 맞는 보류가 없습니다' : '보류 칸이 없습니다 — 순환실사 칸에서 ⏸ 를 누르면 여기로 옵니다'}</p>
        : HOLD_CATS.map(([k, title, sug, desc, color]) => {
          const list = shown.filter((r) => r.cat === k)
          if (!list.length) return null
          return (
            <section key={k} data-hold-cat={k} className="bg-white rounded-xl border border-slate-200 overflow-hidden">
              <div className={`px-3.5 py-2 border-b ${CAT_CLS[color]}`}>
                <b className="text-sm">{title}</b> <span className="text-xs opacity-80">{cellsOf(list)}칸 · 제안 {DEC[sug]} · {desc}</span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs min-w-[760px]">
                  <thead><tr className="bg-slate-50 text-slate-500 border-b border-slate-100">
                    <th className="px-3 py-1.5 text-left font-bold w-[120px]">칸</th>
                    <th className="px-3 py-1.5 text-left font-bold">남긴 사유 · 장부 품목</th>
                    <th className="px-3 py-1.5 text-left font-bold w-[96px]">보류</th>
                    <th className="px-3 py-1.5 text-left font-bold w-[104px] whitespace-nowrap">담당 · 건 사람</th>
                    <th className="px-3 py-1.5 text-left font-bold w-[210px]">결정</th>
                  </tr></thead>
                  <tbody>
                    {list.map((r) => {
                      const w = weeksHeld(r.held_date, today)
                      const btn = (v, label) => {
                        const on = v !== 'release' && r.review === v
                        const cls = on ? (v === 'pass' ? 'bg-emerald-600 text-white border-emerald-600' : 'bg-rose-600 text-white border-rose-600')
                          : `bg-white text-slate-600 border-slate-200 hover:border-violet-300 ${!r.review && v === sug ? 'border-dashed border-violet-400' : ''}`
                        return (
                          <button type="button" data-hold-act={`${v}:${r.locs[0]}`} disabled={api.busy}
                            onClick={() => (v === 'release' ? doRelease(r) : doReview(r, v))}
                            className={`px-2.5 py-1 rounded-lg border font-bold whitespace-nowrap disabled:opacity-40 ${cls}`}>{label}</button>
                        )
                      }
                      return (
                        <tr key={r.key} data-hold-row={r.locs[0]} className={`border-b border-slate-100 align-top ${r.review === 'pass' ? 'bg-emerald-50/40' : r.review === 'ask' ? 'bg-rose-50/40' : ''}`}>
                          <td className="px-3 py-2">
                            {r.bulk
                              ? <><b className="font-mono text-slate-800">{r.locs[0].split('-')[0]} {r.locs.length}칸</b>
                                  <button type="button" onClick={() => setOpen((o) => ({ ...o, [r.key]: !o[r.key] }))} className="block text-[11px] text-violet-600 hover:underline">{open[r.key] ? '접기 ▴' : '칸 보기 ▾'}</button></>
                              : <button type="button" onClick={() => nav(`/cell/${r.locs[0]}`)} className="font-mono font-bold text-indigo-600 hover:underline whitespace-nowrap">{r.locs[0]}</button>}
                          </td>
                          <td className="px-3 py-2">
                            <span className="text-slate-800">{r.reason || <span className="text-slate-400">사유 없음</span>}</span>
                            {r.items.length > 0 && (
                              <span className="block text-[11px] text-slate-500">장부 {r.items.slice(0, 4).map((it, i) => (
                                <span key={i}>{i ? ' · ' : ''}<span className="font-mono">{it.std_code}</span> <b className={it.qty < 0 ? 'text-rose-600' : ''}>{it.qty.toLocaleString()}</b></span>
                              ))}{r.items.length > 4 ? ` 외 ${r.items.length - 4}` : ''}</span>
                            )}
                            {!r.bulk && !r.items.length && inv.isSuccess && <span className="block text-[11px] text-slate-400">장부에 이 칸 품목 없음</span>}
                            {r.bulk && open[r.key] && <span className="block mt-1 text-[11px] text-slate-500 font-mono break-all">{r.locs.join(' ')}</span>}
                            {r.review && (
                              <span data-hold-review={r.review} className="block mt-1 text-[11px] text-slate-500">{r.review === 'pass' ? '넘김' : '확인 필요'} · {r.reviewed_name || '—'} {r.reviewed_at ? md(kst(r.reviewed_at)) : ''}{r.review_note ? ` 「${r.review_note}」` : ''}</span>
                            )}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            {md(r.held_date)}
                            {w >= 1 && <span className={`ml-1 px-1.5 py-0.5 rounded text-[10.5px] font-bold ${w >= 4 ? 'bg-rose-50 text-rose-700' : 'bg-amber-50 text-amber-700'}`}>{w}주째</span>}
                          </td>
                          <td className="px-3 py-2 text-slate-600 whitespace-nowrap">{r.owner}<span className="block text-[11px] text-slate-400">{r.held_name || '—'}</span></td>
                          <td className="px-3 py-2">
                            <div className="flex gap-1">{btn('pass', '넘김')}{btn('ask', '확인')}{btn('release', r.locs.length > 1 ? `${r.locs.length}칸 풀기` : '풀기')}</div>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          )
        })}
      <p className="text-[11px] text-slate-400">점선 테두리 = 제안. 넘김 · 확인을 다시 누르면 결정이 지워집니다. 풀어도 그 칸 재고 · 위치는 그대로입니다.</p>
    </div>
  )
}
