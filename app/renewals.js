"use strict";
/* Renewals: a renewal date, nine steps with due dates and owners for each plan year, and three ways to see them on the Clients page: Folders, Timeline and To-do list.
   renewals/<yearId> holds {id, yearId, clientId, date:"2027-01-01"} and one field for each step someone has touched, s_<step> {done, owner, at, by}.
   Each step is its own field, so two people working on one renewal don't undo each other. `done` is true, false or "skip"; null leaves it to the app, which
   looks for the work itself (a census, rates, a guide). `owner` is a team member's ID, or null for whoever has the step's role on the client.
   team/<id> holds {id, name, role}: people the work can be given to. These are labels, not sign-ins, and give nobody access. clients/<id>.team is {role: team ID}.
   data/users/<id>/lists/state/home holds one person's {role, me, who}: their role, which picks the view they start on, who they are on the team list, if they said, and whose
   steps they last looked at. Private to them. The chat reads the same steps through `steps` and `chatInfo`.
   Shares the page's globals: state, data, loaded, db, dbState, esc, $, uid, plural, notice, app, client, year, yearLabel, byYear, hueClass, yearDoc, plansFor, viewClients,
   listClients, viewYearBody, typingInYear, yearDirty, Census, Marketing, Contrib and OE. */
const Renewals = (() => {
  const DAY = 864e5, START = 120, VIEWS = [["folders","Folders"],["timeline","Timeline"],["todo","To-do list"]];
  // [id, name, view to start on]
  const ROLES = [["producer","Producer","timeline"],["am","Account manager","folders"],["analyst","Benefit analyst","todo"],["associate","Account associate","todo"]];
  const roleName = r => (ROLES.find(x => x[0] === r) || ["", "No role"])[1];
  // A scenario carried over by "Start from last year" counts only once someone has changed it.
  const ownScenario = yid => { const y = data.years.find(x => x.id === yid), sid = y && y.copy && y.copy.scenario && y.copy.scenario.id; return Contrib.list(yid).some(s => s.id !== sid || (s.updatedAt || 0) > (s.createdAt || 0)); };
  const rated = p => Object.values(p.rates || {}).some(v => v !== null && v !== "" && v !== undefined);
  // `days` before the renewal date. `seen` is how the app knows a step is done without being told, and `when` says so in words.
  const STEPS = [
    {id:"census",   name:"Get the census", days:120, role:"associate", when:"a census is saved", seen:yid => Census.count(yid) > 0},
    {id:"renewal",  name:"Get the renewal from the carrier", days:90, role:"am", when:"every current plan has rates", seen:yid => { const p = plansFor(yid); return p.length > 0 && p.every(rated); }},
    {id:"quotes",   name:"Collect quotes from other carriers", days:75, role:"analyst", when:"a proposed plan is in Marketing", seen:yid => Marketing.count(yid) > 0},
    {id:"contrib",  name:"Run contribution scenarios", days:60, role:"analyst", when:"a contribution scenario is saved", seen:ownScenario},
    {id:"meeting",  name:"Hold the renewal meeting", days:50, role:"producer"},
    {id:"decision", name:"Get the signed decision", days:40, role:"am"},
    {id:"guide",    name:"Make the enrollment guide", days:35, role:"associate", when:"an enrollment guide is saved", seen:yid => OE.count("guide", yid) > 0},
    {id:"enroll",   name:"Hold open enrollment", days:28, role:"am"},
    {id:"submit",   name:"Send enrollments to the carrier", days:14, role:"associate"},
  ];

  /* ---------- dates: whole days, so time zones and clock changes can't move them ---------- */
  const dayOf = s => { const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(s || ""); if(!m || +m[1] < 2000 || +m[1] > 2100) return null; const t = Date.UTC(+m[1], m[2] - 1, +m[3]); return new Date(t).toISOString().slice(0, 10) === s ? t / DAY : null; };
  const localDay = d => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY, today = () => localDay(new Date());
  const say = (n, o) => new Date(n * DAY).toLocaleDateString("en-US", Object.assign({timeZone:"UTC", month:"short", day:"numeric"}, o));
  const sayYear = n => say(n, {year:"numeric"}), sayNear = n => new Date(n * DAY).getUTCFullYear() === new Date().getFullYear() ? say(n) : sayYear(n);

  /* ---------- saved data ---------- */
  const held = new Map(), turns = new Map();   // changes not saved yet, shown over what is; and the writes to each renewal, one after another
  const rec = yid => { const r = data.renewals.find(x => x.id === yid), h = held.get(yid); return r || h ? Object.assign({id:yid}, r, h) : null; };
  function hold(yid, patch){
    held.set(yid, Object.assign({}, held.get(yid), patch));
    return () => { const h = Object.assign({}, held.get(yid)); for(const k in patch) if(h[k] === patch[k]) delete h[k]; if(Object.keys(h).length) held.set(yid, h); else held.delete(yid); };
  }
  let me = null; const user = async () => { try{ const u = await window.claude?.use?.("user"); me = u ? await u.id() : null; }catch(e){ me = null; } return me; };
  const failed = e => notice("That change could not be saved. " + ((e && e.message) || "You may not have edit access."), true);
  function save(yid, patch, draw = paint){
    const drop = hold(yid, patch); draw();
    const turn = (turns.get(yid) || Promise.resolve()).then(async () => {
      try{
        if(!db) throw new Error("You need to be signed in with edit access.");
        if(data.renewals.some(r => r.id === yid)) await db.doc("renewals/" + yid).update(Object.assign({}, patch, {updatedAt:Date.now()}));
        else{
          const y = await yearDoc(yid); if(!y) throw new Error("This plan year is no longer there.");
          const doc = Object.assign({id:yid, yearId:yid, clientId:y.clientId, createdAt:Date.now(), updatedAt:Date.now()}, patch);
          await db.doc("renewals/" + yid).set(doc); if(!data.renewals.some(r => r.id === yid)) data.renewals.push(doc);
        }
        const i = data.renewals.findIndex(r => r.id === yid); if(i >= 0) data.renewals[i] = Object.assign({}, data.renewals[i], patch);
      }catch(e){ failed(e); }
      drop(); refreshView();
    });
    turns.set(yid, turn); return turn;
  }
  async function saveTeam(cid, team, draw = paint){
    const i = data.clients.findIndex(c => c.id === cid); if(i < 0) return; const was = data.clients[i].team;
    data.clients[i] = Object.assign({}, data.clients[i], {team}); draw();
    try{ if(!db) throw new Error("You need to be signed in with edit access."); await db.doc("clients/" + cid).update({team}); }
    catch(e){ const j = data.clients.findIndex(c => c.id === cid); if(j >= 0) data.clients[j] = Object.assign({}, data.clients[j], {team:was}); failed(e); refreshView(); }
  }

  /* ---------- working out where things stand ---------- */
  const people = () => [...data.team].filter(p => p.name).sort((a, b) => a.name.localeCompare(b.name)), person = id => (id && data.team.find(p => p.id === id)) || null;
  const ready = () => ["renewals","team","clients","years","plans","censuses","contribs","oedocs"].every(k => loaded[k]);
  function stepsOf(r){
    const c = data.clients.find(x => x.id === r.clientId), team = (c && c.team) || {}, end = dayOf(r.date);
    return STEPS.map(s => {
      const v = r["s_" + s.id] || {}, auto = v.done == null && !!s.seen && s.seen(r.id), usual = person(team[s.role]), own = person(v.owner), who = own || usual;
      return {s, r, due:end - s.days, done:v.done === true || auto, skip:v.done === "skip", auto, at:v.at, own, usual, who, role:who ? who.role : s.role, label:who ? who.name : roleName(s.role)};
    });
  }
  // Every renewal with a real date whose client and plan year still exist, soonest first.
  function all(){
    const now = today();
    return data.renewals.concat([...held.keys()].filter(id => !data.renewals.some(r => r.id === id)).map(id => ({id}))).map(x => {
      const r = rec(x.id), y = data.years.find(q => q.id === x.id), c = y && data.clients.find(q => q.id === y.clientId), end = dayOf(r.date); if(!c || end == null) return null;
      const steps = stepsOf(Object.assign({}, r, {clientId:c.id})), open = steps.filter(q => !q.done && !q.skip), late = open.filter(q => q.due < now), n = steps.length - open.length;
      return {r, y, c, end, left:end - now, steps, open, late, n, pct:Math.round(n / steps.length * 100)};
    }).filter(Boolean).sort((a, b) => a.end - b.end || b.late.length - a.late.length || a.c.name.localeCompare(b.c.name));
  }
  // The renewal a client's folder shows: the next one, or one just past that still has open steps, or else the latest.
  const current = list => list.find(k => k.left >= -60 && k.open.length) || list.find(k => k.left >= 0) || list[list.length - 1] || null;
  const fits = (q, who) => !who || (who.startsWith("r:") ? q.role === who.slice(2) : !!q.who && q.who.id === who.slice(2));
  const undated = have => data.clients.filter(c => !have.some(k => k.c.id === c.id)).sort((a, b) => a.name.localeCompare(b.name));
  const lastYear = cid => data.years.filter(y => y.clientId === cid).sort(byYear)[0] || null;
  const openAttrs = y => `data-act="nav-tool" data-sec="renewal" data-id="${esc(y.id)}" data-client="${esc(y.clientId)}"`;
  const lower = s => s.charAt(0).toLowerCase() + s.slice(1);

  /* ---------- the Clients page ---------- */
  let pref = {role:null, me:null, who:null}, asked = null, closed = false; const kept = new Set();   // kept: steps ticked on the to-do list, left there until the person moves on
  const homeOf = role => (ROLES.find(r => r[0] === role) || [])[2] || "folders";
  // Someone who picked their name has whatever role the team list gives them now. If the name is gone, the role they had stays.
  const self = () => person(pref.me), myRole = () => (self() || pref).role || null, mine = () => self() ? "p:" + self().id : myRole() ? "r:" + myRole() : "";
  const home = () => VIEWS.some(v => v[0] === state.home) ? state.home : homeOf(myRole());
  const who = () => { const w = state.rnWho ?? (home() === "todo" ? pref.who ?? mine() : ""); return !w || (w.startsWith("r:") ? ROLES.some(r => "r:" + r[0] === w) : person(w.slice(2))) ? w : ""; };
  const loadPref = () => db ? asked = asked || readPref() : Promise.resolve();
  async function readPref(){
    try{ if(await user()){ const d = (await db.doc("data/users/" + me + "/lists/state/home").get()).data(); if(d && !closed){ pref = {role:ROLES.some(r => r[0] === d.role) ? d.role : null, me:typeof d.me === "string" ? d.me : null, who:typeof d.who === "string" ? d.who : null}; if(state.view === "clients") viewClients(); } } }
    catch(e){ console.error("Your saved role could not be read", e); }
  }
  async function savePref(patch){
    closed = true; pref = Object.assign({}, pref, patch);   // a choice made here wins over a saved one still on its way
    try{ if(me || await user()) await db.doc("data/users/" + me + "/lists/state/home").set(pref); }catch(e){ notice("Your choice works for now, but it could not be saved for next time.", true); }
  }
  const option = (v, label, on) => `<option value="${esc(v)}"${on ? " selected" : ""}>${esc(label)}</option>`;
  const roleOptions = () => option("", "Not set", !mine()) + ROLES.map(r => option(r[0], r[1], mine() === "r:" + r[0])).join("") + (people().length ? `<optgroup label="Or pick your name">${people().map(p => option("p:" + p.id, `${p.name}, ${lower(roleName(p.role))}`, mine() === "p:" + p.id)).join("")}</optgroup>` : "");
  function head(){
    return `<div class="rn-tools"><label for="rnRole">My role <select class="field rn-sel" id="rnRole" data-rn="role">${roleOptions()}</select></label><button type="button" class="btn" id="rnTeam" data-act="rn-team">Team</button></div>`;
  }
  const tabs = () => `<div class="tabs rn-tabs" role="tablist" aria-label="Ways to see your clients">${VIEWS.map(([k, l]) => `<button type="button" role="tab" class="tab" id="rnv-${k}" aria-selected="${home() === k}" data-act="rn-view" data-id="${k}">${l}</button>`).join("")}</div>`;
  const whoOptions = w => option("", "Everyone", !w) + `<optgroup label="Roles">${ROLES.map(r => option("r:" + r[0], r[1], w === "r:" + r[0])).join("")}</optgroup>` + (people().length ? `<optgroup label="People">${people().map(p => option("p:" + p.id, p.name, w === "p:" + p.id)).join("")}</optgroup>` : "");
  const show = w => `<label class="rn-show" for="rnWho">Show <select class="field rn-sel" id="rnWho" data-rn="who">${whoOptions(w)}</select></label>`;
  const bar = pct => `<span class="rn-bar"><i style="width:${pct}%"></i></span>`;
  function undatedHtml(list){
    if(!list.length) return "";
    return `<section class="rn-sec"><h2>No renewal date <span>${list.length}</span></h2><div class="rn-list">${list.map(c => { const y = lastYear(c.id); return `<div class="rn-row plain"><b>${esc(c.name)}</b>${y ? `<button type="button" class="btn small" ${openAttrs(y)} aria-label="Add date for ${esc(c.name)}">Add date</button>` : `<button type="button" class="btn small" data-act="nav-add-year" data-id="${esc(c.id)}" aria-label="Add plan year for ${esc(c.name)}">Add plan year</button>`}</div>`; }).join("")}</div></section>`;
  }

  function folder(c, k){
    const ys = data.years.filter(y => y.clientId === c.id), ps = data.plans.filter(p => p.clientId === c.id).length, y = k ? k.y : lastYear(c.id);
    const next = k && (k.late[0] || k.open[0]);
    return `<div class="folder rn-folder ${hueClass(c.id)}"><button type="button" class="rn-top" data-act="open-client" data-id="${esc(c.id)}"><b>${esc(c.name)}</b>${k ? `<span class="rn-days">${Math.abs(k.left)}<small>${Math.abs(k.left) === 1 ? "day" : "days"}${k.left < 0 ? " ago" : ""}</small></span>` : ""}
      <span class="meta"><span>${plural(ys.length, "plan year")}</span><span>${plural(ps, "plan")}</span></span></button>
      ${k ? `<button type="button" class="rn-stat" ${openAttrs(y)}><span class="rn-when">Renews ${sayYear(k.end)}</span>${bar(k.pct)}<span>${next ? `${k.late.length ? `<strong class="rn-bad">${k.late.length} late:</strong> ` : `${k.n} of ${STEPS.length} done. Next: `}${esc(lower(next.s.name))}` : `<strong class="rn-ok">All steps done</strong>`}</span>${next ? `<span class="rn-mut">${esc(next.label)}, due ${sayNear(next.due)}</span>` : ""}</button>`
        : y ? `<button type="button" class="rn-stat rn-add" ${openAttrs(y)} aria-label="Add renewal date for ${esc(c.name)}">Add renewal date</button>` : ""}</div>`;
  }
  function folders(){
    const w = who(), list = all(), by = data.clients.map(c => ({c, k:current(list.filter(k => k.c.id === c.id))})), dated = by.filter(x => x.k && (!w || x.k.open.some(q => fits(q, w)))).sort((a, b) => a.k.end - b.k.end || b.k.late.length - a.k.late.length || a.c.name.localeCompare(b.c.name));
    const none = by.filter(x => !x.k).sort((a, b) => a.c.name.localeCompare(b.c.name)), late = dated.filter(x => x.k.late.length).length, soon = dated.filter(x => x.k.left <= 100), rest = dated.filter(x => x.k.left > 100);
    const grid = l => `<div class="folders">${l.map(x => folder(x.c, x.k)).join("")}</div>`, part = (t, l) => l.length ? `<section class="rn-sec"><h2>${t} <span>${l.length}</span></h2>${grid(l)}</section>` : "";
    if(!list.length) return `<p class="rn-lead">Add a client's renewal date to see how long is left, what's next and who has it.</p>${grid(none)}`;
    return `<div class="rn-line"><p class="rn-lead">${late ? `<strong class="rn-bad">${plural(late, "client")} running late.</strong> ` : ""}Next renewal first.</p>${show(w)}</div>${dated.length ? "" : `<div class="empty"><p>No open steps for this choice.</p></div>`}${part("Renewing in the next 100 days", soon)}${part("Later", rest)}${part("No renewal date", none)}`;
  }

  const MONTHS = 14;
  function months(){ const d = new Date(), y = d.getFullYear(), m = d.getMonth(); return Array.from({length:MONTHS}, (_, i) => ({from:Date.UTC(y, m + i, 1) / DAY, to:Date.UTC(y, m + i + 1, 1) / DAY, year:y + Math.floor((m + i) / 12)})); }
  function timeline(){
    const w = who(), M = months(), a0 = M[0].from, a1 = M[MONTHS - 1].to, every = all(), list = every.filter(k => (!w || k.open.some(q => fits(q, w))) && (k.end >= a0 || k.open.length));
    const inView = list.filter(k => k.end < a1), after = list.length - inView.length;
    const at = d => { if(d <= a0) return 0; if(d >= a1) return 100; const i = M.findIndex(m => d < m.to); return (i + (d - M[i].from) / (M[i].to - M[i].from)) / MONTHS * 100; };
    const working = (k, m) => k.end - START < m.to && k.end >= m.from, count = M.map(m => list.filter(k => working(k, m)).length), top = Math.max(1, ...count), peak = count.indexOf(Math.max(...count));
    const name = (i, style) => new Date(M[i].from * DAY).toLocaleDateString("en-US", {timeZone:"UTC", month:style || "long"}), pick = M[state.rnMonth] ? state.rnMonth : null, rows = pick == null ? inView : list.filter(k => working(k, M[pick]));
    if(!every.length) return `<div class="empty"><p>No renewal dates yet. Add one below and it shows up here.</p></div>${undatedHtml(undated(every))}`;
    const years = [...new Set(M.map(m => m.year))].map(y => [y, M.filter(m => m.year === y).length]);
    return `<div class="rn-line"><p class="rn-lead">${list.length ? `${name(peak)} is the busiest month, with ${plural(count[peak], "renewal")} in progress.` : "No open steps for this choice."}</p>${show(w)}</div>
      <div class="rn-card"><b>Renewals in progress each month</b><p class="rn-mut">Pick a month to see only those clients.</p>
      <div class="rn-load">${count.map((n, i) => `<button type="button" id="rnm-${i}" data-act="rn-month" data-id="${i}" aria-pressed="${pick === i}" aria-label="${name(i)} ${M[i].year}, ${plural(n, "renewal")} in progress"><span>${n}</span><i style="height:${Math.round(n / top * 88)}px"></i>${name(i, "narrow")}</button>`).join("")}</div>
      <div class="rn-years" style="grid-template-columns:${years.map(y => `minmax(0,${y[1]}fr)`).join(" ")}">${years.map(y => `<span>${y[1] < 2 ? "’" + String(y[0]).slice(2) : y[0]}</span>`).join("")}</div>
      ${pick != null ? `<p><button type="button" class="btn small" id="rnAll" data-act="rn-month" data-id="">Showing ${name(pick)}. Show all</button></p>` : ""}
      <div class="rn-rows"><span class="rn-now" style="left:${at(today())}%"></span>${rows.map(k => {
        const l = at(k.end - START), r = at(k.end), tone = k.late.length ? "bad" : k.n ? "ok" : "idle", starts = k.end - START;
        return `<button type="button" class="rn-tl ${tone}" ${openAttrs(k.y)}><span class="rn-tlh"><b>${esc(k.c.name)}</b><span>${k.late.length ? `<strong class="rn-bad">${k.late.length} late</strong>` : !k.open.length ? `<strong class="rn-ok">All done</strong>` : k.n ? `<strong class="rn-ok">On track</strong>` : starts > today() ? `Starts ${say(starts)}` : "Not started"}<br>${k.left < 0 ? "Renewed" : "Renews"} ${sayNear(k.end)}</span></span><span class="rn-track"><span style="left:${l}%;width:${Math.max(r - l, 1.5)}%"><i style="width:${k.pct}%"></i></span><em style="left:${r}%"></em></span></button>`;
      }).join("") || `<p class="rn-mut">No renewals in progress then.</p>`}</div></div>
      <p class="rn-key"><span>Dashed line: today</span><span>Bar: the ${START} days before a renewal, filled as steps are done</span><span>Dark mark: renewal date</span></p>
      ${after && pick == null ? `<p class="rn-mut">${plural(after, "renewal")} after ${name(MONTHS - 1)} ${M[MONTHS - 1].year} ${after === 1 ? "isn't" : "aren't"} shown.</p>` : ""}${undatedHtml(undated(every))}`;
  }

  const keyOf = q => q.r.id + "|" + q.s.id;
  function todo(){
    const w = who(), every = all(), now = today(), open = every.flatMap(k => k.steps.filter(q => (!q.done && !q.skip) || kept.has(keyOf(q))).map(q => Object.assign(q, {k}))).sort((a, b) => a.due - b.due || a.k.c.name.localeCompare(b.k.c.name));
    if(!every.length) return `<div class="empty"><p>No renewal dates yet. Add one below and its steps show up here.</p></div>${undatedHtml(undated(every))}`;
    const near = f => open.filter(q => !q.done && q.due <= now + 30 && fits(q, f)).length, mine = open.filter(q => fits(q, w)), far = mine.filter(q => q.due > now + 30).length;
    const when = q => q.done ? `<strong class="rn-ok">Done</strong>` : q.due < now ? `<strong class="rn-bad">${plural(now - q.due, "day")} late</strong><small>${sayNear(q.due)}</small>` : q.due === now ? `<strong>Today</strong>` : q.due - now < 14 ? `in ${plural(q.due - now, "day")}<small>${sayNear(q.due)}</small>` : sayNear(q.due);
    const part = (t, from, to) => { const l = mine.filter(q => q.due >= from && q.due <= to); return l.length ? `<section class="rn-sec"><h2>${t} <span>${l.filter(q => !q.done).length}</span></h2><div class="rn-list">${l.map(q => `<div class="rn-row${q.done ? " done" : ""}">${check(q, `, ${q.k.c.name} ${yearLabel(q.k.y)}`)}<button type="button" class="rn-text" ${openAttrs(q.k.y)}><b>${esc(q.s.name)}</b><small>${esc(q.k.c.name)} ${esc(yearLabel(q.k.y))}, ${esc(q.label)}</small></button><span class="rn-due">${when(q)}</span></div>`).join("")}</div></section>` : ""; };
    const chip = (v, l) => `<button type="button" class="rn-chip" id="rnc-${esc(v.replace(":", "-") || "all")}" data-act="rn-who" data-id="${esc(v)}" aria-pressed="${w === v}">${esc(l)} <span>${near(v)}</span></button>`;
    return `<div class="rn-chips" role="group" aria-label="Whose steps">${chip("", "Everyone")}${ROLES.map(r => chip("r:" + r[0], r[1])).join("")}${people().map(p => chip("p:" + p.id, p.name)).join("")}</div>
      ${part("Late", -1e9, now - 1)}${part("Next 7 days", now, now + 7)}${part("Next 30 days", now + 8, now + 30)}${mine.some(q => q.due <= now + 30) ? "" : `<div class="empty"><p>Nothing is due in the next 30 days.</p></div>`}
      ${state.rnLater ? part("Later", now + 31, 1e9) : ""}${far ? `<div><button type="button" class="btn" id="rnLater" data-act="rn-later">${state.rnLater ? "Hide later steps" : `Show ${plural(far, "later step")}`}</button></div>` : ""}${undatedHtml(undated(every))}`;
  }
  const check = (q, more) => `<button type="button" role="checkbox" class="rn-check" id="rnk-${esc(q.r.id)}-${q.s.id}" aria-checked="${q.done}" data-act="rn-tick" data-id="${esc(q.r.id)}" data-step="${q.s.id}" aria-label="${esc(q.s.name + (more || ""))}"></button>`;
  function list(){ loadPref(); return tabs() + (!ready() ? `<div class="empty">Loading renewals…</div>` : {folders, timeline, todo}[home()]()); }

  /* ---------- the checklist in a plan year ---------- */
  let sure = null;   // the renewal whose "Remove renewal date" was pressed once
  function panel(c, y){
    if(!ready()) return `<div class="empty">Loading the checklist…</div>`;
    const k = all().find(x => x.r.id === y.id), team = (c && c.team) || {}, ppl = people(), r = rec(y.id);
    const date = `<label class="rn-date" for="rnDate">Renewal date<input class="field" type="date" id="rnDate" data-rn="date" data-id="${esc(y.id)}" value="${k ? esc(r.date) : ""}" min="2000-01-01" max="2100-12-31"></label>`;
    if(!k) return `<div class="panelhead"><h2>Renewal checklist</h2></div><div class="rn-card rn-head">${date}<p class="rn-mut">The day ${esc(yearLabel(y))} coverage starts. Pick it and nine steps appear, with due dates counted back from it. For a later renewal, add that plan year first.</p></div>`;
    const next = k.late.length ? `, <strong class="rn-bad">${k.late.length} late</strong>` : "";
    return `<div class="panelhead"><h2>Renewal checklist</h2></div>
      <div class="rn-card rn-head">${date}<span class="rn-big">${Math.abs(k.left)} <small>${Math.abs(k.left) === 1 ? "day" : "days"} ${k.left < 0 ? "ago" : "left"}</small></span><div class="rn-prog">${bar(k.pct)}<p class="rn-mut">${k.n} of ${STEPS.length} done${next}. Change the date and every due date moves with it.</p></div></div>
      <div class="rn-list">${k.steps.map(q => `<div class="rn-step${q.done || q.skip ? " done" : ""}">${check(q)}<div><b>${esc(q.s.name)}</b><small>${q.skip ? "Skipped" : q.auto ? `Ticked by the app: ${q.s.when}` : q.done ? `Done${q.at ? " " + sayNear(localDay(new Date(q.at))) : ""}` : `Due ${sayYear(q.due)}${q.due < today() ? `, <strong class="rn-bad">${plural(today() - q.due, "day")} late</strong>` : ""}`}</small>${!q.done && !q.skip && q.s.when ? `<small>Ticks itself when ${q.s.when}</small>` : ""}</div>
        <div class="rn-own"><select class="field rn-sel" id="rno-${q.s.id}" data-rn="owner" data-id="${esc(y.id)}" data-step="${q.s.id}" aria-label="Who has: ${esc(q.s.name)}">${option("", q.usual ? q.usual.name : roleName(q.s.role), !q.own)}${ppl.filter(p => !q.usual || p.id !== q.usual.id || (q.own && q.own.id === p.id)).map(p => option(p.id, p.name, q.own && q.own.id === p.id)).join("")}</select>${q.done ? "" : `<button type="button" class="btn small" id="rns-${q.s.id}" data-act="rn-skip" data-id="${esc(y.id)}" data-step="${q.s.id}" aria-label="${q.skip ? "Put back" : "Skip"}: ${esc(q.s.name)}">${q.skip ? "Put back" : "Skip"}</button>`}</div></div>`).join("")}</div>
      <div class="rn-card"><div class="rn-line"><b>Who works on ${esc(c ? c.name : "this client")}</b><button type="button" class="btn small" id="rnTeam2" data-act="rn-team">${ppl.length ? "Edit team" : "Add your team"}</button></div>
        ${ppl.length ? `<div class="rn-team">${ROLES.map(([id, name]) => `<label for="rnt-${id}">${name}<select class="field rn-sel" id="rnt-${id}" data-rn="team" data-id="${esc(y.clientId)}" data-role="${id}">${option("", "Not set", !person(team[id]))}${[...ppl].sort((a, b) => (b.role === id) - (a.role === id)).map(p => option(p.id, p.name, team[id] === p.id)).join("")}</select></label>`).join("")}</div>` : `<p class="rn-mut">Until you add names, each step shows the role that usually does it.</p>`}</div>
      <div><button type="button" class="btn small danger" id="rnRemove" data-act="rn-remove" data-id="${esc(y.id)}">${sure === y.id ? "Confirm: remove the date and every tick" : "Remove renewal date"}</button></div>`;
  }
  // The status line on the plan year's tool card.
  function status(yid){ if(!ready()) return "Loading…"; const k = all().find(x => x.r.id === yid); return !k ? "No renewal date yet" : !k.open.length ? "All steps done" : `${k.n} of ${STEPS.length} done${k.late.length ? `, ${k.late.length} late` : ""}`; }
  function forChat(yid){
    const k = ready() && all().find(x => x.r.id === yid), out = {on:"Renewal checklist", note:"You can read this checklist but not change it from this chat; the person ticks steps and sets dates on that screen."};
    return k ? Object.assign(out, {renewal_date:k.r.date, today:new Date(today() * DAY).toISOString().slice(0, 10), steps:k.steps.map(q => ({step:q.s.name, due:new Date(q.due * DAY).toISOString().slice(0, 10), status:q.skip ? "skipped" : q.done ? "done" : q.due < today() ? "late" : "open", owner:q.label}))}) : Object.assign(out, {renewal_date:null});
  }

  /* ---------- for the chat, from any screen ---------- */
  const iso = n => new Date(n * DAY).toISOString().slice(0, 10), words = s => String(s || "").trim().toLowerCase();
  // `whose`: "me", "everyone", a role or a name. `client` narrows to one client. Open steps only, soonest due first.
  function steps(whose, clientName, max = 60){
    if(!ready()) throw new Error("The renewal steps are still loading. Try again in a moment.");
    const w = words(whose) || "me", role = ROLES.find(r => r[0] === w || words(r[1]) === w), hits = people().filter(p => words(p.name) === w), near = hits.length ? hits : people().filter(p => words(p.name).includes(w));
    const pick = w === "me" ? mine() : w === "everyone" ? "" : role ? "r:" + role[0] : near.length === 1 ? "p:" + near[0].id : null;
    if(w === "me" && !pick) return {who:"unknown", note:"The person hasn't said what their role is. Ask which one, then call this again with it.", roles:ROLES.map(r => r[1]), team:people().map(p => p.name)};
    if(pick === null) throw new Error(`${near.length ? `More than one person matches "${whose}"` : `Nobody called "${whose}" is on the team list`}. Roles: ${ROLES.map(r => r[1]).join(", ")}. Team: ${people().map(p => p.name).join(", ") || "nobody added yet"}.`);
    const c = words(clientName), found = c ? data.clients.filter(x => words(x.name) === c) : [], some = !c ? null : found.length ? found : data.clients.filter(x => words(x.name).includes(c));
    if(some && !some.length) throw new Error(`No client called "${clientName}" is in the workspace.`);
    const now = today(), dated = all(), in_ = k => !some || some.some(x => x.id === k.c.id), open = dated.filter(in_).flatMap(k => k.open.filter(q => fits(q, pick)).map(q => ({k, q}))).sort((a, b) => a.q.due - b.q.due || a.k.c.name.localeCompare(b.k.c.name));
    const none = undated(dated).filter(x => !some || some.some(y => y.id === x.id)).map(x => x.name);
    return {who:!pick ? "everyone" : pick.startsWith("p:") ? `${person(pick.slice(2)).name} (${roleName(person(pick.slice(2)).role)})` : `${roleName(pick.slice(2))} (every step with that role)`, today:iso(now), late:open.filter(x => x.q.due < now).length, open_steps:open.length,
      steps:open.slice(0, max).map(({k, q}) => ({client:k.c.name, plan_year:yearLabel(k.y), step:q.s.name, due:iso(q.due), days_late:q.due < now ? now - q.due : undefined, renews:k.r.date, has_it:q.label, ticks_itself_when:q.s.when})),
      only_first_listed:open.length > max || undefined, clients_without_a_renewal_date:none.length ? none.slice(0, 40) : undefined, more_without_a_date:none.length > 40 ? none.length - 40 : undefined};
  }
  const chatInfo = () => ready() ? steps("me", "", 25) : {still_loading:true};

  /* ---------- the team window ---------- */
  function teamDialog(){
    if($("rnDlg")) return; const back = document.activeElement && document.activeElement.id, dlg = document.createElement("dialog"); let del = null; dlg.className = "dlg"; dlg.id = "rnDlg"; dlg.setAttribute("aria-labelledby", "rnDlgT");
    dlg.innerHTML = `<form><h2 id="rnDlgT">Your team</h2><p>Add the people you give renewal steps to. Names are only labels. They don't let anyone sign in or see your data.</p><div id="rnPeople"></div>
      <div class="rn-new"><input class="field" id="rnName" maxlength="60" autocomplete="off" placeholder="Name" aria-label="Name"><select class="field rn-sel" id="rnNewRole" aria-label="Role">${ROLES.map(r => option(r[0], r[1])).join("")}</select><button type="submit" class="btn primary">Add</button></div>
      <p class="dlg-err" role="alert" hidden></p><div class="dlg-acts"><button type="button" class="btn" id="rnClose">Close</button></div></form>`;
    document.body.appendChild(dlg); const err = dlg.querySelector(".dlg-err"), name = dlg.querySelector("#rnName"), box = dlg.querySelector("#rnPeople");
    const fail = e => { err.textContent = typeof e === "string" ? e : "That could not be saved. " + ((e && e.message) || "You may not have edit access."); err.hidden = false; };
    const draw = () => { box.innerHTML = people().map(p => `<div class="rn-person"><b>${esc(p.name)}</b><select class="field rn-sel" data-p="${esc(p.id)}" aria-label="Role for ${esc(p.name)}">${ROLES.map(r => option(r[0], r[1], p.role === r[0])).join("")}</select><button type="button" class="btn small danger" data-del="${esc(p.id)}" aria-label="${del === p.id ? "Confirm removing" : "Remove"} ${esc(p.name)}">${del === p.id ? "Confirm" : "Remove"}</button></div>`).join("") || `<p>Nobody added yet.</p>`; };
    // One at a time; the list shows a change once it is saved.
    let busy = false; const run = async (path, value) => { if(busy) return false; busy = true; err.hidden = true; try{ if(!db) throw new Error("You need to be signed in with edit access."); if(value) await db.doc(path).set(value); else await db.doc(path).delete(); const id = path.slice(5); data.team = data.team.filter(p => p.id !== id).concat(value ? [value] : []); return true; }catch(e){ fail(e); return false; }finally{ busy = false; draw(); paint(); const r = $("rnRole"); if(r) r.innerHTML = roleOptions(); } };
    dlg.addEventListener("submit", async e => {
      e.preventDefault(); e.stopPropagation(); const n = name.value.replace(/\s+/g, " ").trim(); if(!n){ fail("Enter a name first."); name.focus(); return; }
      if(people().some(p => p.name.toLowerCase() === n.toLowerCase())){ fail(`${n} is already on the list.`); name.focus(); return; }
      const id = uid(); if(await run("team/" + id, {id, name:n, role:dlg.querySelector("#rnNewRole").value, createdAt:Date.now()})){ if(name.value.replace(/\s+/g, " ").trim() === n) name.value = ""; name.focus(); }
    });
    dlg.addEventListener("change", e => { const p = person(e.target.dataset.p); if(p) run("team/" + p.id, Object.assign({}, p, {role:e.target.value})); });
    dlg.addEventListener("click", async e => { const id = e.target.dataset.del; if(e.target.id === "rnClose") dlg.close(); else if(id && del !== id){ del = id; draw(); box.querySelector(`[data-del="${CSS.escape(id)}"]`)?.focus(); } else if(id){ del = null; await run("team/" + id, null); name.focus(); } });
    dlg.addEventListener("close", () => { dlg.remove(); if(back) $(back)?.focus(); });
    draw(); dlg.showModal(); name.focus();
  }

  /* ---------- drawing and events ---------- */
  let waiting = false; const choosing = () => { const a = document.activeElement, el = $("clientList"); return !!(a && a.tagName === "SELECT" && el && el.contains(a)); };
  const keepFocus = draw => { const a = document.activeElement, id = a && a.id && app.contains(a) ? a.id : null; draw(); if(id && document.activeElement?.id !== id) $(id)?.focus({preventScroll:true}); };
  function paint(){ if(state.view === "clients") keepFocus(listClients); else if(state.view === "year" && state.section === "renewal") keepFocus(viewYearBody); }
  // For saved data arriving: never redraws a menu or date someone is in the middle of. It catches up when they leave the field.
  function refreshView(){
    if(state.view === "clients" && choosing()) waiting = true;
    else if(state.view === "year" && typingInYear()) yearDirty = true;
    else paint();
    const r = $("rnRole"); if(r && r !== document.activeElement) r.innerHTML = roleOptions();   // the team list may have arrived or changed
  }
  // A new date redraws everything but the date field itself, so typing can carry on in it.
  function redate(){
    const card = $("rnDate") && $("rnDate").closest(".rn-head"), t = document.createElement("template"); if(!card) return paint();
    t.innerHTML = panel(client(), year()); const fresh = t.content.querySelector(".rn-head");
    [...card.children].slice(1).forEach(x => x.remove()); while(card.nextSibling) card.nextSibling.remove();
    const rest = []; for(let x = fresh.nextSibling; x; x = x.nextSibling) rest.push(x);
    card.append(...[...fresh.children].slice(1)); card.after(...rest);
  }
  document.addEventListener("focusout", () => { if(waiting) setTimeout(() => { if(waiting && !choosing()){ waiting = false; paint(); } }, 0); });

  function click(act, t){
    if(!act.startsWith("rn-")){ if(act.startsWith("nav-") || act.startsWith("open-")){ kept.clear(); sure = null; } return false; }
    const id = t.dataset.id, step = t.dataset.step;
    if(act !== "rn-remove") sure = null;
    if(act === "rn-view"){ kept.clear(); state.home = id; paint(); }
    else if(act === "rn-month"){ state.rnMonth = id === "" || state.rnMonth === +id ? null : +id; paint(); if(id === "") $("rnv-timeline")?.focus({preventScroll:true}); }
    else if(act === "rn-later"){ state.rnLater = !state.rnLater; paint(); }
    else if(act === "rn-who"){ kept.clear(); state.rnWho = id; paint(); savePref({who:id}); }
    else if(act === "rn-team") teamDialog();
    else if(act === "rn-tick" || act === "rn-skip"){
      const r = rec(id), q = r && all().find(k => k.r.id === id)?.steps.find(x => x.s.id === step); if(!q) return true;
      const v = r["s_" + step] || {}, done = act === "rn-skip" ? (q.skip ? null : "skip") : !q.done;
      if(state.view === "clients") kept.add(id + "|" + step);
      save(id, {["s_" + step]:{done, owner:v.owner || null, at:Date.now(), by:me}});
    }
    else if(act === "rn-remove"){
      if(sure !== id){ sure = id; paint(); return true; }
      sure = null; (turns.get(id) || Promise.resolve()).then(() => db.doc("renewals/" + id).delete()).then(() => { data.renewals = data.renewals.filter(r => r.id !== id); notice("The renewal date was removed."); paint(); $("rnDate")?.focus({preventScroll:true}); }, failed);
    }
    return true;
  }
  document.addEventListener("change", e => {
    const t = e.target, kind = t.dataset.rn; if(!kind) return;
    if(kind === "role"){ const p = t.value.startsWith("p:") ? person(t.value.slice(2)) : null, role = p ? p.role : t.value || null; state.home = homeOf(role); state.rnWho = null; kept.clear(); savePref({role, me:p ? p.id : null, who:null}); paint(); }
    else if(kind === "who"){ state.rnWho = t.value; paint(); }
    else if(kind === "team"){ const c = data.clients.find(x => x.id === t.dataset.id); saveTeam(t.dataset.id, Object.assign({}, c && c.team, {[t.dataset.role]:t.value || null})); }
    else if(kind === "owner"){ const r = rec(t.dataset.id), f = "s_" + t.dataset.step, v = (r && r[f]) || {}; save(t.dataset.id, {[f]:{done:v.done ?? null, owner:t.value || null, at:v.at || null, by:v.by || null}}); }
    else if(kind === "date"){
      if(dayOf(t.value) == null) return;   // half typed, or cleared: the saved date stays until there is a new one
      const yid = t.dataset.id, first = !rec(yid), y = data.years.find(x => x.id === yid), c = y && data.clients.find(x => x.id === y.clientId);
      save(yid, {date:t.value}, redate);
      // With one person in a role, a new client is theirs. Anyone can change it on the checklist.
      if(first && c && !c.team){ const team = {}; for(const [role] of ROLES){ const l = people().filter(p => p.role === role); if(l.length === 1) team[role] = l[0].id; } if(Object.keys(team).length) saveTeam(c.id, team, redate); }
    }
  });
  return {list, head, panel, status, click, forChat, steps, chatInfo, loadPref, refresh:refreshView};
})();
