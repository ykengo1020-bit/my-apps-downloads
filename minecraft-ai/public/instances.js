// インスタンス (ランチャーのライブラリ画面) と MOD の管理
let instances = []
let versions = []
let instSel = null // 詳しく見ているインスタンス
let installedMods = []
let modsOnline = true
let modResults = [], modOffset = 0, modTotal = 0
const LOADER_NAMES = { vanilla: 'バニラ', fabric: 'Fabric', quilt: 'Quilt', forge: 'Forge', neoforge: 'NeoForge' }
const LOADER_NOTE = {
  vanilla: 'MODなし',
  fabric: 'ボットが入れる',
  quilt: 'ボットが入れる',
  forge: '1.20.1まで ボットが入れる',
  neoforge: 'ボットが入れる (試験中)'
}
const INST_COLORS = ['#1bd96a', '#4f9cff', '#c78aff', '#ffa347', '#ff496e', '#ffc94a', '#2ed3c6', '#ff7ad9']
const cmpV = (a, b) => { const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number); for (let i = 0; i < 3; i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d } return 0 }
const activeInst = () => instances.find(i => i.active)
const instById = id => instances.find(i => i.id === id)

function instIcon(i, cls = '') {
  const l = (i.loader || 'vanilla')
  return `<span class="inst-ic ${cls}" style="--c:${esc(i.color)}">${icon('box')}<em>${esc(LOADER_NAMES[l][0])}</em></span>`
}
const instSub = i => `${i.version} · ${LOADER_NAMES[i.loader] || i.loader}`
function timeAgo(t) {
  if (!t) return 'まだ使っていません'
  const m = Math.round((Date.now() - t) / 60000)
  if (m < 1) return 'たった今'
  if (m < 60) return `${m}分前`
  if (m < 1440) return `${Math.round(m / 60)}時間前`
  return `${Math.round(m / 1440)}日前`
}

// ---------- サイドバーの切り替えボタン ----------
function renderInstSwitch() {
  const a = activeInst()
  if (!a) return
  $('#instSwitchIc').outerHTML = `<span class="inst-ic sm" id="instSwitchIc" style="--c:${esc(a.color)}">${icon('box')}</span>`
  $('#instSwitchName').textContent = a.name
  $('#instSwitchSub').textContent = instSub(a)
}
$('#instSwitch').addEventListener('click', ev => {
  ev.stopPropagation()
  const html = `<div class="ctx-label">インスタンスを切り替える</div>` + instances.map(i => `
    <button data-act="switch" data-arg="${esc(i.id)}" ${i.active ? 'disabled' : ''}>${instIcon(i, 'xs')}<span class="ctx-inst"><b>${esc(i.name)}</b><span>${esc(instSub(i))}</span></span>${i.active ? '<span class="ctx-hint">使用中</span>' : ''}</button>`).join('') +
    `<div class="ctx-sep"></div><button data-act="all">${icon('layers')}インスタンス一覧</button><button data-act="new">${icon('plus')}新しいインスタンス</button>`
  const r = $('#instSwitch').getBoundingClientRect()
  showMenu({ clientX: r.left, clientY: r.bottom + 6 }, html, (act, arg) => {
    if (act === 'switch') switchInstance(arg)
    if (act === 'all') { instSel = null; goPage('instances') }
    if (act === 'new') openInstModal()
  })
})

function switchInstance(id) {
  const i = instById(id)
  if (!i || i.active) return
  const anyOn = Object.values(botStates).some(s => s && s.status && s.status !== 'disconnected')
  if (anyOn && !confirm(`「${i.name}」に切り替えると、今つながっているボットは全員切断されます。切り替えますか？`)) return
  socket.emit('inst:switch', { id }, res => {
    if (!res.ok) return toast(res.error, 'error')
    toast(`「${i.name}」に切り替えました`)
  })
}

