// Banco falso em memória para os modelos do Mongoose, com a semântica do MongoDB/Mongoose que o código usa:
// consultas com caminhos aninhados e em arrays ("membros.email"), operadores ($in, $nin, $exists, $gt/$gte/$lt/$lte,
// $ne, $or, $and, $regex), sort/limit/skip/select/lean, updateOne/updateMany/findOneAndUpdate/findByIdAndUpdate
// (upsert e new), $set/$unset/$inc/$push/$pull/$addToSet/$setOnInsert, deleteOne/deleteMany, countDocuments,
// bulkWrite, aggregate ($match + $group), defaults e _id de subdocumentos pelo próprio schema, validação no
// create/save, CastError em _id e datas inválidas (como o Mongoose faz) e aviso de caminho fora do schema.
import { Types } from "mongoose";

const ID = /^[a-f0-9]{24}$/i;

function pega(o: any, caminho: string) { return caminho.split(".").reduce((a, k) => (a == null ? undefined : a[k]), o); }
function poe(o: any, caminho: string, v: any) {
  const ks = caminho.split("."); let a = o;
  for (const k of ks.slice(0, -1)) { if (a[k] == null || typeof a[k] !== "object") a[k] = {}; a = a[k]; }
  a[ks[ks.length - 1]] = v;
}
function tira(o: any, caminho: string) {
  const ks = caminho.split("."); let a = o;
  for (const k of ks.slice(0, -1)) { if (a == null || typeof a !== "object") return; a = a[k]; }
  if (a && typeof a === "object") delete a[ks[ks.length - 1]];
}
const ehOid = (v: any) => v instanceof Types.ObjectId || v?._bsontype === "ObjectId" || v?._bsontype === "ObjectID";
const ehOp = (c: any) => c && typeof c === "object" && !Array.isArray(c) && !(c instanceof Date) && !ehOid(c) && !(c instanceof RegExp) && Object.keys(c).some((x) => x.startsWith("$"));
const norm = (v: any) => (ehOid(v) ? String(v) : v instanceof Date ? v.getTime() : v);
function igual(a: any, b: any): boolean {
  a = norm(a); b = norm(b);
  if (a === b) return true;
  if (a == null || b == null) return false;
  if (typeof a === "object" || typeof b === "object") return JSON.stringify(a) === JSON.stringify(b);
  return false;
}
function cmp(a: any, b: any): number | null {
  a = norm(a); b = norm(b);
  if (a == null || b == null) return null;
  if (typeof a !== typeof b) return null; // tipos diferentes não se comparam (como no MongoDB)
  return a < b ? -1 : a > b ? 1 : 0;
}
// Valores de um caminho, atravessando arrays (semântica de "membros.email").
function valores(o: any, partes: string[]): any[] {
  if (!partes.length) return [o];
  if (o == null || typeof o !== "object") return [undefined];
  const [k, ...resto] = partes;
  if (Array.isArray(o)) {
    if (/^\d+$/.test(k)) return valores(o[Number(k)], resto);
    const r = o.flatMap((el) => (el && typeof el === "object" ? valores(el, partes) : []));
    return r.length ? r : [undefined];
  }
  return valores(o[k], resto);
}
// Cada valor e, se for array, também os elementos.
const expandir = (vs: any[]) => vs.flatMap((v) => (Array.isArray(v) ? [v, ...v] : [v]));

class ErroCast extends Error { name = "CastError"; }

