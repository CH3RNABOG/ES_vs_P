// =====================================================================
//  AUDIO: sound effects + level music
//  Everything is synthesized live with the browser's built-in Web Audio
//  API, so there are no sound files to download.
//
//  What sketch.js calls:
//    GameAudio.unlock()          call on any key press / tap (browsers
//                                 won't play sound before that)
//    GameAudio.chomp()           regular pellet
//    GameAudio.roar(stageIndex)  power pellet (the animal's own call: a real
//                                 recording, or a synthesized one if it fails)
//    GameAudio.eatPoacher()      scared poacher eaten
//    GameAudio.bug(isBig, kind)  bonus round: ant / termite eaten (kind 'turtle':
//                                 sponge = water whoosh, jellyfish = wooden bubble
//                                 click, both real recordings, see SFX_DATA)
//    GameAudio.die()             lost a life
//    GameAudio.jingle(kind)      stage cleared / bonus won / game won
//    GameAudio.timeUp(kind)      bonus round ran out of time
//    GameAudio.music(track, intense, speed)
//                                0-4 = stage number, 'bonus', or null = stop.
//                                intense = true is fear mode. It uses FEAR_DROP /
//                                FEAR_BOOST below, which are set so fear mode
//                                sounds exactly like normal mode
//                                speed = tempo multiplier (1 = normal; goes up
//                                each round through the animals)
//    GameAudio.toggleMute()      M key
//    GameAudio.setPaused(true)   pause menu: freezes all sound (false = carry on)
// =====================================================================

