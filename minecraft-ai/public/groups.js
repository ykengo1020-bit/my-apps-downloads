// ボット一覧ページとグループページ (ドラッグでチームを作る)
let groups = []
const GROUP_COLORS = ['#1bd96a', '#4f9cff', '#c78aff', '#ffa347', '#ff496e', '#ffc94a', '#2ed3c6', '#ff7ad9']
const MAX_MEMBERS = 4
const TASK_STATUS = {
  planning: ['分担を考え中…', 'var(--orange)', 'loader'],
  running: ['作業中', 'var(--accent)', 'play'],
  done: ['達成！', 'var(--accent)', 'trophy'],
  failed: ['失敗', 'var(--red)', 'alert'],
  stopped: ['中止', 'var(--muted)', 'stop']
}
const ROLE_STATUS = { working: ['作業中', 'play'], done: ['完了', 'check'], failed: ['失敗', 'alert'], stopped: ['中断', 'stop'], idle: ['待機', 'moon'] }

const isActiveTask = t => t && ['planning', 'running'].includes(t.status)
const groupOfBot = id => groups.find(g => g.members.includes(id))
const botById = id => bots.find(b => b.id === id)
const pageVisible = id => $('#page-' + id).classList.contains('active')

// ---------- 顔 (スキンがなければ頭文字) ----------
function avatar(b, px) {
  if (!b) return ''
  if (b.skin) return skinFace(b.username, px)
  let h = 0
  for (const c of b.username) h = (h * 31 + c.charCodeAt(0)) % 360
  return `<span class="av-fallback" style="width:${px}px;height:${px}px;font-size:${Math.round(px * .42)}px;--h:${h}">${esc(b.username[0].toUpperCase())}</span>`
}
const dotCls = st => st === 'connected' ? 'on' : st === 'connecting' ? 'wait' : ''

// ボットが今していること (短く)
function activity(id) {
  const st = botStates[id] || {}
  if (st.status === 'connecting') return '接続中…'
  if (st.status !== 'connected') return 'オフライン'
  if (st.build) return `建設中 ${st.build.done}/${st.build.total}`
  const g = st.goal
  if (g && isActiveTask(g)) {
    const cur = g.steps.find(x => x.current)
    return g.status === 'planning' ? `計画中: ${g.text}` : cur ? cur.text : g.text
  }
  if (st.aiBusy) return '考え中…'
  return MODE_NAMES[st.mode] || st.mode || '待機中'
}

// ================= ボットページ =================
function renderBotsPage() {
  if (!pageVisible('bots')) return
  $('#botCards').innerHTML = bots.map(b => {
    const st = botStates[b.id] || {}
    const g = groupOfBot(b.id)
    const role = st.group && st.group.role
    const on = st.status === 'connected'
    const hp = on ? Math.round(st.health / 20 * 100) : 0
    const food = on ? Math.round(st.food / 20 * 100) : 0
    const goal = st.goal && isActiveTask(st.goal) ? st.goal : null
    const done = goal ? goal.steps.filter(x => x.done).length : 0
    return `<article class="bcard ${on ? '' : 'off'}" data-bot="${esc(b.id)}" style="${g ? `--g:${esc(g.color)}` : ''}">
      <div class="bcard-top">
        <div class="bcard-av">${avatar(b, 56)}</div>
        <div class="bcard-id">
          <div class="bcard-name">${esc(b.username)}</div>
          <div class="bcard-status"><span class="dot ${dotCls(st.status)}"></span>${on ? '接続中' : st.status === 'connecting' ? '接続中…' : 'オフライン'}${b.autonomous ? ` <span class="chip chip-auto sm">${icon('spark', 'inline')}自立</span>` : ''}</div>
        </div>
        <button class="icon-btn" data-botmenu="${esc(b.id)}" title="メニュー" aria-label="メニュー">${icon('more')}</button>
      </div>
      ${g ? `<button class="gpill" data-open-group="${esc(g.id)}" style="--g:${esc(g.color)}"><span class="gp-dot"></span>${esc(g.name)}${role ? `<span class="gp-role">${esc(role)}</span>` : ''}</button>`
        : `<button class="gpill none" data-botmenu="${esc(b.id)}">${icon('plus', 'inline')}グループに入れる</button>`}
      <div class="bcard-vitals">
        <div class="vital hp" title="体力"><span style="width:${hp}%"></span></div>
        <div class="vital food" title="満腹度"><span style="width:${food}%"></span></div>
      </div>
      <div class="bcard-now">
        <span class="now-label">いま</span><span class="now-text">${esc(activity(b.id))}</span>
        ${goal && goal.steps.length ? `<div class="mini-progress"><span style="width:${Math.round(done / goal.steps.length * 100)}%"></span></div>` : ''}
      </div>
      <div class="bcard-actions">
        <button class="btn btn-sm ${st.status === 'disconnected' || !st.status ? 'btn-primary' : ''}" data-conn="${esc(b.id)}">${st.status === 'disconnected' || !st.status ? '接続' : '切断'}</button>
        <button class="btn btn-sm" data-open-bot="${esc(b.id)}">操作する${icon('right', 'inline')}</button>
      </div>
    </article>`
  }).join('') + `<button class="bcard add" id="botCardAdd">${icon('plus')}<span>ボットを追加</span></button>`
}

