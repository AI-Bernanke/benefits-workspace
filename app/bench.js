"use strict";
/* Benchmarking: current and proposed plans against the market.
   Market data is a list of entries {metric, unit, planType, states, sizeMin, sizeMax, industry, peer, p10..p90, mean, year}. Built-in entries come from
   marketdata.js; uploaded sets are saved at market/<id> for every client or for one. metric is "<coverage>:<layout row>", "<coverage>:rate_<tier>"
   (monthly premium) or "<coverage>:ee_<tier>" (what the employee pays a month).
   The client's profile (clients/<id>.profile: state, employees, industry) picks the peer group. Year settings: years/<id>.bench {trend, source, scenario}. */
const Bench = (() => {
  const TIER = {EE:"Employee only", ES:"Employee + spouse", EC:"Employee + child(ren)", E1:"Employee + one", FAM:"Family"};
  const STATS = [["p10","10th"],["p25","25th"],["p50","Median"],["p75","75th"],["p90","90th"],["mean","Average"]];
  const INDUSTRY = Object.fromEntries(MARKET.INDUSTRIES), PLURAL = {day:"days", week:"weeks", month:"months", session:"sessions", visit:"visits", year:"years"};
  const MAX_ENTRIES = 400, MAX_TEXT = 140000;
  let work = null, profileOpen = false, takeaway = null;   // work: an upload in progress {stage, file, note, error, set}
  const clone = x => JSON.parse(JSON.stringify(x));
  const finite = v => v !== null && v !== "" && Number.isFinite(+v);
  const settings = y => { const b = (y && y.bench) || {}; return {trend:finite(b.trend) ? +b.trend : 0, source:b.source || "auto", scenario:b.scenario || null}; };
  const profile = c => (c && c.profile) || {};
  const sizeIndex = n => MARKET.SIZES.findIndex(s => n >= s[1] && n <= s[2]);
  const planYear = y => { const m = y && String(yearLabel(y)).match(/20\d\d/); return m ? +m[0] : null; };

  /* ---------- market entries ---------- */
  const PCT_KEY = {}, AVG_KEY = {};   // "metric|unit" -> key in marketdata.js
  for(const k of ["ded_ind","ded_fam","oopm_ind","oopm_fam"]) PCT_KEY[`medical:${k}|$`] = AVG_KEY[`medical:${k}|$`] = k;
  for(const k of ["pcp","specialist","hospital"]){ AVG_KEY[`medical:${k}|$`] = k + "_copay"; AVG_KEY[`medical:${k}|%`] = k + "_coins"; }
  for(const [t, m] of [["EE","EE"],["ES","E1"],["EC","E1"],["E1","E1"],["FAM","FAM"]]) for(const [a, b] of [["rate","prem"],["ee","cont"]]) PCT_KEY[`medical:${a}_${t}|$`] = AVG_KEY[`medical:${a}_${t}|$`] = `${b}_${m}`;
  const monthlyMetric = m => /:(rate|ee)_/.test(m);
  function builtin(metric, unit, prof){
    const id = `${metric}|${unit}`, out = [], per = monthlyMetric(metric) ? 12 : 1, base = {builtin:true, set:MARKET.source, year:MARKET.year, metric, unit};
    const scale = o => { const r = {}; for(const [k] of STATS) if(o[k] != null) r[k] = o[k] / per; return r; };
    const pk = PCT_KEY[id], ak = AVG_KEY[id];
    if(pk){
      const t = MARKET.pct[pk];
      if(prof.state && t[prof.state]) out.push(Object.assign({}, base, scale(t[prof.state]), {kind:"state", peer:MARKET.STATE_NAME[prof.state]}));
      out.push(Object.assign({}, base, scale(t.US), {kind:"us", peer:"United States"}));
    }
    if(ak){
      const a = MARKET.avg[ak], i = prof.employees ? sizeIndex(+prof.employees) : -1;
      if(i >= 0 && a.size[i] != null) out.push(Object.assign({}, base, {mean:a.size[i] / per, kind:"size", peer:MARKET.SIZES[i][0]}));
      if(prof.industry && a.ind[prof.industry] != null) out.push(Object.assign({}, base, {mean:a.ind[prof.industry] / per, kind:"industry", peer:INDUSTRY[prof.industry]}));
      if(!pk) out.push(Object.assign({}, base, {mean:a.us / per, kind:"us", peer:"United States"}));
    }
    return out;
  }
  const sets = cid => (data.market || []).filter(m => m.scope !== "client" || m.clientId === cid).sort((a, b) => (b.year || 0) - (a.year || 0) || (b.createdAt || 0) - (a.createdAt || 0));
  // Uploaded entries that fit this client and plan, closest first. An entry limited to a state, size, industry or plan type has to match it.
  function uploaded(metric, unit, type, prof, list){
    const out = [];
    for(const s of list) for(const e of s.entries || []){
      if(e.metric !== metric || e.unit !== unit) continue;
      let score = 0;
      if(e.planType){ if(e.planType !== type) continue; score += 4; }
      if(e.states && e.states.length){ if(!e.states.includes(prof.state)) continue; score += e.states.length === 1 ? 3 : 2; }
      if(e.sizeMin || e.sizeMax){ const n = +prof.employees; if(!n || n < (e.sizeMin || 0) || n > (e.sizeMax || 1e9)) continue; score += 3; }
      if(e.industry){ if(e.industry !== prof.industry) continue; score += 2; }
      out.push(Object.assign({}, e, {set:s.name, year:s.year || null, score, setId:s.id}));
    }
    return out.sort((a, b) => b.score - a.score || (b.year || 0) - (a.year || 0));
  }
  // The market for one line: the entry used for the verdict, and others shown for context.
  function market(metric, unit, type, ctx){
    const up = ctx.set.source === "builtin" ? [] : uploaded(metric, unit, type, ctx.prof, ctx.set.source === "auto" ? ctx.sets : ctx.sets.filter(s => s.id === ctx.set.source));
    const all = [...up, ...(ctx.set.source === "auto" || ctx.set.source === "builtin" ? builtin(metric, unit, ctx.prof) : [])];
    if(!all.length) return null;
    const aged = all.map(e => {
      const gap = monthlyMetric(metric) && ctx.set.trend && ctx.year && e.year ? ctx.year - e.year : 0; if(gap <= 0) return e;
      const f = (1 + ctx.set.trend / 100) ** gap, r = Object.assign({}, e, {trended:gap}); for(const [k] of STATS) if(r[k] != null) r[k] *= f; return r;
    });
    return {main:aged[0], others:aged.slice(1).filter(e => e.kind !== "us").slice(0, 2)};
  }

  /* ---------- reading plan values ---------- */
  // The number in a value as printed: {n, unit}. unit is $, %, x (times salary) or a time word. null when it can't be compared fairly.
  function parse(text, metric){
    const t = String(text || "").toLowerCase().replace(/(\d),(?=\d{3})/g, "$1").trim(); if(!t || /not covered|not applicable|^n\/?a$|varies/.test(t)) return null;
    const x = t.match(/(\d+(?:\.\d+)?)\s*(?:x|times)\b/); if(x && (!t.includes("$") || x.index < t.indexOf("$"))) return {n:+x[1], unit:"x"};
    const money = [...t.matchAll(/\$\s*([\d,]+(?:\.\d+)?)\s*(k|m)?\b/g)].map(m => +m[1].replace(/,/g, "") * (m[2] === "k" ? 1e3 : m[2] === "m" ? 1e6 : 1));
    const fam = /_fam$/.test(metric) && t.match(/\$\s*([\d,]+(?:\.\d+)?)\s*[:(]?\s*(?:per\s+)?family/); if(fam) return {n:+fam[1].replace(/,/g, ""), unit:"$"};
    if(money.length) return {n:money[0], unit:"$", several:new Set(money).size > 1};
    const p = t.match(/(\d+(?:\.\d+)?)\s*%/);
    if(p){
      let n = +p[1]; const med = metric.startsWith("medical:"), planPays = /plan pays|covered at|we pay/.test(t), youPay = /you pay|member pays|employee pays|coinsurance/.test(t);
      if(med){ if(planPays) n = 100 - n; else if(n > 50 && !youPay) return null; }
      else if(youPay && /^dental:/.test(metric)) n = 100 - n;
      return {n, unit:"%"};
    }
    if(/no charge|^none$|no deductible|covered in full|^free$/.test(t)) return {n:0, unit:"$"};
    const d = t.match(/(\d+(?:\.\d+)?)[\s-]*(day|week|month|session|visit|year)s?\b/); if(d) return {n:+d[1], unit:PLURAL[d[2]]};
    const plain = t.match(/^\$?([\d,]+(?:\.\d+)?)$/); return plain ? {n:+plain[1].replace(/,/g, ""), unit:"$"} : null;
  }
  // Which way is better for members. Medical lines are what members pay; elsewhere it depends on the line.
  const lowerBetter = (metric, label) => /:(rate|ee)_/.test(metric) || metric.startsWith("medical:") || /deductible|copay|elimination|waiting|exam$|materials|increment/i.test(label);
  function show(n, unit, metric){
    if(n == null) return "";
    if(unit === "$"){ const cents = monthlyMetric(metric) || (n < 100 && n % 1); return "$" + Number(n).toLocaleString("en-US", cents && n < 1000 ? {minimumFractionDigits:n % 1 ? 2 : 0, maximumFractionDigits:2} : {maximumFractionDigits:0}); }
    const v = Number(n).toLocaleString("en-US", {maximumFractionDigits:1});
    return unit === "%" ? v + "%" : unit === "x" ? v + "x salary" : `${v} ${unit}`;
  }
  // Where a value sits: a percentile when the market entry has a spread, otherwise the distance from its average.
  function place(n, e){
    const pts = [[10, e.p10], [25, e.p25], [50, e.p50], [75, e.p75], [90, e.p90]].filter(p => p[1] != null);
    if(pts.length >= 3){
      if(n < pts[0][1]) return {rank:pts[0][0], edge:"below", band:"low"};
      if(n > pts[pts.length - 1][1]) return {rank:pts[pts.length - 1][0], edge:"above", band:"high"};
      let r = pts[pts.length - 1][0];
      for(let i = 1; i < pts.length; i++) if(n <= pts[i][1]){ const [r0, v0] = pts[i - 1], [r1, v1] = pts[i]; r = v1 === v0 ? (r0 + r1) / 2 : r0 + (n - v0) / (v1 - v0) * (r1 - r0); break; }
      return {rank:Math.round(r), band:r < 25 ? "low" : r > 75 ? "high" : "mid"};
    }
    const mid = e.mean != null ? e.mean : e.p50; if(mid == null) return null;
    const diff = mid ? (n - mid) / mid * 100 : n ? 100 : 0;
    return {diff:Math.round(diff), zero:n === 0, band:diff < -10 ? "low" : diff > 10 ? "high" : "mid"};
  }
  function verdict(metric, label, at){
    if(!at) return null;
    const low = lowerBetter(metric, label), good = at.band === "mid" ? "mid" : (at.band === "low") === low ? "good" : "bad";
    const word = /:rate_/.test(metric) ? {good:"Below market", mid:"Typical", bad:"Above market"} : /:ee_/.test(metric) ? {good:"Employees pay less", mid:"Typical", bad:"Employees pay more"} : {good:"Richer", mid:"Typical", bad:"Leaner"};
    const ord = n => n + (n % 100 > 10 && n % 100 < 14 ? "th" : ["th","st","nd","rd"][n % 10] || "th");
    const where = at.rank != null ? (at.edge ? `${at.edge === "below" ? "Below" : "Above"} the ${ord(at.rank)} percentile` : `${ord(at.rank)} percentile`) : at.zero ? "Nothing to pay" : at.diff === 0 ? "At the average" : `${Math.abs(at.diff)}% ${at.diff < 0 ? "below" : "above"} average`;
    return {tone:good, word:word[good], where};
  }

  /* ---------- the comparison ---------- */
  function build(y, c, cov, withOptions){
    const set = settings(y), ctx = {set, prof:profile(c), sets:sets(c && c.id), year:planYear(y)}, L = layoutFor(y.id, cov);
    const cur = plansOfCov(plansFor(y.id), cov), opt = withOptions ? plansOfCov(Marketing.optionsInYear(y.id), cov) : [];
    const cols = [...cur.map(p => ({p})), ...opt.map(p => ({p, proposed:true}))], tiered = COV[cov].basis === "tier";
    const scs = Contrib.list(y.id), sc = scs.find(s => s.id === set.scenario) || scs[0] || null, C = sc ? Contrib._test.calc(sc, y.id) : null;
    const missing = [], line = (metric, label, values) => {
      const parsed = cols.map((col, i) => values(col, i));
      // One market per unit in play: a copay is compared with copays, a coinsurance with coinsurance.
      const units = [...new Set(parsed.filter(v => v && v.v).map(v => v.v.unit))], cells = [], markets = [];
      for(const u of units){ const types = cols.map((col, i) => parsed[i] && parsed[i].v && parsed[i].v.unit === u ? normType(cov, col.p.planType) : null); const first = types.find(t => t !== null);
        const m = market(metric, u, first, ctx); if(m) markets.push({unit:u, m, type:first}); }
      if(!markets.length){ if(parsed.some(v => v && v.text)) missing.push(label); return null; }
      parsed.forEach((v, i) => {
        if(!v || !v.text){ cells.push(null); return; }
        const own = v.v && market(metric, v.v.unit, normType(cov, cols[i].p.planType), ctx);
        const at = own && place(v.v.n, own.main); cells.push({text:v.text, n:v.v && v.v.n, unit:v.v && v.v.unit, several:v.v && v.v.several, e:own && own.main, verdict:verdict(metric, label, at)});
      });
      return {metric, label, markets, cells};
    };
    const groups = [], add = (name, rows) => { rows = rows.filter(Boolean); if(rows.length) groups.push({name, rows}); };
    for(const s of L.sections) add(secLabel(s), s.rows.map(r => line(`${cov}:${r.key}`, rowLabel(r), col => {
      const row = entryRow(col.p, r), colId = (col.p.columns.find(k => k.id === "inn") || col.p.columns[0] || {}).id, e = row && row[colId]; return e && e.value ? {text:e.value, v:parse(e.value, `${cov}:${r.key}`)} : null; })));
    const design = groups.length;
    if(tiered){
      const keys = ["EE","ES","EC","E1","FAM"].filter(k => cols.some(col => Premium.tiersOf(col.p).includes(k)));
      const cell = n => n == null ? null : {text:show(n, "$", "x:rate_"), v:{n, unit:"$"}};
      add("Monthly premium", keys.map(k => line(`${cov}:rate_${k}`, TIER[k], col => cell(col.p.rates && col.p.rates[k]))));
      if(C) add(`What employees pay a month (${sc.name})`, keys.map(k => line(`${cov}:ee_${k}`, TIER[k], col => {
        const x = col.proposed ? [...C.slots.values()].find(s => s.opt && s.opt.id === col.p.id) : C.slots.get(col.p.id);
        return x && (col.proposed || !x.opt) && x.rows[k] ? cell(x.rows[k].ee) : null; })));
    } else if(COV[cov].basis === "volume" || COV[cov].basis === "head") add("Monthly rate", [line(`${cov}:rate_flat`, COV[cov].basis === "head" ? "Per employee" : `Per ${Premium.per(COV[cov].unit)}`, col => { const n = col.p.rates && col.p.rates.flat; return n == null || Premium.divOf(col.p) !== (COV[cov].unit || 1) ? null : {text:"$" + n, v:{n, unit:"$"}}; })]);
    const tally = cols.map((_, i) => { const t = {good:0, mid:0, bad:0}; groups.slice(0, design).forEach(g => g.rows.forEach(r => { const v = r.cells[i] && r.cells[i].verdict; if(v) t[v.tone]++; })); return t; });
    return {cols, groups, tally, missing, ctx, scenarios:scs, sc, cur, opt};
  }

  /* ---------- the screen ---------- */
  const pick = (id, opts, cur, attrs) => `<select class="field ct-sel" id="${id}" ${attrs || ""}>${opts.map(([v, l]) => `<option value="${esc(v)}"${String(v) === String(cur == null ? "" : cur) ? " selected" : ""}>${esc(l)}</option>`).join("")}</select>`;
  function panel(c, y){
    if(!y) return "";
    if(work) return uploadView(c, y);
    const plans = plansFor(y.id), go_ = `<button type="button" class="linkbtn" data-act="nav-tool" data-id="${esc(y.id)}" data-client="${esc(y.clientId)}" data-sec="summaries">Open Benefit summaries</button>`;
    let h = `<div class="panelhead"><h2>Benchmarking</h2><div class="cx-actions">${plans.length ? `<button class="btn" type="button" data-act="bm-export">Export to Excel</button>` : ""}<button class="btn primary" type="button" data-act="bm-upload">Upload market data</button></div></div>`;
    if(!loaded.plans || !loaded.market) return h + `<div class="empty">Loading…</div>`;
    h += `<div class="bm" id="bmRoot">` + profileBar(c);
    if(!plans.length) return h + `<div class="empty"><p>Save the current plans in Benefit summaries first, then compare them with the market here.</p>${go_}</div>${library(c)}</div>`;
    const covs = COVERAGES.filter(k => plans.some(p => covOf(p) === k.id)), cov = covs.some(k => k.id === state.cov) ? state.cov : covs[0].id;
    const B = build(y, c, cov, state.bmProposed !== false), set = B.ctx.set, hasOpt = plansOfCov(Marketing.optionsInYear(y.id), cov).length;
    h += `<div class="covbar"><div class="covtabs" role="tablist" aria-label="Coverage">${covs.map(k => `<button type="button" role="tab" class="covtab" id="covtab-${k.id}" aria-selected="${k.id === cov}" data-act="cov-tab" data-id="${k.id}">${esc(k.name)}</button>`).join("")}</div></div>`;
    h += `<div class="ct-set bm-set"><label>Market data ${pick("bm-source", [["auto","Closest match, uploads first"],["builtin","Federal data only"], ...B.ctx.sets.map(s => [s.id, s.name + " only"])], set.source, `data-bm="source"`)}</label>
      ${B.sc && B.scenarios.length > 1 ? `<label>Contributions from ${pick("bm-scenario", B.scenarios.map(s => [s.id, s.name]), B.sc.id, `data-bm="scenario"`)}</label>` : ""}
      <label>Raise market premiums a year <span class="ct-f"><input class="ct-in" id="bm-trend" data-bm="trend" inputmode="decimal" value="${set.trend || ""}" placeholder="0">%</span></label>
      ${hasOpt ? `<label class="bm-check"><input type="checkbox" id="bm-prop"${state.bmProposed !== false ? " checked" : ""}> Show proposed plans</label>` : ""}</div>`;
    const oldest = B.ctx.year && Math.min(...B.groups.flatMap(g => g.rows).filter(r => monthlyMetric(r.metric)).flatMap(r => r.markets.map(m => m.m.main.year || 9999)));
    if(oldest && oldest < B.ctx.year && !set.trend) h += `<p class="notice bm-age">Market premiums are from ${oldest} and this plan year is ${B.ctx.year}. Enter a yearly increase above to bring them forward, or expect the client's rates to look high.</p>`;
    if(!B.groups.length) h += `<div class="empty"><p>${noData(cov)}</p><button type="button" class="btn small" data-act="bm-upload">Upload market data</button></div>`;
    else h += table(B, cov) + (B.missing.length ? `<p class="pm-note">No market data yet for: ${esc([...new Set(B.missing)].join(", "))}. Uploading a survey that covers them adds them to this table.</p>` : "") + takeawayBox(B, cov);
    return h + library(c) + `</div>`;
  }
  function noData(cov){
    const o = MARKET.OFFERED[cov];
    return `The federal surveys don't publish ${esc(covLower(cov))} plan designs or rates${o ? `, only that ${o}% of private industry workers are offered this coverage (BLS, March 2026)` : ""}. Upload a survey or carrier benchmark that covers ${esc(covLower(cov))} and it will be compared here.`;
  }
  function profileBar(c){
    const p = profile(c), full = p.state && p.employees && p.industry, bits = [p.state && MARKET.STATE_NAME[p.state], p.employees && `${Number(p.employees).toLocaleString()} employees`, p.industry && INDUSTRY[p.industry]].filter(Boolean);
    if(full && !profileOpen) return `<div class="bm-prof"><span>Compared with employers like ${esc(c.name)}: <b>${esc(bits.join(", "))}</b></span><button type="button" class="btn small" data-act="bm-prof">Change</button></div>`;
    return `<form class="ct-new bm-form" id="bmProfForm"><p>${full ? "" : `Tell us about ${esc(c ? c.name : "this client")} once, and every plan year is compared with similar employers.`}</p>
      <label>State ${pick("bmState", [["","Choose"], ...Object.entries(MARKET.STATE_NAME).filter(([k]) => k !== "US").sort((a, b) => a[1].localeCompare(b[1]))], p.state)}</label>
      <label>Employees <input class="field" id="bmEmp" inputmode="numeric" value="${p.employees || ""}" placeholder="e.g. 250" autocomplete="off"></label>
      <label>Industry ${pick("bmInd", [["","Choose"], ...MARKET.INDUSTRIES], p.industry)}</label>
      <div><button class="btn small primary" type="submit">Save</button>${full ? `<button class="btn small" type="button" data-act="bm-prof-cancel">Cancel</button>` : ""}</div></form>`;
  }
  // Some markets publish only an average. Those get a thin plain line, so it can't be mistaken for a range.
  const hasSpread = e => (e.p25 != null && e.p75 != null) || (e.p10 != null && e.p90 != null);
  // The market's spread for one line, with each plan marked by its column number.
  function strip(r, mk, cols){
    const e = mk.m.main, dots = r.cells.map((x, i) => x && x.n != null && x.unit === mk.unit ? {n:x.n, i} : null).filter(Boolean), pts = [e.p10, e.p25, e.p50, e.p75, e.p90, e.mean, ...dots.map(d => d.n)].filter(v => v != null);
    let lo = Math.min(...pts), hi = Math.max(...pts); if(e.p25 == null && e.p75 == null){ const m = e.p50 != null ? e.p50 : e.mean; lo = Math.min(lo, m * .5); hi = Math.max(hi, m * 1.5); }
    const pad = (hi - lo || Math.abs(hi) || 1) * .08; lo -= pad; hi += pad;
    const x = v => ((v - lo) / (hi - lo) * 100).toFixed(1), span = (a, b, cls) => a != null && b != null ? `<i class="${cls}" style="left:${x(a)}%;width:${(x(b) - x(a)).toFixed(1)}%"></i>` : "", mid = e.p50 != null ? e.p50 : e.mean;
    return `<div class="bm-strip" aria-hidden="true">${hasSpread(e) ? "" : `<i class="base"></i>`}${span(e.p10, e.p90, "wide")}${span(e.p25, e.p75, "half")}${mid != null ? `<i class="mid" style="left:${x(mid)}%" title="${e.p50 != null ? "Median" : "Average"}: ${esc(show(mid, mk.unit, r.metric))}"></i>` : ""}${dots.map(d => `<b class="${cols[d.i].proposed ? "prop" : ""}" style="left:${x(d.n)}%" title="${esc(`${cols[d.i].p.planName || "Plan"}: ${r.cells[d.i].text}`)}">${d.i + 1}</b>`).join("")}</div>`;
  }
  const peerHas = e => !!e.planType && String(e.peer || "").toLowerCase().includes(e.planType.toLowerCase());
  function marketCell(r, cols){
    return r.markets.map(mk => {
      const e = mk.m.main, f = n => esc(show(n >= 100 ? Math.round(n) : n, mk.unit, r.metric)), many = r.markets.length > 1 ? `<b>${mk.unit === "$" ? "Copays" : mk.unit === "%" ? "Coinsurance" : esc(mk.unit)}:</b> ` : "";
      const t = e.p25 != null && e.p75 != null ? `${many}<b>${f(e.p25)} to ${f(e.p75)}</b>${e.p50 != null ? `, median ${f(e.p50)}` : ""}` : e.p50 != null ? `${many}Median <b>${f(e.p50)}</b>` : `${many}Average <b>${f(e.mean)}</b>`;
      const who = [e.peer || "All employers", peerHas(e) ? "" : e.planType, e.builtin ? "" : e.set, e.year].filter(Boolean).join(", ");
      return strip(r, mk, cols) + `<div>${t}</div><small>${esc(who)}${e.trended ? ", trended" : ""}</small>` + (mk.m.others.length ? `<small>${mk.m.others.map(o => `${esc(o.peer || "All employers")}: ${o.mean != null ? f(o.mean) + " average" : f(o.p50) + " median"}`).join("; ")}</small>` : "");
    }).join("");
  }
  function table(B, cov){
    let h = `<div class="bm-legend"><span><i class="k half"></i>Middle half of employers</span><span><i class="k wide"></i>10th to 90th percentile</span>${B.groups.some(g => g.rows.some(r => r.markets.some(m => !hasSpread(m.m.main)))) ? `<span><i class="k base"></i>No range published</span>` : ""}<span><i class="k mid"></i>Median or average</span><span><b class="k">1</b>Plan, by column number</span></div>
      <div class="scroll"><table class="cmp bmt"><thead><tr><th class="rowlab">Benefit</th><th class="bm-mh">The market</th>${B.cols.map((c, i) => { const t = B.tally[i], n = t.good + t.mid + t.bad; return `<th data-planhead="${esc(c.p.id)}"><span class="bm-num${c.proposed ? " prop" : ""}">${i + 1}</span><span class="mk-tag${c.proposed ? " prop" : ""}">${c.proposed ? "Proposed" : "Current"}</span><div class="pname">${esc(c.p.planName || "Untitled plan")}</div><div class="psub">${esc([c.p.carrier, c.p.planType].filter(Boolean).join(", "))}</div>${n ? `<div class="psub">Plan design: ${t.good} richer, ${t.mid} typical, ${t.bad} leaner</div>` : ""}</th>`; }).join("")}</tr></thead><tbody>`;
    for(const g of B.groups){
      h += `<tr class="grouprow"><td class="rowlab" style="background:var(--sunk);color:var(--ink);font-weight:700">${esc(g.name)}</td>${"<td></td>".repeat(B.cols.length + 1)}</tr>`;
      for(const r of g.rows) h += `<tr><td class="rowlab">${esc(r.label)}</td><td class="bm-m">${marketCell(r, B.cols)}</td>${r.cells.map(x => !x ? `<td><span class="val nil">—</span></td>` : `<td><span class="val">${esc(x.text)}</span>${x.verdict ? `<div class="bm-v ${x.verdict.tone}">${esc(x.verdict.word)}</div><small>${esc(x.verdict.where)}${x.several ? ". Uses the first amount" : ""}</small>` : `<small>Can't be compared as written</small>`}</td>`).join("")}</tr>`;
    }
    return h + `</tbody></table></div>`;
  }
  const sigOf = (B, cov) => cov + JSON.stringify(facts(B).map(r => r.plans));
  function takeawayBox(B, cov){
    const on = takeaway && takeaway.sig === sigOf(B, cov);
    return `<section class="bm-take"><div class="panelhead"><h3>Takeaway</h3>${on && takeaway.busy ? `<span class="mk-busy" role="status"><span class="dot"></span>Writing…</span>` : `<button type="button" class="btn small" data-act="bm-take">${on && takeaway.text ? "Write it again" : "Write it with Claude"}</button>`}</div>
      ${on && takeaway.text ? takeaway.text.split(/\n+/).filter(Boolean).map(p => `<p>${esc(p.replace(/^[-*•]\s*/, ""))}</p>`).join("") : on && takeaway.error ? `<p class="mk-fail">${esc(takeaway.error)}</p>` : on ? "" : `<p class="pm-note">A short plain-English read of this table for a client conversation.</p>`}</section>`;
  }
  function library(c){
    const list = sets(c && c.id);
    return `<section class="bm-lib"><h3>Market data in use</h3><ul>
      <li><div><b>Federal data, built in</b><small>Medical: MEPS Insurance Component 2025, private employers, from AHRQ. State figures are percentiles across every employer size and industry; size and industry figures are national averages. The survey doesn't publish all three combined, or by HMO and PPO. Some state figures, mostly at the low and high ends, rest on few employers.</small>
        <small><a href="https://meps.ahrq.gov/data_stats/summ_tables/meps-ic-table-series.shtml" target="_blank" rel="noopener">MEPS tables</a> <a href="https://www.bls.gov/news.release/archives/ebs2_09252026.htm" target="_blank" rel="noopener">BLS benefits release</a></small></div></li>
      ${list.map(s => `<li><div><b>${esc(s.name)}</b><small>${esc([s.source, s.year, `${(s.entries || []).length} figures`, s.scope === "client" ? "this client only" : "every client"].filter(Boolean).join(", "))}</small></div><button type="button" class="btn small danger" data-act="bm-del" data-id="${esc(s.id)}">Remove</button></li>`).join("")}</ul></section>`;
  }

  /* ---------- uploading market data ---------- */
  function catalog(y){
    const out = [];
    for(const c of COVERAGES){
      for(const r of layoutRows(layoutFor(y.id, c.id))) out.push({id:`${c.id}:${r.key}`, label:`${c.name}: ${secLabel(r.section)}, ${rowLabel(r)}`});
      if(c.basis === "tier") for(const [k, t] of Object.entries(TIER)) out.push({id:`${c.id}:rate_${k}`, label:`${c.name}: total premium, ${t.toLowerCase()}`}, {id:`${c.id}:ee_${k}`, label:`${c.name}: employee's share of premium, ${t.toLowerCase()}`});
      else if(c.basis !== "bands") out.push({id:`${c.id}:rate_flat`, label:`${c.name}: monthly rate per ${c.basis === "head" ? "employee" : Premium.per(c.unit)}`});
    }
    return out;
  }
  function prompt(y, body){
    return `You organize employee benefits market data (a benchmark survey, a carrier report or a broker's own data) so a client's plans can be compared with it.

Pull out every figure that matches one of these measures. Use the measure's id exactly:
${catalog(y).map(m => `- ${m.id} = ${m.label}`).join("\n")}

For each figure return an entry:
- "metric": the id
- "unit": "$", "%", "x" (times salary), "days", "weeks", "months", "sessions" or "visits". Report a copay in "$" and a coinsurance in "%". For medical, "%" is what the member pays. For dental services, "%" is what the plan pays.
- "basis": for premiums and employee shares only, "annual" or "monthly" as the source states it
- any of "p10","p25","p50","p75","p90","mean" that the source gives, as plain numbers. p50 is the median. A "typical" or "most common" value is p50 only if the source calls it a median; otherwise leave it out.
- who it describes, only as far as the source says: "planType" (HMO, PPO, EPO, POS, HDHP, DPPO, DHMO, Indemnity), "states" (two-letter codes; list each state in a named region), "sizeMin" and "sizeMax" (employee counts), "industry" (${MARKET.INDUSTRIES.map(i => `${i[0]} = ${i[1]}`).join("; ")}), and "peer", a short plain label such as "West, 100 to 499 employees"
- "where": the page or sheet and the words or cell it came from, at most 120 characters

Use the newest year when several are shown. In-network figures only. Copy numbers as printed; never estimate, average or convert them. Leave out anything that doesn't match a measure. Return at most ${MAX_ENTRIES} entries, the broadest groups first.

Return only JSON: {"name":"short name of the source","source":"who published it","year":2026,"entries":[{"metric":"","unit":"$","basis":"","planType":"","states":[],"sizeMin":null,"sizeMax":null,"industry":"","peer":"","p10":null,"p25":null,"p50":null,"p75":null,"p90":null,"mean":null,"where":""}],"left_out":"one sentence on what the file has that didn't fit, or empty"}
${Rules.block("benchmark")}
${body}`;
  }
  function cleanSet(raw, y){
    const ids = new Map(catalog(y).map(m => [m.id, m.label])), entries = [];
    for(const e of (raw && Array.isArray(raw.entries) ? raw.entries : []).slice(0, MAX_ENTRIES)){
      if(!e || !ids.has(e.metric)) continue;
      const unit = ["$","%","x",...Object.values(PLURAL)].includes(e.unit) ? e.unit : "$", per = monthlyMetric(e.metric) && e.basis === "annual" ? 12 : 1, o = {metric:e.metric, unit};
      for(const [k] of STATS) if(finite(e[k]) && +e[k] >= 0) o[k] = Math.round(+e[k] / per * 1e4) / 1e4;
      if(!STATS.some(([k]) => o[k] != null)) continue;
      const cov = e.metric.split(":")[0], type = normType(cov, e.planType); if(type) o.planType = type;
      const st = (Array.isArray(e.states) ? e.states : []).map(s => String(s).toUpperCase()).filter(s => s !== "US" && MARKET.STATE_NAME[s]); if(st.length && st.length < 50) o.states = [...new Set(st)];
      if(finite(e.sizeMin) && +e.sizeMin > 1) o.sizeMin = Math.round(+e.sizeMin); if(finite(e.sizeMax) && +e.sizeMax > 0) o.sizeMax = Math.round(+e.sizeMax);
      if(INDUSTRY[e.industry]) o.industry = e.industry;
      o.peer = String(e.peer || "").slice(0, 80); o.where = String(e.where || "").slice(0, 160); entries.push(o);
    }
    return {name:String(raw && raw.name || "").trim().slice(0, 80), source:String(raw && raw.source || "").trim().slice(0, 120), year:finite(raw && raw.year) && +raw.year > 1990 && +raw.year < 2100 ? +raw.year : null, entries, leftOut:String(raw && raw.left_out || "").slice(0, 300)};
  }
  async function readText(file, note){
    if(/\.pdf$/i.test(file.name)) return docFor(file, note);
    if(!/\.(xlsx|xls|xlsm|xlsb|csv|tsv)$/i.test(file.name)) throw new Error("Use a PDF, Excel or CSV file.");
    const tables = await Census.engine.readFile(file, note);
    const text = tables.map(t => `=== SHEET ${t.name} ===\n` + t.rows.map((r, i) => `row ${i + 1}: ${r.join(" | ")}`).join("\n")).join("\n\n");
    return {text:text.slice(0, MAX_TEXT), chars:Math.max(300, text.length), pages:tables.length, total:tables.length, cut:text.length > MAX_TEXT, sheet:true};
  }
  async function handle(file){
    if(!file || !work || work.stage === "working") return;
    const y = year(), mine = work = {stage:"working", file:file.name, note:"Reading the file"}; redraw();
    try{
      const doc = await readText(file, n => { mine.note = "Reading, " + n; if(work === mine) redraw(); });
      mine.note = "Claude is organizing the data"; if(work === mine) redraw();
      const res = cleanSet(await askClaude(doc, body => prompt(y, doc.sheet ? "SPREADSHEET:\n" + doc.text : body)), y);
      if(work !== mine) return;
      if(!res.entries.length) throw new Error("No figures in this file match the benefits this workspace compares." + (res.leftOut ? " " + res.leftOut : ""));
      res.name = res.name || file.name.replace(/\.[a-z0-9]+$/i, ""); res.scope = "all";
      if(doc.cut || doc.total > doc.pages) res.partial = "The file is long, so only the first part was read. Split it to bring in the rest.";
      work = {stage:"review", file:file.name, set:res}; redraw();
    }catch(e){ if(work === mine){ work = {stage:"pick", error:errText(e, "The file could not be read.")}; redraw(); } }
  }
  function uploadView(c, y){
    const back = `<div class="panelhead"><h2>${work.stage === "review" ? "Check the market data" : "Upload market data"}</h2></div>`;
    if(work.stage === "working") return back + `<ul class="steps"><li class="on"><span class="dot"></span>${esc(work.note)}…</li></ul><p class="pm-note">${esc(work.file)}</p>`;
    if(work.stage === "pick") return back + `<p class="pm-note">Use a survey, a carrier benchmark or your own book of business, as a PDF, Excel or CSV. Claude matches its figures to the benefits here and you check them before they're saved. Upload only data your organization is allowed to use, and remove employee names first.</p>
      ${work.error ? `<div class="notice bad">${esc(work.error)}</div>` : ""}<label class="drop" for="bmFile" id="bmDrop"><b>Drop a file here, or choose one</b><span>PDF, Excel or CSV</span><input type="file" id="bmFile" accept=".pdf,.xlsx,.xls,.xlsm,.xlsb,.csv,.tsv"></label>
      <div><button type="button" class="btn" data-act="bm-cancel">Cancel</button></div>`;
    const s = work.set, names = new Map(catalog(y).map(m => [m.id, m.label]));
    return back + `<div class="bm" id="bmRoot"><p class="pm-note">Claude found ${plural(s.entries.length, "figure")} in ${esc(work.file)}. Check them against the file, fix or remove any that are off, then save. Premiums and employee shares are shown monthly.${s.leftOut ? " Left out: " + esc(s.leftOut) : ""}</p>
      ${s.partial ? `<div class="notice">${esc(s.partial)}</div>` : ""}
      <div class="ct-new"><label>Name<input class="field" data-bms="name" id="bms-name" value="${esc(s.name)}" maxlength="80"></label><label>Published by<input class="field" data-bms="source" id="bms-source" value="${esc(s.source)}" maxlength="120"></label><label>Year<input class="field" data-bms="year" id="bms-year" inputmode="numeric" value="${s.year || ""}" maxlength="4"></label>
        <label>Use it for ${pick("bms-scope", [["all","Every client"],["client",`${c ? c.name : "This client"} only`]], s.scope, `data-bms="scope"`)}</label></div>
      <div class="scroll"><table class="cmp pmt bm-rev"><thead><tr><th class="rowlab">Measure</th><th>Compared group</th>${STATS.map(x => `<th class="num">${x[1]}</th>`).join("")}<th>Found in</th><th></th></tr></thead><tbody>${s.entries.map((e, i) => `<tr><td class="rowlab">${esc(names.get(e.metric) || e.metric)}${e.unit === "$" ? "" : ` (${esc(e.unit)})`}</td><td>${esc([e.peer || "All employers", peerHas(e) ? "" : e.planType].filter(Boolean).join(", "))}</td>${STATS.map(([k, l]) => `<td class="num"><input class="ct-in" data-bme="${i}" data-k="${k}" inputmode="decimal" value="${e[k] != null ? e[k] : ""}" aria-label="${esc((names.get(e.metric) || "") + ", " + l)}"></td>`).join("")}<td><small>${esc(e.where)}</small></td><td><button type="button" class="iconbtn" data-act="bm-drop" data-id="${i}" aria-label="Remove this figure" title="Remove">${X_ICON}</button></td></tr>`).join("")}</tbody></table></div>
      <div class="savebar"><span>Saved for ${s.scope === "client" ? esc(c ? c.name : "this client") + " only" : "every client in the workspace"}</span><div><button class="btn" type="button" data-act="bm-cancel">Discard</button><button class="btn primary" type="button" data-act="bm-save">Save market data</button></div></div></div>`;
  }
  async function saveSet(){
    const s = work.set, id = uid(); if(!db){ notice("You need edit access to save market data.", true); return; }
    const entries = s.entries.filter(e => STATS.some(([k]) => e[k] != null)); if(!entries.length){ notice("Every figure is blank. Discard this upload instead.", true); return; }
    const doc = {id, name:s.name || "Market data", source:s.source, year:s.year, scope:s.scope, clientId:s.scope === "client" ? state.clientId : null, entries, file:work.file, createdAt:Date.now()};
    try{ await db.doc("market/" + id).set(clone(doc)); }catch(e){ notice("The market data could not be saved. " + ((e && e.message) || ""), true); return; }
    if(!data.market.some(m => m.id === id)) data.market.push(doc);
    work = null; notice(`${doc.name} is saved and used wherever it fits a client better than the federal data.`); redraw();
  }

  /* ---------- actions ---------- */
  function redraw(focusId){ if(state.view === "year" && state.section === "benchmark"){ viewYearBody(); if(focusId) $(focusId)?.focus(); } }
  async function saveYear(patch){
    const y = year(), next = Object.assign({}, y.bench || {}, patch); y.bench = next;
    if(db) try{ await db.doc("years/" + y.id).update({bench:clone(next)}); }catch(e){ notice("That setting could not be saved. " + ((e && e.message) || ""), true); }
  }
  async function saveProfile(cid, prof){
    if(!db) throw new Error("You need edit access to change a client.");
    await db.doc("clients/" + cid).update({profile:clone(prof)}); const c = data.clients.find(x => x.id === cid); if(c) c.profile = prof;
  }
  function facts(B){
    return B.groups.flatMap(g => g.rows.map(r => ({group:g.name, line:r.label, market:r.markets.map(m => { const e = m.m.main, o = {peer:e.peer || "all employers", source:e.set, year:e.year}; for(const [k] of STATS) if(e[k] != null) o[k] = Math.round(e[k] * 100) / 100; o.unit = m.unit; return o; }),
      plans:Object.fromEntries(r.cells.map((x, i) => [`${B.cols[i].p.planName}${B.cols[i].proposed ? " (proposed)" : ""}`, x ? `${x.text}${x.verdict ? `: ${x.verdict.word}, ${x.verdict.where}` : ""}` : null]).filter(x => x[1]))})));
  }
  async function writeTakeaway(){
    const y = year(), c = client(), cov = COV[state.cov] && plansFor(y.id).some(p => covOf(p) === state.cov) ? state.cov : covOf(plansFor(y.id)[0]), B = build(y, c, cov, state.bmProposed !== false), sig = sigOf(B, cov), mine = takeaway = {sig, busy:true}; redraw();
    try{
      const sample = await window.claude?.use?.("sample"); if(!sample) throw new Error("Claude is not available in this view.");
      const r = await sample.json(`You are an employee benefits consultant. In 3 to 5 plain sentences, tell a client's HR director how their ${covLower(cov)} plans compare with the market, using only the facts below. Lead with the overall picture, then the one or two lines that matter most and why, then one thing worth discussing. Say what the market group is and what year the data is from. Don't recommend a carrier, don't invent numbers, and don't list every line. No headings, lists or bold.
Return only JSON: {"text":"the takeaway"}
${Rules.block("benchmark")}
Client: ${c.name}, plan year ${yearLabel(y)}.
FACTS:\n${JSON.stringify(facts(B)).slice(0, 40000)}`, {modelTier:"default", cache:false});
      mine.text = String((r && r.text) || "").trim(); if(!mine.text) throw new Error("Claude returned nothing. Try again.");
    }catch(e){ mine.error = errText(e, "The takeaway could not be written."); }
    mine.busy = false; if(takeaway === mine) redraw();
  }
  let delArmed = null;
  function click(act, t){
    if(!act.startsWith("bm-")) return false;
    const id = t.dataset.id; if(act !== "bm-del") delArmed = null;
    if(act === "bm-upload"){ work = {stage:"pick"}; redraw(); }
    else if(act === "bm-cancel"){ work = null; redraw(); }
    else if(act === "bm-save") saveSet();
    else if(act === "bm-drop"){ work.set.entries.splice(+id, 1); redraw(); }
    else if(act === "bm-prof"){ profileOpen = true; redraw("bmState"); }
    else if(act === "bm-prof-cancel"){ profileOpen = false; redraw(); }
    else if(act === "bm-take") writeTakeaway();
    else if(act === "bm-export") exportXlsx();
    else if(act === "bm-del"){
      const s = (data.market || []).find(m => m.id === id); if(!s) return true;
      if(delArmed !== id){ delArmed = id; t.textContent = s.scope === "client" ? "Remove it?" : "Remove for every client?"; return true; }
      delArmed = null;
      db.doc("market/" + id).delete().then(() => { data.market = data.market.filter(m => m.id !== id); redraw(); }, e => notice("The market data could not be removed. " + ((e && e.message) || ""), true));
    }
    return true;
  }
  document.addEventListener("submit", e => {
    if(e.target.id !== "bmProfForm") return; e.preventDefault();
    const n = $("bmEmp").value.replace(/[,\s]/g, ""); if(n && !(Number.isInteger(+n) && +n > 0)){ notice("Enter the number of employees as a whole number, such as 250."); return; }
    const prof = {}; if($("bmState").value) prof.state = $("bmState").value; if(n) prof.employees = +n; if($("bmInd").value) prof.industry = $("bmInd").value;
    saveProfile(state.clientId, prof).then(() => { profileOpen = false; notice(""); redraw(); }, err => notice("The client's details could not be saved. " + ((err && err.message) || ""), true));
  });
  document.addEventListener("input", e => {
    const t = e.target; if(!work || !work.set) return;
    if(t.dataset.bms && t.tagName === "INPUT") work.set[t.dataset.bms] = t.dataset.bms === "year" ? (finite(t.value) && t.value ? +t.value : null) : t.value;
    else if(t.dataset.bme !== undefined){ const v = t.value.replace(/[$,%\s]/g, ""), bad = v !== "" && !(finite(v) && +v >= 0); t.classList.toggle("bad", bad); if(!bad){ const en = work.set.entries[+t.dataset.bme]; if(v === "") delete en[t.dataset.k]; else en[t.dataset.k] = +v; } }
  });
  document.addEventListener("change", e => {
    const t = e.target;
    if(t.id === "bmFile"){ const f = t.files[0]; t.value = ""; handle(f); }
    else if(t.id === "bms-scope" && work && work.set){ work.set.scope = t.value; redraw(t.id); }
    else if(t.id === "bm-prop"){ state.bmProposed = t.checked; redraw(t.id); }
    else if(t.dataset.bm === "trend"){ const v = t.value.replace(/[%\s]/g, ""), n = v === "" ? 0 : +v; if(!isFinite(n) || n < 0 || n > 30){ t.classList.add("bad"); notice("Enter a yearly increase from 0 to 30 percent, such as 6."); return; } notice(""); saveYear({trend:n}); setTimeout(() => redraw(), 0); }
    else if(t.dataset.bm){ saveYear({[t.dataset.bm]:t.value}); redraw(t.id); }
  });
  for(const ev of ["dragover","dragleave","drop"]) document.addEventListener(ev, e => { const d = e.target.closest && e.target.closest("#bmDrop"); if(!d) return; e.preventDefault(); d.classList.toggle("over", ev === "dragover"); if(ev === "drop" && e.dataTransfer) handle(e.dataTransfer.files[0]); });

  async function exportXlsx(){
    const c = client(), y = year(); if(!window.XLSX){ notice("The spreadsheet writer did not load. Reload the page and try again.", true); return; }
    const wb = XLSX.utils.book_new();
    for(const cv of COVERAGES){
      if(!plansFor(y.id).some(p => covOf(p) === cv.id)) continue;
      const B = build(y, c, cv.id, state.bmProposed !== false); if(!B.groups.length) continue;
      const rows = [["Benefit","Market group","Source","Year","25th percentile","Median","75th percentile","Average", ...B.cols.flatMap(k => [`${k.p.planName || "Untitled plan"}${k.proposed ? " (proposed)" : ""}`, "Compared with market"])]];
      for(const g of B.groups){ rows.push([g.name]); for(const r of g.rows) r.markets.forEach((mk, mi) => { const e = mk.m.main, n = v => v == null ? null : Math.round(v * 100) / 100;
        rows.push([r.label + (r.markets.length > 1 ? ` (${mk.unit})` : ""), e.peer || "All employers", e.set, e.year, n(e.p25), n(e.p50), n(e.p75), n(e.mean), ...r.cells.flatMap(x => !x || (x.unit ? x.unit !== mk.unit : mi) ? [null, null] : [x.text, x.verdict ? `${x.verdict.word}, ${x.verdict.where}` : "Can't be compared as written"])]); }); }
      const ws = XLSX.utils.aoa_to_sheet(rows); ws["!cols"] = [{wch:30},{wch:26},{wch:40},{wch:7},{wch:14},{wch:12},{wch:14},{wch:12}, ...B.cols.flatMap(() => [{wch:22},{wch:34}])]; XLSX.utils.book_append_sheet(wb, ws, cv.name.slice(0, 31));
    }
    if(!wb.SheetNames.length){ notice("There is nothing to export until a plan has market data to compare with."); return; }
    try{ const d = await window.claude?.use?.("downloads"); if(!d) throw {message:"Exporting is not available in this view."};
      await d.save({filename:`${c ? c.name : "Client"} ${yearLabel(y)} benchmarking`.replace(/[^\w .-]+/g, " ").replace(/\s+/g, " ").trim() + ".xlsx", data:new Blob([XLSX.write(wb, {type:"array", bookType:"xlsx"})])});
    }catch(e){ if(!e || e.code !== "declined") notice("The export did not save. " + ((e && e.message) || ""), true); }
  }
  return {panel, click, saveProfile,
    guard:() => !work || state.section !== "benchmark" ? "" : work.stage === "working" ? "Claude is still organizing this market data. Click again to leave and cancel it." : work.stage === "review" ? "This market data isn't saved yet. Click again to leave and discard it, or save it first." : "",
    reset(){ work = null; profileOpen = false; delArmed = null; },
    summary(yid){ const y = data.years.find(x => x.id === yid), c = y && data.clients.find(x => x.id === y.clientId); if(!y || !c) return null; const covs = [...new Set(plansFor(yid).map(covOf))]; return {client_profile:profile(c), coverages:Object.fromEntries(covs.map(k => [k, facts(build(y, c, k, true)).map(r => ({line:`${r.group}: ${r.line}`, plans:r.plans, market:r.market.map(m => `${m.peer} ${m.year || ""}`.trim())}))]).filter(x => x[1].length))}; },
    _test:{parse, place, verdict, market, build, cleanSet, settings}};
})();
