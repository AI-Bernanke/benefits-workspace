"use strict";
/* Start from last year: fills an empty plan year with an earlier year's plans, rows and contributions, and keeps track of which copied plans still need checking.
   The offer sits on the plan year page. The choices are saved first, as years/<id>.copy {id, from, year, plans:[{from, id}], scenario:{from, id} or null, rows, done, at},
   with the new record IDs already picked, so a copy that stops partway can be finished later without doubling anything.
   A copied plan holds `from` {yearId, year, planId, coverage, rates, tierCount, rateUnit, checked, fileYear, replaced}: where it came from, last year's rates for reference,
   and whether someone has checked it. Those rates are only ever shown, never added up. Values still cited to an earlier PDF hold that year's label in `year`.
   On the review screen, a plan read from a PDF can take over a copied plan's record. The person picks which one.
   Shares the page's globals: state, data, loaded, db, dbState, esc, $, plural, notice, go, refresh, plansFor, yearLabel, layoutFor, defaultLayout, cleanLayout, cleanPlan,
   cleanNums, cleanVols, heldPlan, patchPlan, lookTwice, yearDoc, removeNew, render, viewReview, viewYearHome, viewYearBody, the coverage helpers, Premium, Contrib, Marketing and Rules. */
const StartYear = (() => {
  const clone = x => JSON.parse(JSON.stringify(x));
  const nameOf = p => p.planName || "Untitled plan";
  const yearById = id => data.years.find(y => y.id === id) || null;
  let editable = null, asked = false;   // whether this person may change the workspace; null until known
  let running = null;                   // the plan year being filled from this page
  // Another tab can only go by the time: an unfinished copy counts as still running for a minute, unless this tab saw it stop. That is remembered through a reload.
  const RECENT = 60000, failed = new Set(); let tick = 0;
  function stopped(id, on){ failed[on ? "add" : "delete"](id); try{ if(on) sessionStorage.setItem("sy-stopped", id); else sessionStorage.removeItem("sy-stopped"); }catch(e){} }
  function sawStop(id){ if(failed.has(id)) return true; try{ return sessionStorage.getItem("sy-stopped") === id; }catch(e){ return false; } }

  /* ---------- which years are earlier ---------- */
  // The first year in a label: "2026-2027" and "7/1/26 - 6/30/27" are both 2026. null when there is none.
  function firstYear(label){
    const m = String(label || "").match(/(?:^|\D)\d{1,2}([\/.-])\d{1,2}\1(\d{4}|\d{2})(?!\d)|(?:^|\D)((?:19|20)\d{2})(?!\d)/);
    if(!m) return null;
    const n = +(m[2] || m[3]); return n < 100 ? 2000 + n : n;
  }
  // Below zero when a comes before b. Labels without a year, or with the same one, go by the order they were added.
  function order(a, b){
    const x = firstYear(yearLabel(a)), y = firstYear(yearLabel(b));
    return x != null && y != null && x !== y ? x - y : (a.createdAt || 0) - (b.createdAt || 0);
  }
  const anyPlans = yid => data.plans.some(p => p.yearId === yid);
  // Earlier years of the same client that have plans, latest first.
  const earlier = y => data.years.filter(e => e.id !== y.id && e.clientId === y.clientId && order(e, y) < 0 && anyPlans(e.id)).sort((a, b) => order(b, a));
  // The one to offer: the latest with current plans, or the latest with any.
  const latest = list => list.find(e => plansFor(e.id).length) || list[0];

  /* ---------- copied plans ---------- */
  function cleanFrom(f){
    if(!f || typeof f !== "object" || typeof f.yearId !== "string" || typeof f.planId !== "string") return null;
    const cov = COV[f.coverage] ? f.coverage : "medical", tiered = COV[cov].basis === "tier", units = COV[cov].units;
    const out = {yearId:f.yearId.slice(0, 60), year:String(f.year ?? "").slice(0, 40), planId:f.planId.slice(0, 60), coverage:cov, rates:tiered ? cleanNums(f.rates) : cleanVols(f.rates, 4), checked:!!f.checked};
    if(tiered) out.tierCount = [2, 3, 4].includes(+f.tierCount) ? +f.tierCount : 4;
    else out.rateUnit = units && units.includes(+f.rateUnit) ? +f.rateUnit : COV[cov].unit;
    if(f.fileYear) out.fileYear = String(f.fileYear).slice(0, 40);   // the plan's PDF is an earlier year's
    if(f.replaced) out.replaced = true;                              // its benefits now come from this year's PDF
    return out;
  }
  const unchecked = p => !!(p.from && !p.from.checked);
  const toCheck = yid => plansFor(yid).filter(unchecked);
  const yearsIn = plans => [...new Set(plans.map(p => p.from.year))].join(" and ");
  const left = n => `${plural(n, "plan")} left to check`;
  // Coverage-tab order, then plan-type tab.
  const inTabOrder = plans => COVERAGES.flatMap(c => typeOrder(c.id).flatMap(t => plans.filter(p => covOf(p) === c.id && catOf(p) === t)));
  const typeText = p => [covName(covOf(p)), p.planType].filter(Boolean).join(" ");

  /* ---------- the plan year page ---------- */
  function mayEdit(){
    if(!asked){ asked = true; Rules.checkGlobal().then(ok => { editable = ok; refresh(); }); }
    return !!db && editable === true;
  }
  function progress(c){
    const n = c.plans.filter(x => data.plans.some(p => p.id === x.id)).length, all = c.plans.length;
    return n < all ? `${n} of ${plural(all, "plan")} ${all === 1 ? "was" : "were"} copied.` : `${all === 1 ? "The plan was" : `All ${all} plans were`} copied, but not everything else.`;
  }
  function home(y){
    if(!loaded.plans || !loaded.contribs || !loaded.layouts || dbState !== "ready") return "";
    const may = mayEdit(), c = y.copy;
    if(running === y.id) return `<div class="notice sy-note" role="status">Copying…</div>`;
    const age = c && !c.done ? Math.abs(Date.now() - (c.at || 0)) : RECENT;
    if(age < RECENT && !sawStop(c.id)){
      clearTimeout(tick); tick = setTimeout(() => { if(onHome(y.id)) viewYearHome(); }, RECENT - age + 50);
      return `<div class="notice sy-note" id="syNote" tabindex="-1" role="status"><span><b>Being copied now</b> Plans from ${esc(c.year)} are on their way. This page updates by itself.</span></div>`;
    }
    if(c && !c.done) return `<div class="notice bad sy-note" id="syNote" tabindex="-1"><span>Copying from ${esc(c.year)} didn't finish. ${progress(c)}</span>${may ? `<button type="button" class="btn small" id="syFinish" data-act="sy-finish">Finish copying</button>` : ""}</div>`;
    const todo = toCheck(y.id);
    if(todo.length){
      const blank = todo.every(p => !Object.keys(p.rates).length);
      return `<div class="notice sy-note" id="syNote" tabindex="-1"><span><b>${left(todo.length)}</b> Copied from ${esc(yearsIn(todo))}. ${blank ? "Rates are blank. " : ""}Upload the renewal, or check each plan by hand.</span><button type="button" class="btn small" id="syCheck" data-act="sy-check">Check plans</button></div>`;
    }
    if(!may || anyPlans(y.id) || Contrib.count(y.id)) return "";
    const from = latest(earlier(y)); if(!from) return "";
    const label = esc(yearLabel(from));
    return `<div class="empty sy-offer"><p>This plan year is empty. Copy plans, contributions and layout from ${label}, then update what changed.</p><button type="button" class="btn primary" id="syOffer" data-act="sy-open">Start from ${label}</button></div>`;
  }
  const onHome = yid => state.view === "yearhome" && state.yearId === yid;

  /* ---------- the window ---------- */
  function openWindow(y){
    const years = earlier(y), first = latest(years); if(!first) return;
    $("syDlg")?.remove();
    const dlg = document.createElement("dialog"), into = esc(yearLabel(y));
    dlg.id = "syDlg"; dlg.className = "dlg"; dlg.setAttribute("aria-labelledby", "syTitle");
    dlg.innerHTML = `<form method="dialog"><h2 id="syTitle" tabindex="-1">Start from an earlier plan year</h2>
      ${years.length > 1 ? `<label class="sy-field">Copy from<select class="field" id="syYear">${years.map(e => `<option value="${esc(e.id)}"${e === first ? " selected" : ""}>${esc(yearLabel(e))}</option>`).join("")}</select></label>` : `<p>Copying from ${esc(yearLabel(first))} into ${into}.</p>`}
      <div id="syBody"></div>
      <p class="dlg-err" id="syErr" role="alert" hidden></p>
      <div class="dlg-acts"><button type="button" class="btn" id="syNo">Cancel</button><button type="button" class="btn primary" id="syGo"></button></div></form>`;
    document.body.appendChild(dlg);
    const el = id => dlg.querySelector("#" + id), err = el("syErr"), go_ = el("syGo"), no = el("syNo");
    let from = first, choice = null, saved = false, busy = false;   // saved: the choices are stored, so only finishing them makes sense now
    const say = m => { err.textContent = m; err.hidden = !m; };
    const controls = off => dlg.querySelectorAll("input,select,button").forEach(x => { x.disabled = off; });
    const fill = () => { el("syBody").innerHTML = body(y, from); go_.textContent = `Start from ${yearLabel(from)}`; say(""); };
    const close = () => { if(busy) return; if(dlg.open) dlg.close(); dlg.remove(); if(!yearById(y.id)) render(); else if(onHome(y.id)) viewYearHome(); ($("syOffer") || $("syNote"))?.focus(); };
    // The browser can close a dialog on a second Escape whatever "cancel" says, so the key itself is stopped while saving.
    dlg.addEventListener("keydown", e => { if(e.key === "Escape" && busy) e.preventDefault(); });
    dlg.addEventListener("cancel", e => { e.preventDefault(); close(); });
    // The second half of a double click on the page's button lands in here. It must not untick a plan, move the focus or close the window it just opened.
    const opened = Date.now(), stray = e => { if(e.detail > 1 && Date.now() - opened < 1000){ e.preventDefault(); e.stopPropagation(); } };
    dlg.addEventListener("mousedown", stray, true); dlg.addEventListener("click", stray, true);
    dlg.addEventListener("click", e => { if(e.target === dlg) close(); });
    no.onclick = close;
    if(el("syYear")) el("syYear").onchange = e => { from = yearById(e.target.value) || from; fill(); };
    go_.onclick = async () => {
      if(busy) return;
      if(running){ say("Another plan year is still being copied. Try again in a moment."); return; }
      if(!saved){
        const picked = [...dlg.querySelectorAll("[data-syplan]:checked")].map(x => x.dataset.syplan);
        if(!picked.length){ say("Tick at least one plan."); dlg.querySelector("[data-syplan]")?.focus(); return; }
        choice = plan(y, from, picked, el("syScenario") ? el("syScenario").value : "", choice && choice.id);
      }
      const first = !saved; busy = true; running = y.id; say(""); controls(true); go_.textContent = "Copying…"; el("syTitle").focus();
      try{
        if(!saved){
          const stop = await blocked(y, choice.id);
          if(stop){ busy = false; say(stop); no.disabled = false; no.textContent = "Close"; no.focus(); go_.textContent = `Start from ${yearLabel(from)}`; return; }
          await setYear(y, {copy:choice}); saved = true;
          const now_ = (await db.doc("years/" + y.id).get()).data();
          if(now_ && now_.copy && now_.copy.id !== choice.id){ busy = false; say(`Someone else just started copying into ${yearLabel(y)}. Close this window to see it.`); no.disabled = false; no.textContent = "Close"; no.focus(); go_.textContent = `Start from ${yearLabel(from)}`; return; }
        }
        const lost = await run(y, choice, first);
        busy = false; running = null; dlg.close(); dlg.remove(); landed(y, lost);
      }catch(e){
        console.error("Copying the plan year failed", e);
        busy = false;
        if(e && e.gone){ say(e.message); go_.textContent = "Start from " + yearLabel(from); no.disabled = false; no.textContent = "Close"; no.focus(); return; }
        if(saved){ stopped(choice.id, true); say(`${progress(choice)} Try again to finish. Nothing will be copied twice.`); no.disabled = go_.disabled = false; no.textContent = "Close"; }
        else { controls(false); say("Nothing was copied. " + (await refused(e) ? "You need edit access to this workspace." : `${(e && e.message) || "The workspace did not answer."} Try again.`)); }
        go_.textContent = "Try again"; go_.focus();
      }finally{ running = null; }
    };
    fill(); dlg.showModal(); el("syTitle").focus();
  }
  function body(y, from){
    const label = esc(yearLabel(from)), scs = Contrib.list(from.id), base = scs.find(s => s.id === Contrib.settings(from).baseline) || scs[0];
    const row = (p, on) => `<label><input type="checkbox" data-syplan="${esc(p.id)}"${on ? " checked" : ""}><span>${esc(nameOf(p))} <small>${esc([typeText(p), p.carrier].filter(Boolean).join(", "))}</small></span></label>`;
    const set = (title, hint, plans, on) => plans.length ? `<fieldset class="sy-set"><legend>${title}</legend>${hint ? `<p>${hint}</p>` : ""}<div class="oe-chips">${inTabOrder(plans).map(p => row(p, on)).join("")}</div></fieldset>` : "";
    const own = data.layouts.some(l => l.id === y.id || l.yearId === y.id);
    return set("Current plans", "", plansFor(from.id), true) + set("Proposed plans from Marketing", "Tick the ones the client moved to, and untick the plans they replace.", Marketing.optionsInYear(from.id), false) +
      (scs.length ? `<label class="sy-field">Contributions from<select class="field" id="syScenario">${scs.map(s => `<option value="${esc(s.id)}"${s === base ? " selected" : ""}>${esc(s.name)}</option>`).join("")}<option value="">Don't copy contributions</option></select></label>` : `<p>${label} has no contributions to copy.</p>`) +
      `<p>Rates start blank, with the ${label} rates shown for reference. Census, enrollment and covered volume are not copied. ${label} is not changed.${own ? ` Rows already set up in ${esc(yearLabel(y))} are replaced.` : ""}</p>`;
  }

  /* ---------- copying ---------- */
  // A new record's ID comes from the plan year and the record it copies, so two people pressing at once write the same records, not two sets.
  function newId(y, id, used){
    let n = y.id.slice(0, 10) + id.slice(-10);
    if(used.has(n) || !/^[\w-]+$/.test(n)) n = uid();
    used.add(n); return n;
  }
  function plan(y, from, picked, sid, id){
    const plans = inTabOrder(plansFor(from.id)).concat(inTabOrder(Marketing.optionsInYear(from.id))).filter(p => picked.includes(p.id)), used = new Set(data.plans.filter(p => p.yearId !== y.id).map(p => p.id));
    return {id:id || uid(), from:from.id, year:yearLabel(from), plans:plans.map(p => ({from:p.id, id:newId(y, p.id, used)})),
      scenario:sid ? {from:sid, id:newId(y, sid, new Set(data.contribs.filter(s => s.yearId !== y.id).map(s => s.id)))} : null, rows:false, done:false, at:Date.now()};
  }
  const docsOf = async (coll, yid) => new Map((await db.collection(coll).where("yearId", "==", yid).get()).docs.map(d => [d.id, d.data()]).filter(x => x[1]));
  const docAt = async path => (await db.doc(path).get()).data() || null;
  // Looks again at the shared workspace just before copying: someone may have changed the year while the window was open.
  async function blocked(y, id){
    if(!db) throw new Error("The shared workspace is not available in this view.");
    const doc = await yearDoc(y.id), label = yearLabel(y);
    if(!doc) return "This plan year was deleted.";
    if(doc.copy && !doc.copy.done && doc.copy.id !== id) return `Someone else already started copying into ${label}. Close this window to see it.`;
    if((await docsOf("plans", y.id)).size || (await docsOf("contribs", y.id)).size) return `${label} isn't empty any more. Someone added to it while this window was open. Close this window to see it.`;
    return "";
  }
  async function refused(e){
    if(/denied|permission|forbidden|unauthori[sz]ed|read.?only/i.test(`${e && e.code} ${e && e.message}`)) return true;
    try{ const u = await window.claude?.use?.("user"); return !!u && (await u.canEdit()) === false; }catch(x){ return false; }
  }
  // update() leaves the year's other settings alone. The page's own copy follows, without waiting to hear back.
  async function setYear(y, patch){
    await db.doc("years/" + y.id).update(clone(patch));
    const mine = yearById(y.id); if(mine) Object.assign(mine, clone(patch)); if(mine !== y) Object.assign(y, clone(patch));
  }
  function keep(coll, doc){ const i = data[coll].findIndex(x => x.id === doc.id); if(i >= 0) data[coll][i] = doc; else data[coll].push(doc); }
  // Does what the saved choices say, skipping what is already there. Returns what could not be copied, in plain words.
  // Someone else may be copying, editing or deleting this year at the same time, so each record is looked at again right before it is written.
  // One that this page still shows is there, whatever the database answers, so nobody's changes are copied over. Otherwise it takes two empty answers to call one missing.
  // `first`: the year was found empty a moment ago and the plan and scenario IDs are new, so those need no second look.
  async function run(y, c, first){
    if(y.copy && y.copy.id === c.id) c = clone(y.copy);   // trying again: this one knows whether the rows are done
    const made = [];   // the records this run creates, each listed just before it is written
    const still = async () => { const doc = await yearDoc(y.id); if(!doc) throw Object.assign(new Error("This plan year was deleted."), {gone:true}); return doc; };
    try{
      const lost = [], now = Date.now(), srcYear = await yearDoc(c.from), src = await docsOf("plans", c.from), have = new Set();
      const plans = c.plans.map(x => ({id:x.id, from:x.from, p:src.has(x.from) ? cleanPlan(clone(src.get(x.from))) : null}));
      await still();
      // All at once, so there is one pause at most.
      const paths = [...(c.rows ? [] : COVERAGES.map(v => "layouts/" + layoutId(y.id, v.id))), ...(first ? [] : [...c.plans.map(x => "plans/" + x.id), ...(c.scenario ? ["contribs/" + c.scenario.id] : [])])];
      const shown = path => { const [coll, id] = path.split("/"); return data[coll].find(x => x.id === id); };
      const seen = new Map(await Promise.all(paths.map(async p => [p, shown(p) || await lookTwice(p)]))), there = async p => seen.get(p) || shown(p) || await docAt(p);
      if(!c.rows){
        if(srcYear || src.size) await copyRows(y, c, plans.filter(x => x.p).map(x => covOf(x.p)), made, seen);
        c = Object.assign({}, c, {rows:true}); await setYear(y, {copy:c});
      }
      let gone = 0;
      for(const [i, x] of plans.entries()){
        await still();
        if(await there("plans/" + x.id)){ have.add(x.id); continue; }
        if(!x.p){ gone++; continue; }
        const doc = copied(x, y, c, i, now);
        made.push("plans/" + x.id); await db.doc("plans/" + x.id).set(doc); have.add(x.id);
        keep("plans", heldPlan(x.id, doc));
      }
      if(gone) lost.push(`${plural(gone, "plan")} ${gone === 1 ? "is" : "are"} no longer in ${c.year}, so ${gone === 1 ? "it was" : "they were"} left out.`);
      await still();
      if(c.scenario && !(await there("contribs/" + c.scenario.id))){
        const sc = await docAt("contribs/" + c.scenario.from);
        if(sc){ const doc = {id:c.scenario.id, yearId:y.id, clientId:y.clientId, name:sc.name || "Current", slots:slotsFor(sc, c, have), createdAt:now, updatedAt:now}; made.push("contribs/" + doc.id); await db.doc("contribs/" + doc.id).set(doc); keep("contribs", clone(doc)); }
        else lost.push(`The contributions are no longer in ${c.year}, so they were left out.`);
      }
      // Last: the year's own settings, and the mark that says the copy is complete.
      const mine = await still(), patch = {copy:Object.assign({}, c, {done:true})};
      if(srcYear){
        const covs = [...new Set([...(mine.coverages || []), ...(srcYear.coverages || [])])].filter(k => COV[k]);
        if(covs.length) patch.coverages = covs;
        if(!mine.contrib || mine.contrib.pay == null) patch.contrib = Object.assign({}, mine.contrib || {}, {pay:Contrib.settings(srcYear).pay});
      }
      await still();
      await setYear(y, patch); stopped(c.id, false);
      return lost;
    }catch(e){
      let left = !(e && e.gone); if(left) try{ left = !!(await yearDoc(y.id)); }catch(x){}
      if(left){ stopped(c.id, true); throw e; }
      // Deleted while this ran: what this run created goes too. Records that were there before it are left alone.
      // If the year is still there after all, its rows have to be copied next time. An update can't bring back a year that is gone.
      if(c.rows && made.some(p => p.startsWith("layouts/"))) try{ await setYear(y, {copy:Object.assign({}, c, {rows:false})}); }catch(x){}
      await removeNew(made);
      throw Object.assign(new Error("This plan year was deleted."), {gone:true});
    }
  }
  // Sections and rows keep their keys, because plan values are stored under them. A layout written here carries the copy's own time,
  // so a later time means someone changed that layout after the copy stopped. Theirs is kept, and only last year's missing rows are added to it.
  async function copyRows(y, c, covs, made, seen){
    for(const {id:cov} of COVERAGES){
      const was = await docAt("layouts/" + layoutId(c.from, cov)), id = layoutId(y.id, cov), own = (await docAt("layouts/" + id)) || seen.get("layouts/" + id), theirs = !!own && (own.updatedAt || 0) > c.at;
      if((!was && (!own || theirs) && !covs.includes(cov)) || (own && own.updatedAt === c.at)) continue;
      let sections = cleanLayout(was ? clone(was) : defaultLayout(c.from, cov)).sections;
      if(theirs){ sections = withMissing(cleanLayout(clone(own)).sections, sections); if(!sections) continue; }
      const doc = {id, yearId:y.id, clientId:y.clientId, sections, updatedAt:theirs ? Date.now() : c.at};
      if(cov !== "medical") doc.coverage = cov;
      if(!own) made.push("layouts/" + id);
      await db.doc("layouts/" + id).set(doc); keep("layouts", clone(doc));
    }
  }
  // Someone's sections with last year's missing rows at the end of the matching section, or of a new one. null when nothing is missing.
  function withMissing(mine, last){
    const have = new Set(mine.flatMap(s => s.rows.map(r => r.key))); let added = false;
    for(const s of last){
      const rows = s.rows.filter(r => !have.has(r.key)); if(!rows.length) continue;
      const at = mine.find(m => m.id === s.id) || mine.find(m => sameLabel(m.name, s.name)); added = true;
      if(at) at.rows.push(...rows); else mine.push({id:s.id, name:s.name, rows});
    }
    return added ? mine : null;
  }
  // The new record: last year's benefits, with no rates, enrollment, volume or census match, and no place in a Marketing group.
  function copied(x, y, c, i, now){
    const p = x.p, cov = covOf(p), was = p.from, doc = clone(p);
    for(const k of ["censusPlan", "role", "groupId"]) delete doc[k];
    // Only values with a source are marked, and one already carried over from an earlier PDF keeps that year.
    for(const row of Object.values(doc.benefits)) for(const e of Object.values(row)) if((e.page || e.quote) && !e.year) e.year = c.year;
    const from = {yearId:c.from, year:c.year, planId:x.from, coverage:cov, rates:p.rates, tierCount:p.tierCount, rateUnit:p.rateUnit, checked:false};
    if(p.sourceFile || p.pdfAssetId) from.fileYear = (was && was.fileYear) || c.year;
    return Object.assign(doc, {rates:{}, enroll:{}, vols:{}, from:cleanFrom(from), id:x.id, clientId:y.clientId, yearId:y.id, createdAt:c.at + i, updatedAt:now});
  }
  // Contributions are stored by plan, so each entry moves to its plan's new ID. An entry priced as a proposed plan also goes to that plan when it was brought forward.
  function slotsFor(sc, c, have){
    const ids = new Map(c.plans.filter(x => have.has(x.id)).map(x => [x.from, x.id])), old = sc.slots || {}, out = {};
    const put = (id, s) => {
      const t = clone(s); delete t.as; delete t.enroll;
      if(t.base){ const b = ids.get(t.base) || ids.get((old[t.base] || {}).as); if(b && b !== id) t.base = b; else delete t.base; }
      out[id] = t;
    };
    for(const k in old) if(ids.has(k)) put(ids.get(k), old[k]);
    for(const k in old){ const id = old[k].as && ids.get(old[k].as); if(id && !out[id]) put(id, old[k]); }
    return out;
  }
  function landed(y, lost){
    refresh();
    if(lost.length) notice(lost.join(" "));
    if(onHome(y.id)){ viewYearHome(); $("syNote")?.focus(); }
  }
  async function finish(y){
    if(running || !y || !y.copy || y.copy.done) return;
    const c = clone(y.copy); running = y.id; viewYearHome();
    try{ const lost = await run(y, c); running = null; landed(y, lost); }
    catch(e){
      running = null;
      if(e && e.gone){ if(onHome(y.id)) render(); notice(e.message, true); return; }
      console.error("Finishing the copy failed", e); if(onHome(y.id)) viewYearHome(); notice(`${await refused(e) ? "You need edit access to this workspace." : (e && e.message) || "The workspace did not answer."} Finish copying can be pressed again. Nothing will be copied twice.`, true); $("syFinish")?.focus();
    }
  }

  /* ---------- Benefit summaries ---------- */
  // Above the coverage tabs: how many are left, and which tabs they are on.
  function count(plans){
    const todo = plans.filter(unchecked); if(!todo.length) return "";
    const tabs = new Map();
    for(const p of inTabOrder(todo)){
      const cov = covOf(p), split = cov === "medical" || new Set(plansOfCov(plans, cov).map(catOf)).size > 1, k = catOf(p), name = covName(cov) + (split && k !== "All" ? " " + k : "");
      tabs.set(name, (tabs.get(name) || 0) + 1);
    }
    return `<p class="pm-note" id="syLeft" tabindex="-1">${left(todo.length)}: ${[...tabs].map(([n, k]) => `${esc(n)} (${k})`).join(", ")}.</p>`;
  }
  const headNote = p => unchecked(p) ? `<div class="pm-warn">Copied from ${esc(p.from.year)}, not checked yet</div>` : "";
  const headButton = p => unchecked(p) ? `<button type="button" class="btn small" id="syOk-${esc(p.id)}" data-act="sy-ok" data-id="${esc(p.id)}" aria-label="Mark ${esc(nameOf(p))} as checked">Mark as checked</button>` : "";
  // "sample.pdf, 2027" when the plan's PDF is an earlier year's.
  const fileYear = (p, before) => p.from && p.from.fileYear ? before + p.from.fileYear : "";
  async function check(id){
    const p = data.plans.find(x => x.id === id); if(!p || !unchecked(p)) return;
    if(!db){ notice("You need edit access to mark a plan as checked.", true); return; }
    const list = [...document.querySelectorAll('[data-act="sy-ok"]')].map(b => b.dataset.id), at = list.indexOf(id), from = Object.assign(clone(p.from), {checked:true});
    try{ await patchPlan(id, {from}); }
    catch(e){ notice("That plan could not be marked as checked. " + ((e && e.message) || "You may not have edit access."), true); return; }
    const mine = data.plans.find(x => x.id === id); if(mine) mine.from = clone(from);
    if(state.view !== "year" || state.section !== "summaries" || state.yearId !== p.yearId) return;
    viewYearBody();
    const next = [...list.slice(at + 1), ...list.slice(0, at)].map(k => $("syOk-" + k)).find(Boolean);
    (next || $("syLeft") || $("covtab-" + state.cov))?.focus();
    if(!toCheck(p.yearId).length) notice("All copied plans are checked.");
  }

  /* ---------- last year's rates, for reference ---------- */
  const unitName = n => n === 10 ? "$10 of weekly benefit" : n === 100 ? "$100 of monthly payroll" : Premium.per(n);
  const tiered = p => Premium.basisOf(p) === "tier";
  const hadRates = p => !!p.from && p.from.coverage === covOf(p) && Premium.keysOf(Object.assign({}, p, {tierCount:p.from.tierCount})).some(k => p.from.rates[k] != null);
  const regrouped = p => hadRates(p) && tiered(p) && p.from.tierCount !== p.tierCount;   // "Family" no longer means the same people
  function oldRate(p, k){
    if(!hadRates(p) || regrouped(p) || p.from.rates[k] == null) return "";
    return `${p.from.year}: $${Premium.rateText(p, p.from.rates[k])}${!tiered(p) && Premium.divOf(p) !== p.from.rateUnit ? " per " + unitName(p.from.rateUnit) : ""}`;
  }
  const tierNote = p => regrouped(p) ? `${p.from.year} was ${p.from.tierCount}-tier, so its rates aren't shown.` : "";
  function ratesNote(plans){
    const shown = plans.filter(p => Premium.keysOf(p).some(k => oldRate(p, k)));
    return shown.length ? ` Small figures under the boxes are ${esc(yearsIn(shown))} rates. They aren't used in any total.` : "";
  }

  /* ---------- new guides and presentations ---------- */
  function guideNote(yid, covs){
    const todo = toCheck(yid).filter(p => covs.has(covOf(p))), n = todo.length, one = n === 1; if(!n) return "";
    return `<div class="notice">${n} of these plans ${one ? "isn't" : "aren't"} checked yet. ${one ? "It was" : "They were"} copied from ${esc(yearsIn(todo))}, so benefits may be out of date. Check ${one ? "it" : "them"} in Benefit summaries first.</div>`;
  }

  /* ---------- review: which copied plan does this one replace? ---------- */
  // p.match is "" until someone picks, then "new" or the copied plan's ID. p.seen is what that plan looked like on screen when it was picked.
  const copiesIn = (yid, cov) => plansFor(yid).filter(q => q.from && covOf(q) === cov);
  const asks = (d, p) => !d.mk && !d.editId && !!p.fromPdf && copiesIn(d.yearId, covOf(p)).length > 0;
  const isCopy = (d, p, id) => copiesIn(d.yearId, covOf(p)).some(q => q.id === id);
  // A plan already saved holds its record whatever its other fields say, so no other plan in the draft can take it.
  const target = (d, p) => p.savedAs ? (isCopy(d, p, p.savedAs) ? p.savedAs : null) : asks(d, p) && p.match !== "new" && isCopy(d, p, p.match) ? p.match : null;
  const chosen = (d, p) => !!p.savedAs || p.match === "new" || !!target(d, p);
  const label = q => { const same = copiesIn(q.yearId, covOf(q)), twin = same.some(o => o.id !== q.id && nameOf(o) === nameOf(q)); return nameOf(q) + (twin ? ` (${[q.carrier, q.planType].filter(Boolean).join(", ") || "added " + (same.indexOf(q) + 1)})` : ""); };
  const words = s => new Set(String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean));
  // The likeliest pairs by name, best first, each copied plan suggested once. Only a suggestion: the person confirms it.
  function likely(d){
    const open = d.plans.filter(p => asks(d, p) && !chosen(d, p)), taken = new Set(d.plans.map(p => target(d, p)).filter(Boolean)), pairs = [], out = new Map();
    for(const p of open) for(const q of copiesIn(d.yearId, covOf(p))){
      if(taken.has(q.id)) continue;
      const a = words(p.planName), b = words(q.planName), all = new Set([...a, ...b]).size, same = all ? [...a].filter(w => b.has(w)).length / all : 0;
      if(same >= .4) pairs.push({p, q, s:same + (catOf(p) === catOf(q) ? .25 : 0) + (words(p.carrier).size && sameLabel(p.carrier, q.carrier) ? .15 : 0) + (unchecked(q) ? .1 : 0)});
    }
    for(const x of pairs.sort((x, y) => y.s - x.s)) if(!out.has(x.p) && !taken.has(x.q.id)){ out.set(x.p, x.q); taken.add(x.q.id); }
    return out;
  }
  // Changes whenever the plan's details do. Rates and enrollment typed on the grid leave it alone, and a replacement keeps those anyway.
  const looks = q => JSON.stringify([q.updatedAt || 0, q.planName, q.sourceFile, !!(q.from && q.from.replaced)]);
  function pick(d, p, id){ p.match = id; p.seen = d.shown && d.shown[id]; delete p.stale; }
  // Just before a copied plan is replaced: is it still the one the person picked? `now` is the record as it is, or null when it is gone.
  function changed(d, p, id, now){
    if(now && now.from && p.seen === looks(now)) return false;
    const old = data.plans.find(q => q.id === id), name = nameOf(now || old || {});
    if(now) keep("plans", now); else data.plans = data.plans.filter(q => q.id !== id);
    p.match = ""; p.stale = `${name} was just ${now ? "updated" : "removed"} by someone else. Choose again.`;
    notice(`${name} was just ${now ? "updated" : "removed"} by someone else, so it wasn't replaced. Check your choice for ${nameOf(p)}, then save again.`, true);
    return true;
  }
  function matchBox(d, p, i){
    if(!asks(d, p)) return "";
    const cur = p.match === "new" ? "new" : target(d, p) || "", hint = chosen(d, p) ? null : likely(d).get(p), missing = d.matchAsked && !chosen(d, p), id = `p${i}-match`, by = [];
    const options = copiesIn(d.yearId, covOf(p)).map(q => {
      (d.shown || (d.shown = {}))[q.id] = looks(q);
      const at = d.plans.findIndex((o, j) => j !== i && target(d, o) === q.id);
      return `<option value="${esc(q.id)}"${cur === q.id ? " selected" : ""}${at >= 0 ? " disabled" : ""}>${at >= 0 ? `${esc(label(q))}, already chosen ${at < i ? "above" : "below"}` : `Replacement for ${esc(label(q))}${unchecked(q) ? "" : ", already checked"}`}</option>`;
    }).join("");
    let more = "";
    if(missing){ by.push(id + "-err"); more += `<span class="pm-warn" id="${id}-err">${p.stale ? esc(p.stale) : "Choose a plan to replace, or A new plan."}</span>`; }
    if(hint){ by.push(id + "-hint"); more += `<div class="sy-hint"><span id="${id}-hint">Likely match: ${esc(label(hint))}</span><button type="button" class="btn small" data-act="sy-match" data-p="${i}" data-id="${esc(hint.id)}" aria-label="Use ${esc(label(hint))} as the match for ${esc(nameOf(p))}">Use this match</button></div>`; }
    if(cur && cur !== "new"){ by.push(id + "-note"); more += `<p class="pm-note" id="${id}-note">Keeps the contributions, rates and enrollment already in ${esc(yearLabel(yearById(d.yearId)))}. Name, carrier and benefits come from this PDF. Anything not found in it is left blank.</p>`; }
    return `<div class="sy-match"><label>Save this plan as<select class="field" id="${id}" data-p="${i}" data-f="match"${by.length ? ` aria-describedby="${by.join(" ")}"` : ""}${missing ? ` aria-invalid="true"` : ""}${p.savedAs ? " disabled" : ""}><option value="">Choose one</option>${options}<option value="new"${cur === "new" ? " selected" : ""}>A new plan</option></select></label>${more}</div>`;
  }
  // The words on the save bar once any plan has that choice, or null for the usual ones.
  function saveWords(d){
    if(!d.plans.some(p => asks(d, p))) return null;
    const swap = d.plans.filter(p => target(d, p)).length, open = d.plans.filter(p => asks(d, p) && !chosen(d, p)).length, fresh = d.plans.length - swap - open;
    const parts = [swap ? `${swap} replaced` : "", fresh ? `${fresh} new` : "", open ? `${open} still to choose` : ""].filter(Boolean).join(", ");
    return {text:`${parts}.${swap ? " Replaced plans count as checked." : ""}`, button:`Save ${plural(d.plans.length, "plan")}`};
  }
  // Before anything is saved: every plan needs a choice that still holds. Points at the first that doesn't.
  function ready(d){
    const seen = new Set(d.plans.map(p => p.savedAs).filter(Boolean));
    for(const p of d.plans){ if(p.savedAs) continue; const t = target(d, p); if(p.match && p.match !== "new" && (!t || seen.has(t))) p.match = ""; else if(t) seen.add(t); }
    if(!d.plans.some(p => asks(d, p) && !chosen(d, p))) return true;
    d.matchAsked = true; viewReview(); ask(d); return false;
  }
  // Goes to the first plan still waiting for a choice, in the middle of the screen because the save bar covers the bottom of it. False when none is.
  function ask(d){
    const at = d.matchAsked ? d.plans.findIndex(p => asks(d, p) && !chosen(d, p)) : -1, s = at >= 0 && $(`p${at}-match`); if(!s) return false;
    s.focus({preventScroll:true}); s.closest(".sy-match").scrollIntoView({block:"center"}); return true;
  }
  // The reference on a record about to be saved from the review screen. Saving there counts as checking.
  function settle(doc, existing, replaces){
    if(replaces){ delete doc.from; if(existing && existing.from){ doc.from = Object.assign(clone(existing.from), {replaced:true}); delete doc.from.fileYear; } }
    if(doc.from) doc.from.checked = true;
  }

  /* ---------- for the chat ---------- */
  const forChat = p => unchecked(p) ? `Copied from ${p.from.year}, not checked yet` : undefined;
  // After the chat saves plans straight from a PDF: the copied plans that may be the same ones. null when there are none.
  function mayRepeat(yid, plans){
    const covs = new Set(plans.map(covOf)), old = plansFor(yid).filter(p => p.from && covs.has(covOf(p)) && !plans.some(n => n.id === p.id)); if(!old.length) return null;
    return {names:old.map(nameOf), text:`${old.length === 1 ? "A plan" : plural(old.length, "plan")} copied from ${yearsIn(old)} ${old.length === 1 ? "is" : "are"} still here and may be the same as the ones just added: ${old.map(nameOf).join(", ")}.`};
  }

  function click(act, t){
    if(!act.startsWith("sy-")) return false;
    const y = yearById(state.yearId);
    if(act === "sy-open"){ if(y) openWindow(y); }
    else if(act === "sy-finish") finish(y);
    else if(act === "sy-check"){ const p = inTabOrder(toCheck(state.yearId))[0]; if(p) go({view:"year", section:"summaries", cov:covOf(p), planTab:catOf(p), draft:null}); }
    else if(act === "sy-ok") check(t.dataset.id);
    else if(act === "sy-match"){ const p = state.draft && state.draft.plans[+t.dataset.p]; if(p){ pick(state.draft, p, t.dataset.id); viewReview(); $(`p${t.dataset.p}-match`)?.focus(); } }
    return true;
  }
  return {home, click, cleanFrom, count, headNote, headButton, fileYear, oldRate, tierNote, ratesNote, guideNote, matchBox, saveWords, target, ready, ask, pick, changed, looks, keep, settle, busy:yid => running === yid, forChat, mayRepeat, unchecked, _test:{firstYear, order, slotsFor}};
})();
