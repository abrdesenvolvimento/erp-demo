import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement, ReactNode } from "react";

// Não há jsdom/react-test-renderer no projeto. Este harness conserva state/ref
// entre renders e executa os handlers da página REAL, sem copiar sua lógica.
// Só hooks, componentes externos e API são mockados; nenhum servidor é carregado.
const harness = vi.hoisted(() => ({
  slots: [] as any[],
  cursor: 0,
  importPending: false,
  processPending: false,
  history: [] as any[],
  importOrders: vi.fn(),
  processFiles: vi.fn(),
  invalidateHistory: vi.fn(),
  invalidateMappings: vi.fn(),
  success: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useState: (initial: any) => {
      const index = harness.cursor++;
      if (!(index in harness.slots)) harness.slots[index] = typeof initial === "function" ? initial() : initial;
      return [harness.slots[index], (next: any) => {
        harness.slots[index] = typeof next === "function" ? next(harness.slots[index]) : next;
      }];
    },
    useRef: (initial: any) => {
      const index = harness.cursor++;
      if (!(index in harness.slots)) harness.slots[index] = { current: initial };
      return harness.slots[index];
    },
    useEffect: vi.fn(),
    useCallback: (callback: any) => callback,
  };
});
vi.mock("@/components/DashboardLayout", () => ({ default: "DashboardLayout" }));
vi.mock("@/components/ui/button", () => ({ Button: "Button" }));
vi.mock("@/components/ui/input", () => ({ Input: "Input" }));
vi.mock("@/components/ui/label", () => ({ Label: "Label" }));
vi.mock("@/components/ui/badge", () => ({ Badge: "Badge" }));
vi.mock("@/components/ui/checkbox", () => ({ Checkbox: "Checkbox" }));
vi.mock("@/components/ui/card", () => ({ Card: "Card", CardContent: "CardContent", CardDescription: "CardDescription", CardHeader: "CardHeader", CardTitle: "CardTitle" }));
vi.mock("@/components/ui/tabs", () => ({ Tabs: "Tabs", TabsContent: "TabsContent", TabsList: "TabsList", TabsTrigger: "TabsTrigger" }));
vi.mock("@/components/ui/dialog", () => ({ Dialog: "Dialog", DialogContent: "DialogContent", DialogDescription: "DialogDescription", DialogFooter: "DialogFooter", DialogHeader: "DialogHeader", DialogTitle: "DialogTitle" }));
vi.mock("@/components/ui/table", () => ({ Table: "Table", TableBody: "TableBody", TableCell: "TableCell", TableHead: "TableHead", TableHeader: "TableHeader", TableRow: "TableRow" }));
vi.mock("wouter", () => ({ Link: "Link" }));
vi.mock("xlsx", () => ({ utils: {}, writeFile: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: harness.success, warning: harness.warning, error: harness.error, info: harness.info } }));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    ifoodImport: {
      listMappings: { useQuery: () => ({ data: { items: [] }, isLoading: false }) },
      listImportHistory: { useQuery: () => ({ data: harness.history, refetch: vi.fn() }) },
      searchProducts: { useQuery: () => ({ data: [], isLoading: false }) },
      processFiles: { useMutation: () => ({ mutateAsync: harness.processFiles, isPending: harness.processPending }) },
      importOrders: { useMutation: () => ({ mutateAsync: harness.importOrders, isPending: harness.importPending }) },
      updateMapping: { useMutation: () => ({ mutateAsync: vi.fn() }) },
      updateChannelPrice: { useMutation: () => ({ mutateAsync: vi.fn() }) },
      deleteImport: { useMutation: () => ({ mutateAsync: vi.fn() }) },
    },
    useUtils: () => ({
      ifoodImport: {
        listImportHistory: { invalidate: harness.invalidateHistory },
        listMappings: { invalidate: harness.invalidateMappings },
        exportMappings: { fetch: vi.fn() },
      },
    }),
  },
}));

import ImportadorIfood, { safeIfoodImportError, summarizeIfoodImportResult } from "../ImportadorIfood";

