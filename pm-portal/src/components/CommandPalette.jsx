import { useState, useEffect, useMemo } from 'react'
import { useNavigate } from 'react-router-dom'
import { CUSTOMERS } from '../lib/customers'
import { useQuery } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'
import { ilikeAny } from '../lib/pgFilter'
import { useMe, isFieldOnly, canAccessPath } from '../hooks/useProfile'
import Hl from './ux/Hl'

// 품번 · 품명으로 품목 찾기 (v4.193.0) — 메뉴만 찾던 창에서 품목도. 고르면 통합 검색 결과로 간다
export async function findItems(q) {
  const { data, error } = await supabase.from('items').select('id,std_code,name,manufacturer_code')
    .or(ilikeAny(['std_code', 'name', 'manufacturer_code'], q)).order('std_code').limit(7)
  if (error) return []
  return data || []
}

// Ctrl+D (또는 Ctrl+K) 빠른 실행창 — 어디서든 열어서 검색 후 이동. 분산된 메뉴 동선을 하나로.
// D 를 기본으로 둔 이유: 마우스를 쥔 채 왼손만으로 누를 수 있다.
function buildCommands() {
  const cmds = []
  const push = (group, label, to, keywords = '') => cmds.push({ group, label, to, keywords })

  // 일일 업무
  push('구매', '입고', '/inbound', 'inbound ipgo')
  push('자재', 'ASSY 출고', '/outbound', 'outbound chulgo assy')
  push('자재', '다품목 출고', '/issue', 'issue bulchul dapummok 출고 작업 불출')
  push('자재', '출고 현황', '/outbound-history', 'outbound history chulgo hyeonhwang 이력')
  push('자재', '재고현황', '/inventory', 'inventory jaego stock')
  push('자재', '통합 검색', '/search', 'search tonghap')
  push('현장', '자재 요청', '/material-request', 'material request jajae yocheong')
  push('현장', '자료 요청 (도면 · BOM → 영업)', '/doc-request', 'doc request jaryo yocheong drawing bom')
  push('전체', '할 일', '/todo', 'todo hal il')
  push('전체', '업무 흐름', '/flow', 'flow eommu heureum 부서')
  push('전체', '파일 올리기', '/upload', 'upload file olligi 업로드')
  push('현장', '현장 검색', '/field-search', 'field search hyeonjang')
  push('자재', '창고 배치도', '/rack-layout', 'rack layout changgo baechido')
  push('자재', '보류 리뷰', '/cycle-holds', 'cycle hold review boryu')
  push('자재', '불량접수현황', '/defects', 'defect exchange bullyang gyohwan 불량 파손 교환 A/S')
  // 소요·부족
  push('구매', '소요예측 (포캐스트)', '/forecast-shortage', 'forecast shortage soyo 포캐스트')
  push('구매', '결품 현황', '/missing', 'missing gyeolpum')
  // 고객사별
  CUSTOMERS.forEach(c => {
    push(c.name, `${c.name} · 구매발주`, `/customer/${c.id}/purchase`, `purchase balju ${c.id}`)
    push(c.name, `${c.name} · 소요량 조회`, `/customer/${c.id}/reqbom`, `reqbom soyoryang ${c.id}`)
    push(c.name, `${c.name} · 부족자재 (PO 확정)`, `/customer/${c.id}/short`, `shortage bujok po ${c.id}`)
    push(c.name, `${c.name} · 고객사 PO`, `/customer/${c.id}/cpo`, `cpo ${c.id}`)
    push(c.name, `${c.name} · BOM`, `/customer/${c.id}/bom`, `bom ${c.id}`)
    push(c.name, `${c.name} · 포캐스트`, `/customer/${c.id}/forecast`, `forecast ${c.id}`)
  })
  // 기초자료
  push('기초자료', '기준코드 DB', '/master/items', 'items gijun')
  push('기초자료', '협력사', '/master/vendors', 'vendors hyeopryeoksa')
  push('기타', '단가변동이력', '/master/price', 'price danga')
  push('구매', '시세 보기 (디지키 · 마우저 …)', '/price-lookup', 'price sise digikey mouser element14 onlinecomponents')
  push('구매', '품목 단가 등록', '/quote', 'quote gyeonjeok danga 견적입력')
  push('영업', '매출견적', '/sales-quote', 'sales quote maechul gyeonjeok')
  push('영업', '수주대장', '/orders', 'orders suju po balju')
  push('기타', '기준코드 매핑', '/master/codemap', 'codemap maeping 품목관계')
  // 주간 / 분석
  push('분석', '주간업무보고', '/weekly', 'weekly jugan')
  push('분석', '경영 대시보드', '/sales', 'sales maechul 매출 매입 종합 경영')
  push('분석', '매입 대시보드', '/purchase-dashboard', 'purchase dashboard maeip 매입 현황')
  push('분석', 'What-if 시뮬레이터', '/what-if', 'whatif')
  push('분석', '원가분석', '/cost', 'cost wonga bunseok')
  push('분석', '원가절감 실적', '/cost-saving', 'cost saving jeolgam')
  push('분석', '자재요청 업무량', '/request-load', 'request load eommuryang')
  push('분석', '납품 일정 변경', '/schedule-changes', 'schedule changes napgi ilJeong')
  push('분석', '인사이트 (관리자)', '/insights', 'insights')
  // 생산
  push('현장', '공정 현황판', '/production', 'production saengsan gongjeong qr scan')
  push('현장', '공정 현황판 (TV)', '/board', 'board jeongwangpan display tv gongjeong')
  push('현장', '생산 관리', '/production/AX', 'production gwanri pdbox')
  push('현장', '도면 조회', '/drawings', 'drawing domyeon')
  push('자재', '하네스 출도 · 불출', '/production/harness-release', 'harness chuldo bulchul')
  push('현장', '생산관리 대상', '/production/targets', 'production targets daesang 품번 그룹')
  // 품질
  push('품질', '초도품 진행관리', '/quality/fa-progress', 'fa first article chodopum')
  push('품질', '초도품 자재 매칭', '/quality/fai', 'fai matching')
  push('품질', '설계변경(CN) 이력', '/quality/cn', 'cn ecn seolgye byeongyeong')
  push('품질', '고객사 불만 접수', '/quality/complaints', 'rma claim complaint bulman gogaek banpum')
  push('현장', '작업 기준', '/work-std', 'jakeop gijun spec label marking ul summary')
  push('품질', '기술 문서', '/quality/tech-docs', 'spec seupek beonyeok ul 508a gisul munseo 8600780 kyoyuk')
  push('품질', '도면 배포이력', '/quality/drawing-dist', 'drawing dist baepo')
  push('품질', '로트 관리', '/quality/lot', 'lot')
  // 전체
  push('전체', '관제탑', '/control-tower', 'dashboard home control tower gwanjetop')
  push('전체', '도움말 · 업무 안내', '/help', 'help doummal 안내 신규')
  return cmds
}

