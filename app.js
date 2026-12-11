import { createId, loadState, saveState, orderById } from './store.js';
import { makeSortable } from './sortable.js';

const $ = selector => document.querySelector(selector);
const { state, error } = loadState();
const filters = $('#filters');
const lists = $('#lists');
const addStore = $('#new-store');
const storageAlert = $('#storage-alert');
const cards = new Map();
let draftStore;

function updateStorageAlert(hasError) {
  storageAlert.hidden = !hasError;
  storageAlert.textContent = hasError ? '無法讀取或儲存瀏覽器資料，請確認網站的儲存權限。' : '';
}

function persist() {
  updateStorageAlert(!saveState(state));
}

function announce(message) {
  $('#announcement').textContent = message;
}

function updateFilters() {
  for (const filter of filters.children) {
    filter.setAttribute('aria-pressed', String(filter.dataset.store === state.selected));
  }
}

function renderFilters() {
  filters.hidden = state.stores.length === 0;
  const existing = new Map(Array.from(filters.children, filter => [filter.dataset.store, filter]));
  const options = [{ id: 'all', name: '全部顯示' }, ...state.stores];
  let next = filters.firstElementChild;
  for (const { id, name } of options) {
    let filter = existing.get(id);
    if (!filter) {
      filter = document.createElement('button');
      filter.type = 'button';
      filter.className = 'filter';
      filter.dataset.store = id;
      filter.addEventListener('click', () => {
        state.selected = id;
        persist();
        updateFilters();
        renderLists();
      });
    }
    if (filter.textContent !== name) filter.textContent = name;
    if (filter !== next) filters.insertBefore(filter, next);
    next = filter.nextElementSibling;
    existing.delete(id);
  }
  for (const filter of existing.values()) filter.remove();
  updateFilters();
}

function readName(input) {
  const name = input.value.trim();
  if (name) {
    clearNameError(input);
  } else {
    input.setAttribute('aria-invalid', 'true');
    input.form.querySelector('.field-error').hidden = false;
    input.focus();
  }
  return name;
}

function clearNameError(input) {
  input.removeAttribute('aria-invalid');
  input.form.querySelector('.field-error').hidden = true;
}

document.addEventListener('input', event => {
  if (event.target.matches('input[aria-invalid="true"]')) clearNameError(event.target);
});

function stepQuantity(input, delta) {
  const parts = /^(\d+)(.*)$/u.exec(input.value.trim());
  if (!parts && input.value.trim()) {
    input.focus();
    return;
  }
  const next = BigInt(parts?.[1] ?? '1') + BigInt(delta);
  const value = `${next > 0n ? next : 1n}${parts?.[2] ?? ''}`;
  if (value.length <= input.maxLength && input.value !== value) {
    input.value = value;
    input.dispatchEvent(new Event('change'));
  }
}

document.addEventListener('click', event => {
  const step = event.target.closest('[data-step]');
  if (step) stepQuantity(step.closest('.quantity').querySelector('input'), Number(step.dataset.step));
});

function renderItem(store, item) {
  const row = $('#item-template').content.firstElementChild.cloneNode(true);
  row.dataset.id = item.id;
  const name = row.querySelector('.item-name');
  const quantity = row.querySelector('.item-quantity');
  const handle = row.querySelector('.handle');
  const check = row.querySelector('.check');
  const remove = row.querySelector('.remove');
  name.value = item.name;
  quantity.value = item.quantity;
  check.checked = item.bought;

  function updateLabels() {
    handle.setAttribute('aria-label', `排序 ${item.name}，使用上下方向鍵移動`);
    check.setAttribute('aria-label', `標記 ${item.name} 為已購買`);
    remove.setAttribute('aria-label', `刪除 ${item.name}`);
  }

  updateLabels();
  check.addEventListener('change', () => {
    item.bought = check.checked;
    persist();
  });

  name.addEventListener('change', () => {
    item.name = name.value.trim() || item.name;
    name.value = item.name;
    updateLabels();
    persist();
  });
  quantity.addEventListener('change', () => {
    item.quantity = quantity.value.trim() || '1';
    quantity.value = item.quantity;
    persist();
  });
  for (const input of [name, quantity]) {
    input.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.isComposing) input.blur();
    });
  }

  remove.addEventListener('click', () => {
    const sibling = row.nextElementSibling ?? row.previousElementSibling;
    store.items = store.items.filter(entry => entry !== item);
    persist();
    row.remove();
    (sibling?.querySelector('.remove') ?? cards.get(store.id).querySelector('.new-item')).focus({ preventScroll: true });
    announce(`已刪除 ${item.name}`);
  });
  return row;
}

