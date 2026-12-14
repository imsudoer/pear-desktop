export type VideoBackgroundFit = 'cover' | 'contain' | 'fill';

export interface VideoBackgroundConfig {
  enabled: boolean;
  /** User toggle, kept across restarts. */
  active: boolean;
  /** Show the background only while the track page is open. */
  onlyOnPlayerPage: boolean;
  /** How the video fills the window. */
  fit: VideoBackgroundFit;
  /** Black overlay strength, 0-100. */
  dim: number;
  /** CSS blur radius in pixels. */
  blur: number;
  /** Extra dimming on the left guide, 0-100. */
  sidePanelDim: number;
  /** Extra backdrop blur on the left guide, in pixels. */
  sidePanelBlur: number;
  /** Extra dimming on the top bar, 0-100. */
  topPanelDim: number;
  /** Extra backdrop blur on the top bar, in pixels. */
  topPanelBlur: number;
  /** Extra dimming on the bottom player bar, 0-100. */
  bottomPanelDim: number;
  /** Extra backdrop blur on the bottom player bar, in pixels. */
  bottomPanelBlur: number;
}
