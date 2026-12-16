import { waitForElement } from '@/utils/wait-for-element';

import {
  analyseTempo,
  TEMPO_SAMPLE_RATE,
  TEMPO_WINDOW_SECONDS,
  type TempoEstimate,
} from './tempo';

import type { SoundReactiveConfig } from './types';
import type { RendererContext } from '@/types/contexts';

const CANVAS_ID = 'sound-reactive-progress';
const PULSE_ID = 'sound-reactive-pulse';
const BAR_SELECTOR = '#progress-bar';
const TRACK_SELECTOR = '#sliderContainer';
const VIDEO_LAYER_SELECTOR = '#ytmd-video-background';

// Everything below this is felt as the beat; the rest of the mix is melody
const BASS_MAX_HZ = 150;
const ATTACK_MS = 40;
const RELEASE_MS = 180;
const DEFAULT_COLOR = '255, 44, 70';

// The video background publishes a colour from the current frame; the bar
// falls back to the original red when no frame colour is available.
const accentColor = () =>
  document.documentElement.style
    .getPropertyValue('--ytmd-frame-accent-rgb')
    .trim() || DEFAULT_COLOR;

const ENVELOPE_CAPACITY = 2560;
const ENVELOPE_MIN_STEP = 0.004;
const TEMPO_RETRY_MS = 2500;
const FLASH_ATTACK_MS = 18;
const FLASH_DECAY_MS = 40;
const FLASH_VISIBLE_MS = 150;
const FLASH_TAIL = Math.exp(
  -(FLASH_VISIBLE_MS - FLASH_ATTACK_MS) / FLASH_DECAY_MS,
);

type ValueElement = HTMLElement & {
  value?: string | number;
  max?: string | number;
};

type PlayerElement = HTMLElement & {
  getVideoData?: () => {
    video_id?: string;
    title?: string;
    author?: string;
  };
};

type TempoState = TempoEstimate & {
  windowStart: number;
  windowEnd: number;
  estimatedAt: number;
};

type FlashEvent = {
  beat: number;
  gridTime: number;
  at: number;
  mediaTime: number;
};

type TempoStatus = 'idle' | 'collecting' | 'unsure' | 'ready';

let config: SoundReactiveConfig = {
  enabled: true,
  style: 'both',
  source: 'bpm',
  intensity: 1,
  lyricsPulse: true,
};
let analyser: AnalyserNode | undefined;
let bassAnalyser: AnalyserNode | undefined;
let lowpass: BiquadFilterNode | undefined;
let floatBuffer: Float32Array<ArrayBuffer> | undefined;
let sink: GainNode | undefined;
let sourceNode: MediaElementAudioSourceNode | undefined;
let waveform: Uint8Array<ArrayBuffer> | undefined;
let canvas: HTMLCanvasElement | undefined;
let drawing: CanvasRenderingContext2D | null = null;
let bar: ValueElement | undefined;
let pulse: HTMLDivElement | undefined;
let video: HTMLVideoElement | undefined;
let boundVideo: HTMLVideoElement | undefined;
let observer: ResizeObserver | undefined;
let valueObserver: MutationObserver | undefined;
let motionQuery: MediaQueryList | undefined;
let frame: number | undefined;
let started = false;
let bass = 0;
let lastFrameAt = 0;
let cssWidth = 0;
let cssHeight = 0;
let canvasLeft = 0;
let lastWaveHeadX = 0;
let reducedMotion = false;
let listening = false;
let audioEvents = 0;
let lastTarget = 0;
let lyricsRoot: HTMLElement | undefined;

let tempo: TempoState | undefined;
let tempoStatus: TempoStatus = 'idle';
let tempoAttempts = 0;
let tempoDebug = '';
let lastAttemptAt = 0;
let lastTempoMedia = 0;
let beat = 0;
let beatIndex = -1;
let sinceBeatMs = 0;
let nextBeatMs = 0;
let flashCount = 0;
let lastLoggedBeat = Number.NaN;
let flashes: FlashEvent[] = [];
let trackKey = '';

