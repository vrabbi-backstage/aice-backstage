import {
  coreServices,
  createBackendPlugin,
} from '@backstage/backend-plugin-api';
import { actionsRegistryServiceRef } from '@backstage/backend-plugin-api/alpha';
import { catalogServiceRef } from '@backstage/plugin-catalog-node';
import { CatalogGraph } from './lib/graph';
import { registerServiceContextAction } from './actions/serviceContext';
import { registerSimilarCapabilitiesAction } from './actions/similarCapabilities';
import { registerBlastRadiusAction } from './actions/blastRadius';
import { registerApiDefinitionAction } from './actions/apiDefinition';
import {
  registerAiResourceBundleAction,
  registerMatchAiResourcesAction,
} from './actions/aiResources';
import { registerRuntimeSignalsAction } from './actions/runtimeSignals';
import { AiResourceContentReader } from './lib/content';

export const aiContextPlugin = createBackendPlugin({
  pluginId: 'ai-context',
  register(env) {
    env.registerInit({
      deps: {
        logger: coreServices.logger,
        config: coreServices.rootConfig,
        catalog: catalogServiceRef,
        actionsRegistry: actionsRegistryServiceRef,
        urlReader: coreServices.urlReader,
        discovery: coreServices.discovery,
        auth: coreServices.auth,
      },
      async init({
        logger,
        config,
        catalog,
        actionsRegistry,
        urlReader,
        discovery,
        auth,
      }) {
        const graph = new CatalogGraph(catalog);
        const content = new AiResourceContentReader(urlReader, logger);
        const deps = {
          logger,
          config,
          graph,
          content,
          discovery,
          auth,
          actionsRegistry,
        };

        registerServiceContextAction(deps);
        registerSimilarCapabilitiesAction(deps);
        registerBlastRadiusAction(deps);
        registerApiDefinitionAction(deps);
        registerMatchAiResourcesAction(deps);
        registerAiResourceBundleAction(deps);
        registerRuntimeSignalsAction(deps);

        logger.info('Registered ai-context actions for the MCP actions backend');
      },
    });
  },
});
