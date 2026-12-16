// Sandboxed preload: exposes a narrow, typed API. ipcRenderer itself is never exposed.
const { contextBridge, ipcRenderer, webUtils } = require('electron')

const call = (channel) => (...args) => ipcRenderer.invoke(channel, ...args)

contextBridge.exposeInMainWorld('genna', {
  secureStatus: call('secure:status'),
  profiles: call('profiles:list'),
  testProfile: call('profiles:test'),
  saveProfile: call('profiles:save'),
  deleteProfile: call('profiles:delete'),
  open: call('s3:open'),
  close: call('s3:close'),
  buckets: call('s3:buckets'),
  useBucket: call('s3:useBucket'),
  list: call('s3:list'),
  folderStats: call('s3:folderStats'),
  mkdir: call('s3:mkdir'),
  remove: call('s3:delete'),
  rename: call('s3:rename'),
  presign: call('s3:presign'),
  previewText: call('s3:previewText'),
  previewBytes: call('s3:previewBytes'),
  pickUpload: call('dialog:pickUpload'),
  upload: call('s3:upload'),
  download: call('s3:download'),
  cancelTransfer: call('transfer:cancel'),
  retryTransfer: call('transfer:retry'),
  versions: { electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node },
  pathForFile: (file) => webUtils.getPathForFile(file),
  onTransfer: (cb) => {
    const listener = (_, t) => cb(t)
    ipcRenderer.on('transfer', listener)
    return () => ipcRenderer.removeListener('transfer', listener)
  },
})
