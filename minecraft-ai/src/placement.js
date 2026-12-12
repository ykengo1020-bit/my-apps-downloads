// ブロックを「設計図の向き通りに」置くための計算
//
// マイクラ(1.20.1)では、置いたブロックの向きはサーバーが次の2つで決める:
//   ・置いた人が向いている方向 (階段・ドア・かまど・ピストンなど)
//   ・クリックした面 (原木の軸・たいまつ・はしご・ハーフブロックの上下など)
// そこで、ほしい状態 (例: oak_stairs[facing=east,half=top]) から
//   「どのブロックのどの面を、どこを向いて、面のどの高さでクリックするか」を逆算する。
const { Vec3 } = require('vec3')

const DIRS = {
  north: new Vec3(0, 0, -1), south: new Vec3(0, 0, 1), east: new Vec3(1, 0, 0), west: new Vec3(-1, 0, 0),
  up: new Vec3(0, 1, 0), down: new Vec3(0, -1, 0)
}
const OPP = { north: 'south', south: 'north', east: 'west', west: 'east', up: 'down', down: 'up' }
const CW = { north: 'east', east: 'south', south: 'west', west: 'north' } // 時計回り
const HORIZ = ['north', 'east', 'south', 'west']
// mineflayer の yaw (ラジアン): 北=0, 西=π/2, 南=π, 東=-π/2
const YAW = { north: 0, west: Math.PI / 2, south: Math.PI, east: -Math.PI / 2 }

