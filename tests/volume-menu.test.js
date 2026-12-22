/* oxlint-disable typescript/no-unsafe-assignment, typescript/no-unsafe-call, typescript/no-unsafe-member-access, typescript/no-unsafe-return */
import fs from 'node:fs';
import path from 'node:path';

import { _electron as electron, expect, test } from '@playwright/test';

process.env.NODE_ENV = 'test';
test.setTimeout(240_000);

const appPath = path.resolve(import.meta.dirname, '..');
const profilePath = path.join(
  process.env.TEMP ?? 'C:\\Users\\Bashev\\AppData\\Local\\Temp',
  'opencode',
  'pear-volume-menu-test',
);
const VIDEO_URL = 'https://music.youtube.com/watch?v=OWDcn7hl16A';

const options = [
  'Нормализация YouTube Music',
  'Средне (по умолчанию)',
  'Полная громкость',
  'Своё значение (92%)',
];

const acceptConsent = async (page) => {
  for (let i = 0; i < 4; i++) {
    const button = page
      .locator("form[action='https://consent.youtube.com/save'] button")
      .first();
    if (await button.isVisible().catch(() => false)) {
      await button.click().catch(() => {});
      await page.waitForTimeout(1200);
    } else break;
  }
};

const openVolumeMenu = async (page) => {
  await page.mouse.move(200, 10);
  await page.waitForTimeout(200);
  const modeVisible = await page
    .getByText('Режим громкости', { exact: true })
    .first()
    .isVisible()
    .catch(() => false);
  if (modeVisible) return;
  const volumeVisible = await page
    .getByText('Уровень громкости', { exact: true })
    .first()
    .isVisible()
    .catch(() => false);
  if (!volumeVisible) {
    await page
      .getByText('Плагины', { exact: true })
      .first()
      .click({ force: true });
    await page.waitForTimeout(400);
  }
  await page
    .getByText('Уровень громкости', { exact: true })
    .first()
    .hover({ force: true });
  await page.waitForTimeout(500);
  await page
    .getByText('Режим громкости', { exact: true })
    .first()
    .hover({ force: true });
  await page.waitForTimeout(500);
};

const expectMenuItems = async (page) => {
  const labels = await page.evaluate(() =>
    [...document.querySelectorAll('ul[data-ytmd-sub-panel] li span')].map(
      (span) => span.textContent?.trim(),
    ),
  );
  for (const option of options) {
    expect(labels).toContain(option);
  }
};

