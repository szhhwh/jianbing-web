import type { BoardInfo, Line } from "../../shared/protocol";
import { isBoardSize, MAX_BOARD_SIDE, type BoardSize } from "../../shared/rules";
import { t } from "../../shared/i18n";

export const GUEST_BOARD_ID = "local:guest";
export const FIRST_LOCAL_BOARD_ID = "guest";

export interface GuestBoard {
  seq: number;
  lastOpId: string | null;
  lines: Line[];
}

const EMPTY_BOARD: GuestBoard = { seq: 0, lastOpId: null, lines: [] };
const STORE = "boards";
const CATALOG = "board_catalog";
type LegacyBoardInfo = Pick<BoardInfo, "id" | "name" | "createdAt">;

export class GuestBoardChanged extends Error {}
export class GuestBoardMissing extends Error {
  constructor() {
    super(t("board.guestBoardMissing"));
  }
}

async function openBoard(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("jianbing-guest", 3);
    request.onupgradeneeded = (event) => {
      if (event.oldVersion === 0) request.result.createObjectStore(STORE);
      const transaction = request.transaction!;
      const catalog = event.oldVersion < 2
        ? request.result.createObjectStore(CATALOG, { keyPath: "id" })
        : transaction.objectStore(CATALOG);
      const boards = transaction.objectStore(STORE);

      if (event.oldVersion < 2) {
        const oldBoard = boards.get(FIRST_LOCAL_BOARD_ID);
        oldBoard.onsuccess = () => {
          catalog.add({
            id: FIRST_LOCAL_BOARD_ID,
            name: t("protocol.firstBoardName"),
            createdAt: event.oldVersion === 0 ? Date.now() : null,
            savedAt: null,
            lineCount: (oldBoard.result as GuestBoard | undefined)?.lines.length ?? 0,
          } satisfies BoardInfo);
        };
      } else {
        const entries = catalog.openCursor();
        entries.onsuccess = () => {
          const cursor = entries.result;
          if (!cursor) return;
          const { id, name, createdAt } = cursor.value as LegacyBoardInfo;
          const oldBoard = boards.get(id);
          oldBoard.onsuccess = () => {
            cursor.update({
              id,
              name,
              createdAt: createdAt || null,
              savedAt: null,
              lineCount: (oldBoard.result as GuestBoard | undefined)?.lines.length ?? 0,
            } satisfies BoardInfo);
            cursor.continue();
          };
        };
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function resultOf<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function listGuestBoards(): Promise<BoardInfo[]> {
  const db = await openBoard();
  try {
    return await resultOf<BoardInfo[]>(db.transaction(CATALOG).objectStore(CATALOG).getAll());
  } finally {
    db.close();
  }
}

export async function createGuestBoard(name: string, size?: BoardSize): Promise<BoardInfo> {
  if (size !== undefined && !isBoardSize(size)) throw new Error(t("boards.invalidSize", { max: MAX_BOARD_SIDE }));
  const createdAt = Date.now();
  const id = crypto.randomUUID?.() ?? `${createdAt.toString(36)}-${Math.random().toString(36).slice(2)}`;
  const board: BoardInfo = { id, name, size, createdAt, lineCount: 0, savedAt: null };
  const db = await openBoard();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction([CATALOG, STORE], "readwrite");
      transaction.objectStore(CATALOG).add(board);
      transaction.objectStore(STORE).add(EMPTY_BOARD, board.id);
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
    });
    return board;
  } finally {
    db.close();
  }
}

export async function renameGuestBoard(id: string, name: string): Promise<BoardInfo> {
  const db = await openBoard();
  try {
    return await new Promise<BoardInfo>((resolve, reject) => {
      const transaction = db.transaction(CATALOG, "readwrite");
      const catalog = transaction.objectStore(CATALOG);
      let renamed: BoardInfo | undefined;
      const request = catalog.get(id);
      request.onsuccess = () => {
        const board = request.result as BoardInfo | undefined;
        if (!board) return;
        renamed = { ...board, name };
        catalog.put(renamed);
      };
      transaction.oncomplete = () => renamed ? resolve(renamed) : reject(new GuestBoardMissing());
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

export async function deleteGuestBoard(id: string): Promise<void> {
  const db = await openBoard();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction([STORE, CATALOG], "readwrite");
      transaction.objectStore(STORE).delete(id);
      transaction.objectStore(CATALOG).delete(id);
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

export async function loadGuestBoard(id: string): Promise<(GuestBoard & BoardInfo) | null> {
  const db = await openBoard();
  try {
    const transaction = db.transaction([CATALOG, STORE]);
    const [info, board] = await Promise.all([
      resultOf<BoardInfo | undefined>(transaction.objectStore(CATALOG).get(id)),
      resultOf<GuestBoard | undefined>(transaction.objectStore(STORE).get(id)),
    ]);
    return info ? { ...(board ?? EMPTY_BOARD), ...info } : null;
  } finally {
    db.close();
  }
}

export async function saveGuestBoard(id: string, board: GuestBoard): Promise<void> {
  const db = await openBoard();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction([STORE, CATALOG], "readwrite");
      const store = transaction.objectStore(STORE);
      const catalog = transaction.objectStore(CATALOG);
      const entry = catalog.get(id);
      let failure: Error | undefined;
      entry.onsuccess = () => {
        const info = entry.result as BoardInfo | undefined;
        if (!info) {
          failure = new GuestBoardMissing();
          transaction.abort();
          return;
        }
        const current = store.get(id);
        current.onsuccess = () => {
          if ((current.result?.seq ?? 0) !== board.seq - 1) {
            failure = new GuestBoardChanged();
            transaction.abort();
            return;
          }
          catalog.put({ ...info, lineCount: board.lines.length, savedAt: Date.now() } satisfies BoardInfo);
          store.put(board, id);
        };
      };
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(failure ?? transaction.error);
    });
  } finally {
    db.close();
  }
}
