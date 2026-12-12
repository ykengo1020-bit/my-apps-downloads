// ボットができる行動(スキル)
const { goals } = require('mineflayer-pathfinder')
const { Vec3 } = require('vec3')
const blueprints = require('./blueprints')
const placement = require('./placement')

// AIに渡す行動の説明 (GUIの「行動一覧」にも表示)
const ACTION_DOCS = [
  { type: 'follow', args: '{"player":"名前"}', desc: 'プレイヤーについていく' },
  { type: 'come', args: '{"player":"名前"}', desc: 'プレイヤーのところへ行く' },
  { type: 'goto', args: '{"x":0,"y":64,"z":0}', desc: '座標へ移動する' },
  { type: 'stop', args: '{}', desc: '今の行動をすべてやめる' },
  { type: 'collect', args: '{"block":"oak_log","count":10}', desc: 'ブロックを掘って集める(英語ID。"log"なら全種類の原木)' },
  { type: 'attack', args: '{"target":"zombie または プレイヤー名"}', desc: '近くの対象を攻撃する' },
  { type: 'guard', args: '{"player":"名前"}', desc: 'プレイヤーの周りを守る(敵モブを倒す)。playerなしで今いる場所を守る' },
  { type: 'give', args: '{"player":"名前","item":"bread","count":1}', desc: 'アイテムをプレイヤーに渡す' },
  { type: 'drop', args: '{"item":"dirt","count":64}', desc: 'アイテムを捨てる("all"で全部)' },
  { type: 'equip', args: '{"item":"iron_sword"}', desc: 'アイテムを手に持つ/防具を着る' },
  { type: 'eat', args: '{}', desc: '食べ物を食べる' },
  { type: 'sleep', args: '{}', desc: '近くのベッドで寝る' },
  { type: 'craft', args: '{"item":"crafting_table","count":1}', desc: 'アイテムをクラフトする(作業台が必要なものは近くの作業台を使い、なければ持っている作業台を置く)' },
  { type: 'smelt', args: '{"item":"raw_iron","count":3}', desc: 'かまどで焼く(近くのかまど、なければ持っているかまどを置く。燃料は自動)' },
  { type: 'place', args: '{"item":"crafting_table"}', desc: '持っているブロックを足元の近くに置く' },
  { type: 'explore', args: '{"distance":40}', desc: '資源が見つからないとき、新しい場所へ探しに行く' },
  { type: 'build', args: '{"name":"設計図の名前"}', desc: '保存されている設計図の建物を目の前に建てる (材料が足りなければ足りない物を教えてくれる)' },
  { type: 'set_goal', args: '{"goal":"鉄のツルハシを作る"}', desc: '何段階も必要な目標を設定して、計画を立てて順番にこなす' },
  { type: 'look', args: '{"player":"名前"}', desc: 'プレイヤーの方を見る' },
  { type: 'jump', args: '{}', desc: 'ジャンプする' }
]

const ARMOR_SLOTS = [
  ['helmet', 'head'], ['cap', 'head'], ['turtle_helmet', 'head'],
  ['chestplate', 'torso'], ['tunic', 'torso'], ['elytra', 'torso'],
  ['leggings', 'legs'], ['pants', 'legs'],
  ['boots', 'feet']
]

class Actions {
  constructor(manager) {
    this.m = manager
  }

  get bot() { return this.m.bot }
  get mc() { return this.m.mcData }

  // ---------- 便利関数 ----------
  findPlayer(name) {
    if (!name) return null
    const lower = String(name).toLowerCase()
    const p = Object.values(this.bot.players).find(p => p.username.toLowerCase() === lower) ||
      Object.values(this.bot.players).find(p => p.username.toLowerCase().includes(lower))
    return p && p.entity ? p.entity : null
  }

  findItem(name) {
    if (!name) return null
    const n = String(name).toLowerCase().replace(/^minecraft:/, '').trim().replace(/\s+/g, '_')
    const items = this.bot.inventory.items()
    return items.find(i => i.name === n) || items.find(i => i.name.includes(n)) ||
      items.find(i => i.displayName.toLowerCase().includes(n.replace(/_/g, ' ')))
  }

  blockIds(name) {
    const n = String(name).toLowerCase().replace(/^minecraft:/, '').trim().replace(/\s+/g, '_')
    const all = Object.values(this.mc.blocksByName)
    if (this.mc.blocksByName[n]) {
      const ids = [this.mc.blocksByName[n].id]
      // 鉱石は深層岩版もまとめて探す
      if (n.endsWith('_ore') && this.mc.blocksByName['deepslate_' + n]) ids.push(this.mc.blocksByName['deepslate_' + n].id)
      return ids
    }
    const aliases = { wood: 'log', 木: 'log', 原木: 'log', 石: 'stone', 土: 'dirt', 砂: 'sand' }
    const key = aliases[n] || n
    return all.filter(b => b.name.endsWith('_' + key) || b.name.includes(key)).map(b => b.id)
  }

  async gotoPos(pos, range = 1) {
    await this.bot.pathfinder.goto(new goals.GoalNear(pos.x, pos.y, pos.z, range))
  }

  // ---------- 行動の実行 ----------
  async run(action, requester) {
    if (!action || !action.type) return null
    const fn = this['do_' + action.type]
    if (!fn) return `「${action.type}」という行動は知らないよ`
    return await fn.call(this, action, requester)
  }

