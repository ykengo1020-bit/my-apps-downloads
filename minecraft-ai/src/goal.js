// ゴール機能: 最初にゴールを伝えると、AIが計画を立てて段階的にクリアしていく
const ai = require('./ai')

const MAX_ITERATIONS = 80

// ゴールの進め方 (毎回同じなのでシステムプロンプトに入れてキャッシュさせる)
const GOAL_RULES = `
## ゴールの進め方
あなたはゴールを段階に分けて、1つずつクリアしていく。頼まれる仕事は2種類:

### A. 計画を立てる (「計画を立てて」と言われたら)
- まず [今の状況] の持ち物を見る。持っている道具・素材は集めたり作ったりしない。上のランクの道具を持っていれば下のランクは作らない
- 1段階は「使える行動」1〜3回でできる大きさにする (例: 「原木を4個集める」「作業台を作る」)。3〜12段階くらい
- 木はどの種類でもよい (集めるときは "log" と書けば全種類の原木を探す)
- マイクラの基本: 原木→板材→作業台→棒→木のツルハシ→丸石→石の道具。石や鉱石を掘るにはツルハシが要る (鉄鉱石は石のツルハシ以上)。stoneを掘るとcobblestoneになる。鉄はかまどで焼く
- 作業台を作ると板材を使い切ることがある。棒や道具の前に板材が足りるか考える
- 各段階に、できれば次の2つを付ける (AIに聞かずに自動で進められるので速い):
  - "check": 持ち物で達成を確かめられるなら {"item":"アイテムID","count":必要な合計数}。"log" "planks" のように書くと全種類の合計 (確かめられない段階は付けない)
  - "actions": その段階でまずやる行動 (使える行動の形)
出力: {"steps": [{"text":"原木を8個集める","check":{"item":"log","count":8},"actions":[{"type":"collect","block":"log","count":8}]}, {"text":"作業台を作る","check":{"item":"crafting_table","count":1},"actions":[{"type":"craft","item":"crafting_table","count":1}]}], "say": "チャットで言う一言"}

### B. 今の段階を進める (「今の段階」と言われたら)
- 今の段階がもう達成できていれば step_done を true に (持ち物で足りているなら行動せずに true でよい)。ゴール全体が達成できていれば goal_done を true に
- 必要な物をすでに持っていないか、まず持ち物を見る。持っている物は作らず、そのまま使う
- 同じ失敗をくり返していたり、計画が無理そうなら replan を true に
- 行動は1〜3個。結果を見てから次を決めるので、先のことまで詰め込まない
- チームで動いているときは、仲間と同じ物を取り合わない。仲間の役に立つ情報 (見つけた資源の場所・作った物・足りない物) があれば team_note に短く書く
出力: {"step_done": false, "goal_done": false, "actions": [ ...今の段階(step_doneなら次の段階)を進める行動 ], "replan": false, "say": "短い一言(任意)", "team_note": "(チームのときだけ・任意)"}
`

// 持ち物の数 ("log" "planks" のように書くと、その種類全部の合計)
const FAMILIES = ['log', 'planks', 'wool', 'wood', 'stem', 'leaves', 'carpet', 'bed', 'sapling', 'slab', 'stairs', 'boat', 'terracotta', 'concrete', 'glass']
function countItem(bot, item) {
  const name = String(item || '').replace(/^minecraft:/, '').trim()
  if (!name) return 0
  const family = FAMILIES.includes(name)
  let n = 0
  for (const i of bot.inventory.items()) {
    if (i.name === name || (family && (i.name.endsWith('_' + name) || i.name.endsWith(name)))) n += i.count
  }
  return n
}
function checkOk(bot, check) {
  if (!check || !check.item) return false
  const need = Math.max(1, Number(check.count) || 1)
  return countItem(bot, check.item) >= need
}
const MAX_IDLE = 4 // 何もしない判断が続いたら計画を立て直す回数

class GoalRunner {
  constructor(manager) {
    this.m = manager
    this.goal = null // { text, requester, steps:[{text, done}], index, status, iter, notes:[], startedAt }
    this.token = 0
  }

  get active() {
    return !!this.goal && ['planning', 'running'].includes(this.goal.status)
  }

