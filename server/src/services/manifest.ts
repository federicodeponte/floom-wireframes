import type {
  ActionSpec,
  InputSpec,
  InputType,
  NormalizedManifest,
  OutputSpec,
  OutputType,
} from '../types.js';

const VALID_RUNTIMES = ['python', 'node'] as const;
type Runtime = (typeof VALID_RUNTIMES)[number];

const INPUT_TYPES: InputType[] = [
  'text',
  'textarea',
  'url',
  'number',
  'enum',
  'boolean',
  'date',
  'file',
];

const OUTPUT_TYPES: OutputType[] = [
  'text',
  'json',
  'table',
  'number',
  'html',
  'markdown',
  'pdf',
  'image',
  'file',
];

export class ManifestError extends Error {
  field?: string;
  constructor(message: string, field?: string) {
    super(message);
    this.name = 'ManifestError';
    this.field = field;
  }
}

function assertObject(value: unknown, field: string): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ManifestError(`${field} must be an object`, field);
  }
}

function assertString(value: unknown, field: string): asserts value is string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new ManifestError(`${field} must be a non-empty string`, field);
  }
}

function assertStringArray(value: unknown, field: string): asserts value is string[] {
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) {
    throw new ManifestError(`${field} must be an array of strings`, field);
  }
}

function validateInput(raw: unknown, prefix: string): InputSpec {
  assertObject(raw, prefix);
  assertString(raw.name, `${prefix}.name`);
  assertString(raw.label, `${prefix}.label`);
  if (typeof raw.type !== 'string' || !INPUT_TYPES.includes(raw.type as InputType)) {
    throw new ManifestError(
      `${prefix}.type must be one of: ${INPUT_TYPES.join(', ')}`,
      `${prefix}.type`,
    );
  }
  const spec: InputSpec = {
    name: raw.name,
    label: raw.label,
    type: raw.type as InputType,
  };
  if (raw.required !== undefined) {
    if (typeof raw.required !== 'boolean') {
      throw new ManifestError(`${prefix}.required must be a boolean`, `${prefix}.required`);
    }
    spec.required = raw.required;
  }
  if (raw.default !== undefined) spec.default = raw.default;
  if (raw.placeholder !== undefined) {
    if (typeof raw.placeholder !== 'string') {
      throw new ManifestError(`${prefix}.placeholder must be a string`, `${prefix}.placeholder`);
    }
    spec.placeholder = raw.placeholder;
  }
  if (raw.description !== undefined) {
    if (typeof raw.description !== 'string') {
      throw new ManifestError(`${prefix}.description must be a string`, `${prefix}.description`);
    }
    spec.description = raw.description;
  }
  if (spec.type === 'enum') {
    if (!Array.isArray(raw.options) || raw.options.some((o) => typeof o !== 'string')) {
      throw new ManifestError(
        `${prefix}.options must be an array of strings for enum inputs`,
        `${prefix}.options`,
      );
    }
    spec.options = raw.options as string[];
  }
  if (spec.type === 'file') {
    if (raw.accept !== undefined) {
      if (typeof raw.accept !== 'string') {
        throw new ManifestError(`${prefix}.accept must be a string`, `${prefix}.accept`);
      }
      spec.accept = raw.accept;
    }
    if (raw.parse_to !== undefined) {
      if (raw.parse_to !== 'json' && raw.parse_to !== 'text') {
        throw new ManifestError(
          `${prefix}.parse_to must be "json" or "text"`,
          `${prefix}.parse_to`,
        );
      }
      spec.parse_to = raw.parse_to;
    }
  }
  return spec;
}

