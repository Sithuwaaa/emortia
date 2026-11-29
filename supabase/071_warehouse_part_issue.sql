-- 071_warehouse_part_issue.sql  ·  one row is not one thing
--
-- Run once in Supabase - SQL Editor. Safe to re-run. Needs 070.
--
-- Thirty jumpers arrive as one row, because they came on one line of
-- one GIN, and twenty-four of them go to a site. That could not be
-- done: the non-drum branch of wh_add_outbound_line sets status='out'
-- and writes the line at the item's whole quantity, so the row went
-- entire or not at all. Only a drum could be part-issued, because only
-- a drum had somewhere to record "some of it" - its two readings.
--
-- A count does not need readings. It needs the number to come off the
-- row and the rest to stay in stock. Issuing 24 of 30 now leaves 6 in
-- stock and sends a row of 24; issuing all 30 behaves exactly as it
-- did, through the branch that was always there.
--
-- A SERIALISED ITEM IS STILL ALL OR NOTHING. A serial names one unit
-- and half a radio is not a thing, so a row carrying one is sent whole
-- or refused. The branch simply does not take it.
--
-- TWO HELPERS, BECAUSE THE SAME MISTAKE IS ABOUT TO BE MADE TWICE.
-- Taking part of a count and breaking a cable line into drums and
-- rolls are one assumption failing in two directions - a row standing
-- for many physical things. wh_assert_part guards "you cannot take
-- more than is there" for a count exactly as the cut guard does for a
-- drum; wh_assert_splits guards "the units have to come to the line"
-- and names the difference when they do not. Both are used rather than
-- restated, so the two features cannot drift into two vocabularies.
--
-- The body below is 069's wh_add_outbound_line verbatim plus the new
-- branch, which sits BEFORE the whole-item branch and falls through to
-- it whenever the part is the whole.

/* ONE RULE FOR TAKING PART OF SOMETHING.

   A drum and a box of thirty jumpers are the same shape of problem:
   one row standing for many physical things, and a question about
   taking some of them. The cut already had a guard; a count had no way
   to be partial at all. Rather than write a second refusal that says
   almost the same thing in almost the same words - which is how the
   lookup boxes and the outbound guards each ended up with two answers
   to one question - both ask this.

   It raises or it returns. It never silently clamps: a number that
   does not fit is a typing mistake or a stock mistake, and the person
   at the counter is the one who can tell which. */
create or replace function wh_assert_part(p_have numeric, p_take numeric, p_what text, p_uom text)
  returns void
language plpgsql immutable as $$
begin
  if p_take is null or p_take <= 0 then
    raise exception 'How much of % is going? Give a number above zero.', p_what;
  end if;
  if p_take > p_have then
    raise exception 'There are only % % of % in stock - % will not go.',
      p_have, coalesce(p_uom,'EA'), p_what, p_take;
  end if;
end $$;

/* AND ONE RULE FOR BREAKING SOMETHING INTO ITS UNITS, which is the
   same arithmetic read the other way: a 9,000 m delivery that is
   physically sixteen 500 m drums, one of 600 and one roll of 400. The
   parts have to come to the whole, and when they do not, the person
   needs the difference named rather than "invalid". */
create or replace function wh_assert_splits(p_total numeric, p_parts numeric, p_n int, p_what text, p_uom text)
  returns void
language plpgsql immutable as $$
begin
  if p_parts is distinct from p_total then
    raise exception '% does not add up: % unit% come to % %, the line says % % - a difference of % %.',
      p_what, p_n, case when p_n = 1 then '' else 's' end,
      p_parts, coalesce(p_uom,'EA'), p_total, coalesce(p_uom,'EA'),
      abs(coalesce(p_total,0) - coalesce(p_parts,0)), coalesce(p_uom,'EA');
  end if;
end $$;

create or replace function wh_add_outbound_line(p_nid text, p_ln int, p jsonb, it jsonb)
  returns bigint
