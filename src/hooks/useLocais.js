import { useCallback, useEffect, useRef, useState } from "react";
import { fsDel, fsSet } from "../services/firebase.js";
import { fetchLocaisForUnits, mergeLocaisRecords } from "../services/locaisLoad.js";
import { bumpCacheBuster, getCachedData, setCachedData } from "../utils/performance.js";
import { offlineManager } from "../services/features.js";
import { findLocalByNomeAndUnits } from "../utils/inventorySession.js";

export function useLocais() {
  const [locais, setLocais] = useState([]);
  const locaisRef = useRef([]);

  useEffect(() => {
    locaisRef.current = locais;
  }, [locais]);

  const loadLocais = useCallback(async (unitIds = [], options = {}) => {
    try {
      const cachedLocais = await getCachedData("locais");
      const memoryPrev = locaisRef.current || [];
      const basePrev =
        memoryPrev.length > 0
          ? memoryPrev
          : Array.isArray(cachedLocais) && cachedLocais.length > 0
            ? cachedLocais
            : [];
      if (memoryPrev.length === 0 && basePrev.length > 0) setLocais(basePrev);

      const ids = Array.isArray(unitIds) ? unitIds.filter(Boolean) : [];
      let incoming = [];
      if (!options.cacheOnly) {
        incoming = await fetchLocaisForUnits(ids, { localIds: options.localIds || [] });
      }

      // Escopo por unidade: não acumular locais de outras unidades/sessões na memória.
      const reqIds = Array.isArray(options.localIds) ? options.localIds : [];
      const scopedBase =
        ids.length > 0
          ? (basePrev || []).filter((l) => {
              const uids = Array.isArray(l.unidadeIds) ? l.unidadeIds : l.unidadeId ? [l.unidadeId] : [];
              return uids.some((uid) => ids.includes(uid)) || reqIds.includes(l.id || l._id);
            })
          : basePrev;
      const nextLocais = ids.length > 0 ? mergeLocaisRecords(scopedBase, incoming) : mergeLocaisRecords(basePrev, incoming);
      setLocais(nextLocais);
      await setCachedData("locais", nextLocais);
      return nextLocais;
    } catch {
      return locaisRef.current || [];
    }
  }, []);

  const createLocal = useCallback(async ({ nome, desc, sessionId, unidadeIds }, { updateQueueStatus } = {}) => {
    const nomeLimpo = String(nome || "").trim();
    const unitList = Array.isArray(unidadeIds) ? unidadeIds.filter(Boolean) : [];

    const reuse = (hit) => {
      if (!hit) return null;
      const id = hit.id || hit._id;
      return { ...hit, id, _id: id };
    };

    // Reaproveita sala já existente na unidade (mesma Recepção = mesmo local).
    let existing = reuse(findLocalByNomeAndUnits(locaisRef.current || [], nomeLimpo, unitList));
    if (existing) return existing;

    if (navigator.onLine && unitList.length) {
      try {
        const remote = await fetchLocaisForUnits(unitList);
        if (remote.length) {
          const next = mergeLocaisRecords(locaisRef.current || [], remote);
          setLocais(next);
          try {
            await setCachedData("locais", next);
          } catch {}
          existing = reuse(findLocalByNomeAndUnits(next, nomeLimpo, unitList));
          if (existing) return existing;
        }
      } catch {}
    }

    const id = `loc_${Date.now()}`;
    const localData = {
      nome: nomeLimpo,
      desc: desc || "",
      sessionId: sessionId || "",
      unidadeIds: unitList,
      unidadeId: unitList[0] || "",
      criadoEm: new Date().toISOString(),
    };
    const entry = { id, _id: id, ...localData };

    if (!navigator.onLine) {
      await offlineManager.queueOperation("save", {
        collection: "locais",
        docId: id,
        content: localData,
      });
      setLocais((prev) => [...prev, entry]);
      bumpCacheBuster();
      try {
        await setCachedData("locais", [...(locaisRef.current || []), entry]);
      } catch {}
      updateQueueStatus?.();
      return entry;
    }

    await fsSet("locais", id, localData);
    setLocais((prev) => [...prev, entry]);
    bumpCacheBuster();
    try {
      await setCachedData("locais", [...(locaisRef.current || []), entry]);
    } catch {}
    return entry;
  }, []);

  const createUnidadeMontada = useCallback(async ({ nome, unidadeIds = [] }) => {
    const nomeLimpo = String(nome || "").trim();
    const ids = [...new Set((unidadeIds || []).filter(Boolean))];
    if (!nomeLimpo) throw new Error("Informe o nome da unidade montada.");
    if (!ids.length) throw new Error("Selecione ao menos uma unidade do relatório.");
    const signature = [...ids].sort().join("|");
    const existing = (locaisRef.current || []).find((l) =>
      l.tipoRegistro === "unidade_montada" &&
      String(l.nome || "").trim().toLocaleLowerCase("pt-BR") === nomeLimpo.toLocaleLowerCase("pt-BR") &&
      [...(l.unidadeIds || [])].sort().join("|") === signature
    );
    if (existing) return existing;

    const id = `unim_${Date.now()}`;
    const data = {
      nome: nomeLimpo,
      desc: "Agrupamento físico de unidades do relatório. Os tombamentos permanecem vinculados às unidades de origem.",
      sessionId: "",
      unidadeIds: ids,
      unidadeId: ids[0],
      tipoRegistro: "unidade_montada",
      criadoEm: new Date().toISOString(),
    };
    const entry = { id, _id: id, ...data };
    if (!navigator.onLine) {
      await offlineManager.queueOperation("save", { collection: "locais", docId: id, content: data });
    } else {
      await fsSet("locais", id, data);
    }
    const next = mergeLocaisRecords(locaisRef.current || [], [entry]);
    locaisRef.current = next;
    setLocais(next);
    bumpCacheBuster();
    try { await setCachedData("locais", next); } catch {}
    return entry;
  }, []);

  const createUnidadeAvulsa = useCallback(async ({ nome }) => {
    const nomeLimpo = String(nome || "").trim();
    if (!nomeLimpo) throw new Error("Informe o nome da unidade.");
    const existing = (locaisRef.current || []).find((l) =>
      l.tipoRegistro === "unidade_avulsa" &&
      String(l.nome || "").trim().toLocaleLowerCase("pt-BR") === nomeLimpo.toLocaleLowerCase("pt-BR")
    );
    if (existing) return existing;

    const id = `unid_${Date.now()}`;
    const data = {
      nome: nomeLimpo,
      desc: "Unidade cadastrada manualmente, fora da planilha patrimonial.",
      sessionId: "",
      unidadeId: id,
      unidadeIds: [id],
      tipoRegistro: "unidade_avulsa",
      criadoEm: new Date().toISOString(),
    };
    const entry = { id, _id: id, ...data };
    if (!navigator.onLine) {
      await offlineManager.queueOperation("save", { collection: "locais", docId: id, content: data });
    } else {
      await fsSet("locais", id, data);
    }
    const next = mergeLocaisRecords(locaisRef.current || [], [entry]);
    locaisRef.current = next;
    setLocais(next);
    bumpCacheBuster();
    try { await setCachedData("locais", next); } catch {}
    return entry;
  }, []);

  const deleteLocal = useCallback(async (l, { updateQueueStatus } = {}) => {
    const id = l?.id || l?._id;
    if (!id) return;

    if (!navigator.onLine) {
      await offlineManager.queueOperation("delete", { collection: "locais", docId: id });
      setLocais((prev) => prev.filter((x) => (x.id || x._id) !== id));
      bumpCacheBuster();
      try {
        const next = (locaisRef.current || []).filter((x) => (x.id || x._id) !== id);
        await setCachedData("locais", next);
      } catch {}
      updateQueueStatus?.();
      return;
    }

    await fsDel("locais", id);
    setLocais((prev) => prev.filter((x) => (x.id || x._id) !== id));
    bumpCacheBuster();
    try {
      const next = (locaisRef.current || []).filter((x) => (x.id || x._id) !== id);
      await setCachedData("locais", next);
    } catch {}
  }, []);

  return { locais, setLocais, locaisRef, loadLocais, createLocal, createUnidadeMontada, createUnidadeAvulsa, deleteLocal };
}