  getState() {
    if (!this.goal) return null
    const g = this.goal
    return {
      text: g.text,
      auto: !!g.auto,
      group: g.group || null,
      status: g.status, // planning | running | done | failed | stopped
      steps: g.steps.map((s, i) => ({ text: s.text, done: s.done, current: i === g.index && this.active })),
      index: g.index,
      iter: g.iter,
      maxIter: MAX_ITERATIONS,
      lastNote: g.notes[g.notes.length - 1] || '',
      reason: g.reason || '',
      paused: this.paused ? this.paused.reason : null
    }
  }

  stop(reason = '中止しました') {
    if (!this.active) return false
    this.paused = null
    this.token++
    this.goal.status = 'stopped'
    this.goal.reason = reason
    this.m.cancelAll()
    this.m.log('system', `ゴール「${this.goal.text}」を中止しました`)
    this.notifyTeam(this.goal, 'stopped')
    this.m.emitState()
    return true
  }

  // 死んだときなど: ゴールを止めずに一時停止する (失敗として数えない)
  pause(reason) {
    if (!this.active) return false
    this.paused = { reason, at: Date.now() }
    const step = this.goal.steps[this.goal.index]
    if (step) step.tried = false // 計画どおりの行動を、もう一度最初から
    this.m.log('system', `ゴール「${this.goal.text}」を一時停止: ${reason}`)
    this.m.emitState()
    return true
  }

  // 再開: なくした物があれば、その段階からやり直す
  resume(note) {
    if (!this.paused) return
    this.paused = null
    const g = this.goal
    if (!g || !this.active) return
    const bot = this.m.bot
    const redo = []
    if (bot) {
      for (const s of g.steps) {
        if (s.done && s.check && !checkOk(bot, s.check)) { s.done = false; s.tried = false; redo.push(s.text) }
      }
    }
    g.index = g.steps.findIndex(s => !s.done)
    if (g.index === -1) g.index = g.steps.length
    g.idle = 0
    g.lastResults = null
    if (note) g.notes.push(note)
    if (redo.length) g.notes.push(`(死んで物をなくしたので、やり直す段階: ${redo.join(' / ')})`)
    this.m.log('system', redo.length
      ? `ゴールを再開します。なくした物があるので「${redo[0]}」${redo.length > 1 ? `ほか${redo.length - 1}段階` : ''}からやり直します`
      : `ゴールを再開します (段階 ${Math.min(g.index + 1, g.steps.length)}/${g.steps.length} から)`)
    this.m.emitState()
  }

  clear() {
    if (this.active) this.stop()
    this.goal = null
    this.m.emitState()
  }

  async start(text, requester, opts = {}) {
    if (!this.m.bot || !this.m.bot.entity) throw new Error('ボットが接続されていません')
    const cfg = this.m.getConfig()
    if (!cfg.ai.provider || cfg.ai.provider === 'none') throw new Error('ゴール機能にはAIが必要です。設定でAIを選んでください')
    const norm = t => String(t).replace(/\s+/g, '').toLowerCase()
    if (this.active && norm(this.goal.text) === norm(text)) return // 同じゴールはやり直さない
    if (this.active) this.stop('新しいゴールに切り替え')
    const token = ++this.token
    this.paused = null
    this.goal = { text, requester, auto: !!opts.auto, group: opts.group || null, steps: [], index: 0, status: 'planning', iter: 0, notes: [], startedAt: Date.now(), idle: 0 }
    this.m.log('system', `ゴール設定: ${text}`)
    this.m.emitState()
    this.run(token).catch(e => {
      if (token !== this.token) return
      this.finish('failed', e.message)
    })
  }

  // チームのゴールなら、終わったことをグループに知らせる (次の分担はその後で始まるので少し遅らせる)
  notifyTeam(goal, status) {
    const team = this.m.registry && this.m.registry.team
    if (!goal.group || !team) return
    setTimeout(() => team.onMemberFinished(this.m.id, goal, status), 0)
  }

  teamPost(text, kind) {
    const team = this.m.registry && this.m.registry.team
    if (this.goal && this.goal.group && team) team.post(this.goal.group, this.m.name, text, kind)
  }

