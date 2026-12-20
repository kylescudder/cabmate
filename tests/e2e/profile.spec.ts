import { randomBytes } from 'node:crypto'
import { expect, request as requests, test } from '@playwright/test'
import { authState, ingest, ownProfile, sample, setProfile } from './support'

// Driver A's own cab: profile details and the agent pairing key.
test.use({ storageState: authState('a') })

const tag = () => randomBytes(3).toString('hex')

test('a driver renames themselves, and it sticks after a reload and across the app', async ({
  page
}) => {
  const id = tag()
  const displayName = `Driver A ${id}`
  const username = `driver-a-${id}`
  await page.goto('/profile')
  await page.getByLabel('Display name').fill(displayName)
  await page.getByLabel('Username').fill(username)
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('Saved.')).toBeVisible()

  await page.reload()
  await expect(page.getByLabel('Display name')).toHaveValue(displayName)
  await expect(page.getByLabel('Username')).toHaveValue(username)
  await page.goto('/leaderboard')
  await page.getByRole('link', { name: displayName }).click()
  await expect(page).toHaveURL(new RegExp(`/u/${username}$`))
  await expect(page.getByRole('heading', { name: displayName })).toBeVisible()
})

test('invalid and taken usernames are refused and nothing is saved', async ({
  page,
  baseURL
}) => {
  await page.goto('/profile')
  const before = await ownProfile(page.request)

  await page.getByLabel('Username').fill('Not Valid!')
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText(/Username must be 2-32 characters/)).toBeVisible()
  // The server enforces the same rule for any client.
  const direct = await page.request.patch('/api/profile', {
    headers: { origin: baseURL! },
    data: { name: '-bad-', display_name: 'X' }
  })
  expect(direct.status()).toBe(400)

  // Driver B's username belongs to Driver B.
  const asB = await requests.newContext({
    baseURL,
    storageState: authState('b')
  })
  const taken = (await setProfile(asB, baseURL!, `taken-${tag()}`, 'Mo')).name
  await asB.dispose()
  await page.getByLabel('Username').fill(taken)
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('That username is taken')).toBeVisible()

  await page.reload()
  await expect(page.getByLabel('Username')).toHaveValue(before.name)
  expect((await ownProfile(page.request)).name).toBe(before.name)
})

test('rotating the agent key: cancelling keeps it, confirming moves the agent to the new key', async ({
  page,
  baseURL
}) => {
  await page.goto('/profile')
  const old = (await ownProfile(page.request)).api_key

  page.once('dialog', (dialog) => dialog.dismiss())
  await page.getByRole('button', { name: 'Regenerate' }).click()
  await expect(page.getByLabel('API key')).not.toHaveValue(old) // still masked
  expect((await ownProfile(page.request)).api_key).toBe(old)

  page.once('dialog', (dialog) => dialog.accept())
  await page.getByRole('button', { name: 'Regenerate' }).click()
  await expect(page.getByRole('button', { name: 'Regenerate' })).toBeEnabled()
  const next = (await ownProfile(page.request)).api_key
  expect(next).not.toBe(old)
  // The new key is shown in full, and the config snippet points the agent at this site.
  await expect(page.getByLabel('API key')).toHaveValue(next)
  const snippet = JSON.parse(
    (await page.locator('pre').filter({ hasText: 'ingestUrl' }).textContent())!
  )
  expect(snippet).toEqual({ ingestUrl: `${baseURL}/api/ingest`, apiKey: next })

  // An agent still using the old key is refused; the new key is accepted.
  expect(
    (await ingest(page.request, old, { samples: [sample(10)] })).status()
  ).toBe(401)
  expect(
    (await ingest(page.request, next, { samples: [sample(10)] })).status()
  ).toBe(200)
})
