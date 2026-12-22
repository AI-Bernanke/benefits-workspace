"use strict";
/* Coverages: medical, dental, vision, life and the rest. Each has its own shared layout per plan year, plan types, columns and way of pricing.
   Medical keeps the storage it always had: layouts/<yearId>, and plans with no coverage field. Other coverages use layouts/<yearId>_<coverage>.
   basis: "tier" (rates by family tier), "volume" (rate per unit of covered volume), "bands" (rate per $1,000 by age band), "head" (per employee). */
const COVERAGES = [
  {id:"medical", name:"Medical", main:true, types:["HMO","PPO","EPO","POS","HDHP"], net:true, basis:"tier"},
  {id:"dental", name:"Dental", main:true, types:["DPPO","DHMO","Indemnity"], net:true, basis:"tier",
    find:"group dental plans (DPPO, DHMO or DMO, indemnity)",
    better:"A lower deductible or member coinsurance is better. A higher annual maximum, a higher plan-paid percentage, a higher orthodontia maximum and shorter waiting periods are better.",
    sections:[["Deductible",[["dn_ded_i","Individual","individual calendar-year dental deductible"],["dn_ded_f","Family","family calendar-year dental deductible"]]],
      ["Maximum",[["dn_max","Annual maximum","maximum the plan pays per person per year"]]],
      ["Services",[["dn_prev","Preventive","preventive and diagnostic services: exams, cleanings, X-rays"],["dn_basic","Basic","basic services: fillings, simple extractions"],["dn_major","Major","major services: crowns, bridges, dentures"],["dn_endo","Endodontics and periodontics","root canals and gum treatment, and the class they fall in"]]],
      ["Orthodontia",[["dn_orth","Orthodontia","orthodontia cost share, and whether it covers children only or adults too"],["dn_orthm","Lifetime maximum","orthodontia lifetime maximum"]]],
      ["Provisions",[["dn_oonb","Out-of-network basis","how out-of-network claims are paid, such as 90th percentile UCR or the MAC fee schedule"],["dn_wait","Waiting periods","benefit waiting periods"]]]]},
  {id:"vision", name:"Vision", main:true, types:[], net:true, basis:"tier",
    find:"group vision plans",
    better:"Lower copays, higher allowances and shorter intervals between services are better.",
    sections:[["Copays",[["vs_exam","Eye exam","exam copay"],["vs_mat","Materials","materials or eyewear copay"]]],
      ["Eyewear",[["vs_lens","Standard lenses","single vision, bifocal and trifocal lens coverage"],["vs_frame","Frames","frame allowance, including any discount over the allowance"],["vs_cont","Contact lenses","elective contact lens allowance in place of glasses"]]],
      ["Frequency",[["vs_fex","Exams","how often an exam is covered"],["vs_fle","Lenses","how often lenses are covered"],["vs_ffr","Frames","how often frames are covered"]]]]},
  {id:"life", name:"Life", main:true, basis:"volume", unit:1000, units:[1000], volume:"Covered volume",
    find:"employer-paid basic group term life insurance (not voluntary or supplemental life)",
    better:"Higher benefit amounts, maximums and guaranteed issue amounts are better. Smaller or later age reductions are better. Portability, conversion and waiver of premium being included is better.",
    sections:[["Benefit",[["lf_ben","Employee benefit","benefit amount or multiple of salary"],["lf_max","Maximum benefit","maximum benefit amount"],["lf_gi","Guaranteed issue","guaranteed issue amount, without evidence of insurability"]]],
      ["Dependents",[["lf_sp","Spouse","basic dependent life amount for a spouse"],["lf_ch","Child","basic dependent life amount for a child"]]],
      ["Provisions",[["lf_red","Age reductions","benefit reduction schedule by age"],["lf_adb","Accelerated death benefit","accelerated or living benefit"],["lf_wop","Waiver of premium","waiver of premium on disability"],["lf_port","Portability and conversion","whether coverage can be ported or converted"]]]]},
  {id:"vlife", name:"Voluntary life", basis:"bands", unit:1000,
    find:"voluntary, supplemental or optional life insurance that employees pay for",
    better:"Higher maximums and guaranteed issue amounts, smaller increments, later or smaller age reductions, and portability or conversion being included are better.",
    sections:[["Employee",[["vl_ei","Benefit increments","employee benefit increments or multiples of salary"],["vl_em","Maximum benefit","employee maximum benefit"],["vl_eg","Guaranteed issue","employee guaranteed issue amount"]]],
      ["Spouse",[["vl_si","Benefit increments","spouse benefit increments"],["vl_sm","Maximum benefit","spouse maximum benefit"],["vl_sg","Guaranteed issue","spouse guaranteed issue amount"]]],
      ["Child",[["vl_cb","Benefit","child benefit amount"]]],
      ["Provisions",[["vl_red","Age reductions","benefit reduction schedule by age"],["vl_port","Portability and conversion","whether coverage can be ported or converted"]]]]},
  {id:"add", name:"AD&D", basis:"volume", unit:1000, units:[1000], volume:"Covered volume",
    find:"accidental death and dismemberment (AD&D) insurance, basic or voluntary, including AD&D sold together with life",
    better:"Higher benefit amounts and maximums and more added benefits are better. Smaller or later age reductions are better.",
    sections:[["Benefit",[["ad_ben","Employee benefit","AD&D benefit amount or multiple of salary"],["ad_max","Maximum benefit","maximum AD&D benefit"],["ad_dep","Dependents","spouse and child AD&D amounts"]]],
      ["Provisions",[["ad_sch","Loss schedule","percentage paid for loss of limbs, sight, speech or hearing"],["ad_add","Added benefits","seat belt, airbag, repatriation, education and similar benefits"],["ad_red","Age reductions","benefit reduction schedule by age"]]]]},
  {id:"std", name:"Short-term disability", basis:"volume", unit:10, units:[10,100], volume:"Covered volume",
    find:"short-term disability (STD) insurance",
    better:"A higher benefit percentage or weekly maximum, a shorter elimination period, a longer benefit duration and lighter pre-existing condition limits are better.",
    sections:[["Benefit",[["st_pct","Benefit percentage","percentage of weekly earnings replaced"],["st_max","Weekly maximum","maximum weekly benefit"]]],
      ["Timing",[["st_ea","Elimination period, accident","days before benefits start for an accident"],["st_es","Elimination period, illness","days before benefits start for an illness"],["st_dur","Benefit duration","maximum number of weeks benefits are paid"]]],
      ["Provisions",[["st_pre","Pre-existing conditions","pre-existing condition limitation"],["st_def","Definition of disability","definition of disability, including partial or residual"]]]]},
  {id:"ltd", name:"Long-term disability", basis:"volume", unit:100, units:[100], volume:"Covered monthly payroll",
    find:"long-term disability (LTD) insurance",
    better:"A higher benefit percentage or monthly maximum, a shorter elimination period, a longer benefit duration and own-occupation period, and lighter limitations are better.",
    sections:[["Benefit",[["lt_pct","Benefit percentage","percentage of monthly earnings replaced"],["lt_max","Monthly maximum","maximum monthly benefit"]]],
      ["Timing",[["lt_el","Elimination period","days before benefits start"],["lt_dur","Benefit duration","how long benefits are paid, such as to Social Security normal retirement age"],["lt_own","Own-occupation period","how long the own-occupation definition of disability applies"]]],
      ["Provisions",[["lt_pre","Pre-existing conditions","pre-existing condition limitation, such as 3/12"],["lt_mn","Mental health limit","mental illness and substance use benefit limitation"]]]]},
  {id:"accident", name:"Accident", basis:"tier",
    find:"group accident insurance (not AD&D)",
    better:"Higher benefit amounts and wider coverage, such as 24-hour instead of off-the-job, are better.",
    sections:[["Coverage",[["ac_job","On or off the job","24-hour or off-the-job coverage"]]],
      ["Care",[["ac_er","Emergency room","emergency room benefit"],["ac_adm","Hospital admission","hospital admission benefit"],["ac_day","Hospital stay, per day","daily hospital confinement benefit"],["ac_amb","Ambulance","ground and air ambulance benefits"]]],
      ["Injuries",[["ac_frac","Fractures","fracture benefit range"],["ac_disl","Dislocations","dislocation benefit range"]]],
      ["Provisions",[["ac_well","Wellness benefit","wellness or health screening benefit"],["ac_port","Portability","whether coverage can be ported"]]]]},
  {id:"critical", name:"Critical illness", basis:"bands", unit:1000,
    find:"critical illness or specified disease insurance, including cancer coverage",
    better:"Higher benefit and guaranteed issue amounts, more covered conditions, recurrence benefits and lighter pre-existing condition limits are better.",
    sections:[["Benefit",[["cr_ee","Employee benefit","employee benefit amounts"],["cr_sp","Spouse benefit","spouse benefit amounts"],["cr_ch","Child benefit","child benefit amount"],["cr_gi","Guaranteed issue","guaranteed issue amount"]]],
      ["Coverage",[["cr_cond","Covered conditions","conditions covered and any paid at a partial percentage"],["cr_rec","Recurrence","recurrence or additional occurrence benefit"]]],
      ["Provisions",[["cr_well","Wellness benefit","wellness or health screening benefit"],["cr_pre","Pre-existing conditions","pre-existing condition limitation"]]]]},
  {id:"indemnity", name:"Hospital indemnity", basis:"tier",
    find:"hospital indemnity insurance (a fixed cash benefit, not a medical plan)",
    better:"Higher benefit amounts, more covered days and lighter pre-existing condition limits are better.",
    sections:[["Benefit",[["hi_adm","Hospital admission","hospital admission benefit"],["hi_day","Hospital stay, per day","daily confinement benefit and maximum days"],["hi_icu","ICU admission","intensive care admission benefit"],["hi_icd","ICU stay, per day","daily intensive care benefit and maximum days"]]],
      ["Provisions",[["hi_new","Maternity","maternity or newborn coverage"],["hi_well","Wellness benefit","wellness or health screening benefit"],["hi_pre","Pre-existing conditions","pre-existing condition limitation"]]]]},
  {id:"eap", name:"EAP", basis:"head", unit:1, units:[1], volume:"Employees covered",
    find:"employee assistance programs (EAP)",
    better:"More counseling sessions, wider eligibility and more included services are better.",
    sections:[["Counseling",[["ea_ses","Sessions","number of counseling sessions, per issue or per year"],["ea_mode","How sessions are held","in person, phone or video"]]],
      ["Services",[["ea_who","Who is covered","employees, household members or dependents"],["ea_legal","Legal and financial","legal and financial consultations"],["ea_life","Work-life support","childcare, eldercare and similar referrals"]]]]},
  {id:"other", name:"Other", basis:"tier",
    find:"any other employee benefit with its own plan design, such as legal, identity theft, pet insurance, FSA or HSA",
    better:"Broader coverage, higher benefit amounts and fewer limits are better.",
    sections:[["Coverage",[["ot_what","What it covers","short description of what the benefit covers"],["ot_amt","Benefit amount","benefit amount, allowance or contribution limit"],["ot_who","Who is eligible","who can enroll"],["ot_lim","Limits and exclusions","main limits, waiting periods or exclusions"]]]]}
];
const COV = Object.fromEntries(COVERAGES.map(c => [c.id, c]));
COVERAGES.forEach(c => { c.types = c.types || []; });
const COV_ROW = {};   // row key -> {label, desc}, for coverages other than medical
for(const c of COVERAGES) for(const [, rows] of c.sections || []) for(const [key, label, desc] of rows) COV_ROW[key] = {label, desc};
const covOf = p => p && COV[p.coverage] ? p.coverage : "medical";
const covName = id => (COV[id] || COV.medical).name;
const covLower = id => { const n = covName(id); return /^(AD&D|EAP)$/.test(n) ? n : n.toLowerCase(); };
const BANDS = [["b0","Under 25"],["b25","25 to 29"],["b30","30 to 34"],["b35","35 to 39"],["b40","40 to 44"],["b45","45 to 49"],["b50","50 to 54"],["b55","55 to 59"],["b60","60 to 64"],["b65","65 to 69"],["b70","70 to 74"],["b75","75 and over"],["child","Children, one flat rate"]];
const VOL_KEYS = ["flat", ...BANDS.map(b => b[0])];
const COL_ONE = {id:"inn", name:"Benefit"};

