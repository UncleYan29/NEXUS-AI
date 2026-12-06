import path from 'path';

const TRUSTED_MODEL_HOSTS = ['huggingface.co', 'hf.co', 'civitai.com', 'civitai.red'];

const BLOCKED_SPAWN_ENV_KEYS = new Set([
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'DYLD_INSERT_LIBRARIES',
  'NODE_OPTIONS',
  'ELECTRON_RUN_AS_NODE',
]);

export function assertNonEmptyString(value: unknown, fieldName: string, maxLen = 4096): string {
  if (typeof value !== 'string') {
    throw new Error(`Invalid IPC payload: "${fieldName}" must be a string.`);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error(`Invalid IPC payload: "${fieldName}" cannot be empty.`);
  }
  if (trimmed.length > maxLen) {
    throw new Error(`Invalid IPC payload: "${fieldName}" exceeds maximum length (${maxLen}).`);
  }
  return trimmed;
}

export function isPathWithinBase(targetPath: string, baseDir: string): boolean {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(targetPath);
  return resolvedTarget.startsWith(resolvedBase + path.sep);
}

export function validateTrustedModelUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid model download/catalog URL.');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Trusted model URLs must use HTTPS.');
  }
  const host = parsed.hostname.toLowerCase();
  const allowed = TRUSTED_MODEL_HOSTS.some(
    (domain) => host === domain || host.endsWith(`.${domain}`),
  );
  if (!allowed) {
    throw new Error(`Host "${host}" is outside the trusted Hugging Face / Civitai allowlist.`);
  }
  return parsed;
}

export function validateMcpEndpointUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid MCP endpoint URL.');
  }
  const host = parsed.hostname.toLowerCase();
  if (host === '169.254.169.254' || host === 'metadata.google.internal') {
    throw new Error('Blocked restricted metadata endpoint.');
  }
  const isLocalOrLan =
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host.startsWith('192.168.') ||
    host.startsWith('10.');

  if (parsed.protocol === 'https:') return parsed;
  if (parsed.protocol === 'http:' && isLocalOrLan) return parsed;

  throw new Error('Remote MCP endpoints must use HTTPS (or http://localhost / local LAN).');
}

export function validateExternalOpenUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'https:') return true;
    const host = parsed.hostname.toLowerCase();
    return parsed.protocol === 'http:' && (host === 'localhost' || host === '127.0.0.1');
  } catch {
    return false;
  }
}

export function sanitizeStringMap(raw: unknown, blockUnsafeEnv = false): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v !== 'string') continue;
    const cleanKey = k.trim();
    if (!cleanKey) continue;
    if (blockUnsafeEnv && BLOCKED_SPAWN_ENV_KEYS.has(cleanKey.toUpperCase())) continue;
    out[cleanKey] = v;
  }
  return out;
}
