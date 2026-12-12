// グループ機能: 2〜4人のボットがチームになって、役割を分けて協力する
//
// しくみ
// 1. グループに指示を出すと、AIが全員の持ち物・道具・場所を見て「役割」と「各自のゴール」を決める
// 2. 各ボットは自分のゴールを GoalRunner で進める。そのとき仲間の役割・進み具合・持ち物・チームメモが見える
// 3. 全員のゴールが終わったら、AIが結果を見て「達成」か「次の分担」を決める (最大 MAX_ROUNDS 回)
const ai = require('./ai')

const MAX_MEMBERS = 4
const MAX_ROUNDS = 6
const BOARD_MAX = 60
const COLORS = ['#1bd96a', '#4f9cff', '#c78aff', '#ffa347', '#ff496e', '#ffc94a', '#2ed3c6', '#ff7ad9']

class GroupCoordinator {
  constructor({ getConfig, saveConfig, bots, emit }) {
    this.getConfig = getConfig
    this.saveConfig = saveConfig
    this.bots = bots // Map id -> BotManager
    this.emitFn = emit
    this.rt = new Map() // groupId -> { task, board, token }
    this.emitTimer = null
  }

  // ---------- 保存されているグループ ----------
  get groups() {
    const cfg = this.getConfig()
    if (!Array.isArray(cfg.groups)) cfg.groups = []
    return cfg.groups
  }
  find(id) { return this.groups.find(g => g.id === id) }
  findByName(name) {
    const n = String(name || '').toLowerCase()
    return this.groups.find(g => g.name.toLowerCase() === n)
  }
  groupOf(botId) { return this.groups.find(g => g.members.includes(botId)) }
  runtime(id) {
    if (!this.rt.has(id)) this.rt.set(id, { task: null, board: [], token: 0 })
    return this.rt.get(id)
  }
  members(g) { return g.members.map(id => this.bots.get(id)).filter(Boolean) }
  online(g) { return this.members(g).filter(m => m.bot && m.bot.entity && m.status === 'connected') }
  leader(g) { return this.online(g)[0] || null }

  save() {
    this.saveConfig(this.getConfig())
    this.emit()
  }

  // GUIへ送る (まとめて間引く)
  emit() {
    if (this.emitTimer) return
    this.emitTimer = setTimeout(() => { this.emitTimer = null; this.emitFn(this.list()) }, 120)
  }

  list() {
    return this.groups.map(g => {
      const r = this.runtime(g.id)
      return { id: g.id, name: g.name, color: g.color, members: g.members, collapsed: !!g.collapsed, task: r.task ? publicTask(r.task) : null, board: r.board.slice(-40) }
    })
  }

  create({ name, color, members = [] } = {}) {
    const n = this.groups.length + 1
    const g = {
      id: 'grp' + Date.now().toString(36),
      name: cleanName(name) || this.uniqueName(`チーム${n}`),
      color: COLORS.includes(color) || /^#[0-9a-f]{6}$/i.test(color || '') ? color : COLORS[(n - 1) % COLORS.length],
      members: []
    }
    this.groups.push(g)
    for (const id of members) this.addMember(g.id, id, false)
    this.save()
    return g
  }

  uniqueName(base) {
    let name = base, i = 2
    while (this.findByName(name)) name = `${base}-${i++}`
    return name
  }