const envelopeTimes = new Float64Array(ENVELOPE_CAPACITY);
const envelopeLevels = new Float32Array(ENVELOPE_CAPACITY);
let envelopeHead = 0;
let envelopeCount = 0;

// Playback clock: follows the media clock, extrapolates between frames and
// slowly corrects, so flash boundaries are not quantised to frame time
let clockMedia = 0;
let clockAt = 0;
let clockRate = 0;
let lastObservedTime = -1;
let lastObservedAt = 0;

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

const trackElement = () =>
  bar?.querySelector(TRACK_SELECTOR) ?? bar ?? undefined;

const resetEnvelope = () => {
  envelopeHead = 0;
  envelopeCount = 0;
  lastTempoMedia = 0;
};

const resetClock = () => {
  clockRate = 0;
  clockMedia = video?.currentTime ?? 0;
  clockAt = 0;
  lastObservedTime = -1;
  lastObservedAt = 0;
};

const resetTempo = () => {
  tempo = undefined;
  tempoStatus = 'idle';
  tempoAttempts = 0;
  tempoDebug = '';
  lastAttemptAt = 0;
  lastTempoMedia = 0;
  beat = 0;
  beatIndex = -1;
  sinceBeatMs = 0;
  nextBeatMs = 0;
  flashCount = 0;
  flashes = [];
  lastLoggedBeat = Number.NaN;
};

const noteTrack = (key: string) => {
  if (!key) return;
  if (!trackKey) {
    trackKey = key;
    return;
  }
  if (key === trackKey) return;
  trackKey = key;
  resetTempo();
  resetEnvelope();
  resetClock();
  updateLyrics(0);
  updatePulse();
  if (config.source === 'bpm' && video && !video.paused) {
    tempoStatus = 'collecting';
  }
};

const currentTrackKey = () => {
  const player = document.querySelector<PlayerElement>('#movie_player');
  const data = player?.getVideoData?.();
  if (!data) return '';
  return data.video_id || `${data.title ?? ''}|${data.author ?? ''}`;
};

const flashShape = (milliseconds: number) => {
  if (milliseconds < 0 || milliseconds >= FLASH_VISIBLE_MS) return 0;
  if (milliseconds < FLASH_ATTACK_MS) {
    const ramp = 0.85 * (milliseconds / FLASH_ATTACK_MS);
    return 0.15 + ramp;
  }
  const raw = Math.exp(-(milliseconds - FLASH_ATTACK_MS) / FLASH_DECAY_MS);
  return Math.max(0, (raw - FLASH_TAIL) / (1 - FLASH_TAIL));
};

// The pulse follows the live bass only in audio mode; in bpm mode it follows
// the grid and stays silent until the excerpt gives a confident tempo
const pulseLevel = () => {
  if (!config.enabled) return 0;
  if (config.source === 'bpm') return tempo ? beat : 0;
  return bass;
};

const syncCanvas = () => {
  if (!canvas || !bar) return;
  const track = trackElement();
  if (!track) return;
  const trackRect = track.getBoundingClientRect();
  const barRect = bar.getBoundingClientRect();
  if (trackRect.width <= 0 || barRect.height <= 0) return;
  const ratio = window.devicePixelRatio || 1;
  canvasLeft = trackRect.left;
  cssWidth = Math.max(1, trackRect.width);
  cssHeight = Math.max(1, barRect.height);
  canvas.style.left = `${canvasLeft}px`;
  canvas.style.top = `${barRect.top}px`;
  canvas.style.width = `${cssWidth}px`;
  canvas.style.height = `${cssHeight}px`;
  canvas.width = Math.round(cssWidth * ratio);
  canvas.height = Math.round(cssHeight * ratio);
  drawing?.setTransform(ratio, 0, 0, ratio, 0, 0);
};

