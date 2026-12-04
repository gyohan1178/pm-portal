// 「🎨 품목군으로 묶기」 머리줄 — 이름 · n줄 · 가장 빠른 날짜 (v4.300.0 · 모든 고객사 공통)
import { kst } from '../../lib/utils'

const dayMs = 86400000
function dleft(d) {
  if (!d) return null
  const x = new Date(String(d).slice(0, 10) + 'T00:00:00')
  if (isNaN(x)) return null
  const t = new Date(); t.setHours(0, 0, 0, 0)
  return Math.round((x - t) / dayMs)
}

export default function KindHeadRow({ g, cols, color, dateLabel = '납기' }) {
  const n = dleft(g.first)
  return (
    <tr data-kind-head={g._grp} className="border-b border-slate-200 bg-slate-50/70">
      <td colSpan={cols} className="px-3 py-2 text-left" style={{ boxShadow: `inset 3px 0 0 ${color.bar}` }}>
        <span className={`px-2 py-0.5 rounded-md text-[12px] font-extrabold ${color.chip}`}>{g._grp}</span>
        {g.name && <span className="ml-2 text-[11px] text-slate-500">{g.name}</span>}
        <b className="ml-2 text-[12px] text-slate-800">{g.n}줄</b>
        {g.first && (
          <span className="ml-2 text-[11px] text-slate-500">가장 빠른 {dateLabel} {kst(g.first).slice(5, 10)}
            {n != null && <b className={`ml-1 ${n < 0 ? 'text-red-600' : n <= 7 ? 'text-orange-600' : 'text-slate-600'}`}>{n === 0 ? 'D-Day' : n < 0 ? `D+${-n}` : `D-${n}`}</b>}
          </span>
        )}
      </td>
    </tr>
  )
}

// 보기 고르기 — 평소(일정순) / 품목군으로 묶기
export function KindToggle({ on, setOn, size = 0, offLabel = '📅 일정순' }) {
  return (
    <span className="inline-flex bg-slate-100 rounded-lg p-0.5" data-kind-toggle title={`같은 품목군(Edwards = 파트 · 그 밖 = 품번)끼리 묶어 봅니다${size ? ` — 지금 ${size}개` : ''}`}>
      {[[false, offLabel], [true, '🎨 품목군으로 묶기']].map(([v, l]) => (
        <button key={l} type="button" onClick={() => setOn(v)} data-kind-view={v ? '1' : '0'}
          className={`px-2.5 py-1 text-[11px] font-semibold rounded-md ${on === v ? 'bg-slate-800 text-white' : 'text-slate-500'}`}>{l}</button>
      ))}
    </span>
  )
}
