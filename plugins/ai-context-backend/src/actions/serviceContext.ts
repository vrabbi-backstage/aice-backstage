import { Entity } from '@backstage/catalog-model';
import { ActionDeps } from '../lib/types';
import {
  ANNOTATIONS,
  RELATIONS,
  ref,
  relationTargets,
  summarize,
} from '../lib/graph';
import { apiVersion, operations, serverUrls } from '../lib/openapi';

/**
 * One call that answers "what is this service and what is it connected to?".
 * This is the payload the SessionStart hook injects into Claude Code, so the
 * agent starts every session already knowing owners, APIs, dependencies,
 * dependents and runtime - from the catalog, not from guessing.
 */
export function registerServiceContextAction({ actionsRegistry, graph }: ActionDeps) {
  actionsRegistry.register({
    name: 'get-service-context',
    title: 'Get Service Context',
    description: `Returns the full, app-centric context for a software component in one call:
ownership and contacts, system, the APIs it provides (with consumers) and consumes (with providers and operations),
infrastructure it depends on (e.g. AWS Lambda functions, EKS clusters, queues), who depends on it, its runtime, and docs links.
Identify the component either by entityRef (e.g. "component:default/orders-service") or by GitHub repoSlug (e.g. "vrabbi-backstage/aice-orders-service").
Call this before writing code in a repository so you work from the real architecture instead of assumptions.`,
    attributes: { readOnly: true, idempotent: true, destructive: false },
    schema: {
      input: z =>
        z.object({
          entityRef: z.string().optional().describe('Entity ref of the component'),
          repoSlug: z
            .string()
            .optional()
            .describe('GitHub "owner/repo" slug or URL of the current repository'),
        }),
      output: z => z.object({}).passthrough(),
    },
    action: async ({ input, credentials }) => {
      const component = await graph.resolveComponent(input, credentials);
      const componentRef = ref(component);

      const ownerRefs = relationTargets(component, RELATIONS.RELATION_OWNED_BY);
      const systemRef = relationTargets(component, RELATIONS.RELATION_PART_OF).find(r =>
        r.startsWith('system:'),
      );

      const [owners, system, provided, consumed, dependsOn, dependencyOf] =
        await Promise.all([
          graph.contacts(ownerRefs, credentials),
          systemRef ? graph.tryGet(systemRef, credentials) : undefined,
          graph.getMany(relationTargets(component, RELATIONS.RELATION_PROVIDES_API), credentials),
          graph.getMany(relationTargets(component, RELATIONS.RELATION_CONSUMES_API), credentials),
          graph.getMany(relationTargets(component, RELATIONS.RELATION_DEPENDS_ON), credentials),
          graph.getMany(relationTargets(component, RELATIONS.RELATION_DEPENDENCY_OF), credentials),
        ]);

      // Who consumes the APIs I provide?
      const providedApis = await Promise.all(
        provided.map(async api => {
          const consumerRefs = relationTargets(api, RELATIONS.RELATION_API_CONSUMED_BY);
          return {
            ...summarize(api),
            version: apiVersion(api),
            operations: operations(api).map(o => `${o.method} ${o.path}`),
            consumers: consumerRefs,
          };
        }),
      );

      // For APIs I consume: who provides them and how to call them.
      const consumedApis = await Promise.all(
        consumed.map(async api => ({
          ...summarize(api),
          version: apiVersion(api),
          providers: relationTargets(api, RELATIONS.RELATION_API_PROVIDED_BY),
          baseUrlEnv: api.metadata.annotations?.[ANNOTATIONS.baseUrlEnv],
          servers: serverUrls(api),
          operations: operations(api).map(o => ({
            method: o.method,
            path: o.path,
            summary: o.summary,
          })),
        })),
      );

      const systemSiblings = system
        ? (await graph.getMany(relationTargets(system, RELATIONS.RELATION_HAS_PART), credentials))
            .filter(e => e.kind === 'Component' && ref(e) !== componentRef)
            .map(summarize)
        : [];

      const dependents = new Set<string>(dependencyOf.map(ref));
      for (const api of providedApis) api.consumers.forEach(c => dependents.add(c));

      const infra = dependsOn.map(e => ({
        ...summarize(e),
        annotations: pick(e, [
          ANNOTATIONS.lambdaArn,
          ANNOTATIONS.awsArn,
          'amazon.com/eks-cluster-arn',
          'backstage.io/view-url',
          'kubernetes.io/x-k8s-aws-id',
        ]),
      }));

      const annotations = component.metadata.annotations ?? {};
      const result = {
        component: {
          ...summarize(component),
          repo: annotations[ANNOTATIONS.projectSlug],
          runtime: annotations[ANNOTATIONS.runtime],
          kubernetesId: annotations[ANNOTATIONS.k8sId],
          links: component.metadata.links ?? [],
        },
        owners,
        system: system
          ? { ...summarize(system), otherComponents: systemSiblings }
          : undefined,
        providesApis: providedApis,
        consumesApis: consumedApis,
        dependsOn: infra,
        dependents: [...dependents],
        backstageUrl: `/catalog/default/component/${component.metadata.name}`,
      };

      return { output: { ...result, markdown: toMarkdown(component, result) } };
    },
  });
}

