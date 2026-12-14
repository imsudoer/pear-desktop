/**
 * Selects the player's native "Video" mode when the current item has one.
 * The native switch is disabled until a plugin marks the player as having
 * an A/V switcher, so enable it first.
 */
export function forceVideoMode(): boolean {
  // video-toggle draws its own A/V switch in custom mode. Forcing the native
  // one here makes YouTube Music apply both layouts and shrinks the video.
  if (
    document.body.classList.contains('video-toggle-custom-mode') ||
    document.body.classList.contains('video-toggle-force-hide')
  ) {
    return true;
  }

  const avToggle = document.querySelector('ytmusic-av-toggle');
  if (!avToggle) {
    return false;
  }

  if (avToggle.hasAttribute('toggle-disabled')) {
    document
      .querySelector('ytmusic-player-page')
      ?.setAttribute('has-av-switcher', '');
    document
      .querySelector('ytmusic-player')
      ?.setAttribute('has-av-switcher', '');
    avToggle.removeAttribute('toggle-disabled');
  }

  if (!avToggle.hasAttribute('selected-item-has-video')) {
    return true;
  }

  const videoButton = avToggle.querySelector<HTMLButtonElement>(
    'button.video-button',
  );
  if (!videoButton || videoButton.getAttribute('aria-pressed') === 'true') {
    return true;
  }

  videoButton.click();
  return true;
}
