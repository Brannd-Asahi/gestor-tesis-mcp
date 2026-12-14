// Extracción de texto y metadatos sugeridos desde un PDF.
// Los metadatos extraídos son HEURÍSTICOS: se devuelven como "sugeridos" y el
// usuario (o el modelo) debe confirmarlos antes de citar en un trabajo real.
import fs from 'node:fs';
import { PDFParse } from 'pdf-parse';

const MAX_BYTES = 25 * 1024 * 1024;

export function esPdfValido(buffer) {
  return buffer.length > 8 && buffer.subarray(0, 5).toString('latin1') === '%PDF-';
}

export async function extraerPdf(rutaAbsoluta) {
  const stat = fs.statSync(rutaAbsoluta);
  if (stat.size > MAX_BYTES) throw new Error(`El PDF supera el máximo permitido (${MAX_BYTES / 1024 / 1024} MB).`);
  const data = fs.readFileSync(rutaAbsoluta);
  if (!esPdfValido(data)) throw new Error('El archivo no es un PDF válido (cabecera %PDF- ausente).');

  const parser = new PDFParse({ data: new Uint8Array(data) });
  try {
    const info = await parser.getInfo().catch(() => ({}));
    const texto = await parser.getText();
    const paginas = texto.pages.map((p) => limpiar(p.text));
    const sugeridos = adivinarMetadatos(paginas, info?.info ?? {});
    return { paginas, n_paginas: paginas.length, sugeridos };
  } finally {
    await parser.destroy().catch(() => {});
  }
}

function limpiar(t) {
  return (t || '')
    .replace(/\u0000/g, '')
    .replace(/-\n(?=\p{Ll})/gu, '') // palabras cortadas por guion al final de línea
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const DOI_RE = /\b(10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+[A-Za-z0-9])/;

export function adivinarMetadatos(paginas, info = {}) {
  const p1 = paginas[0] || '';
  const lineas = p1.split('\n').map((l) => l.trim()).filter(Boolean);
  const doi = (p1.match(DOI_RE) || paginas.slice(0, 2).join('\n').match(DOI_RE) || [])[1]?.replace(/[.,;]+$/, '');

  const titulo = (info.Title && info.Title.trim().length > 4 ? info.Title.trim() : null) || lineas.slice(0, 2).find((l) => l.length > 8 && l.length < 200) || null;

  let autores = [];
  if (info.Author && info.Author.trim()) autores = separarAutores(info.Author);
  else {
    const iTitulo = titulo ? lineas.findIndex((l) => l.includes(titulo.slice(0, 20))) : -1;
    const cand = lineas[iTitulo + 1];
    if (cand && cand.length < 120 && !/resumen|abstract|universidad|institut/i.test(cand)) autores = separarAutores(cand);
  }

  const anios = [...p1.matchAll(/\b(19[5-9]\d|20[0-3]\d)\b/g)].map((m) => Number(m[1]));
  const anioInfo = info.CreationDate ? Number(String(info.CreationDate).match(/(\d{4})/)?.[1]) : null;
  const anio = anios.length ? Math.max(...anios.filter((a) => a <= new Date().getFullYear() + 1), 0) || null : anioInfo;

  const m = p1.match(/(?:^|\n)\s*(resumen|abstract)\s*[:.\-—]?\s*\n?([\s\S]{80,1800}?)(?:\n\s*(?:palabras clave|keywords?|introducci[oó]n|1\.?\s+introduction)\b|$)/i);
  const resumen = m ? m[2].replace(/\s*\n\s*/g, ' ').trim() : null;

  const kw = p1.match(/(?:palabras clave|keywords?)\s*[:\-—]\s*([^\n]{3,200})/i);
  const temas = kw ? kw[1].split(/[;,·]/).map((s) => s.trim().toLowerCase()).filter((s) => s && s.length < 40) : [];

  const idioma = detectarIdioma(paginas.slice(0, 3).join(' '));
  return { titulo, autores, anio: anio || anioInfo || null, doi: doi || null, resumen, temas, idioma };
}

function separarAutores(texto) {
  return texto
    .split(/\s*(?:;|,\s+(?=[A-ZÁÉÍÓÚÑ])|\sy\s|\sand\s|&)\s*/)
    .map((s) => s.replace(/[\d*†‡§¹²³]+/g, '').trim())
    .filter((s) => s.length > 2 && s.length < 60 && /\p{L}/u.test(s))
    .slice(0, 12)
    .map((nombreCompleto) => {
      if (nombreCompleto.includes(',')) {
        const [apellido, ...resto] = nombreCompleto.split(',');
        return { apellido: apellido.trim(), nombre: resto.join(' ').trim() };
      }
      // Heurística para nombres hispanos: "Nombre Apellido1 Apellido2" (3 palabras → 1+2; 4 → 2+2).
      // Es solo una sugerencia: se debe verificar.
      const partes = nombreCompleto.split(/\s+/);
      if (partes.length === 1) return { apellido: partes[0], nombre: '' };
      const cortes = partes.length === 2 ? 1 : partes.length === 3 ? 1 : partes.length - 2;
      return { apellido: partes.slice(cortes).join(' '), nombre: partes.slice(0, cortes).join(' ') };
    });
}

function detectarIdioma(texto) {
  const t = ` ${texto.toLowerCase().slice(0, 4000)} `;
  const es = (t.match(/ (el|la|los|las|de|que|para|con|una|por|se|del) /g) || []).length;
  const en = (t.match(/ (the|of|and|to|in|is|for|with|that|are|this) /g) || []).length;
  return es > en ? 'es' : en > es ? 'en' : null;
}