export function criarBate(schema?: any) {
  const tipo = (k: string) => schema?.path?.(k)?.instance as string | undefined;
  const castar = (k: string, v: any): any => {
    if (Array.isArray(v)) return v.map((x) => castar(k, x));
    if (v == null || v instanceof RegExp) return v;
    if (k === "_id" || k.endsWith("._id")) {
      if (ehOid(v)) return String(v);
      if (typeof v !== "string" || !ID.test(v)) throw new ErroCast(`Cast to ObjectId failed for value "${v}" at path "${k}"`);
      return v;
    }
    const t = tipo(k);
    if (t === "Date") {
      const d = v instanceof Date ? v : new Date(v);
      if (isNaN(d.getTime())) throw new ErroCast(`Cast to date failed for value "${v}" at path "${k}"`);
      return d;
    }
    if (t === "Number" && typeof v !== "number") {
      const n = Number(v);
      if (Number.isNaN(n)) throw new ErroCast(`Cast to Number failed for value "${v}" at path "${k}"`);
      return n;
    }
    if (t === "String" && typeof v !== "string" && !(typeof v === "object")) return String(v);
    return v;
  };
  const bate = (doc: any, filtro: any): boolean =>
    Object.entries(filtro || {}).every(([k, cond]: any) => {
      if (k === "$or") return cond.some((f: any) => bate(doc, f));
      if (k === "$and") return cond.every((f: any) => bate(doc, f));
      if (k === "$nor") return !cond.some((f: any) => bate(doc, f));
      if (k.startsWith("$")) throw new Error("falso: operador de topo não suportado " + k);
      const vs = valores(doc, k.split("."));
      const todos = expandir(vs);
      if (ehOp(cond)) {
        return Object.entries(cond).every(([op, x0]: any) => {
          if (op === "$exists") return vs.some((v) => v !== undefined) === Boolean(x0);
          if (op === "$options") return true;
          if (op === "$regex") { const re = x0 instanceof RegExp ? x0 : new RegExp(x0, cond.$options || ""); return todos.some((v) => typeof v === "string" && re.test(v)); }
          if (op === "$size") return vs.some((v) => Array.isArray(v) && v.length === x0);
          if (op === "$not") return !bate(doc, { [k]: x0 });
          if (op === "$elemMatch") return vs.some((v) => Array.isArray(v) && v.some((el) => bate(el, x0)));
          const x = castar(k, x0);
          if (op === "$in") return x.some((y: any) => (y === null ? todos.some((v) => v == null) : y instanceof RegExp ? todos.some((v) => typeof v === "string" && y.test(v)) : todos.some((v) => igual(v, y))));
          if (op === "$nin") return !x.some((y: any) => (y === null ? todos.some((v) => v == null) : todos.some((v) => igual(v, y))));
          if (op === "$ne") return x === null ? todos.every((v) => v != null) : !todos.some((v) => igual(v, x));
          if (op === "$eq") return x === null ? todos.some((v) => v == null) : todos.some((v) => igual(v, x));
          const t = (f: (c: number) => boolean) => todos.some((v) => { const c = cmp(v, x); return c !== null && f(c); });
          if (op === "$gt") return t((c) => c > 0);
          if (op === "$gte") return t((c) => c >= 0);
          if (op === "$lt") return t((c) => c < 0);
          if (op === "$lte") return t((c) => c <= 0);
          throw new Error("falso: operador não suportado " + op);
        });
      }
      if (cond instanceof RegExp) return todos.some((v) => typeof v === "string" && cond.test(v));
      const c = castar(k, cond);
      if (c === null) return todos.some((v) => v == null);
      return todos.some((v) => igual(v, c));
    });
  return bate;
}
const bateSemSchema = criarBate();
export const bate = bateSemSchema;

const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/;
const copia = (d: any) => (d === undefined ? d : JSON.parse(JSON.stringify(d), (_k, v) => (typeof v === "string" && ISO.test(v) ? new Date(v) : v)));

function ordenar(lista: any[], spec: any) {
  if (!spec) return lista;
  const campos: [string, number][] = typeof spec === "string"
    ? spec.split(/\s+/).filter(Boolean).map((s) => (s.startsWith("-") ? [s.slice(1), -1] : [s, 1]))
    : Object.entries(spec).map(([k, v]: any) => [k, v === -1 || v === "desc" || v === "descending" ? -1 : 1]);
  const rank = (v: any) => (v == null ? 0 : typeof v === "number" ? 1 : typeof v === "string" ? 2 : v instanceof Date ? 4 : 3);
  return [...lista].sort((a, b) => {
    for (const [k, dir] of campos) {
      const x = pega(a, k), y = pega(b, k);
      const rx = rank(x), ry = rank(y);
      let c = rx - ry;
      if (!c && rx) { const nx = norm(x), ny = norm(y); c = nx < ny ? -1 : nx > ny ? 1 : 0; }
      if (c) return c * dir;
    }
    return 0;
  });
}

function projetar(doc: any, sel: any) {
  if (!sel || !doc) return doc;
  const campos: [string, boolean][] = typeof sel === "string"
    ? sel.split(/\s+/).filter(Boolean).map((s) => (s.startsWith("-") ? [s.slice(1), false] : [s.replace(/^\+/, ""), true]))
    : Object.entries(sel).map(([k, v]: any) => [k, Boolean(v)]);
  const incl = campos.filter(([k, v]) => v && k !== "_id");
  if (incl.length) {
    const out: any = {};
    if (!campos.some(([k, v]) => k === "_id" && !v)) out._id = doc._id;
    for (const [k] of incl) { const v = pega(doc, k); if (v !== undefined) poe(out, k, v); }
    return out;
  }
  for (const [k] of campos) tira(doc, k);
  return doc;
}

