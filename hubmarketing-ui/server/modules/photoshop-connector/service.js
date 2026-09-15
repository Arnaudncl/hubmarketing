import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const LAYER_TYPES = new Set(['text', 'image', 'visibility']);
const TEMPLATE_FILE_EXT = '.template.json';
const DEFAULT_DATASET_COL = 'DATASET_NAME';

export const PHOTOSHOP_TEMPLATE_EXAMPLE = {
  id: 'template_promo_catalogue',
  name: 'Template Promo Catalogue',
  psdTemplatePath: 'C:/Templates/Promo/template-catalogue.psd',
  datasetName: {
    pattern: '{{ref}}_{{id}}',
    fallbackPrefix: 'dataset',
  },
  csv: {
    delimiter: ',',
    includeBom: true,
    datasetNameColumn: DEFAULT_DATASET_COL,
  },
  output: {
    imageDirName: 'images',
    outputDirName: 'output',
    csvFileName: 'photoshop-datasets.csv',
    jsxFileName: 'run-datasets.jsx',
    manifestFileName: 'manifest.json',
    logFileName: 'errors.log',
    generateJsx: true,
  },
  layers: [
    { layer: 'NOM_PRINCIPAL', type: 'text', source: 'name' },
    { layer: 'NOM_SECONDAIRE', type: 'text', source: 'category', fallback: '' },
    { layer: 'PRIX', type: 'text', source: 'priceShop', prefix: '', suffix: ' F' },
    { layer: 'MENTION', type: 'text', source: 'mention', fallback: '' },
    { layer: 'IMAGE_PRODUIT', type: 'image', source: 'imageProxyUrl' },
    { layer: 'BADGE_PROMO', type: 'visibility', source: 'hasPromo', trueValue: 'true', falseValue: 'false' },
  ],
};

function ensureDirSync(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function toSafeSlug(value, fallback = 'item') {
  const raw = String(value ?? '').trim().toLowerCase();
  const slug = raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || fallback;
}

function nowCompact() {
  const d = new Date();
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, '0'),
    String(d.getDate()).padStart(2, '0'),
    '-',
    String(d.getHours()).padStart(2, '0'),
    String(d.getMinutes()).padStart(2, '0'),
    String(d.getSeconds()).padStart(2, '0'),
  ].join('');
}

function normalizeDelimiter(value) {
  const d = String(value ?? ',').trim();
  if (d === ';' || d === '\t' || d === ',') return d;
  return ',';
}

