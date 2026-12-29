'use strict';

function safePdfTxt(v, max = 800) {
  return String(v == null ? '' : v)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ' ')
    .trim()
    .slice(0, max);
}

function safePdfFilename(name, fallback = 'dokumen-muda-group.pdf') {
  const cleaned = String(name || fallback)
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!cleaned) return fallback;
  return cleaned.toLowerCase().endsWith('.pdf') ? cleaned : `${cleaned}.pdf`;
}

module.exports = { safePdfTxt, safePdfFilename };
