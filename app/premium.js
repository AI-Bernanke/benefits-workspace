"use strict";
/* Enrollment, rates and premium under the side-by-side grid, and the Excel export of that view.
   Rates are monthly. Enrollment comes from the year's newest census (matched to plans by name) unless an analyst types a count.
   Shares the page's globals: state, data, db, notice, esc, client, year, yearLabel, plansFor, planCat, PLAN_TYPES,
   layoutFor, layoutRows, entryRow, secLabel, rowLabel, colLabel, sameLabel, Census, saveGrid, viewYearBody. */
const Premium = (() => {
  const SETS = {4:["EE","ES","EC","FAM"], 3:["EE","E1","FAM"], 2:["EE","FAM"]};
  const NAME = {EE:"Employee only", ES:"Employee + spouse", EC:"Employee + child(ren)", E1:"Employee + one", FAM:"Family"};
  const ORDER = ["EE","ES","EC","E1","FAM"];
  const NO_CENSUS = "__none", CUR = '"$"#,##0.00';
  const tiersOf = p => SETS[p.tierCount] || SETS[4];
  /* How a plan is priced. Tier plans multiply people by a rate per tier. The others multiply covered volume by a rate per
     $1,000, $100 or $10 (life, AD&D, disability), by age band (voluntary life, critical illness), or a head count (EAP). */
  const BAND_NAME = Object.fromEntries(BANDS), ALL_KEYS = [...ORDER, ...VOL_KEYS];
  const basisOf = p => COV[covOf(p)].basis;
  const keysOf = p => { const b = basisOf(p); return b === "tier" ? tiersOf(p) : b === "bands" ? BANDS.map(x => x[0]) : ["flat"]; };
  const countField = p => basisOf(p) === "tier" ? "enroll" : "vols";
  const divOf = p => basisOf(p) === "tier" ? 1 : p.rateUnit || COV[covOf(p)].unit || 1;
  const per = n => "$" + Number(n).toLocaleString("en-US");
  const volName = p => COV[covOf(p)].volume || "Covered volume";
  const keyName = (p, k) => NAME[k] || (k === "flat" ? (basisOf(p) === "head" ? "Per employee" : "Rate") : BAND_NAME[k]);
  const srcFor = p => Census.latestCounts(state.yearId, covOf(p));
  const showCount = (p, n) => basisOf(p) === "tier" || basisOf(p) === "head" ? Number(n || 0).toLocaleString() : money0(n);
  const money0 = n => Number(n || 0).toLocaleString("en-US", {style:"currency", currency:"USD", maximumFractionDigits:0});
  const rateText = (p, n) => n == null ? "" : basisOf(p) === "tier" || basisOf(p) === "head" ? amount(n) : Number(n).toLocaleString("en-US", {minimumFractionDigits:2, maximumFractionDigits:4});
  const parseRate = (p, v) => { v = String(v).replace(/[$,\s]/g, ""); if(!v) return null; const n = +v, m = basisOf(p) === "tier" ? 100 : 10000; return isFinite(n) && n >= 0 ? Math.round(n * m) / m : NaN; };
  const parseField = (p, field, v) => field === "rates" ? parseRate(p, v) : field === "vols" && basisOf(p) !== "head" ? parseMoney(v) : parseCount(v);
  const money = n => Number(n || 0).toLocaleString("en-US", {style:"currency", currency:"USD"});
  const amount = n => n == null ? "" : Number(n).toLocaleString("en-US", {minimumFractionDigits:2, maximumFractionDigits:2});
  const parseMoney = v => { v = String(v).replace(/[$,\s]/g, ""); if(!v) return null; const n = +v; return isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : NaN; };
  const parseCount = v => { v = String(v).replace(/[,\s]/g, ""); if(!v) return null; const n = +v; return Number.isInteger(n) && n >= 0 ? n : NaN; };
  const words = s => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const planById = id => data.plans.find(p => p.id === id);

  /* ---------- census enrollment ---------- */
  // Best census plan for a benefit plan's name: exact, then one name inside the other, then shared words.
  function match(planName, cplans){
    const k = words(planName); if(!k) return null;
    let best = null, score = 0;
    for(const c of cplans){
      const ck = words(c.name); if(!ck) continue;
      let s = 0;
      if(ck === k) s = 3;
      else if(k.includes(ck) || ck.includes(k)) s = 2 + Math.min(ck.length, k.length) / Math.max(ck.length, k.length) / 2;
      else {
        const a = new Set(k.split(" ")), b = new Set(ck.split(" "));
        const j = [...a].filter(x => b.has(x)).length / new Set([...a, ...b]).size;
        if(j >= 0.5) s = 1 + j;
      }
      if(s > score){ score = s; best = c; }
    }
    return best;
  }
  // Census counts for one plan, fitted to the plan's rate tiers. Counts that don't fit are reported, not guessed.
  function fromCensus(p, src){
    if(!src.census || p.censusPlan === NO_CENSUS) return null;
    const cp = p.censusPlan ? src.plans.find(c => c.name === p.censusPlan) : match(p.planName, src.plans);
    if(!cp) return {name:null, counts:{}, unplaced:{}};
    const n = k => +cp.tiers[k] || 0, counts = {}, unplaced = {};
    if(p.tierCount === 3){ Object.assign(counts, {EE:n("EE"), E1:n("E1") + n("ES"), FAM:n("FAM")}); if(n("EC")) unplaced.EC = n("EC"); }
    else if(p.tierCount === 2) Object.assign(counts, {EE:n("EE"), FAM:n("ES") + n("EC") + n("E1") + n("FAM")});
    else { Object.assign(counts, {EE:n("EE"), ES:n("ES"), EC:n("EC"), FAM:n("FAM")}); if(n("E1")) unplaced.E1 = n("E1"); }
    if(n("?")) unplaced["?"] = n("?");
    return {name:cp.name, counts, unplaced};
  }
  function figures(p, src){
    if(basisOf(p) !== "tier"){
      const rows = {}, div = divOf(p); let volume = 0, monthly = 0, missing = 0;
      for(const k of keysOf(p)){
        const manual = p.vols && p.vols[k] != null ? p.vols[k] : null, count = manual || 0, rate = p.rates && p.rates[k] != null ? p.rates[k] : null;
        rows[k] = {count, manual, census:null, rate};
        volume += count;
        if(rate != null) monthly += count / div * rate; else if(count) missing += count;
      }
      return {rows, enrolled:basisOf(p) === "head" ? volume : 0, volume, monthly, annual:monthly * 12, cen:null, missing};
    }
    const cen = fromCensus(p, src), rows = {};
    let enrolled = 0, monthly = 0, missing = 0;
    for(const t of tiersOf(p)){
      const manual = p.enroll[t] != null ? p.enroll[t] : null, fromC = cen && cen.counts[t] != null ? cen.counts[t] : null;
      const count = manual != null ? manual : fromC || 0, rate = p.rates[t] != null ? p.rates[t] : null;
      rows[t] = {count, manual, census:fromC, rate};
      enrolled += count;
      if(rate != null) monthly += count * rate; else if(count) missing += count;
    }
    return {rows, enrolled, monthly, annual:monthly * 12, cen, missing};
  }

  /* ---------- the block ---------- */
  function censusNote(src){
    if(src.census) return `Enrollment comes from the census “${esc(src.census.name || "Census")}”, matched to plans by name. Type a count to override it; clear the count to use the census again.`;
    if(src.without) return "This year's census has no enrollment for this coverage. Type counts by hand.";
    if(src.older) return "This year's census was saved before counts were kept. Open it and save it again to fill enrollment in here. Until then, type counts by hand.";
    return "No census is saved for this year. Type counts by hand, or upload a census and they fill in here.";
  }
  const row = (label, cells, cls) => `<tr${cls ? ` class="${cls}"` : ""}><td class="rowlab">${label}</td>${cells.map(c => `<td>${c}</td>`).join("")}</tr>`;
  const group = (label, n) => `<tr class="grouprow"><td class="rowlab" style="background:var(--sunk);color:var(--ink);font-weight:700">${label}</td>${"<td></td>".repeat(n)}</tr>`;
  const dash = `<span class="val nil">—</span>`;
  function censusCell(p, src, f){
    const auto = match(p.planName, src.plans);
    const opts = [["", auto ? `Match by name: ${auto.name}` : "Match by name (none found)"], ...src.plans.map(c => [c.name, c.name]), [NO_CENSUS, "Don't use the census"]];
    const cur = p.censusPlan && (p.censusPlan === NO_CENSUS || src.plans.some(c => c.name === p.censusPlan)) ? p.censusPlan : "";
    let h = `<select class="pmi pm-sel" id="pm-${p.id}-censusPlan" data-plan="${esc(p.id)}" data-pf="censusPlan" aria-label="Census plan for ${esc(p.planName || "this plan")}">${opts.map(([v, l]) => `<option value="${esc(v)}"${cur === v ? " selected" : ""}>${esc(l)}</option>`).join("")}</select>`;
    const un = f.cen ? Object.entries(f.cen.unplaced) : [];
    if(un.length) h += `<small class="pm-warn">${un.map(([t, n]) => `${n} enrolled in ${t === "?" ? "an unknown tier" : NAME[t].toLowerCase()}`).join(" and ")} ${un.length > 1 || un[0][1] !== 1 ? "don't" : "doesn't"} fit a ${p.tierCount}-tier structure. Add ${un.length > 1 || un[0][1] !== 1 ? "them" : "it"} by hand.</small>`;
    return h;
  }
  function countCell(p, t, f){
    const r = f.rows[t], field = countField(p), label = `${esc(p.planName || "Plan")}, ${esc(keyName(p, t))}, ${field === "enroll" ? "enrolled" : esc(volName(p).toLowerCase())}`;
    if(field === "vols"){
      const head = basisOf(p) === "head", v = r.manual == null ? "" : head ? r.manual : amount(r.manual).replace(/\.00$/, "");
      const inp = `<input class="pmi num" id="pm-${p.id}-vols-${t}" data-plan="${esc(p.id)}" data-pf="vols.${t}" inputmode="decimal" value="${v}" placeholder="0" aria-label="${label}">`;
      return head ? inp : `<span class="pm-cur">$${inp}</span>`;
    }
    let note = "";
    if(r.manual != null && r.census != null && r.census !== r.manual) note = `<small class="pm-src">Census: ${r.census}</small>`;
    else if(r.manual == null && r.census != null) note = `<small class="pm-src">From census</small>`;
    return `<input class="pmi num" id="pm-${p.id}-enroll-${t}" data-plan="${esc(p.id)}" data-pf="enroll.${t}" inputmode="numeric" value="${r.manual != null ? r.manual : ""}" placeholder="${r.census != null ? r.census : 0}" aria-label="${label}">${note}`;
  }
  function rateCell(p, t, f){
    const r = f.rows[t], was = StartYear.oldRate(p, t), wid = `pm-${esc(p.id)}-was-${t}`;   // last year's rate is only shown, never used
    return `<span class="pm-cur">$<input class="pmi num" id="pm-${p.id}-rates-${t}" data-plan="${esc(p.id)}" data-pf="rates.${t}" inputmode="decimal" value="${rateText(p, r.rate)}" placeholder="0.00" aria-label="${esc(p.planName || "Plan")}, ${esc(keyName(p, t))}, monthly rate"${was ? ` aria-describedby="${wid}"` : ""}></span>${was ? `<small class="pm-src" id="${wid}">${esc(was)}</small>` : ""}`;
  }
  // What the rates and volumes mean, in one or two sentences.
  function basisNote(cov, plans, src){
    const c = COV[cov];
    if(c.basis === "tier") return `Rates are monthly. ${censusNote(src)}`;
    if(c.basis === "head") return "The rate is per employee per month. Type how many employees are covered.";
    if(c.basis === "bands") return "Rates are monthly per $1,000 of coverage. Type the covered volume in each age band; the census doesn't hold volumes. Put spouse volume in the band the carrier rates it by.";
    if(cov === "ltd") return "The rate is monthly per $100 of covered monthly payroll. Type the covered payroll; the census doesn't hold it.";
    if(cov === "std") return "STD is usually priced per $10 of weekly benefit, sometimes per $100 of covered payroll. Pick the one the carrier uses, then type the matching volume.";
    return "The rate is monthly per $1,000 of covered volume. Type the total covered volume; the census doesn't hold it.";
  }
  function block(plans, all){
    if(!plans || !plans.length) return "";
    const cov = covOf(plans[0]), c = COV[cov], tiered = c.basis === "tier", src = srcFor(plans[0]);
    const F = new Map(plans.map(p => [p.id, figures(p, src)]));
    const keys = ALL_KEYS.filter(t => plans.some(p => keysOf(p).includes(t)));
    const cells = (t, fn) => plans.map(p => keysOf(p).includes(t) ? fn(p, t, F.get(p.id)) : dash);
    const rowName = t => c.basis === "volume" ? "Rate" : keyName(plans[0], t);
    let h = `<section class="pm" id="pmBlock"><div class="panelhead"><h2>${tiered ? "Enrollment and premium" : c.basis === "head" ? "Employees and premium" : "Volume and premium"}</h2></div><p class="pm-note">${basisNote(cov, plans, src)}${StartYear.ratesNote(plans)}</p>
      <div class="scroll"><table class="cmp pmt"><thead><tr><th class="rowlab">Plan</th>${plans.map(p => `<th><div class="pname">${esc(p.planName || "Untitled plan")}</div></th>`).join("")}</tr></thead><tbody>`;
    if(tiered){
      h += row("Rate structure", plans.map(p => `<select class="pmi pm-sel" id="pm-${p.id}-tierCount" data-plan="${esc(p.id)}" data-pf="tierCount" aria-label="Rate structure for ${esc(p.planName || "this plan")}"${StartYear.tierNote(p) ? ` aria-describedby="pm-${esc(p.id)}-was"` : ""}>${[4, 3, 2].map(n => `<option value="${n}"${p.tierCount === n ? " selected" : ""}>${n}-tier</option>`).join("")}</select>${StartYear.tierNote(p) ? `<small class="pm-src" id="pm-${esc(p.id)}-was">${esc(StartYear.tierNote(p))}</small>` : ""}`));
      if(src.census) h += row("Census plan", plans.map(p => censusCell(p, src, F.get(p.id))));
    }
    if(c.units && c.units.length > 1) h += row("Rate is per", plans.map(p => `<select class="pmi pm-sel" id="pm-${p.id}-rateUnit" data-plan="${esc(p.id)}" data-pf="rateUnit" aria-label="Rate unit for ${esc(p.planName || "this plan")}">${c.units.map(n => `<option value="${n}"${divOf(p) === n ? " selected" : ""}>${n === 10 ? "$10 of weekly benefit" : n === 100 ? "$100 of monthly payroll" : per(n)}</option>`).join("")}</select>`));
    if(c.basis === "volume" || c.basis === "head"){
      h += row(c.basis === "head" ? "Rate per employee" : c.units.length > 1 ? "Monthly rate" : `Monthly rate per ${per(c.unit)}`, cells("flat", rateCell));
      h += row(c.volume, cells("flat", countCell));
    } else {
      h += group(tiered ? "Monthly rates" : `Monthly rates per ${per(c.unit)}`, plans.length);
      for(const t of keys) h += row(rowName(t), cells(t, rateCell));
      h += group(tiered ? "Enrolled" : "Covered volume", plans.length);
      for(const t of keys) h += row(rowName(t), cells(t, countCell));
    }
    h += group("Premium", plans.length);
    if(tiered || c.basis === "bands") h += row(tiered ? "Total enrolled" : "Total volume", plans.map(p => `<span class="val" id="pm-${p.id}-enrolled"></span>`), "pm-sum");
    h += row("Monthly premium", plans.map(p => `<span class="val" id="pm-${p.id}-monthly"></span><small class="pm-warn" id="pm-${p.id}-missing"></small>`), "pm-sum");
    h += row("Annual premium", plans.map(p => `<span class="val" id="pm-${p.id}-annual"></span>`), "pm-sum pm-annual");
    h += `</tbody></table></div><p class="pm-totals" id="pmTotals" data-plans="${esc(plans.map(p => p.id).join(","))}"></p></section>`;
    setTimeout(() => plans.forEach(p => paint(p.id)), 0);
    return h;
  }
  // While the block is on screen its fields hold the newest values, even before a save comes back.
  function live(p){
    const cf = countField(p), q = Object.assign({}, p, {rates:Object.assign({}, p.rates), [cf]:Object.assign({}, p[cf])});
    for(const t of keysOf(p)) for(const field of ["rates", cf]){
      const el = document.getElementById(`pm-${p.id}-${field}-${t}`); if(!el) continue;
      const v = parseField(p, field, el.value);
      if(Number.isNaN(v)) continue;
      if(v == null) delete q[field][t]; else q[field][t] = v;
    }
    return q;
  }
  const missingText = (p, n) => !n ? "" : basisOf(p) === "tier" ? `${n} enrolled without a rate` : basisOf(p) === "head" ? "No rate yet" : `${money0(n)} of volume without a rate`;
  // Update one plan's sums in place, then the totals under the table.
  function paint(id){
    const p0 = planById(id); if(!p0) return;
    const p = live(p0), f = figures(p, srcFor(p));
    const set = (k, v) => { const el = document.getElementById(`pm-${id}-${k}`); if(el) el.textContent = v; };
    set("enrolled", basisOf(p) === "tier" ? f.enrolled.toLocaleString() : money0(f.volume));
    set("monthly", money(f.monthly));
    set("annual", money(f.annual));
    set("missing", missingText(p, f.missing));
    const tot = $("pmTotals"); if(!tot) return;
    const cov = covOf(p), tiered = basisOf(p) === "tier";
    const sumOf = list => list.reduce((a, q) => { const g = figures(live(q), srcFor(q)); a.e += g.enrolled; a.m += g.monthly; return a; }, {e:0, m:0});
    const yearPlans = plansFor(state.yearId), covPlans = plansOfCov(yearPlans, cov), tabPlans = tot.dataset.plans.split(",").map(planById).filter(Boolean);
    const line = (label, s, people) => `${label}: ${people ? s.e.toLocaleString() + " enrolled, " : ""}${money(s.m)} a month, ${money(s.m * 12)} a year.`;
    const out = [];
    if(covPlans.length > tabPlans.length) out.push(line(`All ${state.planTab === "Other" ? "other" : state.planTab} plans`, sumOf(tabPlans), tiered));
    out.push(line(`All ${covLower(cov)} plans`, sumOf(covPlans), tiered));
    if(yearPlans.length > covPlans.length) out.push(line("All coverages this year", sumOf(yearPlans), false));
    tot.textContent = out.join(" ");
  }

  /* ---------- editing ---------- */
  function onInput(t){
    const p = planById(t.dataset.plan); if(!p) return;
    const [field, tier] = t.dataset.pf.split(".");
    if(field !== "rates" && field !== "enroll" && field !== "vols") return;
    const v = parseField(p, field, t.value);
    t.classList.toggle("bad", Number.isNaN(v));
    if(Number.isNaN(v)) return;
    if(!p[field]) p[field] = {};
    if(v == null) delete p[field][tier]; else p[field][tier] = v;
    paint(p.id);
  }
  function onChange(t){
    const p = planById(t.dataset.plan); if(!p) return;
    const [field, tier] = t.dataset.pf.split(".");
    if(field === "tierCount"){
      p.tierCount = +t.value; saveGrid(p.id, {tierCount:p.tierCount});
      viewYearBody(); $(t.id)?.focus(); return;
    }
    if(field === "rateUnit"){
      p.rateUnit = +t.value; saveGrid(p.id, {rateUnit:p.rateUnit});
      viewYearBody(); $(t.id)?.focus(); return;
    }
    if(field === "censusPlan"){
      if(t.value) p.censusPlan = t.value; else delete p.censusPlan;
      saveGrid(p.id, {censusPlan:t.value}); viewYearBody(); $(t.id)?.focus(); return;
    }
    const v = parseField(p, field, t.value);
    if(Number.isNaN(v)){ notice(field === "rates" ? `Enter a monthly rate as a number, such as ${basisOf(p) === "tier" ? "512.40" : "0.125"}.` : field === "vols" && basisOf(p) !== "head" ? "Enter the volume as a dollar amount, such as 4,500,000." : "Enter a whole number of people, such as 12."); return; }
    notice("");
    if(field === "rates") t.value = rateText(p, v);
    else if(field === "vols" && basisOf(p) !== "head") t.value = amount(v).replace(/\.00$/, "");
    // Send the field's full set of values: right whether the database merges nested fields or replaces them. null clears one.
    saveGrid(p.id, {[field]:Object.assign({}, live(p)[field], {[tier]:v})});
    // A count typed back to match the census goes back to following the census.
    if(field === "enroll") { paintCountNote(p, tier, t); }
  }
  function paintCountNote(p, tier, input){
    const f = figures(p, srcFor(p)), r = f.rows[tier]; if(!r) return;
    const cell = input.parentElement; let note = cell.querySelector(".pm-src");
    const text = r.manual != null && r.census != null && r.census !== r.manual ? `Census: ${r.census}` : r.manual == null && r.census != null ? "From census" : "";
    if(!text){ if(note) note.remove(); return; }
    if(!note){ note = document.createElement("small"); note.className = "pm-src"; cell.appendChild(note); }
    note.textContent = text;
  }
  document.addEventListener("input", e => { if(e.target.classList && e.target.classList.contains("pmi") && e.target.tagName === "INPUT") onInput(e.target); });
  document.addEventListener("change", e => { if(e.target.classList && e.target.classList.contains("pmi")) onChange(e.target); });

  /* ---------- Excel export: one sheet per coverage and plan type ---------- */
  function sheet(plans, L, src){
    // Column A holds labels. Each plan spans one column per network column; single values sit in the plan's first column, merged across.
    const col = i => XLSX.utils.encode_col(i), rows = [], merges = [];
    const cols = p => p.columns && p.columns.length ? p.columns : [{id:"inn", name:"In-network"}];
    const start = []; let w = 1;
    for(const p of plans){ start.push(w); w += cols(p).length; }
    const totalCol = w;
    const perPlan = (label, values, extra) => {
      const r = Array(w + 1).fill(null); r[0] = label;
      values.forEach((v, i) => { r[start[i]] = v; if(cols(plans[i]).length > 1) merges.push({s:{r:rows.length, c:start[i]}, e:{r:rows.length, c:start[i] + cols(plans[i]).length - 1}}); });
      if(extra !== undefined) r[totalCol] = extra;
      rows.push(r);
    };
    const across = r => `SUM(${plans.map((p, i) => col(start[i]) + r).join(",")})`;
    perPlan("Benefit", plans.map(p => p.planName || "Untitled plan"));
    rows.push(["Network", ...plans.flatMap(p => cols(p).map(c => colLabel(c)))]);
    perPlan("Carrier", plans.map(p => p.carrier || null));
    const cov = covOf(plans[0]), basis = COV[cov].basis, tiered = basis === "tier", p1 = plans[0];
    if(COV[cov].types.length) perPlan("Plan type", plans.map(p => p.planType || "Other"));
    perPlan("Source file", plans.map(p => p.sourceFile ? p.sourceFile + StartYear.fileYear(p, ", ") : null));
    if(plans.some(StartYear.unchecked)) perPlan("Checked", plans.map(p => StartYear.forChat(p) || null));
    for(const s of L.sections){
      rows.push([]); rows.push([secLabel(s)]);
      for(const r of s.rows) rows.push([rowLabel(r), ...plans.flatMap(p => {
        const row = entryRow(p, r);
        return cols(p).map(c => row && row[c.id] && row[c.id].value ? row[c.id].value : null);
      })]);
    }
    const F = plans.map(p => figures(p, src)), tiers = ALL_KEYS.filter(t => plans.some(p => keysOf(p).includes(t))), k = tiers.length;
    const countHead = tiered ? "Enrolled" : volName(p1), one = t => t === "flat" ? "" : ": " + keyName(p1, t);
    const RATE = tiered || basis === "head" ? CUR : '"$"#,##0.00##', VOL = tiered || basis === "head" ? "#,##0" : '"$"#,##0';
    const add = g => F.reduce((a, f) => a + g(f), 0);
    rows.push([]);
    const head = Array(w + 1).fill(null); head[0] = `${tiered ? "Enrollment" : basis === "head" ? "Employees" : "Volume"} and premium (rates are monthly)`; head[totalCol] = "All plans"; rows.push(head);
    let unitRow = 0;
    if(tiered) perPlan("Rate structure", plans.map(p => p.tierCount + "-tier"));
    else if(basis !== "head"){ unitRow = rows.length + 1; perPlan("Rate is per this much volume", plans.map(p => ({t:"n", v:divOf(p), z:'"$"#,##0'}))); }
    const e0 = rows.length + 1;   // first enrolled row, 1-based
    for(const t of tiers) perPlan(countHead + one(t), F.map(f => f.rows[t] ? {t:"n", v:f.rows[t].count, z:VOL} : null), {t:"n", f:across(rows.length + 1), v:add(f => f.rows[t] ? f.rows[t].count : 0), z:VOL});
    const r0 = rows.length + 1;   // first rate row, 1-based
    for(const t of tiers) perPlan("Monthly rate" + one(t), F.map(f => f.rows[t] && f.rows[t].rate != null ? {t:"n", v:f.rows[t].rate, z:RATE} : null));
    const rng = (c, first) => `${col(c)}${first}:${col(c)}${first + k - 1}`;
    const size = f => tiered ? f.enrolled : f.volume;
    if(k > 1) perPlan(tiered ? "Total enrolled" : "Total volume", F.map((f, i) => ({t:"n", f:`SUM(${rng(start[i], e0)})`, v:size(f), z:VOL})), {t:"n", f:across(rows.length + 1), v:add(size), z:VOL});
    perPlan("Monthly premium", F.map((f, i) => ({t:"n", f:`SUMPRODUCT(${rng(start[i], e0)},${rng(start[i], r0)})${unitRow ? `/${col(start[i])}${unitRow}` : ""}`, v:f.monthly, z:CUR})), {t:"n", f:across(rows.length + 1), v:add(f => f.monthly), z:CUR});
    const m = rows.length;
    perPlan("Annual premium", F.map((f, i) => ({t:"n", f:`${col(start[i])}${m}*12`, v:f.annual, z:CUR})), {t:"n", f:across(rows.length + 1), v:add(f => f.annual), z:CUR});
    const ws = XLSX.utils.aoa_to_sheet(rows);
    ws["!merges"] = merges;
    ws["!cols"] = [{wch:44}, ...plans.flatMap(p => cols(p).map(() => ({wch:20}))), {wch:16}];
    return ws;
  }
  async function exportXlsx(){
    const c = client(), y = year(), plans = y ? plansFor(y.id) : [];
    if(!plans.length) return;
    if(!window.XLSX){ notice("The spreadsheet writer did not load. Reload the page and try again.", true); return; }
    const wb = XLSX.utils.book_new();
    for(const c of COVERAGES){
      const list = plansOfCov(plans, c.id), L = layoutFor(y.id, c.id), src = Census.latestCounts(y.id, c.id);
      for(const g of typeOrder(c.id)){
        const part = list.filter(p => catOf(p) === g);
        if(part.length) XLSX.utils.book_append_sheet(wb, sheet(part, L, src), (g === "All" ? c.name : `${c.name} ${g}`).slice(0, 31));
      }
    }
    const blob = new Blob([XLSX.write(wb, {type:"array", bookType:"xlsx"})]);
    const name = `${c ? c.name : "Client"} ${yearLabel(y)} benefit summaries`.replace(/[^\w .-]+/g, " ").replace(/\s+/g, " ").trim() + ".xlsx";
    try{
      const downloads = await window.claude?.use?.("downloads");
      if(!downloads) throw {message:"Exporting is not available in this view. Open the page signed in to claude.ai."};
      await downloads.save({filename:name, data:blob});
    }catch(e){ if(!e || e.code !== "declined") notice("The export did not save. " + ((e && e.message) || ""), true); }
  }

  return {
    block,
    click(act){ if(act !== "pm-export") return false; exportXlsx(); return true; },
    figures, tiersOf, NAME, keysOf, keyName, basisOf, countField, divOf, volName, showCount, rateText, parseRate, missingText, per,
    _test:{match, fromCensus, figures, sheet}
  };
})();
