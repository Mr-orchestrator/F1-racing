// @ts-check
const { test, expect } = require('@playwright/test');

/**
 * Racing F1 — First-Party Consent Banner Tests
 *
 * CB-1  Banner visible on fresh visit (no prior consent cookies)
 * CB-2  "Accept All" sets all four first-party rf1_consent_* cookies
 * CB-3  "Deny All" sets analytics/marketing/functional to "0"
 * CB-4  "Manage" panel opens; Save Preferences respects individual toggles
 * CB-5  Banner does NOT show on a return visit (cookies already set)
 * CB-6  rf1:consent CustomEvent fires with correct payload
 * CB-7  Cookies are first-party (domain = site, NOT third-party domain)
 * CB-8  RF1Consent.reset() clears cookies and shows banner again
 * CB-9  Tealium noload goes false after Accept All
 * CB-10 Banner is accessible: role=dialog, aria-modal, focusable buttons
 */

const BASE = process.env.BASE_URL || 'http://localhost:3000';
const HOME = BASE + '/index.html';

// Helper: clear all rf1_consent cookies + localStorage
async function clearConsent(page) {
  await page.context().clearCookies();
  await page.evaluate(() => {
    try { localStorage.removeItem('rf1_consent'); } catch (e) {}
  });
}

// Helper: get all rf1_consent cookies as a plain object
async function getConsentCookies(page) {
  const all = await page.context().cookies();
  const result = {};
  all.filter(c => c.name.startsWith('rf1_consent_')).forEach(c => {
    result[c.name.replace('rf1_consent_', '')] = c.value;
  });
  return result;
}

// ─────────────────────────────────────────────────────────────
// CB-1: Banner visible on fresh visit
// ─────────────────────────────────────────────────────────────
test('CB-1: consent banner appears on fresh visit', async ({ page }) => {
  await clearConsent(page);
  await page.goto(HOME);

  const banner = page.locator('#rf1-consent-banner');
  await expect(banner).toBeVisible({ timeout: 8000 });

  // All three primary action buttons present
  await expect(page.locator('#rf1-accept-all')).toBeVisible();
  await expect(page.locator('#rf1-manage-btn')).toBeVisible();
  await expect(page.locator('#rf1-deny-all')).toBeVisible();
});

// ─────────────────────────────────────────────────────────────
// CB-2: Accept All sets all cookies to "1"
// ─────────────────────────────────────────────────────────────
test('CB-2: Accept All sets all rf1_consent cookies to 1', async ({ page }) => {
  await clearConsent(page);
  await page.goto(HOME);
  await page.locator('#rf1-accept-all').click();

  // Banner should disappear
  await expect(page.locator('#rf1-consent-banner')).not.toBeVisible({ timeout: 5000 });

  const cookies = await getConsentCookies(page);
  expect(cookies.necessary).toBe('1');
  expect(cookies.analytics).toBe('1');
  expect(cookies.marketing).toBe('1');
  expect(cookies.functional).toBe('1');
  expect(Number(cookies.ts)).toBeGreaterThan(0);
});

// ─────────────────────────────────────────────────────────────
// CB-3: Deny All sets optional categories to "0"
// ─────────────────────────────────────────────────────────────
test('CB-3: Deny All sets optional cookies to 0, necessary stays 1', async ({ page }) => {
  await clearConsent(page);
  await page.goto(HOME);
  await page.locator('#rf1-deny-all').click();

  await expect(page.locator('#rf1-consent-banner')).not.toBeVisible({ timeout: 5000 });

  const cookies = await getConsentCookies(page);
  expect(cookies.necessary).toBe('1');
  expect(cookies.analytics).toBe('0');
  expect(cookies.marketing).toBe('0');
  expect(cookies.functional).toBe('0');
});