class Consulta {
  private _sort: any; private _limit = 0; private _skip = 0; private _select: any; private _lean = false;
  constructor(private f: () => any, private opcoes: { lista?: () => any[]; unico?: boolean; hidratar?: (d: any, sel: any) => any } = {}) {}
  lean() { this._lean = true; return this; }
  sort(s: any) { this._sort = s; return this; }
  limit(n: number) { this._limit = n; return this; }
  skip(n: number) { this._skip = n; return this; }
  select(s: any) { this._select = s; return this; }
  session() { return this; }
  setOptions() { return this; }
  private rodar() {
    if (!this.opcoes.lista) return this.f();
    let l = ordenar(this.opcoes.lista(), this._sort);
    if (this._skip) l = l.slice(this._skip);
    if (this._limit) l = l.slice(0, this._limit);
    if (this.opcoes.unico) l = l.slice(0, 1);
    const saida = l.map((d) => projetar(copia(d), this._select));
    const pronto = this._lean || !this.opcoes.hidratar ? saida : saida.map((d) => this.opcoes.hidratar!(d, this._select));
    return this.opcoes.unico ? (pronto[0] ?? null) : pronto;
  }
  then(ok: any, erro: any) { try { return Promise.resolve(this.rodar()).then(ok, erro); } catch (e) { return Promise.reject(e).then(ok, erro); } }
  catch(erro: any) { return this.then((x: any) => x, erro); }
  finally(f: any) { return this.then((x: any) => { f(); return x; }, (e: any) => { f(); throw e; }); }
  exec() { return this.then((x: any) => x, (e: any) => { throw e; }); }
}

// Caminho existe no schema (ou fica dentro de um Mixed)?
function caminhoConhecido(schema: any, caminho: string) {
  if (!schema) return true;
  const partes = caminho.split(".").filter((p) => !/^\d+$/.test(p) && p !== "$");
  for (let i = 1; i <= partes.length; i++) {
    const p = partes.slice(0, i).join(".");
    const t = schema.path(p);
    if (t && (t.instance === "Mixed" || t.$isMongooseDocumentArray || t.instance === "Array")) {
      if (t.$isMongooseDocumentArray && i < partes.length) return caminhoConhecido(t.schema, partes.slice(i).join("."));
      return true;
    }
  }
  const full = partes.join(".");
  return schema.pathType(full) !== "adhocOrUndefined" || ["createdAt", "updatedAt", "_id", "__v"].includes(full);
}

