// The tab's end of the agent link: a WebSocket to the dust3d-web MCP server (mcp/),
// which listens on 127.0.0.1. Off unless the user turns it on (the toolbar's Agent
// button, or ?agent in the URL); then it connects to every server on a few ports (each
// agent session runs its own) and keeps looking while it is on.
//
//   tab -> server  { type: 'hello', app: 'dust3d-web', protocol, document, url, focused }
//   server -> tab  { type: 'call', id, tool, args }
//   tab -> server  { type: 'result', id, result }
//   tab -> server  { type: 'focus', focused }

import { type Host, type ToolResult, callTool } from './tools.ts';

export const PROTOCOL = 1;
export const DEFAULT_PORT = 41783;
const PORTS = Array.from({ length: 8 }, (_, i) => DEFAULT_PORT + i);
const RETRY_MS = 2500;
/** while connected, look for more servers (another agent session) this often */
const RESCAN_MS = 10000;

export type LinkStatus = 'off' | 'searching' | 'connected';

export class AgentLink {
  onStatus?: (status: LinkStatus, detail: string) => void;
  /** Called with each tool call (for the activity indicator). */
  onActivity?: (tool: string | undefined) => void;
  /** One socket per server found: each MCP client (an agent session) runs its own server. */
  private sockets = new Map<number, WebSocket>();
  /** servers that refused this tab (another protocol version), left alone until restarted */
  private refused = new Map<number, string>();
  private enabled = false;
  private scanning = false;
  private retry = 0;
  private busy = 0;
  private host: Host;

  constructor(host: Host) {
    this.host = host;
    document.addEventListener('visibilitychange', () => this.sendFocus());
    window.addEventListener('focus', () => this.sendFocus());
  }

  get on() {
    return this.enabled;
  }

  start() {
    if (this.enabled) return;
    this.enabled = true;
    this.refused.clear();
    this.status('searching', 'looking for the dust3d-web MCP server');
    void this.scan();
  }

  stop() {
    this.enabled = false;
    clearTimeout(this.retry);
    for (const socket of this.sockets.values()) socket.close();
    this.sockets.clear();
    this.status('off', '');
  }

  private status(status: LinkStatus, detail: string) {
    this.onStatus?.(status, detail);
  }

  private report() {
    if (!this.enabled) return;
    const ports = [...this.sockets.keys()].sort();
    if (ports.length) this.status('connected', `connected to ${ports.length === 1 ? 'the dust3d-web MCP server' : `${ports.length} dust3d-web MCP servers`} (port ${ports.join(', ')})`);
    else if (this.refused.size) this.status('searching', [...this.refused.values()][0]);
    else this.status('searching', `no dust3d-web MCP server on ports ${PORTS[0]}-${PORTS[PORTS.length - 1]}; looking again`);
  }

  /** Connects to every server listening; looks again now and then (more often while none is found). */
  private async scan() {
    if (!this.enabled || this.scanning) return;
    this.scanning = true;
    try {
      await Promise.all(
        PORTS.filter((port) => !this.sockets.has(port) && !this.refused.has(port)).map(async (port) => {
          if (!(await listening(port))) return;
          const socket = await open(`ws://127.0.0.1:${port}`);
          if (!socket) return;
          if (!this.enabled || this.sockets.has(port)) return socket.close();
          this.attach(socket, port);
        }),
      );
    } finally {
      this.scanning = false;
    }
    this.report();
    clearTimeout(this.retry);
    if (this.enabled) this.retry = window.setTimeout(() => void this.scan(), this.sockets.size ? RESCAN_MS : RETRY_MS);
  }

  private attach(socket: WebSocket, port: number) {
    this.sockets.set(port, socket);
    const doc = this.host.doc();
    socket.send(JSON.stringify({ type: 'hello', app: 'dust3d-web', protocol: PROTOCOL, document: doc.name, url: location.href, focused: document.hasFocus() }));
    socket.onmessage = (event) => void this.receive(socket, port, event.data);
    socket.onclose = () => {
      if (this.sockets.get(port) !== socket) return;
      this.sockets.delete(port);
      this.report();
      if (this.enabled && !this.sockets.size) {
        clearTimeout(this.retry);
        this.retry = window.setTimeout(() => void this.scan(), RETRY_MS);
      }
    };
  }

  private async receive(socket: WebSocket, port: number, data: unknown) {
    let message: { type?: string; id?: number; tool?: string; args?: Record<string, unknown> };
    try {
      message = JSON.parse(String(data));
    } catch {
      return;
    }
    if (message.type === 'refused') {
      // another protocol version: leave that server alone
      this.refused.set(port, String((message as { reason?: string }).reason ?? 'an MCP server refused this tab'));
      this.sockets.delete(port);
      socket.close();
      this.report();
      return;
    }
    if (message.type !== 'call' || typeof message.id !== 'number' || !message.tool) return;
    this.busy++;
    this.onActivity?.(message.tool);
    let result: ToolResult;
    try {
      result = await callTool(this.host, message.tool, message.args ?? {});
    } finally {
      if (--this.busy === 0) this.onActivity?.(undefined);
    }
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'result', id: message.id, result }));
  }

  private sendFocus() {
    const message = JSON.stringify({ type: 'focus', focused: document.visibilityState === 'visible' && document.hasFocus() });
    for (const socket of this.sockets.values()) if (socket.readyState === WebSocket.OPEN) socket.send(message);
  }
}

/** Whether a dust3d-web MCP server answers on the port (a plain fetch: cheap when nothing listens). */
async function listening(port: number): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/dust3d-web`, { cache: 'no-store', signal: AbortSignal.timeout(1500) });
    const info = (await response.json()) as { app?: string };
    return response.ok && info.app === 'dust3d-web-mcp';
  } catch {
    return false;
  }
}

/** An open socket, or undefined when nothing answers (quickly). */
function open(url: string): Promise<WebSocket | undefined> {
  return new Promise((resolve) => {
    let socket: WebSocket;
    try {
      socket = new WebSocket(url);
    } catch {
      return resolve(undefined);
    }
    const timer = setTimeout(() => {
      socket.close();
      resolve(undefined);
    }, 5000);
    socket.onopen = () => {
      clearTimeout(timer);
      resolve(socket);
    };
    socket.onerror = () => {
      clearTimeout(timer);
      resolve(undefined);
    };
  });
}
