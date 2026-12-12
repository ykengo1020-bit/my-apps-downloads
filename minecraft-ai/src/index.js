// Minecraft AI - サーバー起動 (GUI + 複数ボット)
const path = require('path')
const http = require('http')
const { exec } = require('child_process')
const express = require('express')
const { Server } = require('socket.io')
const { loadConfig, saveConfig, deepMerge } = require('./config')
const { BotManager } = require('./bot')
const ai = require('./ai')
const { ACTION_DOCS } = require('./actions')
const { GameAssets } = require('./assets')
const blueprints = require('./blueprints')
const skins = require('./skins')
const { GroupCoordinator } = require('./group')

let config = loadConfig()
const { Instances } = require('./instances')
const mods = require('./mods')
const inst = new Instances({ getConfig: () => config, saveConfig: c => saveConfig(c) })
inst.ensure()
// 保存するときは、今の中身をインスタンスにもしまう
const persist = c => { inst.snapshot(); saveConfig(c) }
const app = express()
app.use(express.static(path.join(__dirname, '..', 'public')))

// アイテム画像と日本語名 (パソコンのMinecraft本体から読む)
const assets = new GameAssets(() => config)
app.get('/tex/:dir/:name.png', (req, res) => {
  const png = assets.texture(req.params.dir + '/' + req.params.name)
  if (!png) return res.status(404).end()
  res.set('Cache-Control', 'public, max-age=86400').type('png').send(png)
})
app.get('/icons', (req, res) => {
  const names = String(req.query.names || '').split(',').slice(0, 200)
  res.json(Object.fromEntries(names.map(n => [n, assets.iconInfo(n)])))
})
app.get('/skin/:name.png', (req, res) => {
  const f = skins.appSkinPath(req.params.name)
  if (!require('fs').existsSync(f)) return res.status(404).end()
  res.set('Cache-Control', 'no-cache').sendFile(f)
})
app.get('/lang.json', (req, res) => res.json({ ...assets.status(), names: assets.lang }))
const server = http.createServer(app)
const io = new Server(server, { maxHttpBufferSize: 64 * 1024 * 1024 }) // Litematicaの設計図を受け取れるように大きめ
blueprints.onChanged(() => io.emit('bp:changed'))

// ================= ボットの管理 =================
const bots = new Map() // id -> BotManager

const registry = {
  isManagedName(name) {
    const n = String(name || '').toLowerCase()
    return [...bots.values()].some(m => m.botCfg.username.toLowerCase() === n || m.name.toLowerCase() === n)
  },
  setAutonomous(id, on) {
    const b = config.bots.find(x => x.id === id)
    const m = bots.get(id)
    if (!b || !m) return
    b.autonomous = !!on
    m.botCfg = b
    persist(config)
    m.setAutonomous(b.autonomous)
    io.emit('bots', botList())
  },
  team: null,
  getLoader() { const a = inst.active(); return a ? a.loader : 'vanilla' },
  firstOnlineId() {
    const m = [...bots.values()].find(x => x.status === 'connected')
    return m ? m.id : null
  },
  otherNames(id) {
    return [...bots.values()].filter(m => m.id !== id).map(m => m.name)
  }
}

const team = new GroupCoordinator({
  getConfig: () => config,
  saveConfig: c => persist(c),
  bots,
  emit: list => io.emit('groups', list)
})
registry.team = team

function addManager(botCfg) {
  const m = new BotManager(() => config, botCfg, registry)
  m.on('log', entry => io.emit('log', { botId: m.id, entry }))
  // 状態の送信は最大5回/秒。間引いたときも最後の状態は必ず送る
  let last = 0, timer = null
  m.on('state', () => {
    const send = () => { last = Date.now(); timer = null; io.emit('state', { botId: m.id, state: m.getState() }) }
    const wait = 200 - (Date.now() - last)
    if (wait <= 0) send()
    else if (!timer) timer = setTimeout(send, wait)
  })
  m.on('msaCode', data => io.emit('msaCode', { botId: m.id, ...data }))
  bots.set(botCfg.id, m)
  return m
}

function syncBots() {
  // 設定のボット一覧に合わせて増やす・減らす・名前を変える
  const ids = new Set(config.bots.map(b => b.id))
  for (const [id, m] of bots) {
    if (!ids.has(id)) {
      m.disconnect(true)
      m.goalRunner.clear()
      bots.delete(id)
    }
  }
  for (const b of config.bots) {
    const m = bots.get(b.id)
    if (m) m.botCfg = b
    else addManager(b)
  }
  team.prune()
  io.emit('bots', botList())
}

