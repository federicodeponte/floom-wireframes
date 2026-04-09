import { describe, it, expect } from 'vitest';
import {
  normalizeManifest,
  validateInputs,
  ManifestError,
} from '../src/services/manifest.js';
import type { ActionSpec } from '../src/types.js';

describe('normalizeManifest - v1.0', () => {
  it('accepts all 8 input types', () => {
    const types = [
      'text',
      'textarea',
      'url',
      'file',
      'number',
      'enum',
      'boolean',
      'date',
    ] as const;

    for (const type of types) {
      const raw: any = {
        name: 'test',
        description: 'test',
        inputs: [{ name: 'x', label: 'X', type, ...(type === 'enum' ? { options: ['a'] } : {}) }],
        outputs: [],
        manifest_version: '1.0',
      };
      const normalized = normalizeManifest(raw);
      expect(normalized.actions.run.inputs[0].type).toBe(type);
    }
  });

  it('accepts all 9 output types', () => {
    const types = [
      'text',
      'json',
      'table',
      'number',
      'html',
      'markdown',
      'pdf',
      'image',
      'file',
    ] as const;
    for (const type of types) {
      const raw = {
        name: 'test',
        description: 'test',
        inputs: [],
        outputs: [{ name: 'y', label: 'Y', type }],
        manifest_version: '1.0',
      };
      const normalized = normalizeManifest(raw);
      expect(normalized.actions.run.outputs[0].type).toBe(type);
    }
  });

  it('normalizes v1.0 flat inputs/outputs into a single `run` action', () => {
    const raw = {
      name: 'hello',
      description: 'Says hi',
      inputs: [{ name: 'name', label: 'Name', type: 'text', required: true }],
      outputs: [{ name: 'greeting', label: 'Greeting', type: 'text' }],
      manifest_version: '1.0',
    };
    const normalized = normalizeManifest(raw);
    expect(Object.keys(normalized.actions)).toEqual(['run']);
    expect(normalized.actions.run.label).toBe('Run');
    expect(normalized.actions.run.inputs).toHaveLength(1);
    expect(normalized.actions.run.outputs).toHaveLength(1);
    expect(normalized.manifest_version).toBe('1.0');
  });

  it('rejects unknown input type', () => {
    const raw: any = {
      name: 'test',
      description: 'test',
      inputs: [{ name: 'x', label: 'X', type: 'bolean' }],
      outputs: [],
      manifest_version: '1.0',
    };
    expect(() => normalizeManifest(raw)).toThrow(ManifestError);
  });

  it('requires enum options', () => {
    const raw: any = {
      name: 'test',
      description: 'test',
      inputs: [{ name: 'x', label: 'X', type: 'enum' }],
      outputs: [],
      manifest_version: '1.0',
    };
    expect(() => normalizeManifest(raw)).toThrow(/options/);
  });
});

describe('normalizeManifest - v2.0 (multi-action)', () => {
  it('accepts multi-action manifests', () => {
    const raw = {
      name: 'OpenBlog',
      description: 'AI blog generation',
      actions: {
        generate: {
          label: 'Generate',
          description: 'Generate articles',
          inputs: [{ name: 'url', label: 'URL', type: 'url', required: true }],
          outputs: [{ name: 'articles', label: 'Articles', type: 'json' }],
        },
        refresh: {
          label: 'Refresh',
          inputs: [{ name: 'id', label: 'ID', type: 'text', required: true }],
          outputs: [{ name: 'article', label: 'Article', type: 'json' }],
        },
      },
      python_dependencies: ['google-genai>=1.0'],
      secrets_needed: ['GEMINI_API_KEY'],
      manifest_version: '2.0',
    };
    const normalized = normalizeManifest(raw);
    expect(Object.keys(normalized.actions)).toEqual(['generate', 'refresh']);
    expect(normalized.actions.generate.label).toBe('Generate');
    expect(normalized.actions.refresh.inputs[0].name).toBe('id');
    expect(normalized.python_dependencies).toContain('google-genai>=1.0');
    expect(normalized.secrets_needed).toContain('GEMINI_API_KEY');
  });

  it('rejects v2.0 with no actions', () => {
    const raw: any = {
      name: 'x',
      description: 'x',
      actions: {},
      manifest_version: '2.0',
    };
    expect(() => normalizeManifest(raw)).toThrow(/at least one/);
  });

  it('rejects invalid python identifiers as action names', () => {
    const raw: any = {
      name: 'x',
      description: 'x',
      actions: {
        'not-valid': {
          label: 'Nope',
          inputs: [],
          outputs: [],
        },
      },
      manifest_version: '2.0',
    };
    expect(() => normalizeManifest(raw)).toThrow(/Python identifier/);
  });

  it('rejects unknown manifest_version', () => {
    const raw: any = {
      name: 'x',
      description: 'x',
      manifest_version: '3.0',
      inputs: [],
      outputs: [],
    };
    expect(() => normalizeManifest(raw)).toThrow(/manifest_version/);
  });
});

describe('validateInputs', () => {
  const action: ActionSpec = {
    label: 'Run',
    inputs: [
      { name: 'name', label: 'Name', type: 'text', required: true },
      { name: 'count', label: 'Count', type: 'number', default: 10 },
      { name: 'active', label: 'Active', type: 'boolean' },
      { name: 'mode', label: 'Mode', type: 'enum', options: ['fast', 'slow'] },
    ],
    outputs: [],
  };

  it('enforces required fields', () => {
    expect(() => validateInputs(action, {})).toThrow(/Missing required/);
  });

  it('applies defaults for optional missing fields', () => {
    const cleaned = validateInputs(action, { name: 'x' });
    expect(cleaned.name).toBe('x');
    expect(cleaned.count).toBe(10);
  });

  it('coerces string numbers to number', () => {
    const cleaned = validateInputs(action, { name: 'x', count: '42' });
    expect(cleaned.count).toBe(42);
  });

  it('rejects invalid enum values', () => {
    expect(() =>
      validateInputs(action, { name: 'x', mode: 'nope' }),
    ).toThrow(/one of/);
  });

  it('coerces truthy for boolean', () => {
    expect(validateInputs(action, { name: 'x', active: 'yes' }).active).toBe(true);
    expect(validateInputs(action, { name: 'x', active: true }).active).toBe(true);
  });
});
