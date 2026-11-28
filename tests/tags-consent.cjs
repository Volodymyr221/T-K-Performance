/* ═══════════════════════════════════════════════════════════
   Рекламні теги і згода на куки.

     node tests/tags-consent.cjs

   🔴 ЧОМУ ЦЕ ТЕСТ, А НЕ «ПЕРЕВІРИВ РУКАМИ ОДИН РАЗ».
   На банері написано «Nothing loads until you choose». Це не гасло,
   а зобовʼязання за PECR. Варто комусь колись вставити тег у <head>
   «як радить інструкція Google» — і напис стає неправдою, причому
   мовчки: сайт виглядає точно так само. Тест ловить саме це.

   Перевіряє три стани:
     1. нічого не натиснуто → жодного зовнішнього запиту, dataLayer порожній
     2. «Accept»            → gtm.js пішов, події доїжджають
     3. «Reject»            → знову нічого
   ═══════════════════════════════════════════════════════════ */
const { chromium } = require("playwright");
const { spawn } = require("child_process");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const PORT = 8731;

(async () => {
  const srv = spawn("python3", ["-m", "http.server", String(PORT), "--bind", "127.0.0.1"],
                    { cwd: ROOT, stdio: "ignore" });
  const done = (code) => { srv.kill(); process.exit(code); };
  await new Promise(r => setTimeout(r, 900));

  const b = await chromium.launch();
  const bad = [];
  const ok = (c, m) => { console.log((c ? "  ✅ " : "  ❌ ") + m); if (!c) bad.push(m); };

  async function open() {
    const ctx = await b.newContext();
    const hits = [];
    /* Назовні не пускаємо — лише фіксуємо спробу. */
    await ctx.route("**://www.googletagmanager.com/**", r => { hits.push(r.request().url()); r.abort(); });
    await ctx.route("**://bzrcdn.openai.com/**",        r => { hits.push(r.request().url()); r.abort(); });
    const p = await ctx.newPage();
    p.on("dialog", d => d.dismiss());
    /* 🪤 window.open мусить повернути ЩОСЬ істинне: інакше код чесно
       вважає вікно заблокованим і робить location.href = wa.me —
       сторінка йде геть разом із dataLayer, і тест бачить порожнечу. */
    await p.addInitScript(() => { window.open = () => ({ opener: null }); });
    await p.goto("http://127.0.0.1:" + PORT + "/", { waitUntil: "load" });
    return { ctx, p, hits };
  }
  const dl = p => p.evaluate(() =>
    (window.dataLayer || []).map(x => (x && x.event) || (x && x[0]) || "?"));

  let s;

  console.log("\n1. Поки людина нічого не натиснула:");
  s = await open();
  ok(await s.p.locator("#cc").isVisible(), "банер згоди видно");
  await s.p.locator('a[href^="tel:"]').first().click({ force: true }).catch(() => {});
  await s.p.waitForTimeout(300);
  ok(s.hits.length === 0, "жодного зовнішнього запиту (" + s.hits.length + ")");
  ok((await dl(s.p)).length === 0, "dataLayer порожній — дія до згоди не рахується");
  await s.ctx.close();

  console.log("\n2. Після «Accept»:");
  s = await open();
  await s.p.locator("#cc-ok").click();
  await s.p.waitForTimeout(400);
  ok(s.hits.some(u => /gtm\.js\?id=GTM-/.test(u)), "gtm.js запитано");
  let d = await dl(s.p);
  ok(d[0] === "consent", "перший запис — consent, ДО завантаження контейнера");
  await s.p.locator('a[href^="tel:"]').first().click({ force: true });
  await s.p.waitForTimeout(200);
  ok((await dl(s.p)).includes("call_click"), "клік по телефону → call_click");
  await s.p.fill("#f-name", "Test Driver");
  await s.p.fill("#f-phone", "07123456789");
  await s.p.fill("#f-reg", "AB12 CDE");      /* 🪤 знак теж обовʼязковий */
  await s.p.locator("#f-send").click();
  await s.p.waitForTimeout(400);
  d = await dl(s.p);
  ok(d.includes("enquiry_whatsapp"), "відправка форми → enquiry_whatsapp  [" + d.join(", ") + "]");
  await s.ctx.close();

  console.log("\n3. Після «Reject»:");
  s = await open();
  await s.p.locator("#cc-no").click();
  await s.p.waitForTimeout(400);
  ok(s.hits.length === 0, "нічого не завантажено (" + s.hits.length + ")");
  await s.p.locator('a[href^="tel:"]').first().click({ force: true });
  await s.p.waitForTimeout(200);
  ok((await dl(s.p)).length === 0, "дія не потрапила в dataLayer");
  await s.ctx.close();

  await b.close();
  console.log(bad.length ? "\n🔴 ПРОВАЛЕНО: " + bad.length : "\n✅ усе зійшлося");
  done(bad.length ? 1 : 0);
})();
