const NEXT_BASE = "http://localhost:3000"; // change for prod
const TABLES_ENDPOINT = `${NEXT_BASE}/api/table-reader-addin`; // endpoint to receive captured tables
const INJECT_ENDPOINT  = `${NEXT_BASE}/api/inject`; // endpoint to fetch injection data

const EMAIL_KEY = "tableBridge_email"; // storage key for user email
const sessionStore = chrome.storage?.session || chrome.storage.local; // use session storage if available

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

console.log("[BG] boot", { TABLES_ENDPOINT, INJECT_ENDPOINT });

// this function runs in the page "MAIN" world when injected via chrome.scripting.executeScript
function installTableBridgeNetworkHookInMainWorld(opts) {
  try {
    const CHANNEL = String(opts?.channel || "table-bridge");
    const NEXT_BASE_IN = String(opts?.nextBase || "");
    const MAX_BYTES = Number(opts?.maxBytes || 2_000_000); // cap for safety; avoids freezing on huge payloads

    function shouldIgnoreUrl(url) {
      try {
        const u = new URL(url, location.href);
        const href = u.href;
        if (NEXT_BASE_IN && href.startsWith(NEXT_BASE_IN)) return true; // ignore our own Next.js calls
        return false;
      } catch {
        return false;
      }
    }

    function safePost(payload) {
      try {
        window.postMessage({ channel: CHANNEL, ...payload }, "*");
      } catch {}
    }

    // only install once
    if (window.__tbNetHookInstalled) return;
    window.__tbNetHookInstalled = true;

    // FETCH HOOK
    const origFetch = window.fetch;
    if (typeof origFetch === "function") {
      window.fetch = async function(...args) {
        const start = Date.now();
        const req = args[0];
        const init = args[1] || {};
        const method = String((init && init.method) || (req && req.method) || "GET").toUpperCase();

        let url = "";
        try {
          url = typeof req === "string" ? req : (req && req.url) ? req.url : "";
        } catch {}

        const res = await origFetch.apply(this, args);

        try {
          if (method !== "GET") return res;
          if (!url || shouldIgnoreUrl(url)) return res;

          const clone = res.clone();
          const ct = String(clone.headers && clone.headers.get ? (clone.headers.get("content-type") || "") : "").toLowerCase();

          let json = null;
          let text = null;

          if (ct.includes("application/json") || ct.includes("+json")) {
            try { json = await clone.json(); } catch {}
          } else {
            try {
              text = await clone.text();
              if (text && text.length > MAX_BYTES) return res;
              const t = String(text || "").trim();
              if (t && (t.startsWith("{") || t.startsWith("["))) {
                try { json = JSON.parse(t); } catch {}
              }
            } catch {}
          }

          if (json != null) {
            safePost({
              type: "TB_NET_CAPTURE",
              kind: "fetch",
              method,
              url: (new URL(url, location.href)).href,
              status: res.status,
              ms: Date.now() - start,
              json
            });
          }
        } catch {}

        return res;
      };
    }

    // XHR HOOK
    const OrigXHR = window.XMLHttpRequest;
    if (typeof OrigXHR === "function") {
      const X = OrigXHR.prototype;
      const origOpen = X.open;
      const origSend = X.send;

      X.open = function(method, url, ...rest) {
        try {
          this.__tb_method = String(method || "GET").toUpperCase();
          this.__tb_url = url;
          this.__tb_start = Date.now();
        } catch {}
        return origOpen.call(this, method, url, ...rest);
      };

      X.send = function(...args) {
        try {
          this.addEventListener("loadend", function() {
            try {
              const method = String(this.__tb_method || "GET").toUpperCase();
              const url = String(this.__tb_url || "");
              if (method !== "GET") return;
              if (!url || shouldIgnoreUrl(url)) return;

              const status = Number(this.status || 0);
              const ms = Date.now() - Number(this.__tb_start || Date.now());

              let raw = "";
              try { raw = String(this.responseText || ""); } catch {}

              if (!raw) return;
              if (raw.length > MAX_BYTES) return;

              const t = raw.trim();
              if (!(t.startsWith("{") || t.startsWith("["))) return;

              let json = null;
              try { json = JSON.parse(t); } catch { return; }

              safePost({
                type: "TB_NET_CAPTURE",
                kind: "xhr",
                method,
                url: (new URL(url, location.href)).href,
                status,
                ms,
                json
              });
            } catch {}
          });
        } catch {}

        return origSend.apply(this, args);
      };
    }
  } catch {
    // ignore
  }
}

