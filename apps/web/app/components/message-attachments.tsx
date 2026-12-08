import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { KeyboardEvent, MouseEvent, RefObject } from 'react';

import { fetchAttachment, useApi } from '@alteroid/swr';
import { formatBytes, isPlayableVideo, isPreviewableImage } from '@alteroid/logic';
import type { MessageAttachment } from '@alteroid/logic';
import { Button, ImageFallback } from '@alteroid/ui';
import { Dialog, DialogContent, DialogTitle } from '@alteroid/ui/shadcn';

import { describeAttachmentFailure } from '~/lib/error-text';
import { saveBlob } from '~/lib/save-blob';
import { useAttachmentObjectUrl } from '~/lib/use-attachment-object-url';
import type { AttachmentObjectUrl } from '~/lib/use-attachment-object-url';

type Media = MessageAttachment & { video?: boolean };

const RING =
  'max-w-full rounded-md hover:ring-2 hover:ring-ring/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none';
const SLIDE = 'mx-auto max-h-[75vh] max-w-full rounded-md object-contain';
const LINK = 'text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground';

/**
 * `React.lazy` で読み込む（`routes/chat.tsx`）: バンドル予算 1.125 MiB のため、最初の読み込みへ入れない。
 * 画像は `blob:` URL にして出す（取り方は `useAttachmentObjectUrl`）。
 * 同じ発言の画像と動画は1つの窓にまとめ、左右へ送る。
 */
export default function MessageAttachments({
  attachments,
}: {
  attachments: readonly MessageAttachment[];
}) {
  const media: Media[] = [];
  for (const attachment of attachments) {
    if (isPreviewableImage(attachment.mediaType)) media.push(attachment);
    else if (isPlayableVideo(attachment.mediaType)) media.push({ ...attachment, video: true });
  }
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  // 閉じたら押した縮小表示へフォーカスを戻す: 窓を DialogTrigger なしで開くので、Radix は戻し先を知らないため
  const opener = useRef<HTMLElement>(null);
  // 縮小表示が取った中身を窓でも使う: 窓で取り直すと同じ中身をもう1回落とすため
  const [images, setImages] = useState<Record<string, AttachmentObjectUrl>>({});
  const onImage = useCallback(
    (id: string, state: AttachmentObjectUrl) => setImages((all) => ({ ...all, [id]: state })),
    [],
  );

  return (
    <>
      <ul aria-label="添付" className="flex max-w-full min-w-0 flex-wrap gap-2 sm:max-w-[46rem]">
        {attachments.map((attachment) => {
          const at = media.findIndex((item) => item.id === attachment.id);
          const show = (event: MouseEvent<HTMLElement>) => {
            opener.current = event.currentTarget;
            setIndex(at);
            setOpen(true);
          };
          return (
            <li key={attachment.id} className="min-w-0 max-w-full">
              {at < 0 ? (
                <FileAttachment attachment={attachment} />
              ) : media[at]?.video === true ? (
                <button
                  type="button"
                  aria-label={`${attachment.name} を再生`}
                  onClick={show}
                  className={`${RING} flex h-24 min-w-32 flex-col items-center justify-center gap-1 border border-border bg-card px-3 text-xs`}
                >
                  <span aria-hidden className="text-xl">
                    ▶
                  </span>
                  <span className="max-w-full truncate">{attachment.name}</span>
                  <span className="text-muted-foreground" data-numeric>
                    {formatBytes(attachment.size)}
                  </span>
                </button>
              ) : (
                <ImageAttachment attachment={attachment} onState={onImage} onOpen={show} />
              )}
            </li>
          );
        })}
      </ul>
      {media.length > 0 && (
        <MediaViewer
          media={media}
          index={Math.min(index, media.length - 1)}
          open={open}
          onOpenChange={setOpen}
          onIndexChange={setIndex}
          images={images}
          opener={opener}
        />
      )}
    </>
  );
}

function describe(error: unknown): string {
  return describeAttachmentFailure(error, '取り出せなかった: ');
}

function Pending({ name, className }: { name: string; className: string }) {
  return (
    <span className={`block animate-pulse rounded-md bg-muted ${className}`} role="status">
      <span className="sr-only">{name} を読み込み中</span>
    </span>
  );
}

function Failed({ name, error }: { name: string; error: unknown }) {
  return (
    <span
      role="alert"
      className="block max-w-full min-w-0 rounded-md border border-border px-2 py-1 text-xs break-words"
    >
      {name}: {describe(error)}
    </span>
  );
}