const drawBar = (
  context: CanvasRenderingContext2D,
  played: number,
  centerY: number,
) => {
  const intensity = clamp(config.intensity, 0.5, 2);
  const level = pulseLevel();
  // Live bass scales the progress-bar waveform amplitude; beat timing and glow
  // still follow the active pulse source (grid in bpm mode, bass in audio mode)
  const bassLift = bass * 9;
  const amplitude = (1.5 + bassLift) * intensity;
  context.save();
  context.beginPath();
  if (analyser && waveform && config.style !== 'pulse') {
    analyser.getByteTimeDomainData(waveform);
    const steps = Math.max(2, Math.round(played / 2));
    for (let step = 0; step <= steps; step += 1) {
      const ratio = step / steps;
      const sample = waveform[Math.floor(ratio * (waveform.length - 1))];
      const deviation = ((sample - 128) / 128) * amplitude;
      const x = ratio * played;
      if (step === 0) context.moveTo(x, centerY + deviation);
      else context.lineTo(x, centerY + deviation);
    }
  } else {
    context.moveTo(0, centerY);
    context.lineTo(played, centerY);
  }
  const color = accentColor();
  context.strokeStyle = `rgba(${color}, 0.95)`;
  context.lineWidth = 1.5;
  context.lineJoin = 'round';
  context.lineCap = 'round';
  context.shadowColor = `rgba(${color}, 0.9)`;
  const pulseGlow = level * 12;
  context.shadowBlur = reducedMotion ? 4 : 5 + pulseGlow;
  context.stroke();
  context.restore();

  if (!reducedMotion) {
    const pulseRadius = level * 2.4 * intensity;
    const radius = 2 + pulseRadius;
    const headGlow = level * 14;
    context.save();
    context.beginPath();
    context.arc(played, centerY, radius, 0, Math.PI * 2);
    context.fillStyle = `rgba(${color}, 1)`;
    context.shadowColor = `rgba(${color}, 1)`;
    context.shadowBlur = 8 + headGlow;
    context.fill();
    context.restore();
  }
};

const draw = () => {
  if (!drawing || !canvas || !bar) return;
  const track = trackElement();
  if (track) {
    const trackRect = track.getBoundingClientRect();
    if (
      trackRect.width > 0 &&
      (Math.abs(trackRect.left - canvasLeft) > 0.5 ||
        Math.abs(trackRect.width - cssWidth) > 0.5)
    ) {
      syncCanvas();
    }
  }
  drawing.clearRect(0, 0, cssWidth, cssHeight);
  const knob = bar.querySelector<HTMLElement>('#sliderKnob');
  const knobRect = knob?.getBoundingClientRect();
  let played: number;
  if (knobRect && knobRect.width > 0) {
    // Align directly to the knob centre so the wave head stays locked to the
    // handle even during drags or layout shifts
    const knobHalf = knobRect.width / 2;
    played = clamp(knobRect.left + knobHalf - canvasLeft, 0, cssWidth);
  } else {
    const value = Number(bar.value ?? 0);
    const max = Number(bar.max ?? 0) || 1;
    played = clamp(value / max, 0, 1) * cssWidth;
  }
  lastWaveHeadX = canvasLeft + played;
  if (played <= 0) return;
  drawBar(drawing, played, cssHeight / 2);
};

const updatePulse = () => {
  if (!pulse) return;
  const shown =
    config.enabled && (config.style === 'pulse' || config.style === 'both');
  const level =
    shown && !reducedMotion
      ? clamp(pulseLevel() * 0.55 * config.intensity, 0, 0.65)
      : 0;
  pulse.style.opacity = level.toFixed(3);
};

// The active lyrics line takes the same beat through one CSS variable
const updateLyrics = (level: number) => {
  if (!config.lyricsPulse) {
    lyricsRoot?.style.removeProperty('--ytmd-sound-reactive-beat');
    return;
  }
  if (!lyricsRoot || !lyricsRoot.isConnected) {
    lyricsRoot =
      document.querySelector<HTMLElement>('#synced-lyrics-container') ??
      undefined;
  }
  lyricsRoot?.style.setProperty('--ytmd-sound-reactive-beat', level.toFixed(3));
};

