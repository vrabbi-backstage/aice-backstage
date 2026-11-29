import {
  AuthService,
  DiscoveryService,
  LoggerService,
  RootConfigService,
} from '@backstage/backend-plugin-api';
import { ActionsRegistryService } from '@backstage/backend-plugin-api/alpha';
import { AiResourceContentReader } from './content';
import { CatalogGraph } from './graph';

export type ActionDeps = {
  logger: LoggerService;
  config: RootConfigService;
  graph: CatalogGraph;
  content: AiResourceContentReader;
  discovery: DiscoveryService;
  auth: AuthService;
  actionsRegistry: ActionsRegistryService;
};