// ---------- ライブラリ (カード一覧) ----------
function renderInstances() {
  renderInstSwitch()
  if (!$('#page-instances').classList.contains('active')) return
  $('#instLibrary').classList.toggle('hidden', !!instSel)
  $('#instDetail').classList.toggle('hidden', !instSel)
  if (instSel) return renderInstDetail()
  $('#instCards').innerHTML = instances.map(i => `
    <article class="icard ${i.active ? 'active' : ''}" data-inst="${esc(i.id)}" style="--c:${esc(i.color)}" tabindex="0">
      <div class="icard-top">
        ${instIcon(i, 'lg')}
        <div class="icard-id"><div class="icard-name">${esc(i.name)}</div><div class="icard-sub">${esc(instSub(i))}</div></div>
        <button class="icon-btn" data-imenu="${esc(i.id)}" title="メニュー" aria-label="メニュー">${icon('more')}</button>
      </div>
      <dl class="icard-meta">
        <div><dt>サーバー</dt><dd>${esc(i.host)}:${esc(i.port)}</dd></div>
        <div><dt>ボット</dt><dd>${i.bots.length ? esc(i.bots.slice(0, 3).join('、')) + (i.bots.length > 3 ? ` ほか${i.bots.length - 3}人` : '') : 'なし'}</dd></div>
        <div><dt>MOD</dt><dd>${i.loader === 'vanilla' ? 'なし (バニラ)' : i.serverFolder ? 'サーバーのフォルダ' : 'アプリのフォルダ'}</dd></div>
      </dl>
      <div class="icard-foot">
        <span class="muted small">${i.active ? '使用中' : timeAgo(i.lastUsed)}</span>
        ${i.active ? `<span class="chip chip-on">${icon('check', 'inline')}使用中</span>` : `<button class="btn btn-sm btn-primary" data-iswitch="${esc(i.id)}">${icon('play', 'inline')}切り替える</button>`}
      </div>
    </article>`).join('') + `<button class="icard add" id="instCardAdd">${icon('plus')}<span>新しいインスタンス</span></button>`
}

$('#instCards').addEventListener('click', ev => {
  const b = ev.target.closest('button')
  if (b && b.id === 'instCardAdd') return openInstModal()
  if (b && b.dataset.iswitch) { ev.stopPropagation(); return switchInstance(b.dataset.iswitch) }
  if (b && b.dataset.imenu) { ev.stopPropagation(); return showInstMenu(b.dataset.imenu, ev) }
  const card = ev.target.closest('.icard[data-inst]')
  if (card) openInstDetail(card.dataset.inst)
})
$('#instCards').addEventListener('keydown', ev => { if (ev.key === 'Enter' && ev.target.matches('.icard[data-inst]')) openInstDetail(ev.target.dataset.inst) })
$('#instCards').addEventListener('contextmenu', ev => {
  const card = ev.target.closest('.icard[data-inst]')
  if (card) { ev.preventDefault(); showInstMenu(card.dataset.inst, ev) }
})
$('#instNewBtn').addEventListener('click', () => openInstModal())

function showInstMenu(id, ev) {
  const i = instById(id)
  if (!i) return
  showMenu(ev, `<div class="ctx-title">${instIcon(i, 'xs')}${esc(i.name)}</div>
    ${i.active ? '' : `<button data-act="switch">${icon('play')}切り替える</button>`}
    <button data-act="mods" ${i.loader === 'vanilla' ? 'disabled' : ''}>${icon('box')}MOD</button>
    <button data-act="edit">${icon('edit')}設定</button>
    <button data-act="dup">${icon('layers')}複製する</button>
    <div class="ctx-sep"></div>
    <button data-act="del" class="danger" ${i.active ? 'disabled' : ''}>${icon('trash')}削除</button>`, act => {
    if (act === 'switch') switchInstance(id)
    if (act === 'mods') openInstDetail(id, 'mods')
    if (act === 'edit') openInstDetail(id, 'settings')
    if (act === 'dup') socket.emit('inst:create', { name: `${i.name} のコピー`, color: i.color, loader: i.loader, version: i.version, host: i.host, port: i.port, serverFolder: i.serverFolder, copyBots: true, copyAi: true }, r => r.ok ? toast('複製しました') : toast(r.error, 'error'))
    if (act === 'del' && confirm(`インスタンス「${i.name}」を削除しますか？\n(サーバーのフォルダやMODのファイルは消えません)`)) socket.emit('inst:delete', { id }, r => { if (!r.ok) toast(r.error, 'error') })
  })
}

