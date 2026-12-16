import type { ExcelMenuData } from '@/types/menu';

// Name-length rules the new POS validator enforces. Lengths are measured on the trimmed string.
export function findNameLengthProblems(data: ExcelMenuData): string[] {
  const problems: string[] = [];
  const label = (kind: string, name: string) => `${kind} "${name.trim().slice(0, 30)}${name.trim().length > 30 ? '…' : ''}"`;
  const range = (kind: string, owner: string, field: string, value: string | undefined, min: number, max: number) => {
    const len = (value ?? '').trim().length;
    if (len < min || len > max) problems.push(`${label(kind, owner)}: ${field} must be ${min}–${max} characters`);
  };
  // multiName: blank fails, >40 fails, <2 fails unless all digits.
  const multiName = (kind: string, field: string, value: string | undefined) => {
    const v = (value ?? '').trim();
    if (!v || v.length > 40 || (v.length < 2 && !/^\d+$/.test(v))) {
      problems.push(`${label(kind, v)}: ${field} must be 2–40 characters (a single digit is allowed)`);
    }
  };

  for (const m of data.menus) {
    range('Menu', m.menuName, 'menuName', m.menuName, 1, 30);
    range('Menu', m.menuName, 'posDisplayName', m.posDisplayName, 2, 60);
  }
  for (const c of data.categories) {
    multiName('Category', 'categoryName', c.categoryName);
    range('Category', c.categoryName, 'posDisplayName', c.posDisplayName, 2, 60);
    range('Category', c.categoryName, 'kdsDisplayName', c.kdsDisplayName, 2, 40);
  }
  for (const i of data.items) {
    range('Item', i.itemName, 'itemName', i.itemName, 2, 60);
    range('Item', i.itemName, 'posDisplayName', i.posDisplayName, 2, 60);
    range('Item', i.itemName, 'kdsName', i.kdsName, 2, 40);
  }
  for (const m of data.modifiers) {
    multiName('Modifier', 'modifierName', m.modifierName);
    range('Modifier', m.modifierName, 'posDisplayName', m.posDisplayName, 2, 60);
  }
  return problems;
}