const GameAudio = (function () {
  const MASTER_VOL = 0.9;
  const MUSIC_VOL = 0.3;       // music loudness (sound effects are louder on purpose)
  const FEAR_DROP = 0;         // fear mode: how far the music drops, in semitones. 0 = sounds the SAME as normal mode. (24 = two octaves lower, like before)
  const FEAR_BOOST = 1;        // fear mode: volume boost for the lowered notes. 1 = same volume as normal mode. (1.5 = like before)

  let ctx = null, master, sfxBus, musicBus, noiseBuf, pulse25;
  let muted = false;
  let audioPaused = false;     // true while the pause menu is open
  let wakaFlip = false;
  let playing = null;          // the music track that is currently running

  // the real animal recordings (data is at the very bottom of this file).
  // Same order as SPECIES: Lion, Snow Leopard, Tiger, Rhino, Elephant.
  const CALL_ORDER = ['lion', 'snow', 'tiger', 'rhino', 'elephant'];
  const CALL_VOLUME = 1.0;     // loudness of the recordings
  const callBuffers = [];      // decoded recordings
  let callPlaying = null;

  // sea turtle round recordings (data is at the bottom of this file, in SFX_DATA)
  const SPONGE_VOLUME = 0.22;  // loudness of the water whoosh (eating a sponge)
  const JELLY_VOLUME = 0.5;    // loudness of the bubble click (eating a jellyfish)
  const sfxBuffers = {};       // decoded: sfxBuffers.sponge, sfxBuffers.jelly


  // ---------------------------------------------------------------
  //  SETUP
  // ---------------------------------------------------------------
  function init() {
    if (ctx) return true;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return false;
    ctx = new AC();

    // a soft limiter so stacked sounds never clip
    const comp = ctx.createDynamicsCompressor();
    comp.connect(ctx.destination);
    master = ctx.createGain();
    master.gain.value = muted ? 0 : MASTER_VOL;
    master.connect(comp);
    sfxBus = ctx.createGain();
    sfxBus.connect(master);
    musicBus = ctx.createGain();
    musicBus.gain.value = MUSIC_VOL;
    musicBus.connect(master);

    // two seconds of white noise, reused for breath / drums / crunches
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) { d[i] = Math.random() * 2 - 1; }

    // a thin "chiptune" pulse wave (25% duty cycle)
    const re = new Float32Array(32), im = new Float32Array(32);
    for (let n = 1; n < 32; n++) { re[n] = (2 / (n * Math.PI)) * Math.sin(n * Math.PI * 0.25); }
    pulse25 = ctx.createPeriodicWave(re, im);
    loadCalls();
    loadSfx();
    return true;
  }

  // decode the embedded recordings (takes a few milliseconds, once)
  function loadCalls() {
    if (typeof CALL_DATA === 'undefined') { return; }
    CALL_ORDER.forEach(function (name, i) {
      try {
        const bin = atob(CALL_DATA[name]);
        const bytes = new Uint8Array(bin.length);
        for (let j = 0; j < bin.length; j++) { bytes[j] = bin.charCodeAt(j); }
        const p = ctx.decodeAudioData(bytes.buffer, function (buf) { callBuffers[i] = buf; }, function () {});
        if (p && p.catch) { p.catch(function () {}); }
      } catch (e) { /* no recording: the synthesized call is used instead */ }
    });
  }

  // decode the sea turtle round sound clips (once)
  function loadSfx() {
    if (typeof SFX_DATA === 'undefined') { return; }
    Object.keys(SFX_DATA).forEach(function (name) {
      try {
        const bin = atob(SFX_DATA[name]);
        const bytes = new Uint8Array(bin.length);
        for (let j = 0; j < bin.length; j++) { bytes[j] = bin.charCodeAt(j); }
        const p = ctx.decodeAudioData(bytes.buffer, function (buf) { sfxBuffers[name] = buf; }, function () {});
        if (p && p.catch) { p.catch(function () {}); }
      } catch (e) { /* no clip: the synthesized sound is used instead */ }
    });
  }

  // plays part of a recording. o = { offset, dur, rate, fadeIn, fadeOut } (seconds)
  function playSample(buf, vol, o) {
    o = o || {};
    const rate = o.rate || 1;
    const offset = o.offset || 0;
    const dur = o.dur || (buf.duration - offset);
    const outLen = dur / rate;                          // how long it actually plays
    const fin = o.fadeIn || 0.003, fout = Math.min(o.fadeOut || 0.03, outLen * 0.5);
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rate;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + fin);
    g.gain.setValueAtTime(vol, t + Math.max(fin, outLen - fout));
    g.gain.exponentialRampToValueAtTime(0.0001, t + outLen);
    src.connect(g);
    g.connect(sfxBus);
    src.start(t, offset, dur);
  }

  function playCall(buf) {
    if (callPlaying) {                      // cut off a call that's still going
      callPlaying.g.gain.setTargetAtTime(0, ctx.currentTime, 0.02);
      callPlaying.src.stop(ctx.currentTime + 0.12);
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const g = ctx.createGain();
    g.gain.value = CALL_VOLUME;
    src.connect(g);
    g.connect(sfxBus);
    src.start();
    callPlaying = { src: src, g: g };
  }

  function unlock() {
    if (!init()) return;
    if (ctx.state === 'suspended' && !audioPaused) { ctx.resume(); }
  }

  // pause menu: freezes / unfreezes ALL sound. The music carries on from the
  // exact spot it stopped at.
  function setPaused(p) {
    audioPaused = p;
    if (!ctx) return;
    if (p) { ctx.suspend(); } else { ctx.resume(); }
  }

  function toggleMute() {
    muted = !muted;
    if (ctx) { master.gain.value = muted ? 0 : MASTER_VOL; }
    return muted;
  }

  // don't burn CPU / play music while the tab is hidden
  document.addEventListener('visibilitychange', function () {
    if (!ctx) return;
    if (document.hidden) { ctx.suspend(); } else if (!audioPaused) { ctx.resume(); }
  });


  // ---------------------------------------------------------------
  //  BUILDING BLOCKS
  // ---------------------------------------------------------------

  // one oscillator note with a volume envelope.
  //   f / f2 = start / end frequency (Hz)    dur = seconds    vol = loudness
  //   hold = stay at full volume, only fade at the very end (chiptune style)
  //   lp / lp2 = low-pass filter start / end frequency (makes it mellower)
  function tone(o) {
    const t = ctx.currentTime + (o.delay || 0);
    const dur = o.dur;
    const osc = ctx.createOscillator();
    if (o.wave) { osc.setPeriodicWave(o.wave); } else { osc.type = o.type || 'square'; }
    osc.frequency.setValueAtTime(o.f, t);
    if (o.f2) { osc.frequency.exponentialRampToValueAtTime(o.f2, t + dur); }

    const g = ctx.createGain();
    const a = Math.min(o.attack === undefined ? 0.005 : o.attack, dur * 0.5);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(o.vol, t + a);
    if (o.hold) { g.gain.setValueAtTime(o.vol, Math.max(t + a, t + dur - 0.03)); }
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);

    let last = osc;
    if (o.lp) {
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.setValueAtTime(o.lp, t);
      if (o.lp2) { f.frequency.exponentialRampToValueAtTime(o.lp2, t + dur); }
      osc.connect(f);
      last = f;
    }
    last.connect(g);
    g.connect(o.bus || sfxBus);
    osc.start(t);
    osc.stop(t + dur + 0.05);
  }

  // a burst of filtered noise (breath, snorts, drum snaps, crunches)
  function noise(o) {
    const t = ctx.currentTime + (o.delay || 0);
    const dur = o.dur;
    const src = ctx.createBufferSource();
    src.buffer = noiseBuf;
    src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = o.type || 'bandpass';
    f.Q.value = o.q || 1;
    f.frequency.setValueAtTime(o.f, t);
    if (o.f2) { f.frequency.exponentialRampToValueAtTime(o.f2, t + dur); }
    const g = ctx.createGain();
    const a = Math.min(o.attack === undefined ? 0.003 : o.attack, dur * 0.5);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(o.vol, t + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f);
    f.connect(g);
    g.connect(o.bus || sfxBus);
    src.start(t, Math.random());
    src.stop(t + dur + 0.05);
  }

  // an "animal throat": buzzing oscillators -> filter -> (optional) growl
  // rattle. Used for roars, yowls and trumpets.
  //   pitch  = [[timeFraction, Hz], ...]  the pitch contour over the call
  //   lp     = [start, end] low-pass cutoff (opens/closes the mouth)
  //   rattle = growl speed in Hz (0 / missing = smooth tone)
  //   vib    = { hz, depth } wobble in the pitch
  //   layers = [[waveType, detuneCents], ...] extra stacked oscillators
  //   noise  = { vol, f } breathy hiss under the call
  function voice(o) {
    const t = ctx.currentTime + (o.delay || 0);
    const dur = o.dur;
    const a = o.attack || 0.05;

    const out = ctx.createGain();
    out.gain.setValueAtTime(0.0001, t);
    out.gain.linearRampToValueAtTime(o.vol, t + a);
    out.gain.exponentialRampToValueAtTime(o.vol * 0.6, t + dur * 0.65);
    out.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    out.connect(sfxBus);

    const am = ctx.createGain();
    am.gain.value = o.rattle ? 0.55 : 1;
    am.connect(out);

    const filt = ctx.createBiquadFilter();
    filt.type = 'lowpass';
    filt.Q.value = o.q || 2;
    filt.frequency.setValueAtTime(o.lp[0], t);
    filt.frequency.linearRampToValueAtTime(o.lp[1], t + dur);
    filt.connect(am);

    if (o.rattle) {
      const lfo = ctx.createOscillator();
      lfo.frequency.value = o.rattle;
      const lg = ctx.createGain();
      lg.gain.value = 0.45;
      lfo.connect(lg);
      lg.connect(am.gain);
      lfo.start(t);
      lfo.stop(t + dur + 0.05);
    }

    (o.layers || [['sawtooth', 0]]).forEach(function (layer) {
      const osc = ctx.createOscillator();
      osc.type = layer[0];
      osc.detune.value = layer[1];
      osc.frequency.setValueAtTime(o.pitch[0][1], t);
      for (let i = 1; i < o.pitch.length; i++) {
        osc.frequency.linearRampToValueAtTime(o.pitch[i][1], t + o.pitch[i][0] * dur);
      }
      if (o.vib) {
        const vl = ctx.createOscillator();
        vl.frequency.value = o.vib.hz;
        const vg = ctx.createGain();
        vg.gain.value = o.vib.depth;
        vl.connect(vg);
        vg.connect(osc.frequency);
        vl.start(t);
        vl.stop(t + dur + 0.05);
      }
      osc.connect(filt);
      osc.start(t);
      osc.stop(t + dur + 0.05);
    });

    if (o.noise) {
      noise({ type: 'bandpass', f: o.noise.f, q: 0.8, dur: dur, vol: o.noise.vol, delay: o.delay, attack: a });
    }
  }

  // lower the music for a moment so a big sound can be heard
  function duck(seconds) {
    const t = ctx.currentTime;
    const g = musicBus.gain;
    g.cancelScheduledValues(t);
    g.setValueAtTime(g.value, t);
    g.linearRampToValueAtTime(MUSIC_VOL * 0.3, t + 0.05);
    g.setValueAtTime(MUSIC_VOL * 0.3, t + seconds);
    g.linearRampToValueAtTime(MUSIC_VOL, t + seconds + 0.4);
  }


  // ---------------------------------------------------------------
  //  SOUND EFFECTS
  // ---------------------------------------------------------------

  // regular pellet: a quiet "waka" that flips up / down each time
  function chomp() {
    if (!ctx) return;
    wakaFlip = !wakaFlip;
    tone({ type: 'triangle', f: wakaFlip ? 300 : 560, f2: wakaFlip ? 560 : 300, dur: 0.075, vol: 0.09, attack: 0.004 });
  }

  // Synthesized backup calls, in the same order as SPECIES. They only play
  // if a recording is missing. Each returns how long it lasts (so the music
  // can duck under it).
  const CALLS = [
    // Lion: a rising, rattling roar that ends in two huffing grunts
    function lion() {
      voice({ dur: 1.4, vol: 0.38, attack: 0.1, pitch: [[0, 65], [0.2, 125], [0.5, 140], [1, 45]],
              lp: [1200, 350], q: 5, rattle: 24, layers: [['sawtooth', 0], ['sawtooth', 14]],
              noise: { vol: 0.1, f: 600 } });
      voice({ delay: 1.35, dur: 0.2, vol: 0.3, attack: 0.02, pitch: [[0, 95], [1, 60]], lp: [600, 250], rattle: 30 });
      voice({ delay: 1.62, dur: 0.2, vol: 0.3, attack: 0.02, pitch: [[0, 90], [1, 55]], lp: [600, 250], rattle: 30 });
      return 1.9;
    },
    // Snow leopard: they can't truly roar, so it's a high wailing yowl
    function snowLeopard() {
      noise({ type: 'bandpass', f: 1500, f2: 700, q: 1.2, dur: 0.12, vol: 0.2 });   // little chuff first
      voice({ delay: 0.1, dur: 1.0, vol: 0.32, attack: 0.08, pitch: [[0, 320], [0.3, 580], [0.6, 500], [1, 230]],
              lp: [3000, 1200], q: 2, rattle: 12, vib: { hz: 6, depth: 14 },
              layers: [['sawtooth', 0], ['sawtooth', 8]], noise: { vol: 0.07, f: 2500 } });
      return 1.2;
    },
    // Tiger: a deep double roar ("AAA-OUGH")
    function tiger() {
      voice({ dur: 0.85, vol: 0.4, attack: 0.04, pitch: [[0, 100], [0.15, 200], [0.5, 170], [1, 70]],
              lp: [1800, 500], q: 4, rattle: 38, layers: [['sawtooth', 0], ['sawtooth', 10]],
              noise: { vol: 0.16, f: 900 } });
      voice({ delay: 0.7, dur: 0.75, vol: 0.4, attack: 0.03, pitch: [[0, 90], [0.2, 170], [1, 55]],
              lp: [1500, 400], q: 4, rattle: 34, layers: [['sawtooth', 0], ['sawtooth', 10]],
              noise: { vol: 0.14, f: 800 } });
      return 1.55;
    },
    // Black rhino: two snorts, then a low bellow
    function rhino() {
      noise({ type: 'bandpass', f: 1000, f2: 250, q: 1.2, dur: 0.26, vol: 0.45 });
      noise({ delay: 0.3, type: 'bandpass', f: 900, f2: 220, q: 1.2, dur: 0.26, vol: 0.45 });
      voice({ delay: 0.6, dur: 0.75, vol: 0.4, attack: 0.05, pitch: [[0, 85], [0.3, 115], [1, 55]],
              lp: [800, 250], q: 3, rattle: 18, layers: [['sawtooth', 0], ['square', 6]],
              noise: { vol: 0.08, f: 500 } });
      return 1.4;
    },
    // Forest elephant: a bright trumpet blast over a deep rumble
    function elephant() {
      noise({ type: 'bandpass', f: 1800, q: 1, dur: 0.1, vol: 0.18 });               // breath
      voice({ dur: 1.35, vol: 0.28, attack: 0.05, pitch: [[0, 300], [0.12, 640], [0.7, 700], [1, 420]],
              lp: [3500, 2500], q: 2, vib: { hz: 7, depth: 18 },
              layers: [['sawtooth', 0], ['square', 14], ['sawtooth', -9]] });
      voice({ dur: 1.35, vol: 0.2, attack: 0.1, pitch: [[0, 62], [1, 48]], lp: [220, 160], q: 1, rattle: 22 });
      return 1.4;
    }
  ];

  function roar(speciesIndex) {
    if (!ctx) return;
    const i = speciesIndex % CALLS.length;
    if (callBuffers[i]) {
      playCall(callBuffers[i]);
      duck(callBuffers[i].duration);
    } else {
      duck(CALLS[i]());
    }
  }

  // scared poacher eaten: CHOMP, CHOMP, a couple of crunches, then a gulp
  function eatPoacher() {
    if (!ctx) return;
    [0, 0.13].forEach(function (d, i) {
      tone({ type: 'triangle', f: i ? 330 : 430, f2: 100, dur: 0.1, vol: 0.34, attack: 0.003, delay: d });   // jaw thump
      noise({ type: 'bandpass', f: 2800, f2: 1100, q: 0.9, dur: 0.08, vol: 0.4, delay: d });               // crunch
      noise({ type: 'highpass', f: 5000, dur: 0.02, vol: 0.25, delay: d });                                 // teeth snap
    });
    [0.28, 0.34].forEach(function (d) {                                                                      // chewing
      noise({ type: 'bandpass', f: 2200, f2: 1000, q: 1.2, dur: 0.05, vol: 0.2, delay: d });
    });
    tone({ type: 'sine', f: 280, f2: 90, dur: 0.17, vol: 0.2, attack: 0.01, delay: 0.44 });                  // gulp
  }

  // bonus round: a tiny crunch for an ant / termite, a chime for the big ones
  // kind 'turtle' (the sea turtle round): a soft squishy bloop for a sponge,
  // a glassy, shimmering zap for a jellyfish.
  function bug(big, kind) {
    if (!ctx) return;
    if (kind === 'turtle') {
      if (big && sfxBuffers.jelly) {                                              // jellyfish: wooden bubble click
        playSample(sfxBuffers.jelly, JELLY_VOLUME);
        return;
      }
      if (!big && sfxBuffers.sponge) {                                            // sponge: a soft slice of water whoosh
        const b = sfxBuffers.sponge;
        playSample(b, SPONGE_VOLUME, {
          offset: Math.random() * (b.duration - 0.4),                             // a different bit each time
          dur: 0.3, rate: 0.92 + Math.random() * 0.16, fadeIn: 0.05, fadeOut: 0.12
        });
        return;
      }
      if (big) {                                                                  // (fallback) jellyfish: rising zap + glassy chimes
        tone({ type: 'sine', f: 330, f2: 1250, dur: 0.28, vol: 0.1, attack: 0.01, lp: 4000 });
        tone({ type: 'sine', f: 1319, dur: 0.4, vol: 0.09, delay: 0.05 });
        tone({ type: 'sine', f: 1760, dur: 0.45, vol: 0.08, delay: 0.12 });
        tone({ type: 'sine', f: 2349, dur: 0.5, vol: 0.06, delay: 0.2 });
        noise({ type: 'highpass', f: 5000, dur: 0.18, vol: 0.05, attack: 0.02 });
      } else {                                                                    // sponge: soft bloop + squish
        const f = 380 + Math.random() * 160;
        tone({ type: 'sine', f: f, f2: f * 0.5, dur: 0.09, vol: 0.1, attack: 0.004 });
        noise({ type: 'lowpass', f: 1200, f2: 400, q: 0.7, dur: 0.06, vol: 0.05 });
      }
      return;
    }
    noise({ type: 'highpass', f: 3000, dur: 0.035, vol: 0.08 });
    tone({ type: 'triangle', f: 900 + Math.random() * 500, dur: 0.05, vol: 0.05 });
    if (big) {
      tone({ type: 'sine', f: 1568, dur: 0.3, vol: 0.12 });
      tone({ type: 'sine', f: 2093, dur: 0.35, vol: 0.1, delay: 0.08 });
    }
  }

  // lost a life: classic "wah wah wah wahhh"
  function die() {
    if (!ctx) return;
    for (let i = 0; i < 3; i++) {
      tone({ type: 'square', f: 520 - i * 70, f2: 440 - i * 70, dur: 0.14, vol: 0.14, delay: i * 0.16, lp: 2500 });
    }
    tone({ type: 'square', f: 300, f2: 60, dur: 0.6, vol: 0.14, delay: 0.5, lp: 2000 });
  }

  // stage cleared / bonus won / game won: a rising arpeggio
  function jingle(kind) {
    if (!ctx) return;
    if (kind === 'turtle') {                      // sea turtle round: glassy arpeggio + a few bubbles
      [523, 659, 784, 1047, 1319, 1568].forEach(function (f, i) {
        tone({ type: 'sine', f: f, dur: i === 5 ? 0.7 : 0.28, vol: 0.23, delay: i * 0.1, attack: 0.01 });
        tone({ type: 'sine', f: f * 2.76, dur: 0.15, vol: 0.05, delay: i * 0.1 });
      });
      [0.05, 0.22, 0.4, 0.55].forEach(function (d) {
        tone({ type: 'sine', f: 500 + Math.random() * 300, f2: 1200, dur: 0.08, vol: 0.05, delay: d });
      });
      return;
    }
    [523, 659, 784, 1047, 1319].forEach(function (f, i) {
      tone({ type: 'square', f: f, dur: i === 4 ? 0.45 : 0.1, vol: 0.14, delay: i * 0.1, hold: true, lp: 4000 });
    });
  }

  // bonus round out of time: three gentle falling notes
  function timeUp(kind) {
    if (!ctx) return;
    if (kind === 'turtle') {                      // three soft falling notes, then a sinking bubble
      [440, 370, 294].forEach(function (f, i) {
        tone({ type: 'sine', f: f, dur: 0.3, vol: 0.12, delay: i * 0.22, attack: 0.01 });
      });
      tone({ type: 'sine', f: 600, f2: 220, dur: 0.14, vol: 0.09, delay: 0.7 });
      return;
    }
    [440, 370, 294].forEach(function (f, i) {
      tone({ type: 'triangle', f: f, dur: 0.22, vol: 0.14, delay: i * 0.2 });
    });
  }


  // ---------------------------------------------------------------
  //  MUSIC
  //  Each track loops forever. A track is a tempo, a scale, and a list
  //  of layers. Melody layers are written as scale degrees (0 = the
  //  root note, 1 = next note of the scale, 5 = one step up the scale,
  //  -1 = one step below the root...), "." = silence, one token per
  //  step. Drum layers use letters: x = hit, X = accented hit, . = none.
  //  Layers can be different lengths; each one just loops on its own.
  //
  //    bpm   beats per minute        spb  steps per beat (4 = sixteenths,
  //    scale semitone offsets             3 = triplet / 12-8 swing)
  //    root  MIDI note for degree 0 (60 = middle C)
  //    len   how many steps a note rings
  // ---------------------------------------------------------------
  // helpers for writing chord strums: one stab on every off-beat ("the &") of a bar
  function offbeat(d) { return ('. . ' + d + ' . ').repeat(4).trim(); }
  function chordLine(degrees) { return degrees.map(offbeat).join(' '); }

  const TRACKS = {

    // STAGE 1: LION. African savanna. Kalimba (thumb piano) ostinato,
    // djembe-style hand drums and a bouncy highlife bass, in a major
    // pentatonic scale.
    0: {
      bpm: 126, spb: 4, scale: [0, 2, 4, 7, 9],
      layers: [
        { inst: 'pulse', root: 72, vol: 0.16, len: 1.6,
          notes: '4 . 3 . 2 . 3 4 . . 5 . 4 . 3 .   2 . 1 . 2 . 3 . 1 . . . 0 . . .' },
        { inst: 'kalimba', root: 60, vol: 0.2, len: 1,
          notes: '0 . 3 . 4 . 3 . 0 . 3 . 5 . 4 .' },
        { inst: 'tri', root: 36, vol: 0.3, len: 2,
          notes: '0 . . 0 . . 3 . . . 0 . . 2 . .' },
        { drum: 'kick',   vol: 0.5,  pat: 'X......x..x.....' },
        { drum: 'conga',  vol: 0.3,  pat: '..x..x..x.x..x..' },
        { drum: 'shaker', vol: 0.22, pat: 'x.x.xxx.x.x.xxx.' }
      ]
    },

    // STAGE 2: SNOW LEOPARD. Himalaya / South Asia. A droning fifth,
    // sitar-style plucks in the raga Bhairav scale, tabla rhythm.
    1: {
      bpm: 108, spb: 4, scale: [0, 1, 4, 5, 7, 8, 11],
      layers: [
        { inst: 'sitar', root: 62, vol: 0.2, len: 2,
          notes: '0 . 1 0 . 2 . 3 . . 4 . 3 2 1 0   5 . 4 . 3 . 2 . 1 . 0 . 1 . . .' },
        { inst: 'tri', root: 38, vol: 0.28, len: 7.5,
          notes: '0 . . . . . . . 4 . . . . . . .' },
        { drum: 'bayan',  vol: 0.4,  pat: 'x.......x.x.....' },
        { drum: 'dayan',  vol: 0.3,  pat: '..x.x.x...x.x.xx' },
        { drum: 'shaker', vol: 0.15, pat: 'x.x.x.x.x.x.x.x.' }
      ]
    },

    // STAGE 3: TIGER. East Asia. Plucked pipa-style lines in a pentatonic
    // mode, taiko drums, wood blocks and a gong.
    2: {
      bpm: 138, spb: 4, scale: [0, 3, 5, 7, 10],
      layers: [
        { inst: 'pipa', root: 62, vol: 0.2, len: 1,
          notes: '4 . 3 4 5 . 4 . 3 . 1 . 2 . 1 .   0 . 1 2 . 3 . 2 1 . 0 . 1 . 0 .' },
        { inst: 'tri', root: 38, vol: 0.3, len: 3,
          notes: '0 . . . 0 . . . 2 . . . 3 . 2 .' },
        { drum: 'taiko', vol: 0.55, pat: 'X..x..x.X..x.x..' },
        { drum: 'wood',  vol: 0.2,  pat: '..x...x...x...x.' },
        { drum: 'gong',  vol: 0.12, pat: 'X' + '.'.repeat(31) }
      ]
    },

    // STAGE 4: BLACK RHINO. Southern Africa. Marimba in a rolling 12/8
    // "township jive" groove with a heavy kick and handclap-style slaps.
    3: {
      bpm: 98, spb: 3, scale: [0, 3, 5, 7, 10],
      layers: [
        { inst: 'marimba', root: 69, vol: 0.2, len: 1,
          notes: '3 . 4 5 . 4 3 . 2 . 3 .   1 . 2 3 . 2 1 . 0 . . .' },
        { inst: 'marimba', root: 57, vol: 0.16, len: 1,
          notes: '0 . 2 . 3 . 2 . 0 . 2 .' },
        { inst: 'tri', root: 45, vol: 0.32, len: 2,
          notes: '0 . . . . 3 . . 2 . . .' },
        { drum: 'kick',   vol: 0.5,  pat: 'X..x...x..x.' },
        { drum: 'slap',   vol: 0.28, pat: '...x..x..x..' },
        { drum: 'shaker', vol: 0.2,  pat: 'x.xx.xx.xx.x' }
      ]
    },

    // STAGE 5: FOREST ELEPHANT. Central African rainforest. Two voices
    // "hocket" (they take turns on every other note to make one
    // melody), over water-drum bloops and wood clicks.
    4: {
      bpm: 100, spb: 4, scale: [0, 2, 4, 7, 9],
      layers: [
        { inst: 'flute', root: 67, vol: 0.2, len: 1.6,
          notes: '0 . 2 . 0 . 2 . 4 . 2 . 1 . 0 .   4 . 2 . 4 . 5 . 4 . 2 . 0 . 2 .' },
        { inst: 'reed', root: 67, vol: 0.14, len: 1.6,
          notes: '. 1 . 1 . 1 . 3 . 3 . 3 . 2 . 1   . 3 . 3 . 4 . 3 . 3 . 1 . 1 . 0' },
        { inst: 'tri', root: 43, vol: 0.3, len: 4,
          notes: '0 . . . . . . . 3 . . . 2 . . .' },
        { drum: 'bloop', vol: 0.35, pat: 'X..x..x...x..x..' },
        { drum: 'wood',  vol: 0.15, pat: '..x..x..x.x..x..' }
      ]
    },

    // BONUS ROUND: PANGOLIN. Southeast Asia (Java / Bali). Shimmering
    // gamelan bells in the pelog scale, a gong, and fast kendang drums.
    bonus: {
      bpm: 144, spb: 4, scale: [0, 1, 3, 7, 8],
      layers: [
        { inst: 'bell', root: 72, vol: 0.16, len: 1,
          notes: '0 . 2 . 3 . 2 . 4 . 3 . 2 . 1 .   3 . 4 . 5 . 4 . 3 . 2 . 1 . 0 .' },
        { inst: 'bell', root: 60, vol: 0.18, len: 1,
          notes: '0 . . . 3 . . . 0 . . . 4 . . .' },
        { inst: 'tri', root: 36, vol: 0.28, len: 3,
          notes: '0 . . . . . . . 3 . . . . . . .' },
        { drum: 'bayan', vol: 0.4,  pat: 'x..x..x.x..x..x.' },
        { drum: 'wood',  vol: 0.18, pat: '..x...x...x...x.' },
        { drum: 'gong',  vol: 0.12, pat: 'X' + '.'.repeat(31) }
      ]
    },

    // BONUS ROUND: HAWKSBILL SEA TURTLE. Island party! A calypso / reggae groove
    // in a bright major key: steel-drum melody, off-beat ukulele strums, a
    // bouncy island bass, congas, claves and a shaker. 4 bars that loop
    // (C - Am - F - G), with a marimba run-up into each repeat and a soft
    // wave washing in underneath.
    turtle: {
      bpm: 118, spb: 4, scale: [0, 2, 4, 5, 7, 9, 11],
      layers: [
        { inst: 'steel', root: 72, vol: 0.17, len: 2,                     // steel-drum melody
          notes: [
            '4 . . 4 . . 5 . 4 . . 2 . . 0 .',      // C
            '2 . . 2 . . 4 . 2 . . 0 . . -2 .',     // Am
            '3 . . 3 . . 5 . 7 . . 5 . . 3 .',      // F
            '4 . . 6 . . 4 . 1 . . 4 . . 6 .'       // G
          ].join(' ') },
        { inst: 'marimba', root: 72, vol: 0.12, len: 1,                   // run-up into the repeat
          notes: [
            '. . . . . . . . . . . . . . . .',
            '. . . . . . . . . . . . . . . .',
            '. . . . . . . . . . . . . . . .',
            '. . . . . . . . . . . . 2 4 6 7'
          ].join(' ') },
        { inst: 'uke', root: 60, vol: 0.08, len: 1, notes: chordLine([0, 5, 3, 4]) },   // chord roots
        { inst: 'uke', root: 60, vol: 0.07, len: 1, notes: chordLine([2, 7, 5, 6]) },   // chord thirds
        { inst: 'uke', root: 60, vol: 0.07, len: 1, notes: chordLine([4, 9, 7, 8]) },   // chord fifths
        { inst: 'tri', root: 36, vol: 0.3, len: 2,                        // bouncy island bass
          notes: [
            '0 . . 0 . . 4 . 0 . . 4 . . 4 .',
            '5 . . 5 . . 9 . 5 . . 9 . . 9 .',
            '3 . . 3 . . 7 . 3 . . 7 . . 7 .',
            '4 . . 4 . . 8 . 4 . . 8 . . 8 .'
          ].join(' ') },
        { drum: 'kick',   vol: 0.2,  pat: 'X.....x.X.....x.' },
        { drum: 'conga',  vol: 0.2,  pat: 'x..X..x.x..X..x.' },
        { drum: 'wood',   vol: 0.2,  pat: 'x..x..x...x.x...' },            // claves
        { drum: 'shaker', vol: 0.2,  pat: 'x.X.x.X.x.X.x.X.' },
        { drum: 'wave',   vol: 0.06, pat: 'X' + '.'.repeat(63) }
      ]
    }
  };

  // ---- instruments: (frequency, startTime, seconds, volume, bus) ----
  const INSTRUMENTS = {
    pulse:   function (f, t, d, v, b) { tone({ wave: pulse25, f: f, dur: d, vol: v, hold: true, bus: b, delay: t }); },
    tri:     function (f, t, d, v, b) { tone({ type: 'triangle', f: f, dur: d, vol: v, hold: true, bus: b, delay: t }); },
    kalimba: function (f, t, d, v, b) {
      tone({ type: 'sine', f: f, dur: 0.45, vol: v, bus: b, delay: t });
      tone({ type: 'sine', f: f * 5.4, dur: 0.07, vol: v * 0.35, bus: b, delay: t });
    },
    sitar:   function (f, t, d, v, b) { tone({ type: 'sawtooth', f: f, dur: 0.55, vol: v, attack: 0.003, lp: 3500, lp2: 500, bus: b, delay: t }); },
    pipa:    function (f, t, d, v, b) { tone({ wave: pulse25, f: f, dur: 0.3, vol: v, attack: 0.003, lp: 6000, lp2: 1200, bus: b, delay: t }); },
    marimba: function (f, t, d, v, b) {
      tone({ type: 'sine', f: f, dur: 0.38, vol: v, bus: b, delay: t });
      tone({ type: 'sine', f: f * 4, dur: 0.09, vol: v * 0.3, bus: b, delay: t });
    },
    bell:    function (f, t, d, v, b) {
      tone({ type: 'sine', f: f, dur: 0.8, vol: v, bus: b, delay: t });
      tone({ type: 'sine', f: f * 2.76, dur: 0.4, vol: v * 0.35, bus: b, delay: t });
      tone({ type: 'sine', f: f * 5.4, dur: 0.2, vol: v * 0.15, bus: b, delay: t });
    },
    flute:   function (f, t, d, v, b) { tone({ type: 'triangle', f: f, dur: d, vol: v, attack: 0.02, hold: true, lp: 3000, bus: b, delay: t }); },
    reed:    function (f, t, d, v, b) { tone({ wave: pulse25, f: f, dur: d, vol: v, attack: 0.01, hold: true, lp: 2200, bus: b, delay: t }); },
    steel:   function (f, t, d, v, b) {           // steel-drum "ting"
      tone({ type: 'sine', f: f, dur: 0.5, vol: v, attack: 0.004, bus: b, delay: t });
      tone({ type: 'sine', f: f * 2, dur: 0.28, vol: v * 0.45, attack: 0.004, bus: b, delay: t });
      tone({ type: 'sine', f: f * 3.01, dur: 0.12, vol: v * 0.2, attack: 0.004, bus: b, delay: t });
    },
    uke:     function (f, t, d, v, b) {           // ukulele / guitar strum: a short, bright pluck
      tone({ type: 'triangle', f: f, dur: 0.16, vol: v, attack: 0.002, lp: 3200, lp2: 900, bus: b, delay: t });
      tone({ type: 'sine', f: f * 2, dur: 0.07, vol: v * 0.35, attack: 0.002, bus: b, delay: t });
    },
    bubble:  function (f, t, d, v, b) {           // a little blip that rises like a bubble
      tone({ type: 'sine', f: f * 0.8, f2: f * 1.25, dur: 0.12, vol: v, attack: 0.005, bus: b, delay: t });
    },
    pad:     function (f, t, d, v, b) {           // slow, soft ocean-pad swell
      tone({ type: 'triangle', f: f, dur: d, vol: v, attack: 0.5, hold: true, lp: 900, bus: b, delay: t });
      tone({ type: 'sine', f: f * 1.005, dur: d, vol: v * 0.6, attack: 0.5, hold: true, bus: b, delay: t });
    }
  };

  // ---- drums: (startTime, volume, isAccent, bus) ----
  const DRUMS = {
    kick:   function (t, v, a, b) { tone({ type: 'sine', f: 150, f2: 45, dur: 0.16, vol: v, bus: b, delay: t }); },
    taiko:  function (t, v, a, b) {
      tone({ type: 'sine', f: 110, f2: 45, dur: 0.35, vol: v, bus: b, delay: t });
      noise({ type: 'lowpass', f: 800, dur: 0.03, vol: v * 0.5, bus: b, delay: t });
    },
    conga:  function (t, v, a, b) { tone({ type: 'sine', f: a ? 260 : 200, f2: a ? 200 : 150, dur: 0.13, vol: v, bus: b, delay: t }); },
    slap:   function (t, v, a, b) {
      noise({ type: 'bandpass', f: 2000, q: 0.8, dur: 0.1, vol: v, bus: b, delay: t });
      tone({ type: 'sine', f: 190, f2: 120, dur: 0.08, vol: v, bus: b, delay: t });
    },
    shaker: function (t, v, a, b) { noise({ type: 'highpass', f: 6500, dur: 0.05, vol: v * 0.5, bus: b, delay: t }); },
    bayan:  function (t, v, a, b) { tone({ type: 'sine', f: 85, f2: 140, dur: 0.28, vol: v, bus: b, delay: t }); },
    dayan:  function (t, v, a, b) {
      tone({ type: 'sine', f: 620, f2: 560, dur: 0.12, vol: v, bus: b, delay: t });
      tone({ type: 'sine', f: 1240, dur: 0.06, vol: v * 0.3, bus: b, delay: t });
    },
    wood:   function (t, v, a, b) {
      tone({ type: 'sine', f: 1150, dur: 0.05, vol: v, bus: b, delay: t });
      tone({ type: 'sine', f: 1750, dur: 0.04, vol: v * 0.5, bus: b, delay: t });
    },
    bloop:  function (t, v, a, b) { tone({ type: 'sine', f: a ? 520 : 380, f2: 130, dur: 0.14, vol: v, bus: b, delay: t }); },
    wave:   function (t, v, a, b) { noise({ type: 'lowpass', f: 250, f2: 1600, q: 0.7, dur: 2.4, vol: v, attack: 1.0, bus: b, delay: t }); },
    gong:   function (t, v, a, b) {
      [1, 1.47, 2.09, 2.56].forEach(function (r, i) {
        tone({ type: 'sine', f: 98 * r, dur: 2.2, vol: v / (i + 1), bus: b, delay: t });
      });
    }
  };

  function midiToHz(m) { return 440 * Math.pow(2, (m - 69) / 12); }

  function degreeToMidi(scale, root, d) {
    const n = scale.length;
    return root + Math.floor(d / n) * 12 + scale[((d % n) + n) % n];
  }

  // turns the readable strings into arrays once, when a track starts
  function prepare(tr) {
    return tr.layers.map(function (L) {
      if (L.drum) { return { L: L, pat: L.pat.replace(/\s+/g, '').split('') }; }
      return { L: L, pat: L.notes.trim().split(/\s+/).map(function (s) { return s === '.' ? null : parseInt(s, 10); }) };
    });
  }

  // plays everything that lands on one step. `when` = seconds from "now"
  function playStep(me, step, when) {
    const delay = Math.max(0, when - ctx.currentTime);

    me.layers.forEach(function (ly) {
      const x = ly.pat[step % ly.pat.length];
      const L = ly.L;
      if (L.drum) {
        if (x === '.') { return; }
        DRUMS[L.drum](delay, L.vol * (x === 'X' ? 1.3 : 1), x === 'X', me.gain);
      } else if (x !== null) {
        let midi = degreeToMidi(me.tr.scale, L.root, x);
        let vol = L.vol;
        // FEAR MODE: everything except the bass drops two octaves (the bass is
        // already near the bottom of what speakers can play, so it stays put).
        // Low notes are quieter to the ear, so they get a little volume boost.
        if (me.intense && L.inst !== 'tri') { midi -= FEAR_DROP; vol *= FEAR_BOOST; }
        INSTRUMENTS[L.inst](midiToHz(midi), delay, L.len * me.stepDur, vol, me.gain);
      }
    });
  }

  function stopMusic() {
    if (!playing) { return; }
    clearInterval(playing.timer);
    // quick fade so it doesn't click
    const g = playing.gain.gain;
    g.setValueAtTime(g.value, ctx.currentTime);
    g.linearRampToValueAtTime(0.0001, ctx.currentTime + 0.08);
    playing = null;
  }

  // changes fear-mode intensity / tempo without restarting the song
  function setIntense(me, on) { me.intense = on; }
  function setSpeed(me, sp) {
    me.speed = sp;
    me.stepDur = me.baseStep / sp;
  }

  // track = 0..4 (stage number), 'bonus', 'turtle', or null (silence). intense = true
  // for fear mode. speed = tempo multiplier (1 = normal). Safe to call every
  // frame: it only does something when something changes.
  function music(track, intense, speed) {
    const trackKey = (track === undefined || track === null) ? null : track;
    const want = !!intense;
    const sp = speed > 0 ? speed : 1;
    if ((playing ? playing.key : null) === trackKey) {
      if (playing) { setIntense(playing, want); setSpeed(playing, sp); }
      return;
    }
    if (!ctx) { return; }
    stopMusic();
    if (trackKey === null || !TRACKS[trackKey]) { return; }

    const tr = TRACKS[trackKey];
    const me = {
      key: trackKey,
      tr: tr,
      layers: prepare(tr),
      baseStep: 60 / tr.bpm / tr.spb,
      stepDur: 60 / tr.bpm / tr.spb,
      intense: false,
      speed: 1,
      gain: ctx.createGain(),
      step: 0,
      next: ctx.currentTime + 0.1,
      timer: null
    };
    me.gain.connect(musicBus);
    playing = me;
    setIntense(me, want);
    setSpeed(me, sp);

    // schedule a little ahead of time so the beat stays rock steady
    function tick() {
      if (me.next < ctx.currentTime - 0.1) { me.next = ctx.currentTime + 0.05; }   // fell behind: resync
      while (me.next < ctx.currentTime + 0.25) {
        playStep(me, me.step, me.next);
        me.next += me.stepDur;
        me.step++;
      }
    }
    me.timer = setInterval(tick, 40);
    tick();
  }


  return {
    unlock: unlock, toggleMute: toggleMute, isMuted: function () { return muted; },
    chomp: chomp, roar: roar, eatPoacher: eatPoacher, bug: bug,
    die: die, jingle: jingle, timeUp: timeUp, music: music, setPaused: setPaused
  };
})();



