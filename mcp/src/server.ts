#!/usr/bin/env node
// dust3d-web-mcp: lets an AI agent build and edit Dust3D models in an open Dust3D Web tab.
//
// An MCP server on stdio for the agent, and a WebSocket server on 127.0.0.1 for the tab:
// the tab (with its Agent link on) connects here, and each tool call is forwarded to it
// and run there (src/agent/tools.ts in the web app). Files are read and written here, so
// the tab never touches the disk.

import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { type IncomingMessage, type ServerResponse, createServer } from 'node:http';
import { mkdir, open, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { type WebSocket, WebSocketServer } from 'ws';
import { z } from 'zod';
import { type Json, type JsonObject } from '../../src/agent/spec/model.ts';
import { resolveExtends } from '../../src/agent/spec/variant.ts';

declare const __VERSION__: string;
const VERSION = typeof __VERSION__ === 'string' ? __VERSION__ : '0.0.0-dev';
const PROTOCOL = 1;
const here = dirname(fileURLToPath(import.meta.url));
const packageRoot = [here, join(here, '..')].find((d) => {
  try {
    readFileSync(join(d, 'guide', 'GUIDE.md'));
    return true;
  } catch {
    return false;
  }
}) ?? here;

const WEB_URL = (process.env.DUST3D_WEB_URL || 'https://dust3d.tarwin.art').replace(/\/+$/, '');
const BASE_PORT = Number(process.env.DUST3D_WEB_PORT) || 41783;
const PORTS = process.env.DUST3D_WEB_PORT ? [BASE_PORT] : Array.from({ length: 8 }, (_, i) => BASE_PORT + i);
const CALL_TIMEOUT_MS = 180_000;
const TUNE_TIMEOUT_MS = 900_000;

const log = (...parts: unknown[]) => void process.stderr.write(`[dust3d-web-mcp] ${parts.join(' ')}\n`);

// ---------------------------------------------------------------------------------
// Which pages may connect: the public app, local development, and any the user adds.

function originAllowed(origin: string | undefined): boolean {
  if (!origin) return false;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  // Only the app's own origins: not every localhost page (another dev server could
  // otherwise take the calls and the files they carry). A local copy is allowed by
  // pointing DUST3D_WEB_URL (or DUST3D_WEB_ORIGINS) at it.
  const allowed = new Set(['https://dust3d.tarwin.art', 'https://dust3d-web.netlify.app', new URL(WEB_URL).origin]);
  for (const extra of (process.env.DUST3D_WEB_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean)) allowed.add(extra.replace(/\/+$/, ''));
  return allowed.has(url.origin);
}

// ---------------------------------------------------------------------------------
// The tabs

interface Tab {
  socket: WebSocket;
  document: string;
  url: string;
  focused: boolean;
  seen: number;
}

interface ToolResult {
  content: ({ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string })[];
  isError?: boolean;
  file?: { data: string; ext: string };
}

const tabs = new Set<Tab>();
const waiting = new Map<number, { resolve: (r: ToolResult) => void; timer: NodeJS.Timeout; tab: Tab }>();
let nextCall = 1;
let port = 0;
const tabWaiters: (() => void)[] = [];

/** The tab to use: the focused one, else the one heard from last. */
function currentTab(): Tab | undefined {
  const all = [...tabs];
  return all.find((t) => t.focused) ?? all.sort((a, b) => b.seen - a.seen)[0];
}

/**
 * GET /dust3d-web answers the tab's discovery (a CORS fetch: the tab looks for servers
 * that way rather than with WebSockets, which Chrome slows down after failed attempts).
 * The WebSocket on the same port carries the calls.
 */
function onHttp(req: IncomingMessage, res: ServerResponse) {
  const origin = req.headers.origin;
  if (!originAllowed(origin)) {
    res.writeHead(403).end();
    return;
  }
  const headers: Record<string, string> = {
    'Access-Control-Allow-Origin': origin!,
    'Access-Control-Allow-Methods': 'GET',
    // a public page reaching this computer (Chrome's private network access)
    'Access-Control-Allow-Private-Network': 'true',
    'Cross-Origin-Resource-Policy': 'cross-origin',
    Vary: 'Origin',
  };
  if (req.method === 'OPTIONS') {
    res.writeHead(204, headers).end();
    return;
  }
  if (req.method === 'GET' && req.url?.split('?')[0] === '/dust3d-web') {
    res.writeHead(200, { ...headers, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({ app: 'dust3d-web-mcp', version: VERSION, protocol: PROTOCOL }));
    return;
  }
  res.writeHead(404, headers).end();
}

async function startBridge(): Promise<void> {
  for (const candidate of PORTS) {
    const ok = await new Promise<boolean>((resolveListen) => {
      const http = createServer(onHttp);
      http.once('error', () => resolveListen(false));
      http.listen(candidate, '127.0.0.1', () => {
        port = candidate;
        const wss = new WebSocketServer({ server: http, maxPayload: 256 * 1024 * 1024, verifyClient: ({ origin }: { origin?: string }) => originAllowed(origin) });
        wss.on('connection', onConnection);
        resolveListen(true);
      });
    });
    if (ok) {
      log(`waiting for a Dust3D Web tab on port ${port}`);
      return;
    }
  }
  log(`ports ${PORTS[0]}-${PORTS[PORTS.length - 1]} are all taken; no tab can connect to this server`);
}

function onConnection(socket: WebSocket) {
  let tab: Tab | undefined;
  socket.on('message', (raw) => {
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (message.type === 'hello') {
      if (message.app !== 'dust3d-web') return socket.close();
      if (message.protocol !== PROTOCOL) {
        socket.send(JSON.stringify({ type: 'refused', reason: `this tab speaks agent protocol ${message.protocol}; the dust3d-web-mcp server (${VERSION}) speaks ${PROTOCOL}. Update the one that is older.` }));
        return socket.close();
      }
      tab = { socket, document: String(message.document ?? ''), url: String(message.url ?? ''), focused: message.focused === true, seen: Date.now() };
      tabs.add(tab);
      log(`tab connected: ${tab.url}`);
      for (const resolveWait of tabWaiters.splice(0)) resolveWait();
      return;
    }
    if (!tab) return;
    tab.seen = Date.now();
    if (message.type === 'focus') {
      tab.focused = message.focused === true;
      if (tab.focused) for (const other of tabs) if (other !== tab) other.focused = false;
    } else if (message.type === 'result' && typeof message.id === 'number') {
      const call = waiting.get(message.id);
      if (!call) return;
      waiting.delete(message.id);
      clearTimeout(call.timer);
      call.resolve(message.result as ToolResult);
    }
  });
  socket.on('close', () => {
    if (!tab) return;
    tabs.delete(tab);
    log(`tab disconnected: ${tab.url}`);
    for (const [id, call] of waiting) {
      if (call.tab !== tab) continue;
      waiting.delete(id);
      clearTimeout(call.timer);
      call.resolve(error('the Dust3D Web tab closed or reloaded during the call'));
    }
  });
}

const NO_TAB = () =>
  `No Dust3D Web tab is connected. Call open_editor to open one, or ask the user to open ${WEB_URL} and turn on its Agent button (top right).` +
  (port ? '' : ' This server could not listen on any port, so no tab can connect.');

function error(text: string): ToolResult {
  return { content: [{ type: 'text', text }], isError: true };
}

/** Runs a tool in the tab. */
function call(tool: string, args: Record<string, unknown>, timeoutMs = CALL_TIMEOUT_MS): Promise<ToolResult> {
  const tab = currentTab();
  if (!tab) return Promise.resolve(error(NO_TAB()));
  const id = nextCall++;
  return new Promise((resolveCall) => {
    const timer = setTimeout(() => {
      waiting.delete(id);
      resolveCall(error(`${tool} took longer than ${Math.round(timeoutMs / 1000)} s; the tab may be busy or in the background`));
    }, timeoutMs);
    waiting.set(id, { resolve: resolveCall, timer, tab });
    tab.socket.send(JSON.stringify({ type: 'call', id, tool, args }));
  });
}

// ---------------------------------------------------------------------------------
// Files

const cwd = () => process.cwd();
const abs = (p: string, from = cwd()) => (isAbsolute(p) ? p : resolve(from, p));

async function readJson(path: string): Promise<JsonObject> {
  const text = await readFile(path, 'utf8');
  try {
    return JSON.parse(text) as JsonObject;
  } catch (e) {
    throw new Error(`${path}: not valid JSON (${(e as Error).message})`);
  }
}

/**
 * A spec ready for the tab: `extends` resolved (paths relative to the spec's file), and
 * the image/import files it names read from disk (keyed by absolute path).
 */
async function prepareSpec(spec: JsonObject, from: string): Promise<{ spec: JsonObject; files: Record<string, string> }> {
  const roots = [...new Set([cwd(), from])];
  // resolveExtends is synchronous: preload every base it will ask for
  const cache = new Map<string, JsonObject>();
  const preload = async (data: JsonObject, at: string) => {
    if (!('extends' in data)) return;
    const path = abs(String(data.extends), at);
    if (cache.has(path)) return;
    await checkedPath('extends', path, at, roots);
    cache.set(path, await readJson(path));
    await preload(cache.get(path)!, dirname(path));
  };
  await preload(spec, from);
  const resolved = resolveExtends(
    spec,
    (path, at) => {
      const full = abs(path, at || from);
      return { data: cache.get(full)!, location: dirname(full) };
    },
    from,
    (path, baseLocation) => (path.startsWith('asset:') ? path : abs(path, baseLocation)),
  );
  return { spec: resolved, files: await collectFiles(resolved.parts ?? [], from, roots) };
}

/** Reads the image/import files under `value` (rewriting their paths to absolute ones). */
const MAX_FILE_BYTES = 64 * 1024 * 1024;
const FILE_TYPES: Record<string, string[]> = { image: ['.png', '.jpg', '.jpeg'], import: ['.glb'], extends: ['.json'], document: ['.ds3'] };

/** Whether a file's first bytes match its kind (a renamed file of another type is refused). */
function looksLike(kind: string, head: Buffer): boolean {
  const starts = (bytes: number[], at = 0) => bytes.every((b, i) => head[at + i] === b);
  if (kind === 'image') return starts([0x89, 0x50, 0x4e, 0x47]) || starts([0xff, 0xd8, 0xff]);
  if (kind === 'import') return head.subarray(0, 4).toString('latin1') === 'glTF';
  if (kind === 'document') return head.subarray(2, 8).toString('latin1') === 'DUST3D';
  return true; // extends: parsed as JSON when read
}

/**
 * A file a spec names, checked before it is read: the right type, and inside the
 * working folder or the spec's own folder (a spec from elsewhere must not be able to
 * send, say, ~/.ssh keys to the page).
 */
async function checkedPath(kind: string, path: string, from: string, roots?: string[]): Promise<string> {
  const full = abs(path, from);
  const types = FILE_TYPES[kind];
  if (!types.includes(extname(full).toLowerCase())) throw new Error(`${kind} must be a ${types.join(' or ')} file: ${full}`);
  let real: string;
  try {
    real = await realpath(full);
  } catch {
    throw new Error(`${kind} file not found: ${full}`);
  }
  // the file itself, not a link's name, must be of the right type
  if (!types.includes(extname(real).toLowerCase())) throw new Error(`${kind} file ${full} links to ${real}, which is not a ${types.join(' or ')} file`);
  if (roots) {
    const inside = (await Promise.all(roots.map((r) => realpath(r).catch(() => r)))).some((root) => {
      const rel = relative(root, real);
      return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
    });
    if (!inside) throw new Error(`${kind} file ${full} is outside the working folder (${cwd()}) and the spec's folder; copy it there first`);
  }
  const info = await stat(real);
  if (!info.isFile() || info.size > MAX_FILE_BYTES) throw new Error(`${kind} file ${full} is not a file under ${MAX_FILE_BYTES / 1024 / 1024} MB`);
  const handle = await open(real, 'r');
  try {
    const head = Buffer.alloc(16);
    await handle.read(head, 0, 16, 0);
    if (!looksLike(kind, head)) throw new Error(`${kind} file ${full} is not really a ${types.join(' or ')} file`);
  } finally {
    await handle.close();
  }
  return real;
}

async function collectFiles(value: Json, from: string, roots: string[]): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  const visit = async (value: Json) => {
    if (Array.isArray(value)) for (const v of value) await visit(v);
    else if (value && typeof value === 'object') {
      for (const [k, v] of Object.entries(value)) {
        if ((k === 'image' || k === 'import') && typeof v === 'string' && v && !v.startsWith('asset:')) {
          const full = await checkedPath(k, v, from, roots);
          (value as JsonObject)[k] = full;
          if (!(full in files)) files[full] = (await readFile(full)).toString('base64');
        } else await visit(v);
      }
    }
  };
  await visit(value);
  return files;
}

function openBrowser(url: string) {
  const [command, args] =
    process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  const child = spawn(command, args as string[], { stdio: 'ignore', detached: true });
  child.on('error', () => {});
  child.unref();
}

function guideText(): string {
  return readFileSync(join(packageRoot, 'guide', 'GUIDE.md'), 'utf8');
}

const EXAMPLES = ['bluebird', 'cargo_drone', 'cat_face', 'fox', 'goblin', 'goldfish', 'sword', 'trex'];

// ---------------------------------------------------------------------------------
// The MCP server

const INSTRUCTIONS = `Dust3D Web (${WEB_URL}) is a browser 3D modeller for creatures and props: you describe a model as a JSON spec of parts (chains of nodes with radii, swept into tubes and unioned), stitched shells, a rig and procedural animations; the open tab turns it into a mesh the user sees and can edit.
Start with get_guide (the spec format and how to get clean joins) and get_example for a model like the one you want. Then build_model, look at the returned views, fix with patch_model or build_model, check with inspect_model, clean the joins with tune_seams, and export_file to deliver .glb or .ds3.
Every tool except get_guide and get_example needs the Dust3D Web tab: if one is not connected, call open_editor. Builds replace the open model as one undo step; ask the user before discarding unsaved work (tools that would refuse unless force is true).
World frame: +Y up, +Z is the model's front, +X is its left. Keep the largest dimension around 1.`;

const server = new McpServer({ name: 'dust3d-web', version: VERSION }, { instructions: INSTRUCTIONS });

type Content = ToolResult['content'];
const textResult = (text: string, isError = false) => ({ content: [{ type: 'text' as const, text }] as Content, isError });
const asResult = (r: ToolResult) => ({ content: r.content as Content, isError: r.isError ?? false });

async function safe(fn: () => Promise<ToolResult | ReturnType<typeof textResult>>) {
  try {
    const r = await fn();
    return asResult(r as ToolResult);
  } catch (e) {
    return textResult((e as Error).message, true);
  }
}

const spec = z.record(z.string(), z.unknown());
const force = z.boolean().optional().describe('discard unsaved changes in the open document (ask the user first)');
const view = z.enum(['front', 'back', 'left', 'right', 'top', 'bottom', 'three_quarter']);
const readOnly = { readOnlyHint: true, openWorldHint: false };

server.registerTool(
  'get_guide',
  { title: 'Modelling guide', description: 'The spec format (parts, groups, stitching, shapes, wrap, rigs, animations) and how to get clean joins. Read it before building.', annotations: readOnly },
  async () => textResult(guideText()),
);

server.registerTool(
  'get_example',
  {
    title: 'Example spec',
    description: `A worked example spec to start from: ${EXAMPLES.join(', ')}. Without a name, lists them.`,
    inputSchema: { name: z.string().optional() },
    annotations: readOnly,
  },
  async ({ name }) =>
    safe(async () => {
      if (!name) return textResult(`examples: ${EXAMPLES.join(', ')}`);
      const key = name.replace(/\.json$/, '');
      if (!EXAMPLES.includes(key)) return textResult(`no example ${name}; examples: ${EXAMPLES.join(', ')}`, true);
      return textResult(await readFile(join(packageRoot, 'examples', `${key}.json`), 'utf8'));
    }),
);

server.registerTool(
  'open_editor',
  {
    title: 'Open Dust3D Web',
    description: 'Opens Dust3D Web in the default browser with its agent link on, and waits for it to connect. Not needed when a tab is already connected.',
    inputSchema: { wait_seconds: z.number().min(0).max(120).optional().describe('how long to wait for the tab (default 30)') },
    annotations: { openWorldHint: true },
  },
  async ({ wait_seconds }) =>
    safe(async () => {
      if (currentTab()) return textResult(`already connected: ${currentTab()!.url}`);
      if (!port) return textResult(NO_TAB(), true);
      const url = `${WEB_URL}/?agent`;
      openBrowser(url);
      const ms = (wait_seconds ?? 30) * 1000;
      const ok = await Promise.race([new Promise<boolean>((r) => tabWaiters.push(() => r(true))), new Promise<boolean>((r) => setTimeout(() => r(false), ms))]);
      if (ok) return textResult(`connected: ${currentTab()!.url}`);
      return textResult(
        `opened ${url}, but it did not connect within ${Math.round(ms / 1000)} s. If the browser asked whether the page may access devices on the local network, the user must allow it; then the tab connects by itself. Or ask the user to click the Agent button in the tab.`,
        true,
      );
    }),
);

server.registerTool(
  'get_status',
  { title: 'Status', description: 'The connected tab and its open document: name, unsaved changes, part and triangle counts, rig, animations, undo state.', annotations: readOnly },
  async () =>
    safe(async () => {
      const r = await call('get_status', {});
      if (!r.isError) r.content.push({ type: 'text', text: `server ${VERSION}, port ${port}, ${tabs.size} tab(s) connected` });
      return r;
    }),
);

server.registerTool(
  'get_model',
  {
    title: 'Read the model',
    description: 'The open document as a spec (default; edit it and build_model, or patch_model) or as Dust3D XML. Any Dust3D model reads back as a spec; notes list anything a spec cannot keep.',
    inputSchema: { format: z.enum(['spec', 'xml']).optional() },
    annotations: readOnly,
  },
  async (args) => safe(() => call('get_model', args)),
);

server.registerTool(
  'build_model',
  {
    title: 'Build a model',
    description:
      'Builds a spec in the tab. mode "replace" (default) replaces the open model as one undo step; "new" starts a new document. Returns lint, mesh checks, the seam score, and a sheet of four views unless render is false. Give the spec inline, or path to a spec file (its extends/image/import paths are read relative to it).',
    inputSchema: {
      spec: spec.optional().describe('the spec (see get_guide)'),
      path: z.string().optional().describe('a spec .json file instead of spec'),
      mode: z.enum(['replace', 'new']).optional(),
      render: z.boolean().optional(),
      size: z.number().int().min(160).max(768).optional().describe('pixels per view (default 320)'),
      force,
    },
  },
  async ({ spec: inline, path, ...rest }) =>
    safe(async () => {
      if (!inline && !path) return textResult('give spec or path', true);
      const from = path ? dirname(abs(path)) : cwd();
      const data = inline ?? (await readJson(abs(path!)));
      const prepared = await prepareSpec(data as JsonObject, from);
      return call('build_model', { ...rest, spec: prepared.spec, files: prepared.files });
    }),
);

server.registerTool(
  'patch_model',
  {
    title: 'Patch the model',
    description:
      'Changes the open model with variant operations and rebuilds it (one undo step): recolor {old: new}, remove [names], override {name: {fields}} (null deletes a field), add [parts], addTo {group: [parts]}, scale, or any top-level key (rig, animations...). Returns what build_model returns.',
    inputSchema: { patch: spec, render: z.boolean().optional(), force: z.boolean().optional().describe('patch even if the document has things a spec cannot keep (they are lost)') },
  },
  async ({ patch, ...rest }) =>
    safe(async () => {
      const copy = JSON.parse(JSON.stringify(patch)) as JsonObject;
      const files = await collectFiles(copy, cwd(), [cwd()]);
      return call('patch_model', { ...rest, patch: copy, files });
    }),
);

server.registerTool(
  'render_views',
  {
    title: 'Render views',
    description: 'Pictures of the generated model: orthographic front/back/left/right/top/bottom and a three-quarter view, with sizes and bounds. bones: draw the rig (on the rigged mesh). seams: mark every join (green clean, amber imperfect, red bad).',
    inputSchema: {
      views: z.array(view).optional().describe('default front, left, top, three_quarter'),
      size: z.number().int().min(128).max(1024).optional(),
      wireframe: z.boolean().optional(),
      bones: z.boolean().optional(),
      seams: z.boolean().optional(),
    },
    annotations: readOnly,
  },
  async (args) => safe(() => call('render_views', args)),
);

server.registerTool(
  'inspect_model',
  {
    title: 'Inspect',
    description: 'Checks the open model: spec lint, mesh (pieces, watertight, slivers, symmetry, size), seams, rig weights, and the motion of every animation (pops, loop seams). animations: false skips the clips.',
    inputSchema: { animations: z.boolean().optional() },
    annotations: readOnly,
  },
  async (args) => safe(() => call('inspect_model', args, TUNE_TIMEOUT_MS)),
);

server.registerTool(
  'check_seams',
  {
    title: 'Check seams',
    description: 'Scores every join between unioned parts (fans, slivers, resolution mismatch, wide gaps, failed booleans, floating parts) and shows close-ups of the worst.',
    inputSchema: { closeups: z.boolean().optional(), max_closeups: z.number().int().min(1).max(12).optional() },
    annotations: readOnly,
  },
  async (args) => safe(() => call('check_seams', args)),
);

server.registerTool(
  'tune_seams',
  {
    title: 'Tune seams',
    description:
      'Improves the joins automatically: for the worst seam, tries small edits of the joining node (move, resize, add a ring; a finer ring on the parent) and keeps the best, repeating. Nodes stay within 0.6 radius of where they were. Applies the result as one undo step unless apply is false.',
    inputSchema: {
      max_steps: z.number().int().min(1).max(40).optional().describe('default 12'),
      target: z.number().min(0).optional().describe('stop when no seam is worse than this (default 0.5)'),
      apply: z.boolean().optional(),
      force: z.boolean().optional().describe('tune even if the document has things a spec cannot keep (they are lost)'),
    },
  },
  async (args) => safe(() => call('tune_seams', args, TUNE_TIMEOUT_MS)),
);

server.registerTool(
  'list_rigs',
  {
    title: 'Rigs',
    description: 'Rig types with their bones (names and parents) and the animation types each offers, with parameters (default, min, max).',
    inputSchema: { rig: z.string().optional().describe('Biped, Quadruped, Bird, Fish, Insect, Snake or Spider') },
    annotations: readOnly,
  },
  async (args) => safe(() => call('list_rigs', args)),
);

server.registerTool(
  'render_animation',
  {
    title: 'Render an animation',
    description: 'A strip of frames from one of the model\'s animations (by name or type), from one view, with a ground grid.',
    inputSchema: { animation: z.string(), frames: z.number().int().min(2).max(12).optional(), view: view.optional().describe('default left'), size: z.number().int().min(128).max(512).optional() },
    annotations: readOnly,
  },
  async (args) => safe(() => call('render_animation', args)),
);

server.registerTool(
  'export_file',
  {
    title: 'Export',
    description: 'Writes the model to a file: .glb (mesh with its texture, rig and every animation, or only `animation`) or .ds3 (the Dust3D document, for Dust3D web or desktop). The format follows the extension.',
    inputSchema: { path: z.string().describe('where to write, e.g. out/fox.glb (relative to the working directory)'), animation: z.string().optional() },
    annotations: { destructiveHint: true, openWorldHint: false },
  },
  async ({ path, animation }) =>
    safe(async () => {
      const full = abs(path);
      const ext = extname(full).toLowerCase();
      if (ext !== '.glb' && ext !== '.ds3') return textResult('path must end in .glb or .ds3', true);
      const r = await call('export_file', { format: ext.slice(1), animation });
      if (r.isError || !r.file) return r;
      await mkdir(dirname(full), { recursive: true });
      const bytes = Buffer.from(r.file.data, 'base64');
      await writeFile(full, bytes);
      return textResult(`wrote ${full} (${bytes.length.toLocaleString()} bytes)`);
    }),
);

server.registerTool(
  'open_file',
  {
    title: 'Open a .ds3',
    description: 'Opens a Dust3D document from disk in the tab (replacing the open one).',
    inputSchema: { path: z.string(), force },
  },
  async ({ path, force: f }) =>
    safe(async () => {
      // anywhere on disk (the agent names it), but a real .ds3 file
      const full = await checkedPath('document', path, cwd());
      const data = (await readFile(full)).toString('base64');
      return call('open_file', { name: full.split(/[\\/]/).pop(), data, force: f });
    }),
);

server.registerTool(
  'new_document',
  { title: 'New document', description: 'Starts an empty document in the tab.', inputSchema: { name: z.string().optional(), force } },
  async (args) => safe(() => call('new_document', args)),
);

server.registerTool('undo', { title: 'Undo', description: 'Undoes the last change in the tab (a build, patch or tune is one step).' }, async () => safe(() => call('undo', {})));
server.registerTool('redo', { title: 'Redo', description: 'Redoes the last undone change.' }, async () => safe(() => call('redo', {})));

server.registerResource('guide', 'dust3d-web://guide', { title: 'Dust3D Web modelling guide', mimeType: 'text/markdown' }, async (uri) => ({
  contents: [{ uri: uri.href, mimeType: 'text/markdown', text: guideText() }],
}));

// ---------------------------------------------------------------------------------

const args = process.argv.slice(2);
if (args.includes('--version') || args.includes('-v')) {
  process.stdout.write(`${VERSION}\n`);
  process.exit(0);
}
if (args.includes('--help') || args.includes('-h')) {
  process.stdout.write(`dust3d-web-mcp ${VERSION}: an MCP server (stdio) that lets an AI agent build models in Dust3D Web (${WEB_URL}).

Add it to your MCP client, e.g. Claude Code:
  claude mcp add dust3d-web -- npx -y dust3d-web-mcp

Environment:
  DUST3D_WEB_URL      the app to open (default https://dust3d.tarwin.art)
  DUST3D_WEB_PORT     the one port to listen on (default: the first free of 41783-41790)
  DUST3D_WEB_ORIGINS  more page origins allowed to connect, comma separated
`);
  process.exit(0);
}

await startBridge();
await server.connect(new StdioServerTransport());