const readBass = (elapsed: number) => {
  if (!bassAnalyser || !floatBuffer) {
    bass = 0;
    return 0;
  }
  // RMS of the low-passed signal: unlike the spectrum it keeps its dynamics
  // instead of pinning the bass bins at full scale on loud masters
  bassAnalyser.getFloatTimeDomainData(floatBuffer);
  let sum = 0;
  for (const value of floatBuffer) sum += value * value;
  const target = clamp(Math.sqrt(sum / floatBuffer.length) * 2.5, 0, 1);
  const scale = target > bass ? ATTACK_MS : RELEASE_MS;
  bass += (target - bass) * (1 - Math.exp(-elapsed / scale));
  return target;
};

const pushEnvelope = (mediaTime: number, level: number) => {
  if (!Number.isFinite(mediaTime) || mediaTime <= 0) return;
  if (envelopeCount > 0) {
    if (mediaTime < lastTempoMedia - 0.1) {
      resetEnvelope();
    } else if (mediaTime - lastTempoMedia < ENVELOPE_MIN_STEP) {
      return;
    }
  }
  envelopeTimes[envelopeHead] = mediaTime;
  envelopeLevels[envelopeHead] = level;
  envelopeHead = (envelopeHead + 1) % ENVELOPE_CAPACITY;
  envelopeCount = Math.min(ENVELOPE_CAPACITY, envelopeCount + 1);
  lastTempoMedia = mediaTime;
};

const buildTempoWindow = () => {
  if (envelopeCount < 10) return null;
  const times: number[] = [];
  const levels: number[] = [];
  for (let index = 0; index < envelopeCount; index += 1) {
    const slot =
      (envelopeHead - envelopeCount + index + ENVELOPE_CAPACITY) %
      ENVELOPE_CAPACITY;
    times.push(envelopeTimes[slot]);
    levels.push(envelopeLevels[slot]);
  }
  const end = times[times.length - 1];
  const start = end - TEMPO_WINDOW_SECONDS;
  if (times[0] > start + 0.05) return null;

  const length = Math.round(TEMPO_WINDOW_SECONDS * TEMPO_SAMPLE_RATE) + 1;
  const values = new Float32Array(length);
  let cursor = 0;
  for (let index = 0; index < length; index += 1) {
    const offset = index / TEMPO_SAMPLE_RATE;
    const time = start + offset;
    while (cursor + 1 < times.length && times[cursor + 1] < time) {
      cursor += 1;
    }
    if (cursor + 1 >= times.length) return null;
    const span = times[cursor + 1] - times[cursor];
    if (span > 0.25) return null;
    if (span <= 0) {
      values[index] = levels[cursor];
      continue;
    }
    const fraction = clamp((time - times[cursor]) / span, 0, 1);
    const lowPart = levels[cursor] * (1 - fraction);
    const highPart = levels[cursor + 1] * fraction;
    values[index] = lowPart + highPart;
  }
  return { values, start, end };
};

const oldestEnvelopeTime = () =>
  envelopeCount > 0
    ? envelopeTimes[
        (envelopeHead - envelopeCount + ENVELOPE_CAPACITY) % ENVELOPE_CAPACITY
      ]
    : 0;

const maybeEstimateTempo = (now: number) => {
  if (config.source !== 'bpm' || tempo || !started) return;
  if (envelopeCount < 10) {
    tempoStatus = 'collecting';
    return;
  }
  if (now - lastAttemptAt < TEMPO_RETRY_MS && tempoAttempts > 0) return;
  if (lastTempoMedia - oldestEnvelopeTime() < TEMPO_WINDOW_SECONDS) {
    tempoStatus = 'collecting';
    return;
  }
  const window = buildTempoWindow();
  if (!window) {
    tempoStatus = 'collecting';
    return;
  }
  lastAttemptAt = now;
  tempoAttempts += 1;
  const analysis = analyseTempo(window.values, window.start, TEMPO_SAMPLE_RATE);
  tempoDebug = analysis.debug;
  if (!analysis.estimate) {
    tempoStatus = 'unsure';
    return;
  }
  tempo = {
    ...analysis.estimate,
    windowStart: window.start,
    windowEnd: window.end,
    estimatedAt: now,
  };
  tempoStatus = 'ready';
  lastLoggedBeat = Number.NaN;
};

