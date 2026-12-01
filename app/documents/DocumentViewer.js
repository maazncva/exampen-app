"use client";
import { useCallback, useEffect, useRef, useState } from "react";

const PDFJS_VERSION = "3.11.174";

// How long the reading area stays covered after a screenshot/print/save
// shortcut is pressed.
const SHIELD_MS = 1500;

// Fetches the PDF bytes for either a standalone document (stored in Supabase,
// streamed through our own route) or a course PDF (stored in Bunny Storage --
// the server checks enrollment, hands back a short-lived signed link, and we
// download it from Bunny directly).
async function loadPdfBytes({ documentId, coursePdfId }) {
  if (coursePdfId) {
    const tokenRes = await fetch("/api/course-pdf-url", {
      method: "POST",
      body: JSON.stringify({ pdfId: coursePdfId })
    });
    const json = await tokenRes.json().catch(() => ({}));
    if (!tokenRes.ok || !json.url) throw new Error(json.error || "Failed to load document");
    const fileRes = await fetch(json.url, { cache: "no-store" });
    if (!fileRes.ok) throw new Error("Failed to download document from storage");
    return fileRes.arrayBuffer();
  }

  const res = await fetch(`/api/documents/${documentId}/file`);
  if (!res.ok) {
    const json = await res.json().catch(() => ({}));
    throw new Error(json.error || "Failed to load document");
  }
  return res.arrayBuffer();
}

// Tiles the viewer's name/email/date across the page. Dark text with a light
// outline so it shows up on white PDF pages AND dark ones. A screenshot or
// phone photo of any page therefore always says who it came from.
function buildWatermark(text) {
  const watermark = document.createElement("div");
  watermark.setAttribute("aria-hidden", "true");
  watermark.style.cssText = `
    position: absolute; inset: -20%; display: flex; flex-wrap: wrap; align-content: space-around;
    justify-content: space-around; gap: 28px 40px; overflow: hidden; pointer-events: none; user-select: none;
    transform: rotate(-28deg);
  `;
  for (let i = 0; i < 60; i++) {
    const span = document.createElement("span");
    span.textContent = text;
    span.style.cssText = `
      color: rgba(40, 40, 60, 0.20); font-size: 14px; font-weight: 700; white-space: nowrap;
      text-shadow: 0 0 1px rgba(255, 255, 255, 0.35);
    `;
    watermark.appendChild(span);
  }
  return watermark;
}

