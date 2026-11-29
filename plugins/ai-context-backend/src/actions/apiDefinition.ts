import { ActionDeps } from '../lib/types';
import { ANNOTATIONS, RELATIONS, relationTargets, summarize } from '../lib/graph';
import { apiVersion, operations, serverUrls } from '../lib/openapi';

/**
 * Integrate against documented contracts, not guesses. Returns the real API
 * definition registered in the catalog, plus how a client should reach it.
 */
export function registerApiDefinitionAction({ actionsRegistry, graph }: ActionDeps) {
  actionsRegistry.register({
    name: 'get-api-definition',
    title: 'Get API Definition',
    description: `Fetch the documented definition (OpenAPI/AsyncAPI/GraphQL) of an API from the catalog, together with its owner, provider,
lifecycle, version, operations list, and the environment variable clients use for its base URL.
Always use this before writing a client or integration for another team's API.`,
    attributes: { readOnly: true, idempotent: true, destructive: false },
    schema: {
      input: z =>
        z.object({
          apiRef: z.string().describe('API entity ref or name, e.g. "notifications-api"'),
          includeDefinition: z
            .boolean()
            .optional()
            .describe('Include the full raw definition (default true)'),
        }),
      output: z => z.object({}).passthrough(),
    },
    action: async ({ input, credentials }) => {
      const api = await graph.get(input.apiRef, credentials, 'api');
      const owners = await graph.contacts(
        relationTargets(api, RELATIONS.RELATION_OWNED_BY),
        credentials,
      );
      return {
        output: {
          ...summarize(api),
          version: apiVersion(api),
          owners,
          providers: relationTargets(api, RELATIONS.RELATION_API_PROVIDED_BY),
          consumers: relationTargets(api, RELATIONS.RELATION_API_CONSUMED_BY),
          baseUrlEnv: api.metadata.annotations?.[ANNOTATIONS.baseUrlEnv],
          baseUrl: api.metadata.annotations?.[ANNOTATIONS.baseUrl],
          servers: serverUrls(api),
          operations: operations(api),
          definition:
            input.includeDefinition === false ? undefined : (api.spec as any)?.definition,
          integrationNotes: [
            `Declare the dependency: add "${api.metadata.name}" to spec.consumesApis in catalog-info.yaml (the catalog-sync hook does this automatically when it sees ${
              api.metadata.annotations?.[ANNOTATIONS.baseUrlEnv] ?? 'the base URL env var'
            } in code).`,
            'Read the base URL from the environment variable, never hard-code it.',
          ],
        },
      };
    },
  });
}