function pick(entity: Entity, keys: string[]) {
  const out: Record<string, string> = {};
  for (const k of keys) {
    const v = entity.metadata.annotations?.[k];
    if (v) out[k] = v;
  }
  return out;
}

function toMarkdown(_component: Entity, r: any): string {
  const lines: string[] = [];
  const c = r.component;
  lines.push(`## Platform context for ${c.title ?? c.name} (from Backstage)`);
  if (c.description) lines.push(c.description);
  lines.push('');
  lines.push(`- **Entity:** ${c.ref} (${c.type ?? 'component'}, ${c.lifecycle ?? 'unknown lifecycle'})`);
  if (c.runtime) lines.push(`- **Runtime:** ${c.runtime}`);
  for (const o of r.owners) {
    lines.push(
      `- **Owner:** ${o.displayName} (${o.ref})${o.email ? `, ${o.email}` : ''}${o.slack ? `, Slack ${o.slack}` : ''}`,
    );
  }
  if (r.system) lines.push(`- **System:** ${r.system.ref}, siblings: ${r.system.otherComponents.map((s: any) => s.name).join(', ') || 'none'}`);
  if (r.providesApis.length) {
    lines.push('', '### APIs this service provides');
    for (const a of r.providesApis) {
      lines.push(
        `- ${a.ref} v${a.version ?? '?'}, consumed by: ${a.consumers.join(', ') || 'nobody yet'}`,
      );
    }
    lines.push(
      '> Changing these APIs affects the consumers above. The api-change-guard hook will compute blast radius on edit.',
    );
  }
  if (r.consumesApis.length) {
    lines.push('', '### APIs this service consumes (use these, do not guess endpoints)');
    for (const a of r.consumesApis) {
      lines.push(
        `- ${a.ref} v${a.version ?? '?'}, provided by ${a.providers.join(', ')}${a.baseUrlEnv ? `, base URL env var \`${a.baseUrlEnv}\`` : ''}`,
      );
      for (const op of a.operations.slice(0, 8)) {
        lines.push(`  - \`${op.method} ${op.path}\`${op.summary ? `: ${op.summary}` : ''}`);
      }
    }
  }
  if (r.dependsOn.length) {
    lines.push('', '### Infrastructure (discovered from AWS / declared in catalog)');
    for (const d of r.dependsOn) lines.push(`- ${d.ref} (${d.type ?? d.kind})`);
  }
  if (r.dependents.length) {
    lines.push('', `### Depends on this service: ${r.dependents.join(', ')}`);
  }
  lines.push(
    '',
    'Before building new capabilities, call `find-similar-capabilities`. For any other API, call `get-api-definition`.',
  );
  return lines.join('\n');
}
