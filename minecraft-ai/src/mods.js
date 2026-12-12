// MODの管理: インスタンスのサーバーフォルダにある mods を、Modrinth を使って
// 探す・入れる・オン/オフ・更新・削除する (ランチャーアプリと同じしくみ)
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { Zip } = require('./assets')

const API = process.env.MODRINTH_API || 'https://api.modrinth.com/v2'
// Modrinth は「何のアプリか分かる User-Agent」を付けるよう求めている
const UA = 'MinecraftAI-ControlPanel/1.0 (personal desktop app)'
const DOWNLOAD_HOSTS = ['cdn.modrinth.com', ...(process.env.MODRINTH_DL_HOSTS || '').split(',').filter(Boolean)]

function modsDir(inst) {
  // サーバーのフォルダが決まっていなければ、アプリの中のインスタンス用フォルダを使う
  const base = (inst && (inst.serverFolder || inst.dataFolder)) || ''
  if (!base) throw new Error('MODを入れるフォルダが決まっていません')
  if (inst.serverFolder && !fs.existsSync(inst.serverFolder)) throw new Error(`サーバーのフォルダが見つかりません: ${inst.serverFolder}`)
  const dir = path.join(base, 'mods')
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
  return dir
}
function loaderOf(inst) {
  const l = inst.loader || 'vanilla'
  if (l === 'vanilla') throw new Error('バニラのインスタンスにはMODを入れられません。「設定」でMODローダーを選んでください')
  return l
}
const versionOf = inst => (inst.server && inst.server.version) || '1.20.1'

async function api(p, opts = {}) {
  const res = await fetch(API + p, { ...opts, headers: { 'user-agent': UA, ...(opts.body ? { 'content-type': 'application/json' } : {}), ...(opts.headers || {}) } })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`Modrinthに接続できませんでした (${res.status})`)
  return res.json()
}
const q = v => encodeURIComponent(JSON.stringify(v))

// ---------- 入っているMOD ----------
const hashCache = new Map() // file -> { mtime, size, sha1, meta }