function escapeCsv(value, delimiter) {
  const str = String(value ?? '');
  const mustQuote = str.includes(delimiter) || str.includes('\n') || str.includes('\r') || str.includes('"');
  const escaped = str.replace(/"/g, '""');
  return mustQuote ? `"${escaped}"` : escaped;
}

function buildCsv(columns, rows, delimiter) {
  const header = columns.map((c) => escapeCsv(c, delimiter)).join(delimiter);
  const body = rows.map((row) => columns.map((c) => escapeCsv(row?.[c] ?? '', delimiter)).join(delimiter));
  return [header, ...body].join('\r\n');
}

function isHttpUrl(value) {
  return /^https?:\/\//i.test(String(value || '').trim());
}

function isDataUrl(value) {
  return /^data:/i.test(String(value || '').trim());
}

function normalizePhotoshopPath(filePath) {
  return path.resolve(filePath).replace(/\\/g, '/');
}

function toBool(value) {
  if (typeof value === 'boolean') return value;
  if (value === null || value === undefined) return false;
  const str = String(value).trim().toLowerCase();
  if (!str) return false;
  if (['1', 'true', 'vrai', 'yes', 'oui', 'y', 'on'].includes(str)) return true;
  const n = Number(str.replace(',', '.'));
  return Number.isFinite(n) ? n > 0 : false;
}

function readField(obj, sourcePath) {
  const source = String(sourcePath || '').trim();
  if (!source) return undefined;
  if (source === '$index') return obj?.__index ?? 0;
  const segments = source.split('.').filter(Boolean);
  let cur = obj;
  for (const seg of segments) {
    if (cur === null || cur === undefined) return undefined;
    cur = cur[seg];
  }
  return cur;
}

function applyTextMapping(layer, product) {
  const raw = readField(product, layer.source);
  let out = raw === undefined || raw === null ? '' : String(raw);
  if (!out && layer.fallback !== undefined) out = String(layer.fallback ?? '');
  if (layer.trim !== false) out = out.trim();
  if (layer.textTransform === 'uppercase') out = out.toUpperCase();
  if (layer.textTransform === 'lowercase') out = out.toLowerCase();
  const prefix = layer.prefix !== undefined ? String(layer.prefix) : '';
  const suffix = layer.suffix !== undefined ? String(layer.suffix) : '';
  return `${prefix}${out}${suffix}`;
}

function applyVisibilityMapping(layer, product) {
  const raw = readField(product, layer.source);
  const boolValue = toBool(raw);
  return boolValue
    ? String(layer.trueValue ?? 'true')
    : String(layer.falseValue ?? 'false');
}

function extFromMime(contentType = '') {
  const ct = String(contentType || '').toLowerCase();
  if (ct.includes('png')) return '.png';
  if (ct.includes('webp')) return '.webp';
  if (ct.includes('gif')) return '.gif';
  if (ct.includes('bmp')) return '.bmp';
  return '.jpg';
}

function extFromPathLike(value = '') {
  const clean = String(value || '').split('?')[0].split('#')[0].trim();
  const ext = path.extname(clean).toLowerCase();
  if (!ext || ext.length > 6) return '';
  return ext;
}

function decodeDataUrl(dataUrl) {
  const raw = String(dataUrl || '');
  const match = raw.match(/^data:([^;,]+)?(?:;charset=[^;,]+)?(;base64)?,(.*)$/i);
  if (!match) return null;
  const mime = match[1] || 'application/octet-stream';
  const isBase64 = !!match[2];
  const payload = match[3] || '';
  if (isBase64) {
    return {
      contentType: mime,
      buffer: Buffer.from(payload, 'base64'),
      ext: extFromMime(mime),
    };
  }
  return {
    contentType: mime,
    buffer: Buffer.from(decodeURIComponent(payload), 'utf8'),
    ext: extFromMime(mime),
  };
}

function normalizeLocalPath(value = '') {
  const raw = String(value || '').trim();
  if (!raw) return '';
  if (/^file:\/\//i.test(raw)) {
    try {
      const u = new URL(raw);
      let pathname = decodeURIComponent(u.pathname || '');
      if (/^\/[a-z]:/i.test(pathname)) pathname = pathname.slice(1);
      return path.resolve(pathname);
    } catch {
      return '';
    }
  }
  return path.resolve(raw);
}

async function writeImageAsset(sourceValue, outputDir, outputBaseName) {
  const source = String(sourceValue || '').trim();
  if (!source) {
    throw new Error('IMAGE_SOURCE_EMPTY');
  }
  ensureDirSync(outputDir);

  if (isDataUrl(source)) {
    const parsed = decodeDataUrl(source);
    if (!parsed?.buffer || parsed.buffer.length === 0) throw new Error('IMAGE_DATA_URL_INVALID');
    const ext = parsed.ext || '.jpg';
    const finalPath = path.join(outputDir, `${outputBaseName}${ext}`);
    fs.writeFileSync(finalPath, parsed.buffer);
    return finalPath;
  }

  if (isHttpUrl(source)) {
    const resp = await fetch(source);
    if (!resp.ok) throw new Error(`IMAGE_FETCH_HTTP_${resp.status}`);
    const contentType = String(resp.headers.get('content-type') || '');
    if (!contentType.toLowerCase().startsWith('image/')) throw new Error('IMAGE_FETCH_NOT_IMAGE');
    const ab = await resp.arrayBuffer();
    const buf = Buffer.from(ab);
    if (buf.length === 0) throw new Error('IMAGE_FETCH_EMPTY');
    const ext = extFromPathLike(source) || extFromMime(contentType);
    const finalPath = path.join(outputDir, `${outputBaseName}${ext || '.jpg'}`);
    fs.writeFileSync(finalPath, buf);
    return finalPath;
  }

  const localPath = normalizeLocalPath(source);
  if (!localPath || !fs.existsSync(localPath)) throw new Error('IMAGE_LOCAL_NOT_FOUND');
  const stat = fs.statSync(localPath);
  if (!stat.isFile()) throw new Error('IMAGE_LOCAL_NOT_FILE');
  const ext = extFromPathLike(localPath) || '.jpg';
  const finalPath = path.join(outputDir, `${outputBaseName}${ext}`);
  fs.copyFileSync(localPath, finalPath);
  return finalPath;
}

function renderPattern(pattern, data) {
  const tpl = String(pattern || '').trim();
  if (!tpl) return '';
  return tpl.replace(/\{\{\s*([a-zA-Z0-9_.$-]+)\s*\}\}/g, (_m, token) => {
    const v = readField(data, token);
    return v === undefined || v === null ? '' : String(v);
  });
}

function normalizeTemplate(input = {}) {
  const id = toSafeSlug(input.id || input.name || `template-${crypto.randomUUID().slice(0, 8)}`, 'template');
  const layersRaw = Array.isArray(input.layers) ? input.layers : [];
  const layers = layersRaw
    .map((layer, index) => ({
      layer: String(layer?.layer || '').trim(),
      type: String(layer?.type || '').trim().toLowerCase(),
      source: String(layer?.source || '').trim(),
      fallback: layer?.fallback ?? '',
      prefix: layer?.prefix ?? '',
      suffix: layer?.suffix ?? '',
      textTransform: String(layer?.textTransform || '').trim().toLowerCase(),
      trim: layer?.trim !== false,
      trueValue: layer?.trueValue,
      falseValue: layer?.falseValue,
      index,
    }))
    .filter((layer) => layer.layer && LAYER_TYPES.has(layer.type) && layer.source);

  if (!layers.length) {
    throw new Error('Template invalide: aucun mapping de calque valide.');
  }

  return {
    id,
    name: String(input.name || id),
    psdTemplatePath: String(input.psdTemplatePath || '').trim(),
    datasetName: {
      pattern: String(input?.datasetName?.pattern || '').trim(),
      source: String(input?.datasetName?.source || '').trim(),
      fallbackPrefix: String(input?.datasetName?.fallbackPrefix || 'dataset').trim() || 'dataset',
    },
    csv: {
      delimiter: normalizeDelimiter(input?.csv?.delimiter),
      includeBom: input?.csv?.includeBom !== false,
      datasetNameColumn: String(input?.csv?.datasetNameColumn || DEFAULT_DATASET_COL).trim() || DEFAULT_DATASET_COL,
    },
    output: {
      runsRootDir: String(input?.output?.runsRootDir || '').trim(),
      imageDirName: String(input?.output?.imageDirName || 'images').trim() || 'images',
      outputDirName: String(input?.output?.outputDirName || 'output').trim() || 'output',
      csvFileName: String(input?.output?.csvFileName || 'photoshop-datasets.csv').trim() || 'photoshop-datasets.csv',
      jsxFileName: String(input?.output?.jsxFileName || 'run-datasets.jsx').trim() || 'run-datasets.jsx',
      manifestFileName: String(input?.output?.manifestFileName || 'manifest.json').trim() || 'manifest.json',
      logFileName: String(input?.output?.logFileName || 'errors.log').trim() || 'errors.log',
      generateJsx: input?.output?.generateJsx !== false,
    },
    layers,
    raw: input,
  };
}

function buildDatasetName(template, product, index) {
  if (template.datasetName.pattern) {
    const fromPattern = renderPattern(template.datasetName.pattern, product).trim();
    if (fromPattern) return fromPattern;
  }
  if (template.datasetName.source) {
    const fromField = readField(product, template.datasetName.source);
    if (fromField !== undefined && fromField !== null && String(fromField).trim()) {
      return String(fromField).trim();
    }
  }
  const ref = readField(product, 'displayRef') || readField(product, 'ref') || readField(product, 'id');
  if (ref !== undefined && ref !== null && String(ref).trim()) return String(ref).trim();
  return `${template.datasetName.fallbackPrefix}_${String(index + 1).padStart(4, '0')}`;
}

function jsxEscape(str) {
  return String(str || '')
    .replace(/\\/g, '/')
    .replace(/"/g, '\\"');
}

function generateJsxContent({ psdTemplatePath, csvPath, outputDir }) {
  const tpl = jsxEscape(psdTemplatePath || '');
  const csv = jsxEscape(csvPath || '');
  const out = jsxEscape(outputDir || '');
  return `#target photoshop
app.displayDialogs = DialogModes.NO;

(function () {
  var templateFile = new File("${tpl}");
  var csvFile = new File("${csv}");
  var outFolder = new Folder("${out}");

  if (!templateFile.exists) throw new Error("Template PSD introuvable: " + templateFile.fsName);
  if (!csvFile.exists) throw new Error("CSV datasets introuvable: " + csvFile.fsName);
  if (!outFolder.exists) outFolder.create();

  var doc = app.open(templateFile);

  // Import datasets CSV si la méthode est disponible.
  if (typeof doc.importVariables === "function") {
    try {
      doc.importVariables(csvFile);
    } catch (e) {
      alert("Import Variables automatique non disponible. Import manuel requis.\\nErreur: " + e);
    }
  }

  if (!doc.dataSets || doc.dataSets.length === 0) {
    throw new Error("Aucun dataset disponible dans le document.");
  }

  var exportOptions = new ExportOptionsSaveForWeb();
  exportOptions.format = SaveDocumentType.PNG;
  exportOptions.PNG8 = false;
  exportOptions.interlaced = false;
  exportOptions.optimized = true;

  function safeName(name, idx) {
    var base = (name || ("dataset_" + idx)).replace(/[\\\\/:*?"<>|]/g, "_");
    return base;
  }

  for (var i = 0; i < doc.dataSets.length; i++) {
    var ds = doc.dataSets[i];
    ds.apply();
    var fileName = safeName(ds.name, i + 1) + ".png";
    var outFile = new File(outFolder.fsName + "/" + fileName);
    doc.exportDocument(outFile, ExportType.SAVEFORWEB, exportOptions);
  }

  doc.close(SaveOptions.DONOTSAVECHANGES);
  alert("Export datasets terminé: " + outFolder.fsName);
})();`;
}

function safeParseJson(raw, fallback = null) {
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function writeTemplateFile(filePath, payload) {
  ensureDirSync(path.dirname(filePath));
  fs.writeFileSync(filePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
}

export function createPhotoshopConnectorService({ baseDir }) {
  const rootDir = path.resolve(baseDir);
  const templatesDir = path.join(rootDir, 'templates');
  const runsDir = path.join(rootDir, 'runs');
  ensureDirSync(rootDir);
  ensureDirSync(templatesDir);
  ensureDirSync(runsDir);

  const listTemplates = () => {
    ensureDirSync(templatesDir);
    const files = fs.readdirSync(templatesDir).filter((f) => f.endsWith(TEMPLATE_FILE_EXT));
    return files
      .map((fileName) => {
        const abs = path.join(templatesDir, fileName);
        const json = safeParseJson(fs.readFileSync(abs, 'utf8'), null);
        if (!json || typeof json !== 'object') return null;
        const id = String(json.id || '').trim() || fileName.replace(TEMPLATE_FILE_EXT, '');
        return {
          id,
          name: String(json.name || id),
          updatedAt: fs.statSync(abs).mtime.toISOString(),
          filePath: abs,
        };
      })
      .filter(Boolean)
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  };

  const getTemplateById = (templateId) => {
    const id = toSafeSlug(templateId || '', '');
    if (!id) return null;
    const filePath = path.join(templatesDir, `${id}${TEMPLATE_FILE_EXT}`);
    if (!fs.existsSync(filePath)) return null;
    const parsed = safeParseJson(fs.readFileSync(filePath, 'utf8'), null);
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  };

  const saveTemplate = (templatePayload) => {
    const normalized = normalizeTemplate(templatePayload);
    const filePath = path.join(templatesDir, `${normalized.id}${TEMPLATE_FILE_EXT}`);
    writeTemplateFile(filePath, {
      ...templatePayload,
      id: normalized.id,
      name: normalized.name,
    });
    return {
      id: normalized.id,
      name: normalized.name,
      filePath,
    };
  };

  const deleteTemplate = (templateId) => {
    const id = toSafeSlug(templateId || '', '');
    if (!id) return { deleted: false };
    const filePath = path.join(templatesDir, `${id}${TEMPLATE_FILE_EXT}`);
    if (!fs.existsSync(filePath)) return { deleted: false, filePath };
    fs.unlinkSync(filePath);
    return { deleted: true, filePath };
  };

  const generate = async ({
    templateInput,
    products = [],
    selectedProductIds = [],
    runLabel = '',
  } = {}) => {
    const template = normalizeTemplate(templateInput);
    const allProducts = Array.isArray(products) ? products : [];
    if (!allProducts.length) throw new Error('Aucun produit fourni.');

    const selectedSet = new Set(
      (Array.isArray(selectedProductIds) ? selectedProductIds : [])
        .map((v) => String(v ?? '').trim())
        .filter(Boolean)
    );
    const selectedRows = selectedSet.size > 0
      ? allProducts.filter((p, idx) => {
        const pid = String(p?.id ?? '').trim();
        const pref = String(p?.displayRef || p?.ref || '').trim();
        const fallback = String(idx + 1);
        return selectedSet.has(pid) || selectedSet.has(pref) || selectedSet.has(fallback);
      })
      : allProducts;
    if (!selectedRows.length) throw new Error('La sélection est vide après filtrage.');

    const runSuffix = toSafeSlug(runLabel || nowCompact(), 'run');
    const runPrefix = toSafeSlug(template.id, 'template');
    const runId = `${runPrefix}_${nowCompact()}_${runSuffix}`;
    const customRunsRoot = String(template.output.runsRootDir || '').trim();
    const runsRoot = customRunsRoot ? path.resolve(customRunsRoot) : runsDir;
    const runDir = path.join(runsRoot, runId);
    const imagesDir = path.join(runDir, template.output.imageDirName);
    const outputDir = path.join(runDir, template.output.outputDirName);
    ensureDirSync(runDir);
    ensureDirSync(imagesDir);
    ensureDirSync(outputDir);

    const issues = [];
    const csvRows = [];
    const datasetColumn = template.csv.datasetNameColumn;
    const csvColumns = [datasetColumn, ...template.layers.map((l) => l.layer)];

    for (let idx = 0; idx < selectedRows.length; idx += 1) {
      const productRaw = selectedRows[idx] || {};
      const product = { ...productRaw, __index: idx + 1 };
      const datasetName = buildDatasetName(template, product, idx);
      const csvRow = { [datasetColumn]: datasetName };
      const datasetSlug = toSafeSlug(datasetName || `dataset-${idx + 1}`, `dataset-${idx + 1}`);

      for (const layer of template.layers) {
        try {
          if (layer.type === 'text') {
            csvRow[layer.layer] = applyTextMapping(layer, product);
            continue;
          }
          if (layer.type === 'visibility') {
            csvRow[layer.layer] = applyVisibilityMapping(layer, product);
            continue;
          }
          if (layer.type === 'image') {
            const sourceValue = readField(product, layer.source);
            const imageBaseName = `${String(idx + 1).padStart(4, '0')}_${datasetSlug}_${toSafeSlug(layer.layer, 'layer')}`;
            const imgPath = await writeImageAsset(sourceValue, imagesDir, imageBaseName);
            csvRow[layer.layer] = normalizePhotoshopPath(imgPath);
            continue;
          }
          csvRow[layer.layer] = '';
        } catch (error) {
          csvRow[layer.layer] = '';
          issues.push({
            level: 'error',
            code: layer.type === 'image' ? 'IMAGE_MAPPING_FAILED' : 'FIELD_MAPPING_FAILED',
            layer: layer.layer,
            source: layer.source,
            productRef: String(product?.displayRef || product?.ref || product?.id || idx + 1),
            message: error?.message || 'Erreur mapping',
          });
        }
      }

      csvRows.push(csvRow);
    }

    const delimiter = template.csv.delimiter;
    const csvContent = buildCsv(csvColumns, csvRows, delimiter);
    const csvFilePath = path.join(runDir, template.output.csvFileName);
    const csvBuffer = template.csv.includeBom ? `\uFEFF${csvContent}` : csvContent;
    fs.writeFileSync(csvFilePath, csvBuffer, 'utf8');

    let jsxFilePath = '';
    if (template.output.generateJsx) {
      const jsxContent = generateJsxContent({
        psdTemplatePath: template.psdTemplatePath,
        csvPath: normalizePhotoshopPath(csvFilePath),
        outputDir: normalizePhotoshopPath(outputDir),
      });
      jsxFilePath = path.join(runDir, template.output.jsxFileName);
      fs.writeFileSync(jsxFilePath, jsxContent, 'utf8');
    }

    const manifest = {
      ok: issues.filter((x) => x.level === 'error').length === 0,
      generatedAt: new Date().toISOString(),
      runId,
      template: {
        id: template.id,
        name: template.name,
      },
      counts: {
        productsInput: allProducts.length,
        productsSelected: selectedRows.length,
        rowsCsv: csvRows.length,
        errors: issues.filter((x) => x.level === 'error').length,
      },
      paths: {
        runDir,
        imagesDir,
        outputDir,
        csvFilePath,
        jsxFilePath: jsxFilePath || null,
      },
      issues,
    };

    const manifestPath = path.join(runDir, template.output.manifestFileName);
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

    const logLines = issues.length > 0
      ? issues.map((x, i) => `${String(i + 1).padStart(3, '0')} | ${x.code} | ${x.layer || '-'} | ${x.productRef || '-'} | ${x.message}`)
      : ['Aucune erreur.'];
    const logFilePath = path.join(runDir, template.output.logFileName);
    fs.writeFileSync(logFilePath, `${logLines.join('\r\n')}\r\n`, 'utf8');

    return {
      ok: manifest.ok,
      runId,
      counts: manifest.counts,
      paths: {
        ...manifest.paths,
        manifestPath,
        logFilePath,
      },
      issues,
    };
  };

  return {
    rootDir,
    templatesDir,
    runsDir,
    listTemplates,
    getTemplateById,
    saveTemplate,
    deleteTemplate,
    generate,
  };
}

