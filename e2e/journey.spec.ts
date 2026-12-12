import { expect, test } from '@playwright/test';

const V1 = `# Services Agreement

## Termination

Either party may terminate this agreement by giving thirty (30) days written notice to the other party.

## Fees

The monthly fee is 4,000 euros, payable within fourteen days of invoice.
`;
const V2 = V1.replace('thirty (30) days', 'ninety (90) days');

const file = (name: string, text: string) => ({
  name,
  mimeType: 'text/markdown',
  buffer: Buffer.from(text, 'utf8'),
});

test('upload, ask, check the source, replace with a new version, delete', async ({ page }) => {
  const email = `e2e-${Date.now()}@example.com`;
  const composer = page.getByLabel('Ask a question about your documents');
  const ask = async (q: string) => {
    await composer.fill(q);
    await composer.press('Enter');
  };

  // Sign up.
  await page.goto('/sign-up');
  await page.getByLabel('Name').fill('E2E Tester');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('correct-horse-battery');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('heading', { name: 'Upload your first document' })).toBeVisible();

  // Upload; the document panel opens and shows progress, then details.
  await page.locator('input[type=file]').setInputFiles(file('services-agreement.md', V1));
  await expect(page.getByText('Answers come from this')).toBeVisible();
  await page.getByRole('button', { name: 'Close document details' }).click();

  // Ask. The answer carries a quote that was verified against the document.
  await ask('How many days written notice are needed to terminate the agreement?');
  await expect(page.getByText(/quotes? checked against your documents/)).toBeVisible();
  const answer = page
    .getByRole('listitem')
    .filter({ hasText: /checked against your documents/ })
    .last();
  await expect(answer).toContainText(/thirty|30/);

  // Open the source: the quote is highlighted in the passage.
  await page
    .getByRole('button', { name: /^Source 1:/ })
    .first()
    .click();
  await expect(
    page.getByText('This quote was found word for word in the passage below.'),
  ).toBeVisible();
  await expect(page.getByLabel('Passage').locator('mark').first()).toBeVisible();
  await page.getByRole('button', { name: 'Close source' }).click();

  // A question the document cannot answer is declined, not guessed.
  await ask('Which airline flies to Reykjavik on Sundays?');
  await expect(page.getByText('Not found in your documents')).toBeVisible();

  // Upload a new version. The app notices the name and asks; we replace.
  await page.locator('input[type=file]').setInputFiles(file('services-agreement-v2.md', V2));
  await expect(page.getByRole('heading', { name: 'Is this a new version?' })).toBeVisible();
  await page.getByRole('button', { name: 'Replace the old version' }).click();
  await expect(page.getByText('Replaced · content removed')).toBeVisible();
  await expect(page.getByText('Version 2 · uploaded')).toBeVisible();
  // The new version says what changed, in its own wording.
  const changes = page.getByRole('region', { name: 'What changed' });
  await expect(changes).toContainText('What changed since version 1');
  await expect(changes).toContainText('ninety (90) days');
  await expect(changes).not.toContainText('thirty');
  await changes.screenshot({ path: 'test-results/version-changes.png' });
  await page.getByRole('button', { name: 'Close document details' }).click();

  // Answers now come from version 2 only.
  await page.getByRole('button', { name: 'New chat' }).click();
  await ask('How many days written notice are needed to terminate the agreement?');
  await expect(page.getByText(/quotes? checked against your documents/)).toBeVisible();
  const second = page
    .getByRole('listitem')
    .filter({ hasText: /checked against your documents/ })
    .last();
  await expect(second).toContainText(/ninety|90/);
  await expect(second).not.toContainText(/thirty/);

  // Delete the document: the answer that quoted it is removed from the chat.
  await page
    .getByRole('navigation', { name: 'Documents and chats' })
    .getByRole('button', { name: /services-agreement/ })
    .click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByRole('button', { name: 'Delete permanently' }).click();
  // The receipt reports a check made after the delete, not just the intent.
  await expect(
    page.getByText('Checked after deleting: no rows and no files from this document remain.'),
  ).toBeVisible();
  await page.screenshot({ path: 'test-results/deletion-receipt.png' });
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(
    page.getByText('This answer was removed because a document it quoted has been deleted.'),
  ).toBeVisible();
  await expect(page.getByText('No documents yet.')).toBeVisible();
});