//  1. SETTINGS
//  Speeds are "tiles per frame". The game runs at about 60 frames/sec,
//  so 60 frames = 1 second.

const START_LIVES = 3;
const MAX_LIVES = 5;                // the bonus round can't give you more than this

// Classic Pac-Man's 100% speed: about 9.47 maze tiles per second at 60 fps.
const MAX_TILE_SPEED = 0.1578;

const SCARED_TIME = 420;            // frames poachers stay scared after a power pellet
const SCARED_LOSS_PER_STAGE = 30;   // 0.5 seconds shorter each stage
const MIN_SCARED_TIME = 180;        // ...but never goes below this
const POACHER_RELEASE_GAP = 6;       // six frames = 0.1 seconds between released poachers

// frames before each poacher leaves the house (one number per poacher)
const POACHER_DELAYS = [0, 150, 300, 450];
const DELAY_SHRINK_PER_STAGE = 0.1; // delays get 10% shorter each stage (never below 40%)

// Music gets faster every time you finish a whole lap through all the animals.
const MUSIC_SPEEDUP_PER_ROUND = 0.08;   // 0.08 = +8% tempo each round
const MAX_MUSIC_SPEED = 1.6;            // ...but never faster than this (1.6 = 60% faster)

const PELLET_POINTS = 10;
const POWER_PELLET_POINTS = 50;
const EAT_POACHER_POINTS = 200;

// Screen timings (in frames)
const STAGE_CARD_FRAMES = 600;      // stage title card auto-starts after this (SPACE/tap skips it)
const GET_READY_FRAMES = 90;        // "READY!" pause before each stage / after losing a life
const STAGE_CLEAR_FRAMES = 120;     // "STAGE CLEARED!" pause

// ---- Bonus round: the pangolin eats ants + termites in the maze ----
// No poachers and NO lives can be lost. Eat every bug before the clock
// runs out and you win an extra life. Run out of time and you just
// carry on with what you had.
// Bonus rounds happen AFTER these stages (0 = after stage 1, 1 = after stage 2, ...).
// Use [] for no bonus rounds.
const BONUS_AFTER_STAGES = [1, 3];
// Who stars in each bonus round, in the same order as BONUS_AFTER_STAGES above.
//   'pangolin' = Sunda pangolin eating ants + termites
//   'turtle'   = hawksbill sea turtle eating sea sponges (glowing pellets = jellyfish)
const BONUS_KINDS = ['pangolin', 'turtle'];
const BONUS_SECONDS = 40;           // time limit. LOWER = HARDER
const BONUS_PLAYER_SPEED = 0.16;    // pangolin speed in tiles per frame
const BONUS_BUG_POINTS = 20;        // points per ant / termite / sea sponge
const BONUS_BIG_BUG_POINTS = 100;   // points per big glowing bug / jellyfish (the 4 corner ones)
const BONUS_CLEAR_POINTS = 1000;    // bonus points for eating every bug
const BONUS_INTRO_FRAMES = 600;     // 10-second pangolin intro card (tap to skip)
const BONUS_END_FRAMES = 180;       // results pause
const BONUS_WALL = ['#5e4630', '#8b6b4a'];   // maze wall colors in the pangolin bonus round
const TURTLE_WALL = ['#10336b', '#1f5aa6'];  // maze wall colors in the sea turtle bonus round (dark ocean blue)
const SEA_BG = '#04192a';                    // deep-water background of the sea turtle round

// Colors
const BG_COLOR = '#17120a';
const PELLET_COLOR = '#f3e3b8';
const POWER_PELLET_COLOR = '#ff9d2e';
const TEXT_COLOR = '#f3e3b8';
const TITLE_COLOR = '#ffd37a';
const POACHER_SHIRTS = ['#84e85b', '#ffd447', '#ff5b52', '#55d9ff'];


//  2. STAGES  
//  One entry per stage, played top to bottom, ordered from LEAST to MOST
//  endangered (by IUCN Red List status). After the last one it loops back to the first, forever.
//    name   - shown on screen
//    status - conservation status shown on the title card
//    badge  - color of the status label
//    blurb  - the text under the picture on the title card
//    wall   - [outer color, inner color] of the maze walls
//    face   - the drawing function for the animal (see section 9)

const SPECIES = [
  {
    name: 'Lion', status: 'Vulnerable', badge: '#e0b030',
    blurb: 'Targeted by poaching and the illegal wildlife trade across Africa, and squeezed by habitat loss.',
    wall: ['#6b5329', '#8a6d37'], face: lionFace
  },
  {
    name: 'Snow Leopard', status: 'Vulnerable', badge: '#e0b030',
    blurb: 'A shy cat of the high mountains of Central and South Asia. Poaching and habitat loss threaten it.',
    wall: ['#4c5f73', '#7b93aa'], face: snowLeopardFace
  },
  {
    name: 'Tiger', status: 'Endangered', badge: '#e8802a',
    blurb: 'Poached for body parts and the illegal trade across Asia, and in conflict with people as forests shrink.',
    wall: ['#3d5a2b', '#5e8a3e'], face: tigerFace
  },
  {
    name: 'Black Rhinoceros', status: 'Critically Endangered', badge: '#d03a2a',
    blurb: 'Poached for its horn, which is sold on illegal markets. Protection has helped numbers recover, but they are far below what they once were.',
    wall: ['#7a3b2e', '#b0614f'], face: rhinoFace
  },
  {
    name: 'Forest Elephant', status: 'Critically Endangered', badge: '#d03a2a',
    blurb: 'The African forest elephant is hunted for ivory and loses its home as Central and West African forests are cleared.',
    wall: ['#2b5a5a', '#3f8a8a'], face: forestElephantFace
  }
];

// the bonus round's star (not part of the stage list)
const PANGOLIN = {
  name: 'Sunda Pangolin', status: 'Critically Endangered', badge: '#d03a2a',
  blurb: 'Across Southeast Asia, Sunda pangolins use long, sticky tongues to eat ants and termites. Hunting for meat and scales, along with habitat loss, threatens this species.',
  face: pangolinFace
};

// the second bonus round's star: a hawksbill turtle eating sponges on a reef
const TURTLE = {
  name: 'Hawksbill Sea Turtle', status: 'Critically Endangered', badge: '#d03a2a',
  blurb: 'Hawksbills use their narrow, pointed beaks to eat sea sponges on coral reefs. They are hunted for their beautiful shells, and lose nesting beaches and reefs.',
  face: hawksbillFace
};



//  3. MAZE  
//  Every row must be exactly 28 characters, and there must be 31 rows.
//    #  wall            .  pellet            o  power pellet
//    -  poacher door    (space) empty path
//  Row 14 (the middle row) is the tunnel: leave its ends open so the
//  animal can run off one side and come out the other.
//  (The bonus round uses this same maze: "." = ant or termite, and
//  "o" = a big glowing bug.)

const MAZE = [
  "############################",
  "#............##............#",
  "#.####.#####.##.#####.####.#",
  "#o####.#####.##.#####.####o#",
  "#.####.#####.##.#####.####.#",
  "#..........................#",
  "#.####.##.########.##.####.#",
  "#.####.##.########.##.####.#",
  "#......##....##....##......#",
  "######.##### ## #####.######",
  "######.##### ## #####.######",
  "######.##          ##.######",
  "######.## ###--### ##.######",
  "######.## #      # ##.######",
  "      .   #      #   .      ",
  "######.## #      # ##.######",
  "######.## ######## ##.######",
  "######.##          ##.######",
  "######.## ######## ##.######",
  "######.## ######## ##.######",
  "#............##............#",
  "#.####.#####.##.#####.####.#",
  "#.####.#####.##.#####.####.#",
  "#o..##.......  .......##..o#",
  "###.##.##.########.##.##.###",
  "###.##.##.########.##.##.###",
  "#......##....##....##......#",
  "#.##########.##.##########.#",
  "#.##########.##.##########.#",
  "#..........................#",
  "############################"
];

// Positions are (column, row) counting from 0 at the top-left of MAZE.
const TILE = 20;                    // size of one maze square in pixels
const TUNNEL_ROW = 14;              // the row that wraps around
const ANIMAL_START = [13, 23];      // where the animal starts
// Each poacher has a separate starting slot inside the house.
const HOUSE_SPOT = [13, 14];        // green poacher's starting slot
const POACHER_STARTS = [HOUSE_SPOT, [12, 14], [14, 14], [15, 14]];
const EXIT_SPOT = [13, 11];         // the spot just outside the house door



//  4. GAME STATE 

const COLS = 28, ROWS = 31, HUD = 36;   // HUD = height of the score bar on top
const T = TILE;
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
let stage = 0;                          // 0 = first stage
let maze, pel, animal, poachers, score, lives, left, state, stateT, fright, want, touchX, touchY;
let bugs, bonusTime, bonusTotal, bonusEaten, bonusWon, bonusGotLife;
let bonusKind = 'pangolin';          // which bonus round is running: 'pangolin' or 'turtle'
let paused = false, pauseSel = 0;      // pause menu: is it open, and which item is highlighted
let resumeCountdown = 0;
let titleTouchHandled = false;
// state is one of:
//   'title'      intro screen
//   'card'       stage title card (big picture of the species)
//   'getready'   short "READY!" pause
//   'play'       the maze game
//   'dead'       lost a life
//   'clear'      stage cleared
//   'bonusIntro' bonus maze intro   'bonusPlay' bonus maze   'bonusEnd' bonus results
//   'over'       game over (loops forever until you lose all lives)

function inBonus() {
  return state === 'bonusIntro' || state === 'bonusPlay' || state === 'bonusEnd';
}

// true during the sea turtle bonus round (underwater look, sponges, jellyfish)
function isTurtleBonus() { return inBonus() && bonusKind === 'turtle'; }



//  5. SETUP, NEW GAME, STAGE FLOW

let gameCanvas;
let gamePointer = null;

function setup() {
  let viewportMeta = document.querySelector('meta[name="viewport"]');
  if (!viewportMeta) {
    viewportMeta = document.createElement('meta');
    viewportMeta.name = 'viewport';
    document.head.appendChild(viewportMeta);
  }
  viewportMeta.content = 'width=device-width, initial-scale=1, viewport-fit=cover';

  document.documentElement.style.margin = '0';
  document.documentElement.style.width = '100%';
  document.documentElement.style.height = '100%';
  Object.assign(document.body.style, {
    margin: '0', width: '100vw', height: '100dvh', display: 'flex',
    alignItems: 'center', justifyContent: 'center',
    background: BG_COLOR, overflow: 'hidden', touchAction: 'none',
    overscrollBehavior: 'none', userSelect: 'none', WebkitUserSelect: 'none'
  });

  gameCanvas = createCanvas(COLS * T, ROWS * T + HUD);
  gameCanvas.elt.style.display = 'block';
  gameCanvas.elt.style.touchAction = 'none';
  if ('PointerEvent' in window) {
    // Listen on the whole page so swipes work even when they start outside the maze.
    window.addEventListener('pointerdown', gamePointerDown, { passive: false, capture: true });
    window.addEventListener('pointermove', gamePointerMove, { passive: false, capture: true });
    window.addEventListener('pointerup', gamePointerUp, { passive: false, capture: true });
    window.addEventListener('pointercancel', gamePointerCancel, { passive: false, capture: true });
  }
  fitCanvasToWindow();
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', fitCanvasToWindow);
  }
  textFont('monospace');
  toTitle();
}

// Scale the whole game to the largest size that fits the laptop window.
function fitCanvasToWindow() {
  if (!gameCanvas) return;
  const gameWidth = COLS * T;
  const gameHeight = ROWS * T + HUD;
  const viewport = window.visualViewport;
  const availableWidth = viewport ? viewport.width : windowWidth;
  const availableHeight = viewport ? viewport.height : windowHeight;
  const scale = Math.min(availableWidth / gameWidth, availableHeight / gameHeight);
  gameCanvas.elt.style.width = Math.floor(gameWidth * scale) + 'px';
  gameCanvas.elt.style.height = Math.floor(gameHeight * scale) + 'px';
  gameCanvas.elt.style.transform = '';
}

function canvasPointFromPointer(event) {
  const rect = gameCanvas.elt.getBoundingClientRect();
  return [
    (event.clientX - rect.left) * width / rect.width,
    (event.clientY - rect.top) * height / rect.height
  ];
}

function gamePointerDown(event) {
  if (event.pointerType === 'mouse') return;
  event.preventDefault();
  GameAudio.unlock();
  gamePointer = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false, title: state === 'title' };
  if (gamePointer.title) { pressAction(); }
  if (gameCanvas.elt.setPointerCapture) {
    try { gameCanvas.elt.setPointerCapture(event.pointerId); } catch (e) { /* window listeners still track the swipe */ }
  }
}

function gamePointerMove(event) {
  if (!gamePointer || event.pointerId !== gamePointer.id) return;
  event.preventDefault();
  const dx = event.clientX - gamePointer.x, dy = event.clientY - gamePointer.y;
  if (!gamePointer.title && !gamePointer.moved && Math.max(Math.abs(dx), Math.abs(dy)) >= 10 && !paused) {
    setWant(Math.abs(dx) > Math.abs(dy) ? [dx > 0 ? 1 : -1, 0] : [0, dy > 0 ? 1 : -1]);
    gamePointer.moved = true;
  }
}

function gamePointerUp(event) {
  if (!gamePointer || event.pointerId !== gamePointer.id) return;
  event.preventDefault();
  const pointer = gamePointer;
  gamePointer = null;
  if (pointer.title || pointer.moved) return;
  const point = canvasPointFromPointer(event);
  if (!handlePauseTap(point[0], point[1])) { pressAction(); }
}

function gamePointerCancel(event) {
  if (gamePointer && event.pointerId === gamePointer.id) { gamePointer = null; }
}

function windowResized() {
  fitCanvasToWindow();
}

function toTitle() {
  stage = 0;
  state = 'title';
  resumeCountdown = 0;
}

function newGame() {
  resumeCountdown = 0;
  score = 0;
  lives = START_LIVES;
  stage = 0;
  startStage();
}

// shows the stage title card, then the stage begins
function startStage() {
  buildMaze();
  state = 'card';
  stateT = STAGE_CARD_FRAMES;
}

function nextStage() {
  stage++;
  startStage();
}

// called when a stage is cleared: bonus round or straight to the next stage
// bonus rounds repeat every lap through the animals
function bonusDue() { return BONUS_AFTER_STAGES.includes(stage % SPECIES.length); }

function afterClear() {
  if (bonusDue()) {
    startBonus();
  } else {
    nextStage();
  }
}

function cur() { return SPECIES[stage % SPECIES.length]; }        // current stage's animal
function nxt() { return SPECIES[(stage + 1) % SPECIES.length]; }  // next stage's animal

function buildMaze() {
  maze = MAZE.map(r => r.split(''));
  pel = maze.map(r => r.map(ch => (ch === '.' || ch === 'o') ? ch : ''));
  // remove any pellets the animal could never reach
  const seen = maze.map(r => r.map(() => false));
  const st = [[ANIMAL_START[0], ANIMAL_START[1]]];
  seen[ANIMAL_START[1]][ANIMAL_START[0]] = true;
  while (st.length) {
    const [c, r] = st.pop();
    for (const [dx, dy] of DIRS) {
      const x = c + dx, y = r + dy;
      if (x < 0 || y < 0 || x >= COLS || y >= ROWS || seen[y][x] || maze[y][x] === '#' || maze[y][x] === '-') {
        continue;
      }
      seen[y][x] = true;
      st.push([x, y]);
    }
  }
  left = 0;   // pellets remaining
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      if (pel[r][c] && !seen[r][c]) {
        pel[r][c] = '';
      } else if (pel[r][c]) {
        left++;
      }
    }
  }
}

// creates something that moves on the grid
function mk(c, r) { return { c, r, nc: c, nr: r, t: 0, dx: 0, dy: 0 }; }

// puts the animal and poachers back at their starting spots
function resetActors() {
  animal = mk(ANIMAL_START[0], ANIMAL_START[1]);
  want = null;
  fright = 0;
  const k = max(0.4, 1 - DELAY_SHRINK_PER_STAGE * stage);
  poachers = POACHER_STARTS.map((s, i) => Object.assign(mk(s[0], s[1]), {
    homeC: s[0], homeR: s[1],
    delay: POACHER_DELAYS[i] * k,
    leaving: true,         // all poachers leave through the house door
    scared: false,
    captured: false,        // eaten poachers wait at their own home spot until fear ends
    color: POACHER_SHIRTS[i % POACHER_SHIRTS.length]
  }));
  state = 'getready';
  stateT = GET_READY_FRAMES;
}


// =====================================================================
//  6. MOVEMENT HELPERS  (you probably don't need to edit this)
// =====================================================================
function walkable(c, r, door) {
  if (c < -1 || c > COLS) return false;
  if (c < 0 || c >= COLS) return r === TUNNEL_ROW;   // tunnel mouths
  if (r < 0 || r >= ROWS) return false;
  const ch = maze[r][c];
  return ch !== '#' && (ch !== '-' || door);
}

function advance(e, sp, choose) {
  if (e.nc === e.c && e.nr === e.r) { choose(e); }
  if (e.nc !== e.c || e.nr !== e.r) {
    e.t += sp;
    if (e.t >= 1) {
      e.c = e.nc;
      e.r = e.nr;
      e.t = 0;
      // wrap through the tunnel
      if (e.c < 0) { e.c = COLS; }
      else if (e.c >= COLS) { e.c = -1; }
      e.nc = e.c;
      e.nr = e.r;
      choose(e);
    }
  }
}

// the player's animal: follows the arrow keys
function animalChoose(e) {
  for (const d of [want, [e.dx, e.dy]]) {
    if (d && (d[0] || d[1]) && walkable(e.c + d[0], e.r + d[1], false)) {
      e.dx = d[0];
      e.dy = d[1];
      e.nc = e.c + d[0];
      e.nr = e.r + d[1];
      return;
    }
  }
  e.nc = e.c;
  e.nr = e.r;
}

// poacher "brain": chases the animal, wanders randomly sometimes
function pChoose(p) {
  let opts = DIRS.filter(d => !(d[0] === -p.dx && d[1] === -p.dy && (p.dx || p.dy)) && walkable(p.c + d[0], p.r + d[1], p.leaving));
  if (!opts.length) { opts = DIRS.filter(d => walkable(p.c + d[0], p.r + d[1], p.leaving)); }
  if (!opts.length) { p.nc = p.c; p.nr = p.r; return; }
  let d;
  const WANDER_CHANCE = 0.2;   // 0 = always chases, 1 = totally random
  if (p.scared || (!p.leaving && random() < WANDER_CHANCE)) {
    d = random(opts);
  } else {
    const tx = p.leaving ? EXIT_SPOT[0] : animal.c, ty = p.leaving ? EXIT_SPOT[1] : animal.r;
    d = opts.reduce((a, b) => dist(p.c + a[0], p.r + a[1], tx, ty) <= dist(p.c + b[0], p.r + b[1], tx, ty) ? a : b);
  }
  p.dx = d[0];
  p.dy = d[1];
  p.nc = p.c + d[0];
  p.nr = p.r + d[1];
}

// pixel position of something on the grid
function pos(e) {
  return [lerp(e.c, e.nc, e.t) * T + T / 2, lerp(e.r, e.nr, e.t) * T + T / 2 + HUD];
}

// called when the player presses a direction
function setWant(d) {
  want = d;
  if (!animal) return;
  const moving = animal.nc !== animal.c || animal.nr !== animal.r;
  if (moving && d[0] === -animal.dx && d[1] === -animal.dy) {
    [animal.c, animal.nc] = [animal.nc, animal.c];
    [animal.r, animal.nr] = [animal.nr, animal.r];
    animal.t = 1 - animal.t;
    animal.dx = d[0];
    animal.dy = d[1];
  }
}


//  7. GAME UPDATE: movement, eating, winning, losing

function classicSpeedProfile() {
  const level = stage + 1;
  if (level === 1) return { player: 0.80, playerFright: 0.90, ghost: 0.75, ghostFright: 0.50, tunnel: 0.40 };
  if (level <= 4) return { player: 0.90, playerFright: 0.95, ghost: 0.85, ghostFright: 0.55, tunnel: 0.45 };
  if (level <= 20) return { player: 1.00, playerFright: 1.00, ghost: 0.95, ghostFright: 0.60, tunnel: 0.50 };
  // Keep the game's fear power-up after arcade Pac-Man stops using it.
  return { player: 0.90, playerFright: 0.90, ghost: 0.95, ghostFright: 0.60, tunnel: 0.50 };
}

