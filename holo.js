/* المكتب الهولوغرافي: الكاميرا في الخلفية، نوافذ عايمة، كرة أرضية، بث مباشر، وتحكم بالإيد.
   صورة الكاميرا بتتحلل على جهازك ومبتتبعتش لأي مكان. */
(function (root) {
  'use strict';

  // مكتبة تتبع الإيد من جوجل (MediaPipe)، بنسخة متثبتة، وبتتحمّل بس لما تشغّل ✋
  const VERSIONS = ['0.10.35', '0.10.14'];
  const CDN = version => 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@' + version;
  const HAND_MODEL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
  // حدود القارات (بيانات Natural Earth)
  const LAND_URL = 'https://cdn.jsdelivr.net/npm/world-atlas@2/land-110m.json';
  const BONES = [[0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12],
    [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [17, 18], [18, 19], [19, 20], [0, 17]];

  /* ---------- حسابات (من غير واجهة) ---------- */
  // مكان نقطة من صورة الكاميرا على الشاشة (الصورة مقصوصة زي object-fit: cover ومعكوسة زي المراية)
  function mapPoint(p, videoW, videoH, boxW, boxH) {
    const s = Math.max(boxW / videoW, boxH / videoH);
    return { x: (boxW - videoW * s) / 2 + (1 - p.x) * videoW * s, y: (boxH - videoH * s) / 2 + p.y * videoH * s };
  }

  // المسافة بين الإبهام والسبابة بالنسبة لحجم الكف
  function pinchRatio(lm, w, h) {
    const d = (a, b) => Math.hypot((lm[a].x - lm[b].x) * w, (lm[a].y - lm[b].y) * h);
    const palm = d(0, 9);
    return palm ? d(4, 8) / palm : 1;
  }
  // حدّين مختلفين عشان المسكة متفلتش مع أي رعشة
  const isPinching = (ratio, was) => ratio < (was ? 0.5 : 0.32);

  function decodeArcs(topology) {
    if (!topology.transform) return topology.arcs;
    const [sx, sy] = topology.transform.scale;
    const [tx, ty] = topology.transform.translate;
    return topology.arcs.map(arc => {
      let x = 0;
      let y = 0;
      return arc.map(([dx, dy]) => { x += dx; y += dy; return [x * sx + tx, y * sy + ty]; });
    });
  }

  // إسقاط الكرة: z أكبر من صفر يعني النقطة على الوش الظاهر
  function project(lon, lat, lon0, lat0) {
    const r = Math.PI / 180;
    const l = (lon - lon0) * r;
    const p = lat * r;
    const p0 = lat0 * r;
    return {
      x: Math.cos(p) * Math.sin(l),
      y: Math.cos(p0) * Math.sin(p) - Math.sin(p0) * Math.cos(p) * Math.cos(l),
      z: Math.sin(p0) * Math.sin(p) + Math.cos(p0) * Math.cos(p) * Math.cos(l)
    };
  }

  // أوامر قصيرة بتتنفذ على طول من غير ما تستنى الذكاء
  function deskCommand(text) {
    const t = String(text || '').replace(/[\u064B-\u0652]/g, '').replace(/[\s.!?؟،]+$/, '').trim();
    const desk = '(?:ال)?(?:مكتب(?:\\s+(?:ال)?هولو\\S*)?|هولو\\S*(?:\\s+(?:ال)?مكتب)?)(?:\\s+(?:بقى|لو سمحت|من فضلك))?$';
    if (new RegExp('^(?:افتح|شغل|وريني|هات)\\s+' + desk).test(t)) return 'open';
    if (new RegExp('^(?:اقفل|سكر|اغلق|أغلق|اخرج من)\\s+' + desk).test(t)) return 'close';
    if (/^(?:اقفل|امسح|شيل|اغلق|أغلق)\s+(?:كل\s+)?(?:ال)?(?:نوافذ|شبابيك|ويندوز)$/.test(t)) return 'clear';
    return null;
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function button(text, onClick, className) {
    const b = el('button', className, text);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  }

  // رسائل الأخطاء تتعرض بالعربي بس
  function errorText(e) {
    const message = String((e && e.message) || '');
    const google = /^جوجل (\d{3}):/.exec(message);
    if (google) return 'جوجل رفض الطلب (' + google[1] + '). اتأكد إن الخدمة متفعّلة (الطريقة في الدليل).';
    return /[\u0600-\u06FF]/.test(message) ? message : 'تعذر الاتصال. اتأكد من النت.';
  }

  const day = value => {
    const v = String(value || '');
    const dayOnly = /^\d{4}-\d{2}-\d{2}$/.test(v);
    const d = new Date(dayOnly ? v + 'T00:00:00' : v);
    if (!v || isNaN(d)) return '';
    const options = { weekday: 'long', day: 'numeric', month: 'long' };
    if (!dayOnly) Object.assign(options, { hour: 'numeric', minute: '2-digit' });
    return d.toLocaleString('ar-EG-u-nu-latn', options);
  };

  let topologyPromise = null;
  function loadTopology() {
    if (!topologyPromise) {
      topologyPromise = fetch(LAND_URL).then(r => { if (!r.ok) throw new Error(r.status); return r.json(); })
        .catch(() => { topologyPromise = null; return null; }); // الكرة بتشتغل بخطوط الطول والعرض بس
    }
    return topologyPromise;
  }
  const loadLand = () => loadTopology().then(t => (t ? decodeArcs(t) : []));

  // حدود كل قطعة يابسة (القطعة متكونة من أقواس، والرقم السالب معناه القوس معكوس)
  function landRings(topology) {
    const arcs = decodeArcs(topology);
    const rings = [];
    const ring = refs => refs.reduce((points, ref, i) => {
      const arc = ref >= 0 ? arcs[ref] : arcs[~ref].slice().reverse();
      return points.concat(i ? arc.slice(1) : arc);
    }, []);
    const walk = g => {
      if (!g) return;
      if (g.type === 'GeometryCollection') g.geometries.forEach(walk);
      else if (g.type === 'Polygon') g.arcs.forEach(r => rings.push(ring(r)));
      else if (g.type === 'MultiPolygon') g.arcs.forEach(p => p.forEach(r => rings.push(ring(r))));
    };
    walk(topology.objects && topology.objects.land);
    return rings;
  }

  const vector = (lon, lat) => {
    const r = Math.PI / 180;
    return [Math.cos(lat * r) * Math.sin(lon * r), Math.sin(lat * r), Math.cos(lat * r) * Math.cos(lon * r)];
  };

  // نقط منوّرة على اليابسة، موزعة بالتساوي على الكرة
  function landDots(topology, step) {
    const mask = document.createElement('canvas');
    mask.width = 720;
    mask.height = 360;
    const m = mask.getContext('2d');
    m.beginPath();
    landRings(topology).forEach(ring => {
      ring.forEach(([lon, lat], i) => m[i ? 'lineTo' : 'moveTo']((lon + 180) * 2, (90 - lat) * 2));
      m.closePath();
    });
    m.fill('evenodd');
    const data = m.getImageData(0, 0, 720, 360).data;
    const dots = [];
    for (let lat = -58; lat <= 84; lat += step) {
      const lonStep = step / Math.max(.2, Math.cos(lat * Math.PI / 180));
      for (let lon = -180; lon < 180; lon += lonStep) {
        const x = Math.min(719, Math.floor((lon + 180) * 2));
        const y = Math.min(359, Math.floor((90 - lat) * 2));
        if (data[(y * 720 + x) * 4 + 3] > 127) dots.push(vector(lon, lat));
      }
    }
    return dots;
  }

  /* ---------- الكرة الهولوجرام: كرة أرضية على قاعدة نور (في الصفحة وعلى المكتب) ---------- */
  const TURN = Math.PI * 2;
  const frac = n => n - Math.floor(n);
  const rgba = (hex, alpha) => {
    const n = parseInt(hex.slice(1), 16);
    return `rgba(${n >> 16}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
  };
  // خطوط الطول والعرض
  const grid = [];
  for (let lon = -180; lon < 180; lon += 30) grid.push(Array.from({ length: 37 }, (v, i) => vector(lon, -90 + i * 5)));
  for (let lat = -60; lat <= 60; lat += 30) grid.push(Array.from({ length: 73 }, (v, i) => vector(-180 + i * 5, lat)));

  let dotsPromise = null;
  function loadDots() {
    if (!dotsPromise) {
      dotsPromise = loadTopology().then(topology => {
        if (topology) return landDots(topology, 1.8);
        dotsPromise = null;
        return [];
      });
    }
    return dotsPromise;
  }

  // بيتابع حالة عنصر (ساكت، سامعك، سمع اسمه، بيفكر، بيتكلم) ويحوّلها لألوان وحركة
  function follow(element) {
    const weights = { listening: 0, awake: 0, thinking: 0, speaking: 0 };
    const SPIN = { idle: 6, listening: 10, awake: 40, thinking: 55, speaking: 16 };
    const ORBIT = { idle: 1, listening: 1.3, awake: 3, thinking: 4.5, speaking: 1.6 };
    let seen = '', light = '#2a9df4', bright = '#bfe9ff', time = 0, lon = 30, orbit = 0;
    return dt => {
      const state = element.dataset.state || 'idle';
      if (state !== seen) {
        seen = state;
        const style = getComputedStyle(element);
        light = style.getPropertyValue('--c').trim() || light;
        bright = style.getPropertyValue('--deep').trim() || bright;
      }
      const k = dt ? 1 - Math.exp(-dt * 8) : 1; // انتقال ناعم
      Object.keys(weights).forEach(key => { weights[key] += ((state === key ? 1 : 0) - weights[key]) * k; });
      time += dt;
      lon += dt * (SPIN[state] || 6);
      orbit += dt * (ORBIT[state] || 1);
      return { time, lon, orbit, light, bright, weights, hearing: element.classList.contains('hearing') };
    };
  }

  // بيرسم الكرة ونصف قطرها R. أقصى حاجة بتوصلها: 1.52R تحت و1.5R على الجنبين
  function drawHolo(c, o) {
    const { cx, cy, R, time, light, bright, weights } = o;
    const base = cy + R * 1.22;
    const r = R * (1 + weights.awake * .05 * Math.abs(Math.sin(time * 7)));

    function ellipse(y, rx, width, colour, dash, offset) {
      c.lineWidth = width;
      c.strokeStyle = colour;
      c.setLineDash(dash || []);
      c.lineDashOffset = offset || 0;
      c.beginPath();
      c.ellipse(cx, y, rx, rx * .2, 0, 0, TURN);
      c.stroke();
      c.setLineDash([]);
    }

    function circle(radius, width, colour, dash, offset) {
      c.lineWidth = width;
      c.strokeStyle = colour;
      c.setLineDash(dash || []);
      c.lineDashOffset = offset || 0;
      c.beginPath();
      c.arc(cx, cy, radius, 0, TURN);
      c.stroke();
      c.setLineDash([]);
    }

    function platform() { // القاعدة اللي بتطلّع النور
      const rx = R * 1.5;
      const beam = c.createLinearGradient(0, base, 0, cy);
      beam.addColorStop(0, rgba(light, .45));
      beam.addColorStop(1, rgba(light, 0));
      c.fillStyle = beam;
      c.beginPath();
      c.moveTo(cx - rx * .34, base);
      c.lineTo(cx - R * .92, cy + R * .3);
      c.lineTo(cx + R * .92, cy + R * .3);
      c.lineTo(cx + rx * .34, base);
      c.fill();
      for (let i = 0; i < 16; i++) { // خيوط النور
        const at = frac(i * .618) * 2 - 1;
        c.lineWidth = 2;
        c.strokeStyle = rgba(bright, .05 + .1 * Math.abs(Math.sin(time * 1.7 + i)));
        c.beginPath();
        c.moveTo(cx + at * rx * .3, base);
        c.lineTo(cx + at * R * .85, cy + R * .55);
        c.stroke();
      }
      ellipse(base + R * .08, rx, 5, rgba(light, .35));
      c.save();
      c.translate(cx, base);
      c.scale(1, .2);
      const glow = c.createRadialGradient(0, 0, 0, 0, 0, rx);
      glow.addColorStop(0, 'rgba(240, 250, 255, .95)');
      glow.addColorStop(.18, rgba(light, .75));
      glow.addColorStop(.6, rgba(light, .25));
      glow.addColorStop(1, rgba(light, .06));
      c.fillStyle = glow;
      c.beginPath();
      c.arc(0, 0, rx, 0, TURN);
      c.fill();
      c.restore();
      ellipse(base, rx, 2, rgba(bright, .8));
      ellipse(base, rx * .84, 5, rgba(light, .6), [rx * .3, rx * .12], -time * 40);
      ellipse(base, rx * .6, 1.5, rgba(bright, .8), [6, 8], time * 30);
      ellipse(base, rx * .34, 4, rgba(bright, .9));
    }

    // حلقة مايلة حوالين الكرة: نصها ورا ونصها قدام
    function ring(front, radius, roll, speed, alpha) {
      const at = a => {
        const x = Math.cos(a) * radius;
        const z = Math.sin(a) * radius;
        const y = -z * Math.sin(.3);
        return { x: cx + r * (x * Math.cos(roll) - y * Math.sin(roll)), y: cy - r * (x * Math.sin(roll) + y * Math.cos(roll)), z };
      };
      c.globalAlpha = alpha;
      c.lineWidth = front ? 2 : 1;
      c.strokeStyle = rgba(bright, front ? .8 : .28);
      c.beginPath();
      const from = front ? 0 : Math.PI;
      for (let i = 0; i <= 48; i++) {
        const q = at(from + i / 48 * Math.PI);
        if (i) c.lineTo(q.x, q.y); else c.moveTo(q.x, q.y);
      }
      c.stroke();
      const moon = at(o.orbit * speed);
      if ((moon.z >= 0) === front) {
        c.fillStyle = '#ffffff';
        c.beginPath();
        c.arc(moon.x, moon.y, Math.max(2, r / 32), 0, TURN);
        c.fill();
      }
      c.globalAlpha = 1;
    }
    const rings = front => {
      ring(front, 1.3, .34, .5, 1);
      ring(front, 1.44, -.22, -.35, 1);
      if (weights.thinking > .02) ring(front, 1.22, 1.35, .9, weights.thinking);
    };

    function globe() {
      const spin = o.lon * Math.PI / 180, cs = Math.cos(spin), sn = Math.sin(spin), ct = Math.cos(.26), st = Math.sin(.26);
      const turn = v => {
        const x = v[0] * cs - v[2] * sn, z = v[2] * cs + v[0] * sn;
        return [x, v[1] * ct - z * st, v[1] * st + z * ct];
      };
      const halo = c.createRadialGradient(cx, cy, r * .92, cx, cy, r * 1.24);
      halo.addColorStop(0, rgba(light, .45));
      halo.addColorStop(1, rgba(light, 0));
      c.fillStyle = halo;
      c.beginPath();
      c.arc(cx, cy, r * 1.24, 0, TURN);
      c.fill();
      c.beginPath();
      c.arc(cx, cy, r, 0, TURN);
      c.fillStyle = 'rgba(3, 14, 36, .6)';
      c.fill();
      const body = c.createRadialGradient(cx, cy, r * .2, cx, cy, r);
      body.addColorStop(0, rgba(light, .14));
      body.addColorStop(.72, rgba(light, .26));
      body.addColorStop(1, rgba(light, .72));
      c.fillStyle = body;
      c.fill();

      c.lineWidth = 1;
      [false, true].forEach(front => {
        c.strokeStyle = rgba(bright, front ? .28 : .09);
        c.beginPath();
        grid.forEach(line => {
          let pen = false;
          line.forEach(v => {
            const q = turn(v);
            if ((q[2] > 0) !== front) { pen = false; return; }
            if (pen) c.lineTo(cx + q[0] * r, cy - q[1] * r); else c.moveTo(cx + q[0] * r, cy - q[1] * r);
            pen = true;
          });
        });
        c.stroke();
      });

      const size = Math.max(1.15, r / 88);
      o.dots.forEach((v, i) => {
        const q = turn(v);
        const city = i % 19 === 0; // أنوار المدن
        c.globalAlpha = q[2] > 0 ? .4 + .6 * q[2] : .14;
        c.fillStyle = q[2] > 0 && city ? '#ffffff' : bright;
        const s = q[2] > 0 ? (city ? size * 1.5 : size) : size * .8;
        c.fillRect(cx + q[0] * r - s / 2, cy - q[1] * r - s / 2, s, s);
      });
      c.globalAlpha = 1;
      circle(r, 8, rgba(light, .32)); // حرف منوّر
      circle(r, 2, rgba(bright, .95));
    }

    // الشكل اللي حوالين الكرة بيتغير مع كل حالة
    function effects() {
      if (weights.listening > .02) { // موجات داخلة، وبتقوى وإنت بتتكلم
        for (let i = 0; i < 3; i++) {
          const p = frac(time * (o.hearing ? .9 : .45) + i / 3);
          circle(r * (1.05 + p * .38), o.hearing ? 4.5 : 2.5, rgba(light, weights.listening * (1 - p) * (o.hearing ? 1 : .8)));
        }
      }
      if (weights.awake > .02) { // نجمة نور
        c.lineCap = 'round';
        for (let i = 0; i < 40; i++) {
          const a = i / 40 * TURN + time * .6;
          const to = r * (1.07 + (i % 2 ? .14 : .33) * (.85 + .15 * Math.sin(time * 9 + i)));
          c.lineWidth = i % 2 ? 2 : 3.5;
          c.strokeStyle = rgba(i % 2 ? light : bright, weights.awake);
          c.beginPath();
          c.moveTo(cx + Math.cos(a) * r * 1.07, cy + Math.sin(a) * r * 1.07);
          c.lineTo(cx + Math.cos(a) * to, cy + Math.sin(a) * to);
          c.stroke();
        }
        c.lineCap = 'butt';
      }
      if (weights.thinking > .02) { // دواير متقطعة بتلف عكس بعض
        circle(r * 1.09, 4, rgba(light, weights.thinking), [r * .5, r * .22], -time * 130);
        circle(r * 1.18, 2, rgba(bright, weights.thinking), [r * .16, r * .14], time * 100);
      }
      if (weights.speaking > .02) { // موجة صوت حوالين الكرة
        const loud = .7 + .3 * Math.sin(time * 6.5) * Math.sin(time * 2.3);
        c.beginPath();
        for (let i = 0; i <= 160; i++) {
          const a = i / 160 * TURN;
          const d = r * (1.19 + loud * (.1 * Math.sin(8 * a + time * 7) + .05 * Math.sin(3 * a - time * 4)));
          if (i) c.lineTo(cx + Math.cos(a) * d, cy + Math.sin(a) * d); else c.moveTo(cx + Math.cos(a) * d, cy + Math.sin(a) * d);
        }
        c.lineWidth = 9;
        c.strokeStyle = rgba(light, weights.speaking * .35);
        c.stroke();
        c.lineWidth = 2.5;
        c.strokeStyle = rgba(bright, weights.speaking);
        c.stroke();
      }
    }

    platform();
    rings(false);
    globe();
    rings(true);
    effects();
  }

  // الكرة اللي في الصفحة: هي نفسها زرار الاستماع
  function ball(button, canvas) {
    const c = canvas.getContext && canvas.getContext('2d');
    if (!c) return;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)');
    const read = follow(button);
    let W = 0, H = 0, dots = [], last = 0;

    function draw(dt) {
      if (!W || !H) return;
      c.clearRect(0, 0, W, H);
      drawHolo(c, Object.assign({ cx: W / 2, cy: H * .48, R: Math.min(H * .31, W / 3.1), dots }, read(dt)));
    }
    function size() {
      W = canvas.clientWidth;
      H = canvas.clientHeight;
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(W * ratio);
      canvas.height = Math.round(H * ratio);
      c.setTransform(ratio, 0, 0, ratio, 0, 0);
      draw(0);
    }
    function loop(now) {
      requestAnimationFrame(loop);
      if (still.matches || (last && now - last < 30)) return;
      const dt = last ? Math.min((now - last) / 1000, .1) : 0;
      last = now;
      if (!document.body.classList.contains('desk-open')) draw(dt);
    }
    // لو الحركة متقفلة في الجهاز بنرسم مرة كل ما الحالة تتغير
    new MutationObserver(() => { if (still.matches) draw(0); }).observe(button, { attributes: true, attributeFilter: ['data-state', 'class'] });
    if (window.ResizeObserver) new ResizeObserver(size).observe(canvas); else window.addEventListener('resize', size);
    size();
    loadDots().then(found => { dots = found; draw(0); });
    requestAnimationFrame(loop);
  }

  /* ---------- الخلفية: أرضية المعمل ونقط النور، وعلى المكتب الكرة في النص ---------- */
  function scene(canvas) {
    const c = canvas.getContext && canvas.getContext('2d');
    if (!c) return;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sparks = Array.from({ length: 44 }, (v, i) => ({ u: frac(i * .618), v: frac(i * .381 + .1), size: 1 + frac(i * .73) * 1.8, speed: .012 + frac(i * .29) * .03 }));
    const deskElement = document.getElementById('desk');
    const read = follow(deskElement);
    let W = 0, H = 0, dots = [], last = 0, time = 0;

    const desk = () => document.body.classList.contains('desk-open');

    // أرضية المعمل: خطوط رايحة للعمق
    function floor() {
      const top = H * .66;
      const fade = c.createLinearGradient(0, top, 0, H);
      fade.addColorStop(0, 'rgba(56, 189, 248, 0)');
      fade.addColorStop(1, 'rgba(56, 189, 248, .22)');
      c.strokeStyle = fade;
      c.lineWidth = 1;
      c.beginPath();
      for (let i = -12; i <= 12; i++) { c.moveTo(W / 2 + i * 34, top); c.lineTo(W / 2 + i * 190, H); }
      for (let y = top + 12, gap = 14; y < H; y += gap, gap *= 1.35) { c.moveTo(0, y); c.lineTo(W, y); }
      c.stroke();
    }

    function particles() {
      c.fillStyle = '#8fdcff';
      sparks.forEach((p, i) => {
        const up = frac(p.v - time * p.speed);
        c.globalAlpha = .65 * Math.sin(up * Math.PI);
        c.fillRect(p.u * W + Math.sin(time * .6 + i) * 8, up * H, p.size, p.size);
      });
      c.globalAlpha = 1;
    }

    function draw(dt) {
      time += dt;
      c.clearRect(0, 0, W, H);
      floor();
      if (desk()) drawHolo(c, Object.assign({ cx: W / 2, cy: H * .43, R: Math.min(W * .3, H * .25), dots }, read(dt)));
      particles();
    }
    function layout() {
      W = window.innerWidth;
      H = window.innerHeight;
      const ratio = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.round(W * ratio);
      canvas.height = Math.round(H * ratio);
      c.setTransform(ratio, 0, 0, ratio, 0, 0);
      draw(0);
    }

    // حوالين ٣٠ صورة في الثانية كفاية، وبتقف لما الكاميرا مغطية الخلفية أو إنت حاطط صورتك
    function loop(now) {
      requestAnimationFrame(loop);
      if (still.matches || (last && now - last < 30)) return;
      const dt = last ? Math.min((now - last) / 1000, .1) : 0;
      last = now;
      if (document.body.classList.contains('custom-wall') || (desk() && deskElement.classList.contains('live'))) return;
      draw(dt);
    }

    window.addEventListener('resize', layout);
    new MutationObserver(layout).observe(document.body, { attributes: true, attributeFilter: ['class'] });
    new MutationObserver(() => { if (still.matches && desk()) draw(0); }).observe(deskElement, { attributes: true, attributeFilter: ['data-state'] });
    if (still.addEventListener) still.addEventListener('change', layout);
    layout();
    loadDots().then(found => { dots = found; draw(0); });
    requestAnimationFrame(loop);
  }

  /* env: { on(), services(), getToken(), canLive(), enable(id), connectGoogle(cb), toggleListening(), importVision(url), store } */
  function create(env) {
    const $ = id => document.getElementById(id);
    const desk = $('desk');
    const video = $('deskVideo');
    const overlay = $('deskHands');
    const wins = $('deskWins');
    const prefs = Object.assign({ camera: true, hands: !window.matchMedia('(pointer: coarse)').matches }, env.store.get('desk'));
    const hands = new Map();
    let stream = null;
    let cameraRequest = null;
    let tracker = null;
    let trackerPromise = null;
    let frame = 0;
    let lastTime = -1;
    let z = 10;

    const savePrefs = () => env.store.set('desk', prefs);
    const status = text => { $('deskStatus').textContent = text; };
    let captionTimer = null;
    const caption = text => {
      clearTimeout(captionTimer);
      $('deskCaption').textContent = text;
      if (text) captionTimer = setTimeout(() => { $('deskCaption').textContent = ''; }, 12000);
    };
    const small = () => window.innerWidth < 700;

    /* ---------- النوافذ ---------- */
    const raise = box => { box.style.zIndex = ++z; };

    function moveWindow(box, x, y) {
      box.style.left = Math.max(0, Math.min(x, desk.clientWidth - box.offsetWidth)) + 'px';
      box.style.top = Math.max(0, Math.min(y, desk.clientHeight - 48)) + 'px';
    }

    // النافذة الجديدة بتروح لأفضى عمود، تحت اللي فيه
    function placeWindow(box) {
      const width = box.offsetWidth;
      const columns = Math.max(1, Math.floor((desk.clientWidth - 8) / (width + 12)));
      const others = Array.from(wins.children).filter(w => w !== box);
      let best = null;
      for (let i = 0; i < columns; i++) {
        const x = 8 + i * (width + 12);
        const bottom = others.filter(w => w.offsetLeft < x + width && w.offsetLeft + w.offsetWidth > x)
          .reduce((max, w) => Math.max(max, w.offsetTop + w.offsetHeight + 8), 52);
        if (!best || bottom < best.y) best = { x, y: bottom };
      }
      // لو مفيش مكان، بنرصّها متدرّجة فوق بعض
      const room = desk.clientHeight - 100 - box.offsetHeight;
      if (best.y > Math.max(52, room)) best.y = 52 + (others.length % 4) * (small() ? 64 : 36);
      moveWindow(box, best.x, best.y);
    }

    function closeWindow(box) {
      if (box.cleanup) box.cleanup();
      box.remove();
    }
    const closeWindows = () => Array.from(wins.children).forEach(closeWindow);
    const findWindow = key => Array.from(wins.children).find(w => w.dataset.key === key);

    function openWindow(key, title, build) {
      const existing = findWindow(key);
      if (existing) { raise(existing); return existing; }
      const box = el('div', 'win');
      box.dataset.key = key;
      const head = el('div', 'win-head');
      const close = button('✕', () => closeWindow(box), 'win-close');
      close.setAttribute('aria-label', 'اقفل النافذة');
      const name = el('span', '', title);
      name.dir = 'auto';
      head.append(name, close);
      const body = el('div', 'win-body');
      box.append(head, body);
      wins.appendChild(box);
      box.addEventListener('pointerdown', () => raise(box));
      let from = null;
      head.addEventListener('pointerdown', e => {
        if (e.target.closest('button')) return;
        from = { x: box.offsetLeft - e.clientX, y: box.offsetTop - e.clientY };
        head.setPointerCapture(e.pointerId);
      });
      head.addEventListener('pointermove', e => { if (from) moveWindow(box, e.clientX + from.x, e.clientY + from.y); });
      head.addEventListener('pointerup', () => { from = null; });
      head.addEventListener('pointercancel', () => { from = null; });
      build(body, box);
      placeWindow(box);
      raise(box);
      return box;
    }

    // نوافذ البيانات بتتحدّث كل مرة تفتحها
    function freshWindow(key, title, build) {
      const existing = findWindow(key);
      if (existing) closeWindow(existing);
      return openWindow(key, title, build);
    }

    function clockWindow() {
      openWindow('clock', 'الساعة', (body, box) => {
        const time = el('p', 'big');
        const date = el('p', 'hint');
        body.append(time, date);
        const tick = () => {
          const now = new Date();
          time.textContent = now.toLocaleTimeString('ar-EG-u-nu-latn', { hour: 'numeric', minute: '2-digit' });
          date.textContent = now.toLocaleDateString('ar-EG-u-nu-latn', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
        };
        tick();
        const timer = setInterval(tick, 1000);
        box.cleanup = () => clearInterval(timer);
      });
    }

    function weatherWindow(city) {
      freshWindow('weather', 'الطقس', body => {
        body.textContent = 'بحمّل...';
        env.services().weather(city).then(w => {
          body.textContent = '';
          body.append(
            el('p', 'big', w.temperature + '°'),
            el('p', '', w.city + ' · ' + w.condition),
            el('p', 'hint', 'العظمى ' + w.max + '° · الصغرى ' + w.min + '° · رطوبة ' + w.humidity + '٪ · رياح ' + w.windKmh + ' كم/س'),
            el('p', 'hint', 'البيانات: Open-Meteo.com'));
        }).catch(e => { body.textContent = errorText(e); });
      });
    }

    function needGoogle(body, then) {
      body.textContent = '';
      const link = button('ربط جوجل', () => env.connectGoogle(then), 'primary');
      link.dataset.gesture = '1';
      body.append(el('p', '', 'جوجل مش مربوط.'), link);
    }

    // المواعيد والإيميلات: نفس الأدوات اللي الذكاء بيستخدمها
    function listWindow(key, title, service, toolName, args, row, empty) {
      freshWindow(key, title, (body, box) => {
        if (!env.on()[service]) { body.textContent = 'الزرار ده مقفول. افتحه من + في الصفحة الرئيسية.'; return; }
        if (!env.getToken()) { needGoogle(body, () => { closeWindow(box); listWindow(key, title, service, toolName, args, row, empty); }); return; }
        body.textContent = 'بحمّل...';
        const tool = env.services().tools(env.on()).find(t => t.name === toolName);
        tool.run(args).then(items => {
          body.textContent = '';
          if (!items.length) { body.textContent = empty; return; }
          items.slice(0, 5).forEach(item => {
            const [main, extra] = row(item);
            const line = el('div', 'row-item');
            const first = el('b', '', main);
            first.dir = 'auto';
            const second = el('span', 'hint', extra);
            second.dir = 'auto';
            line.append(first, second);
            body.appendChild(line);
          });
        }).catch(e => { body.textContent = errorText(e); });
      });
    }
    const eventsWindow = () => listWindow('calendar', 'المواعيد الجاية', 'calendar', 'list_events', {},
      e => [e.title, day(e.start)], 'مفيش مواعيد الأسبوع ده.');
    const mailWindow = () => listWindow('email', 'إيميلات مش مقروءة', 'gmail', 'search_email', { query: 'is:unread in:inbox', max: 5 },
      m => [m.subject || '(من غير عنوان)', String(m.from).replace(/\s*<[^>]*>/, '').replace(/"/g, '')], 'مفيش إيميلات مش مقروءة.');

    /* ---------- البث المباشر ---------- */
    function streamWindow(item) {
      openWindow('video:' + item.id, item.title, (body, box) => {
        box.classList.add('stream');
        const player = document.createElement('iframe');
        player.src = 'https://www.youtube-nocookie.com/embed/' + item.id + '?autoplay=1&mute=1&playsinline=1';
        player.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
        player.referrerPolicy = 'strict-origin-when-cross-origin'; // يوتيوب بيرفض المشغّل من غيرها
        player.title = item.title;
        body.appendChild(player);
      });
    }

    async function cameras(place, label) {
      open();
      const name = label || place;
      const old = findWindow('cameras-setup');
      if (old) closeWindow(old);
      if (!env.canLive()) {
        openWindow('cameras-setup', 'بث مباشر', body => {
          const enable = button('فعّل واربط جوجل', () => {
            env.enable('cameras');
            env.connectGoogle(() => cameras(place, label));
          }, 'primary');
          enable.dataset.gesture = '1';
          body.append(el('p', '', 'عشان أجيب بث مباشر من «' + name + '» لازم تفعّل الكاميرات المباشرة وتربط جوجل.'), enable);
        });
        return { ok: false, reason: 'needs_setup' };
      }
      status('بدوّر على بث مباشر من ' + name + '...');
      try {
        const found = await env.services().searchLive(place, 3);
        if (desk.hidden) return { ok: true, count: 0 };
        if (!found.length) { status('ملقتش بث مباشر من ' + name + '.'); return { ok: true, count: 0 }; }
        const picks = found.slice(0, small() ? 1 : 2);
        picks.forEach(streamWindow);
        // بنحدد العدد عشان الجهاز ميتقلش
        const all = Array.from(wins.querySelectorAll('.win.stream'));
        all.slice(0, Math.max(0, all.length - (small() ? 1 : 4))).forEach(closeWindow);
        status('بث مباشر من ' + name + ' (من يوتيوب، والصوت مكتوم).');
        return { ok: true, count: picks.length };
      } catch (e) {
        status('');
        freshWindow('cameras-error', 'بث مباشر', body => { body.textContent = errorText(e); });
        return { ok: false, reason: errorText(e) };
      }
    }

    function cityChips() {
      const chips = el('div', 'chips');
      root.Services.CITIES.forEach(c => chips.appendChild(button(c.ar, () => cameras(c.en, c.ar))));
      return chips;
    }

    function pickerWindow() {
      openWindow('picker', 'بث مباشر', body => {
        const form = el('form', 'picker');
        const input = el('input');
        input.type = 'text';
        input.placeholder = 'أو اكتب مكان...';
        const go = el('button', 'primary', 'دوّر');
        go.type = 'submit';
        form.append(input, go);
        form.addEventListener('submit', e => {
          e.preventDefault();
          if (input.value.trim()) cameras(input.value.trim());
        });
        body.append(cityChips(), form);
      });
    }

    /* ---------- الكرة الأرضية ---------- */
    function globeWindow() {
      openWindow('globe', 'الكرة الأرضية', (body, box) => {
        const size = 300;
        const canvas = el('canvas', 'globe');
        const ratio = Math.min(2, window.devicePixelRatio || 1);
        canvas.width = canvas.height = size * ratio;
        const c = canvas.getContext('2d');
        c.scale(ratio, ratio);
        const middle = size / 2;
        const radius = middle - 8;
        let lon0 = 30;
        let lat0 = 22;
        let land = [];
        let touched = 0;
        let pointer = null;
        let animation = 0;

        const at = (lon, lat) => {
          const q = project(lon, lat, lon0, lat0);
          return { x: middle + radius * q.x, y: middle - radius * q.y, z: q.z };
        };
        const line = points => {
          let pen = false;
          points.forEach(([lon, lat]) => {
            const q = at(lon, lat);
            if (q.z <= 0) { pen = false; return; }
            if (pen) c.lineTo(q.x, q.y); else c.moveTo(q.x, q.y);
            pen = true;
          });
        };
        const steps = (from, to, by) => Array.from({ length: Math.floor((to - from) / by) + 1 }, (v, i) => from + i * by);

        function draw() {
          c.clearRect(0, 0, size, size);
          const glow = c.createRadialGradient(middle - 40, middle - 40, 20, middle, middle, radius);
          glow.addColorStop(0, '#0e7490');
          glow.addColorStop(1, '#0b3556');
          c.fillStyle = glow;
          c.beginPath();
          c.arc(middle, middle, radius, 0, Math.PI * 2);
          c.fill();
          c.lineWidth = 2;
          c.strokeStyle = '#38bdf8';
          c.stroke();

          c.lineWidth = 1;
          c.strokeStyle = 'rgba(56,189,248,.18)';
          c.beginPath();
          steps(-180, 150, 30).forEach(lon => line(steps(-90, 90, 5).map(lat => [lon, lat])));
          steps(-60, 60, 30).forEach(lat => line(steps(-180, 180, 5).map(lon => [lon, lat])));
          c.stroke();

          c.strokeStyle = 'rgba(165,243,252,.9)';
          c.beginPath();
          land.forEach(line);
          c.stroke();

          c.font = '11px system-ui, Tahoma, sans-serif';
          c.textAlign = 'center';
          const labels = [];
          root.Services.CITIES.forEach(city => {
            const q = at(city.lon, city.lat);
            if (q.z <= 0.15) return;
            c.fillStyle = '#fbbf24';
            c.beginPath();
            c.arc(q.x, q.y, 3.5, 0, Math.PI * 2);
            c.fill();
            // الاسم فوق النقطة، ولو زحمة تحتها، ولو برضه زحمة نسيب النقطة بس
            const half = c.measureText(city.ar).width / 2 + 2;
            const y = [q.y - 7, q.y + 15].find(at => !labels.some(l => Math.abs(l.x - q.x) < l.half + half && Math.abs(l.y - at) < 11));
            if (y === undefined) return;
            labels.push({ x: q.x, y, half });
            c.lineWidth = 3;
            c.strokeStyle = 'rgba(3,20,35,.85)';
            c.strokeText(city.ar, q.x, y);
            c.fillStyle = '#ffffff';
            c.fillText(city.ar, q.x, y);
          });
        }

        canvas.spinBy = (dx, dy) => {
          lon0 -= dx * 0.4;
          lat0 = Math.max(-70, Math.min(70, lat0 + dy * 0.4));
          touched = Date.now();
        };
        canvas.tapAt = (clientX, clientY) => {
          const r = canvas.getBoundingClientRect();
          const x = (clientX - r.left) * size / r.width;
          const y = (clientY - r.top) * size / r.height;
          let best = null;
          root.Services.CITIES.forEach(city => {
            const q = at(city.lon, city.lat);
            const d = Math.hypot(q.x - x, q.y - y);
            if (q.z > 0.15 && d < 18 && (!best || d < best.d)) best = { d, city };
          });
          if (best) cameras(best.city.en, best.city.ar);
        };
        canvas.addEventListener('pointerdown', e => {
          pointer = { x: e.clientX, y: e.clientY, moved: 0 };
          canvas.setPointerCapture(e.pointerId);
        });
        canvas.addEventListener('pointermove', e => {
          if (!pointer) return;
          const dx = e.clientX - pointer.x;
          const dy = e.clientY - pointer.y;
          pointer.moved += Math.abs(dx) + Math.abs(dy);
          Object.assign(pointer, { x: e.clientX, y: e.clientY });
          canvas.spinBy(dx, dy);
        });
        canvas.addEventListener('pointerup', e => {
          if (pointer && pointer.moved < 8) canvas.tapAt(e.clientX, e.clientY);
          pointer = null;
        });
        canvas.addEventListener('pointercancel', () => { pointer = null; });

        const spin = () => {
          if (!pointer && Date.now() - touched > 3000) lon0 += 0.12;
          draw();
          animation = requestAnimationFrame(spin);
        };
        body.append(canvas, cityChips(), el('p', 'hint', 'اسحب الكرة تلفّها، ودوس على مدينة تشوف بث مباشر.'));
        spin();
        loadLand().then(l => { land = l; });
        box.cleanup = () => cancelAnimationFrame(animation);
      });
    }

    /* ---------- الكاميرا ---------- */
    function startCamera() {
      if (stream) return Promise.resolve(true);
      if (cameraRequest) return cameraRequest;
      cameraRequest = (async () => {
        try {
          const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
          // ممكن تكون قفلت المكتب وهو مستني الإذن
          if (desk.hidden || !prefs.camera) { s.getTracks().forEach(t => t.stop()); return false; }
          stream = s;
          video.srcObject = s;
          await video.play().catch(() => {});
          desk.classList.add('live');
          return true;
        } catch (e) {
          status('مقدرتش أفتح الكاميرا. اسمح بيها من القفل اللي جنب عنوان الموقع.');
          return false;
        }
      })().finally(() => { cameraRequest = null; });
      return cameraRequest;
    }

    function stopCamera() {
      stopHands();
      if (stream) stream.getTracks().forEach(t => t.stop());
      stream = null;
      video.srcObject = null;
      desk.classList.remove('live');
    }

    /* ---------- تتبع الإيد ---------- */
    function loadTracker() {
      if (tracker) return Promise.resolve(tracker);
      if (!trackerPromise) {
        trackerPromise = (async () => {
          let last;
          for (const version of VERSIONS) {
            try {
              const mp = await env.importVision(CDN(version) + '/vision_bundle.mjs');
              const files = await mp.FilesetResolver.forVisionTasks(CDN(version) + '/wasm');
              const make = delegate => mp.HandLandmarker.createFromOptions(files, {
                baseOptions: { modelAssetPath: HAND_MODEL, delegate }, runningMode: 'VIDEO', numHands: 2
              });
              tracker = await make('GPU').catch(() => make('CPU'));
              return tracker;
            } catch (e) {
              last = e;
              console.warn('hand tracking', version, e);
            }
          }
          throw last;
        })().catch(e => { trackerPromise = null; throw e; });
      }
      return trackerPromise;
    }

    async function startHands() {
      if (!(await startCamera()) || !prefs.hands) return;
      status('بجهّز تتبع الإيد... أول مرة بتاخد شوية.');
      try {
        await loadTracker();
      } catch (e) {
        status('تتبع الإيد مشتغلش هنا. تقدر تحرّك النوافذ بالماوس أو اللمس.');
        return;
      }
      if (!prefs.hands || desk.hidden || !stream) return;
      status('ارفع إيدك قدام الكاميرا. ضم الإبهام والسبابة عشان تمسك.');
      cancelAnimationFrame(frame);
      loop();
    }

    function stopHands() {
      cancelAnimationFrame(frame);
      hands.forEach(h => release(h, false));
      hands.clear();
      overlay.getContext('2d').clearRect(0, 0, overlay.width, overlay.height);
    }

    function loop() {
      frame = requestAnimationFrame(loop);
      if (video.readyState < 2 || video.currentTime === lastTime) return;
      lastTime = video.currentTime;
      try {
        track(tracker.detectForVideo(video, performance.now()));
      } catch (e) {
        console.warn(e);
        stopHands();
        status('تتبع الإيد وقف. دوس ✋ مرتين تشغّله تاني.');
      }
    }

    // الإيد بتلمس عناصر المكتب بس. رسالة التأكيد برّه، فلازم ماوس أو لمس
    const under = h => {
      const node = document.elementFromPoint(h.x, h.y);
      return node && desk.contains(node) ? node : null;
    };

    function grab(h) {
      const node = under(h);
      if (!node) return;
      const box = node.closest('.win');
      if (box) raise(box);
      const pressed = node.closest('button');
      const globe = node.closest('canvas.globe');
      if (pressed) h.press = pressed;
      else if (globe) h.globe = { node: globe, moved: 0 };
      else if (box) h.win = { box, dx: box.offsetLeft - h.x, dy: box.offsetTop - h.y };
    }

    function release(h, completed) {
      const node = completed && under(h);
      if (node && h.press && node.closest('button') === h.press) {
        // المتصفح مبيفتحش نافذة جوجل غير بدوسة حقيقية
        if (h.press.dataset.gesture) status('الزرار ده لازم تدوسه بالماوس أو اللمس.');
        else h.press.click();
      }
      if (completed && h.globe && h.globe.moved < 25) h.globe.node.tapAt(h.x, h.y);
      if (h.hover) h.hover.classList.remove('hover');
      h.press = h.win = h.globe = h.hover = null;
    }

    function track(result) {
      const list = (result && result.landmarks) || [];
      const width = desk.clientWidth;
      const height = desk.clientHeight;
      if (overlay.width !== width || overlay.height !== height) { overlay.width = width; overlay.height = height; }
      const c = overlay.getContext('2d');
      c.clearRect(0, 0, width, height);
      const seen = new Set();
      list.forEach((lm, i) => {
        const side = result.handedness && result.handedness[i] && result.handedness[i][0];
        let key = (side && side.categoryName) || String(i);
        if (seen.has(key)) key += i;
        seen.add(key);
        const points = lm.map(p => mapPoint(p, video.videoWidth, video.videoHeight, width, height));
        const raw = { x: (points[4].x + points[8].x) / 2, y: (points[4].y + points[8].y) / 2 };
        let h = hands.get(key);
        if (!h) { h = { x: raw.x, y: raw.y, down: false }; hands.set(key, h); }
        const dx = (raw.x - h.x) * 0.5;
        const dy = (raw.y - h.y) * 0.5;
        h.x += dx;
        h.y += dy;
        const down = isPinching(pinchRatio(lm, video.videoWidth, video.videoHeight), h.down);
        if (down && !h.down) grab(h);
        else if (down) {
          if (h.win) moveWindow(h.win.box, h.x + h.win.dx, h.y + h.win.dy);
          if (h.globe) { h.globe.node.spinBy(dx, dy); h.globe.moved += Math.abs(dx) + Math.abs(dy); }
        } else if (h.down) release(h, true);
        h.down = down;
        const over = under(h);
        const target = over && over.closest('button');
        if (h.hover !== target) {
          if (h.hover) h.hover.classList.remove('hover');
          if (target) target.classList.add('hover');
          h.hover = target;
        }

        c.strokeStyle = 'rgba(56,189,248,.55)';
        c.lineWidth = 2;
        c.beginPath();
        BONES.forEach(([a, b]) => { c.moveTo(points[a].x, points[a].y); c.lineTo(points[b].x, points[b].y); });
        c.stroke();
        c.strokeStyle = down ? '#4ade80' : '#38bdf8';
        c.lineWidth = 3;
        c.beginPath();
        c.arc(h.x, h.y, down ? 11 : 17, 0, Math.PI * 2);
        c.stroke();
      });
      hands.forEach((h, key) => { if (!seen.has(key)) { release(h, false); hands.delete(key); } });
    }

    /* ---------- فتح وقفل ---------- */
    function paint() {
      $('deskCam').setAttribute('aria-pressed', String(prefs.camera));
      $('deskHandsBtn').setAttribute('aria-pressed', String(prefs.camera && prefs.hands));
    }

    function startVideo() {
      if (!prefs.camera) return;
      if (prefs.hands) startHands(); else startCamera();
    }

    function open() {
      if (!desk.hidden) return;
      desk.hidden = false;
      document.body.classList.add('desk-open');
      status('قول «جارفيز» وبعدها طلبك، أو استخدم الأزرار.');
      paint();
      startVideo();
    }

    function close() {
      closeWindows();
      stopCamera();
      desk.hidden = true;
      document.body.classList.remove('desk-open');
      status('');
      caption('');
    }

    function show(what, place) {
      open();
      if (what === 'clock') clockWindow();
      else if (what === 'weather') weatherWindow(place);
      else if (what === 'calendar') eventsWindow();
      else if (what === 'email') mailWindow();
      else if (what === 'globe') globeWindow();
      else if (what === 'cameras') {
        if (place) return cameras(place);
        pickerWindow();
      }
      return null;
    }

    desk.querySelectorAll('[data-open]').forEach(b => b.addEventListener('click', () => show(b.dataset.open)));
    $('deskCam').addEventListener('click', () => {
      prefs.camera = !prefs.camera;
      savePrefs();
      paint();
      if (prefs.camera) startVideo(); else stopCamera();
    });
    $('deskHandsBtn').addEventListener('click', () => {
      const on = !(prefs.camera && prefs.hands);
      prefs.hands = on;
      if (on) prefs.camera = true;
      savePrefs();
      paint();
      if (on) startHands(); else { stopHands(); status(''); }
    });
    $('deskMic').addEventListener('click', () => env.toggleListening());
    $('deskClear').addEventListener('click', closeWindows);
    $('deskExit').addEventListener('click', close);
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !desk.hidden && !document.querySelector('dialog[open]')) close();
    });
    // الكاميرا تقف لما تسيب الصفحة
    document.addEventListener('visibilitychange', () => {
      if (desk.hidden) return;
      if (document.visibilityState === 'hidden') stopCamera(); else startVideo();
    });

    const text = (description, extra) => Object.assign({ type: 'string', description }, extra);
    function tools() {
      return [
        { name: 'show_on_desk',
          description: 'Open the holographic desk on screen and show something on it: desk (just open), clock, weather, calendar, email, globe, or cameras (live video streams of a place).',
          parameters: { type: 'object', required: ['what'], properties: {
            what: text('what to show', { enum: ['desk', 'clock', 'weather', 'calendar', 'email', 'globe', 'cameras'] }),
            place: text('for weather or cameras; for cameras use the English place name') } },
          run: async a => {
            const r = await show(a.what, a.place);
            if (!r) return { shown: true };
            if (r.ok) return { shown: true, liveStreams: r.count };
            return { shown: false, note: r.reason === 'needs_setup' ? 'The user must press the button in the window on screen to enable live cameras and link Google.' : r.reason };
          } },
        { name: 'close_desk', description: 'Close all windows on the holographic desk, or close the desk itself.',
          parameters: { type: 'object', required: ['what'], properties: { what: text('what to close', { enum: ['windows', 'desk'] }) } },
          run: a => { if (a.what === 'desk') close(); else closeWindows(); return { done: true }; } }
      ];
    }

    return {
      open, close, show, closeWindows, caption, status, tools,
      isOpen: () => !desk.hidden,
      count: () => wins.children.length,
      listening: value => $('deskMic').setAttribute('aria-pressed', String(value))
    };
  }

  const Holo = { create, scene, ball, mapPoint, pinchRatio, isPinching, decodeArcs, landRings, project, deskCommand };
  if (typeof module !== 'undefined' && module.exports) module.exports = Holo;
  else root.Holo = Holo;
})(typeof self !== 'undefined' ? self : this);
