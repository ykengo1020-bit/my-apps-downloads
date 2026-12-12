// デスクトップアプリ版: ブラウザを使わず、専用のウィンドウでコントロールパネルを開く
// 起動: デスクトップの「Minecraft AI」アイコン (start.bat が初回に作る)
const { app, BrowserWindow, Menu, shell, dialog, nativeImage, ipcMain } = require('electron')
const path = require('path')
const fs = require('fs')

const ROOT = path.join(__dirname, '..')
const STATE_FILE = path.join(ROOT, 'window-state.json')
const ICON = path.join(__dirname, process.platform === 'win32' ? 'icon.ico' : 'icon.png')
const BG = '#16181c'

app.setName('Minecraft AI')

// 2つ目を開こうとしたら、開いているウィンドウを前に出すだけにする
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  let win = null
  let server = null

  app.on('second-instance', () => {
    if (!win) return
    if (win.isMinimized()) win.restore()
    win.show(); win.focus()
  })

  function loadState() {
    try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) } catch (_) { return {} }
  }
  function saveState() {
    if (!win || win.isDestroyed()) return
    const maximized = win.isMaximized()
    const b = maximized ? (loadState().bounds || win.getNormalBounds()) : win.getBounds()
    try { fs.writeFileSync(STATE_FILE, JSON.stringify({ bounds: maximized ? win.getNormalBounds() : b, maximized })) } catch (_) {}
  }

  function createWindow() {
    const st = loadState()
    const b = st.bounds || {}
    win = new BrowserWindow({
      width: b.width || 1380, height: b.height || 900, x: b.x, y: b.y,
      minWidth: 960, minHeight: 620,
      title: 'Minecraft AI',
      icon: fs.existsSync(ICON) ? nativeImage.createFromPath(ICON) : undefined,
      backgroundColor: BG,
      show: false,
      // ウィンドウ上の部分もアプリと同じ色にする (最小化・最大化・閉じるボタンはWindowsのものをそのまま使う)
      titleBarStyle: 'hidden',
      titleBarOverlay: { color: BG, symbolColor: '#c5c9cf', height: 38 },
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false
      }
    })
    if (st.maximized) win.maximize()
    win.once('ready-to-show', () => win.show())
    win.loadFile(path.join(__dirname, 'loading.html'))

    // 外のサイトへのリンクは、いつものブラウザで開く
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:/.test(url) && !url.startsWith(serverUrl())) shell.openExternal(url)
      return { action: 'deny' }
    })
    win.webContents.on('will-navigate', (ev, url) => {
      if (url.startsWith(serverUrl()) || url.startsWith('file:')) return
      ev.preventDefault()
      if (/^https?:/.test(url)) shell.openExternal(url)
    })
    // F12 / Ctrl+Shift+I で開発者ツール、Ctrl+R で再読み込み (困ったとき用)
    win.webContents.on('before-input-event', (ev, input) => {
      if (input.type !== 'keyDown') return
      if (input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i')) win.webContents.toggleDevTools()
      if ((input.control && input.key.toLowerCase() === 'r') || input.key === 'F5') win.webContents.reload()
      if (input.control && (input.key === '=' || input.key === '+')) win.webContents.setZoomLevel(win.webContents.getZoomLevel() + 0.5)
      if (input.control && input.key === '-') win.webContents.setZoomLevel(win.webContents.getZoomLevel() - 0.5)
      if (input.control && input.key === '0') win.webContents.setZoomLevel(0)
    })
    for (const ev of ['resize', 'move', 'maximize', 'unmaximize']) win.on(ev, debounce(saveState, 400))
    win.on('close', saveState)
    win.on('closed', () => { win = null })
  }

  let url = ''
  const serverUrl = () => url || 'http://localhost'

  async function startServer() {
    process.env.NO_BROWSER = '1'
    try {
      server = require(path.join(ROOT, 'src', 'index.js'))
      url = await server.ready
      if (win) win.loadURL(url)
    } catch (e) {
      const inUse = e && e.code === 'EADDRINUSE'
      await dialog.showMessageBox(win, {
        type: 'error',
        title: 'Minecraft AI',
        message: inUse ? 'コントロールパネルがもう動いています' : '起動できませんでした',
        detail: inUse
          ? `ポート ${(server && server.port) || ''} を別のプログラムが使っています。\n前の版の黒いウィンドウ (start.bat) が開いていたら閉じてから、もう一度起動してください。`
          : String(e && e.stack || e)
      })
      app.quit()
    }
  }

  // LM Studio を使う設定なら、LM Studio のサーバーも自動で起動する (前の start.bat と同じ)
  function startLmStudio() {
    try {
      const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'))
      const uses = [cfg.ai && cfg.ai.provider, ...((cfg.ai && cfg.ai.fallbacks) || []).map(f => f.provider)].includes('lmstudio')
      const lms = path.join(require('os').homedir(), '.lmstudio', 'bin', process.platform === 'win32' ? 'lms.exe' : 'lms')
      if (uses && fs.existsSync(lms)) require('child_process').execFile(lms, ['server', 'start'], { windowsHide: true }, () => {})
    } catch (_) {}
  }

  ipcMain.handle('pick-folder', async (_ev, { title, defaultPath } = {}) => {
    const r = await dialog.showOpenDialog(win, { title: title || 'フォルダを選ぶ', defaultPath: defaultPath || undefined, properties: ['openDirectory'] })
    return r.canceled ? null : r.filePaths[0]
  })

  app.whenReady().then(() => {
    Menu.setApplicationMenu(null)
    startLmStudio()
    createWindow()
    startServer()
  })

  // ウィンドウを閉じたら終了 (ボットはきちんと切断してから)
  let quitting = false
  app.on('window-all-closed', () => app.quit())
  app.on('before-quit', ev => {
    if (quitting || !server) return
    quitting = true
    ev.preventDefault()
    try { server.shutdown() } catch (_) {}
    setTimeout(() => app.exit(0), 700)
  })
}

function debounce(fn, ms) { let t; return () => { clearTimeout(t); t = setTimeout(fn, ms) } }
