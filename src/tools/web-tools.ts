/**
 * AG Universal AI — Web Fetch & Anti-SSRF Guard
 *
 * Read-only HTTP(S) retrieval tool with strict SSRF protection blocking
 * loopback, private LAN ranges, link-local / cloud metadata (169.254.169.254),
 * embedded credentials, and unsafe redirects.
 */

import * as vscode from 'vscode';
import * as dns from 'dns';
import * as net from 'net';

const PRIVATE_HOSTNAMES = new Set([
  'localhost',
  'ip6-localhost',
  'ip6-loopback',
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  'host.docker.internal',
  'gateway.docker.internal',
]);

export interface UrlValidationResult {
  ok: true;
  url: URL;
}

export interface UrlValidationError {
  ok: false;
  error: string;
}

/**
 * Determine whether an IPv4 or IPv6 address belongs to private, loopback,
 * link-local, metadata, CGNAT, or reserved non-routable ranges.
 */
export function isPrivateOrReservedIp(rawIp: string): boolean {
  let ip = rawIp.trim().replace(/^\[|\]$/g, '').toLowerCase();
  const zoneIdx = ip.indexOf('%');
  if (zoneIdx !== -1) {
    ip = ip.slice(0, zoneIdx);
  }

  // Handle IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
  if (ip.startsWith('::ffff:')) {
    const mapped = ip.slice(7);
    if (net.isIPv4(mapped)) {
      return isPrivateOrReservedIp(mapped);
    }
    const hexParts = mapped.split(':');
    if (hexParts.length === 2) {
      const hi = parseInt(hexParts[0], 16);
      const lo = parseInt(hexParts[1], 16);
      if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
        const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        return isPrivateOrReservedIp(ipv4);
      }
    }
  }

  if (net.isIPv4(ip)) {
    const octets = ip.split('.').map((n) => parseInt(n, 10));
    if (octets.length !== 4 || octets.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b, c] = octets;

    if (a === 0) {return true;} // 0.0.0.0/8 ("this network")
    if (a === 10) {return true;} // 10.0.0.0/8 (RFC1918)
    if (a === 100 && b >= 64 && b <= 127) {return true;} // 100.64.0.0/10 (CGNAT)
    if (a === 127) {return true;} // 127.0.0.0/8 (Loopback)
    if (a === 169 && b === 254) {return true;} // 169.254.0.0/16 (Link-local & Cloud Metadata)
    if (a === 172 && b >= 16 && b <= 31) {return true;} // 172.16.0.0/12 (RFC1918)
    if (a === 192 && b === 0 && c === 0) {return true;} // 192.0.0.0/24 (IETF Protocol)
    if (a === 192 && b === 0 && c === 2) {return true;} // 192.0.2.0/24 (TEST-NET-1)
    if (a === 192 && b === 168) {return true;} // 192.168.0.0/16 (RFC1918)
    if (a === 198 && (b === 18 || b === 19)) {return true;} // 198.18.0.0/15 (Benchmark)
    if (a === 198 && b === 51 && c === 100) {return true;} // 198.51.100.0/24 (TEST-NET-2)
    if (a === 203 && b === 0 && c === 113) {return true;} // 203.0.113.0/24 (TEST-NET-3)
    if (a >= 224) {return true;} // 224.0.0.0+ (Multicast & Reserved)
    return false;
  }

  if (net.isIPv6(ip)) {
    if (ip === '::' || ip === '::1' || /^0{1,4}(?::0{1,4}){6}:0{0,3}[01]$/.test(ip)) {
      return true;
    }
    const firstHextet = ip.split(':')[0] || '';
    if (firstHextet.startsWith('fc') || firstHextet.startsWith('fd')) {
      return true; // fc00::/7 Unique Local IPv6
    }
    if (
      firstHextet.startsWith('fe8') ||
      firstHextet.startsWith('fe9') ||
      firstHextet.startsWith('fea') ||
      firstHextet.startsWith('feb')
    ) {
      return true; // fe80::/10 Link-Local IPv6
    }
    if (firstHextet.startsWith('ff')) {
      return true; // ff00::/8 Multicast
    }
    return false;
  }

  return false;
}

/**
 * Validate HTTP(S) URL syntax and reject local/private hostnames and literal IPs.
 */
export function validatePublicHttpUrl(rawUrl: string): UrlValidationResult | UrlValidationError {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return { ok: false, error: 'URL must be a non-empty string.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, error: `Invalid URL format: "${rawUrl}"` };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: `Disallowed URL scheme "${parsed.protocol}". Only http: and https: are permitted.` };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Embedded credentials in URL are not allowed.' };
  }

  const cleanHost = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!cleanHost) {
    return { ok: false, error: 'URL hostname is missing.' };
  }

  if (
    PRIVATE_HOSTNAMES.has(cleanHost) ||
    cleanHost.endsWith('.localhost') ||
    cleanHost.endsWith('.local') ||
    cleanHost.endsWith('.internal')
  ) {
    return { ok: false, error: `SSRF guard blocked private or internal hostname "${cleanHost}".` };
  }

  if (net.isIP(cleanHost) !== 0 && isPrivateOrReservedIp(cleanHost)) {
    return { ok: false, error: `SSRF guard blocked non-routable/private IP "${cleanHost}".` };
  }

  return { ok: true, url: parsed };
}

/**
 * Full async remote URL check including optional DNS resolution verification
 * so public domains aliasing internal/metadata IPs are also rejected.
 */