  finish(status, reason) {
    if (!this.goal) return
    this.goal.status = status
    this.goal.reason = reason || ''
    this.m.onGoalFinished && this.m.onGoalFinished(this.goal, status)
    this.notifyTeam(this.goal, status)
    if (this.goal.group) { // チームのゴールは、チーム全体の結果をリーダーが言うので一言だけ
      if (status === 'done') this.goal.steps.forEach(s => { s.done = true })
      this.m.log(status === 'done' ? 'system' : 'error', `チームでのゴール${status === 'done' ? '達成' : '失敗'}: ${this.goal.text}${reason ? ' (' + reason + ')' : ''}`)
      this.m.emitState()
      return
    }
    if (status === 'done') {
      this.goal.steps.forEach(s => { s.done = true })
      this.m.log('system', `ゴール達成: ${this.goal.text}`)
      this.m.say(`ゴール「${this.goal.text}」達成！`, false)
    } else if (status === 'failed') {
      this.m.log('error', `ゴール失敗: ${reason}`)
      this.m.say(`ゴールは無理だった… (${reason})`, false)
    }
    this.m.emitState()
  }

  stepDone(step, how = '') {
    const g = this.goal
    step.done = true
    g.idle = 0
    this.m.log('system', `段階クリア: ${step.text} ${how}`.trim())
    this.teamPost(`段階クリア: ${step.text}`, 'progress')
    g.index = g.steps.findIndex(s => !s.done)
    this.m.emitState()
  }

