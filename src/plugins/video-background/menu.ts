import { t } from '@/i18n';

import { type VideoBackgroundConfig } from './types';

import type { MenuTemplate } from '@/menu';
import type { MenuContext } from '@/types/contexts';

const dimOptions = [30, 45, 55, 60, 75] as const;
const blurOptions = [0, 4, 6, 8, 16, 24] as const;
const panelDimOptions = [0, 10, 20, 30, 45, 60, 75] as const;
const panelBlurOptions = [0, 4, 8, 12, 16, 24, 32, 40] as const;
const fitOptions = [
  { value: 'cover', label: 'cover' },
  { value: 'contain', label: 'contain' },
  { value: 'fill', label: 'fill' },
] as const;

export const menu = async ({
  getConfig,
  setConfig,
}: MenuContext<VideoBackgroundConfig>): Promise<MenuTemplate> => {
  const config = await getConfig();

  return [
    {
      label: t('plugins.video-background.menu.active'),
      type: 'checkbox',
      checked: config.active,
      click(item) {
        setConfig({ active: item.checked });
      },
    },
    {
      label: t('plugins.video-background.menu.only-player-page'),
      type: 'checkbox',
      checked: config.onlyOnPlayerPage,
      click(item) {
        setConfig({ onlyOnPlayerPage: item.checked });
      },
    },
    {
      label: t('plugins.video-background.menu.fit.label'),
      submenu: fitOptions.map((option) => ({
        label: t(`plugins.video-background.menu.fit.submenu.${option.label}`),
        type: 'radio' as const,
        checked: config.fit === option.value,
        click() {
          setConfig({ fit: option.value });
        },
      })),
    },
    {
      label: t('plugins.video-background.menu.dim.label'),
      submenu: dimOptions.map((dim) => ({
        label: t('plugins.video-background.menu.dim.submenu.percent', {
          percent: dim,
        }),
        type: 'radio' as const,
        checked: config.dim === dim,
        click() {
          setConfig({ dim });
        },
      })),
    },
    {
      label: t('plugins.video-background.menu.blur.label'),
      submenu: blurOptions.map((blur) => ({
        label: t('plugins.video-background.menu.blur.submenu.pixels', {
          pixels: blur,
        }),
        type: 'radio' as const,
        checked: config.blur === blur,
        click() {
          setConfig({ blur });
        },
      })),
    },
    {
      label: t('plugins.video-background.menu.panels.side.label'),
      submenu: [
        {
          label: t('plugins.video-background.menu.panels.side.dim.label'),
          submenu: panelDimOptions.map((percent) => ({
            label: t(
              'plugins.video-background.menu.panels.side.dim.submenu.percent',
              { percent },
            ),
            type: 'radio' as const,
            checked: config.sidePanelDim === percent,
            click() {
              setConfig({ sidePanelDim: percent });
            },
          })),
        },
        {
          label: t('plugins.video-background.menu.panels.side.blur.label'),
          submenu: panelBlurOptions.map((pixels) => ({
            label: t(
              'plugins.video-background.menu.panels.side.blur.submenu.pixels',
              { pixels },
            ),
            type: 'radio' as const,
            checked: config.sidePanelBlur === pixels,
            click() {
              setConfig({ sidePanelBlur: pixels });
            },
          })),
        },
      ],
    },
    {
      label: t('plugins.video-background.menu.panels.top.label'),
      submenu: [
        {
          label: t('plugins.video-background.menu.panels.top.dim.label'),
          submenu: panelDimOptions.map((percent) => ({
            label: t(
              'plugins.video-background.menu.panels.top.dim.submenu.percent',
              { percent },
            ),
            type: 'radio' as const,
            checked: config.topPanelDim === percent,
            click() {
              setConfig({ topPanelDim: percent });
            },
          })),
        },
        {
          label: t('plugins.video-background.menu.panels.top.blur.label'),
          submenu: panelBlurOptions.map((pixels) => ({
            label: t(
              'plugins.video-background.menu.panels.top.blur.submenu.pixels',
              { pixels },
            ),
            type: 'radio' as const,
            checked: config.topPanelBlur === pixels,
            click() {
              setConfig({ topPanelBlur: pixels });
            },
          })),
        },
      ],
    },
    {
      label: t('plugins.video-background.menu.panels.bottom.label'),
      submenu: [
        {
          label: t('plugins.video-background.menu.panels.bottom.dim.label'),
          submenu: panelDimOptions.map((percent) => ({
            label: t(
              'plugins.video-background.menu.panels.bottom.dim.submenu.percent',
              { percent },
            ),
            type: 'radio' as const,
            checked: config.bottomPanelDim === percent,
            click() {
              setConfig({ bottomPanelDim: percent });
            },
          })),
        },
        {
          label: t('plugins.video-background.menu.panels.bottom.blur.label'),
          submenu: panelBlurOptions.map((pixels) => ({
            label: t(
              'plugins.video-background.menu.panels.bottom.blur.submenu.pixels',
              { pixels },
            ),
            type: 'radio' as const,
            checked: config.bottomPanelBlur === pixels,
            click() {
              setConfig({ bottomPanelBlur: pixels });
            },
          })),
        },
      ],
    },
  ];
};
