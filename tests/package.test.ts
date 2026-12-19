import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url));
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
  type: string;
  types: string;
  exports: Record<string, { types?: string; import?: string }>;
  files: string[];
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
  scripts: Record<string, string>;
};

function listSources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    return entry.isDirectory() ? listSources(full) : entry.name.endsWith('.ts') ? [full] : [];
  });
}

describe('package exports', () => {
  it('publishes an ESM core entry and a separate three subpath with type declarations', () => {
    expect(pkg.type).toBe('module');
    expect(pkg.types).toBe('./dist/index.d.ts');
    expect(pkg.exports['.'].import).toBe('./dist/index.js');
    expect(pkg.exports['.'].types).toBe('./dist/index.d.ts');
    expect(pkg.exports['./three'].import).toBe('./dist/three/index.js');
    expect(pkg.exports['./three'].types).toBe('./dist/three/index.d.ts');
    expect(pkg.files).toEqual(expect.arrayContaining(['dist', 'README.md', 'docs']));
  });

  it('keeps three optional and the core free of runtime dependencies', () => {
    expect(pkg.dependencies).toBeUndefined();
    expect(pkg.peerDependencies?.three).toBeTruthy();
    expect(pkg.peerDependencies?.three).not.toBe('*');
    expect(pkg.peerDependenciesMeta?.three?.optional).toBe(true);
  });

  it('emits type declarations as part of the build script', () => {
    expect(pkg.scripts.build).toContain('vite build');
    expect(pkg.scripts.build).toContain('tsc -p tsconfig.build.json');
  });
});

describe('core entry has zero runtime dependencies', () => {
  it('never imports three from the core sources', () => {
    const files = listSources(join(root, 'src', 'core')).concat(join(root, 'src', 'index.ts'));
    const offenders = files.filter((file) => /from\s+['"]three(\/|['"])/.test(readFileSync(file, 'utf8')));
    expect(offenders.map((file) => relative(root, file))).toEqual([]);
  });
});