$('#botCards').addEventListener('click', ev => {
  const t = ev.target.closest('button')
  if (!t) return
  if (t.id === 'botCardAdd') return openAddBot()
  if (t.dataset.conn) {
    const st = botStates[t.dataset.conn] || {}
    socket.emit(st.status === 'disconnected' || !st.status ? 'bot:connect' : 'bot:disconnect', { botId: t.dataset.conn })
  }
  if (t.dataset.openBot) openBot(t.dataset.openBot)
  if (t.dataset.openGroup) openGroup(t.dataset.openGroup)
  if (t.dataset.botmenu) { ev.stopPropagation(); showBotMenu(t.dataset.botmenu, ev) }
})
$('#botCards').addEventListener('contextmenu', ev => {
  const c = ev.target.closest('.bcard[data-bot]')
  if (!c) return
  ev.preventDefault()
  showBotMenu(c.dataset.bot, ev)
})
$('#botsConnectAll').addEventListener('click', () => socket.emit('bots:connectAll'))
$('#botsAdd').addEventListener('click', () => openAddBot())

function goPage(name) { $(`.nav-item[data-page=${name}]`).click() }
function openBot(id) { selectBot(id); goPage('home') }
function openGroup(id) {
  const g = groups.find(x => x.id === id)
  if (g && g.collapsed) socket.emit('group:update', { id, collapsed: false })
  goPage('groups')
  setTimeout(() => {
    const el = document.querySelector(`.gsec[data-gid="${id}"]`)
    if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'start' }); el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 900) }
  }, 60)
}

// ホームの「グループ」チップ
function renderGroupChip(s) {
  const chip = $('#groupChip')
  const g = s && s.group
  chip.classList.toggle('hidden', !g)
  if (!g) return
  chip.style.setProperty('--g', g.color)
  chip.innerHTML = `<span class="gp-dot"></span>${esc(g.name)}${g.role ? ` · ${esc(g.role)}` : ''}`
  chip.onclick = () => openGroup(g.id)
}

// ================= グループページ =================
let structKey = ''
let dragBot = null
let editing = false
let pendingRename = null
let popGroup = null

function tileHtml(id, opts = {}) {
  const b = botById(id)
  if (!b) return ''
  const st = botStates[id] || {}
  const role = st.group && st.group.role
  return `<div class="tile ${st.status === 'connected' ? '' : 'off'}" draggable="true" data-bot="${esc(id)}" title="${esc(b.username)}: ${esc(activity(id))}">
    <div class="tile-av">${avatar(b, 48)}<span class="dot ${dotCls(st.status)}"></span>${opts.leader ? `<span class="tile-crown" title="リーダー (チームの代表として話します)">${icon('crown')}</span>` : ''}</div>
    <div class="tile-name">${esc(b.username)}</div>
    <div class="tile-sub">${esc(role || activity(id))}</div>
  </div>`
}

function renderGroupsPage(force) {
  if (!pageVisible('groups')) return
  const key = JSON.stringify([groups.map(g => [g.id, g.name, g.color, g.collapsed]), bots.map(b => [b.id, b.username])])
  if ((key !== structKey || force) && !editing && !dragBot) {
    structKey = key
    buildGroupList()
  }
  if (!dragBot) renderTiles()
  groups.forEach(renderGroupLive)
}

