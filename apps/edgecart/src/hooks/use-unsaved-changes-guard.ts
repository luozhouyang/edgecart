import { useConfirm } from "@/components/common/confirm-dialog";
import { shouldBlockNavigation } from "@/lib/admin/form-dirty";
import { useBlocker } from "@tanstack/react-router";
import { useCallback, useRef } from "react";

/**
 * Prompts before in-app navigation or browser unload while an editor has
 * unsaved changes. Uses the router's blocker so links, navigate calls and
 * browser back/forward all go through the same confirmation.
 */
export function useUnsavedChangesGuard({
  dirty,
  message,
}: {
  dirty: boolean;
  message: string;
}) {
  const confirm = useConfirm();
  const dirtyRef = useRef(dirty);
  const messageRef = useRef(message);
  dirtyRef.current = dirty;
  messageRef.current = message;

  const shouldBlockFn = useCallback(
    () =>
      shouldBlockNavigation({
        dirty: dirtyRef.current,
        message: messageRef.current,
        confirm: (prompt) =>
          confirm({
            title: prompt,
            confirmLabel: "Discard changes",
            destructive: true,
          }),
      }),
    [confirm]
  );

  const enableBeforeUnload = useCallback(() => dirtyRef.current, []);

  useBlocker({ shouldBlockFn, enableBeforeUnload });
}
