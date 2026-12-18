import { useEffect, useRef, useState, type FormEvent, type MouseEvent } from "react";
import type { DirectoryListing } from "../../types.ts";
import { errorText } from "../../core/format.ts";
import { Icon } from "../Icons.tsx";

export function AddWorkspaceDialog({
  open,
  defaultPath,
  onClose,
  onCreate,
  onBrowse,
}: {
  open: boolean;
  defaultPath: string;
  onClose: () => void;
  onCreate: (input: { path: string; name?: string }) => Promise<void>;
  onBrowse: (path?: string) => Promise<DirectoryListing>;
}) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [name, setName] = useState("");
  const [selectedPath, setSelectedPath] = useState("");
  const [browsing, setBrowsing] = useState(false);
  const [listing, setListing] = useState<DirectoryListing | null>(null);
  const [loadingDir, setLoadingDir] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName("");
    setSelectedPath("");
    setBrowsing(false);
    setListing(null);
    setLoadingDir(false);
    setError(null);
    setBusy(false);
    const element = dialogRef.current;
    if (element && !element.open) {
      if (typeof element.showModal === "function") element.showModal();
      else element.setAttribute("open", "");
    }
    return () => {
      if (element?.open) element.close();
    };
  }, [open]);

  if (!open) return null;

  async function loadDirectory(path?: string, fallbackOnError = false) {
    setLoadingDir(true);
    setError(null);
    try {
      const next = await onBrowse(path);
      setListing(next);
    } catch (err) {
      if (fallbackOnError && path) {
        setLoadingDir(false);
        await loadDirectory(undefined, false);
        return;
      }
      setError(errorText(err));
    } finally {
      setLoadingDir(false);
    }
  }

  function openBrowser() {
    setBrowsing(true);
    setError(null);
    const start = selectedPath || defaultPath || undefined;
    void loadDirectory(start, Boolean(start));
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (!selectedPath) {
      setError("请先选择目录");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const trimmedName = name.trim();
      await onCreate({
        path: selectedPath,
        ...(trimmedName ? { name: trimmedName } : {}),
      });
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  function cancel(event?: MouseEvent<HTMLDialogElement>) {
    if (event && event.target !== event.currentTarget) return;
    if (busy) return;
    onClose();
  }

  return (
    <dialog
      ref={dialogRef}
      className="dialog dialog-wide"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
      onClick={(event) => cancel(event)}
    >
      <form className="dialog-form" noValidate onSubmit={submit}>
        <div className="dialog-head">
          <h2>添加工作区</h2>
        </div>
        <div className="dialog-body">
          <label className="dialog-field">
            <span>名称（可选）</span>
            <input
              type="text"
              value={name}
              placeholder="留空则使用目录名"
              autoFocus
              autoComplete="off"
              onChange={(event) => {
                setName(event.target.value);
                if (error) setError(null);
              }}
            />
          </label>
          <div className="dialog-field">
            <span>目录</span>
            <div className="dir-pick-row">
              <input
                type="text"
                value={selectedPath}
                placeholder="未选择目录"
                readOnly
                title={selectedPath}
              />
              <button
                className="dialog-btn"
                type="button"
                disabled={busy}
                onClick={() => {
                  if (browsing) setBrowsing(false);
                  else openBrowser();
                }}
              >
                <Icon name="folder" size={14} />
                {browsing ? "收起目录" : "选择目录"}
              </button>
            </div>
          </div>
          {browsing ? (
            <div className="dir-browser">
              <div className="dir-browser-bar">
                <button
                  className="dir-nav-btn"
                  type="button"
                  title="上一级"
                  disabled={loadingDir || !listing?.parent}
                  onClick={() => {
                    if (listing?.parent) void loadDirectory(listing.parent);
                  }}
                >
                  <Icon name="chevronRight" className="dir-up-icon" size={14} />
                </button>
                <code className="dir-current" title={listing?.path ?? "选择磁盘"}>
                  {listing?.path || "选择磁盘 / 根目录"}
                </code>
                <button
                  className="dialog-btn primary small"
                  type="button"
                  disabled={loadingDir || !listing?.path}
                  onClick={() => {
                    if (!listing?.path) return;
                    setSelectedPath(listing.path);
                    setBrowsing(false);
                    setError(null);
                  }}
                >
                  选择当前目录
                </button>
              </div>
              {listing && listing.roots.length > 0 ? (
                <div className="dir-roots">
                  {listing.roots.map((root) => (
                    <button
                      key={root}
                      className={`dir-root${listing.path === root ? " active" : ""}`}
                      type="button"
                      disabled={loadingDir}
                      onClick={() => void loadDirectory(root)}
                    >
                      {root}
                    </button>
                  ))}
                </div>
              ) : null}
              <div className="dir-entries">
                {loadingDir ? (
                  <div className="dir-empty">
                    <span className="spinner-dot" />
                    <span>正在读取目录…</span>
                  </div>
                ) : listing && listing.entries.length > 0 ? (
                  listing.entries.map((entry) => (
                    <button
                      key={entry.path}
                      className="dir-entry"
                      type="button"
                      title={entry.path}
                      onClick={() => void loadDirectory(entry.path)}
                    >
                      <Icon name="folder" size={14} />
                      <span>{entry.name}</span>
                    </button>
                  ))
                ) : (
                  <div className="dir-empty">没有子目录</div>
                )}
              </div>
            </div>
          ) : null}
          {error ? (
            <p className="dialog-error" role="alert">
              {error}
            </p>
          ) : null}
        </div>
        <div className="dialog-foot">
          <button className="dialog-btn" type="button" disabled={busy} onClick={() => onClose()}>
            取消
          </button>
          <button className="dialog-btn primary" type="submit" disabled={busy || !selectedPath}>
            {busy ? "添加中…" : "添加"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