function update() {
  const speeds = classicSpeedProfile();
  const playerPercent = fright > 0 ? speeds.playerFright : speeds.player;
  advance(animal, MAX_TILE_SPEED * playerPercent, animalChoose);

  // eat pellets
  const cell = animal.t < 0.5 ? [animal.c, animal.r] : [animal.nc, animal.nr];
  const ec = cell[0], er = cell[1];
  if (er >= 0 && er < ROWS && pel[er][ec]) {
    if (pel[er][ec] === 'o') {
      score += POWER_PELLET_POINTS;
      fright = max(MIN_SCARED_TIME, SCARED_TIME - SCARED_LOSS_PER_STAGE * stage);
      poachers.forEach(p => { p.scared = true; });
      GameAudio.roar(stage);          // the animal's own call
    } else {
      score += PELLET_POINTS;
      GameAudio.chomp();
    }
    pel[er][ec] = '';
    left--;
    // all pellets eaten: next stage (the animals loop forever)
    if (left <= 0) {
      GameAudio.jingle();
      state = 'clear';
      stateT = STAGE_CLEAR_FRAMES;
      return;
    }
  }

  // scared timer
  if (fright > 0) {
    fright--;
    if (fright === 0) {
      const captured = poachers.filter(p => p.captured);
      captured.forEach((p, i) => {
        p.captured = false;
        p.leaving = true;
        p.delay = i * POACHER_RELEASE_GAP;
      });
      poachers.forEach(p => { p.scared = false; });
    }
  }

  // poachers
  const ap = pos(animal);
  for (const p of poachers) {
    if (p.captured) { continue; }  // stay safely inside the house until fear ends
    if (p.delay > 0) {
      p.delay--;
    } else {
      const ghostPercent = p.scared ? speeds.ghostFright : speeds.ghost;
      const inSideTunnel = p.r === TUNNEL_ROW && (p.c <= 9 || p.c >= 18);
      const tunnelPercent = inSideTunnel ? min(ghostPercent, speeds.tunnel) : ghostPercent;
      advance(p, MAX_TILE_SPEED * tunnelPercent, pChoose);
      if (p.leaving && p.r <= EXIT_SPOT[1]) { p.leaving = false; }
    }
    // touching the animal
    const pp = pos(p);
    if (dist(ap[0], ap[1], pp[0], pp[1]) < T * 0.6) {
      if (p.scared) {
        score += EAT_POACHER_POINTS;
        GameAudio.eatPoacher();
        Object.assign(p, mk(p.homeC, p.homeR), {
          delay: 0, leaving: false, scared: true, captured: true
        });
      } else {
        lives--;
        GameAudio.die();
        state = 'dead';
        stateT = 90;
        return;
      }
    }
  }
}



//  8. MAIN DRAW LOOP + SCREENS (intro, title card, game over, banners)

// which music track should be playing right now? (null = silence)
function musicFor() {
  if (state === 'getready' || state === 'play') { return stage % SPECIES.length; }
  if (state === 'bonusIntro' || state === 'bonusPlay') { return bonusKind === 'turtle' ? 'turtle' : 'bonus'; }
  return null;
}

// music tempo: normal in round 1, then a bit faster every round
function musicSpeed() {
  const round = floor(stage / SPECIES.length);
  return min(1 + MUSIC_SPEEDUP_PER_ROUND * round, MAX_MUSIC_SPEED);
}

function draw() {
  background(isTurtleBonus() && state !== 'bonusIntro' ? SEA_BG : BG_COLOR);   // (the intro card keeps the normal look)
  GameAudio.music(musicFor(), state === 'play' && fright > 0, musicSpeed());   // fear mode plays the same music (see FEAR_DROP in the audio section)

  // full-screen states
  if (state === 'title') { drawTitle(); return; }
  if (state === 'card') {
    stateT--;
    if (stateT <= 0) { resetActors(); }
    drawCard();
    return;
  }
  if (state === 'bonusIntro') {
    const resumeCountThisFrame = !paused && resumeCountdown > 0;
    if (!paused && !resumeCountThisFrame) {
      stateT--;
      if (stateT <= 0) { state = 'bonusPlay'; }
    }
    drawBonusCard();
    if (resumeCountThisFrame) {
      drawResumeCountdown(Math.ceil(resumeCountdown / 60));
      resumeCountdown--;
    }
    if (paused) { drawPauseMenu(); }
    return;
  }

  // maze states (nothing moves while paused or during the resume countdown)
  const resumeCountThisFrame = !paused && resumeCountdown > 0;
  if (paused || resumeCountThisFrame) {
    // frozen
  } else if (state === 'getready') {
    stateT--;
    if (stateT <= 0) { state = 'play'; }
  } else if (state === 'play') {
    update();
  } else if (state === 'clear') {
    stateT--;
    if (stateT <= 0) { afterClear(); }
  } else if (state === 'dead') {
    stateT--;
    if (stateT <= 0) {
      if (lives > 0) { resetActors(); } else { state = 'over'; }
    }
  } else if (state === 'bonusPlay') {
    updateBonus();
  } else if (state === 'bonusEnd') {
    stateT--;
    if (stateT <= 0) { nextStage(); }
  }

  drawMaze();
  drawHUD();

  // the animal (hidden while "dead"). In the bonus rounds it's the pangolin or the sea turtle.
  if (state !== 'dead') {
    const ap = pos(animal);
    const moving = animal.nc !== animal.c || animal.nr !== animal.r;
    const going = moving && (state === 'play' || state === 'bonusPlay');
    drawAnimal(ap[0], ap[1], 1, going ? abs(sin(frameCount * 0.3)) : 0.3, inBonus() ? bonusKind : undefined);
  }

  // poachers (none in the bonus round)
  for (const p of poachers) {
    const pp = pos(p);
    drawPoacher(pp[0], pp[1], p);
  }

  // banners  (EDIT ME: change the words here)
  if (state === 'getready') { banner('READY!'); }
  if (state === 'clear') {
    const bonusNext = bonusDue();
    banner('STAGE CLEARED!', bonusNext ? 'BONUS ROUND next!' : 'Next: ' + nxt().name + ' (' + nxt().status + ')');
  }
  if (state === 'over') { drawGameOver(); }
  if (state === 'bonusEnd') {
    if (bonusWon) {
      banner('BONUS COMPLETE!', bonusGotLife ? 'EXTRA LIFE! +' + BONUS_CLEAR_POINTS + ' points'
                                             : 'Lives full! +' + BONUS_CLEAR_POINTS + ' points');
    } else {
      banner("TIME'S UP!", 'Ate ' + bonusEaten + ' of ' + bonusTotal + '. No life lost!');
    }
  }

  if (resumeCountThisFrame) {
    drawResumeCountdown(Math.ceil(resumeCountdown / 60));
    resumeCountdown--;
  }
  if (paused) { drawPauseMenu(); }
}

// ---- Intro screen (EDIT ME: change the words / look) ----
function drawTitle() {
  noStroke();
  textAlign(CENTER, CENTER);
  fill(TITLE_COLOR);
  textSize(34);
  text('ENDANGERED ANIMALS', width / 2, 115);
  fill('#e0553a');
  textSize(44);
  text('VS. POACHERS', width / 2, 180);

  // Show every poacher on the title screen.
  const spacing = min(100, (width - 80) / (POACHER_SHIRTS.length - 1));
  for (let i = 0; i < POACHER_SHIRTS.length; i++) {
    const x = width / 2 + (i - (POACHER_SHIRTS.length - 1) / 2) * spacing;
    drawPoacher(x, 335, { scared: false, color: POACHER_SHIRTS[i] }, 4);
  }

  fill(TEXT_COLOR);
  textSize(15);
  text('Eat every pellet. Orange pellets scare the poachers.', width / 2, 510);
  textSize(13);
  text('Swipe or arrows to move   |   P = pause', width / 2, 535);
  textSize(12);
  text('Bonus rounds: beat the clock for an extra life!', width / 2, 557);
  if (frameCount % 60 < 40) {
    fill(TITLE_COLOR);
    textSize(22);
    text('PRESS SPACE OR TAP TO START', width / 2, 595);
  }
}

// ---- Stage title card with a big picture of the species (EDIT ME) ----
function drawCard() {
  const sp = cur();
  noStroke();
  textAlign(CENTER, CENTER);
  fill(TITLE_COLOR);
  textSize(22);
  const lap = floor(stage / SPECIES.length) + 1;
  text('STAGE ' + (stage + 1) + (lap === 1 ? ' OF ' + SPECIES.length : '   (ROUND ' + lap + ')'), width / 2, 55);

  // big picture
  fill(sp.wall[0]);
  circle(width / 2, 230, 310);
  fill(sp.wall[1]);
  circle(width / 2, 230, 260);
  drawAnimal(width / 2, 230, 9, 0.5 + 0.5 * sin(frameCount * 0.1), stage);

  // name
  fill('#ffffff');
  textSize(44);
  text(sp.name, width / 2, 415);

  // status label
  textSize(18);
  const w = textWidth(sp.status) + 36;
  fill(sp.badge);
  rect(width / 2 - w / 2, 450, w, 32, 16);
  fill('#17120a');
  text(sp.status, width / 2, 467);

  // description
  fill(TEXT_COLOR);
  textSize(15);
  textAlign(CENTER, TOP);
  text(sp.blurb, 60, 505, width - 120, 80);

  textAlign(CENTER, CENTER);
  if (frameCount % 60 < 40) {
    fill(TITLE_COLOR);
    textSize(20);
    text('PRESS SPACE OR TAP TO START', width / 2, height - 28);
  }
}

// ---- Bonus-round intro card (Sunda pangolin or hawksbill sea turtle) ----
function drawBonusCard() {
  const turtle = bonusKind === 'turtle';
  const sp = turtle ? TURTLE : PANGOLIN;
  const wall = turtle ? TURTLE_WALL : BONUS_WALL;
  noStroke();
  textAlign(CENTER, CENTER);
  fill(TITLE_COLOR);
  textSize(22);
  text('BONUS ROUND', width / 2, 55);

  fill(wall[0]);
  circle(width / 2, 230, 310);
  fill(wall[1]);
  circle(width / 2, 230, 260);
  drawAnimal(width / 2, 230, 9, 0.5 + 0.5 * sin(frameCount * 0.1), bonusKind);

  fill('#ffffff');
  textSize(40);
  text(sp.name, width / 2, 415);

  textSize(18);
  const badgeWidth = textWidth(sp.status) + 36;
  fill(sp.badge);
  rect(width / 2 - badgeWidth / 2, 450, badgeWidth, 32, 16);
  fill(BG_COLOR);
  text(sp.status, width / 2, 467);

  fill(TEXT_COLOR);
  textSize(15);
  textAlign(CENTER, TOP);
  text(sp.blurb, 50, 505, width - 100, 88);

  if (frameCount % 60 < 40) {
    textAlign(CENTER, CENTER);
    fill(TITLE_COLOR);
    textSize(18);
    text('PRESS SPACE OR TAP TO BEGIN BONUS ROUND', width / 2, height - 28);
  }
}

// ---- Game over screen: shows how many animals you saved (EDIT ME) ----
// every stage you cleared = one animal saved (the stage number you died on, minus 1)
function drawGameOver() {
  const saved = stage;
  noStroke();
  fill(0, 200);
  rect(0, height / 2 - 110, width, 220);
  textAlign(CENTER, CENTER);
  fill('#e0553a');
  textSize(38);
  text('GAME OVER', width / 2, height / 2 - 75);
  fill(TITLE_COLOR);
  textSize(22);
  text(saved === 0 ? 'No animals saved this time' : 'You saved ' + saved + (saved === 1 ? ' animal!' : ' animals!'),
       width / 2, height / 2 - 35);

  // a face for each animal saved (up to 10 shown)
  const shown = min(saved, 10);
  for (let i = 0; i < shown; i++) {
    drawAnimal(width / 2 + (i - (shown - 1) / 2) * 38, height / 2 + 10, 1.5, 0.3, i % SPECIES.length);
  }
  if (saved > shown) {
    fill(TEXT_COLOR);
    textSize(12);
    text('+ ' + (saved - shown) + ' more', width / 2, height / 2 + 40);
  }
  if (frameCount % 60 < 40) {
    fill(TEXT_COLOR);
    textSize(15);
    text('Press SPACE or tap to restart', width / 2, height / 2 + 80);
  }
}

function drawMaze() {
  const g = T / 6;
  const walls = inBonus() ? (isTurtleBonus() ? TURTLE_WALL : BONUS_WALL) : cur().wall;
  // In fear mode, swap the outer border and inner alley wall colors.
  const fearMode = state === 'play' && fright > 0;
  const wallA = fearMode ? walls[1] : walls[0];
  const wallB = fearMode ? walls[0] : walls[1];
  const doorC = isTurtleBonus() ? '#3fae6a' : '#c9a45a';   // (seagrass in the sea turtle round)
  const dotC = PELLET_COLOR, powerC = POWER_PELLET_COLOR;
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const x = c * T, y = r * T + HUD, ch = maze[r][c];
      if (ch === '#') {
        noStroke();
        fill(wallA);
        rect(x + 1, y + 1, T - 2, T - 2, 4);
        fill(wallB);
        rect(x + g, y + g, T - 2 * g, T - 2 * g, 3);
      } else if (ch === '-') {
        noStroke();
        fill(doorC);
        rect(x, y + T / 2 - 2, T, 4);
      } else if (pel[r][c] && inBonus()) {
        drawBug(x + T / 2, y + T / 2, bugs[r][c], pel[r][c] === 'o');
      } else if (pel[r][c] === '.') {
        noStroke();
        fill(dotC);
        circle(x + T / 2, y + T / 2, 3.5);
      } else if (pel[r][c] === 'o') {
        noStroke();
        fill(powerC);
        circle(x + T / 2, y + T / 2, 9 + sin(frameCount * 0.15) * 2);
      }
    }
  }
}

function drawHUD() {
  noStroke();
  const tc = TEXT_COLOR;
  fill(tc);
  textSize(16);
  textAlign(LEFT, CENTER);
  text('SCORE ' + score, 8, HUD / 2);
  if (GameAudio.isMuted()) {
    textSize(9);
    text('MUTED', 8, HUD - 5);
    textSize(16);
  }
  if (canPause()) {                         // little pause button
    fill(128, 60);
    rect(PAUSE_BTN[0], PAUSE_BTN[1], PAUSE_BTN[2], PAUSE_BTN[3], 6);
    fill(tc);
    rect(PAUSE_BTN[0] + 8, PAUSE_BTN[1] + 7, 4, 12, 1);
    rect(PAUSE_BTN[0] + 15, PAUSE_BTN[1] + 7, 4, 12, 1);
  }
  textAlign(CENTER, CENTER);
  textSize(13);
  if (inBonus()) {
    const secs = max(0, ceil(bonusTime / 60));
    fill(secs <= 10 && frameCount % 30 < 15 ? '#ff6a4a' : TEXT_COLOR);   // blinks when low
    text('BONUS  TIME ' + secs + '  LEFT ' + left, width / 2, HUD / 2);
  } else {
    text('STAGE ' + (stage + 1) + ': ' + cur().name, width / 2, HUD / 2);
  }
  for (let i = 0; i < lives; i++) {          // lives shown as little faces
    drawAnimal(width - 20 - i * 26, HUD / 2, 0.8, 0.3);
  }
}

function banner(a, b) {
  noStroke();
  fill(0, 170);
  rect(0, height / 2 - 40, width, b ? 80 : 50);
  fill(TITLE_COLOR);
  textAlign(CENTER, CENTER);
  textSize(26);
  text(a, width / 2, b ? height / 2 - 16 : height / 2 - 15);
  if (b) {
    textSize(13);
    fill(TEXT_COLOR);
    text(b, width / 2, height / 2 + 18);
  }
}


//  PAUSE MENU  (EDIT ME)
//  Pause: press P or ESC (or tap the || button next to the score).

const PAUSE_BTN = [140, 5, 26, 26];      // the pause button in the score bar: x, y, width, height

// the pause menu can be opened in these screens (not on the title, stage cards or game over)
function canPause() {
  return ['getready', 'play', 'dead', 'clear', 'bonusIntro', 'bonusPlay', 'bonusEnd'].includes(state);
}

function setPaused(p) {
  const wasPaused = paused;
  paused = p;
  pauseSel = 0;
  if (p) { resumeCountdown = 0; }
  else if (wasPaused) { resumeCountdown = 180; }  // 3 seconds at 60 fps
  GameAudio.setPaused(p);                // freezes the music too
}

// the menu items (EDIT ME: change the words, or add items + a matching case in pauseChoose)
function pauseItems() {
  return ['Resume', 'Restart game', GameAudio.isMuted() ? 'Sound: OFF' : 'Sound: ON', 'Quit to title'];
}

function pauseChoose(i) {
  if (i === 0) {
    setPaused(false);
  } else if (i === 1) {
    setPaused(false);
    newGame();
  } else if (i === 2) {
    GameAudio.toggleMute();
  } else if (i === 3) {
    setPaused(false);
    toTitle();
  }
}

// where each menu button sits: x, y, width, height
function pauseItemRect(i) {
  return [width / 2 - 130, height / 2 - 80 + i * 54, 260, 42];
}

// a click / tap. Returns true if it was used by the pause button or the menu.
function handlePauseTap(x, y) {
  if (paused) {
    for (let i = 0; i < pauseItems().length; i++) {
      const r = pauseItemRect(i);
      if (x >= r[0] && x <= r[0] + r[2] && y >= r[1] && y <= r[1] + r[3]) {
        pauseChoose(i);
        return true;
      }
    }
    return true;                         // taps anywhere else do nothing while paused
  }
  if (canPause() && x >= PAUSE_BTN[0] && x <= PAUSE_BTN[0] + PAUSE_BTN[2] &&
      y >= PAUSE_BTN[1] && y <= PAUSE_BTN[1] + PAUSE_BTN[3]) {
    setPaused(true);
    return true;
  }
  return false;
}

function drawResumeCountdown(number) {
  noStroke();
  fill(0, 150);
  rect(0, 0, width, height);
  textAlign(CENTER, CENTER);
  fill(TITLE_COLOR);
  textSize(100);
  text(number, width / 2, height / 2 - 12);
  fill(TEXT_COLOR);
  textSize(18);
  text('GET READY', width / 2, height / 2 + 68);
}

function drawPauseMenu() {
  noStroke();
  fill(0, 190);
  rect(0, 0, width, height);
  textAlign(CENTER, CENTER);
  fill(TITLE_COLOR);
  textSize(40);
  text('PAUSED', width / 2, height / 2 - 130);
  const items = pauseItems();
  for (let i = 0; i < items.length; i++) {
    const r = pauseItemRect(i);
    const moved = mouseX !== pmouseX || mouseY !== pmouseY;
    if (moved && mouseX >= r[0] && mouseX <= r[0] + r[2] && mouseY >= r[1] && mouseY <= r[1] + r[3]) {
      pauseSel = i;                      // hovering with the mouse highlights an item
    }
    const on = i === pauseSel;
    fill(on ? TITLE_COLOR : '#3a2f1c');
    rect(r[0], r[1], r[2], r[3], 10);
    fill(on ? BG_COLOR : TEXT_COLOR);
    textSize(20);
    text(items[i], r[0] + r[2] / 2, r[1] + r[3] / 2);
  }
  fill(TEXT_COLOR);
  textSize(12);
  text('UP / DOWN + ENTER, or click   |   P or ESC to resume', width / 2, height / 2 + 160);
}


//  BONUS ROUNDS: the pangolin eats ants + termites, the hawksbill
//  turtle eats sea sponges (and jellyfish) in the maze
//  (EDIT ME - settings are in section 1)
//  Same maze as the stages, but every dot is food, there are no
//  poachers, and you can't lose a life. Clear them ALL before the
//  clock hits zero to win an extra life.

function startBonus() {
  // which bonus is this? (see BONUS_KINDS in section 1)
  bonusKind = BONUS_KINDS[BONUS_AFTER_STAGES.indexOf(stage % SPECIES.length)] || 'pangolin';
  buildMaze();
  // each bug is randomly an ant (k = 0) or a termite (k = 1), facing a random way.
  // In the sea turtle round k = 0-3 picks one of four kinds of sea sponge.
  bugs = maze.map(r => r.map(() => ({
    k: bonusKind === 'turtle' ? floor(random(4)) : (random() < 0.5 ? 0 : 1),
    a: random(TWO_PI)
  })));
  animal = mk(ANIMAL_START[0], ANIMAL_START[1]);
  want = null;
  fright = 0;
  poachers = [];
  bonusTime = BONUS_SECONDS * 60;
  bonusTotal = left;
  bonusEaten = 0;
  bonusWon = false;
  bonusGotLife = false;
  state = 'bonusIntro';
  stateT = BONUS_INTRO_FRAMES;
}

function updateBonus() {
  advance(animal, BONUS_PLAYER_SPEED, animalChoose);

  // eat bugs
  const cell = animal.t < 0.5 ? [animal.c, animal.r] : [animal.nc, animal.nr];
  const ec = cell[0], er = cell[1];
  if (er >= 0 && er < ROWS && ec >= 0 && ec < COLS && pel[er][ec]) {
    score += pel[er][ec] === 'o' ? BONUS_BIG_BUG_POINTS : BONUS_BUG_POINTS;
    GameAudio.bug(pel[er][ec] === 'o', bonusKind);
    pel[er][ec] = '';
    left--;
    bonusEaten++;
  }

  if (left <= 0) {                       // ate them all: reward!
    bonusWon = true;
    score += BONUS_CLEAR_POINTS;
    if (lives < MAX_LIVES) { lives++; bonusGotLife = true; }
    GameAudio.jingle(bonusKind);
    state = 'bonusEnd';
    stateT = BONUS_END_FRAMES;
    return;
  }

  bonusTime--;
  if (bonusTime <= 0) {                  // out of time: nothing lost, nothing gained
    GameAudio.timeUp(bonusKind);
    state = 'bonusEnd';
    stateT = BONUS_END_FRAMES;
  }
}

