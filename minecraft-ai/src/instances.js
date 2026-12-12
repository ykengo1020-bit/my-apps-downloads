// インスタンス: ランチャーアプリのように「サーバー・バージョン・MODローダー・ボット・グループ・AI設定」を
// ひとまとめにして、いくつも作って切り替えられるようにする。
//
// しくみ: アプリのほかの部分はこれまでどおり config.server / bots / groups / ai を読む。
// 切り替えるときに、今の中身をインスタンスにしまって、別のインスタンスの中身を取り出す。
const fs = require('fs')
const path = require('path')

const FIELDS = ['server', 'bots', 'groups', 'ai']
const LOADERS = ['vanilla', 'fabric', 'quilt', 'forge', 'neoforge']
const COLORS = ['#1bd96a', '#4f9cff', '#c78aff', '#ffa347', '#ff496e', '#ffc94a', '#2ed3c6', '#ff7ad9']
// サーバーのフォルダを指定しないインスタンスは、アプリのフォルダの中に自分のフォルダを持つ
// (MinecraftAI/instances/<インスタンス名>/mods)
const APP_INSTANCES = path.join(__dirname, '..', 'instances')
const clone = o => JSON.parse(JSON.stringify(o === undefined ? null : o))

class Instances {
  constructor({ getConfig, saveConfig }) {
    this.getConfig = getConfig
    this.saveRaw = saveConfig
  }

  get cfg() { return this.getConfig() }
  get list() { return this.cfg.instances || [] }
  active() { return this.list.find(i => i.id === this.cfg.activeInstance) || this.list[0] }

  // 初めて使うとき: 今の設定から最初のインスタンスを作る
  ensure() {
    const cfg = this.cfg
    if (!Array.isArray(cfg.instances)) cfg.instances = []
    if (!cfg.instances.length) {
      const inst = {
        id: 'inst' + Date.now().toString(36),
        name: 'マイサーバー',
        color: COLORS[0],
        loader: 'fabric',
        serverFolder: '',
        createdAt: Date.now(),
        lastUsed: Date.now()
      }
      for (const f of FIELDS) inst[f] = clone(cfg[f])
      cfg.instances.push(inst)
      cfg.activeInstance = inst.id
      this.saveRaw(cfg)
    }
    if (!this.active()) cfg.activeInstance = cfg.instances[0].id
    let changed = false
    for (const i of cfg.instances) if (this.ensureFolder(i)) changed = true
    if (changed) this.saveRaw(cfg)
  }

  // インスタンス専用のフォルダを決めて作る。名前を変えてもフォルダは変えない
  ensureFolder(inst) {
    let changed = false
    if (!inst.dataFolder) {
      const base = safeDirName(inst.name) || inst.id
      let name = base, n = 2
      const used = new Set(this.list.filter(x => x !== inst && x.dataFolder).map(x => path.basename(x.dataFolder).toLowerCase()))
      while (used.has(name.toLowerCase())) name = `${base}-${n++}` // ほかのインスタンスと同じ名前なら番号を付ける
      inst.dataFolder = path.join(APP_INSTANCES, name)
      changed = true
    }
    try { fs.mkdirSync(path.join(inst.dataFolder, 'mods'), { recursive: true }) } catch (_) {}
    return changed
  }

  // MODを入れる場所: サーバーのフォルダが決まっていればそこ、なければアプリの中のフォルダ
  modsBase(inst) { return inst.serverFolder || inst.dataFolder }

  // 今の中身をインスタンスにしまう (保存のたびに呼ぶ)
  snapshot() {
    const inst = this.active()
    if (!inst) return
    for (const f of FIELDS) inst[f] = clone(this.cfg[f])
  }

  save() {
    this.snapshot()
    this.saveRaw(this.cfg)
  }

