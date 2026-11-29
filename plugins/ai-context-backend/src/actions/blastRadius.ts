import { ActionDeps } from '../lib/types';
import { ANNOTATIONS, RELATIONS, ref, relationTargets, summarize } from '../lib/graph';

/**
 * "Who do I break?" Walks the catalog graph from an API to its consumers, their
 * owners and - one hop further - the components that depend on those consumers.
 */
export function registerBlastRadiusAction({ actionsRegistry, graph }: ActionDeps) {
  actionsRegistry.register({
    name: 'api-blast-radius',
    title: 'API Blast Radius',
    description: `Compute the blast radius of changing an API: every component that consumes it, the owning teams and how to reach them,
and second-order dependents (components that consume APIs of the affected consumers).
Pass the API entity ref and, optionally, the list of changed operations with whether each change is breaking.
Use this before removing or changing fields, endpoints or semantics of an API.`,
    attributes: { readOnly: true, idempotent: true, destructive: false },
    schema: {
      input: z =>
        z.object({
          apiRef: z.string().describe('API entity ref, e.g. "api:default/inventory-api"'),
          changes: z
            .array(
              z.object({
                method: z.string().optional(),
                path: z.string().optional(),
                change: z.string().describe('removed | modified | added | field-removed | ...'),
                breaking: z.boolean(),
                detail: z.string().optional(),
              }),
            )
            .optional(),
        }),
      output: z => z.object({}).passthrough(),
    },
    action: async ({ input, credentials }) => {
      const api = await graph.get(input.apiRef, credentials, 'api');
      const providers = relationTargets(api, RELATIONS.RELATION_API_PROVIDED_BY);
      const consumers = await graph.getMany(
        relationTargets(api, RELATIONS.RELATION_API_CONSUMED_BY),
        credentials,
      );

      const direct = await Promise.all(
        consumers.map(async c => {
          const owners = await graph.contacts(
            relationTargets(c, RELATIONS.RELATION_OWNED_BY),
            credentials,
          );
          return {
            ...summarize(c),
            repo: c.metadata.annotations?.[ANNOTATIONS.projectSlug],
            runtime: c.metadata.annotations?.[ANNOTATIONS.runtime],
            owners,
          };
        }),
      );

      // Second order: consumers of the APIs that the direct consumers provide.
      const secondOrder = new Map<string, { ref: string; via: string }>();
      for (const c of consumers) {
        const theirApis = await graph.getMany(
          relationTargets(c, RELATIONS.RELATION_PROVIDES_API),
          credentials,
        );
        for (const a of theirApis) {
          for (const cc of relationTargets(a, RELATIONS.RELATION_API_CONSUMED_BY)) {
            if (!providers.includes(cc) && !consumers.some(x => ref(x) === cc)) {
              secondOrder.set(cc, { ref: cc, via: `${ref(c)} -> ${ref(a)}` });
            }
          }
        }
      }

      const breaking = (input.changes ?? []).filter(c => c.breaking);
      const prodConsumers = direct.filter(d => d.lifecycle === 'production');
      const severity =
        breaking.length === 0
          ? 'none'
          : prodConsumers.length > 0
          ? 'high'
          : direct.length > 0
          ? 'medium'
          : 'low';

      const teams = new Map<string, any>();
      for (const d of direct) for (const o of d.owners) teams.set(o.ref, o);

      const lines = [
        `### Blast radius for ${ref(api)} (severity: ${severity.toUpperCase()})`,
        breaking.length
          ? `Breaking changes: ${breaking
              .map(b => `${b.change} ${b.method ?? ''} ${b.path ?? ''}${b.detail ? ` (${b.detail})` : ''}`.trim())
              .join('; ')}`
          : 'No breaking changes declared.',
        `Direct consumers (${direct.length}):`,
        ...direct.map(
          d =>
            `- ${d.title ?? d.name} [${d.lifecycle ?? '?'}] owned by ${d.owners
              .map(o => `${o.displayName}${o.slack ? ` ${o.slack}` : ''}${o.email ? ` <${o.email}>` : ''}`)
              .join(', ')}${d.repo ? ` - repo ${d.repo}` : ''}`,
        ),
      ];
      if (secondOrder.size) {
        lines.push(
          `Second-order dependents: ${[...secondOrder.values()]
            .map(s => `${s.ref} (via ${s.via})`)
            .join(', ')}`,
        );
      }
      if (breaking.length) {
        lines.push(
          'Recommended: keep the old contract (add, do not remove), version the API, or coordinate with the teams above before merging.',
        );
      }

      return {
        output: {
          api: summarize(api),
          providers,
          severity,
          breakingChanges: breaking,
          directConsumers: direct,
          secondOrderDependents: [...secondOrder.values()],
          teamsToNotify: [...teams.values()],
          markdown: lines.join('\n'),
        },
      };
    },
  });
}