// draws one bug on a maze square. big = the glowing corner bugs
function drawBug(x, y, b, big) {
  if (bonusKind === 'turtle') {          // sea turtle round: sponges + glowing jellyfish
    if (big) { drawJellyfish(x, y, b.a, 0.95); } else { drawSponge(x, y, b.k, b.a, 1.05); }
    return;
  }
  push();
  translate(x, y);
  if (big) {
    noStroke();
    fill(255, 157, 46, 70 + 40 * sin(frameCount * 0.15));
    circle(0, 0, 19);
  }
  rotate(b.a + sin(frameCount * 0.2 + b.a * 5) * 0.3);   // little wiggle
  scale(big ? 1.0 : 0.7);
  if (b.k === 0) { antShape(); } else { termiteShape(); }
  pop();
}

// an ant, centered on (0, 0), facing right
function antShape() {
  stroke('#e8693a');
  strokeWeight(1.2);
  line(-1, 0, -3, -5);
  line(-1, 0, -3, 5);
  line(2, 0, 4, -5);
  line(2, 0, 4, 5);
  line(5, 0, 8, -3);
  line(5, 0, 8, 3);
  noStroke();
  fill('#d2542a');
  circle(-5, 0, 4.5);
  circle(0, 0, 5);
  fill('#a63a1a');
  circle(5, 0, 4);
}

// a pale termite, centered on (0, 0), facing right
function termiteShape() {
  stroke('#f2dfb0');
  strokeWeight(1.2);
  line(-2, 0, -4, -5);
  line(-2, 0, -4, 5);
  line(2, 0, 3, -5);
  line(2, 0, 3, 5);
  noStroke();
  fill('#f2dfb0');
  ellipse(-3, 0, 9, 6);
  ellipse(3, 0, 7, 5.5);
  fill('#c98a3e');
  circle(7.5, 0, 5);
  fill('#17120a');
  circle(8.5, -1, 1);
}



// a sea sponge centered on (x, y). k = which kind (0-3), phase = sway offset, s = size
function drawSponge(x, y, k, phase, s) {
  const pal = [['#f5c542', '#a8741a'], ['#a45ad8', '#5e2d86'], ['#f07b2e', '#9a3d0e'], ['#ef6ba5', '#9a2d63']];
  const kind = k % 4;
  const c = pal[kind][0], d = pal[kind][1];
  push();
  translate(x, y + 1);
  rotate(sin(frameCount * 0.05 + phase) * 0.07);      // sways gently in the current
  scale(s);
  noStroke();
  if (kind === 0) {                                   // tube sponges
    fill(d);
    ellipse(0, 5, 11, 3.5);
    fill(c);
    rect(-4.8, -1, 3.2, 6.5, 1.5);
    rect(-1.6, -4.5, 3.6, 10, 1.8);
    rect(2, -2.5, 3, 8, 1.5);
    fill(d);
    ellipse(-3.2, -1, 2.4, 1.3);
    ellipse(0.2, -4.5, 2.6, 1.4);
    ellipse(3.5, -2.5, 2, 1.1);
  } else if (kind === 1) {                            // barrel sponge
    fill(c);
    ellipse(0, 1, 10, 9);
    fill(d);
    ellipse(0, -2.6, 7.4, 3.2);
    stroke(d);
    strokeWeight(0.7);
    line(-2.8, 0, -3, 4.6);
    line(0, 0.6, 0, 5);
    line(2.8, 0, 3, 4.6);
    noStroke();
  } else if (kind === 2) {                            // vase sponge with pores
    fill(c);
    beginShape();
    vertex(-2.8, 5.5);
    vertex(-4.8, -3);
    vertex(4.8, -3);
    vertex(2.8, 5.5);
    endShape(CLOSE);
    fill(d);
    ellipse(0, -3, 9.6, 3.2);
    circle(-1.8, 0, 1);
    circle(1.5, 1.5, 1);
    circle(0, 3.5, 1);
    circle(2.2, -0.8, 0.9);
  } else {                                            // ball sponges with pores
    fill(d);
    ellipse(0, 5, 11, 3);
    fill(c);
    circle(-2.6, 1.4, 6.6);
    circle(2.6, 0.6, 6.6);
    circle(0, -2, 6.4);
    fill(d);
    circle(-3, 1.8, 1.2);
    circle(3, 0, 1.2);
    circle(0, -2.4, 1.2);
    circle(0.3, 1.8, 1);
    circle(-1, -3.8, 0.9);
    circle(4, 2.4, 0.9);
  }
  pop();
}

// a glowing jellyfish centered on (x, y). phase = pulse offset, s = size
function drawJellyfish(x, y, phase, s) {
  const pulse = sin(frameCount * 0.12 + phase);
  push();
  translate(x, y + sin(frameCount * 0.07 + phase) * 1.2 * s);   // bobs up and down
  noStroke();
  fill(120, 225, 255, 55 + 35 * pulse);               // glow
  circle(0, 0, 19 * s);
  scale(s);
  noFill();                                           // wavy tentacles
  strokeWeight(0.9);
  for (let i = -2; i <= 2; i++) {
    if (i % 2 === 0) { stroke(190, 240, 255, 215); } else { stroke(255, 150, 215, 215); }
    beginShape();
    for (let j = 0; j <= 5; j++) {
      vertex(i * 1.9 + sin(frameCount * 0.15 + j * 0.9 + i + phase) * (0.4 + j * 0.25), 1 + j * 1.6);
    }
    endShape();
  }
  noStroke();
  const w = 11 + pulse * 1.4, h = 8.5 - pulse * 0.8;
  fill(185, 240, 255, 225);
  arc(0, 0.5, w, h * 1.7, PI, TWO_PI, CHORD);         // bell
  fill(255, 255, 255, 130);
  ellipse(-1.5, -2.6, 4, 2);                          // shine
  fill(255, 140, 225, 170);
  ellipse(0, -0.8, 4.2, 2.2);                         // glowing middle
  fill(185, 240, 255, 235);
  for (let i = -2; i <= 2; i++) { circle(i * 2.2, 0.8, 2); }   // scalloped rim
  pop();
}


//  9. ANIMAL FACES  
//  Each face is drawn in a 24x24 box centered on (0, 0).
//  The number m goes from 0 to 1 and opens/closes the mouth.
//  fill('#rrggbb') sets a color, circle(x, y, size) draws a circle.


// ---- Lion ----
function lionFace(m) {
  fill('#a8561a');                       // mane
  for (let i = 0; i < 12; i++) {
    circle(cos(i * TWO_PI / 12) * 8, sin(i * TWO_PI / 12) * 8, 10);
  }
  fill('#e8b04a');                       // ears + face
  circle(-6, -8, 7);
  circle(6, -8, 7);
  circle(0, 0, 17);
  fill('#2b1a0a');                       // eyes + nose
  circle(-3.5, -2, 3);
  circle(3.5, -2, 3);
  triangle(-2, 1, 2, 1, 0, 3.5);
  fill('#7a1e1e');                       // mouth
  ellipse(0, 6, 6, 1 + m * 5);
}

// ---- Snow Leopard ----
function snowLeopardFace(m) {
  fill('#9aa0a6');                       // ears
  circle(-7, -7, 6.5);
  circle(7, -7, 6.5);
  fill('#e3e6e8');                       // face
  circle(0, 0, 19);
  fill('#6f767c');                       // spots
  circle(-7, -2, 2.4);
  circle(7, -2, 2.4);
  circle(-6, 3, 2);
  circle(6, 3, 2);
  circle(-2.5, -7.5, 1.8);
  circle(2.5, -7.5, 1.8);
  circle(0, -5, 1.5);
  fill('#a9d18e');                       // eyes
  circle(-3.5, -1.5, 3.4);
  circle(3.5, -1.5, 3.4);
  fill('#222');
  circle(-3.5, -1.5, 1.6);
  circle(3.5, -1.5, 1.6);
  fill('#e87a8a');                       // nose
  triangle(-2, 2, 2, 2, 0, 4);
  fill('#7a1e1e');                       // mouth
  ellipse(0, 6.5, 5, 1 + m * 4);
}

// ---- Tiger ----
function tigerFace(m) {
  fill('#f08a24');
  circle(-7, -7, 7);
  circle(7, -7, 7);
  circle(0, 0, 19);
  fill('#2b1a0a');                       // stripes
  rect(-1, -9, 2, 5, 1);
  rect(-5, -8.5, 1.8, 4, 1);
  rect(3.2, -8.5, 1.8, 4, 1);
  rect(-9.5, -1, 4, 1.8, 1);
  rect(5.5, -1, 4, 1.8, 1);
  rect(-9, 2.5, 3.5, 1.6, 1);
  rect(5.5, 2.5, 3.5, 1.6, 1);
  fill('#fff');                          // muzzle
  ellipse(0, 4.5, 11, 8);
  fill('#2b1a0a');                       // eyes
  circle(-3.5, -2, 3);
  circle(3.5, -2, 3);
  fill('#e87a8a');                       // nose
  triangle(-2, 2, 2, 2, 0, 4);
  fill('#7a1e1e');                       // mouth
  ellipse(0, 7, 5, 1 + m * 4);
}

// ---- Black Rhinoceros ----
function rhinoFace(m) {
  fill('#5f6368');                       // ears
  ellipse(-7.5, -8, 5, 7);
  ellipse(7.5, -8, 5, 7);
  fill('#2a2d31');
  ellipse(-7.5, -8, 2, 4);
  ellipse(7.5, -8, 2, 4);
  fill('#7b8087');                       // head
  ellipse(0, 0, 20, 21);
  fill('#9aa0a6');                       // muzzle
  ellipse(0, 5.5, 15, 10);
  fill('#cfc4a8');                       // back horn (smaller)
  triangle(-1.6, -5, 1.6, -5, 0, -11);
  fill('#e9e0c8');                       // front horn (bigger)
  triangle(-2.6, 2, 2.6, 2, 0, -8);
  fill('#222');                          // eyes + nostrils
  circle(-6.5, -1.5, 2.4);
  circle(6.5, -1.5, 2.4);
  circle(-3.6, 6, 1.6);
  circle(3.6, 6, 1.6);
  fill('#7a1e1e');                       // mouth
  ellipse(0, 9.5, 7, 1 + m * 3.5);
}

// ---- African Forest Elephant ----
function forestElephantFace(m) {
  fill('#7c7f85');                       // big ears
  ellipse(-8, -2, 8, 13);
  ellipse(8, -2, 8, 13);
  fill('#b98f93');
  ellipse(-8, -2, 4, 8);
  ellipse(8, -2, 4, 8);
  fill('#8d9096');                       // head
  circle(0, -2.5, 14);
  fill('#f1e8cf');                       // straight tusks
  rect(-5.5, 3, 2, 8, 1);
  rect(3.5, 3, 2, 8, 1);
  fill('#8d9096');                       // trunk (tip swings with the mouth)
  rect(-2.5, 0, 5, 9, 2.5);
  ellipse(0, 9.5 + m, 5.5, 3.5);
  fill('#6c6f75');                       // trunk wrinkles + nostril
  rect(-2.5, 3, 5, 0.8);
  rect(-2.5, 6, 5, 0.8);
  fill('#2b1a0a');
  circle(0, 9.5 + m, 1.2);
  circle(-3.8, -4.5, 2);                 // eyes
  circle(3.8, -4.5, 2);
}

// ---- Sunda Pangolin (the bonus round's hero) ----
function pangolinFace(m) {
  fill('#8b6b4a');
  ellipse(0, -1, 19, 17);
  stroke('#5e4630');                     // scales
  strokeWeight(0.6);
  fill('#a98963');
  const row0 = [-4.4, 0, 4.4], row1 = [-6.6, -2.2, 2.2, 6.6];
  for (const x of row0) {
    ellipse(x, -7.5, 4.6, 3.8);
  }
  for (const x of row1) {
    ellipse(x, -4.6, 4.6, 3.8);
  }
  noStroke();
  fill('#c9a98a');                       // snout
  ellipse(0, 5, 8, 9);
  fill('#2b1a0a');                       // eyes + nostrils
  circle(-4, -1.5, 2.6);
  circle(4, -1.5, 2.6);
  circle(-1.5, 3.5, 1.1);
  circle(1.5, 3.5, 1.1);
  // The tongue retracts as the mouth closes and extends as it opens.
  const tongueLength = m * 9;
  if (tongueLength > 1.4) {
    const tongueTip = 8.5 + tongueLength;
    stroke('#d8667c');
    strokeWeight(1.8);
    strokeCap(ROUND);
    line(0, 8.5, 0, tongueTip);
    noStroke();
    fill('#e990a1');
    ellipse(0, tongueTip, 2.6, 2.6);
  }
}

// ---- Hawksbill Sea Turtle (the second bonus round's hero) ----
// A round face like the other animals: the shell is the big disc behind a small head.
function hawksbillFace(m) {
  fill('#8a4a14');                       // shell: amber "tortoiseshell" disc
  circle(0, -0.5, 22.5);
  fill('#c98a2a');
  circle(0, -0.5, 19);
  fill('#5a3010');                       // dark blotches
  ellipse(-5.5, -5.5, 4.4, 3.2);
  ellipse(1.5, -8, 5, 3);
  ellipse(6, -3.5, 3.6, 4.2);
  ellipse(-7, 0.5, 3, 3.4);
  ellipse(-1.5, -3, 4, 3.2);
  fill('#e8b04a');                       // light patches
  ellipse(-1.5, -6.6, 3, 2);
  ellipse(4.5, -7, 2.4, 1.6);
  ellipse(7, 1.5, 2, 2.6);

  fill('#6a5a2e');                       // small flippers tucked inside the disc
  ellipse(-8, 5.5, 5.4, 3.6);
  ellipse(8, 5.5, 5.4, 3.6);

  fill('#a9944a');                       // head
  circle(0, 3.2, 10.5);
  fill('#7a6528');                       // dark forehead scales
  ellipse(-2, -0.9, 3.2, 2.2);
  ellipse(2, -0.9, 3.2, 2.2);

  fill('#6a5822');                       // lower jaw drops as the mouth opens
  ellipse(0, 8.6 + m * 2.2, 3.6, 2.2);
  if (m > 0.15) {
    fill('#7a1e1e');                     // inside of the mouth
    ellipse(0, 8.8 + m * 1.1, 3, m * 2.2 + 0.2);
  }
  fill('#8a742c');                       // narrow, hooked "hawk" beak
  beginShape();
  vertex(-2.5, 5.4);
  vertex(2.5, 5.4);
  vertex(1.5, 8.8);
  vertex(0, 10.8);
  vertex(-1.5, 8.8);
  endShape(CLOSE);
  fill('#2b1a0a');                       // nostrils
  circle(-0.8, 6.8, 0.7);
  circle(0.8, 6.8, 0.7);

  fill('#d6c26a');                       // eyes
  circle(-3.3, 1.9, 3.6);
  circle(3.3, 1.9, 3.6);
  fill('#1a1208');
  circle(-3.3, 1.9, 2.5);
  circle(3.3, 1.9, 2.5);
  fill('#ffffff');
  circle(-3.8, 1.3, 0.9);
  circle(2.8, 1.3, 0.9);
}

// draws an animal's face at (x, y). s = size multiplier.
// idx = which SPECIES entry, or 'pangolin' / 'turtle' (leave out to use the current stage's animal)
function drawAnimal(x, y, s, mouth, idx) {
  const sp = idx === 'pangolin' ? PANGOLIN : idx === 'turtle' ? TURTLE : SPECIES[(idx === undefined ? stage : idx) % SPECIES.length];
  push();
  translate(x, y);
  scale(s * T / 24);
  noStroke();
  sp.face(mouth);
  pop();
}


//  10. POACHER 

function drawPoacher(x, y, p, s) {
  push();
  translate(x, y);
  scale((s === undefined ? 1 : s) * T / 24);
  noStroke();
  const flash = p.scared && fright < 120 && frameCount % 20 < 10;   // blinks before recovering
  fill(p.scared ? (flash ? '#fff' : '#3a5bd9') : p.color);          // shirt
  rect(-7, -1, 14, 10, 3);
  stroke('#222');                                                   // rifle
  strokeWeight(2);
  line(-9, 7, 9, -3);
  noStroke();
  fill('#e0b48a');                                                  // head
  circle(0, -4, 11);
  fill('#9c7a3c');                                                  // hat
  ellipse(0, -7, 20, 5);
  rect(-5, -12, 10, 6, 3);
  if (p.scared) {
    fill('#fff');
    circle(-2.5, -4, 3);
    circle(2.5, -4, 3);
    fill('#000');
    circle(-2.5, -4, 1.2);
    circle(2.5, -4, 1.2);
  } else {
    fill('#000');
    circle(-2.5, -4, 2);
    circle(2.5, -4, 2);
  }
  pop();
}



//  11. CONTROLS  (arrow keys / WASD / swipe; SPACE or tap = confirm)


// SPACE / ENTER / tap: starts or skips screens
function pressAction() {
  if (paused) { return; }
  if (state === 'title') {
    newGame();
  } else if (state === 'card') {
    resetActors();
  } else if (state === 'clear') {
    afterClear();
  } else if (state === 'bonusIntro') {
    state = 'bonusPlay';
  } else if (state === 'bonusEnd') {
    nextStage();
  } else if (state === 'over') {
    toTitle();
  }
}

function keyPressed() {
  GameAudio.unlock();                 // browsers only allow sound after a key press / tap
  if (key === 'm' || key === 'M') {
    GameAudio.toggleMute();
    return false;
  }
  // P or ESC: open / close the pause menu
  if (key === 'p' || key === 'P' || keyCode === ESCAPE) {
    if (paused) { setPaused(false); } else if (canPause()) { setPaused(true); }
    return false;
  }
  // while paused: UP / DOWN moves, ENTER / SPACE picks
  if (paused) {
    const n = pauseItems().length;
    if (keyCode === UP_ARROW || key === 'w' || key === 'W') {
      pauseSel = (pauseSel + n - 1) % n;
    } else if (keyCode === DOWN_ARROW || key === 's' || key === 'S') {
      pauseSel = (pauseSel + 1) % n;
    } else if (key === ' ' || keyCode === ENTER) {
      pauseChoose(pauseSel);
    }
    return false;
  }
  const m = { 37: [-1, 0], 39: [1, 0], 38: [0, -1], 40: [0, 1], 65: [-1, 0], 68: [1, 0], 87: [0, -1], 83: [0, 1] };
  if (key === ' ' || keyCode === ENTER) {
    pressAction();
    return false;
  }
  if (m[keyCode]) {
    setWant(m[keyCode]);
    return false;
  }
}

function touchStarted() {
  if ('PointerEvent' in window) return false;
  GameAudio.unlock();
  touchX = mouseX;
  touchY = mouseY;
  titleTouchHandled = state === 'title';
  if (titleTouchHandled) { pressAction(); }
  return false;
}

function touchMoved() {
  return false;                         // keep iPhone swipes inside the game
}

function touchEnded() {
  if ('PointerEvent' in window) return false;
  GameAudio.unlock();
  if (titleTouchHandled) {
    titleTouchHandled = false;
    return false;
  }
  const dx = mouseX - touchX, dy = mouseY - touchY;
  if (max(abs(dx), abs(dy)) > 8) {
    if (!paused) { setWant(abs(dx) > abs(dy) ? [dx > 0 ? 1 : -1, 0] : [0, dy > 0 ? 1 : -1]); }
  } else if (!handlePauseTap(mouseX, mouseY)) {
    pressAction();
  }
  return false;
}

// desktop: click the pause button / pause menu items with the mouse
function mouseClicked() {
  GameAudio.unlock();
  if (!handlePauseTap(mouseX, mouseY) && (state === 'title' || state === 'bonusIntro')) { pressAction(); }
} 


