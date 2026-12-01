// 자재 요청 — 엑셀 붙여넣기 창 (v4.262.0)
//   상위 품번(PD)을 적고 「품번 · 수량」 두 열을 붙이면 하위 품목을 한 번에 요청 줄로 넣는다.
//   넣기 전에 찾은 품목을 보여 주고, 못 찾은 것 · 여러 개 걸린 것 · 수량 없는 것은 여기서 고친다. 재고 · 단가는 보이지 않는다.
import { useState, useMemo } from 'react'
import { supabase } from '../lib/supabase'
import { toastError } from '../lib/toast'
import { parseReqPaste, matchReqPaste, unitErr } from '../lib/mrPaste'
import Spin from './ux/Spin'

const n = (v) => (Number(v) || 0).toLocaleString('ko-KR')

export default function MrPaste({ parent: parent0 = '', custCode = '', isCut = false, onClose, onApply }) {
  const [parent, setParent] = useState(parent0)
  const [sets, setSets] = useState('1')
  const [text, setText] = useState('')
  const [rows, setRows] = useState(null)
  const [free, setFree] = useState(false)      // 못 찾은 것도 미등록 품목으로 요청
  const [busy, setBusy] = useState(false)
  const k = Number(sets) > 0 ? Number(sets) : null      // 비었거나 0 이면 넣지 못하게

  async function check(t = text) {
    const parsed = parseReqPaste(t)
    if (!parsed.length) { toastError('붙여넣은 내용이 없습니다 — 왼쪽 품번 · 오른쪽 수량'); return }
    setBusy(true)
    try { setRows(await matchReqPaste(parsed, custCode, { noMerge: isCut })) }
    catch (e) { toastError('품목 찾기 실패: ' + (e.message || e)) } finally { setBusy(false) }
  }
  const patch = (i, p) => setRows((v) => v.map((r, x) => (x === i ? { ...r, ...p } : r)))
  const setQty = (i, v) => { const q = v === '' ? null : Number(v); patch(i, { qty: q, unit: '', err: q == null || !Number.isFinite(q) ? '수량 없음' : q > 0 ? '' : '수량 0' }) }
  const pick = (i, id) => setRows((v) => v.map((x, j) => { if (j !== i) return x; const it = x.cands.find((c) => String(c.id) === String(id)) || null; return { ...x, item: it, err: /^단위 확인/.test(x.err) || !x.err ? (it ? unitErr(x, it) : '') : x.err } }))

  const stat = useMemo(() => {
    const s = { ok: 0, multi: 0, none: 0, qty: 0 }
    for (const r of rows || []) { if (r.err) s.qty++; else if (r.item) s.ok++; else if (r.cands.length) s.multi++; else s.none++ }
    return s
  }, [rows])
  const ready = (rows || []).filter((r) => !r.err && (r.item || (free && !r.cands.length)))

  async function apply() {
    if (!ready.length || !k || busy) return
    setBusy(true)
    try {
      let name = '', p = parent.trim()
      if (p) {
        const { data } = await supabase.rpc('pm_assy_search', { p_q: p, p_limit: 10 })   // 이름만 채우기 — 못 찾아도 그대로 진행
        const bare = (c) => String(c || '').toUpperCase().replace(/^(AX|ED|VM|CS)-/, '')
        const hits = (data || []).filter((a) => bare(a.code) === bare(p))
        const hit = hits.find((a) => a.code === p) || (hits.length === 1 ? hits[0] : null)   // 접두만 다른 것이 둘이면 적은 그대로
        if (hit) { p = hit.code; name = hit.name || '' }
      }
      onApply({
        parent: p, parentName: name, sets: k,
        rows: ready.map((r) => ({
          key: Math.random().toString(36).slice(2),
          item_id: r.item?.id || null, std_code: r.item?.std_code || '', item_name: r.item?.name || (r.item ? '' : r.raw),
          maker: r.item?.manufacturer || '', maker_code: r.item?.manufacturer_code || '',
          qty: String(Math.round(r.qty * k * 1000) / 1000), unit: r.item?.unit || r.unit || 'EA', reason: '', cut_mm: '', strip_l_mm: '', strip_r_mm: '', _paste: true,
        })),
        left: (rows || []).length - ready.length,
      })
    } catch (e) { toastError('넣기 실패: ' + (e.message || e)) } finally { setBusy(false) }
  }

  const tag = (r) => r.err ? ['bg-rose-50 text-rose-600', r.err] : r.item ? ['bg-emerald-50 text-emerald-700', r.times > 1 ? `찾음 · ${r.times}줄 합침` : '찾음'] : r.cands.length ? ['bg-amber-50 text-amber-700', `${r.cands.length}개 — 고르세요`] : ['bg-slate-100 text-slate-500', free ? '미등록으로 요청' : '없음']
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-end sm:items-center justify-center sm:p-4" data-mr-paste>
      <div className="bg-white w-full sm:max-w-4xl rounded-t-2xl sm:rounded-2xl max-h-[92vh] flex flex-col">
        <div className="px-5 py-3 border-b border-slate-100 flex items-center justify-between">
          <div>
            <h3 className="text-base font-bold text-slate-800">📋 엑셀 붙여넣기 — 하위 품목 한 번에</h3>
            <p className="text-xs text-slate-400">엑셀에서 <b>품번 · 수량</b> 두 열을 복사해 붙이세요. AX- 는 없어도 되고 제조사품번도 됩니다. 칸이 더 있으면 <b>머리글까지</b> 복사하세요.</p>
          </div>
          <button type="button" onClick={onClose} disabled={busy} className="text-slate-400 text-xl px-2 disabled:opacity-40" aria-label="닫기">✕</button>
        </div>
        <div className="p-4 overflow-y-auto flex-1 min-h-0 space-y-3">
          <div className="flex flex-wrap gap-3">
            <label className="flex-1 min-w-[200px] text-[11px] font-bold text-slate-500">상위 품번 (PD · 선택)
              <input value={parent} onChange={(e) => setParent(e.target.value)} placeholder="예: AX-110184850" data-mr-paste-parent
                className="mt-1 w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg" />
            </label>
            <label className="w-32 text-[11px] font-bold text-slate-500">대수 (수량 × 대수)
              <input type="number" min="1" value={sets} onChange={(e) => setSets(e.target.value)} data-mr-paste-sets
                className={`mt-1 w-full px-3 py-2 text-sm text-right font-bold border rounded-lg ${k ? 'border-slate-200' : 'border-rose-400 bg-rose-50'}`} />
            </label>
          </div>
          {!rows ? (
            <>
              <textarea value={text} autoFocus rows={10} disabled={busy} data-mr-paste-text onChange={(e) => setText(e.target.value)}
                onPaste={(e) => { const t = e.clipboardData?.getData('text') || ''; if (t && !text.trim()) { e.preventDefault(); setText(t); check(t) } }}
                placeholder={'품번\t수량\nAX-230110045\t60\n210300112\t20\n92949A108\t2'}
                className="w-full px-3 py-2 text-sm font-mono border-2 border-slate-200 rounded-lg focus:outline-none focus:border-indigo-500" />
              <button type="button" disabled={busy || !text.trim()} onClick={() => check()} data-mr-paste-check
                className="w-full py-2.5 text-sm font-bold rounded-lg bg-indigo-600 text-white disabled:opacity-40">{busy ? <span className="inline-flex items-center gap-2"><Spin />찾는 중…</span> : '품목 찾기'}</button>
            </>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="px-2 py-0.5 rounded-full font-bold bg-emerald-50 text-emerald-700" data-mr-paste-ok>찾음 {stat.ok}</span>
                {stat.multi > 0 && <span className="px-2 py-0.5 rounded-full font-bold bg-amber-50 text-amber-700">고를 것 {stat.multi}</span>}
                {stat.none > 0 && <span className="px-2 py-0.5 rounded-full font-bold bg-slate-100 text-slate-600" data-mr-paste-none>없음 {stat.none}</span>}
                {stat.qty > 0 && <span className="px-2 py-0.5 rounded-full font-bold bg-rose-50 text-rose-600">수량 확인 {stat.qty}</span>}
                {stat.none > 0 && <label className="flex items-center gap-1.5 text-slate-600"><input type="checkbox" checked={free} onChange={(e) => setFree(e.target.checked)} data-mr-paste-free />못 찾은 것도 적힌 글자 그대로 요청</label>}
                <button type="button" onClick={() => { setRows(null); setText('') }} className="ml-auto px-2.5 py-1 rounded-lg border border-slate-200 font-semibold text-slate-600">다시 붙이기</button>
              </div>
              <div className="rounded-xl border border-slate-200 overflow-x-auto">
                <table className="w-full text-xs" style={{ minWidth: 640 }}>
                  <thead className="bg-slate-50 text-slate-500"><tr className="text-left">
                    <th className="px-2 py-1.5 w-8 text-center">#</th><th className="px-2 py-1.5 w-36">붙인 품번</th><th className="px-2 py-1.5">찾은 품목</th>
                    <th className="px-2 py-1.5 w-24 text-right">수량</th>{k > 1 && <th className="px-2 py-1.5 w-20 text-right">×{k}</th>}<th className="px-2 py-1.5 w-32">상태</th><th className="w-8" />
                  </tr></thead>
                  <tbody>
                    {rows.map((r, i) => {
                      const [cls, label] = tag(r)
                      return (
                        <tr key={`${r.line}-${r.raw}`} className={`border-t border-slate-100 ${r.err || (!r.item && !free) ? 'bg-amber-50/30' : ''}`} data-mr-paste-row={r.raw}>
                          <td className="px-2 py-1 text-center text-slate-300">{r.line}</td>
                          <td className="px-2 py-1 font-mono text-slate-600 break-all">{r.raw}</td>
                          <td className="px-2 py-1">
                            {r.cands.length > 1 || (r.cands.length === 1 && !r.auto) ? (
                              <select value={r.item?.id || ''} onChange={(e) => pick(i, e.target.value)} data-mr-paste-pick className="w-full px-1.5 py-1 border border-slate-200 rounded">
                                <option value="">— 고르세요</option>
                                {r.cands.map((c) => <option key={c.id} value={c.id}>{c.std_code} · {c.name} · {c.manufacturer || ''} {c.manufacturer_code || ''}</option>)}
                              </select>
                            ) : r.item ? <><span className="font-mono font-bold text-indigo-600">{r.item.std_code}</span> <span className="text-slate-600">{r.item.name}</span>
                              {(r.item.manufacturer || r.item.manufacturer_code) && <div className="text-[11px] text-slate-400">{r.item.manufacturer} <span className="font-mono">{r.item.manufacturer_code}</span></div>}</>
                            : <span className="text-slate-400">{free ? `「${r.raw}」 그대로 요청 (구매자재가 코드를 붙임)` : '품목을 찾지 못했습니다'}</span>}
                          </td>
                          <td className="px-2 py-1 text-right"><input type="number" min="0" step="any" value={r.qty ?? ''} onChange={(e) => setQty(i, e.target.value)} data-mr-paste-qty
                            className={`w-20 px-1.5 py-1 text-right font-bold border rounded ${r.err ? 'border-rose-400 bg-rose-50' : 'border-slate-200'}`} /></td>
                          {k > 1 && <td className="px-2 py-1 text-right font-bold text-slate-700">{r.err ? '—' : n(Math.round(r.qty * k * 1000) / 1000)}</td>}
                          <td className="px-2 py-1"><span className={`px-1.5 py-0.5 rounded text-[11px] font-bold whitespace-nowrap ${cls}`}>{label}</span></td>
                          <td className="px-1 text-center"><button type="button" onClick={() => setRows((v) => v.filter((_, x) => x !== i))} className="text-slate-300 hover:text-rose-500" aria-label="이 줄 빼기">✕</button></td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
        {rows && (
          <div className="px-4 py-3 border-t border-slate-100 flex items-center gap-2">
            <span className="text-xs text-slate-500">{!k ? <b className="text-rose-600">대수를 넣어 주세요</b> : ready.length < rows.length ? <b className="text-amber-700">{rows.length - ready.length}줄은 빠집니다</b> : '모두 넣습니다'}</span>
            <button type="button" onClick={onClose} disabled={busy} className="ml-auto px-4 py-2 text-sm font-semibold rounded-lg border border-slate-200 text-slate-600 disabled:opacity-40">취소</button>
            <button type="button" disabled={busy || !ready.length || !k} onClick={apply} data-mr-paste-apply className="px-4 py-2 text-sm font-bold rounded-lg bg-indigo-600 text-white disabled:opacity-40">{busy ? <Spin /> : `${ready.length}품목 요청에 넣기`}</button>
          </div>
        )}
      </div>
    </div>
  )
}
