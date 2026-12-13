/**
 * AI SECOND BRAIN — Blog Full-Text Search Index Builder (PT & EN)
 * Zero dependencies. Parses all articles in blog/pt/ and blog/en/ and emits
 * lightweight JSON search indices (blog/search-index-pt.json & search-index-en.json).
 *
 * Usage: node blog/build-search-index.js
 */

const fs = require('fs');
const path = require('path');

const BLOG_DIR = __dirname;

const ENTITIES = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&#039;': "'",
  '&nbsp;': ' ',
  '&middot;': '·',
  '&mdash;': '—',
  '&ndash;': '–',
  '&rarr;': '→',
  '&larr;': '←',
  '&ldquo;': '“',
  '&rdquo;': '”',
  '&lsquo;': '‘',
  '&rsquo;': '’',
  '&hellip;': '…'
};

function decodeEntities(str) {
  return String(str || '')
    .replace(/&(?:amp|lt|gt|quot|#39|#039|nbsp|middot|mdash|ndash|rarr|larr|ldquo|rdquo|lsquo|rsquo|hellip);/g, m => ENTITIES[m] || m)
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}

function stripHtml(html, preserveBlocks = false) {
  let raw = String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ');

  if (preserveBlocks) {
    raw = raw.replace(/<\/(?:p|li|td|th|tr|blockquote|div|figcaption|h[1-6]|pre|span)>/gi, '\n');
  }

  raw = decodeEntities(raw.replace(/<[^>]+>/g, ' '));

  if (preserveBlocks) {
    return raw
      .split('\n')
      .map(line => line.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .join('\n');
  }

  return raw.replace(/\s+/g, ' ').trim();
}

function extractArticle(filePath) {
  const html = fs.readFileSync(filePath, 'utf8');
  const href = path.basename(filePath);

  const h1Match = html.match(/<h1[^>]*class="[^"]*article-title[^"]*"[^>]*>([\s\S]*?)<\/h1>/i)
    || html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const title = h1Match ? stripHtml(h1Match[1]) : href;

  const leadMatch = html.match(/<p[^>]*class="[^"]*article-lead[^"]*"[^>]*>([\s\S]*?)<\/p>/i);
  const lead = leadMatch ? stripHtml(leadMatch[1]) : '';

  const tagsMatch = html.match(/<p[^>]*class="[^"]*tags[^"]*"[^>]*>([\s\S]*?)<\/p>/i);
  const tags = tagsMatch ? stripHtml(tagsMatch[1]) : '';

  // Extract main article body (#art)
  let bodyHtml = '';
  const bodyStart = html.search(/<div[^>]*id="art"[^>]*>/i);
  if (bodyStart !== -1) {
    const afterStart = html.slice(bodyStart);
    const bioIdx = afterStart.search(/<!--\s*(Card do Autor|Author Bio Card|Bio do Autor)|<section[^>]*class="[^"]*article-bio-card/i);
    bodyHtml = bioIdx !== -1 ? afterStart.slice(0, bioIdx) : afterStart;
  }

  // Split body by <h2> headings to track section titles + clean text per section
  const sections = [];
  const h2Regex = /<h2[^>]*>([\s\S]*?)<\/h2>/gi;
  let lastIdx = 0;
  let currentHeading = '';
  let match;

  while ((match = h2Regex.exec(bodyHtml)) !== null) {
    const chunk = stripHtml(bodyHtml.slice(lastIdx, match.index), true);
    if (chunk) {
      sections.push({ h: currentHeading, t: chunk });
    }
    // Extract clean heading (inserting separator between <span class="n"> and heading text)
    const rawH2 = match[1].replace(/<\/span>\s*/i, ' — ');
    currentHeading = stripHtml(rawH2).replace(/\s*—\s*$/, '');
    lastIdx = match.index + match[0].length;
  }

  const tail = stripHtml(bodyHtml.slice(lastIdx), true);
  if (tail) {
    sections.push({ h: currentHeading, t: tail });
  }

  return { href, title, lead, tags, sections };
}

function buildLocale(lang) {
  const dir = path.join(BLOG_DIR, lang);
  const files = fs.readdirSync(dir)
    .filter(f => f.endsWith('.html') && f !== 'index.html')
    .sort();

  const docs = files.map(f => extractArticle(path.join(dir, f)));
  const outJsPath = path.join(BLOG_DIR, `search-index-${lang}.js`);
  const payload = {
    version: 2,
    lang,
    generatedAt: new Date().toISOString(),
    count: docs.length,
    docs
  };
  const jsonStr = JSON.stringify(payload);
  fs.writeFileSync(outJsPath, `window.BLOG_SEARCH_INDEX_${lang.toUpperCase()} = ${jsonStr};\n`, 'utf8');
  const kb = (fs.statSync(outJsPath).size / 1024).toFixed(1);
  console.log(`✅ [${lang.toUpperCase()}] Indexed ${docs.length} articles -> ${path.basename(outJsPath)} (${kb} KB)`);
}

buildLocale('pt');
buildLocale('en');
