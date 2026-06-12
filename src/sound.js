// Procedural audio for MAGACraft. Everything is synthesized at runtime with the
// Web Audio API — no audio files, no network. A single AudioContext drives a
// master GainNode that handles muting and master volume; individual SFX build
// tiny throwaway oscillator/noise graphs with short ADSR envelopes so nothing
// clicks. One shared noise buffer is reused for every noise-based effect.

const MASTER_VOLUME = 0.6; // sensible default ceiling for the master gain

// Internal state. Nothing is created until init() runs from a user gesture,
// because browsers won't let an AudioContext start outside of one.
let ctx = null;          // the AudioContext (null until init)
let master = null;       // master GainNode -> destination
let noiseBuffer = null;  // shared white-noise buffer, built once
let muted = false;
let volume = MASTER_VOLUME;

// Music-bed state, all torn down cleanly on stopMusic().
let musicGain = null;    // sub-bus for the background music
let musicTimer = null;   // setInterval handle for the note scheduler
let musicPlaying = false;
let musicStep = 0;       // index into the chord progression

// --- helpers --------------------------------------------------------------

// Current audio clock time, or 0 if we have no context yet.
function now() {
  return ctx ? ctx.currentTime : 0;
}

// Build (once) a 1-second mono white-noise buffer we can reuse everywhere.
function getNoiseBuffer() {
  if (noiseBuffer) return noiseBuffer;
  const len = ctx.sampleRate; // 1 second
  noiseBuffer = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = noiseBuffer.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
  return noiseBuffer;
}

// Apply a compact attack/decay envelope to a gain node and schedule cleanup.
// gain ramps 0 -> peak over `attack`, then exponentially down to ~0 by
// `attack + decay`. Returns the stop time so callers can stop their sources.
function envelope(gainNode, peak, attack, decay, startAt) {
  const g = gainNode.gain;
  const t = startAt;
  g.cancelScheduledValues(t);
  g.setValueAtTime(0.0001, t);
  g.linearRampToValueAtTime(peak, t + attack);
  // Exponential decay sounds more natural than linear; never ramp to a literal 0.
  g.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  return t + attack + decay;
}

// Spin up a one-shot oscillator. `freq` may be a [from, to] pair for a glide.
// Returns { osc, gain } already connected to the master bus.
function tone(type, freq, peak, attack, decay, startAt, dest) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  if (Array.isArray(freq)) {
    osc.frequency.setValueAtTime(freq[0], startAt);
    osc.frequency.exponentialRampToValueAtTime(Math.max(1, freq[1]), startAt + attack + decay);
  } else {
    osc.frequency.setValueAtTime(freq, startAt);
  }
  osc.connect(gain);
  gain.connect(dest || master);
  const stop = envelope(gain, peak, attack, decay, startAt);
  osc.start(startAt);
  osc.stop(stop + 0.02);
  return { osc, gain };
}

// Spin up a one-shot noise burst through an optional band/low/high-pass filter.
function noise(peak, attack, decay, startAt, filter, dest) {
  const src = ctx.createBufferSource();
  src.buffer = getNoiseBuffer();
  // Randomize the start offset so repeated hits don't sound identical.
  const offset = Math.random() * 0.5;
  const gain = ctx.createGain();
  let node = src;
  if (filter) {
    const f = ctx.createBiquadFilter();
    f.type = filter.type || 'bandpass';
    f.frequency.setValueAtTime(filter.freq || 1000, startAt);
    if (filter.freqTo) {
      f.frequency.exponentialRampToValueAtTime(Math.max(40, filter.freqTo), startAt + attack + decay);
    }
    if (filter.q != null) f.Q.value = filter.q;
    node.connect(f);
    node = f;
  }
  node.connect(gain);
  gain.connect(dest || master);
  const stop = envelope(gain, peak, attack, decay, startAt);
  src.start(startAt, offset);
  src.stop(stop + 0.02);
  return { src, gain };
}

