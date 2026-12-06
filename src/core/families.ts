import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { paths } from './config.ts';
import { Family } from './schema.ts';
import { parseFamilyFile, stringifyFamilyFile } from './frontmatter.ts';
import { listRefs, slugify, updateRef } from './refStore.ts';

export type FamilyWithMembers = Family & { members: number[] };

export class FamilyNotFoundError extends Error {
  slug: string;
  constructor(slug: string) {
    super(`No family found for slug "${slug}"`);
    this.name = 'FamilyNotFoundError';
    this.slug = slug;
  }
}

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function familyFile(slug: string): string {
  return path.join(paths().families, `${slug}.md`);
}

function renderFamilyBody(family: Family): string {
  const lines = [`# ${family.name}`, '', family.idea, ''];
  lines.push('## Traits', '', ...family.traits.map(t => `- ${t}`), '');
  lines.push('## How to apply', '', ...family.how_to_apply.map(h => `- ${h}`), '');
  return lines.join('\n');
}

/** Validate, regenerate the body from the front matter, then write atomically. */
async function writeFamily(input: Family): Promise<Family> {
  const family = Family.parse(input);
  const text = stringifyFamilyFile(family, renderFamilyBody(family));
  const file = familyFile(family.slug);
  await fs.mkdir(paths().families, { recursive: true });
  const tmp = path.join(path.dirname(file), `.${family.slug}.${randomUUID()}.tmp`);
  try {
    await fs.writeFile(tmp, text, 'utf8');
    await fs.rename(tmp, file);
  } catch (error) {
    await fs.rm(tmp, { force: true });
    throw error;
  }
  return family;
}

async function slugTaken(slug: string): Promise<boolean> {
  try {
    await fs.access(familyFile(slug));
    return true;
  } catch {
    return false;
  }
}

/** Mutations are serialised in-process so two proposals can't pick the same slug. */
let mutationQueue: Promise<unknown> = Promise.resolve();

function serialised<T>(job: () => Promise<T>): Promise<T> {
  const run = mutationQueue.then(job);
  mutationQueue = run.catch(() => undefined);
  return run;
}

export async function readFamily(slug: string): Promise<Family> {
  if (!SLUG_PATTERN.test(slug)) throw new FamilyNotFoundError(slug);
  let text: string;
  try {
    text = await fs.readFile(familyFile(slug), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new FamilyNotFoundError(slug);
    throw error;
  }
  return parseFamilyFile(text).family;
}

/** Members are never stored: they are read off the refs' `family` field. Unreadable refs are ignored. */
async function memberIds(): Promise<Map<string, number[]>> {
  const { refs } = await listRefs();
  const bySlug = new Map<string, number[]>();
  for (const { fm } of refs) {
    if (!fm.family) continue;
    bySlug.set(fm.family, [...(bySlug.get(fm.family) ?? []), fm.id]);
  }
  for (const ids of bySlug.values()) ids.sort((a, b) => a - b);
  return bySlug;
}

export async function listFamilies(): Promise<FamilyWithMembers[]> {
  let names: string[];
  try {
    names = (await fs.readdir(paths().families)).filter(n => n.endsWith('.md') && !n.startsWith('.')).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const members = await memberIds();
  const families: FamilyWithMembers[] = [];
  for (const name of names) {
    try {
      const { family } = parseFamilyFile(await fs.readFile(path.join(paths().families, name), 'utf8'));
      families.push({ ...family, members: members.get(family.slug) ?? [] });
    } catch {
      // A hand-edited family file that no longer parses is skipped rather than breaking the list.
    }
  }
  return families;
}

export function proposeFamily(input: {
  name: string;
  idea: string;
  traits: string[];
  how_to_apply: string[];
}): Promise<Family> {
  return serialised(async () => {
    const base = slugify(input.name) || 'family';
    let slug = base;
    for (let n = 2; await slugTaken(slug); n++) slug = `${base}-${n}`;
    return writeFamily({
      slug,
      name: input.name.trim(),
      idea: input.idea,
      traits: input.traits,
      how_to_apply: input.how_to_apply,
      status: 'proposed',
      created: new Date().toISOString(),
    });
  });
}

export function updateFamily(
  slug: string,
  patch: Partial<Pick<Family, 'idea' | 'traits' | 'how_to_apply'>>,
): Promise<Family> {
  return serialised(async () => {
    const family = await readFamily(slug);
    const defined = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
    return writeFamily({ ...family, ...defined });
  });
}

export function acceptFamily(slug: string): Promise<Family> {
  return serialised(async () => writeFamily({ ...(await readFamily(slug)), status: 'accepted' }));
}

/** Point every member ref of `from` at `to`. Refs that fail to read are left alone. */
async function moveMembers(from: string, to: string): Promise<void> {
  const { refs } = await listRefs();
  for (const ref of refs) {
    if (ref.fm.family !== from) continue;
    await updateRef(ref.fm.id, fresh => {
      if (fresh.fm.family === from) fresh.fm.family = to;
    });
  }
}

export function renameFamily(slug: string, newName: string): Promise<Family> {
  return serialised(async () => {
    const family = await readFamily(slug);
    const name = newName.trim();
    const newSlug = slugify(name);
    if (!newSlug) throw new Error(`"${newName}" can't be turned into a family slug`);
    if (newSlug === slug) return writeFamily({ ...family, name });
    if (await slugTaken(newSlug)) throw new Error(`A family with the slug "${newSlug}" already exists`);
    const renamed = await writeFamily({ ...family, name, slug: newSlug });
    await moveMembers(slug, newSlug);
    await fs.rm(familyFile(slug), { force: true });
    return renamed;
  });
}

export function mergeFamilies(from: string, into: string): Promise<void> {
  return serialised(async () => {
    if (from === into) throw new Error('Cannot merge a family into itself');
    await readFamily(from);
    await readFamily(into);
    await moveMembers(from, into);
    await fs.rm(familyFile(from), { force: true });
  });
}