const orders = ["order-1", "order-2"].map((id, index) => ({
  ifoodOrderId: id,
  ifoodOrderCode: `${index + 1}`,
  orderDate: "2026-12-01T12:00:00Z",
  totalValue: 10,
  items: [],
  status: "ready" as const,
  issues: [],
}));
const preview = {
  summary: { totalOrders: 2, readyCount: 2, missingProductCount: 0, priceDivergenceCount: 0, skippedCount: 0, totalValue: 20 },
  orders,
};
const completeResult = { success: true, importedCount: 2, skipped: 0, totalValue: 20, errors: [] as string[] };
const ordersFile = { name: "VendasePedidos.json", text: vi.fn(async () => "orders-json") };
const itemsFile = { name: "Itensporpedido.json", text: vi.fn(async () => "items-json") };

type Element = ReactElement<any>;
function renderPage() {
  harness.cursor = 0;
  return ImportadorIfood();
}
function nodes(node: ReactNode): Element[] {
  if (Array.isArray(node)) return node.flatMap(nodes);
  if (!node || typeof node !== "object" || !("props" in node)) return [];
  const element = node as Element;
  return [element, ...nodes(element.props.children)];
}
function text(node: ReactNode): string {
  if (Array.isArray(node)) return node.map(text).join(" ");
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (!node || typeof node !== "object" || !("props" in node)) return "";
  return text((node as Element).props.children);
}
function button(page: Element, label: string) {
  const found = nodes(page).find((node) => node.type as any === "Button" && text(node.props.children).trim() === label);
  if (!found) throw new Error(`Botão não encontrado: ${label}`);
  return found;
}
function input(page: Element, id: string) {
  const found = nodes(page).find((node) => node.props.id === id);
  if (!found) throw new Error(`Campo não encontrado: ${id}`);
  return found;
}
function checkboxes(page: Element) {
  return nodes(page).filter((node) => node.type as any === "Checkbox");
}
function selectFiles() {
  const page = renderPage();
  input(page, "orders-file").props.onChange({ target: { files: [ordersFile] } });
  input(page, "items-file").props.onChange({ target: { files: [itemsFile] } });
}
async function preparePreview() {
  selectFiles();
  await button(renderPage(), "Processar Arquivos").props.onClick();
  harness.success.mockClear();
  return renderPage();
}
function expectPreserved(page: Element) {
  const filenames = nodes(page).filter((node) => node.type === "p").map((node) => text(node.props.children));
  expect(filenames).toContain(ordersFile.name);
  expect(filenames).toContain(itemsFile.name);
  expect(checkboxes(page)).toHaveLength(3);
  expect(checkboxes(page).every((node) => node.props.checked)).toBe(true);
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.clearAllMocks();
  harness.slots = [];
  harness.cursor = 0;
  harness.importPending = false;
  harness.processPending = false;
  harness.history = [];
  ordersFile.text.mockResolvedValue("orders-json");
  itemsFile.text.mockResolvedValue("items-json");
  harness.processFiles.mockResolvedValue(preview);
  harness.importOrders.mockResolvedValue(completeResult);
  harness.invalidateHistory.mockResolvedValue(undefined);
  harness.invalidateMappings.mockResolvedValue(undefined);
});