export async function assertSafeRemoteUrl(
  rawUrl: string,
  options?: { resolveDns?: boolean; allowPrivate?: boolean }
): Promise<UrlValidationResult | UrlValidationError> {
  if (options?.allowPrivate) {
    try {
      const parsed = new URL(rawUrl.trim());
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return { ok: false, error: 'Only http:// and https:// schemes are permitted.' };
      }
      return { ok: true, url: parsed };
    } catch {
      return { ok: false, error: `Invalid URL format: "${rawUrl}"` };
    }
  }

  const staticCheck = validatePublicHttpUrl(rawUrl);
  if (!staticCheck.ok) {
    return staticCheck;
  }

  const cleanHost = staticCheck.url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (options?.resolveDns !== false && net.isIP(cleanHost) === 0) {
    try {
      const records = await dns.promises.lookup(cleanHost, { all: true });
      for (const rec of records) {
        if (isPrivateOrReservedIp(rec.address)) {
          return {
            ok: false,
            error: `SSRF guard blocked "${cleanHost}" because DNS resolved to private IP ${rec.address}.`,
          };
        }
      }
    } catch {
      // Allow fetch to attempt/report network errors cleanly when DNS lookup fails offline or in mocked tests
    }
  }

  return staticCheck;
}

/**
 * Convert raw HTML into readable plain text while preserving headings/paragraphs cleanly.
 */
export function htmlToReadableText(html: string): { title?: string; text: string } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? decodeBasicEntities(titleMatch[1].replace(/\s+/g, ' ').trim()) : undefined;

  let text = html
    .replace(/<(script|style|noscript|svg)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/(p|div|section|article|li|tr|h[1-6]|blockquote|pre)>/gi, '\n')
    .replace(/<(br|hr)\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');

  text = decodeBasicEntities(text)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();

  return { ...(title ? { title } : {}), text };
}

function decodeBasicEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

export class WebTools {
  constructor(private readonly outputChannel: vscode.OutputChannel) {}

  /**
   * Fetch remote documentation or HTTP resource with strict SSRF protection,
   * manual redirect re-validation (max 3 hops), and bounded readable output.
   */
  public async fetchUrl(
    rawUrl: string,
    options?: {
      maxChars?: number;
      extractText?: boolean;
      timeoutMs?: number;
      signal?: AbortSignal;
      resolveDns?: boolean;
    }
  ): Promise<string> {
    const maxChars = Math.min(Math.max(500, options?.maxChars ?? 16000), 40000);
    const timeoutMs = Math.min(Math.max(1000, options?.timeoutMs ?? 15000), 30000);
    const extractText = options?.extractText !== false;

    let currentUrl = rawUrl;
    const maxRedirects = 3;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onParentAbort = () => controller.abort();
    if (options?.signal) {
      if (options.signal.aborted) {
        clearTimeout(timer);
        return 'Error: Request aborted by user.';
      }
      options.signal.addEventListener('abort', onParentAbort);
    }

    try {
      let response: Response | undefined;
      for (let hop = 0; hop <= maxRedirects; hop++) {
        const safe = await assertSafeRemoteUrl(currentUrl, { resolveDns: options?.resolveDns });
        if (!safe.ok) {
          this.log(`SSRF guard rejected "${currentUrl}": ${safe.error}`);
          return `Error: ${safe.error}`;
        }

        response = await fetch(safe.url.toString(), {
          method: 'GET',
          headers: {
            'User-Agent': 'AG-Universal-AI/1.1.0',
            Accept: 'text/html,application/json,text/plain,*/*;q=0.8',
          },
          redirect: 'manual',
          signal: controller.signal,
        });

        if (response.status >= 300 && response.status < 400) {
          const loc = response.headers.get('location');
          if (!loc) {
            break;
          }
          if (hop >= maxRedirects) {
            return `Error: Exceeded maximum redirects (${maxRedirects}) fetching "${rawUrl}".`;
          }
          currentUrl = new URL(loc, safe.url).toString();
          continue;
        }
        break;
      }

      if (!response) {
        return `Error: No response received from "${rawUrl}".`;
      }

      const contentType = response.headers.get('content-type') || 'unknown';
      const rawBody = await response.text();

      let title: string | undefined;
      let content = rawBody;
      if (extractText && (contentType.includes('text/html') || /^\s*<!doctype|^\s*<html/i.test(rawBody))) {
        const parsed = htmlToReadableText(rawBody);
        title = parsed.title;
        content = parsed.text;
      }

      const truncated = content.length > maxChars;
      const clipped = truncated ? content.slice(0, maxChars) + '\n... (truncated)' : content;

      if (!response.ok) {
        return JSON.stringify(
          {
            error: `HTTP ${response.status} ${response.statusText}`,
            url: currentUrl,
            contentType,
            content: clipped,
          },
          null,
          2
        );
      }

      return JSON.stringify(
        {
          url: currentUrl,
          status: response.status,
          contentType,
          ...(title ? { title } : {}),
          truncated,
          content: clipped,
        },
        null,
        2
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return `Error fetching URL "${rawUrl}": ${msg}`;
    } finally {
      clearTimeout(timer);
      if (options?.signal) {
        options.signal.removeEventListener('abort', onParentAbort);
      }
    }
  }

  private log(message: string): void {
    this.outputChannel.appendLine(`[WebTools] ${message}`);
  }
}
