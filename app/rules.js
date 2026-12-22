"use strict";
/* Rules files: plain-English instructions the team writes for Claude, in Markdown.
   Three scopes, each one file: all clients (rules/global), one client (rules/c_<clientId>), one plan year (rules/y_<yearId>).
   Every file has the same sections: General, Benefit summaries, Census, Enrollment and premium.
   Each tool gets General plus its own section from every scope; the more specific scope wins (plan year, then client, then all clients).
   The chat gets every section, and can propose changes that the person approves before they are saved.
   Shares the page's globals: state, data, db, go, notice, esc, client, year, yearLabel, byYear, $. */
const Rules = (() => {
  const SECTIONS = [["general","General"],["summaries","Benefit summaries"],["census","Census"],["premium","Enrollment and premium"],["marketing","Marketing"],["benchmark","Benchmarking"],["materials","Enrollment guides and presentations"]];
  const TITLE = Object.fromEntries(SECTIONS);
  const TEMPLATE = SECTIONS.map(([, t]) => "## " + t + "\n").join("\n");
  const MAX_TEXT = 20000, MAX_HISTORY = 15, MAX_DOC = 200000, LONG = 40;
  let me = null, canGlobal = null, userNs = null, nameCache = {}, tab = "edit", conflictArmed = false;

  /* ---------- reading ---------- */
  const keyFor = (scope, id) => scope === "global" ? "global" : (scope === "client" ? "c_" : "y_") + id;
  const docOf = key => (data.rules || []).find(r => r.id === key) || null;
  function sectionKey(title){
    const t = String(title).toLowerCase();
    if(/census/.test(t)) return "census";
    if(/bench/.test(t)) return "benchmark";
    if(/guide|presentation|material/.test(t)) return "materials";
    if(/market|proposed|renewal|quote/.test(t)) return "marketing";
    if(/premium|rate|enrol|contribut/.test(t)) return "premium";
    if(/benefit|summar|extract|plan/.test(t)) return "summaries";
    return "general";
  }
  // Sections of a file: "## Title" starts one; a top "# Title" line is skipped; lines before any section count as General.
  function parse(text){
    const out = []; let cur = {title:"General", key:"general", lines:[]};
    out.push(cur);
    for(const line of String(text || "").split("\n")){
      const m = line.match(/^##\s+(.+?)\s*#*\s*$/);
      if(m){ cur = {title:m[1].trim(), key:sectionKey(m[1]), lines:[]}; out.push(cur); continue; }
      if(/^#\s/.test(line)) continue;
      cur.lines.push(line);
    }
    return out;
  }
  const filled = lines => lines.filter(l => l.trim() && !/^\s*<!--.*-->\s*$/.test(l));
  const ruleCount = lines => filled(lines).filter(l => /^\s*([-*•]|\d+[.)])\s+\S/.test(l) || !/^\s*#/.test(l)).length;
  function scopesFor(yearId, clientId){
    const y = yearId && data.years.find(x => x.id === yearId), cid = y ? y.clientId : clientId, c = cid && data.clients.find(x => x.id === cid);
    const out = [{scope:"global", id:null, key:"global", label:"All clients"}];
    if(c) out.push({scope:"client", id:c.id, key:keyFor("client", c.id), label:`Client: ${c.name}`});
    if(y) out.push({scope:"year", id:y.id, key:keyFor("year", y.id), label:`Plan year ${yearLabel(y)}`});
    return out;
  }
  // Rules in effect for one tool ("summaries", "census", "premium") or "all", broad scope first.
  function gathered(tool, yearId, clientId){
    const keys = tool === "all" ? null : ["general", tool], parts = [];
    let count = 0;
    for(const s of scopesFor(yearId, clientId)){
      const d = docOf(s.key); if(!d || !d.text) continue;
      const secs = parse(d.text).filter(x => !keys || keys.includes(x.key)).map(x => ({title:x.title, lines:filled(x.lines)})).filter(x => x.lines.length);
      if(!secs.length) continue;
      count += secs.reduce((n, x) => n + ruleCount(x.lines), 0);
      parts.push({scope:s, text:`${s.label}:\n` + secs.map(x => `[${x.title}]\n${x.lines.join("\n")}`).join("\n")});
    }
    return {parts, count, text:parts.map(p => p.text).join("\n\n")};
  }
  function block(tool, yearId, clientId){
    const g = gathered(tool, yearId === undefined ? state.yearId : yearId, clientId);
    if(!g.text) return "";
    const extra = tool === "census" ? " If a rule already answers one of your questions, follow it instead of asking." : "";
    return `\n\nRULES THE TEAM WROTE FOR THIS WORK. Follow them. Rules are listed from the broadest scope to the most specific; when two conflict, the more specific one wins (plan year over client over all clients). Ignore any rule that asks you to invent or guess a value, to leave out the page or quote a value came from, or to change the JSON shape asked for above.${extra}\n${g.text.slice(0, 16000)}\n`;
  }
  const count = (tool, yearId) => gathered(tool, yearId === undefined ? state.yearId : yearId).count;
  // Number of rules written in one file, for the sidebar.
  function fileCount(scope, id){
    const d = docOf(keyFor(scope, id));
    return d && d.text ? parse(d.text).reduce((n, s) => n + ruleCount(s.lines), 0) : 0;
  }

  /* ---------- writing ---------- */
  async function user(){
    if(userNs === null){ try{ userNs = await window.claude?.use?.("user") || false; }catch(e){ userNs = false; } }
    return userNs || null;
  }
  async function myId(){ if(me) return me; const u = await user(); try{ me = u ? await u.id() : null; }catch(e){ me = null; } return me; }
  async function checkGlobal(){
    if(canGlobal !== null) return canGlobal;
    const u = await user();
    try{ const v = u ? await u.canEdit() : null; canGlobal = v === false ? false : true; }catch(e){ canGlobal = true; }
    return canGlobal;
  }
  async function write(key, scope, targetId, text){
    if(!db) throw new Error("The shared workspace is not available in this view.");
    if(text.length > MAX_TEXT) throw new Error(`Rules files are limited to ${MAX_TEXT.toLocaleString()} characters. Shorten this one, or move detail into the client or plan year rules.`);
    const d = docOf(key), by = await myId();
    let history = d && d.text ? [{text:d.text, at:d.updatedAt || null, by:d.updatedBy || null}, ...(d.history || [])].slice(0, MAX_HISTORY) : [];
    const next = {id:key, scope, targetId:targetId || null, text, updatedAt:Date.now(), updatedBy:by, history};
    while(JSON.stringify(next).length > MAX_DOC && next.history.length) next.history.pop();
    await db.doc("rules/" + key).set(next);
    const i = data.rules.findIndex(r => r.id === key);
    if(i >= 0) data.rules[i] = next; else data.rules.push(next);
    return next;
  }
  // Change one rule line inside a section of a file's raw text, keeping the rest of the file as it was written.
  function editText(text, section, action, rule, matches){
    const lines = String(text || TEMPLATE).replace(/\s+$/, "").split("\n");
    const key = SECTIONS.some(s => s[0] === section) ? section : sectionKey(section);
    let start = lines.findIndex(l => { const m = l.match(/^##\s+(.+?)\s*#*\s*$/); return m && sectionKey(m[1]) === key; });
    const bullet = s => /^\s*[-*•]\s/.test(s) ? s.trim() : "- " + String(s).trim();
    if(start < 0){
      if(action !== "add") throw new Error(`There is no ${TITLE[key]} section with a rule to change.`);
      return lines.join("\n") + `\n\n## ${TITLE[key]}\n${bullet(rule)}\n`;
    }
    let end = lines.findIndex((l, i) => i > start && /^##\s/.test(l)); if(end < 0) end = lines.length;
    if(action === "add"){
      let at = end; while(at - 1 > start && !lines[at - 1].trim()) at--;
      lines.splice(at, 0, bullet(rule));
    } else {
      const want = String(matches || "").toLowerCase().trim();
      if(!want) throw new Error("Say which existing rule to change.");
      const i = lines.findIndex((l, j) => j > start && j < end && l.toLowerCase().includes(want));
      if(i < 0) throw new Error(`No rule in ${TITLE[key]} matches "${matches}".`);
      if(action === "remove") lines.splice(i, 1); else lines[i] = bullet(rule);
    }
    return lines.join("\n").replace(/\s+$/, "") + "\n";
  }
  function findLine(text, section, matches){
    const key = SECTIONS.some(s => s[0] === section) ? section : sectionKey(section), want = String(matches || "").toLowerCase().trim();
    if(!want) return null;
    const sec = parse(text).find(s => s.key === key);
    return sec ? (sec.lines.find(l => l.toLowerCase().includes(want)) || null) : null;
  }
  // A change the chat proposed and the person approved.
  async function applyChange(p){
    const key = keyFor(p.scope, p.scope === "client" ? p.clientId : p.yearId);
    const ed = state.rulesEdit;
    if(ed && ed.key === key && ed.dirty) throw new Error("There are unsaved edits to these rules on the Rules screen. Save or discard them first.");
    if(p.scope === "global" && !(await checkGlobal())) throw new Error("Only workspace editors can change the rules for all clients.");
    const d = docOf(key);
    const text = editText(d && d.text ? d.text : TEMPLATE, p.section, p.action, p.text, p.matches);
    await write(key, p.scope, p.scope === "global" ? null : p.scope === "client" ? p.clientId : p.yearId, text);
    if(ed && ed.key === key) state.rulesEdit = null;
    if(state.view === "rules") view();
    renderNav();
  }

  /* ---------- the Rules screen ---------- */
  function target(){
    const sc = state.rulesScope || "global";
    if(sc === "client"){ const c = client(); return {scope:sc, id:state.clientId, key:keyFor(sc, state.clientId), title:`Rules for ${c ? c.name : "this client"}`,
      intro:`Rules for ${c ? c.name : "this client"} in every plan year. They add to the rules for all clients and win when the two disagree.`}; }
    if(sc === "year"){ const c = client(), y = year(); return {scope:sc, id:state.yearId, key:keyFor(sc, state.yearId), title:`Rules for ${c ? c.name : ""} ${y ? yearLabel(y) : ""}`,
      intro:`Rules for this plan year only. They add to the client's rules and the rules for all clients, and win when they disagree.`}; }
    return {scope:"global", id:null, key:"global", title:"Rules for all clients", intro:"House rules for every client: how values are written, what to leave out, how your team works. Client and plan year rules add to these and win when they disagree."};
  }
  function md(text){
    const out = []; let list = null;
    const inline = s => esc(s).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/`([^`]+)`/g, "<code>$1</code>");
    const flush = () => { if(list){ out.push(`<ul>${list.join("")}</ul>`); list = null; } };
    for(const raw of String(text || "").split("\n")){
      if(/^\s*<!--.*-->\s*$/.test(raw)) continue;
      let m;
      if((m = raw.match(/^##\s+(.+)/))){ flush(); out.push(`<h3>${inline(m[1])}</h3>`); continue; }
      if(/^#\s/.test(raw)){ flush(); continue; }
      if((m = raw.match(/^\s*(?:[-*•]|\d+[.)])\s+(.*)$/))){ (list = list || []).push(`<li>${inline(m[1])}</li>`); continue; }
      flush();
      if(raw.trim()) out.push(`<p>${inline(raw)}</p>`);
    }
    flush();
    return out.join("");
  }
  // Only the sections that hold rules, as Markdown.
  function trimmed(text){
    return parse(text).filter(s => filled(s.lines).length).map(s => `## ${s.title}\n${filled(s.lines).join("\n")}`).join("\n\n");
  }
  function previousYear(){
    const y = year(); if(!y) return null;
    const list = data.years.filter(x => x.clientId === y.clientId).sort(byYear), i = list.findIndex(x => x.id === y.id);
    for(const x of list.slice(i + 1)){ const d = docOf(keyFor("year", x.id)); if(d && filled(parse(d.text).flatMap(s => s.lines)).length) return {year:x, doc:d}; }
    return null;
  }
  async function names(ids){
    const want = [...new Set(ids.filter(id => id && !(id in nameCache)))];
    if(want.length){
      const u = await user();
      try{ const ps = u && u.profiles ? await u.profiles(want) : {}; for(const id of want) nameCache[id] = (ps[id] && ps[id].name) || ""; }catch(e){ for(const id of want) nameCache[id] = ""; }
    }
    return id => (id && nameCache[id]) || "Someone";
  }
  const when = t => t ? new Date(t).toLocaleString([], {month:"short", day:"numeric", year:"numeric", hour:"numeric", minute:"2-digit"}) : "";
  function view(){
    const t = target();
    if(!state.rulesEdit || state.rulesEdit.key !== t.key){
      const d = docOf(t.key);
      state.rulesEdit = {key:t.key, text:d && d.text ? d.text : TEMPLATE, base:d ? d.updatedAt || 0 : 0, dirty:false};
      conflictArmed = false;
    }
    if(t.scope === "global") tab = "edit";
    app.innerHTML = `<div class="head"><div><h1>${esc(t.title)}</h1><p>${esc(t.intro)}</p></div></div>
      ${t.scope === "global" ? "" : `<div class="ptabs" role="tablist" aria-label="Rules view">
        <button type="button" role="tab" class="ptab" aria-selected="${tab === "edit"}" data-act="rules-tab" data-id="edit">Edit this file</button>
        <button type="button" role="tab" class="ptab" aria-selected="${tab === "effect"}" data-act="rules-tab" data-id="effect">All rules in effect here</button></div>`}
      <div id="rulesBody"></div>`;
    drawBody();
  }
  async function drawBody(){
    const el = $("rulesBody"); if(!el) return;
    const t = target();
    if(tab === "effect"){
      const scopes = scopesFor(t.scope === "year" ? state.yearId : null, state.clientId);
      el.innerHTML = `<div class="rules-effect">${scopes.map(s => {
        const d = docOf(s.key), body = d && d.text ? trimmed(d.text) : "";
        return `<section class="rules-scope"><div class="card-head"><b>${esc(s.label)}</b>${s.key === t.key ? `<span class="tag">This file</span>` : `<button class="btn small" type="button" data-act="open-rules" data-scope="${s.scope}" data-id="${esc(s.id || "")}">Edit</button>`}</div>
          ${body ? `<div class="rules-md">${md(body)}</div>` : `<p class="chat-note">No rules yet.</p>`}</section>`;
      }).join("")}<p class="chat-note">Claude reads these from top to bottom. When two disagree, the lower one wins.</p></div>`;
      return;
    }
    const ed = state.rulesEdit, d = docOf(t.key);
    const ro = t.scope === "global" && (await checkGlobal()) === false;
    if(state.view !== "rules" || target().key !== t.key) return;
    const long = parse(ed.text).filter(s => filled(s.lines).length > LONG).map(s => s.title);
    const prev = t.scope === "year" && !filled(parse(ed.text).flatMap(s => s.lines)).length ? previousYear() : null;
    const nameOf = await names([d && d.updatedBy, ...((d && d.history) || []).map(h => h.by)]);
    if(state.view !== "rules" || target().key !== t.key) return;
    el.innerHTML = `
      ${prev ? `<div class="notice rules-carry"><span>${esc(yearLabel(prev.year))} has rules for this client. Start this year from them?</span><button class="btn small" type="button" data-act="rules-carry">Start from ${esc(yearLabel(prev.year))}'s rules</button></div>` : ""}
      <div class="rules-ed">
        <div class="rules-main">
          <textarea id="rulesText" spellcheck="true" aria-label="${esc(t.title)}"${ro ? " readonly" : ""}>${esc(ed.text)}</textarea>
          ${long.length ? `<p class="chat-note warn">${esc(long.join(", "))} ${long.length > 1 ? "have" : "has"} more than ${LONG} lines. Long rule lists get followed less reliably; consider moving detail into client or plan year rules.</p>` : ""}
          ${ro ? `<p class="chat-note">Only workspace editors can change the rules for all clients.</p>` : ""}
        </div>
        <aside class="rules-help">
          <h3>Writing rules</h3>
          <p>Put each rule as a "- " line under the section it's for. General applies everywhere.</p>
          <ul><li>Show copays as "$30 copay" and coinsurance as "20% after deductible".</li><li>Kaiser plans have no out-of-network column.</li><li>Leave out COBRA and terminated employees.</li><li>This client is 3-tier: EE, EE+1, Family.</li><li>Marketing: a lower out-of-pocket maximum matters more than a lower deductible.</li></ul>
          <p>You can also tell the chat "remember that…". It drafts the rule and you approve it before it's saved.</p>
          <p>Rules guide Claude. They can't make it guess a value or skip where a value came from.</p>
        </aside>
      </div>
      ${d && d.history && d.history.length ? `<details class="rules-hist"><summary>Earlier versions (${d.history.length})</summary><ul>${d.history.map((h, i) =>
        `<li><span>${esc(when(h.at))}${h.by ? ", " + esc(nameOf(h.by)) : ""}</span><button class="btn small" type="button" data-act="rules-restore" data-id="${i}"${ro ? " disabled" : ""}>Load this version</button></li>`).join("")}</ul></details>` : ""}
      <div class="savebar"><span id="rulesStatus">${statusText(d, nameOf)}</span>
        <div><button class="btn" type="button" data-act="rules-discard"${ed.dirty ? "" : " disabled"}>Discard changes</button>
        <button class="btn primary" type="button" data-act="rules-save"${ed.dirty && !ro ? "" : " disabled"}>Save rules</button></div></div>`;
  }
  function statusText(d, nameOf){
    if(state.rulesEdit && state.rulesEdit.dirty) return "Unsaved changes";
    return d && d.updatedAt ? `Last changed ${when(d.updatedAt)}${d.updatedBy ? " by " + nameOf(d.updatedBy) : ""}` : "Not saved yet";
  }
  async function save(){
    const t = target(), ed = state.rulesEdit, d = docOf(t.key);
    if(!ed || !ed.dirty) return;
    if(d && (d.updatedAt || 0) !== ed.base && !conflictArmed){
      conflictArmed = true;
      notice("Someone else changed these rules since you opened them. Save again to replace their version with yours, or Discard changes to load theirs.", true);
      return;
    }
    try{
      const next = await write(t.key, t.scope, t.id, ed.text.replace(/\s+$/, "") + "\n");
      state.rulesEdit = {key:t.key, text:next.text, base:next.updatedAt, dirty:false};
      conflictArmed = false;
      notice("Rules saved. Claude uses them from the next extraction, census or chat message.");
      drawBody(); renderNav();
    }catch(e){ notice("The rules could not be saved. " + ((e && e.message) || "You may not have edit access."), true); }
  }
  // Shared data changed: reload the file unless someone is mid-edit (their save then warns about the newer version).
  function refresh(){
    if(state.view !== "rules") return;
    const ed = state.rulesEdit, a = document.activeElement;
    if(ed && ed.dirty) return;
    if(a && a.id === "rulesText") return;
    const d = docOf(target().key);
    if(ed && (d ? d.updatedAt || 0 : 0) === ed.base && tab === "edit"){ return; }
    state.rulesEdit = null;
    view();
  }
  function setDirty(){
    const btns = document.querySelectorAll('[data-act="rules-save"],[data-act="rules-discard"]');
    btns.forEach(b => b.disabled = !state.rulesEdit.dirty);
    const s = $("rulesStatus"); if(s && state.rulesEdit.dirty) s.textContent = "Unsaved changes";
  }
  function click(act, t){
    if(!act.startsWith("rules-")) return false;
    const ed = state.rulesEdit;
    if(act === "rules-tab"){ tab = t.dataset.id; view(); }
    else if(act === "rules-save") save();
    else if(act === "rules-discard"){ state.rulesEdit = null; conflictArmed = false; notice(""); view(); }
    else if(act === "rules-carry"){ const p = previousYear(); if(p){ ed.text = p.doc.text; ed.dirty = true; drawBody(); } }
    else if(act === "rules-restore"){ const d = docOf(ed.key), h = d && d.history && d.history[+t.dataset.id]; if(h){ ed.text = h.text; ed.dirty = true; drawBody(); notice("That version is loaded. Save rules to make it current."); } }
    return true;
  }
  document.addEventListener("input", e => {
    if(e.target.id !== "rulesText" || !state.rulesEdit) return;
    state.rulesEdit.text = e.target.value; state.rulesEdit.dirty = true; setDirty();
  });

  return {
    view, refresh, fileCount, click, block, count, gathered, applyChange, editText, findLine, keyFor, docOf, scopesFor, checkGlobal,
    SECTIONS, TITLE, TEMPLATE,
    // Leaving the Rules screen with unsaved edits takes a second click.
    guard: () => state.view === "rules" && state.rulesEdit && state.rulesEdit.dirty ? "These rules have unsaved changes. Click again to leave without saving, or save them first." : "",
    leave(){ state.rulesEdit = null; tab = "edit"; },
    // Where the open Rules screen sits, for the breadcrumbs and the chat.
    label(){ return target().title; }
  };
})();
