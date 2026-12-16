export function release(stream: MediaStream) {
  const tracks = stream.getTracks();
  for (const track of tracks) track.onended = null;
  for (const track of tracks) if (track.readyState !== "ended") track.stop();
}

export const callEnded = "Показ прекращён. Подключите звонок снова, чтобы слышать игроков.";
export class CallError extends Error {}
const retryWithVideo = "Браузер выключил звук вместе с видео. Подключите звонок ещё раз, оставим минимальный кадр.";
const minimal = { width: { ideal: 1 }, height: { ideal: 1 }, frameRate: { ideal: 1 } };

export class CallCapture {
  private keepVideo = false;

  async open() {
    const media = navigator.mediaDevices;
    const constraints = media.getSupportedConstraints?.() as (MediaTrackSupportedConstraints & { restrictOwnAudio?: boolean }) | undefined;
    const options = {
      video: { ...minimal, displaySurface: "browser" },
      audio: constraints?.restrictOwnAudio ? { restrictOwnAudio: true } : true,
      monitorTypeSurfaces: "exclude", systemAudio: "exclude", windowAudio: "window", selfBrowserSurface: "exclude",
    };
    const stream = await media.getDisplayMedia(options as DisplayMediaStreamOptions);
    const video = stream.getVideoTracks()[0];
    const audio = stream.getAudioTracks()[0];
    if (video?.getSettings?.().displaySurface === "monitor") {
      release(stream);
      throw new CallError("Выберите только вкладку или окно звонка. Захват всего экрана отключён.");
    }
    if (!audio) {
      release(stream);
      throw new CallError("Нет звука. Выберите вкладку звонка и отметьте «Передавать звук вкладки» в окне браузера.");
    }

    // Остановленную дорожку нельзя запустить снова, а новый выбор требует нажатия.
    const stoppedAt = Date.now();
    const stoppingVideo = !!video && !this.keepVideo;
    const ended = () => {
      if (stoppingVideo && Date.now() - stoppedAt < 500) {
        this.keepVideo = true;
        return retryWithVideo;
      }
      return callEnded;
    };
    if (stoppingVideo) video.stop();
    else if (video) void video.applyConstraints?.(minimal).catch(() => {});
    if (audio.readyState === "ended") {
      release(stream);
      throw new CallError(ended());
    }
    return { stream, ended, retained: this.keepVideo ? video : undefined };
  }
}
