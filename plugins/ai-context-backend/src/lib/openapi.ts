import { Entity } from '@backstage/catalog-model';
import { parse } from 'yaml';

export type Operation = {
  method: string;
  path: string;
  operationId?: string;
  summary?: string;
};

const METHODS = ['get', 'put', 'post', 'delete', 'patch', 'head', 'options'];

export function parseDefinition(entity: Entity): any | undefined {
  const def = (entity.spec as any)?.definition;
  if (typeof def !== 'string') return undefined;
  try {
    return parse(def);
  } catch {
    return undefined;
  }
}

export function operations(entity: Entity): Operation[] {
  const doc = parseDefinition(entity);
  if (!doc?.paths) return [];
  const ops: Operation[] = [];
  for (const [path, item] of Object.entries<any>(doc.paths)) {
    for (const method of METHODS) {
      const op = item?.[method];
      if (op) {
        ops.push({
          method: method.toUpperCase(),
          path,
          operationId: op.operationId,
          summary: op.summary ?? op.description,
        });
      }
    }
  }
  return ops;
}

export function apiVersion(entity: Entity): string | undefined {
  return parseDefinition(entity)?.info?.version;
}

export function serverUrls(entity: Entity): string[] {
  const doc = parseDefinition(entity);
  return (doc?.servers ?? []).map((s: any) => s.url).filter(Boolean);
}