// --- SFX definitions ------------------------------------------------------
// Each entry is a function that builds its graph relative to the supplied start
// time `t`. Keep these cheap — "step" especially gets fired constantly.

const SFX = {
  // Block breaking: filtered noise crunch whose pitch drops as it decays.
  break(t) {
    noise(0.5, 0.002, 0.16, t, { type: 'bandpass', freq: 1800, freqTo: 400, q: 0.8 });
    tone('square', [220, 90], 0.12, 0.002, 0.14, t);
  },

  // Block placed: short woody thunk (low triangle + a touch of noise body).
  place(t) {
    tone('triangle', [320, 160], 0.4, 0.004, 0.12, t);
    noise(0.12, 0.002, 0.05, t, { type: 'lowpass', freq: 900 });
  },

  // Footstep: extremely cheap low-passed noise blip; called every few frames.
  step(t) {
    noise(0.12, 0.003, 0.045, t, { type: 'lowpass', freq: 700, q: 0.6 });
  },

  // Jump: small upward chirp.
  jump(t) {
    tone('sine', [300, 620], 0.25, 0.004, 0.13, t);
  },

  // Land: soft low thud.
  land(t) {
    tone('sine', [180, 70], 0.4, 0.004, 0.16, t);
    noise(0.1, 0.002, 0.06, t, { type: 'lowpass', freq: 500 });
  },

  // Hurt: harsh descending sawtooth — the "ow".
  hurt(t) {
    tone('sawtooth', [440, 130], 0.45, 0.004, 0.28, t);
  },

  // Mob hurt: grunt-ish lower, raspier blip.
  mobHurt(t) {
    tone('square', [200, 110], 0.35, 0.004, 0.18, t);
    noise(0.12, 0.002, 0.1, t, { type: 'bandpass', freq: 600, q: 1.5 });
  },

  // Explosion: bright noise burst on top of a deep low boom.
  explode(t) {
    noise(0.7, 0.002, 0.5, t, { type: 'lowpass', freq: 2200, freqTo: 200, q: 0.5 });
    tone('sine', [120, 30], 0.7, 0.01, 0.7, t);
    tone('triangle', [80, 24], 0.4, 0.01, 0.6, t);
  },

  // Eat: a few quick chewing blips, scheduled in sequence.
  eat(t) {
    for (let i = 0; i < 3; i++) {
      const dt = t + i * 0.12;
      tone('triangle', [180 + Math.random() * 60, 120], 0.25, 0.004, 0.07, dt);
      noise(0.08, 0.002, 0.04, dt, { type: 'lowpass', freq: 800 });
    }
  },

  // Select: tiny high-pitched menu tick.
  select(t) {
    tone('square', 880, 0.18, 0.002, 0.05, t);
  },

  // Open: rising two-note "whoosh" for opening a menu/inventory.
  open(t) {
    tone('sine', [400, 700], 0.22, 0.006, 0.12, t);
    tone('sine', [600, 1050], 0.16, 0.01, 0.14, t + 0.04);
  },

  // Error / denied action: short low buzzy double-blip.
  deny(t) {
    tone('square', 150, 0.3, 0.004, 0.09, t);
    tone('square', 120, 0.3, 0.004, 0.1, t + 0.11);
  },
};
// Aliases for the requested alternate spelling.
SFX.place_fail = SFX.deny;

// Win fanfare: a cheery ascending major arpeggio. Built separately so we can
// schedule several notes off one call.
SFX.win = function (t) {
  const notes = [523.25, 659.25, 783.99, 1046.5]; // C5 E5 G5 C6
  notes.forEach((f, i) => {
    const dt = t + i * 0.12;
    tone('triangle', f, 0.3, 0.006, i === notes.length - 1 ? 0.4 : 0.16, dt);
  });
};

// --- Zombies-mode stingers (WAW Nacht der Untoten homages) ----------------

