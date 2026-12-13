import { useEffect, useState } from "preact/hooks";
import type { Line, RoomBoards } from "../../shared/protocol";
import { api, errMsg } from "../api";
import { useRoute } from "../router";
import { toast } from "../ui/Toast";
import type { RoomStore } from "./store";

export function useBoardPreview(session: RoomStore, state?: RoomBoards) {
  const { panels, closePanels } = useRoute();
  const request = panels.find((panel) => panel.kind === "board-preview");
  const board = state && request && request.activeBoardId === state.activeBoardId
    ? state.boards.find((item) => item.id === request.id && item.id !== state.activeBoardId)
    : undefined;
  const [snapshot, setSnapshot] = useState<RoomStore | null>(null);
  const [error, setError] = useState("");
  const preview = board ? snapshot : null;

  useEffect(() => {
    if (!request || session.status === "ended") return;
    if (error) toast(error, "error");
    if (error || !board) closePanels();
  }, [request, board, error, session.status]);

  useEffect(() => {
    setError("");
    if (!board) {
      setSnapshot(null);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    void api<{ lines: Line[] }>(`/api/rooms/${session.roomId}/boards/${board.id}`, { signal })
      .then(({ lines }) => {
        if (!signal.aborted) setSnapshot(session.preview(board, lines));
      })
      .catch((cause) => {
        if (!signal.aborted) setError(errMsg(cause));
      });
    return () => controller.abort();
  }, [session, board?.id, board?.savedAt]);

  return { preview, loading: !!board && preview?.boardId !== board.id };
}
