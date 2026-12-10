// 🤖 AI 연결 사용법 (v4.312.0 · 12/10 교한 요청 · v4.315.0 가공물 입고일 제안 추가) — AI 제안함에 처음 들어오면 한 번 뜨고, 「📖 사용법」으로 다시 본다
//   본 기록은 이 브라우저에만 (사람마다 · 기기마다 한 번) · 창 밖을 눌러도 닫히지 않음 (닫기 단추 · Esc)
//   질문 예시는 눌러서 복사 — Claude · ChatGPT 에 그대로 붙여넣기
//   AI 도구를 바꾸면(supabase/functions/portal-mcp) 여기 예시도 같이 고친다
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { toastError, toastSuccess } from '../lib/toast'

const SEEN = 'pm_ai_guide_seen_v1'
export const aiGuideSeen = () => { try { return localStorage.getItem(SEEN) === '1' } catch { return true } }
const markSeen = () => { try { localStorage.setItem(SEEN, '1') } catch { /* 저장 안 돼도 창은 닫힌다 */ } }

const ASK = [
  ['📦 품목 · 재고', ['LCAN1-14 재고랑 위치, 걸린 발주 알려 줘', 'AX-5101996 대체품 있어?']],
  ['🛒 구매발주', ['납기 지난 구매발주 업체별로 정리해 줘', 'TME 발주 중에 이번 주 들어올 것만']],
  ['📨 수주대장', ['ED 수주 중에 아직 회신 안 한 줄 보여 줘', 'PO 6001371969 상태랑 연결된 자재요청은?']],
  ['🧩 BOM', ['AX-1219580 어느 ASSY 에 들어가?', 'AX 110153030 3대 만들면 모자란 자재만 보여 줘', '110153030 지금 REV 뭐고 이전 판 있어?']],
  ['💲 견적 · 제안', ['LCAN1-14 견적 이력, 지금 매입가랑 비교해서', '어제 넣은 AI 제안 승인됐어?', 'AX110116240 #49~#52 가공물 입고일 2/9 로 제안 넣어 줘']],
  ['📋 자재요청 · 할 일', ['진행 중 자재요청 중에 발주 안 걸린 것만', '이번 주 내 할 일이랑 일정']],
]

