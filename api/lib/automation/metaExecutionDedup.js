// idx_ae_meta_execution_dedup já está ativo no banco compartilhado.
// created=false recupera a execução sem variável de ambiente.
export function metaDedupRecoveryEnabled() {
  return true
}