function buildGroupList() {
  const list = $('#groupList')
  if (!groups.length) {
    list.innerHTML = `<div class="gempty">
      <div class="gempty-art">${bots.slice(0, 3).map(b => avatar(b, 40)).join('')}</div>
      <div><b>まだグループがありません</b><p class="muted small">上のボットを別のボットの上にドラッグするか、「新しいグループ」から作れます。<br>2〜3人のチームにすると、木・石・食料のように分担して集めてくれます。</p></div>
      <button class="btn btn-primary" data-gnew>${icon('plus', 'inline')}新しいグループ</button>
    </div>`
    return
  }
  list.innerHTML = groups.map(g => `
    <section class="gsec ${g.collapsed ? 'collapsed' : ''} ${popGroup === g.id ? 'pop' : ''}" data-gid="${esc(g.id)}" data-drop="group" style="--g:${esc(g.color)}">
      <header class="ghead">
        <button class="chev" data-gtoggle title="${g.collapsed ? '開く' : 'たたむ'}" aria-expanded="${!g.collapsed}">${icon('chevron')}</button>
        <span class="gdot"></span>
        <h2 class="gname" data-grename title="ダブルクリックで名前を変える">${esc(g.name)}</h2>
        <span class="gcount" data-live="count"></span>
        <span class="gstate" data-live="state"></span>
        <div class="gface-stack" data-live="faces"></div>
        <div class="ghead-actions">
          <button class="btn btn-sm" data-gconnect>${icon('plug', 'inline')}全員接続</button>
          <button class="icon-btn" data-gmenu title="メニュー" aria-label="グループのメニュー">${icon('more')}</button>
        </div>
      </header>
      <div class="gbody">
        <div class="tiles gtiles" data-live="tiles"></div>
        <div class="gwork">
          <div class="gpanel gtask">
            <div class="gpanel-title">${icon('target', 'inline')}チームへの指示</div>
            <form class="gform" data-gstart>
              <input name="text" placeholder="例: 家を建てるための木と石を集める" autocomplete="off" list="teamIdeas">
              <button class="btn btn-primary" data-live="startBtn">開始</button>
              <button type="button" class="btn btn-danger hidden" data-gstop data-live="stopBtn">中止</button>
            </form>
            <div class="gtask-body" data-live="task"></div>
          </div>
          <div class="gpanel gboard">
            <div class="gpanel-title">${icon('note', 'inline')}チームメモ <span class="muted small">みんなで共有している情報</span></div>
            <div class="board-feed" data-live="board"></div>
            <form class="board-form" data-gnote>
              <input name="text" placeholder="チームに伝える (例: 拠点は (100, 64, -20))" autocomplete="off">
              <button class="icon-btn" title="送る" aria-label="送る">${icon('send')}</button>
            </form>
          </div>
        </div>
        <div class="gstock" data-live="stock"></div>
      </div>
    </section>`).join('')
  popGroup = null
  if (pendingRename && groups.some(g => g.id === pendingRename)) {
    const id = pendingRename
    pendingRename = null
    setTimeout(() => startRename(id), 30)
  }
}

function renderTiles() {
  const free = bots.filter(b => !groupOfBot(b.id))
  $('#trayTiles').innerHTML = free.length
    ? free.map(b => tileHtml(b.id)).join('')
    : `<div class="tray-empty muted small">${icon('check', 'inline')}全員どこかのグループに入っています</div>`
  $('#tray').classList.toggle('empty', !free.length)
  for (const g of groups) {
    const el = document.querySelector(`.gsec[data-gid="${g.id}"] [data-live=tiles]`)
    if (!el) continue
    const online = g.members.filter(id => (botStates[id] || {}).status === 'connected')
    el.innerHTML = g.members.map(id => tileHtml(id, { leader: id === online[0] })).join('') +
      (g.members.length < MAX_MEMBERS ? `<div class="tile ghost">${icon('plus')}<span>${g.members.length < 2 ? 'ボットを<br>ドラッグ' : 'ここに<br>追加'}</span></div>` : '')
  }
}

function setLive(sec, name, html) {
  const el = sec.querySelector(`[data-live=${name}]`)
  if (el && el.dataset.html !== html) { el.dataset.html = html; el.innerHTML = html }
  return el
}

