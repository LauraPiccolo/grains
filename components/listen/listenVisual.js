import React, { useEffect, useRef } from "react";
import useState from 'react-usestateref';
import "./glsl/raf.js";
import { AudioContext } from "standardized-audio-context";
import Letter from "./letter.js";
import Info from "./info.js";
import { useRouter } from "next/router";

let rafID;
let mic;
let audioContext;
let analyser;       // fast analyser, used for everything above crossoverHz
let hiresAnalyser;  // precise analyser, only used to find the range of the music (not for display: it reacts later)
let frequencyData;
let hiresData;
let sampleRate = 48000;

const fftSize = 512;        // ~94Hz per bin at 48kHz, very fast
const hiresFftSize = 2048;  // ~23Hz per bin at 48kHz, used to measure the range of the music
// Bands entirely below this are read from the precise analyser. 0 = off: the precise analyser
// needs a longer slice of sound, which made the base ~15ms later (measured), so everything uses the fast one.
const crossoverHz = 0;

const frequencyLength = fftSize / 2;
const hiresLength = hiresFftSize / 2;

const silenceThreshold = 10;
const minimumSilenceValue = 20;
// Base decibel values
const baseMinDecibels = -90; // The minimum base value
const baseMaxDecibels = -10; // The maximum base value

// ENVELOPE — values are "per frame at 60fps" and get corrected automatically
// for other refresh rates (120Hz screens, slow machines...)
const attack = 0.9;   // How fast letters grow when sound gets louder (1 = instant)
const release = 0.07; // How fast letters shrink when sound gets quieter (lower = slower, smoother)

// BANDS — 7 bands spaced like hearing (log scale) between the low and high end of the music
const totalRangeAmount = 7;
const defaultRange = { fMin: 40, fMax: 12000 }; // Used until enough music has been heard
const rangeThreshold = 20;    // Levels under this count as noise when looking for the range
const rangeLowPercent = 0.03; // Ignore the lowest 3% of the energy...
const rangeHighPercent = 0.97; // ...and the highest 3%
const minRangeRatio = 8;      // Don't adapt if the music covers less than 3 octaves

// AUTO-LEVEL PER BAND — every band uses the full 0–100 range of its letter
const peakHalfLife = 8;     // Seconds for a band's remembered peak to halve (lower = adapts faster)
const minPeak = 52;         // A band is never boosted as if its peak were lower than this (stops noise from being blown up)
const crossBandRatio = 0.62; // A band is never boosted more than 1 / 0.62 ≈ 1.6× compared to the loudest band
const baseGain = 0.82;      // Base axis value when its band is at its peak (× 100)
const heightGain = 0.92;    // Height axis value when its band is at its peak (× 100)

// BEAT DETECTION — looks at sudden increases across the whole spectrum
const onsetSensitivity = 2.5; // Lower = more beats detected
const onsetMinFlux = 1.5;   // Ignore anything smaller than this (silence, noise)
const onsetMax = 4;         // Strongest possible kick added to the letters
const onsetDecay = 0.9;     // How fast the kick fades (lower = shorter kick)
const onsetRefractory = 100; // Minimum time between two beats (ms)

// SMOOTHING WITHOUT DELAY ("One Euro" filter, applied to every letter axis)
// It smooths a lot when values only jitter, and almost not at all when they move fast (hits),
// so it removes the shaking without making the letters slow.
const smoothMinCutoff = 0.6; // Lower = calmer when the sound is steady (Hz)
const smoothBeta = 0.05;     // Higher = fast moves go through more instantly
const smoothDCutoff = 1.5;   // How the speed of change is measured (rarely needs changing)

// DEAD ZONE — each letter ignores changes smaller than this (on the 0–100 scale).
// Small wobbles are dropped entirely; bigger moves go through immediately (minus this amount),
// so it calms the letters without making them late.
const deadZone = 2.7;

// Give each letter a fixed width (average over its shapes) so it doesn't push its neighbours.
// Off: the logo's spacing (margins in styles.scss) is tuned for the letters' natural widths.
const lockLetterWidths = false;

const transitionDuration = 5000; // Crossfade between old and new boundaries (ms)

const FRAME_MS = 1000 / 60;
const uiRefreshMs = 150; // How often the console numbers refresh (only when open)

