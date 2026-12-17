"use strict";
/* Ehliyet B (Polonya) – çalışma, kamera ile tarama ve deneme sınavı */

/* ================= Yardımcılar ================= */
const $ = (s, r = document) => r.querySelector(s);
function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? "" : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) e.append(c);
  return e;
}
const store = {
  get(k, d) { try { const v = localStorage.getItem("eh_" + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem("eh_" + k, JSON.stringify(v)); } catch (e) {} },
};
function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Metni sadeleştirir: küçük harf, aksansız (ą→a, ł→l, ı→i), sadece harf ve rakam.
function norm(s) {
  return String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/ł/g, "l").replace(/ı/g, "i").replace(/[^a-z0-9]+/g, " ").trim();
}
function tokens(s) {
  const out = new Set();
  for (const w of norm(s).split(" ")) if (w.length >= 3 || /^\d+$/.test(w)) out.add(w);
  return out;
}

/* ================= Ayarlar ve ilerleme ================= */
const DEFAULTS = { voice: true, rate: 1, showPL: false, autoNext: false, examRev: false,
  ocr: "eng", th: 55, debug: false, filter: "all", order: "seq", roi: { cam: null, screen: null },
  sounds: ["Selam", "Teşekkürler", "Bir dakika"] };
const S = Object.assign({}, DEFAULTS, store.get("settings", {}));
const saveS = () => store.set("settings", S);
let stats = store.get("stats", {});            // soruNo: [doğru sayısı, yanlış sayısı, son cevap doğru mu (1/0)]
let favs = new Set(store.get("favs", []));
function record(id, ok) {
  const s = stats[id] || [0, 0, 0];
  s[ok ? 0 : 1]++; s[2] = ok ? 1 : 0; stats[id] = s;
  store.set("stats", stats);
}
function toggleFav(id) { favs.has(id) ? favs.delete(id) : favs.add(id); store.set("favs", [...favs]); }

/* ================= Veri ================= */
let Q = [], byId = new Map(), DATA = null;
const PART = { B: "Temel", S: "Uzmanlık" };
const ansLabel = (q, a = q.ans) => q.t === "yn" ? (a === "Y" ? "Evet" : "Hayır") : a;
const mediaUrl = q => q.m ? `media/${q.m}.${q.mt === "v" ? "mp4" : "jpg"}` : null;
const thumbUrl = q => q.m ? (q.mt === "v" ? `media/${q.m}_p.jpg` : `media/${q.m}.jpg`) : null;

/* ================= Ses ================= */
let voices = [];
function loadVoices() { try { voices = speechSynthesis.getVoices(); } catch (e) {} if (typeof renderVoiceInfo === "function") renderVoiceInfo(); }
if ("speechSynthesis" in window) { loadVoices(); speechSynthesis.addEventListener?.("voiceschanged", loadVoices); }
function voiceFor(lang) {
  const want = { tr: "tr", en: "en", pl: "pl" }[lang];
  const list = voices.filter(v => v.lang.toLowerCase().replace("_", "-").startsWith(want));
  // Türkçe için en doğal sesler önce: iPhone "Yelda", Edge "… Online (Natural)", Windows "Tolga".
  for (const re of [/yelda/i, /natural|online|neural/i, /tolga|emel|ahmet|google/i]) {
    const v = list.find(x => re.test(x.name)); if (v) return v;
  }
  return list.find(v => v.localService) || list[0] || null;
}
// Konuşma sırası: sesler üst üste binmez, biri bitince diğeri başlar.
// Yeni cevap eski cevabı keser; ses butonları cevabı asla kesmez. Uzun bir yazı okunurken cevap gelirse cevap öne geçer.
const LONG_TEXT = 40;
let sayQueue = [], sayNow = null;
function say(parts) {          // cevaplar ve uygulamanın kendi sözleri
  if (!S.voice || !("speechSynthesis" in window)) return;
  sayQueue = sayQueue.filter(x => x.user);
  sayQueue.unshift({ parts });
  if (!sayNow) playNext();
  else if (!sayNow.user || sayNow.parts[0].text.length > LONG_TEXT) interruptSpeech();
}
function sayUser(text) {       // ses butonları ve yazı kutusu
  text = text.trim();
  if (!text || !("speechSynthesis" in window)) return;
  const same = x => x && x.user && x.parts[0].text === text;
  if (same(sayNow) || sayQueue.some(same)) return;   // üst üste basınca aynı söz birikmesin
  sayQueue.push({ user: true, parts: [{ text, lang: "tr" }] });
  if (!sayNow) playNext();
}
// iPhone (Safari) hatası: cancel()'dan hemen sonra speak() çağrılırsa ses hiç çıkmaz; kısa bir ara veriyoruz.
function interruptSpeech() {
  if (sayNow) clearTimeout(sayNow.timer);
  const gap = sayNow = { parts: [{ text: "" }] };
  try { speechSynthesis.cancel(); } catch (e) {}
  gap.timer = setTimeout(() => { if (sayNow === gap) { sayNow = null; playNext(); } }, 120);
}
function playNext() {
  const item = sayNow = sayQueue.shift() || null;
  if (!item) return;
  const done = () => { if (sayNow !== item) return; clearTimeout(item.timer); sayNow = null; playNext(); };
  try {
    item.utts = item.parts.map(p => {
      const u = new SpeechSynthesisUtterance(p.text);
      u.lang = { tr: "tr-TR", en: "en-US", pl: "pl-PL" }[p.lang];
      const v = voiceFor(p.lang); if (v) u.voice = v;
      u.rate = S.rate;
      u.onstart = () => { audioUnlocked = true; };
      return u;
    });
    const last = item.utts[item.utts.length - 1];
    last.onend = last.onerror = done;
    // Tarayıcı "bitti" haberini vermezse sıra kilitlenmesin.
    const chars = item.parts.reduce((n, p) => n + p.text.length, 0);
    item.timer = setTimeout(() => { if (sayNow === item) interruptSpeech(); }, 4000 + chars * 200 / S.rate);
    item.utts.forEach(u => speechSynthesis.speak(u));
    if (speechSynthesis.paused) speechSynthesis.resume();
  } catch (e) { done(); }
}
// iOS'ta ses ancak bir dokunuşun içinde başlatılmış bir konuşmadan sonra açılır.
// Ses gerçekten bir kez çalana kadar her dokunuşta sessiz bir konuşmayla kilidi açmayı deniyoruz.
let audioUnlocked = false;
function unlockAudio() {
  if (audioUnlocked || !("speechSynthesis" in window)) return;
  try {
    if (speechSynthesis.speaking || speechSynthesis.pending) return;
    const u = new SpeechSynthesisUtterance("\u00a0"); u.volume = 0; u.rate = 2; u.lang = "tr-TR";
    u.onstart = u.onend = () => { audioUnlocked = true; };
    speechSynthesis.speak(u);
  } catch (e) {}
}
// "click" belgeye en son ulaşır: dokunuş zaten bir cevap söylettiyse kilit onunla açılır, bu boşa çıkar.
document.addEventListener("click", unlockAudio);