function botList() {
  return config.bots.map(b => ({ id: b.id, username: b.username, personality: b.personality, autonomous: !!b.autonomous, skin: skins.hasSkin(b.username), state: bots.get(b.id)?.getState() }))
}

function getBot(id) {
  return bots.get(id) || bots.values().next().value
}

config.bots.forEach(addManager)
ai.onUsage(u => io.emit('usage', u))

function publicConfig() {
  // APIキーは画面に戻すときに伏せる
  const c = JSON.parse(JSON.stringify(config))
  c.ai.hasApiKey = !!config.ai.apiKey
  c.ai.apiKey = config.ai.apiKey ? '********' : ''
  c.ai.fallbacks = (config.ai.fallbacks || []).map(f => ({ ...f, hasApiKey: !!f.apiKey, apiKey: f.apiKey ? '********' : '' }))
  return c
}

function connectAll() {
  // サーバーの連続ログイン制限に引っかからないよう、少しずつずらして接続
  let delay = 0
  for (const m of bots.values()) {
    if (m.status !== 'disconnected') continue
    setTimeout(() => m.connect(), delay)
    delay += 4500
  }
}

// ================= 画面との通信 =================
io.on('connection', socket => {
  socket.emit('init', {
    config: publicConfig(),
    providers: ai.PROVIDERS,
    actions: ACTION_DOCS,
    bots: botList(),
    logs: Object.fromEntries([...bots].map(([id, m]) => [id, m.logs.slice(-200)])),
    usage: ai.getUsage(),
    groups: team.list(),
    instances: inst.publicList(),
    versions: require('mineflayer/lib/version').testedVersions.slice().reverse()
  })

  const withBot = (data, fn) => {
    const m = getBot(data && data.botId)
    if (!m) return
    fn(m, data || {})
  }

  socket.on('bot:connect', d => withBot(d, m => m.connect()))
  socket.on('bot:disconnect', d => withBot(d, m => m.disconnect()))
  socket.on('bots:connectAll', connectAll)
  socket.on('bots:disconnectAll', () => bots.forEach(m => { if (m.status !== 'disconnected') m.disconnect() }))

  socket.on('bot:say', d => withBot(d, m => {
    if (!m.bot) return m.log('error', 'ボットが接続されていません')
    m.log('you', d.text, m.name)
    m.say(d.text, false)
  }))

  socket.on('bot:instruct', d => withBot(d, m => {
    if (!m.bot) return m.log('error', 'ボットが接続されていません')
    if (config.ai.provider === 'none') return m.log('error', 'AIが「なし」になっています。設定画面でAIを選んでください')
    m.log('you', `(AIへの指示) ${d.text}`, '管理者')
    m.askAI('管理者', d.text, true)
  }))

  socket.on('bot:action', d => withBot(d, m => {
    if (!m.bot) return m.log('error', 'ボットが接続されていません')
    const action = d.action || {}
    const requester = action.player || config.behavior.owner.split(',')[0].trim() || m.nearestPlayerName()
    m.runActions([action], requester)
  }))

  socket.on('goal:start', (d, cb) => withBot(d, async m => {
    try {
      const requester = config.behavior.owner.split(',')[0].trim() || m.nearestPlayerName()
      await m.goalRunner.start(String(d.text || '').trim(), requester)
      cb && cb({ ok: true })
    } catch (e) {
      cb && cb({ ok: false, error: e.message })
    }
  }))
  socket.on('goal:stop', d => withBot(d, m => m.goalRunner.stop()))
  socket.on('bot:autonomous', d => withBot(d, m => {
    const b = config.bots.find(x => x.id === m.id)
    if (!b) return
    b.autonomous = !!d.on
    m.botCfg = b
    persist(config)
    m.setAutonomous(b.autonomous)
    io.emit('bots', botList())
  }))
  socket.on('goal:clear', d => withBot(d, m => m.goalRunner.clear()))

  // ---- インスタンス ----
  const emitInstances = () => io.emit('instances', inst.publicList())
  socket.on('inst:list', (_, cb) => cb && cb(inst.publicList()))
  socket.on('inst:create', (d, cb) => reply(cb, () => { const i = inst.create(d || {}); emitInstances(); return { id: i.id } }))
  socket.on('inst:update', (d, cb) => reply(cb, () => {
    const isActive = inst.active() && inst.active().id === d.id
    inst.update(d.id, d)
    emitInstances()
    if (isActive) io.emit('config', publicConfig())
  }))
  socket.on('inst:delete', (d, cb) => reply(cb, () => { inst.remove(d.id); emitInstances() }))
  socket.on('inst:detect', (d, cb) => reply(cb, () => inst.detect(d && d.folder)))
  socket.on('inst:switch', (d, cb) => reply(cb, () => {
    if (inst.active() && inst.active().id === d.id) return
    // ボットを全員切断して、中身を入れ替える
    for (const g of team.groups) team.stop(g.id, 'インスタンスを切り替えた')
    for (const m of bots.values()) { try { m.disconnect(true); m.goalRunner.clear() } catch (_) {} }
    bots.clear()
    const target = inst.switchTo(d.id)
    syncBots()
    io.emit('config', publicConfig())
    io.emit('groups', team.list())
    emitInstances()
    console.log(`インスタンス「${target.name}」に切り替えました`)
  }))

  // ---- MOD ----
  const instOf = id => { const i = inst.list.find(x => x.id === id); if (!i) throw new Error('インスタンスが見つかりません'); return i }
  const modTask = (name, fn) => socket.on(name, async (d, cb) => {
    try { cb && cb({ ok: true, ...(await fn(d || {})) }) } catch (e) { cb && cb({ ok: false, error: e.message }) }
  })
  modTask('mods:list', async d => mods.listInstalled(instOf(d.id)))
  modTask('mods:search', async d => mods.search(instOf(d.id), d))
  modTask('mods:install', async d => mods.install(instOf(d.id), d.projectId, d))
  modTask('mods:update', async d => mods.update(instOf(d.id), d.file, d.versionId))
  modTask('mods:toggle', async d => ({ file: mods.setEnabled(instOf(d.id), d.file, d.enabled) }))
  modTask('mods:remove', async d => { mods.remove(instOf(d.id), d.file); return {} })
  modTask('mods:openFolder', async d => {
    const dir = mods.modsDir(instOf(d.id))
    exec(process.platform === 'win32' ? `explorer "${dir}"` : `xdg-open "${dir}"`, () => {})
    return {}
  })

  // ---- グループ ----
  const reply = (cb, fn) => { try { const v = fn(); cb && cb({ ok: true, ...(v || {}) }) } catch (e) { cb && cb({ ok: false, error: e.message }) } }
  const refreshBots = () => io.emit('bots', botList())
  socket.on('group:create', (d, cb) => reply(cb, () => { const g = team.create(d || {}); refreshBots(); return { id: g.id } }))
  socket.on('group:update', (d, cb) => reply(cb, () => { team.update(d.id, d) }))
  socket.on('group:delete', (d, cb) => reply(cb, () => { team.remove(d.id); refreshBots() }))
  socket.on('group:move', (d, cb) => reply(cb, () => { team.addMember(d.groupId || null, d.botId); refreshBots() }))
  socket.on('group:start', async (d, cb) => {
    try {
      const g = team.find(d.id)
      const leader = g ? team.leader(g) : null
      const requester = config.behavior.owner.split(',')[0].trim() || (leader ? leader.nearestPlayerName() : null)
      await team.start(d.id, d.text, requester)
      cb && cb({ ok: true })
    } catch (e) { cb && cb({ ok: false, error: e.message }) }
  })
  socket.on('group:stop', d => team.stop(d.id))
  socket.on('group:clear', d => team.clearTask(d.id))
  socket.on('group:note', d => { if (d && d.text) team.post(d.id, 'あなた', d.text, 'order') })
  socket.on('group:connect', d => {
    const g = team.find(d.id); if (!g) return
    let delay = 0
    for (const m of team.members(g)) {
      if (d.on === false) { if (m.status !== 'disconnected') m.disconnect(); continue }
      if (m.status !== 'disconnected') continue
      setTimeout(() => m.connect(), delay); delay += 4500
    }
  })

  socket.on('ai:clear', d => withBot(d, m => m.clearMemory()))

  // ---- スキン ----
  const skinFolders = () => (config.gui.skinFolders || []).filter(Boolean)
  socket.on('skin:status', (_, cb) => cb({ folders: skins.findInstances(skinFolders()) }))
  const applySkin = async (d, getBuf, cb) => {
    try {
      const b = config.bots.find(x => x.id === d.botId)
      if (!b) throw new Error('ボットが見つかりません')
      const places = skins.saveSkin(b.username, await getBuf(), skinFolders())
      io.emit('bots', botList())
      const m = bots.get(b.id)
      if (m && m.bot) m.applyServerSkin()
      cb({ ok: true, places })
    } catch (e) { cb({ ok: false, error: e.message }) }
  }
  socket.on('skin:upload', (d, cb) => applySkin(d, () => Buffer.from(String(d.dataUrl || '').replace(/^data:image\/png;base64,/, ''), 'base64'), cb))
  socket.on('skin:fromPlayer', (d, cb) => applySkin(d, () => skins.fetchPlayerSkin(String(d.player || '').trim()), cb))
  socket.on('skin:remove', (d, cb) => {
    const b = config.bots.find(x => x.id === d.botId)
    if (b) skins.removeSkin(b.username, skinFolders())
    io.emit('bots', botList()); cb && cb({ ok: true })
  })

  // ---- 設計図 ----
  socket.on('bp:list', (_, cb) => { try { cb({ ok: true, list: blueprints.list() }) } catch (e) { cb({ ok: false, error: e.message }) } })
  socket.on('bp:save', (bp, cb) => {
    try { const id = blueprints.save(bp); cb({ ok: true, id }); io.emit('bp:changed') } catch (e) { cb({ ok: false, error: e.message }) }
  })
  socket.on('bp:layer', (d, cb) => {
    const rows = blueprints.layer(d && d.id, d && d.y)
    cb(rows ? { ok: true, rows } : { ok: false, error: '設計図が見つかりません' })
  })
  // Litematica (.litematic) や設計図(.json) のファイルを受け取る
  socket.on('bp:import', async (d, cb) => {
    try {
      const name = String(d && d.fileName || '')
      const buf = Buffer.from(d.data)
      if (!buf.length) throw new Error('ファイルが空です')
      let res
      if (/\.litematic$/i.test(name)) res = await blueprints.importLitematic(buf, name)
      else if (/\.json$/i.test(name)) { const bp = JSON.parse(buf.toString('utf8')); res = { id: blueprints.save(bp), name: bp.name } }
      else throw new Error('.litematic か .json のファイルを選んでください')
      io.emit('bp:changed')
      cb({ ok: true, ...res })
    } catch (e) { cb({ ok: false, error: e.message }) }
  })
  socket.on('bp:delete', (id, cb) => { blueprints.remove(id); cb && cb({ ok: true }); io.emit('bp:changed') })
  socket.on('bp:generate', async (text, cb) => {
    try {
      if (config.ai.provider === 'none') throw new Error('AIが設定されていません')
      const bp = await blueprints.generate(config.ai, String(text || ''))
      const id = blueprints.save(bp)
      cb({ ok: true, id, name: bp.name }); io.emit('bp:changed')
    } catch (e) { cb({ ok: false, error: e.message }) }
  })
  // 設計図フォルダを開く (エクスプローラー)
  socket.on('bp:openFolder', () => {
    const fs = require('fs'); if (!fs.existsSync(blueprints.DIR)) fs.mkdirSync(blueprints.DIR, { recursive: true })
    if (process.platform === 'win32') exec(`explorer "${blueprints.DIR}"`)
  })

  socket.on('config:save', (newCfg, cb) => {
    try {
      if (newCfg.ai && newCfg.ai.apiKey === '********') newCfg.ai.apiKey = config.ai.apiKey
      if (newCfg.ai) delete newCfg.ai.hasApiKey
      if (newCfg.ai && Array.isArray(newCfg.ai.fallbacks)) {
        // 伏せたキー (********) は、同じ id の保存済みのキーに戻す
        const old = new Map((config.ai.fallbacks || []).map(f => [f.id, f]))
        newCfg.ai.fallbacks = newCfg.ai.fallbacks.slice(0, 8).map((f, i) => {
          const prev = old.get(f.id) || {}
          return {
            id: f.id || 'ai' + Date.now().toString(36) + i,
            provider: String(f.provider || 'none'), model: String(f.model || '').trim(), baseUrl: String(f.baseUrl || '').trim(),
            apiKey: f.apiKey === '********' ? (prev.apiKey || '') : String(f.apiKey || '').trim(),
            dailyTokens: Number(f.dailyTokens) || 0, enabled: f.enabled !== false
          }
        })
      }
      if (Array.isArray(newCfg.bots)) {
        const names = new Set()
        newCfg.bots = newCfg.bots
          .map((b, i) => ({ id: b.id || 'bot' + Date.now().toString(36) + i, username: String(b.username || '').trim().slice(0, 16), personality: String(b.personality || ''), autonomous: !!b.autonomous }))
          .filter(b => /^[A-Za-z0-9_]{3,16}$/.test(b.username) && !names.has(b.username.toLowerCase()) && names.add(b.username.toLowerCase()))
        if (!newCfg.bots.length) throw new Error('ボットが1人もいません (名前は英数字と_で3〜16文字)')
      }
      config = deepMerge(config, newCfg)
      config.server.port = Number(config.server.port) || 25565
      persist(config)
      syncBots()
      io.emit('config', publicConfig())
      bots.values().next().value?.log('system', '設定を保存しました')
      cb && cb({ ok: true })
    } catch (e) {
      cb && cb({ ok: false, error: e.message })
    }
  })

  socket.on('ai:models', async (aiCfg, cb) => {
    try {
      const merged = { ...config.ai, ...aiCfg }
      if (aiCfg.apiKey === '********') merged.apiKey = config.ai.apiKey
      cb({ ok: true, models: await ai.listModels(merged) })
    } catch (e) {
      cb({ ok: false, error: e.message })
    }
  })

  socket.on('ai:test', async (aiCfg, cb) => {
    try {
      const merged = { ...config.ai, ...aiCfg }
      if (aiCfg.apiKey === '********') merged.apiKey = config.ai.apiKey
      if (typeof aiCfg.fallbackIndex === 'number') {
        // 予備のAIのテスト
        const f = { ...(config.ai.fallbacks || [])[aiCfg.fallbackIndex], ...aiCfg.fallback }
        const prev = (config.ai.fallbacks || []).find(x => x.id === f.id)
        if (f.apiKey === '********') f.apiKey = prev ? prev.apiKey : ''
        const text = await ai.testOne({ ...config.ai, fallbacks: [], baseUrl: '', ...f, label: `予備${aiCfg.fallbackIndex + 1}` })
        return cb({ ok: true, text })
      }
      const text = await ai.testOne({ ...merged, label: 'メイン' })
      cb({ ok: true, text })
    } catch (e) {
      cb({ ok: false, error: e.message })
    }
  })
})