// One category per plan for the second row of tabs. Coverages without plan types have a single group.
function typeCat(cov, t){
  if(cov === "medical") return planCat(t);
  if(cov !== "dental") return "All";
  const s = String(t || "").toUpperCase();
  if(/\bD?HMO\b|\bDMO\b|PREPAID/.test(s)) return "DHMO";
  if(/PPO/.test(s)) return "DPPO";
  return /INDEMN/.test(s) ? "Indemnity" : "Other";
}
const catOf = p => typeCat(covOf(p), p.planType);
const typeOrder = cov => COV[cov].types.length ? [...COV[cov].types, "Other"] : ["All"];
function normType(cov, t){ const k = typeCat(cov, t); return k === "Other" || k === "All" ? "" : k; }

const layoutId = (yearId, cov) => cov && cov !== "medical" ? yearId + "_" + cov : yearId;
function covLayout(cov){
  return {sections:COV[cov].sections.map(([name, rows], i) => ({id:"s_" + cov.slice(0, 10) + "_" + i, name, rows:rows.map(([key, label]) => ({key, label}))}))};
}

/* ---------- tabs ---------- */
const plansOfCov = (list, cov) => list.filter(p => covOf(p) === cov);
// Main coverages, those with a plan (current or proposed), and those someone added to this plan year.
function covTabs(yearId){
  const y = data.years.find(x => x.id === yearId), added = new Set(y && Array.isArray(y.coverages) ? y.coverages : []);
  const used = new Set(data.plans.filter(p => p.yearId === yearId).map(covOf));
  return COVERAGES.filter(c => c.main || used.has(c.id) || added.has(c.id));
}
function currentCov(){
  const tabs = covTabs(state.yearId);
  if(!tabs.some(c => c.id === state.cov)) state.cov = "medical";
  return state.cov;
}
function covTabsHtml(plans){
  const cur = currentCov(), tabs = covTabs(state.yearId), rest = COVERAGES.filter(c => !tabs.includes(c));
  return `<div class="covbar"><div class="covtabs" role="tablist" aria-label="Coverage">${tabs.map(c => {
      const n = plansOfCov(plans, c.id).length;
      return `<button type="button" role="tab" class="covtab" id="covtab-${c.id}" aria-selected="${c.id === cur}" data-act="cov-tab" data-id="${c.id}">${esc(c.name)}${n ? `<span class="n">${n}</span>` : ""}</button>`; }).join("")}</div>
    ${rest.length ? `<select class="covadd" id="covAdd" aria-label="Add a coverage"><option value="">+ Add coverage</option>${rest.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join("")}</select>` : ""}</div>`;
}
// Under an empty tab that someone added: a way to take it back out.
function covRemoveHtml(cov){
  const y = year(), added = y && Array.isArray(y.coverages) && y.coverages.includes(cov);
  return added && !COV[cov].main && !data.plans.some(p => p.yearId === y.id && covOf(p) === cov) ? `<button type="button" class="btn small" data-act="cov-remove" data-id="${cov}">Remove this tab</button>` : "";
}
async function saveCoverages(list){
  const y = year(); if(!y) return false;
  if(!db){ notice("You need edit access to change this plan year's coverages.", true); return false; }
  try{ await db.doc("years/" + y.id).update({coverages:list}); y.coverages = list; notice(""); return true; }
  catch(e){ notice("The coverage tabs could not be saved. " + ((e && e.message) || ""), true); return false; }
}
async function addCoverage(cov){
  const y = year(); if(!y || !COV[cov]) return;
  if(await saveCoverages([...new Set([...(y.coverages || []), cov])])){ state.cov = cov; confirmDel = null; viewYearBody(); $("covtab-" + cov)?.focus(); }
}
function covClick(act, t){
  if(act === "cov-tab"){ state.cov = t.dataset.id; confirmDel = null; viewYearBody(); $("covtab-" + state.cov)?.focus(); return true; }
  if(act === "cov-remove"){
    const y = year(), cov = t.dataset.id;
    saveCoverages((y.coverages || []).filter(c => c !== cov)).then(ok => { if(ok){ state.cov = "medical"; viewYearBody(); } });
    return true;
  }
  return false;
}
document.addEventListener("change", e => { if(e.target.id === "covAdd" && e.target.value) addCoverage(e.target.value); });

