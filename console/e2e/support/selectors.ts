import type { Locator, Page } from '@playwright/test';

export function switchByLabel(page: Page, label: string): Locator {
  return page.getByRole('switch', { name: label });
}

export function buttonByName(page: Page, name: string): Locator {
  return page.getByRole('button', { name });
}
