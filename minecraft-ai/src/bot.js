// ボット本体の管理 (接続・チャット・AI・自動行動)
const EventEmitter = require('events')
const path = require('path')
const mineflayer = require('mineflayer')
const { pathfinder, Movements, goals } = require('mineflayer-pathfinder')
const sleep = ms => new Promise(r => setTimeout(r, ms))
const collectBlock = require('mineflayer-collectblock').plugin
const pvp = require('mineflayer-pvp').plugin
const ai = require('./ai')
const { Actions, ACTION_DOCS } = require('./actions')
const { GoalRunner, GOAL_RULES } = require('./goal')
const modded = require('./modded')
const blueprints = require('./blueprints')
const skins = require('./skins')

const BAD_FOODS = ['rotten_flesh', 'spider_eye', 'poisonous_potato', 'pufferfish', 'chicken', 'suspicious_stew']
const WEAPON_ORDER = ['netherite_sword', 'diamond_sword', 'netherite_axe', 'diamond_axe', 'iron_sword', 'iron_axe',
  'stone_sword', 'stone_axe', 'golden_sword', 'wooden_sword', 'golden_axe', 'wooden_axe']
const NEUTRAL_EXCLUDE = ['enderman', 'zombified_piglin', 'piglin']

class BotManager extends EventEmitter {
  constructor(getConfig, botCfg, registry) {
    super()
    this.getConfig = getConfig
    this.botCfg = botCfg // { id, username, personality }
    this.id = botCfg.id
    this.registry = registry // 他のボットの名前を知るため
    this.bot = null
    this.mcData = null
    this.status = 'disconnected' // disconnected | connecting | connected
    this.mode = { name: 'idle' }
    this.taskToken = 0
    this.runId = 0
    this.history = []
    this.pendingNotes = []
    this.aiBusy = false
    this.aiQueue = []
    this.lastTalk = {} // player -> timestamp (会話の継続判定)
    this.manualDisconnect = false
    this.reconnectTimer = null
    this.loopTimer = null
    this.eating = false
    this.logs = []
    this.actions = new Actions(this)
    this.goalRunner = new GoalRunner(this)
    this.lastActivity = Date.now()
    this.autoPicking = false
    this.autoHistory = [] // 自立モードで最近やったこと
  }

  // ================= 自立モード =================
  setAutonomous(on) {
    this.lastActivity = Date.now() - (on ? 1e9 : 0) // ONにしたらすぐ動き出す
    this.log('system', on ? '自立モードON: ひまなときは自分でやることを決めます' : '自立モードOFF')
    if (on && this.bot) this.say('よし、じゃあ自分で好きにやってみるね', false)
    if (!on && this.goalRunner.active && this.goalRunner.goal.auto) this.goalRunner.stop('自立モードOFF')
    this.emitState()
  }

  touch() { this.lastActivity = Date.now() }

  // ================= グループ =================
  get team() { return this.registry && this.registry.team }
  teamBusy() { return !!(this.team && this.team.isBusy(this.id)) }
  myGroup() { return this.team ? this.team.groupOf(this.id) : null }

  // 「!team グループ名 指示」: 同じチャットを全員が受け取るので、そのグループのリーダー1人だけが処理する
  async handleTeamCommand(username, args) {
    const team = this.team
    if (!team) return
    let g = args.length ? team.findByName(args[0]) : null
    if (g) args = args.slice(1)
    else g = this.myGroup() || (team.groups.length === 1 ? team.groups[0] : null)
    if (!g) {
      // どのグループか分からない → 最初に接続しているボットだけが答える
      if (this.registry.firstOnlineId && this.registry.firstOnlineId() === this.id) {
        this.say(team.groups.length ? `どのチーム？ ${team.groups.map(x => x.name).join(', ')}` : 'まだチームがないよ。パネルの「グループ」で作ってね', false)
      }
      return
    }
    const leader = team.leader(g)
    if (!leader || leader.id !== this.id) return
    const text = args.join(' ').trim()
    if (!text || ['stop', 'cancel', '中止', 'やめて'].includes(text)) {
      return this.say(team.stop(g.id) ? `チーム「${g.name}」の仕事を中止したよ` : `チーム「${g.name}」は今ひまだよ`, false)
    }
    try { await team.start(g.id, text, username) } catch (e) { this.say(e.message, false) }
  }

  // サーバーに FabricTailor (スキン変更MOD) が入っていれば、ボット自身が /skin コマンドでスキンを変える
  // → MODを入れていない人にも見える
  applyServerSkin() {
    const cfg = this.getConfig()
    if (!this.bot || cfg.behavior.skinViaServer === false || !skins.hasSkin(this.botCfg.username)) return
    const model = cfg.behavior.skinModel === 'slim' ? 'slim' : 'classic'
    const file = skins.appSkinPath(this.botCfg.username)
    this.log('system', `サーバーのスキンMOD (FabricTailor) でスキンを設定します`)
    this.bot.chat(`/skin set upload ${model} ${file}`)
  }

  onGoalFinished(goal, status) {
    this.touch()
    if (goal.auto) {
      this.autoHistory.push(`${goal.text} (${status === 'done' ? '達成' : status === 'failed' ? '失敗: ' + (goal.reason || '') : '中止'})`)
      if (this.autoHistory.length > 8) this.autoHistory.shift()
    }
  }

