// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * E2E Tests: managing councils on the settings page.
 */

import { test, expect } from './fixtures.js';

const voice = { provider: 'claude', model: 'sonnet-5.5-high', tier: 'balanced' };
const config = { voices: [voice], levels: { 1: true, 2: true, 3: false }, consolidation: voice };

let existing; // ids of the councils that are not ours to delete
const list = async baseURL => (await (await fetch(`${baseURL}/api/councils`)).json()).councils;
const add = async (baseURL, name) => {
  const response = await fetch(`${baseURL}/api/councils`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, type: 'council', config })
  });
  expect(response.status).toBe(201);
};

test.beforeEach(async ({ baseURL }) => {
  existing = new Set((await list(baseURL)).map(c => c.id));
});

test.afterEach(async ({ baseURL }) => {
  await fetch(`${baseURL}/api/settings/default_council_id`, { method: 'DELETE' });
  for (const { id } of await list(baseURL)) {
    if (!existing.has(id)) await fetch(`${baseURL}/api/councils/${id}`, { method: 'DELETE' });
  }
});

const section = page => page.locator('#councils-section');
const button = (page, name) => section(page).getByRole('button', { name, exact: true });
const nameDialog = async (page, name) => {
  await page.locator('#text-input-dialog-input').fill(name);
  await page.locator('#text-input-dialog-input').press('Enter');
};

test('creates, edits, renames, duplicates and deletes a council', async ({ page, baseURL }) => {
  const find = async name => (await list(baseURL)).find(c => c.name === name);
  const defaultControl = page.locator('.setting-row[data-key="default_council_id"]');
  await page.goto('/settings');

  await section(page).locator('.council-manager__new').evaluate((details) => { details.open = true; });
  await section(page).getByRole('button', { name: /^Advanced council/ }).click();
  await expect(section(page).getByRole('heading', { name: 'New Advanced council' })).toBeFocused();
  await button(page, 'Save new Advanced council').click();
  await nameDialog(page, 'Night shift');
  await expect(button(page, 'Edit Night shift')).toBeFocused();
  expect((await find('Night shift')).type).toBe('advanced');

  await button(page, 'Edit Night shift').click();
  await expect(section(page).locator('select[id$="council-selector"]')).toHaveCount(0);
  await section(page).locator('.voice-tier').first().selectOption('thorough');
  await button(page, 'Save Night shift').click();
  await expect(button(page, 'Edit Night shift')).toBeFocused();
  expect((await find('Night shift')).config.levels['1'].voices[0].tier).toBe('thorough');

  await button(page, 'Rename Night shift').click();
  await nameDialog(page, 'Day shift');
  await expect(button(page, 'Rename Day shift')).toBeFocused();
  expect(await find('Night shift')).toBeUndefined();

  await button(page, 'Duplicate Day shift').click();
  await nameDialog(page, 'day SHIFT');
  await expect(page.locator('.toast.warning')).toContainText('already named');
  await nameDialog(page, 'Day shift (copy)');
  await expect(button(page, 'Edit Day shift (copy)')).toBeVisible();
  expect((await find('Day shift (copy)')).config).toEqual((await find('Day shift')).config);

  // The control above knows the new council without a reload.
  await defaultControl.locator('.custom-dropdown-trigger').click();
  await defaultControl.getByText('Day shift (copy)').first().click();
  await expect.poll(async () => (await (await fetch(`${baseURL}/api/settings`)).json()).settings
    .find(s => s.key === 'default_council_id').value).toBe((await find('Day shift (copy)')).id);

  await button(page, 'Delete Day shift (copy)').click();
  await expect(page.locator('#confirm-dialog-message')).toContainText('your default for analysis');
  await page.locator('#confirm-dialog-btn').click();
  await expect(button(page, 'Edit Day shift (copy)')).toHaveCount(0);
  await expect(button(page, 'Edit Day shift')).toBeVisible();
  await expect(defaultControl).not.toContainText('Levels');
  expect(await find('Day shift (copy)')).toBeUndefined();
});

test('by keyboard, Enter twice drops nothing and Cancel cancels', async ({ page, baseURL }) => {
  await add(baseURL, 'Keyboard');
  await page.goto('/settings');
  const confirm = page.locator('#confirm-dialog');
  const twice = async () => {
    await page.keyboard.press('Enter');
    await expect(confirm).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(confirm).toBeHidden();
  };

  await button(page, 'Delete Keyboard').focus();
  await twice();
  await expect(button(page, 'Delete Keyboard')).toBeFocused();

  await button(page, 'Duplicate Keyboard').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#text-input-dialog-input')).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(page.locator('#text-input-dialog')).toBeHidden();
  await expect(button(page, 'Duplicate Keyboard')).toBeFocused();
  expect((await list(baseURL)).filter(c => c.name.startsWith('Keyboard'))).toHaveLength(1);

  await button(page, 'Edit Keyboard').click();
  await section(page).locator('.voice-tier').first().selectOption('thorough');
  await button(page, 'Back to the list from Keyboard').focus();
  await twice();
  await expect(section(page).getByRole('heading', { name: 'Keyboard' })).toBeFocused();
  await expect(section(page).locator('.voice-tier').first()).toHaveValue('thorough');
});

test('Back asks before it drops edits', async ({ page, baseURL }) => {
  await add(baseURL, 'Careful');
  await page.goto('/settings');
  await button(page, 'Edit Careful').click();
  await section(page).locator('.voice-tier').first().selectOption('thorough');

  await button(page, 'Back to the list from Careful').click();
  await page.locator('#confirm-dialog').getByRole('button', { name: 'Cancel' }).click();
  await expect(section(page).locator('.voice-tier').first()).toHaveValue('thorough');

  await button(page, 'Back to the list from Careful').click();
  await page.locator('#confirm-dialog-btn').click();
  await expect(button(page, 'Edit Careful')).toBeFocused();
  expect((await list(baseURL)).find(c => c.name === 'Careful').config).toEqual(config);
});

test.describe('a save the server rejects', () => {
  test.use({ expectedConsoleErrors: [/500 \(Internal Server Error\)|Error saving council/] });

  test('keeps the editor and its edits', async ({ page, baseURL }) => {
    await add(baseURL, 'Unlucky');
    await page.route('**/api/councils/*', route => (route.request().method() === 'PUT'
      ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"no"}' })
      : route.fallback()));
    await page.goto('/settings');
    await button(page, 'Edit Unlucky').click();
    await section(page).locator('.voice-tier').first().selectOption('thorough');
    await button(page, 'Save Unlucky').click();
    await expect(page.locator('.toast.error')).toContainText('Failed to save council');
    await expect(section(page).locator('.voice-tier').first()).toHaveValue('thorough');
    await expect(button(page, 'Save Unlucky')).toBeEnabled();

    await page.unroute('**/api/councils/*');
    await button(page, 'Save Unlucky').click();
    await expect(button(page, 'Edit Unlucky')).toBeFocused();
    expect((await list(baseURL)).find(c => c.name === 'Unlucky').config.voices[0].tier).toBe('thorough');
  });
});
