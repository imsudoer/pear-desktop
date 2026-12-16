import prompt from 'custom-electron-prompt';

import { t } from '@/i18n';
import promptOptions from '@/providers/prompt-options';

import { type PlayerModesConfig } from './types';

import type { MenuTemplate } from '@/menu';
import type { MenuContext } from '@/types/contexts';

export const menu = async ({
  window,
  getConfig,
  setConfig,
}: MenuContext<PlayerModesConfig>): Promise<MenuTemplate> => {
  const config = await getConfig();

  return [
    {
      label: t('plugins.player-modes.menu.clean'),
      type: 'checkbox',
      checked: config.cleanMode,
      click(item) {
        setConfig({ cleanMode: item.checked });
      },
    },
    {
      label: t('plugins.player-modes.menu.karaoke'),
      type: 'checkbox',
      checked: config.karaokeMode,
      click(item) {
        setConfig({ karaokeMode: item.checked });
      },
    },
    {
      label: t('plugins.player-modes.menu.karaoke-effects'),
      async click() {
        const current = await getConfig();
        const res = await prompt(
          {
            title: t('plugins.player-modes.prompt.karaoke-effects.title'),
            type: 'multiInput',
            multiInputOptions: [
              {
                label: t('plugins.player-modes.prompt.karaoke-effects.bounce'),
                value: current.karaokeBounce ?? 4,
                inputAttrs: {
                  type: 'number',
                  required: true,
                  min: '0',
                  max: '12',
                  step: '0.5',
                },
              },
              {
                label: t('plugins.player-modes.prompt.karaoke-effects.glow'),
                value: current.karaokeGlow ?? 3,
                inputAttrs: {
                  type: 'number',
                  required: true,
                  min: '0',
                  max: '8',
                  step: '0.25',
                },
              },
              {
                label: t('plugins.player-modes.prompt.karaoke-effects.pulse'),
                value: current.karaokePulse ?? 1.4,
                inputAttrs: {
                  type: 'number',
                  required: true,
                  min: '0',
                  max: '4',
                  step: '0.1',
                },
              },
            ],
            resizable: true,
            height: 360,
            ...promptOptions(),
          },
          window,
        ).catch(console.error);

        if (!res) {
          return;
        }

        const bounce = Number(res[0]);
        const glow = Number(res[1]);
        const pulse = Number(res[2]);
        setConfig({
          karaokeBounce: Number.isFinite(bounce)
            ? Math.min(12, Math.max(0, bounce))
            : (current.karaokeBounce ?? 4),
          karaokeGlow: Number.isFinite(glow)
            ? Math.min(8, Math.max(0, glow))
            : (current.karaokeGlow ?? 3),
          karaokePulse: Number.isFinite(pulse)
            ? Math.min(4, Math.max(0, pulse))
            : (current.karaokePulse ?? 1.4),
        });
      },
    },
    {
      type: 'separator',
    },
    {
      label: t('plugins.player-modes.menu.clean-hides-title-bar'),
      type: 'checkbox',
      checked: config.cleanHidesTitleBar,
      click(item) {
        setConfig({ cleanHidesTitleBar: item.checked });
      },
    },
  ];
};