export default function AiGuide({ onClose }) {
  const closeRef = useRef(null)
  const close = () => { markSeen(); onClose() }
  useEffect(() => {
    const t = setTimeout(() => closeRef.current?.focus(), 30)
    const onKey = (e) => { if (e.key === 'Escape') close() }
    window.addEventListener('keydown', onKey)
    return () => { clearTimeout(t); window.removeEventListener('keydown', onKey) }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const copy = async (s) => {
    try { await navigator.clipboard.writeText(s); toastSuccess('복사했습니다 — AI 창에 붙여넣으세요') } catch { toastError('복사하지 못했습니다 — 직접 선택해 복사하세요') }
  }
  const H = ({ n, children }) => (
    <h3 className="flex items-center gap-2 text-[13.5px] font-extrabold text-slate-900">
      <span className="flex-none w-5 h-5 rounded-full bg-[#6c5ce7] text-white text-[11px] font-bold flex items-center justify-center">{n}</span>{children}
    </h3>
  )
  return createPortal(
    <div className="fixed inset-0 z-[80] flex items-start sm:items-center justify-center bg-black/30 p-0 sm:p-4" data-ai-guide>
      <div role="dialog" aria-modal="true" aria-label="AI 연결 사용법" className="bg-white w-full sm:max-w-[640px] h-full sm:h-auto sm:max-h-[88vh] sm:rounded-2xl shadow-xl flex flex-col">
        <div className="flex items-start gap-3 px-5 py-4 border-b border-slate-100">
          <span className="text-2xl leading-none mt-0.5">🤖</span>
          <div className="min-w-0">
            <p className="text-[11px] text-slate-400">AI 제안함</p>
            <h2 className="text-base font-extrabold text-slate-900">AI 연결 3분 사용법</h2>
            <p className="text-[12.5px] text-slate-500 break-keep">Claude · ChatGPT 에게 포털을 말로 물어봐요. AI 는 <b className="text-slate-700">보기만</b> 하고, 바꾸는 건 <b className="text-slate-700">제안만</b> — 반영은 언제나 사람이 여기서 승인해요.</p>
          </div>
          <button type="button" onClick={close} className="ml-auto text-slate-400 hover:text-slate-600 text-xl leading-none" aria-label="닫기">×</button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5 text-[12.5px] text-slate-600">
          <section className="space-y-1.5" data-ai-guide-sec="connect">
            <H n={1}>처음 한 번만 — 연결하기</H>
            <ol className="list-decimal pl-5 space-y-1 break-keep">
              <li>오른쪽 위 <b className="text-slate-700">⚙ 설정 → 🔌 AI 연결</b> 에서 <b className="text-slate-700">주소</b>와 <b className="text-slate-700">앱 ID</b> 를 복사해요.</li>
              <li><b className="text-slate-700">Claude</b>: 설정 → 커넥터 → 사용자 지정 커넥터 추가 → 이름 「JS 포털」 · 주소 → 고급 설정 → OAuth Client ID 에 Claude 앱 ID (비밀번호 칸은 비움)</li>
              <li><b className="text-slate-700">ChatGPT</b>: 설정 → 앱과 커넥터 → 고급(개발자 모드) → 만들기 → 주소 · 인증 OAuth · Client ID 에 ChatGPT 앱 ID</li>
              <li>포털 창이 뜨면 <b className="text-slate-700">「연결 허용」</b> — 끝! 끊을 때도 같은 🔌 AI 연결에서.</li>
            </ol>
          </section>

          <section className="space-y-2" data-ai-guide-sec="ask">
            <H n={2}>이렇게 물어보세요 <span className="text-[11.5px] font-normal text-slate-400">— 눌러서 복사</span></H>
            <div className="grid sm:grid-cols-2 gap-2">
              {ASK.map(([t, qs]) => (
                <div key={t} className="rounded-xl border border-slate-200 px-3 py-2">
                  <p className="text-[12px] font-bold text-slate-700 mb-1">{t}</p>
                  <div className="flex flex-col gap-1">
                    {qs.map((q) => (
                      <button key={q} type="button" onClick={() => copy(q)} data-ai-guide-q
                        className="text-left text-[12px] text-slate-600 rounded-lg bg-slate-50 hover:bg-[#eeebfd] hover:text-[#6c5ce7] px-2 py-1 break-keep">「{q}」</button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
            <p className="rounded-lg bg-[#eeebfd] text-[#5b4bd5] px-3 py-2 break-keep">💡 메일 · 엑셀 내용을 붙여넣고 「이거랑 포털 발주 비교해 줘」처럼 섞어 물으면 제일 쓸모 있어요.</p>
          </section>

          <section className="space-y-1.5" data-ai-guide-sec="propose">
            <H n={3}>제안 쓰는 법 (구매자재팀)</H>
            <ul className="space-y-1 break-keep">
              <li>📅 <b className="text-slate-700">납기 회신</b>: 「(회신 메일 붙여넣고) 이 납기로 발주 받을 날 바꾸는 제안 넣어 줘」</li>
              <li>💲 <b className="text-slate-700">견적 단가</b>: 「(견적서 붙여넣고) 이 단가로 견적 제안 넣어 줘. 매입가는 바꾸지 마」</li>
              <li>🏭 <b className="text-slate-700">가공물 입고일</b>: 「AX110116240 #47 · #48 은 1/11, #49~#52 는 2/9 로 가공물 입고일 제안 넣어 줘. 메모에 『동신 분할』」 — 생산관리 입고예정일 · 비고만 바뀌어요 (생산 납기는 안 건드림)</li>
            </ul>
            <ol className="grid sm:grid-cols-3 gap-2 pt-1">
              {[['AI 가 목록을 먼저 보여 주고 「넣을까요?」', '맞는지 보고 「응」'], ['이 화면에 「대기」로 들어와요', '아직 아무것도 안 바뀜'], ['내용 확인 → 승인', '그때 반영 · 아니면 거절']].map(([a, b], i) => (
                <li key={a} className="rounded-xl bg-slate-50 border border-slate-100 px-3 py-2">
                  <p className="text-[11px] font-bold text-[#6c5ce7]">{i + 1}단계</p>
                  <p className="text-[12px] font-bold text-slate-700 break-keep">{a}</p>
                  <p className="text-[11.5px] text-slate-400 break-keep">{b}</p>
                </li>
              ))}
            </ol>
            <p className="text-[11.5px] text-slate-400 break-keep">넣은 사람 · 담당자 · 팀장만 승인해요 · 7일 지나면 저절로 만료 · 발주가 여러 건 걸려 헷갈리면 AI 가 넣지 않고 후보를 보여 줘요 (발주번호 · 발주일을 더 알려 주세요)</p>
          </section>

          <section className="space-y-1.5" data-ai-guide-sec="rules">
            <H n={4}>알아 두면 좋은 것</H>
            <ul className="space-y-1 break-keep">
              <li>🚫 <b className="text-slate-700">안 되는 것</b>: 포털 직접 고치기 · 지우기, 이카운트 전송 · 메일 보내기, 제안 승인 · 거절 — 모두 포털 화면에서</li>
              <li>🔒 <b className="text-slate-700">권한은 포털과 같아요</b> — 포털에서 못 보는 건 AI 도 못 봐요. 누가 무엇을 물었는지 기록이 남아요</li>
              <li>⏱ 1분 30번 · 하루 1,500번까지 — 넘으면 잠깐 쉬었다가</li>
              <li>🧩 BOM 정전개의 「재고 부족」은 전체 재고 기준 (다른 ASSY · 자재요청 몫은 안 뺌) · 하네스는 자작이라 부족 셈에서 빠져요</li>
              <li>✅ AI 답이 이상하면 <b className="text-slate-700">포털 화면이 정답</b>이에요 — 숫자는 포털에서 한 번 더</li>
            </ul>
          </section>
        </div>

        <div className="flex items-center gap-2 px-5 py-3 border-t border-slate-100">
          <p className="text-[11.5px] text-slate-400 break-keep">이 안내는 위 「📖 사용법」으로 언제든 다시 볼 수 있어요</p>
          <button ref={closeRef} type="button" onClick={close} data-ai-guide-close
            className="ml-auto h-9 px-4 rounded-lg bg-[#6c5ce7] text-white text-[13px] font-bold hover:brightness-95 flex-none">확인</button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
