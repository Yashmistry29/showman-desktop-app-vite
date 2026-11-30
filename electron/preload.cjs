const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('showman', {
  authenticated: () => ipcRenderer.send('Authenticated', true),
  openDashboard: () => ipcRenderer.send('Timeout', true),
  unauthenticated: () => ipcRenderer.send('Unauthenticated'),
  request: (endpoint, method, body, test) =>
    ipcRenderer.invoke('ApiRequest', { endpoint, method, body, test }),
  getAuthState: () => ipcRenderer.invoke('GetAuthState'),
  onAuthChanged: callback => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('AuthStateChanged', listener);
    return () => {
      ipcRenderer.removeListener('AuthStateChanged', listener);
    };
  },
  openJob: ({ job_id, c_id }) => ipcRenderer.send('jobDetails', { job_id, c_id }),
  chooseRestoreArchive: () => ipcRenderer.invoke('Restore'),
  onLogout: callback => {
    const listener = () => callback();
    ipcRenderer.on('Logout', listener);
    return () => {
      ipcRenderer.removeListener('Logout', listener);
    };
  }
});
