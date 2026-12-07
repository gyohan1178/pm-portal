import PageHead from '../components/PageHead'
import { useState, useMemo, useEffect } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'
import { toastError, toastSuccess } from '../lib/toast'
import { useMe, isPurchasing } from '../hooks/useProfile'
import TodayAuto from '../components/TodayAuto'
import { useNarrow } from '../hooks/useNarrow'
import { todayISO, kst, kstYmd, kstDT } from '../lib/utils'
import { dday, isOwnedBy, canEditTodo, isNewForMe, groupOf, postponeDate } from '../lib/todoView'
import { useCycleTodo, CycleTodoRow } from '../components/CycleTodo'
import { SkelBar } from '../components/ux/Skeleton'
import { useConfirm } from '../components/ux/ConfirmDialog'
import { useUndoSnack } from '../components/ux/UndoSnack'
import Spin from '../components/ux/Spin'
import { useCoach } from '../components/ux/CoachMarks'
import { useRemember } from '../hooks/useRemember'
import { hasSched, isNote, scopeOf, nextRepeat, REPEAT_LABEL, catOptions, timeText, ghostRows, addDays } from '../lib/todoSched'
import { pushPeople, noteAudience } from '../lib/push'
import { ScopeBadge, SchedStrip, SchedCalendar, SchedFields, NotesList, TimeRemind } from '../components/TodoSched'

const STATUS = ['대기', '진행중', '완료', '보류']
const PRIORITY = ['높음', '보통', '낮음']

const ST_CLS = {
  '대기':   'bg-slate-100 text-slate-600',
  '진행중': 'bg-blue-50 text-blue-700',
  '완료':   'bg-emerald-50 text-emerald-700',
  '보류':   'bg-amber-50 text-amber-700',
}
const PR_CLS = {
  '높음': 'bg-red-50 text-red-600 border-red-200',
  '보통': 'bg-slate-50 text-slate-500 border-slate-200',
  '낮음': 'bg-slate-50 text-slate-400 border-slate-200',
}

const todayStr = () => todayISO()
const ddayCls = (n) => n == null ? 'text-slate-300'
  : n < 0 ? 'text-red-600 font-bold' : n <= 3 ? 'text-amber-600 font-semibold' : 'text-slate-500'
const ddayText = (n) => n == null ? '' : n < 0 ? `${-n}일 지남` : n === 0 ? '오늘' : `D-${n}`

