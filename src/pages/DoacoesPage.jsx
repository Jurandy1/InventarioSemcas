import React, { useMemo, useState } from "react";
import { PhotoThumb } from "../components/PhotoThumb.jsx";
import { getFoundEntry, isItemInventariado } from "../utils/patrimonioId.js";

const GROUPS_PER_PAGE = 12;
const ITEMS_PER_PAGE = 10;

function getPhotos(foundEntry) {
  const photos = Array.isArray(foundEntry?.fotoUrls) ? foundEntry.fotoUrls : [];
  return [...photos, ...(foundEntry?.fotoUrl ? [foundEntry.fotoUrl] : [])].filter(Boolean);
}

function isDonation(item) {
  return String(item?.tipoEntrada || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase() === "doacao";
}

function donationStatus(item, foundMap, foundSet) {
  const found = getFoundEntry(item.id, foundMap) || foundMap?.[item.id] || null;
  const inventoried = isItemInventariado(item.id, foundSet);
  const photos = getPhotos(found);
  return { found, inventoried, photos };
}

function Pagination({ page, totalPages, onPage, label }) {
  if (totalPages <= 1) return null;
  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 12, padding: "12px 0 2px" }}>
      <button type="button" onClick={() => onPage(page - 1)} disabled={page <= 1} style={{ padding: "7px 12px", borderRadius: 8, border: "1px solid #cbd5e1", background: page <= 1 ? "#f1f5f9" : "#fff", cursor: page <= 1 ? "default" : "pointer" }}>Anterior</button>
      <span style={{ color: "#64748b", fontSize: 12 }}>{label} {page} de {totalPages}</span>
      <button type="button" onClick={() => onPage(page + 1)} disabled={page >= totalPages} style={{ padding: "7px 12px", borderRadius: 8, border: "1px solid #cbd5e1", background: page >= totalPages ? "#f1f5f9" : "#fff", cursor: page >= totalPages ? "default" : "pointer" }}>Próxima</button>
    </div>
  );
}