const positiveValues = [true, true, true, true];
const durationList = [100, 50, 50, 100];
const timingStartList = [25000, 40000, 50000, 10000];
const valuesToAdd = [0.01, 0.01, 0.02, 1];
const letters = ['g', 'r', 'a', 'i', 'n', 's'];

class OneEuroFilter {
  constructor(minCutoff, beta, dCutoff) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
    this.x = null;
    this.dx = 0;
  }
  static alpha(cutoff, dt) {
    return 1 / (1 + 1 / (2 * Math.PI * cutoff * dt));
  }
  filter(value, dt) {
    if (this.x === null) { this.x = value; return value; }
    const rawDx = (value - this.x) / dt;
    this.dx += OneEuroFilter.alpha(this.dCutoff, dt) * (rawDx - this.dx);
    const cutoff = this.minCutoff + this.beta * Math.abs(this.dx);
    this.x += OneEuroFilter.alpha(cutoff, dt) * (value - this.x);
    return this.x;
  }
}

const easeInOut = (p) => p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;

// Attack/release envelope on every bin of an analyser
const applyEnvelope = (raw, levels, up, down) => {
  for (let i = 0; i < raw.length; i++) {
    const prev = levels[i];
    levels[i] = prev + (raw[i] - prev) * (raw[i] > prev ? up : down);
  }
}

// One band in Hz → which analyser and which bins to read
const toBand = (lo, hi) => {
  const hires = hi <= crossoverHz;
  const binHz = sampleRate / (hires ? hiresFftSize : fftSize);
  const bins = hires ? hiresLength : frequencyLength;
  const start = Math.min(bins - 1, Math.max(1, Math.round(lo / binHz)));
  const end = Math.min(bins, Math.max(start + 1, Math.round(hi / binHz)));
  return { lo: Math.round(lo), hi: Math.round(hi), hires, start, end };
}

// Band 0 (base) goes from 0 to the first edge, bands 1–6 split the rest on a log scale
const makeBands = ({ fMin, fMax }) => {
  const edges = [0];
  for (let i = 1; i < totalRangeAmount; i++) edges.push(fMin * Math.pow(fMax / fMin, i / totalRangeAmount));
  edges.push(fMax);
  const bands = [];
  for (let i = 0; i < totalRangeAmount; i++) {
    const band = toBand(edges[i], edges[i + 1]);
    // With coarse bins, low bands could land on the same bin: make each start after the previous one
    const prev = bands[i - 1];
    if (prev && prev.hires === band.hires && band.start < prev.end) {
      const bins = band.hires ? hiresLength : frequencyLength;
      band.start = Math.min(prev.end, bins - 1);
      band.end = Math.min(bins, Math.max(band.end, band.start + 1));
    }
    bands.push(band);
  }
  return bands;
}

const shuffle = (array) => {
  const newArray = [...array];
  let currentIndex = newArray.length;
  while (currentIndex > 0) {
    const randomIndex = Math.floor(Math.random() * currentIndex);
    currentIndex--;
    [newArray[currentIndex], newArray[randomIndex]] = [newArray[randomIndex], newArray[currentIndex]];
  }
  return newArray;
}

// Pairs the 6 bands two by two. Each pair shares one shifting factor (0, 1 or 2).
const factorShuffle = () => {
  let allIndexes = [0,1,2,3,4,5]
  const threeFactors = [];
  let newFactorsIndex = [];

  for(let i = 0; i < 3; i++) {
    let randomIndex1 = Math.floor(Math.random() * (allIndexes.length));
    let randomIndex2 = randomIndex1;
    while(randomIndex1 === randomIndex2) {
      randomIndex2 = Math.floor(Math.random() * (allIndexes.length));
    }
    threeFactors[i] = [allIndexes[randomIndex1], allIndexes[randomIndex2]]
    allIndexes.splice(randomIndex1, 1);
    allIndexes.splice((randomIndex1 < randomIndex2 ? randomIndex2 - 1 : randomIndex2), 1);
  }

  for(let i = 0; i < 3; i++) {
      newFactorsIndex[threeFactors[i][0]] = { factor: i, linkedTo: threeFactors[i][1] }
      newFactorsIndex[threeFactors[i][1]] = { factor: i, linkedTo: threeFactors[i][0] }
  }
  return newFactorsIndex;
}

