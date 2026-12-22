"use strict";
/* Census tool.
   1. Files (Excel, CSV, PDF) are read into plain tables in the browser.
   2. Claude sees a sample and a column profile of each table (SSNs masked) and writes a cleaning plan as JSON.
      It may ask the analyst questions first.
   3. applyPlan() runs the plan over every row: maps columns, links dependents to employees, removes duplicates,
      and builds one member list. Subscribers are the employees in that list.
   SSNs are used only to match people while cleaning. They are never kept in the result.
   Shares the page's globals: state, data, loaded, db, go, notice, esc, uid, client, year, write, plural, errText. */
const Census = (() => {
  const LINES = [["medical","Medical"],["dental","Dental"],["vision","Vision"]];
  const TIERS = [["EE","Employee only"],["ES","Employee + spouse"],["EC","Employee + child(ren)"],["E1","Employee + 1"],["FAM","Family"]];
  const RELS = [["employee","Employee"],["spouse","Spouse"],["child","Child"],["other","Other"]];
  const LINE_IDS = LINES.map(l => l[0]), TIER_IDS = TIERS.map(t => t[0]), REL_IDS = RELS.map(r => r[0]);
  const lineName = id => (LINES.find(l => l[0] === id) || [0, id])[1];
  const tierName = id => (TIERS.find(t => t[0] === id) || [0, id || "Tier not given"])[1];
  const PAGE = 50, MAX_ROWS = 60000, MAX_COLS = 60, MAX_TABLES = 10, MAX_ROUNDS = 2;
  const NO_PLAN = "Plan not named";

  let cx = null;          // the census on screen: upload in progress, or a cleaned result under review
  let confirmId = null;   // saved census waiting for a second click to remove

  /* ---------- small helpers ---------- */
  const norm = s => String(s ?? "").replace(/\s+/g, " ").trim();
  const lc = s => norm(s).toLowerCase();
  const digits = s => String(s ?? "").replace(/\D/g, "");
  // An SSN can be written with dashes, spaces or dots, or as nine digits in a row, and can sit inside other text.
  const SSN_PARTS = /(?<!\d)\d{3}[-\s.\u2010-\u2015]\d{2}[-\s.\u2010-\u2015]\d{4}(?!\d)/g, SSN_ANY = new RegExp(SSN_PARTS.source + "|(?<!\\d)\\d{9}(?!\\d)", "g");
  const mask = s => String(s ?? "").replace(SSN_ANY, "<ssn>"), isSsn = s => mask(norm(s)) === "<ssn>";
  const SSN_HEAD = /\bssn\b|\bss\s?(#|no\b|num)|soc(ial|\.)?\s*sec/i;
  const pad2 = n => String(n).padStart(2, "0");
  function iso(y, m, d){ return y > 1900 && y < 2101 && m >= 1 && m <= 12 && d >= 1 && d <= 31 ? y + "-" + pad2(m) + "-" + pad2(d) : ""; }
  function serialDate(n){ const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(n) * 86400000); return iso(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()); }
  function parseDate(v){
    v = norm(v); if(!v) return "";
    let m;
    if((m = v.match(/^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})/))) return iso(+m[1], +m[2], +m[3]);
    if((m = v.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4}|\d{2})(?!\d)/))){
      let y = +m[3], a = +m[1], b = +m[2];
      if(m[3].length === 2) y += y > new Date().getFullYear() % 100 ? 1900 : 2000;
      if(a > 12 && b <= 12) [a, b] = [b, a];          // day first
      return iso(y, a, b);
    }
    if(/^\d{8}$/.test(v)){ const y = +v.slice(0, 4); return y > 1900 && y < 2101 ? iso(y, +v.slice(4, 6), +v.slice(6, 8)) : iso(+v.slice(4, 8), +v.slice(0, 2), +v.slice(2, 4)); }
    if(/^\d{4,5}(\.\d+)?$/.test(v) && +v > 3000 && +v < 80000) return serialDate(+v);   // Excel serial number
    const t = Date.parse(v);
    if(!isNaN(t)){ const d = new Date(t); return iso(d.getFullYear(), d.getMonth() + 1, d.getDate()); }
    return "";
  }
  function titleCase(s){
    s = norm(s); if(!s) return "";
    return s === s.toUpperCase() || s === s.toLowerCase() ? s.toLowerCase().replace(/(^|[\s'-])([a-z])/g, (m, a, b) => a + b.toUpperCase()) : s;
  }
  function splitName(full, order){
    full = norm(full); if(!full) return ["", ""];
    if(full.includes(",")){ const i = full.indexOf(","); return [norm(full.slice(i + 1)), norm(full.slice(0, i))]; }
    const p = full.split(" "); if(p.length === 1) return [p[0], ""];
    return order === "last_first" ? [p.slice(1).join(" "), p[0]] : [p.slice(0, -1).join(" "), p[p.length - 1]];
  }
  function parseGender(v){ const s = lc(v); return /^(m|male|man|boy)$/.test(s) ? "M" : /^(f|female|woman|girl)$/.test(s) ? "F" : ""; }
  function parseZip(v){ const d = digits(String(v).split("-")[0]); return !d ? "" : d.length < 5 ? d.padStart(5, "0") : d.slice(0, 5); }
  const lowerKeys = o => { const out = {}; if(o && typeof o === "object") for(const k in o) out[lc(k)] = o[k]; return out; };
  const bump = (map, k) => map.set(k, (map.get(k) || 0) + 1);
  const age = dob => { if(!dob) return ""; const b = new Date(dob + "T00:00:00"), n = new Date(); let a = n.getFullYear() - b.getFullYear(); if(n.getMonth() < b.getMonth() || (n.getMonth() === b.getMonth() && n.getDate() < b.getDate())) a--; return a >= 0 && a < 130 ? a : ""; };

  /* ---------- reading files into tables ---------- */
  function tidy(rows){
    const out = [];
    for(const r of rows){
      const row = r.slice(0, MAX_COLS).map(c => norm(c));
      while(row.length && !row[row.length - 1]) row.pop();
      if(row.length) out.push(row);
      if(out.length >= MAX_ROWS) break;
    }
    return out;
  }
  function sheetRows(ws){
    if(!ws || !ws["!ref"]) return [];
    const range = XLSX.utils.decode_range(ws["!ref"]), rows = [];
    for(let r = range.s.r; r <= range.e.r && rows.length < MAX_ROWS + 500; r++){
      const row = [];
      for(let c = range.s.c; c <= Math.min(range.e.c, range.s.c + MAX_COLS - 1); c++){
        const cell = ws[XLSX.utils.encode_cell({r, c})];
        if(!cell || cell.v == null){ row.push(""); continue; }
        // Real date cells become ISO dates, so two-digit display formats can't lose the century.
        if(cell.t === "n" && cell.z && XLSX.SSF.is_date(cell.z) && cell.v > 3000) row.push(serialDate(cell.v));
        else if(cell.t === "d" && cell.v instanceof Date) row.push(iso(cell.v.getFullYear(), cell.v.getMonth() + 1, cell.v.getDate()));
        else row.push(cell.w != null ? String(cell.w) : String(cell.v));
      }
      rows.push(row);
    }
    return rows;
  }
  async function pdfRows(file, note){
    if(!window.pdfjsLib) throw new Error("The PDF reader did not load. Reload the page and try again.");
    const pdf = await pdfjsLib.getDocument({data:await file.arrayBuffer(), isEvalSupported:false}).promise;
    const n = Math.min(pdf.numPages, 80), lines = [];
    let chars = 0;
    for(let p = 1; p <= n; p++){
      note("Reading " + file.name + ", page " + p + " of " + n);
      const tc = await (await pdf.getPage(p)).getTextContent();
      const items = tc.items.filter(i => i.str && i.str.trim()).map(i => ({x:i.transform[4], y:i.transform[5], w:i.width, s:i.str}));
      items.sort((a, b) => b.y - a.y || a.x - b.x);
      let cur = null; const pageLines = [];
      for(const it of items){ if(!cur || Math.abs(cur.y - it.y) > 3){ cur = {y:it.y, items:[]}; pageLines.push(cur); } cur.items.push(it); chars += it.s.length; }
      for(const l of pageLines){
        l.items.sort((a, b) => a.x - b.x);
        const cells = []; let c = null;
        for(const it of l.items){
          if(c && it.x - c.end <= 7){ c.s += (it.x - c.end > 1.5 ? " " : "") + it.s; c.end = it.x + it.w; }
          else { c = {x:it.x, end:it.x + it.w, s:it.s}; cells.push(c); }
        }
        lines.push(cells);
      }
    }
    if(chars < 200) throw new Error(file.name + " looks scanned (it has no readable text). Use a text-based PDF, or the Excel or CSV version of the census.");
    // Columns: cluster the left edges of cells on table-like lines, then drop each cell into the nearest column.
    const xs = lines.filter(l => l.length >= 4).flatMap(l => l.map(c => c.x)).sort((a, b) => a - b);
    const cols = [];
    for(const x of xs){ const k = cols[cols.length - 1]; if(k && x - k.max <= 10){ k.sum += x; k.n++; k.max = x; } else cols.push({sum:x, n:1, max:x}); }
    const centers = cols.filter(k => k.n >= 2).map(k => k.sum / k.n);
    if(!centers.length) return lines.map(l => l.map(c => c.s));
    return lines.map(l => {
      const row = Array(centers.length).fill("");
      for(const c of l){
        let bi = 0, bd = Infinity;
        centers.forEach((x, i) => { const d = Math.abs(x - c.x); if(d < bd){ bd = d; bi = i; } });
        row[bi] = row[bi] ? row[bi] + " " + c.s : c.s;
      }
      return row;
    });
  }
  async function readFile(file, note){
    const name = file.name, ext = (name.match(/\.([a-z0-9]+)$/i) || [0, ""])[1].toLowerCase();
    if(ext === "pdf") return [{name, rows:tidy(await pdfRows(file, note)), pdf:true}];
    if(!window.XLSX) throw new Error("The spreadsheet reader did not load. Reload the page and try again.");
    note("Reading " + name);
    let wb;
    if(["csv", "tsv", "txt"].includes(ext)) wb = XLSX.read(await file.text(), {type:"string", raw:true});   // raw keeps leading zeros
    else if(["xlsx", "xls", "xlsm", "xlsb", "ods"].includes(ext)) wb = XLSX.read(await file.arrayBuffer(), {type:"array", cellNF:true});
    else throw new Error(name + " is not a file type this tool reads. Use Excel, CSV or PDF.");
    const out = [];
    for(const sn of wb.SheetNames){
      const rows = tidy(sheetRows(wb.Sheets[sn]));
      if(rows.length) out.push({name:wb.SheetNames.length > 1 ? name + " › " + sn : name, rows});
    }
    return out;
  }

  /* ---------- what Claude sees ---------- */
  const short = (v, n) => { v = mask(v); return v.length > n ? v.slice(0, n) + "…" : v; };
  // Columns that hold SSNs, by heading or by content. Their numbers are masked whatever their shape: Excel drops leading zeros, and some files hold only the last four digits.
  function ssnCols(rows, width){
    const out = new Set();
    for(let c = 0; c < width; c++){ const v = rows.map(r => norm(r[c])).filter(Boolean); if(v.slice(0, 18).some(x => SSN_HEAD.test(x.replace(/_/g, " "))) || (v.length && v.filter(isSsn).length / v.length > .3)) out.add(c); }
    return out;
  }
  function describe(t, i){
    const n = t.rows.length, width = Math.min(MAX_COLS, t.rows.reduce((w, r) => Math.max(w, r.length), 0)), hide = ssnCols(t.rows, width);
    const rows = t.rows.map(r => r.map((v, c) => hide.has(c) && digits(v).length >= 4 ? "<ssn>" : mask(v)));   // nothing below sees the original values
    const pick = new Set();
    for(let r = 0; r < Math.min(n, 18); r++) pick.add(r);
    for(let r = Math.floor(n / 2); r < Math.min(n, Math.floor(n / 2) + 4); r++) pick.add(r);
    for(let r = Math.max(0, n - 4); r < n; r++) pick.add(r);
    let s = `TABLE ${i}: ${JSON.stringify(t.name)}, ${n} rows, ${width} columns${t.pdf ? " (text pulled from a PDF; columns may be imperfect)" : ""}\nSample rows:\n`;
    let prev = -1;
    for(const r of [...pick].sort((a, b) => a - b)){
      if(r !== prev + 1) s += "...\n";
      s += `r${r}: ` + Array.from({length:width}, (_, c) => short(rows[r][c] || "", 28)).join(" | ") + "\n";
      prev = r;
    }
    s += "Column profile:\n";
    for(let c = 0; c < width; c++){
      const counts = new Map(); let filled = 0;
      for(const r of rows){ const v = r[c]; if(v){ filled++; bump(counts, mask(v)); } }
      if(!filled){ s += `c${c}: empty\n`; continue; }
      const top = [...counts.entries()].sort((a, b) => b[1] - a[1]);
      s += `c${c}: ${filled} filled, ${counts.size} distinct` + (counts.size <= 30
        ? ": " + top.map(([v, k]) => JSON.stringify(short(v, 40)) + " ×" + k).join(", ")
        : ", e.g. " + top.slice(0, 5).map(([v]) => JSON.stringify(short(v, 28))).join(", ")) + "\n";
    }
    return s;
  }
  function prompt(tables, qa, extra, final){
    return `You are preparing an employee benefits census for cleaning. A benefits analyst uploaded one or more files (spreadsheet tabs, CSVs, or text pulled from PDFs). They are often messy: title rows above the header, totals and footers, one row per employee or one row per member, dependents in extra columns on the employee's row, one row per coverage line, the same people repeated across tabs, medical, dental and vision in separate tabs.

You do NOT clean the rows yourself. You write a cleaning plan as JSON. A program applies your plan to every row, links dependents to their employee, merges duplicate people (within and across tables), and builds a member-level census (one row per covered person) and a subscriber-level census (one row per employee). The plan must be exact. Columns are 0-based indexes shown as c0, c1, ... Rows are 0-based indexes shown as r0, r1, ...

For each table you get its name and size, sample rows from the top, middle and end, and a profile of every column (how many cells are filled, how many distinct values, and the most common values with counts). Values that look like SSNs are masked as <ssn>; treat such a column as an SSN column.

Return only JSON in this shape:
{
  "summary": "two or three plain sentences for the analyst: what the files contain and how you will clean them",
  "tables": [{
    "table": 0,
    "use": true,
    "reason": "why it is used or skipped, one short sentence",
    "headerRow": 0,
    "firstDataRow": 1,
    "layout": "one_row_per_member",
    "cols": {"employeeId": null, "subscriberSsn": null, "memberSsn": null, "firstName": null, "lastName": null, "fullName": null, "dob": null, "gender": null, "relationship": null, "zip": null, "state": null},
    "nameOrder": "first_last",
    "relationshipMap": {},
    "allEmployees": false,
    "link": "employeeId",
    "lineCol": null,
    "lineMap": {},
    "fixedLine": null,
    "coverages": [{"line": "medical", "planCol": null, "tierCol": null, "fixedPlan": null}],
    "tierMap": {},
    "waived": [],
    "dependents": [],
    "skipIf": []
  }],
  "questions": [{"id": "q1", "question": "", "options": ["", ""]}],
  "notes": ["anything the analyst should double-check, one short sentence each"]
}

Field by field:
- "use": false for tabs that are not census data (instructions, pivot summaries, rate sheets, empty tabs). Include an entry for every table.
- "headerRow": the row holding column names, or -1 if there is none. "firstDataRow": the first row holding a person.
- "layout": "one_row_per_member" when employees and dependents each have their own rows. "one_row_per_subscriber" when each row is an employee (dependents absent, or held in extra columns on the same row).
- "cols": the column index for each field, or null. "employeeId" is an employee number that employees and their dependents share. "subscriberSsn" is the employee's SSN (on dependent rows it points at their employee). "memberSsn" is the SSN of the person on that row. If a file has one SSN column and every row is an employee, use "memberSsn". Use "fullName" only when first and last name share one column, and set "nameOrder" to "last_first" or "first_last" for names written without a comma.
- "relationshipMap": every distinct value of the relationship column mapped to "employee", "spouse" (also domestic partner), "child" or "other". Include "" if blank cells mean something. Set "allEmployees": true when there is no relationship column and every row is an employee.
- "link": how a dependent row finds its employee: "employeeId" (shared employee number), "subscriberSsn" (shared SSN column), or "rowOrder" (dependents sit directly under their employee's row).
- Coverage, wide form: one "coverages" entry per coverage line that has its own columns, with "line" set to "medical", "dental" or "vision", "planCol" the plan-name column and "tierCol" the coverage-tier column (either may be null). Use "fixedPlan" for a plan name that applies to the whole table and has no column.
- Coverage, long form (each row is one person in ONE coverage line): set "lineCol" to the column naming the coverage type, map every distinct value in "lineMap" to "medical", "dental", "vision" or "skip" (life, disability, FSA and anything else), and give one "coverages" entry with "line": null.
- "fixedLine": when a whole table is one coverage line (a tab named Dental), set it and give one "coverages" entry with "line": null.
- "tierMap": every distinct value of every tier column mapped to "EE" (employee only), "ES" (employee + spouse), "EC" (employee + child or children), "E1" (employee + one dependent, used by 3-tier plans), "FAM" (family) or "WAIVED".
- "waived": plan or tier cell values that mean the person declined or has no coverage in that line, e.g. "Waived", "Declined", "None", "N/A".
- "dependents": only for "one_row_per_subscriber" tables that hold dependents in extra columns. One entry per dependent slot: {"firstName": null, "lastName": null, "fullName": null, "dob": null, "gender": null, "relationship": null, "fixedRelationship": null}. Use "fixedRelationship" ("spouse" or "child") when the slot's header says what it is.
- "skipIf": rows to drop by exact cell value, e.g. [{"col": 9, "values": ["Terminated", "COBRA termed"]}]. Repeated header rows, blank rows, and rows with no name and no ID (totals, footers) are dropped automatically; do not list them.

Rules:
- Keys in every map are matched against the whole cell, ignoring case. Map every distinct value the column profile shows for relationship, tier and coverage-type columns, or those rows lose that information.
- If no tier column exists, leave "tierCol" null. The program then works out each employee's tier from the dependents listed under them.
- Never invent a column. Use null when the data is not there.
- Only medical, dental and vision are in scope.

Questions: ask only when a wrong guess would change the cleaned census (for example, whether terminated or COBRA rows count, which of two ID columns ties families together, or what an unexplained code means). At most 4 questions, each with 2 to 4 short options. Even when you ask, return your best-guess plan. Return an empty list when nothing is unclear.${typeof Rules !== "undefined" ? Rules.block("census") : ""}${qa.length ? `

The analyst answered your earlier questions. Apply the answers and do not ask them again:
${qa.map(x => "Q: " + x.q + "\nA: " + x.a).join("\n")}` : ""}${extra ? `

The analyst reviewed an earlier result and asked for this change. Follow it:
${extra}` : ""}${final ? `

This is the final pass: return "questions": [] and put anything still uncertain in "notes".` : ""}

${tables.map(describe).join("\n")}`;
  }

  /* ---------- checking the plan ---------- */
  function cleanPlan(raw, tables){
    raw = raw && typeof raw === "object" ? raw : {};
    const col = v => Number.isInteger(v) && v >= 0 && v < MAX_COLS ? v : null;
    const str = (v, n) => typeof v === "string" ? v.slice(0, n || 300) : "";
    const pick = (v, list) => list.includes(v) ? v : null;
    const map = (o, list) => { const out = {}; if(o && typeof o === "object") for(const k of Object.keys(o).slice(0, 200)) if(list.includes(o[k])) out[lc(k)] = o[k]; return out; };
    const plan = {summary:str(raw.summary, 800), notes:(Array.isArray(raw.notes) ? raw.notes : []).slice(0, 12).map(n => str(n)).filter(Boolean), tables:[], questions:[]};
    for(const t of Array.isArray(raw.tables) ? raw.tables.slice(0, MAX_TABLES) : []){
      if(!t || !tables[t.table]) continue;
      const c = t.cols && typeof t.cols === "object" ? t.cols : {};
      const tp = {table:t.table, use:!!t.use, reason:str(t.reason),
        headerRow:Number.isInteger(t.headerRow) ? t.headerRow : -1,
        firstDataRow:Number.isInteger(t.firstDataRow) && t.firstDataRow >= 0 ? t.firstDataRow : 0,
        layout:t.layout === "one_row_per_subscriber" ? "one_row_per_subscriber" : "one_row_per_member",
        cols:{}, nameOrder:t.nameOrder === "last_first" ? "last_first" : "first_last",
        relationshipMap:map(t.relationshipMap, REL_IDS), allEmployees:!!t.allEmployees,
        link:pick(t.link, ["employeeId", "subscriberSsn", "rowOrder"]) || "rowOrder",
        lineCol:col(t.lineCol), lineMap:map(t.lineMap, [...LINE_IDS, "skip"]), fixedLine:pick(t.fixedLine, LINE_IDS),
        tierMap:map(t.tierMap, [...TIER_IDS, "WAIVED"]),
        waived:(Array.isArray(t.waived) ? t.waived : []).slice(0, 40).map(lc).filter(Boolean),
        coverages:[], dependents:[], skipIf:[]};
      for(const k of ["employeeId", "subscriberSsn", "memberSsn", "firstName", "lastName", "fullName", "dob", "gender", "relationship", "zip", "state"]) tp.cols[k] = col(c[k]);
      for(const cv of Array.isArray(t.coverages) ? t.coverages.slice(0, 12) : []) if(cv && typeof cv === "object")
        tp.coverages.push({line:pick(cv.line, LINE_IDS), planCol:col(cv.planCol), tierCol:col(cv.tierCol), fixedPlan:str(cv.fixedPlan, 120)});
      for(const d of Array.isArray(t.dependents) ? t.dependents.slice(0, 20) : []) if(d && typeof d === "object")
        tp.dependents.push({firstName:col(d.firstName), lastName:col(d.lastName), fullName:col(d.fullName), dob:col(d.dob), gender:col(d.gender), relationship:col(d.relationship), fixedRelationship:pick(d.fixedRelationship, REL_IDS)});
      for(const s of Array.isArray(t.skipIf) ? t.skipIf.slice(0, 20) : []) if(s && col(s.col) != null && Array.isArray(s.values))
        tp.skipIf.push({col:s.col, values:s.values.slice(0, 60).map(lc)});
      plan.tables.push(tp);
    }
    for(const q of Array.isArray(raw.questions) ? raw.questions.slice(0, 4) : []){
      if(!q || !str(q.question)) continue;
      plan.questions.push({id:"q" + plan.questions.length, question:str(q.question, 400), options:(Array.isArray(q.options) ? q.options : []).slice(0, 4).map(o => str(o, 160)).filter(Boolean)});
    }
    return plan;
  }

  /* ---------- applying the plan to every row ---------- */
  function applyPlan(tables, plan){
    const fams = new Map(), alias = new Map();
    const stats = {rows:0, skipped:0, dupes:0, combined:0, orphans:0, noSubscriber:0, derivedTiers:0};
    const unmapped = {relationship:new Map(), tier:new Map(), "coverage type":new Map()};
    const resolve = k => alias.get(k) || k;

    for(const tp of plan.tables){
      if(!tp.use) continue;
      const t = tables[tp.table], c = tp.cols;
      const hdr = tp.headerRow >= 0 && t.rows[tp.headerRow] ? t.rows[tp.headerRow].map(lc).join("|") : null;
      const get = (row, i) => i == null ? "" : norm(row[i]);
      const waived = new Set(tp.waived);
      let cur = null;
      for(let r = tp.firstDataRow; r < t.rows.length; r++){
        const row = t.rows[r];
        stats.rows++;
        if(hdr && row.map(lc).join("|") === hdr){ stats.skipped++; continue; }
        if(tp.skipIf.some(s => s.values.includes(lc(row[s.col])))){ stats.skipped++; continue; }
        let first = get(row, c.firstName), last = get(row, c.lastName);
        if(c.fullName != null && !first && !last) [first, last] = splitName(get(row, c.fullName), tp.nameOrder);
        const empId = get(row, c.employeeId), subSsn = digits(get(row, c.subscriberSsn)), memSsn = digits(get(row, c.memberSsn));
        const dob = parseDate(get(row, c.dob));
        if(!first && !last && !subSsn && !memSsn && !dob){ stats.skipped++; continue; }   // totals and footers: no name, SSN or birth date

        let rel = "employee";
        if(tp.layout === "one_row_per_member" && !tp.allEmployees && c.relationship != null){
          const rv = lc(get(row, c.relationship));
          rel = tp.relationshipMap[rv];
          if(!rel){ rel = rv ? "other" : "employee"; if(rv) bump(unmapped.relationship, get(row, c.relationship)); }
        }

        // Which family does this row belong to?
        const nameKey = "N:" + lc(first) + "|" + lc(last) + "|" + dob;
        const idKey = empId ? "E:" + lc(empId) : subSsn ? "S:" + subSsn : null;
        let fk;
        if(tp.layout === "one_row_per_subscriber") fk = idKey || (memSsn ? "S:" + memSsn : nameKey);
        else if(idKey && tp.link !== "rowOrder") fk = idKey;
        else if(rel === "employee") fk = idKey || (memSsn ? "S:" + memSsn : nameKey);
        else { if(!cur){ stats.orphans++; cur = "O:" + tp.table + ":" + r; } fk = cur; }
        fk = resolve(fk);
        if(rel === "employee"){
          // Remember other ways to find this employee, so tabs keyed differently still merge.
          for(const k of [empId && "E:" + lc(empId), subSsn && "S:" + subSsn, memSsn && "S:" + memSsn, nameKey]) if(k && k !== fk && !fams.has(k) && !alias.has(k)) alias.set(k, fk);
        }
        cur = fk;

        const covs = {};
        for(const cs of tp.coverages){
          let line = cs.line;
          if(!line){
            if(tp.lineCol != null){ const lv = get(row, tp.lineCol); line = tp.lineMap[lc(lv)]; if(!line){ if(lv) bump(unmapped["coverage type"], lv); continue; } }
            else line = tp.fixedLine;
          }
          if(!line || line === "skip") continue;
          const pv = cs.fixedPlan || get(row, cs.planCol), tv = get(row, cs.tierCol);
          if(!pv && !tv && (cs.planCol != null || cs.tierCol != null)) continue;      // blank cells: not in this line
          let w = waived.has(lc(pv)) || waived.has(lc(tv)), tier = null;
          if(tv && !w){ tier = tp.tierMap[lc(tv)] || null; if(tier === "WAIVED"){ w = true; tier = null; } else if(!tier) bump(unmapped.tier, tv); }
          covs[line] = w ? {w:1} : {plan:waived.has(lc(pv)) ? "" : pv, tier};
        }

        let fam = fams.get(fk);
        if(!fam){ fam = {order:fams.size, members:new Map()}; fams.set(fk, fam); }
        const mk = rel === "employee" ? "EE" : memSsn ? "S:" + memSsn : "P:" + lc(first).split(" ")[0] + "|" + (dob || lc(last));
        const rec = {rel, first:titleCase(first), last:titleCase(last), dob, gender:parseGender(get(row, c.gender)), zip:parseZip(get(row, c.zip)),
          state:get(row, c.state).length <= 2 ? get(row, c.state).toUpperCase() : get(row, c.state), empId:rel === "employee" ? empId : "", cov:covs};
        const ex = fam.members.get(mk);
        if(!ex) fam.members.set(mk, rec);
        else {
          let added = false;
          for(const k of ["first", "last", "dob", "gender", "zip", "state", "empId"]) if(!ex[k] && rec[k]){ ex[k] = rec[k]; added = true; }
          for(const line in covs){
            const a = ex.cov[line], b = covs[line];
            if(!a || (a.w && !b.w)){ ex.cov[line] = b; added = true; }
            else if(!a.w && !b.w){ if(!a.plan && b.plan){ a.plan = b.plan; added = true; } if(!a.tier && b.tier){ a.tier = b.tier; added = true; } }
          }
          if(added) stats.combined++; else stats.dupes++;
        }

        for(const g of tp.dependents){
          let df = get(row, g.firstName), dl = get(row, g.lastName);
          if(g.fullName != null && !df && !dl) [df, dl] = splitName(get(row, g.fullName), tp.nameOrder);
          if(!df && !dl) continue;
          const ddob = parseDate(get(row, g.dob)), rv = get(row, g.relationship);
          let drel = g.fixedRelationship || tp.relationshipMap[lc(rv)];
          if(!drel){ drel = "other"; if(rv) bump(unmapped.relationship, rv); }
          if(drel === "employee") continue;
          const dk = "P:" + lc(df).split(" ")[0] + "|" + (ddob || lc(dl));
          if(fam.members.has(dk)) stats.dupes++;
          else fam.members.set(dk, {rel:drel, first:titleCase(df), last:titleCase(dl || last), dob:ddob, gender:parseGender(get(row, g.gender)), zip:"", state:"", empId:"", cov:{}});
        }
      }
    }

    // Build the member list. Tiers come from the file when given, otherwise from who is listed under the employee.
    const all = [...fams.values()].sort((a, b) => a.order - b.order);
    const lines = LINE_IDS.filter(l => all.some(f => [...f.members.values()].some(m => m.cov[l])));
    // depHas[line]: dependents carry their own entry for that line. depAny: the files track dependents' coverage at all,
    // so a dependent with no entry for a line is not covered by it.
    const depHas = {};
    for(const l of lines) depHas[l] = all.some(f => [...f.members.values()].some(m => m.rel !== "employee" && m.cov[l]));
    const depAny = lines.some(l => depHas[l]);
    const relRank = {employee:0, spouse:1, child:2, other:3}, members = [];
    let n = 0;
    for(const fam of all){
      const list = [...fam.members.values()].sort((a, b) => relRank[a.rel] - relRank[b.rel] || (a.dob || "9").localeCompare(b.dob || "9"));
      const ee = list.find(m => m.rel === "employee"), id = "F" + String(++n).padStart(4, "0");
      if(!ee) stats.noSubscriber++;
      else for(const l of lines){
        const ec = ee.cov[l]; if(!ec || ec.w) continue;
        if(!ec.tier){
          const deps = list.filter(m => m !== ee && (depAny ? m.cov[l] && !m.cov[l].w : true));
          const sp = deps.some(m => m.rel === "spouse"), kids = deps.some(m => m.rel !== "spouse");
          ec.tier = sp && kids ? "FAM" : sp ? "ES" : kids ? "EC" : "EE"; stats.derivedTiers++;
        }
        for(const d of list) if(d !== ee){
          if(d.cov[l]){ if(!d.cov[l].w && !d.cov[l].plan) d.cov[l].plan = ec.plan; }
          else if(!depHas[l] && (ec.tier === "FAM" || ec.tier === "E1" || (ec.tier === "ES" && d.rel === "spouse") || (ec.tier === "EC" && d.rel !== "spouse"))) d.cov[l] = {plan:ec.plan};
        }
      }
      for(const m of list){
        for(const l in m.cov) if(m.rel !== "employee") delete m.cov[l].tier;
        members.push(Object.assign({fam:id}, m));
      }
    }
    // An "employee ID" column that is really SSNs is dropped, like every other SSN.
    const notes = [], ssnIds = members.filter(m => mask(m.empId) !== m.empId), text = v => v ? v.replace(SSN_PARTS, "<ssn>") : v;
    if(ssnIds.length){ ssnIds.forEach(m => m.empId = ""); notes.push(`${plural(ssnIds.length, "employee ID")} looked like ${ssnIds.length === 1 ? "an SSN" : "SSNs"}, so ${ssnIds.length === 1 ? "it was" : "they were"} used for matching and then dropped.`); }
    for(const m of members){ for(const f of ["first", "last", "state"]) m[f] = text(m[f]); for(const l in m.cov) if(m.cov[l].plan) m.cov[l].plan = text(m.cov[l].plan); }
    for(const kind in unmapped) for(const [v, k] of [...unmapped[kind].entries()].sort((a, b) => b[1] - a[1]).slice(0, 6))
      notes.push(`${plural(k, "row")} had the ${kind} value "${mask(v).slice(0, 40)}", which was not recognised${kind === "relationship" ? " and was set to Other" : kind === "tier" ? "; the tier was worked out from listed dependents instead" : " and was left out"}.`);
    if(stats.noSubscriber) notes.push(`${plural(stats.noSubscriber, "family")} had dependents but no employee row. Their members are kept, but they have no subscriber.`.replace("familys", "families"));
    if(stats.orphans) notes.push(`${plural(stats.orphans, "dependent row")} appeared before any employee row and could not be linked to an employee.`);
    if(stats.derivedTiers) notes.push(`${plural(stats.derivedTiers, "coverage tier")} had no tier in the file and ${stats.derivedTiers === 1 ? "was" : "were"} worked out from the dependents listed under the employee.`);
    return {members, lines, stats, notes};
  }

  /* ---------- counts ---------- */
  function countAll(res){
    const out = {};
    for(const l of res.lines){
      const plans = new Map(); let off = 0;
      for(const m of res.members) if(m.rel === "employee"){
        const c = m.cov[l];
        if(!c || c.w){ off++; continue; }
        const p = c.plan || NO_PLAN, t = c.tier || "?";
        if(!plans.has(p)) plans.set(p, {});
        plans.get(p)[t] = (plans.get(p)[t] || 0) + 1;
      }
      out[l] = {plans:[...plans.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([name, tiers]) => ({name, tiers})), notEnrolled:off};
    }
    return out;
  }
  const subscribers = res => res.members.filter(m => m.rel === "employee");
  const tiersUsed = c => [...TIER_IDS, "?"].filter(t => c.plans.some(p => p.tiers[t]));
  const sum = o => Object.values(o).reduce((a, b) => a + b, 0);

  /* ---------- upload, questions, cleaning ---------- */
  function startUpload(){
    cx = {stage:"files", files:[], tables:[], qa:[], round:0, status:"", error:""};
    go({view:"census-upload", section:"census", draft:null});
  }
  async function addFiles(list){
    if(!cx || cx.stage !== "files") return;
    cx.error = "";
    for(const f of list){
      if(cx.files.some(x => x.name === f.name && x.size === f.size)) continue;
      try{
        const tables = await readFile(f, s => { cx.status = s; drawUpload(); });
        if(!tables.length) throw new Error(f.name + " has no rows to read.");
        cx.files.push({name:f.name, size:f.size, tables});
      }catch(e){ cx.error = (e && e.message) || "That file could not be read."; }
    }
    cx.status = "";
    cx.tables = cx.files.flatMap(f => f.tables);
    drawUpload();
  }
  async function analyse(extra){
    if(!cx || !cx.tables.length) return;
    const from = cx.stage;
    cx.stage = "working"; cx.error = ""; cx.status = "Claude is reading the structure of " + plural(Math.min(cx.tables.length, MAX_TABLES), "table") + "…";
    if(state.view === "census-upload") drawUpload(); else drawFix();
    try{
      const sample = await window.claude?.use?.("sample");
      if(!sample) throw new Error("Claude is not available in this view. Open the page signed in to claude.ai.");
      const tables = cx.tables.slice(0, MAX_TABLES);
      const final = cx.round >= MAX_ROUNDS || !!extra;
      const raw = await sample.json(mask(prompt(tables, cx.qa, extra || cx.extra || "", final)), {modelTier:"complex"});
      cx.round++;
      if(extra) cx.extra = extra;
      const plan = cleanPlan(raw, tables);
      if(!plan.tables.some(t => t.use)) throw new Error("Claude did not find census data in " + (cx.files.length === 1 ? "this file" : "these files") + ". " + (plan.summary || ""));
      cx.plan = plan;
      if(plan.questions.length && !final){ cx.stage = "questions"; cx.answers = {}; cx.status = ""; go({view:"census-upload"}); return; }
      cx.status = "Cleaning " + plural(tables.reduce((a, t) => a + t.rows.length, 0), "row") + "…"; if(state.view === "census-upload") drawUpload();
      await new Promise(r => setTimeout(r, 30));
      const res = applyPlan(tables, plan);
      if(!res.members.length) throw new Error("The cleaning plan matched no people. Try again, or tell Claude what the columns mean.");
      res.summary = plan.summary;
      res.notes = [...plan.notes, ...res.notes];
      if(cx.tables.length > MAX_TABLES) res.notes.push("Only the first " + MAX_TABLES + " tabs or files were read.");
      res.sourceFiles = cx.files.map(f => f.name);
      cx.result = res; cx.stage = "review"; cx.status = ""; cx.dirty = true;
      cx.name = cx.name || cx.files[0].name.replace(/\.[a-z0-9]+$/i, "");
      cx.tab = "counts"; cx.page = 0; cx.search = "";
      go({view:"census-review"});
    }catch(e){
      cx.error = errText(e, "The census could not be cleaned. Try again.");
      cx.stage = from === "review" ? "review" : cx.plan && cx.plan.questions.length && from === "questions" ? "questions" : "files"; cx.status = "";
      if(state.view === "census-upload") drawUpload(); else drawFix();
    }
  }
  function submitAnswers(){
    const qs = cx.plan.questions, missing = qs.filter(q => !norm(cx.answers[q.id]));
    if(missing.length){ cx.error = "Answer " + (missing.length === 1 ? "the remaining question" : "all " + qs.length + " questions") + ", or choose Skip questions."; drawUpload(); return; }
    for(const q of qs) cx.qa.push({q:q.question, a:norm(cx.answers[q.id])});
    analyse();
  }

  /* ---------- views ---------- */
  function viewUpload(){
    const c = client(), y = year();
    app.innerHTML = `<div class="head"><div><h1>Upload a census</h1><p>Add the census for ${esc(c ? c.name : "")} ${esc(y ? yearLabel(y) : "")}, in whatever shape it arrived. Claude works out the structure, removes duplicates, and builds a member-level and a subscriber-level census. SSNs are used only to match people and are not saved.</p></div></div><div id="cxUp"></div>`;
    drawUpload();
  }
  function drawUpload(){
    const el = $("cxUp"); if(!el || !cx) return;
    let h = "";
    if(cx.stage === "questions"){
      h += `<div class="cx-card"><h2>Claude has ${plural(cx.plan.questions.length, "question")}</h2>${cx.plan.summary ? `<p class="cx-sum">${esc(cx.plan.summary)}</p>` : ""}</div>` +
        cx.plan.questions.map((q, i) => `<fieldset class="cx-q"><legend>${esc(q.question)}</legend><div class="cx-opts">${q.options.map(o =>
          `<button type="button" class="ptab" data-act="cx-answer" data-id="${q.id}" data-val="${esc(o)}" aria-pressed="${cx.answers[q.id] === o}">${esc(o)}</button>`).join("")}</div>
          <input class="field" id="cxq-${q.id}" data-cxq="${q.id}" value="${esc(q.options.includes(cx.answers[q.id]) ? "" : cx.answers[q.id] || "")}" placeholder="Or type your own answer" maxlength="300" aria-label="Your own answer to question ${i + 1}"></fieldset>`).join("") +
        (cx.error ? `<div class="notice bad">${esc(cx.error)}</div>` : "") +
        `<div class="cx-actions"><button class="btn" type="button" data-act="cx-skip">Skip questions</button><button class="btn primary" type="button" data-act="cx-submit">Continue cleaning</button></div>`;
    } else {
      const busy = cx.stage === "working";
      h += `<label class="drop${busy ? " off" : ""}" id="cxDrop" for="cxFile">
        <svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="7" y="9" width="34" height="30" rx="3"/><path d="M7 19h34M7 29h34M19 9v30"/></svg>
        <b>Drop census files here, or choose files</b>
        <span>Excel, CSV or text-based PDF. Add several files or tabs if medical, dental and vision arrive separately.</span>
        <input type="file" id="cxFile" multiple accept=".xlsx,.xls,.xlsm,.xlsb,.csv,.tsv,.txt,.pdf"${busy ? " disabled" : ""}></label>`;
      if(cx.files.length) h += `<ul class="cx-files">` + cx.files.map((f, i) => `<li><div><b>${esc(f.name)}</b><span>${f.tables.map(t => esc((f.tables.length > 1 ? t.name.split(" › ").pop() + ": " : "") + plural(t.rows.length, "row"))).join(", ")}${f.tables.some(t => t.pdf) ? ". PDF tables are read roughly; check the result closely." : ""}</span></div>${busy ? "" : `<button type="button" class="iconbtn" data-act="cx-drop-file" data-id="${i}" aria-label="Remove ${esc(f.name)}" title="Remove">${X_ICON}</button>`}</li>`).join("") + `</ul>`;
      if(cx.status) h += `<ul class="steps"><li class="on"><span class="dot"></span>${esc(cx.status)}</li></ul>`;
      if(cx.error) h += `<div class="notice bad">${esc(cx.error)}</div>`;
      if(cx.files.length && !busy) h += `<div class="cx-actions"><button class="btn primary" type="button" data-act="cx-clean">Clean with Claude</button></div>`;
    }
    el.innerHTML = h;
  }

  function statChips(res){
    const s = res.stats || {}, subs = subscribers(res).length;
    const chip = (n, one, many) => `<div class="cx-stat"><b>${Number(n).toLocaleString()}</b><span>${n === 1 ? one : many}</span></div>`;
    return `<div class="cx-stats">${chip(subs, "subscriber", "subscribers")}${chip(res.members.length, "member", "members")}${s.rows != null ? chip(s.rows, "row read", "rows read") + chip(s.dupes || 0, "repeated row removed", "repeated rows removed") + chip(s.combined || 0, "row merged into a person", "rows merged into a person") + chip(s.skipped || 0, "row skipped", "rows skipped") : ""}</div>`;
  }
  function viewReview(){
    const res = cx.result, c = client(), y = year();
    app.innerHTML = `<div class="head"><div><h1>${cx.editId ? "Census" : "Review the cleaned census"}</h1></div>
        <div class="cx-actions"><button class="btn" type="button" data-act="cx-export">Export to Excel</button></div></div>
      <label class="cx-name">Census name<input class="field" id="cxName" value="${esc(cx.name)}" maxlength="120"></label>
      ${statChips(res)}
      ${res.summary || res.notes.length ? `<details class="cx-card cx-how" open><summary>How it was cleaned</summary>${res.summary ? `<p class="cx-sum">${esc(res.summary)}</p>` : ""}${res.notes.length ? `<ul>${res.notes.map(n => `<li>${esc(n)}</li>`).join("")}</ul>` : ""}</details>` : ""}
      <div id="cxFix"></div>
      <div class="ptabs" role="tablist" id="cxTabs"></div>
      <div id="cxBody"></div>
      <div class="savebar"><span>${cx.editId ? "Saving updates this census for everyone." : `Saving to ${esc(c ? c.name : "")}, plan year ${esc(y ? yearLabel(y) : "")}. SSNs are not saved.`}</span>
        <div><button class="btn" type="button" data-act="cx-discard">${cx.editId ? "Close" : "Discard"}</button><button class="btn primary" type="button" data-act="cx-save" id="cxSave">${cx.editId ? "Save changes" : "Save census"}</button></div></div>`;
    drawFix(); drawTabs(); drawBody();
  }
  function drawFix(){
    const el = $("cxFix"); if(!el || !cx) return;
    if(!cx.tables || !cx.tables.length){ el.innerHTML = ""; return; }
    const busy = cx.stage === "working";
    el.innerHTML = `<form class="cx-fix" data-form="cx-fix"><label for="cxExtra">Something off? Tell Claude what to change and it will clean the files again.</label>
      <div><input class="field" id="cxExtra" placeholder="e.g. Leave out terminated employees. Column G is the dental tier." maxlength="500"${busy ? " disabled" : ""}><button class="btn" type="submit"${busy ? " disabled" : ""}>${busy ? "Cleaning…" : "Clean again"}</button></div>
      ${cx.error ? `<div class="notice bad">${esc(cx.error)}</div>` : busy ? `<span class="rxstatus">${esc(cx.status)} Edits made in the tables below will be replaced.</span>` : ""}</form>`;
  }
  function drawTabs(){
    const res = cx.result, el = $("cxTabs"); if(!el) return;
    const tabs = [["counts", "Enrollment counts", ""], ["subs", "Subscribers", subscribers(res).length], ["members", "Members", res.members.length]];
    el.innerHTML = tabs.map(([k, l, n]) => `<button type="button" role="tab" class="ptab" aria-selected="${cx.tab === k}" data-act="cx-tab" data-id="${k}">${l}${n !== "" ? `<span class="n">${Number(n).toLocaleString()}</span>` : ""}</button>`).join("");
  }
  function drawBody(){
    const el = $("cxBody"); if(!el) return;
    if(cx.tab === "counts"){ el.innerHTML = countsHTML(cx.result); return; }
    el.innerHTML = `<div class="cx-tools"><input class="field" id="cxSearch" type="search" value="${esc(cx.search)}" placeholder="Search name, family or employee ID" aria-label="Search"><span id="cxPager"></span></div><div id="cxRows"></div>`;
    drawRows();
  }
  function countsHTML(res){
    if(!res.lines.length) return `<div class="empty">No medical, dental or vision columns were found, so there are no enrollment counts. The subscriber and member lists are still built.</div>`;
    const counts = countAll(res);
    return res.lines.map(l => {
      const c = counts[l], tiers = tiersUsed(c), tot = {};
      let h = `<section class="cx-count"><h2>${lineName(l)}</h2><div class="scroll"><table class="cx-ct"><thead><tr><th>Plan</th>${tiers.map(t => `<th class="num">${esc(tierName(t === "?" ? "" : t))}</th>`).join("")}<th class="num">Total</th></tr></thead><tbody>`;
      for(const p of c.plans){
        h += `<tr><td>${esc(p.name)}</td>${tiers.map(t => { tot[t] = (tot[t] || 0) + (p.tiers[t] || 0); return `<td class="num">${p.tiers[t] || "<span class='nil'>0</span>"}</td>`; }).join("")}<td class="num"><b>${sum(p.tiers)}</b></td></tr>`;
      }
      h += `</tbody><tfoot><tr><td>All plans</td>${tiers.map(t => `<td class="num">${tot[t] || 0}</td>`).join("")}<td class="num">${sum(tot)}</td></tr></tfoot></table></div>
        <p class="cx-off">${plural(c.notEnrolled, "subscriber")} waived or not enrolled in ${lineName(l).toLowerCase()}.</p></section>`;
      return h;
    }).join("");
  }
  function visible(){
    const res = cx.result, q = lc(cx.search), out = [];
    res.members.forEach((m, i) => {
      if(cx.tab === "subs" && m.rel !== "employee") return;
      if(q && !lc(m.first + " " + m.last + " " + m.fam + " " + m.empId).includes(q)) return;
      out.push(i);
    });
    return out;
  }
  function drawRows(){
    const el = $("cxRows"); if(!el) return;
    const res = cx.result, idx = visible(), pages = Math.max(1, Math.ceil(idx.length / PAGE));
    cx.page = Math.min(cx.page, pages - 1);
    const slice = idx.slice(cx.page * PAGE, cx.page * PAGE + PAGE), subs = cx.tab === "subs";
    const inp = (i, f, v, w, extra) => `<input class="cv" id="cx-${i}-${f}" data-cm="${i}" data-cf="${f}" value="${esc(v || "")}" style="width:${w}ch"${extra || ""}>`;
    const depCount = {}; if(subs) for(const m of res.members) if(m.rel !== "employee") depCount[m.fam] = (depCount[m.fam] || 0) + 1;
    let h = `<div class="scroll"><table class="cx-t"><thead><tr><th>Family</th>${subs ? "<th>Employee ID</th>" : "<th>Relationship</th>"}<th>First name</th><th>Last name</th><th>Date of birth</th><th>Age</th><th>Gender</th><th>Zip</th>` +
      res.lines.map(l => `<th>${lineName(l)} plan</th>${subs ? `<th>${lineName(l)} tier</th>` : ""}`).join("") + (subs ? "<th>Dependents</th>" : "") + `</tr></thead><tbody>`;
    for(const i of slice){
      const m = res.members[i];
      h += `<tr${!subs && m.rel === "employee" ? ' class="ee"' : ""}><td class="fam">${esc(m.fam)}</td>` +
        (subs ? `<td>${inp(i, "empId", m.empId, 11)}</td>` : `<td><select class="cv" id="cx-${i}-rel" data-cm="${i}" data-cf="rel">${RELS.map(([k, l]) => `<option value="${k}"${m.rel === k ? " selected" : ""}>${l}</option>`).join("")}</select></td>`) +
        `<td>${inp(i, "first", m.first, 14)}</td><td>${inp(i, "last", m.last, 15)}</td><td>${inp(i, "dob", m.dob, 11, ' placeholder="yyyy-mm-dd"')}</td><td class="num" id="cx-${i}-age">${age(m.dob)}</td>
         <td><select class="cv" id="cx-${i}-gender" data-cm="${i}" data-cf="gender">${[["", ""], ["F", "F"], ["M", "M"]].map(([k, l]) => `<option value="${k}"${m.gender === k ? " selected" : ""}>${l}</option>`).join("")}</select></td><td>${inp(i, "zip", m.zip, 7)}</td>` +
        res.lines.map(l => {
          const c = m.cov[l] || {};
          return `<td>${inp(i, "cov." + l + ".plan", c.w ? "" : c.plan, 18, c.w ? ' placeholder="Waived"' : "")}</td>` + (subs ? `<td><select class="cv" id="cx-${i}-cov.${l}.tier" data-cm="${i}" data-cf="cov.${l}.tier">${[["", ""], ...TIERS, ["WAIVED", "Waived"]].map(([k, t]) => `<option value="${k}"${(c.w ? "WAIVED" : c.tier || "") === k ? " selected" : ""}>${t}</option>`).join("")}</select></td>` : "");
        }).join("") + (subs ? `<td class="num">${depCount[m.fam] || 0}</td>` : "") + `</tr>`;
    }
    h += `</tbody></table></div>`;
    if(!slice.length) h = `<div class="empty">No one matches that search.</div>`;
    el.innerHTML = h;
    $("cxPager").innerHTML = `<span>${idx.length.toLocaleString()} ${subs ? "subscribers" : "members"}</span><button type="button" class="btn small" data-act="cx-page" data-id="-1"${cx.page ? "" : " disabled"}>Previous</button><span>Page ${cx.page + 1} of ${pages}</span><button type="button" class="btn small" data-act="cx-page" data-id="1"${cx.page < pages - 1 ? "" : " disabled"}>Next</button>`;
  }
  function setField(m, f, v){
    v = norm(v);
    if(!f.startsWith("cov.")){ m[f] = f === "dob" ? (parseDate(v) || v) : v; return; }
    const [, line, k] = f.split("."), c = m.cov[line];
    if(k === "plan"){
      if(v) m.cov[line] = Object.assign(c && !c.w ? c : {}, {plan:v});
      else if(c && !c.w){ c.plan = ""; if(!c.tier) delete m.cov[line]; }
    } else if(v === "WAIVED") m.cov[line] = {w:1};
    else if(v) m.cov[line] = Object.assign(c && !c.w ? c : {plan:""}, {tier:v});
    else if(c){ if(c.w || !c.plan) delete m.cov[line]; else c.tier = null; }
    if(!cx.result.lines.includes(line)) cx.result.lines.push(line);
  }

  /* ---------- saved censuses ---------- */
  const forYear = yid => (data.censuses || []).filter(c => c.yearId === yid).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  function panel(c, y){
    const list = y ? forYear(y.id) : [];
    let h = `<div class="panelhead"><h2>Census</h2><button class="btn primary" type="button" data-act="cx-upload">Upload census</button></div>`;
    if(!loaded.censuses) return h + `<div class="empty">Loading censuses…</div>`;
    if(!list.length) return h + `<div class="empty"><p>No census saved for this year. Upload one in any layout and Claude will clean it into member-level and subscriber-level lists with enrollment counts.</p></div>`;
    return h + `<div class="cx-list">` + list.map(s => {
      const en = Object.entries(s.enrolled || {}).map(([l, n]) => `${lineName(l)} ${Number(n).toLocaleString()}`).join(", ");
      return `<article class="cx-saved"><div><h3>${esc(s.name || "Census")}</h3>
        <p>${Number(s.subscribers || 0).toLocaleString()} subscribers, ${Number(s.members || 0).toLocaleString()} members${en ? `. Enrolled: ${esc(en)}` : ""}</p>
        <p class="cx-src">${s.sourceFiles && s.sourceFiles.length ? "From " + esc(s.sourceFiles.join(", ")) + ". " : ""}Saved ${esc(new Date(s.updatedAt || s.createdAt || Date.now()).toLocaleDateString())}</p></div>
        <div class="cx-actions"><button class="btn small" type="button" data-act="cx-open" data-id="${esc(s.id)}">Open</button><button class="btn small danger" type="button" data-act="cx-remove" data-id="${esc(s.id)}">${confirmId === s.id ? "Confirm remove" : "Remove"}</button></div></article>`;
    }).join("") + `</div>`;
  }
  const FIELDS = ["fam", "empId", "rel", "first", "last", "dob", "gender", "zip", "state"];
  const pack = m => [...FIELDS.map(f => m[f] || ""), m.cov];
  const unpack = a => { const m = {}; FIELDS.forEach((f, i) => m[f] = String(a[i] || "")); m.cov = a[FIELDS.length] && typeof a[FIELDS.length] === "object" ? JSON.parse(JSON.stringify(a[FIELDS.length])) : {}; if(!REL_IDS.includes(m.rel)) m.rel = "other"; return m; };
  async function save(){
    const res = cx.result, btn = $("cxSave");
    if(!db){ notice("You need to be signed in with edit access to save to the shared workspace.", true); return; }
    btn.disabled = true; btn.textContent = "Saving…";
    const id = cx.editId || uid(), old = cx.editId ? (data.censuses || []).find(c => c.id === id) : null, now = Date.now();
    // Member rows go in chunks, each well under the 256 KB document limit.
    const chunks = []; let cur = [], size = 0;
    for(const m of res.members){ const p = pack(m), s = JSON.stringify(p).length + 1; if(size + s > 150000 && cur.length){ chunks.push(cur); cur = []; size = 0; } cur.push(p); size += s; }
    if(cur.length) chunks.push(cur);
    try{
      for(let i = 0; i < chunks.length; i++){ btn.textContent = `Saving… ${Math.round(i / chunks.length * 100)}%`; await db.doc("censusrows/" + id + "-" + i).set({censusId:id, i, rows:chunks[i]}); }
      for(let i = chunks.length; i < (old ? old.chunks || 0 : 0); i++) await db.doc("censusrows/" + id + "-" + i).delete();
      const counts = countAll(res), enrolled = {};
      for(const l of res.lines) enrolled[l] = counts[l].plans.reduce((a, p) => a + sum(p.tiers), 0);
      const name = norm($("cxName") ? $("cxName").value : cx.name) || "Census";
      await db.doc("censuses/" + id).set({id, clientId:state.clientId, yearId:state.yearId, name, sourceFiles:res.sourceFiles || [], summary:res.summary || "", notes:res.notes || [],
        stats:res.stats || {}, lines:res.lines, enrolled, counts, subscribers:subscribers(res).length, members:res.members.length, chunks:chunks.length, createdAt:old ? old.createdAt : now, updatedAt:now});
      cx = null; notice("");
      go({view:"year", section:"census"});
    }catch(e){
      btn.disabled = false; btn.textContent = "Try saving again";
      notice("The census could not be saved. " + (e && e.code === "quota_exceeded" ? "The shared workspace is full; remove an old census and try again." : (e && e.message) || "You may not have edit access."), true);
    }
  }
  async function open(id){
    const meta = (data.censuses || []).find(c => c.id === id); if(!meta || !db) return;
    notice("Opening " + (meta.name || "census") + "…");
    try{
      const snap = await db.collection("censusrows").where("censusId", "==", id).get();
      const parts = snap.docs.map(d => d.data()).filter(Boolean).sort((a, b) => a.i - b.i);
      if(parts.length < (meta.chunks || 0)) throw new Error("Part of this census is missing from the shared workspace.");
      const members = parts.flatMap(p => (p.rows || []).map(unpack));
      cx = {stage:"review", editId:id, name:meta.name || "Census", tab:"counts", page:0, search:"", dirty:false, tables:[],
        result:{members, lines:(meta.lines || []).filter(l => LINE_IDS.includes(l)), stats:meta.stats || {}, notes:meta.notes || [], summary:meta.summary || "", sourceFiles:meta.sourceFiles || []}};
      notice("");
      go({view:"census-review", section:"census"});
    }catch(e){ notice("That census could not be opened. " + ((e && e.message) || ""), true); }
  }
  async function remove(id){
    if(confirmId !== id){ confirmId = id; refresh(); return; }
    confirmId = null;
    if(!db){ notice("You need edit access to remove a census.", true); return; }
    try{
      const snap = await db.collection("censusrows").where("censusId", "==", id).get();
      for(const d of snap.docs) await db.doc("censusrows/" + d.id).delete();
      await db.doc("censuses/" + id).delete();
    }catch(e){ notice("That census could not be removed. " + ((e && e.message) || ""), true); }
  }
  // Headless pieces for the chat: save a cleaned result, load a saved one, export a saved one.
  async function persist(res, o){
    const id = uid(), now = Date.now(), ops = [];
    const chunks = []; let cur = [], size = 0;
    for(const m of res.members){ const p = pack(m), s = JSON.stringify(p).length + 1; if(size + s > 150000 && cur.length){ chunks.push(cur); cur = []; size = 0; } cur.push(p); size += s; }
    if(cur.length) chunks.push(cur);
    for(let i = 0; i < chunks.length; i++){ await db.doc("censusrows/" + id + "-" + i).set({censusId:id, i, rows:chunks[i]}); ops.push({path:"censusrows/" + id + "-" + i, before:null}); }
    const counts = countAll(res), enrolled = {};
    for(const l of res.lines) enrolled[l] = counts[l].plans.reduce((a, p) => a + sum(p.tiers), 0);
    const meta = {id, clientId:o.clientId, yearId:o.yearId, name:norm(o.name) || "Census", sourceFiles:res.sourceFiles || [], summary:res.summary || "", notes:res.notes || [],
      stats:res.stats || {}, lines:res.lines, enrolled, counts, subscribers:subscribers(res).length, members:res.members.length, chunks:chunks.length, createdAt:now, updatedAt:now};
    await db.doc("censuses/" + id).set(meta);
    ops.push({path:"censuses/" + id, before:null});
    if(!(data.censuses || []).some(c => c.id === id)) data.censuses.push(meta);
    return {id, meta, ops};
  }
  async function loadResult(id){
    const meta = (data.censuses || []).find(c => c.id === id); if(!meta || !db) throw new Error("That census is not in the workspace.");
    const snap = await db.collection("censusrows").where("censusId", "==", id).get();
    const parts = snap.docs.map(d => d.data()).filter(Boolean).sort((a, b) => a.i - b.i);
    if(parts.length < (meta.chunks || 0)) throw new Error("Part of this census is missing from the shared workspace.");
    return {meta, result:{members:parts.flatMap(p => (p.rows || []).map(unpack)), lines:(meta.lines || []).filter(l => LINE_IDS.includes(l)), stats:meta.stats || {}, notes:meta.notes || [], summary:meta.summary || "", sourceFiles:meta.sourceFiles || []}};
  }
  async function exportSaved(id){
    const {meta, result} = await loadResult(id), keep = cx;
    cx = {result, name:meta.name || "Census"};
    try{ await exportXlsx(); } finally { cx = keep; }
  }
  async function exportXlsx(){
    const res = cx.result, counts = countAll(res), wb = XLSX.utils.book_new();
    const ct = [];
    for(const l of res.lines){
      const c = counts[l], tiers = tiersUsed(c);
      ct.push([lineName(l)], ["Plan", ...tiers.map(t => tierName(t === "?" ? "" : t)), "Total"]);
      for(const p of c.plans) ct.push([p.name, ...tiers.map(t => p.tiers[t] || 0), sum(p.tiers)]);
      ct.push(["All plans", ...tiers.map(t => c.plans.reduce((a, p) => a + (p.tiers[t] || 0), 0)), c.plans.reduce((a, p) => a + sum(p.tiers), 0)], ["Waived or not enrolled", c.notEnrolled], []);
    }
    const covCells = (m, withTier) => res.lines.flatMap(l => { const c = m.cov[l] || {}; return withTier ? [c.w ? "Waived" : c.plan || "", c.w ? "" : c.tier ? tierName(c.tier) : ""] : [c.w ? "Waived" : c.plan || ""]; });
    const deps = {}; for(const m of res.members) if(m.rel !== "employee") deps[m.fam] = (deps[m.fam] || 0) + 1;
    const subs = [["Family ID", "Employee ID", "First name", "Last name", "Date of birth", "Age", "Gender", "Zip", "State", ...res.lines.flatMap(l => [lineName(l) + " plan", lineName(l) + " tier"]), "Dependents"],
      ...subscribers(res).map(m => [m.fam, m.empId, m.first, m.last, m.dob, age(m.dob), m.gender, m.zip, m.state, ...covCells(m, true), deps[m.fam] || 0])];
    const mem = [["Family ID", "Relationship", "First name", "Last name", "Date of birth", "Age", "Gender", "Zip", "State", ...res.lines.map(l => lineName(l) + " plan")],
      ...res.members.map(m => [m.fam, (RELS.find(r => r[0] === m.rel) || [0, m.rel])[1], m.first, m.last, m.dob, age(m.dob), m.gender, m.zip, m.state, ...covCells(m, false)])];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(ct.length ? ct : [["No coverage columns found"]]), "Enrollment counts");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(subs), "Subscribers");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(mem), "Members");
    const blob = new Blob([XLSX.write(wb, {type:"array", bookType:"xlsx"})]);
    const name = (norm($("cxName") ? $("cxName").value : cx.name) || "Census").replace(/[^\w .-]+/g, " ").trim() + " cleaned.xlsx";
    try{
      const downloads = await window.claude?.use?.("downloads");
      if(!downloads) throw {message:"Exporting is not available in this view. Open the page signed in to claude.ai."};
      await downloads.save({filename:name, data:blob});
    }catch(e){ if(!e || e.code !== "declined") notice("The export did not save. " + ((e && e.message) || ""), true); }
  }

  /* ---------- events ---------- */
  function click(act, t){
    if(!act.startsWith("cx-")) return false;
    const id = t.dataset.id;
    if(act === "cx-upload") startUpload();
    else if(act === "cx-open") open(id);
    else if(act === "cx-remove") remove(id);
    else if(!cx) return true;
    else if(act === "cx-drop-file"){ cx.files.splice(+id, 1); cx.tables = cx.files.flatMap(f => f.tables); drawUpload(); }
    else if(act === "cx-clean") analyse();
    else if(act === "cx-answer"){ cx.answers[id] = t.dataset.val; cx.error = ""; drawUpload(); }
    else if(act === "cx-submit") submitAnswers();
    else if(act === "cx-skip"){ cx.round = MAX_ROUNDS; cx.qa.push({q:"(The analyst skipped your questions.)", a:"Use your best guess."}); analyse(); }
    else if(act === "cx-tab"){ cx.tab = id; cx.page = 0; drawTabs(); drawBody(); }
    else if(act === "cx-page"){ cx.page += +id; drawRows(); $("cxRows").scrollIntoView({block:"nearest"}); }
    else if(act === "cx-export") exportXlsx();
    else if(act === "cx-save") save();
    else if(act === "cx-discard"){ cx = null; go({view:"year", section:"census"}); }
    return true;
  }
  document.addEventListener("change", e => {
    const t = e.target;
    if(t.id === "cxFile"){ const files = [...t.files]; t.value = ""; addFiles(files); return; }
    if(!cx || !cx.result || t.dataset.cm === undefined) return;
    const m = cx.result.members[+t.dataset.cm], f = t.dataset.cf; if(!m) return;
    setField(m, f, t.value); cx.dirty = true;
    if(f === "dob"){ t.value = m.dob; const a = $("cx-" + t.dataset.cm + "-age"); if(a) a.textContent = age(m.dob); }
    if(f === "rel" || f.endsWith(".tier")){ drawTabs(); drawRows(); $(t.id)?.focus(); }
  });
  document.addEventListener("input", e => {
    const t = e.target; if(!cx) return;
    if(t.id === "cxSearch"){ cx.search = t.value; cx.page = 0; drawRows(); }
    else if(t.id === "cxName"){ cx.name = t.value; cx.dirty = true; }
    else if(t.dataset.cxq){ cx.answers[t.dataset.cxq] = t.value; document.querySelectorAll(`[data-act="cx-answer"][data-id="${t.dataset.cxq}"]`).forEach(b => b.setAttribute("aria-pressed", "false")); }
  });
  document.addEventListener("submit", e => {
    if(e.target.dataset.form !== "cx-fix" || !cx) return;
    const v = norm($("cxExtra").value); if(!v){ $("cxExtra").focus(); return; }
    analyse(v);
  });
  for(const ev of ["dragover", "dragleave", "drop"]) document.addEventListener(ev, e => {
    if(state.view !== "census-upload") return;
    if(ev !== "dragleave") e.preventDefault();
    const drop = e.target.closest && e.target.closest("#cxDrop"); if(!drop) return;
    drop.classList.toggle("over", ev === "dragover");
    if(ev === "drop" && e.dataTransfer) addFiles([...e.dataTransfer.files]);
  });

  return {
    panel, click,
    describe, applyPlan,   // for the tests in test/census.test.mjs
    // Enrollment by plan and tier from the newest census saved for the year, for the premium block.
    latestCounts(yid, cov){
      const line = cov || "medical", list = forYear(yid);
      if(!LINE_IDS.includes(line)) return {census:null, older:false, plans:[]};
      const has = c => c.counts && c.counts[line] && Array.isArray(c.counts[line].plans) && c.counts[line].plans.length;
      const withCounts = list.find(has);
      return {census:withCounts || null, older:!withCounts && list.some(c => !c.counts), without:!withCounts && list.some(c => c.counts),
        plans:withCounts ? withCounts.counts[line].plans.filter(p => p && typeof p.name === "string" && p.tiers && typeof p.tiers === "object") : []};
    },
    count: yid => forYear(yid).length,
    // Draws a census view if one is current. Returns false when the main page should draw instead.
    view(){
      if(state.view === "census-upload" && cx && cx.stage !== "review"){ viewUpload(); return true; }
      if(state.view === "census-review" && cx && cx.result){ viewReview(); return true; }
      return false;
    },
    crumb: () => state.view === "census-upload" ? "Upload census" : cx && cx.editId ? cx.name || "Census" : "Review census",
    // A message when leaving would lose work, otherwise "".
    guard(){
      if(!cx || !state.view.startsWith("census-")) return "";
      if(cx.stage === "working") return "Claude is still cleaning this census. Click again to leave and cancel it.";
      if(cx.result && cx.dirty) return cx.editId ? "This census has unsaved changes. Click again to leave without saving." : "This census isn't saved yet. Click again to leave and discard it, or save it first.";
      if(cx.stage === "questions") return "This census isn't cleaned yet. Click again to leave and discard it.";
      return "";
    },
    reset(){ cx = null; },
    engine:{readFile, buildPrompt:prompt, cleanPlan, applyPlan, countAll, subscribers, lineName, tierName, persist, loadResult, exportSaved, MAX_TABLES},
    _test: {applyPlan, cleanPlan, parseDate, countAll, describe}
  };
})();
