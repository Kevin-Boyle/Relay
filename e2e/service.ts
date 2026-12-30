import { type ChildProcess, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test as base, type Page } from '@playwright/test';

const freePort = () =>
  new Promise<number>((resolve) => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });

/** The real service on its own port and with its own data. */
export class Service {
  readonly folder = mkdtempSync(join(tmpdir(), 'relay-e2e-'));
  port = 0;
  link = '';
  private child: ChildProcess | undefined;

  async start(): Promise<void> {
    this.port ||= await freePort();
    const env = { ...process.env, RELAY_DATA: this.folder, RELAY_PORT: String(this.port) };
    this.child = spawn(process.execPath, ['--import', 'tsx', 'src/server/main.ts'], { env });
    let text = '';
    await new Promise<void>((resolve, reject) => {
      const read = (data: Buffer) => {
        text += data;
        const link = /http:\S+#login=\S+/.exec(text)?.[0];
        if (!link) return;
        this.link = link;
        resolve();
      };
      this.child!.stdout!.on('data', read);
      this.child!.stderr!.on('data', read);
      this.child!.once('exit', () => reject(new Error(`The service did not start:\n${text}`)));
    });
  }

  async stop(): Promise<void> {
    const { child } = this;
    if (!child || child.exitCode !== null) return;
    await new Promise((resolve) => {
      child.once('exit', resolve);
      child.kill('SIGTERM');
    });
  }
}

export const test = base.extend<{ service: Service; errors: string[] }>({
  // biome-ignore lint/correctness/noEmptyPattern: Playwright needs this form
  service: async ({}, use) => {
    const service = new Service();
    await service.start();
    await use(service);
    await service.stop();
    rmSync(service.folder, { recursive: true });
  },
  /** The errors of the page. A test that needs none can check that the list is empty. */
  errors: async ({ page }, use) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    page.on('console', (message) => {
      // The browser also reports each refused command here. The tests ask for some of those.
      const refused = message.text().includes('status of 409');
      if (message.type() === 'error' && !refused) errors.push(message.text());
    });
    await use(errors);
  },
});

export async function newItem(page: Page, title: string): Promise<void> {
  await page.getByRole('link', { name: 'Board' }).first().click();
  await page.getByRole('button', { name: 'New work' }).click();
  await page.getByLabel('Title').fill(title);
  await page.getByLabel('Outcome').fill('The pilot customers export their data.');
  await page.getByRole('button', { name: 'Create' }).click();
  await page.getByRole('heading', { level: 1, name: title }).waitFor();
}