// Round start: the rising, dread-building scream + low boom as the horde comes.
SFX.round_start = function (t) {
  tone('sawtooth', [110, 540], 0.32, 0.4, 1.1, t);            // rising banshee
  tone('square', [70, 300], 0.16, 0.5, 1.0, t + 0.05);
  noise(0.4, 0.6, 1.0, t, { type: 'bandpass', freq: 300, freqTo: 2600, q: 1.2 }); // air rush up
  tone('sine', [60, 30], 0.6, 0.02, 1.3, t + 0.2);            // sub boom
};

// Round end: eerie descending drone + whispering noise sweep + slow heartbeat.
SFX.round_end = function (t) {
  tone('sawtooth', [330, 70], 0.28, 0.6, 1.8, t);            // falling drone
  tone('sine', [220, 48], 0.18, 0.4, 2.0, t + 0.1);
  noise(0.22, 0.8, 1.8, t, { type: 'bandpass', freq: 1800, freqTo: 220, q: 2.2 }); // whispers down
  for (let i = 0; i < 3; i++) {                               // distant heartbeat
    const dt = t + 0.3 + i * 0.7;
    tone('sine', [60, 34], 0.5, 0.01, 0.18, dt);
    tone('sine', [55, 30], 0.4, 0.01, 0.16, dt + 0.18);
  }
};

// Low zombie growl/groan.
SFX.zombie_growl = function (t) {
  tone('sawtooth', [85, 60], 0.2, 0.05, 0.5, t);
  noise(0.14, 0.04, 0.45, t, { type: 'lowpass', freq: 420, q: 1.5 });
};

// Purchase: a cash-register "cha-ching".
SFX.purchase = function (t) {
  tone('square', 1320, 0.22, 0.002, 0.07, t);
  tone('square', 1760, 0.22, 0.004, 0.16, t + 0.07);
  noise(0.1, 0.002, 0.05, t, { type: 'highpass', freq: 4000 });
};

// Power-up grabbed (Max Ammo / Insta-Kill): sparkly ascending arpeggio.
SFX.powerup = function (t) {
  const notes = [659.25, 880, 1046.5, 1318.5, 1760];
  notes.forEach((f, i) => tone('triangle', f, 0.26, 0.004, 0.18, t + i * 0.08));
};

// Player downed: stuttering descending tone + heartbeat.
SFX.downed = function (t) {
  tone('sawtooth', [300, 60], 0.4, 0.02, 0.9, t);
  for (let i = 0; i < 4; i++) tone('sine', [58, 32], 0.5, 0.01, 0.16, t + 0.15 + i * 0.32);
};

// Revive: warm rising recovery tone.
SFX.revive = function (t) {
  tone('sine', [180, 520], 0.3, 0.03, 0.5, t);
  tone('triangle', [360, 780], 0.2, 0.05, 0.5, t + 0.06);
};

// Earning points: tiny coin blip.
SFX.point = function (t) {
  tone('square', [1200, 1500], 0.12, 0.002, 0.05, t);
};

// --- background music bed -------------------------------------------------
// A cheesy, low-volume patriotic-ish chiptune: a I–IV–V–I progression in C
// major, each step playing a broken triad as a little arpeggio. Notes are
// scheduled by a lightweight setInterval that looks slightly ahead of the clock.

// Chord progression as root-triad note sets (Hz), C major: C - F - G - C.
const MUSIC_CHORDS = [
  [261.63, 329.63, 392.0],   // C major
  [349.23, 440.0, 523.25],   // F major
  [392.0, 493.88, 587.33],   // G major
  [261.63, 329.63, 392.0],   // C major
];
const MUSIC_STEP_DUR = 0.5;  // seconds per chord step
const MUSIC_NOTE_GAP = MUSIC_STEP_DUR / 3; // arpeggio note spacing

