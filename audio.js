// orrery generative audio engine (Web Audio, zero assets)
// slow chord cycle + pentatonic music-box plucks; physics gently steers
// musical parameters (density, brightness, tension) instead of detuning.

const CHORDS = [
  [110.0, 164.81, 220.0, 261.63], // Am
  [87.31, 130.81, 174.61, 220.0], // F
  [98.0, 146.83, 196.0, 246.94], // G
  [110.0, 164.81, 220.0, 261.63], // Am
];
const PENTA = [110.0, 130.81, 146.83, 164.81, 196.0, 220.0, 261.63, 329.63];

function noiseBuffer(ctx, secs) {
  const len = Math.floor(ctx.sampleRate * secs);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.5);
  }
  return buf;
}

export class AudioEngine {
  constructor() {
    this.on = false;
    this.ctx = null;
    this._init = false;
  }

  toggle() {
    if (!this._init) {
      this._build();
      this._init = true;
      this.on = true;
      return 'on';
    }
    if (this.ctx.state === 'running') {
      this.ctx.suspend();
      this.on = false;
      return 'off';
    }
    this.ctx.resume();
    this.on = true;
    return 'on';
  }

  _mkPadGroup(ctx, freqs) {
    const g = ctx.createGain();
    g.gain.value = 0.0;
    const oscs = freqs.map((f, i) => {
      const o = ctx.createOscillator();
      o.type = i < 2 ? 'sine' : 'triangle';
      o.frequency.value = f;
      const og = ctx.createGain();
      og.gain.value = i < 2 ? 0.5 : 0.22;
      o.connect(og);
      og.connect(g);
      o.start();
      return o;
    });
    g.connect(this.padFilt);
    return { g, oscs };
  }

  _build() {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    this.ctx = ctx;

    this.master = ctx.createDynamicsCompressor();
    this.master.threshold.value = -24;
    this.master.ratio.value = 3;
    const mg = ctx.createGain();
    mg.gain.value = 0.13;
    this.master.connect(mg);
    mg.connect(ctx.destination);

    this.padFilt = ctx.createBiquadFilter();
    this.padFilt.type = 'lowpass';
    this.padFilt.frequency.value = 700;
    this.padFilt.Q.value = 0.5;
    this.padFilt.connect(this.master);

    this.rev = ctx.createConvolver();
    this.rev.buffer = noiseBuffer(ctx, 3.0);
    const rg = ctx.createGain();
    rg.gain.value = 0.5;
    this.rev.connect(rg);
    rg.connect(this.master);

    this.padA = this._mkPadGroup(ctx, CHORDS[0]);
    this.padB = this._mkPadGroup(ctx, CHORDS[1]);
    this.padA.g.gain.value = 0.10;
    this.padB.g.gain.value = 0.0;
    this.chordIdx = 0;
    this.chordTimer = ctx.currentTime + 22;

    this.sub = ctx.createOscillator();
    this.sub.type = 'sine';
    this.sub.frequency.value = 55;
    this.subGain = ctx.createGain();
    this.subGain.gain.value = 0.0;
    this.sub.connect(this.subGain);
    this.subGain.connect(this.padFilt);
    this.sub.start();

    this.nextPluck = ctx.currentTime + 1.5;
    this.lastAge = 0;
  }

  pluck(freq, vol = 0.11, dur = 3.2, when = 0) {
    if (!this.on || this.ctx.state !== 'running') return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + when;
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.value = freq;
    const o2 = ctx.createOscillator();
    o2.type = 'sine';
    o2.frequency.value = freq * 2.01;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(vol, t0 + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0004, t0 + dur);
    const g2 = ctx.createGain();
    g2.gain.value = 0.15;
    o.connect(g);
    o2.connect(g2);
    g2.connect(g);
    g.connect(this.rev);
    g.connect(this.padFilt);
    o.start(t0);
    o.stop(t0 + dur + 0.1);
    o2.start(t0);
    o2.stop(t0 + dur + 0.1);
  }

  /// s = [gain, minDist, speed0, speed1, speed2, sync, age, kind]
  retune(s) {
    if (!this.on || this.ctx.state !== 'running' || !s || s.length < 8) return;
    const [gain, minD, s0, s1, s2, sync, age, kind] = s;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const tension = Math.max(0, Math.min(1, 1 - Math.min(minD, 1)));
    const meanSp = Math.min(1, (s0 + s1 + s2) / 3);

    // pad: slow chord cycle with long crossfades
    if (t >= this.chordTimer) {
      this.chordTimer = t + 22;
      this.chordIdx = (this.chordIdx + 1) % CHORDS.length;
      const toA = this.chordIdx % 2 === 0;
      this.padA.g.gain.setTargetAtTime(toA ? 0.10 : 0.0, t, 2.2);
      this.padB.g.gain.setTargetAtTime(toA ? 0.0 : 0.10, t, 2.2);
      const next = CHORDS[this.chordIdx];
      const grp = toA ? this.padA : this.padB;
      grp.oscs.forEach((o, i) => o.frequency.setTargetAtTime(next[i], t, 1.5));
    }
    this.padFilt.frequency.setTargetAtTime(500 + 900 * tension * tension, t, 0.8);
    this.subGain.gain.setTargetAtTime(0.10 * tension * tension, t, 0.5);

    // music-box plucks: physics drives density (pentatonic = never dissonant)
    if (t >= this.nextPluck) {
      const density = 3.2 - 2.2 * tension - 0.8 * meanSp;
      this.nextPluck = t + Math.max(0.5, density + Math.random() * 1.5);
      const note = PENTA[Math.floor(Math.random() * (tension > 0.6 ? PENTA.length : 6))];
      this.pluck(note, 0.09 + 0.04 * Math.random());
    }

    // fireflies: high sync snaps plucks to a soft beat
    if (kind === 5 && sync > 0.8) {
      if (t >= this.nextPluck - 0.3) this.nextPluck = t + 0.6;
    }

    // slot birth: gentle arpeggio
    if (age < 1.0 && this.lastAge > age + 1) {
      [0, 0.18, 0.36].forEach((w, i) => this.pluck(PENTA[[0, 2, 4][i]], 0.10, 2.6, w));
    }
    this.lastAge = age;
  }
}
