// 設計図 (建物のデータ) の保存・読み込み・チェック・AIでの作成
//
// 形式:
// {
//   "name": "小さな木の家",
//   "description": "説明",
//   "palette": { "P": "oak_planks", "G": "glass_pane", ".": "air" },
//   "layers": [               // layers[0] がいちばん下 (地面の高さ)
//     ["PPPPP", "P...P", ...] // 1行 = 南北の1列 (上が北)、1文字 = 東西の1マス (左が西)
//   ]
// }
// パレットには向きなどの状態も書ける: "S": "oak_stairs[facing=east,half=bottom]"
// (コマンドで建てるときはそのまま使う。サバイバルで置くときは src/placement.js で向きを合わせる)
const fs = require('fs')
const path = require('path')
const ai = require('./ai')

const DIR = path.join(__dirname, '..', 'blueprints')
const MAX = 256 // 横・奥行き
const MAX_Y = 384 // 高さ
let mcData = null
try { mcData = require('minecraft-data')('1.20.1') } catch (_) {}

function ensureDir() {
  if (!fs.existsSync(DIR)) fs.mkdirSync(DIR, { recursive: true })
}

function slug(name) {
  return String(name || 'blueprint').normalize('NFKC').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 60) || 'blueprint'
}

// 形式チェック。直せるところは直して返す。ダメならエラーを投げる
function validate(bp) {
  if (!bp || typeof bp !== 'object') throw new Error('設計図のデータが空です')
  const palette = { ...(bp.palette || {}) }
  palette['.'] = palette['.'] || 'air'
  palette[' '] = palette[' '] || 'air'
  for (const [ch, block] of Object.entries(palette)) {
    if ([...ch].length !== 1) throw new Error(`パレットの記号「${ch}」は1文字にしてください`)
    const full = String(block).replace(/^minecraft:/, '').replace(/\s+/g, '')
    const name = baseName(full)
    if (name !== 'air' && mcData && !mcData.blocksByName[name]) throw new Error(`「${name}」というブロックはありません (記号 ${ch})`)
    palette[ch] = full
  }
  const layers = bp.layers
  if (!Array.isArray(layers) || !layers.length) throw new Error('layers (各段の図) がありません')
  const depth = Math.max(...layers.map(l => l.length))
  const width = Math.max(...layers.flatMap(l => l.map(r => [...r].length)))
  if (layers.length > MAX_Y || depth > MAX || width > MAX) throw new Error(`大きすぎます (横・奥行き${MAX}、高さ${MAX_Y}まで)`)
  const fixed = layers.map(l => {
    const rows = l.map(r => [...String(r)].concat(Array(width).fill('.')).slice(0, width).join(''))
    while (rows.length < depth) rows.push('.'.repeat(width))
    return rows
  })
  for (const [y, l] of fixed.entries()) for (const r of l) for (const ch of r) {
    if (!(ch in palette)) throw new Error(`${y + 1}段目に、パレットにない記号「${ch}」があります`)
  }
  return {
    name: String(bp.name || '名前なし').slice(0, 60),
    description: String(bp.description || '').slice(0, 300),
    source: bp.source === 'litematic' ? 'litematic' : undefined,
    palette,
    layers: fixed,
    size: { x: width, y: fixed.length, z: depth }
  }
}