function sha1Of(file) { return crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex') }

// jar の中の説明ファイルを読む (Fabric / Quilt / Forge / NeoForge)
function readMeta(file) {
  let zip
  try { zip = new Zip(file) } catch (_) { return {} }
  try {
    const json = n => { const b = zip.read(n); if (!b) return null; try { return JSON.parse(b.toString('utf8').replace(/[\u0000-\u0019]+/g, ' ')) } catch (_) { return null } }
    const icon = p => {
      if (!p) return null
      const b = zip.read(String(p).replace(/^\//, ''))
      return b && b.length < 200000 ? `data:image/png;base64,${b.toString('base64')}` : null
    }
    const f = json('fabric.mod.json')
    if (f) {
      const ic = typeof f.icon === 'string' ? f.icon : f.icon && Object.values(f.icon).pop()
      return { loader: 'fabric', id: f.id, name: f.name || f.id, version: f.version, description: f.description, authors: (f.authors || []).map(a => a.name || a).slice(0, 3), icon: icon(ic), environment: f.environment }
    }
    const qm = json('quilt.mod.json')
    if (qm && qm.quilt_loader) {
      const l = qm.quilt_loader, md = l.metadata || {}
      return { loader: 'quilt', id: l.id, name: md.name || l.id, version: l.version, description: md.description, icon: icon(typeof md.icon === 'string' ? md.icon : null) }
    }
    for (const [n, loader] of [['META-INF/neoforge.mods.toml', 'neoforge'], ['META-INF/mods.toml', 'forge']]) {
      const b = zip.read(n)
      if (!b) continue
      const t = b.toString('utf8')
      const get = k => { const m = t.match(new RegExp(`^\\s*${k}\\s*=\\s*(?:"""([\\s\\S]*?)"""|"([^"]*)"|'([^']*)')`, 'm')); return m ? (m[1] || m[2] || m[3] || '').trim() : null }
      let version = get('version')
      if (!version || version.includes('${')) {
        const mf = zip.read('META-INF/MANIFEST.MF')
        const m = mf && mf.toString('utf8').match(/Implementation-Version:\s*(\S+)/)
        version = m ? m[1] : version
      }
      return { loader, id: get('modId'), name: get('displayName') || get('modId'), version, description: get('description'), icon: icon(get('logoFile')) }
    }
    return {}
  } finally { zip.close() }
}

function scanInstalled(inst) {
  const dir = modsDir(inst)
  const out = []
  for (const file of fs.readdirSync(dir)) {
    if (!/\.jar(\.disabled)?$/i.test(file)) continue
    const full = path.join(dir, file)
    let st
    try { st = fs.statSync(full) } catch (_) { continue }
    if (!st.isFile()) continue
    let c = hashCache.get(full)
    if (!c || c.mtime !== st.mtimeMs || c.size !== st.size) {
      c = { mtime: st.mtimeMs, size: st.size, sha1: sha1Of(full), meta: readMeta(full) }
      hashCache.set(full, c)
    }
    out.push({ file, enabled: !/\.disabled$/i.test(file), size: st.size, sha1: c.sha1, ...c.meta })
  }
  return out.sort((a, b) => String(a.name || a.file).localeCompare(String(b.name || b.file)))
}

// Modrinth で「どのMODか」と「更新があるか」を調べる (見つからないMODはそのまま)
async function listInstalled(inst, { checkUpdates = true } = {}) {
  const mods = scanInstalled(inst)
  if (!mods.length) return { mods, online: true }
  const hashes = mods.map(m => m.sha1)
  let online = true
  try {
    const versions = (await api('/version_files', { method: 'POST', body: JSON.stringify({ hashes, algorithm: 'sha1' }) })) || {}
    const ids = [...new Set(Object.values(versions).map(v => v.project_id))]
    const projects = ids.length ? (await api(`/projects?ids=${q(ids)}`)) || [] : []
    const byId = new Map(projects.map(p => [p.id, p]))
    let updates = {}
    if (checkUpdates && inst.loader && inst.loader !== 'vanilla') {
      updates = (await api('/version_files/update', { method: 'POST', body: JSON.stringify({ hashes, algorithm: 'sha1', loaders: [inst.loader], game_versions: [versionOf(inst)] }) })) || {}
    }
    for (const m of mods) {
      const v = versions[m.sha1]
      if (!v) continue
      const p = byId.get(v.project_id) || {}
      m.projectId = v.project_id
      m.versionId = v.id
      m.slug = p.slug
      m.title = p.title
      m.iconUrl = p.icon_url
      m.versionNumber = v.version_number
      m.serverSide = p.server_side
      m.clientSide = p.client_side
      const u = updates[m.sha1]
      if (u && u.id !== v.id && new Date(u.date_published) > new Date(v.date_published)) m.update = { versionId: u.id, versionNumber: u.version_number }
    }
  } catch (e) { online = false }
  return { mods, online }
}

// ---------- Modrinth で探す ----------
async function search(inst, { query = '', index = 'relevance', offset = 0 } = {}) {
  const loader = loaderOf(inst)
  const facets = [[`categories:${loader}`], [`versions:${versionOf(inst)}`], ['project_type:mod']]
  const idx = ['relevance', 'downloads', 'follows', 'newest', 'updated'].includes(index) ? index : 'relevance'
  const res = await api(`/search?query=${encodeURIComponent(query)}&facets=${q(facets)}&index=${idx}&offset=${Number(offset) || 0}&limit=20`)
  return { hits: (res && res.hits) || [], total: (res && res.total_hits) || 0 }
}

// ---------- 入れる ----------
async function pickVersion(inst, projectId) {
  const list = await api(`/project/${encodeURIComponent(projectId)}/version?loaders=${q([loaderOf(inst)])}&game_versions=${q([versionOf(inst)])}&include_changelog=false`)
  if (!list || !list.length) return null
  return list.find(v => v.version_type === 'release') || list[0]
}

async function download(file, dir) {
  const url = new URL(file.url)
  const testHost = url.hostname === 'localhost' && DOWNLOAD_HOSTS.includes('localhost') // テスト用
  if ((url.protocol !== 'https:' && !testHost) || !DOWNLOAD_HOSTS.includes(url.hostname)) throw new Error(`知らない場所からのダウンロードは止めました: ${url.hostname}`)
  const name = path.basename(file.filename)
  if (!/\.jar$/i.test(name)) throw new Error(`MODのファイルではありません: ${name}`)
  const res = await fetch(url, { headers: { 'user-agent': UA } })
  if (!res.ok) throw new Error(`ダウンロードに失敗しました (${res.status})`)
  const buf = Buffer.from(await res.arrayBuffer())
  // 壊れていないか確かめる
  if (file.hashes && file.hashes.sha1 && crypto.createHash('sha1').update(buf).digest('hex') !== file.hashes.sha1) throw new Error('ダウンロードしたファイルが壊れています')
  const dest = path.join(dir, name)
  fs.writeFileSync(dest + '.part', buf)
  fs.renameSync(dest + '.part', dest)
  return name
}

// MODを入れる。必要なMOD (前提MOD) も自動で入れる
async function install(inst, projectId, { versionId } = {}) {
  const dir = modsDir(inst)
  loaderOf(inst)
  const { mods } = await listInstalled(inst, { checkUpdates: false })
  const have = new Set(mods.map(m => m.projectId).filter(Boolean))
  const added = [], skipped = []
  const seen = new Set()
  async function one(pid, vid, depth) {
    if (depth > 6 || seen.has(pid || vid)) return
    seen.add(pid || vid)
    if (pid && have.has(pid)) { if (depth > 0) return; skipped.push(pid); return }
    let v = vid ? await api(`/version/${encodeURIComponent(vid)}`) : await pickVersion(inst, pid)
    if (!v) {
      if (depth === 0) throw new Error(`このMODには ${inst.loader} ${versionOf(inst)} 用のファイルがありません`)
      skipped.push(pid || vid)
      return
    }
    // バージョン指定の前提MODが合わないときは、合うバージョンを選び直す
    if (vid && !(v.loaders || []).includes(inst.loader)) v = await pickVersion(inst, v.project_id)
    if (!v) return
    if (have.has(v.project_id)) return
    const file = v.files.find(f => f.primary) || v.files[0]
    const name = await download(file, dir)
    have.add(v.project_id)
    added.push(name)
    for (const d of v.dependencies || []) {
      if (d.dependency_type !== 'required') continue
      await one(d.project_id, d.project_id ? null : d.version_id, depth + 1)
    }
  }
  await one(projectId, versionId, 0)
  return { added, skipped }
}

async function update(inst, file, versionId) {
  const dir = modsDir(inst)
  const full = safePath(dir, file)
  const v = await api(`/version/${encodeURIComponent(versionId)}`)
  if (!v) throw new Error('更新が見つかりませんでした')
  const f = v.files.find(x => x.primary) || v.files[0]
  const name = await download(f, dir)
  if (path.basename(full) !== name) fs.rmSync(full, { force: true })
  // 前提MODが増えていたら入れる
  const extra = []
  for (const d of v.dependencies || []) {
    if (d.dependency_type === 'required' && d.project_id) {
      try { extra.push(...(await install(inst, d.project_id)).added) } catch (_) {}
    }
  }
  return { file: name, added: extra }
}

function setEnabled(inst, file, enabled) {
  const dir = modsDir(inst)
  const full = safePath(dir, file)
  const base = file.replace(/\.disabled$/i, '')
  const target = path.join(dir, enabled ? base : base + '.disabled')
  if (full !== target) fs.renameSync(full, target)
  return path.basename(target)
}

function remove(inst, file) {
  const dir = modsDir(inst)
  fs.rmSync(safePath(dir, file), { force: true })
}

// フォルダの外のファイルを触らないように
function safePath(dir, file) {
  const full = path.resolve(dir, String(file))
  if (path.dirname(full) !== path.resolve(dir) || !/\.jar(\.disabled)?$/i.test(full)) throw new Error('そのファイルは扱えません')
  if (!fs.existsSync(full)) throw new Error('ファイルが見つかりません')
  return full
}

module.exports = { listInstalled, scanInstalled, search, install, update, setEnabled, remove, modsDir }
