// デスクトップアプリの中で開いているときは、上にタイトルバーを出す
if (window.desktopApp && window.desktopApp.isApp) document.body.classList.add('app-mode')
/* Minecraft AI コントロールパネル */
const socket = io()
const $ = s => document.querySelector(s)
const $$ = s => [...document.querySelectorAll(s)]

let state = { status: 'disconnected' }
let config = null
let bots = []          // [{id, username, personality}]
const botStates = {}   // id -> state
const botLogs = {}     // id -> [entry]
let selectedId = null
let jaNames = {}
let skinVer = Date.now()
// スキン画像から顔 (8×8 + 帽子の層) を切り出して表示する
function skinFace(name, px) {
  const url = `/skin/${encodeURIComponent(name)}.png?v=${skinVer}`
  const s = px / 8
  const layer = x => `background-image:url('${url}');background-size:${64 * s}px auto;background-position:${-x * s}px ${-8 * s}px`
  return `<span class="skin-face" style="width:${px}px;height:${px}px"><i style="${layer(8)}"></i><i style="${layer(40)}"></i></span>`
}
let hasIcons = false
fetch('/lang.json').then(r => r.json()).then(d => { jaNames = d.names || {}; hasIcons = d.icons; invKey = ''; renderInventory(state.status === 'connected' ? state : null) }).catch(() => {})
const itemLabel = it => jaNames[it.name] || it.displayName

// ---------- アイテムの絵 (平らな絵 or 立体ブロック) ----------
const iconInfo = {}
let iconFetching = false
function requestIcons(names) {
  const need = [...new Set(names)].filter(n => n && !(n in iconInfo))
  if (!need.length || iconFetching || !hasIcons) return
  iconFetching = true
  fetch('/icons?names=' + need.join(',')).then(r => r.json()).then(map => {
    Object.assign(iconInfo, map)
    need.forEach(n => { if (!(n in iconInfo)) iconInfo[n] = null })
  }).catch(() => need.forEach(n => { iconInfo[n] = null })).finally(() => {
    iconFetching = false
    invKey = ''
    renderInventory(state.status === 'connected' ? state : null)
    if (typeof renderBpDetail === 'function' && bpSel) renderBpDetail()
    if (typeof onIconsLoaded === 'function') onIconsLoaded()
  })
}
function iconHtml(name, size = 'md') {
  const info = iconInfo[name]
  if (info === undefined && hasIcons) return `<span class="ico ico-${size} ico-wait"></span>`
  if (!info) return `<span class="ico ico-${size} ico-fallback" style="background:${itemColor(name)}">${esc(abbr(name))}</span>`
  if (info.kind === 'flat') return `<img class="ico ico-${size} ico-flat" src="/tex/${info.src}.png" alt="">`
  const face = (cls, src) => `<i class="f ${cls}" style="background-image:url(/tex/${src}.png)"></i>`
  return `<span class="ico ico-${size} ico-cube ${info.tint ? 'tint-' + info.tint : ''} ${info.half ? 'half' : ''}"><span class="cb">${face('top', info.top)}${face('left', info.left)}${face('right', info.right)}</span></span>`
}
try { selectedId = localStorage.getItem('mcai.selected') } catch (_) {}
let providers = {}
let logFilter = 'all'
let chatMode = 'instruct'
const logEntries = []

const MODE_NAMES = {
  idle: '待機中', follow: '追従中', come: '移動中', goto: '移動中', collect: '採集中',
  attack: '戦闘中', guard: '護衛中', give: '受け渡し中', sleep: '就寝中', craft: 'クラフト中'
}
const DIM_NAMES = { overworld: 'オーバーワールド', the_nether: 'ネザー', the_end: 'エンド' }

// ---------------- 便利関数 ----------------
function toast(text, type = 'ok') {
  const el = document.createElement('div')
  el.className = 'toast ' + type
  el.textContent = text
  $('#toasts').appendChild(el)
  setTimeout(() => el.remove(), 3500)
}
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const fmtTime = t => new Date(t).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })

function itemColor(name) {
  const fixed = [
    ['diamond', '#5fe0d8'], ['emerald', '#47d16b'], ['gold', '#f2cc4b'], ['iron', '#d9d9d9'], ['netherite', '#6b5f5f'],
    ['copper', '#d98a5f'], ['coal', '#55585a'], ['redstone', '#e04343'], ['lapis', '#3f62d8'],
    ['log', '#9b7247'], ['planks', '#c49a62'], ['wood', '#9b7247'], ['stone', '#9aa0a3'], ['cobble', '#8a8f92'],
    ['dirt', '#8b6343'], ['grass', '#6cbf4b'], ['sand', '#e6d59a'], ['leaves', '#4f9a3c'], ['wool', '#eeeeee'],
    ['bread', '#d7a85a'], ['beef', '#c75050'], ['pork', '#e89a9a'], ['apple', '#e64a4a'], ['carrot', '#f08c2a'],
    ['torch', '#f5c542'], ['stick', '#b0864f'], ['glass', '#bfe6f0'], ['water', '#4a7ce0'], ['lava', '#ef7a2a']
  ]
  for (const [k, c] of fixed) if (name.includes(k)) return c
  let h = 0
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) % 360
  return `hsl(${h} 45% 62%)`
}
function abbr(name) {
  const parts = name.split('_').filter(w => !['block', 'of', 'the'].includes(w))
  if (parts.length === 1) return parts[0].slice(0, 3)
  return parts.slice(0, 3).map(p => p[0]).join('')
}

// ---------------- ページ切り替え ----------------
$$('.nav-item').forEach(b => b.addEventListener('click', () => {
  $$('.nav-item').forEach(x => x.classList.toggle('active', x === b))
  $$('.page').forEach(p => p.classList.toggle('active', p.id === 'page-' + b.dataset.page))
  hideItemMenu()
}))

// ---------------- 接続 ----------------
$('#connectBtn').addEventListener('click', () => {
  if (state.status === 'disconnected') socket.emit('bot:connect', { botId: selectedId })
  else socket.emit('bot:disconnect', { botId: selectedId })
})
$('#connectAllBtn').addEventListener('click', () => socket.emit('bots:connectAll'))
$('#disconnectAllBtn').addEventListener('click', () => socket.emit('bots:disconnectAll'))

function selectBot(id) {
  if (!bots.some(b => b.id === id)) id = bots[0] && bots[0].id
  selectedId = id
  try { localStorage.setItem('mcai.selected', id) } catch (_) {}
  $('#log').innerHTML = ''
  ;(botLogs[id] || []).forEach(e => renderLog(e))
  $('#log').scrollTop = $('#log').scrollHeight
  invKey = ''
  renderBotBar()
  renderState(botStates[id])
}

function renderBotBar() {
  const dotCls = st => st === 'connected' ? 'on' : st === 'connecting' ? 'wait' : ''
  $('#botBar').innerHTML = bots.map(b => {
    const st = botStates[b.id] || {}
    const g = (st.goal && ['planning', 'running'].includes(st.goal.status) ? ' · ゴール中' : '') + (b.autonomous ? ' · 自立' : '') + (st.build ? ` · 建設 ${st.build.done}/${st.build.total}` : '')
    const mode = st.status === 'connected' ? (MODE_NAMES[st.mode] || st.mode) + g : (st.status === 'connecting' ? '接続中…' : 'オフライン')
    const gm = st.group ? `<span class="gmark" style="--g:${esc(st.group.color)}" title="${esc(st.group.name)}"></span>` : ''
    return `<button class="bot-tab ${b.id === selectedId ? 'active' : ''}" data-id="${esc(b.id)}"><span class="dot ${dotCls(st.status)}"></span>${esc(b.username)}${gm}<span class="mini">${esc(mode)}</span></button>`
  }).join('') + `<button class="bot-tab add" id="botBarAdd">${icon('plus', 'inline')}追加</button>`
  $$('#botBar .bot-tab[data-id]').forEach(el => el.addEventListener('click', () => selectBot(el.dataset.id)))
  $('#botBarAdd').addEventListener('click', () => { if (typeof openAddBot === 'function') openAddBot(); else { $('[data-page=settings]').click(); addBotRow() } })
  const on = bots.filter(b => (botStates[b.id] || {}).status === 'connected').length
  $('#statusDot').className = 'dot ' + (on ? 'on' : bots.some(b => (botStates[b.id] || {}).status === 'connecting') ? 'wait' : '')
  $('#statusText').textContent = `接続中 ${on} / ${bots.length}`
}

