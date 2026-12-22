"use strict";
/* The contract engine: reads a contract into paragraphs, lines two of them up, marks the words that changed, and writes the Word report.
   A paragraph is {t:text, p:page or null, h:1 when it is a heading}. No screen code here; contracts.js uses it. */
const Redline = (() => {
  const MAX_PAGES = 300;
  const norm = s => String(s || "").normalize("NFKC").replace(/\u00ad/g, "").replace(/[\u2018\u2019\u201b]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2010-\u2015]/g, "-").replace(/\s+/g, " ").trim();
  const words = s => norm(s).toLowerCase().match(/[a-z0-9$%]+(?:[.,'\/-][a-z0-9]+)*%?/g) || [];

  /* ---------- reading files ---------- */
  const MARKER = /^(?:\(?(?:\d{1,3}|[a-z]|[ivxlc]{1,5})[.)]|\d{1,3}(?:\.\d{1,3})+\.?|[•▪●○◦·\-–*])\s+\S/i;
  const looksHeading = t => t.length < 100 && ((/^(section|article|part|chapter|exhibit|appendix|schedule|rider|amendment)\s+[\divxlca-z]+\b/i.test(t) && !/[.;,]$/.test(t)) || (/[A-Z]{3}/.test(t) && !/[a-z]/.test(t) && !/[.;,]$/.test(t)));
  async function readPdf(file, note){
    if(!window.pdfjsLib) throw new Error("The PDF reader did not load. Reload the page and try again.");
    const pdf = await pdfjsLib.getDocument({data:await file.arrayBuffer(), isEvalSupported:false}).promise, n = Math.min(pdf.numPages, MAX_PAGES), pages = [], fontChars = {}; let chars = 0;
    for(let i = 1; i <= n; i++){
      if(note && i % 5 === 1) note(`page ${i} of ${n}`);
      const items = (await (await pdf.getPage(i)).getTextContent()).items, lines = []; let cur = null;
      for(const it of items){
        if(!it.str) continue; const x = it.transform[4], y = it.transform[5], h = Math.hypot(it.transform[2], it.transform[3]) || it.height || 10;
        if(!it.str.trim()){ if(cur && Math.abs(cur.y - y) < h * .5) cur.t += " "; continue; }
        if(!cur || Math.abs(cur.y - y) > Math.max(h, cur.h) * .5){ cur = {t:it.str, x, y, h, r:x + it.width, fonts:{}}; lines.push(cur); }
        else { cur.t += (x - cur.r > h * .15 && !/\s$/.test(cur.t) ? " " : "") + it.str; cur.r = Math.max(cur.r, x + it.width); cur.h = Math.max(cur.h, h); }
        cur.fonts[it.fontName] = (cur.fonts[it.fontName] || 0) + it.str.length; const f = it.fontName + "|" + Math.round(h * 2) / 2; fontChars[f] = (fontChars[f] || 0) + it.str.length; chars += it.str.length;
      }
      lines.forEach(l => { l.t = l.t.replace(/\s+/g, " ").trim(); }); pages.push(lines.filter(l => l.t));
    }
    const body = (Object.entries(fontChars).sort((a, b) => b[1] - a[1])[0] || ["|10"])[0].split("|"), bodyFont = body[0], bodyH = +body[1] || 10;
    // Running headers and footers repeat from page to page; page numbers change on every copy. Neither is contract language.
    const seen = {}, edge = (ls, i) => { const o = ls.map((l, k) => k).sort((a, b) => ls[b].y - ls[a].y), k = o.indexOf(i); return k < 3 || k >= o.length - 3; }, key = t => t.toLowerCase().replace(/\d+/g, "#");
    pages.forEach(ls => new Set(ls.filter((l, i) => edge(ls, i)).map(l => key(l.t))).forEach(k => { seen[k] = (seen[k] || 0) + 1; }));
    const need = Math.max(3, pages.length * .4), paras = [];
    pages.forEach((ls, pi) => {
      const keep = ls.filter((l, i) => !(edge(ls, i) && (seen[key(l.t)] >= need || /^(page\s*)?[-–]?\s*\d{1,4}\s*[-–]?(\s*of\s*\d+)?$/i.test(l.t)))), right = Math.max(0, ...keep.map(l => l.r));
      let p = null, last = null;
      for(const l of keep){
        const main = Object.entries(l.fonts).sort((a, b) => b[1] - a[1])[0], only = main && main[0] !== bodyFont && Object.keys(l.fonts).length === 1;
        const head = l.t.length < 100 && /[a-z]{2}/i.test(l.t) && (l.h > bodyH * 1.12 || looksHeading(l.t) || (only && !/[.,;]$/.test(l.t)));
        const gap = last ? last.y - l.y : 0, fresh = !p || head || p.h || gap < 0 || gap > Math.max(l.h, last.h) * 1.75 || MARKER.test(l.t) || (/[.;:]$/.test(last.t) && last.r < right * .82);
        if(fresh && !(head && p && p.h && gap > 0 && gap < l.h * 1.6 && Math.abs(l.h - last.h) < .6 && !MARKER.test(l.t) && !looksHeading(l.t))){
          // A paragraph that runs over a page break is one paragraph.
          const prev = paras[paras.length - 1];
          if(!last && prev && !head && !prev.h && !/[.;:!?)"”]$/.test(prev.t) && /^[a-z(]/.test(l.t)){ prev.t += " " + l.t; p = prev; }
          else { p = {t:l.t, p:pi + 1}; if(head) p.h = 1; paras.push(p); }
        } else p.t += (/[a-z]-$/.test(p.t) && /^[a-z]/.test(l.t) ? "" : " ") + l.t;
        last = l;
      }
    });
    return {paras:tidy(paras), pages:n, total:pdf.numPages, chars, pdf};
  }
  const tidy = ps => ps.map(p => Object.assign(p, {t:p.t.replace(/([a-z])- (?=[a-z])/g, "$1-").replace(/\s+/g, " ").trim()})).filter(p => p.t);
  async function readDocx(file){
    if(!window.XLSX || !XLSX.CFB) throw new Error("The Word reader did not load. Reload the page and try again.");
    let xml; try{ const z = XLSX.CFB.read(new Uint8Array(await file.arrayBuffer()), {type:"array"}), e = XLSX.CFB.find(z, "/word/document.xml"); xml = new TextDecoder().decode(new Uint8Array(e.content)); }catch(e){ throw new Error("This Word file could not be opened. Save it again as .docx, or as a PDF, and retry."); }
    const doc = new DOMParser().parseFromString(xml, "application/xml"), paras = [];
    // Tracked changes are read as if accepted: inserted text counts, deleted text doesn't.
    const textOf = el => { let s = ""; for(const n of el.childNodes){ const k = n.localName; if(k === "t") s += n.textContent; else if(k === "tab" || k === "br") s += " "; else if(k === "del" || k === "moveFrom" || k === "pPr" || k === "txbxContent" || k === "Fallback") continue; else if(n.childNodes && n.childNodes.length) s += textOf(n); } return s; };
    const walk = el => { for(const n of el.childNodes){
      if(n.localName === "p"){ const t = textOf(n).replace(/\s+/g, " ").trim(); if(!t) continue; const st = n.getElementsByTagNameNS("*", "pStyle")[0], v = st ? st.getAttribute("w:val") || "" : ""; const p = {t, p:null}; if(/^(heading|title)/i.test(v) || looksHeading(t)) p.h = 1; paras.push(p); }
      else if(n.localName === "tbl"){ for(const r of [...n.getElementsByTagNameNS("*", "tr")]){ const cells = [...r.childNodes].filter(c => c.localName === "tc").map(c => textOf(c).replace(/\s+/g, " ").trim()).filter(Boolean); if(cells.length) paras.push({t:cells.join(" | "), p:null}); } }
      else if(n.childNodes && n.childNodes.length && n.localName !== "sectPr") walk(n); } };
    const b = doc.getElementsByTagNameNS("*", "body")[0]; if(b) walk(b);
    return {paras, pages:null, total:null, chars:paras.reduce((n, p) => n + p.t.length, 0)};
  }
  async function read(file, note){
    if(/\.pdf$/i.test(file.name)) return readPdf(file, note);
    if(/\.docx$/i.test(file.name)) return readDocx(file);
    if(/\.txt$/i.test(file.name)){ const paras = (await file.text()).split(/\r?\n\s*\r?\n/).map(t => t.replace(/\s+/g, " ").trim()).filter(Boolean).map(t => looksHeading(t) ? {t, p:null, h:1} : {t, p:null}); return {paras, pages:null, total:null, chars:paras.reduce((n, p) => n + p.t.length, 0)}; }
    throw new Error(/\.doc$/i.test(file.name) ? "Old Word files (.doc) can't be read. Save it as .docx or PDF and try again." : "Use a PDF or Word (.docx) contract.");
  }

  /* ---------- comparing ---------- */
  // Longest common subsequence of two key lists, as pairs of positions.
  function lcs(a, b){
    let s = 0, ea = a.length, eb = b.length; const out = [], tail = [];
    while(s < ea && s < eb && a[s] === b[s]){ out.push([s, s]); s++; }
    while(ea > s && eb > s && a[ea - 1] === b[eb - 1]) tail.unshift([--ea, --eb]);
    const n = ea - s, m = eb - s;
    if(n && m && n * m <= 9e6){
      const w = m + 1, d = new Uint16Array((n + 1) * w);
      for(let i = n - 1; i >= 0; i--) for(let j = m - 1; j >= 0; j--) d[i * w + j] = a[s + i] === b[s + j] ? d[(i + 1) * w + j + 1] + 1 : Math.max(d[(i + 1) * w + j], d[i * w + j + 1]);
      for(let i = 0, j = 0; i < n && j < m;) if(a[s + i] === b[s + j]){ out.push([s + i, s + j]); i++; j++; } else if(d[(i + 1) * w + j] >= d[i * w + j + 1]) i++; else j++;
    }
    return out.concat(tail);
  }
  const toks = s => { const out = []; for(const m of String(s).replace(/\s+/g, " ").matchAll(/([$]?[\p{L}\p{N}]+(?:[.,'’\/\-‐-―][\p{L}\p{N}]+)*%?|[^\s])(\s*)/gu)) out.push({k:norm(m[1]), s:m[1], sp:m[2] ? 1 : 0}); return out; };
  // The words of one passage against another: [["=", text], ["-", removed], ["+", added], ...].
  function wordDiff(ta, tb){
    const A = toks(ta), B = toks(tb), pairs = lcs(A.map(x => x.k), B.map(x => x.k)), runs = []; let i = 0, j = 0;
    const push = (op, x) => { const l = runs[runs.length - 1]; if(l && l.op === op) l.x.push(x); else runs.push({op, x:[x]}); };
    for(const [p, q] of [...pairs, [A.length, B.length]]){ while(i < p) push("-", A[i++]); while(j < q) push("+", B[j++]); if(p < A.length && q < B.length){ push("=", B[j]); i++; j++; } }
    // A word or two that happens to match between two edits reads better as part of the edit.
    for(let pass = 0; pass < 2; pass++) for(let r = 1; r < runs.length - 1; r++){
      const m = runs[r]; if(m.op !== "=") continue; const real = m.x.filter(x => /[\p{L}\p{N}]/u.test(x.k)).length;
      let before = 0, after = 0; for(let k = r - 1; k >= 0 && runs[k].op !== "="; k--) before = Math.max(before, runs[k].x.length); for(let k = r + 1; k < runs.length && runs[k].op !== "="; k++) after = Math.max(after, runs[k].x.length);
      if(before && after && real <= 2 && Math.min(before, after) >= Math.max(1, real) && before + after > real * 2 + 1) runs.splice(r, 1, {op:"-", x:m.x.slice()}, {op:"+", x:m.x.slice()});
    }
    const out = []; let del = [], ins = [];
    const flush = () => { if(del.length) out.push(["-", str(del)]); if(ins.length) out.push(["+", str(ins)]); del = []; ins = []; };
    const str = xs => xs.map(x => x.s + (x.sp ? " " : "")).join("");
    for(const r of runs) if(r.op === "="){ flush(); const l = out[out.length - 1]; if(l && l[0] === "=") l[1] += str(r.x); else out.push(["=", str(r.x)]); } else (r.op === "-" ? del : ins).push(...r.x);
    flush(); return out;
  }
  const bag = ws => { const m = new Map(); ws.forEach(w => m.set(w, (m.get(w) || 0) + 1)); return {m, n:ws.length}; };
  const joinBag = (a, b) => { const m = new Map(a.m); b.m.forEach((v, k) => m.set(k, (m.get(k) || 0) + v)); return {m, n:a.n + b.n}; };
  function dice(a, b){ if(!a.n || !b.n) return 0; if(Math.min(a.n, b.n) * 2 / (a.n + b.n) < .4) return 0; const [s, l] = a.m.size < b.m.size ? [a.m, b.m] : [b.m, a.m]; let c = 0; s.forEach((v, k) => { const o = l.get(k); if(o) c += Math.min(v, o); }); return 2 * c / (a.n + b.n); }

  // Two contracts, paragraph by paragraph: [{t:"same|mod|del|ins|move|gone", a:[...], b:[...], ops}] in the second one's reading order.
  function compare(PA, PB){
    const ka = PA.map(p => norm(p.t)), kb = PB.map(p => norm(p.t)), ba = PA.map(p => bag(words(p.t))), bb = PB.map(p => bag(words(p.t))), out = [];
    // Anchors: longer paragraphs that appear exactly once in each, in the same order.
    const once = ks => { const m = new Map(); ks.forEach((k, i) => m.set(k, m.has(k) ? -1 : i)); return m; }, ua = once(ka), ub = once(kb), cand = [];
    ka.forEach((k, i) => { if(ba[i].n >= 5 && ua.get(k) === i && ub.get(k) >= 0) cand.push([i, ub.get(k)]); });
    const best = [], back = []; cand.forEach((c, i) => { let lo = 0, hi = best.length; while(lo < hi){ const mid = lo + hi >> 1; if(cand[best[mid]][1] < c[1]) lo = mid + 1; else hi = mid; } back[i] = lo ? best[lo - 1] : -1; best[lo] = i; });
    const anchors = []; for(let i = best.length ? best[best.length - 1] : -1; i >= 0; i = back[i]) anchors.unshift(cand[i]);
    const same = (i, j) => out.push({t:"same", a:[i], b:[j]}), del = i => out.push({t:"del", a:[i], b:[]}), ins = j => out.push({t:"ins", a:[], b:[j]});
    function gap(a0, a1, b0, b1){
      if(a0 >= a1 || b0 >= b1){ for(let i = a0; i < a1; i++) del(i); for(let j = b0; j < b1; j++) ins(j); return; }
      const eq = lcs(ka.slice(a0, a1), kb.slice(b0, b1)); let i = a0, j = b0;
      for(const [p, q] of [...eq, [a1 - a0, b1 - b0]]){ loose(i, a0 + p, j, b0 + q); if(a0 + p < a1 && b0 + q < b1) same(a0 + p, b0 + q); i = a0 + p + 1; j = b0 + q + 1; }
    }
    // Paragraphs with no exact twin: pair the ones that share most of their words, also when one was split in two.
    function loose(a0, a1, b0, b1){
      const n = a1 - a0, m = b1 - b0; if(n <= 0 || m <= 0 || n * m > 1.2e6){ for(let i = a0; i < a1; i++) del(i); for(let j = b0; j < b1; j++) ins(j); return; }
      const w = m + 1, S = new Float32Array((n + 1) * w), C = new Uint8Array((n + 1) * w), sim = new Float32Array(n * m), small = n * m <= 60000;
      for(let i = 0; i < n; i++) for(let j = 0; j < m; j++) sim[i * m + j] = dice(ba[a0 + i], bb[b0 + j]);
      const val = (s, len) => s >= (len < 6 ? .6 : .45) ? s * Math.min(1, .25 + len / 12) : 0;
      for(let i = n - 1; i >= 0; i--) for(let j = m - 1; j >= 0; j--){
        let v = S[(i + 1) * w + j], c = 1; if(S[i * w + j + 1] > v){ v = S[i * w + j + 1]; c = 2; }
        const s = sim[i * m + j], one = val(s, ba[a0 + i].n); if(one && one + S[(i + 1) * w + j + 1] > v){ v = one + S[(i + 1) * w + j + 1]; c = 3; }
        if(small && s > .3 && j + 1 < m && !PB[b0 + j].h && !PB[b0 + j + 1].h){ const x = dice(ba[a0 + i], joinBag(bb[b0 + j], bb[b0 + j + 1])); if(x > .8 && x > s + .05 && x + .3 + S[(i + 1) * w + j + 2] > v){ v = x + .3 + S[(i + 1) * w + j + 2]; c = 4; } }
        if(small && s > .3 && i + 1 < n && !PA[a0 + i].h && !PA[a0 + i + 1].h){ const x = dice(joinBag(ba[a0 + i], ba[a0 + i + 1]), bb[b0 + j]); if(x > .8 && x > s + .05 && x + .3 + S[(i + 2) * w + j + 1] > v){ v = x + .3 + S[(i + 2) * w + j + 1]; c = 5; } }
        S[i * w + j] = v; C[i * w + j] = c;
      }
      let i = 0, j = 0;
      while(i < n && j < m){ const c = C[i * w + j]; if(c === 1) del(a0 + i++); else if(c === 2) ins(b0 + j++); else { const x = {t:"mod", a:[a0 + i], b:[b0 + j]}; i++; j++; if(c === 4) x.b.push(b0 + j++); if(c === 5) x.a.push(a0 + i++); out.push(x); } }
      while(i < n) del(a0 + i++); while(j < m) ins(b0 + j++);
    }
    let pa = 0, pb = 0; for(const [i, j] of anchors){ gap(pa, i, pb, j); same(i, j); pa = i + 1; pb = j + 1; } gap(pa, PA.length, pb, PB.length);
    // A paragraph dropped in one place and present in another was moved, not removed.
    const dels = out.filter(x => x.t === "del" && (PA[x.a[0]].h || ba[x.a[0]].n >= 8)), inss = out.filter(x => x.t === "ins" && (PB[x.b[0]].h || bb[x.b[0]].n >= 8));
    if(dels.length * inss.length <= 1e6) for(const d of dels){ let top = null, ts = .85; for(const x of inss) if(x.t === "ins"){ const h = PA[d.a[0]].h || PB[x.b[0]].h, s = h ? +(ka[d.a[0]] === kb[x.b[0]]) : dice(ba[d.a[0]], bb[x.b[0]]); if(s > ts || (s === ts && !top)){ ts = s; top = x; } } if(top){ top.t = "move"; top.a = [d.a[0]]; d.t = "gone"; d.b = [top.b[0]]; } }
    const heads = P => { let h = ""; return P.map(p => p.h ? h = p.t : h); }, ha = heads(PA), hb = heads(PB), plain = h => norm(h).toLowerCase().replace(/^(section|article|part)\b/, "").replace(/[^a-z]+/g, "");
    // When a whole section moved, a paragraph reworded inside it still belongs with its old version.
    for(const d of out) if(d.t === "del" && !PA[d.a[0]].h && plain(ha[d.a[0]])){ let top = null, ts = .5; for(const x of out) if(x.t === "ins" && !PB[x.b[0]].h && plain(hb[x.b[0]]) === plain(ha[d.a[0]])){ const s = dice(ba[d.a[0]], bb[x.b[0]]); if(s > ts){ ts = s; top = x; } } if(top){ top.t = "move"; top.a = [d.a[0]]; d.t = "gone"; d.b = [top.b[0]]; } }
    const text = (P, ix) => ix.map(i => P[i].t).join(" ");
    let id = 0, eqw = 0; const tw = ba.reduce((n, x) => n + x.n, 0);
    for(const x of out){
      if(x.t === "mod" || x.t === "move"){ x.ops = wordDiff(text(PA, x.a), text(PB, x.b)); eqw += x.ops.filter(o => o[0] === "=").reduce((n, o) => n + words(o[1]).length, 0); if(x.t === "mod" && !x.ops.some(o => o[0] !== "=" && /[\p{L}\p{N}]/u.test(o[1]))) x.t = "same"; }
      else if(x.t === "same") eqw += ba[x.a[0]].n;
      x.sec = x.b.length && x.t !== "gone" ? hb[x.b[0]] : ha[x.a[0]]; if(!["same","gone"].includes(x.t) && !(x.t === "move" && x.ops.every(o => o[0] === "="))) x.id = "c" + ++id;
    }
    // The same swap made again and again (a year, a policy number) is one change, not forty.
    const swaps = new Map(), pairsOf = x => { const r = []; x.ops.forEach((o, i) => { if(o[0] === "-") r.push([o[1].trim(), x.ops[i + 1] && x.ops[i + 1][0] === "+" ? x.ops[i + 1][1].trim() : ""]); else if(o[0] === "+" && !(i && x.ops[i - 1][0] === "-")) r.push(["", o[1].trim()]); }); return r; };
    for(const x of out) if(x.id && x.ops) for(const k of new Set(pairsOf(x).map(p => JSON.stringify(p)))) swaps.set(k, (swaps.get(k) || 0) + 1);
    const routine = []; swaps.forEach((n, k) => { const [f, t] = JSON.parse(k); if(n >= 4 && words(f + " " + t).length <= 12) routine.push({from:f, to:t, n}); });
    const isR = new Set(routine.map(r => JSON.stringify([r.from, r.to]))); for(const x of out) if(x.id && x.ops && pairsOf(x).every(p => isR.has(JSON.stringify(p)))) x.routine = 1;
    return {blocks:out, routine:routine.sort((a, b) => b.n - a.n), shared:tw ? eqw / tw : 0, changes:id};
  }

  // The pieces of a change for display: spaces sit outside the marked words, so "2026" and "2027" never run together.
  function pieces(ops, only){
    const out = []; ops.forEach(([o, t], i) => { if((o === "-" && only === "b") || (o === "+" && only === "a")) return; if(o === "="){ out.push([o, t]); return; } const next = ops[i + 1], gap = /\s$/.test(t) || (o === "-" && !only && next && next[0] === "+"); out.push([o, t.trim()]); if(gap) out.push(["=", " "]); }); return out;
  }

  // One change as marked-up text for Claude: [-removed-] {+added+}, with long unchanged stretches shortened.
  function marked(x, PA, PB, max){
    const short = t => { const w = t.split(" "); return w.length > 50 ? w.slice(0, 22).join(" ") + " … " + w.slice(-22).join(" ") : t; };
    let s = x.t === "del" ? `[-${PA[x.a[0]].t}-]` : x.t === "ins" ? `{+${PB[x.b[0]].t}+}` : x.ops.map(([o, t]) => o === "=" ? short(t) : (o === "-" ? `[-${t.trim()}-]` : `{+${t.trim()}+}`) + (/\s$/.test(t) || o === "-" ? " " : "")).join("").replace(/ +/g, " ");
    return s.length > max ? s.slice(0, max) + " …" : s;
  }

  /* ---------- the Word report ---------- */
  const X = s => String(s == null ? "" : s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const run = r => { if(typeof r === "string") r = {t:r}; const p = (r.b ? "<w:b/>" : "") + (r.i ? "<w:i/>" : "") + (r.del ? "<w:strike/>" : "") + (r.del ? '<w:color w:val="B3261E"/>' : r.ins ? '<w:color w:val="1B6E3C"/>' : r.color ? `<w:color w:val="${r.color}"/>` : "") + (r.ins ? '<w:u w:val="single"/>' : ""); return `<w:r>${p ? `<w:rPr>${p}</w:rPr>` : ""}<w:t xml:space="preserve">${X(r.t)}</w:t></w:r>`; };
  const para = (runs, style, keep) => `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ""}${keep ? "<w:keepNext/>" : ""}</w:pPr>${[].concat(runs).map(run).join("")}</w:p>`;
  function tableXml(t){
    const sum = t.widths.reduce((a, b) => a + b, 0), cell = (c, i, head) => `<w:tc><w:tcPr><w:tcW w:w="${t.widths[i]}" w:type="dxa"/>${head ? '<w:shd w:val="clear" w:color="auto" w:fill="E9EEEA"/>' : ""}</w:tcPr>${(Array.isArray(c) && Array.isArray(c[0]) ? c : [c]).map(p => para(head ? [{t:p, b:1}] : p, "Cell")).join("")}</w:tc>`;
    return `<w:tbl><w:tblPr><w:tblW w:w="${sum}" w:type="dxa"/><w:tblBorders>${["top","left","bottom","right","insideH","insideV"].map(k => `<w:${k} w:val="single" w:sz="4" w:space="0" w:color="C9D2CC"/>`).join("")}</w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="60" w:type="dxa"/><w:left w:w="100" w:type="dxa"/><w:bottom w:w="60" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${t.widths.map(w => `<w:gridCol w:w="${w}"/>`).join("")}</w:tblGrid><w:tr><w:trPr><w:cantSplit/><w:tblHeader/></w:trPr>${t.head.map((h, i) => cell(h, i, true)).join("")}</w:tr>${t.rows.map(r => `<w:tr><w:trPr><w:cantSplit/></w:trPr>${r.map((c, i) => cell(c, i)).join("")}</w:tr>`).join("")}</w:tbl>` + para("", "");
  }
  // parts: {h1|h2|h3|p|note|table}. Text is a string or a list of runs {t, b, i, del, ins, color}.
  function docx(parts){
    const body = parts.map(p => p.h1 ? para(p.h1, "Title") : p.h2 ? para(p.h2, "Heading1", 1) : p.h3 ? para(p.h3, "Heading2", 1) : p.note ? para(p.note, "Note") : p.table ? tableXml(p.table) : para(p.p, "")).join("");
    const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"', H = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships", CT = "application/vnd.openxmlformats-officedocument.wordprocessingml.";
    const st = (id, name, ppr, rpr) => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr>${ppr}</w:pPr><w:rPr>${rpr}</w:rPr></w:style>`;
    const files = {
      "/[Content_Types].xml":`${H}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${CT}document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${CT}styles+xml"/><Override PartName="/word/footer1.xml" ContentType="${CT}footer+xml"/></Types>`,
      "/_rels/.rels":`${H}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`,
      "/word/_rels/document.xml.rels":`${H}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/styles" Target="styles.xml"/><Relationship Id="rId2" Type="${R}/footer" Target="footer1.xml"/></Relationships>`,
      "/word/styles.xml":`${H}<w:styles ${W}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri" w:eastAsia="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="264" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>${st("Title","Title",'<w:spacing w:after="60"/>','<w:b/><w:sz w:val="40"/>')}${st("Heading1","heading 1",'<w:spacing w:before="320" w:after="100"/><w:outlineLvl w:val="0"/>','<w:b/><w:sz w:val="30"/>')}${st("Heading2","heading 2",'<w:spacing w:before="220" w:after="60"/><w:outlineLvl w:val="1"/>','<w:b/><w:sz w:val="24"/>')}${st("Note","Note",'<w:spacing w:after="100"/>','<w:color w:val="5B6B63"/><w:sz w:val="20"/>')}${st("Cell","Cell",'<w:spacing w:after="20" w:line="247" w:lineRule="auto"/>','<w:sz w:val="20"/>')}</w:styles>`,
      "/word/footer1.xml":`${H}<w:ftr ${W}><w:p><w:pPr><w:pStyle w:val="Note"/><w:jc w:val="right"/></w:pPr><w:r><w:t xml:space="preserve">Page </w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p></w:ftr>`,
      "/word/document.xml":`${H}<w:document ${W}><w:body>${body}<w:sectPr><w:footerReference w:type="default" r:id="rId2"/><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080" w:header="540" w:footer="540" w:gutter="0"/></w:sectPr></w:body></w:document>`};
    const z = XLSX.CFB.utils.cfb_new(), enc = new TextEncoder(); for(const [k, v] of Object.entries(files)) XLSX.CFB.utils.cfb_add(z, k, enc.encode(v));
    return new Uint8Array(XLSX.CFB.write(z, {fileType:"zip", type:"array", compression:true}));
  }
  return {read, compare, pieces, marked, wordDiff, docx, norm, words, MAX_PAGES, looksHeading};
})();
if(typeof module !== "undefined") module.exports = Redline;
