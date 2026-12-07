/**
 * Importa um inventário levantado fora do app (CSV + fotos) para uma unidade,
 * gravando exatamente como o app grava um item "Sem tombo" (S/T):
 *   - foto no Firebase Storage em semcas/inventario/<id>_<ts>_0.jpg
 *   - linha em `manuais` (patrimonio_label "S/T", semTombo, idInterno…)
 *   - linha em `inventario` (estado, local, obs, marca, origem, fotos…)
 *   - registro em `auditoria` (create/manuais)
 *   - locais novos na mesma sessão da unidade; locais de mesmo nome são reaproveitados
 *   - se a unidade já foi finalizada, atualiza as contagens da finalização
 *
 * Uso:
 *   node scripts/importar-inventario.mjs --pasta "C:\...\Inventario_Casa" --unidade u_140_39
 *       → SIMULAÇÃO: mostra o que seria feito, não grava nada.
 *   node scripts/importar-inventario.mjs --pasta ... --unidade u_140_39 --aplicar
 *       → pede e-mail e senha (digitados por você) e grava.
 *
 * Opções:
 *   --local "Nome no CSV=Nome no sistema"   renomeia/associa um local (pode repetir)
 *   --estado "A avaliar=Regular"            troca um estado inválido (pode repetir)
 *   --data 03/12/2026                       data do levantamento (padrão: hoje)
 *
 * CSV (separado por ";", UTF-8): Nº; Nome do item; Tombo; Marca;
 *   Estado de conservação; Local; Observação; Foto
 * Rodar de novo é seguro: itens já importados (mesma pasta + Nº) são pulados.
 */
import { readFileSync, existsSync, writeFileSync } from "fs";
import { resolve, dirname, basename, join } from "path";
import { fileURLToPath } from "url";
import { randomUUID } from "crypto";
import readline from "readline";
import XLSX from "xlsx";
import { inferEspecieFromDesc } from "../src/utils/itemHelpers.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ESTADOS = ["Novo", "Ótimo", "Bom", "Regular", "Ruim", "Inservível"];

// ─── Ambiente ───────────────────────────────────────────────────────────────
function loadEnv() {
  const p = resolve(ROOT, ".env");
  if (!existsSync(p)) return;
  for (const line of readFileSync(p, "utf8").split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const i = t.indexOf("=");
    if (i < 0) continue;
    const k = t.slice(0, i).trim();
    if (!process.env[k]) process.env[k] = t.slice(i + 1).trim();
  }
}
loadEnv();
const SB_URL = process.env.VITE_SUPABASE_URL;
const SB_ANON = process.env.VITE_SUPABASE_ANON_KEY;
const FB_KEY = process.env.VITE_FB_API_KEY;
const BUCKET = process.env.VITE_FB_STORAGE_BUCKET;
const STORAGE_BASE = `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o`;

// ─── Argumentos ─────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const out = { local: [], estado: [], aplicar: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--aplicar") out.aplicar = true;
    else if (a === "--pasta") out.pasta = argv[++i];
    else if (a === "--unidade") out.unidade = argv[++i];
    else if (a === "--data") out.data = argv[++i];
    else if (a === "--local") out.local.push(argv[++i]);
    else if (a === "--estado") out.estado.push(argv[++i]);
    else throw new Error(`Opção desconhecida: ${a}`);
  }
  if (!out.pasta || !out.unidade) throw new Error("Informe --pasta e --unidade");
  return out;
}
const pairs = (list) =>
  Object.fromEntries(
    list.map((s) => {
      const i = s.indexOf("=");
      if (i < 0) throw new Error(`Use "origem=destino": ${s}`);
      return [norm(s.slice(0, i)), s.slice(i + 1).trim()];
    })
  );

// ─── Utilidades ─────────────────────────────────────────────────────────────
function norm(s) {
  return String(s || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/\s*\/\s*/g, "/")
    .trim();
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let q = false;
  const s = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ";") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((v) => v.trim())) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((v) => v.trim())) rows.push(row);
  const [hdr, ...data] = rows;
  return data.map((r) => Object.fromEntries(hdr.map((h, i) => [h.trim(), String(r[i] ?? "").trim()])));
}

