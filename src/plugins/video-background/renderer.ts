import { t } from '@/i18n';
import { createAddToToastAction } from '@/plugins/utils/renderer';
import { waitForElement } from '@/utils/wait-for-element';

import type { VideoBackgroundConfig } from './types';
import type { RendererContext } from '@/types/contexts';
import type { MusicPlayer } from '@/types/music-player';
import type { AppElement } from '@/types/queue';

const BODY_CLASS = 'ytmd-video-bg-active';
const VISIBLE_CLASS = 'ytmd-video-background-visible';
const TOGGLE_ID = 'ytmd-video-background-toggle';
const LAYER_ID = 'ytmd-video-background';
const MAX_CANVAS_WIDTH = 1920;
const TARGET_FPS = 30;
const KEN_BURNS_SCALE = 0.03;
const KEN_BURNS_CYCLE_MS = 40000;
const KEN_BURNS_FPS = 20;
const TRACK_TRANSITION_MS = 500;
const TRACK_TRANSITION_ZOOM = 0.04;
const ACCENT_SAMPLE_MS = 1000;

// Picks a vivid colour out of a small frame sample, pushes it away from grey
// and lifts it so it still reads on the dark chrome. Returns "r g b".
const accentFromPixels = (data: Uint8ClampedArray): string | null => {
  let weightSum = 0;
  let red = 0;
  let green = 0;
  let blue = 0;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const value = max / 255;
    const saturation = max === 0 ? 0 : (max - min) / max;
    if (value < 0.18 || saturation < 0.25) {
      continue;
    }
    const weight = saturation * value;
    red += r * weight;
    green += g * weight;
    blue += b * weight;
    weightSum += weight;
  }
  if (weightSum < 4) {
    return null;
  }
  red /= weightSum;
  green /= weightSum;
  blue /= weightSum;

  const average = (red + green + blue) / 3;
  const pushed = [red, green, blue].map((channel) => {
    const offset = (channel - average) * 1.4;
    const value = average + offset;
    return Math.max(0, Math.min(255, value));
  });
  const peak = Math.max(...pushed);
  if (peak <= 0) {
    return null;
  }
  const scale = peak < 200 ? 220 / peak : 1;
  const channels = pushed.map((channel) =>
    Math.round(Math.min(255, channel * scale)),
  );
  return channels.join(' ');
};

