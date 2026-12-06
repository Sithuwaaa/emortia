-- 076_warehouse_note_numbers.sql  ·  TW-IBN / TW-IBR / TW-OBS / TW-OBT, per month
--
-- Run once in Supabase -> SQL Editor. NOT safe to re-run blindly: the last
-- statement sets four counters back to zero, so re-running it after notes
-- have been filed would hand out numbers that are already on paper. The
-- function definitions above it are idempotent; only that last block is not.
--
-- WHAT THE NUMBER BECOMES
--
--   TW-IBN-26-12-0001    inbound, new stock          (kind GRN)
--   TW-IBR-26-12-0001    inbound, coming back        (kinds SRN and RTN)
--   TW-OBS-26-12-0001    outbound, to a site         (kind OBN, dest site)
--   TW-OBT-26-12-0001    outbound, to a 3rd party    (kind OBN, dest party)
--
-- PER KIND AND PER MONTH. Each of the four counts on its own, and each
-- starts again at 0001 in a new month. So the first inbound note of
-- January is TW-IBN-27-01-0001 whatever December came to.
--
-- THE MONTH COMES FROM THE NOTE, NOT FROM TODAY. wh_next now takes the
-- note's date, which every caller already had in hand as d. That matters
-- for a reload: 1,200 rows of history filed this afternoon must carry the
-- month they happened in, not this one, or the whole point of putting the
-- month in the number is lost.
--
-- FOUR DIGITS EVERYWHERE, as before. 0001 to 9999 within one kind in one
-- month. Say so if that is wrong and it is one lpad to change - the paper
-- book the OBN counter used to continue ran to four digits, which is where
-- the four came from, and a month is a far smaller window than a year.
--
-- TWO KINDS SHARE ONE SERIES. SRN (a site return he books from a sheet)
-- and RTN (material coming back against a particular outbound note) both
-- number as IBR, because four prefixes were asked for and there are five
-- kinds of note. Nothing is lost by it: wh_notes.kind still says which of
-- the two it is, the page still reads the kind rather than the number, and
-- an RTN still carries the OBN it reverses in wh_notes.reverses. Say so if
-- they should be IBR and a fifth prefix instead.
--
-- THE KIND COLUMN DOES NOT CHANGE. wh_notes.kind stays GRN / SRN / OBN /
-- RTN. Only the id does. That is deliberate: the page builds a note's type
-- from the kind column, not by reading its number, so nothing downstream
-- has to learn a new vocabulary. The one place that did read the number was
-- tkCls, which picks a colour, and it now knows both shapes.
--
-- NOTES THAT ALREADY EXIST KEEP THEIR NUMBERS. 051 set the same rule when
-- the OBN series was restarted: a number that has been issued and printed
-- is not ours to rewrite afterwards. GRN-26-0001 stays GRN-26-0001.
--
-- DMY IS LEFT ALONE, AND NOT RESET. A dummy serial is recognised by its
-- 'DMY-' prefix in four places - twice in this schema and twice in the
-- page - so it must not become TW-anything, and its counter must not go
-- back to zero either, or the next dummy would be a serial that is already
-- on a row. Any kind that is not one of the four note kinds falls through
-- to exactly the old behaviour.

-- ---------------------------------------------------------------------
-- the number itself
-- ---------------------------------------------------------------------
-- the one-argument form has to go: leaving it beside a form with defaults
-- makes wh_next('GRN') ambiguous and Postgres refuses the call.
drop function if exists wh_next(text);

create or replace function wh_next(k text, d date default current_date, dst text default null)
  returns text
