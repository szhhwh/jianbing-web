import { useState } from "preact/hooks";
import { LIMITS } from "../../shared/protocol";
import { api, errMsg } from "../api";
import type { RoomStore } from "../room/store";
import { navigate } from "../router";
import { Sheet } from "../ui/Sheet";
import { toast } from "../ui/Toast";

export function RoomSettingsSheet(props: { store: RoomStore; onClose: () => void }) {
  const { store } = props;
  const room = store.room!;
  const isOwner = store.me?.role === "owner";
  const [name, setName] = useState(room.name);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmName, setConfirmName] = useState("");
  const [busy, setBusy] = useState(false);
  const link = `${location.origin}/r/${room.id}?c=${room.inviteCode}`;

  async function call(fn: () => Promise<{ warning?: string }>, ok?: string) {
    setBusy(true);
    try {
      const { warning } = await fn();
      if (warning) toast(warning, "error");
      else if (ok) toast(ok);
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setBusy(false);
    }
  }

  const patch = (body: Record<string, unknown>, ok?: string) =>
    call(() => api(`/api/rooms/${room.id}`, { method: "PATCH", body }), ok);

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      toast("邀请链接已复制");
    } catch {
      toast("复制失败，请长按链接手动复制", "error");
    }
  }

  async function share() {
    try {
      await navigator.share({ title: `一起来摊煎饼：${room.name}`, url: link });
    } catch {
      // 用户取消
    }
  }

  const members = [...store.members].sort((a, b) =>
    a.role === b.role ? a.joinedAt - b.joinedAt : a.role === "owner" ? -1 : 1,
  );

  return (
    <Sheet title="房间" onClose={props.onClose}>
      {isOwner ? (
        <div class="field">
          <label>房间名</label>
          <div class="invite-box">
            <input
              class="input"
              value={name}
              maxLength={LIMITS.roomNameMax * 2}
              onInput={(e) => setName(e.currentTarget.value)}
            />
            <button
              class="btn"
              disabled={busy || !name.trim() || name.trim() === room.name}
              onClick={() => patch({ name }, "已改名")}
            >
              保存
            </button>
          </div>
        </div>
      ) : (
        <div style={{ fontFamily: "var(--kai)", fontSize: 22, marginBottom: 8 }}>{room.name}</div>
      )}

      <div class="section-title">邀请朋友</div>
      <div class="invite-box">
        <input class="input" value={link} readOnly onFocus={(e) => e.currentTarget.select()} />
        <button class="btn" onClick={copy}>
          复制
        </button>
      </div>
      <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
        {"share" in navigator && (
          <button class="btn small" onClick={share}>
            分享…
          </button>
        )}
        {isOwner && (
          <button
            class="btn small"
            disabled={busy}
            onClick={() => call(() => api(`/api/rooms/${room.id}/invite/reset`, { body: {} }), "旧链接已失效")}
          >
            重置链接
          </button>
        )}
      </div>

      {isOwner && (
        <>
          <div class="section-title">权限</div>
          <div class="switch-row">
            <div>
              <div>锁定房间</div>
              <div class="d">锁定后只有房主可以放置和修改诗句</div>
            </div>
            <button
              class={`switch ${room.locked ? "on" : ""}`}
              aria-pressed={room.locked}
              disabled={busy}
              onClick={() => patch({ locked: !room.locked })}
            />
          </div>
          <div class="switch-row">
            <div>
              <div>允许成员修改他人诗句</div>
              <div class="d">关闭时，成员只能移动和删除自己的诗句</div>
            </div>
            <button
              class={`switch ${room.allowEditOthers ? "on" : ""}`}
              aria-pressed={room.allowEditOthers}
              disabled={busy}
              onClick={() => patch({ allowEditOthers: !room.allowEditOthers })}
            />
          </div>
        </>
      )}

      <div class="section-title">
        成员 {members.length}/{LIMITS.maxMembersPerRoom}
      </div>
      {members.map((m) => (
        <div class="member" key={m.userId}>
          <span class={`dot ${store.online.has(m.userId) ? "" : "off"}`} />
          <span class="n">
            {m.username}
            {m.userId === store.me?.userId ? "（我）" : ""}
          </span>
          {m.role === "owner" && <span class="badge owner">房主</span>}
          {isOwner && m.role !== "owner" && (
            <button
              class="btn small danger"
              disabled={busy}
              onClick={() => {
                if (confirm(`确定把 ${m.username} 移出房间？`))
                  call(() => api(`/api/rooms/${room.id}/kick`, { body: { userId: m.userId } }), "已移出");
              }}
            >
              移出
            </button>
          )}
        </div>
      ))}

      <div class="section-title">危险操作</div>
      {isOwner ? (
        confirmDelete ? (
          <div>
            <p class="hint">
              删除后所有成员将无法进入。房间会在“最近删除”中保留 {LIMITS.purgeDays} 天，期间可以恢复，之后彻底清除。
              请输入房间名「{room.name}」确认：
            </p>
            <input class="input" value={confirmName} onInput={(e) => setConfirmName(e.currentTarget.value)} />
            <div class="sheet-actions">
              <button class="btn" onClick={() => setConfirmDelete(false)}>
                取消
              </button>
              <button
                class="btn danger solid"
                disabled={busy || confirmName.trim() !== room.name}
                onClick={() =>
                  call(async () => {
                    const result = await api(`/api/rooms/${room.id}`, { method: "DELETE", body: { confirmName: confirmName.trim() } });
                    navigate("/", true);
                    return result;
                  }, "房间已删除，可在“最近删除”中恢复")
                }
              >
                删除房间
              </button>
            </div>
          </div>
        ) : (
          <button class="btn danger block" onClick={() => setConfirmDelete(true)}>
            删除房间
          </button>
        )
      ) : (
        <button
          class="btn danger block"
          disabled={busy}
          onClick={() => {
            if (confirm("确定退出该房间？退出后需要重新通过邀请链接加入。"))
              call(async () => {
                const result = await api(`/api/rooms/${room.id}/leave`, { body: {} });
                navigate("/", true);
                return result;
              }, "已退出房间");
          }}
        >
          退出房间
        </button>
      )}
    </Sheet>
  );
}
