import { expect, it } from "vitest";
import { youtubeId } from "./audio-youtube.js";

const id = "Ab_-4567890";
it.each([
  "www.youtube.com/watch?list=z&v=", "youtu.be/", "youtube.com/shorts/", "m.youtube.com/watch?v=",
  "www.youtube.com/embed/", "youtube.com/live/", "music.youtube.com/watch?v=",
])("извлекает только id из %s", (path) => {
  const url = "https://" + path + id;
  expect(youtubeId(url + (path.includes("?") ? "&" : "?") + "t=42&si=1#test")).toBe(id);
});

it.each([
  "javascript:alert(1)", "file:///youtube.com/watch?v=", "https://youtube.com@evil.org/watch?v=",
  "https://evil.org@youtube.com/watch?v=", "https://youtube.com.evil.org/watch?v=", "https://notyoutu.be/",
  "https://youtube.com/playlist?list=", "https://youtube.com/watch?list=", "https://youtube.com/watch?v=abc&v=",
  "https://youtu.be/../", "https://youtu.be/%2F", "https://youtu.be/1", "https://youtu.be:1234/",
  "https://youtu.be/\\", "https://youtube.com/redirect?q=", "https://youtube.com/watch?v=xx#",
])("отвергает %s", (path) => {
  expect(youtubeId(path + id)).toBeUndefined();
});
