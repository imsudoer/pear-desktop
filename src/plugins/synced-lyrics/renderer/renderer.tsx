import {
  createEffect,
  createSignal,
  onCleanup,
  onMount,
  runWithOwner,
  Show,
  untrack,
} from 'solid-js';
import { type VirtualizerHandle, VList } from 'virtua/solid';

import {
  ErrorDisplay,
  LoadingKaomoji,
  NotFoundKaomoji,
  SyncedLine,
  PlainLyrics,
} from './components';
import { LyricsPicker } from './components/LyricsPicker';
import { reactiveOwner } from './reactive-root';
import { currentLyrics } from './store';
import { selectors } from './utils';

import type { LineLyrics, SyncedLyricsPluginConfig } from '../types';

export const [isVisible, setIsVisible] = createSignal<boolean>(false);
export const [config, setConfig] =
  createSignal<SyncedLyricsPluginConfig | null>(null);

runWithOwner(reactiveOwner, () => {
  createEffect(() => {
    if (!config()?.enabled) return;
    const root = document.documentElement;
    const textAnimation = config()?.textAnimation ?? 'focus';
    root.classList.toggle('ytmd-text-cinematic', textAnimation === 'cinematic');
    root.classList.toggle('ytmd-text-kinetic', textAnimation === 'kinetic');

    // Set the line effect
    switch (config()?.lineEffect) {
      case 'fancy':
        root.style.setProperty('--lyrics-font-size', '3rem');
        root.style.setProperty('--lyrics-line-height', '1.333');
        root.style.setProperty('--lyrics-width', '100%');
        root.style.setProperty('--lyrics-padding', '2rem');
        root.style.setProperty(
          '--lyrics-animations',
          'lyrics-glow var(--lyrics-glow-duration) forwards, lyrics-wobble var(--lyrics-wobble-duration) forwards',
        );

        root.style.setProperty('--lyrics-inactive-font-weight', '700');
        root.style.setProperty('--lyrics-inactive-opacity', '0.33');
        root.style.setProperty('--lyrics-inactive-scale', '0.95');
        root.style.setProperty('--lyrics-inactive-offset', '0');

        root.style.setProperty('--lyrics-active-font-weight', '700');
        root.style.setProperty('--lyrics-active-opacity', '1');
        root.style.setProperty('--lyrics-active-scale', '1');
        root.style.setProperty('--lyrics-active-offset', '0');
        break;
      case 'scale':
        root.style.setProperty(
          '--lyrics-font-size',
          'clamp(1.4rem, 1.1vmax, 3rem)',
        );
        root.style.setProperty(
          '--lyrics-line-height',
          'var(--ytmusic-body-line-height)',
        );
        root.style.setProperty('--lyrics-width', '83%');
        root.style.setProperty('--lyrics-padding', '0');
        root.style.setProperty('--lyrics-animations', 'none');

        root.style.setProperty('--lyrics-inactive-font-weight', '400');
        root.style.setProperty('--lyrics-inactive-opacity', '0.33');
        root.style.setProperty('--lyrics-inactive-scale', '1');
        root.style.setProperty('--lyrics-inactive-offset', '0');

        root.style.setProperty('--lyrics-active-font-weight', '700');
        root.style.setProperty('--lyrics-active-opacity', '1');
        root.style.setProperty('--lyrics-active-scale', '1.2');
        root.style.setProperty('--lyrics-active-offset', '0');
        break;
      case 'offset':
        root.style.setProperty(
          '--lyrics-font-size',
          'clamp(1.4rem, 1.1vmax, 3rem)',
        );
        root.style.setProperty(
          '--lyrics-line-height',
          'var(--ytmusic-body-line-height)',
        );
        root.style.setProperty('--lyrics-width', '100%');
        root.style.setProperty('--lyrics-padding', '0');
        root.style.setProperty('--lyrics-animations', 'none');

        root.style.setProperty('--lyrics-inactive-font-weight', '400');
        root.style.setProperty('--lyrics-inactive-opacity', '0.33');
        root.style.setProperty('--lyrics-inactive-scale', '1');
        root.style.setProperty('--lyrics-inactive-offset', '0');

        root.style.setProperty('--lyrics-active-font-weight', '700');
        root.style.setProperty('--lyrics-active-opacity', '1');
        root.style.setProperty('--lyrics-active-scale', '1');
        root.style.setProperty('--lyrics-active-offset', '5%');
        break;
      case 'focus':
        root.style.setProperty(
          '--lyrics-font-size',
          'clamp(1.4rem, 1.1vmax, 3rem)',
        );
        root.style.setProperty(
          '--lyrics-line-height',
          'var(--ytmusic-body-line-height)',
        );
        root.style.setProperty('--lyrics-width', '100%');
        root.style.setProperty('--lyrics-padding', '0');
        root.style.setProperty('--lyrics-animations', 'none');

        root.style.setProperty('--lyrics-inactive-font-weight', '400');
        root.style.setProperty('--lyrics-inactive-opacity', '0.33');
        root.style.setProperty('--lyrics-inactive-scale', '1');
        root.style.setProperty('--lyrics-inactive-offset', '0');

        root.style.setProperty('--lyrics-active-font-weight', '700');
        root.style.setProperty('--lyrics-active-opacity', '1');
        root.style.setProperty('--lyrics-active-scale', '1');
        root.style.setProperty('--lyrics-active-offset', '0');
        break;
    }
  });
});

