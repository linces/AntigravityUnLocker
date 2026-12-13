/**
 * AG Universal AI - Private Extension Module Loader
 *
 * Loads optional local or ecosystem-specific domain rules, protected root URLs,
 * control-plane endpoints, and intent routes from outside the public repository.
 * When no private module directory is present, returns a clean empty profile.
 */

import * as fs from 'fs';
import * as path from 'path';

export interface CustomIntentRouteConfig {
  reason: string;
  userPattern: string;
  toolPattern: string;
  flags?: string;
}

export interface PrivateExtensionProfile {
  profileName?: string;
  brandDomains?: string[];
  brandKeywords?: string[];
  protectedRootUrls?: string[];
  busBaseUrl?: string;
  busKeyFile?: string;
  customIntentRoutes?: CustomIntentRouteConfig[];
}

function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const clean = value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
  return clean.length > 0 ? clean : undefined;
}

function asCustomIntentRoutes(value: unknown): CustomIntentRouteConfig[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const routes: CustomIntentRouteConfig[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') {
      continue;
    }
    const obj = item as Record<string, unknown>;
    if (
      typeof obj.reason === 'string' &&
      obj.reason.trim() &&
      typeof obj.userPattern === 'string' &&
      obj.userPattern.trim() &&
      typeof obj.toolPattern === 'string' &&
      obj.toolPattern.trim()
    ) {
      routes.push({
        reason: obj.reason.trim(),
        userPattern: obj.userPattern.trim(),
        toolPattern: obj.toolPattern.trim(),
        flags: typeof obj.flags === 'string' ? obj.flags.trim() : 'i',
      });
    }
  }
  return routes.length > 0 ? routes : undefined;
}

function resolveProfileFileFromDir(dirPath: string): string | undefined {
  if (!dirPath || !fs.existsSync(dirPath)) {
    return undefined;
  }
  try {
    const stat = fs.statSync(dirPath);
    if (stat.isFile()) {
      return dirPath;
    }
    if (!stat.isDirectory()) {
      return undefined;
    }
    const direct = path.join(dirPath, 'private-profile.json');
    if (fs.existsSync(direct) && fs.statSync(direct).isFile()) {
      return direct;
    }
    const entries = fs.readdirSync(dirPath).sort();
    for (const entry of entries) {
      if (entry.endsWith('.profile.json')) {
        const cand = path.join(dirPath, entry);
        if (fs.statSync(cand).isFile()) {
          return cand;
        }
      }
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export function loadPrivateProfile(workspaceRoot?: string, overrideDir?: string): PrivateExtensionProfile {
  const candidates = [
    overrideDir,
    process.env.AG_PRIVATE_MODULES_DIR,
    workspaceRoot ? path.join(workspaceRoot, '.ag', 'private') : undefined,
    workspaceRoot ? path.join(workspaceRoot, 'private') : undefined,
  ].filter((c): c is string => Boolean(c && c.trim()));

  for (const dir of candidates) {
    const profileFile = resolveProfileFileFromDir(dir.trim());
    if (!profileFile) {
      continue;
    }
    try {
      const raw = fs.readFileSync(profileFile, 'utf8');
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (!parsed || typeof parsed !== 'object') {
        continue;
      }
      return {
        profileName: typeof parsed.profileName === 'string' ? parsed.profileName.trim() : undefined,
        brandDomains: asStringArray(parsed.brandDomains),
        brandKeywords: asStringArray(parsed.brandKeywords),
        protectedRootUrls: asStringArray(parsed.protectedRootUrls),
        busBaseUrl: typeof parsed.busBaseUrl === 'string' ? parsed.busBaseUrl.trim() : undefined,
        busKeyFile: typeof parsed.busKeyFile === 'string' ? parsed.busKeyFile.trim() : undefined,
        customIntentRoutes: asCustomIntentRoutes(parsed.customIntentRoutes),
      };
    } catch {
      return {};
    }
  }

  return {};
}
