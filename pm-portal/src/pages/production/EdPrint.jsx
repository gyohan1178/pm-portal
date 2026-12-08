// Edwards 생산관리 — A4 가로 출력 (v4.296.0 · 황주현 12/3 요청서 4번 · 제조팀 작업용)
//
//   지금 거른 목록(칩 · 기간 · 발주서 · 검색 · 완료 포함)을 호기 한 줄씩 A4 가로로.
//   칸: 프로젝트 / 호기 · 메인 ASSY · 납기 · 현장작업일 · 가공물 입고 · 하네스 불출 · 전장 불출 · 비고 · 확인(빈칸)
//   인쇄 규칙은 body.printing-edp 일 때만 먹게 좁혀 둔다 (전역 body>* 규칙 금지 — components/WorkOrderPrint.jsx 와 같은 방식).
import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { edHogiKey } from '../../lib/edOrderSync'
import { issueDueOf } from '../../lib/edForecast'
import { siteText, recentDueChange } from '../../lib/edSiteWork'
import { siteOfRow } from '../../lib/edView'
import { edCustOf } from './EdProductionTable'

const truthy = (v) => v === true || (typeof v === 'string' && v.trim() && v !== 'false')
const md = (d) => (d ? `${+String(d).slice(5, 7)}/${+String(d).slice(8, 10)}` : '')

// 거른 목록 → 출력 줄 (호기 × 메인 ASSY = 한 줄, 목록 순서 그대로 · v4.308.6 황주현 12/8 2차 — 예전엔 호기 하나 = 한 줄)
//   dateOf = 화면 납기(edDateOf) · siteMap = 현장작업일 · 파트 = 줄의 메인 ASSY 파트 (mainOf 는 더 안 씀)
export function edPrintRows(list, { dateOf, siteMap, rules }) {
  const m = new Map()
  for (const r of list || []) {
    if (r._month) continue
    const part = String(r.part || '').trim()
    const k = `${edHogiKey(r.pn, r.hogi)}|${part.toUpperCase()}`
    if (!m.has(k)) m.set(k, { key: k, pn: r.pn, hogi: r.hogi, part, rows: [] })
    m.get(k).rows.push(r)
  }
  return [...m.values()].map((g) => {
    const rows = g.rows
    const live = rows.filter((r) => r.status !== '완료')
    const dates = (live.length ? live : rows).map(dateOf).filter(Boolean).sort()
    const stat = (done, due) => {
      const n = rows.filter(done).length
      if (n === rows.length) return { text: `✔ ${n}/${rows.length}`, done: true }
      const ds = rows.filter((r) => !done(r)).map(due).filter(Boolean).sort()
      return { text: `${n}/${rows.length}${ds[0] ? ` · ${md(ds[0])}` : ''}`, done: false }
    }
    const cust = edCustOf(rows[0])
    return {
      key: g.key, pn: g.pn, hogi: g.hogi,
      parts: rows.map((r) => r.part || '미분류'),
      main: g.part || '미분류',
      cust: cust === 'Edwards' ? '' : cust,
      due: dates[0] || null,
      changed: rows.some((r) => recentDueChange(r)),
      allDone: !live.length,
      site: siteText(siteOfRow(siteMap, rows[0])),
      frame: stat((r) => truthy(r.machine_recv), (r) => r.arrival_date || r.fc_frame),
      harn: stat((r) => truthy(r.harness_recv), (r) => issueDueOf(r, rules, 'harn')),
      elec: stat((r) => truthy(r.part_issue), (r) => issueDueOf(r, rules, 'elec')),
      memo: [...new Set(rows.map((r) => String(r.memo || '').trim()).filter(Boolean))].join(' / '),
    }
  })
}

export function EdPrintStyle() {
  return (
    <style>{`
      .edp-print-area { display: none; }
      @media print {
        body.printing-edp > *:not(.edp-print-area) { display: none !important; }
        body.printing-edp .edp-print-area { display: block; background: #fff; }
        @page { size: A4 landscape; margin: 8mm; }
      }
    `}</style>
  )
}

// 출력할 줄을 받아 인쇄 창을 열고, 닫히면 onDone
export function EdPrinter({ rows, title, cond, onDone }) {
  const doneRef = useRef(onDone)
  doneRef.current = onDone
  useEffect(() => {
    document.body.classList.add('printing-edp')
    const finish = () => { document.body.classList.remove('printing-edp'); window.removeEventListener('afterprint', finish); doneRef.current?.() }
    window.addEventListener('afterprint', finish)
    const t = setTimeout(() => window.print(), 80)
    return () => { clearTimeout(t); window.removeEventListener('afterprint', finish); document.body.classList.remove('printing-edp') }
  }, [])
  return (
    <>
      <EdPrintStyle />
      {createPortal(<div className="edp-print-area"><EdSheet rows={rows} title={title} cond={cond} /></div>, document.body)}
    </>
  )
}