  // ---------- AIへの問い合わせ ----------
  // 前半 (システムプロンプト) は毎回同じにしてキャッシュさせ、今の状況は最後のメッセージに付ける
  async ask(prompt, purpose = 'plan') {
    const cfg = this.m.getConfig()
    const system = this.m.buildSystemPrompt({ forGoal: true })
    const raw = await ai.complete(cfg.ai, system, [{ role: 'user', content: `${this.m.statusText({ forGoal: true })}\n\n${prompt}` }], { purpose })
    const cleaned = raw.replace(/```(?:json)?/gi, '').trim()
    const s = cleaned.indexOf('{'), e = cleaned.lastIndexOf('}')
    if (s === -1 || e <= s) throw new Error('AIの返事をJSONとして読めませんでした')
    return JSON.parse(cleaned.slice(s, e + 1))
  }

  async makePlan(token, extra = '') {
    const g = this.goal
    const done = g.steps.filter(s => s.done).map(s => s.text)
    const prompt = `計画を立てて。
ゴール: 「${g.text}」
${done.length ? `すでに終わった段階: ${done.join(' / ')}\n` : ''}${extra ? `補足: ${extra}\n` : ''}`
    const res = await this.ask(prompt)
    if (token !== this.token) return // 中止・切り替え済みなら何もしない
    const steps = (Array.isArray(res.steps) ? res.steps : []).map(normStep).filter(Boolean).slice(0, 15)
    if (!steps.length) throw new Error('計画を立てられませんでした')
    g.steps = [...g.steps.filter(s => s.done), ...steps]
    g.index = g.steps.findIndex(s => !s.done)
    this.m.log('system', `計画: ${steps.map((t, i) => `${i + 1}.${t.text}`).join(' → ')}`)
    if (res.say) this.m.say(res.say)
  }

  async run(token) {
    const g = this.goal
    await this.makePlan(token)
    if (token !== this.token) return
    g.status = 'running'
    this.m.emitState()

    while (token === this.token && this.m.bot) {
      if (this.paused) { await sleep(500); continue } // 死んで復帰中など
      if (g.index >= g.steps.length) return this.finish('done')
      if (++g.iter > MAX_ITERATIONS) return this.finish('failed', '試行回数の上限に達しました')
      this.m.emitState()

      const step = g.steps[g.index]
      // ---- AIに聞かずに進められるところは自分で進める ----
      if (this.m.bot && checkOk(this.m.bot, step.check)) {
        this.stepDone(step, '(持ち物で確認)')
        if (g.index === -1) return this.finish('done')
        continue
      }
      if (step.actions && step.actions.length && !step.tried) {
        step.tried = true
        const acts = step.actions.filter(a => a && a.type && !['stop', 'set_goal', 'follow', 'guard'].includes(a.type)).slice(0, 3)
        if (acts.length) {
          this.m.log('system', `段階「${step.text}」: 計画どおりの行動をします (AIに聞かずに)`)
          const results = await this.m.runActions(acts, g.requester, { announce: false, fromGoal: true })
          if (token !== this.token) return
          if (this.paused) continue // 途中で死んだ: この結果は数えない
          g.lastResults = results
          for (const r of results) g.notes.push(`${r.type}${r.ok ? '' : '(失敗)'}: ${r.result}`)
          if ((this.m.craftFailures || 0) >= 3) return this.finish('failed', 'クラフトが続けて失敗しました。サーバーがボットのクラフトに対応していない可能性があります')
          if (this.m.bot && checkOk(this.m.bot, step.check)) {
            this.stepDone(step, '(持ち物で確認)')
            if (g.index === -1) return this.finish('done')
            continue
          }
          // 確かめる方法がない段階で、行動が全部うまくいったら完了とみなす
          if (!step.check && results.length && results.every(r => r.ok)) {
            this.stepDone(step, '(行動が成功)')
            if (g.index === -1) return this.finish('done')
            continue
          }
          await sleep(300)
          continue // うまくいかなければ、次はAIに相談する
        }
      }
      const prompt = `今の段階を進めて。
ゴール: 「${g.text}」
計画:
${g.steps.map((s, i) => `${s.done ? '[済]' : i === g.index ? '[今]' : '[ ]'} ${i + 1}. ${s.text}`).join('\n')}

今の段階: ${g.index + 1}. ${step.text}
最近の行動結果:
${g.notes.slice(-6).map(n => '- ' + n).join('\n') || '- (まだなし)'}

JSONだけを出力。`

      let res
      try {
        res = await this.ask(prompt)
      } catch (e) {
        if (token !== this.token) return
        if (this.paused) continue
        g.notes.push(`(AIエラー: ${e.message})`)
        g.idle++
        if (g.idle > MAX_IDLE) return this.finish('failed', e.message)
        await sleep(2000)
        continue
      }
      if (token !== this.token) return
      if (this.paused) continue // 考えている間に死んだ: この答えは使わない

      if (res.say && g.saidForStep !== g.index) {
        g.saidForStep = g.index // 同じ段階では1回だけ喋る
        this.m.say(String(res.say))
      }
      // 直前の行動が失敗しているのに「できた」と言うのは信じない
      const lastFailed = g.lastResults && g.lastResults.length && g.lastResults.every(r => !r.ok)
      if ((res.step_done || res.goal_done) && lastFailed) {
        g.notes.push('(確認: 直前の行動は失敗している。持ち物を見て本当に達成したか確かめること)')
        res.step_done = false
        res.goal_done = false
      }
      if (res.team_note) this.teamPost(String(res.team_note), 'note')
      if ((this.m.craftFailures || 0) >= 3) return this.finish('failed', 'クラフトが続けて失敗しました。サーバーがボットのクラフトに対応していない可能性があります')
      if (res.goal_done) return this.finish('done')
      if (res.step_done) {
        this.stepDone(step)
        if (g.index === -1) return this.finish('done')
      }
      if (res.replan) {
        this.m.log('system', '計画を立て直します')
        await this.makePlan(token, `うまくいかなかったこと: ${g.notes.slice(-3).join(' / ')}`)
        if (token !== this.token) return
        continue
      }

      const actions = (Array.isArray(res.actions) ? res.actions : [])
        .filter(a => a && a.type && !['stop', 'set_goal', 'follow', 'guard'].includes(a.type))
        .slice(0, 3)
      if (!actions.length) {
        if (!res.step_done && ++g.idle >= MAX_IDLE) {
          g.idle = 0
          this.m.log('system', '行き詰まったので計画を立て直します')
          await this.makePlan(token, '前の計画では行動が決められなかった')
          if (token !== this.token) return
        }
        continue
      }

      const results = await this.m.runActions(actions, g.requester, { announce: false, fromGoal: true })
      if (token !== this.token) return
      if (this.paused) continue // 途中で死んだ: この結果は数えない
      g.lastResults = results
      for (const r of results) g.notes.push(`${r.type}${r.ok ? '' : '(失敗)'}: ${r.result}`)
      if (g.notes.length > 30) g.notes.splice(0, g.notes.length - 30)
      g.idle = results.every(r => !r.ok) ? g.idle + 1 : 0
      if (g.idle > MAX_IDLE + 2) return this.finish('failed', '同じ失敗が続きました')
      await sleep(500)
    }
  }
}

const sleep = ms => new Promise(r => setTimeout(r, ms))

function normStep(t) {
  if (typeof t === 'string') return t.trim() ? { text: t.trim(), done: false } : null
  if (!t || typeof t !== 'object' || !String(t.text || '').trim()) return null
  const step = { text: String(t.text).trim(), done: false }
  if (t.check && t.check.item) step.check = { item: String(t.check.item), count: Math.max(1, Number(t.check.count) || 1) }
  if (Array.isArray(t.actions)) step.actions = t.actions.slice(0, 3)
  return step
}

module.exports = { GoalRunner, GOAL_RULES, countItem }