const MARCA_VAZIA = new Set(["nao identificada", "nao informado", "nao informada", "sem marca", "-", ""]);
const TOMBO_VAZIO = new Set(["sem tombo", "sem tombo visivel", "s/t", "st", ""]);

/** Converte uma linha do CSV no que o app grava num item Sem tombo. */
function mapRow(r, { estadoMap }) {
  const num = String(r["Nº"] || r["N"] || "").padStart(2, "0");
  const desc = r["Nome do item"];
  const notas = [];
  const obsCsv = r["Observação"] || "";

  // Tombo: tudo aqui entra como S/T; o que foi visto na etiqueta vai na observação.
  const tomboRaw = r["Tombo"] || "";
  const tomboN = norm(tomboRaw);
  let tomboReferencia = "";
  if (!TOMBO_VAZIO.has(tomboN)) {
    if (/^\d{5,9}$/.test(tomboRaw.replace(/\D/g, "")) && tomboRaw.replace(/\D/g, "").length === tomboRaw.replace(/[\s./-]/g, "").length) {
      tomboReferencia = tomboRaw.trim();
      notas.push(`Tombo anotado: ${tomboRaw.trim()} (conferir)`);
    } else if (tomboN === "ilegivel") notas.push("Tombo ilegível na etiqueta");
    else if (tomboN === "verificar") notas.push("Possível tombo: verificar etiqueta");
    else notas.push(`Tombo: ${tomboRaw}`);
  }

  // Marca: "Não identificada" fica vazio; "(confirmar)" vira nota.
  let marca = r["Marca"] || "";
  if (/\(confirmar\)/i.test(marca)) {
    marca = marca.replace(/\(confirmar\)/i, "").trim();
    notas.push(`Marca ${marca} a confirmar`);
  }
  if (MARCA_VAZIA.has(norm(marca))) marca = "";

  // Estado: precisa ser um dos estados do app.
  const estadoCsv = r["Estado de conservação"] || "";
  let estado = ESTADOS.find((e) => norm(e) === norm(estadoCsv)) || estadoMap[norm(estadoCsv)] || "";
  if (estado && norm(estado) !== norm(estadoCsv)) notas.push(`Estado ${estadoCsv.toLowerCase()}`);

  const origem = /doa[cç][aã]o/i.test(`${obsCsv} ${tomboRaw}`) ? "Doação" : "Próprio";

  const obs = [obsCsv, ...notas].filter(Boolean).join("; ");
  return {
    num,
    desc,
    estado,
    estadoCsv,
    marca,
    origem,
    obs,
    tomboReferencia,
    localCsv: r["Local"] || "",
    foto: r["Foto"] || "",
  };
}

// ─── Supabase / Firebase (REST) ─────────────────────────────────────────────
let TOKEN = null; // ID token Firebase do usuário (aceito pelo Supabase)

