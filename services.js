/* خدمات جوجل (Gmail / التقويم / يوتيوب) ومتابعة السوشيال من إشعارات الإيميل، والأدوات المتاحة للذكاء الاصطناعي. */
(function (root) {
  'use strict';

  const SOCIAL = {
    facebook: { name: 'فيسبوك', query: 'from:facebookmail.com', url: 'https://www.facebook.com/' },
    instagram: { name: 'إنستجرام', query: 'from:instagram.com', url: 'https://www.instagram.com/' },
    x: { name: 'تويتر (إكس)', query: '{from:x.com from:twitter.com}', url: 'https://x.com/' },
    linkedin: { name: 'لينكدإن', query: 'from:linkedin.com', url: 'https://www.linkedin.com/' },
    tiktok: { name: 'تيك توك', query: 'from:tiktok.com', url: 'https://www.tiktok.com/' }
  };

  const SERVICES = Object.assign({
    gmail: { name: 'جيميل', url: 'https://mail.google.com/' },
    calendar: { name: 'تقويم جوجل', url: 'https://calendar.google.com/' },
    youtube: { name: 'يوتيوب (قناتك)', url: 'https://studio.youtube.com/' },
    web: { name: 'البحث عن معلومات', url: '' },
    cameras: { name: 'كاميرات مباشرة (يوتيوب)', url: '' },
    whatsapp: { name: 'واتساب (إرسال بس)', url: 'https://web.whatsapp.com/' }
  }, SOCIAL);

  const G = 'https://www.googleapis.com/auth/';

  function scopesFor(on) {
    const s = new Set();
    if (on.gmail) { s.add(G + 'gmail.readonly'); s.add(G + 'gmail.send'); }
    if (Object.keys(SOCIAL).some(k => on[k])) s.add(G + 'gmail.readonly');
    if (on.calendar) s.add(G + 'calendar.events');
    if (on.youtube || on.cameras) s.add(G + 'youtube.readonly');
    return Array.from(s);
  }

  /* ---------- واتساب: رابط رسمي بيجهّز الرسالة، والمستخدم هو اللي يدوس إرسال ---------- */
  // رقم دولي من غير + ولا أصفار في الأول. الموبايل المصري (01...) بيتزود له 2
  function waNumber(phone) {
    let n = String(phone || '').replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[^\d+]/g, '');
    if (!n) return '';
    if (n.startsWith('+')) n = n.slice(1);
    else if (n.startsWith('00')) n = n.slice(2);
    else if (/^01[0125]\d{8}$/.test(n)) n = '2' + n;
    if (!/^[1-9]\d{7,14}$/.test(n)) throw new Error('رقم الواتساب مش مظبوط. اكتبه بكود الدولة.');
    return n;
  }
  function waLink(message, phone) {
    return 'https://wa.me/' + waNumber(phone) + '?text=' + encodeURIComponent(String(message || ''));
  }

  /* ---------- التاريخ بالعربي (بدل 2026-12-27T17:00:00) ---------- */
  function when(value) {
    const v = String(value || '');
    const dayOnly = /^\d{4}-\d{2}-\d{2}$/.test(v);
    const d = new Date(dayOnly ? v + 'T00:00:00' : v);
    if (!(dayOnly || /^\d{4}-\d{2}-\d{2}T\d/.test(v)) || isNaN(d)) return v;
    const opts = { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' };
    if (!dayOnly) Object.assign(opts, { hour: 'numeric', minute: '2-digit' });
    return d.toLocaleString('ar-EG-u-nu-latn', opts);
  }

  /* ---------- المدن (للطقس والكرة الأرضية) ---------- */
  const CITIES = [
    ['القاهرة', 'Cairo', 30.04, 31.24], ['الإسكندرية', 'Alexandria', 31.20, 29.92], ['مكة', 'Makkah', 21.42, 39.83],
    ['دبي', 'Dubai', 25.20, 55.27], ['إسطنبول', 'Istanbul', 41.01, 28.98], ['روما', 'Rome', 41.90, 12.50],
    ['باريس', 'Paris', 48.85, 2.35], ['لندن', 'London', 51.51, -0.13], ['هلسنكي', 'Helsinki', 60.17, 24.94],
    ['طوكيو', 'Tokyo', 35.68, 139.69], ['نيويورك', 'New York', 40.71, -74.01], ['سيدني', 'Sydney', -33.87, 151.21]
  ].map(c => ({ ar: c[0], en: c[1], lat: c[2], lon: c[3] }));

  // أكواد الطقس العالمية (WMO)
  function weatherText(code) {
    if (code === 0) return 'صافي';
    if (code <= 2) return 'غيوم خفيفة';
    if (code === 3) return 'غايم';
    if (code === 45 || code === 48) return 'شبورة';
    if (code >= 51 && code <= 57) return 'رذاذ';
    if (code >= 61 && code <= 67) return 'مطر';
    if (code >= 71 && code <= 77) return 'تلج';
    if (code >= 80 && code <= 82) return 'زخات مطر';
    if (code === 85 || code === 86) return 'زخات تلج';
    if (code >= 95) return 'عاصفة رعدية';
    return 'غير معروف';
  }

  /* ---------- ترميز ---------- */
  function b64(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    bytes.forEach(b => { bin += String.fromCharCode(b); });
    return btoa(bin);
  }
  const b64url = str => b64(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  function unb64url(data) {
    const bin = atob(String(data).replace(/-/g, '+').replace(/_/g, '/'));
    return new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0)));
  }

  function buildEmail(to, subject, body) {
    const addr = String(to || '').trim();
    if (!/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(addr)) throw new Error('عنوان الإيميل غير صحيح: ' + addr);
    const chars = Array.from(String(subject || '').replace(/[\r\n]+/g, ' '));
    const words = [];
    for (let i = 0; i < chars.length; i += 10) words.push('=?UTF-8?B?' + b64(chars.slice(i, i + 10).join('')) + '?=');
    const encodedBody = (b64(String(body || '')).match(/.{1,76}/g) || []).join('\r\n');
    return [
      'To: ' + addr,
      'Subject: ' + words.join('\r\n '),
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: base64',
      '', encodedBody
    ].join('\r\n');
  }

  function bodyText(payload) {
    const found = { plain: '', html: '' };
    (function walk(part) {
      if (!part) return;
      if (part.body && part.body.data && !part.filename) {
        if (part.mimeType === 'text/plain') found.plain += unb64url(part.body.data);
        else if (part.mimeType === 'text/html') found.html += unb64url(part.body.data);
      }
      (part.parts || []).forEach(walk);
    })(payload);
    const text = found.plain || found.html
      .replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
    return text.replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
  }

  const plain = text => String(text)
    .replace(/&#(\d+);/g, (m, n) => String.fromCodePoint(Number(n)))
    .replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

  const header = (msg, name) => {
    const h = ((msg.payload && msg.payload.headers) || []).find(x => x.name.toLowerCase() === name.toLowerCase());
    return h ? h.value : '';
  };

  /* env: { getToken(), onExpired(), fetchFn, store:{get,set}, getKeyProvider(id), openUrl(url) } */
  function create(env) {
    const fetchFn = env.fetchFn || ((u, o) => fetch(u, o));
    const eventTitles = new Map();

    async function google(url, method, body) {
      const token = env.getToken();
      if (!token) throw new Error('جوجل مش مربوط. اطلب من المستخدم يدوس زرار "ربط جوجل".');
      const options = { method: method || 'GET', headers: { Authorization: 'Bearer ' + token } };
      if (body) { options.headers['Content-Type'] = 'application/json'; options.body = JSON.stringify(body); }
      const res = await fetchFn(url, options);
      if (res.status === 401) { env.onExpired(); throw new Error('جلسة جوجل انتهت. اطلب من المستخدم يدوس "ربط جوجل" تاني.'); }
      if (res.status === 204) return {};
      let data = {};
      try { data = await res.json(); } catch (e) { /* فاضي */ }
      if (!res.ok) throw new Error('جوجل ' + res.status + ': ' + ((data.error && data.error.message) || 'خطأ').slice(0, 200));
      return data;
    }

    const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages';
    const CAL = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
    const YT = 'https://www.googleapis.com/youtube/v3/';

    async function searchEmail(query, max) {
      const n = Math.min(Math.max(parseInt(max, 10) || 6, 1), 10);
      const list = await google(GMAIL + '?' + new URLSearchParams({ q: query || 'in:inbox', maxResults: n }));
      return Promise.all((list.messages || []).map(async m => {
        const d = await google(GMAIL + '/' + encodeURIComponent(m.id) +
          '?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date');
        return { id: m.id, from: header(d, 'From'), subject: header(d, 'Subject'), date: header(d, 'Date'),
          unread: (d.labelIds || []).includes('UNREAD'), snippet: (d.snippet || '').slice(0, 140) };
      }));
    }

    async function readEmail(id) {
      const d = await google(GMAIL + '/' + encodeURIComponent(id) + '?format=full');
      return { from: header(d, 'From'), subject: header(d, 'Subject'), date: header(d, 'Date'), body: bodyText(d.payload).slice(0, 3000) };
    }

    async function sendEmail(a) {
      await google(GMAIL + '/send', 'POST', { raw: b64url(buildEmail(a.to, a.subject, a.body)) });
      return { sent: true, to: a.to };
    }

    const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
    function toDate(v, label, clock) {
      const dayOnly = /^\d{4}-\d{2}-\d{2}$/.test(v || '');
      if (dayOnly && !clock) throw new Error('محتاج الساعة كمان: ' + label);
      const d = new Date(dayOnly ? v + 'T' + clock : v);
      if (!v || isNaN(d)) throw new Error('تاريخ غير صحيح: ' + label);
      return d;
    }

    async function listEvents(a) {
      const from = a.from ? toDate(a.from, 'from', '00:00:00') : new Date();
      const to = a.to ? toDate(a.to, 'to', '23:59:59') : new Date(from.getTime() + 7 * 864e5);
      const data = await google(CAL + '?' + new URLSearchParams({
        singleEvents: 'true', orderBy: 'startTime', maxResults: '20',
        timeMin: from.toISOString(), timeMax: to.toISOString()
      }));
      return (data.items || []).map(e => {
        eventTitles.set(e.id, (e.summary || 'بدون عنوان') + ' (' + when(e.start && (e.start.dateTime || e.start.date)) + ')');
        return { id: e.id, title: e.summary || 'بدون عنوان', start: e.start && (e.start.dateTime || e.start.date),
          end: e.end && (e.end.dateTime || e.end.date), location: e.location };
      });
    }

    const stamp = d => ({ dateTime: d.toISOString(), timeZone: zone() });

    async function createEvent(a) {
      const start = toDate(a.start, 'start');
      const end = a.end ? toDate(a.end, 'end') : new Date(start.getTime() + 36e5);
      if (end <= start) throw new Error('نهاية الموعد لازم تكون بعد بدايته');
      const e = await google(CAL, 'POST', { summary: a.title, description: a.description || '', start: stamp(start), end: stamp(end) });
      return { created: true, id: e.id, title: a.title };
    }

    async function updateEvent(a) {
      const url = CAL + '/' + encodeURIComponent(a.id);
      const patch = {};
      if (a.title) patch.summary = a.title;
      if (a.start) {
        const start = toDate(a.start, 'start');
        let length = 36e5;
        if (!a.end) {
          const old = await google(url);
          if (old.start && old.start.dateTime && old.end && old.end.dateTime) length = new Date(old.end.dateTime) - new Date(old.start.dateTime);
        }
        patch.start = stamp(start);
        patch.end = stamp(a.end ? toDate(a.end, 'end') : new Date(start.getTime() + length));
      } else if (a.end) {
        patch.end = stamp(toDate(a.end, 'end'));
      }
      await google(url, 'PATCH', patch);
      return { updated: true };
    }

    async function deleteEvent(a) {
      await google(CAL + '/' + encodeURIComponent(a.id), 'DELETE');
      return { deleted: true };
    }

    async function socialUpdates(a, on) {
      const days = Math.min(Math.max(parseInt(a.days, 10) || 3, 1), 30);
      const wanted = Object.keys(SOCIAL).filter(k => on[k] && (!a.platform || a.platform === 'all' || a.platform === k));
      if (!wanted.length) return { error: 'المنصة دي مقفولة من الأزرار' };
      const out = {};
      for (const k of wanted) {
        const items = await searchEmail(SOCIAL[k].query + ' newer_than:' + days + 'd', wanted.length > 1 ? 4 : 8);
        out[SOCIAL[k].name] = items.length
          ? items.map(i => ({ subject: i.subject, date: i.date, unread: i.unread, snippet: i.snippet.slice(0, 80) }))
          : 'مفيش إشعارات على الإيميل في المدة دي';
      }
      return out;
    }

    async function youtubeUpdates() {
      const ch = await google(YT + 'channels?part=snippet,statistics,contentDetails&mine=true');
      const c = ch.items && ch.items[0];
      if (!c) return { error: 'الحساب ده ملوش قناة يوتيوب' };
      const s = c.statistics || {};
      const now = { subscribers: Number(s.subscriberCount || 0), views: Number(s.viewCount || 0), videos: Number(s.videoCount || 0), at: new Date().toISOString() };
      const before = env.store.get('yt_snapshot');
      env.store.set('yt_snapshot', now);
      let latest = [];
      const uploads = c.contentDetails && c.contentDetails.relatedPlaylists && c.contentDetails.relatedPlaylists.uploads;
      if (uploads && now.videos) {
        const pl = await google(YT + 'playlistItems?part=contentDetails&maxResults=5&playlistId=' + encodeURIComponent(uploads));
        const ids = (pl.items || []).map(i => i.contentDetails.videoId).join(',');
        if (ids) {
          const v = await google(YT + 'videos?part=snippet,statistics&id=' + encodeURIComponent(ids));
          latest = (v.items || []).map(x => ({ title: x.snippet.title, views: x.statistics.viewCount, likes: x.statistics.likeCount, comments: x.statistics.commentCount }));
        }
      }
      return {
        channel: c.snippet.title, now,
        changeSinceLastCheck: before ? { since: before.at, subscribers: now.subscribers - before.subscribers, views: now.views - before.views, videos: now.videos - before.videos } : 'دي أول مرة، مفيش مقارنة',
        latestVideos: latest
      };
    }

    async function searchWeb(a) {
      const groq = env.getKeyProvider('groq');
      if (groq) {
        try {
          const res = await fetchFn(groq.baseUrl.replace(/\/+$/, '') + '/chat/completions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + groq.key },
            body: JSON.stringify({ model: 'openai/gpt-oss-20b', messages: [{ role: 'user', content: a.query }],
              tools: [{ type: 'browser_search' }], tool_choice: 'required' })
          });
          if (res.ok) {
            const d = await res.json();
            const text = d.choices && d.choices[0] && d.choices[0].message && d.choices[0].message.content;
            if (text) return { source: 'بحث الويب (Groq)', answer: text.slice(0, 2500) };
          }
        } catch (e) { /* نكمل على ويكيبيديا */ }
      }
      const lang = /[\u0600-\u06FF]/.test(a.query) ? 'ar' : 'en';
      const res = await fetchFn('https://' + lang + '.wikipedia.org/w/api.php?' + new URLSearchParams({
        action: 'query', generator: 'search', gsrsearch: a.query, gsrlimit: '3', prop: 'extracts',
        exintro: '1', explaintext: '1', exlimit: '3', format: 'json', origin: '*'
      }));
      if (!res.ok) throw new Error('البحث مش متاح دلوقتي');
      const d = await res.json();
      const pages = Object.values((d.query && d.query.pages) || {}).sort((x, y) => x.index - y.index);
      return { source: 'ويكيبيديا فقط (مش أخبار لحظية)', results: pages.map(p => ({ title: p.title, text: (p.extract || '').slice(0, 900) })) };
    }

    async function weather(city) {
      const name = String(city || (env.city && env.city()) || 'القاهرة').trim();
      let place = CITIES.find(c => c.ar === name || c.en.toLowerCase() === name.toLowerCase());
      if (!place) {
        const found = await fetchFn('https://geocoding-api.open-meteo.com/v1/search?' + new URLSearchParams({ name, count: '1', language: 'ar' }));
        const hit = found.ok && ((await found.json()).results || [])[0];
        if (!hit) throw new Error('مش لاقي المدينة دي: ' + name);
        place = { ar: hit.name, lat: hit.latitude, lon: hit.longitude };
      }
      const res = await fetchFn('https://api.open-meteo.com/v1/forecast?' + new URLSearchParams({
        latitude: place.lat, longitude: place.lon, timezone: 'auto', forecast_days: '1',
        current: 'temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m',
        daily: 'temperature_2m_max,temperature_2m_min'
      }));
      if (!res.ok) throw new Error('خدمة الطقس مش متاحة دلوقتي');
      const d = await res.json();
      const c = d.current || {};
      const day = d.daily || {};
      return {
        city: place.ar, condition: weatherText(c.weather_code), temperature: Math.round(c.temperature_2m),
        feelsLike: Math.round(c.apparent_temperature), humidity: c.relative_humidity_2m, windKmh: Math.round(c.wind_speed_10m),
        max: Math.round((day.temperature_2m_max || [])[0]), min: Math.round((day.temperature_2m_min || [])[0]),
        source: 'Open-Meteo.com'
      };
    }

    // بث مباشر من يوتيوب (مش مضمون إنه كاميرا ثابتة)
    async function searchLive(place, max) {
      const token = env.getToken();
      if (!token) throw new Error('جوجل مش مربوط. دوس «ربط جوجل».');
      const res = await fetchFn(YT + 'search?' + new URLSearchParams({
        part: 'snippet', type: 'video', eventType: 'live', videoEmbeddable: 'true',
        maxResults: String(max || 3), q: String(place).slice(0, 80) + ' live camera'
      }), { headers: { Authorization: 'Bearer ' + token } });
      if (res.status === 401) { env.onExpired(); throw new Error('جلسة جوجل انتهت. دوس «ربط جوجل» تاني.'); }
      let data = {};
      try { data = await res.json(); } catch (e) { /* فاضي */ }
      if (!res.ok) {
        const detail = String((data.error && data.error.message) || '');
        console.warn(res.status, detail.slice(0, 300));
        if (/has not been used|is disabled/i.test(detail)) throw new Error('لازم تفعّل خدمة يوتيوب من موقع جوجل (الطريقة في الدليل).');
        if (/quota/i.test(detail)) throw new Error('خلصت حصة البحث المجانية النهارده. جرّب بكرة.');
        if (/scope|permission/i.test(detail)) throw new Error('محتاج صلاحية يوتيوب. دوس «ربط جوجل» تاني.');
        throw new Error('يوتيوب رفض الطلب (' + res.status + ')');
      }
      return (data.items || [])
        .filter(i => i.id && /^[\w-]{11}$/.test(i.id.videoId || ''))
        .map(i => ({ id: i.id.videoId, title: plain((i.snippet && i.snippet.title) || '') }));
    }

    const obj = (properties, required) => ({ type: 'object', properties, required: required || [] });
    const str = description => ({ type: 'string', description });

    function sendWhatsApp(a) {
      if (!String(a.message || '').trim()) throw new Error('الرسالة فاضية');
      const opened = env.openUrl(waLink(a.message, a.phone));
      return { opened, sent: false, note: 'The message is only typed into WhatsApp. The user still has to press send there.' };
    }

    /* الأدوات المتاحة = الأزرار المفتوحة بس */
    function tools(on) {
      const list = [];
      if (on.gmail) list.push(
        { name: 'search_email', description: 'Search the user Gmail. query uses Gmail syntax, e.g. "is:unread newer_than:2d" or "from:ahmed".',
          parameters: obj({ query: str('Gmail search query'), max: { type: 'integer', description: '1-10' } }, ['query']),
          run: a => searchEmail(a.query, a.max) },
        { name: 'read_email', description: 'Read one email body by id from search_email.',
          parameters: obj({ id: str('message id') }, ['id']), run: a => readEmail(a.id) },
        { name: 'send_email', description: 'Send an email. The app asks the user to confirm before sending. Never guess an address.', write: true,
          parameters: obj({ to: str('recipient email address'), subject: str('subject'), body: str('body') }, ['to', 'subject', 'body']),
          describe: a => 'إرسال إيميل\nإلى: ' + a.to + '\nالعنوان: ' + a.subject + '\n\n' + a.body,
          run: sendEmail });
      if (on.calendar) list.push(
        { name: 'list_events', description: 'List calendar events between two ISO 8601 datetimes (default: next 7 days).',
          parameters: obj({ from: str('ISO start'), to: str('ISO end') }), run: listEvents },
        { name: 'create_event', description: 'Create a calendar event. start/end are ISO 8601 local time. The app asks the user to confirm.', write: true,
          parameters: obj({ title: str('title'), start: str('ISO start'), end: str('ISO end'), description: str('notes') }, ['title', 'start']),
          describe: a => 'إضافة موعد\n' + a.title + '\nمن: ' + when(a.start) + (a.end ? '\nإلى: ' + when(a.end) : '\nالمدة: ساعة') + (a.description ? '\n' + a.description : ''),
          run: createEvent },
        { name: 'update_event', description: 'Change an event (id from list_events). The app asks the user to confirm.', write: true,
          parameters: obj({ id: str('event id'), title: str('new title'), start: str('new ISO start'), end: str('new ISO end') }, ['id']),
          describe: a => 'تعديل موعد: ' + (eventTitles.get(a.id) || a.id) + (a.title ? '\nالعنوان الجديد: ' + a.title : '') + (a.start ? '\nالبداية: ' + when(a.start) : '') + (a.end ? '\nالنهاية: ' + when(a.end) : ''),
          run: updateEvent },
        { name: 'delete_event', description: 'Delete an event (id from list_events). The app asks the user to confirm.', write: true,
          parameters: obj({ id: str('event id') }, ['id']),
          describe: a => 'مسح موعد:\n' + (eventTitles.get(a.id) || a.id),
          run: deleteEvent });
      if (on.whatsapp) list.push(
        { name: 'send_whatsapp', description: 'Prepare a WhatsApp message: opens WhatsApp with the text typed in, and the user presses send there, so never say it was sent. Give phone only if the user said a number (never guess one); without it WhatsApp lets the user pick the contact. You cannot read WhatsApp messages; the user can paste text here instead.', write: true,
          parameters: obj({ message: str('message text'), phone: str('optional phone number') }, ['message']),
          describe: a => 'رسالة واتساب\nإلى: ' + (a.phone || 'هتختار الشخص جوه الواتساب') + '\n\n' + a.message,
          run: sendWhatsApp });
      const social = Object.keys(SOCIAL).filter(k => on[k]);
      if (social.length) list.push(
        { name: 'social_updates', description: 'Latest notifications from social accounts, read from their notification emails. Enabled platforms: ' + social.join(', ') + '.',
          parameters: obj({ platform: str(social.join(' | ') + ' | all'), days: { type: 'integer', description: 'how many days back' } }),
          run: a => socialUpdates(a, on) });
      if (on.youtube) list.push(
        { name: 'youtube_updates', description: 'Stats of the user own YouTube channel, change since last check, latest videos.', parameters: obj({}), run: youtubeUpdates });
      if (on.web) list.push(
        { name: 'get_weather', description: 'Current weather and today high/low for a city. Omit city for the user\'s own city.',
          parameters: obj({ city: str('city name') }), run: a => weather(a.city) },
        { name: 'search_web', description: 'Look up facts or recent information. Do not put private data from emails or calendar in the query.',
          parameters: obj({ query: str('search query') }, ['query']), run: searchWeb });
      return list;
    }

    return { tools, weather, searchLive };
  }

  const Services = { SERVICES, SOCIAL, CITIES, weatherText, scopesFor, create, waLink, buildEmail, bodyText, b64url, unb64url };
  if (typeof module !== 'undefined' && module.exports) module.exports = Services;
  else root.Services = Services;
})(typeof self !== 'undefined' ? self : this);
