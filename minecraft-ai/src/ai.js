// AI(大規模言語モデル)との通信
// 対応: LM Studio / Ollama / OpenAI / Google Gemini / Anthropic Claude / OpenAI互換(カスタム)

const PROVIDERS = {
  none: { label: 'AIなし(コマンドのみ)' },
  lmstudio: { label: 'LM Studio (ローカル・無料)', baseUrl: 'http://localhost:1234/v1', type: 'openai', needsKey: false, model: 'google/gemma-4-26b-a4b-qat' },
  ollama: { label: 'Ollama (ローカル・無料)', baseUrl: 'http://localhost:11434/v1', type: 'openai', needsKey: false, model: 'qwen2.5:7b' },
  openai: { label: 'OpenAI (ChatGPT)', baseUrl: 'https://api.openai.com/v1', type: 'openai', needsKey: true, model: 'gpt-6-luna' },
  gemini: { label: 'Google Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', type: 'openai', needsKey: true, model: 'gemini-3.5-flash' },
  anthropic: { label: 'Anthropic Claude', baseUrl: 'https://api.anthropic.com/v1', type: 'anthropic', needsKey: true, model: 'claude-sonnet-5-5' },
  mistral: { label: 'Mistral (無料枠・月10億トークン)', baseUrl: 'https://api.mistral.ai/v1', type: 'openai', needsKey: true, model: 'mistral-large-latest', minInterval: 1100 },
  groq: { label: 'Groq (無料枠・超高速)', baseUrl: 'https://api.groq.com/openai/v1', type: 'openai', needsKey: true, model: 'openai/gpt-oss-120b', reasoning: true },
  nvidia: { label: 'NVIDIA NIM (無料枠・40回/分)', baseUrl: 'https://integrate.api.nvidia.com/v1', type: 'openai', needsKey: true, model: 'meta/llama-3.3-70b-instruct' },
  openrouter: { label: 'OpenRouter (:free モデル)', baseUrl: 'https://openrouter.ai/api/v1', type: 'openai', needsKey: true, model: '' },
  pollinations: { label: 'Pollinations (キーなしでもOK)', baseUrl: 'https://gen.pollinations.ai/v1', type: 'openai', needsKey: false, model: 'openai' },
  custom: { label: 'OpenAI互換 (カスタム)', baseUrl: 'http://localhost:8000/v1', type: 'openai', needsKey: false }
}

function resolve(ai) {
  const p = PROVIDERS[ai.provider] || PROVIDERS.none
  return {
    type: p.type,
    baseUrl: (ai.baseUrl || p.baseUrl || '').replace(/\/+$/, ''),
    model: ai.model || p.model || '',
    apiKey: ai.apiKey || ''
  }
}

// 1秒あたりの回数制限があるAI向け: 全ボットのリクエストを順番に、間隔をあけて送る
const turnQueues = {}
function waitTurn(provider) {
  const gap = (PROVIDERS[provider] || {}).minInterval || 0
  if (!gap) return Promise.resolve()
  const prev = turnQueues[provider] || Promise.resolve()
  turnQueues[provider] = prev.then(() => new Promise(r => setTimeout(r, gap)))
  return prev
}

