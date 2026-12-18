import { $, $$, el, initShell, ctrl, group, toast, download, debounce, slug } from '../ui.js';
import { loadImage, trace, tracePreviewSVG, autoSettings, uid } from '../core/vector.js';
import { contoursToD, contoursBBox } from '../core/path.js';
import * as PR from '../core/project.js';

const S = {
  img: null, project: null, key: 'A', result: null, sent: false, auto: true,
  opts: { threshold: 128, invert: false, despeckle: 8, simplify: 1.6, smooth: .5, height: 700, dx: 0, dy: 0, width: 600, flipX: false }
};
const params = new URLSearchParams(location.search);

(async function boot() {
  await initShell('trazo');
  const wanted = params.get('project');
  S.project = wanted ? PR.normalize((await PR.store.get(wanted)) || await PR.currentProject()) : await PR.currentProject();
  S.key = params.get('glyph') || 'A';
  if (!S.project.glyphs[S.key]) { S.project.glyphs[S.key] = PR.emptyGlyph(S.key); S.project.order.push(S.key); }
  S.opts.height = S.project.metrics.capHeight;
  S.opts.width = S.project.glyphs[S.key].advance;
  $('#projPill').textContent = `${S.project.meta.family} → «${S.key}»`;
  buildControls(); bind();
  if (params.get('handoff')) {
    const h = await PR.store.kvGet('handoff');
    if (h?.buf) { await useFile(new File([h.buf], h.name, { type: h.type })); await PR.store.kvSet('handoff', null); }
    else demo();
  } else demo();
})();

function buildControls() {
  const host = $('#controls'); host.innerHTML = '';
  host.append(
    group('Detección',
      el('button', { class: 'btn steel block', style: 'margin-bottom:10px', onclick: () => autoTune(true) }, 'Autoajustar a esta imagen'),
      ctrl({ id: 'auto', label: 'Autoajustar al cargar', type: 'toggle', hint: 'Calcula el umbral con Otsu y decide la polaridad mirando cuántos píxeles caen por debajo.' }, S.auto, (v) => { S.auto = v; }),
      ctrl({ id: 'threshold', label: 'Umbral', type: 'range', min: 4, max: 254, step: 1, hint: 'Todo píxel más oscuro que esto se considera trazo.' }, S.opts.threshold, (v) => set('threshold', v)),
      ctrl({ id: 'invert', label: 'Invertir', type: 'toggle', hint: 'Actívalo si el trazo es claro sobre fondo oscuro.' }, S.opts.invert, (v) => set('invert', v)),
      ctrl({ id: 'despeckle', label: 'Eliminar motas', type: 'range', min: 0, max: 400, step: 1, unit: ' px²' }, S.opts.despeckle, (v) => set('despeckle', v))
    ),
    group('Contorno',
      ctrl({ id: 'simplify', label: 'Simplificar', type: 'range', min: .2, max: 8, step: .1, unit: ' px' }, S.opts.simplify, (v) => set('simplify', v)),
      ctrl({ id: 'smooth', label: 'Redondear esquinas', type: 'range', min: 0, max: 1, step: .05 }, S.opts.smooth, (v) => set('smooth', v))
    ),
    group('Encaje tipográfico',
      ctrl({ id: 'height', label: 'Altura del glifo', type: 'range', min: 120, max: 1200, step: 10, unit: ' u' }, S.opts.height, (v) => set('height', v)),
      ctrl({ id: 'width', label: 'Ancho del glifo', type: 'range', min: 100, max: 1600, step: 10, unit: ' u' }, S.opts.width, (v) => set('width', v)),
      ctrl({ id: 'dx', label: 'Desplazar X', type: 'range', min: -300, max: 300, step: 2, unit: ' u' }, S.opts.dx, (v) => set('dx', v)),
      ctrl({ id: 'dy', label: 'Desplazar Y', type: 'range', min: -300, max: 300, step: 2, unit: ' u' }, S.opts.dy, (v) => set('dy', v)),
      ctrl({ id: 'flipX', label: 'Espejo horizontal', type: 'toggle' }, S.opts.flipX, (v) => set('flipX', v))
    ),
    group('Acciones',
      el('div', { class: 'row' },
        el('button', { class: 'btn sm', onclick: () => { Object.assign(S.opts, { simplify: 1.6, smooth: .5, dx: 0, dy: 0, flipX: false, height: S.project.metrics.capHeight, width: S.project.glyphs[S.key].advance }); autoTune(false); } }, 'Reiniciar'),
        el('button', { class: 'btn sm', onclick: () => { Object.assign(S.opts, { threshold: 40 + Math.round(Math.random() * 180), despeckle: Math.round(Math.random() * 60), simplify: .4 + Math.random() * 4, smooth: Math.random() }); buildControls(); run(); } }, 'Aleatorio')
      ),
      el('p', { class: 'tiny muted', style: 'margin-top:8px' }, 'El umbral separa trazo de fondo; «Eliminar motas» descarta islas por área. Si el resultado sale hueco, sube el umbral; si sale una mancha sólida, bájalo o invierte.')
    )
  );
}
const set = (k, v) => { S.opts[k] = v; run(); };