export default function DocumentViewer({ documentId, coursePdfId, watermarkText }) {
  const containerRef = useRef(null);
  const shieldTimer = useRef(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  // "flash" = briefly covered after a blocked shortcut; "away" = covered
  // while the window isn't focused / the tab isn't visible.
  const [shield, setShield] = useState(null);

  const flashShield = useCallback(() => {
    setShield("flash");
    clearTimeout(shieldTimer.current);
    shieldTimer.current = setTimeout(() => setShield((s) => (s === "flash" ? null : s)), SHIELD_MS);
  }, []);

  // ---- Render the PDF onto canvases (no text layer, so nothing to select/copy) ----
  useEffect(() => {
    let cancelled = false;

    async function render() {
      try {
        const pdfjsLib = await import("pdfjs-dist/legacy/build/pdf");
        pdfjsLib.GlobalWorkerOptions.workerSrc =
          `https://cdnjs.cloudflare.com/ajax/libs/pdf.js/${PDFJS_VERSION}/pdf.worker.min.js`;

        let arrayBuffer = await loadPdfBytes({ documentId, coursePdfId });
        const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
        arrayBuffer = null; // don't keep the raw file around in the page
        if (cancelled) return;

        const container = containerRef.current;
        container.innerHTML = "";

        for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
          const page = await pdf.getPage(pageNum);
          const viewport = page.getViewport({ scale: 1.4 });

          const pageWrapper = document.createElement("div");
          pageWrapper.style.cssText = "position: relative; margin-bottom: 16px; line-height: 0; overflow: hidden; border-radius: 8px;";

          const canvas = document.createElement("canvas");
          canvas.width = viewport.width;
          canvas.height = viewport.height;
          canvas.draggable = false;
          canvas.style.cssText = "width: 100%; height: auto; display: block; pointer-events: none;";
          const ctx = canvas.getContext("2d");
          await page.render({ canvasContext: ctx, viewport }).promise;
          if (cancelled) return;

          pageWrapper.appendChild(canvas);
          pageWrapper.appendChild(buildWatermark(watermarkText));
          container.appendChild(pageWrapper);
        }

        pdf.destroy();
        if (!cancelled) setLoading(false);
      } catch (e) {
        if (!cancelled) {
          setError(e.message || "Failed to load document");
          setLoading(false);
        }
      }
    }

    render();
    return () => {
      cancelled = true;
    };
  }, [documentId, coursePdfId, watermarkText]);

  // ---- Block save/print/copy shortcuts and cover the page on screenshot attempts ----
  useEffect(() => {
    function onKeyDown(e) {
      const key = (e.key || "").toLowerCase();
      const mod = e.ctrlKey || e.metaKey;

      // Save, print, copy, select all, view source, open devtools shortcuts.
      if (mod && ["s", "p", "c", "a", "u"].includes(key)) {
        e.preventDefault();
        e.stopPropagation();
        if (key === "p" || key === "s") flashShield();
        return;
      }
      if (mod && e.shiftKey && ["i", "j", "c"].includes(key)) {
        e.preventDefault();
        return;
      }
      if (key === "f12") {
        e.preventDefault();
        return;
      }

      // macOS screenshots (Cmd+Shift+3/4/5) and Windows Snipping Tool
      // (Win+Shift+S) start with these modifiers held -- cover the page.
      if ((e.metaKey && e.shiftKey) || (key === "meta" && e.shiftKey) || (key === "shift" && e.metaKey)) {
        flashShield();
      }
    }

    function onKeyUp(e) {
      // PrintScreen only reliably fires on key up. Cover the page and try to
      // overwrite whatever just went to the clipboard.
      if (e.key === "PrintScreen") {
        flashShield();
        try {
          navigator.clipboard?.writeText?.("Screenshots of this document are not allowed.").catch(() => {});
        } catch {}
      }
    }

    function onBlur() {
      setShield("away");
    }
    function onFocus() {
      setShield((s) => (s === "away" ? null : s));
    }
    function onVisibility() {
      if (document.hidden) setShield("away");
    }
    function onBeforePrint() {
      setShield("away");
    }
    function blockEvent(e) {
      e.preventDefault();
    }

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", onFocus);
    window.addEventListener("beforeprint", onBeforePrint);
    document.addEventListener("visibilitychange", onVisibility);
    document.addEventListener("copy", blockEvent);
    document.addEventListener("cut", blockEvent);
    document.addEventListener("dragstart", blockEvent);
    document.body.classList.add("protected-document");

    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("beforeprint", onBeforePrint);
      document.removeEventListener("visibilitychange", onVisibility);
      document.removeEventListener("copy", blockEvent);
      document.removeEventListener("cut", blockEvent);
      document.removeEventListener("dragstart", blockEvent);
      document.body.classList.remove("protected-document");
      clearTimeout(shieldTimer.current);
    };
  }, [flashShield]);

  return (
    <div
      onContextMenu={(e) => e.preventDefault()}
      onDragStart={(e) => e.preventDefault()}
      className="protected-viewer"
      style={{ userSelect: "none", WebkitUserSelect: "none", WebkitTouchCallout: "none", position: "relative" }}
    >
      {loading && <p style={{ color: "#999" }}>Loading document...</p>}
      {error && <div className="error">{error}</div>}
      <div
        ref={containerRef}
        style={{ filter: shield ? "blur(24px)" : "none", transition: "filter 80ms" }}
      />
      {shield && (
        <div
          onClick={() => setShield(null)}
          style={{
            position: "fixed", inset: 0, zIndex: 9999, background: "#0b0d12",
            display: "flex", alignItems: "center", justifyContent: "center", textAlign: "center",
            color: "#bbb", fontSize: 16, padding: 24, cursor: "pointer"
          }}
        >
          {shield === "flash"
            ? "Screenshots, printing and saving are not allowed for this document."
            : "Document hidden — click here to continue reading."}
        </div>
      )}
    </div>
  );
}
