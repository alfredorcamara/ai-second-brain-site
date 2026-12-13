/**
 * AI SECOND BRAIN — Smart Blog Full-Text Search (PT & EN)
 * 100% static client-side search: accent-insensitive, multi-term, synonym-aware,
 * light fuzzy matching, relevance ranking, highlighted contextual snippets,
 * native Text Fragment deep-links (#:~:text=), and category filter integration.
 */
(function () {
  const input = document.getElementById('blog-search-input');
  const clearBtn = document.getElementById('blog-search-clear');
  const kbdHint = document.getElementById('blog-search-kbd');
  const statusEl = document.getElementById('blog-search-status');
  const emptyEl = document.getElementById('blog-search-empty');
  const grid = document.getElementById('articles-grid');
  const filterBtns = Array.from(document.querySelectorAll('.filter-btn'));

  if (!grid) return;

  const lang = (document.documentElement.lang || 'pt').toLowerCase().startsWith('en') ? 'en' : 'pt';
  const isEn = lang === 'en';

  const cards = Array.from(grid.querySelectorAll('.card-blog'));
  const originalOrder = cards.slice();
  const cardByHref = new Map();
  cards.forEach((card, idx) => {
    const rawHref = card.getAttribute('href') || '';
    card.dataset.origHref = rawHref;
    card.dataset.origOrder = String(idx);
    cardByHref.set(rawHref, card);
  });

  const STOP_WORDS = new Set(
    isEn
      ? ['a', 'an', 'the', 'of', 'in', 'on', 'at', 'to', 'for', 'and', 'or', 'is', 'are', 'with', 'by', 'from', 'how']
      : ['a', 'o', 'as', 'os', 'um', 'uma', 'de', 'da', 'do', 'das', 'dos', 'em', 'no', 'na', 'nos', 'nas', 'por', 'para', 'com', 'e', 'ou', 'que', 'se', 'como']
  );

  // Curated, tight synonym clusters for technical concepts across PT & EN
  const SYNONYM_GROUPS = [
    ['429', 'rate-limit', 'tpm', 'otpm', 'throttling', 'cota', 'quota'],
    ['relogio', 'orbital', 'countdown', 'auto-retomada', 'auto-retry'],
    ['alucinacao', 'hallucination', 'zero-fabricacao', 'zero-fabrication'],
    ['copilot', 'cursor', 'claude', 'windsurf', 'antigravity', 'cursorrules', 'claude.md'],
    ['ponte', 'pontes', 'bridge', 'bridges'],
    ['custo', 'cost', 'token', 'tokens', 'economia', 'savings', 'finops'],
    ['amnesia', 'memoria', 'memory', 'sessao', 'session'],
    ['adr', 'adrs', 'decisao', 'decisoes', 'decision', 'decisions'],
    ['jev', 'deterministico', 'deterministic', '0ms', 'decision-gate'],
    ['research-lab', 'laboratorio', 'subtopicos', 'subtopics', 'knowledge', 'actionable'],
    ['grafo', 'graph', '3d', 'three.js'],
    ['vibe-coding', 'document-rot', 'obsolescencia'],
    ['ollama', 'groq', 'gemini', 'openrouter', 'byok']
  ];

  const SYNONYM_MAP = new Map();
  SYNONYM_GROUPS.forEach(group => {
    group.forEach(term => {
      const existing = SYNONYM_MAP.get(term) || new Set();
      group.forEach(other => {
        if (other !== term) existing.add(other);
      });
      SYNONYM_MAP.set(term, existing);
    });
  });

  function normalize(str) {
    return String(str || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function tokenize(query) {
    const clean = normalize(query).replace(/[^a-z0-9.\-_+#\s]/g, ' ');
    const raw = clean.split(/\s+/).filter(Boolean);
    const filtered = raw.filter(w => w.length >= 2 && !STOP_WORDS.has(w));
    return filtered.length ? filtered : raw;
  }

  function levenshtein(a, b) {
    if (a === b) return 0;
    const al = a.length;
    const bl = b.length;
    if (Math.abs(al - bl) > 2) return 3;
    let prev = new Array(bl + 1);
    let curr = new Array(bl + 1);
    for (let j = 0; j <= bl; j++) prev[j] = j;
    for (let i = 1; i <= al; i++) {
      curr[0] = i;
      let rowMin = curr[0];
      for (let j = 1; j <= bl; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
        if (curr[j] < rowMin) rowMin = curr[j];
      }
      if (rowMin > 2) return 3;
      const tmp = prev; prev = curr; curr = tmp;
    }
    return prev[bl];
  }

  function buildDocCache(rawDocs) {
    return rawDocs.map(doc => {
      const titleNorm = normalize(doc.title);
      const leadNorm = normalize(doc.lead);
      const tagsNorm = normalize(doc.tags);
      const sections = (doc.sections || []).map(sec => {
        const hNorm = normalize(sec.h);
        const tNorm = normalize(sec.t);
        const words = Array.from(new Set(tNorm.split(/[^a-z0-9]+/).filter(w => w.length >= 4)));
        return { h: sec.h || '', t: sec.t || '', hNorm, tNorm, words };
      });
      const allWords = Array.from(new Set(
        (titleNorm + ' ' + leadNorm + ' ' + tagsNorm).split(/[^a-z0-9]+/).filter(w => w.length >= 4)
      ));
      return { ...doc, titleNorm, leadNorm, tagsNorm, sections, allWords };
    });
  }

  function buildFallbackDocs() {
    return cards.map(card => {
      const href = card.dataset.origHref || '';
      const title = (card.querySelector('.card-heading') || {}).textContent || '';
      const lead = (card.querySelector('.card-snippet') || {}).textContent || '';
      const tags = (card.querySelector('.card-meta-tag') || {}).textContent || '';
      return { href, title: title.trim(), lead: lead.trim(), tags: tags.trim(), sections: [] };
    });
  }

  let indexedDocs = null;
  let activeCategory = 'all';

  function loadIndex() {
    const globalKey = isEn ? 'BLOG_SEARCH_INDEX_EN' : 'BLOG_SEARCH_INDEX_PT';
    if (window[globalKey] && Array.isArray(window[globalKey].docs)) {
      indexedDocs = buildDocCache(window[globalKey].docs);
      return Promise.resolve(indexedDocs);
    }
    return fetch(`../search-index-${lang}.json`)
      .then(r => (r.ok ? r.json() : null))
      .then(data => {
        indexedDocs = buildDocCache((data && data.docs) || buildFallbackDocs());
        return indexedDocs;
      })
      .catch(() => {
        indexedDocs = buildDocCache(buildFallbackDocs());
        return indexedDocs;
      });
  }

  function findFuzzyWord(token, wordList) {
    if (token.length < 5) return null;
    const maxDist = token.length >= 8 ? 2 : 1;
    for (let i = 0; i < wordList.length; i++) {
      const w = wordList[i];
      if (Math.abs(w.length - token.length) > maxDist) continue;
      if (w[0] !== token[0]) continue;
      if (levenshtein(token, w) <= maxDist) return w;
    }
    return null;
  }

  function scoreDoc(doc, queryNorm, tokens) {
    let score = 0;
    let exactTokenHits = 0;
    let totalTokenHits = 0;
    let bestSection = null;
    let bestSectionScore = -1;
    let bestHitTerm = tokens[0] || queryNorm;

    // Exact phrase bonus
    if (queryNorm.length >= 3) {
      if (doc.titleNorm.includes(queryNorm)) score += 28;
      else if (doc.leadNorm.includes(queryNorm)) score += 14;
    }

    for (const token of tokens) {
      let matchedDirect = false;
      let matchedExpanded = false;

      if (doc.titleNorm.includes(token)) {
        score += 14;
        matchedDirect = true;
      }
      if (doc.tagsNorm.includes(token)) {
        score += 8;
        matchedDirect = true;
      }
      if (doc.leadNorm.includes(token)) {
        score += 6;
        matchedDirect = true;
      }

      // Check sections
      for (const sec of doc.sections) {
        let secHit = 0;
        let hitTerm = token;
        if (sec.hNorm.includes(token)) {
          secHit += 9;
          matchedDirect = true;
        }
        if (sec.tNorm.includes(token)) {
          secHit += 4;
          matchedDirect = true;
        }
        if (secHit === 0) {
          const syns = SYNONYM_MAP.get(token);
          if (syns) {
            for (const syn of syns) {
              if (sec.hNorm.includes(syn) || sec.tNorm.includes(syn)) {
                secHit += 2;
                hitTerm = syn;
                matchedExpanded = true;
                break;
              }
            }
          }
        }
        if (secHit === 0) {
          const fuzzy = findFuzzyWord(token, sec.words);
          if (fuzzy) {
            secHit += 2;
            hitTerm = fuzzy;
            matchedExpanded = true;
          }
        }

        if (secHit > 0) {
          score += secHit;
          const phraseBonus = (queryNorm.length >= 4 && sec.tNorm.includes(queryNorm)) ? 12 : 0;
          if (secHit + phraseBonus > bestSectionScore) {
            bestSectionScore = secHit + phraseBonus;
            bestSection = sec;
            bestHitTerm = phraseBonus > 0 ? queryNorm : hitTerm;
          }
        }
      }

      if (!matchedDirect && !matchedExpanded) {
        const syns = SYNONYM_MAP.get(token);
        if (syns) {
          for (const syn of syns) {
            if (doc.titleNorm.includes(syn) || doc.leadNorm.includes(syn) || doc.tagsNorm.includes(syn)) {
              score += 2.5;
              matchedExpanded = true;
              break;
            }
          }
        }
      }
      if (!matchedDirect && !matchedExpanded) {
        const fuzzyTitle = findFuzzyWord(token, doc.allWords);
        if (fuzzyTitle) {
          score += 2.5;
          matchedExpanded = true;
        }
      }

      if (matchedDirect) exactTokenHits += 1;
      if (matchedDirect || matchedExpanded) totalTokenHits += 1;
    }

    const requiredHits = tokens.length <= 2 ? tokens.length : Math.ceil(tokens.length * 0.6);
    if (totalTokenHits < requiredHits || score <= 0) return null;

    return {
      doc,
      score,
      isDirectMatch: exactTokenHits >= requiredHits,
      bestSection,
      bestHitTerm
    };
  }

  function buildSnippetAndFragment(result, tokens) {
    const sec = result.bestSection;
    if (!sec || !sec.t) return { html: '', heading: '', fragment: '' };

    // Split by preserved block newlines so #:~:text= NEVER crosses block boundaries
    const blocks = sec.t.split('\n').filter(Boolean);
    let chosenBlock = blocks[0] || sec.t;
    let bestBlockIdx = -1;

    for (const blk of blocks) {
      const blkNorm = normalize(blk);
      let pos = blkNorm.indexOf(result.bestHitTerm);
      if (pos === -1) {
        for (const t of tokens) {
          pos = blkNorm.indexOf(t);
          if (pos !== -1) break;
        }
      }
      if (pos !== -1) {
        chosenBlock = blk;
        bestBlockIdx = pos;
        break;
      }
    }

    const idx = bestBlockIdx !== -1 ? bestBlockIdx : 0;

    // Extract clean window inside the contiguous block
    const start = Math.max(0, chosenBlock.lastIndexOf(' ', Math.max(0, idx - 55)) + 1);
    const endRaw = Math.min(chosenBlock.length, idx + 115);
    const end = endRaw < chosenBlock.length
      ? (chosenBlock.indexOf(' ', endRaw) === -1 ? endRaw : chosenBlock.indexOf(' ', endRaw))
      : chosenBlock.length;

    const slice = chosenBlock.slice(start, end).trim();
    const prefix = start > 0 ? '…' : '';
    const suffix = end < chosenBlock.length ? '…' : '';

    // Build contiguous 4-6 word Text Fragment strictly within the same block
    const fragStart = Math.max(0, chosenBlock.lastIndexOf(' ', Math.max(0, idx - 16)) + 1);
    const fragSlice = chosenBlock.slice(fragStart, Math.min(chosenBlock.length, fragStart + 68));
    const fragWords = fragSlice.split(/\s+/).filter(Boolean).slice(0, 6);
    const fragment = fragWords.join(' ').replace(/^[.,;:!?()[\]"'“”\-—]+|[.,;:!?()[\]"'“”\-—]+$/g, '').trim();

    const termsToHighlight = Array.from(new Set([result.bestHitTerm, ...tokens].filter(t => t && t.length >= 2)));
    const escaped = escapeHtml(slice);
    const highlighted = escaped.replace(/([A-Za-zÀ-ÿ0-9_-]{2,})/g, word => {
      const wNorm = normalize(word);
      const hit = termsToHighlight.some(t => wNorm.includes(t));
      return hit ? `<mark class="blog-search-mark">${word}</mark>` : word;
    });

    return {
      html: `${prefix}${highlighted}${suffix}`,
      heading: sec.h || '',
      fragment
    };
  }

  function clearCardMatchUI(card) {
    card.setAttribute('href', card.dataset.origHref || '#');
    card.classList.remove('is-search-hit');
    const oldBox = card.querySelector('.card-search-match');
    if (oldBox) oldBox.remove();
  }

  function applyCardMatchUI(card, matchInfo) {
    clearCardMatchUI(card);
    card.classList.add('is-search-hit');
    if (matchInfo.fragment) {
      card.setAttribute('href', `${card.dataset.origHref}#:~:text=${encodeURIComponent(matchInfo.fragment)}`);
    }
    if (matchInfo.html) {
      const content = card.querySelector('.card-content');
      const foot = card.querySelector('.card-foot');
      if (content) {
        const box = document.createElement('div');
        box.className = 'card-search-match';
        const headingHtml = matchInfo.heading
          ? `<div class="card-search-match-sec">${isEn ? 'Found in' : 'Encontrado em'}: <strong>${escapeHtml(matchInfo.heading)}</strong></div>`
          : '';
        box.innerHTML = `${headingHtml}<div class="card-search-match-excerpt">${matchInfo.html}</div>`;
        if (foot) content.insertBefore(box, foot);
        else content.appendChild(box);
      }
    }
  }

  function syncUrlQuery(rawQuery) {
    try {
      const url = new URL(window.location.href);
      if (rawQuery) url.searchParams.set('q', rawQuery);
      else url.searchParams.delete('q');
      window.history.replaceState(null, '', url.toString());
    } catch (_) {}
  }

  function renderResults(shouldSyncUrl = true) {
    const rawQuery = input ? input.value.trim() : '';
    const hasQuery = rawQuery.length > 0;

    if (shouldSyncUrl) syncUrlQuery(rawQuery);
    if (clearBtn) clearBtn.style.display = hasQuery ? 'inline-flex' : 'none';
    if (kbdHint) kbdHint.style.display = hasQuery ? 'none' : 'inline-flex';

    if (!hasQuery) {
      originalOrder.forEach(card => {
        clearCardMatchUI(card);
        const matchCat = activeCategory === 'all' || card.getAttribute('data-category') === activeCategory;
        card.style.display = matchCat ? 'flex' : 'none';
        grid.appendChild(card);
      });
      if (statusEl) statusEl.style.display = 'none';
      if (emptyEl) emptyEl.style.display = 'none';
      return;
    }

    const docs = indexedDocs || buildDocCache(buildFallbackDocs());
    const queryNorm = normalize(rawQuery);
    const tokens = tokenize(rawQuery);

    let scored = [];
    for (const doc of docs) {
      const card = cardByHref.get(doc.href);
      if (!card) continue;
      if (activeCategory !== 'all' && card.getAttribute('data-category') !== activeCategory) continue;
      const res = scoreDoc(doc, queryNorm, tokens);
      if (res) scored.push({ card, res });
    }

    // Precision rule: when direct matches exist, filter out weak synonym-only noise
    const directOnly = scored.filter(s => s.res.isDirectMatch);
    if (directOnly.length > 0) {
      scored = directOnly;
    }

    scored.sort((a, b) => b.res.score - a.res.score);

    const matchedCards = new Set(scored.map(s => s.card));
    cards.forEach(card => {
      if (!matchedCards.has(card)) {
        clearCardMatchUI(card);
        card.style.display = 'none';
      }
    });

    scored.forEach(({ card, res }) => {
      const matchInfo = buildSnippetAndFragment(res, tokens);
      applyCardMatchUI(card, matchInfo);
      card.style.display = 'flex';
      grid.appendChild(card);
    });

    if (statusEl) {
      const count = scored.length;
      const label = isEn
        ? (count === 1 ? '1 article found for' : `${count} articles found for`)
        : (count === 1 ? '1 artigo encontrado para' : `${count} artigos encontrados para`);
      statusEl.innerHTML = `<span>${label} <strong>"${escapeHtml(rawQuery)}"</strong></span>`;
      statusEl.style.display = 'flex';
    }

    if (emptyEl) {
      emptyEl.style.display = scored.length === 0 ? 'block' : 'none';
    }
  }

  // Category filter buttons
  filterBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      filterBtns.forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      activeCategory = btn.getAttribute('data-filter') || 'all';
      renderResults();
    });
  });

  // Search input events (debounced 80ms for silky typing)
  let debounceTimer = null;
  if (input) {
    input.addEventListener('input', () => {
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(renderResults, 80);
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        input.value = '';
        input.blur();
        renderResults();
      }
    });
  }

  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      if (input) {
        input.value = '';
        input.focus();
      }
      renderResults();
    });
  }

  // Suggestion chips inside empty state
  document.querySelectorAll('.blog-search-chip').forEach(chip => {
    chip.addEventListener('click', () => {
      if (!input) return;
      input.value = chip.getAttribute('data-query') || chip.textContent.trim();
      input.focus();
      renderResults();
    });
  });

  // Global keyboard shortcut: Ctrl+K / Cmd+K or "/"
  document.addEventListener('keydown', (e) => {
    if (!input) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      input.focus();
      input.select();
    } else if (e.key === '/' && document.activeElement !== input && !/INPUT|TEXTAREA/.test((document.activeElement || {}).tagName || '')) {
      e.preventDefault();
      input.focus();
    }
  });

  // Restore query from URL (?q=...) on load and on BFCache pageshow
  function restoreFromUrl() {
    try {
      const params = new URLSearchParams(window.location.search);
      const q = params.get('q');
      if (q && input) {
        input.value = q;
      }
    } catch (_) {}
  }

  window.addEventListener('pageshow', () => {
    restoreFromUrl();
    if (input && input.value.trim()) renderResults(false);
  });

  // Preload search index immediately
  restoreFromUrl();
  loadIndex().then(() => {
    if (input && input.value.trim()) renderResults(false);
  });
})();
