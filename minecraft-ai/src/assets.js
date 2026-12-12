// パソコンに入っているMinecraft本体から、アイテムの画像と日本語名を読む
// (画像は配布せず、その場でユーザー自身のゲームファイルから読み込むだけ)
const fs = require('fs')
const os = require('os')
const path = require('path')
const zlib = require('zlib')

// ---------- 最小限のZIP読み取り (追加ライブラリなし) ----------
class Zip {
  constructor(file) {
    this.fd = fs.openSync(file, 'r')
    this.size = fs.fstatSync(this.fd).size
    this.entries = new Map()
    const tailLen = Math.min(this.size, 65557)
    const tail = Buffer.alloc(tailLen)
    fs.readSync(this.fd, tail, 0, tailLen, this.size - tailLen)
    let eocd = -1
    for (let i = tailLen - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
    if (eocd < 0) throw new Error('ZIPとして読めません')
    const count = tail.readUInt16LE(eocd + 10)
    const cdSize = tail.readUInt32LE(eocd + 12)
    const cdOff = tail.readUInt32LE(eocd + 16)
    const cd = Buffer.alloc(cdSize)
    fs.readSync(this.fd, cd, 0, cdSize, cdOff)
    let p = 0
    for (let i = 0; i < count; i++) {
      const method = cd.readUInt16LE(p + 10)
      const csize = cd.readUInt32LE(p + 20)
      const nameLen = cd.readUInt16LE(p + 28)
      const extraLen = cd.readUInt16LE(p + 30)
      const commentLen = cd.readUInt16LE(p + 32)
      const local = cd.readUInt32LE(p + 42)
      const name = cd.toString('utf8', p + 46, p + 46 + nameLen)
      this.entries.set(name, { method, csize, local })
      p += 46 + nameLen + extraLen + commentLen
    }
  }
  has(name) { return this.entries.has(name) }
  close() { try { fs.closeSync(this.fd) } catch (_) {} }
  read(name) {
    const e = this.entries.get(name)
    if (!e) return null
    const head = Buffer.alloc(30)
    fs.readSync(this.fd, head, 0, 30, e.local)
    const start = e.local + 30 + head.readUInt16LE(26) + head.readUInt16LE(28)
    const data = Buffer.alloc(e.csize)
    fs.readSync(this.fd, data, 0, e.csize, start)
    return e.method === 0 ? data : zlib.inflateRawSync(data)
  }
}

// ---------- Minecraftの場所を探す ----------
function candidateRoots() {
  const home = os.homedir()
  const appdata = process.env.APPDATA || path.join(home, 'AppData', 'Roaming')
  return [
    path.join(appdata, '.minecraft'),
    path.join(home, '.minecraft'),
    path.join(home, 'Library', 'Application Support', 'minecraft'),
    path.join(home, 'curseforge', 'minecraft', 'Install'),
    path.join(appdata, 'gdlauncher_carbon', 'data'),
    path.join(appdata, 'gdlauncher_next', 'datastore'),
    path.join(home, '.lunarclient', 'offline', 'multiver'),
    path.join(home, '.ftb')
  ]
}

// 指定フォルダの下から 1.20.1 の本体jarを探す (深さ制限つき)
function findJar(root, depth = 0) {
  if (depth > 4 || !fs.existsSync(root)) return null
  let list
  try { list = fs.readdirSync(root, { withFileTypes: true }) } catch (_) { return null }
  for (const d of list) if (d.isFile() && /^1\.20\.1(-client)?\.jar$/i.test(d.name)) return path.join(root, d.name)
  // versions/1.20.1 を優先して見る
  const order = list.filter(d => d.isDirectory()).sort((a, b) => (/versions|1\.20\.1|minecraft|libraries/.test(b.name) ? 1 : 0) - (/versions|1\.20\.1|minecraft|libraries/.test(a.name) ? 1 : 0))
  for (const d of order) {
    if (/^(saves|mods|logs|screenshots|resourcepacks|shaderpacks|crash-reports|node_modules|cache)$/i.test(d.name)) continue
    const f = findJar(path.join(root, d.name), depth + 1)
    if (f) return f
  }
  return null
}

function findLangFile(roots) {
  for (const root of roots) {
    for (const idx of ['5', '17', '16', '19']) {
      const indexFile = path.join(root, 'assets', 'indexes', idx + '.json')
      if (!fs.existsSync(indexFile)) continue
      try {
        const obj = JSON.parse(fs.readFileSync(indexFile, 'utf8')).objects['minecraft/lang/ja_jp.json']
        if (!obj) continue
        const f = path.join(root, 'assets', 'objects', obj.hash.slice(0, 2), obj.hash)
        if (fs.existsSync(f)) return f
      } catch (_) {}
    }
  }
  return null
}

class GameAssets {
  constructor(getConfig) {
    this.getConfig = getConfig
    try { this.mcData = require('minecraft-data')('1.20.1') } catch (_) { this.mcData = null }
    this.zip = null
    this.jarPath = null
    this.lang = {}
    this.cache = new Map()
    this.load()
  }

