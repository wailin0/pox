import { createApp } from './bootstrap.js';
import { loadConfig } from './config.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const app = await createApp();
  await app.listen(config.port);
  console.log(`API listening on http://localhost:${config.port}/v1`);
}

await main();
