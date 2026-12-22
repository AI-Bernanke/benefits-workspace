"use strict";
/* Designer Studio: the looks used for enrollment guides, presentations and other marketing pieces.
   designs/<id>: a saved style (see design.js) plus {id, createdAt, updatedAt}. brand/brokerage: {name, logo:{id,w,h}, primary, secondary, accent, defaultDesign, notices}.
   clients/<id>.brand: {logo, primary, secondary, accent}. Brand holds logos and colors for both; Studio is the screen. */
const Brand = (() => {
  const urls = new Map(), datas = new Map();
  const broker = () => (data.brand || []).find(b => b.id === "brokerage") || {id:"brokerage"};
  // The organization's logo saved again as a client's would show twice on a cover, so it doesn't count as the client's.
  const sameLogo = (a, b) => !!(a && b && a.logo && b.logo) && (a.logo.id === b.logo.id || (a.logo.hash && b.logo.hash ? a.logo.hash === b.logo.hash : a.logo.w === b.logo.w && a.logo.h === b.logo.h && a.primary === b.primary && a.secondary === b.secondary && a.accent === b.accent));
  const ofClient = cid => { const c = data.clients.find(x => x.id === cid), b = (c && c.brand) || {}; return sameLogo(b, broker()) ? {} : b; };
  const src = id => urls.get(id) || "/_blob/" + encodeURIComponent(id);
  async function saveBroker(patch){
    if(!db) throw new Error("You need edit access to change the brokerage's brand.");
    const doc = JSON.parse(JSON.stringify(Object.assign({}, broker(), patch, {id:"brokerage", updatedAt:Date.now()}))); await db.doc("brand/brokerage").set(doc);
    const i = data.brand.findIndex(b => b.id === "brokerage"); if(i >= 0) data.brand[i] = doc; else data.brand.push(doc);
  }
  async function saveClient(cid, patch){
    if(!db) throw new Error("You need edit access to change this client's brand."); const brand = JSON.parse(JSON.stringify(Object.assign({}, ofClient(cid), patch)));
    await db.doc("clients/" + cid).update({brand}); const i = data.clients.findIndex(c => c.id === cid); if(i >= 0) data.clients[i] = Object.assign({}, data.clients[i], {brand});
  }
  const load = blob => new Promise((ok, no) => { const u = URL.createObjectURL(blob), im = new Image(); im.onload = () => ok({im, u}); im.onerror = () => no(new Error("That picture could not be opened. Use a PNG or JPG.")); im.src = u; });
  // Up to three strong colors from a logo, most used first; whites, blacks and greys don't count.
  function colorsOf(cv){
    const n = 60, c = document.createElement("canvas"); c.width = n; c.height = Math.max(1, Math.round(n * cv.height / cv.width)); const g = c.getContext("2d", {willReadFrequently:true}); g.drawImage(cv, 0, 0, c.width, c.height); const d = g.getImageData(0, 0, c.width, c.height).data, b = new Map();
    for(let i = 0; i < d.length; i += 4){ if(d[i + 3] < 200) continue; const [r, gr, bl] = [d[i], d[i + 1], d[i + 2]], mx = Math.max(r, gr, bl), mn = Math.min(r, gr, bl); if(mx - mn < 40 || mn > 225) continue; const k = [r, gr, bl].map(v => v >> 5).join(), e = b.get(k) || {n:0, s:[0, 0, 0]}; e.n++; e.s[0] += r; e.s[1] += gr; e.s[2] += bl; b.set(k, e); }
    const out = []; for(const e of [...b.values()].sort((x, y) => y.n - x.n)){ const c1 = e.s.map(v => v / e.n); if(out.every(o => Math.hypot(...o.map((v, i) => v - c1[i])) > 70)) out.push(c1); if(out.length === 3) break; }
    return out.map(c1 => "#" + c1.map(v => Math.round(v).toString(16).padStart(2, "0")).join(""));
  }
  async function hashOf(blob){ try{ return [...new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer()))].slice(0, 12).map(v => v.toString(16).padStart(2, "0")).join(""); }catch(e){ return undefined; } }
  // Uploads a logo or photo, sized for print. Resolves {id, w, h, colors}.
  async function upload(file, photo){
    if(!/^image\/(png|jpeg|webp|gif|svg\+xml)$/.test(file.type)) throw new Error("Use a PNG, JPG or SVG picture.");
    const assets = await window.claude?.use?.("assets"); if(!assets) throw new Error("You need edit access to upload pictures.");
    const {im, u} = await load(file), max = photo ? 1800 : 1000, w0 = im.naturalWidth || 600, h0 = im.naturalHeight || 300, k = file.type === "image/svg+xml" ? max / Math.max(w0, h0) : Math.min(1, max / Math.max(w0, h0)), cv = document.createElement("canvas");
    cv.width = Math.max(1, Math.round(w0 * k)); cv.height = Math.max(1, Math.round(h0 * k)); cv.getContext("2d").drawImage(im, 0, 0, cv.width, cv.height); URL.revokeObjectURL(u);
    const blob = await new Promise(r => cv.toBlob(r, photo ? "image/jpeg" : "image/png", .86)), a = await assets.upload(blob); urls.set(a.id, URL.createObjectURL(blob)); return {id:a.id, w:cv.width, h:cv.height, hash:photo ? undefined : await hashOf(blob), colors:photo ? [] : colorsOf(cv)};
  }
  // A picture as PowerPoint needs it.
  function forFile(id){
    if(!datas.has(id)) datas.set(id, (async () => { const res = await fetch(src(id)); if(!res.ok) throw new Error("A picture could not be loaded."); const blob = await res.blob(), {im, u} = await load(blob), w = im.naturalWidth, h = im.naturalHeight; URL.revokeObjectURL(u); return {w, h, data:await new Promise((ok, no) => { const f = new FileReader(); f.onload = () => ok(f.result); f.onerror = no; f.readAsDataURL(blob); })}; })().catch(e => { datas.delete(id); throw e; }));
    return datas.get(id);
  }
  // Logo and colors, for the brokerage or a client. who is "broker" or a client id.
  function form(who, title, hint){
    const b = who === "broker" ? broker() : ofClient(who), l = b.logo, sw = (k, name) => `<label class="ds-sw"><input type="color" data-brand="${esc(who)}" data-k="${k}" value="${esc(b[k] || "#c8cfca")}"${b[k] ? "" : ` class="unset"`}><span>${name}</span></label>`;
    return `<div class="ds-brand"><label class="ds-logo${l ? " has" : ""}">${l ? `<img src="${esc(src(l.id))}" alt="${esc(title)} logo">` : `<span>Add logo</span>`}<input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" data-brandlogo="${esc(who)}" aria-label="${l ? "Change" : "Add"} ${esc(title)} logo"></label>
      <div><b>${esc(title)}</b><div class="ds-sws">${sw("primary", "Main")}${sw("secondary", "Second")}${sw("accent", "Accent")}</div>${l && b.handColors ? `<button type="button" class="linkbtn ds-relogo" data-act="brand-logocolors" data-id="${esc(who)}">Use the logo's colors</button>` : ""}<small>${esc(hint)}</small></div></div>`;
  }
  // On a client's guide or presentation: what the organization already puts on it, and the client's own logo if they want one.
  function clientForm(cid, name){
    const o = broker(), c = ofClient(cid), l = c.logo, dots = b => ["primary","secondary","accent"].filter(k => b[k]).map(k => `<i style="background:${esc(b[k])}"></i>`).join("");
    return `<div class="ds-brand ds-org">${o.logo ? `<span class="ds-logo has"><img src="${esc(src(o.logo.id))}" alt="Your organization's logo"></span>` : ""}<div><b>${esc(o.name || "Your organization")}</b>${o.primary ? `<span class="ds-dots">${dots(o)}</span>` : ""}<small>${o.logo || o.primary ? "Already applied. Your organization's logo and colors go on every guide and presentation." : "No logo yet. Add it once in Designer Studio and it goes on every guide and presentation."}</small><button type="button" class="linkbtn ds-relogo" data-act="open-tool" data-id="studio">${o.logo ? "Change in Designer Studio" : "Open Designer Studio"}</button></div></div>
      <details class="ds-cl"${l ? " open" : ""}><summary>${l ? `${esc(name)}'s logo` : `Add ${esc(name)}'s logo too (optional)`}</summary><div class="ds-brand"><label class="ds-logo${l ? " has" : ""}">${l ? `<img src="${esc(src(l.id))}" alt="${esc(name)} logo">` : `<span>Add client logo</span>`}<input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" data-brandlogo="${esc(cid)}" aria-label="${l ? "Change" : "Add"} ${esc(name)} logo"></label>
        <div><small>Sits beside your organization's logo on the cover.</small>${l && c.primary && o.primary ? `<label class="ds-ck"><input type="checkbox" data-brandown="${esc(cid)}"${c.useColors ? " checked" : ""}> <span>Use ${esc(name)}'s colors instead of ours <span class="ds-dots">${dots(c)}</span></span></label>` : ""}${l ? `<button type="button" class="linkbtn ds-relogo" data-act="brand-remove" data-id="${esc(cid)}">Remove this logo</button>` : ""}</div></div></details>`;
  }
  const removeLogo = cid => saveClient(cid, {logo:null, primary:null, secondary:null, accent:null, useColors:false, handColors:false}).then(() => { notice(""); after(); }, err => notice((err && err.message) || "The logo could not be removed.", true));
  const fromLogo = colors => Object.assign({handColors:false}, ...["primary","secondary","accent"].map((k, i) => ({[k]:colors[i] || null})));
  // Goes back to the saved logo's own colors after someone changed them.
  async function logoColors(who){
    const l = (who === "broker" ? broker() : ofClient(who)).logo; if(!l) return;
    try{ const f = await forFile(l.id), im = new Image(); await new Promise((ok, no) => { im.onload = ok; im.onerror = no; im.src = f.data; }); const c = colorsOf(im);
      if(!c.length) throw new Error("No strong colors were found in the logo. Pick them here instead."); await save(who, fromLogo(c)); notice("The logo's colors are back in use."); }
    catch(err){ notice((err && err.message) || "The logo's colors could not be read.", true); } after();
  }
  const save = (who, patch) => who === "broker" ? saveBroker(patch) : saveClient(who, patch);
  let after = () => {};
  document.addEventListener("change", async e => {
    const t = e.target, d = t.dataset || {};
    if(d.brandlogo && t.files && t.files[0]){
      const who = d.brandlogo, f = t.files[0]; t.value = ""; t.closest(".ds-logo")?.classList.add("busy");
      try{ const r = await upload(f), b = who === "broker" ? broker() : ofClient(who), patch = {logo:{id:r.id, w:r.w, h:r.h, hash:r.hash}}; if(who !== "broker" && sameLogo(Object.assign({logo:patch.logo}, fromLogo(r.colors)), broker())){ notice("That's your organization's logo, which is already on everything. This spot is for the client's own logo."); after(); return; }
        const all = "every design, enrollment guide and presentation in the organization";
        // A new logo brings its colors along, unless someone picked the colors by hand.
        if(r.colors.length && !(b.primary && b.handColors)) Object.assign(patch, fromLogo(r.colors)); await save(who, patch);
        notice(who !== "broker" ? "Logo saved. It goes on this client's covers beside yours." : patch.primary ? `Logo saved. The logo and its colors are now on ${all}. Change any color that's off.` : b.primary ? `Logo saved and now on ${all}. Your own colors were kept; choose “Use the logo's colors” to switch.` : `Logo saved and now on ${all}. No strong colors were found in it, so pick your colors here.`); }
      catch(err){ notice((err && err.message) || "The logo could not be saved.", true); } after();
    } else if(d.brandown){ save(d.brandown, {useColors:t.checked}).then(() => after(), err => notice((err && err.message) || "That could not be saved.", true)); }
    else if(d.brand && d.k){ save(d.brand, {[d.k]:t.value, handColors:true}).then(() => after(), err => notice((err && err.message) || "The color could not be saved.", true)); }
  });
  return {broker, ofClient, src, saveBroker, saveClient, upload, forFile, form, clientForm, removeLogo, logoColors, onChange:f => { const p = after; after = () => { p(); f(); }; }};
})();

