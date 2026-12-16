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
const WORD_POP_MIN_S = 0.18;
const WORD_POP_MAX_S = 0.7;

// Cinematic lines fly in from alternating screen edges.
const lineStartsFromLeft = (index: number) => (index - 1) % 2 === 0;

// A held note should keep its bloom for as long as the word is sung, while a
// quick word still gets the same short flash.
const wordPopSeconds = (line: LineLyrics, index: number) => {
  const words = line.words;
  if (!words) return WORD_POP_MIN_S;
  const start = words[index]?.timeInMs;
  if (start === undefined) return WORD_POP_MIN_S;
  const end = words[index + 1]?.timeInMs ?? line.timeInMs + line.duration;
  const held = (end - start) / 1000;
  return Math.min(WORD_POP_MAX_S, Math.max(WORD_POP_MIN_S, held * 0.9));
};

// Focus adapts the original 50ms step; the staged modes follow the sung word
// timing when the line has it, and otherwise use a tighter fixed step.
const wordDelaySeconds = (
  line: LineLyrics,
  index: number,
  timeline: LineLyrics['words'] | null,
) => {
  const animation = config()?.textAnimation ?? 'focus';
  if (animation === 'focus') return index * 0.05;
  const word = timeline?.[index];
  if (word) {
    return Math.max(0, word.timeInMs - line.timeInMs - 120) / 1000;
  }
  return index * (animation === 'kinetic' ? 0.013 : 0.016);
};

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
      classList={{
        'ytmd-line-from-left': lineStartsFromLeft(props.index),
        'ytmd-line-from-right': !lineStartsFromLeft(props.index),
        'ytmd-karaoke-entering': karaoke.entering(),
      }}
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

  return (
    <Show fallback={<EmptyLine {...props} />} when={text()}>
      <div
        class={`synced-line ${props.status}`}
        classList={{
          'ytmd-line-from-left': lineStartsFromLeft(props.index),
          'ytmd-line-from-right': !lineStartsFromLeft(props.index),
          'ytmd-karaoke-entering': karaoke.entering(),
          'ytmd-karaoke-words': wordTimeline() !== null,
        }}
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

          <div
            class="text-lyrics"
            ref={(div: HTMLDivElement) => {
              // Each line gets its own beat: lyrics-glow lasts the whole line
              // and lyrics-wobble its first half.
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
                        '--ytmd-word-delay': `${wordDelaySeconds(props.line, index(), wordTimeline())}s`,
                        'transition-delay': 'var(--ytmd-word-delay)',
                        'animation-delay': 'var(--ytmd-word-delay)',
                        '--ytmd-word-pop': `${wordPopSeconds(props.line, index())}s`,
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