// =====================================================================
//  SEA TURTLE ROUND SOUND CLIPS (embedded, like the roars below)
//  sponge = water whoosh, jelly = wooden bubble click. Used by GameAudio.bug().
// =====================================================================
const SFX_DATA = {
  sponge: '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VVVVVf/7UsSBg8nIdKqsMSzIAAA0gAAABFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMuMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//tSxKGDwAABpAAAACAAADSAAAAEVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FMy4xMDBVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/+1LEoYPAAAGkAAAAIAAANIAAAARVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVf/7UsShg8AAAaQAAAAgAAA0gAAABFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMuMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//tSxKGDwAABpAAAACAAADSAAAAEVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FMy4xMDBVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/+1LEoYPAAAGkAAAAIAAANIAAAARVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVf/7UsShg8AAAaQAAAAgAAA0gAAABFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMuMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//tSxKGDwAABpAAAACAAADSAAAAEVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FMy4xMDBVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/+1LEoYPAAAGkAAAAIAAANIAAAARVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVf/7UsShg8AAAaQAAAAgAAA0gAAABFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMuMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//tSxKGDwAABpAAAACAAADSAAAAEVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FMy4xMDBVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/+1LEoYPAAAGkAAAAIAAANIAAAARVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVf/7UsShg8AAAaQAAAAgAAA0gAAABFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMuMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//tSxKGDwAABpAAAACAAADSAAAAEVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FMy4xMDBVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/+1LEoYPAAAGkAAAAIAAANIAAAARVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVf/7UsShg8AAAaQAAAAgAAA0gAAABFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMuMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//tSxKGDwAABpAAAACAAADSAAAAEVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FMy4xMDBVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/+1LEoYPAAAGkAAAAIAAANIAAAARVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVf/7UsShg8AAAaQAAAAgAAA0gAAABFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMuMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//tSxKGDwAABpAAAACAAADSAAAAEVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FMy4xMDBVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/+1LEoYPAAAGkAAAAIAAANIAAAARVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVf/7UsShg8AAAaQAAAAgAAA0gAAABFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMuMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//tSxKGDwAABpAAAACAAADSAAAAEVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/+1LEoYPAAAGkAAAAIAAANIAAAARVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVQ==',
  jelly: 'SUQzBAAAAAADf1RYWFgAAAALAAADVE9SWQAyMDIzAFRYWFgAAAASAAADdGltZV9yZWZlcmVuY2UAMABUWFhYAAAAEQAAA2NvZGluZ19oaXN0b3J5AABUWFhYAAAAbQAAA0lTQkoASW50ZXJmYWNlLCBNdWx0aW1lZGlhLCBTY3JvbGwsIFNjcm9sbGluZywgTWVudSwgTmF2aWdhdGlvbiwgQ2xpY2ssIFNlbGVjdCwgQnViYmxlLCBCdXR0b24sIEJsZWVwLCBQaW5nAFREUkMAAAAMAAADMjAyMy0wNS0xOQBUWFhYAAAAbQAAA0lLRVkASW50ZXJmYWNlLCBNdWx0aW1lZGlhLCBTY3JvbGwsIFNjcm9sbGluZywgTWVudSwgTmF2aWdhdGlvbiwgQ2xpY2ssIFNlbGVjdCwgQnViYmxlLCBCdXR0b24sIEJsZWVwLCBQaW5nAFRYWFgAAABwAAADY29tbWVudABJbnRlcmZhY2UsIE11bHRpbWVkaWEsIFNjcm9sbCwgU2Nyb2xsaW5nLCBNZW51LCBOYXZpZ2F0aW9uLCBDbGljaywgU2VsZWN0LCBCdWJibGUsIEJ1dHRvbiwgQmxlZXAsIFBpbmcAVENPUAAAAAgAAAMyMDIzICAAVFNTRQAAAA8AAANMYXZmNjAuMTYuMTAwAAAAAAAAAAAAAAD/+3DAAAAAAAAAAAAAAAAAAAAAAABJbmZvAAAADwAAABMAABh9ABkZGRkZJiYmJiYzMzMzMz8/Pz8/P0xMTExMWVlZWVlmZmZmZnNzc3Nzc39/f39/jIyMjIyZmZmZmaampqamprOzs7OzwMDAwMDMzMzMzNnZ2dnZ2ebm5ubm8/Pz8/P//////wAAAABMYXZjNjAuMzEAAAAAAAAAAAAAAAAkA74AAAAAAAAYff+Hj48AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA//twxAAADPiFE7QUgAK2r2v3MQACljAAAAAAAEYAAxsgDGOMYxgRtqCgUCgky1CAKAEAAAAMOIwCAAAAAAAAIEkUYIAAAAAAAAIEmTIBQSIECBBC1EEAQDH/xACAIAmfUCAIA+D9QJg+f/+D4fy4Pg+D7+XBwEAQBDgg7lBhKczQKUiYnkYjCQiEf8hIRcurn/iP4PhDDKY01xI8Iey0ADKg54NjAlAUUwTIGNoUoM2OeJ2I8AiQJ/DjxCQWQRALIiiaEWHeYHsZwdRECgTiIhMIWMSkZnpoaKk4iXycM0lJJKfs2T5iMuRM1Iubr0VUUP8zL7l83QL7oUTGiitFv/lcwJw+gggaWM1o9LqS//5uiXzczL8i580J9IuFcwlYTBUSrO//ygEc7SoDQBUOqp1yRhsBAB8TQv/7csQHABI5L01ZigASLBtoPzOQAPUS9u5fpaL54JXvJBQJVzLmAXMpFI3FDAYQIigLO1giQB0IEgYWlFJaJLkmTiYGADAKYgClAy46Qv6Kio2LhiT5E1DlhjgGuSAipnXMj61Lm9nQGeIaAwDMBUi4ir1sec0dbnRqizhYCCDLk9/3QY00FuMsOwZcfIucg48k2bf//+dN3EiAAmZEjVVAAAX/jjQIAA6OD12ualZzPF/wEWpUIj0oYEBDZQU8xEi/6+gafTP7qmDHEVU4FaoedF9ZXiCVDa7VzTUq+kupz9XcdM+Ghkau86sDD1iz9WrZhbMoYVzXpHzgiLvVDVHLJVdlNbeEph2YrTU/nnKN7/W88P7/7uZPU91manoJwHVfLFaSNu2a2tNBIuKQRhsADCG9V/yIPpLp//twxAsAEyEhS7mMABo1p6t3M0AC6uVvFYaDnxUx54NKaWu1F8dBxzYZOBVULkVq/WUPo+Oix/Galye3//lxGSWH0XYDCsVcLGAsu//l6Aib4NMe99Dnpkzux5pKxfx//9ai17VJP1OMRqxmz/6/////DG3GL1tnECRv8svyyrRqNf/////u5RU78TmcYvZ83WjUa1TU2goaiPRaT7+sOCQSgUCAP/3G9x3/9FN9ixPvNwlqHKK/7LMRzwMIJBYm7qJcwGUBIIT4X+Z8qFkkyCF0gQXOBqv6abkMHAI8NSiIyBtn+dFkE4gWRlwNcMAGFkXjrEe/yJjNm78FpYhMTRFCKE4Y///kXJ9zc4VB2E2b///+boIGi3TdA0O//6XlC4WABMLVy7ZXNTIwqoZp7kBRNbbDcoHUoP/7csQJgBK08Vv5h4ACTKKnvzUQAWJ6pZoRRwvTN82AiIBC0BQ2udxjeD+DQQg/gBSLiddsZfG6LCLlvw2uI2p5TMMF4brBqlEPZ6wjeLaTpXzxrQn/vvcBWatuCikEw1tn17Jqn23xy87zrLCnM7x7QYMSMhESm9xH97oSs4ix4iLjCzQ0cd/qLNCRYmEi3TB8CbJUJPESAEuzMsQ0wFyEYkicuoQAGr///0ZiSGLpZeZKWZUgxsDDedDNi/IaMyk4uQjhcyZse5BymDfQmDc2RS8yTHUNUAi1qSR+ANRzjU6TYWGvMT44zDmJRIqBGEBHwRM+ahfIuGzGRNDwLLPI0lE0RYP2GbHCMqeNVsiCMCFyeJ4sl8QuM8G2GRsY1mJMjmlz/5yq2gylFotDQZForDgcCgaDQb65//twxAeAEeWVablJABJLLW2/J0ALGZuMaDdgAojH0KUDkQNCbw4wcYCuhwXC4AMYEDA+8Diwyx586UhwDjHcNEGzfyQL9TAAGJYGJxlhjf007IRjCoRIouTv/2ywYjlEBJk8Zf91My/U6KzxPk+TB7/7bsmbs71qUo3HMHIH8ezn//2s1mf9EumBAx9kCIQslwi581VDhDgAAABEKqBvP99XAkEgcDVqQ6sBNAKuG6GNM6BBrkzhZo2ICaqcHKgFhwX+AyYoQFEolpcmSGiugYJiipyG+ACVE9qLrCMRBAjXPrUXuRY2Y6bGydHJpTrSSSJ0liUKZ02U7u6a3pF5Gl9ExLvUtFGkl//pHC8ktH0TEyS//+s0JwqG71rdBBJaJMlIvGIV/YR4iHeXdDKHeWb//7//8bMD0//7csQIgBBw92/494ASdB9otzGAAgVEkOHFNA5EKURbzLLuTxOnc1nXgxs6H0TssZxJJC1apYDSpGwuD2IzNr741EvrOE7A25aexLbzmHPret0vBgRq5rivxvO7/y5rApCgxrvfb119wY2a/dYngX8HWPWuXshn82LnGAFzEqKo/D5z/////pjtetrpkls1krkYDAQBrU+/hgCGeVcuuhDT+p2EqmUNMHDK9dGDi75ISbTuXNXxDCI/u+Ykl/i4jxNxZzJou/Fi8x8vvBiuWlSKAXCcqHHYcRdbW3RSbpncZDTbx5+LrxxhkCO+/9ZukseSD/pf5vePbeGHOdwpnHsw3doKf///////////+W1pBOy6iuxtn/qB4Qpca///C7DLn/6q9ktzjKiUYlCQkEgsEYbAqW6CU3Vi//twxAqAEl0lZbmHgBI2qKz3MNAC22XoImuLpmSpADwTmC7baVIag8FUSmWYI2cBfwUhfXHEDZlzP3NFJ1lk//VFMRNH6W1K1k///vjU7z4YmMt0f//9UUgUV+9EFYldHYlc+///79/v53TWfh9WtIMWv////ePIm3k24FNfFpYUaDCjVEv5woGAQDIgB+CsWHg1GpbY2mkrbZEw26nG43ahyqIyYr5hcSZLHkgJdBsNPFPZdE2CqJH1oiXi8gDpGDmI7j5cWXCgTD7HB4mSSY5yYPAL2MO5dMXJGlVdDeis9/5mozJRaazdaSzF0aKKqJRL5LokmOcYAxJfvqd/pclDRi4yZoyZgXFLRVSUkZVf9dBRoMDAgMxARUL1KY/xarHm////t//9tdrbBGAy3DksTDhQAA+2qP/7csQMABKpkVu4+QASXzKufx7QAzYTsVGwFQ/LGxGpAiKFUUEMqFrwN5RchFyosZgCuANIO86TpdUZpxRQbzifCfMjYzTTQQNC+Rcex2FUh4yBik6KJi6kEHubHmMB5LqVkUTF1GiCi4yjAxWYENVmVaKVVSCRcNOgm8h7X//mCHoIdNk1ITh63////+cXrab62d4dYhXhIZKdf3tNptLbRcidVIF24K3AOtgURBEtPB0IQXhFReIAXgRgkjAFGfHuOwYAeZmOQJqI2PhJkAkmGWHMJM3QdAxNESSNETaZl8TAeiC1U3pn0Z8eA53Yvm+gmgcrNEqCTOmXzc0u7M63depFaSN6CCDoMn0W22Xpb/l8vm7JpoNQbSf/uv//0C4g5gaG6cvm6aOpAyAAAgAAAAACBBABCsIi//twxAgAEbW/SdmaAAJZL61/GyBCsFzf44Gw6tj/uCBK8oj/gZNUBmyRMtgAgAwiBhitI7wGBJDhmh1F2oveXgxqLgHNPf+RYdIgqIKl5P/8u6zIixAv/+ZE0YmrGJFSK///1mKknq0v///MmNjhigYkyTp4pFcnSkX/////y4TpAjdMio+i6TRuQ43IqiiYpGKAIgKoLAK4MsMQ3FotEQgDHMKssBWwrwc2MsvgrgoZqTY54x/HeT4N50zhotk4YXAkhFRkyyv+LkIIaDmHifLZFyELn6fWX10Gf/N0S/IubE5dBa2b/lcwJw2LixZBERm/6kv/g3YKUYmCAEQC4cRuOYBzIAV////4yZVJ9IWYLgYMUBlgdguQkC+PAy6xEFTuS//4HeTTBpUgZCMAZAX/wo5uG6I6aP/7csQIABAyCz/c84AJ8hzlspiwAJMiu5dUJcefriXSNh4qQOQ2ciopICIBwSmK6jVFNo6mJckPDdFjZ0U0wanMrW3NdlOovpuYrtvZ9WXdNqb9Ed7KZRurLW39lv92VTmer07L9/qvoiuml7u9v02VWNNN+rGmnHHHIju/c5Djq6HHHEiQoAQmEAA4AEzMzhaHFaEy8eScEAFy4Yg3HsqWJ5omk1ddBNRVJYuGwPA8huBISTM4rDpb/F8sXo9ft0VnN+o3Oc7i2zX97Yjhzod+yafCx84kauYuo9hkysiTGuDWR3rGgqJUUqqAoKgq9T9sFRr6jyG11aapYRN/BoGnfh1tVmIVq0VDRymMKAMAn9fn+5Y1OHx2cocGMYnVb1ETuiyykKaF1yYG6RBAigA7AxgNMiJOpk4J//twxBuAFoWFTbmJgBJLIie/H4AAiJ3IAXSuAAIc1NYgMmKAFkEQHgvDwOgSQQRDdCdidJ8yNjRDTUCkANQAuoEoEPDojhSl04ZoHnQ5CDMjnEgF1BRN0TE4TZug/7ZDDo5hECkURc4rQc82QN00lNV/8kyISbIORcXOTBFyuXXUlZV2RV//1IPbb9lrQWYgREwpmImADCvDQAm7ZIC0mwABz5+fiYFzk7dIsAHQyWxDrc12ti7jFH0M4DX48qmbshYIu9t4lUbG7n/MxXCzDdHE6aBWswdGYzBWPHXppZunice270SebL/q5Y9l/fl/dVcKtWW4f/P/8v3nnhz7FvsAyCejWtf+O+fvn4YYfhz8PwxwltannqtBTN/9B0TCSN//+xZmaplXKWdkRTSt/b66CQJD8/19VP/7csQKABBw30v5h4ACCjIt/zEQAgOKrX26sVdoCIaYa9qCwziLiJZbJ02P0oiVUuIilprr7Khg9UsZebsVhMZhq5jmVB7Vk2+hxcfC0ejfRmV8K1WvcK8a9YM0zI2OCvnc7PbxHzXJjFt49XkC+JdXl1bE7ToU9CNowaxoEDx75f/q1pB3dnUkQyZoUShP++o0AgC//jm6bbPqrSs2Zw5i7cfGCiAQ7EwVh4gbE+VThPHUwxOLQIJrWsv9Xcn1LWmXFE49JbpTik0GSLxotboKZaaJfZFJaKl6E0u6y+5ubv/9nQoXTTppubv///9N6emm6af/////90EDdD///8Bvf+D5zgMXkAmYRFZWmIiIo3w2GEtjcyhn/4Xxjvm++TtCM+0BkCwIc1JId8LlCkRZAyzU8Z8mhjRO//twxBmAEE1Rc/j4ABIoJSw3HvACqSKKL8jRkRSJ0pfoIOsTuOInSkXTVa//KRMmBBjI+UlLq/8xOE0YmA5SJAiJf/9SC1GRsoyL0vHywXv60EUWf1LL5q/0i8iajQ0rxLowfaLf9JbR/vh7fhJAQACB/3nsXwEUeRbo16Bh3Ljg3jCmDpOn9VHAqBDU8jvWpcD9L2q2K2VN/+SAIcNRrTME7Ths+9a/mMXw6FQTsg8J7VhzX//+O8cHjPiJqR8+y8g/d96w+ze9Nf/sMRig1r4ak////79/vf/37/TErq119bhPvoHAMHwQM54FfbUXBXVbARAHIAgAQmJAL//c2F0//2E1zyjOmEJwy6RKIxfTAQcAzAkAKGNHgKBwtHGkHJGorb2ZNyPELjMDuuljjIYOwXAiUieIaf/7csQlAA/dkWe5igAZ9pVqv5+AACJ792TdNy4XVJf+tOnm5DSwbpPWyS26k3v9yYJ8vP6KP/f7/U+qlWr////9Kk6kk0kjFKLi95MugAKgAAB2/JfSwk4OxrLqaJztqNcW1IsJokSI/HUwYrKI0t762fP1+8cdSl/Z21jnrlecm5fMSyPxeaeCzObz5ztaUZP5Ow3apMbf5/+8bNLVvWql6uDjrRo4DCUJse74RNNGf5cgFgGQCIEFgyevlESYRB8gFgXAI1DVB5hnMABWAAC3P/dLDtSmgl/adyYdmqOdjrkGFQxAMSfcHKDrvc637fXrv/43picj+QpEmSbxYiQiYqhWyRoOoVoRvEFUAtx9ltaE9HVt3tLZ9t4YXFTOTDFtkllJBMXoMGyWY0diqSS2bd///7JopioN//twxDkAEByvQfWHgAnUD5+DPcAALf5Tf17ne2BE0U1KKVhLpuGmfe6SGhgTgDITAaBqXuMBADUwFgPzCnBxMHYcA2UCpDAnFENfcRQ+hJjPAIM+c0LA41negEXkfwwCPSisihB6h01DzB4dfuo1+ih/G/l3ZecwOCUD4csJ+mRBgX6wuKKBQCvR/52BOC4oKrZlxAi/ZoTSMFoEQwJADjAIAMMAwAYug7JaMwDwBQUAW2oBAWMCsEwOC6MEsTMwxCyTYSJxMx0hYxlRHDUD3OBQk3ErzPhnMQB1jAVAC6oSnW5cshyMOw7mNPLJRGL1eno5FI4KVuMGgIwKBi3ymztXLNruFJhh+dsRmHvzH+AEMAD45/Q/9H/gACnLsY0IOt1Ya0zp3qdrMPMqa8XWIIT6fMnCFrxiA//7csRQAxAcfugd7gAJQAjejZ0ZiKlyPLPGbAoBCSJGyJGZ9EgZUDT1g0JV4aiJ/Ep2dqbDv6w1ET56VwVzst/DUtg1/y0QADmy8bGGT/mcyqGi5cn1LR2JidkbHCmpoBIYoKA0FW1BNJmgMECDkdjFDAwZFRUUEDBkOzs///+i//9V//9EW///+qK7fKGDAyHZyhgakoUwUMDBkoqKGChQRyKioDBgmZ+LfFSJkFhdmM/qFvWKqkxBTUUzLjEwMKqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq//twxHoDzgVYiq7sQwAAADSAAAAEqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqkxBTUUzLjEwMKqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqv/7cMRtg8AAAaQAAAAgAAA0gAAABKqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqTEFNRTMuMTAwqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqr/+3LEbQPAAAGkAAAAIAAANIAAAASqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqg=='
};


