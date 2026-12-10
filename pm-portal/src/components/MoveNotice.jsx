import { useState, useEffect } from 'react'

// 서버 이전 사전 공지 (v4.308.2) — 2026-12-10(목) 12:00 ~ 14:00 포털 멈춤
//   · 위쪽 띠: 끝날 때까지 늘 보임 (12:00 부터는 「지금 이전 중」)
//   · 팝업: 하루 한 번 — 「확인」을 누르면 그날(한국 시간)은 다시 안 뜸. 창 밖을 눌러도 닫히지 않는다
//   · /scan(현장 QR 스캔 화면)은 Layout 밖이라 App.jsx 에서 따로 붙인다
//   · 14:00 이 지나면 띠 · 팝업 모두 저절로 사라진다 (1분마다 시계를 본다) — 다음 배포 때 이 파일을 지워도 된다
const START = Date.parse('2026-12-10T12:00:00+09:00')
const END = Date.parse('2026-12-10T13:40:00+09:00')   // 이전이 일찍 끝나 13:40 에 끔 (v4.312.5 교한 요청)
const SEEN_KEY = 'pm.notice.move1210'
const kstDay = (t) => new Date(t + 9 * 3600000).toISOString().slice(0, 10)
const dLeft = (t) => Math.round((Date.parse('2026-12-10T00:00:00Z') - Date.parse(kstDay(t) + 'T00:00:00Z')) / 86400000)

export default function MoveNotice() {
  const [now, setNow] = useState(() => Date.now())
  const [open, setOpen] = useState(() => {
    try { return localStorage.getItem(SEEN_KEY) !== kstDay(Date.now()) } catch { return true }
  })
  // 1분마다 — 시계를 다시 보고, 날이 바뀌었으면(창을 켜 둔 채 자정을 넘김) 그날 몫 팝업을 다시 띄운다
  useEffect(() => {
    const id = setInterval(() => {
      const t = Date.now(); setNow(t)
      try { if (t < END && localStorage.getItem(SEEN_KEY) !== kstDay(t)) setOpen(true) } catch { /* 못 읽으면 그대로 */ }
    }, 60 * 1000)
    return () => clearInterval(id)
  }, [])
  if (now >= END) return null
  const during = now >= START
  const d = dLeft(now)
  const close = () => { try { localStorage.setItem(SEEN_KEY, kstDay(Date.now())) } catch { /* 저장 못 하면 다음에 또 뜬다 */ } setOpen(false) }

  return (
    <>
      <div data-move-bar className={`no-print flex items-center gap-2 px-4 py-2 text-[12px] font-bold border-b ${during ? 'bg-rose-50 border-rose-200 text-rose-700' : 'bg-amber-50 border-amber-200 text-amber-800'}`}>
        <span>🛠</span>
        {during
          ? <span className="min-w-0"><b>지금 서버 이전 업데이트 중</b> — 14:00 까지 입력 · 저장하지 마세요<span className="hidden sm:inline"> (넣은 것이 사라질 수 있습니다)</span></span>
          : <span className="min-w-0"><b className="text-amber-600">12/10(목) 12:00 ~ 14:00</b><span className="hidden sm:inline"> 서버 이전 업데이트로 포털을 쓸 수 없습니다 — 그 전에 저장해 주세요</span><span className="sm:hidden"> 포털 멈춤</span></span>}
        <button type="button" onClick={() => setOpen(true)} className="ml-auto underline flex-shrink-0">자세히</button>
      </div>

      {open && (
        <div data-move-notice className="no-print fixed inset-0 z-[70] bg-black/45 flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white w-full max-w-[560px] rounded-2xl shadow-xl overflow-hidden max-h-[92vh] overflow-y-auto">
            <div className="relative px-5 sm:px-6 pt-5 pb-3">
              <p className="text-[11px] font-bold text-slate-400">JS 포털 · 서버 이전 안내</p>
              <h2 className="pr-10 text-[19px] sm:text-xl font-extrabold text-slate-900 mt-0.5 leading-snug">🛠 12월 10일 낮 12시 ~ 2시 포털이 멈춥니다</h2>
              <p className="text-[13px] text-slate-400 mt-1">사용자와 사용량이 늘어 서버를 옮기는 업데이트를 합니다.</p>
              <button type="button" onClick={close} title="닫기" className="absolute right-4 top-4 w-8 h-8 rounded-lg border border-slate-200 text-slate-400 hover:text-slate-600">✕</button>
            </div>
            <div className="mx-5 sm:mx-6 rounded-xl bg-rose-50 border border-rose-200 px-4 py-3 flex flex-wrap items-center gap-2 sm:gap-4">
              <div className="min-w-0">
                <p className="text-[12px] font-extrabold text-rose-500">쓸 수 없는 시간</p>
                <p className="text-[21px] sm:text-2xl font-extrabold text-slate-900 tracking-tight">12/10(목) 12:00 ~ 14:00</p>
                <p className="text-[12px] text-slate-500">끝나는 대로 이 띠가 사라집니다</p>
              </div>
              <div className="sm:ml-auto rounded-lg bg-white border border-rose-200 px-3 py-1 text-center">
                <b className="text-lg sm:text-xl text-rose-500">{during ? '진행 중' : d > 0 ? `D-${d}` : '오늘'}</b>
              </div>
            </div>
            <ul className="px-5 sm:px-6 pt-2">
              {[
                ['💾', 'bg-amber-50', '11:50 까지 저장해 주세요', '12:00 ~ 14:00 사이에 입력 · 저장한 것은 사라질 수 있습니다. 발주 · 입고 · 불출 · 요청은 그 전이나 뒤에.'],
                ['📵', 'bg-rose-50', '현장 QR 스캔 · 휴대폰도 같이 멈춥니다', '그 시간에는 종이에 적어 두었다가 14:00 뒤에 넣어 주세요.'],
                ['🔑', 'bg-sky-50', '14:00 뒤 처음 들어올 때', '로그인이 풀려 있으면 다시 로그인합니다. 카카오 연결이 안 된 분은 이때 카카오 연결과 부서 · 이름 확인을 한 번 합니다.'],
              ].map(([e, bg, t, p]) => (
                <li key={t} className="flex gap-2.5 py-2.5 border-b border-slate-100 last:border-0">
                  <span className={`w-8 h-8 rounded-lg ${bg} flex items-center justify-center flex-shrink-0`}>{e}</span>
                  <div><b className="text-[14px] text-slate-800">{t}</b><p className="text-[12.5px] text-slate-500 mt-0.5 leading-relaxed">{p}</p></div>
                </li>
              ))}
            </ul>
            <div className="px-5 sm:px-6 pt-2 pb-5 flex flex-col-reverse sm:flex-row sm:items-center gap-2 sm:gap-3">
              <span className="flex-1 text-[11.5px] text-slate-400 text-center sm:text-left">「확인」을 누르면 오늘은 다시 뜨지 않습니다 (위쪽 띠는 계속 보입니다) · 문의: 구매자재팀 김교한</span>
              <button type="button" data-move-ok onClick={close} className="h-12 sm:h-10 px-5 rounded-xl sm:rounded-lg bg-[#6c5ce7] text-white font-bold text-base sm:text-sm whitespace-nowrap">확인</button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