  summary(inst, active) {
    const s = inst.server || {}
    return {
      id: inst.id, name: inst.name, color: inst.color, loader: inst.loader || 'vanilla',
      version: s.version || '1.20.1', host: s.host, port: s.port, serverFolder: inst.serverFolder || '', dataFolder: inst.dataFolder || '',
      modsFolder: path.join(this.modsBase(inst) || '', 'mods'),
      bots: (inst.bots || []).map(b => b.username), groups: (inst.groups || []).length,
      ai: inst.ai ? `${inst.ai.provider}${inst.ai.model ? ' · ' + inst.ai.model : ''}` : '',
      createdAt: inst.createdAt, lastUsed: inst.lastUsed, active: !!active
    }
  }

  publicList() {
    this.snapshot()
    const a = this.active()
    return this.list.map(i => this.summary(i, a && i.id === a.id))
  }

  create(d = {}) {
    this.snapshot()
    const cfg = this.cfg
    const name = cleanName(d.name) || this.uniqueName('新しいインスタンス')
    if (this.list.some(i => i.name === name)) throw new Error('同じ名前のインスタンスがあります')
    const loader = LOADERS.includes(d.loader) ? d.loader : 'vanilla'
    const inst = {
      id: 'inst' + Date.now().toString(36),
      name,
      color: /^#[0-9a-f]{6}$/i.test(d.color || '') ? d.color : COLORS[this.list.length % COLORS.length],
      loader,
      serverFolder: String(d.serverFolder || '').trim(),
      createdAt: Date.now(),
      lastUsed: 0,
      server: { ...clone(cfg.server), host: String(d.host || 'localhost').trim() || 'localhost', port: Number(d.port) || 25565, version: String(d.version || cfg.server.version || '1.20.1') },
      // ボット: 「今のボットを使う」なら写す。そうでなければ1人だけ
      bots: d.copyBots ? clone(cfg.bots) : [{ id: 'bot1', username: 'AI_Bot', personality: '', autonomous: false }],
      groups: d.copyBots ? clone(cfg.groups || []) : [],
      // AI設定は基本的に写す (APIキーを入れ直さなくてよいように)
      ai: d.copyAi === false ? { ...clone(cfg.ai), apiKey: '', fallbacks: [] } : clone(cfg.ai)
    }
    this.ensureFolder(inst)
    cfg.instances.push(inst)
    this.saveRaw(cfg)
    return inst
  }

  uniqueName(base) {
    let n = base, i = 2
    while (this.list.some(x => x.name === n)) n = `${base} ${i++}`
    return n
  }