type VideoFrameVideo = HTMLVideoElement & {
  requestVideoFrameCallback?: (
    callback: (now: number, metadata: unknown) => void,
  ) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

const getVideo = (): VideoFrameVideo | null =>
  document.querySelector<VideoFrameVideo>('video.html5-main-video') ??
  document.querySelector<VideoFrameVideo>('video');

export class VideoBackgroundRenderer {
  config: VideoBackgroundConfig | null = null;
  api: MusicPlayer | null = null;
  setConfig:
    | ((
        config: Partial<Omit<VideoBackgroundConfig, 'enabled'>>,
      ) => Promise<void> | void)
    | null = null;

  layer: HTMLDivElement | null = null;
  canvas: HTMLCanvasElement | null = null;
  context: CanvasRenderingContext2D | null = null;
  button: HTMLElement | null = null;
  video: VideoFrameVideo | null = null;

  isActive = false;
  stopped = false;
  drawErrorLogged = false;

  frameHandle = 0;
  rafHandle = 0;
  lastDrawAt = 0;
  frameCallback: ((now: number) => void) | null = null;
  kenBurnsHandle = 0;
  kenBurnsStartedAt = 0;
  kenBurnsZoom = 1;
  previousFrame: HTMLCanvasElement | null = null;
  previousFrameContext: CanvasRenderingContext2D | null = null;
  transitionStartedAt = 0;
  transitionRafHandle = 0;
  transitionHandler: (() => void) | null = null;
  accentCanvas: HTMLCanvasElement | null = null;
  accentContext: CanvasRenderingContext2D | null = null;
  accentSampledAt = 0;
  accentColor: string | null = null;

  resizeHandler: (() => void) | null = null;
  playbackHandler: (() => void) | null = null;
  pauseHandler: (() => void) | null = null;
  dataHandler: (() => void) | null = null;
  observer: MutationObserver | null = null;
  backdropObserver: MutationObserver | null = null;
  ticker: ReturnType<typeof setInterval> | null = null;
  savedSurfaceStyles = new Map<HTMLElement, string>();

  async start({ getConfig }: RendererContext<VideoBackgroundConfig>) {
    this.stopped = false;
    this.config = await getConfig();

    this.mountLayer();
    this.applyConfig();

    (window as unknown as Record<string, unknown>).__videoBackgroundDebug =
      () => {
        const progress = this.transitionProgress(performance.now());
        const transitionAmount = progress >= 0 ? 1 - progress : 0;
        const settleScale = TRACK_TRANSITION_ZOOM * transitionAmount;
        return {
          active: this.isActive,
          paused: this.video?.paused ?? null,
          zoom: Number(this.kenBurnsZoom.toFixed(4)),
          kenBurnsRunning: this.kenBurnsHandle > 0,
          transitionActive: progress >= 0,
          transitionZoom: Number((1 + settleScale).toFixed(4)),
          accent: this.accentColor,
          reducedMotion: window.matchMedia('(prefers-reduced-motion: reduce)')
            .matches,
        };
      };
  }

  async onPlayerApiReady(
    api: MusicPlayer,
    { getConfig, setConfig }: RendererContext<VideoBackgroundConfig>,
  ) {
    this.api = api;
    this.setConfig = setConfig;
    this.config = await getConfig();

    if (!this.button) {
      this.button = this.createButton();
    }

    this.applyConfig();
    this.bindEvents();
    await this.mountButton();
    this.refresh();
  }

  onConfigChange(newConfig: VideoBackgroundConfig) {
    this.config = newConfig;
    this.applyConfig();
  }

  stop() {
    this.stopped = true;
    this.stopDrawing();
    this.stopKenBurns();

    if (this.dataHandler) {
      document.removeEventListener('videodatachange', this.dataHandler);
    }
    if (this.video) {
      if (this.dataHandler) {
        this.video.removeEventListener('peard:src-changed', this.dataHandler);
      }
      if (this.transitionHandler) {
        this.video.removeEventListener(
          'peard:src-changed',
          this.transitionHandler,
        );
      }
      if (this.playbackHandler) {
        this.video.removeEventListener('play', this.playbackHandler);
        this.video.removeEventListener('seeked', this.playbackHandler);
        this.video.removeEventListener('loadeddata', this.playbackHandler);
      }
      if (this.pauseHandler) {
        this.video.removeEventListener('pause', this.pauseHandler);
      }
    }
    if (this.resizeHandler) {
      window.removeEventListener('resize', this.resizeHandler);
    }

    this.observer?.disconnect();
    this.backdropObserver?.disconnect();
    if (this.ticker) {
      clearInterval(this.ticker);
    }

    this.button?.remove();
    this.layer?.remove();
    this.clearPanelSurfaces();
    delete (window as unknown as Record<string, unknown>)
      .__videoBackgroundDebug;
    document.body.classList.remove(BODY_CLASS);
    document.documentElement.classList.remove(BODY_CLASS);
    for (const property of [
      '--ytmd-video-bg-side-dim',
      '--ytmd-video-bg-side-blur',
      '--ytmd-video-bg-top-dim',
      '--ytmd-video-bg-top-blur',
      '--ytmd-video-bg-bottom-dim',
      '--ytmd-video-bg-bottom-blur',
    ]) {
      document.body.style.removeProperty(property);
    }

    this.config = null;
    this.api = null;
    this.setConfig = null;
    this.layer = null;
    this.canvas = null;
    this.context = null;
    this.button = null;
    this.video = null;
    this.isActive = false;
    this.frameCallback = null;
    this.resizeHandler = null;
    this.playbackHandler = null;
    this.transitionHandler = null;
    this.previousFrame = null;
    this.previousFrameContext = null;
    this.transitionStartedAt = 0;
    this.applyAccent(null);
    this.accentCanvas = null;
    this.accentContext = null;
    this.accentSampledAt = 0;
    this.dataHandler = null;
    this.observer = null;
    this.backdropObserver = null;
    this.ticker = null;
  }

  private mountLayer() {
    if (this.layer || !document.body) {
      return;
    }

    const layer = document.createElement('div');
    layer.id = LAYER_ID;

    const canvas = document.createElement('canvas');
    const scrim = document.createElement('div');
    scrim.className = 'ytmd-video-background-scrim';
    layer.append(canvas, scrim);

    document.body.prepend(layer);

    this.layer = layer;
    this.canvas = canvas;
    this.context = canvas.getContext('2d', {
      alpha: false,
      desynchronized: true,
    });
  }

  private bindEvents() {
    this.video = getVideo();

    this.dataHandler = () => {
      this.refresh();
    };
    this.playbackHandler = () => {
      this.stopKenBurns();
      if (!this.isActive) {
        return;
      }
      this.drawFrame();
      this.startDrawing();
    };
    this.pauseHandler = () => {
      this.startKenBurns();
    };
    this.transitionHandler = () => {
      this.captureTransitionFrame();
    };
    this.resizeHandler = () => {
      this.resizeCanvas();
    };

    document.addEventListener('videodatachange', this.dataHandler);
    this.video?.addEventListener('peard:src-changed', this.dataHandler);
    this.video?.addEventListener('peard:src-changed', this.transitionHandler);
    this.video?.addEventListener('play', this.playbackHandler);
    this.video?.addEventListener('seeked', this.playbackHandler);
    this.video?.addEventListener('loadeddata', this.playbackHandler);
    this.video?.addEventListener('pause', this.pauseHandler);

    window.addEventListener('resize', this.resizeHandler);

    this.observer = new MutationObserver(() => {
      this.refresh();
    });
    const appLayout = document.querySelector('ytmusic-app-layout');
    if (appLayout) {
      this.observer.observe(appLayout, {
        attributeFilter: ['player-page-open', 'player-ui-state'],
      });
    }
    const playerPage = document.querySelector('#player-page');
    if (playerPage) {
      this.observer.observe(playerPage, { attributes: true });
    }

    this.backdropObserver = new MutationObserver(() => {
      this.containOverlayBackdrops();
    });
    this.backdropObserver.observe(document.body, { childList: true });
    this.containOverlayBackdrops();

    this.ticker = setInterval(() => {
      this.refresh();
    }, 1500);
  }

  // YTM puts its modal backdrop on <body> at z-index 102 while dialogs live
  // inside the app. The video layer needs a stacking context on ytmusic-app,
  // which would trap those dialogs below the backdrop and swallow clicks.
  private containOverlayBackdrops() {
    const container = document.querySelector('ytmusic-popup-container');
    if (!container) {
      return;
    }

    for (const backdrop of document.querySelectorAll(
      'body > tp-yt-iron-overlay-backdrop',
    )) {
      if (backdrop.parentElement !== container) {
        container.append(backdrop);
      }
    }
  }

  private async mountButton() {
    const rightControls = await waitForElement<HTMLElement>(
      '.right-controls-buttons',
      {
        maxRetry: 240,
        retryInterval: 250,
      },
    );

    if (this.stopped || !this.button || this.button.parentElement) {
      return;
    }

    // Keep the host volume button first: its slider opens to the left of it.
    const volume = rightControls.querySelector<HTMLElement>(
      'yt-icon-button.volume',
    );
    if (volume) {
      volume.after(this.button);
    } else {
      rightControls.prepend(this.button);
    }
    this.updateButton(this.hasVideoClip());
  }

  private createButton(): HTMLElement {
    const button = document.createElement('yt-icon-button');
    button.id = TOGGLE_ID;
    button.className =
      'ytmd-video-background-toggle style-scope ytmusic-player-bar';
    button.setAttribute('aria-disabled', 'false');
    button.setAttribute('aria-pressed', 'false');
    button.setAttribute('role', 'button');
    button.setAttribute('tabindex', '0');
    button.innerHTML = `
      <span class="yt-icon-shape style-scope yt-icon yt-spec-icon-shape">
        <div style="width: 100%; height: 100%; display: block; fill: currentcolor;">
          <svg
            class="style-scope yt-icon"
            preserveAspectRatio="xMidYMid meet"
            style="pointer-events: none; display: block; width: 100%; height: 100%;"
            viewBox="0 0 24 24"
          >
            <g class="style-scope yt-icon">
              <path
                class="style-scope yt-icon"
                d="M17 10.5V7c0-.55-.45-1-1-1H4c-.55 0-1 .45-1 1v10c0 .55.45 1 1 1h12c.55 0 1-.45 1-1v-3.5l4 4v-11l-4 4z"
              ></path>
            </g>
          </svg>
        </div>
      </span>
    `;

    button.addEventListener('click', (event) => {
      event.stopPropagation();
      this.toggle();
    });
    button.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      this.toggle();
    });

    return button;
  }

  private applyConfig() {
    const config = this.config;
    if (!config) {
      return;
    }

    if (this.layer) {
      this.layer.style.setProperty(
        '--ytmd-video-background-dim',
        String(config.dim / 100),
      );
      this.layer.style.setProperty(
        '--ytmd-video-background-blur',
        `${config.blur}px`,
      );
    }

    const sideDim = Math.min(100, Math.max(0, config.sidePanelDim)) / 100;
    const topDim = Math.min(100, Math.max(0, config.topPanelDim)) / 100;
    const bottomDim = Math.min(100, Math.max(0, config.bottomPanelDim)) / 100;
    document.body.style.setProperty(
      '--ytmd-video-bg-side-dim',
      String(sideDim),
    );
    document.body.style.setProperty(
      '--ytmd-video-bg-side-blur',
      `${Math.max(0, config.sidePanelBlur)}px`,
    );
    document.body.style.setProperty('--ytmd-video-bg-top-dim', String(topDim));
    document.body.style.setProperty(
      '--ytmd-video-bg-top-blur',
      `${Math.min(40, Math.max(0, config.topPanelBlur))}px`,
    );
    document.body.style.setProperty(
      '--ytmd-video-bg-bottom-dim',
      String(bottomDim),
    );
    document.body.style.setProperty(
      '--ytmd-video-bg-bottom-blur',
      `${Math.min(40, Math.max(0, config.bottomPanelBlur))}px`,
    );

    this.resizeCanvas();
    this.refresh();

    if (this.isActive) {
      this.applyPanelSurfaces();
      this.drawFrame();
    }
  }

  private applyPanelSurfaces() {
    const config = this.config;
    if (!config) {
      return;
    }

    const surfaces = [
      {
        selector: '#nav-bar-background',
        alpha: Math.min(100, Math.max(0, config.topPanelDim)) / 100,
        blur: Math.min(40, Math.max(0, config.topPanelBlur)),
      },
      {
        selector: '#player-bar-background',
        alpha: Math.min(100, Math.max(0, config.bottomPanelDim)) / 100,
        blur: Math.min(40, Math.max(0, config.bottomPanelBlur)),
      },
      {
        selector: 'ytmusic-player-bar',
        alpha: Math.min(100, Math.max(0, config.bottomPanelDim)) / 100,
        blur: Math.min(40, Math.max(0, config.bottomPanelBlur)),
      },
      {
        selector: '#guide-wrapper',
        alpha: Math.min(100, Math.max(0, config.sidePanelDim)) / 100,
        blur: Math.min(40, Math.max(0, config.sidePanelBlur)),
      },
      {
        selector: '#mini-guide-background',
        alpha: Math.min(100, Math.max(0, config.sidePanelDim)) / 100,
        blur: Math.min(40, Math.max(0, config.sidePanelBlur)),
      },
    ];

    for (const { selector, alpha, blur } of surfaces) {
      const element = document.querySelector<HTMLElement>(selector);
      if (!element) {
        continue;
      }

      if (!this.savedSurfaceStyles.has(element)) {
        this.savedSurfaceStyles.set(
          element,
          element.getAttribute('style') ?? '',
        );
      }

      element.style.setProperty(
        'background',
        `rgb(0 0 0 / ${alpha})`,
        'important',
      );
      element.style.setProperty(
        'backdrop-filter',
        `blur(${blur}px)`,
        'important',
      );
    }
  }

  private clearPanelSurfaces() {
    for (const [element, style] of this.savedSurfaceStyles) {
      if (style) {
        element.setAttribute('style', style);
      } else {
        element.removeAttribute('style');
      }
    }
    this.savedSurfaceStyles.clear();
  }

  private refresh() {
    if (this.stopped || !this.config) {
      return;
    }

    const hasClip = this.hasVideoClip();
    this.updateButton(hasClip);

    const shouldShow =
      this.config.active &&
      hasClip &&
      (!this.config.onlyOnPlayerPage || this.isPlayerPageOpen());

    this.setActive(shouldShow);
  }

  private updateButton(hasClip: boolean) {
    const button = this.button;
    if (!button) {
      return;
    }

    const pressed = hasClip && this.config?.active === true;
    const label = !hasClip
      ? t('plugins.video-background.button.no-video')
      : pressed
        ? t('plugins.video-background.button.on')
        : t('plugins.video-background.button.off');

    button.setAttribute('aria-pressed', String(pressed));
    button.setAttribute('aria-disabled', String(!hasClip));
    button.classList.toggle('ytmd-video-background-toggle-disabled', !hasClip);
    button.setAttribute('aria-label', label);
    button.title = label;
  }

  private hasVideoClip(): boolean {
    const details = this.api?.getPlayerResponse()?.videoDetails;
    if (!details) {
      return false;
    }

    return details.musicVideoType !== 'MUSIC_VIDEO_TYPE_ATV';
  }

  private isPlayerPageOpen(): boolean {
    const appLayout = document.querySelector('ytmusic-app-layout');
    if (appLayout?.hasAttribute('player-page-open')) {
      return true;
    }

    return (
      document.querySelector('#layout')?.hasAttribute('player-page-open') ??
      false
    );
  }

  private toggle() {
    if (!this.hasVideoClip()) {
      const app = document.querySelector<AppElement>('ytmusic-app');
      app?.handleAddToToastAction?.(
        createAddToToastAction(t('plugins.video-background.toast.no-video')),
      );
      return;
    }

    const config = this.config;
    if (!config) {
      return;
    }

    const active = !config.active;
    this.config = { ...config, active };
    Promise.resolve(this.setConfig?.({ active })).catch((error: unknown) => {
      console.error(
        '[video-background] failed to save the toggle state',
        error,
      );
    });
    this.refresh();
  }

  private setActive(active: boolean) {
    if (this.isActive === active) {
      return;
    }

    this.isActive = active;

    if (active) {
      document.body.classList.add(BODY_CLASS);
      document.documentElement.classList.add(BODY_CLASS);
      this.containOverlayBackdrops();
      this.applyPanelSurfaces();
      this.resizeCanvas();
      this.drawFrame();
      this.startDrawing();
      this.startKenBurns();
      return;
    }

    this.layer?.classList.remove(VISIBLE_CLASS);
    this.clearPanelSurfaces();
    this.applyAccent(null);
    this.accentSampledAt = 0;
    document.body.classList.remove(BODY_CLASS);
    document.documentElement.classList.remove(BODY_CLASS);
    this.stopDrawing();
  }

  private resizeCanvas() {
    const canvas = this.canvas;
    if (!canvas) {
      return;
    }

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.max(
      2,
      Math.min(MAX_CANVAS_WIDTH, Math.round(window.innerWidth * dpr)),
    );
    const height = Math.max(
      2,
      Math.round(width * (window.innerHeight / Math.max(1, window.innerWidth))),
    );

    if (canvas.width === width && canvas.height === height) {
      return;
    }

    canvas.width = width;
    canvas.height = height;

    if (this.isActive) {
      this.drawFrame();
    }
  }

  // Keep the last drawn frame so a track change can dissolve from it while
  // the new clip settles from a slight zoom.
  private captureTransitionFrame() {
    const canvas = this.canvas;
    if (!this.isActive || !canvas) {
      return;
    }
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return;
    }
    let previous = this.previousFrame;
    if (!previous || !this.previousFrameContext) {
      previous = document.createElement('canvas');
      previous.width = canvas.width;
      previous.height = canvas.height;
      this.previousFrame = previous;
      this.previousFrameContext = previous.getContext('2d');
    }
    if (previous.width !== canvas.width || previous.height !== canvas.height) {
      previous.width = canvas.width;
      previous.height = canvas.height;
    }
    try {
      this.previousFrameContext?.drawImage(
        canvas,
        0,
        0,
        canvas.width,
        canvas.height,
      );
    } catch {
      return;
    }
    this.transitionStartedAt = performance.now();
  }

  // Eased dissolve progress (0..1), or -1 when no track transition runs.
  private transitionProgress(now: number): number {
    if (this.transitionStartedAt <= 0) {
      return -1;
    }
    const elapsed = now - this.transitionStartedAt;
    if (elapsed >= TRACK_TRANSITION_MS) {
      this.transitionStartedAt = 0;
      return -1;
    }
    const progress = Math.max(0, elapsed / TRACK_TRANSITION_MS);
    const remaining = 1 - progress;
    const remainingSquared = remaining * remaining;
    const remainingCubed = remainingSquared * remaining;
    return 1 - remainingCubed;
  }

  private applyAccent(accent: string | null) {
    if (accent === this.accentColor) {
      return;
    }
    this.accentColor = accent;
    const root = document.documentElement;
    if (!accent) {
      root.style.removeProperty('--ytmd-frame-accent-rgb');
      return;
    }
    root.style.setProperty('--ytmd-frame-accent-rgb', accent);
  }

  // The frame drives the accent colour for the title bar, glow and playhead.
  // Sampling once a second keeps scene changes from making it flicker.
  private sampleAccent(now: number) {
    if (now - this.accentSampledAt < ACCENT_SAMPLE_MS) {
      return;
    }
    this.accentSampledAt = now;
    const canvas = this.canvas;
    if (!canvas) {
      return;
    }
    let sample = this.accentCanvas;
    if (!sample) {
      sample = document.createElement('canvas');
      sample.width = 32;
      sample.height = 18;
      this.accentCanvas = sample;
      this.accentContext = sample.getContext('2d', {
        willReadFrequently: true,
      });
    }
    const sampleContext = this.accentContext;
    if (!sampleContext) {
      return;
    }
    try {
      sampleContext.drawImage(canvas, 0, 0, sample.width, sample.height);
      const pixels = sampleContext.getImageData(
        0,
        0,
        sample.width,
        sample.height,
      ).data;
      this.applyAccent(accentFromPixels(pixels));
    } catch {
      // A frame that cannot be read keeps the previous accent.
    }
  }

  private requestTransitionFrame() {
    if (this.transitionRafHandle || !this.isActive) {
      return;
    }
    this.transitionRafHandle = requestAnimationFrame(() => {
      this.transitionRafHandle = 0;
      if (this.isActive) {
        this.drawFrame();
      }
    });
  }

  private drawFrame(): boolean {
    const canvas = this.canvas;
    const context = this.context;
    const video = this.video;

    if (!canvas || !context || !video) {
      return false;
    }
    if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
      return false;
    }

    const canvasWidth = canvas.width;
    const canvasHeight = canvas.height;
    const videoWidth = video.videoWidth;
    const videoHeight = video.videoHeight;
    const fit = this.config?.fit ?? 'cover';

    try {
      context.fillStyle = '#000';
      context.fillRect(0, 0, canvasWidth, canvasHeight);

      const transition = this.transitionProgress(performance.now());
      const transitionAmount = transition >= 0 ? 1 - transition : 0;
      const settleScale = TRACK_TRANSITION_ZOOM * transitionAmount;
      const settle = 1 + settleScale;
      const zoom = this.kenBurnsZoom * settle;
      if (zoom > 1) {
        context.save();
        context.translate(canvasWidth / 2, canvasHeight / 2);
        context.scale(zoom, zoom);
        context.translate(-canvasWidth / 2, -canvasHeight / 2);
      }

      if (fit === 'fill') {
        context.drawImage(
          video,
          0,
          0,
          videoWidth,
          videoHeight,
          0,
          0,
          canvasWidth,
          canvasHeight,
        );
      } else if (fit === 'contain') {
        const scale = Math.min(
          canvasWidth / videoWidth,
          canvasHeight / videoHeight,
        );
        const targetWidth = videoWidth * scale;
        const targetHeight = videoHeight * scale;
        context.drawImage(
          video,
          0,
          0,
          videoWidth,
          videoHeight,
          (canvasWidth - targetWidth) / 2,
          (canvasHeight - targetHeight) / 2,
          targetWidth,
          targetHeight,
        );
      } else {
        const canvasAspect = canvasWidth / canvasHeight;
        const videoAspect = videoWidth / videoHeight;

        let sourceX = 0;
        let sourceY = 0;
        let sourceWidth = videoWidth;
        let sourceHeight = videoHeight;

        if (videoAspect > canvasAspect) {
          sourceWidth = videoHeight * canvasAspect;
          sourceX = (videoWidth - sourceWidth) / 2;
        } else {
          sourceHeight = videoWidth / canvasAspect;
          sourceY = (videoHeight - sourceHeight) / 2;
        }

        context.drawImage(
          video,
          sourceX,
          sourceY,
          sourceWidth,
          sourceHeight,
          0,
          0,
          canvasWidth,
          canvasHeight,
        );
      }

      if (zoom > 1) {
        context.restore();
      }

      if (transition >= 0) {
        const previous = this.previousFrame;
        if (previous) {
          context.save();
          context.globalAlpha = 1 - transition;
          context.drawImage(
            previous,
            0,
            0,
            previous.width,
            previous.height,
            0,
            0,
            canvasWidth,
            canvasHeight,
          );
          context.restore();
        }
        this.requestTransitionFrame();
      }
    } catch (error) {
      if (!this.drawErrorLogged) {
        this.drawErrorLogged = true;
        console.error('[video-background] failed to draw a video frame', error);
      }
      return false;
    }

    this.layer?.classList.add(VISIBLE_CLASS);
    this.sampleAccent(performance.now());

    return true;
  }

  private startDrawing() {
    this.stopDrawing();

    const video = this.video;
    if (!video) {
      return;
    }

    this.frameCallback = (now: number) => {
      this.frameHandle = 0;
      this.rafHandle = 0;

      if (!this.isActive) {
        return;
      }

      if (now - this.lastDrawAt >= 1000 / TARGET_FPS) {
        this.drawFrame();
        this.lastDrawAt = now;
      }

      this.scheduleFrame();
    };

    this.scheduleFrame();
  }

  private scheduleFrame() {
    const video = this.video;
    if (!video || !this.isActive || !this.frameCallback) {
      return;
    }

    if (video.requestVideoFrameCallback) {
      this.frameHandle = video.requestVideoFrameCallback(this.frameCallback);
      return;
    }

    this.rafHandle = requestAnimationFrame(this.frameCallback);
  }

  private stopDrawing() {
    if (this.frameHandle && this.video?.cancelVideoFrameCallback) {
      this.video.cancelVideoFrameCallback(this.frameHandle);
    }
    this.frameHandle = 0;

    if (this.rafHandle) {
      cancelAnimationFrame(this.rafHandle);
    }
    this.rafHandle = 0;

    if (this.transitionRafHandle) {
      cancelAnimationFrame(this.transitionRafHandle);
    }
    this.transitionRafHandle = 0;
  }

  // A paused video never delivers new frames, so the background would sit
  // frozen. Drift the last frame by a few percent instead, easing at both
  // ends of the cycle so the turn-around never snaps.
  private startKenBurns() {
    this.stopKenBurns();
    if (!this.isActive || !this.video?.paused) {
      return;
    }
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return;
    }

    this.kenBurnsStartedAt = performance.now();
    let lastDraw = 0;

    const tick = (now: number) => {
      if (!this.isActive || !this.video?.paused) {
        this.kenBurnsHandle = 0;
        this.kenBurnsZoom = 1;
        return;
      }

      // The preference can flip while the loop runs, so it is re-read here
      // instead of only when the pause starts.
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        this.kenBurnsHandle = 0;
        this.kenBurnsZoom = 1;
        this.drawFrame();
        return;
      }

      if (now - lastDraw >= 1000 / KEN_BURNS_FPS) {
        lastDraw = now;
        const phase =
          ((now - this.kenBurnsStartedAt) % KEN_BURNS_CYCLE_MS) /
          KEN_BURNS_CYCLE_MS;
        const wave = Math.cos(phase * Math.PI * 2);
        const eased = (1 - wave) / 2;
        const zoomOffset = KEN_BURNS_SCALE * eased;
        this.kenBurnsZoom = 1 + zoomOffset;
        this.drawFrame();
      }

      this.kenBurnsHandle = requestAnimationFrame(tick);
    };

    this.kenBurnsHandle = requestAnimationFrame(tick);
  }

  private stopKenBurns() {
    if (this.kenBurnsHandle) {
      cancelAnimationFrame(this.kenBurnsHandle);
    }
    this.kenBurnsHandle = 0;
    this.kenBurnsZoom = 1;
  }
}

export default new VideoBackgroundRenderer();