// Cevabın sesli söylenişi (hepsi Türkçe sesle): Evet/Hayır sorularında "Yes" / "No",
// A/B/C sorularında "Cevap A" (şıkkın metni okunmaz).
function answerSpeech(q) {
  if (q.t === "yn") return [{ text: q.ans === "Y" ? "Yes" : "No", lang: "tr" }];
  return [{ text: "Cevap " + q.ans, lang: "tr" }];
}
// Ayarlar'da hangi Türkçe sesin kullanıldığını gösterir; cihazda Türkçe ses yoksa nasıl yükleneceğini anlatır.
function renderVoiceInfo() {
  const box = document.getElementById("voiceInfo");
  if (!box) return;
  const v = voiceFor("tr");
  if (v) { box.className = "hint"; box.textContent = "Kullanılan Türkçe ses: " + v.name.replace(/^Microsoft\s+/, "").replace(/\s+-.*$/, ""); return; }
  box.className = "hint warnbox";
  box.innerHTML = "<b>Bu cihazda Türkçe ses yüklü değil</b>, cevaplar başka dilin sesiyle okunur. Yüklemek için:<br>" +
    "• <b>iPhone:</b> Ayarlar › Erişilebilirlik › Seslendirilen İçerik › Sesler › Türkçe › bir ses indir (ör. Yelda).<br>" +
    "• <b>Windows:</b> Ayarlar › Zaman ve dil › Konuşma › Ses ekle › Türkçe. Sonra tarayıcıyı kapatıp aç.<br>" +
    "• Ya da bilgisayarda <b>Microsoft Edge</b> ile aç; Edge'de Türkçe ses hazır gelir.";
}
// Çalış'ta cevap seçilince "Doğru/Yanlış" denmez; doğru mu yanlış mı renkten anlaşılır, sadece cevap söylenir.
function resultSpeech(q) {
  return answerSpeech(q);
}

/* ================= Soru kartı ================= */
function mediaEl(q, { autoplay = true, controls = true } = {}) {
  if (!q.m && q.mx) return el("div", { class: "nomedia warn" },
    "Bu sorunun fotoğrafı/videosu elimizdeki dosyalarda yok.", el("br"), el("small", {}, "Dosya: " + q.mx));
  if (!q.m) return el("div", { class: "nomedia" }, "Bu soruda fotoğraf veya video yok");
  if (q.mt === "p") {
    const img = el("img", { class: "media", src: mediaUrl(q), alt: "", decoding: "async" });
    img.addEventListener("click", () => openZoom(img.src));
    return el("div", { class: "mwrap" }, img);
  }
  const v = el("video", { class: "media", poster: thumbUrl(q), playsinline: true, "webkit-playsinline": true,
    preload: autoplay ? "auto" : "none", muted: true });
  v.muted = true; v.defaultMuted = true; v.controls = controls;
  v.src = mediaUrl(q);
  if (autoplay) v.autoplay = true;
  const wrap = el("div", { class: "mwrap" }, v);
  if (!controls) {
    const rb = el("button", { class: "replay", hidden: true }, "↻ Tekrar oynat");
    v.addEventListener("ended", () => { rb.hidden = false; });
    rb.addEventListener("click", () => { rb.hidden = true; v.currentTime = 0; v.play().catch(() => {}); });
    if (!autoplay) rb.hidden = false;
    wrap.append(rb);
  }
  return wrap;
}

function cardEl(q, { onPick = null, reveal = false, picked = null, autoplay = true, controls = true, exam = false } = {}) {
  const st = stats[q.id];
  const head = el("div", { class: "qhead" },
    el("span", { class: "badge" }, "№ " + q.id),
    el("span", { class: "badge " + (q.part === "B" ? "b-basic" : "b-spec") }, PART[q.part]),
    el("span", { class: "badge" }, q.pts + " puan"),
    q.rev ? el("span", { class: "badge b-rev" }, "Doğrulamada") : null,
    !exam && st ? el("span", { class: "badge " + (st[2] ? "b-ok" : "b-bad") }, st[2] ? "✓ bildin" : "✗ yanlış") : null,
    !exam ? el("button", { class: "star" + (favs.has(q.id) ? " on" : ""), "aria-label": "Yıldızla",
      onclick: e => { toggleFav(q.id); e.currentTarget.classList.toggle("on"); } }, "★") : null);
  const opts = el("div", { class: "opts " + q.t });
  const choices = q.t === "yn"
    ? [["Y", "Evet", "Yes · Tak"], ["N", "Hayır", "No · Nie"]]
    : q.o.map((t, i) => ["ABC"[i], "ABC"[i], t]);
  for (const [val, big, small] of choices) {
    const b = el("button", { class: "opt", "data-v": val }, el("b", {}, big), el("span", {}, small));
    if (onPick) b.addEventListener("click", () => onPick(val, opts, b));
    else b.disabled = true;
    opts.append(b);
  }
  const card = el("article", { class: "card" }, head, mediaEl(q, { autoplay, controls }),
    el("div", { class: "qtext" }, q.q), S.showPL || q.fix ? el("div", { class: "qpl" }, q.pl) : null,
    q.fix ? el("div", { class: "qnote" }, "Resmi dosyadaki İngilizce çeviri hatalı olduğu için bu soru Lehçe orijinalinden çevrildi.") : null,
    opts);
  if (reveal) markOpts(opts, q, picked);
  return card;
}
function markOpts(opts, q, picked) {
  for (const b of opts.children) {
    b.disabled = true;
    b.classList.remove("sel");
    if (b.dataset.v === q.ans) b.classList.add("ok");
    else if (b.dataset.v === picked) b.classList.add("bad");
  }
  opts.classList.add("done");
}

