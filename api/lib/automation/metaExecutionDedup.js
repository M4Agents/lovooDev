// A recuperação com created=false só é segura depois do índice
// idx_ae_meta_execution_dedup. Sem ele, dois requests simultâneos duplicam.
export function metaDedupRecoveryEnabled() {
  return process.env.META_EXECUTION_DEDUP_INDEX === '1'
}