// ---------- 詳しく見る ----------
let itab = 'mods'
function openInstDetail(id, tab) {
  instSel = id
  const i = instById(id)
  itab = tab || (i && i.loader === 'vanilla' ? 'settings' : 'mods')
  goPage('instances')
  renderInstances()
  if (itab === 'mods') loadMods()
}
$('#instBack').addEventListener('click', () => { instSel = null; renderInstances() })
$$('[data-itab]').forEach(t => t.addEventListener('click', () => { itab = t.dataset.itab; renderInstDetail(); if (itab === 'mods') loadMods() }))

function renderInstDetail() {
  const i = instById(instSel)
  if (!i) { instSel = null; return renderInstances() }
  $('#instHero').style.setProperty('--c', i.color)
  $('#instHero').innerHTML = `${instIcon(i, 'xl')}
    <div class="ih-text"><h1>${esc(i.name)}</h1><div class="ih-sub">${esc(instSub(i))} · ${esc(i.host)}:${esc(i.port)}</div>
      <div class="ih-note muted small">${esc(LOADER_NOTE[i.loader] || '')}${i.loader !== 'vanilla' && i.modsFolder ? ` · MOD: ${esc(i.modsFolder)}` : ''}</div></div>
    <div class="ih-actions">${i.active ? `<span class="chip chip-on">${icon('check', 'inline')}使用中</span>` : `<button class="btn btn-primary" data-iswitch-hero>${icon('play', 'inline')}このインスタンスに切り替える</button>`}</div>`
  const hb = $('#instHero [data-iswitch-hero]')
  if (hb) hb.onclick = () => switchInstance(i.id)
  $$('[data-itab]').forEach(t => t.classList.toggle('active', t.dataset.itab === itab))
  $('#itab-mods').classList.toggle('hidden', itab !== 'mods')
  $('#itab-settings').classList.toggle('hidden', itab !== 'settings')
  if (itab === 'settings') renderInstEdit(i)
  if (itab === 'mods') renderMods()
}

