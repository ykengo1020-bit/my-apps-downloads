// 設定ファイル (config.json) の読み書き
const fs = require('fs')
const path = require('path')

const CONFIG_PATH = path.join(__dirname, '..', 'config.json')

const DEFAULTS = {
  server: {
    host: 'localhost',
    port: 25565,
    auth: 'offline', // offline | microsoft
    version: '1.20.1',
    autoReconnect: true
  },
  ai: {
    provider: 'lmstudio', // none | lmstudio | ollama | openai | gemini | anthropic | custom
    baseUrl: '',
    apiKey: '',
    model: '',
    temperature: 0.7,
    maxHistory: 20,
    personality:
      'あなたはMinecraftの世界にいるフレンドリーで頼れる仲間です。明るく、短めのタメ口で話します。プレイヤーを手伝うのが大好きです。',
    replyMode: 'mention',
    independence: 'normal', // low(素直) | normal | high(頑固) // mention(名前を呼ばれたら) | all(全チャット) | whisper(ささやきのみ) | off
    language: '日本語',
    // 話すだけのときに使う軽いモデル (同じサービス・同じキー)。Groq はモデルごとに上限が別なので節約になる
    lightModel: '',
    // 予備のAI: メインが回数制限・残高切れ・エラーのとき、上から順に自動で切り替える
    // [{ id, provider, model, apiKey, baseUrl, dailyTokens, enabled }]
    fallbacks: []
  },
  // ボットは何人でも追加できる (personality が空なら AI設定の性格を使う)
  bots: [{ id: 'bot1', username: 'AI_Bot', personality: '' }],
  // グループ: [{ id, name, color, members: [ボットのid] }]
  groups: [],
  behavior: {
    commandPrefix: '!',
    autoEat: true,
    autoDefend: true,
    lookAtPlayers: true,
    announceResults: true,
    owner: '',
    craftByCommand: true,
    // 死んだら: 落とした物を拾いに戻って、やっていたこと (ゴール・建築・ついて行く) を途中から続ける
    resumeAfterDeath: true,
    retrieveItems: true,
    skinViaServer: true, // サーバーにFabricTailorがあれば /skin でスキンを変える
    skinModel: 'classic', // classic(スティーブ型) | slim(アレックス型・腕が細い)
    buildMode: 'survival', // survival(材料を置いていく) | command(コマンドで一瞬で建てる) // クラフトがサーバーに無視されたらコマンドで代用する
    autoIdleSeconds: 60 // 自立モード: この秒数ひまだったら自分でやることを決める
  },
  gui: {
    port: 3000,
    openBrowser: true,
    skinFolders: [] // CustomSkinLoaderを入れたMinecraftのフォルダ (自動で見つからないときに追加)
  }
}

function deepMerge(base, extra) {
  const out = Array.isArray(base) ? [...base] : { ...base }
  for (const [k, v] of Object.entries(extra || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object') {
      out[k] = deepMerge(base[k], v)
    } else {
      out[k] = v
    }
  }
  return out
}

function loadConfig() {
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'))
      const cfg = deepMerge(DEFAULTS, raw)
      // 古い設定 (ボット1人だけ) からの移行
      if (!Array.isArray(raw.bots) || !raw.bots.length) {
        cfg.bots = [{ id: 'bot1', username: (raw.server && raw.server.username) || 'AI_Bot', personality: '' }]
      }
      delete cfg.server.username
      cfg.groups = (Array.isArray(raw.groups) ? raw.groups : []).filter(g => g && g.id && g.name).map(g => ({ id: String(g.id), name: String(g.name), color: g.color || '#1bd96a', members: Array.isArray(g.members) ? g.members.map(String) : [], collapsed: !!g.collapsed }))
      cfg.bots = cfg.bots.filter(b => b && b.username).map((b, i) => ({ id: b.id || 'bot' + (i + 1), username: String(b.username), personality: b.personality || '', autonomous: !!b.autonomous }))
      return cfg
    }
  } catch (e) {
    console.error('[config] config.json の読み込みに失敗しました。初期設定を使います:', e.message)
  }
  const cfg = deepMerge(DEFAULTS, {})
  saveConfig(cfg)
  return cfg
}

function saveConfig(cfg) {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2), 'utf8')
}

module.exports = { loadConfig, saveConfig, deepMerge, DEFAULTS }
