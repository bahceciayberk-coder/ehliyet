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
const wordsOf = s => norm(s).split(" ").filter(w => w.length >= 3 || /^\d+$/.test(w));
const tokens = s => new Set(wordsOf(s));
// Art arda gelen üçer kelime, cümle sonu işaretiyle: "from the left", "the left ?". Cümle başı da ayırt ettiği için büyük
// harfli hali de eklenir ("Are you allowed"). Arada "|" ya da okunamayan bir işaret varsa art arda sayılmaz.
function runsOf(s) {
  const out = new Set(); let last = [];
  for (const raw of String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ł/g, "l").replace(/Ł/g, "L").split(/\s+/)) {
    const parts = raw.match(/[A-Za-z0-9]+|[?.!]/g);
    if (!parts) { last = []; continue; }
    for (const w of parts) {
      last = [...last.slice(-2), w];
      if (last.length === 3) out.add(last.join(" ")).add(last.join(" ").toLowerCase());
    }
  }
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
  if (view === "scan" && v !== "scan") { setTyping(false); stopScan(); }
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
  const docs = [], inv = new Map(), df = new Map(), byKey = new Map(), byRun = new Map();
  const add = (map, k, d) => { const a = map.get(k); if (a) a.push(d); else map.set(k, [d]); };
  for (const q of Q) {
    const texts = [[q.q, ...(q.o || [])].join(" ")];
    if (q.q0) texts.push([q.q0, ...(q.o0 || [])].join(" "));   // resmi (hatalı) çeviri de ekranda görünebilir
    if (q.pl) texts.push(q.pl);
    if (q.o) texts.push(q.q);   // alan sadece soru cümlesine çizildiyse şıklar okunmaz
    for (const t of texts) {
      const toks = [...tokens(t)];
      if (toks.length < 2) continue;
      const d = docs.length, key = norm(t), part = !!q.o && t === q.q;
      docs.push({ qid: q.id, toks, key, pl: t === q.pl, runs: runsOf(t) });
      if (!byKey.has(key)) byKey.set(key, new Set());
      byKey.get(key).add(q.id);
      for (const w of toks) {
        if (!part) df.set(w, (df.get(w) || 0) + 1);
        add(inv, w, d);
      }
      for (const r of docs[d].runs) add(byRun, r, d);
    }
  }
  const N = docs.length, idf = new Map();
  for (const [w, n] of df) idf.set(w, Math.log(1 + N / n));   // nadir kelimeler daha değerli
  for (const d of docs) d.total = d.toks.reduce((s, w) => s + idf.get(w), 0);
  IX = { docs, inv, idf, byKey, byRun };
}
// Okunan yazıya en çok benzeyen soruyu ve ona en yakın diğer soruları (near) bulur. Yazısı birebir aynı olan sorular
// birlikte döner. hits: sorunun üçlü kelimelerinden kaçı bu yazıda geçiyor.
function matchText(text) {
  if (!IX) buildIndex();
  const sc = new Map(), runs = runsOf(text); let known = 0;
  for (const w of tokens(text)) {
    const ids = IX.inv.get(w); if (!ids) continue;
    const wt = IX.idf.get(w); known += wt;
    for (const d of ids) sc.set(d, (sc.get(d) || 0) + wt);
  }
  if (!sc.size) return null;
  let ranked = [];
  for (const [d, s] of sc) {
    const doc = IX.docs[d], r = s / doc.total, p = s / known;
    ranked.push({ doc, f: 2 * p * r / (p + r), cov: r });
  }
  ranked.sort((a, b) => b.f - a.f);
  // Puanı yakın sorularda kelimelerin sırası karar verir: "turn left … from the right" / "turn right … from the left"
  const close = ranked.filter(r => r.f >= ranked[0].f - 0.15);
  for (const r of close) r.hits = hits(r.doc, runs);
  ranked = [...close.sort((a, b) => b.hits - a.hits || b.f - a.f), ...ranked.slice(close.length)];
  const near = groupsOf(ranked, 4);
  return { ...near[0], near, ...ranked[0], runs };
}
// Sıralanmış sorulardan ilk max satır; yazısı birebir aynı olan sorular tek satırda.
function groupsOf(ranked, max) {
  const near = [], used = new Set();
  for (const { doc } of ranked) {
    if (used.has(doc.qid)) continue;
    const ids = [...IX.byKey.get(doc.key)].filter(id => !used.has(id));
    ids.forEach(id => used.add(id));
    const qs = ids.map(id => byId.get(id)).sort((a, b) => a.id - b.id);
    near.push({ qs, pl: doc.pl, ambiguous: new Set(qs.map(q => q.ans)).size > 1 });
    if (near.length === max) break;
  }
  return near;
}
function hits(doc, runs) { let n = 0; for (const r of doc.runs) if (runs.has(r)) n++; return n; }
/* Cevap söylenecek kadar emin miyiz? Cevabı farklı hiçbir soru, son fotoğrafta (runs) okunanlara bu kadar uymamalı.
   "… from the right?" ve "… from the left?" diye biten iki sorunun son kelimesi parlamanın altındaysa ikisi de aynı
   derecede uyar; o zaman cevap söylenmez, sonraki fotoğraf beklenir. */
