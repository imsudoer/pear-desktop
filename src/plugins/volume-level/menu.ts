import prompt from 'custom-electron-prompt';

import { t } from '@/i18n';
import promptOptions from '@/providers/prompt-options';

import type { VolumeLevelConfig } from './types';
import type { MenuTemplate } from '@/menu';
import type { MenuContext } from '@/types/contexts';

const presetModes = ['yt', 'medium', 'full'] as const;

const formatPercent = (percent: number) =>
  Number(percent.toFixed(1)).toString();

export const menu = async ({
  window,
  getConfig,
  setConfig,
  refresh,
}: MenuContext<VolumeLevelConfig>): Promise<MenuTemplate> => {
  const config = await getConfig();

  const save = async (patch: Partial<Omit<VolumeLevelConfig, 'enabled'>>) => {
    await setConfig(patch);
    await refresh();
  };

  return [
    {
      label: t('plugins.volume-level.menu.mode.label'),
      submenu: [
        ...presetModes.map((mode) => ({
          label: t(`plugins.volume-level.menu.mode.submenu.${mode}`),
          type: 'radio' as const,
          checked: config.mode === mode,
          click() {
            return save({ mode });
          },
        })),
        { type: 'separator' },
        {
          label: t('plugins.volume-level.menu.mode.submenu.custom', {
            percent: formatPercent(config.customPercent),
          }),
          type: 'radio' as const,
          checked: config.mode === 'custom',
          async click() {
            const current = await getConfig();
            const result = await prompt(
              {
                title: t('plugins.volume-level.prompt.custom.title'),
                label: t('plugins.volume-level.prompt.custom.label'),
                value: formatPercent(current.customPercent),
                type: 'input',
                inputAttrs: {
                  type: 'number',
                  min: '1',
                  max: '100',
                  step: '0.5',
                  required: true,
                },
                width: 430,
                ...promptOptions(),
              },
              window,
            ).catch(console.error);

            if (typeof result !== 'string') return;

            const numeric = Number(result.replace(',', '.'));
            if (!Number.isFinite(numeric)) return;

            const customPercent =
              Math.round(Math.min(100, Math.max(1, numeric)) * 10) / 10;
            await save({ mode: 'custom', customPercent });
          },
        },
      ],
    },
  ];
};
