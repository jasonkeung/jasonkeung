declare module 'node:test' {
  export default function test(name: string, fn: () => void | Promise<void>): void;
}

declare module 'node:assert/strict' {
  interface AssertStrict {
    equal<T>(actual: unknown, expected: T, message?: string): asserts actual is T;
    deepEqual(actual: unknown, expected: unknown, message?: string): void;
    ok(value: unknown, message?: string): asserts value;
  }
  const assert: AssertStrict;
  export default assert;
}

declare namespace NodeJS {
  interface WritableStreamLike {
    write(chunk: string): boolean;
  }
  interface ProcessLike {
    readonly argv: readonly string[];
    exitCode?: number;
    readonly stdout: WritableStreamLike;
    readonly stderr: WritableStreamLike;
  }
}

declare const process: NodeJS.ProcessLike;

interface FetchResponseLike {
  readonly ok: boolean;
  readonly status: number;
  json(): Promise<unknown>;
}

interface AbortSignalLike {
  readonly aborted: boolean;
}

declare class AbortController {
  readonly signal: AbortSignalLike;
  abort(): void;
}

declare function fetch(
  url: string,
  init?: {
    readonly method?: string;
    readonly headers?: Readonly<Record<string, string>>;
    readonly signal?: AbortSignalLike;
  },
): Promise<FetchResponseLike>;

declare function setTimeout(callback: () => void, ms: number): number;
declare function clearTimeout(id: number): void;
