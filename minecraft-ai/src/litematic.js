// Litematica の設計図 (.litematic) を、このアプリの設計図の形に変換する
//
// .litematic の中身 (gzipで圧縮されたNBT)
//   Metadata: { Name, Author, Description, EnclosingSize, ... }
//   Regions: { 範囲名: { Position{x,y,z}, Size{x,y,z} (マイナスもある), BlockStatePalette: [{Name, Properties}], BlockStates: long配列 } }
// BlockStates は、パレットの番号を (y * 横 * 奥 + z * 横 + x) の順に、決まったビット数で詰めたもの
const nbt = require('prismarine-nbt')

let mcData = null
try { mcData = require('minecraft-data')('1.20.1') } catch (_) {}

const AIR = new Set(['air', 'cave_air', 'void_air', 'structure_void'])

// 設計図の記号に使う文字 ("." と " " は空気なので使わない)
function* symbols() {
  const ascii = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789#@$%&*+=?!~^<>:;|/(){}-_,\'"`'
  for (const c of ascii) yield c
  for (let cp = 0x4E00; cp < 0x9FFF; cp++) yield String.fromCodePoint(cp) // 足りなければ漢字を使う
}

const toBig = ([hi, lo]) => (BigInt(hi >>> 0) << 32n) | BigInt(lo >>> 0)

// 1.20.1 に無いプロパティや値を落とす (無いものを /setblock に渡すとエラーになるため)
function cleanState(name, props) {
  const block = mcData && mcData.blocksByName[name]
  const entries = Object.entries(props || {})
  if (!entries.length) return name
  const known = block && block.states ? Object.fromEntries(block.states.map(s => [s.name, s])) : null
  const kept = entries.filter(([k, v]) => {
    if (!known) return true
    const st = known[k]
    if (!st) return false
    if (st.type === 'bool') return v === 'true' || v === 'false'
    if (st.type === 'enum') return !st.values || st.values.includes(String(v))
    return true
  })
  return kept.length ? `${name}[${kept.map(([k, v]) => `${k}=${v}`).join(',')}]` : name
}

