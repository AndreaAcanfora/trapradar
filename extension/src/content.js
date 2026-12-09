// TrapRadar content script.
// Runs on every page, scans visible text + form controls against local
// heuristics (src/patterns.js), tracks suspicious countdowns across reloads
// using chrome.storage.local, and reports a per-tab finding list to the
// popup / background badge. Nothing is sent off-device.

(function () {
  "use strict";

  const runtime = typeof browser !== "undefined" ? browser : chrome;
  const { CATEGORIES, COUNTDOWN_REGEX, scanTextNode, scanCheckbox, parseCountdown, classifyCountdown } =
    window.TrapRadarPatterns;

  const MAX_FINDINGS = 40;
  const findings = [];
  const seenSnippets = new Set();

  function addFinding(finding) {
    const key = finding.category + "::" + finding.snippet;
    if (seenSnippets.has(key)) return;
    if (findings.length >= MAX_FINDINGS) return;
    seenSnippets.add(key);
    findings.push(finding);
    reportFindings();
  }

  function reportFindings() {
    runtime.runtime.sendMessage({
      type: "trapradar:findings",
      url: location.href,
      count: findings.length,
      findings,
    }).catch(() => {});
  }

  // --- Text scan -------------------------------------------------------

  function scanTextNodes(root) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const text = node.nodeValue;
        if (!text || text.trim().length < 6) return NodeFilter.FILTER_REJECT;
        const parentTag = node.parentElement && node.parentElement.tagName;
        if (parentTag === "SCRIPT" || parentTag === "STYLE" || parentTag === "NOSCRIPT") {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });

    let node;
    let scanned = 0;
    const LIMIT = 4000; // guard against pathological pages
    while ((node = walker.nextNode()) && scanned < LIMIT) {
      scanned++;
      const results = scanTextNode(node.nodeValue);
      for (const r of results) addFinding(r);
    }
  }

  // --- Checkbox scan -----------------------------------------------------

  function scanCheckboxes(root) {
    const boxes = root.querySelectorAll ? root.querySelectorAll('input[type="checkbox"]') : [];
    for (const box of boxes) {
      const result = scanCheckbox(box);
      if (result) addFinding(result);
    }
  }

  // --- Countdown detection ------------------------------------------------
  // Find leaf elements whose text looks like a countdown (hh:mm:ss or
  // "Xg Xh" style) and remember, per (hostname + element signature), the
  // absolute deadline first seen in storage.local. If a later visit shows the
  // deadline pushed back by about the time elapsed, the timer restarts on
  // every visit: flag it as a likely fake (see classifyCountdown).

  function signatureFor(el) {
    const path = [];
    let node = el;
    for (let depth = 0; node && depth < 5; depth++) {
      const tag = node.tagName ? node.tagName.toLowerCase() : "";
      const cls = node.className && typeof node.className === "string" ? node.className.split(/\s+/)[0] : "";
      path.unshift(cls ? `${tag}.${cls}` : tag);
      node = node.parentElement;
    }
    return path.join(">");
  }

  // Timers already judged during this page view: a ticking countdown changes
  // its text every second and must not be re-reported (or re-read from
  // storage) on every re-scan.
  const judgedTimers = new Set();

  async function checkCountdowns() {
    const candidates = [];
    const all = document.querySelectorAll("body *");
    let checked = 0;
    for (const el of all) {
      if (checked > 3000) break;
      if (el.children.length > 0) continue; // leaf nodes only
      const text = el.textContent && el.textContent.trim();
      if (!text || !COUNTDOWN_REGEX.test(text)) continue;
      checked++;
      candidates.push({ el, text });
    }
    if (candidates.every(({ el }) => judgedTimers.has(signatureFor(el)))) return;

    const host = location.hostname;
    const storageKey = "trapradar:countdowns:" + host;
    const stored = await runtime.storage.local.get(storageKey);
    const record = stored[storageKey] || {};
    const now = Date.now();
    let changed = false;

    for (const { el, text } of candidates.slice(0, 20)) {
      const countdown = parseCountdown(text);
      if (!countdown) continue;
      const sig = signatureFor(el);
      if (judgedTimers.has(sig)) continue;
      const result = classifyCountdown(record[sig], countdown, now);
      if (result.status !== "pending") judgedTimers.add(sig);

      if (result.status === "reset") {
        addFinding({
          category: CATEGORIES.FAKE_URGENCY,
          snippet: `Timer "${text.slice(0, 60)}" riparte ad ogni visita invece di avvicinarsi alla scadenza: probabile countdown non reale.`,
          weight: 2,
        });
      }
      if (result.record) {
        record[sig] = result.record;
        changed = true;
      }
    }

    if (changed) {
      await runtime.storage.local.set({ [storageKey]: record });
    }
  }

  // --- Run ----------------------------------------------------------------

  function runScan() {
    scanTextNodes(document.body);
    scanCheckboxes(document);
    checkCountdowns().catch(() => {});
  }

  if (document.readyState === "complete" || document.readyState === "interactive") {
    runScan();
  } else {
    window.addEventListener("DOMContentLoaded", runScan, { once: true });
  }

  // Re-scan when new elements are added (SPA checkout flows render late).
  // Mutations that only swap text nodes, like a countdown ticking every
  // second, are ignored: otherwise the whole page would be re-scanned forever.
  let debounceTimer = null;
  const observer = new MutationObserver((mutations) => {
    const addsElements = mutations.some((m) =>
      Array.prototype.some.call(m.addedNodes, (n) => n.nodeType === Node.ELEMENT_NODE)
    );
    if (!addsElements) return;
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(runScan, 800);
  });
  observer.observe(document.body, { childList: true, subtree: true });

  // Answer popup requests for the current findings snapshot.
  runtime.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message && message.type === "trapradar:request_findings") {
      sendResponse({ url: location.href, count: findings.length, findings });
    }
  });
})();
