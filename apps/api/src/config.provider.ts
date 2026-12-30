import { loadConfig, type AppConfig } from './config.js';

export const AppConfigToken = Symbol('APP_CONFIG');

export const appConfigProvider = {
  provide: AppConfigToken,
  useFactory: (): AppConfig => loadConfig(),
};