  update(id, patch = {}) {
    const g = this.find(id)
    if (!g) throw new Error('グループが見つかりません')
    if (patch.name !== undefined) {
      const name = cleanName(patch.name)
      if (!name) throw new Error('名前を入れてください')
      const other = this.findByName(name)
      if (other && other.id !== id) throw new Error('同じ名前のグループがあります')
      g.name = name
    }
    if (patch.color && /^#[0-9a-f]{6}$/i.test(patch.color)) g.color = patch.color
    if (patch.collapsed !== undefined) g.collapsed = !!patch.collapsed
    this.save()
    return g
  }

  remove(id) {
    const g = this.find(id)
    if (!g) return
    this.stop(id, 'グループを解散しました')
    this.getConfig().groups = this.groups.filter(x => x.id !== id)
    this.rt.delete(id)
    this.save()
    this.members(g).forEach(m => m.emitState())
  }

  // ボットをグループに入れる (ほかのグループからは抜ける)。groupId が null なら抜けるだけ
  addMember(groupId, botId, save = true) {
    if (!this.bots.has(botId)) throw new Error('ボットが見つかりません')
    const target = groupId ? this.find(groupId) : null
    if (groupId && !target) throw new Error('グループが見つかりません')
    if (target && target.members.includes(botId)) return target
    if (target && target.members.length >= MAX_MEMBERS) throw new Error(`1つのグループは${MAX_MEMBERS}人までです`)
    const prev = this.groupOf(botId)
    if (prev) {
      prev.members = prev.members.filter(x => x !== botId)
      const r = this.runtime(prev.id)
      if (r.task && r.task.roles[botId] && isActiveTask(r.task)) {
        const m = this.bots.get(botId)
        delete r.task.roles[botId]
        if (m && m.goalRunner.active && m.goalRunner.goal.group === prev.id) m.goalRunner.stop('グループから抜けた')
      }
    }
    if (target) target.members.push(botId)
    if (save) this.save()
    const m = this.bots.get(botId)
    if (m) m.emitState()
    return target
  }

  // ボットが削除されたときの後片付け
  prune() {
    let changed = false
    for (const g of this.groups) {
      const before = g.members.length
      g.members = g.members.filter(id => this.bots.has(id))
      if (g.members.length !== before) changed = true
    }
    if (changed) this.save()
  }

  // ---------- チームメモ (情報共有) ----------
  post(groupId, from, text, kind = 'note') {
    const r = this.runtime(groupId)
    const t = String(text || '').trim().slice(0, 200)
    if (!t) return
    const last = r.board[r.board.length - 1]
    if (last && last.from === from && last.text === t) return
    r.board.push({ time: Date.now(), from, text: t, kind })
    if (r.board.length > BOARD_MAX) r.board.splice(0, r.board.length - BOARD_MAX)
    this.emit()
  }

  // ボットのAIに渡すチームの情報
  teamContext(botId) {
    const g = this.groupOf(botId)
    if (!g) return ''
    const r = this.runtime(g.id)
    const me = this.bots.get(botId)
    const myPos = me && me.bot && me.bot.entity ? me.bot.entity.position : null
    const task = r.task && isActiveTask(r.task) ? r.task : null
    const mates = this.members(g).filter(m => m.id !== botId).map(m => {
      const role = task && task.roles[m.id]
      const gs = m.goalRunner.getState()
      const step = gs && m.goalRunner.active && gs.steps[gs.index] ? gs.steps[gs.index].text : ''
      if (!m.bot || !m.bot.entity) return `  - ${m.botCfg.username}: オフライン`
      const dist = myPos ? `${m.bot.entity.position.distanceTo(myPos).toFixed(0)}m先` : ''
      return `  - ${m.name}${role ? ` [役割: ${role.role}] ゴール「${role.goal}」` : ''}${step ? ` / 今: ${step}` : ''} / ${dist} / 持ち物: ${invSummary(m)}`
    })
    const mine = task && task.roles[botId]
    const notes = r.board.slice(-8).map(b => `  - ${b.from}: ${b.text}`)
    return `
## チーム「${g.name}」
${task ? `- チームの目標: 「${task.text}」\n- 方針: ${task.plan || '(なし)'}\n` : ''}${mine ? `- あなたの役割: ${mine.role} / あなたのゴール: 「${mine.goal}」\n` : ''}- 仲間:
${mates.join('\n') || '  - (なし)'}
${notes.length ? `- チームメモ (仲間が共有した情報):\n${notes.join('\n')}\n` : ''}- チームのルール: 自分の役割に集中し、仲間と同じ物を取り合わない。仲間の持ち物はチームの物。足りない物は仲間が持っていないか先に見る
- 仲間に物を渡すときは {"type":"give","player":"仲間の名前","item":"...","count":数} を使う`
  }

  // ---------- チームで仕事をする ----------
  async start(groupId, text, requester) {
    const g = this.find(groupId)
    if (!g) throw new Error('グループが見つかりません')
    text = String(text || '').trim()
    if (!text) throw new Error('指示を入れてください')
    const cfg = this.getConfig()
    if (!cfg.ai.provider || cfg.ai.provider === 'none') throw new Error('グループ機能にはAIが必要です')
    const online = this.online(g)
    if (!online.length) throw new Error('このグループで接続中のボットがいません')
    const r = this.runtime(g.id)
    if (r.task && isActiveTask(r.task)) this.stop(g.id, '新しい指示に切り替え')
    const token = ++r.token
    r.task = { text, requester, status: 'planning', round: 1, plan: '', roles: {}, reason: '', startedAt: Date.now(), history: [] }
    this.post(g.id, 'あなた', `指示: ${text}`, 'order')
    this.emit()
    this.assign(g, token, true).catch(e => {
      if (token !== r.token) return
      this.finish(g.id, 'failed', e.message)
    })
  }

  async assign(g, token, first) {
    const r = this.runtime(g.id)
    const task = r.task
    const cfg = this.getConfig()
    const online = this.online(g)
    if (!online.length) return this.finish(g.id, 'failed', '接続中のボットがいなくなりました')
    const info = online.map(m => {
      const p = m.bot.entity.position
      let near = ''
      try { near = m.nearbyResources() } catch (_) {}
      let tools = ''
      try { tools = m.toolSummary().split('\n')[0].replace(/^- /, '') } catch (_) {}
      return `### ${m.name}
- 座標 (${p.x.toFixed(0)}, ${p.y.toFixed(0)}, ${p.z.toFixed(0)}) / 体力 ${Math.round(m.bot.health)}/20 / 満腹度 ${m.bot.food}/20
- 持ち物: ${invSummary(m, 40)}
- ${tools}
- 近くの資源: ${near}
- 性格: ${(m.botCfg.personality || '').slice(0, 60) || 'ふつう'}`
    }).join('\n')
    const past = task.history.length ? `\n## これまでの分担と結果\n${task.history.slice(-12).join('\n')}\n` : ''
    const notes = r.board.slice(-10).map(b => `- ${b.from}: ${b.text}`).join('\n')
    const prompt = `あなたはMinecraft (Java版 ${cfg.server.version || '1.20.1'}) で${online.length}人のAIボットのチーム「${g.name}」をまとめるリーダー役です。
チームの目標: 「${task.text}」
${past}
## メンバー (接続中)
${info}
${notes ? `\n## チームメモ\n${notes}\n` : ''}
${first ? `目標を達成するための分担を決めてください。` : `前の分担が全員終わりました。目標が達成できたか判断し、まだなら次の分担を決めてください。`}
- 1人ずつ「役割」と「その人のゴール」を決める。ゴールは終わりがはっきりした1文 (例: 「原木を24個集める」「石のツルハシを作って丸石を32個集める」)
- 同じ物を取り合わないよう、別々の物を集める・作るように分ける (例: 1人は木、1人は石、1人は食料)
- 各自の持ち物・道具を見て、得意な人に割り振る。持っている物は集めない
- 物を1人に集める必要があるときは「〇〇に原木を全部渡す」のようなゴールにする (渡す側は give を使う)
- 1回の分担は、全員がだいたい同じくらいで終わる量にする。大きな目標は何回かに分ける
- やることがない人のゴールは "" にしてよい
- 目標がもう達成できていれば done を true にする
次のJSONだけを出力:
{"done": false, "plan": "全体の方針を1文で", "roles": [{"bot": "ボット名", "role": "役割名(短く)", "goal": "その人のゴール"}], "say": "代表がチャットで言う一言(短く)"}`
    const system = `あなたはMinecraftのチームを指揮するリーダーです。返事は${cfg.ai.language || '日本語'}で、JSONだけを出力します。
マイクラの基本: 原木→板材→作業台→棒→木のツルハシ→丸石→石の道具。石や鉱石を掘るにはツルハシが要る。鉄鉱石は石のツルハシ以上。鉄はかまどで焼く。`
    const raw = await ai.complete(cfg.ai, system, [{ role: 'user', content: prompt }])
    if (token !== r.token) return
    const res = parseJson(raw)
    if (res.done && !first) return this.finish(g.id, 'done', '', res.say)
    if (res.done && first) {
      return this.finish(g.id, 'done', '', res.say || 'もう達成できているみたい')
    }
    task.plan = String(res.plan || '').slice(0, 200)
    task.status = 'running'
    task.roles = {}
    const byName = n => online.find(m => m.name.toLowerCase() === String(n || '').toLowerCase())
    for (const ro of Array.isArray(res.roles) ? res.roles : []) {
      const m = byName(ro.bot)
      if (!m || task.roles[m.id]) continue
      const goal = String(ro.goal || '').trim()
      task.roles[m.id] = { name: m.name, role: String(ro.role || 'サポート').slice(0, 20), goal, status: goal ? 'working' : 'idle', reason: '' }
    }
    // AIが誰かを書き忘れたら待機にする
    for (const m of online) if (!task.roles[m.id]) task.roles[m.id] = { name: m.name, role: '待機', goal: '', status: 'idle', reason: '' }
    if (!Object.values(task.roles).some(x => x.status === 'working')) return this.finish(g.id, 'failed', 'AIが分担を決められませんでした')

    const leader = this.leader(g)
    if (res.say && leader) leader.say(String(res.say))
    this.post(g.id, 'リーダーAI', `${first ? '分担' : `${task.round}回目の分担`}: ${Object.values(task.roles).map(x => `${x.name}=${x.role}`).join(' / ')}${task.plan ? ` (${task.plan})` : ''}`, 'plan')
    for (const m of online) {
      const ro = task.roles[m.id]
      m.log('system', `チーム「${g.name}」の役割: ${ro.role}${ro.goal ? ` / ゴール: ${ro.goal}` : ' (待機)'}`)
    }
    this.emit()
    // ゴールを順番に開始 (AIへの問い合わせが一度に集中しないよう少しずらす)
    let delay = 0
    for (const m of online) {
      const ro = task.roles[m.id]
      if (!ro.goal) continue
      setTimeout(async () => {
        if (token !== r.token || ro.status !== 'working') return
        try {
          await m.goalRunner.start(ro.goal, task.requester, { group: g.id })
          m.emitState()
        } catch (e) {
          ro.status = 'failed'; ro.reason = e.message
          this.onMemberFinished(m.id, { group: g.id, text: ro.goal, reason: e.message }, 'failed')
        }
      }, delay)
      delay += 1500
    }
  }

  // メンバーのゴールが終わった (GoalRunner から呼ばれる)
  onMemberFinished(botId, goal, status) {
    const g = this.find(goal.group)
    if (!g) return
    const r = this.runtime(g.id)
    const task = r.task
    if (!task || task.status !== 'running') return
    const ro = task.roles[botId]
    if (!ro || ro.status !== 'working') return
    ro.status = status === 'done' ? 'done' : status === 'failed' ? 'failed' : 'stopped'
    ro.reason = goal.reason || ''
    const label = { done: '完了', failed: '失敗', stopped: '中断' }[ro.status]
    this.post(g.id, ro.name, `「${ro.goal}」${label}${ro.reason && ro.status !== 'done' ? ` (${ro.reason})` : ''}`, ro.status === 'done' ? 'done' : 'warn')
    task.history.push(`- ${task.round}回目 ${ro.name}(${ro.role}): 「${ro.goal}」→ ${label}${ro.reason && ro.status !== 'done' ? ` (${ro.reason})` : ''}`)
    this.emit()
    if (Object.values(task.roles).some(x => x.status === 'working')) return
    // 全員終わった → 次の分担 or 達成
    if (task.round >= MAX_ROUNDS) return this.finish(g.id, 'failed', `${MAX_ROUNDS}回分担しても終わりませんでした`)
    task.round++
    task.status = 'planning'
    this.emit()
    const token = r.token
    setTimeout(() => {
      if (token !== r.token) return
      this.assign(g, token, false).catch(e => {
        if (token !== r.token) return
        this.finish(g.id, 'failed', e.message)
      })
    }, 1500)
  }

  finish(groupId, status, reason = '', say = '') {
    const g = this.find(groupId)
    const r = this.runtime(groupId)
    if (!r.task) return
    r.token++
    r.task.status = status
    r.task.reason = reason
    for (const m of this.members(g || { members: [] })) {
      if (m.goalRunner.active && m.goalRunner.goal.group === groupId) m.goalRunner.stop(status === 'done' ? 'チームの目標を達成' : reason || '終了')
    }
    const leader = g && this.leader(g)
    if (status === 'done') {
      this.post(groupId, 'リーダーAI', `目標「${r.task.text}」達成！`, 'done')
      if (leader) leader.say(say || `チームで「${r.task.text}」できた！`, false)
    } else if (status === 'failed') {
      this.post(groupId, 'リーダーAI', `目標をあきらめました: ${reason}`, 'warn')
      if (leader) leader.say(`チームの目標は無理だった… (${reason})`, false)
    }
    this.emit()
    if (g) this.members(g).forEach(m => m.emitState())
  }

  stop(groupId, reason = '中止しました') {
    const r = this.runtime(groupId)
    if (!r.task || !isActiveTask(r.task)) return false
    r.token++
    r.task.status = 'stopped'
    r.task.reason = reason
    const g = this.find(groupId)
    if (g) {
      for (const m of this.members(g)) {
        if (m.goalRunner.active && m.goalRunner.goal.group === groupId) m.goalRunner.stop(reason)
        m.emitState()
      }
      this.post(groupId, 'あなた', `中止: ${reason}`, 'warn')
    }
    this.emit()
    return true
  }

  clearTask(groupId) {
    const r = this.runtime(groupId)
    if (r.task && isActiveTask(r.task)) this.stop(groupId)
    r.task = null
    this.emit()
  }

  isBusy(botId) {
    const g = this.groupOf(botId)
    if (!g) return false
    const t = this.runtime(g.id).task
    return !!(t && isActiveTask(t))
  }

  // ボットのGUI表示用
  badge(botId) {
    const g = this.groupOf(botId)
    if (!g) return null
    const t = this.runtime(g.id).task
    const ro = t && isActiveTask(t) ? t.roles[botId] : null
    return { id: g.id, name: g.name, color: g.color, role: ro ? ro.role : null }
  }
}

function isActiveTask(t) { return t && ['planning', 'running'].includes(t.status) }
function publicTask(t) {
  return { text: t.text, status: t.status, round: t.round, maxRounds: MAX_ROUNDS, plan: t.plan, reason: t.reason, startedAt: t.startedAt, roles: t.roles }
}
function cleanName(s) { return String(s || '').replace(/[\r\n\t]/g, ' ').trim().slice(0, 24) }
function invSummary(m, max = 15) {
  if (!m.bot) return '-'
  const counts = {}
  for (const i of m.bot.inventory.items()) counts[i.name] = (counts[i.name] || 0) + i.count
  const list = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, max).map(([n, c]) => `${n}x${c}`)
  return list.join(', ') || 'なし'
}
function parseJson(raw) {
  const cleaned = String(raw).replace(/```(?:json)?/gi, '').trim()
  const s = cleaned.indexOf('{'), e = cleaned.lastIndexOf('}')
  if (s === -1 || e <= s) throw new Error('AIの返事をJSONとして読めませんでした')
  return JSON.parse(cleaned.slice(s, e + 1))
}

module.exports = { GroupCoordinator, MAX_MEMBERS, COLORS }