const updateClock = (now: number) => {
  if (!video) return { media: 0, observed: 0, playing: false };
  const observed = video.currentTime;
  if (observed !== lastObservedTime) {
    lastObservedTime = observed;
    lastObservedAt = now;
  }
  const playing =
    !video.paused &&
    !video.seeking &&
    !video.ended &&
    video.readyState >= 2 &&
    !document.hidden;
  if (!playing || now - lastObservedAt > 400) {
    clockMedia = observed;
    clockAt = now;
    clockRate = 0;
    return { media: observed, observed, playing: false };
  }
  const rate = video.playbackRate || 1;
  if (clockRate !== rate) {
    clockMedia = observed;
    clockAt = now;
    clockRate = rate;
  }
  const dt = clamp(now - clockAt, 0, 100);
  const deltaSeconds = (dt / 1000) * rate;
  const predicted = clockMedia + deltaSeconds;
  const error = observed - predicted;
  if (Math.abs(error) > 0.12) {
    clockMedia = observed;
    clockAt = now;
    return { media: observed, observed, playing };
  }
  const alpha = 1 - Math.exp(-dt / 150);
  const correction = error * alpha;
  clockMedia = predicted + correction;
  clockAt = now;
  return { media: clockMedia, observed, playing };
};

const gridLevel = (mediaTime: number, now: number) => {
  if (!tempo) {
    beatIndex = -1;
    sinceBeatMs = 0;
    nextBeatMs = 0;
    return 0;
  }
  const raw = (mediaTime - tempo.phase) / tempo.period;
  const index = Math.floor(raw);
  const since = (raw - index) * tempo.period;
  beatIndex = index;
  sinceBeatMs = since * 1000;
  nextBeatMs = (tempo.period - since) * 1000;
  const level = flashShape(since * 1000);
  if (level > 0.02 && index !== lastLoggedBeat) {
    lastLoggedBeat = index;
    flashCount += 1;
    const beatOffset = index * tempo.period;
    flashes.push({
      beat: index,
      gridTime: tempo.phase + beatOffset,
      at: now,
      mediaTime,
    });
    if (flashes.length > 600) flashes.splice(0, flashes.length - 600);
  }
  return level;
};

const shouldRunLoop = () =>
  config.enabled && (!reducedMotion || config.lyricsPulse);

const tick = (now: number) => {
  const elapsed = lastFrameAt === 0 ? 16 : Math.min(64, now - lastFrameAt);
  lastFrameAt = now;
  if (!analyser) attachAudio();
  if (!reducedMotion && !bar?.isConnected) ensureCanvas().catch(() => {});
  if (!boundVideo || !boundVideo.isConnected) bindVideo();

  const target = readBass(elapsed);
  lastTarget = target;
  const time = updateClock(now);
  if (time.playing) {
    if (config.source === 'bpm' && !tempo) {
      const latency = bassAnalyser
        ? bassAnalyser.fftSize / (2 * bassAnalyser.context.sampleRate)
        : 0;
      pushEnvelope(time.media - latency, target);
      maybeEstimateTempo(now);
    }
    beat = config.source === 'bpm' ? gridLevel(time.media, now) : 0;
  } else {
    beat = 0;
  }
  updateLyrics(pulseLevel());
  if (!reducedMotion) {
    draw();
    updatePulse();
  }
  frame = requestAnimationFrame(tick);
};

const startLoop = () => {
  if (frame !== undefined || !shouldRunLoop()) return;
  lastFrameAt = 0;
  frame = requestAnimationFrame(tick);
};

const stopLoop = () => {
  if (frame === undefined) return;
  cancelAnimationFrame(frame);
  frame = undefined;
  bass = 0;
  beat = 0;
  updateLyrics(0);
  updatePulse();
};

const syncRunning = () => {
  if (!started) return;
  bindVideo();
  if (!analyser) attachAudio();
  const playing =
    !!video &&
    !video.paused &&
    !video.seeking &&
    !video.ended &&
    !document.hidden;
  if (playing && shouldRunLoop()) {
    startLoop();
  } else {
    stopLoop();
    draw();
  }
};