export function DoacoesPage({ todosItens = [], foundMap = {}, foundSet = new Set(), unidades = [], saveAtiva, onOpenItem, onViewImage, isMob, inp, cd, bs }) {
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("Todas");
  const [page, setPage] = useState(1);
  const [expandedKey, setExpandedKey] = useState("");
  const [itemPage, setItemPage] = useState(1);

  const groups = useMemo(() => {
    const grouped = new Map();
    for (const item of todosItens) {
      if (!isDonation(item)) continue;
      const nf = String(item.nf || "").trim();
      const fornecedor = String(item.fornecedor || "").trim();
      const data = String(item.data || "").trim();
      // Sem NF, use fornecedor e data para não juntar doações diferentes.
      const key = nf ? `nf:${nf}` : `sem-nf:${fornecedor}:${data}`;
      if (!grouped.has(key)) {
        grouped.set(key, { key, nf, itens: [], fornecedores: new Set(), datas: new Set() });
      }
      const group = grouped.get(key);
      group.itens.push(item);
      if (fornecedor) group.fornecedores.add(fornecedor);
      if (data) group.datas.add(data);
    }

    return [...grouped.values()].map((group) => {
      const status = group.itens.map((item) => donationStatus(item, foundMap, foundSet));
      const inventariados = status.filter((s) => s.inventoried).length;
      const comFoto = status.filter((s) => s.inventoried && s.photos.length > 0).length;
      const fornecedores = [...group.fornecedores];
      return {
        ...group,
        fornecedorLabel: fornecedores.length === 1 ? fornecedores[0] : fornecedores.length ? "Múltiplos fornecedores" : "Fornecedor não informado",
        dataLabel: [...group.datas].sort().join(" · ") || "Data não informada",
        inventariados,
        comFoto,
        pendentes: group.itens.length - inventariados,
      };
    }).sort((a, b) => {
      const aKey = a.nf ? `0-${a.nf}` : `1-${a.fornecedorLabel}-${a.dataLabel}`;
      const bKey = b.nf ? `0-${b.nf}` : `1-${b.fornecedorLabel}-${b.dataLabel}`;
      return aKey.localeCompare(bKey, "pt-BR", { numeric: true });
    });
  }, [todosItens, foundMap, foundSet]);

  const filteredGroups = useMemo(() => {
    const q = search.trim().toLocaleLowerCase("pt-BR");
    return groups.filter((group) => {
      if (statusFilter === "Pendentes" && group.pendentes === 0) return false;
      if (statusFilter === "Inventariadas" && group.inventariados === 0) return false;
      if (statusFilter === "Com foto" && group.comFoto === 0) return false;
      if (!q) return true;
      return [group.nf, group.fornecedorLabel, group.dataLabel, ...group.itens.flatMap((item) => [item.id, item.descricao, item.especie, item.unidadeNome])]
        .some((value) => String(value || "").toLocaleLowerCase("pt-BR").includes(q));
    });
  }, [groups, search, statusFilter]);

  const totals = useMemo(() => groups.reduce((acc, group) => ({
    itens: acc.itens + group.itens.length,
    inventariados: acc.inventariados + group.inventariados,
    comFoto: acc.comFoto + group.comFoto,
    pendentes: acc.pendentes + group.pendentes,
  }), { itens: 0, inventariados: 0, comFoto: 0, pendentes: 0 }), [groups]);

  const totalPages = Math.max(1, Math.ceil(filteredGroups.length / GROUPS_PER_PAGE));
  const currentPage = Math.min(page, totalPages);
  const pageGroups = filteredGroups.slice((currentPage - 1) * GROUPS_PER_PAGE, currentPage * GROUPS_PER_PAGE);
  const expandedGroup = filteredGroups.find((group) => group.key === expandedKey) || null;
  const expandedItems = expandedGroup ? expandedGroup.itens.filter((item) => {
    const { inventoried, photos } = donationStatus(item, foundMap, foundSet);
    if (statusFilter === "Pendentes") return !inventoried;
    if (statusFilter === "Inventariadas") return inventoried;
    if (statusFilter === "Com foto") return inventoried && photos.length > 0;
    return true;
  }) : [];
  const itemTotalPages = Math.max(1, Math.ceil(expandedItems.length / ITEMS_PER_PAGE));
  const currentItemPage = Math.min(itemPage, itemTotalPages);
  const pageItems = expandedItems.slice((currentItemPage - 1) * ITEMS_PER_PAGE, currentItemPage * ITEMS_PER_PAGE);

  const changeSearch = (value) => { setSearch(value); setPage(1); setItemPage(1); };
  const changeStatus = (value) => { setStatusFilter(value); setPage(1); setItemPage(1); };
  const openItem = (item) => {
    const unit = unidades.find((candidate) => candidate.id === item.unidadeId);
    if (unit) saveAtiva?.(unit);
    onOpenItem?.(item);
  };

  return (
    <div>
      <div style={{ ...cd, marginBottom: 12 }}>
        <h2 style={{ margin: "0 0 5px", fontSize: 19 }}>Doações</h2>
        <p style={{ margin: "0 0 12px", color: "#64748b", fontSize: 12 }}>Notas, fornecedores e datas das doações. Abra uma nota para ver os itens, fotos e pendências de inventário.</p>
        <div style={{ display: "grid", gridTemplateColumns: isMob ? "1fr 1fr" : "repeat(4, 1fr)", gap: 8 }}>
          {[["ITENS", totals.itens, "#0f172a"], ["INVENTARIADOS", totals.inventariados, "#15803d"], ["COM FOTO", totals.comFoto, "#1d4ed8"], ["PENDENTES", totals.pendentes, "#b45309"]].map(([label, value, color]) => (
            <div key={label} style={{ padding: "10px 12px", borderRadius: 10, background: "#f8fafc", border: "1px solid #e2e8f0" }}><small style={{ display: "block", color: "#64748b", fontWeight: 700, fontSize: 10 }}>{label}</small><strong style={{ display: "block", color, fontSize: 18, marginTop: 2 }}>{value.toLocaleString("pt-BR")}</strong></div>
          ))}
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: isMob ? "1fr" : "minmax(240px, 1fr) auto", gap: 8, marginBottom: 10 }}>
        <input value={search} onChange={(event) => changeSearch(event.target.value)} placeholder="Buscar NF, fornecedor, data, tombamento ou descrição…" style={inp} />
        <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
          {["Todas", "Pendentes", "Inventariadas", "Com foto"].map((filter) => <button key={filter} type="button" onClick={() => changeStatus(filter)} style={{ ...(bs || {}), background: statusFilter === filter ? "#1351b4" : "#fff", color: statusFilter === filter ? "#fff" : "#334155", padding: "7px 10px", fontSize: 11 }}>{filter}</button>)}
        </div>
      </div>

      <div style={{ display: "flex", justifyContent: "space-between", margin: "0 2px 8px", color: "#64748b", fontSize: 11 }}><span>{filteredGroups.length} grupo(s) de doação</span><strong>{filteredGroups.reduce((sum, group) => sum + group.itens.length, 0)} item(ns)</strong></div>

      {pageGroups.length === 0 ? <div style={{ ...cd, textAlign: "center", color: "#64748b", padding: 28 }}>Nenhuma doação corresponde à busca ou ao filtro.</div> : (
        <div style={{ display: "grid", gap: 9 }}>
          {pageGroups.map((group) => {
            const isExpanded = expandedKey === group.key;
            return (
              <section key={group.key} style={{ ...cd, padding: 0, overflow: "hidden" }}>
                <button type="button" aria-expanded={isExpanded} onClick={() => { setExpandedKey(isExpanded ? "" : group.key); setItemPage(1); }} style={{ display: "block", width: "100%", textAlign: "left", padding: 14, border: 0, background: "#fff", cursor: "pointer" }}>
                  <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                    <div style={{ minWidth: 180 }}>
                      <strong style={{ fontSize: 15, color: "#0f172a" }}>NF {group.nf || "Não informada"}</strong>
                      <div style={{ marginTop: 4, fontSize: 12, color: "#334155", fontWeight: 600 }}>{group.fornecedorLabel}</div>
                      <div style={{ marginTop: 3, fontSize: 11, color: "#64748b" }}>Data da doação: {group.dataLabel}</div>
                    </div>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap", fontSize: 10, fontWeight: 800 }}>
                      <span style={{ background: "#f1f5f9", color: "#334155", borderRadius: 99, padding: "5px 8px" }}>{group.itens.length} itens</span>
                      <span style={{ background: "#dcfce7", color: "#166534", borderRadius: 99, padding: "5px 8px" }}>{group.inventariados} inventariados</span>
                      <span style={{ background: "#dbeafe", color: "#1d4ed8", borderRadius: 99, padding: "5px 8px" }}>{group.comFoto} com foto</span>
                      <span style={{ background: "#fef3c7", color: "#92400e", borderRadius: 99, padding: "5px 8px" }}>{group.pendentes} pendentes</span>
                    </div>
                  </div>
                </button>

                {isExpanded && (
                  <div style={{ borderTop: "1px solid #e2e8f0", padding: 12, background: "#f8fafc" }}>
                    {pageItems.length === 0 ? <p style={{ margin: 4, color: "#64748b", fontSize: 12 }}>Nenhum item neste grupo com o filtro atual.</p> : (
                      <div style={{ display: "grid", gap: 7 }}>
                        {pageItems.map((item) => {
                          const { found, inventoried, photos } = donationStatus(item, foundMap, foundSet);
                          const image = photos[0] || "";
                          const status = !inventoried ? "Pendente" : image ? `Inventariado · ${photos.length} foto(s)` : "Inventariado · sem foto";
                          const statusStyle = !inventoried ? { bg: "#fef3c7", color: "#92400e" } : image ? { bg: "#dbeafe", color: "#1d4ed8" } : { bg: "#f1f5f9", color: "#475569" };
                          return (
                            <article key={item.id} onClick={() => openItem(item)} style={{ display: "grid", gridTemplateColumns: isMob ? "60px 1fr" : "64px minmax(180px, 1fr) auto", gap: 10, alignItems: "center", padding: 9, background: "#fff", border: "1px solid #e2e8f0", borderRadius: 10, cursor: "pointer" }}>
                              <div onClick={(event) => { if (image) { event.stopPropagation(); onViewImage?.(image); } }}>
                                {image ? <PhotoThumb src={image} size={56} onImageClick={() => onViewImage?.(image)} /> : <div style={{ width: 56, height: 50, borderRadius: 8, display: "grid", placeItems: "center", background: "#f1f5f9", color: "#64748b", fontSize: 9 }}>{inventoried ? "Sem foto" : "Pendente"}</div>}
                              </div>
                              <div style={{ minWidth: 0 }}>
                                <strong style={{ display: "block", color: "#0f172a", fontSize: 12, overflow: "hidden", textOverflow: "ellipsis" }}>{item.descricao || item.especie || "Descrição não informada"}</strong>
                                <span style={{ display: "block", marginTop: 3, color: "#64748b", fontSize: 10 }}>Tombo {item.id} · {item.unidadeNome || item.unidadeId || "Unidade não informada"}</span>
                              </div>
                              <span style={{ justifySelf: isMob ? "start" : "end", gridColumn: isMob ? "2" : "auto", borderRadius: 99, padding: "5px 8px", background: statusStyle.bg, color: statusStyle.color, fontSize: 10, fontWeight: 800 }}>{status}</span>
                            </article>
                          );
                        })}
                      </div>
                    )}
                    <Pagination page={currentItemPage} totalPages={itemTotalPages} onPage={setItemPage} label="Itens" />
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}
      <Pagination page={currentPage} totalPages={totalPages} onPage={(nextPage) => { setPage(nextPage); setExpandedKey(""); }} label="Grupos" />
    </div>
  );
}