// ---------- 使用量・残り回数の記録 ----------
// AIごと (サービス+モデル+キー) に分けて数える。アプリを再起動しても今日の分は残す (usage.json)
// Groq の返事のヘッダーには「1日の回数」と「1分のトークン」しか入っていない。
// いちばん先に尽きやすい「1日のトークン」は教えてくれないので、このアプリで使った分を数えて目安を出す。
const fs = require('fs')
const path = require('path')
const USAGE_FILE = path.join(__dirname, '..', 'usage.json')
// 分かっている無料枠 (1日のトークン・1日の回数)。設定で上書きできる
const KNOWN_LIMITS = {
  'groq:openai/gpt-oss-120b': { tpd: 200000, rpd: 1000 },
  'groq:openai/gpt-oss-20b': { tpd: 200000, rpd: 1000 },
  'groq:qwen/qwen3.8-27b': { tpd: 200000, rpd: 1000 }
}
function todayKey() { const d = new Date(); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}` }
let usage = { today: todayKey(), entries: {}, active: null }
try {
  const saved = JSON.parse(fs.readFileSync(USAGE_FILE, 'utf8'))
  if (saved && saved.entries) usage = saved
} catch (_) {}
const listeners = new Set()
let saveTimer = null
function changed() {
  if (!saveTimer) saveTimer = setTimeout(() => { saveTimer = null; try { fs.writeFileSync(USAGE_FILE, JSON.stringify(usage)) } catch (_) {} }, 1500)
  listeners.forEach(fn => { try { fn(getUsage()) } catch (_) {} })
}
function rollDay() {
  if (usage.today === todayKey()) return
  usage.today = todayKey()
  for (const e of Object.values(usage.entries)) { e.requestsToday = 0; e.tokensToday = 0; e.cachedToday = 0; e.limitHits = 0 }
}
// 「1m30.5s」「850ms」「7.66s」→ ミリ秒
function parseDur(v) {
  if (!v) return null
  let ms = 0, ok = false
  const re = /([\d.]+)\s*(ms|h|m|s)/g
  let m
  while ((m = re.exec(String(v)))) { ok = true; ms += Number(m[1]) * { ms: 1, s: 1000, m: 60000, h: 3600000 }[m[2]] }
  if (!ok && !isNaN(Number(v))) return Number(v) * 1000
  return ok ? ms : null
}
function keyOf(ai) {
  const r = resolve(ai)
  const k = String(ai.apiKey || '').slice(-4)
  return `${ai.provider}:${r.model}${k ? '#' + k : ''}`
}
function entryFor(ai) {
  rollDay()
  const key = keyOf(ai)
  const r = resolve(ai)
  let e = usage.entries[key]
  if (!e) e = usage.entries[key] = { key, provider: ai.provider, model: r.model, requestsToday: 0, tokensToday: 0, cachedToday: 0, limitHits: 0, limits: null, blockedUntil: 0, blockReason: '' }
  e.label = ai.label || ''
  const known = KNOWN_LIMITS[`${ai.provider}:${r.model}`] || {}
  e.tpd = Number(ai.dailyTokens) || known.tpd || null
  e.rpd = known.rpd || null
  return e
}
function recordUsage(ai, res, data) {
  const e = entryFor(ai)
  e.requestsToday++
  e.lastUsed = Date.now()
  usage.active = e.key
  const u = data && data.usage
  if (u) {
    const input = u.prompt_tokens || u.input_tokens || 0
    const cached = (u.prompt_tokens_details && u.prompt_tokens_details.cached_tokens) || u.cache_read_input_tokens || 0
    const output = u.completion_tokens || u.output_tokens || 0
    // キャッシュされた分は回数制限に数えないサービスが多い (Groq など) ので分けて数える
    e.tokensToday += Math.max(0, input - cached) + output
    e.cachedToday += cached
  }
  const h = name => res.headers.get(name)
  const num = v => (v === null || v === undefined || v === '' ? null : Number(v))
  const now = Date.now()
  const L = {
    reqLimit: num(h('x-ratelimit-limit-requests')), reqRemaining: num(h('x-ratelimit-remaining-requests')),
    reqResetAt: parseDur(h('x-ratelimit-reset-requests')) !== null ? now + parseDur(h('x-ratelimit-reset-requests')) : null,
    tokLimit: num(h('x-ratelimit-limit-tokens')), tokRemaining: num(h('x-ratelimit-remaining-tokens')),
    tokResetAt: parseDur(h('x-ratelimit-reset-tokens')) !== null ? now + parseDur(h('x-ratelimit-reset-tokens')) : null,
    monthTokLimit: num(h('x-ratelimit-limit-tokens-month')), monthTokRemaining: num(h('x-ratelimit-remaining-tokens-month')),
    at: now
  }
  if ([L.reqLimit, L.tokLimit, L.monthTokLimit].some(v => v !== null)) {
    const prev = e.limits
    // 返事は順番どおりに届くとは限らない。1日の残り回数は減る一方なので、回復前なら小さいほうを信じる
    if (prev && prev.reqRemaining !== null && L.reqRemaining !== null && (!prev.reqResetAt || prev.reqResetAt > now) && prev.reqRemaining < L.reqRemaining && now - prev.at < 60000) {
      L.reqRemaining = prev.reqRemaining
    }
    e.limits = L
  }
  if (e.blockedUntil && e.blockedUntil < now) { e.blockedUntil = 0; e.blockReason = '' }
  changed()
}
function recordLimit(ai, ms, reason) {
  const e = entryFor(ai)
  e.limitHits = (e.limitHits || 0) + 1
  e.blockedUntil = Date.now() + ms
  e.blockReason = reason
  changed()
}
function isBlocked(ai) {
  const e = usage.entries[keyOf(ai)]
  return !!(e && e.blockedUntil && e.blockedUntil > Date.now())
}
function getUsage() {
  rollDay()
  return { ...JSON.parse(JSON.stringify(usage)), now: Date.now() }
}
function onUsage(fn) { listeners.add(fn) }

async function fetchWithTimeout(url, opts, ms = 90000) {
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), ms)
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal })
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('AIの応答がタイムアウトしました')
    if (e.cause && e.cause.code === 'ECONNREFUSED') throw new Error(`AIサーバーに接続できません (${url})。起動しているか確認してください`)
    throw e
  } finally {
    clearTimeout(t)
  }
}

// 使う順番: (話すだけなら軽いモデル) → メイン → 予備1 → 予備2 …
function candidates(ai, purpose) {
  const list = []
  const base = { ...ai }
  delete base.fallbacks
  if (purpose === 'chat' && ai.lightModel && ai.provider !== 'none') list.push({ ...base, model: ai.lightModel, label: '会話用の軽いモデル' })
  list.push({ ...base, label: 'メイン' })
  ;(Array.isArray(ai.fallbacks) ? ai.fallbacks : []).forEach((f, i) => {
    if (!f || f.enabled === false || !f.provider || f.provider === 'none') return
    list.push({ ...base, baseUrl: '', apiKey: '', model: '', dailyTokens: 0, ...f, label: `予備${i + 1}` })
  })
  return list
}

/**
 * @param {object} ai config.ai
 * @param {string} system システムプロンプト
 * @param {{role:'user'|'assistant', content:string}[]} messages
 * @param {{purpose?: 'chat'|'plan'}} opts
 * 回数制限・残高切れ・つながらないときは、設定してある予備のAIに自動で切り替える
 */
async function complete(ai, system, messages, opts = {}) {
  if (!ai.provider || ai.provider === 'none') throw new Error('AIが設定されていません')
  const list = candidates(ai, opts.purpose)
  const usable = list.filter(c => !isBlocked(c))
  // 全部制限中なら、いちばん早く回復するものを待たずに試す (サービス側で回復していることもある)
  const order = usable.length ? usable : list.slice().sort((a, b) => (usage.entries[keyOf(a)] || {}).blockedUntil - (usage.entries[keyOf(b)] || {}).blockedUntil).slice(0, 1)
  let lastErr = null
  for (let i = 0; i < order.length; i++) {
    const c = order[i]
    try {
      const text = await completeOne(c, system, messages, { canSwitch: i < order.length - 1 })
      if (i > 0 || c.label !== 'メイン') c._switched = true
      return text
    } catch (e) {
      lastErr = e
      if (!e.switchable) throw e // 送った内容がおかしい (400) などは、別のAIでも同じなので切り替えない
      if (i < order.length - 1) console.log(`[AI] ${c.label} (${c.provider} ${resolve(c).model}) が使えないので次へ: ${e.message}`)
    }
  }
  throw lastErr || new Error('使えるAIがありません')
}

function switchable(err, ms, reason, ai) {
  err.switchable = true
  if (ms && ai) recordLimit(ai, ms, reason)
  return err
}

async function completeOne(ai, system, messages, { canSwitch }) {
  const r = resolve(ai)
  const temperature = Number(ai.temperature ?? 0.7)
  if (r.type === 'anthropic') {
    if (!r.apiKey) throw switchable(new Error('APIキーが未設定です'), 0)
    let res
    try {
      res = await fetchWithTimeout(`${r.baseUrl}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': r.apiKey, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: r.model, max_tokens: 800, temperature, system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }], messages })
      })
    } catch (e) { throw switchable(e, 60000, 'つながらない', ai) }
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      const err = new Error(`AIエラー(${res.status}): ${data.error?.message || JSON.stringify(data)}`)
      if (res.status === 429 || res.status === 529 || res.status >= 500) throw switchable(err, limitWait(res, data, 60000), res.status === 429 ? '回数制限' : 'サーバーエラー', ai)
      if (res.status === 401 || res.status === 403) throw switchable(err, 3600000, 'キーが使えない', ai)
      throw err
    }
    recordUsage(ai, res, data)
    return (data.content || []).filter(c => c.type === 'text').map(c => c.text).join('')
  }

  // OpenAI互換
  const headers = { 'content-type': 'application/json' }
  if (r.apiKey) headers.authorization = `Bearer ${r.apiKey}`
  const body = { messages: [{ role: 'system', content: system }, ...messages], stream: false }
  if (ai.provider === 'openai') {
    // 最近のOpenAIモデル(GPT-5/6系)は推論モデル: max_completion_tokens を使い、temperatureは送らない
    body.max_completion_tokens = 2000
    body.reasoning_effort = ai.reasoningEffort || 'low' // ゲーム内の返事は速さ優先
  } else if (ai.provider === 'gemini' || PROVIDERS[ai.provider]?.reasoning) {
    // 考えてから答えるモデル: 考える量を少なめにして速く返す (考えた分もトークンに数えられる)
    body.temperature = temperature
    body.max_tokens = 1500
    body.reasoning_effort = ai.reasoningEffort || 'low'
  } else {
    body.temperature = temperature
    // 考えてから答えるローカルモデル(Gemma 4 / Qwen3など)でも返事が途切れないよう余裕を持たせる
    body.max_tokens = ['lmstudio', 'ollama'].includes(ai.provider) ? 2000 : 800
  }
  if (r.model) body.model = r.model

  let res, data
  for (let attempt = 0; attempt < 6; attempt++) {
    await waitTurn(ai.provider)
    const timeoutMs = ['lmstudio', 'ollama', 'custom'].includes(ai.provider) ? 240000 : 90000
    try {
      res = await fetchWithTimeout(`${r.baseUrl}/chat/completions`, { method: 'POST', headers, body: JSON.stringify(body) }, timeoutMs)
    } catch (e) {
      throw switchable(e, canSwitch ? 60000 : 0, 'つながらない', ai)
    }
    data = await res.json().catch(() => ({}))
    if (res.status === 429) {
      const wait = limitWait(res, data, 0)
      const daily = isDailyLimit(data)
      // 1日の上限、または長く待つ必要がある → 予備があればすぐ切り替える
      if (daily || wait > 20000 || (canSwitch && attempt >= 1)) {
        const err = new Error(daily ? '今日の無料枠を使い切りました (429)' : '回数制限に達しました (429)')
        throw switchable(err, daily ? Math.max(wait, 600000) : Math.max(wait, 15000), daily ? '今日の上限' : '回数制限', ai)
      }
      if (attempt < 5) {
        recordLimit(ai, wait || 1500 * (attempt + 1), '1分の上限 (待っています)')
        await new Promise(r => setTimeout(r, Math.min(wait || 1500 * (attempt + 1), 15000)))
        continue
      }
    }
    if (res.ok || res.status !== 400) break
    // モデルが対応していないパラメータがあれば外してやり直す
    const msg = String(data.error?.message || '')
    const param = data.error?.param || (msg.match(/'([a-z_]+)'/) || [])[1]
    if (param && param in body && !['messages', 'model'].includes(param)) {
      if (param === 'max_tokens') body.max_completion_tokens = body.max_tokens
      delete body[param]
      continue
    }
    break
  }
  if (!res.ok) {
    const msg = data.error?.message || data.error || JSON.stringify(data)
    if (res.status === 401 || res.status === 403) throw switchable(new Error(`APIキーが使えません (${res.status})。設定画面でAPIキーを確認してください`), 3600000, 'キーが使えない', ai)
    if (res.status === 429) {
      if (ai.provider === 'openai') throw switchable(new Error('使用量の上限か、残高が足りません (429)。OpenAIの「Billing」でクレジットを確認してください'), 3600000, '残高・上限', ai)
      throw switchable(new Error('無料枠の回数制限に達しました (429)。少し待つか、予備のAIを設定してください'), 60000, '回数制限', ai)
    }
    if (res.status === 402) throw switchable(new Error('残高が足りません (402)'), 3600000, '残高切れ', ai)
    if (res.status >= 500) throw switchable(new Error(`AIのサーバーエラー(${res.status})`), 60000, 'サーバーエラー', ai)
    if (res.status === 404) throw switchable(new Error(`モデルが見つかりません (404): ${msg}`), 3600000, 'モデルがない', ai)
    throw new Error(`AIエラー(${res.status}): ${msg}`)
  }
  recordUsage(ai, res, data)
  let text = data.choices?.[0]?.message?.content || ''
  // 思考タグ(<think>...</think>)を出すモデル対策
  text = text.replace(/<think>[\s\S]*?<\/think>/g, '').trim()
  return text
}

