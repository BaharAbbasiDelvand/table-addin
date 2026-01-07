let pickMode = false;
let lastHighlighted = null;
let savedTables = [];
let currentEmail = "";
//minimize support
const MIN_KEY = "tableBridge_minimized";
const minStore = chrome.storage?.session || chrome.storage.local;
let toolbarMinimized = false;

// "armed" mode so it doesn't capture every single call
let apiCaptureArmed = false;
const TB_PAGE_HOOK_ID = "tbPageNetworkHookScript";
const TB_PAGE_CHANNEL = "table-bridge";
const NEXT_BASE = "http://localhost:3000"; // keep aligned with background.js

async function loadMinState() {
    try {
        const got = await minStore.get(MIN_KEY);
        toolbarMinimized = !!got?.[MIN_KEY];
    } catch {
        toolbarMinimized = false;
    }
}
async function setMinState(next) {
    toolbarMinimized = !!next;
    try {
        await minStore.set({ [MIN_KEY]: toolbarMinimized });
    } catch {}
    renderToolbar();
}

(async function init() {
    await loadMinState();
    // get email from background (service worker)
    chrome.runtime.sendMessage({ type: "EMAIL_GET" }, (resp) => {
        currentEmail = resp?.email || "";
        restoreSaved();

        // listen for page -> content script network captures
        window.addEventListener("message", onWindowMessage, false);

        renderToolbar();
    });
})();
// CSS for highlighted table
function renderToolbar() {
    // remove old toolbar (prevents duplicate listeners)
    const existing = document.getElementById("tableBridgeToolbar");
    if (existing) existing.remove();

    const bar = document.createElement("div");
    bar.id = "tableBridgeToolbar";
    bar.style.position = "fixed";
    bar.style.top = "20px";
    bar.style.right = "20px";
    bar.style.background = "#1f2937";
    bar.style.color = "#fff";
    bar.style.padding = "8px 10px";
    bar.style.borderRadius = "8px";
    bar.style.zIndex = "2147483647";
    bar.style.boxShadow = "0 6px 16px rgba(0,0,0,.25)";
    bar.style.fontFamily =
        "system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif";
    bar.style.display = "flex";
    bar.style.alignItems = "center";
    bar.style.gap = "8px";
    bar.style.flexWrap = "wrap";
    // minimize toggle button (simple header control)
    const minBtn = document.createElement("button");
    minBtn.id = "tbMinToggle";
    minBtn.textContent = toolbarMinimized ? "+" : "–";
    minBtn.title = toolbarMinimized ? "Expand" : "Minimize";
    Object.assign(minBtn.style, {
        background: "#374151",
        border: "0",
        color: "#fff",
        padding: "2px 8px",
        borderRadius: "6px",
        cursor: "pointer",
        fontSize: "14px",
    });
    minBtn.addEventListener("click", () => setMinState(!toolbarMinimized));

    // title

    const title = document.createElement("span");
    title.textContent = toolbarMinimized
        ? `M4H (${savedTables.length || 0})`
        : " ";
    title.style.fontSize = "13px";
    title.style.opacity = ".95";
    title.style.fontWeight = "600";
    const headerRow = document.createElement("div");
    headerRow.style.display = "flex";
    headerRow.style.alignItems = "center";
    headerRow.style.gap = "8px";
    headerRow.appendChild(title);
    headerRow.appendChild(minBtn);

    bar.appendChild(headerRow);
    if (toolbarMinimized) {
        bar.style.padding = "2px 6px";
        bar.style.gap = "4px";
        bar.style.flexWrap = "nowrap";
        title.style.fontSize = "12px";
        minBtn.style.padding = "0 6px";
    }

    if (!currentEmail) {
        const row = document.createElement("div");
        row.style.display = toolbarMinimized ? "none" : "flex";
        row.style.alignItems = "center";
        row.style.gap = "8px";
        row.style.flexWrap = "wrap";

        const prompt = document.createElement("span");
        prompt.style.fontSize = "13px";
        prompt.style.opacity = ".9";
        prompt.textContent = "Enter email to begin:";

        const input = document.createElement("input");
        input.id = "tbEmailInput";
        input.type = "email";
        input.placeholder = "you@example.com";
        Object.assign(input.style, {
            padding: "6px 8px",
            borderRadius: "6px",
            border: "1px solid #374151",
            background: "#111827",
            color: "#fff",
            outline: "none",
            minWidth: "220px",
        });

        const save = document.createElement("button");
        save.id = "tbEmailSave";
        save.textContent = "Save";
        Object.assign(save.style, {
            background: "#2563eb",
            border: "0",
            color: "#fff",
            padding: "6px 10px",
            borderRadius: "6px",
            cursor: "pointer",
        });

        row.appendChild(prompt);
        row.appendChild(input);
        row.appendChild(save);

        // status (always visible)
        const status = document.createElement("span");
        status.id = "tbStatus";
        status.className = "tg-status";
        status.style.fontSize = "12px";
        status.style.opacity = ".9";
        status.style.marginLeft = "4px";
        if (toolbarMinimized) {
            controls.style.display = "none";
            status.style.display = "none";
        }
        bar.appendChild(row);
        bar.appendChild(status);
        document.body.appendChild(bar);

        // setup email save handlers
        setStatus("Email required.");
        function trySave() {
            const email = String(input.value || "").trim();
            if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
                setStatus("Please enter a valid email.");
                return;
            }
            chrome.runtime.sendMessage({ type: "EMAIL_SET", email }, (resp) => {
                if (resp?.ok) {
                    currentEmail = resp.email;
                    renderToolbar(); // re-render with buttons
                } else {
                    setStatus(resp?.error || "Failed to save.");
                }
            });
        }

        save.addEventListener("click", trySave);
        input.addEventListener("keydown", (e) => {
            if (e.key === "Enter") trySave();
        });
        // if (toolbarMinimized) {
        //   row.style.display = "none";
        //   status.style.display = "none";
        // }
        if (!toolbarMinimized) input.focus();

        return;
    }

    // controls wrapper so we can hide/show it when minimized
    const controls = document.createElement("div");
    controls.id = "tbControls";
    controls.style.display = toolbarMinimized ? "none" : "flex";
    controls.style.alignItems = "center";
    controls.style.gap = "8px";
    controls.style.flexWrap = "wrap";

    const apiLabel = apiCaptureArmed ? "Armed (waiting…)" : "Arm API Capture";

    controls.innerHTML = `
  <button id="tbPickBtn"   style="background:#2563eb;border:0;color:#fff;padding:6px 10px;border-radius:6px;cursor:pointer">Pick Table → Next.js</button>
  <button id="tbInjectBtn" style="background:#2563eb;border:0;color:#fff;padding:6px 10px;border-radius:6px;cursor:pointer">Inject from Next.js</button>
  <button id="tbArmApiBtn" style="background:#2563eb;border:0;color:#fff;padding:6px 10px;border-radius:6px;cursor:pointer">${apiLabel}</button>
  <button id="tbExportBtn" style="background:#2563eb;border:0;color:#fff;padding:6px 10px;border-radius:6px;cursor:pointer">Download JSON</button>
  <span id="tbEmailEdit" title="Change email" style="font-size:12px;opacity:.8;text-decoration:underline;cursor:pointer">(${currentEmail})</span>
`;

    // status (keep visible when expanded; hide if minimized)
    const status = document.createElement("span");
    status.id = "tbStatus";
    status.className = "tg-status";
    status.style.fontSize = "12px";
    status.style.opacity = ".9";
    status.style.marginLeft = "4px";

    if (toolbarMinimized) {
        status.style.display = "none";
    }

    bar.appendChild(controls);
    bar.appendChild(status);
    document.body.appendChild(bar);

    document
        .getElementById("tbPickBtn")
        .addEventListener("click", startPickMode);
    document
        .getElementById("tbInjectBtn")
        .addEventListener("click", requestInjectFromNext);
    document
        .getElementById("tbArmApiBtn")
        .addEventListener("click", armApiCaptureOnce);
    document
        .getElementById("tbExportBtn")
        .addEventListener("click", exportLocalJSON);
    document.getElementById("tbEmailEdit").addEventListener("click", () => {
        currentEmail = ""; // force email mode
        renderToolbar();
    });

    updateStatusWithCounts();

    // ultra-slim pill when minimized
    bar.style.padding = toolbarMinimized ? "2px 6px" : "8px 10px";
}
function setStatus(msg) {
    const s = document.getElementById("tbStatus");
    if (s) s.textContent = msg || "";
}
// update status with saved table counts
function updateStatusWithCounts() {
    const base = currentEmail ? `Email: ${currentEmail}` : "Email: (not set)";
    const armed = apiCaptureArmed ? " — API capture: ARMED" : "";
    setStatus(
        savedTables.length
            ? `${base} — Saved: ${savedTables.length}${armed}`
            : `${base}${armed}`
    );
}
// load saved tables from storage
function restoreSaved() {
    chrome.storage.local.get(
        { tableBridge_saved: [] },
        ({ tableBridge_saved }) => {
            savedTables = Array.isArray(tableBridge_saved)
                ? tableBridge_saved
                : [];
        }
    );
}
// persist saved tables to storage
function persistSaved() {
    chrome.storage.local.set({ tableBridge_saved: savedTables });
}

