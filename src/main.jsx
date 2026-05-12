import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowLeft, ArrowRight, GripVertical, Loader2, Plus, Search } from 'lucide-react';
import './styles.css';

const PAGE_SIZE = 20;
const API_BASE = '/api';
const READ_WRITE_BATCH_MS = 1_000;
const ADD_BATCH_MS = 10_000;

function dedupe(values) {
  return Array.from(new Set(values));
}

async function requestJson(url, options) {
  const response = await fetch(url, options);

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }

  return response.json();
}

function createRequestQueue(flushDelay) {
  const entries = new Map();
  let timer = null;

  const flush = () => {
    const batch = Array.from(entries.values());
    entries.clear();
    timer = null;

    for (const entry of batch) {
      requestJson(entry.url, entry.options).then(entry.resolve).catch(entry.reject);
    }
  };

  return {
    enqueue(key, url, options) {
      const previous = entries.get(key);

      if (previous) {
        previous.reject(new DOMException('Request deduplicated', 'AbortError'));
      }

      const promise = new Promise((resolve, reject) => {
        entries.set(key, { url, options, resolve, reject });
      });

      if (!timer) {
        timer = window.setTimeout(flush, flushDelay);
      }

      return promise;
    }
  };
}

function createAddQueue(flushDelay) {
  const ids = new Set();
  const subscribers = new Map();
  let timer = null;

  const flush = async () => {
    const batchIds = Array.from(ids);
    ids.clear();
    timer = null;

    try {
      const response = await requestJson(`${API_BASE}/items`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: batchIds })
      });

      for (const id of batchIds) {
        subscribers.get(id)?.resolve(response);
        subscribers.delete(id);
      }
    } catch (error) {
      for (const id of batchIds) {
        subscribers.get(id)?.reject(error);
        subscribers.delete(id);
      }
    }
  };

  return {
    enqueue(id) {
      if (ids.has(id)) {
        return subscribers.get(id).promise;
      }

      ids.add(id);

      const deferred = {};
      deferred.promise = new Promise((resolve, reject) => {
        deferred.resolve = resolve;
        deferred.reject = reject;
      });
      subscribers.set(id, deferred);

      if (!timer) {
        timer = window.setTimeout(flush, flushDelay);
      }

      return deferred.promise;
    }
  };
}

const readWriteQueue = createRequestQueue(READ_WRITE_BATCH_MS);
const addQueue = createAddQueue(ADD_BATCH_MS);

function useDebouncedValue(value, delay) {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delay);
    return () => window.clearTimeout(timer);
  }, [value, delay]);

  return debounced;
}

function usePagedItems(endpoint, query, refreshKey) {
  const [items, setItems] = useState([]);
  const [page, setPage] = useState(0);
  const [hasMore, setHasMore] = useState(true);
  const [loading, setLoading] = useState(false);
  const [total, setTotal] = useState(0);
  const requestId = useRef(0);
  const loadingRef = useRef(false);

  const loadPage = useCallback(
    async (nextPage, replace = false) => {
      if (loadingRef.current) {
        return;
      }

      const currentRequest = ++requestId.current;
      loadingRef.current = true;
      setLoading(true);

      try {
        const url = `${API_BASE}${endpoint}?q=${encodeURIComponent(query)}&page=${nextPage}`;
        const data = await readWriteQueue.enqueue(
          `GET:${url}`,
          url
        );

        if (currentRequest !== requestId.current) {
          return;
        }

        setItems((current) => (replace ? data.items : dedupe([...current, ...data.items])));
        setPage(data.page);
        setHasMore(data.hasMore);
        setTotal(data.total);
      } catch (error) {
        if (error.name !== 'AbortError') {
          throw error;
        }
      } finally {
        if (currentRequest === requestId.current) {
          loadingRef.current = false;
          setLoading(false);
        }
      }
    },
    [endpoint, query]
  );

  useEffect(() => {
    requestId.current += 1;
    loadingRef.current = false;
    setItems([]);
    setPage(0);
    setHasMore(true);
    setTotal(0);
    setLoading(false);
  }, [endpoint, query, refreshKey]);

  useEffect(() => {
    loadPage(0, true);
  }, [loadPage, query, refreshKey]);

  const loadMore = useCallback(() => {
    if (!loading && hasMore) {
      loadPage(page + 1);
    }
  }, [hasMore, loadPage, loading, page]);

  return { items, hasMore, loadMore, loading, total };
}

function useIntersectionLoad(hasMore, loading, onLoadMore) {
  const markerRef = useRef(null);

  useEffect(() => {
    const marker = markerRef.current;
    if (!marker) {
      return undefined;
    }

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting && hasMore && !loading) {
          onLoadMore();
        }
      },
      { rootMargin: '120px' }
    );

    observer.observe(marker);
    return () => observer.disconnect();
  }, [hasMore, loading, onLoadMore]);

  return markerRef;
}

function Panel({
  title,
  total,
  query,
  onQueryChange,
  items,
  loading,
  hasMore,
  onLoadMore,
  children,
  footer
}) {
  const markerRef = useIntersectionLoad(hasMore, loading, onLoadMore);

  return (
    <section className="panel">
      <header className="panel__header">
        <div>
          <h2>{title}</h2>
          <span>{total.toLocaleString('ru-RU')} элементов</span>
        </div>
      </header>

      <label className="search-field">
        <Search size={18} aria-hidden="true" />
        <input
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          inputMode="numeric"
          placeholder="Фильтр по ID"
        />
      </label>

      {footer}

      <div className="list" role="list">
        {items.map(children)}

        <div ref={markerRef} className="scroll-marker">
          {loading && (
            <span>
              <Loader2 size={18} className="spin" aria-hidden="true" />
              Загрузка
            </span>
          )}
          {!loading && !hasMore && items.length > 0 && <span>Все видимые элементы загружены</span>}
          {!loading && items.length === 0 && <span>Ничего не найдено</span>}
        </div>
      </div>
    </section>
  );
}