// 429 のとき、どれくらい待てばいいか (ミリ秒)
function limitWait(res, data, fallback) {
  const ra = Number(res.headers.get('retry-after'))
  if (ra) return ra * 1000
  const m = String(data?.error?.message || '').match(/try again in ([\dhms.]+)/i)
  if (m) { const d = parseDur(m[1]); if (d) return d }
  return fallback
}
function isDailyLimit(data) {
  const msg = String(data?.error?.message || '')
  return /per day|\bTPD\b|\bRPD\b|daily|quota/i.test(msg)
}

async function listModels(ai) {
  const r = resolve(ai)
  if (!r.baseUrl) return []
  const headers = {}
  if (r.type === 'anthropic') {
    headers['x-api-key'] = r.apiKey
    headers['anthropic-version'] = '2023-06-01'
  } else if (r.apiKey) {
    headers.authorization = `Bearer ${r.apiKey}`
  }
  const res = await fetchWithTimeout(`${r.baseUrl}/models`, { headers }, 15000)
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error?.message || `モデル一覧を取得できません (${res.status})`)
  return (data.data || data.models || []).map(m => (m.id || m.name || '').replace(/^models\//, '')).filter(Boolean)
}

/** AIの返答からJSONを取り出す(壊れていても会話として扱う) */
function parseReply(text) {
  const cleaned = text.replace(/```(?:json)?/gi, '').trim()
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start !== -1 && end > start) {
    try {
      const obj = JSON.parse(cleaned.slice(start, end + 1))
      return {
        say: typeof obj.say === 'string' ? obj.say : (obj.reply || ''),
        actions: Array.isArray(obj.actions) ? obj.actions : (obj.action ? [obj.action] : [])
      }
    } catch (_) { /* fallthrough */ }
  }
  return { say: cleaned, actions: [] }
}

// 設定画面の「接続テスト」: 切り替えずに、そのAIだけを試す
function testOne(ai) { return completeOne(ai, '短く日本語で返事してください。', [{ role: 'user', content: 'こんにちは！聞こえる？' }], { canSwitch: false }) }

module.exports = { PROVIDERS, complete, testOne, listModels, parseReply, getUsage, onUsage, candidates, keyOf }