// "oak_stairs[facing=east]" → "oak_stairs"
function baseName(block) { return String(block).replace(/\[.*$/, '') }

// ブロックの一覧 [{x,y,z,block}] (空気以外)
function blocksOf(bp) {
  const out = []
  bp.layers.forEach((layer, y) => layer.forEach((row, z) => [...row].forEach((ch, x) => {
    const block = bp.palette[ch]
    if (block && block !== 'air') out.push({ x, y, z, block, name: baseName(block) })
  })))
  return out
}

// 必要な材料 { item名: 数 }
function materials(bp) {
  const need = {}
  const { parseState, isAutoPart } = require('./placement')
  for (const b of blocksOf(bp)) {
    const st = parseState(b.block)
    if (isAutoPart(st.name, st.props)) continue // ドアの上半分・ベッドの頭は数えない
    if (st.props.type === 'double' && /_slab$/.test(st.name)) { const item = itemFor(b.name); need[item] = (need[item] || 0) + 2; continue }
    const item = itemFor(b.name)
    need[item] = (need[item] || 0) + 1
  }
  return need
}

// ブロック → 置くのに使うアイテム
function itemFor(block) {
  block = baseName(block)
  const special = { wall_torch: 'torch', redstone_wall_torch: 'redstone_torch', soul_wall_torch: 'soul_torch', water: 'water_bucket', lava: 'lava_bucket', grass_block: 'grass_block', farmland: 'dirt', dirt_path: 'dirt', redstone_wire: 'redstone', tripwire: 'string', bubble_column: 'water_bucket', fire: 'flint_and_steel', potatoes: 'potato', carrots: 'carrot', beetroots: 'beetroot_seeds', wheat: 'wheat_seeds', cocoa: 'cocoa_beans', sweet_berry_bush: 'sweet_berries', cave_vines: 'glow_berries', cave_vines_plant: 'glow_berries', piston_head: 'piston', moving_piston: 'piston', tall_seagrass: 'seagrass', big_dripleaf_stem: 'big_dripleaf', kelp_plant: 'kelp', bamboo_sapling: 'bamboo', frosted_ice: 'ice', powder_snow: 'powder_snow_bucket' }
  if (special[block]) return special[block]
  if (mcData && mcData.itemsByName[block]) return block
  if (/^potted_/.test(block)) return 'flower_pot'
  if (/_wall_hanging_sign$/.test(block)) return block.replace('_wall_hanging_sign', '_hanging_sign')
  if (/coral_wall_fan$/.test(block)) return block.replace('_wall_fan', '_fan')
  return block.replace(/_wall_(sign|banner|head|skull|torch)$/, '_$1')
}

// 読み込んだ設計図は、ファイルが変わるまで覚えておく (大きい設計図を毎回読まないため)
const cache = new Map() // ファイル名 -> { mtime, bp }
function readCached(f) {
  const full = path.join(DIR, f)
  const mtime = fs.statSync(full).mtimeMs
  const c = cache.get(f)
  if (c && c.mtime === mtime) return c.bp
  let bp
  try {
    const v = validate(JSON.parse(fs.readFileSync(full, 'utf8')))
    bp = { id: f.replace(/\.json$/, ''), ...v, count: blocksOf(v).length, materials: materials(v) }
  } catch (e) {
    bp = { id: f.replace(/\.json$/, ''), name: f, error: e.message }
  }
  cache.set(f, { mtime, bp })
  return bp
}

// フォルダに直接置かれた .litematic は、自動で変換して .json を作る (元のファイルは残す)
const importing = new Set()
function autoImport() {
  for (const f of fs.readdirSync(DIR).filter(f => /\.litematic$/i.test(f))) {
    const id = slug(f.replace(/\.litematic$/i, ''))
    const json = path.join(DIR, id + '.json')
    const failMark = path.join(DIR, id + '.litematic.error.txt')
    const mtime = fs.statSync(path.join(DIR, f)).mtimeMs
    const done = readImported()
    if (importing.has(f) || done[f] === mtime || fs.existsSync(failMark)) continue
    if (fs.existsSync(json) && done[f] === undefined) { done[f] = mtime; writeImported(done); continue }
    importing.add(f)
    importLitematic(fs.readFileSync(path.join(DIR, f)), f, id)
      .then(() => { const d = readImported(); d[f] = mtime; writeImported(d); onChange && onChange() })
      .catch(e => fs.writeFileSync(failMark, `読み込めませんでした: ${e.message}\n(このファイルを消すと、もう一度読み込みます)`, 'utf8'))
      .finally(() => importing.delete(f))
  }
}
// 一度読み込んだ .litematic を覚えておく (画面で削除した設計図がまた出てこないように)
const IMPORTED = path.join(DIR, '.imported.json')
function readImported() { try { return JSON.parse(fs.readFileSync(IMPORTED, 'utf8')) } catch (_) { return {} } }
function writeImported(d) { try { fs.writeFileSync(IMPORTED, JSON.stringify(d, null, 1)) } catch (_) {} }
let onChange = null
function onChanged(fn) { onChange = fn }

async function importLitematic(buffer, fileName, id) {
  const { parseLitematic } = require('./litematic')
  const bp = await parseLitematic(buffer, fileName)
  if (id) bp.id = id
  return { id: save(bp), name: bp.name }
}

// 一覧 (中身の段は含めないので軽い)
function list() {
  ensureDir()
  try { autoImport() } catch (_) {}
  const files = fs.readdirSync(DIR).filter(f => f.endsWith('.json') && !f.startsWith('.'))
  for (const k of cache.keys()) if (!files.includes(k)) cache.delete(k)
  return files.map(f => {
    const bp = readCached(f)
    if (bp.error) return bp
    const { layers, ...summary } = bp
    return summary
  }).sort((a, b) => a.name.localeCompare(b.name, 'ja'))
}

function loadFull(id) {
  const f = path.basename(String(id)) + '.json'
  if (!fs.existsSync(path.join(DIR, f))) return null
  const bp = readCached(f)
  return bp.error ? null : bp
}

// 1つの段だけ (画面の表示用)
function layer(id, y) {
  const bp = loadFull(id)
  if (!bp) return null
  return bp.layers[Math.max(0, Math.min(bp.layers.length - 1, y | 0))]
}

function load(idOrName) {
  const all = list().filter(b => !b.error)
  const key = String(idOrName || '').toLowerCase()
  const hit = all.find(b => b.id.toLowerCase() === key) || all.find(b => b.name.toLowerCase() === key) ||
    all.find(b => b.name.toLowerCase().includes(key) || b.id.toLowerCase().includes(key)) || null
  return hit ? loadFull(hit.id) : null
}

function save(bp) {
  ensureDir()
  const v = validate(bp)
  let id = slug(v.name)
  if (bp.id && /^[^\\/]+$/.test(bp.id)) id = bp.id
  const extra = v.source ? { source: v.source } : {}
  // 大きい設計図は1段を1行にまとめて、ファイルを小さくする
  const body = v.size.x * v.size.z * v.size.y > 20000
    ? `{\n "name": ${JSON.stringify(v.name)},\n "description": ${JSON.stringify(v.description)},${v.source ? `\n "source": "${v.source}",` : ''}\n "palette": ${JSON.stringify(v.palette)},\n "layers": [\n${v.layers.map(l => '  ' + JSON.stringify(l)).join(',\n')}\n ]\n}\n`
    : JSON.stringify({ name: v.name, description: v.description, ...extra, palette: v.palette, layers: v.layers }, null, 2)
  fs.writeFileSync(path.join(DIR, id + '.json'), body, 'utf8')
  return id
}

function remove(id) {
  const f = path.join(DIR, path.basename(String(id)) + '.json')
  if (fs.existsSync(f)) fs.unlinkSync(f)
}

// 文章から設計図を作る (設定中のAIを使う)
async function generate(aiCfg, text) {
  const system = `あなたはMinecraft Java版 1.20.1 の建築デザイナーです。説明から建物の設計図をJSONで作ります。
## 形式 (このJSONだけを出力)
{"name":"建物の名前","description":"短い説明","palette":{"記号1文字":"ブロックID", ...},"layers":[["行","行",...], ...]}
- layers[0] がいちばん下の段 (床)。上に向かって順に並べる
- 各段は同じ大きさの長方形。1行 = 北→南の1列、1文字 = 西→東の1マス
- "." は空気 (何も置かない)。部屋の中や窓の外は "." にする
- ブロックIDは1.20.1に実在するもの (oak_planks, oak_log, cobblestone, stone_bricks, glass_pane, glass, oak_door は使わない, torch, oak_stairs, oak_slab, bricks, white_wool など)
- ドア・ベッド・はしごなど向きや2マスの物は使わず、入口は空気にしておく
- 大きさは横・奥行き 5〜15、高さ 4〜10 くらい。屋根もつける
- 壁・床・屋根がつながっていて、宙に浮いたブロックがないこと`
  const raw = await ai.complete({ ...aiCfg, temperature: 0.4 }, system, [{ role: 'user', content: text }])
  const s = raw.indexOf('{'), e = raw.lastIndexOf('}')
  if (s < 0 || e <= s) throw new Error('AIの返事から設計図を読み取れませんでした')
  return validate(JSON.parse(raw.slice(s, e + 1)))
}

module.exports = { DIR, validate, blocksOf, materials, itemFor, baseName, list, load, loadFull, layer, save, remove, generate, importLitematic, onChanged }
