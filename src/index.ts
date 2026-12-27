// ── DPUse Framework
import type { RustCore } from '@dpuse/dpuse-reader-shared/rust';
import { auditStream, convertStream, parsePreview, parseStream } from '@dpuse/dpuse-reader-shared/rust';
import type { AuditStreamOptions, ConvertedRecordsChunk, ConvertStreamOptions, ParsedRecordsChunk, ParsePreviewOptions } from '@dpuse/dpuse-shared';
import type { ParsePreviewResult, ParserInterface, ParseStreamOptions, ParseStreamSummary, StreamAudit, ToolConfig } from '@dpuse/dpuse-shared';

// ── Local Framework
import type * as RustModule from '../rust/dpuse_tool_rust_csv_core_parser/pkg/dpuse_tool_rust_csv_core_parser.js';

// ── Types ────────────────────────────────────────────────────────────────────────────────────────────────────────────

type RustBindings = typeof RustModule;

// Which of the Rust core's two readers splits the text into records. Both give the same records, counts and issues.
export type ReaderId = 'csvCore' | 'simdCsv';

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
 * which every browser supports. A reader id picks the reader: 'csvCore' reads every value with the 'csv-core' crate, and
 * 'simdCsv' splits whole lines with the 'simd-csv' crate and leaves 'csv-core' only what that cannot read. A read's own
 * 'readerId' option is used when it names one of the two, and otherwise the one the tool was constructed with. Handing
 * the bytes to the core and unpacking what it hands back is 'dpuse-reader-shared', which every Rust parser tool shares.
 */
export class Tool implements ParserInterface {
    private readonly defaultReaderId;
    private readonly toolConfigs;
    readonly config = config;

    constructor(toolConfigs: ToolConfig[], readerId: ReaderId = 'csvCore') {
        this.toolConfigs = toolConfigs;
        this.defaultReaderId = readerId;
    }

    /**
     * Parse stream. Reads delimited text from the stream. The caller owns the stream and its fetch, so a failed fetch is
     * the caller's to report. Aborting the signal stops the read and rejects with the signal's reason.
     */
    async *parseStream(stream: ReadableStream<Uint8Array>, options: ParseStreamOptions): AsyncGenerator<ParsedRecordsChunk, ParseStreamSummary, undefined> {
        return yield* parseStream(await loadRustCore(this.usesSimd(options.readerId)), this.toolConfigs, stream, options);
    }

    /**
     * Parse preview. Reads the preview's bytes the same way as 'parseStream'. A record with a malformed value is left out
     * and reported as an issue. A quote left open at the end of a preview cut short is a value the preview stopped in,
     * not an issue.
     */
    async parsePreview(bytes: Uint8Array, options: ParsePreviewOptions): Promise<ParsePreviewResult> {
        return await parsePreview(await loadRustCore(this.usesSimd(undefined)), this.toolConfigs, bytes, options);
    }

    /**
     * Audit stream. Reads delimited text as 'parseStream' does, but counts every value into its column's audit inside
     * WebAssembly, so no value crosses into JavaScript. Yields how many records each slice of the stream completed, and
     * reads no further until the next is asked for. Returns the audit for the caller to complete.
     */
    async *auditStream(stream: ReadableStream<Uint8Array>, options: AuditStreamOptions): AsyncGenerator<{ recordCount: number }, StreamAudit, undefined> {
        return yield* auditStream(await loadRustCore(this.usesSimd(options.readerId)), this.toolConfigs, stream, options);
    }

    /**
     * Convert stream. Reads delimited text as 'parseStream' does, and reads each value as its column's audited type
     * inside WebAssembly. Yields the records of each slice of the stream a column at a time, so a load is handed typed
     * arrays rather than text.
     */
    async *convertStream(stream: ReadableStream<Uint8Array>, options: ConvertStreamOptions): AsyncGenerator<ConvertedRecordsChunk, ParseStreamSummary, undefined> {
        return yield* convertStream(await loadRustCore(this.usesSimd(options.readerId)), this.toolConfigs, stream, options);
    }

    // A reader id from a read's options is one the user chose for some parser, so one this tool does not have is left
    // for the tool's own.
    private usesSimd(readerId: string | undefined): boolean {
        return (readerId === 'csvCore' || readerId === 'simdCsv' ? readerId : this.defaultReaderId) === 'simdCsv';
    }
}

// ── Helpers ──────────────────────────────────────────────────────────────────────────────────────────────────────────

// The Rust core as 'dpuse-reader-shared' reads with it, with the reader a read asked for.
async function loadRustCore(shouldUseSimd: boolean): Promise<RustCore> {
    const { createRecordAuditor, createRecordConverter, RecordReader } = await loadRustBindings();
    return {
        constructRecordAuditor: (delimiter, shouldHoldLeadingRecord) => createRecordAuditor(delimiter, shouldUseSimd, shouldHoldLeadingRecord),
        constructRecordConverter: (delimiter, hasHeaders, kinds, sourceIndexes, recordsPerChunk) =>
            createRecordConverter(delimiter, shouldUseSimd, hasHeaders, kinds, sourceIndexes, recordsPerChunk),
        constructRecordParser: (delimiter) => new RecordReader(delimiter, shouldUseSimd)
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
