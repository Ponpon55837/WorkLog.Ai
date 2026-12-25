import { createReadStream } from "node:fs";
import type { Readable } from "node:stream";
import { Transform, pipeline } from "node:stream";
import { createZstdDecompress } from "node:zlib";
import { codexFileId } from "./codex.js";

interface RolloutStreamOptions {
  /** Byte offset into a plain file; ignored for a compressed archive, which is always read from its first byte. */
  start?: number;
  encoding?: "utf8";
  highWaterMark?: number;
}

const COMPRESSED_SUFFIX = ".zst";

const ZSTD_MAGIC = 0xfd2fb528;
const ZSTD_SKIPPABLE_MASK = 0xfffffff0;
const ZSTD_SKIPPABLE_MAGIC = 0x184d2a50;
const ZSTD_DICTIONARY_ID_BYTES = [0, 1, 2, 4];
const ZSTD_CONTENT_SIZE_BYTES = [0, 2, 4, 8];

type FrameState =
  "magic" | "descriptor" | "header" | "block-header" | "block-body" | "checksum" | "skip-size" | "skip-body";

/**
 * Node's Zstandard decoder ends quietly on input that stops in the middle of a frame. This walks only the frame
 * structure of the compressed bytes (headers and block sizes, no decoding) so a cut-off archive can be told from a
 * finished one.
 */
class ZstdFrameWalker {
  private state: FrameState = "magic";
  private head: number[] = [];
  private skip = 0;
  private checksum = false;
  private frames = 0;
  private headerRest = 0;
  private last = false;

  get complete(): boolean {
    return this.state === "magic" && this.head.length === 0 && this.frames > 0;
  }

  push(chunk: Buffer): void {
    let at = 0;
    while (at < chunk.length) {
      if (this.skip > 0) {
        const take = Math.min(this.skip, chunk.length - at);
        this.skip -= take;
        at += take;
        if (this.skip === 0) this.afterBody();
        continue;
      }
      this.head.push(chunk[at] as number);
      at += 1;
      this.afterByte();
    }
  }

  private afterByte(): void {
    const need = this.headBytes();
    if (this.head.length < need) return;
    const bytes = this.head;
    this.head = [];
    const little = (): number => bytes.reduce((sum, byte, index) => sum + byte * 2 ** (8 * index), 0);
    switch (this.state) {
      case "magic": {
        const magic = little();
        if (magic === ZSTD_MAGIC) this.state = "descriptor";
        else if ((magic & ZSTD_SKIPPABLE_MASK) >>> 0 === ZSTD_SKIPPABLE_MAGIC) this.state = "skip-size";
        else throw new Error("Not a Zstandard frame.");
        return;
      }
      case "descriptor": {
        const flags = bytes[0] as number;
        const single = (flags & 0x20) !== 0;
        this.checksum = (flags & 0x04) !== 0;
        const content = single && flags >> 6 === 0 ? 1 : (ZSTD_CONTENT_SIZE_BYTES[flags >> 6] as number);
        this.headerRest = (single ? 0 : 1) + (ZSTD_DICTIONARY_ID_BYTES[flags & 0x03] as number) + content;
        this.state = this.headerRest > 0 ? "header" : "block-header";
        return;
      }
      case "header":
        this.state = "block-header";
        return;
      case "block-header": {
        const header = little();
        const type = (header >> 1) & 0x03;
        const size = header >>> 3;
        this.last = (header & 1) === 1;
        this.skip = type === 1 ? 1 : size;
        this.state = "block-body";
        if (this.skip === 0) this.afterBody();
        return;
      }
      case "checksum":
        this.finishFrame();
        return;
      case "skip-size":
        this.skip = little();
        this.state = "skip-body";
        if (this.skip === 0) this.afterBody();
        return;
      default:
        return;
    }
  }

  private headBytes(): number {
    switch (this.state) {
      case "magic":
      case "checksum":
      case "skip-size":
        return 4;
      case "header":
        return this.headerRest;
      case "block-header":
        return 3;
      default:
        return 1;
    }
  }

  private afterBody(): void {
    if (this.state === "skip-body") this.finishFrame();
    else if (!this.last) this.state = "block-header";
    else if (this.checksum) this.state = "checksum";
    else this.finishFrame();
  }

  private finishFrame(): void {
    this.frames += 1;
    this.state = "magic";
  }
}

/** Codex compresses inactive rollouts to `rollout-*.jsonl.zst` (Zstandard of the same bytes). */
export function isCompressedRollout(path: string): boolean {
  return path.endsWith(COMPRESSED_SUFFIX);
}

/** While Codex compresses a rollout, the plain file and its archive coexist: the plain one is the one counted. */
export function withoutCompressedTwins<T extends { file: string }>(plan: T[]): T[] {
  const plainIds = new Set<string>();
  for (const { file } of plan) {
    const id = isCompressedRollout(file) ? null : codexFileId(file);
    if (id !== null) plainIds.add(id.toLowerCase());
  }
  return plan.filter(({ file }) => {
    if (!isCompressedRollout(file)) return true;
    const id = codexFileId(file);
    return id === null || !plainIds.has(id.toLowerCase());
  });
}

/**
 * Opens a rollout or session log as a stream of its (decompressed) bytes, or of utf8 strings with `encoding`.
 * A damaged archive makes the stream emit an error, so a reader can tell it from a clean end.
 */
export function openRolloutStream(path: string, options: RolloutStreamOptions = {}): Readable {
  const { start, encoding, highWaterMark } = options;
  if (!isCompressedRollout(path)) {
    return createReadStream(path, {
      ...(start === undefined ? {} : { start }),
      ...(encoding ? { encoding } : {}),
      ...(highWaterMark === undefined ? {} : { highWaterMark }),
    });
  }
  const source = createReadStream(path, highWaterMark === undefined ? {} : { highWaterMark });
  const decoded = createZstdDecompress(highWaterMark === undefined ? {} : { chunkSize: highWaterMark });
  const walker = new ZstdFrameWalker();
  // Pass-through taps: the first watches the compressed bytes, the last fails the stream when they ended mid-frame,
  // after every byte decoded so far has been delivered.
  const tap = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      try {
        walker.push(chunk);
        done(null, chunk);
      } catch (error) {
        done(error as Error);
      }
    },
  });
  const verify = new Transform({
    transform: (chunk: Buffer, _encoding, done) => done(null, chunk),
    flush: (done) => done(walker.complete ? null : new Error("Compressed rollout ends before its last frame.")),
  });
  pipeline(source, tap, decoded, verify, () => undefined);
  if (encoding) verify.setEncoding(encoding);
  return verify;
}
