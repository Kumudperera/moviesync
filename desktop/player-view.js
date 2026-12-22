import { VideoPlayer } from './src/video-player.js';

const $ = (id) => document.getElementById(id);
const HIDE_AFTER = 3000;
const SKIP = 10;

export function clock(seconds) {
  const total = Math.max(0, Math.floor(seconds || 0));
  const pad = (value) => String(value).padStart(2, '0');
  const hours = Math.floor(total / 3600);
  return hours ? `${hours}:${pad(Math.floor(total / 60) % 60)}:${pad(total % 60)}` : `${Math.floor(total / 60)}:${pad(total % 60)}`;
}

// The full-window player. Buttons act on the video directly: the sync engine
// in the main process notices the change and shares it with the partner.
export function createPlayerView({ onLeave, onFailure }) {
  const root = $('player');
  const video = $('video');
  const preview = $('preview-video');
  const seek = $('seek');
  const volume = $('volume');
  const player = new VideoPlayer(video);
  let opening = null;
  let visible = false;
  let scrubbing = false;
  let hideTimer;
  let clickTimer;
  let subtitle = -1;
  let previewTarget = null;

  // --- Commands from the main process ---
  function whenDecodable(signal) {
    // Metadata can load for video this computer can't decode (some HEVC, for
    // example). Only a decoded frame proves it plays.
    if (video.readyState >= 2) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const events = new AbortController();
      const done = (error) => { events.abort(); clearTimeout(timer); error ? reject(error) : resolve(); };
      const timer = setTimeout(() => done(new Error('No picture')), 15_000);
      video.addEventListener('loadeddata', () => done(), { signal: events.signal });
      video.addEventListener('error', () => done(new Error('No picture')), { signal: events.signal });
      signal.addEventListener('abort', () => done(signal.reason), { signal: events.signal });
    });
  }
  async function open({ url, size, subtitles }) {
    close();
    const attempt = opening = new AbortController();
    try {
      const { duration } = await player.open(url, { size, signal: attempt.signal });
      await whenDecodable(attempt.signal);
      if (!video.videoWidth) return { supported: false };
      for (const { url: src, label, language } of subtitles) {
        const track = document.createElement('track');
        Object.assign(track, { kind: 'subtitles', src, label, srclang: language });
        video.append(track);
      }
      preview.src = url;
      seek.max = duration;
      renderTracks();
      return { supported: true, duration, audio: video.audioTracks ? video.audioTracks.length > 0 : true };
    } catch { return { supported: false }; }
    finally { if (opening === attempt) opening = null; }
  }
  function close() {
    opening?.abort(); opening = null;
    player.close();
    video.replaceChildren();
    preview.removeAttribute('src'); preview.load();
    subtitle = -1; scrubbing = false; previewTarget = null;
  }
  function command(name, input) {
    switch (name) {
      case 'open': return open(input);
      case 'close': return close();
      case 'status':
        if (video.error) throw new Error('Playback failed.');
        return player.status();
      case 'play': case 'pause': case 'seek': case 'rate': return player[name](input);
      default: throw new Error('Unknown player command.');
    }
  }

  // --- Showing and hiding ---
  function wake() {
    root.classList.remove('idle');
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      if (!video.paused && !scrubbing && $('tracks-menu').hidden) root.classList.add('idle');
    }, HIDE_AFTER);
  }
  function show(next) {
    if (visible === next) return;
    visible = next;
    root.hidden = !visible;
    document.querySelector('main').inert = visible;
    document.body.classList.toggle('watching', visible);
    if (visible) { render(); wake(); root.focus(); }
    else {
      clearTimeout(hideTimer); clearTimeout(clickTimer); toggleMenu(false);
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    }
  }
  function flash(symbol) {
    const badge = $('player-flash');
    badge.textContent = symbol;
    badge.classList.remove('show'); void badge.offsetWidth; badge.classList.add('show');
  }

  // --- Controls ---
  function togglePlay() {
    if (video.paused) { video.play().catch(() => {}); flash('▶'); } else { video.pause(); flash('❚❚'); }
    wake();
  }
  function seekTo(seconds) {
    if (video.duration > 0) video.currentTime = Math.min(video.duration, Math.max(0, seconds));
    render(); wake();
  }
  function skip(seconds) { seekTo(video.currentTime + seconds); flash(seconds < 0 ? `−${SKIP}` : `+${SKIP}`); }
  function setVolume(value, muted = false) {
    video.volume = Math.min(1, Math.max(0, value)); video.muted = muted;
    localStorage.setItem('volume', String(video.volume));
    wake();
  }
  function toggleFullscreen() {
    (document.fullscreenElement ? document.exitFullscreen() : root.requestFullscreen()).catch(() => {});
    wake();
  }
  function toggleMenu(open = $('tracks-menu').hidden) {
    $('tracks-menu').hidden = !open;
    $('tracks').setAttribute('aria-expanded', String(open));
    if (open) renderTracks();
  }
  function chooseSubtitle(index) {
    subtitle = index;
    [...video.textTracks].forEach((track, i) => { track.mode = i === index ? 'showing' : 'disabled'; });
    renderTracks();
  }
  function languageName(code) {
    if (!code || code === 'und') return '';
    try { return new Intl.DisplayNames(['en'], { type: 'language' }).of(code); } catch { return code; }
  }
  function renderTracks() {
    const group = (container, options) => container.replaceChildren(...options.map(({ label, checked, choose }) => {
      const button = document.createElement('button');
      button.type = 'button'; button.textContent = label;
      button.setAttribute('role', 'menuitemradio'); button.setAttribute('aria-checked', String(checked));
      button.addEventListener('click', () => { choose(); wake(); });
      return button;
    }));
    const audio = [...video.audioTracks ?? []];
    group($('audio-options'), audio.map((track, i) => ({
      label: [languageName(track.language), track.label === 'SoundHandler' ? '' : track.label].filter(Boolean).join(' · ') || `Track ${i + 1}`,
      checked: track.enabled,
      choose: () => { audio.forEach((other, j) => { other.enabled = i === j; }); renderTracks(); },
    })));
    const subtitles = [...video.textTracks];
    group($('subtitle-options'), [{ label: 'Off', checked: subtitle < 0, choose: () => chooseSubtitle(-1) },
      ...subtitles.map((track, i) => ({ label: track.label, checked: subtitle === i, choose: () => chooseSubtitle(i) }))]);
    $('subtitle-hint').hidden = subtitles.length > 0;
  }
  function render() {
    const { duration } = video;
    if (!scrubbing) seek.value = video.currentTime;
    const position = Number(seek.value);
    const progress = duration > 0 ? position / duration * 100 : 0;
    seek.style.setProperty('--progress', `${progress}%`);
    seek.setAttribute('aria-valuetext', `${clock(position)} of ${clock(duration)}`);
    $('remaining').textContent = duration > 0 ? clock(duration - position) : '';
    root.classList.toggle('paused', video.paused);
    $('play').setAttribute('aria-label', video.paused ? 'Play' : 'Pause');
    const level = video.muted ? 0 : video.volume;
    volume.value = level; volume.style.setProperty('--progress', `${level * 100}%`);
    root.classList.toggle('muted', level === 0);
    $('mute').setAttribute('aria-label', level === 0 ? 'Unmute' : 'Mute');
  }

  // --- Timeline preview ---
  function showPreview(event) {
    const box = seek.getBoundingClientRect();
    const fraction = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width));
    const card = $('preview');
    card.hidden = false;
    const half = card.offsetWidth / 2;
    card.style.left = `${Math.min(box.width - half, Math.max(half, fraction * box.width))}px`;
    const target = scrubbing ? Number(seek.value) : fraction * (video.duration || 0);
    $('preview-time').textContent = clock(target);
    previewTarget = target;
    if (!preview.seeking) advancePreview();
  }
  // One seek at a time, always to the latest place pointed at.
  function advancePreview() {
    if (previewTarget === null || !(preview.duration > 0)) return;
    const target = previewTarget; previewTarget = null;
    preview.currentTime = target;
  }

  preview.addEventListener('seeked', advancePreview);
  preview.addEventListener('loadedmetadata', advancePreview);
  seek.addEventListener('pointermove', showPreview);
  seek.addEventListener('pointerleave', () => { if (!scrubbing) $('preview').hidden = true; });
  // Only the place where the slider is released is shared, not every step.
  seek.addEventListener('input', () => { scrubbing = true; render(); wake(); });
  seek.addEventListener('change', () => { scrubbing = false; $('preview').hidden = true; seekTo(Number(seek.value)); });
  seek.addEventListener('pointerup', () => setTimeout(() => { scrubbing = false; render(); }));
  seek.addEventListener('pointercancel', () => { scrubbing = false; render(); });

  for (const name of ['timeupdate', 'play', 'pause', 'seeking', 'seeked', 'volumechange', 'durationchange']) video.addEventListener(name, render);
  video.addEventListener('play', wake); video.addEventListener('pause', wake);
  const buffering = (value) => () => { $('player-spinner').hidden = !value; };
  for (const name of ['waiting', 'seeking']) video.addEventListener(name, buffering(true));
  for (const name of ['playing', 'seeked', 'canplay', 'emptied', 'error']) video.addEventListener(name, buffering(false));
  video.addEventListener('error', () => { if (visible) onFailure(); });

  // Chromium also reports moves for a resting pointer when the page changes
  // beneath it. Those must not keep the controls on screen.
  let pointer = '';
  root.addEventListener('pointermove', (event) => {
    const place = `${event.screenX},${event.screenY}`;
    if (place !== pointer) { pointer = place; wake(); }
  });
  root.addEventListener('focusin', wake);
  // Mouse clicks shouldn't leave focus on a button, or Space would press it again.
  root.addEventListener('mousedown', (event) => { if (event.target.closest('button')) event.preventDefault(); });
  video.addEventListener('click', () => {
    if (!$('tracks-menu').hidden) return toggleMenu(false);
    clearTimeout(clickTimer); clickTimer = setTimeout(togglePlay, 220); // Leaves room for a double-click.
  });
  video.addEventListener('dblclick', () => { clearTimeout(clickTimer); toggleFullscreen(); });
  $('play').addEventListener('click', togglePlay);
  $('back').addEventListener('click', () => skip(-SKIP));
  $('forward').addEventListener('click', () => skip(SKIP));
  $('mute').addEventListener('click', () => setVolume(video.volume || 1, !video.muted && video.volume > 0));
  volume.addEventListener('input', () => setVolume(Number(volume.value)));
  $('tracks').addEventListener('click', () => toggleMenu());
  $('fullscreen').addEventListener('click', toggleFullscreen);
  $('player-leave').addEventListener('click', onLeave);
  document.addEventListener('fullscreenchange', () => {
    root.classList.toggle('fullscreen', Boolean(document.fullscreenElement));
    $('fullscreen').setAttribute('aria-label', document.fullscreenElement ? 'Exit full screen' : 'Full screen');
  });
  document.addEventListener('keydown', (event) => {
    if (!visible || event.ctrlKey || event.metaKey || event.altKey) return;
    const onButton = event.target.closest?.('button');
    if (onButton && [' ', 'Enter'].includes(event.key)) return wake();
    const actions = {
      ' ': togglePlay, k: togglePlay, ArrowLeft: () => skip(-SKIP), ArrowRight: () => skip(SKIP), j: () => skip(-SKIP), l: () => skip(SKIP),
      ArrowUp: () => setVolume(video.volume + 0.05), ArrowDown: () => setVolume(video.volume - 0.05),
      m: () => $('mute').click(), f: toggleFullscreen, c: () => chooseSubtitle(subtitle < 0 && video.textTracks.length ? 0 : -1),
      Escape: () => toggleMenu(false),
    };
    const act = actions[event.key.length === 1 ? event.key.toLowerCase() : event.key];
    if (!act || (event.repeat && [' ', 'k', 'f', 'm', 'c'].includes(event.key.toLowerCase()))) return;
    event.preventDefault(); act(); wake();
  });
  const saved = Number(localStorage.getItem('volume') ?? 1);
  video.volume = saved >= 0 && saved <= 1 ? saved : 1;

  return {
    command,
    update({ visible: next, title, phase, status, warning, solo }) {
      $('player-title').textContent = title;
      $('player-status').hidden = solo;
      $('player-leave').title = solo ? 'Back to library' : 'Leave movie night';
      $('player-leave').setAttribute('aria-label', $('player-leave').title);
      $('player-status').dataset.phase = phase; $('player-status-label').textContent = status;
      $('player-warning').textContent = warning; $('player-warning').hidden = !warning;
      show(next);
    },
  };
}
