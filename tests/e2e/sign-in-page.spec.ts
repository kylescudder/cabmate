import { expect, test } from '@playwright/test'

// Signed-out journey: the sign-in page is the only way in. It must offer the
// invite-only sign-in methods, show no sign-up path, and accept a magic-link
// request for any address without revealing whether that address was invited.
test('sign-in page offers invite-only sign-in methods and no sign-up', async ({
  page
}) => {
  await page.goto('/auth/sign-in')

  await expect(
    page.getByRole('heading', { name: 'Welcome to Cabmate' })
  ).toBeVisible()
  await expect(
    page.getByText('Sign in to Cabmate', { exact: true })
  ).toBeVisible()
  await expect(page.getByLabel('Email')).toBeVisible()
  await expect(
    page.getByRole('textbox', { name: 'Password', exact: true })
  ).toBeVisible()
  await expect(page.getByRole('button', { name: 'Sign In' })).toBeVisible()
  await expect(
    page.getByRole('link', { name: 'Continue with Email Code' })
  ).toBeVisible()
  await expect(
    page.getByRole('link', { name: 'Continue with Magic Link' })
  ).toBeVisible()
  await expect(page.getByRole('link', { name: /sign up/i })).toHaveCount(0)
  await expect(
    page.getByRole('link', { name: 'Visit RadioMax without signing in' })
  ).toBeVisible()
})

test('magic link request for an uninvited address shows the sent view', async ({
  page
}) => {
  await page.goto('/auth/sign-in')
  await page.getByRole('link', { name: 'Continue with Magic Link' }).click()

  await page.getByLabel('Email').fill('uninvited@example.com')
  await page.getByRole('button', { name: /send/i }).click()

  await expect(page).toHaveURL(/magic-link-sent/)
  await expect(page.getByRole('alert')).toHaveCount(0)
})
