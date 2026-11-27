// Lightweight mock for VS Code API in headless Node unit tests
import path from 'path';

export const ConfigurationTarget = {
  Global: 1,
  Workspace: 2,
  WorkspaceFolder: 3,
};

export const ProgressLocation = {
  SourceControl: 1,
  Window: 10,
  Notification: 15,
};

const mockConfigStore: Record<string, any> = {};
export function resetMockConfig(): void {
  for (const key of Object.keys(mockConfigStore)) {
    delete mockConfigStore[key];
  }
}

export const mockFileStore = new Map<string, string>();
export const mockDirStore = new Set<string>();

export function clearMockFs(): void {
  mockFileStore.clear();
  mockDirStore.clear();
}

export function setMockFile(filePath: string, content: string): void {
  const norm = filePath.replace(/\\/g, '/');
  mockFileStore.set(norm, content);
}

export function getMockFile(filePath: string): string | undefined {
  const norm = filePath.replace(/\\/g, '/');
  return mockFileStore.get(norm);
}

function makeUri(filePath: string, scheme = 'file') {
  const norm = path.posix.normalize(filePath.replace(/\\/g, '/'));
  return {
    fsPath: norm,
    path: norm,
    scheme,
    toString: () => `${scheme}://${norm}`,
    with: (change: any) =>
      makeUri(change.path || norm, change.scheme || scheme),
  };
}

const DEFAULT_WORKSPACE_FOLDERS = [
  {
    uri: makeUri('/mock/workspace'),
    name: 'workspace',
    index: 0,
  },
];

let activeWorkspaceFolders = [...DEFAULT_WORKSPACE_FOLDERS];

export function setMockWorkspaceFolders(
  folders: Array<{ name: string; path: string; index?: number }>
): void {
  activeWorkspaceFolders = folders.map((f, idx) => ({
    uri: makeUri(f.path),
    name: f.name,
    index: f.index ?? idx,
  }));
}

export function resetMockWorkspaceFolders(): void {
  activeWorkspaceFolders = [...DEFAULT_WORKSPACE_FOLDERS];
}

const mockCommandHandlers = new Map<string, (...args: any[]) => any>();

export function setMockCommandHandler(
  command: string,
  handler: (...args: any[]) => any
): void {
  mockCommandHandlers.set(command, handler);
}

export function resetMockCommands(): void {
  mockCommandHandlers.clear();
}

export const Position = class {
  constructor(public line: number, public character: number) {}
};

export const Range = class {
  constructor(public start: any, public end: any) {}
};

export const Location = class {
  constructor(public uri: any, public range: any) {}
};

export const SymbolKind = {
  File: 0,
  Module: 1,
  Namespace: 2,
  Package: 3,
  Class: 4,
  Method: 5,
  Property: 6,
  Field: 7,
  Constructor: 8,
  Enum: 9,
  Interface: 10,
  Function: 11,
  Variable: 12,
  Constant: 13,
  String: 14,
  Number: 15,
  Boolean: 16,
  Array: 17,
  Object: 18,
  Key: 19,
  Null: 20,
  EnumMember: 21,
  Struct: 22,
  Event: 23,
  Operator: 24,
  TypeParameter: 25,
};

export const FileType = {
  Unknown: 0,
  File: 1,
  Directory: 2,
  SymbolicLink: 64,
};

export const DiagnosticSeverity = {
  Error: 0,
  Warning: 1,
  Information: 2,
  Hint: 3,
};

export const CodeActionKind = {
  QuickFix: 'quickfix',
  Refactor: 'refactor',
};

export const CodeAction = class {
  public diagnostics?: any[];
  public isPreferred?: boolean;
  public command?: any;
  constructor(public title: string, public kind?: string) {}
};

export const languages = {
  getDiagnostics: () => [],
  registerCodeActionsProvider: () => ({ dispose: () => {} }),
};

export const commands = {
  registerCommand: () => ({ dispose: () => {} }),
  executeCommand: async (command: string, ...args: any[]) => {
    const handler = mockCommandHandlers.get(command);
    if (handler) {
      return await handler(...args);
    }
    return undefined;
  },
};

