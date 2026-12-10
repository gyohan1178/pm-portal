// 🤖 AI 제안함 (v4.279.0) — Claude · ChatGPT 커넥터가 넣은 「제안」을 사람이 승인해 반영한다 (구매자재팀만)
//   납기 회신 → pm_po_set_vendor_date (📅 납기 바꾸기와 같은 길 · 사유 · 기록) · 견적 단가 → saveQuotes (품목 단가 등록과 같은 길)
//   승인 순서: pm_ai_claim(잡기) → 반영 → pm_ai_finish('승인') · 반영이 실패하면 pm_ai_finish('대기') 로 되돌린다
//   가공물 입고일자 + 메모 (v4.315.0 · 12/10 교한) → pm_prod_set_arrival (입고일자 · 비고만 · 줄마다 변경 이력) · SQL: AI제안함_생산관리입고일_반영_261210.sql
//   넣은 사람 · 담당자 · 팀장만 승인 · 거절 · 팀장은 「넘기기」 · 7일 지나면 만료 · SQL: AI제안함_반영_261202.sql
import { useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'
import { useMe } from '../hooks/useProfile'
import { AI_PROP_KEY, AI_CLIENTS, AI_TEAM, aiTeamOk, aiLeadOk, aiCanAct, dueLineState, prodLineState, groupByDate } from '../lib/aiProposals'
import { saveQuotes } from '../lib/quoteBulk'
import { refreshProcurement } from '../lib/refresh'
import { toastError, toastSuccess } from '../lib/toast'
import { kstDT } from '../lib/utils'
import AiGuide, { aiGuideSeen } from '../components/AiGuide'

const KIND = { due: ['📅 납기 회신', 'bg-sky-50 text-sky-700'], quote: ['💲 견적 단가', 'bg-amber-50 text-amber-700'], prod: ['🏭 가공물 입고', 'bg-emerald-50 text-emerald-700'] }
const ST = { 대기: 'bg-violet-50 text-violet-700', 처리중: 'bg-amber-50 text-amber-700', 승인: 'bg-emerald-50 text-emerald-700', 거절: 'bg-slate-100 text-slate-500', 만료: 'bg-slate-100 text-slate-400' }
const md = (d) => (d ? String(d).slice(5, 10).replace('-', '/') : '-')
const won = (n) => (n == null || n === '' ? '-' : `${Number(n).toLocaleString('ko-KR')}원`)
const ageDays = (t) => (Date.now() - new Date(t).getTime()) / 864e5
const noTable = (e) => e && (e.code === '42P01' || e.code === 'PGRST205' || /pm_ai_proposals/.test(e.message || '') && /does not exist|schema cache/.test(e.message || ''))
const fnErr = (e) => (e?.code === 'PGRST202' && /pm_prod_set_arrival/.test(e?.message || '') ? 'SQL(AI제안함_생산관리입고일_반영_261210.sql)을 먼저 실행해야 합니다' : (e?.message || String(e)).replace(/^.*?ERROR:\s*/, ''))

export default function AiProposals() {
  const me = useMe()
  const qc = useQueryClient()
  const [tab, setTab] = useState('mine')
  const [guide, setGuide] = useState(() => !aiGuideSeen())   // 처음 들어오면 사용법 먼저 (12/10 교한 요청)
  const ok = aiTeamOk(me)
  const lead = aiLeadOk(me)
  const open = useQuery({
    queryKey: [AI_PROP_KEY, 'open'], enabled: ok, staleTime: 30 * 1000,
    queryFn: async () => {
      const { data, error } = await supabase.from('pm_ai_proposals').select('*').in('status', ['대기', '처리중']).order('created_at', { ascending: false }).limit(300)
      if (error) throw error
      return data || []
    },
  })
  const closed = useQuery({
    queryKey: [AI_PROP_KEY, 'closed'], enabled: ok && tab === 'done', staleTime: 60 * 1000,
    queryFn: async () => {
      const { data, error } = await supabase.from('pm_ai_proposals').select('*').in('status', ['승인', '거절', '만료']).order('updated_at', { ascending: false }).limit(100)
      if (error) throw error
      return data || []
    },
  })
  const team = useQuery({
    queryKey: ['aiTeamPeople'], enabled: lead, staleTime: 10 * 60 * 1000,
    queryFn: async () => {
      const { data, error } = await supabase.from('pm_profiles').select('id,name,dept,role,status').eq('status', 'approved').in('role', ['admin', 'editor'])
      if (error) throw error
      return (data || []).filter((p) => String(p.dept || '').trim() === AI_TEAM).sort((a, b) => String(a.name).localeCompare(String(b.name), 'ko'))
    },
  })
  const refresh = () => qc.invalidateQueries({ queryKey: [AI_PROP_KEY], exact: false })

  const rows = open.data || []
  const mine = useMemo(() => rows.filter((p) => me && (p.assignee_id === me.id || p.created_by === me.id)), [rows, me])
  const late = rows.filter((p) => p.status === '대기' && ageDays(p.created_at) > 3)

  if (!me) return null
  if (!ok) return <div className="p-6 text-sm text-slate-500" data-ai-prop-denied>🤖 AI 제안함은 {AI_TEAM}팀만 씁니다</div>
  const list = tab === 'mine' ? mine : tab === 'team' ? rows : (closed.data || [])
  const err = tab === 'done' ? closed.error : open.error
  const loading = tab === 'done' ? closed.isLoading : open.isLoading

  const tabBtn = (k, label, n) => (
    <button key={k} type="button" onClick={() => setTab(k)} data-ai-tab={k}
      className={`h-8 px-3 rounded-lg text-[12.5px] font-bold border ${tab === k ? 'bg-violet-600 border-violet-600 text-white' : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'}`}>
      {label}{n != null && <span className="ml-1 opacity-80">{n}</span>}
    </button>
  )
  return (
    <div className="p-4 md:p-6 max-w-5xl space-y-3" data-ai-proposals>
      {guide && <AiGuide onClose={() => setGuide(false)} />}
      <div>
        <div className="flex items-center gap-2">
          <h1 className="text-lg font-extrabold text-slate-900">🤖 AI 제안함</h1>
          <button type="button" onClick={() => setGuide(true)} data-ai-guide-open title="AI 연결 사용법 다시 보기"
            className="ml-auto h-8 px-3 rounded-lg text-[12.5px] font-bold bg-[#eeebfd] text-[#6c5ce7] hover:brightness-95 flex-none">📖 사용법</button>
        </div>
        <p className="text-[12.5px] text-slate-500 break-keep">Claude · ChatGPT 가 준비한 변경입니다. <b className="text-slate-700">승인</b>을 눌러야 포털에 반영됩니다 (납기 바꾸기 · 품목 단가 등록 · 생산관리 가공물 입고일과 같은 길로 · 기록이 남음). 넣은 사람 · 담당자 · 팀장만 승인할 수 있고, 7일이 지나면 만료됩니다.</p>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {tabBtn('mine', '내 제안', mine.length)}
        {tabBtn('team', `${AI_TEAM} 전체`, rows.length)}
        {tabBtn('done', '처리됨')}
        {lead && late.length > 0 && <span className="ml-auto text-[12px] font-bold text-rose-600 bg-rose-50 border border-rose-200 rounded-lg px-2.5 py-1" data-ai-late>⏰ 3일 넘게 밀린 제안 {late.length}건</span>}
      </div>
      {noTable(err) ? <p className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-xl px-4 py-3">AI 제안함 SQL(AI제안함_반영_261202.sql)을 먼저 실행해야 합니다</p>
        : err ? <p className="text-sm text-rose-600">불러오지 못했습니다: {err.message}</p>
        : loading ? <div className="h-24 rounded-xl pm-skel" />
        : !list.length ? <p className="text-sm text-slate-400 bg-white border border-slate-200 rounded-xl px-4 py-8 text-center" data-ai-empty>{tab === 'done' ? '처리한 제안이 없습니다' : '대기 중인 제안이 없습니다 — Claude · ChatGPT 에서 「납기 회신 반영해줘」 · 「견적 단가 넣어줘」 · 「가공물 분할 입고일 넣어줘」라고 하면 여기로 옵니다'}</p>
        : list.map((p) => <Card key={p.id} p={p} me={me} lead={lead} team={team.data || []} onChanged={refresh} qc={qc} />)}
    </div>
  )
}

function Card({ p, me, lead, team, onChanged, qc }) {
  const [busy, setBusy] = useState(false)
  const pay = p.payload || {}
  const lines = pay.lines || []
  const isOpen = ['대기', '처리중'].includes(p.status)
  const canAct = aiCanAct(me, p)
  // 납기: 지금 발주 상태 (제안 뒤 바뀌었는지)
  //   생산관리: 지금 입고일 · 메모 (제안 뒤 바뀌었는지 · 이미 반영됐는지)
  const live = p.kind === 'due' || p.kind === 'prod'
  const cur = useQuery({
    queryKey: [AI_PROP_KEY, p.kind === 'prod' ? 'prod' : 'po', p.id], enabled: live && isOpen, staleTime: 30 * 1000,
    queryFn: async () => {
      const ids = lines.map((l) => (p.kind === 'prod' ? l.id : l.po_id)).filter(Boolean)
      if (!ids.length) return {}
      const { data, error } = p.kind === 'prod'
        ? await supabase.from('production').select('id,status,arrival_date,memo').in('id', ids)
        : await supabase.from('purchase_orders').select('id,po_number,vendor_date,promise_date,status,qty_remaining').in('id', ids)
      if (error) throw error
      return Object.fromEntries((data || []).map((x) => [x.id, x]))
    },
  })
  const waitCur = live && isOpen && !cur.isSuccess
  const state = (l) => (!cur.data ? { off: false } : p.kind === 'due' ? dueLineState(l, cur.data[l.po_id]) : p.kind === 'prod' ? prodLineState(l, cur.data[l.id]) : { off: false })
  const keyOf = (l, i) => (p.kind === 'due' ? l.po_id : p.kind === 'prod' ? l.id : `${l.item_id}#${i}`)
  const [pick, setPick] = useState(() => new Set(lines.map(keyOf)))
  const [upd, setUpd] = useState(() => Object.fromEntries(lines.map((l, i) => [keyOf(l, i), !!l.update_price])))
  const chosen = lines.filter((l, i) => pick.has(keyOf(l, i)) && !state(l).off)
  const toggle = (k) => setPick((s) => { const n = new Set(s); n.has(k) ? n.delete(k) : n.add(k); return n })

  async function approve() {
    if (busy || !chosen.length || waitCur) return
    if (p.status === '처리중' && !window.confirm(p.kind === 'quote'
      ? '이 제안은 처리 중에 멈췄습니다. 견적이 이미 들어갔을 수 있으니 「품목 단가 등록 · 견적 이력」에서 먼저 확인하세요.\n그래도 다시 반영할까요?'
      : '이 제안은 처리 중에 멈췄습니다. 이미 같은 값이 된 줄은 빠지고 나머지만 반영합니다. 다시 반영할까요?')) return
    setBusy(true)
    const { error: ce } = await supabase.rpc('pm_ai_claim', { p_id: p.id })
    if (ce) { setBusy(false); toastError('처리를 시작하지 못했습니다: ' + fnErr(ce)); onChanged(); return }
    const done = []
    let quotesSaved = false
    try {
      if (p.kind === 'due') {
        for (const g of groupByDate(chosen)) {
          const { data, error } = await supabase.rpc('pm_po_set_vendor_date', { p_ids: g.ids, p_date: g.date, p_reason: `${pay.reason || 'AI 제안'} (AI 제안 #${p.id})` })
          if (error) throw error
          done.push({ date: g.date, ids: g.ids, n: Number(data) || 0 })
        }
        refreshProcurement(qc)
        qc.invalidateQueries({ queryKey: ['purchase'], exact: false })
      } else if (p.kind === 'prod') {
        const { data, error } = await supabase.rpc('pm_prod_set_arrival', {
          p_rows: chosen.map((l) => ({ id: l.id, new_date: l.new_date || null, memo: l.memo || null })),
          p_reason: `${pay.reason || 'AI 제안'} (AI 제안 #${p.id})`,
        })
        if (error) throw error
        done.push({ n: Number(data) || 0, ids: chosen.map((l) => l.id) })
        qc.invalidateQueries({ queryKey: ['production'], exact: false })
      } else {
        await saveQuotes(chosen.map((l, i) => ({ item_id: l.item_id, unit_price: l.unit_price, lead_time: l.lead_time, moq: l.moq, updatePrice: !!upd[keyOf(l, lines.indexOf(l))] })),
          { vendorId: pay.vendor_id, quoteDate: pay.quote_date, validUntil: pay.valid_until, memo: [pay.memo, `AI 제안 #${p.id}`].filter(Boolean).join(' · '), onSaved: () => { quotesSaved = true } })
        done.push({ n: chosen.length })
        qc.invalidateQueries({ queryKey: ['quotes'], exact: false })
      }
    } catch (e) {
      const msg = fnErr(e)
      // 견적은 이미 들어갔으면 「승인」으로 닫는다 — 대기로 돌리면 다시 승인할 때 견적이 두 번 들어간다
      const r2 = quotesSaved
        ? await supabase.rpc('pm_ai_finish', { p_id: p.id, p_status: '승인', p_result: { quotes_saved: true, error: msg }, p_note: '견적은 저장됨 · 품목 매입가 · MOQ 갱신 실패 — 품목 화면에서 확인' })
        : await supabase.rpc('pm_ai_finish', { p_id: p.id, p_status: '대기', p_result: { error: msg, partial: done }, p_note: done.length ? '일부만 반영됨 — 확인 필요' : '반영 실패' })
      setBusy(false); onChanged()
      toastError(`${quotesSaved ? '견적은 저장했지만 품목 갱신을 못 했습니다' : `반영하지 못했습니다${done.length ? ' (일부는 반영됨 — 발주 화면에서 확인)' : ''}`}: ${msg}${r2.error ? ` · 제안 상태도 못 바꿈: ${fnErr(r2.error)}` : ''}`)
      return
    }
    const { error: fe } = await supabase.rpc('pm_ai_finish', { p_id: p.id, p_status: '승인', p_result: { applied: done, picked: chosen.length, of: lines.length } })
    setBusy(false); onChanged()
    if (fe) toastError('반영은 됐지만 제안 상태를 못 바꿨습니다: ' + fnErr(fe))
    else toastSuccess(p.kind === 'due' ? `${done.reduce((s, x) => s + x.n, 0)}줄 받을 날 변경` : p.kind === 'prod' ? `생산관리 ${done[0]?.n ?? 0}줄 가공물 입고 · 메모 변경` : `견적 ${chosen.length}품목 저장`)
  }
  async function reject() {
    if (busy) return
    const why = window.prompt('거절 사유 (비워도 됨)', '')
    if (why === null) return
    setBusy(true)
    const { error } = await supabase.rpc('pm_ai_finish', { p_id: p.id, p_status: '거절', p_result: null, p_note: why || null })
    setBusy(false); onChanged()
    if (error) toastError('거절하지 못했습니다: ' + fnErr(error)); else toastSuccess('거절했습니다')
  }
  async function assign(uid) {
    if (!uid || busy) return
    setBusy(true)
    const { data, error } = await supabase.rpc('pm_ai_assign', { p_id: p.id, p_assignee: uid })
    setBusy(false); onChanged()
    if (error) toastError('넘기지 못했습니다: ' + fnErr(error)); else toastSuccess(`${data} 님에게 넘겼습니다`)
  }

  const [kl, kc] = KIND[p.kind] || [p.kind, 'bg-slate-100 text-slate-600']
  const old = isOpen && p.status === '대기' && ageDays(p.created_at) > 3
  return (
    <div className={`bg-white border rounded-xl p-3 ${old ? 'border-rose-200' : 'border-slate-200'} ${isOpen ? '' : 'opacity-70'}`} data-ai-card={p.id}>
      <div className="flex flex-wrap items-center gap-2">
        <span className={`text-[11px] font-bold rounded-lg px-2 py-0.5 ${kc}`}>{kl}</span>
        <span className="text-[13.5px] font-extrabold text-slate-800">{p.title}</span>
        <span className={`text-[11px] font-bold rounded-lg px-2 py-0.5 ${ST[p.status] || ''}`}>{p.status}</span>
        <span className="basis-full md:basis-auto md:ml-auto text-[11px] text-slate-400 md:whitespace-nowrap">#{p.id} · {AI_CLIENTS[p.client_id] || 'AI'} · {p.created_name || '-'} · {kstDT(p.created_at)}{old ? ' · ⏰ 밀림' : ''}</span>
      </div>
      <div className="text-[11.5px] text-slate-500 mt-0.5">
        {p.kind === 'due' || p.kind === 'prod' ? <>사유 「{pay.reason}」</> : <>{pay.vendor} · 견적일 {pay.quote_date}{pay.valid_until ? ` · 유효 ${pay.valid_until}` : ''}{pay.memo ? ` · ${pay.memo}` : ''}</>}
        {' · '}담당 <b className="text-slate-700">{p.assignee_name || '-'}</b>
        {!isOpen && p.decided_name && <> · {p.status} {p.decided_name} {kstDT(p.decided_at)}</>}
        {p.note && <> · <span className="text-amber-700">{p.note}</span></>}
      </div>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full text-[12px]" data-ai-lines>
          <tbody>
            {lines.map((l, i) => {
              const k = keyOf(l, i), s = state(l)
              return (
                <tr key={k} className={`border-t border-slate-100 ${s.off ? 'text-slate-400' : ''}`}>
                  {isOpen && <td className="py-1 pr-2 w-6"><input type="checkbox" disabled={!canAct || s.off || busy} checked={!s.off && pick.has(k)} onChange={() => toggle(k)} /></td>}
                  {p.kind === 'due' ? (<>
                    <td className="py-1 pr-3 font-mono whitespace-nowrap">{l.po_number || <span className="text-slate-400">번호 없음</span>}</td>
                    <td className="py-1 pr-3 whitespace-nowrap text-slate-500">{l.order_date ? `발주 ${md(l.order_date)}` : ''}</td>
                    <td className="py-1 pr-3 whitespace-nowrap">{l.std_code} <span className="text-slate-400">{l.item_name}</span></td>
                    <td className="py-1 pr-3 whitespace-nowrap">잔량 {Number(l.qty_remaining || 0).toLocaleString('ko-KR')}{l.qty_ordered ? `/${Number(l.qty_ordered).toLocaleString('ko-KR')}` : ''}</td>
                    <td className="py-1 pr-3 whitespace-nowrap"><span className="text-slate-400 line-through">{md(l.old_vendor_date || l.promise_date)}</span> → <b className="text-violet-700">{md(l.new_date)}</b></td>
                  </>) : p.kind === 'prod' ? (<>
                    <td className="py-1 pr-3 font-mono whitespace-nowrap">{l.pn} <b className="text-slate-700">{l.hogi}</b></td>
                    <td className="py-1 pr-3 whitespace-nowrap">입고 {l.new_date ? <><span className="text-slate-400 line-through">{md(l.old_date)}</span> → <b className="text-violet-700">{md(l.new_date)}</b></> : <span className="text-slate-400">{md(l.old_date)} 그대로</span>}</td>
                    <td className="py-1 pr-3 text-[11.5px] min-w-[140px] max-w-[260px]">{l.memo ? <span className="break-keep">메모 {l.old_memo && <span className="text-slate-400 line-through mr-1">{l.old_memo}</span>}<b className="text-violet-700">{l.memo}</b></span> : ''}</td>
                    <td className="py-1 pr-3 whitespace-nowrap text-slate-500">{l.status}{l.req_date ? ` · 납기 ${md(l.req_date)}` : ''}</td>
                    <td className="py-1 pr-3 text-slate-500 max-w-[200px] truncate" title={l.name}>{l.customer_code ? `${l.customer_code} · ` : ''}{l.name}</td>
                  </>) : (<>
                    <td className="py-1 pr-3 font-mono whitespace-nowrap">{l.std_code}</td>
                    <td className="py-1 pr-3 text-slate-500 max-w-[260px] truncate">{l.name}</td>
                    <td className="py-1 pr-3 whitespace-nowrap">{l.old_price != null && <span className="text-slate-400 line-through mr-1">{won(l.old_price)}</span>}<b className="text-violet-700">{won(l.unit_price)}</b></td>
                    <td className="py-1 pr-3 whitespace-nowrap text-slate-500">{l.moq ? `MOQ ${Number(l.moq).toLocaleString('ko-KR')} (품목에도)` : ''}{l.lead_time ? ` · ${l.lead_time}` : ''}</td>
                    <td className="py-1 pr-3 whitespace-nowrap">{isOpen ? <label className="inline-flex items-center gap-1 text-slate-600"><input type="checkbox" disabled={!canAct || busy} checked={!!upd[k]} onChange={(e) => setUpd((u) => ({ ...u, [k]: e.target.checked }))} /> 매입가도 바꿈</label> : (l.update_price ? '매입가도 바꿈' : '')}</td>
                  </>)}
                  <td className="py-1 text-[11px] whitespace-nowrap">{s.why ? <span className="text-slate-400">{s.why}</span> : s.warn ? <span className="text-amber-700">⚠ {s.warn}</span> : ''}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {isOpen && (
        <div className="flex flex-wrap items-center gap-1.5 mt-2">
          {canAct ? (<>
            <button type="button" onClick={approve} disabled={busy || !chosen.length || waitCur} data-ai-approve
              className="h-8 px-3 rounded-lg bg-violet-600 text-white text-[12.5px] font-bold disabled:opacity-40">{waitCur ? (p.kind === 'prod' ? '생산관리 확인 중…' : '발주 확인 중…') : p.status === '처리중' ? `⚠ 멈춘 처리 다시 (${chosen.length})` : `✔ 승인 (${chosen.length}${p.kind === 'quote' ? '품목' : '줄'} 반영)`}</button>
            <button type="button" onClick={reject} disabled={busy} data-ai-reject className="h-8 px-3 rounded-lg border border-slate-200 text-[12.5px] font-bold text-slate-500 hover:bg-slate-50">✕ 거절</button>
          </>) : <span className="text-[11.5px] text-slate-400">넣은 사람 · 담당자 · 팀장만 승인할 수 있습니다</span>}
          {lead && p.status === '대기' && (
            <select value="" onChange={(e) => assign(e.target.value)} disabled={busy} data-ai-assign className="ml-auto h-8 px-2 rounded-lg border border-slate-200 text-[12px] text-slate-600 bg-white">
              <option value="">👤 넘기기…</option>
              {team.filter((t) => t.id !== p.assignee_id).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          )}
        </div>
      )}
    </div>
  )
}
