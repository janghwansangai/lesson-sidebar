// 캡처 핀 창: 고정할 그림과 모니터 수를 받고, ⇄(다른 화면으로)·✕(닫기)를 알린다.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('pin', {
  onImage: cb => ipcRenderer.on('pin:image', (_e, src) => cb(src)),
  onScreens: cb => ipcRenderer.on('pin:screens', (_e, n) => cb(Number(n))),
  close: () => ipcRenderer.send('pin:close'),
  move: () => ipcRenderer.send('pin:move'),
});
