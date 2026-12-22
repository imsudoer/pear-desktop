import type { VolumeLevelMode } from '@/utils/volume-normalization';

export interface VolumeLevelConfig {
  enabled: boolean;
  mode: VolumeLevelMode;
  /** Output level in percent of the player's unnormalized volume. */
  customPercent: number;
}