describe("Importador iFood — handlers reais, sem DOM ou banco", () => {
  it.each(["selected-selected", "selected-single", "single-selected", "single-single"])("bloqueia reentrância síncrona %s antes de novo render", async (pair) => {
    const page = await preparePreview();
    const waiting = deferred<typeof completeResult>();
    harness.importOrders.mockReturnValueOnce(waiting.promise);
    const selected = button(page, "Importar Selecionados").props.onClick;
    const single = button(page, "Importar").props.onClick;
    const [first, second] = pair.split("-").map((kind) => kind === "selected" ? selected : single);
    const running = first();
    await second(); // Mesmos handlers do render anterior: setState não serve como trava.
    await vi.waitFor(() => expect(harness.importOrders).toHaveBeenCalledTimes(1));
    expect(harness.importOrders.mock.calls[0][0]).toEqual({
      ordersJson: "orders-json", itemsJson: "items-json", orderIds: pair.startsWith("selected") ? ["order-1", "order-2"] : ["order-1"],
    });
    waiting.resolve(pair.startsWith("selected") ? completeResult : { ...completeResult, importedCount: 1 });
    await running;
    expect(harness.importOrders).toHaveBeenCalledTimes(1);
  });

  it("bloqueia importação individual já durante a leitura do arquivo", async () => {
    const page = await preparePreview();
    const reading = deferred<string>();
    ordersFile.text.mockReturnValueOnce(reading.promise);
    const running = button(page, "Importar Selecionados").props.onClick();
    await button(page, "Importar").props.onClick();
    expect(harness.importOrders).not.toHaveBeenCalled();
    reading.resolve("orders-json");
    await running;
    expect(harness.importOrders).toHaveBeenCalledTimes(1);
  });

  it("libera a guarda após falha de transporte sem apagar seleção/arquivos ou revelar SQL", async () => {
    const page = await preparePreview();
    harness.importOrders.mockRejectedValueOnce(new Error("Failed query: insert into sales values ('private')"));
    await button(page, "Importar Selecionados").props.onClick();
    expectPreserved(renderPage());
    expect(harness.success).not.toHaveBeenCalled();
    expect(harness.error).toHaveBeenCalledWith(expect.stringContaining("Confira o histórico"));
    expect(JSON.stringify(harness.error.mock.calls)).not.toMatch(/insert into|private/);
    expect(harness.invalidateHistory).toHaveBeenCalledTimes(1);
    await button(renderPage(), "Importar Selecionados").props.onClick();
    expect(harness.importOrders).toHaveBeenCalledTimes(2);
  });

  it("libera a guarda também quando File.text rejeita, antes da API", async () => {
    const page = await preparePreview();
    itemsFile.text.mockRejectedValueOnce(new Error("Falha ao ler"));
    await button(page, "Importar Selecionados").props.onClick();
    expect(harness.importOrders).not.toHaveBeenCalled();
    expectPreserved(renderPage());
    await button(renderPage(), "Importar Selecionados").props.onClick();
    expect(harness.importOrders).toHaveBeenCalledTimes(1);
  });

  it("resultado parcial legado com success true não vira sucesso total nem limpa/reprocessa", async () => {
    const page = await preparePreview();
    harness.importOrders.mockResolvedValueOnce({ ...completeResult, importedCount: 1, skipped: 1, errors: ["Failed query: insert into sales (secret)"] });
    await button(page, "Importar Selecionados").props.onClick();
    const after = renderPage();
    expectPreserved(after);
    expect(text(after)).toContain("Importação parcial");
    expect(text(after)).toContain("antes de reimportar");
    expect(harness.warning).toHaveBeenCalledWith(expect.stringContaining("1 pedido(s) importado(s)"));
    expect(harness.success).not.toHaveBeenCalled();
    expect(JSON.stringify(harness.warning.mock.calls)).not.toMatch(/insert into|secret/);
    expect(harness.processFiles).toHaveBeenCalledTimes(1);
  });

  it("falha individual preserva seleção e não reprocessa o preview", async () => {
    const page = await preparePreview();
    harness.importOrders.mockResolvedValueOnce({ ...completeResult, importedCount: 0, skipped: 1, failedCount: 1, alreadyImportedCount: 0, errors: ["Pedido 1: falha"] });
    await button(page, "Importar").props.onClick();
    expectPreserved(renderPage());
    expect(harness.error).toHaveBeenCalledWith(expect.stringContaining("Importação não concluída"));
    expect(harness.processFiles).toHaveBeenCalledTimes(1);
    expect(harness.success).not.toHaveBeenCalled();
  });

  it("sucesso selecionado completo limpa estado e atualiza histórico", async () => {
    const page = await preparePreview();
    await button(page, "Importar Selecionados").props.onClick();
    const after = renderPage();
    const filenames = nodes(after).filter((node) => node.type === "p").map((node) => text(node.props.children));
    expect(filenames).not.toContain(ordersFile.name);
    expect(filenames).not.toContain(itemsFile.name);
    expect(checkboxes(after)).toHaveLength(0);
    expect(harness.success).toHaveBeenCalledWith(expect.stringContaining("2 pedido(s) importado(s)"));
    expect(nodes(after).find((node) => node.type as any === "Tabs")?.props.value).toBe("historico");
    expect(harness.invalidateHistory).toHaveBeenCalledTimes(1);
  });

  it("sucesso individual atualiza preview e permite próxima execução", async () => {
    const page = await preparePreview();
    harness.importOrders.mockResolvedValue({ ...completeResult, importedCount: 1 });
    harness.processFiles.mockResolvedValueOnce({ ...preview, orders: [{ ...orders[0], status: "already_imported" }, orders[1]] });
    await button(page, "Importar").props.onClick();
    const after = renderPage();
    expect(text(after)).toContain(ordersFile.name);
    expect(checkboxes(after)[1].props.checked).toBe(false);
    expect(checkboxes(after)[2].props.checked).toBe(true);
    expect(harness.processFiles).toHaveBeenCalledTimes(2);
    await button(after, "Importar").props.onClick();
    expect(harness.importOrders).toHaveBeenCalledTimes(2);
  });

  it("todos já importados usa informação, não toast de novos pedidos importados", async () => {
    const page = await preparePreview();
    harness.importOrders.mockResolvedValueOnce({ ...completeResult, importedCount: 0, skipped: 2, alreadyImportedCount: 2, failedCount: 0 });
    await button(page, "Importar Selecionados").props.onClick();
    expect(harness.info).toHaveBeenCalledWith(expect.stringContaining("2 já importado(s)"));
    expect(harness.success).not.toHaveBeenCalled();
    expect(checkboxes(renderPage())).toHaveLength(0);
  });

  it("novos contadores de falha prevalecem mesmo com errors vazio", async () => {
    const page = await preparePreview();
    harness.importOrders.mockResolvedValueOnce({ ...completeResult, importedCount: 1, skipped: 1, failedCount: 1, alreadyImportedCount: 0 });
    await button(page, "Importar Selecionados").props.onClick();
    expectPreserved(renderPage());
    expect(harness.warning).toHaveBeenCalledWith(expect.stringContaining("1 com falha(s)"));
    expect(harness.success).not.toHaveBeenCalled();
  });

  it("bloqueia controles e handlers de arquivos/seleção/reprocessamento durante importação", async () => {
    const page = await preparePreview();
    const waiting = deferred<typeof completeResult>();
    harness.importOrders.mockReturnValueOnce(waiting.promise);
    const running = button(page, "Importar Selecionados").props.onClick();
    const busyPage = renderPage();
    expect(input(busyPage, "orders-file").props.disabled).toBe(true);
    expect(input(busyPage, "items-file").props.disabled).toBe(true);
    expect(button(busyPage, "Atualizar Importação").props.disabled).toBe(true);
    expect(checkboxes(busyPage).every((node) => node.props.disabled)).toBe(true);
    // Invocar handlers antigos, contornando disabled, ainda não altera estado.
    input(page, "orders-file").props.onChange({ target: { files: [{ name: "replacement.json" }] } });
    checkboxes(page)[0].props.onCheckedChange(false);
    checkboxes(page)[1].props.onCheckedChange(false);
    await button(page, "Atualizar Importação").props.onClick();
    expectPreserved(renderPage());
    expect(harness.processFiles).toHaveBeenCalledTimes(1);
    waiting.resolve(completeResult);
    await running;
  });

  it.each(["import", "process"])("considera mutation.isPending de %s além do state local", async (kind) => {
    const page = await preparePreview();
    if (kind === "import") harness.importPending = true;
    else harness.processPending = true;
    const pendingPage = renderPage();
    expect(input(pendingPage, "orders-file").props.disabled).toBe(true);
    expect(button(pendingPage, "Atualizar Importação").props.disabled).toBe(true);
    expect(checkboxes(pendingPage).every((node) => node.props.disabled)).toBe(true);
    // onClick real novo também guarda isPending, não só o atributo disabled.
    const actions = nodes(pendingPage).filter((node) => node.type as any === "Button" && node.props.className?.includes("shadow-sm"));
    await actions[0].props.onClick();
    expect(harness.importOrders).not.toHaveBeenCalled();
    expect(button(page, "Importar Selecionados")).toBeDefined();
  });

  it("não deixa invalidação de histórico rejeitada impedir liberação da guarda", async () => {
    const page = await preparePreview();
    harness.importOrders.mockRejectedValueOnce(new Error("Falha de rede"));
    harness.invalidateHistory.mockRejectedValueOnce(new Error("Histórico indisponível"));
    await button(page, "Importar Selecionados").props.onClick();
    await button(renderPage(), "Importar Selecionados").props.onClick();
    expect(harness.importOrders).toHaveBeenCalledTimes(2);
  });

  it("histórico exibe PARTIAL/ERROR, contagens não ambíguas e erro legível sem SQL", () => {
    harness.history = [
      { id: 1, status: "PARTIAL", totalOrders: 107, importedOrders: 80, skippedOrders: 27, totalValue: "800.00", errorMessage: "Pedido 3: produto não localizado" },
      { id: 2, status: "ERROR", totalOrders: 107, importedOrders: 0, skippedOrders: 107, totalValue: "0", errorMessage: "Failed query: insert into sales values ('sensitive')" },
    ];
    const page = renderPage();
    const content = text(page).replace(/\s+/g, " ");
    expect(content).toContain("80 importado(s) de 107");
    expect(content).toContain("27 não importado(s) (ignorados ou falhas)");
    expect(content).toContain("Parcial");
    expect(content).toContain("Erro");
    expect(content).toContain("Pedido 3: produto não localizado");
    expect(content).toContain("Falha ao gravar a importação");
    expect(content).not.toMatch(/insert into|sensitive/);
  });
});