const measureRms = (page) =>
  page.evaluate(async () => {
    const { audioContext, audioSource } = window.peardAudio;
    if (!window.__testAnalyser) {
      window.__testAnalyser = audioContext.createAnalyser();
      window.__testAnalyser.fftSize = 2048;
      window.__testAnalyser.smoothingTimeConstant = 0;
      audioSource.connect(window.__testAnalyser);
      await audioContext.resume().catch(() => {});
    }
    const analyser = window.__testAnalyser;
    const buffer = new Float32Array(analyser.fftSize);
    const video = document.querySelector('video');
    const api = document.querySelector('#movie_player');
    api.seekTo(35, true);
    if (video.paused) {
      api.playVideo?.();
      await video.play().catch(() => {});
    }
    for (let i = 0; i < 80; i++) {
      if (!video.paused && video.currentTime >= 36) break;
      if (video.paused) api.playVideo?.();
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const values = [];
    const started = performance.now();
    while (performance.now() - started < 2000) {
      await new Promise((resolve) => setTimeout(resolve, 40));
      analyser.getFloatTimeDomainData(buffer);
      let sum = 0;
      for (const value of buffer) sum += value * value;
      values.push(Math.sqrt(sum / buffer.length));
    }
    return values.reduce((sum, value) => sum + value, 0) / values.length;
  });

test('volume menu keeps options and applies YT normalization', async () => {
  fs.rmSync(profilePath, { recursive: true, force: true });
  fs.mkdirSync(profilePath, { recursive: true });
  fs.writeFileSync(
    path.join(profilePath, 'config.json'),
    JSON.stringify(
      {
        'window-size': { width: 1280, height: 800 },
        'options': {
          language: 'ru',
          autoUpdates: false,
          resumeOnStart: false,
          appVisible: true,
          tray: false,
          hideMenu: false,
          autoResetAppCache: false,
        },
        'plugins': {
          'in-app-menu': { enabled: true, hideDOMWindowControls: false },
        },
        '__internal__': {
          migrations: {
            completedRanges: [
              '>=1.7.0',
              '>=1.11.0',
              '>=1.12.0',
              '>=1.13.0',
              '>=1.14.0',
              '>=1.17.0',
              '>=1.20.0',
              '>=2.1.0',
              '>=2.1.3',
              '>=3.0.0',
              '>=3.3.0',
              '>=3.10.0',
              '>=3.12.0',
              '>=3.12.1',
            ],
            version: '3.12.1',
          },
        },
      },
      null,
      2,
    ),
  );

  const app = await electron.launch({
    cwd: appPath,
    args: [
      appPath,
      `--user-data-dir=${profilePath}`,
      '--no-sandbox',
      '--whitelisted-ips=',
      '--autoplay-policy=no-user-gesture-required',
    ],
    env: { ...process.env, NODE_ENV: 'development' },
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(5000);

  try {
    await page.waitForLoadState('domcontentloaded');
    await page.waitForTimeout(3000);
    await acceptConsent(page);
    await page.waitForTimeout(2000);

    let hasPlayer = false;
    for (let attempt = 0; attempt < 5 && !hasPlayer; attempt++) {
      await page.goto(VIDEO_URL, {
        waitUntil: 'domcontentloaded',
        timeout: 90_000,
      });
      await page.waitForTimeout(4000);
      await acceptConsent(page);
      for (let wait = 0; wait < 40; wait++) {
        hasPlayer =
          page.url().includes('/watch') &&
          (await page.locator('ytmusic-player-bar').count()) > 0;
        if (hasPlayer) break;
        await page.waitForTimeout(1000);
      }
    }
    expect(hasPlayer).toBe(true);
    await page.waitForTimeout(10_000);

    await page.evaluate(() => {
      const api = document.querySelector('#movie_player');
      api?.playVideo?.();
      document
        .querySelector('video')
        ?.play?.()
        .catch(() => {});
    });
    for (let i = 0; i < 50; i++) {
      const state = await page.evaluate(() => {
        const video = document.querySelector('video');
        return {
          paused: video?.paused ?? true,
          readyState: video?.readyState ?? 0,
          volume: video?.volume ?? 0,
        };
      });
      if (!state.paused && state.readyState >= 2 && state.volume > 0) break;
      if (state.paused) {
        await page.evaluate(() =>
          document.querySelector('#movie_player')?.playVideo?.(),
        );
      }
      await page.waitForTimeout(400);
    }

    const mediumRms = await measureRms(page);

    await openVolumeMenu(page);
    await expectMenuItems(page);
    await page
      .getByText('Нормализация YouTube Music', { exact: true })
      .first()
      .click({ force: true });
    await page.waitForTimeout(800);

    const configAfterYt = await page.evaluate(
      () => window.mainConfig.plugins.getPlugins()['volume-level'],
    );
    expect(configAfterYt?.mode).toBe('yt');

    await openVolumeMenu(page);
    await expectMenuItems(page);
    const checkedInMenu = await page.evaluate(async () => {
      const menu = await window.ipcRenderer.invoke('get-menu');
      const find = (items, label) => {
        for (const item of items ?? []) {
          if (item.label === label) return item;
          const found = find(item.submenu?.items, label);
          if (found) return found;
        }
        return null;
      };
      return find(menu?.items, 'Нормализация YouTube Music')?.checked ?? null;
    });
    expect(checkedInMenu).toBe(true);

    const ytRms = await measureRms(page);
    expect(ytRms).toBeLessThan(mediumRms * 0.96);

    await openVolumeMenu(page);
    await page
      .getByText('Средне (по умолчанию)', { exact: true })
      .first()
      .click({ force: true });
    await page.waitForTimeout(800);
    await openVolumeMenu(page);
    await expectMenuItems(page);
    const mediumAgainRms = await measureRms(page);
    expect(mediumAgainRms).toBeGreaterThan(ytRms * 1.04);

    await openVolumeMenu(page);
    await page
      .getByText('Полная громкость', { exact: true })
      .first()
      .click({ force: true });
    await page.waitForTimeout(800);
    await openVolumeMenu(page);
    await expectMenuItems(page);
    const fullRms = await measureRms(page);
    expect(fullRms).toBeGreaterThan(mediumAgainRms * 1.04);
  } finally {
    await app.close();
  }
});