// 출력 내용 (화면 미리보기 · 시험에도 씀)
export function EdSheet({ rows, title = 'Edwards 생산 일정 (현장용)', cond = '' }) {
  const now = new Date()
  const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`
  const cell = { border: '1px solid #64748B', padding: '1.2mm 1.6mm', fontSize: '9pt', lineHeight: 1.25, verticalAlign: 'middle' }
  const head = { ...cell, background: '#E2E8F0', fontWeight: 700, fontSize: '8.5pt', textAlign: 'center' }
  const ctr = { ...cell, textAlign: 'center', whiteSpace: 'nowrap' }
  return (
    <div className="edp-sheet" data-edp-sheet style={{ width: '281mm', boxSizing: 'border-box', background: '#fff', color: '#0F172A', fontFamily: "'Pretendard Variable', Pretendard, 'Malgun Gothic', sans-serif" }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: '4mm', marginBottom: '2.5mm' }}>
        <span style={{ fontSize: '15pt', fontWeight: 800 }}>{title}</span>
        <span style={{ fontSize: '9pt', color: '#334155' }}>{cond || '조건 없음 (전체)'}</span>
        <span style={{ marginLeft: 'auto', fontSize: '8.5pt', color: '#475569' }}>호기 {rows.length} · 출력 {stamp} · 진선테크</span>
      </div>
      <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed' }}>
        <colgroup>
          <col style={{ width: '21%' }} /><col style={{ width: '12%' }} /><col style={{ width: '7.5%' }} /><col style={{ width: '9%' }} />
          <col style={{ width: '8%' }} /><col style={{ width: '8%' }} /><col style={{ width: '8%' }} /><col style={{ width: '17.5%' }} /><col style={{ width: '9%' }} />
        </colgroup>
        <thead style={{ display: 'table-header-group' }}>
          <tr>
            <th style={head}>프로젝트 / 호기</th><th style={head}>메인 ASSY</th><th style={head}>납기</th><th style={head}>현장작업일</th>
            <th style={head}>가공물 입고</th><th style={head}>하네스 불출</th><th style={head}>전장 불출</th><th style={head}>비고</th><th style={head}>확인</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((g) => (
            <tr key={g.key} style={{ breakInside: 'avoid', pageBreakInside: 'avoid', color: g.allDone ? '#64748B' : undefined }}>
              <td style={cell}>
                <b>{g.pn}</b> <b style={{ color: '#1D4ED8' }}>{g.hogi || '-'}</b>
                {(g.cust || g.allDone) && <div style={{ fontSize: '7.5pt', color: '#475569' }}>{[g.cust, g.allDone ? '완료' : ''].filter(Boolean).join(' · ')}</div>}
              </td>
              <td style={{ ...cell, fontWeight: 700 }}>{g.main || '—'}</td>
              <td style={ctr}>{g.due ? md(g.due) : '—'}{g.changed && <div style={{ fontSize: '7pt', fontWeight: 700, color: '#B45309' }}>변경됨</div>}</td>
              <td style={ctr}>{g.site || ''}</td>
              {[g.frame, g.harn, g.elec].map((x, i) => <td key={i} style={{ ...ctr, fontWeight: x.done ? 700 : 400 }}>{x.text}</td>)}
              <td style={{ ...cell, fontSize: '8pt', wordBreak: 'break-all' }}>{g.memo}</td>
              <td style={cell} />
            </tr>
          ))}
          {!rows.length && <tr><td colSpan={9} style={{ ...cell, textAlign: 'center', color: '#64748B', padding: '6mm' }}>이 조건의 호기가 없습니다</td></tr>}
        </tbody>
      </table>
      <div style={{ marginTop: '2mm', fontSize: '7.5pt', color: '#475569' }}>
        납기 = 수주대장 PO 납기 (수정 발주서를 따라감 · 「변경됨」 = 3일 안에 바뀜) · 가공물 · 불출 = 끝난 파트 / 전체 파트 · 남은 것의 가장 빠른 예정일 · 현장작업일 = 영업 입력
      </div>
    </div>
  )
}