  async do_stop() {
    this.m.cancelAll()
    return '止まったよ'
  }

  async do_follow(a, requester) {
    const target = this.findPlayer(a.player || requester)
    if (!target) return `${a.player || requester}が見つからないよ`
    this.m.mode = { name: 'follow', target: target.username }
    this.bot.pathfinder.setGoal(new goals.GoalFollow(target, 2), true)
    return null
  }

  async do_come(a, requester) {
    const target = this.findPlayer(a.player || requester)
    if (!target) return `${a.player || requester}が見つからないよ`
    const token = this.m.newTask('come')
    await this.gotoPos(target.position, 2)
    if (!this.m.isActive(token)) return null
    this.m.endTask(token)
    return '着いたよ！'
  }

  async do_goto(a) {
    const x = Number(a.x), y = Number(a.y), z = Number(a.z)
    if ([x, z].some(Number.isNaN)) return '座標がおかしいよ'
    const token = this.m.newTask('goto')
    if (Number.isNaN(y)) await this.bot.pathfinder.goto(new goals.GoalXZ(x, z))
    else await this.gotoPos(new Vec3(x, y, z), 1)
    if (!this.m.isActive(token)) return null
    this.m.endTask(token)
    return `(${x}, ${Number.isNaN(y) ? '-' : y}, ${z}) に着いたよ`
  }

  async do_collect(a) {
    const count = Math.max(1, Math.min(256, parseInt(a.count) || 1))
    let ids = this.blockIds(a.block)
    if (!ids.length) return `「${a.block}」というブロックがわからないよ`
    // oak_log が近くになければ、ほかの種類の原木でもOKにする
    const family = String(a.block).match(/_(log|wood|leaves|planks|wool|sapling)$/)
    if (family && !this.bot.findBlocks({ matching: ids, maxDistance: 64, count: 1 }).length) {
      const alt = Object.values(this.mc.blocksByName).filter(b => b.name.endsWith('_' + family[1]) && !b.name.startsWith('stripped_')).map(b => b.id)
      if (this.bot.findBlocks({ matching: alt, maxDistance: 64, count: 1 }).length) {
        this.m.log('action', `${a.block}が近くにないので、ほかの種類の${family[1]}を集めます`)
        ids = alt
      }
    }
    const blk = this.mc.blocks[ids[0]]
    if (blk && blk.harvestTools) {
      const ok = this.bot.inventory.items().some(i => blk.harvestTools[i.type])
      if (!ok) {
        const tools = Object.keys(blk.harvestTools).map(id => this.mc.items[id]?.name).filter(Boolean)
        return `${blk.name}を掘るには道具が必要だよ (どれか: ${tools.slice(0, 3).join(', ')}…)。先に作ろう`
      }
    }
    const token = this.m.newTask('collect')
    let got = 0
    let misses = 0
    while (got < count && this.m.isActive(token)) {
      const positions = this.bot.findBlocks({ matching: ids, maxDistance: 64, count: Math.min(8, count - got) })
      if (!positions.length) {
        if (got === 0) return `近くに${a.block}が見つからないよ`
        break
      }
      const targets = positions.map(p => this.bot.blockAt(p)).filter(Boolean)
      try {
        await this.bot.collectBlock.collect(targets, { ignoreNoPath: true })
        got += targets.length
        misses = 0
      } catch (e) {
        if (!this.m.isActive(token)) break
        misses++
        this.m.log('action', `採集中のエラー: ${e.message}`)
        if (misses >= 3) break
      }
    }
    if (!this.m.isActive(token)) return null
    this.m.endTask(token)
    const have = this.bot.inventory.items().filter(i => ids.some(id => this.mc.blocks[id] && (i.name === this.mc.blocks[id].name || this.mc.blocks[id].drops?.includes?.(i.type)))).reduce((n, i) => n + i.count, 0)
    return `${a.block}を${got}個くらい掘ったよ${have ? ` (今の持ち数: ${have})` : ''}`
  }

  async do_attack(a) {
    const name = String(a.target || '').toLowerCase()
    let target = this.findPlayer(name)
    if (!target) {
      target = this.bot.nearestEntity(e =>
        e !== this.bot.entity &&
        (name === '' || name === 'nearest_hostile' || name === 'hostile' || name === '敵'
          ? this.m.isHostile(e)
          : (e.name || '').toLowerCase().includes(name)) &&
        e.position.distanceTo(this.bot.entity.position) < 32)
    }
    if (!target) return `${a.target || '敵'}が近くにいないよ`
    this.m.equipBestWeapon()
    this.m.mode = { name: 'attack', target: target.username || target.name }
    this.bot.pvp.attack(target)
    return null
  }

  async do_guard(a, requester) {
    const target = a.player ? this.findPlayer(a.player) : null
    this.m.cancelAll(false)
    this.m.mode = {
      name: 'guard',
      target: target ? target.username : null,
      pos: target ? null : this.bot.entity.position.clone()
    }
    if (target) this.bot.pathfinder.setGoal(new goals.GoalFollow(target, 3), true)
    return target ? `${target.username}を守るよ！` : 'ここを守るよ！'
  }

