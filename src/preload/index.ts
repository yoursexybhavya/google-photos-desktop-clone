import { contextBridge, ipcRenderer } from 'electron';
import type { DesktopApi } from '../shared/platform-bridge';

const api: DesktopApi = {
  pingHelper: () => ipcRenderer.invoke('app:ping-helper'),
  getAppStatus: () => ipcRenderer.invoke('app:get-status'),
  getMediaUrl: (mediaId: string, tier: 'grid' | 'preview' | 'original' = 'grid') =>
    ipcRenderer.invoke('media:get-url', mediaId, tier),
  listDrives: () => ipcRenderer.invoke('drives:list'),
  pickFolder: () => ipcRenderer.invoke('drives:pick-folder'),
  addWatchRoot: (folderPath: string) => ipcRenderer.invoke('drives:add-watch-root', folderPath),
  scanWatchRoot: (rootId: string) => ipcRenderer.invoke('drives:scan-root', rootId),
  removeWatchRoot: (rootId: string) => ipcRenderer.invoke('drives:remove-watch-root', rootId),
  onDrivesUpdated: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on('drives:updated', listener);
    return () => {
      ipcRenderer.removeListener('drives:updated', listener);
    };
  },
};

contextBridge.exposeInMainWorld('gphotos', api);