function startPickMode() {
    if (pickMode) return;
    if (!currentEmail) {
        renderToolbar();
        return;
    } // show email mode
    pickMode = true;
    setStatus("Pick mode: hover a table and click");
    document.body.style.cursor =
        "url('data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22 width=%2232%22 height=%2232%22><text y=%2222%22 font-size=%2224%22>➤</text></svg>') 0 0, auto";
    document.addEventListener("mousemove", highlightTable);
    document.addEventListener("click", captureTable, { capture: true });
    document.addEventListener("keydown", escToCancel, { capture: true });
}
function stopPickMode() {
    pickMode = false;
    document.body.style.cursor = "auto";
    if (lastHighlighted) {
        lastHighlighted.classList.remove("tableBridgeHighlight");
        lastHighlighted = null;
    }
    document.removeEventListener("mousemove", highlightTable);
    document.removeEventListener("click", captureTable, { capture: true });
    document.removeEventListener("keydown", escToCancel, { capture: true });
}
function escToCancel(e) {
    if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setStatus("Cancelled");
        stopPickMode();
    }
}
function highlightTable(e) {
    if (!pickMode) return;
    const hovered = e.target.closest?.("table");
    if (hovered !== lastHighlighted) {
        if (lastHighlighted)
            lastHighlighted.classList.remove("tableBridgeHighlight");
        if (hovered) hovered.classList.add("tableBridgeHighlight");
        lastHighlighted = hovered || null;
    }
}
// to capture the table under the cursor while in pick mode
async function captureTable(e) {
    if (!pickMode) return; /// ignore clicks unless user toggled pick mode
    e.preventDefault();
    e.stopPropagation();
    // find the table under cursor or last highlighted
    let table =
        lastHighlighted && lastHighlighted.isConnected ? lastHighlighted : null;
    // try to get from point if not found
    if (!table && typeof document.elementFromPoint === "function") {
        const el = document.elementFromPoint(e.clientX, e.clientY);
        table = el?.closest?.("table") || null;
    }
    if (table) {
        const json = parseTable(table); //convert to JSON
        json.email = currentEmail;
        //save locally
        savedTables.push(json);
        persistSaved();
        updateStatusWithCounts();
        setStatus(
            `Email: ${currentEmail} — Saved: ${savedTables.length} — sending…`
        );
        //send to background to forward to Next.js
        chrome.runtime.sendMessage(
            { type: "TABLE_CAPTURED", payload: json },
            (resp) => {
                setStatus(
                    resp?.ok
                        ? `Email: ${currentEmail} — Saved: ${savedTables.length} — Sent ✅`
                        : `Send failed: ${resp?.error || "unknown"}`
                );
                if (resp?.ok) {
                    chrome.runtime.sendMessage(
                        {
                            type: "OPEN_TABLE_READER_TAB",
                            url: "http://localhost:3000/web/playground/table-reader",
                        },
                        () => {}
                    );
                }
            }
        );
    } else {
        setStatus("No table here");
    }

    stopPickMode();
}
// parse HTML table into structured JSON
function parseTable(table) {
    const EXCLUDE_IN_TEXT = "option, select, script, style"; // ignore these tags when parsing

    let headers = [];
    const headerRow = table.querySelector("thead tr") || table.querySelector("tr");
    if (headerRow) {
        const hClone = headerRow.cloneNode(true);
        hClone.querySelectorAll("option, select, script, style").forEach((n) => n.remove());
        const cells = Array.from(hClone.querySelectorAll("th,td"));
        headers = cells.map((c) => {
            const t = (c.textContent || "").trim();
            return t === "" ? null : t;
        });
    }

    const rows = [];
    const bodyRows = table.querySelectorAll("tbody tr");
    const trs = bodyRows.length ? bodyRows : table.querySelectorAll("tr");
    trs.forEach((tr, idx) => {
        if (idx === 0 && headers.length && tr.querySelectorAll("th").length)
            return; // skip header row if already captured

        const cells = Array.from(tr.querySelectorAll("td,th")).map((td) => {
            // clone and strip out excluded tags so we don’t capture option/select text
            const work = td.cloneNode(true);
            work.querySelectorAll(EXCLUDE_IN_TEXT).forEach((n) => n.remove());
            const rawText = (work.textContent || "").trim();

            // extract images
            const imgs = Array.from(work.querySelectorAll("img"))
                .map((img) => img.getAttribute("src") || "")
                .filter(Boolean)
                .map((src) => {
                    try {
                        return new URL(src, location.href).href;
                    } catch {
                        return src;
                    }
                });

            // extract anchor hrefs
            const anchorEls = Array.from(work.querySelectorAll("a[href]"));
            const anchorHrefs = anchorEls
                .map((a) => a.getAttribute("href") || "")
                .filter(Boolean)
                .map((href) => {
                    try {
                        return new URL(href, location.href).href;
                    } catch {
                        return href;
                    }
                });

            // extract YouTube links
            const YT_RE =
                /https?:\/\/(?:www\.)?(?:youtube\.com\/(?:watch\?v=[\w-]+(?:&\S*)?|shorts\/[\w-]+|embed\/[\w-]+)|youtu\.be\/[\w-]+(?:\?\S*)?)/gi; // matches various YouTube URL formats
            const ytFromAnchors = anchorHrefs.filter((u) =>
                /(?:youtube\.com|youtu\.be)/i.test(u)
            );
            const ytFromText = Array.from(String(rawText).matchAll(YT_RE)).map(
                (m) => m[0]
            );
            const ytLinks = Array.from(
                new Set([...ytFromAnchors, ...ytFromText])
            );

            // 1) embedded <embed>/<object> PDFs
            const embedPdfs = Array.from(
                work.querySelectorAll(
                    'embed[type="application/pdf"], object[type="application/pdf"]'
                )
            )
                .map(
                    (el) =>
                        el.getAttribute("src") ||
                        el.getAttribute("data") ||
                        ""
                )
                .filter(Boolean)
                .map((href) => {
                    try {
                        return new URL(href, location.href).href;
                    } catch {
                        return href;
                    }
                });

            // anchors that *look* like docs/PDFs, even without .pdf
            function isPdfish(href, aEl) {
                try {
                    const url = new URL(href, location.href);
                    const full = url.href.toLowerCase();
                    const path = url.pathname.toLowerCase();
                    const qs = url.search.toLowerCase();

                    // child image/alt hints (e.g., /pdf-icon-*.svg, alt contains 'pdf')
                    const imgChild = aEl?.querySelector("img");
                    const alt =
                        (imgChild?.getAttribute("alt") || "").toLowerCase();
                    const imgSrc =
                        (imgChild?.getAttribute("src") || "").toLowerCase();

                    return (
                        // classic .pdf ending
                        /\.pdf(?:[?#].*)?$/i.test(full) ||
                        // common doc endpoints (your example: /CA/doc/185028?library=2025)
                        /\/doc(ument)?\//.test(path) ||
                        // query hints that it is a PDF or serves a PDF
                        /(?:file|view|download|doc|document|type|mime|format)=.*pdf/.test(
                            qs
                        ) ||
                        /(?:contenttype|mime)=application\/pdf/.test(qs) ||
                        // icon/alt-based hint
                        alt.includes("pdf") ||
                        imgSrc.includes("pdf")
                    );
                } catch {
                    return false;
                }
            }

            const pdfFromAnchors = anchorEls
                .filter((a) => isPdfish(a.getAttribute("href") || "", a))
                .map((a) => {
                    const href = a.getAttribute("href") || "";
                    try {
                        return new URL(href, location.href).href;
                    } catch {
                        return href;
                    }
                });

            // raw text URLs that end with .pdf
            const PDF_RE = /https?:\/\/[^\s"']+\.pdf(?:[?#][^\s"']*)?/gi;
            const pdfFromText = Array.from(String(rawText).matchAll(PDF_RE)).map(
                (m) => m[0]
            );

            const pdfLinks = Array.from(
                new Set([...embedPdfs, ...pdfFromAnchors, ...pdfFromText])
            );

            // clean text by removing image alt texts and YouTube links (and PDF links)
            const cleanedText = String(rawText)
                .replace(YT_RE, "")
                .replace(PDF_RE, "")
                .replace(/\s{2,}/g, " ")
                .trim();

            // assemble parts
            const parts = [];
            if (imgs[0] || ytLinks.length > 0 || pdfLinks.length > 0) {
                if (cleanedText) parts.push({ type: "text", val: cleanedText });
                imgs.forEach((src) => parts.push({ type: "image", src }));
                ytLinks.forEach((src) => parts.push({ type: "video", src }));
                pdfLinks.forEach((src) => parts.push({ type: "pdf", src }));
            }

            if (parts.length) {
                console.log("parts are:", parts);
                return parts;
            }
            console.log("cleaned text is:", cleanedText);
            return cleanedText;
        });

        if (cells.length) rows.push(cells);
    });

    return {
        headers,
        rows,
        url: location.href,
        capturedAt: new Date().toISOString(),
    };
}

// request injection data from Next.js via background
function requestInjectFromNext() {
    if (!currentEmail) {
        renderToolbar();
        return;
    }
    setStatus("Fetching from Next.js…");
    chrome.runtime.sendMessage({ type: "FETCH_AND_INJECT" }, (resp) => {
        setStatus(
            resp?.ok ? "Injected ✅" : `Inject failed: ${resp?.error || "unknown"}`
        );
    });
}
// export saved tables as JSON file
function exportLocalJSON() {
    if (!savedTables.length) {
        setStatus("No saved tables");
        return;
    }
    const blob = new Blob([JSON.stringify(savedTables, null, 2)], {
        type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "tables.json";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 3000); // cleanup
    setStatus(`Downloaded (${savedTables.length})`);
}

// arm capture for the NEXT JSON GET only, then auto-open tab and disarm
function armApiCaptureOnce() {
    if (!currentEmail) {
        renderToolbar();
        return;
    }

    // install hook once
    injectPageNetworkHook();

    apiCaptureArmed = true;
    renderToolbar();
    updateStatusWithCounts();
    setStatus("Armed. Now use the filter; next JSON GET will be captured.");
}

// inject script into page context (not extension isolated world)
function injectPageNetworkHook() {
    try {
        // CSP-safe injection: ask background to inject into MAIN world
        chrome.runtime.sendMessage({ type: "INJECT_MAIN_NET_HOOK" }, (resp) => {
            if (!resp?.ok) {
                setStatus(`Hook install failed: ${resp?.error || "unknown"}`);
            }
        });

        if (document.getElementById(TB_PAGE_HOOK_ID)) return;
        const marker = document.createElement("div");
        marker.id = TB_PAGE_HOOK_ID;
        marker.style.display = "none";
        (document.documentElement || document.body).appendChild(marker);
    } catch {
        console.log("Error injecting page network hook");
    }
}

// receive network captures from injected script
function onWindowMessage(ev) {
    try {
        if (ev.source !== window) return;
        const d = ev?.data;
        if (!d || d.channel !== TB_PAGE_CHANNEL) return;
        if (d.type !== "TB_NET_CAPTURE") return;

        // only act when armed (so it doesn't collect every request)
        if (!apiCaptureArmed) return;

        const apiUrl = String(d.url || "");
        const apiMethod = String(d.method || "GET").toUpperCase();
        const apiStatus = Number(d.status || 0);
        const json = d.json;

        if (!apiUrl) return;

        // disarm immediately (first match wins)
        apiCaptureArmed = false;

        // convert JSON -> table (NOW with URL/media parsing like parseTable)
        const table = jsonToTable(json);

        const item = {
            headers: table.headers,
            rows: table.rows,
            url: apiUrl, // store the API URL in url so your existing viewer can filter on it if needed
            capturedAt: new Date().toISOString(),
            email: currentEmail,
            source: "network",
            pageUrl: location.href,
            apiUrl,
            apiMethod,
            apiStatus,
        };

        //save locally
        savedTables.push(item);
        persistSaved();
        renderToolbar();
        updateStatusWithCounts();
        setStatus(`Captured ${apiMethod} ${apiStatus}. Sending…`);

        // send to background to forward to Next.js
        chrome.runtime.sendMessage(
            { type: "API_CAPTURED", payload: item },
            (resp) => {
                if (resp?.ok) {
                    setStatus("Captured and sent. Opening table reader…");
                    chrome.runtime.sendMessage(
                        {
                            type: "OPEN_TABLE_READER_TAB",
                            url: "http://localhost:3000/web/playground/table-reader",
                        },
                        () => {}
                    );
                } else {
                    setStatus(`API send failed: ${resp?.error || "unknown"}`);
                }
            }
        );
    } catch {
        console.log("Error handling window message")
    }
}

// for API values, do the same kind of URL/media parsing you do in parseTable()
function parseApiValueLikeTable(val) {
    // Non-strings fall back to stringify logic in jsonToTable().
    if (typeof val !== "string") return val;

    const rawText = String(val || "").trim();
    if (!rawText) return "";

    // same-ish URL normalizer behavior as table parsing (absolute URLs where possible)
    function toAbsMaybe(s) {
        try {
            // if it’s already absolute, URL() keeps it; if it’s relative, it becomes absolute
            return new URL(s, location.href).href;
        } catch {
            return s;
        }
    }

    // URLs inside raw text (not perfect, but good enough)
    const URL_RE = /https?:\/\/[^\s"']+/gi;

    // YouTube links
    const YT_RE =
        /https?:\/\/(?:www\.)?(?:youtube\.com\/(?:watch\?v=[\w-]+(?:&\S*)?|shorts\/[\w-]+|embed\/[\w-]+)|youtu\.be\/[\w-]+(?:\?\S*)?)/gi;

    // PDF URLs (classic)
    const PDF_RE = /https?:\/\/[^\s"']+\.pdf(?:[?#][^\s"']*)?/gi;

    // basic image URL detector
    const IMG_RE =
        /https?:\/\/[^\s"']+\.(?:png|jpg|jpeg|gif|webp|svg)(?:[?#][^\s"']*)?/gi;

    // “pdf-ish” endpoints, similar intent as your isPdfish() in parseTable
    function isPdfishUrlString(s) {
        try {
            const u = new URL(s, location.href);
            const full = u.href.toLowerCase();
            const path = u.pathname.toLowerCase();
            const qs = u.search.toLowerCase();

            return (
                /\.pdf(?:[?#].*)?$/i.test(full) ||
                /\/doc(ument)?\//.test(path) ||
                /\/doc\/\d+/.test(path) ||
                /(?:file|view|download|doc|document|type|mime|format)=.*pdf/.test(qs) ||
                /(?:contenttype|mime)=application\/pdf/.test(qs)
            );
        } catch {
            return false;
        }
    }

    // collect explicit URLs found in text
    const urlsInText = Array.from(rawText.matchAll(URL_RE)).map((m) => m[0]);

    // collect media links
    const ytLinks = Array.from(new Set(Array.from(rawText.matchAll(YT_RE)).map((m) => m[0]))).map(toAbsMaybe);

    const pdfClassic = Array.from(new Set(Array.from(rawText.matchAll(PDF_RE)).map((m) => m[0]))).map(toAbsMaybe);

    // also treat any generic URLs that are pdf-ish (doc endpoints) as PDFs
    const pdfish = urlsInText.filter((u) => isPdfishUrlString(u)).map(toAbsMaybe);

    const pdfLinks = Array.from(new Set([...pdfClassic, ...pdfish]));

    const imgLinks = Array.from(new Set(Array.from(rawText.matchAll(IMG_RE)).map((m) => m[0]))).map(toAbsMaybe);

    // if the entire value is a single URL, normalize it even if it isn't media
    let normalizedStandalone = rawText;
    if (/^(https?:\/\/|\/)/i.test(rawText) && !/\s/.test(rawText)) {
        normalizedStandalone = toAbsMaybe(rawText);
    }

    // cleaned text matches your table behavior: remove media links from displayed text
    const cleanedText = String(normalizedStandalone)
        .replace(YT_RE, "")
        .replace(PDF_RE, "")
        .replace(IMG_RE, "")
        .replace(/\s{2,}/g, " ")
        .trim();

    // assemble parts exactly like parseTable() does (text + media)
    const parts = [];
    if (imgLinks.length > 0 || ytLinks.length > 0 || pdfLinks.length > 0) {
        if (cleanedText) parts.push({ type: "text", val: cleanedText });
        imgLinks.forEach((src) => parts.push({ type: "image", src }));
        ytLinks.forEach((src) => parts.push({ type: "video", src }));
        pdfLinks.forEach((src) => parts.push({ type: "pdf", src }));
        return parts;
    }

    // otherwise just return the cleaned/normalized string
    return cleanedText;
}

// convert JSON into table-like headers/rows
function jsonToTable(input) {
    function firstArrayFromObject(obj) {
        try {
            if (!obj || typeof obj !== "object") return null;
            for (const k of Object.keys(obj)) {
                const v = obj[k];
                if (Array.isArray(v) && v.length) return v;
            }
        } catch {}
        return null;
    }

    function toCell(v) {
        if (v == null) return "";

        // strings get table-like parsing (url normalization + yt/pdf/img parts)
        if (typeof v === "string") {
            return parseApiValueLikeTable(v);
        }

        if (typeof v === "object") {
            try {
                return JSON.stringify(v);
            } catch {
                return String(v);
            }
        }
        return String(v);
    }

    if (Array.isArray(input)) {
        if (input.length === 0) return { headers: [], rows: [] };

        if (input.every((x) => x && typeof x === "object" && !Array.isArray(x))) {
            const keySet = new Set();
            input.forEach((row) => Object.keys(row).forEach((k) => keySet.add(k)));
            const headers = Array.from(keySet);
            const rows = input.map((row) => headers.map((h) => toCell(row[h])));
            return { headers, rows };
        }

        const headers = ["value"];
        const rows = input.map((v) => [toCell(v)]);
        return { headers, rows };
    }

    if (input && typeof input === "object") {
        const arr = firstArrayFromObject(input);
        if (Array.isArray(arr)) return jsonToTable(arr);

        const headers = Object.keys(input);
        const rows = [headers.map((h) => toCell(input[h]))];
        return { headers, rows };
    }

    return { headers: ["value"], rows: [[toCell(input)]] };
}

// listen for updates from background ( email changes, injection data)
chrome.runtime.onMessage.addListener((msg, _sender, _sendResponse) => {
    if (msg?.type === "EMAIL_UPDATED") {
        currentEmail = msg.email || "";
        renderToolbar();
    }
    if (msg?.type === "INJECT_DATA") {
        try {
            const data = msg.payload;
            // reuse existing first table or create a simple one at top of page
            let table = document.querySelector("table");
            if (!table) {
                table = document.createElement("table");
                table.style.borderCollapse = "collapse";
                table.style.margin = "12px 0";
                table.style.width = "100%";
                document.body.prepend(table);
            }
            table.innerHTML = "";
            // build table from data
            if (Array.isArray(data.headers) && data.headers.length) {
                const thead = document.createElement("thead");
                const tr = document.createElement("tr");
                data.headers.forEach((h) => {
                    const th = document.createElement("th");
                    th.textContent = String(h);
                    th.style.border = "1px solid #ccc";
                    th.style.padding = "4px";
                    tr.appendChild(th);
                });
                thead.appendChild(tr);
                table.appendChild(thead);
            }

            const tbody = document.createElement("tbody");
            (data.rows || []).forEach((row) => {
                const tr = document.createElement("tr");
                row.forEach((c) => {
                    const td = document.createElement("td");
                    if (Array.isArray(c)) {
                        try {
                            td.textContent = JSON.stringify(c);
                        } catch {
                            td.textContent = String(c);
                        }
                    } else {
                        td.textContent = String(c);
                    }

                    td.style.border = "1px solid #eee";
                    td.style.padding = "4px";
                    tr.appendChild(td);
                });
                tbody.appendChild(tr);
            });
            table.appendChild(tbody);

            setStatus("Injected ✅");
        } catch {
            setStatus("Inject error");
        }
    }
});
