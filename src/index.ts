#!/usr/bin/env node

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
    createServer as createHttpServer,
    type IncomingMessage,
    type Server as HttpServer,
} from 'node:http';
import { readFileSync } from 'node:fs';
import { getDocumentation } from './tools/get-documentation.js';
import { generatePedigree } from './tools/generate-pedigree.js';
import { GenerateSchema } from './tools/schema.js';
import { OpxRenderer, configFromEnv } from './opx/renderer.js';
import { installProcessGuards } from './process-guards.js';

const VERSION = (
    JSON.parse(
        readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    ) as { version: string }
).version;

// One renderer per process: it owns this process's lazily started Chromium (process-local on purpose).
const renderer = new OpxRenderer(configFromEnv());

const envInt = (key: string, fallback: number): number => {
    const n = Number.parseInt(process.env[key] ?? '', 10);
    return Number.isFinite(n) && n > 0 ? n : fallback;
};
const MAX_BODY_BYTES = envInt('PEDIGREE_MAX_BODY_BYTES', 2 * 1024 * 1024);
const BODY_TIMEOUT_MS = envInt('PEDIGREE_BODY_TIMEOUT_MS', 30_000);
// PM2's default kill_timeout is 1.6 s (SIGKILL after that), so the defaults must fit inside it: a render takes ~0.15 s.
// A longer drain only helps if the process manager's kill_timeout is raised too.
const DRAIN_MS = envInt('PEDIGREE_SHUTDOWN_DRAIN_MS', 1_200);
const HARD_EXIT_MS = envInt('PEDIGREE_SHUTDOWN_HARD_MS', 1_500);

// Fresh server per request (stateless HTTP); the stdio path uses the same factory.
function createServer(): McpServer {
    const server = new McpServer({ name: 'pedigree-mcp', version: VERSION });

    server.tool(
        'get_pedigree_documentation',
        'Returns the OPX/Invitae XML reference for writing the input of generate_pedigree, plus how to call it. ALWAYS call this first, before generate_pedigree.',
        {},
        { readOnlyHint: true, openWorldHint: false },
        async () => ({
            content: [{ type: 'text' as const, text: getDocumentation() }],
        }),
    );

    server.tool(
        'generate_pedigree',
        'Draws a pedigree (family tree, Bennett/NSGC notation) as PNG or SVG from an OPX/Invitae XML document with the open-pedigree-xml layout engine. Call get_pedigree_documentation FIRST: it contains the XML format and its rules (one <indi> per person, <fam> for parents/children, one proband, everyone connected). The XML is drawn exactly as written; problems are returned as errors naming the offending ids.',
        GenerateSchema,
        { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        async (params, extra) =>
            generatePedigree(params, renderer, { signal: extra.signal }),
    );

    return server;
}

class HttpError extends Error {
    constructor(
        readonly status: number,
        message: string,
    ) {
        super(message);
    }
}

/** Reads a request body with a size cap and a read timeout (a stalled or oversized client must not hold the daemon). */
function readBody(req: IncomingMessage): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        const declared = Number.parseInt(
            req.headers['content-length'] ?? '',
            10,
        );
        if (declared > MAX_BODY_BYTES) {
            reject(new HttpError(413, 'Request body too large'));
            return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        const timer = setTimeout(
            () => reject(new HttpError(408, 'Request body timed out')),
            BODY_TIMEOUT_MS,
        );
        const done = (): void => clearTimeout(timer);
        req.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > MAX_BODY_BYTES) {
                done();
                reject(new HttpError(413, 'Request body too large'));
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => {
            done();
            resolve(Buffer.concat(chunks));
        });
        req.on('error', e => {
            done();
            reject(e);
        });
    });
}

async function main(): Promise<void> {
    let httpServer: HttpServer | undefined;
    let inflight = 0;
    let stopping = false;

    const shutdown = (code: number): void => {
        if (stopping) return;
        stopping = true;
        console.error('pedigree-mcp: shutting down');
        // Hard stop even if the browser close hangs.
        setTimeout(() => process.exit(1), HARD_EXIT_MS).unref();
        void (async () => {
            if (httpServer) {
                httpServer.close();
                httpServer.closeIdleConnections();
                const until = Date.now() + DRAIN_MS;
                while (inflight > 0 && Date.now() < until)
                    await new Promise(r => setTimeout(r, 50));
            }
            await renderer.close();
            process.exit(code);
        })();
    };
    process.on('SIGINT', () => shutdown(0));
    process.on('SIGTERM', () => shutdown(0));
    installProcessGuards(
        process,
        m => console.error(m),
        () => shutdown(1),
    );
    renderer.prepare();

    const mode = process.env.MCP_TRANSPORT || 'stdio';
    if (mode === 'http' || mode === 'streamable-http') {
        // Native single-process streamable-HTTP (no supergateway). Stateless tool
        // server → fresh server + transport per POST.
        const host = process.env.MCP_HOST || '127.0.0.1';
        const port = parseInt(process.env.MCP_PORT || '8000', 10);
        httpServer = createHttpServer((req, res) => {
            inflight++;
            res.on('close', () => {
                inflight--;
            });
            void (async () => {
                if (
                    !req.url ||
                    !req.url.split('?')[0].replace(/\/+$/, '').endsWith('/mcp')
                ) {
                    res.statusCode = 404;
                    res.end();
                    return;
                }
                if (req.method !== 'POST') {
                    res.statusCode = 405;
                    res.setHeader('Allow', 'POST');
                    res.end();
                    return;
                }
                if (stopping) {
                    res.statusCode = 503;
                    res.setHeader('Connection', 'close');
                    res.end();
                    return;
                }
                let body: unknown;
                try {
                    const raw = (await readBody(req)).toString('utf8');
                    body = raw ? JSON.parse(raw) : undefined;
                } catch (e) {
                    const status = e instanceof HttpError ? e.status : 400;
                    res.statusCode = status;
                    res.setHeader('Content-Type', 'application/json');
                    res.setHeader('Connection', 'close');
                    res.end(
                        JSON.stringify({
                            jsonrpc: '2.0',
                            error: {
                                code: status === 400 ? -32700 : -32000,
                                message:
                                    status === 400
                                        ? 'Parse error'
                                        : (e as Error).message,
                            },
                            id: null,
                        }),
                    );
                    return;
                }
                const server = createServer();
                const transport = new StreamableHTTPServerTransport({
                    sessionIdGenerator: undefined,
                });
                // Closing the server on client disconnect aborts the in-flight tool call (its AbortSignal),
                // which drops the request from the render queue / stops its render.
                res.on('close', () => {
                    void transport.close();
                    void server.close();
                });
                await server.connect(transport);
                await transport.handleRequest(req, res, body);
            })().catch((error: unknown) => {
                console.error('[http]', error);
                if (!res.headersSent) {
                    res.statusCode = 500;
                    res.end();
                }
            });
        });
        httpServer.listen(port, host, () => {
            console.error('Pedigree MCP server started');
            console.error(
                `Pedigree MCP server on http://${host}:${port}/mcp (stateless)`,
            );
        });
        return;
    }

    const transport = new StdioServerTransport();
    await createServer().connect(transport);
    console.error('Pedigree MCP server started');
}

main().catch((error: unknown) => {
    console.error(error);
    process.exit(1);
});