language plpgsql security definer set search_path = public as $$
declare pfx text; key text; v int;
begin
  if not may_read('tool:warehouse') then raise exception 'not allowed'; end if;

  pfx := case k
           when 'GRN' then 'IBN'
           when 'SRN' then 'IBR'
           when 'RTN' then 'IBR'
           when 'OBN' then case when dst = 'party' then 'OBT' else 'OBS' end
           else null
         end;

  -- not a note kind: the old shape, the old counter, unchanged. DMY is
  -- the one this exists for.
  if pfx is null then
    update wh_counters set n = n + 1 where kind = k returning n into v;
    if v is null then raise exception 'unknown counter %', k; end if;
    return k || '-' || to_char(coalesce(d, current_date),'YY') || '-' || lpad(v::text, 4, '0');
  end if;

  -- one counter per kind per month, made the first time that month is used.
  -- insert-then-update rather than upsert returning, so two sessions filing
  -- in the same month queue on the row lock instead of racing for it.
  key := pfx || '-' || to_char(coalesce(d, current_date),'YYMM');
  insert into wh_counters(kind,n) values (key, 0) on conflict (kind) do nothing;
  update wh_counters set n = n + 1 where kind = key returning n into v;
  if v is null then raise exception 'could not take a number for %', key; end if;

  return 'TW-' || pfx || '-' || to_char(coalesce(d, current_date),'YY-MM')
              || '-' || lpad(v::text, 4, '0');
end $$;

revoke all on function wh_next(text, date, text) from public, anon;
grant execute on function wh_next(text, date, text) to authenticated;

-- ---------------------------------------------------------------------
-- the three callers, re-emitted whole
-- ---------------------------------------------------------------------
-- A Postgres function has one definition and the last one wins, so these
-- are reproduced in full from where they last stood rather than patched.
-- One line changes in each: the note's own date now goes to wh_next, and
-- the outbound one also says whether it is going to a site or a company.
-- wh_inbound, last written in 069_warehouse_reconcile.sql
create or replace function wh_inbound(p jsonb) returns text
language plpgsql security definer set search_path = public as $$
declare
  k text := p->>'kind'; nid text; it jsonb; ln int := 0; iid bigint; q numeric;
  loc boolean := coalesce((p->>'is_local')::boolean, false);   -- 053
  src text := nullif(trim(p->>'from_wh'),'');                  -- 053
  vnd text := nullif(trim(p->>'vendor'),'');                   -- 056
  rdp boolean := nullif(p->>'source','') = 'redep';            -- 056, now a fallback
  d date := coalesce(nullif(p->>'date','')::date, current_date);
begin
  if not may_read('tool:warehouse') then raise exception 'not allowed'; end if;
  if k not in ('GRN','SRN') then raise exception 'kind must be GRN or SRN'; end if;
  /* 061: a site return still has to say where it came from, but the
     answer may now be per row. Checked inside the loop instead. */
  if jsonb_array_length(coalesce(p->'items','[]'::jsonb)) = 0 then raise exception 'Add at least one material.'; end if;
  nid := wh_next(k, d);
  if nid not like '%-' || to_char(d,'YY-MM') || '-%' then
    raise exception 'Note number % does not carry the month of %.', nid, d;
  end if;
  insert into wh_notes(id,kind,note_date,project,reservation_no,ref,site_id,site_name,removed_on,by_name,from_wh,is_local)
  values (nid, k, d, nullif(p->>'project',''),
          case when k = 'GRN' then nullif(p->>'reservation_no','') end,
          nullif(p->>'ref',''), nullif(upper(p->>'site_id'),''), nullif(p->>'site_name',''),
          nullif(p->>'removed_on','')::date, nullif(p->>'by',''), src, loc);
  for it in select * from jsonb_array_elements(p->'items') loop
    ln := ln + 1;
    /* 069: ONE PLACE THAT ADDS A LINE. This body moved to
       wh_add_inbound_line so that editing a note can add a row
       the same way creating one does. Two copies of an insert
       this long would have drifted inside a month. */
    perform wh_add_inbound_line(nid, ln, p, it);

  end loop;
  return nid;
end $$;

revoke all on function wh_inbound(jsonb) from public, anon;
grant execute on function wh_inbound(jsonb) to authenticated;

-- wh_outbound, last written in 069_warehouse_reconcile.sql
create or replace function wh_outbound(p jsonb) returns text
language plpgsql security definer set search_path = public as $$
declare
  nid text; it jsonb; ln int := 0; L wh_items; len numeric; iid bigint; q numeric;
  dst text := coalesce(nullif(p->>'dest',''),'site');
  d date := coalesce(nullif(p->>'date','')::date, current_date);
  cend text;   -- 057: which end a cut came off
  sid text := nullif(upper(p->>'site_id'),''); prt text := nullif(trim(p->>'party'),'');
