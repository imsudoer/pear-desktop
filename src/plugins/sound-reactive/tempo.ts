export const TEMPO_MIN_BPM = 60;
export const TEMPO_MAX_BPM = 180;
/** Samples per second of the resampled bass envelope used for the estimate. */
export const TEMPO_SAMPLE_RATE = 200;
/** Real playback gathered before a first attempt; several windows are retried. */
export const TEMPO_WINDOW_SECONDS = 8;

export interface TempoEstimate {
  bpm: number;
  /** Seconds per beat. */
  period: number;
  /** Track time of the first beat, folded into one period. */
  phase: number;
  confidence: number;
  beats: number;
}

export interface TempoAnalysis {
  estimate?: TempoEstimate;
  debug: string;
}

const MIN_LEVEL = 0.004;
const MIN_CONFIDENCE = 0.18;
const MIN_PHASE_PURITY = 1.12;
const HARMONICS = 4;

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

/**
 * Estimates the beat period and phase from a bass envelope.
 *
 * `values` is the envelope sampled at `rate` samples per second, starting at
 * `startTime` on the track. Autocorrelation finds the period; a comb score over
 * harmonics prefers the fundamental over half or double tempo; the phase then
 * maximises the envelope at `startTime + phase + k * period`.
 */
export const analyseTempo = (
  values: Float32Array,
  startTime: number,
  rate: number,
): TempoAnalysis => {
  const count = values.length;
  if (count < rate * 4) return { debug: `short window ${count}` };

  let sum = 0;
  for (let index = 0; index < count; index += 1) sum += values[index];
  const mean = sum / count;
  const centered = new Float32Array(count);
  let variance = 0;
  for (let index = 0; index < count; index += 1) {
    centered[index] = values[index] - mean;
    variance += centered[index] * centered[index];
  }
  variance /= count;
  if (Math.sqrt(variance) < MIN_LEVEL) {
    return { debug: `flat envelope rms ${Math.sqrt(variance).toFixed(4)}` };
  }

  const minLag = (60 / TEMPO_MAX_BPM) * rate;
  const maxLag = (60 / TEMPO_MIN_BPM) * rate;
  const furthest = Math.min(count - 2, Math.ceil(maxLag * HARMONICS));
  const rho = new Float32Array(furthest + 1);

  const correlation = (lag: number) => {
    const span = count - lag;
    if (span < count * 0.2) return 0;
    let total = 0;
    for (let index = 0; index < span; index += 1) {
      total += centered[index] * centered[index + lag];
    }
    return total / span / variance;
  };

  for (let lag = 2; lag <= furthest; lag += 1) rho[lag] = correlation(lag);

  const comb = (lag: number) => {
    let score = 0;
    let weight = 0;
    for (let harmonic = 1; harmonic <= HARMONICS; harmonic += 1) {
      const multiple = lag * harmonic;
      if (multiple > furthest) break;
      const share = 1 / harmonic;
      score += share * Math.max(0, rho[Math.round(multiple)]);
      weight += share;
    }
    return weight > 0 ? score / weight : 0;
  };

  let bestLag = 0;
  let bestScore = 0;
  for (let lag = Math.floor(minLag); lag <= Math.ceil(maxLag); lag += 1) {
    const score = comb(lag);
    if (score > bestScore) {
      bestScore = score;
      bestLag = lag;
    }
  }
  if (!bestLag) return { debug: 'no candidate lag' };

  // Half and double tempo correlate about as well; prefer the octave near a
  // walking pulse, so 180 BPM becomes 90 instead of 60 or 180
  let chosenLag = bestLag;
  let chosenDistance = Infinity;
  for (let lag = Math.floor(minLag); lag <= Math.ceil(maxLag); lag += 1) {
    if (comb(lag) < bestScore * 0.8) continue;
    const candidateBpm = (60 * rate) / lag;
    const distance = Math.abs(Math.log2(candidateBpm / 110));
    if (distance < chosenDistance) {
      chosenDistance = distance;
      chosenLag = lag;
    }
  }
  bestLag = chosenLag;

  // Parabolic interpolation of the correlation peak gives a sub-sample period
  let period = bestLag / rate;
  let confidence = rho[bestLag] ?? 0;
  if (bestLag > 2 && bestLag + 1 <= furthest) {
    const left = rho[bestLag - 1];
    const middle = rho[bestLag];
    const right = rho[bestLag + 1];
    const doubled = 2 * middle;
    const curvature = left - doubled + right;
    if (curvature < 0) {
      const delta = clamp((0.5 * (left - right)) / curvature, -0.5, 0.5);
      period = (bestLag + delta) / rate;
      const offset = 0.25 * (left - right) * delta;
      confidence = middle - offset;
    }
  }
  const bpm = 60 / period;
  if (bpm < TEMPO_MIN_BPM || bpm > TEMPO_MAX_BPM) {
    return { debug: `candidate out of range ${bpm.toFixed(1)}` };
  }

  confidence = clamp(confidence, 0, 1);
  if (confidence < MIN_CONFIDENCE) {
    return {
      debug: `weak period ${period.toFixed(3)}s rho ${confidence.toFixed(2)}`,
    };
  }

  const step = 1 / rate;
  const limit = (count - 1) * step;
  const sampleAt = (seconds: number) => {
    if (seconds < 0 || seconds > limit) return -1;
    const position = seconds / step;
    const low = Math.floor(position);
    const high = Math.min(count - 1, low + 1);
    const fraction = position - low;
    const lowPart = values[low] * (1 - fraction);
    const highPart = values[high] * fraction;
    return lowPart + highPart;
  };

  // Mean of the positive envelope gives the baseline a synchronous phase has
  // to beat; a beat in a quiet passage still scores above it
  let positive = 0;
  let positiveCount = 0;
  for (let index = 0; index < count; index += 1) {
    if (values[index] > 0) {
      positive += values[index];
      positiveCount += 1;
    }
  }
  const baseline = positiveCount > 0 ? positive / positiveCount : 0;

  // The correlation peak is broad; moving a few milliseconds off the period
  // drifts the whole excerpt off the beat. Maximise the envelope on the grid
  // over a small period range to keep that from accumulating over a track.
  const scoreGrid = (offset: number, candidatePeriod: number) => {
    let total = 0;
    let beats = 0;
    const margin = candidatePeriod * 0.1;
    const endLimit = limit - margin;
    for (let time = offset; time <= endLimit; time += candidatePeriod) {
      const level = sampleAt(time);
      if (level < 0) continue;
      total += Math.max(0, level);
      beats += 1;
    }
    return beats >= 4 ? { score: total / beats, beats } : { score: -1, beats };
  };

  const fitGrid = (basePeriod: number) => {
    let offset = 0;
    let score = -1;
    let beats = 0;
    let fitted = basePeriod;
    const coarseStep = basePeriod / 400;
    for (let start = 0; start < basePeriod; start += coarseStep) {
      const result = scoreGrid(start, basePeriod);
      if (result.score > score) {
        score = result.score;
        offset = start;
        beats = result.beats;
      }
    }
    const fineStep = basePeriod / 4000;
    for (
      let start = offset - coarseStep;
      start <= offset + coarseStep;
      start += fineStep
    ) {
      const result = scoreGrid(start, basePeriod);
      if (result.score > score) {
        score = result.score;
        offset = start;
        beats = result.beats;
      }
    }

    for (let delta = -0.004; delta <= 0.004; delta += 0.00025) {
      const candidate = fitted + delta;
      for (
        let start = offset - 0.012;
        start <= offset + 0.012;
        start += 0.001
      ) {
        const result = scoreGrid(start, candidate);
        if (result.score > score) {
          score = result.score;
          offset = start;
          fitted = candidate;
          beats = result.beats;
        }
      }
    }
    const fineBase = fitted;
    for (let delta = -0.0003; delta <= 0.0003; delta += 0.00002) {
      const candidate = fineBase + delta;
      for (
        let start = offset - 0.001;
        start <= offset + 0.001;
        start += 0.0001
      ) {
        const result = scoreGrid(start, candidate);
        if (result.score > score) {
          score = result.score;
          offset = start;
          fitted = candidate;
          beats = result.beats;
        }
      }
    }
    return { period: fitted, offset, score, beats };
  };

  // A kick on every other beat correlates just as well at twice the period, so
  // the comb alone reports half tempo. If the grid halfway between the chosen
  // beats is as loud as the beats themselves, that is the real pulse.
  let chosen = fitGrid(period);
  let octave = 1;
  if (bestLag / 2 >= minLag) {
    const half = fitGrid(bestLag / 2 / rate);
    if (half.score >= chosen.score * 0.85) {
      chosen = half;
      octave = 2;
      const halfRho = rho[Math.round(bestLag / 2)] ?? 0;
      if (halfRho > confidence) confidence = halfRho;
    }
  }
  period = chosen.period;
  const bestOffset = chosen.offset;
  const bestPhaseScore = chosen.score;
  const bestBeats = chosen.beats;

  const refinedBpm = 60 / period;
  if (refinedBpm < TEMPO_MIN_BPM - 0.5 || refinedBpm > TEMPO_MAX_BPM + 0.5) {
    return { debug: `refined out of range ${refinedBpm.toFixed(1)}` };
  }

  const purity = baseline > 0 ? bestPhaseScore / baseline : 0;
  if (purity < MIN_PHASE_PURITY) {
    return {
      debug: `weak phase bpm ${refinedBpm.toFixed(1)} purity ${purity.toFixed(2)}`,
    };
  }

  const phase = (((startTime + bestOffset) % period) + period) % period;

  return {
    estimate: {
      bpm: refinedBpm,
      period,
      phase,
      confidence,
      beats: bestBeats,
    },
    debug: `bpm ${refinedBpm.toFixed(2)} period ${(period * 1000).toFixed(2)}ms phase ${(phase * 1000).toFixed(0)}ms rho ${confidence.toFixed(2)} purity ${purity.toFixed(2)} beats ${bestBeats}${octave === 2 ? ' octave x2' : ''}`,
  };
};
