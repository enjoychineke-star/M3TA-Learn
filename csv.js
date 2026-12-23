// @ts-check
/**
 * M3taLearn — CSV export helper (used by the admin Reports tab).
 *
 * A spreadsheet treats a cell that starts with = + - @ (or a tab / carriage return) as a formula. A school or person
 * could register under a name like "=HYPERLINK(...)", so every text cell that starts that way gets a leading
 * apostrophe, which makes the spreadsheet show it as plain text. Cells with commas, quotes or line breaks are quoted.
 * Real numbers are written as they are. The file starts with a byte-order mark so Excel reads accents correctly.
 */
(() => {
  'use strict';

  /** @param {string | number} value @returns {string} one safe CSV cell */
  function cell(value) {
    let text = typeof value === 'number' ? String(value) : value;
    if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    if (/[",\r\n]/.test(text)) text = `"${text.replace(/"/g, '""')}"`;
    return text;
  }

  /** @param {string[]} columns @param {Array<Array<string | number>>} rows @returns {string} */
  function toCsv(columns, rows) {
    const lines = [columns.map(cell).join(','), ...rows.map((row) => row.map(cell).join(','))];
    return `﻿${lines.join('\r\n')}\r\n`;
  }

  Reflect.set(window, 'M3Csv', Object.freeze({ cell, toCsv }));
})();