// listen for messages from content scripts or popup
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      if (msg?.type === "EMAIL_GET") { // get stored email
        const got = await sessionStore.get(EMAIL_KEY);
        sendResponse({ ok: true, email: got?.[EMAIL_KEY] || "" });
        return;
      }

      if (msg?.type === "EMAIL_SET") {
        const email = String(msg?.email || "").trim();
        if (!EMAIL_REGEX.test(email)) {
          sendResponse({ ok: false, error: "Invalid email" });
          return;
        }
        await sessionStore.set({ [EMAIL_KEY]: email });
        sendResponse({ ok: true, email });
        return;
      }

      if (msg?.type === "TABLE_CAPTURED") { // captured table data
        const payload = { ...msg.payload, capturedAt: new Date().toISOString() };

        // ensure email is present; if missing, pull from storage
        if (!payload.email) {
          const got = await sessionStore.get(EMAIL_KEY);
          const email = got?.[EMAIL_KEY] || "";
          if (!email) {
            sendResponse({ ok: false, error: "Email not set" });
            return;
          }
          payload.email = email;
        }

        console.log("[BG] POST →", TABLES_ENDPOINT, { email: payload.email, url: payload.url });
        //send to backend of Next.js app
        const res = await fetch(TABLES_ENDPOINT, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          cache: "no-store",
          body: JSON.stringify(payload)
        });

        console.log("[BG] POST status", res.status);
        if (!res.ok) {
          const text = await res.text().catch(() => "");
          console.error("[BG] POST body", text);
          sendResponse({ ok: false, error: `POST ${res.status}` });
          return;
        }
        sendResponse({ ok: true });
        return;
      }

      // captured network JSON (GET url + parsed JSON converted into headers/rows)
      if (msg?.type === "API_CAPTURED") {
        const payload = { ...msg.payload, capturedAt: new Date().toISOString() };

        // ensure email is present; if missing, pull from storage
        if (!payload.email) {
          const got = await sessionStore.get(EMAIL_KEY);
          const email = got?.[EMAIL_KEY] || "";
          if (!email) {
            sendResponse({ ok: false, error: "Email not set" });
            return;
          }
          payload.email = email;
        }

        console.log("[BG] POST(api) →", TABLES_ENDPOINT, { email: payload.email, url: payload.url, source: payload.source });
        const res = await fetch(TABLES_ENDPOINT, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          cache: "no-store",
          body: JSON.stringify(payload)
        });

        console.log("[BG] POST(api) status", res.status);
        if (!res.ok) {
          const text = await res.text().catch(() => "");
          console.error("[BG] POST(api) body", text);
          sendResponse({ ok: false, error: `POST ${res.status}` });
          return;
        }
        sendResponse({ ok: true });
        return;
      }

      // open table reader tab (service worker is most reliable place to do this)
      if (msg?.type === "OPEN_TABLE_READER_TAB") {
        const url = String(msg?.url || "");
        if (!url) {
          sendResponse({ ok: false, error: "Missing url" });
          return;
        }
        chrome.tabs.create({ url }, () => sendResponse({ ok: true }));
        return;
      }

      // inject fetch/XHR hook into MAIN world (bypasses page CSP)
      if (msg?.type === "INJECT_MAIN_NET_HOOK") {
        const tabId = sender?.tab?.id;
        if (!tabId) {
          sendResponse({ ok: false, error: "No sender tab" });
          return;
        }

        chrome.scripting.executeScript(
          {
            target: { tabId, allFrames: true },
            world: "MAIN",
            func: installTableBridgeNetworkHookInMainWorld,
            args: [
              {
                channel: "table-bridge",
                nextBase: NEXT_BASE,
                maxBytes: 2_000_000,
              },
            ],
          },
          () => {
            const err = chrome.runtime.lastError;
            if (err) {
              console.error("[BG] executeScript error", err);
              sendResponse({ ok: false, error: String(err.message || err) });
              return;
            }
            sendResponse({ ok: true });
          }
        );

        return;
      }

      // fetch injection data request
      if (msg?.type === "FETCH_AND_INJECT") {
        console.log("[BG] GET →", INJECT_ENDPOINT);
        // setup timeout for fetch cause some browsers hang indefinitely
        const ac = new AbortController();
        const to = setTimeout(() => ac.abort("timeout"), 7000);

        let data;
        try {
          // fetch injection data from backend
          const res = await fetch(INJECT_ENDPOINT, { signal: ac.signal, cache: "no-store" });
          clearTimeout(to);
          console.log("[BG] GET status", res.status);
          if (!res.ok) {
            const text = await res.text().catch(() => "");
            sendResponse({ ok: false, error: `GET ${res.status}: ${text.slice(0,120)}` });
            return;
          }
          data = await res.json();
        } catch (e) {
          clearTimeout(to);
          console.error("[BG] fetch error (inject)", e);
          sendResponse({ ok: false, error: String(e) });
          return;
        }

        const tabId = sender?.tab?.id;
        if (!tabId) { sendResponse({ ok: false, error: "No sender tab" }); return; }

        chrome.tabs.sendMessage(tabId, { type: "INJECT_DATA", payload: data }, () => {
          sendResponse({ ok: true });
        });
        return;
      }

      sendResponse({ ok: false, error: "Unknown message" });
    } catch (err) {
      console.error("[BG] error", err);
      sendResponse({ ok: false, error: String(err) });
    }
  })();

  return true; //keep the message channel open for async response
});
