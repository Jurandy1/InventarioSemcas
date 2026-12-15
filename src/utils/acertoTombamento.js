import { normalizePatrimonioId } from "./patrimonioId.js";
import { getTombosDivergentes } from "./tomboEstrangeiro.js";
import relatorioAtualizadoMovimentos from "../data/relatorioAtualizadoMovimentos.json";

/** Junta divergências explícitas, unidade do registro e unidade vinculada ao local físico. */
export function getAcertoTombamentoEntries({ todosItens = [], foundMap = {}, unidades = [], locais = [], includeAccepted = false } = {}) {
  const itemById = new Map();
  const unitById = new Map((unidades || []).map((unit) => [unit.id, unit]));
  for (const item of todosItens || []) {
    const id = normalizePatrimonioId(item?.id);
    if (id) itemById.set(id, item);
  }

  const localById = new Map((locais || []).map((local) => [local.id || local._id, local]));
  const movementById = new Map(
    (relatorioAtualizadoMovimentos || []).map((movement) => [normalizePatrimonioId(movement.id), movement])
  );
  const foundById = new Map(
    Object.entries(foundMap || {})
      .filter(([, found]) => found)
      .map(([rawId, found]) => [normalizePatrimonioId(found.patrimonioId || rawId), found])
  );
  const byId = new Map();
  for (const row of getTombosDivergentes(foundMap, unidades, [], { includeAccepted })) {
    const id = normalizePatrimonioId(row.f?.patrimonioId || row.id);
    if (id) {
      const movement = movementById.get(id);
      byId.set(id, {
        ...row,
        ...(movement ? { origemRelatorioAtualizado: movement.origem, unidadeAnteriorRelatorioId: movement.unidadeAnteriorId } : {}),
      });
    }
  }

  // Keep every transfer from the updated report visible in Acerto, including
  // items that have not yet been photographed/inventoried in this system.
  for (const [id, movement] of movementById) {
    const f = foundById.get(id) || null;
    if (f?.tomboEstrangeiroOk && !includeAccepted) continue;
    const item = itemById.get(id) || null;
    const local = f?.localId ? localById.get(f.localId) || null : null;
    const registeredUnit = f?.unidadeNome || unitById.get(f?.unidadeId)?.nome || "";
    const reportUnit = item?.unidadeNome || unitById.get(movement.unidadeAtualId)?.nome || movement.unidadeAtualId;
    const existing = byId.get(id);
    byId.set(id, {
      ...(existing || {}),
      id,
      f: f || existing?.f || {},
      item: item || existing?.item || null,
      tomboLabel: f?.tomboReferencia || item?.patrimonioLabel || existing?.tomboLabel || id,
      local: local || existing?.local || null,
      unidadeRegistro: registeredUnit || existing?.unidadeRegistro || "Sem registro de inventário",
      unidadeRelatorioAtual: reportUnit || "Não informada no relatório",
      origemRelatorioAtualizado: movement.origem,
      unidadeAnteriorRelatorioId: movement.unidadeAnteriorId,
      temRegistroInventario: Boolean(f),
      reasons: [...new Set([...(existing?.reasons || []), "Unidade atualizada no relatório oficial"])],
    });
  }

  const seen = new Set();
  for (const [rawId, f] of Object.entries(foundMap || {})) {
    if (!f || (f.tomboEstrangeiroOk && !includeAccepted)) continue;
    const id = normalizePatrimonioId(f.patrimonioId || rawId);
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const item = itemById.get(id) || null;
    const ownerUnitId = item?.unidadeId || "";
    const foundUnitId = f.unidadeId || "";
    const local = localById.get(f.localId);
    const localUnitIds = Array.isArray(local?.unidadeIds)
      ? local.unidadeIds.filter(Boolean)
      : local?.unidadeId
        ? [local.unidadeId]
        : [];
    const unitFieldMismatch = !!(ownerUnitId && foundUnitId && ownerUnitId !== foundUnitId);
    const localUnitMismatch = !!(ownerUnitId && localUnitIds.length && !localUnitIds.includes(ownerUnitId));
    const joinedAtSameLocation = !!(
      localUnitIds.length > 1 &&
      ownerUnitId && localUnitIds.includes(ownerUnitId) &&
      (!foundUnitId || localUnitIds.includes(foundUnitId))
    );

    if ((!unitFieldMismatch && !localUnitMismatch) || joinedAtSameLocation) continue;

    const reasons = [];
    if (unitFieldMismatch) reasons.push("Unidade do registro difere da unidade do tombamento");
    if (localUnitMismatch) reasons.push("Local vinculado a outra unidade no cadastro");
    const existing = byId.get(id);
    const localUnidadeLabel = localUnitIds
      .map((localUnitId) => unitById.get(localUnitId)?.nome || localUnitId)
      .filter(Boolean)
      .join(" · ");
    byId.set(id, {
      ...(existing || {}),
      id,
      f,
      item: item || existing?.item || null,
      tomboLabel: f.tomboReferencia || item?.patrimonioLabel || existing?.tomboLabel || id,
      unidadeEncontrada: localUnitMismatch
        ? localUnidadeLabel || "Unidade do local"
        : f.unidadeNome || unitById.get(foundUnitId)?.nome || foundUnitId || localUnidadeLabel || "Unidade do local",
      unidadeRegistro: f.unidadeNome || unitById.get(foundUnitId)?.nome || foundUnitId || "Não informada",
      temRegistroInventario: true,
      local,
      reasons: [...new Set([...(existing?.reasons || []), ...reasons])],
      detectedBy: "unidade_local",
    });
  }

  return [...byId.values()].filter((row) => includeAccepted || !row.f?.tomboEstrangeiroOk);
}
