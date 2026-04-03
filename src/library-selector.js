/**
 * LibrarySelector — vanilla JS ES module
 * A navigable, keyboard-accessible library browser with hex-room, bookcase,
 * and volume renderers. All DOM is scoped to the provided container.
 *
 * Data model:
 *   Collection: { id, name, icon, meta, walls: [Wall] }
 *   Wall:       { name, shelves: [Shelf] }
 *   Shelf:      { name, volumes: [Volume] }
 *   Volume:     { n, fresh, preview, tags }
 */

class LibrarySelector {
  /**
   * @param {HTMLElement} container
   * @param {object} options
   * @param {Array}  options.data            - array of Collection objects
   * @param {Map}    [options.recommendations] - path -> recommendation text
   * @param {Function} [options.scoreVolume]  - (vol, query) => number
   * @param {Function} [options.onSelect]     - (selectedPaths[]) => void
   * @param {Function} [options.onQuery]      - (queryString) => void
   * @param {string} [options.theme]          - 'light' | 'dark'
   */
  constructor(container, options = {}) {
    this.container = container;
    this.options = options;
    this.data = options.data || [];
    this.selected = new Set();
    this.navStack = []; // [{view, args}]
    this.currentView = 'collections';
    this.currentArgs = {};
    this.focusedVolume = null;
    this.queryMode = false;
    this.queryLibrary = null;
    this._boundKeyHandler = this._handleKeydown.bind(this);
    this._boundMouseMove = this._positionTooltip.bind(this);

    this.container.classList.add('library-selector');
    if (options.theme) {
      this.container.dataset.theme = options.theme;
    }

    this._buildTemplate();
    this._setupKeyboard();
    this._renderCollections();
  }

  // ─── DOM helpers ─────────────────────────────────────────────

  el(id) {
    return this.container.querySelector(`[data-ls-id="${id}"]`);
  }

