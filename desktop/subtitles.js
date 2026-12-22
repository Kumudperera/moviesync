import { readFile, readdir } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';

const MAX_BYTES = 10 * 1024 * 1024;

// Turns an .srt or .vtt file into the WebVTT text a <track> element accepts.
export function toVtt(bytes) {
  let text;
  if (bytes[0] === 0xff && bytes[1] === 0xfe) text = new TextDecoder('utf-16le').decode(bytes);
  else {
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch { text = new TextDecoder('windows-1252').decode(bytes); } // Common for older .srt files.
  }
  text = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (/^WEBVTT/.test(text)) return text;
  return `WEBVTT\n\n${text
    .replace(/^\s*(\d+:\d{2}:\d{2})[,.](\d{3})\s*-->\s*(\d+:\d{2}:\d{2})[,.](\d{3}).*$/gm, '$1.$2 --> $3.$4')
    .replace(/\{\\[^}]*\}/g, '') // Positioning codes such as {\an8}.
    .replace(/<\/?font[^>]*>/gi, '')}`;
}

function label(suffix, languages) {
  const code = suffix.split(/[._-]/).find((part) => /^[a-z]{2,3}$/i.test(part));
  if (!code) return { language: '', label: suffix || 'Subtitles' };
  let name;
  try { name = languages.of(code.toLowerCase()); } catch { /* Not a language code. */ }
  return { language: name ? code.toLowerCase() : '', label: name || suffix };
}

// Finds "Movie.srt", "Movie.en.srt" and so on beside "Movie.mkv".
export async function findSubtitles(movie) {
  const base = basename(movie, extname(movie)).toLowerCase();
  const languages = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' });
  const found = [];
  const entries = await readdir(dirname(movie), { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const extension = extname(entry.name);
    if (!entry.isFile() || !['.srt', '.vtt'].includes(extension.toLowerCase())) continue;
    const name = basename(entry.name, extension);
    if (!name.toLowerCase().startsWith(base)) continue;
    const suffix = name.slice(base.length);
    if (suffix && !/^[._-]/.test(suffix)) continue;
    found.push({ file: join(dirname(movie), entry.name), ...label(suffix.slice(1), languages) });
  }
  return found.sort((a, b) => a.label.localeCompare(b.label)).slice(0, 50);
}

export async function readSubtitles(file) {
  const bytes = await readFile(file);
  if (bytes.length > MAX_BYTES) throw new Error('Subtitle file is too large.');
  return toVtt(bytes);
}