socket.on('connect_error', () => {
  $('#statusText').textContent = 'パネルと通信できません'
})

socket.on('init', data => {
  config = data.config
  providers = data.providers
  setBots(data.bots)
  for (const [id, list] of Object.entries(data.logs || {})) botLogs[id] = list
  fillProviderSelect()
  fillSettings()
  renderActionDocs(data.actions)
  renderUsage(data.usage)
  selectBot(selectedId)
})
function setBots(list) {
  bots = list.map(b => ({ id: b.id, username: b.username, personality: b.personality, autonomous: !!b.autonomous, skin: !!b.skin }))
  skinVer = Date.now()
  list.forEach(b => { if (b.state) botStates[b.id] = b.state })
}
socket.on('bots', list => { setBots(list); if ($('#page-settings').classList.contains('active')) { fillBotRows(); loadSkinStatus() } if (!bots.some(b => b.id === selectedId)) selectBot(null); else { renderState(botStates[selectedId] || state) } })

// 自立モードのスイッチ: ON = 緑・つまみが右
function renderAutoToggle() {
  const b = bots.find(x => x.id === selectedId)
  const on = !!(b && b.autonomous)
  const btn = $('#autoBtn')
  btn.classList.toggle('on', on)
  btn.setAttribute('aria-pressed', on)
  btn.title = on ? '自立モード: ON (クリックでOFF)' : '自立モード: OFF (クリックでON)'
  btn.querySelector('.auto-label').textContent = on ? '自立モード ON' : '自立モード OFF'
}
socket.on('config', c => { config = c; fillSettings(); renderState(state) })
socket.on('state', ({ botId, state: st }) => {
  botStates[botId] = st
  if (botId === selectedId) renderState(st)
  else renderBotBar()
})
socket.on('log', ({ botId, entry }) => {
  ;(botLogs[botId] = botLogs[botId] || []).push(entry)
  if (botLogs[botId].length > 500) botLogs[botId].shift()
  if (botId === selectedId) renderLog(entry)
  const name = (bots.find(b => b.id === botId) || {}).username || ''
  if (entry.type === 'error') toast(`${name}: ${entry.text}`, 'error')
})
socket.on('msaCode', d => {
  $('#msaLink').href = d.verification_uri
  $('#msaLink').textContent = d.verification_uri
  $('#msaCode').textContent = d.user_code
  $('#msaModal').classList.remove('hidden')
})
$('#msaClose').addEventListener('click', () => $('#msaModal').classList.add('hidden'))

// ---------------- 状態表示 ----------------
function renderState(s) {
  state = s || { status: 'disconnected' }
  const st = state.status
  renderBotBar()
  if (typeof renderGroupChip === 'function') renderGroupChip(state)
  const btn = $('#connectBtn')
  btn.textContent = st === 'disconnected' ? '接続する' : '切断する'
  btn.className = 'btn ' + (st === 'disconnected' ? 'btn-primary' : 'btn-danger')
  if (config) $('#sideServer').textContent = `${config.server.host}:${config.server.port}`

  const sel = bots.find(b => b.id === selectedId)
  const name = state.username || state.configName || (sel ? sel.username : 'AI_Bot')
  $('#botName').textContent = name
  if (sel && sel.skin) { $('#avatar').innerHTML = skinFace(sel.username, 72); $('#avatar').classList.add('has-skin') }
  else { $('#avatar').textContent = name.slice(0, 2).toUpperCase(); $('#avatar').classList.remove('has-skin') }
  const modeLabel = MODE_NAMES[state.mode] || state.mode || '待機中'
  $('#modeChip').textContent = st !== 'connected' ? 'オフライン' : modeLabel + (state.modeTarget ? ` · ${state.modeTarget}` : '')
  const prov = providers[state.provider]
  $('#aiChip').textContent = 'AI: ' + (prov ? prov.label.replace(/\s*\(.*\)/, '') : '-')
  $('#thinkChip').classList.toggle('hidden', !state.aiBusy)

  const on = st === 'connected' && state.pos
  const hp = on ? state.health : 0, food = on ? state.food : 0
  renderPips('#hpBar', 'heart', on ? hp : 0, on)
  renderPips('#foodBar', 'food', on ? food : 0, on)
  $('#hpVal').textContent = on ? `${Math.round(hp)}/20` : '-'
  $('#foodVal').textContent = on ? `${food}/20` : '-'
  $('#posVal').textContent = on ? `${Math.floor(state.pos.x)}, ${Math.floor(state.pos.y)}, ${Math.floor(state.pos.z)}` : '-'
  $('#dimVal').textContent = on ? (DIM_NAMES[String(state.dimension).replace('minecraft:', '')] || state.dimension) : '-'
  $('#timeVal').innerHTML = on ? mcTime(state.timeOfDay) + (state.raining ? ' ' + icon('rain', 'inline') : '') : '-'
  $('#xpVal').textContent = on ? `Lv.${state.xp}` : '-'
  $('#heldVal').textContent = on ? (state.held || '素手') : '-'
  $('#pingVal').textContent = on ? `${state.ping} ms` : '-'

  renderGoal(state.goal)
  renderAutoToggle()
  renderPlayers(state.players || [])
  renderEntities(on ? state.entities : [])
  drawRadar(on ? state : null)
  renderInventory(on ? state : null)
  if ($('#page-blueprints').classList.contains('active') && bpSel) {
    const key = JSON.stringify([state.build, state.status, state.inventory])
    if (key !== window._bpKey) { window._bpKey = key; renderBpDetail() }
  }
}

// 体力・満腹度を10個のアイコンで表示 (1個=2ポイント、半分もあり)
function renderPips(sel, kind, value, on) {
  const v = Math.max(0, Math.round(value))
  const key = kind + v + on
  const el = $(sel)
  if (el.dataset.key === key) return
  el.dataset.key = key
  let html = ''
  for (let i = 0; i < 10; i++) {
    const left = v - i * 2
    const cls = !on ? 'off' : left >= 2 ? 'full' : left === 1 ? 'half' : 'empty'
    html += `<i class="pip ${kind} ${cls}"></i>`
  }
  el.innerHTML = html
}

