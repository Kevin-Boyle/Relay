import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';
import { newItem, test } from './service.ts';

async function noFaults(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(violations.map((one) => [one.id, one.nodes.map((node) => node.target)])).toEqual([]);
  // The page itself never scrolls to the side.
  const wide = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(wide).toBeLessThanOrEqual(0);
}

const shot = (page: Page, name: string) =>
  process.env.SHOTS
    ? page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true })
    : undefined;

async function doStage(page: Page, person: string, result: string, text: string) {
  await page.getByRole('button', { name: `Start as ${person}` }).click();
  await page.getByLabel(result, { exact: true }).fill(text);
  await page.getByRole('button', { name: 'Save version 1' }).click();
  await expect(page.getByRole('heading', { name: `${result}, version 1` })).toBeVisible();
}

async function handOff(page: Page, next = 'Continue with the next part.') {
  await page.getByLabel('What was done?').fill('The text is written.');
  await page.getByLabel(/What does the (next team do|accepter check)\?/).fill(next);
  await page.getByRole('button', { name: 'Hand off' }).click();
}

test('one item goes through six teams by hand', async ({ page, service, errors }) => {
  await page.goto(service.link);
  await expect(page.getByText('Nothing waits for an answer.')).toBeVisible();
  expect(page.url()).not.toContain('login');
  await noFaults(page);
  await page.getByRole('link', { name: 'Go to the board' }).click();
  await expect(page.getByText('No work is open')).toBeVisible();
  await shot(page, 'board-empty');
  await newItem(page, 'Export feature for 12 pilot customers');

  // A handoff without the result is refused, and the page says why.
  await page.getByRole('button', { name: 'Start as Priya' }).click();
  await handOff(page);
  await expect(page.getByRole('alert')).toHaveText('Still to make: scope.');
  await noFaults(page);
  await page
    .getByLabel('Scope', { exact: true })
    .fill('12 customers. See https://example.com/list');
  await page.getByRole('button', { name: 'Save version 1' }).click();
  await expect(page.getByRole('link', { name: 'https://example.com/list' })).toBeVisible();
  await shot(page, 'item-in-work');
  await page.getByRole('button', { name: 'Hand off' }).click();

  // Sam asks a question. The answer brings the item back to Sam's queue.
  await doStage(page, 'Sam', 'Solution note', 'All accounts can use it.');
  await page.getByText('Other actions').click();
  await page.getByLabel('Action').selectOption('ask');
  await page.getByLabel('Question').fill('Do we include trial accounts?');
  await page.getByLabel('Person').selectOption('priya');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByRole('link', { name: 'Needs you 1' }).click();
  await expect(page).toHaveTitle('(1) Needs you · Relay');
  await noFaults(page);
  await page.getByLabel('Your answer').fill('No, paid accounts only.');
  await page.getByRole('button', { name: 'Send my answer' }).click();
  await expect(page.getByText('Nothing waits for an answer.')).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
  await page.goto(`http://127.0.0.1:${service.port}/items/W-1`);
  await page.getByRole('button', { name: 'Start as Sam' }).click();
  await handOff(page);

  // Two teams have the item at the same time. Neither waits for the other.
  await expect(page.getByRole('button', { name: 'Start as Jo' })).toBeVisible();
  await expect(page.getByText('2 stages are open at the same time')).toBeVisible();
  await doStage(page, 'Ines', 'Doc page', '# Export\nChoose Export in the menu.');
  await noFaults(page);
  await shot(page, 'item-two-teams');

  // Ines gives a subtask to Product and stops until it is done. The item stays with her team.
  await page.getByText('Other actions').click();
  await page.getByLabel('Action').selectOption('subtask');
  await page.getByLabel('Team', { exact: true }).selectOption('product');
  await page.getByLabel('What do you need?').fill('Name the plans that get it');
  await page.getByLabel('Outcome', { exact: true }).fill('A list of the plans.');
  await page.getByLabel('Stop my work until it is done').check();
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(
    page.getByText('Subtask for Product: Name the plans that get it. In the queue'),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Start as Priya' }).click();
  await handOff(page, 'Paid plans only.');
  await expect(page.getByText('Paid plans only.').first()).toBeVisible();
  await page.getByRole('button', { name: 'Start as Ines' }).click();
  await handOff(page);
  await expect(page.getByRole('button', { name: 'Start as Jo' })).toBeVisible();

  // Mara refuses the first version. The approval of version 2 covers version 2 only.
  await expect(page.getByRole('button', { name: 'Start as Mara' })).toHaveCount(0);
  await doStage(page, 'Ravi', 'Launch note', 'Export is here!!!');
  await page.getByRole('button', { name: 'Ask Mara for approval' }).click();
  await page.getByRole('link', { name: 'Needs you 1' }).click();
  await shot(page, 'needs-you');
  await page.getByRole('button', { name: 'Send back with a reason' }).click();
  await page.getByLabel('What must change?').fill('Use one mark at the end.');
  await page.getByRole('button', { name: 'Send back', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('went back to Marketing');
  await page.goto(`http://127.0.0.1:${service.port}/items/W-1`);
  await page.getByRole('button', { name: 'Start as Ravi' }).click();
  await page.getByRole('button', { name: 'Write a new version' }).click();
  await page.getByLabel('Launch note', { exact: true }).fill('Export is here.');
  await page.getByRole('button', { name: 'Save version 2' }).click();
  await page.getByRole('button', { name: 'Ask Mara for approval' }).click();
  await page.getByRole('button', { name: 'Approve version 2' }).click();
  await page.getByRole('button', { name: 'Start as Ravi' }).click();
  await handOff(page);

  await doStage(page, 'Jo', 'Customer plan', 'Two accounts each day.');
  await handOff(page);
  await doStage(page, 'Lena', 'Customer message', 'You can now export your data.');
  await page.getByRole('button', { name: 'Ask Theo for approval' }).click();
  await page.getByRole('button', { name: 'Approve version 1' }).click();
  await page.getByRole('button', { name: 'Start as Lena' }).click();
  await handOff(page, 'Check the plan.');

  // The person confirms the one check that no rule can do.
  await page.getByRole('button', { name: 'Accept the result' }).click();
  await expect(page.getByRole('alert')).toContainText('Each account has a dated plan');
  await page.getByRole('checkbox').check();
  await noFaults(page);
  await page.getByRole('button', { name: 'Accept the result' }).click();
  await expect(page.getByText('Accepted. The work is complete', { exact: true })).toBeVisible();
  await shot(page, 'item-accepted');

  await page.getByRole('link', { name: 'Outbox' }).click();
  await expect(page.getByText('You can now export your data.')).toBeVisible();
  await noFaults(page);
  expect(errors).toEqual([]);
});

test('the floor shows an item at two teams at the same time', async ({ page, service, errors }) => {
  await page.goto(service.link);
  await page.getByRole('link', { name: 'Board', exact: true }).click();
  await newItem(page, 'Export feature');
  await doStage(page, 'Priya', 'Scope', 'Paid plans.');
  await handOff(page);
  await doStage(page, 'Sam', 'Solution note', 'All accounts can use it.');
  await handOff(page);
  await page.getByRole('link', { name: 'Floor' }).click();
  const view = page.locator('.floorView');
  await expect(view).toHaveAttribute('data-drawn', '1', { timeout: 30_000 });
  await expect(view).toHaveAttribute('data-tokens', '2');
  // The list has the same work as the picture, for the keyboard and for a screen reader.
  const boxes = page.getByRole('button', { name: /W-1 Export feature/ });
  await expect(boxes).toHaveCount(2);
  await boxes.first().click();
  await expect(page.getByText('Another team has this item at the same time.')).toBeVisible();
  await expect(page.getByText('Documentation. In the queue of Docs').first()).toBeVisible();
  await noFaults(page);
  await shot(page, 'floor');
  // The picture is not empty: it has more than the colour of the ground.
  const colours = await page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        // The browser keeps the picture only until the end of the frame, so the copy is made in a frame.
        requestAnimationFrame(() => {
          const canvas = document.querySelector<HTMLCanvasElement>('.floorView canvas')!;
          const copy = document.createElement('canvas');
          copy.width = 64;
          copy.height = 64;
          const context = copy.getContext('2d')!;
          context.drawImage(canvas, 0, 0, 64, 64);
          const { data } = context.getImageData(0, 0, 64, 64);
          const seen = new Set<string>();
          for (let i = 0; i < data.length; i += 4) {
            seen.add(`${data[i]! >> 4} ${data[i + 1]! >> 4} ${data[i + 2]! >> 4}`);
          }
          resolve(seen.size);
        });
      }),
  );
  expect(colours).toBeGreaterThan(3);
  await page.getByRole('link', { name: 'Open W-1' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Export feature');
  expect(errors).toEqual([]);
});

test('a stop shows on all pages, and nothing moves', async ({ page, service }) => {
  await page.goto(service.link);
  await newItem(page, 'Saved filters');
  await page.getByRole('button', { name: 'Stop work' }).click();
  const box = page.getByRole('dialog');
  await noFaults(page);
  await box.getByLabel('Why?').fill('A test of the stop.');
  await box.getByRole('button', { name: 'Stop work' }).click();
  await expect(page.getByText('Work is stopped for all teams.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Start as Priya' })).toHaveCount(0);
  await noFaults(page);
  await page.getByRole('button', { name: 'Start again' }).click();
  await expect(page.getByRole('button', { name: 'Start as Priya' })).toBeVisible();
});

test('a lost connection shows, and the page comes back by itself', async ({ page, service }) => {
  await page.goto(service.link);
  await newItem(page, 'Webhook retries');
  await page.getByRole('button', { name: 'Start as Priya' }).click();
  await page.getByLabel('Scope', { exact: true }).fill('A text that is not saved');
  await service.stop();
  await expect(page.getByText('The connection is lost.')).toBeVisible();
  await service.start();
  await expect(page.getByText('The connection is lost.')).toHaveCount(0);
  await expect(page.getByLabel('Scope', { exact: true })).toHaveValue('A text that is not saved');
  await page.reload();
  await expect(page.getByLabel('Scope', { exact: true })).toHaveValue('A text that is not saved');
  await page.getByRole('button', { name: 'Save version 1' }).click();
  await expect(page.getByRole('heading', { name: 'Scope, version 1' })).toBeVisible();
});

test('the words of an entry go for good, and other pages see it', async ({ page, service }) => {
  await page.goto(service.link);
  await newItem(page, 'New API limits');
  await page.getByLabel('Comment as Priya').fill('The password is <b>hunter2</b>');
  await page.getByRole('button', { name: 'Add comment' }).click();
  const log = page.getByRole('region', { name: 'Log' });
  await expect(log.getByRole('listitem').getByText('<b>hunter2</b>')).toBeVisible();
  const other = await page.context().newPage();
  await other.goto(page.url());
  await expect(other.getByText('hunter2')).toBeVisible();
  await page.getByRole('button', { name: 'Remove words' }).click();
  await log
    .getByRole('button', { name: /Remove the words of entry/ })
    .first()
    .click();
  await page.getByLabel(/^Why\? Do not/).fill('It was a password');
  await page.getByRole('button', { name: 'Remove them as Priya' }).click();
  await expect(log.getByText('[removed]')).toBeVisible();
  await expect(other.getByText('[removed]')).toBeVisible();
  await expect(other.getByText('hunter2')).toHaveCount(0);
});

test('a used link opens nothing', async ({ page, service, browser }) => {
  await page.goto(service.link);
  await expect(page.getByRole('heading', { name: 'Needs you' })).toBeVisible();
  const stranger = await (await browser.newContext()).newPage();
  await stranger.goto(service.link);
  await expect(stranger.getByRole('heading', { name: 'Sign in to Relay' })).toBeVisible();
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 375, height: 740 } });
  test('each page fits', async ({ page, service }) => {
    await page.goto(service.link);
    await newItem(page, 'Regional data storage for customers in several countries');
    await page.getByRole('button', { name: 'Start as Priya' }).click();
    await expect(page.getByLabel('Scope', { exact: true })).toBeVisible();
    await noFaults(page);
    await shot(page, 'phone-item');
    await page.getByRole('link', { name: 'Board' }).first().click();
    await noFaults(page);
    await shot(page, 'phone-board');
    await page.getByRole('link', { name: 'Floor' }).click();
    await expect(page.locator('.floorView')).toHaveAttribute('data-drawn', '1', {
      timeout: 30_000,
    });
    await noFaults(page);
    await shot(page, 'phone-floor');
  });
});
