import { t } from '@/i18n';
import { createPlugin } from '@/utils';

import { forceVideoMode } from './toggle';

import type { MusicPlayer } from '@/types/music-player';

export type CinemodeConfig = {
  enabled: boolean;
};

type CinemodeRenderer = {
  api: MusicPlayer | null;
  dataHandler: (() => void) | null;
  video: HTMLVideoElement | null;
  timers: ReturnType<typeof setTimeout>[];
  schedule: () => void;
  apply: () => void;
};

const RETRY_DELAYS = [0, 350, 900, 1800, 3000];

export default createPlugin<unknown, unknown, CinemodeRenderer, CinemodeConfig>(
  {
    name: () => t('plugins.cinemode.name'),
    description: () => t('plugins.cinemode.description'),
    restartNeeded: false,
    config: {
      enabled: true,
    },

    renderer: {
      api: null,
      dataHandler: null,
      video: null,
      timers: [],

      onPlayerApiReady(api) {
        this.api = api;

        this.dataHandler = () => {
          this.schedule();
        };
        document.addEventListener('videodatachange', this.dataHandler);

        this.video = document.querySelector<HTMLVideoElement>('video');
        this.video?.addEventListener('peard:src-changed', this.dataHandler);

        this.schedule();
      },

      stop() {
        if (this.dataHandler) {
          document.removeEventListener('videodatachange', this.dataHandler);
          this.video?.removeEventListener(
            'peard:src-changed',
            this.dataHandler,
          );
        }

        for (const timer of this.timers) {
          clearTimeout(timer);
        }
        this.timers = [];
        this.dataHandler = null;
        this.video = null;
        this.api = null;
      },

      schedule() {
        for (const timer of this.timers) {
          clearTimeout(timer);
        }
        this.timers = [];

        const details = this.api?.getPlayerResponse()?.videoDetails;
        if (!details || details.musicVideoType === 'MUSIC_VIDEO_TYPE_ATV') {
          return;
        }

        for (const delay of RETRY_DELAYS) {
          this.timers.push(
            setTimeout(() => {
              this.apply();
            }, delay),
          );
        }
      },

      apply() {
        forceVideoMode();
      },
    },
  },
);
