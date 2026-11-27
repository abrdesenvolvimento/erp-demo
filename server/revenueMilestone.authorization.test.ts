import { createRequire } from "node:module";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { describe, expect, it } from "vitest";
import { authorizeRevenueMilestoneAdministrator } from "./revenueMilestone";
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

// SQL de autorização real, executado em SQLite isolado. Nenhuma conexão à base operacional.
// O predicado usa somente SQL relacional comum, sem funções específicas de MySQL/TiDB.
const dialect = new MySqlDialect();
async function check(setup = "", userId = "qa-adm") {
  const memory = new DatabaseSync(":memory:");
  memory.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY, role TEXT, blocked INTEGER);
    CREATE TABLE companies (id INTEGER PRIMARY KEY, active INTEGER);
    CREATE TABLE branches (id INTEGER PRIMARY KEY, companyId INTEGER, active INTEGER);
    CREATE TABLE userCompanies (id INTEGER PRIMARY KEY, userId TEXT, companyId INTEGER, branchId INTEGER, role TEXT);
    INSERT INTO users VALUES ('qa-adm','admin',0);
    INSERT INTO companies VALUES (1,1),(2,1),(3,1);
    INSERT INTO branches VALUES (11,1,1),(22,2,1),(31,1,0);
    INSERT INTO userCompanies VALUES (1,'qa-adm',1,NULL,'admin'),(2,'qa-adm',2,NULL,'admin');
  `);
  try {
    if (setup) memory.exec(setup);
    const db = { execute: async (statement: Parameters<typeof dialect.sqlToQuery>[0]) => {
      const compiled = dialect.sqlToQuery(statement);
      expect(compiled.sql).not.toMatch(/sales|annualRevenue|historicalRevenue/i);
      return [memory.prepare(compiled.sql).all(...compiled.params as string[]), []];
    } };
    return await authorizeRevenueMilestoneAdministrator(db, userId);
  } finally { memory.close(); }
}

describe("autorização ADM — predicado SQL real em memória",()=>{
  it("ADM global com escopo administrativo global nas duas empresas é autorizado",async()=>{
    expect(await check()).toBe(true);
  });
  it.each(["user","operacional","consultor","garcom"])("cargo global %s é rejeitado apesar de vínculos empresariais ADM",async role=>{
    expect(await check(`UPDATE users SET role='${role}'`)).toBe(false);
  });
  it("ADM bloqueado é rejeitado",async()=>{
    expect(await check("UPDATE users SET blocked=1")).toBe(false);
  });
  it("vínculo não ADM em uma empresa impede consolidado",async()=>{
    expect(await check("UPDATE userCompanies SET role='user' WHERE companyId=2")).toBe(false);
  });
  it("perda de um vínculo empresarial impede consolidado",async()=>{
    expect(await check("DELETE FROM userCompanies WHERE companyId=2")).toBe(false);
  });
  it("uma empresa inativa impede o aviso consolidado",async()=>{
    expect(await check("UPDATE companies SET active=0 WHERE id=2")).toBe(false);
  });
  it("vínculos específicos que cobrem todas as filiais ativas são aceitos",async()=>{
    expect(await check("UPDATE userCompanies SET branchId=CASE companyId WHEN 1 THEN 11 ELSE 22 END")).toBe(true);
  });
  it("filial ativa sem cobertura administrativa bloqueia o consolidado",async()=>{
    expect(await check("UPDATE userCompanies SET branchId=CASE companyId WHEN 1 THEN 11 ELSE 22 END; UPDATE branches SET active=1 WHERE id=31")).toBe(false);
  });
  it("cobertura específica adicional de nova filial libera o ADM",async()=>{
    expect(await check("UPDATE userCompanies SET branchId=CASE companyId WHEN 1 THEN 11 ELSE 22 END; UPDATE branches SET active=1 WHERE id=31; INSERT INTO userCompanies VALUES(3,'qa-adm',1,31,'admin')")).toBe(true);
  });
  it("vínculo não ADM na filial faltante não equivale a cobertura",async()=>{
    expect(await check("UPDATE userCompanies SET branchId=CASE companyId WHEN 1 THEN 11 ELSE 22 END; UPDATE branches SET active=1 WHERE id=31; INSERT INTO userCompanies VALUES(3,'qa-adm',1,31,'user')")).toBe(false);
  });
  it("filial inativa não exige cobertura adicional",async()=>{
    expect(await check("UPDATE userCompanies SET branchId=CASE companyId WHEN 1 THEN 11 ELSE 22 END")).toBe(true);
  });
  it("escopo global cobre automaticamente filiais ativas adicionais",async()=>{
    expect(await check("UPDATE branches SET active=1 WHERE id=31")).toBe(true);
  });
  it("outro administrador não herda vínculos do primeiro",async()=>{
    expect(await check("INSERT INTO users VALUES('other-adm','admin',0)","other-adm")).toBe(false);
  });
  it("identificador é parametrizado e não permite injeção SQL",async()=>{
    expect(await check("","qa-adm' OR 1=1 --")).toBe(false);
  });
});