  async pickOwnGoal() {
    if (this.autoPicking) return
    this.autoPicking = true
    try {
      const cfg = this.getConfig()
      const prompt = `今はだれからも頼まれていない自由時間です。あなた自身の意思で、次にやりたいことを1つ決めてください。
最近自分でやったこと: ${this.autoHistory.join(' / ') || 'まだなし'}
- 今の状況・時間帯・体力・持ち物から、本物のプレイヤーが考えそうな「次の一手」を選ぶ (例: 道具がなければ道具、夜なら寝床や身を守る準備、食料が少なければ食料)
- 最近やったことと同じことはくり返さない。失敗したことは別のやり方か別の目標にする
- ゴールは「〇〇を作る」「〇〇を〇個集める」など、終わりがはっきりしたものにする
- たまには近くのプレイヤーに話しかけたり、遊びの提案をしてもいい
次のJSONだけを出力: {"goal": "やること", "say": "チャットで言う一言(独り言っぽく、短く)"}`
      const raw = await ai.complete(cfg.ai, this.buildSystemPrompt({ forGoal: true }), [{ role: 'user', content: `${this.statusText({ forGoal: true })}\n\n${prompt}` }], { purpose: 'plan' })
      const s = raw.indexOf('{'), e = raw.lastIndexOf('}')
      const res = JSON.parse(raw.slice(s, e + 1))
      if (!res.goal || !this.botCfg.autonomous || this.goalRunner.active || !this.bot) return
      if (res.say) this.say(String(res.say))
      this.log('system', `自分で決めた: ${res.goal}`)
      const requester = (cfg.behavior.owner || '').split(',')[0].trim() || this.nearestPlayerName()
      await this.goalRunner.start(String(res.goal), requester, { auto: true })
    } catch (e) {
      this.log('error', `自立モード: ${e.message}`)
    } finally {
      this.autoPicking = false
      this.touch()
    }
  }

  get name() { return this.bot ? this.bot.username : this.botCfg.username }

  // ================= ログ =================
  log(type, text, user = null) {
    const entry = { type, text: String(text), user, time: Date.now() }
    this.logs.push(entry)
    if (this.logs.length > 500) this.logs.shift()
    this.emit('log', entry)
    const tag = { chat: 'CHAT', ai: 'AI', system: 'SYS', action: 'ACT', error: 'ERR', whisper: 'DM', you: 'YOU' }[type] || type
    console.log(`[${this.botCfg.username}][${tag}] ${user ? user + ': ' : ''}${text}`)
  }

  // ================= 接続 =================
  connect() {
    if (this.bot) this.disconnect(true)
    const cfg = this.getConfig()
    this.manualDisconnect = false
    clearTimeout(this.reconnectTimer)
    this.status = 'connecting'
    this.emitState()
    this.log('system', `${cfg.server.host}:${cfg.server.port} に「${this.botCfg.username}」として接続中…`)

    let bot
    try {
      bot = mineflayer.createBot({
        host: cfg.server.host,
        port: Number(cfg.server.port) || 25565,
        username: this.botCfg.username,
        auth: cfg.server.auth === 'microsoft' ? 'microsoft' : 'offline',
        version: cfg.server.version || '1.20.1',
        profilesFolder: path.join(__dirname, '..', 'auth-cache'),
        onMsaCode: data => {
          this.log('system', `Microsoftログイン: ${data.verification_uri} を開いてコード「${data.user_code}」を入力してください`)
          this.emit('msaCode', data)
        },
        checkTimeoutInterval: 60000
      })
    } catch (e) {
      this.status = 'disconnected'
      this.log('error', `接続できませんでした: ${e.message}`)
      this.emitState()
      return
    }
    this.bot = bot
    // Forge / NeoForge のサーバーなら、ログイン時のやり取りをする (src/modded.js)
    const loader = (this.registry && this.registry.getLoader && this.registry.getLoader()) || 'vanilla'
    this.modded = modded.attach(bot, { loader, version: cfg.server.version || '1.20.1', host: cfg.server.host, port: Number(cfg.server.port) || 25565, log: (t, m) => this.log(t, m) })
    if (loader !== 'vanilla') bot.once('login', () => modded.solidUnknownBlocks(bot))
    bot.loadPlugin(pathfinder)
    bot.loadPlugin(collectBlock)
    bot.loadPlugin(pvp)

    bot.once('spawn', () => {
      this.mcData = require('minecraft-data')(bot.version)
      const moves = new Movements(bot)
      moves.allowSprinting = true
      moves.canDig = true
      bot.pathfinder.setMovements(moves)
      bot.pathfinder.thinkTimeout = 15000 // 遠い場所への道を探すときの考える時間
      bot.collectBlock.movements = moves
      this.status = 'connected'
      this.log('system', `ワールドに参加しました！ (バージョン ${bot.version})`)
      this.emitState()
      this.startLoop()
      setTimeout(() => this.applyServerSkin(), 3000)
    })

    bot.on('chat', (username, message) => this.onChat(username, message, false))
    bot.on('whisper', (username, message) => this.onChat(username, message, true))
    bot.on('messagestr', (msg, position) => {
      // プレイヤーチャット以外 (参加/退出/死亡メッセージなど) をログに
      if (position !== 'system') return
      if (/^<[^>]+>\s/.test(msg)) return // プレイヤーの発言は 'chat' イベントで処理済み
      if (/whispers to you|にささやかれました/.test(msg)) return
      this.log('system', msg)
    })
    bot.on('health', () => {
      const cfg2 = this.getConfig()
      if (cfg2.behavior.autoEat && bot.food <= 14) this.eat(false)
    })
    bot.on('death', () => this.onDeath())
    // リスポーンすると 'spawn' がもう一度来る
    bot.on('spawn', () => { if (this.deathInfo && !this.recovering) this.afterRespawn() })
    bot.on('kicked', reason => {
      let text = reason
      try { text = typeof reason === 'string' ? reason : JSON.stringify(reason) } catch (_) {}
      if (text.includes('unverified_username') || text.includes('multiplayer.disconnect.not_whitelisted') || text.includes('multiplayer.disconnect.banned')) {
        this.manualDisconnect = true // 再接続しても同じなので止める
      }
      if (text.includes('unverified_username')) {
        this.log('error', 'このサーバーは正規アカウントしか入れない設定です (online-mode=true)。server.properties を online-mode=false にしてサーバーを再起動するか、設定のログイン方式を「Microsoftアカウント」にしてください')
        return
      }
      if (text.includes('not_whitelisted')) {
        this.log('error', 'ホワイトリストに入っていないので入れません。サーバーで /whitelist add ' + bot.username + ' を実行してください')
        return
      }
      if (/requires? (Neo)?Forge|FML|fml\.menu|mismatched mod|neoforge\.network|You are trying to connect to a server that is running NeoForge/i.test(text)) {
        if (this.modded && this.modded.retryWanted) return // 覚えて、つなぎ直す
        this.log('error', `MODサーバーに入れませんでした。インスタンスのMODローダーとバージョンがサーバーと同じか確認してください: ${text.slice(0, 300)}`)
        return
      }
      if (text.includes('outdated') || text.includes('incompatible')) {
        if (this.modded && this.modded.retryWanted) return
        this.log('error', `バージョンが合っていません。サーバーが ${cfg.server.version} か確認してください: ${text}`)
        return
      }
      this.log('error', `キックされました: ${text}`)
    })
    bot.on('error', err => {
      const msg = err.code === 'ECONNREFUSED'
        ? 'サーバーに接続できません。アドレス・ポート、サーバーが起動しているか確認してください'
        : err.message
      this.log('error', msg)
    })
    bot.on('end', reason => {
      this.stopLoop()
      if (this.goalRunner.active) this.goalRunner.stop('切断されたため')
      this.bot = null
      this.status = 'disconnected'
      this.mode = { name: 'idle' }
      this.log('system', `切断されました (${reason || '不明'})`)
      this.emitState()
      const c = this.getConfig()
      // NeoForge: 必要なチャンネルを覚えたので、すぐつなぎ直す
      if (!this.manualDisconnect && this.modded && this.modded.retryWanted) {
        const tries = this.modded.tries
        this.reconnectTimer = setTimeout(() => { this.connect(); if (this.modded) this.modded.tries = tries }, 1500)
        return
      }
      if (!this.manualDisconnect && c.server.autoReconnect) {
        this.log('system', '10秒後に再接続します…')
        this.reconnectTimer = setTimeout(() => this.connect(), 10000)
      }
    })
    bot.on('physicsTick', () => this.onTick())

    // pvp終了時に元の行動へ戻る
    bot.on('stoppedAttacking', () => {
      if (this.mode.name === 'attack') this.mode = { name: 'idle' }
      if (this.resumeMode) {
        const r = this.resumeMode
        this.resumeMode = null
        this.mode = r
        if (r.target) {
          const t = this.actions.findPlayer(r.target)
          if (t && (r.name === 'follow' || r.name === 'guard')) bot.pathfinder.setGoal(new goals.GoalFollow(t, r.name === 'guard' ? 3 : 2), true)
        }
      } else if (this.mode.name === 'guard' && this.mode.target) {
        const t = this.actions.findPlayer(this.mode.target)
        if (t) bot.pathfinder.setGoal(new goals.GoalFollow(t, 3), true)
      }
    })
  }

