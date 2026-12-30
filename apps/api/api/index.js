import { createApp } from '../dist/bootstrap.js';

let expressAppPromise;

async function getExpressApp() {
  if (!expressAppPromise) {
    expressAppPromise = createApp({ logger: false }).then(async (app) => {
      await app.init();
      return app.getHttpAdapter().getInstance();
    });
  }
  return expressAppPromise;
}

/** Vercel serverless function entry: one initialized Nest app per instance. */
export default async function handler(req, res) {
  const expressApp = await getExpressApp();
  return expressApp(req, res);
}