const Studio = (() => {
  let cur = null, dirty = false, hist = [], options = null, busy = "", ask = "", example = null, err = "", delArmed = null, backArmed = false, refine = "";   // cur: the design open for editing
  const KEYS = ["primary","secondary","accent"], shown = st => { const P = Design.palette(st, null, Brand.broker()); return Object.assign({}, st.colors, {primary:P.primary, secondary:P.secondary, accent:P.accent}); };   // the colors a design is seen in here
  const near = (a, b) => { const v = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)), y = v(b); return Math.hypot(...v(a).map((n, i) => n - y[i])) < 40; };
  // Colors someone asked for win over the brokerage's: the design then keeps its own.
  const settle = st => { const p = Brand.broker().primary; st.brandColors = !p || near(st.colors.primary, p); return st; };
  const clone = x => JSON.parse(JSON.stringify(x)), on = () => state.view === "tools" && state.tool === "studio";
  function redraw(id){ if(on()){ paintTool(); if(id) $(id)?.focus(); } }
  Brand.onChange(() => redraw());
  const saved = () => (data.designs || []).slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)), all = () => [...saved(), ...Design.BUILTIN];
  const find = id => all().find(d => d.id === id) || null, defaultId = () => { const d = Brand.broker().defaultDesign; return find(d) ? d : Design.BUILTIN[0].id; };
  const styleOf = id => Design.cleanStyle(find(id) || find(defaultId()));

  /* ---------- samples ---------- */
  const SAMPLE = {cover:{layout:"cover", title:"Your 2027 Benefits Guide", sub:"Everything you need for open enrollment", note:"November 3 to November 17"},
    page:{layout:"content", title:"Compare your medical plans", sub:"Sample content to show the design.", blocks:[{type:"table", head:["","Gold PPO","Silver HMO"], rows:[{section:"Deductible"},{cells:["Individual","$500","$1,500"]},{cells:["Family","$1,000","$3,000"]},{section:"Services"},{cells:["Doctor visit","$25","$40"]},{cells:["Hospital stay","20%","30%"]}], note:""},{type:"cards", items:[{title:"PPO", text:"See any doctor without a referral."},{title:"HMO", text:"Pick a primary doctor who guides your care."}]},{type:"callout", title:"Good to know", text:"Preventive care is covered at no cost on every plan."}]},
    slide:{layout:"content", title:"Three steps to enroll", sub:"Sample content to show the design.", blocks:[{type:"steps", items:[{title:"Review", text:"See what's new and what each plan costs."},{title:"Choose", text:"Pick the plan that fits your family."},{title:"Enroll", text:"Finish online by November 17."}]},{type:"callout", title:"Good to know", text:"If you do nothing, your current plans carry over."}]}};
  function sample(style, which){
    const deck = which.startsWith("slide"), b = Brand.broker(), pg = which.endsWith("cover") ? Object.assign({}, SAMPLE.cover, deck ? {title:"2027 Open Enrollment"} : {}) : deck ? SAMPLE.slide : SAMPLE.page;
    return Design.sheets(pg, {type:deck ? "deck" : "guide", style, brand:null, broker:b, clientName:b.name || "Your organization"})[0];
  }
  const thumb = (sh, w) => { const k = w / (sh.S.w * Design.DPI); return `<div class="shw" style="width:${w}px;height:${Math.round(sh.S.h * Design.DPI * k)}px"><div style="transform:scale(${k.toFixed(4)})">${Design.html(sh, Brand.src)}</div></div>`; };
  const pair = (st, w) => `<div class="ds-pair">${thumb(sample(st, "guide_cover"), w)}<div>${thumb(sample(st, "slide_cover"), Math.round(w * 1.42))}${thumb(sample(st, "slide_page"), Math.round(w * 1.42))}</div></div>`;

  /* ---------- asking Claude for a look ---------- */
  const HOW = () => `A design has four surfaces: "guide_cover" and "guide_page" (portrait letter, 8.5 x 11 in) and "slide_cover" and "slide_page" (wide slide, 13.33 x 7.5 in). Each has "bg" (a color name) and "art", a list of flat shapes drawn in order, later ones on top.
Positions are percent of the surface: x and w of its width, y and h of its height. Shapes may run off the edges.
- {"s":"rect"|"round"|"tri","x":0,"y":0,"w":100,"h":30,"c":"primary","a":1,"r":0}: x,y is the top left corner, r is rotation in degrees
- {"s":"quarter",...same, "r":0|90|180|270}: a quarter circle whose square corner is bottom right at 0, bottom left at 90, top left at 180, top right at 270
- {"s":"circle","x":80,"y":20,"d":40,"c":"accent","a":0.8}: x,y is the center and d the diameter, as a percent of the WIDTH
- {"s":"ring",...like circle,"t":0.1}: an outline t inches thick
- {"s":"line","x":10,"y":50,"w":80,"h":0,"c":"primary","a":1}: a hairline
"c" is primary, secondary, accent, paper, ink, soft or white. "a" is opacity.
Covers also have "title": {"x","y","w","align":"left|center|right","size":36-64}, where the title, a subtitle and a date line sit (allow about 25% of the height below y), and "photo": null or {"x","y","w","h","s":"rect"|"circle"}, a frame for a picture. Logos go along the bottom, at the title's left edge. Keep the title area on one flat color: busy art goes elsewhere.
Inside pages (guide_page, slide_page) hold text from 9% to 91% across and 7% to 93% down, so their art stays at the very edges and corners, small and quiet. They should clearly belong with the cover.
Other fields: "colors" {"primary","secondary","accent","paper","ink"} as #rrggbb (paper nearly always white or very light, ink nearly black); "head" and "body" fonts from ${Object.keys(Design.FONTS).join(", ")}; "mark" (how page titles are set: none, rule, bar, side); "table" (lines, banded, boxed); "cards" (fill, outline, bar); "corner" 0 to 0.3, in inches; "name" (1 to 3 words); "note" (up to 10 words on the idea).`;
  async function sampleJson(prompt, opts){ const s = await window.claude?.use?.("sample"); if(!s) throw new Error("Claude is not available in this view. Open the page signed in to claude.ai."); return s.json(prompt, Object.assign({modelTier:"complex", cache:false}, opts)); }
  async function exampleImages(file){
    if(/^image\//.test(file.type)) return [file]; if(!/\.pdf$/i.test(file.name)) throw new Error("Use a PDF or a picture for the example.");
    const doc = await docFor(file); return pageImages(doc.pdf, Math.min(3, doc.pages));
  }
  async function make(){
    const want = ask.trim(); if(!want && !example){ err = "Describe the look you want, or add an example to work from."; redraw("dsAsk"); return; }
    err = ""; busy = "Designing three options"; options = null; const mine = make.run = {}; redraw();
    try{
      const b = Brand.broker(), colors = ["primary","secondary","accent"].map(k => b[k]).filter(Boolean), imgs = example ? await exampleImages(example) : null, base = `You are a senior graphic designer at a studio that makes open enrollment guides, presentations and marketing pieces for an employee benefits brokerage.
What they asked for: ${JSON.stringify(want || "Match the attached example.")}
${colors.length ? `The brokerage's own colors are ${colors.join(", ")}. Use them unless the request says otherwise.` : ""}
${imgs ? "The attached images are an example whose feel they like. Take its mood, color relationships and structure; don't copy its logos, pictures or wording." : ""}

${HOW()}
Design with a clear idea drawn from the request, not decoration for its own sake: strong shapes at a confident scale, generous empty space, two or three colors doing the work. Covers need 4 to 16 shapes unless the idea is a restrained one. Check that colors are readable together.`;
      const dirs = ["the most direct reading of the request", "a bolder, more graphic take on it", "a quieter, more refined take on it"], got = await Promise.allSettled(dirs.map(d => sampleJson(`${base}\n\nMake one design: ${d}.\nReturn only JSON: {"name":"","note":"","colors":{},"head":"","body":"","mark":"","table":"","cards":"","corner":0.1,"guide_cover":{"bg":"","art":[],"title":{},"photo":null},"guide_page":{"bg":"","art":[]},"slide_cover":{"bg":"","art":[],"title":{},"photo":null},"slide_page":{"bg":"","art":[]}}`, imgs ? {images:imgs} : {})));
      if(make.run !== mine) return; const ok = got.filter(g => g.status === "fulfilled" && g.value && g.value.guide_cover).map(g => settle(Design.cleanStyle(g.value))); if(!ok.length) throw (got.find(g => g.status === "rejected") || {}).reason || new Error("Claude didn't return a design. Try describing it differently.");
      options = ok; if(ok.length < 3) err = `Only ${ok.length} of the 3 options came back. You can create again for more.`;
    }catch(e){ if(make.run !== mine) return; err = errText(e, "The designs could not be made."); }
    busy = ""; redraw();
  }
  async function change(){
    const want = refine.trim(); if(!want || !cur) return; busy = "Changing the design"; err = ""; const was = cur; redraw();
    try{ const {id, createdAt, updatedAt, ...now} = Object.assign({}, cur, {colors:shown(Design.cleanStyle(cur))}), r = Design.cleanStyle(Object.assign({}, now, await sampleJson(`You are a senior graphic designer refining a design with a client.\n\n${HOW()}\n\nThe design now:\n${JSON.stringify(now)}\n\nWhat they want changed: ${JSON.stringify(want)}\n\nChange only what that calls for and keep everything else the same. Return only JSON holding the top-level fields that change, each complete, such as {"colors":{...},"guide_cover":{...}}.`)));
      if(cur !== was) return; if(KEYS.some(k => r.colors[k] !== now.colors[k])) r.brandColors = false; else r.colors = Object.assign({}, r.colors, Object.fromEntries(KEYS.map(k => [k, was.colors[k]]))); push(); cur = Object.assign(r, id ? {id, createdAt, updatedAt} : {}); refine = ""; }
    catch(e){ err = errText(e, "The design could not be changed."); } busy = ""; redraw("dsRefine");
  }

  /* ---------- saving ---------- */
  const push = () => { hist.push(clone(cur)); if(hist.length > 30) hist.shift(); dirty = true; };
  async function save(asDefault){
    if(!db){ notice("You need edit access to save a design.", true); return; } const id = cur.id || uid(), doc = Object.assign(Design.cleanStyle(cur), {id, createdAt:cur.createdAt || Date.now(), updatedAt:Date.now()});
    try{ await db.doc("designs/" + id).set(clone(doc)); const i = data.designs.findIndex(d => d.id === id); if(i >= 0) data.designs[i] = doc; else data.designs.push(doc); if(asDefault) await Brand.saveBroker({defaultDesign:id}); }
    catch(e){ notice("The design could not be saved. " + ((e && e.message) || ""), true); return; }
    cur = null; dirty = false; hist = []; options = null; notice(asDefault ? `${doc.name} is saved and is now the organization's default design.` : `${doc.name} is saved.`); redraw(); window.scrollTo(0, 0);
  }
  function open(d){ cur = clone(d); if(Design.builtin(d.id)){ cur = Design.cleanStyle(d); cur.from = d.name; cur.name = "Our " + d.name; } hist = []; dirty = false; err = ""; refine = ""; redraw(); window.scrollTo(0, 0); }

  /* ---------- screens ---------- */
  function panel(){
    if(!loaded.designs || !loaded.brand) return `<div class="ds"><div class="head"><div><h1>Designer Studio</h1></div></div><div class="empty">Loading…</div></div>`;
    if(cur) return editor(); const def = defaultId();
    const card = d => { const st = Design.cleanStyle(d), own = !Design.builtin(d.id); return `<li class="ds-card">${pair(st, 118)}<div class="ds-meta"><b>${esc(st.name)}</b>${d.id === def ? `<span class="ds-def">Default</span>` : ""}<small>${esc(st.note)}${Brand.broker().primary && !st.brandColors ? `<br>Keeps its own colors.` : ""}</small></div><div class="cr-row"><button type="button" class="btn small" data-act="ds-open" data-id="${esc(d.id)}">${own ? "Edit" : "Customize"}</button>${d.id === def ? "" : `<button type="button" class="btn small" data-act="ds-default" data-id="${esc(d.id)}">Make default</button>`}${own && d.id !== def ? `<button type="button" class="btn small danger" data-act="ds-del" data-id="${esc(d.id)}">Delete</button>` : ""}</div></li>`; };
    return `<div class="ds"><div class="head"><div><h1>Designer Studio</h1><p>Set the look for your whole organization. Everyone's guides, presentations and marketing pieces use the logo, colors and default design you choose here.</p></div></div>
      ${Brand.form("broker", Brand.broker().name || "Your organization", "Set once for everyone. This logo and these colors go on every design below and on every enrollment guide and presentation, for every client, including ones already made.")}
      <label class="ds-name">Organization name<input class="field" id="dsBroker" value="${esc(Brand.broker().name || "")}" maxlength="80" placeholder="Shown on samples and file details"></label>
      <section class="ds-make"><h2>Create a design</h2><label for="dsAsk">Describe the look you want</label><textarea class="field" id="dsAsk" rows="3" maxlength="1200" placeholder="e.g. Coastal and calm, deep navy with sandy accents, lots of white space, rounded shapes">${esc(ask)}</textarea>
        <div class="cr-row">${busy ? `<span class="mk-busy" role="status"><span class="dot"></span>${esc(busy)}… this can take a minute</span><button type="button" class="btn small" data-act="ds-stop">Cancel</button>` : `<button type="button" class="btn primary" data-act="ds-make">Create three options</button><label class="btn ds-ex">${example ? esc(example.name) : "Add an example (optional)"}<input type="file" id="dsExample" accept=".pdf,image/png,image/jpeg,image/webp"></label>${example ? `<button type="button" class="linkbtn" data-act="ds-noex">Remove</button>` : ""}`}</div>
        ${err ? `<div class="notice bad" role="alert">${esc(err)}</div>` : ""}</section>
      ${options ? `<section><h2>Your options</h2><ul class="ds-grid">${options.map((st, i) => `<li class="ds-card">${pair(st, 118)}<div class="ds-meta"><b>${esc(st.name)}</b><small>${esc(st.note)}</small></div><div class="cr-row"><button type="button" class="btn small primary" data-act="ds-pick" data-id="${i}">Use this one</button></div></li>`).join("")}</ul></section>` : ""}
      ${saved().length ? `<section><h2>Your designs</h2><ul class="ds-grid">${saved().map(card).join("")}</ul></section>` : ""}
      <section><h2>Ready-made designs</h2><ul class="ds-grid">${Design.BUILTIN.map(card).join("")}</ul></section></div>`;
  }
  function editor(){
    const st = Design.cleanStyle(cur), seen = shown(st), sw = (k, n) => `<label class="ds-sw"><input type="color" data-ds="${k}" value="${esc(seen[k])}"><span>${n}</span></label>`, sel = (k, n, opts) => `<label>${n}<select class="field" data-dss="${k}">${opts.map(([v, l]) => `<option value="${esc(v)}"${st[k] === v ? " selected" : ""}>${esc(l)}</option>`).join("")}</select></label>`, fonts = Object.keys(Design.FONTS).map(f => [f, f]);
    return `<div class="ds"><div><button type="button" class="linkbtn" data-act="ds-back">All designs</button></div><div class="head"><div><h1>${esc(st.name)}</h1></div><div class="cx-actions"><button type="button" class="btn" data-act="ds-undo"${hist.length ? "" : " disabled"}>Undo</button><button type="button" class="btn" data-act="ds-save">Save</button><button type="button" class="btn primary" data-act="ds-savedef">Save as default</button></div></div>
      ${err ? `<div class="notice bad" role="alert">${esc(err)}</div>` : ""}
      <form class="ds-ask" id="dsRefineForm"><input class="field" id="dsRefine" value="${esc(refine)}" maxlength="400" placeholder="Say what to change, such as: make the cover bolder and use less orange" aria-label="Say what to change"${busy ? " disabled" : ""}>${busy ? `<span class="mk-busy" role="status"><span class="dot"></span>${esc(busy)}…</span>` : `<button class="btn primary" type="submit">Change it</button>`}</form>
      <div class="ds-edit"><div class="ds-surfs"><figure>${thumb(sample(st, "guide_cover"), 250)}<figcaption>Guide cover</figcaption></figure><figure>${thumb(sample(st, "guide_page"), 250)}<figcaption>Guide page</figcaption></figure><figure class="wide">${thumb(sample(st, "slide_cover"), 516)}<figcaption>Slide cover</figcaption></figure><figure class="wide">${thumb(sample(st, "slide_page"), 516)}<figcaption>Slide</figcaption></figure></div>
        <div class="ds-ctl"><label>Name<input class="field" data-dss="name" id="dsName" value="${esc(st.name)}" maxlength="60"></label><div><span class="ds-l">Colors</span><div class="ds-sws">${sw("primary", "Main")}${sw("secondary", "Second")}${sw("accent", "Accent")}${sw("paper", "Page")}${sw("ink", "Text")}</div></div>
          ${Brand.broker().primary ? `<label class="ds-ck"><input type="checkbox" data-dsc="brandColors"${st.brandColors ? " checked" : ""}> Use our organization's colors</label>` : ""}
          <label class="ds-ck"><input type="checkbox" data-dsc="clientColors"${st.clientColors ? " checked" : ""}> Allow a client's own colors, when that's turned on for the client</label>
          ${sel("head", "Heading font", fonts)}${sel("body", "Text font", fonts)}${sel("mark", "Page titles", [["none","Plain"],["rule","Short line under"],["bar","Color band"],["side","Line beside"]])}${sel("table", "Tables", [["lines","Lines"],["banded","Shaded rows"],["boxed","Boxed"]])}${sel("cards", "Boxes", [["fill","Tinted"],["outline","Outlined"],["bar","Color edge"]])}
          <label>Rounded corners<input type="range" data-dss="corner" min="0" max="0.3" step="0.02" value="${st.corner}"></label></div></div></div>`;
  }
  function click(act, t){
    if(act === "brand-logocolors"){ t.disabled = true; Brand.logoColors(t.dataset.id); return true; }
    if(act === "brand-remove"){ t.disabled = true; Brand.removeLogo(t.dataset.id); return true; }
    if(!act.startsWith("ds-")) return false; const id = t.dataset.id; if(act !== "ds-del") delArmed = null; if(act !== "ds-back") backArmed = false;
    if(act === "ds-make") make(); else if(act === "ds-stop"){ make.run = null; busy = ""; redraw(); } else if(act === "ds-noex"){ example = null; redraw(); }
    else if(act === "ds-pick"){ open(options[+id]); dirty = true; } else if(act === "ds-open") open(find(id)); else if(act === "ds-undo"){ if(hist.length){ cur = hist.pop(); redraw(); } }
    else if(act === "ds-save") save(false); else if(act === "ds-savedef") save(true);
    else if(act === "ds-back"){ if(dirty && !backArmed){ backArmed = true; t.textContent = "Leave without saving?"; return true; } backArmed = false; cur = null; dirty = false; hist = []; redraw(); }
    else if(act === "ds-default") Brand.saveBroker({defaultDesign:id}).then(() => { notice(`${find(id).name} is now the default design.`); redraw(); }, e => notice((e && e.message) || "That could not be saved.", true));
    else if(act === "ds-del"){ if(delArmed !== id){ delArmed = id; t.textContent = "Delete it?"; } else { delArmed = null; db.doc("designs/" + id).delete().then(() => { data.designs = data.designs.filter(d => d.id !== id); redraw(); }, e => notice("The design could not be deleted. " + ((e && e.message) || ""), true)); } }
    return true;
  }
  document.addEventListener("submit", e => { if(e.target.id === "dsRefineForm"){ e.preventDefault(); change(); } });
  document.addEventListener("input", e => { if(e.target.id === "dsAsk") ask = e.target.value; else if(e.target.id === "dsRefine") refine = e.target.value; });
  document.addEventListener("change", e => { const t = e.target, d = t.dataset || {};
    if(t.id === "dsExample"){ example = t.files[0] || null; redraw(); } else if(t.id === "dsBroker") Brand.saveBroker({name:t.value.trim()}).catch(x => notice((x && x.message) || "The name could not be saved.", true));
    else if(cur && d.ds){ push(); if(KEYS.includes(d.ds)){ cur.colors = shown(Design.cleanStyle(cur)); cur.brandColors = false; } cur.colors = Object.assign({}, cur.colors, {[d.ds]:t.value}); redraw(); } else if(cur && d.dss){ push(); cur[d.dss] = d.dss === "corner" ? +t.value : t.value; setTimeout(() => redraw(), 0); } else if(cur && d.dsc){ push(); cur[d.dsc] = t.checked; redraw(); } });
  return {panel, click, all, find, defaultId, styleOf, thumb, sampleJson, exampleImages, guard:() => !on() ? "" : cur && dirty ? "This design isn't saved yet. Click again to leave and discard it, or save it first." : busy ? "Claude is still designing. Click again to leave and cancel it." : "", reset(){ cur = null; dirty = false; hist = []; make.run = null; busy = ""; err = ""; }, _test:{cur:() => cur}};
})();