function autoTune(notify) {
  if (!S.img) return;
  const a = autoSettings(S.img);
  S.opts.threshold = a.threshold;
  S.opts.invert = a.invert;
  S.opts.despeckle = a.despeckle;
  buildControls(); run();
  if (notify) toast(`Umbral ${a.threshold} por Otsu · ${a.invert ? 'invertido' : 'normal'} · motas < ${a.despeckle} px².`, 'ok', 6000);
}

function bind() {
  const dz = $('#dropzone'), fi = $('#fileInput');
  dz.onclick = () => fi.click();
  dz.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fi.click(); } };
  fi.onchange = (e) => { const f = e.target.files[0]; if (f) useFile(f); e.target.value = ''; };
  ['dragenter', 'dragover'].forEach((t) => dz.addEventListener(t, (e) => { e.preventDefault(); dz.classList.add('on'); }));
  ['dragleave', 'drop'].forEach((t) => dz.addEventListener(t, (e) => { e.preventDefault(); dz.classList.remove('on'); }));
  dz.addEventListener('drop', (e) => { const f = e.dataTransfer.files?.[0]; if (f) useFile(f); });

  const presets = {
    tinta: { threshold: 140, despeckle: 20, simplify: 1.2, smooth: .55, invert: false },
    lapiz: { threshold: 190, despeckle: 30, simplify: 2.2, smooth: .7, invert: false },
    grueso: { threshold: 120, despeckle: 60, simplify: 3, smooth: .8, invert: false },
    fino: { threshold: 200, despeckle: 2, simplify: .7, smooth: .3, invert: false }
  };
  $$('[data-preset]').forEach((b) => b.onclick = () => {
    Object.assign(S.opts, presets[b.dataset.preset]);
    buildControls(); run(); toast(`Preset «${b.textContent}» aplicado.`, 'ok');
  });

  $('#demoBtn').onclick = demo;
  $('#sendBtn').onclick = send;
  $('#svgBtn').onclick = () => {
    if (!S.result?.contours.length) return;
    const bb = contoursBBox(S.result.contours);
    download(tracePreviewSVG(S.result.contours, { x: bb.x0 - 40, y: bb.y0 - 40, w: bb.w + 80, h: bb.h + 80 }),
      `${slug(S.project.meta.family)}-${S.project.glyphs[S.key].name}-trazo.svg`, 'image/svg+xml');
  };
}

