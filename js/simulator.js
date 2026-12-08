import { FaceLandmarker, FilesetResolver } from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs";

(function () {
  "use strict";

  const cfg = window.AEYE_CONFIG || {};
  const mpCfg = cfg.mediapipe || {};
  const core = window.AEYECore;
  const holoApi = window.AEYEHologram;

  const driver = new core.DriverSim({
    timeScale: cfg.timeScaleDefault != null ? cfg.timeScaleDefault : 0.5,
    calSeconds: 2.5
  });
  const vitals = new core.VitalsSim({
    timeScale: cfg.timeScaleDefault != null ? cfg.timeScaleDefault : 0.5
  });
  const tapper = new core.TapMachine();

  let landmarker = null;
  let cameraActive = false;
  let manualHold = null;
  let emergencyLatched = false;
  let pageIndex = 0;
  let lastBeep = 0;
  let audioCtx = null;

  const PAGES = ["Main", "System", "Profile"];
  const EYE_DOTS = [33, 160, 158, 133, 153, 144, 363, 385, 387, 263, 373, 380];

  const el = (id) => document.getElementById(id);

  function toast(msg) {
    const t = el("toast");
    if (!t) return;
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => t.classList.remove("show"), 2200);
  }

  function addLog(text) {
    const ul = el("log");
    if (!ul) return;
    const li = document.createElement("li");
    const stamp = new Date().toLocaleTimeString([], { hour12: false });
    li.textContent = `${stamp} — ${text}`;
    ul.prepend(li);
    while (ul.children.length > 30) ul.removeChild(ul.lastChild);
  }

  function playAlertTone(level) {
    if (!el("optSound") || !el("optSound").checked || level <= 0) return;
    const nowMs = performance.now();
    const interval = level >= 4 ? 450 : level === 3 ? 650 : level === 2 ? 1000 : 1600;
    if (nowMs - lastBeep < interval) return;
    lastBeep = nowMs;

    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state === "suspended") audioCtx.resume();
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = level >= 3 ? "sawtooth" : "sine";
      osc.frequency.value = level >= 4 ? 980 : level === 3 ? 820 : level === 2 ? 620 : 480;
      gain.gain.value = 0.06;
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start();
      osc.stop(audioCtx.currentTime + 0.12);
    } catch (_) {}
  }

  async function startCamera() {
    if (cameraActive) return;
    const btn = el("startBtn");
    const stageMsg = el("stageMsg");
    if (btn) btn.textContent = "Loading tracker...";
    if (stageMsg) stageMsg.textContent = "Loading face tracker...";

    try {
      const bundleUrl = mpCfg.bundle || "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs";
      const wasmUrl = mpCfg.wasm || "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm";
      const modelUrl = mpCfg.model || "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";

      const mod = bundleUrl.startsWith("http")
        ? await import(bundleUrl)
        : { FaceLandmarker, FilesetResolver };

      const vision = await mod.FilesetResolver.forVisionTasks(wasmUrl);
      landmarker = await mod.FaceLandmarker.createFromOptions(vision, {
        baseOptions: { modelAssetPath: modelUrl, delegate: "GPU" },
        runningMode: "VIDEO",
        numFaces: 1
      });

      const video = el("video");
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user" },
        audio: false
      });
      video.srcObject = stream;
      await video.play();
      cameraActive = true;
      manualHold = null;
      if (btn) btn.textContent = "Camera running";
      if (stageMsg) stageMsg.textContent = "Tracking face...";
      addLog("Camera started");
    } catch (err) {
      if (btn) btn.textContent = "Start camera demo";
      if (stageMsg) stageMsg.textContent = "Camera unavailable — try Manual mode";
      toast("Could not start camera; use Manual mode if needed.");
      addLog("Camera start failed");
    }
  }

  function simulatedFaceFeatures(nowSec) {
    if (manualHold === "noface") return { face: false };
    if (manualHold === "eyes") return { face: true, ear: 0.05, yawRaw: 0, pitchRaw: 8 };
    if (manualHold === "away") return { face: true, ear: 0.30, yawRaw: 42, pitchRaw: 8 };
    if (manualHold === "down") return { face: true, ear: 0.28, yawRaw: 0, pitchRaw: 48 };
    const blinkWave = Math.sin(nowSec * 2.2) > 0.985 ? 0.12 : 0.30;
    return { face: true, ear: blinkWave, yawRaw: 0, pitchRaw: 8 };
  }

  function wireControls() {
    el("startBtn")?.addEventListener("click", startCamera);

    el("manualBtn")?.addEventListener("click", () => {
      const pad = el("manualPad");
      if (pad) pad.hidden = !pad.hidden;
      if (!cameraActive && el("stageMsg")) {
        el("stageMsg").textContent = "Manual simulation active";
      }
    });

    document.querySelectorAll("[data-hold]").forEach((btn) => {
      const mode = btn.getAttribute("data-hold");
      const down = (e) => {
        e.preventDefault();
        manualHold = mode;
        btn.classList.add("active-hold");
      };
      const up = () => {
        if (manualHold === mode) manualHold = null;
        btn.classList.remove("active-hold");
      };
      btn.addEventListener("pointerdown", down);
      btn.addEventListener("pointerup", up);
      btn.addEventListener("pointerleave", up);
      btn.addEventListener("pointercancel", up);
    });

    document.querySelectorAll('input[name="timing"]').forEach((radio) => {
      radio.addEventListener("change", () => {
        const scale = radio.value === "real" ? 1.0 : 0.5;
        driver.setTimeScale(scale);
        vitals.setTimeScale(scale);
        addLog(`Timing set to ${radio.value === "real" ? "1x real" : "2x demo"}`);
      });
    });

    el("resetBtn")?.addEventListener("click", () => {
      driver.reset();
      vitals.reset();
      emergencyLatched = false;
      addLog("Reset personal baseline & vitals");
      toast("Baseline reset");
    });

    const hrSlider = el("hrSlider");
    const spSlider = el("spSlider");
    hrSlider?.addEventListener("input", () => {
      if (el("hrOut")) el("hrOut").textContent = hrSlider.value;
    });
    spSlider?.addEventListener("input", () => {
      if (el("spOut")) el("spOut").textContent = spSlider.value;
    });

    document.querySelectorAll("[data-preset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const p = btn.getAttribute("data-preset");
        if (p === "normal") { hrSlider.value = 72; spSlider.value = 97; if (el("worn")) el("worn").checked = true; }
        else if (p === "slow") { hrSlider.value = 36; spSlider.value = 97; }
        else if (p === "fast") { hrSlider.value = 162; spSlider.value = 96; }
        else if (p === "low") { hrSlider.value = 84; spSlider.value = 86; }
        if (el("hrOut")) el("hrOut").textContent = hrSlider.value;
        if (el("spOut")) el("spOut").textContent = spSlider.value;
      });
    });

    ["tapPad", "emPad"].forEach((id) => {
      const pad = el(id);
      if (!pad) return;
      pad.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        tapper.press(performance.now() / 1000);
      });
      const rel = (e) => {
        e.preventDefault();
        tapper.release(performance.now() / 1000);
      };
      pad.addEventListener("pointerup", rel);
      pad.addEventListener("pointercancel", rel);
    });
  }

  let holo = null;
  function wireHologram() {
    const canvas = el("holoCanvas");
    if (!canvas || !holoApi) return;

    holo = holoApi.create(canvas, {
      onSelect(spot) {
        const title = el("holoTitle");
        const text = el("holoText");
        const st = el("holoState");
        if (!spot) {
          if (title) title.textContent = "Tap a marker";
          if (text) text.textContent = "Each marker is a real part of the prototype.";
          if (st) st.textContent = "";
          return;
        }
        if (title) title.textContent = spot.name;
        if (text) text.textContent = spot.text;
        if (st) st.textContent = `State (${spot.alert}): ${spot.state}`;
      }
    });

    document.querySelectorAll("#modelSeg button").forEach((b) => {
      b.addEventListener("click", () => {
        document.querySelectorAll("#modelSeg button").forEach((x) => x.classList.remove("on"));
        b.classList.add("on");
        holo.setModel(b.getAttribute("data-model"));
      });
    });

    document.querySelectorAll("#alertSeg button").forEach((b) => {
      b.addEventListener("click", () => {
        document.querySelectorAll("#alertSeg button").forEach((x) => x.classList.remove("on"));
        b.classList.add("on");
        holo.setAlert(b.getAttribute("data-alert"));
      });
    });
  }

  function tick() {
    const now = performance.now() / 1000;
    const video = el("video");
    const canvas = el("overlay");
    const ctx = canvas ? canvas.getContext("2d") : null;

    let feat = null;
    if (cameraActive && landmarker && video && video.videoWidth) {
      if (canvas && ctx) {
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      }
      const res = landmarker.detectForVideo(video, performance.now());
      if (res.faceLandmarks && res.faceLandmarks.length > 0) {
        const lm = res.faceLandmarks[0];
        const w = canvas ? canvas.width : video.videoWidth;
        const h = canvas ? canvas.height : video.videoHeight;
        const f = core.featuresFromLandmarks(lm, w, h);
        feat = { face: true, ear: f.ear, yawRaw: f.yawRaw, pitchRaw: f.pitchRaw };
        if (ctx) {
          ctx.fillStyle = "#38bdf8";
          EYE_DOTS.forEach((idx) => {
            ctx.beginPath();
            ctx.arc(lm[idx].x * w, lm[idx].y * h, 3, 0, Math.PI * 2);
            ctx.fill();
          });
        }
      } else {
        feat = { face: false };
      }
    } else if (cameraActive || manualHold) {
      feat = simulatedFaceFeatures(now);
    }

    if (feat) {
      const evs = driver.update(feat, now);
      evs.forEach((ev) => {
        if (ev.type === "state") addLog(`Driver state -> ${ev.state} (Level ${ev.level})`);
        if (ev.type === "calibrated") addLog(`Calibrated open-eye anchor: ${ev.anchor.toFixed(2)}`);
      });
    }

    const worn = el("worn") ? el("worn").checked : true;
    const hr = el("hrSlider") ? Number(el("hrSlider").value) : 72;
    const spo2 = el("spSlider") ? Number(el("spSlider").value) : 97;
    const vOut = vitals.update({ worn, hr, spo2 }, now, driver.state === core.STATE.NORMAL);

    if (el("hrVal")) el("hrVal").textContent = vOut.worn ? vOut.hr : "?";
    if (el("spVal")) el("spVal").textContent = vOut.worn ? vOut.spo2 : "?";
    if (el("hrCap")) el("hrCap").textContent = vOut.worn ? (vOut.alert || vOut.dev || "Live") : vOut.caption;
    if (el("spCap")) el("spCap").textContent = vOut.worn ? (vOut.spo2 < 90 ? "Low SpO2" : "Live") : vOut.caption;
    if (el("restCap")) {
      el("restCap").textContent = vOut.rest != null
        ? `${Math.round(vOut.rest)} BPM resting baseline`
        : "Learning from calm readings...";
    }

    tapper.tick(now).forEach((g) => {
      if (g.type === "clicks") {
        if (g.n === 1) {
          pageIndex = (pageIndex + 1) % PAGES.length;
          if (el("pagePill")) el("pagePill").textContent = `Dashboard page: ${PAGES[pageIndex]}`;
          toast(`Page: ${PAGES[pageIndex]}`);
          addLog(`Touch 1 tap -> page ${PAGES[pageIndex]}`);
        } else if (g.n === 2) {
          emergencyLatched = true;
          toast("EMERGENCY raised (2 taps)");
          addLog("Touch 2 taps -> EMERGENCY");
        } else if (g.n === 3) {
          toast("Train-stop request sent (demo only)");
          addLog("Touch 3 taps -> train-stop demo");
        }
      } else if (g.type === "hold") {
        emergencyLatched = false;
        toast("Emergency acknowledged (2s hold)");
        addLog("Touch hold 2s -> emergency cleared");
      }
    });

    const emModal = el("emergency");
    if (emModal) {
      emModal.hidden = !emergencyLatched;
      if (el("emProg")) el("emProg").style.width = `${Math.round(tapper.holdProgress(now) * 100)}%`;
    }

    const level = emergencyLatched ? 4 : Math.max(driver.level, vOut.level);
    const lvlObj = core.LEVELS[level] || core.LEVELS[0];

    if (el("stateCard")) el("stateCard").setAttribute("data-level", String(level));
    if (el("flash")) el("flash").setAttribute("data-level", String(level));
    if (el("stateName")) {
      el("stateName").textContent = emergencyLatched
        ? "EMERGENCY"
        : (feat ? driver.state : "Camera off");
    }
    if (el("stateSub")) {
      el("stateSub").textContent = `Level ${level} — ${lvlObj.name}`;
    }
    if (el("bandSays")) el("bandSays").textContent = `Wristband: ${lvlObj.band}`;

    document.querySelectorAll("#ladder span").forEach((sp) => {
      sp.classList.toggle("on", Number(sp.getAttribute("data-l")) === level);
    });

    const banners = [];
    if (!vOut.worn) banners.push("Wristband off wrist: NO SKIN CONTACT");
    if (vOut.alert) banners.push(`Vitals alert: ${vOut.alert}`);
    if (vOut.dev) banners.push(`Baseline shift: ${vOut.dev}`);
    if (el("banners")) {
      el("banners").innerHTML = banners.map((b) => `<div class="banner-item">${b}</div>`).join("");
    }

    if (el("sEar")) el("sEar").textContent = driver.ear != null ? driver.ear.toFixed(2) : "?";
    if (el("sThr")) el("sThr").textContent = driver.threshold != null ? driver.threshold.toFixed(2) : "?";
    if (el("sClosed")) el("sClosed").textContent = `${driver.closure.toFixed(1)} s`;
    if (el("sBlinks")) el("sBlinks").textContent = String(Math.round(driver.blinkRate));
    if (el("sPerclos")) el("sPerclos").textContent = `${Math.round(driver.perclos * 100)}%`;
    if (el("sFatigue")) el("sFatigue").textContent = String(Math.round(driver.fatigue));
    if (el("sHead")) {
      el("sHead").textContent = (driver.yaw != null && driver.pitch != null)
        ? `${Math.round(driver.yaw)}° / ${Math.round(driver.pitch)}°`
        : "?";
    }

    const lrn = driver.learning();
    if (el("lOpen")) el("lOpen").textContent = `${lrn.openSamples} / 100`;
    if (el("lBlink")) el("lBlink").textContent = `${lrn.blinkSamples} / 8`;
    if (el("lOpenBar")) el("lOpenBar").style.width = `${(lrn.openSamples / 100) * 100}%`;
    if (el("lBlinkBar")) el("lBlinkBar").style.width = `${(lrn.blinkSamples / 8) * 100}%`;
    if (el("lText")) {
      el("lText").textContent = lrn.personalised
        ? "Personalised threshold active."
        : "Your threshold starts at a default and becomes personal after 8 normal blinks.";
    }

    if (level >= 2) {
      playAlertTone(level);
      if (el("optVibrate")?.checked && navigator.vibrate) navigator.vibrate(120);
    }

    if (holo) {
      const targetHoloAlert = emergencyLatched || level >= 3 ? "emergency" : (level >= 1 ? "warning" : "normal");
      if (holo.alert !== targetHoloAlert) holo.setAlert(targetHoloAlert);
    }

    requestAnimationFrame(tick);
  }

  wireControls();
  wireHologram();
  requestAnimationFrame(tick);
})();