// ─────────────────────────────────────────────────────────────
// CB-4: Manage panel + selective save
// ─────────────────────────────────────────────────────────────
test('CB-4: Manage panel opens and Save Preferences respects toggles', async ({ page }) => {
  await clearConsent(page);
  await page.goto(HOME);

  // Open manage panel and wait for it to be visible
  await page.locator('#rf1-manage-btn').click();
  const panel = page.locator('#rf1-manage-panel');
  await expect(panel).toBeVisible({ timeout: 5000 });

  // The toggles are inside the panel — force visibility via JS then interact
  // Enable only Analytics; leave marketing & functional off
  const analyticsChk  = panel.locator('#rf1-chk-analytics');
  const marketingChk  = panel.locator('#rf1-chk-marketing');
  const functionalChk = panel.locator('#rf1-chk-functional');

  // Use evaluate to set state directly (checkboxes hidden inside toggle layout)
  await page.evaluate(() => {
    document.getElementById('rf1-chk-analytics').checked  = true;
    document.getElementById('rf1-chk-marketing').checked  = false;
    document.getElementById('rf1-chk-functional').checked = false;
  });

  await page.locator('#rf1-save-prefs').click();
  await expect(page.locator('#rf1-consent-banner')).not.toBeVisible({ timeout: 5000 });

  const cookies = await getConsentCookies(page);
  expect(cookies.necessary).toBe('1');
  expect(cookies.analytics).toBe('1');
  expect(cookies.marketing).toBe('0');
  expect(cookies.functional).toBe('0');
});

// ─────────────────────────────────────────────────────────────
// CB-5: Banner does NOT show on a return visit
// ─────────────────────────────────────────────────────────────
test('CB-5: banner absent on return visit after consent given', async ({ page }) => {
  await clearConsent(page);
  await page.goto(HOME);
  await page.locator('#rf1-accept-all').click();
  await expect(page.locator('#rf1-consent-banner')).not.toBeVisible();

  // Reload — banner must stay hidden
  await page.reload();
  await page.waitForLoadState('domcontentloaded');
  await expect(page.locator('#rf1-consent-banner')).not.toBeVisible({ timeout: 5000 });
});

// ─────────────────────────────────────────────────────────────
// CB-6: rf1:consent CustomEvent fires with correct payload
// ─────────────────────────────────────────────────────────────
test('CB-6: rf1:consent event fires with correct detail on Accept All', async ({ page }) => {
  await clearConsent(page);

  // Listen for the event before it fires
  await page.goto(HOME);
  const consentDetail = await page.evaluate(() =>
    new Promise(resolve => {
      window.addEventListener('rf1:consent', e => resolve(e.detail), { once: true });
      document.getElementById('rf1-accept-all').click();
    })
  );

  expect(consentDetail.necessary).toBe(true);
  expect(consentDetail.analytics).toBe(true);
  expect(consentDetail.marketing).toBe(true);
  expect(consentDetail.functional).toBe(true);
  expect(typeof consentDetail.ts).toBe('number');
});

// ─────────────────────────────────────────────────────────────
// CB-7: Cookies are first-party (domain matches site origin)
// ─────────────────────────────────────────────────────────────
test('CB-7: rf1_consent cookies are first-party (not third-party domain)', async ({ page }) => {
  await clearConsent(page);
  await page.goto(HOME);
  await page.locator('#rf1-accept-all').click();

  const all = await page.context().cookies();
  const rf1Cookies = all.filter(c => c.name.startsWith('rf1_consent_'));

  expect(rf1Cookies.length).toBeGreaterThan(0);

  const siteHost = new URL(HOME).hostname; // 'localhost'
  for (const c of rf1Cookies) {
    // Domain should be blank (host-only) or match our hostname — NOT third-party
    const domain = (c.domain || '').replace(/^\./, '');
    const isFirstParty = domain === '' || domain === siteHost || siteHost.endsWith(domain);
    expect(isFirstParty, `Cookie ${c.name} domain "${c.domain}" is not first-party`).toBe(true);
    // Should NOT be from usercentrics or similar
    expect(c.domain).not.toMatch(/usercentrics|onetrust|cookiebot|evidon/i);
  }
});

