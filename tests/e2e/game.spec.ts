import { Browser, Page, expect, test } from '@playwright/test';

declare global {
  interface Window {
    __game: any;
    __padSim: any;
  }
}

const phase = (page: Page) => page.evaluate(() => `${window.__game.screen}/${window.__game.play}`);

// Les tests tournent sans carte graphique (rendu logiciel) : petite fenêtre et qualité basse.
test.setTimeout(420_000);

async function openHost(browser: Browser, errors: string[], url = '/') {
  const ctx = await browser.newContext({ viewport: { width: 420, height: 240 } });
  await ctx.addInitScript(() => {
    if (!localStorage.getItem('rm_profile_v2')) localStorage.setItem('rm_profile_v2', JSON.stringify({ settings: { quality: 'low', music: 0, sfx: 0 } }));
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(url);
  return page;
}

test('solo : le téléphone sert de télécommande puis de manette, le score arrive au classement', async ({ browser, baseURL }) => {
  const errors: string[] = [];
  const host = await openHost(browser, errors);
  const codeEl = host.getByTestId('room-code');
  await expect(codeEl).toHaveText(/^[A-Z]{4}$/, { timeout: 20_000 });
  const code = (await codeEl.textContent())!;

  // la manette rejoint le salon
  const pad = await browser.newPage({ viewport: { width: 560, height: 300 } });
  pad.on('pageerror', (e) => errors.push(e.message));
  await pad.goto(`/pad?sim=1&room=${code}`);
  const name = `E2E${Math.floor(Math.random() * 1e6)}`.slice(0, 12);
  await pad.fill('#name', name);
  await pad.click('#go');
  await expect.poll(() => pad.evaluate(() => window.__padSim.state().slot)).toBe(0);
  await expect(host.locator('.padchip.on')).toHaveCount(1);

  // lancement depuis le téléphone -> compte à rebours -> en vol
  await pad.click('[data-id="solo"]');
  await expect.poll(() => phase(host), { timeout: 150_000 }).toBe('game/playing');
  await expect.poll(() => pad.evaluate(() => window.__padSim.state().pilot)).toBe(true);

  // les entrées de la manette font bouger la fusée
  const x0 = await host.evaluate(() => window.__game.pilots[0].x);
  await pad.evaluate(() => window.__padSim.set(1, 0));
  await expect.poll(() => host.evaluate(() => window.__game.pilots[0].x), { timeout: 30_000 }).toBeGreaterThan(x0 + 2);

  // on pique vers le sol : le bouclier de départ saute, puis crash et fin de manche
  await pad.evaluate(() => window.__padSim.set(0, -1));
  await expect.poll(() => host.evaluate(() => window.__game.screen), { timeout: 150_000 }).toBe('over');
  await expect(host.locator('.card')).toContainText('Distance');

  // le score arrive au classement
  await expect
    .poll(
      async () => {
        const r = await host.request.get(`${baseURL}/api/leaderboard?mode=solo&limit=100`);
        const j = await r.json();
        return j.entries.some((e: { name: string }) => e.name === name);
      },
      { timeout: 20_000 },
    )
    .toBe(true);
  // la manette voit l'écran de fin et peut relancer
  await expect(pad.locator('[data-id="replay"]')).toBeVisible();
  await pad.evaluate(() => window.__padSim.set(0, 0));
  await pad.click('[data-id="replay"]');
  await expect.poll(() => host.evaluate(() => window.__game.screen), { timeout: 30_000 }).toBe('game');
  expect(errors).toEqual([]);
});

test('écran partagé : deux claviers, une manche de survie, puis les résultats', async ({ browser }) => {
  const errors: string[] = [];
  const host = await openHost(browser, errors);
  await host.click('[data-act="local"]');
  await host.click('[data-act="kb"][data-arg="0"]');
  await host.click('[data-act="kb"][data-arg="1"]');
  await expect(host.locator('.seat.on')).toHaveCount(2);
  await host.click('[data-act="cfg"][data-arg="mode:survival"]');
  await host.click('[data-act="cfg"][data-arg="rounds:1"]');
  await host.click('[data-act="start"]');
  await expect.poll(() => phase(host), { timeout: 150_000 }).toBe('game/playing');
  expect(await host.evaluate(() => window.__game.pilots.length)).toBe(2);
  // le joueur 1 pique (S), le joueur 2 aussi (flèche bas) : trois vies chacun
  await host.keyboard.down('KeyS');
  await host.keyboard.down('ArrowDown');
  await expect.poll(() => host.evaluate(() => window.__game.screen), { timeout: 150_000 }).toBe('results');
  await host.keyboard.up('KeyS');
  await host.keyboard.up('ArrowDown');
  await expect(host.locator('.standings .row')).toHaveCount(2);
  expect(await host.evaluate(() => window.__game.pilots.map((p: any) => p.crashes))).toEqual(expect.arrayContaining([3]));
  expect(errors).toEqual([]);
});

test('écran partagé : course, ligne d’arrivée, points et manche suivante', async ({ browser }) => {
  const errors: string[] = [];
  const host = await openHost(browser, errors);
  await host.click('[data-act="local"]');
  await host.click('[data-act="kb"][data-arg="0"]');
  await host.click('[data-act="kb"][data-arg="1"]');
  await host.click('[data-act="start"]');
  await expect.poll(() => phase(host), { timeout: 150_000 }).toBe('game/playing');
  expect(await host.evaluate(() => window.__game.world.finishZ)).toBe(3000);
  // on place un pilote près de la ligne ; le pilote automatique la lui fait franchir
  const nearFinish = (i: number) =>
    host.evaluate((i) => {
      const g = window.__game;
      g.debugAuto = true;
      const p = g.pilots[i];
      const at = g.world.pathAt(2850);
      p.z = 2850;
      p.x = at.x;
      p.y = at.y;
      p.invulnT = 3;
    }, i);
  await nearFinish(0);
  await expect.poll(() => host.evaluate(() => window.__game.pilots[0].finished), { timeout: 60_000 }).toBe(true);
  // le premier arrivé déclenche le délai de fin de manche
  expect(await host.evaluate(() => window.__game.deadline)).toBeGreaterThan(0);
  expect(await host.evaluate(() => window.__game.screen)).toBe('game');
  await nearFinish(1);
  await expect.poll(() => host.evaluate(() => window.__game.screen), { timeout: 60_000 }).toBe('results');
  await expect(host.locator('.card h2')).toContainText('Manche 1 / 3');
  await expect(host.locator('.standings .row').first()).toContainText('+10');
  // « Manche suivante » a le focus : Entrée relance, les points sont conservés
  await host.keyboard.press('Enter');
  await expect.poll(() => host.evaluate(() => window.__game.session.round), { timeout: 30_000 }).toBe(2);
  expect(await host.evaluate(() => window.__game.seats.map((s: any) => s.points))).toEqual([10, 7]);
  expect(errors).toEqual([]);
});

test('en ligne : deux écrans distincts, un salon, une course synchronisée et un classement', async ({ browser }) => {
  const errors: string[] = [];
  const a = await openHost(browser, errors);
  await a.click('[data-act="online"]');
  await a.fill('#f-name', 'Alice');
  await a.click('[data-act="create"]');
  const codeEl = a.getByTestId('online-code');
  await expect(codeEl).toHaveText(/^[A-Z]{4}$/, { timeout: 20_000 });
  const code = (await codeEl.textContent())!;

  // le second joueur arrive par le lien d'invitation
  const b = await openHost(browser, errors, `/?salon=${code}`);
  await b.fill('#f-name', 'Bob');
  await b.click('[data-act="join"]');
  await expect(b.getByTestId('online-code')).toHaveText(code);
  await expect(a.locator('.seat.on')).toHaveCount(2);
  // seul l'hôte règle et lance
  await expect(b.locator('[data-act="ostart"]')).toHaveCount(0);
  await a.click('[data-act="ocfg"][data-arg="mode:survival"]');
  await a.click('[data-act="ocfg"][data-arg="rounds:1"]');
  await expect(b.locator('.seg.sel', { hasText: 'Survie' })).toBeVisible();
  await a.click('[data-act="ostart"]');

  await expect.poll(() => phase(a), { timeout: 150_000 }).toBe('game/playing');
  await expect.poll(() => phase(b), { timeout: 150_000 }).toBe('game/playing');
  // même ville des deux côtés
  expect(await a.evaluate(() => window.__game.world.seed)).toBe(await b.evaluate(() => window.__game.world.seed));
  // chacun voit l'autre avancer
  await expect.poll(() => a.evaluate(() => [...window.__game.remotes.values()][0]?.z ?? 0), { timeout: 60_000 }).toBeGreaterThan(30);
  await expect.poll(() => b.evaluate(() => [...window.__game.remotes.values()][0]?.z ?? 0), { timeout: 60_000 }).toBeGreaterThan(30);

  // Bob s'écrase trois fois ; Alice reste en vol (pilote automatique) et gagne
  await a.evaluate(() => (window.__game.debugAuto = true));
  await b.keyboard.down('KeyS');
  await expect.poll(() => a.evaluate(() => window.__game.screen), { timeout: 180_000 }).toBe('results');
  await expect.poll(() => b.evaluate(() => window.__game.screen), { timeout: 30_000 }).toBe('results');
  await b.keyboard.up('KeyS');
  await expect(a.locator('.standings .row').first()).toContainText('Alice');
  await expect(b.locator('.standings .row')).toHaveCount(2);
  await expect(a.locator('[data-act="ostart"]')).toBeVisible();
  // retour au salon pour tout le monde
  await a.click('[data-act="otolobby"]');
  await expect.poll(() => b.evaluate(() => window.__game.screen), { timeout: 20_000 }).toBe('olobby');
  expect(errors).toEqual([]);
});

test('le WebSocket refuse un salon de manettes inexistant', async ({ page }) => {
  await page.goto('/pad?sim=1&room=ZZZZ');
  await page.fill('#name', 'Testeur');
  await page.click('#go');
  await expect(page.locator('#msg')).toContainText('introuvable');
});

test('en ligne : code de salon inconnu', async ({ browser }) => {
  const page = await openHost(browser, [], '/?salon=ZZZZ');
  await page.fill('#f-name', 'Testeur');
  await page.click('[data-act="join"]');
  await expect(page.locator('#f-err')).toContainText('introuvable');
});