function splitGlobs(raw: string): string[] {
  const result: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of raw) {
    if (ch === '{') {
      depth++;
      current += ch;
    } else if (ch === '}') {
      depth = Math.max(0, depth - 1);
      current += ch;
    } else if (ch === ',' && depth === 0) {
      if (current.trim()) {
        result.push(current.trim());
      }
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) {
    result.push(current.trim());
  }
  return result;
}

function expandBraces(pattern: string): string[] {
  const trimmed = pattern.trim();
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    return splitGlobs(trimmed.slice(1, -1));
  }
  return [trimmed];
}

function globToRegex(glob: string): RegExp {
  let pat = glob.replace(/\\/g, '/').trim();
  if (pat.startsWith('./')) {
    pat = pat.slice(2);
  }
  let re = '^';
  let i = 0;
  while (i < pat.length) {
    const ch = pat[i];
    if (ch === '*') {
      if (pat[i + 1] === '*') {
        if (pat[i + 2] === '/') {
          re += '(?:.*/)?';
          i += 3;
        } else {
          re += '.*';
          i += 2;
        }
      } else {
        re += '[^/]*';
        i++;
      }
    } else if (ch === '?') {
      re += '[^/]';
      i++;
    } else if (ch === '{') {
      const close = pat.indexOf('}', i);
      if (close !== -1) {
        const inner = pat
          .slice(i + 1, close)
          .split(',')
          .map((s) => s.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
          .join('|');
        re += `(?:${inner})`;
        i = close + 1;
      } else {
        re += '\\{';
        i++;
      }
    } else if ('+^$.()|[]\\'.includes(ch)) {
      re += '\\' + ch;
      i++;
    } else {
      re += ch;
      i++;
    }
  }
  re += '$';
  return new RegExp(re);
}

function matchesGlobSpec(relPath: string, spec: string): boolean {
  const candidates = expandBraces(spec).flatMap(splitGlobs);
  return candidates.some((g) => globToRegex(g).test(relPath));
}

export const workspace = {
  getConfiguration: (section?: string) => ({
    get: (key: string, defaultValue?: any) => {
      const fullKey = section ? `${section}.${key}` : key;
      return mockConfigStore[fullKey] !== undefined ? mockConfigStore[fullKey] : defaultValue;
    },
    update: async (key: string, value: any) => {
      const fullKey = section ? `${section}.${key}` : key;
      mockConfigStore[fullKey] = value;
    },
  }),
  onDidChangeConfiguration: () => ({ dispose: () => {} }),
  get workspaceFolders() {
    return activeWorkspaceFolders;
  },
  asRelativePath: (p: any, includeWorkspaceFolder?: boolean) => {
    const raw = (typeof p === 'string' ? p : p?.fsPath || p?.path || String(p))
      .replace(/^file:\/\//, '')
      .replace(/\\/g, '/');

    for (const folder of activeWorkspaceFolders) {
      const root = folder.uri.fsPath.replace(/\\/g, '/').replace(/\/$/, '');
      if (raw === root) {
        return folder.name;
      }
      if (raw.startsWith(root + '/')) {
        const rel = raw.slice(root.length + 1);
        if (includeWorkspaceFolder || activeWorkspaceFolders.length > 1) {
          return `${folder.name}/${rel}`;
        }
        return rel;
      }
    }
    return raw.replace(/^\/mock\/workspace\//, '');
  },
  findFiles: async (include?: any, exclude?: any, maxResults?: number) => {
    let baseRoot: string | undefined;
    let includePattern = '**/*';

    if (typeof include === 'string') {
      includePattern = include || '**/*';
    } else if (include && typeof include === 'object') {
      includePattern = include.pattern || '**/*';
      baseRoot = (include.base?.fsPath || include.base?.path || include.baseUri?.fsPath || '')
        .replace(/\\/g, '/')
        .replace(/\/$/, '');
    }

    const excludeSpec = typeof exclude === 'string' ? exclude : undefined;
    const limit = typeof maxResults === 'number' && maxResults > 0 ? maxResults : Infinity;
    const matched: any[] = [];

    for (const k of mockFileStore.keys()) {
      if (matched.length >= limit) {
        break;
      }
      let rel = k;
      if (baseRoot) {
        if (!k.startsWith(baseRoot + '/')) {
          continue;
        }
        rel = k.slice(baseRoot.length + 1);
      } else {
        for (const folder of activeWorkspaceFolders) {
          const root = folder.uri.fsPath.replace(/\\/g, '/').replace(/\/$/, '');
          if (k.startsWith(root + '/')) {
            rel = k.slice(root.length + 1);
            break;
          }
        }
      }

      if (includePattern !== '**/*' && !matchesGlobSpec(rel, includePattern)) {
        continue;
      }
      if (excludeSpec && matchesGlobSpec(rel, excludeSpec)) {
        continue;
      }

      matched.push(makeUri(k));
    }

    return matched;
  },
  registerTextDocumentContentProvider: () => ({ dispose: () => {} }),
  fs: {
    writeFile: async (uri: any, data: Uint8Array) => {
      const norm = (uri.fsPath || uri.path || String(uri)).replace(/\\/g, '/');
      mockFileStore.set(norm, new TextDecoder().decode(data));
    },
    readFile: async (uri: any) => {
      const norm = (uri.fsPath || uri.path || String(uri)).replace(/\\/g, '/');
      const content = mockFileStore.get(norm);
      if (content === undefined) {
        throw new Error(`File not found: ${norm}`);
      }
      return new TextEncoder().encode(content);
    },
    createDirectory: async (uri: any) => {
      const norm = (uri.fsPath || uri.path || String(uri)).replace(/\\/g, '/').replace(/\/$/, '');
      mockDirStore.add(norm);
    },
    stat: async (uri: any) => {
      const norm = (uri.fsPath || uri.path || String(uri)).replace(/\\/g, '/').replace(/\/$/, '');
      if (mockFileStore.has(norm)) {
        return {
          type: FileType.File,
          size: (mockFileStore.get(norm) || '').length,
          ctime: 1000,
          mtime: 1000,
        };
      }
      if (mockDirStore.has(norm)) {
        return { type: FileType.Directory, size: 0, ctime: 1000, mtime: 1000 };
      }
      const prefix = norm + '/';
      for (const k of mockFileStore.keys()) {
        if (k.startsWith(prefix)) {
          return { type: FileType.Directory, size: 0, ctime: 1000, mtime: 1000 };
        }
      }
      for (const d of mockDirStore.values()) {
        if (d.startsWith(prefix)) {
          return { type: FileType.Directory, size: 0, ctime: 1000, mtime: 1000 };
        }
      }
      throw new Error(`File not found: ${norm}`);
    },
    readDirectory: async (uri: any) => {
      const norm = (uri.fsPath || uri.path || String(uri)).replace(/\\/g, '/').replace(/\/$/, '');
      const prefix = norm + '/';
      const entries = new Map<string, number>();
      for (const k of mockFileStore.keys()) {
        if (k.startsWith(prefix)) {
          const rest = k.slice(prefix.length);
          const slashIdx = rest.indexOf('/');
          if (slashIdx === -1) {
            entries.set(rest, FileType.File);
          } else {
            entries.set(rest.slice(0, slashIdx), FileType.Directory);
          }
        }
      }
      for (const d of mockDirStore.values()) {
        if (d.startsWith(prefix)) {
          const rest = d.slice(prefix.length);
          const firstSeg = rest.split('/')[0];
          if (firstSeg && !entries.has(firstSeg)) {
            entries.set(firstSeg, FileType.Directory);
          }
        }
      }
      return Array.from(entries.entries()) as [string, number][];
    },
    rename: async (oldUri: any, newUri: any, options?: { overwrite?: boolean }) => {
      const oldNorm = (oldUri.fsPath || oldUri.path || String(oldUri)).replace(/\\/g, '/').replace(/\/$/, '');
      const newNorm = (newUri.fsPath || newUri.path || String(newUri)).replace(/\\/g, '/').replace(/\/$/, '');
      const overwrite = Boolean(options?.overwrite);

      if (mockFileStore.has(oldNorm)) {
        if (!overwrite && mockFileStore.has(newNorm)) {
          throw new Error(`Target already exists: ${newNorm}`);
        }
        const val = mockFileStore.get(oldNorm)!;
        mockFileStore.set(newNorm, val);
        mockFileStore.delete(oldNorm);
        return;
      }

      const oldPrefix = oldNorm + '/';
      const matchingFiles = Array.from(mockFileStore.keys()).filter((k) => k.startsWith(oldPrefix));
      const hasDir = mockDirStore.has(oldNorm) || matchingFiles.length > 0;
      if (!hasDir) {
        throw new Error(`Source not found: ${oldNorm}`);
      }

      for (const k of matchingFiles) {
        const dstKey = `${newNorm}/${k.slice(oldPrefix.length)}`;
        mockFileStore.set(dstKey, mockFileStore.get(k)!);
        mockFileStore.delete(k);
      }
      mockDirStore.delete(oldNorm);
      mockDirStore.add(newNorm);
    },
    copy: async (sourceUri: any, targetUri: any, options?: { overwrite?: boolean }) => {
      const srcNorm = (sourceUri.fsPath || sourceUri.path || String(sourceUri)).replace(/\\/g, '/').replace(/\/$/, '');
      const dstNorm = (targetUri.fsPath || targetUri.path || String(targetUri)).replace(/\\/g, '/').replace(/\/$/, '');
      const overwrite = Boolean(options?.overwrite);

      if (mockFileStore.has(srcNorm)) {
        if (!overwrite && mockFileStore.has(dstNorm)) {
          throw new Error(`Target already exists: ${dstNorm}`);
        }
        mockFileStore.set(dstNorm, mockFileStore.get(srcNorm)!);
        return;
      }

      const srcPrefix = srcNorm + '/';
      const matchingFiles = Array.from(mockFileStore.keys()).filter((k) => k.startsWith(srcPrefix));
      if (!mockDirStore.has(srcNorm) && matchingFiles.length === 0) {
        throw new Error(`Source not found: ${srcNorm}`);
      }
      mockDirStore.add(dstNorm);
      for (const k of matchingFiles) {
        mockFileStore.set(`${dstNorm}/${k.slice(srcPrefix.length)}`, mockFileStore.get(k)!);
      }
    },
    delete: async (uri: any, options?: { recursive?: boolean; useTrash?: boolean }) => {
      const norm = (uri.fsPath || uri.path || String(uri)).replace(/\\/g, '/').replace(/\/$/, '');
      if (mockFileStore.has(norm)) {
        mockFileStore.delete(norm);
        return;
      }

      let found = false;
      const prefix = norm + '/';
      if (mockDirStore.has(norm)) {
        found = true;
        if (options?.recursive) {
          mockDirStore.delete(norm);
        }
      }
      for (const k of Array.from(mockFileStore.keys())) {
        if (k.startsWith(prefix)) {
          if (!options?.recursive) {
            throw new Error(`Directory not empty: ${norm}`);
          }
          mockFileStore.delete(k);
          found = true;
        }
      }
      for (const d of Array.from(mockDirStore.values())) {
        if (d.startsWith(prefix)) {
          mockDirStore.delete(d);
          found = true;
        }
      }
      if (!found) {
        throw new Error(`File not found: ${norm}`);
      }
      mockDirStore.delete(norm);
    },
  },
  createFileSystemWatcher: () => ({
    onDidCreate: () => ({ dispose: () => {} }),
    onDidChange: () => ({ dispose: () => {} }),
    onDidDelete: () => ({ dispose: () => {} }),
    dispose: () => {},
  }),
  RelativePattern: class {
    constructor(public base: any, public pattern: string) {}
  },
  openTextDocument: async (uri: any) => {
    const norm = (uri.fsPath || uri.path || String(uri)).replace(/\\/g, '/');
    if (!mockFileStore.has(norm)) {
      throw new Error(`File not found: ${norm}`);
    }
    const text = mockFileStore.get(norm) ?? '';
    const lines = text.split('\n');
    return {
      getText: (range?: any) => {
        if (!range) {
          return text;
        }
        const s = range.start?.line ?? 0;
        const e = range.end?.line ?? lines.length - 1;
        return lines.slice(s, e + 1).join('\n');
      },
      lineCount: lines.length,
      languageId: 'typescript',
      lineAt: (lineNum: number) => ({ text: lines[lineNum] || '' }),
    };
  },
};

export const window = {
  createOutputChannel: () => ({
    appendLine: () => {},
    dispose: () => {},
  }),
  showInformationMessage: () => Promise.resolve(),
  showErrorMessage: () => Promise.resolve(),
  showWarningMessage: () => Promise.resolve('Allow'),
};

export const env = {
  clipboard: {
    writeText: async (_text: string) => {},
    readText: async () => '',
  },
};

export const lm: {
  registerLanguageModelChatProvider?: (vendor: string, provider: any) => { dispose: () => void };
} = {};

export function setMockLmRegister(
  fn: ((vendor: string, provider: any) => { dispose: () => void }) | undefined
): void {
  if (fn) {
    lm.registerLanguageModelChatProvider = fn;
  } else {
    delete lm.registerLanguageModelChatProvider;
  }
}

export const Uri = {
  file: (filePath: string) => makeUri(filePath),
  parse: (uri: string) => makeUri(uri.replace('file://', '')),
  joinPath: (base: any, ...pathSegments: string[]) => {
    const basePath = (base.fsPath || base.path || '').replace(/\\/g, '/').replace(/\/$/, '');
    const cleanSegments = pathSegments.map((s) => s.replace(/^[/\\]+/, '').replace(/\\/g, '/'));
    const joined = path.posix.normalize([basePath, ...cleanSegments].join('/'));
    return makeUri(joined, base.scheme || 'file');
  },
  from: (components: { scheme: string; path: string; authority?: string }) => {
    const norm = path.posix.normalize(components.path.replace(/\\/g, '/'));
    return {
      fsPath: norm,
      path: norm,
      scheme: components.scheme,
      authority: components.authority || '',
      toString: () => `${components.scheme}://${components.authority || ''}${norm}`,
      with: (change: any) => makeUri(change.path || norm, change.scheme || components.scheme),
    };
  },
};

export const RelativePattern = class {
  constructor(public base: any, public pattern: string) {}
};

export const EventEmitter = class {
  private listeners: Array<(e: any) => void> = [];
  event = (listener: (e: any) => void) => {
    this.listeners.push(listener);
    return {
      dispose: () => {
        this.listeners = this.listeners.filter((l) => l !== listener);
      },
    };
  };
  fire = (data?: any) => {
    for (const l of this.listeners) {
      l(data);
    }
  };
  dispose = () => {
    this.listeners = [];
  };
};

export const ThemeIcon = class {
  constructor(public id: string) {}
};

export const TreeItem = class {
  constructor(public label: string) {}
};

export const TreeItemCollapsibleState = {
  None: 0,
  Collapsed: 1,
  Expanded: 2,
};

export const InlineCompletionItem = class {
  constructor(public insertText: string, public range?: any) {}
};

export const LanguageModelChatMessageRole = {
  User: 1,
  Assistant: 2,
};

export const LanguageModelTextPart = class {
  constructor(public value: string) {}
};

export const LanguageModelChatMessage = {
  User: (content: string) => ({
    role: LanguageModelChatMessageRole.User,
    content: [new LanguageModelTextPart(content)],
  }),
  Assistant: (content: string) => ({
    role: LanguageModelChatMessageRole.Assistant,
    content: [new LanguageModelTextPart(content)],
  }),
};
