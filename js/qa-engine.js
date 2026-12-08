/*
 * Zero-token Q&A engine. No API, no key, no network: curated answers are ranked with
 * a small TF-IDF model plus synonym folding and keyword-phrase bonuses.
 * Works in the browser (window.QAEngine) and in Node (module.exports) for testing.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.QAEngine = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const STOP = new Set(("a an and are as at be but by can could did do does for from had has have how i if in into is it its " +
    "me my of on or our so than that the their them then there these they this to us was we were what when where which who " +
    "whom why will with would you your about tell please just also any some").split(" "));

  // every word in a group folds to the first word of the group
  const GROUPS = [
    ["cost", "price", "pricing", "prices", "costs", "expensive", "cheap", "afford", "affordable", "rupee", "rupees", "inr", "budget", "much"],
    ["business", "revenue", "monetise", "monetize", "profit", "earn", "money", "model", "sell", "selling", "subscription", "saas", "licence", "license", "royalty", "commercial"],
    ["customer", "customers", "buyer", "buyers", "client", "clients", "user", "users", "audience", "operators", "fleet", "fleets", "market", "target"],
    ["tired", "drowsy", "drowsiness", "sleepy", "sleep", "asleep", "fatigue", "fatigued", "microsleep", "nod", "nodding", "doze", "dozing", "alertness", "alert", "vigilance"],
    ["wristband", "band", "wearable", "bracelet", "wrist", "watch", "esp32", "c3"],
    ["camera", "webcam", "vision", "face", "facial", "mediapipe", "opencv", "eyes", "eye", "blink", "blinks", "ear", "landmark", "landmarks"],
    ["pulse", "heart", "heartrate", "bpm", "spo2", "oxygen", "vitals", "max30102", "biometric", "biometrics"],
    ["accuracy", "accurate", "reliable", "reliability", "precise", "precision", "trust", "trustworthy"],
    ["false", "mistake", "mistakes", "error", "errors", "wrong"],
    ["night", "dark", "darkness", "dim", "light", "lighting", "evening", "low"],
    ["sunglasses", "glasses", "spectacles", "eyewear", "shades"],
    ["privacy", "private", "personal", "consent", "gdpr", "surveillance", "spying", "recorded", "recording", "stored", "store", "storing"],
    ["internet", "online", "wifi", "wi-fi", "network", "offline", "connection", "connected"],
    ["battery", "charge", "charging", "runtime", "power", "lipo"],
    ["emergency", "sos", "panic", "help", "distress"],
    ["gesture", "gestures", "tap", "taps", "tapping", "touch", "button", "press", "hold", "switch", "click", "clicks"],
    ["train", "trains", "rail", "railway", "railways", "locomotive", "loco", "pilot", "pilots", "irctc", "vcd", "pedal"],
    ["certified", "certification", "certify", "approval", "approved", "regulation", "regulatory", "mandate", "ais", "ais-184", "morth", "law", "legal", "2028"],
    ["competitor", "competitors", "competition", "alternative", "alternatives", "rival", "netradyne", "dashcam", "existing", "compare", "comparison", "different", "unique", "novel", "edge", "advantage", "moat"],
    ["roadmap", "next", "future", "plan", "plans", "milestone", "milestones", "timeline", "pilot", "trial", "trials"],
    ["tested", "testing", "test", "validated", "validation", "proof", "proven", "results", "status", "progress", "built", "working", "prototype"],
    ["limit", "limits", "limitation", "limitations", "weakness", "weaknesses", "drawback", "drawbacks", "problem", "problems", "risk", "risks", "fail", "fails", "failure", "breaks"],
    ["team", "founder", "founders", "who", "made", "built", "author", "student", "paarth", "nirvan", "mumbai"],
    ["learn", "learns", "learning", "personalised", "personalized", "personal", "adapts", "adapt", "baseline", "calibrate", "calibration", "individual", "train"],
    ["demo", "simulation", "simulator", "simulated", "phone", "try", "live"],
    ["logs", "log", "blackbox", "black", "box", "report", "reports", "incident", "history", "record"],
    ["dashboard", "screen", "display", "ui", "interface", "pages"],
    ["alarm", "buzzer", "buzz", "vibration", "vibrate", "haptic", "sound", "notification", "notifications", "pushbullet"],
    ["level", "levels", "escalate", "escalation", "stages", "severity"],
    ["time", "timing", "timings", "seconds", "threshold", "thresholds", "long", "duration"],
    ["raspberry", "pi", "embedded", "hardware", "parts", "components", "sensors", "sensor", "bom"],
    ["security", "secure", "hack", "hacked", "hacking", "cyber", "cybersecurity", "attack", "spoof"],
    ["meet", "call", "talk", "speak", "contact", "founders", "reach", "email"]
  ];
  const FOLD = {};
  GROUPS.forEach((g) => g.forEach((w) => { if (!(w in FOLD)) FOLD[w] = g[0]; }));

  function stem(w) {
    if (w.length > 5 && w.endsWith("ing")) return w.slice(0, -3);
    if (w.length > 4 && w.endsWith("ed")) return w.slice(0, -2);
    if (w.length > 4 && w.endsWith("es")) return w.slice(0, -2);
    if (w.length > 3 && w.endsWith("s")) return w.slice(0, -1);
    return w;
  }

  function tokens(text) {
    const raw = String(text).toLowerCase().replace(/[\u2019']/g, "").replace(/[^a-z0-9\u20b9\-]+/g, " ").split(/\s+/).filter(Boolean);
    const out = [];
    for (const w of raw) {
      if (STOP.has(w)) continue;
      const folded = FOLD[w] || FOLD[stem(w)] || stem(w);
      if (folded.length > 1 || /\d/.test(folded)) out.push(folded);
    }
    return out;
  }

  class QAEngine {
    constructor(entries) {
      this.entries = entries;
      this.docs = entries.map((e) => {
        const tf = new Map();
        const add = (text, w) => tokens(text).forEach((t) => tf.set(t, (tf.get(t) || 0) + w));
        add(e.q, 3);
        (e.k || []).forEach((k) => add(k, 4));
        add(e.a, 1);
        return { tf, phrases: (e.k || []).map((k) => tokens(k).join(" ")).filter(Boolean) };
      });
      const df = new Map();
      this.docs.forEach((d) => d.tf.forEach((_, t) => df.set(t, (df.get(t) || 0) + 1)));
      const N = entries.length;
      this.idf = new Map();
      df.forEach((c, t) => this.idf.set(t, Math.log(1 + N / c)));
      this.docs.forEach((d) => {
        let norm = 0;
        d.vec = new Map();
        d.tf.forEach((c, t) => { const v = (1 + Math.log(c)) * this.idf.get(t); d.vec.set(t, v); norm += v * v; });
        d.norm = Math.sqrt(norm) || 1;
      });
    }

    rank(query) {
      const qt = tokens(query);
      if (!qt.length) return [];
      const qtf = new Map();
      qt.forEach((t) => qtf.set(t, (qtf.get(t) || 0) + 1));
      const qvec = new Map();
      let qnorm = 0;
      qtf.forEach((c, t) => { const v = (1 + Math.log(c)) * (this.idf.get(t) || Math.log(1 + this.entries.length)); qvec.set(t, v); qnorm += v * v; });
      qnorm = Math.sqrt(qnorm) || 1;
      const qjoined = " " + qt.join(" ") + " ";

      const scored = this.entries.map((e, i) => {
        const d = this.docs[i];
        let dot = 0;
        qvec.forEach((v, t) => { const dv = d.vec.get(t); if (dv) dot += v * dv; });
        let score = dot / (qnorm * d.norm);
        for (const p of d.phrases) {                      // exact keyword-phrase bonus
          if (p && qjoined.indexOf(" " + p + " ") !== -1) { score += 0.18; break; }
        }
        // the question text itself matched almost word for word
        const qq = tokens(e.q).join(" ");
        if (qq && qq === qt.join(" ")) score += 0.5;
        return { entry: e, score };
      });
      scored.sort((a, b) => b.score - a.score);
      return scored;
    }

    /** returns {answer, related[], confident} */
    ask(query, minScore) {
      minScore = minScore != null ? minScore : 0.2;
      const ranked = this.rank(query);
      if (!ranked.length || ranked[0].score < minScore) {
        return { answer: null, related: ranked.slice(0, 3).filter((r) => r.score > 0.08).map((r) => r.entry), confident: false };
      }
      const best = ranked[0];
      const related = ranked.slice(1, 4).filter((r) => r.score > 0.12 && r.score > best.score * 0.45).map((r) => r.entry);
      return { answer: best.entry, related: related, confident: best.score >= minScore * 1.6 };
    }
  }

  return QAEngine;
});
