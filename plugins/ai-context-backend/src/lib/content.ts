import { LoggerService, UrlReaderService } from '@backstage/backend-plugin-api';
import { Entity } from '@backstage/catalog-model';
import { InputError } from '@backstage/errors';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { ANNOTATIONS } from './graph';

export type BundleFile = { path: string; content: string };
export type Bundle = { version: string; files: BundleFile[]; source: string };

const MAX_FILES = 50;
const MAX_BYTES = 512 * 1024;
const TTL_MS = 30_000;
/** The entity descriptor lives next to the content; it is not part of what gets installed. */
const EXCLUDE = new Set(['catalog-info.yaml']);

/**
 * Reads the content behind an AiResource. The entity itself only carries
 * metadata; the skill/rule/hook files live where `backstage.io/source-location`
 * points (normally a folder in a git repo). The version is a content hash, so
 * any change merged to the source repo is picked up by the sync hook.
 */
export class AiResourceContentReader {
  private readonly cache = new Map<string, { at: number; bundle: Bundle }>();

  constructor(
    private readonly reader: UrlReaderService,
    private readonly logger: LoggerService,
  ) {}

  async read(entity: Entity): Promise<Bundle> {
    const annotations = entity.metadata.annotations ?? {};
    const managedBy = annotations['backstage.io/managed-by-location'] ?? '';
    // file: locations (offline mode) get no source-location; use the descriptor's folder
    const raw =
      annotations[ANNOTATIONS.sourceLocation] ??
      (managedBy.startsWith('file:') ? `file:${path.dirname(managedBy.slice(5))}` : undefined);
    if (!raw) {
      throw new InputError(
        `${entity.metadata.name} has no ${ANNOTATIONS.sourceLocation} annotation`,
      );
    }
    const cached = this.cache.get(raw);
    if (cached && Date.now() - cached.at < TTL_MS) return cached.bundle;

    const bundle = raw.startsWith('file:')
      ? await this.readLocal(raw.slice('file:'.length))
      : await this.readRemote(raw.replace(/^url:/, ''));
    this.cache.set(raw, { at: Date.now(), bundle });
    return bundle;
  }

  private async readRemote(url: string): Promise<Bundle> {
    const tree = await this.reader.readTree(url);
    const files: BundleFile[] = [];
    let bytes = 0;
    for (const file of await tree.files()) {
      if (files.length >= MAX_FILES) break;
      if (EXCLUDE.has(file.path)) continue;
      const buf = await file.content();
      bytes += buf.length;
      if (bytes > MAX_BYTES) break;
      files.push({ path: file.path, content: buf.toString('utf8') });
    }
    return finalize(files, url);
  }

  private async readLocal(dir: string): Promise<Bundle> {
    const files: BundleFile[] = [];
    const walk = async (current: string) => {
      for (const dirent of await fs.readdir(current, { withFileTypes: true })) {
        const full = path.join(current, dirent.name);
        if (dirent.isDirectory()) await walk(full);
        else if (files.length < MAX_FILES && !(current === dir && EXCLUDE.has(dirent.name))) {
          files.push({
            path: path.relative(dir, full).split(path.sep).join('/'),
            content: await fs.readFile(full, 'utf8'),
          });
        }
      }
    };
    try {
      await walk(dir);
    } catch (e) {
      this.logger.warn(`Could not read local AI resource at ${dir}: ${e}`);
      throw new InputError(`Could not read AI resource content at ${dir}`);
    }
    return finalize(files, `file:${dir}`);
  }
}

function finalize(files: BundleFile[], source: string): Bundle {
  files.sort((a, b) => a.path.localeCompare(b.path));
  const hash = createHash('sha256');
  for (const f of files) {
    hash.update(f.path).update('\0').update(f.content).update('\0');
  }
  return { version: hash.digest('hex').slice(0, 12), files, source };
}
