import { $, el, initShell, ctrl, group, toast, drawer, download, copy, debounce, clamp, bytes, slug, fileToText, sound } from '../ui.js';
import * as P from '../core/path.js';
import { uid, escapeXML, loadImage, trace, svgToPng } from '../core/vector.js';

const KEY = 'punzon.svg.doc';
const TOOLS = [
  { id: 'select', label: 'Mover', key: 'V', hint: 'Toca una forma para seleccionarla y arrástrala. Sobre el vacío, arrastra para desplazar el lienzo.' },
  { id: 'free', label: 'Trazo', key: 'F', hint: 'Dibuja con el dedo. Al soltar se suaviza y se convierte en contorno relleno con el grosor actual.' },
  { id: 'pen', label: 'Pluma', key: 'P', hint: 'Toca para colocar nodos; arrastra antes de soltar para curvar. Toca el primer nodo o pulsa «Cerrar trazo».' },
  { id: 'rect', label: 'Rect', key: 'R', hint: 'Arrastra para crear un rectángulo.' },
  { id: 'ellipse', label: 'Elipse', key: 'E', hint: 'Arrastra para crear una elipse. Dos concéntricas más «Hueco» forman un anillo.' },
  { id: 'node', label: 'Nodo', key: 'N', hint: 'Arrastra puntos y manejadores. Supr borra el nodo. Sobre el relleno, arrastra la forma completa.' },
  { id: 'erase', label: 'Borrar', key: 'X', hint: 'Toca una forma para eliminarla. El aviso ofrece deshacer.' }
];
const S = {
  cfg: null, objects: [], sel: null, tool: 'free', view: { k: 1, tx: 0, ty: 0 }, w: 0, h: 0, sized: false,
  undo: [], redo: [], drag: null, dragId: null, pointers: new Map(), pinch: null,
  pen: null, free: null, shape: null, node: null, xfActive: false, xfTimer: null,
  opt: { zoom: 100, scale: 100, rotate: 0, skew: 0, strokeW: 14, simplify: 1.2, round: .35, precision: 2, opacity: 1, fill: '#F2A03D', stroke: '#2BD9E8', grid: true, box: true, bg: 'oscuro', quality: 'alta', smooth: .5 },
  last: { scale: 100, rotate: 0, skew: 0 }, q: { tol: .5, seg: 20 }
};
const stage = $('#stage'), world = $('#world');
const L = { grid: $('#gridLayer'), box: $('#boxLayer'), obj: $('#objLayer'), sel: $('#selLayer') };
const NS = 'http://www.w3.org/2000/svg';
const mk = (t, a) => { const n = document.createElementNS(NS, t); for (const [k, v] of Object.entries(a)) n.setAttribute(k, v); return n; };
const rp = (v) => { const f = Math.pow(10, S.opt.precision); return Math.round(v * f) / f; };
const vis = () => S.objects.filter((o) => o.visible !== false);
const targets = () => { const s = S.objects.find((o) => o.id === S.sel); return s ? [s] : vis(); };
const bgColor = () => (S.opt.bg === 'claro' ? '#F3EAD9' : S.opt.bg === 'transparente' ? null : '#0B0F16');
const bump = (o) => { o._rev = (o._rev || 0) + 1; };
const countContours = (list) => list.reduce((n, o) => { try { return n + contoursOf(o).length; } catch { return n; } }, 0);

function xfUndo() {
  if (!S.xfActive) { pushUndo(); S.xfActive = true; }
  clearTimeout(S.xfTimer);
  S.xfTimer = setTimeout(() => { S.xfActive = false; }, 420);
}

/* ---------- geometría con caché ---------- */
const CC = new WeakMap();
const geomSig = () => `${S.opt.simplify}|${S.opt.round}|${S.q.tol}|${S.q.seg}`;
function contoursOf(o) {
  const key = `${o._rev || 0}|${geomSig()}|${o.mode || 'nest'}|${o.raw ? 1 : 0}`;
  const hit = CC.get(o);
  if (hit && hit.key === key) return hit.cs;
  let cs;
  if (o.kind === 'poly') {
    const thin = P.rdp(o.pts, S.opt.simplify);
    const use = thin.length > 2 ? thin : o.pts;
    cs = o.width > 0 ? P.orient(P.strokeContours(use, o.width, !!o.closed, S.q.seg), 'union') : [P.roundPolygon(use, S.opt.round)];
  } else cs = P.segsToContours(P.parsePath(o.d), S.q.tol);
  if (!o.raw) cs = P.orient(cs, o.mode);
  CC.set(o, { key, cs });
  return cs;
}
const roundContours = (cs) => cs.map((c) => c.map((p) => ({ x: rp(p.x), y: rp(p.y), on: p.on })));
const dOf = (o) => (o.kind === 'poly' ? P.contoursToD(roundContours(contoursOf(o))) : o.d);
function bboxOf(list) {
  const cs = [];
  for (const o of list) { try { cs.push(...contoursOf(o)); } catch {} }
  return cs.length ? P.contoursBBox(cs) : { x0: 0, y0: 0, x1: 400, y1: 300, w: 400, h: 300 };
}
const T = (m, x, y) => ({ x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f });
function xform(o, m) {
  if (o.kind === 'poly') o.pts = o.pts.map(([x, y]) => { const q = T(m, x, y); return [rp(q.x), rp(q.y)]; });
  else o.d = P.segsToD(P.applyMatrix(P.parsePath(o.d), m));
  const det = Math.sqrt(Math.abs(m.a * m.d - m.b * m.c)) || 1;
  if (o.kind === 'poly' && o.width > 0) o.width = Math.max(.5, o.width * det);
  if (o.strokeW > 0) o.strokeW = Math.max(0, o.strokeW * det);
  bump(o);
}
function filledAt(p, cs) {
  let w = 0;
  for (const c of cs) { const poly = P.flatten(c, 6); if (poly.length > 2 && P.pointInPoly(p, poly)) w += P.area(poly) >= 0 ? 1 : -1; }
  return w !== 0;
}
function objectAt(p) {
  const list = vis();
  for (let i = list.length - 1; i >= 0; i--) {
    let cs; try { cs = contoursOf(list[i]); } catch { continue; }
    if (!cs.length) continue;
    if (filledAt(p, cs)) return list[i];
    const bb = P.contoursBBox(cs), pad = 10 / S.view.k;
    if (p.x >= bb.x0 - pad && p.x <= bb.x1 + pad && p.y >= bb.y0 - pad && p.y <= bb.y1 + pad) return list[i];
  }
  return null;
}
function collectNodes() {
  const out = [];
  for (const o of vis()) {
    if (o.kind === 'poly') { o.pts.forEach((p, i) => out.push({ objId: o.id, obj: o, kind: 'pt', si: i, x: p[0], y: p[1] })); continue; }
    let prev = { x: 0, y: 0 };
    P.parsePath(o.d).forEach((s, i) => {
      if (s.cmd === 'Z') return;
      if (s.cmd === 'C') {
        out.push({ objId: o.id, obj: o, kind: 'c1', si: i, x: s.x1, y: s.y1, ax: prev.x, ay: prev.y });
        out.push({ objId: o.id, obj: o, kind: 'c2', si: i, x: s.x2, y: s.y2, ax: s.x, ay: s.y });
      } else if (s.cmd === 'Q') out.push({ objId: o.id, obj: o, kind: 'c1', si: i, x: s.x1, y: s.y1, ax: s.x, ay: s.y });
      out.push({ objId: o.id, obj: o, kind: 'anchor', si: i, x: s.x, y: s.y });
      prev = { x: s.x, y: s.y };
    });
  }
  return out;
}
function nearestNode(p, tol) {
  let best = null, bd = tol;
  for (const n of collectNodes()) { const d = Math.hypot(n.x - p.x, n.y - p.y); if (d < bd) { bd = d; best = n; } }
  return best;
}