// ---------- インスタンスの入力欄 (作る画面と設定で共通) ----------
function instFieldsHtml(i, prefix) {
  return `
    <label class="field"><span>名前</span><input name="name" maxlength="32" value="${esc(i.name || '')}" placeholder="例: 工業MODサーバー" required></label>
    <div class="field"><span>色</span><div class="swatches">${INST_COLORS.map(c => `<button type="button" class="sw ${c === i.color ? 'on' : ''}" data-c="${c}" style="--g:${c}" aria-label="色 ${c}"></button>`).join('')}</div></div>
    <div class="field full"><span>MODローダー</span><div class="seg loader-seg">${Object.keys(LOADER_NAMES).map(l => `<button type="button" class="seg-btn ${l === i.loader ? 'on' : ''}" data-loader="${l}"><b>${LOADER_NAMES[l]}</b><small>${LOADER_NOTE[l]}</small></button>`).join('')}</div></div>
    <label class="field"><span>Minecraftのバージョン</span><select name="version">${versions.map(v => `<option ${v === i.version ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
    <div class="field two"><label><span>サーバーのアドレス</span><input name="host" value="${esc(i.host || 'localhost')}"></label><label><span>ポート</span><input name="port" type="number" min="1" max="65535" value="${esc(i.port || 25565)}"></label></div>
    <div class="field full"><span>サーバーのフォルダ <em class="muted">空欄なら、MODは MinecraftAI フォルダの中 (instances/インスタンス名/mods) に入ります</em></span>
      <div class="folder-row"><input name="serverFolder" value="${esc(i.serverFolder || '')}" placeholder="例: C:\\Users\\あなた\\Desktop\\server"><button type="button" class="btn" data-pick>${icon('folder', 'inline')}選ぶ</button></div>
      <div class="detect muted small" data-detect></div></div>`
}
function bindInstFields(root, state, onChange) {
  root.querySelectorAll('.sw').forEach(b => b.addEventListener('click', () => { state.color = b.dataset.c; root.querySelectorAll('.sw').forEach(x => x.classList.toggle('on', x === b)); onChange() }))
  root.querySelectorAll('[data-loader]').forEach(b => b.addEventListener('click', () => { state.loader = b.dataset.loader; root.querySelectorAll('[data-loader]').forEach(x => x.classList.toggle('on', x === b)); onChange() }))
  root.querySelectorAll('input, select').forEach(x => x.addEventListener('input', onChange))
  const folder = root.querySelector('[name=serverFolder]')
  const detect = () => {
    const f = folder.value.trim()
    const out = root.querySelector('[data-detect]')
    if (!f) { out.textContent = ''; return }
    socket.emit('inst:detect', { folder: f }, r => {
      if (!r.ok) return
      if (r.note) { out.innerHTML = `${icon('alert', 'inline ng')} ${esc(r.note)}`; if (!r.loader) return }
      const found = []
      if (r.loader) { found.push(LOADER_NAMES[r.loader]); state.loader = r.loader; root.querySelectorAll('[data-loader]').forEach(x => x.classList.toggle('on', x.dataset.loader === r.loader)) }
      if (r.version) { found.push(r.version); const sel = root.querySelector('[name=version]'); if (![...sel.options].some(o => o.value === r.version)) sel.insertAdjacentHTML('afterbegin', `<option>${esc(r.version)}</option>`); sel.value = r.version }
      if (r.port) { found.push(`ポート ${r.port}`); root.querySelector('[name=port]').value = r.port }
      if (found.length) out.innerHTML = `${icon('check', 'inline ok')} フォルダから見つけました: ${esc(found.join(' · '))}${r.hasMods ? '' : ' (mods フォルダはまだありません。MODを入れると作ります)'}`
      onChange()
    })
  }
  folder.addEventListener('change', detect)
  root.querySelector('[data-pick]').addEventListener('click', async () => {
    if (window.desktopApp && window.desktopApp.pickFolder) {
      const f = await window.desktopApp.pickFolder('サーバーのフォルダを選ぶ', folder.value || undefined)
      if (f) { folder.value = f; detect() }
    } else {
      const f = prompt('サーバーのフォルダの場所を入れてください (例: C:\\Users\\あなた\\Desktop\\server)', folder.value)
      if (f !== null) { folder.value = f.trim(); detect() }
    }
  })
  return detect
}
function readInstFields(root, state) {
  const v = n => root.querySelector(`[name=${n}]`).value.trim()
  return { name: v('name'), color: state.color, loader: state.loader, version: v('version'), host: v('host'), port: Number(v('port')) || 25565, serverFolder: v('serverFolder') }
}

// ---------- 設定タブ ----------
function renderInstEdit(i) {
  const form = $('#instEditForm')
  if (form.dataset.for === i.id && form.contains(document.activeElement)) return
  form.dataset.for = i.id
  const state = { color: i.color, loader: i.loader }
  form.innerHTML = `<div class="inst-fields">${instFieldsHtml(i)}</div>
    <div class="inst-edit-actions"><button class="btn btn-danger" type="button" data-del ${i.active ? 'disabled title="使用中は消せません"' : ''}>${icon('trash', 'inline')}削除</button><button class="btn btn-primary">${icon('save', 'inline')}保存</button></div>`
  bindInstFields(form, state, () => {})
  form.onsubmit = ev => {
    ev.preventDefault()
    const d = readInstFields(form, state)
    if (!d.name) return toast('名前を入れてください', 'error')
    socket.emit('inst:update', { id: i.id, ...d }, r => r.ok ? toast(i.active ? '保存しました (ボットはつなぎ直すと新しい設定になります)' : '保存しました') : toast(r.error, 'error'))
  }
  form.querySelector('[data-del]').onclick = () => {
    if (confirm(`インスタンス「${i.name}」を削除しますか？\n(サーバーのフォルダやMODのファイルは消えません)`)) socket.emit('inst:delete', { id: i.id }, r => { if (!r.ok) return toast(r.error, 'error'); instSel = null; renderInstances() })
  }
}

// ---------- 作るダイアログ ----------
let imState = {}
function openInstModal() {
  hideMenu()
  const a = activeInst() || {}
  imState = { color: INST_COLORS[instances.length % INST_COLORS.length], loader: 'fabric' }
  const draft = { name: '', color: imState.color, loader: 'fabric', version: a.version || '1.20.1', host: 'localhost', port: 25565, serverFolder: '' }
  $('#imFields').innerHTML = instFieldsHtml(draft)
  bindInstFields($('#imFields'), imState, renderImPreview)
  renderImPreview()
  $('#instModal').classList.remove('hidden')
  setTimeout(() => $('#imFields [name=name]').focus(), 30)
}
function renderImPreview() {
  const d = readInstFields($('#imFields'), imState)
  $('#imIc').outerHTML = `<span class="inst-ic lg" id="imIc" style="--c:${esc(imState.color)}">${icon('box')}<em>${esc(LOADER_NAMES[imState.loader][0])}</em></span>`
  $('#instForm').style.setProperty('--g', imState.color)
  $('#imPName').textContent = d.name || '新しいインスタンス'
  $('#imPSub').textContent = `${d.version} · ${LOADER_NAMES[imState.loader]} · ${d.host}:${d.port}`
}
$('#imCancel').addEventListener('click', () => $('#instModal').classList.add('hidden'))
$('#instModal').addEventListener('mousedown', ev => { if (ev.target.id === 'instModal') $('#instModal').classList.add('hidden') })
$('#instForm').addEventListener('submit', ev => {
  ev.preventDefault()
  const d = readInstFields($('#imFields'), imState)
  if (!d.name) return toast('名前を入れてください', 'error')
  socket.emit('inst:create', { ...d, copyBots: $('#imCopyBots').checked, copyAi: $('#imCopyAi').checked }, r => {
    if (!r.ok) return toast(r.error, 'error')
    $('#instModal').classList.add('hidden')
    toast(`インスタンス「${d.name}」を作りました`)
    if ($('#imSwitch').checked) socket.emit('inst:switch', { id: r.id }, rr => { if (!rr.ok) toast(rr.error, 'error') })
    openInstDetail(r.id)
  })
})
document.addEventListener('keydown', ev => { if (ev.key === 'Escape') $('#instModal').classList.add('hidden') })

// ================= MOD =================
function loadMods() {
  const i = instById(instSel)
  if (!i) return
  installedMods = []
  if (i.loader === 'vanilla') return renderMods()
  $('#modList').innerHTML = `<div class="muted small mod-empty">${icon('loader', 'inline spin')}MODを読み込み中…</div>`
  socket.emit('mods:list', { id: i.id }, r => {
    if (instSel !== i.id) return
    if (!r.ok) { $('#modList').innerHTML = `<div class="mod-empty ng">${esc(r.error)}</div>`; return }
    installedMods = r.mods
    modsOnline = r.online
    renderMods()
  })
}

function modIcon(src) {
  return src ? `<img class="mod-ic" src="${esc(src)}" alt="" loading="lazy">` : `<span class="mod-ic none">${icon('box')}</span>`
}

function renderMods() {
  const i = instById(instSel)
  if (!i) return
  const note = $('#modsNote')
  const blocked = i.loader === 'vanilla' ? 'バニラのインスタンスにはMODを入れられません。「設定」でMODローダーを選んでください。'
    : ''
  $('.mods-toolbar').classList.toggle('disabled', !!blocked)
  note.innerHTML = blocked ? `${icon('info', 'inline')}${blocked}`
    : !i.serverFolder ? `${icon('info', 'inline')}MODは <b>${esc(i.modsFolder)}</b> に入ります。サーバーで使うときは、このフォルダの中身をサーバーの mods フォルダにコピーするか、「設定」でサーバーのフォルダを選んでください。${!modsOnline ? ' <span class="ng">Modrinthにつながらないので、名前と更新は調べられませんでした。</span>' : ''}`
    : `${icon('info', 'inline')}MODを入れたり外したりしたら、<b>サーバーを再起動</b>すると反映されます。${i.loader === 'forge' && cmpV(i.version, '1.20.1') > 0 ? ' Forge 1.20.2以降のサーバーには、まだボットが入れません。' : ''}${!modsOnline ? ' <span class="ng">Modrinthにつながらないので、名前と更新は調べられませんでした。</span>' : ''}`
  if (blocked) { $('#modList').innerHTML = ''; $('#modCount').textContent = ''; return }
  const f = $('#modFilter').value.trim().toLowerCase()
  const list = installedMods.filter(m => !f || `${m.title || ''} ${m.name || ''} ${m.file}`.toLowerCase().includes(f))
  const updates = installedMods.filter(m => m.update)
  $('#modCount').textContent = `${installedMods.length}個${updates.length ? ` · 更新 ${updates.length}` : ''}`
  $('#modsUpdateAll').classList.toggle('hidden', !updates.length)
  $('#modList').innerHTML = list.length ? list.map(m => {
    const clientOnly = m.serverSide === 'unsupported' || m.environment === 'client'
    return `<div class="mod-row ${m.enabled ? '' : 'off'}" data-file="${esc(m.file)}">
      ${modIcon(m.iconUrl || m.icon)}
      <div class="mod-main">
        <div class="mod-name">${esc(m.title || m.name || m.file)}${clientOnly ? '<span class="tag warn">クライアント専用</span>' : ''}${!m.projectId && modsOnline ? '<span class="tag">Modrinth以外</span>' : ''}</div>
        <div class="mod-sub muted small">${esc(m.versionNumber || m.version || '')}<span class="mod-file">${esc(m.file)}</span></div>
      </div>
      ${m.update ? `<button class="btn btn-sm btn-primary" data-mupdate title="${esc(m.update.versionNumber)} に更新">${icon('download', 'inline')}更新</button>` : ''}
      <input type="checkbox" class="switch" data-mtoggle ${m.enabled ? 'checked' : ''} title="${m.enabled ? 'オン' : 'オフ'}" aria-label="${esc(m.title || m.file)} を使う">
      <button class="icon-btn danger" data-mdel title="削除" aria-label="削除">${icon('trash')}</button>
    </div>`
  }).join('') : `<div class="muted small mod-empty">${installedMods.length ? '見つかりません' : 'まだMODが入っていません。「MODを探す」から追加できます。'}</div>`
  renderModResults()
}
$('#modFilter').addEventListener('input', renderMods)
$('#modsRefresh').addEventListener('click', loadMods)
$('#modsFolder').addEventListener('click', () => socket.emit('mods:openFolder', { id: instSel }, r => { if (!r.ok) toast(r.error, 'error') }))
$('#modList').addEventListener('click', ev => {
  const row = ev.target.closest('.mod-row')
  if (!row) return
  const m = installedMods.find(x => x.file === row.dataset.file)
  if (ev.target.closest('[data-mdel]')) {
    if (!confirm(`「${m.title || m.name || m.file}」を削除しますか？`)) return
    socket.emit('mods:remove', { id: instSel, file: m.file }, r => { if (!r.ok) return toast(r.error, 'error'); toast('削除しました'); loadMods() })
  }
  if (ev.target.closest('[data-mupdate]')) updateMod(m)
})
$('#modList').addEventListener('change', ev => {
  if (!ev.target.matches('[data-mtoggle]')) return
  const row = ev.target.closest('.mod-row')
  socket.emit('mods:toggle', { id: instSel, file: row.dataset.file, enabled: ev.target.checked }, r => { if (!r.ok) toast(r.error, 'error'); loadMods() })
})
function updateMod(m) {
  return new Promise(res => socket.emit('mods:update', { id: instSel, file: m.file, versionId: m.update.versionId }, r => {
    if (!r.ok) toast(`${m.title || m.file}: ${r.error}`, 'error')
    res(r)
  }))
}
$('#modsUpdateAll').addEventListener('click', async () => {
  const list = installedMods.filter(m => m.update)
  $('#modsUpdateAll').disabled = true
  for (const m of list) await updateMod(m)
  $('#modsUpdateAll').disabled = false
  toast(`${list.length}個のMODを更新しました`)
  loadMods()
})

// ---------- Modrinth で探す ----------
$('#modsBrowseBtn').addEventListener('click', () => {
  $('#modBrowse').classList.remove('hidden')
  $('.mods-layout').classList.add('browsing')
  if (!modResults.length) searchMods()
  setTimeout(() => $('#modQuery').focus(), 30)
})
$('#modBrowseClose').addEventListener('click', () => { $('#modBrowse').classList.add('hidden'); $('.mods-layout').classList.remove('browsing') })
let searchTimer = null
$('#modQuery').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => searchMods(), 350) })
$('#modSort').addEventListener('change', () => searchMods())
$('#modSearchForm').addEventListener('submit', ev => { ev.preventDefault(); searchMods() })
$('#modMore').addEventListener('click', () => searchMods(true))

function searchMods(more) {
  const i = instById(instSel)
  if (!i) return
  if (!more) { modOffset = 0; modResults = []; $('#modResults').innerHTML = `<div class="muted small mod-empty">${icon('loader', 'inline spin')}探しています…</div>` }
  socket.emit('mods:search', { id: i.id, query: $('#modQuery').value.trim(), index: $('#modSort').value, offset: modOffset }, r => {
    if (!r.ok) { $('#modResults').innerHTML = `<div class="mod-empty ng">${esc(r.error)}</div>`; return }
    modResults = more ? modResults.concat(r.hits) : r.hits
    modTotal = r.total
    modOffset = modResults.length
    renderModResults()
  })
}
const fmtDl = n => n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n)
function renderModResults() {
  if ($('#modBrowse').classList.contains('hidden')) return
  const have = new Set(installedMods.map(m => m.projectId).filter(Boolean))
  if (!modResults.length) { if (!$('#modResults').querySelector('.spin')) $('#modResults').innerHTML = '<div class="muted small mod-empty">見つかりませんでした</div>'; $('#modMore').classList.add('hidden'); return }
  $('#modResults').innerHTML = modResults.map(h => {
    const inst = have.has(h.project_id)
    const clientOnly = h.server_side === 'unsupported'
    return `<div class="mres" data-pid="${esc(h.project_id)}">
      ${modIcon(h.icon_url)}
      <div class="mres-main">
        <div class="mres-name">${esc(h.title)} <span class="muted small">by ${esc(h.author)}</span></div>
        <div class="mres-desc">${esc(h.description)}</div>
        <div class="mres-meta muted small">${icon('download', 'inline')}${fmtDl(h.downloads)}${clientOnly ? ' <span class="tag warn">クライアント専用 (サーバーには不要)</span>' : h.client_side === 'required' ? ' <span class="tag">遊ぶ人もMODが必要</span>' : ''}</div>
      </div>
      <button class="btn btn-sm ${inst ? '' : 'btn-primary'}" data-minstall ${inst ? 'disabled' : ''}>${inst ? '入っています' : '入れる'}</button>
    </div>`
  }).join('')
  $('#modMore').classList.toggle('hidden', modResults.length >= modTotal)
}
$('#modResults').addEventListener('click', ev => {
  const b = ev.target.closest('[data-minstall]')
  if (!b) return
  const row = b.closest('.mres')
  const h = modResults.find(x => x.project_id === row.dataset.pid)
  if (h.server_side === 'unsupported' && !confirm(`「${h.title}」はクライアント専用のMODです。サーバーに入れても動かないことが多いです。入れますか？`)) return
  b.disabled = true
  b.innerHTML = `${icon('loader', 'inline spin')}入れています…`
  socket.emit('mods:install', { id: instSel, projectId: h.project_id }, r => {
    if (!r.ok) { b.disabled = false; b.textContent = '入れる'; return toast(r.error, 'error') }
    const extra = r.added.length > 1 ? ` (必要なMOD ${r.added.length - 1}個も入れました)` : ''
    toast(`「${h.title}」を入れました${extra}。サーバーを再起動すると使えます`)
    loadMods()
  })
})

// ================= 更新 =================
socket.on('init', d => { instances = d.instances || []; versions = d.versions || []; renderInstances() })
socket.on('instances', list => { instances = list; renderInstances() })
$$('.nav-item').forEach(b => b.addEventListener('click', () => { if (b.dataset.page === 'instances') { renderInstances(); if (instSel && itab === 'mods') loadMods() } }))
