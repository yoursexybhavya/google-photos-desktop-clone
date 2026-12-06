import { contextBridge, ipcRenderer } from 'electron';
import type { DesktopApi } from '../shared/platform-bridge';

const api: DesktopApi = {
  pingHelper: () => ipcRenderer.invoke('app:ping-helper'),
  getAppStatus: () => ipcRenderer.invoke('app:get-status'),
};

contextBridge.exposeInMainWorld('gphotos', api);
