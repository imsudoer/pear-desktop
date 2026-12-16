export interface PlayerModesConfig {
  enabled: boolean;
  /** Hides the top chrome and collapses the player bar to its progress line. */
  cleanMode: boolean;
  /** Turns the track page into a full-width lyrics screen. */
  karaokeMode: boolean;
  /** Also hides the in-app-menu title bar while clean mode is on. */
  cleanHidesTitleBar: boolean;
  /** Karaoke active-line bounce amplitude in px. */
  karaokeBounce: number;
  /** Karaoke active-line glow radius in rem. */
  karaokeGlow: number;
  /** Multiplier for the beat pulse of the karaoke line. */
  karaokePulse: number;
}