/* ---------- extraction: list the plans, then read each coverage ---------- */
function inventoryPrompt(body){
  return `You sort the plans in an employee benefits document (a carrier benefit summary, an SBC, a proposal or a full benefit guide) by type of coverage.

List every distinct plan the document gives benefit details for. An SBC usually covers one medical plan. A guide may cover many plans across several coverages. Skip a coverage that is only mentioned by name with no details. When basic life and AD&D are described together, list one life plan and one AD&D plan.

"coverage" is exactly one of:
${COVERAGES.map(c => `- "${c.id}": ${c.id === "medical" ? "group medical plans" : c.find}`).join("\n")}

For each plan return:
- "planName": the plan's name as printed. If it has none, use the carrier and coverage, such as "Unum Basic Life".
- "carrier": the insurance carrier, or "" if not stated
- "planType": for medical exactly one of HMO, PPO, EPO, POS, HDHP (HDHP for any high-deductible or HSA-qualified plan, even on a PPO network); for dental exactly one of DPPO, DHMO, Indemnity; otherwise "". Use "" when the document does not say.

Return only JSON in this shape: {"plans":[{"coverage":"","planName":"","carrier":"","planType":""}]}

${Rules.block("summaries")}

${body}`;
}
function covPrompt(cov, L, plans, body){
  const rows = layoutRows(L), net = COV[cov].net, shape = `{"value":"","page":null,"quote":""}`;
  const entry = net ? `{"inn":${shape},"oon":${shape}}` : `{"inn":${shape}}`;
  return `You extract ${covLower(cov)} plan benefits from an employee benefits document.

Read only these ${covLower(cov)} plans. Keep each plan's number "n":
${plans.map((p, i) => `- n ${i + 1}: ${JSON.stringify(p.planName || "Untitled plan")}${p.carrier ? ", carrier " + JSON.stringify(p.carrier) : ""}${p.planType ? ", type " + p.planType : ""}`).join("\n")}

For each plan fill "benefits": an object with exactly these keys, each holding ${net ? `"inn" (in-network) and "oon" (out-of-network)` : `"inn" (the plan's benefit)`}. A quoted description is a section and row name a benefits analyst wrote; find the benefit it names:
${rows.map(r => "  " + r.key + " = " + rowDesc(r)).join("\n")}

Each entry is {"value": string, "page": number or null, "quote": string}:
${VALUE_RULES}${net ? `
- If the plan has no out-of-network coverage, leave "oon" blank, or "Not covered" when the document says so.` : `
- When the benefit differs by employee class, put every class in the value, such as "Class 1: 2x salary; Class 2: $25,000".`}

Return only JSON in this shape: {"plans":[{"n":1,"benefits":{"${rows.length ? rows[0].key : "row"}":${entry}}}]}

${Rules.block("summaries")}

${body}`;
}
// Every plan in the document, sorted by coverage and filled in. layoutOf(cov) gives the rows to look for.
// Resolves {plans, failed:[coverage names whose details could not be read], rowOps:[row changes the rules asked for], rowErr}.
/* ---------- rows the team's rules ask for ---------- */
// Extraction fills the rows that exist, so a rule such as "extract Individual, Individual + Family and Family" has to change the rows first.
// ruleRows asks Claude which changes the rules call for; applyRuleRows makes them on a layout. The same rules and rows are asked about once a visit.
const ruleRowsAsked = new Map();
const looseLabel = s => String(s ?? "").toLowerCase().replace(/&|\band\b|\bplus\b/g, "+").replace(/[^a-z0-9+]+/g, "");
async function ruleRows(yearId, covs, layoutOf){
  if(!Rules.count("summaries", yearId)) return [];
  const rules = Rules.block("summaries", yearId), grid = covs.map(c => ({coverage:c, sections:layoutOf(c).sections.map(s => ({section:secLabel(s), rows:s.rows.map(rowLabel)}))})), id = rules + JSON.stringify(grid);
  if(!ruleRowsAsked.has(id)) ruleRowsAsked.set(id, (async () => {
    const sample = await window.claude?.use?.("sample"); if(!sample) throw new Error("Claude is not available in this view.");
    const r = await sample.json(`A benefits team reads carrier documents into a grid. Each coverage has sections, and each section has rows. Work out only the row changes the team's rules ask for, so the grid has a place for everything the rules want extracted.

- "add_row": a rule says to extract, include or show something no row covers. Use the existing section it belongs in, or name a new one. "row" is the label in the rule's own words. "after" is the existing or newly added row it should follow, or "" to put it first.
- "rename_row": only when a rule says to call a row something else. "row" is the current label and "to" the new one.
- "remove_row": only when a rule plainly says to leave a row out.
When a rule lists a section's rows, add the missing ones in the rule's order and leave the others alone. When a rule doesn't name a coverage, apply it to medical, and to another coverage only if it clearly fits there. A rule about how to write a value, or where to find it, changes no rows. If the grid already has every row the rules want, return an empty list.

Return only JSON: {"changes":[{"coverage":"medical","op":"add_row","section":"","row":"","after":"","to":""}]}
${rules}
GRID NOW:
${JSON.stringify(grid)}`, {modelTier:"default"});
    return (r && Array.isArray(r.changes) ? r.changes : []).slice(0, 60).filter(c => c && covs.includes(c.coverage) && ["add_row","rename_row","remove_row"].includes(c.op) && String(c.row || "").trim() && String(c.section || "").trim())
      .map(c => ({cov:c.coverage, op:c.op, section:String(c.section).trim().slice(0, 80), label:String(c.row).trim().slice(0, 80), after:String(c.after || "").trim(), to:String(c.to || "").trim().slice(0, 80), key:newKey("r")}));
  })().catch(e => { ruleRowsAsked.delete(id); throw e; }));
  return ruleRowsAsked.get(id);
}
// Makes the changes on L. inUse(key) protects rows that already hold values. Returns {said, keys}: what changed, and which existing row stands in for a new key.
function applyRuleRows(L, ops, inUse){
  const said = [], keys = {}, at = (s, l) => s.rows.find(r => looseLabel(r.label) === looseLabel(l));
  for(const o of ops){
    let s = L.sections.find(x => looseLabel(x.name) === looseLabel(o.section));
    if(o.op === "add_row"){
      if(layoutRows(L).some(r => r.key === o.key)) continue;
      const had = s && at(s, o.label); if(had){ keys[o.key] = had.key; continue; }
      if(!s){ s = {id:newKey("s"), name:o.section, rows:[]}; L.sections.push(s); }
      const prev = o.after && at(s, o.after); s.rows.splice(prev ? s.rows.indexOf(prev) + 1 : o.after ? s.rows.length : 0, 0, {key:o.key, label:o.label});
      said.push(`added ${o.label} to ${secLabel(s)}`);
    } else {
      const r = s && at(s, o.label); if(!r) continue;
      if(o.op === "rename_row"){ if(!o.to || at(s, o.to)) continue; r.label = o.to; said.push(`renamed ${o.label} to ${o.to} in ${secLabel(s)}`); }
      else if(!inUse(r.key)){ s.rows = s.rows.filter(x => x !== r); said.push(`left out ${o.label} from ${secLabel(s)}`); }
    }
  }
  return {said, keys};
}
const rowHasValue = (p, k) => Object.values((p.benefits || {})[k] || {}).some(e => e && String(e.value || "").trim());
function moveKeys(plans, keys){ for(const p of plans) for(const k in keys) if(p.benefits[k]){ if(!rowHasValue(p, keys[k])) p.benefits[keys[k]] = p.benefits[k]; delete p.benefits[k]; } }
// Puts the rules' rows on a draft and gives every plan of that coverage a cell for them. fresh: plans just read with the new rows.
function landRuleRows(d, ops, fresh){
  const said = [];
  for(const cov of new Set((ops || []).map(o => o.cov))){
    const L = draftLayout(d, cov), others = [...data.plans.filter(p => p.yearId === state.yearId), ...d.plans.filter(p => !fresh.includes(p))].filter(p => covOf(p) === cov);
    const r = applyRuleRows(L, ops.filter(o => o.cov === cov), k => others.some(p => rowHasValue(p, k)));
    moveKeys(plansOfCov(fresh, cov), r.keys);
    if(r.said.length){ d.dirty.add(cov); said.push(...r.said.map(t => cov === "medical" ? t : `${t} (${covLower(cov)})`)); for(const p of plansOfCov(d.plans, cov)) alignPlan(p, L); }
  }
  return said;
}
async function extractPlans(doc, sourceFile, layoutOf, onNote, yearId){
  const note = onNote || (() => {});
  note("finding the plans");
  const inv = await askClaude(doc, inventoryPrompt, note);
  const found = (inv && Array.isArray(inv.plans) ? inv.plans : Array.isArray(inv) ? inv : []).filter(p => p && typeof p === "object").slice(0, 30)
    .map(p => { const coverage = COV[p.coverage] ? p.coverage : "other"; return {coverage, planName:String(p.planName || "").trim(), carrier:String(p.carrier || "").trim(), planType:normType(coverage, p.planType), benefits:{}}; });
  if(!found.length) return {plans:[], failed:[], rowOps:[]};
  const covs = COVERAGES.map(c => c.id).filter(c => found.some(p => covOf(p) === c)), grid = Object.fromEntries(covs.map(c => [c, JSON.parse(JSON.stringify(layoutOf(c)))]));
  let rowOps = [], rowErr = null;
  if(Rules.count("summaries", yearId)){
    note("checking your rules for rows to add");
    try{ rowOps = await ruleRows(yearId, covs, c => grid[c]); }catch(e){ if(e && (e.code === "rate_limited" || e.code === "not_granted")) throw e; rowErr = e || true; }
    for(const c of covs) applyRuleRows(grid[c], rowOps.filter(o => o.cov === c), () => true);
  }
  // A few plans per question keeps answers complete; two questions at a time stays gentle on usage limits.
  const jobs = [];
  for(const c of COVERAGES){ const list = plansOfCov(found, c.id); for(let i = 0; i < list.length; i += 4) jobs.push({cov:c.id, list:list.slice(i, i + 4)}); }
  const failed = new Set(); let next = 0, done = 0, firstErr = null, stop = false;
  const total = jobs.length;
  const worker = async () => {
    while(next < jobs.length && !stop){
      const j = jobs[next++];
      note(total > 1 ? `${plural(found.length, "plan")} found, ${done} of ${total} parts read` : `${plural(found.length, "plan")} found`);
      try{
        const res = await askClaude(doc, body => covPrompt(j.cov, grid[j.cov], j.list, body), note);
        for(const r of (res && Array.isArray(res.plans) ? res.plans : [])){ const p = r && j.list[+r.n - 1]; if(p && r.benefits && typeof r.benefits === "object") p.benefits = r.benefits; }
      }catch(e){ firstErr = firstErr || e; failed.add(j.cov); if(e && (e.code === "rate_limited" || e.code === "not_granted")) stop = true; }
      done++;
    }
  };
  await Promise.all([worker(), worker()]);
  if(stop) for(const j of jobs.slice(next)) failed.add(j.cov);
  if(firstErr && failed.size === new Set(jobs.map(j => j.cov)).size) throw firstErr;
  return {plans:found.map(p => cleanPlan(p, sourceFile)), failed:[...failed].map(covName), rowOps, rowErr:!!rowErr};
}