/* ---------- estado ---------- */
function pushUndo() { S.undo.push(JSON.stringify(S.objects)); if (S.undo.length > 60) S.undo.shift(); S.redo.length = 0; }
function undo() { if (!S.undo.length) return toast('Nada que deshacer.', 'info'); S.redo.push(JSON.stringify(S.objects)); S.objects = JSON.parse(S.undo.pop()); commit(); }
function redo() { if (!S.redo.length) return toast('Nada que rehacer.', 'info'); S.undo.push(JSON.stringify(S.objects)); S.objects = JSON.parse(S.redo.pop()); commit(); }
function commit() { render(); renderObjects(); save(); sound.play('commit'); }
const save = debounce(() => {
  $('#saveState').textContent = 'guardando…';
  try { localStorage.setItem(KEY, JSON.stringify({ objects: S.objects, opt: S.opt })); $('#saveState').textContent = 'guardado'; }
  catch { $('#saveState').textContent = 'sin almacén'; }
}, 500);
const newObj = (kind, extra) => Object.assign({ id: uid(), name: kind === 'poly' ? 'polilínea' : 'path', kind, mode: 'nest', raw: false, fill: S.opt.fill, stroke: 'none', strokeW: 0, opacity: 1, visible: true, _rev: 0 }, extra);
function resetXf() { S.opt.scale = 100; S.opt.rotate = 0; S.opt.skew = 0; S.last = { scale: 100, rotate: 0, skew: 0 }; }

/* ---------- herramientas ---------- */
function buildTools() {
  const g = $('#toolGrid'); g.innerHTML = '';
  for (const t of TOOLS) g.append(el('button', { class: 'tool', 'aria-pressed': t.id === S.tool, dataset: { tool: t.id }, onclick: () => setTool(t.id) }, t.label, el('small', {}, t.key)));
  setTool(S.tool);
}
function setTool(id) {
  S.tool = id; S.pen = null; S.free = null; S.shape = null; S.node = null;
  $('#commitPenBtn').hidden = true;
  $$('.tool').forEach((b) => b.setAttribute('aria-pressed', b.dataset.tool === id));
  $('#toolHint').textContent = TOOLS.find((t) => t.id === id)?.hint || '';
  render();
}
const $$ = (s) => [...document.querySelectorAll(s)];

function penDown(p) {
  const x = rp(p.x), y = rp(p.y);
  if (!S.pen) { pushUndo(); S.pen = { segs: [{ cmd: 'M', x, y }], out: null, anchor: { x, y }, dragging: true }; $('#commitPenBtn').hidden = false; render(); return; }
  const first = S.pen.segs[0];
  if (S.pen.segs.length > 2 && Math.hypot(x - first.x, y - first.y) * S.view.k < 18) {
    const o = S.pen.out || { x, y };
    S.pen.segs.push({ cmd: 'C', x1: o.x, y1: o.y, x2: first.x, y2: first.y, x: first.x, y: first.y }, { cmd: 'Z' });
    commitPen(); return;
  }
  const prev = S.pen.segs[S.pen.segs.length - 1], o = S.pen.out || { x: prev.x, y: prev.y };
  S.pen.segs.push({ cmd: 'C', x1: o.x, y1: o.y, x2: x, y2: y, x, y });
  S.pen.anchor = { x, y }; S.pen.out = null; S.pen.dragging = true; render();
}
function commitPen() {
  if (!S.pen) return;
  if (S.pen.segs.length > 1) S.objects.push(newObj('path', { d: P.segsToD(S.pen.segs), name: 'pluma' }));
  S.pen = null; $('#commitPenBtn').hidden = true; commit();
}

/* ---------- composiciones ---------- */
function preset(id) {
  const O = [];
  const path = (segs, fill, extra) => O.push(newObj('path', Object.assign({ d: P.segsToD(segs), fill }, extra)));
  const poly = (pts, width, fill, extra) => O.push(newObj('poly', Object.assign({ pts, width, closed: false, fill }, extra)));
  if (id === 'onda') {
    const wave = (y, amp, n) => Array.from({ length: n }, (_, i) => [40 + i * (520 / (n - 1)), y + Math.sin(i * .9) * amp]);
    poly(wave(120, 46, 14), 26, '#F2A03D', { name: 'onda grave' });
    poly(wave(230, 30, 18), 14, '#2BD9E8', { name: 'onda media' });
    poly(wave(320, 18, 24), 7, '#FF3D8B', { name: 'onda aguda' });
  } else if (id === 'reticula') {
    for (let r = 0; r < 4; r++) for (let c = 0; c < 5; c++) {
      if ((r + c) % 2) continue;
      path(P.rectSegs(40 + c * 104, 40 + r * 84, 84, 64), ['#F2A03D', '#2BD9E8', '#A8E85C', '#5B8CFF'][r], { name: `módulo ${r + 1}-${c + 1}` });
    }
  } else if (id === 'espiral') {
    poly(Array.from({ length: 90 }, (_, i) => { const a = i * .34, r = 8 + i * 2.5; return [300 + Math.cos(a) * r, 220 + Math.sin(a) * r]; }), 9, '#2BD9E8', { name: 'espiral' });
  } else {
    path([...P.ellipseSegs(300, 220, 180, 180), ...P.ellipseSegs(300, 220, 132, 132)], '#F2A03D', { name: 'anillo' });
    path([{ cmd: 'M', x: 300, y: 70 }, { cmd: 'L', x: 400, y: 250 }, { cmd: 'L', x: 200, y: 250 }, { cmd: 'Z' }], '#FF3D8B', { name: 'cuña' });
    path(P.rectSegs(120, 300, 360, 22), '#2BD9E8', { name: 'barra base' });
    path(P.rectSegs(120, 336, 200, 12), '#A8E85C', { name: 'barra corta' });
    poly([[440, 300], [500, 336], [440, 372]], 12, '#5B8CFF', { name: 'nodo guía' });
  }
  return O;
}