function isSure(m, runs) {
  const best = m && m.cov >= S.th / 100 ? hits(m.doc, runs) : 0;
  if (!best) return false;
  const ids = new Set(m.qs.map(q => q.id)), n = new Map();
  for (const r of runs) for (const d of IX.byRun.get(r) || []) {
    n.set(d, (n.get(d) || 0) + 1);
    const { qid } = IX.docs[d];
    if (n.get(d) >= best && !ids.has(qid) && (m.ambiguous || byId.get(qid).ans !== m.qs[0].ans)) return false;
  }
  return true;
}

/* Tek fotoğraf yetmezse (ışık parlaması) son fotoğraflarda okunanlar birleştirilir. Önceki sorunun kelimeleri yeni soruya
   karışmasın diye: soru bulununca saklananlar silinir, ekranda duran soruya uyan fotoğraf saklanmaz, başka bir soruya daha
   çok uyan fotoğraf katılmaz ve emin olmak için son fotoğrafa bakılır. */
const PHOTOS = 4, PHOTO_MS = 8000;
let photos = [];   // tek başına yetmeyen son fotoğraflar, eskiden yeniye: { text, runs, hits, t }
function joinPhotos(photo, m) {
  photos = photos.filter(p => photo.t - p.t < PHOTO_MS).slice(1 - PHOTOS);
  let used = [photo], sure = false;
  for (const p of photos.slice().reverse()) {
    const all = [...used, p], j = matchText(all.map(x => x.text).join(" | "));
    if (!all.every(x => hits(j.doc, x.runs) >= x.hits)) continue;
    used = all; m = j; sure = isSure(j, photo.runs);
    if (sure) break;
  }
  photos.push(photo);
  return { m, sure };
}
function isShown(photo) {   // ekranda duran sorunun kötü çıkmış bir fotoğrafı mı?
  const g = result && result.groups[result.sel];
  return !!g && IX.docs.some(d => g.qs.some(q => q.id === d.qid) && hits(d, photo.runs) >= photo.hits);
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
// Kameradan ya da paylaşılan ekrandan okunacak parçayı alır ve büyütür: alan seçildiyse o alan, seçilmediyse ekranda
// görünen kısım. Ölçüm: alan seçiliyken 2 kat, tüm görüntüde ~1.3 kat yeterli; fazlası sadece yavaşlatıyor. Bulanık
// görüntüde ise büyütmek zarar veriyor; bu yüzden kamerada okuma tutmadıkça bir büyütülmüş, bir küçültülmüş denenir.
let shrink = false;
function grabFrame() {
  const v = $("#cam"), c = $("#grab"), screen = scanSource === "screen";
  const r = S.roi[scanSource] || visibleRect();
  const sx = r.x * v.videoWidth, sy = r.y * v.videoHeight, sw = Math.max(8, r.w * v.videoWidth), sh = Math.max(8, r.h * v.videoHeight);
  const [maxZoom, maxW, maxPx] = screen ? [2, 2400, 3.3e6] : [shrink ? 0.75 : 2, 1920, 1.9e6];
  const scale = Math.min(maxZoom, maxW / sw, Math.sqrt(maxPx / (sw * sh)));
  c.width = Math.round(sw * scale); c.height = Math.round(sh * scale);
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(v, sx, sy, sw, sh, 0, 0, c.width, c.height);
  return c;
}
// Görüntünün ekranda görünen kısmı (kamera önizlemesi üstten ve alttan ya da yanlardan kırpılır).
function visibleRect() {
  const v = $("#cam"), b = videoBox();
  if (!v.clientWidth) return { x: 0, y: 0, w: 1, h: 1 };
  const x = Math.max(0, -b.ox / (b.vw * b.s)), y = Math.max(0, -b.oy / (b.vh * b.s));
  return { x, y, w: 1 - 2 * x, h: 1 - 2 * y };
}
// Yazı tanıyıcıya PNG yerine ham gri görüntü (PGM) verilir; sıkıştırma beklenmediği için daha hızlıdır.
function grayImage(c) {
  const w = c.width, h = c.height, d = c.getContext("2d").getImageData(0, 0, w, h).data;
  const head = new TextEncoder().encode(`P5\n${w} ${h}\n255\n`), out = new Uint8Array(head.length + w * h);
  out.set(head);
  for (let i = 0, p = head.length; p < out.length; i += 4) out[p++] = (d[i] * 77 + d[i + 1] * 151 + d[i + 2] * 28) >> 8;
  return new Blob([out]);
}

// Okunan kelimeleri satır satır yazıya çevirir. Aynı satırda iki kelimenin arası normalden açıksa (aradaki kelime parlamada
// kalmıştır ya da yan yana iki ayrı yazıdır) araya "|" koyar ki o iki kelime bitişik sanılmasın.
function ocrText(data) {
  return data.lines.map(l => l.words.map((w, i) => {
    const p = l.words[i - 1]; if (!p) return w.text;
    const letter = (w.bbox.x1 - w.bbox.x0 + p.bbox.x1 - p.bbox.x0) / (w.text.length + p.text.length);
    return (w.bbox.x0 - p.bbox.x1 > GAP * letter ? "| " : "") + w.text;
  }).join(" ")).join("\n");
}
const GAP = 2.5;   // harf genişliği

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
  $("#roiClear").hidden = !r || !scanning;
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
    setScanStatus(S.roi[scanSource] ? "Sadece seçilen alan okunuyor, büyütülerek." : "Tüm görüntü okunuyor.");
  });
  $("#roiBtn").addEventListener("click", () => setSelecting(!roiSelecting));
  $("#roiClear").addEventListener("click", () => { S.roi[scanSource] = null; saveS(); drawRoi(); lastKey = ""; setScanStatus("Tüm görüntü okunuyor."); });
  new ResizeObserver(drawRoi).observe($("#cam"));   // görüntünün boyu değişince çerçeve de yerine otursun
})();
function flashBig(text) {
  const b = $("#bigAnswer"); b.textContent = text;
  b.classList.remove("flash"); void b.offsetWidth; b.classList.add("flash");
}
/* Tarama sonucu. groups: en yakın sorular (yazısı aynı olanlar tek satır), sel: seçili satır (-1: emin değil),
   q: gösterilen soru (yazısı aynı, cevabı farklı sorularda resim seçilene kadar null), picked: insan dokunarak seçti,
   passed: yazarak seçerken görüp geçtiği sorular; kamera emin değilse bunları yeniden önermez, words: o sırada yazdıkları */