export function falsificar(Modelo: any, padrao: Record<string, any> = {}) {
  const docs: any[] = [];
  const schema = Modelo.schema;
  const bate = criarBate(schema);
  const temTimestamps = Boolean(schema?.options?.timestamps);
  const avisos: string[] = [];
  const avisar = (op: string, k: string) => { const m = `${Modelo.modelName}: ${op} em caminho fora do schema "${k}"`; if (!avisos.includes(m)) { avisos.push(m); console.warn("⚠️ falso: " + m); } };

  // Molda pelo schema (defaults, _id de subdocumentos, campos fora do schema descartados) sem perder _id/datas.
  const moldar = (o: any, validar: boolean) => {
    const d = new Modelo(o);
    if (validar) { const e = d.validateSync(); if (e) throw e; }
    const obj = copia(d.toObject({ depopulate: true, minimize: false }));
    delete obj.__v;
    if (obj._id === undefined) obj._id = new Types.ObjectId().toString();
    return obj;
  };
  const indice = (id: any) => docs.findIndex((x) => String(x._id) === String(id));

  const hidratar = (c: any, sel?: any) => {
    if (!c) return c;
    for (const [k, v] of Object.entries(c)) {
      if (Array.isArray(v) && schema?.path(k)?.$isMongooseDocumentArray) Object.defineProperty(v, "id", { value: (x: any) => v.find((e: any) => String(e?._id) === String(x)) || null, configurable: true });
    }
    Object.defineProperty(c, "id", { get: () => String(c._id), configurable: true });
    Object.defineProperty(c, "save", {
      configurable: true,
      value: async () => {
        const i = indice(c._id);
        const novo = moldar({ ...(sel && i >= 0 ? docs[i] : {}), ...copia(c) }, true);
        if (temTimestamps) { novo.updatedAt = new Date(); if (!novo.createdAt) novo.createdAt = novo.updatedAt; }
        for (const k of Object.keys(c)) if (!(k in novo)) delete c[k];
        Object.assign(c, copia(novo));
        hidratar(c, sel);
        if (i >= 0) docs[i] = novo; else docs.push(novo);
        return c;
      },
    });
    Object.defineProperty(c, "toObject", { value: () => copia({ ...c }), configurable: true });
    Object.defineProperty(c, "toJSON", { value: () => ({ ...c }), configurable: true });
    Object.defineProperty(c, "get", { value: (k: string) => pega(c, k), configurable: true });
    Object.defineProperty(c, "set", { value: (k: string, v: any) => poe(c, k, v), configurable: true });
    Object.defineProperty(c, "markModified", { value: () => undefined, configurable: true });
    return c;
  };

  const aplicar = (doc: any, upd: any, inserindo: boolean) => {
    const ops = Object.keys(upd || {}).some((k) => k.startsWith("$")) ? upd : { $set: upd };
    for (const op of Object.keys(ops)) {
      if (!["$set", "$unset", "$inc", "$push", "$pull", "$addToSet", "$setOnInsert", "$min", "$max"].includes(op)) throw new Error("falso: operador de update não suportado " + op);
      for (const k of Object.keys(ops[op] || {})) if (!caminhoConhecido(schema, k)) avisar(op, k);
    }
    if (inserindo) for (const [k, v] of Object.entries(ops.$setOnInsert || {})) poe(doc, k, copia(v));
    for (const [k, v] of Object.entries(ops.$set || {})) poe(doc, k, copia(v));
    for (const k of Object.keys(ops.$unset || {})) tira(doc, k);
    for (const [k, v] of Object.entries(ops.$inc || {})) poe(doc, k, (Number(pega(doc, k)) || 0) + (v as number));
    for (const [k, v] of Object.entries(ops.$min || {})) { const a = pega(doc, k); if (a === undefined || (cmp(v, a) ?? 1) < 0) poe(doc, k, copia(v)); }
    for (const [k, v] of Object.entries(ops.$max || {})) { const a = pega(doc, k); if (a === undefined || (cmp(v, a) ?? -1) > 0) poe(doc, k, copia(v)); }
    for (const [k, v] of Object.entries(ops.$push || {}) as any) {
      const arr = pega(doc, k) || []; const novos = v && v.$each ? v.$each : [v];
      let r = [...arr, ...copia(novos)]; if (v && typeof v.$slice === "number") r = v.$slice < 0 ? r.slice(v.$slice) : r.slice(0, v.$slice);
      poe(doc, k, r);
    }
    for (const [k, v] of Object.entries(ops.$addToSet || {}) as any) {
      const arr = [...(pega(doc, k) || [])]; for (const x of v && v.$each ? v.$each : [v]) if (!arr.some((y: any) => igual(y, x))) arr.push(copia(x));
      poe(doc, k, arr);
    }
    for (const [k, v] of Object.entries(ops.$pull || {}) as any) {
      const arr = pega(doc, k); if (!Array.isArray(arr)) continue;
      poe(doc, k, arr.filter((el: any) => (ehOp(v) || (v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date) && !ehOid(v)) ? !(ehOp(v) ? bateSemSchema({ x: el }, { x: v }) : bateSemSchema(el, v)) : !igual(el, v))));
    }
    if (temTimestamps) { doc.updatedAt = new Date(); if (inserindo && !doc.createdAt) doc.createdAt = doc.updatedAt; }
  };

  const inserirUpsert = (f: any, upd: any) => {
    const base: any = copia(padrao);
    for (const [k, v] of Object.entries(f || {})) if (!k.startsWith("$") && !ehOp(v)) poe(base, k, ehOid(v) ? String(v) : copia(v));
    const d = moldar(base, false);
    aplicar(d, upd, true);
    // Subdocumentos e defaults de campos criados pelo update.
    const final = moldar(d, false);
    docs.push(final);
    return final;
  };

  const atualizarUm = (f: any, upd: any, op: any = {}) => {
    const d = docs.find((x) => bate(x, f));
    if (d) { aplicar(d, upd, false); return { d, inserido: false }; }
    if (op.upsert) return { d: inserirUpsert(f, upd), inserido: true };
    return { d: null, inserido: false };
  };

  const achar = (f: any) => () => docs.filter((d) => bate(d, f));
  const porId = (id: any) => () => { if (id != null && !ehOid(id) && !ID.test(String(id))) throw new ErroCast(`Cast to ObjectId failed for value "${id}" at path "_id"`); return docs.filter((d) => String(d._id) === String(id)); };

  Object.assign(Modelo, {
    _docs: docs,
    _avisos: avisos,
    find: (f: any = {}) => new Consulta(() => null, { lista: achar(f), hidratar }),
    findOne: (f: any = {}) => new Consulta(() => null, { lista: achar(f), unico: true, hidratar }),
    findById: (id: any) => new Consulta(() => null, { lista: porId(id), unico: true, hidratar }),
    exists: (f: any) => new Consulta(() => { const d = docs.find((x) => bate(x, f)); return d ? { _id: d._id } : null; }),
    countDocuments: (f: any = {}) => new Consulta(() => docs.filter((d) => bate(d, f)).length),
    estimatedDocumentCount: () => new Consulta(() => docs.length),
    distinct: (campo: string, f: any = {}) => new Consulta(() => { const s: any[] = []; for (const d of docs.filter((x) => bate(x, f))) for (const v of expandir(valores(d, campo.split("."))).filter((v) => v !== undefined && !Array.isArray(v))) if (!s.some((y) => igual(y, v))) s.push(v); return copia(s); }),
    create: async (o: any) => {
      if (Array.isArray(o)) return Promise.all(o.map((x) => Modelo.create(x)));
      const d = moldar({ ...copia(padrao), ...copia(o) }, true);
      if (temTimestamps) { d.createdAt = d.createdAt || new Date(); d.updatedAt = d.updatedAt || d.createdAt; }
      if (docs.some((x) => String(x._id) === String(d._id))) throw Object.assign(new Error("E11000 duplicate key _id"), { code: 11000 });
      docs.push(d);
      return hidratar(copia(d));
    },
    insertMany: async (lista: any[]) => Promise.all(lista.map((x) => Modelo.create(x))),
    updateOne: (f: any, upd: any, op: any = {}) => new Consulta(() => {
      const { d, inserido } = atualizarUm(f, upd, op);
      return { acknowledged: true, matchedCount: d && !inserido ? 1 : 0, modifiedCount: d && !inserido ? 1 : 0, upsertedCount: inserido ? 1 : 0, upsertedId: inserido ? d._id : null };
    }),
    updateMany: (f: any, upd: any, op: any = {}) => new Consulta(() => {
      const alvo = docs.filter((x) => bate(x, f));
      for (const d of alvo) aplicar(d, upd, false);
      if (!alvo.length && op.upsert) { const d = inserirUpsert(f, upd); return { acknowledged: true, matchedCount: 0, modifiedCount: 0, upsertedCount: 1, upsertedId: d._id }; }
      return { acknowledged: true, matchedCount: alvo.length, modifiedCount: alvo.length, upsertedCount: 0 };
    }),
    findOneAndUpdate: (f: any, upd: any, op: any = {}) => new Consulta(() => null, {
      unico: true, hidratar,
      lista: () => {
        const antes = docs.find((x) => bate(x, f));
        const copiaAntes = antes ? copia(antes) : null;
        const { d } = atualizarUm(f, upd, op);
        if (!d) return [];
        return [op.new || op.returnDocument === "after" ? d : copiaAntes].filter(Boolean);
      },
    }),
    findByIdAndUpdate: (id: any, upd: any, op: any = {}) => { porId(id); return Modelo.findOneAndUpdate({ _id: String(id) }, upd, op); },
    findOneAndDelete: (f: any) => new Consulta(() => { const i = docs.findIndex((x) => bate(x, f)); return i >= 0 ? docs.splice(i, 1)[0] : null; }),
    findByIdAndDelete: (id: any) => Modelo.findOneAndDelete({ _id: String(id) }),
    deleteOne: (f: any) => new Consulta(() => { const i = docs.findIndex((x) => bate(x, f)); if (i >= 0) docs.splice(i, 1); return { acknowledged: true, deletedCount: i >= 0 ? 1 : 0 }; }),
    deleteMany: (f: any = {}) => new Consulta(() => { let n = 0; for (let i = docs.length - 1; i >= 0; i--) if (bate(docs[i], f)) { docs.splice(i, 1); n++; } return { acknowledged: true, deletedCount: n }; }),
    bulkWrite: async (ops: any[]) => {
      const r = { insertedCount: 0, matchedCount: 0, modifiedCount: 0, deletedCount: 0, upsertedCount: 0 };
      for (const o of ops) {
        if (o.updateOne) { const x = await Modelo.updateOne(o.updateOne.filter, o.updateOne.update, { upsert: o.updateOne.upsert }); r.matchedCount += x.matchedCount; r.modifiedCount += x.modifiedCount; r.upsertedCount += x.upsertedCount; }
        else if (o.updateMany) { const x = await Modelo.updateMany(o.updateMany.filter, o.updateMany.update, { upsert: o.updateMany.upsert }); r.matchedCount += x.matchedCount; r.modifiedCount += x.modifiedCount; }
        else if (o.insertOne) { await Modelo.create(o.insertOne.document); r.insertedCount++; }
        else if (o.deleteOne) { r.deletedCount += (await Modelo.deleteOne(o.deleteOne.filter)).deletedCount; }
        else if (o.deleteMany) { r.deletedCount += (await Modelo.deleteMany(o.deleteMany.filter)).deletedCount; }
        else throw new Error("falso: bulkWrite não suportado " + Object.keys(o)[0]);
      }
      return r;
    },
    aggregate: (pipe: any[]) => new Consulta(() => {
      Modelo._ultimoAggregate = pipe;
      let l = docs.map(copia);
      for (const etapa of pipe) {
        const [op, arg] = Object.entries(etapa)[0] as [string, any];
        if (op === "$match") l = l.filter((d) => bate(d, arg));
        else if (op === "$sort") l = ordenar(l, arg);
        else if (op === "$limit") l = l.slice(0, arg);
        else if (op === "$group") l = agrupar(l, arg);
        else throw new Error("falso: etapa de aggregate não suportada " + op);
      }
      return l;
    }),
    syncIndexes: async () => [],
    createIndexes: async () => undefined,
  });
  return docs;
}