const PORT = Number(process.env.PORT) || config.gui.port || 3000
// デスクトップアプリ (desktop/main.js) から読み込まれたときは、準備ができたことを知らせる
let readyResolve, readyReject
const ready = new Promise((res, rej) => { readyResolve = res; readyReject = rej })
const asApp = !!process.versions.electron
server.listen(PORT, '127.0.0.1', () => {
  const url = `http://localhost:${PORT}`
  console.log('==============================================')
  console.log('  Minecraft AI コントロールパネル起動！')
  console.log(`  ブラウザで ${url} を開いてください`)
  console.log('  終了するにはこのウィンドウを閉じるか Ctrl+C')
  console.log('==============================================')
  readyResolve(url)
  if (config.gui.openBrowser && !process.env.NO_BROWSER && !asApp) {
    const cmd = process.platform === 'win32' ? `start "" "${url}"` : process.platform === 'darwin' ? `open ${url}` : `xdg-open ${url}`
    exec(cmd, () => {})
  }
})
server.on('error', e => {
  readyReject(e)
  if (asApp) return
  if (e.code === 'EADDRINUSE') {
    console.error(`ポート${PORT}は使用中です。すでに起動していないか確認するか、config.json の gui.port を変えてください`)
  } else console.error(e)
  process.exit(1)
})

// 終わるとき: ボットをきちんとサーバーから切断する
function shutdown() {
  for (const m of bots.values()) { try { if (m.status !== 'disconnected') m.disconnect() } catch (_) {} }
  try { server.close() } catch (_) {}
}
module.exports = { ready, shutdown, port: PORT }

const anyBot = () => bots.values().next().value
process.on('unhandledRejection', e => anyBot()?.log('error', `内部エラー: ${e && e.message ? e.message : e}`))
process.on('uncaughtException', e => anyBot()?.log('error', `内部エラー: ${e && e.message ? e.message : e}`))
