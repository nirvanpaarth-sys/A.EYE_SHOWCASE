/*
 * A.EYE phone simulator. The camera feed is tracked with MediaPipe in the browser; the
 * decision logic (js/sim-core.js) is the same as the real control centre's.
 * Nothing is uploaded: all processing happens on the device.
 */
(function () {
  "use strict";
  const C = window.AEYECore;
  const CFG = window.AEYE_CONFIG;
  const $ = (id) => document.getElementById(id);
  const nowSec = () => performance.now() / 1000;
  const abs = (p) => new URL(p, document.baseURI).href;

  let ts = CFG.timeScaleDefault != null ? CFG.timeScaleDefault : 0.5;
  const driver = new C.DriverSim({ timeScale: ts });
  const vitals = new C.VitalsSim({ timeScale: ts });
  const taps = new C.TapMachine();

  let mode = "off";                 // off | camera | manual
  let landmarker = null, stream = null, lastVT = -1;
  const manual = { eyes: false, away: false, down: false, noface: false };
  let nextBlink = 0, blinkUntil = 0;
  let emergency = false, emergencySince = 0, trainStopUntil = 0;
  let lastVitals = { worn: true, hr: 72, spo2: 97, caption: "", rest: null, alert: null, dev: null, level: 0 };
  let curLevel = 0, lastUi = 0;
  const PAGES = ["Main", "System", "Profile"];
  let page = 0;

  const video = $("video"), overlay = $("overlay"), octx = overlay.getContext("2d");

  /* ---------------- alerts: sound, vibration, flash ---------------- */
  const Feedback = (function () {
    let ctx = null, timer = null, level = 0, soundOn = true, vibOn = true;
    const PAT = {
      1: { f: 900, on: 150, period: 2000, vib: [150] },
      2: { f: 1200, on: 150, period: 1000, vib: [150] },
      3: { f: 1600, on: 150, period: 500, vib: [150] },
      4: { f: 2000, on: 120, period: 820, vib: [120, 100, 120, 100, 120] }
    };
    function ensure() {
      if (!ctx) { const AC = window.AudioContext || window.webkitAudioContext; if (AC) ctx = new AC(); }
      if (ctx && ctx.state === "suspended") ctx.resume();
    }
    function beep(freq, ms) {
      if (!soundOn || !ctx) return;
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = "square"; o.frequency.value = freq; g.gain.value = 0.05;
      o.connect(g); g.connect(ctx.destination);
      o.start(); o.stop(ctx.currentTime + ms / 1000);
    }
    function pulse() {
      const p = PAT[level]; if (!p) return;
      if (level === 4) [0, 220, 440].forEach((d) => setTimeout(() => beep(p.f, p.on), d)); else beep(p.f, p.on);
      if (vibOn && navigator.vibrate) navigator.vibrate(p.vib);
    }
    return {
      ensure,
      setLevel(l) {
        if (l === level) return;
        level = l;
        clearInterval(timer); timer = null;
        if (navigator.vibrate) navigator.vibrate(0);
        if (l > 0) { pulse(); timer = setInterval(pulse, PAT[l].period); }
      },
      once(f, ms) { ensure(); beep(f, ms); },
      setSound(v) { soundOn = v; },
      setVibrate(v) { vibOn = v; if (!v && navigator.vibrate) navigator.vibrate(0); }
    };
  })();

  /* ---------------- small UI helpers ---------------- */
  function toast(msg) {
    const t = $("toast"); t.textContent = msg; t.classList.add("on");
    clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove("on"), 2600);
  }
  function stageMsg(msg) {
    const m = $("stageMsg"); m.textContent = msg; m.style.display = msg ? "flex" : "none";
  }
  function log(text) {
    const ul = $("log"), li = document.createElement("li");
    const d = new Date(), pad = (n) => String(n).padStart(2, "0");
    li.innerHTML = "<time>" + pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds()) + "</time>";
    li.appendChild(document.createTextNode(" " + text));
    ul.insertBefore(li, ul.firstChild);
    while (ul.children.length > 8) ul.removeChild(ul.lastChild);
  }

  const STATE_TEXT = {
    INITIALISING: ["Learning your eyes", "Look at the camera and keep a natural expression"],
    SEARCHING: ["Looking for your face", "Face the camera"],
    NORMAL: ["Alert", "Eyes open, face found"],
    TIRED: ["Tired", "Eyes closed longer than a normal blink"],
    DROWSY: ["Drowsy", "Eyes closed for an extended time"],
    SLEEPING: ["Eyes closed too long", "Critical: cab alarm would sound"],
    LOOKING_AWAY: ["Looking away", "Head turned away from the road"],
    LOOKING_DOWN: ["Looking down", "Head dropped away from the road"],
    NO_DRIVER: ["No driver", "No face for several seconds: critical"]
  };

  /* ---------------- gestures ---------------- */
  function nextPage() {
    page = (page + 1) % PAGES.length;
    $("pagePill").textContent = "Dashboard page: " + PAGES[page];
    log("1 tap: dashboard page is now " + PAGES[page]);
  }
  function triggerEmergency() {
    if (emergency) return;
    emergency = true; emergencySince = nowSec();
    $("emergency").hidden = false;
    log("2 taps: EMERGENCY raised");
    Feedback.ensure();
  }
  function acknowledge() {
    if (!emergency) { toast("Nothing to acknowledge"); return; }
    emergency = false; $("emergency").hidden = true;
    log("Emergency acknowledged (held 2 s)");
    Feedback.once(1400, 120);
  }
  function onGesture(g) {
    if (g.type === "hold") { acknowledge(); return; }
    if (emergency) return;
    if (g.n === 1) nextPage();
    else if (g.n === 2) triggerEmergency();
    else if (g.n === 3) { trainStopUntil = nowSec() + 6; log("3 taps: train-stop request sent (demo only, nothing is controlled)"); }
    else toast(g.n + " taps: not assigned, ignored");
  }
  function bindPad(el) {
    const down = (e) => { e.preventDefault(); Feedback.ensure(); taps.press(nowSec()); el.classList.add("down"); };
    const up = () => { taps.release(nowSec()); el.classList.remove("down"); };
    el.addEventListener("pointerdown", down);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
    el.addEventListener("pointerleave", () => { if (taps.pressed) up(); });
    el.addEventListener("contextmenu", (e) => e.preventDefault());
  }

  /* ---------------- camera + face tracking ---------------- */
  async function loadLandmarker() {
    if (landmarker) return;
    const vision = await import(abs(CFG.mediapipe.bundle));
    const fileset = await vision.FilesetResolver.forVisionTasks(abs(CFG.mediapipe.wasm));
    const make = (delegate) => vision.FaceLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: abs(CFG.mediapipe.model), delegate: delegate },
      runningMode: "VIDEO", numFaces: 1,
      minFaceDetectionConfidence: 0.5, minFacePresenceConfidence: 0.5, minTrackingConfidence: 0.5
    });
    try { landmarker = await make("GPU"); } catch (e) { landmarker = await make("CPU"); }
  }

  function stopStream() {
    if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; }
    video.srcObject = null;
  }

  function resetAll() {
    driver.reset(); vitals.reset();
    emergency = false; $("emergency").hidden = true; trainStopUntil = 0;
    $("log").innerHTML = "";
  }

  async function startCamera() {
    Feedback.ensure();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      stageMsg("This browser cannot open a camera here. Try manual mode."); return;
    }
    stageMsg("Starting camera...");
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } }, audio: false });
    } catch (e) {
      stageMsg("Camera blocked. Allow it in your browser settings, or use manual mode."); return;
    }
    video.srcObject = stream;
    try { await video.play(); } catch (_) {}
    stageMsg("Loading the face tracker...");
    try { await loadLandmarker(); }
    catch (e) {
      console.error(e);
      stopStream();
      stageMsg("Could not load the face tracker (check your connection). Manual mode still works.");
      return;
    }
    mode = "camera"; resetAll(); stageMsg("");
    $("manualPad").hidden = true;
    document.body.classList.add("running");
    log("Camera started. Calibrating your eyes...");
    $("try").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function startManual() {
    Feedback.ensure();
    stopStream(); mode = "manual"; resetAll();
    stageMsg("Manual mode: no camera in use");
    $("manualPad").hidden = false;
    document.body.classList.add("running");
    log("Manual mode started");
    nextBlink = nowSec() + 2;
    $("try").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function drawOverlay(lm) {
    const w = video.videoWidth, h = video.videoHeight;
    if (!w) return;
    if (overlay.width !== w) { overlay.width = w; overlay.height = h; }
    octx.clearRect(0, 0, w, h);
    const col = ["#7fc79b", "#6fb4d8", "#e8b04f", "#e8795a", "#ec5b4c"][curLevel] || "#7fc79b";
    octx.strokeStyle = col; octx.lineWidth = 2;
    [C.LEFT_EYE, C.RIGHT_EYE].forEach((ids) => {
      octx.beginPath();
      ids.forEach((i, k) => { const x = lm[i].x * w, y = lm[i].y * h; if (k) octx.lineTo(x, y); else octx.moveTo(x, y); });
      octx.closePath(); octx.stroke();
    });
    octx.fillStyle = col;
    for (let i = 0; i < lm.length; i += 7) octx.fillRect(lm[i].x * w - 1, lm[i].y * h - 1, 2, 2);
  }
  function clearOverlay() { octx.clearRect(0, 0, overlay.width, overlay.height); }

  /* ---------------- per-frame feed ---------------- */
  function feed(f, now) {
    const events = driver.update(f, now);
    events.forEach((e) => {
      if (e.type === "state") {
        const t = STATE_TEXT[e.state];
        if (e.state !== "INITIALISING") log((t ? t[0] : e.state) + (e.level ? " (level " + e.level + ")" : ""));
      } else if (e.type === "calibrated") {
        log("Calibrated. Your open-eye level is " + e.anchor.toFixed(2));
      }
    });
  }

  function manualFrame(now) {
    if (manual.noface) { feed({ face: false }, now); return; }
    let blinking = false;
    if (!manual.eyes && now >= nextBlink) { blinkUntil = now + 0.18; nextBlink = now + 2.5 + Math.random() * 2; }
    if (now < blinkUntil) blinking = true;
    const n = () => (Math.random() - 0.5);
    feed({
      face: true,
      ear: (manual.eyes || blinking ? 0.08 : 0.30) + n() * 0.01,
      yawRaw: (manual.away ? 40 : 0) + n(),
      pitchRaw: 50 + (manual.down ? 35 : 0) + n()
    }, now);
  }

  /* ---------------- render ---------------- */
  function levelColor(l) { return ["#7fc79b", "#6fb4d8", "#e8b04f", "#e8795a", "#ec5b4c"][l] || "#7fc79b"; }

  function updateUi(now) {
    const wasLevel = curLevel;
    const worn = $("worn").checked, hr = +$("hrSlider").value, sp = +$("spSlider").value;
    lastVitals = vitals.update({ worn: worn, hr: hr, spo2: sp }, now, driver.state === "NORMAL" && !emergency);

    let level = Math.max(driver.level, lastVitals.level);
    if (emergency) level = 4;
    curLevel = level;
    Feedback.setLevel(mode === "off" ? 0 : level);
    $("flash").dataset.level = mode === "off" ? 0 : level;

    // state card
    let name, sub;
    if (mode === "off") { name = "Camera off"; sub = "Press start to begin"; }
    else if (emergency) { name = "EMERGENCY"; sub = "Raised from the wristband"; }
    else {
      const t = STATE_TEXT[driver.state] || [driver.state, ""];
      name = t[0]; sub = t[1];
      if (driver.state === "INITIALISING" && driver.calStart != null) sub = "Look at the camera for a few seconds";
      if (!driver.everSawFace && mode === "camera") { name = "Looking for your face"; sub = "Move your face into view"; }
    }
    $("stateName").textContent = name; $("stateSub").textContent = sub;
    $("stateCard").dataset.level = level;
    document.querySelectorAll("#ladder span").forEach((s) => s.classList.toggle("on", +s.dataset.l === level));
    $("bandSays").textContent = "Wristband: " + C.LEVELS[level].band.toLowerCase();

    // stats
    const f1 = (v, d) => (v == null || Number.isNaN(v)) ? "?" : v.toFixed(d);
    const face = driver.faceFound && mode !== "off";
    $("sEar").textContent = face ? f1(driver.ear, 2) : "?";
    $("sThr").textContent = driver.anchor == null ? "?" : f1(driver.threshold, 2);
    $("sClosed").textContent = face ? driver.closure.toFixed(1) + " s" : "?";
    $("sBlinks").textContent = mode === "off" ? "?" : Math.round(driver.blinkRate);
    $("sPerclos").textContent = mode === "off" ? "?" : Math.round(driver.perclos * 100) + "%";
    $("sFatigue").textContent = mode === "off" ? "?" : Math.round(driver.fatigue);
    $("sHead").textContent = face ? Math.round(driver.yaw) + "\u00b0 / " + Math.round(driver.pitch) + "\u00b0" : "?";

    const L = driver.learning();
    $("lOpen").textContent = L.openSamples + " / 100"; $("lOpenBar").style.width = L.openSamples + "%";
    $("lBlink").textContent = L.blinkSamples + " / 8"; $("lBlinkBar").style.width = (L.blinkSamples / 8 * 100) + "%";
    $("lText").textContent = L.personalised
      ? "Personalised: your closed-eye threshold is " + driver.threshold.toFixed(2) + ", learned from your own blinks."
      : (driver.anchor == null ? "Your threshold starts at a default and becomes personal after 8 normal blinks."
        : "Learning from your blinks. Current threshold " + driver.threshold.toFixed(2) + " (starting value).");

    // banners
    const b = [];
    if (lastVitals.alert) b.push(["bad", "VITALS ALERT: " + lastVitals.alert]);
    if (lastVitals.dev) b.push(["warn", lastVitals.dev]);
    if (!lastVitals.worn) b.push(["warn", "WRISTBAND OFF: heart rate and SpO2 unknown"]);
    if (trainStopUntil > now) b.push(["info", "Train-stop request sent from the wristband (demo only)"]);
    const box = $("banners");
    const sig = b.map((x) => x[1]).join("|");
    if (box.dataset.sig !== sig) {
      box.dataset.sig = sig; box.innerHTML = "";
      b.forEach((x) => { const d = document.createElement("div"); d.className = "banner " + x[0]; d.textContent = x[1]; box.appendChild(d); });
    }

    // vitals tiles
    const w = lastVitals.worn;
    $("hrVal").textContent = w ? lastVitals.hr : "?"; $("spVal").textContent = w ? lastVitals.spo2 : "?";
    $("hrVal").classList.toggle("unknown", !w); $("spVal").classList.toggle("unknown", !w);
    $("hrCap").textContent = w ? (lastVitals.alert && lastVitals.hr != null && (lastVitals.hr >= 150 || lastVitals.hr <= 40) ? "OUT OF LIMITS" : "OK") : lastVitals.caption;
    $("spCap").textContent = w ? (lastVitals.spo2 < 90 ? "CRITICALLY LOW" : "OK") : lastVitals.caption;
    $("restCap").textContent = lastVitals.rest ? "About " + Math.round(lastVitals.rest) + " BPM (learned in this session)" : "Learning from calm readings...";

    $("hrOut").textContent = hr; $("spOut").textContent = sp;
    if (level !== wasLevel && mode !== "off") $("flash").classList.add("pulse");
  }

  /* ---------------- main loop ---------------- */
  function loop() {
    requestAnimationFrame(loop);
    const now = nowSec();

    if (mode === "camera" && landmarker && video.readyState >= 2 && video.currentTime !== lastVT) {
      lastVT = video.currentTime;
      let res = null;
      try { res = landmarker.detectForVideo(video, performance.now()); } catch (e) { res = null; }
      const lm = res && res.faceLandmarks && res.faceLandmarks[0];
      if (lm) {
        const f = C.featuresFromLandmarks(lm, video.videoWidth, video.videoHeight);
        f.face = true; feed(f, now); drawOverlay(lm);
      } else { feed({ face: false }, now); clearOverlay(); }
    } else if (mode === "manual") {
      manualFrame(now);
    }

    taps.tick(now).forEach(onGesture);

    const p = taps.holdProgress(now);
    $("tapPad").style.setProperty("--p", p);
    $("emProg").style.width = (p * 100) + "%";

    if (now - lastUi > 0.1) { lastUi = now; updateUi(now); }
  }

  /* ---------------- wiring ---------------- */
  $("startBtn").addEventListener("click", startCamera);
  $("manualBtn").addEventListener("click", startManual);
  bindPad($("tapPad")); bindPad($("emPad"));

  document.querySelectorAll("[data-hold]").forEach((btn) => {
    const k = btn.dataset.hold;
    const on = (e) => { e.preventDefault(); manual[k] = true; btn.classList.add("down"); };
    const off = () => { manual[k] = false; btn.classList.remove("down"); };
    btn.addEventListener("pointerdown", on);
    ["pointerup", "pointercancel", "pointerleave"].forEach((ev) => btn.addEventListener(ev, off));
    btn.addEventListener("contextmenu", (e) => e.preventDefault());
  });

  document.querySelectorAll("[data-preset]").forEach((btn) => btn.addEventListener("click", () => {
    const P = { normal: [72, 97], slow: [38, 97], fast: [160, 97], low: [72, 86] }[btn.dataset.preset];
    $("worn").checked = true; $("hrSlider").value = P[0]; $("spSlider").value = P[1];
  }));

  document.querySelectorAll("input[name=timing]").forEach((r) => r.addEventListener("change", () => {
    ts = r.value === "real" ? 1 : 0.5;
    driver.setTimeScale(ts); vitals.setTimeScale(ts);
    log(r.value === "real" ? "Real timings" : "Demo speed (timers 2x faster)");
  }));
  $("optSound").addEventListener("change", (e) => Feedback.setSound(e.target.checked));
  $("optVibrate").addEventListener("change", (e) => Feedback.setVibrate(e.target.checked));
  $("resetBtn").addEventListener("click", () => { resetAll(); log("Learning reset"); });
  $("flash").addEventListener("animationend", () => $("flash").classList.remove("pulse"));

  // hologram
  const holo = window.AEYEHologram.create($("holoCanvas"), {
    onSelect(h) {
      $("holoTitle").textContent = h ? h.name : "Tap a marker";
      $("holoText").textContent = h ? h.text : "Each marker is a real part of the prototype.";
      $("holoState").textContent = h ? "In this state: " + h.state : "";
    }
  });
  document.querySelectorAll("#modelSeg button").forEach((b) => b.addEventListener("click", () => {
    document.querySelectorAll("#modelSeg button").forEach((x) => x.classList.toggle("on", x === b));
    holo.setModel(b.dataset.model);
  }));
  document.querySelectorAll("#alertSeg button").forEach((b) => b.addEventListener("click", () => {
    document.querySelectorAll("#alertSeg button").forEach((x) => x.classList.toggle("on", x === b));
    holo.setAlert(b.dataset.alert);
  }));

  window.addEventListener("pagehide", () => { stopStream(); Feedback.setLevel(0); });
  document.addEventListener("visibilitychange", () => { if (document.hidden) Feedback.setLevel(0); });

  // test hooks (harmless in production)
  window.__aeye = { driver, vitals, taps, holo, get level() { return curLevel; }, get emergency() { return emergency; }, manual, get mode() { return mode; } };

  stageMsg("Camera is off");
  requestAnimationFrame(loop);

  // when embedded in the judges' portal, tell the parent how tall we are
  if (document.documentElement.classList.contains("embed") && window.parent !== window) {
    const post = () => window.parent.postMessage({ aeyeHeight: document.documentElement.scrollHeight }, location.origin);
    if ("ResizeObserver" in window) new ResizeObserver(post).observe(document.body);
    window.addEventListener("load", post); post();
  }
})();
