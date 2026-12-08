/*
 * A.EYE showcase - core decision logic (no DOM, no camera).
 * Mirrors the logic of the real control centre (aeye_laptop.py) so the phone demo
 * behaves like the real system: personal eye threshold, escalating states, vitals
 * limits, and the wristband's touch-gesture state machine.
 * Works in the browser (window.AEYECore) and in Node (module.exports) for testing.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.AEYECore = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const median = (arr) => {
    if (!arr.length) return null;
    const s = arr.slice().sort((a, b) => a - b);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  };
  const avg = (arr) => arr.reduce((a, b) => a + b, 0) / arr.length;

  const STATE = {
    INITIALISING: "INITIALISING", SEARCHING: "SEARCHING", NORMAL: "NORMAL",
    TIRED: "TIRED", DROWSY: "DROWSY", SLEEPING: "SLEEPING",
    LOOKING_AWAY: "LOOKING_AWAY", LOOKING_DOWN: "LOOKING_DOWN", NO_DRIVER: "NO_DRIVER"
  };

  const LEVELS = [
    { n: 0, name: "Normal",    band: "Silent" },
    { n: 1, name: "Attention", band: "Slow, gentle buzz" },
    { n: 2, name: "Warning",   band: "Medium buzz and vibration" },
    { n: 3, name: "Critical",  band: "Fast, strong buzz and vibration, plus cab alarm" },
    { n: 4, name: "Emergency", band: "Triple pulses until acknowledged" }
  ];

  /* ------------------------------------------------------------------ */
  /* Landmarks -> features                                               */
  /* ------------------------------------------------------------------ */
  const LEFT_EYE = [33, 160, 158, 133, 153, 144];
  const RIGHT_EYE = [363, 385, 387, 263, 373, 380];

  function dist(a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1]); }

  function earFrom(lm, ids, w, h) {
    const p = ids.map((i) => [lm[i].x * w, lm[i].y * h]);
    return (dist(p[1], p[5]) + dist(p[2], p[4])) / (2 * dist(p[0], p[3]) + 1e-6);
  }

  // Eye aspect ratio is exact (same formula as the real system). Yaw and pitch are
  // lightweight estimates from landmark geometry, calibrated against the driver's
  // neutral pose, so they are approximate.
  function featuresFromLandmarks(lm, w, h) {
    const ear = (earFrom(lm, LEFT_EYE, w, h) + earFrom(lm, RIGHT_EYE, w, h)) / 2;
    const noseX = lm[1].x * w, noseY = lm[1].y * h;
    const dL = Math.abs(noseX - lm[234].x * w);
    const dR = Math.abs(lm[454].x * w - noseX);
    const yawRaw = ((dR - dL) / (dR + dL + 1e-6)) * 70;
    const eyeMidY = ((lm[33].y + lm[263].y) / 2) * h;
    const chinY = lm[152].y * h;
    const pitchRaw = ((noseY - eyeMidY) / ((chinY - eyeMidY) + 1e-6)) * 140;
    return { ear, yawRaw, pitchRaw };
  }

  /* ------------------------------------------------------------------ */
  /* Driver state machine (eyes + head)                                  */
  /* ------------------------------------------------------------------ */
  class DriverSim {
    constructor(opts) {
      opts = opts || {};
      this.timeScale = opts.timeScale != null ? opts.timeScale : 1;
      this.calSeconds = opts.calSeconds != null ? opts.calSeconds : 3;
      this.reset();
    }

    reset() {
      this.state = STATE.INITIALISING;
      this.prevState = null;
      this.level = 0;
      this.faceFound = false;
      this.everSawFace = false;
      this.faceMissingStart = null;
      this.lastT = null;

      this.earHist = []; this.pitchHist = []; this.yawHist = [];
      this.ear = null; this.pitch = null; this.yaw = null;
      this.absPitch = 0; this.absYaw = 0;

      this.calibrating = true;
      this.calStart = null;
      this.cal = { ear: [], p: [], y: [] };
      this.anchor = null;
      this.basePitch = 0; this.baseYaw = 0;

      this.openSamples = []; this.blinkMin = []; this.blinkDur = [];
      this.frameIdx = 0;

      this.closedStart = null; this.closureMin = 1; this.closure = 0;
      this.blinks = 0; this.microsleeps = 0;
      this.blinkTimes = []; this.closedLog = [];
      this.lastEyeEvent = 0;
      this.awayStart = null; this.downStart = null;

      this.fatigue = 12; this.threshold = 0.2; this.perclos = 0; this.blinkRate = 0;
    }

    setTimeScale(s) { this.timeScale = s; }

    openLevel() {
      if (this.anchor == null) return null;
      if (this.openSamples.length >= 100) {
        return clamp(median(this.openSamples), 0.85 * this.anchor, 1.15 * this.anchor);
      }
      return this.anchor;
    }

    closedLevel() { return this.blinkMin.length >= 8 ? median(this.blinkMin) : null; }

    computeThreshold() {
      const o = this.openLevel();
      if (o == null) return 0.2;
      const c = this.closedLevel();
      const thr = (c == null || c >= o * 0.85) ? o * 0.72 : c + 0.5 * (o - c);
      return clamp(thr, o * 0.55, o * 0.80);
    }

    /** f = {face:boolean, ear, yawRaw, pitchRaw}; now in seconds. Returns events. */
    update(f, now) {
      const dt = this.lastT == null ? 0.033 : clamp(now - this.lastT, 0.001, 0.5);
      this.lastT = now;
      const ev = [];
      if (f.face) this._withFace(f, now, dt, ev); else this._noFace(now, dt, ev);
      this._rates(now);
      if (this.state !== this.prevState) {
        ev.push({ type: "state", state: this.state, level: this.level });
        this.prevState = this.state;
      }
      return ev;
    }

    _rates(now) {
      while (this.blinkTimes.length && now - this.blinkTimes[0] > 60) this.blinkTimes.shift();
      while (this.closedLog.length && now - this.closedLog[0][0] > 60) this.closedLog.shift();
      const win = clamp(now - (this.calStart == null ? now : this.calStart), 10, 60);
      this.blinkRate = this.blinkTimes.length / win * 60;
      this.perclos = this.calibrating ? 0 : this.closedLog.reduce((a, e) => a + e[1], 0) / win;
    }

    _withFace(f, now, dt, ev) {
      const ts = this.timeScale;
      this.frameIdx++;
      this.faceFound = true;
      this.everSawFace = true;
      this.faceMissingStart = null;

      this.earHist.push(f.ear); if (this.earHist.length > 3) this.earHist.shift();
      this.pitchHist.push(f.pitchRaw); if (this.pitchHist.length > 6) this.pitchHist.shift();
      this.yawHist.push(f.yawRaw); if (this.yawHist.length > 6) this.yawHist.shift();
      this.ear = avg(this.earHist);
      this.absPitch = avg(this.pitchHist);
      this.absYaw = avg(this.yawHist);

      if (this.calStart == null) { this.calStart = now; this.lastEyeEvent = now; }
      if (this.calibrating) {
        if (this.ear >= 0.15 && this.ear <= 0.5) {
          this.cal.ear.push(this.ear); this.cal.p.push(this.absPitch); this.cal.y.push(this.absYaw);
        }
        const el = now - this.calStart;
        if ((el >= this.calSeconds && this.cal.ear.length >= 20) || el >= this.calSeconds * 2.5) {
          this.anchor = clamp(median(this.cal.ear) != null ? median(this.cal.ear) : 0.3, 0.15, 0.45);
          this.basePitch = median(this.cal.p) || 0;
          this.baseYaw = median(this.cal.y) || 0;
          this.calibrating = false;
          this.lastEyeEvent = now;
          ev.push({ type: "calibrated", anchor: this.anchor });
        }
      }

      this.pitch = this.absPitch - this.basePitch;
      this.yaw = this.absYaw - this.baseYaw;
      this.threshold = this.computeThreshold();

      const calm = !this.calibrating && this.state === STATE.NORMAL;
      const trackable = Math.abs(this.yaw) <= 45;       // EAR is unreliable on a turned head
      const closed = trackable && this.ear < this.threshold;

      if (closed) {
        if (this.closedStart == null) { this.closedStart = now; this.closureMin = this.ear; }
        this.closureMin = Math.min(this.closureMin, this.ear);
        this.closure = now - this.closedStart;
        this.closedLog.push([now, dt]);
      } else {
        if (this.closedStart != null) {
          const d = now - this.closedStart;
          this.lastEyeEvent = now;
          if (d >= 0.08 && d <= 0.45) {
            this.blinks++; this.blinkTimes.push(now);
            if (calm) {
              this.blinkMin.push(this.closureMin); this.blinkDur.push(d);
              if (this.blinkMin.length > 60) this.blinkMin.shift();
              if (this.blinkDur.length > 120) this.blinkDur.shift();
            }
            ev.push({ type: "blink" });
          } else if (d > 0.45 && d < 3 * ts) {
            this.microsleeps++;
          }
          this.closedStart = null;
        }
        this.closure = 0;
        if (calm && trackable && this.frameIdx % 6 === 0 &&
            Math.abs(this.yaw) < 20 && Math.abs(this.pitch) < 15) {
          const o = this.openLevel();
          if (o != null && this.ear >= 0.85 * o) {
            this.openSamples.push(this.ear);
            if (this.openSamples.length > 1500) this.openSamples.shift();
          }
        }
      }

      // head direction
      if (Math.abs(this.yaw) > 20) { if (this.awayStart == null) this.awayStart = now; } else this.awayStart = null;
      if (this.pitch > 15) { if (this.downStart == null) this.downStart = now; } else this.downStart = null;
      const awayDur = this.awayStart != null ? now - this.awayStart : 0;
      const downDur = this.downStart != null ? now - this.downStart : 0;
      const lookDur = Math.max(awayDur, downDur);

      let target = 12;
      if (this.closure >= 6 * ts)        { this.state = STATE.SLEEPING; this.level = 3; target = 95; }
      else if (this.closure >= 3 * ts)   { this.state = STATE.DROWSY;   this.level = 2; target = 65; }
      else if (this.closure >= 1.5 * ts) { this.state = STATE.TIRED;    this.level = 1; target = 40; }
      else if (downDur >= 3 * ts || awayDur >= 3 * ts) {
        this.state = (downDur >= 3 * ts && downDur >= awayDur) ? STATE.LOOKING_DOWN : STATE.LOOKING_AWAY;
        if (lookDur >= 12 * ts)     { this.level = 3; target = 85; }
        else if (lookDur >= 6 * ts) { this.level = 2; target = 55; }
        else                        { this.level = 1; target = 33; }
      } else {
        this.state = this.calibrating ? STATE.INITIALISING : STATE.NORMAL;
        this.level = 0;
      }

      if (!this.calibrating) target = Math.min(100, target + 25 * clamp((this.perclos - 0.05) / 0.15, 0, 1));
      this._fatigue(target, dt);
    }

    _noFace(now, dt, ev) {
      this.faceFound = false;
      this.closedStart = null; this.closure = 0;
      this.awayStart = null; this.downStart = null;
      this.ear = this.pitch = this.yaw = null;

      if (!this.everSawFace) {                   // still waiting for the first face
        this.state = STATE.INITIALISING; this.level = 0; return;
      }
      if (this.faceMissingStart == null) this.faceMissingStart = now;
      const missing = now - this.faceMissingStart;
      let target;
      if (missing >= 5 * this.timeScale) { this.state = STATE.NO_DRIVER; this.level = 3; target = 100; }
      else { this.state = STATE.SEARCHING; this.level = 1; target = 30; }
      this._fatigue(target, dt);
    }

    _fatigue(target, dt) {
      const tau = target > this.fatigue ? 0.5 : 8;
      this.fatigue += (target - this.fatigue) * (1 - Math.exp(-dt / tau));
    }

    learning() {
      return {
        blinkSamples: Math.min(this.blinkMin.length, 8),
        openSamples: Math.min(this.openSamples.length, 100),
        personalised: this.blinkMin.length >= 8 && this.openSamples.length >= 100,
        closedLevel: this.closedLevel(),
        openLevel: this.openLevel()
      };
    }
  }

  /* ------------------------------------------------------------------ */
  /* Wristband vitals                                                    */
  /* ------------------------------------------------------------------ */
  class VitalsSim {
    constructor(opts) {
      opts = opts || {};
      this.timeScale = opts.timeScale != null ? opts.timeScale : 1;
      this.reset();
    }
    reset() {
      this.restSamples = []; this.lastSample = -1e9;
      this.badSince = null; this.devSince = null;
      this.alert = null; this.dev = null;
    }
    setTimeScale(s) { this.timeScale = s; }
    rest() { return this.restSamples.length >= 15 ? median(this.restSamples) : null; }

    /** inp = {worn, hr, spo2}; calm = driver state is NORMAL. */
    update(inp, now, calm) {
      const ts = this.timeScale;
      const out = { worn: !!inp.worn, hr: null, spo2: null, caption: "", rest: this.rest(), alert: null, dev: null, level: 0 };

      if (!inp.worn) {                           // no skin contact: nothing is trustworthy
        this.badSince = null; this.devSince = null; this.alert = null; this.dev = null;
        out.caption = "NO SKIN CONTACT";
        return out;
      }

      out.hr = Math.round(inp.hr); out.spo2 = Math.round(inp.spo2);

      // hard limits (never personalised)
      const bad = [];
      if (out.hr >= 150 || out.hr <= 40) bad.push("HEART RATE " + out.hr + " BPM");
      if (out.spo2 < 90) bad.push("SpO2 " + out.spo2 + "%");
      if (bad.length) {
        if (this.badSince == null) this.badSince = now;
        if (now - this.badSince >= 10 * ts) this.alert = bad.join(" / ");
      } else { this.badSince = null; this.alert = null; }

      // learn this driver's resting heart rate from calm samples
      if (calm && !bad.length && out.hr >= 45 && out.hr <= 130 && now - this.lastSample >= 1) {
        this.lastSample = now;
        this.restSamples.push(out.hr);
        if (this.restSamples.length > 900) this.restSamples.shift();
      }

      // soft warning: far from THIS driver's baseline
      const rest = this.rest();
      let cond = null;
      if (rest && !bad.length) {
        if (out.hr < rest * 0.70) cond = "HEART RATE " + out.hr + " IS 30%+ BELOW YOUR BASELINE (" + Math.round(rest) + ")";
        else if (out.hr > rest * 1.60 && calm) cond = "HEART RATE " + out.hr + " IS 60%+ ABOVE YOUR BASELINE (" + Math.round(rest) + ")";
      }
      if (cond) {
        if (this.devSince == null) this.devSince = now;
        if (now - this.devSince >= 8 * ts) this.dev = cond;
      } else { this.devSince = null; this.dev = null; }

      out.rest = rest; out.alert = this.alert; out.dev = this.dev;
      out.level = this.alert ? 2 : (this.dev ? 1 : 0);
      return out;
    }
  }

  /* ------------------------------------------------------------------ */
  /* Wristband touch switch: same gesture rules as the firmware           */
  /* ------------------------------------------------------------------ */
  class TapMachine {
    constructor() {
      this.HOLD = 2.0; this.GAP = 0.45; this.MIN = 0.04; this.MAXTAP = 0.7;
      this.pressed = false; this.holdFired = false;
      this.start = 0; this.clicks = 0; this.lastRelease = 0;
    }
    press(now) {
      if (this.pressed) return;
      this.pressed = true; this.holdFired = false; this.start = now;
    }
    release(now) {
      if (!this.pressed) return;
      this.pressed = false;
      if (this.holdFired) return;
      const d = now - this.start;
      if (d >= this.MIN && d <= this.MAXTAP) {
        if (this.clicks < 10) this.clicks++;
        this.lastRelease = now;
      } else {
        this.clicks = 0;                          // too short or too long to be a tap
      }
    }
    tick(now) {
      const out = [];
      if (this.pressed && !this.holdFired && now - this.start >= this.HOLD) {
        this.holdFired = true; this.clicks = 0;
        out.push({ type: "hold" });
      }
      if (!this.pressed && this.clicks > 0 && now - this.lastRelease >= this.GAP) {
        out.push({ type: "clicks", n: this.clicks });
        this.clicks = 0;
      }
      return out;
    }
    holdProgress(now) {
      if (this.holdFired) return 1;
      return this.pressed ? clamp((now - this.start) / this.HOLD, 0, 1) : 0;
    }
  }

  return { STATE, LEVELS, DriverSim, VitalsSim, TapMachine, featuresFromLandmarks, earFrom, clamp, median };
});
