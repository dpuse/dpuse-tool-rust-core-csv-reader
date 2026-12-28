// ── DPUse Framework
import type { RustCore } from '@dpuse/dpuse-reader-shared/rust';
import { auditStream, convertStream, parsePreview, parseStream } from '@dpuse/dpuse-reader-shared/rust';
import type { AuditStreamOptions, ConvertedRecordsChunk, ConvertStreamOptions, ParsedRecordsChunk, ParsePreviewOptions } from '@dpuse/dpuse-shared';
import type { ParsePreviewResult, ParserInterface, ParseStreamOptions, ParseStreamSummary, StreamAudit, ToolConfig } from '@dpuse/dpuse-shared';

// ── Local Framework
import type * as RustModule from '../rust/dpuse_tool_rust_csv_core_parser/pkg/dpuse_tool_rust_csv_core_parser.js';

// ── Types ────────────────────────────────────────────────────────────────────────────────────────────────────────────

type RustBindings = typeof RustModule;

// ── Constants ────────────────────────────────────────────────────────────────────────────────────────────────────────

export const config = {
    id: 'rust-csv-core',
    name: 'Rust Core CSV',
    version: '0.1.0'
} as const;

// ── State ────────────────────────────────────────────────────────────────────────────────────────────────────────────

const state: { rustBindingsPromise: Promise<RustBindings> | undefined } = {
    rustBindingsPromise: undefined
};

// ── Tools ────────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Parses delimited text with a Rust core compiled to WebAssembly. The stream's bytes are handed over a slice at a time,
 * which every browser supports, and the core reads every value with the 'csv-core' crate. Handing the bytes to the core
 * and unpacking what it hands back is 'dpuse-reader-shared', which every Rust parser tool shares.
 */
export class Tool implements ParserInterface {
    private readonly toolConfigs;
    readonly config = config;

    constructor(toolConfigs: ToolConfig[]) {
        this.toolConfigs = toolConfigs;
    }

    /**
     * Parse stream. Reads delimited text from the stream. The caller owns the stream and its fetch, so a failed fetch is
     * the caller's to report. Aborting the signal stops the read and rejects with the signal's reason.
     */
    async *parseStream(stream: ReadableStream<Uint8Array>, options: ParseStreamOptions): AsyncGenerator<ParsedRecordsChunk, ParseStreamSummary, undefined> {
        return yield* parseStream(await loadRustCore(), this.toolConfigs, stream, options);
    }

    /**
     * Parse preview. Reads the preview's bytes the same way as 'parseStream'. A record with a malformed value is left out
     * and reported as an issue. A quote left open at the end of a preview cut short is a value the preview stopped in,
     * not an issue.
     */
    async parsePreview(bytes: Uint8Array, options: ParsePreviewOptions): Promise<ParsePreviewResult> {
        return await parsePreview(await loadRustCore(), this.toolConfigs, bytes, options);
    }

    /**
     * Audit stream. Reads delimited text as 'parseStream' does, but counts every value into its column's audit inside
     * WebAssembly, so no value crosses into JavaScript. Yields how many records each slice of the stream completed, and
     * reads no further until the next is asked for. Returns the audit for the caller to complete.
     */
    async *auditStream(stream: ReadableStream<Uint8Array>, options: AuditStreamOptions): AsyncGenerator<{ recordCount: number }, StreamAudit, undefined> {
        return yield* auditStream(await loadRustCore(), this.toolConfigs, stream, options);
    }

    /**
     * Convert stream. Reads delimited text as 'parseStream' does, and reads each value as its column's audited type
     * inside WebAssembly. Yields the records of each slice of the stream a column at a time, so a load is handed typed
     * arrays rather than text.
     */
    async *convertStream(stream: ReadableStream<Uint8Array>, options: ConvertStreamOptions): AsyncGenerator<ConvertedRecordsChunk, ParseStreamSummary, undefined> {
        return yield* convertStream(await loadRustCore(), this.toolConfigs, stream, options);
    }
}

// ── Helpers ──────────────────────────────────────────────────────────────────────────────────────────────────────────

// The Rust core as 'dpuse-reader-shared' reads with it.
async function loadRustCore(): Promise<RustCore> {
    const { createRecordAuditor, createRecordConverter, RecordParser } = await loadRustBindings();
    return {
        constructRecordAuditor: (delimiter, shouldHoldLeadingRecord, { comment, escape, quote }) =>
            createRecordAuditor(delimiter, shouldHoldLeadingRecord, quote, escape, comment),
        constructRecordConverter: (delimiter, hasHeaders, kinds, sourceIndexes, recordsPerChunk, { comment, escape, quote }) =>
            createRecordConverter(delimiter, hasHeaders, kinds, sourceIndexes, recordsPerChunk, quote, escape, comment),
        constructRecordParser: (delimiter, { comment, escape, quote }) => new RecordParser(delimiter, quote, escape, comment)
    };
}

// The WebAssembly loads once, on first use; the promise is kept so callers that arrive together share one load.
async function loadRustBindings(): Promise<RustBindings> {
    state.rustBindingsPromise ??= (async () => {
        const module = await import('../rust/dpuse_tool_rust_csv_core_parser/pkg/dpuse_tool_rust_csv_core_parser.js');
        await module.default();
        return module;
    })();
    return state.rustBindingsPromise;
}