const ensureCanvas = async () => {
  if (canvas && bar?.isConnected) return;
  observer?.disconnect();
  observer = undefined;
  valueObserver?.disconnect();
  valueObserver = undefined;
  window.removeEventListener('resize', syncCanvas);
  canvas?.remove();
  canvas = undefined;
  drawing = null;
  bar = await waitForElement<ValueElement>(BAR_SELECTOR);
  if (!bar) return;
  canvas = document.createElement('canvas');
  canvas.id = CANVAS_ID;
  canvas.setAttribute('aria-hidden', 'true');
  document.body.append(canvas);
  drawing = canvas.getContext('2d');
  observer = new ResizeObserver(syncCanvas);
  observer.observe(bar);
  const track = trackElement();
  if (track && track !== bar) observer.observe(track);
  window.addEventListener('resize', syncCanvas);
  valueObserver = new MutationObserver(() => {
    if (frame === undefined || reducedMotion) draw();
  });
  valueObserver.observe(bar, { attributeFilter: ['value', 'immediate-value'] });
  const knob = bar.querySelector<HTMLElement>('#sliderKnob');
  if (knob) valueObserver.observe(knob, { attributeFilter: ['style'] });
  syncCanvas();
};

const ensurePulse = () => {
  if (pulse || !config.enabled) return;
  const layer = document.querySelector(VIDEO_LAYER_SELECTOR);
  if (!layer) return;
  pulse = document.createElement('div');
  pulse.id = PULSE_ID;
  pulse.setAttribute('aria-hidden', 'true');
  layer.append(pulse);
};

const detachAudio = () => {
  sourceNode?.disconnect();
  sourceNode = undefined;
  analyser?.disconnect();
  analyser = undefined;
  bassAnalyser?.disconnect();
  bassAnalyser = undefined;
  lowpass?.disconnect();
  lowpass = undefined;
  sink?.disconnect();
  sink = undefined;
  // The context and the source belong to the app: disconnect only our graph
  floatBuffer = undefined;
  waveform = undefined;
  bass = 0;
};

const attachAudio = () => {
  const player = window.peardAudio;
  if (analyser || !player) return;
  const context = player.audioContext;
  sourceNode = player.audioSource;
  analyser = context.createAnalyser();
  analyser.fftSize = 1024;
  waveform = new Uint8Array(analyser.fftSize);
  lowpass = context.createBiquadFilter();
  lowpass.type = 'lowpass';
  lowpass.frequency.value = BASS_MAX_HZ;
  lowpass.Q.value = 0.8;
  bassAnalyser = context.createAnalyser();
  bassAnalyser.fftSize = 1024;
  bassAnalyser.smoothingTimeConstant = 0;
  floatBuffer = new Float32Array(bassAnalyser.fftSize);
  // A near-silent sink keeps the analysers in the graph; a zero gain is pruned
  // by the audio engine, and the app already plays this source to destination
  sink = context.createGain();
  sink.gain.value = 0.0001;
  sourceNode.connect(analyser);
  analyser.connect(sink);
  sourceNode.connect(lowpass);
  lowpass.connect(bassAnalyser);
  bassAnalyser.connect(sink);
  sink.connect(context.destination);
  context.resume().catch(() => {});
};

const onAudioCanPlay = () => {
  audioEvents += 1;
  attachAudio();
  ensureCanvas().then(() => {
    ensurePulse();
    draw();
    syncRunning();
  });
};

// `start` can run after the app dispatches the first audio event, so the
// player-ready hook subscribes too; the first call wins
const listenForAudio = () => {
  if (listening) return;
  listening = true;
  document.addEventListener('peard:audio-can-play', onAudioCanPlay);
};

const onPlay = () => {
  noteTrack(currentTrackKey());
  resetClock();
  resetEnvelope();
  if (!tempo && config.source === 'bpm') tempoStatus = 'collecting';
  syncRunning();
};