begin
  if not may_read('tool:warehouse') then raise exception 'not allowed'; end if;
  if dst = 'site'  and sid is null then raise exception 'Type the site ID first.'; end if;
  if dst = 'party' and prt is null then raise exception 'Type the 3rd party company.'; end if;
  if jsonb_array_length(coalesce(p->'items','[]'::jsonb)) = 0 then raise exception 'Add at least one item.'; end if;
  nid := wh_next('OBN', d, dst);
  if nid not like '%-' || to_char(d,'YY-MM') || '-%' then
    raise exception 'Note number % does not carry the month of %.', nid, d;
  end if;
  insert into wh_notes(id,kind,note_date,note_time,project,site_id,site_name,dest,party,purpose,party_ref,
                       requested_by,receiver,vehicle,driver,driver_nic,contact,issued_by,issued_contact)
  values (nid,'OBN',d,nullif(p->>'time','')::time,nullif(p->>'project',''),
          case when dst='site' then sid end, case when dst='site' then nullif(p->>'site_name','') end,
          dst, case when dst='party' then prt end, case when dst='party' then nullif(p->>'purpose','') end,
          case when dst='party' then nullif(p->>'party_ref','') end,
          nullif(p->>'requested_by',''), nullif(p->>'receiver',''), nullif(p->>'vehicle',''),
          nullif(p->>'driver',''), nullif(p->>'driver_nic',''), nullif(p->>'contact',''),
          nullif(p->>'issued_by',''), nullif(p->>'issued_contact',''));
  /* 059: one list, five kinds. wh_parties is gone. */
  if dst = 'party' then insert into wh_lookups(kind,name) values ('party',prt) on conflict do nothing; end if;

  for it in select * from jsonb_array_elements(p->'items') loop
    ln := ln + 1;
    /* 069: moved to wh_add_outbound_line, for the same reason -
       and this one carries the cut arithmetic and every guard
       around it, which is the last thing that should exist twice. */
    perform wh_add_outbound_line(nid, ln, p, it);

  end loop;
  return nid;
end $$;

revoke all on function wh_outbound(jsonb) from public, anon;
grant execute on function wh_outbound(jsonb) to authenticated;

-- wh_return, last written in 068_warehouse_overissue_and_returned_piece.sql
create or replace function wh_return(p jsonb) returns text
language plpgsql security definer set search_path = public as $$
declare
  nid text; obn text := p->>'obn'; n wh_notes; d date := coalesce(nullif(p->>'date','')::date, current_date);
  it jsonb; ln int := 0; rec record; want numeric; left_out numeric; newid bigint; tgt bigint;
