// ページに「アプリの中で開いている」ことを伝える (タイトルバーの表示を切り替えるため)
const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('desktopApp', {
  isApp: true,
  platform: process.platform,
  // フォルダを選ぶ画面を開く (サーバーのフォルダ選び用)
  pickFolder: (title, defaultPath) => ipcRenderer.invoke('pick-folder', { title, defaultPath })
})
