import { Box, Copy, History, MessageCircle, MoreHorizontal, Settings, Trash2, X } from "lucide-react";
import type { ContextMenuItem } from "../../shared/ContextMenu";
import type { PetChatPage } from "./PetChatSettings";

export function petChatCopyTarget(target: Element) {
  const body = target.closest("[data-pet-message-text]");
  const selection = body?.ownerDocument.getSelection();
  const selected = body?.contains(selection?.anchorNode ?? null) && body.contains(selection?.focusNode ?? null)
    ? selection?.toString() : undefined;
  return selected?.trim() ? selected : body?.textContent?.trim() || undefined;
}

export function petChatMenuItems({ page, copyText, onCopy, onPage, onMore, onClear, onClose, windowItems = [] }: {
  page: PetChatPage;
  copyText?: string;
  onCopy: (text: string) => void;
  onPage: (page: PetChatPage) => void;
  onMore: () => void;
  onClear: () => void;
  onClose: () => void;
  windowItems?: ContextMenuItem[];
}): ContextMenuItem[] {
  return [
    ...(copyText ? [{ id: "copy", label: "复制", icon: <Copy size={14} aria-hidden="true" />, onSelect: () => onCopy(copyText) }] : []),
    ...(page !== "chat" ? [{ id: "chat", label: "回到聊天", icon: <MessageCircle size={14} aria-hidden="true" />, onSelect: () => onPage("chat") }] : []),
    ...(page !== "settings" ? [{ id: "settings", label: "设置", icon: <Settings size={14} aria-hidden="true" />, onSelect: () => onPage("settings") }] : []),
    { id: "records", label: "调用记录", icon: <History size={14} aria-hidden="true" />, onSelect: () => onPage("records") },
    { id: "skills", label: "全部技能", icon: <Box size={14} aria-hidden="true" />, onSelect: () => onPage("skills") },
    ...windowItems,
    { id: "more", label: "更多操作…", icon: <MoreHorizontal size={14} aria-hidden="true" />, onSelect: onMore },
    { id: "clear", label: "清理聊天记录", icon: <Trash2 size={14} aria-hidden="true" />, danger: true, separated: true, onSelect: onClear },
    { id: "close", label: "关闭", icon: <X size={14} aria-hidden="true" />, onSelect: onClose },
  ];
}
