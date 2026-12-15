import { createEffect, For, Show, createSignal, createMemo } from 'solid-js';
import { type VirtualizerHandle } from 'virtua/solid';

import { type LineLyrics } from '@/plugins/synced-lyrics/types';

import { _ytAPI } from '..';
import { config, currentTime } from '../renderer';
import {
  canonicalize,
  convertChineseCharacter,
  romanize,
  simplifyUnicode,
} from '../utils';

interface SyncedLineProps {
  scroller: VirtualizerHandle;
  index: number;
  /** Line index (the picker sits at 0 in the virtual list). */
  activeIndex: number;

  line: LineLyrics;
  status: 'upcoming' | 'current' | 'previous';
}

const ENTER_LEAD_MS = 460;

const useKaraokeState = (props: SyncedLineProps) => {
  const distance = createMemo(() =>
    props.activeIndex < 0 ? 0 : props.index - 1 - props.activeIndex,
  );

  const variables = createMemo(() => {
    const current = distance();
    const shift = Math.min(4, Math.abs(current)) * 6;
    return {
      '--ytmd-karaoke-distance': String(Math.abs(current)),
      '--ytmd-karaoke-shift': `${current < 0 ? -shift : shift}px`,
    };
  });

  const entering = createMemo(() => {
    if (props.activeIndex < 0 || props.status !== 'upcoming') {
      return false;
    }
    if (props.index - 1 !== props.activeIndex + 1) {
      return false;
    }

    const remaining = props.line.timeInMs - currentTime();
    return remaining > 0 && remaining <= ENTER_LEAD_MS;
  });

  return { variables, entering };
};

const EmptyLine = (props: SyncedLineProps) => {
  const karaoke = useKaraokeState(props);

  const states = createMemo(() => {
    const defaultText = config()?.defaultTextString ?? '';
    return Array.isArray(defaultText) ? defaultText : [defaultText];
  });

  const index = createMemo(() => {
    const progress = currentTime() - props.line.timeInMs;
    const total = props.line.duration;

    const percentage = Math.min(1, progress / total);
    return Math.max(0, Math.floor((states().length - 1) * percentage));
  });

  return (
    <div
      class={`synced-line ${props.status}`}
      classList={{ 'ytmd-karaoke-entering': karaoke.entering() }}
      onClick={() => {
        _ytAPI?.seekTo((props.line.timeInMs + 10) / 1000);
      }}
      style={karaoke.variables()}
    >
      <div class="description ytmusic-description-shelf-renderer" dir="auto">
        <yt-formatted-string
          text={{
            runs: [
              {
                text: config()?.showTimeCodes ? `[${props.line.time}] ` : '',
              },
            ],
          }}
        />

        <div class="text-lyrics">
          <span>
            <span>
              <Show
                fallback={
                  <yt-formatted-string
                    text={{ runs: [{ text: states()[0] }] }}
                  />
                }
                when={states().length > 1}
              >
                <yt-formatted-string
                  text={{
                    runs: [
                      {
                        text: states().at(
                          props.status === 'current' ? index() : -1,
                        )!,
                      },
                    ],
                  }}
                />
              </Show>
            </span>
          </span>
        </div>
      </div>
    </div>
  );
};

export const SyncedLine = (props: SyncedLineProps) => {
  const karaoke = useKaraokeState(props);

  const text = createMemo(() => {
    let line = props.line.text;
    const convertChineseText = config()?.convertChineseCharacter;
    if (convertChineseText && convertChineseText !== 'disabled') {
      line = convertChineseCharacter(line, convertChineseText);
    }
    return line.trim();
  });

  const [romanization, setRomanization] = createSignal('');
  createEffect(() => {
    const input = canonicalize(text());
    if (!config()?.romanization) return;

    romanize(input).then((result) => {
      setRomanization(canonicalize(result));
    });
  });

  // Word times are only usable while the displayed word order still matches
  // the LRC words; conversions can add or drop words.
  const wordTimeline = createMemo(() => {
    const words = props.line.words;
    if (!words?.length) return null;
    return text().split(' ').length === words.length ? words : null;
  });

  const hasLineFill = createMemo(
    () =>
      Number.isFinite(props.line.duration) &&
      props.line.duration > 0 &&
      wordTimeline() === null,
  );

  const progress = createMemo(() => {
    if (!hasLineFill()) return 0;
    if (props.status === 'previous') return 1;
    if (props.status !== 'current') return 0;
    const elapsed = currentTime() - props.line.timeInMs;
    return Math.min(1, Math.max(0, elapsed / props.line.duration));
  });

  return (
    <Show fallback={<EmptyLine {...props} />} when={text()}>
      <div
        class={`synced-line ${props.status}`}
        classList={{
          'ytmd-karaoke-entering': karaoke.entering(),
          'ytmd-karaoke-fill': hasLineFill(),
          'ytmd-karaoke-words': wordTimeline() !== null,
        }}
        onClick={() => {
          _ytAPI?.seekTo((props.line.timeInMs + 10) / 1000);
        }}
        style={{
          ...karaoke.variables(),
          '--ytmd-karaoke-progress': progress().toFixed(3),
        }}
      >
        <div class="description ytmusic-description-shelf-renderer" dir="auto">
          <yt-formatted-string
            text={{
              runs: [
                {
                  text: config()?.showTimeCodes ? `[${props.line.time}] ` : '',
                },
              ],
            }}
          />

          <div
            class="text-lyrics"
            ref={(div: HTMLDivElement) => {
              // TODO: Investigate the animation, even though the duration is properly set, all lines have the same animation duration
              div.style.setProperty(
                '--lyrics-duration',
                `${props.line.duration / 1000}s`,
                'important',
              );
            }}
            style={{ 'display': 'flex', 'flex-direction': 'column' }}
          >
            <span>
              <For each={text().split(' ')}>
                {(word, index) => {
                  return (
                    <span
                      classList={{
                        'ytmd-karaoke-word': wordTimeline() !== null,
                        'ytmd-karaoke-sung':
                          props.status === 'current' &&
                          wordTimeline() !== null &&
                          currentTime() >= wordTimeline()![index()].timeInMs,
                      }}
                      style={{
                        'transition-delay': `${index() * 0.05}s`,
                        'animation-delay': `${index() * 0.05}s`,
                      }}
                    >
                      <yt-formatted-string
                        text={{
                          runs: [{ text: `${word} ` }],
                        }}
                      />
                    </span>
                  );
                }}
              </For>
            </span>

            <Show
              when={
                config()?.romanization &&
                simplifyUnicode(text()) !== simplifyUnicode(romanization())
              }
            >
              <span class="romaji">
                <For each={romanization().split(' ')}>
                  {(word, index) => {
                    return (
                      <span
                        style={{
                          'transition-delay': `${index() * 0.05}s`,
                          'animation-delay': `${index() * 0.05}s`,
                        }}
                      >
                        <yt-formatted-string
                          text={{
                            runs: [{ text: `${word} ` }],
                          }}
                        />
                      </span>
                    );
                  }}
                </For>
              </span>
            </Show>
          </div>
        </div>
      </div>
    </Show>
  );
};
