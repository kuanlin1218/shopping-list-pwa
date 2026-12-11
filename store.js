const STORAGE_KEY = 'categorized-shopping-list.v1';

export function createId() {
  return crypto.randomUUID();
}

function initialState() {
  return {
    stores: [],
    selected: 'all',
  };
}

export function loadState() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved !== null) return { state: JSON.parse(saved), error: false };
    return { state: initialState(), error: false };
  } catch {
    return { state: initialState(), error: true };
  }
}

export function saveState(state) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

export function orderById(entries, order) {
  const entriesById = new Map(entries.map(entry => [entry.id, entry]));
  return order.map(id => entriesById.get(id));
}