function validateOutput(raw: unknown, prefix: string): OutputSpec {
  assertObject(raw, prefix);
  assertString(raw.name, `${prefix}.name`);
  assertString(raw.label, `${prefix}.label`);
  if (typeof raw.type !== 'string' || !OUTPUT_TYPES.includes(raw.type as OutputType)) {
    throw new ManifestError(
      `${prefix}.type must be one of: ${OUTPUT_TYPES.join(', ')}`,
      `${prefix}.type`,
    );
  }
  const spec: OutputSpec = {
    name: raw.name,
    label: raw.label,
    type: raw.type as OutputType,
  };
  if (raw.description !== undefined) {
    if (typeof raw.description !== 'string') {
      throw new ManifestError(`${prefix}.description must be a string`, `${prefix}.description`);
    }
    spec.description = raw.description;
  }
  return spec;
}

function validateAction(raw: unknown, actionName: string): ActionSpec {
  assertObject(raw, `actions.${actionName}`);
  assertString(raw.label, `actions.${actionName}.label`);
  if (!Array.isArray(raw.inputs)) {
    throw new ManifestError(
      `actions.${actionName}.inputs must be an array`,
      `actions.${actionName}.inputs`,
    );
  }
  if (!Array.isArray(raw.outputs)) {
    throw new ManifestError(
      `actions.${actionName}.outputs must be an array`,
      `actions.${actionName}.outputs`,
    );
  }
  const action: ActionSpec = {
    label: raw.label,
    inputs: raw.inputs.map((input, i) =>
      validateInput(input, `actions.${actionName}.inputs[${i}]`),
    ),
    outputs: raw.outputs.map((output, i) =>
      validateOutput(output, `actions.${actionName}.outputs[${i}]`),
    ),
  };
  if (raw.description !== undefined) {
    if (typeof raw.description !== 'string') {
      throw new ManifestError(
        `actions.${actionName}.description must be a string`,
        `actions.${actionName}.description`,
      );
    }
    action.description = raw.description;
  }
  if (raw.feedback !== undefined) {
    if (typeof raw.feedback !== 'boolean') {
      throw new ManifestError(
        `actions.${actionName}.feedback must be a boolean`,
        `actions.${actionName}.feedback`,
      );
    }
    action.feedback = raw.feedback;
  }
  return action;
}

/**
 * Parse + validate a manifest. Accepts both v1.0 (single-action, flat shape)
 * and v2.0 (multi-action). Returns the normalized v2 shape.
 */
