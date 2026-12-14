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
//    GameAudio.bug(isBig)        bonus round: creature / food eaten
//    GameAudio.die()             lost a life
//    GameAudio.jingle()          stage cleared / bonus won / game won
//    GameAudio.timeUp()          bonus round ran out of time
//    GameAudio.music(track, intense, speed)
//                                0-4 = stage number, 'bonus', or null = stop.
//                                intense = true is fear mode. It uses FEAR_DROP /
//                                FEAR_BOOST below, which are set so fear mode
//                                sounds exactly like normal mode
//                                speed = tempo multiplier (1 = normal; resets
//                                to normal each new round)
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

  // bonus round: a tiny pickup sound, with a chime for the big corner items
  function bug(big) {
    if (!ctx) return;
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
  function jingle() {
    if (!ctx) return;
    [523, 659, 784, 1047, 1319].forEach(function (f, i) {
      tone({ type: 'square', f: f, dur: i === 4 ? 0.45 : 0.1, vol: 0.14, delay: i * 0.1, hold: true, lp: 4000 });
    });
  }

  // bonus round out of time: three gentle falling notes
  function timeUp() {
    if (!ctx) return;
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

    // PANGOLIN BONUS: gamelan bells in the pelog scale, a gong, and kendang.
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

    // HAWKSBILL BONUS: bright arcade pulse with island steelpan and marimba,
    // conga and shaker. A sunny major-pentatonic loop keeps it distinct.
    bonusTurtle: {
      bpm: 132, spb: 4, scale: [0, 2, 4, 7, 9],
      layers: [
        { inst: 'pulse', root: 76, vol: 0.15, len: 1.2,
          notes: '0 . 2 4 2 . 1 . 0 . 2 . 4 5 4 .   2 . 1 . 2 . 4 . 3 . 2 . 1 . 0 .' },
        { inst: 'steelpan', root: 67, vol: 0.19, len: 1,
          notes: '. 3 . 4 . 2 4 . . 5 . 4 . 2 . 1' },
        { inst: 'marimba', root: 64, vol: 0.18, len: 1,
          notes: '0 . 3 . 4 . 3 . 1 . 3 . 4 . 3 .' },
        { inst: 'kalimba', root: 60, vol: 0.12, len: 1,
          notes: '. 4 . 2 . 4 . 2 . 5 . 3 . 4 . 2' },
        { inst: 'tri', root: 36, vol: 0.27, len: 3,
          notes: '0 . . . . . 0 . . . . . 3 . . .' },
        { drum: 'conga',  vol: 0.34, pat: 'X...x..x.X...x..' },
        { drum: 'shaker', vol: 0.2,  pat: 'x.x.xxx.x.x.xxx.' },
        { drum: 'bloop',  vol: 0.22, pat: 'X.......x...x...' }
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
    steelpan: function (f, t, d, v, b) {
      tone({ type: 'sine', f: f, dur: 0.48, vol: v, bus: b, delay: t });
      tone({ type: 'sine', f: f * 2.03, dur: 0.24, vol: v * 0.34, bus: b, delay: t });
      tone({ type: 'sine', f: f * 4.1, dur: 0.12, vol: v * 0.12, bus: b, delay: t });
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
    reed:    function (f, t, d, v, b) { tone({ wave: pulse25, f: f, dur: d, vol: v, attack: 0.01, hold: true, lp: 2200, bus: b, delay: t }); }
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

  // track = 0..4 (stage number), a named bonus track, or null (silence).
  // intense = true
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

const SCARED_TIME = 420;            // 7 seconds at each Lion level
const SCARED_LOSS_PER_STAGE = 30;   // 0.5 seconds shorter per animal level
const MIN_SCARED_TIME = 180;        // ...but never goes below this
const POACHER_RELEASE_GAP = 6;       // six frames = 0.1 seconds between released poachers

// frames before each poacher leaves the house (one number per poacher)
const POACHER_DELAYS = [0, 150, 300, 450];
const DELAY_SHRINK_PER_STAGE = 0.1; // delays get 10% shorter each stage (never below 40%)

const PELLET_POINTS = 10;
const POWER_PELLET_POINTS = 50;
const EAT_POACHER_POINTS = 200;

// Screen timings (in frames)
const STAGE_CARD_FRAMES = 600;      // stage title card auto-starts after this (SPACE/tap skips it)
const GET_READY_FRAMES = 90;        // "READY!" pause before each stage / after losing a life
const STAGE_CLEAR_FRAMES = 120;     // "STAGE CLEARED!" pause
const MAP_CYCLE_SPEED_INCREASE = 0.25;
const SAVED_DANCE_FRAMES = 540;      // one-time saved-animals dance scene

// ---- Bonus rounds: rescue bugs from the maze ----
// No poachers and NO lives can be lost. Eat every bug before the clock
// runs out and you win an extra life. Run out of time and you just
// carry on with what you had.
// Bonus rounds happen AFTER these stages (0 = after stage 1, 1 = after stage 2, ...).
// Use [] for no bonus rounds.
const BONUS_AFTER_STAGES = [1, 3];
const BONUS_SECONDS = 40;           // first Pac-Man map's reference bonus timer
const SECOND_BONUS_EXTRA_SECONDS = 5; // extra time for the Hawksbill bonus
const BONUS_PLAYER_SPEED = 0.16;    // bonus animal speed in tiles per frame
const BONUS_BUG_POINTS = 20;        // points per small bonus food item
const BONUS_BIG_BUG_POINTS = 100;   // points per big glowing bug (the 4 corner ones)
const BONUS_CLEAR_POINTS = 1000;    // bonus points for eating every bug
const BONUS_INTRO_FRAMES = 600;     // 10-second bonus intro card (tap to skip)
const BONUS_END_FRAMES = 180;       // results pause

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
  },
];

// The first bonus features a Sunda pangolin; the second features a hawksbill.
const PANGOLIN = {
  name: 'Sunda Pangolin', status: 'Critically Endangered', badge: '#d03a2a',
  blurb: 'Across Southeast Asia, Sunda pangolins use long, sticky tongues to eat ants and termites. Hunting for meat and scales, along with habitat loss, threatens this species.',
  wall: ['#5e4630', '#8b6b4a'],
  track: 'bonus',
  face: pangolinFace
};
const HAWKSBILL = {
  name: 'Hawksbill Turtle', status: 'Critically Endangered', badge: '#d03a2a',
  blurb: 'Hawksbills live around tropical coral reefs. Shell trade, fishing bycatch, and the loss of reef and nesting habitat threaten them.',
  wall: ['#28566e', '#3b8490'],
  track: 'bonusTurtle',
  face: hawksbillTurtleFace
};



//  3. MAZE  
//  Every row must be exactly 28 characters, and there must be 31 rows.
//    #  wall            .  pellet            o  power pellet
//    -  poacher door    (space) empty path
//  Row 14 (the middle row) is the tunnel: leave its ends open so the
//  animal can run off one side and come out the other.
//  (The bonus round uses this same maze: "." = small food, and
//  "o" = a big glowing food item.)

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

// Ms. Pac-Man maze layouts transcribed from the six-board reference.
function prepareMsPacMaze(rows) {
  const grid = rows.map(row => row.split(''));
  // Reuse the original Pac-Man poacher house dimensions on every maze.
  for (let x = 10; x <= 17; x++) { grid[11][x] = ' '; grid[12][x] = '#'; grid[16][x] = '#'; }
  grid[12][13] = '-';
  grid[12][14] = '-';
  for (let y = 13; y <= 15; y++) {
    grid[y][10] = '#'; grid[y][17] = '#';
    for (let x = 11; x <= 16; x++) { grid[y][x] = ' '; }
  }
  [[1, 1], [1, 26], [29, 1], [29, 26]].forEach(([y, x]) => { grid[y][x] = 'o'; });
  return grid.map(row => row.join(''));
}

const MS_PACMAN_MAZES = [
  [ // Ms. Pac-Man (1)
    '############################',
    '#......##..........##......#',
    '#.####.##.########.##.####.#',
    '#.####.##.########.##.####.#',
    '#..........................#',
    '###.##.#####.##.#####.##.###',
    '###.##.#####.##.#####.##.###',
    '###.##.#####.##.#####.##.###',
    '....##.......##.......##....',
    '###.#####.########.#####.###',
    '###.#####.########.#####.###',
    '###......................###',
    '###.#####.########.#####.###',
    '###.#####.########.#####.###',
    '###.##....########....##.###',
    '###.##.##.########.##.##.###',
    '###.##.##.########.##.##.###',
    '.......##..........##.......',
    '###.########.##.########.###',
    '###.########.##.########.###',
    '###..........##..........###',
    '###.#####.########.#####.###',
    '###.#####.########.#####.###',
    '#..........................#',
    '#.####.#####.##.#####.####.#',
    '#.####.#####.##.#####.####.#',
    '#.####.##....##....##.####.#',
    '#.####.##.########.##.####.#',
    '#.####.##.########.##.####.#',
    '#..........................#',
    '############################'
  ],
  [ // Ms. Pac-Man (2)
    '############################',
    '.......##..........##.......',
    '######.##.########.##.######',
    '######.##.########.##.######',
    '#............##............#',
    '#.#######.##.##.##.#######.#',
    '#.#######.##.##.##.#######.#',
    '#.##......##.##.##......##.#',
    '#.##.####.##....##.####.##.#',
    '#.##.####.########.####.##.#',
    '#......##.########.##......#',
    '######.##..........##.######',
    '######.##.########.##.######',
    '#......##.########.##......#',
    '#.####.##.########.##.####.#',
    '#.####....########....####.#',
    '#...##.##.########.##.##...#',
    '###.##.##..........##.##.###',
    '###.##.####.####.####.##.###',
    '###.##.####.####.####.##.###',
    '###.........####.........###',
    '###.#######.####.#######.###',
    '###.#######.####.#######.###',
    '.......##..........##.......',
    '###.##.##.########.##.##.###',
    '###.##.##.########.##.##.###',
    '#...##.......##.......##...#',
    '#.####.#####.##.#####.####.#',
    '#.####.#####.##.#####.####.#',
    '#..........................#',
    '############################'
  ],
  [ // Ms. Pac-Man (3)
    '############################',
    '#.........##....##.........#',
    '#.#######.##.##.##.#######.#',
    '#.#######.##.##.##.#######.#',
    '#.##.........##.........##.#',
    '#.##.##.####.##.####.##.##.#',
    '#....##.####.##.####.##....#',
    '####.##.####.##.####.##.####',
    '####.##..............##.####',
    '.....####.########.####.....',
    '#.##.####.########.####.##.#',
    '#.##....................##.#',
    '#.####.##.########.##.####.#',
    '#.####.##.########.##.####.#',
    '#......##.########.##......#',
    '#.##.####.########.####.##.#',
    '#.##.####.########.####.##.#',
    '#.##....................##.#',
    '#.####.#####.##.#####.####.#',
    '#.####.#####.##.#####.####.#',
    '#......##....##....##......#',
    '###.##.##.########.##.##.###',
    '###.##.##.########.##.##.###',
    '#...##................##...#',
    '#.####.#####.##.#####.####.#',
    '#.####.#####.##.#####.####.#',
    '#......##....##....##......#',
    '#.####.##.########.##.####.#',
    '#.####.##.########.##.####.#',
    '#......##..........##......#',
    '############################'
  ],
  [ // Ms. Pac-Man (4)
    '############################',
    '#..........................#',
    '#.##.####.########.####.##.#',
    '#.##.####.########.####.##.#',
    '#.##.####.##....##.####.##.#',
    '#.##......##.##.##......##.#',
    '#.####.##.##.##.##.##.####.#',
    '#.####.##.##.##.##.##.####.#',
    '#......##....##....##......#',
    '###.########.##.########.###',
    '###.########.##.########.###',
    '###....##..........##....###',
    '###.##.##.########.##.##.###',
    '....##.##.########.##.##....',
    '######....########....######',
    '######.##.########.##.######',
    '....##.##.########.##.##....',
    '###.##.##..........##.##.###',
    '###....#####.##.#####....###',
    '###.##.#####.##.#####.##.###',
    '###.##.......##.......##.###',
    '###.#####.##.##.##.#####.###',
    '###.#####.##.##.##.#####.###',
    '#.........##....##.........#',
    '#.####.##.########.##.####.#',
    '#.####.##.########.##.####.#',
    '#.##...##..........##...##.#',
    '#.##.#######.##.#######.##.#',
    '#.##.#######.##.#######.##.#',
    '#............##............#',
    '############################'
  ]
].map(prepareMsPacMaze);

// The original 19x21 prototype board, restored for round three.
const PROTOTYPE_MAZE = [
  '###################',
  '#........#........#',
  '#o##.###.#.###.##o#',
  '#.................#',
  '#.##.#.#####.#.##.#',
  '#....#...#...#....#',
  '####.###.#.###.####',
  '####.#.......#.####',
  '####.####--###.####',
  '#.....#      #....#',
  '####.##      #.####',
  '#.....#      #....#',
  '#.##.###.#.###.##.#',
  '#o.#...........#.o#',
  '##.#.#.#####.#.#.##',
  '#....#...#...#....#',
  '#.######.#.######.#',
  '#.................#',
  '#.##.###.#.###.##.#',
  '#.................#',
  '###################'
];

// Positions are (column, row) in each round's maze.
let COLS = 28, ROWS = 31, TILE = 20, T = 20;
const HUD = 36;
let TUNNEL_ROWS = [14];
let ANIMAL_START = [13, 23];
let HOUSE_SPOT = [13, 14];
let POACHER_STARTS = [HOUSE_SPOT, [12, 14], [14, 14], [15, 14]];
let EXIT_SPOT = [13, 11];
const ROUND_MAZES = [
  { maze: MAZE, tile: 20, tunnelRows: [14], animal: [13, 23], poachers: [[13, 14], [12, 14], [14, 14], [15, 14]], exit: [13, 11] },
  { maze: MS_PACMAN_MAZES[0], tile: 20, tunnelRows: [8, 17], animal: [13, 23], poachers: [[13, 14], [12, 14], [14, 14], [15, 14]], exit: [13, 11] },
  { maze: PROTOTYPE_MAZE, tile: 24, tunnelRows: [], animal: [9, 17], poachers: [[9, 9], [8, 9], [10, 9], [7, 9]], exit: [9, 7] },
  { maze: MS_PACMAN_MAZES[1], tile: 20, tunnelRows: [1, 23], animal: [13, 23], poachers: [[13, 14], [12, 14], [14, 14], [15, 14]], exit: [13, 11] },
  { maze: MS_PACMAN_MAZES[2], tile: 20, tunnelRows: [9], animal: [13, 23], poachers: [[13, 14], [12, 14], [14, 14], [15, 14]], exit: [13, 11] },
  { maze: MS_PACMAN_MAZES[3], tile: 20, tunnelRows: [13, 16], animal: [13, 23], poachers: [[13, 14], [12, 14], [14, 14], [15, 14]], exit: [13, 11] }
];
let activeMazeLayout = ROUND_MAZES[0];



//  4. GAME STATE 

const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
let stage = 0;                          // number of animal levels cleared
let savedAnimalsDancePlayed = false;
let maze, pel, animal, poachers, score, lives, left, state, stateT, fright, want, touchX, touchY;
let bugs, bonusTime, bonusTotal, bonusEaten, bonusWon, bonusGotLife;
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
//   'stageSelect' secret stage-select screen (enter the code in the pause menu)
//   'enterName'  top-5 score: type your name     'leaderboard'  the all-time top 5

function inBonus() {
  return state === 'bonusIntro' || state === 'bonusPlay' || state === 'bonusEnd';
}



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
  if (onlineLeaderboardConfigured()) { refreshOnlineLeaderboard().catch(() => {}); }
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
  if (!gamePointer.title && !gamePointer.moved && Math.max(Math.abs(dx), Math.abs(dy)) >= 10) {
    if (paused) {
      secretSwipe(dx, dy);               // swipes in the pause menu feed the secret code
    } else {
      setWant(Math.abs(dx) > Math.abs(dy) ? [dx > 0 ? 1 : -1, 0] : [0, dy > 0 ? 1 : -1]);
    }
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
  if (gameCanvas) { configureMazeForRound(); }
  state = 'title';
  resumeCountdown = 0;
}

function newGame() {
  resumeCountdown = 0;
  score = 0;
  lives = START_LIVES;
  stage = 0;
  savedAnimalsDancePlayed = false;
  usedStageSelect = false;
  runQualifies = false;
  leaderboardCheckingRun = false;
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
  if (stage === SPECIES.length * ROUND_MAZES.length && !savedAnimalsDancePlayed) {
    savedAnimalsDancePlayed = true;
    state = 'savedDance';
    stateT = SAVED_DANCE_FRAMES;
    GameAudio.jingle();
    return;
  }
  startStage();
}

// called when a stage is cleared: bonus round or straight to the next stage
// bonus rounds repeat every lap through the animals
function bonusDue() { return BONUS_AFTER_STAGES.includes(stage % SPECIES.length); }
function bonusAnimal() {
  // The second bonus slot in each lap (after stage 4) features the hawksbill.
  return stage % SPECIES.length === 3 ? HAWKSBILL : PANGOLIN;
}

function afterClear() {
  if (bonusDue()) {
    startBonus();
  } else {
    nextStage();
  }
}

function cur() { return SPECIES[stage % SPECIES.length]; }        // current stage's animal
function nxt() { return SPECIES[(stage + 1) % SPECIES.length]; }  // next stage's animal

function configureMazeForRound() {
  const roundIndex = floor(stage / SPECIES.length) % ROUND_MAZES.length;
  activeMazeLayout = ROUND_MAZES[roundIndex];
  COLS = activeMazeLayout.maze[0].length;
  ROWS = activeMazeLayout.maze.length;
  TILE = activeMazeLayout.tile;
  T = TILE;
  TUNNEL_ROWS = activeMazeLayout.tunnelRows.slice();
  ANIMAL_START = activeMazeLayout.animal.slice();
  POACHER_STARTS = activeMazeLayout.poachers.map(p => p.slice());
  HOUSE_SPOT = POACHER_STARTS[0];
  EXIT_SPOT = activeMazeLayout.exit.slice();

  if (gameCanvas) {
    const canvasWidth = COLS * T;
    const canvasHeight = ROWS * T + HUD;
    if (width !== canvasWidth || height !== canvasHeight) {
      resizeCanvas(canvasWidth, canvasHeight);
    }
    fitCanvasToWindow();
  }
}

function buildMaze() {
  configureMazeForRound();
  maze = activeMazeLayout.maze.map(r => r.split(''));
  pel = maze.map(r => r.map(ch => (ch === '.' || ch === 'o') ? ch : ''));
  // remove any pellets the animal could never reach
  const seen = maze.map(r => r.map(() => false));
  const st = [[ANIMAL_START[0], ANIMAL_START[1]]];
  seen[ANIMAL_START[1]][ANIMAL_START[0]] = true;
  while (st.length) {
    const [c, r] = st.pop();
    for (const [dx, dy] of DIRS) {
      let x = c + dx;
      const y = r + dy;
      if (y < 0 || y >= ROWS) { continue; }
      if (x < 0 || x >= COLS) {
        if (!TUNNEL_ROWS.includes(r)) { continue; }
        x = x < 0 ? COLS - 1 : 0;
      }
      if (seen[y][x] || maze[y][x] === '#' || maze[y][x] === '-') {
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
  if (c < 0 || c >= COLS) return TUNNEL_ROWS.includes(r);   // tunnel mouths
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
  if (state === 'stageSelect') { return; }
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

function mapCycleSpeedMultiplier() {
  const completedMapSets = floor(stage / (SPECIES.length * ROUND_MAZES.length));
  return 1 + completedMapSets * MAP_CYCLE_SPEED_INCREASE;
}

function classicSpeedProfile() {
  // Restart the progression each five-animal lap, increasing each stage.
  const level = stage % SPECIES.length + 1;
  const progress = (level - 1) / (SPECIES.length - 1);
  return {
    player: 0.80 + 0.20 * progress,
    playerFright: 0.90 + 0.10 * progress,
    ghost: 0.75 + 0.20 * progress,
    ghostFright: 0.50 + 0.10 * progress,
    tunnel: 0.40 + 0.10 * progress
  };
}

function update() {
  const speeds = classicSpeedProfile();
  const cycleMultiplier = mapCycleSpeedMultiplier();
  const playerPercent = fright > 0 ? speeds.playerFright : speeds.player;
  advance(animal, MAX_TILE_SPEED * playerPercent * cycleMultiplier, animalChoose);

  // eat pellets
  const cell = animal.t < 0.5 ? [animal.c, animal.r] : [animal.nc, animal.nr];
  const ec = cell[0], er = cell[1];
  if (er >= 0 && er < ROWS && pel[er][ec]) {
    if (pel[er][ec] === 'o') {
      score += POWER_PELLET_POINTS;
      // Fear duration restarts at 7 seconds for each Lion, then drops by
      // 0.5 seconds for each following animal through the Elephant.
      const animalLevelInStage = stage % SPECIES.length;
      fright = max(MIN_SCARED_TIME, SCARED_TIME - SCARED_LOSS_PER_STAGE * animalLevelInStage);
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
      const inSideTunnel = TUNNEL_ROWS.includes(p.r) && (p.c <= 9 || p.c >= 18);
      const tunnelPercent = inSideTunnel ? min(ghostPercent, speeds.tunnel) : ghostPercent;
      advance(p, MAX_TILE_SPEED * tunnelPercent * cycleMultiplier, pChoose);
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
  if (state === 'bonusIntro' || state === 'bonusPlay') { return bonusAnimal().track; }
  return null;
}

// Music tempo resets with the player and poacher speeds at each new round.
function musicSpeed() {
  return 1;
}

function draw() {
  background(BG_COLOR);
  GameAudio.music(musicFor(), state === 'play' && fright > 0, musicSpeed());   // fear mode plays the same music (see FEAR_DROP in the audio section)

  // full-screen states
  if (state === 'title') { drawTitle(); return; }
  if (state === 'stageSelect') { drawStageSelect(); return; }
  if (state === 'enterName') { drawNameEntry(); return; }
  if (state === 'leaderboard') { drawLeaderboard(); return; }
  if (state === 'card') {
    stateT--;
    if (stateT <= 0) { resetActors(); }
    drawCard();
    return;
  }
  if (state === 'savedDance') {
    const resumeCountThisFrame = !paused && resumeCountdown > 0;
    if (!paused && !resumeCountThisFrame) {
      stateT--;
      if (stateT <= 0) { startStage(); }
    }
    drawSavedAnimalsDance();
    if (resumeCountThisFrame) {
      drawResumeCountdown(Math.ceil(resumeCountdown / 60));
      resumeCountdown--;
    }
    if (paused) { drawPauseMenu(); }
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
      if (lives > 0) { resetActors(); } else { endRun(); }
    }
  } else if (state === 'bonusPlay') {
    updateBonus();
  } else if (state === 'bonusEnd') {
    stateT--;
    if (stateT <= 0) { nextStage(); }
  }

  drawMaze();
  drawHUD();

  // the animal (hidden while "dead"). Bonus rounds use their featured animal.
  if (state !== 'dead') {
    const ap = pos(animal);
    const moving = animal.nc !== animal.c || animal.nr !== animal.r;
    const going = moving && (state === 'play' || state === 'bonusPlay');
    drawAnimal(ap[0], ap[1], 1, going ? abs(sin(frameCount * 0.3)) : 0.3, inBonus() ? 'bonus' : undefined, going);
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
    banner('LEVEL CLEARED!', bonusNext ? 'BONUS STAGE next!' : 'Next: ' + nxt().name + ' (' + nxt().status + ')');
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
  text('Swipe or arrows to move   |   P = pause   |   L = leaderboard', width / 2, 535);
  textSize(12);
  text('Bonus stages: beat the clock for an extra life!', width / 2, 557);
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
  const stageNumber = floor(stage / SPECIES.length) + 1;
  text('LEVEL ' + (stage + 1) + '   (STAGE ' + stageNumber + ')', width / 2, 55);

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

// ---- Bonus-round intro card ----
function drawBonusCard() {
  const sp = bonusAnimal();
  noStroke();
  textAlign(CENTER, CENTER);
  fill(TITLE_COLOR);
  textSize(22);
  text('BONUS STAGE', width / 2, 55);

  fill(sp.wall[0]);
  circle(width / 2, 230, 310);
  fill(sp.wall[1]);
  circle(width / 2, 230, 260);
  drawAnimal(width / 2, 230, 9, 0.5 + 0.5 * sin(frameCount * 0.1), 'bonus', true);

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
    text('PRESS SPACE OR TAP TO BEGIN BONUS STAGE', width / 2, height - 28);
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
  fill(TITLE_COLOR);
  textSize(16);
  text('SCORE ' + score, width / 2, height / 2 + 62);
  if (frameCount % 60 < 40) {
    fill(runQualifies ? TITLE_COLOR : TEXT_COLOR);
    textSize(15);
    const prompt = leaderboardCheckingRun ? 'CHECKING SHARED LEADERBOARD…' :
      (runQualifies ? 'NEW HIGH SCORE! Press SPACE or tap' : 'Press SPACE or tap to continue');
    text(prompt, width / 2, height / 2 + 90);
  }
  const lbBtn = gameOverLeaderboardRect();
  fill('#3a2f1c');
  rect(lbBtn[0], lbBtn[1], lbBtn[2], lbBtn[3], 8);
  fill(TITLE_COLOR);
  textSize(15);
  text('LEADERBOARD  (L)', lbBtn[0] + lbBtn[2] / 2, lbBtn[1] + lbBtn[3] / 2);
}

function drawSavedAnimalsDance() {
  background(BG_COLOR);
  noStroke();
  textAlign(CENTER, CENTER);
  fill(TITLE_COLOR);
  textSize(28);
  text('YOU SAVED THEM ALL!', width / 2, 78);
  fill(TEXT_COLOR);
  textSize(15);
  text((SPECIES.length * ROUND_MAZES.length) + ' LEVELS CLEARED  •  THE ANIMALS CELEBRATE', width / 2, 112);

  for (let i = 0; i < SPECIES.length; i++) {
    const phase = frameCount * 0.18 + i * TWO_PI / SPECIES.length;
    const x = width * (i + 1) / (SPECIES.length + 1);
    const y = height / 2 + sin(phase * 2) * 16;
    push();
    translate(x, y);
    rotate(sin(phase) * 0.22);
    drawAnimal(0, 0, 2.7, 0.5 + 0.5 * sin(phase * 2), i);
    pop();
    fill(TEXT_COLOR);
    textSize(10);
    text(SPECIES[i].name, x, y + 46);
  }

  if (frameCount % 60 < 40) {
    fill(TITLE_COLOR);
    textSize(16);
    text('PRESS SPACE OR TAP TO CONTINUE', width / 2, height - 34);
  }
}

function drawMaze() {
  const g = T / 6;
  const walls = inBonus() ? bonusAnimal().wall : (activeMazeLayout.walls || cur().wall);
  // In fear mode, swap the outer border and inner alley wall colors.
  const fearMode = state === 'play' && fright > 0;
  const wallA = fearMode ? walls[1] : walls[0];
  const wallB = fearMode ? walls[0] : walls[1];
  const doorC = '#c9a45a';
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
    fill('#8a7655');
    rect(PAUSE_BTN[0] + 8, PAUSE_BTN[1] + 7, 4, 12, 1);
    rect(PAUSE_BTN[0] + 15, PAUSE_BTN[1] + 7, 4, 12, 1);
    fill(128, 60);
    rect(LEADERBOARD_BTN[0], LEADERBOARD_BTN[1], LEADERBOARD_BTN[2], LEADERBOARD_BTN[3], 6);
    textAlign(CENTER, CENTER);
    const medalX = LEADERBOARD_BTN[0] + LEADERBOARD_BTN[2] / 2;
    const medalY = LEADERBOARD_BTN[1] + LEADERBOARD_BTN[3] / 2 + 2;
    noFill();
    stroke('#8a7655');
    strokeWeight(2);
    strokeCap(ROUND);
    strokeJoin(ROUND);
    // Two short ribbons meet behind a double-ring medal, matching the reference.
    beginShape();
    vertex(medalX - 2, medalY - 4);
    vertex(medalX - 8, medalY - 10);
    vertex(medalX - 3, medalY - 10);
    vertex(medalX + 1, medalY - 4);
    endShape();
    beginShape();
    vertex(medalX + 2, medalY - 4);
    vertex(medalX + 8, medalY - 10);
    vertex(medalX + 3, medalY - 10);
    vertex(medalX - 1, medalY - 4);
    endShape();
    circle(medalX, medalY + 1, 13);
    circle(medalX, medalY + 1, 8);
    noStroke();
  }
  textAlign(CENTER, CENTER);
  textSize(13);
  if (inBonus()) {
    const secs = max(0, ceil(bonusTime / 60));
    fill(secs <= 10 && frameCount % 30 < 15 ? '#ff6a4a' : TEXT_COLOR);   // blinks when low
    text('BONUS  TIME ' + secs + '  LEFT ' + left, width / 2, HUD / 2);
  } else {
    text('LEVEL ' + (stage + 1) + ': ' + cur().name, width / 2, HUD / 2);
  }
  for (let i = 0; i < lives; i++) {          // lives shown as little faces
    drawAnimal(width - 20 - i * 26, HUD / 2, 0.8, 0.3, inBonus() ? 'bonus' : undefined);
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

const PAUSE_BTN = [120, 5, 26, 26];      // the pause button in the score bar: x, y, width, height
const LEADERBOARD_BTN = [152, 5, 26, 26]; // leaderboard shortcut beside pause, also usable by touch

// the pause menu can be opened in these screens (not on the title, stage cards or game over)
function canPause() {
  return ['getready', 'play', 'dead', 'clear', 'bonusIntro', 'bonusPlay', 'bonusEnd', 'savedDance'].includes(state);
}

function setPaused(p) {
  secretKeys = [];                       // start the secret code over every time the menu opens / closes
  const wasPaused = paused;
  paused = p;
  pauseSel = 0;
  if (p) { resumeCountdown = 0; }
  else if (wasPaused) { resumeCountdown = 180; }  // 3 seconds at 60 fps
  GameAudio.setPaused(p);                // freezes the music too
}

// the menu items (EDIT ME: change the words, or add items + a matching case in pauseChoose)
function pauseItems() {
  return ['Resume', 'Restart game', 'Leaderboard', GameAudio.isMuted() ? 'Sound: OFF' : 'Sound: ON', 'Quit to title'];
}

function pauseChoose(i) {
  if (i === 0) {
    setPaused(false);
  } else if (i === 1) {
    setPaused(false);
    newGame();
  } else if (i === 2) {
    viewLeaderboard();
  } else if (i === 3) {
    GameAudio.toggleMute();
  } else if (i === 4) {
    setPaused(false);
    toTitle();
  }
}

// where each menu button sits: x, y, width, height
function pauseItemRect(i) {
  return [width / 2 - 130, height / 2 - 90 + i * 50, 260, 42];
}

// a click / tap. Returns true if it was used by the pause button or the menu.
function handlePauseTap(x, y) {
  if (state === 'over' && gameOverLeaderboardHit(x, y)) {
    viewLeaderboard();
    return true;
  }
  if (state === 'enterName') {
    nameEntryTap(x, y);
    return true;
  }
  if (state === 'stageSelect') {
    stageSelectTap(x, y);
    return true;
  }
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
  if (canPause() && x >= LEADERBOARD_BTN[0] && x <= LEADERBOARD_BTN[0] + LEADERBOARD_BTN[2] &&
      y >= LEADERBOARD_BTN[1] && y <= LEADERBOARD_BTN[1] + LEADERBOARD_BTN[3]) {
    setPaused(true);
    viewLeaderboard();
    return true;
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
  text('UP / DOWN + ENTER, or click   |   P or ESC to resume', width / 2, height / 2 + 176);
}


//  ALL-TIME LEADERBOARD
//  The top 5 scores are saved in the browser (localStorage), so they're still
//  there after you close the game. If your score makes the top 5 when the game
//  ends, you type your name. Ranking is by SCORE; each entry also shows the
//  round + stage + animal the player reached.
//  Runs that used the secret stage select don't count.
//  (EDIT ME: LEADERBOARD_SIZE = how many places, MAX_NAME_LENGTH = name length.)

const LEADERBOARD_KEY = 'endangeredAnimalsVsPoachers.leaderboard.v1';
const LEADERBOARD_SIZE = 5;
const MAX_NAME_LENGTH = 8;
const KEYPAD_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

// Optional shared leaderboard. Create the table with leaderboard-setup.sql,
// then add your Supabase Project URL and publishable key here. Keep this key
// limited by the table's Row Level Security policies; never use a secret key.
const ONLINE_LEADERBOARD = {
  projectUrl: 'https://zsnicfkvlnukgsaolayy.supabase.co',
  publishableKey: 'sb_publishable_pt-JPc3--VtGMqoLCtdDAA_gkiwMoef',
  table: 'game_scores'
};

let leaderboard = loadLeaderboard();     // [{ name, score, stage }, ...] best first
let usedStageSelect = false;             // true if this run skipped ahead with the secret code
let runQualifies = false;                // did the finished run make the top 5?
let leaderboardCheckingRun = false;
let leaderboardSubmitting = false;
let leaderboardRefreshInFlight = null;
let leaderboardStatus = 'LOCAL SCORES ON THIS DEVICE';
let nameSubmitError = '';
let nameBuffer = '';                     // the name being typed
let leaderboardNew = -1;                 // which row is the player's new entry (highlighted)

function loadLeaderboard() {
  try {
    const raw = window.localStorage.getItem(LEADERBOARD_KEY);
    const list = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(list)) { return []; }
    return list
      .filter(e => e && typeof e.score === 'number' && typeof e.stage === 'number')
      .map(e => ({ name: String(e.name || 'ANON').slice(0, MAX_NAME_LENGTH), score: e.score, stage: e.stage }))
      .sort((a, b) => b.score - a.score)
      .slice(0, LEADERBOARD_SIZE);
  } catch (e) {
    return [];                           // storage blocked: the board just won't be remembered
  }
}

function saveLeaderboard() {
  try { window.localStorage.setItem(LEADERBOARD_KEY, JSON.stringify(leaderboard)); } catch (e) { /* ignore */ }
}

function onlineLeaderboardConfigured() {
  return !!(ONLINE_LEADERBOARD.projectUrl && ONLINE_LEADERBOARD.publishableKey);
}

function onlineLeaderboardHeaders(extra) {
  return Object.assign({
    apikey: ONLINE_LEADERBOARD.publishableKey,
    Authorization: 'Bearer ' + ONLINE_LEADERBOARD.publishableKey
  }, extra || {});
}

async function refreshOnlineLeaderboard() {
  if (!onlineLeaderboardConfigured()) {
    leaderboardStatus = 'LOCAL SCORES ON THIS DEVICE';
    return leaderboard;
  }
  if (leaderboardRefreshInFlight) { return leaderboardRefreshInFlight; }

  leaderboardStatus = 'LOADING SHARED SCORES…';
  const base = ONLINE_LEADERBOARD.projectUrl.replace(/\/+$/, '');
  const url = base + '/rest/v1/' + encodeURIComponent(ONLINE_LEADERBOARD.table) +
    '?select=name,score,stage,created_at&order=score.desc,created_at.asc&limit=' + LEADERBOARD_SIZE;
  leaderboardRefreshInFlight = fetch(url, { headers: onlineLeaderboardHeaders() })
    .then(response => {
      if (!response.ok) { throw new Error('Leaderboard request failed (' + response.status + ')'); }
      return response.json();
    })
    .then(rows => {
      leaderboard = rows
        .filter(row => row && Number.isFinite(Number(row.score)) && Number.isFinite(Number(row.stage)))
        .map(row => ({ name: String(row.name || 'ANON').slice(0, MAX_NAME_LENGTH), score: Number(row.score), stage: Number(row.stage) }))
        .sort((a, b) => b.score - a.score)
        .slice(0, LEADERBOARD_SIZE);
      saveLeaderboard();
      leaderboardStatus = 'SHARED ONLINE SCORES';
      return leaderboard;
    })
    .catch(error => {
      leaderboardStatus = 'OFFLINE — SHOWING SAVED SCORES';
      throw error;
    })
    .finally(() => { leaderboardRefreshInFlight = null; });
  return leaderboardRefreshInFlight;
}

async function submitOnlineScore(entry) {
  const base = ONLINE_LEADERBOARD.projectUrl.replace(/\/+$/, '');
  const url = base + '/rest/v1/' + encodeURIComponent(ONLINE_LEADERBOARD.table);
  const response = await fetch(url, {
    method: 'POST',
    headers: onlineLeaderboardHeaders({ 'Content-Type': 'application/json', Prefer: 'return=minimal' }),
    body: JSON.stringify(entry)
  });
  if (!response.ok) { throw new Error('Score upload failed (' + response.status + ')'); }
}

// would this score earn a place?
function scoreQualifies(sc) {
  if (sc <= 0) { return false; }
  return leaderboard.length < LEADERBOARD_SIZE || sc > leaderboard[leaderboard.length - 1].score;
}

// where this score would land (0 = first place)
function rankFor(sc) {
  let i = 0;
  while (i < leaderboard.length && leaderboard[i].score >= sc) { i++; }
  return i;
}

// text like "ROUND 3  STAGE 2: Rhino" for a stage number
function stageLabel(st) {
  const round = floor(st / SPECIES.length) + 1;
  const inRound = st % SPECIES.length + 1;
  return 'ROUND ' + round + '  STAGE ' + inRound + ': ' + SPECIES[st % SPECIES.length].name;
}

// the game just ended (all lives lost)
function endRun() {
  state = 'over';
  runQualifies = false;
  leaderboardCheckingRun = false;
  if (usedStageSelect) { return; }
  if (!onlineLeaderboardConfigured()) {
    runQualifies = scoreQualifies(score);
    return;
  }
  const finishedScore = score, finishedStage = stage;
  leaderboardCheckingRun = true;
  refreshOnlineLeaderboard()
    .then(() => {
      if (score === finishedScore && stage === finishedStage) { runQualifies = scoreQualifies(finishedScore); }
    })
    .catch(() => { runQualifies = scoreQualifies(finishedScore); })
    .finally(() => { leaderboardCheckingRun = false; });
}

function startNameEntry() {
  nameBuffer = '';
  nameSubmitError = '';
  state = 'enterName';
  GameAudio.jingle();
}

function submitName() {
  if (leaderboardSubmitting) { return; }
  const name = (nameBuffer.trim() || 'ANON').slice(0, MAX_NAME_LENGTH);
  const entry = { name: name, score: score, stage: stage };
  if (onlineLeaderboardConfigured()) {
    leaderboardSubmitting = true;
    nameSubmitError = '';
    submitOnlineScore(entry).then(() => {
      leaderboardSubmitting = false;
      const at = rankFor(entry.score);
      leaderboard.push(entry);
      leaderboard.sort((a, b) => b.score - a.score);
      leaderboard = leaderboard.slice(0, LEADERBOARD_SIZE);
      saveLeaderboard();
      runQualifies = false;
      openLeaderboard(at < LEADERBOARD_SIZE ? at : -1);
      refreshOnlineLeaderboard().then(() => {
        const onlineRank = leaderboard.findIndex(e => e.name === entry.name && e.score === entry.score && e.stage === entry.stage);
        if (state === 'leaderboard') { leaderboardNew = onlineRank; }
      }).catch(() => {});
    }).catch(error => {
      leaderboardSubmitting = false;
      nameSubmitError = 'ONLINE SAVE FAILED — CHECK CONNECTION, THEN TRY AGAIN';
      console.error(error);
    });
    return;
  }
  const at = rankFor(entry.score);
  leaderboard.splice(at, 0, entry);
  leaderboard = leaderboard.slice(0, LEADERBOARD_SIZE);
  saveLeaderboard();
  runQualifies = false;
  openLeaderboard(at);
}

function openLeaderboard(highlight) {
  if (highlight >= 0) { leaderboardBack = null; }   // just saved a score: closing goes to the title
  leaderboardNew = highlight;
  state = 'leaderboard';
}

// ---- viewing the board from the pause menu or the game over screen ----
// (when you close it you go back to exactly where you were)
let leaderboardBack = null;

function viewLeaderboard() {
  leaderboardBack = { state: state, stateT: stateT, wasPaused: paused };
  if (paused) {                          // opened from the pause menu: close it while the board shows
    paused = false;
    resumeCountdown = 0;
    GameAudio.setPaused(false);
  }
  openLeaderboard(-1);
  if (onlineLeaderboardConfigured()) { refreshOnlineLeaderboard().catch(() => {}); }
}

function closeLeaderboard() {
  if (leaderboardBack) {
    const back = leaderboardBack;
    leaderboardBack = null;
    state = back.state;
    stateT = back.stateT;
    if (back.wasPaused) { setPaused(true); }     // back to the pause menu
  } else {
    toTitle();                           // after saving your name: on to the title screen
  }
}

// the button under the game over panel
function gameOverLeaderboardRect() { return [width / 2 - 100, height / 2 + 124, 200, 34]; }
function gameOverLeaderboardHit(x, y) {
  const r = gameOverLeaderboardRect();
  return x >= r[0] && x <= r[0] + r[2] && y >= r[1] && y <= r[1] + r[3];
}

// ---- name entry: type on a keyboard, or tap the on-screen letters ----
function keypadRect(i) {
  const cols = 7, gap = 6;
  const cw = (width - 40 - gap * (cols - 1)) / cols;
  const col = i % cols, row = floor(i / cols);
  return [20 + col * (cw + gap), 250 + row * 56, cw, 50];
}

function keypadLabel(i) {
  if (i < 26) { return KEYPAD_LETTERS[i]; }
  return i === 26 ? 'DEL' : 'OK';
}

function addNameChar(ch) {
  if (nameBuffer.length < MAX_NAME_LENGTH) { nameBuffer += ch; }
}

function nameEntryTap(x, y) {
  for (let i = 0; i < 28; i++) {
    const r = keypadRect(i);
    if (x >= r[0] && x <= r[0] + r[2] && y >= r[1] && y <= r[1] + r[3]) {
      if (i < 26) { addNameChar(KEYPAD_LETTERS[i]); }
      else if (i === 26) { nameBuffer = nameBuffer.slice(0, -1); }
      else { submitName(); }
      return;
    }
  }
}

function nameEntryKey() {
  if (keyCode === ENTER) {
    submitName();
  } else if (keyCode === BACKSPACE || keyCode === DELETE) {
    nameBuffer = nameBuffer.slice(0, -1);
  } else if (key.length === 1 && /[a-zA-Z0-9 ]/.test(key)) {
    if (key !== ' ' || nameBuffer.length > 0) { addNameChar(key.toUpperCase()); }
  }
}

function drawNameEntry() {
  background(BG_COLOR);
  noStroke();
  textAlign(CENTER, CENTER);
  fill(TITLE_COLOR);
  textSize(30);
  text('NEW HIGH SCORE!', width / 2, 44);
  fill(TEXT_COLOR);
  textSize(16);
  text('RANK #' + (rankFor(score) + 1) + '   SCORE ' + score, width / 2, 84);
  textSize(13);
  text(stageLabel(stage), width / 2, 108);
  textSize(14);
  text('Enter your name', width / 2, 146);

  // the name boxes
  const bw = min(40, (width - 40) / MAX_NAME_LENGTH - 4);
  const total = MAX_NAME_LENGTH * (bw + 4) - 4;
  for (let i = 0; i < MAX_NAME_LENGTH; i++) {
    const x = width / 2 - total / 2 + i * (bw + 4);
    fill(i === nameBuffer.length ? '#5a4824' : '#3a2f1c');
    rect(x, 168, bw, 50, 6);
    if (i < nameBuffer.length) {
      fill(TITLE_COLOR);
      textSize(26);
      text(nameBuffer[i], x + bw / 2, 194);
    } else if (i === nameBuffer.length && frameCount % 60 < 35) {
      fill(TITLE_COLOR);
      rect(x + 6, 210, bw - 12, 3);
    }
  }

  // on-screen keypad (A-Z, DEL, OK)
  for (let i = 0; i < 28; i++) {
    const r = keypadRect(i);
    const isOk = i === 27;
    fill(isOk ? TITLE_COLOR : '#3a2f1c');
    rect(r[0], r[1], r[2], r[3], 8);
    fill(isOk ? BG_COLOR : TEXT_COLOR);
    textSize(i < 26 ? 20 : 15);
    text(keypadLabel(i), r[0] + r[2] / 2, r[1] + r[3] / 2);
  }
  fill(TEXT_COLOR);
  textSize(12);
  if (leaderboardSubmitting) { text('UPLOADING SCORE…', width / 2, 250 + 4 * 56 + 22); }
  else if (nameSubmitError) {
    fill('#ff8b72');
    textSize(10);
    text(nameSubmitError, width / 2, 250 + 4 * 56 + 22);
  } else { text('Type or tap letters   |   ENTER or OK to save', width / 2, 250 + 4 * 56 + 22); }
}

function drawLeaderboard() {
  background(BG_COLOR);
  noStroke();
  textAlign(CENTER, CENTER);
  fill(TITLE_COLOR);
  textSize(26);
  text('ALL-TIME LEADERBOARD', width / 2, 40);
  fill(TEXT_COLOR);
  textSize(12);
  text(leaderboardStatus, width / 2, 68);

  const rowH = min(72, (height - 190) / LEADERBOARD_SIZE);
  for (let i = 0; i < LEADERBOARD_SIZE; i++) {
    const y = 92 + i * rowH;
    const e = leaderboard[i];
    const isNew = i === leaderboardNew;
    fill(isNew ? '#5a4824' : '#2a2214');
    rect(20, y, width - 40, rowH - 8, 8);
    textAlign(LEFT, CENTER);
    fill(i === 0 ? TITLE_COLOR : TEXT_COLOR);
    textSize(22);
    text('#' + (i + 1), 32, y + (rowH - 8) * 0.34);
    if (e) {
      fill(isNew ? TITLE_COLOR : '#ffffff');
      textSize(22);
      text(e.name, 92, y + (rowH - 8) * 0.34);
      textAlign(RIGHT, CENTER);
      fill(TITLE_COLOR);
      text('' + e.score, width - 34, y + (rowH - 8) * 0.34);
      textAlign(LEFT, CENTER);
      fill(TEXT_COLOR);
      textSize(12);
      text(stageLabel(e.stage), 92, y + (rowH - 8) * 0.74);
    } else {
      fill('#6f6450');
      textSize(22);
      text('---', 92, y + (rowH - 8) * 0.5);
    }
  }
  textAlign(CENTER, CENTER);
  if (frameCount % 60 < 40) {
    fill(TITLE_COLOR);
    textSize(16);
    text('PRESS ANY KEY OR TAP', width / 2, height - 40);
  }
}


//  SECRET STAGE SELECT
//  Open the pause menu (P / ESC / the || button), then press:
//      UP, UP, DOWN, DOWN, LEFT, RIGHT, LEFT, RIGHT
//  and a stage-select screen opens. Pick any round + stage to jump to it.
//  (EDIT ME: change SECRET_CODE to change the code. 38 = up, 40 = down,
//   37 = left, 39 = right.)

const SECRET_CODE = [38, 38, 40, 40, 37, 39, 37, 39];
let secretKeys = [];                     // the last few arrow keys pressed in the pause menu
let stageSelectBack = null;              // what the game was doing when the screen opened
let stageSelectRow = 0, stageSelectCol = 0;   // highlighted round (row) and stage (column)

// names shown for each round's maze (same order as ROUND_MAZES)
const ROUND_NAMES = ['Pac-Man', 'Ms. Pac-Man (1)', 'Original Prototype',
                     'Ms. Pac-Man (2)', 'Ms. Pac-Man (3)', 'Ms. Pac-Man (4)'];

// feed one pressed key into the code; returns true when the whole code has just been typed
// (it keeps the last few keys, so an extra mistaken key before the code doesn't matter)
function checkSecretCode(code) {
  secretKeys.push(code);
  if (secretKeys.length > SECRET_CODE.length) { secretKeys.shift(); }
  if (secretKeys.length === SECRET_CODE.length && secretKeys.every((k, i) => k === SECRET_CODE[i])) {
    secretKeys = [];
    return true;
  }
  return false;
}

// a swipe in the pause menu counts as an arrow press for the secret code
// (swipe UP, UP, DOWN, DOWN, LEFT, RIGHT, LEFT, RIGHT)
function secretSwipe(dx, dy) {
  const code = abs(dx) > abs(dy) ? (dx > 0 ? 39 : 37) : (dy > 0 ? 40 : 38);
  if (checkSecretCode(code)) { openStageSelect(); }
}

function openStageSelect() {
  stageSelectBack = { state: state, stateT: stateT };
  stageSelectRow = floor(stage / SPECIES.length) % ROUND_MAZES.length;
  stageSelectCol = stage % SPECIES.length;
  paused = false;                        // the pause menu closes (no 3-2-1 countdown)
  resumeCountdown = 0;
  GameAudio.setPaused(false);
  state = 'stageSelect';
  GameAudio.jingle();                    // a little "secret unlocked" sound
}

// back out: return to the game, still paused
function closeStageSelect() {
  if (stageSelectBack) {
    state = stageSelectBack.state;
    stateT = stageSelectBack.stateT;
    stageSelectBack = null;
  }
  setPaused(true);
}

// jump to the chosen round + stage
function chooseStage(row, col) {
  usedStageSelect = true;                // runs that skip ahead don't count for the leaderboard
  stage = row * SPECIES.length + col;
  stageSelectBack = null;
  paused = false;
  resumeCountdown = 0;
  secretKeys = [];
  GameAudio.setPaused(false);
  startStage();                          // shows that stage's title card, then it begins
}

// Bonus choices use each maze with its corresponding bonus animal.
function chooseBonusRound(bonusIndex, mapIndex) {
  usedStageSelect = true;                // bonus-stage jumps also cannot submit leaderboard scores
  stage = mapIndex * SPECIES.length + (bonusIndex === 0 ? 1 : 3);
  stageSelectBack = null;
  paused = false;
  resumeCountdown = 0;
  secretKeys = [];
  GameAudio.setPaused(false);
  startBonus();                          // keep the usual bonus intro card
}

function stageSelectColumnCount(row) {
  return row < ROUND_MAZES.length ? SPECIES.length : ROUND_MAZES.length;
}

// where each stage button sits: x, y, width, height
function stageSelectLayout() {
  const rowCount = ROUND_MAZES.length + 2;
  const rowH = min(62, (height - 190) / rowCount);
  return { top: 92, rowH: rowH, gap: 6, ch: rowH - 22 };
}

function stageSelectRect(row, col) {
  const L = stageSelectLayout();
  const cols = stageSelectColumnCount(row);
  const cw = (width - 40 - L.gap * (cols - 1)) / cols;
  const rowWidth = cols * cw + (cols - 1) * L.gap;
  const startX = (width - rowWidth) / 2;
  return [startX + col * (cw + L.gap), L.top + row * L.rowH + 16, cw, L.ch];
}

function stageSelectBackRect() {
  return [width / 2 - 70, height - 50, 140, 34];
}

// a click / tap on the stage-select screen
function stageSelectTap(x, y) {
  const b = stageSelectBackRect();
  if (x >= b[0] && x <= b[0] + b[2] && y >= b[1] && y <= b[1] + b[3]) {
    closeStageSelect();
    return;
  }
  const rowCount = ROUND_MAZES.length + 2;
  for (let r = 0; r < rowCount; r++) {
    for (let c = 0; c < stageSelectColumnCount(r); c++) {
      const q = stageSelectRect(r, c);
      if (x >= q[0] && x <= q[0] + q[2] && y >= q[1] && y <= q[1] + q[3]) {
        if (r < ROUND_MAZES.length) { chooseStage(r, c); }
        else { chooseBonusRound(r - ROUND_MAZES.length, c); }
        return;
      }
    }
  }
}

// keyboard on the stage-select screen
function stageSelectKey() {
  const rows = ROUND_MAZES.length + 2;
  const cols = stageSelectColumnCount(stageSelectRow);
  if (keyCode === LEFT_ARROW || key === 'a' || key === 'A') {
    stageSelectCol = (stageSelectCol + cols - 1) % cols;
  } else if (keyCode === RIGHT_ARROW || key === 'd' || key === 'D') {
    stageSelectCol = (stageSelectCol + 1) % cols;
  } else if (keyCode === UP_ARROW || key === 'w' || key === 'W') {
    stageSelectRow = (stageSelectRow + rows - 1) % rows;
    stageSelectCol = min(stageSelectCol, stageSelectColumnCount(stageSelectRow) - 1);
  } else if (keyCode === DOWN_ARROW || key === 's' || key === 'S') {
    stageSelectRow = (stageSelectRow + 1) % rows;
    stageSelectCol = min(stageSelectCol, stageSelectColumnCount(stageSelectRow) - 1);
  } else if (key === ' ' || keyCode === ENTER) {
    if (stageSelectRow < ROUND_MAZES.length) { chooseStage(stageSelectRow, stageSelectCol); }
    else { chooseBonusRound(stageSelectRow - ROUND_MAZES.length, stageSelectCol); }
  } else if (keyCode === ESCAPE || key === 'p' || key === 'P' || keyCode === BACKSPACE) {
    closeStageSelect();
  }
}

function drawStageSelect() {
  background(BG_COLOR);
  noStroke();
  textAlign(CENTER, CENTER);
  fill(TITLE_COLOR);
  textSize(30);
  text('STAGE SELECT', width / 2, 34);
  fill(TEXT_COLOR);
  textSize(12);
  text('Arrows + ENTER, or click   •   bonus rounds below   •   ESC = back', width / 2, 62);

  const L = stageSelectLayout();
  const moved = mouseX !== pmouseX || mouseY !== pmouseY;
  const curRow = floor(stage / SPECIES.length) % ROUND_MAZES.length;
  const curCol = stage % SPECIES.length;
  const rowCount = ROUND_MAZES.length + 2;
  for (let r = 0; r < rowCount; r++) {
    fill(TITLE_COLOR);
    textAlign(LEFT, CENTER);
    textSize(12);
    if (r < ROUND_MAZES.length) {
      text('STAGE ' + (r + 1) + '  -  ' + ROUND_NAMES[r], 20, L.top + r * L.rowH + 6);
    } else {
      const bonusName = r === ROUND_MAZES.length ? 'Sunda Pangolin' : 'Hawksbill Turtle';
      text('BONUS ' + (r - ROUND_MAZES.length + 1) + '  -  ' + bonusName, 20, L.top + r * L.rowH + 6);
    }
    for (let c = 0; c < stageSelectColumnCount(r); c++) {
      const q = stageSelectRect(r, c);
      if (moved && mouseX >= q[0] && mouseX <= q[0] + q[2] && mouseY >= q[1] && mouseY <= q[1] + q[3]) {
        stageSelectRow = r;              // hovering with the mouse highlights a button
        stageSelectCol = c;
      }
      const on = r === stageSelectRow && c === stageSelectCol;
      const here = r < ROUND_MAZES.length && r === curRow && c === curCol; // the stage you were just playing
      if (here && !on) {
        stroke(TITLE_COLOR);
        strokeWeight(2);
      } else {
        noStroke();
      }
      fill(on ? TITLE_COLOR : '#3a2f1c');
      rect(q[0], q[1], q[2], q[3], 8);
      noStroke();
      textAlign(CENTER, CENTER);
      fill(on ? BG_COLOR : TEXT_COLOR);
      textSize(16);
      text(r < ROUND_MAZES.length ? '' + (c + 1) : 'MAP ' + (c + 1), q[0] + q[2] / 2, q[1] + q[3] * 0.36);
      textSize(10);
      text(r < ROUND_MAZES.length ? SPECIES[c].name : ROUND_NAMES[c], q[0] + q[2] / 2, q[1] + q[3] * 0.72);
    }
  }

  // back button
  const b = stageSelectBackRect();
  const overBack = mouseX >= b[0] && mouseX <= b[0] + b[2] && mouseY >= b[1] && mouseY <= b[1] + b[3];
  noStroke();
  fill(overBack ? TITLE_COLOR : '#3a2f1c');
  rect(b[0], b[1], b[2], b[3], 8);
  fill(overBack ? BG_COLOR : TEXT_COLOR);
  textAlign(CENTER, CENTER);
  textSize(15);
  text('BACK', b[0] + b[2] / 2, b[1] + b[3] / 2);
}


//  BONUS ROUNDS: the featured animal gathers its food in the maze
//  (EDIT ME - settings are in section 1)
//  Same maze as the stages, but every dot is a bug, there are no
//  poachers, and you can't lose a life. Clear them ALL before the
//  clock hits zero to win an extra life.

function estimateBonusSweepTiles(layout) {
  const rows = layout.maze;
  const cols = rows[0].length;
  const height = rows.length;
  const cellCount = cols * height;
  const isOpen = id => {
    const ch = rows[floor(id / cols)][id % cols];
    return ch !== '#' && ch !== '-';
  };
  const hasPellet = id => {
    const ch = rows[floor(id / cols)][id % cols];
    return ch === '.' || ch === 'o';
  };
  const start = layout.animal[1] * cols + layout.animal[0];
  const distance = Array(cellCount).fill(-1);
  const parent = Array(cellCount).fill(-1);
  const queue = [start];
  distance[start] = 0;

  // One bounded maze traversal replaces the repeated path searches that
  // triggered p5.js's infinite-loop detector while opening bonus rounds.
  for (let head = 0; head < queue.length; head++) {
    const at = queue[head], x = at % cols, y = floor(at / cols);
    const neighbors = [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]];
    if (layout.tunnelRows.includes(y) && x === 0) { neighbors.push([cols - 1, y]); }
    if (layout.tunnelRows.includes(y) && x === cols - 1) { neighbors.push([0, y]); }
    for (const [nx, ny] of neighbors) {
      if (nx < 0 || nx >= cols || ny < 0 || ny >= height) { continue; }
      const next = ny * cols + nx;
      if (distance[next] < 0 && isOpen(next)) {
        distance[next] = distance[at] + 1;
        parent[next] = at;
        queue.push(next);
      }
    }
  }

  // Approximate a full sweep with a tree walk over every branch containing food.
  const needed = Array(cellCount).fill(false);
  let farthestPellet = 0;
  for (let id = 0; id < cellCount; id++) {
    if (distance[id] >= 0 && hasPellet(id)) {
      needed[id] = true;
      farthestPellet = max(farthestPellet, distance[id]);
    }
  }
  let neededEdges = 0;
  for (let i = queue.length - 1; i > 0; i--) {
    const id = queue[i];
    if (needed[id]) {
      needed[parent[id]] = true;
      neededEdges++;
    }
  }
  return max(0, 2 * neededEdges - farthestPellet);
}

function bonusSecondsForMaze(layout, isSecondBonus) {
  // Preserve the first map's spare time and round each map's clear estimate to 5 seconds.
  const referenceTiles = estimateBonusSweepTiles(ROUND_MAZES[0]);
  const mazeTiles = estimateBonusSweepTiles(layout);
  const effectiveBonusSpeed = BONUS_PLAYER_SPEED * mapCycleSpeedMultiplier();
  const secondsPerTile = 1 / (effectiveBonusSpeed * 60);
  const extraSeconds = BONUS_SECONDS - referenceTiles * secondsPerTile;
  const targetSeconds = mazeTiles * secondsPerTile + extraSeconds;
  const roundedSeconds = max(5, round(targetSeconds / 5) * 5);
  return roundedSeconds + (isSecondBonus ? SECOND_BONUS_EXTRA_SECONDS : 0);
}

function startBonus() {
  buildMaze();
  // Each bonus gets its own food pair: ants and termites, or sponge and jellyfish.
  bugs = maze.map(r => r.map(() => ({ k: random() < 0.5 ? 0 : 1, a: random(TWO_PI) })));
  animal = mk(ANIMAL_START[0], ANIMAL_START[1]);
  want = null;
  fright = 0;
  poachers = [];
  bonusTime = bonusSecondsForMaze(activeMazeLayout, bonusAnimal() === HAWKSBILL) * 60;
  bonusTotal = left;
  bonusEaten = 0;
  bonusWon = false;
  bonusGotLife = false;
  state = 'bonusIntro';
  stateT = BONUS_INTRO_FRAMES;
}

function updateBonus() {
  advance(animal, BONUS_PLAYER_SPEED * mapCycleSpeedMultiplier(), animalChoose);

  // eat bugs
  const cell = animal.t < 0.5 ? [animal.c, animal.r] : [animal.nc, animal.nr];
  const ec = cell[0], er = cell[1];
  if (er >= 0 && er < ROWS && ec >= 0 && ec < COLS && pel[er][ec]) {
    score += pel[er][ec] === 'o' ? BONUS_BIG_BUG_POINTS : BONUS_BUG_POINTS;
    GameAudio.bug(pel[er][ec] === 'o');
    pel[er][ec] = '';
    left--;
    bonusEaten++;
  }

  if (left <= 0) {                       // ate them all: reward!
    bonusWon = true;
    score += BONUS_CLEAR_POINTS;
    if (lives < MAX_LIVES) { lives++; bonusGotLife = true; }
    GameAudio.jingle();
    state = 'bonusEnd';
    stateT = BONUS_END_FRAMES;
    return;
  }

  bonusTime--;
  if (bonusTime <= 0) {                  // out of time: nothing lost, nothing gained
    GameAudio.timeUp();
    state = 'bonusEnd';
    stateT = BONUS_END_FRAMES;
  }
}

// Draws the bonus food. big = one of the glowing corner items.
function drawBug(x, y, b, big) {
  push();
  translate(x, y);
  if (big) {
    noStroke();
    if (bonusAnimal() === HAWKSBILL) {
      fill(62, 213, 232, 70 + 40 * sin(frameCount * 0.15));
    } else {
      fill(255, 157, 46, 70 + 40 * sin(frameCount * 0.15));
    }
    circle(0, 0, 19);
  }
  rotate(b.a + sin(frameCount * 0.2 + b.a * 5) * 0.3);   // little wiggle
  scale(big ? 1.0 : 0.7);
  if (bonusAnimal() === HAWKSBILL) {
    if (b.k === 0) { seaSpongeShape(); } else { jellyfishShape(); }
  } else if (b.k === 0) { antShape(); } else { termiteShape(); }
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

// A small branching sea sponge with visible pores.
function seaSpongeShape() {
  noStroke();
  fill('#e88b52');
  rect(-4.5, -4, 4, 9, 2);
  rect(-1.8, -6, 4.2, 11, 2);
  rect(1, -3.5, 4, 8, 2);
  fill('#ffd17b');
  circle(-2.5, -4.2, 1.5);
  circle(0.2, -6, 1.5);
  circle(3, -3.6, 1.5);
  fill('#98543b');
  circle(-2.5, 0, 1.2);
  circle(0.2, -1.4, 1.2);
  circle(3, 0.5, 1.2);
}

// A bright reef jellyfish with a domed bell and soft trailing tentacles.
function jellyfishShape() {
  noStroke();
  fill('#62d1e8');
  ellipse(0, -1, 11, 9);
  rect(-5.3, -1, 10.6, 3, 1.5);
  fill('#d7fbff');
  ellipse(-1.8, -3, 3.1, 1.5);
  stroke('#8aebed');
  strokeWeight(1.2);
  bezier(-3.5, 1, -5, 3, -2, 5, -4, 7.5);
  bezier(-1.2, 1, -2.3, 3, 0, 5, -0.8, 7.5);
  bezier(1.2, 1, 0.2, 3, 3.2, 5, 2.2, 7.5);
  bezier(3.5, 1, 2.2, 3, 5.2, 5, 4, 7.5);
  noStroke();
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

// ---- Hawksbill Turtle ----
function hawksbillTurtleFace(m, swimming) {
  // Restore the originally submitted flat, amber-shell turtle design.
  fill('#7a4412');
  circle(0, -2, 23);
  fill('#d99a2b');
  circle(0, -2, 20);
  fill('#5a3010');
  ellipse(-6.5, -6.5, 5, 3.4);
  ellipse(0, -9, 5.4, 3);
  ellipse(6.5, -6.5, 5, 3.4);
  ellipse(-8.6, -1.5, 3.2, 4.2);
  ellipse(8.6, -1.5, 3.2, 4.2);
  fill('#f0c15a');
  ellipse(-3, -7.2, 2.6, 1.6);
  ellipse(3.4, -7.4, 2.2, 1.4);

  // Front flippers sweep in a mirrored stroke while the turtle is moving.
  const flap = swimming ? sin(frameCount * 0.3) * 0.48 : 0;
  push();
  translate(-10.3, 5.5);
  rotate(0.6 + flap);
  fill('#d8c070');
  ellipse(0, 0, 9, 5);
  fill('#6b5226');
  circle(-3, 0, 1.5);
  circle(0.5, -0.4, 1.3);
  pop();
  push();
  translate(10.3, 5.5);
  rotate(-0.6 - flap);
  fill('#d8c070');
  ellipse(0, 0, 9, 5);
  fill('#6b5226');
  circle(3, 0, 1.5);
  circle(-0.5, -0.4, 1.3);
  pop();

  fill('#d8c070');
  circle(0, 3, 14);
  fill('#8a6a2a');
  ellipse(-2.3, -2.2, 3.6, 2.4);
  ellipse(2.3, -2.2, 3.6, 2.4);
  ellipse(0, -3.6, 3, 1.8);

  fill('#7a1e1e');
  ellipse(0, 9.2 + m * 0.8, 4.4, 1 + m * 3.2);
  fill('#e6d189');
  triangle(-3.4, 6.2, 3.4, 6.2, 0, 11.4);
  fill('#a8873a');
  triangle(-1.1, 9.2, 1.1, 9.2, 0, 11.8);
  fill('#2b1a0a');
  circle(-0.9, 7.3, 0.7);
  circle(0.9, 7.3, 0.7);

  fill('#2b1a0a');
  circle(-4.6, 2, 3.2);
  circle(4.6, 2, 3.2);
  fill('#ffffff');
  circle(-5.2, 1.2, 1);
  circle(4, 1.2, 1);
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

// draws an animal's face at (x, y). s = size multiplier.
// idx = a SPECIES entry, 'bonus', or leave out to use the current stage's animal
function drawAnimal(x, y, s, mouth, idx, swimming) {
  const sp = idx === 'bonus' ? bonusAnimal() : SPECIES[(idx === undefined ? stage : idx) % SPECIES.length];
  push();
  translate(x, y);
  scale(s * T / 24);
  noStroke();
  sp.face(mouth, swimming);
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
  } else if (state === 'savedDance') {
    startStage();
  } else if (state === 'over') {
    if (leaderboardCheckingRun) { return; }
    if (runQualifies) { startNameEntry(); } else { toTitle(); }
  } else if (state === 'leaderboard') {
    closeLeaderboard();
  }
}

function keyPressed() {
  GameAudio.unlock();                 // browsers only allow sound after a key press / tap
  if (state === 'enterName') {        // typing your name: letters must not trigger M (mute) or P (pause)
    nameEntryKey();
    return false;
  }
  if (state === 'title' && (key === 'l' || key === 'L')) {
    viewLeaderboard();
    return false;
  }
  if (state === 'over' && (key === 'l' || key === 'L')) {   // game over: view the leaderboard
    viewLeaderboard();
    return false;
  }
  if (key === 'm' || key === 'M') {
    GameAudio.toggleMute();
    return false;
  }
  if (state === 'leaderboard') {       // any key leaves the leaderboard
    closeLeaderboard();
    return false;
  }
  if ((key === 'l' || key === 'L') && canPause()) {
    if (!paused) { setPaused(true); }
    viewLeaderboard();
    return false;
  }
  // the secret stage-select screen takes over the keyboard while it's open
  if (state === 'stageSelect') {
    stageSelectKey();
    return false;
  }
  // P or ESC: open / close the pause menu
  if (key === 'p' || key === 'P' || keyCode === ESCAPE) {
    if (paused) { setPaused(false); } else if (canPause()) { setPaused(true); }
    return false;
  }
  // while paused: UP / DOWN moves, ENTER / SPACE picks
  if (paused) {
    if (checkSecretCode(keyCode)) {      // UP UP DOWN DOWN LEFT RIGHT LEFT RIGHT
      openStageSelect();
      return false;
    }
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
    else { secretSwipe(dx, dy); }
  } else if (!handlePauseTap(mouseX, mouseY)) {
    pressAction();
  }
  return false;
}

// desktop: click the pause button / pause menu items with the mouse
function mouseClicked() {
  GameAudio.unlock();
  if (!handlePauseTap(mouseX, mouseY) &&
      (state === 'title' || state === 'bonusIntro' || state === 'savedDance' || state === 'over' || state === 'leaderboard')) {
    pressAction();
  }
} 


// =====================================================================
//  ANIMAL CALL RECORDINGS (embedded so there's nothing extra to upload)
//  Trimmed + volume-matched mp3 clips, stored as text. Used by GameAudio.roar().
// =====================================================================
const CALL_DATA = {
  lion: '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',
  snow: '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',
  tiger: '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YExZEBKDQgC5pkBau0mEpjAiErEQmHthKhbC5QURJABeWA6MUNOwShzPIGiC6erSckPnCO4JuXvwOWr1VBAQmlqOWFALUOcZkU65JGumjf/+8xCIz6tOMwqEMIGQwiwVebG2a0KygOZKxDgrjJRzCwrDhVSk//tUxOUACTyhR6eYTwFwGOYJl4149exHqZhotghK9CZKLpFI9Oo3dgYqjjnxsmn9JZkT3/cd5eR28tp4jW5kaghdVZ9Wd7kyEiPpsjKxQaCRICMPESsPVtWW4q6WU2VMVqxFznrvw0yubmqF2Vq3KkSfolLvFwsoWPBMiijldYwMS2K2jN1fYrcqpqKkODhw9k8hDl2+131xn/9QOGFT41Ls5Mk6UGHC1pVVy0XGspCwEl9DSi0bjuiSaBm46iOn//tUxOeACrCjN6yYbwFEFCWZpI3Y6CEWh6LTfllYXSYfLjJizzvA64SlQ6YJD5oRA0KCKHVB8a67r+n/u6eVnUaHSKo2FkzggaLRBO0wgkICtGLhJ0sidZ2lFS0LBbD/OlYAYXc2Wbdz56uhWmNT10JgqVBKPurSU1axSJYFK8bCioVALDtwSKs50JS1hVlst2HluAATVGFhUOhIUvZI67+P/DFImzt2eP9mpOEgRR8O0nFlBHL7LJ/rLJ/q1kcv//tUxOmDyzCbIA0wbwFVE2NBp5lwVgYgekJCzMVFMTCzJUKij4sLMxUU1CzMVFNQsK4qKNqFhXFRRtQsK65MQU1FMy4xMDCqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq//tUxOeDipSVFA2kdEFKC6HJvLAwqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq//tUxOkCCeSBAg0wbwFWkdtlgw0wqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq',
  rhino: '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W4/D0KOrmUcT2aU05Wpeig7JV5I+mHxRpgLUVg0UUBKG6sDgsPl8ORWzSUk5//OExP8vK/p0BMJFr4NUbFF4tSV4rDNFzS3dXKaiZBPsDWK8029kMyaOyrKVy+XU9KdpnZbpoZGUZyI01eGIGOta1iy5lkpu1dRz2/k6yKlq4UbruFHHypmWWv1ldW8EokGViQbe3/////////+Uv6gDyCqVI4jQ0WhAlElLwiWwigh1MVmqoGRJ1CIMCpVPYl8RejpeZS9fLmP+AggDIOBUaU057XxepCltWWJuwW7qPTQU9Ur0CQFApMmalTOP//OExPQp9BJ0BsGFqKtlVzEU+rnAmRJkaZgdQjwkAtZrqcngjzyRZQ07n6AWobhRCWlSvtzPZuwzRUKVx7K4/CZKRGKw54lj2P0/z/c0/GYXBojN9VGSiEiJk1VWf7JWUUE7PEzsTp8f7jDb7JDK7zzv/KZhqqsXpwb309JvJBGjNGBxUSrMuRupGz0zJrLd4rFYq3Jq6Jz1yNI1GBfTZ0MVWKUqayNrrce0UPsyeWVqorcelfSNT8s6gprbOAKA//OExP8vuuZcAMPTbVtkBMCPaxYhBSgUdaYzlTKMzyttugS9aMwIZHA8mqYulhXoESa0yVXURuoVGC91G7yGu7QmHgsD8PpLH05PCUdANSqR6JRPMqDwL/NXEDJMWSsVS//xV0ULMSX/+X/8zb7QJozyYw2mWMPY1VGZQFUOTbkpqq2L3HzcL6jQTC4OdEoW/hf5m0ld2wdouKNiyRpEOM0HKTUnxYr01dWpJHK1ib0NOZCjdTSHN6GqFhZm1DSC//OExPMuevZQAMsTiKAOJQocBOjvKxPgxJxJKSDTCsOxVSL3Fy5l06RunUa2vrcKokk1YfMpVLUIkqSqB0VKUtC6OvWJQHkJWYqSUfg1MQBTcST1kcTUlRpnWTF2tazNazO809ata1nGoySqWpiclPVvLlp6080ZKluJicuOnjkST2u8dH2qgtVMQU1FMy4xMDBVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//OExOwtCuYoAMPYfVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FMy4xMDBVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//OExEwAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV',
  elephant: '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Ki38WFf6+sUVTEFNRTMuMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//tSxOmAC8CvHGywcQEkiiSphhh4VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/+1LE7wANUHUOTCTJiL8AXXQQjARVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVQ=='
};
