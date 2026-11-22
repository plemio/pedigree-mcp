#!/usr/bin/env node

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createServer as createHttpServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { getDocumentation } from './tools/get-documentation.js';
import { generatePedigree } from './tools/generate-pedigree.js';
import { GenerateSchema } from './tools/schema.js';
import { OpxRenderer, configFromEnv } from './opx/renderer.js';
import type { Individual } from './types.js';

const VERSION = (
    JSON.parse(
        readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    ) as { version: string }
).version;

// One renderer per process: it owns this process's lazily started Chromium (process-local on purpose).
const renderer = new OpxRenderer(configFromEnv());

// Fresh server per request (stateless HTTP); the stdio path uses the same factory.
function createServer(): McpServer {
    const server = new McpServer({ name: 'pedigree-mcp', version: VERSION });

    server.tool(
        'get_pedigree_documentation',
        'Returns the documentation of both input formats (simple JSON dataset and OPX/Invitae XML). ALWAYS call this first before generating a pedigree.',
        {},
        { readOnlyHint: true, openWorldHint: false },
        async () => ({
            content: [{ type: 'text' as const, text: getDocumentation() }],
        }),
    );

    server.tool(
        'generate_pedigree',
        'Draws a pedigree (family tree, Bennett/NSGC notation) as PNG or SVG with the open-pedigree-xml layout engine. Input: EITHER "dataset" (simple JSON: individuals linked by mother/father names) OR "xml" (OPX/Invitae XML). Siblings share the same mother/father; a couple is expressed by a shared child. With a JSON dataset the generated OPX XML is also returned so it can be edited and re-rendered via "xml".',
        GenerateSchema,
        { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        async ({ dataset, ...rest }) =>
            generatePedigree(
                {
                    ...rest,
                    ...(dataset && { dataset: dataset as Individual[] }),
                },
                renderer,
            ),
    );

    return server;
}

async function main(): Promise<void> {
    renderer.prepare();
    const shutdown = (): void => {
        void renderer.close().finally(() => process.exit(0));
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);

    const mode = process.env.MCP_TRANSPORT || 'stdio';
    if (mode === 'http' || mode === 'streamable-http') {
        // Native single-process streamable-HTTP (no supergateway). Stateless tool
        // server → fresh server + transport per POST.
        const host = process.env.MCP_HOST || '127.0.0.1';
        const port = parseInt(process.env.MCP_PORT || '8000', 10);
        const httpServer = createHttpServer((req, res) => {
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
                const chunks: Buffer[] = [];
                for await (const chunk of req) chunks.push(chunk as Buffer);
                let body: unknown;
                try {
                    const raw = Buffer.concat(chunks).toString('utf8');
                    body = raw ? JSON.parse(raw) : undefined;
                } catch {
                    res.statusCode = 400;
                    res.setHeader('Content-Type', 'application/json');
                    res.end(
                        JSON.stringify({
                            jsonrpc: '2.0',
                            error: { code: -32700, message: 'Parse error' },
                            id: null,
                        }),
                    );
                    return;
                }
                const server = createServer();
                const transport = new StreamableHTTPServerTransport({
                    sessionIdGenerator: undefined,
                });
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
        httpServer.listen(port, host, () =>
            console.error(
                `Pedigree MCP server on http://${host}:${port}/mcp (stateless)`,
            ),
        );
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