  load() {
    const custom = (this.getConfig().gui || {}).minecraftJar
    const roots = candidateRoots()
    // アプリのフォルダに置いた textures.zip を最優先で使う
    const local = path.join(__dirname, '..', 'textures.zip')
    try {
      this.jarPath = fs.existsSync(local) ? local : (custom && fs.existsSync(custom) ? custom : null)
      for (const r of roots) { if (this.jarPath) break; this.jarPath = findJar(r) }
      if (this.jarPath) this.zip = new Zip(this.jarPath)
    } catch (e) {
      console.log('[assets] Minecraft本体を読めませんでした:', e.message)
      this.zip = null
    }
    try {
      const f = findLangFile(roots)
      if (f) {
        const all = JSON.parse(fs.readFileSync(f, 'utf8'))
        for (const [k, v] of Object.entries(all)) {
          const m = k.match(/^(?:item|block)\.minecraft\.([a-z0-9_]+)$/)
          if (m && !this.lang[m[1]]) this.lang[m[1]] = v
        }
      }
    } catch (_) {}
    console.log(`[assets] アイテム画像: ${this.zip ? this.jarPath : '見つかりません (色付きの四角で表示します)'} / 日本語名: ${Object.keys(this.lang).length}件`)
  }

  status() {
    return { icons: !!this.zip, jar: this.jarPath, langCount: Object.keys(this.lang).length }
  }

  has(p) { return !!this.zip && this.zip.has('assets/minecraft/textures/' + p + '.png') }

  // テクスチャ1枚 (block/xxx や item/xxx)
  texture(p) {
    if (!this.zip || !/^(block|item)\/[a-z0-9_]+$/.test(p)) return null
    if (this.cache.has(p)) return this.cache.get(p)
    const png = this.zip.read('assets/minecraft/textures/' + p + '.png')
    this.cache.set(p, png)
    return png
  }

  // アイテムをどう描くか: 平らな絵 (flat) か、立体のブロック (cube)
  iconInfo(name) {
    if (!this.zip || !/^[a-z0-9_]+$/.test(name)) return null
    const key = 'info:' + name
    if (this.cache.has(key)) return this.cache.get(key)
    const mc = this.mcData
    const blockInfo = mc && mc.blocksByName[name]
    const first = (...list) => list.find(t => t && this.has(t))
    let info = null
    const itemTex = first('item/' + name, name === 'clock' && 'item/clock_00', name === 'compass' && 'item/compass_16', name === 'crossbow' && 'item/crossbow_standby', name === 'bow' && 'item/bow')
    const pane = /_pane$/.test(name) && first('block/' + name.replace(/_pane$/, ''))
    if (itemTex) info = { kind: 'flat', src: itemTex }
    else if (pane) info = { kind: 'flat', src: pane }
    else if (blockInfo && blockInfo.boundingBox === 'block') {
      // 階段・ハーフ・塀などは元の素材の見た目を使う
      const base = name.replace(/_(stairs|slab|wall|fence|fence_gate|pressure_plate|button)$/, '')
      const mat = [name, base, base + '_planks', base.replace(/_wood$/, '_log'), base.replace(/s$/, ''), base + '_block']
      const pick = suffix => first(...mat.map(m => 'block/' + m + suffix))
      const side = pick('_side') || pick('') || pick('_front')
      const top = pick('_top') || pick('_end') || side
      const front = pick('_front') || side
      if (side) {
        const tint = /^grass_block$/.test(name) ? 'grass' : /leaves$/.test(name) && !/cherry|azalea/.test(name) ? 'leaves' : ''
        info = { kind: 'cube', top, left: front, right: side, tint, half: /_slab$/.test(name) }
      }
    }
    if (!info && /chest$/.test(name)) info = { kind: 'cube', top: 'block/oak_planks', left: 'block/oak_planks', right: 'block/oak_planks', tint: '', half: false }
    if (!info) {
      const flat = first('block/' + name, 'block/' + name + '_front', 'block/' + name.replace(/_(wall_)?torch$/, '_torch'))
      if (flat) info = { kind: 'flat', src: flat }
    }
    this.cache.set(key, info)
    return info
  }
}

module.exports = { GameAssets, Zip }