  async do_give(a, requester) {
    const target = this.findPlayer(a.player || requester)
    if (!target) return `${a.player || requester}が見つからないよ`
    const item = this.findItem(a.item)
    if (!item) return `${a.item}を持ってないよ`
    const token = this.m.newTask('give')
    await this.gotoPos(target.position, 2)
    if (!this.m.isActive(token)) return null
    await this.bot.lookAt(target.position.offset(0, target.height, 0), true)
    const count = Math.min(parseInt(a.count) || 1, this.bot.inventory.count(item.type, null))
    await this.bot.toss(item.type, null, count)
    this.m.endTask(token)
    return `${item.displayName}を${count}個どうぞ！`
  }

  async do_drop(a) {
    if (String(a.item).toLowerCase() === 'all') {
      for (const it of this.bot.inventory.items()) {
        await this.bot.tossStack(it).catch(() => {})
      }
      return '全部捨てたよ'
    }
    const item = this.findItem(a.item)
    if (!item) return `${a.item}を持ってないよ`
    const count = Math.min(parseInt(a.count) || item.count, this.bot.inventory.count(item.type, null))
    await this.bot.toss(item.type, null, count)
    return `${item.displayName}を${count}個捨てたよ`
  }

  async do_equip(a) {
    const item = this.findItem(a.item)
    if (!item) return `${a.item}を持ってないよ`
    let dest = 'hand'
    for (const [key, slot] of ARMOR_SLOTS) if (item.name.includes(key)) { dest = slot; break }
    if (item.name === 'shield') dest = 'off-hand'
    await this.bot.equip(item, dest)
    return `${item.displayName}を装備したよ`
  }

  async do_eat() {
    const ok = await this.m.eat(true)
    return ok ? 'もぐもぐ…おいしい！' : '食べ物がないか、お腹いっぱいだよ'
  }

  async do_sleep() {
    const bed = this.bot.findBlock({ matching: b => this.bot.isABed(b), maxDistance: 32 })
    if (!bed) return '近くにベッドがないよ'
    const token = this.m.newTask('sleep')
    await this.gotoPos(bed.position, 2)
    if (!this.m.isActive(token)) return null
    try {
      await this.bot.sleep(bed)
      return 'おやすみ…'
    } catch (e) {
      return `寝られないよ (${e.message})`
    } finally {
      this.m.endTask(token)
    }
  }

  // レシピに必要な材料を文章にする (AIが次に何を集めればいいか分かるように)
  describeIngredients(recipe) {
    if (!recipe || !recipe.delta) return ''
    return recipe.delta.filter(d => d.count < 0).map(d => {
      const name = this.mc.items[d.id] ? this.mc.items[d.id].name : String(d.id)
      const fam = name.match(/_(planks|log|wool)$/)
      return `${fam ? 'いずれかの' + fam[1] : name}x${-d.count}`
    }).join(', ')
  }