function openZoom(src) { const z = $("#zoom"); z.querySelector("img").src = src; z.hidden = false; }
$("#zoom").addEventListener("click", () => { $("#zoom").hidden = true; });
function openSheet(node) {
  const sh = $("#sheet"); const c = sh.querySelector(".sheet-content");
  c.replaceChildren(node); sh.hidden = false; sh.querySelector(".sheet-body").scrollTop = 0;
}
function closeSheet() { const sh = $("#sheet"); sh.hidden = true; sh.querySelector(".sheet-content").replaceChildren(); }
$("#sheet .sheet-close").addEventListener("click", closeSheet);
$("#sheet").addEventListener("click", e => { if (e.target.id === "sheet") closeSheet(); });
function showQuestionSheet(q, picked = null) {
  openSheet(cardEl(q, { reveal: true, picked }));
  say(answerSpeech(q));
}

/* ================= Sekmeler ================= */
const TITLES = { study: "Çalış", scan: "Kamera ile tara", exam: "Deneme sınavı", settings: "Ayarlar" };
let view = "study";
function setView(v) {
  if (view === "scan" && v !== "scan") stopScan();
  if (view === "exam" && v !== "exam") pauseExamMedia();
  view = v;
  for (const b of document.querySelectorAll("#tabs button")) b.classList.toggle("active", b.dataset.view === v);
  for (const s of document.querySelectorAll(".view")) s.hidden = s.id !== "view-" + v;
  $("#title").textContent = TITLES[v];
  for (const vid of document.querySelectorAll(".view[hidden] video")) { try { vid.pause(); } catch (e) {} }
  window.scrollTo(0, 0);
  updateTopInfo();
  if (v === "settings") renderSettingsInfo();
  if (v === "exam" && !exam) renderExamStart();
}
document.querySelectorAll("#tabs button").forEach(b => b.addEventListener("click", () => setView(b.dataset.view)));
function updateTopInfo() {
  const seen = Object.keys(stats).length;
  const right = Object.values(stats).filter(s => s[2]).length;
  $("#topInfo").textContent = Q.length ? `${right} doğru · ${seen}/${Q.length} görüldü` : "";
}

/* ================= ÇALIŞ ================= */
let studyList = [], studyPos = 0, studyAnswered = false;
function buildStudyList(keepId) {
  const f = S.filter, raw = $("#fSearch").value.trim(), s = norm(raw);
  let L = Q.filter(q => {
    switch (f) {
      case "B": return q.part === "B";
      case "S": return q.part === "S";
      case "new": return !stats[q.id];
      case "wrong": return stats[q.id] && !stats[q.id][2];
      case "fav": return favs.has(q.id);
      case "video": return q.mt === "v";
      case "photo": return q.mt === "p";
      case "nomedia": return !q.m;
      case "rev": return !!q.rev;
      default: return true;
    }
  });
  if (/^\d+$/.test(raw)) {
    const exact = L.filter(q => q.id === +raw);
    L = exact.length ? exact : L.filter(q => String(q.id).startsWith(raw));
  } else if (s) {
    const words = s.split(" ");
    L = L.filter(q => words.every(w => q._n.includes(w)));
  }
  if (S.order === "rnd") shuffle(L);
  studyList = L;
  const idx = keepId != null ? L.findIndex(q => q.id === keepId) : -1;
  studyPos = idx >= 0 ? idx : 0;
}
function renderStudy() {
  const box = $("#studyCard");
  box.replaceChildren();
  studyAnswered = false;
  $("#fOrder").textContent = S.order === "rnd" ? "Karışık" : "Sıralı";
  if (!studyList.length) {
    $("#studyMeta").textContent = "";
    box.append(el("div", { class: "empty" }, S.filter === "wrong" ? "Yanlış yaptığın soru yok. 👍" :
      S.filter === "fav" ? "Henüz yıldızladığın soru yok. Kartın sağ üstündeki ★ ile ekleyebilirsin." : "Bu filtrede soru bulunamadı."));
    $("#revealBtn").disabled = $("#prevBtn").disabled = $("#nextBtn").disabled = true;
    return;
  }
  $("#revealBtn").disabled = false;
  $("#prevBtn").disabled = studyPos === 0;
  $("#nextBtn").disabled = studyPos >= studyList.length - 1;
  const q = studyList[studyPos];
  store.set("studyId", q.id);
  $("#studyMeta").textContent = `${studyPos + 1} / ${studyList.length}`;
  $("#revealBtn").textContent = "Cevabı göster";
  const card = cardEl(q, {
    onPick: (v, opts) => {
      if (studyAnswered) return;
      studyAnswered = true;
      const ok = v === q.ans;
      record(q.id, ok);
      markOpts(opts, q, v);
      say(resultSpeech(q, ok));
      $("#revealBtn").textContent = "Tekrar söyle";
      updateTopInfo();
      if (ok && S.autoNext) setTimeout(() => { if (studyList[studyPos] === q) moveStudy(1); }, 1300);
    },
  });
  box.append(card);
}
function moveStudy(d) {
  const n = studyPos + d;
  if (n < 0 || n >= studyList.length) return;
  studyPos = n; renderStudy(); window.scrollTo(0, 0);
}
$("#prevBtn").addEventListener("click", () => moveStudy(-1));
$("#nextBtn").addEventListener("click", () => moveStudy(1));
$("#revealBtn").addEventListener("click", () => {
  const q = studyList[studyPos]; if (!q) return;
  if (!studyAnswered) {
    studyAnswered = true;
    markOpts($("#studyCard .opts"), q, null);
    $("#revealBtn").textContent = "Tekrar söyle";
  }
  say(answerSpeech(q));
});
$("#fFilter").addEventListener("change", e => { S.filter = e.target.value; saveS(); buildStudyList(); renderStudy(); });
$("#fOrder").addEventListener("click", () => {
  S.order = S.order === "rnd" ? "seq" : "rnd"; saveS();
  const cur = studyList[studyPos]; buildStudyList(cur && cur.id); renderStudy();
});
let searchT = 0;
$("#fSearch").addEventListener("input", () => { clearTimeout(searchT); searchT = setTimeout(() => { buildStudyList(); renderStudy(); }, 250); });
// Kaydırarak soru değiştirme
(() => {
  let x0 = null, y0 = 0;
  const box = $("#studyCard");
  box.addEventListener("touchstart", e => { if (e.target.closest("video")) { x0 = null; return; } x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; }, { passive: true });
  box.addEventListener("touchend", e => {
    if (x0 == null) return;
    const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0;
    if (Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy) * 1.5) moveStudy(dx < 0 ? 1 : -1);
    x0 = null;
  }, { passive: true });
})();

