#!/usr/bin/env node
// --execute copia e confere SHA256. --execute --reconcile é a passagem final
// depois do deploy, inclusive inbound gravado durante a transição.
// Não apaga o original e não republica objeto privado.

import { createHash } from 'node:crypto';
import { createClient } from '../api/lib/supabaseClient.js';
import {
  planMetaChatCopy,
  planMetaChatRollback,
  planPostDeployReconcile,
  reconcileMetaChatObject,
} from '../api/lib/meta-whatsapp/metaChatMediaMigration.js';
import {
  META_CHAT_MEDIA_BUCKET,
  PUBLIC_MEDIA_BUCKET,
} from '../api/lib/meta-whatsapp/metaChatMediaStore.js';

const PAGE = 200;

function refuse(message) {
  console.error(message);
  process.exit(2);
}

function sha256Of(bytes) {
  return createHash('sha256').update(Buffer.from(bytes)).digest('hex');
}

async function objectBytes(bucket, key) {
  const downloaded = await bucket.download(key);
  if (downloaded.error || !downloaded.data) return null;
  const bytes = await downloaded.data.arrayBuffer();
  return { size: bytes.byteLength, bytes, sha256: sha256Of(bytes) };
}

async function copyRow(supabase, row) {
  const plan = planPostDeployReconcile(row);
  if (plan.action === 'ignore' || plan.action === 'reject') {
    return { ...plan, ok: plan.action === 'ignore' };
  }
  const destination = supabase.storage.from(META_CHAT_MEDIA_BUCKET);
  const existing = await objectBytes(destination, plan.key);
  const destinationStat = existing
    ? { exists: true, size: existing.size, sha256: existing.sha256 }
    : { exists: false, size: null, sha256: null };
  let sourceStat = { exists: false, size: null, sha256: null };
  let sourceBytes = null;
  if (plan.action === 'copy') {
    const source = await objectBytes(supabase.storage.from(PUBLIC_MEDIA_BUCKET), plan.key);
    if (source) {
      sourceStat = { exists: true, size: source.size, sha256: source.sha256 };
      sourceBytes = source.bytes;
    }
  }
  const decision = reconcileMetaChatObject(plan, sourceStat, destinationStat);
  if (decision.action !== 'copy' || !sourceBytes) return decision;
  const uploaded = await destination.upload(plan.key, sourceBytes, {
    upsert: false,
    contentType: typeof row.mime_type === 'string' ? row.mime_type : undefined,
  });
  if (uploaded.error) {
    const again = await objectBytes(destination, plan.key);
    if (again && again.sha256 === sha256Of(sourceBytes)) {
      return { ...decision, action: 'skip_existing', ok: true };
    }
    return { ...decision, action: 'conflict', ok: false };
  }
  const verified = await objectBytes(destination, plan.key);
  const ok = Boolean(verified) && verified.sha256 === sha256Of(sourceBytes);
  return { ...decision, action: ok ? 'copied' : 'conflict', ok };
}

async function loadRows(supabase) {
  const rows = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from('company_media_library')
      .select('id, company_id, file_type, file_size, mime_type, preview_url, source_ref, s3_key')
      .like('source_ref', 'meta-inbound:%')
      .in('file_type', ['image', 'video', 'document'])
      .order('id', { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) refuse('leitura da biblioteca falhou');
    rows.push(...(data ?? []));
    if (!data || data.length < PAGE) break;
  }
  return rows;
}

async function main() {
  const execute = process.argv.includes('--execute');
  if (!execute) {
    console.log('meta-chat-media-migrate: sem --execute. Nenhum objeto foi lido ou copiado.');
    return;
  }
  if (process.env.META_CHAT_MEDIA_MIGRATE_EXECUTE !== '1') {
    refuse('defina META_CHAT_MEDIA_MIGRATE_EXECUTE=1 na janela autorizada');
  }
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) refuse('credencial ausente');
  const supabase = createClient(url, key, { auth: { persistSession: false } });
  const rows = await loadRows(supabase);
  let copied = 0;
  let skipped = 0;
  let failed = 0;
  for (const row of rows) {
    const result = await copyRow(supabase, row);
    if (result.ok && (result.action === 'copied')) copied += 1;
    else if (result.ok) skipped += 1;
    else failed += 1;
  }
  const retained = rows.map(planMetaChatRollback);
  const republished = retained.filter((item) => item.republish || item.deletePrivate).length;
  console.log(JSON.stringify({
    phase: process.argv.includes('--reconcile') ? 'post_deploy' : 'copy',
    rows: rows.length,
    copied,
    skipped,
    failed,
    republished,
  }));
  if (failed > 0) process.exitCode = 1;
}

main().catch(() => refuse('migracao interrompida'));
