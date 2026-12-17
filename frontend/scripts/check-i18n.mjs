import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const ROOT = path.resolve(import.meta.dirname, "..");
const LOCALES_DIR = path.join(ROOT, "src", "locales");
const SRC_DIR = path.join(ROOT, "src");

// Explicit allow-list of brand/technical/format tokens that do not require translation
const ALLOWED_LITERALS = new Set([
  "LMS",
  "LMS Platform",
  "Learning Management",
  "UZ",
  "RU",
  "EN",
  "O'zbek",
  "Русский",
  "English",
  "Python",
  "Pyodide",
  "IELTS",
  "CSV",
  "XLSX",
  "PDF",
  "DOCX",
  "HTML",
  "MFA",
  "TOTP",
  "UZS",
  "QR",
  "YouTube",
  "Google Sheets",
  "Google Authenticator",
  "Microsoft Authenticator",
  "URL",
  "ID",
  "IP",
  "HTTP",
  "JSON",
  "OK",
  "ON",
  "OFF",
  "Online",
  "A",
  "B",
  "C",
  "D",
  "E",
  "A1",
  "A2",
  "B1",
  "B2",
  "C1",
  "C2",
  "True",
  "False",
  "TRUE",
  "FALSE",
  "so'm",
  "WebAssembly",
  "pyodide",
  "stdin",
  "stdout",
  "stderr",
  "sandbox",
  "iframe",
  "00:00",
  "YYYY-MM",
  "admin@lms.com",
  "Ks901234567",
  "PY-2026-A1",
  "000000",
  "ABCD-EFGH",
]);

const CHECKED_JSX_ATTRS = new Set(["placeholder", "title", "aria-label", "alt"]);
const IGNORED_JSX_TAGS = new Set(["code", "pre"]);

function flattenKeys(obj, prefix = "") {
  const keys = new Map();
  for (const [k, v] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      for (const [ck, cv] of flattenKeys(v, full)) {
        keys.set(ck, cv);
      }
    } else {
      keys.set(full, v);
    }
  }
  return keys;
}

function checkLocales() {
  const locales = {};
  const errors = [];

  for (const lang of ["uz", "ru", "en"]) {
    const file = path.join(LOCALES_DIR, `${lang}.json`);
    if (!fs.existsSync(file)) {
      errors.push(`Missing locale file: src/locales/${lang}.json`);
      continue;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      locales[lang] = flattenKeys(parsed);
    } catch (err) {
      errors.push(`Invalid JSON in src/locales/${lang}.json: ${err.message}`);
    }
  }

  if (locales.uz && locales.ru && locales.en) {
    // 1. Key parity across uz, ru, en
    for (const [key, uzVal] of locales.uz.entries()) {
      if (!locales.ru.has(key)) {
        errors.push(`Key "${key}" exists in uz.json but is missing in ru.json`);
      }
      if (!locales.en.has(key)) {
        errors.push(`Key "${key}" exists in uz.json but is missing in en.json`);
      }
      if (typeof uzVal !== "string" || uzVal.trim() === "") {
        errors.push(`Empty value for "${key}" in uz.json`);
      }
      // 2. Uzbek must be Latin script only — never Cyrillic
      if (typeof uzVal === "string" && /[\u0400-\u04FF]/.test(uzVal)) {
        errors.push(`Cyrillic character detected in uz.json at "${key}": ${uzVal}`);
      }
    }
    for (const lang of ["ru", "en"]) {
      for (const [key, val] of locales[lang].entries()) {
        if (!locales.uz.has(key)) {
          errors.push(`Extra key "${key}" in ${lang}.json not present in uz.json`);
        }
        if (typeof val !== "string" || val.trim() === "") {
          errors.push(`Empty value for "${key}" in ${lang}.json`);
        }
      }
    }
  }

  return errors;
}

function walkTsxFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkTsxFiles(full, out);
    } else if (entry.name.endsWith(".tsx")) {
      out.push(full);
    }
  }
  return out;
}

function isHardcodedUiString(raw) {
  const cleaned = raw.replace(/\s+/g, " ").trim();
  if (!cleaned) return false;
  // Must contain at least 2 letters (ignores punctuation, numbers, bullets, arrows, single symbols)
  if (!/\p{L}{2,}/u.test(cleaned)) return false;
  // Strip outer punctuation/separators to test allow-list
  const core = cleaned.replace(/^[^A-Za-z0-9\u0400-\u04FF]+|[^A-Za-z0-9\u0400-\u04FF']+$/g, "");
  if (!core || ALLOWED_LITERALS.has(cleaned) || ALLOWED_LITERALS.has(core)) return false;
  // Ignore URLs, emails, paths, mime/extensions
  if (/^(https?:\/\/|mailto:|\/|\.[a-z0-9]+)/i.test(cleaned)) return false;
  return true;
}

function checkTsxHardcodedText() {
  const violations = [];
  const files = walkTsxFiles(SRC_DIR);

  for (const file of files) {
    const sourceText = fs.readFileSync(file, "utf8");
    const rel = path.relative(ROOT, file).replace(/\\/g, "/");
    const sf = ts.createSourceFile(file, sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

    function visit(node, inIgnoredTag = false) {
      let nextIgnored = inIgnoredTag;
      if (ts.isJsxElement(node)) {
        const tag = node.openingElement.tagName.getText(sf);
        if (IGNORED_JSX_TAGS.has(tag)) {
          nextIgnored = true;
        }
      }
      if (ts.isJsxText(node) && !inIgnoredTag) {
        const text = node.getText(sf);
        if (isHardcodedUiString(text)) {
          const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
          violations.push({
            file: rel,
            line: line + 1,
            kind: "JsxText",
            text: text.replace(/\s+/g, " ").trim().slice(0, 80),
          });
        }
      } else if (ts.isJsxAttribute(node)) {
        const attrName = node.name.getText(sf);
        if (CHECKED_JSX_ATTRS.has(attrName) && node.initializer) {
          if (ts.isStringLiteral(node.initializer)) {
            const val = node.initializer.text;
            if (isHardcodedUiString(val)) {
              const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
              violations.push({
                file: rel,
                line: line + 1,
                kind: `attr:${attrName}`,
                text: val.slice(0, 80),
              });
            }
          }
        }
      }
      ts.forEachChild(node, (child) => visit(child, nextIgnored));
    }

    visit(sf);
  }

  return violations;
}

const localeErrors = checkLocales();
const tsxViolations = checkTsxHardcodedText();

if (localeErrors.length > 0) {
  console.error(`\n[i18n] Locale validation failed (${localeErrors.length} issues):`);
  for (const e of localeErrors.slice(0, 50)) {
    console.error(`  - ${e}`);
  }
}

if (tsxViolations.length > 0) {
  console.error(`\n[i18n] Hard-coded UI text found in TSX files (${tsxViolations.length} issues):`);
  for (const v of tsxViolations.slice(0, 80)) {
    console.error(`  - ${v.file}:${v.line} [${v.kind}] "${v.text}"`);
  }
  if (tsxViolations.length > 80) {
    console.error(`  ... and ${tsxViolations.length - 80} more`);
  }
}

if (localeErrors.length > 0 || tsxViolations.length > 0) {
  process.exit(1);
}

console.log("[i18n] OK: All locale keys match across uz/ru/en, uz.json is pure Latin, and 0 hard-coded UI strings in TSX.");