/* ---------- importación ---------- */
function readSVG(text) {
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  if (doc.querySelector('parsererror')) throw new Error('XML inválido: el SVG no se pudo analizar.');
  const root = doc.documentElement;
  if (!root || root.tagName.toLowerCase() !== 'svg') throw new Error('El documento no tiene un <svg> raíz.');
  const defs = new Map(); root.querySelectorAll('[id]').forEach((n) => defs.set(n.id, n));
  const out = [], warns = [];
  const styleOf = (n, prop) => {
    const st = n.getAttribute && n.getAttribute('style');
    if (st) { const m = new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`).exec(st); if (m) return m[1].trim(); }
    let cur = n;
    while (cur && cur.getAttribute) { const v = cur.getAttribute(prop); if (v) return v; cur = cur.parentElement; }
    return null;
  };
  const num = (n, a, d = 0) => parseFloat(n.getAttribute(a) ?? d) || 0;
  const shape = (n) => {
    const t = n.tagName.toLowerCase();
    if (t === 'path') return P.parsePath(n.getAttribute('d') || '');
    if (t === 'rect') return P.rectSegs(num(n, 'x'), num(n, 'y'), num(n, 'width'), num(n, 'height'));
    if (t === 'circle') return P.ellipseSegs(num(n, 'cx'), num(n, 'cy'), num(n, 'r'), num(n, 'r'));
    if (t === 'ellipse') return P.ellipseSegs(num(n, 'cx'), num(n, 'cy'), num(n, 'rx'), num(n, 'ry'));
    if (t === 'line') return [{ cmd: 'M', x: num(n, 'x1'), y: num(n, 'y1') }, { cmd: 'L', x: num(n, 'x2'), y: num(n, 'y2') }];
    if (t === 'polygon' || t === 'polyline') {
      const v = (n.getAttribute('points') || '').match(/-?(?:\d*\.\d+|\d+)/g)?.map(Number) || [];
      const s = [];
      for (let i = 0; i + 1 < v.length; i += 2) s.push({ cmd: i ? 'L' : 'M', x: v[i], y: v[i + 1] });
      if (t === 'polygon' && s.length) s.push({ cmd: 'Z' });
      return s;
    }
    return null;
  };
  const walk = (n, mat, depth) => {
    if (depth > 24) return;
    const tag = n.tagName.toLowerCase();
    if (['defs', 'metadata', 'title', 'desc', 'style'].includes(tag)) return;
    if (styleOf(n, 'display') === 'none') return;
    const m = P.matMul(mat, P.parseTransform(n.getAttribute('transform')));
    if (tag === 'use') {
      const ref = defs.get((n.getAttribute('href') || n.getAttribute('xlink:href') || '').replace('#', ''));
      if (ref) walk(ref, P.matMul(m, { a: 1, b: 0, c: 0, d: 1, e: num(n, 'x'), f: num(n, 'y') }), depth + 1);
      else warns.push('<use> sin destino.');
      return;
    }
    if (tag === 'image') { warns.push('Imagen raster incrustada: usa «Vectorizar».'); return; }
    if (tag === 'text' || tag === 'tspan') { warns.push('Hay <text>: conviértelo a trazados antes de importar.'); return; }
    const segs = shape(n);
    if (segs && segs.length) {
      const moved = P.applyMatrix(segs, m);
      const fill = styleOf(n, 'fill'), stroke = styleOf(n, 'stroke');
      const sw = parseFloat(styleOf(n, 'stroke-width') || '0') || 0;
      const op = parseFloat(styleOf(n, 'opacity') ?? '1');
      const scale = Math.sqrt(Math.abs(m.a * m.d - m.b * m.c)) || 1;
      if (fill === 'none' && stroke && stroke !== 'none') {
        const closed = /z\s*$/i.test((n.getAttribute('d') || '').trim()) || ['rect', 'circle', 'ellipse', 'polygon'].includes(tag);
        for (const c of P.segsToContours(moved, S.q.tol)) {
          const pts = c.filter((p) => p.on).map((p) => [rp(p.x), rp(p.y)]);
          if (pts.length > 1) out.push(newObj('poly', { pts, width: Math.max(1, (sw || 2) * scale), closed, fill: stroke, name: 'trazo importado' }));
        }
      } else {
        out.push(newObj('path', {
          d: P.segsToD(moved), fill: fill && fill !== 'none' ? fill : S.opt.fill,
          stroke: stroke && stroke !== 'none' ? stroke : 'none', strokeW: sw * scale,
          opacity: Number.isFinite(op) ? clamp(op, 0, 1) : 1, name: tag
        }));
      }
      return;
    }
    for (const c of n.children) walk(c, m, depth + 1);
  };
  walk(root, P.matIdentity(), 0);
  if (!out.length) throw new Error('No se encontraron formas importables.');
  return { objects: out, warns };
}

/* ---------- vista ---------- */
function sizeStage() { const r = stage.getBoundingClientRect(); S.w = Math.max(1, r.width); S.h = Math.max(1, r.height); stage.setAttribute('viewBox', `0 0 ${S.w} ${S.h}`); }
function fit() {
  const bb = bboxOf(vis());
  const k = clamp(Math.min(S.w / (bb.w + 120), S.h / (bb.h + 120)), .05, 8);
  S.view.k = k;
  S.view.tx = (S.w - bb.w * k) / 2 - bb.x0 * k;
  S.view.ty = (S.h - bb.h * k) / 2 - bb.y0 * k;
  S.opt.zoom = Math.round(k * 100); syncZoom();
}
function zoomTo(k, cx = S.w / 2, cy = S.h / 2) {
  const old = S.view.k; k = clamp(k, .05, 8);
  S.view.tx = cx - ((cx - S.view.tx) / old) * k;
  S.view.ty = cy - ((cy - S.view.ty) / old) * k;
  S.view.k = k; S.opt.zoom = Math.round(k * 100); syncZoom(); render();
}
function syncZoom() {
  $('#zoomOut').textContent = `${Math.round(S.view.k * 100)}%`;
  const z = $('#controls input[id^=c_zoom]');
  if (z) { z.value = Math.round(S.view.k * 100); z.style.setProperty('--p', `${((z.value - 5) / 795) * 100}%`); }
}
const toUser = (e) => { const m = world.getScreenCTM(); if (!m) return { x: 0, y: 0 }; const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse()); return { x: p.x, y: p.y }; };

function render() {
  const k = S.view.k;
  world.setAttribute('transform', `translate(${S.view.tx},${S.view.ty}) scale(${k})`);
  for (const l of Object.values(L)) l.textContent = '';
  const bb = bboxOf(vis());
  const x0 = bb.x0 - 200, x1 = bb.x1 + 200, y0 = bb.y0 - 200, y1 = bb.y1 + 200;

  const bg = bgColor();
  if (bg) L.grid.append(mk('rect', { x: bb.x0 - 40, y: bb.y0 - 40, width: bb.w + 80, height: bb.h + 80, fill: bg, rx: 6 }));
  if (S.opt.grid) {
    const step = k * 50 < 7 ? (k * 100 < 7 ? 200 : 100) : 50;
    let d = '';
    for (let x = Math.ceil(x0 / step) * step; x <= x1; x += step) d += `M${x} ${y0}V${y1}`;
    for (let y = Math.ceil(y0 / step) * step; y <= y1; y += step) d += `M${x0} ${y}H${x1}`;
    L.grid.append(mk('path', { d, stroke: bg === '#F3EAD9' ? '#CFC6B8' : '#1C2331', 'stroke-width': 1, 'vector-effect': 'non-scaling-stroke', fill: 'none' }));
  }
  if (S.opt.box) L.box.append(mk('rect', { x: bb.x0, y: bb.y0, width: Math.max(1, bb.w), height: Math.max(1, bb.h), fill: 'none', stroke: '#A8E85C', 'stroke-width': 1, opacity: .6, 'stroke-dasharray': '7 6', 'vector-effect': 'non-scaling-stroke' }));

  let points = 0;
  for (const o of vis()) {
    let cs; try { cs = contoursOf(o); } catch { continue; }
    if (!cs.length) continue;
    points += cs.reduce((s, c) => s + c.length, 0);
    L.obj.append(mk('path', {
      d: P.contoursToD(roundContours(cs)), 'fill-rule': 'nonzero',
      fill: o.fill || 'none', stroke: o.stroke && o.stroke !== 'none' ? o.stroke : 'none',
      'stroke-width': o.strokeW || 0, opacity: clamp(o.opacity ?? 1, 0, 1)
    }));
  }

  const r = 5 / k, hr = 4 / k;
  const s = S.objects.find((o) => o.id === S.sel);
  if (s && s.visible !== false) {
    try {
      const cs = contoursOf(s);
      if (cs.length) {
        const b = P.contoursBBox(cs), pad = 6 / k;
        L.sel.append(mk('rect', { x: b.x0 - pad, y: b.y0 - pad, width: b.w + pad * 2, height: b.h + pad * 2, fill: 'none', stroke: '#2BD9E8', 'stroke-width': 1.5, 'vector-effect': 'non-scaling-stroke' }));
      }
    } catch {}
  }
  if (S.tool === 'node') {
    const nodes = collectNodes();
    for (const n of nodes) if (n.kind !== 'anchor' && n.kind !== 'pt') {
      L.sel.append(mk('path', { d: `M${n.ax} ${n.ay}L${n.x} ${n.y}`, stroke: '#FF3D8B', 'stroke-width': 1, opacity: .75, 'vector-effect': 'non-scaling-stroke' }));
      L.sel.append(mk('circle', { cx: n.x, cy: n.y, r: hr, fill: '#0B0F16', stroke: '#FF3D8B', 'stroke-width': 1.5, 'vector-effect': 'non-scaling-stroke' }));
    }
    for (const n of nodes) if (n.kind === 'anchor' || n.kind === 'pt') {
      const on = S.node && S.node.objId === n.objId && S.node.si === n.si && S.node.kind === n.kind;
      L.sel.append(mk('rect', { x: n.x - r, y: n.y - r, width: r * 2, height: r * 2, fill: on ? '#A8E85C' : '#0B0F16', stroke: on ? '#A8E85C' : '#F3EAD9', 'stroke-width': 1.5, 'vector-effect': 'non-scaling-stroke' }));
    }
  }
  if (S.pen) {
    L.sel.append(mk('path', { d: P.segsToD(S.pen.segs), fill: 'none', stroke: '#A8E85C', 'stroke-width': 2, 'vector-effect': 'non-scaling-stroke' }));
    const f = S.pen.segs[0];
    if (f) L.sel.append(mk('circle', { cx: f.x, cy: f.y, r: r * 1.8, fill: 'none', stroke: '#A8E85C', 'stroke-width': 1.5, 'vector-effect': 'non-scaling-stroke' }));
  }
  if (S.free && S.free.length > 1) L.sel.append(mk('path', { d: 'M' + S.free.map((p) => `${p[0]} ${p[1]}`).join('L'), fill: 'none', stroke: S.opt.fill, 'stroke-width': Math.max(1, S.opt.strokeW), 'stroke-linecap': 'round', 'stroke-linejoin': 'round', opacity: .65 }));
  if (S.shape?.segs.length) L.sel.append(mk('path', { d: P.segsToD(S.shape.segs), fill: 'rgba(168,232,92,.22)', stroke: '#A8E85C', 'stroke-width': 1.5, 'vector-effect': 'non-scaling-stroke' }));

  const labels = $('#labels'); labels.textContent = '';
  labels.append(el('span', { style: 'top:8px;left:8px;color:var(--acid)' }, `${Math.round(bb.w)} × ${Math.round(bb.h)} u`));
  $('#objCount').textContent = vis().length;
  $('#ptCount').textContent = points;
  $('#sizeOut').textContent = `${Math.round(bb.w)}×${Math.round(bb.h)}`;
  $('#docName').textContent = `${S.objects.length} formas · ${S.opt.precision} dec`;
  $('#projPill').textContent = `${S.objects.length} formas · Taller`;
}

function renderObjects() {
  const host = $('#objList'); host.innerHTML = '';
  if (!S.objects.length) { host.append(el('p', { class: 'tiny muted' }, 'Documento vacío. Dibuja con Trazo o Pluma, o carga una composición.')); return; }
  S.objects.forEach((o, i) => {
    const row = el('div', { class: `obj ${S.sel === o.id ? 'sel' : ''}`, draggable: true, onclick: () => { S.sel = o.id; syncStyleControls(); buildControls(); renderObjects(); render(); } },
      el('span', { class: 'grip' }, '⠿'),
      el('span', { class: 'name' }, `${i + 1}. ${o.name} · ${o.kind === 'poly' ? (o.width > 0 ? `trazo ${Math.round(o.width)}u` : 'puntos') : (o.raw ? 'invertido' : o.mode)}`),
      el('button', { class: o.visible === false ? 'off' : '', title: 'Visibilidad', onclick: (e) => { e.stopPropagation(); pushUndo(); o.visible = o.visible === false; commit(); } }, o.visible === false ? '◌' : '◉'),
      el('button', { title: 'Eliminar', onclick: (e) => { e.stopPropagation(); removeObj(o); } }, '×'));
    row.addEventListener('dragstart', () => { S.dragId = o.id; row.classList.add('drag'); });
    row.addEventListener('dragend', () => row.classList.remove('drag'));
    row.addEventListener('dragover', (e) => e.preventDefault());
    row.addEventListener('drop', (e) => {
      e.preventDefault();
      const from = S.objects.findIndex((x) => x.id === S.dragId), to = S.objects.findIndex((x) => x.id === o.id);
      if (from < 0 || from === to) return;
      pushUndo(); S.objects.splice(to, 0, S.objects.splice(from, 1)[0]); commit();
    });
    host.append(row);
  });
}
function removeObj(o) {
  pushUndo();
  const back = JSON.parse(JSON.stringify(o));
  S.objects = S.objects.filter((x) => x.id !== o.id);
  if (S.sel === o.id) S.sel = null;
  commit();
  toast(`«${o.name}» eliminada.`, 'ok', 7000, { label: 'Deshacer', run: () => { S.objects.push(back); commit(); } });
}

/* ---------- operaciones ---------- */
function mergeInto(list, mode, name) {
  const all = [];
  for (const o of list) { try { all.push(...contoursOf(o)); } catch {} }
  if (!all.length) return null;
  const merged = newObj('path', { d: P.contoursToD(roundContours(all)), fill: list[0].fill || S.opt.fill, mode, name });
  const ids = new Set(list.map((o) => o.id));
  const at = S.objects.findIndex((o) => ids.has(o.id));
  S.objects = S.objects.filter((o) => !ids.has(o.id));
  S.objects.splice(clamp(at, 0, S.objects.length), 0, merged);
  S.sel = merged.id;
  return merged;
}
function containmentProbes(cs) {
  const bb = P.contoursBBox(cs), poly = P.flatten(cs[0], 6);
  const out = [{ x: bb.x0 + bb.w / 2, y: bb.y0 + bb.h / 2 }];
  const step = Math.max(1, Math.floor(poly.length / 12));
  for (let i = 0; i < poly.length; i += step) out.push(poly[i]);
  return out;
}
function applyOp(id) {
  const list = targets();
  if (!list.length) return toast('No hay formas sobre las que actuar.', 'info');
  if (id === 'eliminar') {
    pushUndo();
    const back = JSON.parse(JSON.stringify(S.objects));
    const ids = new Set(list.map((o) => o.id));
    S.objects = S.objects.filter((o) => !ids.has(o.id)); S.sel = null; commit();
    return toast(`${list.length} forma(s) eliminadas.`, 'ok', 8000, { label: 'Deshacer', run: () => { S.objects = back; commit(); } });
  }
  if (id === 'duplicar') {
    pushUndo();
    const clones = list.map((o) => { const c = JSON.parse(JSON.stringify(o)); c.id = uid(); c.name += ' copia'; xform(c, { a: 1, b: 0, c: 0, d: 1, e: 24, f: 24 }); return c; });
    S.objects.push(...clones); S.sel = clones[0].id; commit();
    return toast(`${clones.length} copia(s) creadas.`, 'ok');
  }
  if (id === 'unir') {
    if (list.length < 2 && countContours(list) < 2) return toast('«Unir» necesita dos formas, o una con varios contornos.', 'info', 7000);
    pushUndo();
    if (!mergeInto(list, 'union', 'unión')) { S.undo.pop(); return toast('No hay contornos que unir.', 'warn'); }
    commit();
    return toast('Formas fundidas en un contorno sólido. Los huecos internos se rellenan: usa «Aplanar» para conservarlos.', 'ok', 8000);
  }
  if (id === 'aplanar') {
    const all = vis();
    if (all.length < 2 && countContours(all) < 2) return toast('«Aplanar» necesita al menos dos formas o contornos.', 'info', 7000);
    pushUndo();
    if (!mergeInto(all, 'nest', 'aplanado')) { S.undo.pop(); return toast('No hay contornos que aplanar.', 'warn'); }
    commit();
    return toast('Documento aplanado en un path, conservando los huecos por anidamiento.', 'ok', 7000);
  }
  if (id === 'hueco') {
    const o = S.objects.find((x) => x.id === S.sel);
    if (!o) return toast('Selecciona la forma que quieres usar como hueco.', 'info');
    let cs; try { cs = contoursOf(o); } catch { cs = []; }
    if (!cs.length) return toast('La forma no tiene contornos válidos.', 'warn');
    const probes = containmentProbes(cs), others = vis().filter((x) => x.id !== o.id);
    let host = null;
    for (let i = others.length - 1; i >= 0 && !host; i--) {
      let hc; try { hc = contoursOf(others[i]); } catch { continue; }
      if (hc.length && probes.some((p) => filledAt(p, hc))) host = others[i];
    }
    pushUndo();
    if (!host) {
      o.mode = o.mode === 'hole' ? 'nest' : 'hole'; o.raw = false; bump(o); commit();
      return toast('Ninguna forma la contiene: se invirtió su sentido. Colócala dentro de otra y repite «Hueco».', 'warn', 9000);
    }
    const hostD = dOf(host), holeD = P.contoursToD(roundContours(cs));
    host.kind = 'path'; host.d = `${hostD} ${holeD}`; host.mode = 'nest'; host.raw = false;
    delete host.pts; delete host.width;
    host.name = `${host.name} con hueco`; bump(host);
    S.objects = S.objects.filter((x) => x.id !== o.id);
    S.sel = host.id; commit();
    return toast(`«${o.name}» ahora es un hueco real de «${host.name}».`, 'ok', 7000);
  }
  pushUndo();
  let touched = 0, skipped = 0, single = 0;
  for (const o of list) {
    if (id === 'invertir') {
      const cs = contoursOf(o);
      if (cs.length) {
        if (cs.length === 1) single++;
        o.kind = 'path'; o.d = P.contoursToD(roundContours(cs.map((c) => P.reverseContour(c)))); o.raw = true;
        delete o.pts; delete o.width; bump(o); touched++;
      }
    } else if (id === 'puntos') {
      if (o.kind === 'poly') { o.width = 0; o.closed = true; bump(o); touched++; continue; }
      const cs = contoursOf(o);
      if (cs.length !== 1) { skipped++; continue; }
      const pts = cs[0].filter((p) => p.on).map((p) => [rp(p.x), rp(p.y)]);
      if (pts.length > 2) { o.kind = 'poly'; o.pts = pts; o.width = 0; o.closed = true; delete o.d; bump(o); touched++; }
    } else if (id === 'hornear') {
      const cs = contoursOf(o);
      if (cs.length) { o.kind = 'path'; o.d = P.contoursToD(roundContours(cs)); delete o.pts; delete o.width; bump(o); touched++; }
    } else if (id === 'expandir') {
      const pts = o.kind === 'poly' ? o.pts : P.segsToContours(P.parsePath(o.d), S.q.tol).flatMap((c) => c.filter((p) => p.on).map((p) => [p.x, p.y]));
      if (pts.length > 1) {
        const cs = P.orient(P.strokeContours(pts, Math.max(1, S.opt.strokeW), false, S.q.seg), 'union');
        o.kind = 'path'; o.d = P.contoursToD(roundContours(cs)); o.mode = 'union'; o.raw = false;
        if (o.fill === 'none') o.fill = o.stroke !== 'none' ? o.stroke : S.opt.fill;
        delete o.pts; delete o.width; bump(o); touched++;
      }
    }
  }
  if (id === 'limpiar') {
    const before = S.objects.length;
    S.objects = S.objects.filter((o) => { try { return contoursOf(o).length > 0; } catch { return false; } });
    for (const o of S.objects) {
      if (o.kind === 'poly') o.pts = o.pts.map(([x, y]) => [rp(x), rp(y)]);
      else o.d = P.segsToD(P.parsePath(o.d).map((s) => {
        const c = { cmd: s.cmd };
        for (const k of ['x', 'x1', 'x2']) if (s[k] !== undefined) { const yk = k.replace('x', 'y'); c[k] = rp(s[k]); c[yk] = rp(s[yk]); }
        return c;
      }));
      bump(o);
    }
    touched = (before - S.objects.length) || S.objects.length;
  }
  commit();
  if (skipped) return toast(`${touched} convertidas. ${skipped} tienen huecos internos: usa «Hornear» para fijarlas sin partir el path.`, 'warn', 8000);
  if (id === 'invertir' && touched && single === touched) return toast('Sentido invertido y conservado. Combínalo con «Aplanar» para que reste.', 'info', 8000);
  toast(touched ? `Operación aplicada a ${touched} forma(s).` : 'La operación no cambió nada: revisa la selección.', touched ? 'ok' : 'info');
}

/* ---------- exportación ---------- */
function buildSVG() {
  const list = vis(), bb = bboxOf(list), pad = 24;
  const W = Math.max(1, Math.round(bb.w + pad * 2)), H = Math.max(1, Math.round(bb.h + pad * 2));
  const vx = rp(bb.x0 - pad), vy = rp(bb.y0 - pad), bg = bgColor();
  let body = '';
  for (const o of list) {
    let cs; try { cs = contoursOf(o); } catch { continue; }
    if (!cs.length) continue;
    const a = [`d="${P.contoursToD(roundContours(cs))}"`, 'fill-rule="nonzero"', `fill="${escapeXML(o.fill || 'none')}"`];
    if (o.stroke && o.stroke !== 'none' && o.strokeW > 0) a.push(`stroke="${escapeXML(o.stroke)}"`, `stroke-width="${rp(o.strokeW)}"`);
    if ((o.opacity ?? 1) < 1) a.push(`opacity="${rp(o.opacity)}"`);
    body += `<path ${a.join(' ')}/>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="${vx} ${vy} ${W} ${H}">${bg ? `<rect x="${vx}" y="${vy}" width="${W}" height="${H}" fill="${bg}"/>` : ''}${body}</svg>`;
}
function openExport() {
  drawer('Exportar del Taller', (body) => {
    if (!vis().length) { body.append(el('div', { class: 'issue error' }, el('b', {}, 'error'), el('span', {}, 'No hay formas visibles que exportar.'))); return; }
    const svg = buildSVG(), base = slug('punzon-taller');
    body.append(el('div', { class: 'metrics-mini' },
      el('div', { class: 'stat' }, el('b', {}, String(vis().length)), el('span', {}, 'formas')),
      el('div', { class: 'stat' }, el('b', {}, bytes(new Blob([svg]).size)), el('span', {}, 'svg')),
      el('div', { class: 'stat' }, el('b', {}, String(S.opt.precision)), el('span', {}, 'decimales')),
      el('div', { class: 'stat' }, el('b', {}, S.opt.bg), el('span', {}, 'fondo'))
    ));
    body.append(el('h3', { class: 'ctrl-title' }, 'Descargas'), el('div', { class: 'col' },
      el('button', { class: 'btn primary block', onclick: () => { download(svg, `${base}.svg`, 'image/svg+xml'); toast('SVG exportado con el estado actual.', 'ok'); } }, 'SVG optimizado'),
      el('button', { class: 'btn steel block', onclick: async (e) => {
        const b = e.currentTarget; b.disabled = true; b.textContent = 'Rasterizando…';
        try { download(await svgToPng(svg, 2), `${base}.png`, 'image/png'); toast('PNG rasterizado a doble resolución.', 'ok'); }
        catch (err) { toast(err.message || 'No se pudo rasterizar.', 'error'); }
        b.disabled = false; b.textContent = 'PNG ×2';
      } }, 'PNG ×2'),
      el('button', { class: 'btn block', onclick: () => download(vis().map((o) => { try { return P.contoursToD(roundContours(contoursOf(o))); } catch { return ''; } }).filter(Boolean).join(' '), `${base}-paths.txt`, 'text/plain') }, 'Sólo los path d'),
      el('button', { class: 'btn block', onclick: () => download(JSON.stringify({ format: 'punzon.svg.doc', version: 1, opt: S.opt, objects: S.objects }, null, 2), `${base}.json`, 'application/json') }, 'Documento JSON'),
      el('button', { class: 'btn ghost block', onclick: () => copy(svg) }, 'Copiar el SVG')
    ));
  });
}
function openCode() {
  drawer('Código del documento', (body, close) => {
    const ta = el('textarea', { style: 'min-height:260px', spellcheck: 'false' }, buildSVG());
    body.append(el('p', { class: 'tiny muted' }, 'Este es el SVG exacto que se exporta. Editarlo es opcional: todo lo dibujado ya está aquí.'), ta);
    body.append(el('div', { class: 'row' },
      el('button', { class: 'btn primary', onclick: () => {
        try { const r = readSVG(ta.value); pushUndo(); S.objects = r.objects; S.sel = null; fit(); commit(); r.warns.forEach((w) => toast(w, 'warn', 6000)); close(); toast('Documento reemplazado desde el código.', 'ok'); }
        catch (err) { toast(err.message, 'error'); }
      } }, 'Reimportar al lienzo'),
      el('button', { class: 'btn', onclick: () => copy(ta.value) }, 'Copiar')
    ));
  });
}

/* ---------- importación ---------- */
async function handleFile(file) {
  if (/svg/.test(file.type) || /\.svg$/i.test(file.name)) {
    try { const r = readSVG(await fileToText(file)); pushUndo(); S.objects.push(...r.objects); fit(); commit(); r.warns.forEach((w) => toast(w, 'warn', 6000)); toast(`${r.objects.length} forma(s) importadas.`, 'ok'); }
    catch (err) { toast(err.message, 'error'); }
  } else if (/^image\//.test(file.type)) traceFile(file);
  else toast('Formato no soportado. Usa SVG, PNG, JPG o WebP.', 'warn');
}
async function traceFile(file) {
  let img;
  try { img = await loadImage(file, 720); } catch (err) { return toast(err.message, 'error'); }
  const o = { threshold: 140, invert: false, despeckle: 20, simplify: 1.6, smooth: .5, height: 400, dx: 0, dy: 0, width: 520, flipX: false };
  drawer('Vectorizar imagen', (body, close) => {
    const preview = el('div', { class: 'view', style: 'aspect-ratio:auto;height:220px' });
    const paint = () => {
      const r = trace(img, o);
      const bb = r.contours.length ? P.contoursBBox(r.contours) : { x0: 0, y0: 0, w: o.width, h: o.height };
      preview.innerHTML = r.contours.length
        ? `<svg xmlns="${NS}" viewBox="${bb.x0 - 30} ${bb.y0 - 30} ${bb.w + 60} ${bb.h + 60}"><path d="${P.contoursToD(r.contours)}" fill="${S.opt.fill}" fill-rule="nonzero"/></svg>`
        : '<p class="tiny muted" style="padding:18px">Sin contornos: sube el umbral o invierte.</p>';
      return r;
    };
    let last = paint();
    const re = () => { last = paint(); };
    body.append(preview,
      ctrl({ id: 'thr', label: 'Umbral', type: 'range', min: 8, max: 250, step: 1 }, o.threshold, (v) => { o.threshold = v; re(); }),
      ctrl({ id: 'inv', label: 'Invertir', type: 'toggle' }, o.invert, (v) => { o.invert = v; re(); }),
      ctrl({ id: 'spk', label: 'Eliminar motas', type: 'range', min: 0, max: 200, step: 2, unit: ' px²' }, o.despeckle, (v) => { o.despeckle = v; re(); }),
      ctrl({ id: 'simp', label: 'Simplificar', type: 'range', min: .2, max: 8, step: .1, unit: ' px' }, o.simplify, (v) => { o.simplify = v; re(); }),
      ctrl({ id: 'smo', label: 'Redondear', type: 'range', min: 0, max: 1, step: .05 }, o.smooth, (v) => { o.smooth = v; re(); }),
      ctrl({ id: 'hgt', label: 'Altura final', type: 'range', min: 80, max: 900, step: 10, unit: ' u' }, o.height, (v) => { o.height = v; re(); }),
      el('button', { class: 'btn primary block', onclick: () => {
        if (!last.contours.length) return toast('No hay contornos que insertar.', 'warn');
        pushUndo();
        S.objects.push(newObj('path', { d: P.contoursToD(last.contours), name: file.name.replace(/\.[^.]+$/, '') }));
        fit(); commit(); close(); toast('Imagen vectorizada e insertada.', 'ok');
      } }, 'Insertar al lienzo')
    );
  });
}

/* ---------- controles ---------- */
function syncStyleControls() {
  const s = S.objects.find((o) => o.id === S.sel);
  if (!s) return;
  if (s.fill && s.fill !== 'none') S.opt.fill = s.fill;
  S.opt.opacity = s.opacity ?? 1;
  if (s.kind === 'poly' && s.width > 0) S.opt.strokeW = Math.round(s.width);
}
function buildControls() {
  const host = $('#controls'); host.innerHTML = '';
  const center = () => { const b = bboxOf(targets()); return [b.x0 + b.w / 2, b.y0 + b.h / 2, b.y0]; };
  host.append(
    group('Dibujo',
      ctrl({ id: 'strokeW', label: 'Grosor del trazo', type: 'range', min: 1, max: 80, step: 1, unit: ' u', hint: 'Grosor con el que se dibuja a mano alzada y se expanden los ejes.' }, S.opt.strokeW, (v) => {
        S.opt.strokeW = v;
        for (const o of targets()) { if (o.kind === 'poly') { o.width = v; bump(o); } else { o.strokeW = v; if (o.stroke === 'none') o.stroke = S.opt.stroke; } }
        render(); renderObjects(); save();
      }),
      ctrl({ id: 'smooth', label: 'Suavizado al soltar', type: 'range', min: 0, max: 1, step: .05 }, S.opt.smooth, (v) => { S.opt.smooth = v; save(); }),
      ctrl({ id: 'fill', label: 'Relleno', type: 'color' }, S.opt.fill, (v) => { S.opt.fill = v; for (const o of targets()) o.fill = v; render(); save(); }),
      ctrl({ id: 'stroke', label: 'Contorno', type: 'color' }, S.opt.stroke, (v) => { S.opt.stroke = v; for (const o of targets()) { o.stroke = v; if (!o.strokeW) o.strokeW = 2; } render(); save(); }),
      ctrl({ id: 'opacity', label: 'Opacidad', type: 'range', min: 0, max: 1, step: .05 }, S.opt.opacity, (v) => { S.opt.opacity = v; for (const o of targets()) o.opacity = v; render(); save(); })
    ),
    group('Transformar la selección',
      ctrl({ id: 'scale', label: 'Escala', type: 'range', min: 20, max: 260, step: 1, unit: '%' }, S.opt.scale, (v) => {
        const f = v / S.last.scale; S.last.scale = v; S.opt.scale = v;
        if (Math.abs(f - 1) < 1e-6) return;
        const [cx, cy] = center(); xfUndo();
        for (const o of targets()) xform(o, { a: f, b: 0, c: 0, d: f, e: cx - cx * f, f: cy - cy * f });
        render(); save();
      }),
      ctrl({ id: 'rotate', label: 'Rotación', type: 'range', min: -180, max: 180, step: 1, unit: '°' }, S.opt.rotate, (v) => {
        const d = v - S.last.rotate; S.last.rotate = v; S.opt.rotate = v;
        if (!d) return;
        const a = d * Math.PI / 180, co = Math.cos(a), si = Math.sin(a);
        const [cx, cy] = center(); xfUndo();
        const m = P.matMul(P.matMul({ a: 1, b: 0, c: 0, d: 1, e: cx, f: cy }, { a: co, b: si, c: -si, d: co, e: 0, f: 0 }), { a: 1, b: 0, c: 0, d: 1, e: -cx, f: -cy });
        for (const o of targets()) xform(o, m);
        render(); save();
      }),
      ctrl({ id: 'skew', label: 'Sesgo X', type: 'range', min: -45, max: 45, step: 1, unit: '°' }, S.opt.skew, (v) => {
        const d = v - S.last.skew; S.last.skew = v; S.opt.skew = v;
        if (!d) return;
        const t = Math.tan(d * Math.PI / 180), y0 = center()[2]; xfUndo();
        const m = P.matMul(P.matMul({ a: 1, b: 0, c: 0, d: 1, e: 0, f: y0 }, { a: 1, b: 0, c: t, d: 1, e: 0, f: 0 }), { a: 1, b: 0, c: 0, d: 1, e: 0, f: -y0 });
        for (const o of targets()) xform(o, m);
        render(); save();
      })
    ),
    group('Geometría en vivo',
      ctrl({ id: 'simplify', label: 'Simplificar', type: 'range', min: .2, max: 12, step: .1, unit: ' u', hint: 'Vista previa sobre formas de puntos. «Hornear» la fija.' }, S.opt.simplify, (v) => { S.opt.simplify = v; render(); save(); }),
      ctrl({ id: 'round', label: 'Redondear', type: 'range', min: 0, max: 1, step: .05 }, S.opt.round, (v) => { S.opt.round = v; render(); save(); }),
      ctrl({ id: 'precision', label: 'Precisión', type: 'range', min: 0, max: 2, step: 1, unit: ' dec' }, S.opt.precision, (v) => { S.opt.precision = v; render(); save(); }),
      ctrl({ id: 'quality', label: 'Calidad de curva', type: 'select', options: S.cfg.quality }, S.opt.quality, (v) => {
        S.opt.quality = v;
        const q = S.cfg.quality.find((x) => x.id === v) || S.cfg.quality[0];
        S.q = { tol: q.tol, seg: q.seg }; render(); save();
      })
    ),
    group('Vista',
      ctrl({ id: 'zoom', label: 'Zoom', type: 'range', min: 5, max: 800, step: 1, unit: '%' }, S.opt.zoom, (v) => zoomTo(v / 100)),
      ctrl({ id: 'grid', label: 'Cuadrícula', type: 'toggle' }, S.opt.grid, (v) => { S.opt.grid = v; render(); save(); }),
      ctrl({ id: 'box', label: 'Caja del contenido', type: 'toggle' }, S.opt.box, (v) => { S.opt.box = v; render(); save(); }),
      ctrl({ id: 'bg', label: 'Fondo', type: 'select', options: [{ id: 'oscuro', label: 'Tinta' }, { id: 'claro', label: 'Papel' }, { id: 'transparente', label: 'Transparente' }] }, S.opt.bg, (v) => { S.opt.bg = v; render(); save(); })
    ),
    group('Acciones',
      el('div', { class: 'row' },
        el('button', { class: 'btn sm', onclick: () => { resetXf(); fit(); buildControls(); render(); } }, 'Reiniciar vista'),
        el('button', { class: 'btn sm', onclick: () => { pushUndo(); S.objects = preset(S.cfg.svgPresets[Math.floor(Math.random() * S.cfg.svgPresets.length)].id); S.sel = null; resetXf(); fit(); buildControls(); commit(); toast('Composición aleatoria cargada.', 'ok'); } }, 'Aleatorio'),
        el('button', { class: 'btn sm primary', onclick: openExport }, 'Exportar')
      ),
      el('p', { class: 'tiny muted', style: 'margin-top:9px' }, 'Sin selección, estilo y transformaciones se aplican a todas las formas visibles.')
    )
  );
}

/* ---------- interacción ---------- */
function bindStage() {
  stage.addEventListener('pointerdown', (e) => {
    stage.setPointerCapture(e.pointerId);
    S.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (S.pointers.size === 2) {
      const [a, b] = [...S.pointers.values()];
      S.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), k: S.view.k, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, tx: S.view.tx, ty: S.view.ty };
      S.drag = null; S.free = null; S.shape = null; return;
    }
    const p = toUser(e);
    if (e.shiftKey || e.button === 1 || e.button === 2) { S.drag = { type: 'pan', sx: e.clientX, sy: e.clientY, tx: S.view.tx, ty: S.view.ty }; return; }
    if (S.tool === 'pen') return penDown(p);
    if (S.tool === 'free') { pushUndo(); S.free = [[rp(p.x), rp(p.y)]]; return; }
    if (S.tool === 'rect' || S.tool === 'ellipse') { S.shape = { x: rp(p.x), y: rp(p.y), segs: [] }; return; }
    if (S.tool === 'erase') { const o = objectAt(p); if (o) removeObj(o); else toast('No hay ninguna forma ahí.', 'info'); return; }
    if (S.tool === 'node') {
      const hit = nearestNode(p, 16 / S.view.k);
      if (hit) { pushUndo(); S.node = hit; S.sel = hit.objId; S.drag = { type: 'node', hit }; render(); return; }
      const o = objectAt(p);
      if (o) { S.sel = o.id; syncStyleControls(); buildControls(); renderObjects(); pushUndo(); S.drag = { type: 'move', start: p, snap: JSON.stringify(o) }; render(); return; }
      S.sel = null; S.node = null; renderObjects(); render();
      S.drag = { type: 'pan', sx: e.clientX, sy: e.clientY, tx: S.view.tx, ty: S.view.ty };
      return;
    }
    const hit = objectAt(p);
    if (hit) {
      S.sel = hit.id; syncStyleControls(); buildControls(); renderObjects(); pushUndo();
      S.drag = { type: 'move', start: p, snap: JSON.stringify(hit) }; render(); return;
    }
    S.sel = null; renderObjects(); render();
    S.drag = { type: 'pan', sx: e.clientX, sy: e.clientY, tx: S.view.tx, ty: S.view.ty };
  });

  stage.addEventListener('pointermove', (e) => {
    if (S.pointers.has(e.pointerId)) S.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (S.pinch && S.pointers.size === 2) {
      const [a, b] = [...S.pointers.values()], r = stage.getBoundingClientRect();
      const k = clamp(S.pinch.k * (Math.hypot(a.x - b.x, a.y - b.y) / S.pinch.d), .05, 8);
      const cx = S.pinch.cx - r.left, cy = S.pinch.cy - r.top;
      S.view.tx = cx - ((cx - S.pinch.tx) / S.pinch.k) * k + ((a.x + b.x) / 2 - S.pinch.cx);
      S.view.ty = cy - ((cy - S.pinch.ty) / S.pinch.k) * k + ((a.y + b.y) / 2 - S.pinch.cy);
      S.view.k = k; S.opt.zoom = Math.round(k * 100); syncZoom(); render(); return;
    }
    const p = toUser(e);
    if (S.pen?.dragging) {
      const a = S.pen.anchor, dx = p.x - a.x, dy = p.y - a.y, last = S.pen.segs[S.pen.segs.length - 1];
      if (last && last.cmd === 'C') { last.x2 = a.x - dx; last.y2 = a.y - dy; }
      S.pen.out = { x: a.x + dx, y: a.y + dy }; render(); return;
    }
    if (S.free) {
      const last = S.free[S.free.length - 1];
      if (Math.hypot(p.x - last[0], p.y - last[1]) * S.view.k > 2.2) { S.free.push([rp(p.x), rp(p.y)]); render(); }
      return;
    }
    if (S.shape) {
      const x = Math.min(S.shape.x, rp(p.x)), y = Math.min(S.shape.y, rp(p.y));
      const w = Math.abs(rp(p.x) - S.shape.x), h = Math.abs(rp(p.y) - S.shape.y);
      S.shape.segs = S.tool === 'rect' ? P.rectSegs(x, y, w, h) : P.ellipseSegs(x + w / 2, y + h / 2, w / 2, h / 2);
      render(); return;
    }
    if (!S.drag) return;
    if (S.drag.type === 'pan') { S.view.tx = S.drag.tx + (e.clientX - S.drag.sx); S.view.ty = S.drag.ty + (e.clientY - S.drag.sy); render(); return; }
    if (S.drag.type === 'node') {
      const h = S.drag.hit, o = S.objects.find((x) => x.id === h.objId);
      if (!o) return;
      const nx = rp(p.x), ny = rp(p.y);
      if (o.kind === 'poly') o.pts[h.si] = [nx, ny];
      else {
        const segs = P.parsePath(o.d), s = segs[h.si];
        if (!s) return;
        if (h.kind === 'anchor') {
          const dx = nx - s.x, dy = ny - s.y;
          s.x = nx; s.y = ny;
          if (s.cmd === 'C') { s.x2 += dx; s.y2 += dy; }
          if (s.cmd === 'Q') { s.x1 += dx * .5; s.y1 += dy * .5; }
          const n2 = segs[h.si + 1];
          if (n2?.cmd === 'C') { n2.x1 += dx; n2.y1 += dy; }
          if (n2?.cmd === 'Q') { n2.x1 += dx * .5; n2.y1 += dy * .5; }
        } else if (h.kind === 'c1') { s.x1 = nx; s.y1 = ny; } else { s.x2 = nx; s.y2 = ny; }
        o.d = P.segsToD(segs);
      }
      bump(o); render(); return;
    }
    const live = S.objects.find((o) => o.id === S.sel);
    if (!live) return;
    Object.assign(live, JSON.parse(S.drag.snap));
    xform(live, { a: 1, b: 0, c: 0, d: 1, e: p.x - S.drag.start.x, f: p.y - S.drag.start.y });
    render();
  });

  const up = (e) => {
    S.pointers.delete(e.pointerId);
    if (S.pointers.size < 2) S.pinch = null;
    if (S.pen?.dragging) { S.pen.dragging = false; return; }
    if (S.free) {
      const pts = P.rdp(P.smoothPts(S.free, S.opt.smooth), Math.max(.4, S.opt.simplify));
      if (pts.length > 1) S.objects.push(newObj('poly', { pts, width: Math.max(1, S.opt.strokeW), closed: false, name: 'trazo a mano' }));
      else S.undo.pop();
      S.free = null; commit(); return;
    }
    if (S.shape) {
      if (S.shape.segs.length) { pushUndo(); S.objects.push(newObj('path', { d: P.segsToD(S.shape.segs), name: S.tool === 'rect' ? 'rectángulo' : 'elipse' })); }
      S.shape = null; commit(); return;
    }
    if (!S.drag) return;
    const edited = S.drag.type === 'move' || S.drag.type === 'node';
    S.drag = null;
    edited ? commit() : render();
  };
  stage.addEventListener('pointerup', up);
  stage.addEventListener('pointercancel', up);
  stage.addEventListener('contextmenu', (e) => e.preventDefault());
  stage.addEventListener('wheel', (e) => { e.preventDefault(); const r = stage.getBoundingClientRect(); zoomTo(S.view.k * (e.deltaY < 0 ? 1.12 : .89), e.clientX - r.left, e.clientY - r.top); }, { passive: false });
  const wrap = stage.parentElement;
  ['dragenter', 'dragover'].forEach((t) => wrap.addEventListener(t, (e) => { e.preventDefault(); $('#dropHint').classList.add('on'); }));
  ['dragleave', 'drop'].forEach((t) => wrap.addEventListener(t, (e) => { e.preventDefault(); $('#dropHint').classList.remove('on'); }));
  wrap.addEventListener('drop', (e) => { const f = e.dataTransfer.files?.[0]; if (f) handleFile(f); });
}

function bindKeys() {
  document.addEventListener('keydown', (e) => {
    if (e.target.matches('input,textarea,select')) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); return e.shiftKey ? redo() : undo(); }
    if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); return redo(); }
    if (mod && e.key.toLowerCase() === 'e') { e.preventDefault(); return openExport(); }
    if (mod && e.key.toLowerCase() === 'd') { e.preventDefault(); return applyOp('duplicar'); }
    const t = TOOLS.find((x) => x.key.toLowerCase() === e.key.toLowerCase());
    if (t && !mod) { e.preventDefault(); return setTool(t.id); }
    if (e.key === 'Enter') { e.preventDefault(); return commitPen(); }
    if (e.key === 'Escape') { S.pen = null; S.free = null; S.shape = null; S.node = null; $('#commitPenBtn').hidden = true; render(); return; }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      if (S.node) {
        const o = S.objects.find((x) => x.id === S.node.objId);
        if (o) {
          pushUndo();
          if (o.kind === 'poly') { o.pts.splice(S.node.si, 1); if (o.pts.length < 2) S.objects = S.objects.filter((x) => x.id !== o.id); }
          else {
            const segs = P.parsePath(o.d);
            segs.splice(S.node.si, 1);
            if (segs[0] && segs[0].cmd !== 'M') segs[0] = { cmd: 'M', x: segs[0].x ?? 0, y: segs[0].y ?? 0 };
            if (segs.length < 2) S.objects = S.objects.filter((x) => x.id !== o.id);
            else o.d = P.segsToD(segs);
          }
          bump(o); S.node = null; commit();
        }
        return;
      }
      if (S.sel) applyOp('eliminar');
      return;
    }
    if (e.key === 'g' || e.key === 'G') { S.opt.grid = !S.opt.grid; buildControls(); render(); return; }
    if (e.key === '0') { fit(); render(); return; }
    if (e.key === '+' || e.key === '=') return zoomTo(S.view.k * 1.15);
    if (e.key === '-' || e.key === '_') return zoomTo(S.view.k / 1.15);
  });
}

/* ---------- arranque ---------- */
(async function boot() {
  S.cfg = await initShell('svg');
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch {}
  if (saved && Array.isArray(saved.objects) && saved.objects.length) {
    S.objects = saved.objects.filter((o) => o && (o.kind === 'poly' ? Array.isArray(o.pts) : typeof o.d === 'string'));
    Object.assign(S.opt, saved.opt || {});
  }
  if (!S.objects.length) S.objects = preset('sello');
  const q = S.cfg.quality.find((x) => x.id === S.opt.quality) || S.cfg.quality[0];
  S.q = { tol: q.tol, seg: q.seg };
  S.last = { scale: S.opt.scale, rotate: S.opt.rotate, skew: S.opt.skew };

  buildTools();
  const ops = $('#opsGrid');
  for (const op of S.cfg.svgOps) ops.append(el('button', { class: 'tool', title: op.hint, onclick: () => applyOp(op.id), onmouseenter: () => { $('#opHint').textContent = op.hint; } }, op.label));
  const pr = $('#presetRow');
  for (const p of S.cfg.svgPresets) pr.append(el('button', { class: 'btn sm', title: p.hint, onclick: () => { pushUndo(); S.objects = preset(p.id); S.sel = null; resetXf(); fit(); buildControls(); commit(); toast(`Composición «${p.label}» cargada.`, 'ok'); } }, p.label));
  const kk = $('#svgKeys');
  const keys = [...S.cfg.svgShortcuts, ['V / F / P', 'Mover / Trazo / Pluma'], ['R / E / N / X', 'Rect / Elipse / Nodo / Borrar'], ['Enter', 'Cerrar el trazo de pluma']];
  for (const [k, v] of keys) kk.append(el('div', { class: 'key-row' }, el('kbd', {}, k), el('span', { class: 'muted tiny' }, v)));

  buildControls();
  $('#undoBtn').onclick = undo; $('#redoBtn').onclick = redo;
  $('#fitBtn').onclick = () => { fit(); render(); };
  $('#codeBtn').onclick = openCode; $('#exportBtn').onclick = openExport;
  $('#commitPenBtn').onclick = commitPen;
  $('#importBtn').onclick = () => $('#fileInput').click();
  $('#fileInput').onchange = (e) => { const f = e.target.files[0]; if (f) handleFile(f); e.target.value = ''; };
  $('#pasteBtn').onclick = () => drawer('Pegar SVG', (body, close) => {
    const ta = el('textarea', { style: 'min-height:220px', placeholder: '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="40" fill="#F2A03D"/></svg>' });
    body.append(el('p', { class: 'tiny muted' }, 'Opcional: también puedes dibujar con Trazo o Pluma. Se conservan relleno, contorno, grosor y opacidad.'), ta);
    body.append(el('button', { class: 'btn primary block', onclick: () => {
      try { const r = readSVG(ta.value); pushUndo(); S.objects.push(...r.objects); fit(); commit(); r.warns.forEach((w) => toast(w, 'warn', 6000)); close(); toast(`${r.objects.length} forma(s) añadidas.`, 'ok'); }
      catch (err) { toast(err.message, 'error'); }
    } }, 'Añadir al lienzo'));
  });
  $('#traceBtn').onclick = () => {
    const inp = el('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp' });
    inp.onchange = () => { if (inp.files[0]) traceFile(inp.files[0]); };
    inp.click();
  };
  bindStage(); bindKeys();
  new ResizeObserver(() => { sizeStage(); if (!S.sized && S.w > 1) { S.sized = true; fit(); } render(); }).observe(stage);
  sizeStage(); fit(); renderObjects(); render(); save();
})();