function mcTime(t) {
  // 0 = 午前6時
  const total = ((t + 6000) % 24000) / 1000
  const h = Math.floor(total), m = Math.floor((total - h) * 60)
  const ic = icon(t < 12000 ? 'sun' : t < 13800 ? 'sunset' : t < 23000 ? 'moon' : 'sunset', 'inline')
  return `${ic} ${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

function renderPlayers(players) {
  const sel = $('#targetPlayer')
  const cur = sel.value
  const names = players.map(p => p.name)
  const key = names.join(',')
  if (sel.dataset.key === key) return
  sel.dataset.key = key
  sel.innerHTML = '<option value="">(近くの人)</option>' + names.map(n => `<option>${esc(n)}</option>`).join('')
  if (names.includes(cur)) sel.value = cur
}

function renderEntities(list) {
  const ul = $('#entityList')
  if (!list || !list.length) {
    ul.innerHTML = `<li class="muted">${state.status === 'connected' ? '近くに何もいません' : '接続するとここに表示されます'}</li>`
    return
  }
  const color = { player: 'var(--blue)', hostile: 'var(--red)', other: 'var(--accent)' }
  ul.innerHTML = list.map(e => `<li><span><span class="ent-dot" style="background:${color[e.kind]}"></span>${esc(e.name)}</span><span class="muted">${e.dist}m</span></li>`).join('')
}

function drawRadar(s) {
  const c = $('#radar'), ctx = c.getContext('2d')
  const W = c.width, R = W / 2
  ctx.clearRect(0, 0, W, W)
  ctx.strokeStyle = 'rgba(95,207,107,.15)'
  ctx.lineWidth = 1
  for (const r of [R * 0.33, R * 0.66, R - 1]) { ctx.beginPath(); ctx.arc(R, R, r, 0, Math.PI * 2); ctx.stroke() }
  ctx.beginPath(); ctx.moveTo(R, 0); ctx.lineTo(R, W); ctx.moveTo(0, R); ctx.lineTo(W, R); ctx.stroke()
  ctx.fillStyle = 'rgba(139,154,146,.8)'
  ctx.font = '11px sans-serif'
  ctx.textAlign = 'center'
  ctx.fillText('北', R, 13); ctx.fillText('南', R, W - 5); ctx.fillText('西', 9, R + 4); ctx.fillText('東', W - 9, R + 4)
  if (!s) return
  const scale = (R - 8) / 32
  const color = { player: '#5aa9f0', hostile: '#ef5b5b', other: '#5fcf6b' }
  for (const e of s.entities) {
    const x = R + e.dx * scale, y = R + e.dz * scale
    ctx.fillStyle = color[e.kind]
    ctx.beginPath(); ctx.arc(x, y, e.kind === 'player' ? 5 : 3.5, 0, Math.PI * 2); ctx.fill()
    if (e.kind === 'player') { ctx.fillStyle = '#cfe3f7'; ctx.fillText(e.name, x, y - 8) }
  }
  // ボット (向き付き)  mineflayerのyaw: 0=北(-Z)
  const yaw = s.yaw || 0
  ctx.save()
  ctx.translate(R, R)
  ctx.rotate(-yaw)
  ctx.fillStyle = '#fff'
  ctx.beginPath(); ctx.moveTo(0, -9); ctx.lineTo(6, 6); ctx.lineTo(0, 3); ctx.lineTo(-6, 6); ctx.closePath(); ctx.fill()
  ctx.restore()
}

// ---------------- ログ ----------------
function logCategory(t) {
  if (['chat', 'ai', 'you', 'whisper'].includes(t)) return 'chat'
  if (t === 'action') return 'action'
  return 'system'
}
function renderLog(e) {
  const box = $('#log')
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 60
  const el = document.createElement('div')
  el.className = 'msg ' + e.type
  el.dataset.cat = e.type === 'error' ? 'system' : logCategory(e.type)
  const prefix = { action: icon('zap', 'inline'), system: icon('info', 'inline'), error: icon('alert', 'inline') }[e.type] || ''
  el.innerHTML = `<span class="msg-time">${fmtTime(e.time)}</span><div class="msg-body">${e.user ? `<span class="msg-user">${esc(e.user)}${e.type === 'whisper' ? ' (ささやき)' : ''}</span>` : ''}${prefix}${esc(e.text)}</div>`
  if (!matchesFilter(el)) el.style.display = 'none'
  box.appendChild(el)
  while (box.children.length > 500) box.firstChild.remove()
  if (atBottom) box.scrollTop = box.scrollHeight
}
function matchesFilter(el) { return logFilter === 'all' || el.dataset.cat === logFilter || (logFilter === 'system' && el.classList.contains('error')) }
$$('.fchip').forEach(b => b.addEventListener('click', () => {
  logFilter = b.dataset.f
  $$('.fchip').forEach(x => x.classList.toggle('active', x === b))
  $$('#log .msg').forEach(m => { m.style.display = matchesFilter(m) ? '' : 'none' })
  $('#log').scrollTop = $('#log').scrollHeight
}))
$('#clearLogBtn').addEventListener('click', () => { $('#log').innerHTML = ''; botLogs[selectedId] = [] })
$('#clearMemBtn').addEventListener('click', () => { socket.emit('ai:clear', { botId: selectedId }); toast('AIの記憶をリセットしました') })

// ---------------- チャット入力 ----------------
$$('.seg-btn').forEach(b => b.addEventListener('click', () => {
  chatMode = b.dataset.mode
  $$('.seg-btn').forEach(x => x.classList.toggle('active', x === b))
  $('#chatText').placeholder = chatMode === 'instruct' ? '例: 木を10本集めてきて' : 'ゲーム内チャットにそのまま送ります (/コマンドも可)'
  $('#chatText').focus()
}))
const chatHistory = []
let histIdx = -1
$('#chatForm').addEventListener('submit', ev => {
  ev.preventDefault()
  const text = $('#chatText').value.trim()
  if (!text) return
  socket.emit(chatMode === 'instruct' ? 'bot:instruct' : 'bot:say', { botId: selectedId, text })
  chatHistory.unshift(text); histIdx = -1
  $('#chatText').value = ''
})
$('#chatText').addEventListener('keydown', ev => {
  if (ev.key === 'ArrowUp' && chatHistory.length) { histIdx = Math.min(histIdx + 1, chatHistory.length - 1); ev.target.value = chatHistory[histIdx]; ev.preventDefault() }
  if (ev.key === 'ArrowDown') { histIdx = Math.max(histIdx - 1, -1); ev.target.value = histIdx < 0 ? '' : chatHistory[histIdx]; ev.preventDefault() }
})

// ---------------- クイック操作 ----------------
function sendAction(a) {
  if (state.status !== 'connected') return toast('先にボットを接続してください', 'error')
  socket.emit('bot:action', { botId: selectedId, action: a })
}

// ---------------- ゴール ----------------
const GOAL_STATUS = {
  planning: [icon('loader', 'inline spin') + ' 計画中…', 'var(--orange)'],
  running: [icon('play', 'inline') + ' 実行中', 'var(--accent)'],
  done: [icon('trophy', 'inline') + ' 達成！', 'var(--accent)'],
  failed: [icon('alert', 'inline') + ' 失敗', 'var(--red)'],
  stopped: [icon('stop', 'inline') + ' 中止', 'var(--muted)']
}
function renderGoal(g) {
  const active = g && ['planning', 'running'].includes(g.status)
  $('#goalStopBtn').classList.toggle('hidden', !active)
  $('#goalStartBtn').textContent = active ? '変更' : '開始'
  if (!g) {
    $('#goalStatus').innerHTML = ''
    $('#goalBody').innerHTML = '<div class="muted small">ゴールを入れると、AIが計画を立てて1段階ずつ進めます。ゲーム内でも <code>!goal 鉄のツルハシを作る</code> で設定できます。</div>'
    return
  }
  const [label, color] = g.paused ? ['一時停止 (復帰中)', 'var(--orange)'] : GOAL_STATUS[g.status] || ['', '']
  $('#goalStatus').innerHTML = `<span style="color:${color}">${label}</span>`
  const done = g.steps.filter(x => x.done).length
  const pct = g.steps.length ? Math.round(done / g.steps.length * 100) : 0
  const key = JSON.stringify(g)
  if ($('#goalBody').dataset.key === key) return
  $('#goalBody').dataset.key = key
  $('#goalBody').innerHTML = `
    <div class="goal-meta"><b style="color:var(--text)">「${esc(g.text)}」${g.auto ? ` <span class="chip chip-auto">${icon('spark', 'inline')}自分で決めた</span>` : ''}</b><span>${done}/${g.steps.length} 段階 · 試行 ${g.iter}/${g.maxIter}</span></div>
    <div class="goal-progress"><div style="width:${pct}%"></div></div>
    ${g.steps.length ? `<ol class="steps-list">${g.steps.map((x, i) => `<li class="${x.done ? 'done' : x.current ? 'current' : ''}"><span class="ic">${x.done ? icon('check') : x.current ? icon('play') : i + 1}</span><span>${esc(x.text)}</span></li>`).join('')}</ol>` : '<div class="muted small">AIが計画を立てています…</div>'}
    ${g.paused ? `<div class="goal-note">${icon('alert', 'inline')}${esc(g.paused)}。リスポーンしたら、落とした物を拾って続きからやります</div>` : ''}
    ${g.reason && g.status !== 'done' ? `<div class="goal-note">理由: ${esc(g.reason)}</div>` : g.lastNote && active ? `<div class="goal-note">最新: ${esc(g.lastNote)}</div>` : ''}
    ${!active ? '<button class="link-btn" id="goalClearBtn" style="margin-top:6px">表示を消す</button>' : ''}`
  const c = $('#goalClearBtn')
  if (c) c.addEventListener('click', () => socket.emit('goal:clear', { botId: selectedId }))
}
$('#goalForm').addEventListener('submit', ev => {
  ev.preventDefault()
  const text = $('#goalText').value.trim()
  if (!text) return $('#goalText').focus()
  if (state.status !== 'connected') return toast('先にボットを接続してください', 'error')
  socket.emit('goal:start', { botId: selectedId, text }, res => {
    if (!res.ok) toast(res.error, 'error')
    else { toast('ゴールを設定しました。計画を立てています…'); $('#goalText').value = '' }
  })
})
$('#goalStopBtn').addEventListener('click', () => socket.emit('goal:stop', { botId: selectedId }))
$('#autoBtn').addEventListener('click', () => {
  const b = bots.find(x => x.id === selectedId)
  if (!b) return
  if (state.status !== 'connected') toast('自立モードはボットが接続中のときに動きます')
  b.autonomous = !b.autonomous // すぐ見た目に反映
  renderAutoToggle()
  renderBotBar()
  socket.emit('bot:autonomous', { botId: selectedId, on: b.autonomous })
})
const target = () => $('#targetPlayer').value || undefined
$$('.qbtn').forEach(b => b.addEventListener('click', () => {
  const t = b.dataset.action
  if (t === 'guard-here') return sendAction({ type: 'guard' })
  if (t === 'guard') return sendAction({ type: 'guard', player: target() || nearestPlayer() })
  if (t === 'attack') return sendAction({ type: 'attack', target: 'hostile' })
  sendAction({ type: t, player: target() })
}))
function nearestPlayer() {
  const p = (state.entities || []).find(e => e.kind === 'player')
  return p ? p.name : undefined
}
$('#collectForm').addEventListener('submit', ev => {
  ev.preventDefault()
  sendAction({ type: 'collect', block: $('#collectBlock').value.trim(), count: +$('#collectCount').value })
})
$('#gotoForm').addEventListener('submit', ev => {
  ev.preventDefault()
  const y = $('#gotoY').value
  sendAction({ type: 'goto', x: +$('#gotoX').value, y: y === '' ? undefined : +y, z: +$('#gotoZ').value })
})
$('#craftForm').addEventListener('submit', ev => {
  ev.preventDefault()
  sendAction({ type: 'craft', item: $('#craftItem').value.trim(), count: +$('#craftCount').value })
})

// ---------------- 持ち物 ----------------
let invKey = ''
let menuItem = null
function slotHtml(it, ph = '') {
  if (!it) return `<div class="slot"><span class="slot-ph">${ph}</span></div>`
  const icon = iconHtml(it.name, 'md')
  const label = itemLabel(it)
  return `<div class="slot filled" data-name="${esc(it.name)}" data-display="${esc(label)}" data-count="${it.count}">
    ${icon}${it.count > 1 ? `<span class="slot-count">${it.count}</span>` : ''}
    <span class="slot-name">${esc(label)}</span></div>`
}
function renderInventory(s) {
  const key = s ? JSON.stringify([s.inventory, s.armor, s.offhand, s.quickBarSlot]) : 'none'
  if (key === invKey) return
  invKey = key
  const inv = s ? s.inventory : Array(36).fill(null)
  $('#invGrid').innerHTML = inv.slice(0, 27).map(i => slotHtml(i)).join('')
  $('#hotbarGrid').innerHTML = inv.slice(27, 36).map(i => slotHtml(i)).join('')
  if (s) $$('#hotbarGrid .slot')[s.quickBarSlot]?.classList.add('selected')
  const armorPh = ['helmet', 'shirt', 'pants', 'boots'].map(n => icon(n))
  $('#armorGrid').innerHTML = (s ? s.armor : [null, null, null, null]).map((a, i) => slotHtml(a, armorPh[i])).join('')
  $('#offhandGrid').innerHTML = slotHtml(s ? s.offhand : null, icon('shield'))
  if (s) requestIcons([...s.inventory, ...s.armor, s.offhand].filter(Boolean).map(i => i.name))
  // 合計の一覧 (同じアイテムをまとめて表示)
  const totals = {}
  for (const it of [...(s ? s.inventory : []), ...(s ? s.armor : []), s && s.offhand].filter(Boolean)) {
    totals[it.name] = totals[it.name] || { ...it, count: 0 }
    totals[it.name].count += it.count
  }
  const rows = Object.values(totals).sort((a, b) => b.count - a.count)
  $('#invList').innerHTML = rows.length
    ? rows.map(it => `<div class="inv-row slot filled" data-name="${esc(it.name)}" data-display="${esc(itemLabel(it))}" data-count="${it.count}">
        ${iconHtml(it.name, 'sm')}
        <span class="row-name">${esc(itemLabel(it))}</span><span class="row-id">${esc(it.name)}</span><b class="row-count">×${it.count}</b></div>`).join('')
    : '<div class="muted small">何も持っていません</div>'
}
const tip = document.createElement('div')
tip.className = 'tip hidden'
document.body.appendChild(tip)
document.addEventListener('mouseover', ev => {
  const s = ev.target.closest('.slot.filled')
  if (!s) return tip.classList.add('hidden')
  tip.innerHTML = `<b>${esc(s.dataset.display)}</b> ×${s.dataset.count}<br><span class="muted small">${esc(s.dataset.name)} · クリックで操作</span>`
  tip.classList.remove('hidden')
})
document.addEventListener('mousemove', ev => { tip.style.left = ev.clientX + 14 + 'px'; tip.style.top = ev.clientY + 14 + 'px' })
document.addEventListener('click', ev => {
  const s = ev.target.closest('.slot.filled')
  if (s) {
    menuItem = { name: s.dataset.name, count: +s.dataset.count }
    const m = $('#itemMenu')
    $('#itemMenuTitle').textContent = `${s.dataset.display} ×${s.dataset.count}`
    m.classList.remove('hidden')
    m.style.left = Math.min(ev.clientX, innerWidth - 210) + 'px'
    m.style.top = Math.min(ev.clientY, innerHeight - 200) + 'px'
    return
  }
  if (!ev.target.closest('#itemMenu')) hideItemMenu()
})
function hideItemMenu() { $('#itemMenu').classList.add('hidden') }
$$('#itemMenu button').forEach(b => b.addEventListener('click', () => {
  if (!menuItem) return
  const t = b.dataset.im
  if (t === 'equip') sendAction({ type: 'equip', item: menuItem.name })
  if (t === 'give') sendAction({ type: 'give', item: menuItem.name, count: menuItem.count, player: target() || nearestPlayer() })
  if (t === 'drop1') sendAction({ type: 'drop', item: menuItem.name, count: 1 })
  if (t === 'drop') sendAction({ type: 'drop', item: menuItem.name, count: menuItem.count })
  hideItemMenu()
}))
$('#dropAllBtn').addEventListener('click', () => {
  if (confirm('持ち物を全部その場に捨てますか？')) sendAction({ type: 'drop', item: 'all' })
})

// ---------------- 設定 ----------------
function fillProviderSelect() {
  $('#providerSelect').innerHTML = Object.entries(providers).map(([k, p]) => `<option value="${k}">${esc(p.label)}</option>`).join('')
}
function getPath(obj, p) { return p.split('.').reduce((o, k) => (o ? o[k] : undefined), obj) }
function fillSettings() {
  if (!config) return
  for (const el of $('#settingsForm').elements) {
    if (!el.name) continue
    const v = getPath(config, el.name)
    if (el.type === 'checkbox') el.checked = !!v
    else el.value = v ?? ''
  }
  updateProviderUI()
  $('#tempVal').textContent = config.ai.temperature
  renderFallbacks(config.ai.fallbacks || [])
  fillBotRows()
  $('#skinFoldersInput').value = (config.gui.skinFolders || []).join('\n')
  loadSkinStatus()
}
function loadSkinStatus() {
  socket.emit('skin:status', null, res => {
    const f = res.folders || []
    $('#skinStatus').innerHTML = `<div class="note">${icon('info', 'inline')}<b>おすすめ:</b> サーバー(Fabric)の mods フォルダに <b>FabricTailor</b> と Fabric API を入れると、ボットがつながったときに自分で <code>/skin</code> を使ってスキンを変えます。MODを入れていない人にも見えます。</div>` + (f.length
      ? `<div class="note ok-note">${icon('check', 'inline')}このPCのMinecraft (CustomSkinLoader) ${f.length}か所にもスキンを置きます: ${f.map(esc).join(' / ')}</div>`
      : `<div class="note">${icon('alert', 'inline')}このPCのMinecraftにCustomSkinLoaderは見つかりませんでした。</div>`)
  })
}
function addBotRow(b = { id: '', username: '', personality: '', autonomous: false }) {
  const row = document.createElement('div')
  row.className = 'bot-row'
  row.dataset.id = b.id
  row.dataset.auto = b.autonomous ? '1' : ''
  row.innerHTML = `<input class="br-name" placeholder="名前 (例: Helper)" maxlength="16" value="${esc(b.username)}">
    <textarea class="br-pers" rows="2" placeholder="このボットだけの性格 (空欄で共通の性格)">${esc(b.personality)}</textarea>
    <button type="button" class="btn btn-sm btn-danger br-del" title="削除">削除</button>
    ${b.id ? `<div class="br-skin">
      ${b.skin ? skinFace(b.username, 40) : '<span class="skin-none">スキン<br>なし</span>'}
      <label class="btn btn-sm">画像を選ぶ<input type="file" accept="image/png" hidden class="br-file"></label>
      <button type="button" class="btn btn-sm br-player">プレイヤーからコピー</button>
      ${b.skin ? '<button type="button" class="link-btn br-skin-del">外す</button>' : ''}
    </div>` : '<div class="br-skin muted small">保存するとスキンを設定できます</div>'}`
  row.querySelector('.br-del').addEventListener('click', () => {
    if ($$('.bot-row').length <= 1) return toast('ボットは最低1人必要です', 'error')
    row.remove()
  })
  const done = res => { if (!res.ok) return toast(res.error, 'error'); toast(res.places.length ? `スキンを設定しました (${res.places.length}か所のMinecraftに置きました)` : 'スキンを保存しました。CustomSkinLoaderの入ったMinecraftが見つからないので、ゲームには出ません', res.places.length ? 'ok' : 'error') }
  const file = row.querySelector('.br-file')
  if (file) file.addEventListener('change', () => {
    const f = file.files[0]; if (!f) return
    const rd = new FileReader()
    rd.onload = () => socket.emit('skin:upload', { botId: b.id, dataUrl: rd.result }, done)
    rd.readAsDataURL(f)
  })
  const pl = row.querySelector('.br-player')
  if (pl) pl.addEventListener('click', () => {
    const name = prompt('スキンをコピーするプレイヤー名 (Java版の正規アカウント)')
    if (name) socket.emit('skin:fromPlayer', { botId: b.id, player: name }, done)
  })
  const del = row.querySelector('.br-skin-del')
  if (del) del.addEventListener('click', () => socket.emit('skin:remove', { botId: b.id }))
  $('#botRows').appendChild(row)
  if (!b.id) row.querySelector('.br-name').focus()
}
$('#addBotBtn').addEventListener('click', () => addBotRow())
function fillBotRows() {
  $('#botRows').innerHTML = ''
  bots.forEach(b => addBotRow(b))
}

function readSettings() {
  const out = {}
  out.gui = out.gui || {}
  out.gui.skinFolders = $('#skinFoldersInput').value.split('\n').map(x => x.trim()).filter(Boolean)
  out.bots = $$('.bot-row').map(r => ({ id: r.dataset.id || undefined, username: r.querySelector('.br-name').value.trim(), personality: r.querySelector('.br-pers').value, autonomous: !!r.dataset.auto }))
  for (const el of $('#settingsForm').elements) {
    if (!el.name) continue
    const keys = el.name.split('.')
    let o = out
    keys.slice(0, -1).forEach(k => { o[k] = o[k] || {}; o = o[k] })
    let v = el.type === 'checkbox' ? el.checked : el.value
    if (el.type === 'number' || el.type === 'range') v = Number(v)
    o[keys.at(-1)] = v
  }
  out.ai = out.ai || {}
  out.ai.fallbacks = readFallbacks()
  return out
}

// ---------------- 予備のAI ----------------
function fbRowHtml(f, i) {
  const p = providers[f.provider] || {}
  return `<div class="fb-row ${f.enabled === false ? 'off' : ''}" data-id="${esc(f.id || '')}">
    <div class="fb-num">${i + 1}</div>
    <div class="fb-fields">
      <label class="field"><span>AIの種類</span><select class="fb-provider">${Object.entries(providers).filter(([k]) => k !== 'none').map(([k, x]) => `<option value="${k}" ${k === f.provider ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}</select></label>
      <label class="field"><span>モデル</span><input class="fb-model" value="${esc(f.model || '')}" placeholder="${esc(p.model || '空欄で標準')}" list="modelList"></label>
      <label class="field"><span>APIキー</span><input class="fb-key" type="password" autocomplete="off" value="${esc(f.apiKey || '')}" placeholder="${p.needsKey ? 'APIキー' : '(不要)'}"></label>
      <label class="field"><span>1日のトークン上限 <em class="muted">(分かれば・目安の表示用)</em></span><input class="fb-tpd" type="number" min="0" step="1000" value="${f.dailyTokens || ''}" placeholder="例: 200000"></label>
      <label class="field full fb-url ${f.provider === 'custom' || f.baseUrl ? '' : 'hidden'}"><span>接続先URL</span><input class="fb-baseurl" value="${esc(f.baseUrl || '')}" placeholder="${esc(p.baseUrl || '')}"></label>
    </div>
    <div class="fb-actions">
      <input type="checkbox" class="fb-on switch" title="使う / 使わない" ${f.enabled === false ? '' : 'checked'}>
      <button type="button" class="icon-btn" data-fb="up" title="上へ" ${i === 0 ? 'disabled' : ''}>${icon('chevron', 'flip')}</button>
      <button type="button" class="icon-btn" data-fb="down" title="下へ">${icon('chevron')}</button>
      <button type="button" class="icon-btn" data-fb="test" title="接続テスト">${icon('plug')}</button>
      <button type="button" class="icon-btn danger" data-fb="del" title="削除">${icon('trash')}</button>
    </div>
    <div class="fb-result muted small"></div>
  </div>`
}
function renderFallbacks(list) {
  $('#fbList').innerHTML = list.length ? list.map(fbRowHtml).join('')
    : '<div class="muted small fb-empty">まだ予備のAIはありません。「予備を追加」から足せます。</div>'
}
function readFallbacks() {
  return $$('#fbList .fb-row').map(r => ({
    id: r.dataset.id || undefined,
    provider: r.querySelector('.fb-provider').value,
    model: r.querySelector('.fb-model').value.trim(),
    apiKey: r.querySelector('.fb-key').value.trim(),
    baseUrl: r.querySelector('.fb-baseurl').value.trim(),
    dailyTokens: Number(r.querySelector('.fb-tpd').value) || 0,
    enabled: r.querySelector('.fb-on').checked
  }))
}
$('#fbAddBtn').addEventListener('click', () => {
  const list = readFallbacks()
  const used = new Set([config.ai.provider, ...list.map(f => f.provider)])
  const next = ['gemini', 'mistral', 'openrouter', 'nvidia', 'groq', 'pollinations'].find(k => !used.has(k) && providers[k]) || 'gemini'
  list.push({ id: 'ai' + Date.now().toString(36), provider: next, enabled: true })
  renderFallbacks(list)
  toast('予備を追加しました。キーを入れて「設定を保存」を押してください')
})
$('#fbList').addEventListener('change', ev => {
  const row = ev.target.closest('.fb-row')
  if (!row) return
  if (ev.target.matches('.fb-provider')) {
    const p = providers[ev.target.value] || {}
    row.querySelector('.fb-model').value = ''
    row.querySelector('.fb-model').placeholder = p.model || '空欄で標準'
    row.querySelector('.fb-key').placeholder = p.needsKey ? 'APIキー' : '(不要)'
    row.querySelector('.fb-baseurl').placeholder = p.baseUrl || ''
    row.querySelector('.fb-url').classList.toggle('hidden', ev.target.value !== 'custom')
  }
  if (ev.target.matches('.fb-on')) row.classList.toggle('off', !ev.target.checked)
})
$('#fbList').addEventListener('click', ev => {
  const b = ev.target.closest('[data-fb]')
  if (!b) return
  const rows = $$('#fbList .fb-row')
  const row = b.closest('.fb-row')
  const i = rows.indexOf(row)
  const list = readFallbacks()
  if (b.dataset.fb === 'del') { list.splice(i, 1); return renderFallbacks(list) }
  if (b.dataset.fb === 'up' && i > 0) { [list[i - 1], list[i]] = [list[i], list[i - 1]]; return renderFallbacks(list) }
  if (b.dataset.fb === 'down' && i < list.length - 1) { [list[i + 1], list[i]] = [list[i], list[i + 1]]; return renderFallbacks(list) }
  if (b.dataset.fb === 'test') {
    const out = row.querySelector('.fb-result')
    out.textContent = '問い合わせ中…'
    socket.emit('ai:test', { fallbackIndex: i, fallback: list[i] }, res => {
      out.innerHTML = res.ok ? `${icon('check', 'inline ok')} 返事: ${esc(res.text.slice(0, 80))}` : `${icon('alert', 'inline ng')} ${esc(res.error)}`
    })
  }
})
function updateProviderUI() {
  const p = providers[$('#providerSelect').value] || {}
  $('#baseUrlInput').placeholder = p.baseUrl || '(不要)'
  $('#modelInput').placeholder = p.model || (p.baseUrl ? '空欄で読み込み中のモデル' : '(不要)')
  $('#apiKeyField').style.opacity = p.needsKey ? 1 : 0.55
}
$('#providerSelect').addEventListener('change', () => {
  $('#baseUrlInput').value = ''
  $('#modelInput').value = ''
  updateProviderUI()
})
$('[name="ai.temperature"]').addEventListener('input', e => { $('#tempVal').textContent = e.target.value })
$('#settingsForm').addEventListener('submit', ev => {
  ev.preventDefault()
  const data = readSettings()
  const bad = data.bots.find(b => !/^[A-Za-z0-9_]{3,16}$/.test(b.username))
  if (bad) return toast(`ボット名「${bad.username}」は使えません (英数字と_で3〜16文字)`, 'error')
  socket.emit('config:save', data, res => {
    if (res.ok) toast('設定を保存しました')
    else toast('保存に失敗: ' + res.error, 'error')
  })
})
$('#resetFormBtn').addEventListener('click', fillSettings)
$('#fetchModelsBtn').addEventListener('click', () => {
  const b = $('#fetchModelsBtn')
  b.disabled = true; b.textContent = '取得中…'
  socket.emit('ai:models', readSettings().ai, res => {
    b.disabled = false; b.textContent = '一覧取得'
    if (!res.ok) return toast(res.error, 'error')
    $('#modelList').innerHTML = res.models.map(m => `<option value="${esc(m)}">`).join('')
    toast(`${res.models.length}個のモデルが見つかりました。モデル欄をクリックして選べます`)
    if (res.models.length && !$('#modelInput').value) $('#modelInput').value = res.models[0]
  })
})
$('#testAiBtn').addEventListener('click', () => {
  const r = $('#testResult')
  r.textContent = '問い合わせ中…'
  socket.emit('ai:test', readSettings().ai, res => {
    r.innerHTML = res.ok ? `${icon('check', 'inline ok')} 返事: ${esc(res.text.slice(0, 80))}` : `${icon('alert', 'inline ng')} ${esc(res.error)}`
  })
})

function renderActionDocs(list) {
  $('#actionDocs').innerHTML = list.map(a => `<li><b>${esc(a.type)}</b>${esc(a.desc)}</li>`).join('')
}

renderInventory(null)
drawRadar(null)


// ================= 設計図 =================
let bpList = []
let bpSel = null
let bpLayer = 0
function loadBlueprints() {
  socket.emit('bp:list', null, res => {
    if (!res.ok) return toast(res.error, 'error')
    bpList = res.list
    for (const k of Object.keys(bpLayers)) delete bpLayers[k] // 中身が変わっているかもしれないので読み直す
    if (bpSel && !bpList.some(b => b.id === bpSel)) bpSel = null
    renderBpList()
    renderBpDetail()
  })
}
socket.on('bp:changed', loadBlueprints)
socket.on('connect', loadBlueprints)

function renderBpList() {
  $('#bpList').innerHTML = bpList.length ? bpList.map(b => b.error
    ? `<div class="bp-item bad"><b>${esc(b.name)}</b><span class="small">読み込めません: ${esc(b.error)}</span></div>`
    : `<button class="bp-item ${b.id === bpSel ? 'active' : ''}" data-id="${esc(b.id)}" type="button">
        <b>${esc(b.name)}</b><span class="small muted">${b.source === 'litematic' ? 'Litematica・' : ''}${b.size.x}×${b.size.z}・高さ${b.size.y}・${b.count.toLocaleString()}ブロック</span></button>`).join('')
    : '<div class="muted small" style="padding:8px 4px">まだ設計図がありません。上の欄に説明を書いて作るか、Claudeに画像を送ってください。</div>'
  $$('#bpList .bp-item[data-id]').forEach(el => el.addEventListener('click', () => { bpSel = el.dataset.id; bpLayer = 0; renderBpList(); renderBpDetail() }))
}

const baseBlock = b => String(b).replace(/\[.*$/, '')
const bpLayers = {} // "id:段" -> 行の配列
const texImgs = {}
function texImage(block) {
  const info = iconInfo[block]
  const src = info ? (info.kind === 'cube' ? info.top : info.src) : null
  if (!src) return null
  if (!texImgs[src]) { const im = new Image(); im.src = `/tex/${src}.png`; im.onload = () => drawBpLayer(); texImgs[src] = im }
  return texImgs[src].complete && texImgs[src].naturalWidth ? texImgs[src] : null
}
function fetchLayer(b, y) {
  const key = b.id + ':' + y
  if (bpLayers[key] || bpLayers[key] === false) return bpLayers[key]
  bpLayers[key] = false
  socket.emit('bp:layer', { id: b.id, y }, res => { bpLayers[key] = res.ok ? res.rows : null; if (bpSel === b.id) drawBpLayer() })
  return false
}
function drawBpLayer() {
  const b = bpList.find(x => x.id === bpSel)
  const cv = $('#bpCanvas')
  if (!b || !cv) return
  const rows = bpLayers[b.id + ':' + bpLayer]
  const cell = +cv.dataset.cell
  const ctx = cv.getContext('2d')
  ctx.imageSmoothingEnabled = false
  ctx.clearRect(0, 0, cv.width, cv.height)
  if (!rows) return
  rows.forEach((row, z) => [...row].forEach((ch, x) => {
    const full = b.palette[ch]
    if (!full || full === 'air') return
    const block = baseBlock(full)
    const im = texImage(block)
    if (im) ctx.drawImage(im, 0, 0, 16, 16, x * cell, z * cell, cell, cell)
    else { ctx.fillStyle = itemColor(block); ctx.fillRect(x * cell, z * cell, cell, cell) }
  }))
  if (cell >= 8) { // 薄い格子
    ctx.strokeStyle = 'rgba(0,0,0,.25)'; ctx.lineWidth = 1
    ctx.beginPath()
    for (let x = 0; x <= b.size.x; x++) { ctx.moveTo(x * cell + .5, 0); ctx.lineTo(x * cell + .5, b.size.z * cell) }
    for (let z = 0; z <= b.size.z; z++) { ctx.moveTo(0, z * cell + .5); ctx.lineTo(b.size.x * cell, z * cell + .5) }
    ctx.stroke()
  }
}

function renderBpDetail() {
  const b = bpList.find(x => x.id === bpSel)
  if (!b) { $('#bpDetail').innerHTML = '<div class="empty muted">左の一覧から設計図を選んでください</div>'; return }
  const blocks = [...new Set(Object.values(b.palette).filter(n => n !== 'air').map(baseBlock))]
  requestIcons([...blocks, ...Object.keys(b.materials)])
  bpLayer = Math.min(bpLayer, b.size.y - 1)
  fetchLayer(b, bpLayer)
  fetchLayer(b, Math.min(b.size.y - 1, bpLayer + 1)) // 次の段も先に読んでおく
  const inv = {}
  for (const it of [...(state.inventory || [])].filter(Boolean)) inv[it.name] = (inv[it.name] || 0) + it.count
  const mats = Object.entries(b.materials).sort((p, q) => q[1] - p[1])
  const enough = mats.every(([n, c]) => (inv[n] || 0) >= c)
  const cell = Math.max(2, Math.min(30, Math.floor(560 / Math.max(b.size.x, b.size.z))))
  const big = b.count > 3000
  const isLite = b.source === 'litematic'
  const prog = state.build
  const keep = $('#bpClear') ? $('#bpClear').checked : isLite
  $('#bpDetail').innerHTML = `
    <div class="bp-title"><div><h2>${esc(b.name)}${isLite ? ' <span class="chip chip-lite">Litematica</span>' : ''}</h2><div class="muted small">${esc(b.description || '')}</div></div>
      <button class="btn btn-sm btn-danger" id="bpDel" type="button">${icon('trash', 'inline')}削除</button></div>
    <div class="bp-stats">
      <div class="stat"><div class="stat-k">大きさ</div><div class="stat-v">${b.size.x} × ${b.size.z}</div></div>
      <div class="stat"><div class="stat-k">高さ</div><div class="stat-v">${b.size.y} 段</div></div>
      <div class="stat"><div class="stat-k">ブロック数</div><div class="stat-v">${b.count.toLocaleString()}</div></div>
    </div>
    <div class="bp-view">
      <div class="bp-layer-bar">
        <span class="small" style="font-weight:700;color:var(--text-strong);min-width:64px">${bpLayer + 1} 段目</span>
        <input type="range" id="bpLayerRange" min="0" max="${b.size.y - 1}" value="${bpLayer}">
        <span class="muted small" id="bpHover">下から数えて (上が北)</span>
      </div>
      <div class="bp-canvas-wrap"><canvas id="bpCanvas" data-cell="${cell}" width="${b.size.x * cell}" height="${b.size.z * cell}"></canvas></div>
    </div>
    <div class="inv-label">必要な材料 <span class="muted small">${mats.length}種類${state.status === 'connected' ? ` · ${esc(state.username)} の持ち物と比べています` : ''}</span></div>
    <div class="bp-mats">${mats.map(([n, c]) => {
      const have = inv[n] || 0
      return `<div class="bp-mat ${state.status === 'connected' ? (have >= c ? 'ok' : 'short') : ''}">${iconHtml(n, 'sm')}<span class="row-name">${esc(jaNames[n] || n)}</span><b>${state.status === 'connected' ? `${Math.min(have, c)}/` : ''}${c}</b></div>`
    }).join('')}</div>
    ${prog ? `<div class="bp-progress"><div class="goal-meta"><span>「${esc(prog.name)}」を建設中</span><span>${prog.done}/${prog.total}</span></div><div class="goal-progress"><div style="width:${Math.round(prog.done / prog.total * 100)}%"></div></div></div>` : ''}
    <div class="bp-actions">
      <button class="btn ${big ? '' : 'btn-primary'}" id="bpBuild" type="button">${icon('build', 'inline')}${esc(state.username || 'ボット')}に建ててもらう</button>
      <button class="btn ${big ? 'btn-primary' : ''}" id="bpBuildCmd" type="button">${icon('zap', 'inline')}コマンドで一瞬で建てる</button>
      <button class="btn" id="bpGoal" type="button">${icon('target', 'inline')}材料集めから全部まかせる</button>
    </div>
    <label class="bp-clear"><input type="checkbox" id="bpClear" ${keep ? 'checked' : ''}> コマンドで建てるとき、先に建てる範囲のブロックを消す (木や地面が残らない)</label>
    ${big ? `<p class="muted small">${b.count.toLocaleString()}ブロックあるので、「コマンドで一瞬で建てる」がおすすめです (ボットにOP権限が必要)。</p>` : ''}${isLite ? '<p class="muted small">階段・原木・ハーフブロックなどの向きは、ボットが手で置くときもLitematicaの通りに合わせます。</p>' : ''}
    ${state.status === 'connected' && !enough && !big ? '<p class="muted small">材料が足りないときは「材料集めから全部まかせる」で、集める・作る・建てるまでをゴールとして進めます。</p>' : ''}`
  drawBpLayer()
  const cv = $('#bpCanvas')
  cv.addEventListener('mousemove', ev => {
    const r = cv.getBoundingClientRect()
    const x = Math.floor((ev.clientX - r.left) / r.width * b.size.x), z = Math.floor((ev.clientY - r.top) / r.height * b.size.z)
    const rows = bpLayers[b.id + ':' + bpLayer]
    const full = rows && rows[z] ? b.palette[[...rows[z]][x]] : null
    $('#bpHover').textContent = full && full !== 'air' ? `${jaNames[baseBlock(full)] || baseBlock(full)}  (${x}, ${bpLayer}, ${z})` : `(${x}, ${bpLayer}, ${z})`
  })
  cv.addEventListener('mouseleave', () => { $('#bpHover').textContent = '下から数えて (上が北)' })
  $('#bpLayerRange').addEventListener('input', e => {
    bpLayer = +e.target.value
    $('.bp-layer-bar span').textContent = `${bpLayer + 1} 段目`
    fetchLayer(b, bpLayer); fetchLayer(b, Math.min(b.size.y - 1, bpLayer + 1))
    drawBpLayer()
  })
  $('#bpDel').addEventListener('click', () => { if (confirm(`設計図「${b.name}」を削除しますか？`)) socket.emit('bp:delete', b.id) })
  $('#bpBuild').addEventListener('click', () => sendAction({ type: 'build', name: b.id, mode: 'survival' }))
  $('#bpBuildCmd').addEventListener('click', () => sendAction({ type: 'build', name: b.id, mode: 'command', clear: $('#bpClear').checked }))
  $('#bpGoal').addEventListener('click', () => {
    if (state.status !== 'connected') return toast('先にボットを接続してください', 'error')
    socket.emit('goal:start', { botId: selectedId, text: `設計図「${b.name}」を建てる (必要な材料: ${mats.slice(0, 30).map(([n, c]) => n + 'x' + c).join(', ')}。足りない材料を集めたり作ったりしてから build {"name":"${b.id}"} で建てる)` }, res => {
      if (!res.ok) toast(res.error, 'error'); else toast('ゴールにしました。ホームで進み具合が見られます')
    })
  })
}

// ---------- Litematica / 設計図ファイルの読み込み ----------
function importBlueprintFiles(files) {
  for (const f of files) {
    if (!/\.(litematic|json)$/i.test(f.name)) { toast(`${f.name}: .litematic か .json のファイルを選んでください`, 'error'); continue }
    if (f.size > 60 * 1024 * 1024) { toast(`${f.name}: ファイルが大きすぎます`, 'error'); continue }
    const zone = $('#bpDrop')
    zone.classList.add('busy')
    zone.querySelector('.drop-text').textContent = `${f.name} を読み込み中…`
    f.arrayBuffer().then(buf => socket.emit('bp:import', { fileName: f.name, data: buf }, res => {
      zone.classList.remove('busy')
      zone.querySelector('.drop-text').innerHTML = zoneText
      if (!res.ok) return toast(`${f.name}: ${res.error}`, 'error')
      toast(`設計図「${res.name}」を読み込みました`)
      bpSel = res.id; bpLayer = 0
    }))
  }
}
const zoneText = '<b>.litematic</b> をここに落とす<br><span class="muted small">またはクリックしてファイルを選ぶ</span>'
$('#bpFile').addEventListener('change', e => { importBlueprintFiles([...e.target.files]); e.target.value = '' })
const bpPage = $('#page-blueprints')
bpPage.addEventListener('dragover', ev => {
  if (![...ev.dataTransfer.types].includes('Files')) return
  ev.preventDefault(); $('#bpDrop').classList.add('over')
})
bpPage.addEventListener('dragleave', ev => { if (!bpPage.contains(ev.relatedTarget)) $('#bpDrop').classList.remove('over') })
bpPage.addEventListener('drop', ev => {
  if (!ev.dataTransfer.files.length) return
  ev.preventDefault(); $('#bpDrop').classList.remove('over')
  importBlueprintFiles([...ev.dataTransfer.files])
})
$('#bpGenBtn').addEventListener('click', () => {
  const text = $('#bpPrompt').value.trim()
  if (!text) return $('#bpPrompt').focus()
  const btn = $('#bpGenBtn'); btn.disabled = true; btn.textContent = '作っています…'
  socket.emit('bp:generate', text, res => {
    btn.disabled = false; btn.textContent = 'AIで設計図を作る'
    if (!res.ok) return toast('作れませんでした: ' + res.error, 'error')
    toast(`設計図「${res.name}」ができました`)
    bpSel = res.id; $('#bpPrompt').value = ''
  })
})
$('#bpFolderBtn').addEventListener('click', () => socket.emit('bp:openFolder'))


// ================= AIの残り回数 =================
socket.on('usage', renderUsage)
function fmtNum(n) { return n >= 10000 ? (n / 1000).toFixed(n >= 100000 ? 0 : 1) + 'k' : String(n) }
function fmtReset(v) {
  if (!v) return ''
  // "2m59.56s" "7.66s" "1h2m" のような形をそのまま日本語に
  return v.replace(/(\d+)h/, '$1時間').replace(/(\d+)m(?!s)/, '$1分').replace(/([\d.]+)s/, (_, x) => Math.ceil(+x) + '秒').replace(/(\d+)ms/, '1秒未満')
}
let lastUsage = null
let usageSkew = 0
function renderUsage(u) {
  if (u) { lastUsage = u; usageSkew = Date.now() - (u.now || Date.now()) }
  u = lastUsage
  const card = $('#usageCard')
  const now = Date.now() - usageSkew
  const entries = u && u.entries ? Object.values(u.entries).filter(e => e.requestsToday || (e.blockedUntil && e.blockedUntil > now)) : []
  if (!entries.length) return card.classList.add('hidden')
  card.classList.remove('hidden')
  entries.sort((a, b) => (b.key === u.active) - (a.key === u.active) || (b.lastUsed || 0) - (a.lastUsed || 0))
  const bar = (rem, lim, label, note) => {
    if (rem === null || rem === undefined || !lim) return ''
    const pct = Math.max(0, Math.min(100, rem / lim * 100))
    const cls = pct < 10 ? 'low' : pct < 30 ? 'mid' : ''
    return `<div class="u-row"><div class="u-top"><span>${label}</span><b>${fmtNum(Math.max(0, Math.round(rem)))} / ${fmtNum(lim)}</b></div>
      <div class="u-bar ${cls}"><div style="width:${pct}%"></div></div>${note ? `<div class="u-reset">${note}</div>` : ''}</div>`
  }
  const dur = ms => { const s = Math.max(0, Math.round(ms / 1000)); return s >= 3600 ? `${Math.floor(s / 3600)}時間${Math.floor(s % 3600 / 60)}分` : s >= 60 ? `${Math.floor(s / 60)}分${s % 60}秒` : `${s}秒` }
  const blocks = entries.slice(0, 2).map(e => {
    const L = e.limits || {}
    const prov = ((providers[e.provider] || {}).label || e.provider).replace(/\s*\(.*\)/, '')
    const blocked = e.blockedUntil && e.blockedUntil > now
    const state = blocked ? `<span class="u-pill bad">${esc(e.blockReason || '制限中')} · あと${dur(e.blockedUntil - now)}</span>`
      : e.key === u.active ? '<span class="u-pill on">使用中</span>' : ''
    // 1分のトークン: 回復時間を過ぎたら満タンに戻ったとみなす
    let tokRem = L.tokRemaining, tokNote = ''
    if (L.tokLimit && L.tokResetAt) {
      if (now >= L.tokResetAt) { tokRem = L.tokLimit; tokNote = '回復済み' } else tokNote = `あと${dur(L.tokResetAt - now)}で回復`
    }
    let reqRem = L.reqRemaining
    if (L.reqLimit && L.reqResetAt && now >= L.reqResetAt && e.provider !== 'groq') reqRem = L.reqLimit
    const rows = [
      e.tpd ? bar(e.tpd - e.tokensToday, e.tpd, '今日のトークン', '目安 (このアプリで数えた分から計算)') : '',
      bar(reqRem, L.reqLimit, e.provider === 'groq' ? '今日の残り回数' : '残りリクエスト', e.provider === 'groq' ? '' : (L.reqResetAt && now < L.reqResetAt ? `あと${dur(L.reqResetAt - now)}で回復` : '')),
      bar(tokRem, L.tokLimit, e.provider === 'groq' ? '1分の残りトークン' : '残りトークン', tokNote),
      bar(L.monthTokRemaining, L.monthTokLimit, '今月の残りトークン', '')
    ].join('')
    return `<div class="u-entry ${blocked ? 'blocked' : ''}">
      <div class="u-name"><b>${esc(e.label || prov)}</b><span class="muted">${esc(prov)} · ${esc(String(e.model || '').split('/').pop())}</span>${state}</div>
      ${rows || '<div class="muted small">このAIは残り回数を教えてくれません</div>'}
      <div class="u-foot">今日 ${e.requestsToday}回・${fmtNum(e.tokensToday)}トークン${e.cachedToday ? `<br>キャッシュで ${fmtNum(e.cachedToday)}トークン節約` : ''}</div>
    </div>`
  }).join('')
  card.innerHTML = `<div class="u-title">${icon('zap', 'inline')}AIの使用状況</div>${blocks}`
}
setInterval(() => { if (lastUsage && !document.hidden) renderUsage() }, 1000)
