const PLAYER_RESPONSE_PATH = '/youtubei/v1/player';
const TRACK_LOUDNESS_KEY = 'trackAbsoluteLoudnessLkfs';
const LOUDNESS_DB_KEY = 'loudnessDb';
const PERCEPTUAL_LOUDNESS_KEY = 'perceptualLoudnessDb';
// Far below every loudness target, so the player's gain calculation clamps
// to 1 instead of attenuating the track.
const FULL_TRACK_LOUDNESS = -1000;
const MIN_GAIN = 0.0001;
const CUSTOM_MIN_PERCENT = 1;
const CUSTOM_MAX_PERCENT = 100;

export type VolumeLevelMode = 'yt' | 'medium' | 'full' | 'custom';

export interface VolumeLevelSettings {
  mode: VolumeLevelMode;
  customPercent: number;
}

export const DEFAULT_VOLUME_LEVEL_SETTINGS: VolumeLevelSettings = {
  mode: 'medium',
  customPercent: 92,
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const readNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

const clampGain = (gain: number): number => {
  if (!Number.isFinite(gain)) return 1;
  return Math.min(1, Math.max(MIN_GAIN, gain));
};

const clampPercent = (value: unknown, fallback: number): number => {
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  const clamped = Math.min(
    CUSTOM_MAX_PERCENT,
    Math.max(CUSTOM_MIN_PERCENT, numeric),
  );
  return Math.round(clamped * 10) / 10;
};

const parseConfig = (raw: unknown) => {
  const record = isRecord(raw) ? raw : undefined;
  const rawMode = record?.mode;
  const mode: VolumeLevelMode =
    rawMode === 'yt' ||
    rawMode === 'medium' ||
    rawMode === 'full' ||
    rawMode === 'custom'
      ? rawMode
      : DEFAULT_VOLUME_LEVEL_SETTINGS.mode;
  const customPercent = clampPercent(
    record?.customPercent,
    DEFAULT_VOLUME_LEVEL_SETTINGS.customPercent,
  );
  return {
    enabled: record?.enabled !== false,
    settings: { mode, customPercent } satisfies VolumeLevelSettings,
  };
};

let settings: VolumeLevelSettings = { ...DEFAULT_VOLUME_LEVEL_SETTINGS };
let pluginEnabled = true;
// Gain multiplier the current track's player response was built for.
let currentNativeGain = 1;
let currentBakedGain = 1;
// Live correction for changing the setting without reloading the track.
let liveScale = 1;
let initialized = false;
let fetchInstalled = false;
let initializedVolumeWrapper = false;

type VolumeAccessors = {
  get: (element: HTMLMediaElement) => number;
  set: (element: HTMLMediaElement, value: number) => void;
};

let nativeVolume: VolumeAccessors | undefined;
const logicalVolumes = new WeakMap<HTMLMediaElement, number>();
const trackedElements = new WeakSet<HTMLMediaElement>();
const trackedVolumeRefs = new Set<WeakRef<HTMLMediaElement>>();

const getAudioConfig = (
  value: unknown,
): Record<string, unknown> | undefined => {
  if (!isRecord(value)) return undefined;
  const playerConfig = value.playerConfig;
  if (!isRecord(playerConfig)) return undefined;
  return isRecord(playerConfig.audioConfig)
    ? playerConfig.audioConfig
    : undefined;
};

const findFirstNumber = (value: unknown, key: string): number | undefined => {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findFirstNumber(item, key);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (!isRecord(value)) return undefined;
  if (Object.hasOwn(value, key)) {
    const number = readNumber(value[key]);
    if (number !== undefined) return number;
  }
  for (const child of Object.values(value)) {
    if (isRecord(child) || Array.isArray(child)) {
      const found = findFirstNumber(child, key);
      if (found !== undefined) return found;
    }
  }
  return undefined;
};

const estimateNativeGain = (data: unknown): number => {
  const audioConfig = getAudioConfig(data);
  const trackLooking =
    readNumber(audioConfig?.[TRACK_LOUDNESS_KEY]) ??
    findFirstNumber(data, TRACK_LOUDNESS_KEY);
  const target = readNumber(audioConfig?.['loudnessTargetLkfs']);

  if (trackLooking !== undefined) {
    const attenuationDb =
      target === undefined ? 0 : Math.min(target - trackLooking, 0);
    return clampGain(10 ** (attenuationDb / 20));
  }

  const loudnessDb =
    readNumber(audioConfig?.[LOUDNESS_DB_KEY]) ??
    findFirstNumber(data, LOUDNESS_DB_KEY);
  if (loudnessDb !== undefined) {
    return clampGain(10 ** (-loudnessDb / 20));
  }

  return 1;
};

const gainForMode = (mode: VolumeLevelMode, nativeGain: number): number => {
  switch (mode) {
    case 'yt': {
      return clampGain(nativeGain);
    }
    case 'medium': {
      return clampGain((nativeGain + 1) / 2);
    }
    case 'full': {
      return 1;
    }
    case 'custom': {
      return clampGain(settings.customPercent / 100);
    }
  }
};

const effectiveMode = (): VolumeLevelMode =>
  pluginEnabled ? settings.mode : 'full';

const rewriteLoudnessFields = (
  value: unknown,
  trackLoudness: number,
  loudnessDb: number,
): boolean => {
  if (Array.isArray(value)) {
    let changed = false;
    for (const item of value) {
      if (rewriteLoudnessFields(item, trackLoudness, loudnessDb)) {
        changed = true;
      }
    }
    return changed;
  }
  if (!isRecord(value)) return false;

  let changed = false;
  if (Object.hasOwn(value, TRACK_LOUDNESS_KEY)) {
    value[TRACK_LOUDNESS_KEY] = trackLoudness;
    changed = true;
  }
  if (Object.hasOwn(value, LOUDNESS_DB_KEY)) {
    value[LOUDNESS_DB_KEY] = loudnessDb;
    changed = true;
  }
  if (Object.hasOwn(value, PERCEPTUAL_LOUDNESS_KEY)) {
    value[PERCEPTUAL_LOUDNESS_KEY] = 0;
    changed = true;
  }
  for (const child of Object.values(value)) {
    if (rewriteLoudnessFields(child, trackLoudness, loudnessDb)) {
      changed = true;
    }
  }
  return changed;
};

const disableStatefulNormalization = (data: unknown): boolean => {
  const audioConfig = getAudioConfig(data);
  if (!audioConfig || !isRecord(audioConfig.loudnessNormalizationConfig)) {
    return false;
  }
  const normalization = audioConfig.loudnessNormalizationConfig;
  if (normalization.applyStatefulNormalization !== true) return false;
  normalization.applyStatefulNormalization = false;
  return true;
};

const rewriteLoudnessForGain = (data: unknown, gain: number): boolean => {
  if (gain >= 0.999999) {
    const changed = rewriteLoudnessFields(data, FULL_TRACK_LOUDNESS, 0);
    const statefulChanged = disableStatefulNormalization(data);
    return changed || statefulChanged;
  }

  const attenuationDb = -20 * Math.log10(gain);
  const loudnessOffset = -attenuationDb;
  const audioConfig = getAudioConfig(data);
  let target = readNumber(audioConfig?.['loudnessTargetLkfs']);
  let targetChanged = false;
  if (target === undefined && audioConfig) {
    target = 0;
    audioConfig['loudnessTargetLkfs'] = target;
    targetChanged = true;
  }
  const trackLoudness = (target ?? 0) - loudnessOffset;
  const changed = rewriteLoudnessFields(data, trackLoudness, attenuationDb);
  const statefulChanged = disableStatefulNormalization(data);
  return changed || targetChanged || statefulChanged;
};

const trackElement = (element: HTMLMediaElement) => {
  if (trackedElements.has(element)) return;
  trackedElements.add(element);
  trackedVolumeRefs.add(new WeakRef(element));
};

const applyScale = (scale: number) => {
  liveScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
  if (!nativeVolume || typeof document === 'undefined') return;

  // Media elements that never had their volume set still need the level.
  for (const element of document.querySelectorAll<HTMLMediaElement>(
    'video, audio',
  )) {
    if (logicalVolumes.has(element)) continue;
    const current = readNumber(nativeVolume.get(element));
    if (current !== undefined) {
      logicalVolumes.set(element, current);
      trackElement(element);
    }
  }

  for (const reference of [...trackedVolumeRefs]) {
    const element = reference.deref();
    if (!element) {
      trackedVolumeRefs.delete(reference);
      continue;
    }
    const logical = logicalVolumes.get(element);
    if (logical === undefined) continue;
    const actual = Math.min(1, Math.max(0, logical * liveScale));
    nativeVolume.set(element, actual);
  }
};

const updateLiveScale = () => {
  const desired = gainForMode(effectiveMode(), currentNativeGain);
  const scale = currentBakedGain > 0 ? desired / currentBakedGain : 1;
  applyScale(scale);
};

const processPlayerResponse = (data: unknown): boolean => {
  const nativeGain = estimateNativeGain(data);
  const mode = effectiveMode();
  const desired = gainForMode(mode, nativeGain);
  const rewritten =
    mode === 'yt' ? false : rewriteLoudnessForGain(data, desired);

  currentNativeGain = nativeGain;
  if (mode === 'yt') {
    currentBakedGain = nativeGain;
    applyScale(1);
  } else if (rewritten) {
    currentBakedGain = desired;
    applyScale(1);
  } else {
    currentBakedGain = 1;
    applyScale(desired);
  }
  return rewritten;
};

const installVolumeWrapper = () => {
  if (initializedVolumeWrapper) return;
  const descriptor = Object.getOwnPropertyDescriptor(
    HTMLMediaElement.prototype,
    'volume',
  );
  if (!descriptor?.get || !descriptor?.set) return;

  const protoDescriptor = descriptor;
  const nativeGet = (element: HTMLMediaElement) =>
    protoDescriptor.get!.call(element) as number;
  const nativeSet = (element: HTMLMediaElement, value: number) => {
    protoDescriptor.set!.call(element, value);
  };
  nativeVolume = { get: nativeGet, set: nativeSet };

  Object.defineProperty(HTMLMediaElement.prototype, 'volume', {
    configurable: descriptor.configurable,
    enumerable: descriptor.enumerable,
    get(this: HTMLMediaElement) {
      const logical = logicalVolumes.get(this);
      return logical === undefined ? nativeGet(this) : logical;
    },
    set(this: HTMLMediaElement, value: number) {
      if (!(value >= 0 && value <= 1)) {
        nativeSet(this, value);
        return;
      }
      logicalVolumes.set(this, value);
      trackElement(this);
      nativeSet(this, value * liveScale);
    },
  });
  initializedVolumeWrapper = true;
};

const installFetchInterceptor = () => {
  if (fetchInstalled) return;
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
      if (!processPlayerResponse(data)) return response;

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
  fetchInstalled = true;
};

export const applyVolumeLevelConfig = (rawConfig: unknown) => {
  const parsed = parseConfig(rawConfig);
  settings = parsed.settings;
  pluginEnabled = parsed.enabled;
  updateLiveScale();
};

/**
 * Installs the player response loudness handling and the live volume scale.
 * Called before page scripts so the first track already uses the saved level.
 */
export const installVolumeNormalization = (rawConfig?: unknown) => {
  if (initialized) {
    applyVolumeLevelConfig(rawConfig);
    return;
  }
  initialized = true;
  const parsed = parseConfig(rawConfig);
  settings = parsed.settings;
  pluginEnabled = parsed.enabled;
  installVolumeWrapper();
  installFetchInterceptor();
  updateLiveScale();
};