function renderGroupLive(g) {
  const sec = document.querySelector(`.gsec[data-gid="${g.id}"]`)
  if (!sec) return
  const t = g.task
  const active = isActiveTask(t)
  const online = g.members.filter(id => (botStates[id] || {}).status === 'connected').length
  setLive(sec, 'count', `${g.members.length}人${g.members.length ? ` · 接続 ${online}` : ''}`)
  const [label, color, ic] = t ? TASK_STATUS[t.status] || [] : []
  setLive(sec, 'state', t ? `<span class="gstate-chip" style="--c:${color}">${icon(ic, 'inline' + (t.status === 'planning' ? ' spin' : ''))}${label}</span>` : '')
  setLive(sec, 'faces', g.collapsed ? g.members.map(id => avatar(botById(id), 24)).join('') : '')
  sec.querySelector('[data-live=stopBtn]').classList.toggle('hidden', !active)
  sec.querySelector('[data-live=startBtn]').textContent = active ? '変更' : '開始'
  sec.querySelector('[data-gconnect]').innerHTML = online < g.members.length || !g.members.length ? `${icon('plug', 'inline')}全員接続` : `${icon('logout', 'inline')}全員切断`
  sec.querySelector('[data-gconnect]').dataset.on = online < g.members.length || !g.members.length ? '1' : ''

  // 指示と役割
  let taskHtml
  if (!t) {
    taskHtml = `<p class="muted small gtask-empty">指示を出すと、AIがメンバーの持ち物や道具を見て役割を分け、全員が同時に動きます。<br>ゲーム内では <code>!team ${esc(g.name)} 指示</code> でも出せます。</p>`
  } else {
    const roles = Object.entries(t.roles || {})
    taskHtml = `<div class="gtask-head"><b>「${esc(t.text)}」</b><span class="muted small">分担 ${t.round}/${t.maxRounds}</span></div>
      ${t.plan ? `<div class="gplan">${icon('info', 'inline')}${esc(t.plan)}</div>` : ''}
      ${roles.length ? `<ul class="roles">${roles.map(([id, r]) => {
        const st = botStates[id] || {}
        const goal = st.goal && st.goal.group === g.id ? st.goal : null
        const steps = goal ? goal.steps : []
        const done = steps.filter(x => x.done).length
        const cur = steps.find(x => x.current)
        const [rl, ricon] = ROLE_STATUS[r.status] || ['', 'info']
        return `<li class="role r-${r.status}">
          <span class="role-av">${avatar(botById(id), 28)}</span>
          <div class="role-main">
            <div class="role-top"><b>${esc(r.name)}</b><span class="role-tag">${esc(r.role)}</span><span class="role-st">${icon(ricon, 'inline')}${rl}</span></div>
            <div class="role-goal">${r.goal ? esc(r.goal) : '<span class="muted">今回はやることなし</span>'}</div>
            ${r.status === 'working' && steps.length ? `<div class="role-step">${cur ? esc(cur.text) : '計画中…'} <span class="muted">${done}/${steps.length}</span></div><div class="mini-progress"><span style="width:${Math.round(done / steps.length * 100)}%"></span></div>` : ''}
            ${r.reason && r.status !== 'done' ? `<div class="role-reason">${esc(r.reason)}</div>` : ''}
          </div>
        </li>`
      }).join('')}</ul>` : `<div class="muted small">${icon('loader', 'inline spin')}AIがメンバーを見て分担を考えています…</div>`}
      ${t.reason && !active ? `<div class="goal-note">理由: ${esc(t.reason)}</div>` : ''}
      ${!active ? `<button class="link-btn" data-gclear>表示を消す</button>` : ''}`
  }
  setLive(sec, 'task', taskHtml)

  // チームメモ
  const feed = sec.querySelector('[data-live=board]')
  const atBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 30
  const boardHtml = g.board.length ? g.board.map(n => `<div class="bnote k-${esc(n.kind)}"><span class="bn-time">${fmtTime(n.time)}</span><b class="bn-from">${esc(n.from)}</b><span class="bn-text">${esc(n.text)}</span></div>`).join('')
    : '<div class="muted small board-empty">ボットが見つけた資源の場所や、作った物、困っていることがここに集まります。</div>'
  if (setLive(sec, 'board', boardHtml) && atBottom) feed.scrollTop = feed.scrollHeight

  // チームの持ち物 (全員の合計)
  const totals = {}
  for (const id of g.members) for (const it of ((botStates[id] || {}).inventory || []).filter(Boolean)) totals[it.name] = (totals[it.name] || 0) + it.count
  const items = Object.entries(totals).sort((a, b) => b[1] - a[1])
  requestIcons(items.slice(0, 40).map(x => x[0]))
  setLive(sec, 'stock', items.length ? `<div class="gpanel-title">${icon('box', 'inline')}チームの持ち物 <span class="muted small">全員の合計 · ${items.length}種類</span></div>
    <div class="stock-row">${items.slice(0, 40).map(([n, c]) => `<span class="stock-item" title="${esc(jaNames[n] || n)} ×${c}">${iconHtml(n, 'sm')}<b>${c}</b></span>`).join('')}</div>` : '')
}

function onIconsLoaded() { if (pageVisible('groups')) groups.forEach(g => { const s = document.querySelector(`.gsec[data-gid="${g.id}"] [data-live=stock]`); if (s) s.dataset.html = '' ; renderGroupLive(g) }) }