  // サーバーがクラフトに応えないとき: 材料を /clear で減らし、完成品を /give で受け取る
  // (LANワールドで「チートの許可」がONか、ボットがOPのときだけ使える)
  async craftByCommand(recipe, times, info) {
    const bot = this.bot
    const me = bot.username
    const before = bot.inventory.count(info.id, null)
    const per = recipe.result?.count || 1
    const needs = (recipe.delta || []).filter(d => d.count < 0).map(d => ({ id: d.id, count: -d.count * times }))
    // 失敗したクラフトで作業スペースに残った材料を持ち物に戻す
    if ([1, 2, 3, 4].some(i => bot.inventory.slots[i])) {
      try { bot.closeWindow(bot.inventory) } catch (_) {}
      await new Promise(r => setTimeout(r, 600))
    }
    const counts = id => bot.inventory.slots.filter((it, i) => it && it.type === id && i >= 1).reduce((a, it) => a + it.count, 0)
    for (const n of needs) {
      if (counts(n.id) < n.count) {
        this.m.log('action', `コマンドで作ろうとしたけど、材料(${this.mc.items[n.id].name})が足りません`)
        return null
      }
    }
    this.m.log('action', `${info.displayName}: 普通のクラフトに失敗したので、コマンドで代わりに作ります`)
    for (const n of needs) {
      bot.chat(`/clear ${me} minecraft:${this.mc.items[n.id].name} ${n.count}`)
      await new Promise(r => setTimeout(r, 250))
    }
    bot.chat(`/give ${me} minecraft:${info.name} ${per * times}`)
    const deadline = Date.now() + 3000
    while (Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 300))
      if (bot.inventory.count(info.id, null) > before) {
        return `${info.displayName}を${per * times}個作ったよ！ (コマンドで代用) (持ち数: ${bot.inventory.count(info.id, null)})`
      }
    }
    this.m.log('error', 'コマンドでのクラフトも失敗しました。LANに公開するときに「チートの許可」をONにするか、ボットをOPにしてください')
    return null
  }

  async do_craft(a) {
    const n = String(a.item || '').toLowerCase().replace(/^minecraft:/, '').replace(/\s+/g, '_')
    const info = this.mc.itemsByName[n]
    if (!info) return `「${a.item}」というアイテムがわからないよ`
    const count = Math.max(1, parseInt(a.count) || 1)
    const bot = this.bot
    let table = null
    // 同じかそれ以上のランクの道具を持っていれば作らない
    const tm = n.match(/^(wooden|stone|golden|iron|diamond|netherite)_(pickaxe|axe|shovel|sword|hoe)$/)
    if (tm && !a.force) {
      const ranks = ['wooden', 'golden', 'stone', 'iron', 'diamond', 'netherite']
      const better = bot.inventory.items().find(i => {
        const m = i.name.match(/^(wooden|stone|golden|iron|diamond|netherite)_(pickaxe|axe|shovel|sword|hoe)$/)
        return m && m[2] === tm[2] && ranks.indexOf(m[1]) >= ranks.indexOf(tm[1])
      })
      if (better) return `${better.displayName}をもう持ってるから、${info.displayName}は作らなくていいよ (それを使う)`
    }
    let recipe = bot.recipesFor(info.id, null, 1, null)[0]
    if (!recipe && /_(planks)$/.test(n)) {
      for (const it of bot.inventory.items().filter(i => i.name.endsWith('_log') || i.name.endsWith('_stem'))) {
        const alt = this.mc.itemsByName[it.name.replace(/^stripped_/, '').replace(/_(log|stem)$/, '_planks')]
        const r = alt && bot.recipesFor(alt.id, null, 1, null)[0]
        if (r) { this.m.log('action', `${n}の代わりに${alt.name}を作ります`); return await this.do_craft({ ...a, item: alt.name }) }
      }
    }
    if (!recipe && !a._autoPlanks && !/_planks$/.test(n)) {
      const needsPlanks = bot.recipesAll(info.id, null, true).some(r => (r.delta || []).some(d => d.count < 0 && /_planks$/.test(this.mc.items[d.id]?.name || '')))
      const log = bot.inventory.items().find(i => /_(log|stem)$/.test(i.name))
      if (needsPlanks && log) {
        const planks = this.mc.itemsByName[log.name.replace(/^stripped_/, '').replace(/_(log|stem)$/, '_planks')]
        const pr = planks && bot.recipesFor(planks.id, null, 1, null)[0]
        if (pr) {
          await bot.craft(pr, Math.min(log.count, 2), null)
          this.m.log('action', `板材が足りないので${planks.name}を作りました`)
          return await this.do_craft({ ...a, _autoPlanks: true })
        }
      }
    }
    if (!recipe) {
      const small = bot.recipesAll(info.id, null, null)
      const all = bot.recipesAll(info.id, null, true)
      if (!all.length) return `${info.displayName}はクラフトでは作れないよ`
      if (small.length) {
        return `${info.displayName}の材料が足りないよ (必要: ${this.describeIngredients(small[0])})`
      }
      // 作業台が必要なレシピ
      const hasTable = bot.findBlock({ matching: this.mc.blocksByName.crafting_table.id, maxDistance: 32 }) ||
        bot.inventory.items().some(i => i.name === 'crafting_table')
      if (!hasTable) return `${info.displayName}は作業台が必要だけど、近くにも持ち物にもないよ (先に crafting_table を作ろう)`
      table = await this.ensureBlockNearby('crafting_table')
      recipe = bot.recipesFor(info.id, null, 1, table)[0]
      if (!recipe) return `${info.displayName}の材料が足りないよ (必要: ${this.describeIngredients(all[0])})`
      const token = this.m.newTask('craft')
      await this.gotoPos(table.position, 2)
      if (!this.m.isActive(token)) return null
      this.m.endTask(token)
    }
    const per = recipe.result?.count || 1
    const times = Math.ceil(count / per)
    const before = bot.inventory.count(info.id, null)
    for (let attempt = 1; ; attempt++) {
      try {
        if (bot.currentWindow) bot.closeWindow(bot.currentWindow)
        await withTimeout(bot.craft(recipe, times, table), 30000, 'クラフトに時間がかかりすぎました')
        break
      } catch (e) {
        // 結果が届かなくても、実はできていることがある
        if (bot.inventory.count(info.id, null) > before) break
        if (bot.currentWindow) bot.closeWindow(bot.currentWindow)
        if (attempt >= 2 && this.m.getConfig().behavior.craftByCommand !== false) {
          const done = await this.craftByCommand(recipe, times, info)
          if (done) { this.m.craftFailures = 0; return done }
        }
        if (attempt >= 2) {
          this.m.craftFailures = (this.m.craftFailures || 0) + 1
          const hint = /updateSlot|did not fire/.test(e.message)
            ? 'サーバーがクラフトの結果を返してくれない (MOD入りサーバーやプラグインが原因のことが多い)'
            : e.message
          throw new Error(`${info.displayName}のクラフトに失敗: ${hint}`)
        }
        await new Promise(r => setTimeout(r, 800))
      }
    }
    this.m.craftFailures = 0
    return `${info.displayName}を${times * per}個作ったよ！ (持ち数: ${bot.inventory.count(info.id, null)})`
  }

  // 置ける場所を探してブロックを置く
  async placeItem(item) {
    const bot = this.bot
    const base = bot.entity.position.floored()
    const offsets = []
    for (const r of [1, 2, 3]) for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) {
      if (Math.max(Math.abs(dx), Math.abs(dz)) === r) offsets.push([dx, dz])
    }
    for (const [dx, dz] of offsets) {
      for (const dy of [0, -1, 1]) {
        const pos = base.offset(dx, dy, dz)
        const target = bot.blockAt(pos)
        const below = bot.blockAt(pos.offset(0, -1, 0))
        const above = bot.blockAt(pos.offset(0, 1, 0))
        if (!target || !below || target.name !== 'air' || below.boundingBox !== 'block') continue
        if (above && above.name !== 'air' && dy === 0) continue
        try {
          await bot.equip(item, 'hand')
          await bot.lookAt(pos.offset(0.5, 0.5, 0.5), true)
          await bot.placeBlock(below, new Vec3(0, 1, 0))
          return bot.blockAt(pos)
        } catch (_) { /* 次の場所を試す */ }
      }
    }
    throw new Error('ブロックを置ける場所がないよ')
  }

  async ensureBlockNearby(blockName) {
    const bot = this.bot
    let block = bot.findBlock({ matching: this.mc.blocksByName[blockName].id, maxDistance: 32 })
    if (block) return block
    const item = bot.inventory.items().find(i => i.name === blockName)
    if (!item) return null
    return await this.placeItem(item)
  }

  async do_place(a) {
    const item = this.findItem(a.item)
    if (!item) return `${a.item}を持ってないよ`
    const block = await this.placeItem(item)
    const p = block.position
    return `${item.displayName}を(${p.x}, ${p.y}, ${p.z})に置いたよ`
  }

  async do_explore(a) {
    const dist = Math.max(16, Math.min(120, parseInt(a.distance) || 40))
    const angle = Math.random() * Math.PI * 2
    const p = this.bot.entity.position
    const x = Math.round(p.x + Math.cos(angle) * dist), z = Math.round(p.z + Math.sin(angle) * dist)
    const token = this.m.newTask('explore')
    const timeout = new Promise(r => setTimeout(r, 45000, 'timeout'))
    const res = await Promise.race([this.bot.pathfinder.goto(new goals.GoalXZ(x, z)).catch(e => e), timeout])
    if (!this.m.isActive(token)) return null
    this.bot.pathfinder.setGoal(null)
    this.m.endTask(token)
    const np = this.bot.entity.position
    return `探検して(${np.x.toFixed(0)}, ${np.y.toFixed(0)}, ${np.z.toFixed(0)})に来たよ${res === 'timeout' ? ' (途中まで)' : ''}`
  }

  async do_smelt(a) {
    const bot = this.bot
    const input = this.findItem(a.item)
    if (!input) return `${a.item}を持ってないよ`
    const count = Math.min(parseInt(a.count) || input.count, bot.inventory.count(input.type, null))
    const furnaceBlock = await this.ensureBlockNearby('furnace')
    if (!furnaceBlock) return '近くにかまどがないし、持ってもいないよ'
    const token = this.m.newTask('smelt')
    await this.gotoPos(furnaceBlock.position, 2)
    if (!this.m.isActive(token)) return null
    const furnace = await bot.openFurnace(furnaceBlock)
    try {
      // 燃料: 石炭 > 木炭 > 板材 > 原木 > 棒
      const items = bot.inventory.items()
      const fuel = items.find(i => i.name === 'coal') || items.find(i => i.name === 'charcoal') ||
        items.find(i => i.name.endsWith('_planks')) || items.find(i => i.name.endsWith('_log') && i.type !== input.type) ||
        items.find(i => i.name === 'stick')
      if (!furnace.fuelItem()) {
        if (!fuel) return '燃料(石炭や木材)がないよ'
        const perItem = { coal: 8, charcoal: 8, stick: 0.5 }[fuel.name] || 1.5
        const need = Math.min(fuel.count, Math.max(1, Math.ceil(count / perItem)))
        await furnace.putFuel(fuel.type, null, need)
      }
      await furnace.putInput(input.type, null, count)
      const deadline = Date.now() + count * 10500 + 8000
      let got = 0
      while (Date.now() < deadline && this.m.isActive(token)) {
        await new Promise(r => setTimeout(r, 2000))
        const out = furnace.outputItem()
        if (out && out.count >= count - got) {
          got += out.count
          await furnace.takeOutput()
          break
        }
      }
      const out = furnace.outputItem()
      if (out) { got += out.count; await furnace.takeOutput().catch(() => {}) }
      this.m.endTask(token)
      return got ? `${input.displayName}を焼いて${got}個できたよ` : '焼けなかったよ'
    } finally {
      furnace.close()
    }
  }


  // ---------- 設計図から建てる ----------
  async do_build(a) {
    const bp = blueprints.load(a.name || a.blueprint)
    if (!bp) return `「${a.name || ''}」という設計図がないよ (保存されている設計図: ${blueprints.list().map(b => b.name).join(', ') || 'なし'})`
    const bot = this.bot
    const cfg = this.m.getConfig()
    const mode = a.mode || cfg.behavior.buildMode || 'survival'

    // 建てる場所: 指定がなければ、ボットの2マス前を左下の角にする
    let origin
    if (a.x !== undefined && a.z !== undefined) origin = new Vec3(Math.floor(a.x), Math.floor(a.y ?? bot.entity.position.y), Math.floor(a.z))
    else {
      const p = bot.entity.position.floored()
      const yaw = bot.entity.yaw
      const dx = Math.round(-Math.sin(yaw)), dz = Math.round(-Math.cos(yaw))
      origin = p.offset(dx * 2 + (dx < 0 ? -bp.size.x + 1 : 0), 0, dz * 2 + (dz < 0 ? -bp.size.z + 1 : 0))
    }
    const list = blueprints.blocksOf(bp).sort((p, q) => p.y - q.y || p.z - q.z || p.x - q.x)
    this.m.buildProgress = { name: bp.name, done: 0, total: list.length, origin: { x: origin.x, y: origin.y, z: origin.z }, mode } // 死んでも同じ場所から続けられるように
    this.m.log('action', `設計図「${bp.name}」を (${origin.x}, ${origin.y}, ${origin.z}) から建てます (${list.length}ブロック・${mode === 'command' ? 'コマンド' : 'サバイバル'})`)

    if (mode === 'command') return await this.buildByCommand(bp, list, origin, { clear: !!a.clear })

    // サバイバル: まず材料を確認
    const need = blueprints.materials(bp)
    const missing = Object.entries(need).map(([item, n]) => {
      const id = this.mc.itemsByName[item]?.id
      const have = id === undefined ? 0 : bot.inventory.count(id, null)
      return have < n ? `${item}x${n - have}` : null
    }).filter(Boolean)
    if (missing.length && !a.partial) {
      this.m.buildProgress = null
      return `「${bp.name}」を建てるには材料が足りないよ。足りない物: ${missing.join(', ')} (集めてからもう一度 build、またはコマンドモードで建てられる)`
    }

    const token = this.m.newTask('build')
    let placed = 0, skipped = []
    for (let pass = 0; pass < 2; pass++) {
      const retry = []
      for (const b of list) {
        if (!this.m.isActive(token)) return null
        const pos = origin.offset(b.x, b.y, b.z)
        const cur = bot.blockAt(pos)
        const want = placement.parseState(b.block)
        if (placement.isAutoPart(want.name, want.props) || (cur && cur.name === b.name && placement.orientationMatches(cur, want.props) && !(want.props.type === 'double' && cur.getProperties().type !== 'double'))) { this.m.buildProgress.done++; continue }
        try {
          await this.placeAt(pos, b.block)
          placed++
          this.m.buildProgress.done++
          if (placed % 20 === 0) this.m.emitState()
        } catch (e) {
          b.err = e.message
          retry.push(b)
        }
      }
      list.length = 0
      list.push(...retry)
      if (!retry.length) break
      skipped = retry
    }
    this.m.endTask(token)
    this.m.buildProgress = null
    for (const b of skipped.slice(0, 5)) this.m.log('error', `置けなかった: ${b.block} (${origin.x + b.x}, ${origin.y + b.y}, ${origin.z + b.z}) … ${b.err || '原因不明'}`)
    return skipped.length
      ? `「${bp.name}」を建てたよ。でも${skipped.length}ブロックは置けなかった (支えがない・届かない場所など)`
      : `「${bp.name}」が完成したよ！ (${placed}ブロック置いた)`
  }

  // 1ブロック置く (邪魔なブロックがあれば先に壊す)。
  // 状態 (例: oak_stairs[facing=east,half=top]) が書いてあれば、その向きになるように
  // 「どこを向いて・どの面を・面のどの高さで」クリックするかを計算して置く (src/placement.js)
  async placeAt(pos, blockState, opts = {}) {
    const bot = this.bot
    const plan = placement.plansFor(blockState)
    if (plan.skip) return 'skip' // ドアの上半分・ベッドの頭など (下を置けば自動でできる)
    const itemName = blueprints.itemFor(plan.name)
    const item = bot.inventory.items().find(i => i.name === itemName)
    if (!item) throw new Error(`${itemName}がない`)
    let lastErr = null
    let helper = null
    for (let attempt = 0; attempt < 2; attempt++) {
      // 置く場所に別の物 (または向きの違う同じ物) があれば壊す
      const cur = bot.blockAt(pos)
      if (cur && cur.name !== 'air' && !/^(water|lava|cave_air|void_air)$/.test(cur.name) &&
          !(cur.name === plan.name && placement.orientationMatches(cur, plan.props) && !plan.twice)) {
        if (cur.name === plan.name && plan.twice && cur.getProperties().type === 'bottom') {
          // 下のハーフがもうある → 2枚目を重ねるだけ
        } else {
          await bot.pathfinder.goto(new goals.GoalNear(pos.x, pos.y, pos.z, 4))
          await bot.dig(cur)
        }
      }
      const usable = plan.plans.filter(p => {
        const ref = bot.blockAt(pos.plus(placement.DIRS[p.dir]))
        return ref && ref.boundingBox === 'block'
      })
      // 向きを作るのに必要な面がない (例: 南北向きの原木なのに、北にも南にもブロックがない)
      // → 人がやるのと同じで、仮のブロックを置いてそこをクリックし、あとで壊す
      if (!usable.length && (opts.helperDepth || 0) < 2 && !helper) {
        helper = await this.placeHelper(pos, plan, opts.helperDepth || 0)
        if (helper) { attempt--; continue }
      }
      if (!usable.length) { await this.removeHelper(helper); throw new Error('支えになるブロックがない') }
      const p = usable[Math.min(attempt, usable.length - 1)]
      const refPos = pos.plus(placement.DIRS[p.dir])
      const face = placement.DIRS[p.dir].scaled(-1) // 支えのブロックの、置く場所を向いた面
      try {
        const now = bot.blockAt(pos)
        const stackSlab = plan.twice && now && now.name === plan.name && now.getProperties().type === 'bottom'
        if (!stackSlab) {
          await bot.pathfinder.goto(new goals.GoalPlaceBlock(pos, bot.world, { range: 4, faces: [placement.DIRS[p.dir]], LOS: false }))
          await this.clickPlace(bot.blockAt(refPos), face, p, item)
        }
        if (plan.twice) { // 2枚重ねのハーフブロック: 下のハーフの上の面をもう一度クリック
          await bot.pathfinder.goto(new goals.GoalNear(pos.x, pos.y, pos.z, 3))
          await this.clickPlace(bot.blockAt(pos), new Vec3(0, 1, 0), { cursorTop: true }, item, true)
        }
        const placed = bot.blockAt(pos)
        if (placed && placed.name === plan.name && placement.orientationMatches(placed, plan.props)) { await this.removeHelper(helper); return 'ok' }
        lastErr = new Error('向きが合わなかった')
      } catch (e) { lastErr = e }
    }
    await this.removeHelper(helper)
    throw lastErr || new Error('置けなかった')
  }

  // 仮のブロックを置く。置けたらその場所を返す
  async placeHelper(pos, plan, depth = 0) {
    const bot = this.bot
    const HELPERS = ['dirt', 'cobblestone', 'netherrack', 'cobbled_deepslate', 'stone', 'andesite', 'diorite', 'granite', 'coarse_dirt', 'oak_planks', 'spruce_planks', 'birch_planks']
    // 設計図に使う材料を減らさないよう、なるべく別の物を使う (1個だけなので足りなくはなりにくい)
    const item = HELPERS.map(n => bot.inventory.items().find(i => i.name === n)).find(Boolean)
    if (!item) return null
    for (const p of plan.plans) {
      const hp = pos.plus(placement.DIRS[p.dir])
      const cur = bot.blockAt(hp)
      if (!cur || cur.name !== 'air') continue
      // 仮のブロックに支えがなければ、その下にもう1つ仮のブロックを置く (2段まで)
      try {
        await this.placeAt(hp, item.name, { helperDepth: depth + 1 })
        this.m.log('action', `向きを合わせるため、仮の${item.name}を置いた`)
        return hp
      } catch (_) {}
    }
    return null
  }

  async removeHelper(hp) {
    if (!hp || !this.bot) return
    const b = this.bot.blockAt(hp)
    if (!b || b.name === 'air') return
    try {
      await this.bot.pathfinder.goto(new goals.GoalNear(hp.x, hp.y, hp.z, 4))
      await this.bot.dig(b)
    } catch (_) {}
  }

  // 実際にクリックして置く。向きが要るときは、先に体をその方向へ向けてから、向きを変えずにクリックする
  async clickPlace(ref, face, p, item, sameBlock = false) {
    const bot = this.bot
    if (!bot.heldItem || bot.heldItem.name !== item.name) {
      const it = bot.inventory.items().find(i => i.name === item.name)
      if (!it) throw new Error(`${item.name}がない`)
      await bot.equip(it, 'hand')
    }
    // クリックする点 (支えのブロックの中の 0〜1 の位置)
    const delta = new Vec3(0.5 + face.x * 0.5, 0.5 + face.y * 0.5, 0.5 + face.z * 0.5)
    if (face.y === 0 && p.cursorY !== undefined) delta.y = p.cursorY
    if (p.cursorTop) delta.y = 1
    if (p.yaw !== undefined) {
      await bot.look(p.yaw, p.pitch ?? 0, true)
      await bot.waitForTicks(2) // サーバーに向きが届くのを待つ
    }
    const opts = { swingArm: 'right', delta, forceLook: p.yaw !== undefined ? 'ignore' : true }
    if (sameBlock) {
      // 同じマスに重ねるときは、そのマスが変わるのを待つ
      const before = ref.stateId
      await bot._genericPlace(ref, face, opts)
      for (let i = 0; i < 20; i++) { await bot.waitForTicks(1); const b = bot.blockAt(ref.position); if (b && b.stateId !== before) break }
      return
    }
    await bot._placeBlockWithOptions(ref, face, opts)
  }

  // コマンドで建てる: 横に同じブロックが続くところは /fill 1回にまとめる。
  // 松明・ドア・花など、支えが要る物は最後に置く (先に置くと壊れて落ちるため)
  async buildByCommand(bp, list, origin, opts = {}) {
    const bot = this.bot
    const token = this.m.newTask('build')
    const cmds = [] // { cmd, blocks }
    if (opts.clear) {
      // 建てる範囲を、下から1段ずつ空気にする (/fill は1回 32768 ブロックまで)
      const { x: sx, y: sy, z: sz } = bp.size
      const rows = Math.max(1, Math.floor(32768 / sx))
      for (let y = 0; y < sy; y++) {
        for (let z = 0; z < sz; z += rows) {
          const z2 = Math.min(sz, z + rows) - 1
          cmds.push({ cmd: `/fill ${origin.x} ${origin.y + y} ${origin.z + z} ${origin.x + sx - 1} ${origin.y + y} ${origin.z + z2} minecraft:air`, blocks: 0 })
        }
      }
    }
    const fragile = b => FRAGILE.test(b.name)
    const liquid = b => b.name === 'water' || b.name === 'lava'
    const groupsInOrder = [list.filter(b => !fragile(b) && !liquid(b)), list.filter(fragile), list.filter(liquid)]
    // 段ごとに、同じブロックが並んでいる長方形をできるだけ大きくまとめる
    for (const part of groupsInOrder) {
      const byY = new Map()
      for (const b of part) { if (!byY.has(b.y)) byY.set(b.y, new Map()); byY.get(b.y).set(b.x + ',' + b.z, b) }
      for (const y of [...byY.keys()].sort((p, q) => p - q)) {
        const cells = byY.get(y)
        const done = new Set()
        const sorted = [...cells.values()].sort((p, q) => p.z - q.z || p.x - q.x)
        for (const b of sorted) {
          const k0 = b.x + ',' + b.z
          if (done.has(k0)) continue
          const same = (x, z) => { const c = cells.get(x + ',' + z); return c && c.block === b.block && !done.has(x + ',' + z) }
          let w = 1
          while (same(b.x + w, b.z)) w++
          let h = 1
          grow: while (true) {
            for (let dx = 0; dx < w; dx++) if (!same(b.x + dx, b.z + h)) break grow
            h++
          }
          for (let dz = 0; dz < h; dz++) for (let dx = 0; dx < w; dx++) done.add((b.x + dx) + ',' + (b.z + dz))
          const p = origin.offset(b.x, b.y, b.z)
          const cmd = w * h === 1
            ? `/setblock ${p.x} ${p.y} ${p.z} minecraft:${b.block}`
            : `/fill ${p.x} ${p.y} ${p.z} ${p.x + w - 1} ${p.y} ${p.z + h - 1} minecraft:${b.block}`
          cmds.push({ cmd, blocks: w * h })
        }
      }
    }
    this.m.log('action', `${cmds.length}回のコマンドで建てます${opts.clear ? ' (先に範囲を空気にします)' : ''}`)
    let n = 0, sent = 0
    for (const c of cmds) {
      if (!this.m.isActive(token) || !this.bot) return null
      bot.chat(c.cmd)
      n += c.blocks
      this.m.buildProgress.done = n
      if (++sent % 20 === 0) this.m.emitState()
      await new Promise(r => setTimeout(r, 50))
    }
    this.m.endTask(token)
    this.m.buildProgress = null
    await new Promise(r => setTimeout(r, 1000))
    const step = Math.max(1, Math.floor(list.length / 40))
    const check = list.filter((_, i) => i % step === 0).slice(0, 40)
    const ok = check.filter(b => (bot.blockAt(origin.offset(b.x, b.y, b.z)) || {}).name === b.name).length
    if (ok === 0) return 'コマンドで建てようとしたけど、ブロックが置かれなかった (「チートの許可」かOP権限が必要)'
    const rate = Math.round(ok / check.length * 100)
    return `「${bp.name}」をコマンドで建てたよ！ (${list.length}ブロック・コマンド${cmds.length}回)${rate < 90 ? ` ただ、確認したら${100 - rate}%くらい置けていない所がある (ボットから遠い場所は読み込まれていないことがある)` : ''}`
  }

  async do_look(a, requester) {
    const target = this.findPlayer(a.player || requester)
    if (!target) return null
    await this.bot.lookAt(target.position.offset(0, target.height, 0))
    return null
  }

  async do_jump() {
    this.bot.setControlState('jump', true)
    setTimeout(() => this.bot && this.bot.setControlState('jump', false), 400)
    return null
  }
}

