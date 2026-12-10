// 메뉴 위 찾기 칸 (v4.313.4 교한 요청) — 창을 따로 띄우지 않고 칸 바로 아래에 결과
//   · 메뉴: 내 권한 안의 메뉴만 (빠른 찾기 창과 같은 목록 · 같은 규칙)
//   · 품목: 품번 · 품명 · 제조사 품번 → 볼 곳 버튼 (재고 · 품목 / 어디에 쓰이나 / 발주) — 그 화면 권한이 있을 때만
//   · ASSY: BOM 에 등록된 상위 품번 → 🧬 BOM (그 고객사 BOM 에서 바로 열림)
//   ↑↓ 줄 · ←→ 볼 곳 · Enter 열기 · Esc 닫기 · 2글자부터 찾는다 (입력이 멈춘 뒤 한 번)
import { useState, useEffect, useMemo, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'
import { ilikeAny } from '../lib/pgFilter'
import { canAccessPath, isFieldOnly } from '../hooks/useProfile'
import { primaryCsCode } from '../lib/customers'
import { allowedCommands, findItems } from './CommandPalette'
import LineIcon from './layout/LineIcon'
import Hl from './ux/Hl'

async function findAssemblies(q) {
  const { data, error } = await supabase.from('projects').select('code,name,customers(code)')
    .or(ilikeAny(['code', 'name'], q)).order('code').limit(5)
  if (error) return []
  return (data || []).filter((p) => p.code && p.customers?.code)
}

export default function SideSearch({ profile, onNavigate }) {
  const nav = useNavigate()
  const [q, setQ] = useState('')
  const [dq, setDq] = useState('')
  const [open, setOpen] = useState(false)
  const [row, setRow] = useState(0)
  const [col, setCol] = useState(0)
  const box = useRef(null)
  const listRef = useRef(null)
  const [pos, setPos] = useState(null)   // 결과 칸 자리 — 메뉴 칸(좁고 스크롤)에 잘리지 않게 화면 기준으로 띄운다
  const place = () => { const r = box.current?.getBoundingClientRect(); if (r) setPos({ top: r.bottom + 4, left: r.left }) }
  useEffect(() => { const t = setTimeout(() => setDq(q.trim()), 250); return () => clearTimeout(t) }, [q])
  useEffect(() => {   // 칸 밖을 누르면 닫기
    const h = (e) => { if (box.current?.contains(e.target) || listRef.current?.contains(e.target)) return; setOpen(false) }
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [])

  const can = (p) => { try { return !!profile && canAccessPath(profile, p) } catch { return false } }
  const pcs = (primaryCsCode(profile) || 'ax').toLowerCase()
  const canSearch = !!profile && !isFieldOnly(profile) && can('/search')
  const canBuy = can(`/customer/${pcs}/purchase`)
  // BOM 을 하나라도 열 수 있을 때만 ASSY 를 찾는다 (못 여는 계정엔 조회도 안 함)
  const canBom = !!profile && !isFieldOnly(profile) && ['ax', 'ed', 'vm', 'csk', 'hc'].some((c) => can(`/customer/${c}/bom`))
  const on = open && dq.length >= 2

  const menus = useMemo(() => {
    const s = q.trim().toLowerCase()
    if (!s) return []
    return allowedCommands(profile).filter((c) => (c.label + ' ' + c.group + ' ' + c.keywords).toLowerCase().includes(s)).slice(0, 5)
  }, [q, profile])
  const { data: items = [], isFetching: f1 } = useQuery({ queryKey: ['sideItems', dq], queryFn: () => findItems(dq), enabled: on && canSearch, staleTime: 60 * 1000 })
  const { data: assys = [], isFetching: f2 } = useQuery({ queryKey: ['sideAssy', dq], queryFn: () => findAssemblies(dq), enabled: on && canBom, staleTime: 60 * 1000 })

  // 한 줄 = 이름 + 볼 곳들 (첫 번째가 Enter 기본)
  const rows = useMemo(() => {
    const out = []
    for (const c of menus) out.push({ kind: 'menu', key: 'm' + c.to + c.label, group: c.group, label: c.label, acts: [{ t: '열기', to: c.to }] })
    if (dq === q.trim()) {
      for (const it of items) {
        const code = it.std_code, e = encodeURIComponent(code)
        const acts = [{ t: '📦 재고 · 품목', to: `/search?q=${e}` }, { t: '🔁 어디에 쓰이나', to: `/search?q=${e}&tab=used` }]
        if (canBuy) acts.push({ t: '🛒 발주', to: `/customer/${pcs}/purchase?q=${e}` })
        out.push({ kind: 'item', key: 'i' + it.id, code, name: it.name, sub: it.manufacturer_code, acts })
      }
      for (const a of assys) {
        const cs = String(a.customers.code).toLowerCase()
        const to = `/customer/${cs}/bom?assembly=${encodeURIComponent(a.code)}`
        if (!can(to.split('?')[0])) continue
        const e = encodeURIComponent(a.code)
        const acts = [{ t: '🧬 BOM', to }]
        if (canSearch) acts.push({ t: '🔁 어디에 쓰이나', to: `/search?q=${e}&tab=used` })
        out.push({ kind: 'assy', key: 'a' + cs + a.code, code: a.code, name: a.name, cs: cs.toUpperCase(), acts })
      }
    }
    return out
  }, [menus, items, assys, dq, q, canBuy, canSearch, pcs])   // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { setRow(0); setCol(0) }, [q])
  useEffect(() => {   // 열려 있는 동안 창 크기 · 스크롤이 바뀌면 자리 다시
    if (!open) return
    place()
    window.addEventListener('resize', place); window.addEventListener('scroll', place, true)
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true) }
  }, [open])
  const go = (to) => { if (!to) return; setOpen(false); setQ(''); nav(to); onNavigate?.() }
  const busy = on && (f1 || f2 || dq !== q.trim())

  function onKey(e) {
    if (e.key === 'Escape') { setOpen(false); e.currentTarget.blur(); return }
    if (!rows.length) return
    const r = rows[Math.min(row, rows.length - 1)]
    if (e.key === 'ArrowDown') { e.preventDefault(); setRow((x) => Math.min(x + 1, rows.length - 1)); setCol(0) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setRow((x) => Math.max(x - 1, 0)); setCol(0) }
    else if (e.key === 'ArrowRight' && r.acts.length > 1) { e.preventDefault(); setCol((x) => Math.min(x + 1, r.acts.length - 1)) }
    else if (e.key === 'ArrowLeft' && r.acts.length > 1) { e.preventDefault(); setCol((x) => Math.max(x - 1, 0)) }
    else if (e.key === 'Enter') { e.preventDefault(); go(r.acts[Math.min(col, r.acts.length - 1)]?.to) }
  }

  const groups = [['menu', '메뉴'], ['item', '품목'], ['assy', 'ASSY (BOM)']]
  return (
    <div ref={box} className="relative" data-side-search>
      <div className={`flex items-center gap-2 px-3 py-2 rounded-lg border bg-white ${open ? 'border-indigo-400 ring-2 ring-indigo-100' : 'border-slate-200'}`}>
        <span className="text-slate-400"><LineIcon e="🔎" size={15} /></span>
        <input value={q} onChange={(e) => { setQ(e.target.value); setOpen(true) }} onFocus={() => setOpen(true)} onKeyDown={onKey}
          placeholder="메뉴 · 품번 · 품명 찾기" className="flex-1 min-w-0 text-[13px] bg-transparent focus:outline-none placeholder:text-slate-400" data-side-search-input />
        {q && <button type="button" onClick={() => { setQ(''); setOpen(false) }} className="text-slate-300 hover:text-slate-500 text-xs" title="지우기">✕</button>}
      </div>
      {open && q.trim() && pos && (
        <div ref={listRef} style={{ position: 'fixed', top: pos.top, left: pos.left }}
          className="w-[400px] max-w-[calc(100vw-90px)] z-[60] bg-white rounded-xl border border-slate-200 shadow-xl overflow-hidden" data-side-search-list>
          <div className="max-h-[60vh] overflow-y-auto py-1">
            {groups.map(([k, title]) => {
              const list = rows.map((r, i) => [r, i]).filter(([r]) => r.kind === k)
              if (!list.length) return null
              return (
                <div key={k}>
                  <p className="px-3 pt-2 pb-1 text-[11px] font-bold text-slate-400">{title}</p>
                  {list.map(([r, i]) => (
                    <div key={r.key} onMouseEnter={() => setRow(i)}
                      className={`mx-1.5 rounded-lg px-2.5 py-1.5 ${i === row ? 'bg-indigo-50' : ''}`} data-side-row={r.kind}>
                      {r.kind === 'menu' ? (
                        <button type="button" onClick={() => go(r.acts[0].to)} className="w-full flex items-center gap-2 text-left text-[13px]">
                          <span className="w-12 shrink-0 text-[11px] text-slate-400 truncate">{r.group}</span>
                          <span className="font-semibold text-slate-700 truncate"><Hl text={r.label} q={q} /></span>
                        </button>
                      ) : (
                        <>
                          <div className="flex items-center gap-2 text-[13px] min-w-0">
                            <span className="font-mono font-bold text-slate-800 shrink-0"><Hl text={r.code} q={q} /></span>
                            <span className="text-slate-500 truncate"><Hl text={r.name || ''} q={q} /></span>
                            {r.kind === 'assy' && <span className="ml-auto shrink-0 px-1.5 rounded bg-violet-100 text-violet-700 text-[10.5px] font-bold">{r.cs}</span>}
                          </div>
                          <div className="mt-1 flex flex-wrap gap-1">
                            {r.acts.map((a, j) => (
                              <button key={a.t} type="button" onClick={() => go(a.to)}
                                className={`px-2 py-0.5 rounded-md text-[12px] font-semibold border ${i === row && j === col ? 'bg-indigo-600 border-indigo-600 text-white' : 'bg-white border-slate-200 text-slate-600 hover:border-indigo-300'}`}>{a.t}</button>
                            ))}
                          </div>
                        </>
                      )}
                    </div>
                  ))}
                </div>
              )
            })}
            {!rows.length && <p className="px-3 py-4 text-center text-[13px] text-slate-400">{busy ? '찾는 중…' : q.trim().length < 2 ? '두 글자 이상 쳐 주세요' : '결과 없음'}</p>}
            {rows.length > 0 && busy && <p className="px-3 py-1.5 text-[11px] text-slate-400">더 찾는 중…</p>}
          </div>
          <div className="px-3 py-1.5 border-t border-slate-100 text-[10.5px] text-slate-400 flex gap-2.5">
            <span>↑↓ 줄</span><span>←→ 볼 곳</span><span>Enter 열기</span><span>Esc 닫기</span><span className="ml-auto">내 권한 안의 화면만</span>
          </div>
        </div>
      )}
    </div>
  )
}
