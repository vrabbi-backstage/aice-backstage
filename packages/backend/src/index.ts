/*
 * Hi!
 *
 * Note that this is an EXAMPLE Backstage backend. Please check the README.
 *
 * Happy hacking!
 */

import { createBackend } from '@backstage/backend-defaults';
import { catalogModuleAwsResources } from './modules/awsCatalog';
import { catalogModuleLocalTextPlaceholder } from './modules/localTextPlaceholder';
import { scaffolderModuleAiResources } from '@internal/plugin-ai-context-backend';

const backend = createBackend();

backend.add(import('@backstage/plugin-app-backend'));
backend.add(import('@backstage/plugin-proxy-backend'));

// scaffolder plugin
backend.add(import('@backstage/plugin-scaffolder-backend'));
backend.add(import('@backstage/plugin-scaffolder-backend-module-github'));
// aice:ai-resources:install - bake matching skills/rules/hooks into new repos
backend.add(scaffolderModuleAiResources);
backend.add(
  import('@backstage/plugin-scaffolder-backend-module-notifications'),
);

// techdocs plugin
backend.add(import('@backstage/plugin-techdocs-backend'));

// auth plugin
backend.add(import('@backstage/plugin-auth-backend'));
// See https://backstage.io/docs/backend-system/building-backends/migrating#the-auth-plugin
backend.add(import('@backstage/plugin-auth-backend-module-guest-provider'));
// See https://backstage.io/docs/auth/guest/provider
backend.add(import('@backstage/plugin-auth-backend-module-github-provider'));

// catalog plugin
backend.add(import('@backstage/plugin-catalog-backend'));
backend.add(
  import('@backstage/plugin-catalog-backend-module-scaffolder-entity-model'),
);

// AI resources (AiResource kind: skills, rules, hooks) + mcp-server API type
backend.add(import('@backstage/plugin-catalog-backend-module-ai-model'));
// Discover catalog-info.yaml in GitHub repos (services scaffolded later appear automatically)
backend.add(import('@backstage/plugin-catalog-backend-module-github'));
// AWS resources (Lambda, EKS, ECR, SQS, DynamoDB) ingested from the AWS account, wired by IaC tags
backend.add(catalogModuleAwsResources);
// $text placeholders for file locations (offline mode)
backend.add(catalogModuleLocalTextPlaceholder);

// See https://backstage.io/docs/features/software-catalog/configuration#subscribing-to-catalog-errors
backend.add(import('@backstage/plugin-catalog-backend-module-logs'));

// permission plugin
backend.add(import('@backstage/plugin-permission-backend'));
// See https://backstage.io/docs/permissions/getting-started for how to create your own permission policy
backend.add(
  import('@backstage/plugin-permission-backend-module-allow-all-policy'),
);

// search plugin
backend.add(import('@backstage/plugin-search-backend'));

// search engine
// See https://backstage.io/docs/features/search/search-engines
backend.add(import('@backstage/plugin-search-backend-module-pg'));

// search collators
backend.add(import('@backstage/plugin-search-backend-module-catalog'));
backend.add(import('@backstage/plugin-search-backend-module-techdocs'));

// kubernetes plugin
backend.add(import('@backstage/plugin-kubernetes-backend'));

// user settings plugin
backend.add(import('@backstage/plugin-user-settings-backend'));

// notifications and signals plugins
backend.add(import('@backstage/plugin-notifications-backend'));
backend.add(import('@backstage/plugin-signals-backend'));

// mcp actions plugin: exposes every registered action as an MCP tool
backend.add(import('@backstage/plugin-mcp-actions-backend'));
// app-centric AI context actions (ai-context.*) surfaced through the MCP server above
backend.add(import('@internal/plugin-ai-context-backend'));

backend.start();
