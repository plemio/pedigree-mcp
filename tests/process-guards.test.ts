import { describe, it, expect } from 'vitest';
import { EventEmitter } from 'node:events';
import { installProcessGuards } from '../src/process-guards.js';

describe('process guards', () => {
    it('logs an unhandled rejection to stderr and keeps serving', () => {
        const proc = new EventEmitter();
        const logs: string[] = [];
        let fatal = 0;
        installProcessGuards(
            proc,
            m => logs.push(m),
            () => fatal++,
        );
        proc.emit('unhandledRejection', new Error('boom'), Promise.resolve());
        expect(logs.join(' ')).toMatch(/unhandled rejection[\s\S]*boom/i);
        expect(fatal).toBe(0);
    });

    it('logs an uncaught exception and asks for a graceful fatal exit exactly once', () => {
        const proc = new EventEmitter();
        const logs: string[] = [];
        let fatal = 0;
        installProcessGuards(
            proc,
            m => logs.push(m),
            () => fatal++,
        );
        proc.emit('uncaughtException', new Error('bad state'));
        proc.emit('uncaughtException', new Error('again'));
        expect(logs.join(' ')).toMatch(/uncaught exception[\s\S]*bad state/i);
        expect(fatal).toBe(1);
    });
});
