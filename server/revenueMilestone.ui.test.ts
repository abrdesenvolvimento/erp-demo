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
  const authUser = Object.hasOwn(overrides, "authUser") ? overrides.authUser : {id:"qa-admin",role:"admin",blocked:false};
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
    if(specifier==="lucide-react")return {Trophy:()=>null};
    if(specifier==="@/lib/trpc")return {trpc:{revenueMilestone:{poll:{useMutation},ack:{useMutation}}}};
    if(specifier==="@/contexts/CompanyContext")return {useCompany:()=>state};
    if(specifier==="@/_core/hooks/useAuth")return {useAuth:()=>({user:authUser})};
    if(specifier==="@/const")return {APP_LOGO:"/logo-abrwf.png"};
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
  it.each(["user","operacional","consultor","garcom"])("cargo global %s não monta aviso nem consulta financeiro, mesmo sendo ADM nos vínculos empresariais",role=>{
    const test=harness({authUser:{id:"qa-admin",role,blocked:false}});expect(test.render()).toBe("");expect(test.useMutation).not.toHaveBeenCalled();expect(test.io).not.toHaveBeenCalled();
  });
  it.each([null,undefined,{id:"other-admin",role:"admin",blocked:false},{id:"qa-admin",role:"admin",blocked:true},{id:"qa-admin",role:"admin"}])("identidade ausente, divergente ou bloqueada não monta consultas do aviso: %s",authUser=>{
    const test=harness({authUser});expect(test.render()).toBe("");expect(test.useMutation).not.toHaveBeenCalled();expect(test.io).not.toHaveBeenCalled();
  });
  it("reaproveita logo ABRWF e paleta petróleo/verde/dourado com confirmação estática acessível",()=>{
    const test=harness();const html=test.render();expect(html).toContain('alt="ABRWF"');expect(html).toContain('src="/logo-abrwf.png"');expect(html).toContain("Marco ABRWF · 2026");expect(html).toContain("#114352");expect(html).toContain("#d59e15");expect(html).toContain("#faf9f1");expect(html).toContain("Acumulado em 2026");expect(html).not.toMatch(/animate-|transition-|confetti/);expect(test.captured[0].className).toContain("min-h-10");expect(test.captured[0].className).toContain("w-full");
  });
  it("destaca pedido, empresa, canal, valor e acumulado antes/depois sem aumentar permissões",()=>{
    const crossing={heading:"Venda que completou o marco",reference:"Pedido 0203 · Venda #123",companyName:"Adega Beira Rio",channelName:"Delivery · 99Food",amountFormatted:"R$ 81,36",saleDateUtc:"2026-11-27T10:00:00.000Z",registeredAtUtc:"2026-11-27T10:01:00.000Z",competenceDate:null,beforeFormatted:"R$ 999.999,00",afterFormatted:"R$ 1.000.080,36",attributionNote:"Apurado pela ordem de registro no ERP."};
    const test=harness({}, {...notice,observedAtUtc:"2026-11-27T11:00:00.000Z",crossing});const html=test.render();
    for(const text of [crossing.heading,crossing.reference,crossing.companyName,crossing.channelName,crossing.amountFormatted,crossing.beforeFormatted,crossing.afterFormatted,crossing.attributionNote,"Data da venda: 27/11/2026, 07:00","Marco registrado em 27/11/2026, 08:00 (Brasília).","Entendido"]) expect(html).toContain(text);
    expect(html).toContain("max-h-[calc(100dvh-2rem)]");expect(html).toContain("overflow-y-auto");expect(test.io).not.toHaveBeenCalled();expect(html).not.toMatch(/animate-|confetti|Carregando tela/);
  });
  it("não chama implantação histórica de venda e exibe competência sem data inventada",()=>{
    const test=harness({}, {...notice,crossing:{heading:"Implantação que completou o marco",reference:"Implantação #12",companyName:"A Brasa",channelName:"Implantação de faturamento",amountFormatted:"R$ 500,00",saleDateUtc:null,competenceDate:"2026-08-24",registeredAtUtc:null,beforeFormatted:"R$ 999.900,00",afterFormatted:"R$ 1.000.400,00",attributionNote:"Apurado pela ordem de registro no ERP."}});
    const html=test.render();expect(html).toContain("Implantação que completou o marco");expect(html).toContain("Competência: 24/08/2026");expect(html).not.toContain("Data da venda:");expect(test.io).not.toHaveBeenCalled();
  });
  it("metadados de pedido são texto, nunca HTML executável",()=>{
    const test=harness({}, {...notice,crossing:{heading:"Venda que completou o marco",reference:'Pedido <script>alert(1)</script>',companyName:"A Brasa",channelName:"Salão",amountFormatted:"R$ 100,00",saleDateUtc:null,competenceDate:null,registeredAtUtc:null,beforeFormatted:"R$ 999.999,00",afterFormatted:"R$ 1.000.099,00",attributionNote:"Apurado pela ordem de registro no ERP."}});
    expect(test.render()).toContain("&lt;script&gt;");expect(test.render()).not.toContain("<script>");
  });
  it.each([null,{...notice,leaseExpiresAtUtc:"invalid"},{...notice,leaseExpiresAtUtc:new Date(Date.now()-1000).toISOString()}])("não exibe snapshot inexistente ou expirado %s",value=>{
    const test=harness({},value);expect(test.render()).toBe("");expect(test.io).not.toHaveBeenCalled();
  });
  it("API criptográfica indisponível não derruba ERP nem exibe aviso sem token",()=>{
    const test=harness({},notice,true);expect(test.render()).toBe("");expect(test.io).not.toHaveBeenCalled();
  });
});
