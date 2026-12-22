const PLAYER_RESPONSE_PATH = '/youtubei/v1/player';
const TRACK_LOUDNESS_KEY = 'trackAbsoluteLoudnessLkfs';
const LOUDNESS_DB_KEY = 'loudnessDb';
const PERCEPTUAL_LOUDNESS_KEY = 'perceptualLoudnessDb';
// The player normalizes loud tracks towards loudnessTargetLkfs. A track
// loudness well below that target makes its gain calculation resolve to 1,
// so the slider volume reaches the media element without attenuation.
const NORMALIZATION_FREE_TRACK_LOUDNESS = -1000;

const neutralizeLoudness = (value: unknown): boolean => {
  if (Array.isArray(value)) {
    let changed = false;
    for (const item of value) {
      if (neutralizeLoudness(item)) changed = true;
    }
    return changed;
  }

  if (!value || typeof value !== 'object') return false;

  const record = value as Record<string, unknown>;
  let changed = false;

  if (Object.hasOwn(record, TRACK_LOUDNESS_KEY)) {
    record[TRACK_LOUDNESS_KEY] = NORMALIZATION_FREE_TRACK_LOUDNESS;
    changed = true;
  }

  if (Object.hasOwn(record, LOUDNESS_DB_KEY)) {
    record[LOUDNESS_DB_KEY] = 0;
    changed = true;
  }

  if (Object.hasOwn(record, PERCEPTUAL_LOUDNESS_KEY)) {
    record[PERCEPTUAL_LOUDNESS_KEY] = 0;
    changed = true;
  }

  for (const child of Object.values(record)) {
    if (neutralizeLoudness(child)) changed = true;
  }

  return changed;
};

/**
 * YouTube Music applies per-track loudness normalization to the media
 * element's volume, using loudness fields from the player response. Clear
 * those fields before the player sees them so the user volume is used as is.
 */
export const disableVolumeNormalization = () => {
  const nativeFetch = globalThis.fetch;

  globalThis.fetch = async (input, init) => {
    const response = await nativeFetch.call(globalThis, input, init);
    const url = input instanceof Request ? input.url : String(input);

    let pathname: string;
    try {
      pathname = new URL(url, globalThis.location.href).pathname;
    } catch {
      return response;
    }

    if (!pathname.endsWith(PLAYER_RESPONSE_PATH)) return response;

    try {
      const data: unknown = JSON.parse(await response.clone().text());
      if (!neutralizeLoudness(data)) return response;

      const headers = new Headers(response.headers);
      headers.delete('content-length');
      headers.delete('content-encoding');

      const sanitized = new Response(JSON.stringify(data), {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
      Object.defineProperty(sanitized, 'url', { value: response.url });
      return sanitized;
    } catch {
      return response;
    }
  };
};
