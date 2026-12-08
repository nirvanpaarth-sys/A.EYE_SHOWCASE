/*
 * A.EYE hologram viewer: a drag-to-rotate wireframe of the wristband and the cab set-up.
 * Plain Canvas 2D and a tiny 3D projection, so there is nothing to download and it runs
 * smoothly on any phone. Tap a glowing marker to see what that part does.
 */
(function (root) {
  "use strict";
  const TAU = Math.PI * 2;

  /* ---------------- geometry helpers ---------------- */
  function ell(c, rx, ry, plane, n) {
    n = n || 40;
    const pts = [];
    for (let i = 0; i <= n; i++) {
      const a = (i / n) * TAU, u = Math.cos(a) * rx, v = Math.sin(a) * ry;
      pts.push(plane === "xy" ? [c[0] + u, c[1] + v, c[2]]
        : plane === "xz" ? [c[0] + u, c[1], c[2] + v]
        : [c[0], c[1] + u, c[2] + v]);
    }
    return pts;
  }
  function box(c, w, h, d) {
    const x = w / 2, y = h / 2, z = d / 2;
    const v = [[-x, -y, -z], [x, -y, -z], [x, y, -z], [-x, y, -z], [-x, -y, z], [x, -y, z], [x, y, z], [-x, y, z]]
      .map((p) => [p[0] + c[0], p[1] + c[1], p[2] + c[2]]);
    const E = [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]];
    return E.map((e) => [v[e[0]], v[e[1]]]);
  }
  function sphere(c, r, lat, lon) {
    const out = [];
    for (let i = 1; i < lat; i++) {
      const phi = (i / lat) * Math.PI - Math.PI / 2;
      out.push(ell([c[0], c[1] + Math.sin(phi) * r, c[2]], Math.cos(phi) * r, Math.cos(phi) * r, "xz", 24));
    }
    for (let j = 0; j < lon; j++) {
      const th = (j / lon) * TAU, pts = [];
      for (let i = 0; i <= 16; i++) {
        const phi = (i / 16) * Math.PI - Math.PI / 2;
        pts.push([c[0] + Math.cos(phi) * Math.cos(th) * r, c[1] + Math.sin(phi) * r, c[2] + Math.cos(phi) * Math.sin(th) * r]);
      }
      out.push(pts);
    }
    return out;
  }
  function cylX(c, r, len, n) {
    const a = ell([c[0] - len / 2, c[1], c[2]], r, r, "yz", n || 16), b = ell([c[0] + len / 2, c[1], c[2]], r, r, "yz", n || 16);
    return [a, b, [a[0], b[0]], [a[4], b[4]], [a[8], b[8]], [a[12], b[12]]];
  }
  function cylY(c, r, len, n) {
    const a = ell([c[0], c[1] - len / 2, c[2]], r, r, "xz", n || 16), b = ell([c[0], c[1] + len / 2, c[2]], r, r, "xz", n || 16);
    return [a, b, [a[0], b[0]], [a[4], b[4]], [a[8], b[8]], [a[12], b[12]]];
  }

  /* ---------------- models ---------------- */
  function wristbandModel() {
    const lines = [], base = [];
    const R = 1.15, Ry = 0.95, W = 1.0, top = Ry;
    [-W / 2, W / 2].forEach((z) => lines.push(ell([0, 0, z], R, Ry, "xy", 72)));
    for (let i = 0; i < 36; i++) {
      const a = (i / 36) * TAU;
      lines.push([[Math.cos(a) * R, Math.sin(a) * Ry, -W / 2], [Math.cos(a) * R, Math.sin(a) * Ry, W / 2]]);
    }
    box([0, top + 0.22, 0], 1.9, 0.44, 1.2).forEach((l) => lines.push(l));                 // case
    lines.push(ell([0.55, top + 0.44, 0], 0.22, 0.22, "xz", 28));                          // touch pad
    lines.push(ell([0.55, top + 0.44, 0], 0.13, 0.13, "xz", 20));
    box([-0.35, top + 0.30, 0], 0.9, 0.06, 0.8).forEach((l) => lines.push(l));             // ESP32 board
    box([-0.35, top + 0.14, 0], 0.9, 0.14, 0.8).forEach((l) => lines.push(l));             // LiPo
    cylX([0.57, top + 0.2, -0.28], 0.1, 0.25).forEach((l) => lines.push(l));               // vibration motor
    cylY([0.62, top + 0.17, 0.28], 0.14, 0.14).forEach((l) => lines.push(l));              // buzzer
    box([0, top - 0.04, 0], 0.5, 0.08, 0.5).forEach((l) => lines.push(l));                 // MAX30102
    lines.push(ell([0, top - 0.1, 0], 0.12, 0.12, "xz", 20));
    box([1.2, top + 0.15, 0], 0.35, 0.28, 0.3).forEach((l) => lines.push(l));              // DHT22
    [-0.07, 0, 0.07].forEach((z) => lines.push([[1.38, top + 0.08, z], [1.38, top + 0.22, z]]));
    base.push(ell([0, -1.55, 0], 2.2, 2.2, "xz", 60), ell([0, -1.55, 0], 1.4, 1.4, "xz", 48));
    for (let i = 0; i < 12; i++) { const a = (i / 12) * TAU; base.push([[Math.cos(a) * 1.4, -1.55, Math.sin(a) * 1.4], [Math.cos(a) * 2.2, -1.55, Math.sin(a) * 2.2]]); }
    const t = top;
    return {
      lines, base, dashed: [], center: [0.1, 0.15, 0], scale: 1, span: 4.4,
      wristHot: "esp32",
      hotspots: [
        { id: "esp32", name: "ESP32-C3 board", pos: [-0.35, t + 0.34, 0],
          text: "The wristband's brain. It reads the sensors, runs the touch-gesture rules, drives the buzzer and motor, and talks to the control centre over Wi-Fi. It restarts itself if its main loop ever stalls.",
          st: { normal: "Sending vitals every second.", warning: "Buzzer and motor follow the alert level it is told.", emergency: "Emergency latched. Resending until the control centre confirms." } },
        { id: "max", name: "MAX30102 pulse and oxygen sensor", pos: [0, t - 0.1, 0],
          text: "Red and infrared light measure pulse and blood oxygen through the skin. If it loses skin contact its readings are cleared at once and the screen shows question marks.",
          st: { normal: "Reading pulse and SpO2.", warning: "Limits watched: 40 to 150 BPM and 90% SpO2.", emergency: "Readings still sent so responders can see them." } },
        { id: "touch", name: "TTP223 touch switch", pos: [0.55, t + 0.46, 0],
          text: "One switch, four gestures: 1 tap next page, 2 taps emergency, 3 taps demo train-stop request, hold 2 seconds to acknowledge. Odd presses are ignored on purpose.",
          st: { normal: "Waiting for a gesture.", warning: "Waiting for a gesture.", emergency: "Hold for 2 seconds to acknowledge." } },
        { id: "motor", name: "Vibration motor", pos: [0.57, t + 0.2, -0.28],
          text: "Driven through a BC547 transistor, never straight from the chip. Slow gentle pulses at level 1, faster and stronger as the level rises, triple pulses in an emergency.",
          st: { normal: "Idle.", warning: "Medium pulses.", emergency: "Triple pulses, full strength." } },
        { id: "buzzer", name: "Passive buzzer", pos: [0.62, t + 0.2, 0.28],
          text: "Plays a different tone and rhythm for each alert level, so the driver can tell them apart by ear.",
          st: { normal: "Silent.", warning: "Medium tone, once a second.", emergency: "High tone, triple beeps." } },
        { id: "battery", name: "LiPo battery", pos: [-0.35, t + 0.1, 0.42],
          text: "Voltage is read through a divider and turned into a percentage. Wi-Fi stays on for fast alerts, so battery life is hours rather than days. At 15% the band buzzes and the dashboard warns.",
          st: { normal: "Monitored every second.", warning: "Monitored every second.", emergency: "Monitored every second." } },
        { id: "dht", name: "DHT22 cab sensor", pos: [1.2, t + 0.15, 0],
          text: "Measures cab air temperature and humidity. It senses the cab, not the driver's body.",
          st: { normal: "Reading cab air.", warning: "Reading cab air.", emergency: "Reading cab air." } }
      ]
    };
  }

  function cabModel() {
    const lines = [], base = [], dashed = [];
    lines.push(ell([0, 0, 0], 1.3, 1.3, "xy", 64), ell([0, 0, 0], 1.14, 1.14, "xy", 64), ell([0, 0, 0], 0.26, 0.26, "xy", 24));
    [90, 210, 330].forEach((d) => { const a = (d * Math.PI) / 180; lines.push([[Math.cos(a) * 0.26, Math.sin(a) * 0.26, 0], [Math.cos(a) * 1.14, Math.sin(a) * 1.14, 0]]); });
    sphere([0, 1.9, -1.5], 0.55, 6, 10).forEach((l) => lines.push(l));                       // head
    lines.push([[0, 1.35, -1.5], [0, 1.1, -1.6]]);
    box([0, 0.4, -1.75], 1.7, 1.4, 0.5).forEach((l) => lines.push(l));                       // torso
    box([0, 1.0, 1.7], 0.45, 0.28, 0.3).forEach((l) => lines.push(l));                       // camera
    lines.push(ell([0, 1.0, 1.54], 0.09, 0.09, "xy", 16));
    const head = ell([0, 1.9, -1.5], 0.55, 0.55, "xy", 8);
    [0, 2, 4, 6].forEach((i) => dashed.push([[0, 1.0, 1.55], head[i]]));                      // field of view
    box([3.0, -0.5, 0.2], 1.5, 0.06, 1.0).forEach((l) => lines.push(l));                     // laptop base
    lines.push([[2.25, -0.47, -0.3], [3.75, -0.47, -0.3], [3.75, 0.5, -0.55], [2.25, 0.5, -0.55], [2.25, -0.47, -0.3]]);
    lines.push(ell([1.28, 0, 0], 0.17, 0.17, "yz", 16));                                     // wristband ring
    box([1.28, 0.2, 0], 0.12, 0.14, 0.22).forEach((l) => lines.push(l));
    dashed.push([[0.25, 1.0, 1.7], [1.5, 0.5, 1.4], [2.25, -0.1, 0.6]]);                    // camera feed
    dashed.push([[1.4, 0.0, 0], [2.0, -0.1, 0.2], [2.25, -0.2, 0.3]]);                      // Wi-Fi
    base.push(ell([1.2, -1.9, 0], 3.4, 2.6, "xz", 60), ell([1.2, -1.9, 0], 2.2, 1.6, "xz", 48));
    return {
      lines, base, dashed, center: [1.45, 0.45, 0], scale: 0.62, span: 7.2,
      wristHot: "wb",
      hotspots: [
        { id: "cam", name: "Cab camera", pos: [0, 1.0, 1.7],
          text: "Watches the driver's face. Software measures eye closure, blink length, yawns and head position. If the picture is lost, a critical alarm sounds and the system reconnects.",
          st: { normal: "Face locked, eyes open.", warning: "Eyes closed 3 seconds: level 2.", emergency: "Still recording state for the black box." } },
        { id: "head", name: "The driver", pos: [0, 1.9, -1.5],
          text: "The system learns this driver's open-eye level and blink pattern, separately for day and night, instead of using one threshold for everyone.",
          st: { normal: "Alert.", warning: "Drowsy: eyes closed for 3 seconds.", emergency: "Two taps on the wristband raised an emergency." } },
        { id: "wb", name: "Wristband", pos: [1.28, 0.1, 0],
          text: "Pulse, blood oxygen, cab temperature, the touch switch, a buzzer and a vibration motor, all sending over Wi-Fi.",
          st: { normal: "Sending vitals.", warning: "Buzzing and vibrating.", emergency: "Triple pulses until acknowledged." } },
        { id: "cc", name: "Control centre", pos: [3.0, 0.1, -0.1],
          text: "A laptop today, a Raspberry Pi planned. It runs the vision software, combines both inputs, grades the situation from level 0 to 4, shows the dashboard, sounds the cab alarm and sends phone alerts.",
          st: { normal: "Level 0.", warning: "Level 2: warning.", emergency: "Level 4: full-screen emergency, cab alarm, phone alert." } }
      ]
    };
  }

  const MODELS = { wristband: wristbandModel(), cab: cabModel() };
  const COLORS = { normal: [120, 230, 200], warning: [240, 190, 90], emergency: [240, 90, 75] };

  /* ---------------- viewer ---------------- */
  function create(canvas, opts) {
    opts = opts || {};
    const ctx = canvas.getContext("2d");
    let model = MODELS.wristband, modelName = "wristband", alert = "normal";
    let yaw = -0.6, pitch = 0.45, vel = 0, selected = null;
    let dragging = false, lastX = 0, lastY = 0, moved = 0, lastInput = 0;
    let W = 0, H = 0, dpr = 1, running = true, visible = true, raf = 0, last = performance.now();
    let screenSpots = [];
    const scan = document.createElement("canvas");

    function resize() {
      const r = canvas.getBoundingClientRect();
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      W = Math.max(200, Math.round(r.width)); H = Math.max(200, Math.round(r.height));
      canvas.width = W * dpr; canvas.height = H * dpr;
      scan.width = 4; scan.height = 4 * 2;
      const s = scan.getContext("2d"); s.clearRect(0, 0, 4, 8); s.fillStyle = "rgba(0,0,0,0.22)"; s.fillRect(0, 0, 4, 1); s.fillRect(0, 4, 4, 1);
    }

    function project(p) {
      let x = (p[0] - model.center[0]) * model.scale, y = (p[1] - model.center[1]) * model.scale, z = (p[2] - model.center[2]) * model.scale;
      const cy = Math.cos(yaw), sy = Math.sin(yaw);
      let x1 = x * cy + z * sy, z1 = -x * sy + z * cy;
      const cp = Math.cos(pitch), sp = Math.sin(pitch);
      let y1 = y * cp - z1 * sp, z2 = y * sp + z1 * cp;
      const depth = 7 - z2 * 1.0, s = 7 / depth;
      const unit = Math.min(W, H * 1.25) / (model.span * model.scale * 1.15);
      return [W / 2 + x1 * s * unit, H / 2 - y1 * s * unit, z2];
    }

    function drawPoly(pts, col, alpha, width, dash) {
      ctx.beginPath();
      let zsum = 0;
      for (let i = 0; i < pts.length; i++) {
        const q = project(pts[i]); zsum += q[2];
        if (i === 0) ctx.moveTo(q[0], q[1]); else ctx.lineTo(q[0], q[1]);
      }
      const zavg = zsum / pts.length;
      const a = Math.max(0.25, Math.min(1, 0.65 + zavg * 0.18)) * alpha;
      ctx.strokeStyle = "rgba(" + col[0] + "," + col[1] + "," + col[2] + "," + a + ")";
      ctx.lineWidth = width;
      ctx.setLineDash(dash || []);
      ctx.stroke();
    }

    function frame(now) {
      raf = requestAnimationFrame(frame);
      if (!running || !visible) return;
      const dt = Math.min(0.05, (now - last) / 1000); last = now;
      if (!dragging) {
        yaw += vel; vel *= 0.94;
        if (now - lastInput > 2500) yaw += 0.35 * dt;
      }
      const t = now / 1000;
      const col = COLORS[alert];
      const flicker = alert === "emergency" ? (0.75 + 0.25 * Math.sin(t * 18)) : (0.92 + 0.08 * Math.sin(t * 9));

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      ctx.globalCompositeOperation = "source-over";
      const g = ctx.createRadialGradient(W / 2, H * 0.55, 10, W / 2, H * 0.55, Math.max(W, H) * 0.7);
      g.addColorStop(0, "rgba(" + col[0] + "," + col[1] + "," + col[2] + ",0.10)"); g.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);

      ctx.globalCompositeOperation = "lighter";
      ctx.shadowColor = "rgba(" + col[0] + "," + col[1] + "," + col[2] + ",0.9)";
      ctx.shadowBlur = 0;
      model.base.forEach((p) => drawPoly(p, col, 0.22 * flicker, 1));
      ctx.shadowBlur = 9;
      model.lines.forEach((p) => drawPoly(p, col, 0.9 * flicker, 1.4));
      model.dashed.forEach((p) => drawPoly(p, [255, 255, 255], 0.6 * flicker, 1.2, [6, 5]));
      ctx.shadowBlur = 0;

      // markers
      screenSpots = model.hotspots.map((h) => {
        const q = project(h.pos);
        return { id: h.id, x: q[0], y: q[1], h: h };
      });
      screenSpots.forEach((s) => {
        const isSel = selected === s.id;
        const pulse = 0.5 + 0.5 * Math.sin(t * 3 + s.x * 0.01);
        ctx.beginPath(); ctx.arc(s.x, s.y, 5 + pulse * 2 + (isSel ? 3 : 0), 0, TAU);
        ctx.strokeStyle = isSel ? "rgba(255,255,255,0.95)" : "rgba(255,255,255,0.55)"; ctx.lineWidth = 1.5; ctx.stroke();
        ctx.beginPath(); ctx.arc(s.x, s.y, 2.5, 0, TAU); ctx.fillStyle = "rgba(255,255,255,0.95)"; ctx.fill();
      });

      // alert pulses from the wristband
      if (alert !== "normal") {
        const hs = screenSpots.find((s) => s.id === model.wristHot);
        if (hs) {
          const n = alert === "emergency" ? 3 : 2, speed = alert === "emergency" ? 1.6 : 0.8;
          for (let i = 0; i < n; i++) {
            const ph = ((t * speed + i / n) % 1);
            ctx.beginPath(); ctx.arc(hs.x, hs.y, 8 + ph * 90, 0, TAU);
            ctx.strokeStyle = "rgba(" + col[0] + "," + col[1] + "," + col[2] + "," + (0.8 * (1 - ph)) + ")";
            ctx.lineWidth = 2; ctx.stroke();
          }
        }
      }

      ctx.globalCompositeOperation = "source-over";
      const sel = screenSpots.find((s) => s.id === selected);
      if (sel) {
        ctx.font = "600 13px 'Segoe UI', Arial, sans-serif";
        const label = sel.h.name, w = ctx.measureText(label).width + 16;
        const lx = Math.min(W - w - 6, Math.max(6, sel.x + 14)), ly = Math.max(24, sel.y - 26);
        ctx.fillStyle = "rgba(8,10,10,0.82)"; ctx.fillRect(lx, ly, w, 24);
        ctx.strokeStyle = "rgba(255,255,255,0.7)"; ctx.lineWidth = 1; ctx.strokeRect(lx + 0.5, ly + 0.5, w - 1, 23);
        ctx.fillStyle = "#fff"; ctx.fillText(label, lx + 8, ly + 16);
        ctx.beginPath(); ctx.moveTo(sel.x, sel.y); ctx.lineTo(lx + 4, ly + 24);
        ctx.strokeStyle = "rgba(255,255,255,0.5)"; ctx.stroke();
      }
      ctx.fillStyle = ctx.createPattern(scan, "repeat");
      ctx.fillRect(0, 0, W, H);
    }

    function hit(x, y) {
      let best = null, bd = 34;
      screenSpots.forEach((s) => { const d = Math.hypot(s.x - x, s.y - y); if (d < bd) { bd = d; best = s; } });
      return best;
    }
    function select(id) {
      selected = id;
      const h = id ? model.hotspots.find((k) => k.id === id) : null;
      if (opts.onSelect) opts.onSelect(h ? { id: h.id, name: h.name, text: h.text, state: h.st[alert], alert: alert } : null);
    }

    function pos(e) { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }
    canvas.addEventListener("pointerdown", (e) => {
      dragging = true; moved = 0; const p = pos(e); lastX = p[0]; lastY = p[1]; vel = 0; lastInput = performance.now();
      try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
    });
    canvas.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      const p = pos(e), dx = p[0] - lastX, dy = p[1] - lastY;
      moved += Math.abs(dx) + Math.abs(dy);
      yaw += dx * 0.01; pitch = Math.max(-1.2, Math.min(1.2, pitch + dy * 0.008)); vel = dx * 0.0025;
      lastX = p[0]; lastY = p[1]; lastInput = performance.now();
    });
    function up(e) {
      if (!dragging) return;
      dragging = false; lastInput = performance.now();
      if (moved < 8) { const p = pos(e), s = hit(p[0], p[1]); select(s ? s.id : null); }
    }
    canvas.addEventListener("pointerup", up);
    canvas.addEventListener("pointercancel", () => { dragging = false; });
    canvas.style.touchAction = "none";

    window.addEventListener("resize", resize);
    if ("IntersectionObserver" in window) {
      new IntersectionObserver((en) => { visible = en[0].isIntersecting; }).observe(canvas);
    }
    resize();
    raf = requestAnimationFrame(frame);

    return {
      setModel(name) { if (MODELS[name]) { model = MODELS[name]; modelName = name; selected = null; pitch = name === "cab" ? 0.35 : 0.45; if (opts.onSelect) opts.onSelect(null); } },
      setAlert(a) { if (COLORS[a]) { alert = a; if (selected) select(selected); } },
      select, resize,
      get model() { return modelName; }, get alert() { return alert; },
      spots() { return screenSpots.map((s) => ({ id: s.id, x: s.x, y: s.y })); },
      stop() { running = false; cancelAnimationFrame(raf); }
    };
  }

  root.AEYEHologram = { create: create };
})(typeof self !== "undefined" ? self : this);