describe("classificação compatível e resumo seguro", () => {
  it.each([
    [{ ...completeResult, importedCount: 0, skipped: 2 }, "ERROR"],
    [{ ...completeResult, importedCount: 1, skipped: 1 }, "PARTIAL"],
    [{ ...completeResult, importedCount: 0, skipped: 2, errors: ["falha"] }, "ERROR"],
    [{ ...completeResult, success: false }, "PARTIAL"],
    [{ ...completeResult, errors: ["falha"] }, "PARTIAL"],
    [{ ...completeResult, importedCount: 1, skipped: 1, alreadyImportedCount: 1, failedCount: 0 }, "SUCCESS"],
  ] as const)("classifica resposta %j como %s", (result, status) => {
    const outcome = summarizeIfoodImportResult({ ...result, errors: [...result.errors] }, 2);
    expect(outcome.status).toBe(status);
    expect(outcome.canClear).toBe(status === "SUCCESS");
  });

  it("não rotula skipped legado como já importados", () => {
    const outcome = summarizeIfoodImportResult({ ...completeResult, importedCount: 1, skipped: 1 }, 2);
    expect(outcome.message).toContain("inclui ignorados ou falhas");
    expect(outcome.message).not.toContain("1 já importado(s)");
  });

  it.each([
    "Failed query: insert into sales (customer) values (?) params: secret",
    "SQLSTATE 23000: Duplicate entry private",
    "ER_DUP_ENTRY: private",
    "select customer from sales",
    "password=secret",
  ])("redige detalhes de persistência/sigilo: %s", (message) => {
    expect(safeIfoodImportError(message)).toBe("Falha ao gravar a importação. Consulte o suporte antes de reimportar.");
  });

  it("mantém mensagem operacional legível e limita texto longo", () => {
    expect(safeIfoodImportError("Pedido 12: produto não localizado")).toBe("Pedido 12: produto não localizado");
    expect(safeIfoodImportError(null)).toContain("Confira o histórico");
    expect(safeIfoodImportError("a".repeat(700))).toHaveLength(501);
  });
});