  _createElement(tag, attrs = {}, children = []) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'className') el.className = v;
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k.startsWith('on') && typeof v === 'function') {
        el.addEventListener(k.slice(2).toLowerCase(), v);
      } else el.setAttribute(k, v);
    }
    for (const c of children) {
      if (typeof c === 'string') el.appendChild(document.createTextNode(c));
      else if (c) el.appendChild(c);
    }
    return el;
  }

  // ─── HTML template ───────────────────────────────────────────

  _buildTemplate() {
    this.container.innerHTML = '';

    const wrapper = this._createElement('div', { className: 'ls-wrapper' });

    // Breadcrumb bar
    const breadcrumb = this._createElement('nav', {
      className: 'ls-breadcrumb',
      dataset: { lsId: 'breadcrumb' },
    });
    wrapper.appendChild(breadcrumb);

    // Search bar
    const searchBar = this._createElement('div', { className: 'ls-search-bar' });
    const searchInput = this._createElement('input', {
      className: 'ls-search-input',
      dataset: { lsId: 'search-input' },
      type: 'text',
      placeholder: 'Search volumes...',
      'aria-label': 'Search volumes',
    });
    searchInput.addEventListener('input', () => this._onSearchInput());
    searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this._enterQueryMode();
      if (e.key === 'Escape') {
        if (this.queryMode) this._exitQueryMode();
        else searchInput.value = '';
      }
    });
    searchBar.appendChild(searchInput);
    wrapper.appendChild(searchBar);

    // Main content area
    const layout = this._createElement('div', { className: 'ls-layout' });

    const main = this._createElement('div', {
      className: 'ls-main',
      dataset: { lsId: 'main' },
      tabindex: '0',
    });
    layout.appendChild(main);

    const sidebar = this._createElement('aside', {
      className: 'ls-sidebar',
      dataset: { lsId: 'sidebar' },
    });
    layout.appendChild(sidebar);

    wrapper.appendChild(layout);

    // Recommendations panel
    const recs = this._createElement('div', {
      className: 'ls-recommendations',
      dataset: { lsId: 'recommendations' },
    });
    wrapper.appendChild(recs);

    // Tooltip (for volume preview)
    const tooltip = this._createElement('div', {
      className: 'ls-tooltip',
      dataset: { lsId: 'tooltip' },
    });
    tooltip.style.display = 'none';
    wrapper.appendChild(tooltip);

    this.container.appendChild(wrapper);
    this._renderSidebar();
    this._updateRecommendations();
  }

  // ─── Path / selection ────────────────────────────────────────

  _path(collId, w, s, v) {
    let p = collId;
    if (w != null) p += '/' + w;
    if (s != null) p += '/' + s;
    if (v != null) p += '/' + v;
    return p;
  }

  _isSel(p) {
    return this.selected.has(p);
  }

  _isAnc(p) {
    const pts = p.split('/');
    for (let i = 1; i < pts.length; i++) {
      if (this.selected.has(pts.slice(0, i).join('/'))) return true;
    }
    return false;
  }

  _toggleSel(p) {
    const wasSelected = this.selected.has(p);
    if (wasSelected) {
      this.selected.delete(p);
      for (const s of [...this.selected]) {
        if (s.startsWith(p + '/')) this.selected.delete(s);
      }
    } else {
      for (const s of [...this.selected]) {
        if (s.startsWith(p + '/')) this.selected.delete(s);
      }
      this.selected.add(p);
    }
    this.container.dispatchEvent(
      new CustomEvent(wasSelected ? 'source:deselect' : 'source:select', {
        detail: { path: p, selected: [...this.selected] },
      })
    );
    if (this.options.onSelect) this.options.onSelect([...this.selected]);
    this._renderSidebar();
    this._updateRecommendations();
  }

  // ─── Freshness ───────────────────────────────────────────────

  _freshness(dateStr) {
    if (!dateStr) return 'moderate';
    const days = (Date.now() - new Date(dateStr).getTime()) / 86400000;
    if (days <= 7) return 'fresh';
    if (days <= 60) return 'moderate';
    return 'stale';
  }

  _freshnessColor(level) {
    return { fresh: '#4caf50', moderate: '#ff9800', stale: '#9e9e9e' }[level] || '#9e9e9e';
  }

  // ─── Scoring ─────────────────────────────────────────────────

  _scoreVolume(vol, query) {
    if (this.options.scoreVolume) return this.options.scoreVolume(vol, query);
    const q = query.toLowerCase().split(/\s+/);
    let score = 0;
    for (const w of q) {
      if (vol.n.toLowerCase().includes(w)) score += 3;
      if ((vol.tags || []).some((t) => t.includes(w))) score += 2;
      if ((vol.preview || '').toLowerCase().includes(w)) score += 1;
    }
    return score;
  }

  // ─── Navigation ──────────────────────────────────────────────

  _pushNav(view, args) {
    this.navStack.push({ view: this.currentView, args: { ...this.currentArgs } });
    this.currentView = view;
    this.currentArgs = args;
    this.focusedVolume = null;
    this._renderBreadcrumb();
  }

  _goBack() {
    if (this.queryMode) {
      this._exitQueryMode();
      return;
    }
    if (this.navStack.length === 0) return;
    const prev = this.navStack.pop();
    this.currentView = prev.view;
    this.currentArgs = prev.args;
    this.focusedVolume = null;
    this._renderBreadcrumb();
    this._renderCurrentView();
  }

  _goToCollections() {
    this.navStack = [];
    this.currentView = 'collections';
    this.currentArgs = {};
    this.focusedVolume = null;
    if (this.queryMode) this._exitQueryMode();
    this._renderBreadcrumb();
    this._renderCollections();
  }

  _renderCurrentView() {
    switch (this.currentView) {
      case 'collections':
        this._renderCollections();
        break;
      case 'hex':
        this._renderHexRoom(this.currentArgs.collection);
        break;
      case 'wall':
        this._renderBookcase(this.currentArgs.wall, false);
        break;
      case 'shelf':
        this._renderVolumes(this.currentArgs.shelf);
        break;
      default:
        this._renderCollections();
    }
  }

  // ─── Keyboard ────────────────────────────────────────────────

  _setupKeyboard() {
    this.container.addEventListener('keydown', this._boundKeyHandler);
  }

  _handleKeydown(e) {
    if (e.target.tagName === 'INPUT') return;
    if (e.key === 'Escape') {
      this._goBack();
      e.preventDefault();
    }
    if (this.currentView === 'shelf') {
      if (e.key === 'ArrowRight') {
        this._focusNextVolume(1);
        e.preventDefault();
      }
      if (e.key === 'ArrowLeft') {
        this._focusNextVolume(-1);
        e.preventDefault();
      }
      if (e.key === 'Enter' && this.focusedVolume != null) {
        this._volClicked(this.focusedVolume);
        e.preventDefault();
      }
    }
  }

  _focusNextVolume(dir) {
    const shelf = this.currentArgs.shelf;
    if (!shelf || !shelf.volumes || shelf.volumes.length === 0) return;
    const max = shelf.volumes.length - 1;
    if (this.focusedVolume == null) {
      this.focusedVolume = dir > 0 ? 0 : max;
    } else {
      this.focusedVolume += dir;
      if (this.focusedVolume < 0) this.focusedVolume = 0;
      if (this.focusedVolume > max) this.focusedVolume = max;
    }
    this._highlightFocusedVolume();
  }

  _highlightFocusedVolume() {
    const main = this.el('main');
    if (!main) return;
    const spines = main.querySelectorAll('.ls-volume-spine');
    spines.forEach((s, i) => {
      s.classList.toggle('ls-volume-focused', i === this.focusedVolume);
      if (i === this.focusedVolume) s.focus();
    });
  }

  // ─── Search / Query Mode ─────────────────────────────────────

  _onSearchInput() {
    // live-filter is optional; query mode is triggered by Enter
  }

  _enterQueryMode() {
    const input = this.el('search-input');
    const q = (input && input.value || '').trim();
    if (!q) return;
    this.queryMode = true;
    this.queryLibrary = this._buildQueryLibrary(q);
    this._renderQueryCollections();
    this.container.dispatchEvent(
      new CustomEvent('query:enter', {
        detail: { query: q, results: this.queryLibrary },
      })
    );
    if (this.options.onQuery) this.options.onQuery(q);
  }

  _exitQueryMode() {
    this.queryMode = false;
    this.queryLibrary = null;
    const input = this.el('search-input');
    if (input) input.value = '';
    this.container.dispatchEvent(new CustomEvent('query:exit'));
    this._renderCurrentView();
  }

  _buildQueryLibrary(query) {
    const results = [];
    for (const coll of this.data) {
      for (let wi = 0; wi < (coll.walls || []).length; wi++) {
        const wall = coll.walls[wi];
        for (let si = 0; si < (wall.shelves || []).length; si++) {
          const shelf = wall.shelves[si];
          for (let vi = 0; vi < (shelf.volumes || []).length; vi++) {
            const vol = shelf.volumes[vi];
            const score = this._scoreVolume(vol, query);
            if (score > 0) {
              results.push({
                collection: coll,
                wall,
                shelf,
                volume: vol,
                wallIdx: wi,
                shelfIdx: si,
                volIdx: vi,
                path: this._path(coll.id, wi, si, vi),
                score,
              });
            }
          }
        }
      }
    }
    results.sort((a, b) => b.score - a.score);
    return results;
  }

  // ─── Breadcrumb ──────────────────────────────────────────────

  _renderBreadcrumb() {
    const bc = this.el('breadcrumb');
    if (!bc) return;
    bc.innerHTML = '';

    const crumbs = [];
    crumbs.push({ label: 'Collections', action: () => this._goToCollections() });

    if (this.currentView === 'hex' || this.currentView === 'wall' || this.currentView === 'shelf') {
      const coll = this.currentArgs.collection || this.currentArgs.collectionRef;
      if (coll) {
        crumbs.push({
          label: coll.name,
          action: () => {
            this.navStack = [{ view: 'collections', args: {} }];
            this.currentView = 'hex';
            this.currentArgs = { collection: coll, collectionRef: coll };
            this._renderBreadcrumb();
            this._renderHexRoom(coll);
          },
        });
      }
    }
    if (this.currentView === 'wall' || this.currentView === 'shelf') {
      const wall = this.currentArgs.wall;
      if (wall) {
        crumbs.push({ label: wall.name });
      }
    }
    if (this.currentView === 'shelf') {
      const shelf = this.currentArgs.shelf;
      if (shelf) {
        crumbs.push({ label: shelf.name });
      }
    }

    crumbs.forEach((c, i) => {
      const span = this._createElement('span', { className: 'ls-breadcrumb-item' });
      if (c.action && i < crumbs.length - 1) {
        const link = this._createElement('a', {
          className: 'ls-breadcrumb-link',
          href: '#',
          onClick: (e) => {
            e.preventDefault();
            c.action();
          },
        });
        link.textContent = c.label;
        span.appendChild(link);
      } else {
        span.textContent = c.label;
      }
      bc.appendChild(span);
      if (i < crumbs.length - 1) {
        const sep = this._createElement('span', { className: 'ls-breadcrumb-sep' });
        sep.textContent = ' / ';
        bc.appendChild(sep);
      }
    });
  }

  // ─── Sidebar ─────────────────────────────────────────────────

  _renderSidebar() {
    const sb = this.el('sidebar');
    if (!sb) return;
    sb.innerHTML = '';

    const title = this._createElement('h3', { className: 'ls-sidebar-title' });
    title.textContent = 'Selected Sources';
    sb.appendChild(title);

    if (this.selected.size === 0) {
      const empty = this._createElement('p', { className: 'ls-sidebar-empty' });
      empty.textContent = 'No sources selected.';
      sb.appendChild(empty);
      return;
    }

    const list = this._createElement('ul', { className: 'ls-sidebar-list' });
    for (const p of this.selected) {
      const li = this._createElement('li', { className: 'ls-sidebar-item' });
      const label = this._createElement('span', { className: 'ls-sidebar-label' });
      label.textContent = this._pathLabel(p);
      li.appendChild(label);

      const btn = this._createElement('button', {
        className: 'ls-sidebar-remove',
        'aria-label': `Remove ${this._pathLabel(p)}`,
        onClick: () => this._toggleSel(p),
      });
      btn.textContent = '\u00d7';
      li.appendChild(btn);
      list.appendChild(li);
    }
    sb.appendChild(list);
  }

  _pathLabel(p) {
    const parts = p.split('/');
    const coll = this.data.find((c) => c.id === parts[0]);
    if (!coll) return p;
    let label = coll.name;
    if (parts[1] != null && coll.walls && coll.walls[parts[1]]) {
      label += ' > ' + coll.walls[parts[1]].name;
    }
    if (parts[2] != null && coll.walls && coll.walls[parts[1]] && coll.walls[parts[1]].shelves && coll.walls[parts[1]].shelves[parts[2]]) {
      label += ' > ' + coll.walls[parts[1]].shelves[parts[2]].name;
    }
    if (parts[3] != null) {
      const shelf = coll.walls[parts[1]].shelves[parts[2]];
      if (shelf && shelf.volumes && shelf.volumes[parts[3]]) {
        label += ' > ' + shelf.volumes[parts[3]].n;
      }
    }
    return label;
  }

  // ─── Recommendations ─────────────────────────────────────────

  _getActiveRecommendations() {
    const recs = this.options.recommendations;
    if (!recs) return [];
    const active = [];
    for (const [path, text] of recs instanceof Map ? recs : Object.entries(recs)) {
      const isRelevant =
        this.selected.has(path) ||
        [...this.selected].some((s) => path.startsWith(s + '/') || s.startsWith(path + '/'));
      if (isRelevant) active.push({ path, text });
    }
    return active;
  }

  _updateRecommendations() {
    const panel = this.el('recommendations');
    if (!panel) return;
    const active = this._getActiveRecommendations();
    if (active.length === 0) {
      panel.innerHTML = '';
      panel.style.display = 'none';
      return;
    }
    panel.style.display = '';
    panel.innerHTML = '';
    const title = this._createElement('h4', { className: 'ls-rec-title' });
    title.textContent = 'Recommendations';
    panel.appendChild(title);
    for (const r of active) {
      const div = this._createElement('div', { className: 'ls-rec-item' });
      const pathSpan = this._createElement('span', { className: 'ls-rec-path' });
      pathSpan.textContent = this._pathLabel(r.path);
      div.appendChild(pathSpan);
      const text = this._createElement('p', { className: 'ls-rec-text' });
      text.textContent = r.text;
      div.appendChild(text);
      panel.appendChild(div);
    }
  }

  // ─── Tooltip (volume preview) ────────────────────────────────

  _showPreview(e, vol, path) {
    const tooltip = this.el('tooltip');
    if (!tooltip) return;
    tooltip.innerHTML = '';

    const nameEl = this._createElement('strong', { className: 'ls-tooltip-name' });
    nameEl.textContent = vol.n;
    tooltip.appendChild(nameEl);

    if (vol.tags && vol.tags.length) {
      const tags = this._createElement('div', { className: 'ls-tooltip-tags' });
      tags.textContent = vol.tags.join(', ');
      tooltip.appendChild(tags);
    }
    if (vol.preview) {
      const pre = this._createElement('p', { className: 'ls-tooltip-preview' });
      pre.textContent = vol.preview;
      tooltip.appendChild(pre);
    }

    const freshness = this._freshness(vol.fresh);
    const freshEl = this._createElement('span', {
      className: `ls-tooltip-freshness ls-freshness-${freshness}`,
    });
    freshEl.textContent = freshness;
    tooltip.appendChild(freshEl);

    tooltip.style.display = 'block';
    this._positionTooltip(e);
    this.container.addEventListener('mousemove', this._boundMouseMove);
  }

  _hidePreview() {
    const tooltip = this.el('tooltip');
    if (tooltip) tooltip.style.display = 'none';
    this.container.removeEventListener('mousemove', this._boundMouseMove);
  }

  _positionTooltip(e) {
    const tooltip = this.el('tooltip');
    if (!tooltip || tooltip.style.display === 'none') return;
    const rect = this.container.getBoundingClientRect();
    let x = e.clientX - rect.left + 12;
    let y = e.clientY - rect.top + 12;
    const tw = tooltip.offsetWidth;
    const th = tooltip.offsetHeight;
    if (x + tw > rect.width) x = x - tw - 24;
    if (y + th > rect.height) y = y - th - 24;
    tooltip.style.left = x + 'px';
    tooltip.style.top = y + 'px';
  }

  // ─── Renderer: Collections list ──────────────────────────────

  _renderCollections() {
    this.currentView = 'collections';
    const main = this.el('main');
    if (!main) return;
    main.innerHTML = '';

    if (!this.data || this.data.length === 0) {
      const empty = this._createElement('div', { className: 'ls-empty' });
      empty.textContent = 'No collections available.';
      main.appendChild(empty);
      return;
    }

    const grid = this._createElement('div', { className: 'ls-collections-grid' });

    for (const coll of this.data) {
      const card = this._createElement('div', {
        className: 'ls-collection-card' + (this._isSel(coll.id) ? ' ls-selected' : '') + (this._isAnc(coll.id) ? ' ls-ancestor-selected' : ''),
        tabindex: '0',
        'aria-label': `Collection: ${coll.name}`,
      });

      const icon = this._createElement('div', { className: 'ls-collection-icon' });
      icon.textContent = coll.icon || '\ud83d\udcda';
      card.appendChild(icon);

      const name = this._createElement('div', { className: 'ls-collection-name' });
      name.textContent = coll.name;
      card.appendChild(name);

      if (coll.meta) {
        const meta = this._createElement('div', { className: 'ls-collection-meta' });
        meta.textContent = coll.meta;
        card.appendChild(meta);
      }

      const actions = this._createElement('div', { className: 'ls-collection-actions' });

      const openBtn = this._createElement('button', {
        className: 'ls-btn ls-btn-open',
        'aria-label': `Open ${coll.name}`,
        onClick: (e) => {
          e.stopPropagation();
          this._collClicked(coll);
        },
      });
      openBtn.textContent = 'Open';
      actions.appendChild(openBtn);

      const selBtn = this._createElement('button', {
        className: 'ls-btn ls-btn-select' + (this._isSel(coll.id) ? ' ls-active' : ''),
        'aria-label': `Toggle select ${coll.name}`,
        onClick: (e) => {
          e.stopPropagation();
          this._toggleSel(coll.id);
          this._renderCollections();
        },
      });
      selBtn.textContent = this._isSel(coll.id) ? 'Deselect' : 'Select';
      actions.appendChild(selBtn);

      card.appendChild(actions);

      card.addEventListener('click', () => this._collClicked(coll));
      card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') this._collClicked(coll);
      });

      grid.appendChild(card);
    }

    main.appendChild(grid);
    this._renderBreadcrumb();
  }

  _collClicked(coll) {
    if (!coll.walls || coll.walls.length === 0) {
      this._toggleSel(coll.id);
      this._renderCollections();
      return;
    }
    this._pushNav('hex', { collection: coll, collectionRef: coll });
    this._renderHexRoom(coll);
  }

  // ─── Seeded RNG for consistent hand-drawn wobble ──────────────
  _rng(seed) {
    let s = seed;
    return () => { s = (s * 16807 + 0) % 2147483647; return (s - 1) / 2147483646; };
  }

  // ─── Renderer: Hex Room (SVG — hand-drawn style) ─────────────

  _renderHexRoom(coll) {
    this.currentView = 'hex';
    this.currentArgs = { collection: coll, collectionRef: coll };
    const main = this.el('main');
    if (!main) return;
    main.innerHTML = '';

    const walls = coll.walls || [];
    if (walls.length === 0) {
      const empty = this._createElement('div', { className: 'ls-empty' });
      empty.textContent = 'This collection has no walls.';
      main.appendChild(empty);
      return;
    }

    const cx = 290, cy = 260, oR = 210, iR = 105;
    const rng = this._rng(42);
    const wb = (v, a) => v + (rng() - 0.5) * a;

    const hPt = (r, i) => {
      const a = Math.PI / 3 * i - Math.PI / 2;
      return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
    };
    const outer = Array.from({ length: 6 }, (_, i) => hPt(oR, i));
    const inner = Array.from({ length: 6 }, (_, i) => hPt(iR, i));

    let s = '';

    // Floor hatching
    s += `<polygon points="${inner.map(p => p.join(',')).join(' ')}" fill="none" stroke="#ddd" stroke-width="0.5"/>`;
    for (let i = 0; i < 20; i++) {
      const t = i / 20;
      const x1 = inner[0][0] + (inner[1][0] - inner[0][0]) * t, y1 = inner[0][1] + (inner[1][1] - inner[0][1]) * t;
      const x2 = inner[4][0] + (inner[3][0] - inner[4][0]) * t, y2 = inner[4][1] + (inner[3][1] - inner[4][1]) * t;
      s += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#e0dbd0" stroke-width="0.3"/>`;
    }

    // Each wall with book details
    for (let w = 0; w < 6; w++) {
      const w2 = (w + 1) % 6;
      const oA = outer[w], oB = outer[w2], iA = inner[w], iB = inner[w2];

      // Depth hatching
      for (let h = 0; h < 8; h++) {
        const t = h / 8;
        const x1 = oA[0] + (iA[0] - oA[0]) * t, y1 = oA[1] + (iA[1] - oA[1]) * t;
        const x2 = oB[0] + (iB[0] - oB[0]) * t, y2 = oB[1] + (iB[1] - oB[1]) * t;
        s += `<line x1="${wb(x1, 0.5)}" y1="${wb(y1, 0.5)}" x2="${wb(x2, 0.5)}" y2="${wb(y2, 0.5)}" stroke="#c0b8a0" stroke-width="0.4" opacity="${0.2 + t * 0.3}"/>`;
      }

      // Shelf dividers (5 shelves)
      for (let sh = 0; sh <= 5; sh++) {
        const t = sh / 5;
        const sX = oA[0] + (oB[0] - oA[0]) * t, sY = oA[1] + (oB[1] - oA[1]) * t;
        const eX = iA[0] + (iB[0] - iA[0]) * t, eY = iA[1] + (iB[1] - iA[1]) * t;
        s += `<line x1="${wb(sX, 0.8)}" y1="${wb(sY, 0.8)}" x2="${wb(eX, 0.8)}" y2="${wb(eY, 0.8)}" stroke="#8a8070" stroke-width="${sh === 0 || sh === 5 ? '1' : '0.7'}"/>`;
      }

      // Book spines between shelf dividers
      for (let sh = 0; sh < 5; sh++) {
        const t1 = sh / 5, t2 = (sh + 1) / 5;
        const count = 8 + Math.floor(rng() * 6);
        for (let b = 0; b < count; b++) {
          const bt = 0.04 + (b / count) * 0.92;
          const t = t1 + (t2 - t1) * bt;
          const sX = oA[0] + (oB[0] - oA[0]) * t, sY = oA[1] + (oB[1] - oA[1]) * t;
          const eX = iA[0] + (iB[0] - iA[0]) * t, eY = iA[1] + (iB[1] - iA[1]) * t;
          const mX = sX + (eX - sX) * 0.08, mY = sY + (eY - sY) * 0.08;
          const nX = sX + (eX - sX) * (0.82 + rng() * 0.12), nY = sY + (eY - sY) * (0.82 + rng() * 0.12);
          s += `<line x1="${wb(mX, 0.6)}" y1="${wb(mY, 0.6)}" x2="${wb(nX, 0.6)}" y2="${wb(nY, 0.6)}" stroke="#5a5040" stroke-width="${0.5 + rng() * 1.2}" opacity="${0.25 + rng() * 0.35}" stroke-linecap="round"/>`;
        }
      }

      // Clickable zone
      s += `<polygon class="ls-hex-wall" tabindex="0" role="button" aria-label="Wall: ${w < walls.length ? walls[w].name : ''}" data-wall="${w}" points="${oA[0]},${oA[1]} ${oB[0]},${oB[1]} ${iB[0]},${iB[1]} ${iA[0]},${iA[1]}" fill="transparent" cursor="pointer"/>`;

      // Label
      if (w < walls.length) {
        const lx = (oA[0] + oB[0] + iA[0] + iB[0]) / 4, ly = (oA[1] + oB[1] + iA[1] + iB[1]) / 4 + 2;
        s += `<text class="ls-hex-label" x="${lx}" y="${ly}" text-anchor="middle">${walls[w].name}</text>`;
      }
    }

    // Outer hex (hand-drawn)
    let outerPath = 'M';
    for (let i = 0; i <= 6; i++) {
      const p = outer[i % 6];
      outerPath += `${wb(p[0], 1.2)},${wb(p[1], 1.2)} `;
      if (i === 0) outerPath += 'L';
    }
    s += `<path d="${outerPath}Z" fill="none" stroke="#3a3428" stroke-width="2"/>`;

    // Inner hex
    let innerPath = 'M';
    for (let i = 0; i <= 6; i++) {
      const p = inner[i % 6];
      innerPath += `${wb(p[0], 0.8)},${wb(p[1], 0.8)} `;
      if (i === 0) innerPath += 'L';
    }
    s += `<path d="${innerPath}Z" fill="none" stroke="#4a4438" stroke-width="1.5"/>`;

    // Connecting lines + corner circles + arrows
    for (let i = 0; i < 6; i++) {
      s += `<line x1="${wb(outer[i][0], 0.8)}" y1="${wb(outer[i][1], 0.8)}" x2="${wb(inner[i][0], 0.6)}" y2="${wb(inner[i][1], 0.6)}" stroke="#4a4438" stroke-width="1.3"/>`;
      const p = outer[i];
      s += `<circle cx="${p[0]}" cy="${p[1]}" r="4" fill="#faf8f4" stroke="#3a3428" stroke-width="1.5"/>`;
      const dx = p[0] - cx, dy = p[1] - cy, len = Math.sqrt(dx * dx + dy * dy);
      const ax = p[0] + dx / len * 22, ay = p[1] + dy / len * 22;
      const px = -dy / len * 9, py = dx / len * 9;
      s += `<polygon points="${ax},${ay} ${p[0] + px},${p[1] + py} ${p[0] - px},${p[1] - py}" fill="#3a3428" opacity="0.7"/>`;
    }

    // Center label
    s += `<text class="ls-hex-center-label" x="${cx}" y="${cy}" text-anchor="middle">${coll.name}</text>`;

    const div = this._createElement('div', { className: 'ls-hex-room-wrap' });
    div.innerHTML = `<svg class="ls-hex-svg" viewBox="0 0 580 520" role="img" aria-label="Hexagonal room: ${coll.name}">${s}</svg>`;

    // Bind click events on wall zones
    div.querySelectorAll('.ls-hex-wall').forEach(el => {
      const wi = parseInt(el.dataset.wall);
      if (wi < walls.length) {
        el.addEventListener('click', () => this._wallClicked(coll, walls[wi], wi));
        el.addEventListener('keydown', (e) => { if (e.key === 'Enter') this._wallClicked(coll, walls[wi], wi); });
      }
    });

    main.appendChild(div);
    this._renderBreadcrumb();
  }

  _hexPoints(cx, cy, r) {
    const pts = [];
    for (let i = 0; i < 6; i++) {
      const angle = (Math.PI / 3) * i - Math.PI / 2;
      pts.push([Math.round(cx + r * Math.cos(angle)), Math.round(cy + r * Math.sin(angle))]);
    }
    return pts;
  }

  _wallClicked(coll, wall, wallIdx) {
    this._pushNav('wall', { collection: coll, collectionRef: coll, wall, wallIdx });
    this._renderBookcase(wall, false);
  }

  // ─── Renderer: Bookcase (hand-drawn front-facing) ────────────

  _renderBookcase(wall, isQuery) {
    if (!isQuery) this.currentView = 'wall';
    const main = this.el('main');
    if (!main) return;
    main.innerHTML = '';

    const shelves = wall.shelves || [];
    if (shelves.length === 0) {
      const empty = this._createElement('div', { className: 'ls-empty' });
      empty.textContent = 'This wall has no shelves.';
      main.appendChild(empty);
      return;
    }

    const W = 700, padX = 40, padTop = 35;
    const shelfH = Math.min(95, 420 / shelves.length);
    const totalH = padTop + shelves.length * shelfH + 60;
    const fL = padX, fR = W - padX, fT = padTop, fB = padTop + shelves.length * shelfH + 15;

    const rng = this._rng(77);
    const wb = (v, a) => v + (rng() - 0.5) * a;
    let s = '';

    // Back wall texture
    for (let y = fT; y < fB; y += 6) {
      s += `<line x1="${fL + 2}" y1="${y}" x2="${fR - 2}" y2="${y}" stroke="#e8e2d4" stroke-width="0.3"/>`;
    }

    // Side panels with hatching
    s += `<path d="M${fL},${fT} L${fL - 18},${fT + 12} L${fL - 18},${fB + 12} L${fL},${fB} Z" fill="#f0ece3" stroke="#4a4438" stroke-width="1.3"/>`;
    s += `<path d="M${fR},${fT} L${fR + 18},${fT + 12} L${fR + 18},${fB + 12} L${fR},${fB} Z" fill="#f0ece3" stroke="#4a4438" stroke-width="1.3"/>`;
    for (let y = fT; y < fB; y += 4) {
      s += `<line x1="${fL - 16}" y1="${y + 12}" x2="${fL - 2}" y2="${y + 1}" stroke="#c0b8a0" stroke-width="0.3"/>`;
      s += `<line x1="${fR + 2}" y1="${y + 1}" x2="${fR + 16}" y2="${y + 12}" stroke="#c0b8a0" stroke-width="0.3"/>`;
    }

    // Top molding
    s += `<path d="M${fL},${fT} Q${W / 2},${fT - 18} ${fR},${fT}" fill="none" stroke="#3a3428" stroke-width="1.5"/>`;
    s += `<path d="M${fL + 5},${fT + 4} Q${W / 2},${fT - 10} ${fR - 5},${fT + 4}" fill="none" stroke="#8a8070" stroke-width="0.6"/>`;
    s += `<rect x="${fL}" y="${fT}" width="${fR - fL}" height="${fB - fT}" fill="none" stroke="#3a3428" stroke-width="1.8"/>`;

    // Shelves
    for (let sh = 0; sh < shelves.length; sh++) {
      const shelf = shelves[sh];
      const sy = fT + sh * shelfH;
      const ny = sy + shelfH;

      // Shelf plank
      if (sh > 0) {
        s += `<line x1="${fL}" y1="${wb(sy, 0.4)}" x2="${fR}" y2="${wb(sy, 0.4)}" stroke="#5a5040" stroke-width="1.5"/>`;
        s += `<line x1="${fL}" y1="${wb(sy + 4, 0.3)}" x2="${fR}" y2="${wb(sy + 4, 0.3)}" stroke="#a09880" stroke-width="0.6"/>`;
        for (let g = 0; g < 3; g++) {
          const gx = fL + 40 + rng() * (fR - fL - 80);
          s += `<path d="M${gx},${sy} Q${gx + 15},${sy + 2} ${gx + 30},${sy}" fill="none" stroke="#c0b8a0" stroke-width="0.3"/>`;
        }
      }

      // Books
      const vols = shelf.volumes || [];
      const bArea = fR - fL - 30;
      const bW = Math.min(28, bArea / (vols.length * 1.4));
      const totalBW = vols.length * bW * 1.3;
      const sx = fL + 15 + (bArea - totalBW) / 2;

      for (let b = 0; b < vols.length; b++) {
        const vol = vols[b];
        const bx = sx + b * bW * 1.3 + rng() * 3;
        const bh = shelfH - 14 - rng() * 10;
        const by = ny - bh - 5;
        const lean = (rng() - 0.5) * 3;
        const f = this._freshness(vol.fresh);
        const op = f === 'stale' ? 0.45 : f === 'moderate' ? 0.7 : 1;

        const corners = [[wb(bx, 0.5), wb(by, 0.5)], [wb(bx + bW, 0.5), wb(by, 0.5)], [wb(bx + bW, 0.3), wb(by + bh, 0.3)], [wb(bx, 0.3), wb(by + bh, 0.3)]];
        s += `<polygon points="${corners.map(c => c.join(',')).join(' ')}" fill="#faf8f4" stroke="#4a4438" stroke-width="1" opacity="${op}" transform="rotate(${lean},${bx + bW / 2},${by + bh})"/>`;
        s += `<line x1="${wb(bx + 2.5, 0.3)}" y1="${by + 5}" x2="${wb(bx + 2.5, 0.3)}" y2="${by + bh - 5}" stroke="#a09880" stroke-width="0.5" opacity="${op}"/>`;
        s += `<line x1="${wb(bx + bW - 2.5, 0.3)}" y1="${by + 5}" x2="${wb(bx + bW - 2.5, 0.3)}" y2="${by + bh - 5}" stroke="#a09880" stroke-width="0.5" opacity="${op}"/>`;
        const tlY = by + bh * 0.25;
        for (let l = 0; l < Math.min(4, Math.floor(bW / 5)); l++) {
          const lw = bW * (0.3 + rng() * 0.4), lx = bx + (bW - lw) / 2;
          s += `<line x1="${wb(lx, 0.3)}" y1="${tlY + l * 4.5}" x2="${wb(lx + lw, 0.3)}" y2="${tlY + l * 4.5}" stroke="#666" stroke-width="0.5" opacity="${op}"/>`;
        }
        if (rng() > 0.6) {
          for (let hy = by + 3; hy < by + bh - 3; hy += 3.5) {
            s += `<line x1="${bx + 2}" y1="${hy}" x2="${bx + bW - 2}" y2="${hy}" stroke="#ddd8cc" stroke-width="0.3" opacity="${op * 0.6}"/>`;
          }
        }
        if (f === 'stale') s += `<circle cx="${bx + bW / 2}" cy="${by - 4}" r="2.5" fill="var(--ls-stale)" opacity="0.6"/>`;
      }

      // Shelf label
      s += `<text x="${fR - 12}" y="${sy + shelfH / 2 + 4}" font-family="EB Garamond" font-size="12" fill="#8a8070" text-anchor="end" font-style="italic" pointer-events="none">${shelf.name}</text>`;

      // Clickable zone
      s += `<rect class="ls-bookcase-shelf" data-shelf="${sh}" x="${fL}" y="${sy}" width="${fR - fL}" height="${shelfH}" fill="transparent" tabindex="0" role="button" aria-label="Shelf: ${shelf.name}" cursor="pointer"/>`;
    }

    // Bottom + feet
    s += `<line x1="${fL}" y1="${fB}" x2="${fR}" y2="${fB}" stroke="#3a3428" stroke-width="2"/>`;
    s += `<path d="M${fL + 8},${fB} L${fL + 2},${fB + 14} L${fL + 36},${fB + 14} L${fL + 30},${fB}" fill="none" stroke="#5a5040" stroke-width="1.2"/>`;
    s += `<path d="M${fR - 30},${fB} L${fR - 36},${fB + 14} L${fR - 2},${fB + 14} L${fR - 8},${fB}" fill="none" stroke="#5a5040" stroke-width="1.2"/>`;

    const div = this._createElement('div', { className: 'ls-bookcase-wrap' });
    div.innerHTML = `<svg class="ls-bookcase-svg" viewBox="0 0 ${W} ${totalH}" role="img" aria-label="Bookcase: ${wall.name}">${s}</svg>`;

    // Bind shelf click events
    div.querySelectorAll('.ls-bookcase-shelf').forEach(el => {
      const si = parseInt(el.dataset.shelf);
      el.addEventListener('click', () => this._shelfClicked(shelves[si], si));
      el.addEventListener('keydown', (e) => { if (e.key === 'Enter') this._shelfClicked(shelves[si], si); });
    });

    main.appendChild(div);
    if (!isQuery) this._renderBreadcrumb();
  }

  _spineColor(idx, freshness) {
    const hues = [210, 30, 150, 350, 50, 270, 180, 100, 330, 60];
    const h = hues[idx % hues.length];
    const sat = freshness === 'stale' ? 20 : freshness === 'fresh' ? 70 : 45;
    const l = 35 + (idx % 3) * 10;
    return `hsl(${h},${sat}%,${l}%)`;
  }

  _shelfClicked(shelf, shelfIdx) {
    const coll = this.currentArgs.collectionRef || this.currentArgs.collection;
    const wallIdx = this.currentArgs.wallIdx;
    this._pushNav('shelf', {
      collection: coll,
      collectionRef: coll,
      wall: this.currentArgs.wall,
      wallIdx,
      shelf,
      shelfIdx,
    });
    this._renderVolumes(shelf);
  }

  // ─── Renderer: Volumes (book spines on shelf) ────────────────

  _renderVolumes(shelf) {
    this.currentView = 'shelf';
    this.currentArgs = { ...this.currentArgs, shelf };
    const main = this.el('main');
    if (!main) return;
    main.innerHTML = '';

    const vols = shelf.volumes || [];
    if (vols.length === 0) {
      const empty = this._createElement('div', { className: 'ls-empty' });
      empty.textContent = 'This shelf is empty.';
      main.appendChild(empty);
      return;
    }

    const container = this._createElement('div', { className: 'ls-volumes-container' });

    // Shelf surface
    const shelfBar = this._createElement('div', { className: 'ls-volumes-shelf-bar' });
    container.appendChild(shelfBar);

    const row = this._createElement('div', { className: 'ls-volumes-row' });

    const coll = this.currentArgs.collectionRef || this.currentArgs.collection;
    const wallIdx = this.currentArgs.wallIdx;
    const shelfIdx = this.currentArgs.shelfIdx;

    for (let vi = 0; vi < vols.length; vi++) {
      const vol = vols[vi];
      const freshness = this._freshness(vol.fresh);
      const volPath = coll && wallIdx != null && shelfIdx != null
        ? this._path(coll.id, wallIdx, shelfIdx, vi)
        : null;

      const spine = this._createElement('div', {
        className:
          'ls-volume-spine' +
          ` ls-freshness-${freshness}` +
          (volPath && this._isSel(volPath) ? ' ls-selected' : '') +
          (vi === this.focusedVolume ? ' ls-volume-focused' : ''),
        tabindex: '0',
        'aria-label': `Volume: ${vol.n}`,
        dataset: { volIdx: String(vi) },
      });
      spine.style.backgroundColor = this._spineColor(vi, freshness);
      spine.style.height = (60 + (vol.n.length % 5) * 8) + 'px';

      const label = this._createElement('span', { className: 'ls-volume-label' });
      label.textContent = vol.n;
      spine.appendChild(label);

      const freshDot = this._createElement('span', {
        className: `ls-volume-dot ls-freshness-${freshness}`,
      });
      spine.appendChild(freshDot);

      spine.addEventListener('click', () => this._volClicked(vi));
      spine.addEventListener('mouseenter', (e) => this._showPreview(e, vol, volPath));
      spine.addEventListener('mouseleave', () => this._hidePreview());
      spine.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') this._volClicked(vi);
      });

      row.appendChild(spine);
    }

    container.appendChild(row);
    main.appendChild(container);
    this._renderBreadcrumb();
  }

  _volClicked(volIdx) {
    const coll = this.currentArgs.collectionRef || this.currentArgs.collection;
    const wallIdx = this.currentArgs.wallIdx;
    const shelfIdx = this.currentArgs.shelfIdx;
    if (coll == null || wallIdx == null || shelfIdx == null) return;
    const p = this._path(coll.id, wallIdx, shelfIdx, volIdx);
    this._toggleSel(p);
    this._renderVolumes(this.currentArgs.shelf);
  }

  // ─── Renderer: Query collections ─────────────────────────────

  _renderQueryCollections() {
    const main = this.el('main');
    if (!main) return;
    main.innerHTML = '';

    if (!this.queryLibrary || this.queryLibrary.length === 0) {
      const empty = this._createElement('div', { className: 'ls-empty' });
      empty.textContent = 'No results found.';
      main.appendChild(empty);
      return;
    }

    const header = this._createElement('div', { className: 'ls-query-header' });
    const input = this.el('search-input');
    header.textContent = `Results for "${input ? input.value : ''}" (${this.queryLibrary.length} volumes)`;
    main.appendChild(header);

    const exitBtn = this._createElement('button', {
      className: 'ls-btn ls-btn-exit-query',
      onClick: () => this._exitQueryMode(),
    });
    exitBtn.textContent = 'Exit Search';
    main.appendChild(exitBtn);

    const list = this._createElement('div', { className: 'ls-query-results' });

    for (const result of this.queryLibrary) {
      const item = this._createElement('div', {
        className:
          'ls-query-item' + (this._isSel(result.path) ? ' ls-selected' : ''),
        tabindex: '0',
        'aria-label': `Volume: ${result.volume.n}`,
      });

      const info = this._createElement('div', { className: 'ls-query-info' });

      const name = this._createElement('strong', { className: 'ls-query-name' });
      name.textContent = result.volume.n;
      info.appendChild(name);

      const loc = this._createElement('span', { className: 'ls-query-location' });
      loc.textContent = ` in ${result.collection.name} > ${result.wall.name} > ${result.shelf.name}`;
      info.appendChild(loc);

      const freshness = this._freshness(result.volume.fresh);
      const badge = this._createElement('span', {
        className: `ls-query-freshness ls-freshness-${freshness}`,
      });
      badge.textContent = freshness;
      info.appendChild(badge);

      const scoreEl = this._createElement('span', { className: 'ls-query-score' });
      scoreEl.textContent = `score: ${result.score}`;
      info.appendChild(scoreEl);

      item.appendChild(info);

      if (result.volume.preview) {
        const preview = this._createElement('p', { className: 'ls-query-preview' });
        preview.textContent = result.volume.preview;
        item.appendChild(preview);
      }

      if (result.volume.tags && result.volume.tags.length) {
        const tags = this._createElement('div', { className: 'ls-query-tags' });
        for (const t of result.volume.tags) {
          const tag = this._createElement('span', { className: 'ls-query-tag' });
          tag.textContent = t;
          tags.appendChild(tag);
        }
        item.appendChild(tags);
      }

      const actions = this._createElement('div', { className: 'ls-query-actions' });
      const selBtn = this._createElement('button', {
        className: 'ls-btn ls-btn-select' + (this._isSel(result.path) ? ' ls-active' : ''),
        onClick: (e) => {
          e.stopPropagation();
          this._toggleSel(result.path);
          this._renderQueryCollections();
        },
      });
      selBtn.textContent = this._isSel(result.path) ? 'Deselect' : 'Select';
      actions.appendChild(selBtn);

      const navBtn = this._createElement('button', {
        className: 'ls-btn ls-btn-navigate',
        onClick: (e) => {
          e.stopPropagation();
          this._exitQueryMode();
          this._navigateToResult(result);
        },
      });
      navBtn.textContent = 'Go to shelf';
      actions.appendChild(navBtn);

      item.appendChild(actions);

      item.addEventListener('click', () => {
        this._toggleSel(result.path);
        this._renderQueryCollections();
      });

      list.appendChild(item);
    }

    main.appendChild(list);
  }

  _navigateToResult(result) {
    const coll = result.collection;
    const wallIdx = result.wallIdx;
    const wall = result.wall;
    const shelfIdx = result.shelfIdx;
    const shelf = result.shelf;

    this.navStack = [];
    this._pushNav('hex', { collection: coll, collectionRef: coll });
    this._pushNav('wall', {
      collection: coll,
      collectionRef: coll,
      wall,
      wallIdx,
    });
    this._pushNav('shelf', {
      collection: coll,
      collectionRef: coll,
      wall,
      wallIdx,
      shelf,
      shelfIdx,
    });
    this._renderVolumes(shelf);
  }

  // ─── Public API ──────────────────────────────────────────────

  getSelected() {
    return [...this.selected];
  }

  clearSelection() {
    this.selected.clear();
    this._renderSidebar();
    this._updateRecommendations();
    this._renderCurrentView();
  }

  setData(data) {
    this.data = data;
    this.selected.clear();
    this._goToCollections();
  }

  setTheme(theme) {
    this.container.dataset.theme = theme;
  }

  destroy() {
    this.container.removeEventListener('keydown', this._boundKeyHandler);
    this.container.removeEventListener('mousemove', this._boundMouseMove);
    this.container.innerHTML = '';
    this.data = [];
    this.selected.clear();
    this.navStack = [];
    this.queryMode = false;
    this.queryLibrary = null;
  }
}

// Works as plain <script> tag (global) or ES module import
if (typeof window !== 'undefined') {
  window.LibrarySelector = LibrarySelector;
}