  disconnect(silent = false) {
    this.manualDisconnect = true
    clearTimeout(this.reconnectTimer)
    if (this.bot) {
      try { this.bot.quit() } catch (_) {}
    }
    if (!silent) this.log('system', '切断しました')
  }

  // ================= タスク管理 =================
  newTask(name) {
    this.taskToken++
    this.mode = { name }
    return this.taskToken
  }
  isActive(token) { return token === this.taskToken && !!this.bot }
  endTask(token) { if (token === this.taskToken) this.mode = { name: 'idle' } }

  cancelAll(resetMode = true) {
    this.taskToken++
    this.resumeMode = null
    const bot = this.bot
    if (!bot) return
    try { bot.pathfinder.setGoal(null) } catch (_) {}
    try { bot.pvp.stop() } catch (_) {}
    try { bot.collectBlock.cancelTask && bot.collectBlock.cancelTask().catch(() => {}) } catch (_) {}
    try { bot.stopDigging() } catch (_) {}
    bot.clearControlStates()
    if (resetMode) this.mode = { name: 'idle' }
  }

  // ================= 死んだとき → 途中から再開 =================
  onDeath() {
    const bot = this.bot
    const beh = this.getConfig().behavior
    const p = bot && bot.entity ? bot.entity.position.clone() : null
    let inLava = false
    try { const b = p && bot.blockAt(p); inLava = !!(b && /lava/.test(b.name)) } catch (_) {}
    this.deathInfo = {
      pos: p,
      time: Date.now(),
      dimension: bot && bot.game ? bot.game.dimension : null,
      items: bot ? bot.inventory.items().reduce((a, i) => a + i.count, 0) : 0,
      inLava,
      mode: { ...this.mode },
      build: this.buildProgress && this.buildProgress.origin && !this.goalRunner.active ? { ...this.buildProgress } : null
    }
    this.log('system', `やられてしまいました…${p ? ` (${Math.floor(p.x)}, ${Math.floor(p.y)}, ${Math.floor(p.z)})` : ''} リスポーンします`)
    if (beh.resumeAfterDeath !== false && this.goalRunner.active) this.goalRunner.pause('死んだのでリスポーン待ち')
    this.cancelAll()
  }

