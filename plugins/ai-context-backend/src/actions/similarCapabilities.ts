import { Entity } from '@backstage/catalog-model';
import { ActionDeps } from '../lib/types';
import { ANNOTATIONS, RELATIONS, ref, relationTargets, summarize } from '../lib/graph';
import { operations } from '../lib/openapi';

const STOP = new Set(
  'a an the to for of and or with in on at by from into my our we i you it is be as that this new add build create implement make write feature service want need should when so can please support using use via also then each every all any'.split(
    ' ',
  ),
);

/** Small synonym map so "email the customer" finds a notifications service. */
const SYNONYMS: Record<string, string[]> = {
  email: ['notification', 'notify', 'message', 'mail', 'smtp', 'ses'],
  mail: ['email', 'notification'],
  sms: ['notification', 'text', 'message'],
  notify: ['notification', 'email', 'sms', 'alert', 'message'],
  notification: ['notify', 'email', 'sms', 'message', 'alert'],
  alert: ['notification', 'notify'],
  message: ['notification', 'email', 'sms'],
  confirmation: ['notification', 'email'],
  receipt: ['notification', 'email', 'payment'],
  pay: ['payment', 'charge', 'billing'],
  payment: ['pay', 'charge', 'refund', 'billing'],
  charge: ['payment'],
  refund: ['payment'],
  billing: ['payment', 'invoice'],
  invoice: ['billing', 'payment'],
  stock: ['inventory', 'reservation', 'sku'],
  inventory: ['stock', 'sku', 'reservation'],
  reserve: ['reservation', 'inventory', 'stock'],
  order: ['orders', 'checkout', 'cart'],
  checkout: ['order', 'payment'],
  customer: ['user', 'account', 'profile'],
  user: ['customer', 'account'],
};

function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/[\s-]+/)
    .map(t => t.replace(/(ies)$/, 'y').replace(/(s)$/, ''))
    .filter(t => t.length > 2 && !STOP.has(t));
}

function expand(ts: string[]): Map<string, number> {
  const weights = new Map<string, number>();
  for (const t of ts) {
    weights.set(t, Math.max(weights.get(t) ?? 0, 1));
    for (const s of SYNONYMS[t] ?? []) {
      weights.set(s, Math.max(weights.get(s) ?? 0, 0.6));
    }
  }
  return weights;
}

type Doc = { entity: Entity; fields: Array<{ text: string; weight: number; label: string }> };

function docFor(entity: Entity): Doc {
  const a = entity.metadata.annotations ?? {};
  const fields = [
    { label: 'name', text: entity.metadata.name, weight: 2 },
    { label: 'title', text: entity.metadata.title ?? '', weight: 2 },
    { label: 'description', text: entity.metadata.description ?? '', weight: 1.5 },
    { label: 'tags', text: (entity.metadata.tags ?? []).join(' '), weight: 2 },
    { label: 'capabilities', text: a[ANNOTATIONS.capabilities] ?? '', weight: 3 },
  ];
  if (entity.kind === 'API') {
    fields.push({
      label: 'operations',
      text: operations(entity)
        .map(o => `${o.operationId ?? ''} ${o.summary ?? ''} ${o.path}`)
        .join(' '),
      weight: 1,
    });
  }
  return { entity, fields };
}

/**
 * "Reuse before you build." Searches the catalog (components and APIs, their
 * descriptions, tags, declared capabilities and OpenAPI operations) for things
 * that already do what the developer is about to implement.
 */
export function registerSimilarCapabilitiesAction({ actionsRegistry, graph }: ActionDeps) {
  actionsRegistry.register({
    name: 'find-similar-capabilities',
    title: 'Find Similar Capabilities',
    description: `Search the software catalog for existing services and APIs that already provide a capability, before building it.
Pass a natural-language description of the feature you are about to implement (e.g. "send an order confirmation email to the customer").
Returns ranked matches with the owning team, the API to integrate with and why it matched. If a strong match exists, integrate with it instead of re-implementing.`,
    attributes: { readOnly: true, idempotent: true, destructive: false },
    schema: {
      input: z =>
        z.object({
          query: z.string().describe('What you are about to build'),
          excludeEntityRef: z
            .string()
            .optional()
            .describe('The current component, so it is not suggested to itself'),
          limit: z.number().int().min(1).max(10).optional(),
        }),
      output: z => z.object({}).passthrough(),
    },
    action: async ({ input, credentials }) => {
      const q = expand(tokens(input.query));
      const candidates = await graph.query({ kind: ['component', 'api'] }, credentials);
      const exclude = input.excludeEntityRef?.toLowerCase();

      const scored = candidates
        .filter(e => ref(e).toLowerCase() !== exclude)
        .filter(e => {
          // don't suggest APIs that the excluded component itself provides
          if (!exclude || e.kind !== 'API') return true;
          return !relationTargets(e, RELATIONS.RELATION_API_PROVIDED_BY)
            .map(r => r.toLowerCase())
            .includes(exclude);
        })
        .map(e => {
          const doc = docFor(e);
          let score = 0;
          const matched = new Set<string>();
          for (const f of doc.fields) {
            const fieldTokens = new Set(tokens(f.text));
            for (const [term, w] of q) {
              if (fieldTokens.has(term)) {
                score += w * f.weight;
                matched.add(term);
              }
            }
          }
          return { entity: e, score, matched: [...matched] };
        })
        .filter(s => s.score >= 3)
        .sort((a, b) => b.score - a.score)
        .slice(0, input.limit ?? 5);

      const matches = await Promise.all(
        scored.map(async s => {
          const e = s.entity;
          const providesApis =
            e.kind === 'Component'
              ? relationTargets(e, RELATIONS.RELATION_PROVIDES_API)
              : [ref(e)];
          const providers =
            e.kind === 'API' ? relationTargets(e, RELATIONS.RELATION_API_PROVIDED_BY) : [ref(e)];
          const owners = await graph.contacts(
            relationTargets(e, RELATIONS.RELATION_OWNED_BY),
            credentials,
          );
          return {
            ...summarize(e),
            score: Math.round(s.score * 10) / 10,
            confidence:
              s.matched.length < 3 ? 'low' : s.score >= 8 ? 'high' : s.score >= 5 ? 'medium' : 'low',
            matchedTerms: s.matched,
            capabilities: e.metadata.annotations?.[ANNOTATIONS.capabilities],
            integrateVia: providesApis,
            providedBy: providers,
            owners,
          };
        }),
      );

      // Merge component + its API into one recommendation when both matched.
      const componentRefs = new Set(matches.filter(m => m.kind === 'Component').map(m => m.ref));
      const deduped = matches.filter(
        m => m.kind !== 'API' || !m.providedBy.some(p => componentRefs.has(p)),
      );
      matches.splice(0, matches.length, ...deduped);
      const top = matches[0];
      const recommendation = top
        ? `An existing capability matches: ${top.providedBy.join(', ')} (owned by ${top.owners
            .map(o => o.displayName)
            .join(', ')}). Integrate via ${top.integrateVia.join(', ')} using get-api-definition instead of building this yourself. Confirm with the developer before re-implementing.`
        : 'No existing capability found in the catalog. It is reasonable to build this; consider whether it should become a shared service.';

      return { output: { query: input.query, matches, recommendation } };
    },
  });
}
