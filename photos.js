const STORE_NAME = 'item-photos';
let database;

function openDatabase() {
  if (!database) {
    database = new Promise((resolve, reject) => {
      const request = indexedDB.open('shopping-list-photos', 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME);
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          database = undefined;
        };
        resolve(db);
      };
      request.onerror = () => reject(request.error);
    }).catch(error => {
      database = undefined;
      throw error;
    });
  }
  return database;
}

async function transact(mode, operation) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE_NAME, mode);
    const request = operation(transaction.objectStore(STORE_NAME));
    transaction.oncomplete = () => resolve(request?.result);
    transaction.onabort = () => reject(transaction.error);
    transaction.onerror = () => reject(transaction.error);
  });
}

export function getPhoto(itemId) {
  return transact('readonly', store => store.get(itemId));
}

export function savePhoto(itemId, photo) {
  return transact('readwrite', store => store.put(photo, itemId));
}

export function deletePhoto(itemId) {
  return transact('readwrite', store => store.delete(itemId));
}

export function deleteUnusedPhotos(getUsedIds) {
  return transact('readwrite', store => {
    const usedIds = getUsedIds();
    const request = store.openKeyCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      if (!usedIds.has(cursor.primaryKey)) store.delete(cursor.primaryKey);
      cursor.continue();
    };
  });
}

export async function preparePhoto(file) {
  const source = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = source;
    await image.decode();

    const scale = Math.min(1, 1280 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext('2d');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);

    return await new Promise((resolve, reject) => {
      canvas.toBlob(photo => {
        if (photo) resolve(photo);
        else reject(new Error('Cannot encode photo'));
      }, 'image/jpeg', 0.84);
    });
  } finally {
    URL.revokeObjectURL(source);
  }
}
