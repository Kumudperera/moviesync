export const MAX_MESSAGE_BYTES = 8192;
export const finite = (value) => typeof value === 'number' && Number.isFinite(value);

export function validPlayback(value) {
  return value && typeof value.playing === 'boolean' && finite(value.position)
    && value.position >= 0 && value.position <= 7 * 24 * 3600;
}

export function validMedia(value) {
  return value && finite(value.duration) && value.duration > 0
    && Number.isSafeInteger(value.size) && value.size > 0;
}

export function positionAt(state, now) {
  return Math.max(0, state.position + (state.playing ? Math.max(0, now - state.updatedAt) / 1000 : 0));
}

export function mediaMismatch(a, b) {
  return a.size !== b.size || Math.abs(a.duration - b.duration) > 1;
}
