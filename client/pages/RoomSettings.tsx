import { useState } from "preact/hooks";
import { LIMITS } from "../../shared/protocol";
import { t } from "../../shared/i18n";
import { api, errMsg } from "../api";
import type { RoomStore } from "../room/store";
import { openPanel, showHome, useRoute } from "../router";
import { Sheet } from "../ui/Sheet";
import { toast } from "../ui/Toast";

export function RoomSettingsSheet(props: { store: RoomStore }) {
  const { store } = props;
  const room = store.room!;
  const isOwner = store.me?.role === "owner";
  const [name, setName] = useState(room.name);
  const { href, panel, closePanel } = useRoute();
  const confirmDelete = panel?.kind === "room-delete";
  const [confirmName, setConfirmName] = useState("");
  const [busy, setBusy] = useState(false);
  const link = `${location.origin}/r/${room.id}?c=${room.inviteCode}`;
  const nameDirty = !!name.trim() && name.trim() !== room.name;
  const canShare = "share" in navigator;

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
      toast(t("roomSettings.inviteCopied"));
    } catch {
      toast(t("roomSettings.copyFailedManual"), "error");
    }
  }

  async function share() {
    try {
      await navigator.share({ title: t("roomSettings.shareTitle", { name: room.name }), url: link });
    } catch {
      // 用户取消
    }
  }

  const members = [...store.members].sort((a, b) =>
    a.role === b.role ? a.joinedAt - b.joinedAt : a.role === "owner" ? -1 : 1,
  );

  return (
    <Sheet title={t("roomSettings.title")} onClose={closePanel} closeDisabled={busy}>
      {isOwner ? (
        <div class="field">
          <label for="room-settings-name">{t("roomSettings.roomNameLabel")}</label>
          <div class="field-row">
            <input
              id="room-settings-name"
              class="input"
              value={name}
              maxLength={LIMITS.roomNameMax * 2}
              onInput={(e) => setName(e.currentTarget.value)}
            />
            <button
              class={`btn ${nameDirty ? "primary" : "quiet"}`}
              disabled={busy || !nameDirty}
              onClick={() => patch({ name }, t("roomSettings.renamed"))}
            >
              {t("common.save")}
            </button>
          </div>
        </div>
      ) : (
        <div style={{ fontFamily: "var(--kai)", fontSize: 22, marginBottom: 8 }}>{room.name}</div>
      )}

      <div class="section-title">{t("roomSettings.inviteFriends")}</div>
      <input
        class="input invite-link"
        value={link}
        readOnly
        aria-label={t("roomSettings.inviteLinkLabel")}
        onFocus={(e) => e.currentTarget.select()}
      />
      <div class="action-row">
        <button class="btn primary" onClick={copy}>
          {t("roomSettings.copyLinkBtn")}
        </button>
        {canShare && (
          <button class="btn" onClick={share}>
            {t("roomSettings.shareBtn")}
          </button>
        )}
      </div>
      {isOwner && (
        <div class="inline-action">
          <button
            class="btn-text danger"
            disabled={busy}
            onClick={() => {
              if (confirm(t("roomSettings.resetInviteConfirm")))
                call(() => api(`/api/rooms/${room.id}/invite/reset`, { body: {} }), t("roomSettings.inviteReset"));
            }}
          >
            {t("roomSettings.resetInviteBtn")}
          </button>
          <span class="hint">{t("roomSettings.resetInviteHint")}</span>
        </div>
      )}

      {isOwner && (
        <>
          <div class="section-title">{t("roomSettings.permissions")}</div>
          <div class="switch-row">
            <div>
              <div>{t("roomSettings.lockRoom")}</div>
              <div class="d">{t("roomSettings.lockRoomDesc")}</div>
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
              <div>{t("roomSettings.allowEditOthers")}</div>
              <div class="d">{t("roomSettings.allowEditOthersDesc")}</div>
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
        {t("roomSettings.membersTitle", { count: members.length, max: LIMITS.maxMembersPerRoom })}
      </div>
      {members.map((m) => (
        <div class="member" key={m.userId}>
          <span class={`dot ${store.online.has(m.userId) ? "" : "off"}`} />
          <span class="n">
            {m.username}
            {m.userId === store.me?.userId ? t("roomSettings.meSuffix") : ""}
          </span>
          {m.role === "owner" && <span class="badge owner">{t("roomSettings.ownerBadge")}</span>}
          {isOwner && m.role !== "owner" && (
            <button
              class="btn-text danger"
              aria-label={t("roomSettings.kickAria", { name: m.username })}
              disabled={busy}
              onClick={() => {
                if (confirm(t("roomSettings.kickConfirm", { name: m.username })))
                  call(() => api(`/api/rooms/${room.id}/kick`, { body: { userId: m.userId } }), t("roomSettings.kicked"));
              }}
            >
              {t("roomSettings.kickBtn")}
            </button>
          )}
        </div>
      ))}

      <div class="section-title">{t("roomSettings.dangerZone")}</div>
      {isOwner ? (
        confirmDelete ? (
          <div>
            <p class="hint">
              {t("roomSettings.deleteRoomHint", { days: LIMITS.purgeDays, name: room.name })}
            </p>
            <input
              class="input"
              aria-label={t("roomSettings.confirmNameLabel")}
              value={confirmName}
              onInput={(e) => setConfirmName(e.currentTarget.value)}
            />
            <div class="sheet-actions">
              <button class="btn" disabled={busy} onClick={closePanel}>
                {t("common.cancel")}
              </button>
              <button
                class="btn danger solid"
                disabled={busy || confirmName.trim() !== room.name}
                onClick={() =>
                  call(async () => {
                    const result = await api(`/api/rooms/${room.id}`, { method: "DELETE", body: { confirmName: confirmName.trim() } });
                    showHome("online", href);
                    return result;
                  }, t("roomSettings.roomDeleted"))
                }
              >
                {t("roomSettings.deleteRoomBtn")}
              </button>
            </div>
          </div>
        ) : (
          <>
            <p class="hint danger-note">{t("roomSettings.deleteRoomBrief", { days: LIMITS.purgeDays })}</p>
            <button class="btn danger block" disabled={busy} onClick={() => {
              setConfirmName("");
              openPanel({ kind: "room-delete" });
            }}>
              {t("roomSettings.deleteRoomBtn")}
            </button>
          </>
        )
      ) : (
        <>
          <p class="hint danger-note">{t("roomSettings.leaveRoomBrief")}</p>
          <button
            class="btn danger block"
            disabled={busy}
            onClick={() => {
              if (confirm(t("roomSettings.leaveConfirm")))
                call(async () => {
                  const result = await api(`/api/rooms/${room.id}/leave`, { body: {} });
                  showHome("online", href);
                  return result;
                }, t("roomSettings.leftRoom"));
            }}
          >
            {t("roomSettings.leaveRoomBtn")}
          </button>
        </>
      )}
    </Sheet>
  );
}