// 급한 순서 묶음
const GROUPS = [
  { key: 'overdue', label: '기한 지남', icon: '🔴', cls: 'bg-red-50 text-red-700 border-red-200' },
  { key: 'soon',    label: '오늘 · 이번 주', icon: '🟡', cls: 'bg-amber-50 text-amber-700 border-amber-200' },
  { key: 'later',   label: '나중 · 기한 없음', icon: '⚪', cls: 'bg-slate-50 text-slate-600 border-slate-200' },
  { key: 'done',    label: '최근 완료 (2주)', icon: '✅', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
]

async function fetchTodos() {
  const { data, error } = await supabase.rpc('pm_todo_items')
  if (error) throw error
  // id 가 없으면 뒤이은 수정·삭제가 엉뚱한 곳으로 간다. 미리 걸러 낸다.
  return (data || []).filter(r => r && r.id != null)
}
// 담당자 고르기용 사람 목록. 함수가 없으면(SQL 전) 빈 목록 → 이름을 직접 적는다.
// 반복 할 일 다음 회차 (v4.273.0) — 함수가 없으면(SQL 전) null
const repeatPlanQuery = {
  queryKey: ['todoRepeatPlan'], staleTime: 10 * 60 * 1000,
  queryFn: async () => {
    const { data, error } = await supabase.rpc('pm_todo_repeat_plan')
    if (error) { if (['42883', 'PGRST202'].includes(error.code) || /Could not find the function/i.test(error.message || '')) return null; throw error }
    return data || []
  },
}
async function fetchPeople() {
  const { data, error } = await supabase.rpc('pm_todo_people')
  if (error) return []
  return (data || []).filter(p => p && p.id && p.name)
}
async function fetchComments(todoId) {
  if (!todoId) return []
  const { data } = await supabase.from('pm_todo_comment')
    .select('*').eq('todo_id', todoId).order('created_at')
  return data || []
}

// 부서 할 일.
//
//   들어오면 「내 일」이 급한 순서로 먼저 보인다 (2026-10-12).
//   사람 칩으로 다른 사람 · 전체를 보고, 내 일은 고치고, 남의 일에는 댓글만 단다.
export default function Todo() {
  const qc = useQueryClient()
  const me = useMe()
  const [who, setWho] = useState('me')        // 'me' | 사람 id | 'all'
  const [agendaOnly, setAgendaOnly] = useState(false)
  const [q, setQ] = useState('')
  const [draft, setDraft] = useState(null)
  const [openCmt, setOpenCmt] = useState(null)  // 댓글 펼친 항목
  const [cmtText, setCmtText] = useState('')
  const [detail, setDetail] = useState(null)   // 펼쳐 볼 안건
  const [folded, setFolded] = useState({ later: true, done: true })
  const [titleErr, setTitleErr] = useState('')   // 내용 빈 채로 저장 → 칸 아래 안내 (v4.104.0)
  const [ask, confirmEl] = useConfirm()
  const snack = useUndoSnack(6000)

  const { data: rows = [], isLoading } = useQuery({ queryKey: ['todos'], queryFn: fetchTodos })
  const { data: people = [] } = useQuery({ queryKey: ['todoPeople'], queryFn: fetchPeople, staleTime: 10 * 60 * 1000 })
  const cmtFor = detail?.id ?? openCmt
  const { data: comments = [] } = useQuery({
    queryKey: ['todoCmt', cmtFor], queryFn: () => fetchComments(cmtFor), enabled: !!cmtFor,
  })
  const nameOf = (id) => people.find(p => p.id === id)?.name || ''
  // 오늘 순환 실사 줄 (v4.78.0) — 할 일 글이 아니라 센 기록으로 계산
  const cyc = useCycleTodo({ who, me, people })
  // 부서별 보기 · 일정 (v4.197.0) — 새 칸이 DB 에 있을 때만 켠다 (SQL 전에는 예전 그대로)
  const sched = hasSched(rows)
  const myDept = me?.dept || '기타'
  // 휴대폰 알림 (v4.272.0) — 알림 칸(remind_min)이 DB 에 있을 때만 「n분 전」 고르기 · 누가 알림을 켰나
  const remindCol = rows.some(r => r && 'remind_min' in r)
  const { data: pushPpl = null } = useQuery({ queryKey: ['pushPeople'], queryFn: () => pushPeople().catch(() => null), staleTime: 60 * 1000 })
  const [pushList, setPushList] = useState(false)
  // 반복 할 일 자동 회차 (v4.273.0) — DB pm_todo_repeat_plan 이 있으면 그 날 예약이 만든다 → 완료 때 만들지 않고, 달력에 예정 회차를 흐리게
  //   함수가 없으면(SQL 전) null → 예전처럼 완료 때 다음 회차. 다른 오류는 다시 시도 (예전 방식으로 잘못 넘어가 겹치지 않게)
  const { data: plan } = useQuery(repeatPlanQuery)
  const repeatAuto = Array.isArray(plan)
  const today = todayStr()
  const calRows = useMemo(() => (repeatAuto && sched ? [...rows, ...ghostRows(rows, plan, addDays(today, 400))] : rows), [rows, plan, repeatAuto, sched, today])
  const nextOf = useMemo(() => new Map((repeatAuto ? plan : []).map(p => [String(p.head_id), String(p.next_date).slice(0, 10)])), [plan, repeatAuto])
  const todoRows = useMemo(() => rows.filter(r => !isNote(r)), [rows])   // 일정 · 특이사항은 할 일 묶음에 섞지 않는다
  const [view, setView] = useRemember('todo.view', 'list', (v) => v === 'list' || v === 'cal')
  const [rejectFor, setRejectFor] = useState(null)   // 「처리 못 함」 사유를 적는 줄
  const [rejectText, setRejectText] = useState('')
  // 일정 · 특이사항을 고칠 수 있나 — 적은 부서 · 적은 사람 · 관리자 (DB 규칙과 같게)
  const canEditNote = (r) => !!me && (r.created_by === me.id || (r.dept || '기타') === myDept || me.role === 'admin')

  // 고칠 수 있는지 = 내가 담당이거나 내가 적은 일
  const isMine = (r) => canEditTodo(r, me)
  // 저장 뒤 목록과 사이드바 숫자를 함께 갱신 (사이드바 숫자는 저장 때 자동으로 다시 받지 않는다)
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['todos'] })
    qc.invalidateQueries({ queryKey: ['menuAlerts'] })
    qc.invalidateQueries({ queryKey: ['todoRepeatPlan'] })   // 반복 예정 회차 (v4.273.0)
  }

  const saveMut = useMutation({
    mutationFn: async (rec) => {
      // 대분류만 골라도 저장 (연차 · 반차처럼 내용이 따로 없는 것) — 내용 = 대분류
      if (!(rec.title || '').trim() && (rec.tag || '').trim() && rec.kind !== 'note') rec = { ...rec, title: rec.tag.trim() }
      if (!(rec.title || '').trim()) { setTitleErr('무엇을 할지 한 줄 적어 주세요'); throw Object.assign(new Error('내용을 적어 주세요'), { inline: true }) }
      const ownerName = (rec.owner || '').trim()
      // 고른 사람이면 그 사람에게 연결, 직접 적은 이름이면 같은 이름의 사람에게 연결
      const ownerId = rec.owner_id_pick || people.find(p => p.name === ownerName)?.id
        || (ownerName && me && ownerName === me.name ? me.id : null)
      const payload = {
        title: (rec.title || '').trim(), detail: rec.detail || null,
        status: rec.status || '대기', priority: rec.priority || '보통',
        owner: ownerName || null, owner_id: ownerId || null, due_date: rec.due_date || null,
        agenda: !!rec.agenda, tag: rec.tag || null,
      }
      if (!payload.title) throw new Error('내용을 적어 주세요')
      // 범위 · 일정 칸 (v4.197.0) — 새 칸이 있는 DB 에서만 보낸다
      if (sched) {
        const sc = rec.scope || 'dept', isN = rec.kind === 'note' && sc !== 'req'
        if (sc === 'req' && !rec.to_dept) throw new Error('요청을 받을 부서를 골라 주세요')
        if (isN && !rec.due_date) throw new Error('일정 · 특이사항은 날짜를 적어 주세요')
        if (isN && rec.end_date && rec.end_date < rec.due_date) throw new Error('끝 날이 시작 날보다 앞입니다')
        if (rec.time_from && !rec.due_date) throw new Error('시간을 적으려면 날짜(기한)도 적어 주세요')
        if (rec.time_from && rec.time_to && String(rec.time_to).slice(0, 5) <= String(rec.time_from).slice(0, 5)) throw new Error('끝 시간이 시작 시간보다 앞입니다')
        const room = isN && sc === 'all' && !!rec.room
        Object.assign(payload, {
          scope: sc, to_dept: sc === 'req' ? rec.to_dept : null, kind: isN ? 'note' : 'todo',
          end_date: isN && rec.end_date && rec.end_date > rec.due_date ? rec.end_date : null,
          // 시간 — 대회의실 일정만이 아니라 일정 · 할 일 모두 (v4.272.0 · 휴대폰 「n분 전」 알림에 씀)
          room, time_from: rec.time_from || null, time_to: rec.time_from && rec.time_to ? rec.time_to : null,
          repeat: rec.repeat || null,
          ...(remindCol ? { remind_min: rec.time_from && rec.remind_min != null && rec.remind_min !== '' ? Number(rec.remind_min) : null } : {}),
        })
        if (isN) Object.assign(payload, { owner: null, owner_id: null, status: '대기', priority: '보통', agenda: false, tag: null })
      }
      const hasSeen = rows.some(r => 'seen_at' in r)
      if (rec.id != null) {
        // 담당자가 바뀌면 새 담당자에게 「새로 받음」으로 뜨게 한다
        const before = rows.find(r => r.id === rec.id)
        if (hasSeen && before && (before.owner || '') !== (payload.owner || '')) {
          payload.seen_at = payload.owner_id && payload.owner_id === me?.id ? new Date().toISOString() : null
        }
        const { error } = await supabase.from('pm_todo').update(payload).eq('id', rec.id)
        if (error) throw error
      } else {
        if (hasSeen && payload.owner_id && payload.owner_id === me?.id) payload.seen_at = new Date().toISOString()
        // 누가 맡겼는지 남긴다 (「새로 받음 · 이름」 표시에 쓴다)
        if (me?.id) payload.created_by = me.id
        const { error } = await supabase.from('pm_todo').insert(payload)
        if (error) throw error
      }
    },
    onSuccess: () => { refresh(); setDraft(null) },
    onError: (e) => { if (!e.inline) toastError(e.message) },
  })
  // 되돌리기용 — 바꾸기 전 값으로 다시 저장 (v4.104.0)
  const restore = async (id, patch) => {
    const { error } = await supabase.from('pm_todo').update(patch).eq('id', id)
    if (error) throw error
    refresh()
  }

  const patchMut = useMutation({
    mutationFn: async ({ id, patch }) => {
      // id 가 없으면 엉뚱한 곳을 고치게 된다. 조회가 잘못됐다는 뜻이라 알린다.
      if (id == null) throw new Error('항목을 찾을 수 없습니다 (새로고침 후 다시 시도)')
      const { error } = await supabase.from('pm_todo').update(patch).eq('id', id)
      if (error) throw error
    },
    onSuccess: refresh,
    onError: (e) => toastError('저장 실패: ' + e.message),
  })

  const delMut = useMutation({
    mutationFn: async (id) => {
      if (id == null) throw new Error('항목을 찾을 수 없습니다 (새로고침 후 다시 시도)')
      const { error } = await supabase.from('pm_todo').delete().eq('id', id)
      if (error) throw error
    },
    onSuccess: () => { refresh(); toastSuccess('삭제했습니다') },
    onError: (e) => toastError('삭제 실패: ' + e.message),
  })

  const cmtMut = useMutation({
    mutationFn: async ({ todoId, body }) => {
      if (todoId == null) throw new Error('항목을 찾을 수 없습니다')
      const { error } = await supabase.from('pm_todo_comment')
        .insert({ todo_id: todoId, body: body.trim(), author: me?.name || null })
      if (error) throw error
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['todoCmt'], exact: false }); qc.invalidateQueries({ queryKey: ['todos'] })
      setCmtText('')
    },
    onError: (e) => toastError('댓글 실패: ' + e.message),
  })

  // 새로 받은 일을 열면 「봤음」으로 — 담당자 본인이 열 때만
  function openDetail(r) {
    setDetail(r)
    if (isNewForMe(r, me)) patchMut.mutate({ id: r.id, patch: { seen_at: new Date().toISOString() } })
  }

  // 창이 열려 있을 때 Esc·뒤로가기로 닫히면 쓰던 내용이 날아간다.
  //   Esc 는 확인을 거치게 하고, 뒤로가기는 창만 닫는다.
  useEffect(() => {
    if (!draft && !detail) return
    const onKey = (e) => {
      if (document.querySelector('[data-confirm-dialog]')) return   // 확인 창이 떠 있으면 그 창만 닫힌다
      if (e.key === 'Escape') { e.preventDefault(); draft ? closeDraft() : setDetail(null) }
    }
    const onPop = (e) => { e.preventDefault?.(); draft ? closeDraft() : setDetail(null) }
    window.addEventListener('keydown', onKey)
    window.addEventListener('popstate', onPop)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('popstate', onPop)
    }
  }, [draft, detail])

  // 적어 둔 것이 있으면 묻고 닫는다.
  //   배경을 잘못 눌러 쓰던 내용이 사라진 적이 있다.
  async function closeDraft() {
    const dirty = (draft?.title || '').trim() || (draft?.detail || '').trim()
    if (dirty && !(await ask({ title: '적은 내용을 버리고 닫을까요?', desc: '저장하지 않은 내용은 사라집니다.', okText: '버리고 닫기', cancelText: '계속 쓰기', danger: true }))) return
    setDraft(null); setTitleErr('')
  }
  const askDelete = (r) => ask({ title: `「${r.title}」 을 지울까요?`, desc: '지우면 되돌릴 수 없습니다. 끝난 일이면 지우지 말고 「완료」로 두면 2주 동안 완료 묶음에 남습니다.', okText: '삭제', danger: true })

  // 사람 칩 — 남은 일 · 기한 지남 건수
  const chips = useMemo(() => {
    const open = todoRows.filter(r => r.status !== '완료')
    const cnt = (person) => {
      const mine = open.filter(r => isOwnedBy(r, person))
      const cy = person?.name && cyc.pendingNames.has(person.name) ? 1 : 0   // 오늘 실사 안 끝남
      return { open: mine.length + cy, over: mine.filter(r => groupOf(r) === 'overdue').length }
    }
    const list = [{ key: 'me', label: '나', ...cnt(me) }]
    people.filter(p => p.id !== me?.id).forEach(p => {
      const c = cnt(p)
      if (c.open > 0) list.push({ key: p.id, label: p.name, ...c })
    })
    // 사람 목록이 없으면(SQL 전) 적힌 담당자 이름으로 칩을 만든다
    if (!people.length) {
      ;[...new Set(open.map(r => (r.owner || '').trim()).filter(Boolean))]
        .filter(n => !me || !isOwnedBy({ owner: n }, me))
        .forEach(n => list.push({ key: 'name:' + n, label: n, ...cnt({ name: n }) }))
    }
    list.push({ key: 'all', label: '전체', open: open.length + cyc.pendingNames.size, over: open.filter(r => groupOf(r) === 'overdue').length })
    return list
  }, [todoRows, people, me, cyc.pendingNames])

  const whoPerson = who === 'me' ? me
    : who === 'all' ? null
    : who.startsWith('name:') ? { name: who.slice(5) }
    : people.find(p => p.id === who) || null

  const list = useMemo(() => {
    const kw = q.trim().toLowerCase()
    const twoWeeks = new Date(Date.now() - 14 * 86400000).toISOString()
    return todoRows.filter(r => {
      // 우리 부서로 온 요청은 담당자가 정해지기 전에도 「나」 화면에 보인다 (v4.197.0)
      const inbox = who === 'me' && scopeOf(r) === 'req' && r.to_dept === myDept && !(r.owner || '').trim()
      if (who !== 'all' && !isOwnedBy(r, whoPerson) && !inbox) return false
      if (agendaOnly && !r.agenda) return false
      // 완료는 최근 2주만 (검색하면 전부)
      if (r.status === '완료' && !kw && !(r.done_at && r.done_at >= twoWeeks)) return false
      if (!kw) return true
      return [r.title, r.detail, r.owner, r.tag]
        .some(v => String(v || '').toLowerCase().includes(kw))
    })
  }, [todoRows, who, whoPerson, agendaOnly, q, myDept])

  const grouped = useMemo(() => {
    const g = { overdue: [], soon: [], later: [], done: [] }
    list.forEach(r => g[groupOf(r)].push(r))
    // 새로 받은 일은 묶음 안에서 맨 위로
    Object.values(g).forEach(a => a.sort((x, y) => (isNewForMe(y, me) ? 1 : 0) - (isNewForMe(x, me) ? 1 : 0)))
    return g
  }, [list, me])

  const newCnt = list.filter(r => isNewForMe(r, me)).length
  // 검색 · 주간회의 안건만 볼 때는 실사 줄을 숨긴다
  const cycShown = q.trim() || agendaOnly ? [] : cyc.items
  // 휴대폰 — 내 오늘 실사(아직 안 끝난 것)만 맨 위로 올린다. 나머지 순서 · 내용은 PC 와 같다 (v4.194.0)
  const narrow = useNarrow()
  const cycLead = narrow ? cycShown.filter(c => c.isMe && !c.complete) : []

  // 미루기 · 완료 — 묻지 않고 바로, 6초 동안 되돌리기 (v4.104.0)
  function postpone(r, kind) {
    const to = postponeDate(kind)
    patchMut.mutate({ id: r.id, patch: { due_date: to } }, {
      onSuccess: () => snack.show(`「${r.title}」 기한 → ${to.slice(5).replace('-', '/')}`, () => restore(r.id, { due_date: r.due_date || null })),
    })
  }
  function toggleDone(r) {
    const done = r.status === '완료'
    patchMut.mutate({ id: r.id, patch: { status: done ? '대기' : '완료' } }, {
      onSuccess: async () => {
        if (done) return
        // 반복 할 일 — 끝내면 다음 회차를 만든다. 되돌리면 만든 회차도 지운다 (v4.197.0)
        let nextId = null
        // 자동 회차면 그 날 예약이 만든다 — 아직 모르면 물어보고, 확인이 안 되면 만들지 않는다 (겹치지 않게)
        let auto = repeatAuto
        if (sched && r.repeat && plan === undefined) { try { auto = Array.isArray(await qc.fetchQuery(repeatPlanQuery)) } catch { toastError('반복 설정을 확인하지 못해 다음 회차를 만들지 않았습니다'); auto = true } }
        const to = sched && !auto ? nextRepeat(r.repeat, r.due_date) : null
        if (to) {
          const { data, error } = await supabase.from('pm_todo').insert({
            title: r.title, detail: r.detail || null, status: '대기', priority: r.priority || '보통', owner: r.owner || null, owner_id: r.owner_id || null,
            due_date: to, agenda: !!r.agenda, tag: r.tag || null, scope: scopeOf(r), to_dept: r.to_dept || null, kind: 'todo', repeat: r.repeat, dept: r.dept || undefined,
            time_from: r.time_from || null, time_to: r.time_to || null, ...(remindCol ? { remind_min: r.remind_min ?? null } : {}),
            ...(me?.id ? { created_by: me.id } : {}), ...('seen_at' in r && r.owner_id && r.owner_id === me?.id ? { seen_at: new Date().toISOString() } : {}),
          }).select('id').single()
          if (error) toastError('다음 회차를 만들지 못했습니다: ' + error.message)
          else { nextId = data?.id ?? null; refresh() }
        }
        snack.show(`「${r.title}」 완료${to ? ` · 다음 ${to.slice(5).replace('-', '/')}` : ''}`, async () => {
          if (nextId != null) await supabase.from('pm_todo').delete().eq('id', nextId)
          await restore(r.id, { status: r.status })
        })
      },
    })
  }
  // 받은 요청을 못 할 때 — 보류로 두고 사유를 남긴다 (보낸 부서 화면에 그대로 보인다)
  function saveReject(r) {
    const why = rejectText.trim()
    if (!why) { toastError('못 하는 사유를 한 줄 적어 주세요'); return }
    patchMut.mutate({ id: r.id, patch: { status: '보류', reject_reason: why } }, { onSuccess: () => { setRejectFor(null); setRejectText('') } })
  }

  const renderRow = (r) => {
    const d = dday(r.due_date)
    const done = r.status === '완료'
    const mine = isMine(r)
    const isNew = isNewForMe(r, me)
    const cmtOpen = openCmt === r.id
    return (
      <div key={r.id} data-todo-row={r.id} className={`border-t border-slate-100 px-3 py-2.5 ${isNew ? 'bg-indigo-50/40' : ''}`}>
        <div className="flex items-center gap-2.5 flex-wrap">
          <input type="checkbox" checked={done} className="w-4 h-4"
            onChange={() => toggleDone(r)} data-todo-done
            title={done ? '되돌리기' : '완료로'} />
          <div className="flex-1 min-w-[180px]">
            <div className="flex items-baseline gap-1.5 flex-wrap">
              <button onClick={() => openDetail(r)}
                className={`text-sm font-semibold text-left hover:underline ${
                  done ? 'text-slate-400 line-through' : 'text-slate-800'}`}>
                {r.title}
              </button>
              {isNew && (
                <span data-todo-new className="px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-700 text-[11px] font-bold">
                  새로 받음{nameOf(r.created_by) ? ` · ${nameOf(r.created_by)}` : ''}
                </span>
              )}
              {sched && <ScopeBadge r={r} myDept={myDept} />}
              {sched && r.repeat && <span data-todo-repeat className="px-1.5 py-0.5 rounded bg-violet-50 text-violet-700 text-[11px] font-bold">↻ {REPEAT_LABEL[r.repeat]}{nextOf.get(String(r.id)) ? ` · 다음 ${Number(nextOf.get(String(r.id)).slice(5, 7))}/${Number(nextOf.get(String(r.id)).slice(8))}` : ''}</span>}
              {r.agenda && (
                <span className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-600 text-[11px] font-bold">주간회의</span>
              )}
              {r.priority !== '보통' && (
                <span className={`px-1.5 py-0.5 rounded border text-[11px] font-bold ${PR_CLS[r.priority]}`}>{r.priority}</span>
              )}
              {r.tag && (
                <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 text-[11px] font-bold">{r.tag}</span>
              )}
            </div>
            <div className="flex items-center gap-2.5 mt-1 text-[11px] flex-wrap">
              {who !== 'me' && r.owner && <span className="text-slate-500">{r.owner}</span>}
              {r.due_date && (
                <span className={ddayCls(done ? null : d)}>{r.due_date.slice(5)}{timeText(r) ? ` ${timeText(r)}` : ''} {!done && ddayText(d)}</span>
              )}
              {done && r.done_at && <span className="text-emerald-600">{kst(r.done_at).slice(5, 10)} 완료</span>}
              {r.reject_reason && r.status === '보류' && <span data-todo-reject-why className="text-amber-700 font-semibold">처리 못 함 — {r.reject_reason}</span>}
              {sched && !done && scopeOf(r) === 'req' && r.to_dept === myDept && r.status !== '보류' && (
                <button data-todo-reject onClick={() => { setRejectFor(rejectFor === r.id ? null : r.id); setRejectText('') }} className="text-slate-500 underline">처리 못 함</button>
              )}
              <button onClick={() => { setOpenCmt(cmtOpen ? null : r.id); setCmtText('') }}
                className={`${r.comment_cnt > 0 ? 'text-indigo-600 font-semibold' : 'text-slate-400'}`}>
                💬 {r.comment_cnt > 0 ? r.comment_cnt : '댓글'}
              </button>
            </div>
          </div>
          {/* 기한 바로 미루기 — 내 일만 */}
          {mine && !done && (
            <div className="flex gap-1">
              <button data-todo-postpone="tomorrow" onClick={() => postpone(r, 'tomorrow')}
                className="px-2 py-1 text-[11px] rounded-md border border-slate-200 text-slate-500 hover:bg-slate-50">내일로</button>
              <button data-todo-postpone="nextweek" onClick={() => postpone(r, 'nextweek')}
                className="px-2 py-1 text-[11px] rounded-md border border-slate-200 text-slate-500 hover:bg-slate-50">다음 주</button>
            </div>
          )}
          <select value={r.status}
            onChange={e => patchMut.mutate({ id: r.id, patch: { status: e.target.value } })}
            className={`px-2 py-1 text-[11px] font-bold rounded-md border-0 cursor-pointer ${ST_CLS[r.status]}`}>
            {STATUS.map(s => <option key={s} value={s}>{s}</option>)}
          </select>
          {/* 남의 일은 고치지 않는다. 의견은 댓글로 남긴다. */}
          {mine ? (
            <>
              <button onClick={() => setDraft({ ...r })}
                className="text-slate-300 hover:text-indigo-500 px-1" title="수정">✎</button>
              <button onClick={async () => { if (await askDelete(r)) delMut.mutate(r.id) }} data-todo-del
                className="text-slate-300 hover:text-rose-500 px-1" title="삭제">✕</button>
            </>
          ) : (
            <span className="text-[11px] text-slate-300 px-1" title="다른 사람의 일입니다">🔒</span>
          )}
        </div>

        {rejectFor === r.id && (
          <div className="mt-2 ml-6 flex gap-1.5">
            <input value={rejectText} onChange={e => setRejectText(e.target.value)} autoFocus data-todo-reject-input
              onKeyDown={e => { if (e.key === 'Enter') saveReject(r) }}
              placeholder="못 하는 사유 한 줄 — 보낸 부서 화면에 보입니다" className="flex-1 px-2 py-1.5 text-xs border border-slate-200 rounded-lg" />
            <button onClick={() => saveReject(r)} data-todo-reject-save className="px-3 py-1.5 text-xs font-bold rounded-lg bg-slate-800 text-white">저장</button>
            <button onClick={() => setRejectFor(null)} className="px-3 py-1.5 text-xs font-bold rounded-lg border border-slate-300 text-slate-600">취소</button>
          </div>
        )}
        {cmtOpen && (
          <div className="mt-2.5 pt-2.5 border-t border-slate-100 space-y-1.5 ml-6">
            {comments.map(c => (
              <div key={c.id} className="flex items-baseline gap-2 text-xs">
                <span className="font-semibold text-slate-600 flex-shrink-0">{c.author || '—'}</span>
                <span className="text-slate-600 flex-1">{c.body}</span>
                <span className="text-[11px] text-slate-300 flex-shrink-0">{kst(c.created_at).slice(5, 10)}</span>
              </div>
            ))}
            {!comments.length && <p className="text-[11px] text-slate-400">아직 댓글이 없습니다</p>}
            <div className="flex gap-1.5 pt-1">
              <input value={cmtText} onChange={e => setCmtText(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter' && cmtText.trim()) cmtMut.mutate({ todoId: r.id, body: cmtText }) }}
                placeholder="의견을 남기세요"
                className="flex-1 px-2 py-1.5 text-xs border border-slate-200 rounded-lg" />
              <button onClick={() => cmtText.trim() && cmtMut.mutate({ todoId: r.id, body: cmtText })}
                disabled={!cmtText.trim() || cmtMut.isPending}
                className="px-3 py-1.5 text-xs font-bold rounded-lg bg-indigo-600 text-white disabled:opacity-40">등록</button>
            </div>
          </div>
        )}
      </div>
    )
  }

  // 처음 여는 사람 안내 (v4.104.0) — 이 브라우저에서 한 번
  const coach = useCoach('todo', [
    { sel: '[data-todo-add]', title: '① 할 일 적기', body: '회의에서 나온 일 · 내가 챙길 일을 적고 담당자를 고르세요. 다른 사람에게 맡기면 그 사람 화면에 「새로 받음」으로 뜹니다.' },
    { sel: '[data-todo-who]', title: '② 사람별로 보기', body: '들어오면 「나」의 일만 보입니다. 사람을 누르면 그 사람 일, 「지남」은 기한이 지난 수입니다.' },
    { sel: '[data-todo-done]', title: '③ 끝나면 체크', body: '체크하면 완료 묶음으로 옮겨지고, 잘못 눌렀으면 아래 「되돌리기」를 6초 안에 누르세요. 「내일로 · 다음 주」로 기한을 바로 미룰 수도 있습니다.' },
  ], !isLoading)
  const newDraft = (due = '') => setDraft({ status: '대기', priority: '보통', owner: me?.name || '', owner_id_pick: me?.id || '', due_date: due || '', scope: 'dept', kind: 'todo' })
  // 달력 · 위 줄에서 누른 줄 — 일정도 할 일도 먼저 보기 창 (맨 위 「✓ 완료」로 바로 끝냄 · 고칠 땐 「✎ 수정」) (v4.223.1)
  const openItem = (r) => openDetail(r)

  return (
    <div className="space-y-4">
      <PageHead title="할 일"
        desc="내 일이 급한 순서로 먼저 보입니다 · 사람을 누르면 그 사람 일만">
        <button onClick={coach.start} data-coach-again
          className="ml-auto px-2.5 py-1.5 text-xs font-bold rounded-lg border border-slate-200 bg-white text-slate-500 hover:bg-slate-50">💡 안내</button>
        {sched && !narrow && (
          <span className="inline-flex rounded-lg bg-slate-200/70 p-0.5 text-xs font-bold" data-todo-view>
            {[['list', '목록'], ['cal', '달력']].map(([k, l]) => (
              <button key={k} type="button" data-todo-view-btn={k} onClick={() => setView(k)} className={`h-7 px-3 rounded-md ${view === k ? 'bg-white text-slate-900' : 'text-slate-500'}`}>{l}</button>
            ))}
          </span>
        )}
        {Array.isArray(pushPpl) && pushPpl.length > 0 && (
          <button type="button" data-push-ppl onClick={() => setPushList(true)} title="휴대폰 알림을 켠 사람"
            className="px-2.5 py-1.5 text-xs font-bold rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50">
            🔔 알림 켠 사람 {pushPpl.filter(p => p.devices > 0).length} / {pushPpl.length}
          </button>
        )}
        <button onClick={() => newDraft()} data-todo-add
          className="px-3.5 py-1.5 text-xs font-bold rounded-lg bg-indigo-600 text-white">
          + 추가
        </button>
      </PageHead>
      {snack.el}{confirmEl}{coach.el}
      {pushList && <PushPeopleModal ppl={pushPpl || []} onClose={() => setPushList(false)} />}

      {/* 오늘 챙길 일 — 자동 모음 (v4.191.0) · 구매자재만 */}
      {cycLead.length > 0 && (
        <div data-cycle-lead className="rounded-xl border-2 border-indigo-300 bg-white overflow-hidden">
          {cycLead.map(c => <CycleTodoRow key={c.key} it={c} cyc={cyc} showName={who === 'all'} lead />)}
        </div>
      )}
      {sched && <SchedStrip rows={rows} today={todayStr()} myDept={myDept} onOpen={openItem} />}
      {isPurchasing(me) && <TodayAuto profile={me} fold={narrow} />}

      {/* 달력 보기 (PC) — 할 일 · 부서 특이사항 · 전사 공유 · 요청을 날짜 칸에 (v4.197.0) */}
      {sched && !narrow && view === 'cal' && (
        <SchedCalendar rows={calRows} today={todayStr()} myDept={myDept} onOpen={openItem} onAdd={(d) => newDraft(d)} />
      )}
      {!(sched && !narrow && view === 'cal') && (<>
      {/* 사람 칩 — 들어오면 「나」 */}
      <div className="flex items-center gap-1.5 flex-wrap">
        {chips.map(c => (
          <button key={c.key} data-todo-who={c.key} onClick={() => setWho(c.key)}
            className={`px-3 py-1.5 text-xs font-bold rounded-lg border ${
              who === c.key ? 'border-indigo-400 bg-indigo-50 text-indigo-700' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'}`}>
            {c.label} <span className="font-normal">{c.open}</span>
            {c.over > 0 && <span className="ml-1 text-red-600">· 지남 {c.over}</span>}
          </button>
        ))}
        <button onClick={() => setAgendaOnly(v => !v)}
          className={`px-3 py-1.5 text-xs font-bold rounded-lg border ${
            agendaOnly ? 'border-indigo-400 bg-indigo-600 text-white' : 'border-slate-200 bg-white text-slate-500'}`}>
          주간회의 안건만
        </button>
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="내용·담당자 검색"
          className="flex-1 min-w-[140px] px-3 py-1.5 text-sm border border-slate-200 rounded-lg" />
        {q && <button onClick={() => setQ('')} className="text-xs text-slate-400 px-1">초기화</button>}
      </div>

      {who === 'me' && newCnt > 0 && (
        <p data-todo-newbanner className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-semibold text-indigo-700">
          🆕 새로 맡은 일이 {newCnt}건 있습니다 — 눌러서 열어 보면 표시가 사라집니다
        </p>
      )}

      {isLoading && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden" data-todo-loading>
          <div className="px-3 py-2 border-b border-slate-100"><SkelBar w={90} h={12} /></div>
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="border-t border-slate-100 first:border-0 px-3 py-3 flex items-center gap-3" data-skeleton>
              <SkelBar w={16} h={16} /><div className="flex-1 space-y-1.5"><SkelBar w={`${55 - i * 6}%`} h={13} /><SkelBar w={90} h={9} /></div><SkelBar w={48} h={22} />
            </div>
          ))}
        </div>
      )}
      {sched && !q.trim() && !agendaOnly && (
        <NotesList rows={rows} today={todayStr()} myDept={myDept} canEdit={canEditNote} onEdit={(r) => setDraft({ ...r })}
          onDelete={async (r) => { if (await askDelete(r)) delMut.mutate(r.id) }} />
      )}
      {!isLoading && !list.length && !cycShown.length && (
        <div className="rounded-xl border border-slate-200 bg-white p-10 text-center">
          <p className="text-sm text-slate-500 font-semibold">
            {q ? '찾는 항목이 없습니다' : who === 'me' ? '남은 내 일이 없습니다' : '적어 둔 일이 없습니다'}
          </p>
          <p className="text-xs text-slate-400 mt-1">회의에서 언급할 내용을 미리 적어 두면 놓치지 않습니다</p>
        </div>
      )}

      {!isLoading && (list.length > 0 || cycShown.length > 0) && (
        <div className="space-y-3">
          {GROUPS.map(gr => {
            const items = grouped[gr.key]
            const cy = cycShown.filter(c => (gr.key === 'done') === c.complete && (gr.key === 'soon' || gr.key === 'done') && !cycLead.includes(c))
            if (!items.length && !cy.length) return null
            const isFolded = !q && folded[gr.key]
            return (
              <div key={gr.key} data-todo-group={gr.key} className="rounded-xl border border-slate-200 bg-white overflow-hidden">
                <button onClick={() => setFolded(f => ({ ...f, [gr.key]: !f[gr.key] }))}
                  className={`w-full flex items-center gap-2 px-3 py-2 text-xs font-bold border-b ${gr.cls}`}>
                  <span>{gr.icon}</span>{gr.label} <span>{items.length + cy.length}</span>
                  <span className="ml-auto font-normal">{isFolded ? '펼치기 ▾' : '접기 ▴'}</span>
                </button>
                {!isFolded && cy.map(c => <CycleTodoRow key={c.key} it={c} cyc={cyc} showName={who === 'all'} />)}
                {!isFolded && items.map(renderRow)}
              </div>
            )
          })}
        </div>
      )}
      </>)}

      {/* 안건 상세 — 회의에서 하나를 펼쳐 놓고 이야기할 때 쓴다 */}
      {detail && (() => {
        const r = rows.find(x => x.id === detail.id) || detail
        const d = dday(r.due_date)
        const done = r.status === '완료'
        const mine = isMine(r)
        return (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-start justify-center p-4 overflow-y-auto">
          <div className="bg-white w-full max-w-2xl rounded-2xl my-8" onClick={e => e.stopPropagation()}>
            <div className="px-5 py-3 border-b border-slate-100 flex items-center gap-2">
              {!isNote(r) && <span className={`px-2 py-1 text-[11px] font-bold rounded-md ${ST_CLS[r.status]}`}>{r.status}</span>}
              {sched && <ScopeBadge r={r} myDept={myDept} />}
              {isNote(r) && scopeOf(r) === 'dept' && <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 text-[11px] font-bold">부서 특이사항 · {r.dept || ''}</span>}
              {r.agenda && (
                <span className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-600 text-[11px] font-bold">주간회의</span>
              )}
              {/* 바로 완료 (v4.223.1) — 수정 창에 들어가지 않고 끝낸다 · 6초 되돌리기는 목록 체크와 같음 */}
              {(!isNote(r) || canEditNote(r)) && (
                <button type="button" data-detail-done onClick={() => { toggleDone(r); if (!done) setDetail(null) }}
                  className={`ml-auto text-xs font-bold px-3 py-1.5 rounded-lg ${done ? 'border border-slate-200 text-slate-500 bg-white' : 'bg-emerald-600 text-white hover:bg-emerald-700'}`}>
                  {done ? '↩ 완료 취소' : '✓ 완료'}
                </button>
              )}
              {(isNote(r) ? canEditNote(r) : mine) && (
                <button onClick={() => { setDraft({ ...r }); setDetail(null) }}
                  className={`${!isNote(r) || canEditNote(r) ? '' : 'ml-auto '}text-xs font-semibold text-slate-500 px-2 py-1 border border-slate-200 rounded-lg`}>
                  ✎ 수정
                </button>
              )}
              <button onClick={() => setDetail(null)}
                className={`text-slate-400 text-xl px-2 ${(!isNote(r) || canEditNote(r)) ? '' : 'ml-auto'}`}>✕</button>
            </div>

            <div className="px-5 py-4 space-y-4">
              <div>
                <h2 className={`text-xl font-bold ${done ? 'text-slate-400 line-through' : 'text-slate-900'}`}>
                  {r.title}
                </h2>
                <div className="flex items-center gap-3 mt-2 text-xs flex-wrap">
                  {r.owner && <span className="text-slate-500">담당 <b className="text-slate-700">{r.owner}</b></span>}
                  {r.due_date && (
                    <span className={ddayCls(done ? null : d)}>
                      기한 {r.due_date}{timeText(r) ? ` ${timeText(r)}` : ''} {!done && ddayText(d)}
                    </span>
                  )}
                  {r.priority !== '보통' && (
                    <span className={`px-1.5 py-0.5 rounded border text-[11px] font-bold ${PR_CLS[r.priority]}`}>
                      {r.priority}
                    </span>
                  )}
                  {r.tag && (
                    <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 text-[11px] font-bold">{r.tag}</span>
                  )}
                  {done && r.done_at && (
                    <span className="text-emerald-600">{kstYmd(r.done_at)} 완료</span>
                  )}
                </div>
              </div>

              {/* 내용 — 길게 적을 수 있게 그 자리에서 고친다 */}
              <div>
                <label className="block text-xs font-bold text-slate-500 mb-1.5">내용</label>
                {mine ? (
                  <textarea defaultValue={r.detail || ''} rows={10}
                    onBlur={e => {
                      const v = e.target.value
                      if (v !== (r.detail || '')) patchMut.mutate({ id: r.id, patch: { detail: v || null } })
                    }}
                    placeholder="배경·경과·결정 사항을 적어 두면 회의에서 바로 꺼내 쓸 수 있습니다"
                    className="w-full px-3 py-2.5 text-sm border border-slate-200 rounded-lg leading-relaxed" />
                ) : (
                  <div className="px-3 py-2.5 text-sm border border-slate-100 bg-slate-50 rounded-lg whitespace-pre-wrap leading-relaxed min-h-[80px] text-slate-600">
                    {r.detail || <span className="text-slate-300">적힌 내용이 없습니다</span>}
                  </div>
                )}
                {mine && <p className="text-[11px] text-slate-400 mt-1">칸 밖을 누르면 저장됩니다</p>}
              </div>

              {/* 댓글 */}
              <div className="pt-1">
                <label className="block text-xs font-bold text-slate-500 mb-2">
                  댓글 {comments.length > 0 && <span className="text-indigo-600">{comments.length}</span>}
                </label>
                <div className="space-y-2 mb-2">
                  {comments.map(c => (
                    <div key={c.id} className="rounded-lg bg-slate-50 px-3 py-2">
                      <div className="flex items-baseline gap-2">
                        <span className="text-xs font-bold text-slate-700">{c.author || '—'}</span>
                        <span className="text-[11px] text-slate-400">
                          {kst(c.created_at).slice(5, 16)}
                        </span>
                      </div>
                      <p className="text-sm text-slate-600 mt-0.5 whitespace-pre-wrap">{c.body}</p>
                    </div>
                  ))}
                  {!comments.length && (
                    <p className="text-xs text-slate-400">아직 댓글이 없습니다</p>
                  )}
                </div>
                <div className="flex gap-2">
                  <input value={cmtText} onChange={e => setCmtText(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter' && cmtText.trim()) cmtMut.mutate({ todoId: r.id, body: cmtText })
                    }}
                    placeholder="의견을 남기세요"
                    className="flex-1 px-3 py-2 text-sm border border-slate-200 rounded-lg" />
                  <button onClick={() => cmtText.trim() && cmtMut.mutate({ todoId: r.id, body: cmtText })}
                    disabled={!cmtText.trim() || cmtMut.isPending}
                    className="px-4 py-2 text-sm font-bold rounded-lg bg-indigo-600 text-white disabled:opacity-40">
                    등록
                  </button>
                </div>
              </div>
            </div>

            <div className={`px-5 py-3 border-t border-slate-100 items-center gap-2 ${isNote(r) ? 'hidden' : 'flex'}`}>
              <select value={r.status}
                onChange={e => patchMut.mutate({ id: r.id, patch: { status: e.target.value } })}
                className={`px-2.5 py-1.5 text-xs font-bold rounded-md border-0 cursor-pointer ${ST_CLS[r.status]}`}>
                {STATUS.map(x => <option key={x} value={x}>{x}</option>)}
              </select>
              <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-600">
                <input type="checkbox" checked={!!r.agenda}
                  onChange={e => patchMut.mutate({ id: r.id, patch: { agenda: e.target.checked } })} />
                주간회의 안건
              </label>
              {mine && (
                <button onClick={async () => {
                    if (await askDelete(r)) { delMut.mutate(r.id); setDetail(null) }
                  }}
                  className="ml-auto text-xs text-slate-400 hover:text-rose-500 px-2">삭제</button>
              )}
            </div>
          </div>
        </div>
        )
      })()}

      {draft && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div className="bg-white w-full max-w-lg rounded-2xl max-h-[88vh] overflow-y-auto"
            onClick={e => e.stopPropagation()}>
            <div className="px-4 py-3 border-b border-slate-100">
              <h3 className="text-base font-bold text-slate-800">{draft.id ? '할 일 수정' : '할 일 추가'}</h3>
            </div>
            <div className="p-4 space-y-3">
              {sched && <SchedFields draft={draft} setDraft={setDraft} rows={rows} myDept={myDept} remind={remindCol} repeatAuto={repeatAuto} />}
              <div data-todo-cat className={sched && draft.kind === 'note' ? 'hidden' : ''}>
                <label className="block text-xs font-bold text-slate-500 mb-1">대분류 <span className="font-normal text-slate-400">— 고르거나 직접 적기 · 달력 · 카톡에 [외근] 처럼 붙음</span></label>
                <div className="flex flex-wrap gap-1 mb-1.5">
                  {catOptions(rows).map((c) => (
                    <button key={c} type="button" data-todo-cat-btn={c}
                      onClick={() => setDraft(s => ({ ...s, tag: s.tag === c ? '' : c }))}
                      className={`h-7 px-2.5 rounded-full border text-[12px] font-bold ${draft.tag === c ? 'bg-[#6c5ce7] border-[#6c5ce7] text-white' : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'}`}>{c}</button>
                  ))}
                </div>
                <input value={draft.tag || ''}
                  onChange={e => setDraft(s => ({ ...s, tag: e.target.value }))}
                  placeholder="목록에 없으면 직접 적기 (예: 감사 · 설치) — 다음부터 버튼으로 나옴"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg" />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-500 mb-1">내용 {(draft.tag || '').trim() && draft.kind !== 'note' ? <span className="font-normal text-slate-400">— 연차 · 반차처럼 따로 없으면 비워 두세요</span> : '*'}</label>
                <input value={draft.title || ''} autoFocus
                  onChange={e => { setDraft(s => ({ ...s, title: e.target.value })); if (titleErr) setTitleErr('') }}
                  onKeyDown={e => { if (e.key === 'Enter') saveMut.mutate(draft) }}
                  placeholder="회의에서 언급할 내용" data-todo-title
                  className={`w-full px-3 py-2 text-sm border rounded-lg ${titleErr ? 'border-rose-400 ring-2 ring-rose-100' : 'border-slate-200'}`} />
                {titleErr && <p className="text-[11px] font-bold text-rose-600 mt-1" data-field-error="title">{titleErr}</p>}
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-500 mb-1">상세</label>
                <textarea value={draft.detail || ''} rows={3}
                  onChange={e => setDraft(s => ({ ...s, detail: e.target.value }))}
                  placeholder="배경·경과 등"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg" />
              </div>
              {/* 일정 · 특이사항은 담당자 · 상태가 없다 — 아래 칸을 숨긴다 (v4.197.0) */}
              <label className={`items-center gap-2 text-sm font-semibold text-slate-700 ${sched && draft.kind === 'note' ? 'hidden' : 'flex'}`}>
                <input type="checkbox" checked={!!draft.agenda}
                  onChange={e => setDraft(s => ({ ...s, agenda: e.target.checked }))} />
                주간회의 안건 <span className="font-normal text-slate-400 text-xs">(회의에서 다룰 것)</span>
              </label>
              <div className={`grid-cols-2 gap-3 ${sched && draft.kind === 'note' ? 'hidden' : 'grid'}`}>
                <div>
                  <label className="block text-xs font-bold text-slate-500 mb-1">담당자</label>
                  {/* 이름을 직접 치면 오타 · 직함 차이로 그 사람 화면에 안 떴다 → 포털 사용자 중에서 고른다 */}
                  {people.length ? (
                    <select data-todo-owner value={draft.owner_id_pick || people.find(p => p.name === (draft.owner || '').trim())?.id || (draft.owner?.trim() ? '__old' : '')}
                      onChange={e => {
                        const p = people.find(x => x.id === e.target.value)
                        setDraft(s => ({ ...s, owner_id_pick: p?.id || '', owner: p?.name || '' }))
                      }}
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg">
                      <option value="">(담당 없음)</option>
                      {draft.owner && !people.some(p => p.name === draft.owner.trim()) && (
                        <option value="__old" disabled>{draft.owner} (예전에 적은 이름 — 다시 골라 주세요)</option>
                      )}
                      {people.map(p => <option key={p.id} value={p.id}>{p.name}{p.id === me?.id ? ' (나)' : ''}</option>)}
                    </select>
                  ) : (
                    <input value={draft.owner || ''}
                      onChange={e => setDraft(s => ({ ...s, owner: e.target.value }))}
                      placeholder={me?.name || '이름'}
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg" />
                  )}
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-500 mb-1">기한</label>
                  <input type="date" value={draft.due_date || ''}
                    onChange={e => setDraft(s => ({ ...s, due_date: e.target.value }))}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg" />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-500 mb-1">상태</label>
                  <select value={draft.status || '대기'}
                    onChange={e => setDraft(s => ({ ...s, status: e.target.value }))}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg">
                    {STATUS.map(s => <option key={s} value={s}>{s}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-500 mb-1">우선순위</label>
                  <select value={draft.priority || '보통'}
                    onChange={e => setDraft(s => ({ ...s, priority: e.target.value }))}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg">
                    {PRIORITY.map(s => <option key={s} value={s}>{s}</option>)}
                  </select>
                </div>
              </div>
              {sched && draft.kind !== 'note' && <TimeRemind draft={draft} setDraft={setDraft} remind={remindCol} />}
              <PushWho draft={draft} ppl={pushPpl} myDept={myDept} me={me} people={people} />
              <div className="flex gap-2 pt-1">
                <button onClick={() => saveMut.mutate(draft)} disabled={saveMut.isPending}
                  className="flex-1 py-2.5 text-sm font-bold rounded-lg bg-indigo-600 text-white disabled:opacity-40">
                  {saveMut.isPending ? <span className="inline-flex items-center gap-1.5"><Spin />저장 중…</span> : '저장'}
                </button>
                <button onClick={() => closeDraft()}
                  className="flex-1 py-2.5 text-sm font-bold rounded-lg border border-slate-300 text-slate-600">
                  취소
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// 휴대폰 알림 — 이 일정 · 할 일 알림이 누구에게 가나 (v4.272.0). 알림 SQL 전(ppl=null)이면 안 보인다
function PushWho({ draft, ppl, myDept, me, people }) {
  if (!Array.isArray(ppl)) return null
  const on = (p) => p.devices > 0
  if (draft.kind === 'note') {
    const aud = noteAudience(ppl, draft.scope || 'dept', draft.id ? draft.dept : myDept).filter(p => p.id !== me?.id)
    if (!aud.length) return null
    const off = aud.filter(p => !on(p))
    return (
      <p data-push-who className="text-[11.5px] text-slate-500 break-keep">
        🔔 알림 받는 사람 <b className="text-slate-700">{aud.length - off.length}명</b>
        {off.length > 0 && <> · <span className="text-amber-700">안 켠 사람 {off.length}명 ({off.slice(0, 6).map(p => p.name).join(', ')}{off.length > 6 ? ' …' : ''})</span> — 따로 챙겨 주세요</>}
      </p>
    )
  }
  const oid = draft.owner_id_pick || people.find(p => p.name === (draft.owner || '').trim())?.id
  if (!oid || oid === me?.id) return null
  const p = ppl.find(x => x.id === oid)
  if (!p) return null
  return (
    <p data-push-who className="text-[11.5px] text-slate-500">
      🔔 {p.name}: {on(p) ? <b className="text-emerald-700">휴대폰 알림 켬</b> : <span className="text-amber-700">휴대폰 알림 안 켬 — 따로 알려 주세요</span>}
    </p>
  )
}

function PushPeopleModal({ ppl, onClose }) {
  const n = ppl.filter(p => p.devices > 0).length
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={onClose} data-push-ppl-modal>
      <div className="bg-white w-full max-w-lg rounded-2xl max-h-[85vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
        <div className="px-4 py-3 border-b border-slate-100 flex items-center">
          <h3 className="text-base font-bold text-slate-800">🔔 휴대폰 알림 켠 사람 {n} / {ppl.length}</h3>
          <button onClick={onClose} className="ml-auto text-slate-400 text-lg leading-none px-1">✕</button>
        </div>
        <p className="px-4 pt-3 text-xs text-slate-500 break-keep">안 켠 사람은 폰으로 포털을 열면 켜기 창이 뜹니다 (아이폰은 홈 화면에 추가한 뒤). 설정(⚙)에서도 켤 수 있습니다.</p>
        <table className="w-full text-sm mt-2">
          <thead><tr className="text-xs text-slate-500 text-left"><th className="px-4 py-1.5">이름</th><th className="px-2">부서</th><th className="px-2">알림</th><th className="px-2">기기</th><th className="px-4">마지막 받음</th></tr></thead>
          <tbody>
            {[...ppl].sort((a, b) => (b.devices > 0) - (a.devices > 0) || String(a.dept || '').localeCompare(String(b.dept || ''))).map(p => (
              <tr key={p.id} className="border-t border-slate-100">
                <td className="px-4 py-1.5 whitespace-nowrap">{p.name}</td>
                <td className="px-2 text-slate-500 whitespace-nowrap">{p.dept || '-'}</td>
                <td className={`px-2 font-bold whitespace-nowrap ${p.devices > 0 ? 'text-emerald-700' : 'text-slate-400'}`}>{p.devices > 0 ? '● 켬' : '○ 안 켬'}</td>
                <td className="px-2 text-slate-500 text-xs whitespace-nowrap">{p.platforms || '—'}</td>
                <td className="px-4 text-slate-500 text-xs whitespace-nowrap">{p.last_ok_at ? kstDT(p.last_ok_at) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
