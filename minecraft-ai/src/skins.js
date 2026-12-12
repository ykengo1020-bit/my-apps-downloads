// ボットのスキン
// オフラインのボットは普通はスティーブ/アレックスにしかならないので、
// 見る側のMinecraftに入っている CustomSkinLoader (MOD) の
//   <Minecraftのフォルダ>/CustomSkinLoader/LocalSkin/skins/<ボット名>.png
// にスキン画像を置いて表示してもらう
const fs = require('fs')
const os = require('os')
const path = require('path')

const APP_DIR = path.join(__dirname, '..', 'skins')

function ensure(dir) { if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true }) }

// PNGの大きさを読む (64x64 か 64x32 ならスキンとしてOK)
function pngSize(buf) {
  if (!buf || buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47) return null
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) }
}

function checkSkin(buf) {
  const s = pngSize(buf)
  if (!s) throw new Error('PNG画像ではありません')
  const ok = (s.w === 64 && (s.h === 64 || s.h === 32)) || (s.w >= 64 && s.w % 64 === 0 && (s.h === s.w || s.h === s.w / 2))
  if (!ok) throw new Error(`スキン画像の大きさが違います (${s.w}×${s.h})。64×64 か 64×32 のスキン画像を使ってください`)
}

// CustomSkinLoader が入っているMinecraftのフォルダを探す
function findInstances(extra = []) {
  const home = os.homedir()
  const appdata = process.env.APPDATA || path.join(home, 'AppData', 'Roaming')
  const roots = [
    path.join(appdata, '.minecraft'),
    path.join(home, 'curseforge', 'minecraft', 'Instances'),
    path.join(appdata, 'gdlauncher_carbon', 'data', 'instances'),
    path.join(appdata, 'gdlauncher_next', 'instances'),
    path.join(appdata, 'PrismLauncher', 'instances'),
    path.join(appdata, 'ModrinthApp', 'profiles'),
    path.join(appdata, 'com.modrinth.theseus', 'profiles'),
    path.join(home, '.ftb', 'instances'),
    ...extra
  ]
  const found = new Set()
  const walk = (dir, depth) => {
    if (depth > 4 || !fs.existsSync(dir)) return
    let list
    try { list = fs.readdirSync(dir, { withFileTypes: true }) } catch (_) { return }
    for (const d of list) {
      if (!d.isDirectory()) continue
      if (d.name === 'CustomSkinLoader') { found.add(dir); continue }
      if (/^(saves|logs|crash-reports|screenshots|resourcepacks|shaderpacks|assets|libraries|versions|cache|node_modules)$/i.test(d.name)) continue
      walk(path.join(dir, d.name), depth + 1)
    }
  }
  roots.forEach(r => walk(r, 0))
  // 手動で指定されたフォルダは CustomSkinLoader がまだなくても使う
  extra.filter(e => fs.existsSync(e)).forEach(e => found.add(e))
  return [...found]
}

function appSkinPath(name) { return path.join(APP_DIR, path.basename(name) + '.png') }

function hasSkin(name) { return fs.existsSync(appSkinPath(name)) }

// スキンを保存して、見つかった全部のMinecraftフォルダに置く
function saveSkin(name, buf, extraFolders) {
  checkSkin(buf)
  ensure(APP_DIR)
  fs.writeFileSync(appSkinPath(name), buf)
  return installAll(name, extraFolders)
}

function installAll(name, extraFolders) {
  const buf = fs.readFileSync(appSkinPath(name))
  const places = []
  for (const inst of findInstances(extraFolders)) {
    try {
      const dir = path.join(inst, 'CustomSkinLoader', 'LocalSkin', 'skins')
      ensure(dir)
      fs.writeFileSync(path.join(dir, name + '.png'), buf)
      places.push(inst)
    } catch (_) {}
  }
  return places
}

function removeSkin(name, extraFolders) {
  try { fs.unlinkSync(appSkinPath(name)) } catch (_) {}
  for (const inst of findInstances(extraFolders)) {
    try { fs.unlinkSync(path.join(inst, 'CustomSkinLoader', 'LocalSkin', 'skins', name + '.png')) } catch (_) {}
  }
}

// 本物のプレイヤー名からスキンをもらう (Mojangの公開API)
async function fetchPlayerSkin(player) {
  if (!/^[A-Za-z0-9_]{3,16}$/.test(player)) throw new Error('プレイヤー名が正しくありません')
  const r1 = await fetch(`https://api.mojang.com/users/profiles/minecraft/${player}`)
  if (r1.status === 404 || r1.status === 204) throw new Error(`「${player}」というプレイヤーが見つかりません`)
  if (!r1.ok) throw new Error(`Mojangに問い合わせできませんでした (${r1.status})`)
  const { id } = await r1.json()
  const r2 = await fetch(`https://sessionserver.mojang.com/session/minecraft/profile/${id}`)
  const prof = await r2.json()
  const tex = JSON.parse(Buffer.from(prof.properties.find(p => p.name === 'textures').value, 'base64').toString())
  const url = tex.textures && tex.textures.SKIN && tex.textures.SKIN.url
  if (!url) throw new Error('このプレイヤーはスキンを設定していません')
  const r3 = await fetch(url.replace(/^http:/, 'https:'))
  return Buffer.from(await r3.arrayBuffer())
}

module.exports = { APP_DIR, findInstances, saveSkin, installAll, removeSkin, hasSkin, appSkinPath, fetchPlayerSkin, checkSkin }