// =====================================================================
//  ANIMAL CALL RECORDINGS (embedded so there's nothing extra to upload)
//  Trimmed + volume-matched mp3 clips, stored as text. Used by GameAudio.roar().
// =====================================================================
const CALL_DATA = {
  lion: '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',
  snow: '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',
  tiger: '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',
  rhino: 'SUQzBAAAAAAAI1RTU0UAAAAPAAADTGF2ZjYwLjE2LjEwMAAAAAAAAAAAAAAA//OEwAAAAAAAAAAAAEluZm8AAAAPAAAAUAAAPMAABgkMDxISFhkcHx8iJSksLC8yNTg4PD9CRUVIS09SUlVYW15eYWVoa2tucXR4eHt+gYSEh4uOkZGUl5qenqGkp6qqrbC0t7e6vcDDw8fKzdDQ09ba3d3g4+bp6e3w8/b2+fz/AAAAAExhdmM2MC4zMQAAAAAAAAAAAAAAACQEUAAAAAAAADzAirsIiwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA//OExAAAAANIAAAAABDawrHlYbGzv7HIEjQY+BcEoMMB3BjmYABwDNBkoE0IQqG9DycHRFP8nZOydnXPHPwQgTBlFfAdw5yYAAMAzQYrgOQTBoT6HqBDFBMxnOaajbCdnXOwKyJmHHpTXze//xSmWND2eAh6j28ZImb7////+///feH98U1m98P4/pT3v73////3/6U16Up83f3w/jtACkh+zJ4gDEoDjklZTZYLs5/As0YRBiYkDdzMFAgxAwAG//OExLMkmpFUy094AbMXhKK7G4WyAIAEAEBgBcMwGGIA4GHUFBuhgYMRJgYswfgYTgeARAaAAvcDK+igDQCd0DF0XtZuT7Jg0CUBh6CABg+BIHsiEgGj8cwGQAc4GQAXoGDkFQTAs908DA2AMd5QEOBtwLTAMBwHgCANgYAwBDiAwCgKAOBL93AwDAGDYQbFmrkADgwEggAwOABAwEAgBQDYZHCyYHAK/4zCKygThP3HMAiAUA4BAN4CMDBYWFBQ//OExNNHNDIkCZ2wAAKMqDYP//NXHeXGOFw0Fln1jIENC/gWWChT6YguT41BiiYhg3//zNAcZgaGn/lsXEUxDxOJP///////7fQf+s2N0M45azpFyLleBSwzbcugNGk+CakXjqgkrrq3L3T1QnwubbKDUA4lKuuD26wGphCGCJLgo4BLMss2qDckMWs3azDOVM1cteWbqhBqlwyIHApLkxb6te5SK4lEYjFPPVYYZ6vbr/zcjvMPkUhh7GWZye4///OExGlBxB6Bd9jIAg4Dhu/KIhQ0ttpDqOmw+B5Z9HKrM/Vk8MzrgWZ6USVy6OkcCafKDq7gSiG38p7EroIV35qQW5+khdeiqyL//8+4TM93WpN76U8oikrd/coyjcbk0U5KJZG98lHYvHblHVks/lh//////////////+fP///////////9555/Yn73/9F//9SX9//+F/uNS2V29yuX9/WMfsw3MSuYkbzdJX7Ry2wkFTYels8p3FYfiaBFTm0l//OExBUoLBKIBtJFSKOgw5rDbPU3SHsJhh6AszKczg4Y2H+bHUNmscGmKAIcKAwEmGkxhAQyEEBqkAQxG0GBHMZTK4QUNhhOUsbrvlcILki8/DLLIQSZOky6Kpipc7yKyncDUOdhlRz2Ks901alWKgxT9vJ392OwN7kLi6qvcp4s6Ub///7f//Oq91Vmp6P/tZ5EekpVQYdFgS/2eiAMMJHh4UgOGqJNN75p9GMtrBkcHQNv13JfRBWeAtPgkIFB//OExCctNBaQJtsLSHNFSzMGAKN50ZOZejigAEBzDzBgQRhiagjASAJJQpCxipZaIxBXkHUp6PZT+E+yaRf/TZf0OMVbXoogK6fqNXzQPGFHUQneMqjiY8guxw++h2OQxUscp3ZxgoQbZGY75/nPjHIMFTj2OguLhwYsxmeIApzkFBBTvV///6N//9PQUIlnalPXruc+i6IyxNFwaS29YpIS+LpqYuEwlQSvGn1km4ch2QwO7NSxqSv+xMyAkAIX//OExCUo5BKsrsjLciTQECRDJIdKB0Wy1kkU2aw0ZhbzuG8ryxS9nVqcoP3l+uW/mQscke1zSjLDm4LwpMnFi8CG4VNipdLV7LsyQeMQ4mDlF//9Kzj48FUBBZBIiiio5mZzZhAaGHUp239P/8gwrK/5V68OuHwYPnI6eVkL+d4mA4gLnwuEmKogE0UQllipdr1HVxXqsim6vfep9KZqUORmkor2NJSPyu9HpHMzjLyBRaP0HP8sd1nblcqizuEK//OExDQibBbBVsLLKlhe4+u7Pua+Vor/hZmJR/hyqREkYfsilRD6kNQmhUfO3Xrm7G0SqZ0dP/Y7UmOqy1ejU1YcFCbiBVL/87/+6Mn6K/TpYuQy/+ovHiuVXU3FxzIKOYciGit5VSFGZWlKpkSwu8KlHpxIpFKSp9CMJ4HEHyIiAYWXKpcByaiRig7DUglJCMUt1r66lltvHnEisoi29+4BDQOFAund1CYBjhZEPo4O0k6oV1RIsjixJ5BJG20W//OExF0hwqqsDn6KzLOZBaqt52ZjqQQbJIQn5bT1adk9qL0izQqyv6eHupWvGDBv8jHPpiEwBlkEqSd25TImozHVZ8JDTciV2nprMV7q92VPe4r1JoiTGaiAbgy+V0MPQI1SKT0zSBeT7vN6Rq0kV1VZ/8qB6t9fLVJiz5r9WZnIyO74CQ8hpdk0sqX0ed6zTmtHStgm21TrK+bVfoS0oIMQ5qNzaf7f1///2ZDJ///ChyiH+LVw2FXZFWk3c1kp//OExIkgW/7FVsJFLxYgi4myYjydYh6lYozNhgjbP6uRCh1m6wACELs/iZn4oTpHKlmpRK9ioBEGZF+PY01JP5mofJYmHtX7/2ijjT/7HOlXzMzXz6+ZqMQzOtntyfVF1WPmEHsYSWBxw5jI5mHH9Tq5jHQzO6Jvf6uT///v6ntWn6vXnOdAoQKPuRRQmzhMQU0EyaZw86zIX7YH2v/OROAWUMCxm3aTPr0AZCJiCTpkEJjDA0dCEwGKg+WgSSAJ//OExLoiO97FVnmFMgLB65woRL0wWq1HVUaxkvnLi8otv+DokDCNhlVfIMOOsLCUAOxpBAgApIpJMYPKqtHmqt2gkJpK5xO3OKubL/qRG5/bFOEJY5xDSuUH/vFmPhwiYNHkXOd/76zvh3w2GuoKtwQcXRUA8VTlxAaTKAQaXOBQrnK4nT6JQEUDRYAquIYAALnLLIcjTicskYMECgEdMgKBA3ID/nrySBOeHaFr2AmWQcIAOcL+vSmumPEVQJMO//OExOElGo6kBtJHRiM7Q7Mce2bbNJqs9hO5ZSGWMyRsbPAtJfqx6Nw1DjuvlT3LcfkeQcGjRsRcRU5zjWjg+JBFB6iIwVvHu6uSQWFfiQujCzeqjmFRJU3zjBczxJ/WtzshyszpdU9X//////////9Q8KjMeDNkF2UAD5kgCoKZCAjxDDkVGBRjlTNsceRBJiEIGWwP8FwiFDgWAhk028MxCTCRgwE+FxsDq5pJIaAYGbpwYvtIM2YzXAQMlgaB//OExP8uJBaQBN5K9ucxYtGPCqqmIdIWtq3NHz4s2HG4w058uls8+k79BEXmfxozE5NUiTW3ngvcGO9cuW5dAMGWQHIKEcpROWzPI4YJlmlNNEdyh4/NvWrIbHjPlBiWQTQ8UlNZdEavjojRIyvppNHIPue0WDMl////+10NA1POEQlVAQ74IiKpGCBo8Ezchf0iBJVOjoVRRlsQyKNpxdAJBQUFBQFMMCDIIIiMETjGCM2q+MeDBRhT9NrJEBqw//OExPkvEo6MBt5REK6hCBkgEXXL3B0Gk7IWEIhv82rsJrk4WIKGyIp69ir8JQOuoTFPpra0w8jkCym47DaJBew4VWGWPSE2Wvi3jNk3usa+M+VxbHCTX/xnsu8lAEKZEGB0GcCdCIcyI6zlmK1tSLYiMPhjs70Ckf//////////oBi/h9UCQA2vg2dkgqFTgwgtY48MTcWqQjVQt1irAGK1IZLIhDNYyMhiVAmsTIMWDNbwDbBbEwA0ykk3RBIV//OExO8tE9qQBtvFUPSC1CFlO+YgmZYU2jdG5JNwK2kiE4GtjqCr/8mbRSmZSBuW7RjokwCQ5UpuJ2tfezVmVZcm07ttUGHaY4yOST850VO1ao1lMQgqGO1UdjLPMb9FotUZmOVGKo7///zP/0/5hl//MM+EQGiZGPG5/hCXGBMm4Cbu0ceLOxlYo/RukrTdTDX0lY34PXFoZEJzMZHFQ8dLHjfgIkt01Ko65VHhZxZcxctWOGGCiMMw1eaBpgaY//OExO0qxAKZRtMPTvA3CTDbRvXjZoxXlHH5qph2vj/6n9VKGXWcWRR+J8fWSWsZRq7YlosOONV6FJi5ISAYcy2mUAMRf9zK5ulbKdvIEzCKDkUo5DuYqujdHKPJIzVOplilEdU//6qz9/30p1ct6onkOYogWOURlOpxmM+gQAJX6astzbCIuKrYs3CNxAeS3KH1ZS6EUbcqBMppXK3YER4Ylb6CBleCB04tFTOs3cWQTTgp2kCLaQCp0ORE34U6//OExPUtK/KYpsaK26tCNUkOd7Xy1r89a13LeoDVos4RC2RgVv5dxohx6aE1lJs+oJYj57/v/oz/ef/9PUv/WSdN6efezhyeuGEdtCvtpOzpIZ+ukrJvb1qM3D4eEShTqg9r+rv//o//X/K9eP5mQegeDj41xUWFlOYdh0SINRzVCh2BoDKgHAhUGiDiXNMFDgwcJVLx4LJImage8YQCAoGTYALKwckSYHEpr1FBwOAxtMIl8+3aTGA8MEFYzYoz//OExPMs2/61dsJLk3RCCYly4wgHjiMeM7hBCIMBxmB+mIQmYYAhhUCGpngb1FgiCZZswghkNV3AAGA0VgILrDP8pgRBN+2rPKxlp9RudiEo2l9QMl3DgdppjYCjQEEgE0wICjv5qLNdVpdpkY0GZC2VzWYT9VsVeQW43ALrWq6dk/2mdN9oyxgwACn+v6YRAlmnt63M3TnN5H8WI2uJ3uDWN9S5P1NMq5HaSpCXxzHKZC+yKs6n5/MSYZpz90ty//OExPJJTAJoAuPF6zx+3qltdLhnW2Se8Mk8/VD1x1Gmn/rrfzf////dP/Z937vv/SZxTcioDMUQGIECxkFDkKoAGraHBELAoUFC7WtwOIwwHHdwW/JAEgHfRfQEDwkIX0fYCh9ChdCJhg82mCzAgKBoUMyL47ALQEMUJxiI0G3gnIklAcJDL4UtJomDxKBp2JAqQMAAQWbjq4gJJgtQyF/kS43BM9B8GxCER3rljoCaI2qwaKy/o4zBON3KSgmV//OExH84k+6ABuMFrWJ5HYb0pGq9cJMrEjVIrklY3oSuPKDJlsHCMyZjoPR/R35nFUzOJuyy9en87jglNGnYcAwaPKGm5Q0GsNclqmurrH1V1442YV2KMjjFQanR9Tf/////X+gYilwfnQwlAv8QqmoQAWvQASAUIYojZb+iQwPifmYaUX6iN4CoIGwtbQtaPEp6jowaUZmxDK3gucH2oJqLOTDauDPSUWTEokFAaAgoKRFMTKwoZBB+2VRcwcGL//OExE8wwsKIps7W2L1b4S115twzTtOryZ45Fz/xaREMm0aLL4woapQ50FWcIKlqR8EPXmGAxrM0jU4TEkZ/zcoJCRscoll5CGy47zZzL+LV1Yf8MSzhZ6LtJAzOHYN9Z6aLG5+r/S9qD1YlC7YgbRdIivN///RJ+6t9zhC0Ul2OAO4Qh8kf6DVZIYeDbkMTgTVQv6nm/aAgwoRCtDsYQ8d8IPKiUubFMctIfdYFxZhTRqwCPINFmbFNHBQUuuZ4//OExD8pOkqUBNMRSogIqZIUzG/FoGbeOR4Go8dLqC65FZ2Zb0kEECBOENeRfP4Ou8en4isaDVzxxAoEBzs0eN6dV7kwGo67nX/izIx//UGDfvkfAiwQmPtxVyyba3HzIsFAEwTGARf////rbRKCNwOGlwALHliNnKgdq8gggaCt9nx2Z261t9YaeoxoZ9S3w4KEIGKKOmLjicA2zsDODYKS0iaxKNEIBEYoEGNRg4b4EGtwXc/SSjX+XnSQRjtt//OExE0m8raYBtMHTl0cS/pmWjEqrx/QDZwwJ7EFEqZXEtjYx9O3qWrXTMzVD2J8I1pFX//9j8t/c8mLJIJBOVcjEQs1PyItaLkP+VrAYqJnKR////BbqCSCuHUAiW1nLuEAJi1VojvXKeVztNQuBYrsKEiMqYKmMAiwsGBJEWliAnFRFoQGBgULix0QzdG9X4cGf9CUj6IZiAIIpaTrYm6x36la5MMz1Wg5jPGy6WnoVl4V0TexexHUWJV28NCK//OExGQkq9qcBtMFLqz0VDnVDF/eVVNsyPRnkqLKGM7oqNZ/31IdPVyFQdmVq0r//////////QAcGPDCAIj4uOqhCl7TKBRMc6lSHWtxJ94BjjDF8oPuQzMUCkY4IEkggEwARCKE6kxwWUOwBPphoJPRZbKrGgsydV6bxb13GwSexkGBfs4wkrIu79QnAYjGiIjIx8GECBg6dCprGlI0GqFzTlb41IC+5K5ysRvPMpplNVpJmjhTtHXLuPOi2o6T//OExIQo5BKUBspPStm+aRRuac5zC8wTqXR+3/////////+UEstEctiBvJlqAI8RkDN19L3hRVBJBSm9TYuo6q+HgU4alEHSdiGmdp6CIK6wEEhbeDHZgiolfCgYKEB4A15hKfoKLS9FAcEhwWw6Uj5LbuIJ+S65y9fVZFMbS0KwRTJzcR4ywUK/E/H71xYsFDI/whQICOynVAT9vTmED8mQqOoMEh0kd1oLMzGR2UGz+j/2MEKJIDIm/////7HB//OExJMlSrqUBtMFSK8NVSe3BoQscjsDIEUDYbnKjv0ZCERFXct1bzuI3rlUxpyQC1IvGZQ8QVQswM+EBTUWnhAkvk2z+xcODExwdELGRNlauHga890ncLRJKttocrVxS+fOi0YA+W6PKHkSCO3HCIlH31FUFA/JFGi79hbHD+bqUMVv/2ajxEHDBkDyDMoHhgKwU0O7ZUKH1QzFn6ob9f/w3718MMY4BZUmUeL6mwCvNTNGUvNyApbAboQPi7zX//OExLAmYraIAtMRSWH2eKKRyAEA6XzIxkEwBAe6YwqmhmIHCECg1yl2ZABkF5p8Jzl0gg5h0QeeimJ/KpkhR4lnrLXe8fScfDGQZ3lhbZmp065vKxZn+bOxTGWxv9Y3+WlUKUaN/kUqFEYXrEggg2cvgSigdiYNfrRRzTX18U3smO+1FaQ2G+cMqpWFhRi6cwyFOlFQWTKTZE/8UmS8KZBbBHKZWBZQu1PQOJu0wMzQBN8xaA0eUFARkuYYkEKw//OExMkkynaEAsvRSAkioCJgIkHARsaCuWoSTB0xWsum16QtaWi1Sjl7+vzDMMyabe792Ke5Gg4bCpUuiM3v3APbDWa1HnXPESZK2lBWNQUd0iX2kWm+OyvpdK4FVnxG2ec50mJt0jJoCk9//tQhW+gC1JnB9G1KhWYjjkt88Hk1UVDMBgK4IHkw4iDF0yIsy9yoCgKSMxUAfN2EFGEPImM2VQYiTGQLFD4AgDBCjsODEhW9NIICg5coGyDIFRZj//OExOgqGrZ0ANJFqAxMDJESCkaunAbjMYNlZKm+y91q9R0c4Z+F/lF3pfpecPrWaOpY/8uc1+KSGrN5/7fazB3Kj7a5fK3o6f4rZquZQ1B8t9CgRXF/RTRhtgy1E5SaL1nORSiZ+jp87RrcXQM013sre8xzMtNE8bC6AVO7rNxNwyQQemD4ZE5VQHERkak2u18FGnIWWoGkc7r1lkW4vYypEAhCtYSlCi07IAI2qRHjgjLkQ9BySDxltGEZkOYA//OExPIseoJwANYZECPYRdsbdFGrLTWNLcf8iBJ7tWIulbd5v3zuOHADO15sHRiZMxh5nPjmMgsuLK5DR2aRYZE6TlESS++cNHM/03WHNxoLqJto2mTlOKFB9y+paxD6Axry46L504vUym0+WUs9i6kM0ga97PmemBn5ydYftfPgQ99u274qAMKPG0oIzlNwzCsDUiweW/TJQMS9JAaZC9iIGoW2xJU6l6J6+oBHkyI4OLBxZ08HAWBRyEY2EUBp//OExPMucpJoANYZEQEvkk8TLw+r5NcuKxKMwM/zDnfBScBt5F71DFXJsxh9nLgpxorWgpOSnduhS4FdTOj2PBhQ7XeUikbCUvJC1KtskV/JpRQ97Ri6YFrEAkE4dFB7DWrJ30yvOI1jlFHMKUc7WUJ1YNUTAUPIHisEBVeN+ZkL+R3F3S0qQU////1f+GCdCQxDRLzFhQ4aXAT6MgGBUMlAL3L+NwQhRDiZe4UExUWBrDoqSQwxEcFlUO8ZmCpe//OExOwu6rpoBMsLjHNwzMcLEIsxYtLAFEi+6Tqbbfq3oSWloluK/kadagQMB0BMK4yFEcURys1HDohPTxfxPlKVZzqZfUa4XzkUKSVUVxbXulU0ey6YHka2Ln9P+dSq3mGwQpmXHaG0rnqpn+RD1GjdgkOUocxIhj+TFEcUKKI6GiRTGGiKP3Gjv/VSBkf8mTO7/1/dGQQMBm////D3xCjEYePKAIpDwD/CFDZok25c5PNGhmT6q+lrvOpOi0pA//OExOMx2vZkAtPRUvtfTHjK92uIJHaWmVbJ0o3LIaUIXSh8FjumulnK84gsDGKCap30olpLdon9p6mox3jMHdkTvzMNRaGn/sho7Fz2p5KbNTVtJdc3GMpZkEcwquuj4jZpaSZGcHRU97/e4pBKR5OE4Rf933u18zs2ctOVtKMqwdX0BZgne6uZURFf///////K3/ob9HCgJSxUbRAqyEPIlCgjYhkVULXY4VQUx0UoMRYDAW8dF/oov1nSugcE//OExM4qBBJwBsJFjMRLSBBJonpWFyKFrcZb2Tu260Rfx0GvL8mmmSlRZzmyNzUBk2qKmtyCBUJUSZFlL7NpwpiZXppyZ9Us/YGiNSZ84IJsIejZXOnSgpEBkh0vGgNxIABalMyHKIYdsxE9WNP/Q7xqSJodufsAw/+IUGpoMgvvb3pyy3UgzEDr5phYsYMCACEZkwAjFK/bHI4o5DbLrg9BOwFN1qKq7IigYW0BS1HdKkBGwINaeXoLeJ3qUptu//OExNknmjJoAMpNhZI4NlZAwkQAJZG3kjDzsPiK0VBpczGYylVuHnRaizl7ZlnLdY6kTIbK0cSQJWILRWY98+Sl5+XyaZsoTDkXGJH5WgEsppGnioPisPhJJxIvGvXxMBnRAQ4Hdj0QCcdX//eUdg3I3p4ndNLt+XkPjQ3mS+WUBmQV38xYCRGMHOihlQ+ChEFQxgwIlmYiJI5UKAyLF8xIDTKMEEeqbumE8oOYUEfYiCR/R1IIiVYarLRijZYR//OExO0tQqpgAtMNi0Zla2SuijYPOojF6gCCXzbWmWHaE2qULLkaV80jOGxWYDaVF38Zy+U2z2DG7M6lTwqlawMUM2OlKQfNOV1i4JBOQxYTznGzgmeIIkqzQumXxHAlxhSU0AnDWDAq67EUkMXR/AUX7Lvllu8zMzt3rRzW+TD7e9eLs+ZmB5wSCs4EeEPzbrMashNAQqwBc0t8u5EdSSVjgRBMwGEInLlVKtxIV6HBVXdiWqrwgBXDzcVUPbgg//OExOsuOn5YAN5YnQD+lQG4xy7IWT9XHSiUAhBKjlGShRwpdgSiNorzrIa1oa4vUohRtTMWGSE1Rtfdb6/RO0VslT6bTE2kzR036JY4cTACSCovyx6B1eWItaPn9O7c8Te1//+zKF7X+w6cppwi0nnzpsimXhleIS5pKoJekoREEgKAAA1yJsFL/lgKPAUf1Is6Qms9cuCI2maX+LkBdsy8DC1ImSAIDVKDKAF7S8yH7boGMOSrgNqTUlAmM0pf//OExOUmsmpgAMvTDHZghovZoDmxiGmeQY2BIQBEIMwE01psQcuCVJMoA8SLieU7mpgQjmxgVtCvpHWOqEmJx+fD14iICUdys+OB4WVjpGNUApFRw5D0qnJsgEHpqoV1OMqYGMzvz6tBO3Hy4YTkdNWS169mZnZnYClmJMAZj+c9JQsJNtsGoRpzRMlGhzuKWlu3AViVGHHVEU/43BMUjzH4yiUBRggzFwoVIQFZLiNFVSSHxYY2iVaP9O0ZeS5n//OExP0vqopUANZYudHpbksKlw2d0BARWiMwiESlRRqDXmwL9d1pLmO5WuNnkXFy8qShm7KUfzq6sUERcTA43w4J5dJ5IUqcGslpxHKZrCShEoPpWMDMtULoVuWW6YmCHKYxMMUydnT15MfxhEsVPULa2FfGqrW7lde+Y4bxuZE+5FoWAOkA6F7TpdwNVN6rABAGBwgAZpEhHDpEGT2b4tGTAk1UKn6VlZOqBQYOEFUAwRuxIcGUIULF1rLVGHgo//OExPEtwpJcANYYuKl7IFaqkyX2IATElhIupNNwqAl1iICISlEIQ5PtZBgN4EyAAAEgOe57GAxnSwqwsfU7amsTw3GyGqhjOZXJ1DTROk3GpDybMkND1U4oYuhgOnukkigqIgQ9+eVUAKBUKjI+LqUmK6GTZXiM0q3TL1aiAqmLK7X1DE5DeZW1dXMQIz2HkTvWxb8wwwrl8Dkf///+sePP4nKO6wt2A+D6VRUDNiEgTpGylpjJeaALmMkgGpTG//OExO02EsJUBtPZTEPLRoMGGBUfMYHAKMkAYCgMMGXIEh0xIJAQGGEwhBTKwAAhIsOExQJDhigCjSYMLsBAokYYEBxOZCAr8bOFgJOZXyXTBAgaUKfMcBBYYLVBwOmCqpI0riEDQwRCXgXbVlyYfRuMoMmkq1+Y8z1/WqMtryaq6dJXgiX4bz9nz+OWtR2YBeSH1UJ6qwGQw/Gqd6K8mqMkc56W3dgRAaRVBFYJPWOvtbcNxYc4JZsUi8oFw0oZ//OExMdA4/pEANvL5QE4vyQViClX7W5LqRPx72YXsVeV/WN1VlfeEuI4sHUFmMPCYpYTb/kb/////IpnT6pO2n1Q7kYij4YgsPUBnZOB8MYUMwKNwSYEUCGGGLFIdZSnPBi8YumI88MqKtPl6yFsM/CA6IRiAhR9qIiGnGxZKmAVTuY2kLmoacaBIGVlhcc020EYN9IKWFuiouQiXHyhg+tSSamlELbFIkFRwVQinBPgmaJRcMljMUyj1zQ9I8Hq//OExHYrGoZcBNYSuBou1I2OGQrD1dkBmL2jdisoeiofWTnKSP/3Hbt7Ul2XIfLb2X9dJP0i6A4lQUCd6/V//6v/xKoj6CkMWvg4aFBzmrTZ2mOsInNHGisjl64mbT79NadNtBc+P+5uATAEuheFolKMVxawrlI9Z1eZy7HMXIb5onM7W062nRgmaZOSHo9Z7PYrcuNrkCqH9ua/cWO2Racg0SRLEkyQgpx2kaMicSERuNCg5yERAZHjEhecDiNF//OExHwlQhpgAtPS1Q18dlbFdJULbaqXETgTtduJpoXcmnl1//xSsyfDNrSDR6AwgSLIGAkhiQoZ0ImIixKSmACaVhgYUPCJioiDAgeBFaElyYRgoCARgoYYeDLxEigMFBGNqQZUBAZlJi4youYKFFgZBzSzsxQSGhhJdmwsKDRwACDAioRLxYpbok8XNZmpiDhR2YaFM4dAPTM9jk8/wkTDgRWkWydbKx28cuZjr0wWsI/6vXvrp5KzOgwd+GBr//OExJpC5BI4AN5PPJUEycSVCcs5auVmfIDVMVM1MnbVhfumnqtI3Jk5dFrLInaqNGflYZiLSnoXLhSyyKwW7lB/KreZsFb2lxe6KxWjgmapZ+1f+cxj1LJ4Kxqx2GZbLIJkeZQHw1KuEzDoyJziI5LZrf///////////j43ehwHNgCwpBGIF4NE1QgkGLXBhKYOCGJhBg4UuYeEVysKZyg8lEHCpcdJ4FALQgUHqwiwGrKYgAtTbI7aGxeZUVlF//OExEE1BA5MANsFkBWIFwhkKS4WBkyS+7zJdSdfQqHwQwV31jMRftVRbyEFG+e1KIHwkEByyCmS4UhuR0xRTPQCCGhoWqiaCY5DkWC2Ac9Ici3ROIWvUOgiYIwAxG4jTKYt3CpMiLK6OUCHiu/x+luamsl4QEUA9FQvrkSasMKG0eVdX1uhfMBwtvjGXg/GqCK7I//X///////////wZgTKhRulHyGcywlgmqLEmackYv9qaIbsOw6CwDqO++7S//OExCAsvBJcBMpLcNPd/GV4udWScTFas3SQye0sqHfXcoekKiQrBcZk8699Og2Job5TLWJQsG8rsNqPDYyPnEEhWHjThUiJCfkCTcCBthSJdEwmBBAaRA4RJiSbyNlj0jREazwXUdSSNsIqNXmdO0C1JY5EpXuJ9685h4aDON0E7yC9/lKRnqiI5hag/7Efv////////4zzkoKx43yirwjZ6PoiolTnIlRCCMKAQMX2mw30OxdujV2kN7NPT2kd//OExCApAuZgBNMNEMiDztSkjI2dp9q1unKJkRQNJyWUigCJaH5WHRZFa8Eg9WnlIyIXCQPZJdQkM4WKHi/U5LjjsomqTZfGlUf9ywAoen4o04WHEpBbAxg8pZABFACKs8CpJhv/w5TZ2Bc/LusDn/VoGq7V31q5hf//e5r/orqv8QbOWW70eKf////BWzBAGgVkKAgOpJC4QWBAFQptmlNiaw8S/S8VPFGczMhcqZ5UizyPtfaoxuMSaK0MvkUa//OExC8lkt5oBtGFbKFriPkubeUyl0YZlEbjdC8rpNwoaGFSB/eApi03Wsznbub01Me3ombGcAuwjVIvYcd+YjiySKw4/lKi/lLCnXBACqvT0ciUBjEFaCwUrnKg30GdcGcFbvfnBkMrP//8QOiCD5//K4cVBeoXAOcNx045teEEo8QqozSQoiP1L/ksXh+bn5dGJqG+SqjjkczlNA8HK7z16aluZyeHJXhL5RF49E5u5M6t341yx9n/33LROZwR//OExEssw/p0BsjXlQlBEAGQwxdAaPoy9wq8AHoIaAxgzmbAheVFmSmIQ6aJzr8jidNOkqlba3ER6TxEVxdJCXiAxwAYAczKI7gv8pq9O+uIr+X2z2FA7CaBGA/AHAwQI7zc0HymGhPv//l7kGZIIDM/oAjzCZpRuUnsvBtAYCShoJKDFcdPH5+UmU6dSX5s/yczV7JfM4FkCG/l2Hppt7Xy9aw2meq5jHMfMVKX9heSE+GcamK6upp0S+HqGPlB//OExEsrxB6hlmDfsrTNEz/+3byR9DjFT3Pa1+meakdWeXqZKidynalTIyZVpYXRwr9dh3Ofb+bbzPry/FdXQ5UudFrodqyyLGLahOw4CpGWbIEtAhqNHJxSKu+slz/s/cX3ew2ZDXs8S0SzUrW7TdsWAwEkuaGRkSLMtibcmHyKMwzKIPfGp7v4O5F45ZmZdfyqdpEF4XWxocev3x/6eKBAwyj1zhkQRBSboYIFqCQY/uHcIimkiJX+EsXKF5r6//OExE8gU4qVjsDFOGelR8+7Wq/6sUPLyRrX8xTlTq5nrM2jfDO3XQj8xe7///+j/q6Bkig8BRQXOO2pCnQGFUkud4AQtTSJS/T8Ub8/HV7zL0u/A7N26QNMw3X3b7ixt0YUu5lEWfiMtIciDnjgLCA5lBguX2cpzCHASCKQU4zVjxsEy7Jbnm1+q0Y2pFS/fT4iMWnOw4nYUVuEejKSjn7snz+t2RLNY5QRLdvOrFeJPq1M6O9X7///v/WpSXnd//OExIAjHAKYDsIFNbDsWgjoFUr7BzdAAuqAIgABdxhF7SKtYoSuDDc5H4hIv1OhxKBoOBATIWVRH+mAd4igRQaBoHi/Q87B7zNJY0UiBgRCxtAZRX1FQXFeh4R0D5UnZUgiMLN6oSIkcJQ1TahylU77tzvZnGElpY58JAwBiqjWPbeqt//RVPZVDsRmFULb/Op2IFdZwkmyK6vOp//dVv9+knV+q+v+R1O8RJNOUmCHfcXkwiTOlK3xAomgYT8i//OExKYlM+qg3npFMadk8uVth9eULooDi1O78qqLER1axDs6ziWQ81BJlmrpuNCEo4F6OBe7HHOcoOrF5kZx1vM3ftunZvQmdJ32blOQ6kZw7ucadB01Xa+xiIUkzUF0WSYcjHev/zIZ1RFsk6lf/q8pGQQFCi5ZGv1Vjnten+ci0Vzau/pb9f2WNMKCo0SYBwGCAMcBxYQBKgIEEHVsWgL8F4dS5ZhqxDZL4zmkTo0BJi+GCG4rnRoOiXF0FNCD//OExMQnVAqopsMLLAJxDkjJIiRtrk3x5GsaCuhqZ89WIE/+W6GmYEMHmFR93/x2aqmIxomLkCx5ucs9SJN8tRt9VKlD/TEWYjoCUEH7sghGK7u71tf/9nd0Jo7EO56X6bXUzMUaplX9FMie2d0TjVLQhHdkorqx/6/9kWNZTzFRFElbA+gQ9AAW2lJdV4WozdqSDD0R2lJlL3cxgSo1Vktk8HBQtjavhUZFhaqGsKYChJL9v0nULHsq3Oo/0boq//OExNknRAqtTnpLaSlsVv3f+ZyaUwCasqwhWWo4p21FK1glDw2DEwwdTNxVMyke+dUF3H07OEwlerGlF3JMFAwaD9mDlqiEDjx0YK9p2fJ+UXO05zuxRrgjFJqbBkKgwbgB6ppciUvKCwWMWgcLSfQ7+bsQqkxBTUUzLjEwMKqqqqqqqqoQIKv/1tRC1Dr2YRq7Kl8o8N46DJn9pYs1vqcS1GaQYuiAC6w8y5XXZJEYL5AMhbjoRD95K2s9HJ5///OExO8pIo6kBMMFaG2YaCa4AriQn//xDbtRrH4ynQqHXxE//8fO5c0iWd3nfwPo73OHkOLCDjhO7MYW+hbHazqQ1O5H7lUS3icUjFZUazcQJZAxQataysv/qZULB64UEpmxkcW3/wpp2guVszyhPmZxh1UAGUytgiGEwHyrGGG8cPvPRwCWSDLEpGFjRsog8H5MlEbptGofAkhgwdIVAAUEk+v+eApK9yAU1FzUAh1niGklbippq7A0xJI7GJBt//OExO0oDBKwrsPFFWBZi80cdRHGv//9uhS/kbrtzcZ/2zP5EMIFkOHM88cf+ht1JdC38rvQ6UM/uTtTbHx2lkF+5h2yV/86OzI//skSJ3RJLf0EkxSIx/+UV059KPJW5lLWjjEZXuqOAxD//N/2zHreVv/meX/7/7KRAipMQU1FMy4xMDCqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqSMkJKUbmtxs4gQF0xC2o45zMgs0XB4lwtFewqEIk8aRk5//OExP8u7BqcBsmFyDLprOVD28qdhYyBaa1v8YLNAgh5f/kKkCUkSsePJvhKb4mft5Ri6eg1NMLKg/x2kM0z8pF/7V3/Xc08+k8SUMiO//6+aRrMm1d05RKmbQ5xyG////K//+SbypIje7/bycMBEDgUYJpMQU1FMy4xMDCqqqqqqqqqqqqqqogADBm0wpiggFnTVVRxRmWVqCmhxJeHI1QqOPNMq6f22mcrtptxHlX0bxdt92HiAKfb1OyspzCM//OExNUiM2LaHsJQVugggIELuYRm7RvhzPOH6/waCwLk6OSatIjOQOKUv/SaX9qyi/wtVVOSKqSlNY4cWlGTMv/qn70Ix6FOpkZHIIs5F/odRji9qiLohjFKIqpmKpP9Sf/53Vv////oQRTTCLHQrh8wm1WAIFx5lTyKWv6/j7D1d/J93hd9k5NC+zD1DxqtshnNGqUEGFUlip1gpZGSKKDvE055S7CHVHwGEiEWpACirTJQp0vuLwSw1X89D0DS//OExOsnjB6xVsJLNMcFitLTs6a8zT9T+fIkio6kgijj9kzpyOXS2zHp6BX/YxEND2LolodpQRvq5NR85SqoryrPOH///tReP/7TnGnHhTrOY885OiBGem23LX//zuCheMldzMp5EYk6Nqnb///kf////+iy8GGiThToJVUD4gnJAS0H7pU/RCJOz8OObAMHKaMAk6qpqlIiAIIQyh5hcdKJMESni4JHVCr+Xt0Di27ggFGg5Q4KeRGeat0iwTf1//OExP8u1BagrMpFrNYVj+WMzFqXtI8LuwzJtfKbNI0YlJTXvxpTfmpDF+YNObzkyI0+AqK0BsUTURww8TUtmo45mZmKz/rN8VjQ4JC4dEgIweFRwdGBwVCIwJChkZhDiLuiHxo96uhTnKbIPf////mf///+xqaGq/VXKLi9dUxBTUUzLjEwMFVVVQCAWtBFpCrJCL0BoY8q007bsrDRm3Sg1rLXeaUUN5Dq8i4T0p0vMmfL2xocUm37kZDRcMVj//OExPYtJA6gBMpLoSwCUZPE1eVP+FpHmESP/zZ02mZty+XAcG6c5gN8tNnUMmbAoscqmZxZK9SOdSNciFGMi//+mHBgSHB9BMpzB4IkRQ5Q7NL7vIjuWptA0jEF2Lb//////RqEf//HK20nHDWDowPniA8IfpGsPCq7OY418xTHat0EqlM7B4RPKkKRFGDhC+poDnEG88MoSzI/GiBAGBkTGSmEPS/phmNbZyS3CaMRjKHJAluBjKBURetvnc+U//OExOgnBBKsFsMLSblL/yjsZQMx/e7sbSVaHTLuFRmoOA9ShfcKYvnPxmVL0nH/bq8+q8TkU3O2ce3aX8tetk40l8vmJv/f/mAxSlIgqubnBbmq8qluCMgsY4He7RDyYYJ2KjTRl3RlaKdhjrVRXodl3//nx777vU48MBxYfMGFmxCGYeBCqNcgla3FmTkFJPuHYFB4JCTzXSBGCxgsHRrMWuTDgoaLGcIGQEphl3jIo48+KpgVp1XFUhryrMMW//OExP8v4s6UostZxBBEFnl4oIEW7EZa1JqrMWkSq6m4XVeb99q31tkwd0GFozkwmeyubuVy+lvF9IOp7bM1LuTMYb/HUR3zlL8yafJZFj2Tjils/+i7//83RbmAoGZiO0eyU4dgIhLzIdKR0ElCrQW8xuVUWww3phoEsdl1QCBaVG/Oa6/////9Om6f/bN2NZfYguoqEAahW5ogHK1xSshNm5+bRWzjbISIw+kUHA5RhUbaEBg0VoJohSI/MugQ//OExPIxzAaQANLPycQElczAAdDzkKtwmKk+mVubKpaqlGvgBlPa1aV4+zxNbP6s/vNxIVQvEBhNLauNn5qCFq3bdBRyPCEIvA4TyWMuJI8bPzVwIrZ8V/5df/P9Cl+LVmlIpSDxgX8UFRyud48d63BBvQWBtCOgCSKJ6nXI///////1//XozyHdGD7DRVUNAA+JpvOFQGmVWEgkKvKYyu2hiKShFjBT8BWMTF1CE4uvQmsIc3ksM8JAakpKgY+d//OExN0qzAacpNILrQtsRjTBmVHSCAWe9/2U6tU8DZa1Fs9LanM/lGW6yc1BeERS1r86m41PXv+/2c23/ZgEh/QDLcOJ7DkTfN+vQk7KAa/MT6/Cn63xNPjCbDg+pEpKkhEOGwGyhpdz/8Q0CEc+GUIpWClEiAQyHNIRk/////+n/3Kb8syuJjA9VJUGjwcAKu126I9tBpMFEJRDlO079pOJm1pYSYqRgKHFstnpVFy5TqyqRDSUngAsw20uXOPl//OExOQsg+qdRMoLrbuZwAxaFe0eOfRR6v/YMv9wxsU7l3sc7EAzcTIi3fqLkh2jzylNeq7Fq2aO1kCrMQSrsvqPoV9kEBIGNUn//4wOCpDh8x2CZbiokPVnm20ckQECqqcxWKPJGYMnf1/+vSd9FO+cTFkQCI+MAcEEXW87rtg+dWPtbWZOUKFcgdMKCNIZe3ZQ5KgrK4RsomlAaegX3QkWSE4HIvqSgn9AbpysJecBPL2f6DkfnZzYG0F7og+s//OExOUmMsKlRMmLoLbNudkNEmi7V34BbowEVHMc5lTI0ETXXugyAbT/QYrasLGJPSi4NISaZEjYzqE5IKtnuP39NYiQOX/T//////z1DnDcTJITNCMo0KCUVWSIwyH0EVb//9SaMiEhfbCBGhmuwosykjbUQpkv63f//z2XAg5hhQ1VmrEKrSrpgsAhYKGZ6OuS+1KXwzriKIWZsQgcoCBGpCAAw3EMG4CjhQopaFAAQDDTczR/FqWTssLWK/bZ//OExP8wItqUpMZS9PtJpxoIfiXS2UyLUzSRXGOCIIv1P6yrQ1iupgwIAMIVQFsDOHPqVpa/MokbzXziCdJNmbJjOf5yb3TD6XlZO8VS3a+57a/b/qLuoQqFgPJiJNUaOEEzSQW5AELxA3Uo///khIUnWrX4TMdzp7oC/////gEWxVZ14IABSkxBTUWqQ8AIEyaaHIXHkFfiodOxGo3UW0JFy2OgOWy5DiMjRvC3owkB0PnorxfHYKMniSQ8rzh7//OExPEuGtKUAspNqnqKe2Nb3C/8bHwzJdH/+DAWBuQXNvVTjjHtDbGa23YeZ3cj+xo5XKlyjRRgsQDyHUrf9NCmoUxWHnQVEhYNDRNxQPXLPRNHGEcWpypZUQoq6X//////53//+g8ssWxgbCQm4dEiBVVMQQJAgKzJ3Z5NWWV15hgcslkueabQFoKdeNqLJYCTtPI1MG2XBEnnUBTRlgMfEbqlo8iDTSaVCSmIaSqoJa1llVHSsmx7um3Sz1ek//OExOYmTA6xVsPKv7f2YQmrS//Ksghlrr5rSadDbpzP2as7LdVshq4qIQ9RHVP7Gjx2y61XzX99vUV/+ccQIgnD3CUGgAw4mkFShCsWgpbKq5N674hm258EKRBziQGBZv/9V///1IsxeC/9qdaSo1FClBUAuPgqkyAsxYfoBGhy0zX5Baq6Tq/X0VA2JPloxpzKXtwaca4z/CElB1EBd4MIMgFNcyH0AgyEYaRE+wFQBTZyl5u1flc1GtyyRT1i//OExP0sNAaVTsoFrd36CVtQYYx7WvwfNHYKBsuBskgkEzg+qPZ8kEV0WqtCTVGV/dr8TzXLLNc+yZdtpMt4L/lU2x/AfFVmRBAeNjUkmopzoPFAwYJTLt2ZWP1WxmEjbNqn//V/p//6sUy///1K0Vwpm8kCmiESlfn8KMxIoBKae6D8Pi1tPBkSmCRq1UdkdBGQsZDqLVBGUSaEFAD/KMFvBCFK4YCF6gYI5hGVYQLgY+ni7j9w3KaSAOyR1LD5//OExP8ss/6IBsrFjTTGUt9B8WlCw0gkdh97aKKOCNwklkkNuG5HwFcjOEriMlzAKz6FTSNDrv7OlCaaKv/SH7+7TyS0cogdzEv5lVkQyYMbzhZVm4OWxJHJlZthONQhXTYaz75f/MhkMY7f//r//X/r//4MEC9UOUuCR6raTACJHi75UCTGkqczI2mqm+HXZWmwW4/D0KOrmUcT2aU05Wpeig7JV5I+mHxRpgLUVg0UUBKG6sDgsPl8ORWzSUk5//OExP8vK/p0BMJFr4NUbFF4tSV4rDNFzS3dXKaiZBPsDWK8029kMyaOyrKVy+XU9KdpnZbpoZGUZyI01eGIGOta1iy5lkpu1dRz2/k6yKlq4UbruFHHypmWWv1ldW8EokGViQbe3/////////+Uv6gDyCqVI4jQ0WhAlElLwiWwigh1MVmqoGRJ1CIMCpVPYl8RejpeZS9fLmP+AggDIOBUaU057XxepCltWWJuwW7qPTQU9Ur0CQFApMmalTOP//OExPQp9BJ0BsGFqKtlVzEU+rnAmRJkaZgdQjwkAtZrqcngjzyRZQ07n6AWobhRCWlSvtzPZuwzRUKVx7K4/CZKRGKw54lj2P0/z/c0/GYXBojN9VGSiEiJk1VWf7JWUUE7PEzsTp8f7jDb7JDK7zzv/KZhqqsXpwb309JvJBGjNGBxUSrMuRupGz0zJrLd4rFYq3Jq6Jz1yNI1GBfTZ0MVWKUqayNrrce0UPsyeWVqorcelfSNT8s6gprbOAKA//OExP8vuuZcAMPTbVtkBMCPaxYhBSgUdaYzlTKMzyttugS9aMwIZHA8mqYulhXoESa0yVXURuoVGC91G7yGu7QmHgsD8PpLH05PCUdANSqR6JRPMqDwL/NXEDJMWSsVS//xV0ULMSX/+X/8zb7QJozyYw2mWMPY1VGZQFUOTbkpqq2L3HzcL6jQTC4OdEoW/hf5m0ld2wdouKNiyRpEOM0HKTUnxYr01dWpJHK1ib0NOZCjdTSHN6GqFhZm1DSC//OExPMuevZQAMsTiKAOJQocBOjvKxPgxJxJKSDTCsOxVSL3Fy5l06RunUa2vrcKokk1YfMpVLUIkqSqB0VKUtC6OvWJQHkJWYqSUfg1MQBTcST1kcTUlRpnWTF2tazNazO809ata1nGoySqWpiclPVvLlp6080ZKluJicuOnjkST2u8dH2qgtVMQU1FMy4xMDBVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//OExOwtCuYoAMPYfVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FMy4xMDBVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//OExEwAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV',
  elephant: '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Ki38WFf6+sUVTEFNRTMuMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//tSxOmAC8CvHGywcQEkiiSphhh4VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/+1LE7wANUHUOTCTJiL8AXXQQjARVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVQ=='
};