function createCard(store) {
  const card = $('#store-template').content.firstElementChild.cloneNode(true);
  const nameForm = card.querySelector('.store-heading');
  const storeName = nameForm.elements.store;
  const storeHandle = card.querySelector('.store-handle');
  storeName.value = store.name;
  if (store.name) card.dataset.id = store.id;
  const list = card.querySelector('.items');
  list.append(...store.items.map(item => renderItem(store, item)));
  const form = card.querySelector('.add-item');
  const itemInput = form.elements.namedItem('item');
  const addItem = card.querySelector('.new-item');
  const deleteButton = card.querySelector('.delete-store');

  function updateStoreLabels() {
    storeHandle.setAttribute('aria-label', `排序商家 ${store.name}，使用上下方向鍵移動`);
    deleteButton.setAttribute('aria-label', store.name ? `刪除商家 ${store.name}` : '刪除商家');
  }

  updateStoreLabels();
  function saveName(name) {
    if (name === store.name) return;
    store.name = name;
    storeName.value = name;
    updateStoreLabels();
    if (draftStore === store) {
      state.stores.push(store);
      draftStore = undefined;
      card.dataset.id = store.id;
      updateStoreHandles();
      announce(`已新增商家 ${name}`);
    }
    persist();
    renderFilters();
  }

  function openItemForm() {
    form.hidden = false;
    addItem.setAttribute('aria-expanded', 'true');
    itemInput.focus();
  }

  function closeItemForm() {
    form.reset();
    clearNameError(itemInput);
    form.hidden = true;
    addItem.setAttribute('aria-expanded', 'false');
    addItem.focus();
  }

  nameForm.addEventListener('submit', event => {
    event.preventDefault();
    const name = readName(storeName);
    if (!name) return;
    saveName(name);
    openItemForm();
  });
  storeName.addEventListener('change', () => {
    const name = storeName.value.trim();
    if (name) saveName(name);
    storeName.value = store.name;
  });
  addItem.addEventListener('click', () => {
    const name = readName(storeName);
    if (!name) return;
    saveName(name);
    openItemForm();
  });
  form.querySelector('.cancel-item').addEventListener('click', closeItemForm);
  form.addEventListener('submit', event => {
    event.preventDefault();
    const name = readName(itemInput);
    if (!name) return;
    const quantity = form.elements.quantity.value.trim() || '1';
    const item = { id: createId(), name, quantity, bought: false };
    store.items.push(item);
    persist();
    list.append(renderItem(store, item));
    closeItemForm();
    announce(`已新增 ${name}`);
  });

  const confirmation = card.querySelector('.delete-store-confirm');
  const cancel = confirmation.querySelector('.cancel-delete');
  deleteButton.addEventListener('click', () => {
    confirmation.hidden = false;
    deleteButton.setAttribute('aria-expanded', 'true');
    cancel.focus();
  });
  cancel.addEventListener('click', () => {
    confirmation.hidden = true;
    deleteButton.setAttribute('aria-expanded', 'false');
    deleteButton.focus();
  });
  confirmation.querySelector('.confirm-delete').addEventListener('click', () => {
    if (draftStore === store) draftStore = undefined;
    state.stores = state.stores.filter(entry => entry !== store);
    if (state.selected === store.id) state.selected = 'all';
    cards.delete(store.id);
    saveStores();
    addStore.focus();
    if (store.name) announce(`已刪除商家 ${store.name}`);
  });

  makeSortable(list, (order, row, index) => {
    store.items = orderById(store.items, order);
    persist();
    announce(`${row.querySelector('.item-name').value} 已移到第 ${index + 1} 位`);
  });
  return card;
}

function updateStoreHandles() {
  const canSort = state.selected === 'all' && state.stores.length > 1;
  for (const card of lists.children) {
    card.querySelector('.store-handle').hidden = !canSort || !card.dataset.id;
  }
}

function renderLists() {
  const visible = state.stores.filter(store => state.selected === 'all' || store.id === state.selected);
  if (draftStore && state.selected === 'all') visible.push(draftStore);
  const visibleCards = visible.map(store => {
    if (!cards.has(store.id)) cards.set(store.id, createCard(store));
    return cards.get(store.id);
  });
  lists.replaceChildren(...visibleCards);
  updateStoreHandles();
}

function saveStores() {
  persist();
  renderFilters();
  renderLists();
}

addStore.addEventListener('click', () => {
  draftStore ??= { id: createId(), name: '', items: [] };
  if (state.selected !== 'all') {
    state.selected = 'all';
    persist();
    updateFilters();
  }
  renderLists();
  cards.get(draftStore.id).querySelector('.store-name').focus();
});

makeSortable(lists, (order, card, index) => {
  state.stores = orderById(state.stores, order);
  persist();
  renderFilters();
  announce(`${card.querySelector('.store-name').value} 已移到第 ${index + 1} 位`);
});

const install = $('#install');
let installPrompt;
window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  installPrompt = event;
  install.hidden = false;
});
window.addEventListener('appinstalled', () => {
  installPrompt = undefined;
  install.hidden = true;
});
install.addEventListener('click', async () => {
  const prompt = installPrompt;
  installPrompt = undefined;
  install.hidden = true;
  await prompt?.prompt();
});

updateStorageAlert(error);
renderFilters();
renderLists();

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./service-worker.js').catch(error => {
    console.warn('離線功能註冊失敗', error);
  });
}
