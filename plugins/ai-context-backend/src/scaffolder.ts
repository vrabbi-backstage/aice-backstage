import {
  coreServices,
  createBackendModule,
} from '@backstage/backend-plugin-api';
import { catalogServiceRef } from '@backstage/plugin-catalog-node';
import {
  createTemplateAction,
  scaffolderActionsExtensionPoint,
} from '@backstage/plugin-scaffolder-node';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { findMatchingResources } from './actions/aiResources';
import { AiResourceContentReader } from './lib/content';
import { CatalogGraph } from './lib/graph';

/**
 * Scaffolder action `aice:ai-resources:install`.
 *
 * Golden-path templates call it so a brand-new repository starts with the
 * skills, rules and hooks that the catalog says apply to it (matched on the
 * facts the template knows: language, runtime, cloud...). It writes the same
 * lock file the SessionStart hook maintains, so from then on the hook keeps
 * the repo current.
 */
export const scaffolderModuleAiResources = createBackendModule({
  pluginId: 'scaffolder',
  moduleId: 'ai-resources',
  register(env) {
    env.registerInit({
      deps: {
        scaffolder: scaffolderActionsExtensionPoint,
        catalog: catalogServiceRef,
        urlReader: coreServices.urlReader,
        logger: coreServices.logger,
      },
      async init({ scaffolder, catalog, urlReader, logger }) {
        const graph = new CatalogGraph(catalog);
        const content = new AiResourceContentReader(urlReader, logger);

        scaffolder.addActions(
          createTemplateAction({
            id: 'aice:ai-resources:install',
            supportsDryRun: true,
            description:
              'Install the AI resources (skills, rules, hooks) from the catalog that match the new repository',
            schema: {
              input: {
                facts: z => z.array(z.string()).describe('Repository facts, e.g. typescript, eks, aws-lambda'),
                agent: z => z.string().default('claude-code').optional(),
              },
              output: {
                installed: z => z.array(z.string()),
              },
            },
            async handler(ctx) {
              const credentials = await ctx.getInitiatorCredentials();
              const facts = ctx.input.facts.map(f => f.toLowerCase());
              const matches = await findMatchingResources(
                { graph, content, logger },
                { agent: ctx.input.agent ?? 'claude-code', facts },
                credentials,
              );
              const lock: Record<string, any> = { resources: {}, facts, syncedAt: new Date().toISOString() };
              for (const m of matches) {
                const bundle = await content.read(m.entity);
                for (const f of bundle.files) {
                  const target = path.resolve(ctx.workspacePath, m.installPath, f.path);
                  if (!target.startsWith(path.resolve(ctx.workspacePath))) continue;
                  await fs.mkdir(path.dirname(target), { recursive: true });
                  await fs.writeFile(target, f.content);
                }
                lock.resources[m.ref] = {
                  name: m.name,
                  type: m.type,
                  version: bundle.version,
                  installPath: m.installPath,
                  matchedOn: m.matchedOn,
                  files: bundle.files.map(f => f.path),
                };
                ctx.logger.info(`Installed ${m.type} ${m.name}@${bundle.version} -> ${m.installPath} (matched: ${m.matchedOn.join(', ')})`);
              }
              const lockFile = path.join(ctx.workspacePath, '.aice', 'ai-resources.lock.json');
              await fs.mkdir(path.dirname(lockFile), { recursive: true });
              await fs.writeFile(lockFile, `${JSON.stringify(lock, null, 2)}\n`);
              ctx.output('installed', matches.map(m => m.name));
            },
          }),
        );
      },
    });
  },
});