async function sb(path, { method = "GET", body, prefer } = {}) {
  const headers = {
    apikey: SB_ANON,
    Authorization: `Bearer ${TOKEN || SB_ANON}`,
    "Content-Type": "application/json",
  };
  if (prefer) headers.Prefer = prefer;
  const r = await fetch(`${SB_URL}/rest/v1/${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const txt = await r.text();
  if (!r.ok) throw new Error(`Supabase ${method} ${path.split("?")[0]}: ${r.status} ${txt}`);
  return txt ? JSON.parse(txt) : null;
}
const upsert = (table, row) => sb(table, { method: "POST", body: row, prefer: "resolution=merge-duplicates,return=minimal" });

async function login(email, password) {
  const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${FB_KEY}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  const d = await r.json();
  if (d.error) throw new Error(`Login falhou: ${d.error.message}`);
  return { token: d.idToken, uid: d.localId, email: d.email, nome: d.email.split("@")[0].toUpperCase() };
}

async function uploadFoto(filePath, id) {
  const buf = readFileSync(filePath);
  const objectPath = `semcas/inventario/${id}_${Date.now()}_0.jpg`;
  const enc = encodeURIComponent(objectPath);
  const r = await fetch(`${STORAGE_BASE}?uploadType=media&name=${enc}`, {
    method: "POST",
    headers: { "Content-Type": "image/jpeg", Authorization: `Bearer ${TOKEN}` },
    body: buf,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Upload da foto falhou: ${j?.error?.message || r.status}`);
  let dl = String(j?.downloadTokens || j?.metadata?.firebaseStorageDownloadTokens || "").split(",")[0];
  if (!dl) {
    dl = randomUUID();
    const p = await fetch(`${STORAGE_BASE}/${enc}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ metadata: { firebaseStorageDownloadTokens: dl } }),
    });
    if (!p.ok) dl = "";
  }
  return dl ? `${STORAGE_BASE}/${enc}?alt=media&token=${dl}` : `${STORAGE_BASE}/${enc}?alt=media`;
}

function ask(question, { hidden = false } = {}) {
  return new Promise((res) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) {
      rl._writeToOutput = (s) => {
        if (s.includes(question)) rl.output.write(s);
        else rl.output.write("*");
      };
    }
    rl.question(question, (a) => {
      rl.close();
      if (hidden) process.stdout.write("\n");
      res(a.trim());
    });
  });
}

// ─── Planilha base: nome da unidade e espécies oficiais ─────────────────────
function lerPlanilha(unidadeId) {
  const wb = XLSX.readFile(resolve(ROOT, "public/patrimonio_por_unidade.xlsx"));
  const raw = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: "" });
  const especies = new Set();
  let nome = "";
  let hdrs = null;
  for (const row of raw) {
    const f = String(row[0] || "").trim();
    const m = f.match(/^([\d.]+)\s*-\s*(.+)$/);
    if (m && !f.startsWith("Total") && /^\d{1,3}(\.\d+)?$/.test(m[1])) {
      if (`u_${m[1].replace(/\./g, "_")}` === unidadeId) nome = f;
      hdrs = null;
    } else if (f === "Patrimônio") hdrs = row.map((h) => String(h).trim());
    else if (hdrs) {
      const e = String(row[hdrs.indexOf("Espécie")] || "").trim();
      if (e) especies.add(e);
    }
  }
  return { nome, especies: [...especies] };
}

// ─── Principal ──────────────────────────────────────────────────────────────
async function main() {
  const args = parseArgs(process.argv.slice(2));
  const pasta = resolve(args.pasta);
  const fonte = basename(pasta);
  // Opções também podem vir de <pasta>/importacao.json (aceita acentos, ao
  // contrário da linha de comando de alguns terminais):
  //   { "unidade": "u_140_39", "data": "03/12/2026",
  //     "locais": { "Nome no CSV": "Nome no sistema" }, "estados": { "A avaliar": "Regular" } }
  const cfgPath = join(pasta, "importacao.json");
  const cfg = existsSync(cfgPath) ? JSON.parse(readFileSync(cfgPath, "utf8").replace(/^﻿/, "")) : {};
  const toPairs = (obj) => Object.entries(obj || {}).map(([k, v]) => `${k}=${v}`);
  const localMap = pairs([...toPairs(cfg.locais), ...args.local]);
  const estadoMap = pairs([...toPairs(cfg.estados), ...args.estado]);
  const dataLev = args.data || cfg.data || new Date().toLocaleDateString("pt-BR");
  if (cfg.unidade && cfg.unidade !== args.unidade) throw new Error(`importacao.json é da unidade ${cfg.unidade}, não ${args.unidade}`);

  const { nome: unidadeNome, especies } = lerPlanilha(args.unidade);
  if (!unidadeNome) throw new Error(`Unidade ${args.unidade} não está na planilha base`);

  const linhas = parseCsv(readFileSync(join(pasta, "inventario.csv"), "utf8"));
  const itens = linhas.map((r) => mapRow(r, { estadoMap }));

  // Estado atual no banco
  const locais = await sb(`locais?select=id,nome,session_id&unidade_id=eq.${args.unidade}`);
  const invUnidade = await sb(`inventario?select=patrimonio_id,extras&unidade_id=eq.${args.unidade}`);
  const fins = await sb(`finalizacoes?select=*&unidade_ids=cs.${encodeURIComponent(JSON.stringify([args.unidade]))}`);
  const fin = (fins || []).find((f) => f.status === "finalizado") || null;
  const sessionId = fin?.session_id || locais.find((l) => l.session_id)?.session_id || "";
  const jaImportados = new Map(
    invUnidade
      .filter((r) => r.extras?.importacao?.fonte === fonte)
      .map((r) => [String(r.extras.importacao.item), r.patrimonio_id])
  );

  // Locais: mesmo nome (sem acento/maiúscula) = mesmo local
  const porNome = new Map(locais.map((l) => [norm(l.nome), l]));
  const planoLocais = new Map();
  for (const it of itens) {
    const k = norm(it.localCsv);
    if (planoLocais.has(k)) continue;
    const alvo = localMap[k] || it.localCsv;
    const existente = porNome.get(norm(alvo));
    planoLocais.set(k, existente ? { ...existente, novo: false } : { id: null, nome: alvo, novo: true });
  }

  // Validação
  const erros = [];
  for (const it of itens) {
    if (!it.desc) erros.push(`Item ${it.num}: sem nome`);
    if (!it.estado) erros.push(`Item ${it.num}: estado "${it.estadoCsv}" não existe no sistema (use --estado "${it.estadoCsv}=Regular", por exemplo)`);
    if (!it.foto || !existsSync(join(pasta, "fotos", it.foto))) erros.push(`Item ${it.num}: foto não encontrada (${it.foto})`);
  }

  // Relatório
  console.log(`\nUnidade: ${unidadeNome} (${args.unidade})`);
  console.log(`Fonte: ${pasta}  ·  ${itens.length} itens  ·  data do levantamento ${dataLev}`);
  console.log(fin ? `Finalização: ${fin.id} (${fin.status}) — contagens serão atualizadas` : "Unidade não finalizada");
  console.log("\nLocais:");
  for (const [k, l] of planoLocais) {
    const n = itens.filter((i) => norm(i.localCsv) === k).length;
    const csvNome = itens.find((i) => norm(i.localCsv) === k).localCsv;
    console.log(`  ${l.novo ? "NOVO     " : "EXISTENTE"} ${l.nome}${l.id ? ` (${l.id})` : ""}${norm(csvNome) !== norm(l.nome) ? `  ← "${csvNome}"` : ""}  · ${n} itens`);
  }
  console.log("\nItens (todos como Sem tombo / S/T):");
  for (const it of itens) {
    const esp = inferEspecieFromDesc(it.desc, especies);
    const skip = jaImportados.has(it.num) ? "  [JÁ IMPORTADO — pula]" : "";
    console.log(`  ${it.num} ${esp.padEnd(14)} ${it.estado.padEnd(9)} ${it.origem === "Doação" ? "DOAÇÃO " : ""}${it.desc.slice(0, 60)}${skip}`);
    if (it.marca || it.obs) console.log(`       ${it.marca ? `marca: ${it.marca}  ` : ""}${it.obs ? `obs: ${it.obs}` : ""}`);
  }
  if (erros.length) {
    console.log("\nPROBLEMAS (nada será gravado até corrigir):");
    erros.forEach((e) => console.log("  - " + e));
    process.exitCode = 1;
    return;
  }
  const pendentes = itens.filter((it) => !jaImportados.has(it.num));
  if (!args.aplicar) {
    console.log(`\nSIMULAÇÃO: nada foi gravado. ${pendentes.length} itens seriam importados. Rode de novo com --aplicar para gravar.\n`);
    return;
  }
  if (!pendentes.length) {
    console.log("\nTodos os itens já foram importados. Nada a fazer.\n");
    return;
  }

  // ─── Gravação ─────────────────────────────────────────────────────────────
  console.log("\nEntre com o seu usuário do sistema:");
  const email = await ask("E-mail: ");
  const senha = await ask("Senha: ", { hidden: true });
  const user = await login(email, senha);
  TOKEN = user.token;
  console.log(`Logado como ${user.nome}\n`);

  for (const [k, l] of planoLocais) {
    if (!l.novo) continue;
    const id = `loc_${Date.now()}`;
    await upsert("locais", {
      id,
      nome: l.nome,
      desc: "",
      session_id: sessionId,
      unidade_ids: [args.unidade],
      unidade_id: args.unidade,
      criado_em: new Date().toISOString(),
    });
    planoLocais.set(k, { ...l, id, novo: false });
    console.log(`Local criado: ${l.nome} (${id})`);
    await new Promise((r) => setTimeout(r, 5)); // ids loc_<ms> únicos
  }

  const log = [];
  let ok = 0;
  for (const it of pendentes) {
    const id = `ST_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const idInterno = randomUUID();
    const especie = inferEspecieFromDesc(it.desc, especies);
    const localId = planoLocais.get(norm(it.localCsv)).id;
    try {
      const url = await uploadFoto(join(pasta, "fotos", it.foto), id);
      await upsert("manuais", {
        id,
        unidade_id: args.unidade,
        patrimonio_label: "S/T",
        data: dataLev,
        especie,
        descricao: it.desc,
        marca: it.marca,
        fornecedor: "",
        empenho: "",
        nf: "",
        data_nf: "",
        tipo_entrada: "Próprio",
        valor: 0,
        valor_atual: 0,
        extras: { isManual: true, semTombo: true, idInterno, tipoRegistro: "Manual", identificadoPorFoto: true },
      });
      const now = new Date();
      await upsert("inventario", {
        patrimonio_id: id,
        unidade_id: args.unidade,
        unidade_nome: unidadeNome,
        estado: it.estado,
        situacao: "Em uso",
        local_id: localId,
        obs: it.obs,
        marca: it.marca,
        origem: it.origem,
        foto_urls: [url],
        data: dataLev,
        hora: now.toLocaleTimeString("pt-BR"),
        usuario: user.nome,
        email: user.email,
        ultima_atualizacao: now.toISOString(),
        is_manual: true,
        sem_tombo: true,
        identificado_por_foto: true,
        descricao_edit: it.desc,
        tombo_referencia: it.tomboReferencia,
        extras: {
          user: user.nome,
          idInterno,
          tipoRegistro: "Manual",
          importacao: { fonte, item: it.num, arquivo: it.foto, em: now.toISOString() },
        },
      });
      await upsert("auditoria", {
        id: `${id}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        acao: "create",
        colecao: "manuais",
        doc_id: id,
        uid: user.uid,
        criado_em: now.toISOString(),
      });
      ok++;
      log.push({ item: it.num, id, local: planoLocais.get(norm(it.localCsv)).nome, ok: true });
      console.log(`  ✓ ${it.num} ${it.desc.slice(0, 50)} → ${id}`);
    } catch (e) {
      log.push({ item: it.num, id, ok: false, erro: e.message });
      console.log(`  ✗ ${it.num} ${it.desc.slice(0, 50)}: ${e.message}`);
    }
  }

  if (fin && ok > 0) {
    const s = fin.stats || {};
    const totalBens = (s.totalBens || 0) + ok;
    const totalFound = (s.totalFound || 0) + ok;
    const stats = { ...s, totalBens, totalFound, totalNE: Math.max(0, totalBens - totalFound), progresso: totalBens ? Math.round((totalFound / totalBens) * 100) : 0 };
    await sb(`finalizacoes?id=eq.${fin.id}`, { method: "PATCH", body: { stats }, prefer: "return=minimal" });
    console.log(`\nFinalização atualizada: ${totalFound}/${totalBens} (${stats.progresso}%)`);
  }

  const logPath = join(pasta, `importacao_${Date.now()}.json`);
  writeFileSync(logPath, JSON.stringify(log, null, 2));
  console.log(`\n${ok}/${pendentes.length} itens importados. Registro: ${logPath}\n`);
  if (ok < pendentes.length) process.exitCode = 1;
}

main().catch((e) => {
  console.error("\nERRO:", e.message);
  process.exit(1);
});