export const COMMANDS = buildCommands()
// 내 권한 안의 메뉴만 (빠른 찾기 창 · 메뉴 위 찾기 칸이 같이 씀)
export function allowedCommands(me) {
  if (!me) return []
  return COMMANDS.filter((c) => {
    const path = String(c.to || '').split('?')[0]
    if (/관리자/.test(c.label) && me.role !== 'admin') return false
    try { return canAccessPath(me, path) } catch { return false }
  })
}

export default function CommandPalette() {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const [hi, setHi] = useState(0)
  const nav = useNavigate()

  useEffect(() => {
    function onKey(e) {
      // 왼손만으로 열 수 있게 Ctrl+D 를 주 단축키로 둔다. Ctrl+K 도 계속 동작.
      //   D 는 브라우저 북마크 단축키지만 preventDefault 로 막힌다.
      //   (W·T·R 은 탭 닫기·새 탭·새로고침이라 가로챌 수 없어 피했다)
      const mod = e.metaKey || e.ctrlKey
      const k = (e.key || '').toLowerCase()
      if (mod && (k === 'd' || k === 'k')) {
        e.preventDefault(); setOpen(o => !o); setQ(''); setHi(0)
      } else if (e.key === 'Escape') { setOpen(false) }
    }
    function onOpen(e) { setOpen(true); setQ(String(e?.detail?.q || '')); setHi(0) }   // 메뉴 위 찾기 칸에서 열 때 (v4.313.3)
    window.addEventListener('keydown', onKey)
    window.addEventListener('open-command-palette', onOpen)
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('open-command-palette', onOpen) }
  }, [])

  // 권한 안의 메뉴만 (v4.313.3 교한 요청) — 메뉴 권한과 같은 규칙 · 「(관리자)」 메뉴는 관리자만
  const me = useMe()
  const allowed = useMemo(() => allowedCommands(me), [me])
  const cmds = useMemo(() => {
    const s = q.trim().toLowerCase()
    if (!s) return allowed
    return allowed.filter(c => (c.label + ' ' + c.group + ' ' + c.keywords).toLowerCase().includes(s))
  }, [q, allowed])
  // 품목 — 2글자부터 · 입력이 멈춘 뒤 한 번만 찾는다 (현장 전용 계정 · 통합 검색 권한이 없는 계정은 뺀다)
  const [dq, setDq] = useState('')
  useEffect(() => { const t = setTimeout(() => setDq(q.trim()), 250); return () => clearTimeout(t) }, [q])
  const itemsOn = open && dq.length >= 2 && !!me && !isFieldOnly(me) && canAccessPath(me, '/search')
  const { data: hits = [], isFetching } = useQuery({ queryKey: ['paletteItems', dq], queryFn: () => findItems(dq), enabled: itemsOn, staleTime: 60 * 1000 })
  const filtered = useMemo(() => [
    ...cmds,
    ...(itemsOn && dq === q.trim() ? hits.map((it) => ({ item: it, group: '품목', label: it.std_code, to: `/search?q=${encodeURIComponent(it.std_code)}` })) : []),
  ], [cmds, hits, itemsOn, dq, q])

  useEffect(() => { setHi(0) }, [q])

  if (!open) return null

  function go(cmd) { if (!cmd) return; nav(cmd.to); setOpen(false) }

  return (
    <div className="fixed inset-0 z-[70] flex items-start justify-center pt-[12vh] px-4" onClick={() => setOpen(false)}>
      <div className="absolute inset-0 bg-black/40" />
      <div className="relative w-full max-w-lg bg-white rounded-2xl shadow-2xl overflow-hidden" onClick={e => e.stopPropagation()}>
        <input
          autoFocus value={q} onChange={e => setQ(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setHi(h => Math.min(h + 1, filtered.length - 1)) }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setHi(h => Math.max(h - 1, 0)) }
            else if (e.key === 'Enter') { e.preventDefault(); go(filtered[hi]) }
          }}
          placeholder="메뉴 또는 품번 · 품명 (예: 발주, 입고, 6200111)"
          className="w-full px-4 py-3.5 text-sm border-b border-slate-100 focus:outline-none"/>
        <div className="max-h-[52vh] overflow-y-auto py-1">
          {filtered.length === 0 && <div className="px-4 py-6 text-center text-sm text-slate-400">{itemsOn && (isFetching || dq !== q.trim()) ? '품목 찾는 중…' : '결과 없음'}</div>}
          {filtered.map((c, i) => (
            <button key={c.to + c.label} type="button"
              onMouseEnter={() => setHi(i)} onClick={() => go(c)}
              className={`w-full text-left px-4 py-2 flex items-center gap-2 text-sm ${i === hi ? 'bg-indigo-50' : 'hover:bg-slate-50'}`}>
              <span className={`text-[11px] font-bold w-24 shrink-0 truncate ${c.item ? 'text-[#6c5ce7]' : 'text-slate-400'}`}>{c.group}</span>
              {c.item
                ? <span className="flex-1 min-w-0 truncate" data-palette-item={c.item.std_code}><span className="font-mono font-bold text-slate-800"><Hl text={c.item.std_code} q={q} /></span> <span className="text-xs text-slate-500"><Hl text={c.item.name || ''} q={q} />{c.item.manufacturer_code ? <> · <span className="font-mono"><Hl text={c.item.manufacturer_code} q={q} /></span></> : null}</span></span>
                : <span className="font-semibold text-slate-700 flex-1 truncate">{c.label}</span>}
              {i === hi && <span className="text-[11px] text-indigo-400">Enter ↵</span>}
            </button>
          ))}
        </div>
        <div className="px-4 py-2 border-t border-slate-100 text-[11px] text-slate-400 flex gap-3">
          <span>↑↓ 이동</span><span>Enter 이동</span><span>Esc 닫기</span><span className="ml-auto">Ctrl + D <span className="text-slate-300">또는 K</span></span>
        </div>
      </div>
    </div>
  )
}
