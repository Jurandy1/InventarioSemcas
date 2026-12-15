import { useCallback, useRef, useState } from "react";
import { loadUnidades } from "../utils/xlsx.js";
import { fsGetAll } from "../services/firebase.js";

async function mergeRemoteUnitData(baseUnits) {
  const units = (baseUnits || []).map((unit) => ({ ...unit, itens: [...(unit.itens || [])] }));
  const [manuais, locaisExtras] = await Promise.all([
    fsGetAll("manuais"),
    fsGetAll("locais", { pageSize: 1000 }),
  ]);

  const ids = new Set(units.map((unit) => unit.id));
  for (const local of locaisExtras || []) {
    if (local?.tipoRegistro !== "unidade_avulsa") continue;
    const id = local.id || local._id;
    if (!id || ids.has(id)) continue;
    ids.add(id);
    units.push({ id, nome: local.nome || "Unidade sem nome", itens: [], unidadeAvulsa: true });
  }

  const byUnit = new Map();
  for (const item of manuais || []) {
    const unidadeId = item.unidadeId;
    if (!unidadeId) continue;
    if (!byUnit.has(unidadeId)) byUnit.set(unidadeId, []);
    byUnit.get(unidadeId).push({
      id: item._id || item.id,
      ...(item.idInterno ? { idInterno: item.idInterno } : {}),
      ...(item.tipoRegistro ? { tipoRegistro: item.tipoRegistro } : {}),
      patrimonioLabel: item.patrimonioLabel ?? null,
      data: item.data || "",
      especie: item.especie || "",
      descricao: item.descricao || "",
      marca: item.marca || "",
      fornecedor: item.fornecedor || "",
      empenho: item.empenho || "",
      nf: item.nf || "",
      dataNF: item.dataNF || item.dataNf || "",
      tipoEntrada: item.tipoEntrada || "Próprio",
      valor: Number(item.valor || 0) || 0,
      valorAtual: Number(item.valorAtual || 0) || 0,
      ...(item.imei ? { imei: item.imei } : {}),
      isManual: true,
    });
  }

  for (const unit of units) {
    const extras = byUnit.get(unit.id);
    if (!extras?.length) continue;
    const existingIds = new Set((unit.itens || []).map((item) => item.id));
    for (const item of extras) {
      if (!existingIds.has(item.id)) unit.itens.push(item);
    }
  }
  return units;
}

export function useUnidades({ showT } = {}) {
  const [unidades, setUnidades] = useState([]);
  const [loadingXlsx, setLoadingXlsx] = useState(false);
  const loadVersionRef = useRef(0);

  const loadXlsx = useCallback(async (force = false) => {
    const version = ++loadVersionRef.current;
    setLoadingXlsx(true);
    try {
      // Mostra primeiro a planilha local/cacheada. Leituras do Supabase rodam
      // em paralelo em segundo plano no carregamento normal.
      const baseUnits = await loadUnidades(force);
      if (version === loadVersionRef.current) setUnidades(baseUnits);

      const enrichment = mergeRemoteUnitData(baseUnits);
      if (force) {
        const merged = await enrichment;
        if (version === loadVersionRef.current) setUnidades(merged);
        return merged;
      }

      enrichment
        .then((merged) => {
          if (version === loadVersionRef.current) setUnidades(merged);
        })
        .catch((e) => console.warn("Falha ao mesclar itens manuais:", e?.message || e));
      return baseUnits;
    } catch (e) {
      console.error("Error loading XLSX:", e);
      showT?.("Erro ao carregar patrimônios: " + (e?.message || "Erro"));
      return unidades;
    } finally {
      if (version === loadVersionRef.current) setLoadingXlsx(false);
    }
  }, [showT, unidades]);

  return { unidades, setUnidades, loadingXlsx, loadXlsx };
}
