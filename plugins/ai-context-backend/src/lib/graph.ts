import { BackstageCredentials } from '@backstage/backend-plugin-api';
import {
  Entity,
  RELATION_API_CONSUMED_BY,
  RELATION_API_PROVIDED_BY,
  RELATION_CONSUMES_API,
  RELATION_DEPENDENCY_OF,
  RELATION_DEPENDS_ON,
  RELATION_HAS_PART,
  RELATION_OWNED_BY,
  RELATION_PART_OF,
  RELATION_PROVIDES_API,
  parseEntityRef,
  stringifyEntityRef,
} from '@backstage/catalog-model';
import { InputError, NotFoundError } from '@backstage/errors';
import { CatalogService } from '@backstage/plugin-catalog-node';

/** Well-known annotations used by the demo platform. */
export const ANNOTATIONS = {
  projectSlug: 'github.com/project-slug',
  sourceLocation: 'backstage.io/source-location',
  runtime: 'aice.io/runtime',
  capabilities: 'aice.io/capabilities',
  baseUrlEnv: 'aice.io/base-url-env',
  baseUrl: 'aice.io/base-url',
  slack: 'aice.io/slack-channel',
  installPath: 'aice.io/install-path',
  matchTags: 'aice.io/match-tags',
  k8sId: 'backstage.io/kubernetes-id',
  lambdaArn: 'amazon.com/lambda-function-arn',
  lambdaName: 'aws.amazon.com/lambda-function-name',
  awsArn: 'amazonaws.com/arn',
} as const;

export type EntitySummary = {
  ref: string;
  kind: string;
  name: string;
  title?: string;
  description?: string;
  type?: string;
  lifecycle?: string;
  tags?: string[];
  owner?: string;
  system?: string;
};

export function ref(entity: Entity): string {
  return stringifyEntityRef(entity);
}

export function summarize(entity: Entity): EntitySummary {
  const spec = (entity.spec ?? {}) as Record<string, any>;
  return {
    ref: ref(entity),
    kind: entity.kind,
    name: entity.metadata.name,
    title: entity.metadata.title,
    description: entity.metadata.description,
    type: typeof spec.type === 'string' ? spec.type : undefined,
    lifecycle: typeof spec.lifecycle === 'string' ? spec.lifecycle : undefined,
    tags: entity.metadata.tags,
    owner: relationTargets(entity, RELATION_OWNED_BY)[0],
    system: relationTargets(entity, RELATION_PART_OF).find(r =>
      r.startsWith('system:'),
    ),
  };
}

export function relationTargets(entity: Entity, type: string): string[] {
  return (entity.relations ?? [])
    .filter(r => r.type === type)
    .map(r => r.targetRef);
}

export const RELATIONS = {
  RELATION_API_CONSUMED_BY,
  RELATION_API_PROVIDED_BY,
  RELATION_CONSUMES_API,
  RELATION_DEPENDENCY_OF,
  RELATION_DEPENDS_ON,
  RELATION_HAS_PART,
  RELATION_OWNED_BY,
  RELATION_PART_OF,
  RELATION_PROVIDES_API,
};

/**
 * Thin, credential-aware helper around the catalog service. Every call is made
 * with the caller's credentials so the agent only sees what the developer is
 * allowed to see.
 */
export class CatalogGraph {
  constructor(private readonly catalog: CatalogService) {}

  async get(
    entityRef: string,
    credentials: BackstageCredentials,
    defaultKind?: string,
  ): Promise<Entity> {
    let compound;
    try {
      compound = parseEntityRef(entityRef, { defaultKind, defaultNamespace: 'default' });
    } catch (e) {
      throw new InputError(`Invalid entity reference "${entityRef}"`);
    }
    const entity = await this.catalog.getEntityByRef(compound, { credentials });
    if (!entity) {
      throw new NotFoundError(`Entity ${stringifyEntityRef(compound)} not found`);
    }
    return entity;
  }

  async tryGet(entityRef: string, credentials: BackstageCredentials) {
    try {
      return await this.get(entityRef, credentials);
    } catch {
      return undefined;
    }
  }

  async getMany(
    refs: string[],
    credentials: BackstageCredentials,
  ): Promise<Entity[]> {
    const unique = [...new Set(refs)];
    if (unique.length === 0) return [];
    const { items } = await this.catalog.getEntitiesByRefs(
      { entityRefs: unique },
      { credentials },
    );
    return items.filter((e): e is Entity => Boolean(e));
  }

  async query(
    filter: Record<string, string | string[]>,
    credentials: BackstageCredentials,
  ): Promise<Entity[]> {
    const { items } = await this.catalog.queryEntities(
      { filter, limit: 1000 },
      { credentials },
    );
    return items;
  }

  /** Resolve a component from either an entity ref or a GitHub repo slug. */
  async resolveComponent(
    input: { entityRef?: string; repoSlug?: string },
    credentials: BackstageCredentials,
  ): Promise<Entity> {
    if (input.entityRef) {
      return this.get(input.entityRef, credentials, 'component');
    }
    if (input.repoSlug) {
      const slug = normalizeSlug(input.repoSlug);
      const matches = await this.query(
        {
          kind: 'component',
          [`metadata.annotations.${ANNOTATIONS.projectSlug}`]: slug,
        },
        credentials,
      );
      if (matches.length === 0) {
        // case-insensitive fallback
        const all = await this.query({ kind: 'component' }, credentials);
        const found = all.find(
          e =>
            e.metadata.annotations?.[ANNOTATIONS.projectSlug]?.toLowerCase() ===
            slug.toLowerCase(),
        );
        if (found) return found;
        throw new NotFoundError(
          `No component in the catalog is linked to repository "${slug}". Is catalog-info.yaml registered?`,
        );
      }
      return matches[0];
    }
    throw new InputError('Provide either entityRef or repoSlug');
  }

  /** Group/User contact details for a set of owner refs. */
  async contacts(ownerRefs: string[], credentials: BackstageCredentials) {
    const owners = await this.getMany(ownerRefs, credentials);
    return owners.map(o => {
      const spec = (o.spec ?? {}) as Record<string, any>;
      return {
        ref: ref(o),
        displayName: spec.profile?.displayName ?? o.metadata.title ?? o.metadata.name,
        email: spec.profile?.email as string | undefined,
        slack: o.metadata.annotations?.[ANNOTATIONS.slack],
        members: relationTargets(o, 'hasMember'),
      };
    });
  }
}

export function normalizeSlug(input: string): string {
  return input
    .trim()
    .replace(/^https?:\/\/github\.com\//, '')
    .replace(/^git@github\.com:/, '')
    .replace(/\.git$/, '')
    .replace(/\/$/, '');
}
