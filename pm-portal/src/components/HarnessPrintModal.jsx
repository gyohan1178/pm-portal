import { useState, useEffect, useMemo, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { toastError, toastSuccess } from '../lib/toast'
import Spin from './ux/Spin'
import { useMe, myAuthUser } from '../hooks/useProfile'
import {
  canPickDir, loadDir, saveDir, dirPermission, listPdfs, listFromInput, indexFiles,
  findOcr, judge, buildPdf, recordPrinted, fillTokens,
  fetchDwgRecords, pickDwgRecord, commonDir, fileByPath, revKey,
  quickFind, subDirs, ocrNames, dwgKeysOf,
} from '../lib/harnessPrint'

// 🖨 작업지시서 · 도면 출력 (v4.230.0) — 하네스 출도 · 불출에서 고른 AXCELIS 줄을 바로 출력
//   orders: [{ key, order, isNew }] — 부르는 쪽(HarnessRelease)이 공정관리 건과 맞춰 둔 것
//   mode 'ed' (v4.231.0) — Edwards: 작업지시서 없이 도면만. 파일은 도면 조회 자료(pm_drawings)의 NAS 경로로 바로 연다
//     ⚠ 지금은 PDF 만 (QR · 공정관리 기록 없음) — 실제 담당자가 따로 출도 중이라 형식만 갖춰 두고 확인 뒤 켠다
//   ⚠ 창은 닫기 버튼으로만 닫힌다 (바깥을 눌러도 안 닫힘)

const FOLDERS = [
  { key: 'ocr', t: '📄 작업지시서 (OCR) 폴더', hint: '파일명 도번_REV.pdf', path: '\\\\jinsuntech-nas\\1. 공용폴더\\♠ QR ♠\\3. AXCELIS_QR\\Axcelis_OCR\\※ Axcelis_[OCR 개별 지시서]' },
  { key: 'dwg', t: '📐 도면 (Conversion) 폴더', hint: '파일명 도번_REV[_판].pdf', path: '\\\\jinsuntech-nas\\1. 공용폴더\\1. 업체별 프로젝트\\3. AXCELIS\\1. 도면\\3. 하네스 도면\\2. Conversion 도면' },
]
// 기본 부수 — 지시서 1 · 도면 2 · 지시서 먼저 (2026-12-07 교한: 도면은 2부씩)
const REC0 = { wo: 1, dwg: 2, first: 'wo' }
// 기억 이름을 바꿔 예전에 저장된 「도면 1」 대신 새 기본값으로 한 번 시작한다 (창을 열기만 해도 저장돼 모든 PC 에 1 이 남아 있었다)
const REC_KEY = 'hr.print.rec.v2'
const HF0 = { header: { on: false, l: '', c: '{프로젝트} {도번} {REV}', r: '' }, footer: { on: false, l: '', c: '{페이지} / {전체}', r: '{수량} {납기}' } }
const kept = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k) || 'null'); return v ? { ...d, ...v } : d } catch { return d } }
const keep = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)) } catch { /* 기억 못 해도 그대로 */ } }

