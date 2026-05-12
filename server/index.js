import cors from 'cors';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const PAGE_SIZE = 20;
const INITIAL_MAX_ID = 1_000_000;

const app = express();
app.use(cors());
app.use(express.json({ limit: '1mb' }));

const allIds = new Set(Array.from({ length: INITIAL_MAX_ID }, (_, index) => index + 1));
let selectedOrder = [];
const selectedIds = new Set();

const pendingAddIds = new Set();
let pendingSelectionPatch = null;

function parsePositiveInteger(value) {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    return null;
  }
  return parsed;
}

function matchesFilter(id, query) {
  return !query || String(id).includes(query);
}

function normalizePage(value) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
}

function paginate(ids, page) {
  const start = page * PAGE_SIZE;
  const items = ids.slice(start, start + PAGE_SIZE);

  return {
    items,
    page,
    pageSize: PAGE_SIZE,
    hasMore: start + PAGE_SIZE < ids.length,
    total: ids.length
  };
}

function getLeftIds(query) {
  const result = [];

  for (const id of allIds) {
    if (!selectedIds.has(id) && matchesFilter(id, query)) {
      result.push(id);
    }
  }

  return result;
}

function getRightIds(query) {
  return selectedOrder.filter((id) => matchesFilter(id, query));
}

function applyAddQueue() {
  if (pendingAddIds.size === 0) {
    return;
  }

  for (const id of pendingAddIds) {
    allIds.add(id);
  }
  pendingAddIds.clear();
}

function applySelectionPatch() {
  if (!pendingSelectionPatch) {
    return;
  }

  const { selected } = pendingSelectionPatch;
  const uniqueIds = [];
  const seen = new Set();

  for (const id of selected) {
    if (!allIds.has(id) || seen.has(id)) {
      continue;
    }

    seen.add(id);
    uniqueIds.push(id);
  }

  selectedOrder = uniqueIds;
  selectedIds.clear();
  for (const id of selectedOrder) {
    selectedIds.add(id);
  }

  pendingSelectionPatch = null;
}

setInterval(applyAddQueue, 10_000);
setInterval(applySelectionPatch, 1_000);

app.get('/api/state', (_req, res) => {
  res.json({
    selected: selectedOrder,
    pendingAddCount: pendingAddIds.size,
    pendingSelection: Boolean(pendingSelectionPatch)
  });
});

app.get('/api/items/available', (req, res) => {
  const query = String(req.query.q || '').trim();
  const page = normalizePage(req.query.page);
  res.json(paginate(getLeftIds(query), page));
});

app.get('/api/items/selected', (req, res) => {
  const query = String(req.query.q || '').trim();
  const page = normalizePage(req.query.page);
  res.json(paginate(getRightIds(query), page));
});

app.post('/api/items', (req, res) => {
  const rawIds = Array.isArray(req.body?.ids) ? req.body.ids : [req.body?.id];
  const accepted = [];
  const duplicated = [];
  const invalid = [];

  for (const rawId of rawIds) {
    const id = parsePositiveInteger(rawId);

    if (!id) {
      invalid.push(rawId);
      continue;
    }

    if (allIds.has(id) || pendingAddIds.has(id)) {
      duplicated.push(id);
      continue;
    }

    pendingAddIds.add(id);
    accepted.push(id);
  }

  res.status(202).json({
    accepted,
    duplicated,
    invalid,
    applyInMs: 10_000
  });
});

app.put('/api/selection', (req, res) => {
  const selected = Array.isArray(req.body?.selected)
    ? req.body.selected.map(parsePositiveInteger).filter(Boolean)
    : [];

  pendingSelectionPatch = { selected };

  res.status(202).json({
    selectedCount: selected.length,
    applyInMs: 1_000
  });
});

const distPath = path.join(__dirname, '..', 'dist');
app.use(express.static(distPath));

app.use((_req, res) => {
  res.sendFile(path.join(distPath, 'index.html'));
});

app.listen(PORT, () => {
  console.log(`Server is listening on http://localhost:${PORT}`);
});