function expr(d: any, e: any): any {
  if (typeof e === "string" && e.startsWith("$")) return pega(d, e.slice(1));
  if (Array.isArray(e) || e == null || typeof e !== "object") return e;
  const [op, arg] = Object.entries(e)[0] as [string, any];
  const a = Array.isArray(arg) ? arg.map((x: any) => expr(d, x)) : expr(d, arg);
  switch (op) {
    case "$cond": return a[0] ? a[1] : a[2];
    case "$gt": return (cmp(a[0], a[1]) ?? (a[0] == null ? -1 : 1)) > 0;
    case "$gte": return (cmp(a[0], a[1]) ?? (a[0] == null ? -1 : 1)) >= 0;
    case "$lt": return (cmp(a[0], a[1]) ?? (a[0] == null ? -1 : 1)) < 0;
    case "$lte": return (cmp(a[0], a[1]) ?? (a[0] == null ? -1 : 1)) <= 0;
    case "$eq": return igual(a[0], a[1]);
    case "$ne": return !igual(a[0], a[1]);
    case "$add": return a.reduce((x: number, y: number) => x + (Number(y) || 0), 0);
    case "$ifNull": return a[0] ?? a[1];
    default: throw new Error("falso: expressão não suportada " + op);
  }
}

function agrupar(l: any[], spec: any) {
  const grupos = new Map<string, any>();
  for (const d of l) {
    const id = spec._id === null ? null : expr(d, spec._id);
    const k = JSON.stringify(id ?? null);
    if (!grupos.has(k)) { const g: any = { _id: id ?? null }; for (const c of Object.keys(spec)) if (c !== "_id") g[c] = undefined; grupos.set(k, g); }
    const g = grupos.get(k);
    for (const [c, acc] of Object.entries(spec) as any) {
      if (c === "_id") continue;
      const [op, arg] = Object.entries(acc)[0] as [string, any];
      const v = expr(d, arg);
      if (op === "$sum") g[c] = (g[c] || 0) + (typeof v === "number" ? v : 0);
      else if (op === "$max") g[c] = g[c] === undefined || (cmp(v, g[c]) ?? 0) > 0 ? v : g[c];
      else if (op === "$min") g[c] = g[c] === undefined || (cmp(v, g[c]) ?? 0) < 0 ? v : g[c];
      else if (op === "$first") g[c] = g[c] === undefined ? v : g[c];
      else if (op === "$last") g[c] = v;
      else throw new Error("falso: acumulador não suportado " + op);
    }
  }
  return [...grupos.values()];
}
