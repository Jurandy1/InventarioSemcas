import React, { useMemo, useState } from "react";
import { PhotoThumb } from "../components/PhotoThumb.jsx";
import { getAcertoTombamentoEntries } from "../utils/acertoTombamento.js";

export function AcertoTombamentoPage({ todosItens = [], foundMap = {}, unidades = [], locais = [], isMob, cd, inp, bp, bs, onViewImage, onConfirm }) {
  const [search, setSearch] = useState("");
  const [showAccepted, setShowAccepted] = useState(false);

  const localById = useMemo(() => new Map((locais || []).map((local) => [local.id || local._id, local])), [locais]);
  const entries = useMemo(() => {
    return getAcertoTombamentoEntries({ todosItens, foundMap, unidades, locais, includeAccepted: showAccepted });
  }, [todosItens, foundMap, unidades, locais, showAccepted]);

  const filtered = useMemo(() => {
    const q = search.trim().toLocaleLowerCase("pt-BR");
    if (!q) return entries;
    return entries.filter((row) => [
      row.item?.descricao, row.f?.descricaoEdit, row.item?.especie, row.f?.especieEdit,
      row.tomboLabel, row.id, row.f?.unidadeNome, row.item?.unidadeNome,
      localById.get(row.f?.localId)?.nome, row.f?.tomboReferencia, row.unidadeEncontrada,
      row.origemRelatorioAtualizado, row.unidadeRegistro, row.unidadeRelatorioAtual,
    ].some((value) => String(value || "").toLocaleLowerCase("pt-BR").includes(q)));
  }, [entries, search, localById]);
  const transferidosRelatorio = entries.filter((row) => row.origemRelatorioAtualizado).length;

  return (
    <div>
      <div style={{ ...cd, marginBottom: 14 }}>
        <h2 style={{ margin: "0 0 6px", fontSize: 19 }}>Acerto de tombamento</h2>
        <p style={{ margin: "0 0 12px", color: "#64748b", fontSize: 12, lineHeight: 1.5 }}>
          Os tombos transferidos pelo relatório novo ficam listados aqui. Compare onde o item foi registrado/fotografado com a unidade atual do relatório.
        </p>
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar descrição, tombo, local ou unidade…" style={{ ...inp, flex: "1 1 260px" }} />
          <label style={{ display: "flex", gap: 7, alignItems: "center", color: "#475569", fontSize: 12 }}>
            <input type="checkbox" checked={showAccepted} onChange={(e) => setShowAccepted(e.target.checked)} /> Incluir divergências já conferidas
          </label>
        </div>
      </div>

      <div style={{ display: "flex", justifyContent: "space-between", margin: "0 2px 8px", color: "#64748b", fontSize: 11 }}>
        <span>{transferidosRelatorio} transferência(s) do relatório · Foto · Descrição · Tombamento · Local · Unidade registrada → unidade no relatório</span><strong>{filtered.length} registro(s)</strong>
      </div>

      {filtered.length === 0 ? (
        <div style={{ ...cd, textAlign: "center", padding: 34, color: "#64748b", fontSize: 13 }}>
          {search ? "Nenhum registro corresponde à busca." : "Nenhum tombamento pendente de acerto entre unidades."}
        </div>
      ) : (
        <div style={{ display: "grid", gap: 10 }}>
          {filtered.map((row) => {
            const f = row.f || {};
            const item = row.item || {};
            const image = f.fotoUrls?.[0] || f.fotoUrl || "";
            const local = row.local || localById.get(f.localId);
            const descricao = f.descricaoEdit || item.descricao || f.especieEdit || item.especie || "Descrição não informada";
            const id = String(f.patrimonioId || row.id);
            return (
              <article key={id} style={{ ...cd, display: "grid", gridTemplateColumns: isMob ? "1fr" : "90px minmax(180px, 1.5fr) repeat(4, minmax(120px, 1fr))", gap: 12, alignItems: "center", border: `1px solid ${f.tomboEstrangeiroOk ? "#cbd5e1" : "#fda4af"}` }}>
                <div>
                  <small style={{ display: "block", marginBottom: 4, color: "#64748b", fontWeight: 700 }}>FOTO</small>
                  {image ? <PhotoThumb src={image} size={isMob ? 76 : 82} onImageClick={() => onViewImage?.(image)} /> : <div style={{ width: 82, height: 70, borderRadius: 8, display: "grid", placeItems: "center", background: "#f1f5f9", color: "#64748b", fontSize: 10 }}>Sem foto</div>}
                </div>
                <div style={{ minWidth: 0 }}>
                  <small style={{ color: "#64748b", fontWeight: 700 }}>DESCRIÇÃO</small>
                  <p style={{ margin: "4px 0 0", color: "#0f172a", fontSize: 13, fontWeight: 700 }}>{descricao}</p>
                  {row.origemRelatorioAtualizado && <span style={{ display: "inline-block", marginTop: 6, padding: "3px 7px", borderRadius: 999, background: "#dbeafe", color: "#1d4ed8", fontSize: 10, fontWeight: 800 }}>{row.origemRelatorioAtualizado}</span>}
                  {row.reasons?.length > 0 && <p style={{ margin: "5px 0 0", color: "#be123c", fontSize: 10 }}>{row.reasons.join(" · ")}</p>}
                </div>
                <div><small style={{ color: "#64748b", fontWeight: 700 }}>TOMBAMENTO</small><p style={{ margin: "4px 0 0", fontSize: 12, fontWeight: 700 }}>{row.tomboLabel || id}{row.tomboLabel && row.tomboLabel !== id ? <span style={{ display: "block", color: "#64748b", fontSize: 10 }}>Registro: {id}</span> : null}</p></div>
                <div><small style={{ color: "#64748b", fontWeight: 700 }}>LOCAL DO REGISTRO / FOTO</small><p style={{ margin: "4px 0 0", fontSize: 12 }}>{local?.nome || f.localNome || "Local não informado"}</p></div>
                <div><small style={{ color: "#64748b", fontWeight: 700 }}>UNIDADE ONDE FOI REGISTRADO</small><p style={{ margin: "4px 0 0", fontSize: 12, fontWeight: 600 }}>{row.unidadeRegistro || row.unidadeEncontrada || f.unidadeNome || f.unidadeId || "Sem registro de inventário"}</p></div>
                <div><small style={{ color: "#64748b", fontWeight: 700 }}>UNIDADE NO RELATÓRIO ATUAL</small><p style={{ margin: "4px 0 0", fontSize: 12, fontWeight: 700, color: "#1d4ed8" }}>{row.unidadeRelatorioAtual || item.unidadeNome || item.unidadeId || "Não informada"}</p></div>
                {!row.temRegistroInventario && <p style={{ gridColumn: isMob ? "1 / -1" : "2 / -1", margin: 0, color: "#64748b", fontSize: 11 }}>Este tombo foi transferido no relatório, mas ainda não tem foto ou registro de inventário no sistema.</p>}
                {row.temRegistroInventario && !f.tomboEstrangeiroOk && onConfirm && <div style={{ gridColumn: isMob ? "1 / -1" : "2 / -1", display: "flex", justifyContent: "flex-end" }}><button type="button" style={{ ...bs, fontSize: 11, minHeight: 36 }} onClick={() => { if (window.confirm("Confirmar que este tombamento foi conferido e deve permanecer registrado nesta unidade/local?")) onConfirm(id, f); }}>Confirmar conferência</button></div>}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