const onPause = () => {
  resetClock();
  resetEnvelope();
  syncRunning();
};

const onSeeked = () => {
  resetClock();
  resetEnvelope();
  lastLoggedBeat = Number.NaN;
  syncRunning();
};

const onSeeking = () => {
  beat = 0;
  resetClock();
  resetEnvelope();
  updateLyrics(0);
  updatePulse();
};

const onSrcChanged = () => {
  noteTrack(currentTrackKey());
};

const onVideoDataChanged = (event: Event) => {
  const data = (
    event as CustomEvent<{
      videoData?: { videoId?: string; title?: string; author?: string };
    }>
  ).detail?.videoData;
  if (!data) return;
  const key = data.videoId || `${data.title ?? ''}|${data.author ?? ''}`;
  noteTrack(key);
};

const bindVideo = () => {
  const current = document.querySelector<HTMLVideoElement>('video');
  if (!current) return;
  if (boundVideo === current) {
    video = current;
    return;
  }
  if (boundVideo) {
    boundVideo.removeEventListener('play', onPlay);
    boundVideo.removeEventListener('pause', onPause);
    boundVideo.removeEventListener('seeked', onSeeked);
    boundVideo.removeEventListener('seeking', onSeeking);
    boundVideo.removeEventListener('emptied', syncRunning);
    boundVideo.removeEventListener('loadedmetadata', onSrcChanged);
    boundVideo.removeEventListener('peard:src-changed', onSrcChanged);
  }
  boundVideo = current;
  video = current;
  current.addEventListener('play', onPlay);
  current.addEventListener('pause', onPause);
  current.addEventListener('seeked', onSeeked);
  current.addEventListener('seeking', onSeeking);
  current.addEventListener('emptied', syncRunning);
  current.addEventListener('loadedmetadata', onSrcChanged);
  current.addEventListener('peard:src-changed', onSrcChanged);
  resetClock();
  resetEnvelope();
  noteTrack(currentTrackKey());
};

const onMotionChange = () => {
  reducedMotion = motionQuery?.matches ?? false;
  if (reducedMotion) {
    updatePulse();
    draw();
  }
  syncRunning();
};

const removeElements = () => {
  observer?.disconnect();
  observer = undefined;
  valueObserver?.disconnect();
  valueObserver = undefined;
  window.removeEventListener('resize', syncCanvas);
  canvas?.remove();
  canvas = undefined;
  drawing = null;
  pulse?.remove();
  pulse = undefined;
  bar = undefined;
  lyricsRoot?.style.removeProperty('--ytmd-sound-reactive-beat');
  lyricsRoot = undefined;
};

export default {
  async start(context: RendererContext<SoundReactiveConfig>) {
    config = await context.getConfig();
    started = true;
    motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    reducedMotion = motionQuery.matches;
    motionQuery.addEventListener('change', onMotionChange);
    listenForAudio();
    bindVideo();
    document.addEventListener('videodatachange', onVideoDataChanged);
    document.addEventListener('visibilitychange', syncRunning);
    await ensureCanvas();
    ensurePulse();
    draw();
    syncRunning();
  },

  stop() {
    started = false;
    stopLoop();
    listening = false;
    document.removeEventListener('peard:audio-can-play', onAudioCanPlay);
    document.removeEventListener('videodatachange', onVideoDataChanged);
    document.removeEventListener('visibilitychange', syncRunning);
    motionQuery?.removeEventListener('change', onMotionChange);
    motionQuery = undefined;
    if (boundVideo) {
      boundVideo.removeEventListener('play', onPlay);
      boundVideo.removeEventListener('pause', onPause);
      boundVideo.removeEventListener('seeked', onSeeked);
      boundVideo.removeEventListener('seeking', onSeeking);
      boundVideo.removeEventListener('emptied', syncRunning);
      boundVideo.removeEventListener('loadedmetadata', onSrcChanged);
      boundVideo.removeEventListener('peard:src-changed', onSrcChanged);
    }
    boundVideo = undefined;
    video = undefined;
    resetTempo();
    resetEnvelope();
    resetClock();
    detachAudio();
    removeElements();
  },

  onPlayerApiReady() {
    listenForAudio();
    bindVideo();
    syncRunning();
  },

  onConfigChange(newConfig: SoundReactiveConfig) {
    const previousSource = config.source;
    config = newConfig;
    if (!config.enabled) {
      stopLoop();
      resetTempo();
      updateLyrics(0);
      removeElements();
      return;
    }
    if (previousSource !== config.source) {
      resetTempo();
      resetEnvelope();
      resetClock();
      if (config.source === 'bpm' && video && !video.paused) {
        tempoStatus = 'collecting';
      }
    }
    ensurePulse();
    ensureCanvas().catch(() => {});
    syncCanvas();
    updateLyrics(config.lyricsPulse ? pulseLevel() : 0);
    draw();
    syncRunning();
  },
};

