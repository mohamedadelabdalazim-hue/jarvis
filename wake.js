/* الصحيان: تصفيقتين بالمايك، وشاشة الترحيب. الصوت بيتحلل على جهازك ومبيتسجلش ولا بيتبعت. */
(function (root) {
  'use strict';

  /* التصفيقة: صوت عالي ومفاجئ بعد هدوء، وبيختفي بسرعة. والمطلوب اتنين ورا بعض. */
  class ClapDetector {
    constructor(options) {
      this.threshold = (options && options.threshold) || 0.3;
      this.reset();
    }

    reset() {
      this.floor = 0.01;       // مستوى دوشة المكان
      this.lastNoise = -1e9;   // آخر لحظة كان فيها صوت
      this.burst = -1e9;       // بداية آخر صوت جه بعد هدوء
      this.onset = null;       // تصفيقة محتملة لسه بنتأكد منها
      this.first = null;       // وقت التصفيقة الأولى
      this.blockUntil = 0;
    }

    // t بالملي ثانية، peak أعلى قيمة صوت (0 لحد 1). بترجع true عند التصفيقتين
    push(t, peak) {
      const noisy = peak > Math.max(this.threshold * 0.35, this.floor * 3);
      if (this.onset) {
        const o = this.onset;
        this.lastNoise = noisy ? t : this.lastNoise;
        if (peak < o.peak * 0.35) { this.onset = null; return this.clap(o.t); }
        if (t - o.t > 160) { this.onset = null; this.first = null; } // صوت ممتد (كلام أو مزيكا)
        else o.peak = Math.max(o.peak, peak);
        return false;
      }
      if (noisy && t - this.lastNoise > 80) this.burst = t;
      // بداية التصفيقة ممكن تتقسم على قراءتين، فبنقيس من أول الصوت
      if (peak > Math.max(this.threshold, this.floor * 6) && t - this.burst <= 40) this.onset = { t, peak };
      if (noisy) this.lastNoise = t;
      else this.floor = this.floor * 0.95 + peak * 0.05;
      return false;
    }

    clap(at) {
      if (at < this.blockUntil) return false;
      const gap = this.first === null ? Infinity : at - this.first;
      if (gap >= 150 && gap <= 900) {
        this.first = null;
        this.blockUntil = at + 2000;
        return true;
      }
      this.first = at;
      return false;
    }
  }

  /* env: { onDouble(), isMuted(), onError(message) } */
  function createClapListener(env) {
    let wanted = false;
    let starting = false;
    let stream = null;
    let context = null;
    let timer = null;

    function release() {
      clearInterval(timer);
      timer = null;
      if (stream) stream.getTracks().forEach(t => t.stop());
      stream = null;
      if (context) context.close().catch(() => {});
      context = null;
    }

    async function start() {
      if (stream || starting) return;
      starting = true;
      try {
        const s = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
        if (!wanted) { s.getTracks().forEach(t => t.stop()); return; }
        stream = s;
        context = new (window.AudioContext || window.webkitAudioContext)();
        const analyser = context.createAnalyser();
        analyser.fftSize = 1024;
        context.createMediaStreamSource(stream).connect(analyser);
        const data = new Float32Array(analyser.fftSize);
        const detector = new ClapDetector();
        timer = setInterval(() => {
          if (env.isMuted()) { detector.reset(); return; }
          analyser.getFloatTimeDomainData(data);
          let peak = 0;
          for (let i = 0; i < data.length; i++) peak = Math.max(peak, Math.abs(data[i]));
          if (detector.push(performance.now(), peak)) env.onDouble();
        }, 16);
        context.resume().catch(() => {});
      } catch (e) {
        wanted = false;
        release();
        env.onError('مقدرتش أشغّل المايك للتصفيق. اسمح بالمايك من القفل اللي جنب عنوان الموقع.');
      } finally {
        starting = false;
      }
    }

    // المتصفح ساعات مبيشغّلش تحليل الصوت غير بعد أول دوسة على الصفحة
    ['pointerdown', 'keydown'].forEach(type => document.addEventListener(type, () => {
      if (context && context.state === 'suspended') context.resume().catch(() => {});
    }));

    return {
      set(on) {
        wanted = !!on;
        if (wanted) start(); else release();
      },
      running: () => !!stream
    };
  }

  /* شاشة الترحيب: حوالي 3 ثواني، وأي دوسة بتعدّيها */
  let bootTimer = null;
  function boot(name) {
    const box = document.getElementById('bootScreen');
    if (!box || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    clearTimeout(bootTimer);
    document.getElementById('bootSub').textContent = 'أهلاً ' + (name || 'يا فندم');
    box.hidden = true;
    void box.offsetWidth; // يعيد الأنيميشن من الأول
    box.hidden = false;
    const end = () => { box.hidden = true; clearTimeout(bootTimer); box.onclick = null; };
    box.onclick = end;
    bootTimer = setTimeout(end, 3000);
  }

  root.Wake = { ClapDetector, createClapListener, boot };
})(typeof self !== 'undefined' ? self : this);