// ---------- グループページの操作 ----------
const pg = $('#page-groups')
pg.addEventListener('click', ev => {
  const t = ev.target.closest('button, [data-grename]')
  if (!t) return
  const sec = t.closest('.gsec')
  const id = sec && sec.dataset.gid
  if (t.matches('[data-gnew]') || t.id === 'groupNewBtn') return openGroupModal()
  if (!id) return
  const g = groups.find(x => x.id === id)
  if (t.matches('[data-gtoggle]')) socket.emit('group:update', { id, collapsed: !g.collapsed })
  if (t.matches('[data-gconnect]')) socket.emit('group:connect', { id, on: !!t.dataset.on })
  if (t.matches('[data-gstop]')) socket.emit('group:stop', { id })
  if (t.matches('[data-gclear]')) socket.emit('group:clear', { id })
  if (t.matches('[data-gmenu]')) { ev.stopPropagation(); showGroupMenu(id, ev) }
})
pg.addEventListener('dblclick', ev => {
  const n = ev.target.closest('[data-grename]')
  if (n) startRename(n.closest('.gsec').dataset.gid)
})
pg.addEventListener('submit', ev => {
  const f = ev.target
  const id = f.closest('.gsec') && f.closest('.gsec').dataset.gid
  if (!id) return
  ev.preventDefault()
  const text = f.text.value.trim()
  if (!text) return f.text.focus()
  if (f.matches('[data-gnote]')) {
    socket.emit('group:note', { id, text })
    f.text.value = ''
    return
  }
  const g = groups.find(x => x.id === id)
  if (!g.members.some(m => (botStates[m] || {}).status === 'connected')) return toast('先にメンバーを接続してください', 'error')
  socket.emit('group:start', { id, text }, res => {
    if (!res.ok) return toast(res.error, 'error')
    toast(`チーム「${g.name}」に指示しました。分担を考えています…`)
    f.text.value = ''
  })
})
pg.addEventListener('contextmenu', ev => {
  const tile = ev.target.closest('.tile[data-bot]')
  if (tile) { ev.preventDefault(); return showBotMenu(tile.dataset.bot, ev) }
  const head = ev.target.closest('.ghead')
  if (head) { ev.preventDefault(); showGroupMenu(head.closest('.gsec').dataset.gid, ev) }
})
pg.addEventListener('focusin', ev => { if (ev.target.matches('input')) editing = true })
pg.addEventListener('focusout', ev => { if (ev.target.matches('input')) { editing = false; setTimeout(() => renderGroupsPage(), 0) } })
$('#groupNewBtn').addEventListener('click', () => openGroupModal())

// 名前をその場で変える
function startRename(id) {
  const sec = document.querySelector(`.gsec[data-gid="${id}"]`)
  const g = groups.find(x => x.id === id)
  if (!sec || !g) return
  const h = sec.querySelector('.gname')
  const input = document.createElement('input')
  input.className = 'gname-input'
  input.value = g.name
  input.maxLength = 24
  h.replaceWith(input)
  editing = true
  input.focus(); input.select()
  let done = false
  const finish = save => {
    if (done) return
    done = true
    editing = false
    const name = input.value.trim()
    if (save && name && name !== g.name) socket.emit('group:update', { id, name }, res => { if (!res.ok) toast(res.error, 'error') })
    structKey = ''
    renderGroupsPage(true)
  }
  input.addEventListener('keydown', e => { if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false) })
  input.addEventListener('blur', () => finish(true))
}

// ---------- ドラッグ & ドロップ ----------
function dropTarget(ev) {
  const tile = ev.target.closest('.tile[data-bot]')
  if (tile && tile.dataset.bot !== dragBot) {
    const other = groupOfBot(tile.dataset.bot)
    if (!other) return { kind: 'merge', el: tile, bot: tile.dataset.bot }
  }
  const sec = ev.target.closest('.gsec')
  if (sec) return { kind: 'group', el: sec, id: sec.dataset.gid }
  if (ev.target.closest('#newDrop')) return { kind: 'new', el: $('#newDrop') }
  if (ev.target.closest('#tray')) return { kind: 'none', el: $('#tray') }
  return null
}
function clearDropMarks() { $$('.drop-ok, .drop-no, .merge-target').forEach(x => x.classList.remove('drop-ok', 'drop-no', 'merge-target')) }

