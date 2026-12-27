/* منطق جارفيز: كلمة التنبيه، ربط نماذج الذكاء الاصطناعي، وتنفيذ الأدوات. مفيهوش أي اعتماد على الواجهة. */
(function (root) {
  'use strict';

  const MAX_TOOL_STEPS = 6;
  const MAX_RESULT_CHARS = 4000;
  // نموذج Groq الأساسي مبيشوفش صور، فلو فيه صورة بنستخدم ده
  const GROQ_VISION = 'qwen/qwen3.8-27b';
  const dataUrl = img => 'data:' + img.mime + ';base64,' + img.data;

  /* ---------- كلمة التنبيه ---------- */
  const NAMES = 'جارفيز|جارفس|جارفيس|جارفز|جرفيز|جرفس|جارڤيز|چارفيز|jarvis|jarviz|jarves|jervis';
  const WAKE_RE = new RegExp(
    '(^|[\\s،,.!?؟:])(?:يا\\s*|(?:hey|hi|ok|okay|هاي|هي)\\s+)?(?:' + NAMES + ')(?=$|[\\s،,.!?؟:])', 'i');

  function detectWake(transcript) {
    const text = String(transcript || '').replace(/[\u064B-\u0652\u0640]/g, '').trim();
    const m = WAKE_RE.exec(text);
    if (!m) return { woke: false, command: '' };
    const trim = s => s.replace(/^[\s،,.!?؟:]+|[\s،,:]+$/g, '');
    const before = trim(text.slice(0, m.index));
    const after = trim(text.slice(m.index + m[0].length));
    return { woke: true, command: after || before };
  }

  /* ---------- مزودين الذكاء الاصطناعي ---------- */
  const PRESETS = [
    { id: 'groq', name: 'جروك (مجاني)', type: 'openai', baseUrl: 'https://api.groq.com/openai/v1',
      model: 'openai/gpt-oss-120b', keyUrl: 'https://console.groq.com/keys' },
    { id: 'gemini', name: 'جيميني من جوجل (مجاني)', type: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      model: 'gemini-3.5-flash-lite', keyUrl: 'https://aistudio.google.com/apikey' },
    { id: 'openrouter', name: 'أوبن راوتر (مجاني)', type: 'openai', baseUrl: 'https://openrouter.ai/api/v1',
      model: 'openrouter/free', keyUrl: 'https://openrouter.ai/keys' },
    { id: 'anthropic', name: 'كلود (مدفوع)', type: 'anthropic', baseUrl: 'https://api.anthropic.com/v1',
      model: 'claude-haiku-5-5', keyUrl: 'https://console.anthropic.com/' },
    { id: 'openai', name: 'أوبن إيه آي (مدفوع)', type: 'openai', baseUrl: 'https://api.openai.com/v1',
      model: '', keyUrl: 'https://platform.openai.com/api-keys' },
    { id: 'custom', name: 'خدمة تانية (متوافقة مع أوبن إيه آي)', type: 'openai', baseUrl: '', model: '', keyUrl: '' }
  ];

  const usable = p => p.enabled && p.key && p.model && p.baseUrl;

  function authHeaders(p) {
    if (p.type === 'gemini') return { 'x-goog-api-key': p.key };
    if (p.type === 'anthropic') return {
      'x-api-key': p.key, 'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true'
    };
    return { Authorization: 'Bearer ' + p.key };
  }

  async function http(fetchFn, url, options) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 45000);
    let res;
    try {
      res = await fetchFn(url, Object.assign({ signal: ctl.signal }, options));
    } catch (e) {
      throw new Error(e && e.name === 'AbortError' ? 'الخدمة اتأخرت في الرد' : 'تعذر الاتصال (إنترنت أو منع من المتصفح)');
    } finally {
      clearTimeout(timer);
    }
    let data = null;
    try { data = await res.json(); } catch (e) { /* رد مش JSON */ }
    if (!res.ok) {
      const detail = data && data.error && (data.error.message || data.error);
      // رسالة الخدمة نفسها إنجليزي: بتتسجل في الـ console للتشخيص، والمعروض عربي
      if (detail) console.warn(res.status, String(detail).slice(0, 300));
      const hint = res.status === 429 ? 'خلصت الحصة أو الطلبات كتير، استنى شوية'
        : res.status === 401 || res.status === 403 || /api.?key/i.test(String(detail)) ? 'المفتاح غلط أو ملوش صلاحية'
        : res.status === 404 ? 'النموذج أو العنوان مش موجود'
        : res.status === 413 ? 'الطلب كبير على الخدمة'
        : res.status >= 500 ? 'الخدمة واقعة دلوقتي، جرّب بعد شوية' : 'خطأ من الخدمة';
      const err = new Error(hint + ' (' + res.status + ')');
      err.status = res.status;
      throw err;
    }
    if (!data) throw new Error('رد غير مفهوم من الخدمة');
    return data;
  }

  const post = (fetchFn, url, p, body) => http(fetchFn, url, {
    method: 'POST',
    headers: Object.assign({ 'Content-Type': 'application/json' }, authHeaders(p)),
    body: JSON.stringify(body)
  });

  const base = p => p.baseUrl.replace(/\/+$/, '');
  const schemaOf = t => t.parameters || { type: 'object', properties: {} };

  /* كل محوّل بيرجع: { send() -> {text, calls[]} , addResults(calls, results) } */
  function geminiAdapter(p, system, history, tools, fetchFn) {
    const contents = history.map(m => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: (m.image ? [{ inlineData: { mimeType: m.image.mime, data: m.image.data } }] : []).concat({ text: m.content })
    }));
    const decls = tools.map(t => {
      const d = { name: t.name, description: t.description };
      if (t.parameters && Object.keys(t.parameters.properties || {}).length) d.parameters = t.parameters;
      return d;
    });
    return {
      async send() {
        const body = { systemInstruction: { parts: [{ text: system }] }, contents };
        if (decls.length) body.tools = [{ functionDeclarations: decls }];
        const model = p.model.replace(/^models\//, '');
        const data = await post(fetchFn, base(p) + '/models/' + encodeURIComponent(model) + ':generateContent', p, body);
        const content = data.candidates && data.candidates[0] && data.candidates[0].content;
        const parts = (content && content.parts) || [];
        const calls = parts.filter(x => x.functionCall).map(x => ({
          id: x.functionCall.id, name: x.functionCall.name, args: x.functionCall.args || {}
        }));
        const text = parts.filter(x => x.text && !x.thought).map(x => x.text).join('').trim();
        if (!calls.length && !text) throw new Error('النموذج مرجعش رد');
        contents.push(content); // لازم يرجع زي ما هو (فيه thoughtSignature)
        return { text, calls };
      },
      addResults(calls, results) {
        contents.push({
          role: 'user',
          parts: calls.map((c, i) => {
            const fr = { name: c.name, response: { result: results[i] } };
            if (c.id) fr.id = c.id;
            return { functionResponse: fr };
          })
        });
      }
    };
  }

  function openaiAdapter(p, system, history, tools, fetchFn) {
    const messages = [{ role: 'system', content: system }].concat(history.map(m => ({
      role: m.role,
      content: m.image ? [{ type: 'text', text: m.content }, { type: 'image_url', image_url: { url: dataUrl(m.image) } }] : m.content
    })));
    const model = p.id === 'groq' && history.some(m => m.image) ? GROQ_VISION : p.model;
    const defs = tools.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: schemaOf(t) } }));
    return {
      async send() {
        const body = { model, messages };
        if (p.id === 'groq' && model.startsWith('qwen/')) body.reasoning_format = 'hidden'; // من غيره التفكير ممكن يظهر في الرد
        if (defs.length) body.tools = defs;
        const data = await post(fetchFn, base(p) + '/chat/completions', p, body);
        const m = data.choices && data.choices[0] && data.choices[0].message;
        if (!m) throw new Error('النموذج مرجعش رد');
        const raw = m.tool_calls || [];
        const calls = raw.map(c => {
          let args = {};
          let bad = false;
          try { args = JSON.parse(c.function.arguments || '{}'); } catch (e) { bad = true; }
          return { id: c.id, name: c.function.name, args: args || {}, bad };
        });
        const text = (typeof m.content === 'string' ? m.content : '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
        if (!calls.length && !text) throw new Error('النموذج مرجعش رد');
        const echo = { role: 'assistant', content: m.content || '' };
        if (raw.length) echo.tool_calls = raw;
        messages.push(echo);
        return { text, calls };
      },
      addResults(calls, results) {
        calls.forEach((c, i) => messages.push({ role: 'tool', tool_call_id: c.id, content: results[i] }));
      }
    };
  }

  function anthropicAdapter(p, system, history, tools, fetchFn) {
    const messages = history.map(m => ({
      role: m.role,
      content: m.image ? [{ type: 'image', source: { type: 'base64', media_type: m.image.mime, data: m.image.data } }, { type: 'text', text: m.content }] : m.content
    }));
    const defs = tools.map(t => ({ name: t.name, description: t.description, input_schema: schemaOf(t) }));
    return {
      async send() {
        const body = { model: p.model, max_tokens: 2048, system, messages };
        if (defs.length) body.tools = defs;
        const data = await post(fetchFn, base(p) + '/messages', p, body);
        const content = data.content || [];
        const calls = content.filter(b => b.type === 'tool_use').map(b => ({ id: b.id, name: b.name, args: b.input || {} }));
        const text = content.filter(b => b.type === 'text').map(b => b.text).join('').trim();
        if (!calls.length && !text) throw new Error('النموذج مرجعش رد');
        messages.push({ role: 'assistant', content });
        return { text, calls };
      },
      addResults(calls, results) {
        messages.push({ role: 'user', content: calls.map((c, i) => ({ type: 'tool_result', tool_use_id: c.id, content: results[i] })) });
      }
    };
  }

  const ADAPTERS = { gemini: geminiAdapter, openai: openaiAdapter, anthropic: anthropicAdapter };

  function clip(value) {
    const s = typeof value === 'string' ? value : JSON.stringify(value === undefined ? null : value);
    return s.length > MAX_RESULT_CHARS ? s.slice(0, MAX_RESULT_CHARS) + ' …(مقصوص)' : s;
  }

  /* تنفيذ أداة واحدة. أي أداة بتغيّر حاجة (write) لازم المستخدم يأكدها بنفسه. */
  async function runTool(tools, call, confirm, state) {
    const tool = tools.find(t => t.name === call.name);
    if (!tool) return clip({ error: 'أداة غير معروفة' });
    if (call.bad) return clip({ error: 'بيانات الأداة غير صحيحة، أعد المحاولة' });
    try {
      if (tool.write) {
        const key = tool.name + JSON.stringify(call.args);
        if (state.done.has(key)) return clip({ error: 'اتنفذت قبل كده في نفس الطلب' });
        if (!(await confirm(tool, call.args))) return clip({ error: 'المستخدم رفض التنفيذ. لا تحاول مرة أخرى.' });
        state.done.add(key);
        state.wrote.push(tool.name);
      }
      return clip(await tool.run(call.args));
    } catch (e) {
      return clip({ error: String((e && e.message) || e) });
    }
  }

  /* يجرّب المزودين بالترتيب. لو حصل تنفيذ فعلي (إرسال/موعد) مبيعيدش مع مزود تاني عشان ميتكررش. */
  async function runAgent(opts) {
    const { providers, system, history, tools = [], confirm = async () => false } = opts;
    const fetchFn = opts.fetchFn || ((u, o) => fetch(u, o));
    const list = providers.filter(usable);
    if (!list.length) throw new Error('مفيش ذكاء اصطناعي متفعّل. افتح الإعدادات وحط مفتاح جروك أو جيميني.');
    const errors = [];
    const state = { done: new Set(), wrote: [] };
    for (const p of list) {
      try {
        const adapter = ADAPTERS[p.type](p, system, history, tools, fetchFn);
        for (let step = 0; step < MAX_TOOL_STEPS; step++) {
          const { text, calls } = await adapter.send();
          if (!calls.length) return { text, provider: p.name, errors };
          const results = [];
          for (const c of calls) {
            if (opts.onTool) opts.onTool(c.name);
            results.push(await runTool(tools, c, confirm, state));
          }
          adapter.addResults(calls, results);
        }
        throw new Error('الطلب احتاج خطوات كتير');
      } catch (e) {
        errors.push(p.name + ': ' + e.message);
        if (state.wrote.length) {
          return { text: 'العملية اللي أكدتها اتبعتت للتنفيذ، بس معرفتش أكمل الرد. راجع بنفسك قبل ما تكررها. (' + e.message + ')', provider: p.name, errors };
        }
      }
    }
    throw new Error(errors.join('\n'));
  }

  async function listModels(p, fetchFn) {
    const f = fetchFn || ((u, o) => fetch(u, o));
    const url = base(p) + '/models' + (p.type === 'gemini' ? '?pageSize=200' : p.type === 'anthropic' ? '?limit=100' : '');
    const data = await http(f, url, { headers: authHeaders(p) });
    if (p.type === 'gemini') {
      return (data.models || [])
        .filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
        .map(m => m.name.replace(/^models\//, ''));
    }
    return (data.data || []).map(m => m.id);
  }

  function pickModel(providerId, ids, current) {
    const prefs = {
      groq: ['openai/gpt-oss-120b', 'qwen/qwen3.8-27b', 'openai/gpt-oss-20b'],
      gemini: ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3.8-flash'],
      openrouter: ['openrouter/free'],
      anthropic: ['claude-haiku-5-5', 'claude-sonnet-5-6']
    }[providerId] || [];
    if (current && (ids.includes(current) || current === 'openrouter/free')) return current;
    return prefs.find(m => ids.includes(m)) || current || '';
  }

  const Core = { detectWake, PRESETS, runAgent, listModels, pickModel, usable };
  if (typeof module !== 'undefined' && module.exports) module.exports = Core;
  else root.Core = Core;
})(typeof self !== 'undefined' ? self : this);
