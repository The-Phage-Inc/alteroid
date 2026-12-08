// @vitest-environment jsdom
// 実ブラウザの保存開始前に URL が失効しないことは保証しない: jsdom はダウンロードを持たず、固定できるのは revoke の順序までのため
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { MessageAttachment } from '@alteroid/logic';

import { holdRequests, Providers, stubFetch, storeTestBaseUrl } from '~/test-support';

import MessageAttachments from './message-attachments';

const ATTACHMENT: MessageAttachment = {
  id: 'att-1',
  name: 'report.pdf',
  mediaType: 'application/pdf',
  size: 3,
  sha256: 'x',
};

let originalFetch: typeof fetch;
let createObjectURL: ReturnType<typeof vi.fn>;
let revokeObjectURL: ReturnType<typeof vi.fn>;
let originalCreate: typeof URL.createObjectURL | undefined;
let originalRevoke: typeof URL.revokeObjectURL | undefined;
let clickSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  originalFetch = globalThis.fetch;
  originalCreate = URL.createObjectURL;
  originalRevoke = URL.revokeObjectURL;
  localStorage.clear();
  storeTestBaseUrl();
  createObjectURL = vi.fn(() => 'blob:test-url');
  revokeObjectURL = vi.fn();
  URL.createObjectURL = createObjectURL as unknown as typeof URL.createObjectURL;
  URL.revokeObjectURL = revokeObjectURL as unknown as typeof URL.revokeObjectURL;
  clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  stubFetch(() => new Response(new Uint8Array([1, 2, 3])));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  clickSpy.mockRestore();
  globalThis.fetch = originalFetch;
  URL.createObjectURL = originalCreate as typeof URL.createObjectURL;
  URL.revokeObjectURL = originalRevoke as typeof URL.revokeObjectURL;
});

async function clickDownload() {
  const view = render(
    <Providers>
      <MessageAttachments attachments={[ATTACHMENT]} />
    </Providers>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'report.pdf をダウンロード' }));
  await act(async () => {
    await vi.waitFor(() => expect(clickSpy).toHaveBeenCalledTimes(1));
  });
  return view;
}

describe('ダウンロードの失敗の文', () => {
  async function downloadAndReadAlert() {
    render(
      <Providers>
        <MessageAttachments attachments={[ATTACHMENT]} />
      </Providers>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'report.pdf をダウンロード' }));
    return (await screen.findByRole('alert')).textContent;
  }

  it('404 は接頭辞なしの固定文で出す', async () => {
    stubFetch(() => new Response('{}', { status: 404 }));
    expect(await downloadAndReadAlert()).toBe('取り出せない（期限切れの可能性）');
  });

  it('それ以外の失敗は「取り出せなかった: 」を付けて、サーバの文を出す', async () => {
    stubFetch(
      () =>
        new Response(JSON.stringify({ error: 'boom' }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        }),
    );
    expect(await downloadAndReadAlert()).toBe('取り出せなかった: boom');
  });
});

