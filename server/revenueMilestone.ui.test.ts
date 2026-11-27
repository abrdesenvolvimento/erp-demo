import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
const source = readFileSync(resolve(import.meta.dirname, "../client/src/components/RevenueMilestoneNotification.tsx"), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX} }).outputText;
const notice = {key:"key",title:"R$ 1 milhão em 2026!",message:"Adega e A Brasa",totalFormatted:"R$ 1.000.000,00",observedAtUtc:new Date().toISOString(),leaseExpiresAtUtc:new Date(Date.now()+120000).toISOString()};
function harness(overrides: Record<string, unknown> = {}, displayed: unknown = notice, cryptoUnavailable = false) {
  const state = {companies:[{companyId:1,role:"admin"},{companyId:2,role:"admin"}],activeCompanyId:1,loading:false,switching:false,needsSelection:false,...overrides};
  const io = vi.fn();
  const useMutation = vi.fn(() => ({mutateAsync:io,isPending:false}));
  const captured: Record<string, any>[]=[];
  let slot = 0;
  const mockReact = {...React,useEffect:vi.fn(),useState:(initial:any)=>{
    const index=slot++;
    const value=index===1?displayed:typeof initial==="function"?initial():initial;
    return [value,vi.fn()];
  },useRef:(value:any)=>({current:value})};
  vi.stubGlobal("crypto", {randomUUID:cryptoUnavailable?()=>{throw new Error("unsupported");}:()=>"00000000-0000-4000-8000-000000000001"});
  const Component = new Function("require", "exports", `${compiled}\nreturn exports.default;`)((specifier:string)=>{
    if(specifier==="react")return mockReact;
    if(specifier==="react/jsx-runtime")return jsxRuntime;
    if(specifier==="lucide-react")return {Bell:()=>null};
    if(specifier==="@/lib/trpc")return {trpc:{revenueMilestone:{poll:{useMutation},ack:{useMutation}}}};
    if(specifier==="@/contexts/CompanyContext")return {useCompany:()=>state};
    if(specifier==="@/components/ui/button")return {Button:(props:any)=>{captured.push(props);return React.createElement("button",props,props.children);}};
    throw new Error(specifier);
  },{});
  return {render:()=>renderToStaticMarkup(React.createElement(Component,{userId:"qa-admin"})),io,useMutation,captured};
}
afterEach(()=>vi.unstubAllGlobals());
describe("aviso anual — componente real, hooks e transporte simulados",()=>{
  it.each([{loading:true},{switching:true},{needsSelection:true},{activeCompanyId:3},{activeCompanyId:null},{companies:[{companyId:1,role:"admin"}]},{companies:[{companyId:1,role:"admin"},{companyId:2,role:"garcom"}]}])("não monta aviso sem contexto elegível %s",overrides=>{
    const test=harness(overrides);expect(test.render()).toBe("");expect(test.useMutation).not.toHaveBeenCalled();expect(test.io).not.toHaveBeenCalled();
  });
  it("renderiza notificação acessível com confirmação, sem card de Dashboard ou animação",()=>{
    const test=harness();const html=test.render();expect(html).toContain('aria-label="Notificação de faturamento anual"');expect(html).toContain('role="status"');expect(html).toContain("R$ 1.000.000,00");expect(html).toContain("Entendido");expect(html).not.toMatch(/animate-|confetti|Dashboard|Carregando tela/);expect(test.io).not.toHaveBeenCalled();
  });
  it.each([null,{...notice,leaseExpiresAtUtc:"invalid"},{...notice,leaseExpiresAtUtc:new Date(Date.now()-1000).toISOString()}])("não exibe snapshot inexistente ou expirado %s",value=>{
    const test=harness({},value);expect(test.render()).toBe("");expect(test.io).not.toHaveBeenCalled();
  });
  it("API criptográfica indisponível não derruba ERP nem exibe aviso sem token",()=>{
    const test=harness({},notice,true);expect(test.render()).toBe("");expect(test.io).not.toHaveBeenCalled();
  });
});
