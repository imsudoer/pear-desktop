import { t } from '@/i18n';
import { createPlugin } from '@/utils';

import { menu } from './menu';
import renderer, { type VideoBackgroundRenderer } from './renderer';
import style from './style.css?inline';

import type { VideoBackgroundConfig } from './types';

export default createPlugin<
  unknown,
  unknown,
  VideoBackgroundRenderer,
  VideoBackgroundConfig
>({
  name: () => t('plugins.video-background.name'),
  description: () => t('plugins.video-background.description'),
  restartNeeded: false,
  config: {
    enabled: true,
    active: true,
    onlyOnPlayerPage: true,
    fit: 'cover',
    dim: 55,
    blur: 6,
    sidePanelDim: 0,
    sidePanelBlur: 0,
    topPanelDim: 45,
    topPanelBlur: 24,
    bottomPanelDim: 45,
    bottomPanelBlur: 24,
  },
  stylesheets: [style],
  menu,
  renderer,
  backend: {
    async start({ window }) {
      if (process.platform !== 'win32') {
        return;
      }

      const applyTitleBar = () => {
        try {
          window.setTitleBarOverlay({
            color: '#0f0f0f',
            symbolColor: '#ffffff',
            height: Math.floor(32 * window.webContents.getZoomFactor()),
          });
        } catch (error) {
          console.warn('[video-background] cannot theme the title bar', error);
        }
      };

      try {
        const { nativeTheme } = await import('electron');
        nativeTheme.themeSource = 'dark';
      } catch (error) {
        console.warn('[video-background] cannot set the native theme', error);
      }

      applyTitleBar();
      // The app resets the overlay colour on every dom-ready.
      window.webContents.on('dom-ready', applyTitleBar);
    },
  },
});
