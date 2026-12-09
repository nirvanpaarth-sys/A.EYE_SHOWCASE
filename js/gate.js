/*
 * Judges' portal: unlocks the encrypted content (project explanation, business plan,
 * Q&A knowledge base, Meet link) with the booth passphrase. Nothing sensitive exists in
 * readable form in this repository or in the page source.
 */
(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  let data = null, failures = 0, lockedUntil = 0;

  /* ---------- tabs ---------- */
  function showTab(name) {
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("on", t.id === "tab-" + name));
    document.querySelectorAll("#tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === name));
    if (!data && name !== "try") { $("gate").scrollIntoView({ behavior: "smooth", block: "start" }); }
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
  document.querySelectorAll("#tabs button").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab)));

  /* ---------- rendering (textContent only, so content can never inject markup) ---------- */
  function el(tag, text, cls) {
    const e = document.createElement(tag);
    if (text != null) e.textContent = text;
    if (cls) e.className = cls;
    return e;
  }
  function renderSections(host, sections) {
    host.innerHTML = "";
    sections.forEach((s) => {
      const box = el("div", null, "section");
      box.appendChild(el("h3", s.title));
      (s.blocks || []).forEach((b) => {
        if (b.t === "p") box.appendChild(el("p", b.x));
        else if (b.t === "ul") { const ul = document.createElement("ul"); b.x.forEach((i) => ul.appendChild(el("li", i))); box.appendChild(ul); }
        else if (b.t === "table") {
          const t = document.createElement("table"), th = document.createElement("thead"), tr = document.createElement("tr");
          b.head.forEach((h) => tr.appendChild(el("th", h))); th.appendChild(tr); t.appendChild(th);
          const tb = document.createElement("tbody");
          b.rows.forEach((r) => { const rr = document.createElement("tr"); r.forEach((c) => rr.appendChild(el("td", c))); tb.appendChild(rr); });
          t.appendChild(tb); box.appendChild(t);
        }
      });
      host.appendChild(box);
    });
  }

  function safeUrl(u) { return typeof u === "string" && /^https:\/\//i.test(u) && !/REPLACE/i.test(u) ? u : null; }

  function renderMeet(host, meet) {
    host.innerHTML = "";
    const card = el("div", null, "meet-card");
    card.appendChild(el("h2", "Talk to the founders"));
    card.appendChild(el("p", (meet && meet.note) || "Find us at the booth."));
    const url = meet && safeUrl(meet.url);
    if (url) {
      const a = el("a", "Join our live call", "btn primary"); a.href = url; a.target = "_blank"; a.rel = "noopener";
      card.appendChild(a);
    } else {
      card.appendChild(el("p", "The live call link is not set up yet. Please ask at the booth.", "fine"));
    }
    if (meet && meet.email) {
      const p = el("p", null, "fine"); p.appendChild(document.createTextNode("Or email: "));
      const a = el("a", meet.email); a.href = "mailto:" + encodeURIComponent(meet.email).replace("%40", "@"); p.appendChild(a); card.appendChild(p);
    }
    host.appendChild(card);
  }

  /* ---------- chat ---------- */
  function initChat(host, qa, chipIds, meet) {
    host.innerHTML = "";
    const engine = new window.QAEngine(qa);
    const byId = {}; qa.forEach((e) => { byId[e.id] = e; });
    const msgs = el("div", null, "msgs"), chips = el("div", null, "chips");
    const form = document.createElement("form"); form.className = "askform"; form.autocomplete = "off";
    const input = document.createElement("input"); input.type = "text"; input.placeholder = "Ask anything about A.EYE"; input.setAttribute("aria-label", "Your question"); input.maxLength = 200;
    const send = el("button", "Ask", "btn primary"); send.type = "submit";
    form.appendChild(input); form.appendChild(send);
    host.appendChild(el("h2", "Ask A.EYE"));
    host.appendChild(el("p", "Answers come from a curated knowledge base written by the team. No AI service is called, so it is instant and works offline.", "fine"));
    host.appendChild(msgs); host.appendChild(chips); host.appendChild(form);

    function add(kind, text) { const m = el("div", text, "msg " + kind); msgs.appendChild(m); msgs.scrollTop = msgs.scrollHeight; return m; }
    function relButtons(m, list) {
      if (!list.length) return;
      const r = el("div", null, "rel");
      list.forEach((e) => { const b = el("button", e.q); b.type = "button"; b.addEventListener("click", () => ask(e.q)); r.appendChild(b); });
      m.appendChild(r);
    }
    function ask(q) {
      q = String(q).trim().slice(0, 200); if (!q) return;
      add("me", q);
      const r = engine.ask(q);
      setTimeout(() => {
        if (r.answer) {
          const m = add("bot", r.answer.a);
          relButtons(m, r.related);
        } else {
          const m = add("bot", "I don't have a good answer to that one. A founder can answer it live.");
          const url = meet && safeUrl(meet.url);
          if (url) { const a = el("a", "Join the live call", "btn small"); a.href = url; a.target = "_blank"; a.rel = "noopener"; a.style.display = "inline-block"; a.style.marginTop = "8px"; m.appendChild(document.createElement("br")); m.appendChild(a); }
          relButtons(m, r.related.length ? r.related : []);
        }
      }, 220);
    }
    (chipIds || []).forEach((id) => { const e = byId[id]; if (!e) return; const b = el("button", e.q); b.type = "button"; b.addEventListener("click", () => ask(e.q)); chips.appendChild(b); });
    form.addEventListener("submit", (ev) => { ev.preventDefault(); const q = input.value; input.value = ""; ask(q); });
    add("bot", "Hello. Tap a question below or type your own. I can talk about how A.EYE works, what has been tested, the business plan and the limits.");
  }

  /* ---------- unlock ---------- */
  function setLockedUi() { /* default markup is the locked state */ }

  function unlocked() {
    $("gate").hidden = true;
    $("lockChip").textContent = "Unlocked"; $("lockChip").classList.add("open");
    document.querySelectorAll("#tabs .lock").forEach((s) => s.remove());
    renderSections($("projectBody"), data.project || []);
    renderSections($("planBody"), data.plan || []);
    renderMeet($("meetBody"), data.meet || {});
    initChat($("chat"), data.qa || [], data.chips || [], data.meet || {});
  }

  async function unlock(pass, silent) {
    const err = $("gateErr"), btn = $("gateBtn");
    const wait = lockedUntil - Date.now();
    if (wait > 0) { err.textContent = "Please wait " + Math.ceil(wait / 1000) + " s and try again."; return false; }
    if (!window.AEYE_PAYLOAD) { err.textContent = "Judge content has not been installed on this site yet."; return false; }
    if (!(window.crypto && crypto.subtle)) { err.textContent = "This browser cannot unlock the portal (it needs a secure https page)."; return false; }
    btn.disabled = true; err.textContent = silent ? "" : "Unlocking...";
    try {
      const d = await window.AEYECrypto.decryptPayload(window.AEYE_PAYLOAD, pass);
      if (d.notAfter && Date.now() > Date.parse(d.notAfter + "T23:59:59")) {
        err.textContent = "This portal has closed. Thank you for visiting."; btn.disabled = false; return false;
      }
      data = d;
      try { sessionStorage.setItem("aeye_k", pass); } catch (_) {}
      unlocked();
      return true;
    } catch (e) {
      failures++;
      if (failures >= 3) lockedUntil = Date.now() + Math.min(30, Math.pow(2, failures - 2)) * 1000;
      err.textContent = e && e.message === "wrong-passphrase" ? (silent ? "" : "That passphrase is not right.") : "Could not open the portal content.";
      btn.disabled = false;
      return false;
    }
  }

  $("gateForm").addEventListener("submit", (e) => { e.preventDefault(); unlock($("passInput").value, false); });

  // auto-unlock: key in the QR link (#k=...) or earlier in this browser tab
  (async function init() {
    const m = /[#&]k=([^&]+)/.exec(location.hash);
    if (m) {
      let k = ""; try { k = decodeURIComponent(m[1]); } catch (_) { k = m[1]; }
      try { history.replaceState(null, "", location.pathname + location.search); } catch (_) {}
      if (await unlock(k, true)) return;
    }
    let saved = null; try { saved = sessionStorage.getItem("aeye_k"); } catch (_) {}
    if (saved) await unlock(saved, true);
  })();

  // demo iframe auto-height
  window.addEventListener("message", (e) => {
    if (e.origin !== location.origin || !e.data || typeof e.data.aeyeHeight !== "number") return;
    $("demoFrame").style.height = Math.min(4000, Math.max(600, e.data.aeyeHeight + 8)) + "px";
  });
})();
