/* Tooway Warehouse - tools/warehouse/warehouse.js

   Stock in and out of the Tooway warehouse: inbound new stock (GRN) and site
   returns (SRN), outbound to sites and 3rd parties (OBN) with a printed A4
   note, cable drums by reading, pins and minimums for the Overview.

   Reads and writes only through DB.wh* in tools/_lib/db.js; every save is one
   server-side RPC (see supabase/NNN_tooway_warehouse.sql), so note numbers,
   drum readings and stock moves land together or not at all. */
/* ================= DATA · live, through DB.wh* in tools/_lib/db.js =================
   Nothing is kept in the page: every save is one RPC (wh_inbound / wh_outbound,
   numbered and applied in one transaction on the server), then the page reloads
   what the server holds. The shapes below (lines = stock items, tickets = notes)
   are the same ones the approved mock-up rendered from. */
const MC = new Map();   // Material Codes: code -> {code,name,cat (raw type)}
const SHORT = {'BB,MPT,EXT,BB accs':'Baseband','Com & Filters':'Combiners','H & E SFP':'SFP','AAU & AIR':'AAU','CenRF IBS':'IBS','RRU PWR':'RRU PWR','PWR':'Power','Radio':'RRU','Jumpers':'Jumpers','Antenna':'Antenna','Fibers':'Fibers','IP':'IP','TX':'TX','BBU':'BBU','Civil':'Civil'};
const TYPE_OF = Object.fromEntries(Object.entries(SHORT).map(([k,v])=>[v,k]));   // short category -> Material Codes type
const CATS = ['RRU','AAU','Antenna','Baseband','BBU','Fibers','Jumpers','Cables','Power','RRU PWR','SFP','IP','TX','Combiners','IBS','Civil','Other'];
const shortCat = c => SHORT[c] || c || 'Other';
const CONDS=['Good','Faulty','Scrap'];
let PROJECTS=[], SITES={};
/* note id + item id -> wh_lines.id, filled as the notes are read */
const LID=new Map();
/* the quantity each inbound line booked in, by the same key: an inbound note's items are bare ids, and its printed
   copy needs what the line said, not what is left of the item today */
const LQ=new Map();
/* outbound wh_lines.id -> how much of it has already been returned */
const RET=new Map();
/* and WHICH notes it came back on, with their dates. The sum alone
   answers "how much is still out"; the note answers "when", which is
   the other half of what a line needs to say. */
const RETN=new Map();
const pad=(n,w=2)=>String(n).padStart(w,'0');
/* local wall clock, HH:MM, which is what <input type="time"> wants and
   what he reads off the clock on the wall */
const nowHM=()=>{const d=new Date();return pad(d.getHours())+':'+pad(d.getMinutes())};
let lines=[], tickets=[], pins=new Set(), mins={}, newMats=new Map(), proj='';
/* The warehouses stock comes from. Loaded with everything else; empty
   until 053 is run, which is survivable - the field just offers nothing
   to pick and takes whatever is typed. */
/* ONE LOOKUP MECHANISM, FIVE LISTS. There were four tables of one column
   and a fifth list with nowhere to live, each with its own "+ new"
   behaviour. 059 made them one table keyed by kind; this makes them one
   component and one add. A list that has not been migrated yet is simply
   empty, and an empty list still takes whatever is typed. */
const LOOK={project:[],party:[],source:[],vendor:[],location:[],purpose:[]};
const lookList=k=>LOOK[k]||[];
/* THERE WERE TWO OF THESE AND THAT WAS THE PROBLEM.

   lookBox was an <input> backed by a <datalist> - "no modal, no separate
   + new button to forget to wire up", which read well and was true. Then
   askProject was written as a <select> carrying a literal "+ New
   project…" option, hardcoded to project in four places, and lookBox was
   never removed. So the tool asked the same question two different ways
   depending on which field you were standing in: Project showed
   "+ New project…", 3rd Party Company showed a type-ahead with nothing
   at the bottom, and Purpose was six words compiled into the page.

   The select wins - it is the one that shows you there is an add. This is
   that component, kind-aware, and it is the only one. Every list goes
   through it: project, party, purpose, vendor, source, location.

   THE CURRENT VALUE IS ALWAYS AN OPTION, even when the list has never
   heard of it. A note written before its list existed, a bin that came
   in from the Excel import, a purpose typed years ago - a select that
   silently dropped those would silently rewrite them to whatever its
   first option happened to be. */
const LOOKLABEL={project:'project',party:'company',source:'warehouse',
  vendor:'vendor',location:'bin',purpose:'purpose'};
const NEWOPT=k=>'+new:'+k;
const isNewOpt=v=>typeof v==='string'&&v.startsWith('+new:');
/* AND TAKING ONE OFF. A value typed into a list stayed there for
   ever - a project spelled two ways, a vendor entered as a test - and
   the next person picks the wrong one of the pair. It sits beside the
   add, in the same box, because adding and removing a value from a
   list is one job and splitting it across two places is how this file
   ended up with two lookup mechanisms the first time. */
const DELOPT=k=>'-del:'+k;
const isDelOpt=v=>typeof v==='string'&&v.startsWith('-del:');
function pickBox(kind,o){
  o=o||{};
  const v=o.value==null?'':String(o.value), list=lookList(kind);
  const kept=v&&!list.includes(v);
  return `<select class="in${o.cls?' '+o.cls:''}"${o.id?' id="'+o.id+'"':''} ${o.extra||''}>`
    + `<option value=""${v?'':' selected'}>${esc(o.first||'Pick a '+(LOOKLABEL[kind]||kind)+'…')}</option>`
    + (kept?`<option selected>${esc(v)}</option>`:'')
    + list.map(x=>`<option${x===v?' selected':''}>${esc(x)}</option>`).join('')
    + `<option value="${NEWOPT(kind)}">+ New ${esc(LOOKLABEL[kind]||kind)}…</option>`
    /* removing a value: ⚙ Settings (30 Nov 2026) - not from inside a dropdown */
    + `</select>`;
}
/* REMEMBERING A NAME IS NEVER ALLOWED TO FAIL THE THING THAT USED IT -
   which was true, and was implemented as catch(e){}, which is a
   different thing. A bare catch does not mean "this is allowed to
   fail", it means "nobody will ever be told whether it did".

   That is what 065 was needed for. wh_lookups had a CHECK constraint
   naming five kinds, 'purpose' was not one of them, so Postgres refused
   the insert - and the page said "added", because the Add button toasted
   success on the line after the catch regardless. The name was gone on
   the next load with nothing anywhere saying why. 065 widens the
   constraint; this is the part 065 cannot fix.

   So it still never throws at its caller, and it now RETURNS what
   happened. added:false with no why is "nothing to do". ok:false means
   the row was not written, and whoever asked has to decide whether that
   matters to them - for the Add button it is the whole point, for a
   note that has already been filed it is a footnote on a success. */
async function lookAdd(kind,name){
  name=String(name==null?'':name).trim();
  if(!name) return {ok:true,added:false};
  if(lookList(kind).includes(name)) return {ok:true,added:false};
  try{ await DB.whAddLookup(kind,name);
    LOOK[kind].push(name); LOOK[kind].sort((a,b)=>a.localeCompare(b));
    return {ok:true,added:true}; }
  catch(e){ return {ok:false,added:false,why:(e&&e.message)||String(e)}; }
}

/* WHAT HAS COME IN AGAINST ONE RESERVATION.

   Cable arrives in bulk against a single reservation and is booked in
   drum by drum: one reservation can be 5,000 m, which is ten 500 m
   drums, and some of his run past fifteen. Booking the eleventh, the
   question is always the same - how much of it is in, and how many
   drums is that - and until now the only way to answer it was to
   count the rows by eye, on a note that is still being typed.

   So it counts both sides: what is already in stock against that
   reservation, and what the rows on screen will add. Drum length is
   taken from the ORIGINAL readings, not the current ones, because the
   question is what was received - a drum that has since been cut down
   was still delivered full. */
function rsvTotals(res,rows){
  const k=String(res==null?'':res).trim(); if(!k) return null;
  const t={key:k,inQty:0,inDrums:0,inRows:0,addQty:0,addDrums:0,addRows:0,uom:''};
  const uomOf=x=>t.uom||(t.uom=x||'');
  lines.forEach(L=>{ if(String(L.res||'').trim()!==k) return;
    t.inRows++; if(L.drum){ t.inDrums++; t.inQty+=Math.max(0,(+L.drum.origUpper||0)-(+L.drum.origLower||0)); }
    else t.inQty+=+L.qty||0;
    uomOf(L.drum?'M':L.uom); });
  (rows||[]).forEach(r=>{ if(String(r.res||'').trim()!==k) return;
    t.addRows++; if(r.drum){ t.addDrums++; t.addQty+=Math.max(0,(+r.drum.upper||0)-(+r.drum.lower||0)); }
    else t.addQty+=+r.qty||0;
    uomOf(r.drum?'M':r.uom); });
  t.qty=t.inQty+t.addQty; t.drums=t.inDrums+t.addDrums; t.rows=t.inRows+t.addRows;
  return t;
}
/* "10 drums" when they are drums, "10 items" when they are not */
const rsvCount=t=>t.drums?fmt(t.drums)+' drum'+(t.drums===1?'':'s'):fmt(t.rows)+' item'+(t.rows===1?'':'s');
function rsvLine(t){
  if(!t||!t.rows) return '';
  const both=t.inRows&&t.addRows;
  return '<div class="rsvroll"><span class="rsv">RSV '+esc(t.key)+'</span>'
    +'<b>'+fmt(t.qty)+' '+esc(t.uom||'EA')+'</b><span class="n">'+rsvCount(t)+'</span>'
    +(both?'<span class="sp2">in stock '+fmt(t.inQty)+' on '+(t.inDrums||t.inRows)
        +' · this note '+fmt(t.addQty)+' on '+(t.addDrums||t.addRows)+'</span>'
      :t.addRows?'<span class="sp2">all of it on this note</span>'
      :'<span class="sp2">already in stock</span>')+'</div>';
}
/* every reservation the rows on screen mention, in the order typed */
function rsvStrip(rows){
  const seen=[];
  (rows||[]).forEach(r=>{ const k=String(r.res||'').trim(); if(k&&!seen.includes(k)) seen.push(k); });
  if(!seen.length) return '';
  return seen.map(k=>rsvLine(rsvTotals(k,rows))).join('');
}
const condChip=c=>c&&c!=='Good'?`<span class="st ${c==='Faulty'?'short':'out'}" style="margin-left:6px">${c.toUpperCase()}</span>`:'';
const isDummy=sn=>/^DMY-/.test(sn||'');
/* WHERE IT CAME FROM. A different question from where it is now, and a
   different one again from who owns it - vendor. REDEP has no warehouse
   behind it, which is the whole meaning of the word, so it says REDEP
   rather than leaving the space blank and looking like missing data.
   Empty until 056 and 057 are run, because the columns do not exist in
   the database yet; an empty chip is correct then, not broken. */
function originOf(L){
  if(!L) return '';
  if(L.source==='redep') return '<span class="chip org rd">REDEP</span>';
  if(L.source==='local') return '<span class="chip org lp">Local purchase</span>';
  /* A RETURN'S ORIGIN IS A SITE, and it had none of this until now.
     originOf was already called in both outbound hit lists, but it
     could only answer for a warehouse, a REDEP or a local purchase - so
     a unit that came back off a site, which is most of what he is
     picking between, drew nothing at all and read as missing data.
     The ID is what he matches against the paper; the name is what tells
     him which site that is. Both, when both are known. */
  if(L.fromSite) return '<span class="chip org st" title="returned from '
    +esc(L.fromSiteName||L.fromSite)+'">'+esc(L.fromSite)
    +(L.fromSiteName?' · '+esc(L.fromSiteName):'')+'</span>';
  if(L.fromWh) return '<span class="chip org">'+esc(L.fromWh)+'</span>';
  return '';
}
/* A serial that is already on something else. THIS WARNS AND DOES NOT
   REFUSE, deliberately. The same serial really does come back: a unit
   returned and booked in again, a label misread off a worn plate, two
   units from one batch stamped alike. wh_items_sn is a plain index and
   not a unique one for that reason, and the warehouse has to be able to
   write down what it is actually holding rather than what would validate.
   So this says where the other one is and lets the entry stand.
   Dummies are skipped: wh_next('DMY') hands out a fresh number each
   time, so two of those matching would be noise, not news. */
const snTwin=(sn,exceptId)=>{ const v=(sn||'').trim().toLowerCase();
  if(!v||isDummy(sn)) return null;
  return lines.find(L=>L.sn&&L.sn.trim().toLowerCase()===v&&L.id!==exceptId)||null; };
const twinSays=t=>`<span class="mstate" style="color:var(--warn)">● serial already on ${esc(t.code||t.name)}${t.inTicket?' · '+esc(t.inTicket):''} - saved anyway</span>`;
/* Updated in place rather than by redrawing the table. drawRows() replaces
   the whole tbody, so calling it from the serial box would destroy the
   element the user is tabbing into. */
function snWarn(i,which){ const rows=which?nDn.rows:nIn.rows, r=rows[i]; if(!r) return;
  const e=$('#snw'+which+'_'+i); if(!e) return;
  const t=snTwin(r.sn, r.lineId||undefined); e.innerHTML=t?twinSays(t):''; }
const snHtml=sn=>isDummy(sn)?`<span class="dmy">${esc(sn)}</span>`:esc(sn||'—');
const today=()=>{ const d=new Date(); return new Date(d.getTime()-d.getTimezoneOffset()*6e4).toISOString().slice(0,10); };
/* the name written on notes: the person's display name (ACCESS_NAMES), not the username they sign in with */
const ME=()=>{ try{ return (window.Access&&(Access.currentName?Access.currentName():Access.currentUser&&Access.currentUser()))||''; }catch(e){ return ''; } };
const OWNER=()=>{ try{ return !!(window.Access&&Access.isOwner&&Access.isOwner()); }catch(e){ return false; } };
/* VIEW ONLY FOR EVERYONE BUT THE OWNER (23 Dec 2026). He asked that only he can change the warehouse and that
   Tooway people can see it. So for anyone else the page is a viewer: no new notes, no edits, no deletes, no
   pins or minimums, and the Materials and Settings tabs are not shown at all - the controls for them are not drawn (WH_EDITS, at the end of this
   file, and #wh-ro in the page's CSS), and every write is refused here before it is sent. Printing, the
   Inbox, the issued-notes lists, search, filters and Excel exports stay. Migration 087 refuses the same
   writes in the database for anyone but the owner, so this is the courtesy and that is the guard. */
const CAN_EDIT=()=>OWNER();
const VIEW_ONLY='View only - only the owner can change the warehouse.';
function roPane(sel,what){ const p=$(sel); if(p) p.innerHTML=`<div class="ropane"><b>View only</b><span>Pick ${what} on the left to see it. Only the owner can add or change notes.</span></div>`; }
const siteKey=s=>String(s==null?'':s).toUpperCase().replace(/[^A-Z0-9]/g,'');
const siteLookup=id=>SITES[siteKey(id)]||'';
/* Same index the Austin SWAP page built from Site Access: id (and other ids) -> name. */
function buildSiteIndex(ds){
  const idx={}; if(!ds||!Array.isArray(ds.cols)||!Array.isArray(ds.rows)) return idx;
  const at=n=>ds.cols.findIndex(c=>String(c||'').trim().toLowerCase()===n);
  const idCols=['site_id','siteid','site id','other_site_ids'].map(at).filter(i=>i>=0);
  const nameCol=['site_name','sitename','site name'].map(at).find(i=>i>=0);
  if(!idCols.length||nameCol==null||nameCol<0) return idx;
  ds.rows.forEach(r=>{ const nm=String(r[nameCol]==null?'':r[nameCol]).trim(); if(!nm) return;
    idCols.forEach(c=>String(r[c]==null?'':r[c]).split(/[,;/]+/).forEach(one=>{ const k=siteKey(one); if(k&&!idx[k]) idx[k]=nm; })); });
  return idx;
}
/* wDummy is gone with the buttons that called it. He types dummy
   serials himself, so the warehouse no longer hands them out - but
   isDummy stays, because the Inventory tab still has to be able to show
   and filter which serials are placeholders. That is a question about
   stock on a shelf, not about the box he is typing into. */

function fromDB(d){
  lines=d.items.map(r=>({id:r.id,code:r.code||'',name:r.name,cat:r.cat||'Other',uom:r.uom||'EA',qty:+r.qty,sn:r.sn||'',loc:r.bin||'',project:r.project||'',
    status:r.status,source:r.source==='direct'?'pending':r.source,pending:r.source==='direct',cond:r.cond||'',
    vendor:r.vendor||'',pack:r.pack||'',fromWh:r.from_wh||'',remarks:r.remarks||'',fromDrum:r.from_drum||'',
    reconciled:r.reconciled_at||'',
    inTicket:r.in_note||'',inDate:r.in_date||'',fromSite:r.from_site||'',fromSiteName:r.from_site_name||'',res:r.reservation_no||'',
    outTicket:r.out_note||'',outDate:r.out_date||'',site:r.site_id||'',siteName:r.site_name||'',party:r.party||'',isNew:!!r.is_new,
    /* 068: a returned piece can be NAMED before it is MEASURED, so a
       drum whose readings are still null is marked pending rather
       than drawn as a 0-0 drum holding nothing. */
    drum:r.drum_name?{name:r.drum_name,pending:r.drum_upper==null,lower:+r.drum_lower,cur:+r.drum_upper,
      upper:+(r.orig_upper!=null?r.orig_upper:r.drum_upper),
      origLower:+(r.orig_lower!=null?r.orig_lower:r.drum_lower),
      origUpper:+(r.orig_upper!=null?r.orig_upper:r.drum_upper),cuts:[]}:null,
    read:r.read_start!=null?{start:+r.read_start,end:+r.read_end}:null}));
  const byId=new Map(lines.map(L=>[L.id,L])), K={GRN:'IN',SRN:'RT',OBN:'DN',RTN:'RN'};
  tickets=d.notes.map(n=>({id:n.id,type:K[n.kind],date:n.note_date,time:(n.note_time||'').slice(0,5),project:n.project||'',res:n.reservation_no||'',ref:n.ref||'',site:n.site_id||'',siteName:n.site_name||'',
    removed:n.removed_on||'',reverses:n.reverses||'',dest:n.dest||'site',party:n.party||'',purpose:n.purpose||'',partyRef:n.party_ref||'',by:n.by_name||'',requestedBy:n.requested_by||'',
    receiver:n.receiver||'',vehicle:n.vehicle||'',driver:n.driver||'',driverNic:n.driver_nic||'',contact:n.contact||'',issuedBy:n.issued_by||'',issuedContact:n.issued_contact||'',items:[]}));
  const tb=new Map(tickets.map(t=>[t.id,t]));
  /* stale entries would point at lines that no longer exist */
  LID.clear(); LQ.clear(); RET.clear();
  RETN.clear();
  const noteDate=new Map(d.notes.map(n=>[n.id,n.note_date]));
  d.lines.forEach(x=>{ if(x.returns_line==null) return;
    const k=+x.returns_line;
    RET.set(k,(RET.get(k)||0)+(+x.qty||0));
    if(!RETN.has(k)) RETN.set(k,[]);
    RETN.get(k).push({note:x.note_id,date:noteDate.get(x.note_id)||'',qty:+x.qty||0,
      cond:(byId.get(x.item_id)||{}).cond||'',itemId:x.item_id}); });
  d.lines.slice().sort((a,b)=>a.line_no-b.line_no).forEach(x=>{ const t=tb.get(x.note_id), L=byId.get(x.item_id); if(!t||!L) return;
    /* LID maps an item id to the id of the LINE that put it on this note.
       An inbound note's items are bare ids and an outbound note's are
       objects; taking one line off needs the line's own id either way,
       and wh_lines.id is the only thing that identifies a line. */
    LID.set(t.id+'|'+L.id, x.id);
    LQ.set(t.id+'|'+L.id, +x.qty);
    if(t.type!=='DN'){ t.items.push(L.id); return; }
    const cut=x.cut_from!=null?{from:+x.cut_from,to:+x.cut_to}:null;
    t.items.push({lineId:L.id,lid:x.id,qty:+x.qty,cut,remarks:x.remarks||''});
    if(L.drum&&cut) L.drum.cuts.push({ticket:t.id,date:t.date,site:t.site||t.party,from:cut.from,to:cut.to,len:+x.qty}); });
  /* THE NOTE'S SITE IS NOW ITS ROWS' SITE. Nothing writes
     wh_notes.site_id for an inbound any more, so a return would title
     itself "Returned from  ·" - blank, looking like lost data. Where
     the rows agree on one site the note shows it, exactly as before.
     Where they do not, it says how many rather than picking one row's
     answer and presenting it as the note's. Old notes already carrying
     a site keep it: this only fills a blank. */
  tickets.forEach(t=>{ if(t.type==='DN'||t.site) return;
    const m=new Map();
    t.items.forEach(x=>{ const L=byId.get(x.lineId??x); if(L&&L.fromSite) m.set(L.fromSite,L.fromSiteName||''); });
    if(!m.size) return;
    t.sites=[...m.keys()];
    if(m.size===1){ t.site=t.sites[0]; t.siteName=m.get(t.site)||''; }
    else { t.siteName=m.size+' sites'; }
  });
  pins=new Set(d.materials.filter(m=>m.pinned).map(m=>m.code));
  mins={}; d.materials.forEach(m=>{ if(+m.min_qty>0) mins[m.code]=+m.min_qty; });
  for(const k in LOOK) LOOK[k].length=0;
  (d.lookups||[]).forEach(x=>{ if(LOOK[x.kind]) LOOK[x.kind].push(x.name); });
  for(const k in LOOK) LOOK[k].sort((a,b)=>a.localeCompare(b));
  /* the names the rest of the page already reads */
  PROJECTS=LOOK.project;
  newMats=new Map(); lines.filter(L=>L.isNew&&L.code&&!MC.has(L.code)).forEach(L=>{ if(!newMats.has(L.code)) newMats.set(L.code,{code:L.code,name:L.name,cat:L.cat,first:L.inDate||L.outDate}); });
}
/* A REFRESH MUST NOT TAKE THE FORM AWAY WHILE HE IS TYPING IN IT.

   The subscription re-rendered everything on every database change,
   and db.js runs a periodic reconcile besides. Either one landing
   mid-entry redrew the form from the server and his half-typed note
   was gone - no error, no undo, nothing saying what happened.

   LENGTHENING THE INTERVAL WOULD MAKE IT RARER, NOT FIXED, and rarer
   is worse: a thing that eats your work twice a day teaches you to
   save often, a thing that eats it twice a month catches you out.

   So a refresh that arrives while a form is open and dirty is HELD.
   The bar says so - quietly, at the bottom, not as a dialog - and it
   lands the moment he saves, clears or closes. He can also take it
   immediately, which is the right button to offer someone who has
   just realised they are editing something stale. */
let pendingSync=false;
function formDirty(){
  if(document.querySelector('.esh')) return true;          /* any sheet or dialog */
  if(IMP||IMPO) return true;                                /* an import mid-paste */
  if(nIn&&(nIn.edit||nIn.rows.some(r=>Object.keys(r).length))) return true;
  if(nDn&&(nDn.edit||nDn.rows.some(r=>Object.keys(r).length))) return true;
  if(RTN) return true;                                      /* a return being filled */
  return false;
}
function syncArrived(){
  if(!formDirty()) return reload();
  pendingSync=true; drawSyncBar();
}
/* called wherever a form stops being a form */
function syncSettle(){
  if(!pendingSync) return false;
  pendingSync=false; drawSyncBar();
  reload(); return true;
}
function syncNow(){ pendingSync=false; drawSyncBar(); reload(); }
function drawSyncBar(){
  const b=$('#syncBar'); if(!b) return;
  b.hidden=!pendingSync;
  if(pendingSync) b.innerHTML='<span>Newer data arrived while you were typing. '
    +'Nothing here has been touched - it will load when you save or close this.</span>'
    +'<button class="btn sm" onclick="syncNow()">Load it now</button>';
}
let loading=null, lookWarned=null;
async function reload(){
  if(loading) return loading;
  loading=(async()=>{ const d=await DB.whLoad(); loading=null;
    if(d.error){ $('#loading').textContent=d.error; $('#loading').hidden=false; return false; }
    fromDB(d); fillSelects(); renderAll();
    /* Said once per load, not per field. Every pick list will be empty
       and that is not because the warehouse is new. */
    if(d.lookupError&&d.lookupError!==lookWarned){ lookWarned=d.lookupError;
      toast('The pick lists could not be read, so they are all empty: '+d.lookupError); }
    if(iSel&&tById(iSel)) showDispatch(tById(iSel)); if(rSel&&tById(rSel)) showInbound(tById(rSel));
    loadingDone(); return true; })();
  return loading;
}
function fillSelects(){
  const keep=$('#projSel').value;
  $('#projSel').innerHTML='<option value="">All projects</option>'+PROJECTS.map(p=>`<option>${esc(p)}</option>`).join('');
  $('#projSel').value=PROJECTS.includes(keep)?keep:'';
  $('#needMat').innerHTML='<option value="">any cable</option>'+[...new Map(lines.filter(L=>L.drum).map(L=>[L.code,L])).values()].map(L=>`<option value="${esc(L.code)}">${esc(L.name)}</option>`).join('');
}
/* "+ New …" in ANY list opens a small field right under it (no browser
   prompt - some app windows block those). Saved for everybody. The kind
   travels in the option's value, so one listener serves all six. */
document.addEventListener('change',e=>{
  const el=e.target; if(el.tagName!=='SELECT') return;
  if(isNewOpt(el.value)) return askNew(el,el.value.slice(5));
  if(isDelOpt(el.value)) return askRemove(el,el.value.slice(5));
});
/* the list, each with a ✕. The refusal comes from 074 and names what
   is holding the value, so it is shown where he is looking rather
   than as a toast that has gone by the time he reads it. */
function askRemove(sel,kind){
  const label=LOOKLABEL[kind]||kind;
  const host=sel.closest('.f')||sel.parentNode;
  let box=host.querySelector('.npj'); if(box) box.remove();
  box=document.createElement('div'); box.className='npj';
  const draw=()=>{ box.innerHTML='<div style="width:100%"><b style="font-size:11.5px">Remove a '+esc(label)+'</b>'
    +'<div class="lkdel">'+lookList(kind).map(v=>'<div><span>'+esc(v)+'</span>'
      +'<button class="btn sm danger" type="button" data-v="'+esc(v)+'">✕</button></div>').join('')
    +'</div><div class="lkmsg" style="color:var(--bad);font-size:11.5px"></div>'
    +'<button class="btn sm" type="button" data-done="1">Done</button></div>'; };
  draw(); host.appendChild(box);
  box.onclick=async ev=>{
    const b=ev.target.closest('button'); if(!b) return;
    ev.preventDefault();
    if(b.getAttribute('data-done')){ box.remove(); sel.value=''; return; }
    const v=b.getAttribute('data-v'); if(!v) return;
    b.disabled=true;
    try{ await DB.whDeleteLookup(whOnly(WH_SENDS_wh_delete_lookup,{kind,name:v},'wh_delete_lookup'));
      const i=LOOK[kind].indexOf(v); if(i>=0) LOOK[kind].splice(i,1);
      if(kind==='project') fillSelects();
      toast('"'+v+'" taken off the '+label+' list');
      draw();
      document.querySelectorAll('select').forEach(s=>{
        [...s.options].forEach(o=>{ if(o.value===DELOPT(kind)||o.value===NEWOPT(kind)) return;
          if(o.textContent===v&&s.value!==v) o.remove(); }); });
    }catch(e){ b.disabled=false; const m=box.querySelector('.lkmsg'); if(m) m.textContent=e.message; }
  };
  sel.value='';
}
function askNew(sel,kind){
  const label=LOOKLABEL[kind]||kind;
  const host=sel.closest('.f')||sel.parentNode;
  let box=host.querySelector('.npj');
  if(!box){ box=document.createElement('div'); box.className='npj';
    box.innerHTML='<input class="in" placeholder="New '+esc(label)+' name" maxlength="60"><button class="btn sm pri" type="button">Add</button><button class="btn sm" type="button">Cancel</button>';
    host.appendChild(box); }
  const inp=box.querySelector('input'), [add,cancel]=box.querySelectorAll('button');
  const close=(v)=>{ box.remove(); sel.value=v||''; sel.dispatchEvent(new Event('input')); if(sel.onchange) sel.onchange({target:sel}); };
  cancel.onclick=()=>close('');
  add.onclick=async()=>{
    const name=inp.value.trim(); if(!name){ inp.focus(); return; }
    add.disabled=true;
    try{ const r=await lookAdd(kind,name);
      if(!r.ok) throw new Error('Could not save that '+label+': '+r.why);
      document.querySelectorAll('select').forEach(s=>{ if(![...s.options].some(o=>o.value===NEWOPT(kind))) return;
        if(![...s.options].some(o=>o.textContent===name)){ const o=document.createElement('option'); o.textContent=name; s.insertBefore(o,s.lastElementChild); } });
      if(kind==='project') fillSelects();
      toast(label[0].toUpperCase()+label.slice(1)+' "'+name+'" added'); close(name); }
    catch(err){ add.disabled=false; toast(err.message); }
  };
  inp.onkeydown=ev=>{ if(ev.key==='Enter'){ ev.preventDefault(); add.click(); } if(ev.key==='Escape') cancel.click(); };
  setTimeout(()=>inp.focus(),0);
}

/* ================= HELPERS ================= */
const $ = s=>document.querySelector(s);
const esc = s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const fmt = n=>Number(n||0).toLocaleString();
const dshort = d=>{ if(!d) return '—'; const [y,m,dd]=d.split('-'); return `${dd} ${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][m-1]}`; };
/* date, and the time when there is one. 067 made note_time nullable on
   purpose: a default of now() would have stamped every historical note
   with the moment the migration ran. */
const dtshort = t=>dshort(t&&t.date)+(t&&t.time?' · '+t.time:'');
const tById = id=>tickets.find(t=>t.id===id);
const lById = id=>lines.find(L=>L.id===id);
const inProj = L => !proj || L.project===proj;
/* THE ONE PLACE THAT READS A NOTE'S NUMBER RATHER THAN ITS KIND, and
   it reads it only to pick a colour. 076 renumbered notes as
   TW-IBN / TW-IBR / TW-OBS / TW-OBT, per kind and per month, so both
   shapes have to be understood: notes filed before it keep the numbers
   they were issued under, which is the rule 051 set and this does not
   get to change.

   RTN MOVES COLOUR, and that is a consequence rather than a decision.
   Four prefixes were asked for and there are five kinds of note, so SRN
   and RTN share the IBR series - which means a number can no longer
   tell them apart, and neither can anything deriving from one. An RTN
   used to come out with no class at all and now reads as a return,
   which is what it is. Everything that needs the kind, including the
   note's own type, takes it from wh_notes.kind, not from here. */
const tkCls = id=>{ const s=String(id||'');
  return /^(OBN|TW-OB)/.test(s)?'dn':/^(SRN|TW-IBR)/.test(s)?'rt':''; };
const tkChip = id=> id?`<span class="tk ${tkCls(id)}" onclick="event.stopPropagation();openTicket('${id}')">${id}</span>`:'<span style="color:var(--dim)">—</span>';
function toast(t){ const e=$('#toast'); e.textContent=t; e.classList.add('on'); clearTimeout(e._t); e._t=setTimeout(()=>e.classList.remove('on'),2200); }
function whereOf(L){
  if(L.drum) return {cls:'wh',top:`${L.loc} · drum ${L.drum.name}`,sub:`${fmt(L.qty)} m left · reading ${L.drum.lower}–${L.drum.cur}`};
  if(L.status==='out'&&L.party) return {cls:'tp',top:`With ${L.party} · 3rd party`,sub:`outbound ${dshort(L.outDate)} on ${L.outTicket}`};
  if(L.status==='out') return {cls:'st',top:`At site ${L.site} · ${L.siteName}`,sub:`outbound ${dshort(L.outDate)} on ${L.outTicket}${L.pending?' · direct issue, receive it later':''}`};
  return {cls:'wh',top:`In stock · bin ${L.loc}`,sub:`${L.source==='redep'?'redeployed from '+L.fromSite:L.source==='return'?'returned from '+L.fromSite:'received'} ${dshort(L.inDate)} on ${L.inTicket}`};
}
function stock(){
  const by=new Map();
  lines.filter(inProj).forEach(L=>{
    let s=by.get(L.code); if(!s){s={code:L.code,name:L.name,cat:L.cat,uom:L.uom,inQty:0,outQty:0,direct:0,drumQty:0,locs:new Set(),sites:new Set(),projects:new Set(),isNew:!!L.isNew,drums:0};by.set(L.code,s)}
    if(L.drum){ s.inQty+=L.qty; s.drumQty+=L.qty; L.drum.cuts.forEach(c=>{ s.outQty+=c.len; if(c.site) s.sites.add(c.site); }); s.drums++; s.locs.add(L.loc); }
    else if(L.status==='out'){ s.outQty+=L.qty; if(L.pending) s.direct+=L.qty; s.sites.add(L.site||L.party); } else { s.inQty+=L.qty; s.locs.add(L.loc); }
    s.projects.add(L.project);
  });
  /* RECEIVED, ISSUED, LEFT (23 Dec 2026). A direct issue is material that went to site before it was received:
     a row of its own with status 'out', not drawn from the stock row. So when that stock does arrive, the stock row
     still holds all of it - 9,000 m received, 7,630 m issued, and the stock row said 8,790 on hand because 7,420 m
     of the issues were direct. Left is what is physically here: the stock rows less the direct issues still owed
     against them. Received is everything booked in: what is left plus everything issued. A material issued before
     any of it arrived reads below zero - that much is still to come in. Minimums and shortages go by Left. */
  by.forEach(s=>{ s.left=s.inQty-s.direct; s.recv=s.inQty+s.outQty-s.direct;
    s.min=mins[s.code]||0; s.state=!s.min?'':s.left<s.min?'short':s.left<s.min*1.5?'low':'ok'; });
  return by;
}
/* WHICH NOTES TOOK IT. The Issued figure and the sites beside it open the outbound notes that took this material:
   each note once, with its date, where it went and how much; a click opens the note. */
function issuedRows(code){
  const by=new Map(), add=(t,date,site,name,q,direct)=>{ if(!t) return; let r=by.get(t); if(!r){ r={t,date,site,name,q:0,n:0,direct:false}; by.set(t,r); } r.q+=q; r.n++; if(direct) r.direct=true; };
  lines.filter(inProj).filter(L=>L.code===code).forEach(L=>{
    if(L.drum) L.drum.cuts.forEach(c=>add(c.ticket,c.date,c.site,'',c.len,false));
    else if(L.status==='out') add(L.outTicket,L.outDate,L.site||L.party,L.party?'3rd party':L.siteName,L.qty,L.pending); });
  return [...by.values()].sort((a,b)=>String(b.date).localeCompare(String(a.date))||String(b.t).localeCompare(String(a.t)));
}
function showIssued(code){
  const s=stock().get(code); if(!s) return;
  const R=issuedRows(code);
  const html=R.map(r=>`<div class="rrow iss" onclick="closeSheet();openTicket('${r.t}')"><span class="tk ${tkCls(r.t)}">${esc(r.t)}</span>
      <span class="iw"><span><b>${esc(r.site||'—')}</b>${r.name?' · '+esc(r.name):''}</span><i>${dshort(r.date)}${r.n>1?' · '+r.n+' lines':''}${r.direct?' · direct issue':''}</i></span>
      <b class="iq">${fmt(r.q)} ${esc(s.uom||'')}</b></div>`).join('')||'<div class="rrow"><span>Nothing of this has gone out.</span></div>';
  reportSheet(s.name, `${s.code} · received ${fmt(s.recv)} · issued ${fmt(s.outQty)} on ${R.length} note${R.length===1?'':'s'} · left ${fmt(s.left)} ${s.uom||''}`, html);
}
/* OWED INWARD. A code reads below zero when more left as direct issues than was ever booked in: that
   much is still to come in. It is not a fault to be cleared - the figure is doing its job - but it is
   a thing somebody has to chase, and an amber tile found one at a time is not a list anybody works
   from. So the dashboard names them: how far down, how many notes took it, how much of it has arrived
   since, and whether anybody has marked the receipt. A direct-issue row nobody has reconciled is a
   receipt still outstanding; the Inventory tab's "Not received" filter is the same rows. */
function owedRows(){
  const S=stock(), out=[];
  S.forEach(s=>{
    if(!(s.left<0)) return;
    const mine=lines.filter(inProj).filter(L=>L.code===s.code&&L.status==='out'&&L.pending);
    const open=mine.filter(L=>!L.reconciled);
    out.push({code:s.code,name:s.name,cat:s.cat,uom:s.uom||'',short:-s.left,recv:s.recv,issued:s.outQty,
      notes:new Set(lines.filter(inProj).filter(L=>L.code===s.code&&L.status==='out').map(L=>L.outTicket).filter(Boolean)).size,
      sites:s.sites.size,openRows:open.length,openQty:open.reduce((a,L)=>a+(+L.qty||0),0)});
  });
  return out.sort((a,b)=>b.short-a.short||String(a.name).localeCompare(String(b.name)));
}
const owedLi = o => `<div class="li click" onclick="closeSheet();showIssued('${o.code}')" title="${esc(o.name)}">
  <div class="t"><b>${esc(o.name)}</b><span>${o.code} · ${o.notes} note${o.notes===1?'':'s'} · ${o.sites} site${o.sites===1?'':'s'} · ${o.recv>0?'received '+fmt(o.recv)+' of '+fmt(o.issued):'none of it received yet'}</span></div>
  <div class="r"><span class="x">-${fmt(o.short)} ${esc(o.uom)}</span><br><span style="color:var(--${o.openRows?'warn':'ok'})">${o.openRows?o.openRows+' receipt'+(o.openRows===1?'':'s')+' outstanding':'all receipted'}</span></div></div>`;
/* =============== ENTITLEMENT BY PROJECT =============================

   STOCK IS POOLED; ENTITLEMENT IS NOT. A thousand jumpers received for
   one project and five hundred for another is fifteen hundred on the
   shelf, and still only five hundred that may be issued against the
   second. When a project's own balance runs down that is the moment to
   ask for more, however full the shelf looks - and the shelf figure,
   which is the only one this tool has shown so far, says nothing about
   it.

     entitlement(code, project) = received tagged to that project
                                - issued on notes tagged to that project

   WHICH PROJECT A FIGURE BELONGS TO is deliberately asked twice, of two
   different rows. A RECEIPT belongs to the project on the stock row -
   wh_items.project, set when it was booked in. An ISSUE belongs to the
   project on the NOTE that took it, not to the row it came off. That
   difference is the whole point: stock received for one project and
   issued against another shows as entitlement spent by the project that
   issued it and still standing to the project that paid for it, which
   is the only honest way to read it. Taking both from the stock row
   would make a cross-project issue invisible, which is what it is now.

   WHAT IT CANNOT DO YET, measured in the database on 24 Dec 2026:

     EVERY ROW AND EVERY NOTE IS TAGGED Austin D2. 586 stock rows in,
     945 out, and all 97 notes. The list holds four projects and three
     of them - Austin D1, Lamp Pole, RRU Removal - have never been used
     by anything. So the table has one column, and a cross-project issue
     has never happened: the case the two-row rule above exists for
     cannot be exercised against real data until the sheets bring real
     project tags in. Nothing here backfills or guesses a tag.

     WITH ONE PROJECT, ENTITLEMENT IS THE SHELF FIGURE. received less
     issued, restricted to one project, is arithmetically the same as
     Left - and wh-entitlement.test.js asserts exactly that against
     stock(), because a view that quietly disagreed with the dashboard
     would be worse than no view. It is only when a second project
     appears that the two part company.

     IT REPORTS, IT DOES NOT ENFORCE. Nothing stops an issue that takes
     a project past its entitlement. A rule would belong in
     wh_add_outbound_line, server-side, and writing one while every row
     carries the same tag would be writing a guard nobody can test.

     A DIRECT ISSUE WAS NEVER RECEIVED BY ANYONE, so it spends the
     issuing project's entitlement without ever having added to it. A
     project can therefore read below zero with nothing wrong beyond the
     direct-issue backlog Owed inward already lists.

   AND NO PROJECT SHOWS A BARE ZERO IT HAS NOT EARNED. A project that
   received none of a material says so in words. Nought left and nothing
   ever received read the same as a number and mean entirely different
   things, and the second is the one that gets a material re-ordered
   that nobody was ever entitled to. */
const ENT_NOPJ = '(no project)';
function entitled(){
  const names=new Map(), P=new Map();
  const cell=(p,code)=>{ const k=p||ENT_NOPJ;
    let m=P.get(k); if(!m){ m=new Map(); P.set(k,m); }
    let c=m.get(code); if(!c){ c={recv:0,issued:0,direct:0}; m.set(code,c); } return c; };
  /* the project on the note that took it - not the row it came off */
  const noteP=id=>{ const t=id&&tById(id); return (t&&t.project)||''; };
  /* EVERY LINE, WHATEVER THE PICKER SAYS. The project selector narrows
     the rest of the page to one project, and narrowing this one would
     leave a single column and no way to see that is all there is. */
  lines.forEach(L=>{
    if(!names.has(L.code)) names.set(L.code,{name:L.name,cat:L.cat,uom:L.uom||''});
    const own=L.project||'';
    if(L.drum){
      cell(own,L.code).recv+=+L.qty||0;
      L.drum.cuts.forEach(c=>{ cell(own,L.code).recv+=+c.len||0;
        cell(noteP(c.ticket)||own,L.code).issued+=+c.len||0; });
      return;
    }
    if(L.status==='out'){
      const p=noteP(L.outTicket)||own;
      cell(p,L.code).issued+=+L.qty||0;
      /* it went out before it arrived, so it was never received */
      if(L.pending) cell(p,L.code).direct+=+L.qty||0;
      else cell(own,L.code).recv+=+L.qty||0;
      return;
    }
    cell(own,L.code).recv+=+L.qty||0;
  });
  /* every project on the list, used or not, plus any tag in the data
     that is no longer on it - a project taken off the list does not
     take its stock with it */
  const listed=(LOOK.project||[]).slice();
  const seen=[...P.keys()];
  const projects=listed.concat(seen.filter(p=>!listed.includes(p))).sort((a,b)=>a.localeCompare(b));
  const used=new Set(seen.filter(p=>{ const m=P.get(p); let r=0; m.forEach(c=>{ r+=c.recv; }); return r!==0; }));
  return { projects:projects, listed:listed, used:used, names:names, cells:P,
    /* what a project holds of a code: null when it has nothing to do
       with it at all, so the report can say so rather than print 0 */
    at:(p,code)=>{ const m=P.get(p||ENT_NOPJ); const c=m&&m.get(code);
      if(!c||(!c.recv&&!c.issued)) return null;
      return { recv:c.recv, issued:c.issued, direct:c.direct, left:c.recv-c.issued,
               received:c.recv!==0 }; } };
}
/* one row per material, and under it one line per project that has
   anything to do with it. Over-drawn first, because that is the list
   somebody acts on; the rest by name. */
function entRows(){
  const E=entitled(), out=[];
  E.names.forEach((n,code)=>{
    const per=E.projects.map(p=>({p:p,v:E.at(p,code)})).filter(x=>x.v);
    if(!per.length) return;
    const worst=per.reduce((w,x)=>Math.min(w,x.v.left),0);
    out.push({ code:code, name:n.name, cat:n.cat, uom:n.uom, per:per, worst:worst });
  });
  return out.sort((a,b)=>a.worst-b.worst||String(a.name).localeCompare(String(b.name)));
}
const entLine = x => '<span class="entp">'+esc(x.p)+'</span>'
  + (x.v.received
      ? '<span>received '+fmt(x.v.recv)+' · issued '+fmt(x.v.issued)+'</span>'
        +'<b class="'+(x.v.left<0?'neg':'')+'">'+fmt(x.v.left)+'</b>'
      : '<span class="entnone">nothing received for this project'
        +(x.v.issued?' · '+fmt(x.v.issued)+' issued against it':'')+'</span>'
        +'<b class="neg">'+fmt(x.v.left)+'</b>');
const entLi = o => '<div class="li entrow" title="'+esc(o.name)+'">'
  + '<div class="t"><b>'+esc(o.name)+'</b><span>'+esc(o.code)+' · '+esc(o.cat)
  + (o.uom?' · '+esc(o.uom):'')+'</span></div>'
  + '<div class="entg">'+o.per.map(entLine).join('')+'</div></div>';
function showEntitled(){
  const E=entitled(), R=entRows();
  const unused=E.listed.filter(p=>!E.used.has(p));
  const over=R.filter(o=>o.worst<0).length;
  const head=E.used.size+' of '+E.listed.length+' project'+(E.listed.length===1?'':'s')
    +' on the list '+(E.used.size===1?'has':'have')+' anything received against '+(E.used.size===1?'it':'them');
  const note='<div class="entsay"><b>'+esc(head)+'.</b> '
    + (unused.length
        ? esc(unused.join(', '))+' '+(unused.length===1?'has':'have')+' never been used, so '
          +(unused.length===1?'it adds no column':'they add no columns')
          +' - nothing has been tagged to '+(unused.length===1?'it':'them')+' and nothing here invents a tag. '
        : '')
    + (E.used.size<2
        ? 'With one project in use, received less issued comes to the same figure as Left on the dashboard. The two only part company once stock received for one project is issued against another, and that has not happened yet.'
        : 'Where a project reads below zero it has issued more than was ever received against it.')
    + ' This counts; it does not stop an issue that goes past an entitlement.</div>';
  reportSheet('Entitlement by project',
    R.length+' material'+(R.length===1?'':'s')+' · '
      +(over?over+' where a project has issued more than it received':'none over-drawn')
      +' · every project, whatever the picker is set to',
    note+(R.length?R.map(entLi).join(''):'<div class="empty">Nothing is tagged to a project yet.</div>'));
}
function showOwed(){
  const O=owedRows();
  if(!O.length){ toast('Nothing is owed inward - everything issued has been received.'); return; }
  const n=O.filter(o=>!o.recv).length;
  reportSheet('Owed inward',
    `${O.length} material${O.length===1?'':'s'} issued before it arrived · ${n} with nothing received yet · a row opens the notes that took it`,
    O.map(owedLi).join(''));
}
const PIN='<svg viewBox="0 0 24 24" fill="none"><path d="M15 3l6 6-3 1-4 4 1 5-2 2-4-4-5 5-1-1 5-5-4-4 2-2 5 1 4-4z" fill="FILL" stroke="#9DB8F5" stroke-width="1.4" stroke-linejoin="round"/></svg>';
const pinBtn = c => `<button class="pin ${pins.has(c)?'on':''}" title="${pins.has(c)?'Unpin from dashboard':'Pin to dashboard'}" onclick="event.stopPropagation();togglePin('${c}')">${PIN.replace('FILL',pins.has(c)?'#759beb':'none')}</button>`;
async function togglePin(c){ const on=!pins.has(c); try{ await DB.whPin(c,on); on?pins.add(c):pins.delete(c); toast(on?'Pinned. It shows on the Overview now.':'Unpinned from the Overview.'); renderAll(); }catch(e){ toast(e.message); } }
/* MARK THE WORDS THAT MATCHED, not the string that was typed. This used to
   look for the whole typed text in one piece, which found nothing the moment
   anybody typed a question round the name - the same assumption that made the
   list below say "Nothing matches" about material on the shelf.
   Terms are letters and digits only, so they are marked on the escaped text
   around the entities rather than inside one: "amp" must not light up the
   middle of an escaped ampersand. */
function hlt(text,q){
  text=esc(text); if(!q) return text;
  const ts=WhMatch.terms(q).map(t=>t.t).filter(Boolean).sort((a,b)=>b.length-a.length);
  if(!ts.length) return text;
  return text.split(/(&[a-z]+;|&#\d+;)/i).map((part,i)=>{
    if(i%2) return part;                                   // an entity, left alone
    for(const t of ts){
      const j=part.toLowerCase().indexOf(t);
      if(j>-1) return part.slice(0,j)+'<mark>'+part.slice(j,j+t.length)+'</mark>'+part.slice(j+t.length);
    }
    return part;
  }).join('');
}

/* ================= GLOBAL FIND ================= */
/* THE LIST SAID "Nothing matches" ABOUT MATERIAL ON THE SHELF.

   It used to test one thing: does the whole typed string appear, letter for
   letter, inside this row? Type a name and it worked. Type a question round
   the name - "Do we have RRU5909" - and it matched nothing, while the same
   words pressed through Enter answered 24 and 3 in stock under two codes.
   The box was stating something false about the warehouse, in the place a
   person looks before ordering more, and the cost of believing it is
   material bought that was already here.

   So the rule moved to wh-match.js and both halves of the box call it: the
   words are matched one at a time, in any order, plurals and separators
   folded. They cannot drift apart again, because there is only one of them.

   A row is kept by hit() and only ORDERED by score(), so ranking can never
   be the reason something on the shelf fails to appear. */
const findText=L=>[L.sn,L.code,L.name,L.drum&&L.drum.name,L.site,L.siteName,L.fromSite,L.party,L.res,L.cat].filter(Boolean).join(' ');
const tkText=t=>[t.id,t.site,t.siteName,t.project,t.ref,t.res,t.party,t.partyRef].filter(Boolean).join(' ');
function rank(list,T,text,n){
  return list.filter(x=>WhMatch.hit(T,text(x)))
             .map(x=>({x,s:WhMatch.score(T,text(x))}))
             .sort((a,b)=>b.s-a.s).slice(0,n).map(e=>e.x);
}
/* WHAT YOU MIGHT HAVE MEANT. Ask for RRU5908 when the shelf holds 5909 and
   5903 and "Nothing matches" is true about the words and false about the
   question. These are offered as a question, never substituted for the
   answer: the box does not decide that you meant something else. */
function findNear(T){
  const vocab=new Set();
  for(const L of lines){ for(const w of WhMatch.words(L.name)) vocab.add(w); if(L.code) vocab.add(String(L.code).toLowerCase()); }
  const out=[], seen=new Set();
  for(const term of T){
    if(term.pair) continue;
    for(const c of WhMatch.near(term.t,[...vocab],4)) if(!seen.has(c.word)){ seen.add(c.word); out.push(c.word); }
  }
  return out.slice(0,6);
}
function whTry(w){ const g=$('#gq'); if(!g) return; g.value=w; g.focus(); find(w); }
function find(q){
  q=q.trim(); const box=$('#gr'); if(q.length<2){box.hidden=true;return}
  const T=WhMatch.terms(q);
  const tk=rank(tickets,T,tkText,5);
  const it=rank(lines,T,findText,10);
  // tickets that contain a matching SN
  const viaSn=rank(tickets.filter(t=>!tk.includes(t)&&t.items.some(x=>{const L=lById(x.lineId??x);return L&&L.sn&&WhMatch.hit(T,L.sn)})),T,tkText,4);
  let h='';
  if(it.length) h+='<h5>Items · current location</h5>'+it.map(L=>{const w=whereOf(L);return `<div class="fi" onclick="showItem(${L.id})"><div class="t"><b>${L.drum?'<span class="drumtag">'+hlt(L.drum.name,q)+'</span> · ':''}${hlt(L.name,q)}</b><span>${hlt(L.code,q)}${L.sn?' · SN '+hlt(L.sn,q)+(isDummy(L.sn)?' <span class="dmy" style="font-size:9.5px">fix</span>':''):''}${L.res?' · RSV '+hlt(L.res,q):''}</span></div><div class="where ${w.cls}"><b>${esc(w.top)}</b>${esc(w.sub)}</div></div>`}).join('');
  if(tk.length||viaSn.length) h+='<h5>Tickets</h5>'+[...tk,...viaSn].map(t=>`<div class="fi" onclick="openTicket('${t.id}')"><span class="tk ${tkCls(t.id)}">${hlt(t.id,q)}</span><div class="t"><b>${ticketTitle(t)}</b><span>${dshort(t.date)} · ${esc(t.project)} · ${t.items.length} item${t.items.length===1?'':'s'}${viaSn.includes(t)?' · contains this SN':''}</span></div></div>`).join('');
  if(!h){
    const n=findNear(T);
    h=n.length
      ? '<div class="empty">Nothing here is called that. Did you mean:</div><div class="fnear">'
        +n.map(w=>`<button type="button" class="fnearb" onclick="whTry(${JSON.stringify(w).replace(/"/g,'&quot;')})">${esc(w)}</button>`).join('')+'</div>'
      : '<div class="empty">Nothing matches.</div>';
  }
  box.innerHTML=h; box.hidden=false;
}
/* THE SEPARATOR BELONGS TO THE THING AFTER IT. Purpose is optional and both of his 3rd-party notes
   leave it empty, so every one of them read "ESLL · 3rd party ·" and stopped on the dot. */
function destTitle(t){ return t.dest==='party'?`To ${esc(t.party)} · 3rd party${t.purpose?' · '+esc(t.purpose):''}`:`To ${t.site} · ${esc(t.siteName)}`; }
/* raw text - every caller escapes it */
const siteCell=t=>t.site||(t.sites&&t.sites.length>1?t.sites.join(' · '):'');
/* THE NOTE'S WAREHOUSE AND VENDOR, read off its rows. 053 put from_wh
   on the note and 061's insert copies it onto every item, so either
   would do - the rows are the ones that survive an item being moved to
   another note, and they are the ones the edit form can correct. One
   value when they agree, a count when they do not, the same shape
   siteCell uses for a mixed return. */
const offRows=(t,pick)=>{
  const v=new Set();
  (t.items||[]).forEach(x=>{ const L=lById(x.lineId??x); const y=L&&pick(L); if(y) v.add(y); });
  return v.size===1?esc([...v][0]):v.size>1?v.size+' different':'';
};
const whOfNote=t=>offRows(t,L=>L.fromWh);
const vendorOfNote=t=>offRows(t,L=>L.vendor);
function ticketTitle(t){ return t.type==='DN'?destTitle(t):t.type==='RT'?`Returned from ${esc(siteCell(t))}${t.site&&t.siteName?' · '+esc(t.siteName):''}`:`New stock · ${esc(t.ref||'')}`; }
function showItem(id){ $('#gr').hidden=true; const L=lById(id); go('inv'); setInvMode('lines'); $('#q').value=L.sn||(L.drum&&L.drum.name)||L.code; setSeg('#fSt','all'); fSt='all'; renderInv(id); }
$('#gq').oninput=e=>find(e.target.value);
$('#gq').onfocus=e=>find(e.target.value);
document.addEventListener('click',e=>{ if(!e.target.closest('.find')) $('#gr').hidden=true; });

/* ================= OVERVIEW ================= */
function renderOv(){
  const S=stock(); const all=[...S.values()];
  const L=lines.filter(inProj);
  /* items on hand, off drums: each material's stock rows less the direct issues still owed against them (never below
     nothing - a material not received yet does not take from the others) */
  $('#kIn').textContent=fmt(all.reduce((a,s)=>a+Math.max(0,s.inQty-s.drumQty-s.direct),0)); $('#kInS').textContent=`items · ${all.filter(s=>s.left>0).length} materials`;
  const atSite=L.filter(x=>x.status==='out'); $('#kSt').textContent=fmt(atSite.length); $('#kStS').textContent=`${new Set(atSite.filter(x=>x.site).map(x=>x.site)).size} sites · ${atSite.filter(x=>x.party).length} with 3rd parties`;
  const ym=today().slice(0,7); $('#kTkL').textContent='Movements · '+new Date().toLocaleString('en',{month:'short'});
  const nov=tickets.filter(t=>(t.date||'').startsWith(ym)&&(!proj||t.project===proj));
  $('#kTk').textContent=nov.length; $('#kTkS').textContent=`${nov.filter(t=>t.type==='IN').length} GRN · ${nov.filter(t=>t.type==='RT').length} SRN · ${nov.filter(t=>t.type==='DN').length} outbound`;
  /* the returned pieces are counted apart from the drums. They are
     real stock and the total is not wrong, but reading them into
     "cable on drums" is how 200 m of returns turned a 1,000 m figure
     into 1,200 with nothing saying why. */
  const dr=L.filter(x=>x.drum), bk=L.filter(x=>!x.drum&&x.fromDrum&&x.status==='in');
  const bkQty=bk.reduce((a,x)=>a+(+x.qty||0),0);
  $('#kDr').textContent=fmt(dr.reduce((a,x)=>a+x.qty,0))+' m';
  $('#kDrS').textContent=`on ${dr.length} drums`+(bk.length?` · ${fmt(bkQty)} m back off ${bk.length} of them`:'');
  const sh=all.filter(s=>s.state==='short'); $('#kSh').textContent=sh.length;
  /* A CODE IN USE AND NOT IN THE CATALOGUE HAS TO BE FINDABLE. One row
     among 1,239 carrying a NEW tag is not visible to anybody, and the
     count on its own does not separate a code somebody typed once from
     a code with stock standing on the floor against it. So the tile
     counts the ones that are actually holding stock, says so, and is
     the way into the list rather than a number to be read and
     forgotten. */
  const newInUse=[...newMats.keys()].filter(c=>((S.get(c)||{}).inQty||0)>0).length;
  const dummies=L.filter(x=>isDummy(x.sn)).length;
  $('#kNw').textContent=newMats.size;
  $('#kNwS').textContent=newMats.size
    ? (newInUse?newInUse+' with stock on hand':'none holding stock')
      +' · not in Material Codes'+(dummies?' · '+dummies+' dummy SNs':'')
    : 'every code is in Material Codes'+(dummies?' · '+dummies+' dummy SNs to fix':'');
  const nwTile=$('#kNwTile');
  if(nwTile){ nwTile.classList.toggle('act',newMats.size>0);
    nwTile.title=newMats.size?'Open the Materials tab, showing only these':''; }
  /* HOW MANY PROJECTS ARE ACTUALLY IN USE, which is the one number
     that says whether the entitlement view can tell him anything yet.
     One of four means the table has a single column and reads as the
     shelf does; it changes the day a sheet arrives carrying a second
     tag, and then this tile is where he sees that it has. */
  const ENT=entitled();
  $('#kPj').textContent=ENT.used.size+' of '+ENT.listed.length;
  $('#kPjS').textContent=ENT.used.size<2
    ? 'entitlement reads as the shelf until a second one is used'
    : 'received less issued, per project';
  const pjTile=$('#kPjTile');
  if(pjTile){ pjTile.classList.toggle('act',ENT.used.size>1);
    pjTile.title='Received less issued, project by project'; }
  $('#pgrid').innerHTML=[...pins].map(c=>S.get(c)).filter(Boolean).map(s=>{
    const pct=s.min?Math.max(0,Math.min(100,s.left/(s.min*2)*100)):(s.recv>0?Math.max(0,Math.min(100,s.left/s.recv*100)):100);
    /* the line under the number: green while there is plenty, turning orange as it runs low, red at nothing.
       Low is the minimum's own test where one is set (under 1.5 x), otherwise under a quarter of what came in. */
    const lvl=s.left<=0?'zero':(s.min?(s.state==='short'||s.state==='low'):pct<25)?'low':'ok';
    const nSites=s.sites.size;
    return `<div class="pt ${s.state} lv-${lvl}" style="--p:${pct.toFixed(1)}"><button class="unpin" title="Unpin" onclick="togglePin('${s.code}')">${PIN.replace('FILL','#759beb')}</button>
      <div class="cat">${esc(s.cat)}${s.isNew?'<span class="newtag">NEW</span>':''}${s.drums?` · ${s.drums} drum${s.drums>1?'s':''}`:''}</div>
      <div class="nm" title="${esc(s.name)}">${esc(s.name)}</div><div class="cd">${s.code}${s.outQty?` · <button class="isl" type="button" onclick="event.stopPropagation();showIssued('${s.code}')" title="Received ${fmt(s.recv)} · issued ${fmt(s.outQty)} - the outbound notes that took it">${fmt(s.outQty)} at ${nSites} site${nSites===1?'':'s'}</button>`:''}</div>
      <div class="row"><div class="q${s.left<0?' neg':''}" title="${s.left<0?fmt(-s.left)+' '+s.uom+' issued before it was received':'left in the warehouse, of '+fmt(s.recv)+' received'}">${fmt(s.left)}<small>${s.uom}</small></div>
      <div class="min">${s.min?`min ${fmt(s.min)}`:'no minimum'}<br>${s.state==='short'?`<b style="color:var(--bad)">short ${fmt(s.min-s.left)}</b>`:s.state==='low'?'<b style="color:var(--warn)">running low</b>':s.state==='ok'?'<span style="color:var(--ok)">enough</span>':lvl==='zero'?'<b style="color:var(--bad)">none left</b>':lvl==='low'?'<b style="color:var(--warn)">running low</b>':''}</div></div>
      <div class="bar">${s.min?'<i class="mk" title="the minimum"></i>':''}<b style="width:${pct}%"></b></div><em class="bpc">${Math.round(pct)}%</em></div></div>`}).join('')||'<div class="empty">Nothing pinned yet.</div>';
  /* the codes that went out before they came in - said once, as a list he can work down */
  const owed=owedRows();
  $('#kOw').textContent=owed.length;
  $('#kOwS').textContent=owed.length
    ? `${owed.filter(o=>!o.recv).length} with nothing received yet · ${owed.filter(o=>o.recv>0).length} part received`
    : 'everything issued has been received';
  const owTile=$('#kOwTile');
  if(owTile){ owTile.classList.toggle('act',owed.length>0); owTile.title=owed.length?'List them':''; }
  $('#owList').innerHTML=owed.map(owedLi).join('')||'<div class="empty">Nothing is owed inward.</div>';
  $('#shList').innerHTML=sh.map(s=>`<div class="li"><div class="t"><b>${esc(s.name)}</b><span>${s.code} · ${esc(s.cat)}</span></div><div class="r"><span class="x">${fmt(s.left)}</span> / ${fmt(s.min)}<br><span style="color:var(--dim)">need ${fmt(s.min-s.left)} ${s.uom}</span></div></div>`).join('')||'<div class="empty">No shortages.</div>';
  $('#tkList').innerHTML=[...tickets].filter(t=>!proj||t.project===proj).sort((a,b)=>b.date.localeCompare(a.date)||b.id.localeCompare(a.id)).slice(0,10).map(t=>`<div class="li click" onclick="openTicket('${t.id}')"><span class="tk ${tkCls(t.id)}">${t.id}</span><div class="t"><b>${ticketTitle(t)}</b><span>${dshort(t.date)} · ${esc(t.project)}</span></div><div class="r">${t.items.length} item${t.items.length===1?'':'s'}</div></div>`).join('');
}

/* ================= INVENTORY ================= */
let invMode='lines', fSt='all', fPin='0';
function setSeg(sel,val){ document.querySelectorAll(sel+' button').forEach(b=>b.classList.toggle('on',Object.values(b.dataset)[0]===val)); }
function setInvMode(m){ invMode=m; setSeg('#invMode',m); renderInv(); }
/* INVENTORY IS THE EXPENSIVE ONE, MEASURED. With his 1,236 lines it
   builds 1.5 MB of HTML and 37,163 nodes: 24ms assembling the string,
   40ms for the browser to parse it, and the layout of all of it
   afterwards. renderAll() calls it, so every save paid 70ms of that
   whether or not the Inventory tab was on screen - and renderAll is
   what runs after every note is filed.

   So a render asked for while the tab is hidden is remembered instead
   of done, and done when the tab is opened. The badge still updates,
   because that is cheap and is read from the other tabs. Nothing is
   skipped, only deferred: showItem() switches the tab before it asks
   for its highlight, so that path still draws immediately. */
let invDirty=false, invHi=null, invTimer=null;
function invShow(){ if(!invDirty) return; invDirty=false;
  const h=invHi; invHi=null; invDraw(h); }
function renderInv(hiId){
  const view=document.getElementById('v-inv');
  if(view&&!view.classList.contains('on')){
    invDirty=true; if(hiId!=null) invHi=hiId;
    /* the badge is read from every other tab and costs nothing */
    const n=$('#nInv'); if(n) n.textContent=lines.length;
    /* and the table is built in a moment, not in this call - off the
       save's path, and ready before he opens the tab */
    clearTimeout(invTimer); invTimer=setTimeout(invShow,60);
    return;
  }
  invDraw(hiId);
}
function invDraw(hiId){
  selSync();
  const q=$('#q').value.trim().toLowerCase(), cat=$('#fCat').value; const S=stock();
  if(invMode==='stock'){
    let rows=[...S.values()].filter(s=>(!cat||s.cat===cat)&&(!q||(s.code+' '+s.name).toLowerCase().includes(q)));
    if(fSt==='in') rows=rows.filter(s=>s.left>0); if(fSt==='out') rows=rows.filter(s=>s.sites.size);
    if(fPin==='1') rows=rows.filter(s=>pins.has(s.code)); if(fPin==='s') rows=rows.filter(s=>s.state==='short');
    rows.sort((a,b)=>CATS.indexOf(a.cat)-CATS.indexOf(b.cat)||a.name.localeCompare(b.name));
    $('#tbl').innerHTML=`<thead><tr><th style="width:44px">Pin</th><th>Material code</th><th>Material name</th><th>Category</th><th>Projects</th><th>UoM</th><th style="text-align:right">Received</th><th style="text-align:right">Issued</th><th style="text-align:right">Left</th><th style="text-align:right">Minimum</th><th>Status</th><th>Bin locations</th><th>Issued to sites</th></tr></thead><tbody>${
      rows.map(s=>`<tr><td>${pinBtn(s.code)}</td><td class="code">${s.code}${s.isNew?'<span class="newtag">NEW</span>':''}</td><td class="name" title="${esc(s.name)}">${esc(s.name)}</td><td><span class="chip">${esc(s.cat)}</span></td><td>${[...s.projects].map(p=>`<span class="chip pj">${esc(p)}</span>`).join(' ')}</td><td>${s.uom}</td><td class="num">${fmt(s.recv)}</td><td class="num">${s.outQty?`<button class="isl num" type="button" onclick="showIssued('${s.code}')" title="The outbound notes that took it">${fmt(s.outQty)}</button>`:'<span style="color:var(--dim)">0</span>'}</td><td class="num${s.left<0?' neg':''}" title="${s.left<0?fmt(-s.left)+' issued before it was received':''}"><b>${fmt(s.left)}</b></td><td class="num"><input class="in minin mono" value="${s.min||''}" placeholder="—" onchange="setMin('${s.code}',this.value)"></td><td>${s.state?`<span class="st ${s.state}">${{short:'SHORT '+fmt(s.min-s.left),low:'LOW',ok:'OK'}[s.state]}</span>`:''}</td><td class="dt">${[...s.locs].join(', ')}</td><td class="dt">${s.sites.size?`<button class="isl sites" type="button" onclick="showIssued('${s.code}')" title="The outbound notes that took it">${[...s.sites].join(', ')}</button>`:''}</td></tr>`).join('')}</tbody>`;
  } else {
    let rows=lines.filter(inProj).filter(L=>(!cat||L.cat===cat)&&(!q||[L.code,L.name,L.sn,L.site,L.siteName,L.fromSite,L.loc,L.inTicket,L.outTicket,L.drum&&L.drum.name,L.party,L.res].join(' ').toLowerCase().includes(q)));
    if(fSt==='in') rows=rows.filter(L=>L.status==='in'); if(fSt==='out') rows=rows.filter(L=>L.status==='out'); if(fSt==='rt') rows=rows.filter(L=>L.source==='return'); if(fSt==='pend') rows=rows.filter(L=>L.pending); if(fSt==='tp') rows=rows.filter(L=>L.party);
    /* 010: how it arrived, now that 056 records it. These sit with the
       other source filters rather than in their own tabs - the Inventory
       tab already IS the list, and a separate tab would be the same rows
       drawn by a second piece of code that could disagree with this one. */
    if(fSt==='local') rows=rows.filter(L=>L.source==='local');
    if(fSt==='redep') rows=rows.filter(L=>L.source==='redep');
    if(fPin==='1') rows=rows.filter(L=>pins.has(L.code)); if(fPin==='s') rows=rows.filter(L=>(S.get(L.code)||{}).state==='short'); if(fPin==='d') rows=rows.filter(L=>isDummy(L.sn)); if(fPin==='u') rows=rows.filter(L=>!L.code);
    /* 073: issued but never received, and nobody has been through it
       yet. The tick is what takes a row off this list - source stays
       'direct' for ever, because how a row came into being is history
       and does not change when the history is explained. */
    if(fPin==='n') rows=rows.filter(L=>(L.source==='pending'||L.source==='direct')&&!L.reconciled);
    rows.sort((a,b)=>(b.outDate||b.inDate).localeCompare(a.outDate||a.inDate));
    $('#tbl').innerHTML=`<thead><tr>${OWNER()?'<th style="width:34px"><input type="checkbox" class="tickbox" onchange="selAllShown(this.checked)" title="Select every row shown"></th>':''}<th style="width:44px">Pin</th><th>Material code</th><th>Material name</th><th>Category</th><th>Project</th><th>UoM</th><th style="text-align:right">Qty</th><th>SN / drum</th><th>Inbound date</th><th>Inbound ref</th><th>From</th><th>Reservation no</th><th>Current location</th><th>Outbound date</th><th>Outbound ref</th><th>Status</th><th style="width:40px"></th></tr></thead><tbody>${
      /* SITE ID / PARTY AND SITE NAME ARE GONE FROM THIS GRID. Current
         location already answers it - "Site ZZ0071", "3P · <company>",
         or the bin - and carries the outbound ref beside it. Two
         columns giving the same answer is why nothing else fitted on
         screen, and the one that stayed is the one that says where the
         thing is NOW rather than where it has been. Still searchable:
         the filter at the top of renderInv reads site, siteName and
         fromSite whether or not they are drawn. */
      rows.map(L=>{
        const where=L.status==='out'?(L.party?`<span class="loc-tp">3P · ${esc(L.party)}</span>`:`<span class="loc-site">Site ${L.site}</span>`):esc(L.loc);
        const st=L.drum?`<span class="st wh">ON DRUM</span>`:L.pending?'<span class="st low">DIRECT ISSUE · NOT RECEIVED</span>':L.party?'<span class="st tp">WITH 3RD PARTY</span>'+condChip(L.cond):L.status==='out'?'<span class="st out">ISSUED TO SITE</span>':L.source==='return'?'<span class="st rt">RETURNED · IN STOCK</span>'+condChip(L.cond):'<span class="st wh">IN STOCK</span>';
        const sn=L.drum?`<span class="drumtag">${esc(L.drum.name)}</span> <span style="color:var(--dim)">${L.drum.lower}–${L.drum.cur}</span>`:L.read?`<span style="color:#ffd9a8">reading ${L.read.start}–${L.read.end}</span>`:(editSn===L.id?`<input class="in mono" style="padding:4px 8px;width:190px" placeholder="real SN" onkeydown="if(event.key==='Enter')setSN(${L.id},this.value)" onblur="setSN(${L.id},this.value)" autofocus>`:snHtml(L.sn)+(isDummy(L.sn)?`<button class="fixsn" onclick="editSn=${L.id};renderInv(${L.id})">set real SN</button>`:''));
        const out=L.drum?(L.drum.cuts.length?L.drum.cuts.map(c=>tkChip(c.ticket)).join(' '):'—'):tkChip(L.outTicket);
        return `<tr data-row="${L.id}" class="${L.id===hiId?'hl':''}${selIds.has(L.id)?' sel':''}">${OWNER()?`<td>${tickBox(L)}</td>`:''}<td>${pinBtn(L.code)}</td><td class="code">${L.code}${L.isNew?'<span class="newtag">NEW</span>':''}</td><td class="name" title="${esc(L.name)}">${esc(L.name)}</td><td><span class="chip">${esc(L.cat)}</span></td><td><span class="chip pj">${esc(L.project)}</span></td><td>${L.uom}</td><td class="num">${fmt(L.qty)}</td><td class="sn">${sn}</td><td class="dt">${L.inDate}</td><td>${tkChip(L.inTicket)}</td><td>${originOf(L)||'<span style="color:var(--dim)">—</span>'}</td><td class="rsv">${L.res||'<span style="color:var(--dim)">—</span>'}</td><td class="dt">${where}</td><td class="dt">${L.outDate||(L.drum&&L.drum.cuts.length?'cuts →':'—')}</td><td>${out}</td><td>${st}</td><td>${rowEdit(L.id,L.sn||L.code||L.name)}</td></tr>`}).join('')}</tbody>`;
  }
  drawSelBar();
  $('#nInv').textContent=lines.length;
}
let editSn=null;
async function setSN(id,v){ if(editSn!==id) return; editSn=null; v=v.trim(); const L=lById(id); if(v&&v!==L.sn){ try{ await DB.whSetSN(id,v); toast(`${L.sn} → ${v}`); L.sn=v; }catch(e){ toast(e.message); } } renderAll(); }
async function setMin(c,v){ const n=parseFloat(v); try{ await DB.whMin(c,n>0?n:null); if(n>0) mins[c]=n; else delete mins[c]; renderAll(); }catch(e){ toast(e.message); } }

/* ================= TICKET LISTS ================= */
/* iFilter is the outbound twin of rFilter. dest already holds 'site'
   or 'party' on every outbound note, so nothing new is stored and
   nothing is derived - the filter reads the column. An older note
   with no dest counts as a site one, which is what kindChip and the
   payload builder already assume. */
let rSel=null, iSel=null, rFilter='', iFilter='';
/* NEWEST FIRST BY NUMBER, NOT BY DATE.

   Both lists sorted on t.date, and both read 0002, 0003, 0001 and
   0010, 0008, 0009, 0007. Nothing was wrong with the sort - several
   notes share a date and their order within it was whatever the
   array held, and a backdated note takes a HIGHER number than notes
   dated after it, which is the consequence 077 wrote down when the
   sequence was made to run on. So date order and number order are
   genuinely different orders, and he wants the number.

   Sorted on the id, descending. The trailing digits are compared as
   a number rather than as text, so a number that is not padded to
   four still lands in the right place.

   THIS GROUPS BY KIND, and that is not a side effect to apologise
   for - IBN and IBR are two counters, so there is no single sequence
   that could interleave them meaningfully. 0057 of one and 0057 of
   the other are unrelated numbers. Within a kind it reads straight
   down, which is what was asked for, and the filter above the list
   narrows to one kind when that is what he wants to read. Notes
   issued under the old GRN/SRN/OBN scheme sort below the TW ones,
   which is also newest-first, since every TW number is later. */
const noKey=id=>{ const s=String(id||''), m=s.match(/^(.*?)(\d+)$/);
  return m?m[1]+m[2].padStart(10,'0'):s; };
const byNo=(a,b)=>noKey(b.id).localeCompare(noKey(a.id));
/* THE CHIP SAYS WHAT THE ID SAYS.

   The ids have read TW-IBN and TW-IBR since 076 while the chip
   beside them still read GRN - NEW STOCK and SRN - SITE RETURN, so
   the same note was labelled two ways on one line.

   His naming: TW is Tooway, IBN InBoundNew, IBR InBoundReturn, OBS
   OutBoundSite, OBT OutBoundThird. The chip carries the code and the
   plain English stays as it is, because "New stock" and "Site
   return" are the words used on the import toggle and in the form
   and there is no reason for the list to say it differently.

   wh_notes.kind is untouched and still reads GRN / SRN / OBN / RTN.
   This is the label, not the column - the page already builds a
   note's type from the kind and nothing downstream learns a new
   vocabulary. The outbound list had no chip at all; it gets one,
   because OBS and OBT are a distinction worth seeing without
   reading the id. */
/* KEPT SHORT ENOUGH TO FIT, which is the other half of the clipping
   above. The list column is 358px and the row holds a tick box, a
   17-character id, this chip and the date. With the full words -
   "IBR · SITE RETURN" - the chip ran past the end and ellipsised,
   which is the complaint the date had. One word each, measured at
   the real width; where the note went is on the line below anyway. */
const kindChip=t=>t.type==='DN'
  ? (t.dest==='party' ? ['tp','OBT \u00b7 3RD PARTY'] : ['dn','OBS \u00b7 SITE'])
  : (t.type==='RT'    ? ['rt','IBR \u00b7 RETURN'] : ['wh','IBN \u00b7 NEW']);
function ticketMatches(t,q){ if(!q) return true; q=q.toLowerCase(); return [t.id,t.site,t.siteName,t.project,t.ref,t.requestedBy,t.res,t.party,t.partyRef].join(' ').toLowerCase().includes(q)||t.items.some(x=>{const L=lById(x.lineId??x);return L&&[L.sn,L.code,L.drum&&L.drum.name].join(' ').toLowerCase().includes(q)}); }
function renderRList(){
  setTimeout(drawTkBar,0);
  const q=$('#rq').value.trim();
  $('#rList').innerHTML=tickets.filter(t=>t.type!=='DN'&&(!rFilter||t.type===rFilter)&&(!proj||t.project===proj)&&ticketMatches(t,q)).sort(byNo).map(t=>`<div class="tic ${rSel===t.id?'on':''}${tkSel.has(t.id)?' sel':''}" onclick="openTicket('${t.id}')"><div class="a">${tkBox(t)}<span class="tk ${tkCls(t.id)}">${t.id}</span><span class="st ${kindChip(t)[0]}">${kindChip(t)[1]}</span><span class="d">${dshort(t.date)}</span></div><div class="b">${ticketTitle(t)}</div><div class="c">${esc(t.project)} · ${t.items.length} item${t.items.length===1?'':'s'} · by ${esc(t.by)}${t.res?` · <span class="rsv">RSV ${t.res}</span>`:''}</div></div>`).join('')||'<div class="empty">No tickets.</div>';
  $('#nRc').textContent=tickets.filter(t=>t.type!=='DN').length;
}
function renderIList(){
  setTimeout(drawTkBar,0);
  const q=$('#iq').value.trim();
  $('#iList').innerHTML=tickets.filter(t=>t.type==='DN'&&(!iFilter||(t.dest||'site')===iFilter)&&(!proj||t.project===proj)&&ticketMatches(t,q)).sort(byNo).map(t=>`<div class="tic ${iSel===t.id?'on':''}${tkSel.has(t.id)?' sel':''}" onclick="openTicket('${t.id}')"><div class="a">${tkBox(t)}<span class="tk dn">${t.id}</span><span class="st ${kindChip(t)[0]}">${kindChip(t)[1]}</span><span class="d">${dtshort(t)}</span></div><div class="b">${t.dest==='party'?`<span style="color:var(--tp)">${esc(t.party)}</span> · 3rd party${t.purpose?' · '+esc(t.purpose):''}`:`${t.site} · ${esc(t.siteName)}`}</div><div class="c">${esc(t.project)} · ${t.items.length} item${t.items.length===1?'':'s'} · asked by ${esc(t.requestedBy)}</div></div>`).join('')||'<div class="empty">No outbound notes.</div>';
  $('#nDn').textContent=tickets.filter(t=>t.type==='DN').length;
}
function openTicket(id){ syncSettle();
  $('#gr').hidden=true; const t=tById(id); if(!t) return;
  if(t.type==='DN'){ iSel=id; go('iss'); renderIList(); showDispatch(t); }
  else { rSel=id; go('rcv'); renderRList(); showInbound(t); }
}

/* ================= RECEIVE ================= */
/* FIFTEEN ROWS THAT ARE ONE DELIVERY. A bulk cable receipt is the
   same material code against the same reservation, arriving as drum
   after drum, and on the note it looked like fifteen unrelated lines
   that happened to be next to each other. Grouped here so it reads as
   what it is: the rows are banded, numbered within their group, and
   the first of each carries what the whole group came to.

   Two rows is a group. One is just a drum. The reservation is required
   because that is what makes them one delivery rather than the same
   cable received twice on different days. */
function bulkGroups(items){
  const g=new Map();
  items.forEach(L=>{ if(!L||!L.drum) return; const k=String(L.res||'').trim(); if(!k) return;
    const key=k+'|'+(L.code||''); if(!g.has(key)) g.set(key,[]); g.get(key).push(L); });
  const out=new Map(); let n=0;
  for(const [,ls] of g){ if(ls.length<2) continue; n++;
    const qty=ls.reduce((a,L)=>a+Math.max(0,(+L.drum.origUpper||0)-(+L.drum.origLower||0)),0);
    ls.forEach((L,i)=>out.set(L.id,{n,idx:i+1,of:ls.length,qty,res:String(L.res||'').trim()}));
  }
  return out;
}
function showInbound(t){
  const items=t.items.map(lById);
  const BULK=bulkGroups(items);
  const kv=(k,v)=>`<div class="f"><label>${k}</label><div class="in" style="background:rgba(5,10,28,.25)">${v||'—'}</div></div>`;
  $('#rPane').innerHTML=`<div class="h"><span class="tk ${tkCls(t.id)}" style="font-size:14px">${t.id}</span><h3>${t.type==='RN'?'Inbound · returned from site (RTN)':t.type==='RT'?'Inbound · site return (SRN)':'Inbound · new stock (GRN)'}</h3>${t.type==='RN'&&t.reverses?`<span class="tk dn" title="the note this reverses" onclick="openTicket('${esc(t.reverses)}')" style="cursor:pointer;margin-left:8px">↩ ${esc(t.reverses)}</span>`:''}<div class="sp"></div><button class="btn sm" onclick="printNote('${t.id}')">Print note</button>${noteEditBtn(t)}<button class="btn sm danger" onclick="delNote('${t.id}')" title="Delete this note and remove what it booked in">Delete note</button></div>
  <div class="pbody">
    ${t.type==='RT'?`<div class="box rt"><h4>Site return details</h4><div class="fh five">${kv('Site ID',`<span class="mono">${esc(siteCell(t))}</span>`)}${kv('Site name',esc(t.siteName))}${kv('Removed on',t.removed?dshort(t.removed):'<span style="color:var(--dim)">not known</span>')}${kv('Inbound date',dshort(t.date))}${kv('Returned by',esc(t.by))}</div><div class="fh">${kv('Return note',esc(t.ref))}${kv('Project',esc(t.project))}</div></div>`
    :`<div class="box"><div class="seghd"><h4>Delivery</h4>${E?'':`<div class="seg"><button class="${!R?'on':''}" onclick="nIn.type='IN';keepHead();drawInbound()">New stock</button><button class="${R?'on':''}" onclick="nIn.type='RT';keepHead();drawInbound()">Return from site</button></div>`}</div><div class="fh">${kv('Inbound date',dshort(t.date))}${kv('Project',esc(t.project))}${kv('Reservation no',`<span class="mono">${esc(t.res)}</span>`)}${kv('Received by',esc(t.by))}</div><div class="fh">${kv('Supplier DN / PO',esc(t.ref))}${kv('From warehouse',whOfNote(t))}${kv('Vendor',vendorOfNote(t))}</div></div>`}
    ${(()=>{const ks=[];items.forEach(L=>{const k=String(L.res||'').trim();if(k&&!ks.includes(k))ks.push(k)});
       return ks.map(k=>rsvLine(rsvTotals(k,null))).join('')})()}
    <div class="rows"><table style="min-width:1560px"><thead><tr><th style="width:36px">#</th><th style="width:120px">Code</th><th>Material name</th><th style="width:100px">Category</th><th style="width:60px">UoM</th><th style="width:70px;text-align:right">Qty</th><th style="width:130px">Reservation</th><th style="width:220px">SN / drum / reading</th>${t.type==='RT'?'<th style="width:100px">Condition</th>':''}<th style="width:110px">Site ID</th><th style="width:160px">Site name</th><th style="width:240px">Current location</th><th style="width:40px"></th></tr></thead><tbody>
    ${items.map((L,i)=>{const w=whereOf(L); const b=BULK.get(L.id);
      return `<tr class="${b?'bulk b'+(b.n%2):''}"><td class="dt">${i+1}${b?`<span class="bn">${b.idx}/${b.of}</span>`:''}</td><td class="code">${L.code}</td><td class="name">${esc(L.name)}${b&&b.idx===1?`<span class="bulkchip">one delivery · ${b.of} drums · ${fmt(b.qty)} m</span>`:''}</td><td><span class="chip">${esc(L.cat)}</span></td><td>${L.uom}</td><td class="num">${fmt(L.drum?L.drum.upper-L.drum.lower:L.qty)}</td><td class="rsv">${esc(L.res)||'<span style="color:var(--dim)">—</span>'}</td><td class="sn">${L.drum?`<span class="drumtag">${esc(L.drum.name)}</span> ${L.drum.lower}–${L.drum.upper} m`:L.read?`<span style="color:#ffd9a8">reading ${L.read.start}–${L.read.end}</span>`:snHtml(L.sn)}</td>${t.type==='RT'?`<td>${L.cond&&L.cond!=='Good'?condChip(L.cond):'<span class="st ok">GOOD</span>'}</td>`:''}<td class="code">${esc(L.fromSite)||'<span style="color:var(--dim)">—</span>'}</td><td>${esc(L.fromSiteName)||'<span style="color:var(--dim)">—</span>'}</td><td class="dt"><span style="color:${w.cls==='st'?'var(--site)':'var(--ok)'}">${esc(w.top)}</span></td><td>${rowDel(t,L.id,L.sn||L.name)}</td></tr>`}).join('')}
    </tbody></table></div>
  </div>`;
}
/* ================= UNDO AND REDO, INSIDE THE OPEN FORM =============
   WHAT THIS IS AND IS NOT. It undoes edits to the form in front of
   him - a row added, a row removed with ✕, a field changed, a stock
   line picked. It does NOT undo a filed note. A note that has been
   saved has moved stock, and reversing that quietly from a ⟲ button
   beside the row buttons would be a different and far more dangerous
   feature wearing the same clothes. Filed movements already have
   Delete note, which says what it will do, and the reconcile edit.

   WHY IT IS NEEDED. A note can run to a hundred rows. One mis-click
   on ✕ in the middle of that, and the only way back was to remember
   what had been there.

   HOW IT RECORDS. The whole form is one small JSON object, so a step
   is a snapshot of it rather than a list of described actions - no
   action can be forgotten, because nothing has to be described.
   Snapshots are taken where the rows are redrawn, which is every
   structural change, and on the change event for a field, which is
   when the browser considers an edit finished rather than on every
   keystroke. Identical snapshots are dropped, so a redraw that
   changed nothing does not fill the history.

   IT MUST NOT FIGHT THE DIRTY HOLD. formDirty() reads nIn and nDn, so
   restoring a step puts the restored object back in the same global
   and the hold keeps working off it - including going quiet again if
   he undoes all the way back to an empty form, which is correct:
   there is then nothing to protect. */
const HIST_MAX=60;
const HIST={ in:{past:[],future:[],last:null}, out:{past:[],future:[],last:null} };
let histLock=false;
const histOf=w=>w==='in'?nIn:nDn;
function histSnap(w){
  if(histLock) return;
  const h=HIST[w], st=histOf(w);
  if(!st){ if(h.last!==null) histClear(w); return; }
  let str; try{ str=JSON.stringify(st); }catch(e){ return; }
  if(str===h.last) return;
  if(h.last!==null){ h.past.push(h.last); if(h.past.length>HIST_MAX) h.past.shift(); }
  h.last=str; h.future.length=0; histPaint(w);
}
function histClear(w){ const h=HIST[w]; h.past.length=0; h.future.length=0; h.last=null; histPaint(w); }
function histPut(w,str){
  histLock=true;
  try{ const o=JSON.parse(str);
    if(w==='in'){ nIn=o; drawInbound(); } else { nDn=o; drawDispatch(); } }
  finally{ histLock=false; }
  histPaint(w);
}
function histUndo(w){ const h=HIST[w]; if(!h.past.length) return;
  h.future.push(h.last); h.last=h.past.pop(); histPut(w,h.last); }
function histRedo(w){ const h=HIST[w]; if(!h.future.length) return;
  h.past.push(h.last); h.last=h.future.pop(); histPut(w,h.last); }
function histBtns(w){
  const h=HIST[w];
  return '<button class="btn sm hist" data-h="undo" onclick="histUndo(\''+w+'\')"'
    + (h.past.length?'':' disabled')+' title="Undo the last change to this form (Ctrl+Z)">⟲</button>'
    + '<button class="btn sm hist" data-h="redo" onclick="histRedo(\''+w+'\')"'
    + (h.future.length?'':' disabled')+' title="Redo (Ctrl+Shift+Z)">⟳</button>';
}
/* the buttons are inside the pane the redraw replaces, so after a
   restore they are repainted in place rather than redrawn */
function histPaint(w){
  const pane=document.getElementById(w==='in'?'rPane':'iPane'); if(!pane) return;
  const h=HIST[w];
  const u=pane.querySelector('.hist[data-h="undo"]'), r=pane.querySelector('.hist[data-h="redo"]');
  if(u) u.disabled=!h.past.length;
  if(r) r.disabled=!h.future.length;
}
/* a field edit is one step when the browser says the edit is over,
   not one step per keystroke */
document.addEventListener('change',e=>{
  if(histLock) return;
  if(e.target.closest&&e.target.closest('#rPane')&&nIn) histSnap('in');
  if(e.target.closest&&e.target.closest('#iPane')&&nDn) histSnap('out');
},true);
/* Ctrl+Z / Ctrl+Shift+Z. Inside a text box the browser's own undo is
   the better answer - it steps through what was typed - so this stays
   out of the way there and takes over everywhere else, which is where
   the mis-clicks happen. */
document.addEventListener('keydown',e=>{
  if(!(e.ctrlKey||e.metaKey)) return;
  const k=(e.key||'').toLowerCase();
  if(k!=='z'&&k!=='y') return;
  const t=e.target, tag=(t&&t.tagName||'').toUpperCase();
  if(tag==='TEXTAREA'||(tag==='INPUT'&&/^(text|search|url|tel|email|number|password|)$/i.test(t.type||''))) return;
  const w=nIn?'in':nDn?'out':null; if(!w) return;
  e.preventDefault();
  if(k==='y'||e.shiftKey) histRedo(w); else histUndo(w);
});
let nIn=null;
function newInbound(){ syncSettle(); histClear('in'); rSel=null; renderRList(); /* ONE blank row. It used to start with three, which is a guess about
     how many things are on the paper - usually wrong, and the empties sit
     there looking like work not done. + Add row costs one click. */
  nIn={type:'IN',rows:[{}]}; drawInbound(); }
function drawInbound(){
  const R=nIn.type==='RT', today=window.today();
  const E=nIn.edit;
  /* the kind of a filed note is not editable: a GRN that became an
     SRN would have to move stock it has already booked in */
  $('#rPane').innerHTML=`<div class="h"><h3>${E?'Editing '+esc(E):'New inbound'}</h3><span class="k">${E?'every row at once · ✕ removes one · changes land together':'gets its ticket no when saved'}</span><div class="sp"></div>
    ${histBtns('in')}</div>
  <div class="pbody">
    ${R?`<div class="box rt"><div class="seghd"><h4>Site return details</h4>${E?'':`<div class="seg"><button class="${!R?'on':''}" onclick="nIn.type='IN';keepHead();drawInbound()">New stock</button><button class="${R?'on':''}" onclick="nIn.type='RT';keepHead();drawInbound()">Return from site</button></div>`}</div><div class="fh">
      <div class="f"><label>Removed on · optional</label><input class="in mono" type="date" id="nRem" value="${nIn.removed||''}"><small>leave empty if not known</small></div>
      <div class="f"><label>Inbound date</label><input class="in mono" type="date" id="nDate" value="${nIn.date||today}"><small>the day it reached the warehouse</small></div>
      <div class="f"><label>Returned by</label><input class="in" id="nBy" placeholder="team / rigger" value="${esc(nIn.by||'')}"></div>
    </div><div class="fh"><div class="f"><label>Return note no</label><input class="in mono" id="nRef" placeholder="paper note no" value="${esc(nIn.ref||'')}"></div><div class="f"><label>Project</label>${pjBox()}</div></div></div>`
    :`<div class="box"><div class="seghd"><h4>Delivery</h4>${E?'':`<div class="seg"><button class="${!R?'on':''}" onclick="nIn.type='IN';keepHead();drawInbound()">New stock</button><button class="${R?'on':''}" onclick="nIn.type='RT';keepHead();drawInbound()">Return from site</button></div>`}</div><div class="fh">
      <div class="f"><label>Inbound date</label><input class="in mono" type="date" id="nDate" value="${nIn.date||today}"></div>
      <div class="f"><label>Project</label>${pjBox()}</div>
      <div class="f"><label>Local purchase</label><button class="dbtn ${nIn.local?'on':''}" style="margin-top:0;padding:9px 12px" onclick="keepHead();nIn.local=!nIn.local;if(nIn.local){nIn.res='';nIn.wh=''}drawInbound()">${nIn.local?'● Local purchase':'Mark as local purchase'}</button></div>
      <div class="f"><label>Vendor · who owns it</label>${pickBox('vendor',{id:'nVen',value:nIn.vendor,first:'Pick a vendor…'})}<small>written onto every row, correctable per row later</small></div>
      <div class="f"><label>Received by</label><input class="in" id="nBy" value="${esc(nIn.by||ME())}"></div>
    </div><div class="fh"><div class="f"><label>From warehouse</label>${pickBox('source',{id:'nWh',value:nIn.wh,first:nIn.local?'local purchase - no warehouse':'Pick a warehouse…',extra:nIn.local?'disabled':''})}<small>${nIn.local?'a local purchase comes from nobody\'s warehouse':'+ New warehouse… adds one for everybody'}</small></div><div class="f"><label>Supplier DN / PO</label><input class="in mono" id="nRef" placeholder="e.g. Huawei DN 89501" value="${esc(nIn.ref||'')}"></div></div></div>`}
    <div class="rows"><table style="min-width:1760px"><thead><tr><th style="width:2.2%">#</th><th style="width:11.5%">Material code</th><th style="width:14.8%">Material name</th><th style="width:7.5%">Category</th><th style="width:4%">UoM</th><th style="width:4.3%">Qty</th>${R?'':'<th style="width:8%">Reservation</th>'}<th style="width:11%">SN</th>${R?'<th style="width:8%">Condition</th>':''}<th style="width:6%">Site ID</th><th style="width:9%">Site name</th><th style="width:7.5%">WH location</th><th style="width:9.8%">Remarks</th><th style="width:4.4%"></th></tr></thead><tbody id="nBody"></tbody></table></div>
    <div id="rsvRoll"></div>
    <button class="btn sm" style="margin-top:10px" onclick="nIn.rows.push({});drawRows()">+ Add row</button>

  </div>
  <div class="ff"><div class="msg" id="nMsg">Type a code or part of a name. Codes in Material Codes fill in by themselves. Cable on a drum → <b style="color:#ffd9a8">Drum</b>${R?'; a loose cable piece → <b style="color:#ffd9a8">Cable</b> and write its two readings':''}.</div><button class="btn" onclick="${E?`openTicket('${esc(E)}')`:'newInbound()'}">${E?'Cancel':'Clear'}</button><button class="btn pri" onclick="saveInbound()">${E?'Save changes':'Save inbound'}</button></div>`;
  drawRows();
}
/* THE PROJECT BOX. Written once because the delivery form and the
   return form both have one, and because a local purchase needs it off
   rather than empty: these are 35/10 lugs, tape, ties, bondings, IF
   leads - bought for everything at once, deliberately tied to no
   project. Defaulting them into one would be inventing an answer. */
function pjBox(){
  if(nIn.local) return '<select class="in" id="nPj" disabled><option value="">no project · local purchase</option></select>'
    +'<small>bought for everything at once - a local purchase belongs to no one project</small>';
  return pickBox('project',{id:'nPj',value:nIn.project});
}
/* REDEP, PER ROW. A REDEP is material taken off a site that does not
   go back to Dialog - so it is a site return that stays with us, and
   which pieces stay is decided piece by piece, not by the note. The
   row's source goes out as 'redep' or 'return' accordingly; wh_inbound
   reads the row first from 064. */
function toggleRedep(i){ const r=nIn.rows[i]; r.redep=!r.redep; drawRows(); }
function keepHead(){ ['nPj:project','nRem:removed','nDate:date','nBy:by','nRef:ref','nWh:wh','nVen:vendor'].forEach(p=>{const [i,k]=p.split(':');const e=$('#'+i);if(e&&!e.disabled)nIn[k]=e.value}); }
/* A row only offers Drum / Roll once it IS cable - by its category, or
   by its unit. Before that the row is one line with nothing extra on
   it. The same test hides "SN unreadable": a drum has no serial that
   could be unreadable. */
const CABLECATS=['Cables','Fibers','Jumpers'];
const isCableRow=r=>!!(r.drum||r.cable)||CABLECATS.includes(r.cat)||r.uom==='M'||r.uom==='ROLL';
/* ---- ONE LINE, MANY SPOOLS ------------------------------------------

   A GIN line reads 9,000 m of one power cable with no serials.
   Physically that is sixteen drums of 500, one of 600 and a roll of
   400 - eighteen objects wearing one row. Booked as a single 9,000 m
   item it is wrong the moment he cuts from one of them: the readings
   would describe a spool that does not exist.

   THIS IS THE OTHER HALF OF 071. Part-issuing a count and splitting a
   delivery into its units are the same assumption failing in two
   directions - one row standing for many physical things - so they
   share a vocabulary rather than growing two. 071's wh_assert_splits
   names the difference when the units do not come to the line, and
   this says the same sentence in the same shape before he ever
   reaches the database.

   ONLY POWER, IF AND EARTH CABLES, which is what he asked for. There
   is no category for those three - Cables and Power are the nearest -
   so it is matched on the material name, where HUA_PWR_...,
   ..._IF_... and ..._EARTH_... all say so plainly. A decision, and
   named as one: a row whose name does not say which kind of cable it
   is does not get the button. */
const SPLIT_KINDS=/(^|[^A-Za-z])(PWR|POWER|IF|EARTH|ERTH)([^A-Za-z]|$)/i;
const canSplit=r=>isCableRow(r)&&!r.drum&&!r.splitOf&&SPLIT_KINDS.test(String(r.name||''));
/* every row generated from one line, so the sum can be checked and
   the group can be read back as a group */
let splitSeq=0;
function openSplit(i){
  const r=nIn.rows[i]; if(!canSplit(r)) return;
  r._split={n:'',each:'',pack:'drum',prefix:'',start:1};
  drawRows();
}
function closeSplit(i){ delete nIn.rows[i]._split; drawRows(); }
function splitField(i,k,v){ const r=nIn.rows[i]; if(r._split) r._split[k]=v; splitPreview(i); }
function splitPlan(r){
  const s=r._split||{}, n=Math.max(0,Math.floor(+s.n||0)), each=+s.each||0;
  return { n, each, total:n*each, want:+r.qty||0, short:(+r.qty||0)-n*each };
}
function splitPreview(i){
  const el=$('#spv'+i); if(!el) return;
  const p=splitPlan(nIn.rows[i]);
  if(!p.n||!p.each){ el.innerHTML='<span style="color:var(--dim)">how many, and how long is each</span>'; return; }
  el.innerHTML=p.short===0
    ? '<b style="color:var(--ok)">'+fmt(p.total)+' m in '+p.n+' · exactly the line</b>'
    : '<b style="color:var(--bad)">'+fmt(p.total)+' m in '+p.n+' · the line says '+fmt(p.want)
      +' m - a difference of '+fmt(Math.abs(p.short))+' m</b>';
}
/* SIXTEEN IDENTICAL DRUMS IS THE COMMON CASE, so they are named in a
   series rather than sixteen times by hand. The prefix defaults to
   nothing and he can rename any of them afterwards - they are
   ordinary rows once they exist. */
function applySplit(i){
  const r=nIn.rows[i], p=splitPlan(r), s=r._split||{};
  if(!p.n||!p.each){ toast('How many, and how long is each?'); return; }
  const key='S'+(++splitSeq);
  const pre=String(s.prefix||'').trim(), from=Math.max(1,Math.floor(+s.start||1));
  const made=[];
  for(let k=0;k<p.n;k++){
    made.push(Object.assign({},r,{_split:undefined, splitOf:key, splitTotal:p.want,
      qty:p.each, uom:'M', pack:s.pack==='roll'?'roll':'drum',
      drum:{name:pre?pre+'-'+pad(from+k):'', lower:0, upper:p.each}}));
    delete made[made.length-1]._split;
  }
  nIn.rows.splice(i,1,...made);
  drawRows();
  toast(p.n+' '+(s.pack==='roll'?'roll':'drum')+(p.n===1?'':'s')+' added · '+fmt(p.total)+' m');
}
function mcState(r,i){
  if(!r.code) return '';
  if(r.known){
    const m=MC.get(r.code);
    return '<span class="mstate ok">✓ '+esc(m&&m.name?m.name:'in Material Codes')+'</span>';
  }
  const ready=!!(String(r.name||'').trim()&&r.cat);
  return '<span class="mstate nw">● not in Material Codes</span>'
    + (OWNER()
        ? '<button class="addmc" '+(ready?'':'disabled title="give it a name and a category first"')
          +' onclick="addCodeHere('+i+')">+ Add '+esc(r.code)+' to Material Codes</button>'
        : '<span class="mstate nw">it will show on New materials</span>');
}
/* The same add as the New materials tab, reachable from the row. It is
   owner-only because materials_write is is_owner(); for anyone else the
   row just says where the code will turn up. */
async function addCodeHere(i){
  const r=nIn.rows[i];
  if(!OWNER()){ toast('Only the owner adds to Material Codes.'); return; }
  const name=String(r.name||'').trim();
  if(!r.code||!name||!r.cat){ toast('A code needs its name and category before it can be added.'); return; }
  const type=TYPE_OF[r.cat]||r.cat;
  try{
    await DB.whAddMaterial(r.code,name,type);
    MC.set(r.code,{code:r.code,name:name,cat:type});
    newMats.delete(r.code);
    r.known=true;
    lines.forEach(L=>{ if(L.code===r.code) L.isNew=false; });
    toast(r.code+' added to Material Codes');
    drawRows();
  }catch(e){ toast(e.message||String(e)); }
}
function drawRows(){
  /* every structural change to this form comes through here - a row
     added, removed, split, a line picked - so this is where a step is
     recorded. An identical snapshot is dropped, so a redraw that
     changed nothing is not a step. */
  histSnap('in');
  /* redrawn with the rows, because the whole point is that it moves
     while he is still entering drums */
  const rr=$('#rsvRoll'); if(rr) rr.innerHTML=rsvStrip(nIn.rows);
  setTimeout(()=>nIn.rows.forEach((r,i)=>{ if(r._split) splitPreview(i); }),0);
  $('#nBody').innerHTML=nIn.rows.map((r,i)=>{
        /* WHAT THE CODE TURNED OUT TO BE, on the row. A code that resolves
       shows its Material Codes description, because the number means
       nothing on its own and he is checking the box against the row.
       A code that does not resolve says so AND offers to add it right
       here - that is the moment he knows what the thing is, and sending
       him to another tab to say so is how it ends up never said. */
    const st=mcState(r,i);
    const d=r.drum, RT=nIn.type==='RT', c=r.cable, ncol=13, tw=snTwin(r.sn);
    const cl=c&&r.ra!==''&&r.rb!==''&&r.ra!=null&&r.rb!=null?Math.abs(+r.rb-+r.ra):'';
    return `<tr><td class="dt">${i+1}</td>
    <td class="cell"><input class="in mono" value="${esc(r.q??r.code??'')}" placeholder="${nIn.local?'name it - no code needed':'code or name'}" oninput="acType(${i},this)" onblur="setTimeout(()=>closeAc(${i},this),180)">${st}
      ${isCableRow(r)?`<button class="dbtn ${d&&r.pack!=='roll'?'on':''}" onclick="toggleDrum(${i},'drum')">${d&&r.pack!=='roll'?'● Drum':'+ Drum'}</button> <button class="dbtn ${d&&r.pack==='roll'?'on':''}" onclick="toggleDrum(${i},'roll')">${d&&r.pack==='roll'?'● Roll':'+ Roll'}</button>${!d&&!c?'<span class="mstate lenok">a plain length is fine - add Drum or Roll only if it is on one</span>':''}${canSplit(r)?` <button class="dbtn" onclick="openSplit(${i})" title="One line that is physically several drums or rolls">⑂ Split into units</button>`:''}`:''}${RT?` <button class="dbtn ${c?'on':''}" onclick="toggleRCable(${i})">${c?'● Cable':'+ Cable'}</button> <button class="dbtn ${r.redep?'on':''}" title="${r.redep?'kept and redeployed - not going back to Dialog':'going back to Dialog'}" onclick="toggleRedep(${i})">${r.redep?'● REDEP':'+ REDEP'}</button>`:''}<div class="ac" id="ac${i}" hidden></div></td>
    <td><input class="in" value="${esc(r.name||'')}" placeholder="${r.code&&!r.known?'type the material name':'fills from Material Codes'}" ${r.known?'readonly':''} oninput="nIn.rows[${i}].name=this.value"></td>
    <td>${r.known?`<input class="in" readonly value="${esc(r.cat)}">`:`<select class="in" onchange="nIn.rows[${i}].cat=this.value"><option value="">category · later</option>${CATS.map(c=>`<option ${r.cat===c?'selected':''}>${c}</option>`).join('')}</select>`}</td>
    <td><select class="in" onchange="nIn.rows[${i}].uom=this.value">${['EA','M','SET','ROLL','BOX'].map(u=>`<option ${(r.uom||'EA')===u?'selected':''}>${u}</option>`).join('')}</select></td>
    <td><input class="in mono" id="iq${i}" style="text-align:right" value="${d?Math.max(0,(d.upper||0)-(d.lower||0)):c?cl:(r.qty||1)}" ${d||c?'readonly':''} placeholder="${c?'readings':''}" oninput="nIn.rows[${i}].qty=+this.value"></td>
    ${RT?'':`<td><input class="in mono" value="${esc(r.res||'')}" placeholder="4900000123" oninput="nIn.rows[${i}].res=this.value;const rr=$('#rsvRoll');if(rr)rr.innerHTML=rsvStrip(nIn.rows)"></td>`}
    <td><input class="in mono" value="${esc(r.sn||'')}" placeholder="${d?'drum has no SN':c?'cable has no SN':nIn.local?'no serial':'scan or type'}" ${d||c?'readonly':''} oninput="nIn.rows[${i}].sn=this.value;snWarn(${i},0)"><span id="snw0_${i}">${tw?twinSays(tw):''}</span></td>
    ${RT?`<td><select class="in" onchange="nIn.rows[${i}].cond=this.value" style="${r.cond&&r.cond!=='Good'?'color:'+(r.cond==='Faulty'?'var(--bad)':'var(--site)'):''}">${CONDS.map(x=>`<option ${(r.cond||'Good')===x?'selected':''}>${x}</option>`).join('')}</select></td>`:''}
    <td><input class="in mono" value="${esc(r.site||'')}" placeholder="${nIn.type==='RT'?'where from':'optional'}" oninput="nIn.rows[${i}].site=this.value.toUpperCase();const n=siteLookup(this.value);if(n){nIn.rows[${i}].siteName=n;const e=$('#isn${i}');if(e)e.value=n}"></td>
    <td><input class="in" id="isn${i}" value="${esc(r.siteName||'')}" placeholder="fills from Site Access" oninput="nIn.rows[${i}].siteName=this.value"></td>
    <td>${pickBox('location',{value:r.loc,first:'where it sits…',cls:'mono',extra:`onchange="nIn.rows[${i}].loc=this.value"`})}</td>
    <td><input class="in" value="${esc(r.remarks||'')}" placeholder="anything worth noting" oninput="nIn.rows[${i}].remarks=this.value"></td>
    <td class="rowx"><button class="tick${r.ok?' on':''}" title="${r.ok?'Checked - press to unlock':'Mark this row checked'}" onclick="nIn.rows[${i}].ok=!nIn.rows[${i}].ok;drawRows()">✓</button><button class="btn sm" style="padding:6px 9px" onclick="nIn.rows.splice(${i},1);drawRows()">✕</button></td></tr>
    ${c?`<tr class="drumrow"><td colspan="${ncol}"><div class="drumbox">
      <div><label>Start reading (m)</label><input class="in mono" style="text-align:right" value="${r.ra??''}" placeholder="marking at one end" oninput="nIn.rows[${i}].ra=this.value;rCabLen(${i})"></div>
      <div><label>End reading (m)</label><input class="in mono" style="text-align:right" value="${r.rb??''}" placeholder="marking at the other" oninput="nIn.rows[${i}].rb=this.value;rCabLen(${i})"></div>
      <div></div><div class="len" id="rl${i}">${manText(r)}</div></div></td></tr>`:''}
    ${r._split?`<tr class="drumrow"><td colspan="${ncol}"><div class="drumbox">
      <div><label>How many</label><input class="in mono" style="text-align:right" value="${esc(r._split.n)}" placeholder="16" oninput="splitField(${i},'n',this.value)"></div>
      <div><label>Each (m)</label><input class="in mono" style="text-align:right" value="${esc(r._split.each)}" placeholder="500" oninput="splitField(${i},'each',this.value)"></div>
      <div><label>They are</label><select class="in" onchange="splitField(${i},'pack',this.value)"><option value="drum"${r._split.pack!=='roll'?' selected':''}>Drums</option><option value="roll"${r._split.pack==='roll'?' selected':''}>Rolls</option></select></div>
      <div><label>Name them</label><input class="in mono" value="${esc(r._split.prefix)}" placeholder="ZZ-D" oninput="splitField(${i},'prefix',this.value)"><small>ZZ-D-01, ZZ-D-02 … leave empty to name them yourself</small></div>
      <div><label>Starting at</label><input class="in mono" style="text-align:right" value="${esc(r._split.start)}" oninput="splitField(${i},'start',this.value)"></div>
      <div class="len" id="spv${i}"></div>
      <div><button class="btn sm pri" onclick="applySplit(${i})">Add them</button> <button class="btn sm" onclick="closeSplit(${i})">Cancel</button></div>
    </div></td></tr>`:''}
    ${d?`<tr class="drumrow"><td colspan="${ncol}"><div class="drumbox">
      <div><label>Drum name</label><input class="in mono" value="${esc(d.name||'')}" placeholder="you name it, e.g. BLK16-04" oninput="nIn.rows[${i}].drum.name=this.value"></div>
      <div><label>Lower reading (m)</label><input class="in mono" style="text-align:right" value="${d.lower??''}" placeholder="inner end" oninput="nIn.rows[${i}].drum.lower=+this.value;drumLen(${i})"></div>
      <div><label>Upper reading (m)</label><input class="in mono" style="text-align:right" value="${d.upper??''}" placeholder="outer end" oninput="nIn.rows[${i}].drum.upper=+this.value;drumLen(${i})"></div>
      <div class="len" id="dl${i}">Cable on drum: <b>${fmt(Math.max(0,(d.upper||0)-(d.lower||0)))} m</b> · cuts are taken from the outer end, so the upper reading counts down.</div>
    </div></td></tr>`:''}`}).join('');
}
function toggleRCable(i){ const r=nIn.rows[i]; r.cable=!r.cable; if(r.cable){ delete r.drum; r.uom='M'; r.sn=''; } drawRows(); }
function rCabLen(i){ const r=nIn.rows[i]; $('#rl'+i).innerHTML=manText(r); if(r.ra!==''&&r.rb!==''&&r.ra!=null&&r.rb!=null) $('#iq'+i).value=Math.abs(+r.rb-+r.ra); }
function toggleDrum(i,pack){ const r=nIn.rows[i]; pack=pack||'drum';
  /* pressing the one already on turns it off; pressing the other swaps
     which word it is without losing readings already typed */
  if(r.drum&&(r.pack||'drum')===pack){ delete r.drum; delete r.pack; }
  else if(r.drum){ r.pack=pack; }
  else { delete r.cable; r.drum={name:'',lower:'',upper:''}; r.pack=pack; r.uom='M'; r.loc=r.loc||'DY-01'; }
  drawRows(); }
function drumLen(i){ const d=nIn.rows[i].drum; $('#dl'+i).querySelector('b').textContent=fmt(Math.max(0,(d.upper||0)-(d.lower||0)))+' m'; }
function lookup(code){ return MC.get(code)||newMats.get(code); }
/* The dropdown is position:fixed now, so it has to be told where to
   be. Anchored to the input it belongs to, flipped above when there is
   no room below, and clamped to the window so a column on the far
   right of a scrolled grid does not push it off screen. */
function placeAc(box,el){
  const r=el.getBoundingClientRect(), w=box.offsetWidth||560;
  /* A TRANSFORMED ANCESTOR BECOMES THE CONTAINING BLOCK for a fixed
     element, and #v-rcv carries transform:matrix(1,0,0,1,0,0) - an
     identity transform, which changes nothing visually and everything
     about what "fixed" is fixed to. So the coordinates are expressed
     relative to whatever that turns out to be rather than to the
     window. Measured on the page before this: placeAc wrote the right
     numbers, left:167px top:612px, and the box rendered at 568, 733.
     offsetParent is null while the box is display:none, which is why
     this is called after it is unhidden and not before. */
  const op=box.offsetParent;
  const cb=op?op.getBoundingClientRect():{left:0,top:0,right:window.innerWidth,bottom:window.innerHeight};
  /* CLAMPED INTO THE PANE, NOT INTO THE WINDOW, and that is a stacking
     question rather than a tidiness one. z-index only ranks siblings
     within a stacking context; .gl.pane establishes one, so no value on
     .ac can lift it above the ticket list in the other grid column. A
     box spilling left over that list therefore loses, whatever its
     z-index - measured: elementFromPoint at its top-left corner
     returned a DIV.b inside #rList. Kept inside the pane it is always
     the topmost thing there. 560px inside a 1460px pane always fits. */
  const left=Math.max(cb.left+2,Math.min(r.left,cb.right-w-2));
  const below=window.innerHeight-r.bottom;
  box.style.left=(left-cb.left)+'px';
  if(below<180&&r.top>below){ box.style.bottom=''; box.style.top=(r.top-4-box.offsetHeight-cb.top)+'px'; }
  else { box.style.bottom=''; box.style.top=(r.bottom+4-cb.top)+'px'; }
}
/* a floating box over a grid that has moved under it is worse than no
   box, so scrolling the grid closes whatever is open */
document.addEventListener('scroll',e=>{
  const sc=e.target; if(!sc||!sc.classList||!sc.classList.contains('rows')) return;
  sc.querySelectorAll('.ac:not([hidden])').forEach(b=>b.hidden=true);
},true);
function acType(i,el){
  const v=el.value.trim(); nIn.rows[i].q=v; const box=$('#ac'+i);
  if(v.length<2){box.hidden=true;return}
  const lv=v.toLowerCase(), hits=[];
  for(const m of [...newMats.values(),...MC.values()]){ if(m.code.startsWith(v)||m.name.toLowerCase().includes(lv)){hits.push(m); if(hits.length>=8)break;} }
  const isCode=/^\d{6,}$/.test(v), exact=lookup(v);
  box.innerHTML=hits.map(m=>`<div onmousedown="pickMat(${i},'${m.code}')"><code>${m.code}</code><span>${esc(m.name)}</span><em>${esc(shortCat(m.cat))}</em></div>`).join('')+(isCode&&!exact?`<div class="add" onmousedown="newCode(${i},'${v}')"><code>${esc(v)}</code><span>Not in Material Codes. Add it as a new material</span><em>NEW</em></div>`:'')||`<div style="color:var(--dim);cursor:default">No match. Type the full code to add it as new.</div>`;
  box.hidden=false; placeAc(box,el);
}
function closeAc(i,el){ const b=$('#ac'+i); if(b) b.hidden=true; const v=el.value.trim(); if(/^\d{6,}$/.test(v)&&nIn.rows[i].code!==v){ lookup(v)?pickMat(i,v):newCode(i,v);} }
function pickMat(i,code){ const m=lookup(code); const r=nIn.rows[i]; Object.assign(r,{code,q:code,name:m.name,cat:shortCat(m.cat),known:MC.has(code)}); if(/CBL|CABLE/i.test(m.name)) r.uom='M'; drawRows(); }
function newCode(i,code){ Object.assign(nIn.rows[i],{code,q:code,name:'',cat:'',known:false}); drawRows(); }
/* ONE DESCRIPTION OF AN INBOUND ROW. Filing a note and editing one
   send the same thing, because 069 made them the same insert on the
   other side - wh_add_inbound_line - and two descriptions of one row
   would have drifted the way the two inserts would have. */
function inItem(r){
  return {code:r.code||'',name:r.name,cat:r.cat||'Other',uom:(r.drum||r.cable)?'M':(r.uom||'EA'),qty:+(r.qty||1),sn:r.sn||'',bin:r.loc||'',
    remarks:r.remarks||'',
    /* 061: the row's own answer, when it has one. wh_inbound falls
       back to the note's, so a delivery with one reservation is
       unchanged. */
    reservation_no:nIn.type==='RT'?'':(r.res||''),site_id:r.site||'',site_name:r.siteName||'',
    cond:nIn.type==='RT'?(r.cond||'Good'):null,is_new:!!(r.code&&!r.known),
    /* 064: this row's own answer. 'return' is sent explicitly rather
       than left blank so the payload says what it means; wh_inbound
       only acts on 'redep' and lets everything else fall through. */
    source:nIn.type==='RT'?(r.redep?'redep':'return'):'',
    pack:r.drum?(r.pack||'drum'):null,
    drum_name:r.drum?r.drum.name.trim():null,drum_lower:r.drum?+r.drum.lower:null,drum_upper:r.drum?+r.drum.upper:null,
    read_start:r.cable?+r.ra:null,read_end:r.cable?+r.rb:null};
}
async function saveInbound(){
  keepHead(); const ok=nIn.rows.filter(r=>r.code||r.name); const msg=$('#nMsg');
  if(!ok.length){toast('Add at least one material');return}
  /* A NAME, AND NOTHING ELSE, IS ENOUGH. This used to demand a category
     for any code it did not recognise, which fought the person loading a
     warehouse from paper at exactly the moment they had least to go on -
     and it contradicted the New materials tab, which exists to categorise
     things later. The category defaults to Other below and the row can be
     corrected from Inventory with the pencil. A name is still wanted,
     because a line with no name is not a record of anything. */
  { const n=ok.findIndex(r=>!r.name||!String(r.name).trim());
    if(n>=0){msg.innerHTML='<b style="color:var(--new)">Row '+(n+1)+' needs a material name. Everything else can wait.</b>';return} }
  if(ok.find(r=>r.drum&&(!r.drum.name||!(+r.drum.upper>+r.drum.lower)))){msg.innerHTML='<b style="color:var(--warn)">Each drum needs a name, and the upper reading must be above the lower.</b>';return}
  /* 071's wh_assert_splits says this on the other side; it is said
     here first, in the same shape, so he is not waiting on a round
     trip to learn that sixteen 500s do not come to 9,000. */
  {
    const g=new Map();
    ok.forEach(r=>{ if(!r.splitOf) return;
      const e=g.get(r.splitOf)||{n:0,sum:0,want:+r.splitTotal||0,uom:r.uom||'M'};
      e.n++; e.sum+=Math.max(0,(+r.drum.upper||0)-(+r.drum.lower||0)); g.set(r.splitOf,e); });
    for(const [,e] of g){ if(e.sum===e.want) continue;
      msg.innerHTML='<b style="color:var(--bad)">'+e.n+' unit'+(e.n===1?'':'s')+' come to '+fmt(e.sum)
        +' '+esc(e.uom)+', the line says '+fmt(e.want)+' '+esc(e.uom)
        +' - a difference of '+fmt(Math.abs(e.want-e.sum))+' '+esc(e.uom)+'.</b>';
      return; }
  }
  if(ok.find(r=>r.cable&&(r.ra==null||r.rb==null||r.ra===''||r.rb===''))){msg.innerHTML='<b style="color:var(--warn)">A returned cable piece needs its start and end readings.</b>';return}
  /* 061 made the site a per-row answer in the database and moved the
     refusal into the item loop. The PAGE kept asking the note for it -
     and the return form has no note-level site box - so a return typed
     the way his sheet has it, a site against every row, was refused
     before it ever reached wh_inbound. Checked on the rendered page
     first: one row carrying AUS0123, refused. It now asks the same
     question of the same place, and names the row, as the function does. */
  if(nIn.type==='RT'){ const b=ok.findIndex(r=>!String(r.site||'').trim());
    if(b>=0){msg.innerHTML='<b style="color:var(--new)">Row '+(b+1)+' of a site return needs the site ID it came from.</b>';return} }
  /* A LOCAL PURCHASE HAS NO PROJECT, and this refusal is why one
     could not be saved at all: tape and cable ties are bought for
     everything at once, the box is switched off, and the form then
     demanded the thing it had just stopped offering. */
  const pj=nIn.local?'':$('#nPj').value;
  if(!nIn.local&&(!pj||isNewOpt(pj))){msg.innerHTML='<b style="color:var(--warn)">Pick the project.</b>';return}
  keepHead();
  /* EDITING GOES THROUGH THE RECONCILE, which settles the header, the
     changed rows, the removed ones and the new ones in one
     transaction. Everything above this line - the refusals - applies
     to both, because an edit has to answer the same questions filing
     it did. */
  if(nIn.edit) return reconcileInbound(ok,msg);
  const p={kind:nIn.type==='RT'?'SRN':'GRN',from_wh:(nIn.wh||'').trim(),is_local:!!nIn.local,
    vendor:(nIn.vendor||'').trim(),date:nIn.date||today(),project:pj,ref:nIn.ref||'',
    removed_on:nIn.removed||'',by:nIn.by||ME(),
    items:ok.map(inItem)};
  const btn=event&&event.target; if(btn) btn.disabled=true;
  try{ const id=await DB.whInbound(p); rSel=id;
    /* A warehouse name typed for the first time joins the list, so the
       next note picks it instead of retyping it slightly differently.
       After the note is filed, never before: a name is only real once
       something actually arrived from it. Failing to remember it must
       not fail the note that is already saved. */
    /* every new name this note introduced, through the one add */
    /* The note is filed. A name that would not stick is reported ON the
       success rather than instead of it, and never swallowed: before
       065 this was the exact path that lost new purposes silently. */
    const miss=[];
    for(const [kind,name] of [['source',p.from_wh],['vendor',p.vendor],
        ...p.items.map(it=>['location',it.bin])]){
      const r=await lookAdd(kind,name); if(!r.ok) miss.push({kind,name,why:r.why});
    }
    const saved=`${id} saved · ${ok.length} item${ok.length===1?'':'s'} in stock`;
    toast(miss.length
      ? saved+` · but "${miss[0].name}" was not remembered for next time: ${miss[0].why}`
      : saved);
    await reload(); nIn=null; if(tById(id)) showInbound(tById(id)); }
  catch(e){ msg.innerHTML=`<b style="color:var(--bad)">${esc(e.message)}</b>`; }
  finally{ if(btn) btn.disabled=false; }
}

/* ================= ISSUE OUT ================= */
function modelOf(n){ n=n.replace(/^HUA_|^Huawei_|^HW_?|^Hua_/i,''); if(/_/.test(n)){ const p=n.split('_'); n=p.slice(0,2).join('_'); } return n.length>22?n.slice(0,22):n; }
/* DESCRIPTION IS THE MATERIAL, REMARKS IS THE DRUM.

   A cable line read "Cable drum ZZ-H1 · 565→325 m" in the Items &
   Description column and the material name appeared nowhere on the
   note - so the one column that says WHAT was issued said only which
   spool it came off. The name goes in Description; the drum and its
   readings go in Remarks, which is where a note about how this line
   was taken belongs, and which is empty on every cable line because
   nothing has ever written wh_lines.remarks for one. A remark that IS
   stored wins: his words are not overwritten by generated text.

   AND THE WHOLE-DRUM CASE CRASHED. x.cut is null when a drum goes out
   whole, which 058 made possible, and this read x.cut.to without
   asking - so opening such a note threw "Cannot read properties of
   null" and left the previous note on screen. Reproduced on the
   rendered page before changing it. */
/* NEVER BOOKED IN. The warehouse ran for years before the tool, so he
   routinely issues stock that was never received into it - that path
   has always worked and creates the item as issued. What it never did
   was SAY SO anywhere he would see it while reading the note, and
   there was no way to put the flag down once he had chased the
   paperwork. */
const directChip=L=>!L||L.source!=='pending'&&L.source!=='direct'?''
  :L.reconciled?'<span class="chip org" title="reconciled '+esc(String(L.reconciled).slice(0,10))+'">✓ reconciled</span>'
  :'<span class="chip nrx">NOT RECEIVED</span>';
const drumText=(L,x)=>!L.drum?'':'drum '+L.drum.name+(x.cut?' · '+x.cut.to+'→'+x.cut.from+' m'
  :' · whole, '+fmt(L.drum.origUpper-L.drum.origLower)+' m');
/* DESCRIPTION IS THE MATERIAL. ALL OF IT.

   A serialised line printed "ACE - 34A00111RW000568" - the first
   underscore-separated piece of the material name, which reads as a
   vendor, and then the serial. The material name appeared nowhere, on
   the one column that is supposed to say what went out. modelOf was
   trimming a name to fit a column, and then split('_')[0] trimmed the
   trimming.

   The name goes in whole. The serial has its own column now, beside
   the quantities, which is where a serial belongs on a dispatch note
   and where the printed copy has always had one. */
function noteRows(t){ // one printed line per item; the drum goes in remarks
  return t.items.map(x=>{ const L=lById(x.lineId);
    return {desc: L.name, sn: L.sn||'',
      unit:L.uom==='M'?'M':'PCS', qty:x.qty, remarks:x.remarks||drumText(L,x), code:L.code, L, x}; });
}
/* WHAT CAME BACK, ON THE NOTE THAT SENT IT.

   wh_lines.returns_line has held the link since 055 and the RTN note
   holds the date, so nothing new is stored - a line simply never said
   it. An outbound line that has had material returned against it read
   as though all of it were still at site.

   ALL THREE FIGURES, not a rewritten one. He asked for the issued
   quantity to read 140 where 100 of 240 has come back, and I have
   shown 240 issued, 100 back, 140 outstanding instead: 240 is what
   was handed over and signed for, and 051 and 054 both say a number
   on a note already issued is not ours to rewrite. The net is beside
   it, so he gets 140 without the note claiming something else was
   handed over. He can overrule this. */
function returnedOn(lid){
  const rs=RETN.get(lid)||[]; if(!rs.length) return null;
  const qty=rs.reduce((a,r)=>a+r.qty,0);
  const last=rs.map(r=>r.date).filter(Boolean).sort().pop()||'';
  return {qty,last,notes:[...new Set(rs.map(r=>r.note))]};
}
const returnedQty=x=>{ const b=returnedOn(x.lid); return b?String(b.qty):''; };
function returnCell(x){
  const b=returnedOn(x.lid); if(!b) return '<span style="color:var(--dim)">—</span>';
  const out=(+x.qty||0)-b.qty;
  return '<span class="rtq">'+fmt(b.qty)+'</span>'
    +'<span class="rtd">'+(b.last?dshort(b.last):'')+'</span>'
    +'<div class="rtn">'+b.notes.map(n=>tkChip(n)).join(' ')+'</div>'
    +'<div class="rtout">'+(out>0?fmt(out)+' still out':'all back')+'</div>';
}
/* WHAT CAME BACK, AS A SECTION AND NOT ONLY A COLUMN.

   The Returned column has shown a per-line figure since the column
   was added, but a note with eight lines and two returns against it
   made you read down the table and add up. The section states the
   three numbers for the note and the identity between them.

   ISSUED = BACK + STILL OUT, and it is checked rather than
   narrated. If those two sides ever disagree the box says so in
   place of the tidy sentence, because a reconciliation that quietly
   prints the wrong total is worse than no reconciliation. Nothing
   here is stored: issued is the note's own line quantities and back
   is wh_lines.returns_line, which has carried the link since 055.

   CONDITION TRAVELS WITH IT. wh_return writes cond onto the row it
   books in, so a faulty return is a faulty row - it is not added to
   good stock and then described as faulty somewhere else. The
   section shows it per return for the same reason the inventory
   chip does. */
function noteReturns(t){
  const out=[];
  let issued=0, back=0;
  (t.items||[]).forEach(x=>{
    issued+=+x.qty||0;
    (RETN.get(x.lid)||[]).forEach(r=>{ back+=r.qty;
      out.push({...r, lid:x.lid, L:lById(x.lineId), sent:+x.qty||0}); });
  });
  return { rows:out, issued, back, out:issued-back };
}
function returnsBox(t){
  const b=noteReturns(t);
  if(!b.rows.length) return '';
  const byNote=new Map();
  b.rows.forEach(r=>{ if(!byNote.has(r.note)) byNote.set(r.note,[]); byNote.get(r.note).push(r); });
  /* THE CHECK HAS TO BE AGAINST SOMETHING IT DID NOT JUST COMPUTE.
     The first version of this line read (back + out) !== issued, and
     out is defined as issued - back, so the two sides were the same
     arithmetic twice and the test could never fail. It printed
     "240 issued \u00b7 300 back \u00b7 -60 still out" and called it
     balanced. What is actually independent is that nothing can come
     back off a note that never went out on it - the same rule
     wh_return enforces with want > left_out - so that is what is
     checked, per line and not only in total, because two lines can
     hide each other's error in a sum. */
  const overs=[...new Map(b.rows.map(r=>[r.lid,r])).values()]
    .map(r=>({ lid:r.lid, sent:r.sent,
               got:(RETN.get(r.lid)||[]).reduce((a,x)=>a+x.qty,0) }))
    .filter(r=>r.got>r.sent);
  const bad=overs.length>0;
  const tally=bad
    ? '<b style="color:var(--bad)">'+overs.length+' line'+(overs.length===1?'':'s')
      +' show'+(overs.length===1?'s':'')+' more back than went out \u2013 '
      +overs.map(r=>fmt(r.got)+' against '+fmt(r.sent)+' issued').join(', ')+'</b>'
    : fmt(b.issued)+' issued \u00b7 '+fmt(b.back)+' back \u00b7 '+fmt(b.out)+' still out';
  const rows=[...byNote.entries()].sort((a,b2)=>a[0]<b2[0]?1:-1).map(([note,rs])=>{
    const d=rs.map(r=>r.date).filter(Boolean).sort().pop()||'';
    const q=rs.reduce((a,r)=>a+r.qty,0);
    const conds=[...new Set(rs.map(r=>r.cond).filter(c=>c&&c!=='Good'))];
    return `<tr><td>${tkChip(note)}</td><td class="dt">${d?dshort(d):''}</td>`
      +`<td class="dt">${rs.length} line${rs.length===1?'':'s'}</td>`
      +`<td class="num">${fmt(q)}</td>`
      +`<td>${conds.length?conds.map(c=>condChip(c)).join(' '):'<span class="st ok">GOOD</span>'}</td></tr>`;
  }).join('');
  return `<div class="box"><h4>Came back on this note</h4>
    <table class="rtbl"><thead><tr><th>Return note</th><th>Date</th><th>Lines</th>
      <th class="num">Qty</th><th>Condition</th></tr></thead><tbody>${rows}</tbody></table>
    <div class="rtsum">${tally}</div></div>`;
}
function showDispatch(t){
  const R=noteRows(t);
  $('#iPane').innerHTML=`<div class="h"><span class="tk dn" style="font-size:14px">${t.id}</span><h3>${destTitle(t)}</h3><div class="sp"></div><button class="btn sm" onclick="printNote('${t.id}')">Print / Save PDF</button>${noteEditBtn(t)}<button class="btn sm" onclick="openReturn('${t.id}')" title="Book material back in from this note">↩ Return</button><button class="btn sm danger" onclick="delNote('${t.id}')" title="Delete this note and put its stock back">Delete note</button></div>
  <div class="pbody">
    <div class="box"><h4>Outbound details</h4><div class="fh five">
      ${[['Date',dtshort(t)],...(t.dest==='party'?[['3rd party',t.party],['Purpose',t.purpose],['Their ref / PO',t.partyRef]]:[]),['Project',t.project],['Requested by',t.requestedBy],['Issued by',t.issuedBy],['Receiver',t.receiver],['Vehicle no',t.vehicle],['Driver name',t.driver],['Driver NIC',t.driverNic],['Contact no',t.contact],['Issuer contact',t.issuedContact],['Items',t.items.length+(t.items.length===1?' line':' lines')]].map(([k,v])=>`<div class="f"><label>${k}</label><div class="in" style="background:rgba(5,10,28,.25)">${esc(v)||'<span style="color:var(--dim)">—</span>'}</div></div>`).join('')}
    </div></div>
    <div class="rows"><table><thead><tr><th style="width:36px">No</th><th style="width:120px">Code</th><th>Items &amp; description</th><th style="width:60px">Unit</th><th style="width:180px">SN</th><th style="width:80px;text-align:right">Issued</th><th style="width:130px">Returned</th><th style="width:110px">Remarks</th><th style="width:200px">Current location</th><th style="width:40px"></th></tr></thead><tbody>
    ${R.map((r,i)=>{const w=whereOf(r.L);return `<tr><td class="dt">${i+1}</td><td class="code">${r.code}</td><td class="name" style="max-width:none">${esc(r.desc)} ${directChip(r.L)}</td><td>${r.unit}</td><td class="sn">${r.L.drum?`<span class="drumtag">${esc(r.L.drum.name)}</span>`:snHtml(r.sn)}</td><td class="num">${fmt(r.qty)}</td><td class="dt rtcell">${returnCell(r.x)}</td><td class="dt">${esc(r.remarks)}</td><td class="dt" style="color:${w.cls==='tp'?'var(--tp)':w.cls==='st'?'var(--site)':'var(--ok)'}">${esc(w.top)}</td><td>${rowDel(t,r.L.id,r.L.sn||r.L.name)}</td></tr>`}).join('')}
    </tbody></table></div>
    ${returnsBox(t)}
  </div>`;
}
let nDn=null;
function newDispatch(){ syncSettle(); histClear('out'); iSel=null; renderIList(); nDn={dest:'site',party:'',purpose:'Repair',partyRef:'',date:today(),time:nowHM(),site:'',siteName:'',project:'',requestedBy:'',receiver:'',vehicle:'',driver:'',driverNic:'',contact:'',issuedBy:ME(),issuedContact:'',rows:[{}]}; drawDispatch(); }
function drawDispatch(){
  const f=(k,l,ph,cls='')=>`<div class="f"><label>${l}</label><input class="in ${cls}" value="${esc(nDn[k])}" placeholder="${ph}" oninput="nDn['${k}']=this.value${k==='site'?";const n=siteLookup(this.value);if(n){nDn.siteName=n;$('#dSn').value=n}":''}" ${k==='siteName'?'id="dSn"':''}></div>`;
  const E=nDn.edit;
  $('#iPane').innerHTML=`<div class="h"><span class="tk dn" style="font-size:14px">${E?esc(E):'OBN · new'}</span><h3>${E?'Editing '+esc(E):'New outbound'}</h3><span class="k">${E?'every row at once · ✕ removes one, which puts its stock back · changes land together':'gets its note no when saved'}</span><div class="sp"></div>${histBtns('out')}${E?'':''}</div>
  <div class="pbody">
    <div class="box ${nDn.dest==='party'?'tpb':''}"><div class="seghd"><h4>Outbound details</h4><div class="seg"><button class="${nDn.dest!=='party'?'on':''}" onclick="nDn.dest='site';drawDispatch()">To site</button><button class="${nDn.dest==='party'?'on':''}" onclick="nDn.dest='party';drawDispatch()">To 3rd party</button></div></div><div class="fh five">
      <div class="f"><label>Date</label><input class="in mono" type="date" value="${nDn.date}" oninput="nDn.date=this.value"></div>
      <div class="f"><label>Time out</label><input class="in mono" type="time" value="${esc(nDn.time||'')}" oninput="nDn.time=this.value"><small>which lorry it went on</small></div>
      ${nDn.dest==='party'?`<div class="f"><label>3rd party company</label>${pickBox('party',{value:nDn.party,first:'Pick a company…',extra:'onchange="nDn.party=this.value"'})}</div>
      <div class="f"><label>Purpose</label>${pickBox('purpose',{value:nDn.purpose,first:'Pick a purpose…',extra:'onchange="nDn.purpose=this.value"'})}</div>`:`${f('site','Site ID','e.g. ZZ0071','mono')}${f('siteName','Site name','fills from Site Access')}`}
      <div class="f"><label>Project</label>${pickBox('project',{value:nDn.project,extra:'onchange="nDn.project=this.value"'})}</div>
      ${f('requestedBy','Requested by','Mr. …')}
      ${f('receiver','Receiver','')}${f('vehicle','Vehicle no','','mono')}${f('driver','Driver name','')}${f('driverNic','Driver NIC','','mono')}${f('contact','Receiver contact no','','mono')}${f('issuedBy','Issued by','')}${f('issuedContact','Issuer contact no','','mono')}${nDn.dest==='party'?f('partyRef','Their ref / PO','e.g. BR-RMA-2240','mono'):''}
    </div></div>
    <div class="pick" style="margin-bottom:12px"><input class="in" id="pq" style="width:100%" placeholder="Quick add from stock: scan an SN, or type code / name / drum…" oninput="pickSearch(this.value)" onblur="setTimeout(()=>$('#pr').hidden=true,180)"><div class="ac" id="pr" hidden></div></div>
    <div class="rows"><table><thead><tr><th style="width:36px">#</th><th style="width:220px">Material code</th><th>Material name</th><th style="width:130px">Category</th><th style="width:84px">UoM</th><th style="width:90px">Qty</th><th style="width:200px">SN</th><th style="width:140px">Remarks</th><th style="width:76px"></th></tr></thead><tbody id="dBody"></tbody></table></div>
    <button class="btn sm" style="margin-top:10px" onclick="nDn.rows.push({});drawDRows()">+ Add row</button>
  </div>
  <div class="ff"><div class="msg" id="dMsg">Type a code, SN or name in a row. Stock links itself; anything else (local purchase, not received yet) goes out as a <b style="color:var(--warn)">direct issue</b> and waits for you to receive it later.</div><button class="btn" onclick="${E?`openTicket('${esc(E)}')`:'newDispatch()'}">${E?'Cancel':'Clear'}</button><button class="btn pri" onclick="saveDispatch()">${E?'Save changes':'Save outbound'}</button></div>`;
  drawDRows();
}
/* WHICH ROWS CAN BE PART-ISSUED. A drum always could - it has
   readings to move. A count could not, because the whole row went, and
   that is the headline bug: thirty jumpers on one row because they
   came on one line of one GIN, and twenty-four of them going out.

   A serial is the exception and stays one. It names a single unit, so
   the row goes whole or not at all - 071 refuses it on the other side
   too, and this is the same rule said once on each. */
const partable=L=>!!L&&!L.drum&&!String(L.sn||'').trim()&&+L.qty>1;
function drawDRows(){
  histSnap('out');   /* same rule as drawRows */
  $('#dBody').innerHTML=nDn.rows.map((r,i)=>{
    const L=r.lineId?lById(r.lineId):null, ro=L?'readonly':'';
    const has=r.code||r.name;
    const st=!has?'':L?`<span class="mstate ok">✓ in stock · ${esc(L.drum?'drum '+L.drum.name:L.loc)}</span>`:`<span class="mstate" style="color:var(--warn)">● direct issue · receive later${r.code&&!r.known?' · new code':''}</span>`;
    const cab=r.cable, dtw=snTwin(r.sn, r.lineId||undefined);
    return `<tr><td class="dt">${i+1}</td>
    <td class="cell"><input class="in mono" value="${esc(r.q??r.code??'')}" placeholder="code, SN or name" oninput="dAc(${i},this)" onblur="setTimeout(()=>dClose(${i},this),180)">${st}
      ${L||!isCableRow(r)?'':`<button class="dbtn ${cab?'on':''}" onclick="toggleCable(${i})">${cab?'● Cable':'+ Cable'}</button>`}<div class="ac" id="dac${i}" hidden></div></td>
    ${''/* A LOCKED EMPTY FIELD IS A DEAD END. The name was read-only
         whenever the row came off a stock line or a known code, which
         is right while there is a name to show and wrong when there is
         not: a catalogue row whose description is blank gave a
         read-only empty box, and saving then refused the whole note
         for a name the form would not let anyone type. The lock now
         follows whether there is something to protect. */}
    <td><input class="in" value="${esc(r.name||'')}" placeholder="${has?'type the material name':'fills in, or type it'}" ${(L||r.known)&&String(r.name||'').trim()?'readonly':''} oninput="nDn.rows[${i}].name=this.value"></td>
    <td>${L||r.known?`<input class="in" readonly value="${esc(r.cat||'')}">`:`<select class="in" onchange="nDn.rows[${i}].cat=this.value"><option value="">category · later</option>${CATS.map(c=>`<option ${r.cat===c?'selected':''}>${c}</option>`).join('')}</select>`}</td>
    <td><select class="in" ${L?'disabled':''} onchange="nDn.rows[${i}].uom=this.value">${['EA','M','SET','ROLL','BOX','PKT'].map(u=>`<option ${(r.uom||'EA')===u?'selected':''}>${u}</option>`).join('')}</select></td>
    <td><input class="in mono" id="dq${i}" style="text-align:right" value="${(L&&L.drum&&r.whole)?fmt(L.drum.cur-L.drum.lower):cab?(r.qty||''):(r.qty??1)}" ${cab||(L&&!L.drum&&!partable(L))||(L&&L.drum&&r.whole)?'readonly':''} placeholder="${cab?'from readings':''}" oninput="nDn.rows[${i}].qty=+this.value">${L&&partable(L)&&+r.qty<L.qty?`<span class="mstate ok">${fmt(L.qty-(+r.qty||0))} of ${fmt(L.qty)} stays in stock</span>`:''}</td>
    <td><input class="in mono" value="${esc(r.sn||'')}" ${ro||cab?'readonly':''} placeholder="${cab?'—':'scan or type'}" oninput="nDn.rows[${i}].sn=this.value;snWarn(${i},1)"><span id="snw1_${i}">${L?'':(dtw?twinSays(dtw):'')}</span></td>
    <td><input class="in" value="${esc(r.remarks||'')}" oninput="nDn.rows[${i}].remarks=this.value"></td>
    <td class="rowx"><button class="tick${r.ok?' on':''}" title="${r.ok?'Checked - press to unlock':'Mark this row checked'}" onclick="nDn.rows[${i}].ok=!nDn.rows[${i}].ok;drawDRows()">✓</button><button class="btn sm" style="padding:6px 9px" onclick="nDn.rows.splice(${i},1);drawDRows()">✕</button></td></tr>
    ${cab?cableRow(i,r,L):''}`}).join('');
}
/* Which end moves decides what the handover reading says. Cutting from
   the upper end drops it; cutting from the lower end raises it. */
const hrText=(d,r)=>{ const q=+r.qty||0;
  if((r.cutEnd||'upper')==='lower') return q?d.lower+' → '+(d.lower+q):d.lower+' → …';
  return q?d.cur+' → '+(d.cur-q):d.cur+' → …'; };
function drumHow(i,how){ const r=nDn.rows[i];
  if(how==='whole'){ r.whole=true; delete r.cutEnd; }
  else { delete r.whole; r.cutEnd=how; }
  drawDRows(); }
function cableRow(i,r,L){
  if(L&&L.drum){ const d=L.drum, how=r.whole?'whole':(r.cutEnd||'upper');
    /* A drum can do three things, and until now it could only do one.
       Sending it whole is not a third kind of line - it is the ordinary
       whole-item path an RRU takes - so the only thing this picks is
       which numbers to send. */
    const chip=(k,t)=>`<button class="dbtn ${how===k?'on':''}" onclick="drumHow(${i},'${k}')">${how===k?'● ':''}${t}</button>`;
    return `<tr class="drumrow"><td colspan="9"><div class="drumbox">
      <div><label>Drum</label><input class="in mono" readonly value="${esc(d.name)} · ${esc(modelOf(L.name))} · ${fmt(d.cur-d.lower)} m left" title="${esc(L.name)}"></div>
      <div style="grid-column:span 2"><label>What is going</label><div class="drumhow">${chip('upper','Cut from upper')}${chip('lower','Cut from lower')}${chip('whole','Send the whole drum')}</div></div>
      ${r.whole?'':`<div><label>Cut length (m)</label><input class="in mono" style="text-align:right" value="${r.qty||''}" placeholder="how much" oninput="nDn.rows[${i}].qty=+this.value;updCab(${i})"></div>
      <div><label>Handover reading</label><input class="in mono" readonly id="hr${i}" value="${hrText(d,r)}"></div>`}
      <div class="len" id="cl${i}">${r.whole?`the whole drum goes · <b style="color:var(--ok)">${fmt(d.cur-d.lower)} m</b>, reading ${d.lower}–${d.cur}`:cutText(L,r.qty)}</div></div></td></tr>`; }
  return `<tr class="drumrow"><td colspan="9"><div class="drumbox">
      <div><label>Start reading (m)</label><input class="in mono" style="text-align:right" value="${r.ra??''}" placeholder="marking at one end" oninput="nDn.rows[${i}].ra=this.value;updCab(${i})"></div>
      <div><label>End reading (m)</label><input class="in mono" style="text-align:right" value="${r.rb??''}" placeholder="marking at the other" oninput="nDn.rows[${i}].rb=this.value;updCab(${i})"></div>
      <div></div>
      <div class="len" id="cl${i}">${manText(r)}</div></div></td></tr>`;
}
function manText(r){ if(r.ra===''||r.rb===''||r.ra==null||r.rb==null) return 'Write both markings on the cable piece. Qty is worked out from them.'; const n=Math.abs(+r.rb-+r.ra); return `Reading <b>${r.ra} → ${r.rb}</b> = ${fmt(n)} m`; }
function updCab(i){ const r=nDn.rows[i], L=r.lineId?lById(r.lineId):null;
  if(L&&L.drum){ const hb=$('#hr'+i); if(hb) hb.value=hrText(L.drum,r); $('#cl'+i).innerHTML=cutText(L,r.qty); $('#dq'+i).value=r.qty||''; }
  else { $('#cl'+i).innerHTML=manText(r); if(r.ra!==''&&r.rb!==''&&r.ra!=null&&r.rb!=null){ r.qty=Math.abs(+r.rb-+r.ra); $('#dq'+i).value=r.qty; } } }
function toggleCable(i){ const r=nDn.rows[i]; r.cable=!r.cable; if(r.cable){ r.uom='M'; r.qty=''; r.sn=''; } drawDRows(); }
function cutText(L,len){ const d=L.drum; if(!len) return `reading now ${d.lower}–${d.cur} · ${fmt(d.cur-d.lower)} m on drum`; if(len>d.cur-d.lower) return `<span style="color:var(--bad)">only ${fmt(d.cur-d.lower)} m left on this drum</span>`; return `hand over ${d.cur} → ${d.cur-len} · drum keeps <b style="color:var(--ok)">${fmt(d.cur-len-d.lower)} m</b>`; }
const usedIds=()=>new Set(nDn.rows.map(r=>r.lineId).filter(Boolean));
function stockHits(v,n){ const lv=v.toLowerCase(), u=usedIds(); return lines.filter(L=>L.status==='in'&&!u.has(L.id)&&(!L.drum||L.qty>0)&&[L.sn,L.code,L.name,L.drum&&L.drum.name].join(' ').toLowerCase().includes(lv)).slice(0,n); }
function dAc(i,el){
  const v=el.value.trim(); const r=nDn.rows[i]; r.q=v; const box=$('#dac'+i);
  if(v.length<2){box.hidden=true;return}
  const lv=v.toLowerCase(); const sh=stockHits(v,6); const mc=[];
  for(const m of [...newMats.values(),...MC.values()]){ if(m.code.startsWith(v)||m.name.toLowerCase().includes(lv)){mc.push(m); if(mc.length>=5)break;} }
  box.innerHTML=(sh.length?'<div style="cursor:default;color:var(--ok);font-family:Space Mono;font-size:10.5px;letter-spacing:.1em">IN STOCK</div>':'')+
    sh.map(L=>`<div onmousedown="dPickLine(${i},${L.id})"><code>${L.code}</code><span>${L.drum?'<b style="color:#ffd9a8">drum '+esc(L.drum.name)+'</b> · ':''}${esc(L.name)}</span><em>${L.drum?fmt(L.qty)+' m left':esc(L.sn||fmt(L.qty)+' '+L.uom)}</em>${originOf(L)}<span class="loc" style="flex:none">${esc(L.loc)}</span></div>`).join('')+
    (mc.length?'<div style="cursor:default;color:var(--warn);font-family:Space Mono;font-size:10.5px;letter-spacing:.1em">NOT IN STOCK · DIRECT ISSUE, RECEIVE LATER</div>':'')+
    mc.map(m=>`<div onmousedown="dPickMC(${i},'${m.code}')"><code>${m.code}</code><span>${esc(m.name)}</span><em>${esc(shortCat(m.cat))}</em></div>`).join('')+
    `<div class="add" onmousedown="dFree(${i})"><span>Use “${esc(v)}” as typed (local purchase, no code yet)</span><em>MANUAL</em></div>`;
  box.hidden=false; placeAc(box,el);
}
/* WHICH LOOSE LINE, when a code has several of them.

   Both paths into stock ask this question - dClose when he types a
   code and tabs out, impOutMatch when a sheet is imported - and they
   used to answer it differently: dClose took the LARGEST, impOutMatch
   took the FIRST the array happened to hold. Two rules for one
   question is a bug waiting for the day the answers differ, so there
   is now one, here, and both call it.

   The rule is LARGEST FIRST, which is dClose's. Any loose line will
   do for a count, but only a big enough one will do for a part:
   handing a 320 m issue the 50 m line is a refusal he would then have
   to undo, while handing it the 9,000 m line works and leaves the
   small one for a small row. Ties keep the order they came in.

   leftOf says how much of a line is still unclaimed. dClose has no
   running pool - it asks once - so it passes nothing and the line's
   own quantity is the answer. */
/* AND IT CANNOT HAVE LEFT BEFORE IT ARRIVED.

   97 items came back from sites on IBR notes and all 97 went out
   again, 22 of them on outbound notes dated BEFORE the return. The
   immediate cause was defect 1 - the bulk lines were spent after one
   claim each, so the matcher reached for the single returned pieces
   instead - and fixing that should stop it happening. Should is not
   a guarantee, and this is cheap: a line that arrived after the note
   is dated is not stock that note could have issued, whatever else
   is true.

   A line with no inDate is not excluded. That is a row this page
   could not date rather than one that arrived in the future, and
   refusing it would quietly send real stock to the direct-issue
   path, which is the failure defect 1 already was. */
const outAsOf=(L,d)=>!d||!L.inDate||L.inDate<=d;
function bestLoose(cands, leftOf){
  let best = null, bestLeft = 0;
  for (const L of cands) { const left = +(leftOf ? leftOf(L) : L.qty) || 0;
    if (left > bestLeft) { best = L; bestLeft = left; } }
  return best;
}
function dClose(i,el){ const b=$('#dac'+i); if(b) b.hidden=true; const r=nDn.rows[i]; const v=el.value.trim(); if(!v||r.code===v||r.lineId||(r.name&&!r.code)) return;
  const sn=lines.find(L=>L.status==='in'&&L.sn&&L.sn.toLowerCase()===v.toLowerCase()); if(sn) return dPickLine(i,sn.id);
  /* TYPING A CODE LOOKS AT THE SHELF BEFORE THE CATALOGUE.

     He sent 320 m of one power cable to a site and it filed as a direct
     issue, with two loose lengths of that same code sitting in stock.
     Neither rule he suspected had fired. Cable is not excluded, and the
     part arithmetic was never reached: impOutMatch, which the Excel
     import uses, matches that row and part-issues it correctly - this
     blur handler simply never consulted it. It looked the typed value
     up as a SERIAL, and then, for anything of six digits or more,
     handed it to dPickMC, the catalogue. dPickMC sets lineId:null by
     definition; its whole job is the row that is NOT in stock. So any
     material entered by typing its code and tabbing out of the box went
     out as a direct issue, cable or not. Cable only made it loud,
     because dPickMC also sets cable:true and blanks the quantity, so
     the row then demanded two readings for a length already on a shelf.

     The dropdown was never wrong: it lists IN STOCK above NOT IN STOCK
     and clicking a stock row calls dPickLine. The bug was that leaving
     the box without clicking took the opposite branch from the one the
     list was showing him.

     WHICH LINE, when a code has several. Only a plain loose line is
     taken - no serial, no drum, not already used on this note. That is
     the rule impOutMatch follows and for the same reasons: a serial is
     an identity, and a drum comes off by reading, which no keystroke
     here can supply. Of the loose ones the LARGEST goes first, because
     any of them will do for a count but only a big enough one will do
     for a part - handing a 320 m issue the 50 m line is a refusal he
     would then have to undo. The row says which line it took and how
     much is on it, and the over-issue refusal below still applies. */
  /* and not a line that arrived after this note is dated - the same
     rule the importer follows. Typing an exact SERIAL above is left
     alone deliberately: that is him identifying one physical object,
     not the page choosing one for him, and a serial that is on the
     shelf is the thing he means. Choosing between interchangeable
     lengths is a choice, and it is made as of the note's date. */
  const loose=lines.filter(L=>L.status==='in'&&!L.party&&!L.drum&&!String(L.sn||'').trim()
    &&!usedIds().has(L.id)&&String(L.code||'')===v&&+L.qty>0
    &&outAsOf(L,(nDn&&nDn.date)||today()));
  const best=bestLoose(loose);
  if(best) return dPickLine(i,best.id);
  /* A CODE THE CATALOGUE HAS NEVER HEARD OF still identifies something.
     This used to leave the name empty, which is a row that cannot be
     saved until he notices which one it is and types something - and
     the code IS what he typed, so it is a better default than nothing.
     Same rule the inbound importer follows for a code with no
     description: the code stands in, the row is marked new, and it can
     be corrected from Materials afterwards. He can still overwrite it,
     because the field is no longer locked. */
  if(/^\d{6,}$/.test(v)){ return MC.get(v)||newMats.get(v)?dPickMC(i,v):(Object.assign(r,{code:v,q:v,name:v,cat:'',known:false,namedFromCode:true}),drawDRows()); }
}
/* THE FIRST COLUMN IS THE MATERIAL CODE, WHATEVER HE MATCHED ON.

   q is what that column renders, and it used to be set to whatever the
   row had been found by - the serial, or the drum name, and only the
   code if there was neither. So scanning a serial put the serial in
   the Material code box. Nothing was stored wrong: code, sn and the
   drum all went to the database correctly, and the column beside it
   was already showing the serial. It was one field displaying another
   field's value.

   Scanning a serial into this box still finds the line - dClose
   matches on what was typed, not on what is shown - so the way he
   enters stock is untouched. Only what is left in the box afterwards
   changes. A drum keeps its name in the "✓ in stock · drum …" line
   underneath, which is where it was already shown. */
function dPickLine(i,id){ const L=lById(id); nDn.rows[i]={q:L.code||L.name,lineId:id,code:L.code,name:L.name,cat:L.cat,uom:L.drum?'M':L.uom,qty:L.drum?'':L.qty,sn:L.sn||'',cable:!!L.drum,known:true,remarks:nDn.rows[i].remarks||''}; drawDRows(); }
function dPickMC(i,code){ const m=lookup(code); const r=nDn.rows[i]; const cab=/CBL|CABLE/i.test(m.name); Object.assign(r,{lineId:null,q:code,code,name:m.name,cat:shortCat(m.cat),known:MC.has(code),uom:cab?'M':'EA',cable:cab,qty:cab?'':1}); drawDRows(); }
function dFree(i){ const r=nDn.rows[i]; Object.assign(r,{lineId:null,code:'',name:r.q,q:'',known:false,cat:'',qty:1}); drawDRows(); }
function pickSearch(v){
  v=v.trim(); const box=$('#pr'); if(v.length<2){box.hidden=true;return}
  const hits=stockHits(v,10);
  box.innerHTML=hits.map(L=>`<div onmousedown="addPick(${L.id})"><code>${L.code}</code><span>${L.drum?'<b style="color:#ffd9a8">drum '+esc(L.drum.name)+'</b> · ':''}${esc(L.name)}</span><em>${L.drum?fmt(L.qty)+' m left':esc(L.sn||fmt(L.qty)+' '+L.uom)}</em>${originOf(L)}<span class="loc" style="flex:none">${esc(L.loc)}</span></div>`).join('')||'<div style="color:var(--dim);cursor:default">Not in stock. Type it in a row below to issue it directly.</div>';
  box.hidden=false;
}
function addPick(id){ let i=nDn.rows.findIndex(r=>!r.code&&!r.name&&!r.q); if(i<0){nDn.rows.push({});i=nDn.rows.length-1} dPickLine(i,id); $('#pq').value=''; $('#pq').focus(); }
async function reconcileInbound(ok,msg){
  const p=inboundReconcilePayload(ok);
  const btn=event&&event.target; if(btn) btn.disabled=true;
  try{ const res=await DB.whReconcile(whOnly(WH_SENDS_wh_reconcile,p,'wh_reconcile'));
    const r=res||{};
    toast(`${nIn.edit} updated · ${r.changed||0} changed, ${r.added||0} added, ${r.removed||0} removed`);
    const id=nIn.edit; nIn=null; await reload(); if(tById(id)) showInbound(tById(id)); }
  catch(e){ msg.innerHTML=`<b style="color:var(--bad)">${esc(e.message)}</b>`; }
  finally{ if(btn) btn.disabled=false; }
}
/* and one description of an outbound row, for the same reason */
function dnItem(r){
  const L=r.lineId&&lById(r.lineId);
  /* 071: "part" is sent only when it IS a part. Equal to what is in
     stock means the whole row goes, through the branch that has always
     done that, so nothing about a full issue changes. */
  if(L) return {item_id:L.id,whole:!!(L.drum&&r.whole),cut:(L.drum&&!r.whole)?+r.qty:null,
    cut_end:(L.drum&&!r.whole)?(r.cutEnd||'upper'):null,
    part:(partable(L)&&+r.qty>0&&+r.qty<L.qty)?+r.qty:null,
    remarks:r.remarks||''};
  return {code:r.code||'',name:r.name,cat:r.cat||'Other',uom:r.cable?'M':(r.uom||'EA'),qty:+r.qty,sn:r.sn||'',is_new:!!(r.code&&!MC.has(r.code)),
    read_start:r.cable?+r.ra:null,read_end:r.cable?+r.rb:null,remarks:r.remarks||''};
}
async function reconcileDispatch(rows,bad){
  const p=dispatchReconcilePayload(rows);
  const btn=event&&event.target; if(btn) btn.disabled=true;
  try{ const res=await DB.whReconcile(whOnly(WH_SENDS_wh_reconcile,p,'wh_reconcile'));
    const r=res||{};
    toast(`${nDn.edit} updated · ${r.changed||0} changed, ${r.added||0} added, ${r.removed||0} removed`);
    const id=nDn.edit; nDn=null; await reload(); if(tById(id)) showDispatch(tById(id)); }
  catch(e){ bad(e.message); }
  finally{ if(btn) btn.disabled=false; }
}
async function saveDispatch(){
  const m=$('#dMsg'), bad=t=>{m.innerHTML=`<b style="color:var(--site)">${esc(t)}</b>`};
  if(nDn.dest==='party'?!nDn.party.trim():!nDn.site.trim()) return bad(nDn.dest==='party'?'Type the 3rd party company.':'Type the site ID first.');
  if(!nDn.project||isNewOpt(nDn.project)) return bad('Pick the project.');
  const rows=nDn.rows.filter(r=>r.lineId||r.code||r.name);
  if(!rows.length) return bad('Add at least one item.');
  /* WHICH ROW. "Every manual row needs a material name" on a note of
     nine rows, with the offender scrolled out of sight, is a sentence
     that cannot be acted on - and he reported exactly that: every row
     he could see said "in stock" and the note would not save. The
     refusals now count the row the way the form numbers it. */
  for(const r of rows){ const L=r.lineId&&lById(r.lineId), rowNo=rows.indexOf(r)+1;
    if(L&&L.drum&&!r.whole&&(!(+r.qty>0)||+r.qty>L.qty)) return bad(`Give drum ${L.drum.name} a cut length that fits what is left on it, or send the whole drum.`);
    /* the same refusal 071 raises, said here first so he does not have
       to wait for the round trip to find out */
    if(L&&partable(L)&&+r.qty>L.qty) return bad(`There are only ${fmt(L.qty)} ${L.uom||'EA'} of ${L.sn||L.name} in stock - ${fmt(+r.qty)} will not go.`);
    if(L&&partable(L)&&!(+r.qty>0)) return bad(`How much of ${L.sn||L.name} is going? Give a number above zero.`);
    if(!L&&!String(r.name||'').trim()) return bad('Row '+rowNo+' needs a material name - it has a code or a serial but nothing saying what it is.');
    if(!L&&r.cable&&(r.ra==null||r.rb==null||r.ra===''||r.rb==='')) return bad('Row '+rowNo+' is a cable piece and needs its start and end readings.');
    if(!L&&!(+r.qty>0)) return bad('Row '+rowNo+' needs a quantity above zero.'); }
  /* an edit answers the same questions, then goes through the
     reconcile instead of filing a second note */
  if(nDn.edit) return reconcileDispatch(rows,bad);
  const p={date:nDn.date||today(),time:nDn.time||'',project:nDn.project,dest:nDn.dest,site_id:nDn.dest==='site'?nDn.site.trim().toUpperCase():'',site_name:nDn.dest==='site'?nDn.siteName:'',
    party:nDn.dest==='party'?nDn.party.trim():'',purpose:nDn.dest==='party'?nDn.purpose:'',party_ref:nDn.dest==='party'?nDn.partyRef:'',
    requested_by:nDn.requestedBy,receiver:nDn.receiver,vehicle:nDn.vehicle,driver:nDn.driver,driver_nic:nDn.driverNic,contact:nDn.contact,issued_by:nDn.issuedBy||ME(),issued_contact:nDn.issuedContact,
    items:rows.map(dnItem)};
  const btn=event&&event.target; if(btn) btn.disabled=true;
  try{ const id=await DB.whOutbound(p); iSel=id; const pend=rows.filter(r=>!r.lineId).length;
    toast(`${id} saved · ${rows.length} item${rows.length===1?'':'s'} to ${p.site_id||p.party}${pend?` · ${pend} direct issue`:''}`);
    await reload(); if(tById(id)) showDispatch(tById(id)); }
  catch(e){ bad(e.message); }
  finally{ if(btn) btn.disabled=false; }
}

/* ================= PRINTED NOTE (A4 → PDF) ================= */
/* The Tooway Engineers logo, kept inside the page so the note never prints without it. */
const TOOWAY_LOGO='data:image/png;base64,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';
/* The printed note's short name for a material: the model or the one thing that tells it apart, not the full
   catalogue string. "HUA_RRU5502_MM_1800 ~ 2100MHz (4*80W)" prints as "RRU5502"; "Eric_FOC_LC/UPC_LC/UPC_RPM2531610/100m"
   as "Ericsson Fiber 100m". The note prints the name alone, without the material code: he asked for the name and
   nothing else, and the code is still on the note's line in the tool. */
function printName(name){
  let s = String(name || '').trim().replace(/_/g, ' ').replace(/\s{2,}/g, ' '); if (!s) return '';
  const raw = s;
  const E = '(?=[\\s_\\-:]|$)[\\s_\\-:]*';
  const VEND = [['(?:HUAWEI|HUA|HU|HW)','Huawei'],['(?:ERICSSON|ERIC|ERI)','Ericsson'],['(?:KATHREIN|KATHERIN)','Kathrein'],['ZTE','ZTE'],['NOKIA','Nokia'],
    ['(?:COMMSCOPE|COMM|AND|ANDREW)','CommScope'],['RFS','RFS'],['CenRF','CenRF'],['ELTEK','Eltek'],['ACE','ACE']].map(([p, v]) => [new RegExp('^' + p + E, 'i'), v]);
  s = s.replace(/^BLOCK[\s_\-]*/i, '').replace(/^RT[_\s]/i, '');
  let vend = '';
  for (const [re, v] of VEND){ if (re.test(s)){ vend = v; s = s.replace(re, ''); break; } }
  s = s.replace(/^(?:RTN[_\s])?(?:FTK|PWR|TX)[\s_\-]+/i, '').replace(/^(?:FTK|TX)[\s_\-]+/i, '').replace(/\bcustomi[sz]ed\s+/i, '');
  const len = (s.match(/(?:^|[^\d.])(\d+(?:\.\d+)?)\s?m\b(?!m|a|h|w|hz)/i) || [])[1];
  if (/bundle/i.test(raw) && /\b(?:SC|LC|FC)\b/.test(raw)){ const c = (raw.match(/(\d+)\s*Cores?/i) || [])[1]; return 'Fiber bundle' + (c ? ' ' + c + ' cores' : ''); }
  if (/\b(?:ODU|IDU)\b/i.test(raw)){ const u = raw.match(/\b(ODU|IDU)\b/i)[1].toUpperCase(), m = raw.match(/\b(RTN[\s\-_]?\d{3,4}[A-Z]?|XMC-\d|ISV3)/i), g = raw.match(/[\-_\s](\d{1,2})\s?G(?:Hz)?\b/i);
    return [u, m ? m[1].replace(/[\s\-_]/g, '').toUpperCase() : '', g && u === 'ODU' ? g[1] + 'G' : ''].filter(Boolean).join(' '); }
  if (/jumper/i.test(raw)){ const sz = (raw.match(/(?<![\d.])(1\/2|1\/4|3\/8|7\/8)\s?(?:"|IN\b|inch)/i) || [])[1];
    const ls = [...raw.matchAll(/(?<![\d.\-])(\d+(?:\.\d+)?)\s?m\b(?!hz)/gi)], l = ls.length ? ls[ls.length - 1][1] : '';
    return ['Jumper', sz ? sz + '"' : '', l ? l + 'm' : ''].filter(Boolean).join(' '); }
  /* fibres and patch cords: vendor, "Fiber" and the length */
  if (/(?:^|[^A-Za-z])(?:FOC|FOPC)(?:[^A-Za-z]|$)|patch\s*cord|fib(?:er|re)\b|optical\s*fib/i.test(raw) && !/SFP|attenuat|amp/i.test(raw)){
    const hy = /hybrid/i.test(raw) ? 'Hybrid fiber' : 'Fiber';
    return [vend, hy, len ? len + 'm' : ''].filter(Boolean).join(' ');
  }
  /* radios, basebands and the like: the model token */
  const B = '(?<![A-Za-z])';
  const MODEL = ['(p?RRUS?[\\s_]?\\d{2,4}[A-Z]?\\d*)', '(AAU\\d{3,4}[A-Z]?)', 'RADIO[_\\s]?(\\d{4})', '(AIR[\\s_]?\\d{4})', '(UBBP[a-z0-9]*)', '(UMPT[a-z0-9]*)',
    '(BBU\\d{3,4}[A-Z]?)', '(DUS[\\s_]?\\d{2})', '(DUG[\\s_]?\\d{2})', '(Baseband[\\s_]?\\d{4})', '(RBS[\\s_]?\\d{4})', '(UPEU[a-z0-9]*)', '(USCU[a-z0-9]*)', '(UPEA[a-z0-9]*)']
    .map(p => new RegExp(B + p, 'i'));
  for (const re of MODEL){ const m = s.match(re) || raw.match(re);
    if (m){ let t = m[1].replace(/[_\s]+/g, '').toUpperCase().replace(/^RRUS(\d)/,'RRUS $1').replace(/^PRRU/,'pRRU').replace(/^AIR(\d)/,'AIR $1');
      if (/^\d{4}$/.test(t)) t = 'Radio ' + t;
      if (/^BASEBAND/i.test(t)) t = 'Baseband ' + t.slice(8);
      return (vend === 'Ericsson' && !/^RRUS|RADIO|AIR|DU|RBS|BASEBAND/i.test(t) ? '' : '') + t; } }
  /* SFPs */
  if (/SFP/i.test(raw) && !/card|board|flex|LPU/i.test(raw)){ const kind = (raw.match(/(QSFP28|QSFP|eSFP|SFP\+|SFP)/i) || ['','SFP'])[1].replace(/^esfp$/i,'eSFP').replace(/^qsfp/i, x => x.toUpperCase()); const sp = (raw.match(/(\d+(?:\.\d+)?)\s?G\b/i) || [])[1]; const mm = /\bMM\b|multi/i.test(raw) ? ' MM' : /\bSM\b|single/i.test(raw) ? ' SM' : '';
    return [kind, sp ? sp + 'G' : '', mm.trim()].filter(Boolean).join(' '); }
  /* antennas with a model number */
  if (/\bant(?:enna)?\b|[_\-]ANT[_\-]|antenna/i.test(raw)){
    const fq = (raw.match(/[\-_\s](\d{1,2})\s?G(?:Hz)?\b/i) || [])[1], g = (raw.match(/(\d+(?:\.\d+)?)\s?m\b(?!hz)/i) || [])[1];
    let m = (s.match(/(?<![A-Za-z])ANT(?:ENNA)?[_\s\-]+(?!\d{1,2}G)([A-Z0-9][A-Z0-9\-\.\/]{3,})/i) || [])[1]
         || (s.match(/(?<![A-Za-z0-9])([A-Z]{2,}[A-Z0-9]*-?\d{3,}[A-Z0-9\-]*|\d{6,7}(?:\/\d)?)(?![A-Za-z0-9])/) || [])[1] || '';
    if (/pol\b|pol-|^X+$/i.test(m)) m = '';
    m = m.replace(/[_\/].*$/, '').replace(/-V[A-Z0-9]*$/, '').slice(0, 13).replace(/[\-\.]+$/, '');
    if (!m && fq) return [vend, 'Antenna', fq + 'G', g ? g + 'm' : ''].filter(Boolean).join(' ');
    if (m) return ['Antenna', m].join(' ');
    return [vend, 'Antenna'].filter(Boolean).join(' '); }
  if (/\blugs?\b/i.test(raw)){ const z = (raw.match(/(\d+(?:\.\d+)?)\s?(?:mm|x|\b)/i) || [])[1]; return 'Cable lug' + (z ? ' ' + z + 'mm' : ''); }
  /* power and earth cables: what kind, the size, the length band */
  if ((/cable|cbl|\bPWR CA\b/i.test(raw)) && !/ladder|tray|tie|gland|clamp/i.test(raw)){
    const sz = (raw.match(/(\d+(?:\.\d+)?)\s?(?:mm\^?2|mm²|mm|sqmm)/i) || [])[1], awg = (raw.match(/(\d+)\s?AWG/i) || [])[1];
    const kind = /earth|ground/i.test(raw) ? 'Earth cable' : /signal|communication|alarm|trunk/i.test(raw) ? 'Signal cable' : /cat\s?5|cat\s?6|twisted|\blan\b|ethernet|straight\s*through/i.test(raw) ? 'LAN cable' : /coax|feeder|1\/2|7\/8/i.test(raw) ? 'Feeder' : 'Power cable';
    const ln = /[<>]=?/.test(raw) ? '' : len ? len + 'm' : '';
    return [kind, sz ? sz + 'mm²' : awg ? awg + ' AWG' : '', ln].filter(Boolean).join(' ');
  }
  /* everything else: tidy - underscores to spaces, catalogue numbers and brackets off, then cut at a word */
  s = s.replace(/_/g, ' ').replace(/\([^)]*\)?/g, ' ').replace(/\[[^\]]*\]?/g, ' ').replace(/\b\d{8}\b/g, '').replace(/\b(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{9,}\b/g, '')
       .replace(/\s{2,}/g, ' ').replace(/[\s\-,:/]+$/,'').trim();
  if (s.length > 26){ const cut = s.slice(0, 26); s = cut.slice(0, cut.lastIndexOf(' ') > 8 ? cut.lastIndexOf(' ') : 26).replace(/[\s\-,:/]+$/,''); }
  return s || raw.slice(0, 26);
}
/* THE PRINTED NOTE (D4, approved 23 Dec 2026). The company band with the round logo badge hanging off it, the
   note's name as a break in a line beside the badge, the number and date under the line at the right; two cards
   (where it goes and how, or where it came back from and who took it in), the lines, two signatures and a band
   footer. The logo sits faintly behind the table as a watermark. Every page is a full A4: printNote adds blank
   numbered lines until the table reaches the signatures, so no copy has a gap that could be written into.

   One site on a site return, not a list of them. A return can carry lines from more than one site, and the
   header used to list every code until it ran off the card; it now names the site most of the lines came from,
   and each line still says its own site in the From site column. Returns read No · Item · Serial No · Unit ·
   Qty · From site · Condition - Unit and Qty where the dispatch note has them.

   A new-stock note (GRN) prints in the same layout as a Goods Received Note: received from, and taken in by. */
const NOTE_CO='Tooway Engineers Private Limited', NOTE_AD=['No. 23/D, Katulanda, Dekatana.','info@tooway.lk','0703471374'], NOTE_PER=20;
function noteData(t){
  const ret=t.type==='RT'||t.type==='RN', inb=t.type==='IN', party=t.dest==='party';
  /* an outbound note's items carry their line (quantity, cut, remarks); an inbound note's are bare item ids */
  const items=t.items.map(x0=>{ const x=typeof x0==='object'?x0:{lineId:x0,qty:LQ.get(t.id+'|'+x0)}, L=lById(x.lineId); if(!L) return null;
    return {name:printName(L.pending?L.name.replace(/ \(local purchase\)/,''):L.name), sn:x.cut?`${x.cut.to} → ${x.cut.from} m`:(L.sn||''),
      unit:L.uom==='M'?'M':'PCS', qty:x.qty!=null&&!isNaN(x.qty)?x.qty:L.qty, remarks:x.remarks||drumText(L,x)||'',
      cond:L.cond||'', site:L.fromSite||'', siteName:L.fromSiteName||''}; }).filter(Boolean);
  const cnt={}; items.forEach(i=>{ if(i.site) cnt[i.site]=(cnt[i.site]||0)+1; });
  const site1=Object.keys(cnt).sort((a,b)=>cnt[b]-cnt[a])[0]||(ret?t.site||'':'');
  const dt=String(t.date||'').split('-').reverse().join('/')+(t.time?' '+t.time:'');
  return {ret, inb, party, items, dt,
    title: ret?'Site Return Note':inb?'Goods Received Note':'Material Dispatch Note',
    to: ret?site1:party?t.party:t.site,
    toName: ret?((items.find(i=>i.site===site1)||{}).siteName||(site1===t.site?t.siteName:'')||''):party?(t.purpose||'3rd party'):t.siteName};
}
function noteTable(D,P,pi){
  const head=D.ret
    ? '<tr><th class="c" style="width:7%">No</th><th style="width:30%">Item</th><th style="width:22%">Serial No</th><th class="c" style="width:8%">Unit</th><th class="c" style="width:8%">Qty</th><th style="width:14%">From site</th><th class="c" style="width:11%">Condition</th></tr>'
    : '<tr><th class="c" style="width:7%">No</th><th style="width:33%">Item</th><th style="width:24%">Serial No</th><th class="c" style="width:8%">Unit</th><th class="c" style="width:9%">Qty</th><th style="width:19%">Remarks</th></tr>';
  const rows=Array.from({length:NOTE_PER},(_,i)=>{ const r=P[i], n=pi*NOTE_PER+i+1;
    if(!r) return `<tr><td class="n">${n}</td>${'<td></td>'.repeat(D.ret?6:5)}</tr>`;
    const q=String(r.qty==null?'':r.qty).padStart(2,'0');
    return D.ret
      ? `<tr><td class="n">${n}</td><td class="it">${esc(r.name)}</td><td class="sn">${esc(r.sn)}</td><td class="c">${r.unit}</td><td class="c">${q}</td><td>${esc(r.site)}</td><td class="c">${r.cond?`<span class="pill ${/fault|bad|damag/i.test(r.cond)?'bad':'good'}">${esc(r.cond)}</span>`:''}</td></tr>`
      : `<tr><td class="n">${n}</td><td class="it">${esc(r.name)}</td><td class="sn">${esc(r.sn)}</td><td class="c">${r.unit}</td><td class="c">${q}</td><td>${esc(r.remarks)}</td></tr>`; }).join('');
  return `<table><thead>${head}</thead><tbody>${rows}</tbody></table>`;
}
function noteHTML(t){
  const D=noteData(t), pages=[]; for(let i=0;i<Math.max(1,D.items.length);i+=NOTE_PER) pages.push(D.items.slice(i,i+NOTE_PER));
  const v=x=>`<div class="val${x?'':' e'}">${x?esc(x):'.'}</div>`, f=(lab,x)=>`<div><div class="lab">${lab}</div>${v(x)}</div>`;
  const logo=`<img class="lgo" src="${TOOWAY_LOGO}" alt="Tooway Engineers (Pvt) Ltd">`;
  const left=D.inb
    ? `<div><h4>Received from</h4>${f('Supplier DN / PO',t.ref)}${f('Reservation no',t.res)}${f('Project',t.project)}${f('Requested by',t.requestedBy)}</div>`
    : `<div><h4>${D.ret?'Returned from':'Destination'}</h4>${f('Site',D.to)}${f('Name',D.toName)}${f('Project',t.project)}${f('Requested by',t.requestedBy)}</div>`;
  const right=D.ret||D.inb
    ? `<div><h4>Received</h4>${f('At','Tooway warehouse')}${f('Received by',t.by)}${f('Lines',String(D.items.length))}${f('Date',D.dt)}</div>`
    : `<div><h4>Transport</h4>${f('Receiver',t.receiver)}${f('Vehicle no',t.vehicle)}${f('Driver',t.driver)}${f('Driver NIC',t.driverNic)}</div>`;
  const sig=(D.ret?[['Returned by',''],['Received at the warehouse by',t.by]]:D.inb?[['Delivered by',''],['Received at the warehouse by',t.by]]:[['Issued by',t.issuedBy||t.by],['Received by',t.receiver]])
    .map(x=>`<div><div class="lab">${x[0]}</div>${v(x[1])}<div class="line"></div><div class="lab">Signature &amp; date</div></div>`).join('');
  return pages.map((P,pi)=>`<div class="nd-page"><div class="nd">
    <img class="wmk" src="${TOOWAY_LOGO}" alt="">
    <div class="hv"><div class="band"><div><div class="co">${NOTE_CO}</div><div class="ad">${NOTE_AD.map(a=>`<span>${esc(a)}</span>`).join('')}</div></div></div>
      <div class="badge">${logo}</div>
      <div class="brk"><em>${D.title}</em></div>
      <div class="brn"><b>${esc(t.id)}</b> · ${esc(D.dt)}</div></div>
    <div class="two">${left}${right}</div>
    ${noteTable(D,P,pi)}
    <div class="sig">${sig}</div>
    <div class="fband"><span>${NOTE_CO} · ${NOTE_AD.join(' · ')}</span><span class="mono">${esc(t.id)} · page ${pi+1} of ${pages.length}</span></div>
  </div></div>`).join('');
}
/* Blank numbered lines until each page is a full sheet. The note has to be laid out to be measured, so the print
   area is shown off screen for the moment it takes; millimetres are the same on screen and on paper. */
function fillNote(root){
  root.querySelectorAll('.nd').forEach(nd=>{
    const tb=nd.querySelector('tbody'); if(!tb||!tb.rows.length) return;
    const want=nd.getBoundingClientRect().height; nd.style.minHeight='0';
    const cols=tb.rows[0].cells.length; let n=+tb.rows[tb.rows.length-1].cells[0].textContent||tb.rows.length, guard=0;
    while(nd.getBoundingClientRect().height<want-1&&guard++<60){ const r=tb.insertRow(); for(let i=0;i<cols;i++){ const c=r.insertCell(); if(!i){ c.className='n'; c.textContent=++n; } } }
    if(nd.getBoundingClientRect().height>want+0.5) tb.deleteRow(tb.rows.length-1);
    nd.style.minHeight='';
  });
}
/* Waits for the logo before the print dialog opens, so it is never missing from the PDF. */
async function printNote(id){
  const pa=$('#printArea'); pa.innerHTML=noteHTML(tById(id));
  await Promise.all([...pa.querySelectorAll('img')].map(i=>i.decode?i.decode().catch(()=>{}):null));
  pa.classList.add('measure'); try{ fillNote(pa); } finally { pa.classList.remove('measure'); }
  window.print();
}

/* ================= DRUMS ================= */
/* PIECES THAT CAME BACK OFF A DRUM. 068 records which spool each one
   was cut from; before that they landed as items with no drum name
   and no readings, indistinguishable from cable that arrived on a
   lorry - which is why two 100 m returns read as new stock.

   They are shown under their parent, not merged into it. A length cut
   off and brought back is a separate object that was never rejoined:
   splicing it back onto the parent's range would claim a join that
   did not happen and make the cut history unreconstructable. */
const piecesOf=name=>!name?[]:lines.filter(L=>!L.drum&&L.status==='in'
  &&String(L.fromDrum||'').toLowerCase()===String(name).toLowerCase()&&inProj(L));
function renderDrums(){
  const need=+$('#need').value||0, nm=$('#needMat').value;
  const D=lines.filter(L=>L.drum&&inProj(L));
  const loose=lines.filter(L=>!L.drum&&L.fromDrum&&L.status==='in'&&inProj(L));
  $('#nDr').textContent=D.length+(loose.length?' + '+loose.length:'');
  $('#dGrid').innerHTML=D.sort((a,b)=>a.drum.name.localeCompare(b.drum.name)).map(L=>{
    const d=L.drum, tot=d.origUpper-d.origLower, left=d.cur-d.lower, pl=left/tot*100;
    const match=!nm||L.code===nm; const fits=need&&match&&left>=need;
    const back=piecesOf(d.name);
    const cls=need?(fits?'fit':'nofit'):(left<tot*.2?'lowd':'');
    return `<div class="drum ${cls}">
      <div style="display:flex;align-items:center;gap:10px"><div class="nm">${esc(d.name)}</div><span class="chip">${esc(L.cat)}</span><span class="chip pj">${esc(L.project)}</span><div style="flex:1"></div><span class="dt mono" style="font-size:11.5px;color:var(--soft)">${esc(L.loc)}</span></div>
      <div class="mt"><code>${L.code}</code> · ${esc(L.name)}</div>
      <div class="rd"><div class="left" style="width:${pl}%"></div><div class="used" style="width:${100-pl}%"></div>${fits?`<div class="need" style="left:${(left-need)/tot*100}%;width:${need/tot*100}%"></div>`:''}</div>
      <div class="rdl">${d.pending?'<span style="color:var(--warn)">readings pending - open it and type them in</span>':`<span>lower ${d.lower}</span><span style="color:#bff0d6">now ${d.cur}</span><span>upper ${d.upper}</span>`}</div>
      <div class="dq"><b>${fmt(left)} m</b><span>${L.status==='out'?`issued whole on ${esc(L.outTicket||'a note')}`:`left of ${fmt(tot)} m · in ${esc(L.inTicket)}`}</span></div>
      ${need&&match?`<div class="plan ${fits?'':'no'}">${fits?`Cut ${need} m: reading ${d.cur} → ${d.cur-need}. Leaves ${fmt(left-need)} m.`:`Not enough: ${fmt(left)} m left, ${fmt(need-left)} m short.`}</div>`:''}
      <div class="cuts">${d.cuts.length?d.cuts.map(c=>`<div>${tkChip(c.ticket)}<span>${dshort(c.date)} · ${c.site}</span><span style="margin-left:auto">${c.to}→${c.from}</span><b style="color:var(--ink)">${c.len} m</b></div>`).join(''):'<div>No cuts yet.</div>'}${back.map(P=>`<div class="backpc" onclick="editItem(${P.id})" title="Give this piece its readings">${tkChip(P.inTicket)}<span>came back off this drum</span><span style="margin-left:auto">${P.read?P.read.start+'–'+P.read.end:'readings pending'}</span><b>${fmt(P.qty)} m</b></div>`).join('')}</div>
    </div>`}).join('');
}
$('#need').oninput=renderDrums; $('#needMat').onchange=renderDrums;

/* ================= NEW MATERIALS ================= */
async function renameNew(c,v){ v=v.trim(); if(!v) return; try{ await DB.whRename(c,v); newMats.get(c).name=v; lines.forEach(L=>{if(L.code===c)L.name=v}); renderAll(); }catch(e){ toast(e.message); } }
async function addMC(c){ if(!OWNER()){ toast('Only the owner adds to Material Codes.'); return; } const m=newMats.get(c); try{ await DB.whAddMaterial(c,m.name,TYPE_OF[m.cat]||m.cat); MC.set(c,{code:c,name:m.name,cat:TYPE_OF[m.cat]||m.cat}); newMats.delete(c); lines.forEach(L=>{if(L.code===c)L.isNew=false}); toast(`${c} added to Material Codes`); renderAll(); }catch(e){ toast(e.message); } }
async function addAllMC(){ for(const c of [...newMats.keys()]) await addMC(c); }

/* ================= WIRING ================= */
function renderAll(){ renderOv(); renderInv(); renderRList(); renderIList(); renderDrums(); renderNm(); }
/* Materials and Settings are the owner's alone - not shown to anyone else, and not reachable by any other way in */
const OWNER_TABS=new Set(['nm','set']);
function go(v){ if(OWNER_TABS.has(v)&&!CAN_EDIT()) v='ov'; document.querySelectorAll('.tab').forEach(t=>t.classList.toggle('on',t.dataset.v===v)); document.querySelectorAll('.view').forEach(s=>s.classList.toggle('on',s.id==='v-'+v));
  /* the view is visible from here, so a deferred Inventory render can
     run - before the ripple measures, so it measures real rows */
  if(v==='inv') invShow(); }
document.querySelectorAll('.tab').forEach(t=>t.onclick=()=>go(t.dataset.v));
const seg=(sel,key,fn)=>document.querySelectorAll(sel+' button').forEach(b=>b.onclick=()=>{document.querySelectorAll(sel+' button').forEach(x=>x.classList.toggle('on',x===b)); fn(b.dataset[key]);});
seg('#invMode','m',v=>{invMode=v;renderInv()}); seg('#fSt','s',v=>{fSt=v;renderInv()}); seg('#fPin','p',v=>{fPin=v;renderInv()});
seg('#rf','f',v=>{rFilter=v;renderRList()});
seg('#if','f',v=>{iFilter=v;renderIList()});
/* ONE RENDER PER PAUSE, NOT ONE PER LETTER. Typing "HUAWEI" into this
   box cost 224ms of blocking work across six keystrokes, 105ms of it
   on the first - the whole table is rebuilt for every character, and
   the early characters are the expensive ones because nothing has been
   filtered out yet. 140ms is longer than the gap between keystrokes
   and shorter than a pause, so a burst of typing draws once. The
   select beside it fires once by nature and is left alone. */
let qTimer=null;
$('#q').oninput=()=>{ clearTimeout(qTimer); qTimer=setTimeout(()=>renderInv(),140); };
$('#fCat').onchange=()=>renderInv(); $('#rq').oninput=renderRList; $('#iq').oninput=renderIList;
$('#fCat').innerHTML+=CATS.map(c=>`<option>${c}</option>`).join('');
$('#projSel').onchange=e=>{proj=e.target.value;renderAll()};
$('#need').oninput=renderDrums; $('#needMat').onchange=renderDrums;
window.today=today;
(async function boot(){
  document.documentElement.dataset.tool='warehouse';
  try{ const r=await DB.materialsLoad(); (r.rows||[]).forEach(m=>{ const c=String(m.code||'').trim(); if(c) MC.set(c,{code:c,name:m.descr||m.desc||m.name||'',cat:m.type||''}); }); }catch(e){ console.warn('Material Codes did not load:',e.message); }
  try{ SITES=buildSiteIndex(await DB.load('site_access')); }catch(e){ SITES={}; }
  document.documentElement.classList.toggle('wh-ro',!CAN_EDIT());
  const ok=await reload(); if(!ok) return;
  if(CAN_EDIT()){ newInbound(); newDispatch(); } else { roPane('#rPane','an inbound note'); roPane('#iPane','an outbound note'); }
  go('ov');
  try{ DB.whSubscribe(()=>syncArrived()); }catch(e){}
})();

/* ---- editing -------------------------------------------------------

   ONE SHEET, FOUR PLACES. The same form is wanted on a GRN, an SRN, an
   OBN and in the Inventory tab, and three of those draw their own pane.
   One sheet used by all four is less code than four inline edit modes
   and cannot drift between them.

   ONLY WHAT CHANGED IS SENT, AND THAT IS LOAD-BEARING. wh_update_item
   decides whether an edit touches stock by whether the KEY is there:
   p ? 'qty'. Posting the whole form every time would make every edit a
   stock edit, so correcting a name on something that had already gone
   out would come back "the quantity of X cannot change" - refused for a
   field the typist never touched. Sending only the boxes that actually
   changed keeps a word edit a word edit. The server's rules are not
   softened by this; the payload is smaller, the guards are the same.

   NOTHING HERE PRE-JUDGES WHAT MAY CHANGE. Every refusal comes from the
   function, by name, and is shown inside the sheet rather than as a
   toast that slides away while the person is still reading it.

   EDITING IS may_read, NOT is_owner, matching 050: a mistyped driver's
   name is for whoever typed it to fix. Deleting stays owner-only. */
let ESC_H=null;
function closeSheet(){ const e=$('#esh'); if(e) e.remove();
  if(ESC_H){ document.removeEventListener('keydown',ESC_H); ESC_H=null; } }
function editSheet(o){
  closeSheet();
  /* A SELECT WHOSE STORED VALUE IS NOT ONE OF ITS OPTIONS RENDERS UNSELECTED.
     It used to render the FIRST option selected - a browser selects the first
     option when none is marked - and the change-diff below then read a change
     nobody made. For "How it arrived" the first option is 'new', which is the
     one value that moves the published figure: a row whose source was outside
     the list would have been quietly written to 'new' on any unrelated save,
     Left would have risen by its whole quantity, and the only trace would
     have said "details changed". That is the shape of the 23 December loss,
     reachable from the other end.

     On 27 December no row is outside any of the four lists and none is empty,
     so this was latent and not firing. It is fixed anyway, because what makes
     it dangerous is that it writes without being asked, not how often.

     TWO CASES, DELIBERATELY NOT THE SAME. Empty is legitimate - a category
     left off means uncategorised - so an empty value renders as a blank
     "not set" and saving is allowed. A value that is present and NOT in the
     list is a row the form cannot represent, so it renders showing that value
     and the save is refused until somebody picks one. The refusal is below,
     at "the unrepresentable row". */
  const fld=f=>{
    const hint=f.hint?`<small>${esc(f.hint)}</small>`:'';
    if(f.type==='select'){
      const cur=f.v==null?'':String(f.v), hit=f.opts.some(v=>String(v)===cur);
      const ph=hit?'':`<option value="" selected>${cur===''?'\u2014 not set \u2014':esc(cur)+' \u2014 not one of these'}</option>`;
      return `<div class="f"><label>${esc(f.label)}</label><select class="in" data-k="${f.k}"${
        hit||cur===''?'':` data-off="${esc(cur)}"`}>${ph}${f.opts.map(v=>
        `<option${hit&&String(v)===cur?' selected':''}>${esc(v)}</option>`).join('')}</select>${hint}</div>`;
    }
    return `<div class="f"><label>${esc(f.label)}</label><input class="in${f.mono?' mono':''}" type="${f.type||'text'}" data-k="${f.k}" value="${esc(f.v==null?'':String(f.v))}"${f.ph?` placeholder="${esc(f.ph)}"`:''}>${hint}</div>`;
  };
  const d=document.createElement('div');
  d.id='esh'; d.className='esh';
  d.innerHTML=`<div class="ebox" role="dialog" aria-modal="true" aria-label="${esc(o.title)}">
    <h3>${esc(o.title)}</h3>${o.sub?`<p class="esub">${esc(o.sub)}</p>`:''}
    <div class="egrid">${o.fields.map(fld).join('')}</div>
    <p class="eerr" id="eerr" hidden></p>
    <div class="erow"><button class="btn sm" id="ecan">Cancel</button><div class="sp"></div><button class="btn pri sm" id="esav">Save changes</button></div></div>`;
  document.body.appendChild(d);
  const box=d.querySelector('.ebox');
  /* THE BASELINE IS WHAT IS ON THE SCREEN, NOT WHAT IS IN THE ROW. It was
     read from o.fields, which is the row - so any control that rendered
     something other than its stored value was "changed" before anybody
     touched it, and the diff below sent that difference. Reading it off the
     controls after they exist means the diff can only ever report what a
     person did, which is what "only what changed is sent" was always meant
     to say. */
  const was=new Map();
  box.querySelectorAll('[data-k]').forEach(e=>was.set(e.getAttribute('data-k'),e.value));
  const say=m=>{ const e=$('#eerr'); e.textContent=m||''; e.hidden=!m; };
  $('#ecan').onclick=closeSheet;
  d.onclick=ev=>{ if(ev.target===d) closeSheet(); };
  ESC_H=ev=>{ if(ev.key==='Escape') closeSheet(); };
  document.addEventListener('keydown',ESC_H);
  $('#esav').onclick=async()=>{
    /* the unrepresentable row. A select still showing a value that is not one
       of its options means this form cannot say what the row holds, so it is
       not allowed to say what the row should hold either - not for that field
       and not for any other, because the person is reading a form that is
       wrong about this one. Picking an option clears it. */
    const off=[...box.querySelectorAll('select[data-off]')].filter(e=>e.value==='');
    if(off.length){
      const f0=off[0], lab=f0.closest('.f').querySelector('label').textContent;
      say(`"${lab}" holds ${f0.getAttribute('data-off')}, which is not one of the choices offered, so this form cannot show the row as it stands. Pick one before saving - that is a change, and it will be recorded as one.`);
      f0.focus(); return;
    }
    const changed={};
    box.querySelectorAll('[data-k]').forEach(e=>{ const k=e.getAttribute('data-k');
      if(e.value!==was.get(k)) changed[k]=e.value; });
    if(!Object.keys(changed).length){ say('Nothing has been changed.'); return; }
    const b=$('#esav'); b.disabled=true; say('');
    try{ await o.save(changed); closeSheet(); await reload(); if(o.after) o.after(); }
    catch(e2){ say(e2.message||String(e2)); b.disabled=false; }
  };
  const first=box.querySelector('.in'); if(first) first.focus();
}

/* WHAT EACH EDIT MAY SEND, DECLARED. The payload is assembled from
   whichever boxes changed, so there is no one object literal holding the
   key set - and wh-payload.test.js refuses to guess at a payload built by
   a function call, which is the right answer for a checker. So the page
   states its side here: these are the only keys either edit can send.
   The test compares these declarations against the keys wh_update_note
   and wh_update_item actually read, and whOnly() below throws on a key
   that is not declared, so the declaration cannot drift from what is
   sent without something saying so. */
const WH_SENDS_wh_update_note={id:1,note_date:1,note_time:1,project:1,ref:1,reservation_no:1,site_name:1,
  removed_on:1,purpose:1,party_ref:1,by_name:1,requested_by:1,receiver:1,vehicle:1,driver:1,
  driver_nic:1,contact:1,issued_by:1,issued_contact:1};
/* 069 takes a whole note, so its surface is the note's own keys plus
   two arrays. The rows carry line_id for a row that already exists and
   nothing for a new one; a row's edits travel in its own "item"
   object, which is checked against the wh_update_item declaration
   below because that is the function that applies them. */
const WH_SENDS_wh_reconcile={id:1,header:1,note:1,rows:1};
const WH_SENDS_wh_fix_code={code:1,new_code:1,clear_code:1,name:1,cat:1,type:1,add_to_catalogue:1};
const WH_SENDS_wh_mark_reconciled={ids:1,undo:1};
const WH_SENDS_wh_delete_lookup={kind:1,name:1};
const WH_SENDS_wh_rename_lookup={kind:1,from:1,to:1};
const WH_SENDS_wh_update_item={id:1,name:1,code:1,cat:1,uom:1,bin:1,sn:1,cond:1,project:1,vendor:1,source:1,remarks:1,
  reservation_no:1,site_id:1,site_name:1,from_wh:1,
  drum_name:1,drum_lower:1,drum_upper:1,read_start:1,read_end:1,qty:1};
function whOnly(declared,p,fn){
  for(const k in p) if(!declared[k])
    throw new Error('The page tried to send "'+k+'", which '+fn+' does not read. That is a fault in the page, not in anything you typed.');
  return p;
}

/* The note's own words. site_id, destination and party are NOT offered:
   wh_update_note does not change them, because they are what the note
   moved stock to rather than how it was written up. */
const NOTE_F={
  IN:[['date','Inbound date','date'],['project','Project'],['res','Reservation no'],['ref','Supplier DN / PO'],['siteName','Site name'],['by','Received by']],
  RT:[['date','Inbound date','date'],['project','Project'],['ref','Return note no'],['siteName','Site name'],['removed','Removed on','date'],['by','Returned by']],
  DN:[['date','Issue date','date'],['time','Time out','time'],['project','Project'],['siteName','Site name'],['purpose','Purpose'],['partyRef','Third-party ref'],['requestedBy','Requested by'],['receiver','Receiver'],['vehicle','Vehicle'],['driver','Driver'],['driverNic','Driver NIC'],['contact','Driver contact'],['issuedBy','Issued by'],['issuedContact','Issued-by contact']]
};
const NOTE_COL={date:'note_date',time:'note_time',project:'project',res:'reservation_no',ref:'ref',siteName:'site_name',
  removed:'removed_on',by:'by_name',purpose:'purpose',partyRef:'party_ref',requestedBy:'requested_by',
  receiver:'receiver',vehicle:'vehicle',driver:'driver',driverNic:'driver_nic',contact:'contact',
  issuedBy:'issued_by',issuedContact:'issued_contact'};
function editNote(id){
  const t=tById(id); if(!t) return;
  editSheet({
    title:'Edit '+id, sub:'The words on the note. Nothing here moves stock.',
    fields:(NOTE_F[t.type]||NOTE_F.IN).map(([k,label,type])=>({k,label,type,v:t[k]||'',mono:type==='date'||k==='res'||k==='ref'})),
    save:async ch=>{ const p={id}; for(const k in ch) p[NOTE_COL[k]]=ch[k];
      await DB.whUpdateNote(whOnly(WH_SENDS_wh_update_note,p,'wh_update_note')); toast(id+' updated'); },
    after:()=>{ const t2=tById(id); if(t2) (t2.type==='DN'?showDispatch:showInbound)(t2); }
  });
}

/* One item. The keys here ARE the keys wh_update_item reads - bin, not
   loc - so the sheet and the function cannot disagree about a name. */
function editItem(id){
  const L=lById(id); if(!L) return;
  const f=[{k:'name',label:'Material name',v:L.name},
    {k:'code',label:'Material code',v:L.code,mono:true,hint:'empty leaves it uncategorised - it shows on New materials'},
    {k:'cat',label:'Category',type:'select',opts:CATS,v:L.cat},
    {k:'uom',label:'Unit',type:'select',opts:['EA','M','SET','ROLL','BOX','PKT'],v:L.uom},
    {k:'bin',label:'Bin / location',v:L.loc,mono:true},
    {k:'sn',label:'Serial',v:L.sn,mono:true},
    {k:'project',label:'Project',v:L.project,hint:'empty for a local purchase that belongs to no project'},
    {k:'vendor',label:'Vendor · who owns it',v:L.vendor,hint:'Dialog, Mobitel, Hutch'},
    {k:'source',label:'How it arrived',type:'select',opts:['new','return','direct','local','redep'],v:L.source==='pending'?'direct':L.source},
    /* 063 gave wh_items a remarks column. The inbound row has had a
       Remarks box since 048 and it only ever reached wh_lines, so a
       fact about the thing itself - dented, plate unreadable, swapped
       under warranty - was gone the moment you looked at the item. */
    {k:'remarks',label:'Remarks',v:L.remarks,hint:'about this item itself, not about the note it arrived on'},
    /* THE FOUR THE INBOUND WRITES AND THIS FORM COULD NOT REACH. 061
       put the site and the reservation on the row, 053 put the
       warehouse on it; all three were written correctly and none could
       be corrected, so a reservation typed wrong at the counter stayed
       wrong for good. 066 widened wh_update_item to accept them - and
       it had to land first, because the function ignores keys it does
       not know, so these boxes without that migration would have
       accepted a correction, reported success and changed nothing. */
    {k:'reservation_no',label:'Reservation no',v:L.res,mono:true,hint:'the reservation this row came in against'},
    {k:'site_id',label:'Site ID it came from',v:L.fromSite,mono:true,hint:'empty for a delivery that was not for one site'},
    {k:'site_name',label:'Site name it came from',v:L.fromSiteName},
    {k:'from_wh',label:'From warehouse',v:L.fromWh,hint:'ACE, ESLL, Advantis, Oviklo, Browns, Mapping'}];
  if(L.cond||L.source==='return') f.push({k:'cond',label:'Condition',type:'select',opts:['Good','Faulty','Scrap'],v:L.cond||'Good'});
  if(L.drum){ f.push({k:'drum_name',label:'Drum name',v:L.drum.name,mono:true,hint:'a printed note draws this name from here, so it will read differently afterwards'},
    {k:'drum_lower',label:'Lower reading',v:L.drum.lower,mono:true},
    {k:'drum_upper',label:'Upper reading',v:L.drum.upper,mono:true}); }
  /* A PIECE THAT CAME BACK OFF A DRUM can be named and measured here,
     and nowhere else. It arrives with no name because nobody had
     measured it when it came off the lorry; 068 lets wh_update_item
     accept one for exactly these rows, and without these boxes that
     permission would have nothing to reach it through. */
  else if(L.fromDrum){ f.push(
    {k:'drum_name',label:'Name this piece',v:'',mono:true,hint:'it came off '+L.fromDrum+' - give it its own name and it becomes a drum in its own right'},
    {k:'drum_lower',label:'Lower reading',v:'',mono:true,hint:'leave both empty until you have measured it'},
    {k:'drum_upper',label:'Upper reading',v:'',mono:true}); }
  else if(L.read) f.push({k:'read_start',label:'Start reading',v:L.read.start,mono:true},
    {k:'read_end',label:'End reading',v:L.read.end,mono:true});
  else f.push({k:'qty',label:'Quantity',v:L.qty,mono:true});
  editSheet({
    title:'Edit '+(L.sn||(L.drum&&L.drum.name)||L.code||L.name),
    sub:L.status==='out'
      ? 'This went out on '+(L.outTicket||'an outbound note')+'. The words can still be corrected; the quantity cannot - the note is the record of what was sent.'
      : 'Correct whatever was typed wrong.',
    fields:f,
    save:async ch=>{ const p=Object.assign({id},ch);
      await DB.whUpdateItem(whOnly(WH_SENDS_wh_update_item,p,'wh_update_item')); toast('Updated'); },
    after:()=>{ if(invMode==='lines'&&$('#tbl')) renderInv(id); }
  });
}
/* EDIT REOPENS THE NOTE IN THE FORM THAT MADE IT.

   Editing used to mean a small sheet for the header and a pencil per
   row, and no way at all to add one. 069 gave the database a
   reconcile; this is the form that drives it. Every row is editable
   at once, the row's own ✕ removes it, + Add row adds one, and the
   whole thing is settled in a single transaction.

   A row that already exists keeps its lineId and its itemId. A row
   added here has neither, which is exactly how wh_reconcile tells
   them apart. */
function editNoteFull(id){
  const t=tById(id); if(!t) return;
  if(t.type==='RN'){ toast('A return is edited from the note it reverses.'); return; }
  if(t.type==='DN') return editDispatchNote(t);
  return editInboundNote(t);
}
function editInboundNote(t){
  rSel=t.id;
  nIn={edit:t.id, type:t.type==='RT'?'RT':'IN', date:t.date, project:t.project, ref:t.ref,
    removed:t.removed, by:t.by, res:t.res, wh:'', vendor:'', local:false,
    rows:t.items.map(x=>{ const L=lById(x.lineId??x); if(!L) return null;
      return {lineId:LID.get(t.id+'|'+L.id)||null, itemId:L.id,
        q:L.code||L.name, code:L.code, name:L.name, cat:L.cat, uom:L.uom, qty:L.qty,
        known:MC.has(L.code), sn:L.sn, loc:L.loc, res:L.res, site:L.fromSite, siteName:L.fromSiteName,
        cond:L.cond||'Good', redep:L.source==='redep', remarks:L.remarks||'',
        drum:L.drum?{name:L.drum.name,lower:L.drum.lower,upper:L.drum.cur}:null,
        cable:!!L.read, ra:L.read?L.read.start:'', rb:L.read?L.read.end:''};
    }).filter(Boolean)};
  /* the warehouse and vendor are per item; the form asks once, so it
     offers what the rows agree on and leaves it blank when they do not */
  const one=(k)=>{ const v=new Set(nIn.rows.map(r=>r[k]).filter(Boolean)); return v.size===1?[...v][0]:''; };
  const its=t.items.map(x=>lById(x.lineId??x)).filter(Boolean);
  const u=k=>{ const v=new Set(its.map(L=>L[k]).filter(Boolean)); return v.size===1?[...v][0]:''; };
  nIn.wh=u('fromWh'); nIn.vendor=u('vendor');
  go('rcv'); drawInbound();
}
function editDispatchNote(t){
  iSel=t.id;
  nDn={edit:t.id, dest:t.dest||'site', party:t.party, purpose:t.purpose, partyRef:t.partyRef,
    date:t.date, time:t.time||'', site:t.site, siteName:t.siteName, project:t.project,
    requestedBy:t.requestedBy, receiver:t.receiver, vehicle:t.vehicle, driver:t.driver,
    driverNic:t.driverNic, contact:t.contact, issuedBy:t.issuedBy, issuedContact:t.issuedContact,
    rows:t.items.map(x=>{ const L=lById(x.lineId); if(!L) return null;
      /* the same rule as dPickLine: this column is the code. It was
         the identical expression, written twice, so it was wrong in
         both places for one reason rather than two. */
      return {lineId:L.id, lid:x.lid, q:L.code||L.name, code:L.code, name:L.name,
        cat:L.cat, uom:L.drum?'M':L.uom, qty:+x.qty, sn:L.sn||'', known:true,
        cable:!!L.drum, whole:!!(L.drum&&!x.cut), cutEnd:x.cut?'upper':'', remarks:x.remarks||''};
    }).filter(Boolean)};
  go('iss'); drawDispatch();
}
/* what the reconcile is told. The header keys are wh_update_note's,
   the note keys are what a NEW row needs to be inserted the way the
   creating form inserts it, and a row that exists sends only its
   item's own fields - wh_update_item applies those and raises its
   usual refusals. */
function inboundReconcilePayload(ok){
  return {id:nIn.edit,
    header:{note_date:nIn.date||today(), project:nIn.project||'', ref:nIn.ref||'',
      removed_on:nIn.removed||'', by_name:nIn.by||ME()},
    note:{project:nIn.project||'', from_wh:(nIn.wh||'').trim(), vendor:(nIn.vendor||'').trim(),
      is_local:!!nIn.local},
    rows:ok.map(r=>{ const it=inItem(r);
      if(!r.lineId) return it;
      return {line_id:r.lineId, remarks:r.remarks||'',
        item:{name:it.name, code:it.code, cat:it.cat, uom:it.uom, bin:it.bin, sn:it.sn,
          cond:nIn.type==='RT'?it.cond:undefined, project:nIn.project||'',
          remarks:it.remarks, reservation_no:it.reservation_no,
          site_id:it.site_id, site_name:it.site_name, from_wh:(nIn.wh||'').trim(),
          qty:it.qty}};
    })};
}
function dispatchReconcilePayload(rows){
  return {id:nDn.edit,
    header:{note_date:nDn.date||today(), note_time:nDn.time||'', project:nDn.project||'',
      site_name:nDn.siteName||'', purpose:nDn.purpose||'', party_ref:nDn.partyRef||'',
      requested_by:nDn.requestedBy||'', receiver:nDn.receiver||'', vehicle:nDn.vehicle||'',
      driver:nDn.driver||'', driver_nic:nDn.driverNic||'', contact:nDn.contact||'',
      issued_by:nDn.issuedBy||ME(), issued_contact:nDn.issuedContact||''},
    note:{project:nDn.project||'', dest:nDn.dest, site_id:nDn.dest==='site'?(nDn.site||'').trim().toUpperCase():'',
      site_name:nDn.dest==='site'?(nDn.siteName||''):'', party:nDn.dest==='party'?(nDn.party||'').trim():''},
    rows:rows.map(r=>{ if(!r.lineId) return dnItem(r);
      const L=lById(r.lineId);
      return {line_id:r.lid, remarks:r.remarks||'',
        item:{name:r.name, code:r.code||'', cat:r.cat||'Other',
          uom:(L&&L.drum)?'M':(r.uom||'EA'), sn:r.sn||'', project:nDn.project||''}};
    })};
}
const noteEditBtn=t=>`<button class="btn sm" onclick="editNoteFull('${esc(t.id)}')" title="Reopen ${esc(t.id)} and edit every row at once">✎ Edit</button>`;
const rowEdit=(itemId,label)=>`<button class="redit" title="Correct ${esc(String(label))}" onclick="editItem(${itemId})">✎</button>`;

/* ---- bringing a sheet in --------------------------------------------

   He is loading years of warehouse by hand, and most of it is already
   typed - into Excel, on somebody's laptop. This is the shortest path
   from that to here.

   IT FILLS THE GRID, IT DOES NOT WRITE TO THE DATABASE. Imported rows
   land in the inbound form exactly as if they had been typed: the same
   validation, the same Drum and Cable chips, the same save. An import
   that wrote straight to wh_items would be a second way in with its own
   rules, and the one thing this tool cannot afford is two ways in that
   disagree. Review-then-save is also how a column that landed in the
   wrong place gets caught, which is the usual thing to go wrong.

   PASTE IS THE INTERFACE, because it is what Excel already does.
   Selecting cells and copying puts tab-separated text on the clipboard,
   so pasting needs no file, no upload and no library. A .csv or .txt
   file can be chosen instead. A .xlsx cannot be read here - it is a zip
   of XML, and parsing it would mean shipping a library to do what
   Ctrl+C already does - so the sheet says so rather than failing
   quietly.

   HEADERS ARE MATCHED LOOSELY AND REPORTED EXACTLY. "Material Code",
   "material_code" and "CODE" all find the same field; anything not
   recognised is listed by name as ignored rather than silently dropped.
   A sheet with no header row still imports - the columns are then taken
   in the order the form shows them, and it says so. */
const IMP_FIELDS=[
  ['code',    ['code','material code','materialcode','item code','mat code','sap code']],
  ['name',    ['name','material name','description','descr','material','item']],
  ['cat',     ['cat','category','type']],
  ['uom',     ['uom','unit','units']],
  ['qty',     ['qty','quantity','qnty','nos','count']],
  ['sn',      ['sn','serial','serial no','serial number','esn']],
  ['loc',     ['loc','bin','location','wh location','warehouse location','rack','store','shelf']],
  ['remarks', ['remarks','remark','note','notes','comment','comments']],
  ['drumName',['drum','drum name','drum no','roll','roll no']],
  ['drumLower',['lower','drum lower','lower reading','from']],
  ['drumUpper',['upper','drum upper','upper reading','to']],
  /* His sheet's columns. Without these four the import read his file,
     said nothing, and dropped them - which is the failure mode this
     whole thing is supposed to avoid.
     "reservation no box no" is "Reservation No/Box No" after impNorm
     flattens the slash, which is the point of normalising at all. */
  ['site',       ['site','site id','siteid']],
  ['siteName',   ['site name','sitename']],
  ['reservation',['reservation','reservation no','reservation no box no','rsv','box no']],
  ['wh',         ['wh','warehouse','from wh','source wh','from warehouse']],
  ['vendor',     ['vendor','owner','operator']],
  /* 2026-11-29: both sheets carry a date, a project and a person, and
     the outbound one carries two people. "Inbound  Date" has two
     spaces between the words in his file; impNorm collapses them, so
     nothing here needs to know that. */
  ['date',       ['date','inbound date','outbound date','issue date','received date']],
  ['project',    ['project','pj']],
  ['receiver',   ['received by','receiver','received','returned by','returned']],
  ['issuedBy',   ['issued by','issuer','issued']],
  ['requestedBy',['requested by','requested','requester']],
  /* 2026-12-03: the two note kinds that could not be imported at all.
     A return from site needs the day it came off and what state it is
     in; a 3rd-party issue needs the company, why it went and their
     reference. Nothing here is guessed from his sheets, because he has
     not sent any for these two - the columns are what each form
     already asks for, and the dialog prints the header row it expects
     so the sheet can be shaped to it rather than the other way round.

     "ref" and "reference" are deliberately NOT accepted for the party
     reference: inbound sheets carry a supplier DN/PO under that name
     and the two would collide. Their own words only. */
  ['cond',       ['condition','cond','state']],
  ['removed',    ['removed on','removed','date removed','off site on','off site']],
  ['party',      ['company','3rd party','third party','party','to company']],
  ['purpose',    ['purpose','reason']],
  ['partyRef',   ['their ref','party ref','company ref','rma','rma no']]
];
/* Excel hands over whatever the cell is formatted as. A date the form
   can use is yyyy-mm-dd; d/m/yyyy and dd-mm-yy are what his sheets
   actually contain. Anything else is left alone rather than guessed
   at, and the note keeps the date it already had. */
function impDate(v){
  const t=String(v==null?'':v).trim(); if(!t) return '';
  if(/^\d{4}-\d{2}-\d{2}$/.test(t)) return t;
  const m=t.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})$/);
  if(!m) return '';
  let [,d,mo,y]=m; if(y.length===2) y='20'+y;
  if(+mo<1||+mo>12||+d<1||+d>31) return '';
  return y+'-'+pad(+mo)+'-'+pad(+d);
}
const impNorm=h=>String(h==null?'':h).toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
function impField(header){
  const n=impNorm(header);
  for(const pair of IMP_FIELDS) if(pair[1].includes(n)) return pair[0];
  return null;
}
/* A delimiter-separated parser that understands quotes, because a
   material name with a comma in it is not an error. Tabs win when both
   are present, since that is what a spreadsheet paste gives. */
function impParse(text){
  const t=String(text||'').replace(/\r\n?/g,'\n').replace(/\n+$/,'');
  if(!t.trim()) return [];
  const d=t.includes('\t')?'\t':',';
  const rows=[]; let row=[], cur='', q=false;
  for(let i=0;i<t.length;i++){
    const c=t[i];
    if(q){ if(c==='"'){ if(t[i+1]==='"'){cur+='"';i++;} else q=false; } else cur+=c; continue; }
    if(c==='"'){ q=true; continue; }
    if(c===d){ row.push(cur); cur=''; continue; }
    if(c==='\n'){ row.push(cur); rows.push(row); row=[]; cur=''; continue; }
    cur+=c;
  }
  row.push(cur); rows.push(row);
  return rows.filter(r=>r.some(c=>String(c).trim()!==''));
}
/* AN .XLSX IS A FILE HE ALREADY HAS, so it should not need turning
   into a paste first. tools/_lib/xlsx.js reads one with nothing
   shipped to do it; everything below here - impPlan, the counts-row
   skip, the refusal on a column nobody recognises - works on a grid
   and does not care where the grid came from.

   HIS OUTBOUND SHEET IS 5,825 ROWS OF WHICH 4,982 ARE BLANK - padding
   formatted down to row 5860 - so the same empty-row filter the paste
   path has runs here too. Without it the import would offer to file
   five thousand notes with nothing in them. */
/* typing replaces a loaded workbook: the grid, the book and the
   sheet name all go, or the preview would keep naming a sheet that
   is no longer what it is reading. */
function impTyped(st,v){ st.grid=null; st.book=null; st.sheetName=''; st.text=v; }
const impTrim=rows=>rows.filter(r=>r.some(c=>String(c==null?'':c).trim()!==''));
/* The sheet to read: the one whose header row this recognises, which
   is the right answer for a workbook with a data sheet and a notes
   sheet beside it. Falls back to the first, and says which it took. */
function impPickSheet(book){
  const score=s=>{ const h=(s.rows[0]||[]).map(impField).filter(Boolean).length; return h; };
  let best=book.sheets[0], n=score(book.sheets[0]);
  for(const s of book.sheets.slice(1)){ const k=score(s); if(k>n){ best=s; n=k; } }
  return best;
}
/* WHAT THE FILE IS, not what it is called. Keying on ".xlsx" meant a
   workbook saved with any other extension - or handed over by
   something that did not set a name - was decoded as text, and a zip
   read as text produces a page of mojibake that the importer then
   reports as three unrecognised columns. Every zip starts PK\x03\x04,
   so the file says what it is and the name is not asked. */
async function impFile(el,into,msgSel,textSel,rescan){
  const f=el.files&&el.files[0]; if(!f) return;
  const msg=$(msgSel);
  try{
    const buf=await f.arrayBuffer();
    const sig=new Uint8Array(buf,0,Math.min(4,buf.byteLength));
    const zip=sig.length===4&&sig[0]===0x50&&sig[1]===0x4B&&sig[2]===0x03&&sig[3]===0x04;
    if(zip){
      if(msg) msg.textContent='Reading '+(f.name||'the workbook')+'…';
      await impLoadBook(buf,into,rescan);
      const t=$(textSel); if(t) t.value='';
      return;
    }
    impTyped(into,new TextDecoder().decode(buf));
    const t=$(textSel); if(t) t.value=into.text;
    rescan();
  }catch(e){ if(msg) msg.innerHTML='<span style="color:var(--bad)">'+esc(e.message)+'</span>'; }
}
async function impLoadBook(buf,into,rescan){
  const book=await xlsxRead(buf);
  const sheet=impPickSheet(book);
  into.book=book; into.sheetName=sheet.name;
  into.grid=impTrim(sheet.rows);
  into.text='';
  rescan();
}
function impUseSheet(name,into,rescan){
  const s=into.book&&into.book.sheets.find(x=>x.name===name); if(!s) return;
  into.sheetName=name; into.grid=impTrim(s.rows); rescan();
}
/* A header row is one where enough cells name a field we know. Otherwise
   the first line is data and the columns go in form order. */
const IMP_ORDER=['code','name','cat','uom','qty','sn','loc','remarks'];
/* Where each imported column ends up. site, reservation and site name
   are per row and go straight on it - 061 made that real. wh and vendor
   are still note-level, so they are lifted to the note only when the
   whole sheet agrees; see impLift. */
const IMP_NOTE_LEVEL=['wh','vendor'];
/* ROW 2 OF HIS SHEETS IS A COUNTS ROW. Both the inbound and the
   outbound file put a row of bare numbers under the header - how many
   values are in each column - and importing it would book a material
   called "1" with a quantity of "5859". It is recognisable without
   guessing: every non-empty cell is a bare number, and a real row
   always carries a material name or a code, which never is. */
const impCountsRow=r=>{
  const cells=r.map(c=>String(c==null?'':c).trim()).filter(v=>v!=='');
  return cells.length>0 && cells.every(v=>/^[0-9][0-9,. ]*$/.test(v));
};
function impPlan(rows){
  if(!rows.length) return null;
  const first=rows[0];
  const hit=first.map(impField);
  const named=hit.filter(Boolean).length;
  const header=named>=Math.max(2,Math.ceil(first.length/2));
  const map=header?hit:first.map((_,i)=>IMP_ORDER[i]||null);
  const ignored=header?first.filter((h,i)=>!hit[i]&&String(h).trim()!=='').map(String):[];
  let body=rows.slice(header?1:0), counts=0;
  while(body.length&&impCountsRow(body[0])){ body=body.slice(1); counts++; }
  return { header:header, map:map, ignored:ignored, body:body, counts:counts };
}
function impRows(plan){
  const all=plan.body.map(r=>{
    const o={};
    plan.map.forEach((k,i)=>{ if(!k) return; const v=String(r[i]==null?'':r[i]).trim(); if(v!=='') o[k]=v; });
    const row={ name:o.name||'', code:o.code||'', q:o.code||'', cat:o.cat||'', uom:o.uom||'EA',
                qty:o.qty?(+String(o.qty).replace(/[^0-9.\-]/g,'')||1):1, sn:o.sn||'', loc:o.loc||'',
                remarks:o.remarks||'',
                res:o.reservation||'', site:(o.site||'').toUpperCase(),
                /* per item: what condition it came back in */
                cond:o.cond||'',
                /* per note: the rest, lifted the same way the date is */
                _removed:o.removed||'', _party:o.party||'', _purpose:o.purpose||'', _partyRef:o.partyRef||'',
                _date:o.date||'', _project:o.project||'', _receiver:o.receiver||'', _requestedBy:o.requestedBy||'', _issuedBy:o.issuedBy||'',
                siteName:o.siteName||(o.site?siteLookup(o.site):'')||'',
                _wh:o.wh||'', _vendor:o.vendor||'' };
    if(o.code&&MC.has(o.code)){ const m=MC.get(o.code);
      row.name=row.name||m.name; row.cat=row.cat||shortCat(m.cat); row.known=true; }
    /* A CODE WITH NO DESCRIPTION IS STILL A THING THAT ARRIVED.

       WHAT THIS WAS WRITTEN FOR DID NOT EXIST. It said 96 rows of his
       inbound sheet carried a code and an empty Description. There are
       none, on that sheet or the outbound one. The 96 were an artefact
       of the reader, which was pulling each value one column to the
       left of where the file put it, so reservation numbers were being
       read as codes and codes as descriptions. Fixing the reader was
       what fixed his import; this never fired on his data and still
       does not.

       It is kept because the case is real even though his sheets do
       not have it - an export with codes and no descriptions is an
       ordinary thing to be handed - and because the alternative is
       refusing a whole sheet over it. A code that IS in Material Codes
       already takes its name from the catalogue a few lines up, so
       this only reaches a code the catalogue has never heard of: the
       code becomes the name, the row is marked new, and it lands on
       Materials to be named properly. The preview says how many.

       It is asserted in wh-import.test.js, so it is a feature with a
       guard rather than a line nobody can reach. */
    if(!row.name&&row.code){ row.name=row.code; row.known=false; row.namedFromCode=true; }
    if(o.drumName){ row.drum={name:o.drumName,lower:+o.drumLower||0,upper:+o.drumUpper||0};
      row.pack='drum'; row.uom='M'; }
    return row;
  });
  /* NOTHING LEAVES WITHOUT BEING COUNTED. A row with no name, no code
     and no drum is an empty line in the sheet, and dropping it is
     right - four of his inbound rows are exactly that. Dropping it in
     silence is not: the preview would then disagree with the row count
     in the sheet and nothing would say why. */
  const usable=all.filter(r=>r.name||r.code||(r.drum&&r.drum.name));
  plan.empty=all.length-usable.length;
  return usable;
}
/* wh and vendor are written once per note, not per row, so a sheet can
   only set them if it agrees with itself. One distinct value: take it.
   More than one: say which, take none, and leave them to the pencil -
   guessing which warehouse 300 rows came from is not this tool's job. */
/* =============== ALL OF THEM UNDER ONE DATE =========================

   HE ASKED FOR 97 SITE RETURNS DATED 2026-12-01 AND GOT DATES RUNNING
   FROM 2025-10-23 TO 2026-12-08. Which of the two things it could
   have been, it was: the override was not overwritten by the
   grouping, it was never read.

   impApply has two paths. ONE note lands in the open form, and there
   the form wins - "if(IMP.lift.date && !nIn.date)" only fills a date
   in when the form has none. SEVERAL notes go to impFileNotes, which
   builds each payload from impInPayload(grp) and takes grp.date ||
   today(). nIn.date is not mentioned on that path at all. A 97-row
   sheet is always the second path, so the date on the form in front
   of him had no bearing on any of it.

   AND THE FORM'S DATE FIELD CANNOT BE PROMOTED INTO THE JOB. It is
   rendered as value="${nIn.date||today}", and keepHead() copies
   whatever is in the box back into nIn.date on every redraw - so a
   date he typed and a date he never touched are the same value, and
   "use the form's date" would silently file 1,215 rows of new stock
   under today the first time he imported a GRN sheet. There is no
   signal in there to read, which is why this is a control of its own
   rather than a cleverer reading of an existing one.

   Off - the default - every note takes the date on its own rows,
   which is what a historical reload wants. On, the sheet's dates are
   not used. Both importers group BY date, so turning it on also
   merges rows that differed only by date into one note; the preview
   says so before he commits, because going from 97 notes to 9 is not
   something to discover afterwards. */
function impSetOneDate(st,rescan,on,v){
  if(!st) return;
  if(typeof on==='boolean'){ st.oneDate = on ? (st.oneDate||today()) : '';
    const b=$('#impOneDay'); if(b){ b.disabled=!on; if(on) b.value=st.oneDate; } }
  else st.oneDate = impDate(v) || '';
  rescan();
}
function impDateBar(st,gname,rescan){
  const on=!!(st&&st.oneDate);
  return '<div class="f"><label>Date on every note</label>'
    +'<div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap">'
    +'<label style="display:flex;gap:7px;align-items:center;font-size:13px;cursor:pointer;margin:0">'
    +'<input type="checkbox" id="impOneOn"'+(on?' checked':'')
    +' onchange="impSetOneDate('+gname+','+rescan+',this.checked)" style="width:auto;margin:0">'
    +'Use one date for all of them</label>'
    +'<input class="in mono" type="date" id="impOneDay" style="width:auto"'+(on?'':' disabled')
    +' value="'+esc(on?st.oneDate:today())+'"'
    +' onchange="impSetOneDate('+gname+','+rescan+',null,this.value)"></div>'
    +'<small>Off, every note takes the date on its own rows. On, the dates in the sheet are not used \u2013 '
    +'and because a note is one date, rows that differed only by date become the same note.</small></div>';
}
/* applied to the rows, not to the payload, because the grouping keys
   on the date and has to see the overridden one. impRows rebuilds
   these from the plan on every scan, so unticking the box restores
   the sheet's own dates without re-reading the file. */
function impOneDate(st){ if(st&&st.oneDate) (st.rows||[]).forEach(r=>{ r._date=st.oneDate; }); }
function impOneDateNote(st,notes){
  if(!st||!st.oneDate) return '';
  return '<br><span style="color:var(--warn)">every note filed under <b>'+esc(st.oneDate)
    +'</b> \u2013 the dates in the sheet are not used'
    +(notes>1?', and rows that differed only by date are now the same note':'')+'</span>';
}
function impLift(rows,key){
  const seen=[...new Set(rows.map(r=>r[key]).filter(v=>v&&v.trim()))];
  return { one: seen.length===1?seen[0]:'', many: seen.length>1?seen:[] };
}
/* ---- OUTBOUND FROM A SHEET ------------------------------------------

   The inbound import lands rows in a form and he presses Save. An
   outbound sheet cannot work that way: 5,859 rows of his are not one
   note, they are hundreds, and the form holds one. So this groups the
   rows the way the warehouse already does - ONE NOTE PER SITE, DATE
   AND PROJECT - and files them one at a time.

   Everything about reading the sheet is the inbound importer's:
   impParse, impPlan, the counts-row skip, the refusal on a column
   nobody recognises. Only what happens afterwards is different, which
   is the whole reason this is forty lines and not four hundred.

   FILED IN BATCHES, AND IT SAYS WHAT LANDED. Hundreds of round trips
   cannot be one promise - a failure halfway would leave him guessing
   which half. Each note is its own call, each failure is named with
   its group, and the count on screen moves as they go. */
let IMPO=null;
/* AN ISSUE TO A 3RD PARTY GOES TO A COMPANY, NOT A SITE, so it groups
   by the company. The switch on the form decides, the same way the
   inbound one does. */
const impIsParty=()=>!!(typeof nDn==='object'&&nDn&&nDn.dest==='party');
/* the one field the server will not do without, whichever it is */
const impOutHas=g=>impIsParty()?!!g.party:!!g.site;
const impOutKey=r=>impIsParty()
  ? [(r._party||'').trim().toLowerCase(), r._date||'', r._project||''].join('|')
  : [(r.site||'').toUpperCase(), r._date||'', r._project||''].join('|');
function impOutGroups(rows){
  const g=new Map();
  rows.forEach(r=>{ const k=impOutKey(r);
    if(!g.has(k)) g.set(k,{key:k, site:(r.site||'').toUpperCase(), siteName:r.siteName||'',
      party:(r._party||'').trim(), purpose:r._purpose||'', partyRef:r._partyRef||'',
      date:impDate(r._date), project:r._project||'', requestedBy:r._requestedBy||'',
      receiver:r._receiver||'', issuedBy:r._issuedBy||'', rows:[]});
    g.get(k).rows.push(r); });
  return [...g.values()];
}
/* ================ TAKE IT OUT OF STOCK IF IT IS IN STOCK ============
   An imported outbound row used to be filed as a direct issue every
   time - the note said the material left, but no stock row was drawn
   down, because nothing told the server WHICH row had gone. The
   warehouse then held stock it had already issued.

   So each row is matched against what is actually on the shelf, and
   the match is deliberately timid, because the cost of a wrong match
   is issuing the wrong physical thing:

     · a serial is an identity. If the row carries one, only the stock
       line with that exact serial matches. No serial on the sheet and
       a serialised line in stock is NOT a match - picking one of five
       radios because they share a code is how the wrong radio leaves
       the building.
     · without a serial, a line with no serial and the same code will
       do: those are interchangeable by definition.
     · a drum is never matched. Cable comes off a drum by reading, and
       a reading is not something a spreadsheet column can supply.
     · a SERIALISED line is claimed once and then gone, because a
       serial names one physical unit and it cannot leave twice.
     · a LOOSE line stays claimable while it has quantity left, and
       each claim reduces what the next row sees.

   THAT SECOND RULE IS THE FIX FOR WHAT THIS USED TO DO. Every match
   did taken.add(hit.id), so a line served exactly one row and was
   then invisible for the rest of the import. Right for a serial;
   badly wrong for a quantity. 9,000 m of one cable came in on a
   single GRN line. One outbound row part-issued 210 m of it, and the
   next twelve rows for the same code found the pool empty and filed
   as DIRECT ISSUES - rows invented with status 'out', which draw
   nothing down because they are not attached to the line.

   SO THE STOCK FIGURE IS OVERSTATED, and that is the damage. 7,630 m
   went to sites, of which only 210 came off the line; 1,370 m is
   what is physically left. The database says 8,790, because the
   7,420 m that went out as direct issues never touched it. Overstated
   by exactly the invented amount. Across the load: 818 rows matched,
   127 went direct, 9,872 units invented. Measured in the live
   database, not inferred.

   The server was never the problem. 071's wh_add_outbound_line takes
   the row FOR UPDATE and re-reads qty on every item, and wh_assert_part
   refuses a draw bigger than what is there - so two rows against one
   line were always safe to send. This was the client deciding not to
   send them.

   Anything unmatched is still filed, as the direct issue it always
   was, and the preview says how many before he commits to it. */
const impOutAvail=L=>L&&L.status==='in'&&!L.party&&!L.drum;
function impOutMatch(rows,all){
  const pool=(all||[]).filter(impOutAvail);
  /* serials are spent; quantities are drawn down */
  const spent=new Set();
  const left=new Map(pool.map(L=>[L.id,+L.qty||0]));
  return rows.map(r=>{
    const sn=String(r.sn||'').trim().toUpperCase();
    const code=String(r.code||'').trim();
    /* the date this row's note will carry. Undated rows are filed
       under today, so that is what they are measured against. */
    const asOf=impDate(r._date)||today();
    let hit=null, saw=0;
    if(sn){
      hit=pool.find(L=>!spent.has(L.id)&&outAsOf(L,asOf)
                      &&String(L.sn||'').trim().toUpperCase()===sn)||null;
      if(hit){ spent.add(hit.id); saw=+hit.qty||0; }
    } else if(code){
      hit=bestLoose(pool.filter(L=>L.code===code&&!String(L.sn||'').trim()
                                 &&outAsOf(L,asOf)
                                 &&(left.get(L.id)||0)>0), L=>left.get(L.id));
      if(hit){ saw=+left.get(hit.id)||0;
        /* what this row asks for comes off the pool whether or not the
           line can cover it. A row asking 300 of a 200 line takes the
           200, leaves nothing, and the server refuses the overdraw -
           what must not happen is the next row seeing 200 again. */
        left.set(hit.id, Math.max(0, saw-(+r.qty||0))); }
    }
    r.lineId=hit?hit.id:null;
    /* what this row actually saw on the line, after the rows before
       it had taken theirs - not the line's original quantity */
    r.stockQty=saw;
    return r;
  });
}
function impOutPayload(grp){
  const pty=impIsParty();
  return {date:grp.date||today(), time:'', project:grp.project, dest:pty?'party':'site',
    site_id:pty?'':grp.site, site_name:pty?'':(grp.siteName||siteLookup(grp.site)||''),
    party:pty?grp.party:'', purpose:pty?grp.purpose:'', party_ref:pty?grp.partyRef:'',
    requested_by:grp.requestedBy, receiver:grp.receiver, vehicle:'', driver:'',
    driver_nic:'', contact:'', issued_by:grp.issuedBy||ME(), issued_contact:'',
    items:grp.rows.map(r=>{
      /* an outbound item has no reservation field of its own, so the
         sheet's Reservation No rides in the item remarks rather than
         being read and dropped */
      const rem=[r.res?'RSV '+r.res:'',r.remarks||''].filter(Boolean).join(' · ');
      const L=r.lineId&&lById(r.lineId);
      /* a matched line goes out by its id, and only partly if less
         than what is there was asked for - the same two shapes the
         form has always sent */
      if(L) return {item_id:L.id, whole:false, cut:null, cut_end:null,
        part:(partable(L)&&+r.qty>0&&+r.qty<L.qty)?+r.qty:null,
        remarks:rem};
      return {code:r.code||'', name:r.name, cat:r.cat||'Other',
        uom:r.uom||'EA', qty:+r.qty||1, sn:r.sn||'',
        is_new:!!(r.code&&!MC.has(r.code)), read_start:null, read_end:null,
        remarks:rem};
    })};
}
function openImportOut(){ IMPO={text:'',plan:null,rows:[],groups:[],busy:false,grid:null,book:null,sheetName:'',oneDate:''}; drawImportOut(); }
function impoScan(){
  const rows=IMPO.grid||impParse(IMPO.text);
  IMPO.plan=impPlan(rows);
  IMPO.rows=IMPO.plan?impRows(IMPO.plan):[];
  impOneDate(IMPO);
  impOutMatch(IMPO.rows,lines);
  IMPO.groups=impOutGroups(IMPO.rows);
  const m=$('#impoMsg'); if(!m) return;
  if(!IMPO.rows.length){ m.textContent=IMPO.text.trim()?'Nothing in that looks like a row.':''; impoCount(); return; }
  /* to a site the server demands a site ID; to a company it demands
     the company. Same refusal, different field. */
  const noSite=IMPO.groups.filter(g=>!impOutHas(g)).length;
  const noDate=IMPO.groups.filter(g=>!g.date).length;
  m.innerHTML='<b>'+IMPO.rows.length+'</b> row'+(IMPO.rows.length===1?'':'s')
    +(IMPO.sheetName?' from sheet <b>'+esc(IMPO.sheetName)+'</b>'+impSheetPicker(IMPO,'impoScan'):'')
    +' · <b>'+IMPO.groups.length+'</b> note'+(IMPO.groups.length===1?'':'s')
    +' <span style="color:var(--dim)">(one per site, date and project)</span>'
    +' · columns read: '+esc(IMPO.plan.map.filter(Boolean).join(', '))
    +(IMPO.plan.counts?'<br><span style="color:var(--dim)">skipped '+IMPO.plan.counts+' counts row'+(IMPO.plan.counts===1?'':'s')+' under the header</span>':'')
    +(noSite?'<br><span style="color:var(--warn)"><b>'+noSite+' group'+(noSite===1?' has':'s have')+' no '+(impIsParty()?'company':'site ID')+'</b> - an outbound note '+(impIsParty()?'to a 3rd party cannot be filed without one':'to a site cannot be filed without one')+', so '+(noSite===1?'it is':'those are')+' skipped and listed at the end. Everything else is filed.</span>':'')
    +(noDate?'<br><span style="color:var(--warn)">'+noDate+' group'+(noDate===1?' has':'s have')+' no usable date - those will be filed under today</span>':'')
    +impOneDateNote(IMPO,IMPO.groups.length)
    +(()=>{ const inS=IMPO.rows.filter(r=>r.lineId).length, out=IMPO.rows.length-inS;
       return '<br><span style="color:var(--ok)">'+fmt(inS)+' row'+(inS===1?'':'s')+' matched to stock and will be taken off the shelf</span>'
         +(out?'<br><span style="color:var(--warn)">'+fmt(out)+' <b>not in stock</b> - '+(out===1?'it is':'they are')
            +' filed as a direct issue, to be received later. A row with a serial only matches that serial; cable on a drum is never matched automatically.</span>':''); })()
    +(IMPO.plan.ignored.length?'<br><span style="color:var(--bad)"><b>'+IMPO.plan.ignored.length
       +' column'+(IMPO.plan.ignored.length===1?' is':'s are')+' not recognised: '+esc(IMPO.plan.ignored.join(', '))
       +'</b><br>Rename them to match the form, or delete them from the sheet. Nothing is imported until they are gone.</span>':'');
  impoCount();
}
function impoCount(){ const b=$('#esav'); if(!b) return;
  const stop=(IMPO.plan&&IMPO.plan.ignored.length)||!IMPO.groups.some(impOutHas);
  b.disabled=!!stop||!IMPO.groups.length||IMPO.busy;
  const n=IMPO.groups.filter(impOutHas).length, skip=IMPO.groups.length-n;
  b.textContent=IMPO.busy?'Filing…':stop?'Fix the sheet first'
    :n?('File '+n+' note'+(n===1?'':'s')+(skip?' · skip '+skip:'')):'File notes'; }
function drawImportOut(){
  const pty=impIsParty();
  const html=impHeaderHint(pty?'TP':'OBN')
    +impDateBar(IMPO,'IMPO','impoScan')
    +'<div class="f"><label>Paste the Outbound sheet</label>'
    +'<textarea class="in" id="impoText" rows="7" placeholder="Paste the cells here - or choose the .xlsx below." oninput="impTyped(IMPO,this.value);impoScan()" style="font-family:\'Space Mono\';font-size:12px;resize:vertical"></textarea>'
    +'<small>or choose a file - .xlsx, .csv or .txt <input type="file" accept=".xlsx,.csv,.tsv,.txt" onchange="impoRead(this)" style="margin-left:6px"></small></div>'
    +'<p class="esub" id="impoMsg" style="margin:12px 0 0"></p>'
    +'<div id="impoLog" style="margin-top:10px;max-height:220px;overflow:auto;font-family:\'Space Mono\';font-size:11.5px"></div>';
  sheet({ title:pty?'Bring a 3rd-party sheet in':'Bring an outbound sheet in', save:'File notes',
    sub:'One note per '+(pty?'company':'site')+', date and project. These go straight into the database, not into a form - each note is filed on its own, and anything refused is listed with the reason.',
    html:html, onSave:impoApply });
  setTimeout(function(){ const t=$('#impoText'); if(t) t.focus(); },30);
}
async function impoRead(el){ return impFile(el,IMPO,'#impoMsg','#impoText',impoScan); }
/* ============ WHAT THE SHEET ASKED FOR, AND WHAT IS IN THERE ========

   "FILED 97 OF 97" IS A COUNT OF ACCEPTED CALLS, not a statement about
   quantities. A note can be accepted and still hold less than the row
   asked for, and the server is entitled to do that: a row asking 60 of
   a line holding 50 is not a part-issue - 60 is not less than 50 - so
   the whole 50 goes out and the missing 10 is never mentioned again.
   One sheet can carry a dozen of those, and in a month nobody will be
   able to say where the difference came from.

   So the notes are read back after they are filed, and the sheet is
   laid beside the database. Two statements, both arithmetic:

     EVERY ROW IS ACCOUNTED FOR. Rows in the sheet = the header, plus
     the counts rows skipped, plus the empty rows dropped, plus the
     rows that went into groups; and rows in groups = rows filed plus
     rows refused. If either sum does not balance then a row went
     somewhere nothing is counting, and that is said before anything
     else - it means the rest of the figures cannot be trusted either.

     EVERY QUANTITY SENT IS IN THE DATABASE. Per note: lines sent
     against lines held, quantity sent against quantity held. A
     difference is printed with both figures beside the note number,
     never netted off against another note that went the other way.

   IT READS THE DATABASE, NOT THE PAYLOAD IT JUST BUILT. Both importers
   already await reload() before they report, and reload() is a fresh
   whLoad() - so tickets and LQ at this point are what the server
   stored. Comparing the payload with itself would agree every time and
   prove nothing, which is the shape of every blind region this tool
   has had.

   AND IT CHANGES NOTHING. It counts, and it says. A shortfall is for
   him to look at with the note open; guessing a correction and filing
   it is how a second way in gets built. */
const impQ = n => Math.round((+n||0)*1000)/1000;
const impRowQty = g => impQ(((g&&g.rows)||[]).reduce((n,r)=>n+(+r.qty||0),0));
/* how many lines a note holds and how much is on them, straight off
   what reload() has just read. null means the note is not there at all
   - which is not the same as holding nothing, and is reported as its
   own case rather than as a quantity of zero. */
function impHeld(noteId){
  const t=tById(noteId); if(!t) return null;
  const items=t.items||[];
  let qty=0;
  /* an outbound note's items are objects carrying the line quantity;
     an inbound note's are bare item ids, and LQ is the only thing that
     knows how much of each went on the note */
  items.forEach(x=>{ if(x&&typeof x==='object'){ qty+=+x.qty||0; return; }
    qty+=+(LQ.get(noteId+'|'+x)||0); });
  return { lines:items.length, qty:impQ(qty) };
}
function impReconcile(o){
  const plan=o.plan||null, groups=o.groups||[], filed=o.filed||[], refused=o.refused||[];
  const head=plan&&plan.header?1:0, counts=(plan&&plan.counts)||0;
  const empty=(plan&&plan.empty)||0, body=plan&&plan.body?plan.body.length:0;
  const inGroups=groups.reduce((n,g)=>n+((g.rows||[]).length),0);
  const rowsFiled=filed.reduce((n,f)=>n+(((f.grp&&f.grp.rows)||[]).length),0);
  const rowsRefused=refused.reduce((n,g)=>n+((g.rows||[]).length),0);
  const sheet={ header:head, counts:counts, empty:empty, body:body, read:head+counts+body,
                inGroups:inGroups, filed:rowsFiled, refused:rowsRefused,
                rowsBalance: body===inGroups+empty,
                groupsBalance: inGroups===rowsFiled+rowsRefused };
  const notes=filed.map(f=>{
    const want={ lines:((f.grp&&f.grp.rows)||[]).length, qty:impRowQty(f.grp) };
    const got=o.held(f.note);
    return { note:f.note, date:(f.grp&&f.grp.date)||'', want:want, got:got,
             v: !got ? 'gone'
              : (got.lines!==want.lines||impQ(got.qty)!==want.qty) ? 'differs' : 'ok' };
  });
  const tot=(pick,key)=>impQ(notes.reduce((n,x)=>{ const s=pick(x); return n+((s&&+s[key])||0); },0));
  return { sheet:sheet, notes:notes,
    differs:notes.filter(n=>n.v!=='ok'),
    totals:{ wantLines:tot(n=>n.want,'lines'), wantQty:tot(n=>n.want,'qty'),
             gotLines:tot(n=>n.got,'lines'),  gotQty:tot(n=>n.got,'qty') },
    agree: sheet.rowsBalance && sheet.groupsBalance && notes.every(n=>n.v==='ok') };
}
/* the comparison as he reads it. Every figure on it comes out of
   impReconcile - nothing is worked out again here, so the report and
   the verdict cannot disagree. */
function impAuditHtml(rec){
  const s=rec.sheet, t=rec.totals, out=[];
  const row=(a,b,bad)=>'<div class="rrow"'+(bad?' style="color:var(--bad)"':'')
    +'><b>'+esc(a)+'</b><span>'+esc(b)+'</span></div>';
  /* THE BREAKDOWN ADDS UP TO THE HEADLINE, ALWAYS. Where it would not,
     the shortfall is an item of its own rather than a silence the reader
     has to find by doing the sum himself. */
  const gap=s.body-s.inGroups-s.empty;
  out.push(row(fmt(s.read)+' row'+(s.read===1?'':'s')+' read',
    [s.header?'1 header':'', s.counts?fmt(s.counts)+' counts':'',
     s.empty?fmt(s.empty)+' empty':'',
     gap>0?fmt(gap)+' unaccounted for':gap<0?fmt(-gap)+' more grouped than read':'',
     fmt(s.inGroups)+' to file'].filter(Boolean).join(' · '), gap!==0));
  if(!s.rowsBalance)
    out.push(row('the rows do not add up',
      fmt(s.body)+' under the header, but '+fmt(s.inGroups)+' grouped and '+fmt(s.empty)
      +' dropped as empty - '+fmt(Math.abs(s.body-s.inGroups-s.empty))+' unaccounted for', true));
  if(!s.groupsBalance)
    out.push(row('the groups do not add up',
      fmt(s.inGroups)+' rows grouped, but '+fmt(s.filed)+' filed and '+fmt(s.refused)+' refused', true));
  out.push(row(fmt(t.wantLines)+' lines sent, '+fmt(t.gotLines)+' stored',
    fmt(t.wantQty)+' sent, '+fmt(t.gotQty)+' stored'
    +(t.wantQty===t.gotQty?' - the same':' - a difference of '+fmt(impQ(t.gotQty-t.wantQty))),
    t.wantQty!==t.gotQty||t.wantLines!==t.gotLines));
  rec.differs.forEach(n=>out.push(row(n.note+(n.date?' · '+n.date:''),
    n.v==='gone' ? 'it was filed, and it is not in the database'
    : 'sent '+fmt(n.want.lines)+' line'+(n.want.lines===1?'':'s')+' / '+fmt(n.want.qty)
      +', holds '+fmt(n.got.lines)+' line'+(n.got.lines===1?'':'s')+' / '+fmt(n.got.qty), true)));
  return out.join('');
}
/* the sentence over the figures. A refusal and a difference are two
   different things and are said as two, because "3 refused" has always
   meant "and the rest went in as asked" - which is exactly the claim
   this comparison exists to stop making on its own. */
function impAuditSub(rec,f){
  const bits=[];
  if(f) bits.push(f+' '+(f===1?'was':'were')+' refused, and nothing about '+(f===1?'it':'them')+' has changed.');
  bits.push(rec.agree
    ? 'Everything else is in the database as the sheet had it.'
    : 'What the sheet asked for and what is in the database are not the same. The figures are below, and nothing has been corrected.');
  return bits.join(' ');
}
async function impoApply(){
  if(!IMPO||!IMPO.groups.length) throw new Error('Nothing to file yet - paste some rows first.');
  if(IMPO.plan&&IMPO.plan.ignored.length)
    throw new Error(IMPO.plan.ignored.length+' column'+(IMPO.plan.ignored.length===1?' is':'s are')
      +' not recognised: '+IMPO.plan.ignored.join(', ')+'. Rename or remove them first.');
  /* A NOTE THAT CANNOT BE FILED IS NOT A REASON TO FILE NOTHING. An
     outbound note to a site needs a site ID - wh_outbound raises "Type
     the site ID first." and that is the database's rule, not a
     politeness of this page, so it is not relaxed here. What changes
     is the blast radius: one group missing a site used to refuse the
     whole sheet, and a sheet of 843 rows is not something anyone wants
     to re-upload because four of them are short a column. The ones
     that can be filed are filed; the ones that cannot are listed
     afterwards with the reason, in the same report that already shows
     a refusal from the server. */
  const noSite=IMPO.groups.filter(g=>!impOutHas(g));
  const filing=IMPO.groups.filter(impOutHas).sort(impByDate);
  if(!filing.length) throw new Error(impIsParty()
    ? 'No group has a company. An outbound note to a 3rd party cannot be filed without one - fill the Company column in and paste again.'
    : 'No group has a site ID. An outbound note to a site cannot be filed without one - fill the Site ID column in and paste again.');
  IMPO.busy=true; impoCount();
  const log=$('#impoLog'), done=[], refused=noSite.slice();
  const failed=noSite.map(g=>({what:(g.date||'today')+' · '+(g.project||'no project')+' · '+g.rows.length+' row'+(g.rows.length===1?'':'s'),
                               why:impIsParty()
                                 ? 'no company - an outbound note to a 3rd party cannot be filed without one'
                                 : 'no site ID - an outbound note to a site cannot be filed without one'}));
  for(let i=0;i<filing.length;i++){
    const g=filing[i];
    try{ const id=await DB.whOutbound(impOutPayload(g)); done.push({note:id,grp:g}); }
    catch(e){ refused.push(g); failed.push({what:g.site+' · '+(g.date||'today')+' · '+(g.project||'no project'),
                           why:(e&&e.message)||String(e)}); }
    if(log) log.innerHTML='<div>'+done.length+' filed, '+failed.length+' refused, '
      +(filing.length-i-1)+' to go</div>'
      +failed.slice(-6).map(f=>'<div style="color:var(--bad)">'+esc(f.what)+' - '+esc(f.why)+'</div>').join('');
    /* let the browser draw between notes, so the count is a count and
       not a frozen tab */
    if(i%5===4) await new Promise(r=>setTimeout(r,0));
  }
  IMPO.busy=false;
  const plan=IMPO.plan, groups=IMPO.groups;
  const n=done.length, f=failed.length; IMPO=null;
  await reload();
  /* read back before anything is said about what was filed */
  const rec=impReconcile({plan:plan,groups:groups,filed:done,refused:refused,held:impHeld});
  if(!f&&rec.agree){ toast(n+' note'+(n===1?'':'s')+' filed'); return; }
  reportSheet('Filed '+n+' of '+(n+f),
    impAuditSub(rec,f),
    impAuditHtml(rec)
    +failed.map(k=>`<div class="rrow"><b>${esc(k.what)}</b><span>${esc(k.why)}</span></div>`).join(''));
}
/* ONE SHEET, SEVERAL NOTES. His inbound file is eleven dates across
   four warehouses - fifteen notes - and a note is one delivery from
   one warehouse on one day. Landing all 1,165 rows in one form would
   make a single note that never happened, and no form holds that
   many anyway.

   So the sheet is grouped the way the warehouse already groups: by
   date and by where it came from. One group is one note, and when
   the sheet makes exactly one group it behaves as it always did -
   the rows land in the form for him to check and save. Same
   mechanism, two outcomes, and the difference is in the data rather
   than in a setting. */
/* KEYED ON THE DATE THE NOTE WILL CARRY, not on how the cell was
   spelled. His sheet holds most dates as serial numbers and 34 as
   text, so the same day written two ways would otherwise make two
   notes - and it did: a dry run over his file produced two separate
   ACE groups that both displayed as "(no date)". A date that will
   not parse keeps its own text, so two unreadable spellings stay
   apart rather than being silently merged. */
/* A RETURN COMES BACK FROM A SITE, NOT FROM A WAREHOUSE, so it groups
   by the site it left. New stock groups by the warehouse it arrived
   from, which is what this did and still does. One switch on the form
   decides which, so the sheet does not have to carry a column saying
   what kind of note it is. */
/* WHAT THE SHEET SHOULD LOOK LIKE, SAID BEFORE HE PASTES. He has no
   sheets for the two new kinds, so rather than have him guess at
   column names and find out from a refusal, the dialog prints the
   header row it is expecting. Every name here is one impField already
   accepts, and the order is only a suggestion - the reader matches on
   the header, not on position. */
const IMP_HEADERS={
  /* 2026-12-06: the final sheet formats, as he will keep them */
  GRN:['Site ID','Site Name','Inbound Date','Vendor','Project','Received by','WH',
       'Reservation No/Box No','Material Code','Description','UOM','Qty','SN','WH location','Notes'],
  SRN:['Site ID','Site Name','Inbound Date','Vendor','Project','Returned by',
       'Material Code','Description','UOM','Qty','SN','Condition','WH location','Notes'],
  OBN:['Site ID','Site Name','Project','Requested by','Receiver','Issued By','Outbound Date',
       'Reservation No','Material Code','Description','UOM','Qty','SN','Notes'],
  /* the same sheet as to a site; a note to a company still needs the company */
  TP: ['Site ID','Site Name','Project','Requested by','Receiver','Issued By','Outbound Date',
       'Reservation No','Material Code','Description','UOM','Qty','SN','Notes']
};
function impHeaderHint(kind){
  const h=IMP_HEADERS[kind]||[];
  return '<div class="impheads"><b>The header row it expects</b>'
    + '<div>'+h.map(x=>'<span>'+esc(x)+'</span>').join('')+'</div>'
    + (kind==='TP'?'<small class="imptp">To a 3rd party, add a <b>Company</b> column too (<b>Purpose</b> and <b>Their ref</b> if you have them) - a note to a company cannot be filed without the company.</small>':'')
    + '<small>Row 1 is the header and the rows start at 3, so a totals row at 2 is skipped. '
    + 'Columns may be in any order, and any it does not know will stop the import by name '
    + 'rather than be dropped. Anything missing is left empty.</small></div>';
}
const impIsReturn=()=>!!(typeof nIn==='object'&&nIn&&nIn.type==='RT');
const impInKey=r=>impIsReturn()
  ? [impDate(r._date)||String(r._date||'').trim(), (r.site||'').toUpperCase(), r._project||''].join('|')
  : [impDate(r._date)||String(r._date||'').trim(), (r._wh||'').toUpperCase(), r._project||''].join('|');
function impInGroups(rows){
  const g=new Map();
  rows.forEach(r=>{ const k=impInKey(r);
    if(!g.has(k)) g.set(k,{key:k, date:impDate(r._date), raw:String(r._date==null?'':r._date).trim(), wh:r._wh||'',
      site:(r.site||'').toUpperCase(), siteName:r.siteName||'', removed:impDate(r._removed)||'',
      project:r._project||'', receiver:r._receiver||'', vendor:r._vendor||'', rows:[]});
    g.get(k).rows.push(r); });
  return [...g.values()];
}
function impInPayload(grp){
  const rt=impIsReturn();
  return {kind:rt?'SRN':'GRN', from_wh:(grp.wh||'').trim(), is_local:false, vendor:grp.vendor||'',
    date:grp.date||today(), project:grp.project||'', ref:'',
    removed_on:rt?(grp.removed||''):'',
    by:grp.receiver||ME(),
    items:grp.rows.map(r=>({code:r.code||'', name:r.name, cat:r.cat||'Other',
      uom:r.uom||'EA', qty:+(r.qty||1), sn:r.sn||'', bin:r.loc||'',
      remarks:r.remarks||'', reservation_no:r.res||'',
      site_id:r.site||'', site_name:r.siteName||'',
      /* a returned piece has a condition; new stock does not have one
         to give, and null is what the form sends for it */
      cond:rt?(CONDS.indexOf(r.cond)>=0?r.cond:'Good'):null,
      is_new:!!(r.code&&!MC.has(r.code)),
      /* HIS OLD ROWS HAVE NO DRUMS, and he has said so: these are
         years of history and nobody wrote down which spool a length
         came off. A cable row imports as a plain length, which the
         form has accepted since 716e084. Nothing here makes a drum. */
      source:'', pack:null, drum_name:null, drum_lower:null, drum_upper:null,
      read_start:null, read_end:null}))};
}
/* FILED IN DATE ORDER, BECAUSE THE NUMBER CARRIES THE MONTH. 076 takes
   a note's month from the note's own date and counts within it, so a
   reload of a year of history lands in the right month whatever order
   it is filed in. The SEQUENCE inside a month is still the order the
   notes are filed, and that was the order the groups happened to come
   out of the sheet - which is not date order, so TW-IBN-26-09-0001
   could end up being the later of two September notes.

   Sorting here rather than in the grouping, because the preview lists
   the groups and he reads that list against his sheet; the order he
   sees is the order they will be numbered in. A group whose date would
   not parse goes last, since it will be filed under today. */
const impByDate=(a,b)=>{ const x=a.date||'', y=b.date||'';
  if(!x!==!y) return x?-1:1; return x.localeCompare(y); };
/* filed one at a time, each its own call, so a refusal is its own and
   the rest still land - the same shape the outbound import uses */
async function impFileNotes(){
  IMP.busy=true; impCount();
  const log=$('#impLog'), done=[], failed=[], refused=[];
  const groups=IMP.groups.slice().sort(impByDate);
  for(let i=0;i<groups.length;i++){
    const g=groups[i];
    try{ const id=await DB.whInbound(impInPayload(g)); done.push({note:id,grp:g}); }
    catch(e){ refused.push(g); failed.push({what:(g.date||'no date')+' · '+(g.wh||'no warehouse')+' · '+g.rows.length+' rows',
                           why:(e&&e.message)||String(e)}); }
    if(log) log.innerHTML='<div>'+done.length+' filed, '+failed.length+' refused, '
      +(groups.length-i-1)+' to go</div>'
      +failed.slice(-6).map(f=>'<div style="color:var(--bad)">'+esc(f.what)+' - '+esc(f.why)+'</div>').join('');
    if(i%5===4) await new Promise(r=>setTimeout(r,0));
  }
  IMP.busy=false;
  const plan=IMP.plan; /* groups is already IMP.groups, sorted */
  const n=done.length, f=failed.length; IMP=null; nIn=null;
  await reload();
  /* read back before anything is said about what was filed */
  const rec=impReconcile({plan:plan,groups:groups,filed:done,refused:refused,held:impHeld});
  if(!f&&rec.agree){ toast(n+' note'+(n===1?'':'s')+' filed'); return; }
  reportSheet('Filed '+n+' of '+(n+f),
    impAuditSub(rec,f),
    impAuditHtml(rec)
    +failed.map(k=>`<div class="rrow"><b>${esc(k.what)}</b><span>${esc(k.why)}</span></div>`).join(''));
}
let IMP=null;
/* PASTE FROM EXCEL USED TO THROW THE FORM AWAY FIRST.

   The button ran newInbound() before opening the importer, because
   openImport refuses when there is no form for the rows to land in.
   But newInbound() builds a NEW STOCK form - that is the whole of what
   it does - so choosing "Return from site" and then reaching for the
   sheet put the kind quietly back to new stock, and a sheet of site
   returns imported as a delivery. He reported exactly that, and it was
   not a reading problem: impIsReturn was asking nIn.type a question
   that had already been answered for it.

   So the form is only built when there is not one already. The kind he
   picked survives, and an edit in progress is no longer discarded
   either - which the old button also did, without asking.

   AND THE DIALOG ASKS, rather than leaving him to work it out. Opening
   the importer with nothing on screen still starts on new stock, which
   was the other half of the trap: the dialog said "Bring a sheet in"
   and there was no way to say it was returns without closing it,
   switching, and coming back. The same two buttons the form carries sit
   in the dialog now and drive the same nIn.type, so the question has
   one answer rather than two places to set it.

   A FILED NOTE BEING EDITED DOES NOT OFFER THEM, for the reason the
   form already gives: a GRN that became an SRN would have to move stock
   it has already booked in. */
function importInbound(){ if(!nIn) newInbound(); setTimeout(openImport,0); }
function impKind(t){ if(!nIn||nIn.edit||nIn.type===t) return;
  nIn.type=t; keepHead(); drawInbound(); drawImport(); }
function openImport(){
  if(!nIn){ toast('Open an inbound note first.'); return; }
  IMP={ text:'', plan:null, rows:[], grid:null, book:null, sheetName:'', groups:[], busy:false, oneDate:'' };
  drawImport();
}
async function impRead(el){ return impFile(el,IMP,'#impMsg','#impText',impScan); }
function impScan(){
  const rows=IMP.grid||impParse(IMP.text);
  IMP.plan=impPlan(rows);
  IMP.rows=IMP.plan?impRows(IMP.plan):[];
  const m=$('#impMsg'); if(!m) return;
  if(!IMP.rows.length){ m.textContent=IMP.text.trim()?'Nothing in that looks like a row.':''; impCount(); return; }
  const cols=IMP.plan.map.filter(Boolean);
  impOneDate(IMP);
  const wh=impLift(IMP.rows,'_wh'), ven=impLift(IMP.rows,'_vendor');
  const dt=impLift(IMP.rows,'_date'), pj=impLift(IMP.rows,'_project'), rc=impLift(IMP.rows,'_receiver');
  IMP.lift={wh:wh.one,vendor:ven.one,date:impDate(dt.one),project:pj.one,receiver:rc.one};
  IMP.groups=impInGroups(IMP.rows);
  const notes=[];
  if(wh.one)  notes.push('from warehouse <b>'+esc(wh.one)+'</b>');
  if(ven.one) notes.push('vendor <b>'+esc(ven.one)+'</b>');
  const clash=[], split=IMP.groups.length>1;
  if(wh.many.length&&!split) clash.push('warehouse ('+esc(wh.many.join(', '))+')');
  if(ven.many.length) clash.push('vendor ('+esc(ven.many.join(', '))+')');
  m.innerHTML='<b>'+IMP.rows.length+'</b> row'+(IMP.rows.length===1?'':'s')
    +(IMP.sheetName?' from sheet <b>'+esc(IMP.sheetName)+'</b>'+impSheetPicker(IMP,'impScan'):'')
    +' · columns read: '+esc(cols.join(', '))
    +(IMP.plan.header?'':' <i>(no header row found, columns taken in form order)</i>')
    +(notes.length?'<br>will set '+notes.join(' and ')+' on the note':'')
    +(clash.length?'<br><span style="color:var(--warn)">rows disagree on '+clash.join(' and ')
       +' - these are written once per note, so none is taken; set them per item afterwards</span>':'')
    +(IMP.groups.length>1?'<br><b>'+IMP.groups.length+' notes</b> <span style="color:var(--dim)">- one per date and warehouse, filed straight into the database rather than into this form</span>'
       +'<div style="margin-top:8px;max-height:200px;overflow:auto;font-family:Space Mono;font-size:11.5px;border-top:1px solid var(--line)">'
       +IMP.groups.map(g=>'<div style="display:flex;gap:10px;padding:3px 0;border-bottom:1px solid var(--line)">'
         +'<span style="min-width:92px">'+esc(g.date||(g.raw?g.raw+' ?':'no date'))+'</span>'
         +'<span style="flex:1">'+esc(g.wh||'no warehouse')+'</span>'
         +'<b>'+fmt(g.rows.length)+'</b></div>').join('')+'</div>':'')
    +impOneDateNote(IMP,IMP.groups.length)
    +impOddDates()
    +(IMP.rows.filter(r=>r.namedFromCode).length?'<br><span style="color:var(--warn)">'
       +IMP.rows.filter(r=>r.namedFromCode).length+' row'+(IMP.rows.filter(r=>r.namedFromCode).length===1?' has':'s have')
       +' no description - the code stands in as the name, and they will be waiting on New materials to be named properly</span>':'')
    +(IMP.plan.counts?'<br><span style="color:var(--dim)">skipped '+IMP.plan.counts+' counts row'+(IMP.plan.counts===1?'':'s')+' under the header</span>':'')
    +(IMP.plan.empty?'<br><span style="color:var(--dim)">skipped '+fmt(IMP.plan.empty)+' empty row'+(IMP.plan.empty===1?'':'s')+' - no name, no code, nothing to file</span>':'')
    /* NOT "ignored" ANY MORE. A column this does not know used to be
       listed and then dropped, which is the quiet failure the whole
       importer exists to avoid - his WH column went in silently for
       weeks. An unknown header now stops the import and says which,
       so the sheet gets fixed instead of the data. */
    +(IMP.plan.ignored.length?'<br><span style="color:var(--bad)"><b>'+IMP.plan.ignored.length
       +' column'+(IMP.plan.ignored.length===1?' is':'s are')+' not recognised: '+esc(IMP.plan.ignored.join(', '))
       +'</b><br>Rename them to match the form, or delete them from the sheet. Nothing is imported until they are gone - a column that is not read would arrive as blanks.</span>':'');
  impCount();
}
/* A workbook with one sheet says which it read and nothing more. One
   with several lets him choose, because "it picked the right sheet"
   is not something he should have to take on trust. */
function impSheetPicker(st,rescan){
  if(!st.book||st.book.sheets.length<2) return '';
  return ' <select class="in" style="width:auto;display:inline-block;padding:2px 6px;font-size:11.5px"'
    +' onchange="impUseSheet(this.value,'+(rescan==='impoScan'?'IMPO':'IMP')+','+rescan+')">'
    +st.book.sheets.map(s=>'<option'+(s.name===st.sheetName?' selected':'')+'>'+esc(s.name)+'</option>').join('')
    +'</select>';
}
/* what sits in the date column that is not a date, named and counted */
function impOddDates(){
  const odd=new Map();
  (IMP.rows||[]).forEach(r=>{ const v=String(r._date==null?'':r._date).trim();
    if(v&&!impDate(v)) odd.set(v,(odd.get(v)||0)+1); });
  if(!odd.size) return '';
  const tot=[...odd.values()].reduce((a,b)=>a+b,0);
  return '<br><span style="color:var(--warn)">the date column does not hold a date on '
    +fmt(tot)+' row'+(tot===1?'':'s')+': '
    +[...odd].slice(0,4).map(([v,n])=>'<b>'+esc(v)+'</b> ×'+fmt(n)).join(', ')
    +(odd.size>4?' and '+fmt(odd.size-4)+' more':'')
    +' - they are grouped on their own and dated today. Fix the sheet if that is wrong.</span>';
}
function impCount(){ const b=$('#esav'); if(!b) return;
  const stop=IMP.plan&&IMP.plan.ignored.length;
  const many=(IMP.groups||[]).length>1;
  b.disabled=!!stop||!IMP.rows.length||!!IMP.busy;
  b.textContent=IMP.busy?'Filing…'
    :stop?('Fix '+IMP.plan.ignored.length+' column'+(IMP.plan.ignored.length===1?'':'s')+' first')
    :!IMP.rows.length?'Add rows'
    :many?('File '+IMP.groups.length+' notes')
    :('Add '+IMP.rows.length+' row'+(IMP.rows.length===1?'':'s')); }
function drawImport(){
  const rt=impIsReturn();
  const html=(nIn&&!nIn.edit
      ? '<div class="f"><label>What this sheet holds</label><div class="seg">'
        +'<button class="'+(rt?'':'on')+'" onclick="impKind(\'IN\')">New stock</button>'
        +'<button class="'+(rt?'on':'')+'" onclick="impKind(\'RT\')">Return from site</button>'
        +'</div></div>'
      : '')
    +impHeaderHint(rt?'SRN':'GRN')
    +impDateBar(IMP,'IMP','impScan')
    +'<div class="f"><label>Paste from Excel</label>'
    +'<textarea class="in" id="impText" rows="7" placeholder="Paste the cells here - or choose the .xlsx below." oninput="impTyped(IMP,this.value);impScan()" style="font-family:\'Space Mono\';font-size:12px;resize:vertical">'+esc((IMP&&IMP.text)||'')+'</textarea>'
    +'<small>or choose a file - .xlsx, .csv or .txt <input type="file" accept=".xlsx,.csv,.tsv,.txt" onchange="impRead(this)" style="margin-left:6px"></small></div>'
    +'<p class="esub" id="impMsg" style="margin:12px 0 0"></p>'
    +'<div id="impLog" style="margin-top:10px;max-height:220px;overflow:auto;font-family:\'Space Mono\';font-size:11.5px"></div>';
  sheet({ title:rt?'Bring a sheet of site returns in':'Bring a sheet in', save:'Add rows',
    sub:(rt
      ? 'Returns from site. One note per date and site - each row says which site it came back from, and its condition. '
      : 'New stock. One note per date and warehouse. ')
      +'A single note lands in the form to be checked; several are filed straight into the database, each on its own, and anything refused is listed with the reason.',
    html:html, onSave:impApply });
  /* and the count under it has to be recomputed, since the sheet was
     rebuilt from scratch - IMP still holds the rows, the markup does not */
  if(IMP&&(IMP.text||IMP.grid)) impScan();
  setTimeout(function(){ const t=$('#impText'); if(t) t.focus(); },30);
}
async function impApply(){
  if(!IMP||!IMP.rows.length) throw new Error('Nothing to add yet - paste some rows first.');
  if((IMP.groups||[]).length>1) return impFileNotes();
  if(IMP.plan&&IMP.plan.ignored.length)
    throw new Error(IMP.plan.ignored.length+' column'+(IMP.plan.ignored.length===1?' is':'s are')
      +' not recognised: '+IMP.plan.ignored.join(', ')+'. Rename or remove them - importing would put blanks where they should be.');
  if(IMP.lift){ if(IMP.lift.wh&&!nIn.wh) nIn.wh=IMP.lift.wh;
                if(IMP.lift.vendor&&!nIn.vendor) nIn.vendor=IMP.lift.vendor;
                /* the same rule as warehouse and vendor: one value for
                   the whole sheet or none, because these are written
                   once per note and guessing which of three dates 300
                   rows belong to is not this tool's job */
                if(IMP.lift.date&&!nIn.date) nIn.date=IMP.lift.date;
                if(IMP.lift.receiver&&!nIn.by) nIn.by=IMP.lift.receiver;
                if(IMP.lift.project) nIn.project=nIn.project||IMP.lift.project; }
  IMP.rows.forEach(r=>{ delete r._wh; delete r._vendor; delete r._date; delete r._project; delete r._receiver; delete r._requestedBy; delete r._issuedBy; });
  const blank=nIn.rows.filter(r=>Object.keys(r).length===0).length;
  nIn.rows=nIn.rows.filter(r=>Object.keys(r).length>0).concat(IMP.rows);
  const n=IMP.rows.length; IMP=null;
  toast(n+' row'+(n===1?'':'s')+' added'+(blank?' · the blank row was replaced':''));
  drawInbound();
}

/* ---- material coming back -------------------------------------------

   FILED AGAINST THE NOTE THAT SENT IT. The form is opened from an
   outbound note and lists that note's own lines, so the link back to the
   OBN is made by where you are standing rather than by matching a serial
   afterwards. There is nothing to get wrong.

   WHAT THE SERVER DOES WITH IT, so the form can be read honestly:
   returning all of a line flips that row back into stock - the same row,
   not a second one. Returning part of it splits the row. Returning a
   length that was cut off a drum books a loose Cable piece, because the
   drum is physically shorter for ever and cannot be un-cut. The form
   says which of the three a line will take.

   A line already fully returned is shown and disabled rather than
   hidden, because "where did the other six go" is a question the note
   should answer on its face. */
/* Only the top level: line_id, qty, cond, bin and remarks live inside
   items[] and are read as it->>'...', not p->>'...'. */
const WH_SENDS_wh_return={obn:1,date:1,by:1,ref:1,items:1};
let RTN=null;
/* How much of each outbound line has already come back. Summed from
   wh_lines.returns_line when the page loads, the same way the server
   works it out, rather than kept as a second copy on the item. */
function returnableLines(t){
  return (t.items||[]).map(x=>{
    const L=lById(x.lineId); if(!L) return null;
    const back=RET.get(x.lid)||0;
    return { lid:x.lid, L, sent:+x.qty, back, left:+x.qty-back, cut:x.cut };
  }).filter(Boolean);
}
function openReturn(id){
  const t=tById(id); if(!t) return;
  const rows=returnableLines(t);
  if(!rows.length){ toast('This note has no lines to return.'); return; }
  RTN={ obn:id, date:today(), by:ME(), ref:'', rows:rows.map(r=>({...r, take:'', cond:'Good', bin:'', remarks:''})) };
  drawReturn();
}
/* What a line will DO depends on how much is typed into it, so the hint
   changes as it is typed. It is updated in place - rebuilding the sheet,
   or even the table body, would destroy the box being typed into. */
function rtnShape(i){
  const r=RTN.rows[i]; if(!r) return '';
  if(r.cut) return 'books in as a loose Cable piece - the drum stays short';
  if(+r.take>0&&+r.take<r.left) return 'splits the row · '+fmt(r.left-(+r.take))+' stays out';
  return 'flips the row back into stock';
}
function rtnHint(i){ const e=$('#rsh'+i); if(e) e.textContent=rtnShape(i); }
function drawReturn(){
  const t=tById(RTN.obn);
  const body=RTN.rows.map((r,i)=>{
    const what=r.L.sn||(r.cut?`${r.L.drum?r.L.drum.name:r.L.name} · cut ${r.cut.to}→${r.cut.from} m`:r.L.name);
    if(r.left<=0) return `<tr class="done"><td>${esc(what)}</td><td class="num">${fmt(r.sent)}</td><td colspan="4">all of it is already back</td></tr>`;
    return `<tr><td>${esc(what)}<small id="rsh${i}">${esc(rtnShape(i))}</small></td>
      <td class="num">${fmt(r.left)}</td>
      <td><input class="in mono" style="width:84px" value="${esc(r.take)}" placeholder="${fmt(r.left)}" oninput="RTN.rows[${i}].take=this.value;rtnHint(${i})"></td>
      <td><select class="in" onchange="RTN.rows[${i}].cond=this.value">${['Good','Faulty','Scrap'].map(c=>`<option${r.cond===c?' selected':''}>${c}</option>`).join('')}</select></td>
      <td><input class="in mono" style="width:110px" value="${esc(r.bin)}" placeholder="where it goes" oninput="RTN.rows[${i}].bin=this.value"></td>
      <td><input class="in" value="${esc(r.remarks)}" oninput="RTN.rows[${i}].remarks=this.value"></td></tr>`;
  }).join('');
  const html=`<div class="egrid" style="grid-template-columns:1fr 1fr">
      <div class="f"><label>Returned on</label><input class="in mono" type="date" value="${RTN.date}" oninput="RTN.date=this.value"></div>
      <div class="f"><label>Returned by</label><input class="in" value="${esc(RTN.by)}" oninput="RTN.by=this.value"></div>
      <div class="f"><label>Paper note no · optional</label><input class="in mono" value="${esc(RTN.ref)}" oninput="RTN.ref=this.value"></div>
    </div>
    <table class="rtbl"><thead><tr><th>What went out</th><th class="num">Still out</th><th>Coming back</th><th>Condition</th><th>WH location</th><th>Remarks</th></tr></thead><tbody>${body}</tbody></table>`;
  sheet({ title:'Return against '+RTN.obn,
    sub:'Leave a quantity empty to leave that line where it is. '+(t&&t.site?('It came back from '+t.site+'. '):'')+'The drum is never un-cut: a returned length books in as its own Cable piece.',
    html, save:'Book the return in', onSave:saveReturn });
}
async function saveReturn(){
  const items=RTN.rows.filter(r=>r.left>0&&+r.take>0)
    .map(r=>({line_id:r.lid, qty:+r.take, cond:r.cond, bin:r.bin, remarks:r.remarks}));
  if(!items.length) throw new Error('Put a quantity against at least one line.');
  const over=RTN.rows.find(r=>+r.take>r.left);
  if(over) throw new Error('Only '+fmt(over.left)+' of that line is still out.');
  const p={obn:RTN.obn, date:RTN.date, by:RTN.by, ref:RTN.ref, items};
  const id=await DB.whReturn(whOnly(WH_SENDS_wh_return,p,'wh_return'));
  toast(id+' booked in · '+items.length+' line'+(items.length===1?'':'s')+' back');
  RTN=null;
}

/* ---- taking several off at once -------------------------------------

   Loading a real warehouse by hand means typing things twice, and one
   row at a time is not a tool for cleaning that up.

   ONE RPC PER ROW, ON PURPOSE, AND THE REFUSALS ARE REPORTED PER ROW.
   wh_delete_item refuses by name - it went out on OBN-26-0004, its drum
   has been cut, it is on two other notes - and every one of those is a
   fact about one item. A single batch call would have to either roll the
   whole lot back because of one bad row, or drop the reasons on the
   floor. So each row is attempted on its own, the ones that went are
   counted, and the ones that would not are listed with exactly what the
   server said about each. A batch that is half refused is not a failure;
   it is the answer.

   The selection is kept by id, so filtering or searching the table does
   not quietly lose or widen it, and anything that no longer exists after
   a reload drops out of it.

   Owner only, because wh_delete_item is is_owner(). */
/* NOTES SELECTED FOR DELETION, which is a different question from the
   items selected in Inventory and so a different set. Owner only, the
   same as deleting one: wh_delete_note refuses anyone else, and
   offering a checkbox that cannot be acted on is worse than offering
   none. Each note is still deleted by wh_delete_note, one call each -
   so a note that cannot go (a return stands against it, a drum cannot
   take its metres back) is refused on its own and the rest still go,
   exactly as removing them one at a time would behave. */
let tkSel=new Set();
function tkTick(id,on){ on?tkSel.add(id):tkSel.delete(id); tkMark(id,on); drawTkBar(); }
/* A TICKED NOTE HAS TO LOOK TICKED. The class was already written on render, and nothing styled it
   or put it on when the box was clicked - so a selection was a 13px box at the left of a 358px row
   and the only count was in a bar that scrolls away. */
function tkMark(id,on){ const b=document.querySelector('.tsel-box[data-id="'+id+'"]');
  const tic=b&&b.closest('.tic'); if(tic) tic.classList.toggle('sel',!!on); }
const tkShownIds = kind => [...document.querySelectorAll('#'+(kind==='DN'?'iList':'rList')+' .tsel-box')]
  .map(b=>b.getAttribute('data-id'));
function tkClear(){ tkSel.clear(); renderRList(); renderIList(); }
/* SELECT ALL, WHERE A SELECTION STARTS. The bar holding Clear and Delete only appears once something
   is ticked, so it could never hold the control that ticks the first one. This sits with the filters
   instead and takes WHAT IS SHOWN, not everything: a filter or a search is how he narrows to the set
   he means, and a Select all that ignored it would be a different and much worse button. */
function tkAllShown(kind,on){
  document.querySelectorAll('#'+(kind==='DN'?'iList':'rList')+' .tsel-box').forEach(b=>{
    const id=b.getAttribute('data-id'); on?tkSel.add(id):tkSel.delete(id); b.checked=on;
    const tic=b.closest('.tic'); if(tic) tic.classList.toggle('sel',on); });
  drawTkBar();
}
/* half-ticked when some of what is shown is on, so the box says which of the three states it is in */
function drawTkSa(){
  for(const [sa,kind] of [['rSa','IN'],['iSa','DN']]){
    const row=$('#'+sa); if(!row) continue;
    const shown=tkShownIds(kind), n=shown.filter(id=>tkSel.has(id)).length;
    row.hidden=!(OWNER()&&shown.length);
    if(row.hidden) continue;
    const box=$('#'+sa+'Box'); if(!box) continue;
    box.checked=n>0&&n===shown.length;
    box.indeterminate=n>0&&n<shown.length;
    $('#'+sa+'L').textContent=n?`${n} of ${shown.length} selected`:`Select all ${shown.length}`;
  }
}
const tkBox=t=>OWNER()
  ? `<input type="checkbox" class="tickbox tsel-box" data-id="${esc(t.id)}"${tkSel.has(t.id)?' checked':''} onclick="event.stopPropagation()" onchange="tkTick('${esc(t.id)}',this.checked)" title="Select for deletion">`
  : '';
function drawTkBar(){
  for(const [id,kind] of [['rSel','IN'],['iSel','DN']]){
    const bar=$('#'+id); if(!bar) continue;
    const mine=[...tkSel].filter(x=>{const t=tById(x);return t&&(kind==='DN'?t.type==='DN':t.type!=='DN')});
    bar.hidden=!(mine.length&&OWNER());
    if(bar.hidden) continue;
    bar.innerHTML=`<b>${mine.length}</b> note${mine.length===1?'':'s'} selected<div class="sp"></div>`
      +`<button class="btn sm" onclick="tkClear()">Clear</button>`
      +`<button class="btn sm danger" onclick="deleteSelectedNotes('${kind}')">Delete ${mine.length} note${mine.length===1?'':'s'}</button>`;
  }
  drawTkSa();
}
/* one call per note, so each refusal is its own and the rest still go */
async function deleteSelectedNotes(kind){
  const ids=[...tkSel].filter(x=>{const t=tById(x);return t&&(kind==='DN'?t.type==='DN':t.type!=='DN')});
  if(!ids.length) return;
  const ok=await window.Ask.twice([
    { title:'Delete '+ids.length+' note'+(ids.length===1?'':'s')+'?',
      body:'Each note is deleted on its own and puts its stock back as it goes. Anything that cannot go - a note with a return against it, a drum that cannot take its metres back - is refused and left exactly as it is, and the rest still go.',
      no:'Cancel', yes:'Continue' },
    { title:'Delete '+ids.length+' for good?',
      body:'This cannot be undone from here. You will get a list of anything that would not go, and why.',
      no:'No, keep them', yes:'Delete them' }
  ]);
  if(!ok) return;
  const gone=[], kept=[];
  for(const id of ids){
    try{ await DB.whDeleteNote(id); gone.push(id); }
    catch(e){ kept.push({what:id, why:(e&&e.message)||String(e)}); }
  }
  tkSel.clear(); rSel=null; iSel=null; await reload();
  if(!kept.length){ toast(gone.length+' note'+(gone.length===1?'':'s')+' deleted'); return; }
  /* the report the item removal already uses, rather than a second
     one that would say the same thing differently */
  reportSheet('Deleted '+gone.length+' of '+ids.length,
    kept.length+' '+(kept.length===1?'was':'were')+' refused, and nothing about '+(kept.length===1?'it':'them')+' has changed.',
    kept.map(k=>`<div class="rrow"><b>${esc(k.what)}</b><span>${esc(k.why)}</span></div>`).join(''));
}
let selIds=new Set();
function selSync(){ const live=new Set(lines.map(L=>L.id));
  for(const id of [...selIds]) if(!live.has(id)) selIds.delete(id); }
function invTick(id,on){ on?selIds.add(id):selIds.delete(id); drawSelBar();
  const tr=document.querySelector('#tbl tr[data-row="'+id+'"]'); if(tr) tr.classList.toggle('sel',!!on); }
function selClear(){ selIds.clear(); renderInv(); }
function selAllShown(on){
  document.querySelectorAll('#tbl tbody input.tickbox').forEach(b=>{ b.checked=on;
    const id=+b.getAttribute('data-id'); on?selIds.add(id):selIds.delete(id);
    const tr=b.closest('tr'); if(tr) tr.classList.toggle('sel',on); });
  drawSelBar();
}
function drawSelBar(){
  const bar=$('#selBar'); if(!bar) return;
  const n=selIds.size;
  bar.hidden=!(n&&invMode==='lines'&&OWNER());
  if(bar.hidden) return;
  const direct=[...selIds].map(lById).filter(L=>L&&(L.source==='pending'||L.source==='direct'));
  bar.innerHTML=`<b>${n}</b> row${n===1?'':'s'} selected<div class="sp"></div>`
    +(direct.length?`<button class="btn sm" onclick="reconcileSelected(false)" title="Mark as chased up and accounted for">✓ Reconcile ${direct.length}</button>`
       +(direct.some(L=>L.reconciled)?`<button class="btn sm" onclick="reconcileSelected(true)">Undo</button>`:''):'')
    +`<button class="btn sm" onclick="selClear()">Clear</button>`
    +`<button class="btn sm danger" onclick="removeSelected()">Remove ${n} item${n===1?'':'s'}</button>`;
}
const tickBox=L=>OWNER()&&invMode==='lines'
  ? `<input type="checkbox" class="tickbox" data-id="${L.id}"${selIds.has(L.id)?' checked':''} onchange="invTick(${L.id},this.checked)" title="Select for removal">`
  : '';
/* PUTTING THE FLAG DOWN. A flag that can only be raised is not a
   flag, it is an accusation - his own spreadsheet has 62 rows in that
   column and no way to tick one off either. */
async function reconcileSelected(undo){
  const ids=[...selIds].map(lById).filter(L=>L&&(L.source==='pending'||L.source==='direct')).map(L=>L.id);
  if(!ids.length) return;
  try{ const r=await DB.whMarkReconciled(whOnly(WH_SENDS_wh_mark_reconciled,{ids,undo:!!undo},'wh_mark_reconciled'));
    const n=(r&&r.rows)||ids.length;
    toast(n+' row'+(n===1?'':'s')+(undo?' put back on the list':' reconciled'));
    selIds.clear(); await reload();
  }catch(e){ toast(e.message); }
}
async function removeSelected(){
  const ids=[...selIds]; if(!ids.length) return;
  const label=id=>{ const L=lById(id); return L?(L.sn||(L.drum&&L.drum.name)||L.code||L.name):('item '+id); };
  const ok=await window.Ask.twice([
    { title:'Remove '+ids.length+' item'+(ids.length===1?'':'s')+'?',
      body:'Each one is tried on its own. Anything that has gone out, or whose drum has been cut, is refused and left exactly as it is - the rest still go.',
      no:'Cancel', yes:'Continue' },
    { title:'Remove '+ids.length+' for good?',
      body:'This cannot be undone from here. You will get a list of anything that would not go, and why.',
      no:'No, keep them', yes:'Remove them' }
  ]);
  if(!ok) return;
  const gone=[], kept=[];
  for(const id of ids){
    const what=label(id);
    try{ await DB.whDeleteItem(id); gone.push(what); }
    catch(e){ kept.push({what, why:(e&&e.message)||String(e)}); }
  }
  selIds.clear();
  await reload();
  if(!kept.length){ toast(gone.length+' removed'); return; }
  reportSheet('Removed '+gone.length+' of '+ids.length,
    kept.length+' '+(kept.length===1?'was':'were')+' refused, and nothing about '+(kept.length===1?'it':'them')+' has changed.',
    kept.map(k=>`<div class="rrow"><b>${esc(k.what)}</b><span>${esc(k.why)}</span></div>`).join(''));
}
/* THE SAME BOX, WITH ARBITRARY CONTENT AND ONE ACTION. editSheet draws a
   form from a field list and reportSheet draws a read-only list; the
   return form is neither - it is a small grid whose rows redraw as they
   are typed into. Rather than a third copy of the overlay, this takes the
   html and a save handler. onSave throwing keeps the sheet open and shows
   the message, exactly as the edit sheet does, so a refusal from the
   server is read where it happened. */
function sheet(o){
  const had=!!$('#esh');
  closeSheet();
  const d=document.createElement('div'); d.id='esh'; d.className='esh';
  d.innerHTML=`<div class="ebox wide" role="dialog" aria-modal="true" aria-label="${esc(o.title)}">
    <h3>${esc(o.title)}</h3>${o.sub?`<p class="esub">${esc(o.sub)}</p>`:''}
    ${o.html}
    <p class="eerr" id="eerr" hidden></p>
    <div class="erow"><button class="btn sm" id="ecan">Cancel</button><div class="sp"></div>
      <button class="btn pri sm" id="esav">${esc(o.save||'Save')}</button></div></div>`;
  document.body.appendChild(d);
  const say=m=>{ const e=$('#eerr'); e.textContent=m||''; e.hidden=!m; };
  $('#ecan').onclick=closeSheet;
  d.onclick=ev=>{ if(ev.target===d) closeSheet(); };
  ESC_H=ev=>{ if(ev.key==='Escape') closeSheet(); };
  document.addEventListener('keydown',ESC_H);
  $('#esav').onclick=async()=>{
    const b=$('#esav'); b.disabled=true; say('');
    try{ await o.onSave(); closeSheet(); await reload(); }
    catch(e){ say(e.message||String(e)); b.disabled=false; }
  };
  return had;
}

/* The same box as the edit sheet, with a list instead of a form. */
function reportSheet(title,sub,html){
  closeSheet();
  const d=document.createElement('div'); d.id='esh'; d.className='esh';
  d.innerHTML=`<div class="ebox" role="dialog" aria-modal="true" aria-label="${esc(title)}">
    <h3>${esc(title)}</h3><p class="esub">${esc(sub)}</p><div class="rlist">${html}</div>
    <div class="erow"><div class="sp"></div><button class="btn pri sm" id="ecan">Close</button></div></div>`;
  document.body.appendChild(d);
  $('#ecan').onclick=closeSheet;
  d.onclick=ev=>{ if(ev.target===d) closeSheet(); };
  ESC_H=ev=>{ if(ev.key==='Escape') closeSheet(); };
  document.addEventListener('keydown',ESC_H);
}

/* ---- deleting ------------------------------------------------------

   A note is not a record of itself, it is the reason the stock moved, so
   deleting one UNDOES it: everything it sent comes back, every drum cut
   is given back, and anything that only existed because of the note goes
   with it. The server does all of that and the delete in one transaction
   - half an undo would be worse than none - and refuses by name when it
   cannot, so the reason is on screen rather than in a log.

   The note NUMBER is not given back. OBN-26-1117 is spent whether or not
   the note survives, the same as a spoiled page in the paper book. Two
   notes with one number is the thing worth avoiding; a gap is not. */
async function delNote(id){
  const t=(tickets||[]).find(x=>x.id===id);
  const n=t?t.items.length:0;
  const back=t&&t.kind==='OBN'
    ? 'Everything on it comes back into stock, and any drum cut is given back.'
    : 'The items it booked in are removed. If any of them has already gone out, nothing is deleted and it will say which.';
  const ok=await window.Ask.twice([
    { title:'Delete '+id+'?', body:back, no:'Cancel', yes:'Continue' },
    { title:'Delete '+id+' for good?',
      body:(n?n+(n===1?' line goes':' lines go')+' with it. ':'')+'The note number is not re-used.',
      no:'No, keep it', yes:'Delete it' }
  ]);
  if(!ok) return;
  try{
    const r=await DB.whDeleteNote(id);
    const bits=[];
    if(r&&r.restored) bits.push(r.restored+' back in stock');
    if(r&&r.drums) bits.push(r.drums+' drum'+(r.drums===1?'':'s')+' restored');
    if(r&&r.removed) bits.push(r.removed+' removed');
    toast(id+' deleted'+(bits.length?' · '+bits.join(' · '):''));
    await reload();
  }catch(e){ toast(e.message||String(e)); }
}

/* One thing on its own - a row typed twice, a dummy that should not be
   there. The server refuses anything that has moved, and says where it
   went, because the right answer then is to delete that note instead. */
async function delItem(id,label){
  const ok=await window.Ask.twice([
    { title:'Delete '+(label||'this item')+'?', body:'It leaves the warehouse list. If it has already gone out, nothing is deleted and it will say where it went.', no:'Cancel', yes:'Continue' },
    { title:'Delete '+(label||'this item')+' for good?', body:'This cannot be undone from here.', no:'No, keep it', yes:'Delete it' }
  ]);
  if(!ok) return;
  try{ await DB.whDeleteItem(id); toast('Deleted'); await reload(); }
  catch(e){ toast(e.message||String(e)); }
}

/* ---- one line off a note ------------------------------------------

   Deleting the whole note is the wrong size of tool when one row of five
   is wrong. This takes that row off and undoes exactly that row: the item
   comes back into stock, or its drum cut is given back, or - if it only
   ever existed as part of this note - it goes with the line.

   The last line is refused by the server: a note with no lines is not a
   note, it is a number with a date on it, and deleting the note is what
   that actually means. */
function rowDel(t,itemId,label){
  const lid=LID.get(t.id+'|'+itemId);
  if(!lid||!OWNER()) return '';
  return `<button class="rdel" title="Take this line off ${esc(t.id)}" onclick="delLine('${esc(t.id)}',${lid},'${esc(String(label)).replace(/'/g,"&#39;")}')">✕</button>`;
}
async function delLine(noteId,lineId,label){
  const ok=await window.Ask.twice([
    { title:'Take '+label+' off '+noteId+'?',
      body:'Only this line. Whatever it moved is put back - into stock, or onto its drum - and the rest of the note is untouched.',
      no:'Cancel', yes:'Continue' },
    { title:'Remove '+label+'?', body:'The other lines stay. This cannot be undone from here.',
      no:'No, keep it', yes:'Remove it' }
  ]);
  if(!ok) return;
  try{ const r=await DB.whDeleteLine(lineId); toast((r&&r.what?r.what:label)+' removed from '+noteId); await reload(); }
  catch(e){ toast(e.message||String(e)); }
}

/* ================================================================ motion
   Approved 30 Nov 2026 ("soft ripple" + the main site's tab bubble).

   THE BUBBLE. navBub() is the site nav's own: measured off the tab, placed
   without a transition the first time (or it would fly in from the left on
   every load), re-placed when the window, the fonts or the theme change.

   THE SOFT RIPPLE. When a tab opens, the sheet's tiles - number tiles,
   panel headings, cards, list items, table rows - grow in out of a light
   blur, outward from the tab that was clicked, nearest first. 640ms each,
   spread over ~520ms, eased with no overshoot. Only tiles on screen take
   part (at most 60), so a long table costs nothing. Nothing here changes what go() does - it wraps it. */
(function(){
  const reduce=matchMedia('(prefers-reduced-motion: reduce)').matches;
  let bub=null, cur=(document.querySelector('.tab.on')||{dataset:{v:'ov'}}).dataset.v;
  function navBub(instant){
    const nav=document.querySelector('.tabs'), on=document.querySelector('.tab.on'); if(!nav||!on) return;
    if(!bub){ bub=document.createElement('span'); bub.className='tab-bub'; bub.setAttribute('aria-hidden','true'); nav.prepend(bub); }
    const first=instant||!bub.classList.contains('on');
    if(first) bub.style.transition='none';
    bub.style.width=on.offsetWidth+'px'; bub.style.height=on.offsetHeight+'px'; bub.style.top=on.offsetTop+'px';
    bub.style.transform='translateX('+on.offsetLeft+'px)'; bub.classList.add('on');
    if(first){ bub.offsetWidth; bub.style.transition=''; }
  }
  function tiles(view){
    const sel='.kpi, .pt, .drum, .tic, .gl > .h, .gl .tw tbody tr, .gl .rows tbody tr, .li, .box, .gl > .ff';
    const vh=innerHeight;
    return [...view.querySelectorAll(sel)].filter(e=>{ if(!e.offsetParent) return false; const r=e.getBoundingClientRect(); return r.bottom>0&&r.top<vh+40; })
      .map(e=>({e,r:e.getBoundingClientRect()})).slice(0,60);
  }
  function ripple(view,fromTab){
    if(reduce||!view) return;
    const T=tiles(view); if(!T.length) return;
    const t=(fromTab||document.querySelector('.tab.on')).getBoundingClientRect(), cx=t.left+t.width/2, cy=t.top+t.height/2;
    const dist=x=>Math.hypot(x.r.left+x.r.width/2-cx,(x.r.top+x.r.height/2-cy)*1.15), max=Math.max(...T.map(dist))||1;
    view.querySelectorAll('.gl').forEach(p=>{ if(p.offsetParent) p.animate([{opacity:0},{opacity:1}],{duration:420,easing:'ease-out',fill:'backwards'}); });
    T.forEach(x=>{ x.e.style.willChange='transform,opacity';
      const a=x.e.animate([{opacity:0,transform:'scale(.97)',filter:'blur(3px)'},{opacity:1,transform:'none',filter:'blur(0)'}],
        {duration:640,delay:Math.pow(dist(x)/max,.85)*520,easing:'cubic-bezier(.22,.61,.36,1)',fill:'backwards'});
      a.onfinish=a.oncancel=()=>{ x.e.style.willChange=''; }; });
  }
  const base=go;
  go=function(v){
    const same=v===cur, tab=document.querySelector('.tab[data-v="'+v+'"]');
    if(same||reduce){ base(v); cur=v; navBub(false); return; }
    /* switched at once - openTicket() and friends draw into the pane right
       after go() returns - and the ripple starts on the next frame, so it
       measures what they drew */
    base(v); navBub(false); cur=v;
    requestAnimationFrame(()=>ripple(document.getElementById('v-'+v),tab));
  };
  addEventListener('resize',()=>navBub(true));
  if(document.fonts&&document.fonts.ready) document.fonts.ready.then(()=>navBub(true));
  new MutationObserver(()=>setTimeout(()=>navBub(true),30)).observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});
  /* first paint: place the bubble, and let the overview ripple in once it has its numbers */
  navBub(true);
  let done=false; const first=()=>{ if(done) return; done=true; navBub(true); ripple(document.querySelector('.view.on'),document.querySelector('.tab.on')); };
  const wait=setInterval(()=>{ const v=document.querySelector('#v-ov .kpi .v'); if(v&&v.textContent.trim()&&!document.querySelector('.loading:not([hidden])')){ clearInterval(wait); first(); } },60);
  setTimeout(()=>{ clearInterval(wait); first(); },4000);
})();

/* ================================================================ round 2
   Approved 30 Nov 2026:
   · the water drop behind the selected note (Inbound, Outbound) and the
     selected material, the same drop as the tab bar;
   · every dropdown on the page in dark glass;
   · ⚙ Settings, a sidebar of the pick lists - removing a value lives
     here now, not at the bottom of every dropdown;
   · Materials: every code in the warehouse, edited in a split view. */

/* ---------- 1. the water drop on the lists ----------
   One drop per list, behind the .tic that is .on. The lists are redrawn
   with innerHTML on every change, which throws the drop away with them,
   so where it last stood is kept per list and the new one starts there.
   It glides: 420ms, and it does not overshoot. */
const DROP_LISTS=['rList','iList','nmList'];
const dropLast={};
function dropPlace(id){
  const list=document.getElementById(id); if(!list||!list.offsetParent) return;
  const on=list.querySelector('.tic.on');
  let b=list.querySelector(':scope > .ldrop');
  if(!on){ if(b) b.remove(); dropLast[id]=null; return; }
  if(!b){ b=document.createElement('span'); b.className='ldrop'; b.setAttribute('aria-hidden','true'); list.prepend(b); }
  const to={x:on.offsetLeft,y:on.offsetTop,w:on.offsetWidth,h:on.offsetHeight};
  const from=dropLast[id], same=from&&from.y===to.y&&from.h===to.h&&from.w===to.w;
  dropLast[id]=to;
  const at=p=>({transform:`translate(${p.x}px,${p.y}px)`,width:p.w+'px',height:p.h+'px'});
  Object.assign(b.style,at(to));
  /* keep the chosen one in sight inside its own list (never the page) */
  if(to.y<list.scrollTop) list.scrollTo({top:to.y-8,behavior:'smooth'}); else if(to.y+to.h>list.scrollTop+list.clientHeight) list.scrollTo({top:to.y+to.h-list.clientHeight+8,behavior:'smooth'});
  if(!from||same||matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  /* Smooth glide, approved 30 Nov 2026: it slides to the newly chosen
     row and stops softly. Neither coefficient is above 1, so there is
     no overshoot - unlike the tab bubble, which is meant to have one. */
  b.animate([at(from),at(to)],{duration:420,easing:'cubic-bezier(.22,.8,.24,1)'});
}
DROP_LISTS.forEach(id=>{ const el=document.getElementById(id); if(!el) return;
  new MutationObserver(()=>requestAnimationFrame(()=>dropPlace(id))).observe(el,{childList:true});
  el.addEventListener('click',()=>requestAnimationFrame(()=>dropPlace(id))); });
addEventListener('resize',()=>DROP_LISTS.forEach(id=>{ dropLast[id]=null; dropPlace(id); }));
document.querySelectorAll('.tab').forEach(t=>t.addEventListener('click',()=>setTimeout(()=>DROP_LISTS.forEach(id=>{ dropLast[id]=null; dropPlace(id); }),20)));

/* ---------- 2. every dropdown in dark glass ----------
   The <select> stays - hidden - so every value, every onchange and the
   "+ New …" listener work exactly as before. A button shows its value,
   and a dark-glass menu is drawn from its options. Picking sets
   select.value and fires input + change, which is what the browser
   does. Selects drawn later (rows, panes) are found by an observer. */
const GS=new Set();
function gsLabel(s){ const o=s.options[s.selectedIndex]; return o?o.text:''; }
function gsSync(s){ const b=s._gs; if(!b) return;
  const o=s.options[s.selectedIndex], empty=!o||(o.value===''&&/…|\.\.\./.test(o.text));
  const t=empty?(o?o.text:'Pick…'):o.text;
  if(b._t!==t+'|'+empty){ b._t=t+'|'+empty; b.querySelector('.gv').textContent=t; b.classList.toggle('ph',empty); }
  b.disabled=s.disabled; }
function gsEnhance(s){
  if(s._gs||s.multiple||s.closest('#printArea')||s.dataset.native!=null) return;
  const b=document.createElement('button'); b.type='button';
  b.className='gsb '+s.className; b.style.cssText=s.style.cssText; b.title=s.title||'';
  b.innerHTML='<span class="gv"></span><span class="gcv"></span>';
  s.after(b); s.classList.add('gs-hid'); s._gs=b; b._s=s; GS.add(s); gsSync(s);
  b.onclick=e=>{ e.preventDefault(); e.stopPropagation(); gsOpen(s); };
  b.onkeydown=e=>{ if(['Enter',' ','ArrowDown','ArrowUp'].includes(e.key)){ e.preventDefault(); gsOpen(s); } };
}
let GM=null;
function gsClose(){ if(!GM) return; GM.el.remove(); GM.s._gs&&GM.s._gs.classList.remove('open'); const b=GM.s._gs; GM=null; if(b) b.focus({preventScroll:true}); }
function gsOpen(s,q){
  if(GM&&GM.s===s&&q==null){ gsClose(); return; }
  if(GM&&GM.s!==s) gsClose();
  const b=s._gs; let el=GM&&GM.el;
  if(!el){ el=document.createElement('div'); el.className='gmenu'; el.setAttribute('role','listbox'); document.body.appendChild(el); GM={el,s,kb:-1}; b.classList.add('open'); }
  const opts=[...s.options].map((o,i)=>({i,v:o.value,t:o.text,sel:i===s.selectedIndex,dis:o.disabled,
    grp:o.parentNode.tagName==='OPTGROUP'?o.parentNode.label:''}));
  const adds=opts.filter(o=>isNewOpt(o.v)), dels=opts.filter(o=>isDelOpt(o.v));
  let items=opts.filter(o=>!isNewOpt(o.v)&&!isDelOpt(o.v));
  const long=items.length>9, ql=(q||'').toLowerCase();
  if(ql) items=items.filter(o=>o.t.toLowerCase().includes(ql));
  const kind=(adds[0]||dels[0])&&(adds[0]||dels[0]).v.slice(5);
  let g='';
  el.innerHTML=(long?`<div class="gsrch"><input class="gq" placeholder="Search…" value="${esc(q||'')}"></div>`:'')
    +items.map((o,n)=>{ const head=o.grp&&o.grp!==g?(g=o.grp,`<div class="gh">${esc(o.grp)}</div>`):'';
      return head+`<div class="go${o.sel?' sel':''}${o.v===''&&/…|\.\.\./.test(o.t)?' none':''}${o.dis?' dis':''}" data-i="${o.i}" role="option">${esc(o.t)}</div>`; }).join('')
    +(items.length?'':'<div class="go dis">No match</div>')
    +(adds.length||kind?'<div class="gsep"></div>':'')
    +adds.map(o=>`<div class="go add" data-i="${o.i}">${esc(o.t)}</div>`).join('')
    +(kind?`<div class="go set" data-set="${esc(kind)}">⚙ Remove or tidy in Settings</div>`:'');
  const r=b.getBoundingClientRect();
  el.style.minWidth=Math.max(r.width,190)+'px'; el.style.left=Math.min(r.left,innerWidth-Math.max(r.width,190)-10)+'px';
  const h=Math.min(el.scrollHeight,360), below=innerHeight-r.bottom-12;
  el.style.top=(below<h&&r.top>below?r.top-h-8:r.bottom+8)+'px';
  el.querySelectorAll('.go[data-i]').forEach(d=>d.onmousedown=e=>{ e.preventDefault(); gsPick(s,+d.dataset.i); });
  el.querySelectorAll('.go[data-set]').forEach(d=>d.onmousedown=e=>{ e.preventDefault(); gsClose(); setKind=d.dataset.set; go('set'); renderSet(); });
  const sel=el.querySelector('.go.sel'); if(sel&&q==null){ const t=sel.offsetTop-el.clientHeight/2+sel.offsetHeight/2; el.scrollTop=Math.max(0,t); }
  GM.kb=[...el.querySelectorAll('.go[data-i]')].findIndex(x=>x.classList.contains('sel'));
  const qi=el.querySelector('.gq');
  if(qi){ qi.oninput=()=>gsOpen(s,qi.value); qi.onkeydown=gsKey; if(q!=null||long) setTimeout(()=>{ qi.focus({preventScroll:true}); qi.setSelectionRange(qi.value.length,qi.value.length); },0); }
  else setTimeout(()=>el.focus&&el.focus({preventScroll:true}),0);
  el.tabIndex=-1; el.onkeydown=gsKey;
}
function gsPick(s,i){ if(s.options[i].disabled) return; s.selectedIndex=i; gsClose(); gsSync(s);
  s.dispatchEvent(new Event('input',{bubbles:true})); s.dispatchEvent(new Event('change',{bubbles:true})); }
function gsKey(e){ if(!GM) return; const rows=[...GM.el.querySelectorAll('.go[data-i]:not(.dis)')];
  if(e.key==='Escape'){ e.preventDefault(); gsClose(); return; }
  if(e.key==='ArrowDown'||e.key==='ArrowUp'){ e.preventDefault(); GM.kb=Math.max(0,Math.min(rows.length-1,GM.kb+(e.key==='ArrowDown'?1:-1)));
    rows.forEach((r,n)=>r.classList.toggle('kb',n===GM.kb)); gsSee(rows[GM.kb]); return; }
  if(e.key==='Enter'){ e.preventDefault(); const r=rows[GM.kb]||rows[0]; if(r) gsPick(GM.s,+r.dataset.i); return; }
  if(e.key.length===1&&!e.target.classList.contains('gq')){ const n=rows.findIndex(r=>r.textContent.toLowerCase().startsWith(e.key.toLowerCase()));
    if(n>=0){ GM.kb=n; rows.forEach((r,m)=>r.classList.toggle('kb',m===n)); gsSee(rows[n]); } } }
function gsSee(r){ if(!r||!GM) return; const m=GM.el; if(r.offsetTop<m.scrollTop+40) m.scrollTop=r.offsetTop-40; else if(r.offsetTop+r.offsetHeight>m.scrollTop+m.clientHeight) m.scrollTop=r.offsetTop+r.offsetHeight-m.clientHeight+6; }
document.addEventListener('mousedown',e=>{ if(GM&&!GM.el.contains(e.target)&&e.target!==GM.s._gs&&!GM.s._gs.contains(e.target)) gsClose(); },true);
addEventListener('resize',gsClose);
document.addEventListener('scroll',e=>{ if(GM&&!GM.el.contains(e.target)) gsClose(); },true);
document.querySelectorAll('select').forEach(gsEnhance);
new MutationObserver(ms=>{ ms.forEach(m=>m.addedNodes.forEach(n=>{ if(n.nodeType!==1) return;
  if(n.tagName==='SELECT') gsEnhance(n); else n.querySelectorAll&&n.querySelectorAll('select').forEach(gsEnhance); })); })
  .observe(document.body,{childList:true,subtree:true});
/* code sets .value directly in places (fillSelects, resets) - keep the buttons honest */
setInterval(()=>{ GS.forEach(s=>{ if(!s.isConnected){ GS.delete(s); return; } gsSync(s); }); },250);

/* ---------- 3. ⚙ Settings ---------- */
const SET_KINDS=[['project','Projects',`<svg viewBox="0 0 24 24"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>`],['vendor','Vendors',`<svg viewBox="0 0 24 24"><path d="M4 21V5a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v16M15 10h4a1 1 0 0 1 1 1v10M8 8h3M8 12h3M8 16h3M3 21h18"/></svg>`],['source','Warehouses',`<svg viewBox="0 0 24 24"><path d="M3 21V9l9-5 9 5v12M7 21v-8h10v8M7 17h10"/></svg>`],['party','3rd parties',`<svg viewBox="0 0 24 24"><circle cx="8" cy="8" r="3"/><circle cx="16" cy="9" r="2.5"/><path d="M2.5 19c.6-3 2.8-5 5.5-5s4.9 2 5.5 5M13.5 15.2c.8-.7 1.6-1 2.5-1 2.2 0 4 1.7 4.5 4.3"/></svg>`],['location','Bin locations',`<svg viewBox="0 0 24 24"><path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/></svg>`],['purpose','Purposes',`<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4"/><circle cx="12" cy="12" r="1"/></svg>`]];
let setKind='project';
function lookUse(kind,v){
  const L=lines.filter(x=>kind==='project'?x.project===v:kind==='vendor'?x.vendor===v:kind==='source'?x.fromWh===v:kind==='party'?x.party===v:kind==='location'?x.loc===v:false).length;
  const T=tickets.filter(t=>kind==='project'?t.project===v:kind==='party'?t.party===v:kind==='purpose'?t.purpose===v:false).length;
  return {L,T}; }
function renderSet(){
  const side=$('#setSide'), body=$('#setBody'); if(!side) return;
  side.innerHTML=SET_KINDS.map(([k,n,i])=>`<button class="${k===setKind?'on':''}" onclick="setKind='${k}';renderSet()"><span class="ico">${i}</span>${n}<span class="n">${lookList(k).length}</span></button>`).join('');
  const [k,n,i]=SET_KINDS.find(x=>x[0]===setKind), label=LOOKLABEL[k]||k;
  body.innerHTML=`<div class="h"><span class="ico">${i}</span><h3>${n}</h3><span class="k">shown in every ${esc(label)} dropdown</span></div>
   <div class="pbody"><div class="setlist">${lookList(k).map(v=>{ const u=lookUse(k,v);
     return `<div class="li"><span class="nm">${esc(v)}</span><span class="u">${u.L||u.T?[u.T?u.T+' note'+(u.T===1?'':'s'):'',u.L?u.L+' item'+(u.L===1?'':'s'):''].filter(Boolean).join(' · '):'not used yet'}</span>
       ${OWNER()?`<button class="btn sm" onclick="setEdit('${k}',this.dataset.v,this)" data-v="${esc(v)}">Edit</button>`
         +`<button class="btn sm danger" onclick="setRemove('${k}',this.dataset.v,this)" data-v="${esc(v)}">Remove</button>`:''}</div>`; }).join('')
     ||`<div class="li" style="color:var(--soft)">Nothing in this list yet.</div>`}
     <div class="li add"><input class="in" id="setNew" placeholder="Add a new ${esc(label)}…" onkeydown="if(event.key==='Enter')setAdd()"><button class="btn sm pri" onclick="setAdd()">Add</button></div></div>
     <div class="lkmsg" id="setMsg"></div>
     <div class="setnote">A ${esc(label)} that notes still use can't be removed - the database says which, here. Edit renames it instead, and moves every note and item that reads it. Adding works from any dropdown too (+ New ${esc(label)}…).</div></div>`;
}
async function setAdd(){ const i=$('#setNew'), v=i.value.trim(); if(!v) return;
  const r=await lookAdd(setKind,v); if(!r.ok){ $('#setMsg').textContent=r.why; return; }
  if(setKind==='project') fillSelects(); toast(r.added?'"'+v+'" added':'"'+v+'" is already there'); renderSet(); }
async function setRemove(kind,v,btn){ btn.disabled=true;
  try{ await DB.whDeleteLookup(whOnly(WH_SENDS_wh_delete_lookup,{kind,name:v},'wh_delete_lookup'));
    const i=LOOK[kind].indexOf(v); if(i>=0) LOOK[kind].splice(i,1);
    if(kind==='project') fillSelects(); toast('"'+v+'" taken off the '+(LOOKLABEL[kind]||kind)+' list'); renderSet(); }
  catch(e){ btn.disabled=false; $('#setMsg').textContent=e.message; } }

/* EDIT IS THE ONE THE LIST ACTUALLY NEEDED.

   074 gave the lists a delete, and a delete refuses a value anything
   is still using. A misspelling is almost always already in use -
   that is how it gets noticed - so the one case the delete was built
   for is the one case it cannot help with. "Tooway Pahse 2" is not a
   different project; it is the right project spelled wrong, and the
   notes filed under it belong to the right one.

   078 moves the notes and items with the name, in one transaction,
   and returns how many moved. The page reports that number rather
   than saying "renamed", because the number is the part he cannot
   see and the part that tells him it worked.

   RENAMING ONTO A NAME ALREADY ON THE LIST IS A MERGE and is allowed
   - that is the second half of the same problem - so it is confirmed
   first, naming both sides and how many records it will move. Only
   the capitals changing is not a merge and is not asked about. */
function setEdit(kind,v,btn){
  const row=btn.closest('.li'); if(!row||row.querySelector('.lkedit')) return;
  const label=LOOKLABEL[kind]||kind;
  const box=document.createElement('div');
  box.className='lkedit';
  box.innerHTML='<input class="in" value="'+esc(v)+'">'
    +'<button class="btn sm pri" data-go="1" type="button">Save</button>'
    +'<button class="btn sm" data-x="1" type="button">Cancel</button>';
  row.appendChild(box);
  const inp=box.querySelector('input');
  inp.focus(); inp.select();
  const close=()=>{ box.remove(); };
  const go=async()=>{
    const w=inp.value.trim();
    const msg=$('#setMsg'); if(msg) msg.textContent='';
    if(!w){ if(msg) msg.textContent='Give it a name.'; return; }
    if(w===v){ close(); return; }
    /* a merge changes more than a spelling, so it is asked about */
    const clash=lookList(kind).find(x=>x!==v&&x.toLowerCase()===w.toLowerCase());
    if(clash){
      const u=lookUse(kind,v);
      const n=(u.T||0)+(u.L||0);
      if(!confirm('"'+w+'" is already on the '+label+' list.\n\n'
        +'Renaming "'+v+'" onto it merges the two'
        +(n?' and moves '+n+' record'+(n===1?'':'s')+' across':'')+'.\n\n'
        +'There is no undo for this.')) return;
    }
    box.querySelectorAll('button').forEach(b=>b.disabled=true);
    try{
      const r=await DB.whRenameLookup(whOnly(WH_SENDS_wh_rename_lookup,{kind,from:v,to:w},'wh_rename_lookup'));
      await reload();
      toast(r&&r.merged
        ? '"'+v+'" merged into "'+w+'" \u00b7 '+((r&&r.moved)||0)+' record'+(((r&&r.moved)||0)===1?'':'s')+' moved'
        : '"'+v+'" is now "'+w+'" \u00b7 '+((r&&r.moved)||0)+' record'+(((r&&r.moved)||0)===1?'':'s')+' moved');
      renderSet();
    }catch(e){
      box.querySelectorAll('button').forEach(b=>b.disabled=false);
      const m=$('#setMsg'); if(m) m.textContent=e.message;
    }
  };
  box.onclick=ev=>{ const b=ev.target.closest('button'); if(!b) return; ev.preventDefault();
    if(b.dataset.x) return close(); if(b.dataset.go) return go(); };
  inp.onkeydown=ev=>{ if(ev.key==='Enter'){ ev.preventDefault(); go(); }
                      if(ev.key==='Escape'){ ev.preventDefault(); close(); } };
}

/* ---------- 4. Materials: every code, edited in a split view ---------- */
let nmSel=null, nmF='', nmQ='';
/* the Overview tile's way in: Materials, showing only the codes that
   are not in Material Codes */
function showNewMaterials(){
  if(!newMats.size) return;
  nmF='new'; nmQ=''; nmSel=null;
  const q=$('#nmQ'); if(q) q.value='';
  go('nm');
  document.querySelectorAll('#nmF button').forEach(b=>b.classList.toggle('on',b.dataset.f==='new'));
  renderNm();
}
function matRows(){
  const S=stock(), by=new Map();
  lines.forEach(L=>{ if(!L.code) return; let m=by.get(L.code);
    if(!m){ const k=lookup(L.code); m={code:L.code,name:(k&&k.name)||L.name,cats:new Map(),isNew:newMats.has(L.code),rows:0,notes:new Set(),projects:new Set(),first:L.inDate||''}; by.set(L.code,m); }
    m.rows++; m.cats.set(L.cat,(m.cats.get(L.cat)||0)+1); if(L.inTicket) m.notes.add(L.inTicket); if(L.outTicket) m.notes.add(L.outTicket);
    if(L.project) m.projects.add(L.project); if(L.inDate&&(!m.first||L.inDate<m.first)) m.first=L.inDate; });
  return [...by.values()].map(m=>{ m.cat=[...m.cats.entries()].sort((a,b)=>b[1]-a[1])[0][0]; m.on=(S.get(m.code)||{left:0}).left; return m; })
    .sort((a,b)=>(b.isNew-a.isNew)||a.code.localeCompare(b.code));
}
function renderNm(){
  const all=matRows(), q=nmQ.toLowerCase();
  const shown=all.filter(m=>(!nmF||m.isNew)&&(!q||(m.code+' '+m.name).toLowerCase().includes(q)));
  if(!nmSel||!all.find(m=>m.code===nmSel)) nmSel=(shown[0]||all[0]||{}).code||null;
  $('#nNew').textContent=newMats.size;
  const list=$('#nmList'); if(!list) return;
  list.innerHTML=shown.map(m=>`<div class="tic ${m.code===nmSel?'on':''}" onclick="nmSel='${esc(m.code)}';renderNm()"><div class="a"><span class="tk">${esc(m.code)}</span>${m.isNew?'<span class="newtag">NEW</span>':''}<span class="d">${fmt(m.on)}</span></div><div class="b">${esc(m.name)}</div><div class="c">${esc(m.cat)} · ${m.rows} row${m.rows===1?'':'s'}</div></div>`).join('')
    ||'<div class="empty" style="padding:16px;color:var(--soft)">No material matches.</div>';
  $('#nmCount').textContent=all.length+' code'+(all.length===1?'':'s')+(newMats.size?' · '+newMats.size+' new':'');
  const m=all.find(x=>x.code===nmSel), P=$('#nmPane');
  if(!m){ P.innerHTML='<div class="h"><h3>Materials</h3></div><div class="pbody" style="color:var(--soft)">Nothing in the warehouse yet.</div>'; return; }
  const mixed=m.cats.size>1;
  P.innerHTML=`<div class="h"><span class="tk" style="font-size:14px">${esc(m.code)}</span><h3>Edit material</h3>${m.isNew?'<span class="newtag">NEW</span>':''}<div class="sp"></div>
     ${m.isNew&&OWNER()?`<button class="btn sm" onclick="addMC('${esc(m.code)}')">Add to Material Codes</button>`:''}<button class="btn sm pri" onclick="nmSave()">Save</button></div>
   <div class="pbody"><div class="fh three">
     <div class="f"><label>Material code</label><input class="in mono" id="nmCode" value="${esc(m.code)}"><small>empty it to take the code off every row</small></div>
     <div class="f"><label>Material name</label><input class="in" id="nmName" value="${esc(m.name)}"${m.isNew?'':' readonly'}>${m.isNew?'':'<small>Material Codes owns this name - correct it there</small>'}</div>
     <div class="f"><label>Category</label><select class="in" id="nmCat">${CATS.map(c=>`<option ${m.cat===c?'selected':''}>${c}</option>`).join('')}</select>${mixed?`<small style="color:var(--warn)">${m.cats.size} different on ${m.rows} rows - saving sets all</small>`:''}</div></div>
     <div class="nmstats">${[['On hand',fmt(m.on)],['Rows',m.rows],['Notes',m.notes.size],['Projects',[...m.projects].join(', ')||'—'],['First received',m.first?dshort(m.first):'—']].map(([a,b])=>`<div class="box"><div class="k">${a}</div><div class="v">${esc(String(b))}</div></div>`).join('')}</div>
     <div class="box nmwarn">Saving changes <b>every row carrying ${esc(m.code)}</b> - ${m.rows} row${m.rows===1?'':'s'} on ${m.notes.size} note${m.notes.size===1?'':'s'}. A new code moves them all to it.${m.isNew?'':
       (OWNER()
         ? ' Material Codes has it as <b>'+esc(shortCat((MC.get(m.code)||{}).cat||''))+'</b>; changing the category here corrects the catalogue too.'
         : ' Material Codes has it as <b>'+esc(shortCat((MC.get(m.code)||{}).cat||''))+'</b>, and only the owner can change that - your correction reaches the warehouse rows only.')}</div></div>`;
}
async function nmSave(){
  const code=nmSel, m=matRows().find(x=>x.code===code); if(!m) return;
  const nc=$('#nmCode').value.trim(), nn=($('#nmName').value||'').trim(), cat=$('#nmCat').value;
  /* THE CATALOGUE OWNS THE NAME. wh_fix_code replaces whatever name is
     sent with materials.descr whenever the code is in Material Codes, so
     a name call for one of those codes is a round trip whose answer is
     discarded - and the toast afterwards still said it saved, with a row
     count, which is the page claiming something that did not happen. The
     field is read-only for those codes and no call is made for it. */
  const inCat=!m.isNew;
  const ch=[], did=[];
  if(!inCat&&nn&&nn!==m.name){ ch.push({name:nn}); did.push('renamed'); }
  if(cat&&(cat!==m.cat||m.cats.size>1)){ ch.push({cat});
    did.push(m.cats.size>1?('category set on all '+m.rows):'category'); }
  /* empty is only ever a clearing when there was something to clear, and
     075 wants that said out loud rather than read off a blank */
  /* a code that is going somewhere else is not a code whose catalogue
     row we should be retyping - the rows are leaving it */
  let nc0moved=false;
  if(!nc&&code){ ch.push({clear_code:true}); did.push('code cleared'); nc0moved=true; }
  else if(nc&&nc!==code){ ch.push({new_code:nc}); did.push('moved to '+nc); nc0moved=true; }
  if(!ch.length){ toast(inCat&&nn&&nn!==m.name
      ? 'Material Codes owns that name - nothing else changed'
      : 'Nothing changed'); return; }
  try{ let rows=m.rows;
    for(const c of ch){ const p=Object.assign({code},c); if(c.cat) p.type=TYPE_OF[c.cat]||c.cat;
      const r=await DB.whFixCode(whOnly(WH_SENDS_wh_fix_code,p,'wh_fix_code'));
      if(r&&typeof r.rows==='number') rows=r.rows; }
    /* THE CATALOGUE HAD NO WAY TO BE CORRECTED. wh_fix_code deliberately
       does not touch materials - the catalogue should not be rewritten
       from a correction screen - and materials_touch is a trigger, so
       nothing in the database could change a type. The result was that
       a code typed PWR when it is a fibre stayed PWR for ever, and
       correcting the category here fixed the warehouse rows while the
       catalogue went on disagreeing with them.

       The Material Codes page already writes this table straight
       through PostgREST under RLS - materials_write is is_owner() - so
       no migration is needed, only the same write from here, owner
       only. The warehouse rows are corrected by wh_fix_code above, as
       they always were; this is the other half, not a second
       mechanism.

       The description is sent back unchanged. This corrects a type, and
       a screen that quietly rewrote the catalogue's wording while doing
       it would be the thing 072 refused to become. */
    const catChange=ch.find(c=>c.cat);
    if(catChange&&inCat&&!nc0moved){
      if(OWNER()){
        try{ const t=TYPE_OF[catChange.cat]||catChange.cat;
          await DB.whAddMaterial(code,(MC.get(code)||{}).name||m.name,t);
          MC.set(code,Object.assign({},MC.get(code)||{},{code,type:t,cat:t}));
          did.push('Material Codes retyped'); }
        catch(e){ did.push('warehouse rows only - Material Codes refused: '+(e.message||e)); }
      } else did.push('warehouse rows only - Material Codes needs the owner');
    }
    /* follow the code wherever it went, including nowhere */
    nmSel=!nc&&code?null:(nc&&nc!==code?nc:code);
    toast(code+' · '+did.join(' · ')+' · '+fmt(rows)+' row'+(rows===1?'':'s'));
    await reload(); }
  catch(e){ toast(e.message); }
}
(()=>{ const q=$('#nmQ'); if(q) q.oninput=()=>{ nmQ=q.value; renderNm(); };
  document.querySelectorAll('#nmF button').forEach(b=>b.onclick=()=>{ nmF=b.dataset.f; document.querySelectorAll('#nmF button').forEach(x=>x.classList.toggle('on',x===b)); renderNm(); }); })();
const _renderAll=renderAll; renderAll=function(){ _renderAll(); renderSet(); };
renderSet();

/* ---------- the loading screen (30 Nov 2026) ----------
   The GRN counter on the conveyor ticks while the data is on its way;
   loadingDone() fades the screen out instead of snapping it off. */
const ldTick=setInterval(()=>{ const c=document.getElementById('ldCount'); if(!c){ clearInterval(ldTick); return; }
  const n=(+(c.dataset.n||0)+1)%40; c.dataset.n=n; c.textContent='GRN · '+n+' item'+(n===1?'':'s'); },900);
/* THE WAY IN (23 Dec 2026). When the data is in, the scan succeeds - the pallet held up at the scanner, the light green, "ready", the floor line run full - then the scene lifts away and the page
   rises in behind it, the header and the Overview's tiles one after another - the tab bar stays still, as the
   motion test asks. About 0.9 s in all. */
window.__ldT0=window.__ldT0||performance.now();
function loadingDone(){ const el=$('#loading'); if(!el||el.hidden) return; clearInterval(ldTick);
  if(matchMedia('(prefers-reduced-motion: reduce)').matches){ el.hidden=true; return; }
  /* the forklift has to have arrived and lifted, and the beam to have swept at least once, before the scan can
     succeed - data that comes back sooner waits for it (1.6 s from the page starting) */
  const wait=Math.max(0,1600-(performance.now()-(window.__ldT0||0)));
  if(wait){ setTimeout(()=>loadingFinish(el),wait); return; }
  loadingFinish(el); }
function loadingFinish(el){
  const root=document.documentElement;
  el.classList.add('done');
  setTimeout(()=>{ el.classList.add('gone'); root.classList.add('wh-enter'); },400);
  setTimeout(()=>{ el.hidden=true; el.classList.remove('gone','done'); },800);
  setTimeout(()=>root.classList.remove('wh-enter'),1500); }

/* ---------- the water drop on the segment switches (1 Dec 2026) ----------
   Every .seg gets one glass drop behind its .on button, gliding like the
   list drop. Segs drawn later are picked up by the observer; a seg that is
   redrawn starts its drop in place. */
function segPlace(seg,instant){
  if(!seg.offsetParent) return;
  const on=seg.querySelector(':scope > button.on');
  let d=seg.querySelector(':scope > .sdrop');
  if(!on){ if(d) d.remove(); if(seg.classList.contains('has-drop')) seg.classList.remove('has-drop'); return; }
  if(!d){ d=document.createElement('span'); d.className='sdrop'; d.setAttribute('aria-hidden','true'); seg.prepend(d); instant=true; }
  if(!seg.classList.contains('has-drop')) seg.classList.add('has-drop');
  const to={x:on.offsetLeft,y:on.offsetTop,w:on.offsetWidth,h:on.offsetHeight}, from=seg._drop;
  seg._drop=to;
  const at=p=>({transform:`translate(${p.x}px,${p.y}px)`,width:p.w+'px',height:p.h+'px'});
  Object.assign(d.style,at(to));
  d.style.borderRadius=getComputedStyle(on).borderRadius;
  if(instant||!from||(from.x===to.x&&from.w===to.w)||matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  d.animate([at(from),at(to)],{duration:420,easing:'cubic-bezier(.22,.8,.24,1)'});
}
function segAll(instant){ document.querySelectorAll('.seg').forEach(s=>segPlace(s,instant)); }
new MutationObserver(ms=>{ const hit=new Set(); ms.forEach(m=>{ if(m.type==='attributes'&&!(m.target.tagName==='BUTTON'&&m.target.parentNode&&m.target.parentNode.classList.contains('seg'))) return; const s=m.target.closest&&m.target.closest('.seg'); if(s) hit.add(s);
    if(m.type==='childList') m.addedNodes.forEach(n=>{ if(n.nodeType===1){ if(n.classList.contains('seg')) hit.add(n); n.querySelectorAll&&n.querySelectorAll('.seg').forEach(x=>hit.add(x)); } }); });
  requestAnimationFrame(()=>hit.forEach(s=>segPlace(s))); })
  .observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['class']});
addEventListener('resize',()=>segAll(true));
document.querySelectorAll('.tab').forEach(t=>t.addEventListener('click',()=>setTimeout(()=>segAll(true),30)));
if(document.fonts&&document.fonts.ready) document.fonts.ready.then(()=>segAll(true));
segAll(true);

/* ---------- section colours (6 Dec 2026) ----------
   html[data-view] follows the open tab so CSS can colour by section,
   and each tab gets a small line icon and a dot (shown per option). */
(function(){
  const IC={ov:'<path d="M4 13h6V4H4zM14 20h6v-9h-6zM4 20h6v-3H4zM14 7h6V4h-6z"/>',
    inv:'<path d="M3 8l9-5 9 5v8l-9 5-9-5z"/><path d="M3 8l9 5 9-5M12 13v8"/>',
    rcv:'<path d="M12 3v12M7 10l5 5 5-5"/><path d="M4 17v3h16v-3"/>',
    iss:'<path d="M12 21V9M7 14l5-5 5 5"/><path d="M4 7V4h16v3"/>',
    drm:'<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="2.5"/><path d="M12 4v5.5M12 14.5V20"/>',
    nm:'<path d="M4 7h16M4 12h16M4 17h10"/><circle cx="19" cy="17" r="2"/>',
    set:'<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1"/>'};
  document.querySelectorAll('.tab[data-v]').forEach(t=>{ const v=t.dataset.v; if(t.querySelector('.ti')) return;
    if(v==='set') t.firstChild&&t.firstChild.nodeType===3&&(t.firstChild.textContent=t.firstChild.textContent.replace('⚙','').trimStart());
    t.insertAdjacentHTML('afterbegin','<span class="td" aria-hidden="true"></span><span class="ti" aria-hidden="true"><svg viewBox="0 0 24 24">'+(IC[v]||'')+'</svg></span>'); });
  const setV=v=>{ document.documentElement.dataset.view=v; };
  const t0=document.querySelector('.tab.on'); setV(t0?t0.dataset.v:'ov');
  const base=go; go=function(v){ setV(v); return base.apply(this,arguments); };
  setTimeout(()=>dispatchEvent(new Event('resize')),60);
  if(document.fonts&&document.fonts.ready) document.fonts.ready.then(()=>dispatchEvent(new Event('resize')));
})();

/* ================================================================ 6 Dec 2026
   · every dashboard item opens what it shows
   · a clear (×) button in every search box
   · the row you searched for is highlighted and scrolled into view */

/* ---------- dashboard: everything clickable ---------- */
function openStock(code,pinFilter){
  go('inv'); setInvMode('stock');
  setSeg('#fSt','all'); fSt='all'; setSeg('#fPin',pinFilter||'0'); fPin=pinFilter||'0';
  const q=$('#q'); if(q){ q.value=code||''; q.dispatchEvent(new Event('input',{bubbles:true})); }
  HQ=code||''; renderInv(); requestAnimationFrame(()=>markHits());
}
(function(){
  const K=[...document.querySelectorAll('.kpis .kpi')];
  const act=[()=>openStock('', '0'),
    ()=>{ go('inv'); setInvMode('lines'); setSeg('#fSt','out'); fSt='out'; setSeg('#fPin','0'); fPin='0'; const q=$('#q'); if(q) q.value=''; renderInv(); },
    ()=>go('rcv'), ()=>go('drm'), ()=>openStock('','s')];
  K.forEach((k,i)=>{ if(!act[i]||k.onclick) return; k.classList.add('act','go'); k.tabIndex=0; k.setAttribute('role','button');
    k.addEventListener('click',act[i]); k.addEventListener('keydown',e=>{ if(e.key==='Enter'||e.key===' '){ e.preventDefault(); act[i](); } }); });
  const pg=$('#pgrid');
  if(pg) pg.addEventListener('click',e=>{ if(e.target.closest('.unpin')) return; const t=e.target.closest('.pt'); if(!t) return;
    const cd=t.querySelector('.cd'); const code=cd?cd.textContent.trim().split(/\s/)[0]:''; if(code) openStock(code); });
  const sl=$('#shList');
  if(sl) sl.addEventListener('click',e=>{ const li=e.target.closest('.li'); if(!li) return; const sp=li.querySelector('.t span');
    const code=sp?sp.textContent.trim().split(/\s/)[0]:''; if(code) openStock(code,'0'); });
})();

/* ---------- a clear button in every search box ---------- */
const QX_SEL='#gq,#q,#rq,#iq,#nmQ,#pq';
function qxAdd(inp){
  if(inp._qx) return; inp._qx=1;
  const w=document.createElement('span'); w.className='qx-w';
  const cs=inp.getAttribute('style')||''; const wm=cs.match(/width:\s*[^;]+/); if(wm&&!/100%/.test(wm[0])){ w.style.width=wm[0].split(':')[1].trim(); w.style.display='inline-block'; }
  inp.parentNode.insertBefore(w,inp); w.appendChild(inp); inp.style.width='100%';
  const b=document.createElement('button'); b.type='button'; b.className='qx'; b.title='Clear'; b.setAttribute('aria-label','Clear search');
  b.innerHTML='<svg viewBox="0 0 24 24"><path d="M7 7l10 10M17 7L7 17"/></svg>';
  w.appendChild(b);
  const sync=()=>w.classList.toggle('has',!!inp.value);
  inp.addEventListener('input',sync); sync();
  b.addEventListener('mousedown',e=>e.preventDefault());
  b.addEventListener('click',()=>{ inp.value=''; inp.dispatchEvent(new Event('input',{bubbles:true})); inp.dispatchEvent(new Event('change',{bubbles:true})); sync(); inp.focus(); });
  setInterval(sync,400);
}
document.querySelectorAll(QX_SEL).forEach(qxAdd);
new MutationObserver(ms=>ms.forEach(m=>m.addedNodes.forEach(n=>{ if(n.nodeType!==1) return;
  if(n.matches&&n.matches(QX_SEL)) qxAdd(n); n.querySelectorAll&&n.querySelectorAll(QX_SEL).forEach(qxAdd); })))
  .observe(document.body,{childList:true,subtree:true});

/* ---------- the searched row stands out ---------- */
let HQ='';
['#gq','#q','#rq','#iq','#nmQ'].forEach(s=>{ const i=$(s); if(i) i.addEventListener('input',()=>{ HQ=i.value.trim(); if(!HQ) clearHits(); else requestAnimationFrame(()=>markHits()); }); });
function clearHits(){ document.querySelectorAll('tr.hit').forEach(r=>r.classList.remove('hit')); }
function markHits(){
  clearHits(); const q=(HQ||'').toLowerCase(); if(q.length<2) return;
  const v=document.querySelector('.view.on'); if(!v) return;
  const rows=[...v.querySelectorAll('.pane tbody tr, #tbl tbody tr')].filter(r=>r.offsetParent&&r.textContent.toLowerCase().includes(q));
  rows.forEach(r=>r.classList.add('hit'));
  const r=rows[0]; if(!r) return;
  let sc=r.parentNode; while(sc&&sc!==document.body){ const o=getComputedStyle(sc).overflowY; if((o==='auto'||o==='scroll')&&sc.scrollHeight>sc.clientHeight) break; sc=sc.parentNode; }
  if(sc&&sc!==document.body){ const rr=r.getBoundingClientRect(), sr=sc.getBoundingClientRect();
    const head=(sc.querySelector('thead')||{offsetHeight:0}).offsetHeight;
    if(rr.top<sr.top+head||rr.bottom>sr.bottom) sc.scrollTo({top:sc.scrollTop+(rr.top-sr.top)-head-sc.clientHeight/3,behavior:'smooth'}); }
}
/* the global search: remember what was typed when a result is picked */
(function(){ const gr=$('#gr'), gq=$('#gq'); if(gr&&gq) gr.addEventListener('mousedown',()=>{ HQ=gq.value.trim(); },true); })();
['showInbound','showDispatch','renderInv'].forEach(fn=>{ const f=window[fn]; if(typeof f!=='function') return;
  window[fn]=function(){ const r=f.apply(this,arguments); if(HQ) setTimeout(markHits,40); return r; }; });


/* ---------- one drop motion (approved 6 Dec 2026, "M1 · Smooth glide") for the tab bar, the switches and the lists ----------
   Every drop (.tab-bub, .sdrop, .ldrop) is placed by code that writes its style.
   This watches those writes and plays the same smooth glide from where it was to
   where it is now, the same way everywhere. */
(function(){
  const DROPS=['tab-bub','sdrop','ldrop'];
  const isDrop=el=>el&&el.classList&&DROPS.some(c=>el.classList.contains(c));
  let ours=false;
  const nativeAnimate=Element.prototype.animate;
  Element.prototype.animate=function(k,o){ if(!ours&&isDrop(this)) return nativeAnimate.call(this,[{},{}],{duration:0}); return nativeAnimate.call(this,k,o); };
  /* THIS STYLESHEET IS THE REASON .tab-bub KEPT MOVING FOR PEOPLE WHO
     ASKED FOR NO MOTION. It is marked, so the page's own reduced-motion
     rule - armoured or not - could never beat it, and because it is
     written here rather than in a stylesheet, media-override.test.js
     could not see it either: that file reads <style> and <link>, and
     CSS a script builds at runtime is invisible to it. Found by reading
     the computed transition off the element.

     The fix is not another !important in the page. It is not injecting
     a motion rule at all for someone who asked for none - play() below
     already stands down, so the transition was the only thing left
     moving, and .sdrop and .ldrop never had a reduce rule to begin
     with. reduce is read here now because it is needed here. */
  const reduce=matchMedia('(prefers-reduced-motion: reduce)').matches;
  if(!reduce){
    const st=document.createElement('style');
    st.textContent='.tab-bub,.sdrop,.ldrop{transition:opacity .3s ease !important}';
    document.head.appendChild(st);
  }
  const parse=s=>{ if(!s) return null; const t=/translate(X)?\(\s*(-?[\d.]+)px(?:\s*,\s*(-?[\d.]+)px)?/.exec(s), w=/width:\s*([\d.]+)px/.exec(s), h=/height:\s*([\d.]+)px/.exec(s);
    if(!t||!w) return null; return {x:+t[2],y:t[3]!=null?+t[3]:0,w:+w[1],h:h?+h[1]:0}; };
  function play(el,a,b){
    if(reduce||!a||!b||(a.x===b.x&&a.y===b.y&&a.w===b.w)) return;
    const at=p=>({transform:`translate(${p.x}px,${p.y}px)`,width:p.w+'px',height:(p.h||b.h)+'px'});
    const k=[at(a),at(b)], o={duration:420,easing:'cubic-bezier(.22,.8,.24,1)'};
    el.getAnimations().forEach(x=>x.cancel());
    ours=true; el.animate(k,o); ours=false;
  }
  new MutationObserver(ms=>{ const first=new Map(); ms.forEach(m=>{ if(isDrop(m.target)&&!first.has(m.target)) first.set(m.target,m.oldValue); });
    first.forEach((ov,el)=>play(el,parse(ov),parse(el.getAttribute('style')))); })
    .observe(document.body,{subtree:true,attributes:true,attributeFilter:['style'],attributeOldValue:true});
})();

/* ---------- sheet import: show what will be added (approved 6 Dec 2026) ----------
   After every paste or file the dialog now lists the rows it read, the way they
   will be filed: date, where from / to, project, code, description, UoM, qty, SN,
   whether it was matched to stock, and what is wrong with it if anything (not in
   inventory, no site ID, no date, no description, new code), with filter chips. The file picker becomes
   a drop zone, and a file can be dropped onto the paste box as well. */
(function(){
  const LIMIT=300;
  const cell=v=>'<td>'+esc(v==null||v===''?'—':String(v))+'</td>';
  let FILTER='all';
  function issues(st,out){
    const rows=st.rows||[], pty=out&&typeof impIsParty==='function'&&impIsParty();
    const bad=new Set(), noDate=new Set();
    (st.groups||[]).forEach(g=>{ if(out&&typeof impOutHas==='function'&&!impOutHas(g)) g.rows.forEach(r=>bad.add(r)); if(!g.date) g.rows.forEach(r=>noDate.add(r)); });
    return rows.map(r=>{ const l=[];
      if(bad.has(r)) l.push(['bad','skip',pty?'No company - this note cannot be filed, it is skipped':'No site ID - this note cannot be filed, it is skipped']);
      if(out&&!r.lineId) l.push(['warn','stock','Not in inventory - filed as a direct issue, to be received later']);
      if(noDate.has(r)) l.push(['warn','date',r._date?'Date "'+r._date+'" is not a date - filed under today':'No date - filed under today']);
      if(!out&&r.namedFromCode) l.push(['warn','name','No description - the code stands in as the name']);
      else if(!out&&r.code&&!r.known) l.push(['info','new','New code - not in Material Codes yet, lands on Materials']);
      if(!r.code&&r.name) l.push(['info','nocode','No material code']);
      return l; });
  }
  const KINDS={skip:['bad','Cannot be filed'],stock:['warn','Not in inventory'],date:['warn','No usable date'],name:['warn','No description'],new:['info','New code'],nocode:['info','No code']};
  function table(st,out){
    const rows=(st&&st.rows)||[]; const host=document.getElementById('impPrev'); if(!host) return;
    if(!rows.length){ host.innerHTML=''; host.hidden=true; return; }
    const pty=out&&typeof impIsParty==='function'&&impIsParty(), rt=!out&&typeof impIsReturn==='function'&&impIsReturn();
    const where=out?(pty?'Company':'Site'):(rt?'Site':'From WH');
    const iss=issues(st,out), count={}; iss.forEach(l=>l.forEach(x=>count[x[1]]=(count[x[1]]||0)+1));
    const withIss=iss.filter(l=>l.length).length;
    if(FILTER!=='all'&&FILTER!=='ok'&&!count[FILTER]) FILTER='all';
    const ign=(st.plan&&st.plan.ignored)||[];
    const chips='<div class="ipf">'
      +'<button type="button" data-f="all" class="'+(FILTER==='all'?'on':'')+'">All <b>'+fmt(rows.length)+'</b></button>'
      +'<button type="button" data-f="ok" class="ok'+(FILTER==='ok'?' on':'')+'">No issues <b>'+fmt(rows.length-withIss)+'</b></button>'
      +Object.keys(KINDS).filter(k=>count[k]).map(k=>'<button type="button" data-f="'+k+'" class="'+KINDS[k][0]+(FILTER===k?' on':'')+'">'+KINDS[k][1]+' <b>'+fmt(count[k])+'</b></button>').join('')
      +'</div>';
    const banner=ign.length?'<div class="ipbad"><b>'+ign.length+' column'+(ign.length===1?' is':'s are')+' not recognised:</b> '+ign.map(x=>'<span>'+esc(x)+'</span>').join(' ')+'<br>Rename or delete '+(ign.length===1?'it':'them')+' in the sheet - nothing is imported until then.</div>':'';
    const head='<tr><th>#</th><th>Date</th><th>'+where+'</th><th>Project</th><th>Code</th><th>Description</th><th>UoM</th><th class="num">Qty</th><th>SN</th><th>'+(out?'Stock':'Status')+'</th></tr>';
    const pick=rows.map((r,i)=>[r,i,iss[i]]).filter(([r,i,l])=>FILTER==='all'||(FILTER==='ok'?!l.length:l.some(x=>x[1]===FILTER)));
    const body=pick.slice(0,LIMIT).map(([r,i,l])=>{
      const d=(typeof impDate==='function'&&impDate(r._date))||r._date||'';
      const w=out?(pty?r._party:(r.site?(r.site+(r.siteName?' · '+r.siteName:'')):'')):(rt?r.site:r._wh);
      const tag=out?(r.lineId?'<span class="ipt ok">in stock</span>':'<span class="ipt warn">direct issue</span>')
        :(r.namedFromCode?'<span class="ipt warn">no name</span>':r.known?'<span class="ipt ok">known</span>':'<span class="ipt new">new code</span>');
      const lvl=l.some(x=>x[0]==='bad')?'bad':l.some(x=>x[0]==='warn')?'warn':l.length?'info':'';
      return '<tr class="'+(lvl?'r-'+lvl:'')+'"><td class="n">'+(i+1)+'</td>'+cell(d)+cell(w)+cell(r._project)+'<td class="mono">'+esc(r.code||'—')+'</td>'
        +cell(r.name)+cell(r.uom)+'<td class="num">'+esc(String(r.qty))+'</td><td class="mono sn">'+esc(r.sn||'—')+'</td><td>'+tag+'</td></tr>'
        +(l.length?'<tr class="why r-'+lvl+'"><td></td><td colspan="9">'+l.map(x=>'<span class="w-'+x[0]+'">'+(x[0]==='bad'?'⛔ ':x[0]==='warn'?'⚠ ':'ℹ ')+esc(x[2])+'</span>').join('')+'</td></tr>':'');
    }).join('');
    host.hidden=false;
    host.innerHTML=banner+'<div class="iph"><b>What will be added</b><span>'+fmt(rows.length)+' row'+(rows.length===1?'':'s')
      +(st.groups&&st.groups.length?' · '+fmt(st.groups.length)+' note'+(st.groups.length===1?'':'s'):'')
      +(withIss?' · <em>'+fmt(withIss)+' with something to check</em>':' · <i>nothing to check</i>')
      +(pick.length>LIMIT?' · showing the first '+LIMIT:'')+'</span></div>'+chips
      +'<div class="ipw"><table class="ipt-t"><thead>'+head+'</thead><tbody>'+(body||'<tr><td colspan="10" class="none">No rows in this view.</td></tr>')+'</tbody></table></div>';
    host.querySelectorAll('.ipf button').forEach(b=>b.onclick=()=>{ FILTER=b.dataset.f; table(st,out); });
  }
  function dress(textSel,fileSel){
    const t=document.querySelector(textSel); if(!t||t.dataset.dressed) return; t.dataset.dressed='1';
    const box=t.closest('.f'), small=box&&box.querySelector('small'), inp=small&&small.querySelector('input[type=file]');
    if(small&&inp){
      const z=document.createElement('label'); z.className='impdrop';
      z.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V4M7 9l5-5 5 5"/><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/></svg>'
        +'<span><b>Choose a file</b> or drop it here<em>.xlsx, .csv or .txt</em></span><i class="impfn"></i>';
      inp.style.margin='0'; z.appendChild(inp); small.replaceWith(z);
      inp.addEventListener('change',()=>{ const f=inp.files&&inp.files[0]; z.querySelector('.impfn').textContent=f?f.name:''; z.classList.toggle('has',!!f); });
      const over=on=>e=>{ e.preventDefault(); [z,t].forEach(x=>x.classList.toggle('drag',on)); };
      const drop=e=>{ e.preventDefault(); [z,t].forEach(x=>x.classList.remove('drag'));
        const fs=e.dataTransfer&&e.dataTransfer.files; if(!fs||!fs.length) return;
        try{ inp.files=fs; }catch(x){ return; } inp.dispatchEvent(new Event('change',{bubbles:true})); };
      [z,t].forEach(x=>{ x.addEventListener('dragover',over(true)); x.addEventListener('dragleave',over(false)); x.addEventListener('drop',drop); });
    }
    const msg=document.querySelector(fileSel);
    if(msg&&!document.getElementById('impPrev')){ const p=document.createElement('div'); p.id='impPrev'; p.className='impprev'; p.hidden=true; msg.after(p); }
    const eb=t.closest('.ebox'); if(eb) eb.classList.add('impbox');
  }
  const wrap=(name,fn)=>{ const o=window[name]; if(typeof o!=='function') return; window[name]=function(){ const r=o.apply(this,arguments); try{fn()}catch(e){} return r; }; };
  wrap('drawImport',()=>{FILTER='all';dress('#impText','#impMsg')});
  wrap('drawImportOut',()=>{FILTER='all';dress('#impoText','#impoMsg')});
  wrap('impScan',()=>table(window.IMP||(typeof IMP!=='undefined'?IMP:null),false));
  wrap('impoScan',()=>table(window.IMPO||(typeof IMPO!=='undefined'?IMPO:null),true));
})();

/* ---- view only ------------------------------------------------------
   Every function that starts a change, and every database write. For anyone but the owner each one says why
   and does nothing; the page's #wh-ro CSS hides the buttons that call them, so this is what catches the rest
   (a keyboard shortcut, an old tab, a control drawn somewhere new). New Inbound and New Outbound fall back to
   the view-only pane rather than an empty one. Materials and Settings are not shown at all (go() and #wh-ro). */
const WH_EDITS=['newInbound','newDispatch','openReturn','editItem','editNoteFull','delNote','delLine','deleteSelectedNotes',
  'removeSelected','reconcileSelected','togglePin','setMin','setAdd','setEdit','setRemove','saveInbound','saveDispatch',
  'importInbound','openImportOut','openSplit','applySplit','addMC','addAllMC','addCodeHere','nmSave','setSN','showNewMaterials'];
WH_EDITS.forEach(n=>{ const f=window[n]; if(typeof f!=='function') return;
  window[n]=function(){ if(CAN_EDIT()) return f.apply(this,arguments);
    if(n==='newInbound') return roPane('#rPane','an inbound note');
    if(n==='newDispatch') return roPane('#iPane','an outbound note');
    toast(VIEW_ONLY); }; });
const WH_WRITES=['whInbound','whOutbound','whSetSN','whRename','whPin','whMin','whAddLookup','whAddMaterial','whDeleteNote','whDeleteItem',
  'whUpdateNote','whDeleteLine','whUpdateItem','whReturn','whReconcile','whFixCode','whMarkReconciled','whDeleteLookup','whRenameLookup'];
if(window.DB) WH_WRITES.forEach(n=>{ const f=DB[n]; if(typeof f!=='function') return;
  DB[n]=function(){ return CAN_EDIT()?f.apply(this,arguments):Promise.reject(new Error(VIEW_ONLY)); }; });
