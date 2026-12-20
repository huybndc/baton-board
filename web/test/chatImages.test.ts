import assert from "node:assert/strict";
import { test } from "node:test";
import { imageProblem, IMAGE_NOTE, splitImageNote } from "../src/lib/chatImages.ts";

const NAME = "0f8fad5b-d9cb-469f-a165-70867728950e.png";

test("splitImageNote: gets the typed text and upload names back out of a sent message", () => {
  const sent = `Nút Gửi bị lệch\n\n${IMAGE_NOTE}\n[ảnh] /home/dev/.mulmoterminal/uploads/${NAME}\n[ảnh] /home/dev/.mulmoterminal/uploads/${NAME.replace("0f", "1f")}`;
  const r = splitImageNote(sent);
  assert.equal(r.text, "Nút Gửi bị lệch");
  assert.equal(r.images.length, 2);
  assert.equal(r.images[0], NAME);
});

test("splitImageNote: leaves ordinary text and unknown paths alone", () => {
  assert.deepEqual(splitImageNote("chỉ chữ"), { text: "chỉ chữ", images: [] });
  const odd = `a\n\n${IMAGE_NOTE}\n[ảnh] /etc/passwd`;
  assert.deepEqual(splitImageNote(odd), { text: odd, images: [] });
  const mixed = `ghi chú\n\n${IMAGE_NOTE}\n[ảnh] /fixture/uploads/${NAME}\nđọc tiếp dòng này`;
  assert.deepEqual(splitImageNote(mixed), { text: mixed, images: [] });
  const sent = mixed + `\n\n${IMAGE_NOTE}\n[ảnh] /fixture/uploads/${NAME}`;
  assert.deepEqual(splitImageNote(sent), {text:mixed, images:[NAME]});
});

test("imageProblem: type and size limits, in Vietnamese", () => {
  assert.equal(imageProblem({ name: "a.png", type: "image/png", size: 1000 }), null);
  assert.match(imageProblem({ name: "a.svg", type: "image/svg+xml", size: 10 }) ?? "", /chỉ nhận PNG/);
  assert.match(imageProblem({ name: "big.png", type: "image/png", size: 14.2 * 1024 * 1024 }) ?? "", /14,2MB, tối đa 10MB/);
});