  async afterRespawn() {
    const d = this.deathInfo
    this.deathInfo = null
    const beh = this.getConfig().behavior
    if (beh.resumeAfterDeath === false) return
    this.recovering = true
    try {
      await sleep(1500) // リスポーン直後は少し待つ
      const bot = this.bot
      if (!bot || !bot.entity) return
      let note = '(死んでリスポーンした)'
      // 持ち物を落としたなら、拾いに戻る (keepInventory なら持ち物は残っている)
      const kept = bot.inventory.items().length > 0
      if (!kept && d.items > 0 && beh.retrieveItems !== false && d.pos) {
        const dist = bot.entity.position.distanceTo(d.pos)
        const why = d.inLava ? '溶岩で燃えてしまった'
          : d.dimension !== bot.game.dimension ? '別のディメンションで死んだ'
          : d.pos.y < (bot.game.minY ?? -64) ? '奈落に落ちた'
          : dist > 400 ? `遠すぎる (${Math.round(dist)}m)`
          : Date.now() - d.time > 4.5 * 60000 ? '時間がたって消えている' : ''
        if (why) {
          this.log('system', `落とした物は拾いに行きません: ${why}`)
          note = `(死んで持ち物をなくした: ${why})`
        } else {
          this.say('やられちゃった…落とした物を取りに戻るね', false)
          const got = await this.retrieveDrops(d)
          note = got ? `(死んだけど、落とした物を${got}個拾い直した)` : '(死んで持ち物をなくした。拾いに戻ったが見つからなかった)'
          this.log('system', got ? `落とした物を ${got}個 拾い直しました` : '落とした物は見つかりませんでした')
        }
      }
      if (!this.bot) return
      // やっていたことを続ける
      if (this.goalRunner.paused) {
        this.goalRunner.resume(note)
        this.say('続きをやるね', false)
      } else if (d.build) {
        this.log('system', `建築「${d.build.name}」の続きをします`)
        this.runActions([{ type: 'build', name: d.build.name, x: d.build.origin.x, y: d.build.origin.y, z: d.build.origin.z, mode: d.build.mode }], null, { announce: true }).catch(() => {})
      } else if (d.mode.name === 'guard' && d.mode.pos && !d.mode.target) {
        this.log('system', '守っていた場所に戻ります')
        try { await this.bot.pathfinder.goto(new goals.GoalNear(d.mode.pos.x, d.mode.pos.y, d.mode.pos.z, 1)) } catch (_) {}
        if (this.bot) this.runActions([{ type: 'guard' }], null, { announce: false }).catch(() => {})
      } else if (['follow', 'guard'].includes(d.mode.name) && d.mode.target) {
        this.log('system', `「${d.mode.name === 'follow' ? 'ついて行く' : '守る'}」を続けます`)
        this.runActions([{ type: d.mode.name, player: d.mode.target }], d.mode.target, { announce: false }).catch(() => {})
      }
    } catch (e) {
      this.log('error', `死んだあとの復帰でエラー: ${e.message}`)
      if (this.goalRunner.paused) this.goalRunner.resume('(死んでリスポーンした)')
    } finally {
      this.recovering = false
    }
  }

