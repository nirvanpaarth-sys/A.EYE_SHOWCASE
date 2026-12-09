/*
 * AES-256-GCM with a PBKDF2-SHA256 key (600,000 iterations).
 * Used to keep the judge-only content unreadable in the public repo / page source.
 * The passphrase is normalised so "Amber Harbor", "amber-harbor" and "AMBER_HARBOR" all work.
 */
(function (root) {
  "use strict";
  const enc = new TextEncoder();
  const dec = new TextDecoder();

  function toB64(buf) {
    const bytes = new Uint8Array(buf);
    let s = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
      s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(s);
  }
  function fromB64(str) {
    const bin = atob(str);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function normalise(pass) {
    return String(pass).normalize("NFKC").trim().toLowerCase().replace(/[\s_]+/g, "-");
  }

  async function deriveKey(pass, salt, iterations) {
    const base = await crypto.subtle.importKey("raw", enc.encode(normalise(pass)), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey(
      { name: "PBKDF2", salt: salt, iterations: iterations, hash: "SHA-256" },
      base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]
    );
  }

  async function encryptJSON(obj, pass, iterations) {
    iterations = iterations || 600000;
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await deriveKey(pass, salt, iterations);
    const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv }, key, enc.encode(JSON.stringify(obj)));
    return { v: 1, kdf: "PBKDF2-SHA256", iter: iterations, salt: toB64(salt), iv: toB64(iv), ct: toB64(ct) };
  }

  async function decryptPayload(payload, pass) {
    if (!payload || payload.v !== 1) throw new Error("bad-payload");
    const key = await deriveKey(pass, fromB64(payload.salt), payload.iter);
    let plain;
    try {
      plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(payload.iv) }, key, fromB64(payload.ct));
    } catch (e) {
      throw new Error("wrong-passphrase");
    }
    return JSON.parse(dec.decode(plain));
  }

  root.AEYECrypto = { encryptJSON: encryptJSON, decryptPayload: decryptPayload, normalise: normalise };
})(typeof self !== "undefined" ? self : this);