pg.addEventListener('dragstart', ev => {
  const tile = ev.target.closest('.tile[data-bot]')
  if (!tile) return
  dragBot = tile.dataset.bot
  ev.dataTransfer.effectAllowed = 'move'
  ev.dataTransfer.setData('text/plain', dragBot)
  requestAnimationFrame(() => { tile.classList.add('lifted'); document.body.classList.add('dragging-bot') })
})
pg.addEventListener('dragover', ev => {
  if (!dragBot) return
  const t = dropTarget(ev)
  clearDropMarks()
  if (!t) return
  ev.preventDefault()
  const from = groupOfBot(dragBot)
  if (t.kind === 'group') {
    const g = groups.find(x => x.id === t.id)
    const same = from && from.id === t.id
    t.el.classList.add(!same && g.members.length >= MAX_MEMBERS ? 'drop-no' : 'drop-ok')
  } else if (t.kind === 'merge') t.el.classList.add('merge-target')
  else if (t.kind === 'none' && !from) return
  else t.el.classList.add('drop-ok')
  ev.dataTransfer.dropEffect = 'move'
})
pg.addEventListener('drop', ev => {
  if (!dragBot) return
  ev.preventDefault()
  const t = dropTarget(ev)
  const bot = dragBot
  endDrag()
  if (!t) return
  const from = groupOfBot(bot)
  const done = res => { if (res && !res.ok) toast(res.error, 'error') }
  if (t.kind === 'merge') {
    const a = botById(t.bot), b = botById(bot)
    createGroup({ members: [t.bot, bot], name: suggestName([a, b]) }, true)
  } else if (t.kind === 'group') {
    if (from && from.id === t.id) return
    const g = groups.find(x => x.id === t.id)
    if (g.members.length >= MAX_MEMBERS) return toast(`1つのグループは${MAX_MEMBERS}人までです`, 'error')
    socket.emit('group:move', { botId: bot, groupId: t.id }, done)
  } else if (t.kind === 'new') {
    createGroup({ members: [bot] }, true)
  } else if (t.kind === 'none' && from) {
    socket.emit('group:move', { botId: bot, groupId: null }, done)
  }
})
pg.addEventListener('dragend', endDrag)
function endDrag() {
  dragBot = null
  clearDropMarks()
  document.body.classList.remove('dragging-bot')
  $$('.tile.lifted').forEach(x => x.classList.remove('lifted'))
  renderGroupsPage()
}

function suggestName(list) {
  const base = 'チーム'
  let i = groups.length + 1
  while (groups.some(g => g.name === base + i)) i++
  return base + i
}

function createGroup(data, rename) {
  socket.emit('group:create', data, res => {
    if (!res.ok) return toast(res.error, 'error')
    popGroup = res.id
    if (rename) pendingRename = res.id
    structKey = ''
    if (!pageVisible('groups')) openGroup(res.id)
    else scheduleRender()
  })
}

// ---------- 右クリックメニュー ----------
const ctx = $('#ctxMenu')
function showMenu(ev, html, bind) {
  ctx.innerHTML = html
  ctx.classList.remove('hidden')
  const r = ctx.getBoundingClientRect()
  ctx.style.left = Math.min(ev.clientX, innerWidth - r.width - 8) + 'px'
  ctx.style.top = Math.min(ev.clientY, innerHeight - r.height - 8) + 'px'
  ctx.querySelectorAll('[data-act]').forEach(b => b.addEventListener('click', e => { e.stopPropagation(); hideMenu(); bind(b.dataset.act, b.dataset.arg) }))
  const first = ctx.querySelector('button'); if (first) first.focus({ preventScroll: true })
}
function hideMenu() { ctx.classList.add('hidden') }
document.addEventListener('click', ev => { if (!ev.target.closest('#ctxMenu')) hideMenu() })
document.addEventListener('keydown', ev => { if (ev.key === 'Escape') { hideMenu(); closeModals() } })
window.addEventListener('blur', hideMenu)

function showBotMenu(id, ev) {
  const b = botById(id)
  if (!b) return
  const cur = groupOfBot(id)
  const others = groups.filter(g => !cur || g.id !== cur.id)
  const st = botStates[id] || {}
  showMenu(ev, `<div class="ctx-title">${avatar(b, 20)}${esc(b.username)}</div>
    <button data-act="open">${icon('home')}操作する</button>
    <button data-act="conn">${icon('plug')}${st.status === 'disconnected' || !st.status ? '接続する' : '切断する'}</button>
    <div class="ctx-sep"></div>
    <div class="ctx-label">グループに移動</div>
    ${others.map(g => `<button data-act="move" data-arg="${esc(g.id)}" ${g.members.length >= MAX_MEMBERS ? 'disabled' : ''}><span class="cdot" style="--g:${esc(g.color)}"></span>${esc(g.name)}<span class="ctx-hint">${g.members.length}人</span></button>`).join('')}
    <button data-act="new">${icon('plus')}新しいグループを作る</button>
    ${cur ? `<button data-act="leave" class="danger">${icon('logout')}「${esc(cur.name)}」から外す</button>` : ''}
    <div class="ctx-sep"></div>
    <button data-act="edit">${icon('edit')}名前・性格・スキン</button>`, (act, arg) => {
    if (act === 'open') openBot(id)
    if (act === 'conn') socket.emit(st.status === 'disconnected' || !st.status ? 'bot:connect' : 'bot:disconnect', { botId: id })
    if (act === 'move') socket.emit('group:move', { botId: id, groupId: arg }, res => { if (!res.ok) toast(res.error, 'error') })
    if (act === 'new') openGroupModal([id])
    if (act === 'leave') socket.emit('group:move', { botId: id, groupId: null })
    if (act === 'edit') goPage('settings')
  })
}

