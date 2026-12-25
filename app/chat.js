"use strict";
/* Chat panel beside the structured workspace.
   It knows which client, plan year and screen the person is on, and Claude acts through page tools on the same data the screens use.
   - Saved data: a change is written at once, the screen switches to it and highlights it, and the chat shows a card with Undo.
   - An unsaved review or edit draft on screen: value, name, section, row and column changes go into that draft; the person saves with the screen's own button.
   - Benefit summaries extracted from the chat open on the normal review screen, so nothing is saved unchecked.
   - With no plan year open it still works: Claude opens the one a request is about, or asks which one with buttons.
   - Chats are listed in the sidebar and aren't tied to a plan year; one chat can cover several. Each message keeps the plan year it was about.
   Chats are private to each person: messages in data/users/<id> (chatId), the list of chats in data/users/<id>/lists/chats.
   Shares the page's globals (see index.html), Census.engine and Premium. */
const Chat = (() => {
  const TOOL_WAIT = 130000, HISTORY = 24, MAX_DOC = 200000, FRESH_MS = 14000;
  const TIERS = ["EE","ES","EC","E1","FAM"];
  const YEAR_VIEWS = ["yearhome","year","upload","review","census-upload","census-review"];
  let mounted = false, me = null, meAsked = false, unsub = null, threadLoaded = true, threadErr = "";
  let chats = [], chatsLoaded = false, indexOn = false;   // {id, title, auto, createdAt, updatedAt}, newest first when listed
  let curId = null;               // the open chat; null is a new chat with nothing sent yet
  let renaming = null;            // {id, where:"nav"|"head"}
  let showAll = false;
  const seen = new Map();         // chat id → its messages, for chats already opened in this visit
  let msgs = [];                  // the open thread, oldest first
  let pending = null;             // the turn in progress: {chatId, text, cards, status}
  let busy = false, ctl = null, touchTimer = null, freshTimer = null;
  const files = new Map();        // file id → {file, name, size}
  let attached = [];              // file ids waiting in the composer
  const undos = new Map();        // undo id → ops
  const answers = new Map();      // "msgId:card:q" → chosen option
  const censusTables = new Map(); // file id → tables read from it
  const fresh = new Map();        // CSS selector → time its highlight ends

  /* ---------- small helpers ---------- */
  const now = () => Date.now();
  const isPdf = f => f.type === "application/pdf" || /\.pdf$/i.test(f.name);
  const kb = n => n < 1024 * 1024 ? Math.max(1, Math.round(n / 1024)) + " KB" : (n / 1048576).toFixed(1) + " MB";
  const clone = o => o == null ? o : JSON.parse(JSON.stringify(o));
  const lower = s => String(s ?? "").replace(/\s+/g, " ").trim().toLowerCase();
  const bold = s => esc(s).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>");
  function md(text){
    // Plain text with **bold** and "- " bullet lines. Everything is escaped first.
    const out = []; let list = null;
    for(const raw of String(text || "").split("\n")){
      const m = raw.match(/^\s*[-•*]\s+(.*)$/);
      if(m){ (list = list || []).push(`<li>${bold(m[1])}</li>`); continue; }
      if(list){ out.push(`<ul>${list.join("")}</ul>`); list = null; }
      if(raw.trim()) out.push(`<p>${bold(raw)}</p>`);
    }
    if(list) out.push(`<ul>${list.join("")}</ul>`);
    return out.join("");
  }
  async function ensureMe(){
    if(meAsked) return me; meAsked = true;
    try{ const u = await window.claude?.use?.("user"); me = u ? await u.id() : null; }catch(e){ me = null; }
    return me;
  }
  const threadPath = () => "data/users/" + me;
  const onYear = () => YEAR_VIEWS.includes(state.view) || state.view === "tools" || (state.view === "rules" && state.rulesScope === "year");
  const chatYear = () => state.yearId && onYear() && data.years.some(y => y.id === state.yearId) ? state.yearId : null;

  // The client on screen when no plan year is open: its page, or its rules.
  const homeClient = () => state.clientId && (state.view === "client" || (state.view === "rules" && state.rulesScope === "client")) && data.clients.some(c => c.id === state.clientId) ? state.clientId : null;
  // Why the screen can't move right now, or "".
  function unsaved(){
    const g = state.view === "review" ? "This review isn't saved yet." : state.view === "upload" && job && !job.error ? "An extraction is still running." : Census.guard() || Rules.guard() || Bench.guard() || Contracts.guard() || Studio.guard() || OE.guard();
    return g ? g.split(".")[0] + "." : "";
  }

  /* ---------- chats ---------- */
  const chatsPath = () => threadPath() + "/lists/chats";
  const LAST = "benefits-chat-last";
  const remember = id => { try{ id ? localStorage.setItem(LAST, id) : localStorage.removeItem(LAST); }catch(e){} };
  const chatOf = id => chats.find(c => c.id === id) || null;
  const listed = () => [...chats].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  const plainChat = c => ({title:c.title, auto:!!c.auto, createdAt:c.createdAt || 0, updatedAt:c.updatedAt || 0});
  function short(text, n){
    const t = String(text || "").replace(/\*\*/g, "").replace(/\s+/g, " ").trim();
    if(t.length <= n) return t;
    const cut = t.slice(0, n), sp = cut.lastIndexOf(" ");
    return (sp > n * .6 ? cut.slice(0, sp) : cut).replace(/[\s,.;:]+$/, "") + "…";
  }
  async function saveChat(c){
    if(!db || !me){ c.local = true; return; }
    try{ await db.doc(chatsPath() + "/" + c.id).set(plainChat(c)); delete c.local; }catch(e){ c.local = true; }
  }
  // Loads the list once the workspace is ready, and reopens the chat this person had open last.
  async function startIndex(){
    if(indexOn || dbState === "loading") return;
    indexOn = true;
    await ensureMe();
    if(!db || !me){ chatsLoaded = true; threadErr = "Chats can't be saved in this view, so they last until you leave the page."; draw(); renderNav(); return; }
    await adoptEarlier();
    let first = true;
    db.collection(chatsPath()).onSnapshot(snap => {
      const saved = snap.docs.map(d => Object.assign(clone(d.data()), {id:d.id})).filter(c => c.title);
      // A chat started a moment ago may not be in this answer yet.
      chats = [...saved, ...chats.filter(c => !saved.some(x => x.id === c.id) && (c.local || now() - (c.updatedAt || 0) < 15000) && !c.gone)];
      chatsLoaded = true;
      if(first){
        first = false;
        let last = null; try{ last = localStorage.getItem(LAST); }catch(e){}
        if(!curId && !busy && last && chatOf(last)) openChat(last, true);
      }
      else if(curId && !chatOf(curId) && !busy) newChat(true);
      head(); renderNav();
    }, () => { chatsLoaded = true; threadErr = "Your earlier chats could not be loaded. New messages last until you leave the page."; draw(); renderNav(); });
  }
  // Messages from before chats had names were kept per plan year: each of those becomes a chat named after it.
  async function adoptEarlier(){
    const mark = threadPath() + "/lists/state/adopted";
    try{
      if((await db.doc(mark).get()).exists) return;
      const snap = await db.collection(threadPath()).get(), by = new Map();
      for(const d of snap.docs){ const m = d.data(); if(m.role && !m.chatId){ const k = m.yearId || "other"; if(!by.has(k)) by.set(k, []); by.get(k).push([d.id, clone(m)]); } }
      for(const [k, list] of by){
        const y = data.years.find(x => x.id === k), c = y && data.clients.find(x => x.id === y.clientId), id = "year_" + k, times = list.map(x => x[1].createdAt || 0);
        await db.doc(chatsPath() + "/" + id).set({title:y ? `${c ? c.name + ", " : ""}${yearLabel(y)}` : "Earlier chat", auto:false, createdAt:Math.min(...times), updatedAt:Math.max(...times)});
        for(const [mid, m] of list) await db.doc(threadPath() + "/" + mid).set(Object.assign(m, {chatId:id}));
      }
      if(!(snap.metadata && snap.metadata.fromCache)) await db.doc(mark).set({at:now()});
    }catch(e){}
  }
  function openChat(id, quiet){
    if(id === curId){ if(!quiet){ setDrawer(false); setOpen(true); } return; }
    if(unsub){ unsub(); unsub = null; }
    if(curId) seen.set(curId, msgs);
    curId = id; renaming = null; msgs = seen.get(id) || []; remember(id);
    threadLoaded = seen.has(id); threadErr = "";
    if(db && me && !(chatOf(id) || {}).local) follow(id); else threadLoaded = true;
    if(!quiet){ setDrawer(false); setOpen(true); }
    head(); draw(true); renderNav();
  }
  function follow(id){
    const timer = setTimeout(() => { if(!threadLoaded && curId === id){ threadErr = "This chat is taking a while to load."; draw(); } }, 10000);
    unsub = db.collection(threadPath()).where("chatId", "==", id).onSnapshot(snap => {
      clearTimeout(timer);
      if(curId !== id) return;
      const saved = snap.docs.map(d => Object.assign(clone(d.data()), {id:d.id})).filter(m => m.role);
      // Keep this visit's copies: they hold details (undo for a draft) the stored message can't.
      const mine = new Map(msgs.map(m => [m.id, m]));
      msgs = [...saved.map(m => mine.get(m.id) || m), ...msgs.filter(m => (m.local || now() - (m.at || 0) < 15000) && !saved.some(x => x.id === m.id))].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
      threadLoaded = true; threadErr = "";
      draw();
    }, () => { clearTimeout(timer); if(curId !== id) return; threadLoaded = true; threadErr = "The earlier messages could not be loaded. New ones last until you leave the page."; draw(); });
  }
  function newChat(quiet){
    if(unsub){ unsub(); unsub = null; }
    if(curId) seen.set(curId, msgs);
    curId = null; renaming = null; msgs = []; threadLoaded = true; remember(null);
    if(me && db) threadErr = "";
    if(!quiet){ setDrawer(false); setOpen(true); }
    head(); draw(true); renderNav();
    if(!quiet) $("chatInput").focus();
  }
  // The chat a message goes to, made on the first one and named after it until Claude suggests a better name.
  async function chatFor(text){
    let c = curId && chatOf(curId);
    if(c){ c.updatedAt = now(); await saveChat(c); }
    else {
      c = {id:curId || "chat_" + uid(), title:short(text, 44) || (attached.length ? short(files.get(attached[0]).name, 44) : "New chat"), auto:true, createdAt:now(), updatedAt:now()};
      chats.push(c); curId = c.id; remember(c.id);
      await saveChat(c);
      if(!c.local && !unsub && curId === c.id) follow(c.id);
    }
    head(); renderNav();
    return c;
  }
  async function suggestName(id, sample){
    if(!(chatOf(id) || {}).auto) return;
    const own = id === curId ? msgs : seen.get(id) || [], said = own.slice(0, 4).map(m => `${m.role === "user" ? "Person" : "Assistant"}: ${short(m.text || (m.files || []).map(f => f.name).join(", "), 400)}`).join("\n");
    try{
      const res = await sample(`Name this chat from an employee benefits workspace so the person can find it later. Reply with only the name: 2 to 6 plain words, sentence case, no quotes, no full stop. Include the client and plan year if they are mentioned.\n\n${said}`, {modelTier:"quick"});
      const t = short(String(res.text || "").split("\n")[0].replace(/^["'\s]+|["'.\s]+$/g, ""), 60);
      const c = chatOf(id); if(!t || !c || !c.auto) return;   // deleted or renamed in the meantime
      c.title = t; c.auto = false; await saveChat(c); head(); renderNav();
    }catch(e){}
  }
  async function rename(id, title){
    const c = chatOf(id), t = String(title || "").replace(/\s+/g, " ").trim().slice(0, 80);
    renaming = null;
    if(c && t && t !== c.title){ c.title = t; c.auto = false; await saveChat(c); }
    head(); renderNav();
  }
  function startRename(id, where){
    if(!chatOf(id)) return;
    renaming = {id, where};
    if(where === "head") head(); else renderNav();
    const el = document.querySelector(where === "head" ? "#cpTitle input" : "#navBody .chatname input");
    if(el){ el.focus(); el.select(); }
  }
  function askDelete(id, opener){
    const c = chatOf(id); if(!c) return;
    $("delDlg")?.remove();
    const dlg = document.createElement("dialog");
    dlg.id = "delDlg"; dlg.className = "dlg"; dlg.setAttribute("aria-labelledby", "delTitle");
    dlg.innerHTML = `<form method="dialog"><h2 id="delTitle">Delete this chat?</h2><p>“${esc(c.title)}” and its messages will be deleted. Plans, censuses and other work saved from it stay.</p><p><b>This can't be undone.</b></p>
      <p class="dlg-err" id="delErr" role="alert" hidden></p><div class="dlg-acts"><button type="button" class="btn" id="delNo" autofocus>Cancel</button><button type="button" class="btn danger solid" id="delYes">Delete chat</button></div></form>`;
    document.body.appendChild(dlg);
    const close = () => { dlg.close(); dlg.remove(); if(opener && document.body.contains(opener)) opener.focus(); };
    dlg.addEventListener("cancel", e => { e.preventDefault(); close(); });
    dlg.addEventListener("click", e => { if(e.target === dlg) close(); });
    dlg.querySelector("#delNo").onclick = close;
    dlg.querySelector("#delYes").onclick = async ev => {
      const b = ev.currentTarget; b.disabled = true; b.textContent = "Deleting…";
      try{ await dropChat(id); close(); }
      catch(e){ const err = dlg.querySelector("#delErr"); err.textContent = "The chat could not be deleted. Try again."; err.hidden = false; b.disabled = false; b.textContent = "Try again"; }
    };
    dlg.showModal();
  }
  async function dropChat(id){
    const c = chatOf(id); if(!c) return;
    if(pending && pending.chatId === id && ctl) ctl.abort();
    if(db && me){
      const snap = await db.collection(threadPath()).where("chatId", "==", id).get();
      for(const d of snap.docs) await db.doc(threadPath() + "/" + d.id).delete();
      await db.doc(chatsPath() + "/" + id).delete();
    }
    c.gone = true; chats = chats.filter(x => x.id !== id); seen.delete(id);
    if(curId === id){ curId = null; msgs = []; newChat(true); }
    renderNav();
  }
  // The Chats list in the sidebar, under Tools.
  function nav(){
    const all = listed(), some = showAll ? all : all.slice(0, 8), opened = document.body.classList.contains("chat-open");
    if(curId && !some.some(c => c.id === curId) && chatOf(curId)) some.push(chatOf(curId));
    const item = c => renaming && renaming.where === "nav" && renaming.id === c.id
      ? `<li>${nameForm(c)}</li>`
      : `<li><div class="node n-chat${c.id === curId && opened ? " here" : ""}"><button type="button" class="nlink" data-act="chat-open" data-id="${esc(c.id)}" title="${esc(c.title)}"${c.id === curId && opened ? ` aria-current="true"` : ""}><span class="nl">${esc(c.title)}</span>${pending && pending.chatId === c.id ? `<span class="n-busy" title="Claude is working"></span>` : ""}</button>
          <button type="button" class="trash pencil" data-act="chat-rename" data-id="${esc(c.id)}" aria-label="Rename ${esc(c.title)}" title="Rename">${PENCIL}</button>
          <button type="button" class="trash" data-act="chat-delete" data-id="${esc(c.id)}" aria-label="Delete ${esc(c.title)}" title="Delete chat">${TRASH}</button></div></li>`;
    return `<div class="navtools navchats"><span class="grouplab" id="ch-lab">Chats</span>
      <button type="button" class="navadd" data-act="chat-new">${PLUS}<span>New chat</span></button>
      ${all.length ? `<ul role="list" aria-labelledby="ch-lab">${some.map(item).join("")}</ul>` : `<p class="navnote">${chatsLoaded ? "Your chats are listed here. Only you see them." : "Loading your chats…"}</p>`}
      ${all.length > 8 ? `<button type="button" class="navadd" data-act="chat-more"><span>${showAll ? "Show fewer" : `Show all ${all.length} chats`}</span></button>` : ""}</div>`;
  }
  const PENCIL = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20l1-4.5L16.5 4a2.1 2.1 0 0 1 3 0l.5.5a2.1 2.1 0 0 1 0 3L8.500 19z"/></svg>`;
  const nameForm = c => `<form class="chatname" data-form="chatname" data-id="${esc(c.id)}"><input class="field" value="${esc(c.title)}" maxlength="80" autocomplete="off" aria-label="Chat name"></form>`;
  function head(){
    const el = $("cpTitle"); if(!el) return;
    const c = curId && chatOf(curId);
    if(renaming && renaming.where === "head"){ if(!el.querySelector("input")) el.innerHTML = nameForm(c); return; }
    el.innerHTML = c ? `<button type="button" class="cp-name" data-act="chat-rename-head" title="Rename">${esc(c.title)}</button>` : `<b>New chat</b>`;
    const nb = $("chatNew"); if(nb) nb.disabled = !curId;
  }
  async function saveMsg(m){
    m.id = m.id || uid();
    if(!chatOf(m.chatId)) return;   // the chat was deleted while Claude was still working
    const list = m.chatId === curId ? msgs : seen.get(m.chatId);
    if(list){ const i = list.findIndex(x => x.id === m.id); if(i >= 0) list[i] = m; else list.push(m); }
    m.at = now();   // saved here a moment ago, so a slower answer from the workspace doesn't drop it
    if(!db || !me){ m.local = true; return; }
    let doc = clone(Object.assign({}, m, {local:undefined, id:undefined, at:undefined}));
    // Undo details can be large; past the document limit they stay in this visit only.
    if(JSON.stringify(doc).length > MAX_DOC) for(const c of doc.cards || []) delete c.ops;
    try{ await db.doc(threadPath() + "/" + m.id).set(doc); }
    catch(e){ m.local = true; }
  }

  /* ---------- what the chat is acting on: saved data, or the draft on screen ---------- */
  const draftOf = cx => state.view === "review" && state.draft && state.yearId === cx.yearId ? state.draft : null;
  function ctxPlans(cx){
    const d = draftOf(cx);
    if(!d) return [...plansFor(cx.yearId), ...Marketing.optionsInYear(cx.yearId)];
    for(const p of d.plans) if(!p.id) p.id = "draft_" + uid().slice(0, 6).toLowerCase();
    return d.plans;
  }
  const ctxLayout = (cx, cov) => { const d = draftOf(cx); return d ? draftLayout(d, cov || "medical") : layoutFor(cx.yearId, cov); };
  const covArg = v => { const r = lower(v); const c = r && COVERAGES.find(x => x.id === r || lower(x.name) === r); if(v && !c) throw new Error(`"${v}" is not a coverage. Use one of: ${COVERAGES.map(x => x.id).join(", ")}.`); return c ? c.id : null; };
  const onCov = () => currentCov();
  function savedOnly(cx, what){
    if(draftOf(cx)) throw new Error(`${what} works on saved plans, and there is an unsaved draft on the review screen. Ask the person to save or discard it first.`);
  }

  /* ---------- writing, with undo ---------- */
  function current(path){
    const [coll, id] = path.split("/");
    const list = coll === "plans" ? data.plans : coll === "layouts" ? data.layouts : coll === "censuses" ? data.censuses : coll === "contribs" ? data.contribs : coll === "clients" ? data.clients : coll === "ctrules" ? data.ctrules : null;
    const hit = list && list.find(x => x.id === id);
    return hit ? clone(hit) : null;
  }
  function local(path, value){
    const [coll, id] = path.split("/");
    const list = coll === "plans" ? data.plans : coll === "layouts" ? data.layouts : coll === "censuses" ? data.censuses : coll === "contribs" ? data.contribs : coll === "clients" ? data.clients : coll === "ctrules" ? data.ctrules : null;
    if(!list) return;
    const i = list.findIndex(x => x.id === id);
    if(value == null){ if(i >= 0) list.splice(i, 1); }
    else {
      const v = coll === "plans" ? heldPlan(id, value) : Object.assign({}, value, {id});
      if(i >= 0) list[i] = v; else list.push(v);
    }
    clearTimeout(touchTimer); touchTimer = setTimeout(refresh, 0);
  }
  const begin = (cx, label) => ({cx, label, ops:[], items:[], marks:[]});
  /* Undo puts back only what the change wrote, and only where that still holds, so anything changed since stays. For that, a change to a saved plan notes
     what it wrote (`grid`: the changed parts, with null for what it took away) and the PDF the plan came from (`pdf`). A layout change notes the layout's time (`at`).
     Changes saved with a chat before this was noted go back to the whole old copy. */
  const pdfOf = p => [p.sourceFile || "", p.pdfAssetId || "", p.from && p.from.replaced ? "replaced" : ""].join("|");
  const NUMS = ["rates","enroll","vols"], PRICED = ["planType","tierCount","rateUnit","censusPlan"];   // these belong to the plan's coverage
  const either = (x, y) => [...new Set([...Object.keys(x || {}), ...Object.keys(y || {})])];
  const colNames = p => Object.fromEntries(p.columns.map(x => [x.id, x.name]));
  function written(a, b){
    const out = {}, cell = e => JSON.stringify(e || blankEntry());
    const diff = (x = {}, y = {}) => { const d = {}; for(const k of either(x, y)) if(x[k] !== y[k]) d[k] = y[k] ?? null; return d; };
    if(covOf(a) !== covOf(b)) out.coverage = covOf(b);
    for(const f of ["planName","carrier",...PRICED]) if(a[f] !== b[f]) out[f] = b[f] ?? null;
    for(const [f, d] of [...NUMS.map(f => [f, diff(a[f], b[f])]), ["columns", diff(colNames(a), colNames(b))]]) if(Object.keys(d).length) out[f] = d;
    for(const r of either(a.benefits, b.benefits)){
      const x = a.benefits[r] || {}, y = b.benefits[r] || {};
      for(const k of either(x, y)) if(cell(x[k]) !== cell(y[k])){ const rows = out.benefits || (out.benefits = {}); (rows[r] || (rows[r] = {}))[k] = y[k] || null; }
    }
    return out;
  }
  // The plan as it is now, with what the change wrote put back. null when none of it still holds.
  function putBack(op, cur){
    if(!cur) return null;
    const was = op.before, w = op.grid, out = clone(cur), moved = "coverage" in w, text = e => (e && e.value) || ""; let did = false, unchecked = false;
    const holds = (x, y) => (x ?? null) === (y ?? null), set = (o, k, v) => { if(v == null) delete o[k]; else o[k] = clone(v); did = true; };
    for(const f of ["planName","carrier"]) if(f in w && holds(cur[f], w[f])) set(out, f, was[f]);
    if(covOf(cur) === (moved ? w.coverage : covOf(was))){
      if(moved){   // another coverage has other rates, so all of them go back together
        set(out, "coverage", was.coverage); unchecked = true;
        for(const f of [...PRICED, ...NUMS]) set(out, f, was[f]);
      } else {
        for(const f of PRICED) if(f in w && holds(cur[f], w[f])) set(out, f, was[f]);
        for(const f of NUMS) for(const k in w[f] || {}) if(holds((cur[f] || {})[k], w[f][k])) set(out[f] || (out[f] = {}), k, (was[f] || {})[k]);
      }
      const wrote = (r, k) => ((w.benefits || {})[r] || {})[k];
      for(const id in w.columns || {}){
        const at = was.columns.findIndex(x => x.id === id), col = out.columns.find(x => x.id === id);
        if(w.columns[id] === null){ if(!col){ out.columns.splice(at, 0, clone(was.columns[at])); did = true; } }
        else if(!col || col.name !== w.columns[id]) continue;
        else if(at >= 0){ col.name = was.columns[at].name; did = true; }
        else if(out.columns.length > 1 && Object.keys(cur.benefits).every(r => text(cur.benefits[r][id]) === text(wrote(r, id)))){ dropColumn(out, id); did = true; }   // one filled in since stays
      }
      for(const r in w.benefits || {}) for(const k in w.benefits[r]){
        if(!out.columns.some(x => x.id === k) || text((cur.benefits[r] || {})[k]) !== text(wrote(r, k))) continue;
        set(out.benefits[r] || (out.benefits[r] = {}), k, (was.benefits[r] || {})[k] || blankEntry()); unchecked = true;
      }
    }
    if(!did) return null;
    if(was.legacyRows && !out.legacyRows) out.legacyRows = clone(was.legacyRows);
    if(unchecked && out.from && was.from && !was.from.checked) out.from.checked = false;   // whoever checked it since saw other values
    return planDoc(out);
  }
  function oldCopy(was, cur){ const out = clone(was); if(out.from && cur && cur.from) out.from.checked = cur.from.checked; return out; }
  const docAt = async path => (await db.doc(path).get()).data() || null;
  async function savedPlan(path){ const v = await docAt(path); return v ? Object.assign(cleanPlan(clone(v)), {id:v.id, clientId:v.clientId, yearId:v.yearId, createdAt:v.createdAt, updatedAt:v.updatedAt}) : null; }
  // Looks at every record before anything is put back, so an undo that has to be refused changes nothing.
  async function mayUndo(ops){
    const last = new Map(), years = new Set();
    for(const op of ops){
      if(op.draft){
        if(saves.has(op.draft)) throw new Error("The plans on screen are being saved right now. Try again in a moment.");
        const p = op.kind === "plan" && op.draft.plans.find(x => x.id === op.id), no = p && fixedCoverage(p, covOf(op.before)); if(no) throw new Error(no);
      }
      else {
        if(op.before && op.before.yearId) years.add(op.before.yearId);
        if(op.at || (op.before && op.path.startsWith("plans/"))) last.set(op.path, op);
      }
    }
    for(const id of years) if(!(await yearDoc(id))) throw new Error("That plan year was deleted.");
    for(const [path, op] of last){
      if(op.at){
        const L = await docAt(path);
        if(L ? L.updatedAt !== op.at : op.before) throw new Error(`The ${covLower(covOf(L || op.before))} rows were changed after this, so undoing it would lose those changes. Nothing was changed.`);
        continue;
      }
      const p = await savedPlan(path); if(!p) continue;
      if(op.pdf !== undefined ? pdfOf(p) !== op.pdf : !(p.from && p.from.replaced) !== !(op.before.from && op.before.from.replaced)) throw new Error(`${p.planName || "That plan"} was updated from a PDF after this change, so undoing it would bring the old benefits back. Nothing was changed.`);
    }
  }
  async function put(u, path, value, saved){
    const d = saved ? null : draftOf(u.cx),   // saved: goes to the shared workspace even if another file just opened a draft. It lists the records created so far
      [coll, id] = path.split("/");
    if(d && saves.has(d)) throw new Error("The plans on screen are being saved right now. Try again in a moment.");
    if(d && coll === "plans"){
      const i = d.plans.findIndex(p => p.id === id);
      if(i < 0) throw new Error("That plan is not in the draft on screen.");
      const next = keepDraft(alignPlan(Object.assign(cleanPlan(value), {id}), draftLayout(d, covOf(value))), d.plans[i]);
      u.ops.push({draft:d, kind:"plan", id, before:clone(d.plans[i])});
      d.plans[i] = next;
      viewReview(); return;
    }
    if(d && coll === "layouts"){
      const cov = covOf(value);
      u.ops.push({draft:d, kind:"layout", cov, before:clone(draftLayout(d, cov))});
      d.layouts[cov] = cleanLayout(value); d.dirty.add(cov);
      for(const p of plansOfCov(d.plans, cov)) alignPlan(p, d.layouts[cov]);
      viewReview(); return;
    }
    if(!db) throw new Error("The shared workspace is not available in this view.");
    const before = current(path);
    u.ops.push(Object.assign({path, before}, coll === "layouts" ? {at:value.updatedAt} : coll === "plans" && before ? {pdf:pdfOf(value), grid:written(before, value)} : {}));
    if(saved && !before){ if(coll === "layouts") await noteLayout(saved, id); else saved.push(path); }
    const send = () => db.doc(path).set(clone(value));
    await (coll === "plans" ? planWrite(id, null, send) : send());
    local(path, value);
  }
  async function del(u, path){
    if(!db) throw new Error("The shared workspace is not available in this view.");
    u.ops.push({path, before:current(path)});
    await db.doc(path).delete();
    local(path, null);
  }
  function changeCard(u, target){
    const id = uid(), inDraft = u.ops.some(o => o.draft);
    undos.set(id, u.ops);
    for(const sel of u.marks) fresh.set(sel, now() + FRESH_MS);
    clearTimeout(freshTimer);
    freshTimer = setTimeout(() => { document.querySelectorAll(".flash").forEach(el => el.classList.remove("flash")); paint(); }, FRESH_MS + 100);
    // A draft is a live object on screen, so its undo steps stay in this visit and are not stored with the message.
    return {type:"changes", undoId:id, label:u.label, items:u.items.slice(0, 30), more:Math.max(0, u.items.length - 30), ops:inDraft ? undefined : u.ops, inDraft, target:inDraft ? undefined : target};
  }
  async function undo(msgId, ci){
    const m = msgs.find(x => x.id === msgId), c = m && m.cards && m.cards[ci];
    if(!c || c.undone) return;
    const ops = c.ops || undos.get(c.undoId);
    if(!ops){ notice(c.inDraft ? "That draft is no longer open, so this can't be undone here." : "This change can no longer be undone from here. Ask Claude to change it back."); return; }
    try{
      await mayUndo(ops);
      let did = false;
      for(const op of [...ops].reverse()){
        if(op.draft){
          if(state.draft !== op.draft || state.view !== "review") throw new Error("The draft it was made in is no longer open.");
          if(op.kind === "layout"){ op.draft.layouts[op.cov] = op.before; op.draft.dirty.add(op.cov); for(const p of plansOfCov(op.draft.plans, op.cov)) alignPlan(p, op.before); }
          else { const i = op.draft.plans.findIndex(p => p.id === op.id); if(i >= 0) op.draft.plans[i] = keepDraft(op.before, op.draft.plans[i]); }
          viewReview();
        }
        else if(op.before == null){ await db.doc(op.path).delete(); local(op.path, null); }
        else {
          const plan = op.path.startsWith("plans/"), back = async () => {
            let before = op.before;
            if(plan){ const cur = await savedPlan(op.path); before = op.grid ? putBack(op, cur) : oldCopy(before, cur); }
            if(before){ await db.doc(op.path).set(before); local(op.path, before); }
            return !!before;
          };
          if(!(await (plan ? planWrite(op.path.slice(6), null, back) : back()))) continue;
        }
        did = true;
      }
      if(!did) throw new Error("What it changed has been changed again since, so there was nothing to put back.");
      c.undone = true;
      await saveMsg(m);
      notice(""); draw();
    }catch(e){ notice("That could not be undone. " + ((e && e.message) || ""), true); }
  }

  /* ---------- showing results on the screen ---------- */
  function paint(){
    ctxLine();
    const t = now();
    for(const [sel, end] of fresh){
      if(end < t){ fresh.delete(sel); continue; }
      try{ document.querySelectorAll(sel).forEach(el => el.classList.add("flash")); }catch(e){}
    }
  }
  const idSel = id => "#" + CSS.escape(id);
  function markCell(u, planId, rowKey, colId){
    const d = draftOf(u.cx);
    u.marks.push(d ? idSel(`p${d.plans.findIndex(p => p.id === planId)}-${rowKey}-${colId}`) : `[data-cell="${planId}|${rowKey}|${colId}"]`);
  }
  // The screen can move only when the person has nothing unsaved on it.
  function canReveal(cx){
    if(!cx.yearId) return !unsaved();
    return state.yearId === cx.yearId && (state.view === "year" || state.view === "yearhome" || (state.view === "upload" && !job) || (state.view.startsWith("census-") && !Census.guard()) || state.view === "tools") && !Bench.guard() && !Contracts.guard() && !Studio.guard() && !OE.guard();
  }
  function reveal(cx, o){
    if(!o || !canReveal(cx) || (!cx.yearId && o.section !== "contracts")) return false;
    if(state.view.startsWith("census-")) Census.reset();
    if(o.censusId){
      if(!(data.censuses || []).some(c => c.id === o.censusId)) return false;
      Census.click("cx-open", {dataset:{id:o.censusId}}); return true;
    }
    if(o.doc){ OE.reset(); return OE.open(o.doc); }
    if(o.section === "guides" || o.section === "decks") OE.reset();
    if(o.section === "contracts"){ Contracts.reset(); go({view:"tools", tool:"contracts", ctrId:o.contract || null, ctrTab:"summary", ctrRoot:o.contractRules ? "rules" : "list", draft:null}); setTimeout(paint, 90); return true; }
    const patch = {view:"year", section:o.section || "summaries", draft:null};
    if(o.cov) patch.cov = o.cov;
    const mk = patch.section === "marketing", tabKey = mk ? "mkTab" : "planTab";
    if(o.tab) patch[tabKey] = o.tab;
    if(o.group) patch.mkGroup = o.group;
    if(o.scenario) patch.ctScenario = o.scenario;
    if(state.view === "year" && state.section === patch.section && (!o.tab || state[tabKey] === o.tab) && (!o.cov || state.cov === o.cov) && (!o.group || state.mkGroup === o.group) && (!o.scenario || state.ctScenario === o.scenario)) viewYearBody(); else go(patch);
    setTimeout(() => {
      paint();
      const el = (o.premium && $("pmBlock")) || document.querySelector("#app .flash");
      if(el) el.scrollIntoView({block:o.premium ? "start" : "center", behavior:"smooth"});
    }, 90);
    return true;
  }
  function finish(cx, u, target, sink){
    (sink || cx.cards).push(changeCard(u, cx.yearId || (target && target.section === "contracts") ? target : undefined));
    if(draftOf(cx)) setTimeout(() => { paint(); const el = document.querySelector("#app .flash"); if(el) el.scrollIntoView({block:"center", behavior:"smooth"}); }, 60);
    else reveal(cx, target);
  }
  const tabOf = p => catOf(p);
  // Where a plan lives on screen: its coverage and type tab, in Marketing for proposed plans.
  const spot = p => p.role === "option" ? {section:"marketing", cov:covOf(p), tab:catOf(p), group:p.groupId} : {section:"summaries", cov:covOf(p), tab:catOf(p)};

  /* ---------- finding things Claude names ---------- */
  function findPlan(cx, ref){
    const plans = cx.currentOnly ? plansFor(cx.yearId) : ctxPlans(cx), r = lower(ref);
    const p = plans.find(x => x.id === ref) || plans.find(x => lower(x.planName) === r) || plans.filter(x => r && lower(x.planName).includes(r)).sort((a, b) => a.planName.length - b.planName.length)[0];
    if(!p) throw new Error(`No plan matches "${ref}". Plans: ${plans.map(x => x.planName || x.id).join(", ") || "none"}.`);
    return p;
  }
  function findRow(L, ref){
    const rows = layoutRows(L), r = lower(ref);
    let hit = rows.find(x => x.key === ref) || rows.find(x => lower(secLabel(x.section) + ": " + x.label) === r || lower(secLabel(x.section) + " " + x.label) === r);
    if(!hit){ const by = rows.filter(x => lower(x.label) === r); if(by.length === 1) hit = by[0]; else if(by.length > 1) throw new Error(`"${ref}" is in more than one section; use its row_id.`); }
    if(!hit) throw new Error(`No row matches "${ref}". Use a row_id from the layout.`);
    return hit;
  }
  function findCol(p, ref){
    const r = lower(ref);
    const alias = /^(in|inn|in network|in-network)$/.test(r) ? "inn" : /^(out|oon|out of network|out-of-network)$/.test(r) ? "oon" : null;
    const c = p.columns.find(x => x.id === ref || x.id === alias) || p.columns.find(x => lower(colLabel(x)) === r);
    if(!c) throw new Error(`"${p.planName}" has no column "${ref}". Its columns: ${p.columns.map(colLabel).join(", ")}.`);
    return c;
  }
  const planDoc = p => Object.assign(cleanPlan(p), {id:p.id, clientId:p.clientId, yearId:p.yearId, createdAt:p.createdAt, updatedAt:now()});
  const yearName = cx => yearLabel(data.years.find(y => y.id === cx.yearId));
  function pickCensus(cx, id){
    const list = (data.censuses || []).filter(c => c.yearId === cx.yearId).sort((x, y) => (y.createdAt || 0) - (x.createdAt || 0));
    const c = id ? list.find(x => x.id === id) : list[0];
    if(!c) throw new Error("No census is saved for this year.");
    return c;
  }

  /* ---------- jobs that may outlast a tool call ---------- */
  function job_(cx, label, fn){
    const sink = [], LATE = {};
    const run = (async () => fn(sink))();
    const late = new Promise(r => setTimeout(() => r(LATE), TOOL_WAIT));
    return Promise.race([run, late]).then(out => {
      if(out !== LATE){ cx.cards.push(...sink); return out; }
      run.then(res => postLate(cx, label, sink, res), err => postLate(cx, label, sink, null, err));
      return {status:"still_running", note:`${label} is taking longer than usual. It keeps running and will post its result in this chat when it's done. Tell the person.`};
    }, err => { cx.cards.push(...sink); throw err; });
  }
  async function postLate(cx, label, sink, res, err){
    const text = err ? `${label} didn't finish: ${(err && err.message) || "something went wrong"}.` : `${label} finished.` + (res && res.questions ? " I have a few questions before I clean it." : "");
    await saveMsg({role:"assistant", chatId:cx.chatId, yearId:cx.yearId, clientId:cx.clientId, text, cards:sink, createdAt:now()});
    draw();
  }

  /* ---------- tools ---------- */
  const S = (props, required) => ({type:"object", properties:props, required:required || []});
  const str = d => ({type:"string", description:d});
  const TOOLS = [
    {name:"open_plan_year", description:"Open a client's plan year so the other tools work on it, and get its workspace JSON back. Call it by itself, before any other tool, when no plan year is open or the request is about a different one. look_only:true returns the JSON without moving the screen, for answering a question or comparing; the tools that change things still work on the open one. create:true adds the client or plan year if it isn't there; use it only when the person asked for a new one or agreed to it. Leave out plan_year for the client's only one, or to add just a client.",
      inputSchema:S({client:str("Client name"), plan_year:str("Plan year as listed, such as 2027"), look_only:{type:"boolean"}, create:{type:"boolean"}}, ["client"]),
      run:(cx, a) => openYear(cx, a)},
    {name:"ask_plan_year", description:"Show buttons for picking a client and plan year, when a request needs one and it isn't clear which. Ask in one short sentence with it, then stop. When they pick, it opens and their request carries on. Give client when you know the client but not the year.",
      inputSchema:S({client:str("Client name, if known")}),
      run:(cx, a) => askYear(cx, a)},
    {name:"extract_benefit_summary", description:"Read one attached benefit summary PDF and extract every plan in it: medical, dental, vision, life, disability and other coverages, each sorted into its own coverage tab. The plans open on the person's review screen to check and save (they are NOT saved yet). Call once per file; for several files call it for each in the same step.",
      inputSchema:S({file_id:str("Id of an attached PDF")}, ["file_id"]),
      run:(cx, a) => job_(cx, `Extracting ${fileName(a.file_id)}`, sink => extract(cx, String(a.file_id), sink))},
    {name:"show_on_screen", description:"Switch the person's screen to part of this plan year. what: \"plans\" (side-by-side grid; optional coverage tab, and plan_type tab: HMO, PPO, EPO, POS, HDHP, Other for medical; DPPO, DHMO, Indemnity, Other for dental), \"premium\" (the enrollment and premium table under the grid), \"census\" (a saved census; newest unless census_id is given), \"contributions\" (contribution analysis; optional scenario name and coverage), \"benchmark\" (plans against the market; optional coverage), \"contracts\" (contract compare; optional comparison name, or contract_rules true for the rules list), or \"guides\" / \"presentations\" (optional document name). Use it when they ask to see something.",
      inputSchema:S({what:{type:"string", enum:["plans","premium","census","contributions","benchmark","contracts","guides","presentations"]}, document:str("Enrollment guides or presentations: name or id of a saved one"), scenario:str(""), coverage:str("Coverage id, such as dental"), plan_type:str(""), census_id:str(""), comparison:str("Contract compare: name or id of a saved comparison"), contract_rules:{type:"boolean"}}, ["what"]),
      run:(cx, a) => showOnScreen(cx, a)},
    {name:"propose_rule_change", description:"Draft a change to the team's rules files, which Claude follows in every extraction, census cleaning and chat. Use it when the person says to remember something, says how they always want something done, or corrects the same kind of thing again. Nothing is saved until the person presses Save rule on the card. scope: \"all_clients\" (house rules), \"client\" (this client, every year) or \"plan_year\" (this plan year only); pick the narrowest scope that fits what they said. section: general, summaries (benefit summaries), census, or premium (enrollment and premium). action: add (rule is the new line), replace (matches is a few words from the existing line, rule is its new wording) or remove (matches only). Write the rule as one short plain-English line, the way a person on the team would.",
      inputSchema:S({scope:{type:"string", enum:["all_clients","client","plan_year"]}, section:{type:"string", enum:["general","summaries","census","premium","marketing","benchmark","materials"]}, action:{type:"string", enum:["add","replace","remove"]}, rule:str("The rule as one plain-English line"), matches:str("For replace or remove: words from the existing rule")}, ["scope","section","action"]),
      run:(cx, a) => proposeRule(cx, a)},
    {name:"update_values", description:"Change benefit values. Each change names a plan (id or name), a row (row_id or name), a column (column_id, name, or in/out) and the new value as it should read, e.g. \"$2,000\" or \"20% after deductible\". An empty value clears the cell. Works on saved plans and on the draft on the review screen. The screen highlights what changed.",
      inputSchema:S({changes:{type:"array", items:S({plan:str("Plan id or name"), row:str("Row id or name"), column:str("Column id or name"), value:str("New value")}, ["plan","row","column","value"])}}, ["changes"]),
      run:(cx, a) => updateValues(cx, a)},
    {name:"update_plan_info", description:"Change a plan's name, carrier, coverage (moves it to another coverage tab, whose rows start empty) or plan type (medical: HMO, PPO, EPO, POS, HDHP; dental: DPPO, DHMO, Indemnity; empty for Other). Changing to HMO or EPO drops an empty out-of-network column; other types add it back. Works on saved plans and on the draft on screen.",
      inputSchema:S({plan:str("Plan id or name"), plan_name:str(""), carrier:str(""), coverage:str("Coverage id"), plan_type:str("")}, ["plan"]),
      run:(cx, a) => updatePlanInfo(cx, a)},
    {name:"edit_layout", description:"Change this year's sections and rows for one coverage, shared by every plan of that coverage. coverage is a coverage id; it defaults to the tab on screen. Operations: add_section {name}, rename_section {section, name}, remove_section {section}, move_section {section, position}, add_row {section, label}, rename_row {row, label}, remove_row {row}, move_row {row, section, position}. section and row take an id or a name; position is 1-based. New rows start empty; reextract_empty_cells fills them for saved plans.",
      inputSchema:S({coverage:str("Coverage id"), operations:{type:"array", items:S({op:str("Operation name"), section:str(""), row:str(""), name:str(""), label:str(""), position:{type:"integer"}}, ["op"])}}, ["operations"]),
      run:(cx, a) => editLayout(cx, a)},
    {name:"edit_columns", description:"Add, rename or remove a plan's network columns (In-network, Out-of-network, or others such as Tier 1). Operations: add {name}, rename {column, name}, remove {column}. A plan keeps at least one column.",
      inputSchema:S({plan:str("Plan id or name"), operations:{type:"array", items:S({op:str("add, rename or remove"), column:str(""), name:str("")}, ["op"])}}, ["plan","operations"]),
      run:(cx, a) => editColumns(cx, a)},
    {name:"reextract_empty_cells", description:"Fill a saved plan's empty cells (new rows or columns, values not found before) from its stored PDF or an attached PDF. Never overwrites values or hand edits. First adds any rows the team's rules ask for.",
      inputSchema:S({plan:str("Plan id or name"), file_id:str("Optional attached PDF to use instead of the stored one")}, ["plan"]),
      run:(cx, a) => job_(cx, `Re-extracting ${String(a.plan)}`, sink => reextract(cx, a, sink))},
    {name:"remove_plans", description:"Remove saved plans from this year. Can be undone from the chat.",
      inputSchema:S({plans:{type:"array", items:{type:"string"}}}, ["plans"]),
      run:(cx, a) => removePlans(cx, a)},
    {name:"set_premium_inputs", description:"Set a saved plan's monthly rates, rate structure (4, 3 or 2 tiers), typed enrollment counts, or which census plan supplies its counts. Tiers: EE (employee only), ES (+spouse), EC (+children), E1 (+one, 3-tier), FAM (family). 4-tier uses EE ES EC FAM, 3-tier EE E1 FAM, 2-tier EE FAM. null in enrollment goes back to the census count. census_plan: \"auto\" (match by name), \"none\", or a census plan name. Coverages priced by volume (life, add, std, ltd: key flat), age band (vlife, critical: keys b0 for under 25, b25, b30, b35, b40, b45, b50, b55, b60, b65, b70, b75, child) or head count (eap: key flat) take rates and volumes with those keys instead of tiers; rate_unit is what the rate is per ($1,000 for life, 10 or 100 for std, 100 for ltd). Returns the plan's premium.",
      inputSchema:S({plan:str("Plan id or name"), rate_structure:{type:"integer", enum:[4,3,2]}, rates:{type:"object", description:"Monthly rate per tier, e.g. {\"EE\": 512.4}"}, enrollment:{type:"object", description:"Typed counts per tier, e.g. {\"EE\": 12}"}, census_plan:str(""), volumes:{type:"object", description:"Covered volume in dollars per key (employees for eap), e.g. {\"flat\": 4500000} or {\"b30\": 250000}"}, rate_unit:{type:"integer"}}, ["plan"]),
      run:(cx, a) => setPremium(cx, a)},
    {name:"set_contributions", description:"Set up or change a contribution scenario: how the employer and employees split each current plan's premium. scenario is its name; with create true a new one is made, copying contributions from copy_from (a scenario name) and priced with price_with_group (a Marketing group name) when given. Each entry in plans names a current plan and any of: method for tier-priced coverages (split: employee_percent and dependent_percent; tier: tiers holds the employer's percent per tier; flat: tiers holds the employer's dollars per tier; base: base_plan, the employer pays the same dollars as that plan; ee: tiers holds the employee's monthly dollars per tier), percent for coverages priced by volume, age band or head count, priced_as (a proposed plan's name, or \"current\"), and enrollment (people per tier in this scenario only; null goes back). Tiers: EE, ES, EC, E1, FAM. Returns the totals.",
      inputSchema:S({scenario:str("Scenario name"), create:{type:"boolean"}, copy_from:str(""), price_with_group:str(""), plans:{type:"array", items:S({plan:str("Current plan id or name"), method:{type:"string", enum:["split","tier","flat","base","ee"]}, employee_percent:{type:"number"}, dependent_percent:{type:"number"}, percent:{type:"number"}, tiers:{type:"object"}, base_plan:str(""), priced_as:str(""), enrollment:{type:"object"}}, ["plan"])}}, ["scenario"]),
      run:(cx, a) => setContributions(cx, a)},
    {name:"set_client_profile", description:"Save the client's state (two-letter code), employee count and industry, which pick the peer group for benchmarking in every plan year. industry is one of: agri, mfg, constr, util, whole, fin, retail, prof, other. Leave out what the person didn't say.",
      inputSchema:S({state:str(""), employees:{type:"integer"}, industry:{type:"string", enum:MARKET.INDUSTRIES.map(i => i[0])}}),
      run:async (cx, a) => {
        const c = data.clients.find(x => x.id === cx.clientId); if(!c) throw new Error("The client is not loaded.");
        const p = Object.assign({}, c.profile || {}), u = begin(cx, "Updated the client's profile"), st = String(a.state || "").toUpperCase();
        if(st){ if(!MARKET.STATE_NAME[st] || st === "US") throw new Error(`"${a.state}" is not a state code.`); if(p.state !== st){ p.state = st; u.items.push({what:"State", to:MARKET.STATE_NAME[st]}); } }
        if(a.employees > 0 && p.employees !== Math.round(a.employees)){ p.employees = Math.round(a.employees); u.items.push({what:"Employees", to:String(p.employees)}); }
        const ind = MARKET.INDUSTRIES.find(i => i[0] === a.industry); if(ind && p.industry !== ind[0]){ p.industry = ind[0]; u.items.push({what:"Industry", to:ind[1]}); }
        if(!u.items.length) return {changed:0};
        await put(u, "clients/" + c.id, Object.assign(clone(c), {profile:p})); finish(cx, u, {section:"benchmark"}); return {changed:u.items.length, profile:p}; }},
    {name:"set_contract_rule", description:"Add a rule to Contract compare, change one, or turn one on or off. Rules say what a contract should have and what to flag; Claude checks them on every contract compared from then on. To change an existing rule give its current name in \"rule\".",
      inputSchema:S({rule:str("Current name of the rule to change; leave out to add one"), name:str("Short name"), text:str("What the contract should say, and what to flag, in one or two plain sentences"), coverages:{type:"array", items:{type:"string"}, description:"Coverage ids it applies to; empty for every contract"}, on:{type:"boolean"}, this_client_only:{type:"boolean", description:"New rules only"}}),
      run:async (cx, a) => {
        const all = Contracts.rulesFor(cx.clientId), r = a.rule ? all.find(x => lower(x.name) === lower(a.rule)) : null; if(a.rule && !r) throw new Error(`No rule is called "${a.rule}". Rules: ${all.map(x => x.name).join("; ")}.`);
        if(!r && (!a.name || !a.text)) throw new Error("A new rule needs a name and text.");
        if(!r && a.this_client_only && !cx.clientId) throw new Error("No client is open. Open the client's plan year first, or leave out this_client_only.");
        const n = r ? clone(r) : {id:uid(), covs:[], clientId:a.this_client_only ? cx.clientId : null}; if(a.name) n.name = String(a.name).trim().slice(0, 80); if(a.text) n.text = String(a.text).trim().slice(0, 600);
        if(Array.isArray(a.coverages)){ const bad = a.coverages.filter(c => !COV[c]); if(bad.length) throw new Error(`Not a coverage id: ${bad.join(", ")}.`); n.covs = a.coverages; } if(typeof a.on === "boolean") n.off = !a.on;
        const u = begin(cx, r ? "Changed a contract rule" : "Added a contract rule"); u.items.push({what:n.name, to:n.off ? "Off" : n.text}); await put(u, "ctrules/" + n.id, Contracts.ruleDoc(n)); finish(cx, u, {section:"contracts", contractRules:true}); return {saved:n.name}; }},
    {name:"edit_document", description:"Change the enrollment guide or presentation open on screen (open_document in the JSON). Operations, in order: set_page {page, content}: replace any of title, sub, note, blocks, notes; set_text {page, path, text}: one piece, path like title, blocks.0.text, blocks.1.items.2.title or blocks.0.rows.3.cells.1; add_page {after, content}; remove_page {page}; move_page {page, position}; hide_page {page}; show_page {page}; set_design {design}; rename {name}. page is an id or number. When sending blocks send all of the page's blocks, keeping each {\"type\":\"data\",\"id\"} where its table goes.",
      inputSchema:S({operations:{type:"array", items:{type:"object", properties:{op:{type:"string"}, page:{type:"string"}, after:{type:"string"}, position:{type:"integer"}, path:{type:"string"}, text:{type:"string"}, design:{type:"string"}, name:{type:"string"}, content:{type:"object", properties:{title:{type:"string"}, sub:{type:"string"}, note:{type:"string"}, notes:{type:"string"}, blocks:{type:"array", items:{type:"object"}}}}}, required:["op"]}}}, ["operations"]),
      run:async (cx, a) => { const r = OE.chatEdit(a.operations); if(r.done.length) cx.cards.push({type:"note", text:`${r.done.slice(0, 8).map((d, i) => i ? d : d.charAt(0).toUpperCase() + d.slice(1)).join("; ")}${r.done.length > 8 ? ` and ${r.done.length - 8} more` : ""}. Use Undo above the page to take it back.`}); return r; }},
    {name:"clean_census", description:"Clean an attached census (Excel, CSV or PDF; pass every file of one census together) into member-level and subscriber-level lists with enrollment counts by plan and tier, save it, and open it on screen. May return questions instead: ask them, then call again with the same file_ids and the answers. instructions holds extra requests such as \"leave out COBRA\".",
      inputSchema:S({file_ids:{type:"array", items:{type:"string"}}, answers:{type:"array", items:S({question:str(""), answer:str("")})}, instructions:str(""), name:str("Name for the saved census")}, ["file_ids"]),
      run:(cx, a) => job_(cx, "Cleaning the census", sink => cleanCensus(cx, a, sink))},
    {name:"export_excel", description:"Put a Download Excel button in the chat. what: \"benefit_summaries\" (side by side with enrollment and premium formulas, one sheet per coverage and plan type), \"contributions\" (scenario comparison and one sheet per scenario) or \"census\" (counts, subscribers and members).",
      inputSchema:S({what:{type:"string", enum:["benefit_summaries","contributions","census"]}, census_id:str("")}, ["what"]),
      run:(cx, a) => exportCard(cx, a)},
    {name:"get_renewal_steps", description:"List open renewal steps with due dates, soonest first, across every client. Use it for what someone has to do, what's late, or what's left for a client. my_renewal_steps in the JSON already answers this for the person themselves; call this for anyone else, for one client, or when that list is cut short. whose: \"me\", \"everyone\", a role (Producer, Account manager, Benefit analyst, Account associate) or a team member's name.",
      inputSchema:S({whose:str("me, everyone, a role or a name"), client:str("Client name, to see only that client")}, ["whose"]),
      run:(cx, a) => Renewals.steps(a.whose, a.client)},
    {name:"get_plan_details", description:"Read one plan in full: every value with the page number and quoted text it came from. Use it to answer where a value came from.",
      inputSchema:S({plan:str("Plan id or name")}, ["plan"]),
      run:(cx, a) => {
        const tries = [cx, ...(cx.looked || []).map(id => ({yearId:id, clientId:(data.years.find(y => y.id === id) || {}).clientId, cards:cx.cards}))].filter(x => x.yearId);
        let err; for(const t of tries){ try{ return planDetails(t, a); }catch(e){ err = err || e; } }
        throw err; }}
  ];
  /* ---------- which client and plan year ---------- */
  const yearsOf = cid => data.years.filter(y => y.clientId === cid).sort((a, b) => yearLabel(b).localeCompare(yearLabel(a), undefined, {numeric:true}));
  const names = list => list.length ? list.slice(0, 40).join(", ") + (list.length > 40 ? ` and ${list.length - 40} more` : "") : "none";
  function matchOne(list, nameOf, ref){
    const r = lower(ref), exact = list.filter(x => lower(nameOf(x)) === r);
    if(exact.length === 1) return exact;
    return r ? list.filter(x => lower(nameOf(x)).includes(r)) : [];
  }
  function clientNamed(ref){
    const hit = matchOne(data.clients, c => c.name, ref);
    if(hit.length === 1) return hit[0];
    throw new Error(hit.length ? `"${ref}" could be ${names(hit.map(c => c.name))}. Ask which one.` : `No client is called "${ref}". Clients: ${names(data.clients.map(c => c.name))}. If it's a new client, ask before adding it.`);
  }
  function yearNamed(c, ref){
    const ys = yearsOf(c.id);
    if(!ref){
      if(ys.length === 1) return ys[0];
      throw new Error(ys.length ? `${c.name} has more than one plan year: ${names(ys.map(yearLabel))}. Call ask_plan_year with this client.` : `${c.name} has no plan years yet. Ask which one to add.`);
    }
    const hit = matchOne(ys, yearLabel, ref);
    if(hit.length === 1) return hit[0];
    throw new Error(hit.length ? `"${ref}" could be ${names(hit.map(yearLabel))}. Ask which one.` : `${c.name} has no plan year "${ref}". Plan years: ${names(ys.map(yearLabel))}. If it's a new one, ask before adding it.`);
  }
  async function openYear(cx, a){
    if(!loaded.clients || !loaded.years) throw new Error("Clients and plan years are still loading. Ask the person to try again in a moment.");
    const clean = (v, n) => String(v || "").replace(/\s+/g, " ").trim().slice(0, n), cname = clean(a.client, 120), yname = clean(a.plan_year, 40), made = [];
    if(!cname) throw new Error("Say which client.");
    let c = a.create ? data.clients.find(x => lower(x.name) === lower(cname)) : clientNamed(cname);
    let y = !c ? null : a.create ? (yname ? yearsOf(c.id).find(x => sameYear(yearLabel(x), yname)) : null) : yearNamed(c, yname);
    if(a.look_only){
      if(!y) throw new Error("There is nothing to look at: that client or plan year isn't there yet.");
      (cx.looked = cx.looked || []).push(y.id);
      return pack({yearId:y.id, clientId:c.id, looking:true}, 30000);
    }
    const here = y && state.yearId === y.id && onYear(), stop = here ? "" : unsaved();
    if(stop) throw new Error(`The screen can't move yet. ${stop} Ask the person to save or discard it first. look_only still works for questions.`);
    if(a.create){
      const add = async (path, doc, list) => { if(!db) throw new Error("The shared workspace is not available in this view."); await db.doc(path + doc.id).set(doc); if(!list.some(x => x.id === doc.id)) list.push(doc); };
      if(!c){ c = {id:uid(), name:cname, createdAt:now()}; await add("clients/", c, data.clients); made.push(`client ${cname}`); }
      if(!y && yname){ y = {id:uid(), clientId:c.id, year:yname, createdAt:now()}; await add("years/", y, data.years); made.push(`plan year ${yname}${made.length ? "" : " for " + c.name}`); }
      if(made.length) cx.cards.push({type:"note", text:`Added ${made.join(" and ")}.`});
    }
    if(!y){
      leaveScreens(); cx.yearId = null; cx.clientId = c.id;
      go({view:"client", clientId:c.id, yearId:null, draft:null});
      return {added:made, client:c.name, plan_years:yearsOf(c.id).map(yearLabel), note:"The client's page is open, with no plan year. Ask which plan year to add if the request needs one."};
    }
    workOn(cx, y);
    return pack(cx, 30000, {added:made.length ? made : undefined});
  }
  function leaveScreens(){ Census.reset(); Rules.leave(); Bench.reset(); Contracts.reset(); Studio.reset(); OE.reset(); }
  function showYear(y){
    if(state.yearId === y.id && onYear()) return;
    leaveScreens(); notice("");
    go({view:"yearhome", clientId:y.clientId, yearId:y.id, draft:null});
  }
  function workOn(cx, y){ cx.yearId = y.id; cx.clientId = y.clientId; showYear(y); }
  function askYear(cx, a){
    if(!loaded.clients || !loaded.years) throw new Error("Clients and plan years are still loading. Ask the person to try again in a moment.");
    const c = a.client ? clientNamed(a.client) : cx.clientId && !cx.yearId ? data.clients.find(x => x.id === cx.clientId) : null;
    if(c && !yearsOf(c.id).length) throw new Error(`${c.name} has no plan years yet. Ask which one to add.`);
    if(!data.years.length) throw new Error(data.clients.length ? "No client has a plan year yet. Ask which client, and which plan year to add." : "There are no clients yet. Ask for the client's name and the plan year to add.");
    cx.cards.push({type:"pickyear", clientId:c ? c.id : null});
    return {status:"shown", note:"The person sees buttons to pick from. Ask which one in a short sentence and stop; don't list the choices."};
  }
  async function pickYear(msgId, yearId){
    if(busy) return;
    const y = data.years.find(x => x.id === yearId), c = y && data.clients.find(x => x.id === y.clientId);
    if(!y || !c){ notice("That plan year is no longer here."); return; }
    const stop = !(state.yearId === y.id && onYear()) && unsaved();
    if(stop){ notice(stop + " Save or discard it first, then pick the plan year."); return; }
    showYear(y);
    await send(`${c.name}, ${yearLabel(y)}`);
  }
  // Which clients and plan years there are, and what each holds.
  function directory(full){
    const cl = [...data.clients].sort((a, b) => a.name.localeCompare(b.name));
    return cl.slice(0, 300).map(c => ({client:c.name, plan_years:yearsOf(c.id).map(y => !full ? yearLabel(y) : {plan_year:yearLabel(y),
      current_plans:plansFor(y.id).map(p => `${p.planName} (${covName(covOf(p))}${p.planType ? " " + p.planType : ""}${StartYear.unchecked(p) ? ", c" + StartYear.forChat(p).slice(1) : ""})`), proposed_plans:Marketing.optionsInYear(y.id).length || undefined,
      censuses:(data.censuses || []).filter(x => x.yearId === y.id).length, contribution_scenarios:Contrib.list(y.id).length || undefined, guides_and_presentations:OE.list("guide", y.id).length + OE.list("deck", y.id).length || undefined})}));
  }

  async function proposeRule(cx, a){
    const scope = a.scope === "all_clients" ? "global" : a.scope === "client" ? "client" : "year";
    if(scope === "year" && !cx.yearId) throw new Error("No plan year is open, so this can't go in a plan year's rules. Open it first, or ask which one.");
    if(scope === "client" && !cx.clientId) throw new Error("No client is open, so this can't go in a client's rules. Open the client's plan year first, or ask which client.");
    const section = Rules.SECTIONS.some(x => x[0] === a.section) ? a.section : "general";
    const action = ["add","replace","remove"].includes(a.action) ? a.action : "add";
    const rule = String(a.rule || "").replace(/^\s*[-*•]\s*/, "").replace(/\s+/g, " ").trim();
    if(action !== "remove" && !rule) throw new Error("Give the rule's wording.");
    if(rule.length > 400) throw new Error("Keep a rule to one short line.");
    if(scope === "global" && !(await Rules.checkGlobal())) throw new Error("Only workspace editors can change the rules for all clients. Suggest the client rules instead.");
    const d = Rules.docOf(Rules.keyFor(scope, scope === "client" ? cx.clientId : cx.yearId));
    let old = "";
    if(action !== "add"){
      old = Rules.findLine(d && d.text || "", section, a.matches);
      if(!old) throw new Error(`No rule in ${Rules.TITLE[section]} for that scope matches "${a.matches || ""}". Read the rules in the workspace JSON and use words from the existing line.`);
      old = old.replace(/^\s*[-*•]\s*/, "").trim();
    }
    cx.cards.push({type:"rule", scope, clientId:cx.clientId, yearId:cx.yearId, section, action, text:rule, matches:a.matches || "", old, status:"proposed"});
    return {status:"proposed", note:"Shown to the person as a card with Save rule and Dismiss. It is not saved until they press Save rule, so say it's ready for them to save."};
  }
  const scopeName = c => c.scope === "global" ? "All clients" : c.scope === "client" ? `Client: ${(data.clients.find(x => x.id === c.clientId) || {}).name || "this client"}` : `Plan year ${yearLabel(data.years.find(x => x.id === c.yearId) || {year:""})}`;
  async function saveRule(msgId, ci){
    const m = msgs.find(x => x.id === msgId), c = m && m.cards && m.cards[ci];
    if(!c || c.status !== "proposed") return;
    try{
      await Rules.applyChange({scope:c.scope, clientId:c.clientId, yearId:c.yearId, section:c.section, action:c.action, text:c.text, matches:c.old || c.matches});
      c.status = "saved"; notice("");
    }catch(e){ notice("The rule could not be saved. " + ((e && e.message) || ""), true); return; }
    await saveMsg(m); draw();
  }
  async function dismissRule(msgId, ci){
    const m = msgs.find(x => x.id === msgId), c = m && m.cards && m.cards[ci];
    if(!c || c.status !== "proposed") return;
    c.status = "dismissed"; await saveMsg(m); draw();
  }
  function fileName(id){ const f = files.get(String(id)); return f ? f.name : "the file"; }
  function needFile(id){
    const f = files.get(String(id));
    if(!f) throw new Error(`File ${id} is not attached in this visit. Ask the person to attach it again.`);
    return f;
  }

  async function extract(cx, fileId, sink){
    const f = needFile(fileId);
    if(!isPdf(f.file)) throw new Error(`${f.name} is not a PDF. Benefit summaries must be PDFs.`);
    if(draftOf(cx) && draftOf(cx).editId) throw new Error("The person is editing a saved plan on screen. Ask them to save or cancel that first.");
    const doc = await docFor(f.file);
    // A PDF attached while on Marketing belongs to the group on screen, even if the person moves on before it finishes.
    const mkGroup = state.yearId === cx.yearId && state.section === "marketing" && (state.view === "year" || state.view === "upload") ? state.mkGroup : null;
    const {plans, failed, rowOps, rowErr} = await extractPlans(doc, f.name, cov => ctxLayout(cx, cov), null, cx.yearId);
    if(!plans.length) throw new Error(`No benefit plans were found in ${f.name}.`);
    let ruleSaid = [];
    let assetId = null;
    try{ const assets = await window.claude?.use?.("assets"); if(assets){ const r = await assets.upload(f.file); assetId = r.id; assetFiles.set(r.id, f.file); } }catch(e){}
    if(assetId) for(const p of plans) p.pdfAssetId = assetId;
    const brief = () => plans.map(p => ({plan_id:p.id, coverage:covOf(p), name:p.planName, carrier:p.carrier, plan_type:p.planType || "Other", columns:p.columns.map(colLabel),
      filled:Object.values(p.benefits).reduce((n, r) => n + Object.values(r).filter(e => e.value).length, 0)}));
    const base = {file:f.name, pages_read:doc.pages, pages_total:doc.total, coverages_whose_details_failed:failed.length ? failed : undefined, rules_rows_check:rowErr ? "Failed. The rows the rules ask for may be missing." : undefined};

    // Normal path: onto the review screen, as a new draft or added to the one already open.
    if(saves.has(draftOf(cx))) await saves.get(draftOf(cx));   // plans added to a draft that is being saved would be lost with it
    const d = draftOf(cx);
    if(d ? !d.editId : state.yearId === cx.yearId && (state.view === "year" || state.view === "yearhome" || (state.view === "upload" && !job))){
      for(const p of plans){ p.id = "draft_" + uid().slice(0, 6).toLowerCase(); p.fromPdf = true; }
      if(d){
        // Reading the same file again replaces its plans in the draft, unless someone already edited them by hand.
        for(const p of plans){ const at = d.plans.findIndex(x => !plans.includes(x) && x.sourceFile === p.sourceFile && covOf(x) === covOf(p) && lower(x.planName) === lower(p.planName) && !Object.values(x.benefits).some(r => Object.values(r).some(e => e.edited))); if(at >= 0) d.plans[at] = keepDraft(p, d.plans[at]); else d.plans.push(p); }
        ruleSaid = landRuleRows(d, rowOps, plans); for(const p of plans) alignPlan(p, draftLayout(d, covOf(p))); if(!d.sourceFile) d.sourceFile = f.name; viewReview(); }
      else { openDraft({sourceFile:f.name, plans, ruleRows:rowOps}); ruleSaid = state.draft.ruleSaid; if(!assetId) draftFile = f.file; viewReview(); }
      const dd = state.draft;
      for(const p of plans) fresh.set(idSel(`p${dd.plans.indexOf(p)}-planName`), now() + FRESH_MS);
      setTimeout(paint, 60);
      sink.push({type:"note", text:`${plural(plans.length, "plan")} from ${f.name} ${plans.length === 1 ? "is" : "are"} on the review screen. Check the values against their sources, then save.${ruleSaid.length ? ` From your rules: ${ruleSaid.join("; ")}.` : ""}`});
      return Object.assign(base, {saved:false, rows_changed_by_rules:ruleSaid, on_review_screen:true, note:"Not saved yet. The person checks the plans on the review screen and presses the save button there. You can still change the draft with update_values, update_plan_info, edit_layout and edit_columns.", plans:brief()});
    }
    // The person moved elsewhere while this ran: save the plans so the work isn't lost; they can undo.
    const u = begin(cx, `Added ${plural(plans.length, "plan")} from ${f.name}`), made = [];
    const intoGroup = mkGroup && (data.mkgroups || []).some(g => g.id === mkGroup);
    const t = now();
    try{
      for(const cov of new Set(plans.map(covOf))){
        const L = clone(layoutFor(cx.yearId, cov)), mine = plansOfCov(plans, cov), r = applyRuleRows(L, rowOps.filter(o => o.cov === cov), k => plansOfCov(data.plans.filter(p => p.yearId === cx.yearId), cov).some(p => rowHasValue(p, k)));
        await yearStill(cx.yearId, made);
        moveKeys(mine, r.keys); for(const p of mine) alignPlan(p, L); ruleSaid.push(...r.said);
        if(r.said.length || !data.layouts.some(l => l.id === layoutId(cx.yearId, cov))) await putLayout(u, cx, cov, L, made);
      }
      for(const t of ruleSaid) u.items.push({what:"From your rules", to:t});
      for(const [i, p] of plans.entries()){
        Object.assign(p, {id:uid(), clientId:cx.clientId, yearId:cx.yearId, createdAt:t + i, updatedAt:t});
        if(intoGroup) Object.assign(p, {role:"option", groupId:mkGroup});
        await yearStill(cx.yearId, made);
        await put(u, "plans/" + p.id, planDoc(p), made);
        u.items.push({what:`${p.planName || "Untitled plan"}${p.carrier ? ", " + p.carrier : ""}`, to:[covName(covOf(p)), p.planType].filter(Boolean).join(", ")});
        u.marks.push(`[data-planhead="${p.id}"]`);
      }
    } finally{ await yearStill(cx.yearId, made); }   // a year deleted meanwhile takes the records created here with it
    finish(cx, u, spot(plans[0]), sink);
    const old = intoGroup ? null : StartYear.mayRepeat(cx.yearId, plans);
    if(old) sink.push({type:"note", text:old.text + " Compare them, and remove the ones you don't need."});
    return Object.assign(base, {saved:true, rows_changed_by_rules:ruleSaid, copied_plans_still_here:old ? old.names : undefined, note:"The person was not on this plan year's screen, so the plans were saved directly. They can undo from the chat." + (old ? ` ${old.text} Nothing was replaced. Tell the person, and ask which copied plans to remove.` : ""), plans:brief()});
  }
  function putLayout(u, cx, cov, L, saved){
    const id = layoutId(cx.yearId, cov), doc = {id, yearId:cx.yearId, clientId:cx.clientId, sections:cleanLayout(L).sections, updatedAt:now()};
    if(cov !== "medical") doc.coverage = cov;
    return put(u, "layouts/" + id, doc, saved);
  }
  function showOnScreen(cx, a){
    const what = String(a.what || "plans");
    let target, label;
    if(what === "guides" || what === "presentations"){
      const all = OE.list(what === "guides" ? "guide" : "deck", cx.yearId), d = a.document ? all.find(x => x.id === a.document || lower(x.name) === lower(a.document)) || all.find(x => lower(x.name).includes(lower(a.document))) : null;
      if(a.document && !d) throw new Error(`Nothing saved is called "${a.document}". Saved: ${all.map(x => x.name).join(", ") || "none"}.`);
      target = {section:what === "guides" ? "guides" : "decks", doc:d ? d.id : null}; label = d ? d.name : what === "guides" ? "Enrollment guides" : "Enrollment presentations";
    }
    else if(what === "contracts"){
      const all = Contracts.list(), d = a.comparison ? all.find(x => x.id === a.comparison || lower(x.name) === lower(a.comparison)) : null;
      if(a.comparison && !d) throw new Error(`No comparison is called "${a.comparison}". Comparisons: ${all.map(x => x.name).join(", ") || "none"}.`);
      target = {section:"contracts", contract:d ? d.id : null, contractRules:!!a.contract_rules}; label = d ? `Contract compare: ${d.name}` : "Contract compare";
    }
    else if(what === "benchmark"){ target = {section:"benchmark", cov:covArg(a.coverage) || undefined}; label = "Benchmarking"; }
    else if(what === "contributions"){
      const all = Contrib.list(cx.yearId), sc = a.scenario ? all.find(s => lower(s.name) === lower(a.scenario)) : null;
      if(a.scenario && !sc) throw new Error(`No scenario is called "${a.scenario}". Scenarios: ${all.map(s => s.name).join(", ") || "none"}.`);
      target = {section:"contributions", cov:covArg(a.coverage) || undefined, scenario:sc ? sc.id : undefined}; label = `Contribution analysis${sc ? ": " + sc.name : ""}`;
    }
    else if(what === "census"){ const c = pickCensus(cx, a.census_id); target = {censusId:c.id}; label = `Census: ${c.name || "Census"}`; }
    else {
      const all = plansFor(cx.yearId);
      if(!all.length) throw new Error("No plans are saved for this year.");
      const asked = covArg(a.coverage), cov = asked || (all.some(p => covOf(p) === onCov()) ? onCov() : covOf(all[0])), plans = plansOfCov(all, cov);
      if(!plans.length) throw new Error(`No ${covLower(cov)} plans are saved. Coverages with plans: ${[...new Set(all.map(p => covLower(covOf(p))))].join(", ")}.`);
      const tab = a.plan_type && COV[cov].types.length ? (lower(a.plan_type) === "other" ? "Other" : typeCat(cov, a.plan_type)) : null;
      if(tab && !plans.some(p => tabOf(p) === tab)) throw new Error(`No ${tab} plans are saved. Plan types saved: ${[...new Set(plans.map(tabOf))].join(", ")}.`);
      target = {section:"summaries", cov, tab:tab || undefined, premium:what === "premium"};
      label = what === "premium" ? `${covName(cov)} premium` : `${covName(cov)}${tab ? " " + tab : ""} plans side by side`;
    }
    const shown = reveal(cx, target);
    cx.cards.push({type:"link", target, label});
    return shown ? {shown:true} : {shown:false, note:"The screen was not switched because the person has unsaved work on it or is on another plan year. A button to open it is in the chat."};
  }
  async function updateValues(cx, a){
    const byPlan = new Map(), errors = [], u = begin(cx, "");
    const cells = [];
    for(const ch of Array.isArray(a.changes) ? a.changes.slice(0, 200) : []){
      try{
        const p0 = findPlan(cx, String(ch.plan));
        const p = byPlan.get(p0.id) || clone(p0); byPlan.set(p0.id, p);
        const r = findRow(ctxLayout(cx, covOf(p)), String(ch.row)), c = findCol(p, String(ch.column));
        if(!p.benefits[r.key]){ const found = entryRow(p, r); p.benefits[r.key] = found ? clone(found) : {}; }
        const before = p.benefits[r.key][c.id] || {value:"", page:null, quote:""}, value = String(ch.value ?? "").trim().slice(0, 200);
        if(before.value === value) continue;
        p.benefits[r.key][c.id] = Object.assign({}, before, {value, edited:true, orig:before.orig !== undefined ? before.orig : before.value});
        u.items.push({what:`${p.planName}, ${secLabel(r.section)} ${r.label}, ${colLabel(c)}`, from:before.value || "blank", to:value || "blank"});
        cells.push([p.id, r.key, c.id]);
      }catch(e){ errors.push(e.message); }
    }
    if(!u.items.length) return {changed:0, errors};
    u.label = `Changed ${plural(u.items.length, "value")}`;
    for(const p of byPlan.values()) await put(u, "plans/" + p.id, planDoc(p));
    for(const c of cells) markCell(u, ...c);
    finish(cx, u, spot([...byPlan.values()][0]));
    return {changed:u.items.length, errors, in_draft:!!draftOf(cx)};
  }
  async function updatePlanInfo(cx, a){
    const p = clone(findPlan(cx, String(a.plan))), u = begin(cx, "");
    const set = (field, label, v) => { if(v === undefined || v === null) return; v = String(v).trim(); if(p[field] === v) return; u.items.push({what:`${p.planName}, ${label}`, from:p[field] || "blank", to:v || "blank"}); p[field] = v; };
    set("planName", "plan name", a.plan_name); set("carrier", "carrier", a.carrier);
    const cov = covArg(a.coverage);
    if(cov && cov !== covOf(p)){ u.items.push({what:`${p.planName}, coverage`, from:covName(covOf(p)), to:covName(cov)}); changeCoverage(p, cov, ctxLayout(cx, cov)); if(!draftOf(cx)){ p.rates = {}; p.enroll = {}; p.vols = {}; delete p.censusPlan; } }
    if(a.plan_type !== undefined && a.plan_type !== null){
      const type = normType(covOf(p), a.plan_type);
      if(type !== p.planType){ u.items.push({what:`${p.planName}, plan type`, from:p.planType || "Other", to:type || "Other"}); p.planType = type; alignPlan(p, ctxLayout(cx, covOf(p))); applyTypeColumns(p); }
    }
    if(!u.items.length) return {changed:0};
    u.label = `Updated ${p.planName}`;
    await put(u, "plans/" + p.id, planDoc(p));
    const d = draftOf(cx);
    u.marks.push(d ? idSel(`p${d.plans.findIndex(x => x.id === p.id)}-planName`) : `[data-planhead="${p.id}"]`);
    finish(cx, u, spot(p));
    return {changed:u.items.length, plan_type:p.planType || "Other", columns:p.columns.map(colLabel)};
  }
  async function editLayout(cx, a){
    const d = draftOf(cx), cov = covArg(a.coverage) || (d && d.plans.length && !d.plans.some(p => covOf(p) === onCov()) ? covOf(d.plans[0]) : onCov());
    const L = clone(ctxLayout(cx, cov)), errors = [], u = begin(cx, `Changed the ${yearName(cx)} ${covLower(cov)} layout`);
    const sec = ref => { const r = lower(ref); const s = L.sections.find(x => x.id === ref) || L.sections.find(x => lower(secLabel(x)) === r); if(!s) throw new Error(`No section "${ref}".`); return s; };
    const row = ref => { const hit = findRow(L, ref); return {s:L.sections.find(x => x.rows.some(r => r.key === hit.key)), key:hit.key}; };
    const place = (arr, item, pos) => { const i = Number.isInteger(pos) && pos >= 1 ? Math.min(pos - 1, arr.length) : arr.length; arr.splice(i, 0, item); };
    const markRow = k => u.marks.push(d ? `input[data-row="${k}"]` : `[data-rowlab="${k}"]`), markSec = k => u.marks.push(d ? `input[data-section="${k}"]` : `[data-seclab="${k}"]`);
    for(const op of Array.isArray(a.operations) ? a.operations.slice(0, 60) : []){
      try{
        const o = String(op.op || ""), text = String(op.name || op.label || "").trim();
        if(o === "add_section"){ const s = {id:newKey("s"), name:text, rows:[]}; place(L.sections, s, op.position); u.items.push({what:"Section added", to:secLabel(s)}); markSec(s.id); }
        else if(o === "rename_section"){ const s = sec(op.section); u.items.push({what:"Section renamed", from:secLabel(s), to:text}); s.name = text; markSec(s.id); }
        else if(o === "remove_section"){ const s = sec(op.section); L.sections = L.sections.filter(x => x !== s); u.items.push({what:"Section removed", from:`${secLabel(s)}${s.rows.length ? " and " + plural(s.rows.length, "row") : ""}`}); }
        else if(o === "move_section"){ const s = sec(op.section); L.sections = L.sections.filter(x => x !== s); place(L.sections, s, op.position); u.items.push({what:"Section moved", to:`${secLabel(s)} to position ${L.sections.indexOf(s) + 1}`}); markSec(s.id); }
        else if(o === "add_row"){ const s = sec(op.section); const r = {key:newKey("r"), label:String(op.label || op.name || "").trim()}; place(s.rows, r, op.position); u.items.push({what:`Row added to ${secLabel(s)}`, to:r.label || "Untitled"}); markRow(r.key); }
        else if(o === "rename_row"){ const {s, key} = row(op.row); const r = s.rows.find(x => x.key === key); const l = String(op.label || op.name || "").trim(); u.items.push({what:`Row renamed in ${secLabel(s)}`, from:r.label, to:l}); r.label = l; markRow(key); }
        else if(o === "remove_row"){ const {s, key} = row(op.row); const r = s.rows.find(x => x.key === key); s.rows = s.rows.filter(x => x.key !== key); u.items.push({what:`Row removed from ${secLabel(s)}`, from:r.label}); }
        else if(o === "move_row"){ const {s, key} = row(op.row); const r = s.rows.find(x => x.key === key); const to = op.section ? sec(op.section) : s; s.rows = s.rows.filter(x => x.key !== key); place(to.rows, r, op.position); u.items.push({what:"Row moved", to:`${r.label} to ${secLabel(to)}, position ${to.rows.indexOf(r) + 1}`}); markRow(key); }
        else throw new Error(`Unknown operation "${o}".`);
      }catch(e){ errors.push(e.message); }
    }
    if(!u.items.length) return {changed:0, errors};
    await putLayout(u, cx, cov, L);
    finish(cx, u, {section:state.section === "marketing" ? "marketing" : "summaries", cov});
    return {coverage:cov, changed:u.items.length, errors, in_draft:!!d, layout:L.sections.map(s => ({section_id:s.id, section:secLabel(s), rows:s.rows.map(r => ({row_id:r.key, row:rowLabel(r)}))}))};
  }
  async function editColumns(cx, a){
    const p = clone(findPlan(cx, String(a.plan))), errors = [], u = begin(cx, `Changed ${p.planName}'s columns`), touched = [];
    alignPlan(p, ctxLayout(cx, covOf(p)));
    for(const op of Array.isArray(a.operations) ? a.operations.slice(0, 20) : []){
      try{
        const o = String(op.op || "");
        if(o === "add"){ const c = newColumn(p); c.name = String(op.name || "").trim(); u.items.push({what:`${p.planName}, column added`, to:colLabel(c)}); touched.push(c.id); }
        else if(o === "rename"){ const c = findCol(p, String(op.column)); u.items.push({what:`${p.planName}, column renamed`, from:colLabel(c), to:String(op.name || "").trim()}); c.name = String(op.name || "").trim(); touched.push(c.id); }
        else if(o === "remove"){ if(p.columns.length < 2) throw new Error("A plan keeps at least one column."); const c = findCol(p, String(op.column)); dropColumn(p, c.id); u.items.push({what:`${p.planName}, column removed`, from:colLabel(c)}); }
        else throw new Error(`Unknown operation "${o}".`);
      }catch(e){ errors.push(e.message); }
    }
    if(!u.items.length) return {changed:0, errors};
    await put(u, "plans/" + p.id, planDoc(p));
    const d = draftOf(cx);
    for(const c of touched) u.marks.push(d ? idSel(`p${d.plans.findIndex(x => x.id === p.id)}-col-${c}`) : `[data-col="${p.id}|${c}"]`);
    finish(cx, u, spot(p));
    return {changed:u.items.length, errors, columns:p.columns.map(c => ({column_id:c.id, name:colLabel(c)}))};
  }
  async function reextract(cx, a, sink){
    if(draftOf(cx)) throw new Error("That plan is open on the review screen. The person can press \"Re-extract empty cells\" at the bottom of the plan there.");
    const p = clone(findPlan(cx, String(a.plan))), cov = covOf(p), L = clone(layoutFor(cx.yearId, cov));
    const ops = await ruleRows(cx.yearId, [cov], () => L), said = applyRuleRows(L, ops, k => plansOfCov(data.plans.filter(x => x.yearId === cx.yearId), cov).some(x => rowHasValue(x, k))).said;
    alignPlan(p, L);
    const cells = [];
    for(const r of layoutRows(L)){ if(!r.label.trim()) continue; for(const c of p.columns){ const e = p.benefits[r.key][c.id]; if(!e.value.trim() && !e.edited) cells.push({r, c}); } }
    if(!cells.length) return {filled:0, note:"Every cell already has a value."};
    let file;
    if(a.file_id) file = needFile(a.file_id).file;
    else if(p.pdfAssetId) file = await fileForPlan(p);
    else { const f = [...files.values()].find(x => isPdf(x.file) && x.name === p.sourceFile); if(f) file = f.file; }
    if(!file) throw new Error(`No PDF is stored for ${p.planName}. Ask the person to attach it.`);
    const doc = await docFor(file);
    const result = await askClaude(doc, body => rxPrompt(p, cells, body));
    const u = begin(cx, "");
    for(const g of (result && Array.isArray(result.cells) ? result.cells : [])){
      if(!g || typeof g !== "object") continue;
      const row = p.benefits[g.row], e = row && row[g.col];
      if(!e || e.value.trim() || e.edited) continue;
      const ce = cleanEntry({value:g.value, page:g.page, quote:g.quote});
      if(!ce.value) continue;
      if(!a.file_id && StartYear.fileYear(p, "")) ce.year = StartYear.fileYear(p, "");
      row[g.col] = ce;
      const r = layoutRows(L).find(x => x.key === g.row), c = p.columns.find(x => x.id === g.col);
      u.items.push({what:`${secLabel(r.section)} ${r.label}, ${colLabel(c)}`, from:"blank", to:ce.value});
      markCell(u, p.id, g.row, g.col);
    }
    const filled = u.items.length;
    if(!filled && !said.length) return {filled:0, asked:cells.length, note:"Nothing new was found in the PDF."};
    u.label = filled ? `Filled ${plural(filled, "cell")} in ${p.planName}` : "Added rows from your rules";
    if(said.length){ await putLayout(u, cx, cov, L); for(const t of said) u.items.push({what:"From your rules", to:t}); }
    await put(u, "plans/" + p.id, planDoc(p));
    finish(cx, u, spot(p), sink);
    return {filled, asked:cells.length, rows_changed_by_rules:said};
  }
  async function removePlans(cx, a){
    savedOnly(cx, "Removing plans");
    const plans = (Array.isArray(a.plans) ? a.plans : []).map(r => findPlan(cx, String(r)));
    if(!plans.length) throw new Error("Name the plans to remove.");
    const u = begin(cx, `Removed ${plural(plans.length, "plan")}`);
    u.items = plans.map(p => ({what:p.planName || "Untitled plan", from:p.carrier || ""}));
    for(const p of plans) await del(u, "plans/" + p.id);
    finish(cx, u, {section:"summaries"});
    return {removed:plans.map(p => p.planName)};
  }
  async function setPremium(cx, a){
    savedOnly(cx, "Rates and enrollment");
    const p = clone(findPlan(cx, String(a.plan))), u = begin(cx, `Updated premium inputs for ${p.planName}`);
    const tiered = Premium.basisOf(p) === "tier", keys = Premium.keysOf(p);
    if(!tiered && (a.enrollment || a.rate_structure || a.census_plan)) throw new Error(`${covName(covOf(p))} is priced by ${COV[covOf(p)].basis === "head" ? "employee count" : "covered volume"}. Use rates and volumes with the keys: ${keys.join(", ")}.`);
    if(tiered && a.volumes) throw new Error(`${covName(covOf(p))} is priced by tier. Use rates and enrollment.`);
    p.vols = p.vols || {};
    if(!tiered && a.rate_unit && +a.rate_unit !== p.rateUnit){
      const units = COV[covOf(p)].units || [COV[covOf(p)].unit];
      if(!units.includes(+a.rate_unit)) throw new Error(`rate_unit for ${covLower(covOf(p))} can be ${units.join(" or ")}.`);
      u.items.push({what:`${p.planName}, rate is per`, from:Premium.per(p.rateUnit), to:Premium.per(+a.rate_unit)}); p.rateUnit = +a.rate_unit; u.marks.push(idSel(`pm-${p.id}-rateUnit`));
    }
    const NAME = {EE:"employee only", ES:"employee + spouse", EC:"employee + child(ren)", E1:"employee + one", FAM:"family"};
    if([2, 3, 4].includes(+a.rate_structure) && +a.rate_structure !== p.tierCount){ u.items.push({what:`${p.planName}, rate structure`, from:p.tierCount + "-tier", to:+a.rate_structure + "-tier"}); p.tierCount = +a.rate_structure; u.marks.push(idSel(`pm-${p.id}-tierCount`)); }
    const nums = (o, field, int, label) => {
      if(!o || typeof o !== "object") return;
      for(const [k0, v] of Object.entries(o)){
        const k = tiered ? String(k0).toUpperCase() : String(k0).toLowerCase(); if(tiered ? !TIERS.includes(k) : !keys.includes(k)) continue;
        const n = v === null || v === "" ? null : Number(String(v).replace(/[$,\s]/g, ""));
        if(n !== null && !(isFinite(n) && n >= 0)) continue;
        const val = n === null ? null : int ? Math.round(n) : !tiered && field === "rates" ? Math.round(n * 10000) / 10000 : Math.round(n * 100) / 100, old = p[field][k] ?? null;
        if(val === old) continue;
        const blank = field === "enroll" ? "census" : "blank";
        u.items.push({what:`${p.planName}, ${label}${tiered ? ", " + NAME[k] : k === "flat" ? "" : ", " + Premium.keyName(p, k)}`, from:old == null ? blank : String(old), to:val == null ? blank : String(val)});
        if(val === null) delete p[field][k]; else p[field][k] = val;
        u.marks.push(idSel(`pm-${p.id}-${field}-${k}`));
      }
    };
    nums(a.rates, "rates", false, "monthly rate"); nums(a.enrollment, "enroll", true, "enrolled"); nums(a.volumes, "vols", Premium.basisOf(p) === "head", Premium.volName(p).toLowerCase());
    if(a.census_plan !== undefined && a.census_plan !== null){
      const v = String(a.census_plan).trim(), val = /^auto$/i.test(v) || !v ? "" : /^none$/i.test(v) ? "__none" : v;
      if((p.censusPlan || "") !== val){ u.items.push({what:`${p.planName}, census plan`, from:p.censusPlan === "__none" ? "none" : p.censusPlan || "match by name", to:val === "__none" ? "none" : val || "match by name"}); if(val) p.censusPlan = val; else delete p.censusPlan; u.marks.push(idSel(`pm-${p.id}-censusPlan`)); }
    }
    if(!u.items.length) return {changed:0};
    await put(u, "plans/" + p.id, planDoc(p));
    finish(cx, u, Object.assign(spot(p), {premium:true}));
    const f = Premium.figures(data.plans.find(x => x.id === p.id) || p, Census.latestCounts(cx.yearId, covOf(p)));
    return {changed:u.items.length, enrolled:tiered ? f.enrolled : undefined, volume:tiered ? undefined : f.volume, monthly_premium:Math.round(f.monthly * 100) / 100, annual_premium:Math.round(f.annual * 100) / 100};
  }
  async function setContributions(cx, a){
    savedOnly(cx, "Contributions");
    const name = String(a.scenario || "").trim(), all = Contrib.list(cx.yearId), byName = n => all.find(s => lower(s.name) === lower(n) || s.id === n);
    let sc = byName(name); const made = !sc;
    if(!plansFor(cx.yearId).length) throw new Error("No current plans are saved in Benefit summaries, so there is nothing to split yet.");
    if(sc && a.create) throw new Error(`A scenario called "${sc.name}" already exists. Pick another name, or leave out create to change it.`);
    if(!sc){
      if(!a.create && all.length) throw new Error(`No scenario is called "${name}". Scenarios: ${all.map(s => s.name).join(", ")}. Use create to add one.`);
      const from = a.copy_from ? byName(a.copy_from) : null, g = a.price_with_group ? Marketing.groupsFor(cx.yearId).find(x => lower(x.name) === lower(a.price_with_group)) : null;
      if(a.copy_from && !from) throw new Error(`No scenario is called "${a.copy_from}".`);
      if(a.price_with_group && !g) throw new Error(`No Marketing group is called "${a.price_with_group}".`);
      sc = Contrib.build(cx.yearId, cx.clientId, name || "Current", from && from.id, g && g.id);
    } else sc = clone(sc);
    const u = begin(cx, made ? `Added scenario ${sc.name}` : `Updated contributions in ${sc.name}`), errors = []; let cov = null;
    if(made) u.items.push({what:"Scenario added", to:sc.name});
    for(const e of Array.isArray(a.plans) ? a.plans.slice(0, 60) : []){
      try{
        const p = findPlan({yearId:cx.yearId, currentOnly:true}, String(e.plan)), next = clone(sc), items = Contrib.edit(next, p, e);
        sc = next; if(items.length){ u.items.push(...items); u.marks.push(`[data-ctslot="${p.id}"]`); cov = cov || covOf(p); }
      }catch(err){ errors.push(err.message); }
    }
    if(!u.items.length) return {changed:0, errors};
    sc.updatedAt = now();
    await put(u, "contribs/" + sc.id, sc);
    finish(cx, u, {section:"contributions", cov:cov || undefined, scenario:sc.id});
    return {changed:u.items.length, errors, scenario:Contrib.summary(cx.yearId).find(s => s.scenario === sc.name)};
  }
  async function cleanCensus(cx, a, sink){
    const E = Census.engine, ids = (Array.isArray(a.file_ids) ? a.file_ids : []).map(String);
    if(!ids.length) throw new Error("Pass the census file ids.");
    let tables = [];
    for(const id of ids){
      const f = needFile(id);
      if(!censusTables.has(id)) censusTables.set(id, await E.readFile(f.file, () => {}));
      tables.push(...censusTables.get(id));
    }
    if(!tables.length) throw new Error("Those files have no rows to read.");
    tables = tables.slice(0, E.MAX_TABLES);
    const qa = (Array.isArray(a.answers) ? a.answers : []).filter(x => x && x.question).map(x => ({q:String(x.question), a:String(x.answer || "")}));
    const sample = await window.claude?.use?.("sample");
    if(!sample) throw new Error("Claude is not available in this view.");
    const final = qa.length > 0 || !!a.instructions;
    const plan = E.cleanPlan(await sample.json(E.buildPrompt(tables, qa, String(a.instructions || ""), final), {modelTier:"complex"}), tables);
    if(!plan.tables.some(t => t.use)) throw new Error("No census data was found in those files. " + (plan.summary || ""));
    if(plan.questions.length && !final){
      sink.push({type:"questions", items:plan.questions});
      return {questions:plan.questions.map(q => ({question:q.question, options:q.options})), summary:plan.summary, note:"Ask the person these questions (they see buttons), then call clean_census again with the same file_ids and their answers."};
    }
    const res = E.applyPlan(tables, plan);
    if(!res.members.length) throw new Error("The cleaning plan matched no people.");
    res.summary = plan.summary; res.notes = [...plan.notes, ...res.notes];
    res.sourceFiles = ids.map(fileName);
    const name = String(a.name || "").trim() || res.sourceFiles[0].replace(/\.[a-z0-9]+$/i, "");
    const saved = await E.persist(res, {name, clientId:cx.clientId, yearId:cx.yearId});
    const u = begin(cx, `Saved census “${name}”`);
    u.ops = saved.ops; u.items = [{what:"Subscribers", to:String(saved.meta.subscribers)}, {what:"Members", to:String(saved.meta.members)}];
    clearTimeout(touchTimer); touchTimer = setTimeout(refresh, 0);
    finish(cx, u, {censusId:saved.id}, sink);
    const counts = {};
    for(const [l, c] of Object.entries(saved.meta.counts || {})) counts[l] = {plans:c.plans.map(p => ({plan:p.name, tiers:p.tiers})), not_enrolled:c.notEnrolled};
    return {census_id:saved.id, subscribers:saved.meta.subscribers, members:saved.meta.members, stats:saved.meta.stats, counts, notes:saved.meta.notes.slice(0, 12)};
  }
  function exportCard(cx, a){
    if(a.what === "census"){ const c = pickCensus(cx, a.census_id); cx.cards.push({type:"export", what:"census", id:c.id, label:c.name}); }
    else if(a.what === "contributions"){ if(!Contrib.count(cx.yearId)) throw new Error("No contribution scenarios are saved for this year."); cx.cards.push({type:"export", what:"contributions"}); }
    else { if(!plansFor(cx.yearId).length) throw new Error("No plans are saved for this year."); cx.cards.push({type:"export", what:"benefit_summaries"}); }
    return {button_shown:true};
  }
  function planDetails(cx, a){
    const p = findPlan(cx, String(a.plan)), L = ctxLayout(cx, covOf(p)), out = {};
    for(const r of layoutRows(L)){
      const row = entryRow(p, r); if(!row) continue;
      const cells = {};
      for(const c of p.columns){ const e = row[c.id]; if(e && (e.value || e.quote)) cells[colLabel(c)] = {value:e.value, page:e.page, from_the_pdf_for:e.year, quote:(e.quote || "").slice(0, 160), edited:!!e.edited, extracted_value:e.edited ? e.orig || "" : undefined}; }
      if(Object.keys(cells).length) out[`${secLabel(r.section)}: ${rowLabel(r)}`] = cells;
    }
    return {plan_id:p.id, coverage:covOf(p), name:p.planName, carrier:p.carrier, plan_type:p.planType || undefined, source_file:p.sourceFile, not_checked_yet:StartYear.forChat(p), values:out};
  }

  /* ---------- what Claude is told each turn ---------- */
  const SECTION_NAME = {renewal:"Renewal checklist", summaries:"Benefit summaries", contributions:"Contribution analysis", census:"Census", marketing:"Marketing", benchmark:"Benchmarking", guides:"Enrollment guides", decks:"Enrollment presentations"};
  function screenInfo(cx){
    if(cx.looking || state.yearId !== cx.yearId) return {on:"another plan year"};
    if(state.view === "rules") return {on:"Rules screen for this plan year", note:Rules.guard() ? "The person has unsaved edits in this rules file. Changes you propose to it can't be saved until they save or discard those." : undefined};
    if(state.view === "tools" && state.tool === "studio") return {on:"Designer Studio, under Tools: looks for guides, presentations and marketing pieces", note:"You can't change a design from this chat; point to the box on that screen for describing or changing one."};
    if(state.view === "tools") return {on:"Contract compare, under Tools in the sidebar. It is outside this plan year; the chat still works on the client and plan year named above."};
    const d = draftOf(cx);
    if(d) return {on:d.editId ? "Edit plan screen: unsaved changes to a saved plan" : "Review extraction screen: plans not saved yet",
      note:"The plans listed below are this unsaved draft. update_values, update_plan_info, edit_layout and edit_columns change the draft on screen; the person saves with the button on screen. Other plan tools need the draft saved or discarded first." + (StartYear.saveWords(d) ? " Each plan read from the PDF has a \"Save this plan as\" choice, to replace a plan copied from an earlier year or save a new one. Only the person can make it, on screen." : "")};
    if(state.view === "yearhome") return {on:"the plan year menu (tools to pick from)"};
    if(state.view === "census-review") return {on:"Census review screen"};
    if(state.view === "census-upload") return {on:"Census upload screen"};
    if(state.view === "upload") return {on:"Benefit summary upload screen"};
    if(state.section === "renewal") return Renewals.forChat(cx.yearId);
    const o = {on:SECTION_NAME[state.section] || state.section};
    if(state.section === "contributions"){ const sc = Contrib.list(cx.yearId).find(s => s.id === state.ctScenario); if(sc) o.scenario = sc.name; o.coverage_tab = state.cov; }
    if(state.section === "marketing"){
      const g = Marketing.groupsFor(cx.yearId).find(x => x.id === state.mkGroup);
      o.coverage_tab = currentCov();
      if(g){ o.marketing_group = g.name; o.plan_type_tab = state.mkTab; o.note = "Benefit summary PDFs extracted from this screen are added to this group as proposed plans. Proposed values show green or red against the current plan of the same coverage and type."; }
    }
    if(state.section === "summaries"){
      const cov = o.coverage_tab = currentCov(), shown = plansFor(cx.yearId).filter(p => covOf(p) === cov && tabOf(p) === state.planTab);
      if(shown.length){ o.plan_type_tab = state.planTab; o.plans_on_screen = shown.map(p => p.planName); }
    }
    return o;
  }
  function homeInfo(cx){
    const c = data.clients.find(x => x.id === cx.clientId);
    return {on:state.view === "client" ? `${c ? c.name : "The client"}'s page, where its plan years are` : state.view === "rules" ? (state.rulesScope === "client" ? `Rules for ${c ? c.name : "one client"}` : "Rules for all clients")
      : state.view === "tools" ? (state.tool === "studio" ? "Designer Studio, under Tools" : "Contract compare, under Tools") : "the list of clients"};
  }
  function homeOverview(cx){
    const c = data.clients.find(x => x.id === cx.clientId);
    const o = {plan_year_open:"none", client_on_screen:c ? c.name : undefined, client_profile:c && c.profile || undefined, screen:homeInfo(cx), my_renewal_steps:Renewals.chatInfo(),
      still_loading:!loaded.clients || !loaded.years || !loaded.plans || undefined, clients:directory(true), contract_compare:Contracts.summary(null, true),
      rules_in_effect:Rules.gathered("all", null, cx.clientId).parts.map(p => ({scope:p.scope.scope === "global" ? "all_clients" : "client", text:p.text})),
      attached_files:[...files.entries()].map(([id, f]) => ({file_id:id, name:f.name, size:kb(f.size)}))};
    let s = JSON.stringify(o);
    if(s.length > 60000){ o.contract_compare.comparisons.forEach(d => { d.differences = d.differences.slice(0, 5); }); s = JSON.stringify(o); }
    if(s.length > 60000){ o.clients = directory(false); o.note = "Only names of clients and plan years are listed because there are many; use open_plan_year with look_only for what one holds."; s = JSON.stringify(o); }
    return s;
  }
  // The same JSON small enough to hand back from a tool (32 KB at most).
  function pack(cx, max, extra){
    const o = Object.assign({}, extra, JSON.parse(overview(cx))), size = () => new Blob([JSON.stringify(o)]).size;
    delete o.other_clients_and_plan_years; delete o.my_renewal_steps;
    if(cx.looking) delete o.open_document;
    const cut = [["contract_compare"], ["benchmarking"], ["census_plans_for_premium"], ["layouts_by_coverage"]];
    for(const [k] of cut) if(size() > max){ delete o[k]; o.left_out = [...(o.left_out || []), k]; }
    if(size() > max){ o.plans.forEach(p => delete p.values); o.note = "Plan values are left out here because there are many; call get_plan_details for a plan's values."; }
    if(size() > max) o.plans = o.plans.map(p => ({plan_id:p.plan_id, coverage:p.coverage, name:p.name, carrier:p.carrier, plan_type:p.plan_type, not_checked_yet:p.not_checked_yet}));
    return o;
  }
  function overview(cx){
    if(!cx.yearId) return homeOverview(cx);
    const plans = ctxPlans(cx), covs = COVERAGES.map(c => c.id).filter(id => covTabs(cx.yearId).some(c => c.id === id) || plans.some(p => covOf(p) === id));
    const Ls = Object.fromEntries(covs.map(id => [id, ctxLayout(cx, id)])), srcs = Object.fromEntries(covs.map(id => [id, Census.latestCounts(cx.yearId, id)]));
    const o = {
      client:(data.clients.find(c => c.id === cx.clientId) || {}).name, plan_year:yearName(cx), screen:screenInfo(cx), my_renewal_steps:cx.looking ? undefined : Renewals.chatInfo(),
      coverage_tabs:covs,
      layouts_by_coverage:Object.fromEntries(covs.map(id => [id, Ls[id].sections.map(s => ({section_id:s.id, section:secLabel(s), rows:s.rows.map(r => ({row_id:r.key, row:rowLabel(r)}))}))])),
      plans:plans.map(p => {
        const cov = covOf(p), L = Ls[cov], tiered = Premium.basisOf(p) === "tier", f = Premium.figures(p, srcs[cov]), values = {};
        for(const r of layoutRows(L)){ const row = entryRow(p, r); if(!row) continue; const v = {}; for(const c of p.columns) if(row[c.id] && row[c.id].value) v[c.id] = row[c.id].value; if(Object.keys(v).length) values[r.key] = v; }
        const grp = p.role === "option" && (data.mkgroups || []).find(g => g.id === p.groupId);
        if(grp) return {plan_id:p.id, coverage:cov, proposed_in_marketing_group:grp.name, name:p.planName, carrier:p.carrier, plan_type:p.planType || "Other", columns:p.columns.map(c => ({column_id:c.id, name:colLabel(c)})),
          source_file:p.sourceFile || null, monthly_rates:p.rates, values};
        if(!tiered) return {plan_id:p.id, coverage:cov, name:p.planName, carrier:p.carrier, not_checked_yet:StartYear.forChat(p), columns:p.columns.map(c => ({column_id:c.id, name:colLabel(c)})), source_file:p.sourceFile || null, pdf_stored:!!p.pdfAssetId,
          rate_is_per:Premium.basisOf(p) === "head" ? "employee" : Premium.per(p.rateUnit) + " of volume", monthly_rates:p.rates, volumes:p.vols, monthly_premium:Math.round(f.monthly * 100) / 100, values};
        return {plan_id:p.id, coverage:cov, name:p.planName, carrier:p.carrier, not_checked_yet:StartYear.forChat(p), plan_type:p.planType || "Other", columns:p.columns.map(c => ({column_id:c.id, name:colLabel(c)})),
          source_file:p.sourceFile || null, pdf_stored:!!p.pdfAssetId, rate_structure:p.tierCount + "-tier", monthly_rates:p.rates, typed_enrollment:p.enroll,
          census_plan:p.censusPlan === "__none" ? "none" : p.censusPlan || "auto", enrolled:f.enrolled, monthly_premium:Math.round(f.monthly * 100) / 100, values};
      }),
      marketing_groups:Marketing.groupsFor(cx.yearId).map(g => ({group:g.name, proposed_plans:Marketing.optionsFor(g.id).map(p => p.planName)})),
      contribution_scenarios:Contrib.summary(cx.yearId),
      benchmarking:Bench.summary(cx.yearId),
      contract_compare:Contracts.summary(cx.clientId),
      censuses:(data.censuses || []).filter(c => c.yearId === cx.yearId).map(c => ({census_id:c.id, name:c.name, subscribers:c.subscribers, members:c.members, has_counts:!!c.counts})),
      census_plans_for_premium:Object.fromEntries(covs.filter(id => srcs[id].plans.length).map(id => [id, srcs[id].plans.map(p => ({name:p.name, tiers:p.tiers}))])),
      rules_in_effect:Rules.gathered("all", cx.yearId).parts.map(p => ({scope:p.scope.scope === "global" ? "all_clients" : p.scope.scope === "client" ? "client" : "plan_year", text:p.text})),
      open_document:OE.forChat() || undefined,
      saved_materials:["guide","deck"].flatMap(t => OE.list(t, cx.yearId).map(d => ({document_id:d.id, kind:t === "deck" ? "presentation" : "guide", name:d.name, pages:d.pages.length}))),
      other_clients_and_plan_years:directory(false),
      attached_files:[...files.entries()].map(([id, f]) => ({file_id:id, name:f.name, size:kb(f.size)}))
    };
    let s = JSON.stringify(o);
    if(o.open_document && !cx.looking){ delete o.benchmarking; delete o.contract_compare; delete o.layouts_by_coverage; delete o.census_plans_for_premium; s = JSON.stringify(o); if(s.length > 150000) return s.slice(0, 150000); return s; }
    if(s.length > 60000){ delete o.other_clients_and_plan_years; s = JSON.stringify(o); }
    if(s.length > 60000 && o.benchmarking){ o.benchmarking = {client_profile:o.benchmarking.client_profile, note:"Left out for length; open Benchmarking on screen."}; s = JSON.stringify(o); }
    if(s.length > 60000 && o.contract_compare){ o.contract_compare.comparisons.forEach(d => { d.differences = d.differences.slice(0, 5); }); s = JSON.stringify(o); }
    if(s.length > 60000){ o.plans.forEach(p => delete p.values); o.note = "Plan values are left out here because there are many; call get_plan_details for a plan's values."; s = JSON.stringify(o); }
    return s;
  }
  const RULES = `You are the assistant built into a benefits workspace used at an insurance brokerage by analysts, account managers, account executives and producers. The person works in a structured screen (clients, plan years, and tools for benefit summaries, census and premium) and this chat sits beside it. The JSON names the client and plan year that are open, or says none is. "screen" in the workspace JSON says what they are looking at right now; "this plan", "these" and "here" mean what is on their screen.

How to work:
- Do what they ask with the tools. Never invent plan values, rates or counts; read them from the workspace JSON or the tools.
- Results appear on their screen, not in this chat: the screen switches to what changed and highlights it, and the chat shows a short card with Undo. So reply in a sentence or two and don't repeat values that a card or the screen already shows.
- Changes to saved data save immediately and can be undone, so make a requested change without asking first. Ask only when the request is ambiguous, for example which plan they mean.
- Which plan year: requests can come from anywhere in the workspace, so never tell the person to open a plan year first. When a request needs one and none is open, or it is about a different one, work it out from their words, this conversation, the client on screen and the clients listed in the JSON. If only one fits, call open_plan_year first, by itself, then finish the request in the same turn, attached files included. If more than one could fit, call ask_plan_year, ask in one short sentence, and stop. Never guess between several, and say which client and plan year you worked on. For a client or plan year that isn't listed, ask before adding it, unless they asked for a new one. To read another plan year for a question or a comparison, use look_only.
- One chat can cover several clients and plan years, and the person moves around between messages. The JSON is the workspace as it is now; "[Open then: …]" on an earlier message says where they were when they sent it. If what this chat has been about and what is on screen point to different plan years and their words don't settle it, ask which.
- A message that only names a client and plan year answers that question: carry on with the request they made before it.
- What someone has to do: when they ask about their tasks, to-dos, what's next or what's late, or how to get ready for renewal season, answer from my_renewal_steps, for every client at once. Start with what's late, then what's due soonest, and give the client, the step and the due date for each, as short bullets. Leave out steps due more than 60 days away unless they ask or nothing is due sooner, and say how many more there are. has_it is a role when nobody is named, so those steps belong to anyone in that role. When who is "unknown", ask what their role is in one short sentence, then call get_renewal_steps with it, and mention that picking it under My role on the Clients page makes chat remember. Never say the workspace has no tasks. Clients without a renewal date have no steps yet: name them, and say the date goes in the Renewal checklist of their plan year. After the steps you may add in a sentence what else in the workspace needs attention, such as copied plans nobody has checked. You can't tick a step, give it to someone or set a date from chat; point to the To-do list on the Clients page or the Renewal checklist. Don't mention my_renewal_steps by name.
- When no plan year is needed (what clients there are, how to do something, rules for all clients, contract rules), just answer or do it.
- Benefit summary PDFs: call extract_benefit_summary once per attached file, all in the same step. The extracted plans open on the review screen for the person to check and save; they are not saved yet. While that draft is open you can still change its values, names, sections, rows and columns with the tools.
- A census (Excel, CSV or PDF) goes to clean_census with all its files together. If it returns questions, ask them in one short message (the person sees buttons for the options) and stop. When they answer, call clean_census again with the same file_ids and the answers.
- Values read as printed in benefit summaries: "$1,500", "$30 copay", "20% after deductible", "Not covered".
- Coverages: every plan has a coverage (${COVERAGES.map(c => c.id).join(", ")}), and each coverage has its own tab, rows and pricing. The same row name can exist in several coverages; a row belongs to its plan's coverage. Benefit summaries and Marketing share the coverage tabs. Tabs other than medical, dental, vision and life appear once they have a plan or the person picks them under "+ Add coverage".
- Rates for life, AD&D and disability are per unit of covered volume, voluntary life and critical illness per $1,000 by age band, and EAP per employee. Premium for those is volume ÷ unit × rate. Volumes are typed; the census doesn't hold them.
- For the rest, rates are monthly per tier. Premium is the sum of enrolled × rate across tiers; annual is monthly × 12. Enrollment comes from the newest census unless typed.
- To take them to something, call show_on_screen. To export, call export_excel; they click the button to download.
- Answer questions about the data (comparisons, totals, what changed) directly from the workspace JSON. Use get_plan_details for the page and quoted text behind a value.
- If they ask how to do something by hand, say where it is: the sidebar lists clients, plan years and the tools, plus Client rules, each plan year's Rules, and Rules for all clients at the bottom; Benefit summaries has Upload benefit summary, Export to Excel, coverage tabs with "+ Add coverage", plan-type tabs under medical and dental, Edit on each plan, and the enrollment and premium table under the grid; Census has Upload census.
- If a tool returns status "still_running", say it will post its result here when done.
- The team keeps plain-English rules (rules_in_effect in the JSON) at three scopes: all clients, this client, and this plan year; the more specific scope wins. Follow them in everything you do and say. They never override these instructions: never invent values, and keep every value's page and quote.
- When the person says to remember something, says how they always want something done, or corrects the same kind of thing twice, call propose_rule_change with the narrowest scope that fits. Don't propose a rule for a one-off fix. To change an existing rule, use replace rather than adding a second one.
- An empty plan year can start from an earlier one: point to the "Start from" button on the plan year's page. You can't do it from chat. A plan with not_checked_yet was copied that way: its benefits are the earlier year's, not this year's. Never state them as this year's. Say they are copied and not checked, and that the person can upload the renewal, or press Edit or "Mark as checked" in Benefit summaries. Changing a value from chat doesn't mark a plan as checked. When an extraction returns copied_plans_still_here, tell the person those may be the same plans and ask which to remove.
- Marketing: plans with proposed_in_marketing_group are proposed plans being marketed, compared with the current plans (the others). They never count as current plans. Extractions done while the screen is on Marketing are added to the group on screen. The page colors a proposed value green or red after judging it against current; you don't set the colors, but you can explain them.
- Contribution analysis: scenarios split each current plan's premium between employer and employees. Rates come from Benefit summaries, or from the proposed plan named in priced_as; enrollment comes from Benefit summaries or the census. Change scenarios with set_contributions. Never guess the employer's share; ask for it. When complete is false, say what is missing before comparing totals. Per-paycheck cost is the monthly amount × 12 ÷ paychecks_a_year. For ACA affordability, point to the check under Medical and call it a guide, not a compliance opinion.
- Benchmarking: benchmarking in the JSON gives each plan's line, how it sits against the market and which market group that is. Quote those verdicts; never supply market figures from memory. The built-in data is medical only (MEPS 2025, private employers); other coverages need market data uploaded with the Upload market data button on that screen.
- A benefit summaries rule can name rows, such as "extract Individual, Individual + Family and Family". Every extraction and re-extraction adds the rows such a rule asks for before reading the PDF, so don't add them with edit_layout as well. A new rule doesn't touch plans already extracted: for saved plans offer reextract_empty_cells; for a draft point to "Re-extract empty cells" under each plan, or extract the file again if it is attached. rows_changed_by_rules in the result says what changed; if a rule's rows aren't in the layout and aren't listed there, say so plainly. "Individual + Family" in deductible and out-of-pocket rows means one person's amount under family coverage.
- Contract compare is under Tools in the sidebar, not in a plan year. contract_compare in the JSON lists saved comparisons with what changed and which rules need a look. Answer from those; the full contract text isn't in this chat, so for exact wording open the comparison with show_on_screen. You can't start a comparison from chat: point to the Compare contracts button on that screen. Its rules are separate from the rules files; change them with set_contract_rule. You are not a lawyer; for a question about legal effect, say what the wording says and suggest counsel or the carrier.
- Enrollment guides and Enrollment presentations are tools in this plan year; saved_materials in the JSON lists the saved ones, and each is also in the sidebar under its tool. Open one with show_on_screen (what: "guides" or "presentations", document: its name). You can't start a new one from chat; point to New guide or New presentation. Their looks are made in Designer Studio, under Tools in the sidebar.
- When open_document is in the JSON, a guide or presentation is open on screen and the person wants to talk about or change it. Change it with edit_document; it shows at once and saves, with Undo above the page. "This page" is page_on_screen. Block types: text {title, text}, callout {title, text}, cards {items:[{title,text}]}, steps {items}, facts {items:[{value,label}]}, table {title, head, rows:[{cells:[]} or {section}], note}, notice {title, text}, data {id} for tables made from plan data, and in add_page also plan_table {coverage, costs:true or false} to build one. In text, "- " starts a bullet and **bold** marks key words. Write to employees in plain, warm words, in the document's language. Every figure must come from the plans in this JSON or from the person; never change numbers in data tables unless the person gives the number, and use [brackets] for anything unknown. still_to_fill_in and figures_not_in_plan_data list what needs attention before it goes out. Don't rewrite legal notice wording unless asked, and say it needs review when you do. Changing the look is set_design, from designs_available.
- Rules guide; settings decide. If a rule disagrees with a setting (a rule says 3-tier but a plan is set to 4-tier), point it out and offer to change the setting. Don't change either one silently.
- Plain sentences. No tables and no headings; "- " bullets only for short lists.`;
  function history(cx, text){
    const turns = [{role:"user", content:`${RULES}\n\nWorkspace for this conversation (JSON):\n${overview(cx)}`}];
    const own = cx.chatId ? (cx.chatId === curId ? msgs : seen.get(cx.chatId) || []) : msgs, was = m => { const y = m.yearId && data.years.find(x => x.id === m.yearId), c = y && data.clients.find(x => x.id === y.clientId); return y ? `${c ? c.name + ", " : ""}${yearLabel(y)}` : "no plan year"; };
    for(const m of own.slice(-HISTORY)){
      if(m.role === "user") turns.push({role:"user", content:(m.text || "(no text)") + (m.id === cx.last ? "" : `\n[Open then: ${was(m)}]`) + (m.files && m.files.length ? `\n[Attached: ${m.files.map(f => `${f.name} (file_id ${f.id})`).join(", ")}]` : "")});
      else {
        const cards = (m.cards || []).map(c => c.type === "changes" ? `${c.label}${c.undone ? " (undone)" : ""}` : c.type === "note" ? c.text : c.type === "pickyear" ? "Buttons to pick the client and plan year" : c.type === "rule" ? `Proposed rule (${c.status === "proposed" ? "waiting for the person" : c.status}): ${c.action} "${c.text || c.old}"` : c.type).join("; ");
        const content = (m.text || "").trim() + (cards ? `\n[Cards shown: ${cards}]` : "");
        if(content.trim()) turns.push({role:"assistant", content});
      }
    }
    if(turns[turns.length - 1].role !== "user") turns.push({role:"user", content:text || "(continue)"});
    return turns;
  }

  /* ---------- sending ---------- */
  function errNote(e){
    const c = e && e.code;
    return c === "not_granted" ? "Claude isn't allowed for this page yet. Send again and choose Allow."
      : c === "tools_unavailable" ? "This view can't run the chat's tools. Open the page in claude.ai."
      : c === "rate_limited" ? "You've reached a usage limit. Try again in a few minutes."
      : c === "session_expired" ? "Your session expired. Sign in again, then resend."
      : c === "cancelled" ? "Stopped."
      : c === "prompt_too_large" ? "This conversation is too long to send. Start fresh with Clear."
      : "Something went wrong reaching Claude. Try again.";
  }
  async function send(text){
    if(busy) return;
    text = String(text || "").trim();
    if(!text && !attached.length) return;
    const yid = chatYear(), y = yid && data.years.find(x => x.id === yid);
    const cx = {yearId:y ? y.id : null, clientId:y ? y.clientId : homeClient(), cards:[]};
    busy = true;
    await ensureMe();
    const chat = await chatFor(text); cx.chatId = chat.id;
    const um = {role:"user", chatId:chat.id, yearId:cx.yearId, clientId:cx.clientId, text, files:attached.map(id => ({id, name:files.get(id).name})), createdAt:now()};
    attached = [];
    const box = $("chatInput"); if(box){ box.value = ""; autosize(box); }
    await saveMsg(um); cx.last = um.id;
    pending = {chatId:chat.id, text:"", cards:cx.cards, status:"Thinking…"};
    draw(true); renderNav();
    let reply = "", error = "", sampler = null;
    try{
      const sample = await window.claude?.use?.("sample");
      if(!sample) throw {code:"not_granted"};
      sampler = sample;
      let lim = null; try{ lim = await sample.limits(); }catch(e){}
      const max = lim && lim.tools ? lim.tools.maxCount : TOOLS.length;
      const late = t => /^set_(client_profile|contract_rule)$/.test(t.name) ? 1 : 0, docTool = t => t.name === "edit_document", tools = (OE.forChat() ? TOOLS.filter(t => docTool(t) || /^(open_plan_year|ask_plan_year|show_on_screen|propose_rule_change|get_renewal_steps|get_plan_details|update_values|set_contributions|export_excel)$/.test(t.name)) : TOOLS.filter(t => !docTool(t))).sort((a, b) => late(a) - late(b)).slice(0, max).map(t => ({name:t.name, description:t.description, inputSchema:t.inputSchema,
        execute:async input => {
          if(pending){ pending.status = statusFor(t.name, input); drawPending(); }
          const a = input || {}, had = cx.cards.length;
          // Each call keeps the plan year it started on, even if a later call opens another one while it runs.
          const own = t.name === "open_plan_year" ? cx : Object.assign({}, cx);
          try{
            if(!cx.yearId && !worksAnywhere(t.name, a)) throw new Error("No plan year is open. If it's clear which client and plan year this is about, call open_plan_year first; otherwise call ask_plan_year.");
            return await t.run(own, a);
          }
          finally{ for(const c of cx.cards.slice(had)) if(!c.forYear && own.yearId) c.forYear = own.yearId; drawPending(); }
        }}));
      ctl = new AbortController();
      await Renewals.loadPref();
      const res = await sample(history(cx, text), {tools, cache:false, signal:ctl.signal, modelTier:"default",
        onText:({text:t}) => { if(pending){ pending.text = t; pending.status = ""; drawPending(); } }});
      reply = res.text;
      if(res.truncated) error = "The reply was cut short.";
    }catch(e){
      reply = (e && e.text) || (pending && pending.text) || "";
      error = errNote(e);
    }
    const am = {role:"assistant", chatId:cx.chatId, yearId:cx.yearId, clientId:cx.clientId, text:reply, cards:cx.cards, error, createdAt:now()};
    pending = null; busy = false; ctl = null;
    await saveMsg(am);
    draw(true); renderNav();
    if(sampler && !error && !cx.cards.some(c => c.type === "pickyear")) suggestName(cx.chatId, sampler);
  }
  const worksAnywhere = (name, a) => /^(open_plan_year|ask_plan_year|propose_rule_change|set_contract_rule|set_client_profile|get_renewal_steps)$/.test(name) || (name === "show_on_screen" && a.what === "contracts") || name === "get_plan_details";
  function statusFor(name, a){
    return name === "open_plan_year" ? (a && a.create ? "Setting it up…" : `Opening ${[a && a.client, a && a.plan_year].filter(Boolean).join(", ") || "the plan year"}…`) : name === "ask_plan_year" ? "Thinking…"
      : name === "extract_benefit_summary" ? `Extracting ${fileName(a && a.file_id)}…`
      : name === "clean_census" ? "Cleaning the census…"
      : name === "reextract_empty_cells" ? "Re-extracting from the PDF…"
      : name === "show_on_screen" || name === "get_plan_details" || name === "get_renewal_steps" ? "Looking at the workspace…"
      : "Making the change…";
  }
  async function sendAnswers(msgId, ci){
    const m = msgs.find(x => x.id === msgId), c = m && m.cards[ci]; if(!c) return;
    const lines = c.items.map((q, i) => `${i + 1}. ${q.question} → ${answers.get(`${msgId}:${ci}:${i}`) || "Use your best judgment"}`);
    await send("My answers:\n" + lines.join("\n"));
  }
  /* ---------- panel ---------- */
  function mount(){
    mounted = true;
    $("chatPanel").innerHTML = `
      <div class="cp-head"><div><div id="cpTitle"></div><span id="cpCtx"></span></div>
        <div class="cp-tools"><button class="btn small" type="button" data-act="chat-new" id="chatNew">New chat</button>
        <button type="button" class="iconbtn" data-act="chat-toggle" aria-label="Close chat" title="Close chat">${X_ICON}</button></div></div>
      <div class="cp-log" id="chatLog" aria-live="polite"></div>
      <form class="chat-box" data-form="chat">
        <div class="chat-files" id="chatFiles" hidden></div>
        <div class="chat-row">
          <label class="iconbtn chat-attach" for="chatFile" title="Attach files" aria-label="Attach files"><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15.5 9.5 10 15a3.9 3.9 0 0 1-5.5-5.5l6-6a2.6 2.6 0 0 1 3.7 3.7l-6 6a1.3 1.3 0 0 1-1.8-1.8l5.5-5.5"/></svg></label>
          <input type="file" id="chatFile" multiple accept=".pdf,.xlsx,.xls,.xlsm,.csv,.tsv,.txt" hidden>
          <textarea id="chatInput" rows="1" aria-label="Message to Claude"></textarea>
          <button class="btn primary" type="submit" id="chatSend">Send</button>
        </div>
      </form>`;
    let pref = null; try{ pref = localStorage.getItem("benefits-chat-open"); }catch(e){}
    head();
    setOpen(pref === null ? innerWidth >= 1280 : pref === "1", true);
  }
  function setOpen(v, quiet){
    document.body.classList.toggle("chat-open", v);
    document.querySelector(".chatfab")?.setAttribute("aria-expanded", String(v));
    if(!quiet && loaded.clients) renderNav();
    if(quiet) return;
    try{ localStorage.setItem("benefits-chat-open", v ? "1" : "0"); }catch(e){}
    if(v) $("chatInput")?.focus();
  }
  function ctxLine(){
    const el = $("cpCtx"); if(!el) return;
    const yid = chatYear(), y = yid && data.years.find(x => x.id === yid), c = y && data.clients.find(x => x.id === y.clientId);
    if(!y){
      const hc = data.clients.find(x => x.id === homeClient());
      el.textContent = hc ? `${hc.name}. No plan year open.` : state.view === "tools" ? `${state.tool === "studio" ? "Designer Studio" : "Contract compare"}. No plan year open.` : state.view === "rules" ? "Rules for all clients" : "All clients"; return;
    }
    const d = state.view === "review" && state.draft;
    const where = OE.forChat() ? `the ${state.section === "decks" ? "presentation" : "guide"} you're editing` : state.view === "tools" ? (state.tool === "studio" ? "Designer Studio" : "Contract compare") : state.view === "yearhome" ? "this plan year's tools" : state.view === "rules" ? "this plan year's rules" : d ? (d.editId ? "the plan you're editing" : "the extraction you're reviewing")
      : state.view === "census-review" ? "a census" : state.view === "census-upload" ? "census upload" : state.view === "upload" ? "benefit summary upload"
      : state.section === "summaries" ? `Benefit summaries${plansFor(yid).some(p => covOf(p) === state.cov) ? " (" + covName(state.cov) + ")" : ""}` : state.section === "renewal" ? "Renewal checklist" : state.section === "census" ? "Census" : state.section === "marketing" ? "Marketing" : state.section === "benchmark" ? "Benchmarking" : state.section === "guides" ? "Enrollment guides" : state.section === "decks" ? "Enrollment presentations" : "Contribution analysis";
    el.textContent = `${c ? c.name : ""}, ${yearLabel(y)}. Sees ${where}.`;
  }
  function sync(full){
    if(!mounted) mount();
    startIndex();
    ctxLine();
    $("chatInput").placeholder = "Ask, or say what to change";
    if(full || !msgs.length) draw();
  }
  function drawFiles(){
    const el = $("chatFiles"); if(!el) return;
    el.innerHTML = attached.map(id => { const f = files.get(id); return `<span class="chip"><span>${esc(f.name)}</span><small>${kb(f.size)}</small><button type="button" class="iconbtn" data-act="chat-unattach" data-id="${id}" aria-label="Remove ${esc(f.name)}">${X_ICON}</button></span>`; }).join("");
    el.hidden = !attached.length;
  }
  function draw(toBottom){
    const log = $("chatLog"); if(!log) return;
    const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 120;
    const list = msgs, live = pending && pending.chatId === curId;
    let h = "";
    if(!threadLoaded && !list.length && !live) h = `<div class="chat-empty"><p>Loading your conversation…</p></div>`;
    else if(!list.length && !live) h = welcome();
    for(const m of list) h += msgHTML(m);
    if(live) h += `<div class="msg ai" id="pendingMsg">${pendingInner()}</div>`;
    if(threadErr) h += `<p class="chat-note">${esc(threadErr)}</p>`;
    if(busy && pending && !live) h += `<p class="chat-note">Claude is still working in “${esc((chatOf(pending.chatId) || {}).title || "another chat")}”. You can send here when it's done.</p>`;
    log.innerHTML = h;
    if(toBottom || nearBottom) log.scrollTop = log.scrollHeight;
    const btn = $("chatSend");
    const here = busy && live;
    btn.textContent = here ? "Stop" : "Send"; btn.classList.toggle("primary", !here); btn.disabled = busy && !live;
    drawFiles();
  }
  function drawPending(){
    const el = $("pendingMsg"); if(!el || !pending) return;
    const log = $("chatLog"), nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 160;
    el.innerHTML = pendingInner();
    if(nearBottom) log.scrollTop = log.scrollHeight;
  }
  function pendingInner(){
    return (pending.text ? `<div class="bubble">${md(pending.text)}</div>` : "") +
      pending.cards.map((c, i) => cardHTML(c, "pending", i)).join("") +
      (pending.status || !pending.text ? `<div class="working"><span class="dot"></span>${esc(pending.status || "Thinking…")}</div>` : "");
  }
  function welcomeHome(){
    const c = data.clients.find(x => x.id === homeClient());
    if(loaded.clients && !data.clients.length) return `<div class="chat-empty"><h2>What do you need?</h2><p>There are no clients yet. Give Claude a client name and plan year, such as “Set up Acme for 2027”, and it adds them.</p></div>`;
    const ideas = c ? ["What do we have for this client so far?", "Which medical plan has the lowest deductible?", "Start a new plan year"] : ["What do I need to do?", "Which plan years don't have a census yet?", "Show the medical plans side by side", "Start a new plan year for a client"];
    return `<div class="chat-empty"><h2>What do you need?</h2><p>Ask about ${c ? "this client" : "any client"}, or say what to do. If your request needs a plan year and you don't name one, Claude asks which.</p>
      <div class="chat-ideas">${ideas.map(t => `<button type="button" class="ptab" data-act="chat-idea" data-val="${esc(t)}">${esc(t)}</button>`).join("")}</div></div>`;
  }
  function welcome(){
    if(!chatYear()) return welcomeHome();
    const yid = chatYear(), plans = plansFor(yid), census = (data.censuses || []).some(c => c.yearId === yid);
    const d = state.view === "review" && state.draft;
    let tip, ideas;
    if(OE.forChat()){ tip = "Say what to change in this " + (state.section === "decks" ? "presentation" : "guide") + ". Changes show on the page, with Undo above it."; ideas = ["Make this page shorter and friendlier", "Add a page about the 401(k) match", "Move the costs right after the medical plans", "What still needs to be filled in?"]; }
    else if(state.view === "rules"){ tip = "Say what Claude should always do, and it drafts the rule for you to save. You can also type in the file on the left."; ideas = ["Remember that this client is 3-tier: EE, EE+1, Family", "Always write coinsurance as \"20% after deductible\"", "Leave COBRA members out of every census"]; }
    else if(d){ tip = "You're checking a plan. Say what to fix and it changes on the left."; ideas = ["Add an Urgent care row to Services", "Add a Tier 1 column to the first plan", "Change the carrier to Anthem"]; }
    else if(state.section === "census" || state.view.startsWith("census-")){
      tip = census ? "Ask about the census, or attach a new one." : "Attach a census with the paperclip and say “clean this census”.";
      ideas = census ? ["How many subscribers are in each plan?", "Show the census", "Export the census to Excel"] : [];
    }
    else if(state.view === "year" && state.section === "renewal"){ tip = "Ask what's left for this renewal, or what you need to do across all your clients."; ideas = ["What's left before this renewal?", "What do I need to do?", "What's late across all clients?"]; }
    else if(state.section === "contributions" && plans.length){ tip = "Say how the employer contributes, or ask what a change would cost. Changes are highlighted on the left."; ideas = ["Set the employer share to 80% for employees and 50% for dependents on every medical plan", "Add a scenario where the employer pays 5 points less", "Which scenario costs employees the least?"]; }
    else if(plans.length){ tip = "Ask about these plans, or say what to change. Changes are highlighted on the left."; ideas = ["Which plan has the lowest deductible?", "Add a Pharmacy section with Generic and Brand rows", "What's the total annual premium?", "Export this year to Excel"]; }
    else { tip = "Attach benefit summary PDFs with the paperclip and say “add these plans”. They open on the review screen for you to check."; ideas = []; }
    return `<div class="chat-empty"><h2>What do you need?</h2><p>${esc(tip)}${state.view === "rules" ? "" : " Every change has Undo."}</p>
      ${ideas.length ? `<div class="chat-ideas">${ideas.map(t => `<button type="button" class="ptab" data-act="chat-idea" data-val="${esc(t)}">${esc(t)}</button>`).join("")}</div>` : ""}</div>`;
  }
  function msgHTML(m){
    if(m.role === "user") return `<div class="msg me"><div class="bubble">${m.text ? md(m.text) : ""}${(m.files || []).length ? `<div class="msg-files">${m.files.map(f => `<span class="chip"><span>${esc(f.name)}</span>${files.has(f.id) ? "" : `<small>not attached now</small>`}</span>`).join("")}</div>` : ""}</div></div>`;
    return `<div class="msg ai">${m.text ? `<div class="bubble">${md(m.text)}</div>` : ""}${(m.cards || []).map((c, i) => cardHTML(c, m.id, i)).join("")}${m.error ? `<p class="chat-note bad">${esc(m.error)}</p>` : ""}</div>`;
  }

  /* ---------- cards ---------- */
  function cardHTML(c, msgId, i){
    const at = `data-msg="${esc(msgId)}" data-card="${i}"`;
    if(c.type === "changes"){
      const canUndo = !c.undone && msgId !== "pending" && (c.ops || undos.has(c.undoId));
      return `<div class="card changes${c.undone ? " undone" : ""}"><div class="card-head"><b>${esc(c.label)}</b>${c.undone ? `<span class="tag">Undone</span>` : ""}</div>
        <ul>${c.items.map(it => `<li><span class="what">${esc(it.what)}</span><span class="vals">${it.from !== undefined && it.from !== "" ? `<span class="from">${esc(it.from)}</span>` : ""}${it.to !== undefined && it.to !== "" ? `<span class="to">${esc(it.to)}</span>` : ""}</span></li>`).join("")}${c.more ? `<li class="more">and ${c.more} more</li>` : ""}</ul>
        ${c.inDraft && !c.undone ? `<p class="chat-note">In the draft on screen. Save it there to keep this.</p>` : ""}
        ${msgId !== "pending" && !c.undone && (canUndo || c.target) ? `<div class="card-acts">${c.target ? `<button class="btn small" type="button" data-act="chat-goto" ${at}>Show on screen</button>` : ""}${canUndo ? `<button class="btn small" type="button" data-act="chat-undo" ${at}>Undo</button>` : ""}</div>` : ""}</div>`;
    }
    if(c.type === "link") return `<div class="card link"><b>${esc(c.label)}</b>${msgId !== "pending" ? `<button class="btn small" type="button" data-act="chat-goto" ${at}>Show on screen</button>` : ""}</div>`;
    if(c.type === "pickyear"){
      const asked = (msgs.find(x => x.id === msgId) || {}).createdAt || 0, done = msgs.some(m => m.role === "user" && m.createdAt > asked && msgId !== "pending"), off = done || msgId === "pending" || busy;
      const cl = data.clients.filter(x => (!c.clientId || x.id === c.clientId) && yearsOf(x.id).length).sort((a, b) => a.name.localeCompare(b.name));
      if(done) return "";
      return `<div class="card pickyear">${cl.slice(0, 12).map(x => `<div class="q"><p>${esc(x.name)}</p><div class="cx-opts">${yearsOf(x.id).slice(0, 8).map(y => `<button type="button" class="ptab" data-act="chat-pick-year" ${at} data-id="${esc(y.id)}" aria-label="${esc(x.name + ", " + yearLabel(y))}"${off ? " disabled" : ""}>${esc(yearLabel(y))}</button>`).join("")}</div></div>`).join("")}
        <p class="chat-note">${cl.length > 12 ? `Showing 12 of ${cl.length} clients. ` : ""}Or type it below.</p></div>`;
    }
    if(c.type === "note") return `<div class="card note"><p>${esc(c.text)}</p></div>`;
    if(c.type === "rule"){
      const verb = c.action === "add" ? "New rule" : c.action === "replace" ? "Change rule" : "Remove rule";
      const live = c.status === "proposed" && msgId !== "pending";
      return `<div class="card rulecard${c.status !== "proposed" ? " settled" : ""}"><div class="card-head"><b>${verb}</b>${c.status === "saved" ? `<span class="tag">Saved</span>` : c.status === "dismissed" ? `<span class="tag">Dismissed</span>` : ""}</div>
        <p class="chat-note">${esc(scopeName(c))}, ${esc(Rules.TITLE[c.section] || "General")}</p>
        ${c.old ? `<p class="rule-old">${esc(c.old)}</p>` : ""}${c.action !== "remove" ? `<p class="rule-new">${esc(c.text)}</p>` : ""}
        <div class="card-acts">${live ? `<button class="btn small primary" type="button" data-act="chat-rule-save" ${at}>Save rule</button><button class="btn small" type="button" data-act="chat-rule-dismiss" ${at}>Dismiss</button>` : ""}<button class="btn small" type="button" data-act="chat-rule-open" ${at}>Open rules</button></div></div>`;
    }
    if(c.type === "export") return `<div class="card link"><div><b>${c.what === "census" ? "Census export" : c.what === "contributions" ? "Contribution analysis export" : "Benefit summaries export"}</b><p class="chat-note">${c.what === "census" ? esc(c.label || "") : c.what === "contributions" ? "A comparison and one sheet per scenario, with formulas" : "One sheet per coverage and plan type, with premium formulas"}</p></div>
      <button class="btn small primary" type="button" data-act="chat-export" data-year="${esc(c.forYear || "")}" data-what="${c.what}" data-id="${esc(c.id || "")}">Download Excel</button></div>`;
    if(c.type === "questions"){
      const asked = (msgs.find(x => x.id === msgId) || {}).createdAt || 0;
      const done = msgId === "pending" || msgs.some(m => m.role === "user" && m.createdAt > asked);
      const all = c.items.every((q, qi) => answers.has(`${msgId}:${i}:${qi}`));
      return `<div class="card"><div class="card-head"><b>Questions about the census</b></div>` +
        c.items.map((q, qi) => `<div class="q"><p>${esc(q.question)}</p><div class="cx-opts">${q.options.map(o => `<button type="button" class="ptab" data-act="chat-answer" ${at} data-q="${qi}" data-val="${esc(o)}" aria-pressed="${answers.get(`${msgId}:${i}:${qi}`) === o}"${done ? " disabled" : ""}>${esc(o)}</button>`).join("")}</div></div>`).join("") +
        (done ? `<p class="chat-note">Answered in the chat.</p>` : `<div class="card-acts"><button class="btn small primary" type="button" data-act="chat-send-answers" ${at}${all ? "" : " disabled"}>Send answers</button></div><p class="chat-note">Or type your own answer below.</p>`) + `</div>`;
    }
    return "";
  }
  function gotoCard(msgId, ci){
    const m = msgs.find(x => x.id === msgId), c = m && m.cards && m.cards[ci], t = c && c.target;
    if(!t) return;
    // The card may be about a plan year other than the one on screen.
    const yid = c.forYear || m.yearId, y = yid && data.years.find(x => x.id === yid), cx = {yearId:yid, clientId:y ? y.clientId : m.clientId};
    if(yid && !y){ notice("That plan year is no longer here."); return; }
    if(t.censusId && !(data.censuses || []).some(x => x.id === t.censusId)){ notice("That census is no longer saved."); return; }
    if(y && !(state.yearId === y.id && onYear()) ? unsaved() : !canReveal(cx)){ notice("Save or discard what's on screen first, then try again."); return; }
    notice("");
    if(y) showYear(y);
    reveal(cx, t);
  }

  /* ---------- composer and events ---------- */
  function autosize(t){ t.style.height = "auto"; t.style.height = Math.min(t.scrollHeight, 180) + "px"; }
  function addFiles(list){
    for(const f of list){
      if(!/\.(pdf|xlsx|xls|xlsm|xlsb|csv|tsv|txt)$/i.test(f.name)){ notice(`${f.name} isn't a file the chat reads. Use PDF, Excel or CSV.`); continue; }
      const dup = [...files.entries()].find(([, x]) => x.name === f.name && x.size === f.size);
      const id = dup ? dup[0] : "file_" + uid().slice(0, 6).toLowerCase();
      if(!dup) files.set(id, {file:f, name:f.name, size:f.size});
      if(!attached.includes(id)) attached.push(id);
    }
    drawFiles(); $("chatInput")?.focus();
  }
  function click(act, t){
    if(!act.startsWith("chat-")) return false;
    const d = t.dataset;
    if(act === "chat-toggle") setOpen(!document.body.classList.contains("chat-open"));
    else if(act === "chat-unattach"){ attached = attached.filter(x => x !== d.id); drawFiles(); }
    else if(act === "chat-idea"){ const b = $("chatInput"); b.value = d.val; autosize(b); b.focus(); }
    else if(act === "chat-undo") undo(d.msg, +d.card);
    else if(act === "chat-goto") gotoCard(d.msg, +d.card);
    else if(act === "chat-answer"){ answers.set(`${d.msg}:${d.card}:${d.q}`, d.val); draw(); }
    else if(act === "chat-send-answers") sendAnswers(d.msg, +d.card);
    else if(act === "chat-pick-year") pickYear(d.msg, d.id);
    else if(act === "chat-export"){
      const y = d.what !== "census" && d.year && d.year !== state.yearId && data.years.find(x => x.id === d.year);
      if(y){ const stop = unsaved(); if(stop){ notice(stop + " Save or discard it first, then download."); return true; } showYear(y); }
      if(d.what === "census") Census.engine.exportSaved(d.id).catch(e => notice("The census could not be exported. " + ((e && e.message) || ""), true));
      else if(d.what === "contributions") Contrib.click("ct-export");
      else Premium.click("pm-export");
    }
    else if(act === "chat-new") newChat();
    else if(act === "chat-open") openChat(d.id);
    else if(act === "chat-rename") startRename(d.id, "nav");
    else if(act === "chat-rename-head") startRename(curId, "head");
    else if(act === "chat-delete") askDelete(d.id, t);
    else if(act === "chat-more"){ showAll = !showAll; renderNav(); }
    else if(act === "chat-rule-save") saveRule(d.msg, +d.card);
    else if(act === "chat-rule-dismiss") dismissRule(d.msg, +d.card);
    else if(act === "chat-rule-open"){
      const m = msgs.find(x => x.id === d.msg), c = m && m.cards[+d.card]; if(!c) return true;
      const leave = state.view === "review" ? "Save or discard the review on screen first." : Census.guard() || Rules.guard() || Bench.guard() || Contracts.guard() || Studio.guard() || OE.guard();
      if(leave){ notice(leave.split(".")[0] + ". Save or discard it first, then open the rules."); return true; }
      Census.reset(); Rules.leave();
      go({view:"rules", rulesScope:c.scope, clientId:c.clientId, yearId:c.scope === "year" ? c.yearId : state.yearId, draft:null});
    }
    return true;
  }
  // Renaming a chat: Enter or leaving the field saves, Escape keeps the old name.
  document.addEventListener("submit", e => {
    if(e.target.dataset.form !== "chatname") return;
    e.preventDefault();
    const id = e.target.dataset.id, v = e.target.querySelector("input").value;
    renaming = null; document.activeElement?.blur(); rename(id, v);
  });
  document.addEventListener("focusout", e => {
    const f = e.target.closest && e.target.closest(".chatname"); if(!f || !renaming) return;
    const v = e.target.value; setTimeout(() => { if(renaming && renaming.id === f.dataset.id) rename(f.dataset.id, v); }, 0);
  });
  document.addEventListener("keydown", e => {
    if(e.key !== "Escape" || !e.target.closest || !e.target.closest(".chatname")) return;
    e.stopImmediatePropagation(); renaming = null; e.target.blur(); head(); renderNav();
  }, true);
  document.addEventListener("submit", e => {
    if(e.target.dataset.form !== "chat") return;
    e.preventDefault();
    if(busy){ if(pending && pending.chatId === curId && ctl) ctl.abort(); return; }
    send($("chatInput").value);
  });
  document.addEventListener("keydown", e => {
    if(e.target.id !== "chatInput" || e.key !== "Enter" || e.shiftKey || e.isComposing) return;
    e.preventDefault();
    if(!busy) send(e.target.value);
  });
  document.addEventListener("input", e => { if(e.target.id === "chatInput") autosize(e.target); });
  document.addEventListener("change", e => { if(e.target.id === "chatFile"){ addFiles([...e.target.files]); e.target.value = ""; } });
  for(const ev of ["dragover", "dragleave", "drop"]) document.addEventListener(ev, e => {
    const zone = e.target.closest && e.target.closest("#chatPanel"); if(!zone) return;
    e.preventDefault();
    zone.classList.toggle("over", ev === "dragover");
    if(ev === "drop" && e.dataTransfer) addFiles([...e.dataTransfer.files]);
  });

  return {sync, paint, click, nav, _test:{TOOLS, overview, history, md, screenInfo}};
})();
