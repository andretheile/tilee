// What a file from a mail is, told by its own bytes: its name and the type the mail gives it are the
// sender's words. Only the kinds a person means when they say "the file in the mail" are known here:
// spreadsheets, a table as text, a calendar, a PDF, a picture. Everything else is null: an archive, a web
// page, a program, a document of another kind, a workbook that carries macros by its kind (.xlsm).
//
// Nothing is unpacked and nothing of the content is parsed: a signature at the start; for the two kinds
// that share theirs with others (a ZIP file, Microsoft's compound file) the names of the parts inside;
// and for text, which has no mark of its own, how its first lines look, and there alone the name counts too.

export type FileKind = 'xlsx' | 'xls' | 'ods' | 'csv' | 'ics' | 'pdf' | 'jpg' | 'png' | 'gif' | 'webp' | 'heic' | 'avif';

/** The endings a file of each kind may keep; the first is the one it gets when it has another. */
const ENDINGS: Readonly<Record<FileKind, readonly string[]>> = {
  xlsx: ['xlsx'], xls: ['xls'], ods: ['ods'], csv: ['csv', 'tsv'], ics: ['ics'], pdf: ['pdf'],
  jpg: ['jpg', 'jpeg'], png: ['png'], gif: ['gif'], webp: ['webp'], heic: ['heic', 'heif'], avif: ['avif'],
};
const KNOWN_ENDINGS = new Set([...Object.values(ENDINGS).flat(), 'txt', 'tab']);

/** How much of a text is looked at, and how many of its lines. */
const TEXT_LOOK = 64 * 1024;
const LINES_LOOK = 50;
/** A ZIP file's list of parts: at most so many are looked at (a workbook has a few dozen). */
const PARTS_MAX = 10_000;

const COMPOUND = Buffer.from('d0cf11e0a1b11ae1', 'hex');
const ODS_TYPE = 'application/vnd.oasis.opendocument.spreadsheet';

/** The names of the parts of a ZIP file, from the list at its end; null when it has none that can be followed. */
function zipParts(b: Buffer): Set<string> | null {
  // The end record: 22 bytes, and a comment of at most 65,535.
  const end = b.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
  if (end < 0 || end + 22 > b.length || b.length - end > 22 + 0xffff) return null;
  const count = b.readUInt16LE(end + 10);
  let at = b.readUInt32LE(end + 16);
  const names = new Set<string>();
  for (let n = 0; n < count && n < PARTS_MAX; n++) {
    if (at + 46 > end || b.readUInt32LE(at) !== 0x02014b50) return null;
    const length = b.readUInt16LE(at + 28);
    names.add(b.toString('latin1', at + 46, at + 46 + length));
    at += 46 + length + b.readUInt16LE(at + 30) + b.readUInt16LE(at + 32);
  }
  return names;
}

function zipKind(b: Buffer): FileKind | null {
  const parts = zipParts(b);
  if (!parts) return null;
  if (parts.has('[Content_Types].xml') && parts.has('xl/workbook.xml')) return [...parts].some((p) => /vbaProject|macrosheets/i.test(p)) ? null : 'xlsx';
  // OpenDocument says its type in its first part, unpacked: 30 bytes of header, the name, the type.
  if (b.toString('latin1', 30, 38) === 'mimetype' && b.toString('latin1', 38 + b.readUInt16LE(28)).startsWith(ODS_TYPE)) {
    const after = b.toString('latin1', 38 + b.readUInt16LE(28) + ODS_TYPE.length, 38 + b.readUInt16LE(28) + ODS_TYPE.length + 1);
    return after === '-' ? null : 'ods';
  }
  return null;
}

/** Whether Microsoft's compound file names a stream or folder so: an entry of 128 bytes, its name in UTF-16 with its length after it. */
function compoundNames(b: Buffer, name: string): boolean {
  const wanted = Buffer.from(`${name}\0`, 'utf16le');
  for (let at = b.indexOf(wanted, 512); at >= 0; at = b.indexOf(wanted, at + 2)) {
    if (at % 128 === 0 && at + 128 <= b.length && b.readUInt16LE(at + 64) === wanted.length && (b[at + 66] === 1 || b[at + 66] === 2)) return true;
  }
  return false;
}