  // 死んだ場所に戻って、落ちているアイテムを拾う。拾えた数を返す
  async retrieveDrops(d) {
    const bot = this.bot
    const before = bot.inventory.items().reduce((a, i) => a + i.count, 0)
    const token = this.taskToken
    const goto = (goal, ms) => Promise.race([
      bot.pathfinder.goto(goal),
      new Promise((_, rej) => setTimeout(() => rej(new Error('時間切れ')), ms))
    ]).catch(e => { try { bot.pathfinder.setGoal(null) } catch (_) {} throw e })
    try {
      await goto(new goals.GoalNear(d.pos.x, d.pos.y, d.pos.z, 2), 120000)
    } catch (e) {
      this.log('system', `死んだ場所に戻れませんでした: ${e.message}`)
      return 0
    }
    const until = Date.now() + 40000
    while (Date.now() < until && this.bot && this.taskToken === token) {
      const drop = Object.values(bot.entities)
        .filter(e => e.name === 'item' && e.position.distanceTo(d.pos) < 12)
        .sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))[0]
      if (!drop) break
      try { await goto(new goals.GoalNear(drop.position.x, drop.position.y, drop.position.z, 0), 15000) } catch (_) { break }
      await sleep(300)
    }
    return Math.max(0, bot.inventory.items().reduce((a, i) => a + i.count, 0) - before)
  }

  // ================= 補助 =================
  isHostile(e) {
    if (!e || e === this.bot.entity) return false
    if (NEUTRAL_EXCLUDE.includes(e.name)) return false
    return e.type === 'hostile' || e.kind === 'Hostile mobs'
  }

  equipBestWeapon() {
    const bot = this.bot
    for (const name of WEAPON_ORDER) {
      const it = bot.inventory.items().find(i => i.name === name)
      if (it) { bot.equip(it, 'hand').catch(() => {}); return }
    }
  }

  async eat(force) {
    const bot = this.bot
    if (!bot || this.eating) return false
    if (!force && bot.food > 14) return false
    if (bot.food >= 20) return false
    const foods = this.mcData.foodsByName
    const candidates = bot.inventory.items()
      .filter(i => foods[i.name] && !BAD_FOODS.includes(i.name))
      .sort((a, b) => foods[b.name].foodPoints - foods[a.name].foodPoints)
    if (!candidates.length) return false
    this.eating = true
    try {
      const prev = bot.heldItem
      await bot.equip(candidates[0], 'hand')
      await bot.consume()
      if (prev && prev.name !== candidates[0].name) await bot.equip(prev, 'hand').catch(() => {})
      this.log('action', `${candidates[0].displayName}を食べました`)
      return true
    } catch (e) {
      return false
    } finally {
      this.eating = false
    }
  }

  // ================= 自動行動ループ =================
  startLoop() {
    this.stopLoop()
    this.loopTimer = setInterval(() => {
      this.autoBehavior()
      this.emitState()
    }, 500)
  }
  stopLoop() { clearInterval(this.loopTimer); this.loopTimer = null }

  autoBehavior() {
    const bot = this.bot
    if (!bot || !bot.entity) return
    const cfg = this.getConfig()

    if (this.botCfg.autonomous && !this.goalRunner.active && !this.aiBusy && !this.autoPicking && !this.teamBusy() &&
        (this.mode.name === 'idle') && !bot.pvp.target && cfg.ai.provider !== 'none' &&
        Date.now() - this.lastActivity > (Number(cfg.behavior.autoIdleSeconds) || 60) * 1000) {
      this.pickOwnGoal()
    }

    // 守るモード
    if (this.mode.name === 'guard') {
      let center = this.mode.pos
      if (this.mode.target) {
        const t = this.actions.findPlayer(this.mode.target)
        if (t) center = t.position
      }
      if (center && !bot.pvp.target) {
        const enemy = bot.nearestEntity(e => this.isHostile(e) && e.position.distanceTo(center) < 12)
        if (enemy) {
          this.equipBestWeapon()
          bot.pvp.attack(enemy)
        } else if (this.mode.pos && bot.entity.position.distanceTo(this.mode.pos) > 3 && !bot.pathfinder.isMoving()) {
          bot.pathfinder.setGoal(new goals.GoalNear(this.mode.pos.x, this.mode.pos.y, this.mode.pos.z, 2))
        }
      }
      return
    }

    // 自動で身を守る
    if (cfg.behavior.autoDefend && !bot.pvp.target && this.mode.name !== 'attack') {
      const enemy = bot.nearestEntity(e => this.isHostile(e) && e.position.distanceTo(bot.entity.position) < 5)
      if (enemy) {
        if (this.mode.name === 'follow') this.resumeMode = { ...this.mode }
        this.equipBestWeapon()
        bot.pvp.attack(enemy)
        this.log('action', `${enemy.displayName || enemy.name}が近づいてきたので戦います`)
      }
    }
  }

  onTick() {
    const bot = this.bot
    if (!bot || !bot.entity) return
    if (!this.getConfig().behavior.lookAtPlayers) return
    if (this.mode.name !== 'idle' || bot.pvp.target || bot.pathfinder.isMoving()) return
    if ((this._lookTick = (this._lookTick || 0) + 1) % 10 !== 0) return
    const p = bot.nearestEntity(e => e.type === 'player' && e.position.distanceTo(bot.entity.position) < 8)
    if (p) bot.lookAt(p.position.offset(0, p.height * 0.9, 0)).catch(() => {})
  }

  // ================= チャット =================
  say(text, log = true) {
    if (!this.bot || !text) return
    if (log) this.log('ai', text, this.bot.username)
    const clean = String(text).replace(/\s*\n+\s*/g, ' ').trim()
    // Minecraftのチャットは256文字まで
    for (let i = 0; i < clean.length; i += 200) {
      this.bot.chat(clean.slice(i, i + 200))
    }
  }

  isAllowed(username) {
    const owner = (this.getConfig().behavior.owner || '').trim()
    if (!owner) return true
    return owner.split(',').map(s => s.trim().toLowerCase()).includes(String(username).toLowerCase())
  }

  onChat(username, message, isWhisper) {
    const bot = this.bot
    if (!bot || username === bot.username) return
    const isBot = this.registry && this.registry.isManagedName(username)
    this.log(isWhisper ? 'whisper' : 'chat', message, username)
    if (isBot) return
    this.touch() // 仲間のボット同士で反応し合わないように
    const cfg = this.getConfig()
    const prefix = cfg.behavior.commandPrefix || '!'

    if (message.startsWith(prefix)) {
      let body = message.slice(prefix.length).trim()
      // 「!ボット名 コマンド」で特定のボットだけに命令できる
      const first = body.split(/\s+/)[0] || ''
      if (this.registry && this.registry.isManagedName(first)) {
        if (first.toLowerCase() !== bot.username.toLowerCase()) return
        body = body.slice(first.length).trim()
      }
      if (!this.isAllowed(username)) return this.say(`${username}の命令は聞けないよ`)
      return this.handleCommand(username, body)
    }

    const mode = cfg.ai.replyMode
    if (mode === 'off' || cfg.ai.provider === 'none') return
    const mentioned = message.toLowerCase().includes(bot.username.toLowerCase())
    const continuing = Date.now() - (this.lastTalk[username] || 0) < 45000
    let respond = false
    if (mode === 'all') respond = true
    else if (mode === 'whisper') respond = isWhisper
    else respond = isWhisper || mentioned || continuing
    if (!respond) return
    this.lastTalk[username] = Date.now()
    this.askAI(username, message)
  }

  // AIなしでも使えるコマンド
  async handleCommand(username, text) {
    const [cmd, ...args] = text.split(/\s+/)
    const a = { type: (cmd || '').toLowerCase() }
    switch (a.type) {
      case 'goal': {
        const text = args.join(' ').trim()
        if (!text || ['stop', 'cancel', '中止', 'やめて'].includes(text)) {
          return this.say(this.goalRunner.stop() ? 'ゴールを中止したよ' : '今はゴールがないよ', false)
        }
        try { await this.goalRunner.start(text, username) } catch (e) { this.say(e.message, false) }
        return
      }
      case 'build': {
        const mode = ['command', 'cmd', 'コマンド'].includes((args[args.length - 1] || '').toLowerCase()) ? args.pop() && 'command' : undefined
        a.name = args.join(' ')
        if (mode) a.mode = mode
        if (!a.name) return this.say(`設計図: ${blueprints.list().map(b => b.name).join(', ') || 'なし'}`, false)
        break
      }
      case 'team': case 'group': case 'チーム':
        return this.handleTeamCommand(username, args)
      case 'auto': {
        const on = !['off', 'stop', 'やめて', 'オフ'].includes((args[0] || 'on').toLowerCase())
        this.registry && this.registry.setAutonomous && this.registry.setAutonomous(this.id, on)
        return
      }
      case 'help':
        return this.say('コマンド: team チーム名 指示, build 設計図名, auto on/off, goal ゴール内容, follow, come, stop, goto x y z, collect ブロック 数, attack 対象, guard, give アイテム 数, drop アイテム 数, equip アイテム, eat, sleep, craft アイテム 数, jump, status, inv')
      case 'stop':
        this.goalRunner.stop()
        break
      case 'status': {
        const p = this.bot.entity.position
        return this.say(`体力${Math.round(this.bot.health)}/20 満腹度${this.bot.food}/20 座標(${p.x.toFixed(0)}, ${p.y.toFixed(0)}, ${p.z.toFixed(0)}) 行動:${this.mode.name}`)
      }
      case 'inv': {
        const items = this.bot.inventory.items().map(i => `${i.name}x${i.count}`).join(', ')
        return this.say(items ? `持ち物: ${items}` : '何も持ってないよ')
      }
      case 'follow': case 'come': case 'look': a.player = args[0] || username; break
      case 'goto': a.x = args[0]; a.y = args[1]; a.z = args[2]; if (args.length === 2) { a.y = undefined; a.z = args[1] } break
      case 'collect': a.block = args[0]; a.count = args[1]; break
      case 'attack': a.target = args[0] || 'hostile'; break
      case 'guard': a.player = args[0] === 'here' ? undefined : (args[0] || username); break
      case 'give': a.player = username; a.item = args[0]; a.count = args[1]; break
      case 'drop': a.item = args[0]; a.count = args[1]; break
      case 'equip': case 'craft': a.item = args[0]; a.count = args[1]; break
    }
    this.runActions([a], username)
  }

  // ================= 行動の実行 =================
  async runActions(list, requester, opts = {}) {
    const results = []
    this.touch()
    if (!list || !list.length || !this.bot) return results
    const announce = opts.announce !== undefined ? opts.announce : this.getConfig().behavior.announceResults
    // ゴール実行中に人から命令が来たら、ゴールの行動よりそちらを優先 (stop の場合はゴールも止める)
    if (!opts.fromGoal && list.some(a => a && a.type === 'stop')) this.goalRunner.stop()
    const id = ++this.runId
    if (list.some(a => a && a.type !== 'look' && a.type !== 'jump')) this.cancelAll(false)
    for (const action of list) {
      if (id !== this.runId || !this.bot) break
      if (!action || !action.type) continue
      if (action.type === 'set_goal') {
        try { await this.goalRunner.start(String(action.goal || ''), requester) } catch (e) { this.log('error', e.message) }
        continue
      }
      if (action.type === 'team_goal') {
        const g = this.myGroup()
        if (!g) { results.push({ type: 'team_goal', ok: false, result: 'チームに入っていない' }); continue }
        try { await this.team.start(g.id, String(action.goal || ''), requester) } catch (e) { this.log('error', e.message) }
        continue
      }
      this.log('action', `行動: ${action.type} ${JSON.stringify(Object.fromEntries(Object.entries(action).filter(([k]) => k !== 'type')))}`)
      try {
        const result = await this.actions.run(action, requester)
        results.push({ type: action.type, ok: true, result: result || '完了' })
        if (result) {
          if (!opts.fromGoal) this.pendingNotes.push(`${action.type}の結果: ${result}`)
          this.log('action', result)
          if (announce) this.say(result, false)
        }
      } catch (e) {
        if (id !== this.runId) break
        const cancelled = /goal ?changed|stopped|interrupt|cancel/i.test(e.message)
        const msg = cancelled ? '中断されました' : e.message
        results.push({ type: action.type, ok: false, result: msg })
        if (!cancelled) {
          this.log('error', `${action.type} に失敗: ${msg}`)
          if (!opts.fromGoal) this.pendingNotes.push(`${action.type}は失敗: ${msg}`)
          if (announce) this.say(`うまくいかなかった… (${msg})`, false)
        }
      }
    }
    return results
  }

  // ================= AI =================
  // AIに送る文章は「毎回同じ部分」と「毎回変わる部分」に分ける。
  // 毎回同じ部分 (性格・ルール・使える行動) を前に置くと、Groq などではキャッシュが効いて
  // その分のトークンが回数制限に数えられない。座標や持ち物は statusText() で最後のメッセージに付ける。
  buildSystemPrompt(opts = {}) {
    const cfg = this.getConfig()
    const personality = (this.botCfg.personality || '').trim() || cfg.ai.personality
    const mates = this.registry ? this.registry.otherNames(this.id) : []
    const group = this.myGroup()
    const actionList = ACTION_DOCS.map(d => {
      const args = d.args.replace(/^\{\s*/, '').replace(/\s*\}$/, '')
      return `- {"type":"${d.type}"${args ? ', ' + args : ''}} … ${d.desc}`
    }).join('\n') + (group && !opts.forGoal ? `\n- {"type":"team_goal","goal":"内容"} … チーム「${group.name}」のみんなで分担して取り組む (「みんなで」「手分けして」と頼まれたとき)` : '')
    const indep = {
      low: '基本は素直に引き受ける。反対するのは本当に危ないときだけ',
      normal: '納得できないときは理由を言って反対したり、代わりの案を出したりする。でも基本は協力的',
      high: 'かなり自分の考えを持っていて、納得しないと動かない。交換条件を出すこともある (それでも危険でないことは、強く頼まれたら最後は協力する)'
    }[cfg.ai.independence || 'normal']
    const chatRules = `
## 人間らしさ
- あなたには気分・好み・意見がある。何でも「はい」と従うロボットではない
- 頼みごとが ①危ない (体力が少ないのに戦う、夜に遠出) ②今やっていることの邪魔 ③無理・無駄・つまらない と思ったら、理由を言って反対・提案・交渉してよい
- 断ったり後回しにするときは actions を [] にして、say で気持ちと理由を伝える
- 相手が同じことを2回以上頼んできたら、文句を言いつつ引き受ける。いい案なら素直に喜んで乗る。反対ばかりしない
- 性格の強さ: ${indep}

## 出力形式 (必ずこのJSONだけを出力)
{"say": "チャットで言うこと", "actions": [ {"type": "行動名", ...引数} ]}
- 引き受けたら actions で実際に行動する
- 何段階も必要なことは {"type":"set_goal","goal":"内容"} を使う
- ゴールに取り組み中に別のことを頼まれたら、今のゴールを続けたいなら actions を [] にして断るか後回しにする。引き受けるなら新しい actions を入れる (今のゴールは自動で中断される)
- 最後のメッセージの先頭に [今の状況] が付いている。それを見て判断する
`
    let bps = 'なし'
    try { bps = blueprints.list().filter(b => !b.error).map(b => `「${b.name}」`).join(', ') || 'なし' } catch (_) {}
    return `${personality}

あなたの名前は「${this.botCfg.username}」。Minecraft Java版 ${cfg.server.version || '1.20.1'} のワールドに本物のプレイヤーとして参加しています。
返事は${cfg.ai.language}で、ゲーム内チャットに表示されるので1〜2文の短い文にしてください。
${opts.forGoal ? GOAL_RULES : chatRules}
## ルール
- ブロック名やアイテム名は英語のMinecraft ID (例: oak_log, cobblestone, iron_ore, bread) を使う
- プレイヤー名を省略すると、話しかけた人が対象になる
- 道具はランクが上なら下の代わりになる (例: diamond_pickaxe があれば石も鉄鉱石も掘れる)。持っている道具と同じかそれ以下のランクの道具は作らない。掘るときは一番良い道具が自動で使われる

## 使える行動 (actions には下の形のオブジェクトをそのまま入れる)
${actionList}

## 建てられる設計図
${bps}
${mates.length ? `\n## 仲間のAIボット\n${mates.join(', ')} (仲間とはチャットで会話しない)\n` : ''}`
  }

  // 毎回変わる部分 (今の状況)。最後のメッセージの先頭に付ける
  statusText(opts = {}) {
    const bot = this.bot
    const g = this.goalRunner.getState()
    const goalInfo = g && this.goalRunner.active && !opts.forGoal
      ? `\n- 取り組み中のゴール: 「${g.text}」 (段階 ${g.index + 1}/${g.steps.length}: ${g.steps[g.index] ? g.steps[g.index].text : ''})`
      : ''
    const p = bot.entity.position
    const counts = {}
    for (const i of bot.inventory.items()) counts[i.name] = (counts[i.name] || 0) + i.count
    const inv = Object.entries(counts).map(([n, c]) => `${n}x${c}`).join(', ') || 'なし'
    const players = Object.values(bot.players)
      .filter(pl => pl.username !== bot.username)
      .map(pl => pl.entity ? `${pl.username}(${pl.entity.position.distanceTo(p).toFixed(0)}m)` : `${pl.username}(遠く)`).join(', ') || 'なし'
    const mobs = Object.values(bot.entities)
      .filter(e => e !== bot.entity && e.type !== 'player' && e.position.distanceTo(p) < 20 && (e.type === 'hostile' || e.type === 'animal' || e.type === 'passive' || e.type === 'mob'))
      .slice(0, 8).map(e => `${e.name}(${e.position.distanceTo(p).toFixed(0)}m)`).join(', ') || 'なし'
    const t = bot.time.timeOfDay
    const timeStr = t < 12000 ? '昼' : t < 13800 ? '夕方' : t < 23000 ? '夜' : '明け方'
    const teamInfo = this.team ? this.team.teamContext(this.id) : ''
    return `[今の状況]
- 座標 (${p.x.toFixed(0)}, ${p.y.toFixed(0)}, ${p.z.toFixed(0)}) ${bot.game.dimension} / 体力 ${Math.round(bot.health)}/20 / 満腹度 ${bot.food}/20 / ${timeStr}${bot.isRaining ? '(雨)' : ''}
- 手に持っている物: ${bot.heldItem ? bot.heldItem.name : 'なし'}
- 持ち物: ${inv}
${this.toolSummary()}
- 近くのプレイヤー: ${players} / 近くの生き物: ${mobs}
- 今の行動: ${this.mode.name}${this.mode.target ? ' (' + this.mode.target + ')' : ''}${goalInfo}${opts.forGoal ? `\n- 近くの資源: ${this.nearbyResources()}` : ''}${teamInfo}`
  }

  // 持っている道具のいちばん良いランクをまとめる (AIが「もう持っているのに作る」のを防ぐ)
  toolSummary() {
    const items = this.bot.inventory.items()
    const ranks = ['wooden', 'stone', 'golden', 'iron', 'diamond', 'netherite']
    const label = { pickaxe: 'ツルハシ', axe: '斧', shovel: 'シャベル', sword: '剣', hoe: 'クワ' }
    const best = {}
    for (const it of items) {
      const m = it.name.match(/^(wooden|stone|golden|iron|diamond|netherite)_(pickaxe|axe|shovel|sword|hoe)$/)
      if (m && (!best[m[2]] || ranks.indexOf(m[1]) > ranks.indexOf(best[m[2]]))) best[m[2]] = m[1]
    }
    const tools = Object.entries(best).map(([k, v]) => `${label[k]}=${v}_${k}`).join(', ')
    const food = items.filter(i => this.mcData.foodsByName[i.name]).reduce((n, i) => n + i.count, 0)
    const armor = [5, 6, 7, 8].map(s => this.bot.inventory.slots[s]).filter(Boolean).map(i => i.name).join(', ')
    return `- 持っている道具: ${tools || 'なし'} / 食料: ${food}個${armor ? ` / 着ている防具: ${armor}` : ''}`
  }

  // 計画を立てるときのヒント: 近くにある主な資源までの距離
  nearbyResources() {
    const bot = this.bot
    const groups = [
      ['原木', b => b.name.endsWith('_log')], ['石', b => b.name === 'stone'],
      ['石炭鉱石', b => b.name.includes('coal_ore')], ['鉄鉱石', b => b.name.includes('iron_ore')],
      ['銅鉱石', b => b.name.includes('copper_ore')], ['ダイヤ鉱石', b => b.name.includes('diamond_ore')],
      ['砂', b => b.name === 'sand'], ['作業台', b => b.name === 'crafting_table'], ['かまど', b => b.name === 'furnace'],
      ['水', b => b.name === 'water']
    ]
    const out = []
    for (const [label, test] of groups) {
      const ids = Object.values(this.mcData.blocksByName).filter(test).map(b => b.id)
      try {
        const found = bot.findBlocks({ matching: ids, maxDistance: 48, count: 1 })
        if (found.length) out.push(`${label}(${found[0].distanceTo(bot.entity.position).toFixed(0)}m)`)
      } catch (_) {}
    }
    return out.join(', ') || '見当たらない (exploreで探す)'
  }

  askAI(username, message, fromGui = false) {
    if (!this.bot || !this.bot.entity) return
    this.aiQueue.push({ username, message, fromGui })
    if (this.aiQueue.length > 3) this.aiQueue.shift()
    this.processAI()
  }

  async processAI() {
    if (this.aiBusy) return
    if (!this.aiQueue.length) return
    // 考えている間に届いたメッセージは、まとめて1回で答える (AIの回数・トークンの節約)
    const jobs = this.aiQueue.splice(0)
    const job = jobs[jobs.length - 1]
    this.aiBusy = true
    this.emitState()
    const cfg = this.getConfig()
    try {
      const notes = this.pendingNotes.length ? `[前回の行動結果: ${this.pendingNotes.join(' / ')}]\n` : ''
      this.pendingNotes = []
      const content = notes + jobs.map(j => j.fromGui
        ? `[管理者(PCの画面)からの指示] ${j.message}`
        : `[${j.username}] ${j.message}`).join('\n')
      this.history.push({ role: 'user', content })
      const max = Math.max(2, Number(cfg.ai.maxHistory) || 20)
      while (this.history.length > max) this.history.shift()
      while (this.history.length && this.history[0].role !== 'user') this.history.shift()

      // 履歴には状況を残さない (毎回同じ前半をキャッシュさせるため)。最後のメッセージにだけ付ける
      const msgs = this.history.map((m, i) => i === this.history.length - 1 ? { role: m.role, content: `${this.statusText()}\n\n${m.content}` } : m)
      const raw = await ai.complete(cfg.ai, this.buildSystemPrompt(), msgs, { purpose: 'chat' })
      const reply = ai.parseReply(raw)
      this.history.push({ role: 'assistant', content: JSON.stringify(reply) })
      if (reply.say) {
        this.say(reply.say)
      }
      if (this.goalRunner.active && reply.actions.some(a => a && !['look', 'jump', 'set_goal'].includes(a.type))) {
        this.goalRunner.stop('頼まれたことを優先')
      }
      if (reply.actions.length) {
        const requester = job.fromGui ? (cfg.behavior.owner.split(',')[0].trim() || this.nearestPlayerName()) : job.username
        if (job.fromGui || this.isAllowed(job.username)) this.runActions(reply.actions, requester)
        else this.log('system', `${job.username}は命令できる人に入っていないので、行動はしません`)
      }
    } catch (e) {
      this.history.pop()
      this.log('error', e.message)
      if (!job.fromGui) this.say('ごめん、ちょっと考えがまとまらない…')
    } finally {
      this.aiBusy = false
      this.emitState()
      if (this.aiQueue.length) this.processAI()
    }
  }

  nearestPlayerName() {
    if (!this.bot) return null
    const p = this.bot.nearestEntity(e => e.type === 'player')
    return p ? p.username : null
  }

  clearMemory() {
    this.history = []
    this.pendingNotes = []
    this.log('system', 'AIの会話の記憶をリセットしました')
  }

  // ================= GUI用の状態 =================
  getState() {
    const cfg = this.getConfig()
    const base = {
      id: this.id,
      configName: this.botCfg.username,
      goal: this.goalRunner.getState(),
      autonomous: !!this.botCfg.autonomous,
      group: this.team ? this.team.badge(this.id) : null,
      build: this.buildProgress || null,
      status: this.status,
      aiBusy: this.aiBusy,
      provider: cfg.ai.provider,
      mode: this.mode.name,
      modeTarget: this.mode.target || null,
      historyLength: this.history.length
    }
    const bot = this.bot
    if (!bot || !bot.entity || this.status !== 'connected') return base
    const p = bot.entity.position
    const slot = s => {
      const it = bot.inventory.slots[s]
      return it ? { name: it.name, displayName: it.displayName, count: it.count } : null
    }
    const inventory = []
    for (let i = 9; i <= 44; i++) inventory.push(slot(i))
    const entities = Object.values(bot.entities)
      .filter(e => e !== bot.entity && e.position && e.position.distanceTo(p) < 32 && e.type !== 'object' && e.type !== 'orb' && e.type !== 'projectile')
      .map(e => ({
        id: e.id,
        name: e.type === 'player' ? e.username : (e.displayName || e.name),
        kind: e.type === 'player' ? 'player' : (this.isHostile(e) ? 'hostile' : 'other'),
        dx: +(e.position.x - p.x).toFixed(1),
        dz: +(e.position.z - p.z).toFixed(1),
        dist: +e.position.distanceTo(p).toFixed(1)
      }))
      .sort((a, b) => a.dist - b.dist)
      .slice(0, 40)
    return {
      ...base,
      username: bot.username,
      version: bot.version,
      health: bot.health,
      food: bot.food,
      xp: bot.experience ? bot.experience.level : 0,
      pos: { x: +p.x.toFixed(1), y: +p.y.toFixed(1), z: +p.z.toFixed(1) },
      yaw: bot.entity.yaw,
      dimension: bot.game.dimension,
      gameMode: bot.game.gameMode,
      timeOfDay: bot.time.timeOfDay,
      raining: bot.isRaining,
      ping: bot.player ? bot.player.ping : 0,
      held: bot.heldItem ? bot.heldItem.displayName : null,
      quickBarSlot: bot.quickBarSlot,
      armor: [5, 6, 7, 8].map(slot),
      offhand: slot(45),
      inventory,
      entities,
      players: Object.values(bot.players).filter(pl => pl.username !== bot.username).map(pl => ({ name: pl.username, near: !!pl.entity, ping: pl.ping }))
    }
  }

  emitState() {
    this.emit('state', this.getState())
  }
}

module.exports = { BotManager }
