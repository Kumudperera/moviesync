import { launchVlc } from '../src/vlc.js';
import { runAgent } from '../src/agent.js';
import { resolveMovieFile } from '../src/movies.js';
import { validateConnection } from './config.js';

const readableError = (message) => ({
  'Invalid room secret': 'The server rejected your secret. Check your connection settings.',
  'Invalid room password': 'The server rejected this room’s password. Check your connection settings.',
  'Room already has two viewers': `You’re already watching on two ${process.platform === 'darwin' ? 'Macs' : 'computers'}. Close the other session and try again.`,
  'Server is full': 'Movie night is busy. Please try again shortly.',
}[message] || 'Could not open your movie. Please try again or choose another file.');

export class DesktopSession {
  constructor({ emit, connection = null, binary, launch = launchVlc, agent = runAgent, resolveFile = resolveMovieFile }) {
    Object.assign(this, { emit, launch, agent, resolveFile, binary });
    this.connection = connection ? validateConnection(connection) : null;
    this.state = { phase: 'idle', peers: 0, warning: '', error: '', playback: null };
    this.active = null;
  }
  update(patch) { Object.assign(this.state, patch); this.emit({ ...this.state }); }
  start(input) {
    if (this.active) throw new Error('Leave the current session before starting another.');
    if (!this.connection) throw new Error('Set up the connection first.');
    const config = this.connection;
    if (typeof input?.movie !== 'string' || !input.movie) throw new Error('Choose a movie first.');
    const record = { controller: new AbortController(), child: null, task: null };
    this.active = record;
    this.update({ phase: 'opening', peers: 0, warning: '', error: '', playback: null, movie: input.movie, activity: '' });
    record.task = this.watch(record, config, input.movie);
    return { ...this.state };
  }
  async watch(record, config, movie) {
    const { signal } = record.controller;
    try {
      const file = await this.resolveFile(movie);
      signal.throwIfAborted();
      const { player, child, media } = await this.launch(file, { binary: this.binary, signal });
      record.child = child;
      child.once('exit', () => record.controller.abort());
      if (signal.aborted) { child.kill(); return; }
      await this.agent({ url: config.server, room: config.room, secret: config.secret, player, media, signal,
        log: (message) => {
          if (message.startsWith('Shared ') || message.startsWith('Synced:')) this.update({ activity: message });
        },
        onEvent: (event) => {
          if (signal.aborted) return;
          switch (event.type) {
            case 'connecting': this.update({ phase: 'connecting', peers: 0 }); break;
            case 'joined': this.update({ phase: 'waiting' }); break;
            case 'peers': this.update({ phase: event.count === 2 ? 'connected' : 'waiting', peers: event.count }); break;
            case 'warning': this.update({ warning: 'Your copies look different. Please choose the same movie version.' }); break;
            case 'disconnected': this.update({ phase: 'reconnecting', peers: 0 }); break;
            case 'playback': this.update({ playback: event }); break;
          }
        },
      });
    } catch (error) {
      if (!signal.aborted) this.update({ phase: 'error', error: readableError(error.message) });
    } finally {
      record.child?.kill();
      if (this.active === record) {
        this.active = null;
        if (this.state.phase !== 'error') this.update({ phase: 'idle', peers: 0, playback: null });
      }
    }
  }
  async stop() {
    const active = this.active;
    if (!active) { this.update({ phase: 'idle', error: '', peers: 0, playback: null }); return; }
    this.update({ phase: 'stopping' });
    active.controller.abort();
    active.child?.kill();
    await active.task;
  }
}
