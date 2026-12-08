import { expect, test, type Page } from '@playwright/test';

/**
 * Whole-page accessibility in a real browser.
 *
 * The component-level axe suite cannot see landmarks, heading order across a
 * composed page, or reflow. These scans run axe on the actual rendered routes at
 * desktop, mobile and a 200%-zoom-equivalent viewport, and also assert that no
 * viewport gains horizontal scroll. They do not replace a manual screen-reader
 * pass; they do make the automated evidence much broader.
 */

const OPERATOR = {
  email: 'e2e-operator@lifeline.local',
  password: 'e2e-operator-password',
};

const REPORT =
  'Flood water rising near Adyar bridge in Chennai. Two children are trapped on the first floor and we need a boat.';

interface AxeViolation {
  id: string;
  impact: string | null;
  help: string;
  nodes: { target: string[] }[];
}

interface AxeResults {
  violations: AxeViolation[];
}

declare global {
  interface Window {
    axe: {
      run: (context?: Document, options?: Record<string, unknown>) => Promise<AxeResults>;
    };
  }
}

const VIEWPORTS = [
  { name: 'desktop', width: 1280, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
  // Half a desktop viewport is what a 200% zoom leaves available.
  { name: '200% zoom', width: 640, height: 450 },
];

async function scan(page: Page): Promise<AxeViolation[]> {
  await page.addScriptTag({ path: 'node_modules/axe-core/axe.min.js' });
  const results = await page.evaluate(() =>
    window.axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] },
    }),
  );
  return results.violations;
}

async function expectCleanAtEveryViewport(page: Page, label: string): Promise<void> {
  for (const viewport of VIEWPORTS) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const violations = await scan(page);
    expect(
      violations.map(
        (violation) =>
          `${violation.id} (${violation.impact ?? 'n/a'}): ${violation.nodes.map((node) => node.target.join(' ')).join(', ')}`,
      ),
      `${label} at ${viewport.name} must have no axe violations`,
    ).toEqual([]);

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, `${label} at ${viewport.name} must not scroll horizontally`).toBeLessThanOrEqual(1);
  }
}

test.describe('accessibility', () => {
  test('public intake is clean at desktop, mobile and 200% zoom', async ({ page }) => {
    await page.goto('/#/report');
    await expect(page.getByRole('heading', { name: 'Tell us what is happening' })).toBeVisible();
    await expectCleanAtEveryViewport(page, 'public intake');
  });

  test('operator queue and incident detail are clean at desktop, mobile and 200% zoom', async ({ page }) => {
    const filed = await page.request.post('/api/incidents', {
      data: { text: REPORT, sourceType: 'text', language: 'en' },
    });
    expect(filed.status()).toBe(201);

    const login = await page.request.post('/api/auth/login', { data: OPERATOR });
    expect(login.ok()).toBe(true);

    await page.goto('/#/incidents');
    await expect(page.getByRole('heading', { name: 'Reports ranked by confirmed risk' })).toBeVisible();
    await expectCleanAtEveryViewport(page, 'response queue');

    const incidentLink = page.getByRole('link', { name: /Flood water rising near Adyar bridge/ }).first();
    await expect(incidentLink).toBeVisible();
    await incidentLink.click();
    await expect(page.getByRole('heading', { name: 'Response actions' })).toBeVisible();
    await expectCleanAtEveryViewport(page, 'incident detail');
  });
});