/* ================= TARA (kamera + yazı tanıma) ================= */
let IX = null;
function buildIndex() {
  const docs = [], inv = new Map(), df = new Map();
  for (const q of Q) {
    const texts = [[q.q, ...(q.o || [])].join(" ")];
    if (q.q0) texts.push([q.q0, ...(q.o0 || [])].join(" "));   // resmi (hatalı) çeviri de ekranda görünebilir
    if (q.pl) texts.push(q.pl);
    for (const t of texts) {
      const toks = [...tokens(t)];
      if (toks.length < 2) continue;
      const d = docs.length;
      docs.push({ qid: q.id, toks, key: toks.slice().sort().join(" ") });
      for (const w of toks) {
        df.set(w, (df.get(w) || 0) + 1);
        let a = inv.get(w); if (!a) inv.set(w, a = []); a.push(d);
      }
    }
  }
  const N = docs.length, idf = new Map();
  for (const [w, n] of df) idf.set(w, Math.log(1 + N / n));   // nadir kelimeler daha değerli
  for (const d of docs) d.total = d.toks.reduce((s, w) => s + idf.get(w), 0);
  IX = { docs, inv, idf };
}
// Okunan yazıya en çok benzeyen soruyu bulur. Yazısı birebir aynı olan sorular birlikte döner.
function matchText(text) {
  if (!IX) buildIndex();
  const sc = new Map(); let known = 0;
  for (const w of tokens(text)) {
    const ids = IX.inv.get(w); if (!ids) continue;
    const wt = IX.idf.get(w); known += wt;
    for (const d of ids) sc.set(d, (sc.get(d) || 0) + wt);
  }
  if (!sc.size) return null;
  const ranked = [];
  for (const [d, s] of sc) {
    const doc = IX.docs[d], r = s / doc.total, p = s / known;
    ranked.push({ d, f: 2 * p * r / (p + r), cov: r });
  }
  ranked.sort((a, b) => b.f - a.f);
  const best = ranked[0], key = IX.docs[best.d].key;
  const group = new Set(ranked.filter(r => IX.docs[r.d].key === key).map(r => IX.docs[r.d].qid));
  const qs = [...group].map(id => byId.get(id)).sort((a, b) => a.id - b.id);
  const answers = new Set(qs.map(q => q.ans));
  let rival = 0;
  for (const r of ranked) {
    const qid = IX.docs[r.d].qid;
    if (group.has(qid)) continue;
    if (answers.size === 1 && byId.get(qid).ans === qs[0].ans) continue;   // aynı cevaplı benzer soru sorun değil
    rival = r.f; break;
  }
  return { qs, cov: best.cov, f: best.f, margin: best.f - rival, ambiguous: answers.size > 1 };
}

let ocrWorker = null, ocrLangLoaded = "", scanning = false, camStream = null, wakeLock = null;
let lastKey = "", lastSpoken = null;
const setScanStatus = t => { $("#scanStatus").textContent = t; };

function loadScript(src) {
  return new Promise((res, rej) => { const s = document.createElement("script"); s.src = src; s.onload = res; s.onerror = () => rej(new Error("İndirilemedi: " + src)); document.head.append(s); });
}
async function ensureOcr() {
  if (ocrWorker && ocrLangLoaded === S.ocr) return;
  if (!window.Tesseract) await loadScript("https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js");
  if (ocrWorker) { try { await ocrWorker.terminate(); } catch (e) {} ocrWorker = null; }
  setScanStatus("Yazı tanıma hazırlanıyor… (ilk seferde internet gerekir, birkaç saniye sürer)");
  ocrWorker = await Tesseract.createWorker(S.ocr);
  ocrLangLoaded = S.ocr;
}
// Kameradan ya da paylaşılan ekrandan bir kare alır; alan seçildiyse sadece o kısmı keser.
function grabFrame() {
  const v = $("#cam"), c = $("#grab");
  const vw = v.videoWidth, vh = v.videoHeight;
  const r = S.roi[scanSource] || { x: 0, y: 0, w: 1, h: 1 };
  const sx = r.x * vw, sy = r.y * vh, sw = Math.max(8, r.w * vw), sh = Math.max(8, r.h * vh);
  const screen = scanSource === "screen";
  // Ekran yazısı küçükse büyüt (Tesseract ~20 px boyunda harfleri iyi okur), kamerada küçült (hız için).
  const scale = Math.min(screen ? 2 : 1, (screen ? 2400 : 1400) / Math.max(sw, sh));
  c.width = Math.round(sw * scale); c.height = Math.round(sh * scale);
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.filter = screen ? "grayscale(1)" : "grayscale(1) contrast(1.35)";
  ctx.drawImage(v, sx, sy, sw, sh, 0, 0, c.width, c.height);
  ctx.filter = "none";
  return c;
}

