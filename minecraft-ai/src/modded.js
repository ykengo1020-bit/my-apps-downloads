// Forge / NeoForge サーバーに入るための「ログイン時のやり取り」
//
// Forge系のサーバーは、入ってきた人がForgeを入れているかをログインのときに確かめる。
// ボット(mineflayer)はそのやり取りを知らないので、そのままだと追い出される。
// ここでは Forge / NeoForge のソースコードに書かれているとおりに返事をする。
//
//  ・Forge 1.13〜1.17 (FML2) / Forge・NeoForge 1.18〜1.20.1 (FML3)
//      ログイン中の「プラグインメッセージ (fml:loginwrapper)」で MODの一覧 → 返事、レジストリ → 了解、設定 → 了解
//  ・NeoForge 1.20.2以降 (1.21 など)
//      設定フェーズで「チャンネルの一覧」を出し合う。サーバーは必要なチャンネルを先に教えてくれないので、
//      1回目は断られた理由から必要なチャンネルを覚えて、つなぎ直す (最大3回)。
//      覚えた内容は modded-cache.json に残すので、次からは1回で入れる
//  ・Forge 1.20.2以降: 仕組みが別で、まだ対応していない
const fs = require('fs')
const path = require('path')

const CACHE_FILE = path.join(__dirname, '..', 'modded-cache.json')
function loadCache() { try { return JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')) } catch (_) { return {} } }
function saveCache(c) { try { fs.writeFileSync(CACHE_FILE, JSON.stringify(c, null, 1)) } catch (_) {} }

// ---------- バイト列の読み書き ----------
class Reader {
  constructor(buf) { this.b = buf; this.o = 0 }
  get left() { return this.b.length - this.o }
  byte() { return this.b[this.o++] }
  bool() { return this.byte() !== 0 }
  varint() {
    let n = 0, shift = 0, b
    do { b = this.b[this.o++]; n |= (b & 0x7f) << shift; shift += 7 } while (b & 0x80 && shift < 35)
    return n
  }
  str() { const len = this.varint(); const s = this.b.toString('utf8', this.o, this.o + len); this.o += len; return s }
  bytes(n) { const s = this.b.subarray(this.o, this.o + n); this.o += n; return s }
  i16() { const v = this.b.readInt16BE(this.o); this.o += 2; return v }
  i32() { const v = this.b.readInt32BE(this.o); this.o += 4; return v }
  // 名前のない NBT (1.20.2以降のネットワーク用)
  nbtAnon() { const t = this.byte(); return t === 0 ? null : this.nbtPayload(t) }
  nbtPayload(t) {
    switch (t) {
      case 1: return this.b.readInt8(this.o++)
      case 2: return this.i16()
      case 3: return this.i32()
      case 4: { const v = this.b.readBigInt64BE(this.o); this.o += 8; return Number(v) }
      case 5: { const v = this.b.readFloatBE(this.o); this.o += 4; return v }
      case 6: { const v = this.b.readDoubleBE(this.o); this.o += 8; return v }
      case 7: { const n = this.i32(); return [...this.bytes(n)] }
      case 8: { const n = this.b.readUInt16BE(this.o); this.o += 2; const s = this.b.toString('utf8', this.o, this.o + n); this.o += n; return s }
      case 9: { const et = this.byte(); const n = this.i32(); const a = []; for (let i = 0; i < n; i++) a.push(this.nbtPayload(et)); return a }
      case 10: { const o = {}; for (;;) { const ct = this.byte(); if (ct === 0) break; const nl = this.b.readUInt16BE(this.o); this.o += 2; const name = this.b.toString('utf8', this.o, this.o + nl); this.o += nl; o[name] = this.nbtPayload(ct) } return o }
      case 11: { const n = this.i32(); const a = []; for (let i = 0; i < n; i++) a.push(this.i32()); return a }
      case 12: { const n = this.i32(); this.o += n * 8; return [] }
      default: throw new Error('NBTが読めません: ' + t)
    }
  }
}
class Writer {
  constructor() { this.parts = [] }
  byte(v) { this.parts.push(Buffer.from([v & 0xff])); return this }
  bool(v) { return this.byte(v ? 1 : 0) }
  varint(v) {
    const a = []
    v >>>= 0
    do { let b = v & 0x7f; v >>>= 7; if (v) b |= 0x80; a.push(b) } while (v)
    this.parts.push(Buffer.from(a)); return this
  }
  str(s) { const b = Buffer.from(String(s), 'utf8'); this.varint(b.length); this.parts.push(b); return this }
  raw(b) { this.parts.push(b); return this }
  buf() { return Buffer.concat(this.parts) }
}

// ---------- どの方式か ----------
function cmpVer(a, b) {
  const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number)
  for (let i = 0; i < 3; i++) { const d = (pa[i] || 0) - (pb[i] || 0); if (d) return d }
  return 0
}
function modeFor(loader, version) {
  if (loader !== 'forge' && loader !== 'neoforge') return null
  if (cmpVer(version, '1.13') < 0) return 'old' // 1.12.2 以前 (FML1)
  if (cmpVer(version, '1.18') < 0) return 'fml2'
  if (cmpVer(version, '1.20.1') <= 0) return 'fml3'
  return loader === 'neoforge' ? 'neo' : 'forge-new'
}

/**
 * ボットに Forge / NeoForge のログイン処理を付ける (createBot の直後に呼ぶ)
 * @returns {{ mode, retry: () => boolean, info }} retry() が true なら、すぐつなぎ直すとよい
 */
function attach(bot, { loader, version, host, port, log }) {
  const mode = modeFor(loader, version)
  const state = { mode, retryWanted: false, mods: [], registries: {}, info: '' }
  if (!mode) return state
  const client = bot._client
  if (mode === 'old') { log('error', 'Forge 1.12.2 以前のサーバーには、まだ対応していません'); return state }
  if (mode === 'forge-new') { log('error', `Forge ${version} (1.20.2以降) のサーバーには、まだ対応していません。Forge 1.20.1 以前か NeoForge なら入れます`); return state }

  if (mode === 'fml2' || mode === 'fml3') attachFml(bot, client, mode, state, log)
  else attachNeo(bot, client, state, { host, port, log })
  return state
}

// ================= Forge FML2 / FML3 =================
function attachFml(bot, client, mode, state, log) {
  // 「Forgeを入れています」という目印を、接続先の名前の後ろに付ける (Forgeクライアントと同じ)
  client.tagHost = mode === 'fml3' ? '\0FML3\0' : '\0FML2\0'
  // 元の「分かりません」と返す処理を外して、代わりに返事をする
  client.removeAllListeners('login_plugin_request')
  client.on('login_plugin_request', packet => {
    const reply = data => client.write('login_plugin_response', data ? { messageId: packet.messageId, data } : { messageId: packet.messageId })
    if (packet.channel !== 'fml:loginwrapper' || !packet.data) return reply(null)
    try {
      const r = new Reader(packet.data)
      const inner = r.str()
      const len = r.varint()
      const body = new Reader(r.bytes(len))
      if (inner !== 'fml:handshake') return reply(null) // ほかのMODのログイン処理: 知らないと返す
      const id = body.byte()
      const wrap = payload => new Writer().str('fml:handshake').varint(payload.length).raw(payload).buf()
      const ack = () => reply(wrap(new Writer().byte(99).buf())) // C2SAcknowledge

      if (id === 1) { // S2CModList: MODとチャンネルの一覧
        const mods = []; let n = body.varint(); for (let i = 0; i < n; i++) mods.push(body.str())
        const channels = []; n = body.varint(); for (let i = 0; i < n; i++) channels.push([body.str(), body.str()])
        const regs = []; n = body.varint(); for (let i = 0; i < n; i++) regs.push(body.str())
        state.mods = mods
        // C2SModListReply: サーバーと同じMOD・同じチャンネルを持っていると答える
        const w = new Writer().byte(2)
        w.varint(mods.length); mods.forEach(m => w.str(m))
        w.varint(channels.length); channels.forEach(([k, v]) => w.str(k).str(v))
        w.varint(0) // レジストリのハッシュ (Forge本体も空で送っている)
        reply(wrap(w.buf()))
        state.info = `Forgeサーバー (MOD ${mods.length}個)`
        log('system', `Forgeサーバーにログイン中… (MOD ${mods.length}個: ${mods.filter(m => !['minecraft', 'forge'].includes(m)).slice(0, 8).join(', ')}${mods.length > 10 ? ' ほか' : ''})`)
        return
      }
      if (id === 3) { // S2CRegistry: ブロックやアイテムの番号の表
        const name = body.str()
        if (body.bool()) {
          const ids = {}
          const n = body.varint()
          for (let i = 0; i < n; i++) { const k = body.str(); ids[body.varint()] = k }
          state.registries[name] = ids
        }
        return ack()
      }
      if (id === 4) return ack() // S2CConfigData: MODの設定
      if (id === 5) return // S2CModData: 返事は要らない
      if (id === 6) { // S2CChannelMismatchData: 合わないチャンネルがあった
        const n = body.varint(); const bad = []
        for (let i = 0; i < n; i++) bad.push(`${body.str()}=${body.str()}`)
        log('error', `サーバーとMODの通信の形が合いませんでした: ${bad.join(', ')}`)
        return reply(null)
      }
      reply(null)
    } catch (e) {
      log('error', `Forgeのログイン処理でエラー: ${e.message}`)
      reply(null)
    }
  })
  bot.once('login', () => {
    const blocks = Object.keys(state.registries['minecraft:block'] || {}).length
    const items = Object.keys(state.registries['minecraft:item'] || {}).length
    if (blocks || items) log('system', `Forgeサーバーに入りました。ブロック ${blocks}種類・アイテム ${items}種類 (MODの分も含む)`)
  })
}

// ================= NeoForge 1.20.2 以降 =================
// ConnectionProtocol の順番 (1.20.2〜): HANDSHAKING, PLAY, STATUS, LOGIN, CONFIGURATION
const PROTO = { play: 1, configuration: 4 }
const FLOW = { CLIENTBOUND: 1, SERVERBOUND: 0 } // PacketFlow: SERVERBOUND=0, CLIENTBOUND=1

function attachNeo(bot, client, state, { host, port, log }) {
  const key = `${host}:${port}`
  const cache = loadCache()
  const known = cache[key] || { channels: {} } // id -> { version, flow }

  const send = (channel, buf) => client.write('custom_payload', { channel, data: buf || Buffer.alloc(0) })

  client.on('custom_payload', packet => {
    if (client.state !== 'configuration') return
    const ch = packet.channel
    const data = packet.data || Buffer.alloc(0)
    try {
      if (ch === 'neoforge:register') {
        // サーバーからの「チャンネルを教えて」。必要だと分かっているチャンネルを、設定・プレイの両方で「任意」として出す
        // (任意にしておくと、サーバーに無いほうは自動で外される)
        const comps = Object.entries(known.channels)
        const w = new Writer()
        w.varint(2)
        for (const proto of [PROTO.configuration, PROTO.play]) {
          w.byte(proto)
          w.varint(comps.length)
          for (const [id, c] of comps) {
            w.str(id).str(c.version || '')
            if (c.flow && FLOW[c.flow] !== undefined) w.bool(true).varint(FLOW[c.flow]); else w.bool(false)
            w.bool(true) // optional
          }
        }
        send('neoforge:register', w.buf())
        log('system', `NeoForgeサーバーにログイン中…${comps.length ? ` (覚えているチャンネル ${comps.length}個)` : ''}`)
        return
      }
      if (ch === 'neoforge:modded_network_setup_failed') {
        // 断られた理由から、必要なチャンネルとバージョンを覚える
        const r = new Reader(data)
        const n = r.varint()
        let learned = 0
        const reasons = []
        for (let i = 0; i < n; i++) {
          const id = r.str()
          const comp = r.nbtAnon()
          const c = known.channels[id] || (known.channels[id] = {})
          const found = findTranslate(comp)
          reasons.push(`${id}: ${found.key || '?'}`)
          if (/missing\.server\.client/.test(found.key || '')) { learned++; continue } // サーバーにだけある → 次は持っていると答える
          if (/version\.mismatch/.test(found.key || '') && found.args[1] !== undefined) { c.version = String(textOf(found.args[1])); learned++; continue }
          if (/flow\..*\.missing/.test(found.key || '') && found.args[0] !== undefined) { c.flow = String(textOf(found.args[0])).toUpperCase(); learned++; continue }
          if (/flow\..*\.mismatch/.test(found.key || '') && found.args[0] !== undefined) { c.flow = String(textOf(found.args[0])).toUpperCase(); learned++; continue }
          if (/missing\.client\.server/.test(found.key || '')) { delete known.channels[id]; learned++ }
        }
        cache[key] = known
        saveCache(cache)
        state.retryWanted = learned > 0 && (state.tries = (state.tries || 0) + 1) <= 3
        log('system', learned ? `NeoForgeサーバーに必要なチャンネルを ${learned}個覚えました。つなぎ直します` : `NeoForgeサーバーに断られました: ${reasons.slice(0, 4).join(' / ')}`)
        return
      }
      if (ch === 'neoforge:network') { state.info = 'NeoForgeサーバー'; return } // 交渉成功
      if (ch === 'neoforge:frozen_registry') {
        // ブロック・アイテムの番号の表 (MODの分を含む) を読めたら覚えておく
        try {
          const r = new Reader(data)
          const name = r.str()
          const ids = {}
          const n = r.varint()
          for (let i = 0; i < n; i++) { const k = r.str(); ids[r.varint()] = k }
          state.registries[name] = ids
        } catch (_) {}
        return
      }
      if (ch === 'neoforge:frozen_registry_sync_completed') return send('neoforge:frozen_registry_sync_completed')
      if (ch === 'neoforge:feature_flags') return send('neoforge:feature_flags_ack')
      if (ch === 'neoforge:extensible_enum_data') return send('neoforge:extensible_enum_ack')
      if (ch === 'neoforge:known_registry_data_maps') {
        // 「このデータマップを知っている？」→ 全部知っていると答える (知らないと必須のものがあれば追い出される)
        const r = new Reader(data)
        const n = r.varint()
        const w = new Writer().varint(n)
        for (let i = 0; i < n; i++) {
          const reg = r.str()
          const m = r.varint()
          const ids = []
          for (let j = 0; j < m; j++) { ids.push(r.str()); r.bool() }
          w.str(reg).varint(ids.length)
          ids.forEach(id => w.str(id))
        }
        return send('neoforge:known_registry_data_maps_reply', w.buf())
      }
      if (ch === 'c:version') return send('c:version', data) // 同じ版を使えると答える
      if (ch === 'c:register') return send('c:register', data)
    } catch (e) {
      log('error', `NeoForgeのログイン処理でエラー (${ch}): ${e.message}`)
    }
  })
  bot.once('login', () => {
    state.tries = 0
    const blocks = Object.keys(state.registries['minecraft:block'] || {}).length
    log('system', `NeoForgeサーバーに入りました${blocks ? ` (ブロック ${blocks}種類)` : ''}`)
  })
}

// 文章 (Component) の中から translate のキーと引数を探す (入れ子になっていることがある)
function findTranslate(c) {
  let best = { key: null, args: [] }
  const walk = (n, depth) => {
    if (!n || typeof n !== 'object' || depth > 6) return
    if (typeof n.translate === 'string' && /negotiation\.failure\.(?!mod$)/.test(n.translate)) { best = { key: n.translate, args: n.with || [] }; return }
    if (typeof n.translate === 'string' && !best.key) best = { key: n.translate, args: n.with || [] }
    for (const v of Object.values(n)) {
      if (Array.isArray(v)) v.forEach(x => walk(x, depth + 1))
      else if (typeof v === 'object') walk(v, depth + 1)
    }
  }
  walk(c, 0)
  return best
}
function textOf(v) {
  if (v == null) return ''
  if (typeof v !== 'object') return v
  if (v.text !== undefined) return v.text
  if (v[''] !== undefined) return v['']
  return JSON.stringify(v)
}

module.exports = { attach, modeFor, Reader, Writer }

// MODのブロック (ボットが知らない番号) を「空気」ではなく「かたいブロック」として扱う。
// こうしないと、ボットがMODのブロックを通り抜けられると思って、壁にぶつかったまま動けなくなる
function solidUnknownBlocks(bot) {
  const reg = bot.registry
  if (!reg || reg._moddedPatched) return
  const real = reg.blocksByStateId
  const cache = new Map()
  const stone = reg.blocksByName.stone
  reg.blocksByStateId = new Proxy(real, {
    get(target, key) {
      const v = target[key]
      if (v !== undefined || typeof key !== 'string' || !/^\d+$/.test(key)) return v
      let p = cache.get(key)
      if (!p) {
        // 形や硬さは石と同じにしておく (掘る・避ける・上に乗るができる)
        p = { ...stone, name: 'modded_block', displayName: 'MODのブロック', minStateId: Number(key), maxStateId: Number(key), defaultState: Number(key), states: [], drops: [] }
        cache.set(key, p)
      }
      return p
    }
  })
  reg._moddedPatched = true
}
module.exports.solidUnknownBlocks = solidUnknownBlocks