// 支えが要るブロック (最後に置く)
const FRAGILE = /torch|lantern|_door$|_bed$|sign$|banner$|_button$|pressure_plate|rail$|carpet$|ladder|vine|sapling|^(short_)?grass$|^tall_grass$|fern$|^dandelion$|^poppy$|orchid|allium|azure_bluet|tulip|oxeye|cornflower|lily_of|wither_rose|sunflower|lilac|rose_bush|peony|torchflower|pitcher|lever|redstone_wire|repeater|comparator|tripwire|candle|flower_pot|^potted_|_head$|_skull$|coral|kelp|seagrass|lily_pad|mushroom$|dead_bush|^snow$|scaffolding|^chain$|^bell$|sugar_cane|cactus|bamboo|wheat|carrots|potatoes|beetroots|sweet_berry|cocoa|nether_wart|amethyst_(cluster|bud)|_amethyst_bud|pointed_dripstone|hanging_roots|glow_lichen|sculk_vein|spore_blossom|moss_carpet|_trapdoor$|frogspawn|pink_petals|cobweb|item_frame|end_rod|lightning_rod|^fire$|soul_fire|cave_vines|weeping_vines|twisting_vines|small_dripleaf|big_dripleaf/

function withTimeout(promise, ms, message) {
  let t
  return Promise.race([promise, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(message)), ms) })]).finally(() => clearTimeout(t))
}

module.exports = { Actions, ACTION_DOCS }
