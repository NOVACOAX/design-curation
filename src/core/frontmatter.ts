import matter from 'gray-matter';
import YAML from 'yaml';
import { Family, RefFrontMatter } from './schema.ts';

const options = {
  engines: {
    yaml: {
      parse: (input: string): object => YAML.parse(input) ?? {},
      stringify: (data: object): string => YAML.stringify(data, { lineWidth: 0 }),
    },
  },
};

/** Turn a parse or zod failure into one readable line. */
export function describeError(error: unknown): string {
  if (error && typeof error === 'object' && 'issues' in error && Array.isArray(error.issues)) {
    return error.issues
      .map((issue: { path?: PropertyKey[]; message: string }) =>
        `${(issue.path ?? []).map(String).join('.') || '(root)'}: ${issue.message}`)
      .join('; ');
  }
  return error instanceof Error ? error.message : String(error);
}

/** Parse the text of a ref.md. Throws if the YAML is broken or the front matter fails the schema. */
export function parseRefFile(text: string): { fm: RefFrontMatter; body: string } {
  const parsed = matter(text, options);
  return { fm: RefFrontMatter.parse(parsed.data), body: parsed.content };
}

/** Validate the front matter and serialise it with the given body. */
export function stringifyRefFile(fm: RefFrontMatter, body: string): string {
  const valid = RefFrontMatter.parse(fm);
  return matter.stringify(body, valid, options);
}

/** Parse the text of a family file. Throws if the YAML is broken or the front matter fails the schema. */
export function parseFamilyFile(text: string): { family: Family; body: string } {
  const parsed = matter(text, options);
  return { family: Family.parse(parsed.data), body: parsed.content };
}

/** Validate the family and serialise it with the given body. */
export function stringifyFamilyFile(family: Family, body: string): string {
  return matter.stringify(body, Family.parse(family), options);
}