async function useFile(file) {
  if (!/^image\//.test(file.type)) return toast('Elige una imagen PNG, JPG o WebP.', 'warn');
  try {
    S.img = await loadImage(file, 720);
    paintSource();
    if (S.auto) autoTune(false); else run();
    toast(`Imagen cargada: ${S.img.origW}×${S.img.origH} → ${S.img.w}×${S.img.h} de trabajo.`, 'ok');
  } catch (e) { toast(e.message, 'error'); }
}

function paintSource() {
  const cv = $('#srcView');
  cv.width = S.img.w; cv.height = S.img.h;
  cv.getContext('2d').putImageData(S.img.data, 0, 0);
}

function demo() {
  const cv = document.createElement('canvas');
  cv.width = 460; cv.height = 560;
  const c = cv.getContext('2d');
  c.fillStyle = '#fff'; c.fillRect(0, 0, 460, 560);
  c.strokeStyle = '#111'; c.lineWidth = 52; c.lineCap = 'round'; c.lineJoin = 'round';
  c.beginPath(); c.moveTo(90, 500); c.lineTo(230, 80); c.lineTo(370, 500); c.stroke();
  c.beginPath(); c.moveTo(140, 360); c.lineTo(320, 360); c.stroke();
  cv.toBlob(async (b) => {
    if (!b) return toast('No se pudo generar la muestra.', 'error');
    S.img = await loadImage(new File([b], 'muestra.png', { type: 'image/png' }), 720);
    paintSource();
    if (S.auto) autoTune(false); else run();
  }, 'image/png');
}

const run = debounce(() => {
  if (!S.img) return;
  const t0 = performance.now();
  let r;
  try { r = trace(S.img, S.opts); }
  catch (err) {
    console.error('[Punzón] trazado:', err);
    $('#vecView').innerHTML = `<p class="tiny" style="padding:20px;text-align:center;color:var(--danger)">Falló el trazado: ${err.message}</p>`;
    $('#targetInfo').textContent = 'Error en el trazado. Revisa la consola para el detalle.';
    $('#sendBtn').disabled = true; $('#svgBtn').disabled = true;
    return;
  }
  S.result = r;
  const bb = contoursBBox(r.contours);
  const box = r.contours.length ? { x: bb.x0 - 60, y: bb.y0 - 60, w: bb.w + 120, h: bb.h + 120 } : { x: 0, y: 0, w: S.opts.width, h: S.opts.height };
  const pct = Math.round((r.active / r.total) * 100);

  $('#vecView').innerHTML = r.contours.length
    ? tracePreviewSVG(r.contours, box)
    : `<div class="col" style="padding:20px;text-align:center;gap:10px">
         <p class="tiny muted">${r.active === 0 ? 'Ningún píxel cae por debajo del umbral: súbelo, o invierte si el trazo es claro.' : `Hay ${r.active.toLocaleString('es')} píxeles activos pero ningún contorno sobrevivió al filtro de motas.`}</p>
         <button class="btn sm primary" id="fixBtn">Autoajustar</button>
       </div>`;
  const fix = $('#fixBtn');
  if (fix) fix.onclick = () => autoTune(true);

  $('#cCount').textContent = r.count;
  $('#pCount').textContent = r.points;
  $('#sendBtn').disabled = !r.contours.length;
  $('#svgBtn').disabled = !r.contours.length;
  $('#targetInfo').textContent = `«${S.key}» de ${S.project.meta.family} · ${pct}% píxeles activos · ${r.loops} lazos → ${r.count} contornos · ${r.points} puntos · ${Math.round(performance.now() - t0)} ms${r.rescued ? ' · se rescató el contorno mayor del filtro de motas' : ''}.`;
}, 90);

async function send() {
  if (!S.result?.contours.length) return;
  const g = S.project.glyphs[S.key];
  const prev = JSON.stringify(g.objects), prevAdvance = g.advance;
  g.objects.push({ id: uid(), type: 'path', d: contoursToD(S.result.contours), mode: 'nest', visible: true });
  g.advance = Math.round(S.opts.width);
  g.modified = Date.now();
  await PR.store.put(S.project);
  await PR.setCurrent(S.project.id);
  toast(`Contornos enviados al glifo «${S.key}».`, 'ok', 9000, {
    label: 'Deshacer',
    run: async () => { g.objects = JSON.parse(prev); g.advance = prevAdvance; await PR.store.put(S.project); toast('Inserción revertida.', 'info'); }
  });
  if (!S.sent) {
    S.sent = true;
    $('#sendBtn').parentElement.append(el('button', { class: 'btn steel block', onclick: () => location.href = 'index.html' }, 'Volver al editor'));
  }
  $('#targetInfo').textContent = `Enviado a «${S.key}». Puedes seguir afinando y volver a enviar, o deshacer desde el aviso.`;
}