// The app dispatches `peard:audio-can-play` while it initialises, possibly
// before this plugin's start hook runs, so subscribe as soon as it is imported
listenForAudio();

if (window.electronIs?.dev?.()) {
  (window as unknown as Record<string, unknown>).__soundReactive = () => ({
    audioEvents,
    attached: Boolean(analyser),
    bass: Number(bass.toFixed(3)),
    beat: Number(beat.toFixed(3)),
    bpm: tempo ? Number(tempo.bpm.toFixed(2)) : 0,
    periodMs: tempo ? Number((tempo.period * 1000).toFixed(2)) : 0,
    phaseMs: tempo ? Number((tempo.phase * 1000).toFixed(1)) : 0,
    confident: Boolean(tempo),
    tempoStatus,
    tempoAttempts,
    tempoDebug,
    tempo: tempo
      ? {
          bpm: Number(tempo.bpm.toFixed(3)),
          periodMs: Number((tempo.period * 1000).toFixed(2)),
          phaseMs: Number((tempo.phase * 1000).toFixed(1)),
          confidence: Number(tempo.confidence.toFixed(3)),
          beats: tempo.beats,
          windowStartMs: Number((tempo.windowStart * 1000).toFixed(0)),
          windowEndMs: Number((tempo.windowEnd * 1000).toFixed(0)),
          estimatedAt: Number(tempo.estimatedAt.toFixed(0)),
        }
      : null,
    collectionSeconds:
      envelopeCount > 1
        ? Number((lastTempoMedia - oldestEnvelopeTime()).toFixed(2))
        : 0,
    source: config.source,
    intensity: config.intensity,
    pulse: Number(pulseLevel().toFixed(3)),
    grid: {
      beatIndex,
      sinceBeatMs: Number(sinceBeatMs.toFixed(1)),
      nextBeatMs: Number(nextBeatMs.toFixed(1)),
    },
    flashCount,
    flashes: flashes.slice(-400),
    canvasLeft: Number(canvasLeft.toFixed(2)),
    waveHeadX: Number(lastWaveHeadX.toFixed(2)),
    trackKey,
    currentTime: video ? Number(video.currentTime.toFixed(3)) : -1,
    paused: video?.paused ?? true,
    seeking: video?.seeking ?? false,
    readyState: video?.readyState ?? 0,
    contextState: analyser?.context.state,
    sampleRate: analyser?.context.sampleRate,
    binCount: analyser?.frequencyBinCount,
    peak: floatBuffer ? Math.max(...Array.from(floatBuffer)) : -1,
    wavePeak: waveform ? Math.max(...Array.from(waveform)) : -1,
    level: Number(lastTarget.toFixed(3)),
    muted: video?.muted,
    volume: video?.volume,
    sameElement:
      window.peardAudio?.audioSource.mediaElement ===
      document.querySelector('video'),
    videos: [...document.querySelectorAll('video')].map((element) => ({
      class: element.className,
      currentTime: Number(element.currentTime.toFixed(1)),
      paused: element.paused,
      muted: element.muted,
      volume: element.volume,
    })),
  });
  (window as unknown as Record<string, unknown>).__soundReactiveNodes = () => ({
    analyser,
    sink,
  });
}