language plpgsql security definer set search_path = public as $$
declare
  nid text := p_nid; ln int := p_ln; L wh_items; iid bigint; q numeric; len numeric; cend text;
  dst text := coalesce(nullif(p->>'dest',''),'site');
  sid text := nullif(upper(p->>'site_id'),'');
  prt text := nullif(trim(p->>'party'),'');
  d date := coalesce(nullif(p->>'date','')::date, current_date);
begin
    if it->>'item_id' is not null then
      select * into L from wh_items where id = (it->>'item_id')::bigint for update;
      if not found then raise exception 'Item % is not in the warehouse list.', it->>'item_id'; end if;
      if L.drum_name is not null and not coalesce((it->>'whole')::boolean,false) then
        /* 057: the cut says WHICH END it came off. Cutting from the low
           end could not be expressed before - drum_cur only ever fell -
           so the numbers went quietly wrong. Remaining is always
           drum_upper - drum_lower, whichever end moved. */
        len := nullif(it->>'cut','')::numeric;
        cend := case when lower(coalesce(it->>'cut_end','upper')) = 'lower' then 'lower' else 'upper' end;
        /* 068: A DRUM THAT HAS LEFT THE BUILDING CANNOT BE CUT.
           The whole-drum branch below has always checked status; this
           one checked only the length, and the two readings do not move
           when a drum goes out whole - so a drum issued entire still
           reported its full remaining length and the next cut passed.
           500 m left a 500 m drum and then 140 m more left it.
           The length test stays and runs after, because "it is already
           out" and "there is not that much left" are different answers
           and he should get the true one. */
        if L.status <> 'in' then
          raise exception 'Drum % went out whole on % - there is nothing left on it to cut.',
            L.drum_name, coalesce(L.out_note, 'an outbound note'); end if;
        if len is null or len <= 0 or len > L.drum_upper - L.drum_lower then
          raise exception 'Drum % has % m left.', L.drum_name, L.drum_upper - L.drum_lower; end if;
        if cend = 'upper' then
          update wh_items set drum_upper = drum_upper - len,
                 qty = (drum_upper - len) - drum_lower where id = L.id;
          insert into wh_lines(note_id,item_id,line_no,qty,cut_from,cut_to,remarks,cut_end)
          values (nid, L.id, ln, len, L.drum_upper - len, L.drum_upper, nullif(it->>'remarks',''), 'upper');
        else
          update wh_items set drum_lower = drum_lower + len,
                 qty = drum_upper - (drum_lower + len) where id = L.id;
          insert into wh_lines(note_id,item_id,line_no,qty,cut_from,cut_to,remarks,cut_end)
          values (nid, L.id, ln, len, L.drum_lower, L.drum_lower + len, nullif(it->>'remarks',''), 'lower');
        end if;
      elsif nullif(it->>'part','')::numeric is not null
            and nullif(it->>'part','')::numeric < L.qty
            and coalesce(L.sn,'') = '' and L.drum_name is null then
        /* 071: PART OF A COUNT, the same idea as part of a drum.
           Thirty jumpers arrive as one row because they came on one
           line of one GIN, and twenty-four of them go to a site. Until
           now the whole row went, because only a drum had somewhere to
           put "some of it" - its readings. A count does not need
           readings: it needs the number to come off the row and the
           rest to stay in stock.

           A SERIALISED ITEM IS STILL ALL OR NOTHING. Half a radio is
           not a thing, and a serial names one unit, so a row carrying
           one is sent whole or not at all - this branch does not take
           it.

           Guarded the way the cut is guarded, and by the same helper,
           because "you cannot take more than is there" is one rule
           whether the thing is measured in metres or in pieces. */
        if L.status <> 'in' then raise exception '% is not in stock (it went out on %).', coalesce(L.sn, L.name), L.out_note; end if;
        q := nullif(it->>'part','')::numeric;
        perform wh_assert_part(L.qty, q, coalesce(L.sn, L.name), coalesce(L.uom,'EA'));
        update wh_items set qty = qty - q where id = L.id;
        insert into wh_items(code,name,cat,uom,qty,sn,bin,project,status,source,
                             in_note,in_date,from_site,from_site_name,reservation_no,
                             is_new,from_wh,vendor,remarks,
                             out_note,out_date,site_id,site_name,party)
        select L.code, L.name, L.cat, L.uom, q, null, L.bin,
               coalesce(nullif(p->>'project',''), L.project), 'out', L.source,
               L.in_note, L.in_date, L.from_site, L.from_site_name, L.reservation_no,
               L.is_new, L.from_wh, L.vendor, L.remarks,
               nid, d,
               case when dst='site' then sid end,
               case when dst='site' then nullif(p->>'site_name','') end,
               case when dst='party' then prt end
        returning id into iid;
        insert into wh_lines(note_id,item_id,line_no,qty,remarks)
        values (nid, iid, ln, q, nullif(it->>'remarks',''));

      else
        if L.status <> 'in' then raise exception '% is not in stock (it went out on %).', coalesce(L.sn, L.name), L.out_note; end if;
        update wh_items set status='out', out_note=nid, out_date=d,
               site_id   = case when dst='site' then sid end,
               site_name = case when dst='site' then nullif(p->>'site_name','') end,
               party     = case when dst='party' then prt end,
               project   = coalesce(nullif(p->>'project',''), project)
         where id = L.id;
        /* 062: A WHOLE DRUM CARRIES ITS LENGTH. The quantity on the
           line is the metres on the drum as it leaves, worked out
           from the live range rather than read off wh_items.qty -
           same number today, but the span is the definition and
           qty is a cached answer to it. The note says what the site
           is actually receiving. */
        insert into wh_lines(note_id,item_id,line_no,qty,cut_from,cut_to,remarks)
        values (nid, L.id, ln,
                case when L.drum_name is not null then L.drum_upper - L.drum_lower
                     else L.qty end,
                L.read_end, L.read_start, nullif(it->>'remarks',''));
      end if;
    else
      -- direct issue: never received (local purchase, or not booked in yet)
      q := case when it->>'read_start' is not null then abs((it->>'read_end')::numeric - (it->>'read_start')::numeric)
                else coalesce(nullif(it->>'qty','')::numeric, 1) end;
      if nullif(it->>'name','') is null then raise exception 'Every manual row needs a material name.'; end if;
      insert into wh_items(code,name,cat,uom,qty,sn,project,status,source,out_note,out_date,site_id,site_name,party,
                           read_start,read_end,is_new)
      values (nullif(it->>'code',''), it->>'name', nullif(it->>'cat',''), coalesce(nullif(it->>'uom',''),'EA'), q,
              nullif(it->>'sn',''), nullif(p->>'project',''), 'out', 'direct', nid, d,
              case when dst='site' then sid end, case when dst='site' then nullif(p->>'site_name','') end,
              case when dst='party' then prt end,
              (it->>'read_start')::numeric, (it->>'read_end')::numeric, coalesce((it->>'is_new')::boolean,false))
      returning id into iid;
      insert into wh_lines(note_id,item_id,line_no,qty,cut_from,cut_to,remarks)
      values (nid, iid, ln, q, (it->>'read_end')::numeric, (it->>'read_start')::numeric, nullif(it->>'remarks',''));
    end if;
  return coalesce(iid, L.id);
end $$;

revoke all on function wh_assert_part(numeric,numeric,text,text) from public, anon;
grant execute on function wh_assert_part(numeric,numeric,text,text) to authenticated;
revoke all on function wh_assert_splits(numeric,numeric,int,text,text) from public, anon;
grant execute on function wh_assert_splits(numeric,numeric,int,text,text) to authenticated;
revoke all on function wh_add_outbound_line(text,int,jsonb,jsonb) from public, anon, authenticated;
