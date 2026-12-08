-- Fotografa o estado anterior a migration. Nao altera leads nem conversas.

\ir 00_guard.sql

DROP TABLE IF EXISTS fase1_snapshot_leads;
DROP TABLE IF EXISTS fase1_snapshot_contacts;
DROP TABLE IF EXISTS fase1_snapshot_conversations;

CREATE TABLE fase1_snapshot_leads AS
SELECT id, company_id, name, phone, email, updated_at
FROM public.leads;

CREATE TABLE fase1_snapshot_contacts AS
SELECT id, company_id, phone_number, name, updated_at
FROM public.chat_contacts;

CREATE TABLE fase1_snapshot_conversations AS
SELECT id, company_id, contact_phone, contact_name, lead_id, updated_at
FROM public.chat_conversations;
