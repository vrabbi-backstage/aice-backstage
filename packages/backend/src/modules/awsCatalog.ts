import {
  coreServices,
  createBackendModule,
} from '@backstage/backend-plugin-api';
import { catalogProcessingExtensionPoint } from '@backstage/plugin-catalog-node';
import {
  AWSEKSClusterProvider,
  AWSLambdaFunctionProvider,
  AWSECRRepositoryEntityProvider,
  AWSSQSEntityProvider,
  AWSDynamoDbTableProvider,
} from '@roadiehq/catalog-backend-module-aws';

/**
 * Ingests AWS resources into the catalog as Resource entities.
 *
 * Ownership and graph edges come straight from the IaC tags on each AWS
 * resource: `owner`, `system`, `dependencyOf` (e.g.
 * `component:default/payments-service`). So the Terraform that deploys a
 * service also wires its infrastructure into the catalog graph - no manual
 * YAML, and the agent sees real deployed infrastructure.
 *
 * Enabled only when `catalog.providers.aws` is configured (see
 * app-config.aws.yaml), so the demo also runs fully offline.
 */
export const catalogModuleAwsResources = createBackendModule({
  pluginId: 'catalog',
  moduleId: 'aice-aws-resources',
  register(env) {
    env.registerInit({
      deps: {
        catalog: catalogProcessingExtensionPoint,
        config: coreServices.rootConfig,
        logger: coreServices.logger,
        scheduler: coreServices.scheduler,
      },
      async init({ catalog, config, logger, scheduler }) {
        const accounts = config.getOptionalConfigArray('catalog.providers.aws') ?? [];
        if (accounts.length === 0) {
          logger.info('No catalog.providers.aws configured; AWS ingestion disabled');
          return;
        }
        const providers = [
          AWSLambdaFunctionProvider,
          AWSEKSClusterProvider,
          AWSECRRepositoryEntityProvider,
          AWSSQSEntityProvider,
          AWSDynamoDbTableProvider,
        ];
        for (const account of accounts) {
          for (const Provider of providers) {
            catalog.addEntityProvider(
              (Provider as any).fromConfig(account, {
                logger,
                ownerTag: 'owner',
                providerId: `${account.getString('accountId')}-${account.getString('region')}`,
                taskRunner: scheduler.createScheduledTaskRunner({
                  frequency: { minutes: 2 },
                  timeout: { minutes: 2 },
                  initialDelay: { seconds: 15 },
                }),
              }),
            );
          }
        }
        logger.info(`AWS ingestion enabled for ${accounts.length} account(s)`);
      },
    });
  },
});
