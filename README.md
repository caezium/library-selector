# Library Selector

A visual, hierarchical source picker for RAG systems. Browse knowledge sources through hand-drawn library illustrations — hexagonal rooms, bookcases, and book spines — selecting context at any granularity level.

## Why this exists

Most RAG interfaces use flat file pickers or tag filters. Library Selector gives your knowledge base a spatial, browsable structure — users drill through collections, rooms, shelves, and individual volumes. The hand-drawn SVG aesthetic makes the interaction feel tangible rather than clinical.

Built for agentic knowledge systems where users need to curate which sources an AI assistant can access.

## Quick start

```html
<link rel="stylesheet" href="library-selector/src/styles.css">

<div id="library"></div>

<script type="module">
  import LibrarySelector from './library-selector/src/library-selector.js';

  const lib = new LibrarySelector(document.getElementById('library'), {
    data: [
      {
        id: 'docs',
        name: 'Documentation',
        icon: '\u{1F4D6}',
        meta: '2 walls',
        walls: [
          { name: 'Guides', shelves: [
            { name: 'Getting Started', volumes: [
              { n: 'Quick Start', fresh: '2026-03-28', preview: 'Get up and running in 5 minutes.', tags: ['setup'] },
              { n: 'Configuration', fresh: '2026-03-15', preview: 'All config options explained.', tags: ['config'] },
            ]}
          ]},
          { name: 'API Reference', shelves: [
            { name: 'REST', volumes: [
              { n: 'Endpoints', fresh: '2026-04-01', preview: '42 REST endpoints.', tags: ['api', 'rest'] },
            ]}
          ]}
        ]
      }
    ],
    onSelect: (selected) => {
      console.log('Selected sources:', selected);
      // Pass to your RAG pipeline
    }
  });
</script>
```

## Installation

No build step. Copy `src/` into your project, or:

```bash
npm install library-selector
```

```js
import LibrarySelector from 'library-selector';
import 'library-selector/styles';
```

## Data model

```
Collection → Wall → Shelf → Volume
(folder)    (category) (group)  (document)
```

```js
const data = [
  {
    id: 'docs',              // unique string ID
    name: 'Documentation',   // display name
    icon: '\u{1F4D6}',       // emoji for list view
    meta: '4 walls, 28 volumes',
    walls: [{
      name: 'Engineering',
      shelves: [{
        name: 'Architecture',
        volumes: [{
          n: 'System Design RFC',       // display name
          fresh: '2026-03-30',          // ISO date (last indexed)
          preview: 'Microservices...',  // tooltip snippet
          tags: ['architecture']        // for search scoring
        }]
      }]
    }]
  }
];
```

## Constructor options

```js
new LibrarySelector(container, {
  data: [],                    // required — array of collections
  recommendations: {},         // optional — { 'Volume Name': ['Related 1', 'Related 2'] }
  scoreVolume: (vol, query) => number,  // optional — override relevance scoring
  onSelect: (paths) => {},     // callback when selection changes
  onQuery: (queryText) => {},  // callback when query mode enters
  theme: 'light'               // 'light' or 'dark'
});
```

## Public API

| Method | Description |
|--------|-------------|
| `getSelected()` | Returns array of selected paths (`['docs/0/1/2', 'code/1']`) |
| `clearSelection()` | Deselects everything |
| `setData(data)` | Replace the library data and re-render |
| `setTheme('dark')` | Switch between `'light'` and `'dark'` themes |
| `destroy()` | Remove all DOM and event listeners |

## Events

The container element fires these `CustomEvent`s:

```js
container.addEventListener('source:select', (e) => {
  e.detail.path;      // the path that was selected
  e.detail.selected;  // full array of all selected paths
});

container.addEventListener('source:deselect', (e) => {
  e.detail.path;
  e.detail.selected;
});

container.addEventListener('query:enter', (e) => {
  e.detail.query;    // the search query text
});

container.addEventListener('query:exit', () => {});
```

## Selection paths

Selections are slash-delimited index paths:

```
"docs"         → entire collection
"docs/0"       → first wall
"docs/0/1"     → second shelf of first wall
"docs/0/1/2"   → third volume of that shelf
```

Selecting a parent subsumes all children. Selecting `"docs/0"` auto-covers all shelves and volumes in that wall.

## Features

**Drill-down navigation** — Collections list → hexagonal room → bookcase → shelf with individual volumes. Each level rendered as hand-drawn SVG.

**Query-first mode** — Type a question, hit Enter. The library re-organizes into a relevance-ranked structure. Override `scoreVolume` to plug in your own scoring (embeddings, BM25).

**Freshness indicators** — Books fade based on their `fresh` date. Green dot = last 7 days, amber = last 60 days, red = stale. Stale volumes render at reduced opacity.

**Recommendations** — Select a volume and related sources are suggested. Populate the `recommendations` map from co-retrieval data.

**Search filter** — Type in the search bar to filter and highlight matching collections in real-time.

**Preview tooltips** — Hover over book spines to see name, snippet, freshness, and tags.

**Multi-level selection** — Select at any granularity: entire collection, wall, shelf, or individual volume.

**Keyboard navigation** — Arrow keys to move between books, Enter to select, Escape to go back.

**Dark mode** — `setTheme('dark')` or set `data-theme="dark"` on the container.

**Responsive** — SVGs scale down for smaller screens. Sidebar collapses on mobile.

## Overriding relevance scoring

The default scoring is keyword-based. For a real system, plug in your backend:

```js
new LibrarySelector(container, {
  data: myData,
  scoreVolume: async (vol, query) => {
    const res = await fetch('/api/score', {
      method: 'POST',
      body: JSON.stringify({ volumeId: vol.n, query })
    });
    return (await res.json()).score;
  }
});
```

## Theming

Override CSS variables on `.library-selector`:

```css
.library-selector {
  --ls-accent: #8b5cf6;
  --ls-paper: #fefce8;
  --ls-ink: #1c1917;
}
```

See `src/styles.css` for the full list of `--ls-*` variables.

## Browser support

Modern browsers with ES module support. No transpilation needed. No dependencies.

## License

MIT