function useFolder(key, deep = true) {
  const [st, setSt] = useState({ phase: 'load' })   // load · none · ask · scan · ready · err
  const handleRef = useRef(null)
  const scan = async (h, name) => {
    if (!deep) { setSt({ phase: 'ready', name, handle: h }); return }   // 경로로 바로 여는 폴더 — 훑지 않는다
    setSt({ phase: 'scan', name })
    try {
      const list = await listPdfs(h)
      setSt({ phase: 'ready', name, count: list.length, idx: indexFiles(list) })
    } catch (e) { setSt({ phase: 'err', name, msg: e.message }) }
  }
  useEffect(() => {
    let off = false
    ;(async () => {
      const h = canPickDir() ? await loadDir(key) : null
      if (off) return
      if (!h) { setSt({ phase: 'none' }); return }
      handleRef.current = h
      const p = await dirPermission(h)
      if (off) return
      if (p === 'granted') scan(h, h.name); else setSt({ phase: 'ask', name: h.name })
    })()
    return () => { off = true }
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  const allow = async () => {
    const h = handleRef.current; if (!h) return
    if ((await dirPermission(h, true)) === 'granted') scan(h, h.name)
  }
  const pick = async () => {
    try {
      const h = await window.showDirectoryPicker({ id: `hr-${key}`, mode: 'read' })
      handleRef.current = h; await saveDir(key, h); scan(h, h.name)
    } catch (e) { if (e?.name !== 'AbortError') toastError('폴더를 열지 못했습니다: ' + e.message) }
  }
  const fromInput = (files) => {
    const list = listFromInput(files || [])
    const name = (files?.[0]?.webkitRelativePath || '').split('/')[0] || '(폴더)'
    setSt({ phase: 'ready', name, count: list.length, idx: indexFiles(list), temp: true, files: [...(files || [])] })
  }
  return { st, allow, pick, fromInput }
}

function FolderCard({ f, fo, extra }) {
  const s = fo.st
  const inRef = useRef(null)
  const tone = s.phase === 'ready' ? 'border-emerald-200 bg-emerald-50/50' : s.phase === 'ask' ? 'border-amber-200 bg-amber-50/50' : 'border-slate-200 bg-slate-50'
  const copyPath = async () => { try { await navigator.clipboard.writeText(f.path); toastSuccess('경로를 복사했습니다 — 폴더 고르는 창 주소칸에 붙여넣으세요') } catch { toastError('복사가 막혔습니다') } }
  return (
    <div className={`rounded-xl border p-3 text-xs ${tone}`} data-hp-folder={f.key}>
      <div className="font-bold text-slate-700">{f.t}</div>
      <div className="mt-1 min-h-[18px]">
        {s.phase === 'load' && <span className="text-slate-400">확인 중…</span>}
        {s.phase === 'scan' && <span className="inline-flex items-center gap-1.5 text-slate-500"><Spin />{s.name} 읽는 중… (파일이 많으면 조금 걸립니다)</span>}
        {s.phase === 'ready' && <span className="text-emerald-700 font-bold">✓ {s.name}{s.count != null ? ` · PDF ${s.count.toLocaleString('ko-KR')}개` : ' 연결됨'}{s.temp ? ' (이번만)' : ''}</span>}
        {s.phase === 'ask' && <button type="button" onClick={fo.allow} className="px-2.5 py-1 rounded-lg bg-white border border-amber-300 font-bold text-amber-700">🔓 {s.name} 허용</button>}
        {s.phase === 'none' && <span className="text-slate-500">아직 연결 안 됨</span>}
        {s.phase === 'err' && <span className="text-rose-600 font-bold">읽기 실패 — {s.msg}</span>}
      </div>
      <div className="text-slate-400 mt-1.5 flex flex-wrap gap-x-2">
        <span>{f.hint}</span>
        {canPickDir()
          ? <button type="button" onClick={fo.pick} className="underline hover:text-slate-600">{s.phase === 'none' ? '폴더 고르기' : '다시 고르기'}</button>
          : <><button type="button" onClick={() => inRef.current?.click()} className="underline hover:text-slate-600">폴더 고르기</button>
              <input ref={inRef} type="file" webkitdirectory="" directory="" multiple className="hidden" onChange={(e) => { fo.fromInput(e.target.files); e.target.value = '' }} /></>}
        <button type="button" onClick={copyPath} className="underline hover:text-slate-600">NAS 경로 복사</button>
        {canPickDir() && <span>· 이 PC 에 기억</span>}
      </div>
      {extra}
    </div>
  )
}

const x_in = (m, k) => k in m

export default function HarnessPrintModal(props) {
  return props.mode === 'ed' ? <EdPrint {...props} /> : <AxPrint {...props} />
}

function AxPrint({ orders, onClose, onDone }) {
  const qc = useQueryClient()
  const me = useMe()
  // v4.232.0 — 폴더를 통째로 훑지 않는다 (NAS 는 느리다)
  //   작업지시서: 파일 이름(도번_REV.pdf 등)으로 바로 열어 봄 — 고른 폴더 · 바로 아래 하위 폴더까지
  //   도면: 도면 조회 자료(pm_drawings)의 NAS 경로로 그 파일만 연다 (컨버팅 우선)
  const ocr = useFolder('ocr', false), dwg = useFolder('dwg', false)
  const [ocrMap, setOcrMap] = useState({})      // key → 찾은 지시서 | null
  const [full, setFull] = useState(null)        // 「폴더 전체 훑기」 결과 { idx } | { n, running }
  const stopRef = useRef(false)
  const [recs, setRecs] = useState(null)
  const [dwgMap, setDwgMap] = useState({})
  const [rec, setRec] = useState(() => kept(REC_KEY, REC0))
  const [hf, setHf] = useState(() => kept('hr.print.hf', HF0))
  const [pick, setPick] = useState(null)        // 고른 줄 (처음엔 「준비」만)
  const [busy, setBusy] = useState('')
  const [done, setDone] = useState(null)        // { url, name, n, added, marked, recErr }
  // 출력 방법 (v4.308.1) — full: 지시서 + 도면 · noWo: 지시서 없이 도면만(공정관리 기록 남김) · reprint: 도면 재출력(기록 안 남김)
  //   기억하지 않는다 — 재출력으로 둔 채 다음에 처음 출력하면 「출력됨」 기록이 빠지기 때문
  const [how, setHowRaw] = useState('full')
  const dwgOnly = how !== 'full'
  const setHow = (k) => { setHowRaw(k); setPick(null) }   // 방법을 바꾸면 「준비」 줄로 다시 고른다
  useEffect(() => keep(REC_KEY, rec), [rec])
  useEffect(() => keep('hr.print.hf', hf), [hf])

  // 작업지시서 — 이름으로 바로 찾기
  useEffect(() => {
    if (ocr.st.phase !== 'ready' || !ocr.st.handle) return
    let off = false
    setOcrMap({})
    ;(async () => {
      const subs = await subDirs(ocr.st.handle)
      const m = {}
      for (const x of orders) {
        const f = await quickFind(ocr.st.handle, ocrNames(x.order), subs)
        if (f) { const stem = f.name.replace(/\.pdf$/i, ''); const k = dwgKeysOf(stem)[0]; m[x.key] = { ...f, stem, rev: k?.rev || '' } } else m[x.key] = null
        if (off) return
      }
      if (!off) setOcrMap(m)
    })()
    return () => { off = true }
  }, [ocr.st, orders])
  // 폴더 전체 훑기 — 이름이 다른(REV 다른) 지시서까지 찾을 때만. 진행 수를 보이고 「그만」 가능
  async function fullScan() {
    const h = ocr.st.handle; if (!h) return
    stopRef.current = false
    setFull({ n: 0, running: true })
    try {
      const list = await listPdfs(h, { maxDepth: 1, onCount: (n) => setFull({ n, running: true }), stop: () => stopRef.current })
      setFull({ idx: indexFiles(list), n: list.length })
    } catch (e) { setFull(null); if (!stopRef.current) toastError('훑기 실패: ' + e.message) }
  }
  // 도면 — 도면 조회 자료로 경로를 알아 그 파일만
  useEffect(() => {
    let off = false
    fetchDwgRecords([...new Set(orders.map((x) => 'AX-' + x.order.dwg_no))])
      .then((r) => { if (!off) setRecs(r) }).catch((e) => { if (!off) { setRecs([]); toastError(e.message) } })
    return () => { off = true }
  }, [orders])
  const recMap = useMemo(() => { const m = {}; (recs || []).forEach((r) => { (m[r.std_code] ||= []).push(r) }); return m }, [recs])
  const recOf = useMemo(() => (o) => pickDwgRecord(recMap['AX-' + o.dwg_no], o.rev), [recMap])
  // PO REV 는 있는데 그 REV 도면이 없음 (다른 REV 도면은 있음) — 다른 REV 로 바꿔 뽑지 않고 빼 둔다 (v4.308.3)
  const revMiss = (o) => !!revKey(o.rev) && (recMap['AX-' + o.dwg_no] || []).length > 0 && !recOf(o)
  const dwgSuggest = useMemo(() => commonDir(orders.map((x) => recOf(x.order)?.file_path)), [orders, recOf])
  useEffect(() => {
    if (dwg.st.phase !== 'ready' || !recs) return
    let off = false
    ;(async () => {
      const m = {}
      for (const x of orders) {
        const r = recOf(x.order)
        if (!r) { m[x.key] = null; continue }
        let f = null
        if (dwg.st.handle) f = await fileByPath(dwg.st.handle, r.file_path)
        else { const tail = String(r.file_path).split('\\').slice(-2).join('/'); const ff = (dwg.st.files || []).find((y) => (y.webkitRelativePath || '').endsWith(tail)); f = ff ? { name: ff.name, get: async () => ff } : null }
        m[x.key] = f ? { ...f, rev: r.rev } : null
        if (off) return
      }
      if (!off) setDwgMap(m)
    })()
    return () => { off = true }
  }, [dwg.st, recs, orders, recOf])

  const ready = dwgOnly
    ? dwg.st.phase === 'ready' && recs !== null && orders.every((x) => x.key in dwgMap)
    : ocr.st.phase === 'ready' && recs !== null && (ocr.st.idx || orders.every((x) => x.key in ocrMap))   // 도면 목록까지 받아야 REV 없음을 가른다
  const rows = useMemo(() => orders.map((x) => {
    const d = dwg.st.phase === 'ready' ? (dwgMap[x.key] || null) : null
    if (dwgOnly) {   // 도면만 — 지시서는 보지 않고 PO REV 와 도면 REV 만 대조
      const pr = revKey(x.order.rev), dr = d ? revKey(d.rev) : ''
      const miss = !d && revMiss(x.order)
      return { ...x, ocr: null, dwg: d, j: { status: miss ? 'noRev' : !d ? 'noDwg' : pr && dr && dr !== pr ? 'rev' : how === 'reprint' && x.isNew ? 'first' : 'ok', pr: x.order.rev || '', wr: '', dr: d ? (d.rev || '?') : miss ? '없음' : '' } }
    }
    const idx = full?.idx || ocr.st.idx
    const o = idx ? findOcr(idx, x.order) : (ocrMap[x.key] || null)
    const j = judge(x.order, o, d)
    // 지시서는 있는데 PO REV 도면이 없음 — 지시서만 뽑히지 않게 빼 둔다
    if (o && j.status === 'ok' && revMiss(x.order)) return { ...x, ocr: o, dwg: d, j: { ...j, status: 'noRev', dr: '없음' } }
    return { ...x, ocr: o, dwg: d, j }
  }), [orders, ocr.st, ocrMap, full, dwg.st, dwgMap, dwgOnly, how, recMap, recOf]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (ready && pick === null) setPick(new Set(rows.filter((r) => r.j.status === 'ok').map((r) => r.key))) }, [ready, rows, pick])
  const sel = pick || new Set()
  const can = (r) => (dwgOnly ? !!r.dwg && r.j.status !== 'first' : !!r.ocr && r.j.status !== 'noRev')   // PO REV 도면 없는 줄은 지시서만 나가지 않게 · 재출력은 공정관리에 있는 건만 — 처음 뽑는 건은 「지시서 없이」로 (기록이 빠지지 않게)
  const chosen = rows.filter((r) => sel.has(r.key) && can(r))
  const cnt = { ok: rows.filter((r) => r.j.status === 'ok').length, rev: rows.filter((r) => r.j.status === 'rev' || r.j.status === 'noRev').length, no: rows.filter((r) => r.j.status === (dwgOnly ? 'noDwg' : 'noOcr')).length }
  const dwgSheets = chosen.filter((r) => r.dwg).length
  const nDwg = dwgOnly ? Math.max(1, rec.dwg) : rec.dwg

  async function make() {
    if (!chosen.length) return
    const w = window.open('', '_blank')   // 누른 순간 창을 열어 둔다 (다 만든 뒤 열면 팝업이 막힌다)
    setBusy('PDF 만드는 중…')
    try {
      const { blob } = await buildPdf(chosen, dwgOnly ? { wo: 0, dwg: nDwg, first: 'dwg' } : rec, hf, (i, n) => setBusy(`PDF 만드는 중… ${i + 1} / ${n}`))
      const url = URL.createObjectURL(blob)
      const d = new Date(), p2 = (v) => String(v).padStart(2, '0')
      const name = `하네스${how === 'reprint' ? '도면재출력' : dwgOnly ? '도면출력' : '출력'}_AXCELIS_${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}_${p2(d.getHours())}${p2(d.getMinutes())}.pdf`
      if (w) w.location.href = url
      if (how === 'reprint') {   // 도면 재출력 — 공정관리 기록 · 출력 표시를 건드리지 않는다
        setDone({ url, name, n: chosen.length, reprint: true, opened: !!w })
        toastSuccess(`${chosen.length}건 도면 재출력 — 공정관리 기록은 그대로`)
        return
      }
      setBusy('공정관리에 기록하는 중…')
      let r = null, recErr = ''
      try {
        const au = await myAuthUser()
        r = await recordPrinted(chosen, { name: me?.name, email: au?.email }, name)
      } catch (e) { recErr = e.message }
      setDone({ url, name, n: chosen.length, added: r?.added || 0, marked: r?.marked || 0, recErr, opened: !!w })
      if (!recErr) toastSuccess(`${chosen.length}건 출력 — 공정관리 등록 ${r.added} · 출력 표시 ${r.marked}`)
      else toastError(recErr)
      qc.invalidateQueries({ queryKey: ['harnessRelease'], exact: false })
      onDone?.()
    } catch (e) {
      try { w?.close() } catch { /* 이미 닫힘 */ }
      toastError('출력 실패: ' + e.message)
    } finally { setBusy('') }
  }
  const missCopy = async () => {
    const t = rows.filter((r) => r.j.status === 'noOcr').map((r) => `${r.order.dwg_no}\t${r.order.rev}`).join('\n')
    try { await navigator.clipboard.writeText(t); toastSuccess('지시서 없는 도번을 복사했습니다') } catch { toastError('복사가 막혔습니다') }
  }
  const setHF = (k, patch) => setHf((v) => ({ ...v, [k]: { ...v[k], ...patch } }))
  const sample = orders[0]?.order || {}

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" data-harness-print>
      <div className="bg-white w-full max-w-5xl rounded-2xl overflow-hidden max-h-[92vh] flex flex-col">
        <div className="px-5 py-3 border-b border-slate-100 flex items-center gap-3">
          <b className="text-base text-slate-800">🖨 작업지시서 · 도면 출력 — AXCELIS {orders.length}줄</b>
          <button type="button" onClick={onClose} disabled={!!busy} className="ml-auto px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-bold text-slate-500 disabled:opacity-40">닫기 ✕</button>
        </div>
        <div className="p-5 space-y-4 overflow-y-auto text-xs">
          {!canPickDir() && <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-amber-800">이 브라우저는 폴더를 기억하지 못합니다 — 크롬 · 엣지에서 쓰면 한 번 고른 폴더를 기억합니다. 지금은 매번 고릅니다.</div>}
          <div className="flex items-center gap-1 flex-wrap" data-hp-how>
            <span className="font-bold text-slate-500 mr-1">출력 방법</span>
            {[['full', '📄 지시서 + 도면', '작업지시서(QR)와 도면을 같이 · 공정관리에 출력 기록'],
              ['noWo', '📐 지시서 없이 (도면만)', '지시서가 없는 건 — 도면만 뽑고 공정관리에 출력 기록 (불출 대기로 넘어감)'],
              ['reprint', '🔁 도면 재출력', '이미 출력한 건의 도면만 다시 — 공정관리 기록은 그대로']].map(([k, l, t]) => (
              <button key={k} type="button" data-hp-how-opt={k} title={t} onClick={() => setHow(k)} disabled={!!busy || !!done}
                className={`px-3 py-1.5 rounded-full border font-bold disabled:opacity-50 ${how === k ? 'bg-slate-800 border-slate-800 text-white' : 'bg-white border-slate-200 text-slate-600 hover:border-slate-400'}`}>{l}</button>
            ))}
            {dwgOnly && <span className="ml-2 text-slate-400">{how === 'reprint' ? '공정관리 기록 · 출력 표시를 남기지 않습니다' : 'QR 이 붙은 지시서가 없으니 현장 스캔은 안 됩니다 — 출력 기록만 남깁니다'}</span>}
          </div>
          <div className={`grid gap-3 ${dwgOnly ? '' : 'md:grid-cols-2'}`}>
            {!dwgOnly && <FolderCard f={FOLDERS[0]} fo={ocr} extra={ocr.st.phase === 'ready' && ocr.st.handle && (
              <div className="mt-1.5 text-[11px] text-slate-500">
                {ocr.st.phase === 'ready' && !ready && <span className="inline-flex items-center gap-1"><Spin />파일 이름으로 찾는 중…</span>}
                {ready && !full && <>이름(도번_REV 등)으로 바로 찾습니다 · <button type="button" onClick={fullScan} className="underline">🔎 폴더 전체 훑기</button> <span className="text-slate-400">(REV 다른 지시서까지 — 느림)</span></>}
                {full?.running && <span className="inline-flex items-center gap-1.5"><Spin />훑는 중… {full.n.toLocaleString('ko-KR')}개 <button type="button" onClick={() => { stopRef.current = true }} className="px-1.5 py-0.5 rounded border border-slate-300 bg-white font-bold">그만</button></span>}
                {full?.idx && <>전체 훑음 · PDF {full.n.toLocaleString('ko-KR')}개 <button type="button" onClick={() => setFull(null)} className="underline">이름으로 찾기로</button></>}
              </div>
            )} />}
            <FolderCard f={{ ...FOLDERS[1], hint: '도면 조회 자료의 경로로 그 파일만 엶', path: dwgSuggest || FOLDERS[1].path }} fo={dwg} extra={
              <div className="mt-1.5 text-[11px] text-slate-500">{recs === null ? '도면 목록 읽는 중…' : dwgSuggest ? <>이 줄들의 도면 위치: <span className="font-mono">{dwgSuggest}</span> — 이 폴더(또는 그 위)를 연결</> : '도면 조회에 이 품번들 도면이 없습니다'}</div>
            } />
          </div>

          {!ready ? (
            <div className="rounded-xl border border-dashed border-slate-300 p-6 text-center text-slate-400">{dwgOnly ? (dwg.st.phase === 'ready' ? '도면을 찾는 중…' : '도면 폴더를 연결하면 줄마다 도면을 찾아 PO REV 와 대조합니다')
              : ocr.st.phase === 'ready' ? '작업지시서를 이름으로 찾는 중…' : '작업지시서 폴더를 연결하면 줄마다 지시서 · 도면을 찾아 REV 를 대조합니다'}</div>
          ) : (
            <div className="rounded-lg border border-slate-200 overflow-hidden">
              <table className="w-full">
                <thead className="bg-slate-50 text-slate-500 text-[11px]">
                  <tr className="text-left">
                    <th className="px-3 py-2 w-8"><input type="checkbox" checked={rows.filter(can).every((r) => sel.has(r.key)) && rows.some(can)}
                      onChange={(e) => setPick(e.target.checked ? new Set(rows.filter(can).map((r) => r.key)) : new Set())} /></th>
                    <th className="px-3 py-2">도번</th><th className="px-3 py-2">PO · 라인</th><th className="px-3 py-2 text-right">수량</th>
                    <th className="px-3 py-2">납기</th><th className="px-3 py-2">REV (PO · 지시서 · 도면)</th><th className="px-3 py-2">상태</th><th className="px-3 py-2">공정관리</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const o = r.order, s = r.j.status
                    const tag = s === 'ok' ? (r.dwg || dwg.st.phase !== 'ready' ? ['✓ 준비', 'bg-emerald-50 text-emerald-700'] : ['지시서만 (도면 없음)', 'bg-sky-50 text-sky-700'])
                      : s === 'rev' ? ['⚠ REV 다름 (빼 둠)', 'bg-amber-50 text-amber-700'] : s === 'noRev' ? [`⚠ 도면 REV ${o.rev} 없음 (빼 둠)`, 'bg-amber-50 text-amber-700'] : s === 'noDwg' ? ['도면 없음', 'bg-rose-50 text-rose-600'] : s === 'first' ? ['처음 출력 — 「지시서 없이」로', 'bg-sky-50 text-sky-700'] : ['지시서 없음', 'bg-rose-50 text-rose-600']
                    const odd = (v) => v && o.rev && v !== '?' && v.toUpperCase() !== String(o.rev).toUpperCase()
                    return (
                      <tr key={r.key} className={`border-t border-slate-100 ${s === 'rev' || s === 'noRev' ? 'bg-amber-50/40' : s === 'noOcr' || s === 'noDwg' ? 'bg-rose-50/30' : ''}`} data-hp-row={o.dwg_no}>
                        <td className="px-3 py-2"><input type="checkbox" disabled={!can(r)} checked={sel.has(r.key)} onChange={() => setPick((v) => { const x = new Set(v || []); x.has(r.key) ? x.delete(r.key) : x.add(r.key); return x })} /></td>
                        <td className="px-3 py-2 font-mono font-bold">{o.dwg_no}</td>
                        <td className="px-3 py-2 font-mono">{o.po} · {o.ord_ln || '-'}/{o.del_ln || '-'}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{o.qty}</td>
                        <td className="px-3 py-2 tabular-nums">{String(o.due || '').slice(5)}</td>
                        <td className="px-3 py-2 font-mono">{r.j.pr || '?'} · <span className={odd(r.j.wr) ? 'text-amber-700 font-bold' : ''}>{dwgOnly ? '안 씀' : r.j.wr || '—'}</span> · <span className={odd(r.j.dr) ? 'text-amber-700 font-bold' : ''}>{dwg.st.phase === 'ready' ? (x_in(dwgMap, r.key) ? (r.j.dr || '없음') : '…') : '—'}</span></td>
                        <td className="px-3 py-2"><span className={`px-2 py-0.5 rounded-full font-bold whitespace-nowrap ${tag[1]}`}>{tag[0]}</span></td>
                        <td className="px-3 py-2 text-slate-500 whitespace-nowrap">{r.isNew ? '새로 등록' : '등록된 건'}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}

          <div className="rounded-lg bg-slate-50 border border-slate-200 px-3 py-2.5 space-y-2" data-hp-opts>
            <div className="flex items-center gap-4 flex-wrap">
              <span className="font-bold text-slate-500">부수</span>
              {!dwgOnly && <label className="flex items-center gap-1">지시서 <input type="number" min="0" max="9" value={rec.wo} onChange={(e) => setRec((v) => ({ ...v, wo: Math.max(0, Math.min(9, +e.target.value || 0)) }))} className="w-12 px-1.5 py-0.5 border rounded text-right" /></label>}
              <label className="flex items-center gap-1">도면 <input type="number" min={dwgOnly ? 1 : 0} max="9" value={dwgOnly ? nDwg : rec.dwg} onChange={(e) => setRec((v) => ({ ...v, dwg: Math.max(0, Math.min(9, +e.target.value || 0)) }))} className="w-12 px-1.5 py-0.5 border rounded text-right" /></label>
              {!dwgOnly && <label className="flex items-center gap-1">순서
                <select value={rec.first} onChange={(e) => setRec((v) => ({ ...v, first: e.target.value }))} className="px-1.5 py-0.5 border rounded bg-white"><option value="wo">지시서 → 도면</option><option value="dwg">도면 → 지시서</option></select>
              </label>}
              <span className="ml-auto text-slate-400">{dwgOnly ? '도면만 · 부수는 이 PC 에 기억' : '기본값 지시서 1 · 도면 2 · 지시서 먼저 · 바꾸면 이 PC 에 기억'}</span>
            </div>
            <HfRows hf={hf} setHF={setHF} sample={sample} />
            <div className="text-[11px] text-slate-400">쓸 수 있는 꼬리표: {'{프로젝트} {도번} {REV} {PO} {오더라인} {납품라인} {수량} {납기} {CCN} {불출일} {페이지} {전체}'} · 이 PC 에 기억</div>
          </div>

          {done && (
            <div className={`rounded-xl border px-4 py-3 ${done.recErr ? 'border-rose-200 bg-rose-50' : 'border-emerald-200 bg-emerald-50'}`} data-hp-done>
              <b className={done.recErr ? 'text-rose-700' : 'text-emerald-700'}>{done.recErr ? '⚠ PDF 는 만들었지만 공정관리 기록이 안 됐습니다' : done.reprint ? `✅ ${done.n}건 도면 재출력 — 공정관리 기록은 그대로` : `✅ ${done.n}건 출력 — 공정관리 새 등록 ${done.added} · 출력 표시 ${done.marked}`}</b>
              {done.recErr && <div className="text-rose-600 mt-1">{done.recErr} — 이 상태로 현장에서 스캔하면 「등록할까요?」가 뜹니다. 화면을 캡처해 알려 주세요.</div>}
              <div className="mt-2 flex gap-2">
                <a href={done.url} target="_blank" rel="noreferrer" className="px-3 py-1.5 rounded-lg bg-white border font-bold text-slate-700">📄 PDF 열기{done.opened ? ' (새 창에 열림)' : ''}</a>
                <a href={done.url} download={done.name} className="px-3 py-1.5 rounded-lg bg-white border font-bold text-slate-700">💾 저장</a>
              </div>
            </div>
          )}
        </div>
        <div className="px-5 py-3 border-t border-slate-100 flex items-center gap-3 text-xs">
          <span className="text-slate-500">{!ready ? '폴더를 연결하세요' : dwgOnly
            ? <>준비 <b className="text-slate-800">{cnt.ok}</b> · REV 다름 {cnt.rev} · 도면 없음 {cnt.no} → 고른 {chosen.length}건 = 도면 {chosen.length * nDwg}부</>
            : <>준비 <b className="text-slate-800">{cnt.ok}</b> · REV 다름 {cnt.rev} · 지시서 없음 {cnt.no} → 고른 {chosen.length}건 = 지시서 {chosen.length * rec.wo}부 + 도면 {dwgSheets * rec.dwg}부</>}</span>
          {cnt.no > 0 && !dwgOnly && <button type="button" onClick={missCopy} className="ml-auto px-3 py-2 rounded-lg border font-bold text-slate-600">📋 없는 도번 복사</button>}
          <button type="button" onClick={make} disabled={!chosen.length || !!busy || !!done} data-hp-make
            className={`${cnt.no > 0 && !dwgOnly ? '' : 'ml-auto '}inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#6c5ce7] text-white font-bold disabled:opacity-40`}>
            {busy ? <><Spin />{busy}</> : done ? '✓ 출력함 — 다시 뽑으려면 창을 닫고 다시 여세요' : `🖨 PDF 만들기 (${chosen.length}건)`}
          </button>
        </div>
        <div className="px-5 pb-3 text-[11px] text-slate-400">{how === 'reprint' ? '만들면 PDF 가 새 창에 열립니다. 도면 재출력은 공정관리 기록 · 출력 표시를 남기지 않습니다.'
          : '만들면 PDF 가 새 창에 열리고, 공정관리에 건 등록(없으면) + 「출력됨」 표시 + 출력 이력이 남아 이 화면 「출력됨 · 불출 대기」로 넘어갑니다.' + (dwgOnly ? ' 지시서(QR) 없이 뽑으면 현장 폰 스캔은 안 됩니다.' : ' 현장 폰 스캔은 지금과 같습니다.')}</div>
      </div>
    </div>
  )
}

// 머릿말 · 꼬리말 칸 (AXCELIS · Edwards 같이 씀)
function HfRows({ hf, setHF, sample }) {
  return [['header', '머릿말'], ['footer', '꼬리말']].map(([k, t]) => (
    <div key={k} className="flex items-center gap-2 flex-wrap">
      <label className="flex items-center gap-1 font-bold text-slate-500 w-16"><input type="checkbox" checked={!!hf[k].on} onChange={(e) => setHF(k, { on: e.target.checked })} />{t}</label>
      {['l', 'c', 'r'].map((p) => (
        <input key={p} value={hf[k][p] || ''} disabled={!hf[k].on} onChange={(e) => setHF(k, { [p]: e.target.value })} placeholder={{ l: '왼쪽', c: '가운데', r: '오른쪽' }[p]}
          className="flex-1 min-w-[140px] px-2 py-1 border rounded font-mono text-[11px] disabled:opacity-40" />
      ))}
      {hf[k].on && <span className="text-slate-400 basis-full pl-[72px]">예) {['l', 'c', 'r'].map((p) => fillTokens(hf[k][p], sample, 1, 2)).filter(Boolean).join('   |   ') || '(비어 있음)'}</span>}
    </div>
  ))
}

const ED_REC0 = { wo: 0, dwg: 1, first: 'dwg' }
const ED_HF0 = { header: { on: true, l: '{PO} {오더라인}/{납품라인}', c: '{도번} Rev {REV}', r: '' }, footer: { on: true, l: '', c: '{페이지} / {전체}', r: '수량 {수량} · 납기 {납기}' } }

// Edwards — 도면만 · PDF 만 (v4.231.0)
function EdPrint({ orders, onClose }) {
  const root = useFolder('edroot', false)
  const [recs, setRecs] = useState(null)        // pm_drawings 자료
  const [files, setFiles] = useState({})        // key → 연 파일 | null
  const [rec, setRec] = useState(() => kept('hr.print.rec.ed', ED_REC0))
  const [hf, setHf] = useState(() => kept('hr.print.hf.ed', ED_HF0))
  const [pick, setPick] = useState(null)
  const [busy, setBusy] = useState('')
  const [done, setDone] = useState(null)
  useEffect(() => keep('hr.print.rec.ed', rec), [rec])
  useEffect(() => keep('hr.print.hf.ed', hf), [hf])
  useEffect(() => {
    let off = false
    fetchDwgRecords([...new Set(orders.map((x) => x.order.std_code).filter(Boolean))])
      .then((r) => { if (!off) setRecs(r) }).catch((e) => { if (!off) { setRecs([]); toastError(e.message) } })
    return () => { off = true }
  }, [orders])
  const byCode = useMemo(() => { const m = {}; (recs || []).forEach((r) => { (m[r.std_code] ||= []).push(r) }); return m }, [recs])
  const rows = useMemo(() => orders.map((x) => ({ ...x, rec: pickDwgRecord(byCode[x.order.std_code], x.order.rev) })), [orders, byCode])
  const suggest = useMemo(() => commonDir(rows.map((r) => r.rec?.file_path)), [rows])
  // 연결한 폴더 안에서 경로대로 파일을 연다
  useEffect(() => {
    if (root.st.phase !== 'ready' || !recs) return
    let off = false
    ;(async () => {
      const m = {}
      for (const r of rows) {
        if (!r.rec) { m[r.key] = null; continue }
        if (root.st.handle) m[r.key] = await fileByPath(root.st.handle, r.rec.file_path)
        else {   // 폴더 접근이 안 되는 브라우저 — 고른 파일 목록에서 경로 끝이 같은 것
          const tail = String(r.rec.file_path).split('\\').slice(-2).join('/')
          const f = (root.st.files || []).find((x) => (x.webkitRelativePath || '').endsWith(tail))
          m[r.key] = f ? { name: f.name, get: async () => f } : null
        }
      }
      if (!off) setFiles(m)
    })()
    return () => { off = true }
  }, [root.st, recs, rows])
  const stOf = (r) => {
    if (!recs) return ['…', 'bg-slate-100 text-slate-400', 'wait']
    if (!r.rec && revKey(r.order.rev) && byCode[r.order.std_code]?.length) return [`⚠ 도면 REV ${r.order.rev} 없음 (빼 둠)`, 'bg-amber-50 text-amber-700', 'rev']   // PO REV 를 지킨다 (v4.308.3)
    if (!r.rec) return ['도면 없음 (도면 조회에 없음)', 'bg-rose-50 text-rose-600', 'none']
    if (root.st.phase !== 'ready') return ['폴더 연결 필요', 'bg-slate-100 text-slate-500', 'wait']
    if (!(r.key in files)) return ['찾는 중…', 'bg-slate-100 text-slate-400', 'wait']
    if (!files[r.key]) return ['연결한 폴더 밖 / 파일 없음', 'bg-rose-50 text-rose-600', 'none']
    if (r.order.rev && revKey(r.order.rev) !== revKey(r.rec.rev)) return ['⚠ REV 다름 (빼 둠)', 'bg-amber-50 text-amber-700', 'rev']
    return ['✓ 준비', 'bg-emerald-50 text-emerald-700', 'ok']
  }
  const allReady = recs && (root.st.phase !== 'ready' || rows.every((r) => !r.rec || r.key in files))
  useEffect(() => { if (allReady && root.st.phase === 'ready' && pick === null) setPick(new Set(rows.filter((r) => stOf(r)[2] === 'ok').map((r) => r.key))) }, [allReady, files]) // eslint-disable-line react-hooks/exhaustive-deps
  const sel = pick || new Set()
  const chosen = rows.filter((r) => sel.has(r.key) && files[r.key])
  const setHF = (k, patch) => setHf((v) => ({ ...v, [k]: { ...v[k], ...patch } }))

  async function make() {
    if (!chosen.length) return
    const w = window.open('', '_blank')
    setBusy('PDF 만드는 중…')
    try {
      const targets = chosen.map((r) => ({ order: { ...r.order, rev: r.order.rev || r.rec.rev }, ocr: null, dwg: files[r.key] }))
      const { blob } = await buildPdf(targets, { wo: 0, dwg: Math.max(1, rec.dwg), first: 'dwg' }, hf, (i, n) => setBusy(`PDF 만드는 중… ${i + 1} / ${n}`))
      const url = URL.createObjectURL(blob)
      const d = new Date(), p2 = (v) => String(v).padStart(2, '0')
      const name = `도면출력_Edwards_${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}_${p2(d.getHours())}${p2(d.getMinutes())}.pdf`
      if (w) w.location.href = url
      setDone({ url, name, n: chosen.length, opened: !!w })
      toastSuccess(`${chosen.length}건 도면 PDF`)
    } catch (e) { try { w?.close() } catch { /* 닫힘 */ } toastError('출력 실패: ' + e.message) } finally { setBusy('') }
  }
  const copySuggest = async () => { try { await navigator.clipboard.writeText(suggest); toastSuccess('경로를 복사했습니다 — 폴더 고르는 창 주소칸에 붙여넣으세요') } catch { toastError('복사가 막혔습니다') } }
  const sample = orders[0]?.order || {}

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" data-harness-print="ed">
      <div className="bg-white w-full max-w-5xl rounded-2xl overflow-hidden max-h-[92vh] flex flex-col">
        <div className="px-5 py-3 border-b border-slate-100 flex items-center gap-3">
          <b className="text-base text-slate-800">🖨 도면 출력 — Edwards {orders.length}줄</b>
          <span className="px-2 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-amber-700 text-[11px] font-bold">시험 운영 · PDF 만 (공정관리 기록 · QR 없음)</span>
          <button type="button" onClick={onClose} disabled={!!busy} className="ml-auto px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-bold text-slate-500 disabled:opacity-40">닫기 ✕</button>
        </div>
        <div className="p-5 space-y-4 overflow-y-auto text-xs">
          <div className="rounded-lg bg-slate-50 border border-slate-200 px-3 py-2 text-slate-600">
            작업지시서 없이 <b>도면만</b> 뽑습니다. 도면 파일은 「📐 도면 조회」와 같은 자료(NAS 스캔)로 경로를 알아 그 파일만 엽니다 — 폴더를 훑지 않습니다.
            실제 출도는 담당자가 따로 하고 있어 지금은 <b>형식 확인용</b>이고, 공정관리 등록 · QR 은 확인 뒤 켭니다.
          </div>
          <FolderCard f={{ key: 'edroot', t: '📐 Edwards 도면 폴더', hint: '아래 경로(또는 그 위 폴더)를 한 번 연결', path: suggest || '(도면 조회 자료를 읽는 중)' }} fo={root} />
          {suggest && <div className="text-[11px] text-slate-500 -mt-2">이 줄들의 도면이 있는 곳: <span className="font-mono">{suggest}</span> <button type="button" onClick={copySuggest} className="underline">복사</button></div>}
          <div className="rounded-lg border border-slate-200 overflow-hidden">
            <table className="w-full">
              <thead className="bg-slate-50 text-slate-500 text-[11px]">
                <tr className="text-left">
                  <th className="px-3 py-2 w-8"><input type="checkbox" checked={rows.some((r) => files[r.key]) && rows.filter((r) => files[r.key]).every((r) => sel.has(r.key))}
                    onChange={(e) => setPick(e.target.checked ? new Set(rows.filter((r) => files[r.key]).map((r) => r.key)) : new Set())} /></th>
                  <th className="px-3 py-2">도번</th><th className="px-3 py-2">PO · 라인</th><th className="px-3 py-2 text-right">수량</th><th className="px-3 py-2">납기</th>
                  <th className="px-3 py-2">REV (PO · 도면)</th><th className="px-3 py-2">파일</th><th className="px-3 py-2">상태</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const o = r.order, t = stOf(r)
                  return (
                    <tr key={r.key} className="border-t border-slate-100" data-hp-row={o.dwg_no}>
                      <td className="px-3 py-2"><input type="checkbox" disabled={!files[r.key]} checked={sel.has(r.key)} onChange={() => setPick((v) => { const x = new Set(v || []); x.has(r.key) ? x.delete(r.key) : x.add(r.key); return x })} /></td>
                      <td className="px-3 py-2 font-mono font-bold">{o.dwg_no}</td>
                      <td className="px-3 py-2 font-mono">{o.po} · {o.ord_ln || '-'}/{o.del_ln || '-'}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{o.qty}</td>
                      <td className="px-3 py-2 tabular-nums">{String(o.due || '').slice(5)}</td>
                      <td className="px-3 py-2 font-mono">{o.rev || '?'} · {r.rec ? `${r.rec.rev}${r.rec.is_conv ? ' (컨버팅)' : ''}` : '—'}</td>
                      <td className="px-3 py-2 text-slate-500 truncate max-w-[220px]" title={r.rec?.file_path || ''}>{r.rec?.file_name || '—'}</td>
                      <td className="px-3 py-2"><span className={`px-2 py-0.5 rounded-full font-bold whitespace-nowrap ${t[1]}`}>{t[0]}</span></td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <div className="rounded-lg bg-slate-50 border border-slate-200 px-3 py-2.5 space-y-2">
            <div className="flex items-center gap-4">
              <span className="font-bold text-slate-500">부수</span>
              <label className="flex items-center gap-1">도면 <input type="number" min="1" max="9" value={rec.dwg} onChange={(e) => setRec((v) => ({ ...v, dwg: Math.max(1, Math.min(9, +e.target.value || 1)) }))} className="w-12 px-1.5 py-0.5 border rounded text-right" /></label>
              <span className="text-slate-400">도면은 A4 로 맞추고 회전을 바로 세웁니다</span>
            </div>
            <HfRows hf={hf} setHF={setHF} sample={sample} />
          </div>
          {done && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3">
              <b className="text-emerald-700">✅ 도면 {done.n}건 PDF — 공정관리에는 기록하지 않았습니다 (시험 운영)</b>
              <div className="mt-2 flex gap-2">
                <a href={done.url} target="_blank" rel="noreferrer" className="px-3 py-1.5 rounded-lg bg-white border font-bold text-slate-700">📄 PDF 열기{done.opened ? ' (새 창에 열림)' : ''}</a>
                <a href={done.url} download={done.name} className="px-3 py-1.5 rounded-lg bg-white border font-bold text-slate-700">💾 저장</a>
              </div>
            </div>
          )}
        </div>
        <div className="px-5 py-3 border-t border-slate-100 flex items-center gap-3 text-xs">
          <span className="text-slate-500">고른 {chosen.length}건 = 도면 {chosen.length * rec.dwg}부</span>
          <button type="button" onClick={make} disabled={!chosen.length || !!busy} data-hp-make
            className="ml-auto inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#6c5ce7] text-white font-bold disabled:opacity-40">
            {busy ? <><Spin />{busy}</> : `🖨 도면 PDF 만들기 (${chosen.length}건)`}
          </button>
        </div>
      </div>
    </div>
  )
}