/* Okunacak alanı seçme: önizlemenin üstünde parmakla/fareyle dikdörtgen çizilir. */
let roiSelecting = false;
function setSelecting(on) {
  roiSelecting = on;
  $(".stage").classList.toggle("selecting", on);
  $("#roiBtn").textContent = on ? "✕ Vazgeç" : "▢ Alan seç";
}
function videoBox() {   // görüntünün, video kutusu içindeki yeri (object-fit: contain/cover)
  const v = $("#cam"), ew = v.clientWidth, eh = v.clientHeight, vw = v.videoWidth || 16, vh = v.videoHeight || 9;
  const s = scanSource === "screen" ? Math.min(ew / vw, eh / vh) : Math.max(ew / vw, eh / vh);
  return { s, ox: (ew - vw * s) / 2, oy: (eh - vh * s) / 2, vw, vh };
}
function drawRoi() {
  const box = $("#roiBox"), r = S.roi[scanSource];
  $("#roiClear").hidden = !r;
  if (!r || !scanning) { box.hidden = true; return; }
  const b = videoBox();
  Object.assign(box.style, { left: b.ox + r.x * b.vw * b.s + "px", top: b.oy + r.y * b.vh * b.s + "px",
    width: r.w * b.vw * b.s + "px", height: r.h * b.vh * b.s + "px" });
  box.hidden = false;
}
(() => {
  const stage = $(".stage");
  let p0 = null;
  const toVideo = e => {
    const rect = $("#cam").getBoundingClientRect(), b = videoBox();
    const x = (e.clientX - rect.left - b.ox) / (b.vw * b.s), y = (e.clientY - rect.top - b.oy) / (b.vh * b.s);
    return { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) };
  };
  const rectOf = (a, b) => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) });
  stage.addEventListener("pointerdown", e => {
    if (!roiSelecting || e.target.closest("button")) return;
    p0 = toVideo(e); stage.setPointerCapture(e.pointerId); e.preventDefault();
  });
  stage.addEventListener("pointermove", e => {
    if (!p0) return;
    S.roi[scanSource] = rectOf(p0, toVideo(e)); drawRoi();
  });
  stage.addEventListener("pointerup", e => {
    if (!p0) return;
    const r = rectOf(p0, toVideo(e)); p0 = null;
    setSelecting(false);
    S.roi[scanSource] = r.w > 0.03 && r.h > 0.02 ? r : null;
    saveS(); drawRoi(); lastKey = "";
    setScanStatus(S.roi[scanSource] ? "Sadece seçilen alan okunuyor." : "Tüm görüntü okunuyor.");
  });
  $("#roiBtn").addEventListener("click", () => setSelecting(!roiSelecting));
  $("#roiClear").addEventListener("click", () => { S.roi[scanSource] = null; saveS(); drawRoi(); lastKey = ""; setScanStatus("Tüm görüntü okunuyor."); });
  window.addEventListener("resize", drawRoi);
})();
function flashBig(text) {
  const b = $("#bigAnswer"); b.textContent = text;
  b.classList.remove("flash"); void b.offsetWidth; b.classList.add("flash");
}
function showScanQuestion(q) {
  lastSpoken = q;
  flashBig(q.t === "yn" ? ansLabel(q).toUpperCase() : q.ans);
  const box = $("#scanResult");
  box.replaceChildren(cardEl(q, { reveal: true }));
  say(answerSpeech(q));
}
function showCandidates(qs) {
  lastSpoken = null;
  flashBig("?");
  const box = $("#scanResult");
  const grid = el("div", { class: "cands" });
  for (const q of qs) {
    const t = thumbUrl(q);
    const b = el("button", { class: "cand" },
      t ? el("img", { src: t, alt: "", loading: "lazy" }) : el("div", { class: "noimg" }, "Görsel yok"),
      el("span", { class: "tag" }, "№ " + q.id),
      el("span", { class: "ans" + (q.ans === "N" ? " no" : "") }, ansLabel(q)));
    b.addEventListener("click", () => showScanQuestion(q));
    grid.append(b);
  }
  box.replaceChildren(el("h3", {}, `Bu yazıyla ${qs.length} soru var — ekrandaki resme benzeyene dokun:`), grid);
  say([{ text: "Birden fazla soru var, resme bak.", lang: "tr" }]);
}
function handleOcr(text, ms) {
  if (S.debug) $("#ocrText").textContent = text;
  const m = matchText(text);
  const pct = m ? Math.round(m.cov * 100) : 0;
  const sure = m && m.cov >= S.th / 100 && (m.margin >= 0.06 || (m.cov >= 0.9 && m.margin >= 0.03));
  if (!sure) {
    setScanStatus(`Taranıyor… ${(ms / 1000).toFixed(1)} sn` + (m ? ` · en yakın %${pct}` : ""));
    return;
  }
  setScanStatus(`Bulundu (%${pct} okundu) · ${(ms / 1000).toFixed(1)} sn`);
  const key = m.qs.map(q => q.id).join(",");
  if (key === lastKey) return;
  lastKey = key;
  if (m.ambiguous) showCandidates(m.qs);
  else showScanQuestion(m.qs[0]);
}
async function scanLoop() {
  const v = $("#cam");
  while (scanning) {
    if (v.readyState >= 2 && v.videoWidth) {
      const t0 = performance.now();
      try {
        const { data } = await ocrWorker.recognize(grabFrame());
        if (!scanning) break;
        handleOcr(data.text || "", performance.now() - t0);
      } catch (e) { setScanStatus("Okuma hatası: " + e.message); await sleep(800); }
    }
    await sleep(80);
  }
}
async function requestWakeLock() { try { if (navigator.wakeLock) wakeLock = await navigator.wakeLock.request("screen"); } catch (e) {} }
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && scanning) requestWakeLock(); });
let scanSource = "cam";   // "cam" = telefon kamerası, "screen" = bilgisayarda paylaşılan ekran
const canShareScreen = !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia);
async function startScan(source = "cam") {
  unlockAudio();
  const md = navigator.mediaDevices;
  try {
    if (source === "screen") {
      if (!canShareScreen) { setScanStatus("Bu tarayıcı ekran paylaşamıyor. Bilgisayarda Chrome veya Edge kullan."); return; }
      setScanStatus("Sorunun görüneceği pencereyi, sekmeyi ya da ekranı seç…");
      // Chrome/Edge paylaşılan sekmeye/pencereye geçer; bu uygulamada kalalım ki alan seçilebilsin.
      const controller = window.CaptureController ? new CaptureController() : null;
      camStream = await md.getDisplayMedia(Object.assign({ video: { frameRate: { ideal: 5 } }, audio: false }, controller ? { controller } : {}));
      try { controller && controller.setFocusBehavior && controller.setFocusBehavior("no-focus-change"); } catch (e) {}
    } else {
      if (!md || !md.getUserMedia) { setScanStatus("Kamera bu sayfada açılamıyor. Sayfa https:// ile açılmalı (Safari)."); return; }
      camStream = await md.getUserMedia({
        video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
    }
  } catch (e) {
    setScanStatus(source === "screen" ? "Ekran paylaşılmadı: " + e.message
      : "Kamera açılamadı: " + e.message + ". Ayarlar › Safari › Kamera iznini kontrol et.");
    return;
  }
  scanSource = source;
  // Paylaşım tarayıcının kendi "Paylaşımı durdur" düğmesiyle bitirilirse taramayı da durdur.
  camStream.getVideoTracks()[0].addEventListener("ended", () => { if (scanning) stopScan(); });
  const v = $("#cam"); v.srcObject = camStream;
  // Görüntü henüz gelmediyse play() uzun süre bekleyebilir; en fazla 1.5 sn bekle, tarama döngüsü kareyi kendisi bekler.
  await Promise.race([v.play().catch(() => {}), sleep(1500)]);
  scanning = true; lastKey = "";
  const stage = $(".stage");
  stage.classList.add("running");
  stage.classList.toggle("screen", source === "screen");
  $("#roiTools").hidden = false;
  v.addEventListener("loadedmetadata", drawRoi, { once: true });
  drawRoi();
  // Ekran paylaşımında daha önce alan seçilmediyse hemen alan seçmeye başla (vazgeçilirse tüm ekran okunur).
  if (source === "screen" && !S.roi.screen) setSelecting(true);
  $("#scanBtn").textContent = "Durdur"; $("#scanBtn").classList.add("stop");
  $("#screenBtn").hidden = true;
  try { await ensureOcr(); } catch (e) { setScanStatus("Yazı tanıma yüklenemedi: " + e.message); stopScan(); return; }
  if (!scanning) return;
  setScanStatus(source === "screen"
    ? "Paylaşılan ekran taranıyor… Başka yazılar karışıyorsa \"Alan seç\" ile sadece soruyu çerçevele."
    : "Taranıyor…");
  if (source === "cam") requestWakeLock();
  scanLoop();
}
function stopScan() {
  scanning = false;
  if (camStream) camStream.getTracks().forEach(t => t.stop());
  camStream = null;
  try { wakeLock && wakeLock.release(); } catch (e) {}
  wakeLock = null;
  setSelecting(false);
  const stage = $(".stage");
  stage.classList.remove("running");
  $("#cam").srcObject = null;
  $("#roiTools").hidden = true; $("#roiBox").hidden = true;
  $("#scanBtn").textContent = "Kamerayı aç"; $("#scanBtn").classList.remove("stop");
  $("#screenBtn").hidden = !canShareScreen;
  if (view === "scan") setScanStatus("Durduruldu.");
}
$("#screenBtn").hidden = !canShareScreen;
if (canShareScreen) {
  $("#camHint").innerHTML = "Telefonda: kamerayı sorunun yazısına tut.<br>Bilgisayarda: <b>Ekranı paylaş</b>'a bas, sorunun olduğu pencereyi seç.";
}
$("#scanBtn").addEventListener("click", () => scanning ? stopScan() : startScan("cam"));
$("#screenBtn").addEventListener("click", () => startScan("screen"));
/* Ses butonları: yazısı değiştirilebilen, basınca okunan sözler (cihazda saklanır) */
let soundEditing = false;
function renderSounds() {
  const list = $("#soundList");
  list.classList.toggle("editing", soundEditing);
  $("#soundEdit").textContent = soundEditing ? "Bitti" : "Düzenle";
  list.replaceChildren(...S.sounds.map((text, i) => {
    if (!soundEditing) return el("button", { class: "sbtn", type: "button", onclick: () => sayUser(text) }, text);
    const inp = el("input", { type: "text", maxlength: 200, "aria-label": "Buton yazısı" });
    inp.value = text;
    inp.addEventListener("input", () => { S.sounds[i] = inp.value; saveS(); });
    return el("div", { class: "srow" }, inp,
      el("button", { type: "button", "aria-label": "Butonu sil", onclick: () => { S.sounds.splice(i, 1); saveS(); renderSounds(); } }, "✕"));
  }));
}
$("#soundEdit").addEventListener("click", () => {
  soundEditing = !soundEditing;
  if (!soundEditing) { S.sounds = S.sounds.map(t => t.trim()).filter(Boolean); saveS(); }
  renderSounds();
});
$("#soundRead").addEventListener("click", () => sayUser($("#soundText").value));
$("#soundText").addEventListener("keydown", e => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); sayUser(e.target.value); } });
$("#soundAdd").addEventListener("click", () => {
  const t = $("#soundText").value.trim();
  if (!t) { $("#soundText").focus(); return; }
  S.sounds.push(t); saveS(); $("#soundText").value = ""; renderSounds();
});
S.sounds = S.sounds.filter(t => t.trim());
renderSounds();
$("#repeatBtn").addEventListener("click", () => { if (lastSpoken) say(answerSpeech(lastSpoken)); });

