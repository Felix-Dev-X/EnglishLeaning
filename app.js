'use strict';

/* ============ 工具函数 ============ */
const $ = (sel) => document.querySelector(sel);
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } },
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let toastTimer;
function toast(msg, ms = 2200) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}

const SAMPLE_EN = `The best way to learn a language is to use it every day. Read a short article in the morning, listen to it carefully, and repeat each sentence out loud. Don't worry about making mistakes. Mr. Brown, my old teacher, always said: "Practice makes progress, not perfection."`;
const SAMPLE_ZH = `今天天气很好，我们去公园散步吧。学习英语最重要的是坚持，每天读一点，听一点，说一点。不要害怕犯错误！只要多练习，你一定会进步的。`;

/* ============ 语言检测 ============ */
const CJK = /[㐀-鿿豈-﫿]/g;

/** 简单判断文本主要是中文还是英文 */
function detectLang(text) {
  const cjk = (text.match(CJK) || []).length;
  const latin = (text.match(/[A-Za-z]/g) || []).length;
  if (!cjk && !latin) return null;
  // 一个汉字大约相当于一个英文单词（约 4~5 个字母）
  return cjk * 3 >= latin ? 'zh' : 'en';
}

/* ============ 分句 ============ */
const ABBR = /(?:\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|Mt|vs|etc|e\.g|i\.e|No|Fig|Inc|Ltd|Co|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)|\b[A-Z])\.\s*$/;