const listed = f => [...result.groups, ...(result.passed || [])].some(g => g.qs.some(f));
let result = null, strayReads = 0, rivalKey = "", unsure = [];   // unsure: art arda emin olunamayan okumalar
const NEAR_MIN = 0.33;   // ölçüm: alakasız yazılar (menü, haber, klavye) en çok 0.31 alıyor

function showResult() {
  const { groups, sel, q, words } = result, g = groups[sel], askPicture = g && !q;
  lastSpoken = q;
  flashBig(q ? (q.t === "yn" ? ansLabel(q).toUpperCase() : q.ans) : "?");
  const list = title => [el("h3", {}, title),   // resim seçtirilirken o satır listede tekrarlanmaz
    el("div", { class: "near" }, nearRows(groups, pickResult, { sel, shown: q, words }).filter((r, i) => !askPicture || i !== sel))];
  $("#scanResult").replaceChildren(...(
    !g ? [...list("Emin değilim, doğrusuna dokun:"), el("button", { class: "wide typeopen", type: "button", onclick: () => setTyping(true) }, "Listede yok, soruyu yaz")]
    : askPicture ? [el("h3", {}, g.qs[0].o ? `Aynı cümleyle ${g.qs.length} soru var. ${scanning ? "Şıkları da göster ya da ekrandaki" : "Ekrandaki"} şıkka dokun:`
        : `Bu yazıyla ${g.qs.length} soru var — ekrandaki resme benzeyene dokun:`), pictureGrid(g.qs),
        ...list("Soru bunlardan biri değilse:")]
    : [...list("Soru yanlışsa doğrusuna dokun:"), cardEl(q, { reveal: true })]));
  if (q) say(answerSpeech(q));
  else if (askPicture) say([{ text: "Birden fazla soru var, " + (!g.qs[0].o ? "resme bak." : scanning ? "şıkları da göster." : "şıkka bak."), lang: "tr" }]);
}
function pickResult(sel, q) {
  Object.assign(result, { sel, q, picked: true });
  showResult();
}
// Benzer soruların satırları: resim, cümle, cevap. sel: seçili satır, shown: o satırda gösterilen soru, words: yazarak arandıysa
// yazılanlar. Sarı olanlar yazarak aramada yazılan kelimeler, kameranın listesinde ise soruların birbirinden farklı kelimeleridir.
function nearRows(groups, onPick, { sel = -1, shown = null, words = "" } = {}) {
  const text = g => g.pl ? g.qs[0].pl : g.qs[0].q;
  return groups.map((g, i) => {
    const selected = i === sel, q = selected && shown || g.qs[0], t = thumbUrl(q), other = groups[i ? 0 : 1];
    const option = q.t === "abc" && !g.ambiguous ? q.o["ABC".indexOf(q.ans)] : "";
    return el("button", { class: "nrow" + (selected ? " sel" : ""), type: "button", onclick: () => onPick(i, g.ambiguous ? null : q) },
      t ? el("img", { src: t, alt: "" }) : el("span", { class: "nimg" }, "Görsel yok"),
      el("span", { class: "ntext" }, words ? markTyped(text(g), words) : diffText(text(g), other ? text(other) : ""),
        option ? el("small", {}, q.ans + ". ", words ? markTyped(option, words) : option) : null),
      g.ambiguous ? el("span", { class: "ans pick" }, g.qs[0].o ? "Şıkka bak" : selected ? "Resmi değiştir" : "Resim seç")
        : el("span", { class: "ans" + (q.ans === "N" ? " no" : "") }, ansLabel(q)));
  });
}
// Birbirine çok benzeyen sorularda farklı olan kelimeleri işaretler; sorular zaten bambaşkaysa işaretlemez.
// Kelime sırasına bakar: "right of way … from the left" ile "right of way … from the right" farkı böyle bulunur.
function diffText(text, other) {
  const words = text.split(/\s+/), a = words.map(norm), b = other.split(/\s+/).map(norm), marked = new Set();
  const same = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));   // ortak kelime sayısı (LCS)
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--)
    same[i][j] = a[i] === b[j] ? same[i + 1][j + 1] + 1 : Math.max(same[i + 1][j], same[i][j + 1]);
  for (let i = 0, j = 0; i < a.length;) {
    if (j < b.length && a[i] === b[j]) { i++; j++; }
    else if (j < b.length && same[i][j + 1] >= same[i + 1][j]) j++;
    else marked.add(i++);
  }
  return marked.size > 5 ? text : words.flatMap((w, i) => [i ? " " : "", marked.has(i) ? el("mark", {}, w) : w]);
}
function pictureGrid(qs) {
  return el("div", { class: "cands" }, qs.map(q => {
    const t = thumbUrl(q);
    return el("button", { class: "cand", onclick: () => pickResult(result.sel, q) },
      t ? el("img", { src: t, alt: "", loading: "lazy" }) : q.o ? null : el("div", { class: "noimg" }, "Görsel yok"),
      q.o ? el("span", { class: "copt" }, q.o["ABC".indexOf(q.ans)]) : null,
      el("span", { class: "tag" }, "№ " + q.id),
      el("span", { class: "ans" + (q.ans === "N" ? " no" : "") }, ansLabel(q)));
  }));
}
function handleOcr(text, ms) {
  if (S.debug) $("#ocrText").textContent = text;
  let m = matchText(text), sure = isSure(m, m && m.runs);
  shrink = !sure && !shrink && scanSource === "cam";   // tuttuysa yine büyütülmüşe dön (küçük yazılı şıklar da okunsun)
  if (!sure && m && scanSource === "cam") {   // paylaşılan ekranda parlama olmaz
    const photo = { text, runs: m.runs, hits: m.hits, t: performance.now() };
    if (!isShown(photo)) ({ m, sure } = joinPhotos(photo, m));
    else if (photo.hits) {
      unsure = []; strayReads = 0; forgetLast();
      return setScanStatus(result.picked ? "Seçtiğin soru gösteriliyor." : "Bulundu, aynı soru okunuyor.");
    }
    else m = null;   // hiçbir sorudan iz yok: ekrandaki cevap kalsın, okunamadığı yazılsın
  }
  if (sure) photos = [];
  if (!sure) {
    unsure = [...unsure.slice(-1), m || { f: 0 }];
    if (unsure.length < 2) return;   // önce diğer büyüklük de denensin
    forgetLast();
    const top = unsure[0].f > unsure[1].f ? unsure[0] : unsure[1];
    if (top.f >= NEAR_MIN) {
      setScanStatus(`Okunan: %${Math.round(top.cov * 100)}.` + (scanSource === "cam" ? " Yazının tamamı görünsün, ışık parlıyorsa telefonu biraz kaydır." : ""));
      if (!typed.length) offerNear(top);   // yazarak aranırken liste değişmesin
    } else setScanStatus(S.roi[scanSource] ? "Seçilen alanda soru okunamıyor, istersen soruyu yaz." : scanSource === "screen"
      ? "Paylaşılan ekranda soru okunamıyor, istersen soruyu yaz." : "Soru okunamıyor: yaklaş, sabit tut ya da soruyu yaz.");
    return;
  }
  unsure = [];
  setScanStatus(`Bulundu (%${Math.round(m.cov * 100)} okundu) · ${(ms / 1000).toFixed(1)} sn`);
  strayReads = 0;
  const key = m.qs.map(q => q.id).join(",");
  if (key === lastKey) { rivalKey = ""; return; }
  if (result && result.picked) {   // elle seçilen soru, ancak başka bir soru art arda iki kez okunursa değişir
    const same = result.groups[result.sel].qs.includes(m.qs[0]);
    if (same && (result.q || m.ambiguous)) { lastKey = key; rivalKey = ""; return; }   // değilse şıklar okundu, hangi soru olduğu belli
    if (!same && key !== rivalKey) { rivalKey = key; return; }
  }
  lastKey = key; rivalKey = "";
  result = { groups: m.near, sel: 0, q: m.ambiguous ? null : m.qs[0], f: m.f };
  if ($("#typeText").value) setTyping(false);   // bilgisayarda yazarken okuma sürer: soru bulundu, yazılana gerek kalmadı
  showResult();
}
// Kameranın en son bulduğu soru artık ekranda değil. O sırada elle başka soru seçilmişse, eskisine dönülünce kamera onu yine
// gösterebilsin diye unutulur (seçerken görüp geçtiği bir soruysa unutulmaz, yeniden çıkmaz).
function forgetLast() {
  const last = parseInt(lastKey);
  if (result && result.picked && !listed(q => q.id === last)) lastKey = "";
}
// Emin olunamayan okumada en yakın 3 soruyu önerir. Liste parmağın altında oynamasın diye ancak daha iyi bir okumada
// ya da art arda 3 okuma ekrandakinden başka bir soruyu gösterince değişir.
function offerNear(m) {
  const groups = m.near.slice(0, 3);
  if (result) {
    const has = g => listed(q => q === g.qs[0]);
    strayReads = has(groups[0]) ? 0 : strayReads + 1;
    const better = result.sel < 0 && m.f > result.f + 0.02;
    if (better && groups.every(has)) { result.f = m.f; return; }
    if (!better && strayReads < 2) return;
  }
  strayReads = 0; lastKey = ""; rivalKey = "";
  result = { groups, sel: -1, q: null, f: m.f };
  showResult();
}

