export interface ProcessLike {
    on(event: 'unhandledRejection', cb: (reason: unknown) => void): unknown;
    on(event: 'uncaughtException', cb: (error: Error) => void): unknown;
}

const describe = (e: unknown): string =>
    e instanceof Error ? (e.stack ?? e.message) : String(e);

/**
 * Nothing is swallowed silently:
 * - an unhandled rejection is logged and the daemon keeps serving (the failing request has already been answered or dropped);
 * - an uncaught exception leaves the process in an unknown state, so it is logged and a graceful fatal exit is requested once
 *   (the supervisor restarts the daemon).
 */
export function installProcessGuards(
    proc: ProcessLike,
    log: (message: string) => void,
    onFatal: () => void,
): void {
    let fatal = false;
    proc.on('unhandledRejection', reason =>
        log(`pedigree-mcp: unhandled rejection: ${describe(reason)}`),
    );
    proc.on('uncaughtException', error => {
        log(`pedigree-mcp: uncaught exception: ${describe(error)}`);
        if (fatal) return;
        fatal = true;
        onFatal();
    });
}
