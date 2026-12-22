import { t } from '@/i18n';
import { createPlugin } from '@/utils';
import { DEFAULT_VOLUME_LEVEL_SETTINGS } from '@/utils/volume-normalization';

import { menu } from './menu';
import renderer from './renderer';

import type { VolumeLevelConfig } from './types';

export default createPlugin<unknown, unknown, unknown, VolumeLevelConfig>({
  name: () => t('plugins.volume-level.name'),
  description: () => t('plugins.volume-level.description'),
  restartNeeded: false,
  config: {
    enabled: true,
    ...DEFAULT_VOLUME_LEVEL_SETTINGS,
  },
  menu,
  renderer,
});