export function normalizeManifest(raw: unknown): NormalizedManifest {
  assertObject(raw, 'manifest');
  assertString(raw.name, 'name');
  assertString(raw.description, 'description');

  const version = raw.manifest_version;
  if (version !== '1.0' && version !== '2.0') {
    throw new ManifestError(
      `manifest_version must be "1.0" or "2.0", got ${JSON.stringify(version)}`,
      'manifest_version',
    );
  }

  // Runtime: default to 'python' for backwards compat.
  let runtime: Runtime = 'python';
  if (raw.runtime !== undefined) {
    if (typeof raw.runtime !== 'string' || !VALID_RUNTIMES.includes(raw.runtime as Runtime)) {
      throw new ManifestError(
        `runtime must be one of: ${VALID_RUNTIMES.join(', ')}`,
        'runtime',
      );
    }
    runtime = raw.runtime as Runtime;
  }

  const python_dependencies: string[] = [];
  if (raw.python_dependencies !== undefined) {
    if (runtime !== 'python') {
      throw new ManifestError(
        'python_dependencies can only be used with runtime "python"',
        'python_dependencies',
      );
    }
    assertStringArray(raw.python_dependencies, 'python_dependencies');
    python_dependencies.push(...raw.python_dependencies);
  }

  const node_dependencies: Record<string, string> = {};
  if (raw.node_dependencies !== undefined) {
    assertObject(raw.node_dependencies, 'node_dependencies');
    const nodeDepsObj = raw.node_dependencies as Record<string, unknown>;
    // Empty node_dependencies on a non-node runtime is harmless (older
    // manifests always emit {} regardless of runtime). Only reject a
    // mismatch if the caller actually populated deps.
    if (runtime !== 'node' && Object.keys(nodeDepsObj).length > 0) {
      throw new ManifestError(
        'node_dependencies can only be used with runtime "node"',
        'node_dependencies',
      );
    }
    for (const [pkg, ver] of Object.entries(nodeDepsObj)) {
      if (typeof ver !== 'string') {
        throw new ManifestError(
          `node_dependencies.${pkg} must be a version string`,
          `node_dependencies.${pkg}`,
        );
      }
      node_dependencies[pkg] = ver;
    }
  }

  const secrets_needed: string[] = [];
  if (raw.secrets_needed !== undefined) {
    assertStringArray(raw.secrets_needed, 'secrets_needed');
    secrets_needed.push(...raw.secrets_needed);
  }

  let actions: Record<string, ActionSpec>;

  if (version === '1.0') {
    // Flat shape: treat as a single "run" action.
    if (!Array.isArray(raw.inputs)) {
      throw new ManifestError('inputs must be an array (v1.0)', 'inputs');
    }
    if (!Array.isArray(raw.outputs)) {
      throw new ManifestError('outputs must be an array (v1.0)', 'outputs');
    }
    actions = {
      run: {
        label: 'Run',
        inputs: raw.inputs.map((input, i) => validateInput(input, `inputs[${i}]`)),
        outputs: raw.outputs.map((output, i) => validateOutput(output, `outputs[${i}]`)),
      },
    };
  } else {
    assertObject(raw.actions, 'actions');
    const rawActions = raw.actions as Record<string, unknown>;
    const names = Object.keys(rawActions);
    if (names.length === 0) {
      throw new ManifestError('actions must contain at least one action', 'actions');
    }
    actions = {};
    for (const name of names) {
      if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) {
        throw new ManifestError(
          `action name "${name}" must be a valid identifier (letters, digits, underscores)`,
          `actions.${name}`,
        );
      }
      actions[name] = validateAction(rawActions[name], name);
    }
  }

  let knowledge_enabled: boolean | undefined;
  if (raw.knowledge_enabled !== undefined) {
    if (typeof raw.knowledge_enabled !== 'boolean') {
      throw new ManifestError(
        'knowledge_enabled must be a boolean',
        'knowledge_enabled',
      );
    }
    knowledge_enabled = raw.knowledge_enabled;
  }

  return {
    name: raw.name,
    description: raw.description,
    actions,
    runtime,
    python_dependencies,
    node_dependencies,
    secrets_needed,
    manifest_version: version as '1.0' | '2.0',
    ...(knowledge_enabled !== undefined && { knowledge_enabled }),
  };
}

/**
 * Validate inputs for a specific action against its schema.
 * Returns a cleaned inputs object (required fields enforced, unknown fields
 * dropped, types coerced where cheap).
 */
export function validateInputs(
  action: ActionSpec,
  rawInputs: Record<string, unknown>,
): Record<string, unknown> {
  const cleaned: Record<string, unknown> = {};
  for (const spec of action.inputs) {
    const value = rawInputs[spec.name];
    if (value === undefined || value === null || value === '') {
      if (spec.required) {
        throw new ManifestError(`Missing required input: ${spec.name}`, spec.name);
      }
      if (spec.default !== undefined) cleaned[spec.name] = spec.default;
      continue;
    }
    // Cheap type coercion for number/boolean coming from JSON forms.
    if (spec.type === 'number') {
      const n = typeof value === 'number' ? value : Number(value);
      if (Number.isNaN(n)) {
        throw new ManifestError(`Input ${spec.name} must be a number`, spec.name);
      }
      cleaned[spec.name] = n;
    } else if (spec.type === 'boolean') {
      cleaned[spec.name] = Boolean(value);
    } else if (spec.type === 'enum') {
      if (typeof value !== 'string' || !spec.options?.includes(value)) {
        throw new ManifestError(
          `Input ${spec.name} must be one of: ${spec.options?.join(', ')}`,
          spec.name,
        );
      }
      cleaned[spec.name] = value;
    } else {
      cleaned[spec.name] = value;
    }
  }
  return cleaned;
}
