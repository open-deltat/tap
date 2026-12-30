import { Zip, ZipDeflate } from "fflate";

export interface TextFile {
  readonly name: string;
  readonly text: string;
}

/** Little enough that packing it keeps nobody waiting. */
const PIECE = 64 * 1024;

/** `turn` is awaited between pieces, because the same process serves every booking page. */
export async function zipped(files: readonly TextFile[], { at, turn }: { readonly at: number; readonly turn: () => Promise<void> }): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  const failed: { err: Error | null } = { err: null };
  const zip = new Zip((err, chunk) => {
    if (err) failed.err = err;
    else chunks.push(chunk);
  });
  for (const { name, text } of files) {
    const file = new ZipDeflate(name, { level: 6 });
    file.mtime = at;
    zip.add(file);
    const bytes = new TextEncoder().encode(text);
    for (let from = 0; from < bytes.length; from += PIECE) {
      file.push(bytes.subarray(from, from + PIECE));
      await turn();
    }
    file.push(new Uint8Array(0), true);
  }
  zip.end();
  if (failed.err) throw failed.err;
  return Buffer.concat(chunks);
}
