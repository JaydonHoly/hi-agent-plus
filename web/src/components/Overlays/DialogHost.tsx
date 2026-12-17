import { useEffect, useRef, useState, type FormEvent, type MouseEvent } from "react";
import type { DialogState } from "../../types.ts";

export function DialogHost({
  dialog,
  onResolve,
}: {
  dialog: DialogState | null;
  onResolve: (value: string | boolean | null) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!dialog) return;
    if (dialog.kind === "prompt") {
      setValue(dialog.value);
      setError(null);
    }
    const element = dialogRef.current;
    if (element && !element.open) {
      if (typeof element.showModal === "function") element.showModal();
      else element.setAttribute("open", "");
    }
    if (dialog.kind === "prompt") {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
    return () => {
      if (element?.open) element.close();
    };
  }, [dialog]);

  if (!dialog) return null;

  const cancelValue = dialog.kind === "confirm" ? false : null;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!dialog) return;
    if (dialog.kind === "confirm") {
      onResolve(true);
      return;
    }
    const trimmed = value.trim();
    const message = dialog.validate ? dialog.validate(trimmed) : trimmed ? null : "内容不能为空";
    if (message) {
      setError(message);
      inputRef.current?.focus();
      return;
    }
    onResolve(trimmed);
  }

  function cancel() {
    onResolve(cancelValue);
  }

  function onBackdropClick(event: MouseEvent<HTMLDialogElement>) {
    if (event.target === event.currentTarget) cancel();
  }

  return (
    <dialog
      ref={dialogRef}
      className="dialog"
      onCancel={(event) => {
        event.preventDefault();
        cancel();
      }}
      onClick={onBackdropClick}
    >
      <form className="dialog-form" noValidate onSubmit={submit}>
        <div className="dialog-head">
          <h2>{dialog.title}</h2>
        </div>
        <div className="dialog-body">
          {dialog.kind === "prompt" ? (
            <>
              <label className="dialog-field">
                <span>{dialog.label}</span>
                <input
                  ref={inputRef}
                  type="text"
                  className={dialog.mono ? "mono" : undefined}
                  value={value}
                  placeholder={dialog.placeholder ?? ""}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => {
                    setValue(event.target.value);
                    if (error) setError(null);
                  }}
                />
              </label>
              {dialog.hint ? <p className="dialog-hint">{dialog.hint}</p> : null}
              {error ? (
                <p className="dialog-error" role="alert">
                  {error}
                </p>
              ) : null}
            </>
          ) : (
            <p className="dialog-message">{dialog.message}</p>
          )}
        </div>
        <div className="dialog-foot">
          <button className="dialog-btn" type="button" onClick={cancel}>
            {dialog.kind === "confirm" ? dialog.cancelLabel : "取消"}
          </button>
          <button
            className={`dialog-btn ${dialog.kind === "confirm" && dialog.danger ? "danger" : "primary"}`}
            type="submit"
          >
            {dialog.confirmLabel}
          </button>
        </div>
      </form>
    </dialog>
  );
}
