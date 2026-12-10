import { expect, test } from '@playwright/test';

test('shows the saved graphs sidebar', async ({ page }) => {
  await page.goto('./');
  await expect(page.getByRole('navigation', { name: 'Saved graphs' })).toBeVisible();
});
