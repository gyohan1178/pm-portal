import { useState, useEffect } from 'react'
import LineIcon from './layout/LineIcon'

// 서버 이전 뒤 메뉴 바뀐 것 안내 (v4.312.4 교한 요청) — 12/10 14:00 부터 12/31 까지, 이 브라우저에서 한 번
//   「확인」을 누르면 다시 안 뜬다. 창 밖을 눌러도 닫히지 않는다 (한 번은 읽게)
//   현장 전용 계정은 예전 메뉴 그대로라 안 띄운다 (Layout 에서 거름)
const FROM = Date.parse('2026-12-10T13:40:00+09:00')   // 이전 끝 — 13:40 부터 (v4.312.5)
const UNTIL = Date.parse('2027-01-01T00:00:00+09:00')
const SEEN_KEY = 'pm.notice.menu1210'

const ITEMS = [
  ['⚡', 'bg-emerald-50', '포털이 빨라졌습니다', '서버를 한국(서울)으로 옮겼습니다. 화면 열기 · 저장이 예전보다 빠릅니다. 이전 전에 열어 둔 창은 닫고 다시 열어 주세요.'],
  ['🧭', 'bg-indigo-50', '맨 왼쪽 「분류 줄」에서 고르세요', '홈 · 내 메뉴 · 자재 · 구매 · 영업 · 현장 · 품질 · 분석 · 기초 중 하나를 누르면 옆에 그 분류 메뉴만 나옵니다. 아이콘과 글씨를 크게 바꿨습니다.'],
  ['⭐', 'bg-amber-50', '자주 쓰는 것은 「내 메뉴」로', '아래 「⚙ 메뉴 정리」를 누르고 ★ 를 누르면 「내 메뉴」에 모입니다. 예전 모양이 편하면 맨 아래 「예전 메뉴로」.'],
  ['🔗', 'bg-sky-50', '이카운트 · 웹메일 바로가기', '분류 줄 맨 아래에서 새 탭으로 열립니다. 이카운트는 로그인 화면의 「저장 [Code, ID]」를 한 번 켜 두면 다음부터 회사코드가 채워집니다.'],
  ['🔑', 'bg-rose-50', '카카오 로그인 연결', '처음 들어올 때 카카오 연결과 부서 · 이름 확인을 한 번 합니다. 다음부터는 「카카오로 로그인」 한 번이면 됩니다.'],
]

export default function MenuNotice() {
  const [open, setOpen] = useState(false)
  // 처음 열 때 + 1분마다 — 띄울 시간이 되면 열어 둔 창에도 새로 고침 없이 뜬다 (v4.312.5)
  useEffect(() => {
    const check = () => {
      const t = Date.now()
      if (t < FROM || t >= UNTIL) return
      try { if (localStorage.getItem(SEEN_KEY)) return } catch { /* 못 읽으면 띄운다 */ }
      setOpen(true)
    }
    check()
    const id = setInterval(check, 60 * 1000)
    return () => clearInterval(id)
  }, [])
  if (!open) return null
  const close = () => { try { localStorage.setItem(SEEN_KEY, new Date().toISOString()) } catch { /* 저장 못 하면 다음에 또 뜬다 */ } setOpen(false) }

  return (
    <div data-menu-notice className="no-print fixed inset-0 z-[70] bg-black/45 flex items-center justify-center p-3 sm:p-4">
      <div className="bg-white w-full max-w-[560px] rounded-2xl shadow-xl overflow-hidden max-h-[92vh] overflow-y-auto">
        <div className="relative px-5 sm:px-6 pt-5 pb-3">
          <p className="text-[11px] font-bold text-slate-400">JS 포털 · 업데이트 안내</p>
          <h2 className="pr-10 text-[19px] sm:text-xl font-extrabold text-slate-900 mt-0.5 leading-snug">서버 이전이 끝났고, 메뉴가 바뀌었습니다</h2>
          <p className="text-[13px] text-slate-400 mt-1">12월 10일 업데이트 — 바뀐 것만 짧게 모았습니다.</p>
          <button type="button" onClick={close} title="닫기" className="absolute right-4 top-4 w-8 h-8 rounded-lg border border-slate-200 text-slate-400 hover:text-slate-600">✕</button>
        </div>
        <ul className="px-5 sm:px-6">
          {ITEMS.map(([e, bg, t, p]) => (
            <li key={t} className="flex gap-2.5 py-2.5 border-b border-slate-100 last:border-0">
              <span className={`w-8 h-8 rounded-lg ${bg} flex items-center justify-center flex-shrink-0 text-slate-700`}><LineIcon e={e} size={17} /></span>
              <div><b className="text-[14px] text-slate-800">{t}</b><p className="text-[12.5px] text-slate-500 mt-0.5 leading-relaxed">{p}</p></div>
            </li>
          ))}
        </ul>
        <div className="mx-5 sm:mx-6 mt-1 rounded-xl bg-slate-50 border border-slate-200 px-4 py-3 text-[12.5px] text-slate-600 leading-relaxed">
          쓰시다가 <b className="text-slate-800">불편한 점 · 고쳤으면 하는 것</b>은 <b className="text-slate-800">구매자재팀 김교한</b>에게 개별로 연락 주세요.
        </div>
        <div className="px-5 sm:px-6 pt-3 pb-5 flex flex-col-reverse sm:flex-row sm:items-center gap-2 sm:gap-3">
          <span className="flex-1 text-[11.5px] text-slate-400 text-center sm:text-left">「확인」을 누르면 이 창은 다시 뜨지 않습니다 · 다시 보기: 맨 아래 버전 번호 → 업데이트 이력</span>
          <button type="button" data-menu-notice-ok onClick={close} className="h-12 sm:h-10 px-5 rounded-xl sm:rounded-lg bg-[#6c5ce7] text-white font-bold text-base sm:text-sm whitespace-nowrap">확인</button>
        </div>
      </div>
    </div>
  )
}