async function parseLitematic(buffer, fileName = '') {
  let parsed
  try { ({ parsed } = await nbt.parse(buffer)) } catch (e) { throw new Error('Litematicaのファイルとして読めませんでした (' + e.message + ')') }
  const root = parsed.value
  if (!root.Regions) throw new Error('この .litematic には範囲 (Regions) がありません')
  const meta = root.Metadata ? nbt.simplify(root.Metadata) : {}
  const regions = Object.entries(root.Regions.value)
  if (!regions.length) throw new Error('この .litematic は空です')

  // 全部の範囲を囲む箱を求める
  const boxes = regions.map(([rname, r]) => {
    const v = r.value
    const pos = nbt.simplify(v.Position), size = nbt.simplify(v.Size)
    const min = {}, abs = {}
    for (const k of ['x', 'y', 'z']) {
      abs[k] = Math.abs(size[k])
      min[k] = size[k] < 0 ? pos[k] + size[k] + 1 : pos[k]
    }
    return { rname, v, min, abs }
  })
  const lo = { x: Infinity, y: Infinity, z: Infinity }, hi = { x: -Infinity, y: -Infinity, z: -Infinity }
  for (const b of boxes) for (const k of ['x', 'y', 'z']) { lo[k] = Math.min(lo[k], b.min[k]); hi[k] = Math.max(hi[k], b.min[k] + b.abs[k] - 1) }
  const W = hi.x - lo.x + 1, H = hi.y - lo.y + 1, D = hi.z - lo.z + 1
  if (W > 256 || D > 256 || H > 384) throw new Error(`大きすぎます (${W}×${D}・高さ${H})。横・奥行き256、高さ384までです`)

  // 3Dの格子に、ブロックの状態 (例: "oak_stairs[facing=east,half=bottom]") の番号を入れる
  const grid = new Int32Array(W * H * D).fill(-1)
  const states = [] // 番号 → 状態の文字列
  const stateIndex = new Map()
  const unknown = {}
  let total = 0

  for (const b of boxes) {
    const rawPal = b.v.BlockStatePalette ? nbt.simplify(b.v.BlockStatePalette) : []
    const names = rawPal.map(p => String(p.Name || 'minecraft:air').replace(/^minecraft:/, ''))
    const palette = rawPal.map((p, pi) => {
      const name = names[pi]
      if (AIR.has(name)) return -1
      if (mcData && !mcData.blocksByName[name]) { unknown[name] = (unknown[name] || 0); return -2 } // 1.20.1に無いブロック
      const s = cleanState(name, p.Properties)
      if (!stateIndex.has(s)) { stateIndex.set(s, states.length); states.push(s) }
      return stateIndex.get(s)
    })
    const longs = (b.v.BlockStates ? b.v.BlockStates.value : []).map(toBig)
    const bits = BigInt(Math.max(2, Math.ceil(Math.log2(Math.max(1, palette.length)))))
    const mask = (1n << bits) - 1n
    const { x: sx, y: sy, z: sz } = b.abs
    const vol = sx * sy * sz
    if (longs.length * 64 < vol * Number(bits)) throw new Error(`範囲「${b.rname}」のデータが壊れています`)
    for (let i = 0; i < vol; i++) {
      const start = BigInt(i) * bits
      const li = Number(start >> 6n), off = start & 63n
      let val = longs[li] >> off
      if (off + bits > 64n) val |= longs[li + 1] << (64n - off)
      const idx = Number(val & mask)
      const st = palette[idx]
      if (st === undefined || st === -1) continue
      const x = i % sx, z = Math.floor(i / sx) % sz, y = Math.floor(i / (sx * sz))
      if (st === -2) { unknown[names[idx]]++; continue }
      const gx = b.min.x - lo.x + x, gy = b.min.y - lo.y + y, gz = b.min.z - lo.z + z
      grid[(gy * D + gz) * W + gx] = st
      total++
    }
  }
  if (!total) throw new Error('置けるブロックがありませんでした' + (Object.keys(unknown).length ? ` (1.20.1に無いブロック: ${Object.keys(unknown).join(', ')})` : ''))

  // 使われている状態だけで記号を割り当てる
  const gen = symbols()
  const sym = states.map(() => gen.next().value)
  const palette = { '.': 'air' }
  states.forEach((s, i) => { palette[sym[i]] = s })
  // 空っぽの段は上下から取り除く
  const layers = []
  for (let y = 0; y < H; y++) {
    const rows = []
    for (let z = 0; z < D; z++) {
      let row = ''
      for (let x = 0; x < W; x++) {
        const st = grid[(y * D + z) * W + x]
        row += st < 0 ? '.' : sym[st]
      }
      rows.push(row)
    }
    layers.push(rows)
  }
  const empty = l => l.every(r => /^\.*$/.test(r))
  while (layers.length > 1 && empty(layers[layers.length - 1])) layers.pop()
  while (layers.length > 1 && empty(layers[0])) layers.shift()

  const skipped = Object.entries(unknown).filter(([, n]) => n > 0)
  const name = String(meta.Name || fileName.replace(/\.litematic$/i, '') || 'Litematica').trim().slice(0, 60)
  const desc = [
    meta.Author ? `作者: ${meta.Author}` : '',
    meta.Description ? String(meta.Description) : '',
    `Litematicaから読み込み (${regions.length}範囲)`,
    skipped.length ? `1.20.1に無いので省いたブロック: ${skipped.map(([n, c]) => `${n}×${c}`).join(', ')}` : ''
  ].filter(Boolean).join(' / ')
  return { name, description: desc.slice(0, 300), palette, layers, source: 'litematic' }
}

module.exports = { parseLitematic }
