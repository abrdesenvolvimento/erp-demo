import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const keys = [
  "VITE_APP_ID",
  "VITE_OAUTH_PORTAL_URL",
  "VITE_APP_TITLE",
  "VITE_APP_LOGO",
  "VITE_ANALYTICS_ENDPOINT",
  "VITE_ANALYTICS_WEBSITE_ID",
  "VITE_VAPID_PUBLIC_KEY",
];
const escapeHtml = value =>
  value.replace(
    /[&<>"']/g,
    char =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        char
      ]
  );
export function publicConfiguration(env) {
  // This list is intentional: never enumerate arbitrary process.env entries.
  const values = {
    VITE_APP_ID: env.VITE_APP_ID || env.MANUS_PROJECT_ID || "",
    VITE_OAUTH_PORTAL_URL:
      env.VITE_OAUTH_PORTAL_URL || env.MANUS_OAUTH_PORTAL_URL || "",
    VITE_APP_TITLE: env.VITE_APP_TITLE || env.MANUS_APP_TITLE || "ABRWF",
    VITE_APP_LOGO: env.VITE_APP_LOGO || env.MANUS_APP_LOGO || "/logo-abrwf.png",
    VITE_ANALYTICS_ENDPOINT:
      env.VITE_ANALYTICS_ENDPOINT || env.MANUS_ANALYTICS_ENDPOINT || "",
    VITE_ANALYTICS_WEBSITE_ID:
      env.VITE_ANALYTICS_WEBSITE_ID || env.MANUS_ANALYTICS_WEBSITE_ID || "",
    VITE_VAPID_PUBLIC_KEY: env.VITE_VAPID_PUBLIC_KEY || "",
  };
  return Object.fromEntries(keys.map(key => [key, String(values[key])]));
}
export async function applyPublicConfiguration(directory, env) {
  const values = publicConfiguration(env);
  const index = await fs.readFile(path.join(directory, "index.html"), "utf8");
  // Ordinary pre-existing builds do not require rewriting. Only this Dockerfile
  // produces these placeholders; the same source and login flow are preserved.
  const containsPlaceholder = index.includes("__ABRWF_PUBLIC_");
  if (containsPlaceholder) {
    if (!values.VITE_APP_ID || !values.VITE_OAUTH_PORTAL_URL)
      throw new Error(
        "Configuração pública de login ausente no ambiente de publicação."
      );
    const portal = new URL(values.VITE_OAUTH_PORTAL_URL);
    if (!["https:", "http:"].includes(portal.protocol))
      throw new Error("Protocolo público de login inválido.");
  }
  let filesUpdated = 0;
  const visit = async folder => {
    for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const file = path.join(folder, entry.name);
      if (entry.isDirectory()) {
        await visit(file);
        continue;
      }
      const extension = path.extname(entry.name);
      if (![".html", ".js"].includes(extension)) continue;
      const old = await fs.readFile(file, "utf8");
      let text = old;
      for (const key of keys) {
        const token = `__ABRWF_PUBLIC_${key}__`;
        if (extension === ".js") {
          text = text.split(JSON.stringify(token)).join(
            JSON.stringify(values[key])
              .replace(/\u2028/g, "\\u2028")
              .replace(/\u2029/g, "\\u2029")
          );
        } else {
          text = text.split(token).join(escapeHtml(values[key]));
        }
      }
      if (text !== old) {
        await fs.writeFile(file, text);
        filesUpdated++;
      }
    }
  };
  await visit(directory);
  return { filesUpdated };
}
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const directory = fileURLToPath(new URL("../dist/public", import.meta.url));
  const result = await applyPublicConfiguration(directory, process.env);
  console.log(
    `Configuração pública aplicada a ${result.filesUpdated} arquivo(s).`
  );
}