describe('画像の添付のプレビュー', () => {
  const IMAGE: MessageAttachment = {
    id: 'img-1',
    name: 'shot.png',
    mediaType: 'image/png',
    size: 3,
    sha256: 'y',
  };

  function renderImage() {
    return render(
      <Providers>
        <MessageAttachments attachments={[IMAGE]} />
      </Providers>,
    );
  }

  it('取り出した中身を blob: URL にして出し、画面から外れたら解放する', async () => {
    const view = renderImage();
    const image = await screen.findByAltText('shot.png');
    expect(image.getAttribute('src')).toBe('blob:test-url');
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).not.toHaveBeenCalled();

    view.unmount();
    expect(revokeObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:test-url');
  });

  it('取り出せなかったら、失敗の文を出し、URL は作らない', async () => {
    stubFetch(() => new Response('{}', { status: 404 }));
    renderImage();
    expect((await screen.findByRole('alert')).textContent).toBe(
      'shot.png: 取り出せない（期限切れの可能性）',
    );
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it('外れたあとに届いた中身では URL を作らない（作ると誰も解放しない）', async () => {
    const hold = holdRequests(({ url }) => url.includes('/attachments/img-1'));
    const view = renderImage();
    await act(async () => {
      await vi.waitFor(() => expect(hold.held()).toBe(1));
    });

    view.unmount();
    await act(async () => {
      hold.open();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(createObjectURL).not.toHaveBeenCalled();
    expect(revokeObjectURL).not.toHaveBeenCalled();
  });
});

describe('画像と動画を窓で開いて送る', () => {
  const media = (id: string, name: string, mediaType: string): MessageAttachment => ({
    id,
    name,
    mediaType,
    size: 3,
    sha256: id,
  });
  const FIRST = media('img-1', 'first.png', 'image/png');
  const SECOND = media('img-2', 'second.jpg', 'image/jpeg');
  const CLIP = media('vid-1', 'clip.webm', 'video/webm');
  const PDF = media('doc-1', 'notes.pdf', 'application/pdf');

  let fetched: string[];
  beforeEach(() => {
    let made = 0;
    createObjectURL.mockImplementation(() => `blob:url-${++made}`);
    fetched = stubFetch(() => new Response(new Uint8Array([1, 2, 3]))).calls;
  });

  function renderAll(attachments: MessageAttachment[]) {
    return render(
      <Providers>
        <MessageAttachments attachments={attachments} />
      </Providers>,
    );
  }

  const fetchesOf = (id: string) => fetched.filter((url) => url.endsWith(`/attachments/${id}`));
  const shown = (dialog: HTMLElement) =>
    within(dialog).queryByRole('img')?.getAttribute('alt') ??
    within(dialog)
      .getByLabelText(/\.webm$/)
      .getAttribute('aria-label');

  async function open(name: string) {
    fireEvent.click(await screen.findByRole('button', { name }));
    return screen.findByRole('dialog');
  }

  it('複数枚なら、何枚目かを出し、前後のボタンで送る（端では反対の端へ回る）', async () => {
    renderAll([FIRST, SECOND]);
    await screen.findByAltText('second.jpg');
    const dialog = await open('first.png');

    expect(shown(dialog)).toBe('first.png');
    expect(within(dialog).getByText('1 / 2')).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('button', { name: '次の添付' }));
    expect(shown(dialog)).toBe('second.jpg');
    expect(within(dialog).getByText('2 / 2')).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('button', { name: '次の添付' }));
    expect(shown(dialog)).toBe('first.png');

    fireEvent.click(within(dialog).getByRole('button', { name: '前の添付' }));
    expect(shown(dialog)).toBe('second.jpg');
  });

  it('← → のキーでも送る', async () => {
    renderAll([FIRST, SECOND]);
    await screen.findByAltText('second.jpg');
    const dialog = await open('second.jpg');
    expect(shown(dialog)).toBe('second.jpg');

    fireEvent.keyDown(dialog, { key: 'ArrowLeft' });
    expect(shown(dialog)).toBe('first.png');
    fireEvent.keyDown(dialog, { key: 'ArrowRight' });
    expect(shown(dialog)).toBe('second.jpg');
  });

  it('1枚だけなら、送るボタンも何枚目かも出さない', async () => {
    renderAll([FIRST]);
    const dialog = await open('first.png');

    expect(shown(dialog)).toBe('first.png');
    expect(within(dialog).queryByRole('button', { name: '次の添付' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: '前の添付' })).toBeNull();
    expect(within(dialog).queryByText(/\d+ \/ \d+/)).toBeNull();
  });

  it('窓で開いても画像を取り直さない（縮小表示が取った中身を使う）', async () => {
    renderAll([FIRST]);
    const dialog = await open('first.png');

    expect(within(dialog).getByRole('img').getAttribute('src')).toBe(
      screen.getAllByAltText('first.png')[0]?.getAttribute('src'),
    );
    expect(fetchesOf('img-1')).toHaveLength(1);
  });

  it('動画は開くまで取らず、開いたらその場で再生できる形で出し、ダウンロードの口も残す', async () => {
    renderAll([CLIP]);
    const tile = await screen.findByRole('button', { name: 'clip.webm を再生' });
    expect(fetchesOf('vid-1')).toHaveLength(0);

    fireEvent.click(tile);
    const dialog = await screen.findByRole('dialog');
    const video = await within(dialog).findByLabelText('clip.webm');

    expect(video.tagName).toBe('VIDEO');
    expect(video.hasAttribute('controls')).toBe(true);
    expect(video.getAttribute('src')).toMatch(/^blob:/);
    const download = within(dialog).getByRole('link', { name: /ダウンロード/ });
    expect(download.getAttribute('download')).toBe('clip.webm');
    expect(download.getAttribute('href')).toBe(video.getAttribute('src'));
    expect(fetchesOf('vid-1')).toHaveLength(1);
  });

  it('画像と動画が混ざっていれば、同じ窓で続けて送れる（ファイルは送る先に入れない）', async () => {
    renderAll([FIRST, PDF, CLIP]);
    const dialog = await open('first.png');
    expect(within(dialog).getByText('1 / 2')).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('button', { name: '次の添付' }));
    expect((await within(dialog).findByLabelText('clip.webm')).tagName).toBe('VIDEO');
    expect(within(dialog).getByText('2 / 2')).toBeTruthy();
  });

  it('動画の上の ← → は窓を送らない（動画のシークに譲る）', async () => {
    renderAll([CLIP, FIRST]);
    fireEvent.click(await screen.findByRole('button', { name: 'clip.webm を再生' }));
    const dialog = await screen.findByRole('dialog');
    const video = await within(dialog).findByLabelText('clip.webm');

    fireEvent.keyDown(video, { key: 'ArrowRight' });
    expect(within(dialog).getByText('1 / 2')).toBeTruthy();
    expect(within(dialog).getByLabelText('clip.webm')).toBe(video);
  });

  it('閉じたら、開くときに押した縮小表示へフォーカスを戻す（送った後でも）', async () => {
    renderAll([FIRST, CLIP]);
    const tile = await screen.findByRole('button', { name: 'clip.webm を再生' });
    fireEvent.click(tile);
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '次の添付' }));

    fireEvent.keyDown(dialog, { key: 'Escape' });
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // Radix は閉じた後のフォーカスを setTimeout で戻すので、戻るまで待つ
    await vi.waitFor(() => expect(document.activeElement).toBe(tile));
  });

  it('動画から離れたら、その動画の URL を解放する', async () => {
    renderAll([CLIP, FIRST]);
    fireEvent.click(await screen.findByRole('button', { name: 'clip.webm を再生' }));
    const dialog = await screen.findByRole('dialog');
    const src = (await within(dialog).findByLabelText('clip.webm')).getAttribute('src');

    fireEvent.click(within(dialog).getByRole('button', { name: '次の添付' }));
    expect(revokeObjectURL).toHaveBeenCalledWith(src);
  });

  it('ブラウザがその場で再生できない動画（mov）は、今までどおりダウンロードにする', async () => {
    renderAll([media('vid-2', 'clip.mov', 'video/quicktime')]);

    expect(await screen.findByRole('button', { name: 'clip.mov をダウンロード' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'clip.mov を再生' })).toBeNull();
  });
});

describe('ダウンロードの URL の取り消し', () => {
  it('click の時点では取り消さず、猶予のあとに取り消す', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await clickDownload();

    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(revokeObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:test-url');
  });

  it('画面から外れても、猶予のあとに取り消す（漏らさない）', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const view = await clickDownload();

    view.unmount();
    expect(revokeObjectURL).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(60_000);
    expect(revokeObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:test-url');
  });
});
