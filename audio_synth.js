/**
 * Web Audio API procedural soundscape & SFX synthesizer.
 *
 * Requires zero external audio downloads, switching cleanly across Backrooms
 * levels (Level 0 fluorescent hum, Manila Room whispers, Level 1 warehouse HVAC
 * & blackouts, The Hub resonant tunnel & fans, Level 2 steam & rust pipes).
 *
 * Source: The Backrooms Wiki (Fandom) — https://backrooms.fandom.com/wiki/Backrooms_Wiki
 * License: CC-BY-SA-3.0 — https://creativecommons.org/licenses/by-sa/3.0/
 */

export class BackroomsAudio {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.underwaterFilter = null;
    this.ambientGain = null;
    this.sfxGain = null;
    this.activeNodes = [];
    this.currentLevelId = null;
    this.underwaterActive = false;
    this.l37WaterGain = null;
    this.l37DampFilter = null;
    this.muted = false;
    this.initialized = false;
  }

  init() {
    if (this.initialized) {
      if (this.ctx && this.ctx.state === "suspended") {
        this.ctx.resume().catch(() => {});
      }
      return true;
    }
    if (typeof window === "undefined") return false;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return false;

    this.ctx = new AudioCtx();
    this.underwaterFilter = this.ctx.createBiquadFilter();
    this.underwaterFilter.type = "lowpass";
    this.underwaterFilter.frequency.value = 20000;
    this.underwaterFilter.Q.value = 0.7;

    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = this.muted ? 0 : 0.45;
    this.underwaterFilter.connect(this.masterGain);
    this.masterGain.connect(this.ctx.destination);

    this.ambientGain = this.ctx.createGain();
    this.ambientGain.gain.value = 0.5;
    this.ambientGain.connect(this.underwaterFilter);

    this.sfxGain = this.ctx.createGain();
    this.sfxGain.gain.value = 0.75;
    this.sfxGain.connect(this.underwaterFilter);

    this.initialized = true;
    if (this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }
    return true;
  }

  setMuted(mute) {
    this.muted = Boolean(mute);
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(
        this.muted ? 0 : 0.45,
        this.ctx.currentTime,
        0.04
      );
    }
    return this.muted;
  }

  toggleMute() {
    return this.setMuted(!this.muted);
  }

  setUnderwater(active, depthM = 0) {
    const isSub = Boolean(active);
    this.underwaterActive = isSub;
    if (!this.underwaterFilter || !this.ctx) return;
    const t = this.ctx.currentTime;
    const clampedD = Math.max(0, Math.min(5.0, depthM));
    const targetHz = isSub ? Math.max(165, 360 - clampedD * 38) : 20000;
    this.underwaterFilter.frequency.setTargetAtTime(targetHz, t, isSub ? 0.12 : 0.16);
  }

  _createNoiseBuffer(seconds = 2) {
    const sr = this.ctx.sampleRate;
    const len = Math.floor(sr * seconds);
    const buffer = this.ctx.createBuffer(1, len, sr);
    const data = buffer.getChannelData(0);
    let lastOut = 0;
    for (let i = 0; i < len; i += 1) {
      const white = Math.random() * 2 - 1;
      lastOut = (lastOut + 0.04 * white) / 1.04;
      data[i] = lastOut * 2.5;
    }
    return buffer;
  }

  _stopAmbient() {
    for (const node of this.activeNodes) {
      try {
        if (typeof node.stop === "function") node.stop();
        node.disconnect();
      } catch {
        // ignore stopped nodes
      }
    }
    this.activeNodes = [];
  }

  setLevelAmbience(levelId) {
    if (!this.init()) return;
    if (this.currentLevelId === levelId && this.activeNodes.length > 0) return;

    this._stopAmbient();
    this.currentLevelId = levelId;
    const now = this.ctx.currentTime;

    if (levelId === "level_0") {
      // Intense fluorescent 60Hz/120Hz/180Hz hum-buzz with irregular flicker LFO
      const bp = this.ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.frequency.value = 210;
      bp.Q.value = 1.4;

      const bedGain = this.ctx.createGain();
      bedGain.gain.value = 0.22;
      bp.connect(bedGain);
      bedGain.connect(this.ambientGain);

      const lfo = this.ctx.createOscillator();
      const lfoGain = this.ctx.createGain();
      lfo.frequency.value = 7.3;
      lfoGain.gain.value = 0.045;
      lfo.connect(lfoGain);
      lfoGain.connect(bedGain.gain);
      lfo.start(now);

      for (const [freq, type, amp] of [
        [60, "sawtooth", 0.45],
        [120, "triangle", 0.35],
        [180, "sawtooth", 0.2],
      ]) {
        const osc = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        osc.type = type;
        osc.frequency.value = freq;
        g.gain.value = amp;
        osc.connect(g);
        g.connect(bp);
        osc.start(now);
        this.activeNodes.push(osc, g);
      }
      this.activeNodes.push(lfo, lfoGain, bp, bedGain);
    } else if (levelId === "manila_room") {
      // Subdued Level 0 fluorescent hum bed + warm orange lamp + faint wall whispers
      const humBp = this.ctx.createBiquadFilter();
      humBp.type = "bandpass";
      humBp.frequency.value = 195;
      humBp.Q.value = 1.6;
      const humBed = this.ctx.createGain();
      humBed.gain.value = 0.085;
      humBp.connect(humBed);
      humBed.connect(this.ambientGain);
      for (const [freq, type, amp] of [
        [60, "sawtooth", 0.36],
        [120, "triangle", 0.28],
      ]) {
        const osc = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        osc.type = type;
        osc.frequency.value = freq;
        g.gain.value = amp;
        osc.connect(g);
        g.connect(humBp);
        osc.start(now);
        this.activeNodes.push(osc, g);
      }

      const noise = this.ctx.createBufferSource();
      noise.buffer = this._createNoiseBuffer(3);
      noise.loop = true;
      const bp = this.ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.frequency.value = 950;
      bp.Q.value = 3.5;
      const ng = this.ctx.createGain();
      ng.gain.value = 0.115;
      noise.connect(bp);
      bp.connect(ng);
      ng.connect(this.ambientGain);
      noise.start(now);

      this.activeNodes.push(humBp, humBed, noise, bp, ng);
    } else if (levelId === "level_1") {
      // Warehouse deep concrete HVAC drone + damp air hiss
      const osc = this.ctx.createOscillator();
      osc.type = "triangle";
      osc.frequency.value = 46;
      const lp = this.ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = 160;
      const g = this.ctx.createGain();
      g.gain.value = 0.25;
      osc.connect(lp);
      lp.connect(g);
      g.connect(this.ambientGain);
      osc.start(now);

      const noise = this.ctx.createBufferSource();
      noise.buffer = this._createNoiseBuffer(3);
      noise.loop = true;
      const nLp = this.ctx.createBiquadFilter();
      nLp.type = "lowpass";
      nLp.frequency.value = 380;
      const ng = this.ctx.createGain();
      ng.gain.value = 0.16;
      noise.connect(nLp);
      nLp.connect(ng);
      ng.connect(this.ambientGain);
      noise.start(now);

      this.activeNodes.push(osc, lp, g, noise, nLp, ng);
    } else if (levelId === "the_hub") {
      // Subterranean resonant hum with pitch drift + cooling fan grid wind
      const osc = this.ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.value = 72;
      const driftLfo = this.ctx.createOscillator();
      driftLfo.frequency.value = 0.08;
      const driftAmt = this.ctx.createGain();
      driftAmt.gain.value = 6.0;
      driftLfo.connect(driftAmt);
      driftAmt.connect(osc.frequency);

      const g = this.ctx.createGain();
      g.gain.value = 0.22;
      osc.connect(g);
      g.connect(this.ambientGain);
      osc.start(now);
      driftLfo.start(now);

      const fan = this.ctx.createBufferSource();
      fan.buffer = this._createNoiseBuffer(2.5);
      fan.loop = true;
      const fanBp = this.ctx.createBiquadFilter();
      fanBp.type = "bandpass";
      fanBp.frequency.value = 280;
      fanBp.Q.value = 0.9;
      const fg = this.ctx.createGain();
      fg.gain.value = 0.2;
      fan.connect(fanBp);
      fanBp.connect(fg);
      fg.connect(this.ambientGain);
      fan.start(now);

      this.activeNodes.push(osc, driftLfo, driftAmt, g, fan, fanBp, fg);
    } else if (levelId === "level_2") {
      // Utility pipe resonance + pressurized steam hiss
      const osc = this.ctx.createOscillator();
      osc.type = "sawtooth";
      osc.frequency.value = 92;
      const lp = this.ctx.createBiquadFilter();
      lp.type = "bandpass";
      lp.frequency.value = 185;
      lp.Q.value = 2.8;
      const g = this.ctx.createGain();
      g.gain.value = 0.18;
      osc.connect(lp);
      lp.connect(g);
      g.connect(this.ambientGain);
      osc.start(now);

      const steam = this.ctx.createBufferSource();
      steam.buffer = this._createNoiseBuffer(2);
      steam.loop = true;
      const hp = this.ctx.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.value = 1800;
      const sg = this.ctx.createGain();
      sg.gain.value = 0.065;
      steam.connect(hp);
      hp.connect(sg);
      sg.connect(this.ambientGain);
      steam.start(now);

      this.activeNodes.push(osc, lp, g, steam, hp, sg);
    } else if (levelId === "level_3") {
      // Heavy 50Hz/100Hz transformer hum + modulated electrical crackle + steam hiss
      for (const [freq, type, amp] of [
        [50, "sawtooth", 0.22],
        [100, "triangle", 0.14],
      ]) {
        const osc = this.ctx.createOscillator();
        const lp = this.ctx.createBiquadFilter();
        const g = this.ctx.createGain();
        osc.type = type;
        osc.frequency.value = freq;
        lp.type = "lowpass";
        lp.frequency.value = 240;
        g.gain.value = amp;
        osc.connect(lp);
        lp.connect(g);
        g.connect(this.ambientGain);
        osc.start(now);
        this.activeNodes.push(osc, lp, g);
      }
      const crackle = this.ctx.createBufferSource();
      crackle.buffer = this._createNoiseBuffer(2.5);
      crackle.loop = true;
      const bp = this.ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.frequency.value = 1450;
      bp.Q.value = 2.6;
      const cg = this.ctx.createGain();
      cg.gain.value = 0.08;
      crackle.connect(bp);
      bp.connect(cg);
      cg.connect(this.ambientGain);
      crackle.start(now);
      this.activeNodes.push(crackle, bp, cg);
    } else if (levelId === "level_4") {
      // Tranquil rain pattering against office windows + soft distant pipe rumble
      const rain = this.ctx.createBufferSource();
      rain.buffer = this._createNoiseBuffer(3);
      rain.loop = true;
      const bp = this.ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.frequency.value = 1250;
      bp.Q.value = 0.7;
      const rg = this.ctx.createGain();
      rg.gain.value = 0.22;
      const lfo = this.ctx.createOscillator();
      lfo.frequency.value = 0.14;
      const lg = this.ctx.createGain();
      lg.gain.value = 0.04;
      lfo.connect(lg);
      lg.connect(rg.gain);
      rain.connect(bp);
      bp.connect(rg);
      rg.connect(this.ambientGain);
      rain.start(now);
      lfo.start(now);

      const pipe = this.ctx.createOscillator();
      pipe.type = "sine";
      pipe.frequency.value = 58;
      const pg = this.ctx.createGain();
      pg.gain.value = 0.06;
      pipe.connect(pg);
      pg.connect(this.ambientGain);
      pipe.start(now);
      this.activeNodes.push(rain, bp, rg, lfo, lg, pipe, pg);
    } else if (levelId === "level_11") {
      // Desolate urban canyon wind + subtle structural concrete/metal groan
      const wind = this.ctx.createBufferSource();
      wind.buffer = this._createNoiseBuffer(3);
      wind.loop = true;
      const bp = this.ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.frequency.value = 340;
      bp.Q.value = 1.6;
      const sweep = this.ctx.createOscillator();
      sweep.frequency.value = 0.09;
      const swg = this.ctx.createGain();
      swg.gain.value = 110;
      sweep.connect(swg);
      swg.connect(bp.frequency);
      const wg = this.ctx.createGain();
      wg.gain.value = 0.22;
      wind.connect(bp);
      bp.connect(wg);
      wg.connect(this.ambientGain);
      wind.start(now);
      sweep.start(now);

      const groan = this.ctx.createOscillator();
      groan.type = "triangle";
      groan.frequency.value = 41;
      const gg = this.ctx.createGain();
      gg.gain.value = 0.08;
      groan.connect(gg);
      gg.connect(this.ambientGain);
      groan.start(now);
      this.activeNodes.push(wind, bp, sweep, swg, wg, groan, gg);
    } else if (levelId === "level_37") {
      // Canonical Poolrooms acoustics: dampened/muted water lapping alternating calm vs obtrusive, zero booming cavern echo
      const water = this.ctx.createBufferSource();
      water.buffer = this._createNoiseBuffer(3);
      water.loop = true;
      const lp = this.ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = 460;
      const lfo = this.ctx.createOscillator();
      lfo.frequency.value = 0.16;
      const lfoG = this.ctx.createGain();
      lfoG.gain.value = 170;
      lfo.connect(lfoG);
      lfoG.connect(lp.frequency);
      const wg = this.ctx.createGain();
      wg.gain.value = 0.18;
      // Slow tidal calm-vs-obtrusive amplitude modulation per Wiki description
      const ampLfo = this.ctx.createOscillator();
      ampLfo.frequency.value = 0.08;
      const ampLfoG = this.ctx.createGain();
      ampLfoG.gain.value = 0.075;
      ampLfo.connect(ampLfoG);
      ampLfoG.connect(wg.gain);
      const damp = this.ctx.createBiquadFilter();
      damp.type = "lowpass";
      damp.frequency.value = 2600;
      damp.Q.value = 0.55;
      water.connect(lp);
      lp.connect(damp);
      damp.connect(wg);
      wg.connect(this.ambientGain);
      water.start(now);
      lfo.start(now);
      ampLfo.start(now);

      const res = this.ctx.createOscillator();
      res.type = "sine";
      res.frequency.value = 78;
      const rg = this.ctx.createGain();
      rg.gain.value = 0.042;
      res.connect(rg);
      rg.connect(this.ambientGain);
      res.start(now);
      this.l37WaterGain = wg;
      this.l37DampFilter = damp;
      this.activeNodes.push(water, lp, lfo, lfoG, ampLfo, ampLfoG, damp, wg, res, rg);
    } else if (levelId === "level_178_eta") {
      // Gentle courtyard Almond Water stream trickle + soft tranquil Japanese pentatonic flute drone
      const stream = this.ctx.createBufferSource();
      stream.buffer = this._createNoiseBuffer(3);
      stream.loop = true;
      const bp = this.ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.frequency.value = 1350;
      bp.Q.value = 1.2;
      const sg = this.ctx.createGain();
      sg.gain.value = 0.14;
      stream.connect(bp);
      bp.connect(sg);
      sg.connect(this.ambientGain);
      stream.start(now);
      this.activeNodes.push(stream, bp, sg);

      for (const [freq, amp] of [
        [293.66, 0.028], // D4
        [329.63, 0.020], // E4
        [392.0, 0.022],  // G4
        [440.0, 0.018],  // A4
      ]) {
        const osc = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        osc.type = "sine";
        osc.frequency.value = freq;
        g.gain.value = amp;
        osc.connect(g);
        g.connect(this.ambientGain);
        osc.start(now);
        this.activeNodes.push(osc, g);
      }
    } else if (levelId === "level_3999") {
      // Dreamy nostalgic neon synth-pad chord (C4/E4/G4/B4/D5) with gentle shimmer LFO
      const padGain = this.ctx.createGain();
      padGain.gain.value = 0.09;
      padGain.connect(this.ambientGain);
      const lfo = this.ctx.createOscillator();
      lfo.frequency.value = 0.18;
      const lfoG = this.ctx.createGain();
      lfoG.gain.value = 0.025;
      lfo.connect(lfoG);
      lfoG.connect(padGain.gain);
      lfo.start(now);
      this.activeNodes.push(padGain, lfo, lfoG);

      for (const [freq, type, amp] of [
        [261.63, "sine", 0.28],
        [329.63, "triangle", 0.20],
        [392.0, "sine", 0.22],
        [493.88, "sine", 0.14],
        [587.33, "sine", 0.10],
      ]) {
        const osc = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        osc.type = type;
        osc.frequency.value = freq;
        g.gain.value = amp;
        osc.connect(g);
        g.connect(padGain);
        osc.start(now);
        this.activeNodes.push(osc, g);
      }
    } else if (levelId === "level_188") {
      // Enclosed airport-hotel atrium stillness: ultra-quiet low HVAC airflow + faint duct hum
      const hvac = this.ctx.createBufferSource();
      hvac.buffer = this._createNoiseBuffer(4);
      hvac.loop = true;
      const lp = this.ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = 180;
      const hg = this.ctx.createGain();
      hg.gain.value = 0.06;
      hvac.connect(lp);
      lp.connect(hg);
      hg.connect(this.ambientGain);
      hvac.start(now);
      this.activeNodes.push(hvac, lp, hg);

      for (const [freq, amp] of [[92, 0.009], [138, 0.007]]) {
        const osc = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        osc.type = "sine";
        osc.frequency.value = freq;
        g.gain.value = amp;
        osc.connect(g);
        g.connect(this.ambientGain);
        osc.start(now);
        this.activeNodes.push(osc, g);
      }
    }
  }

  setL37AcousticZone(inDarkEnclosed = false) {
    if (!this.ctx || !this.l37DampFilter || !this.l37WaterGain) return;
    const t = this.ctx.currentTime;
    // Canonical sudden dampening in dark enclosed corridors vs gently open sunlit pools
    this.l37DampFilter.frequency.setTargetAtTime(inDarkEnclosed ? 640 : 2600, t, 0.35);
    this.l37WaterGain.gain.setTargetAtTime(inDarkEnclosed ? 0.11 : 0.19, t, 0.35);
  }

  playFootstep(levelId = "level_0", isWet = true) {
    if (!this.init() || this.muted) return;
    if (levelId === "level_37") {
      if (isWet) {
        this.playPuddleSplash();
        return;
      }
      // Dry glazed ceramic tile tap on upper galleries, bridges, ledges & spiral stairs (dampened)
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const lp = this.ctx.createBiquadFilter();
      const g = this.ctx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(165 + Math.random() * 28, now);
      osc.frequency.exponentialRampToValueAtTime(42, now + 0.055);
      lp.type = "lowpass";
      lp.frequency.value = 920;
      g.gain.setValueAtTime(0.11, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.065);
      osc.connect(lp);
      lp.connect(g);
      g.connect(this.sfxGain);
      osc.start(now);
      osc.stop(now + 0.075);
      return;
    }
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    const isHardSurface =
      levelId === "level_1" ||
      levelId === "the_hub" ||
      levelId === "level_2" ||
      levelId === "level_3" ||
      levelId === "level_11" ||
      levelId === "level_3999";

    osc.type = isHardSurface ? "triangle" : "sine";
    const baseFreq = isHardSurface ? 135 + Math.random() * 25 : 78 + Math.random() * 14;
    osc.frequency.setValueAtTime(baseFreq, now);
    osc.frequency.exponentialRampToValueAtTime(34, now + 0.08);

    g.gain.setValueAtTime(isHardSurface ? 0.14 : 0.09, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.09);

    osc.connect(g);
    g.connect(this.sfxGain);
    osc.start(now);
    osc.stop(now + 0.1);
  }

  playFlashlightClick(on) {
    if (!this.init() || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = "square";
    osc.frequency.setValueAtTime(on ? 1150 : 780, now);
    osc.frequency.exponentialRampToValueAtTime(on ? 1680 : 420, now + 0.035);
    g.gain.setValueAtTime(0.16, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.045);
    osc.connect(g);
    g.connect(this.sfxGain);
    osc.start(now);
    osc.stop(now + 0.05);
  }

  playNoclipGlitch() {
    if (!this.init() || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(420, now);
    osc.frequency.linearRampToValueAtTime(65, now + 0.14);
    osc.frequency.linearRampToValueAtTime(880, now + 0.28);
    osc.frequency.exponentialRampToValueAtTime(42, now + 0.55);

    g.gain.setValueAtTime(0.28, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.56);

    osc.connect(g);
    g.connect(this.sfxGain);
    osc.start(now);
    osc.stop(now + 0.58);
  }

  playDoorTransition() {
    if (!this.init() || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(220, now);
    osc.frequency.exponentialRampToValueAtTime(95, now + 0.22);
    g.gain.setValueAtTime(0.24, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.25);
    osc.connect(g);
    g.connect(this.sfxGain);
    osc.start(now);
    osc.stop(now + 0.26);
  }

  playBlackout(isDark) {
    if (!this.init()) return;
    const now = this.ctx.currentTime;
    if (this.ambientGain) {
      this.ambientGain.gain.setTargetAtTime(isDark ? 0.1 : 0.5, now, 0.08);
    }
    if (this.muted) return;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(isDark ? 180 : 90, now);
    osc.frequency.exponentialRampToValueAtTime(isDark ? 36 : 240, now + 0.25);
    g.gain.setValueAtTime(0.22, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
    osc.connect(g);
    g.connect(this.sfxGain);
    osc.start(now);
    osc.stop(now + 0.3);
  }

  playKeyPickup() {
    if (!this.init() || this.muted) return;
    const now = this.ctx.currentTime;
    for (const [idx, freq] of [587.33, 880, 1174.66].entries()) {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now + idx * 0.07);
      g.gain.setValueAtTime(0.18, now + idx * 0.07);
      g.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.07 + 0.26);
      osc.connect(g);
      g.connect(this.sfxGain);
      osc.start(now + idx * 0.07);
      osc.stop(now + idx * 0.07 + 0.28);
    }
  }

  playJump() {
    if (!this.init() || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(95, now);
    osc.frequency.exponentialRampToValueAtTime(55, now + 0.07);
    g.gain.setValueAtTime(0.11, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.075);
    osc.connect(g);
    g.connect(this.sfxGain);
    osc.start(now);
    osc.stop(now + 0.08);
  }

  playLand(levelId = "level_0") {
    if (!this.init() || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    const isHardSurface =
      levelId === "level_1" ||
      levelId === "the_hub" ||
      levelId === "level_2" ||
      levelId === "level_3" ||
      levelId === "level_11" ||
      levelId === "level_37" ||
      levelId === "level_3999";
    osc.type = isHardSurface ? "triangle" : "sine";
    osc.frequency.setValueAtTime(isHardSurface ? 115 : 70, now);
    osc.frequency.exponentialRampToValueAtTime(28, now + 0.11);
    g.gain.setValueAtTime(isHardSurface ? 0.19 : 0.14, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
    osc.connect(g);
    g.connect(this.sfxGain);
    osc.start(now);
    osc.stop(now + 0.13);
  }

  playPuddleSplash() {
    if (!this.init() || this.muted) return;
    const now = this.ctx.currentTime;
    const noise = this.ctx.createBufferSource();
    noise.buffer = this._createNoiseBuffer(0.35);
    const bp = this.ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.setValueAtTime(920, now);
    bp.frequency.exponentialRampToValueAtTime(340, now + 0.16);
    bp.Q.value = 1.8;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.24, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    noise.connect(bp);
    bp.connect(g);
    g.connect(this.sfxGain);
    noise.start(now);
    noise.stop(now + 0.2);
  }

  playTremor() {
    if (!this.init() || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(48, now);
    osc.frequency.linearRampToValueAtTime(34, now + 2.1);

    const rumble = this.ctx.createBufferSource();
    rumble.buffer = this._createNoiseBuffer(2.3);
    const lp = this.ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 95;

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.01, now);
    g.gain.linearRampToValueAtTime(0.34, now + 0.35);
    g.gain.exponentialRampToValueAtTime(0.002, now + 2.2);

    osc.connect(lp);
    rumble.connect(lp);
    lp.connect(g);
    g.connect(this.sfxGain);
    osc.start(now);
    rumble.start(now);
    osc.stop(now + 2.25);
    rumble.stop(now + 2.25);
  }

  playSpatialShiftHum() {
    if (!this.init() || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(58, now);
    osc.frequency.linearRampToValueAtTime(62, now + 0.42);

    const bp = this.ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.setValueAtTime(160, now);
    bp.frequency.linearRampToValueAtTime(110, now + 0.44);
    bp.Q.value = 1.8;

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.002, now);
    g.gain.linearRampToValueAtTime(0.075, now + 0.14);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.45);

    osc.connect(bp);
    bp.connect(g);
    g.connect(this.sfxGain);
    osc.start(now);
    osc.stop(now + 0.46);
  }

  playWaterDrip() {
    if (!this.init() || this.muted) return;
    const now = this.ctx.currentTime;
    const base = 1150 + Math.random() * 520;
    for (const [offset, gainVal] of [[0, 0.10], [0.22, 0.032]]) {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(base, now + offset);
      osc.frequency.exponentialRampToValueAtTime(base * 1.48, now + offset + 0.055);
      g.gain.setValueAtTime(gainVal, now + offset);
      g.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.09);
      osc.connect(g);
      g.connect(this.sfxGain);
      osc.start(now + offset);
      osc.stop(now + offset + 0.1);
    }
  }

  playMetalScrape() {
    if (!this.init() || this.muted) return;
    const now = this.ctx.currentTime;
    const noise = this.ctx.createBufferSource();
    noise.buffer = this._createNoiseBuffer(0.24);
    const bp = this.ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.setValueAtTime(1650, now);
    bp.frequency.exponentialRampToValueAtTime(620, now + 0.18);
    bp.Q.value = 3.2;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.22, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.2);
    noise.connect(bp);
    bp.connect(g);
    g.connect(this.sfxGain);
    noise.start(now);
    noise.stop(now + 0.22);
  }

  playPipeClank() {
    if (!this.init() || this.muted) return;
    const now = this.ctx.currentTime;
    const base = 240 + Math.random() * 140;
    for (const [ratio, gainVal, dur] of [[1.0, 0.13, 0.36], [2.42, 0.07, 0.24], [3.85, 0.035, 0.16]]) {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(base * ratio, now);
      osc.frequency.exponentialRampToValueAtTime(base * ratio * 0.94, now + dur);
      g.gain.setValueAtTime(gainVal, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + dur);
      osc.connect(g);
      g.connect(this.sfxGain);
      osc.start(now);
      osc.stop(now + dur + 0.02);
    }
  }

  playSteamBurst() {
    if (!this.init() || this.muted) return;
    const now = this.ctx.currentTime;
    const noise = this.ctx.createBufferSource();
    noise.buffer = this._createNoiseBuffer(0.7);
    const hp = this.ctx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = 1950;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.002, now);
    g.gain.linearRampToValueAtTime(0.095, now + 0.08);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.62);
    noise.connect(hp);
    hp.connect(g);
    g.connect(this.sfxGain);
    noise.start(now);
    noise.stop(now + 0.65);
  }

  playGlassKnock() {
    if (!this.init() || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(340, now);
    osc.frequency.exponentialRampToValueAtTime(145, now + 0.09);
    g.gain.setValueAtTime(0.16, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
    osc.connect(g);
    g.connect(this.sfxGain);
    osc.start(now);
    osc.stop(now + 0.12);
  }

  playElevatorChime() {
    if (!this.init() || this.muted) return;
    const now = this.ctx.currentTime;
    for (const [offset, freq] of [[0, 659.25], [0.16, 880.0]]) {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now + offset);
      g.gain.setValueAtTime(0.001, now + offset);
      g.gain.linearRampToValueAtTime(0.14, now + offset + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.55);
      osc.connect(g);
      g.connect(this.sfxGain);
      osc.start(now + offset);
      osc.stop(now + offset + 0.58);
    }
  }

  playKeyPickup() {
    if (!this.init() || this.muted) return;
    const now = this.ctx.currentTime;
    for (const [offset, freq] of [[0, 1480], [0.055, 2217]]) {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(freq, now + offset);
      g.gain.setValueAtTime(0.09, now + offset);
      g.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.18);
      osc.connect(g);
      g.connect(this.sfxGain);
      osc.start(now + offset);
      osc.stop(now + offset + 0.2);
    }
  }

  playNatatoriumTransition() {
    if (!this.init() || this.muted) return;
    const now = this.ctx.currentTime;
    const noise = this.ctx.createBufferSource();
    noise.buffer = this._createNoiseBuffer(1.1);
    const bp = this.ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.setValueAtTime(220, now);
    bp.frequency.exponentialRampToValueAtTime(860, now + 0.45);
    bp.frequency.exponentialRampToValueAtTime(320, now + 1.0);
    bp.Q.value = 1.4;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.002, now);
    g.gain.linearRampToValueAtTime(0.18, now + 0.22);
    g.gain.exponentialRampToValueAtTime(0.001, now + 1.08);
    noise.connect(bp);
    bp.connect(g);
    g.connect(this.sfxGain);
    noise.start(now);
    noise.stop(now + 1.1);
  }
}