type LyricsRendererChild =
  | { kind: 'LyricsPicker' }
  | { kind: 'LoadingKaomoji' }
  | { kind: 'NotFoundKaomoji' }
  | { kind: 'Error'; error: Error }
  | {
      kind: 'SyncedLine';
      line: LineLyrics;
    }
  | {
      kind: 'PlainLine';
      line: string;
    }
  | { kind: 'Spacer' };

const lyricsPicker: LyricsRendererChild = { kind: 'LyricsPicker' };
const endSpacer: LyricsRendererChild = { kind: 'Spacer' };

export const [currentTime, setCurrentTime] = createSignal<number>(-1);
export const LyricsRenderer = () => {
  const [scroller, setScroller] = createSignal<VirtualizerHandle>();
  const [stickyRef, setStickRef] = createSignal<HTMLElement | null>(null);

  const tab = document.querySelector<HTMLElement>(selectors.body.tabRenderer)!;

  // null while the mouse is outside the lyrics tab, so a stale or default
  // position can't keep the picker visible while the lyrics scroll
  let mouseCoord: number | null = null;
  const syncPickerVisibility = () => {
    const sticky = stickyRef();
    if (!sticky) return;

    const { top } = tab.getBoundingClientRect();
    const { clientHeight: height } = sticky;
    const vList = document.querySelector<HTMLElement>('.synced-lyrics-vlist');
    const scrollOffset = vList?.scrollTop ?? scroller()?.scrollOffset ?? -1;

    const isInView = scrollOffset <= height;
    const isMouseOver =
      mouseCoord !== null &&
      mouseCoord >= top &&
      mouseCoord - top - 5 <= height;

    const showPicker = isInView || isMouseOver;

    if (showPicker) {
      // picker visible
      sticky.style.setProperty('--lyrics-picker-top', '0');
    } else {
      // picker hidden
      sticky.style.setProperty('--lyrics-picker-top', `-${height}px`);
    }
  };

  const mousemoveListener = (e: Event) => {
    if (e.type === 'mouseleave') {
      mouseCoord = null;
    } else if ('clientY' in e) {
      mouseCoord = (e as MouseEvent).clientY;
    }

    syncPickerVisibility();
  };

  onMount(() => {
    tab.addEventListener('mousemove', mousemoveListener);
    tab.addEventListener('mouseleave', mousemoveListener);

    onCleanup(() => {
      tab.removeEventListener('mousemove', mousemoveListener);
      tab.removeEventListener('mouseleave', mousemoveListener);
    });
  });

  createEffect(() => {
    if (!scroller()) return;
    const vList = document.querySelector<HTMLElement>('.synced-lyrics-vlist');
    if (!vList) return;

    vList.addEventListener('scroll', syncPickerVisibility);
    vList.addEventListener('scrollend', syncPickerVisibility);
    syncPickerVisibility();

    onCleanup(() => {
      vList.removeEventListener('scroll', syncPickerVisibility);
      vList.removeEventListener('scrollend', syncPickerVisibility);
    });
  });

  const [children, setChildren] = createSignal<LyricsRendererChild[]>([
    { kind: 'LoadingKaomoji' },
  ]);

  createEffect(() => {
    const current = currentLyrics();
    if (!current) {
      setChildren(() => [{ kind: 'NotFoundKaomoji' }]);
      return;
    }

    const { state, data, error } = current;

    setChildren(() => {
      if (state === 'fetching') {
        return [{ kind: 'LoadingKaomoji' }];
      }

      if (state === 'error') {
        return [{ kind: 'Error', error: error! }];
      }

      if (data?.lines) {
        return data.lines.map((line) => ({
          kind: 'SyncedLine' as const,
          line,
        }));
      }

      if (data?.lyrics) {
        const lines = data.lyrics.split('\n').filter((line) => line.trim());
        return lines.map((line) => ({
          kind: 'PlainLine' as const,
          line,
        }));
      }

      return [{ kind: 'NotFoundKaomoji' }];
    });
  });

  const [statuses, setStatuses] = createSignal<
    ('previous' | 'current' | 'upcoming')[]
  >([]);
  createEffect(() => {
    const time = currentTime();
    const data = currentLyrics()?.data;

    if (!data || !data.lines) return setStatuses([]);

    const previous = untrack(statuses);
    const current = data.lines.map((line) => {
      if (line.timeInMs >= time) return 'upcoming';
      if (time - line.timeInMs >= line.duration) return 'previous';
      return 'current';
    });

    if (previous.length !== current.length) return setStatuses(current);
    if (previous.every((status, idx) => status === current[idx])) return;

    setStatuses(current);
    return;
  });

  const [currentIndex, setCurrentIndex] = createSignal(0);
  createEffect(() => {
    const index = statuses().findIndex((status) => status === 'current');
    if (index === -1) return;
    setCurrentIndex(index);
  });

  let previousScrollIndex: number | null = null;
  createEffect(() => {
    const current = currentLyrics();
    const idx = currentIndex();
    const lineCount = current.data?.lines?.length ?? 0;

    if (!scroller() || !lineCount) return;

    // Picker sits at index 0, so lyric lines occupy indices 1..lineCount.
    const scrollIndex = Math.max(1, Math.min(idx + 1, lineCount));
    const prevIdx = previousScrollIndex;
    previousScrollIndex = scrollIndex;
    const handle = scroller()!;
    const vList = document.querySelector<HTMLElement>('.synced-lyrics-vlist');

    // Avoid virtua's built-in smooth scrollToIndex: in virtua 0.54.2, smooth
    // manual scrolls leave pendingJump unflushed on scrollEnd when items
    // resize, permanently shifting item 0 (.lyrics-picker) and all lines down.
    if (!vList || handle.viewportSize <= 0) {
      handle.scrollToIndex(scrollIndex, { align: 'center' });
      syncPickerVisibility();
      return;
    }

    const centerDelta =
      (handle.getItemSize(scrollIndex) - handle.viewportSize) / 2;
    const targetOffset = Math.max(
      0,
      handle.getItemOffset(scrollIndex) + centerDelta,
    );

    const isAdjacentStep =
      prevIdx !== null &&
      Math.abs(scrollIndex - prevIdx) <= 2 &&
      Math.abs(targetOffset - vList.scrollTop) <= handle.viewportSize;

    if (!isAdjacentStep) {
      handle.scrollToIndex(scrollIndex, { align: 'center' });
      syncPickerVisibility();
      return;
    }

    vList.scrollTo({
      top: targetOffset,
      behavior: 'smooth',
    });
  });

  return (
    <Show when={isVisible()}>
      <VList
        {...{
          ref: setScroller,
          style: { 'scrollbar-width': 'none' },
          class: 'synced-lyrics-vlist',
          keepMounted: [0],
          overscan: 4,
        }}
        data={[lyricsPicker, ...children(), endSpacer]}
      >
        {(props, idx) => {
          if (typeof props === 'undefined') return null;
          switch (props.kind) {
            case 'LyricsPicker':
              return <LyricsPicker setStickRef={setStickRef} />;
            case 'Error':
              return <ErrorDisplay {...props} />;
            case 'LoadingKaomoji':
              return <LoadingKaomoji />;
            case 'NotFoundKaomoji':
              return <NotFoundKaomoji />;
            case 'SyncedLine': {
              return (
                <SyncedLine
                  {...props}
                  activeIndex={statuses().length ? currentIndex() : -1}
                  index={idx()}
                  scroller={scroller()!}
                  status={statuses()[idx() - 1]}
                />
              );
            }
            case 'PlainLine': {
              return <PlainLyrics {...props} />;
            }
            case 'Spacer': {
              return (
                <div aria-hidden="true" class="synced-lyrics-end-spacer" />
              );
            }
          }
        }}
      </VList>
    </Show>
  );
};