/* ---- Soruyu yaz: kamera okuyamayınca sorudan birkaç kelime yazılır, benzer sorulardan doğrusuna dokunulur ---- */
const typedWords = new Map();   // yazılan kelime → ona uyan soru kelimeleri ve ne kadar uydukları
// Aynı kelime 1, yarım bırakılmış kelime ("appr" → "approaching") 0.9. Böyle başlayan kelime yoksa harf hatası aranır.
function similarWords(w) {
  if (typedWords.has(w)) return typedWords.get(w);
  const out = new Map(), max = w.length < 4 ? 0 : w.length < 7 ? 1 : 2;
  for (const v of IX.inv.keys()) if (v.startsWith(w)) out.set(v, v === w ? 1 : 0.9);
  if (!out.size && max) for (const v of IX.inv.keys()) { const n = typos(w, v, max); if (n <= max) out.set(v, n > 1 ? 0.6 : 0.8); }
  typedWords.set(w, out);
  return out;
}
// Yazılan w, v kelimesinin başından kaç harf farklı (max'ı geçince aramayı bırakır). Yan yana iki harfi ters yazmak tek hatadır.
function typos(w, v, max) {
  const n = Math.min(v.length, w.length + max), rows = [Array.from({ length: n + 1 }, (_, j) => j)];
  for (let i = 1; i <= w.length; i++) {
    const p = rows[i - 1], c = rows[i] = [i];
    for (let j = 1; j <= n; j++) {
      c[j] = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (w[i - 1] === v[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && w[i - 1] === v[j - 2] && w[i - 2] === v[j - 1]) c[j] = Math.min(c[j], rows[i - 2][j - 2] + 1);
    }
    if (Math.min(...c) > max) return max + 1;
  }
  return Math.min(...rows[w.length]);
}
// Yazılan kelimelere en çok benzeyen sorular, en fazla 10 satır.
function findTyped(text) {
  if (!IX) buildIndex();
  const words = wordsOf(text).filter(w => similarWords(w).size), weight = new Map(), score = new Map();
  for (const w of new Set(words)) {
    const found = new Map();
    for (const [v, s] of similarWords(w)) for (const d of IX.inv.get(v)) if (!(found.get(d) >= s)) found.set(d, s);
    weight.set(w, Math.log(1 + IX.docs.length / found.size));   // az soruda geçen kelime daha değerli
    for (const [d, s] of found) score.set(d, (score.get(d) || 0) + weight.get(w) * s);
  }
  const order = (a, b) => b.s - a.s || a.doc.toks.length - b.doc.toks.length;   // eşitlikte kısa soru önce
  const ranked = [...score].map(([d, s]) => ({ doc: IX.docs[d], s })).sort(order);
  // Sorunun hem İngilizcesi hem Lehçesi aranır ama liste, yazılana daha çok uyan tek dilde olur.
  const best = pl => { const r = ranked.find(r => r.doc.pl === pl); return r ? r.s : 0; }, pl = best(true) > best(false);
  const rows = ranked.filter(r => r.doc.pl === pl), top = rows.slice(0, 60);
  for (const r of top) {   // yazıldığı sırada ve birbirine yakın geçen kelimeler öne geçirir: "from right"
    const a = r.doc.key.split(" ");
    for (let i = 1; i < words.length; i++) {
      const first = similarWords(words[i - 1]), then = similarWords(words[i]);
      if (a.some((x, j) => first.has(x) && a.slice(j + 1, j + 4).some(y => then.has(y)))) r.s += 0.25 * Math.min(weight.get(words[i - 1]), weight.get(words[i]));
    }
  }
  return groupsOf([...top.sort(order), ...rows.slice(60)], 10);
}
// Yazılan her kelimenin text içinde uyduğu yeri sarı yapar: aynısı varsa onu, yoksa devamını ("appr" → "approaching"), o da
// yoksa harf hatasıyla uyanı. "to", "of" gibi kısa kelimeler aramaya katılmaz ama aynısı geçiyorsa onlar da sarı olur.
function markTyped(text, words) {
  const parts = text.match(/[\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+/gu) || [], keys = parts.map(norm), marked = new Set();
  for (const w of new Set(norm(words).split(" ").filter(Boolean))) {
    const like = wordsOf(w).length ? similarWords(w) : new Map([[w, 1]]);
    const best = Math.max(...keys.map(k => like.get(k) || 0));
    if (best) keys.forEach((k, i) => { if (like.get(k) === best) marked.add(i); });
  }
  return parts.map((x, i) => marked.has(i) ? el("mark", {}, x) : x);
}
/* Telefonda "Soruyu yaz" ayrı bir ekran gibi açılır (typing): liste klavyenin üstünde kalsın diye görüntü ve butonlar çekilir,
   okuma bekler. Bilgisayarda (pc) kutu hep açıktır, hiçbir şey gizlenmez ve okuma sürer: soru kesin bulunursa liste kapanır. */
const pc = matchMedia("(pointer: fine)");   // fare var
let typing = false, typed = [], active = 0, typeT = 0, typedAt = -1e9;   // typed: satırlar, active: klavyeyle gezilen satır
function setTyping(on) {
  typing = on && !pc.matches;
  if (on) setSelecting(false);
  $("#view-scan").classList.toggle("typing", typing);
  $(".stage").inert = typing;
  $("#typeBox").hidden = !on && !pc.matches;
  $("#typeText").value = ""; typedAt = -1e9;
  typedWords.clear(); renderTyped();
  window.scrollTo(0, 0);
  if (on) $("#typeText").focus({ preventScroll: true });   // iPhone klavyeyi ancak dokunuşun içinde açar
  else if (!pc.matches) { $("#typeText").blur(); if (scanning && $("#cam").paused) $("#cam").play().catch(() => {}); }
}
function renderTyped() {
  const text = $("#typeText").value, words = wordsOf(text);
  clearTimeout(typeT); typeT = 0;
  typed = words.length ? findTyped(text) : [];
  $("#view-scan").classList.toggle("searching", words.length > 0);
  $("#typeHint").textContent = typed.length
    ? pc.matches ? "Doğru soruya tıkla ya da ↑ ↓ ile gel, Enter'a bas. Yazdığın kelimeler sarı." : "Doğru soruya dokun (yazdığın kelimeler sarı):"
    : words.length ? "Benzer soru yok. Sorudan başka bir kelime dene (İngilizce ya da Lehçe)."
    : (pc.matches ? "Bulunan soru burada çıkar. Bulunamazsa sorudan" : "Sorudan") + " 3-4 kelime yaz (İngilizce ya da Lehçe). En hızlısı o soruya özel kelimeler: yield, tram, left…";
  $("#typeList").replaceChildren(...nearRows(typed, pickTyped, { words: text }));
  if (pc.matches) goTo(0);
}
function goTo(i) {   // ↑ ↓ ile gezilen satır
  const rows = [...$("#typeList").children]; if (!rows.length) return;
  active = (i + rows.length) % rows.length;
  rows.forEach((r, k) => r.classList.toggle("on", k === active));
  rows[active].scrollIntoView({ block: "nearest" });
}
function pickTyped(i, q) {
  const offered = result && result.sel < 0 ? result.groups : [];
  result = { groups: [typed[i], ...typed.filter((g, j) => j !== i).slice(0, 3)], sel: 0, q, picked: true, passed: [...typed, ...offered],
    words: $("#typeText").value };
  if (unsure.length > 1) forgetLast();
  photos = []; unsure = []; strayReads = 0;
  setTyping(false);
  setScanStatus("Seçtiğin soru gösteriliyor.");
  showResult();
  if (!q && !pc.matches) $("#scanResult").scrollIntoView();   // resim seçilecek
}
$("#typeBtn").addEventListener("click", () => setTyping(true));
$("#typeClose").addEventListener("click", () => setTyping(false));
$("#typeText").addEventListener("input", () => { typedAt = performance.now(); clearTimeout(typeT); typeT = setTimeout(renderTyped, 200); });
$("#typeText").addEventListener("keydown", e => {
  const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
  if (e.isComposing) return;
  if (!pc.matches) { if (e.key === "Enter") e.target.blur(); }   // telefonda klavye kapansın, liste görünsün
  else if (e.key === "Escape") setTyping(false);
  else if (typeT && (step || e.key === "Enter")) { e.preventDefault(); renderTyped(); }   // önce son yazılanın listesi gelsin
  else if (step) { e.preventDefault(); goTo(active + step); }
  else if (e.key === "Enter" && typed.length) $("#typeList").children[active].click();
});
// Bilgisayarda Tara ekranındayken kutuya tıklamadan yazmaya başlanabilir.
document.addEventListener("keydown", e => {
  if (view === "scan" && pc.matches && !e.ctrlKey && !e.altKey && !e.metaKey && /^[\p{L}\p{N}]$/u.test(e.key)
    && !/^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement.tagName)) $("#typeText").focus();
});
if (pc.matches) $("#typeText").placeholder = "Soruyu yaz: sorudan 3-4 kelime…";
pc.addEventListener?.("change", () => setTyping(false));   // eski iPhone'larda (iOS 13) yok
setTyping(false);

async function scanLoop() {
  const v = $("#cam");
  while (scanning) {
    if (!typing && v.readyState >= 2 && v.videoWidth) {
      const t0 = performance.now();
      try {
        const { data } = await ocrWorker.recognize(grayImage(grabFrame()));
        if (!scanning) break;
        if (!typing && performance.now() - typedAt > 2000) handleOcr(ocrText(data), performance.now() - t0);   // harf yazılırken beklesin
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
  scanning = true; lastKey = ""; rivalKey = ""; strayReads = 0; unsure = []; photos = []; shrink = false; result = null; lastSpoken = null;
  $("#scanResult").replaceChildren(); $("#bigAnswer").textContent = "–";
  const stage = $(".stage");
  stage.classList.add("running");
  stage.classList.toggle("screen", source === "screen");
  $("#roiBtn").hidden = false;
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
  $("#roiBtn").hidden = $("#roiClear").hidden = $("#roiBox").hidden = true;
  $("#scanBtn").textContent = "Kamerayı aç"; $("#scanBtn").classList.remove("stop");
  $("#screenBtn").hidden = !canShareScreen;
  if (view === "scan") setScanStatus("Durduruldu.");
}
$("#screenBtn").hidden = !canShareScreen;
if (canShareScreen) {
  $("#camHint").innerHTML = "<b>Ekranı paylaş</b>'a bas, sorunun olduğu pencereyi seç.<br>Soruyu tanıyınca cevabı sesli söyler.";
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
