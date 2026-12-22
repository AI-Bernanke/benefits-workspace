"use strict";
/* The design engine behind Designer Studio, enrollment guides and enrollment presentations.
   A style is a look: colors, fonts, decorative shapes for four surfaces (guide cover, guide page, slide cover, slide page), and how tables and cards are drawn.
   A page is content: {id, layout:"cover|section|content|back", title, sub, note, blocks:[...]}. sheets() lays a page out into positioned elements, in inches;
   html() draws those for the screen and pptx() writes the same ones as real PowerPoint text, tables and shapes, so the two match. No workspace code in here. */
const Design = (() => {
  const SIZE = {guide:{w:8.5, h:11}, deck:{w:13.333, h:7.5}}, DPI = 96;
  // Fonts that come with Office on both Windows and Mac, with what a browser can use in their place.
  const FONTS = {"Arial":"Arial,Helvetica,sans-serif", "Georgia":"Georgia,'Times New Roman',serif", "Trebuchet MS":"'Trebuchet MS',Tahoma,sans-serif", "Verdana":"Verdana,Geneva,sans-serif", "Tahoma":"Tahoma,Geneva,sans-serif", "Palatino Linotype":"'Palatino Linotype',Palatino,Georgia,serif", "Century Gothic":"'Century Gothic','Avenir Next',Futura,sans-serif", "Franklin Gothic Book":"'Franklin Gothic Book','Franklin Gothic Medium',Arial,sans-serif", "Garamond":"Garamond,'EB Garamond',Georgia,serif", "Calibri":"Calibri,Carlito,'Segoe UI',sans-serif"};
  const TOKENS = ["primary","secondary","accent","paper","ink","soft","white"], SHAPES = ["rect","round","circle","ring","tri","quarter","line"];
  const num = (v, lo, hi, d) => { const n = +v; return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
  const E = s => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

  /* ---------- color ---------- */
  const isHex = c => typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c);
  const rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)), hex = a => "#" + a.map(v => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0")).join("");
  const mix = (a, b, t) => { const x = rgb(a), y = rgb(b); return hex(x.map((v, i) => v * (1 - t) + y[i] * t)); };
  const lum = h => { const [r, g, b] = rgb(h).map(v => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }); return .2126 * r + .7152 * g + .0722 * b; };
  const contrast = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); };
  // Darkens (or lightens, on a dark page) a color until text in it is easy to read on bg.
  function legible(c, bg, min){ const to = lum(bg) > .35 ? "#000000" : "#ffffff"; let r = c; for(let t = 0; t <= 1 && contrast(r, bg) < (min || 4.5); t += .06) r = mix(c, to, t); return r; }
  // Whose colors a design is drawn in: the organization's, unless this client is set to use its own; then the design's own. A design can turn either off.
  const wears = (style, brand, broker) => style.clientColors !== false && brand && isHex(brand.primary) && (brand.useColors || !(broker && isHex(broker.primary))) ? brand : style.brandColors !== false && broker && isHex(broker.primary) ? broker : null;
  function palette(style, brand, broker){
    const s = style.colors, from = wears(style, brand, broker), P = {paper:s.paper, ink:s.ink};
    P.primary = from ? from.primary : s.primary; P.secondary = from ? (isHex(from.secondary) ? from.secondary : mix(from.primary, lum(from.primary) > .3 ? "#000000" : "#ffffff", .35)) : s.secondary; P.accent = from ? (isHex(from.accent) ? from.accent : isHex(from.secondary) ? from.secondary : s.accent) : s.accent;
    P.white = "#ffffff"; P.soft = mix(P.primary, P.paper, .9); P.line = mix(P.ink, P.paper, .82); P.muted = legible(mix(P.ink, P.paper, .4), P.paper); P.head = legible(P.primary, P.paper); return P;
  }
  const col = (c, P) => P[c] || (isHex(c) ? c : P.primary);

  /* ---------- styles ---------- */
  const z = (s, x, y, w, h, c, a, r) => ({s, x, y, w, h, c, a:a == null ? 1 : a, r:r || 0}), o = (x, y, d, c, a) => ({s:"circle", x, y, d, c, a:a == null ? 1 : a}), ring = (x, y, d, t, c, a) => ({s:"ring", x, y, d, t, c, a:a == null ? 1 : a});
  const BUILTIN = [
    {id:"b_horizon", name:"Horizon", note:"Calm layered hills along the bottom", colors:{primary:"#1f5f6b", secondary:"#7fb7a6", accent:"#f0a35e", paper:"#ffffff", ink:"#1d2b30"}, head:"Georgia", body:"Arial", mark:"rule", table:"lines", cards:"fill", corner:.12,
      guide_cover:{bg:"paper", art:[o(80, 38, 30, "accent", .9), o(18, 104, 120, "secondary", .55), o(88, 108, 130, "primary", .75), o(30, 122, 130, "primary", 1)], title:{x:9, y:10, w:62, align:"left", size:46}, photo:null},
      guide_page:{bg:"paper", art:[o(92, 103, 34, "secondary", .35), o(104, 101, 24, "primary", .9)]},
      slide_cover:{bg:"paper", art:[o(82, 24, 17, "accent", .9), o(14, 128, 70, "secondary", .55), o(86, 136, 80, "primary", .75), o(42, 150, 84, "primary", 1)], title:{x:7, y:15, w:58, align:"left", size:52}, photo:null},
      slide_page:{bg:"paper", art:[o(96, 104, 14, "secondary", .35), o(102, 98, 9, "primary", .9)]}},
    {id:"b_ledger", name:"Ledger", note:"Quiet and editorial, mostly white space", colors:{primary:"#26324a", secondary:"#8a93a6", accent:"#b0413e", paper:"#ffffff", ink:"#1c2230"}, head:"Garamond", body:"Calibri", mark:"none", table:"lines", cards:"outline", corner:0,
      guide_cover:{bg:"paper", art:[z("rect", 0, 0, 3.2, 100, "primary"), z("line", 11, 62, 78, 0, "primary", .5), z("rect", 11, 61.6, 16, .8, "accent")], title:{x:11, y:34, w:74, align:"left", size:54}, photo:null},
      guide_page:{bg:"paper", art:[z("rect", 0, 0, 1.6, 100, "primary")]},
      slide_cover:{bg:"paper", art:[z("rect", 0, 0, 2, 100, "primary"), z("line", 8, 66, 84, 0, "primary", .5), z("rect", 8, 65.4, 10, 1.1, "accent")], title:{x:8, y:28, w:76, align:"left", size:60}, photo:null},
      slide_page:{bg:"paper", art:[z("rect", 0, 0, 1, 100, "primary")]}},
    {id:"b_tiles", name:"Tiles", note:"Quarter circles and squares in a bold grid", colors:{primary:"#3d3b8e", secondary:"#e27396", accent:"#f4c95d", paper:"#ffffff", ink:"#23223f"}, head:"Trebuchet MS", body:"Trebuchet MS", mark:"none", table:"banded", cards:"fill", corner:0,
      guide_cover:{bg:"paper", art:[z("rect", 0, 0, 25, 19.32, "primary"), z("quarter", 25, 0, 25, 19.32, "secondary", 1, 0), z("rect", 50, 0, 25, 19.32, "accent"), z("quarter", 75, 0, 25, 19.32, "primary", 1, 90), z("quarter", 0, 19.32, 25, 19.32, "accent", 1, 180), z("rect", 25, 19.32, 25, 19.32, "primary"), z("quarter", 50, 19.32, 25, 19.32, "primary", 1, 270), z("rect", 75, 19.32, 25, 19.32, "secondary")], title:{x:8, y:45, w:84, align:"left", size:46}, photo:null},
      guide_page:{bg:"paper", art:[z("rect", 88, 0, 4, 3.09, "secondary"), z("quarter", 92, 0, 4, 3.09, "primary", 1, 0), z("rect", 96, 0, 4, 3.09, "accent")]},
      slide_cover:{bg:"paper", art:[z("rect", 59.4, 0, 13.53, 24.05, "primary"), z("quarter", 72.9, 0, 13.55, 24.09, "secondary", 1, 0), z("rect", 86.45, 0, 13.55, 24.09, "accent"), z("quarter", 59.4, 24.05, 13.53, 24.05, "accent", 1, 180), z("rect", 72.9, 24.05, 13.55, 24.09, "primary"), z("quarter", 86.45, 24.05, 13.55, 24.09, "primary", 1, 90), z("rect", 59.4, 48.1, 13.53, 24.05, "secondary"), z("quarter", 72.9, 48.1, 13.55, 24.09, "primary", 1, 270), z("quarter", 86.45, 48.1, 13.55, 24.09, "secondary", 1, 0), z("quarter", 59.4, 72.1, 13.53, 27.9, "primary", 1, 90), z("rect", 72.9, 72.1, 13.55, 27.9, "accent"), z("rect", 86.45, 72.1, 13.55, 27.9, "primary")], title:{x:6, y:24, w:50, align:"left", size:46}, photo:null},
      slide_page:{bg:"paper", art:[z("rect", 92.2, 0, 2.6, 4.62, "secondary"), z("quarter", 94.8, 0, 2.6, 4.62, "primary", 1, 0), z("rect", 97.4, 0, 2.6, 4.62, "accent")]}},
    {id:"b_spotlight", name:"Spotlight", note:"Full color with one big circle", colors:{primary:"#0f4c5c", secondary:"#e36414", accent:"#ffb627", paper:"#ffffff", ink:"#14262b"}, head:"Verdana", body:"Verdana", mark:"bar", table:"banded", cards:"bar", corner:.06,
      guide_cover:{bg:"primary", art:[o(84, 84, 86, "secondary", 1), o(92, 92, 50, "accent", 1), ring(12, 8, 24, .1, "accent", .9)], title:{x:9, y:22, w:80, align:"left", size:42}, photo:null},
      guide_page:{bg:"paper", art:[]},
      slide_cover:{bg:"primary", art:[o(88, 72, 46, "secondary", 1), o(94, 86, 27, "accent", 1), ring(6, 8, 11, .1, "accent", .9)], title:{x:7, y:24, w:58, align:"left", size:46}, photo:null},
      slide_page:{bg:"paper", art:[]}},
    {id:"b_window", name:"Window", note:"Room for a photo of the team or office", colors:{primary:"#2f5d3a", secondary:"#a9bf8f", accent:"#d98e4a", paper:"#ffffff", ink:"#20291f"}, head:"Century Gothic", body:"Calibri", mark:"side", table:"lines", cards:"outline", corner:.16,
      guide_cover:{bg:"paper", art:[z("rect", 0, 58, 100, 42, "primary"), z("rect", 0, 57, 100, 1, "accent")], title:{x:9, y:64, w:82, align:"left", size:42}, photo:{x:0, y:0, w:100, h:57, s:"rect"}},
      guide_page:{bg:"paper", art:[z("rect", 0, 98.4, 100, 1.6, "primary")]},
      slide_cover:{bg:"primary", art:[z("rect", 51, 0, .8, 100, "accent")], title:{x:5, y:24, w:42, align:"left", size:42}, photo:{x:51.8, y:0, w:48.2, h:100, s:"rect"}},
      slide_page:{bg:"paper", art:[z("rect", 0, 97.6, 100, 2.4, "primary")]}},
    {id:"b_garden", name:"Garden", note:"Soft overlapping rounds on a tinted page", colors:{primary:"#7a3e65", secondary:"#f2b5a7", accent:"#5c8d89", paper:"#fffaf7", ink:"#33202c"}, head:"Palatino Linotype", body:"Tahoma", mark:"rule", table:"boxed", cards:"fill", corner:.2,
      guide_cover:{bg:"soft", art:[o(8, 88, 60, "secondary", .75), o(44, 98, 48, "primary", .85), o(78, 90, 52, "accent", .7), o(98, 74, 26, "secondary", .8), o(94, 4, 24, "primary", .14)], title:{x:12, y:19, w:76, align:"center", size:44}, photo:null},
      guide_page:{bg:"paper", art:[o(2, 101, 16, "secondary", .6), o(10, 104, 14, "primary", .7)]},
      slide_cover:{bg:"soft", art:[o(4, 92, 30, "secondary", .75), o(24, 106, 26, "primary", .85), o(80, 108, 30, "accent", .7), o(98, 88, 24, "secondary", .8), o(95, 4, 12, "primary", .14)], title:{x:14, y:20, w:72, align:"center", size:50}, photo:null},
      slide_page:{bg:"paper", art:[o(99, 100, 8, "secondary", .6), o(95, 104, 7, "primary", .7)]}}];
  function cleanShape(q){
    if(!q || !SHAPES.includes(q.s)) return null; const c = TOKENS.includes(q.c) || isHex(q.c) ? q.c : "primary", a = num(q.a, .04, 1, 1), b = {s:q.s, x:num(q.x, -100, 200, 0), y:num(q.y, -100, 200, 0), c, a};
    if(q.s === "circle" || q.s === "ring"){ b.d = num(q.d, 1, 250, 20); if(q.s === "ring") b.t = num(q.t, .01, .5, .08); return b; }
    b.w = num(q.w, 0, 250, 10); b.h = num(q.h, 0, 250, q.s === "line" ? 0 : 10); b.r = q.s === "quarter" ? [0, 90, 180, 270].reduce((p, v) => Math.abs(v - (+q.r || 0)) < Math.abs(p - (+q.r || 0)) ? v : p, 0) : num(q.r, -180, 180, 0); return b;
  }
  function cleanSurface(raw, base, cover){
    raw = raw && typeof raw === "object" ? raw : base; const out = {bg:TOKENS.includes(raw.bg) || isHex(raw.bg) ? raw.bg : "paper", art:(Array.isArray(raw.art) ? raw.art : []).slice(0, 40).map(cleanShape).filter(Boolean)};
    if(cover){ const t = raw.title || base.title; out.title = {x:num(t.x, 2, 80, 8), y:num(t.y, 3, 78, 20), w:num(t.w, 25, 96, 70), align:["left","center","right"].includes(t.align) ? t.align : "left", size:num(t.size, 28, 72, 44)}; out.title.w = Math.min(out.title.w, 98 - out.title.x);
      const p = raw.photo; out.photo = p && typeof p === "object" ? {x:num(p.x, 0, 90, 0), y:num(p.y, 0, 90, 0), w:num(p.w, 10, 100, 50), h:num(p.h, 10, 100, 50), s:p.s === "circle" ? "circle" : "rect"} : null; }
    return out;
  }
  function cleanStyle(raw){
    raw = raw && typeof raw === "object" ? raw : {}; const d = BUILTIN[0], c = raw.colors || {}, pick = (v, set, q) => set.includes(v) ? v : q;
    const st = {name:String(raw.name || "New design").trim().slice(0, 60), note:String(raw.note || "").trim().slice(0, 140), colors:{}, head:FONTS[raw.head] ? raw.head : "Georgia", body:FONTS[raw.body] ? raw.body : "Arial",
      mark:pick(raw.mark, ["none","rule","bar","side"], "none"), table:pick(raw.table, ["lines","banded","boxed"], "lines"), cards:pick(raw.cards, ["fill","outline","bar"], "fill"), corner:num(raw.corner, 0, .3, .1), clientColors:raw.clientColors !== false, brandColors:raw.brandColors !== false};
    for(const k of ["primary","secondary","accent","paper","ink"]) st.colors[k] = isHex(c[k]) ? c[k].toLowerCase() : d.colors[k];
    if(contrast(st.colors.ink, st.colors.paper) < 7) st.colors.ink = lum(st.colors.paper) > .35 ? "#1c2230" : "#f5f5f5";
    for(const k of ["guide_cover","slide_cover"]) st[k] = cleanSurface(raw[k], d[k], true); for(const k of ["guide_page","slide_page"]) st[k] = cleanSurface(raw[k], d[k], false);
    return st;
  }
  const builtin = id => BUILTIN.find(b => b.id === id) || null;

  /* ---------- text ---------- */
  let ctx = null; const widthCache = new Map(), wide = new Map();
  // A font this computer doesn't have is measured with its stand-in, then widened to what PowerPoint will use, so text still fits there.
  const WIDER = {"Verdana":1.17, "Century Gothic":1.1, "Georgia":1.13, "Palatino Linotype":1.1, "Trebuchet MS":1.04, "Tahoma":1.02};
  function widen(font){ if(!wide.has(font)){ const m = f => { ctx.font = "40px " + f; return ctx.measureText("Benefits Hamburgefonstiv 0123").width; }; wide.set(font, WIDER[font] && m(`"${font}",monospace`) === m("monospace") ? WIDER[font] : 1); } return wide.get(font); }
  function textWidth(t, font, size, bold){ const k = font + size + (bold ? "b" : "") + "|" + t; let w = widthCache.get(k); if(w === undefined){ ctx = ctx || document.createElement("canvas").getContext("2d"); const fat = widen(font); ctx.font = `${bold ? "700 " : ""}${size * DPI / 72}px ${FONTS[font] || font}`; w = ctx.measureText(t).width / DPI * fat; if(widthCache.size > 20000) widthCache.clear(); widthCache.set(k, w); } return w; }
  const LH = 1.3;
  // "**bold**" and lines starting with "- " are the only formatting in page text.
  const runsOf = t => { const out = []; String(t).split(/(\*\*[^*]+\*\*)/).forEach(p => { if(p) out.push(/^\*\*[^*]+\*\*$/.test(p) ? {t:p.slice(2, -2), b:1} : {t:p}); }); return out.length ? out : [{t:""}]; };
  const parasOf = t => String(t == null ? "" : t).split(/\n/).map(l => { const m = l.match(/^\s*[-•]\s+(.*)$/); return m ? {b:1, runs:runsOf(m[1]), raw:l} : {runs:runsOf(l), raw:l}; }).filter((p, i, a) => p.raw.trim() || (i && i < a.length - 1));
  function linesOf(p, font, size, w, bold){
    let n = 1, x = 0; const sp = textWidth(" ", font, size, bold);
    for(const r of p.runs) for(const word of r.t.split(/\s+/).filter(Boolean)){ const ww = textWidth(word, font, size, bold || r.b); if(x && x + ww > w){ n++; x = 0; } if(ww > w) n += Math.floor(ww / w); x += ww + sp; }
    return n;
  }
  const IND = size => size * .0175;
  function textH(t, font, size, w, bold, gap){ const ps = parasOf(t); let h = 0; ps.forEach((p, i) => { h += linesOf(p, font, size, (p.b ? w - IND(size) : w) * .985, bold) * size * LH / 72 + (i < ps.length - 1 ? (gap == null ? size * .45 : gap) / 72 : 0); }); return h; }

  /* ---------- laying out ---------- */
  // Is a point (in % of the page) inside a shape?
  function hits(q, px, py, S){
    if(q.s === "circle" || q.s === "ring"){ const dx = (px - q.x) / 100 * S.w, dy = (py - q.y) / 100 * S.h, r = q.d / 200 * S.w; return q.s === "circle" ? dx * dx + dy * dy <= r * r : false; }
    if(q.s === "line") return false; const cx = q.x + q.w / 2, cy = q.y + q.h / 2; let dx = (px - cx) / 100 * S.w, dy = (py - cy) / 100 * S.h; const W = q.w / 100 * S.w, H = q.h / 100 * S.h;
    if(q.r && q.s !== "quarter"){ const t = -q.r * Math.PI / 180; [dx, dy] = [dx * Math.cos(t) - dy * Math.sin(t), dx * Math.sin(t) + dy * Math.cos(t)]; }
    if(Math.abs(dx) > W / 2 || Math.abs(dy) > H / 2) return false; if(q.s === "tri") return (dy + H / 2) / H >= Math.abs(dx) / (W / 2); return true;
  }
  // The color behind a point, once every shape over the background is blended in.
  function under(surf, P, px, py, S){ let c = col(surf.bg, P); for(const q of surf.art) if(hits(q, px, py, S)) c = mix(c, col(q.c, P), q.a); return c; }
  // The text color that reads best over a box, and a plate color when nothing reads well enough.
  function inkOver(surf, P, b, S){ const pts = []; for(const fx of [.03, .3, .6, .95]) for(const fy of [.08, .5, .92]) pts.push(under(surf, P, (b.x + b.w * fx) / S.w * 100, (b.y + b.h * fy) / S.h * 100, S)); const worst = c => Math.min(...pts.map(p => contrast(c, p))), a = [P.ink, "#ffffff", P.paper].map(c => [c, worst(c)]).sort((x, y) => y[1] - x[1])[0]; if(a[1] >= 4.5) return {color:a[0]}; const plate = pts[0]; return {color:contrast("#ffffff", plate) > contrast(P.ink, plate) ? "#ffffff" : P.ink, plate}; }
  const shapeEl = (q, P, S) => { const f = col(q.c, P), k = {k:"shape", s:q.s, fill:f, a:q.a, r:q.r || 0}; if(q.s === "circle" || q.s === "ring"){ const d = q.d / 100 * S.w; return Object.assign(k, {x:q.x / 100 * S.w - d / 2, y:q.y / 100 * S.h - d / 2, w:d, h:d, t:q.t}); } return Object.assign(k, {x:q.x / 100 * S.w, y:q.y / 100 * S.h, w:q.w / 100 * S.w, h:q.h / 100 * S.h}); };
  const sizes = (type, f) => type === "deck" ? {title:30, h:18 * f, body:16 * f, small:11.5 * f, cell:12.5 * f, big:34 * f, gap:.26 * f} : {title:25, h:14.5 * f, body:11 * f, small:9 * f, cell:9.5 * f, big:27 * f, gap:.24 * f};
  const txt = (t, x, y, w, h, o2) => Object.assign({k:"text", t:String(t == null ? "" : t), x, y, w, h}, o2);

  // Each block becomes {h, draw(x, y) -> elements, split(room) -> [first, rest] or null}.
  function block(b, i, C, w, z2){
    const {P, st, type} = C, T = z2 || sizes(type, 1), F = {head:st.head, body:st.body}, path = `blocks.${i}`, deck = type === "deck", rad = st.corner;
    const heading = (t, p, x, y, ww, color) => txt(t, x, y, ww, textH(t, F.head, T.h, ww, 1), {font:F.head, size:T.h, b:1, color:color || P.head, path:p}), headH = (t, ww) => t ? textH(t, F.head, T.h, ww, 1) + .07 : 0;
    if(b.type === "text" || b.type === "notice"){
      const size = b.type === "notice" ? T.small : T.body, hh = headH(b.title, w), th = textH(b.text, F.body, size, w);
      return {h:hh + th, draw:(x, y) => [b.title ? heading(b.title, path + ".title", x, y, w) : null, txt(b.text, x, y + hh, w, th, {font:F.body, size, color:P.ink, path:path + ".text", raw:b.full})].filter(Boolean),
        split:room => { const ps = String(b.text || "").split("\n"); let n = 0; while(n < ps.length && hh + textH(ps.slice(0, n + 1).join("\n"), F.body, size, w) <= room) n++; if(!n || n >= ps.length) return null; const full = b.full || b.text; return [Object.assign({}, b, {text:ps.slice(0, n).join("\n"), full}), Object.assign({}, b, {title:"", text:ps.slice(n).join("\n"), full})]; }};
    }
    if(b.type === "callout"){
      const p = deck ? .26 : .2, iw = w - p * 2 - .06, hh = headH(b.title, iw), th = textH(b.text, F.body, T.body, iw), h = hh + th + p * 2, ink = contrast(P.ink, P.soft) >= 4.5 ? P.ink : "#111111";
      return {h, draw:(x, y) => [{k:"shape", s:"round", x, y, w, h, fill:P.soft, a:1, rad}, {k:"shape", s:"rect", x, y:y + rad * .6, w:.06, h:h - rad * 1.2, fill:P.accent, a:1}, b.title ? heading(b.title, path + ".title", x + p + .06, y + p, iw, legible(P.primary, P.soft)) : null, txt(b.text, x + p + .06, y + p + hh, iw, th, {font:F.body, size:T.body, color:ink, path:path + ".text"})].filter(Boolean)};
    }
    if(b.type === "cards"){
      const it = b.items || [], n = it.length || 1, cols = deck ? (n === 4 ? (it.some(x => String(x.text || "").length > 150) ? 2 : 4) : Math.min(3, n)) : Math.min(2, n), g = deck ? .28 : .22, cw = (w - g * (cols - 1)) / cols, p = deck ? .22 : .17, iw = cw - p * 2, rows = [];
      const bar = st.cards === "bar", top = bar ? .07 : 0, H = c => headH(c.title, iw) + textH(c.text, F.body, T.body * (deck ? .92 : 1), iw) + p * 2 + top; for(let r = 0; r < n; r += cols) rows.push(Math.max(...it.slice(r, r + cols).map(H)));
      const bg = st.cards === "outline" ? P.paper : P.soft, ink = contrast(P.ink, bg) >= 4.5 ? P.ink : "#111111", tot = rows.reduce((a, v) => a + v, 0) + g * Math.max(0, rows.length - 1);
      return {h:tot, draw:(x, y) => { const els = []; it.forEach((c, j) => { const r = Math.floor(j / cols), cx = x + (j % cols) * (cw + g), cy = y + rows.slice(0, r).reduce((a, v) => a + v + g, 0), hh = headH(c.title, iw), th = textH(c.text, F.body, T.body * (deck ? .92 : 1), iw);
          els.push({k:"shape", s:"round", x:cx, y:cy, w:cw, h:rows[r], fill:bg, a:1, rad, line:st.cards === "outline" ? P.line : null}); if(bar) els.push({k:"shape", s:"rect", x:cx, y:cy, w:cw, h:.07, fill:[P.primary, P.secondary, P.accent][j % 3], a:1});
          if(c.title) els.push(heading(c.title, `${path}.items.${j}.title`, cx + p, cy + p + top, iw, legible(P.primary, bg))); els.push(txt(c.text, cx + p, cy + p + top + hh, iw, th, {font:F.body, size:T.body * (deck ? .92 : 1), color:ink, path:`${path}.items.${j}.text`})); }); return els; },
        split:room => { let r = 0, h = 0; while(r < rows.length && h + rows[r] <= room){ h += rows[r] + g; r++; } return r && r < rows.length ? [Object.assign({}, b, {items:it.slice(0, r * cols)}), Object.assign({}, b, {items:it.slice(r * cols), from:(b.from || 0) + r * cols})] : null; }};
    }
    if(b.type === "steps"){
      const it = b.items || [], across = deck && it.length <= 4 && it.length > 1, d = deck ? .52 : .4, on = contrast("#ffffff", P.primary) >= 3 ? "#ffffff" : P.ink, dot = (x, y, j) => [{k:"shape", s:"ellipse", x, y, w:d, h:d, fill:P.primary, a:1}, txt(String((b.from || 0) + j + 1), x, y, d, d, {font:F.head, size:deck ? 18 : 14, b:1, color:on, align:"center", mid:1})];
      if(across){ const g = .3, cw = (w - g * (it.length - 1)) / it.length, hs = it.map(c => headH(c.title, cw) + textH(c.text, F.body, T.body * .92, cw)), h = d + .16 + Math.max(...hs);
        return {h, draw:(x, y) => it.flatMap((c, j) => { const cx = x + j * (cw + g), hh = headH(c.title, cw); return [...(j < it.length - 1 ? [{k:"shape", s:"rect", x:cx + d + .12, y:y + d / 2 - .012, w:cw + g - d - .24, h:.024, fill:P.line, a:1}] : []), ...dot(cx, y, j), heading(c.title, `${path}.items.${j}.title`, cx, y + d + .16, cw), txt(c.text, cx, y + d + .16 + hh, cw, hs[j] - hh, {font:F.body, size:T.body * .92, color:P.ink, path:`${path}.items.${j}.text`})]; })}; }
      const iw = w - d - .2, g = deck ? .2 : .19, hs = it.map(c => Math.max(d, headH(c.title, iw) + textH(c.text, F.body, T.body, iw)));
      return {h:hs.reduce((a, v) => a + v + g, 0) - g, draw:(x, y) => { let cy = y; return it.flatMap((c, j) => { const hh = headH(c.title, iw), r = [...dot(x, cy, j), c.title ? heading(c.title, `${path}.items.${j}.title`, x + d + .2, cy + .02, iw) : null, txt(c.text, x + d + .2, cy + hh, iw, hs[j] - hh, {font:F.body, size:T.body, color:P.ink, path:`${path}.items.${j}.text`})]; cy += hs[j] + g; return r.filter(Boolean); }); },
        split:room => { let n = 0, h = 0; while(n < it.length && h + hs[n] <= room){ h += hs[n] + g; n++; } return n && n < it.length ? [Object.assign({}, b, {items:it.slice(0, n)}), Object.assign({}, b, {items:it.slice(n), from:(b.from || 0) + n})] : null; }};
    }
    if(b.type === "facts"){
      const it = (b.items || []).slice(0, 4), g = .25, cw = (w - g * (it.length - 1)) / (it.length || 1); let big = T.big; while(big > 14 && it.some(f => textWidth(String(f.value || ""), F.head, big, 1) > cw * .97)) big -= 1;
      const vh = big * 1.2 / 72, lh = Math.max(0, ...it.map(f => textH(f.label, F.body, T.body * .95, cw)));
      return {h:vh + .05 + lh, draw:(x, y) => it.flatMap((f, j) => { const cx = x + j * (cw + g); return [txt(f.value, cx, y, cw, vh, {font:F.head, size:big, b:1, color:P.head, path:`${path}.items.${j}.value`}), txt(f.label, cx, y + vh + .05, cw, lh, {font:F.body, size:T.body * .95, color:P.muted, path:`${path}.items.${j}.label`})]; })};
    }
    if(b.type === "image"){ const h = {s:deck ? 1.6 : 1.5, m:deck ? 2.8 : 2.8, l:deck ? 4.4 : 4.6}[b.height] || 2.8; return {h, draw:(x, y) => [{k:"image", id:b.asset, x, y, w, h, fit:"contain", path}]}; }
    if(b.type === "table") return table(b, i, C, w, T);
    return {h:0, draw:() => []};
  }
  function table(b, i, C, w, T){
    const {P, st, type} = C, head = b.head || [], rows = b.rows || [], n = Math.max(head.length, ...rows.map(r => r && r.section ? 1 : (r.cells || r).length), 1), deck = type === "deck", size = T.cell, F = st.body, path = `blocks.${i}`, px = deck ? .12 : .09, py = deck ? .07 : .055;
    const first = n === 1 ? w : n === 2 ? w * .42 : Math.max(w * .24, Math.min(w * .34, w / n * 1.35)), cw = Array.from({length:n}, (_, j) => j ? (w - first) / (n - 1) : first), cellH = (t, j, bold) => textH(t, F, size, cw[j] - px * 2, bold) + py * 2, off = b.rowFrom || 0;
    const hh = headH0(b.title, w), th = head.some(Boolean) ? Math.max(...head.map((t, j) => cellH(t, j, 1))) : 0, isSec = r => !!(r && r.section), cells = r => isSec(r) ? [r.section] : r.cells || r, rh = rows.map(r => isSec(r) ? textH(r.section, F, size, w - px * 2, 1) + py * 2 + .02 : Math.max(...cells(r).map((t, j) => cellH(t, j, j === 0)))), nh = b.note ? textH(b.note, F, T.small, w) + .08 : 0;
    function headH0(t, ww){ return t ? textH(t, st.head, T.h, ww, 1) + .09 : 0; }
    const hb = st.table === "lines" ? P.paper : P.primary, hc = st.table === "lines" ? P.head : contrast("#ffffff", P.primary) >= 4.5 ? "#ffffff" : contrast(P.ink, P.primary) >= 4.5 ? P.ink : "#000000";
    const total = hh + th + rh.reduce((a, v) => a + v, 0) + nh;
    return {h:total, draw:(x, y) => {
        const out = []; if(b.title) out.push(txt(b.title, x, y, w, hh - .09, {font:st.head, size:T.h, b:1, color:P.head, path:path + ".title"})); let k = 0; const R = [];
        if(th) R.push({h:th, head:1, cells:cw.map((_, j) => ({t:head[j] || "", b:1, fill:hb, color:hc, align:j ? "center" : "left", path:`${path}.head.${j}`}))});
        rows.forEach((r, ri) => { if(isSec(r)){ k = 0; R.push({h:rh[ri], span:1, cells:[{t:r.section, b:1, fill:P.soft, color:legible(P.primary, P.soft), align:"left", path:`${path}.rows.${ri + off}.section`}]}); return; } const f = st.table === "banded" && k++ % 2 ? mix(P.soft, P.paper, .35) : P.paper; R.push({h:rh[ri], cells:cw.map((_, j) => ({t:cells(r)[j] == null ? "" : cells(r)[j], b:!j, fill:f, color:contrast(P.ink, f) >= 4.5 ? P.ink : "#111111", align:j ? "center" : "left", path:`${path}.rows.${ri + off}.cells.${j}`}))}); });
        out.push({k:"table", x, y:y + hh, w, cw, rows:R, font:F, size, px, py, grid:st.table, line:P.line, strong:P.primary}); if(b.note) out.push(txt(b.note, x, y + total - nh + .08, w, nh - .08, {font:F, size:T.small, color:P.muted, path:path + ".note"})); return out; },
      split:room => { let q = 0, h = hh + th; while(q < rows.length && h + rh[q] <= room){ h += rh[q]; q++; } while(q && isSec(rows[q - 1])) q--; if(q < 2 || q >= rows.length) return null; let sec = null; for(let j = q - 1; j >= 0; j--) if(isSec(rows[j])){ sec = rows[j]; break; }
        return [Object.assign({}, b, {rows:rows.slice(0, q), note:""}), Object.assign({}, b, {rows:rows.slice(q), rowFrom:off + q})]; }};
  }

  // One page as one or more finished sheets: {els, bg, page, first}. C: {type, style, brand, broker, clientName, docName, more}
  function sheets(page, C0){
    const st = C0.style, S = SIZE[C0.type], P = palette(st, C0.brand, C0.broker), C = Object.assign({}, C0, {P, st}), deck = C.type === "deck", K = deck ? "slide" : "guide";
    const logo = (l, x, y, w, h, align) => l && l.id ? {k:"image", id:l.id, x, y, w, h, fit:"contain", align, ratio:l.w && l.h ? l.w / l.h : 0} : null;
    if(page.layout === "cover" || page.layout === "back" || page.layout === "section"){
      const surf = st[K + "_cover"], els = [], isCover = page.layout === "cover", simple = !isCover; let art = surf.art; const bg = surf.bg;
      const sf = simple ? {bg:st[K + "_cover"].bg === "paper" ? "primary" : surf.bg, art:[]} : surf;
      if(simple){ els.push(...surf.art.filter(q => q.s === "circle" || q.s === "ring").slice(0, 3).map(q => Object.assign({}, q, {a:.14, c:"white"})).map(q => shapeEl(q, P, S))); }
      else { const ph = surf.photo; if(ph){ const f = {x:ph.x / 100 * S.w, y:ph.y / 100 * S.h, w:ph.w / 100 * S.w, h:ph.h / 100 * S.h}; if(C.photo && C.photo.id) els.push(Object.assign({k:"image", id:C.photo.id, fit:"cover", s:ph.s, ratio:C.photo.w && C.photo.h ? C.photo.w / C.photo.h : 0}, f)); else { els.push(Object.assign({k:"shape", s:ph.s === "circle" ? "ellipse" : "rect", fill:mix(P.secondary, P.paper, .35), a:1}, f)); const d = Math.min(f.w, f.h); els.push({k:"shape", s:"ellipse", x:f.x + f.w * .62 - d * .3, y:f.y + f.h * .5 - d * .3, w:d * .6, h:d * .6, fill:P.accent, a:.55}, {k:"shape", s:"ellipse", x:f.x + f.w * .34 - d * .22, y:f.y + f.h * .56 - d * .22, w:d * .44, h:d * .44, fill:P.primary, a:.35}); } } els.push(...art.map(q => shapeEl(q, P, S))); }
      const t = simple ? (deck ? {x:7, y:page.layout === "back" ? 22 : 34, w:80, align:"left", size:40} : {x:10, y:page.layout === "back" ? 24 : 36, w:80, align:"left", size:36}) : surf.title, x = t.x / 100 * S.w, w = t.w / 100 * S.w; let y = t.y / 100 * S.h, size = t.size;
      const maxH = S.h * .4; while(size > 22 && textH(page.title, st.head, size, w, 1) > maxH) size -= 2; while(size > 18 && String(page.title || "").split(/\s+/).some(q => textWidth(q, st.head, size, 1) > w * .97)) size -= 2;
      const h1 = textH(page.title, st.head, size, w, 1), s2 = deck ? 20 : 16, h2 = page.sub ? textH(page.sub, st.body, s2, w) : 0, s3 = deck ? 14 : 12, h3 = page.note ? textH(page.note, st.body, s3, w) : 0, H = h1 + (h2 ? .16 + h2 : 0) + (h3 ? .16 + h3 : 0); y = Math.max(.5, Math.min(y, S.h - H - ((C.brand && C.brand.logo) || (C.broker && C.broker.logo) ? (deck ? 1.98 : 2.15) : .9)));
      const ink = inkOver(sf, P, {x, y, w:w * .9, h:H}, S); if(ink.plate) els.push({k:"shape", s:"rect", x:x - .25, y:y - .2, w:w + .4, h:H + .4, fill:ink.plate, a:1});
      const c = ink.color; els.push(txt(page.title, x, y, w, h1, {font:st.head, size, b:1, color:c, align:t.align, path:"title"})); if(h2) els.push(txt(page.sub, x, y + h1 + .16, w, h2, {font:st.body, size:s2, color:c, align:t.align, path:"sub"})); if(h3) els.push(txt(page.note, x, y + h1 + (h2 ? .16 + h2 : 0) + .16, w, h3, {font:st.body, size:s3, color:c, align:t.align, path:"note"}));
      if(page.layout !== "section"){
        // Logos sit on a white plate whenever the page behind them isn't already light.
        const L = [C.brand && C.brand.logo, C.broker && C.broker.logo].filter(l => l && l.id), lh = deck ? .85 : .8, pad = .14, room = Math.min(deck ? 2.7 : 2.4, (S.w - 1.4 - (pad * 2 + .2) * L.length) / Math.max(1, L.length)), wide = L.map(l => Math.max(.5, Math.min(room, lh * (l.w && l.h ? l.w / l.h : 2.4)))), all = wide.reduce((a, v) => a + v + pad * 2, 0) + .2 * (L.length - 1);
        const onDark = (at, lw) => [.1, .5, .9].some(f => lum(under(sf, P, (at + (lw + pad * 2) * f) / S.w * 100, (ly + lh / 2) / S.h * 100, S)) < .75);
        const ly = S.h - lh - (deck ? .75 : .85);
        // Left-aligned covers line the logo itself up with the title, or its plate when it has one.
        let lx = t.align === "right" ? S.w - .7 - all : t.align === "center" ? (S.w - all) / 2 : L.length && !onDark(x, wide[0]) ? x - pad : x;
        for(const [li, l] of L.entries()){ const lw = wide[li], dark = onDark(lx, lw); if(dark) els.push({k:"shape", s:"round", x:lx, y:ly - pad, w:lw + pad * 2, h:lh + pad * 2, fill:"#ffffff", a:1, rad:Math.min(.12, st.corner)}); els.push(logo(l, lx + pad, ly, lw, lh, "center")); lx += lw + pad * 2 + .2; }
      }
      return [{els:els.filter(Boolean), bg:col(sf.bg, P), page, first:true, S}];
    }
    const surf = st[K + "_page"], bar = st.mark === "bar", side = st.mark === "side", mx = deck ? .8 : .8, W = S.w - mx * 2, foot = deck ? 6.95 : 10.4;
    // Shapes on inside pages stay at the edges: anything reaching into the reading area is faded back.
    const quiet = surf.art.map(q => { let into = 0; for(let a = 12; a <= 88; a += 8) for(let b2 = 12; b2 <= 90; b2 += 6) if(hits(q, a, b2, S)) into++; return into ? Object.assign({}, q, {a:Math.min(q.a, .07)}) : q; });
    const T0 = sizes(C.type, 1), tw = W - (side ? .22 : 0), titleH = page.title ? textH(page.title, st.head, T0.title, tw, 1) : 0, subH = page.sub ? textH(page.sub, st.body, T0.body * 1.05, tw) + .07 : 0, top = deck ? .55 : .75, barH = bar ? titleH + subH + (deck ? .62 : .8) : 0;
    const onBar = contrast("#ffffff", P.primary) >= 4.5 ? "#ffffff" : contrast(P.ink, P.primary) >= 4.5 ? P.ink : "#000000";
    function frame(first){
      const els = quiet.map(q => shapeEl(q, P, S)); let y = top;
      if(page.title){ const t = first ? page.title : page.title + (C.lang === "es" ? " (continúa)" : " (continued)"), ty = bar ? (barH - titleH - (first ? subH : 0)) / 2 : top, tx = mx + (side ? .22 : 0);
        if(bar) els.push({k:"shape", s:"rect", x:0, y:0, w:S.w, h:barH, fill:P.primary, a:1}); if(side) els.push({k:"shape", s:"rect", x:mx, y:top + .03, w:.08, h:titleH + (first ? subH : 0) - .04, fill:P.accent, a:1});
        els.push(txt(t, tx, ty, tw, titleH, {font:st.head, size:first ? T0.title : T0.title * .82, b:1, color:bar ? onBar : P.head, path:first ? "title" : null})); if(first && page.sub) els.push(txt(page.sub, tx, ty + titleH + .07, tw, subH - .07, {font:st.body, size:T0.body * 1.05, color:bar ? onBar : P.muted, path:"sub"}));
        y = bar ? barH + .32 : top + titleH + (first ? subH : 0) + .24; if(st.mark === "rule"){ els.push({k:"shape", s:"rect", x:mx, y:y - .12, w:.9, h:.045, fill:P.accent, a:1}); y += .14; } }
      const fs = deck ? 9.5 : 8, onFoot = under({bg:surf.bg, art:quiet}, P, 10, (foot + .3) / S.h * 100, S), fr = under({bg:surf.bg, art:quiet}, P, (S.w - mx - .15) / S.w * 100, (foot + .3) / S.h * 100, S);
      els.push(txt(C.clientName || "", mx, foot + .2, W * .7, .2, {font:st.body, size:fs, color:legible(P.muted, onFoot)}), {k:"num", x:S.w - mx - 1, y:foot + .2, w:1, h:.2, font:st.body, size:fs, color:contrast(P.muted, fr) >= 4.5 ? P.muted : contrast("#ffffff", fr) > contrast(P.ink, fr) ? "#ffffff" : P.ink}); return {els, y};
    }
    const blocks = (page.blocks || []).map((b, i) => ({b, i})), room0 = foot - frame(true).y; let f = 1;
    // A page that is slightly too full gets slightly smaller type; past that it runs onto another sheet.
    // A short page gets slightly larger type so it doesn't look unfinished.
    for(const s of deck ? [1.12, 1, .95, .9] : [1.2, 1.1, 1, .95, .9]){ f = s; const T = sizes(C.type, s), h = blocks.reduce((a, q) => a + block(q.b, q.i, C, W, T).h + T.gap, 0) - T.gap; if(h <= room0 * (s > 1 ? .8 : 1)) break; f = 1; }
    const T = sizes(C.type, f), out = [], queue = blocks.slice(); let fr = frame(true), cur = {els:fr.els, bg:col(surf.bg, P), page, first:true, S, spots:[]}, y = fr.y, empty = true; out.push(cur);
    const next = () => { fr = frame(false); cur = {els:fr.els, bg:col(surf.bg, P), page, first:false, S, spots:[]}; y = fr.y; empty = true; out.push(cur); };
    while(queue.length && out.length < 12){
      const q = queue.shift(), m = block(q.b, q.i, C, W, T), left = foot - y;
      const put = mm => { let els = mm.draw(mx, y); if(q.b.from) els.forEach(e => { if(e.path) e.path = e.path.replace(/\.items\.(\d+)/, (_, n) => `.items.${+n + q.b.from}`); }); cur.els.push(...els); cur.spots.push({i:q.i, x:mx, y, w:W, h:mm.h}); y += mm.h + T.gap; empty = false; };
      if(m.h <= left){ put(m); continue; }
      const sp = m.split && (left > (deck ? 1.5 : 1.8) || empty) ? m.split(left) : null;
      if(sp){ put(block(sp[0], q.i, C, W, T)); queue.unshift({b:sp[1], i:q.i}); next(); } else if(!empty){ queue.unshift(q); next(); } else { put(m); cur.over = true; }
    }
    return out;
  }

  /* ---------- on screen ---------- */
  const px = v => (v * DPI).toFixed(1) + "px";
  const runHtml = rs => rs.map(r => r.b ? `<b>${E(r.t)}</b>` : E(r.t)).join("");
  function textHtml(t){ return parasOf(t).map(p => p.b ? `<p class="bl">${runHtml(p.runs)}</p>` : `<p>${runHtml(p.runs) || "&nbsp;"}</p>`).join(""); }
  // src(id) gives an image's address. edit marks the text a person can click and change.
  function html(sh, src, edit, no){
    const css = e => `left:${px(e.x)};top:${px(e.y)};width:${px(e.w)};height:${px(e.h)};`, ed = (p, t) => edit && p ? ` data-path="${E(p)}" data-raw="${E(t)}" tabindex="0" role="textbox" aria-label="Edit text"` : "";
    const one = e => {
      if(e.k === "shape"){ const f = `background:${e.fill};opacity:${e.a};${e.r && e.s !== "quarter" ? `transform:rotate(${e.r}deg);` : ""}`;
        if(e.s === "circle" || e.s === "ellipse") return `<i style="${css(e)}${f}border-radius:50%"></i>`; if(e.s === "ring") return `<i style="${css(e)}opacity:${e.a};border:${px(e.t)} solid ${e.fill};border-radius:50%;box-sizing:border-box"></i>`; if(e.s === "tri") return `<i style="${css(e)}${f}clip-path:polygon(50% 0,100% 100%,0 100%)"></i>`;
        if(e.s === "line") return `<i style="${css(Object.assign({}, e, {h:Math.max(e.h, .014)}))}${f}"></i>`; if(e.s === "quarter") return `<i style="${css(e)}${f}border-radius:${{0:"100% 0 0 0", 90:"0 100% 0 0", 180:"0 0 100% 0", 270:"0 0 0 100%"}[e.r || 0]}"></i>`;
        return `<i style="${css(e)}${f}${e.s === "round" ? `border-radius:${px(e.rad || .1)};` : ""}${e.line ? `box-shadow:inset 0 0 0 1px ${e.line};` : ""}"></i>`; }
      if(e.k === "image"){ const u = src(e.id); return `<div class="im" style="${css(e)}${e.s === "circle" ? "border-radius:50%;overflow:hidden;" : ""}">${u ? `<img src="${E(u)}" alt="" style="object-fit:${e.fit}">` : ""}</div>`; }
      if(e.k === "num") return `<div class="tx" style="${css(e)}font:${e.size * DPI / 72}px/${LH} ${FONTS[e.font] ? E(FONTS[e.font]) : "Arial"};color:${e.color};text-align:right">${no || ""}</div>`;
      if(e.k === "text") return `<div class="tx${e.mid ? " mid" : ""}"${ed(e.path, e.raw || e.t)} style="${css(e)}--ind:${px(IND(e.size))};--gap:${px(e.size * .45 / 72)};font:${e.b ? "700 " : ""}${(e.size * DPI / 72).toFixed(2)}px/${LH} ${E(FONTS[e.font] || e.font)};color:${e.color};text-align:${e.align || "left"}">${textHtml(e.t) || (edit && e.path ? `<p class="ph">Type here</p>` : "")}</div>`;
      if(e.k === "table"){ const fs = (e.size * DPI / 72).toFixed(2), bd = c => e.grid === "boxed" ? `box-shadow:inset -1px -1px 0 ${e.line}${c ? "" : `,inset 1px 0 0 ${e.line}`};` : ""; let y = e.y, h = "";
        e.rows.forEach(r => { let x = e.x; r.cells.forEach((c, j) => { const w = r.span ? e.w : e.cw[j]; h += `<div class="tx cell"${ed(c.path, c.t)} style="left:${px(x)};top:${px(y)};width:${px(w)};height:${px(r.h)};padding:0 ${px(e.px)};--ind:${px(IND(e.size))};--gap:0px;font:${c.b ? "700 " : ""}${fs}px/${LH} ${E(FONTS[e.font] || e.font)};background:${c.fill};color:${c.color};justify-content:${c.align === "center" ? "center" : "flex-start"};text-align:${c.align};${e.grid !== "boxed" ? `border-bottom:${r.head ? `2px solid ${e.strong}` : `1px solid ${e.line}`};` : bd(j)}"><div>${textHtml(c.t)}</div></div>`; x += w; }); y += r.h; }); return h; }
      return "";
    };
    return `<div class="sheet" style="width:${px(sh.S.w)};height:${px(sh.S.h)};background:${sh.bg}">${sh.els.map(one).join("")}</div>`;
  }

  /* ---------- PowerPoint ---------- */
  async function loadLib(){ if(!window.PptxGenJS) throw new Error("The PowerPoint writer did not load. Reload the page and try again."); return window.PptxGenJS; }
  const H = c => c.replace("#", "").toUpperCase();
  // image(id) resolves {data, w, h}. Everything lands as native, editable PowerPoint objects.
  async function pptx(list, type, meta, image){
    const Lib = await loadLib(), p = new Lib(), S = SIZE[type]; p.defineLayout({name:"PAGE", width:S.w, height:S.h}); p.layout = "PAGE"; p.title = meta.title || ""; p.company = meta.company || ""; p.author = meta.company || "";
    const T = p.ShapeType, pic = new Map(); for(const id of new Set(list.flatMap(s => s.els.filter(e => e.k === "image" && e.id).map(e => e.id)))) try{ pic.set(id, await image(id)); }catch(e){ pic.set(id, null); }
    const missing = [...pic.values()].filter(v => !v).length;
    const runs = (t, o2) => { const ps = parasOf(t), out = []; ps.forEach((q, i) => q.runs.forEach((r, j) => { const last = j === q.runs.length - 1, o3 = {bold:!!(o2.bold || r.b)}; if(q.b && !j) o3.bullet = {indent:Math.round(IND(o2.size) * 72)}; if(q.b && j) o3.bullet = false; if(last && i < ps.length - 1) o3.breakLine = true; if(o2.gap) o3.paraSpaceAfter = i < ps.length - 1 ? o2.gap : 0; out.push({text:r.t, options:o3}); })); return out.length ? out : [{text:"", options:{}}]; };
    list.forEach((sh, n) => {
      const s = p.addSlide(); s.background = {color:H(sh.bg)}; if(sh.first && sh.page.notes) s.addNotes(String(sh.page.notes));
      for(const e of sh.els){
        const b = {x:e.x, y:e.y, w:e.w, h:e.h};
        if(e.k === "shape"){ const f = {fill:{color:H(e.fill), transparency:Math.round((1 - e.a) * 100)}, line:e.line ? {color:H(e.line), width:.75} : {type:"none"}}; if(e.r && e.s !== "quarter") f.rotate = (e.r + 360) % 360;
          if(e.s === "ring") s.addShape(T.ellipse, {x:e.x + e.t / 2, y:e.y + e.t / 2, w:e.w - e.t, h:e.h - e.t, fill:{type:"none"}, line:{color:H(e.fill), width:e.t * 72, transparency:Math.round((1 - e.a) * 100)}});
          else if(e.s === "line") s.addShape(T.rect, Object.assign({}, b, {h:Math.max(e.h, .014)}, f)); else if(e.s === "quarter"){ const turn = e.r === 90 || e.r === 270, w = turn ? e.h : e.w, h = turn ? e.w : e.h; s.addShape("pieWedge", Object.assign({x:e.x + (e.w - w) / 2, y:e.y + (e.h - h) / 2, w, h}, f, e.r ? {rotate:e.r} : {})); }
          else if(e.s === "round" && (e.rad || 0) > .01) s.addShape(T.roundRect, Object.assign({rectRadius:Math.min(e.rad, e.w / 2, e.h / 2)}, b, f)); else s.addShape(e.s === "circle" || e.s === "ellipse" ? T.ellipse : e.s === "tri" ? T.triangle : T.rect, Object.assign({}, b, f)); }
        else if(e.k === "image"){ const im = pic.get(e.id); if(!im) continue; const r = im.w / im.h, box = e.w / e.h; if(e.fit === "cover"){ s.addImage(Object.assign({data:im.data, sizing:{type:"cover", w:e.w, h:e.h}, rounding:e.s === "circle"}, {x:e.x, y:e.y, w:r > box ? e.h * r : e.w, h:r > box ? e.h : e.w / r})); } else { const w = r > box ? e.w : e.h * r, h = r > box ? e.w / r : e.h; s.addImage({data:im.data, x:e.x + (e.w - w) / 2, y:e.y + (e.h - h) / 2, w, h}); } }
        else if(e.k === "num") s.addText(String(n + 1), Object.assign({}, b, {fontFace:e.font, fontSize:e.size, color:H(e.color), align:"right", valign:"top", margin:0}));
        else if(e.k === "text"){ if(!String(e.t).trim()) continue; s.addText(runs(e.t, {bold:e.b, size:e.size, gap:Math.round(e.size * .45)}), Object.assign({}, b, {h:e.h + .04, fontFace:e.font, fontSize:Math.round(e.size * 10) / 10, color:H(e.color), align:e.align || "left", valign:e.mid ? "middle" : "top", margin:0, lineSpacingMultiple:e.mid ? 1 : 1.1, fit:"none"})); }
        else if(e.k === "table"){
          const none = {type:"none"}, ln = {type:"solid", pt:.75, color:H(e.line)}, st = {type:"solid", pt:1.5, color:H(e.strong)};
          s.addTable(e.rows.map(r => r.cells.map(c => ({text:runs(c.t, {bold:c.b, size:e.size}), options:Object.assign({fill:{color:H(c.fill)}, color:H(c.color), align:c.align, valign:"middle", bold:!!c.b, border:e.grid === "boxed" ? [ln, ln, ln, ln] : [none, none, r.head ? st : ln, none]}, r.span ? {colspan:e.cw.length} : {})}))),
            {x:e.x, y:e.y, w:e.w, colW:e.cw, rowH:e.rows.map(r => r.h), fontFace:e.font, fontSize:Math.round(e.size * 10) / 10, margin:[e.py * .5, e.px, e.py * .5, e.px], autoPage:false});
        }
      }
    });
    return {blob:await p.write({outputType:"blob"}), missing};
  }
  return {SIZE, FONTS, TOKENS, BUILTIN, builtin, cleanStyle, palette, wears, sheets, html, pptx, contrast, legible, mix, lum, isHex, parasOf, DPI, _test:{textH, inkOver}};
})();
