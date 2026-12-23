"use strict";
/* Marketing: proposed plans compared with the plan year's current plans (the ones saved in Benefit summaries).
   Groups (mkgroups/<id>) hold proposed plans, which are saved as plans with role "option" and the group's id, so they never show in Benefit summaries.
   Per plan-type tab, one current plan sits on the left and the group's proposed plans of that type to its right.
   Claude judges each proposed value against current (mkcompare/<optionId>--<currentId>), green when better for employees, red when worse.
   Cost: rates per proposed plan, priced on the current plan's enrollment.
   Shares the page's globals: state, data, loaded, db, write, saveGrid, uid, esc, $, notice, go, client, year, plansFor, planCat, the coverage helpers,
   layoutFor, entryRow, secLabel, rowLabel, colLabel, cell, COL_IN, viewYearBody, errText, Premium, Census, Rules, job. */
const Marketing = (() => {
  const running = new Map(), failed = {};
  let adding = false, renaming = false, pendingPaint = false;
  const words = s => String(s || "").toLowerCase().replace(/[^a-z0-9%$.]+/g, " ").trim();
  const byCreated = (a, b) => (a.createdAt || 0) - (b.createdAt || 0);
  const groupsFor = yid => (data.mkgroups || []).filter(g => g.yearId === yid).sort(byCreated);
  const optionsFor = gid => data.plans.filter(p => p.role === "option" && p.groupId === gid).sort(byCreated);
  const optionsInYear = yid => data.plans.filter(p => p.role === "option" && p.yearId === yid);
  const colsOf = p => p.columns && p.columns.length ? p.columns : [{...COL_IN}];
  const money = n => Number(n || 0).toLocaleString("en-US", {style:"currency", currency:"USD"});
  const amount = n => n == null ? "" : Number(n).toLocaleString("en-US", {minimumFractionDigits:2, maximumFractionDigits:2});
  const keyOf = (opt, cur) => `${opt.id}--${cur.id}`;

  // The current plan picked for a tab. Medical keeps the plain type names it was saved with.
  const curKey = (cov, tab) => cov === "medical" ? tab : `${cov}_${tab}`;
  function group(){
    const gs = groupsFor(state.yearId);
    let g = gs.find(x => x.id === state.mkGroup);
    if(!g){ g = gs[0] || null; state.mkGroup = g ? g.id : null; }
    return g;
  }

  /* ---------- comparing with current ---------- */
  // Proposed column -> current column: same network name, else the same position.
  function pairCols(cur, opt){
    const cc = colsOf(cur), out = new Map();
    colsOf(opt).forEach((c, i) => {
      const n = words(colLabel(c));
      const hit = cc.find(x => words(colLabel(x)) === n) || cc[i] || null;
      if(hit) out.set(c.id, hit.id);
    });
    return out;
  }
  // The lines worth judging: both plans have a value. Identical values are "same" without asking.
  function lines(cur, opt, L){
    const pairs = pairCols(cur, opt), out = [];
    for(const s of L.sections) for(const r of s.rows){
      const a = entryRow(cur, r), b = entryRow(opt, r);
      for(const [oc, cc] of pairs){
        const cv = a && a[cc] && a[cc].value, ov = b && b[oc] && b[oc].value;
        if(!cv || !ov) continue;
        const col = colsOf(opt).find(x => x.id === oc);
        out.push({id:`${r.key}|${oc}`, benefit:`${secLabel(s)}: ${rowLabel(r)}`, network:colLabel(col), current:String(cv), proposed:String(ov), same:words(cv) === words(ov)});
      }
    }
    return out;
  }
  function hash(s){ let h = 5381; for(let i = 0; i < s.length; i++) h = (h * 33 + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); }
  // Verdicts for one proposed plan against one current plan: {status, cells:{"row|col":{v, why}}}.
  function verdicts(cur, opt, L){
    const all = lines(cur, opt, L), ask = all.filter(x => !x.same), cells = {};
    for(const x of all) if(x.same) cells[x.id] = {v:"same", why:"Same as current."};
    if(!ask.length) return {status:"ready", cells};
    const sig = hash(JSON.stringify(ask.map(x => [x.id, x.current, x.proposed])) + "|" + Rules.block("marketing"));
    const key = keyOf(opt, cur), doc = (data.mkcompare || []).find(d => d.id === key);
    if(doc && doc.sig === sig){ Object.assign(cells, doc.cells || {}); return {status:"ready", cells}; }
    if(failed[key] && failed[key].sig === sig) return {status:"failed", cells, error:failed[key].msg, key};
    run(key, cur, opt, ask, sig);
    if(doc) Object.assign(cells, doc.cells || {});   // older verdicts stay visible while the new ones come in
    return {status:"running", cells};
  }
  function prompt(cur, opt, ask){
    const cov = covOf(cur), kind = covLower(cov), med = cov === "medical";
    return `You are an employee benefits consultant marketing a client's ${kind} plan. Compare each proposed benefit value with the current plan's value for the same benefit and network, from the point of view of the employees covered by the plan, using your knowledge of how US group ${kind} benefits work.

For each item decide:
- "better": the proposed value costs members less or covers more${med ? " (for example a lower deductible, out-of-pocket maximum, copay or coinsurance; no charge instead of a cost share; deductible waived; covered instead of not covered)" : ". " + COV[cov].better}
- "worse": it costs members more or covers less.
- "same": no real difference to members.
- "unclear": it genuinely depends on use or the information is incomplete.
${med ? `Mixed cost shares need judgement: a flat copay is usually better than coinsurance after the deductible for expensive services such as hospital stays, imaging or surgery, but a small coinsurance can beat a large copay for cheap services. A family amount is judged against the family amount, an individual against the individual.` : "Read each percentage carefully: it may be what the plan pays or what the member pays. Decide from the wording, and answer \"unclear\" when you can't tell or the two are stated differently."}
"why" is one short plain-English sentence, under 15 words, that an HR director would understand. Don't repeat the two values word for word.

Current plan: ${cur.planName || "Untitled"}${cur.carrier ? " (" + cur.carrier + ")" : ""}${COV[cov].types.length ? ", " + (cur.planType || "type not set") : ""}.
Proposed plan: ${opt.planName || "Untitled"}${opt.carrier ? " (" + opt.carrier + ")" : ""}${COV[cov].types.length ? ", " + (opt.planType || "type not set") : ""}.

Return only JSON in this shape: {"cells":[{"id":"","verdict":"better|worse|same|unclear","why":""}]}
${Rules.block("marketing")}
ITEMS:
${JSON.stringify(ask.map(x => ({id:x.id, benefit:x.benefit, network:x.network, current:x.current, proposed:x.proposed})))}`;
  }
  async function run(key, cur, opt, ask, sig){
    if(running.has(key)) return;
    const task = (async () => {
      try{
        const sample = await window.claude?.use?.("sample");
        if(!sample) throw new Error("Claude isn't available in this view, so the plans can't be compared.");
        const res = await sample.json(prompt(cur, opt, ask), {modelTier:"default"});
        const list = res && Array.isArray(res.cells) ? res.cells : [];
        const ids = new Set(ask.map(x => x.id)), cells = {};
        for(const c of list){
          if(!c || !ids.has(c.id)) continue;
          const v = ["better","worse","same","unclear"].includes(c.verdict) ? c.verdict : "unclear";
          cells[c.id] = {v, why:String(c.why || "").trim().slice(0, 160)};
        }
        const doc = {id:key, optionId:opt.id, currentId:cur.id, yearId:opt.yearId, sig, cells, at:Date.now()};
        delete failed[key];
        const i = (data.mkcompare = data.mkcompare || []).findIndex(d => d.id === key);
        if(i >= 0) data.mkcompare[i] = doc; else data.mkcompare.push(doc);
        if(db){ try{ await db.doc("mkcompare/" + key).set(doc); }catch(e){} }
      }catch(e){
        failed[key] = {sig, msg:errText(e, "The comparison failed.")};
      }finally{
        running.delete(key);
        paint();
      }
    })();
    running.set(key, task);
  }

  /* ---------- the screen ---------- */
  function panel(c, y){
    if(!y) return "";
    const head = g => `<div class="panelhead"><h2>Marketing</h2><div class="cx-actions">${g ? `<button class="btn primary" type="button" data-act="mk-upload">Upload proposed plan</button>` : ""}</div></div>`;
    if(!loaded.plans || !loaded.mkgroups) return head(null) + `<div class="empty">Loading…</div>`;
    const gs = groupsFor(y.id), g = group();
    let h = head(g) + `<div class="mk" id="mkRoot">`;
    if(!gs.length){
      h += `<div class="empty mk-start"><p>Put the plans you're marketing into groups, such as the renewal or one carrier's quote. Each group is compared with the current plans saved in Benefit summaries.</p>
        <form class="mk-newform" id="mkNewForm"><label for="mkNewName">Name the first group</label><div><input class="field" id="mkNewName" maxlength="60" placeholder="e.g. Renewal" required autocomplete="off"><button class="btn primary" type="submit">Create group</button></div></form></div></div>`;
      return h;
    }
    h += `<div class="mk-groups" role="tablist" aria-label="Marketing groups">${gs.map(x => `<button type="button" role="tab" class="mk-gtab" aria-selected="${x.id === g.id}" data-act="mk-group" data-id="${esc(x.id)}">${esc(x.name || "Untitled group")}<span class="n">${optionsFor(x.id).length}</span></button>`).join("")}
      ${adding ? `<form class="mk-inline" id="mkNewForm"><input class="field" id="mkNewName" maxlength="60" placeholder="Group name" aria-label="New group name" required autocomplete="off"><button class="btn small primary" type="submit">Add</button><button class="btn small" type="button" data-act="mk-add-cancel">Cancel</button></form>`
        : `<button type="button" class="navadd mk-addg" data-act="mk-add">${PLUS}<span>New group</span></button>`}</div>`;
    h += `<div class="mk-ghead">${renaming ? `<form class="mk-inline" id="mkRenameForm"><input class="field" id="mkRename" maxlength="60" value="${esc(g.name || "")}" aria-label="Group name" required autocomplete="off"><button class="btn small primary" type="submit">Save name</button><button class="btn small" type="button" data-act="mk-rename-cancel">Cancel</button></form>`
      : `<h3>${esc(g.name || "Untitled group")}</h3><button type="button" class="btn small" data-act="mk-rename">Rename</button><button type="button" class="btn small danger" data-act="mk-del-group">Delete group</button>`}</div>`;

    const allOpts = optionsFor(g.id);
    h += covTabsHtml(allOpts);
    const cov = currentCov(), word = covLower(cov), an = /^[aeiou]/i.test(word) ? "an" : "a";
    const currents = plansOfCov(plansFor(y.id), cov), opts = plansOfCov(allOpts, cov);
    if(!currents.length) h += `<p class="notice mk-nocur">No current ${esc(word)} plans are saved in Benefit summaries for ${esc(yearLabel(y))}, so there's nothing to compare with yet. <button type="button" class="linkbtn" data-act="nav-tool" data-id="${esc(y.id)}" data-client="${esc(y.clientId)}" data-sec="summaries">Open Benefit summaries</button></p>`;
    const types = typeOrder(cov).filter(k => currents.some(p => catOf(p) === k) || opts.some(p => catOf(p) === k));
    if(!types.length) return h + `<div class="empty"><p>No ${esc(word)} plans to show yet. Upload a benefit summary, and every plan in it is sorted into its coverage tab.</p>${covRemoveHtml(cov)}</div></div>`;
    if(!types.includes(state.mkTab)) state.mkTab = types.find(k => opts.some(p => catOf(p) === k)) || types[0];
    const tab = state.mkTab, tabWord = tab === "All" ? word : tab === "Other" ? "other " + word : cov === "medical" ? tab : `${tab} ${word}`;
    if(COV[cov].types.length) h += `<div class="ptabs" role="tablist" aria-label="Plan type">${types.map(k => {
      const n = opts.filter(p => catOf(p) === k).length;
      return `<button type="button" role="tab" class="ptab" aria-selected="${tab === k}" data-act="mk-tab" data-id="${k}">${k}${n ? `<span class="n">${n}</span>` : ""}</button>`; }).join("")}</div>`;

    const curs = currents.filter(p => catOf(p) === tab);
    const cur = curs.find(p => p.id === (g.current || {})[curKey(cov, tab)]) || curs[0] || null;
    const shown = opts.filter(p => catOf(p) === tab);
    const L = layoutFor(y.id, cov);
    const V = new Map(cur ? shown.map(o => [o.id, verdicts(cur, o, L)]) : []);
    const busy = [...V.values()].some(v => v.status === "running"), bad = [...V.values()].filter(v => v.status === "failed");
    h += `<div class="mk-legend"><span class="mk-key better">Better than current</span><span class="mk-key worse">Worse than current</span><span>Point at a colored value to see why.</span>
      ${busy ? `<span class="mk-busy" role="status"><span class="dot"></span>Comparing with current…</span>` : ""}
      ${bad.length ? `<span class="mk-fail" role="alert">${esc(bad[0].error)} <button type="button" class="linkbtn" data-act="mk-retry">Try again</button></span>` : ""}</div>`;
    h += grid(cur, curs, shown, L, V, tabWord);
    if(!shown.length) h += `<div class="empty">No proposed ${esc(tabWord)} plans in ${esc(g.name || "this group")} yet. Upload a benefit summary and it will appear to the right of current.</div>`;
    if(cur || shown.length) h += cost(cur, shown, y);
    return h + `</div>`;
  }
  function grid(cur, curs, opts, L, V, tab){
    const plans = [cur, ...opts].filter(Boolean);
    if(!plans.length) return "";
    const width = plans.reduce((n, p) => n + colsOf(p).length, 0);
    const curHead = cur ? `<th class="pgrp first mk-cur" data-planhead="${esc(cur.id)}" colspan="${colsOf(cur).length}"><span class="mk-tag">Current</span>
        ${curs.length > 1 ? `<select class="field mk-cursel" id="mkCurSel" aria-label="Current ${esc(tab)} plan to compare with">${curs.map(p => `<option value="${esc(p.id)}"${p.id === cur.id ? " selected" : ""}>${esc(p.planName || "Untitled plan")}</option>`).join("")}</select>`
          : `<div class="pname">${esc(cur.planName || "Untitled plan")}</div>`}
        <div class="psub">${esc(cur.carrier || "Carrier not set")}</div></th>`
      : "";
    let h = `<div class="scroll"><table class="cmp net mkt"><thead><tr><th class="rowlab" rowspan="2">Benefit</th>${curHead}` + opts.map(p => `
      <th class="pgrp first" data-planhead="${esc(p.id)}" colspan="${colsOf(p).length}"><span class="mk-tag prop">Proposed</span><div class="pname">${esc(p.planName || "Untitled plan")}</div>
        <div class="psub">${esc(p.carrier || "Carrier not set")}</div>${p.sourceFile ? `<div class="psub">From ${esc(p.sourceFile)}</div>` : ""}
        <div class="acts"><button type="button" class="btn small" data-act="edit-plan" data-id="${esc(p.id)}">Edit</button>
        <button type="button" class="btn small danger" data-act="del-plan" data-id="${esc(p.id)}">${confirmDel === p.id ? "Confirm remove" : "Remove"}</button></div></th>`).join("") +
      `</tr><tr class="colrow">` + plans.map(p => colsOf(p).map((c, j) => `<th class="${j ? "" : "first"}" scope="col">${esc(colLabel(c))}</th>`).join("")).join("") + `</tr></thead><tbody>`;
    if(!cur) h = h.replace(`<th class="rowlab" rowspan="2">Benefit</th>`, `<th class="rowlab" rowspan="2">Benefit</th><th class="pgrp first mk-cur mk-none" rowspan="2">No current ${esc(tab)} plan</th>`);
    for(const s of L.sections){
      h += `<tr class="grouprow"><td class="rowlab" style="background:var(--sunk);color:var(--ink);font-weight:700">${esc(secLabel(s))}</td><td colspan="${width + (cur ? 0 : 1)}"></td></tr>`;
      for(const r of s.rows){
        h += `<tr><td class="rowlab">${esc(rowLabel(r))}</td>`;
        if(cur){ const row = entryRow(cur, r); h += colsOf(cur).map((c, j) => `<td class="mk-curcell${j ? "" : " first"}">${row ? cell(row[c.id]) : `<span class="val nil">—</span>`}</td>`).join(""); }
        else h += `<td class="mk-none"></td>`;
        h += opts.map(p => {
          const row = entryRow(p, r), v = V.get(p.id);
          return colsOf(p).map((c, j) => {
            const e = row && row[c.id], j0 = j ? "" : " first";
            if(!e || !e.value) return `<td class="${j0.trim()}"><span class="val nil">—</span></td>`;
            const vd = v && v.cells[`${r.key}|${c.id}`];
            if(vd && (vd.v === "better" || vd.v === "worse"))
              return `<td class="mk-${vd.v}${j0}" title="${esc(vd.why || (vd.v === "better" ? "Better than current" : "Worse than current"))}"><span class="val">${esc(e.value)}</span><span class="sr-only"> (${vd.v} than current${vd.why ? ": " + esc(vd.why) : ""})</span></td>`;
            return `<td class="${(j0 + (vd && vd.why && vd.v !== "same" ? " mk-hint" : "")).trim()}"${vd && vd.why && vd.v === "unclear" ? ` title="${esc(vd.why)}"` : ""}><span class="val">${esc(e.value)}</span></td>`;
          }).join("");
        }).join("") + `</tr>`;
      }
    }
    return h + `</tbody></table></div>`;
  }
  // Cost: each proposed plan priced on the current plan's tiers and enrollment.
  function cost(cur, opts, y){
    if(!cur) return `<section class="pm mk-cost"><div class="panelhead"><h2>Rates and premium</h2></div><p class="pm-note">Premium is priced on the current plan's enrollment or volume, so it needs a current plan of this type.</p></section>`;
    const src = Census.latestCounts(y.id, covOf(cur)), F = Premium.figures(cur, src), tiers = Premium.keysOf(cur), div = Premium.divOf(cur);
    const basis = Premium.basisOf(cur), tiered = basis === "tier", what = tiered ? "enrollment" : Premium.volName(cur).toLowerCase();
    const optMonthly = o => { let m = 0, missing = 0; for(const t of tiers){ const n = F.rows[t].count, r = o.rates && o.rates[t]; if(r != null) m += n / div * r; else if(n) missing += n; } return {m, missing}; };
    const col = opts.length + 2;
    let h = `<section class="pm mk-cost"><div class="panelhead"><h2>Rates and premium</h2></div>
      <p class="pm-note">Rates are monthly${tiered ? "" : basis === "head" ? " per employee" : `, per ${Premium.per(div)} of volume`}. Every plan is priced on ${esc(cur.planName || "the current plan")}'s ${esc(what)}${F.cen && F.cen.name ? " from the census" : ""}. Change ${tiered ? "enrollment" : "it"} in Benefit summaries.</p>
      <div class="scroll"><table class="cmp pmt mkc"><thead><tr><th class="rowlab">${tiered ? "Tier" : basis === "bands" ? "Age" : "Rate"}</th><th>${tiered ? "Enrolled" : esc(Premium.volName(cur))}</th><th><span class="mk-tag">Current</span><div class="pname">${esc(cur.planName || "Untitled plan")}</div></th>${opts.map(o => `<th><span class="mk-tag prop">Proposed</span><div class="pname">${esc(o.planName || "Untitled plan")}</div></th>`).join("")}</tr></thead><tbody>
      <tr class="grouprow"><td class="rowlab" style="background:var(--sunk);color:var(--ink);font-weight:700">Monthly rates</td><td colspan="${col}"></td></tr>`;
    for(const t of tiers){
      const r = F.rows[t];
      h += `<tr><td class="rowlab">${esc(basis === "volume" ? `Per ${Premium.per(div)}` : Premium.keyName(cur, t))}</td><td class="num">${Premium.showCount(cur, r.count)}</td><td class="num">${r.rate != null ? "$" + Premium.rateText(cur, r.rate) : `<span class="val nil">—</span>`}</td>` +
        opts.map(o => {
          const v = o.rates && o.rates[t], cls = v != null && r.rate != null ? (v < r.rate ? " mk-better" : v > r.rate ? " mk-worse" : "") : "";
          return `<td class="num${cls}"><input class="mk-rate" inputmode="decimal" data-plan="${esc(o.id)}" data-tier="${t}" value="${esc(Premium.rateText(cur, v))}" placeholder="0.00" aria-label="${esc(Premium.keyName(cur, t))} rate for ${esc(o.planName || "proposed plan")}"></td>`;
        }).join("") + `</tr>`;
    }
    const curM = F.monthly;
    h += `<tr class="grouprow"><td class="rowlab" style="background:var(--sunk);color:var(--ink);font-weight:700">Premium</td><td colspan="${col}"></td></tr>`;
    const line = (label, f) => `<tr><td class="rowlab">${label}</td><td></td>${f(null)}${opts.map(o => f(o)).join("")}</tr>`;
    h += line("Monthly", o => { if(!o) return `<td class="num"><b>${money(curM)}</b>${F.missing ? `<div class="pm-note">${Premium.missingText(cur, F.missing)}</div>` : ""}</td>`;
      const {m, missing} = optMonthly(o); return `<td class="num"><b>${money(m)}</b>${missing ? `<div class="pm-note">${Premium.missingText(cur, missing)}</div>` : ""}</td>`; });
    h += line("Annual", o => `<td class="num">${money((o ? optMonthly(o).m : curM) * 12)}</td>`);
    h += line("Difference vs current, annual", o => {
      if(!o) return `<td class="num"><span class="val nil">—</span></td>`;
      const {m, missing} = optMonthly(o);
      if(missing || F.missing || !curM) return `<td class="num"><span class="val nil">Needs all rates</span></td>`;
      const d = (m - curM) * 12, pct = curM ? (m - curM) / curM * 100 : 0;
      const cls = d < 0 ? "mk-better" : d > 0 ? "mk-worse" : "";
      return `<td class="num ${cls}"><b>${d > 0 ? "+" : d < 0 ? "−" : ""}${money(Math.abs(d))}</b><div>${d > 0 ? "+" : d < 0 ? "−" : ""}${Math.abs(pct).toFixed(1)}%</div><span class="sr-only">${d < 0 ? " (lower than current)" : d > 0 ? " (higher than current)" : ""}</span></td>`;
    });
    return h + `</tbody></table></div></section>`;
  }

  /* ---------- actions ---------- */
  // Redraw, unless someone is typing in a field here (then redraw when they leave it). force: the action itself finished the typing.
  function paint(force){
    if(state.view !== "year" || state.section !== "marketing") return;
    const a = document.activeElement;
    if(!force && a && a.closest && a.closest("#mkRoot") && /INPUT|SELECT/.test(a.tagName)){ pendingPaint = true; return; }
    pendingPaint = false;
    viewYearBody();
  }
  async function saveDoc(path, doc){
    if(!db){ notice("You need edit access to change marketing groups.", true); return false; }
    try{ await db.doc(path).set(doc); return true; }catch(e){ notice("That change could not be saved. " + ((e && e.message) || ""), true); return false; }
  }
  async function createGroup(name){
    const id = uid(), doc = {id, yearId:state.yearId, clientId:state.clientId, name:name.slice(0, 60), current:{}, createdAt:Date.now()};
    if(!(await saveDoc("mkgroups/" + id, doc))) return;
    if(!data.mkgroups.some(g => g.id === id)) data.mkgroups.push(doc);
    adding = false; state.mkGroup = id; paint(true);
  }
  async function renameGroup(name){
    const g = group(); if(!g) return;
    const doc = Object.assign({}, g, {name:name.slice(0, 60)});
    if(!(await saveDoc("mkgroups/" + g.id, doc))) return;
    Object.assign(g, doc); renaming = false; paint(true);
  }
  async function setCurrent(planId){
    const g = group(); if(!g) return;
    const doc = Object.assign({}, g, {current:Object.assign({}, g.current || {}, {[curKey(currentCov(), state.mkTab)]:planId})});
    Object.assign(g, doc); paint(true);
    await saveDoc("mkgroups/" + g.id, doc);
  }
  async function setRate(input){
    const o = data.plans.find(p => p.id === input.dataset.plan); if(!o) return;
    const n = Premium.parseRate(o, input.value);
    if(Number.isNaN(n)){ notice(`Enter a rate as a dollar amount, like ${Premium.basisOf(o) === "tier" ? "612.40" : "0.125"}.`, true); return; }
    const rates = Object.assign({}, o.rates || {});
    if(n == null) delete rates[input.dataset.tier]; else rates[input.dataset.tier] = n;
    o.rates = rates;
    notice("");
    await saveGrid(o.id, {rates:Object.assign({}, rates, {[input.dataset.tier]:n})});   // null clears one
  }
  function askDeleteGroup(opener){
    const g = group(); if(!g) return;
    const opts = optionsFor(g.id);
    document.getElementById("delDlg")?.remove();
    const dlg = document.createElement("dialog");
    dlg.id = "delDlg"; dlg.className = "dlg"; dlg.setAttribute("aria-labelledby", "delTitle");
    dlg.innerHTML = `<form method="dialog"><h2 id="delTitle">Delete ${esc(g.name || "this group")}?</h2>
      <p>The group and its ${opts.length === 1 ? "proposed plan" : opts.length + " proposed plans"}, with their values, rates and comparisons, will be deleted for the whole team. Current plans in Benefit summaries aren't touched.</p>
      <p><b>This can't be undone.</b></p><p class="dlg-err" id="delErr" role="alert" hidden></p>
      <div class="dlg-acts"><button type="button" class="btn" id="delNo" autofocus>Cancel</button><button type="button" class="btn danger solid" id="delYes">Delete group</button></div></form>`;
    document.body.appendChild(dlg);
    const close = () => { dlg.close(); dlg.remove(); if(opener && document.body.contains(opener)) opener.focus(); };
    dlg.addEventListener("cancel", e => { e.preventDefault(); close(); });
    dlg.addEventListener("click", e => { if(e.target === dlg) close(); });
    dlg.querySelector("#delNo").onclick = close;
    dlg.querySelector("#delYes").onclick = async ev => {
      const b = ev.currentTarget, err = dlg.querySelector("#delErr");
      b.disabled = true; b.textContent = "Deleting…";
      try{ await deleteGroup(g.id); dlg.close(); dlg.remove(); }
      catch(e){ err.textContent = "The group could not be fully deleted. " + ((e && e.message) || "") + " Try again."; err.hidden = false; b.disabled = false; b.textContent = "Try again"; }
    };
    dlg.showModal();
  }
  async function deleteGroup(gid){
    if(!db) throw new Error("You need edit access.");
    for(const p of optionsFor(gid)){
      for(const d of (data.mkcompare || []).filter(x => x.optionId === p.id)) await db.doc("mkcompare/" + d.id).delete();
      await db.doc("plans/" + p.id).delete();
    }
    await db.doc("mkgroups/" + gid).delete();
    data.mkgroups = data.mkgroups.filter(g => g.id !== gid);
    if(state.mkGroup === gid) state.mkGroup = null;
    notice("The group was deleted.");
    paint();
  }
  // Everything Marketing saved for a plan year, for deleting the year.
  async function dropYear(yid){
    for(const d of (data.mkcompare || []).filter(x => x.yearId === yid)) await db.doc("mkcompare/" + d.id).delete();
    for(const p of optionsInYear(yid)) await db.doc("plans/" + p.id).delete();
    for(const g of groupsFor(yid)) await db.doc("mkgroups/" + g.id).delete();
  }
  function click(act, t){
    if(!act.startsWith("mk-")) return false;
    if(act === "mk-group"){ state.mkGroup = t.dataset.id; renaming = false; paint(); }
    else if(act === "mk-tab"){ state.mkTab = t.dataset.id; paint(); }
    else if(act === "mk-add"){ adding = true; paint(); $("mkNewName")?.focus(); }
    else if(act === "mk-add-cancel"){ adding = false; paint(); }
    else if(act === "mk-rename"){ renaming = true; paint(); const i = $("mkRename"); if(i){ i.focus(); i.select(); } }
    else if(act === "mk-rename-cancel"){ renaming = false; paint(); }
    else if(act === "mk-del-group") askDeleteGroup(t);
    else if(act === "mk-retry"){ for(const k in failed) delete failed[k]; paint(); }
    else if(act === "mk-upload"){ job = null; go({view:"upload", section:"marketing", draft:null}); }
    return true;
  }
  document.addEventListener("submit", e => {
    if(e.target.id === "mkNewForm"){ e.preventDefault(); const v = $("mkNewName").value.trim(); if(v) createGroup(v); }
    else if(e.target.id === "mkRenameForm"){ e.preventDefault(); const v = $("mkRename").value.trim(); if(v) renameGroup(v); }
  });
  document.addEventListener("change", e => {
    if(e.target.id === "mkCurSel") setCurrent(e.target.value);
    else if(e.target.classList && e.target.classList.contains("mk-rate")) setRate(e.target).then(() => { if(!document.activeElement || !document.activeElement.classList.contains("mk-rate")) paint(); });
  });
  document.addEventListener("focusout", () => { setTimeout(() => { if(pendingPaint) paint(); }, 0); });

  return {
    panel, click, paint, dropYear, groupsFor, optionsFor, optionsInYear,
    count: yid => optionsInYear(yid).length,
    reset(){ adding = false; renaming = false; }
  };
})();
