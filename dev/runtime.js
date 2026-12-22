"use strict";
/* Local stand-in for the `window.claude` object that claude.ai gives an artifact. The server adds it to the page; the app itself never refers to it.
   It covers only what the app uses: db (get, set, update, delete, where, onSnapshot), sample, assets, downloads and user. */
(() => {
  if(window.claude) return;
  const H = {"x-benefits-local":"1"}, fail = (code, message, text) => Object.assign({code, message}, text ? {text} : {});
  const api = async (url, o = {}) => { const r = await fetch(url, Object.assign({}, o, {headers:Object.assign({}, H, o.headers)})); if(!r.ok) throw fail(r.status === 413 ? "too_large" : "upstream_error", ((await r.json().catch(() => null)) || {}).message || "The local server did not answer."); return r.json(); };

  /* ---------- db ---------- */
  const freeze = v => { if(v && typeof v === "object" && !Object.isFrozen(v)){ Object.values(v).forEach(freeze); Object.freeze(v); } return v; }, copy = v => JSON.parse(JSON.stringify(v));
  const subs = new Set(), tabs = "BroadcastChannel" in window ? new BroadcastChannel("benefits-local-db") : null; let docs = null;
  const parent = p => p.slice(0, p.lastIndexOf("/")), snapOf = p => ({id:p.slice(p.lastIndexOf("/") + 1), exists:!!docs[p], data:() => docs[p], metadata:{fromCache:false}});
  const OPS = {"==":(a, b) => a === b, "!=":(a, b) => a !== b, "<":(a, b) => a < b, "<=":(a, b) => a <= b, ">":(a, b) => a > b, ">=":(a, b) => a >= b, "in":(a, b) => b.includes(a)};
  function put(path, value){ if(value == null) delete docs[path]; else docs[path] = freeze(value); for(const s of [...subs]) if(s.at === path || s.at === parent(path)) s.fire(); }
  async function write(path, value){ const v = value == null ? null : copy(value); await api("/api/db", {method:"PUT", body:JSON.stringify({path, value:v})}); put(path, v); tabs?.postMessage({path, value:v}); }
  if(tabs) tabs.onmessage = e => { if(docs) put(e.data.path, e.data.value); };
  function listen(at, read, cb){ const s = {at, on:true, fire:() => setTimeout(() => { if(s.on) cb(read()); }, 0)}; subs.add(s); s.fire(); return () => { s.on = false; subs.delete(s); }; }
  function query(at, tests, sort, max){
    const read = () => { let l = Object.keys(docs).filter(p => parent(p) === at).map(snapOf).filter(d => tests.every(t => t(d.data()))); if(sort) l.sort((a, b) => { const x = a.data()[sort[0]], y = b.data()[sort[0]]; return (x < y ? -1 : x > y ? 1 : 0) * sort[1]; }); if(max) l = l.slice(0, max); return {docs:l, size:l.length, empty:!l.length, metadata:{fromCache:false}}; };
    return {where:(f, op, v) => { if(!OPS[op]) throw new Error(`The local database has no "${op}" filter.`); return query(at, [...tests, d => OPS[op](d[f], v)], sort, max); }, orderBy:(f, dir) => query(at, tests, [f, dir === "desc" ? -1 : 1], max), limit:n => query(at, tests, sort, n), get:async () => read(), onSnapshot:cb => listen(at, read, cb)};
  }
  const db = {collection:p => query(p, []), doc:p => ({get:async () => snapOf(p), set:v => write(p, v), update:v => docs[p] ? write(p, Object.assign({}, docs[p], v)) : Promise.reject(fail("not_found", "That record is no longer there.")), delete:() => write(p, null), onSnapshot:cb => listen(p, () => snapOf(p), cb)})};

  /* ---------- asking Claude ---------- */
  const base64 = blob => new Promise((ok, no) => { const f = new FileReader(); f.onload = () => ok(f.result.split(",")[1]); f.onerror = no; f.readAsDataURL(blob); });
  // One request, read as it is written. Resolves {content, stop}; content keeps every block so it can be sent back with tool results.
  async function round(payload, signal, onText){
    const r = await fetch("/api/sample", {method:"POST", headers:H, body:JSON.stringify(payload), signal});
    if(!r.ok){ const m = ((await r.json().catch(() => null)) || {}).message; throw fail(r.status === 401 ? "not_granted" : r.status === 429 ? "rate_limited" : r.status === 413 ? "prompt_too_large" : "upstream_error", m || "Claude could not be reached."); }
    const content = [], reader = r.body.pipeThrough(new TextDecoderStream()).getReader(); let buf = "", stop = "";
    for(;;){
      const {done, value} = await reader.read(); if(done) break; buf += value; const lines = buf.split("\n"); buf = lines.pop();
      for(const line of lines){
        if(!line.startsWith("data:")) continue; const e = JSON.parse(line.slice(5)), b = content[e.index], d = e.delta;
        if(e.type === "content_block_start"){ content[e.index] = Object.assign({}, e.content_block); if(e.content_block.type === "tool_use") content[e.index].input = ""; }
        else if(e.type === "content_block_delta"){ if(d.type === "text_delta"){ b.text += d.text; onText(d.text); } else if(d.type === "input_json_delta") b.input += d.partial_json; else if(d.type === "thinking_delta") b.thinking += d.thinking; else if(d.type === "signature_delta") b.signature = d.signature; }
        else if(e.type === "content_block_stop"){ if(b.type === "tool_use") b.input = b.input ? JSON.parse(b.input) : {}; }
        else if(e.type === "message_delta") stop = d.stop_reason || stop;
        else if(e.type === "error") throw fail(e.error.type === "rate_limit_error" ? "rate_limited" : "upstream_error", e.error.message);
      }
    }
    if(!stop) throw fail("upstream_error", "The answer stopped part-way.");
    return {content:content.filter(Boolean), stop};
  }
  async function sample(input, o = {}, system){
    const turns = typeof input === "string" ? [{role:"user", content:input}] : input, messages = []; let text = "";
    for(const t of turns){ const last = messages[messages.length - 1]; if(last && last.role === t.role) last.content.push({type:"text", text:t.content}); else messages.push({role:t.role, content:[{type:"text", text:t.content}]}); }
    const images = o.images ? (o.images instanceof Blob ? [o.images] : [...o.images]) : [];
    if(images.length) messages[messages.length - 1].content.unshift(...await Promise.all(images.map(async b => ({type:"image", source:{type:"base64", media_type:b.type, data:await base64(b)}}))));
    const tools = (o.tools || []).map(t => ({name:t.name, description:t.description, input_schema:t.inputSchema || {type:"object", properties:{}}})), MAX = 10;
    try{
      for(let n = 1; ; n++){
        let fresh = true; const {content, stop} = await round({tier:o.modelTier || "default", system, messages, tools, lastRound:tools.length > 0 && n === MAX}, o.signal, delta => { const d = fresh && text ? "\n\n" + delta : delta; fresh = false; text += d; try{ o.onText && o.onText({text, delta:d}); }catch(e){ console.error(e); } });
        if(stop === "refusal") throw fail("refused", "Claude declined this request.");
        const calls = content.filter(b => b.type === "tool_use");
        if(stop !== "tool_use" || !calls.length){ if(!text.trim()) throw fail("empty_completion", "Claude sent no text."); return {text, truncated:stop === "max_tokens", modelTierApplied:o.modelTier || "default"}; }
        messages.push({role:"assistant", content}, {role:"user", content:await Promise.all(calls.map(async c => {
          try{ const out = await o.tools.find(t => t.name === c.name).execute(c.input, {signal:o.signal}); return {type:"tool_result", tool_use_id:c.id, content:typeof out === "string" ? out : JSON.stringify(out === undefined ? null : out)}; }
          catch(e){ return {type:"tool_result", tool_use_id:c.id, is_error:true, content:"Error: " + ((e && e.message) || e)}; }
        }))});
      }
    }catch(e){ throw o.signal && o.signal.aborted ? fail("cancelled", "Stopped.", text) : e && e.code && typeof e.code === "string" ? (text && e.code !== "refused" ? Object.assign(e, {text}) : e) : fail("upstream_error", (e && e.message) || "Claude could not be reached.", text); }
  }
  sample.json = async (input, o) => {
    const {text, truncated} = await sample(input, o, "Your reply is read by a program. Reply with one JSON value and nothing else."), fence = text.match(/```(?:json)?\s*([\s\S]*?)```/), a = text.search(/[[{]/), z = Math.max(text.lastIndexOf("}"), text.lastIndexOf("]"));
    for(const t of [text, fence && fence[1], a >= 0 && z > a && text.slice(a, z + 1)]) if(t) try{ return JSON.parse(t); }catch(e){}
    throw fail("invalid_json", truncated ? "The answer was cut short." : "Claude's answer could not be read.", text);
  };
  sample.limits = async () => ({maxPromptBytes:262144, images:{maxCount:8, maxInputBytes:20e6, mediaTypes:["image/jpeg","image/png","image/webp","image/gif"]}, tools:{maxCount:32}, modelTiers:["default","complex","quick"]});

  /* ---------- the rest ---------- */
  const assets = {upload:blob => api("/api/assets", {method:"POST", headers:{"content-type":blob.type || "application/octet-stream"}, body:blob})};
  const downloads = {save:async ({filename, data}) => { const a = document.createElement("a"), u = URL.createObjectURL(data instanceof Blob ? data : new Blob([data])); a.href = u; a.download = filename; a.click(); setTimeout(() => URL.revokeObjectURL(u), 60000); }};
  const user = {id:async () => "local-user", canEdit:async () => true, profiles:async ids => Object.fromEntries(ids.map(i => [i, {name:"You (local copy)"}]))};
  const ready = {db:api("/api/db").then(d => { docs = d; Object.values(docs).forEach(freeze); return db; }), sample, assets, downloads, user};
  window.claude = {use:async name => { try{ return (await ready[name]) || null; }catch(e){ console.error(e); return null; } }};

  /* ---------- the local button in the header: where the data is, and the API key ---------- */
  function settings(status, done){
    const dlg = document.createElement("dialog"); dlg.className = "dlg"; dlg.setAttribute("aria-labelledby", "localTitle");
    dlg.innerHTML = `<form><h2 id="localTitle">${status.ai ? "Claude is on" : "Turn on Claude"}</h2>
      <p>Extraction, chat, drafting and designs use Claude through your own Anthropic API key. Usage is billed to that key. Create one in the Claude Console, under API keys.</p>
      <p><input class="field" style="width:100%;box-sizing:border-box" type="password" id="localKey" autocomplete="off" spellcheck="false" aria-label="Anthropic API key" placeholder="${status.ai ? "Paste a new key to replace the saved one" : "sk-ant-…"}"></p>
      <p>The key is saved in the .env file on this computer. Your work is saved in <span id="localData" style="overflow-wrap:anywhere"></span>. What you ask Claude to read is sent to Anthropic. Nothing else leaves this computer.</p>
      <p class="dlg-err" role="alert" hidden></p>
      <div class="dlg-acts">${status.ai ? '<button type="button" class="btn" id="localOff">Turn off Claude</button>' : ""}<button type="button" class="btn" id="localNo">Cancel</button><button type="submit" class="btn primary">Save key</button></div></form>`;
    dlg.querySelector("#localData").textContent = status.data || "dev/data"; document.body.appendChild(dlg);
    const err = dlg.querySelector(".dlg-err"), input = dlg.querySelector("#localKey"), show = m => { err.textContent = m; err.hidden = false; };
    const send = async key => { try{ const s = await api("/api/key", {method:"POST", body:JSON.stringify({key})}); done(s.ai); dlg.close(); }catch(e){ show(e.message || "The key could not be saved."); } };
    dlg.addEventListener("close", () => dlg.remove()); dlg.querySelector("#localNo").onclick = () => dlg.close();
    if(status.ai) dlg.querySelector("#localOff").onclick = () => send("");
    dlg.querySelector("form").addEventListener("submit", e => { e.preventDefault(); input.value.trim() ? send(input.value.trim()) : show("Paste your API key first."); });
    dlg.showModal(); input.focus();
  }
  addEventListener("DOMContentLoaded", async () => {
    const status = await api("/api/status").catch(() => ({})), b = document.createElement("button"), theme = document.querySelector(".theme");
    const paint = () => { b.textContent = status.ai ? "Local copy" : "Turn on Claude"; b.title = status.ai ? "Claude is on. Change your API key" : "Add your API key to use Claude"; };
    b.type = "button"; b.id = "localCopy"; b.className = "btn small"; b.style.marginLeft = "auto"; paint();
    b.onclick = () => settings(status, ai => { status.ai = ai; paint(); });
    if(theme){ theme.style.marginLeft = "0"; theme.before(b); } else document.body.appendChild(b);
  });
})();
