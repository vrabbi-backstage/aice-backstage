import { BackstageCredentials } from '@backstage/backend-plugin-api';
import { Entity } from '@backstage/catalog-model';
import { ActionDeps } from '../lib/types';
import { ANNOTATIONS, ref, summarize } from '../lib/graph';

const DEFAULT_INSTALL: Record<string, (name: string) => string> = {
  skill: n => `.claude/skills/${n}`,
  rule: n => `.claude/rules/${n}`,
  hook: n => `.claude/hooks/managed/${n}`,
};

function matchTerms(e: Entity): string[] {
  // Only tags (and the optional aice.io/match-tags annotation) decide matching;
  // disciplines/categories are descriptive metadata.
  const fromAnnotation = (e.metadata.annotations?.[ANNOTATIONS.matchTags] ?? '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  return [...(e.metadata.tags ?? []), ...fromAnnotation].map(t => t.toLowerCase());
}

export function installPath(e: Entity): string {
  const explicit = e.metadata.annotations?.[ANNOTATIONS.installPath];
  if (explicit) return explicit;
  const type = String((e.spec as any)?.type ?? 'skill');
  return (DEFAULT_INSTALL[type] ?? DEFAULT_INSTALL.skill)(e.metadata.name);
}

/**
 * The catalog as the source of truth for harness content. Given facts about a
 * repository (languages, runtimes, frameworks, tags), returns the AiResource
 * entities (skills, rules, hooks) that apply to it, with a content version so a
 * hook can install them and keep them current.
 */
export function registerMatchAiResourcesAction({
  actionsRegistry,
  graph,
  content,
  logger,
}: ActionDeps) {
  actionsRegistry.register({
    name: 'match-ai-resources',
    title: 'Match AI Resources',
    description: `Find the AI resources (AiResource entities: skills, rules, hooks) in the catalog that apply to a repository.
Pass facts about the repo - languages, frameworks, runtimes, cloud, and catalog tags - and the agent (e.g. "claude-code").
Resources tagged "baseline" always apply. Returns each resource with its install path and content version.`,
    attributes: { readOnly: true, idempotent: true, destructive: false },
    schema: {
      input: z =>
        z.object({
          agent: z.string().default('claude-code'),
          facts: z
            .array(z.string())
            .describe('Lower-case facts such as "typescript", "aws-lambda", "eks", "express", "openapi"'),
          types: z.array(z.string()).optional().describe('Restrict to resource types'),
        }),
      output: z => z.object({}).passthrough(),
    },
    action: async ({ input, credentials }) => {
      const resources = await findMatchingResources(
        { graph, content, logger },
        { agent: input.agent, facts: input.facts, types: input.types },
        credentials,
      );
      const facts = input.facts.map(f => f.toLowerCase());
      return {
        output: { agent: input.agent, facts, resources: resources.map(({ entity: _e, ...r }) => r) },
      };
    },
  });
}

/** Shared by the MCP action and the scaffolder action. */
export async function findMatchingResources(
  { graph, content, logger }: Pick<ActionDeps, 'graph' | 'content' | 'logger'>,
  input: { agent: string; facts: string[]; types?: string[] },
  credentials: BackstageCredentials,
) {
  const facts = new Set(input.facts.map(f => f.toLowerCase()));
  const all = await graph.query({ kind: 'airesource' }, credentials);
  const byRef = new Map(all.map(e => [ref(e), e]));

  const selected = new Map<string, { entity: Entity; matchedOn: string[] }>();
  for (const e of all) {
    const spec = (e.spec ?? {}) as Record<string, any>;
    if (input.types && !input.types.includes(spec.type)) continue;
    if (Array.isArray(spec.agents) && spec.agents.length && !spec.agents.includes(input.agent)) continue;
    if (spec.lifecycle === 'deprecated') continue;
    const terms = matchTerms(e);
    const matched = terms.includes('baseline') ? ['baseline'] : terms.filter(t => facts.has(t));
    if (matched.length) selected.set(ref(e), { entity: e, matchedOn: matched });
  }

  // Pull in dependencies declared with spec.dependsOn
  for (const { entity } of [...selected.values()]) {
    for (const dep of ((entity.spec as any)?.dependsOn as string[]) ?? []) {
      const d = byRef.get(dep.toLowerCase()) ?? byRef.get(dep);
      if (d && !selected.has(ref(d))) {
        selected.set(ref(d), { entity: d, matchedOn: [`dependency of ${entity.metadata.name}`] });
      }
    }
  }

  return Promise.all(
    [...selected.values()].map(async ({ entity, matchedOn }) => {
      let version: string | undefined;
      try {
        version = (await content.read(entity)).version;
      } catch (e) {
        logger.warn(`Could not version ${ref(entity)}: ${e}`);
      }
      return { entity, ...summarize(entity), matchedOn, installPath: installPath(entity), version };
    }),
  );
}

export function registerAiResourceBundleAction({ actionsRegistry, graph, content }: ActionDeps) {
  actionsRegistry.register({
    name: 'get-ai-resource-bundle',
    title: 'Get AI Resource Bundle',
    description: `Fetch the files that make up an AiResource (e.g. SKILL.md and supporting files for a skill, a rule markdown file, a hook script)
so they can be installed into a repository. Content is read by Backstage from the resource's source location.`,
    attributes: { readOnly: true, idempotent: true, destructive: false },
    schema: {
      input: z => z.object({ entityRef: z.string() }),
      output: z => z.object({}).passthrough(),
    },
    action: async ({ input, credentials }) => {
      const entity = await graph.get(input.entityRef, credentials, 'airesource');
      const bundle = await content.read(entity);
      return {
        output: {
          ...summarize(entity),
          installPath: installPath(entity),
          version: bundle.version,
          source: bundle.source,
          files: bundle.files,
        },
      };
    },
  });
}
