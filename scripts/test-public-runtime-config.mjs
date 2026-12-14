import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { applyPublicConfiguration, publicConfiguration } from "./apply-public-runtime-config.mjs";

test("public whitelist never exposes private credentials", () => {
  const values = publicConfiguration({
    VITE_APP_ID: "public-app",
    VITE_OAUTH_PORTAL_URL: "https://example.test",
    DATABASE_URL: "private-db",
    MANUS_API_KEY: "private-key",
    JWT_SECRET: "private-session",
  });
  assert.equal(values.VITE_APP_ID, "public-app");
  assert(!JSON.stringify(values).includes("private"));
  assert.equal(Object.keys(values).length, 7);
});

test("public placeholders preserve JavaScript strings and escape HTML", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "abrwf-public-test-"));
  try {
    await fs.mkdir(path.join(root, "assets"));
    await fs.writeFile(path.join(root, "index.html"), '<title>__ABRWF_PUBLIC_VITE_APP_TITLE__</title><img src="__ABRWF_PUBLIC_VITE_APP_LOGO__">');
    await fs.writeFile(path.join(root, "assets", "app.js"), 'globalThis.config={id:"__ABRWF_PUBLIC_VITE_APP_ID__",portal:"__ABRWF_PUBLIC_VITE_OAUTH_PORTAL_URL__",title:"__ABRWF_PUBLIC_VITE_APP_TITLE__"};');
    const env = { VITE_APP_ID: "public-app", VITE_OAUTH_PORTAL_URL: "https://example.test", VITE_APP_TITLE: 'Title " <script> &', DATABASE_URL: "never-embed" };
    assert.equal((await applyPublicConfiguration(root, env)).filesUpdated, 2);
    const html = await fs.readFile(path.join(root, "index.html"), "utf8");
    const js = await fs.readFile(path.join(root, "assets", "app.js"), "utf8");
    assert(html.includes("&lt;script&gt;"));
    assert(!html.includes("<script>"));
    assert(!js.includes("never-embed"));
    const context = {};
    vm.runInNewContext(js, context, { timeout: 100 });
    assert.equal(context.config.title, env.VITE_APP_TITLE);
    assert.equal(context.config.id, "public-app");
    assert.equal((await applyPublicConfiguration(root, env)).filesUpdated, 0);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("missing login configuration blocks a placeholder publication, not an ordinary build", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "abrwf-public-test-"));
  try {
    await fs.writeFile(path.join(root, "index.html"), "<title>__ABRWF_PUBLIC_VITE_APP_TITLE__</title>");
    await assert.rejects(applyPublicConfiguration(root, {}), /login ausente/);
    await fs.writeFile(path.join(root, "index.html"), "<title>ABRWF</title>");
    assert.equal((await applyPublicConfiguration(root, {})).filesUpdated, 0);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
