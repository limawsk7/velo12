import http from "node:http";
import { chromium } from "playwright";

const PORT = Number(process.env.PORT || 8080);
const SUPABASE_URL = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
const WORKER_TOKEN = process.env.DROPSHIP_WORKER_TOKEN || "";
const WORKER_ID = process.env.WORKER_ID || "c7drop-login-worker";
const LOGIN_URL = process.env.C7DROP_LOGIN_URL || "https://www.c7drop.com.br/minha-conta/";
const POLL_MS = Number(process.env.POLL_INTERVAL_MS || 20000);
let busy = false;
let lastRun = null;
let lastError = null;

const server = http.createServer((req, res) => {
  if (req.url === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, worker: WORKER_ID, busy, lastRun, lastError }));
    return;
  }
  res.writeHead(404);
  res.end("not found");
});
server.listen(PORT, "0.0.0.0");

async function api(body) {
  const response = await fetch(`${SUPABASE_URL}/functions/v1/dropship-worker`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-worker-token": WORKER_TOKEN },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.error) throw new Error(data.error || `Supabase worker API respondeu HTTP ${response.status}`);
  return data;
}

async function heartbeat(status, details = {}) {
  try { await api({ action: "worker_heartbeat", worker_id: WORKER_ID, status, details }); }
  catch (error) { console.error("[worker] heartbeat failed:", error.message); }
}

async function hasChallenge(page) {
  return await page.locator('iframe[src*="recaptcha"], iframe[src*="hcaptcha"], [class*="captcha"], [id*="captcha"], input[name*="captcha"]').count() > 0;
}

async function verifyLogin(credentials) {
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"] });
  const context = await browser.newContext({ viewport: { width: 1365, height: 900 }, locale: "pt-BR", timezoneId: "America/Sao_Paulo" });
  const page = await context.newPage();
  try {
    await page.goto(LOGIN_URL, { waitUntil: "domcontentloaded", timeout: 45000 });
    const loginPath = new URL(page.url()).pathname;
    const email = page.locator('input[type="email"], input#username, input[name="username"], input[name="log"], input[autocomplete="username"], input[name*="email" i], input[placeholder*="email" i]').first();
    const password = page.locator('input[type="password"]').first();
    await email.waitFor({ state: "visible", timeout: 20000 });
    await email.fill(credentials.email);
    await password.fill(credentials.password);
    const submit = page.getByRole("button", { name: /entrar/i }).first();
    if (await submit.count()) await submit.click();
    else await page.locator('button[type="submit"], input[type="submit"]').first().click();
    await page.waitForTimeout(12000);

    if (await hasChallenge(page)) {
      return { status: "manual_action_required", message: "A C7Drop apresentou uma validação de segurança/CAPTCHA. Conclua o acesso manualmente no site do fornecedor.", metadata: { url: page.url(), challenge: true } };
    }

    const currentUrl = new URL(page.url());
    const emailFieldVisible = await page.locator('input[type="email"], input#username, input[name="username"], input[name="log"], input[autocomplete="username"], input[name*="email" i], input[placeholder*="email" i]').first().isVisible().catch(() => false);
    const passwordFieldVisible = await page.locator('input[type="password"]').first().isVisible().catch(() => false);
    const stillOnLogin = emailFieldVisible && passwordFieldVisible;
    const rawBodyText = await page.locator("body").innerText().catch(() => "");
    const bodyText = rawBodyText.replaceAll(credentials.email, "[email]").slice(0, 6000);
    const successText = /minha conta|meus pedidos|sair|minha área|minha area|olá[,! ]/i.test(bodyText);
    const successUrl = currentUrl.pathname !== loginPath;
    if (!stillOnLogin && (successText || successUrl)) {
      return { status: "connected", message: "Login validado com sucesso no site oficial da C7Drop.", metadata: { url: currentUrl.href, verified_at: new Date().toISOString() } };
    }

    const invalidText = /senha incorreta|senha que você digitou|senha que voce digitou|email ou senha|credenciais inválidas|credenciais invalidas|usuário não encontrado|usuario nao encontrado|não encontramos sua conta|nao encontramos sua conta|(?:senha|e-?mail).{0,80}(?:inválid|incorret|não confere|nao confere)|(?:inválid|incorret).{0,80}(?:senha|e-?mail)/i.test(bodyText);
    if (invalidText) {
      return { status: "invalid_credentials", message: "A C7Drop recusou o e-mail ou a senha informados. Confira os dados e tente novamente.", metadata: { url: currentUrl.href } };
    }
    const visibleError = bodyText.match(/(?:erro|falha|não foi possível|nao foi possivel|tente novamente)[^\n]{0,180}/i)?.[0] ?? null;
    return { status: "manual_action_required", message: visibleError ? `A C7Drop não confirmou o login: ${visibleError}` : "O site não apresentou uma confirmação clara do login. É necessária validação manual para não marcar a conta incorretamente como conectada.", metadata: { url: currentUrl.href, login_form_visible: stillOnLogin, page_title: await page.title().catch(() => ""), password_field_count: await page.locator('input[type="password"]').count() } };
  } finally {
    await context.close().catch(() => {});
    await browser.close().catch(() => {});
  }
}

async function processQueue() {
  if (busy) return;
  busy = true;
  lastRun = new Date().toISOString();
  try {
    const data = await api({ action: "list_c7drop_signup_requests", include_manual: false, limit: 25, offset: 0 });
    const requests = Array.isArray(data.requests) ? data.requests : [];
    await heartbeat("online", { pending_accounts: requests.length, last_run: lastRun });
    for (const account of requests) {
      if (!account?.userId || !account?.email || !account?.password) continue;
      try {
        const result = await verifyLogin(account);
        await api({ action: "update_c7drop_signup", user_id: account.userId, status: result.status, message: result.message, metadata: result.metadata });
        console.log(`[worker] account ${account.userId}: ${result.status}`);
      } catch (error) {
        console.error(`[worker] account ${account.userId} verification failed:`, error.message);
        await api({
          action: "update_c7drop_signup", user_id: account.userId, status: "manual_action_required",
          message: "O verificador não conseguiu concluir o acesso à C7Drop. A equipe precisa revisar o login do fornecedor.",
          metadata: { error: String(error.message).slice(0, 300) },
        }).catch(() => {});
      }
    }
    lastError = null;
    await heartbeat("online", { processed_accounts: requests.length, last_run: lastRun });
  } catch (error) {
    lastError = String(error.message || error).slice(0, 500);
    console.error("[worker] queue error:", lastError);
    await heartbeat("error", { error: lastError, last_run: lastRun });
  } finally { busy = false; }
}

if (!SUPABASE_URL || !WORKER_TOKEN) { console.error("SUPABASE_URL and DROPSHIP_WORKER_TOKEN are required"); process.exit(1); }
await heartbeat("starting");
await processQueue();
server.close();
process.exit(lastError ? 1 : 0);
