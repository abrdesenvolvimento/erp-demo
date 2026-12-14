FROM node:22-bookworm-slim
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10.4.1 --activate
COPY package.json pnpm-lock.yaml ./
COPY patches ./patches
RUN pnpm install --frozen-lockfile
COPY . .
# Only public placeholders are compiled. Credentials are supplied at runtime.
RUN VITE_APP_ID=__ABRWF_PUBLIC_VITE_APP_ID__ \
    VITE_OAUTH_PORTAL_URL=__ABRWF_PUBLIC_VITE_OAUTH_PORTAL_URL__ \
    VITE_APP_TITLE=__ABRWF_PUBLIC_VITE_APP_TITLE__ \
    VITE_APP_LOGO=__ABRWF_PUBLIC_VITE_APP_LOGO__ \
    VITE_ANALYTICS_ENDPOINT=__ABRWF_PUBLIC_VITE_ANALYTICS_ENDPOINT__ \
    VITE_ANALYTICS_WEBSITE_ID=__ABRWF_PUBLIC_VITE_ANALYTICS_WEBSITE_ID__ \
    VITE_VAPID_PUBLIC_KEY=__ABRWF_PUBLIC_VITE_VAPID_PUBLIC_KEY__ \
    pnpm build
ENV NODE_ENV=production
EXPOSE 3000
CMD ["sh", "-c", "node scripts/apply-public-runtime-config.mjs && exec node dist/index.js"]
