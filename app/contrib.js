"use strict";
/* Contribution analysis: who pays what for each plan and tier, by scenario.
   A scenario (contribs/<id>) holds one entry per current plan in slots[planId]: which plan prices it (itself, or a proposed plan
   from Marketing in "as"), how the employer contributes (method + vals[method]), and any enrollment typed just for this scenario.
   Rates come from Benefit summaries or Marketing, enrollment and volume from Benefit summaries or the census. Nothing is copied, so changes there flow through.
   Settings shared by the year sit on the year document: contrib {pay, baseline, acaPct, fpl, wage}.
   Shares the page's globals and the Premium, Marketing and coverage helpers. */
const Contrib = (() => {
  const METHODS = [["split","Percent of employee and dependent cost"],["tier","Percent of each tier"],["flat","Flat dollars per tier"],["base","Same dollars as a base plan"],["ee","Employee pays a set amount"]];
  const METHOD_NAME = Object.assign(Object.fromEntries(METHODS), {pct:"Percent of premium"});
  const PAYS = [52, 26, 24, 12];
  // Percentage and single poverty level (mainland) a calendar-year plan uses for the poverty-level safe harbor.
  const ACA = {2025:[9.02, 15060], 2026:[9.96, 15650], 2027:[10.22, 15960]};
  const PCT_DEFAULT = {life:100, eap:100, vlife:0};   // employer-paid and employee-paid by definition; the rest start unset
  let adding = false, renaming = false, chain = Promise.resolve();
  const money = n => Number(n || 0).toLocaleString("en-US", {style:"currency", currency:"USD"});
  const money0 = n => Number(n || 0).toLocaleString("en-US", {style:"currency", currency:"USD", maximumFractionDigits:0});
  const signed = (n, f) => (n > 0.004 ? "+" : n < -0.004 ? "−" : "") + f(Math.abs(n));
  const clone = x => JSON.parse(JSON.stringify(x));
  const round = (n, d) => Math.round(n * 10 ** d) / 10 ** d;
  const dash = `<span class="val nil">—</span>`;
  const list = yid => (data.contribs || []).filter(s => s.yearId === yid).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  function scenario(){
    const all = list(state.yearId), s = all.find(x => x.id === state.ctScenario) || all[0] || null;
    state.ctScenario = s ? s.id : null; return s;
  }
  function settings(y){
    const c = (y && y.contrib) || {}, m = y && String(yearLabel(y)).match(/20\d\d/), a = m && ACA[m[0]];
    return {pay:PAYS.includes(+c.pay) ? +c.pay : 26, baseline:c.baseline || null, acaPct:c.acaPct != null ? +c.acaPct : a ? a[0] : null, fpl:c.fpl != null ? +c.fpl : a ? a[1] : null, wage:c.wage != null ? +c.wage : null};
  }
  const tiered = p => Premium.basisOf(p) === "tier";
  const methodOf = (p, s) => !tiered(p) ? "pct" : METHODS.some(m => m[0] === s.method) ? s.method : "split";
  const valsOf = (s, m) => (s.vals && s.vals[m]) || {};
  const slotOf = (sc, p) => (sc.slots && sc.slots[p.id]) || {};
  const pctOf = (p, s) => { const v = valsOf(s, "pct").all; return v != null ? v : PCT_DEFAULT[covOf(p)] != null ? PCT_DEFAULT[covOf(p)] : null; };
  const optionsForPlan = p => Marketing.optionsInYear(p.yearId).filter(o => covOf(o) === covOf(p));

  /* ---------- the math ---------- */
  function calc(sc, yid){
    const plans = plansFor(yid), srcs = {}, out = new Map();
    for(const p of plans){
      const s = slotOf(sc, p), cov = covOf(p), opt = s.as ? optionsForPlan(p).find(o => o.id === s.as) || null : null;
      const q = Object.assign({}, p, {rates:opt ? opt.rates || {} : p.rates, enroll:Object.assign({}, p.enroll, s.enroll || {})});
      const F = Premium.figures(q, srcs[cov] || (srcs[cov] = Census.latestCounts(yid, cov)));
      out.set(p.id, {p, s, opt, lost:!!(s.as && !opt), method:methodOf(p, s), F, keys:Premium.keysOf(p), div:Premium.divOf(p), rows:{}});
    }
    const share = (x, k, depth) => {
      const rate = x.F.rows[k].rate; if(rate == null) return null;
      const v = valsOf(x.s, x.method), cap = n => n == null ? null : Math.min(rate, Math.max(0, n));
      if(x.method === "pct"){ const c = pctOf(x.p, x.s); return c == null ? null : rate * c / 100; }
      if(x.method === "tier") return v[k] == null ? null : rate * v[k] / 100;
      if(x.method === "flat") return cap(v[k]);
      if(x.method === "ee") return v[k] == null ? null : cap(rate - v[k]);
      if(x.method === "base"){
        const b = x.s.base && x.s.base !== x.p.id && out.get(x.s.base);
        if(!b || depth || b.method === "base" || !b.F.rows[k]) return null;
        return cap(share(b, k, 1));
      }
      if(k === "EE") return v.self == null ? null : rate * v.self / 100;
      const ee = x.F.rows.EE.rate; if(ee == null || v.self == null || v.dep == null) return null;
      return cap(ee * v.self / 100 + Math.max(0, rate - ee) * v.dep / 100);
    };
    const T = {monthly:0, er:0, ee:0, noRate:[], noShare:[], noPeople:[], cov:{}};
    for(const x of out.values()){
      x.er = 0; x.ee = 0; let people = 0, noRate = false, noShare = false;
      for(const k of x.keys){
        const f = x.F.rows[k], e = share(x, k, 0);
        // Payroll works in cents, so tier shares are rounded to the cent before they are multiplied out.
        const er = e == null ? null : tiered(x.p) ? round(e, 2) : e, ee = er == null ? null : tiered(x.p) ? round(f.rate - er, 2) : f.rate - er;
        x.rows[k] = {count:f.count, rate:f.rate, er, ee};
        people += f.count;
        if(f.count && f.rate == null) noRate = true;
        if(f.count && f.rate != null && er == null) noShare = true;
        if(er != null){ x.er += f.count / x.div * er; x.ee += f.count / x.div * ee; }
      }
      x.monthly = x.F.monthly; x.people = people;
      T.monthly += x.monthly; T.er += x.er; T.ee += x.ee;
      const c = T.cov[covOf(x.p)] = T.cov[covOf(x.p)] || {monthly:0, er:0, ee:0};
      c.monthly += x.monthly; c.er += x.er; c.ee += x.ee;
      if(!people) T.noPeople.push(x); else { if(noRate) T.noRate.push(x); if(noShare) T.noShare.push(x); }
    }
    T.complete = !T.noRate.length && !T.noShare.length && T.monthly > 0;
    return {slots:out, T};
  }
  function baselineOf(y){ const all = list(y.id), b = settings(y).baseline; return all.find(s => s.id === b) || all[0] || null; }
  // Lowest employee-only cost among the medical plans: the figure the affordability tests look at.
  function lowestSelfOnly(C){
    let best = null;
    for(const x of C.slots.values()) if(covOf(x.p) === "medical" && x.rows.EE && x.rows.EE.ee != null && (!best || x.rows.EE.ee < best.ee)) best = {ee:x.rows.EE.ee, x};
    return best;
  }

  /* ---------- saving ---------- */
  function queue(fn){ const r = chain.then(fn); chain = r.catch(() => {}); return r; }
  async function saveScenario(sc){
    if(!db){ notice("You need edit access to change contribution scenarios.", true); return false; }
    const doc = clone(Object.assign({}, sc, {updatedAt:Date.now()}));
    try{ await queue(() => db.doc("contribs/" + sc.id).set(doc)); return true; }
    catch(e){ notice("That change could not be saved. " + ((e && e.message) || ""), true); return false; }
  }
  async function saveSettings(patch){
    const y = year(); if(!y) return;
    const next = Object.assign({}, y.contrib || {}, patch); y.contrib = next;
    if(!db){ notice("You need edit access to change these settings.", true); return; }
    try{ await queue(() => db.doc("years/" + y.id).update({contrib:clone(next)})); }catch(e){ notice("That setting could not be saved. " + ((e && e.message) || ""), true); }
  }
  // Which proposed plan stands in for each current plan when a scenario is priced with a Marketing group.
  // Same plan type only: closest name first, then the one left over. The person can change any of them.
  function fillFrom(gid, slots, yid){
    const opts = Marketing.optionsFor(gid), used = new Set();
    const plans = plansFor(yid), set = (p, o) => { slots[p.id] = Object.assign({}, slots[p.id], {as:o.id}); used.add(o.id); };
    const left = p => opts.filter(o => !used.has(o.id) && covOf(o) === covOf(p) && catOf(o) === catOf(p)), done = new Set();
    for(const p of plans){ const m = Premium._test.match(p.planName, left(p).map(o => ({name:o.planName, o}))); if(m){ set(p, m.o); done.add(p.id); } }
    for(const p of plans) if(!done.has(p.id)){ const l = left(p); if(l.length) set(p, l[0]); }
    return used.size;
  }
  function build(yid, cid, name, copyId, gid){
    const src = copyId && list(yid).find(s => s.id === copyId);
    const sc = {id:uid(), yearId:yid, clientId:cid, name:String(name).trim().slice(0, 60) || "Scenario", slots:src ? clone(src.slots || {}) : {}, createdAt:Date.now()};
    if(gid){ for(const k in sc.slots) delete sc.slots[k].as; fillFrom(gid, sc.slots, yid); }
    return sc;
  }
  async function create(name, copyId, gid){
    const sc = build(state.yearId, state.clientId, name, copyId, gid);
    if(!(await saveScenario(sc))) return;
    if(!data.contribs.some(s => s.id === sc.id)) data.contribs.push(sc);
    adding = false; state.ctScenario = sc.id; repaint();
    if(gid){
      const n = Object.values(sc.slots).filter(s => s.as).length;
      notice(n ? `${plural(n, "plan")} priced with ${(data.mkgroups.find(g => g.id === gid) || {}).name || "the group"}. Check "Priced as" on each plan.` : "No proposed plan in that group matches a current plan's coverage and type, so current rates are used.");
    }
  }
  // The slot being edited, created on first use. Data from the shared store is read-only, so edits go on a copy.
  function editSlot(sc, pid){ sc.slots = clone(sc.slots || {}); return sc.slots[pid] = sc.slots[pid] || {}; }
  function setPath(slot, path, v){
    const keys = path.split("."); let o = slot;
    for(const k of keys.slice(0, -1)) o = o[k] = o[k] || {};
    const last = keys[keys.length - 1]; if(v == null || v === "") delete o[last]; else o[last] = v;
  }

  /* ---------- the screen ---------- */
  const out = (key, html, cls) => `<span data-out="${key}"${cls ? ` class="${cls}"` : ""}>${html}</span>`;
  const field = (id, attrs, value, ph, label, unit) => `<span class="ct-f">${unit === "$" ? "$" : ""}<input class="ct-in" id="${id}" ${attrs} inputmode="decimal" autocomplete="off" value="${esc(value == null ? "" : value)}" placeholder="${esc(ph)}" aria-label="${esc(label)}">${unit === "%" ? "%" : ""}</span>`;
  const select = (id, attrs, opts, cur, label) => `<select class="field ct-sel" id="${id}" ${attrs} aria-label="${esc(label)}">${opts.map(([v, l]) => `<option value="${esc(v)}"${String(v) === String(cur == null ? "" : cur) ? " selected" : ""}>${esc(l)}</option>`).join("")}</select>`;
  function panel(c, y){
    if(!y) return "";
    const head = x => `<div class="panelhead"><h2>Contribution analysis</h2><div class="cx-actions">${x ? `<button class="btn" type="button" data-act="ct-export">Export to Excel</button>` : ""}</div></div>`;
    if(!loaded.plans || !loaded.contribs) return head() + `<div class="empty">Loading…</div>`;
    const plans = plansFor(y.id), go_ = (sec, text) => `<button type="button" class="linkbtn" data-act="nav-tool" data-id="${esc(y.id)}" data-client="${esc(y.clientId)}" data-sec="${sec}">${text}</button>`;
    if(!plans.length) return head() + `<div class="empty"><p>Contributions are worked out on the plans saved in Benefit summaries, and none are saved for ${esc(yearLabel(y))} yet.</p>${go_("summaries", "Open Benefit summaries")}</div>`;
    const all = list(y.id);
    if(!all.length) return head() + `<div class="empty ct-start"><p>Start with how the employer contributes today. Rates and enrollment come from Benefit summaries, so you only enter the employer's share. Then add scenarios, such as the renewal or a new strategy, and compare them.</p>
      <button type="button" class="btn primary" data-act="ct-first">Set up current contributions</button></div>`;
    const sc = scenario(), set = settings(y), base = baselineOf(y), C = calc(sc, y.id), B = base && base.id !== sc.id ? calc(base, y.id) : null;
    let h = head(true) + `<div class="ct" id="ctRoot"><div class="ct-set">
      <label>Paychecks a year ${select("ct-pay", `data-set="pay"`, PAYS.map(n => [n, `${n} (${{52:"weekly",26:"every two weeks",24:"twice a month",12:"monthly"}[n]})`]), set.pay, "Paychecks a year")}</label>
      ${all.length > 1 ? `<label>Compare against ${select("ct-baseline", `data-set="baseline"`, all.map(s => [s.id, s.name]), base.id, "Scenario to compare against")}</label>` : ""}</div>`;
    h += compare(all, base, y);
    h += `<div class="mk-groups" role="tablist" aria-label="Scenarios">${all.map(s => `<button type="button" role="tab" class="mk-gtab" aria-selected="${s.id === sc.id}" data-act="ct-tab" data-id="${esc(s.id)}">${esc(s.name)}</button>`).join("")}
      ${adding ? "" : `<button type="button" class="navadd mk-addg" data-act="ct-add">${PLUS}<span>New scenario</span></button>`}</div>`;
    if(adding){
      const gs = Marketing.groupsFor(y.id).filter(g => Marketing.optionsFor(g.id).length);
      h += `<form class="ct-new" id="ctNewForm"><label>Name<input class="field" id="ctNewName" maxlength="60" placeholder="e.g. Renewal, or 75% employer" required autocomplete="off"></label>
        <label>Start with contributions from ${select("ctNewFrom", "", all.map(s => [s.id, s.name]), sc.id, "Copy contributions from")}</label>
        <label>Price with ${select("ctNewGroup", "", [["", "The same plans and rates"], ...gs.map(g => [g.id, `Marketing: ${g.name}`])], "", "Plans that set the rates")}</label>
        <div><button class="btn small primary" type="submit">Add scenario</button><button class="btn small" type="button" data-act="ct-add-cancel">Cancel</button></div></form>`;
    }
    h += `<div class="mk-ghead">${renaming ? `<form class="mk-inline" id="ctRenameForm"><input class="field" id="ctRename" maxlength="60" value="${esc(sc.name)}" aria-label="Scenario name" required autocomplete="off"><button class="btn small primary" type="submit">Save name</button><button class="btn small" type="button" data-act="ct-rename-cancel">Cancel</button></form>`
      : `<h3>${esc(sc.name)}</h3><button type="button" class="btn small" data-act="ct-rename">Rename</button><button type="button" class="btn small danger" data-act="ct-del">Delete scenario</button>`}</div>`;
    h += `<div class="ct-gaps">${out("gaps", gaps(C, go_))}</div>`;
    const covs = COVERAGES.filter(k => plans.some(p => covOf(p) === k.id)), cov = covs.some(k => k.id === state.cov) ? state.cov : covs[0].id;
    h += `<div class="covbar"><div class="covtabs" role="tablist" aria-label="Coverage">${covs.map(k => `<button type="button" role="tab" class="covtab" id="covtab-${k.id}" aria-selected="${k.id === cov}" data-act="cov-tab" data-id="${k.id}">${esc(k.name)}<span class="n">${plansOfCov(plans, k.id).length}</span></button>`).join("")}</div></div>`;
    for(const p of plansOfCov(plans, cov)) h += card(C.slots.get(p.id), C, B, base, set);
    if(cov === "medical") h += affordability(C, set, y);
    return h + `</div>`;
  }
  function gaps(C, go_){
    const names = a => a.map(x => esc(x.p.planName || "Untitled plan")).join(", "), T = C.T, o = [];
    if(T.noShare.length) o.push(`<b>Employer share not set:</b> ${names(T.noShare)}.`);
    if(T.noRate.length) o.push(`<b>Missing rates:</b> ${names(T.noRate)}. ${T.noRate.some(x => x.opt) ? go_("marketing", "Add them in Marketing") : go_("summaries", "Add them in Benefit summaries")}`);
    if(T.noPeople.length) o.push(`<b>No enrollment or volume yet:</b> ${names(T.noPeople)}. ${go_("summaries", "Add it in Benefit summaries")}`);
    return o.length ? `<div class="notice">${o.map(x => `<div>${x}</div>`).join("")}${T.noShare.length || T.noRate.length ? "<div>Totals leave out what's missing, and changes show once both scenarios are complete.</div>" : ""}</div>` : "";
  }
  const tone = d => d < -0.004 ? "mk-better" : d > 0.004 ? "mk-worse" : "";
  function delta(now, was, ok){
    if(!ok) return `<span class="val nil">Incomplete</span>`;
    const d = (now - was) * 12;
    return `<b>${signed(d, money0)}</b>${was > 0.004 ? `<small>${signed((now - was) / was * 100, n => n.toFixed(1) + "%")}</small>` : ""}`;
  }
  // Annual totals, one column per scenario.
  function compare(all, base, y){
    const R = all.map(s => ({s, T:calc(s, y.id).T})), b = R.find(r => r.s.id === base.id).T;
    const cell = (r, k, html, cls) => `<td class="num ${cls || ""}"><span data-out="cmp-${k}-${r.s.id}">${html}</span></td>`;
    const line = (label, k, f, sum) => `<tr${sum ? ` class="pm-sum"` : ""}><td class="rowlab">${label}</td>${R.map(r => cell(r, k, f(r.T))).join("")}</tr>`;
    const change = (label, k) => `<tr><td class="rowlab">${label}</td>${R.map(r => r.s.id === base.id ? `<td class="num">${dash}</td>` : cell(r, "d" + k, `<span class="${r.T.complete && b.complete ? tone(r.T[k] - b[k]) : ""}">${delta(r.T[k], b[k], r.T.complete && b.complete)}</span>`)).join("")}</tr>`;
    const covs = COVERAGES.filter(c => R.some(r => r.T.cov[c.id]));
    let h = `<div class="scroll"><table class="cmp pmt ct-cmp"><thead><tr><th class="rowlab">Annual cost</th>${R.map(r => `<th class="num"><div class="pname">${esc(r.s.name)}</div>${r.s.id === base.id && all.length > 1 ? `<div class="psub">Compared against</div>` : ""}</th>`).join("")}</tr></thead><tbody>`;
    h += line("Total premium", "p", T => money0(T.monthly * 12)) + line("Employer pays", "er", T => `<b>${money0(T.er * 12)}</b>`, true) + line("Employees pay", "ee", T => `<b>${money0(T.ee * 12)}</b>`, true) +
      line("Employer's share", "sh", T => T.er + T.ee > 0 ? (T.er / (T.er + T.ee) * 100).toFixed(1) + "%" : dash);
    if(all.length > 1) h += change("Change for the employer", "er") + change("Change for employees", "ee");
    if(covs.length > 1){
      h += `<tr class="grouprow"><td class="rowlab" style="background:var(--sunk);color:var(--ink);font-weight:700">Employer pays, by coverage</td>${"<td></td>".repeat(R.length)}</tr>`;
      for(const c of covs) h += line(esc(c.name), "c-" + c.id, T => T.cov[c.id] ? money0(T.cov[c.id].er * 12) : dash);
    }
    return h + `</tbody></table></div>`;
  }
  function card(x, C, B, base, set){
    const {p, s, method} = x, id = p.id, v = valsOf(s, method), name = p.planName || "Untitled plan", at = f => `data-slot="${esc(id)}" data-f="${f}"`;
    const opts = optionsForPlan(p), gname = o => (data.mkgroups.find(g => g.id === o.groupId) || {}).name || "Marketing";
    let h = `<section class="ct-plan" data-ctslot="${esc(id)}"><div class="ct-phead"><div><div class="pname">${esc(name)}</div><div class="psub">${esc([p.carrier, p.planType].filter(Boolean).join(", ") || "Carrier not set")}</div></div>
      ${opts.length ? `<label>Priced as ${select(`ct-${id}-as`, at("as"), [["", `${name} (current)`], ...opts.map(o => [o.id, `${o.planName || "Untitled plan"} (${gname(o)})`])], x.opt ? x.opt.id : "", `Plan that sets the rates for ${name}`)}</label>` : ""}
      ${tiered(p) ? `<label>Employer contributes ${select(`ct-${id}-method`, at("method"), METHODS.filter(m => m[0] !== "base" || [...C.slots.values()].some(o => o.p.id !== id && covOf(o.p) === covOf(p) && tiered(o.p))), method, `How the employer contributes to ${name}`)}</label>` : ""}</div>`;
    if(x.lost) h += `<p class="pm-warn">The proposed plan this used was removed, so current rates are used.</p>`;
    if(method === "split") h += `<p class="ct-line">Employer pays ${field(`ct-${id}-self`, at("vals.split.self"), v.self, "0", `Employer percent of employee cost, ${name}`, "%")} of the employee's cost and ${field(`ct-${id}-dep`, at("vals.split.dep"), v.dep, "0", `Employer percent of dependent cost, ${name}`, "%")} of the added cost for dependents.</p>`;
    if(method === "base"){
      const bases = [...C.slots.values()].filter(o => o.p.id !== id && covOf(o.p) === covOf(p) && o.method !== "base");
      h += `<p class="ct-line">Employer pays the same dollars as for ${select(`ct-${id}-base`, at("base"), [["", "Choose a plan"], ...bases.map(o => [o.p.id, o.p.planName || "Untitled plan"])], s.base, `Base plan for ${name}`)} and employees pay the rest.</p>`;
    }
    if(method === "pct"){
      const pc = pctOf(p, s), unit = Premium.basisOf(p) === "head" ? `${x.people.toLocaleString()} employees covered` : `${money0(x.people)} of ${Premium.volName(p).toLowerCase()}`;
      h += `<p class="ct-line">Employer pays ${field(`ct-${id}-all`, at("vals.pct.all"), pc, "0", `Employer percent of premium, ${name}`, "%")} of the premium on ${unit}.</p>`;
    }
    const b = B && B.slots.get(id), key = k => `${id}-${k}`;
    if(tiered(p)){
      h += `<div class="scroll"><table class="cmp pmt ct-t"><thead><tr><th class="rowlab">Tier</th><th class="num">Enrolled</th><th class="num">Monthly rate</th><th class="num">Employer pays</th><th class="num">Employee pays</th><th class="num">Per paycheck</th>${B ? `<th class="num">Change from ${esc(base.name)}</th>` : ""}</tr></thead><tbody>`;
      for(const k of x.keys){
        const r = x.rows[k], tn = Premium.NAME[k], own = s.enroll && s.enroll[k] != null ? s.enroll[k] : null, dflt = own == null ? r.count : Premium.figures(p, Census.latestCounts(p.yearId, covOf(p))).rows[k].count;
        const er = out(key(k) + "er", r.er == null ? dash : money(r.er)), ee = out(key(k) + "ee", r.ee == null ? dash : `<b>${money(r.ee)}</b>`);
        const br = b && b.rows[k], d = br && br.ee != null && r.ee != null ? (r.ee - br.ee) * 12 / set.pay : null;
        h += `<tr><td class="rowlab">${tn}</td><td class="num">${field(`ct-${id}-n-${k}`, at("enroll." + k) + ` data-int="1"`, own, String(dflt), `${name}, ${tn}, enrolled in this scenario`)}</td><td class="num">${r.rate == null ? dash : money(r.rate)}</td>
          <td class="num">${method === "tier" ? field(`ct-${id}-v-${k}`, at("vals.tier." + k), v[k], "0", `${name}, ${tn}, employer percent`, "%") + `<small>${er}</small>` : method === "flat" ? field(`ct-${id}-v-${k}`, at("vals.flat." + k), v[k], "0.00", `${name}, ${tn}, employer dollars`, "$") : er}</td>
          <td class="num">${method === "ee" ? field(`ct-${id}-v-${k}`, at("vals.ee." + k), v[k], "0.00", `${name}, ${tn}, employee dollars`, "$") : ee}</td>
          <td class="num">${out(key(k) + "pp", r.ee == null ? dash : money(r.ee * 12 / set.pay))}</td>
          ${B ? `<td class="num">${out(key(k) + "dd", d == null ? dash : `<span class="${tone(d)}"><b>${signed(d, money)}</b></span>`)}</td>` : ""}</tr>`;
      }
      h += `</tbody></table></div>`;
    }
    const f = [["Monthly premium", x.monthly], ["Employer pays", x.er], ["Employees pay", x.ee]];
    return h + `<dl class="ct-foot">${f.map(([l, n], i) => `<div><dt>${l}</dt><dd>${out(`${id}-f${i}`, `${money(n)} <small>a month, ${money0(n * 12)} a year</small>`)}</dd></div>`).join("")}</dl></section>`;
  }
  function affordability(C, set, y){
    const at = k => `data-set="${k}"`, low = lowestSelfOnly(C);
    const test = (key, name, limit, need) => {
      let r;
      if(limit == null) r = `<span class="val nil">${need}</span>`;
      else if(!low) r = `Limit is <b>${money(limit)}</b> a month.`;
      else r = low.ee <= limit + 0.004 ? `<span class="ct-ok">Within the limit</span> of <b>${money(limit)}</b> a month.` : `<span class="ct-over">Over the limit</span> of <b>${money(limit)}</b> a month by ${money(low.ee - limit)}.`;
      return `<div><b>${name}</b><p>${out("aca-" + key, r)}</p></div>`;
    };
    const cents = n => round(n, 2);   // matches the monthly limits as published
    const fpl = set.acaPct != null && set.fpl != null ? cents(set.fpl * set.acaPct / 100 / 12) : null, pay = set.acaPct != null && set.wage ? cents(set.wage * 130 * set.acaPct / 100) : null;
    return `<section class="ct-plan ct-aca"><div class="ct-phead"><div><div class="pname">ACA affordability</div><div class="psub">${out("aca-low", low ? `Lowest employee-only cost: ${money(low.ee)} a month, on ${esc((low.x.opt || low.x.p).planName || "Untitled plan")}` : "Set the employer's share to see the lowest employee-only cost.")}</div></div></div>
      <div class="ct-tests">${test("fpl", "Federal poverty level", fpl, "Enter the percentage and poverty level for this plan year.")}${test("pay", "Rate of pay", pay, "Enter the lowest hourly wage to run this test.")}</div>
      <p class="ct-line">Affordability percentage ${field("ct-acaPct", at("acaPct"), set.acaPct, "0", "Affordability percentage", "%")} Poverty level, one person ${field("ct-fpl", at("fpl"), set.fpl == null ? null : set.fpl.toLocaleString("en-US"), "0", "Federal poverty level for one person", "$")} Lowest hourly wage ${field("ct-wage", at("wage"), set.wage == null ? null : set.wage.toFixed(2), "0.00", "Lowest hourly wage", "$")}</p>
      <p class="pm-note">A guide, not a compliance opinion. The test applies to the lowest-cost plan that offers minimum value, so check that this one does. The starting figures suit a calendar-year plan in the mainland US; Alaska, Hawaii and some other plan years use different ones.</p></section>`;
  }
  // Redraw every computed figure in place, leaving the fields alone, so typing never loses its spot.
  function recalc(){
    const root = $("ctRoot"); if(!root) return;
    const t = document.createElement("template"); t.innerHTML = panel(client(), year());
    const fresh = new Map([...t.content.querySelectorAll("[data-out]")].map(e => [e.dataset.out, e.innerHTML]));
    root.querySelectorAll("[data-out]").forEach(e => { const n = fresh.get(e.dataset.out); if(n !== undefined && n !== e.innerHTML) e.innerHTML = n; });
  }
  function repaint(focusId){ if(state.view === "year" && state.section === "contributions"){ viewYearBody(); if(focusId) $(focusId)?.focus(); } }

  /* ---------- events ---------- */
  function read(t){
    const raw = String(t.value).replace(/[$,%\s]/g, ""); if(!raw) return null;
    const n = +raw, pct = /vals\.(split|tier|pct)\./.test(t.dataset.f || "") || t.dataset.set === "acaPct";
    if(!isFinite(n) || n < 0 || (pct && n > 100) || (t.dataset.int && !Number.isInteger(n))) return NaN;
    return t.dataset.int ? n : round(n, 2);
  }
  function apply(t){
    const v = read(t); t.classList.toggle("bad", Number.isNaN(v)); if(Number.isNaN(v)) return false;
    if(t.dataset.set){ const y = year(); y.contrib = Object.assign({}, y.contrib || {}, {[t.dataset.set]:v}); return true; }
    const sc = scenario(); if(!sc) return false;
    const slot = editSlot(sc, t.dataset.slot), f = t.dataset.f;
    // Clearing a share that has a standard starting value means the employer pays nothing, not the starting value again.
    setPath(slot, f, f === "vals.pct.all" && v == null ? 0 : v); return true;
  }
  document.addEventListener("input", e => { if(e.target.classList && e.target.classList.contains("ct-in") && e.target.closest("#ctRoot") && apply(e.target)) recalc(); });
  document.addEventListener("change", e => {
    const t = e.target; if(!t.closest || !t.closest("#ctRoot")) return;
    if(t.classList.contains("ct-in")){
      if(!apply(t)){ notice(/enroll/.test(t.dataset.f || "") ? "Enter a whole number of people, such as 12." : /%/.test(t.parentElement.textContent) ? "Enter a percentage from 0 to 100." : "Enter a dollar amount, such as 125.00."); return; }
      notice("");
      if(t.dataset.set) saveSettings({[t.dataset.set]:read(t)}); else saveScenario(scenario());
      recalc(); return;
    }
    if(t.dataset.set){ saveSettings({[t.dataset.set]:t.dataset.set === "pay" ? +t.value : t.value}); repaint(t.id); return; }
    if(t.dataset.slot){
      const sc = scenario(); setPath(editSlot(sc, t.dataset.slot), t.dataset.f, t.value);
      saveScenario(sc); repaint(t.id);
    }
  });
  document.addEventListener("submit", e => {
    if(e.target.id === "ctNewForm"){ e.preventDefault(); const n = $("ctNewName").value.trim(); if(n) create(n, $("ctNewFrom").value, $("ctNewGroup").value); }
    else if(e.target.id === "ctRenameForm"){ e.preventDefault(); const n = $("ctRename").value.trim(), sc = scenario(); if(n && sc){ sc.name = n.slice(0, 60); renaming = false; saveScenario(sc); repaint(); } }
  });
  let delArmed = null;
  function click(act, t){
    if(!act.startsWith("ct-")) return false;
    if(act !== "ct-del") delArmed = null;
    if(act === "ct-first") create("Current");
    else if(act === "ct-tab"){ state.ctScenario = t.dataset.id; renaming = false; repaint(); }
    else if(act === "ct-add"){ adding = true; repaint("ctNewName"); }
    else if(act === "ct-add-cancel"){ adding = false; repaint(); }
    else if(act === "ct-rename"){ renaming = true; repaint("ctRename"); $("ctRename")?.select(); }
    else if(act === "ct-rename-cancel"){ renaming = false; repaint(); }
    else if(act === "ct-export") exportXlsx();
    else if(act === "ct-del"){
      const sc = scenario(); if(!sc) return true;
      if(delArmed !== sc.id){ delArmed = sc.id; t.textContent = `Delete ${sc.name}?`; return true; }
      delArmed = null;
      if(!db){ notice("You need edit access to delete a scenario.", true); return true; }
      queue(() => db.doc("contribs/" + sc.id).delete()).then(() => { data.contribs = data.contribs.filter(s => s.id !== sc.id); state.ctScenario = null; notice(`${sc.name} was deleted.`); repaint(); },
        e => notice("The scenario could not be deleted. " + ((e && e.message) || ""), true));
    }
    return true;
  }

  /* ---------- Excel: a comparison sheet, then one sheet per scenario, with live formulas ---------- */
  function workbook(y){
    const all = list(y.id), set = settings(y), base = baselineOf(y), wb = XLSX.utils.book_new(), CUR = '"$"#,##0.00', RATE = '"$"#,##0.00##', used = new Set(["comparison"]), sheets = [];
    const N = (v, z) => ({t:"n", v, z}), Fm = (f, v, z) => ({t:"n", f, v, z:z || CUR});
    const sheetName = n => { const b = (String(n).replace(/[\\/?*[\]:']/g, " ").replace(/\s+/g, " ").trim() || "Scenario").slice(0, 28); let s = b, i = 2; while(used.has(s.toLowerCase())) s = `${b} ${i++}`; used.add(s.toLowerCase()); return s; };
    for(const sc of all){
      const C = calc(sc, y.id), rows = [[`${sc.name}, plan year ${yearLabel(y)}`], ["Paychecks a year", N(set.pay, "0")], [],
        ["Coverage", "Plan", "Priced as", "Employer contributes", "Tier or age", "Enrolled or volume", "Rate is per", "Monthly rate", "Employer pays", "Employee pays", "Employee per paycheck", "Monthly premium", "Employer monthly", "Employees monthly"]];
      const first = rows.length + 1;
      for(const cov of COVERAGES) for(const x of C.slots.values()){
        if(covOf(x.p) !== cov.id) continue;
        for(const k of x.keys){
          const r = x.rows[k]; if(!tiered(x.p) && x.keys.length > 1 && !r.count && r.rate == null) continue;
          const i = rows.length + 1, per = r.count / x.div;
          rows.push([cov.name, x.p.planName || "Untitled plan", x.opt ? x.opt.planName : "Current plan", METHOD_NAME[x.method], tiered(x.p) ? Premium.NAME[k] : k === "flat" ? "All" : Premium.keyName(x.p, k), N(r.count, "#,##0"), N(x.div, "#,##0"),
            r.rate == null ? null : N(r.rate, RATE), r.er == null ? null : N(tiered(x.p) ? r.er : round(r.er, 6), RATE), r.er == null ? null : Fm(`H${i}-I${i}`, r.ee, RATE), r.er == null || !tiered(x.p) ? null : Fm(`J${i}*12/$B$2`, r.ee * 12 / set.pay),
            r.rate == null ? null : Fm(`F${i}/G${i}*H${i}`, per * r.rate), r.er == null ? null : Fm(`F${i}/G${i}*I${i}`, per * r.er), r.er == null ? null : Fm(`F${i}/G${i}*J${i}`, per * r.ee)]);
        }
      }
      const last = rows.length, sum = (c, v) => Fm(`SUM(${c}${first}:${c}${last})`, v), T = C.T;
      rows.push([]); rows.push(["Monthly total", ...Array(10).fill(null), sum("L", T.monthly), sum("M", T.er), sum("N", T.ee)]);
      const m = rows.length; rows.push(["Annual total", ...Array(10).fill(null), Fm(`L${m}*12`, T.monthly * 12), Fm(`M${m}*12`, T.er * 12), Fm(`N${m}*12`, T.ee * 12)]);
      if(!T.complete) rows.push([], ["Some rates or employer shares are missing, so totals leave them out."]);
      const ws = XLSX.utils.aoa_to_sheet(rows); ws["!cols"] = [18, 28, 28, 34, 24, 16, 11, 13, 14, 14, 20, 16, 17, 18].map(wch => ({wch}));
      sheets.push({sc, ws, name:sheetName(sc.name), row:m + 1, T});
    }
    const col = i => XLSX.utils.encode_col(i + 1), ref = (s, c) => `'${s.name}'!${c}${s.row}`, bi = sheets.findIndex(s => s.sc.id === base.id), bc = col(bi), b = sheets[bi].T;
    const cmp = [["Annual cost", ...sheets.map(s => s.sc.name)],
      ["Total premium", ...sheets.map(s => Fm(ref(s, "L"), s.T.monthly * 12))], ["Employer pays", ...sheets.map(s => Fm(ref(s, "M"), s.T.er * 12))], ["Employees pay", ...sheets.map(s => Fm(ref(s, "N"), s.T.ee * 12))],
      ["Employer's share", ...sheets.map((s, i) => s.T.er + s.T.ee > 0 ? Fm(`${col(i)}3/(${col(i)}3+${col(i)}4)`, s.T.er / (s.T.er + s.T.ee), "0.0%") : null)]];
    const chg = (label, row, k) => cmp.push([label, ...sheets.map((s, i) => i === bi ? null : s.T.complete && b.complete ? Fm(`${col(i)}${row}-$${bc}$${row}`, (s.T[k] - b[k]) * 12) : "Incomplete")]);
    if(sheets.length > 1){ chg(`Employer change from ${base.name}`, 3, "er"); chg(`Employee change from ${base.name}`, 4, "ee"); }
    const ws = XLSX.utils.aoa_to_sheet(cmp); ws["!cols"] = [{wch:38}, ...sheets.map(() => ({wch:20}))];
    XLSX.utils.book_append_sheet(wb, ws, "Comparison");
    for(const s of sheets) XLSX.utils.book_append_sheet(wb, s.ws, s.name);
    return wb;
  }
  async function exportXlsx(){
    const c = client(), y = year(); if(!y || !list(y.id).length) return;
    if(!window.XLSX){ notice("The spreadsheet writer did not load. Reload the page and try again.", true); return; }
    try{
      const blob = new Blob([XLSX.write(workbook(y), {type:"array", bookType:"xlsx"})]);
      const downloads = await window.claude?.use?.("downloads");
      if(!downloads) throw {message:"Exporting is not available in this view. Open the page signed in to claude.ai."};
      await downloads.save({filename:`${c ? c.name : "Client"} ${yearLabel(y)} contribution analysis`.replace(/[^\w .-]+/g, " ").replace(/\s+/g, " ").trim() + ".xlsx", data:blob});
    }catch(e){ if(!e || e.code !== "declined") notice("The export did not save. " + ((e && e.message) || ""), true); }
  }

  /* ---------- for the chat ---------- */
  // Change one plan's entry in a scenario from plain fields. Returns what changed, for the card; throws in plain words.
  function edit(sc, p, a){
    const slot = editSlot(sc, p.id), done = [], num = (v, what, max) => { const n = Number(String(v).replace(/[$,%\s]/g, "")); if(!isFinite(n) || n < 0 || (max && n > max)) throw new Error(`${what} can't be ${v}.`); return round(n, 2); };
    const name = p.planName || "Untitled plan", note = (what, to) => done.push({what:`${name}, ${what}`, to:String(to)});
    if(a.priced_as !== undefined && a.priced_as !== null){
      const v = String(a.priced_as).trim(), w = v.toLowerCase(), opts = optionsForPlan(p);
      if(!v || w === "current" || w === name.toLowerCase() || v === p.id){ delete slot.as; note("priced as", "current plan"); }
      else { const o = opts.find(x => x.id === v) || opts.find(x => (x.planName || "").toLowerCase() === w); if(!o) throw new Error(`No proposed ${covLower(covOf(p))} plan is called "${v}". Proposed: ${opts.map(x => x.planName).join(", ") || "none"}.`); slot.as = o.id; note("priced as", o.planName); }
    }
    if(!tiered(p)){
      if(a.percent !== undefined && a.percent !== null){ const n = num(a.percent, "The percentage", 100); setPath(slot, "vals.pct.all", n); note("employer pays", n + "%"); }
      else if(a.method || a.tiers) throw new Error(`${covName(covOf(p))} takes one employer percentage of premium: use percent.`);
      return done;
    }
    const m = a.method ? String(a.method) : methodOf(p, slot);
    if(!METHODS.some(x => x[0] === m)) throw new Error(`"${m}" is not a contribution method. Use split, tier, flat, base or ee.`);
    if(a.method && m !== methodOf(p, slot)) note("employer contributes", METHOD_NAME[m].toLowerCase());
    slot.method = m;
    if(m === "split") for(const [f, k, l] of [["employee_percent","self","share of employee cost"],["dependent_percent","dep","share of dependent cost"]]) if(a[f] !== undefined && a[f] !== null){ const n = num(a[f], "The percentage", 100); setPath(slot, "vals.split." + k, n); note(l, n + "%"); }
    if(m === "base" && a.base_plan){
      const w = String(a.base_plan).toLowerCase(), b = plansFor(p.yearId).find(x => x.id !== p.id && covOf(x) === covOf(p) && (x.id === a.base_plan || (x.planName || "").toLowerCase() === w));
      if(!b) throw new Error(`No other current ${covLower(covOf(p))} plan is called "${a.base_plan}".`);
      if(methodOf(b, slotOf(sc, b)) === "base") throw new Error(`${b.planName} follows another plan itself, so it can't be the base plan.`);
      slot.base = b.id; note("same employer dollars as", b.planName);
    }
    const put = (o, path, what, max, unit, int) => { for(const [k0, v] of Object.entries(o || {})){ const k = k0.toUpperCase(); if(!Premium.tiersOf(p).includes(k)) throw new Error(`${name} has no ${k0} tier. Its tiers: ${Premium.tiersOf(p).join(", ")}.`);
      if(v === null){ setPath(slot, path + k, null); note(`${what}, ${Premium.NAME[k].toLowerCase()}`, "cleared"); continue; } const n = int ? Math.round(num(v, "Enrollment")) : num(v, "That amount", max); setPath(slot, path + k, n); note(`${what}, ${Premium.NAME[k].toLowerCase()}`, unit === "%" ? n + "%" : unit === "$" ? money(n) : n); } };
    if(a.tiers){ if(!["tier","flat","ee"].includes(m)) throw new Error(`tiers goes with method tier, flat or ee, and ${name} uses ${m}.`); put(a.tiers, `vals.${m}.`, m === "ee" ? "employee pays" : "employer pays", m === "tier" ? 100 : 0, m === "tier" ? "%" : "$"); }
    if(a.enrollment) put(a.enrollment, "enroll.", "enrolled in this scenario", 0, "", true);
    return done;
  }
  // Figures the chat reads: annual totals and each plan's monthly shares.
  function summary(yid){
    const y = data.years.find(x => x.id === yid), all = list(yid); if(!y || !all.length) return [];
    const set = settings(y), base = baselineOf(y), n2 = n => n == null ? null : round(n, 2);
    return all.map(sc => { const C = calc(sc, yid), T = C.T; return {scenario:sc.name, compared_against:sc.id === base.id || undefined, paychecks_a_year:set.pay, complete:T.complete,
      annual:{premium:n2(T.monthly * 12), employer:n2(T.er * 12), employees:n2(T.ee * 12)},
      missing:T.complete ? undefined : {employer_share:T.noShare.map(x => x.p.planName), rates:T.noRate.map(x => x.p.planName)}, no_enrollment:T.noPeople.length ? T.noPeople.map(x => x.p.planName) : undefined,
      plans:[...C.slots.values()].map(x => ({plan_id:x.p.id, plan:x.p.planName, coverage:covOf(x.p), priced_as:x.opt ? x.opt.planName : "current", method:x.method, settings:x.method === "base" ? {base_plan:(plansFor(yid).find(q => q.id === x.s.base) || {}).planName || null} : x.method === "pct" ? {percent:pctOf(x.p, x.s)} : valsOf(x.s, x.method),
        annual_employer:n2(x.er * 12), annual_employees:n2(x.ee * 12), tiers:tiered(x.p) ? Object.fromEntries(x.keys.map(k => [k, {enrolled:x.rows[k].count, rate:x.rows[k].rate, employer:n2(x.rows[k].er), employee:n2(x.rows[k].ee)}])) : undefined}))}; });
  }
  async function dropYear(yid){ for(const s of list(yid)) await db.doc("contribs/" + s.id).delete(); }
  return {panel, click, list, build, edit, summary, dropYear, settings, count:yid => list(yid).length, reset(){ adding = false; renaming = false; delArmed = null; }, _test:{calc, workbook, lowestSelfOnly}};
})();
