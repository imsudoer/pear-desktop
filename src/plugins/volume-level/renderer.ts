import { applyVolumeLevelConfig } from '@/utils/volume-normalization';

import type { VolumeLevelConfig } from './types';
import type { RendererContext } from '@/types/contexts';

export default {
  async start({ getConfig }: RendererContext<VolumeLevelConfig>) {
    applyVolumeLevelConfig(await getConfig());
  },
  onConfigChange(config: VolumeLevelConfig) {
    applyVolumeLevelConfig(config);
  },
  stop() {
    applyVolumeLevelConfig({ enabled: false });
  },
};