function showGroupMenu(id, ev) {
  const g = groups.find(x => x.id === id)
  if (!g) return
  showMenu(ev, `<div class="ctx-title"><span class="cdot" style="--g:${esc(g.color)}"></span>${esc(g.name)}</div>
    <button data-act="rename">${icon('edit')}名前を変える</button>
    <div class="ctx-label">色</div>
    <div class="ctx-colors">${GROUP_COLORS.map(c => `<button data-act="color" data-arg="${c}" class="sw ${c === g.color ? 'on' : ''}" style="--g:${c}" aria-label="色 ${c}"></button>`).join('')}</div>
    <div class="ctx-sep"></div>
    <button data-act="connect">${icon('plug')}全員接続</button>
    <button data-act="disconnect">${icon('logout')}全員切断</button>
    <button data-act="add">${icon('plus')}メンバーを選ぶ</button>
    <div class="ctx-sep"></div>
    <button data-act="delete" class="danger">${icon('trash')}グループを解散</button>`, (act, arg) => {
    if (act === 'rename') { if (g.collapsed) socket.emit('group:update', { id, collapsed: false }); setTimeout(() => startRename(id), 80) }
    if (act === 'color') socket.emit('group:update', { id, color: arg })
    if (act === 'connect') socket.emit('group:connect', { id, on: true })
    if (act === 'disconnect') socket.emit('group:connect', { id, on: false })
    if (act === 'add') openGroupModal(null, g)
    if (act === 'delete' && confirm(`「${g.name}」を解散しますか？ (ボットは消えません)`)) socket.emit('group:delete', { id })
  })
}

// ---------- グループを作るダイアログ ----------
let gm = { members: [], color: GROUP_COLORS[0], edit: null }
function openGroupModal(preselect, editGroup) {
  hideMenu()
  gm = editGroup
    ? { members: [...editGroup.members], color: editGroup.color, edit: editGroup.id }
    : { members: preselect || [], color: GROUP_COLORS[groups.length % GROUP_COLORS.length], edit: null }
  $('#gmName').value = editGroup ? editGroup.name : suggestName()
  $('#gmCreate').textContent = editGroup ? '保存する' : 'グループを作る'
  $('#gmColors').innerHTML = GROUP_COLORS.map(c => `<button type="button" class="sw" data-c="${c}" style="--g:${c}" aria-label="色 ${c}"></button>`).join('')
  renderGroupModal()
  $('#groupModal').classList.remove('hidden')
  setTimeout(() => { $('#gmName').focus(); $('#gmName').select() }, 30)
}
function renderGroupModal() {
  const box = $('#groupForm')
  box.style.setProperty('--g', gm.color)
  $$('#gmColors .sw').forEach(s => s.classList.toggle('on', s.dataset.c === gm.color))
  $('#gmPName').textContent = $('#gmName').value.trim() || '名前なし'
  $('#gmPCount').textContent = gm.members.length ? `${gm.members.length}人 · ${gm.members.map(id => (botById(id) || {}).username).join('、')}` : 'メンバーを選んでください'
  $('#gmStack').innerHTML = gm.members.length ? gm.members.map(id => avatar(botById(id), 40)).join('') : `<span class="gm-empty">${icon('users')}</span>`
  $('#gmPick').innerHTML = bots.map(b => {
    const on = gm.members.includes(b.id)
    const other = groupOfBot(b.id)
    const moving = other && other.id !== gm.edit
    return `<button type="button" class="pick ${on ? 'on' : ''}" data-id="${esc(b.id)}" aria-pressed="${on}">
      ${avatar(b, 36)}<span class="pick-name">${esc(b.username)}</span>
      ${moving ? `<span class="pick-note" style="--g:${esc(other.color)}">${esc(other.name)}から移動</span>` : ''}
      <span class="pick-check">${icon('check')}</span>
    </button>`
  }).join('')
  $('#gmCreate').disabled = !$('#gmName').value.trim()
}
$('#gmName').addEventListener('input', renderGroupModal)
$('#gmColors').addEventListener('click', ev => { const s = ev.target.closest('.sw'); if (s) { gm.color = s.dataset.c; renderGroupModal() } })
$('#gmPick').addEventListener('click', ev => {
  const p = ev.target.closest('.pick')
  if (!p) return
  const id = p.dataset.id
  if (gm.members.includes(id)) gm.members = gm.members.filter(x => x !== id)
  else if (gm.members.length >= MAX_MEMBERS) return toast(`1つのグループは${MAX_MEMBERS}人までです`, 'error')
  else gm.members.push(id)
  renderGroupModal()
})
$('#gmCancel').addEventListener('click', closeModals)
$('#groupForm').addEventListener('submit', ev => {
  ev.preventDefault()
  const name = $('#gmName').value.trim()
  if (!name) return
  if (gm.edit) {
    const g = groups.find(x => x.id === gm.edit)
    const id = gm.edit
    socket.emit('group:update', { id, name, color: gm.color }, res => {
      if (!res.ok) return toast(res.error, 'error')
      g.members.filter(m => !gm.members.includes(m)).forEach(m => socket.emit('group:move', { botId: m, groupId: null }))
      gm.members.filter(m => !g.members.includes(m)).forEach(m => socket.emit('group:move', { botId: m, groupId: id }, r => { if (!r.ok) toast(r.error, 'error') }))
      closeModals()
    })
    return
  }
  createGroup({ name, color: gm.color, members: gm.members })
  closeModals()
  toast(`グループ「${name}」を作りました`)
})

