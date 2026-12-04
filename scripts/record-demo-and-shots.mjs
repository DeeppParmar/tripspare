import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('../web/node_modules/playwright');

const ROOT = path.resolve(import.meta.dirname, '..');
const SHOTS_DIR = path.join(ROOT, 'evidence', 'screenshots');
const VIDEO_RAW_DIR = path.join(ROOT, 'evidence', 'video-raw');
const BASE_URL = process.env.DEMO_URL || 'https://tripspare.vercel.app';

async function pause(ms = 900) {
  return new Promise((r) => setTimeout(r, ms));
}

async function main() {
  await fs.mkdir(SHOTS_DIR, { recursive: true });
  await fs.mkdir(VIDEO_RAW_DIR, { recursive: true });

  // Clear previous raw video files
  for (const f of await fs.readdir(VIDEO_RAW_DIR)) {
    await fs.unlink(path.join(VIDEO_RAW_DIR, f));
  }

  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--no-sandbox'],
  });

  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    recordVideo: {
      dir: VIDEO_RAW_DIR,
      size: { width: 1440, height: 900 },
    },
  });

  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.setDefaultNavigationTimeout(20000);

  const consoleErrors = [];
  page.on('pageerror', (err) => consoleErrors.push(err.message));

  try {
    // 1. Explore Stays (Public Traveler Search & Destination Map)
    console.log('1. Recording Explore Stays...');
    await page.goto(`${BASE_URL}/`, { waitUntil: 'load' });
    await page.getByText('Kamo River Ryokan').first().waitFor();
    await pause(800);

    const destInput = page.locator('input[placeholder*="Kyoto"]');
    await destInput.fill('Kyoto');
    await page.getByText('Checking availability...').waitFor({ state: 'hidden' }).catch(() => {});
    await page.getByText('Kamo River Ryokan').first().waitFor();
    await pause(1200);
    await page.screenshot({ path: path.join(SHOTS_DIR, '01-explore-search.png'), fullPage: false });

    // Clear filter briefly to show full map
    await page.getByRole('button', { name: 'Show all destinations' }).click();
    await pause(900);

    // 2. Sign-in & 4-Role Switcher
    console.log('2. Recording Login & Role Switcher...');
    await page.goto(`${BASE_URL}/login`, { waitUntil: 'load' });
    await page.getByText('Role-scoped demo accounts').waitFor();
    await pause(800);
    await page.screenshot({ path: path.join(SHOTS_DIR, '02-login-roles.png'), fullPage: false });

    // Login as Traveler (Maya Lin)
    await page.locator('button', { hasText: 'traveler@tripsphere.local' }).click();
    await page.waitForURL(`${BASE_URL}/`);
    await page.getByText('Maya Lin').waitFor();
    await pause(900);

    // 3. Property Details, Hold Creation, Sandbox Payment & Voucher
    console.log('3. Recording Property Details, Hold & Sandbox Payment...');
    await page.locator('a[href*="/properties/prop_kyoto_kamo"]').first().click();
    await page.waitForURL(/\/properties\/prop_kyoto_kamo/);
    await page.getByText('Compare room options').waitFor();
    await pause(800);

    await page.locator('input[placeholder="TRIP10"]').fill('TRIP10');
    await page.getByText('Compare room options').waitFor();
    await page.getByText('Stay & promo discounts').waitFor();
    await pause(1000);
    await page.screenshot({ path: path.join(SHOTS_DIR, '03-property-checkout.png'), fullPage: false });

    await page.getByRole('button', { name: 'Hold room for 15 minutes' }).click();
    await page.getByText('Room held').waitFor();
    await pause(1000);

    await page.getByRole('button', { name: 'Continue to sandbox payment' }).click();
    await page.getByText('Pending booking reference').waitFor();
    await pause(900);

    await page.locator('button', { hasText: /^Pay \$/ }).click();
    await page.getByText('Reservation confirmed. Your itinerary voucher is ready below.').waitFor();
    await pause(1200);
    await page.screenshot({ path: path.join(SHOTS_DIR, '04-confirmation-voucher.png'), fullPage: false });

    // 4. My Trips & Cancellation Refund
    console.log('4. Recording My Trips & Cancellation...');
    await page.getByRole('link', { name: 'View in My trips' }).click();
    await page.waitForURL(`${BASE_URL}/trips`);
    await page.getByText('My trips & itineraries').waitFor();
    await pause(900);

    // Cancel the newest confirmed booking we just made to demonstrate refund & keep DB clean
    const cancelBtn = page.getByRole('button', { name: 'Cancel booking' }).first();
    await cancelBtn.click();
    await page.getByRole('button', { name: 'Confirm cancellation' }).click();
    await page.getByText(/Cancelled TRP-/).waitFor();
    await pause(1000);
    await page.screenshot({ path: path.join(SHOTS_DIR, '05-trips-cancelled-refund.png'), fullPage: false });

    // 5. Booking Reference Lookup
    console.log('5. Recording Booking Lookup...');
    await page.goto(`${BASE_URL}/lookup`, { waitUntil: 'load' });
    await page.getByRole('button', { name: 'Look up' }).click();
    await page.getByText('Kamo River Ryokan').waitFor();
    await pause(1000);

    // 6. Property Manager Portal (/host)
    console.log('6. Recording Property Manager Portal...');
    await page.goto(`${BASE_URL}/login`, { waitUntil: 'load' });
    await page.locator('button', { hasText: 'manager@tripsphere.local' }).click();
    await page.waitForURL(`${BASE_URL}/host`);
    console.log('  6a. On /host, waiting for heading & arrivals...');
    await page.getByRole('heading', { name: 'Property operations' }).waitFor();
    await page.getByText('Arrivals & property reservations').waitFor();
    await pause(900);
    console.log('  6b. Clicking Sync with PMS...');
    await page.getByRole('button', { name: 'Sync with PMS' }).click();
    await page.getByText(/PMS .+ synced/).waitFor();
    await pause(1000);
    await page.screenshot({ path: path.join(SHOTS_DIR, '06-host-operations.png'), fullPage: false });

    // 7. Support Agent Desk (/support)
    console.log('7. Recording Support Desk...');
    await page.goto(`${BASE_URL}/login`, { waitUntil: 'load' });
    await page.locator('button', { hasText: 'support@tripsphere.local' }).click();
    await page.waitForURL(`${BASE_URL}/support`);
    console.log('  7a. On /support, waiting for desk & booking...');
    await page.getByRole('heading', { name: 'Booking support desk' }).waitFor();
    await page.getByText('TRP-AM7721').first().waitFor();
    await pause(1000);
    await page.screenshot({ path: path.join(SHOTS_DIR, '07-support-desk.png'), fullPage: false });

    // 8. Platform Admin Governance (/admin)
    console.log('8. Recording Platform Governance...');
    await page.goto(`${BASE_URL}/login`, { waitUntil: 'load' });
    await page.locator('button', { hasText: 'admin@tripsphere.local' }).click();
    await page.waitForURL(`${BASE_URL}/admin`);
    console.log('  8a. On /admin, waiting for governance & demand index...');
    await page.getByRole('heading', { name: 'Platform governance' }).waitFor();
    await page.getByText('Destination demand index').waitFor();
    await page.getByText('Active properties').waitFor();
    await page.getByText('Engine: loading').waitFor({ state: 'hidden' }).catch(() => {});
    await page.getByText('Maya Lin').waitFor();
    await pause(1400);
    await page.screenshot({ path: path.join(SHOTS_DIR, '08-admin-governance.png'), fullPage: false });

    console.log(`Walkthrough complete. Page errors: ${consoleErrors.length}`);
    if (consoleErrors.length > 0) {
      console.error('Console page errors:', consoleErrors);
    }
  } finally {
    const video = page.video();
    await page.close().catch(() => {});
    await context.close().catch(() => {});
    if (video) {
      const vidPath = await video.path().catch(() => null);
      if (vidPath) console.log(`Raw video saved to: ${vidPath}`);
    }
    await Promise.race([browser.close().catch(() => {}), pause(2000)]);
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
