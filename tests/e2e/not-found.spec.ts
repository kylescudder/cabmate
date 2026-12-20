import { expect, test } from '@playwright/test'
import { artifacts, authState } from './support'

test.use({ storageState: authState('a') })

test('an unknown address shows the page-not-found page with a way back to the map', async ({
  page
}, testInfo) => {
  const response = await page.goto('/e2e-missing-page')

  expect(response?.status()).toBe(404)
  await expect(
    page.getByRole('heading', { level: 1, name: 'Page not found' })
  ).toBeVisible()
  await page.screenshot({
    path: `${artifacts}/${testInfo.project.name}-not-found.png`,
    fullPage: true
  })

  await page.getByRole('link', { name: 'Back to the map' }).click()

  await expect(page).toHaveURL('/')
  // The map is the home page and has no heading of its own.
  await expect(
    page
      .getByRole('navigation', { name: 'Main navigation' })
      .getByRole('link', { name: 'Map', exact: true })
  ).toHaveAttribute('aria-current', 'page')
  await expect(page.getByText(/^\d+ on the road$/)).toBeVisible()
})
