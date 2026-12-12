import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

function cell(value: string | number | boolean | null | undefined): string {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * Appends rows to a CSV, writing the header first if the file is new. If the file exists with a different
 * header the columns would silently shift, so that is an error.
 */
export function appendCsv(file: string, columns: string[], rows: Array<Record<string, string | number | boolean | null | undefined>>): void {
  mkdirSync(dirname(file), { recursive: true });
  const header = columns.join(',');
  if (!existsSync(file)) {
    writeFileSync(file, `${header}\n`);
  } else {
    const first = readFileSync(file, 'utf8').split('\n', 1)[0];
    if (first !== header) throw new Error(`${file} has a different header than the one being written; move or migrate it.\n have: ${first}\n want: ${header}`);
  }
  appendFileSync(file, rows.map((row) => columns.map((column) => cell(row[column])).join(',')).join('\n') + '\n');
}
