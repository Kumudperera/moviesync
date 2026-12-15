const { contextBridge, ipcRenderer } = require('electron');
const invoke = async (name, ...args) => {
  const result = await ipcRenderer.invoke(name, ...args);
  if (!result.ok) throw new Error(result.error);
  return result.value;
};
contextBridge.exposeInMainWorld('moviesync', {
  init: () => invoke('app:init'),
  listMovies: () => invoke('movies:list'),
  openMovies: () => invoke('movies:open'),
  start: (movie) => invoke('session:start', { movie }),
  stop: () => invoke('session:stop'),
  onState: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('session:update', listener);
    return () => ipcRenderer.removeListener('session:update', listener);
  },
});