// Clamp to 0–100, keep one decimal (whole numbers make the letters move in visible steps)
const limitVal = (val) => Math.round((val > 100 ? 100 : val < 0 ? 0 : val) * 10) / 10;

export default function ListenVisual({ live }) {

  // STATES (only things that change rarely — nothing here updates every frame)
  const [lettersHigh, setLettersHigh, lettersHighRef] = useState([])
  const [, setLettersOldHigh, lettersOldHighRef] = useState([])
  const [highTransition, setHighTransition, highTransitionRef] = useState(false)
  const [sensitivity, setSensitivity] = useState(5);
  const [currentRange, setCurrentRange, currentRangeRef] = useState(null)
  const [oldRange, setOldRange] = useState(null)
  const router = useRouter()
  const [backgroundColor, setBackgroundColor] = useState(router.query.backgroundColor || '#202203')
  const [textColor, setTextColor] = useState(router.query.textColor ||'#ffed00')
  const [consoleOpen, setConsoleOpen, consoleOpenRef] = useState(false)
  const [, setUiTick] = useState(0)

  // REFS
  // lettersOrder[letterPosition] = which band (0–5) drives that letter
  const lettersOrderRef = useRef(null)
  if (!lettersOrderRef.current) lettersOrderRef.current = shuffle([0,1,2,3,4,5])
  // factorsIndex[band] = { factor, linkedTo: other band of the pair }
  const factorsIndexRef = useRef(null)
  if (!factorsIndexRef.current) factorsIndexRef.current = factorShuffle()
  const allFactorsRef = useRef([0,0,0,0])
  const rampsRef = useRef([null, null, null, null])
  const highTransitionIndexRef = useRef(0)
  const transitionStartRef = useRef(0)
  const silenceStartedRef = useRef(true)

  const levelsRef = useRef(new Float32Array(frequencyLength))   // smoothed value per bin (fast analyser)
  const hiresLevelsRef = useRef(new Float32Array(hiresLength))  // smoothed value per bin (precise analyser)
  const spectrumSumRef = useRef(new Float32Array(hiresLength))  // energy heard since last adaptation
  const prevRawRef = useRef(new Uint8Array(frequencyLength))
  const fluxRef = useRef({ mean: 0, dev: 0, kick: 0, lastOnset: 0 })
  const peaksRef = useRef(new Float32Array(totalRangeAmount))
  const heldRef = useRef(new Float32Array(7)) // dead zone: last accepted value per output
  const filtersRef = useRef(null)
  if (!filtersRef.current) filtersRef.current = Array.from({ length: 7 }, () => new OneEuroFilter(smoothMinCutoff, smoothBeta, smoothDCutoff))
  const displayRef = useRef({ base: 0, highs: [0,0,0,0,0,0] }) // for the console
  const spanRefs = useRef([])  // 0–5 = letters in DOM order, 6 = dot of the i
  const lastStyles = useRef([])

  const silenceTimeOut = useRef(null)
  const adaptTimeOuts = useRef([])
  const allIntervals = useRef([])
  const allStartTimeouts = useRef([])
  const adaptativeInterval = useRef()
  const highTimeoutRef = useRef()

  const clearAdaptTimeOuts = () => {
    adaptTimeOuts.current.forEach(clearTimeout)
    adaptTimeOuts.current = []
  }

  // DETECT SILENCES TO ADAPT BOUNDARIES WHEN CHANGING TRACK
  const checkIfSilence = (levels) => {
    let isSilence = true;
    for (let i = minimumSilenceValue + 1; i < levels.length; i++) {
      if (levels[i] > silenceThreshold) { isSilence = false; break; }
    }

    if (isSilence) {
      // Silence has to last more than 1.5 second to count
      if (!silenceStartedRef.current && !silenceTimeOut.current) {
        silenceTimeOut.current = setTimeout(() => {
          silenceTimeOut.current = null
          silenceStartedRef.current = true
          clearAdaptTimeOuts()
        }, 1500)
      }
    }
    else {
      // Sound came back before 1.5s: not a real silence
      if (silenceTimeOut.current) {
        clearTimeout(silenceTimeOut.current)
        silenceTimeOut.current = null
      }
      // Sound starts after a real silence (new track): adapt boundaries after 10s and 30s
      if (silenceStartedRef.current) {
        silenceStartedRef.current = false
        clearAdaptTimeOuts()
        adaptTimeOuts.current = [
          setTimeout(() => adaptBoundaries(), 10000),
          setTimeout(() => adaptBoundaries(), 30000),
        ]
      }
    }
  }

  // Frequency range holding most of the energy heard since the last adaptation.
  // Each bin is weighted by 1/i so that every octave counts the same (bass isn't drowned by the many high bins).
  const computeRange = () => {
    const sums = spectrumSumRef.current;
    let total = 0;
    for (let i = 1; i < hiresLength; i++) total += sums[i] / i;
    if (total <= 0) return null;

    const binHz = sampleRate / hiresFftSize;
    let cumulative = 0, lowBin = 1, highBin = hiresLength - 1, foundLow = false;
    for (let i = 1; i < hiresLength; i++) {
      cumulative += sums[i] / i;
      if (!foundLow && cumulative >= total * rangeLowPercent) { lowBin = i; foundLow = true; }
      if (cumulative >= total * rangeHighPercent) { highBin = i; break; }
    }
    const fMin = Math.max(30, lowBin * binHz);
    const fMax = Math.min(sampleRate / 2 * 0.95, (highBin + 1) * binHz);
    if (fMax / fMin < minRangeRatio) return null;
    return { fMin: Math.round(fMin), fMax: Math.round(fMax) };
  }

  // Mean level of one band
  const sumRange = (band) => {
    const levels = band.hires ? hiresLevelsRef.current : levelsRef.current;
    let sum = 0;
    for (let i = band.start; i < band.end; i++) sum += levels[i];
    return sum / (band.end - band.start);
  }

  // Value of one frequency band, crossfading between old and new boundaries during a transition
  const bandValue = (band) => {
    const value = sumRange(lettersHighRef.current[band]);
    if (!highTransitionRef.current) return value;
    const ti = highTransitionIndexRef.current;
    return (1 - ti) * value + ti * sumRange(lettersOldHighRef.current[band]);
  }

  // Maps every band's level to 0–100 relative to its recent peak, so quiet bands still move.
  // A quiet band is boosted, but never more than 1 / crossBandRatio compared to the loudest one,
  // so leakage and noise in an almost empty band don't get blown up to full size.
  const autoLevel = (values, dt) => {
    const peaks = peaksRef.current;
    const peakDecay = Math.pow(0.5, dt / 1000 / peakHalfLife);
    let loudest = 0;
    for (let b = 0; b < values.length; b++) {
      peaks[b] = Math.max(values[b], peaks[b] * peakDecay);
      loudest = Math.max(loudest, peaks[b]);
    }
    return values.map((v, b) => v / Math.max(peaks[b], loudest * crossBandRatio, minPeak) * 100);
  }

  // Beat detection: sum of all increases across the spectrum, compared to its recent average
  const detectOnset = (now, frames) => {
    const raw = frequencyData;
    const prevRaw = prevRawRef.current;
    let flux = 0;
    for (let i = 0; i < frequencyLength; i++) {
      const d = raw[i] - prevRaw[i];
      if (d > 0) flux += d;
      prevRaw[i] = raw[i];
    }
    flux /= frequencyLength;

    const state = fluxRef.current;
    const threshold = state.mean + onsetSensitivity * state.dev + onsetMinFlux;
    state.kick *= Math.pow(onsetDecay, frames);
    if (flux > threshold && now - state.lastOnset > onsetRefractory) {
      state.kick = Math.max(state.kick, onsetMax * Math.min(1, (flux - threshold) / threshold + 0.3));
      state.lastOnset = now;
    }
    const a = 1 - Math.pow(1 - 0.05, frames);
    state.mean += a * (flux - state.mean);
    state.dev += a * (Math.abs(flux - state.mean) - state.dev);
    return state.kick;
  }

  const setAxes = (slot, base, height, variation) => {
    const el = spanRefs.current[slot];
    if (!el) return;
    const style = `"BASE" ${limitVal(base)}, "HGHT" ${limitVal(height)}, "VRTN" ${limitVal(variation)}`;
    // Only touch the DOM when the value actually changes
    if (lastStyles.current[slot] !== style) {
      el.style.fontVariationSettings = style;
      lastStyles.current[slot] = style;
    }
  }

  // Moves the shifting factors along their current ramp (eased, updated every frame)
  const updateRamps = (now) => {
    const factors = allFactorsRef.current;
    const ramps = rampsRef.current;
    for (let i = 0; i < ramps.length; i++) {
      const ramp = ramps[i];
      if (!ramp) continue;
      const p = ramp.duration > 0 ? Math.min(1, (now - ramp.start) / ramp.duration) : 1;
      factors[i] = ramp.from + (ramp.to - ramp.from) * easeInOut(p);
      if (p >= 1) ramps[i] = null;
    }
  }

  // ANALYSE + UPDATE FREQUENCIES + DRAW — runs every animation frame
  const update = (dt, now) => {
    analyser.getByteFrequencyData(frequencyData);
    hiresAnalyser.getByteFrequencyData(hiresData);
    updateRamps(now);

    const frames = dt / FRAME_MS;
    const up = 1 - Math.pow(1 - attack, frames);
    const down = 1 - Math.pow(1 - release, frames);
    applyEnvelope(frequencyData, levelsRef.current, up, down);
    applyEnvelope(hiresData, hiresLevelsRef.current, up, down);

    // Remember which frequencies are used, to adapt the bands later
    const hiresLevels = hiresLevelsRef.current;
    const sums = spectrumSumRef.current;
    for (let i = 1; i < hiresLength; i++) {
      const excess = hiresLevels[i] - rangeThreshold;
      if (excess > 0) sums[i] += excess * frames;
    }

    const kick = detectOnset(now, frames);
    checkIfSilence(levelsRef.current)

    if (lettersHighRef.current.length < totalRangeAmount) return;

    if (highTransitionRef.current) {
      const p = Math.min(1, (now - transitionStartRef.current) / transitionDuration);
      highTransitionIndexRef.current = 1 - easeInOut(p);
    }

    // Raw band levels → auto-level (0–100 per band)
    const raw = [];
    for (let b = 0; b < totalRangeAmount; b++) raw.push(bandValue(b));
    const norm = autoLevel(raw, dt);

    // Base + 6 heights (each height mixed with its paired band)
    const out = [norm[0] * baseGain];
    for (let k = 0; k < 6; k++) {
      const { factor, linkedTo } = factorsIndexRef.current[k];
      const f = allFactorsRef.current[factor];
      out.push((f * norm[k + 1] + (1 - f) * norm[linkedTo + 1]) * heightGain);
    }

    // Beat kick (only on letters that are already active, in proportion) → smoothing filter
    const filters = filtersRef.current;
    for (let c = 0; c < out.length; c++) {
      const activity = Math.min(1, Math.max(0, out[c] / 100));
      const target = out[c] + kick * activity;
      const held = heldRef.current;
      const diff = target - held[c];
      if (diff > deadZone) held[c] = target - deadZone;
      else if (diff < -deadZone) held[c] = target + deadZone;
      out[c] = filters[c].filter(held[c], dt / 1000);
    }

    const base = out[0];
    const highs = out.slice(1);
    const variation = allFactorsRef.current[3];
    const order = lettersOrderRef.current;
    for (let pos = 0; pos < letters.length; pos++) {
      setAxes(pos, base, highs[order[pos]], variation);
    }
    // Dot of the i: base and height swapped
    setAxes(6, highs[4], base, variation);

    displayRef.current = { base, highs };
  };

  // ANIMATION LOOP — one update per screen refresh, no fps cap
  const startLoop = () => {
    let last = window.performance.now();
    const loop = (time) => {
      const dt = Math.min(Math.max(time - last, 1), 100);
      last = time;
      update(dt, time);
      rafID = window.requestAnimationFrame(loop);
    };
    rafID = window.requestAnimationFrame(loop);
  }

  // CREATE ANALYSERS
  const startAudio = (stream) => {
    const trackRate = stream.getAudioTracks()[0].getSettings().sampleRate;
    audioContext = new AudioContext({
      latencyHint: "interactive",
      ...(trackRate ? { sampleRate: trackRate } : {})
    });
    sampleRate = audioContext.sampleRate;
    mic = audioContext.createMediaStreamSource(stream);

    analyser = audioContext.createAnalyser();
    analyser.fftSize = fftSize;
    hiresAnalyser = audioContext.createAnalyser();
    hiresAnalyser.fftSize = hiresFftSize;
    // No built-in smoothing: the attack/release envelope does it, with much less delay
    analyser.smoothingTimeConstant = 0;
    hiresAnalyser.smoothingTimeConstant = 0;
    calculateDecibelRange(sensitivity)

    frequencyData = new Uint8Array(analyser.frequencyBinCount);
    hiresData = new Uint8Array(hiresAnalyser.frequencyBinCount);
    try {
      mic.connect(analyser);
      mic.connect(hiresAnalyser);
    } catch (err) {
      console.error(err);
    }

    adaptBoundaries(true)
    startLoop();
  };

  // SHIFT FN — ramps a factor towards its max (or back to 0) at the same speed as before
  // (valueToAdd every `duration` ms), but continuously and eased instead of in steps
  const startVariation = (index) => {
    const maxValue = index === 3 ? 100 : 1;
    const factors = allFactorsRef.current;
    if (factors[index] >= maxValue) positiveValues[index] = false;
    if (factors[index] <= 0) positiveValues[index] = true;
    const to = positiveValues[index] ? maxValue : 0;
    const steps = Math.abs(to - factors[index]) / valuesToAdd[index];
    rampsRef.current[index] = {
      from: factors[index],
      to,
      start: window.performance.now(),
      duration: steps * durationList[index],
    };
  }

  // LETTER TIMINGS
  const createLetterShifting = (index) => {
    const start = () => {
      allStartTimeouts.current.push(setTimeout(() => startVariation(index), timingStartList[index]))
    }
    start()
    allIntervals.current[index] = setInterval(start, (timingStartList[index] + durationList[index]*100))
  }

  // LETTER SHIFTING INIT
  useEffect(() => {
    createLetterShifting(0)
    createLetterShifting(1)
    createLetterShifting(2)
    createLetterShifting(3)

    return () => {
      allIntervals.current.forEach(clearInterval)
      allStartTimeouts.current.forEach(clearTimeout)
    }
  }, [])

  const adaptBoundaries = (first=false) => {
    if(highTransitionRef.current === true) return;

    const range = first ? defaultRange : computeRange();
    // Not enough music heard since the last adaptation: keep the current boundaries
    if (!range) return;

    const newHighs = makeBands(range);
    spectrumSumRef.current.fill(0);
    setLettersHigh(newHighs)

    // If this if triggered onload
    if(first) {
      setLettersOldHigh(newHighs)
      setCurrentRange(range)
      return;
    }

    // If this is a readaptation: crossfade between old and new (driven by the animation loop)
    if(highTimeoutRef.current) clearTimeout(highTimeoutRef.current)
    highTransitionIndexRef.current = 1
    transitionStartRef.current = window.performance.now()
    setHighTransition(true)

    highTimeoutRef.current = setTimeout(() => {
      setHighTransition(false)
      setLettersOldHigh(newHighs)
    }, transitionDuration + 100)

    setOldRange(currentRangeRef.current)
    setCurrentRange(range)
  }

  // Measures each letter over a few shapes and fixes its width to the average,
  // so a letter changing shape doesn't push the others around
  const lockWidths = () => {
    const steps = [0, 50, 100];
    spanRefs.current.forEach((el) => {
      if (!el) return;
      el.style.width = '';
      el.style.display = '';
      let total = 0, count = 0;
      for (const b of steps) for (const h of steps) for (const v of steps) {
        el.style.fontVariationSettings = `"BASE" ${b}, "HGHT" ${h}, "VRTN" ${v}`;
        total += el.getBoundingClientRect().width;
        count++;
      }
      el.style.fontVariationSettings = '';
      el.style.width = `${total / count}px`;
      // Flex centring lets a wider shape overflow equally on both sides
      el.style.display = 'inline-flex';
      el.style.justifyContent = 'center';
    });
    lastStyles.current = [];
  }

  useEffect(() => {
    if (!lockLetterWidths) return;
    let cancelled = false;
    document.fonts.ready.then(() => { if (!cancelled) lockWidths() });
    return () => { cancelled = true }
  }, [])

  // CONNECT MIC
  useEffect(() => {
    let cancelled = false;
    let stream;

    navigator.mediaDevices.getUserMedia({
      video: false,
      // Turn off the "phone call" processing: it adds delay and flattens music
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      }
    })
    .then((s) => {
      if (cancelled) { s.getTracks().forEach((track) => track.stop()); return; }
      stream = s;
      startAudio(s);
    })
    .catch((err) => console.log(err));

    // Set interval for live where silence might not be often detected
    if(live) {
      adaptativeInterval.current = setInterval(() => {
        adaptBoundaries()
      }, 60000)
    }

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(rafID);
      if (stream) stream.getTracks().forEach((track) => track.stop());
      if (audioContext) audioContext.close();
      clearInterval(adaptativeInterval.current);
      clearTimeout(highTimeoutRef.current);
      clearTimeout(silenceTimeOut.current);
      clearAdaptTimeOuts();
    }
  }, [])

  // Refresh the console numbers a few times per second, only while it is open
  useEffect(() => {
    const id = setInterval(() => {
      if (consoleOpenRef.current) setUiTick((tick) => tick + 1)
    }, uiRefreshMs)
    return () => clearInterval(id)
  }, [])

  useEffect(() => {
    document.body.style.backgroundColor = backgroundColor
  }, [backgroundColor])

  // Add bg & text color to url when changing
  useEffect(() => {
    const currentRoute = router.asPath.split('?')[0];

    router.push({
          pathname: currentRoute,
          query: {textColor: textColor, backgroundColor: backgroundColor}
      },
      undefined, { shallow: true }
    )
  }, [backgroundColor, textColor])

  const calculateDecibelRange = (sensitivity) => {
    // Higher sensitivity = quieter sounds already make the letters move.
    // Sensitivity 1  → min -66dB, max +6dB  (least sensitive)
    // Sensitivity 5  → min -90dB, max -10dB
    // Sensitivity 10 → min -120dB, max -30dB (most sensitive)
    const s = Number(sensitivity);
    const minDecibels = baseMinDecibels + (5 - s) * 6;
    const maxDecibels = baseMaxDecibels + (5 - s) * 4;

    [analyser, hiresAnalyser].forEach((a) => {
      if (!a) return;
      // The analyser throws if min ever becomes >= max, so set them in a safe order
      if (minDecibels >= a.maxDecibels) {
        a.maxDecibels = maxDecibels;
        a.minDecibels = minDecibels;
      } else {
        a.minDecibels = minDecibels;
        a.maxDecibels = maxDecibels;
      }
    })
  }

  useEffect(() => {
    calculateDecibelRange(sensitivity)
  }, [sensitivity])

  return (
    <div>
      <Info
      factorsIndex={factorsIndexRef.current}
      letters={letters}
      currentRange={currentRange}
      oldRange={oldRange}
      nextRange={consoleOpen ? computeRange() : null}
      nyquist={Math.round(sampleRate / 2)}
      sensitivity={sensitivity}
      setSensitivity={(value) => setSensitivity(Number(value))}
      allFactors={allFactorsRef.current}
      highTransition={highTransition}
      setTextColor={setTextColor}
      textColor={textColor}
      setBackgroundColor={setBackgroundColor}
      backgroundColor={backgroundColor}
      live={live}
      lettersOrder={lettersOrderRef.current}
      baseValue={displayRef.current.base}
      highValues={displayRef.current.highs}
      lettersHigh={lettersHigh}
      variation={allFactorsRef.current[3]}
      consoleOpen={consoleOpen}
      setConsoleOpen={setConsoleOpen}
      />
      <div className="logo" onClick={() => setConsoleOpen(false)}>
        {letters.map((letter, pos) => (
          <React.Fragment key={letter}>
            <Letter
              ref={(el) => { spanRefs.current[pos] = el }}
              letter={letter}
              textColor={textColor}
            />
            {letter === 'i' && (
              <Letter
                ref={(el) => { spanRefs.current[6] = el }}
                letter={'.'}
                textColor={textColor}
              />
            )}
          </React.Fragment>
        ))}
      </div>
    </div>
  );
}
