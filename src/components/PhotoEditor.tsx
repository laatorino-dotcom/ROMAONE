import React, { useCallback, useEffect, useRef, useState } from 'react';
import { errMsg, uploadFile } from '../lib/api';
import { Modal, Spinner, Icon } from './ui';

type Props = {
  open: boolean;
  src: string | null;
  /** Output aspect ratio (width / height). 1 = square avatar, 2.4 = cover photo. */
  aspect?: number;
  title?: string;
  onClose: () => void;
  onSaved: (url: string) => void;
  onRemove?: () => void;
};

/**
 * Client side photo editor: upload, drag to reposition, zoom, rotate, preview and save.
 * The final image is rendered onto a canvas and uploaded to the server.
 */
export default function PhotoEditor({ open, src, aspect = 1, title = 'Edit Photo', onClose, onSaved, onRemove }: Props) {
  const [imgUrl, setImgUrl] = useState<string | null>(src);
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [pos, setPos] = useState({ x: 0, y: 0 });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [ready, setReady] = useState(false);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const drag = useRef<{ x: number; y: number; px: number; py: number } | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const outW = aspect === 1 ? 900 : 1440;
  const outH = Math.round(outW / aspect);

  useEffect(() => {
    if (!open) return;
    setImgUrl(src);
    setZoom(1);
    setRotation(0);
    setPos({ x: 0, y: 0 });
    setErr('');
    setReady(false);
  }, [open, src]);

  const pickFile = (f: File | null) => {
    if (!f) return;
    setErr('');
    if (!f.type.startsWith('image/')) {
      setErr('Please choose an image file.');
      return;
    }
    if (f.size > 12 * 1024 * 1024) {
      setErr('Image is too large (max 12 MB).');
      return;
    }
    const url = URL.createObjectURL(f);
    setImgUrl(url);
    setZoom(1);
    setRotation(0);
    setPos({ x: 0, y: 0 });
    setReady(false);
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (!ready) return;
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, px: pos.x, py: pos.y };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!drag.current) return;
    setPos({
      x: drag.current.px + (e.clientX - drag.current.x),
      y: drag.current.py + (e.clientY - drag.current.y),
    });
  };
  const onPointerUp = () => {
    drag.current = null;
  };

  const save = useCallback(async () => {
    const img = imgRef.current;
    if (!img) return;
    setErr('');
    setBusy(true);
    try {
      const canvas = document.createElement('canvas');
      canvas.width = outW;
      canvas.height = outH;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas is not supported in this browser.');
      ctx.fillStyle = '#050814';
      ctx.fillRect(0, 0, outW, outH);

      const box = boxRef.current?.getBoundingClientRect();
      const boxW = box?.width || 300;
      const boxH = box?.height || 300;
      const scaleToOut = outW / boxW;

      // natural image drawn as it appears in the preview box
      const baseScale = Math.min(boxW / img.naturalWidth, boxH / img.naturalHeight);
      const drawScale = baseScale * zoom * scaleToOut;

      ctx.save();
      ctx.translate(outW / 2 + pos.x * scaleToOut, outH / 2 + pos.y * scaleToOut);
      ctx.rotate((rotation * Math.PI) / 180);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, (-img.naturalWidth * drawScale) / 2, (-img.naturalHeight * drawScale) / 2, img.naturalWidth * drawScale, img.naturalHeight * drawScale);
      ctx.restore();

      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
      if (!blob) throw new Error('Could not export the edited image.');
      const file = new File([blob], `photo-${Date.now()}.jpg`, { type: 'image/jpeg' });
      const up = await uploadFile(file);
      onSaved(up.url);
      onClose();
    } catch (e: any) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  }, [outW, outH, zoom, rotation, pos, onSaved, onClose]);

  return (
    <Modal open={open} onClose={onClose} title={title} maxWidth={520}>
      {err && (
        <div className="mb-3 rounded-xl border px-3 py-2 text-sm" style={{ borderColor: 'rgba(255,51,88,.55)', color: 'var(--red)' }}>
          {err}
        </div>
      )}

      {!imgUrl ? (
        <div
          className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed p-8 text-center"
          style={{ borderColor: 'var(--line)' }}
        >
          <Icon name="image" size={34} />
          <p className="muted text-sm">Choose a photo from your device to upload.</p>
          <button className="btn btn-primary" onClick={() => fileRef.current?.click()}>
            <Icon name="upload" size={16} /> Upload Photo
          </button>
          <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={(e) => pickFile(e.target.files?.[0] || null)} />
        </div>
      ) : (
        <>
          <div
            ref={boxRef}
            className="relative mx-auto w-full overflow-hidden rounded-2xl"
            style={{ aspectRatio: String(aspect), maxHeight: '58vh', background: '#050814', border: '1px solid var(--line)', touchAction: 'none', cursor: ready ? 'grab' : 'default' }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onWheel={(e) => {
              e.preventDefault();
              setZoom((z) => Math.min(4, Math.max(0.4, z + (e.deltaY < 0 ? 0.08 : -0.08))));
            }}
          >
            {!ready && (
              <div className="absolute inset-0 z-10 flex items-center justify-center">
                <Spinner size={22} />
              </div>
            )}
            <img
              ref={imgRef}
              src={imgUrl}
              alt="preview"
              draggable={false}
              onLoad={() => setReady(true)}
              className="pointer-events-none absolute left-1/2 top-1/2 max-w-none select-none"
              style={{
                transform: `translate(calc(-50% + ${pos.x}px), calc(-50% + ${pos.y}px)) rotate(${rotation}deg) scale(${zoom})`,
                maxHeight: '100%',
                maxWidth: '100%',
                objectFit: 'contain',
                transformOrigin: 'center center',
                opacity: ready ? 1 : 0,
              }}
            />
          </div>

          <div className="mt-3 space-y-3">
            <div className="flex items-center gap-3">
              <Icon name="image" size={16} />
              <input
                type="range"
                min={0.4}
                max={4}
                step={0.01}
                value={zoom}
                onChange={(e) => setZoom(Number(e.target.value))}
                className="w-full"
                aria-label="Zoom"
              />
              <span className="muted w-12 text-right text-xs">{Math.round(zoom * 100)}%</span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <button className="btn btn-sm" onClick={() => setRotation((r) => r - 90)} title="Rotate left">
                  <Icon name="rotate" size={15} /> −90°
                </button>
                <button className="btn btn-sm" onClick={() => setRotation((r) => r + 90)} title="Rotate right">
                  <Icon name="rotate" size={15} /> +90°
                </button>
              </div>
              <div className="flex items-center gap-2">
                <button className="btn btn-sm btn-ghost" onClick={() => { setZoom(1); setRotation(0); setPos({ x: 0, y: 0 }); }}>
                  Reset
                </button>
                <button className="btn btn-sm btn-ghost" onClick={() => fileRef.current?.click()}>
                  Change Photo
                </button>
              </div>
            </div>
            <p className="faint text-xs">Drag the photo to reposition, scroll or use the slider to zoom. The highlighted frame is what gets saved.</p>
          </div>
        </>
      )}

      {imgUrl && (
        <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={(e) => pickFile(e.target.files?.[0] || null)} />
      )}

      <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
        {onRemove ? (
          <button
            className="btn btn-sm btn-danger"
            disabled={busy}
            onClick={() => {
              onRemove();
              onClose();
            }}
          >
            <Icon name="trash" size={15} /> Remove
          </button>
        ) : (
          <span />
        )}
        <div className="flex items-center gap-2">
          <button className="btn btn-ghost" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={save} disabled={busy || !imgUrl || !ready}>
            {busy ? <Spinner size={16} /> : <Icon name="check" size={16} />} Save
          </button>
        </div>
      </div>
    </Modal>
  );
}