function App() {
  const [leftQuery, setLeftQuery] = useState('');
  const [rightQuery, setRightQuery] = useState('');
  const [selected, setSelected] = useState([]);
  const [newId, setNewId] = useState('');
  const [status, setStatus] = useState('Состояние загружается');
  const [refreshKey, setRefreshKey] = useState(0);
  const [draggedId, setDraggedId] = useState(null);

  const debouncedLeftQuery = useDebouncedValue(leftQuery.trim(), 250);
  const debouncedRightQuery = useDebouncedValue(rightQuery.trim(), 250);

  const availableList = usePagedItems('/items/available', debouncedLeftQuery, refreshKey);
  const selectedList = usePagedItems('/items/selected', debouncedRightQuery, refreshKey);

  const selectedSet = useMemo(() => new Set(selected), [selected]);

  const persistSelection = useCallback(async (nextSelected) => {
    setSelected(nextSelected);
    setStatus('Изменение поставлено в очередь, применение до 1 сек.');
    try {
      await readWriteQueue.enqueue('PUT:/selection', `${API_BASE}/selection`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ selected: nextSelected })
      });
      window.setTimeout(() => setRefreshKey((key) => key + 1), 1_150);
    } catch (error) {
      if (error.name !== 'AbortError') {
        setStatus('Не удалось сохранить изменение выбора');
      }
    }
  }, []);

  useEffect(() => {
    let cancelled = false;

    readWriteQueue
      .enqueue('GET:/state', `${API_BASE}/state`)
      .then((data) => {
        if (cancelled) {
          return;
        }

        setSelected(data.selected);
        setStatus('Готово');
        setRefreshKey((key) => key + 1);
      })
      .catch(() => {
        if (!cancelled) {
          setStatus('Не удалось загрузить состояние');
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const addNewId = async (event) => {
    event.preventDefault();
    const id = Number(newId);

    if (!Number.isSafeInteger(id) || id <= 0) {
      setStatus('ID должен быть положительным целым числом');
      return;
    }

    setStatus(`ID ${id} поставлен в клиентскую очередь добавления, отправка до 10 сек.`);
    let data;

    try {
      data = await addQueue.enqueue(id);
    } catch {
      setStatus(`Не удалось добавить ID ${id}`);
      return;
    }

    if (data.accepted.includes(id)) {
      setNewId('');
      setStatus(`ID ${id} отправлен на сервер, применение до 10 сек.`);
      window.setTimeout(() => setRefreshKey((key) => key + 1), 10_250);
      return;
    }

    setStatus(`ID ${id} уже существует или ожидает добавления`);
  };

  const selectItem = (id) => {
    if (selectedSet.has(id)) {
      return;
    }

    persistSelection([...selected, id]);
  };

  const removeItem = (id) => {
    persistSelection(selected.filter((selectedId) => selectedId !== id));
  };

  const reorderSelected = (targetId) => {
    if (!draggedId || draggedId === targetId) {
      return;
    }

    const nextSelected = [...selected];
    const from = nextSelected.indexOf(draggedId);
    const to = nextSelected.indexOf(targetId);

    if (from === -1 || to === -1) {
      return;
    }

    nextSelected.splice(from, 1);
    nextSelected.splice(to, 0, draggedId);
    persistSelection(nextSelected);
  };

  return (
    <main className="app">
      <header className="app__header">
        <div>
          <h1>Выбор элементов</h1>
          <p>{status}</p>
        </div>
        <div className="counter">
          <strong>{selected.length.toLocaleString('ru-RU')}</strong>
          <span>выбрано</span>
        </div>
      </header>

      <div className="workspace">
        <Panel
          title="Все элементы"
          total={availableList.total}
          query={leftQuery}
          onQueryChange={setLeftQuery}
          items={availableList.items}
          loading={availableList.loading}
          hasMore={availableList.hasMore}
          onLoadMore={availableList.loadMore}
          footer={
            <form className="add-form" onSubmit={addNewId}>
              <input
                value={newId}
                onChange={(event) => setNewId(event.target.value)}
                inputMode="numeric"
                placeholder="Новый ID"
              />
              <button type="submit" aria-label="Добавить ID">
                <Plus size={18} aria-hidden="true" />
              </button>
            </form>
          }
        >
          {(id) => (
            <article className="row" key={id} role="listitem">
              <span>ID {id}</span>
              <button type="button" onClick={() => selectItem(id)} aria-label={`Выбрать ${id}`}>
                <ArrowRight size={18} aria-hidden="true" />
              </button>
            </article>
          )}
        </Panel>

        <Panel
          title="Выбранные"
          total={selectedList.total}
          query={rightQuery}
          onQueryChange={setRightQuery}
          items={selectedList.items}
          loading={selectedList.loading}
          hasMore={selectedList.hasMore}
          onLoadMore={selectedList.loadMore}
        >
          {(id) => (
            <article
              className="row row--draggable"
              key={id}
              role="listitem"
              draggable
              onDragStart={() => setDraggedId(id)}
              onDragOver={(event) => event.preventDefault()}
              onDrop={() => reorderSelected(id)}
              onDragEnd={() => setDraggedId(null)}
            >
              <GripVertical size={18} aria-hidden="true" />
              <span>ID {id}</span>
              <button type="button" onClick={() => removeItem(id)} aria-label={`Убрать ${id}`}>
                <ArrowLeft size={18} aria-hidden="true" />
              </button>
            </article>
          )}
        </Panel>
      </div>
    </main>
  );
}

createRoot(document.getElementById('root')).render(<App />);
