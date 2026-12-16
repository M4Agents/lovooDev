/**
 * A chave export_leads não está nas permissões padrão.
 * Chave ausente ou verdadeira não bloqueia quem já exporta.
 * Só um false explícito na membership da empresa recusa a ação.
 * max_exports_per_day não tem contador no banco e não é aplicado aqui.
 */
export function exportLeadsDeniedByStoredPermission(
  permissions: { export_leads?: boolean } | null | undefined,
): boolean {
  return permissions?.export_leads === false
}
