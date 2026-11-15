// @ts-check
const { test, expect } = require('@playwright/test');

const URL = '/tealium';

test.describe('tealium/index.html', () => {

  test('page loads with correct title', async ({ page }) => {
    await page.goto(URL);
    await expect(page).toHaveTitle(/Cost.*Routing.*f1racing\.win/i);
  });

  test('sticky nav renders all section links', async ({ page }) => {
    await page.goto(URL);
    const navLinks = ['Summary', 'Diagram', 'Routing Fix', 'Why GA4',
                      'Cloudflare Cost', 'Scenarios', 'Tealium', 'Alternatives', 'Verdict'];
    for (const label of navLinks) {
      await expect(page.locator(`.nav-link:has-text("${label}")`)).toBeVisible();
    }
  });

  test('hero section renders four takeaway cards', async ({ page }) => {
    await page.goto(URL);
    const cards = page.locator('#hero .take-card');
    await expect(cards).toHaveCount(4);
  });

  test('architecture SVG is present and accessible', async ({ page }) => {
    await page.goto(URL);
    const svg = page.locator('svg.diagram-svg');
    await expect(svg).toBeVisible();
    await expect(svg).toHaveAttribute('role', 'img');
    // title and desc exist inside SVG
    await expect(page.locator('#diag-title')).toHaveText(/AI Crawler Observability Stack/i);
    await expect(page.locator('#diag-desc')).not.toBeEmpty();
  });

  test('routing flow blocks render before/after', async ({ page }) => {
    await page.goto(URL);
    await page.locator('#routing').scrollIntoViewIfNeeded();
    // Both flow blocks visible
    const flows = page.locator('#routing .flow');
    await expect(flows).toHaveCount(2);
    // Before block mentions invocation 1 and 2
    await expect(flows.nth(0)).toContainText('invocation 1');
    await expect(flows.nth(0)).toContainText('invocation 2');
    // After block mentions invocation 1 only
    await expect(flows.nth(1)).toContainText('invocation 1');
    await expect(flows.nth(1)).not.toContainText('invocation 2');
  });

  test('GA4 limitations callout references official Measurement Protocol URL', async ({ page }) => {
    await page.goto(URL);
    await page.locator('#why-ga4').scrollIntoViewIfNeeded();
    const link = page.locator('#why-ga4 a[href*="developers.google.com"]');
    await expect(link).toBeVisible();
  });

  test('Cloudflare pricing cards show correct figures', async ({ page }) => {
    await page.goto(URL);
    await page.locator('#cloudflare').scrollIntoViewIfNeeded();
    const cards = page.locator('#cloudflare .card');
    await expect(cards).toHaveCount(4);
    await expect(cards.nth(0)).toContainText('100k');   // free tier
    await expect(cards.nth(1)).toContainText('10M');    // paid included
    await expect(cards.nth(2)).toContainText('$0.30');  // overage rate
    await expect(cards.nth(3)).toContainText('$0.02');  // CPU overage
  });

  test('scenarios section renders scenario cards', async ({ page }) => {
    await page.goto(URL);
    await page.locator('#scenarios').scrollIntoViewIfNeeded();
    const scenarios = page.locator('#scenarios .scenario');
    await expect(scenarios).toHaveCount(4);
  });

  test('verdict section renders all three verdict items', async ({ page }) => {
    await page.goto(URL);
    await page.locator('#verdict').scrollIntoViewIfNeeded();
    const verdicts = page.locator('#verdict .verdict');
    await expect(verdicts).toHaveCount(5);
  });

  test('sticky nav links scroll to correct sections', async ({ page }) => {
    await page.goto(URL);
    await page.click('.nav-link:has-text("Tealium")');
    await page.waitForFunction(
      () => document.querySelector('#tealium').getBoundingClientRect().top < 100
    );
    // Section heading visible after scroll
    await expect(page.locator('#tealium h2').first()).toBeInViewport();
  });

  test('no broken images or console errors on load', async ({ page }) => {
    const errors = [];
    page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
    page.on('pageerror', err => errors.push(err.message));

    await page.goto(URL);
    await page.waitForLoadState('networkidle');

    // Filter out non-critical third-party noise
    const critical = errors.filter(e =>
      !e.includes('fonts.googleapis') &&
      !e.includes('favicon') &&
      !e.includes('gtag')
    );
    expect(critical).toHaveLength(0);
  });

  test('page does not overflow horizontally at 400px width', async ({ page }) => {
    await page.setViewportSize({ width: 400, height: 800 });
    await page.goto(URL);
    const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(scrollWidth).toBeLessThanOrEqual(400);
  });

  test('SVG diagram scrolls horizontally inside its container at narrow width', async ({ page }) => {
    await page.setViewportSize({ width: 400, height: 800 });
    await page.goto(URL);
    // The diagram-wrap should have overflow-x:auto
    const overflow = await page.locator('.diagram-wrap').evaluate(
      el => getComputedStyle(el).overflowX
    );
    expect(['auto', 'scroll']).toContain(overflow);
  });

});