function ImageAttachment({
  attachment,
  onState,
  onOpen,
}: {
  attachment: MessageAttachment;
  onState: (id: string, state: AttachmentObjectUrl) => void;
  onOpen: (event: MouseEvent<HTMLElement>) => void;
}) {
  const state = useAttachmentObjectUrl(attachment.id);
  // boolean にしない: 添付の再取得で blob: が替わったときに、effect で戻す手間を避けるため
  const [failedUrl, setFailedUrl] = useState<string>();
  useEffect(() => onState(attachment.id, state), [attachment.id, onState, state]);

  if (state === undefined) return <Pending name={attachment.name} className="size-24" />;
  if ('error' in state) return <Failed name={attachment.name} error={state.error} />;
  if (failedUrl === state.url) return <ImageFallback src={state.url} alt={attachment.name} />;
  return (
    <button
      type="button"
      title={`${attachment.name}（${formatBytes(attachment.size)}）`}
      onClick={onOpen}
      className={`${RING} block cursor-zoom-in`}
    >
      <img
        src={state.url}
        alt={attachment.name}
        onError={() => setFailedUrl(state.url)}
        className="max-h-48 max-w-full rounded-md border border-border object-contain"
      />
    </button>
  );
}

function MediaViewer({
  media,
  index,
  open,
  onOpenChange,
  onIndexChange,
  images,
  opener,
}: {
  media: readonly Media[];
  index: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onIndexChange: (index: number) => void;
  images: Record<string, AttachmentObjectUrl>;
  opener: RefObject<HTMLElement | null>;
}) {
  const content = useRef<HTMLDivElement>(null);
  const current = media[index] as Media;
  const count = media.length;
  // 端で止めずに回す: 端で「次へ」を無効にすると、押した直後にフォーカスが窓の外へ落ち、← → が効かなくなるため
  const move = (step: number) => onIndexChange((index + step + count) % count);
  const onKeyDown = (event: KeyboardEvent) => {
    // 動画の上の ← → は、動画の早送り・巻き戻しに譲る
    if (event.target instanceof HTMLVideoElement) return;
    if (event.key === 'ArrowLeft') move(-1);
    if (event.key === 'ArrowRight') move(1);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        ref={content}
        aria-describedby={undefined}
        onKeyDown={onKeyDown}
        // 最初のフォーカスを窓そのものへ置く: 既定だと先頭の動画へ入り、← → が動画のシークに取られるため
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          opener.current?.focus();
        }}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          content.current?.focus();
        }}
        // 上を空ける: 閉じるボタン（右上の絶対配置）が画像・動画の隅に重なり、動画では操作の上に乗るため
        className="w-fit max-w-[calc(100%-2rem)] pt-10 sm:max-w-[min(96vw,64rem)]"
      >
        <DialogTitle className="sr-only">{current.name}</DialogTitle>
        {current.video === true ? (
          <VideoSlide key={current.id} attachment={current} />
        ) : (
          <Slide attachment={current} state={images[current.id]} />
        )}
        {count > 1 && (
          <div className="flex items-center justify-center gap-3 text-xs">
            <Button size="sm" variant="ghost" aria-label="前の添付" onClick={() => move(-1)}>
              <ChevronLeft className="size-4" aria-hidden />
            </Button>
            <span data-numeric>
              {index + 1} / {count}
            </span>
            <Button size="sm" variant="ghost" aria-label="次の添付" onClick={() => move(1)}>
              <ChevronRight className="size-4" aria-hidden />
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

// 動画は窓で開いたときに初めて取る: 縮小表示のために大きな中身を先に落とさないため
function VideoSlide({ attachment }: { attachment: Media }) {
  return <Slide attachment={attachment} state={useAttachmentObjectUrl(attachment.id)} />;
}

function Slide({ attachment, state }: { attachment: Media; state: AttachmentObjectUrl }) {
  if (state === undefined) return <Pending name={attachment.name} className="h-48 w-72" />;
  if ('error' in state) return <Failed name={attachment.name} error={state.error} />;
  return attachment.video === true ? (
    <>
      <video src={state.url} controls playsInline aria-label={attachment.name} className={SLIDE} />
      <a href={state.url} download={attachment.name} className={LINK}>
        ダウンロード（{formatBytes(attachment.size)}）
      </a>
    </>
  ) : (
    <>
      <img src={state.url} alt={attachment.name} className={SLIDE} />
      <a href={state.url} target="_blank" rel="noopener noreferrer" className={LINK}>
        原寸を新しいタブで開く
      </a>
    </>
  );
}

function FileAttachment({ attachment }: { attachment: MessageAttachment }) {
  const api = useApi();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const download = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const blob = await fetchAttachment(api, attachment.id);
      saveBlob(blob, attachment.name);
    } catch (caught) {
      setError(describe(caught));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-1 rounded-md border border-border bg-card px-3 py-2 text-xs">
      <span className="font-medium break-all">{attachment.name}</span>
      <span className="text-muted-foreground" data-numeric>
        {attachment.mediaType} / {formatBytes(attachment.size)}
      </span>
      <Button
        size="sm"
        loading={busy}
        aria-label={`${attachment.name} をダウンロード`}
        onClick={() => void download()}
      >
        ダウンロード
      </Button>
      {error !== undefined && (
        <span role="alert" className="text-destructive">
          {error}
        </span>
      )}
    </div>
  );
}