function compoundKind(b: Buffer): FileKind | null {
  // The same container holds Word's and PowerPoint's old files, mails and installers; and a workbook with a password.
  const workbook = compoundNames(b, 'Workbook') || compoundNames(b, 'Book');
  return workbook && !['WordDocument', 'PowerPoint Document', 'EncryptedPackage', '__properties_version1.0'].some((name) => compoundNames(b, name)) ? 'xls' : null;
}

/** The start of a file as text, or null when it is none: UTF-8, UTF-16 with its mark, or one byte a letter, without control characters. */
function textStart(b: Buffer): string | null {
  const start = b.subarray(0, TEXT_LOOK);
  const utf16 = start[0] === 0xff && start[1] === 0xfe;
  const text = (utf16 ? start.toString('utf16le') : start.toString('utf8')).replace(/^\ufeff/, '');
  // eslint-disable-next-line no-control-regex
  return /[\u0000-\u0008\u000b\u000e-\u001f\u007f]/.test(text) ? null : text;
}

function textKind(b: Buffer, name: string): FileKind | null {
  const text = textStart(b)?.trimStart();
  if (!text) return null;
  if (/^BEGIN:VCALENDAR\r?\n/i.test(text)) return 'ics';
  // A web page, a drawing or other markup, a script, PostScript: never a table, whatever separates its words.
  if (/^(<|#!|%!|\{|\[)/.test(text) || !/\.(csv|tsv|tab|txt|xls)$/i.test(name)) return null;
  const lines = text.split(/\r\n|\r|\n/);
  // The last line of a longer file may be cut.
  const looked = (b.length > TEXT_LOOK ? lines.slice(0, -1) : lines).filter((l) => l.trim()).slice(0, LINES_LOOK);
  return [';', ',', '\t'].some((sep) => looked.filter((l) => l.includes(sep)).length * 2 >= looked.length && looked.length > 0) ? 'csv' : null;
}

/** The kind of a file, or null when it is none of those taken. `name` is the sender's, and says something only of a text. */
export function fileKind(b: Buffer, name: string): FileKind | null {
  const ascii = (from: number, text: string) => b.toString('latin1', from, from + text.length) === text;
  if (ascii(0, '%PDF-')) return 'pdf';
  if (ascii(0, '\x89PNG\r\n\x1a\n')) return 'png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (ascii(0, 'GIF87a') || ascii(0, 'GIF89a')) return 'gif';
  if (ascii(0, 'RIFF') && ascii(8, 'WEBP')) return 'webp';
  if (ascii(4, 'ftyp')) {
    const brand = b.toString('latin1', 8, 12);
    return /^(heic|heix|heim|heis|mif1)$/.test(brand) ? 'heic' : brand === 'avif' ? 'avif' : null;
  }
  if (ascii(0, 'PK\x03\x04')) return zipKind(b);
  if (b.subarray(0, 8).equals(COMPOUND)) return compoundKind(b);
  return textKind(b, name);
}

/**
 * The name a file of `kind` is kept under: the sender's, with the ending of what the file is. One of
 * another kind known here is replaced ("plan.xls" that is an .xlsx), any other stays before the right
 * one ("plan.exe" is "plan.exe.xlsx"), and a file without a name is "attachment".
 */
export function nameOfKind(name: string, kind: FileKind): string {
  const plain = name.trim() || 'attachment';
  const dot = plain.lastIndexOf('.');
  const ending = dot > 0 ? plain.slice(dot + 1).toLowerCase() : '';
  if (ENDINGS[kind].includes(ending)) return plain;
  return `${KNOWN_ENDINGS.has(ending) ? plain.slice(0, dot) : plain}.${ENDINGS[kind][0]}`;
}