// Schedule one chord step's arpeggio (plus a soft bass note) at `startAt`.
function scheduleMusicStep(startAt) {
  if (!musicGain) return;
  const chord = MUSIC_CHORDS[musicStep % MUSIC_CHORDS.length];
  // Arpeggiate the triad as three short plucks.
  chord.forEach((f, i) => {
    const dt = startAt + i * MUSIC_NOTE_GAP;
    tone('triangle', f, 0.18, 0.01, MUSIC_NOTE_GAP * 0.9, dt, musicGain);
  });
  // A soft octave-down bass under the root to give it a marching feel.
  tone('sine', chord[0] / 2, 0.16, 0.02, MUSIC_STEP_DUR * 0.9, startAt, musicGain);
  musicStep++;
}

// --- public API -----------------------------------------------------------

export const Sound = {
  // Lazily create the AudioContext. Safe to call repeatedly. Must originate
  // from a user gesture so the context isn't born suspended.
  init() {
    if (ctx) {
      // Already initialized — just make sure it's running (e.g. resumed gesture).
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return; // no Web Audio support — every method will no-op.
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = muted ? 0 : volume;
    master.connect(ctx.destination);
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  },

  // Play a named one-shot effect. Unknown names and an uninitialized context
  // both no-op silently. `opts.when` (seconds from now) is optional.
  play(name, opts) {
    if (!ctx || !master || muted) return;
    const fn = SFX[name];
    if (typeof fn !== 'function') return; // unknown name — never throw.
    // Chrome can suspend the context between gestures; nudge it back awake.
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    const when = now() + (opts && opts.when ? opts.when : 0);
    try {
      fn(when);
    } catch (e) {
      // Defensive: a scheduling hiccup should never crash the game loop.
    }
  },

  // Mute/unmute everything by collapsing the master gain.
  setMuted(m) {
    muted = !!m;
    if (master) {
      master.gain.cancelScheduledValues(now());
      master.gain.setTargetAtTime(muted ? 0 : volume, now(), 0.01);
    }
  },

  isMuted() {
    return muted;
  },

  // Master volume in 0..1, scaled by our default ceiling.
  setVolume(v01) {
    const clamped = Math.max(0, Math.min(1, Number(v01) || 0));
    volume = clamped * MASTER_VOLUME;
    if (master && !muted) {
      master.gain.cancelScheduledValues(now());
      master.gain.setTargetAtTime(volume, now(), 0.01);
    }
  },

  // Start the looping music bed. No-op if not initialized or already running.
  startMusic() {
    if (!ctx || !master || musicPlaying) return;
    musicPlaying = true;
    musicStep = 0;
    musicGain = ctx.createGain();
    musicGain.gain.value = 0.25; // keep the bed well under the SFX.
    musicGain.connect(master);

    // Scheduler: keep a small queue of upcoming steps filled. We track the next
    // step's start time and advance it as we schedule, looking ~1 step ahead.
    let nextTime = now() + 0.1;
    const scheduleAhead = () => {
      if (!musicPlaying) return;
      // Schedule every step whose start is within our look-ahead window.
      while (nextTime < now() + MUSIC_STEP_DUR) {
        scheduleMusicStep(nextTime);
        nextTime += MUSIC_STEP_DUR;
      }
    };
    scheduleAhead();
    // 1/4-step polling comfortably keeps the queue ahead of the clock.
    musicTimer = setInterval(scheduleAhead, (MUSIC_STEP_DUR * 1000) / 4);
  },

  // Stop the music bed and tear down its graph cleanly.
  stopMusic() {
    musicPlaying = false;
    if (musicTimer) {
      clearInterval(musicTimer);
      musicTimer = null;
    }
    if (musicGain) {
      // Quick fade-out to avoid a click, then disconnect.
      const g = musicGain;
      g.gain.cancelScheduledValues(now());
      g.gain.setTargetAtTime(0, now(), 0.05);
      setTimeout(() => {
        try {
          g.disconnect();
        } catch (e) {
          /* already gone */
        }
      }, 300);
      musicGain = null;
    }
  },
};

export default Sound;
