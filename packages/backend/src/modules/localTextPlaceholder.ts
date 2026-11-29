import { createBackendModule } from '@backstage/backend-plugin-api';
import { catalogProcessingExtensionPoint } from '@backstage/plugin-catalog-node';
import { promises as fs } from 'node:fs';
import path from 'node:path';

/**
 * `$text: ./openapi.yaml` support for `file` locations, used by offline mode
 * (app-config.offline.yaml) where the demo repos are read from disk.
 * URL locations (GitHub) behave exactly as before.
 */
export const catalogModuleLocalTextPlaceholder = createBackendModule({
  pluginId: 'catalog',
  moduleId: 'local-text-placeholder',
  register(env) {
    env.registerInit({
      deps: { catalog: catalogProcessingExtensionPoint },
      async init({ catalog }) {
        catalog.addPlaceholderResolver('text', async ({ key, value, baseUrl, read, resolveUrl }) => {
          if (typeof value !== 'string') {
            throw new Error(`Placeholder $${key} expected a string value`);
          }
          if (path.isAbsolute(baseUrl) && !/^[a-z]+:\/\//i.test(value)) {
            return fs.readFile(path.resolve(path.dirname(baseUrl), value), 'utf8');
          }
          return (await read(resolveUrl(value, baseUrl))).toString('utf-8');
        });
      },
    });
  },
});
