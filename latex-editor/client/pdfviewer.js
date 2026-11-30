// PDF preview with pdf.js. Double-click a spot to jump to its source line (SyncTeX).
import * as pdfjs from 'pdfjs-dist';
import { h } from './ui.js';

pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';

/** Close a pdf.js document (in pdf.js 5+ this goes through its loading task). */
function closeDoc(d) {
  try { (d?.loadingTask?.destroy ? d.loadingTask.destroy() : d?.destroy?.())?.catch?.(() => {}); } catch { /* already closed */ }
}

export function createPdfViewer(container, { onInverseSearch }) {
  const zoomLabel = h('span.small.muted', { style: { minWidth: '44px', textAlign: 'center' } }, '100%');
  const pageLabel = h('span.small.muted', '');
  const fileLabel = h('span.small', { style: { fontWeight: '600', marginLeft: '8px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, '');
  const pages = h('div.pdf-pages');
  const stale = h('div.pdf-stale.hidden', 'Compile failed: showing the last good PDF');
  const scroller = h('div.pdf-scroll', stale, pages, h('div.pdf-empty', 'Compile to see the PDF here.'));
  const emptyNote = scroller.lastChild;

  let doc = null;
  let scale = null; // null = fit width
  let effectiveScale = 1;
  let pageViews = []; // { el, canvas, page, viewport, rendered, width, height }
  let observer = null;
  let renderGen = 0;

  const toolbar = h('div.pdf-toolbar',
    h('button.btn.sm.icon.ghost', { title: 'Zoom out', onclick: () => setZoom((effectiveScale || 1) / 1.15) }, '−'),
    zoomLabel,
    h('button.btn.sm.icon.ghost', { title: 'Zoom in', onclick: () => setZoom((effectiveScale || 1) * 1.15) }, '+'),
    h('button.btn.sm.ghost', { title: 'Fit page width', onclick: () => setZoom(null) }, 'Fit'),
    fileLabel,
    h('span.grow'),
    pageLabel,
    h('span.small.muted', { title: 'Double-click in the PDF to jump to the source. Alt+J in the editor jumps to the PDF.' }, ' · double-click to find in source'),
    h('a.btn.sm.ghost', { href: '#', title: 'Open the PDF in a new tab (to print or download)', onclick: (e) => { e.preventDefault(); if (doc) window.open(currentUrl, '_blank'); } }, '↗'));
  container.append(toolbar, scroller);

  let currentUrl = null;

  function fitScale(viewport1) {
    const avail = scroller.clientWidth - 28;
    return Math.max(0.3, Math.min(4, avail / viewport1.width));
  }

  async function layout() {
    const gen = ++renderGen;
    if (!doc) return;
    const anchor = topAnchor();
    pages.textContent = '';
    pageViews = [];
    observer?.disconnect();
    observer = new IntersectionObserver((entries) => {
      for (const e of entries) if (e.isIntersecting) renderPage(pageViews[Number(e.target.dataset.index)], gen);
    }, { root: scroller, rootMargin: '600px 0px' });
    const first = await doc.getPage(1);
    effectiveScale = scale ?? fitScale(first.getViewport({ scale: 1 }));
    zoomLabel.textContent = `${Math.round(effectiveScale * 100)}%`;
    for (let i = 1; i <= doc.numPages; i++) {
      const page = i === 1 ? first : await doc.getPage(i);
      if (gen !== renderGen) return;
      const viewport = page.getViewport({ scale: effectiveScale });
      const el = h('div.pdf-page', { 'data-index': i - 1, style: { width: `${viewport.width}px`, height: `${viewport.height}px` } });
      el.addEventListener('dblclick', (e) => {
        const rect = el.getBoundingClientRect();
        const x = (e.clientX - rect.left) / effectiveScale;
        const y = (e.clientY - rect.top) / effectiveScale;
        onInverseSearch?.(i, x, y);
      });
      pages.append(el);
      pageViews.push({ el, page, viewport, rendered: false });
      observer.observe(el);
    }
    pageLabel.textContent = `${doc.numPages} page${doc.numPages === 1 ? '' : 's'}`;
    restoreAnchor(anchor);
  }

  async function renderPage(pv, gen) {
    if (!pv || pv.rendered || gen !== renderGen) return;
    pv.rendered = true;
    const ratio = window.devicePixelRatio || 1;
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(pv.viewport.width * ratio);
    canvas.height = Math.floor(pv.viewport.height * ratio);
    canvas.style.width = `${pv.viewport.width}px`;
    canvas.style.height = `${pv.viewport.height}px`;
    try {
      await pv.page.render({
        canvas,
        viewport: pv.viewport,
        transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : undefined,
      }).promise;
      if (gen === renderGen) pv.el.append(canvas);
    } catch { pv.rendered = false; }
  }

  // Keep the reader's place across recompiles and zooms.
  function topAnchor() {
    if (!pageViews.length) return null;
    const top = scroller.scrollTop;
    for (let i = 0; i < pageViews.length; i++) {
      const el = pageViews[i].el;
      if (el.offsetTop + el.offsetHeight > top) return { index: i, frac: (top - el.offsetTop) / el.offsetHeight };
    }
    return null;
  }
  function restoreAnchor(a) {
    if (!a || !pageViews[a.index]) return;
    const el = pageViews[a.index].el;
    scroller.scrollTop = el.offsetTop + a.frac * el.offsetHeight;
  }

  function setZoom(next) {
    scale = next === null ? null : Math.max(0.3, Math.min(4, next));
    layout();
  }

  let resizeTimer;
  new ResizeObserver(() => {
    if (scale !== null || !doc) return;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(layout, 150);
  }).observe(scroller);

  return {
    async load(url) {
      currentUrl = url;
      try {
        const task = pdfjs.getDocument({ url, isEvalSupported: false });
        const next = await task.promise;
        const old = doc;
        doc = next;
        emptyNote.classList.add('hidden');
        stale.classList.add('hidden');
        await layout();
        closeDoc(old);
      } catch (e) {
        if (!doc) { emptyNote.textContent = 'No PDF yet. Compile to create one.'; emptyNote.classList.remove('hidden'); }
      }
    },
    /** Show (message) or hide (null) the "compile failed" banner above the PDF. */
    markStale(message) {
      stale.textContent = message || '';
      stale.classList.toggle('hidden', !message || !doc);
    },
    /** Which document the PDF comes from. */
    setLabel(file) { fileLabel.textContent = file ? `PDF of ${file}` : ''; fileLabel.title = fileLabel.textContent; },
    /** Scroll to a SyncTeX position (page, y from top in PDF points) and flash a marker. */
    showPosition(page, y, height = 12) {
      const pv = pageViews[page - 1];
      if (!pv) return;
      const top = pv.el.offsetTop + (y - height - 6) * effectiveScale;
      scroller.scrollTo({ top: Math.max(0, top - scroller.clientHeight / 3), behavior: 'smooth' });
      const mark = h('div.pdf-mark', { style: { top: `${(y - height - 3) * effectiveScale}px`, height: `${(height + 8) * effectiveScale}px` } });
      pv.el.append(mark);
      setTimeout(() => mark.remove(), 2300);
    },
    clear(message) {
      closeDoc(doc); doc = null; pages.textContent = ''; pageViews = [];
      stale.classList.add('hidden');
      emptyNote.textContent = message || 'Compile to see the PDF here.';
      emptyNote.classList.toggle('error', Boolean(message));
      emptyNote.classList.remove('hidden');
    },
  };
}
