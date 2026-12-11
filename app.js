'use strict';

/* ============ 工具函数 ============ */
const $ = (sel) => document.querySelector(sel);
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } },
};

let toastTimer;
function toast(msg, ms = 2200) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}

const SAMPLE = `The best way to learn a language is to use it every day. Read a short article in the morning, listen to it carefully, and repeat each sentence out loud. Don't worry about making mistakes. Mr. Brown, my old teacher, always said: "Practice makes progress, not perfection."`;

/* ============ 分句 ============ */
const ABBR = /(?:\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|Mt|vs|etc|e\.g|i\.e|No|Fig|Inc|Ltd|Co|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)|\b[A-Z])\.\s*$/;

function splitSentences(text) {
  const out = [];
  const paragraphs = text.split(/\n\s*\n|\n/).map((p) => p.trim()).filter(Boolean);
  for (const p of paragraphs) {
    let parts;
    if (window.Intl && Intl.Segmenter) {
      const seg = new Intl.Segmenter('en', { granularity: 'sentence' });
      parts = Array.from(seg.segment(p), (s) => s.segment);
    } else {
      parts = p.match(/[^.!?]+(?:[.!?]+["'”’)\]]*|$)\s*/g) || [p];
    }
    // 合并被缩写（Mr. / Dr. / e.g. 等）错误切开的句子
    const merged = [];
    for (const part of parts) {
      if (merged.length && ABBR.test(merged[merged.length - 1])) {
        merged[merged.length - 1] += part;
      } else {
        merged.push(part);
      }
    }
    merged.map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean).forEach((s) => out.push(s));
  }
  return out;
}

/* ============ 翻译 ============ */
const GTX = 'https://translate.googleapis.com/translate_a/single';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 调用免费翻译接口；偶尔会被限流（302/429），自动重试 */
async function gtxTranslate(text, extra = '', tries = 3) {
  for (let k = 1; ; k++) {
    try {
      const res = await fetch(`${GTX}?client=gtx&sl=en&tl=zh-CN&dt=t${extra}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
        body: 'q=' + encodeURIComponent(text),
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return await res.json();
    } catch (e) {
      if (k >= tries) throw e;
      await sleep(400 * k);
    }
  }
}

async function myMemoryTranslate(text) {
  const url = `https://api.mymemory.translated.net/get?langpair=en|zh-CN&q=${encodeURIComponent(text.slice(0, 500))}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const data = await res.json();
  if (data.responseStatus !== 200) throw new Error(data.responseDetails || 'MyMemory error');
  return data.responseData.translatedText;
}

async function translateText(text) {
  try {
    const data = await gtxTranslate(text);
    return data[0].map((seg) => seg[0] || '').join('');
  } catch (e) {
    console.warn('gtx 翻译失败，尝试备用接口', e);
    return myMemoryTranslate(text);
  }
}

/** 批量翻译句子：用换行拼接一次请求，按换行拆回；数量对不上时逐句翻译 */
async function translateSentences(list, onEach) {
  const batches = [];
  let cur = [], len = 0;
  list.forEach((s, i) => {
    if (cur.length && len + s.length > 2500) { batches.push(cur); cur = []; len = 0; }
    cur.push(i); len += s.length + 1;
  });
  if (cur.length) batches.push(cur);

  for (const idxs of batches) {
    let ok = false;
    try {
      const joined = idxs.map((i) => list[i]).join('\n');
      const data = await gtxTranslate(joined);
      const lines = data[0].map((seg) => seg[0] || '').join('').split('\n');
      if (lines.length === idxs.length) {
        idxs.forEach((i, k) => onEach(i, lines[k].trim()));
        ok = true;
      }
    } catch (e) {
      console.warn('批量翻译失败', e);
    }
    if (!ok) {
      // 逐句翻译，并发 3
      let p = 0;
      const worker = async () => {
        while (p < idxs.length) {
          const i = idxs[p++];
          try { onEach(i, await translateText(list[i])); }
          catch { onEach(i, null); }
        }
      };
      await Promise.all([worker(), worker(), worker()]);
    }
  }
}

const POS_ZH = {
  noun: 'n. 名词', verb: 'v. 动词', adjective: 'adj. 形容词', adverb: 'adv. 副词',
  pronoun: 'pron. 代词', preposition: 'prep. 介词', conjunction: 'conj. 连词',
  interjection: 'int. 感叹词', article: 'art. 冠词', abbreviation: 'abbr. 缩写',
  prefix: '前缀', suffix: '后缀', phrase: '短语', 'auxiliary verb': 'aux. 助动词',
};
const wordCache = new Map();

async function lookupWord(word) {
  if (wordCache.has(word)) return wordCache.get(word);
  const data = await gtxTranslate(word, '&dt=bd');
  const result = {
    main: (data[0] || []).map((s) => s[0] || '').join(''),
    dict: (data[1] || []).map((d) => ({ pos: d[0], terms: (d[1] || []).slice(0, 6) })),
  };
  wordCache.set(word, result);
  return result;
}

/* ============ 语音朗读 ============ */
const synth = window.speechSynthesis;
const speech = {
  voices: [],
  enVoice: null,
  zhVoice: null,
  playing: false,
  idx: 0,
  token: 0,
};

function loadVoices() {
  if (!synth) return;
  const all = synth.getVoices();
  if (!all.length) return;
  const rank = (v) => {
    let r = 0;
    if (/^en[-_]US/i.test(v.lang)) r -= 3;
    else if (/^en[-_]GB/i.test(v.lang)) r -= 2;
    if (/natural|neural|google|samantha|daniel|enhanced|premium/i.test(v.name)) r -= 2;
    if (v.localService) r -= 0.5;
    return r;
  };
  speech.voices = all.filter((v) => /^en/i.test(v.lang)).sort((a, b) => rank(a) - rank(b));
  speech.zhVoice = all.find((v) => /^zh[-_]CN/i.test(v.lang)) || all.find((v) => /^zh/i.test(v.lang)) || null;

  const sel = $('#voiceSelect');
  sel.innerHTML = '';
  if (!speech.voices.length) {
    sel.add(new Option('系统默认英语发音', ''));
  }
  speech.voices.forEach((v) => sel.add(new Option(`${v.name} (${v.lang})`, v.voiceURI)));
  const saved = store.get('voice', '');
  if (saved && speech.voices.some((v) => v.voiceURI === saved)) sel.value = saved;
  pickVoice();
}

function pickVoice() {
  const uri = $('#voiceSelect').value;
  speech.enVoice = speech.voices.find((v) => v.voiceURI === uri) || speech.voices[0] || null;
}

function makeUtterance(text, lang, rate) {
  const u = new SpeechSynthesisUtterance(text);
  if (lang === 'zh') {
    if (speech.zhVoice) u.voice = speech.zhVoice;
    u.lang = speech.zhVoice ? speech.zhVoice.lang : 'zh-CN';
    u.rate = 1;
  } else {
    if (speech.enVoice) u.voice = speech.enVoice;
    u.lang = speech.enVoice ? speech.enVoice.lang : 'en-US';
    u.rate = rate ?? parseFloat($('#rate').value);
  }
  return u;
}

/** 朗读一段独立文本（单词、译文），会打断当前播放 */
function speakOnce(text, lang = 'en', rate) {
  if (!synth) return toast('当前浏览器不支持语音朗读');
  stopPlayback();
  synth.cancel();
  setTimeout(() => synth.speak(makeUtterance(text, lang, rate)), 50);
}

function speakSentence(i) {
  if (!synth) return toast('当前浏览器不支持语音朗读');
  const my = ++speech.token;
  synth.cancel();
  speech.idx = i;
  speech.playing = true;
  updatePlayerUI();
  setActive(i);

  setTimeout(() => {
    if (my !== speech.token) return;
    const s = state.sentences[i];
    const u = makeUtterance(s.en, 'en');
    u.onboundary = (e) => { if (my === speech.token && e.name !== 'sentence') highlightWord(i, e.charIndex); };
    u.onend = () => { if (my === speech.token) afterEnglish(i, my); };
    u.onerror = (e) => {
      if (my !== speech.token || e.error === 'interrupted' || e.error === 'canceled') return;
      console.warn('speech error', e.error);
      afterEnglish(i, my);
    };
    synth.speak(u);
  }, 60);
}

function afterEnglish(i, my) {
  highlightWord(i, -1);
  const zh = state.sentences[i].zh;
  if ($('#readZh').checked && zh) {
    const u = makeUtterance(zh, 'zh');
    u.onend = () => { if (my === speech.token) advance(i); };
    u.onerror = (e) => {
      if (my !== speech.token || e.error === 'interrupted' || e.error === 'canceled') return;
      advance(i);
    };
    synth.speak(u);
  } else {
    advance(i);
  }
}

function advance(i) {
  if (!speech.playing) return;
  if ($('#repeatOne').checked) {
    setTimeout(() => speech.playing && speakSentence(i), 500);
  } else if (i + 1 < state.sentences.length) {
    setTimeout(() => speech.playing && speakSentence(i + 1), 250);
  } else {
    stopPlayback();
    toast('朗读完毕 👏');
  }
}

function stopPlayback() {
  speech.token++;
  speech.playing = false;
  if (synth) synth.cancel();
  highlightWord(speech.idx, -1);
  updatePlayerUI();
}

function togglePlay() {
  if (!state.sentences.length) return;
  if (speech.playing) {
    stopPlayback(); // 暂停：停在当前句，再按播放从本句开始
  } else {
    speakSentence(speech.idx);
  }
}

// Chrome 桌面版的在线语音在 ~15 秒后可能自动中断，定时 pause/resume 保活
const isDesktopChrome = /Chrome/.test(navigator.userAgent) && !/Android|Mobile|Edg/.test(navigator.userAgent);
if (synth && isDesktopChrome) {
  setInterval(() => {
    if (speech.playing && synth.speaking && !synth.paused) { synth.pause(); synth.resume(); }
  }, 10000);
}

/* ============ 渲染 ============ */
const state = { sentences: [] };

function renderSentences() {
  const ol = $('#sentences');
  ol.innerHTML = '';
  state.sentences.forEach((s, i) => {
    const li = document.createElement('li');
    li.className = 'sentence';
    li.dataset.i = i;

    const btn = document.createElement('button');
    btn.className = 's-play';
    btn.textContent = '🔊';
    btn.title = '从这句开始朗读';
    btn.dataset.i = i;

    const body = document.createElement('div');
    body.className = 's-body';

    const en = document.createElement('div');
    en.className = 'en';
    const re = /[A-Za-z]+(?:['’][A-Za-z]+)*/g;
    let last = 0, m;
    while ((m = re.exec(s.en))) {
      if (m.index > last) en.appendChild(document.createTextNode(s.en.slice(last, m.index)));
      const w = document.createElement('span');
      w.className = 'w';
      w.textContent = m[0];
      w.dataset.start = m.index;
      w.dataset.end = m.index + m[0].length;
      en.appendChild(w);
      last = m.index + m[0].length;
    }
    if (last < s.en.length) en.appendChild(document.createTextNode(s.en.slice(last)));

    const zh = document.createElement('div');
    zh.className = 'zh loading';
    zh.innerHTML = '<span class="zh-text">翻译中…</span>';

    body.append(en, zh);
    li.append(btn, body);
    ol.appendChild(li);
  });
}

function setTranslation(i, text) {
  state.sentences[i].zh = text || '';
  const li = $(`#sentences li[data-i="${i}"]`);
  if (!li) return;
  const zh = li.querySelector('.zh');
  zh.classList.remove('loading');
  zh.innerHTML = '';
  const span = document.createElement('span');
  span.className = 'zh-text';
  span.textContent = text || '（翻译失败，请检查网络后重试）';
  zh.appendChild(span);
  if (text) {
    const b = document.createElement('button');
    b.className = 'zh-speak';
    b.textContent = '🔈';
    b.title = '朗读译文';
    b.dataset.zh = i;
    zh.prepend(b);
  }
}

function setActive(i) {
  document.querySelectorAll('.sentence.active').forEach((el) => el.classList.remove('active'));
  const li = $(`#sentences li[data-i="${i}"]`);
  if (li) {
    li.classList.add('active');
    const r = li.getBoundingClientRect();
    if (r.top < 80 || r.bottom > window.innerHeight - 40) {
      li.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }
}

function highlightWord(i, charIndex) {
  const li = $(`#sentences li[data-i="${i}"]`);
  if (!li) return;
  li.querySelectorAll('.w.speaking').forEach((el) => el.classList.remove('speaking'));
  if (charIndex < 0) return;
  for (const w of li.querySelectorAll('.w')) {
    if (charIndex >= +w.dataset.start && charIndex < +w.dataset.end) { w.classList.add('speaking'); break; }
    if (+w.dataset.start > charIndex) { w.classList.add('speaking'); break; }
  }
}

function updatePlayerUI() {
  $('#playBtn').textContent = speech.playing ? '❚❚' : '▶';
  const n = state.sentences.length;
  $('#nowLabel').textContent = n ? `第 ${Math.min(speech.idx + 1, n)} / ${n} 句` : '共 0 句';
}

/* ============ 开始处理 ============ */
async function start() {
  const text = $('#inputText').value.trim();
  if (!text) return toast('请先输入或拍照识别英文内容');
  stopPlayback();

  state.sentences = splitSentences(text).map((en) => ({ en, zh: '' }));
  speech.idx = 0;
  renderSentences();
  $('#playerCard').hidden = false;
  $('#resultCard').hidden = false;
  updatePlayerUI();
  $('#playerCard').scrollIntoView({ behavior: 'smooth', block: 'start' });

  const goBtn = $('#goBtn');
  goBtn.disabled = true;
  goBtn.textContent = '⏳ 翻译中…';
  const list = state.sentences.map((s) => s.en);
  try {
    await translateSentences(list, setTranslation);
  } finally {
    goBtn.disabled = false;
    goBtn.textContent = '✨ 开始：分句 + 翻译';
  }
}

/* ============ 拍照 OCR ============ */
let ocrWorkerPromise = null;
let ocrProgressHandler = () => {};

const OCR_STATUS = {
  'loading tesseract core': '加载识别引擎',
  'initializing tesseract': '初始化识别引擎',
  'initialized tesseract': '识别引擎就绪',
  'loading language traineddata': '下载英文识别模型（首次较慢）',
  'loaded language traineddata': '模型加载完成',
  'initializing api': '初始化',
  'initialized api': '准备识别',
  'recognizing text': '正在识别文字',
};

function getOcrWorker() {
  if (!window.Tesseract) return Promise.reject(new Error('识别引擎未加载，请检查网络'));
  if (!ocrWorkerPromise) {
    ocrWorkerPromise = Tesseract.createWorker('eng', 1, {
      logger: (m) => ocrProgressHandler(m),
    }).catch((e) => { ocrWorkerPromise = null; throw e; });
  }
  return ocrWorkerPromise;
}

/** 把大图缩小到最长边 2000px，加快识别 */
function prepareImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const max = 2000;
      const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * scale);
      c.height = Math.round(img.naturalHeight * scale);
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      resolve(c);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('图片无法读取')); };
    img.src = url;
  });
}

/** 清理 OCR 结果：合并断行、连字符换行等 */
function cleanOcrText(t) {
  return t
    .replace(/\r/g, '')
    .replace(/(\w)-\n(\w)/g, '$1$2')          // exam-\nple → example
    .split(/\n\s*\n/)                           // 空行 = 段落
    .map((p) => p.replace(/\s*\n\s*/g, ' ').replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n\n');
}

async function handleImage(file) {
  if (!file || !file.type.startsWith('image/')) return toast('请选择图片文件');
  switchTab('photo');

  const prev = $('#preview');
  if (prev.src) URL.revokeObjectURL(prev.src);
  prev.src = URL.createObjectURL(file);
  $('#previewWrap').hidden = false;

  const bar = $('#ocrProgress'), fill = $('#ocrFill'), status = $('#ocrStatus');
  bar.hidden = false;
  fill.style.width = '0%';
  status.textContent = '准备中…';
  ocrProgressHandler = (m) => {
    const label = OCR_STATUS[m.status] || m.status;
    const pct = Math.round((m.progress || 0) * 100);
    status.textContent = `${label} ${pct}%`;
    fill.style.width = (m.status === 'recognizing text' ? pct : Math.min(pct, 100) * 0.3) + '%';
  };

  try {
    const [worker, canvas] = await Promise.all([getOcrWorker(), prepareImage(file)]);
    const { data } = await worker.recognize(canvas);
    const text = cleanOcrText(data.text || '');
    fill.style.width = '100%';
    if (!text) {
      status.textContent = '没有识别到文字，换一张更清晰的照片试试';
      return;
    }
    status.textContent = `识别完成（置信度 ${Math.round(data.confidence)}%），可在下方修改后点“开始”`;
    $('#inputText').value = text;
    onInput();
    $('#inputText').scrollIntoView({ behavior: 'smooth', block: 'center' });
  } catch (e) {
    console.error(e);
    status.textContent = '识别失败：' + (e.message || e);
  }
}

/* ============ 单词弹窗 ============ */
let popWord = '';

async function showWord(word) {
  popWord = word;
  $('#popWord').textContent = word;
  const body = $('#popBody');
  body.textContent = '查询中…';
  $('#wordPop').hidden = false;
  speakOnce(word);

  try {
    const r = await lookupWord(word.toLowerCase());
    if (popWord !== word) return;
    body.innerHTML = '';
    const main = document.createElement('div');
    main.textContent = r.main;
    main.style.fontWeight = '600';
    body.appendChild(main);
    r.dict.forEach((d) => {
      const row = document.createElement('div');
      const pos = document.createElement('span');
      pos.className = 'pos';
      pos.textContent = POS_ZH[d.pos] || d.pos;
      row.append(pos, document.createTextNode(d.terms.join('；')));
      body.appendChild(row);
    });
  } catch {
    if (popWord === word) body.textContent = '查询失败，请检查网络';
  }
}

/* ============ 界面事件 ============ */
function switchTab(name) {
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
  $('#panel-photo').hidden = name !== 'photo';
}

function onInput() {
  const v = $('#inputText').value;
  $('#charCount').textContent = `${v.length} 字符`;
  store.set('text', v);
}

function init() {
  document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => switchTab(t.dataset.tab)));

  const input = $('#inputText');
  input.value = store.get('text', '');
  input.addEventListener('input', onInput);
  onInput();

  $('#sampleBtn').onclick = () => { input.value = SAMPLE; onInput(); };
  $('#clearBtn').onclick = () => { input.value = ''; onInput(); input.focus(); };
  $('#pasteBtn').onclick = async () => {
    try {
      const t = await navigator.clipboard.readText();
      input.value = t; onInput();
    } catch {
      toast('无法读取剪贴板，请长按输入框手动粘贴');
    }
  };
  $('#goBtn').onclick = start;

  // 拍照 / 相册
  ['#cameraInput', '#galleryInput'].forEach((id) => {
    $(id).addEventListener('change', (e) => {
      const f = e.target.files[0];
      e.target.value = '';
      if (f) handleImage(f);
    });
  });
  // 拖拽图片
  const panel = $('#panel-photo');
  panel.addEventListener('dragover', (e) => { e.preventDefault(); panel.classList.add('dragover'); });
  panel.addEventListener('dragleave', () => panel.classList.remove('dragover'));
  panel.addEventListener('drop', (e) => {
    e.preventDefault();
    panel.classList.remove('dragover');
    const f = e.dataTransfer.files[0];
    if (f) handleImage(f);
  });
  // 粘贴截图
  document.addEventListener('paste', (e) => {
    const f = Array.from(e.clipboardData?.files || []).find((x) => x.type.startsWith('image/'));
    if (f) { e.preventDefault(); handleImage(f); }
  });

  // 播放器
  $('#playBtn').onclick = togglePlay;
  $('#stopBtn').onclick = () => { stopPlayback(); speech.idx = 0; setActive(-1); updatePlayerUI(); };
  $('#prevBtn').onclick = () => { if (state.sentences.length) speakSentence(Math.max(0, speech.idx - 1)); };
  $('#nextBtn').onclick = () => { if (state.sentences.length) speakSentence(Math.min(state.sentences.length - 1, speech.idx + 1)); };

  const rate = $('#rate');
  rate.value = store.get('rate', 1);
  $('#rateVal').textContent = (+rate.value).toFixed(1);
  rate.addEventListener('input', () => { $('#rateVal').textContent = (+rate.value).toFixed(1); store.set('rate', rate.value); });

  $('#voiceSelect').addEventListener('change', () => { pickVoice(); store.set('voice', $('#voiceSelect').value); });

  ['repeatOne', 'readZh', 'showZh'].forEach((id) => {
    const el = $('#' + id);
    el.checked = store.get(id, el.checked);
    el.addEventListener('change', () => { store.set(id, el.checked); applyShowZh(); });
  });
  const applyShowZh = () => $('#sentences').classList.toggle('hide-zh', !$('#showZh').checked);
  applyShowZh();

  // 句子列表：点击句子🔊 / 单词 / 译文🔈
  $('#sentences').addEventListener('click', (e) => {
    const t = e.target;
    if (t.classList.contains('s-play')) {
      const i = +t.dataset.i;
      if (speech.playing && speech.idx === i) stopPlayback();
      else speakSentence(i);
    } else if (t.classList.contains('w')) {
      showWord(t.textContent);
    } else if (t.classList.contains('zh-speak')) {
      speakOnce(state.sentences[+t.dataset.zh].zh, 'zh');
    }
  });

  $('#copyBtn').onclick = async () => {
    const text = state.sentences.map((s) => `${s.en}\n${s.zh}`).join('\n\n');
    try { await navigator.clipboard.writeText(text); toast('已复制中英对照'); }
    catch { toast('复制失败'); }
  };

  // 单词弹窗
  $('#popClose').onclick = () => { $('#wordPop').hidden = true; };
  $('#popSpeak').onclick = () => speakOnce(popWord);
  $('#popSlow').onclick = () => speakOnce(popWord, 'en', 0.6);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') $('#wordPop').hidden = true;
    if (e.code === 'Space' && !/INPUT|TEXTAREA|SELECT|BUTTON/.test(document.activeElement.tagName) && state.sentences.length) {
      e.preventDefault();
      togglePlay();
    }
  });

  // 语音列表
  if (synth) {
    loadVoices();
    synth.addEventListener?.('voiceschanged', loadVoices);
  } else {
    toast('当前浏览器不支持语音朗读，建议使用 Chrome / Safari / Edge', 4000);
  }
}

document.addEventListener('DOMContentLoaded', init);