function splitSentences(text, lang = 'en') {
  const out = [];
  const paragraphs = text.split(/\n+/).map((p) => p.trim()).filter(Boolean);
  for (const p of paragraphs) {
    let parts;
    if (window.Intl && Intl.Segmenter) {
      const seg = new Intl.Segmenter(lang, { granularity: 'sentence' });
      parts = Array.from(seg.segment(p), (s) => s.segment);
    } else if (lang === 'zh') {
      parts = p.match(/[^。！？!?]+(?:[。！？!?]+[”’」』）)]*|$)/g) || [p];
    } else {
      parts = p.match(/[^.!?]+(?:[.!?]+["'”’)\]]*|$)\s*/g) || [p];
    }
    // 合并被缩写（Mr. / Dr. / e.g. 等）错误切开的英文句子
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
const LANG_CODE = { en: 'en', zh: 'zh-CN' };

/** 调用免费翻译接口；偶尔会被限流（302/429），自动重试 */
async function gtxTranslate(text, from, to, extra = '', tries = 3) {
  for (let k = 1; ; k++) {
    try {
      const res = await fetch(`${GTX}?client=gtx&sl=${LANG_CODE[from]}&tl=${LANG_CODE[to]}&dt=t${extra}`, {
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

async function myMemoryTranslate(text, from, to) {
  const url = `https://api.mymemory.translated.net/get?langpair=${LANG_CODE[from]}|${LANG_CODE[to]}&q=${encodeURIComponent(text.slice(0, 500))}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const data = await res.json();
  if (data.responseStatus !== 200) throw new Error(data.responseDetails || 'MyMemory error');
  return data.responseData.translatedText;
}

async function translateText(text, from, to) {
  try {
    const data = await gtxTranslate(text, from, to);
    return data[0].map((seg) => seg[0] || '').join('');
  } catch (e) {
    console.warn('gtx 翻译失败，尝试备用接口', e);
    return myMemoryTranslate(text, from, to);
  }
}

/** 批量翻译句子：用换行拼接一次请求，按换行拆回；数量对不上时逐句翻译 */
async function translateSentences(list, from, to, onEach) {
  const batches = [];
  let cur = [], len = 0;
  list.forEach((s, i) => {
    if (cur.length && len + s.length > 2000) { batches.push(cur); cur = []; len = 0; }
    cur.push(i); len += s.length + 1;
  });
  if (cur.length) batches.push(cur);

  for (const idxs of batches) {
    let ok = false;
    try {
      const joined = idxs.map((i) => list[i]).join('\n');
      const data = await gtxTranslate(joined, from, to);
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
          try { onEach(i, await translateText(list[i], from, to)); }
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
  const data = await gtxTranslate(word, 'en', 'zh', '&dt=bd');
  const result = {
    main: (data[0] || []).map((s) => s[0] || '').join(''),
    dict: (data[1] || []).map((d) => ({ pos: d[0], terms: (d[1] || []).slice(0, 6) })),
  };
  wordCache.set(word, result);
  return result;
}

/* ============ 语音朗读 ============ */
/*
 * 两种朗读引擎：
 *  - 本机语音：浏览器自带的 speechSynthesis（Chrome / Safari / Edge 等）
 *  - 在线语音：播放在线 TTS 音频。微信、QQ 等 App 内置浏览器没有 speechSynthesis，自动用它
 */
const synth = window.speechSynthesis || null;
const ONLINE_VOICES = [
  ['en-US', '美式发音'],
  ['en-GB', '英式发音'],
  ['en-AU', '澳式发音'],
  ['en-IN', '印度口音'],
];
const speech = {
  voices: [],    // 本机英文语音
  zhVoice: null, // 本机中文语音
  choice: 'online:en-US', // 当前选择：'online:<lang>' 或本机语音的 voiceURI
  playing: false,
  idx: 0,
  token: 0,
};

const isOnlineChoice = () => speech.choice.startsWith('online:');
const browserEnVoice = () => speech.voices.find((v) => v.voiceURI === speech.choice) || null;

function loadVoices() {
  const all = synth ? synth.getVoices() : [];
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
  if (speech.voices.length) {
    const g = document.createElement('optgroup');
    g.label = '本机语音（可逐词高亮，无需联网）';
    speech.voices.forEach((v) => g.appendChild(new Option(`${v.name} (${v.lang})`, v.voiceURI)));
    sel.appendChild(g);
  }
  const g2 = document.createElement('optgroup');
  g2.label = '在线语音（需联网，任何浏览器可用）';
  ONLINE_VOICES.forEach(([lang, name]) => g2.appendChild(new Option(`🌐 ${name}`, 'online:' + lang)));
  sel.appendChild(g2);

  // 优先用用户保存的选择；否则有本机英文语音就用本机，没有就用在线语音
  const saved = store.get('voice', '');
  const valid = (v) => v && Array.from(sel.options).some((o) => o.value === v);
  speech.choice = valid(saved) ? saved : (speech.voices[0] ? speech.voices[0].voiceURI : 'online:en-US');
  sel.value = speech.choice;
}

/* ---- 在线 TTS ---- */
const player = new Audio();
player.preload = 'auto';

function onlineSources(text, lang) {
  const q = encodeURIComponent(text);
  const list = [`https://translate.googleapis.com/translate_tts?client=gtx&ie=UTF-8&tl=${lang}&q=${q}`];
  if (lang.startsWith('en')) list.push(`https://dict.youdao.com/dictvoice?audio=${q}&type=${lang === 'en-GB' ? 1 : 2}`);
  return list;
}

/** 在线接口单次最多约 200 字符，长句按标点/空格切成小段 */
function chunkText(text, max = 180) {
  const out = [];
  let rest = text.trim();
  while (rest.length > max) {
    const head = rest.slice(0, max);
    let cut = Math.max(head.lastIndexOf('. '), head.lastIndexOf('; '), head.lastIndexOf(', '),
      head.lastIndexOf('。'), head.lastIndexOf('，'), head.lastIndexOf('；'));
    if (cut < max * 0.4) cut = head.lastIndexOf(' ');
    if (cut < max * 0.4) cut = max - 1;
    out.push(rest.slice(0, cut + 1).trim());
    rest = rest.slice(cut + 1).trim();
  }
  if (rest) out.push(rest);
  return out;
}

let ttsJob = 0;

function ttsCancel() {
  ttsJob++;
  if (synth) synth.cancel();
  player.onended = player.onerror = null;
  player.pause();
}

function playOnline(my, text, lang, rate, onend, onfail) {
  const chunks = chunkText(text);
  let k = 0;
  const playChunk = (srcIdx) => {
    if (my !== ttsJob) return;
    if (k >= chunks.length) { onend(); return; }
    const sources = onlineSources(chunks[k], lang);
    if (srcIdx >= sources.length) { onfail('network'); return; }
    let settled = false; // error 事件和 play() 失败可能同时触发，只处理一次
    const next = () => { if (!settled) { settled = true; playChunk(srcIdx + 1); } }; // 换下一个音源重试
    player.onended = () => { if (my === ttsJob && !settled) { settled = true; k++; playChunk(0); } };
    player.onerror = () => { if (my === ttsJob) next(); };
    player.src = sources[srcIdx];
    player.defaultPlaybackRate = player.playbackRate = rate;
    const p = player.play();
    if (p && p.catch) {
      p.catch((e) => {
        if (my !== ttsJob) return;
        if (e.name === 'NotAllowedError') { if (!settled) { settled = true; onfail('not-allowed'); } }
        else if (e.name !== 'AbortError') next();
      });
    }
  };
  playChunk(0);
}

/**
 * 朗读一段文本（会先打断正在读的内容）
 * lang: 'en' | 'zh'；handlers: { onend, onerror, onboundary }
 */
function ttsSpeak(text, lang, rate, h = {}) {
  ttsCancel();
  const my = ttsJob;
  const done = () => { if (my === ttsJob && h.onend) h.onend(); };
  const fail = (err) => {
    if (my !== ttsJob) return;
    if (err === 'not-allowed') toast('浏览器阻止了自动播放，请再点一次播放');
    else toast('在线朗读失败，请检查网络');
    if (h.onerror) h.onerror(err);
  };

  const enVoice = browserEnVoice();
  const useBrowser = synth && (lang === 'zh' ? (!isOnlineChoice() && speech.zhVoice) : enVoice);
  const onlineLang = lang === 'zh' ? 'zh-CN' : (isOnlineChoice() ? speech.choice.slice(7) : 'en-US');

  if (!useBrowser) {
    playOnline(my, text, onlineLang, lang === 'zh' ? 1 : rate, done, fail);
    return;
  }

  const u = new SpeechSynthesisUtterance(text);
  const v = lang === 'zh' ? speech.zhVoice : enVoice;
  u.voice = v;
  u.lang = v.lang;
  u.rate = lang === 'zh' ? 1 : rate;
  u.onboundary = (e) => { if (my === ttsJob && h.onboundary) h.onboundary(e); };
  u.onend = done;
  u.onerror = (e) => {
    if (my !== ttsJob || e.error === 'interrupted' || e.error === 'canceled') return;
    console.warn('本机语音失败，改用在线语音', e.error);
    playOnline(my, text, onlineLang, u.rate, done, fail);
  };
  // 部分 Chrome 版本 cancel 后立即 speak 会被吞掉；正在读时稍等一下再读
  if (synth.speaking || synth.pending) setTimeout(() => { if (my === ttsJob) synth.speak(u); }, 80);
  else synth.speak(u);
}

const currentRate = () => parseFloat($('#rate').value);

/** 朗读一段独立文本（单词、译文），会打断当前播放 */
function speakOnce(text, lang = 'en', rate) {
  stopPlayback();
  ttsSpeak(text, lang, rate ?? currentRate());
}

function speakSentence(i) {
  const my = ++speech.token;
  speech.idx = i;
  speech.playing = true;
  updatePlayerUI();
  setActive(i);

  const s = state.sentences[i];
  if (!s.en) {
    // 中译英时英文译文还没出来：跳过英文
    ttsCancel();
    afterEnglish(i, my);
    return;
  }
  ttsSpeak(s.en, 'en', currentRate(), {
    onboundary: (e) => { if (my === speech.token && e.name !== 'sentence') highlightWord(i, e.charIndex); },
    onend: () => { if (my === speech.token) afterEnglish(i, my); },
    onerror: (err) => {
      if (my !== speech.token) return;
      if (err === 'not-allowed') stopPlayback();
      else afterEnglish(i, my);
    },
  });
}

function afterEnglish(i, my) {
  highlightWord(i, -1);
  const zh = state.sentences[i].zh;
  if ($('#readZh').checked && zh) {
    ttsSpeak(zh, 'zh', 1, {
      onend: () => { if (my === speech.token) advance(i); },
      onerror: () => { if (my === speech.token) stopPlayback(); },
    });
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
  ttsCancel();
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
const state = {
  sentences: [], // { en, zh }
  src: 'en',     // 原文语言：'en' 英译中，'zh' 中译英
  dir: 'auto',   // 用户选择的方向：auto / en / zh
};

const sentenceEl = (i) => $(`#sentences li[data-i="${i}"]`);

/** 把英文句子渲染成可点击的单词 */
function fillEnglish(el, text) {
  el.innerHTML = '';
  el.classList.remove('loading');
  const re = /[A-Za-z]+(?:['’][A-Za-z]+)*/g;
  let last = 0, m;
  while ((m = re.exec(text))) {
    if (m.index > last) el.appendChild(document.createTextNode(text.slice(last, m.index)));
    const w = document.createElement('span');
    w.className = 'w';
    w.textContent = m[0];
    w.dataset.start = m.index;
    w.dataset.end = m.index + m[0].length;
    el.appendChild(w);
    last = m.index + m[0].length;
  }
  if (last < text.length) el.appendChild(document.createTextNode(text.slice(last)));
}

/** 填充中文行（带朗读按钮） */
function fillChinese(el, text, i) {
  el.innerHTML = '';
  el.classList.remove('loading');
  const b = document.createElement('button');
  b.className = 'zh-speak';
  b.textContent = '🔈';
  b.title = '朗读中文';
  b.dataset.zh = i;
  const span = document.createElement('span');
  span.className = 'zh-text';
  span.textContent = text;
  el.append(b, span);
}

function renderSentences() {
  const ol = $('#sentences');
  ol.innerHTML = '';
  ol.classList.toggle('src-zh', state.src === 'zh');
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
    const zh = document.createElement('div');
    zh.className = 'zh';

    if (state.src === 'en') {
      fillEnglish(en, s.en);
      zh.classList.add('tr', 'loading');
      zh.textContent = '翻译中…';
      body.append(en, zh);
    } else {
      fillChinese(zh, s.zh, i);
      en.classList.add('tr', 'loading');
      en.textContent = 'Translating…';
      body.append(zh, en);
    }
    li.append(btn, body);
    ol.appendChild(li);
  });
}

function setTranslation(i, text) {
  const s = state.sentences[i];
  const li = sentenceEl(i);
  const target = state.src === 'en' ? 'zh' : 'en';
  s[target] = text || '';
  if (!li) return;
  const el = li.querySelector('.' + target);
  if (!text) {
    el.classList.remove('loading');
    el.textContent = '（翻译失败，请检查网络后重试）';
  } else if (target === 'zh') {
    fillChinese(el, text, i);
  } else {
    fillEnglish(el, text);
  }
}

function setActive(i) {
  document.querySelectorAll('.sentence.active').forEach((el) => el.classList.remove('active'));
  const li = sentenceEl(i);
  if (li) {
    li.classList.add('active');
    const r = li.getBoundingClientRect();
    if (r.top < 80 || r.bottom > window.innerHeight - 40) {
      li.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }
}

function highlightWord(i, charIndex) {
  const li = sentenceEl(i);
  if (!li) return;
  li.querySelectorAll('.w.speaking').forEach((el) => el.classList.remove('speaking'));
  if (charIndex < 0) return;
  for (const w of li.querySelectorAll('.en .w')) {
    if (charIndex >= +w.dataset.start && charIndex < +w.dataset.end) { w.classList.add('speaking'); break; }
    if (+w.dataset.start > charIndex) { w.classList.add('speaking'); break; }
  }
}

function updatePlayerUI() {
  $('#playBtn').textContent = speech.playing ? '❚❚' : '▶';
  const n = state.sentences.length;
  $('#nowLabel').textContent = n ? `第 ${Math.min(speech.idx + 1, n)} / ${n} 句` : '共 0 句';
}

/* ============ 翻译方向 ============ */
function currentSrc() {
  if (state.dir !== 'auto') return state.dir;
  return detectLang($('#inputText').value) || 'en';
}

function updateDirHint() {
  const text = $('#inputText').value.trim();
  let msg = '';
  if (state.dir === 'auto') {
    const d = detectLang(text);
    if (d === 'zh') msg = '检测到中文 → 将翻译成英文';
    else if (d === 'en') msg = '检测到英文 → 将翻译成中文';
    else msg = '会根据输入内容自动判断中译英还是英译中';
  } else {
    msg = state.dir === 'zh' ? '中文 → 英文（可朗读英文译文、点词查义）' : '英文 → 中文';
  }
  $('#dirHint').textContent = msg;
}

function setDir(dir) {
  state.dir = dir;
  store.set('dir', dir);
  document.querySelectorAll('#dirSeg button').forEach((b) => b.classList.toggle('active', b.dataset.dir === dir));
  updateDirHint();
}

/* ============ 开始处理 ============ */
async function start() {
  const text = $('#inputText').value.trim();
  if (!text) return toast('请先输入或拍照识别要翻译的内容');
  stopPlayback();

  state.src = currentSrc();
  const tgt = state.src === 'en' ? 'zh' : 'en';
  state.sentences = splitSentences(text, state.src).map((t) => (state.src === 'en' ? { en: t, zh: '' } : { en: '', zh: t }));
  speech.idx = 0;
  renderSentences();
  $('#playerCard').hidden = false;
  $('#resultCard').hidden = false;
  updatePlayerUI();
  $('#playerCard').scrollIntoView({ behavior: 'smooth', block: 'start' });

  const goBtn = $('#goBtn');
  goBtn.disabled = true;
  goBtn.textContent = '⏳ 翻译中…';
  const list = state.sentences.map((s) => s[state.src]);
  try {
    await translateSentences(list, state.src, tgt, setTranslation);
  } finally {
    goBtn.disabled = false;
    goBtn.textContent = '✨ 开始：分句 + 翻译';
  }
}

/* ============ 拍照 OCR ============ */
const ocrWorkers = new Map();
let ocrProgressHandler = () => {};

const OCR_STATUS = {
  'loading tesseract core': '加载识别引擎',
  'initializing tesseract': '初始化识别引擎',
  'initialized tesseract': '识别引擎就绪',
  'loading language traineddata': '下载识别模型（首次较慢）',
  'loaded language traineddata': '模型加载完成',
  'initializing api': '初始化',
  'initialized api': '准备识别',
  'recognizing text': '正在识别文字',
};

function getOcrWorker(lang) {
  if (!window.Tesseract) return Promise.reject(new Error('识别引擎未加载，请检查网络'));
  if (!ocrWorkers.has(lang)) {
    const p = Tesseract.createWorker(lang.split('+'), 1, {
      logger: (m) => ocrProgressHandler(m),
    }).catch((e) => { ocrWorkers.delete(lang); throw e; });
    ocrWorkers.set(lang, p);
  }
  return ocrWorkers.get(lang);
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

const CJK_CHAR = '\\u3000-\\u303f\\u3400-\\u9fff\\uf900-\\ufaff\\uff00-\\uffef';
const RE_CJK_SPACE = new RegExp(`([${CJK_CHAR}])[ \\t]+(?=[${CJK_CHAR}])`, 'g');
const RE_CJK_END = new RegExp(`[${CJK_CHAR}]$`);
const RE_CJK_START = new RegExp(`^[${CJK_CHAR}]`);

/** 清理 OCR 结果：合并断行、连字符换行，去掉汉字之间多余的空格 */
function cleanOcrText(t) {
  return t
    .replace(/\r/g, '')
    .replace(RE_CJK_SPACE, '$1')
    .replace(RE_CJK_SPACE, '$1')               // 再跑一次处理相邻重叠
    .replace(/(\w)-\n(\w)/g, '$1$2')          // exam-\nple → example
    .split(/\n\s*\n/)                           // 空行 = 段落
    .map((p) => p.split('\n').map((l) => l.trim()).filter(Boolean)
      .reduce((acc, line) => {
        if (!acc) return line;
        // 中文行之间直接相连，英文行之间加空格
        const glue = RE_CJK_END.test(acc) || RE_CJK_START.test(line) ? '' : ' ';
        return acc + glue + line;
      }, '')
      .replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n\n');
}

let ocrLang = 'eng';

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
    const [worker, canvas] = await Promise.all([getOcrWorker(ocrLang), prepareImage(file)]);
    const { data } = await worker.recognize(canvas);
    const text = cleanOcrText(data.text || '');
    fill.style.width = '100%';
    if (!text) {
      status.textContent = '没有识别到文字，换一张更清晰的照片试试，或检查“识别语言”是否选对';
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

function setOcrLang(lang) {
  ocrLang = lang;
  store.set('ocrLang', lang);
  document.querySelectorAll('#ocrLangSeg button').forEach((b) => b.classList.toggle('active', b.dataset.lang === lang));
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
  updateDirHint();
}

function init() {
  document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => switchTab(t.dataset.tab)));

  // 翻译方向
  document.querySelectorAll('#dirSeg button').forEach((b) => b.addEventListener('click', () => setDir(b.dataset.dir)));
  state.dir = store.get('dir', 'auto');
  setDir(state.dir);

  // 识别语言
  document.querySelectorAll('#ocrLangSeg button').forEach((b) => b.addEventListener('click', () => setOcrLang(b.dataset.lang)));
  setOcrLang(store.get('ocrLang', 'eng'));

  const input = $('#inputText');
  input.value = store.get('text', '');
  input.addEventListener('input', onInput);
  onInput();

  $('#sampleBtn').onclick = () => {
    // 选了“中→英”给中文示例；否则在中英示例之间切换
    const useZh = state.dir === 'zh' || (state.dir === 'auto' && input.value === SAMPLE_EN);
    input.value = useZh ? SAMPLE_ZH : SAMPLE_EN;
    onInput();
  };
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

  $('#voiceSelect').addEventListener('change', () => { speech.choice = $('#voiceSelect').value; store.set('voice', speech.choice); });

  const applyShowTr = () => $('#sentences').classList.toggle('hide-tr', !$('#showZh').checked);
  ['repeatOne', 'readZh', 'showZh'].forEach((id) => {
    const el = $('#' + id);
    el.checked = store.get(id, el.checked);
    el.addEventListener('change', () => { store.set(id, el.checked); applyShowTr(); });
  });
  applyShowTr();

  // 句子列表：点击句子🔊 / 单词 / 中文🔈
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
    const [a, b] = state.src === 'en' ? ['en', 'zh'] : ['zh', 'en'];
    const text = state.sentences.map((s) => `${s[a]}\n${s[b]}`).join('\n\n');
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
  loadVoices();
  if (synth) {
    if (synth.addEventListener) synth.addEventListener('voiceschanged', loadVoices);
    else synth.onvoiceschanged = loadVoices;
  }
}

document.addEventListener('DOMContentLoaded', init);