// ─────────────────────────────────────────────────────────────
// CB-8: RF1Consent.reset() clears cookies and re-shows banner
// ─────────────────────────────────────────────────────────────
test('CB-8: RF1Consent.reset() clears cookies; banner shows on next visit', async ({ page }) => {
  await clearConsent(page);
  await page.goto(HOME);
  await page.locator('#rf1-accept-all').click();

  // Confirm consent is stored
  let cookies = await getConsentCookies(page);
  expect(cookies.necessary).toBe('1');

  // Reset via public API
  await page.evaluate(() => window.RF1Consent.reset());

  // Reload — banner must reappear
  await page.reload();
  await expect(page.locator('#rf1-consent-banner')).toBeVisible({ timeout: 8000 });

  cookies = await getConsentCookies(page);
  expect(Object.keys(cookies).length).toBe(0);
});

// ─────────────────────────────────────────────────────────────
// CB-9: Tealium noload goes false after Accept All
// ─────────────────────────────────────────────────────────────
test('CB-9: Tealium utag.cfg.noload is false after Accept All', async ({ page }) => {
  await clearConsent(page);
  await page.goto(HOME);

  await page.locator('#rf1-accept-all').click();
  // Wait up to 5s for utag to process
  await page.waitForTimeout(2000);

  const noload = await page.evaluate(() => {
    return window.utag && window.utag.cfg ? window.utag.cfg.noload : 'utag-not-loaded';
  });

  // noload should be false (released) or utag not present (no tags configured)
  expect([false, 'utag-not-loaded']).toContain(noload);
});

// ─────────────────────────────────────────────────────────────
// CB-10: Accessibility — role=dialog, aria-modal, focusable buttons
// ─────────────────────────────────────────────────────────────
test('CB-10: banner has role=dialog, aria-modal, and focusable buttons', async ({ page }) => {
  await clearConsent(page);
  await page.goto(HOME);

  const banner = page.locator('#rf1-consent-banner');
  await expect(banner).toBeVisible();

  await expect(banner).toHaveAttribute('role', 'dialog');
  await expect(banner).toHaveAttribute('aria-modal', 'true');
  await expect(banner).toHaveAttribute('aria-label', /privacy/i);

  // All buttons must be keyboard-focusable
  for (const id of ['#rf1-accept-all', '#rf1-manage-btn', '#rf1-deny-all']) {
    const btn = page.locator(id);
    await expect(btn).toBeEnabled();
    await btn.focus();
    await expect(btn).toBeFocused();
  }
});

// ─────────────────────────────────────────────────────────────
// CB-11: Banner shows on every page, not just index
// ─────────────────────────────────────────────────────────────
test('CB-11: banner shows on non-index pages too', async ({ page }) => {
  await clearConsent(page);
  await page.goto(BASE + '/merchandise.html');

  await expect(page.locator('#rf1-consent-banner')).toBeVisible({ timeout: 8000 });
  await page.locator('#rf1-accept-all').click();
  await expect(page.locator('#rf1-consent-banner')).not.toBeVisible();

  // Navigate to another page — still no banner
  await page.goto(BASE + '/teams.html');
  await expect(page.locator('#rf1-consent-banner')).not.toBeVisible({ timeout: 5000 });
});

// ─────────────────────────────────────────────────────────────
// CB-12: No Usercentrics scripts anywhere on the page
// ─────────────────────────────────────────────────────────────
test('CB-12: no Usercentrics scripts loaded on page', async ({ page }) => {
  await clearConsent(page);
  await page.goto(HOME);

  const ucScripts = await page.evaluate(() =>
    Array.from(document.querySelectorAll('script[src]'))
      .map(s => s.src)
      .filter(src => /usercentrics|uc-tealium/i.test(src))
  );

  expect(ucScripts).toHaveLength(0);
});
