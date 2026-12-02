/* ═══════════════════════════════════════════════════════════
   Google tag, Consent Mode v2 і згода на куки.

     node tests/tags-consent.cjs

   🔴 ЧОМУ ЦЕ ТЕСТ, А НЕ «ПЕРЕВІРИВ РУКАМИ ОДИН РАЗ».
   Тег у <head> вантажиться ЗАВЖДИ — цього вимагає Google Ads,
   інакше він тега не бачить. Усе, що стоїть між сайтом і законом,
   це три рядки `gtag('consent','default', ... denied)` ВИЩЕ за
   gtm.js. Варто комусь переставити їх нижче, або прибрати як
   «зайві» — і сайт виглядає точно так само, а куки вже пишуться
   без згоди. Тест ловить саме це.

   Піксель OpenAI Consent Mode не вміє, тому для нього діє старе
   правило: його немає в документі до «Прийняти».
   ═══════════════════════════════════════════════════════════ */
const { chromium } = require("playwright");
const { spawn } = require("child_process");
const path = require("path");
const fs = require("fs");

const ROOT = path.resolve(__dirname, "..");
const PORT = 8731;

(async () => {
  const srv = spawn("python3", ["-m", "http.server", String(PORT), "--bind", "127.0.0.1"],
                    { cwd: ROOT, stdio: "ignore" });
  const done = (c) => { srv.kill(); process.exit(c); };
  await new Promise(r => setTimeout(r, 900));

  const b = await chromium.launch();
  const bad = [];
  const ok = (c, m) => { console.log((c ? "  ✅ " : "  ❌ ") + m); if (!c) bad.push(m); };

  async function open(store) {
    const ctx = await b.newContext();
    const hits = [];
    await ctx.route("**://www.googletagmanager.com/**", r => { hits.push("gtag"); r.abort(); });
    await ctx.route("**://bzrcdn.openai.com/**",        r => { hits.push("openai"); r.abort(); });
    const p = await ctx.newPage();
    p.on("dialog", d => d.dismiss());
    /* 🪤 window.open мусить повертати ІСТИННЕ: інакше код чесно
       вважає вікно заблокованим і робить location.href = wa.me —
       сторінка йде геть разом із dataLayer, і тест бачить порожнечу
       там, де насправді все працює. */
    await p.addInitScript(() => { window.open = () => ({ opener: null }); });
    if (store) await p.addInitScript(v => {
      try { localStorage.setItem("tk-cc", v); } catch (e) {}
    }, store);
    await p.goto("http://127.0.0.1:" + PORT + "/", { waitUntil: "load" });
    return { ctx, p, hits };
  }

  /* Сирий dataLayer: і події, і виклики gtag(...) як масиви. */
  const raw = p => p.evaluate(() => (window.dataLayer || []).map(x =>
    (x && x.event) ? { ev: x.event } : { args: Array.prototype.slice.call(x) }));
  const consents = d => d.filter(x => x.args && x.args[0] === "consent");
  const events   = d => d.filter(x => x.ev).map(x => x.ev);

  let s, d, c;

  console.log("\n1. Перший візит, нічого не натиснуто:");
  s = await open();
  ok(s.hits.includes("gtag"), "gtag/js запитано — Google побачить тег");
  ok(!s.hits.includes("openai"), "піксель OpenAI НЕ завантажено");
  d = await raw(s.p);
  c = consents(d);
  ok(c.length === 1 && c[0].args[1] === "default", "є рівно один consent default");
  ok(c[0].args[2].ad_storage === "denied" &&
     c[0].args[2].ad_user_data === "denied" &&
     c[0].args[2].ad_personalization === "denied" &&
     c[0].args[2].analytics_storage === "denied", "усі чотири сигнали — denied");
  ok(c[0].args[2].wait_for_update > 0, "wait_for_update виставлено");
  ok(d.some(x => x.args && x.args[0] === "set" &&
                 x.args[1] === "ads_data_redaction" && x.args[2] === true),
     "ads_data_redaction увімкнено до згоди");
  /* 🔴 Найважливіше: згода мусить бути в черзі РАНІШЕ, ніж контейнер. */
  ok(d.indexOf(c[0]) === 0, "consent default — найперший запис у dataLayer");
  ok(await s.p.locator("#cc").isVisible(), "банер згоди видно");
  await s.ctx.close();

  console.log("\n2. Після «Accept»:");
  s = await open();
  await s.p.locator("#cc-ok").click();
  await s.p.waitForTimeout(400);
  d = await raw(s.p);
  c = consents(d);
  ok(c.length === 2 && c[1].args[1] === "update", "пішов consent update");
  ok(c[1].args[2].ad_storage === "granted" &&
     c[1].args[2].ad_user_data === "granted" &&
     c[1].args[2].ad_personalization === "granted", "update = granted");
  ok(s.hits.includes("openai"), "тепер завантажився й піксель OpenAI");
  await s.p.locator('a[href^="tel:"]').first().click({ force: true });
  await s.p.waitForTimeout(200);
  ok(events(await raw(s.p)).includes("call_click"), "клік по телефону → call_click");
  const conv = d => d.filter(x => x.args && x.args[0] === "event" && x.args[1] === "conversion");
  ok(conv(await raw(s.p)).length === 1, "і одна конверсія в Google Ads");
  await s.p.fill("#f-name", "Test Driver");
  await s.p.fill("#f-phone", "07123456789");
  await s.p.fill("#f-reg", "AB12 CDE");        /* 🪤 знак теж обовʼязковий */
  await s.p.locator("#f-send").click();
  await s.p.waitForTimeout(400);
  const ev = events(await raw(s.p));
  ok(ev.includes("enquiry_whatsapp"), "відправка форми → enquiry_whatsapp  [" + ev.join(", ") + "]");
  const cc = conv(await raw(s.p));
  ok(cc.length === 2, "дві конверсії всього — по одній на дію (" + cc.length + ")");
  ok(/^AW-\d+\/.+/.test(cc[0].args[2].send_to), "send_to має вигляд AW-…/мітка");
  await s.ctx.close();

  console.log("\n3. Після «Reject»:");
  s = await open();
  await s.p.locator("#cc-no").click();
  await s.p.waitForTimeout(400);
  c = consents(await raw(s.p));
  ok(c.length === 2 && c[1].args[1] === "update" && c[1].args[2].ad_storage === "denied",
     "пішов consent update = denied");
  ok(!s.hits.includes("openai"), "піксель OpenAI так і не завантажився");
  await s.ctx.close();

  console.log("\n4. Повернувся той, хто вже погодився:");
  s = await open("yes");
  d = await raw(s.p);
  c = consents(d);
  ok(c[0].args[2].ad_storage === "granted", "default одразу granted, без очікування");
  ok(d.some(x => x.args && x.args[1] === "ads_data_redaction" && x.args[2] === false),
     "ads_data_redaction вимкнено");
  ok(await s.p.locator("#cc").isHidden(), "банер не показується вдруге");
  await s.ctx.close();

  /* 🪤 Ідентифікатор акаунта живе у ДВОХ місцях: літералом у <head>
     (бо config.js підключається пізніше) і всередині мітки конверсії
     в config.js. Розʼїдуться — конверсії підуть у чужий акаунт або
     нікуди, і жоден клік цього не покаже. */
  console.log("\n5. Два місця з ідентифікатором акаунта:");
  const head = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  const cfg  = fs.readFileSync(path.join(ROOT, "assets/js/config.js"), "utf8");
  const inHead = (head.match(/gtag\/js\?id=(AW-\d+)/) || [])[1];
  const inCfg  = (cfg.match(/"(AW-\d+)\/[^"]+"/) || [])[1];
  ok(!!inHead, "у <head> знайдено AW-… (" + inHead + ")");
  ok(!!inCfg, "у config.js знайдено мітку з AW-… (" + inCfg + ")");
  ok(inHead === inCfg, "ідентифікатори збігаються");
  ok((head.match(/gtag\("config", "(AW-\d+)"\)/) || [])[1] === inHead,
     "gtag config вказує на той самий акаунт");
  /* Шукаємо саме src=, а не будь-яку згадку: у коментарі вище
     `gtm.js?id=` названо навмисно, щоб пояснити, чому його тут нема. */
  ok(!/src="[^"]*\/gtm\.js\?id=/.test(head),
     "контейнера GTM більше немає — два теги на сторінці не стоять");

  await b.close();
  console.log(bad.length ? "\n🔴 ПРОВАЛЕНО: " + bad.length : "\n✅ усе зійшлося");
  done(bad.length ? 1 : 0);
})();