// 状態の文字列をばらす: "oak_stairs[facing=east,half=top]" → { name, props }
function parseState(state) {
  const m = String(state).match(/^([^[]+)(?:\[(.*)\])?$/)
  const props = {}
  if (m && m[2]) for (const kv of m[2].split(',')) { const [k, v] = kv.split('='); if (k) props[k.trim()] = String(v).trim() }
  return { name: m ? m[1] : String(state), props }
}

// ---- 向きの決まり方でブロックを分ける ----
// 置いた人が見ている方向 = facing
const LOOK_SAME = /(_stairs|_door|_fence_gate|_bed|^campfire|^soul_campfire|^decorated_pot)$/
// 置いた人が見ている方向の反対 = facing (正面がこっちを向く)
const LOOK_OPPOSITE = /^(furnace|blast_furnace|smoker|chest|trapped_chest|ender_chest|carved_pumpkin|jack_o_lantern|lectern|loom|stonecutter|beehive|bee_nest|repeater|comparator|chiseled_bookshelf|end_portal_frame|.*_glazed_terracotta|cartography_table_x)$/
// 上下も含めて、見ている方向の反対 = facing
const LOOK_OPPOSITE_3D = /^(piston|sticky_piston|dispenser|dropper|barrel|command_block|chain_command_block|repeating_command_block)$/
// 上下も含めて、見ている方向 = facing
const LOOK_SAME_3D = /^(observer)$/
// クリックした面 = facing (壁などにくっつくもの)
const ATTACH = /(wall_torch|^ladder|_wall_sign|_wall_banner|_wall_head|_wall_skull|^tripwire_hook|^end_rod|^lightning_rod|amethyst_cluster|amethyst_bud|^small_amethyst_bud|_wall_fan|^cocoa_x)$/
// 時計回り
const ANVIL = /^(anvil|chipped_anvil|damaged_anvil)$/
// 床・天井・壁につくもの (ボタン・レバー・砥石)
const FACE_ATTACHED = /(_button|^lever|^grindstone)$/
// 回転 0〜15 (立てた看板・旗・頭)
const ROTATION_SIGN = /(_sign|_banner)$/ // 置いた人の反対を向く
const ROTATION_HEAD = /(_head|_skull)$/

// 2マスのブロックの上半分など、別に置かなくていいもの
function isAutoPart(name, props) {
  if (props.half === 'upper' && (/_door$/.test(name) || isTallPlant(name))) return true
  if (/_bed$/.test(name) && props.part === 'head') return true
  if (name === 'piston_head' || name === 'moving_piston') return true
  return false
}
function isTallPlant(name) {
  return /^(tall_grass|large_fern|sunflower|lilac|rose_bush|peony|tall_seagrass|pitcher_plant|small_dripleaf)$/.test(name)
}

// 向きに関係するプロパティ (置けたかどうかの確認に使う)
const ORIENT_KEYS = ['facing', 'axis', 'half', 'type', 'rotation', 'face', 'hanging', 'attachment']
function orientationMatches(block, wantProps) {
  if (!block || typeof block.getProperties !== 'function') return true
  const have = block.getProperties()
  for (const k of ORIENT_KEYS) {
    if (wantProps[k] === undefined || have[k] === undefined) continue
    if (String(have[k]) !== String(wantProps[k])) return false
  }
  return true
}

// 回転(0〜15) → mineflayer の yaw
// マイクラの角度 (南=0°, 西=90°) を r*22.5° にしたい → mineflayer の yaw = π - 角度
function yawForRotation(rot, plus180) {
  let deg = rot * 22.5 - (plus180 ? 180 : 0)
  return Math.PI - deg * Math.PI / 180
}

// 置き方の候補を作る。候補は上から順に試す
// 1つの候補: { dir: 支えにするブロックへの向き (pos+dir が支え), yaw, pitch, cursorY: クリックする面の高さ(0〜1, 横の面だけ), twice }
function plansFor(state) {
  const { name, props } = parseState(state)
  if (isAutoPart(name, props)) return { skip: true }
  const plans = []
  const facing = props.facing
  const half = props.half // 階段・トラップドアの top/bottom
  const sides = ['down', ...HORIZ, 'up']
  // 何でもよい置き方 (向きのないブロック)
  const anySide = (extra = {}) => sides.map(d => ({ dir: d, ...extra }))

  // 横の面をクリックするときの高さ: 上半分なら上側
  const sideCursor = h => h === 'top' ? 0.8 : h === 'bottom' ? 0.2 : 0.5

  // ---- ハーフブロック ----
  if (/_slab$/.test(name) && props.type) {
    const t = props.type === 'double' ? 'bottom' : props.type
    if (t === 'bottom') plans.push({ dir: 'down' }, ...HORIZ.map(d => ({ dir: d, cursorY: 0.2 })))
    else plans.push({ dir: 'up' }, ...HORIZ.map(d => ({ dir: d, cursorY: 0.8 })))
    return { plans, twice: props.type === 'double', name, props }
  }

  // ---- 階段: 見ている方向 + 上下 ----
  if (/_stairs$/.test(name) && facing) {
    const yaw = YAW[facing]
    if (half === 'top') plans.push({ dir: 'up', yaw }, ...HORIZ.map(d => ({ dir: d, yaw, cursorY: 0.8 })))
    else plans.push({ dir: 'down', yaw }, ...HORIZ.map(d => ({ dir: d, yaw, cursorY: 0.2 })))
    return { plans, name, props }
  }

  // ---- トラップドア ----
  if (/_trapdoor$/.test(name) && facing) {
    // 横の面をクリック → facing = クリックした面 (支えは facing の反対側)、上下は高さで決まる
    plans.push({ dir: OPP[facing], cursorY: sideCursor(half) })
    // 上か下の面をクリック → facing = 見ている方向の反対
    const yaw = YAW[OPP[facing]]
    plans.push(half === 'top' ? { dir: 'up', yaw } : { dir: 'down', yaw })
    return { plans, name, props }
  }

  // ---- ボタン・レバー・砥石 ----
  if (FACE_ATTACHED.test(name) && props.face) {
    if (props.face === 'wall' && facing) plans.push({ dir: OPP[facing] })
    else if (props.face === 'floor') plans.push({ dir: 'down', yaw: YAW[facing] })
    else if (props.face === 'ceiling') plans.push({ dir: 'up', yaw: YAW[facing] })
    return { plans, name, props }
  }

  // ---- 壁などにくっつくもの: facing = クリックした面 ----
  if (ATTACH.test(name) && facing) {
    plans.push({ dir: OPP[facing] })
    return { plans, name, props }
  }

  // ---- ホッパー: クリックした面の反対に向く (上下なら下向き) ----
  if (name === 'hopper' && facing) {
    if (facing === 'down') plans.push({ dir: 'down' }, { dir: 'up' })
    else plans.push({ dir: facing })
    return { plans, name, props }
  }

  // ---- 見ている方向で決まるもの ----
  if (facing && HORIZ.includes(facing)) {
    let yaw = null
    if (LOOK_SAME.test(name)) yaw = YAW[facing]
    else if (LOOK_OPPOSITE.test(name) || LOOK_OPPOSITE_3D.test(name)) yaw = YAW[OPP[facing]]
    else if (LOOK_SAME_3D.test(name)) yaw = YAW[facing]
    else if (ANVIL.test(name)) yaw = YAW[HORIZ.find(d => CW[d] === facing)]
    if (yaw !== null) {
      // 横を向くときは、少し下を見る (真上・真下と間違われないように)
      // ドアとベッドは下の段・足元に置くので、下の面をクリック
      const first = /_door$|_bed$|_fence_gate$|^campfire$|^soul_campfire$/.test(name) ? [{ dir: 'down', yaw, pitch: -0.2 }] : []
      plans.push(...first, ...anySide({ yaw, pitch: -0.2 }))
      return { plans, name, props }
    }
  }
  if ((facing === 'up' || facing === 'down') && (LOOK_OPPOSITE_3D.test(name) || LOOK_SAME_3D.test(name))) {
    // 上を向かせたいなら下を見る (反対)。observer は同じ向き
    const lookUp = LOOK_SAME_3D.test(name) ? facing === 'up' : facing === 'down'
    plans.push(...anySide({ yaw: 0, pitch: lookUp ? 1.4 : -1.4 }))
    return { plans, name, props }
  }

  // ---- 軸 (原木・柱・鎖など): クリックした面の軸 ----
  if (props.axis && name !== 'nether_portal') {
    const ax = props.axis
    const order = ax === 'y' ? ['down', 'up'] : ax === 'x' ? ['west', 'east'] : ['north', 'south']
    plans.push(...order.map(d => ({ dir: d })))
    return { plans, name, props }
  }

  // ---- 回転 0〜15 ----
  if (props.rotation !== undefined && (ROTATION_SIGN.test(name) || ROTATION_HEAD.test(name))) {
    const yaw = yawForRotation(Number(props.rotation), ROTATION_SIGN.test(name))
    plans.push({ dir: 'down', yaw, pitch: -0.3 })
    return { plans, name, props }
  }

  // ---- ランタン・鐘など: 吊るす / 置く ----
  if (props.hanging !== undefined) {
    plans.push(props.hanging === 'true' ? { dir: 'up' } : { dir: 'down' })
    return { plans, name, props }
  }

  // 向きのないブロック: 下 → 横 → 上の順に支えを探す
  plans.push(...anySide())
  return { plans, name, props }
}

module.exports = { DIRS, OPP, YAW, parseState, plansFor, orientationMatches, isAutoPart }
