-- Tiers: A/B/C/rejected → Gold/Meh/Risky/Ass
--
-- Not a rename. The rules changed underneath the names, and the new ones need a
-- column the old model never had.
--
--   Gold   verified deliverable, not catch-all, owner named, and — on a
--          Microsoft-hosted domain — the address was also published on the
--          business's own website
--   Meh    all of the above except nobody is named
--   Risky  a catch-all domain, or Microsoft-hosted and deliverable but never
--          seen on the site
--   Ass    no usable address
--
-- The Microsoft clause is why this migration exists at all. Exchange Online
-- accepts every recipient at the edge and reports the failure by mail hours
-- later, so a verifier's `Deliverable` there is the server declining to object
-- rather than evidence a mailbox exists. Measured on live sends: 149 of 153
-- Microsoft-hosted leads came back Deliverable and not one was ever flagged
-- catch-all, and 6 of the first 11 sent hard-bounced. The same verdict on
-- Google-hosted domains bounced 0 of 6.

begin;

-- ── the constraint has to go before the data can move ────────────────────────
alter table leads    drop constraint if exists leads_tier_check;
alter table contacts drop constraint if exists contacts_tier_check;

-- ── carry the old verdict, so a re-tier is auditable and reversible ──────────
alter table leads    add column if not exists legacy_tier text;
alter table contacts add column if not exists legacy_tier text;

update leads    set legacy_tier = tier where legacy_tier is null and tier is not null;
update contacts set legacy_tier = tier where legacy_tier is null and tier is not null;

-- ── re-tier what already exists ──────────────────────────────────────────────
--
-- Deliberately does NOT re-verify: every verdict here was paid for once
-- already, and the mapping below needs no new information. What it cannot do is
-- recover website evidence for a crawl that has already run, so a Microsoft
-- lead whose address does not appear in the stored crawl evidence is demoted to
-- Risky rather than guessed at. That is the safe direction — a Gold row that
-- should be Risky sends mail, a Risky row that should be Gold merely waits.
--
-- `evidence->'crawl_emails'`, `maps_emails` and `leads.email` are the same three
-- sources `publishedAddresses()` reads at enrich time, so a row re-tiered here
-- lands where the live code would have put it.
with published as (
  select l.id,
         lower(l.owner_email) as owner_email,
         (
           select coalesce(bool_or(lower(addr) = lower(l.owner_email)), false)
           from (
             select jsonb_array_elements_text(coalesce(l.evidence->'crawl_emails', '[]'::jsonb)) as addr
             union all
             select jsonb_array_elements_text(coalesce(l.evidence->'maps_emails',  '[]'::jsonb))
             union all
             select l.email
           ) s
         ) as seen_on_site
  from leads l
  where l.owner_email is not null and l.owner_email <> ''
)
update leads l
   set tier = case
         -- Catch-all first: it outranks every other signal, because the domain
         -- answers "deliverable" to addresses that do not exist.
         when coalesce(l.domain_catch_all, false)
           or coalesce(l.tier_reason, '') like 'catch_all%'          then 'Risky'
         -- Microsoft-hosted is not stored, so it is inferred from the evidence
         -- the enrich stage recorded. Rows written before that field existed
         -- fall through to the deliverability test below and are re-judged by
         -- the backfill script instead.
         when coalesce(l.evidence->'verified'->>'microsoft_hosted', 'false') = 'true'
              and not p.seen_on_site                                 then 'Risky'
         when l.email_status = 'safe' and p.owner_email <> ''
              and coalesce(l.owner_first_name, '') <> ''              then 'Gold'
         when l.email_status = 'safe' and p.owner_email <> ''         then 'Meh'
         else 'Ass'
       end
  from published p
 where p.id = l.id;

-- Anything with no address at all is Ass by definition, whatever it used to be.
update leads
   set tier = 'Ass'
 where owner_email is null or owner_email = '';

update contacts c
   set tier = l.tier
  from leads l
 where l.id = c.lead_id and c.tier is not null;

-- ── the new constraint ───────────────────────────────────────────────────────
alter table leads
  add constraint leads_tier_check
  check (tier is null or tier in ('Gold','Meh','Risky','Ass'));

alter table contacts
  add constraint contacts_tier_check
  check (tier is null or tier in ('Gold','Meh','Risky','Ass'));

-- ── reporting keeps working ──────────────────────────────────────────────────
--
-- `campaign:reconcile` counts tiers by name. Indexing the column keeps that a
-- scan of the index rather than of every lead in the project.
create index if not exists leads_tier_idx    on leads (campaign_id, tier);
create index if not exists contacts_tier_idx on contacts (campaign_id, tier);

commit;