/* ================= SINAV ================= */
// Resmi sınav düzeni: 20 temel (10×3, 6×2, 4×1 puan) + 12 uzmanlık (6×3, 4×2, 2×1) = 74 puan, geçme 68.
const PLAN = [["B", 3, 10], ["B", 2, 6], ["B", 1, 4], ["S", 3, 6], ["S", 2, 4], ["S", 1, 2]];
const PASS = 68, T_BASIC = 35, T_SPEC = 50;
let exam = null, examTick = 0;
function renderExamStart() {
  clearInterval(examTick);
  const hist = store.get("exams", []);
  const box = $("#examBox");
  box.replaceChildren(...[
    el("div", { class: "panel" },
      el("h2", {}, "Gerçek sınav gibi dene"),
      el("ul", {},
        el("li", {}, "32 soru: 20 temel (Evet/Hayır) + 12 uzmanlık (A/B/C)"),
        el("li", {}, "Toplam 74 puan, geçmek için en az 68 puan"),
        el("li", {}, `Temel sorularda ${T_BASIC} sn, uzmanlık sorularında ${T_SPEC} sn süre`),
        el("li", {}, "Video bir kez oynar, geri dönülemez — gerçek sınavdaki gibi"),
        el("li", {}, S.examRev ? "Doğrulamadaki sorular da dahil" : "Doğrulamadaki sorular dahil değil (Ayarlar'dan açılabilir)")),
      el("button", { class: "bigbtn", onclick: startExam }, "Sınavı başlat")),
    hist.length ? el("div", { class: "panel history" }, el("h2", {}, "Önceki denemeler"),
      ...hist.slice(-8).reverse().map(h => el("div", {},
        el("span", {}, new Date(h.d).toLocaleString("tr-TR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })),
        el("b", { class: h.p >= PASS ? "pass" : "fail" }, `${h.p} / 74`)))) : null].filter(Boolean));
}
function startExam() {
  unlockAudio();
  const basic = [], spec = [];
  for (const [part, pts, n] of PLAN) {
    const pool = Q.filter(q => q.part === part && q.pts === pts && q.t === (part === "B" ? "yn" : "abc")
      && !q.mx && (S.examRev || !q.rev));
    (part === "B" ? basic : spec).push(...shuffle(pool.slice()).slice(0, n));
  }
  exam = { list: [...shuffle(basic), ...shuffle(spec)], i: 0, ans: [] };
  renderExamQ();
}
function pauseExamMedia() { document.querySelectorAll("#examBox video").forEach(v => { try { v.pause(); } catch (e) {} }); }
function renderExamQ() {
  clearInterval(examTick);
  const q = exam.list[exam.i];
  const isB = exam.i < 20;
  let sel = null;
  const limit = (isB ? T_BASIC : T_SPEC) * 1000;
  const bar = el("i");
  const timer = el("div", { class: "timer" }, bar);
  const nextBtn = el("button", { class: "bigbtn", disabled: true }, exam.i === exam.list.length - 1 ? "Bitir" : "Sonraki soru");
  const card = cardEl(q, { exam: true, controls: false, onPick: (v, opts, b) => {
    sel = v;
    for (const x of opts.children) x.classList.toggle("sel", x === b);
    nextBtn.disabled = false;
  } });
  const box = $("#examBox");
  box.replaceChildren(
    el("div", { class: "examhead" },
      el("span", {}, `${isB ? "Temel bölüm" : "Uzmanlık bölümü"} · Soru ${exam.i + 1}/${exam.list.length}`),
      el("button", { class: "chip", onclick: () => { if (confirm("Sınavı bitirmek istiyor musun?")) finishExam(true); } }, "Bitir")),
    timer, card, nextBtn);
  window.scrollTo(0, 0);
  const t0 = Date.now();
  const go = () => { clearInterval(examTick); pauseExamMedia(); exam.ans[exam.i] = sel; exam.i++; exam.i < exam.list.length ? renderExamQ() : finishExam(); };
  nextBtn.addEventListener("click", go);
  examTick = setInterval(() => {
    if (view !== "exam") return;
    const left = Math.max(0, limit - (Date.now() - t0));
    bar.style.transform = `scaleX(${left / limit})`;
    timer.classList.toggle("low", left < 8000);
    if (left <= 0) go();
  }, 200);
}
function finishExam(early) {
  clearInterval(examTick);
  pauseExamMedia();
  let pts = 0;
  const rows = exam.list.map((q, i) => {
    const a = exam.ans[i];
    const answered = i < exam.ans.length;
    const ok = a === q.ans;
    if (ok) pts += q.pts;
    if (answered) record(q.id, ok);
    return { q, a, ok, answered };
  });
  const hist = store.get("exams", []); hist.push({ d: Date.now(), p: pts }); store.set("exams", hist.slice(-50));
  const passed = pts >= PASS;
  say([{ text: passed ? `Tebrikler, geçtin. ${pts} puan.` : `Kaldın. ${pts} puan.`, lang: "tr" }]);
  const wrong = rows.filter(r => !r.ok);
  exam = null;
  $("#examBox").replaceChildren(
    el("div", { class: "panel" },
      el("div", { class: "score " + (passed ? "pass" : "fail") }, `${pts} / 74`),
      el("p", { style: "text-align:center" }, passed ? "Geçtin! 🎉" : `Geçmek için ${PASS} puan gerekiyor.` + (early ? " (Erken bitirildi)" : "")),
      el("p", { style: "text-align:center" }, `${rows.length - wrong.length} doğru, ${wrong.length} yanlış/boş`),
      el("button", { class: "bigbtn", onclick: startExam }, "Yeni sınav"),
      el("button", { class: "bigbtn ghost", onclick: renderExamStart }, "Kapat")),
    el("div", { class: "panel" }, el("h2", {}, "Sorular (dokunarak doğru cevabı gör)"),
      el("div", { class: "reslist" }, ...rows.map(r => el("button", { class: "resitem", onclick: () => showQuestionSheet(r.q, r.a) },
        el("span", { class: "dot " + (r.ok ? "ok" : r.a == null ? "none" : "bad") }, r.ok ? "✓" : r.a == null ? "–" : "✗"),
        el("span", { class: "t" }, `№${r.q.id} · ${r.q.q}`),
        el("b", {}, ansLabel(r.q)))))));
  updateTopInfo();
  window.scrollTo(0, 0);
}

/* ================= AYARLAR ================= */
function bindSettings() {
  const bind = (id, key, type = "checked", after) => {
    const e = $(id);
    e[type] = S[key];
    e.addEventListener(type === "checked" || e.tagName === "SELECT" ? "change" : "input", () => {
      S[key] = type === "checked" ? e.checked : (e.type === "range" ? +e.value : e.value);
      saveS(); after && after();
    });
  };
  const rateTxt = () => { $("#sRateVal").textContent = S.rate.toFixed(1) + "×"; };
  const thTxt = () => { $("#sThVal").textContent = "%" + S.th; };
  bind("#sVoice", "voice");
  renderVoiceInfo();
  bind("#sRate", "rate", "value", rateTxt); rateTxt();
  bind("#sPL", "showPL", "checked", () => renderStudy());
  bind("#sAuto", "autoNext");
  bind("#sExamRev", "examRev", "checked", () => { if (!exam) renderExamStart(); });
  bind("#sOcr", "ocr", "value");
  bind("#sTh", "th", "value", thTxt); thTxt();
  bind("#sDebug", "debug", "checked", () => { $("#ocrText").hidden = !S.debug; });
  $("#ocrText").hidden = !S.debug;
  $("#testVoice").addEventListener("click", () => {
    say([...answerSpeech({ t: "yn", ans: "Y" }), ...answerSpeech({ t: "abc", ans: "A" })]);
  });
  $("#resetStats").addEventListener("click", () => {
    if (!confirm("Tüm ilerleme, yıldızlar ve sınav geçmişi silinsin mi?")) return;
    stats = {}; favs = new Set(); store.set("stats", stats); store.set("favs", []); store.set("exams", []);
    renderSettingsInfo(); updateTopInfo(); buildStudyList(); renderStudy();
  });
  $("#dlAll").addEventListener("click", downloadAll);
  $("#dlClear").addEventListener("click", async () => {
    if (!confirm("Telefona indirilen fotoğraf ve videolar silinsin mi? (İlerlemen silinmez)")) return;
    try { await caches.delete("media-v1"); } catch (e) {}
    renderSettingsInfo();
  });
}
async function renderSettingsInfo() {
  const seen = Object.keys(stats).length, vals = Object.values(stats);
  const right = vals.filter(s => s[2]).length, wrongNow = vals.filter(s => !s[2]).length;
  $("#progInfo").textContent = `${Q.length} sorudan ${seen} tanesini gördün. Şu an ${right} doğru, ${wrongNow} yanlış. ${favs.size} yıldızlı soru.`;
  const mb = DATA && DATA.mediaBytes ? Math.round(DATA.mediaBytes / 1e6) : 0;
  let have = 0;
  try { const c = await caches.open("media-v1"); have = (await c.keys()).length; } catch (e) {}
  const total = DATA && DATA.mediaFiles ? DATA.mediaFiles.length : 0;
  $("#offInfo").textContent = `Açtığın fotoğraf ve videolar telefona kaydedilir (şu an ${have}/${total} dosya). Hepsini indirmek yaklaşık ${mb} MB tutar, Wi-Fi önerilir.`;
}
let dlRunning = false;
async function downloadAll() {
  if (dlRunning || !DATA) return;
  if (!("caches" in window)) { $("#dlProg").textContent = "Bu tarayıcı indirmeyi desteklemiyor."; return; }
  dlRunning = true; $("#dlAll").disabled = true;
  const cache = await caches.open("media-v1");
  const have = new Set((await cache.keys()).map(r => new URL(r.url).pathname.split("/").pop()));
  const todo = DATA.mediaFiles.filter(f => !have.has(f));
  let done = DATA.mediaFiles.length - todo.length, fail = 0, i = 0;
  const total = DATA.mediaFiles.length;
  const upd = () => { $("#dlProg").textContent = `İndiriliyor: ${done}/${total}` + (fail ? ` · ${fail} hata` : ""); };
  upd();
  async function worker() {
    while (i < todo.length) {
      const f = todo[i++];
      const url = new URL("media/" + f, location.href).href;
      try { const r = await fetch(url, { cache: "no-store" }); if (r.ok) { await cache.put(url, r); done++; } else fail++; }
      catch (e) { fail++; }
      upd();
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()]);
  $("#dlProg").textContent = fail ? `Bitti, ${fail} dosya indirilemedi. Tekrar basarak eksikleri indirebilirsin.` : "Tamam! Artık internetsiz de çalışır.";
  dlRunning = false; $("#dlAll").disabled = false;
  renderSettingsInfo();
}

/* ================= Başlangıç ================= */
async function init() {
  try {
    const r = await fetch("data/questions.json");
    DATA = await r.json();
  } catch (e) {
    $("#loading").textContent = "Sorular yüklenemedi. İnternet bağlantını kontrol et.";
    return;
  }
  Q = DATA.q;
  for (const q of Q) { byId.set(q.id, q); q._n = norm([q.q, q.q0, q.pl, ...(q.o || [])].join(" ")); }
  $("#fFilter").value = S.filter;
  bindSettings();
  buildStudyList(store.get("studyId", null));
  renderStudy();
  updateTopInfo();
  $("#loading").remove();
  if ("serviceWorker" in navigator && location.protocol !== "file:") {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
}
init();