begin
  if not may_read('tool:warehouse') then raise exception 'not allowed'; end if;
  select * into n from wh_notes where id = obn for update;
  if not found then raise exception 'There is no note %.', coalesce(obn,'(none)'); end if;
  if n.kind <> 'OBN' then raise exception '% is a %, not an outbound note. Only what went out can come back.', obn, n.kind; end if;
  if jsonb_array_length(coalesce(p->'items','[]'::jsonb)) = 0 then
    raise exception 'Mark at least one line as returned.'; end if;

  nid := wh_next('RTN', d);
  if nid not like '%-' || to_char(d,'YY-MM') || '-%' then
    raise exception 'Note number % does not carry the month of %.', nid, d;
  end if;
  insert into wh_notes(id,kind,note_date,project,site_id,site_name,party,reverses,by_name,ref)
  values (nid,'RTN',d,n.project,n.site_id,n.site_name,n.party,obn,
          nullif(p->>'by',''), nullif(p->>'ref',''));

  for it in select * from jsonb_array_elements(p->'items') loop
    ln := ln + 1;
    select l.id as lid, l.qty as lqty, l.cut_from, l.cut_to, l.item_id,
           i.code, i.name, i.cat, i.uom, i.qty as iqty, i.sn, i.status, i.out_note,
           i.source, i.in_note, i.project, i.drum_name
      into rec
      from wh_lines l join wh_items i on i.id = l.item_id
     where l.id = (it->>'line_id')::bigint and l.note_id = obn;
    if not found then raise exception 'Line % is not on %.', it->>'line_id', obn; end if;

    want := coalesce(nullif(it->>'qty','')::numeric, rec.lqty);
    select rec.lqty - coalesce(sum(r.qty),0) into left_out
      from wh_lines r where r.returns_line = rec.lid;
    if want <= 0 then raise exception 'How much of % is coming back?', coalesce(rec.sn, rec.name); end if;
    if want > left_out then
      raise exception 'Only % of % is still out on % - % has already come back.',
        left_out, coalesce(rec.sn, rec.name), obn, rec.lqty - left_out;
    end if;

    if rec.cut_from is not null then
      /* 068: A PIECE CUT OFF A DRUM BELONGS TO THAT DRUM. It is still
         its own object - it was cut off and brought back, and nothing
         rejoined it - but it came off a named spool and saying which
         one is the difference between "100 m of cable appeared" and
         "100 m came back off that drum". from_drum carries the name;
         the readings stay null until he measures it.

         THE PARENT'S RANGE IS NOT TOUCHED, deliberately. The range is
         a continuous physical measure and the cuts against it are its
         audit trail. Splicing 100 m back on would claim a join that
         did not happen and make the cut history impossible to
         reconstruct. */
      insert into wh_items(code,name,cat,uom,qty,bin,project,status,source,
                           in_note,in_date,from_site,from_site_name,cond,is_new,from_drum)
      values (rec.code, rec.name, rec.cat, 'M', want, nullif(it->>'bin',''), rec.project, 'in', 'return',
              nid, d, n.site_id, n.site_name,
              coalesce(nullif(it->>'cond',''),'Good'), false, rec.drum_name)
      returning id into newid;
      tgt := newid;

    elsif want = rec.iqty and rec.status = 'out' and rec.out_note = obn then
      /* all of it: the row that went out is the row that comes back */
      update wh_items set status='in', out_note=null, out_date=null,
             site_id=null, site_name=null, party=null,
             from_site = n.site_id, from_site_name = n.site_name,
             bin  = coalesce(nullif(it->>'bin',''), bin),
             cond = coalesce(nullif(it->>'cond',''), cond, 'Good')
       where id = rec.item_id;
      tgt := rec.item_id;

    else
      /* part of it: six stay out on that note, four come back as their own row */
      if rec.sn is not null and rec.sn <> '' and rec.sn not like 'DMY-%' then
        raise exception '% carries a serial, so it is one unit - it comes back whole or not at all.', rec.sn;
      end if;
      if rec.status <> 'out' or rec.out_note is distinct from obn then
        raise exception '% is not out on % any more.', coalesce(rec.sn, rec.name), obn;
      end if;
      update wh_items set qty = qty - want where id = rec.item_id;
      /* 068: and so does part of a drum that went out whole. Same
         reasoning - it came off a named spool, so the row says which. */
      insert into wh_items(code,name,cat,uom,qty,bin,project,status,source,
                           in_note,in_date,from_site,from_site_name,cond,is_new,from_drum)
      values (rec.code, rec.name, rec.cat, rec.uom, want, nullif(it->>'bin',''), rec.project, 'in', rec.source,
              rec.in_note, d, n.site_id, n.site_name,
              coalesce(nullif(it->>'cond',''),'Good'), false, rec.drum_name)
      returning id into newid;
      tgt := newid;
    end if;

    insert into wh_lines(note_id,item_id,line_no,qty,remarks,returns_line)
    values (nid, tgt, ln, want, nullif(it->>'remarks',''), rec.lid);
  end loop;

  return nid;
end $$;

revoke all on function wh_return(jsonb) from public, anon;
grant execute on function wh_return(jsonb) to authenticated;

-- ---------------------------------------------------------------------
-- the counters
-- ---------------------------------------------------------------------
-- The four that numbered notes are finished with: nothing reads them any
-- more, and they are set back to zero so that what is in the table says
-- what is true rather than where the old series happened to stop
-- (GRN 102, OBN 103, SRN 7, RTN 4 at the time this was written).
--
-- DMY is not in this list, on purpose. See the head of the file.
--
-- THIS IS THE STATEMENT THAT MAKES THE FILE UNSAFE TO RE-RUN. The monthly
-- rows are left alone by it, because they are made on demand and zeroing
-- a month that has already issued numbers would duplicate them.
update wh_counters set n = 0 where kind in ('GRN','SRN','OBN','RTN');