// ---------- ボットを追加ダイアログ ----------
function openAddBot() {
  $('#abName').value = ''
  $('#abPers').value = ''
  $('#abGroup').innerHTML = '<option value="">入れない</option>' + groups.filter(g => g.members.length < MAX_MEMBERS).map(g => `<option value="${esc(g.id)}">${esc(g.name)}</option>`).join('')
  $('#addBotModal').classList.remove('hidden')
  setTimeout(() => $('#abName').focus(), 30)
}
$('#abCancel').addEventListener('click', closeModals)
$('#addBotForm').addEventListener('submit', ev => {
  ev.preventDefault()
  const username = $('#abName').value.trim()
  if (!/^[A-Za-z0-9_]{3,16}$/.test(username)) return toast('名前は英数字と _ で3〜16文字にしてください', 'error')
  if (bots.some(b => b.username.toLowerCase() === username.toLowerCase())) return toast('同じ名前のボットがいます', 'error')
  const groupId = $('#abGroup').value
  const list = bots.map(b => ({ id: b.id, username: b.username, personality: b.personality, autonomous: b.autonomous }))
  list.push({ username, personality: $('#abPers').value.trim() })
  socket.emit('config:save', { bots: list }, res => {
    if (!res.ok) return toast(res.error, 'error')
    closeModals()
    toast(`${username} を追加しました`)
    if (groupId) pendingJoin = { username, groupId }
  })
})
let pendingJoin = null

function closeModals() { $$('#groupModal, #addBotModal').forEach(m => m.classList.add('hidden')) }
$$('#groupModal, #addBotModal').forEach(m => m.addEventListener('mousedown', ev => { if (ev.target === m) closeModals() }))

// ================= 更新 =================
let raf = 0
function scheduleRender() {
  if (raf) return
  raf = requestAnimationFrame(() => {
    raf = 0
    renderBotsPage()
    renderGroupsPage()
  })
}
socket.on('init', d => { groups = d.groups || []; structKey = ''; scheduleRender() })
socket.on('groups', list => {
  groups = list
  scheduleRender()
  renderBotBar()
})
socket.on('bots', list => {
  if (pendingJoin) {
    const b = list.find(x => x.username.toLowerCase() === pendingJoin.username.toLowerCase())
    if (b) socket.emit('group:move', { botId: b.id, groupId: pendingJoin.groupId })
    pendingJoin = null
  }
  scheduleRender()
})
socket.on('state', scheduleRender)
$$('.nav-item').forEach(b => b.addEventListener('click', () => { structKey = ''; hideMenu(); scheduleRender() }))

// アイデアの候補
const dl = document.createElement('datalist')
dl.id = 'teamIdeas'
dl.innerHTML = ['原木を64個と丸石を64個集める', '全員分の石の道具をそろえる', '鉄を16個集めて鉄の道具を作る', '食料を集めて全員に配る', '「豪華なお城」の材料を集める']
  .map(x => `<option value="${x}">`).join('')
document.body.appendChild(dl)