  update(id, d = {}) {
    const inst = this.list.find(i => i.id === id)
    if (!inst) throw new Error('インスタンスが見つかりません')
    const isActive = this.active() && this.active().id === id
    if (isActive) this.snapshot()
    if (d.name !== undefined) {
      const name = cleanName(d.name)
      if (!name) throw new Error('名前を入れてください')
      if (this.list.some(i => i.name === name && i.id !== id)) throw new Error('同じ名前のインスタンスがあります')
      inst.name = name
    }
    if (d.color && /^#[0-9a-f]{6}$/i.test(d.color)) inst.color = d.color
    if (d.loader && LOADERS.includes(d.loader)) inst.loader = d.loader
    if (d.serverFolder !== undefined) inst.serverFolder = String(d.serverFolder || '').trim()
    inst.server = inst.server || {}
    if (d.version) inst.server.version = String(d.version)
    if (d.host !== undefined) inst.server.host = String(d.host).trim() || 'localhost'
    if (d.port !== undefined) inst.server.port = Number(d.port) || 25565
    if (isActive) this.cfg.server = clone(inst.server)
    this.saveRaw(this.cfg)
    return inst
  }

  remove(id) {
    const a = this.active()
    if (a && a.id === id) throw new Error('使用中のインスタンスは消せません。先に別のインスタンスに切り替えてください')
    if (this.list.length <= 1) throw new Error('最後のインスタンスは消せません')
    this.cfg.instances = this.list.filter(i => i.id !== id)
    this.saveRaw(this.cfg)
  }

  // 切り替え: 今の中身をしまって、選んだインスタンスの中身を取り出す
  switchTo(id) {
    const target = this.list.find(i => i.id === id)
    if (!target) throw new Error('インスタンスが見つかりません')
    this.snapshot()
    const cfg = this.cfg
    for (const f of FIELDS) {
      if (target[f] !== undefined && target[f] !== null) cfg[f] = clone(target[f])
    }
    if (!Array.isArray(cfg.bots) || !cfg.bots.length) cfg.bots = [{ id: 'bot1', username: 'AI_Bot', personality: '' }]
    if (!Array.isArray(cfg.groups)) cfg.groups = []
    cfg.activeInstance = id
    target.lastUsed = Date.now()
    this.saveRaw(cfg)
    return target
  }

  // サーバーフォルダを見て、ローダー・バージョン・ポートを推測する
  detect(folder) {
    const out = { serverLike: false, loader: null, version: null, port: null, hasMods: false, note: '' }
    try {
      if (!folder || !fs.statSync(folder).isDirectory()) return { ...out, note: 'フォルダが見つかりません' }
    } catch (_) { return { ...out, note: 'フォルダが見つかりません' } }
    const has = p => fs.existsSync(path.join(folder, p))
    const list = safeList(folder)
    out.hasMods = has('mods')
    if (list.some(f => /^quilt-server-launch/i.test(f))) out.loader = 'quilt'
    else if (list.some(f => /^fabric-server-(launch|mc)/i.test(f)) || has('.fabric')) out.loader = 'fabric'
    else if (has(path.join('libraries', 'net', 'neoforged'))) out.loader = 'neoforge'
    else if (has(path.join('libraries', 'net', 'minecraftforge'))) out.loader = 'forge'
    else if (list.some(f => /\.jar$/i.test(f))) out.loader = 'vanilla'
    // バージョン: libraries/net/minecraft/server/<ver> や versions/<ver>、jarの名前から
    const verDirs = [path.join('libraries', 'net', 'minecraft', 'server'), 'versions']
    for (const d of verDirs) {
      const v = safeList(path.join(folder, d)).filter(x => /^\d+\.\d+(\.\d+)?/.test(x)).sort(cmpVer).pop()
      if (v) { out.version = v.match(/^\d+\.\d+(\.\d+)?/)[0]; break }
    }
    if (!out.version) {
      const j = list.map(f => f.match(/(?:^|[-_])(1\.\d+(?:\.\d+)?|2\d\.\d+(?:\.\d+)?)(?:[-_.]|$)/)).find(Boolean)
      if (j) out.version = j[1]
    }
    try {
      const props = fs.readFileSync(path.join(folder, 'server.properties'), 'utf8')
      const m = props.match(/^server-port=(\d+)/m)
      if (m) out.port = Number(m[1])
    } catch (_) {}
    out.serverLike = !!(out.loader || out.hasMods || has('server.properties'))
    if (!out.serverLike) out.note = 'サーバーのフォルダではないかもしれません (server.properties や mods が見つかりません)'
    return out
  }
}

// Windowsのフォルダ名に使えない文字を外す
function safeDirName(s) {
  return String(s || '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '').replace(/[. ]+$/, '').trim().slice(0, 40)
}
function safeList(dir) { try { return fs.readdirSync(dir) } catch (_) { return [] } }
function cmpVer(a, b) {
  const pa = a.split(/[.-]/).map(Number), pb = b.split(/[.-]/).map(Number)
  for (let i = 0; i < 3; i++) { const d = (pa[i] || 0) - (pb[i] || 0); if (d) return d }
  return 0
}
function cleanName(s) { return String(s || '').replace(/[\r\n\t]/g, ' ').trim().slice(0, 32) }

module.exports = { Instances, LOADERS, COLORS }
